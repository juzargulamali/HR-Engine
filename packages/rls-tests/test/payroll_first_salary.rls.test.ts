import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { decidePayrollStep } from "../src/payrollFixtures";

// Round A decision 6 (row 115): the first salary of a new starter is compared with the approved terms by Finance inside the payroll review.
// Fictional company, people and amounts. Runs are in order and share one database.
const C = randomUUID();
const U = { hr: randomUUID(), fin: randomUUID(), fin2: randomUUID(), ceo: randomUUID() };
const E = { joiner: randomUUID(), old: randomUUID() };
const db = new RlsTestDatabase();
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, async (q) => (await q(sql, params)).rows);
const admin = async (sql: string) => (await db.seed(sql)).rows;
let run = "";
let next = "";

const newRun = async (month: number) => {
  const id = randomUUID();
  await as(U.hr, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, 2030, $4)`, [id, C, month, U.hr]);
  await as(U.hr, `select count(*) from generate_payroll_export_lines($1)`, [id]);
  return id;
};
const list = async (user: string, id: string) => ((await as(user, `select payroll_first_salary_list($1) as l`, [id]))[0]!.l as Array<Record<string, unknown> & { employee_id: string; terms_key: string; period_start: string; terms: Record<string, unknown> }>);
const step = async (id: string, n: number) => (await admin(`select id, approver_id from approvals where entity_type = 'payroll_export_run' and entity_id = '${id}' and step_order = ${n}`))[0] as { id: string; approver_id: string };
const check = (user: string, id: string, key: string, base: number, extra: { currency?: string; from?: string; reason?: string | null } = {}) =>
  as(user, `select payroll_first_salary_check($1, $2, $3, $4, $5, $6, 'Fictional signed offer v1', $7)`, [id, E.joiner, key, base, extra.currency ?? "AED", extra.from ?? "2030-02-10", extra.reason ?? null]);

beforeAll(async () => {
  await db.setup();
  await db.seed(`
    insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Person';
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${C}', 'Fictional Cedar LLC', 'AE', 'AED');
    insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
      ('${E.joiner}', 'F-1', '${C}', 'AE', 'Fictional', 'Joiner', '2030-02-10'), ('${E.old}', 'F-2', '${C}', 'AE', 'Fictional', 'Established', '2024-01-01');
    insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${C}'), ('${U.fin}', 'finance', '${C}'), ('${U.ceo}', 'ceo', '${C}');
    insert into user_roles (user_id, role, company_id, granted_at) values ('${U.fin2}', 'finance', '${C}', now() + interval '1 minute');
    insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values
      ('${E.joiner}', '2030-02-10', 3000, 'AED', true, '${U.hr}'), ('${E.old}', '2024-01-01', 4000, 'AED', true, '${U.hr}');
  `);
  // The established person's earlier APPROVED payroll, which is what makes them established (a record of history, not of a check).
  const earlier = randomUUID();
  await db.seed(`set session_replication_role = replica;
    insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${earlier}', '${C}', 12, 2029, 'approved', '${U.hr}');
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency) values ('${earlier}', '${E.old}', 'basic_salary', 4000, 'AED');
    set session_replication_role = origin;`);
});
afterAll(async () => { await db.teardown(); });

describe("first salary check in the payroll review", () => {
  it("lists only the person with no earlier approved payroll, and Finance cannot forward the run until the terms are compared", async () => {
    run = await newRun(2);
    // A mid-month joiner is a Finance review case already: Finance records the part-month amount, and that line is what is compared.
    expect(await list(U.fin, run)).toEqual([]);
    await as(U.fin, `select payroll_record_review_decision($1, $2, 'pay_amount', 2036, 'Fictional: 19 of 28 days')`, [run, E.joiner]);
    expect((await list(U.fin, run)).map((r) => r.employee_id)).toEqual([E.joiner]);
    await as(U.hr, `select submit_payroll_run($1)`, [run]);
    const s = await step(run, 1);
    await expect(decidePayrollStep(db, s.approver_id, s.id)).rejects.toThrow(/first salary of 1 person/);
    expect((await step(run, 1)).id).toBe(s.id);
    expect(await step(run, 2)).toBeUndefined();
  });

  it("refuses the wrong person, a mismatch with the record, and a part-month line with no reason", async () => {
    const [row] = await list(U.fin, run);
    for (const who of [U.hr, U.ceo]) await expect(check(who, run, row!.terms_key, 3000)).rejects.toThrow(/Only Finance/);
    await expect(check(U.fin, run, row!.terms_key, 3100)).rejects.toThrow(/does not match the pay record/);
    await expect(check(U.fin, run, row!.terms_key, 3000, { currency: "USD" })).rejects.toThrow(/does not match/);
    await expect(check(U.fin, run, row!.terms_key, 3000, { from: "2030-02-01" })).rejects.toThrow(/does not match/);
    expect(await admin(`select 1 from payroll_first_salary_checks`)).toHaveLength(0);
    expect(Number(row!.terms.basic_line)).toBe(2036);
    await expect(check(U.fin, run, row!.terms_key, 3000)).rejects.toThrow(/how it was prorated/);
  });

  it("cover is a granted Finance role, never a title; another company's Finance and a revoked holder are refused with the form open", async () => {
    const [row] = await list(U.fin, run);
    const cto = randomUUID(), outsider = randomUUID(), other = randomUUID();
    await db.seed(`insert into auth.users (id, email) values ('${cto}', '${cto}@example.test'), ('${outsider}', '${outsider}@example.test'); update profiles set is_active = true, account_status = 'active' where id in ('${cto}', '${outsider}');
      insert into companies (id, legal_name, country_code, default_currency) values ('${other}', 'Fictional Elm LLC', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${cto}', 'cto', '${C}'), ('${outsider}', 'finance', '${other}')`);
    for (const who of [cto, outsider]) await expect(check(who, run, row!.terms_key, 3000, { reason: "Fictional" })).rejects.toThrow(/Only Finance|not found/i);
    await db.seed(`insert into user_roles (user_id, role, company_id) values ('${cto}', 'finance', '${C}')`);
    expect((await list(cto, run))[0]).toMatchObject({ can_check: true });
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${cto}' and role = 'finance'`);
    await expect(check(cto, run, row!.terms_key, 3000, { reason: "Fictional" })).rejects.toThrow(/Only Finance/);
    // Their own pay is never theirs to check.
    await db.seed(`update employees set user_id = '${U.fin}' where id = '${E.joiner}'`);
    expect((await list(U.fin, run))[0]).toMatchObject({ can_check: false });
    await db.seed(`update employees set user_id = null where id = '${E.joiner}'`);
  });

  it("records the reviewer and the exact terms, after which the run goes forward", async () => {
    const [row] = await list(U.fin, run);
    await check(U.fin, run, row!.terms_key, 3000, { reason: "Fictional: joined on the 10th" });
    const [after] = await list(U.hr, run);
    expect(after).toMatchObject({ checked_by: "Fictional Person", evidence_ref: "Fictional signed offer v1", stale: false, can_check: false });
    const s = await step(run, 1);
    await decidePayrollStep(db, s.approver_id, s.id);
    expect(await step(run, 2)).toBeDefined();
  });

  it("a later change of terms makes the check stale and stops the executive; a new check clears it", async () => {
    await db.seed(`update compensation_details set base_salary = 3200 where employee_id = '${E.joiner}'`);
    const [row] = await list(U.fin, run);
    expect(row).toMatchObject({ checked_by: null, stale: true });
    const s = await step(run, 2);
    await expect(decidePayrollStep(db, s.approver_id, s.id)).rejects.toThrow(/first salary|changed/i);
    await check(U.fin, run, row!.terms_key, 3200, { reason: "Fictional: joined on the 10th; corrected offer" });
    await db.seed(`update compensation_details set base_salary = 3000 where employee_id = '${E.joiner}'`);
  });

  it("once paid in an approved run the person is not checked again", async () => {
    await db.seed(`set session_replication_role = replica; update payroll_export_runs set status = 'approved' where id = '${run}'; set session_replication_role = origin;`);
    next = await newRun(3);
    expect(await list(U.fin, next)).toEqual([]);
  });

  it("covers a starter whose first paid month comes later, and a converted intern, without holding established staff", async () => {
    const late = randomUUID();
    await db.seed(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status) values ('${late}', 'F-3', '${C}', 'AE', 'Fictional', 'Later', '2030-05-01', 'suspended');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values ('${late}', '2030-05-01', 2500, 'AED', true, '${U.hr}')`);
    const may = await newRun(5); // left off this run
    expect((await list(U.fin, may)).map((r) => r.employee_id)).toEqual([]);
    await db.seed(`update employees set employment_status = 'active' where id = '${late}'`);
    const june = await newRun(6);
    expect((await list(U.fin, june)).map((r) => r.employee_id)).toEqual([late]);
    await db.seed(`set session_replication_role = replica;
      insert into internship_cases (employee_id, company_id, kind, status, recommended_by, recommended_note, effective_date, applied_at)
      values ('${E.old}', '${C}', 'convert', 'applied', '${U.hr}', 'Fictional conversion', '2030-06-01', now());
      set session_replication_role = origin;`);
    expect((await list(U.fin, june)).map((r) => r.employee_id).sort()).toEqual([late, E.old].sort());
  });

  it("a first paid month long after joining is still a first salary; where history cannot tell, Finance records prior-payment evidence instead", async () => {
    const delayed = randomUUID(), before = randomUUID();
    await db.seed(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${delayed}', 'F-4', '${C}', 'AE', 'Fictional', 'Delayed', '2030-01-15'), ('${before}', 'F-5', '${C}', 'AE', 'Fictional', 'Before', '2019-03-01');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by, created_at) values
        ('${delayed}', '2030-01-15', 2000, 'AED', true, '${U.hr}', '2029-01-01'), ('${before}', '2019-03-01', 2100, 'AED', true, '${U.hr}', '2019-03-01')`);
    const july = await newRun(7);
    const rows = await list(U.fin, july);
    expect(rows.find((r) => r.employee_id === delayed)).toMatchObject({ history_unclear: false });
    expect(rows.find((r) => r.employee_id === before)).toMatchObject({ history_unclear: true });
    // the form carries what was on screen: the employment period and the terms
    const shown = async (e: string) => (await list(U.fin, july)).find((r) => r.employee_id === e)!;
    const send = (who: string, e: string, row: { terms_key: string; period_start: string }) =>
      as(who, `select payroll_prior_pay_confirm($1, $2, $3, $4, 'Fictional 2029 bank statement')`, [july, e, row.terms_key, row.period_start]);
    const confirm = async (who: string, e: string) => send(who, e, await shown(e));
    await expect(confirm(U.fin, delayed)).rejects.toThrow(/history covers this period/);
    await expect(confirm(U.hr, before)).rejects.toThrow(/Only Finance/);
    const old = await shown(before);
    const stored = async () => (await admin(`select 1 from payroll_prior_pay_evidence where employee_id = '${before}'`)).length;
    // rehired (a new employment period) after the form was opened
    await db.seed(`update employees set hire_date = '2029-05-01' where id = '${before}'`);
    await expect(send(U.fin, before, old)).rejects.toThrow(/changed after you opened it/);
    await db.seed(`update employees set hire_date = '2019-03-01' where id = '${before}'`);
    // converted after the form was opened
    await db.seed(`set session_replication_role = replica; insert into internship_cases (employee_id, company_id, kind, status, recommended_by, recommended_note, effective_date, applied_at)
      values ('${before}', '${C}', 'convert', 'applied', '${U.hr}', 'Fictional conversion', '2029-07-01', now()); set session_replication_role = origin;`);
    await expect(send(U.fin, before, old)).rejects.toThrow(/changed after you opened it/);
    await db.seed(`set session_replication_role = replica; delete from internship_cases where employee_id = '${before}'; set session_replication_role = origin;`);
    // new pay terms after the form was opened
    await db.seed(`insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values ('${before}', '2030-07-01', 2200, 'AED', false, '${U.hr}')`);
    await expect(send(U.fin, before, old)).rejects.toThrow(/changed after you opened it/);
    expect(await stored()).toBe(0);
    await db.seed(`set session_replication_role = replica; delete from compensation_details where employee_id = '${before}' and base_salary = 2200; set session_replication_role = origin;`);
    await expect(as(U.fin, `select payroll_prior_pay_confirm($1, $2, 'Older page')`, [july, before])).rejects.toThrow(/does not exist/);
    const fresh = await shown(before);
    await send(U.fin, before, fresh);
    await send(U.fin, before, fresh);
    expect(await stored()).toBe(1);
    expect((await list(U.fin, july)).map((r) => r.employee_id)).not.toContain(before);
    expect(await admin(`select 1 from payroll_first_salary_checks where employee_id = '${before}'`)).toHaveLength(0);
  });

  it("a run approved before the check cannot be marked sent or give its file; the check is allowed on it and rewrites no approval", async () => {
    const e = randomUUID();
    await db.seed(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${e}', 'F-6', '${C}', 'AE', 'Fictional', 'Inflight', '2030-08-01');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values ('${e}', '2030-08-01', 1500, 'AED', true, '${U.hr}')`);
    const aug = await newRun(8);
    await db.seed(`set session_replication_role = replica; update payroll_export_runs set status = 'approved' where id = '${aug}'; set session_replication_role = origin;`);
    const send = () => as(U.fin, `update payroll_export_runs set sent_at = now() where id = $1 returning id`, [aug]);
    const file = () => as(U.fin, `select payroll_reconciliation_export($1)`, [aug]);
    const approvals = async () => admin(`select id, decision, decided_at from approvals where entity_id = '${aug}' order by id`);
    const kept = await approvals();
    await expect(send()).rejects.toThrow(/on hold: Finance has not checked the first salary/);
    await expect(file()).rejects.toThrow(/on hold: Finance has not checked/);
    for (const r of await list(U.fin, aug)) await as(U.fin, `select payroll_first_salary_check($1, $2, $3, $4, 'AED', $5, 'Fictional offer', 'Fictional')`,
      [aug, r.employee_id, r.terms_key, r.terms.base_salary, r.terms.effective_from]);
    await file();
    expect(await send()).toHaveLength(1);
    expect(await approvals()).toEqual(kept);
  });

  it("a founder who made the check cannot give that run its final decision; a rehired person is checked again", async () => {
    const e = randomUUID(), cto = randomUUID();
    await db.seed(`insert into auth.users (id, email) values ('${cto}', '${cto}@example.test'); update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Cover' where id = '${cto}';
      insert into user_roles (user_id, role) values ('${cto}', 'cto'); insert into user_roles (user_id, role, company_id) values ('${cto}', 'finance', '${C}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${e}', 'F-7', '${C}', 'AE', 'Fictional', 'Returner', '2030-09-01');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by) values ('${e}', '2030-09-01', 1700, 'AED', true, '${U.hr}');
      set session_replication_role = replica; insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency)
        select id, '${e}', 'basic_salary', 900, 'AED' from payroll_export_runs where company_id = '${C}' and period_year = 2029; set session_replication_role = origin;`);
    const sep = await newRun(9);
    const row = (await list(cto, sep)).find((r) => r.employee_id === e)!;
    expect(row).toMatchObject({ history_unclear: false, can_check: true }); // paid in an earlier employment period only
    for (const r of await list(cto, sep)) await as(cto, `select payroll_first_salary_check($1, $2, $3, $4, 'AED', $5, 'Fictional offer', 'Fictional')`,
      [sep, r.employee_id, r.terms_key, r.terms.base_salary, r.terms.effective_from]);
    await as(U.hr, `select submit_payroll_run($1)`, [sep]);
    const s = await step(sep, 1);
    await decidePayrollStep(db, s.approver_id, s.id);
    const last = await step(sep, 2);
    await db.seed(`update approvals set approver_id = '${cto}' where id = '${last.id}'`);
    await expect(decidePayrollStep(db, cto, last.id)).rejects.toThrow(/another CEO or CTO decides it|You checked a first salary/);
  });

  it("a covering CEO or CTO who records that someone was paid before cannot also give that run its final decision; another one can", async () => {
    const e = randomUUID(), cover = randomUUID();
    await db.seed(`insert into auth.users (id, email) values ('${cover}', '${cover}@example.test'); update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Second Cover' where id = '${cover}';
      insert into user_roles (user_id, role) values ('${cover}', 'cto'); insert into user_roles (user_id, role, company_id) values ('${cover}', 'finance', '${C}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${e}', 'F-8', '${C}', 'AE', 'Fictional', 'Longserving', '2019-03-01');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, is_current, created_by, created_at) values ('${e}', '2019-03-01', 1900, 'AED', true, '${U.hr}', '2019-03-01')`);
    const oct = await newRun(10);
    const row = (await list(cover, oct)).find((r) => r.employee_id === e)! as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(row).toMatchObject({ history_unclear: true, can_check: true });
    await as(cover, `select payroll_prior_pay_confirm($1, $2, $3, $4, 'Fictional 2029 bank statement')`, [oct, e, row.terms_key, row.period_start]);
    for (const r of await list(U.fin, oct)) if (!(r as Record<string, unknown>).checked_at) await as(U.fin, `select payroll_first_salary_check($1, $2, $3, $4, 'AED', $5, 'Fictional offer', 'Fictional')`,
      [oct, r.employee_id, r.terms_key, r.terms.base_salary, r.terms.effective_from]);
    await as(U.hr, `select submit_payroll_run($1)`, [oct]);
    const first = await step(oct, 1);
    await decidePayrollStep(db, first.approver_id, first.id);
    const last = await step(oct, 2);
    await db.seed(`update approvals set approver_id = '${cover}' where id = '${last.id}'`);
    await expect(decidePayrollStep(db, cover, last.id)).rejects.toThrow(/another CEO or CTO decides it/);
    await db.seed(`update approvals set approver_id = '${U.ceo}' where id = '${last.id}'`);
    await decidePayrollStep(db, U.ceo, last.id);
    expect((await admin(`select status::text as s from payroll_export_runs where id = '${oct}'`))[0]).toEqual({ s: "approved" });
  });

  it("switched off, approvals behave as before", async () => {
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('first_salary_check', false, 'test') on conflict (key) do update set enabled = false`);
    await db.seed(`set session_replication_role = replica; update payroll_export_runs set status = 'draft' where id = '${run}'; set session_replication_role = origin;`);
    const id = await newRun(4);
    await as(U.hr, `select submit_payroll_run($1)`, [id]);
    const s = await step(id, 1);
    await decidePayrollStep(db, s.approver_id, s.id);
    expect(await step(id, 2)).toBeDefined();
  });
});
