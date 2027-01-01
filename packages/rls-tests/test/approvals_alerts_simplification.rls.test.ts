/** Rows 128-131, against a real Postgres with fictional people who each hold one job: no combined test account proves anything here. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson, setClock, seedSessions, recalc, windows, requests, alerts } = fx;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let ceo: Person, cto: Person, hr: Person, finance: Person, finEmp: Person, manager: Person, otherHr: Person;
const run = async <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const value = async <T = any>(p: Person, expr: string, params: unknown[] = []) => (await run<{ v: T }>(p, `select ${expr} as v`, params))[0]!.v; // eslint-disable-line @typescript-eslint/no-explicit-any
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const one = async <T = Row>(sql: string) => (await admin<T>(sql))[0]!;
const staff = async (managedBy: Person = manager) => {
  const p = await newPerson(COMPANY_AE, "AE");
  await db.seed(`update employees set manager_id = '${managedBy.employeeId}' where id = '${p.employeeId}'`);
  return p;
};
const founder = async (role: "ceo" | "cto") => {
  const p = await newPerson(COMPANY_AE, "AE");
  await db.seed(`insert into user_roles (user_id, role) values ('${p.userId}', '${role}')`);
  return p;
};
const openShift = async (p: Person, start: string) => {
  await seedSessions(p, [{ start, end: null }]);
  return (await one<{ id: string }>(`select id from attendance_sessions where employee_id = '${p.employeeId}' and status = 'open'`)).id;
};
const dubai = async (offset: number) => (await one<{ d: string }>(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`)).d;

beforeAll(async () => {
  await db.setup();
  await fx.setupDatabase();
  await confirmFixtureCalendar(db, "AE", 2026);
  ceo = await founder("ceo");
  cto = await founder("cto");
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  finance = await newPerson(COMPANY_AE, "AE", ["finance"]);
  finEmp = await newPerson(COMPANY_AE, "AE", ["finance"]);
  otherHr = await newPerson(COMPANY_OTHER, "AE", ["hr_admin"]);
  await db.seed(`update employees set manager_id = '${ceo.employeeId}' where id in ('${hr.employeeId}', '${manager.employeeId}', '${finEmp.employeeId}', '${finance.employeeId}')`);
  await db.seed(`update profiles set full_name = 'Fictional ' || left(id::text, 4) where full_name is null or full_name = ''`);
}, 300_000);
afterAll(async () => { await db.teardown(); });

describe("row 128: an HR employee's own missed finish time", () => {
  it("only the reporting manager can approve the exact revision; it applies once and a zero-credit check closes itself", async () => {
    await setClock("2027-01-06T06:00:00Z");
    const session = await openShift(hr, "2027-01-05T05:00:00Z");
    const sent = await value<Row>(hr, "hr_self_clock_propose($1, $2, $3)", [session, "2027-01-05T14:00:00Z", "Forgot to clock out"]);
    const again = await value<Row>(hr, "hr_self_clock_propose($1, $2, $3)", [session, "2027-01-05T14:00:00Z", "Forgot to clock out"]);
    expect([again.id, again.replayed]).toEqual([sent.id, true]);
    const second = await value<Row>(hr, "hr_self_clock_propose($1, $2, $3)", [session, "2027-01-05T14:30:00Z", "Checked the door record"]);
    await expect(value(ceo, "hr_self_clock_decide($1, $2, true)", [sent.id, sent.revision])).rejects.toThrow(/no longer waiting|changed/);
    for (const who of [hr, manager, cto, finance, otherHr]) {
      await expect(value(who, "hr_self_clock_decide($1, $2, true)", [second.id, second.revision])).rejects.toThrow(/not waiting for you/);
    }
    expect(await value(ceo, "hr_self_clock_decide($1, $2, true)", [second.id, second.revision])).toBe("applied");
    expect(await value(ceo, "hr_self_clock_decide($1, $2, true)", [second.id, second.revision])).toBe("applied");
    expect(await one(`select status, clock_out_at = '2027-01-05T14:30:00Z' as exact, hr_closed_by from attendance_sessions where id = '${session}'`))
      .toEqual({ status: "closed", exact: true, hr_closed_by: ceo.userId });
    expect(await one(`select count(*)::int as n from hr_correction_notices where employee_id = '${hr.employeeId}'`)).toEqual({ n: 1 });
    // under the credit threshold: verified by the approver, nothing left to review, and no role was given
    const ws = await windows(hr);
    expect(ws.map((w) => [w.days, w.hr_verification_required])).toEqual([[0, true]]);
    expect(await one(`select hr_verified_by, status from recovery_windows where id = '${ws[0]!.id}'`)).toEqual({ hr_verified_by: ceo.userId, status: "closed" });
    expect(await one(`select count(*)::int as n from user_roles where user_id = '${ceo.userId}' and role = 'hr_admin'`)).toEqual({ n: 0 });
  });

  it("an ordinary employee has the ordinary route, and an HR closure alone verifies nothing", async () => {
    await setClock("2027-01-07T06:00:00Z");
    const emp = await staff();
    const session = await openShift(emp, "2027-01-06T05:00:00Z");
    await expect(value(emp, "hr_self_clock_propose($1, $2, $3)", [session, "2027-01-06T14:00:00Z", "Forgot"])).rejects.toThrow(/Ask HR/);
    await run(hr, "select hr_close_attendance_session($1, $2, $3)", [session, "2027-01-06T14:00:00Z", "Fictional: confirmed by lead"]);
    expect(await one(`select hr_verified_at, hr_verification_required from recovery_windows where employee_id = '${emp.employeeId}'`))
      .toEqual({ hr_verified_at: null, hr_verification_required: true });
  });

  it("with credit, the sole HR applicant's case goes to their manager, who verifies and approves in one action; nobody verifies their own", async () => {
    await setClock("2027-01-11T06:00:00Z");
    const session = await openShift(hr, "2027-01-09T05:00:00Z"); // Saturday, a rest day
    const sent = await value<Row>(hr, "hr_self_clock_propose($1, $2, $3)", [session, "2027-01-09T13:00:00Z", "Forgot after the site visit"]);
    expect(await value(ceo, "hr_self_clock_decide($1, $2, true)", [sent.id, sent.revision])).toBe("applied");
    const [request] = (await requests(hr)).filter((r) => r.work_date === "2027-01-09");
    expect([request!.days, request!.status]).toEqual([1, "submitted"]);
    expect(await one(`select approver_id, queue_roles from approvals where entity_id = '${request!.id}'`)).toEqual({ approver_id: ceo.userId, queue_roles: null });
    await expect(run(hr, "select hr_verify_recovery_window($1, 'mine')", [request!.recovery_window_id])).rejects.toThrow(/own hours/);
    await expect(value(hr, "recovery_verify_and_approve($1, 'Checked the log')", [request!.id])).rejects.toThrow();
    await expect(value(cto, "recovery_verify_and_approve($1, 'Checked the log')", [request!.id])).rejects.toThrow(/may not verify/);
    expect((await value<Row[]>(ceo, "recovery_review_facts($1)", [[request!.id]]))[0]).toMatchObject({ needs_verification: true, can_verify: true });
    expect(await value(ceo, "recovery_verify_and_approve($1, 'Checked the log')", [request!.id])).toBe("approved");
    expect(await value(ceo, "recovery_verify_and_approve($1, 'Checked the log')", [request!.id])).toBe("already_approved");
    expect(await one(`select count(*)::int as n, sum(days)::float8 as days from comp_day_ledger where employee_id = '${hr.employeeId}' and entry_type = 'earned'`)).toEqual({ n: 1, days: 1 });
  });

  it("a shift changed after sending is not overwritten", async () => {
    await setClock("2027-01-13T06:00:00Z");
    const session = await openShift(hr, "2027-01-12T05:00:00Z");
    const sent = await value<Row>(hr, "hr_self_clock_propose($1, $2, $3)", [session, "2027-01-12T13:00:00Z", "Forgot"]);
    await db.seed(`update attendance_segments set segment_end = '2027-01-12T12:00:00Z' where session_id = '${session}';
      update attendance_sessions set status = 'closed', clock_out_at = '2027-01-12T12:00:00Z' where id = '${session}'`);
    expect(await value(ceo, "hr_self_clock_decide($1, $2, true)", [sent.id, sent.revision])).toBe("superseded");
    expect(await one(`select clock_out_at = '2027-01-12T12:00:00Z' as kept from attendance_sessions where id = '${session}'`)).toEqual({ kept: true });
  });
});

describe("row 129: acknowledged alerts follow their source", () => {
  it("an acknowledged alert waits while a check or credit is outstanding, then moves to history once, with an audit row", async () => {
    await setClock("2027-01-19T06:00:00Z");
    const emp = await staff();
    await seedSessions(emp, [{ start: "2027-01-17T20:00:00Z", end: "2027-01-18T17:30:00Z", lead: manager.employeeId }]);
    await recalc(emp);
    const [alert] = await alerts(emp, "long_work");
    await run(hr, "select acknowledge_recovery_alert($1, 'Seen')", [alert!.id]);
    const incident = async () => (await value<Row[]>(hr, "recovery_alert_incidents()")).find((i) => i.alert_id === alert!.id);
    expect(await incident()).toMatchObject({ status: "acknowledged", outcome: "verification", employee_id: emp.employeeId });
    expect((await incident())!.shifts).toHaveLength(1);
    // counting changes nothing
    const preview = await value<Row>(hr, "recovery_alerts_reconcile($1, false)", [COMPANY_AE]);
    expect([preview.moved_to_history, preview.applied]).toEqual([0, false]);
    for (const w of (await windows(emp)).filter((x) => x.hr_verification_required)) await run(hr, "select hr_verify_recovery_window($1, 'Checked with the lead')", [w.id]);
    for (const r of await requests(emp)) {
      await run(manager, "select decide_recovery_credit_request($1, 'rejected', null, 'Fictional')", [r.id]).catch(() => run(hr, "select decide_recovery_credit_request($1, 'rejected', null, 'Fictional')", [r.id]));
    }
    expect((await alerts(emp, "long_work"))[0]!.status).toBe("obsolete");
    expect(await one(`select outcome, previous_status from recovery_alert_reconciliations where alert_id = '${alert!.id}'`)).toEqual({ outcome: "handled", previous_status: "acknowledged" });
  });

  it("the backlog: preview, apply, second pass; open and unmatched alerts stay", async () => {
    await setClock("2027-01-23T06:00:00Z");
    const emp = await staff();
    const other = await staff();
    await db.seed("alter table recovery_alerts disable trigger recovery_alert_settle");
    for (const p of [emp, other]) {
      await seedSessions(p, [{ start: "2027-01-20T20:00:00Z", end: "2027-01-21T17:30:00Z", lead: manager.employeeId }]);
      await recalc(p);
    }
    for (const w of [...(await windows(emp)), ...(await windows(other))].filter((x) => x.hr_verification_required)) await run(hr, "select hr_verify_recovery_window($1, 'Checked')", [w.id]);
    for (const p of [emp, other]) await db.seed(`update recovery_credit_requests set status = 'cancelled' where employee_id = '${p.employeeId}'`);
    const ids = [(await alerts(emp, "long_work"))[0]!.id, (await alerts(other, "long_work"))[0]!.id];
    for (const id of ids) await db.seed(`update recovery_alerts set status = 'acknowledged' where id = '${id}'`);
    // the second one no longer matches its source
    await db.seed(`update recovery_alerts set period_started_at = period_started_at - interval '1 minute' where id = '${ids[1]}'`);
    await db.seed("alter table recovery_alerts enable trigger recovery_alert_settle");
    await expect(value(finance, "recovery_alerts_reconcile($1, true)", [COMPANY_AE])).rejects.toThrow(/Only HR Admin/);
    await expect(value(otherHr, "recovery_alerts_reconcile($1, true)", [COMPANY_AE])).rejects.toThrow(/Only HR Admin/);
    const first = await value<Row>(hr, "recovery_alerts_reconcile($1, true)", [COMPANY_AE]);
    expect(first.acknowledged_before.unmatched).toBe(1);
    expect(first.moved_to_history).toBeGreaterThanOrEqual(1);
    expect((await value<Row>(hr, "recovery_alerts_reconcile($1, true)", [COMPANY_AE])).moved_to_history).toBe(0);
    expect((await one(`select status from recovery_alerts where id = '${ids[0]}'`)).status).toBe("obsolete");
    expect((await one(`select status from recovery_alerts where id = '${ids[1]}'`)).status).toBe("acknowledged");
    expect((await value<Row[]>(hr, "recovery_alert_incidents()")).find((i) => i.alert_id === ids[1])).toMatchObject({ outcome: "unmatched" });
    expect(await value<Row[]>(otherHr, "recovery_alert_incidents()")).toEqual([]);
  });
});

describe("row 130: delayed leave, the sole HR employee's own leave, and pay changes", () => {
  const submit = async (p: Person, type: string, offset: number) =>
    value<string>(p, "submit_leave_request($1, $2::date, $2::date, false, false, 1, 'Fictional reason')", [type, await dubai(offset)]);
  const step = async (id: string) => one<{ id: string; approver_id: string; reviewer_basis: string | null }>(`select id, approver_id, reviewer_basis from approvals where entity_id = '${id}' and decision = 'pending'`);
  const status = async (id: string) => (await one<{ s: string }>(`select status::text as s from leave_requests where id = '${id}'`)).s;
  const age = (approval: string, days: number) => db.seed(`update approvals set created_at = now() - interval '${days} days' where id = '${approval}'`);
  beforeAll(async () => {
    await db.seed(`
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${randomUUID()}', 'AE', 'leave_rules', 301, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 301;
    `);
  });

  it("HR cannot decide early; after the waiting time the first valid decision wins", async () => {
    const p = await staff();
    const id = await submit(p, "sick", 20);
    const a = await step(id);
    await expect(value(hr, "leave_hr_direct_decide($1, true, 'Team is covered')", [a.id])).rejects.toThrow(/still has time/);
    await age(a.id, 12);
    const row = (await value<Row[]>(hr, "leave_manager_steps_waiting()")).find((r) => r.request_id === id)!;
    expect(row).toMatchObject({ ordinary: true, can_decide: true });
    await expect(value(finance, "leave_hr_direct_decide($1, true, 'Team is covered')", [a.id])).rejects.toThrow(/not yours/);
    await expect(value(hr, "leave_hr_direct_decide($1, true, '')", [a.id])).rejects.toThrow(/short reason/);
    expect(await value(hr, "leave_hr_direct_decide($1, true, 'Team is covered')", [a.id])).toBe("approved");
    expect(await status(id)).toBe("approved");
    await expect(run(manager, "select decide_leave_approval($1, 'approved', null)", [a.id])).rejects.toThrow();
    await expect(value(hr, "leave_hr_direct_decide($1, true, 'Team is covered')", [a.id])).rejects.toThrow(/already decided/);
  });

  it("the sole HR employee's own late leave is one decision by their founder manager, with a reason", async () => {
    const id = await submit(hr, "sick", -20);
    const a = await step(id);
    expect(a.approver_id).toBe(ceo.userId);
    await expect(run(ceo, "select decide_leave_approval($1, 'approved', null)", [a.id])).rejects.toThrow(/short reason/);
    await expect(run(cto, "select decide_leave_approval($1, 'approved', 'Fictional')", [a.id])).rejects.toThrow();
    await run(ceo, "select decide_leave_approval($1, 'approved', 'Absence confirmed')", [a.id]);
    expect(await status(id)).toBe("approved");
    expect(await one(`select count(*)::int as n from approvals where entity_id = '${id}' and reviewer_basis = 'hr_final'`)).toEqual({ n: 0 });
    expect(await one(`select count(*)::int as n from user_roles where user_id = '${ceo.userId}' and role = 'hr_admin'`)).toEqual({ n: 0 });
  });

  it("it moves to the other founder only when due, by someone who is neither the employee nor the new approver, and once", async () => {
    const id = await submit(hr, "sick", 40);
    const a = await step(id);
    const move = (by: Person, to: Person) => value(by, "leave_founder_cover($1, $2, 'Manager is away')", [a.id, to.employeeId]);
    await expect(move(ceo, cto)).rejects.toThrow(/still has time/);
    await age(a.id, 12);
    await expect(move(hr, cto)).rejects.toThrow(/cannot move/);
    await expect(move(cto, cto)).rejects.toThrow(/to yourself/);
    await expect(move(finance, cto)).rejects.toThrow(/cannot move/);
    expect((await value<Row[]>(ceo, "leave_founder_cover_options()"))[0]).toMatchObject({ request_id: id });
    expect(await move(ceo, cto)).toBe("moved");
    await expect(value(cto, "leave_founder_cover($1, $2, 'Moving back')", [a.id, ceo.employeeId])).rejects.toThrow(/already moved|still has time/);
    await expect(run(ceo, "select decide_leave_approval($1, 'approved', 'Fictional')", [a.id])).rejects.toThrow();
    await run(cto, "select decide_leave_approval($1, 'approved', 'Covered by the team')", [a.id]);
    expect(await status(id)).toBe("approved");
  });

  it("Q24: a job title and salary change is checked by a Finance-only person, and HR alone is not offered it", async () => {
    const p = await staff();
    await db.seed(`insert into compensation_details (employee_id, effective_from, base_salary, currency, allowances, created_by) values ('${p.employeeId}', '2025-01-01', 1000, 'AED', '{}'::jsonb, '${hr.userId}')`);
    await run(hr, "select record_employment_change($1, current_date, 'Fictional Title', 1200, null, 'Fictional review')", [p.employeeId]);
    const id = (await one<{ id: string }>(`select id from pay_change_approvals where employee_id = '${p.employeeId}' and status = 'waiting'`)).id;
    const steps = async (who: Person) => (await value<Row[]>(who, "pay_change_steps($1)", [[id]]))[0]!;
    const view = async (who: Person) => (await value<Row[]>(who, "list_pay_change_approvals($1)", [p.employeeId])).find((r) => r.id === id)!;
    expect(await steps(finance)).toMatchObject({ can_check: false, needs_authority: true, authorised_by: null });
    await run(ceo, "select pay_change_authorise($1)", [id]);
    expect(await steps(finance)).toMatchObject({ can_check: true, can_decline: true });
    expect(await steps(hr)).toMatchObject({ can_check: false, can_decline: false });
    expect(await view(finance)).toMatchObject({ my_part: "approve" });
    expect((await view(hr)).my_part).toBe("prepared");
    expect((await view(finance)).next_step).toMatch(/Finance check/);
    for (const who of [hr, otherHr]) await expect(run(who, "select decide_pay_change($1, 'approved', null)", [id])).rejects.toThrow();
    await run(finance, "select decide_pay_change($1, 'approved', null)", [id]);
    expect(await one(`select base_salary::float8 as s from compensation_details where employee_id = '${p.employeeId}' and is_current`)).toEqual({ s: 1200 });
    expect(await one(`select job_title from employees where id = '${p.employeeId}'`)).toEqual({ job_title: "Fictional Title" });
  });
});

describe("row 131: a Finance employee's own expense", () => {
  let today = "";
  let n = 0;
  async function claim() {
    n += 1;
    today ||= (await one<{ d: string }>("select leave_local_today('AE')::text as d")).d;
    const payload = { kind: "internal", employee_id: finEmp.employeeId, expense_date: today, amount: 40 + n, category: "travel", purpose: `Fictional ${n}`, receipt_path: `${COMPANY_AE}/${finEmp.employeeId}/receipts/${n}.pdf` };
    const saved = await value<Row>(finEmp, "expense_save($1::jsonb)", [JSON.stringify(payload)]);
    await value(finEmp, "expense_submit($1, $2, null)", [saved.claim_id, saved.version]);
    return (await one<{ claim_id: string; version: number }>(`select claim_id, version from expense_items where claim_id = '${saved.claim_id}'`));
  }
  const owed = async (id: string) => (await one<{ r: string | null }>(`select claim_not_owed_reason('${id}') as r`)).r;
  const mine = async (who: Person, id: string) => (await value<Row[]>(who, "expense_direct_list()")).find((r) => r.claim_id === id);

  it("the managing founder clears it in one step with both checks stored; nobody else can", async () => {
    const x = await claim();
    for (const who of [finEmp, cto, finance, hr]) await expect(value(who, "expense_founder_clear($1, $2)", [x.claim_id, x.version])).rejects.toThrow(/not waiting for you/);
    expect(await mine(ceo, x.claim_id)).toMatchObject({ can_clear: true, receipts: 1 });
    await expect(value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version + 1])).rejects.toThrow(/changed/);
    expect(await value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version])).toBe("cleared");
    expect(await value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version])).toBe("cleared");
    const events = await admin<{ action: string }>(`select action from expense_events where claim_id = '${x.claim_id}' order by id`);
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(["purpose verified", "cleared by the reporting manager"]));
    expect(await owed(x.claim_id)).toBeNull(); // payroll by default
  });

  it("direct payment: held from payroll and other payments, proof is not payment, the same founder confirms once", async () => {
    const x = await claim();
    await value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version]);
    await value(finEmp, "expense_direct_reserve($1)", [x.claim_id]);
    expect(await owed(x.claim_id)).toBe("direct_not_confirmed");
    const total = (await one<{ t: string }>(`select total_amount as t from reimbursement_claims where id = '${x.claim_id}'`)).t;
    const proof = `${COMPANY_AE}/${finEmp.employeeId}/receipts/proof-${n}.pdf`;
    await expect(value(finance, "expense_record_payment($1, $2, $3, 'AED', 'REF-1', null, $4)", [x.claim_id, today, total, `${COMPANY_AE}/${finance.employeeId}/receipts/p.pdf`])).rejects.toThrow(/held for a direct payment/);
    await value(finEmp, "expense_direct_proof($1, $2, 'REF-1', $3, null)", [x.claim_id, today, proof]);
    expect(await one(`select count(*)::int as n from expense_payments where claim_id = '${x.claim_id}'`)).toEqual({ n: 0 });
    await expect(value(finEmp, "expense_direct_release($1, 'Nothing was paid at all')", [x.claim_id])).rejects.toThrow(/may have been paid/);
    for (const who of [finEmp, cto, finance]) await expect(value(who, "expense_direct_confirm($1, 'REF-1')", [x.claim_id])).rejects.toThrow(/not waiting for you/);
    await expect(value(finance, "expense_direct_reconcile($1, true, 'Bank statement checked')", [x.claim_id])).rejects.toThrow(/can still confirm/);
    await expect(value(ceo, "expense_direct_confirm($1, 'REF-2')", [x.claim_id])).rejects.toThrow(/proof changed/);
    expect(await value(ceo, "expense_direct_confirm($1, 'REF-1')", [x.claim_id])).toBe("confirmed");
    expect(await value(ceo, "expense_direct_confirm($1, 'REF-1')", [x.claim_id])).toBe("confirmed");
    expect(await one(`select count(*)::int as n from expense_payments where claim_id = '${x.claim_id}' and reversed_at is null`)).toEqual({ n: 1 });
    expect(await owed(x.claim_id)).toBe("paid_directly");
  });

  it("a changed receipt voids the approval; with the approver gone, independent Finance reconciles", async () => {
    const x = await claim();
    await value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version]);
    await value(finEmp, "expense_direct_reserve($1)", [x.claim_id]);
    await value(finEmp, "expense_direct_proof($1, $2, 'REF-9', $3, null)", [x.claim_id, today, `${COMPANY_AE}/${finEmp.employeeId}/receipts/proof-b.pdf`]);
    await db.seed(`update reimbursement_claim_lines set receipt_file_path = receipt_file_path || '.replaced' where claim_id = '${x.claim_id}'`);
    await expect(value(ceo, "expense_direct_confirm($1, 'REF-9')", [x.claim_id])).rejects.toThrow(/changed after you approved/);
    await expect(value(finEmp, "expense_direct_reconcile($1, true, 'Bank statement checked')", [x.claim_id])).rejects.toThrow(/independent Finance/);
    expect(await value(finance, "expense_direct_reconcile($1, true, 'Bank statement checked')", [x.claim_id])).toBe("confirmed");
    expect(await owed(x.claim_id)).toBe("paid_directly");
  });
});

describe("Waiting on others: oversight without authority", () => {
  const list = (who: Person) => value<Row[]>(who, "approvals_oversight()");
  it("shows company HR who holds a step, never the holder's own, another company's or an ordinary employee's view", async () => {
    const p = await staff();
    await db.seed(`set session_replication_role = replica;
      insert into timesheets (id, employee_id, period_start, period_end, status, submitted_at) values ('${randomUUID()}', '${p.employeeId}', '2026-11-01', '2026-11-30', 'submitted', now());
      insert into approvals (entity_type, entity_id, step_order, approver_id, decision) select 'timesheet', id, 1, '${manager.userId}', 'pending' from timesheets where employee_id = '${p.employeeId}';
      set session_replication_role = origin`);
    const mine = (rows: Row[]) => rows.filter((r) => String(r.what).startsWith("Timesheet:"));
    expect(mine(await list(hr))).toHaveLength(1);
    expect(mine(await list(hr))[0]!.who).toBeTruthy();
    for (const who of [manager, otherHr, p]) expect(mine(await list(who))).toHaveLength(0);
  });
});
