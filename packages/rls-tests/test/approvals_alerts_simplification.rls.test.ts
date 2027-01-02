/** Rows 128-131, against a real Postgres with fictional people who each hold one job: no combined test account proves anything here. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson, setClock, seedSessions, recalc, windows, requests, alerts } = fx;
type Query = (sql: string, params?: unknown[]) => Promise<unknown>;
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

  it("an ordinary short shift HR closed has one exact check in Alerts; only that check clears it", async () => {
    await setClock("2027-01-14T06:00:00Z");
    const emp = await staff();
    const session = await openShift(emp, "2027-01-13T05:00:00Z");
    await run(hr, "select hr_close_attendance_session($1, $2, $3)", [session, "2027-01-13T08:32:00Z", "Fictional: confirmed by lead"]);
    const [w] = await windows(emp);
    expect([w!.days, w!.hr_verification_required]).toEqual([0, true]);
    expect(await one(`select recorded_seconds::int as s from recovery_windows where id = '${w!.id}'`)).toEqual({ s: 3 * 3600 + 32 * 60 });
    expect(await alerts(emp)).toEqual([]);
    expect(await requests(emp)).toEqual([]);
    const incident = async (who: Person) => (await value<Row[]>(who, "recovery_alert_incidents($1)", [[w!.id]]))[0];
    expect(await incident(hr)).toMatchObject({ type: "verification", verify: [{ window_id: w!.id, can: true }], shifts: [{ session_id: session, corrected: true, change_reason: "Fictional: confirmed by lead" }] });
    for (const who of [emp, otherHr]) expect(await incident(who)).toBeUndefined();
    await run(hr, "select hr_verify_recovery_window($1, 'Confirmed with the lead')", [w!.id]);
    expect(await incident(hr)).toBeUndefined();
    expect(await one(`select count(*)::int as n from hr_correction_notices where employee_id = '${emp.employeeId}'`)).toEqual({ n: 1 });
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
    const incident = async () => (await value<Row[]>(hr, "recovery_alert_incidents($1)", [[alert!.id]])).find((i) => i.alert_id === alert!.id);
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
    expect((await value<Row[]>(hr, "recovery_alert_incidents($1)", [ids])).find((i) => i.alert_id === ids[1])).toMatchObject({ outcome: "unmatched" });
    expect(await value<Row[]>(otherHr, "recovery_alert_incidents($1)", [ids])).toEqual([]);
  });
  it("a replaced period keeps its warning while the recalculated hours still need someone; the shown set must match what moves", async () => {
    await setClock("2027-01-27T06:00:00Z");
    const emp = await staff();
    await seedSessions(emp, [{ start: "2027-01-24T20:00:00Z", end: "2027-01-25T17:30:00Z", lead: manager.employeeId }]);
    await recalc(emp);
    const [alert] = await alerts(emp, "long_work");
    const period = (await one<{ period_id: string }>(`select period_id from recovery_alerts where id = '${alert!.id}'`)).period_id;
    await db.seed("alter table recovery_alerts disable trigger recovery_alert_settle");
    await db.seed(`update recovery_alerts set status = 'acknowledged' where id = '${alert!.id}'`);
    const state = async () => (await one<{ outcome: string }>(`select outcome from _recovery_alert_state('${alert!.id}')`)).outcome;
    // superseded with nothing recalculated while the shifts are still there: a person must look, it is not called resolved
    await db.seed(`set session_replication_role = replica; update recovery_periods set status = 'superseded' where id = '${period}'; set session_replication_role = origin`);
    expect(await state()).toBe("unmatched");
    // the recalculated version exists, still needs a check and raised no warning of its own: this warning stays for it
    await db.seed(`set session_replication_role = replica;
      insert into recovery_periods select (jsonb_populate_record(p, jsonb_build_object('id', gen_random_uuid(), 'started_at', p.started_at + interval '1 minute', 'status', 'ended', 'has_open_session', false))).* from recovery_periods p where p.id = '${period}';
      set session_replication_role = origin`);
    const replacement = (await one<{ id: string }>(`select id from recovery_periods where employee_id = '${emp.employeeId}' and status = 'ended' and id <> '${period}' order by started_at desc limit 1`)).id;
    await db.seed(`set session_replication_role = replica; update recovery_windows set period_id = '${replacement}' where period_id = '${period}'; set session_replication_role = origin`);
    expect(await state()).toBe("verification");
    for (const w of (await windows(emp)).filter((x) => x.hr_verification_required)) await run(hr, "select hr_verify_recovery_window($1, 'Checked')", [w.id]);
    await db.seed(`update recovery_credit_requests set status = 'cancelled' where employee_id = '${emp.employeeId}'`);
    expect(await state()).toBe("replaced");
    const shown = await value<Row>(hr, "recovery_alerts_reconcile($1, false)", [COMPANY_AE]);
    await expect(value(hr, "recovery_alerts_reconcile($1, true, 'something else')", [COMPANY_AE])).rejects.toThrow(/list changed/);
    const moved = await value<Row>(hr, "recovery_alerts_reconcile($1, true, $2)", [COMPANY_AE, shown.key]);
    expect(moved.moved_to_history).toBe(shown.eligible);
    await db.seed("alter table recovery_alerts enable trigger recovery_alert_settle");
    expect((await one(`select status from recovery_alerts where id = '${alert!.id}'`)).status).toBe("obsolete");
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

  it("the deadline is the fourth working day, or the first when urgent; a missing calendar holds it; one of two simultaneous decisions counts", async () => {
    const ageTo = async (approval: string, working: number) => {
      for (let d = 0; d < 20; d += 1) {
        await age(approval, d);
        const got = (await one<{ a: number }>(`select age as a from _leave_step_age('${approval}')`)).a;
        if (got === working) return;
      }
      throw new Error(`no date gives ${working} working days`);
    };
    const due = async (approval: string) => (await one<{ d: boolean }>(`select due as d from _leave_step_age('${approval}')`)).d;
    const later = await step(await submit(await staff(), "sick", 25));
    await ageTo(later.id, 3); expect(await due(later.id)).toBe(false);
    await ageTo(later.id, 4); expect(await due(later.id)).toBe(true);
    const soon = await step(await submit(await staff(), "sick", 1));
    await ageTo(soon.id, 0); expect(await due(soon.id)).toBe(false);
    await expect(value(hr, "leave_hr_direct_decide($1, true, 'Team is covered')", [soon.id])).rejects.toThrow(/still has time/);
    await ageTo(soon.id, 1); expect(await due(soon.id)).toBe(true);
    await age(later.id, 12);
    const mode = (m: string) => db.seed(`set session_replication_role = replica; update policy_versions set payload = jsonb_set(payload, '{deduction_mode}', '"${m}"') where policy_type = 'leave_rules' and version_no = 301; set session_replication_role = origin`);
    await mode("workingDays"); // working-day rules need a confirmed holiday calendar
    await db.seed("update leave_calendar_confirmations set status = 'superseded', superseded_at = now() where country_code = 'AE' and status = 'current'");
    try {
      await expect(value(hr, "leave_hr_direct_decide($1, true, 'Team is covered')", [later.id])).rejects.toThrow(/calendar/);
    } finally {
      await mode("calendarDays");
      await confirmFixtureCalendar(db, "AE", 2026);
    }

    for (const first of ["hr", "manager"] as const) {
      const id = await submit(await staff(), "sick", 30);
      const a = await step(id);
      await age(a.id, 12);
      const byHr = (q: Query) => q(`select leave_hr_direct_decide($1, true, 'Team is covered')`, [a.id]);
      const byManager = (q: Query) => q(`select decide_leave_approval($1, 'rejected', 'Fictional clash')`, [a.id]);
      let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
      let holding!: () => void; const isHolding = new Promise<void>((r) => { holding = r; });
      const winner = db.asUserCommit((first === "hr" ? hr : manager).userId, async (q) => { await (first === "hr" ? byHr : byManager)(q as Query); holding(); await gate; });
      await isHolding;
      const other = db.asUserCommit((first === "hr" ? manager : hr).userId, async (q) => { await (first === "hr" ? byManager : byHr)(q as Query); }).then(() => "ok", (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 200));
      open(); await winner;
      expect(await other).not.toBe("ok");
      expect(await status(id)).toBe(first === "hr" ? "approved" : "rejected");
      expect(await one(`select count(*)::int as n from approvals where entity_id = '${id}' and decision <> 'pending'`)).toEqual({ n: 1 });
    }
  });

  it("with the manager absent throughout, temporary cover moves the sole HR employee's leave to the other founder, who decides once", async () => {
    const id = await submit(hr, "sick", 55);
    const a = await step(id);
    await age(a.id, 12);
    // before any cover: nobody here can move it without appointing themselves, and both are told so
    for (const who of [hr, cto]) expect((await value<Row[]>(who, "leave_founder_cover_options()")).find((r) => r.request_id === id)).toMatchObject({ can_move: false, founders: null });
    await expect(value(cto, "leave_founder_cover($1, $2, 'Manager away')", [a.id, cto.employeeId])).rejects.toThrow(/to yourself/);
    await expect(value(hr, "leave_founder_cover($1, $2, 'Manager away')", [a.id, cto.employeeId])).rejects.toThrow(/cannot move/);
    await expect(value(finance, "leave_founder_cover($1, $2, 'Manager away')", [a.id, cto.employeeId])).rejects.toThrow(/cannot move/);
    // the existing setup step: HR Admin for a short time to an independent person
    await db.seed(`insert into user_roles (user_id, role, company_id) values ('${finance.userId}', 'hr_admin', '${COMPANY_AE}')`);
    try {
      expect((await value<Row[]>(finance, "leave_founder_cover_options()")).find((r) => r.request_id === id)).toMatchObject({ can_move: true });
      expect(await value(finance, "leave_founder_cover($1, $2, 'Manager away until next week')", [a.id, cto.employeeId])).toBe("moved");
      expect((await step(id)).approver_id).toBe(cto.userId);
      await expect(run(ceo, "select decide_leave_approval($1, 'approved', 'Late')", [a.id])).rejects.toThrow();
      await run(cto, "select decide_leave_approval($1, 'approved', 'Cover confirmed')", [a.id]);
    } finally {
      await db.seed(`delete from user_roles where user_id = '${finance.userId}' and role = 'hr_admin'`);
    }
    expect(await status(id)).toBe("approved"); // one decision: the temporary grant added no HR step
    expect(await one(`select count(*)::int as n from approvals where entity_id = '${id}'`)).toEqual({ n: 1 });
  });

  it("temporary HR cover may only move the sole HR employee's overdue ordinary leave: it cannot decide it or take it over", async () => {
    const id = await submit(hr, "sick", 70);
    const a = await step(id);
    await age(a.id, 12);
    const ordinary = await submit(await staff(), "sick", 70);
    const o = await step(ordinary);
    await age(o.id, 12);
    await db.seed(`insert into user_roles (user_id, role, company_id) values ('${finance.userId}', 'hr_admin', '${COMPANY_AE}')`);
    try {
      const listed = await value<Row[]>(finance, "leave_manager_steps_waiting()");
      expect(listed.find((r) => r.request_id === id)).toMatchObject({ can_decide: false });
      expect(listed.find((r) => r.request_id === ordinary)).toMatchObject({ can_decide: true }); // ordinary staff escalation stays
      await expect(value(finance, "leave_hr_direct_decide($1, true, 'Team is covered')", [a.id])).rejects.toThrow(/other CEO or CTO/);
      await expect(value(finance, "hr_reassign_leave_approval($1, $2, 'Taking this over')", [a.id, finance.employeeId])).rejects.toThrow();
      await expect(run(finance, "select decide_leave_approval($1, 'approved', 'Cover')", [a.id])).rejects.toThrow();
      expect(await step(id)).toMatchObject({ approver_id: ceo.userId });
      expect(await status(id)).not.toBe("approved");
      expect(await value(finance, "leave_founder_cover($1, $2, 'Manager away until next week')", [a.id, cto.employeeId])).toBe("moved");
      await run(cto, "select decide_leave_approval($1, 'approved', 'Cover confirmed')", [a.id]);
      expect(await value(finance, "leave_hr_direct_decide($1, true, 'Team is covered')", [o.id])).toBe("approved");
    } finally {
      await db.seed(`delete from user_roles where user_id = '${finance.userId}' and role = 'hr_admin'`);
    }
    expect(await status(id)).toBe("approved");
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

  it("Q24: a salary-only change, checked by a Finance-only person: declined and withdrawn changes apply nothing, an old change cannot be checked again, and the applied figure is the one shown", async () => {
    const p = await staff();
    await db.seed(`insert into compensation_details (employee_id, effective_from, base_salary, currency, allowances, created_by) values ('${p.employeeId}', '2025-01-01', 1000, 'AED', '{}'::jsonb, '${hr.userId}')`);
    const pay = async () => (await one<{ s: number }>(`select base_salary::float8 as s from compensation_details where employee_id = '${p.employeeId}' and is_current`)).s;
    const prepare = async (amount: number) => {
      await run(hr, "select record_employment_change($1, current_date, null, $2, null, 'Fictional review')", [p.employeeId, amount]);
      return (await one<{ id: string }>(`select id from pay_change_approvals where employee_id = '${p.employeeId}' and status = 'waiting'`)).id;
    };
    const declined = await prepare(1100);
    await run(ceo, "select pay_change_authorise($1)", [declined]);
    await run(finance, "select decide_pay_change($1, 'declined', 'Fictional: budget')", [declined]);
    expect(await pay()).toBe(1000);
    await expect(run(finance, "select decide_pay_change($1, 'approved', null)", [declined])).rejects.toThrow();
    const withdrawn = await prepare(1150);
    await run(ceo, "select pay_change_authorise($1)", [withdrawn]);
    await run(hr, "select withdraw_pay_change($1)", [withdrawn]);
    const current = await prepare(1250);
    await expect(run(finance, "select decide_pay_change($1, 'approved', null)", [withdrawn])).rejects.toThrow();
    await expect(run(finance, "select decide_pay_change($1, 'approved', null)", [current])).rejects.toThrow(/not authorised yet/); // the authority was for other terms
    await run(ceo, "select pay_change_authorise($1)", [current]);
    const shown = (await value<Row[]>(finance, "list_pay_change_approvals($1)", [p.employeeId])).find((r) => r.id === current)!;
    expect(JSON.stringify(shown)).toContain("1250");
    await run(finance, "select decide_pay_change($1, 'approved', null)", [current]);
    expect(await pay()).toBe(1250);
  });

  it("cards and the oversight list show what is done and what follows, only to people who may see them", async () => {
    const p = await staff();
    const id = await value<string>(p, "submit_leave_request('sick', $1::date, $1::date, false, false, 1, 'Fictional reason')", [await dubai(70)]);
    const approval = (await one<{ id: string }>(`select id from approvals where entity_id = '${id}' and decision = 'pending'`)).id;
    const mine = await value<Record<string, { done: string; then: string }>>(manager, "approval_chain($1)", [[approval]]);
    expect(mine[approval]!.done).toMatch(/^Sent \d/);
    expect(mine[approval]!.then).toBeTruthy();
    expect(await value(p, "approval_chain($1)", [[approval]])).toEqual({});
    const sheet = randomUUID(), sheetStep = randomUUID();
    await db.seed(`set session_replication_role = replica;
      insert into timesheets (id, employee_id, period_start, period_end, status, submitted_at) values ('${sheet}', '${p.employeeId}', '2026-03-02', '2026-03-08', 'submitted', now());
      insert into approvals (id, entity_type, entity_id, step_order, approver_id, decision) values ('${sheetStep}', 'timesheet', '${sheet}', 1, '${manager.userId}', 'pending');
      set session_replication_role = origin`);
    const row = (await value<Row[]>(hr, "approvals_oversight()")).find((r) => r.key === `step:${sheetStep}`)!;
    expect(row).toMatchObject({ done: expect.stringMatching(/^Sent /), then: "This decision completes it" });
    expect(String(row.what)).toMatch(/^Timesheet: .+, from 2 Mar$/);
    await db.seed(`set session_replication_role = replica; delete from approvals where id = '${sheetStep}'; delete from timesheets where id = '${sheet}'; set session_replication_role = origin`);
    await expect(value(p, "_approval_chain($1)", [approval])).rejects.toThrow(/permission denied/);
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
  async function claim(who: Person = finEmp) {
    n += 1;
    today ||= (await one<{ d: string }>("select leave_local_today('AE')::text as d")).d;
    const payload = { kind: "internal", employee_id: who.employeeId, expense_date: today, amount: 40 + n, category: "travel", purpose: `Fictional ${n}`, receipt_path: `${COMPANY_AE}/${who.employeeId}/receipts/${n}.pdf` };
    const saved = await value<Row>(who, "expense_save($1::jsonb)", [JSON.stringify(payload)]);
    await value(who, "expense_submit($1, $2, null)", [saved.claim_id, saved.version]);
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

  /** The private bucket stand-in: a proof counts only while its file is really there. */
  const put = async (path: string) => { await db.seed(`insert into storage.buckets (id, name) values ('receipts', 'receipts') on conflict do nothing; insert into storage.objects (bucket_id, name) values ('receipts', '${path}')`); return path; };
  const file = (p: Person, name: string) => put(`${COMPANY_AE}/${p.employeeId}/receipts/${name}.pdf`);
  const proofOf = async (id: string) => (await one<{ id: string | null }>(`select proof_id as id from expense_direct_reservations where claim_id = '${id}' order by reserved_at desc limit 1`)).id!;
  const held = async (who: Person = finEmp) => {
    const x = await claim(who);
    await value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version]);
    await value(who, "expense_direct_reserve($1)", [x.claim_id]);
    return x;
  };
  const prove = async (id: string, reference: string, name: string, replaces: string | null = null, who: Person = finEmp) =>
    value<string>(who, "expense_direct_proof($1, $2, $3, $4, null, $5)", [id, today, reference, await file(who, name), replaces]);
  const total = async (id: string) => (await one<{ t: string }>(`select total_amount as t from reimbursement_claims where id = '${id}'`)).t;
  const readable = (who: Person, path: string) => value<boolean>(who, "expense_may_read_object($1)", [path]);

  it("direct payment: held from payroll and other payments, proof is not payment, and the confirmation binds the exact proof", async () => {
    const x = await held();
    expect(await owed(x.claim_id)).toBe("direct_not_confirmed");
    await expect(value(finance, "expense_record_payment($1, $2, $3, 'AED', 'REF-1', null, $4)", [x.claim_id, today, await total(x.claim_id), await file(finance, `rec-${n}`)])).rejects.toThrow(/held for a payment/);
    // an upload that never arrived records nothing and leaves the hold
    await expect(value(finEmp, "expense_direct_proof($1, $2, 'REF-1', $3, null)", [x.claim_id, today, `${COMPANY_AE}/${finEmp.employeeId}/receipts/lost-${n}.pdf`])).rejects.toThrow(/did not arrive/);
    const first = await prove(x.claim_id, "REF-1", `one-${n}`);
    expect(await prove2(x.claim_id, `one-${n}`)).toBe(first); // the same proof again after a lost answer
    expect(await one(`select count(*)::int as n from notifications where payload ->> 'claim_id' = '${x.claim_id}' and user_id = '${ceo.userId}' and payload::text like '%payment proof is waiting%'`)).toEqual({ n: 1 });
    const path = `${COMPANY_AE}/${finEmp.employeeId}/receipts/one-${n}.pdf`;
    for (const who of [ceo, finance, finEmp]) expect(await readable(who, path), who.userId).toBe(true);
    for (const who of [cto, hr, manager, otherHr]) expect(await readable(who, path)).toBe(false);
    expect(await value(ceo, "expense_proof_path($1)", [first])).toBe(path);
    expect(await value(cto, "expense_proof_path($1)", [first])).toBeNull();
    expect(await mine(ceo, x.claim_id)).toMatchObject({ can_confirm: true, claimant_name: expect.any(String), reference: "REF-1", paid_on: today, proof_id: first, currency: "AED" });
    // a different file and date under the SAME reference is a new revision: the screen that shows the old one cannot confirm
    const second = await prove(x.claim_id, "REF-1", `two-${n}`, first);
    await expect(value(finEmp, "expense_direct_proof($1, $2, 'REF-1', $3, null, $4)", [x.claim_id, today, await file(finEmp, `stale-${n}`), first])).rejects.toThrow(/proof changed/);
    await expect(value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, first])).rejects.toThrow(/proof changed/);
    expect(await one(`select count(*)::int as n from expense_direct_proofs where claim_id = '${x.claim_id}'`)).toEqual({ n: 2 });
    for (const who of [finEmp, cto, finance]) await expect(value(who, "expense_direct_confirm($1, $2)", [x.claim_id, second])).rejects.toThrow(/not waiting for you/);
    await expect(value(finance, "expense_direct_reconcile($1, true, 'Bank statement checked', $2)", [x.claim_id, second])).rejects.toThrow(/can still confirm/);
    await db.seed(`delete from storage.objects where name like '%/two-${n}.pdf'`);
    await expect(value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, second])).rejects.toThrow(/cannot be found/);
    await put(`${COMPANY_AE}/${finEmp.employeeId}/receipts/two-${n}.pdf`);
    await expect(value(finEmp, "expense_direct_release($1, 'Nothing was paid at all')", [x.claim_id])).rejects.toThrow(/may have been paid/);
    expect(await value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, second])).toBe("confirmed");
    expect(await value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, second])).toBe("confirmed");
    expect(await one(`select count(*)::int as n from expense_payments where claim_id = '${x.claim_id}' and reversed_at is null`)).toEqual({ n: 1 });
    expect(await owed(x.claim_id)).toBe("paid_directly");
  });
  const prove2 = async (id: string, name: string) => value<string>(finEmp, "expense_direct_proof($1, $2, 'REF-1', $3, null, null)", [id, today, `${COMPANY_AE}/${finEmp.employeeId}/receipts/${name}.pdf`]);

  it("changed terms, an unsure transfer, lost Finance access and an approver who does not act each open the independent Finance route and no other", async () => {
    const x = await held();
    const proof = await prove(x.claim_id, "REF-9", `b-${n}`);
    await db.seed(`update reimbursement_claim_lines set receipt_file_path = receipt_file_path || '.replaced' where claim_id = '${x.claim_id}'`);
    await expect(value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, proof])).rejects.toThrow(/changed after you approved/);
    await expect(value(finEmp, "expense_direct_reconcile($1, true, 'Bank statement checked', $2)", [x.claim_id, proof])).rejects.toThrow(/independent Finance/);
    await expect(value(finance, "expense_direct_reconcile($1, true, 'Bank statement checked')", [x.claim_id])).rejects.toThrow(/proof changed/);
    expect(await value(finance, "expense_direct_reconcile($1, true, 'Bank statement checked', $2)", [x.claim_id, proof])).toBe("confirmed");

    // a cancelled or unknown transfer stays held: no "give back", no confirmation by the approver
    const u = await held();
    expect(await value(finEmp, "expense_direct_unsure($1, 'Transfer shows as cancelled, not sure')", [u.claim_id])).toBe("held");
    await expect(value(finEmp, "expense_direct_release($1, 'Nothing was paid at all')", [u.claim_id])).rejects.toThrow(/may have been paid/);
    expect(await owed(u.claim_id)).toBe("direct_not_confirmed");
    expect(await mine(finance, u.claim_id)).toMatchObject({ can_reconcile: true, reconcile_reason: "unsure" });
    expect(await value(finance, "expense_direct_reconcile($1, false, 'Bank shows no debit at all')", [u.claim_id])).toBe("released");
    expect(await owed(u.claim_id)).toBeNull();

    // the claimant loses Finance (cover removed): the liability stays visible and is settled by someone else
    const y = await held();
    const p2 = await prove(y.claim_id, "REF-10", `c-${n}`);
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${finEmp.userId}' and role = 'finance'`);
    try {
      await expect(prove(y.claim_id, "REF-10", `c2-${n}`, p2)).rejects.toThrow(/Finance access has changed/);
      await expect(value(ceo, "expense_direct_confirm($1, $2)", [y.claim_id, p2])).rejects.toThrow(/Finance access has changed/);
      expect(await owed(y.claim_id)).toBe("direct_not_confirmed");
      expect(await mine(finance, y.claim_id)).toMatchObject({ can_reconcile: true, reconcile_reason: "claimant_authority" });
      const z = await claim().catch(() => null);
      if (z) await expect(value(finEmp, "expense_direct_reserve($1)", [z.claim_id])).rejects.toThrow(/Finance access has changed/);
      expect(await value(finance, "expense_direct_reconcile($1, true, 'Bank statement checked', $2)", [y.claim_id, p2])).toBe("confirmed");
    } finally {
      await db.seed(`update user_roles set revoked_at = null where user_id = '${finEmp.userId}' and role = 'finance'`);
    }

    // the approver is eligible but has not acted for four working days: the named independent route opens, nobody is appointed
    const w = await held();
    const p3 = await prove(w.claim_id, "REF-11", `d-${n}`);
    expect(await mine(finance, w.claim_id)).toMatchObject({ can_reconcile: false });
    expect((await mine(finEmp, w.claim_id))!.finance_names).toBeTruthy();
    await db.seed(`update expense_direct_reservations set proof_at = now() - interval '12 days' where claim_id = '${w.claim_id}'`);
    expect(await mine(finance, w.claim_id)).toMatchObject({ can_reconcile: true, reconcile_reason: "approver_overdue" });
    expect(await value(finance, "expense_direct_reconcile($1, true, 'Bank statement checked', $2)", [w.claim_id, p3])).toBe("confirmed");
  });

  it("a founder who prepared the allocation as Finance cover does not then clear it", async () => {
    const x = await claim();
    await db.seed(`update expense_allocations set allocated_by = '${ceo.userId}' where claim_id = '${x.claim_id}'`);
    await expect(value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version])).rejects.toThrow(/usual separate checks/);
    expect(await mine(ceo, x.claim_id)).toBeUndefined();
    await db.seed(`update expense_allocations set allocated_by = null where claim_id = '${x.claim_id}'`);
    await db.seed(`insert into expense_events (claim_id, action, actor, version) values ('${x.claim_id}', 'job identified', '${ceo.userId}', 1)`);
    expect(await mine(ceo, x.claim_id)).toBeUndefined();
  });

  it("the payroll run and the direct hold taken at the same moment leave one route only, in either order", async () => {
    let month = 0;
    for (const first of ["reserve", "payroll"] as const) {
      month += 1;
      const x = await claim();
      await value(ceo, "expense_founder_clear($1, $2)", [x.claim_id, x.version]);
      const run_ = randomUUID();
      await run(hr, "insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, 2033, $4)", [run_, COMPANY_AE, month, hr.userId]);
      const generate = (q: Query) => q(`select count(*) from generate_payroll_export_lines($1)`, [run_]);
      const reserve = (q: Query) => q(`select expense_direct_reserve($1)`, [x.claim_id]);
      let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
      let holding!: () => void; const isHolding = new Promise<void>((r) => { holding = r; });
      const a = db.asUserCommit((first === "reserve" ? finEmp : hr).userId, async (q) => { await (first === "reserve" ? reserve : generate)(q as Query); holding(); await gate; });
      await isHolding;
      const b = db.asUserCommit((first === "reserve" ? hr : finEmp).userId, async (q) => { await (first === "reserve" ? generate : reserve)(q as Query); }).then(() => "ok", (e: Error) => e.message);
      let waited = false;
      for (let i = 0; i < 100 && !waited; i++) {
        waited = (await one<{ n: number }>("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).n > 0;
        if (!waited) await new Promise((r) => setTimeout(r, 50));
      }
      open(); await a;
      const second = await b;
      expect(waited).toBe(true);
      const lines = (await one<{ n: number }>(`select count(*)::int as n from payroll_export_lines where source_reference_id = '${x.claim_id}'`)).n;
      const holds = (await one<{ n: number }>(`select count(*)::int as n from expense_direct_reservations where claim_id = '${x.claim_id}' and status = 'reserved'`)).n;
      expect([lines, holds]).toEqual(first === "reserve" ? [0, 1] : [1, 0]);
      if (first === "payroll") expect(second).toMatch(/already on a payroll run/);
      expect(await one(`select count(*)::int as n from expense_allocations where claim_id = '${x.claim_id}'`)).toEqual({ n: 1 });
    }
  });

  it("a transfer reported uncertain before any proof can still be recorded as paid once bank evidence is attached, and only once", async () => {
    const x = await held();
    await value(finEmp, "expense_direct_unsure($1, 'The bank screen timed out, not sure')", [x.claim_id]);
    // the claimant, still Finance, may add the evidence; the hold and the independent check stay
    expect(await mine(finEmp, x.claim_id)).toMatchObject({ can_proof: true, can_confirm: false, can_reconcile: false });
    const proof = await prove(x.claim_id, "REF-40", `u-${n}`);
    await expect(value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, proof])).rejects.toThrow(/not sure/);
    await expect(value(finEmp, "expense_direct_reconcile($1, true, 'Bank statement checked', $2)", [x.claim_id, proof])).rejects.toThrow(/independent Finance/);
    expect(await owed(x.claim_id)).toBe("direct_not_confirmed");
    expect(await value(finance, "expense_direct_reconcile($1, true, 'Bank statement shows the debit', $2)", [x.claim_id, proof])).toBe("confirmed");
    expect(await value(finance, "expense_direct_reconcile($1, true, 'Bank statement shows the debit', $2)", [x.claim_id, proof])).toBe("confirmed");
    expect(await one(`select count(*)::int as n from expense_payments where claim_id = '${x.claim_id}'`)).toEqual({ n: 1 });
    expect(await one(`select count(*)::int as n from expense_allocations where claim_id = '${x.claim_id}'`)).toEqual({ n: 1 });
    expect(await owed(x.claim_id)).toBe("paid_directly");

    // the claimant has lost Finance access: the independent reviewer attaches the bank evidence, then records it
    const y = await held();
    await value(finEmp, "expense_direct_unsure($1, 'The bank screen timed out, not sure')", [y.claim_id]);
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${finEmp.userId}' and role = 'finance'`);
    try {
      expect(await mine(finance, y.claim_id)).toMatchObject({ can_evidence: true, can_reconcile: true, amount: Number(await total(y.claim_id)), claimant_name: expect.any(String) });
      const path = await file(finance, `ev-${n}`);
      const attach = (who: Person, at: string) => value<string>(who, "expense_direct_proof($1, $2, 'BANK-41', $3, null, null)", [y.claim_id, today, at]);
      await expect(attach(finEmp, await file(finEmp, `no-${n}`))).rejects.toThrow(/Finance access has changed/);
      await expect(attach(hr, await file(hr, `no2-${n}`))).rejects.toThrow(/Only the person/);
      const evidence = await attach(finance, path);
      expect(await attach(finance, path)).toBe(evidence);
      expect(await owed(y.claim_id)).toBe("direct_not_confirmed");
      expect(await one(`select amount::text as a, payee_employee_id, recorded_by from expense_direct_proofs where id = '${evidence}'`))
        .toEqual({ a: expect.any(String), payee_employee_id: finEmp.employeeId, recorded_by: finance.userId });
      expect(await one(`select p.amount = c.total_amount and p.currency = c.currency as same from expense_direct_proofs p join reimbursement_claims c on c.id = p.claim_id where p.id = '${evidence}'`)).toEqual({ same: true });
      await expect(value(finEmp, "expense_direct_confirm($1, $2)", [y.claim_id, evidence])).rejects.toThrow(/not waiting for you/);
      expect(await value(finance, "expense_direct_reconcile($1, true, 'Bank statement shows the debit', $2)", [y.claim_id, evidence])).toBe("confirmed");
    } finally {
      await db.seed(`update user_roles set revoked_at = null where user_id = '${finEmp.userId}' and role = 'finance'`);
    }
    expect(await one(`select count(*)::int as n from expense_payments where claim_id = '${y.claim_id}'`)).toEqual({ n: 1 });
  });

  const reversedAfterPayment = async (reference: string, who: Person = finEmp) => {
    const x = await held(who);
    const proof = await prove(x.claim_id, reference, `${reference}-${n}`, null, who);
    await value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, proof]);
    const pay = await one<{ id: string; amount: string }>(`select id, amount from expense_payments where claim_id = '${x.claim_id}'`);
    const prep = await newPerson(COMPANY_AE, "AE", ["finance"]);
    const rev = await value<string>(prep, "expense_reversal_report($1, $2, $3, 'Bank returned the transfer', $4, null)", [pay.id, pay.amount, today, await file(prep, `${reference}-rev-${n}`)]);
    await value(finance, "expense_reversal_review($1, 'confirm', 'Statement shows the full return')", [rev]);
    return { ...x, rev, amount: pay.amount };
  };

  it("payroll chosen after a reversal stays chosen: no direct payment or recorded payment, and one payroll line", async () => {
    const other = await claim();
    await value(ceo, "expense_founder_clear($1, $2)", [other.claim_id, other.version]);
    const x = await reversedAfterPayment("REF-50");
    expect(await value(finance, "expense_reversal_repay($1, 'payroll')", [x.rev])).toBe("payroll");
    expect(await mine(finEmp, x.claim_id)).toMatchObject({ can_reserve: false });
    await expect(value(finEmp, "expense_direct_reserve($1)", [x.claim_id])).rejects.toThrow(/through payroll/);
    await expect(value(finance, "expense_record_payment($1, $2, $3, 'AED', 'REF-HAND', null, $4)", [x.claim_id, today, x.amount, await file(finance, `hand-${n}`)])).rejects.toThrow(/through payroll/);
    expect(await owed(x.claim_id)).toBeNull();
    const run_ = randomUUID();
    await run(hr, "insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 9, 2033, $3)", [run_, COMPANY_AE, hr.userId]);
    await run(hr, "select count(*) from generate_payroll_export_lines($1)", [run_]);
    await run(hr, "select count(*) from generate_payroll_export_lines($1)", [run_]);
    expect(await one(`select count(*)::int as n from payroll_export_lines where source_reference_id = '${x.claim_id}'`)).toEqual({ n: 1 });
    await expect(value(finEmp, "expense_direct_reserve($1)", [x.claim_id])).rejects.toThrow(/through payroll|payroll run/);
    expect(await one(`select count(*)::int as n from expense_direct_reservations where claim_id = '${x.claim_id}' and status <> 'confirmed'`)).toEqual({ n: 0 });
  });

  it("direct repayment chosen after a reversal is not handed back to payroll by the claimant; only an independent check changes it", async () => {
    const x = await reversedAfterPayment("REF-60");
    expect(await value(finance, "expense_reversal_repay($1, 'direct')", [x.rev])).toBe("direct");
    expect(await mine(finEmp, x.claim_id)).toMatchObject({ can_release: false, can_unsure: true, can_proof: true });
    await expect(value(finEmp, "expense_direct_release($1, 'Nothing was paid at all')", [x.claim_id])).rejects.toThrow(/independent Finance/);
    expect(await owed(x.claim_id)).toBe("direct_not_confirmed");
    await value(finEmp, "expense_direct_unsure($1, 'Nothing was sent, please check')", [x.claim_id]);
    const history = async () => admin(`select p.reversed_at is not null as reversed, v.status, v.route from expense_payments p join expense_payment_reversals v on v.payment_id = p.id where p.claim_id = '${x.claim_id}'`);
    const before = await history();
    expect(await value(finance, "expense_direct_reconcile($1, false, 'Bank shows no debit at all')", [x.claim_id])).toBe("released");
    expect(await owed(x.claim_id)).toBeNull();
    // Payroll now holds: no new direct payment from a fresh or an old page, and none recorded by hand.
    expect(await mine(finEmp, x.claim_id)).toMatchObject({ can_reserve: false, held: null });
    await expect(value(finEmp, "expense_direct_reserve($1)", [x.claim_id])).rejects.toThrow(/through payroll/);
    await expect(value(finance, "expense_record_payment($1, $2, $3, 'AED', 'REF-HAND', null, $4)", [x.claim_id, today, x.amount, await file(finance, `hand-${n}`)])).rejects.toThrow(/through payroll/);
    // the earlier decisions stay as they were made, and the change is recorded
    expect(await history()).toEqual(before);
    expect(before).toEqual([{ reversed: true, status: "confirmed", route: "direct" }]);
    expect((await admin<{ action: string }>(`select action from expense_events where claim_id = '${x.claim_id}' order by id`)).map((e) => e.action).slice(-2))
      .toEqual(["direct payment reconciled as not paid", "repayment returned to payroll"]);
    const run_ = randomUUID();
    await run(hr, "insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 10, 2033, $3)", [run_, COMPANY_AE, hr.userId]);
    await run(hr, "select count(*) from generate_payroll_export_lines($1)", [run_]);
    await run(hr, "select count(*) from generate_payroll_export_lines($1)", [run_]);
    expect(await admin(`select amount::float8 as amount, currency from payroll_export_lines where source_reference_id = '${x.claim_id}'`)).toEqual([{ amount: Number(x.amount), currency: "AED" }]);
    await expect(value(finEmp, "expense_direct_reserve($1)", [x.claim_id])).rejects.toThrow(/through payroll|payroll run/);
  });

  describe("a reversed expense of someone who is leaving (payroll and final settlement)", () => {
    let period = 0;
    const month = (n: number) => [((n - 1) % 12) + 1, 2034 + Math.floor((n - 1) / 12)]; // one run a month, however many runs the tests make
    const runPayroll = async (id: string = randomUUID()) => {
      period += 1;
      await run(hr, "insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)", [id, COMPANY_AE, ...month(period), hr.userId]);
      await run(hr, "select count(*) from generate_payroll_export_lines($1)", [id]);
      return id;
    };
    const again = (id: string) => run(hr, "select count(*) from generate_payroll_export_lines($1)", [id]);
    const lines = (claimId: string) => admin(`select employee_id, amount::float8 as amount, currency from payroll_export_lines where source_reference_id = '${claimId}'`);
    const view = (employee: string) => value<Row>(hr, "final_settlement_view($1)", [employee]);
    const ids = (list: Row[]) => list.map((c) => c.id).sort();
    /** A departing Finance employee with a reversed expense on the payroll route, and a second ordinary one as the comparison. */
    async function leaving(reference: string) {
      const who = await newPerson(COMPANY_AE, "AE", ["finance"]);
      await db.seed(`update employees set manager_id = '${ceo.employeeId}' where id = '${who.employeeId}'`);
      await db.seed(`insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) select id, hire_date, 9000, 'AED', '${hr.userId}' from employees where id = '${who.employeeId}' and not exists (select 1 from compensation_details where employee_id = '${who.employeeId}')`);
      const x = await reversedAfterPayment(reference, who);
      await value(finance, "expense_reversal_repay($1, 'payroll')", [x.rev]);
      const other = await claim(who);
      await value(ceo, "expense_founder_clear($1, $2)", [other.claim_id, other.version]);
      await db.seed(`update employees set employment_status = 'terminated', termination_date = '${today}' where id = '${who.employeeId}'`);
      return { who, x, other, amount: Number(x.amount), otherAmount: Number(await total(other.claim_id)) };
    }
    async function approveSettlement(employee: string) {
      const saved = await value<Row>(hr, "final_settlement_save($1, $2, $3)", [employee, (await view(employee)).live.fingerprint, "Reconciled with the records."]);
      await value(finance, "final_settlement_finance_check($1, $2)", [saved.id, "Checked pay and claims."]);
      return value<Row>(cto, "final_settlement_approve($1)", [saved.id]);
    }
    const events = (claimId: string) => admin(`select action from expense_events where claim_id = '${claimId}' order by id`);

    beforeAll(async () => {
      today ||= (await one<{ d: string }>("select leave_local_today('AE')::text as d")).d;
      for (const [component, applies] of [["exit_leave", true], ["end_of_service_benefit", false]] as const) {
        await value(hr, "settlement_method_validation_record($1, 'AE', $2, $3, 'rule v1', 'Fictional regime', 'Basic pay only', 30, '2020-01-01', 'Worked example FIC-01', 'Fictional Local Reviewer', '2026-01-05')", [COMPANY_AE, component, applies]);
      }
    });

    it("payroll first: the settlement lists it as on a run and never adds it again", async () => {
      const t = await leaving("REF-70");
      const runId = await runPayroll();
      const before = await events(t.x.claim_id);
      let claims = (await view(t.who.employeeId)).live.figures.claims;
      expect(ids(claims.included_not_sent)).toEqual([t.x.claim_id, t.other.claim_id].sort());
      expect(claims).toMatchObject({ payable_amount: 0, approved_not_on_run: [] });
      const approved = await approveSettlement(t.who.employeeId);
      expect(approved.figures.claims).toMatchObject({ payable_amount: 0, approved_not_on_run: [] });
      await again(runId);
      await runPayroll();
      // fixture only: the run is marked sent directly, without the unrelated approval chain and its first-salary hold
      await db.seed(`set session_replication_role = replica; update payroll_export_runs set status = 'approved', sent_at = now() where id = '${runId}'; reset session_replication_role;`);
      claims = (await view(t.who.employeeId)).live.figures.claims;
      expect(ids(claims.sent)).toEqual([t.x.claim_id, t.other.claim_id].sort());
      expect(claims.payable_amount).toBe(0);
      expect(await lines(t.x.claim_id)).toEqual([{ employee_id: t.who.employeeId, amount: t.amount, currency: "AED" }]);
      expect(await events(t.x.claim_id)).toEqual(before);
    });

    const state = async (claimId: string) => (await one<{ s: string | null }>(`select _claim_settlement_state('${claimId}') as s`)).s;
    const position = async (claimId: string) => (await value<Row[]>(finance, "(select coalesce(jsonb_agg(p), '[]'::jsonb) from claim_payroll_positions($1) p)", [[claimId]]))[0]?.payroll_position;
    const step = async (claimId: string) => (await one<{ next: string }>(`select expense_step('${claimId}') ->> 'next' as next`)).next;
    const answer = (who: Person, statementId: string, claimId: string, choice: string, note: string | null = "Checked against the bank statement") =>
      value<string>(who, "final_settlement_payment_answer($1, $2, $3, $4)", [statementId, claimId, choice, note]);
    const open = async (employee: string, who: Person = finance) => ((await value<Row>(who, "final_settlement_payment_checks($1)", [employee])).open as Row[]);
    const amounts = (list: Row[]) => Object.fromEntries(list.map((c) => [c.id ?? c.claim_id, Number(c.amount)]));
    const byHand = async (runId: string, employee: string, claimId: string, amount: number) =>
      run(finance, "insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by) values ($1, $2, 'reimbursement', $3, 'AED', 'reimbursement_claim', $4, true, $5)", [runId, employee, amount, claimId, finance.userId]);
    const payments = async (claimId: string, amount: number) =>
      value(finance, "expense_record_payment($1, $2, $3, 'AED', 'REF-HAND', null, $4)", [claimId, today, String(amount), await file(finance, `hand-${randomUUID()}`)]);
    const reopen = (id: string) => value<Row>(hr, "final_settlement_reopen($1, $2)", [id, "The settlement is being redone."]);
    const save = async (employee: string) => value<Row>(hr, "final_settlement_save($1, $2, $3)", [employee, (await view(employee)).live.fingerprint, "Reconciled with the records."]);
    /** An older claim with no expense record at all, as entered before expenses existed. */
    async function legacy(employee: string, amount: number) {
      const id = randomUUID();
      await db.seed(`insert into reimbursement_claims (id, employee_id, currency, status) values ('${id}', '${employee}', 'AED', 'draft');
        insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${id}', 1, '${today}', 'travel', ${amount});
        update reimbursement_claims set status = 'approved' where id = '${id}';`);
      return id;
    }

    it("settlement first: every claim the approved settlement adds is paid no other way, ordinary, reversed or old", async () => {
      const t = await leaving("REF-80");
      const old = await legacy(t.who.employeeId, t.otherAmount); // the same value as another claim: matched by identity, never by amount
      const unrelated = await claim(finEmp);
      await value(ceo, "expense_founder_clear($1, $2)", [unrelated.claim_id, unrelated.version]);
      const approved = await approveSettlement(t.who.employeeId);
      const mineIds = [t.x.claim_id, t.other.claim_id, old].sort();
      expect(ids(approved.figures.claims.approved_not_on_run)).toEqual(mineIds);
      expect(approved.figures.claims.payable_amount).toBe(t.amount + t.otherAmount * 2);
      expect([approved.figures.currency, approved.figures.claims.held]).toEqual(["AED", undefined]);
      const runId = await runPayroll();
      await again(runId);
      await runPayroll();
      for (const id of mineIds) {
        expect(await lines(id)).toEqual([]);
        expect(await state(id)).toBe("in_final_settlement");
        expect(await position(id)).toBe("in_final_settlement");
        await expect(byHand(runId, t.who.employeeId, id, t.otherAmount)).rejects.toThrow(/final settlement/);
        await expect(payments(id, id === t.x.claim_id ? t.amount : t.otherAmount)).rejects.toThrow(/final settlement/);
      }
      expect(await lines(unrelated.claim_id)).toHaveLength(1); // an unrelated person's claim is paid as usual
      expect(await step(t.other.claim_id)).toMatch(/Included in final settlement/);
      expect(await mine(finance, t.other.claim_id)).toMatchObject({ settlement: "in_final_settlement", can_reserve: false });
      await expect(value(t.who, "expense_direct_reserve($1)", [t.other.claim_id])).rejects.toThrow(/paid through payroll|final settlement/);
      await expect(value(t.who, "expense_direct_reserve($1)", [t.x.claim_id])).rejects.toThrow(/through payroll|final settlement/);
      // approving it neither removes its own claims nor makes it out of date, and saving again changes nothing
      const now = await view(t.who.employeeId);
      expect(now).toMatchObject({ latest_out_of_date: false });
      expect(ids(now.live.figures.claims.approved_not_on_run)).toEqual(mineIds);
      await expect(save(t.who.employeeId)).rejects.toThrow(/already covers these figures/);
      // a claim approved afterwards is not part of it, and reaches payroll once
      const later = await legacy(t.who.employeeId, 21);
      expect(await state(later)).toBeNull();
      await runPayroll();
      expect(await lines(later)).toEqual([{ employee_id: t.who.employeeId, amount: 21, currency: "AED" }]);
      expect(await events(t.x.claim_id)).not.toContainEqual({ action: "repayment returned to payroll" });
    });

    it("reopened by HR: held on every route until Finance says, with paid, unpaid and unsure answered claim by claim", async () => {
      const t = await leaving("REF-81");
      const old = await legacy(t.who.employeeId, 31);
      const approved = await approveSettlement(t.who.employeeId);
      const all = [t.x.claim_id, t.other.claim_id, old];
      await reopen(approved.id);
      const runId = await runPayroll();
      for (const id of all) {
        expect(await state(id)).toBe("settlement_unconfirmed");
        expect(await position(id)).toBe("settlement_unconfirmed");
        expect(await lines(id)).toEqual([]);
        await expect(byHand(runId, t.who.employeeId, id, 31)).rejects.toThrow(/Finance needs to confirm/);
        await expect(payments(id, id === old ? 31 : id === t.x.claim_id ? t.amount : t.otherAmount)).rejects.toThrow(/Finance needs to confirm/);
      }
      await expect(value(t.who, "expense_direct_reserve($1)", [t.other.claim_id])).rejects.toThrow(/paid through payroll|Finance needs to confirm/);
      // the reservation itself is refused by the database, whichever function asks
      await expect(db.seed(`insert into expense_direct_reservations (claim_id, clearance_id, amount, currency, reserved_by) select '${t.x.claim_id}', id, 1, 'AED', '${finance.userId}' from expense_founder_clearances where claim_id = '${t.x.claim_id}' limit 1`)).rejects.toThrow(/Finance needs to confirm/);
      expect(amounts(await open(t.who.employeeId))).toEqual({ [t.x.claim_id]: t.amount, [t.other.claim_id]: t.otherAmount, [old]: 31 });
      // a replacement version lists them as held and does not add them
      const replacement = await save(t.who.employeeId);
      expect(replacement.figures.claims).toMatchObject({ payable_amount: 0, approved_not_on_run: [] });
      expect(amounts(replacement.figures.claims.held)).toEqual({ [t.x.claim_id]: t.amount, [t.other.claim_id]: t.otherAmount, [old]: 31 });
      expect(replacement.unresolved.map((i: Row) => i.code)).toContain("claims_payment_unconfirmed");
      // who may answer: Finance of the company, never HR, the person owed, another company or the one who reopened it
      const finOther = await newPerson(COMPANY_OTHER, "AE", ["finance"]);
      for (const who of [hr, ceo, t.who, finOther]) await expect(answer(who, approved.id, old, "paid")).rejects.toThrow(/Only Finance/);
      const both = await newPerson(COMPANY_AE, "AE", ["finance", "hr_admin"]);
      const t2 = await leaving("REF-82");
      const a2 = await approveSettlement(t2.who.employeeId);
      await value(both, "final_settlement_reopen($1, $2)", [a2.id, "I am correcting it."]);
      await expect(answer(both, a2.id, t2.other.claim_id, "unpaid")).rejects.toThrow(/another Finance person/);
      expect((await open(t2.who.employeeId, both))[0]).toMatchObject({ can_answer: false, reopened_by_you: true });
      expect((await value<Row[]>(both, "final_settlement_payment_tasks()")).map((x) => x.employee_id)).not.toContain(t2.who.employeeId);
      const lapsed = await newPerson(COMPANY_AE, "AE", ["finance"]);
      await db.seed(`update user_roles set revoked_at = now() where user_id = '${lapsed.userId}'`);
      await expect(answer(lapsed, approved.id, old, "paid")).rejects.toThrow(/Only Finance/);
      // one task for each person, whatever the number of claims
      expect((await value<Row[]>(finance, "final_settlement_payment_tasks()")).filter((x) => x.employee_id === t.who.employeeId)).toEqual([expect.objectContaining({ claims: 3 })]);
      // the person owed, another company and an ordinary colleague cannot read the questions or answers either
      for (const who of [t.who, finOther, await newPerson(COMPANY_AE, "AE")]) await expect(value(who, "final_settlement_payment_checks($1)", [t.who.employeeId])).rejects.toThrow(/not found|not permitted/);
      // a payment or a sent line already on record is a conflict: it cannot be released as unpaid, only held or confirmed
      const sentRun = await runPayroll();
      await db.seed(`set session_replication_role = replica; insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by) values ('${sentRun}', '${t.who.employeeId}', 'reimbursement', 31, 'AED', 'reimbursement_claim', '${old}', false, '${hr.userId}');
        update payroll_export_runs set sent_at = now() where id = '${sentRun}'; set session_replication_role = origin`);
      expect((await open(t.who.employeeId)).find((c) => c.claim_id === old)?.unpaid_blocked).toMatch(/held for reconciliation/);
      await expect(answer(finance, approved.id, old, "unpaid", "Nothing left the account")).rejects.toThrow(/held for reconciliation/);
      expect(await state(old)).toBe("settlement_unconfirmed");
      await db.seed(`set session_replication_role = replica; delete from payroll_export_lines where source_reference_id = '${old}'; set session_replication_role = origin`);
      await expect(answer(finance, approved.id, old, "unpaid", "no")).rejects.toThrow(/at least 10/);
      await expect(answer(finance, replacement.id, old, "paid")).rejects.toThrow(/not part of that settlement/);
      expect(await answer(finance, approved.id, t.x.claim_id, "paid", "Bank reference FIC-900")).toBe("paid");
      expect(await answer(finance, approved.id, t.x.claim_id, "paid", "Bank reference FIC-900")).toBe("paid"); // a lost reply repeats safely
      await expect(answer(finance, approved.id, t.x.claim_id, "unpaid")).rejects.toThrow(/already answered/);
      expect(await answer(finance, approved.id, t.other.claim_id, "unpaid", "Nothing left the account")).toBe("unpaid");
      expect(await answer(finance, approved.id, old, "unsure", null)).toBe("unsure");
      expect([await state(t.x.claim_id), await state(t.other.claim_id), await state(old)]).toEqual(["settlement_paid", null, "settlement_unconfirmed"]);
      expect((await open(t.who.employeeId)).map((c) => [c.claim_id, c.last_answer])).toEqual([[old, "unsure"]]);
      await runPayroll();
      expect(await lines(t.other.claim_id)).toEqual([{ employee_id: t.who.employeeId, amount: t.otherAmount, currency: "AED" }]);
      expect([await lines(t.x.claim_id), await lines(old)]).toEqual([[], []]);
      // finished later; the stored answers are history and cannot be edited
      expect(await answer(finance, approved.id, old, "unpaid", "Confirmed nothing was sent")).toBe("unpaid");
      await runPayroll();
      await runPayroll();
      expect(await lines(old)).toEqual([{ employee_id: t.who.employeeId, amount: 31, currency: "AED" }]);
      expect(await admin(`select answer, amount::float8 as amount from final_settlement_claim_answers where claim_id = '${old}' order by seq`)).toEqual([{ answer: "unsure", amount: 31 }, { answer: "unpaid", amount: 31 }]);
      await expect(db.seed(`update final_settlement_claim_answers set answer = 'paid' where claim_id = '${old}'`)).rejects.toThrow(/never changed/);
      // the next version adds neither the paid one nor those payroll now carries
      const next = await save(t.who.employeeId);
      expect(next.figures.claims.payable_amount).toBe(0);
      expect(ids(next.figures.claims.held)).toEqual([t.x.claim_id]);
      expect(next.unresolved.map((i: Row) => i.code)).not.toContain("claims_payment_unconfirmed");
      const last = await approveSettlement(t.who.employeeId);
      expect(last).toMatchObject({ id: next.id, status: "approved" });
      expect(last.figures.claims).toMatchObject({ payable_amount: 0, approved_not_on_run: [] });
      expect(ids(last.figures.claims.held)).toEqual([t.x.claim_id]);
      expect([await state(t.x.claim_id), await lines(t.x.claim_id)]).toEqual(["settlement_paid", []]);
    });

    it("replaced by saving changed figures: the earlier approval's claims are held, and a verified unpaid one is owed once", async () => {
      const t = await leaving("REF-83");
      const approved = await approveSettlement(t.who.employeeId);
      // a change HR records makes the approved version out of date; saving reopens it by itself
      await db.seed(`insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${t.who.employeeId}', 'loan', 5, 'AED', '${today}', '${hr.userId}')`);
      const replacement = await save(t.who.employeeId);
      expect(replacement.version_no).toBe(approved.version_no + 1);
      expect(replacement.figures.claims.payable_amount).toBe(0);
      expect(ids(replacement.figures.claims.held)).toEqual([t.x.claim_id, t.other.claim_id].sort());
      expect(await save(t.who.employeeId)).toMatchObject({ replayed: true, id: replacement.id });
      await runPayroll();
      expect([await lines(t.x.claim_id), await lines(t.other.claim_id)]).toEqual([[], []]);
      await answer(finance, approved.id, t.other.claim_id, "unpaid", "Nothing left the account");
      await answer(finance, approved.id, t.x.claim_id, "paid", "Bank reference FIC-901");
      // the released claim goes to the next version, which then owes it; payroll no longer can
      const next = await approveSettlement(t.who.employeeId);
      expect(next.figures.claims.payable_amount).toBe(t.otherAmount);
      expect(await state(t.other.claim_id)).toBe("in_final_settlement");
      await runPayroll();
      expect([await lines(t.x.claim_id), await lines(t.other.claim_id)]).toEqual([[], []]);
    });

    it("an earlier period's approval, and a run prepared before this rule: held, shown in reports and never sent with the claim", async () => {
      const t = await leaving("REF-86");
      const runId = await runPayroll(); // not a thing the database allows after approval: stands for a run prepared before the upgrade
      await db.seed(`set session_replication_role = replica; delete from payroll_export_lines where source_reference_id in ('${t.other.claim_id}', '${t.x.claim_id}'); set session_replication_role = origin`);
      const approved = await approveSettlement(t.who.employeeId);
      await db.seed(`set session_replication_role = replica; insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
        values ('${runId}', '${t.who.employeeId}', 'reimbursement', ${t.otherAmount}, 'AED', 'reimbursement_claim', '${t.other.claim_id}', false, '${hr.userId}'); set session_replication_role = origin`);
      const send = () => db.seed(`update payroll_export_runs set status = 'submitted' where id = '${runId}'`); // whichever path moves the run forward
      await expect(send()).rejects.toThrow(/final settlement covers/);
      const report = async (status: string) => JSON.stringify((await value<Row>(finance, "rpt_report('reimbursements', $1, $2, $3::jsonb, 'screen', 200, 0)", [today, today, JSON.stringify({ status })])));
      await again(runId); // generating again leaves the covered claim out, once and for all
      expect(await lines(t.other.claim_id)).toEqual([]);
      expect(await report("in_final_settlement")).toContain("Included in final settlement");
      expect(await report("in_final_settlement")).toContain('"group":"included in final settlement"');
      await reopen(approved.id);
      expect(await report("settlement_unconfirmed")).toContain("Held: Finance needs to confirm payment");
      expect(await report("settlement_unconfirmed")).toContain('"group":"held, Finance needs to confirm payment"');
      // an approval from an earlier employment period keeps its claims out of the next period's settlement
      await answer(finance, approved.id, t.x.claim_id, "unpaid", "Nothing left the account");
      const second = await approveSettlement(t.who.employeeId);
      expect(ids(second.figures.claims.approved_not_on_run)).toEqual([t.x.claim_id]);
      await db.seed(`set session_replication_role = replica; update final_settlement_statements set period_start = period_start - 400 where id = '${second.id}'; set session_replication_role = origin`);
      const now = await view(t.who.employeeId);
      expect(now.live.figures.claims.payable_amount).toBe(0);
      expect(now.live.inputs.claims.find((c: Row) => c.id === t.x.claim_id)).toMatchObject({ hold: "other_settlement" });
    });

    it("a released claim taken by payroll and a replacement settlement at the same moment is owed by one of them", async () => {
      for (const first of ["approval", "payroll"] as const) {
        const t = await leaving(first === "approval" ? "REF-84" : "REF-85");
        const approved = await approveSettlement(t.who.employeeId);
        await reopen(approved.id);
        await answer(finance, approved.id, t.other.claim_id, "unpaid", "Nothing left the account");
        const saved = await save(t.who.employeeId);
        await value(finance, "final_settlement_finance_check($1, $2)", [saved.id, "Checked pay and claims."]);
        const runId = randomUUID();
        period += 1;
        await run(hr, "insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)", [runId, COMPANY_AE, ...month(period), hr.userId]);
        const approve = (q: Query) => q("select final_settlement_approve($1)", [saved.id]);
        const generate = (q: Query) => q("select count(*) from generate_payroll_export_lines($1)", [runId]);
        let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
        let holding!: () => void; const isHolding = new Promise<void>((r) => { holding = r; });
        const a = db.asUserCommit((first === "approval" ? cto : hr).userId, async (q) => { await (first === "approval" ? approve : generate)(q as Query); holding(); await gate; });
        await isHolding;
        const b = db.asUserCommit((first === "approval" ? hr : cto).userId, async (q) => { await (first === "approval" ? generate : approve)(q as Query); }).then(() => null, (e: Error) => e.message);
        await new Promise((r) => setTimeout(r, 400));
        go();
        await a;
        await b;
        const owed = (await state(t.other.claim_id)) === "in_final_settlement" ? 1 : 0;
        expect([owed, (await lines(t.other.claim_id)).length]).toEqual(first === "approval" ? [1, 0] : [0, 1]);
      }
    });

    const checks = (employee: string, who: Person = finance) => value<Row>(who, "final_settlement_payment_checks($1)", [employee]);
    const tasksFor = async (who: Person, employee: string) => (await value<Row[]>(who, "final_settlement_payment_tasks()")).filter((x) => x.employee_id === employee).map((x) => x.claims);
    const raise = (who: Person, answerId: string, reason = "The wrong claim was marked", evidence = "Bank statement FIC-77 reread") =>
      value<string>(who, "final_settlement_correction_raise($1, $2, $3)", [answerId, reason, evidence]);
    const review = (who: Person, id: string, outcome: string, note = "Compared with the bank statement", reconciliation: string | null = null) =>
      value<string>(who, "final_settlement_correction_review($1, $2, $3, $4)", [id, outcome, note, reconciliation]);
    const inForce = async (employee: string, claimId: string) => ((await checks(employee)).answered as Row[]).find((a) => a.claim_id === claimId && a.in_force)!;
    const history = (claimId: string) => admin(`select answer, amount::float8 as amount, currency, decided_by, correction_id is not null as corrected from final_settlement_claim_answers where claim_id = '${claimId}' order by seq`);
    const finPerson = () => newPerson(COMPANY_AE, "AE", ["finance"]);
    /** Two claims of the same value, date and version, told apart only by what they are for. */
    async function twins() {
      const who = await newPerson(COMPANY_AE, "AE");
      await db.seed(`insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) select id, hire_date, 9000, 'AED', '${hr.userId}' from employees where id = '${who.employeeId}' and not exists (select 1 from compensation_details where employee_id = '${who.employeeId}')`);
      await db.seed(`update employees set employment_status = 'terminated', termination_date = '${today}' where id = '${who.employeeId}'`);
      const transport = await legacy(who.employeeId, 500), materials = await legacy(who.employeeId, 500);
      await db.seed(`set session_replication_role = replica; update reimbursement_claim_lines set description = 'Transport to the site' where claim_id = '${transport}'; update reimbursement_claim_lines set description = 'Materials for the stand' where claim_id = '${materials}'; set session_replication_role = origin`);
      const v1 = await approveSettlement(who.employeeId);
      return { who, transport, materials, v1 };
    }

    it("two claims alike in amount, date and version are named apart, answered apart and reported apart", async () => {
      const t = await twins();
      await reopen(t.v1.id);
      const asked = (await checks(t.who.employeeId)).open as Row[];
      expect(new Set(asked.map((c) => [c.amount, c.claim_date, c.version_no].join())).size).toBe(1);
      expect(Object.fromEntries(asked.map((c) => [c.claim_id, [c.description, c.can_view]]))).toEqual({ [t.transport]: ["Transport to the site", true], [t.materials]: ["Materials for the stand", true] });
      await answer(finance, t.v1.id, t.transport, "paid", "Bank reference FIC-910");
      await answer(finance, t.v1.id, t.materials, "unpaid", "Nothing left the account");
      expect(((await checks(t.who.employeeId)).answered as Row[]).map((a) => [a.claim_id, a.description, a.answer])).toEqual([[t.transport, "Transport to the site", "paid"], [t.materials, "Materials for the stand", "unpaid"]]);
      const v2 = await save(t.who.employeeId);
      expect([v2.figures.claims.payable_amount, ids(v2.figures.claims.approved_not_on_run), ids(v2.figures.claims.held)]).toEqual([500, [t.materials], [t.transport]]);
      const rows = (await value<Row>(finance, "rpt_report('reimbursements', $1, $2, '{}'::jsonb, 'screen', 200, 0)", [today, today])).rows as Row[];
      expect(Object.fromEntries(rows.filter((r) => [t.transport, t.materials].includes(r.claim_ref)).map((r) => [r.claim_ref, r.status]))).toEqual({ [t.transport]: "Paid with the final settlement", [t.materials]: "Outstanding" });
    });

    it("after a version settled as unpaid, reopening the next one puts the question back to the first reopener", async () => {
      const t = await twins();
      const a = await finPerson(), b = await finPerson();
      await value(a, "final_settlement_reopen($1, $2)", [t.v1.id, "Redoing the figures."]);
      expect(await tasksFor(a, t.who.employeeId)).toEqual([]); // the reopener of an open question stays out
      await expect(answer(a, t.v1.id, t.materials, "unpaid")).rejects.toThrow(/another Finance person/);
      await answer(b, t.v1.id, t.materials, "unpaid", "Nothing left the account");
      await answer(b, t.v1.id, t.transport, "unpaid", "Nothing left the account");
      const v2 = await approveSettlement(t.who.employeeId);
      expect(v2.figures.claims.payable_amount).toBe(1000);
      await reopen(v2.id);
      const mineNow = (await checks(t.who.employeeId, a)).open as Row[];
      expect(mineNow.map((c) => [c.can_answer, c.reopened_by_you, c.version_no])).toEqual([[true, false, v2.version_no], [true, false, v2.version_no]]);
      expect(await tasksFor(a, t.who.employeeId)).toEqual([2]); // one task, two claims
      expect(await answer(a, v2.id, t.transport, "paid", "Bank reference FIC-911")).toBe("paid");
      expect(await tasksFor(a, t.who.employeeId)).toEqual([1]);
    });

    it("a wrong paid is corrected by a second person: held at once, released once, both answers kept", async () => {
      const t = await twins();
      const second = await finPerson();
      await reopen(t.v1.id);
      await answer(finance, t.v1.id, t.transport, "paid", "Bank reference FIC-912"); // an answer recorded before any correction
      await answer(finance, t.v1.id, t.materials, "paid", "Bank reference FIC-913");
      const row = await inForce(t.who.employeeId, t.materials);
      expect(row).toMatchObject({ answer: "paid", can_correct: true });
      for (const who of [hr, ceo, t.who, await newPerson(COMPANY_OTHER, "AE", ["finance"])]) await expect(raise(who, row.answer_id)).rejects.toThrow(/Only Finance/);
      await expect(raise(finance, row.answer_id, "short")).rejects.toThrow(/Say why/);
      await expect(raise(finance, row.answer_id, "The wrong claim was marked", "x")).rejects.toThrow(/reference/);
      const id = await raise(finance, row.answer_id); // the original answerer may raise it
      expect(await raise(finance, row.answer_id)).toBe(id); // a lost reply repeats safely
      await expect(raise(second, row.answer_id)).rejects.toThrow(/already waiting/);
      expect([await state(t.materials), await state(t.transport)]).toEqual(["settlement_unconfirmed", "settlement_paid"]);
      const runId = await runPayroll();
      expect(await lines(t.materials)).toEqual([]);
      await expect(byHand(runId, t.who.employeeId, t.materials, 500)).rejects.toThrow(/Finance needs to confirm/);
      await expect(payments(t.materials, 500)).rejects.toThrow(/Finance needs to confirm/);
      await expect(answer(second, t.v1.id, t.materials, "unpaid")).rejects.toThrow(/correction of this claim is waiting/);
      // not the person who raised it or whose answer it is (the same person here), nor whoever reopened the version
      await expect(review(finance, id, "verified")).rejects.toThrow(/Someone else checks/);
      const both = await newPerson(COMPANY_AE, "AE", ["finance", "hr_admin"]);
      expect(await tasksFor(finance, t.who.employeeId)).toEqual([]);
      expect(await tasksFor(second, t.who.employeeId)).toEqual([1]);
      expect((await checks(t.who.employeeId, second)).corrections[0]).toMatchObject({ status: "waiting", can_review: true, prior_answer: "paid", proposed: "unpaid", blockers: [], description: "Materials for the stand" });
      expect((await checks(t.who.employeeId, finance)).corrections[0].can_review).toBe(false);
      await expect(review(second, id, "verified", "ok")).rejects.toThrow(/at least 10/);
      expect(await review(second, id, "unsure", "Part of it may have left")).toBe("unsure");
      expect([await state(t.materials), await tasksFor(second, t.who.employeeId)]).toEqual(["settlement_unconfirmed", [1]]);
      const lapsed = await finPerson();
      await db.seed(`update user_roles set revoked_at = now() where user_id = '${lapsed.userId}'`);
      await expect(review(lapsed, id, "verified")).rejects.toThrow(/Only Finance/);
      // two reviewers at the same moment: one decision stands
      const outcomes = await Promise.all([second, both].map((who) => db.asUserCommit(who.userId, (q) => (q as Query)("select final_settlement_correction_review($1, 'verified', 'Compared with the bank statement', null)", [id])).then(() => "ok", (e: Error) => e.message)));
      expect(outcomes.filter((o) => o === "ok")).toHaveLength(1);
      expect(outcomes.find((o) => o !== "ok")).toMatch(/already decided/);
      expect(await state(t.materials)).toBeNull();
      const kept = await history(t.materials);
      expect(kept.map((h: Row) => [h.answer, h.amount, h.currency, h.corrected])).toEqual([["paid", 500, "AED", false], ["unpaid", 500, "AED", true]]);
      expect(kept[0]!.decided_by).toBe(finance.userId);
      await runPayroll();
      await runPayroll();
      expect(await lines(t.materials)).toEqual([{ employee_id: t.who.employeeId, amount: 500, currency: "AED" }]);
      expect(await lines(t.transport)).toEqual([]);
      await expect(raise(finance, row.answer_id)).rejects.toThrow(/no longer the answer in force/);
      await expect(db.seed(`update final_settlement_claim_corrections set reason = 'x' where id = '${id}'`)).rejects.toThrow(/never changed/);
      await expect(db.seed(`delete from final_settlement_correction_reviews where correction_id = '${id}'`)).rejects.toThrow(/never changed/);
    });

    it("a wrong unpaid is corrected to paid, after the settlement that took the claim is reopened; a rejected correction changes nothing", async () => {
      const t = await twins();
      const second = await finPerson(), third = await finPerson();
      await reopen(t.v1.id);
      await answer(finance, t.v1.id, t.transport, "unpaid", "Nothing left the account");
      await answer(finance, t.v1.id, t.materials, "unpaid", "Nothing left the account");
      const v2 = await approveSettlement(t.who.employeeId);
      expect(v2.figures.claims.payable_amount).toBe(1000);
      // rejected: the earlier answer stands, and the claim stays owed once by version 2
      const no = await raise(second, (await inForce(t.who.employeeId, t.transport)).answer_id);
      expect(await state(t.transport)).toBe("settlement_unconfirmed");
      expect((await view(t.who.employeeId)).latest_out_of_date).toBe(true);
      await expect(review(second, no, "rejected")).rejects.toThrow(/Someone else checks/); // nobody decides their own proposal
      await expect(review(finance, no, "rejected")).rejects.toThrow(/Someone else checks/); // nor the person whose answer it corrects
      expect(await review(third, no, "rejected", "The statement shows nothing")).toBe("rejected");
      expect([await state(t.transport), (await inForce(t.who.employeeId, t.transport)).answer]).toEqual(["in_final_settlement", "unpaid"]);
      expect((await view(t.who.employeeId)).latest_out_of_date).toBe(false);
      // verified to paid: the approved version 2 still counts the money, so it is named and reopened first
      const yes = await raise(second, (await inForce(t.who.employeeId, t.materials)).answer_id);
      expect(((await checks(t.who.employeeId, third)).corrections as Row[]).find((c) => c.correction_id === yes)!.blockers).toEqual([expect.objectContaining({ hard: true, record: expect.stringContaining(`version ${v2.version_no} is approved`) })]);
      await expect(review(third, yes, "verified")).rejects.toThrow(/Reopen that version/);
      await reopen(v2.id);
      expect(await review(third, yes, "verified")).toBe("verified");
      expect([await state(t.materials), await state(t.transport)]).toEqual(["settlement_paid", "settlement_unconfirmed"]);
      const v3 = await save(t.who.employeeId);
      expect([v3.figures.claims.payable_amount, ids(v3.figures.claims.held)]).toEqual([0, [t.materials, t.transport].sort()]);
      await runPayroll();
      expect([await lines(t.materials), await lines(t.transport)]).toEqual([[], []]);
    });

    it("later records are shown and respected: a payment record blocks release until reversed; a sent line needs a written reconciliation", async () => {
      const t = await twins();
      const second = await finPerson();
      await reopen(t.v1.id);
      await answer(finance, t.v1.id, t.transport, "paid", "Bank reference FIC-914");
      await answer(finance, t.v1.id, t.materials, "paid", "Bank reference FIC-915");
      const runId = await runPayroll();
      await db.seed(`set session_replication_role = replica; insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by) values ('${runId}', '${t.who.employeeId}', 'reimbursement', 500, 'AED', 'reimbursement_claim', '${t.transport}', false, '${hr.userId}');
        update payroll_export_runs set sent_at = now() where id = '${runId}';
        insert into expense_payments (claim_id, payee_employee_id, paid_on, amount, currency, reference, evidence_path, recorded_by) values ('${t.materials}', '${t.who.employeeId}', '${today}', 500, 'AED', 'FIC-OUT', 'fictional/proof', '${second.userId}'); set session_replication_role = origin`);
      const blocked = await raise(finance, (await inForce(t.who.employeeId, t.materials)).answer_id);
      await expect(review(second, blocked, "verified", "Compared with the bank statement", "Looked at both records")).rejects.toThrow(/Reverse that record/);
      await db.seed(`set session_replication_role = replica; update expense_payments set reversed_at = now(), reversed_by = '${second.userId}', reversal_reason = 'Recorded in error' where claim_id = '${t.materials}'; set session_replication_role = origin`);
      expect(await review(second, blocked, "verified")).toBe("verified");
      expect(await state(t.materials)).toBeNull();
      const sent = await raise(finance, (await inForce(t.who.employeeId, t.transport)).answer_id);
      expect(((await checks(t.who.employeeId, second)).corrections as Row[]).find((c) => c.correction_id === sent)!.blockers).toEqual([expect.objectContaining({ hard: false, record: expect.stringContaining("Sent does not prove payment") })]);
      await expect(review(second, sent, "verified")).rejects.toThrow(/Write down what you reconciled/);
      expect(await review(second, sent, "verified", "Compared with the bank statement", "Bank shows the run line unpaid; payroll pays it once")).toBe("verified");
      expect(await state(t.transport)).toBeNull();
      await runPayroll();
      // the sent line is kept and stays the only line
      expect(await lines(t.transport)).toEqual([{ employee_id: t.who.employeeId, amount: 500, currency: "AED" }]);
      expect(await lines(t.materials)).toHaveLength(1);
    });

    it("Finance's settlement notes stay out of the expense that an ordinary entrant reads", async () => {
      // a project manager, not Finance, enters a modern expense for a colleague who then leaves
      const pm = await newPerson(COMPANY_AE, "AE"), who = await newPerson(COMPANY_AE, "AE"), second = await finPerson();
      const project = randomUUID();
      await db.seed(`insert into proj_company_grants (user_id, company_id, capabilities) values ('${pm.userId}', '${COMPANY_AE}', '{}'), ('${who.userId}', '${COMPANY_AE}', '{}') on conflict do nothing;
        insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${project}', '${COMPANY_AE}', 'FIC-P1', 'Fictional stand', 'internal', '${pm.userId}', '${pm.userId}');
        insert into proj_project_members (project_id, user_id, role) values ('${project}', '${pm.userId}', 'pm'), ('${project}', '${who.userId}', 'member') on conflict do nothing;
        update proj_project_members set added_at = now() - interval '400 days' where project_id = '${project}';
        insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) select id, hire_date, 9000, 'AED', '${hr.userId}' from employees where id = '${who.employeeId}' and not exists (select 1 from compensation_details where employee_id = '${who.employeeId}')`);
      const claimId = (await value<Row>(pm, "expense_save($1::jsonb)", [JSON.stringify({ kind: "project", project_id: project, employee_id: who.employeeId, expense_date: today, amount: 75, category: "travel", purpose: "Fictional delivery run", receipt_path: `${COMPANY_AE}/${pm.employeeId}/receipts/delegated.pdf` })])).claim_id as string;
      // fixture only: cleared without the review chain, which this test is not about
      await db.seed(`set session_replication_role = replica; update reimbursement_claims set status = 'approved' where id = '${claimId}'; update expense_items set stage = 'cleared' where claim_id = '${claimId}';
        insert into expense_events (claim_id, actor, action, note, version) values ('${claimId}', '${pm.userId}', 'returned', 'KEEP-ORDINARY-NOTE', 1); reset session_replication_role`);
      await db.seed(`update employees set employment_status = 'terminated', termination_date = '${today}' where id = '${who.employeeId}'`);
      const v1 = await approveSettlement(who.employeeId);
      await reopen(v1.id);

      await answer(finance, v1.id, claimId, "unsure", "PRIVATE-UNSURE cannot find it yet");
      await answer(finance, v1.id, claimId, "paid", "PRIVATE-BANKREF-0001 on the statement");
      const first = await raise(finance, (await inForce(who.employeeId, claimId)).answer_id, "PRIVATE-REASON wrong line", "PRIVATE-EVIDENCE statement page");
      await review(second, first, "unsure", "PRIVATE-HOLDNOTE asked the bank");
      await review(second, first, "verified", "PRIVATE-VERIFYNOTE nothing left", "PRIVATE-RECONCILED note");
      const next = await raise(finance, (await inForce(who.employeeId, claimId)).answer_id, "PRIVATE-REASON2 found it after all", "PRIVATE-EVIDENCE2 second page");
      const third = await finPerson(); // the second person gave the answer now being corrected
      await review(third, next, "rejected", "PRIVATE-REJECTNOTE not this claim");

      const readers = [pm, who];
      for (const reader of readers) {
        const shown = await value<Row>(reader, "expense_view($1)", [claimId]);
        expect(shown).toMatchObject({ claim_id: claimId });
        const notes = (shown.events as Row[]).map((e) => e.note).filter(Boolean);
        expect(notes).toContain("KEEP-ORDINARY-NOTE");
        expect(JSON.stringify(shown)).not.toMatch(/PRIVATE-/);
        expect((shown.events as Row[]).filter((e) => e.action.startsWith("final settlement")).map((e) => [e.action, e.note])).toEqual([
          ["final settlement payment: being confirmed", null], ["final settlement payment: paid", null],
          ["final settlement payment: being confirmed", null], ["final settlement payment: being confirmed", null], ["final settlement payment: unpaid", null],
          ["final settlement payment: being confirmed", null], ["final settlement payment: unpaid", null]]);
        await expect(checks(who.employeeId, reader)).rejects.toThrow(/not permitted/);
        expect(await run(reader, "select 1 from audit_log where table_name like 'final_settlement_claim%'")).toEqual([]);
        expect(await run(reader, "select 1 from final_settlement_claim_answers")).toEqual([]); // row security: not theirs
      }
      expect(await admin(`select note from expense_events where claim_id = '${claimId}' and note like '%PRIVATE-%'`)).toEqual([]);
      // the restricted record keeps every word of it, for those who may read the settlement
      const record = JSON.stringify(await checks(who.employeeId, second));
      for (const mark of ["BANKREF-0001", "REASON wrong line", "EVIDENCE statement page", "HOLDNOTE", "VERIFYNOTE", "RECONCILED", "REASON2", "EVIDENCE2", "REJECTNOTE"]) expect(record).toContain(`PRIVATE-${mark}`);
      expect((await history(claimId)).map((a) => [a.answer, a.corrected])).toEqual([["unsure", false], ["paid", false], ["unpaid", true]]);
    });

    it("with no independent Finance person the correction stays held and says who is missing", async () => {
      const t = await twins();
      await reopen(t.v1.id);
      await answer(finance, t.v1.id, t.materials, "paid", "Bank reference FIC-916");
      const id = await raise(finance, (await inForce(t.who.employeeId, t.materials)).answer_id);
      const others = (await admin(`select id from user_roles where role = 'finance' and revoked_at is null and user_id <> '${finance.userId}'`)).map((r: Row) => `'${r.id}'`).join(",");
      await db.seed(`update user_roles set revoked_at = now() where id in (${others})`);
      try {
        expect((await checks(t.who.employeeId)).corrections[0]).toMatchObject({ status: "waiting", can_review: false, finance_names: null });
        expect([await state(t.materials), await tasksFor(finance, t.who.employeeId)]).toEqual(["settlement_unconfirmed", [1]]); // the other claim is still unanswered
        await expect(review(finance, id, "verified")).rejects.toThrow(/Someone else checks/);
      } finally {
        await db.seed(`update user_roles set revoked_at = null where id in (${others})`);
      }
    });

    it("payroll taken while a settlement is unapproved: the older figures cannot be approved afterwards", async () => {
      const t = await leaving("REF-90");
      const saved = await value<Row>(hr, "final_settlement_save($1, $2, $3)", [t.who.employeeId, (await view(t.who.employeeId)).live.fingerprint, "Reconciled with the records."]);
      await value(finance, "final_settlement_finance_check($1, $2)", [saved.id, "Checked pay and claims."]);
      await runPayroll();
      await expect(value(cto, "final_settlement_approve($1)", [saved.id])).rejects.toThrow(/inputs changed/);
      expect(await lines(t.x.claim_id)).toHaveLength(1);
    });

    it("approval and payroll at the same moment leave one of them owing it, in either order", async () => {
      for (const first of ["approval", "payroll"] as const) {
        const t = await leaving(first === "approval" ? "REF-91" : "REF-92");
        const saved = await value<Row>(hr, "final_settlement_save($1, $2, $3)", [t.who.employeeId, (await view(t.who.employeeId)).live.fingerprint, "Reconciled with the records."]);
        await value(finance, "final_settlement_finance_check($1, $2)", [saved.id, "Checked pay and claims."]);
        const runId = randomUUID();
        period += 1;
        await run(hr, "insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)", [runId, COMPANY_AE, ...month(period), hr.userId]);
        const approve = (q: Query) => q("select final_settlement_approve($1)", [saved.id]);
        const generate = (q: Query) => q("select count(*) from generate_payroll_export_lines($1)", [runId]);
        let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
        let holding!: () => void; const isHolding = new Promise<void>((r) => { holding = r; });
        const a = db.asUserCommit((first === "approval" ? cto : hr).userId, async (q) => { await (first === "approval" ? approve : generate)(q as Query); holding(); await gate; });
        await isHolding;
        const b = db.asUserCommit((first === "approval" ? hr : cto).userId, async (q) => { await (first === "approval" ? generate : approve)(q as Query); }).then(() => null, (e: Error) => e.message);
        await new Promise((r) => setTimeout(r, 400));
        open();
        await a;
        const refused = await b;
        const owing = await one<{ approved: number; lines: number }>(`select (select count(*)::int from final_settlement_statements where employee_id = '${t.who.employeeId}' and status = 'approved') as approved,
          (select count(*)::int from payroll_export_lines where source_reference_id = '${t.x.claim_id}') as lines`);
        expect(owing).toEqual(first === "approval" ? { approved: 1, lines: 0 } : { approved: 0, lines: 1 });
        if (first === "payroll") expect(refused).toMatch(/inputs changed/);
      }
    });
  });

  it("a bank reversal is held until a different Finance person checks it, then repaid by exactly one chosen route", async () => {
    const x = await held();
    const firstProof = `r-${n}`;
    const proof = await prove(x.claim_id, "REF-20", firstProof);
    await value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, proof]);
    const pay = (await one<{ id: string; amount: string }>(`select id, amount from expense_payments where claim_id = '${x.claim_id}'`));
    const prep = await newPerson(COMPANY_AE, "AE", ["finance"]);
    await expect(value(finance, "expense_reverse_payment($1, 'Returned by the bank')", [pay.id])).rejects.toThrow(/Report it as a bank reversal/);
    const report = (who: Person, amount: string | number, path: string) =>
      value<string>(who, "expense_reversal_report($1, $2, $3, 'Bank returned the transfer', $4, null)", [pay.id, amount, today, path]);
    await expect(report(hr, pay.amount, await file(hr, `rev1-${n}`))).rejects.toThrow(/Only Finance/);
    const bank = await file(prep, `rev2-${n}`);
    const rev = await report(prep, "10", bank);
    expect(await report(prep, "10", bank)).toBe(rev); // sent twice, recorded once
    expect(await owed(x.claim_id)).toBe("reversal_held");
    const known = await claim();
    await value(ceo, "expense_founder_clear($1, $2)", [known.claim_id, known.version]);
    const settlement = (await one<{ v: string }>(`select fss_collect('${finEmp.employeeId}')::text as v`)).v;
    expect(settlement).toContain(known.claim_id);
    expect(settlement).not.toContain(x.claim_id);
    await expect(value(finance, "expense_record_payment($1, $2, $3, 'AED', 'REF-AGAIN', null, $4)", [x.claim_id, today, pay.amount, await file(finance, `again-${n}`)])).rejects.toThrow(/held for a payment|already recorded/);
    await expect(value(finance, "expense_reversal_repay($1, 'payroll')", [rev])).rejects.toThrow(/not confirmed/);
    for (const who of [prep, finEmp, hr, ceo]) await expect(value(who, "expense_reversal_review($1, 'confirm', 'Statement line checked')", [rev])).rejects.toThrow(/did not report it/);
    await expect(value(finance, "expense_reversal_review($1, 'confirm', 'Statement line checked')", [rev])).rejects.toThrow(/Only part/);
    expect(await value(finance, "expense_reversal_review($1, 'hold', 'Only part came back so far')", [rev])).toBe("held_for_review");
    expect(await owed(x.claim_id)).toBe("reversal_held");
    // disputed: the payment stands and nothing becomes payable
    expect(await value(finance, "expense_reversal_review($1, 'reject', 'Bank confirmed it arrived')", [rev])).toBe("rejected");
    expect(await owed(x.claim_id)).toBe("paid_directly");
    await expect(value(finance, "expense_reversal_review($1, 'confirm', 'Statement line checked')", [rev])).rejects.toThrow(/already decided/);
    const full = await report(prep, pay.amount, await file(prep, `rev3-${n}`));
    expect(await value(finance, "expense_reversal_review($1, 'confirm', 'Statement shows the full return')", [full])).toBe("confirmed");
    expect(await value(finance, "expense_reversal_review($1, 'confirm', 'Statement shows the full return')", [full])).toBe("confirmed");
    expect(await owed(x.claim_id)).toBe("reversal_held"); // confirmed is still not payable
    await expect(value(finEmp, "expense_reversal_repay($1, 'payroll')", [full])).rejects.toThrow(/other than the claimant/);
    expect(await value(finance, "expense_reversal_repay($1, 'direct')", [full])).toBe("direct");
    expect(await value(finance, "expense_reversal_repay($1, 'direct')", [full])).toBe("direct");
    await expect(value(finance, "expense_reversal_repay($1, 'payroll')", [full])).rejects.toThrow(/already chosen/);
    expect(await owed(x.claim_id)).toBe("direct_not_confirmed");
    const again = await prove(x.claim_id, "REF-21", `r2-${n}`);
    expect(await value(ceo, "expense_direct_confirm($1, $2)", [x.claim_id, again])).toBe("confirmed");
    expect(await one(`select count(*)::int as n, count(*) filter (where reversed_at is null)::int as live, sum(amount) filter (where reversed_at is null)::text as paid from expense_payments where claim_id = '${x.claim_id}'`))
      .toEqual({ n: 2, live: 1, paid: pay.amount });
    expect(await one(`select count(*)::int as n from reimbursement_claims where id = '${x.claim_id}'`)).toEqual({ n: 1 });
    expect(await value(ceo, "expense_proof_path($1)", [proof])).toContain(`/receipts/${firstProof}`);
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
