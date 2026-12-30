import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { openLeaveChangeStep } from "../src/leaveChange";
import { COMPANY_AE, COMPANY_OTHER, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";

// HR Batch 1 round 2, row 94 part A, section E2 (20270126000600_hr_leave_ledger_integrity.sql): cancelling or changing APPROVED leave.
// Owner answers Q14, Q20, Q27; Session A F2; audit LEAVE-01, 09, 10, 11.
// The rule: a waiting request is withdrawn at once. Approved leave that has not started stays booked and charged until the manager
// approves its cancellation or a change of dates; a rejection, a withdrawal or a failed save keeps the original exactly; on approval only
// the net change is applied, once. After the start the manager confirms unused days and HR reconciles them; a half day already restored
// is never returned again. Fictional data only. Calls that must leave a stored result COMMIT; results are read back as the database owner.

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;

let hr: Person;
let hr2: Person;
let ceo: Person;
let manager: Person;
let manager2: Person;
let otherHr: Person;
let plManager: Person;

type Row = Record<string, unknown>;
const asCommit = <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string; hint?: string }) => e);

/** A date `offset` days after the AE local today, as text. */
const dubai = async (offset: number) => (await read<{ d: string }>(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`))[0]!.d;
let dayCursor = 60;
/** A fresh future start date with room for a booking of up to 5 days (AE counts calendar days for Annual). */
async function freshStart() {
  dayCursor += 9;
  return dayCursor;
}

/**
 * A fictional employee. Round 2 (Q01, the advance recheck): an approval is held when the Annual balance on record does not cover the days
 * and HR has not confirmed the balance. That rule is tested in hr_leave_advance_recheck.rls.test.ts and is not what this file is about, so
 * everyone here has 20 fictional Annual days on record (a past accrual row), which covers every booking made below.
 */
async function staff(managerOf: Person = manager, company = COMPANY_AE, country = "AE") {
  const p = await newPerson(company, country);
  await db.seed(`update employees set manager_id = '${managerOf.employeeId}' where id = '${p.employeeId}';
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, note, created_by, created_at)
      values ('${p.employeeId}', 'annual', '2026-01-01', 'accrual', 20, 'Fictional days on record', '${managerOf.userId}', '2026-01-01T00:00:00Z')`);
  await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the 20 days (a recorded balance alone no longer lets an approval take days)
  return p;
}

const pendingStep = async (requestId: string) => (await read<{ id: string }>(`select id from approvals where entity_type = 'leave_request' and entity_id = '${requestId}' and decision = 'pending'`))[0]?.id ?? "";
const decide = (p: Person, approvalId: string, decision: "approved" | "rejected", comments: string | null = null) =>
  asCommit(p, "select decide_leave_approval($1, $2::approval_decision, $3)", [approvalId, decision, comments]);
const cancel = (p: Person, requestId: string) => asCommit(p, "select cancel_leave_request($1)", [requestId]);

/** Approved future Annual Leave of `days` days starting `offset` days after the AE local today, through the real functions. */
async function approvedLeave(p: Person, offset: number, days = 1, approver: Person = manager) {
  const start = await dubai(offset);
  const end = await dubai(offset + days - 1);
  const id = (await asCommit<{ id: string }>(p, "select submit_leave_request('annual', $1::date, $2::date, false, false, $3, 'Fictional reason') as id", [start, end, days]))[0]!.id;
  await decide(approver, await pendingStep(id), "approved");
  return { id, start, end };
}

/** Approved leave that started `startedDaysAgo` days ago (0 = today in the country's zone), with its one linked deduction, written by the database owner as the functions write it. */
async function startedLeave(p: Person, days: number, startedDaysAgo = 1, zone = "Asia/Dubai") {
  const id = randomUUID();
  const ded = randomUUID();
  await db.seed(`
    insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at)
      values ('${id}', '${p.employeeId}', 'annual', (now() at time zone '${zone}')::date - ${startedDaysAgo}, (now() at time zone '${zone}')::date - ${startedDaysAgo} + ${days - 1}, ${days}, 'approved', now());
    insert into leave_ledger (id, employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
      values ('${ded}', '${p.employeeId}', 'annual', (now() at time zone '${zone}')::date - ${startedDaysAgo}, 'deduction', -${days}, 'leave_request', '${id}', '${manager.userId}');`);
  return { id, ded };
}

/** A half day HR already restored for work on a leave day (the row hr_decide_leave_day_review posts), written as a fixture by the database owner. */
async function halfDayAlreadyRestored(p: Person, ded: string) {
  await db.seed(`
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by)
      values ('${p.employeeId}', 'annual', current_date, 'reversal', 0.5, 'leave_day_review', '${randomUUID()}', '${ded}', 'Fictional: HR restored half a day worked at an exhibition', '${hr.userId}');`);
}

type Change = { id: string; kind: string; status: string; approval_id: string | null; days_returned: number | null; remaining_charge: number | null; charged_before: number; manager_note: string | null; manager_decided_by: string | null };
const changes = (requestId: string) =>
  read<Change>(`select id, kind, status, approval_id, days_returned::float8 as days_returned, remaining_charge::float8 as remaining_charge, charged_before::float8 as charged_before, manager_note, manager_decided_by
                from leave_change_requests where leave_request_id = '${requestId}' order by requested_at`);
const ask = (p: Person, requestId: string, kind: "cancel" | "amend" | "return_unused", o: { reason?: string | null; start?: string; end?: string; halfStart?: boolean; halfEnd?: boolean; unused?: number } = {}) =>
  asCommit<{ r: { replayed: boolean; change: Row } }>(p, "select request_leave_change($1, $2, $3, $4::date, $5::date, $6, $7, $8) as r",
    [requestId, kind, o.reason === undefined ? "Fictional: plans changed" : o.reason, o.start ?? null, o.end ?? null, o.halfStart ?? null, o.halfEnd ?? null, o.unused ?? null]).then((rows) => rows[0]!.r);
const changeStep = async (requestId: string) => (await openLeaveChangeStep(db, requestId))?.approvalId ?? "";
const requestRow = async (requestId: string) => (await read<{ s: string }>(`select md5(r::text) as s from leave_requests r where id = '${requestId}'`))[0]!.s;
const status = async (requestId: string) => (await read<{ status: string }>(`select status from leave_requests where id = '${requestId}'`))[0]!.status;
type Led = { entry_type: string; amount: number; created_by: string; reversal_of_id: string | null; reference_type: string | null };
/** Every ledger row that belongs to one leave request: its deduction and everything that reverses it. */
const ledgerOf = (requestId: string) =>
  read<Led>(`
    select l.entry_type::text, l.amount_days::float8 as amount, l.created_by, l.reversal_of_id, l.reference_type
    from leave_ledger l
    where (l.reference_type = 'leave_request' and l.reference_id = '${requestId}')
       or l.reversal_of_id in (select d.id from leave_ledger d where d.reference_type = 'leave_request' and d.reference_id = '${requestId}' and d.entry_type = 'deduction')
    order by l.created_at, l.entry_type`);
const net = async (requestId: string) => (await ledgerOf(requestId)).reduce((s, r) => s + r.amount, 0);
const state = (p: Person, requestId: string) => asCommit<{ s: Row }>(p, "select leave_request_change_state($1) as s", [requestId]).then((r) => r[0]!.s);

/** Everything a refused, repeated or losing action must leave untouched, as one comparable value. */
async function snapshot() {
  const rows = await read<{ s: string }>(`
    select md5(
      coalesce((select string_agg(md5(r::text), ',' order by r.id) from leave_requests r), '') || '|' ||
      coalesce((select string_agg(md5(a::text), ',' order by a.id) from approvals a), '') || '|' ||
      coalesce((select string_agg(md5(l::text), ',' order by l.id) from leave_ledger l), '') || '|' ||
      coalesce((select string_agg(md5(c::text), ',' order by c.id) from comp_day_ledger c), '') || '|' ||
      coalesce((select string_agg(md5(x::text), ',' order by x.id) from leave_change_requests x), '') || '|' ||
      coalesce((select string_agg(md5(b::text), ',' order by b.id) from leave_balance_change_reviews b), '') || '|' ||
      (select count(*) from audit_log)::text
    ) as s`);
  return rows[0]!.s;
}

beforeAll(async () => {
  await db.setup();
  await fx.setupDatabase();
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  hr2 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  manager2 = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  otherHr = await newPerson(COMPANY_OTHER, "AE", ["hr_admin"]);
  plManager = await newPerson(COMPANY_PL, "PL", ["line_manager"]);
  await newPerson(COMPANY_PL, "PL", ["ceo"]);
  await db.seed(`update employees set manager_id = '${ceo.employeeId}' where id in ('${manager.employeeId}', '${manager2.employeeId}', '${hr.employeeId}', '${hr2.employeeId}')`);
  await db.seed(`
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 201, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now()),
             ('${randomUUID()}', 'PL', 'leave_rules', 201, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 201;
  `);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 120_000);
afterAll(async () => {
  await db.teardown();
});

describe("Q14 / F2 / LEAVE-01: the requester does not cancel approved future leave alone", () => {
  it("asking keeps the booking and its charge; the manager's approval cancels it and returns the days once, linked, in the manager's name", async () => {
    const p = await staff();
    const { id } = await approvedLeave(p, await freshStart(), 2);
    const bookedRow = await requestRow(id);
    expect(await net(id)).toBe(-2);

    // the employee asks: nothing is cancelled and nothing comes back
    await cancel(p, id);
    expect(await status(id)).toBe("approved");
    expect(await requestRow(id)).toBe(bookedRow);
    expect((await ledgerOf(id)).map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -2]]);
    let ch = await changes(id);
    expect(ch).toHaveLength(1);
    expect(ch[0]).toMatchObject({ kind: "cancel", status: "waiting_manager", charged_before: 2, days_returned: null });
    const step = await openLeaveChangeStep(db, id);
    expect(step?.approverId).toBe(manager.userId);

    // the same ask again changes nothing at all
    const afterAsk = await snapshot();
    await cancel(p, id);
    expect((await ask(p, id, "cancel", { reason: null })).replayed).toBe(true);
    expect(await snapshot()).toBe(afterAsk);

    // what the employee sees while it waits: the days booked, nothing returned yet, the whole charge still there
    expect(await state(p, id)).toMatchObject({ status: "approved", original_days: 2, returned_days: 0, remaining_charge: 2, can_ask_cancel: false,
      open_change: { kind: "cancel", status: "waiting_manager", days_to_return: 2, charge_after: 0, needs_manager: false } });

    await decide(manager, step!.approvalId, "approved", "Fictional: fine, the project slipped");
    expect(await status(id)).toBe("cancelled");
    const rows = await ledgerOf(id);
    expect(rows.map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -2], ["reversal", 2]]);
    expect(rows[1]!.created_by).toBe(manager.userId);
    expect(rows[1]!.reversal_of_id).not.toBeNull();
    ch = await changes(id);
    expect(ch[0]).toMatchObject({ status: "applied", days_returned: 2, remaining_charge: 0, manager_decided_by: manager.userId });
    // the decision history: one step, approved once by the assigned manager
    expect(await read(`select decision::text, approver_id, decided_at is not null as stamped, comments from approvals where entity_type = 'leave_change' and entity_id = '${ch[0]!.id}'`))
      .toEqual([{ decision: "approved", approver_id: manager.userId, stamped: true, comments: "Fictional: fine, the project slipped" }]);
    expect(await state(p, id)).toMatchObject({ status: "cancelled", original_days: 2, returned_days: 2, remaining_charge: 0, open_change: null });
  });

  it("a repeated decision, and two decisions at the same instant, return the days once", async () => {
    const p = await staff();
    const a = await approvedLeave(p, await freshStart());
    await cancel(p, a.id);
    const step = await changeStep(a.id);
    await decide(manager, step, "approved");
    const before = await snapshot();
    for (const d of ["approved", "rejected"] as const) {
      const again = await failure(decide(manager, step, d));
      expect(again?.message).toMatch(/already been decided/);
    }
    expect(await snapshot()).toBe(before);
    expect((await ledgerOf(a.id)).map((r) => r.amount)).toEqual([-1, 1]);

    const b = await approvedLeave(p, await freshStart());
    await cancel(p, b.id);
    const stepB = await changeStep(b.id);
    const pair = await Promise.allSettled([decide(manager, stepB, "approved"), decide(manager, stepB, "approved")]);
    expect(pair.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of pair) if (r.status === "rejected") expect((r.reason as { code?: string }).code).not.toBe("40P01");
    expect((await ledgerOf(b.id)).map((r) => r.amount).sort()).toEqual([-1, 1]);
    expect(await status(b.id)).toBe("cancelled");
  });

  it("a rejected cancellation keeps the original exactly; the employee may ask again", async () => {
    const p = await staff();
    const { id } = await approvedLeave(p, await freshStart(), 3);
    const bookedRow = await requestRow(id);
    const bookedLedger = JSON.stringify(await ledgerOf(id));
    await cancel(p, id);
    await decide(manager, await changeStep(id), "rejected", "Fictional: the handover depends on these dates");
    expect(await requestRow(id)).toBe(bookedRow);
    expect(JSON.stringify(await ledgerOf(id))).toBe(bookedLedger);
    expect((await changes(id))[0]).toMatchObject({ status: "rejected", manager_note: "Fictional: the handover depends on these dates", days_returned: null });
    expect(await state(p, id)).toMatchObject({ status: "approved", remaining_charge: 3, can_ask_cancel: true, history: [{ status: "rejected", manager_note: "Fictional: the handover depends on these dates" }] });
    await cancel(p, id);
    expect((await changes(id)).map((c) => c.status)).toEqual(["rejected", "waiting_manager"]);
  });

  it("nobody but the assigned manager decides it, and approved leave cannot be cancelled around the step", async () => {
    const p = await staff();
    const { id } = await approvedLeave(p, await freshStart());
    await cancel(p, id);
    const step = await changeStep(id);
    const before = await snapshot();
    for (const who of [p, hr, otherHr, manager2, ceo]) {
      const err = await failure(decide(who, step, "approved"));
      expect(err?.message).toMatch(/Only the assigned approver/);
    }
    // direct writes: no privilege on either table
    for (const who of [p, hr, manager]) {
      // refused outright, or no row is theirs to update: either way nothing is written (the snapshot below proves it)
      expect(await asCommit(who, "update leave_requests set status = 'cancelled' where id = $1 returning id", [id]).catch(() => [])).toHaveLength(0);
      expect(await asCommit(who, "update leave_change_requests set status = 'applied', days_returned = 1, remaining_charge = 0, closed_at = now() where leave_request_id = $1 returning id", [id]).catch(() => [])).toHaveLength(0);
      expect(await failure(asCommit(who, "insert into approvals (entity_type, entity_id, step_order, approver_id) values ('leave_change', $1, 9, $2)", [(await changes(id))[0]!.id, who.userId]))).not.toBeNull();
    }
    // the guard itself, reached the way a definer function would reach it (a signed-in identity with the table owner's rights): still refused
    const asOwnerSession = (who: Person, sql: string) => db.seed(`begin; select set_config('request.jwt.claims', '{"sub":"${who.userId}","role":"authenticated"}', true); ${sql}; commit;`).then(() => null, async (e: Error) => { await db.seed("rollback"); return e; });
    for (const who of [p, hr, manager]) {
      expect((await asOwnerSession(who, `update leave_requests set status = 'cancelled', decided_at = now() where id = '${id}'`))?.message).toMatch(/cancelled only after the manager approves/);
      expect((await asOwnerSession(who, `update leave_requests set end_date = end_date + 1, total_days = 2 where id = '${id}'`))?.message).toMatch(/dates and days of a leave request cannot be changed/);
    }
    // another person's request, and another company's HR, cannot ask or withdraw
    expect((await failure(ask(manager2, id, "cancel")))?.message).toMatch(/not yours to cancel/);
    expect((await failure(asCommit(otherHr, "select withdraw_leave_change($1)", [(await changes(id))[0]!.id])))?.message).toMatch(/not yours to withdraw/);
    expect((await failure(state(otherHr, id)))?.message).toMatch(/could not be found/);
    expect(await snapshot()).toBe(before);
    expect(await status(id)).toBe("approved");
  });
});

describe("LEAVE-10: races keep the original or apply the change once, never both and never a deadlock", () => {
  it("an approval racing a withdrawal of a waiting request: either withdrawn with nothing charged, or approved and charged once with nothing returned", async () => {
    const p = await staff();
    const seen = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      const start = await dubai(await freshStart());
      const id = (await asCommit<{ id: string }>(p, "select submit_leave_request('annual', $1::date, $1::date, false, false, 1, 'Fictional reason') as id", [start]))[0]!.id;
      const step = await pendingStep(id);
      const settled = await Promise.allSettled(i % 2 === 0 ? [cancel(p, id), decide(manager, step, "approved")] : [decide(manager, step, "approved"), cancel(p, id)]);
      for (const r of settled) if (r.status === "rejected") expect((r.reason as { code?: string }).code).not.toBe("40P01");
      const st = await status(id);
      seen.add(st);
      const rows = await ledgerOf(id);
      if (st === "cancelled") {
        // the withdrawal won: nothing was ever charged
        expect(rows).toEqual([]);
        expect(await changes(id)).toEqual([]);
      } else {
        // the approval won: the leave is booked and charged once; the withdrawal returned NOTHING (at most it left an ask for the manager)
        expect(st).toBe("approved");
        expect(rows.map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -1]]);
        const ch = await changes(id);
        expect(ch.length).toBeLessThanOrEqual(1);
        if (ch[0]) expect(ch[0]).toMatchObject({ kind: "cancel", status: "waiting_manager", days_returned: null });
      }
      expect(await pendingStep(id)).toBe("");
    }
    expect([...seen].every((s) => s === "cancelled" || s === "approved")).toBe(true);
  });

  it("the manager's approval racing the employee's withdrawal of the ask: cancelled and returned once, or still booked with nothing returned", async () => {
    const p = await staff();
    for (let i = 0; i < 8; i += 1) {
      const { id } = await approvedLeave(p, await freshStart());
      await cancel(p, id);
      const step = await openLeaveChangeStep(db, id);
      const withdraw = () => asCommit(p, "select withdraw_leave_change($1)", [step!.changeId]);
      const settled = await Promise.allSettled(i % 2 === 0 ? [withdraw(), decide(manager, step!.approvalId, "approved")] : [decide(manager, step!.approvalId, "approved"), withdraw()]);
      for (const r of settled) if (r.status === "rejected") expect((r.reason as { code?: string }).code).not.toBe("40P01");
      expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const ch = (await changes(id))[0]!;
      const rows = await ledgerOf(id);
      if (ch.status === "applied") {
        expect(await status(id)).toBe("cancelled");
        expect(rows.map((r) => r.amount)).toEqual([-1, 1]);
      } else {
        expect(ch.status).toBe("withdrawn");
        expect(await status(id)).toBe("approved");
        expect(rows.map((r) => r.amount)).toEqual([-1]);
      }
      expect(await changeStep(id)).toBe("");
    }
  });

  it("a withdrawn ask can no longer be decided, and a decided one can no longer be withdrawn", async () => {
    const p = await staff();
    const a = await approvedLeave(p, await freshStart());
    await cancel(p, a.id);
    const stepA = await openLeaveChangeStep(db, a.id);
    await asCommit(p, "select withdraw_leave_change($1)", [stepA!.changeId]);
    const before = await snapshot();
    expect((await failure(decide(manager, stepA!.approvalId, "approved")))?.message).toMatch(/already been decided/);
    // a repeat of the withdrawal is answered, with nothing written
    expect((await asCommit<{ r: { replayed: boolean } }>(p, "select withdraw_leave_change($1) as r", [stepA!.changeId]))[0]!.r.replayed).toBe(true);
    expect(await snapshot()).toBe(before);
    expect(await status(a.id)).toBe("approved");
    expect(await net(a.id)).toBe(-1);

    const b = await approvedLeave(p, await freshStart());
    await cancel(p, b.id);
    const stepB = await openLeaveChangeStep(db, b.id);
    await decide(manager, stepB!.approvalId, "rejected", "Fictional reason");
    const before2 = await snapshot();
    expect((await failure(asCommit(p, "select withdraw_leave_change($1)", [stepB!.changeId])))?.message).toMatch(/already rejected/);
    expect(await snapshot()).toBe(before2);
  });
});

describe("Q14: a change of dates keeps the original until approved, then posts only the net difference, once", () => {
  it("a rejected amendment leaves the booking, its days and its charge exactly as they were", async () => {
    const p = await staff();
    const off = await freshStart();
    const { id } = await approvedLeave(p, off, 3);
    const bookedRow = await requestRow(id);
    const bookedLedger = JSON.stringify(await ledgerOf(id));
    const res = await ask(p, id, "amend", { start: await dubai(off), end: await dubai(off + 1), reason: "Fictional: one day less is enough" });
    expect(res.change).toMatchObject({ kind: "amend", status: "waiting_manager", original_days: 3, new_days: 2, days_to_return: 1, charge_after: 2 });
    // while it waits the original is the booking
    expect(await requestRow(id)).toBe(bookedRow);
    expect(JSON.stringify(await ledgerOf(id))).toBe(bookedLedger);

    await decide(manager, await changeStep(id), "rejected", "Fictional: please keep the three days");
    expect(await requestRow(id)).toBe(bookedRow);
    expect(JSON.stringify(await ledgerOf(id))).toBe(bookedLedger);
    expect((await changes(id))[0]).toMatchObject({ kind: "amend", status: "rejected", days_returned: null, remaining_charge: null });
    expect(await state(p, id)).toMatchObject({ total_days: 3, original_days: 3, returned_days: 0, remaining_charge: 3 });
  });

  it("an approved amendment moves the dates and returns the difference once; a later cancellation returns only what is left", async () => {
    const p = await staff();
    const off = await freshStart();
    const { id } = await approvedLeave(p, off, 3);
    await ask(p, id, "amend", { start: await dubai(off + 1), end: await dubai(off + 2), reason: "Fictional: starting a day later" });
    const step = await changeStep(id);
    await decide(manager, step, "approved");
    expect(await read(`select start_date::text, end_date::text, total_days::float8 as total_days, status::text from leave_requests where id = '${id}'`))
      .toEqual([{ start_date: await dubai(off + 1), end_date: await dubai(off + 2), total_days: 2, status: "approved" }]);
    let rows = await ledgerOf(id);
    expect(rows.map((r) => [r.entry_type, r.amount, r.reference_type])).toEqual([["deduction", -3, "leave_request"], ["reversal", 1, "leave_change"]]);
    expect(rows[1]!.created_by).toBe(manager.userId);
    expect((await changes(id))[0]).toMatchObject({ status: "applied", days_returned: 1, remaining_charge: 2 });

    // a repeat of the decision changes nothing
    const before = await snapshot();
    expect((await failure(decide(manager, step, "approved")))?.message).toMatch(/already been decided/);
    expect(await snapshot()).toBe(before);
    // the employee sees the days first booked, the day returned and the remaining charge
    expect(await state(p, id)).toMatchObject({ total_days: 2, original_days: 3, charged_days: 3, returned_days: 1, remaining_charge: 2,
      returns: [{ days: 1, source: "leave_change" }] });

    // cancelling the amended booking returns the 2 days that are left, never the day already returned
    await cancel(p, id);
    await decide(manager, await changeStep(id), "approved");
    rows = await ledgerOf(id);
    expect(rows.map((r) => r.amount)).toEqual([-3, 1, 2]);
    expect(await net(id)).toBe(0);
    expect((await changes(id))[1]).toMatchObject({ kind: "cancel", status: "applied", charged_before: 2, days_returned: 2, remaining_charge: 0 });
  });

  it("moving the same number of days posts nothing to the ledger", async () => {
    const p = await staff();
    const off = await freshStart();
    const { id } = await approvedLeave(p, off, 2);
    await ask(p, id, "amend", { start: await dubai(off + 2), end: await dubai(off + 3), reason: "Fictional: two days later" });
    await decide(manager, await changeStep(id), "approved");
    expect((await ledgerOf(id)).map((r) => r.amount)).toEqual([-2]);
    expect((await changes(id))[0]).toMatchObject({ status: "applied", days_returned: 0, remaining_charge: 2 });
    expect((await read<{ s: string }>(`select start_date::text as s from leave_requests where id = '${id}'`))[0]!.s).toBe(await dubai(off + 2));
  });

  it("asks that cannot be applied are refused with nothing written: more days, an overlap, the same dates, a past start, no reason", async () => {
    const p = await staff();
    const off = await freshStart();
    const { id } = await approvedLeave(p, off, 2);
    const other = await approvedLeave(p, await freshStart(), 1);
    const before = await snapshot();
    const more = await failure(ask(p, id, "amend", { start: await dubai(off), end: await dubai(off + 3) }));
    expect(more?.message).toMatch(/need 4 day\(s\) and this booking is charged 2 day\(s\)/);
    expect(more?.hint).toBe("needs_more_days");
    expect((await failure(ask(p, id, "amend", { start: other.start, end: other.start })))?.message).toMatch(/overlap another leave request/);
    expect((await failure(ask(p, id, "amend", { start: await dubai(off), end: await dubai(off + 1) })))?.message).toMatch(/already booked/);
    expect((await failure(ask(p, id, "amend", { start: await dubai(0), end: await dubai(1) })))?.message).toMatch(/must start after today/);
    expect((await failure(ask(p, id, "amend", { start: await dubai(off + 1), end: await dubai(off + 1), reason: null })))?.message).toMatch(/Give a reason/);
    expect((await failure(ask(p, id, "return_unused", { unused: 1 })))?.message).toMatch(/has not started yet/);
    expect(await snapshot()).toBe(before);
  });

  it("a booking whose charge changed after the ask is not amended or cancelled on the old figures", async () => {
    const p = await staff();
    const off = await freshStart();
    const { id } = await approvedLeave(p, off, 3);
    await ask(p, id, "amend", { start: await dubai(off), end: await dubai(off + 1) });
    const ded = (await read<{ id: string }>(`select id from leave_ledger where reference_type = 'leave_request' and reference_id = '${id}'`))[0]!.id;
    await halfDayAlreadyRestored(p, ded);
    const before = await snapshot();
    const err = await failure(decide(manager, await changeStep(id), "approved"));
    expect(err?.hint).toBe("booking_changed");
    expect(await snapshot()).toBe(before);
    await decide(manager, await changeStep(id), "rejected", "Fictional: please ask again");
    expect(await net(id)).toBe(-2.5);
  });
});

describe("LEAVE-11: 'before it starts' is the employee's own calendar day", () => {
  it("local midnight in the country's time zone, to the second (Dubai, Warsaw in winter and in summer)", async () => {
    const at = async (country: string, instant: string) => (await read<{ d: string }>(`select leave_local_today('${country}', '${instant}'::timestamptz)::text as d`))[0]!.d;
    // Dubai is UTC+4: the local day turns at 20:00 UTC
    expect(await at("AE", "2027-03-09T19:59:59Z")).toBe("2027-03-09");
    expect(await at("AE", "2027-03-09T20:00:00Z")).toBe("2027-03-10");
    // Warsaw in winter is UTC+1, in summer UTC+2
    expect(await at("PL", "2027-03-09T22:59:59Z")).toBe("2027-03-09");
    expect(await at("PL", "2027-03-09T23:00:00Z")).toBe("2027-03-10");
    expect(await at("PL", "2027-07-09T21:59:59Z")).toBe("2027-07-09");
    expect(await at("PL", "2027-07-09T22:00:00Z")).toBe("2027-07-10");
    // so at 21:00 UTC a Dubai booking for the next UTC day has already started, and a Warsaw one has not
    const started = async (country: string, start: string, instant: string) => (await read<{ s: boolean }>(`select date '${start}' <= leave_local_today('${country}', '${instant}'::timestamptz) as s`))[0]!.s;
    expect(await started("AE", "2027-03-10", "2027-03-09T21:00:00Z")).toBe(true);
    expect(await started("PL", "2027-03-10", "2027-03-09T21:00:00Z")).toBe(false);
    // the functions read the same clock: no other date arithmetic decides "started" in them
    const src = await read<{ name: string; ok: boolean }>(`
      select p.proname as name, p.prosrc like '%leave_local_today(e.country_code)%' as ok from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname in ('request_leave_change', 'leave_change_apply_decision', 'leave_request_change_state') order by 1`);
    expect(src).toEqual([{ name: "leave_change_apply_decision", ok: true }, { name: "leave_request_change_state", ok: true }, { name: "request_leave_change", ok: true }]);
  });

  for (const c of [{ name: "Dubai", zone: "Asia/Dubai", company: COMPANY_AE, country: "AE" }, { name: "Warsaw", zone: "Europe/Warsaw", company: COMPANY_PL, country: "PL" }]) {
    it(`${c.name}: leave that starts today in the employee's zone can no longer be cancelled; leave that starts tomorrow still needs the manager`, async () => {
      const mgr = c.country === "AE" ? manager : plManager;
      const p = await staff(mgr, c.company, c.country);
      // starts today, local date: started
      const today = await startedLeave(p, 2, 0, c.zone);
      const before = await snapshot();
      const err = await failure(cancel(p, today.id));
      expect(err?.message).toMatch(/can only be cancelled before it starts/);
      expect(err?.hint).toBe("leave_started");
      expect((await failure(ask(p, today.id, "amend", { start: "2027-05-10", end: "2027-05-11" })))?.hint).toBe("leave_started");
      expect(await snapshot()).toBe(before);
      expect(await state(p, today.id)).toMatchObject({ started: true, can_ask_cancel: false, can_ask_change: false, can_ask_return: true });

      // starts tomorrow, local date: not started; the ask is taken and waits for the manager
      const p2 = await staff(mgr, c.company, c.country);
      const tomorrow = await startedLeave(p2, 1, -1, c.zone);
      expect(await state(p2, tomorrow.id)).toMatchObject({ started: false, can_ask_cancel: true, can_ask_return: false });
      await cancel(p2, tomorrow.id);
      expect(await status(tomorrow.id)).toBe("approved");
      expect((await changes(tomorrow.id))[0]).toMatchObject({ kind: "cancel", status: "waiting_manager" });

      // midnight passes before the manager decides (the booking now starts today, written by the database owner): the approval is refused,
      // nothing is returned, and the manager can still reject
      await db.seed(`
        update leave_requests set start_date = start_date - 1, end_date = end_date - 1 where id = '${tomorrow.id}';
        update leave_change_requests set original_start_date = original_start_date - 1, original_end_date = original_end_date - 1 where leave_request_id = '${tomorrow.id}';`);
      const step = await changeStep(tomorrow.id);
      const before2 = await snapshot();
      const late = await failure(decide(mgr, step, "approved"));
      expect(late?.hint).toBe("leave_started");
      expect(await snapshot()).toBe(before2);
      expect(await net(tomorrow.id)).toBe(-1);
      await decide(mgr, step, "rejected", "Fictional: it has started");
      expect(await status(tomorrow.id)).toBe("approved");
      expect(await net(tomorrow.id)).toBe(-1);
    });
  }
});

describe("Q14 / Q20 / LEAVE-09: after the start, the manager confirms unused days and HR reconciles them", () => {
  const prepare = (who: Person, p: Person, days: number, requestId: string) =>
    asCommit<{ r: { review: { id: string } } }>(who, "select hr_prepare_leave_adjustment($1, null, $2, 'Fictional: came back early', 'Fictional case 7', $3, $4) as r", [p.employeeId, days, requestId, randomUUID()]).then((r) => r[0]!.r);
  const decideReview = (who: Person, reviewId: string) => asCommit(who, "select hr_decide_leave_balance_change($1, 'approve', null)", [reviewId]);

  it("nothing comes back until the manager has confirmed and a second HR reviewer has approved; then once, never more than confirmed", async () => {
    const p = await staff();
    const { id, ded } = await startedLeave(p, 4);
    // HR cannot return days on its own: the manager's confirmation is missing
    const before = await snapshot();
    const early = await failure(prepare(hr, p, 1, id));
    expect(early?.hint).toBe("manager_confirmation_missing");
    expect(await snapshot()).toBe(before);

    await ask(p, id, "return_unused", { unused: 1.5, reason: "Fictional: back at work from Wednesday noon" });
    expect(await net(id)).toBe(-4);
    const step = await changeStep(id);
    // the manager's confirmation is evidence: it needs a written note
    const afterAsk = await snapshot();
    expect((await failure(decide(manager, step, "approved")))?.hint).toBe("manager_note_missing");
    expect(await snapshot()).toBe(afterAsk);
    await decide(manager, step, "approved", "Fictional: confirmed, on site from Wednesday noon");
    expect((await changes(id))[0]).toMatchObject({ kind: "return_unused", status: "waiting_hr", manager_decided_by: manager.userId, days_returned: null });
    // still nothing returned: HR has not reconciled it
    expect(await net(id)).toBe(-4);
    expect(await state(p, id)).toMatchObject({ returned_days: 0, remaining_charge: 4, open_change: { status: "waiting_hr", unused_days: 1.5 } });

    // HR cannot return more than the manager confirmed
    expect((await failure(prepare(hr, p, 2, id)))?.hint).toBe("manager_confirmation_smaller");
    const review = await prepare(hr, p, 1.5, id);
    // Database update 114 (Round A decision 3): days coming back to the person need no second HR Admin. The manager's confirmation above is still required.
    // Old rule: the preparer was refused and a second HR Admin approved. New rule: the preparer posts once; a repeat by anyone adds nothing.
    expect(await net(id)).toBe(-4);
    await decideReview(hr, review.review.id);
    await decideReview(hr, review.review.id); // repeat: nothing more
    const rows = await ledgerOf(id);
    expect(rows.map((r) => [r.entry_type, r.amount, r.reference_type])).toEqual([["deduction", -4, "leave_request"], ["reversal", 1.5, "balance_change_review"]]);
    expect(rows[1]).toMatchObject({ reversal_of_id: ded, created_by: hr.userId });
    expect((await changes(id))[0]).toMatchObject({ status: "applied", days_returned: 1.5, remaining_charge: 2.5 });
    expect(await state(p, id)).toMatchObject({ original_days: 4, returned_days: 1.5, remaining_charge: 2.5, open_change: null });
    // with the ask closed, HR cannot return more without a new confirmation
    expect((await failure(prepare(hr, p, 1, id)))?.hint).toBe("manager_confirmation_missing");
  });

  it("a half day already restored is never returned again: the ask, the manager's confirmation and HR's return are all capped by what is still charged", async () => {
    const p = await staff();
    const { id, ded } = await startedLeave(p, 3);
    await halfDayAlreadyRestored(p, ded);
    expect(await state(p, id)).toMatchObject({ original_days: 3, charged_days: 3, returned_days: 0.5, remaining_charge: 2.5, returns: [{ days: 0.5, source: "leave_day_review" }] });

    const before = await snapshot();
    const tooMany = await failure(ask(p, id, "return_unused", { unused: 3 }));
    expect(tooMany?.hint).toBe("already_returned");
    expect(tooMany?.message).toMatch(/Only 2\.5 day\(s\) of this leave are still charged \(0\.5 of the 3 booked were already returned\)/);
    expect(await snapshot()).toBe(before);

    await ask(p, id, "return_unused", { unused: 2.5 });
    await decide(manager, await changeStep(id), "approved", "Fictional: confirmed, the rest of the leave was not taken");
    expect((await failure(prepare(hr, p, 3, id)))?.message).toMatch(/Only 2\.5 day\(s\) of this leave are still charged/);
    const review = await prepare(hr, p, 2.5, id);
    await decideReview(hr2, review.review.id);
    const rows = await ledgerOf(id);
    expect(rows.map((r) => r.amount)).toEqual([-3, 0.5, 2.5]);
    expect(await net(id)).toBe(0);
    expect((await changes(id))[0]).toMatchObject({ status: "applied", days_returned: 2.5, remaining_charge: 0 });
    expect(await state(p, id)).toMatchObject({ returned_days: 3, remaining_charge: 0, can_ask_return: false });
    // nothing is left to ask for
    expect((await failure(ask(p, id, "return_unused", { unused: 0.5 })))?.hint).toBe("already_returned");
  });

  it("future leave with a half day already restored: the approved cancellation returns the remaining 2.5, not 3", async () => {
    const p = await staff();
    const { id } = await approvedLeave(p, await freshStart(), 3);
    const ded = (await read<{ id: string }>(`select id from leave_ledger where reference_type = 'leave_request' and reference_id = '${id}'`))[0]!.id;
    await halfDayAlreadyRestored(p, ded);
    await cancel(p, id);
    expect((await changes(id))[0]).toMatchObject({ charged_before: 2.5 });
    await decide(manager, await changeStep(id), "approved");
    expect((await ledgerOf(id)).map((r) => r.amount)).toEqual([-3, 0.5, 2.5]);
    expect((await changes(id))[0]).toMatchObject({ status: "applied", days_returned: 2.5, remaining_charge: 0 });
  });

  it("the manager may refuse; a withdrawn ask is closed; neither returns anything", async () => {
    const p = await staff();
    const a = await startedLeave(p, 2);
    await ask(p, a.id, "return_unused", { unused: 1 });
    await decide(manager, await changeStep(a.id), "rejected", "Fictional: the leave was taken in full");
    expect((await changes(a.id))[0]).toMatchObject({ status: "rejected" });
    expect(await net(a.id)).toBe(-2);
    expect((await failure(prepare(hr, p, 1, a.id)))?.hint).toBe("manager_confirmation_missing");

    await ask(p, a.id, "return_unused", { unused: 1 });
    await decide(manager, await changeStep(a.id), "approved", "Fictional: confirmed after checking the site log");
    const waiting = (await changes(a.id))[1]!;
    await asCommit(p, "select withdraw_leave_change($1)", [waiting.id]);
    expect((await changes(a.id))[1]).toMatchObject({ status: "withdrawn" });
    expect((await failure(prepare(hr, p, 1, a.id)))?.hint).toBe("manager_confirmation_missing");
    expect(await net(a.id)).toBe(-2);
  });

  it("forward recovery: with the one switch off, HR and a second reviewer return unused days as before this round", async () => {
    const p = await staff();
    const { id } = await startedLeave(p, 2);
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_return_manager_evidence', false, 'Fictional: switched off by the owner') on conflict (key) do update set enabled = false`);
    try {
      const review = await prepare(hr, p, 1, id);
      await decideReview(hr2, review.review.id);
      expect(await net(id)).toBe(-1);
    } finally {
      await db.seed(`delete from hr_integrity_switches where key = 'leave_return_manager_evidence'`);
    }
    expect((await failure(prepare(hr, p, 1, id)))?.hint).toBe("manager_confirmation_missing");
  });
});

describe("Q13 / LEAVE-18 for a change: nobody to decide, or a changed manager, keeps one visible case and one decision", () => {
  const forHr = (who: Person) => asCommit<{ r: { to_decide: Row[]; for_hr: { change: { id: string }; needs: string }[] } }>(who, "select leave_changes_to_act_on() as r").then((r) => r[0]!.r);

  it("no active manager: the ask is kept and shown to HR; once a manager is assigned it is sent on and decided once", async () => {
    const gone = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const p = await staff(gone);
    const { id } = await approvedLeave(p, await freshStart(), 1, gone);
    await db.seed(`update employees set employment_status = 'terminated' where id = '${gone.employeeId}'`);
    await cancel(p, id);
    const ch = (await changes(id))[0]!;
    expect(ch).toMatchObject({ kind: "cancel", status: "waiting_manager", approval_id: null });
    expect(await status(id)).toBe("approved");
    expect(await state(p, id)).toMatchObject({ open_change: { needs_manager: true, approver_name: null } });
    expect((await forHr(hr)).for_hr.filter((x) => x.change.id === ch.id).map((x) => x.needs)).toEqual(["no_manager"]);
    // another company's HR sees nothing of it
    expect((await forHr(otherHr)).for_hr.filter((x) => x.change.id === ch.id)).toEqual([]);

    const before = await snapshot();
    expect((await failure(asCommit(hr, "select leave_change_send_to_manager($1)", [ch.id])))?.hint).toBe("no_manager");
    expect((await failure(asCommit(otherHr, "select leave_change_send_to_manager($1)", [ch.id])))?.message).toMatch(/may not send it on/);
    expect(await snapshot()).toBe(before);

    await db.seed(`update employees set manager_id = '${manager2.employeeId}' where id = '${p.employeeId}'`);
    await asCommit(hr, "select leave_change_send_to_manager($1)", [ch.id]);
    const step = await openLeaveChangeStep(db, id);
    expect(step?.approverId).toBe(manager2.userId);
    expect((await forHr(manager2)).to_decide).toHaveLength(1);
    await decide(manager2, step!.approvalId, "approved");
    expect(await status(id)).toBe("cancelled");
    expect((await ledgerOf(id)).map((r) => r.amount)).toEqual([-1, 1]);
  });

  it("the manager changes while it waits: the previous reviewer is refused, the current one decides, and the days come back once", async () => {
    const p = await staff(manager);
    const { id } = await approvedLeave(p, await freshStart(), 1);
    await cancel(p, id);
    const first = await openLeaveChangeStep(db, id);
    await db.seed(`update employees set manager_id = '${manager2.employeeId}' where id = '${p.employeeId}'`);

    const before = await snapshot();
    const stale = await failure(decide(manager, first!.approvalId, "approved"));
    expect(stale?.hint).toBe("stale_reviewer");
    expect(await snapshot()).toBe(before);
    expect((await forHr(hr)).for_hr.filter((x) => x.change.id === first!.changeId).map((x) => x.needs)).toEqual(["reviewer_cannot_act"]);

    // the employee (or HR) sends it to the current manager; sending it twice opens one step
    await asCommit(p, "select leave_change_send_to_manager($1)", [first!.changeId]);
    expect((await asCommit<{ r: { replayed: boolean } }>(p, "select leave_change_send_to_manager($1) as r", [first!.changeId]))[0]!.r.replayed).toBe(true);
    const steps = await read<{ decision: string; approver_id: string }>(`select decision::text, approver_id from approvals where entity_type = 'leave_change' and entity_id = '${first!.changeId}' order by step_order`);
    expect(steps).toEqual([{ decision: "cancelled", approver_id: manager.userId }, { decision: "pending", approver_id: manager2.userId }]);
    expect((await failure(decide(manager, first!.approvalId, "approved")))?.message).toMatch(/already been decided/);
    expect((await changes(id))).toHaveLength(1);

    await decide(manager2, await changeStep(id), "approved");
    expect(await status(id)).toBe("cancelled");
    expect((await ledgerOf(id)).map((r) => r.amount)).toEqual([-1, 1]);
  });

  it("My Leave reads every booking of the person in one call; the manager and HR read one; a stranger reads none", async () => {
    const p = await staff();
    const a = await approvedLeave(p, await freshStart(), 2);
    const mine = (await asCommit<{ r: { request_id: string; remaining_charge: number }[] }>(p, "select my_leave_change_states() as r"))[0]!.r;
    expect(mine.filter((s) => s.request_id === a.id)).toMatchObject([{ remaining_charge: 2, can_ask_cancel: true, can_ask_change: true, can_ask_return: false }]);
    for (const who of [manager, hr]) expect(await state(who, a.id)).toMatchObject({ remaining_charge: 2, can_ask_cancel: false });
    for (const who of [otherHr, manager2]) expect((await failure(state(who, a.id)))?.code).toBe("42501");
  });
});
