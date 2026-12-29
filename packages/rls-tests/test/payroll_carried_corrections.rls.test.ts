import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE } from "../src/payrollFixtures";

// Late leave payroll corrections (migrations 20270126000600 and 20270126000800; correction of 24 December 2026), against a real Postgres.
// Fictional data only. What is proved here, through the functions the app calls and through direct signed-in writes:
//   1. a leave pay correction carried to a payroll run is nobody's to add, change, remove or relink; the only way to change it is the
//      authorised withdrawal of its source, with history, and never on an approved run;
//   2. a paid-month difference is carried only with HR's own classification of the leave; Finance's figure waits as a proposal until then;
//      findings live where Finance works, never on the review record the employee can read;
//   3. a draft generated before a correction became due cannot be relied on; a month Finance knows differs is held, returned or released
//      with a reason; a changed statement is never reported as a repeat of the first.
const CO = randomUUID();
const OTHER = randomUUID();
const U = {
  hr: randomUUID(), fin: randomUUID(), ceo: randomUUID(), cto: randomUUID(), emp: randomUUID(), emp2: randomUUID(), mgr: randomUUID(), finAlt: randomUUID(),
  hrFin: randomUUID(), sys: randomUUID(), oHr: randomUUID(), oFin: randomUUID(), oCeo: randomUUID(),
};
const E = Object.fromEntries(Object.keys(U).map((k) => [k, randomUUID()])) as Record<keyof typeof U, string>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = new RlsTestDatabase();
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
const attempt = async (user: string, sql: string, params: unknown[] = []) => {
  try { const r = await as(user, sql, params); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[] }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, hint: (e as { hint?: string }).hint, message: String((e as Error).message) }; }
};

let period = 0;
/** A fresh company period for each case: (month, year). */
const nextPeriod = () => { period += 1; return { m: ((period - 1) % 12) + 1, y: 2040 + Math.floor((period - 1) / 12) }; };
const newRun = async (user: string, p = nextPeriod(), company = CO) => {
  const id = randomUUID();
  await as(user, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, company, p.m, p.y, user]);
  return id;
};
const generate = (user: string, run: string) => attempt(user, `select count(*)::int as n from generate_payroll_export_lines($1)`, [run]);
const submit = (user: string, run: string) => attempt(user, `select submit_payroll_run($1) as r`, [run]);
const state = async (user: string, run: string) => (await as(user, `select payroll_run_state($1) as s`, [run])).rows[0]!.s as Row;
const prepare = (user: string, run: string, stage: string, decision: string, reason: string | null, version: string | null) =>
  attempt(user, `select payroll_decide_prepare($1, $2, $3, $4, $5) as r`, [run, stage, decision, reason, version]);
/** The app's two requests: prepare with the version on the person's screen, then the decision itself. */
const go = async (user: string, run: string, stage: "finance" | "executive", decision: "approved" | "rejected" = "approved", reason: string | null = null) => {
  let version: string | null = null;
  try { version = (await state(user, run)).version; } catch { /* not theirs to read: prepare answers */ }
  const p = await prepare(user, run, stage, decision, reason, version);
  if (!p.ok) return p;
  const r = p.rows[0]!.r as Row;
  if (r.replayed) return { ok: true as const, replayed: true, rows: p.rows, rowCount: 1 };
  const d = await attempt(user, `select decide_leave_approval($1, $2::approval_decision, $3)`, [r.approval_id, decision, reason]);
  return d.ok ? { ...d, replayed: false } : d;
};
const run = async (id: string) => (await admin(`select status::text as status, generated_by, submitted_by, submitted_at is not null as submitted, finance_checked_by, checked_version, authorized_by, authorized_at is not null as authorised,
    sent_at is not null as sent, sent_by, replaces_run_id, (select count(*)::int from payroll_export_lines l where l.run_id = r.id) as lines from payroll_export_runs r where id = '${id}'`))[0]!;
const steps = (id: string) => admin(`select a.id, a.step_order, a.decision::text as decision, a.approver_id, a.comments from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = '${id}' order by a.step_order, a.created_at`);
/** HR prepares and submits a run with everybody's ordinary lines; returns its id. */
const submitted = async (by = U.hr) => {
  const id = await newRun(by);
  expect(await generate(by, id)).toMatchObject({ ok: true });
  expect(await submit(by, id)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
  return id;
};
const setRole = (user: string, role: string, on: boolean, company = CO) => on
  ? admin(`update user_roles set revoked_at = null where user_id = '${user}' and role = '${role}' and company_id = '${company}'`)
  : admin(`update user_roles set revoked_at = now() where user_id = '${user}' and role = '${role}' and company_id = '${company}'`);
const manualLine = (runId: string, employee: string, amount = 250) => admin(`insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual, created_by)
  values ('${runId}', '${employee}', 'bonus', 'Fictional bonus', ${amount}, 'AED', true, '${U.finAlt}')`);

beforeAll(async () => {
  await db.setup();
  const people = Object.keys(U) as (keyof typeof U)[];
  const company = (k: keyof typeof U) => (k.startsWith("o") ? OTHER : CO);
  await db.seed(`
    insert into auth.users (id, email) values ${people.map((k) => `('${U[k]}', '${k}@carried.example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active' where id in (${people.map((k) => `'${U[k]}'`).join(",")});
    ${people.map((k) => `update profiles set full_name = 'Fictional ${k}' where id = '${U[k]}';`).join("\n")}
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Carried LLC', 'AE', 'AED'), ('${OTHER}', 'Fictional Other Carried LLC', 'AE', 'AED');
    insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
      ${people.filter((k) => k !== "sys").map((k, i) => `('${E[k]}', '${U[k]}', 'PR-${i}', '${company(k)}', 'AE', 'Fictional', '${k}', '2024-01-01')`).join(",")};
    insert into user_roles (user_id, role, company_id, granted_at) values
      ('${U.hr}', 'hr_admin', '${CO}', now() - interval '90 days'), ('${U.fin}', 'finance', '${CO}', now() - interval '90 days'),
      ('${U.ceo}', 'ceo', '${CO}', now() - interval '90 days'), ('${U.cto}', 'cto', '${CO}', now() - interval '60 days'),
      ('${U.mgr}', 'line_manager', '${CO}', now() - interval '90 days'), ('${U.sys}', 'sys_admin', null, now() - interval '90 days'),
      ('${U.hrFin}', 'hr_admin', '${CO}', now() - interval '30 days'), ('${U.hrFin}', 'finance', '${CO}', now() - interval '30 days'),
      ('${U.finAlt}', 'finance', '${CO}', now() - interval '20 days'),
      ('${U.oHr}', 'hr_admin', '${OTHER}', now() - interval '90 days'), ('${U.oFin}', 'finance', '${OTHER}', now() - interval '95 days'), ('${U.oCeo}', 'ceo', '${OTHER}', now() - interval '95 days');
    update user_roles set revoked_at = now() where user_id in ('${U.hrFin}', '${U.finAlt}');   -- brought in by the cases that need them
    update employees set manager_id = '${E.mgr}' where id in ('${E.emp}', '${E.emp2}');
    -- a fictional leave policy, so that fictional late leave requests can be recorded for the leave cases
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 401, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${U.hr}', '${U.ceo}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 401;
    insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by)
      select e.id, '2024-01-01', 3000 + 100 * row_number() over (order by e.employee_number), '{}', 'AED', true, case when e.id = '${E.hr}' then '${U.sys}'::uuid else '${U.hr}'::uuid end
        from employees e where e.company_id in ('${CO}', '${OTHER}');
  `);
  await db.seed(RECORD_PAID_BEFORE);
}, 180_000);
afterAll(async () => { await db.teardown(); });

// Late leave payroll corrections (rows 94 and 96; correction of 24 December 2026). Fictional data only.
const leaveFor = async (employee: string, runId: string, status = "submitted") => (await admin<{ id: string }>(`
  insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, reason, status, submitted_at)
    select '${employee}', 'sick', make_date(r.period_year, r.period_month, 10), make_date(r.period_year, r.period_month, 10), 1, 'Fictional', '${status}', now() from payroll_export_runs r where r.id = '${runId}' returning id`))[0]!.id;
const keyOf = async (leaveId: string) => (await admin<{ k: string }>(`select o.basis ->> 'key' as k from leave_request_reviews_outstanding('${leaveId}') o where o.kind = 'closed_period'`))[0]!.k;
const agree = async (leaveId: string, rec: Row | null = null, by = U.fin) =>
  attempt(by, `select leave_decide_request_review($1, 'closed_period', 'agreed', null, $2, $3::jsonb) as r`, [leaveId, await keyOf(leaveId), rec === null ? null : JSON.stringify(rec)]);
const monthOf = async (runId: string) => { const p = (await admin<{ y: number; m: number }>(`select period_year as y, period_month as m from payroll_export_runs where id = '${runId}'`))[0]!; return `${p.y}-${String(p.m).padStart(2, "0")}`; };
/** A month that was approved and marked as sent. */
const sentRun = async () => {
  const id = await submitted();
  expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
  expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: true });
  await as(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [id]);
  return id;
};
const approveLeave = (leaveId: string) => admin(`update leave_requests set status = 'approved', decided_at = now() where id = '${leaveId}'`); // FIXTURE: the manager's final approval
const carried = (runId: string) => admin(`select id, component_code, amount::float8 as amount, currency, is_manual, employee_id, source_reference_id from payroll_export_lines where run_id = '${runId}' and source_reference_type = 'leave_pay_adjustment' order by id`);
const adjustments = (leaveId: string) => admin(`select id, direction, amount::float8 as amount, currency, status, authorisation from leave_payroll_adjustments where leave_request_id = '${leaveId}' order by recorded_at`);

/** FIXTURE: HR's own agreement to this leave as it is recorded (what an HR review of a late or probation request leaves behind). */
const hrAgreed = (leaveId: string, employee: string, by = U.hr, kind = "older_than_seven_days") => admin(`insert into leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis, status, decided_by, decided_at)
  select '${leaveId}', '${employee}', '${CO}', '${kind}', 'hr_admin', jsonb_build_object('key', md5('${kind}' || '|' || concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, false, false))), 'agreed', '${by}', now() from leave_requests r where r.id = '${leaveId}'`);
const findings = (leaveId: string) => admin(`select id, finding, status, amount::float8 as amount, currency, reason, authorisation, hr_decision, adjustment_id, released_at is not null as released, resolution, jsonb_array_length(history) as events,
  to_char(make_date(period_year, period_month, 1), 'YYYY-MM') as month from leave_pay_findings where leave_request_id = '${leaveId}' order by recorded_at, id`);
const toAct = async (user: string) => (await as(user, `select leave_pay_findings_to_act() as l`)).rows[0]!.l as Row[];
const resolve = (user: string, findingId: string, res: Row) => attempt(user, `select leave_pay_finding_resolve($1, $2::jsonb) as r`, [findingId, JSON.stringify(res)]);
const hrConfirm = (user: string, findingId: string, decision = "confirmed", note: string | null = null) => attempt(user, `select leave_pay_finding_hr_confirm($1, $2, $3) as r`, [findingId, decision, note]);
const withdraw = (user: string, adj: string, reason = "Fictional: recorded against the wrong day") => attempt(user, `select leave_payroll_adjustment_withdraw($1, $2) as r`, [adj, reason]);
const changes = async (user: string, runId: string) => (await as(user, `select employee_id, change_kind, material from payroll_run_changes_since_check($1)`, [runId])).rows as Row[];
const replace = async (runId: string) => ((await as(U.hr, `select payroll_replace_rejected_run($1) as r`, [runId])).rows[0]!.r as Row).run_id as string;
const RECOVER = { finding: "recover", payment_confirmed: true, amount: 300, currency: "AED", reason: "Fictional: unpaid day paid", authorisation: "Fictional: written consent of 3 June" };
const UNDERPAID = { finding: "underpaid", payment_confirmed: true, amount: 120, currency: "AED", reason: "Fictional: paid short" };
/** A paid month, a leave in it that HR has agreed to, Finance's verified figure, and the manager's final approval: one open carried correction. */
const carriedCorrection = async (employee: string, rec: Row = UNDERPAID) => {
  const paid = await sentRun();
  const month = await monthOf(paid);
  const leave = await leaveFor(employee, paid);
  await hrAgreed(leave, employee);
  expect(await agree(leave, { [month]: rec })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 1, needs_hr_classification: false }) }] });
  await approveLeave(leave);
  return { paid, month, leave, adj: (await adjustments(leave))[0]!.id as string };
};
// Each case leaves nothing for the next one to carry: what is still open and on no run is withdrawn as a fixture.
afterEach(async () => {
  await admin(`update leave_payroll_adjustments a set status = 'withdrawn', withdrawn_at = now(), withdrawn_by = '${U.fin}', withdrawn_reason = 'Fictional: end of test case'
    where a.status = 'open' and not exists (select 1 from payroll_export_lines l where l.source_reference_type = 'leave_pay_adjustment' and l.source_reference_id = a.id)`);
});

describe("the three defects found by QA on tree b805a8a7 (each failed there)", () => {
  it("1. a carried AED 300 recovery on the next draft cannot be changed, removed, manufactured or relinked by a direct write", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const leave = await leaveFor(E.finAlt, paid);
    await admin(`insert into leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis, status, decided_by, decided_at)
      select '${leave}', '${E.finAlt}', '${CO}', 'older_than_seven_days', 'hr_admin', jsonb_build_object('key', md5('older_than_seven_days' || '|' || concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, false, false))), 'agreed', '${U.hr}', now() from leave_requests r where r.id = '${leave}'`); // HR's own agreement to this leave
    expect(await agree(leave, { [month]: { finding: "recover", payment_confirmed: true, amount: 300, currency: "AED", reason: "Fictional: unpaid day paid", authorisation: "Fictional: written consent of 3 June" } })).toMatchObject({ ok: true });
    await approveLeave(leave);
    const next = await newRun(U.hr);
    expect(await generate(U.hr, next)).toMatchObject({ ok: true });
    const before = await carried(next);
    expect(before).toMatchObject([{ component_code: "deduction", amount: -300, currency: "AED", is_manual: false, employee_id: E.finAlt }]);
    const line = before[0]!.id as string;
    await setRole(U.finAlt, "finance", true);
    try {
      for (const who of [U.fin, U.finAlt]) { // another Finance person, and the person the deduction concerns
        expect(await attempt(who, `update payroll_export_lines set amount = -900, is_manual = true where id = $1`, [line]), "edit").toMatchObject({ ok: false });
        expect(await attempt(who, `update payroll_export_lines set amount = 300 where id = $1`, [line]), "direction").toMatchObject({ ok: false });
        expect(await attempt(who, `update payroll_export_lines set employee_id = $2 where id = $1`, [line, E.emp]), "employee").toMatchObject({ ok: false });
        expect(await attempt(who, `update payroll_export_lines set source_reference_id = gen_random_uuid() where id = $1`, [line]), "relink").toMatchObject({ ok: false });
        expect(await attempt(who, `delete from payroll_export_lines where id = $1`, [line]), "delete").toMatchObject({ ok: false });
        expect(await attempt(who, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual, source_reference_type, source_reference_id)
          values ($1, $2, 'other_allowance', 'Fictional', 500, 'AED', false, 'leave_pay_adjustment', gen_random_uuid())`, [next, E.emp]), "manufacture").toMatchObject({ ok: false });
      }
    } finally { await setRole(U.finAlt, "finance", false); }
    expect(await carried(next)).toEqual(before);
  });

  it("2. an on-time request of an employee outside probation has no HR review: a paid-month difference is NOT carried on Finance's word alone", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const leave = await leaveFor(E.emp, paid);
    expect(await admin(`select kind from leave_request_reviews where leave_request_id = '${leave}' and reviewer_role = 'hr_admin'`)).toEqual([]);
    await agree(leave, { [month]: { finding: "underpaid", payment_confirmed: true, amount: 210.5, currency: "AED", reason: "Fictional: one day paid short" } });
    await approveLeave(leave); // a manager approving (late or not) is not an HR classification
    expect(await adjustments(leave)).toEqual([]);
    const next = await newRun(U.hr);
    await generate(U.hr, next);
    expect(await carried(next)).toEqual([]);
  });

  it("3. April is generated first; a March difference becomes eligible afterwards: April cannot be submitted without a re-check", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const april = await newRun(U.hr);
    expect(await generate(U.hr, april)).toMatchObject({ ok: true });
    const leave = await leaveFor(E.emp2, paid);
    await admin(`insert into leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis, status, decided_by, decided_at)
      select '${leave}', '${E.emp2}', '${CO}', 'older_than_seven_days', 'hr_admin', jsonb_build_object('key', md5('older_than_seven_days' || '|' || concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, false, false))), 'agreed', '${U.hr}', now() from leave_requests r where r.id = '${leave}'`);
    expect(await agree(leave, { [month]: { finding: "underpaid", payment_confirmed: true, amount: 120, currency: "AED", reason: "Fictional: paid short" } })).toMatchObject({ ok: true });
    await approveLeave(leave);
    expect(await carried(april)).toEqual([]);
    expect(await submit(U.hr, april)).toMatchObject({ ok: false, code: "23514" });
    expect((await run(april)).status).toBe("draft");
  });
});

describe("1. a carried correction is protected through payroll", () => {
  it("money owed to staff is locked like a recovery; the refusal names the route; ordinary manual lines still work; a re-check keeps exactly one line", async () => {
    const c = await carriedCorrection(E.emp, { ...UNDERPAID, amount: 210.5 });
    const next = await newRun(U.hr);
    await generate(U.hr, next); await generate(U.hr, next); await generate(U.hr, next);
    const before = await carried(next);
    expect(before).toMatchObject([{ component_code: "other_allowance", amount: 210.5, currency: "AED", is_manual: false, employee_id: E.emp, source_reference_id: c.adj }]);
    const line = before[0]!.id as string;
    const locked = { ok: false, code: "42501", hint: "carried_correction_locked", message: expect.stringMatching(/cannot be added, changed or removed here.*withdraws it with a reason/) };
    expect(await attempt(U.fin, `update payroll_export_lines set amount = 2105 where id = $1`, [line])).toMatchObject(locked);
    expect(await attempt(U.fin, `update payroll_export_lines set currency = 'USD' where id = $1`, [line])).toMatchObject(locked);
    expect(await attempt(U.fin, `update payroll_export_lines set source_reference_type = null, source_reference_id = null, is_manual = true where id = $1`, [line])).toMatchObject(locked);
    expect(await attempt(U.fin, `delete from payroll_export_lines where id = $1`, [line])).toMatchObject(locked);
    // an ordinary line entered by hand: added, changed and removed as before, and it cannot be turned into a carried correction
    const ins = await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual, created_by) values ($1, $2, 'bonus', 'Fictional bonus', 250, 'AED', true, $3) returning id`, [next, E.emp2, U.fin]);
    expect(ins).toMatchObject({ ok: true, rowCount: 1 });
    const manual = (ins as { rows: Row[] }).rows[0]!.id as string;
    expect(await attempt(U.fin, `update payroll_export_lines set amount = 275 where id = $1`, [manual])).toMatchObject({ ok: true, rowCount: 1 });
    expect(await attempt(U.fin, `update payroll_export_lines set source_reference_type = 'leave_pay_adjustment', source_reference_id = $2 where id = $1`, [manual, c.adj])).toMatchObject(locked);
    expect(await attempt(U.fin, `delete from payroll_export_lines where id = $1`, [manual])).toMatchObject({ ok: true, rowCount: 1 });
    // HR, the executives, the employee and another company write nothing either
    for (const who of [U.hr, U.ceo, U.emp, U.oFin]) {
      const r = await attempt(who, `delete from payroll_export_lines where id = $1`, [line]);
      expect(r.ok ? r.rowCount : 0).toBe(0);
    }
    expect(await carried(next)).toEqual(before);
    expect((await admin(`select count(*)::int as n from payroll_export_lines where source_reference_id = '${c.adj}'`))[0]!.n).toBe(1);
    expect(await adjustments(c.leave)).toMatchObject([{ direction: "pay_employee", amount: 210.5, currency: "AED", status: "open" }]);
  });

  it("removing the whole draft releases the correction to the next draft, once; a returned run and its linked replacement carry it once", async () => {
    const c = await carriedCorrection(E.emp2);
    const first = await newRun(U.hr);
    await generate(U.hr, first);
    expect(await carried(first)).toHaveLength(1);
    expect(await attempt(U.hr, `delete from payroll_export_runs where id = $1`, [first])).toMatchObject({ ok: true, rowCount: 1 }); // HR removes the whole draft
    expect((await admin(`select count(*)::int as n from payroll_export_lines where source_reference_id = '${c.adj}'`))[0]!.n).toBe(0);
    expect(await adjustments(c.leave)).toMatchObject([{ status: "open", amount: 120 }]);
    const second = await submitted();
    expect(await carried(second)).toMatchObject([{ amount: 120, employee_id: E.emp2 }]);
    expect(await go(U.fin, second, "finance", "rejected", "Fictional: returned")).toMatchObject({ ok: true });
    expect(await carried(second)).toEqual([]);
    const repl = await replace(second);
    await generate(U.hr, repl);
    expect(await carried(repl)).toMatchObject([{ amount: 120, employee_id: E.emp2, source_reference_id: c.adj }]);
    expect((await admin(`select count(*)::int as n from payroll_export_lines where source_reference_id = '${c.adj}'`))[0]!.n).toBe(1);
    expect(await submit(U.hr, repl)).toMatchObject({ ok: true });
    expect(await go(U.fin, repl, "finance")).toMatchObject({ ok: true });
    expect(await go(U.ceo, repl, "executive")).toMatchObject({ ok: true });
    const file = (await as(U.fin, `select payroll_reconciliation_export($1) as f`, [repl])).rows[0]!.f as Row;
    expect((file.rows as Row[]).filter((r) => r.source_request === c.leave)).toMatchObject([{ line_type: "other_allowance", amount: 120, currency: "AED", original_period: c.month }]);
  });

  it("the source is wrong, on a DRAFT: Finance withdraws it with a reason; the line goes with it, the history is kept, the corrected figure is checked afresh and carried once", async () => {
    const c = await carriedCorrection(E.finAlt, RECOVER);
    const next = await newRun(U.hr);
    await generate(U.hr, next);
    expect(await carried(next)).toMatchObject([{ component_code: "deduction", amount: -300 }]);
    // who may: a Finance person of the company who is not the person it concerns, with a reason
    for (const who of [U.hr, U.ceo, U.cto, U.mgr, U.emp, U.oFin]) expect(await withdraw(who, c.adj)).toMatchObject({ ok: false, code: "42501" });
    await setRole(U.finAlt, "finance", true);
    try { expect(await withdraw(U.finAlt, c.adj)).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/recorded for yourself/) }); }
    finally { await setRole(U.finAlt, "finance", false); }
    expect(await withdraw(U.fin, c.adj, " ")).toMatchObject({ ok: false, code: "22023" });
    expect(await carried(next)).toHaveLength(1);
    expect(await withdraw(U.fin, c.adj)).toMatchObject({ ok: true, rows: [{ r: "withdrawn_from_draft" }] });
    expect(await withdraw(U.fin, c.adj)).toMatchObject({ ok: true, rows: [{ r: "already" }] });
    expect(await carried(next)).toEqual([]);
    expect(await admin(`select status, withdrawn_by, withdrawn_reason, amount::float8 as amount from leave_payroll_adjustments where id = '${c.adj}'`)).toEqual([{ status: "withdrawn", withdrawn_by: U.fin, withdrawn_reason: "Fictional: recorded against the wrong day", amount: 300 }]);
    // the finding is open again, with what was withdrawn in its history
    const f = (await findings(c.leave))[0]!;
    expect(f).toMatchObject({ finding: "to_reconcile", status: "open", adjustment_id: null });
    expect((await admin(`select history -> -1 as h from leave_pay_findings where id = '${f.id}'`))[0]!.h).toMatchObject({ event: "carried figure withdrawn", by: U.fin, amount: 300, direction: "recover", currency: "AED", was_on_run: next, run_status: "draft" });
    // the draft is consistent without it and can go on
    expect((await state(U.hr, next)).carried_issues).toBe(0);
    // the corrected figure: full checks again (a recovery still needs its authority), then exactly one new line after the re-check
    expect(await resolve(U.fin, f.id, { ...RECOVER, amount: 150, authorisation: "" })).toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/needs who authorised it/) });
    expect(await resolve(U.fin, f.id, { ...RECOVER, amount: 150 })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "settled", carried: true, replayed: false }) }] });
    expect(await submit(U.hr, next)).toMatchObject({ ok: false, code: "23514" }); // generated before the corrected figure existed
    await generate(U.hr, next);
    expect(await carried(next)).toMatchObject([{ component_code: "deduction", amount: -150, employee_id: E.finAlt }]);
    expect(await adjustments(c.leave)).toMatchObject([{ status: "withdrawn", amount: 300 }, { status: "open", amount: 150, direction: "recover", authorisation: "Fictional: written consent of 3 June" }]);
    expect(await submit(U.hr, next)).toMatchObject({ ok: true });
  });

  it("the source is withdrawn after Finance checked: the run cannot be approved as it stands; it is returned, prepared again and checked afresh; an approved run is never changed", async () => {
    const c = await carriedCorrection(E.emp);
    const next = await submitted();
    expect(await carried(next)).toHaveLength(1);
    expect(await go(U.fin, next, "finance")).toMatchObject({ ok: true });
    const checked = (await run(next)).checked_version;
    expect(await withdraw(U.fin, c.adj)).toMatchObject({ ok: true, rows: [{ r: "withdrawn_return_run" }] });
    expect(await carried(next)).toHaveLength(1); // what was submitted stays as its record
    expect(await changes(U.ceo, next)).toEqual([{ employee_id: E.emp, change_kind: "carried_correction_changed", material: true }]);
    expect((await state(U.ceo, next)).carried_issues).toBe(1);
    const refused = await go(U.ceo, next, "executive");
    expect(refused).toMatchObject({ ok: false, code: "23514" });
    expect(await run(next)).toMatchObject({ status: "pending_approval", authorised: false, checked_version: checked });
    expect(await go(U.ceo, next, "executive", "rejected", "Fictional: a carried correction was withdrawn after the Finance check")).toMatchObject({ ok: true });
    const repl = await replace(next);
    await generate(U.hr, repl);
    expect(await carried(repl)).toEqual([]);
    expect(await submit(U.hr, repl)).toMatchObject({ ok: true });
    expect(await go(U.fin, repl, "finance")).toMatchObject({ ok: true }); // a fresh Finance check of the corrected figures
    expect(await go(U.cto, repl, "executive")).toMatchObject({ ok: true });
    expect(await run(next)).toMatchObject({ status: "rejected", lines: 0 });

    // an APPROVED run: the carried line is history
    const d = await carriedCorrection(E.emp2, RECOVER);
    const run2 = await submitted();
    expect(await go(U.fin, run2, "finance")).toMatchObject({ ok: true });
    expect(await go(U.ceo, run2, "executive")).toMatchObject({ ok: true });
    const before = await carried(run2);
    expect(await withdraw(U.fin, d.adj)).toMatchObject({ ok: false, code: "23514", hint: "carried_correction_locked", message: expect.stringMatching(/already approved.*never changed here/) });
    const del = await attempt(U.fin, `delete from payroll_export_lines where id = $1`, [before[0]!.id]);
    expect(del.ok ? del.rowCount : 0).toBe(0); // refused, or no row of an approved run is anybody's to write
    expect(await carried(run2)).toEqual(before);
    expect(await adjustments(d.leave)).toMatchObject([{ status: "open", amount: 300 }]);
  });
});

describe("2. HR classifies the leave before a paid-month difference is carried", () => {
  it("no HR review exists: Finance's figure waits as a proposal; each role sees only what it needs; HR confirms; Finance verifies; one line", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const leave = await leaveFor(E.emp, paid);
    const rec = { finding: "recover", payment_confirmed: true, amount: 210.5, currency: "AED", reason: "Fictional: unpaid day paid", authorisation: "Fictional: written consent of 9 July" };
    const first = await agree(leave, { [month]: rec });
    expect(first).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "agreed", carried: 0, needs_hr_classification: true, replayed: false }) }] });
    expect(await adjustments(leave)).toEqual([]);
    const [f] = await findings(leave);
    expect(f).toMatchObject({ finding: "recover", status: "open", amount: 210.5, hr_decision: null, adjustment_id: null });
    // a repeat of the SAME statement is the first result; another figure for the same key is not a repeat
    const key = (await admin<{ k: string }>(`select basis ->> 'key' as k from leave_request_reviews where leave_request_id = '${leave}' and kind = 'closed_period'`))[0]!.k;
    const again = (r: Row) => attempt(U.fin, `select leave_decide_request_review($1, 'closed_period', 'agreed', null, $2, $3::jsonb) as r`, [leave, key, JSON.stringify({ [month]: r })]);
    expect(await again(rec)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] });
    expect(await again({ ...rec, currency: "aed", amount: "210.50" })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] }); // the same statement, typed differently
    for (const other of [{ ...rec, amount: 900 }, { ...rec, finding: "underpaid" }, { finding: "no_difference" }, { ...rec, authorisation: "Fictional: somebody else" }]) {
      expect(await again(other)).toMatchObject({ ok: false, hint: "review_already_decided", message: expect.stringMatching(/different payroll details from the ones sent now\. Your first decision stands and nothing was changed/) });
    }
    expect(await findings(leave)).toEqual([f]);
    // what each person can read
    const review = (await as(U.emp, `select basis, decision_note from leave_request_reviews where leave_request_id = $1 and kind = 'closed_period'`, [leave])).rows[0]!;
    expect(JSON.stringify(review)).not.toMatch(/210|recover|consent|unpaid day|reconciliation/);
    for (const who of [U.emp, U.mgr, U.hr, U.oFin]) expect((await as(who, `select count(*)::int as n from leave_pay_findings where leave_request_id = $1`, [leave])).rows[0]!.n).toBe(0);
    for (const who of [U.fin, U.ceo, U.cto]) expect((await as(who, `select count(*)::int as n from leave_pay_findings where leave_request_id = $1`, [leave])).rows[0]!.n).toBe(1);
    for (const sql of [`update leave_pay_findings set amount = 1 where id = $1`, `delete from leave_pay_findings where id = $1`]) {
      const w = await attempt(U.fin, sql, [f!.id]);
      expect(w.ok ? w.rowCount : 0).toBe(0); // nobody writes a finding directly
    }
    expect(await findings(leave)).toEqual([f]);
    const hrRow = (await toAct(U.hr)).filter((x) => x.finding_id === f!.id);
    expect(hrRow).toEqual([{ finding_id: f!.id, role: "hr", employee_name: "Fictional emp", leave_type_code: "sick", start_date: `${month}-10`, end_date: `${month}-10`, total_days: 1, leave_status: "submitted", month, direction: "recover", needs: "hr_classification" }]);
    expect((await toAct(U.fin)).filter((x) => x.finding_id === f!.id)).toMatchObject([{ role: "finance", needs: "hr_classification", amount: 210.5, currency: "AED", authorisation: "Fictional: written consent of 9 July", hr_evidence: false, carried: null }]);
    for (const who of [U.emp, U.mgr, U.ceo, U.oFin, U.oHr]) expect((await toAct(who)).filter((x) => x.finding_id === f!.id)).toEqual([]);
    // Finance cannot verify past HR; the manager's approval is not HR's classification
    await approveLeave(leave);
    expect(await resolve(U.fin, f!.id, rec)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "open", needs: "hr_classification", carried: false }) }] });
    expect(await adjustments(leave)).toEqual([]);
    // who may classify: an HR Admin of the company who is neither the employee nor the Finance recorder
    for (const who of [U.fin, U.ceo, U.mgr, U.emp, U.oHr]) expect(await hrConfirm(who, f!.id)).toMatchObject({ ok: false, code: "42501" });
    expect(await hrConfirm(U.hr, f!.id, "maybe")).toMatchObject({ ok: false, code: "22023" });
    expect(await hrConfirm(U.hr, f!.id, "disputed", null)).toMatchObject({ ok: false, code: "22023" });
    expect(await hrConfirm(U.hr, f!.id)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ hr_decision: "confirmed", replayed: false }) }] });
    expect(await hrConfirm(U.hr, f!.id)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] });
    expect(await hrConfirm(U.hr, f!.id, "disputed", "Fictional second thought")).toMatchObject({ ok: false, hint: "finding_already_settled" });
    expect(await adjustments(leave)).toEqual([]); // HR's classification carries nothing by itself
    expect((await toAct(U.fin)).filter((x) => x.finding_id === f!.id)).toMatchObject([{ needs: "verify", hr_decision: "confirmed", hr_evidence: true }]);
    expect((await toAct(U.hr)).filter((x) => x.finding_id === f!.id)).toEqual([]);
    // Finance verifies its figure: carried once; an exact repeat is the first result; another figure is refused
    expect(await resolve(U.fin, f!.id, rec)).toMatchObject({ ok: true, rows: [{ r: { finding_id: f!.id, status: "settled", needs: null, carried: true, replayed: false } }] });
    expect(await resolve(U.fin, f!.id, rec)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true, replayed: true }) }] });
    expect(await resolve(U.fin, f!.id, { ...rec, amount: 999 })).toMatchObject({ ok: false, hint: "finding_already_settled", message: expect.stringMatching(/already settled, differently.*first settlement stands/) });
    expect(await adjustments(leave)).toMatchObject([{ direction: "recover", amount: 210.5, currency: "AED", status: "open", authorisation: "Fictional: written consent of 9 July" }]);
    expect((await admin(`select hr_evidence from leave_payroll_adjustments where leave_request_id = '${leave}'`))[0]!.hr_evidence).toBe("HR confirmation on the finding");
    const next = await newRun(U.hr);
    await generate(U.hr, next); await generate(U.hr, next);
    expect(await carried(next)).toMatchObject([{ component_code: "deduction", amount: -210.5, employee_id: E.emp }]);
  });

  it("HR disputes the classification: nothing is carried; Finance sees why and proposes again; a request whose facts change needs HR again", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const leave = await leaveFor(E.emp2, paid);
    await agree(leave, { [month]: UNDERPAID });
    const fid = (await findings(leave))[0]!.id as string;
    expect(await hrConfirm(U.hr, fid, "disputed", "Fictional: this was annual leave, not sick leave")).toMatchObject({ ok: true });
    expect((await toAct(U.fin)).filter((x) => x.finding_id === fid)).toMatchObject([{ needs: "hr_disputed", hr_note: "Fictional: this was annual leave, not sick leave", hr_by: "Fictional hr" }]);
    expect(await adjustments(leave)).toEqual([]);
    // Finance proposes again (here with another figure): HR is asked again, and the earlier answer is kept in the history
    expect(await resolve(U.fin, fid, { ...UNDERPAID, amount: 60 })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ needs: "hr_classification", carried: false }) }] });
    expect((await findings(leave))[0]).toMatchObject({ amount: 60, hr_decision: null, status: "open" });
    expect((await admin(`select history -> -1 ->> 'earlier_hr_decision' as d from leave_pay_findings where id = '${fid}'`))[0]!.d).toBe("disputed");
    expect(await hrConfirm(U.hr, fid)).toMatchObject({ ok: true });
    // the request changes after HR confirmed it: that confirmation no longer covers it
    await admin(`update leave_requests set total_days = 0.5, half_day_start = true where id = '${leave}'`); // FIXTURE: the request is amended
    expect(await resolve(U.fin, fid, { ...UNDERPAID, amount: 60 })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ needs: "hr_classification", carried: false }) }] });
    expect(await adjustments(leave)).toEqual([]);
    expect(await hrConfirm(U.hr, fid)).toMatchObject({ ok: true });
    expect(await resolve(U.fin, fid, { ...UNDERPAID, amount: 60 })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true }) }] });
    expect(await adjustments(leave)).toMatchObject([{ amount: 60, direction: "pay_employee", status: "open" }]);
  });

  it("two people: the employee cannot classify their own leave, and the Finance person who recorded the figure cannot also be the HR who confirms it", async () => {
    await setRole(U.hrFin, "hr_admin", true); await setRole(U.hrFin, "finance", true);
    try {
      const paid = await sentRun();
      const month = await monthOf(paid);
      const leave = await leaveFor(E.emp, paid);
      expect(await agree(leave, { [month]: UNDERPAID }, U.hrFin)).toMatchObject({ ok: true });
      const fid = (await findings(leave))[0]!.id as string;
      expect(await hrConfirm(U.hrFin, fid)).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/proposed or verified this pay figure as Finance/) });
      expect((await toAct(U.hrFin)).filter((x) => x.finding_id === fid)).toMatchObject([{ role: "finance", can_hr_confirm: false }]);
      expect(await hrConfirm(U.hr, fid)).toMatchObject({ ok: true });
      // HR's own leave
      const own = await leaveFor(E.hr, paid);
      expect(await agree(own, { [month]: UNDERPAID })).toMatchObject({ ok: true });
      const ownF = (await findings(own))[0]!.id as string;
      expect(await hrConfirm(U.hr, ownF)).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/your own leave/) });
      expect((await toAct(U.hr)).filter((x) => x.finding_id === ownF)).toEqual([]);
      expect(await hrConfirm(U.hrFin, ownF)).toMatchObject({ ok: true }); // another HR Admin, who did not record it
      // a Finance person never settles a finding about their own leave
      await setRole(U.finAlt, "finance", true);
      const mine = await leaveFor(E.finAlt, paid);
      expect(await agree(mine, { [month]: { finding: "to_reconcile", reason: "Fictional: bank file not back" } })).toMatchObject({ ok: true });
      const mineF = (await findings(mine))[0]!.id as string;
      expect(await resolve(U.finAlt, mineF, { finding: "no_difference", reason: "Fictional" })).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/your own leave/) });
      expect((await toAct(U.finAlt)).filter((x) => x.finding_id === mineF)).toEqual([]);
    } finally { await setRole(U.hrFin, "hr_admin", false); await setRole(U.hrFin, "finance", false); await setRole(U.finAlt, "finance", false); }
  });

  it("no extra HR step for ordinary leave or a verified zero difference; an existing HR agreement is reused; leave approved late never creates a deduction", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    // a verified zero difference on a sent month: settled at once, nothing for HR, nothing carried
    const zero = await leaveFor(E.emp, paid);
    expect(await agree(zero, { [month]: { finding: "no_difference" } })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 0, needs_hr_classification: false, held_months: [] }) }] });
    expect(await findings(zero)).toMatchObject([{ finding: "no_difference", status: "settled", amount: null }]);
    // an existing HR agreement to the request is the classification: no second HR step
    const reused = await leaveFor(E.emp2, paid);
    await hrAgreed(reused, E.emp2);
    expect(await agree(reused, { [month]: UNDERPAID })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 1, needs_hr_classification: false }) }] });
    expect((await admin(`select hr_evidence from leave_payroll_adjustments where leave_request_id = '${reused}'`))[0]!.hr_evidence).toMatch(/^HR agreement to the request \(review /);
    expect((await toAct(U.hr)).filter((x) => [zero, reused].some(() => x.month === month))).toEqual([]);
    // an HR agreement the employee gave themselves, or one for other facts, is not a classification
    const self = await leaveFor(E.hr, paid);
    await admin(`insert into leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis, status, decided_by, decided_at)
      select '${self}', '${E.hr}', '${CO}', 'older_than_seven_days', 'hr_admin', jsonb_build_object('key', md5('older_than_seven_days' || '|' || concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, false, false))), 'agreed', '${U.hr}', now() from leave_requests r where r.id = '${self}'`);
    expect(await agree(self, { [month]: UNDERPAID })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 0, needs_hr_classification: true }) }] });
    // late approval alone: an approved late request with no finding of a difference creates nothing
    const late = await leaveFor(E.mgr, paid);
    expect(await agree(late, { [month]: { finding: "no_difference" } })).toMatchObject({ ok: true });
    await approveLeave(late); await approveLeave(zero);
    const next = await newRun(U.hr);
    await generate(U.hr, next);
    await approveLeave(reused);
    expect(await carried(next)).toEqual([]);
    await generate(U.hr, next);
    expect(await carried(next)).toMatchObject([{ component_code: "other_allowance", amount: 120, employee_id: E.emp2 }]); // only the verified, HR-classified one, and no deduction for anybody
    expect((await admin(`select count(*)::int as n from payroll_export_lines where run_id = '${next}' and amount < 0`))[0]!.n).toBe(0);
  });

  it("sent, payment not known: the case stays findable after the leave is approved, and Finance gets from the unresolved finding to a verified correction once payment is known", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const leave = await leaveFor(E.emp, paid);
    await hrAgreed(leave, E.emp);
    expect(await agree(leave, { [month]: { finding: "to_reconcile", reason: "Fictional: bank confirmation not received" } })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 0, needs_hr_classification: false }) }] });
    await approveLeave(leave); // the leave no longer waits for anybody
    const fid = (await findings(leave))[0]!.id as string;
    expect((await toAct(U.fin)).filter((x) => x.finding_id === fid)).toMatchObject([{ needs: "reconcile", finding: "to_reconcile", leave_status: "approved", reason: "Fictional: bank confirmation not received", run_state: "sent" }]);
    expect(await adjustments(leave)).toEqual([]);
    // payment is never assumed
    expect(await resolve(U.fin, fid, { finding: "underpaid", amount: 95, currency: "AED", reason: "Fictional: one day short" })).toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/only after you have confirmed/) });
    for (const bad of [{ finding: "underpaid", payment_confirmed: true, amount: -1, currency: "AED", reason: "Fictional" }, { finding: "underpaid", payment_confirmed: true, amount: 95, currency: "USD", reason: "Fictional" },
                       { finding: "underpaid", payment_confirmed: true, amount: 95, currency: "AED" }, { finding: "paid" }, { finding: "release_as_approved", reason: "Fictional" }, { finding: "settled_on_run", reason: "Fictional" }]) {
      expect(await resolve(U.fin, fid, bad)).toMatchObject({ ok: false });
    }
    for (const who of [U.hr, U.ceo, U.emp, U.oFin]) expect(await resolve(who, fid, { finding: "no_difference", reason: "Fictional" })).toMatchObject({ ok: false, code: "42501" });
    expect(await findings(leave)).toMatchObject([{ finding: "to_reconcile", status: "open", events: 0 }]);
    const verified = { finding: "underpaid", payment_confirmed: true, amount: 95, currency: "AED", reason: "Fictional: one day short, bank confirmed 4 August" };
    expect(await resolve(U.fin, fid, verified)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "settled", carried: true, replayed: false }) }] });
    expect(await resolve(U.fin, fid, verified)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] });
    expect(await resolve(U.fin, fid, { ...verified, amount: 96 })).toMatchObject({ ok: false, hint: "finding_already_settled" });
    expect(await adjustments(leave)).toMatchObject([{ direction: "pay_employee", amount: 95, status: "open" }]);
    expect(await findings(leave)).toMatchObject([{ finding: "underpaid", status: "settled", amount: 95, events: 1 }]);
    expect((await toAct(U.fin)).filter((x) => x.finding_id === fid)).toMatchObject([{ needs: "none", carried: expect.objectContaining({ amount: 95, can_withdraw: true, on_run_id: null }) }]);
    // the review row the employee reads still says only that Finance agreed
    expect(await admin(`select status, basis ? 'reconciliation' as has from leave_request_reviews where leave_request_id = '${leave}' and kind = 'closed_period'`)).toEqual([{ status: "agreed", has: false }]);
    // a rejected request carries nothing: the finding is settled as no difference
    const other = await leaveFor(E.emp2, paid);
    await agree(other, { [month]: { finding: "to_reconcile", reason: "Fictional: to check" } });
    await admin(`update leave_requests set status = 'rejected', decided_at = now() where id = '${other}'`);
    const ofid = (await findings(other))[0]!.id as string;
    expect(await resolve(U.fin, ofid, verified)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/rejected or cancelled/) });
    expect(await resolve(U.fin, ofid, { finding: "no_difference", reason: "Fictional: request rejected" })).toMatchObject({ ok: true });
  });
});

describe("3. changes after a draft or a Finance check", () => {
  it("a draft generated before a correction became due says so, cannot be submitted, and is put right by the ordinary re-check; an earlier draft takes it, never a later one", async () => {
    const c = await carriedCorrection(E.emp2);
    await admin(`update leave_requests set status = 'submitted' where id = '${c.leave}'`); // FIXTURE: not finally approved yet
    const april = await newRun(U.hr);
    const may = await newRun(U.hr);
    await generate(U.hr, april); await generate(U.hr, may);
    expect((await state(U.hr, april)).carried_issues).toBe(0);
    await approveLeave(c.leave); // now it is due, after both drafts were generated
    expect(await changes(U.hr, april)).toEqual([{ employee_id: E.emp2, change_kind: "carried_correction_due", material: true }]);
    expect((await state(U.hr, april))).toMatchObject({ carried_issues: 1, changed_cases: 1, material_changes: 1 });
    expect(await changes(U.hr, may)).toEqual([]); // the later draft never takes an earlier month's correction past the earlier draft
    const refused = await submit(U.hr, april);
    expect(refused).toMatchObject({ ok: false, code: "23514" });
    expect((await run(april)).status).toBe("draft");
    await generate(U.hr, may);
    expect(await carried(may)).toEqual([]);
    expect(await submit(U.hr, may)).toMatchObject({ ok: true }); // an unaffected month keeps moving
    await generate(U.hr, april);
    expect(await carried(april)).toMatchObject([{ amount: 120, employee_id: E.emp2, source_reference_id: c.adj }]);
    expect(await changes(U.hr, april)).toEqual([]);
    expect(await submit(U.hr, april)).toMatchObject({ ok: true });
    expect((await admin(`select count(*)::int as n from payroll_export_lines where source_reference_id = '${c.adj}'`))[0]!.n).toBe(1);
  });

  it("a correction that becomes due after the Finance check goes to the NEXT draft; the checked run is not touched and is approved as checked", async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const checkedRun = await submitted();
    expect(await go(U.fin, checkedRun, "finance")).toMatchObject({ ok: true });
    const leave = await leaveFor(E.emp, paid);
    await hrAgreed(leave, E.emp);
    expect(await agree(leave, { [month]: UNDERPAID })).toMatchObject({ ok: true });
    await approveLeave(leave);
    expect(await changes(U.ceo, checkedRun)).toEqual([]);
    expect(await go(U.ceo, checkedRun, "executive")).toMatchObject({ ok: true });
    expect(await carried(checkedRun)).toEqual([]);
    const next = await submitted();
    expect(await carried(next)).toMatchObject([{ amount: 120, employee_id: E.emp }]);
  });

  it("a withdrawal racing the generator, in two real sessions, both orders: never a line without an open source, never two lines", async () => {
    const url = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
    const dbName = (await admin<{ d: string }>("select current_database() as d"))[0]!.d;
    const open = async (user: string) => {
      const u = new URL(url); u.pathname = `/${dbName}`; const c = new Client({ connectionString: u.toString() }); await c.connect();
      await c.query("begin"); await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
      return c;
    };
    for (const firstMover of ["withdrawal", "generator"] as const) {
      const c = await carriedCorrection(E.emp);
      const draft = await newRun(U.hr);
      const a = await open(firstMover === "withdrawal" ? U.fin : U.hr); const b = await open(firstMover === "withdrawal" ? U.hr : U.fin);
      try {
        const W = `select leave_payroll_adjustment_withdraw('${c.adj}', 'Fictional: racing the generator') as r`;
        const G = `select count(*)::int as n from generate_payroll_export_lines('${draft}')`;
        await a.query(firstMover === "withdrawal" ? W : G);
        let settled = false;
        const pending = b.query(firstMover === "withdrawal" ? G : W).then((r) => ({ ok: true as const, r }), (e) => ({ ok: false as const, e })).finally(() => { settled = true; });
        await new Promise((r) => setTimeout(r, 400));
        expect(settled, firstMover).toBe(false); // the second one waits for the first
        await a.query("commit");
        const res = await pending;
        expect(res.ok, firstMover).toBe(true);
        await b.query("commit");
        if (firstMover === "generator" && res.ok) expect(res.r.rows[0].r).toBe("withdrawn_from_draft"); // it saw the line the generator wrote, and took it out
      } finally { await a.end(); await b.end(); }
      expect(await carried(draft), firstMover).toEqual([]);
      expect(await adjustments(c.leave), firstMover).toMatchObject([{ status: "withdrawn" }]);
      expect((await state(U.hr, draft)).carried_issues, firstMover).toBe(0);
    }
  });

  it("an APPROVED, unsent month: a generic Agree releases nothing; 'unchanged' releases; a known or unresolved difference holds the file and 'sent' until Finance settles or releases it with a reason", async () => {
    const id = await submitted();
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: true });
    const month = await monthOf(id);
    const before = await run(id);
    const fileRefused = { ok: false, code: "23514", hint: "leave_pay_difference" };
    // a generic Agree says nothing about the approved figures: refused, and the month stays held by the waiting review
    const leave = await leaveFor(E.emp, id);
    expect(await agree(leave, null)).toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/has not been sent\. Say what this leave means for that run/) });
    expect(await agree(leave, { [month]: { finding: "difference" } })).toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/Say what differs/) });
    expect(await agree(leave, { [month]: { finding: "no_difference" } })).toMatchObject({ ok: false, code: "22023" }); // a sent-month answer does not fit an unsent month
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [id])).toMatchObject({ ok: false, hint: "leave_review_waiting" });
    // a known difference: the leave can go on, the stale figures cannot be exported or marked as sent
    expect(await agree(leave, { [month]: { finding: "difference", reason: "Fictional: one unpaid day is not in the approved figures" } })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ held_months: [month], carried: 0 }) }] });
    expect(await findings(leave)).toMatchObject([{ finding: "difference", status: "open", released: false, month }]);
    expect((await state(U.fin, id)).leave_pay_holds).toBe(1);
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [id])).toMatchObject({ ...fileRefused, message: expect.stringMatching(/on hold.*Leave pay differences/) });
    expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [id])).toMatchObject(fileRefused);
    expect(await run(id)).toEqual(before); // approved history is locked: nothing about the run changed
    const fid = (await findings(leave))[0]!.id as string;
    expect((await toAct(U.fin)).filter((x) => x.finding_id === fid)).toMatchObject([{ needs: "hold", finding: "difference", run_state: "approved_unsent", run_id: id }]);
    // the safe routes: not "prepared again" (an approved run is not reopened); a release needs a reason and a Finance person
    expect(await resolve(U.fin, fid, { finding: "settled_on_run", reason: "Fictional" })).toMatchObject({ ok: false, code: "23514" });
    expect(await resolve(U.fin, fid, { finding: "release_as_approved" })).toMatchObject({ ok: false, code: "22023" });
    expect(await resolve(U.fin, fid, { ...UNDERPAID })).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/has not been sent/) }); // no figure for a month that was not paid
    for (const who of [U.hr, U.ceo, U.emp]) expect(await resolve(who, fid, { finding: "release_as_approved", reason: "Fictional" })).toMatchObject({ ok: false, code: "42501" });
    // a second leave, whose figures are unchanged, does not add a hold; an unresolved one does, and "no difference" with a reason clears it
    const leave2 = await leaveFor(E.emp2, id);
    expect(await agree(leave2, { [month]: { finding: "unchanged" } })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ held_months: [] }) }] });
    const leave3 = await leaveFor(E.mgr, id);
    expect(await agree(leave3, { [month]: { finding: "unresolved", reason: "Fictional: waiting for the attendance record" } })).toMatchObject({ ok: true });
    expect((await state(U.fin, id)).leave_pay_holds).toBe(2);
    const fid3 = (await findings(leave3))[0]!.id as string;
    expect(await resolve(U.fin, fid3, { finding: "no_difference", reason: "Fictional: attendance record checked, the day was worked" })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "settled" }) }] });
    expect((await state(U.fin, id)).leave_pay_holds).toBe(1);
    // Row 97 (20270126000900): Finance alone can no longer release it. The old route answers release_needs_exception and changes nothing; Finance
    // asks for an exception and a founder (a CEO or CTO grant for all companies) approves it once. The difference stays open to reconcile.
    const release = { finding: "release_as_approved", reason: "Fictional: pay as approved; the unpaid day is recovered next month" };
    expect(await resolve(U.fin, fid, release)).toMatchObject({ ok: false, hint: "release_needs_exception" });
    expect(await findings(leave)).toMatchObject([{ finding: "difference", status: "open", released: false }]);
    expect((await state(U.fin, id)).leave_pay_holds).toBe(1);
    await admin(`insert into user_roles (user_id, role, company_id, granted_at) values ('${U.cto}', 'cto', null, now())`); // a fictional founder: the CTO of all companies
    const asked = await attempt(U.fin, `select payroll_release_exception_request($1, $2) as r`, [id, release.reason]);
    expect(asked).toMatchObject({ ok: true });
    const ex = (asked.ok ? asked.rows[0]!.r : {}) as Row;
    expect(await attempt(U.cto, `select payroll_release_exception_decide($1, 'approved', null, $2) as r`, [ex.exception_id, ex.basis_key])).toMatchObject({ ok: true });
    expect((await state(U.fin, id)).leave_pay_holds).toBe(0);
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [id])).toMatchObject({ ok: true });
    expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [id])).toMatchObject({ ok: true, rowCount: 1 });
    expect(await run(id)).toMatchObject({ ...before, sent: true, sent_by: U.fin });
    expect(await findings(leave)).toMatchObject([{ finding: "difference", status: "open", released: true }]);
    expect((await toAct(U.fin)).filter((x) => x.finding_id === fid)).toMatchObject([{ needs: "reconcile", released: true, run_state: "sent" }]);
    // once it was paid, the open difference becomes a verified correction for the next payroll (HR has not classified this leave: HR is asked)
    await approveLeave(leave);
    const recover = { finding: "recover", payment_confirmed: true, amount: 100, currency: "AED", reason: "Fictional: the unpaid day was paid", authorisation: "Fictional: written consent of 2 September" };
    expect(await resolve(U.fin, fid, recover)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ needs: "hr_classification", carried: false }) }] });
    expect(await hrConfirm(U.hr, fid)).toMatchObject({ ok: true });
    expect(await resolve(U.fin, fid, recover)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "settled", carried: true }) }] });
    const next = await submitted();
    expect(await carried(next)).toMatchObject([{ component_code: "deduction", amount: -100, employee_id: E.emp }]);
    expect(await carried(id)).toEqual([]); // the approved and sent month was never changed
  });

  it("a month still with Finance: a known difference stops the forward; the run is returned and prepared again; Finance says it is settled and the month moves, with no circular wait", async () => {
    const id = await submitted();
    const month = await monthOf(id);
    const leave = await leaveFor(E.emp, id);
    expect(await agree(leave, { [month]: { finding: "difference", reason: "Fictional: one unpaid day is missing from the run" } })).toMatchObject({ ok: true });
    await approveLeave(leave);
    const fid = (await findings(leave))[0]!.id as string;
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: false, code: "23514", hint: "leave_pay_difference" });
    expect(await resolve(U.fin, fid, { finding: "settled_on_run", reason: "Fictional" })).toMatchObject({ ok: false, code: "23514" }); // not while the run reviewed is still the one waiting
    expect(await go(U.fin, id, "finance", "rejected", "Fictional: an unpaid leave day is missing")).toMatchObject({ ok: true }); // returning is always open
    const repl = await replace(id);
    await generate(U.hr, repl);
    expect(await submit(U.hr, repl)).toMatchObject({ ok: true });
    expect(await go(U.fin, repl, "finance")).toMatchObject({ ok: false, hint: "leave_pay_difference" }); // still Finance's to say
    expect(await resolve(U.fin, fid, { finding: "settled_on_run", reason: "Fictional: the replacement run shows the unpaid day" })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "settled" }) }] });
    expect(await go(U.fin, repl, "finance")).toMatchObject({ ok: true });
    expect(await go(U.cto, repl, "executive")).toMatchObject({ ok: true });
    expect(await findings(leave)).toMatchObject([{ finding: "difference", status: "settled", events: 1 }]);
    // with the executive: a difference recorded after the Finance check stops the final approval until it is settled or the run is returned
    const id2 = await submitted();
    const month2 = await monthOf(id2);
    expect(await go(U.fin, id2, "finance")).toMatchObject({ ok: true });
    const leave2 = await leaveFor(E.emp2, id2);
    expect(await agree(leave2, { [month2]: { finding: "unresolved", reason: "Fictional: waiting for the attendance record" } })).toMatchObject({ ok: true });
    expect(await go(U.ceo, id2, "executive")).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    expect((await run(id2)).status).toBe("pending_approval");
    const fid2 = (await findings(leave2))[0]!.id as string;
    expect(await resolve(U.fin, fid2, { finding: "no_difference", reason: "Fictional: record checked, nothing changes" })).toMatchObject({ ok: true });
    expect(await go(U.ceo, id2, "executive")).toMatchObject({ ok: true });
    // the leave is rejected: its hold goes with it
    const id3 = await submitted();
    const month3 = await monthOf(id3);
    const leave3 = await leaveFor(E.emp, id3);
    expect(await agree(leave3, { [month3]: { finding: "difference", reason: "Fictional: to be checked" } })).toMatchObject({ ok: true });
    expect((await state(U.fin, id3)).leave_pay_holds).toBe(1);
    await admin(`update leave_requests set status = 'rejected', decided_at = now() where id = '${leave3}'`);
    expect((await state(U.fin, id3)).leave_pay_holds).toBe(0);
    expect(await go(U.fin, id3, "finance")).toMatchObject({ ok: true });
  });

  it("a carried line whose source is withdrawn while the run is with Finance: Finance cannot forward it; returning stays open", async () => {
    const c = await carriedCorrection(E.emp);
    const id = await submitted();
    expect(await withdraw(U.fin, c.adj)).toMatchObject({ ok: true, rows: [{ r: "withdrawn_return_run" }] });
    expect(await changes(U.fin, id)).toEqual([{ employee_id: E.emp, change_kind: "carried_correction_changed", material: true }]);
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: false, code: "23514" });
    expect((await run(id))).toMatchObject({ status: "submitted", finance_checked_by: null });
    expect(await go(U.fin, id, "finance", "rejected", "Fictional: the carried correction was withdrawn")).toMatchObject({ ok: true });
    expect(await carried(id)).toEqual([]);
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // HR AND FINANCE INDEPENDENCE ON ONE CORRECTION (closeout). One person may hold both roles; on any one correction the person who
  // classifies the leave as HR and the people who propose or verify its figure as Finance are different people, whichever acts first.
  const SAME = { ok: false, code: "42501", hint: "same_person_hr_and_finance" };
  const dualRole = async (fn: () => Promise<void>) => {
    await setRole(U.hrFin, "hr_admin", true); await setRole(U.hrFin, "finance", true); await setRole(U.finAlt, "finance", true);
    try { await fn(); } finally { await setRole(U.hrFin, "hr_admin", false); await setRole(U.hrFin, "finance", false); await setRole(U.finAlt, "finance", false); }
  };
  const actors = async (fid: string) => (await admin<{ a: string[] }>(`select finance_actors as a from leave_pay_findings where id = '${fid}'`))[0]!.a;
  const listed = async (user: string, fid: string) => (await toAct(user)).filter((x) => x.finding_id === fid);

  it("reverse order: the person who confirmed the leave as HR cannot then verify, revise or drop its figure as Finance; a colleague completes it once", () => dualRole(async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    const leave = await leaveFor(E.emp, paid);
    expect(await agree(leave, { [month]: RECOVER })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 0, needs_hr_classification: true }) }] });
    const fid = (await findings(leave))[0]!.id as string;
    // HR first: the dual-role person confirms the leave record (allowed: they proposed nothing)
    expect(await listed(U.hrFin, fid)).toMatchObject([{ role: "finance", can_hr_confirm: true, conflict: null }]);
    expect(await hrConfirm(U.hrFin, fid)).toMatchObject({ ok: true });
    const before = (await findings(leave))[0]!;
    // then the same person as Finance: the same figure, a revised figure, and "no pay difference" are all refused, and nothing is posted
    for (const res of [RECOVER, { ...RECOVER, amount: 900 }, { finding: "no_difference", reason: "Fictional: nothing to recover" }]) {
      expect(await resolve(U.hrFin, fid, res)).toMatchObject({ ...SAME, message: expect.stringMatching(/confirmed this leave as HR.*Another Finance person/) });
    }
    expect(await adjustments(leave)).toEqual([]);
    expect((await findings(leave))[0]).toEqual(before); // the valid HR confirmation and the proposal are exactly as they were
    expect(await actors(fid)).toEqual([U.fin]);
    // the work list: the conflicted person is told the next step and is shown no figure to verify; the colleague still has the item
    expect(await listed(U.hrFin, fid)).toMatchObject([{ role: "finance", needs: "verify", conflict: "hr_confirmed_by_you", can_hr_confirm: false }]);
    expect(await listed(U.finAlt, fid)).toMatchObject([{ role: "finance", needs: "verify", conflict: null, amount: 300 }]);
    // a different eligible Finance person completes it, once
    expect(await resolve(U.finAlt, fid, RECOVER)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true, replayed: false }) }] });
    expect(await resolve(U.finAlt, fid, RECOVER)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] });
    expect(await adjustments(leave)).toMatchObject([{ direction: "recover", amount: 300, status: "open" }]);
    expect((await actors(fid)).sort()).toEqual([U.fin, U.finAlt].sort());
  }));

  it("reused HR proof: an HR agreement is never the evidence for a figure its own author states or verifies as Finance", () => dualRole(async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    // (a) at the Finance leave review: the author of the HR agreement states the figure
    const leave = await leaveFor(E.emp, paid);
    await hrAgreed(leave, E.emp, U.hrFin);
    expect(await agree(leave, { [month]: RECOVER }, U.hrFin)).toMatchObject({ ...SAME, message: expect.stringMatching(/agreed to this leave as HR.*Another Finance person/) });
    expect(await findings(leave)).toEqual([]);
    expect(await adjustments(leave)).toEqual([]);
    expect(await admin(`select 1 from leave_request_reviews where leave_request_id = '${leave}' and kind = 'closed_period' and decided_by is not null`)).toEqual([]);
    // the review is still there for a Finance colleague, for whom the same HR agreement is valid evidence: carried once
    expect(await agree(leave, { [month]: RECOVER })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 1, needs_hr_classification: false }) }] });
    expect(await adjustments(leave)).toMatchObject([{ direction: "recover", amount: 300, status: "open" }]);
    // (b) later, on the finding: Finance recorded "to reconcile"; the HR agreement's author tries to verify a figure on it
    const leave2 = await leaveFor(E.emp2, paid);
    expect(await agree(leave2, { [month]: { finding: "to_reconcile", reason: "Fictional: bank file not back" } })).toMatchObject({ ok: true });
    await hrAgreed(leave2, E.emp2, U.hrFin);
    const fid2 = (await findings(leave2))[0]!.id as string;
    expect(await resolve(U.hrFin, fid2, UNDERPAID)).toMatchObject({ ...SAME, message: expect.stringMatching(/HR agreement on this leave is yours/) });
    expect(await adjustments(leave2)).toEqual([]);
    expect(await findings(leave2)).toMatchObject([{ finding: "to_reconcile", status: "open", amount: null, events: 0 }]);
    expect(await listed(U.hrFin, fid2)).toMatchObject([{ conflict: "hr_agreement_is_yours", can_hr_confirm: false }]);
    expect(await listed(U.finAlt, fid2)).toMatchObject([{ conflict: null }]);
    expect(await resolve(U.finAlt, fid2, UNDERPAID)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true }) }] });
    expect(await adjustments(leave2)).toMatchObject([{ direction: "pay_employee", amount: 120, status: "open" }]);
    // (c) another HR Admin's agreement exists as well: the dual-role person may act as Finance on that evidence
    const leave3 = await leaveFor(E.mgr, paid);
    await hrAgreed(leave3, E.mgr, U.hrFin); await hrAgreed(leave3, E.mgr, U.hr, "probation");
    expect(await agree(leave3, { [month]: UNDERPAID }, U.hrFin)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 1 }) }] });
    expect(await admin(`select a.hr_evidence, v.decided_by from leave_payroll_adjustments a join leave_pay_findings f on f.id = a.finding_id join leave_request_reviews v on v.id = f.hr_review_id where a.leave_request_id = '${leave3}'`))
      .toMatchObject([{ decided_by: U.hr }]);
  }));

  it("changed proposer: whoever proposed or revised the figure as Finance cannot classify the leave as HR, and their HR agreement is not evidence for it", () => dualRole(async () => {
    const paid = await sentRun();
    const month = await monthOf(paid);
    // (a) Finance A records "to reconcile"; the dual-role person then proposes the figure as Finance; they cannot be the HR who confirms it
    const leave = await leaveFor(E.emp, paid);
    expect(await agree(leave, { [month]: { finding: "to_reconcile", reason: "Fictional: bank file not back" } })).toMatchObject({ ok: true });
    const fid = (await findings(leave))[0]!.id as string;
    expect(await resolve(U.hrFin, fid, RECOVER)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ needs: "hr_classification", carried: false }) }] });
    expect(await actors(fid)).toEqual([U.hrFin]);
    expect(await hrConfirm(U.hrFin, fid)).toMatchObject({ ...SAME, message: expect.stringMatching(/proposed or verified this pay figure as Finance.*another HR Admin/) });
    expect((await findings(leave))[0]).toMatchObject({ hr_decision: null, status: "open" });
    expect(await listed(U.hrFin, fid)).toMatchObject([{ role: "finance", needs: "hr_classification", can_hr_confirm: false }]);
    // an HR agreement the proposer records afterwards is not evidence for their figure, whoever verifies
    await hrAgreed(leave, E.emp, U.hrFin);
    expect(await resolve(U.finAlt, fid, RECOVER)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ needs: "hr_classification", carried: false }) }] });
    expect(await adjustments(leave)).toEqual([]);
    // another HR Admin confirms; the figure is then verified and carried once
    expect(await hrConfirm(U.hr, fid)).toMatchObject({ ok: true });
    expect(await resolve(U.finAlt, fid, RECOVER)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true }) }] });
    expect(await adjustments(leave)).toMatchObject([{ direction: "recover", amount: 300, status: "open" }]);
    // (b) Finance A proposes, the dual-role person confirms as HR, then tries to REVISE the proposal as a different Finance actor
    const leave2 = await leaveFor(E.emp2, paid);
    expect(await agree(leave2, { [month]: UNDERPAID })).toMatchObject({ ok: true });
    const fid2 = (await findings(leave2))[0]!.id as string;
    expect(await hrConfirm(U.hrFin, fid2)).toMatchObject({ ok: true });
    expect(await resolve(U.hrFin, fid2, { ...UNDERPAID, amount: 999 })).toMatchObject(SAME);
    expect((await findings(leave2))[0]).toMatchObject({ amount: 120, hr_decision: "confirmed", status: "open" });
    // a different Finance person revises the figure: the HR confirmation by another person still stands, and it is carried once
    expect(await resolve(U.finAlt, fid2, { ...UNDERPAID, amount: 80 })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true }) }] });
    expect(await adjustments(leave2)).toMatchObject([{ direction: "pay_employee", amount: 80, status: "open" }]);
    // HR never sees a figure, whoever proposed it
    const leave3 = await leaveFor(E.mgr, paid);
    expect(await agree(leave3, { [month]: RECOVER }, U.hrFin)).toMatchObject({ ok: true });
    const fid3 = (await findings(leave3))[0]!.id as string;
    const hrView = await listed(U.hr, fid3);
    expect(hrView).toMatchObject([{ role: "hr", needs: "hr_classification" }]);
    expect(JSON.stringify(hrView)).not.toMatch(/300|amount|authoris|reason|consent/i);
  }));

  it("Finance is asked again about the same month after the run was returned: the new answer closes the earlier hold, and both stay on record", async () => {
    const id = await submitted();
    const month = await monthOf(id);
    const leave = await leaveFor(E.emp2, id);
    expect(await agree(leave, { [month]: { finding: "difference", reason: "Fictional: a day is missing" } })).toMatchObject({ ok: true });
    expect(await go(U.fin, id, "finance", "rejected", "Fictional: a day is missing")).toMatchObject({ ok: true });
    const repl = await replace(id);
    await generate(U.hr, repl);
    expect(await submit(U.hr, repl)).toMatchObject({ ok: true });
    expect((await state(U.fin, repl))).toMatchObject({ leave_pay_holds: 1, leave_reviews_waiting: 1 }); // the leave still waits: Finance is asked about the new run
    expect(await agree(leave, { [month]: { finding: "unchanged" } })).toMatchObject({ ok: true });
    expect(await findings(leave)).toMatchObject([{ finding: "difference", status: "settled", resolution: expect.objectContaining({ finding: "superseded" }), events: 1 }, { finding: "unchanged", status: "settled" }]);
    expect((await state(U.fin, repl))).toMatchObject({ leave_pay_holds: 0, leave_reviews_waiting: 0 });
    expect(await go(U.fin, repl, "finance")).toMatchObject({ ok: true });
  });
});
