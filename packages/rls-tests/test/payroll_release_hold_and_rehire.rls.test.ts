import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { decidePayrollStep } from "../src/payrollFixtures";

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

// A month shared by two employments: left 15 December, back 28 December. Fictional figures throughout: AED 2,000 before, AED 3,100 after, AED 967.74 for 1 to 15 December.
type Split = { key: string; basic_total: number; earlier_basic: number | null; recorded: boolean; outdated: boolean; can_record: boolean };
type Row = { employee_id: string; terms_key: string | null; checked_at: string | null; can_check: boolean; history_unclear: boolean | null; split: Split | null;
  terms: { part?: string; base_salary: number; currency: string; effective_from: string; basic_line: number } | null };

async function shared(establishedBefore: boolean) {
  const { C, U, staff } = await company(1);
  const emp = staff[0]!.emp;
  const fin2 = randomUUID();
  await db.seed(`insert into auth.users (id, email) values ('${fin2}', '${fin2}@example.test');
    update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Second Finance' where id = '${fin2}';
    insert into user_roles (user_id, role, company_id) values ('${fin2}', 'finance', '${C}');
    update compensation_details set base_salary = 2000 where employee_id = '${emp}'`);
  const run = async (month: number, year: number) => {
    const id = randomUUID();
    await as(U.hr, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, C, month, year, U.hr]);
    await as(U.hr, `select count(*) from generate_payroll_export_lines($1)`, [id]);
    return id;
  };
  if (establishedBefore) {
    const nov = randomUUID();
    await replica(`insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${nov}', '${C}', 11, 2026, 'approved', '${U.hr}');
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency) values ('${nov}', '${emp}', 'basic_salary', 2000, 'AED')`);
  }
  // the earlier employment ends and the next begins inside December
  const rehire = () => replica(`insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status) values ('${emp}', '${C}', 1, '2024-01-01', '2026-12-15', '2026-12-28', 'Fictional return', '${U.hr}', 0, 0, 'none');
    update employees set hire_date = '2026-12-28' where id = '${emp}'`);
  const newTerms = () => db.seed(`update compensation_details set is_current = false where employee_id = '${emp}';
    insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values ('${emp}', '2026-12-28', 3100, 'AED', true, '${U.hr}')`);
  // the December line, entered directly so that each case states exactly what is on the run
  const line = async (runId: string, amount: number) => replica(`delete from payroll_export_lines where run_id = '${runId}' and employee_id = '${emp}' and component_code = 'basic_salary';
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, is_manual) values ('${runId}', '${emp}', 'basic_salary', ${amount}, 'AED', true)`);
  const list = async (runId: string) => ((await firstList(U.fin, runId)) as unknown as Row[]).filter((r) => r.employee_id === emp);
  const open = async (runId: string) => (await admin(`select _payroll_first_salary_open('${runId}') as n`))[0]!.n as number;
  const split = async (runId: string, earlier: number, by = U.fin) => {
    const s = (await list(runId))[0]!.split!;
    await as(by, `select payroll_first_salary_split($1, $2, $3, $4, 0, 'Fictional attendance to 15 December')`, [runId, emp, s.key, earlier]);
  };
  const pass = async (runId: string, part: string, base: number, from: string) => {
    const r = (await list(runId)).find((x) => (x.terms?.part ?? "whole") === part)!;
    await as(U.fin, `select payroll_first_salary_check($1, $2, $3, $4, 'AED', $5, 'Fictional signed terms', 'Fictional part month')`, [runId, emp, r.terms_key, base, from]);
  };
  // the status steps the gates watch
  const approve = (runId: string) => db.seed(`update payroll_export_runs set status = 'approved' where id = '${runId}'`);
  const summary = async (runId: string) => (await list(runId)).map((r) => [r.terms?.part ?? (r.terms ? "whole" : "nothing to check"), r.terms?.base_salary ?? null, r.terms?.basic_line ?? null, Boolean(r.checked_at)]);
  return { C, U, emp, fin2, run, rehire, newTerms, line, list, open, split, pass, approve, summary };
}
const held = /Finance has not checked the first salary/;

describe("a month shared by two employments keeps each part with its own employment", () => {
  it("old-only December, new terms recorded first: split, then January is checked against the new terms before it can go on or be released", async () => {
    const t = await shared(true);
    await t.rehire();
    await t.newTerms();
    const dec = await t.run(12, 2026);
    await t.line(dec, 967.74);
    expect(await t.summary(dec)).toEqual([["unsplit", 3100, 967.74, false]]);
    await expect(t.approve(dec)).rejects.toThrow(held);
    await expect(t.pass(dec, "unsplit", 3100, "2026-12-28")).rejects.toThrow(/Record first how much/);
    await expect(t.split(dec, 1000)).rejects.toThrow(/more than what is on the run/);
    await expect(t.split(dec, 967.74, t.U.hr)).rejects.toThrow(/Only Finance/);
    await replica(`update payroll_export_runs set generated_by = '${t.U.fin}' where id = '${dec}'`); // whoever prepared the run does not record it
    await expect(t.split(dec, 967.74)).rejects.toThrow(/Another Finance person/);
    await replica(`update payroll_export_runs set generated_by = '${t.U.hr}' where id = '${dec}'`);
    await t.split(dec, 967.74);
    await t.split(dec, 967.74); // the same again changes nothing
    expect((await admin(`select count(*)::int as n from payroll_salary_splits where run_id = '${dec}'`))[0]!.n).toBe(1);
    // the earlier employment was already paid in November, so nothing is left to check; the split stays visible
    expect(await t.summary(dec)).toEqual([["nothing to check", null, null, false]]);
    expect(await t.open(dec)).toBe(0);
    await t.approve(dec);

    const jan = await t.run(1, 2027);
    expect(await t.summary(jan)).toEqual([["whole", 3100, 3100, false]]);
    await expect(t.approve(jan)).rejects.toThrow(held);
    await replica(`update payroll_export_runs set status = 'approved' where id = '${jan}'`); // approved before this update
    await expect(db.seed(`update payroll_export_runs set sent_at = now() where id = '${jan}'`)).rejects.toThrow(held);
    await expect(db.seed(`insert into payroll_run_exports (run_id) values ('${jan}')`)).rejects.toThrow(held);
    expect((await admin(`select _payroll_statement_held('${jan}') as e`)).map((r) => r.e)).toEqual([t.emp]);
    await t.pass(jan, "whole", 3100, "2026-12-28");
    expect((await admin(`select _payroll_statement_held('${jan}') as e`))).toEqual([]);
    expect((await admin(`select count(*)::int as n from payroll_statement_releases where run_id = '${jan}'`))[0]!.n).toBe(0); // the check releases nothing
    await db.seed(`update payroll_export_runs set sent_at = now() where id = '${jan}'`);
  });

  it("December approved before the rehire was recorded: January still asks for the new terms, and the old history is not rewritten", async () => {
    const t = await shared(true);
    const dec = await t.run(12, 2026);
    await t.line(dec, 967.74);
    expect(await t.summary(dec)).toEqual([]); // at that time it was simply an employee already paid
    await t.approve(dec);
    await db.seed(`update payroll_export_runs set sent_at = now() where id = '${dec}'`);
    await t.rehire();
    await t.newTerms();
    const jan = await t.run(1, 2027);
    expect(await t.summary(jan)).toEqual([["whole", 3100, 3100, false]]); // a sent month with no split proves nothing about the new employment
    await expect(t.approve(jan)).rejects.toThrow(held);
    await expect(t.split(dec, 967.74)).rejects.toThrow(/already closed/);
    await t.pass(jan, "whole", 3100, "2026-12-28");
    await t.approve(jan);
    expect((await admin(`select amount::text as a from payroll_export_lines where run_id = '${dec}' and employee_id = '${t.emp}'`))[0]!.a).toBe("967.74");
  });

  it("new-period pay checked in December is not checked again in January", async () => {
    const t = await shared(true);
    await t.rehire();
    await t.newTerms();
    const dec = await t.run(12, 2026);
    await t.line(dec, 400);
    await t.split(dec, 0);
    expect(await t.summary(dec)).toEqual([["current", 3100, 400, false]]);
    await t.pass(dec, "current", 3100, "2026-12-28");
    await t.approve(dec);
    expect(await t.summary(await t.run(1, 2027))).toEqual([]);
  });

  it("a mixed month: each part against its own terms, evidence for one is not evidence for the other, and a changed line starts again", async () => {
    const t = await shared(false); // first payroll in this system, so the history cannot tell about either employment
    await t.rehire();
    await t.newTerms();
    const dec = await t.run(12, 2026);
    await t.line(dec, 1367.74);
    await t.split(dec, 967.74);
    expect(await t.summary(dec)).toEqual([["earlier", 2000, 967.74, false], ["current", 3100, 400, false]]);
    const earlier = (await t.list(dec))[0]!;
    await as(t.U.fin, `select payroll_prior_pay_confirm($1, $2, $3, '2024-01-01', 'Fictional earlier payslip')`, [dec, t.emp, earlier.terms_key]);
    expect(await t.summary(dec)).toEqual([["current", 3100, 400, false]]);
    await expect(t.approve(dec)).rejects.toThrow(held);
    await expect(t.pass(dec, "current", 2000, "2024-01-01")).rejects.toThrow(/does not match the pay record/);
    await t.pass(dec, "current", 3100, "2026-12-28");
    expect(await t.open(dec)).toBe(0);
    // the amount changes: the split no longer describes the run, so the check does not carry over
    await t.line(dec, 1400);
    expect(await t.summary(dec)).toEqual([["unsplit", 3100, 1400, false]]);
    expect((await t.list(dec))[0]!.split).toMatchObject({ recorded: false, outdated: true });
    await expect(t.approve(dec)).rejects.toThrow(held);
    await t.split(dec, 967.74, t.fin2);
    await t.pass(dec, "current", 3100, "2026-12-28");
    await t.approve(dec);
    expect(await t.summary(await t.run(1, 2027))).toEqual([]);
  });

  it("where the split gives December nothing for the new employment, the earlier part is still checked on the earlier terms", async () => {
    const t = await shared(false);
    await t.rehire();
    await t.newTerms();
    const dec = await t.run(12, 2026);
    await t.line(dec, 967.74);
    await t.split(dec, 967.74);
    expect(await t.summary(dec)).toEqual([["earlier", 2000, 967.74, false]]);
    await t.pass(dec, "earlier", 2000, "2024-01-01");
    await t.approve(dec);
    const jan = await t.run(1, 2027);
    expect(await t.summary(jan)).toEqual([["whole", 3100, 3100, false]]);
    await expect(t.approve(jan)).rejects.toThrow(held);
  });
});

// Row 115: whoever recorded a split, checked a first salary or recorded that someone was paid before does not give that run's final approval,
// whatever roles they hold and however they hold them. Exits and pay are seeded; every payroll action below is the function the app calls.
describe("a participant in the first-salary work does not give the final approval", () => {
  const person = async (name: string, C: string, executive: "ceo" | "cto", scope: "company" | "global") => {
    const id = randomUUID();
    await db.seed(`insert into auth.users (id, email) values ('${id}', '${id}@example.test');
      update profiles set is_active = true, account_status = 'active', full_name = '${name}' where id = '${id}';
      insert into user_roles (user_id, role, company_id, granted_at) values ('${id}', '${executive}', ${scope === "company" ? `'${C}'` : "null"}, now() - interval '30 days'), ('${id}', 'finance', '${C}', now() - interval '10 days')`);
    return id;
  };
  const steps = (run: string) => admin(`select id, step_order, approver_id, decision::text from approvals where entity_id = '${run}' order by step_order`) as Promise<{ id: string; step_order: number; approver_id: string; decision: string }[]>;
  const state = async (user: string, run: string) => (await as(user, `select payroll_run_state($1) as s`, [run]))[0]!.s as { status: string; next_people: string[]; viewer: { can_approve: boolean; approve_blocked_because: string | null } };
  const snapshot = async (run: string) => (await admin(`select status::text, authorized_by, sent_at, (select count(*)::int from approvals a where a.entity_id = r.id and a.decision = 'approved') as approved from payroll_export_runs r where id = '${run}'`))[0];

  /** One company, one person whose pay needs a first-salary action, the participant and the ordinary global CEO. */
  async function prepared(route: "split" | "check" | "paid before", executive: "ceo" | "cto", scope: "company" | "global") {
    const { C, U, staff } = await company(1);
    const emp = staff[0]!.emp;
    // global executives seeded by earlier cases would also be eligible everywhere, so they are withdrawn first
    await db.seed(`update user_roles set revoked_at = now() where company_id is null and role in ('ceo', 'cto') and user_id <> '${U.ceo}' and revoked_at is null`);
    const who = await person("Fictional Participant", C, executive, scope);
    await db.seed(`update profiles set full_name = 'Fictional Other Executive' where id = '${U.ceo}'; update user_roles set granted_at = now() - interval '1 day' where user_id = '${U.ceo}'`);
    if (route === "split") {
      await paidBefore(C, U.hr, emp);
      await replica(`insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status) values ('${emp}', '${C}', 1, '2024-01-01', '2026-03-15', '2026-03-23', 'Fictional return', '${U.hr}', 0, 0, 'none');
        update employees set hire_date = '2026-03-23' where id = '${emp}'`);
    }
    const run = await newRun(C, U.hr, 3);
    if (route === "split") await as(U.fin, `select payroll_record_review_decision($1, $2, 'pay_amount', 1900, 'Fictional: 1 to 15 March')`, [run, emp]);
    const participate = async (by: string) => {
      const row = ((await firstList(by, run)) as unknown as (First & { split: { key: string } | null })[])[0]!;
      if (route === "split") await as(by, `select payroll_first_salary_split($1, $2, $3, 1900, 0, 'Fictional attendance record')`, [run, emp, row.split!.key]);
      else if (route === "check") await check(by, run, row);
      else await as(by, `select payroll_prior_pay_confirm($1, $2, $3, $4, 'Fictional payslip P-1')`, [run, emp, row.terms_key, row.period_start]);
    };
    return { C, U, emp, run, who, participate };
  }

  for (const [route, executive, scope] of [["split", "ceo", "company"], ["split", "cto", "company"], ["split", "ceo", "global"], ["check", "cto", "company"], ["paid before", "ceo", "company"]] as const) {
    it(`${scope} ${executive} who holds Finance and recorded the ${route}: refused, the run is unchanged, another executive approves`, async () => {
      const t = await prepared(route, executive, scope);
      await t.participate(t.who);
      await as(t.U.hr, `select submit_payroll_run($1)`, [t.run]);
      let [finance] = await steps(t.run);
      await db.seed(`update approvals set approver_id = '${t.U.fin}' where id = '${finance!.id}'`);
      await decidePayrollStep(db, t.U.fin, finance!.id);                                   // ordinary independent Finance review is unaffected
      const [, last] = await steps(t.run);
      expect(last!.approver_id).toBe(t.U.ceo);                                             // the step is not routed to the participant
      const theirs = await state(t.who, t.run);
      expect(theirs.viewer.can_approve).toBe(false);
      expect(theirs.viewer.approve_blocked_because).toMatch(/recorded or checked first salary information/);
      expect(theirs.next_people).toEqual(["Fictional Other Executive"]);
      const before = await snapshot(t.run);
      await expect(decidePayrollStep(db, t.who, last!.id)).rejects.toThrow(/another CEO or CTO decides it.*It can be done by Fictional Other Executive/);
      expect(await snapshot(t.run)).toEqual(before);
      await decidePayrollStep(db, t.U.ceo, last!.id);
      expect(await snapshot(t.run)).toMatchObject({ status: "approved", approved: 2 });
    });
  }

  it("changing the participant's roles afterwards does not clear it", async () => {
    const t = await prepared("split", "cto", "company");
    await t.participate(t.who);
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${t.who}'; insert into user_roles (user_id, role, company_id) values ('${t.who}', 'ceo', '${t.C}')`);
    expect((await admin(`select payroll_run_actor_block('${t.run}', 'executive', '${t.who}') as v`))[0]!.v).toMatch(/recorded or checked first salary information/);
  });

  it("with no other eligible executive the run is held with Finance and says who can arrange cover", async () => {
    const t = await prepared("split", "ceo", "company");
    await t.participate(t.who);
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${t.U.ceo}'`);
    await as(t.U.hr, `select submit_payroll_run($1)`, [t.run]);
    const [finance] = await steps(t.run);
    await db.seed(`update approvals set approver_id = '${t.U.fin}' where id = '${finance!.id}'`);
    await expect(decidePayrollStep(db, t.U.fin, finance!.id)).rejects.toThrow(/no CEO or CTO of this company can give the final approval.*System Administrator/);
    expect(await snapshot(t.run)).toMatchObject({ status: "submitted", approved: 0 });
  });

  it("someone who takes part after the run reached them is moved off the step, so the queue names another executive", async () => {
    const t = await prepared("check", "ceo", "company");
    await t.participate(t.U.fin);                                                          // checked by ordinary Finance first
    await as(t.U.hr, `select submit_payroll_run($1)`, [t.run]);
    const [finance] = await steps(t.run);
    await db.seed(`update approvals set approver_id = '${t.U.fin}' where id = '${finance!.id}'`);
    await db.seed(`update user_roles set granted_at = now() - interval '90 days' where user_id = '${t.who}' and role = 'ceo'`);
    await decidePayrollStep(db, t.U.fin, finance!.id);
    expect((await steps(t.run))[1]!.approver_id).toBe(t.who);
    await db.seed(`update compensation_details set base_salary = 4100 where employee_id = '${t.emp}'`);   // the terms change, so the check is open again
    await t.participate(t.who);
    expect((await steps(t.run))[1]!.approver_id).toBe(t.U.ceo);
  });
});

// Row 115: a month shared by two employments stays shared after a second rehire. Period 1 ends 15 October on AED 2,000; period 2 runs 28 October to
// 15 November on AED 3,100; period 3 begins 25 November on AED 4,200. Periods and pay records are seeded.
describe("a shared month keeps each employment's pay after a second rehire", () => {
  async function history(septemberPaid: boolean) {
    const t = await shared(false);
    const contract = (from: string, version: number, current: boolean) => db.seed(`update employment_contracts set is_current = false where employee_id = '${t.emp}';
      insert into employment_contracts (employee_id, contract_type, start_date, version_no, is_current, created_by) values ('${t.emp}', (enum_range(null::contract_type))[1], '${from}', ${version}, ${current}, '${t.U.hr}')`);
    const pay = (from: string, base: number) => db.seed(`update compensation_details set is_current = false where employee_id = '${t.emp}';
      insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values ('${t.emp}', '${from}', ${base}, 'AED', true, '${t.U.hr}')`);
    const period = (no: number, from: string, to: string, back: string) => replica(`insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status) values ('${t.emp}', '${t.C}', ${no}, '${from}', '${to}', '${back}', 'Fictional return', '${t.U.hr}', 0, 0, 'none');
      update employees set hire_date = '${back}' where id = '${t.emp}'`);
    await contract("2024-01-01", 1, true);
    if (septemberPaid) {
      const sep = randomUUID();
      await replica(`insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${sep}', '${t.C}', 9, 2026, 'approved', '${t.U.hr}');
        insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency) values ('${sep}', '${t.emp}', 'basic_salary', 2000, 'AED')`);
    }
    await period(1, "2024-01-01", "2026-10-15", "2026-10-28");
    await pay("2026-10-28", 3100); await contract("2026-10-28", 2, true);
    const record = (run: string, amount: number) => as(t.U.fin, `select payroll_record_review_decision($1, $2, 'pay_amount', $3, 'Fictional part month')`, [run, t.emp, amount]);
    const refresh = (run: string) => as(t.U.hr, `select count(*) from generate_payroll_export_lines($1)`, [run]);
    const secondRehire = async () => { await period(2, "2026-10-28", "2026-11-15", "2026-11-25"); await pay("2026-11-25", 4200); await contract("2026-11-25", 3, true); };
    const detail = async (run: string) => (await t.list(run)).map((r) => {
      const x = r as unknown as { terms: { part?: string; base_salary: number; basic_line: number; contract_version: number | null; employment_from?: string; employment_to?: string | null } | null; checked_at: string | null };
      return x.terms ? [x.terms.part ?? "whole", x.terms.base_salary, x.terms.basic_line, x.terms.contract_version, x.terms.employment_from ?? null, x.terms.employment_to ?? null, Boolean(x.checked_at)] : ["nothing to check"];
    });
    const stored = async (run: string) => admin(`select (select count(*)::int from payroll_salary_splits where run_id = '${run}') as splits, (select count(*)::int from payroll_first_salary_checks where run_id = '${run}') as checks,
      (select string_agg(amount::text, ',') from payroll_export_lines where run_id = '${run}' and employee_id = '${t.emp}') as line`);
    /** The real route: HR submits, Finance forwards, the CEO approves. */
    const approveForReal = async (run: string) => {
      await as(t.U.hr, `select submit_payroll_run($1)`, [run]);
      for (const by of [t.U.fin, t.U.ceo]) {
        const step = (await admin(`select id from approvals where entity_id = '${run}' and decision = 'pending' order by step_order limit 1`))[0]!.id as string;
        await db.seed(`update approvals set approver_id = '${by}' where id = '${step}'`);
        await decidePayrollStep(db, by, step);
      }
      return (await admin(`select status::text from payroll_export_runs where id = '${run}'`))[0]!.status;
    };
    return { ...t, record, refresh, secondRehire, detail, stored, approveForReal };
  }
  const unsplit = (line: number) => [["unsplit", 3100, line, 2, "2026-10-28", null, false]];

  it("old-only AED 967.74: re-entered after the refresh, it is checked on the first period's terms, and November still asks for period 2", async () => {
    const t = await history(false);
    const oct = await t.run(10, 2026);
    await t.record(oct, 967.74);
    await t.secondRehire();
    await t.refresh(oct);
    expect((await t.stored(oct))[0]).toEqual({ splits: 0, checks: 0, line: null });                    // held for Finance, nothing carried over
    await t.record(oct, 967.74);
    expect(await t.detail(oct)).toEqual(unsplit(967.74));
    await expect(t.approveForReal(oct)).rejects.toThrow(/first salary of 1 person/);
    await t.split(oct, 967.74);
    expect(await t.detail(oct)).toEqual([["earlier", 2000, 967.74, 1, "2024-01-01", "2026-10-15", false]]);
    await expect(t.pass(oct, "earlier", 3100, "2026-10-28")).rejects.toThrow(/does not match the pay record/);
    await t.pass(oct, "earlier", 2000, "2024-01-01");
    const fin = (await admin(`select id from approvals where entity_id = '${oct}' and decision = 'pending'`))[0]!.id as string;
    await decidePayrollStep(db, t.U.fin, fin);
    await decidePayrollStep(db, t.U.ceo, (await admin(`select id from approvals where entity_id = '${oct}' and decision = 'pending'`))[0]!.id as string);
    const nov = await t.run(11, 2026);
    await t.record(nov, 1000);
    await t.split(nov, 1000);                                                                          // all of it for period 2
    expect(await t.detail(nov)).toEqual([["earlier", 3100, 1000, 2, "2026-10-28", "2026-11-15", false]]);  // October paid period 1 only
  });

  it("mixed AED 1,367.74 split and checked before the rehire: the same record holds again, only the AED 400 proves period 2, nothing is checked twice", async () => {
    const t = await history(false);
    const oct = await t.run(10, 2026);
    await t.record(oct, 1367.74);                                                                     // Finance's own review decision
    await t.split(oct, 967.74);
    await t.pass(oct, "earlier", 2000, "2024-01-01");
    await t.pass(oct, "current", 3100, "2026-10-28");
    await t.secondRehire();
    await t.refresh(oct);
    expect((await t.stored(oct))[0]).toEqual({ splits: 1, checks: 2, line: null });                    // the audit trail is kept
    await t.record(oct, 1367.74);
    expect(await t.detail(oct)).toEqual([["earlier", 2000, 967.74, 1, "2024-01-01", "2026-10-15", true], ["current", 3100, 400, 2, "2026-10-28", null, true]]);
    expect((await t.stored(oct))[0]).toEqual({ splits: 1, checks: 2, line: "1367.74" });
    expect(await t.approveForReal(oct)).toBe("approved");
    const nov = await t.run(11, 2026);
    await t.record(nov, 1000);
    await t.split(nov, 1000);
    expect(await t.detail(nov)).toEqual([["nothing to check"]]);
  });

  it("approved and checked before the second rehire: the proof still stands, so export, send and statement release stay open", async () => {
    const t = await history(false);
    const oct = await t.run(10, 2026);
    await t.record(oct, 1367.74);
    await t.split(oct, 967.74);
    await t.pass(oct, "earlier", 2000, "2024-01-01");
    await t.pass(oct, "current", 3100, "2026-10-28");
    expect(await t.approveForReal(oct)).toBe("approved");
    await t.secondRehire();
    expect(await t.open(oct)).toBe(0);
    // the export guard answers before the table's own checks: reaching the missing-column refusal means no first-salary hold stopped the file
    await expect(db.seed(`insert into payroll_run_exports (run_id) values ('${oct}')`)).rejects.toThrow(/null value in column/);
    await db.seed(`update payroll_export_runs set sent_at = now() where id = '${oct}'`);
    const v = (await as(t.U.fin, `select payroll_run_version('${oct}') as v`).catch(async () => admin(`select payroll_run_version('${oct}') as v`)))[0]!.v;
    expect((await as(t.U.fin, `select payroll_release_statements($1, $2, null) as r`, [oct, v]))[0]!.r).toBeTruthy();
    expect((await admin(`select count(*)::int as n from payroll_statement_releases where run_id = '${oct}' and employee_id = '${t.emp}'`))[0]!.n).toBe(1);
  });

  it("a different amount on re-entry holds only that person for a new split", async () => {
    const t = await history(false);
    const oct = await t.run(10, 2026);
    await t.record(oct, 1367.74);                                                                     // Finance's own review decision
    await t.split(oct, 967.74);
    await t.secondRehire();
    await t.refresh(oct);
    await t.record(oct, 1300);
    expect(await t.detail(oct)).toEqual(unsplit(1300));
    expect((await t.list(oct))[0]!.split).toMatchObject({ recorded: false, outdated: true });
    expect((await t.stored(oct))[0]).toMatchObject({ splits: 1 });
  });

  it("September already paid: period 1 needs no check, period 2 still does in November", async () => {
    const t = await history(true);
    const oct = await t.run(10, 2026);
    await t.record(oct, 967.74);
    await t.secondRehire();
    await t.refresh(oct);
    await t.record(oct, 967.74);
    expect(await t.detail(oct)).toEqual(unsplit(967.74));
    await t.split(oct, 967.74);
    expect(await t.detail(oct)).toEqual([["nothing to check"]]);
    expect(await t.approveForReal(oct)).toBe("approved");
    const nov = await t.run(11, 2026);
    await t.record(nov, 1000);
    await t.split(nov, 1000);
    expect(await t.detail(nov)).toEqual([["earlier", 3100, 1000, 2, "2026-10-28", "2026-11-15", false]]);
  });

  it("three employments in one month are held, cannot be divided, and 'no salary line' clears the hold", async () => {
    const t = await history(false);
    await t.secondRehire();
    await replica(`update employment_periods set end_date = '2026-10-05' where employee_id = '${t.emp}' and period_no = 1;
      update employment_periods set start_date = '2026-10-10', end_date = '2026-10-20' where employee_id = '${t.emp}' and period_no = 2;
      update employees set hire_date = '2026-10-25' where id = '${t.emp}'`);
    const oct = await t.run(10, 2026);
    await t.record(oct, 900);
    expect((await t.list(oct)).map((r) => r.terms!.part)).toEqual(["unsplit"]);
    await expect(t.split(oct, 400)).rejects.toThrow(/More than two employments/);
    await as(t.U.fin, `select payroll_record_review_decision($1, $2, 'no_salary_line', null, 'Fictional: paid outside this run, reference F-2')`, [oct, t.emp]);
    expect(await t.open(oct)).toBe(0);
  });
});
