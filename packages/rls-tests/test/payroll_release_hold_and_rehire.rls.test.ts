import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Row 115: (1) a statement is not released while its first-salary check is outstanding; (2) a rehire does not hide salary of the earlier employment.
// Fictional company, people and amounts. Each describe uses its own company.
const db = new RlsTestDatabase();
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, async (q) => (await q(sql, params)).rows);
const admin = async (sql: string) => (await db.seed(sql)).rows;
const replica = (sql: string) => db.seed(`set session_replication_role = replica; ${sql}; set session_replication_role = origin;`);

async function company(people: number) {
  const C = randomUUID();
  const U = { hr: randomUUID(), fin: randomUUID(), ceo: randomUUID() };
  const staff = Array.from({ length: people }, () => ({ emp: randomUUID(), user: randomUUID() }));
  const ids = [...Object.values(U), ...staff.map((s) => s.user)];
  await db.seed(`
    insert into auth.users (id, email) values ${ids.map((u) => `('${u}', '${u}@example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Person' where id in (${ids.map((u) => `'${u}'`).join(",")});
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${C}', 'Fictional ${C.slice(0, 8)} LLC', 'AE', 'AED');
    insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${C}'), ('${U.fin}', 'finance', '${C}'), ('${U.ceo}', 'ceo', null);
    insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, user_id) values
      ${staff.map((s, i) => `('${s.emp}', 'Z-${C.slice(0, 4)}-${i}', '${C}', 'AE', 'Fictional', 'Person${i}', '2024-01-01', '${s.user}')`).join(",")};
    insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values
      ${staff.map((s) => `('${s.emp}', '2024-01-01', 4000, 'AED', true, '${U.hr}')`).join(",")};
  `);
  return { C, U, staff };
}
const paidBefore = async (C: string, hr: string, emp: string) => {
  const id = (await admin(`select id from payroll_export_runs where company_id = '${C}' and period_year = 2025 and period_month = 12`))[0]?.id as string | undefined ?? randomUUID();
  await replica(`insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${id}', '${C}', 12, 2025, 'approved', '${hr}') on conflict do nothing;
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency) values ('${id}', '${emp}', 'basic_salary', 4000, 'AED')`);
};
const newRun = async (C: string, hr: string, month: number) => {
  const id = randomUUID();
  await as(hr, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, 2026, $4)`, [id, C, month, hr]);
  await as(hr, `select count(*) from generate_payroll_export_lines($1)`, [id]);
  return id;
};
type First = { employee_id: string; terms_key: string; period_start: string; checked_at: string | null; terms: { base_salary: number; currency: string; effective_from: string } };
const firstList = async (user: string, run: string) => (await as(user, `select payroll_first_salary_list($1) as l`, [run]))[0]!.l as First[];
const check = (user: string, run: string, row: First) =>
  as(user, `select payroll_first_salary_check($1, $2, $3, $4, $5, $6, 'Fictional signed terms', 'Fictional part month')`, [run, row.employee_id, row.terms_key, row.terms.base_salary, row.terms.currency, row.terms.effective_from]);

beforeAll(async () => { await db.setup(); }, 240_000);
afterAll(async () => { await db.teardown(); });

describe("release holds only the statement whose first salary is unchecked", () => {
  it("individual, group, the employee's own view before and after the check, and a repeat", async () => {
    const { C, U, staff } = await company(2);
    const [starter, settled] = staff as [(typeof staff)[number], (typeof staff)[number]];
    await paidBefore(C, U.hr, settled.emp);
    const run = await newRun(C, U.hr, 3);
    await replica(`update payroll_export_runs set status = 'approved' where id = '${run}'`); // approved, not sent, with the check still outstanding
    expect((await firstList(U.fin, run)).map((r) => r.employee_id)).toEqual([starter.emp]);
    const version = async () => ((await as(U.fin, `select payroll_statement_state($1) as s`, [run]))[0]!.s as { version: string; people: { employee_id: string; held: boolean; state: string }[] });
    const release = async (ids: string[] | null) => (await as(U.fin, `select payroll_release_statements($1, $2, $3) as r`, [run, (await version()).version, ids]))[0]!.r as Record<string, unknown>;
    const stored = () => admin(`select employee_id, revision, lines from payroll_statement_releases where run_id = '${run}' order by employee_id, revision`);
    const own = async (who: { user: string }) => ((await as(who.user, `select rpt_report('payroll', '2026-03-01', '2026-03-31', '{}'::jsonb, 'screen', 50, 0) as v`))[0]!.v as { rows: unknown[] }).rows;

    expect(await release([starter.emp])).toMatchObject({ released: 0, already: 0, held: ["Fictional Person0"] });
    expect(await stored()).toEqual([]);
    expect(await release(null)).toMatchObject({ released: 1, held: ["Fictional Person0"] });
    expect((await stored()).map((r) => r.employee_id)).toEqual([settled.emp]);
    const people = (await version()).people;
    expect(people.find((p) => p.employee_id === starter.emp)).toMatchObject({ held: true, state: "not_released" });
    expect(await own(starter)).toEqual([]);
    expect((await own(settled)).length).toBeGreaterThan(0);

    await check(U.fin, run, (await firstList(U.fin, run))[0]!);
    expect(await own(starter)).toEqual([]); // clearing releases nothing by itself
    expect(await release(null)).toMatchObject({ released: 1, already: 1, held: [] });
    expect(await release(null)).toMatchObject({ released: 0, already: 2, held: [] });
    const rows = await stored();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.employee_id === starter.emp)).toMatchObject({ revision: 1 });
    expect(JSON.stringify(await own(starter))).toContain("4000");

    // terms changed after release: the released version stays, and the unchanged lines are not issued again
    await db.seed(`update compensation_details set base_salary = 4100 where employee_id = '${starter.emp}'`);
    expect(await release(null)).toMatchObject({ released: 0, already: 2, held: [] });
    // a changed line while the check is stale is held, and the earlier release is what the employee still sees
    await replica(`update payroll_export_lines set amount = 4100 where run_id = '${run}' and employee_id = '${starter.emp}' and component_code = 'basic_salary'`);
    expect(await release(null)).toMatchObject({ released: 0, held: ["Fictional Person0"] });
    expect(JSON.stringify(await own(starter))).toContain("4000");
    expect(await stored()).toHaveLength(2);
  });
});

describe("a rehire does not hide the earlier final salary", () => {
  it("left in January, back in March on new terms: January reaches Finance, February has nothing, March uses the new terms", async () => {
    const { C, U, staff } = await company(3);
    const [a, covered, unpaidBefore] = staff as [(typeof staff)[number], (typeof staff)[number], (typeof staff)[number]];
    for (const p of [a, covered]) await paidBefore(C, U.hr, p.emp);
    for (const p of staff) await replica(`update employees set employment_status = 'terminated', termination_date = '2026-01-20' where id = '${p.emp}'`);
    await as(U.hr, `select hr_request_exit_correction($1, '2026-01-22', 'Fictional: handover ran longer')`, [a.emp]);
    const correction = (await admin(`select id from employment_exit_corrections where employee_id = '${a.emp}'`))[0]!.id;
    await as(U.ceo, `select hr_decide_exit_correction($1, true, null)`, [correction]);
    for (const p of staff) {
      await as(U.hr, `select hr_rehire_employee($1, '2026-03-01', 'Fictional return')`, [p.emp]);
      await db.seed(`update compensation_details set is_current = false where employee_id = '${p.emp}';
        insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values ('${p.emp}', '2026-03-01', 1500, 'USD', true, '${U.hr}')`);
    }
    const balances = async () => (await admin(`select coalesce((select string_agg(md5(l::text), '' order by l.id) from leave_ledger l), '') || '|' || coalesce((select string_agg(md5(b::text), '' order by b::text) from leave_balances b), '') as v`))[0]!.v;
    const before = await balances();
    const jan = await newRun(C, U.hr, 1);
    const facts = async (run: string, emp: string) => (await admin(`select outcome, reason_codes, currency, salary_amount::int as salary, basis->>'hire_date' as joined, basis->>'termination_date' as left_on, basis->>'rehired_from' as back
      from payroll_run_inclusions where run_id = '${run}' and employee_id = '${emp}'`))[0];
    const lines = (run: string, emp: string) => admin(`select amount::int as amount, currency, is_manual from payroll_export_lines where run_id = '${run}' and employee_id = '${emp}'`);
    expect(await facts(jan, a.emp)).toEqual({ outcome: "needs_review", reason_codes: ["earlier_employment_before_rehire"], currency: "AED", salary: 4000, joined: "2024-01-01", left_on: "2026-01-22", back: "2026-03-01" });
    expect(await lines(jan, a.emp)).toEqual([]); // nothing is invented

    // Finance decides once; the retry and a re-check keep one line in the earlier currency
    const decide = (emp: string, decision: string, amount: number | null, why: string) => as(U.fin, `select payroll_record_review_decision($1, $2, $3, $4, $5) as r`, [jan, emp, decision, amount, why]);
    expect((await decide(a.emp, "pay_amount", 2839, "Fictional: 1 to 22 January"))[0]!.r).toBe("recorded");
    expect((await decide(a.emp, "pay_amount", 2839, "Fictional: 1 to 22 January"))[0]!.r).toBe("already");
    await decide(covered.emp, "no_salary_line", null, "Fictional: paid with the exit payment, reference F-1");
    await as(U.hr, `select count(*) from generate_payroll_export_lines($1)`, [jan]);
    expect(await lines(jan, a.emp)).toEqual([{ amount: 2839, currency: "AED", is_manual: true }]);
    expect(await lines(jan, covered.emp)).toEqual([]);
    expect((await admin(`select decision from payroll_run_inclusions where run_id = '${jan}' and employee_id = '${covered.emp}'`))[0]).toEqual({ decision: "no_salary_line" });

    const feb = await newRun(C, U.hr, 2);
    expect(await facts(feb, a.emp)).toMatchObject({ outcome: "excluded", reason_codes: ["not_yet_joined"] });
    expect(await lines(feb, a.emp)).toEqual([]);
    const mar = await newRun(C, U.hr, 3);
    expect(await facts(mar, a.emp)).toMatchObject({ outcome: "included", currency: "USD", salary: 1500, joined: "2026-03-01", back: null });
    expect(await lines(mar, a.emp)).toEqual([{ amount: 1500, currency: "USD", is_manual: false }]);

    // first-salary checks stay apart: no payroll history in the earlier employment means January is checked on the OLD period and pay,
    // and checking it does not settle March on the new one
    await decide(unpaidBefore.emp, "pay_amount", 2800, "Fictional: part month");
    const janFirst = (await firstList(U.fin, jan)).find((r) => r.employee_id === unpaidBefore.emp)!;
    expect(janFirst).toMatchObject({ period_start: "2024-01-01", terms: { currency: "AED", base_salary: 4000, effective_from: "2024-01-01" } });
    const marFirst = (await firstList(U.fin, mar)).find((r) => r.employee_id === unpaidBefore.emp)!;
    expect(marFirst).toMatchObject({ period_start: "2026-03-01", terms: { currency: "USD", base_salary: 1500 } });
    await check(U.fin, jan, janFirst);
    expect((await firstList(U.fin, mar)).find((r) => r.employee_id === unpaidBefore.emp)!.checked_at).toBeNull();
    expect(await balances()).toBe(before); // the new period's leave balances are untouched by any of this
  });
});
