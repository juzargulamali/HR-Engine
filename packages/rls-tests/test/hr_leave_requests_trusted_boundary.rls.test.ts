import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { openLeaveChangeStep } from "../src/leaveChange";
import { COMPANY_AE, COMPANY_OTHER, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";

// HR Batch 1, row 94 part A (20270126000600_hr_leave_ledger_integrity.sql): leave requests at the trusted boundary.
// Owner answers Q01, Q14, Q16/Q17 (day count only), Q27; Session A F1, F2, F7; audit LEAVE-01, 02, 10, 12.
// Fictional data only. Calls that must leave a stored result COMMIT and the result is read back with plain superuser reads.

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;

let hr: Person;
let ceo: Person;
let manager: Person;
let otherHr: Person;
let plManager: Person;

const asCommit = <T = Record<string, unknown>>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string }) => e);

/** A date `offset` days after the AE local today, as text. */
const dubai = async (offset: number) => (await read<{ d: string }>(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`))[0]!.d;

let dayCursor = 40;
/** A fresh single future day (AE counts calendar days for Annual, so any day charges 1). */
async function freshDay() {
  dayCursor += 3;
  return dubai(dayCursor);
}

/**
 * A fictional employee. Round 2 (Q01): an approval is held when the balance on record does not cover the days and HR has not confirmed
 * the balance, so everyone starts with `recorded` Annual days on record (a past accrual row, not an HR confirmation). Pass 0 for a
 * person with nothing on record.
 */
async function staff(managerOf: Person = manager, company = COMPANY_AE, country = "AE", recorded = 20) {
  const p = await newPerson(company, country);
  await db.seed(`update employees set manager_id = '${managerOf.employeeId}' where id = '${p.employeeId}'`);
  if (recorded !== 0) {
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, note, created_by, created_at)
      values ('${p.employeeId}', 'annual', '2026-01-01', 'accrual', ${recorded}, 'Fictional days on record', '${hr.userId}', '2026-01-01T00:00:00Z')`);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the days on record
  }
  return p;
}

async function submit(p: Person, type: string, start: string, end: string, days: number, confirmAdvance?: boolean) {
  const rows = confirmAdvance === undefined
    ? await asCommit<{ id: string }>(p, "select submit_leave_request($1, $2::date, $3::date, false, false, $4, 'Fictional reason') as id", [type, start, end, days])
    : await asCommit<{ id: string }>(p, "select submit_leave_request($1, $2::date, $3::date, false, false, $4, 'Fictional reason', $5) as id", [type, start, end, days, confirmAdvance]);
  return rows[0]!.id;
}
const pendingStep = async (requestId: string) => (await read<{ id: string }>(`select id from approvals where entity_type = 'leave_request' and entity_id = '${requestId}' and decision = 'pending'`))[0]?.id ?? "";
const decide = (p: Person, approvalId: string, decision: "approved" | "rejected", comments: string | null = null) =>
  asCommit(p, "select decide_leave_approval($1, $2::approval_decision, $3)", [approvalId, decision, comments]);
const cancel = (p: Person, requestId: string) => asCommit(p, "select cancel_leave_request($1)", [requestId]);
const status = async (requestId: string) => (await read<{ status: string }>(`select status from leave_requests where id = '${requestId}'`))[0]!.status;
const ledgerRows = (requestId: string) =>
  read<{ entry_type: string; amount: number; created_by: string; reversal_of_id: string | null }>(
    `select entry_type::text, amount_days::float8 as amount, created_by, reversal_of_id from leave_ledger where reference_type = 'leave_request' and reference_id = '${requestId}' order by created_at, entry_type`);
const annualBalance = async (p: Person) => (await read<{ b: number }>(`select coalesce(sum(amount_days), 0)::float8 as b from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = 'annual'`))[0]!.b;

/** Everything a refused action must leave untouched, as one comparable value. */
async function snapshot() {
  const rows = await read<{ s: string }>(`
    select md5(
      coalesce((select string_agg(md5(r::text), ',' order by r.id) from leave_requests r), '') || '|' ||
      coalesce((select string_agg(md5(a::text), ',' order by a.id) from approvals a), '') || '|' ||
      coalesce((select string_agg(md5(l::text), ',' order by l.id) from leave_ledger l), '') || '|' ||
      coalesce((select string_agg(md5(c::text), ',' order by c.id) from comp_day_ledger c), '') || '|' ||
      coalesce((select string_agg(md5(x::text), ',' order by x.id) from leave_change_requests x), '') || '|' ||
      (select count(*) from audit_log)::text
    ) as s`);
  return rows[0]!.s;
}

/**
 * HR has confirmed this person's Annual balance at `figure` (a stored confirmation plus the ledger brought to that figure), written as fixtures
 * by the database owner. The confirmation's boundary is taken AFTER the ledger row (clock time), as the real function takes it, so the
 * fixture row is not read as an unreviewed change made after the confirmation (round 2: that would make the confirmation out of date).
 */
async function confirmedAnnual(p: Person, figure: number) {
  const id = randomUUID();
  await db.seed(`
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by)
      select '${p.employeeId}', 'annual', '2026-06-01', 'adjustment', ${figure} - b.b, 'opening_balance', 'Fictional confirmed balance', '${hr.userId}'
      from (select coalesce(sum(amount_days), 0) as b from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = 'annual') b
      where ${figure} - b.b <> 0;
    update leave_balance_confirmations set status = 'superseded' where employee_id = '${p.employeeId}' and leave_kind = 'annual' and status = 'current';
    insert into leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance,
        mode, entitlement_covered, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
      values ('${id}', '${p.employeeId}', (select company_id from employees where id = '${p.employeeId}'), 'annual', 'confirmation', 'current', 'confirmed', '2026-06-01',
        ${Math.max(figure, 0)}, ${Math.max(figure, 0)}, 0, ${Math.max(figure, 0)}, 'imported_balance', 0, clock_timestamp(), 'fixture', 'fixture', 'fixture-${id}', '${hr.userId}');
  `);
}

beforeAll(async () => {
  await db.setup();
  // Row 113 changed the order (manager confirms, then one HR decision), proved in hr_leave_manager_then_hr.rls.test.ts. This suite proves the rules underneath,
  // and HR agreements recorded before row 113, so it runs with the owner's forward-recovery switch off.
  await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_manager_then_hr', false, 'test: earlier order') on conflict (key) do update set enabled = false`);
  await fx.setupDatabase();
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  otherHr = await newPerson(COMPANY_OTHER, "AE", ["hr_admin"]);
  plManager = await newPerson(COMPANY_PL, "PL", ["line_manager"]);
  await newPerson(COMPANY_PL, "PL", ["ceo"]);
  await db.seed(`update employees set manager_id = '${ceo.employeeId}' where id in ('${manager.employeeId}', '${hr.employeeId}')`);
  await db.seed(`
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 201, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now()),
             ('${randomUUID()}', 'PL', 'leave_rules', 201, '2026-06-01', 'active', '{"deduction_mode":"workingDays"}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 201
      union all select id, 'recovery', 'Recovery Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 201;
    -- A FIXTURE holiday for the Polish case (never a live date): Wednesday 14 April 2027.
    insert into public_holidays (country_code, holiday_date, name) values ('PL', '2027-04-14', 'Fictional weekday holiday') on conflict do nothing;
  `);
  // Round 2: a calendar counts only once HR has confirmed it. The fictional PL 2027 calendar is confirmed as a fixture (AE 2027 by recoveryFixtures).
  await confirmFixtureCalendar(db, "PL", 2027);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 120_000);
afterAll(async () => {
  await db.teardown();
});

describe("LEAVE-01 / F1 / F2: a leave request is written only through the functions", () => {
  it("refuses a direct insert as the employee (approved, or plainly submitted) and leaves everything as it was", async () => {
    const p = await staff();
    const day = await freshDay();
    const before = await snapshot();
    for (const st of ["approved", "submitted"]) {
      const err = await failure(asCommit(p, "insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ($1, 'annual', $2::date, $2::date, 0.5, $3::request_status)", [p.employeeId, day, st]));
      // 'approved' is stopped by the guard (23514), 'submitted' by the missing INSERT policy (42501): either way nothing is written
      expect(["42501", "23514"], st).toContain(err?.code);
    }
    expect(await snapshot()).toBe(before);
  });

  it("refuses a direct update by the employee, by HR Admin and by the manager, and a direct delete", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    const before = await snapshot();
    for (const who of [p, hr, manager]) {
      const rows = await asCommit(who, "update leave_requests set status = 'cancelled' where id = $1 returning id", [id]).catch((e: Error & { code?: string }) => e);
      // no UPDATE policy remains: the statement changes no row (or is refused outright where the privilege is withdrawn)
      expect(Array.isArray(rows) ? rows.length : 0).toBe(0);
      const approve = await asCommit(who, "update leave_requests set status = 'approved', total_days = 0.5 where id = $1 returning id", [id]).catch((e: Error & { code?: string }) => e);
      expect(Array.isArray(approve) ? approve.length : 0).toBe(0);
      const del = await asCommit(who, "delete from leave_requests where id = $1 returning id", [id]).catch((e: Error & { code?: string }) => e);
      expect(Array.isArray(del) ? del.length : 0).toBe(0);
    }
    expect(await snapshot()).toBe(before);
    expect(await status(id)).toBe("submitted");
  });

  it("no INSERT, UPDATE or DELETE policy is left on leave_requests and no INSERT policy on leave_ledger", async () => {
    const rows = await read<{ tablename: string; cmd: string }>(`select tablename, cmd from pg_policies where schemaname = 'public' and tablename in ('leave_requests', 'leave_ledger') and cmd <> 'SELECT'`);
    expect(rows).toEqual([]);
  });

  it("even inside a signed-in session a request cannot be created for someone else or created already decided (guard, not only the policy)", async () => {
    const p = await staff();
    const day = await freshDay();
    // the guard itself, reached the way a definer function would reach it: a signed-in identity with the table owner's rights
    const asOwnerSession = (sql: string) => db.seed(`begin; select set_config('request.jwt.claims', '{"sub":"${manager.userId}","role":"authenticated"}', true); ${sql}; commit;`).then(() => null, async (e: Error) => { await db.seed("rollback"); return e; });
    const e1 = await asOwnerSession(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days) values ('${p.employeeId}', 'annual', '${day}', '${day}', 1)`);
    expect(e1?.message).toMatch(/only be sent by the person taking the leave/);
    const e2 = await asOwnerSession(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${manager.employeeId}', 'annual', '${day}', '${day}', 1, 'approved')`);
    expect(e2?.message).toMatch(/starts as submitted/);
  });
});

describe("approval posts exactly one linked deduction; cancellation exactly one linked reversal", () => {
  it("normal path: submit, approve once, repeat refused; the ledger has one deduction created by the approver", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    const step = await pendingStep(id);
    await decide(manager, step, "approved");
    expect(await status(id)).toBe("approved");
    const rows = await ledgerRows(id);
    expect(rows).toEqual([{ entry_type: "deduction", amount: -1, created_by: manager.userId, reversal_of_id: null }]);

    const before = await snapshot();
    const again = await failure(decide(manager, step, "approved"));
    expect(again?.message).toMatch(/already been decided/);
    expect(await snapshot()).toBe(before);
  });

  it("two approvals at the same instant post one deduction", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    const step = await pendingStep(id);
    const results = await Promise.allSettled([decide(manager, step, "approved"), decide(manager, step, "approved")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await ledgerRows(id)).map((r) => r.amount)).toEqual([-1]);
    expect(await status(id)).toBe("approved");
  });

  // CHANGED in HR Batch 1 round 2 (owner answer 14; QA round 2, R0D). OLD expectation: the requester's own cancel_leave_request() turned
  // approved future leave into 'cancelled' at once and posted the reversal in the requester's name. NEW: the call only records the ask;
  // the booking and its charge stay until the assigned manager approves; then the days come back once, linked, in the manager's name.
  // The full set (rejection, amendment, races, local midnight, a half day already restored) is in hr_leave_change_approval.rls.test.ts.
  it("cancelling approved future leave needs the manager: the requester's call returns nothing; the approval returns the days once; repeats and a concurrent pair post nothing more", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    await decide(manager, await pendingStep(id), "approved");
    await cancel(p, id);
    // the requester alone changed nothing that is booked or charged
    expect(await status(id)).toBe("approved");
    expect((await ledgerRows(id)).map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -1]]);
    expect(await annualBalance(p)).toBe(19); // the 20 fictional days on record (staff()) less the one day still booked and charged
    const afterAsk = await snapshot();
    await cancel(p, id); // the same ask again: nothing more
    expect(await snapshot()).toBe(afterAsk);

    const step = await openLeaveChangeStep(db, id);
    expect(step?.approverId).toBe(manager.userId);
    await decide(manager, step!.approvalId, "approved");
    expect(await status(id)).toBe("cancelled");
    let rows = await ledgerRows(id);
    expect(rows.map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -1], ["reversal", 1]]);
    expect(rows[1]!.created_by).toBe(manager.userId);
    expect(rows[1]!.reversal_of_id).not.toBeNull();
    expect(await annualBalance(p)).toBe(20); // back to the 20 fictional days on record (staff())

    const before = await snapshot();
    const again = await failure(cancel(p, id));
    expect(again?.message).toMatch(/can no longer be cancelled/);
    expect((await failure(decide(manager, step!.approvalId, "approved")))?.message).toMatch(/already been decided/);
    expect(await snapshot()).toBe(before);

    const day2 = await freshDay();
    const id2 = await submit(p, "annual", day2, day2, 1);
    await decide(manager, await pendingStep(id2), "approved");
    // two asks at the same instant leave ONE waiting ask and return nothing
    const asks = await Promise.allSettled([cancel(p, id2), cancel(p, id2)]);
    expect(asks.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect((await read(`select 1 from leave_change_requests where leave_request_id = '${id2}'`))).toHaveLength(1);
    expect((await ledgerRows(id2)).map((r) => r.amount)).toEqual([-1]);
    // two approvals at the same instant return the days once
    const step2 = await openLeaveChangeStep(db, id2);
    const pair = await Promise.allSettled([decide(manager, step2!.approvalId, "approved"), decide(manager, step2!.approvalId, "approved")]);
    expect(pair.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    rows = await ledgerRows(id2);
    expect(rows.map((r) => r.amount).sort()).toEqual([-1, 1]);
    expect(await annualBalance(p)).toBe(20); // back to the 20 fictional days on record (staff())
  });

  it("a rejection changes the request and its step only: no ledger row", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    await decide(manager, await pendingStep(id), "rejected", "Fictional: the team is fully booked that week");
    expect(await status(id)).toBe("rejected");
    expect(await ledgerRows(id)).toEqual([]);
    const again = await failure(cancel(p, id));
    expect(again?.message).toMatch(/can no longer be cancelled/);
  });

  it("someone who is not the approver, and another company's HR Admin, are refused with nothing changed", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    const step = await pendingStep(id);
    const before = await snapshot();
    for (const who of [otherHr, hr, p]) {
      const err = await failure(decide(who, step, "approved"));
      expect(err?.message).toMatch(/Only the assigned approver/);
      const err2 = await failure(cancel(who === p ? otherHr : who, id));
      expect(err2?.message).toMatch(/not yours to cancel/);
    }
    expect(await snapshot()).toBe(before);
  });
});

describe("stale decisions and cancellation racing approval (LEAVE-10)", () => {
  it("a request withdrawn while pending can no longer be decided", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    const step = await pendingStep(id);
    await cancel(p, id);
    expect((await read<{ decision: string }>(`select decision::text from approvals where id = '${step}'`))[0]!.decision).toBe("cancelled");
    const before = await snapshot();
    const err = await failure(decide(manager, step, "approved"));
    expect(err?.message).toMatch(/already been decided/);
    expect(await snapshot()).toBe(before);
  });

  it("a step left pending behind a cancelled or already approved request (rows from before this file) is refused in plain words, with no deduction", async () => {
    const p = await staff();
    for (const st of ["cancelled", "approved", "rejected"]) {
      const day = await freshDay();
      const requestId = randomUUID();
      const stepId = randomUUID();
      await db.seed(`
        insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${requestId}', '${p.employeeId}', 'annual', '${day}', '${day}', 1, '${st}', now());
        insert into approvals (id, entity_type, entity_id, step_order, approver_id) values ('${stepId}', 'leave_request', '${requestId}', 1, '${manager.userId}');`);
      const before = await snapshot();
      for (const decision of ["approved", "rejected"] as const) {
        const err = await failure(decide(manager, stepId, decision));
        expect(err?.message, `${st}/${decision}`).toMatch(st === "cancelled" ? /was cancelled by the person who sent it/ : /no longer waiting for a decision/);
      }
      expect(await snapshot()).toBe(before);
      expect(await ledgerRows(requestId)).toEqual([]);
    }
  });

  // CHANGED in HR Batch 1 round 2 (owner answer 14). OLD expectation: "the cancellation always wins in the end" (when the approval came first,
  // the requester's call cancelled the approved leave and reversed it). NEW: whichever comes first stands. A withdrawal that comes first
  // closes the step and nothing is charged. An approval that comes first books and charges the leave once, and the requester's call
  // returns NOTHING: it is refused, or it leaves an ask for the manager.
  it("cancel and approve at the same instant: never a deadlock; withdrawn with nothing charged, or approved and charged once with nothing returned", async () => {
    const p = await staff();
    let charged = 0;
    for (let i = 0; i < 6; i += 1) {
      const day = await freshDay();
      const id = await submit(p, "annual", day, day, 1);
      const step = await pendingStep(id);
      const settled: PromiseSettledResult<unknown>[] = await Promise.allSettled(i % 2 === 0 ? [cancel(p, id), decide(manager, step, "approved")] : [decide(manager, step, "approved"), cancel(p, id)]);
      for (const r of settled) {
        if (r.status === "rejected") expect((r.reason as { code?: string }).code).not.toBe("40P01");
      }
      const st = await status(id);
      const rows = await ledgerRows(id);
      if (st === "cancelled") {
        expect(rows).toEqual([]);
      } else {
        expect(st).toBe("approved");
        expect(rows.map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -1]]);
        charged += 1;
      }
      expect(rows.filter((r) => r.entry_type === "reversal")).toEqual([]);
      expect(await pendingStep(id)).toBe("");
    }
    expect(await annualBalance(p)).toBe(20 - charged); // the 20 fictional days on record (staff()) less each request that ended approved
  });
});

describe("LEAVE-02 / Q16: chargeable days per leave type, the same answer in the database", () => {
  it("UAE audit roster, Friday 5 to Monday 8 February 2027: Annual Leave 4 days, Recovery Leave 2 days", async () => {
    const rows = await read<{ annual: number; recovery: number; old: number }>(`
      select leave_expected_total_days('AE', '2027-02-05', '2027-02-08', false, false, 'annual')::float8 as annual,
             leave_expected_total_days('AE', '2027-02-05', '2027-02-08', false, false, 'recovery')::float8 as recovery,
             leave_expected_total_days('AE', '2027-02-05', '2027-02-08', false, false)::float8 as old`);
    expect(rows[0]).toEqual({ annual: 4, recovery: 2, old: 4 });
  });

  it("submission enforces it: Recovery Friday to Monday is refused at 4 and accepted at 2; Annual stays 4", async () => {
    const p = await staff();
    const bad = await failure(submit(p, "recovery", "2027-02-05", "2027-02-08", 4));
    expect(bad?.message).toMatch(/does not match these dates/);
    const id = await submit(p, "recovery", "2027-02-05", "2027-02-08", 2);
    expect((await read<{ d: number }>(`select total_days::float8 as d from leave_requests where id = '${id}'`))[0]!.d).toBe(2);
    await cancel(p, id);
    const annualBad = await failure(submit(p, "annual", "2027-02-05", "2027-02-08", 2));
    expect(annualBad?.message).toMatch(/does not match these dates/);
    const annual = await submit(p, "annual", "2027-02-05", "2027-02-08", 4);
    expect(await status(annual)).toBe("submitted");
    await cancel(p, annual);
  });

  it("a UAE public holiday on a workday is not charged to Recovery Leave, and is charged to Annual Leave as before", async () => {
    // fixture holiday Tuesday 2 March 2027 (recoveryFixtures)
    const rows = await read<{ annual: number; recovery: number }>(`
      select leave_expected_total_days('AE', '2027-03-01', '2027-03-03', false, false, 'annual')::float8 as annual,
             leave_expected_total_days('AE', '2027-03-01', '2027-03-03', false, false, 'recovery')::float8 as recovery`);
    expect(rows[0]).toEqual({ annual: 3, recovery: 2 });
  });

  it("Poland with a fixture holiday: Monday 12 to Friday 16 April 2027 charges 4 days for both types", async () => {
    const rows = await read<{ annual: number; recovery: number }>(`
      select leave_expected_total_days('PL', '2027-04-12', '2027-04-16', false, false, 'annual')::float8 as annual,
             leave_expected_total_days('PL', '2027-04-12', '2027-04-16', false, false, 'recovery')::float8 as recovery`);
    expect(rows[0]).toEqual({ annual: 4, recovery: 4 });
    const p = await staff(plManager, COMPANY_PL, "PL");
    const id = await submit(p, "annual", "2027-04-12", "2027-04-16", 4);
    expect(await status(id)).toBe("submitted");
  });

  it("an incomplete calendar is said, never silently charged: the year with no recorded holiday is named", async () => {
    const pl = await staff(plManager, COMPANY_PL, "PL");
    const ae = await staff();
    const before = await snapshot();
    const err = await failure(submit(pl, "annual", "2028-03-06", "2028-03-10", 5));
    expect(err?.message).toMatch(/public holidays for 2028 have not been entered/);
    // a range that crosses into the missing year names that year
    const cross = await failure(submit(pl, "annual", "2027-12-30", "2028-01-04", 4));
    expect(cross?.message).toMatch(/public holidays for 2028/);
    const rec = await failure(submit(ae, "recovery", "2028-03-06", "2028-03-07", 2));
    expect(rec?.message).toMatch(/public holidays for 2028/);
    expect(await snapshot()).toBe(before);
    // UAE Annual Leave counts calendar days with no holiday rule: the calendar plays no part, so it is not blocked
    const ok = await submit(ae, "annual", "2028-03-06", "2028-03-07", 2);
    expect(await status(ok)).toBe("submitted");
    const missing = await read<{ y: number | null }>(`select leave_calendar_missing_year('AE', '2028-03-06', '2028-03-07', 'annual') as y`);
    expect(missing[0]!.y).toBeNull();
  });
});

describe("Q01 / F7 / LEAVE-12: advance Annual Leave, at most 10 days outstanding", () => {
  it("six advance days already outstanding leave at most four more", async () => {
    const p = await staff();
    await confirmedAnnual(p, -6);
    const d1 = await freshDay();
    const before = await snapshot();

    // five more would make eleven: refused with the figures
    const five = await failure(submit(p, "annual", d1, await dubai(dayCursor + 4), 5, true));
    expect(five?.message).toMatch(/needs 5 day\(s\) of advance Annual Leave/);
    expect(five?.message).toMatch(/already have 6 day\(s\) of advance outstanding and the limit is 10/);
    expect(five?.message).toMatch(/at most 4 more/);
    expect(await snapshot()).toBe(before);

    // four more is allowed, but only as a stated advance
    const silent = await failure(submit(p, "annual", d1, await dubai(dayCursor + 3), 4));
    expect(silent?.message).toMatch(/Confirm on the form that you are asking for those days as advance leave/);
    expect(await snapshot()).toBe(before);
    const id = await submit(p, "annual", d1, await dubai(dayCursor + 3), 4, true);
    dayCursor += 6;
    const stored = await read<{ advance: number; status: string }>(`select advance_days::float8 as advance, status::text from leave_requests where id = '${id}'`);
    expect(stored[0]).toEqual({ advance: 4, status: "submitted" });

    // existing bookings count: with those four waiting, not even one more day is available
    const d2 = await freshDay();
    const one = await failure(submit(p, "annual", d2, d2, 1, true));
    expect(one?.message).toMatch(/already have 10 day\(s\) of advance outstanding/);

    // the approver and HR see it on the request, and approving records a negative balance of exactly ten
    const impact = await db.asUser(manager.userId, async (q) => (await q("select leave_request_impact($1) as j", [id])).rows[0].j);
    expect(impact.advance_days).toBe(4);
    expect(impact.position).toMatchObject({ available: -6, existing_advance: 6, advance_after: 10, advance_limit: 10, over_limit: false, confirmed: true });
    // Joined with the consolidated correction (Q01): the manager's approval is final only after an HR Admin of the company has agreed to the advance.
    expect((await failure(decide(manager, await pendingStep(id), "approved")))?.message).toMatch(/must agree to the advance/);
    await asCommit(hr, "select hr_decide_leave_advance($1, 'agreed', 'Fictional note')", [id]);
    await decide(manager, await pendingStep(id), "approved");
    expect(await annualBalance(p)).toBe(-10);
  });

  it("a balance within reach needs no advance; part of a request can be an advance", async () => {
    const p = await staff();
    await confirmedAnnual(p, 3);
    const d1 = await freshDay();
    const within = await submit(p, "annual", d1, await dubai(dayCursor + 1), 2);
    dayCursor += 4;
    expect((await read<{ a: number | null }>(`select advance_days::float8 as a from leave_requests where id = '${within}'`))[0]!.a).toBeNull();
    const d2 = await freshDay();
    const id = await submit(p, "annual", d2, await dubai(dayCursor + 2), 3, true);
    dayCursor += 5;
    expect((await read<{ a: number }>(`select advance_days::float8 as a from leave_requests where id = '${id}'`))[0]!.a).toBe(2);
  });

  it("the limit also holds when the days are actually taken off: an older waiting request cannot be approved past it", async () => {
    const p = await staff();
    await confirmedAnnual(p, -6);
    const day = await freshDay();
    const requestId = randomUUID();
    const stepId = randomUUID();
    // a request that was already waiting before the limit existed (written as a fixture)
    await db.seed(`
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${requestId}', '${p.employeeId}', 'annual', '${day}', '${await dubai(dayCursor + 5)}', 6);
      insert into approvals (id, entity_type, entity_id, step_order, approver_id) values ('${stepId}', 'leave_request', '${requestId}', 1, '${manager.userId}');`);
    dayCursor += 8;
    const before = await snapshot();
    const err = await failure(decide(manager, stepId, "approved"));
    expect(err?.message).toMatch(/would leave 12 day\(s\) of advance Annual Leave outstanding. The limit is 10/);
    expect(await snapshot()).toBe(before);
    // it can still be rejected with a reason
    await decide(manager, stepId, "rejected", "Fictional: beyond the advance limit");
    expect(await status(requestId)).toBe("rejected");
  });

  it("an unconfirmed balance is never treated as zero, and is never posted against: the request is kept for HR and followed to its decision", async () => {
    // Round 2 (QA): this test used to stop after sending. It now follows the request to the decision.
    const p = await staff(manager, COMPANY_AE, "AE", 0);          // nothing on record, nothing confirmed
    const day = await freshDay();
    const id = await submit(p, "annual", day, await dubai(dayCursor + 11), 12);
    dayCursor += 14;
    // sending stays possible and claims nothing: no advance is worked out from an unconfirmed balance
    expect((await read<{ a: number | null }>(`select advance_days::float8 as a from leave_requests where id = '${id}'`))[0]!.a).toBeNull();
    const preview = await db.asUser(p.userId, async (q) => (await q("select leave_request_preview('annual', $1::date, $1::date, false, false) as j", [await dubai(dayCursor + 30)])).rows[0].j);
    expect(preview.position).toMatchObject({ confirmed: false, confirmation_state: "none", existing_advance: null, advance_needed: null, over_limit: null });

    // the decision: nothing is approved, nothing is taken off, the request and its step stay as they were
    const step = await pendingStep(id);
    const before = await snapshot();
    const held = await failure(decide(manager, step, "approved"));
    expect(held?.message).toMatch(/does not cover this request of 12 day\(s\), and the shortfall cannot be known: HR has not confirmed this Annual Leave balance yet/);
    expect(held?.message).toMatch(/The request is kept\. An HR Admin of the employee's company confirms the balance/);
    expect(await snapshot()).toBe(before);
    expect(await status(id)).toBe("submitted");
    expect(await pendingStep(id)).toBe(step);
    // the manager, and HR on the HR list, are told why and who acts
    const impact = await db.asUser(manager.userId, async (q) => (await q("select leave_request_impact($1) as j", [id])).rows[0].j);
    expect(impact.recheck).toMatchObject({ state: "balance_unknown", next_actor: "hr", balance: 0, days: 12 });
    const hrList = await db.asUser(hr.userId, async (q) => (await q("select hr_leave_advance_rechecks() as j")).rows[0].j);
    expect(hrList.find((x: { request_id: string }) => x.request_id === id)).toMatchObject({ state: "balance_unknown", employee_id: p.employeeId, total_days: 12 });

    // HR confirms the balance at five days: the shortfall is now known (seven), and nobody has agreed to it yet
    await confirmedAnnual(p, 5);
    expect((await failure(decide(manager, step, "approved")))?.message).toMatch(/now needs 7 day\(s\) of advance Annual Leave/);
    expect(await status(id)).toBe("submitted");
    // the employee agrees to exactly that figure, HR agrees, the manager decides: one deduction, a negative balance of seven, nothing else
    expect((await failure(asCommit(p, "select confirm_leave_advance($1, 6)", [id])))?.message).toMatch(/needs 7 day\(s\) of advance Annual Leave now, not 6/);
    await asCommit(p, "select confirm_leave_advance($1, 7)", [id]);
    expect((await failure(decide(manager, step, "approved")))?.message).toMatch(/must agree to the advance/);
    await asCommit(hr, "select hr_decide_leave_advance($1, 'agreed', 'Fictional note')", [id]);
    await decide(manager, step, "approved");
    expect(await status(id)).toBe("approved");
    expect((await ledgerRows(id)).map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -12]]);
    expect(await annualBalance(p)).toBe(-7);
  });
});

describe("Q28: what the requester and the approver are told", () => {
  it("the preview gives the charge, the day back at work, the balance position and who decides; a 45-day request shows its real shortfall", async () => {
    const p = await staff();
    await confirmedAnnual(p, 19);
    const j = await db.asUser(p.userId, async (q) => (await q("select leave_request_preview('annual', '2027-02-05', '2027-02-08', false, false) as j")).rows[0].j);
    expect(j.charge_days).toBe(4);
    expect(j.return_date).toBe("2027-02-09");
    expect(j.position).toMatchObject({ kind: "annual", available: 19, pending: 0, projected: 15, confirmed: true, shortfall: 0, advance_needed: 0 });
    expect(j.next.kind).toBe("person");

    const long = await db.asUser(p.userId, async (q) => (await q("select leave_request_preview('annual', '2027-05-01', '2027-06-14', false, false) as j")).rows[0].j);
    expect(long.charge_days).toBe(45);
    expect(long.position).toMatchObject({ projected: -26, shortfall: 26, advance_needed: 26, advance_limit: 10, over_limit: true });

    const rec = await db.asUser(p.userId, async (q) => (await q("select leave_request_preview('recovery', '2027-02-05', '2027-02-08', false, false) as j")).rows[0].j);
    expect(rec.charge_days).toBe(2);
    expect(rec.recovery_workdays_only).toBe(true);
    expect(rec.position).toMatchObject({ kind: "recovery", available: 0, shortfall: 2 });

    const missing = await db.asUser(p.userId, async (q) => (await q("select leave_request_preview('recovery', '2028-02-07', '2028-02-08', false, false) as j")).rows[0].j);
    expect(missing).toMatchObject({ charge_days: null, calendar_missing_year: 2028, position: null });
  });

  it("the impact of a request is shown to its requester, approver, manager and HR Admin, and to nobody else", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    for (const who of [p, manager, hr]) {
      const j = await db.asUser(who.userId, async (q) => (await q("select leave_request_impact($1) as j", [id])).rows[0].j);
      expect(j).toMatchObject({ request_id: id, total_days: 1, waiting: true });
    }
    const outsider = await staff();
    for (const who of [otherHr, outsider]) {
      const err = await failure(db.asUser(who.userId, async (q) => q("select leave_request_impact($1) as j", [id])));
      expect(err?.message).toMatch(/could not be found, or you may not see its balance/);
    }
    const none = await failure(db.asUser(otherHr.userId, async (q) => q("select leave_request_impact($1) as j", [randomUUID()])));
    expect(none?.message).toMatch(/could not be found, or you may not see its balance/);
  });
});

describe("the migration is repeatable and keeps R0A's grants", () => {
  it("installs a second time with no error and no change to stored rows", async () => {
    const before = await snapshot();
    await db.applyMigration("20270126000600_hr_leave_ledger_integrity.sql");
    expect(await snapshot()).toBe(before);
  });

  it("decide_leave_approval is still refused without a signed-in person, and the internal decision function stays owner-only", async () => {
    const p = await staff();
    const day = await freshDay();
    const id = await submit(p, "annual", day, day, 1);
    const step = await pendingStep(id);
    const anon = await failure(db.asUser(null, async (q) => q("select decide_leave_approval($1, 'approved', null)", [step])));
    expect(anon).not.toBeNull();
    const internal = await failure(db.asUser(manager.userId, async (q) => q("select approval_decide_internal($1, 'approved', null, $2, 'user')", [step, manager.userId])));
    expect(internal?.code).toBe("42501");
    expect(await status(id)).toBe("submitted");
  });
});
