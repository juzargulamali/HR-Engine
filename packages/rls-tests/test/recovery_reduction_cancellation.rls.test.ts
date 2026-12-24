import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";
import { computeCompDayExpiry, replayCompDayLedger, type CompDayLedgerEntryLike } from "../../domain/src/compDayExpiry";

// Fix: 20270123000700_recovery_reduction_cancellation_settlement.sql (closeout item 1). A reversal of a SPENT earning (HR reduces a Recovery window) leaves a debt; the later
// cancellation of the redemption must pay that debt ONCE, not revive the voided credit and let the sweep expire it again. Every ledger row is produced by the genuine functions
// (recovery_post_window_ledger for the earn and the reduction, decide_leave_approval for the redemption, cancel_leave_request for the cancellation) and only RE-TIMED afterwards
// (created_at), so the scenario sits on the calendar of the brief. BEFORE = every migration before the fix (documents the defect), AFTER = all migrations.
// Timeline (X = the day E expires): X-3 redeem, X-2 reduce, then cancel at X-1 (before expiry) or X+1 (after expiry); a sweep may run on X (an intervening sweep).
const FIX = "20270123000700_recovery_reduction_cancellation_settlement.sql"; // BEFORE = pinned up to row 74; the row 76 migration changes only the active-half case (see the AFTER expectation below)

type Variant = "control" | "zero" | "half";
type Step = { kind: "sweep" | "cancel" | "none"; on: number };

describe.each([
  { label: "BEFORE the fix", before: true },
  { label: "AFTER the fix", before: false },
])("recovery reduction then cancellation ($label)", ({ before }) => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const { newPerson } = fx;
  let hr: Person;
  let workflowId = "";
  let policyId = "";
  const results: Record<string, Record<string, number>> = {};

  beforeAll(async () => {
    if (before) await db.setupBefore(FIX);
    else await db.setup();
    await fx.setupDatabase();
    hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    const ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
    policyId = randomUUID();
    await db.seed(`
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${policyId}', 'AE', 'leave_rules', 301, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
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
  // Run one real step, then re-time every row it created to the scenario date.
  async function stamp(p: Person, date: string, run: () => Promise<unknown>) {
    const known = (await db.seed(`select id from comp_day_ledger where employee_id = '${p.employeeId}'`)).rows.map((r) => `'${r.id}'`);
    await run();
    await db.seed(`with fresh as (select id, created_at from comp_day_ledger where employee_id = '${p.employeeId}' ${known.length ? `and id not in (${known.join(",")})` : ""}),
      base as (select min(created_at) m from fresh)
      update comp_day_ledger l set created_at = '${noon(date)}'::timestamptz + (f.created_at - (select m from base)) from fresh f where l.id = f.id`);
  }

  async function build(variant: Variant, opts: { cancelOn: number | null; sweepOn?: number | null; reduceTo?: "zero" | "half" }) {
    const X = await dubai(10);
    const p = await newPerson(COMPANY_AE, "AE");
    const day = async (off: number) => dubai(10 + off);
    const periodId = randomUUID();
    const windowId = randomUUID();
    const earnReq = randomUUID();
    const sessionId = randomUUID();
    const segId = randomUUID();
    await db.seed(`
      begin;
      select set_config('recovery.defer', 'on', true);
      insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${sessionId}', '${p.employeeId}', now() - interval '170 days', now() - interval '170 days' + interval '8 hours', 'closed');
      insert into attendance_segments (id, session_id, employee_id, work_mode, segment_start, segment_end) values ('${segId}', '${sessionId}', '${p.employeeId}', 'office', now() - interval '170 days', now() - interval '170 days' + interval '8 hours');
      select set_config('recovery.defer', 'off', true);
      commit;
    `);
    await db.seed(`
      insert into recovery_periods (id, employee_id, company_id, country_code, timezone, policy_version_id, rules, started_at, last_work_end_at, has_open_session, status)
        values ('${periodId}', '${p.employeeId}', '${COMPANY_AE}', 'AE', 'Asia/Dubai', '${policyId}', '{"expiry_days":180}'::jsonb, now() - interval '170 days', now() - interval '170 days', false, 'ended');
      insert into recovery_windows (id, period_id, employee_id, company_id, window_index, window_start, window_end, starting_local_date, country_code, timezone, classification, policy_version_id, entitlement_days, band, status, closed_at)
        values ('${windowId}', '${periodId}', '${p.employeeId}', '${COMPANY_AE}', 1, now() - interval '170 days', now() - interval '169 days', (now() - interval '170 days')::date, 'AE', 'Asia/Dubai', 'rest_day', '${policyId}', 1, 'full', 'closed', now());
      insert into recovery_credit_requests (id, employee_id, work_date, event_type, proposed_days, status, created_by, recovery_window_id, window_revision_no, segment_id)
        values ('${earnReq}', '${p.employeeId}', '${X}'::date - 180, 'window', 1, 'approved', '${hr.userId}', '${windowId}', 0, '${segId}');
    `);
    // 1 Jan style opening: 25 undated, non-expiring days.
    await stamp(p, await dubai(-200), async () => {
      await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by) values ('${p.employeeId}', (now() - interval '200 days')::date, 'earned', 25, 'recovery_credit', '${hr.userId}')`);
    });
    // E: one day earned by the real window function (expiry = work date + 180 = X).
    await stamp(p, await dubai(-170), async () => {
      await db.seed(`select recovery_post_window_ledger('${earnReq}', '${hr.userId}')`);
    });
    const E = (await db.seed(`select id, expiry_date::text e from comp_day_ledger where employee_id = '${p.employeeId}' and reference_id = '${earnReq}' and entry_type = 'earned'`)).rows[0] as { id: string; e: string };
    expect(E.e).toBe(X);
    // R: the real approval, one Recovery day for a leave 25 days out.
    const requestId = randomUUID();
    const approvalId = randomUUID();
    const start = await dubai(25);
    await db.seed(`
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${requestId}', '${p.employeeId}', 'recovery', '${start}', '${start}', 1);
      insert into approvals (id, entity_type, entity_id, workflow_id, step_order, approver_id) values ('${approvalId}', 'leave_request', '${requestId}', '${workflowId}', 1, '${hr.userId}');
    `);
    await stamp(p, await day(-3), () => asCommit(hr, "select decide_leave_approval($1, 'approved', null)", [approvalId]));
    const R = (await db.seed(`select id from comp_day_ledger where employee_id = '${p.employeeId}' and entry_type = 'redeemed'`)).rows[0].id as string;
    if (variant !== "control") {
      const redReq = randomUUID();
      await db.seed(`insert into recovery_credit_requests (id, employee_id, work_date, event_type, proposed_days, status, created_by, recovery_window_id, window_revision_no, segment_id, adjusts_request_id, consumption_ack_at, consumption_ack_by, consumption_ack_note)
        values ('${redReq}', '${p.employeeId}', '${X}'::date - 180, 'window_reduction', ${variant === "zero" ? 1 : 0.5}, 'approved', '${hr.userId}', '${windowId}', 1, '${segId}', '${earnReq}', now(), '${hr.userId}', 'acknowledged in the test')`);
      await stamp(p, await day(-2), async () => {
        await db.seed(`select recovery_post_window_ledger('${redReq}', '${hr.userId}')`);
      });
    }
    const out: Record<string, number> = {};
    if (opts.sweepOn !== undefined && opts.sweepOn !== null) {
      const d = await day(opts.sweepOn);
      out.sweepMid = (await sweep(p, d)).reduce((a, b) => a + b, 0);
    }
    if (opts.cancelOn !== null) {
      // HR Batch 1 round 2 (owner answer 14): the employee asks and the manager approves; the refund is posted by that approval and re-timed as before.
      await stamp(p, await day(opts.cancelOn), () => cancelLeaveWithApproval(db, p.userId, requestId, { fixtureManager: true }));
      expect((await db.seed(`select status from leave_requests where id = '${requestId}'`)).rows[0].status).toBe("cancelled");
    }
    return { p, X, E: E.id, R, day, requestId, out };
  }

  // The figures the brief tabulates: spendable before expiry, on the expiry day (X), the day after (X+1), the sweep's proposed debit, the stored result after it, a retry.
  async function measure(s: Awaited<ReturnType<typeof build>>, includeMid = false) {
    const { p, day } = s;
    const o: Record<string, number> = { ...s.out };
    const at = async (off: number) => replayRow(p, await day(off));
    o.spendBefore = (await at(-1)).s;
    o.spendOnX = (await at(0)).s;
    const d1 = await day(1);
    const sqlRow = await replayRow(p, d1);
    o.sqlLapsedX1 = sqlRow.l;
    const ts = replayCompDayLedger(await entries(p), d1);
    // SQL (comp_day_replay) and TypeScript (replayCompDayLedger) give the same three figures on the same stored rows, before and after the sweep.
    if (!before || process.env.PARITY_ALL) expect({ s: ts.spendable, l: ts.lapsedUnswept, r: ts.reviewNeeded }).toEqual({ s: sqlRow.s, l: sqlRow.l, r: sqlRow.r });
    o.tsSpendX1 = ts.spendable;
    o.tsReview = ts.reviewNeeded;
    o.tsLapsedX1 = ts.lapsedUnswept;
    o.debit = (await sweep(p, d1)).reduce((a, b) => a + b, 0);
    o.remaining = await sum(p);
    o.spendAfter = (await replayRow(p, d1)).s;
    o.retry = (await sweep(p, d1)).reduce((a, b) => a + b, 0);
    o.remainingAfterRetry = await sum(p);
    const post = await replayRow(p, d1);
    const tsPost = replayCompDayLedger(await entries(p), d1);
    if (!before || process.env.PARITY_ALL) expect({ s: tsPost.spendable, l: tsPost.lapsedUnswept, r: tsPost.reviewNeeded }).toEqual({ s: post.s, l: post.l, r: post.r });
    o.review = post.r;
    void includeMid;
    return o;
  }

  const SCENARIOS: Array<{ key: string; variant: Variant; cancelOn: number | null; sweepOn?: number }> = [
    { key: "control_cancel_before", variant: "control", cancelOn: -1 },
    { key: "zero_cancel_before", variant: "zero", cancelOn: -1 },
    { key: "half_cancel_before", variant: "half", cancelOn: -1 },
    { key: "control_cancel_after", variant: "control", cancelOn: 1 },
    { key: "zero_cancel_after", variant: "zero", cancelOn: 1 },
    { key: "half_cancel_after", variant: "half", cancelOn: 1 },
    { key: "zero_sweep_between", variant: "zero", cancelOn: 1, sweepOn: 0 },
    { key: "half_sweep_between", variant: "half", cancelOn: 1, sweepOn: 0 },
    { key: "zero_keep_active", variant: "zero", cancelOn: null },
    { key: "half_keep_active", variant: "half", cancelOn: null },
  ];

  for (const sc of SCENARIOS) {
    it(`scenario ${sc.key}: real functions, stored results`, async () => {
      const s = await build(sc.variant, { cancelOn: sc.cancelOn, sweepOn: sc.sweepOn ?? null });
      const o = await measure(s);
      results[sc.key] = o;
      if (process.env.DUMP) console.log(JSON.stringify((await entries(s.p)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).map((e) => [e.entryType, e.days, e.createdAt, e.txnDate, e.expiryDate, e.id.slice(0, 4), e.reversalOfId?.slice(0, 4)])));
      // eslint-disable-next-line no-console
      console.log(`RESULT ${before ? "BEFORE" : "AFTER"} ${sc.key} ${JSON.stringify(o)}`);
      if (!before) {
        // a retry adds nothing, and the sweep's proposed debit equals what the SQL twin reports as lapsed and unswept
        expect(o.retry).toBe(0);
        expect(o.debit).toBe(o.sqlLapsedX1);
        expect(o.remainingAfterRetry).toBe(o.remaining);
      }
    });
  }

  let extra = 0;
  const raw = async (p: Person, entryType: string, days: number, at: string, o: { expiry?: string; ref?: string; rev?: string; txn?: string; refType?: string } = {}) =>
    (await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, reversal_of_id, created_by, created_at)
      values ('${p.employeeId}', '${o.txn ?? at}', '${entryType}', ${days}, ${entryType === "earned" ? "'recovery_credit'" : "null"}, ${o.expiry ? `'${o.expiry}'` : "null"}, ${o.refType ? `'${o.refType}'` : "null"}, ${o.ref ? `'${o.ref}'` : "null"}, ${o.rev ? `'${o.rev}'` : "null"}, '${hr.userId}', '${noon(at)}') returning id`)).rows[0].id as string;
  const parity = async (p: Person, asOf: string) => {
    const sql = await replayRow(p, asOf);
    const ts = replayCompDayLedger(await entries(p), asOf);
    expect({ s: ts.spendable, l: ts.lapsedUnswept, r: ts.reviewNeeded }).toEqual({ s: sql.s, l: sql.l, r: sql.r });
    return sql;
  };

  it("a later credit that absorbed part of the debt is refunded when the redemption is cancelled (own expiry kept), SQL = TypeScript", async () => {
    if (before) return;
    const p = await newPerson(COMPANY_AE, "AE");
    const X = await dubai(10);
    const d = async (o: number) => dubai(10 + o);
    await raw(p, "earned", 25, await d(-200));
    const E = await raw(p, "earned", 1, await d(-170), { expiry: X });
    const R = await raw(p, "redeemed", -1, await d(-3), { txn: await dubai(25) });
    await raw(p, "reversal", -1, await d(-2), { rev: E });
    const L = await raw(p, "earned", 1, await d(-1), { expiry: await dubai(200) }); // posted after the reduction: absorbs the debt
    expect((await parity(p, X)).s).toBe(25);
    await raw(p, "reversal", 1, await d(0), { rev: R });
    const after = await parity(p, await d(1));
    expect(after).toMatchObject({ s: 26, l: 0, r: 0 });
    expect(computeCompDayExpiry(await entries(p), await d(1))).toEqual([]);
    const lots = replayCompDayLedger(await entries(p), await d(1)).lots;
    expect(lots.find((l) => l.id === L)).toMatchObject({ remaining: 1, expiryDate: await dubai(200) });
    expect(lots.find((l) => l.id === E)?.remaining).toBe(0);
    extra += 1;
  });

  it("provenance unknown: the affected credit is skipped by the sweep (review_needed), another employee is processed normally", async () => {
    if (before) return;
    const a = await newPerson(COMPANY_AE, "AE");
    const b = await newPerson(COMPANY_AE, "AE");
    for (const p of [a, b]) {
      await raw(p, "earned", 1, await dubai(-40), { expiry: await dubai(-10) });
      await raw(p, "earned", 2, await dubai(-39), { expiry: await dubai(-9) });
    }
    // Employee A: a spend decided when nothing was spendable (placed on a lapsed credit, flagged). Employee B: nothing odd.
    await raw(a, "redeemed", -1, await dubai(-5), { txn: await dubai(20) });
    const today = await dubai(0);
    const ra = await parity(a, today);
    expect(ra.r).toBeGreaterThan(0);
    expect(computeCompDayExpiry(await entries(a), today).reduce((x, y) => x + y.expiredDays, 0)).toBe(2); // only the credit the spend did not touch
    expect(computeCompDayExpiry(await entries(b), today).reduce((x, y) => x + y.expiredDays, 0)).toBe(3);
    expect((await parity(b, today)).l).toBe(3);
    extra += 1;
  });

  it("the extra scenarios ran (no silent skip)", () => {
    expect(extra).toBe(before ? 0 : 2);
  });

  it("expected figures", () => {
    const r = results;
    const E = (key: string) => r[key]!;
    if (before) {
      // DEFECT (stored result, old SQL twin; the pinned TypeScript gave the same figures, see NOTES-led2): lapsed-unswept 1 / 1.5 instead of 0 / 0.5, spendable 24 instead of 25.
      expect(E("control_cancel_before")).toMatchObject({ sqlLapsedX1: 1, spendOnX: 25 });
      expect(E("zero_cancel_before")).toMatchObject({ sqlLapsedX1: 1, spendOnX: 24 });
      expect(E("half_cancel_before")).toMatchObject({ sqlLapsedX1: 1.5, spendOnX: 24 });
      // (the intervening-sweep case is not asserted here any more: its sweep uses the TypeScript replay, which now carries the row 76 rule while this block runs the pre-row-69 SQL)
      return;
    }
    // AFTER: control 1 / 25, zero 0 / 25, half 0.5 / 25; spendable before expiry 26 (control: the restored day), 25, 25.5.
    expect(E("control_cancel_before")).toMatchObject({ debit: 1, remaining: 25, spendBefore: 26, spendOnX: 25, spendAfter: 25 });
    expect(E("zero_cancel_before")).toMatchObject({ debit: 0, remaining: 25, spendBefore: 25, spendOnX: 25, spendAfter: 25 });
    expect(E("half_cancel_before")).toMatchObject({ debit: 0.5, remaining: 25, spendBefore: 25.5, spendOnX: 25, spendAfter: 25 });
    // cancellation AFTER expiry
    expect(E("control_cancel_after")).toMatchObject({ debit: 1, remaining: 25, spendAfter: 25 });
    expect(E("zero_cancel_after")).toMatchObject({ debit: 0, remaining: 25, spendAfter: 25 });
    expect(E("half_cancel_after")).toMatchObject({ debit: 0.5, remaining: 25, spendAfter: 25 });
    // an intervening sweep on X: zero posts nothing; half: while R is still ACTIVE the re-issued half is the half R spent, so the sweep on X posts nothing (row 76; row 75 posted 0.5 then and
    // nothing after the cancellation); the later cancellation returns that half to its credit, whose original expiry has passed, so it expires ONCE (0.5) on the next sweep. Total 0.5 either way.
    expect(E("zero_sweep_between")).toMatchObject({ sweepMid: 0, debit: 0, remaining: 25, spendAfter: 25 });
    expect(E("half_sweep_between")).toMatchObject({ sweepMid: 0, debit: 0.5, remaining: 25, spendAfter: 25 });
    // the leave stays ACTIVE: the employee still owes the reduced day, never an expiry of the voided credit. Row 76: the re-issued half of the reduction is the half R already spent, so it does not
    // expire (24.5 before AND after the expiry day, in both timestamp orders; see recovery_debt_chain.rls.test.ts).
    expect(E("zero_keep_active")).toMatchObject({ debit: 0, remaining: 24, spendBefore: 24, spendAfter: 24 });
    expect(E("half_keep_active")).toMatchObject({ debit: 0, remaining: 24.5, spendBefore: 24.5, spendOnX: 24.5, spendAfter: 24.5 });
    // the undated 25 survives every cancelled case (remaining 25 includes it) and no case leaves a review flag once settled
    for (const k of ["control_cancel_before", "zero_cancel_before", "half_cancel_before", "control_cancel_after", "zero_cancel_after", "half_cancel_after", "zero_sweep_between", "half_sweep_between"]) {
      expect(E(k).remaining).toBe(25);
      expect(E(k).review).toBe(0);
    }
    expect(Object.keys(results)).toHaveLength(SCENARIOS.length); // every scenario produced a stored result (no silent skip)
  });
});
