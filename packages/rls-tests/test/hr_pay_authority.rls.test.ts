/** Round A decisions 5-7 (rows 115 and 116): pay terms need a global CEO/CTO authority and a Finance check; a corrected last day needs a CEO/CTO. All data fictional. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
let hr: Person, finance: Person, ceo: Person, cto: Person;
const run = (p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows);
const scalar = async <T,>(sql: string) => (await db.seed(sql)).rows[0] as T;
const founder = async (role: "ceo" | "cto") => {
  const p = await fx.newPerson(COMPANY_AE, "AE");
  await db.seed(`insert into user_roles (user_id, role) values ('${p.userId}', '${role}')`);
  return p;
};
const employee = async () => {
  const p = await fx.newPerson(COMPANY_AE, "AE");
  await db.seed(`insert into compensation_details (employee_id, effective_from, base_salary, currency, allowances, created_by) values ('${p.employeeId}', '2025-01-01', 1000, 'AED', '{}'::jsonb, '${hr.userId}')`);
  return p;
};
const prepare = async (p: Person, base: number) => {
  await run(hr, "select record_employment_change($1, current_date, null, $2, null, 'Fictional review')", [p.employeeId, base]);
  return (await scalar<{ id: string }>(`select id from pay_change_approvals where employee_id = '${p.employeeId}' and status = 'waiting'`)).id;
};
const salary = async (p: Person) => Number((await scalar<{ s: string }>(`select base_salary as s from compensation_details where employee_id = '${p.employeeId}' order by effective_from desc, created_at desc limit 1`)).s);

beforeAll(async () => {
  await db.setup();
  await fx.setupDatabase();
  hr = await fx.newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  finance = await fx.newPerson(COMPANY_AE, "AE", ["finance"]);
  ceo = await founder("ceo");
  cto = await founder("cto");
}, 240_000);
afterAll(async () => { await db.teardown(); });

describe("pay terms", () => {
  it("a raise needs a founder's authority and then Finance; nothing applies in between", async () => {
    const p = await employee();
    const id = await prepare(p, 1200);
    await expect(run(finance, "select decide_pay_change($1, 'approved', null)", [id])).rejects.toThrow(/not authorised yet/);
    await expect(run(hr, "select pay_change_authorise($1)", [id])).rejects.toThrow(/Only a CEO or CTO/);
    await run(ceo, "select pay_change_authorise($1)", [id]);
    await run(ceo, "select pay_change_authorise($1)", [id]); // a repeat adds nothing
    expect((await scalar<{ n: number }>(`select count(*)::int as n from pay_term_authorities where employee_id = '${p.employeeId}'`)).n).toBe(1);
    expect(await salary(p)).toBe(1000);
    await expect(run(hr, "select decide_pay_change($1, 'approved', null)", [id])).rejects.toThrow();
    await run(finance, "select decide_pay_change($1, 'approved', null)", [id]);
    expect(await salary(p)).toBe(1200);
  });

  it("the authority is for exact terms, and a withdrawn founder role stops it", async () => {
    const p = await employee();
    const first = await prepare(p, 1300);
    await run(cto, "select pay_change_authorise($1)", [first]);
    await run(hr, "select withdraw_pay_change($1)", [first]);
    const other = await prepare(p, 1400);
    await expect(run(finance, "select decide_pay_change($1, 'approved', null)", [other])).rejects.toThrow(/not authorised yet/);
    await run(hr, "select withdraw_pay_change($1)", [other]);
    const same = await prepare(p, 1300); // the same terms again: the earlier authority still stands
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${cto.userId}' and role = 'cto'`);
    await expect(run(finance, "select decide_pay_change($1, 'approved', null)", [same])).rejects.toThrow(/not authorised yet/);
    await db.seed(`update user_roles set revoked_at = null where user_id = '${cto.userId}' and role = 'cto'`);
    await run(finance, "select decide_pay_change($1, 'approved', null)", [same]);
    expect(await salary(p)).toBe(1300);
  });

  it("the founder who checks cannot be the founder who authorised", async () => {
    const p = await employee();
    const id = await prepare(p, 1500);
    await db.seed(`insert into user_roles (user_id, role, company_id) values ('${ceo.userId}', 'finance', '${COMPANY_AE}')`);
    await run(ceo, "select pay_change_authorise($1)", [id]);
    await expect(run(ceo, "select decide_pay_change($1, 'approved', null)", [id])).rejects.toThrow(/not authorised yet/);
    await run(finance, "select decide_pay_change($1, 'approved', null)", [id]);
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${ceo.userId}' and role = 'finance'`);
  });
});

describe("founders covering HR and Finance", () => {
  const progress = async (who: Person, id: string) => ((await run(who, "select pay_change_progress() as v"))[0] as { v: Record<string, any>[] }).v.find((r) => r.id === id)!;
  const grant = (p: Person, role: string) => db.seed(`insert into user_roles (user_id, role, company_id) values ('${p.userId}', '${role}', '${COMPANY_AE}')`);
  const revoke = (p: Person, role: string) => db.seed(`update user_roles set revoked_at = now() where user_id = '${p.userId}' and role = '${role}' and company_id is not null and revoked_at is null`);

  it("the CEO covering HR prepares, the CTO authorises and Finance checks; the preparer can do neither step", async () => {
    await grant(ceo, "hr_admin");
    const p = await employee();
    await run(ceo, "select record_employment_change($1, current_date, null, 1600, null, 'Fictional cover review')", [p.employeeId]);
    const id = (await scalar<{ id: string }>(`select id from pay_change_approvals where employee_id = '${p.employeeId}' and status = 'waiting'`)).id;
    await expect(run(ceo, "select pay_change_authorise($1)", [id])).rejects.toThrow(/you prepared/);
    await expect(run(ceo, "select decide_pay_change($1, 'approved', null)", [id])).rejects.toThrow();
    await run(cto, "select pay_change_authorise($1)", [id]);
    await expect(run(ceo, "select decide_pay_change($1, 'approved', null)", [id])).rejects.toThrow();
    await run(finance, "select decide_pay_change($1, 'approved', null)", [id]);
    expect(await salary(p)).toBe(1600);
    await revoke(ceo, "hr_admin");
  });

  it("the CTO covering Finance checks what the CEO authorised, and cannot both authorise and check", async () => {
    await grant(cto, "finance");
    const p = await employee();
    const id = await prepare(p, 1700);
    await run(ceo, "select pay_change_authorise($1)", [id]);
    await run(cto, "select decide_pay_change($1, 'approved', null)", [id]);
    expect(await salary(p)).toBe(1700);
    const q = await employee();
    const other = await prepare(q, 1800);
    await run(cto, "select pay_change_authorise($1)", [other]);
    await expect(run(cto, "select decide_pay_change($1, 'approved', null)", [other])).rejects.toThrow(/not authorised yet/);
    await run(hr, "select withdraw_pay_change($1)", [other]);
    await revoke(cto, "finance");
  });

  it("a founder's own pay needs the other founder; with no eligible substitute it waits and names nobody", async () => {
    await db.seed(`insert into compensation_details (employee_id, effective_from, base_salary, currency, allowances, created_by) values ('${ceo.employeeId}', '2025-01-01', 5000, 'AED', '{}'::jsonb, '${hr.userId}')`);
    const id = await prepare(ceo, 5500);
    await expect(run(ceo, "select pay_change_authorise($1)", [id])).rejects.toThrow(/your own pay/);
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${cto.userId}' and role = 'cto' and company_id is null`);
    expect(await progress(hr, id)).toMatchObject({ founder_names: null, authorised_by: null });
    await expect(run(finance, "select decide_pay_change($1, 'approved', null)", [id])).rejects.toThrow(/not authorised yet/);
    expect(await salary(ceo)).toBe(5000);
    await db.seed(`update user_roles set revoked_at = null where user_id = '${cto.userId}' and role = 'cto' and company_id is null`);
    expect((await progress(hr, id)).founder_names).toBeTruthy();
    await run(cto, "select pay_change_authorise($1)", [id]);
    await run(finance, "select decide_pay_change($1, 'approved', null)", [id]);
    expect(await salary(ceo)).toBe(5500);
  });
});

describe("corrected last day", () => {
  it("a second HR Admin cannot approve it; a CEO can, and the person is sent a private notice", async () => {
    const hr2 = await fx.newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    const p = await employee();
    await db.seed(`update employees set employment_status = 'terminated', termination_date = current_date - 10, hire_date = '2024-01-01' where id = '${p.employeeId}'`);
    await run(hr, "select hr_request_exit_correction($1, (current_date - 8)::date, 'Fictional: handover ran longer')", [p.employeeId]);
    const id = (await scalar<{ id: string }>(`select id from employment_exit_corrections where employee_id = '${p.employeeId}'`)).id;
    await expect(run(hr2, "select hr_decide_exit_correction($1, true, null)", [id])).rejects.toThrow(/CEO or CTO/);
    await run(ceo, "select hr_decide_exit_correction($1, true, null)", [id]);
    expect((await scalar<{ n: number }>(`select count(*)::int as n from hr_correction_notices where employee_id = '${p.employeeId}' and kind = 'exit_date'`)).n).toBe(1);
  });

  it("an approved correction moves payroll and settlement to the new cutoff, keeps attendance, and a rehire starts a separate period", async () => {
    const p = await employee();
    await db.seed(`set session_replication_role = replica; update employees set employment_status = 'terminated', termination_date = '2026-03-31', hire_date = '2024-01-01' where id = '${p.employeeId}';
      insert into attendance_records (employee_id, work_date, status, hours_worked, work_mode) values ('${p.employeeId}', '2026-03-31', 'present', 8, 'office'), ('${p.employeeId}', '2026-04-01', 'present', 8, 'office');
      set session_replication_role = origin`);
    const runs: string[] = [];
    for (const m of [3, 4]) { const r = randomUUID(); runs.push(r); await db.seed(`set session_replication_role = replica; insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${r}', '${COMPANY_AE}', ${m}, 2026, 'draft', '${hr.userId}'); set session_replication_role = origin`); }
    const facts = (run: string) => db.seed(`select outcome, reason_codes[1] as why, period_facts->>'left_on' as left_on from payroll_run_inclusion_facts('${run}') where employee_id = '${p.employeeId}'`).then((r) => r.rows[0]);
    const read = async () => {
      const att = ((await run(hr, `select rpt_report('attendance', '2026-03-31', '2026-04-03', '{"employee":"${p.employeeId}"}'::jsonb, 'screen', 50, 0) as v`))[0] as { v: { rows: { date: string; hours: number }[] } }).v.rows;
      const s = ((await run(hr, "select final_settlement_view($1) as v", [p.employeeId]))[0] as { v: { live: { inputs: { employee: { termination_date: string | null; period_start: string } } } } }).v.live.inputs.employee;
      return { march: await facts(runs[0]!), april: await facts(runs[1]!), attendance: att.map((r) => [r.date, Number(r.hours)]), through: [s.period_start, s.termination_date] };
    };
    const attendance = [["2026-03-31", 8], ["2026-04-01", 8]];
    const before = { march: { outcome: "needs_review", why: "left_during_period", left_on: "2026-03-31" }, april: { outcome: "excluded", why: "left_before_period", left_on: "2026-03-31" }, attendance, through: ["2024-01-01", "2026-03-31"] };
    expect(await read()).toEqual(before);
    await run(hr, "select hr_request_exit_correction($1, '2026-04-02', 'Fictional: handover ran longer')", [p.employeeId]);
    expect(await read()).toEqual(before); // prepared, not yet approved
    const id = (await scalar<{ id: string }>(`select id from employment_exit_corrections where employee_id = '${p.employeeId}'`)).id;
    await run(ceo, "select hr_decide_exit_correction($1, true, null)", [id]);
    expect(await read()).toEqual({ march: { outcome: "needs_review", why: "left_after_period", left_on: null }, april: { outcome: "needs_review", why: "left_during_period", left_on: "2026-04-02" }, attendance, through: ["2024-01-01", "2026-04-02"] });
    await run(hr, "select hr_rehire_employee($1, '2026-05-01', 'Fictional return')", [p.employeeId]);
    const rehired = await read();
    expect([rehired.through, rehired.attendance]).toEqual([["2026-05-01", null], attendance]);
    expect((await scalar<{ n: number }>(`select count(*)::int as n from employment_exit_corrections where employee_id = '${p.employeeId}' and status = 'approved' and proposed_last_day = '2026-04-02'`)).n).toBe(1);
  });

  it("a former employee without access: HR records the written answer with where it is kept; a concern goes to review and the date changes only as approved", async () => {
    const p = await employee();
    await db.seed(`update employees set employment_status = 'terminated', termination_date = current_date - 10, hire_date = '2024-01-01' where id = '${p.employeeId}'`);
    await db.seed(`update profiles set is_active = false where id = '${p.userId}'`);
    await run(hr, "select hr_request_exit_correction($1, (current_date - 9)::date, 'Fictional: one more day worked')", [p.employeeId]);
    const id = (await scalar<{ id: string }>(`select id from employment_exit_corrections where employee_id = '${p.employeeId}'`)).id;
    await run(cto, "select hr_decide_exit_correction($1, true, null)", [id]);
    const n = await scalar<{ id: string; revision: number }>(`select id, revision from hr_correction_notices where employee_id = '${p.employeeId}' and kind = 'exit_date'`);
    await expect(run(p, "select hr_correction_respond($1, $2, 'confirm')", [n.id, n.revision])).rejects.toThrow();
    await expect(run(hr, "select hr_correction_respond($1, $2, 'concern', 'Fictional: the date is wrong')", [n.id, n.revision])).rejects.toThrow(/kept|evidence/i);
    await run(hr, "select hr_correction_respond($1, $2, 'concern', 'Fictional: the date is wrong', null, 'Fictional signed letter in the personnel file')", [n.id, n.revision]);
    expect((await scalar<{ status: string }>(`select status from hr_correction_notices where id = '${n.id}'`)).status).toBe("disputed");
    expect((await scalar<{ ok: boolean }>(`select termination_date = current_date - 9 as ok from employees where id = '${p.employeeId}'`)).ok).toBe(true);
  });
});
