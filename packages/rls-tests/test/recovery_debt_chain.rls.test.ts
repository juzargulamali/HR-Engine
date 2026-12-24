import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";
import { computeCompDayExpiry, replayCompDayLedger, type CompDayLedgerEntryLike } from "../../domain/src/compDayExpiry";

// Fix: 20270123000800_recovery_debt_chain_settlement.sql (row 76). Three confirmed defects, each reproduced here with the GENUINE functions (recovery_post_window_ledger for the
// awards and the reductions, decide_leave_approval for the redemption, cancel_leave_request for the cancellation, decide_recovery_credit_request for an approval decision) and only
// RE-TIMED afterwards (created_at):
//   1. a refund that lands on a credit which absorbed a voided award's debt, and which HR has itself reversed, revived that voided credit (it expired a day that never existed);
//   2. a reduction that is re-issued in the same transaction (identical created_at) was ordered by random ids, so the result depended on the instant;
//   3. a reduction approved after the credit had already been swept deducted the same days a second time.
// BEFORE = every migration before the fix (documents the defects), AFTER = all migrations. No skipIf on post-fix cases: the final sentinel counts every scenario result.
// Calendar: X = the day credit A expires (the brief's 17 Dec 2026). Every date is an offset from X, so the whole timeline shifts with the local clock:
//   X-3 = 14 Dec (redeem), X-2 = 15 Dec (reduce A), X-1 = 16 Dec (earn B, expiry X+179 = 14 Jun 2027), X = 17 Dec, X+1 = 18 Dec.
const FIX = "20270123000800_recovery_debt_chain_settlement.sql";
// The targeted INDEPENDENT check shipped as led3_verify_readonly.sql row 5 (same text): at the expiry date of every fully reversed credit, the proposed expiry (lapsed_unswept) may not exceed
// what the not-fully-reversed credits that have expired could still hold (their days minus expiry rows already posted), computed WITHOUT replaying spends. Returns the number of violations.
const INDEPENDENT_CHECK = `with rev as (
  select e.id, e.employee_id, e.expiry_date
  from comp_day_ledger e
  where e.entry_type = 'earned' and e.expiry_date is not null
    and coalesce((select sum(-v.days) from comp_day_ledger v where v.reversal_of_id = e.id and v.entry_type = 'reversal' and v.days < 0), 0) >= e.days
), probes as (select distinct employee_id, expiry_date as asof from rev)
select count(*)::int as n
from probes p
cross join lateral comp_day_replay(p.employee_id, p.asof) r
where r.lapsed_unswept > coalesce((
    select sum(e.days + coalesce((select sum(x.days) from comp_day_ledger x where x.entry_type = 'expired' and x.reference_id = e.id), 0))
    from comp_day_ledger e
    where e.employee_id = p.employee_id and e.entry_type = 'earned' and e.expiry_date <= p.asof and e.id not in (select id from rev)
  ), 0) + 0.005`;

describe.each([
  { label: "BEFORE the fix", before: true },
  { label: "AFTER the fix", before: false },
])("recovery debt chain ($label)", ({ before }) => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const { newPerson } = fx;
  let hr: Person;
  let workflowId = "";
  let policyId = "";
  const results: Record<string, Record<string, number>> = {};
  let extra = 0;

  beforeAll(async () => {
    if (before) await db.setupBefore(FIX);
    else await db.setup();
    await fx.setupDatabase();
    hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    const ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
    policyId = randomUUID();
    await db.seed(`
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${policyId}', 'AE', 'leave_rules', 302, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${policyId}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${policyId}', 'recovery', 'Recovery Leave', 'monthly_accrual');
    `);
    workflowId = (await db.seed(`select id from approval_workflows where company_id = '${COMPANY_AE}' and entity_type = 'leave_request'`)).rows[0]?.id;
  }, 90_000);
  afterAll(async () => {
    await db.teardown();
  });

  const asCommit = <T>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
  const dubai = async (offset: number) => (await db.seed(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`)).rows[0].d as string;
  const noon = (d: string) => `${d}T12:00:00+04:00`;
  const sum = async (p: Person) => Number((await db.seed(`select coalesce(sum(days), 0)::float8 s from comp_day_ledger where employee_id = '${p.employeeId}'`)).rows[0].s);
  let X = "";
  const day = (off: number) => dubai(10 + off); // X + off

  async function entries(p: Person): Promise<CompDayLedgerEntryLike[]> {
    const { rows } = await db.seed(`select id, entry_type, days::float8 as days, txn_date::text as txn_date, expiry_date::text as expiry_date, reference_id, reversal_of_id,
        to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at, (created_at at time zone 'Asia/Dubai')::date::text as event_date
      from comp_day_ledger where employee_id = '${p.employeeId}'`);
    return rows.map((r) => ({ id: r.id, entryType: r.entry_type, days: r.days, txnDate: r.txn_date, expiryDate: r.expiry_date, createdAt: r.created_at, eventDate: r.event_date, referenceId: r.reference_id, reversalOfId: r.reversal_of_id }));
  }
  const replayRow = async (p: Person, asOf: string) => (await db.seed(`select spendable::float8 s, lapsed_unswept::float8 l, review_needed r from comp_day_replay('${p.employeeId}', '${asOf}')`)).rows[0] as { s: number; l: number; r: number };
  async function sweep(p: Person, asOf: string) {
    const postings = computeCompDayExpiry(await entries(p), asOf);
    for (const x of postings) {
      const n = Number((await db.seed(`select count(*)::int n from comp_day_ledger where employee_id = '${p.employeeId}' and entry_type = 'expired' and reference_id = '${x.earnedEntryId}'`)).rows[0].n);
      await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by, idempotency_key, created_at)
        values ('${p.employeeId}', '${asOf}', 'expired', ${-x.expiredDays}, 'comp_day_expiry_sweep', '${x.earnedEntryId}', '${hr.userId}', 'expiry:${x.earnedEntryId}${n === 0 ? "" : `:${n}`}', '${noon(asOf)}'::timestamptz + interval '1 hour')`);
    }
    return postings.map((x) => x.expiredDays);
  }
  // Run one real step, then re-time every row it created to the scenario date (relative offsets inside the step are kept).
  async function stamp(p: Person, date: string, run: () => Promise<unknown>) {
    const known = (await db.seed(`select id from comp_day_ledger where employee_id = '${p.employeeId}'`)).rows.map((r) => `'${r.id}'`);
    await run();
    await db.seed(`with fresh as (select id, created_at from comp_day_ledger where employee_id = '${p.employeeId}' ${known.length ? `and id not in (${known.join(",")})` : ""}),
      base as (select min(created_at) m from fresh)
      update comp_day_ledger l set created_at = '${noon(date)}'::timestamptz + (f.created_at - (select m from base)) from fresh f where l.id = f.id`);
  }

  let earnSeq = 0;
  type Earn = { windowId: string; reqId: string; ledgerId: string; expiry: string; segId: string };
  async function opening(p: Person, days: number) {
    if (days <= 0) return;
    await stamp(p, await day(-200), async () => {
      await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by) values ('${p.employeeId}', (now() - interval '200 days')::date, 'earned', ${days}, 'recovery_credit', '${hr.userId}')`);
    });
  }
  /** One credit of `daysEarned` days with expiry = X + expOff, earned (posted) on X + atOff, by the real window function. */
  async function earn(p: Person, expOff: number, atOff: number, daysEarned = 1): Promise<Earn> {
    const expiry = await day(expOff);
    const workDate = await day(expOff - 180);
    const periodId = randomUUID();
    const windowId = randomUUID();
    const reqId = randomUUID();
    const sessionId = randomUUID();
    const segId = randomUUID();
    const back = 170 + 3 * (earnSeq += 1); // distinct evidence per credit (overlapping work segments are refused)
    await db.seed(`
      begin;
      select set_config('recovery.defer', 'on', true);
      insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${sessionId}', '${p.employeeId}', now() - interval '${back} days', now() - interval '${back} days' + interval '8 hours', 'closed');
      insert into attendance_segments (id, session_id, employee_id, work_mode, segment_start, segment_end) values ('${segId}', '${sessionId}', '${p.employeeId}', 'office', now() - interval '${back} days', now() - interval '${back} days' + interval '8 hours');
      select set_config('recovery.defer', 'off', true);
      commit;
    `);
    await db.seed(`
      insert into recovery_periods (id, employee_id, company_id, country_code, timezone, policy_version_id, rules, started_at, last_work_end_at, has_open_session, status)
        values ('${periodId}', '${p.employeeId}', '${COMPANY_AE}', 'AE', 'Asia/Dubai', '${policyId}', '{"expiry_days":180}'::jsonb, now() - interval '${back} days', now() - interval '${back} days', false, 'ended');
      insert into recovery_windows (id, period_id, employee_id, company_id, window_index, window_start, window_end, starting_local_date, country_code, timezone, classification, policy_version_id, entitlement_days, band, status, closed_at)
        values ('${windowId}', '${periodId}', '${p.employeeId}', '${COMPANY_AE}', 1, now() - interval '${back} days', now() - interval '${back - 1} days', (now() - interval '${back} days')::date, 'AE', 'Asia/Dubai', 'rest_day', '${policyId}', ${daysEarned}, 'full', 'closed', now());
      insert into recovery_credit_requests (id, employee_id, work_date, event_type, proposed_days, status, created_by, recovery_window_id, window_revision_no, segment_id)
        values ('${reqId}', '${p.employeeId}', '${workDate}', 'window', ${daysEarned}, 'approved', '${hr.userId}', '${windowId}', 0, '${segId}');
    `);
    await stamp(p, await day(atOff), async () => {
      await db.seed(`select recovery_post_window_ledger('${reqId}', '${hr.userId}')`);
    });
    const E = (await db.seed(`select id, expiry_date::text e from comp_day_ledger where employee_id = '${p.employeeId}' and reference_id = '${reqId}' and entry_type = 'earned'`)).rows[0] as { id: string; e: string };
    expect(E.e).toBe(expiry);
    return { windowId, reqId, ledgerId: E.id, expiry, segId };
  }
  /** HR reduces an earned window by `by` days (1 = to zero for a one-day window), through the real posting function, on X + atOff. */
  async function reduce(p: Person, e: Earn, by: number, atOff: number) {
    const redReq = randomUUID();
    await db.seed(`insert into recovery_credit_requests (id, employee_id, work_date, event_type, proposed_days, status, created_by, recovery_window_id, window_revision_no, segment_id, adjusts_request_id, consumption_ack_at, consumption_ack_by, consumption_ack_note)
      values ('${redReq}', '${p.employeeId}', '${await day(-180)}', 'window_reduction', ${by}, 'approved', '${hr.userId}', '${e.windowId}', 1, '${e.segId}', '${e.reqId}', now(), '${hr.userId}', 'acknowledged in the test')`);
    await stamp(p, await day(atOff), async () => {
      await db.seed(`select recovery_post_window_ledger('${redReq}', '${hr.userId}')`);
    });
  }
  /** The real approval of one Recovery day (or `days`), decided on X + atOff, for a leave 25 days out. */
  async function redeem(p: Person, atOff: number, days = 1) {
    const requestId = randomUUID();
    const approvalId = randomUUID();
    const start = await dubai(25);
    await db.seed(`
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${requestId}', '${p.employeeId}', 'recovery', '${start}', '${start}', ${days});
      insert into approvals (id, entity_type, entity_id, workflow_id, step_order, approver_id) values ('${approvalId}', 'leave_request', '${requestId}', '${workflowId}', 1, '${hr.userId}');
    `);
    await stamp(p, await day(atOff), () => asCommit(hr, "select decide_leave_approval($1, 'approved', null)", [approvalId]));
    return requestId;
  }
  async function cancel(p: Person, requestId: string, atOff: number) {
    // HR Batch 1 round 2 (owner answer 14): the employee asks and the manager approves; the refund is posted by that approval and re-timed as before.
    await stamp(p, await day(atOff), () => cancelLeaveWithApproval(db, p.userId, requestId, { fixtureManager: true }));
    expect((await db.seed(`select status from leave_requests where id = '${requestId}'`)).rows[0].status).toBe("cancelled");
  }

  /** The brief's figures at `asOf`: ledger before sweep, spendable before sweep, proposed expiry debit, balance after sweep (+ a retry). SQL and TS are cross-checked on the same rows. */
  async function measure(p: Person, asOf: string) {
    const o: Record<string, number> = {};
    o.ledger = await sum(p);
    const sql = await replayRow(p, asOf);
    const ts = replayCompDayLedger(await entries(p), asOf);
    o.sqlSpendable = sql.s;
    o.sqlLapsed = sql.l;
    o.sqlReview = sql.r;
    o.tsSpendable = ts.spendable;
    o.tsReview = ts.reviewNeeded;
    o.tsDebit = computeCompDayExpiry(await entries(p), asOf).reduce((a, b) => a + b.expiredDays, 0);
    if (!before || process.env.PARITY_ALL) expect({ s: ts.spendable, l: ts.lapsedUnswept, r: ts.reviewNeeded }).toEqual({ s: sql.s, l: sql.l, r: sql.r });
    o.debit = (await sweep(p, asOf)).reduce((a, b) => a + b, 0);
    o.after = await sum(p);
    o.retry = (await sweep(p, asOf)).reduce((a, b) => a + b, 0);
    o.afterRetry = await sum(p);
    o.spendAfter = (await replayRow(p, asOf)).s;
    return o;
  }
  const note = (key: string, o: Record<string, number>) => {
    results[key] = o;
    // eslint-disable-next-line no-console
    console.log(`RESULT ${before ? "BEFORE" : "AFTER"} ${key} ${JSON.stringify(o)}`);
  };

  // ---------------------------------------------------------------- Case 1: the debt chain, both orders
  async function chain(order: "b_reversed_first" | "r_cancelled_first", extraCredit = false) {
    X = await day(0);
    const p = await newPerson(COMPANY_AE, "AE");
    await opening(p, 25);
    const A = await earn(p, 0, -170); // 20 Jun, expiring X (17 Dec)
    const C = extraCredit ? await earn(p, 300, -5) : null; // an unrelated credit that must be left alone
    const R = await redeem(p, -3); // 14 Dec: R spends A
    await reduce(p, A, 1, -2); // 15 Dec: HR reduces A to zero
    const B = await earn(p, 179, -1); // 16 Dec: B (expiry X+179 = 14 Jun 2027) covers the debt of reversing A
    if (order === "b_reversed_first") {
      await reduce(p, B, 1, 0); // 17 Dec
      await cancel(p, R, 1); // 18 Dec
    } else {
      await cancel(p, R, 0); // 17 Dec
      await reduce(p, B, 1, 1); // 18 Dec
    }
    return { p, A, B, C };
  }
  for (const order of ["b_reversed_first", "r_cancelled_first"] as const) {
    it(`case 1 ${order}: real functions, stored results at the expiry of B`, async () => {
      const { p } = await chain(order);
      const asOf = await day(179);
      note(`c1_${order}_X1`, { spendable: (await replayRow(p, await day(1))).s, ledger: await sum(p) });
      // independent check (before the sweep): violations at the expiry date of each fully reversed credit (A: X, B: X+179)
      const violations = Number((await db.seed(INDEPENDENT_CHECK)).rows[0].n);
      const o = await measure(p, asOf);
      note(`c1_${order}`, { ...o, independentViolations: violations });
      if (!before) {
        expect(o.retry).toBe(0);
        expect(o.afterRetry).toBe(o.after);
        expect(o.debit).toBe(o.sqlLapsed);
      }
    });
  }
  it("the independent check detects the failing fixture (B reversed first) on the pinned SQL and is silent once fixed", async () => {
    const count = async () => Number((await db.seed(INDEPENDENT_CHECK)).rows[0].n); // database-wide; earlier tests in this file left their own fixtures behind
    const n0 = await count();
    await chain("b_reversed_first");
    expect(await count()).toBe(n0 + (before ? 1 : 0));
    await chain("r_cancelled_first"); // the other order never trips it
    expect(await count()).toBe(n0 + (before ? 1 : 0));
    if (!before) extra += 1;
  });
  it("case 1 control: B is NOT reversed: the refund goes to B (real credit), keeps B's original expiry and expires once", async () => {
    X = await day(0);
    const p = await newPerson(COMPANY_AE, "AE");
    await opening(p, 25);
    const A = await earn(p, 0, -170);
    const R = await redeem(p, -3);
    await reduce(p, A, 1, -2);
    await earn(p, 179, -1);
    await cancel(p, R, 1);
    const before179 = await replayRow(p, await day(178));
    note("c1_control_not_reversed", { spendableBeforeExpiry: before179.s, ...(await measure(p, await day(179))) });
    if (!before) {
      expect(results.c1_control_not_reversed).toMatchObject({ spendableBeforeExpiry: 26, debit: 1, after: 25, retry: 0, sqlLapsed: 1, tsDebit: 1 });
      extra += 1;
    }
  });
  it("case 1 with an unrelated credit C (expires later): left alone in both orders", async () => {
    for (const order of ["b_reversed_first", "r_cancelled_first"] as const) {
      const { p } = await chain(order, true);
      const o = await measure(p, await day(179));
      note(`c1_unrelated_${order}`, o);
      if (!before) {
        expect(o).toMatchObject({ ledger: 26, sqlSpendable: 26, tsSpendable: 26, tsDebit: 0, debit: 0, after: 26, retry: 0, spendAfter: 26 });
        extra += 1;
      }
    }
  });

  // ---------------------------------------------------------------- Raw-row cases (explicit ledger shapes, no function side effects)
  const raw = async (p: Person, entryType: string, days: number, at: string, o: { expiry?: string; ref?: string; rev?: string; txn?: string; refType?: string; ms?: number } = {}) =>
    (await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, reversal_of_id, created_by, created_at)
      values ('${p.employeeId}', '${o.txn ?? at}', '${entryType}', ${days}, ${entryType === "earned" ? "'recovery_credit'" : "null"}, ${o.expiry ? `'${o.expiry}'` : "null"}, ${o.refType ? `'${o.refType}'` : "null"}, ${o.ref ? `'${o.ref}'` : "null"}, ${o.rev ? `'${o.rev}'` : "null"}, '${hr.userId}', '${noon(at)}'::timestamptz + interval '${o.ms ?? 0} milliseconds') returning id`)).rows[0].id as string;
  const parity = async (p: Person, asOf: string) => {
    const sql = await replayRow(p, asOf);
    const ts = replayCompDayLedger(await entries(p), asOf);
    expect({ s: ts.spendable, l: ts.lapsedUnswept, r: ts.reviewNeeded }).toEqual({ s: sql.s, l: sql.l, r: sql.r });
    return sql;
  };
  it("three-level chain (A voided, B covers it and is voided, C covers that and is voided): the cancellation settles every level, nothing expires", async () => {
    if (before) return;
    X = await day(0);
    const p = await newPerson(COMPANY_AE, "AE");
    await raw(p, "earned", 25, await day(-200));
    const A = await raw(p, "earned", 1, await day(-170), { expiry: await day(0) });
    const R = await raw(p, "redeemed", -1, await day(-6), { txn: await dubai(25) });
    await raw(p, "reversal", -1, await day(-5), { rev: A });
    const B = await raw(p, "earned", 1, await day(-4), { expiry: await day(100) });
    await raw(p, "reversal", -1, await day(-3), { rev: B });
    const C = await raw(p, "earned", 1, await day(-2), { expiry: await day(200) });
    await raw(p, "reversal", -1, await day(-1), { rev: C });
    await raw(p, "reversal", 1, await day(0), { rev: R });
    for (const off of [1, 101, 201]) expect(await parity(p, await day(off))).toMatchObject({ s: 25, l: 0, r: 0 });
    expect(computeCompDayExpiry(await entries(p), await day(201))).toEqual([]);
    expect(await sum(p)).toBe(25);
    extra += 1;
  });
  it("a partly refundable chain: R spent 1 day from A, B (voided, 0.5 absorbed) ... the refundable half keeps ITS credit's expiry and expires once", async () => {
    if (before) return;
    X = await day(0);
    const p = await newPerson(COMPANY_AE, "AE");
    await raw(p, "earned", 25, await day(-200));
    const A = await raw(p, "earned", 1, await day(-170), { expiry: await day(0) });
    const R = await raw(p, "redeemed", -1, await day(-6), { txn: await dubai(25) });
    await raw(p, "reversal", -1, await day(-5), { rev: A });
    const B = await raw(p, "earned", 0.5, await day(-4), { expiry: await day(100) }); // absorbs half of the debt
    await raw(p, "reversal", -0.5, await day(-3), { rev: B }); // voided in full
    const D = await raw(p, "earned", 0.5, await day(-3), { expiry: await day(150), ms: 5 }); // absorbs the other half
    await raw(p, "reversal", 1, await day(0), { rev: R });
    // B's half was voided: that part of the refund pays B's debt (nothing returns to B); D (genuinely refundable, own expiry day 150) gets its half back.
    expect(await parity(p, await day(1))).toMatchObject({ s: 25.5, l: 0 });
    expect(await parity(p, await day(150))).toMatchObject({ s: 25, l: 0.5 });
    const lots = replayCompDayLedger(await entries(p), await day(150)).lots;
    expect(lots.find((l) => l.id === B)?.remaining).toBe(0);
    expect(lots.find((l) => l.id === D)).toMatchObject({ remaining: 0.5, expiryDate: await day(150) });
    expect(computeCompDayExpiry(await entries(p), await day(150))).toEqual([{ earnedEntryId: D, expiredDays: 0.5 }]);
    extra += 1;
  });
  it("a fully reversed award is never revived by a stray positive reversal (nothing expires), and the review counter keeps it visible", async () => {
    if (before) return;
    X = await day(0);
    const p = await newPerson(COMPANY_AE, "AE");
    await raw(p, "earned", 25, await day(-200));
    const B = await raw(p, "earned", 1, await day(-170), { expiry: await day(0) });
    await raw(p, "reversal", -1, await day(-5), { rev: B });
    // a stray positive reversal (no determinable original) must not revive B either
    await raw(p, "reversal", 1, await day(-4), { rev: B });
    expect(await parity(p, await day(1))).toMatchObject({ s: 25, l: 0 });
    expect(computeCompDayExpiry(await entries(p), await day(1))).toEqual([]);
    expect((await parity(p, await day(1))).r).toBeGreaterThan(0);
    extra += 1;
  });

  // ---------------------------------------------------------------- Case 2a: active leave, partial reduction; both timestamp orders, zero opening
  async function partial(openingDays: number, laterMs: number | null, cancelOn: number | null, active = true) {
    X = await day(0);
    const p = await newPerson(COMPANY_AE, "AE");
    await opening(p, openingDays);
    const A = await earn(p, 0, -170);
    const R = await redeem(p, -3);
    await reduce(p, A, 0.5, -2); // reverses A (-1) and re-issues 0.5 with A's expiry in the SAME transaction (identical created_at)
    if (laterMs !== null) {
      await db.seed(`update comp_day_ledger set created_at = created_at + interval '${laterMs} milliseconds' where employee_id = '${p.employeeId}' and entry_type = 'earned' and reference_id = '${A.reqId}' and id <> '${A.ledgerId}'`);
    }
    if (cancelOn !== null) await cancel(p, R, cancelOn);
    void active;
    return p;
  }
  for (const [label, laterMs] of [["identical_timestamps", null], ["reissue_1ms_later", 1]] as const) {
    it(`case 2a active leave, reduced to half (${label}), opening 25: R keeps its day, no expiry of the consumed half`, async () => {
      const p = await partial(25, laterMs, null);
      const spendBeforeExpiry = (await replayRow(p, await day(-1))).s;
      const o = await measure(p, await day(1));
      note(`c2a_active_${label}`, { spendBeforeExpiry, ...o });
      if (!before) expect(results[`c2a_active_${label}`]).toMatchObject({ ledger: 24.5, sqlSpendable: 24.5, tsSpendable: 24.5, tsDebit: 0, debit: 0, after: 24.5, retry: 0, spendBeforeExpiry: 24.5 });
    });
    it(`case 2a active leave, reduced to half (${label}), ZERO opening: nothing spendable, nothing expires`, async () => {
      const p = await partial(0, laterMs, null);
      const o = await measure(p, await day(1));
      note(`c2a_zero_open_${label}`, o);
      if (!before) {
        expect(o).toMatchObject({ sqlSpendable: 0, tsSpendable: 0, tsDebit: 0, debit: 0, retry: 0, ledger: -0.5, after: -0.5 });
        extra += 1;
      }
    });
    it(`case 2a control (${label}): cancelling R makes the unused half expire exactly once`, async () => {
      const p = await partial(25, laterMs, -1);
      const o = await measure(p, await day(1));
      note(`c2a_cancel_${label}`, o);
      if (!before) expect(o).toMatchObject({ ledger: 25.5, sqlSpendable: 25, tsDebit: 0.5, debit: 0.5, after: 25, retry: 0, afterRetry: 25 });
    });
  }

  // ---------------------------------------------------------------- Case 2b: reduction after the sweep, through the genuine approval function
  it("case 2b: a reduction approved after the credit was swept is refused atomically (request stays pending); before the sweep it is approved", async () => {
    X = await day(0);
    const mk = async (swept: boolean) => {
      const p = await newPerson(COMPANY_AE, "AE");
      await opening(p, 25);
      const A = await earn(p, 0, -170);
      if (swept) await sweep(p, await day(0)); // 17 Dec: A swept (expiry debit -1 referencing A)
      const redReq = randomUUID();
      await db.seed(`
        update recovery_windows set entitlement_days = 0, revision_no = 1 where id = '${A.windowId}';
        insert into recovery_credit_requests (id, employee_id, work_date, event_type, proposed_days, status, created_by, recovery_window_id, window_revision_no, segment_id, adjusts_request_id, applicant_route)
          values ('${redReq}', '${p.employeeId}', '${await day(-180)}', 'window_reduction', 1, 'submitted', '${hr.userId}', '${A.windowId}', 1, '${A.segId}', '${A.reqId}', 'self_led_hr_direct');
        insert into approvals (entity_type, entity_id, step_order, queue_roles, decision) values ('recovery_credit', '${redReq}', 1, array['hr_admin']::app_role[], 'pending');`);
      return { p, A, redReq };
    };
    const snapshot = async (p: Person, redReq: string) => ({
      ledger: (await db.seed(`select count(*)::int n, coalesce(sum(days),0)::float8 s from comp_day_ledger where employee_id = '${p.employeeId}'`)).rows[0],
      req: (await db.seed(`select status::text, comp_day_ledger_id from recovery_credit_requests where id = '${redReq}'`)).rows[0],
      appr: (await db.seed(`select decision::text d from approvals where entity_type = 'recovery_credit' and entity_id = '${redReq}'`)).rows[0].d,
    });
    // after the sweep
    const s = await mk(true);
    const preSnap = await snapshot(s.p, s.redReq);
    expect(preSnap.ledger).toEqual({ n: 3, s: 25 });
    const attempt = db.asUserCommit(hr.userId, async (q) => q("select decide_recovery_credit_request($1, 'approved', 'checked with the lead', null)", [s.redReq]));
    if (before) {
      await attempt; // pinned behaviour: the second deduction is posted
      const post = await snapshot(s.p, s.redReq);
      note("c2b_swept_decision", { ledgerAfterDecision: post.ledger.s, rows: post.ledger.n });
      expect(post.ledger.s).toBe(24);
    } else {
      await expect(attempt).rejects.toThrow(/already expired and was deducted/);
      expect(await snapshot(s.p, s.redReq)).toEqual(preSnap); // no partial write: ledger, request and approval untouched, still pending / reviewable
      expect(preSnap.req.status).toBe("submitted");
      expect(preSnap.appr).toBe("pending");
      const msg = (await db.seed(`select recovery_request_blocker('${s.redReq}') b`)).rows[0].b as string;
      expect(msg).toMatch(/already expired and was deducted/);
      expect(msg).toMatch(/second time/);
      expect(msg).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/); // HR-readable: no ids
      note("c2b_swept_decision", { ledgerAfterDecision: (await snapshot(s.p, s.redReq)).ledger.s, rows: (await snapshot(s.p, s.redReq)).ledger.n });
      extra += 1;
    }
    // before the sweep the reduction is approved normally (nothing swept)
    const u = await mk(false);
    await asCommit(hr, "select decide_recovery_credit_request($1, 'approved', 'checked with the lead', null)", [u.redReq]);
    expect(await sum(u.p)).toBe(25);
    expect((await db.seed(`select status::text s from recovery_credit_requests where id = '${u.redReq}'`)).rows[0].s).toBe("approved");
    if (!before) extra += 1;
  });

  it("the extra scenarios ran (no silent skip)", () => {
    expect(extra).toBe(before ? 0 : 11);
  });

  it("expected figures", () => {
    const E = (k: string) => results[k]!;
    if (before) {
      // DEFECTS on the pinned SQL (PostgreSQL stored rows). The sweep in this block runs the CURRENT TypeScript replay, so only SQL figures are asserted here; the pinned TypeScript replay gave the
      // same figures on the same rows (captured before the fix, PARITY_ALL, in NOTES-led3.md).
      expect(E("c1_b_reversed_first")).toMatchObject({ ledger: 25, sqlSpendable: 24, sqlLapsed: 1, sqlReview: 1, independentViolations: 1 });
      expect(E("c1_r_cancelled_first")).toMatchObject({ ledger: 25, sqlSpendable: 25, sqlLapsed: 0 });
      expect(E("c2a_active_identical_timestamps")).toMatchObject({ spendBeforeExpiry: 24.5, sqlSpendable: 24, sqlLapsed: 0.5 });
      expect(E("c2a_active_reissue_1ms_later")).toMatchObject({ spendBeforeExpiry: 24.5, sqlSpendable: 24.5, sqlLapsed: 0 });
      expect(E("c2a_zero_open_identical_timestamps")).toMatchObject({ sqlLapsed: 0.5 });
      expect(E("c2b_swept_decision")).toMatchObject({ ledgerAfterDecision: 24 });
      return;
    }
    expect(E("c1_b_reversed_first")).toMatchObject({ independentViolations: 0, ledger: 25, sqlSpendable: 25, tsSpendable: 25, tsDebit: 0, debit: 0, sqlLapsed: 0, after: 25, retry: 0, afterRetry: 25, spendAfter: 25 });
    expect(E("c1_r_cancelled_first")).toMatchObject({ ledger: 25, sqlSpendable: 25, tsSpendable: 25, tsDebit: 0, debit: 0, sqlLapsed: 0, after: 25, retry: 0, afterRetry: 25, spendAfter: 25 });
    expect(E("c1_b_reversed_first_X1")).toEqual(E("c1_r_cancelled_first_X1")); // the same figures on the same date (18 Dec)
    expect(E("c1_b_reversed_first_X1")).toEqual({ spendable: 25, ledger: 25 });
    expect(Object.keys(results)).toHaveLength(14); // every scenario produced a stored result
  });
});
