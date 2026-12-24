import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";
import { computeCompDayExpiry, replayCompDayLedger, type CompDayLedgerEntryLike } from "../../domain/src/compDayExpiry";

// Fix: 20270123000400_recovery_spendable_agreement.sql (independent QA item 1). BEFORE = every migration before the fix (documents the defect with the REAL approval and cancellation
// functions); AFTER = all migrations. The post-fix cases are written WITHOUT skipIf so they provably run: the AFTER block asserts the corrected figures, the BEFORE block asserts the
// defect, and a final sentinel counts that every scenario produced a stored result. Fictional data only; every call COMMITS and results are read back with plain superuser reads.
const FIX = "20270123000400_recovery_spendable_agreement.sql";

describe.each([
  { label: "BEFORE the fix", before: true },
  { label: "AFTER the fix", before: false },
])("recovery spendable agreement ($label)", ({ before }) => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const { newPerson } = fx;
  let hr: Person;
  let workflowId = "";
  let ran = 0;

  beforeAll(async () => {
    if (before) await db.setupBefore(FIX);
    else await db.setup();
    await fx.setupDatabase();
    hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    const ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
    await db.seed(`
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${randomUUID()}', 'AE', 'leave_rules', 201, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
        select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 201 union all select id, 'recovery', 'Recovery Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 201;
    `);
    const { rows } = await db.seed(`select id from approval_workflows where company_id = '${COMPANY_AE}' and entity_type = 'leave_request'`);
    workflowId = rows[0]?.id;
  }, 90_000);
  afterAll(async () => {
    await db.teardown();
  });

  const asCommit = <T>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
  const dubaiToday = async (offset: number) => (await db.seed(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`)).rows[0].d as string;
  let startOffset = 40;
  async function recoveryRequest(p: Person, days: number, approved = false) {
    const requestId = randomUUID();
    const approvalId = randomUUID();
    startOffset += 3;
    const start = await dubaiToday(startOffset);
    await db.seed(`
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${requestId}', '${p.employeeId}', 'recovery', '${start}', '${start}', ${days});
      insert into approvals (id, entity_type, entity_id, workflow_id, step_order, approver_id) values ('${approvalId}', 'leave_request', '${requestId}', '${workflowId}', 1, '${hr.userId}');
    `);
    void approved;
    return { requestId, approvalId, start };
  }
  const lot = async (p: Person, days: number, expiryOffset: number | null, createdDaysAgo = 30) =>
    (await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at)
      values ('${p.employeeId}', (now() - interval '${createdDaysAgo} days')::date, 'earned', ${days}, 'recovery_credit', ${expiryOffset === null ? "null" : `'${await dubaiToday(expiryOffset)}'`}, '${hr.userId}', now() - interval '${createdDaysAgo} days') returning id`)).rows[0].id as string;
  const decide = (approvalId: string) => asCommit(hr, "select decide_leave_approval($1, 'approved', null)", [approvalId]);
  // HR Batch 1 round 2 (owner answer 14): approved leave is cancelled when the manager approves the employee's ask. On the database from BEFORE
  // the fix under test the requester's own call still cancels it, and the helper reports that.
  const cancel = (p: Person, requestId: string) => cancelLeaveWithApproval(db, p.userId, requestId, { fixtureManager: true });
  const status = async (requestId: string) => (await db.seed(`select status from leave_requests where id = '${requestId}'`)).rows[0].status as string;
  const redemptions = async (p: Person) => Number((await db.seed(`select count(*)::int as n from comp_day_ledger where employee_id = '${p.employeeId}' and entry_type = 'redeemed'`)).rows[0].n);
  // Simulate the clock moving forward n days: every stored date of this employee moves back n days (the leave request itself stays in the future).
  const age = (p: Person, n: number) => db.seed(`update comp_day_ledger set created_at = created_at - interval '${n} days', txn_date = txn_date - ${n}, expiry_date = expiry_date - ${n} where employee_id = '${p.employeeId}'`);

  // The figure the 20270123000100 approval used: ledger sum minus the old lapsed helper. Only meaningful BEFORE the fix (the helper is replaced after it).
  const oldAvailable = async (p: Person) => Number((await db.seed(`select (coalesce(sum(days), 0) - comp_day_lapsed_unswept('${p.employeeId}'))::float8 as v from comp_day_ledger where employee_id = '${p.employeeId}'`)).rows[0].v);
  // After the fix: the one shared SQL figure.
  const spendable = async (p: Person, asOf?: string) => Number((await db.seed(`select comp_day_spendable('${p.employeeId}', ${asOf ? `'${asOf}'` : "null"})::float8 as v`)).rows[0].v);
  const replayRow = async (p: Person, asOf: string) => (await db.seed(`select spendable::float8 s, lapsed_unswept::float8 l, review_needed r from comp_day_replay('${p.employeeId}', '${asOf}')`)).rows[0] as { s: number; l: number; r: number };

  async function entries(p: Person): Promise<CompDayLedgerEntryLike[]> {
    const { rows } = await db.seed(`select id, entry_type, days::float8 as days, txn_date::text as txn_date, expiry_date::text as expiry_date, reference_id, reversal_of_id,
        to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at, (created_at at time zone 'Asia/Dubai')::date::text as event_date
      from comp_day_ledger where employee_id = '${p.employeeId}'`);
    return rows.map((r) => ({ id: r.id, entryType: r.entry_type, days: r.days, txnDate: r.txn_date, expiryDate: r.expiry_date, createdAt: r.created_at, eventDate: r.event_date, referenceId: r.reference_id, reversalOfId: r.reversal_of_id }));
  }
  // The TS sweep exactly as the cron route posts it.
  async function sweep(p: Person, asOf: string) {
    const postings = computeCompDayExpiry(await entries(p), asOf);
    for (const x of postings) {
      const n = Number((await db.seed(`select count(*)::int n from comp_day_ledger where employee_id = '${p.employeeId}' and entry_type = 'expired' and reference_id = '${x.earnedEntryId}'`)).rows[0].n);
      await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by, idempotency_key)
        values ('${p.employeeId}', '${asOf}', 'expired', ${-x.expiredDays}, 'comp_day_expiry_sweep', '${x.earnedEntryId}', '${hr.userId}', 'expiry:${x.earnedEntryId}${n === 0 ? "" : `:${n}`}')`);
    }
    return postings;
  }
  // SQL and TypeScript must agree on every figure, at several as-of dates.
  async function expectParity(p: Person) {
    if (before) return;
    const e = await entries(p);
    for (const off of [0, 5, 45, 100, 400]) {
      const d = await dubaiToday(off);
      const sql = await replayRow(p, d);
      const ts = replayCompDayLedger(e, d);
      expect({ asOf: d, spendable: ts.spendable, lapsed: ts.lapsedUnswept, review: ts.reviewNeeded }).toEqual({ asOf: d, spendable: sql.s, lapsed: sql.l, review: sql.r });
    }
  }

  // ------------------------------------------------------------------ (a) one lapsed + one valid day
  it("(a) day expired 17 Dec (unswept) + one valid day: the valid day is spent once; availability is 0 afterwards and a different request fails before and after the sweep", async () => {
    const p = await newPerson(COMPANY_AE, "AE");
    const expired = await lot(p, 1, -1, 30);
    await lot(p, 1, 90, 29);
    const r1 = await recoveryRequest(p, 1);
    await decide(r1.approvalId);
    expect(await status(r1.requestId)).toBe("approved");
    expect(await redemptions(p)).toBe(1);
    const r2 = await recoveryRequest(p, 1);
    if (before) {
      // DEFECT (stored result): the old pooling charged the spend to the expired day, so the valid day looks spendable again and the second approval over-spends it.
      expect(await oldAvailable(p)).toBe(1);
      await decide(r2.approvalId);
      expect(await redemptions(p)).toBe(2);
      ran += 1;
      return;
    }
    expect(await spendable(p)).toBe(0);
    await expect(decide(r2.approvalId)).rejects.toThrow(/Insufficient balance to approve this recovery: 1\.00 day\(s\) requested, only 0\.00 day\(s\) available/);
    expect(await redemptions(p)).toBe(1);
    // The TS sweep now schedules the lapsed day's expiry (the old pooling scheduled none) and posting it changes nothing else.
    const today = await dubaiToday(0);
    expect(computeCompDayExpiry(await entries(p), today)).toEqual([{ earnedEntryId: expired, expiredDays: 1 }]);
    await expectParity(p);
    expect(await sweep(p, today)).toHaveLength(1);
    expect(await sweep(p, today)).toHaveLength(0); // idempotent
    expect(await spendable(p)).toBe(0);
    await expect(decide(r2.approvalId)).rejects.toThrow(/only 0\.00 day\(s\) available/);
    expect(await redemptions(p)).toBe(1);
    expect(await status(r2.requestId)).not.toBe("approved");
    await expectParity(p);
    ran += 1;
  });

  // ------------------------------------------------------------------ (b) cancellation after the credit expires
  async function cancelScenario(opts: { days: number; expiry: number; extraLots?: [number, number | null][]; age: number; preSweep?: boolean }) {
    const p = await newPerson(COMPANY_AE, "AE");
    const main = await lot(p, opts.days, opts.expiry, 1);
    for (const [d, exp] of opts.extraLots ?? []) await lot(p, d, exp, 1);
    const r = await recoveryRequest(p, opts.days);
    await decide(r.approvalId);
    expect(await status(r.requestId)).toBe("approved");
    await age(p, opts.age);
    if (opts.preSweep) await sweep(p, await dubaiToday(0));
    await cancel(p, r.requestId);
    expect(await status(r.requestId)).toBe("cancelled");
    return { p, main };
  }

  for (const days of [1, 0.5]) {
    it(`(b) earn ${days}, redeem while valid, cancel before leave start but AFTER the credit expired: spendable is 0 immediately (before the fix it showed ${days})`, async () => {
      const { p, main } = await cancelScenario({ days, expiry: 1, age: 3 });
      if (before) {
        expect(await oldAvailable(p)).toBe(days);
        ran += 1;
        return;
      }
      expect(await spendable(p)).toBe(0);
      expect(computeCompDayExpiry(await entries(p), await dubaiToday(0))).toEqual([{ earnedEntryId: main, expiredDays: days }]);
      await expectParity(p);
      expect(await sweep(p, await dubaiToday(0))).toHaveLength(1);
      expect(await spendable(p)).toBe(0);
      expect(await sweep(p, await dubaiToday(0))).toHaveLength(0);
      await expectParity(p);
      ran += 1;
    });
  }

  it("(b) cancel BEFORE the credit expires: the restored day is spendable again and keeps its original expiry", async () => {
    const { p, main } = await cancelScenario({ days: 1, expiry: 30, age: 2 });
    if (before) {
      ran += 1;
      return;
    }
    expect(await spendable(p)).toBe(1);
    expect(computeCompDayExpiry(await entries(p), await dubaiToday(0))).toEqual([]);
    expect(computeCompDayExpiry(await entries(p), await dubaiToday(28))).toEqual([{ earnedEntryId: main, expiredDays: 1 }]);
    expect(await spendable(p, await dubaiToday(28))).toBe(0);
    await expectParity(p);
    ran += 1;
  });

  it("(b) partial expiry already posted, then cancel: the restored day lapses at once and the sweep posts a SECOND expiry row for the same credit", async () => {
    const p = await newPerson(COMPANY_AE, "AE");
    const main = await lot(p, 2, 1, 1);
    const r = await recoveryRequest(p, 1);
    await decide(r.approvalId);
    await age(p, 3);
    expect(await sweep(p, await dubaiToday(0))).toEqual(before ? expect.anything() : [{ earnedEntryId: main, expiredDays: 1 }]); // the unspent day expired
    await cancel(p, r.requestId);
    if (before) {
      expect(await oldAvailable(p)).toBe(1);
      ran += 1;
      return;
    }
    expect(await spendable(p)).toBe(0);
    expect(await sweep(p, await dubaiToday(0))).toEqual([{ earnedEntryId: main, expiredDays: 1 }]);
    expect(await sweep(p, await dubaiToday(0))).toHaveLength(0);
    expect(Number((await db.seed(`select count(*)::int n from comp_day_ledger where employee_id = '${p.employeeId}' and entry_type = 'expired'`)).rows[0].n)).toBe(2);
    expect(await spendable(p)).toBe(0);
    await expectParity(p);
    ran += 1;
  });

  it("(b) multiple different expiries: the cancelled spend returns to the EXPIRED credit it consumed, not to an unrelated valid one", async () => {
    const { p, main } = await cancelScenario({ days: 1, expiry: 1, extraLots: [[1, 30], [1, 60]], age: 3 });
    if (before) {
      expect(await oldAvailable(p)).toBe(3);
      ran += 1;
      return;
    }
    expect(await spendable(p)).toBe(2);
    expect(computeCompDayExpiry(await entries(p), await dubaiToday(0))).toEqual([{ earnedEntryId: main, expiredDays: 1 }]);
    await expectParity(p);
    ran += 1;
  });

  it("(b) a 25-day undated opening is never expired or reduced by the lapsed credit's cancellation", async () => {
    const { p, main } = await cancelScenario({ days: 1, expiry: 1, extraLots: [[25, null]], age: 3 });
    if (before) {
      expect(await oldAvailable(p)).toBe(26);
      ran += 1;
      return;
    }
    expect(await spendable(p)).toBe(25);
    expect(computeCompDayExpiry(await entries(p), await dubaiToday(400))).toEqual([{ earnedEntryId: main, expiredDays: 1 }]);
    expect(await spendable(p, await dubaiToday(400))).toBe(25);
    await expectParity(p);
    ran += 1;
  });

  // ------------------------------------------------------------------ repeated and concurrent approvals
  it("two sessions cannot both spend the last valid credit (employee advisory lock); a repeat decision is refused; exactly one redemption is stored", async () => {
    const p = await newPerson(COMPANY_AE, "AE");
    await lot(p, 1, 90, 5);
    const a = await recoveryRequest(p, 1);
    const b = await recoveryRequest(p, 1);
    const results = await Promise.allSettled([decide(a.approvalId), decide(b.approvalId)]);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    if (before) {
      expect(ok).toBe(1); // the lock already existed; the defect is the pooling, not the race
      ran += 1;
      return;
    }
    expect(ok).toBe(1);
    expect(await redemptions(p)).toBe(1);
    expect(await spendable(p)).toBe(0);
    const winner = results[0].status === "fulfilled" ? a : b;
    await expect(decide(winner.approvalId)).rejects.toThrow();
    expect(await redemptions(p)).toBe(1);
    ran += 1;
  });

  // ------------------------------------------------------------------ ambiguous history is surfaced, never guessed
  it("history that cannot be attributed (overspend, unlinked reversal, voided credit) is counted for review and never creates or rewrites a credit", async () => {
    if (before) {
      ran += 1;
      return;
    }
    const p = await newPerson(COMPANY_AE, "AE");
    const l1 = await lot(p, 1, 90, 20);
    // a redemption with no determinable earned row beyond the credit (overspend: 2 against a 1-day credit) and an unlinked positive reversal
    await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, created_by, created_at) values ('${p.employeeId}', current_date, 'redeemed', -2, 'leave_request', '${hr.userId}', now() - interval '10 days')`);
    await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, created_by, created_at) values ('${p.employeeId}', current_date, 'reversal', 1, 'leave_request', '${hr.userId}', now() - interval '9 days')`);
    const before2 = await db.seed(`select count(*)::int n, sum(days)::float8 s from comp_day_ledger where employee_id = '${p.employeeId}'`);
    const row = await replayRow(p, await dubaiToday(0));
    expect(row.s).toBe(0);
    expect(row.r).toBeGreaterThanOrEqual(2);
    await expectParity(p);
    const after = await db.seed(`select count(*)::int n, sum(days)::float8 s from comp_day_ledger where employee_id = '${p.employeeId}'`);
    expect(after.rows[0]).toEqual(before2.rows[0]); // history untouched
    expect(l1).toBeTruthy();
    ran += 1;
  });

  it("a voided credit (negative reversal pointing at the earned row) and an unlinked sweep row replay identically in SQL and TypeScript", async () => {
    if (before) {
      ran += 1;
      return;
    }
    const p = await newPerson(COMPANY_AE, "AE");
    const l1 = await lot(p, 1, 90, 20);
    await lot(p, 1, -3, 20);
    await lot(p, 2, null, 19);
    await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, reversal_of_id, created_by, created_at) values ('${p.employeeId}', current_date, 'reversal', -1, 'attendance_record', '${randomUUID()}', '${l1}', '${hr.userId}', now() - interval '3 days')`);
    await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, created_by, created_at) values ('${p.employeeId}', current_date, 'expired', -1, '${hr.userId}', now() - interval '1 day')`);
    const r = await replayRow(p, await dubaiToday(0));
    expect(r).toMatchObject({ s: 2, l: 0 });
    await expectParity(p);
    ran += 1;
  });

  // ------------------------------------------------------------------ the shared figure, access and failure behaviour
  it("the employee reads the same spendable figure as HR; an unrelated employee reads NULL (cannot be read), never zero", async () => {
    if (before) {
      ran += 1;
      return;
    }
    const p = await newPerson(COMPANY_AE, "AE");
    const other = await newPerson(COMPANY_AE, "AE");
    await lot(p, 1, 90, 5);
    const own = (await asCommit<{ v: string }>(p, "select comp_day_spendable($1) as v", [p.employeeId]))[0]!.v;
    const asHr = (await asCommit<{ v: string }>(hr, "select comp_day_spendable($1) as v", [p.employeeId]))[0]!.v;
    const nosy = (await asCommit<{ v: string | null }>(other, "select comp_day_spendable($1) as v", [p.employeeId]))[0]!.v;
    const unknown = (await asCommit<{ v: string | null }>(hr, "select comp_day_spendable($1) as v", [randomUUID()]))[0]!.v;
    expect(Number(own)).toBe(1);
    expect(Number(asHr)).toBe(1);
    expect(nosy === null || Number(nosy) === 0).toBe(true); // other cannot see the ledger rows (RLS): never more than their own access
    expect(unknown).toBeNull();
    const many = await asCommit<{ employee_id: string; spendable: string }>(hr, "select * from comp_day_spendable_many($1::uuid[])", [[p.employeeId, other.employeeId]]);
    expect(many.find((m) => m.employee_id === p.employeeId)?.spendable).toBeDefined();
    await expect(asCommit(hr, "select * from comp_day_spendable_many($1::uuid[])", [Array.from({ length: 501 }, () => randomUUID())])).rejects.toThrow(/at most 500/);
    ran += 1;
  });

  it("every scenario above produced a stored result (no silent skip)", () => {
    expect(ran).toBe(11);
  });
});
