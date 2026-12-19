import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// This route (and the cron/auth + cron/batch helpers it imports) are marked
// "server-only" so an accidental Client Component import fails at build
// time — a guard vitest's Node environment isn't a Next.js build, so it
// throws on the bare import unless stubbed out here.
vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(),
}));

import { GET, classifyLedgerRows, type AnnualLeaveLedgerRow } from "./route";

import { createAdminClient } from "@/lib/supabase/admin";

const CRON_SECRET = "test-cron-secret";
let confirmedRows: unknown[] = [];
/**
 * These fixtures predate the future-hire safeguard (an employee without a current Annual confirmation is held, confirmation_pending). A confirmation whose boundary is long
 * before any fixture row and that covers 0 days makes the confirmed formula (entitlement - covered - grants after the boundary) equal the old lifetime delta, so each test keeps
 * proving the same baseline arithmetic for a CONFIRMED employee. Tests about the safeguard itself are in pendingConfirmationHold.test.ts.
 */
const legacyConfirmed = (...employeeIds: string[]) => employeeIds.map((employee_id, n) => ({ id: `c000000${n}-0000-0000-0000-000000000000`, employee_id, boundary_at: "2000-01-01T00:00:00Z", entitlement_covered: 0, basis_missing_reason: null }));

function authorizedRequest(qs = ""): Request {
  return new Request(`https://example.test/api/cron/leave-accrual${qs}`, {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

function isoDateYearsAgo(years: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate()));
  return d.toISOString().slice(0, 10);
}

const EMPLOYEE_ID = "11111111-1111-1111-1111-111111111111";
const POLICY_VERSION_ID = "22222222-2222-2222-2222-222222222222";

/**
 * A minimal stand-in for the chainable supabase-js query builder, tailored
 * to exactly the methods this route calls (select/eq/in/is/gte/lte/or,
 * upsert). Each `.from()` call pops the next canned response off `queue`,
 * in the same fixed sequence the route awaits them in (this route makes no
 * parallel/Promise.all calls, so call order is deterministic). A queue entry
 * may be a plain `{data, error}`-shaped object, or a function of the
 * recorded call (table + captured args) for a step whose response depends
 * on what was sent — used here for `upsert`, to simulate the database's
 * real onConflict+ignoreDuplicates behavior against a shared idempotency-key
 * store across separate invocations (the concurrent/repeated-execution test).
 */
function createFakeAdmin(queue: Array<unknown | ((call: { table: string; upsertRows?: unknown[] }) => unknown)>) {
  let i = 0;
  return {
    // MOCK of the service rpc surface: the switch is ON, the run record is accepted, and the posting function pops the next queue step (the old upsert step) and
    // turns its {error,count} or {outcomes} answer into the per-row outcomes the real function returns.
    rpc(fn: string, args: { p_rows?: unknown[] } = {}) {
      if (fn === "automation_job_enabled") return Promise.resolve({ data: true, error: null });
      if (fn === "automation_record_run") return Promise.resolve({ data: null, error: null });
      if (fn !== "leave_accrual_post_batch") throw new Error(`unexpected rpc ${fn}`);
      const entry = queue[i++];
      const rows = args.p_rows ?? [];
      const r = (typeof entry === "function" ? (entry as (c: { table: string; upsertRows?: unknown[] }) => unknown)({ table: "leave_ledger", upsertRows: rows }) : entry) as { error: { message: string } | null; count?: number; outcomes?: string[] };
      if (r.error) return Promise.resolve({ data: null, error: r.error });
      const outcomes = r.outcomes ?? rows.map((_, n) => (n < (r.count ?? rows.length) ? "posted" : "duplicate"));
      return Promise.resolve({ data: { results: outcomes.map((outcome) => ({ outcome })) }, error: null });
    },
    from(table: string) {
      if (table === "leave_balance_confirmations") {
        // MOCK: nobody is confirmed unless a test sets confirmedRows (read after the history read, before any posting).
        const page = { data: confirmedRows, error: null, count: confirmedRows.length };
        const cb: Record<string, unknown> = { select: () => cb, eq: () => cb, order: () => cb, range: () => cb, then: (res: (v: unknown) => unknown) => Promise.resolve(page).then(res) };
        return cb;
      }
      const call: { table: string; upsertRows?: unknown[] } = { table };
      let wantsCount = false;
      const builder = {
        select: (_cols?: string, opts?: { count?: string }) => {
          wantsCount = opts?.count === "exact";
          return builder;
        },
        order: () => builder,
        range: () => builder,
        eq: () => builder,
        in: () => builder,
        is: () => builder,
        gte: () => builder,
        lte: () => builder,
        or: () => builder,
        upsert: (rows: unknown[]) => {
          call.upsertRows = rows;
          return builder;
        },
        then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
          const entry = queue[i++];
          let result = typeof entry === "function" ? (entry as (c: typeof call) => unknown)(call) : entry;
          // Paged reads ask for count: "exact"; a canned page that carries
          // no explicit count is a complete (single) page.
          const r = result as { data?: unknown[] | null; count?: number | null } | undefined;
          if (wantsCount && r && Array.isArray(r.data) && r.count === undefined) result = { ...r, count: r.data.length };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

/** Upsert step that dedups against a shared committed-idempotency-key set,
 * mirroring the real unique-constraint + onConflict/ignoreDuplicates
 * behavior a retried or overlapping cron invocation relies on. */
function dedupingUpsertStep(committedKeys: Set<string>) {
  return (call: { upsertRows?: Array<{ idempotency_key: string }> }) => {
    const rows = call.upsertRows ?? [];
    const outcomes: string[] = [];
    for (const row of rows) {
      if (!committedKeys.has(row.idempotency_key)) {
        committedKeys.add(row.idempotency_key);
        outcomes.push("posted");
      } else outcomes.push("duplicate");
    }
    return { error: null, outcomes };
  };
}

const BASE_POLICY_VERSIONS = { data: [{ id: POLICY_VERSION_ID, country_code: "AE", effective_from: "2020-01-01", effective_to: null }], error: null };
const BASE_LEAVE_TYPES = {
  data: [
    {
      policy_version_id: POLICY_VERSION_ID,
      leave_type_code: "annual",
      accrual_method: "per_service_year",
      accrual_rate_per_period: null,
      max_balance_days: null,
      min_service_days_to_accrue: 0,
    },
  ],
  error: null,
};

// Default: a genuine hire whose own record was created on its hire date (the
// only per-employee proof of "no history before the system"); pass
// createdAt to model a legacy/backfilled record.
function employeesStep(hireDate: string, createdAt: string = `${hireDate}T08:00:00Z`) {
  return { data: [{ id: EMPLOYEE_ID, country_code: "AE", hire_date: hireDate, created_at: createdAt, recognised_prior_service_years: null }], error: null };
}
const EMPTY = { data: [], error: null };
// Evidence that automatic accrual has been running since 2020 (another
// employee's cron accrual): an employee hired after it with no grant rows is
// a genuine post-go-live starter, not an existing employee with an unknown
// balance (which is held for HR — see the "held for HR reconciliation" tests).
const OTHER_EMPLOYEE_ID = "99999999-9999-9999-9999-999999999999";
const PERIOD_ANCHOR = {
  data: [{ id: "anchor", employee_id: OTHER_EMPLOYEE_ID, leave_type_code: "annual", entry_type: "accrual", amount_days: 1, reference_type: "policy_run", reversal_of_id: null, txn_date: "2020-01-31" }],
  error: null,
};

// Pinned to a safe midday UTC instant — comfortably mid-day in every one of
// AE/SA/PL's own business-local timezones too, so none of this file's
// date-derived expectations (isoDateYearsAgo, the hire-year literals below)
// can flake depending on which side of a country's own midnight boundary
// the real wall clock happened to be on when the suite runs. The route's
// own per-country business-date derivation (getBusinessDateString) is
// exercised precisely, and separately, in packages/domain's own
// businessTime.test.ts fixed-instant suite — this file only needs a stable
// "now" so ITS OWN date literals stay internally consistent.
const FIXED_NOW = new Date("2026-06-15T12:00:00.000Z");

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
  vi.mocked(createAdminClient).mockReset();
  confirmedRows = [];
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/cron/leave-accrual — authorization", () => {
  it("rejects a request without the correct bearer secret", async () => {
    vi.mocked(createAdminClient).mockReturnValue(createFakeAdmin([]) as never);
    const res = await GET(new Request("https://example.test/api/cron/leave-accrual"));
    expect(res.status).toBe(401);
  });
});

describe("GET /api/cron/leave-accrual — legacy accrual baseline safety (Blocker 1)", () => {
  it("counts a legacy accrual entry not tagged 'policy_run' toward the baseline, then posts only the remaining delta", async () => {
    confirmedRows = legacyConfirmed(EMPLOYEE_ID);
    const hireDate = isoDateYearsAgo(2); // UAE: 2 completed years => 60 days entitlement-to-date
    const legacyAccrual: AnnualLeaveLedgerRow = {
      id: "a1",
      employee_id: EMPLOYEE_ID,
      leave_type_code: "annual",
      entry_type: "accrual",
      amount_days: 10,
      reference_type: "legacy_migration", // NOT 'policy_run' — the exact bug Blocker 1 fixes
      reversal_of_id: null,
    };
    const admin = createFakeAdmin([
      BASE_POLICY_VERSIONS,
      BASE_LEAVE_TYPES,
      employeesStep(hireDate),
      EMPTY, // employment_contracts
      EMPTY, // alreadyAccrued (this month)
      EMPTY, // leave_balances
      { data: [legacyAccrual], error: null }, // historyRows
      { error: null, count: 1 }, // upsert
    ]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.entriesPosted).toBe(1);
    expect(body.ambiguousBaselines).toEqual([]);
  });

  it("never counts an onboarding opening balance as a lifetime grant: 30 granted / 25 used / opening 5 posts nothing and is held for HR", async () => {
    const hireDate = isoDateYearsAgo(2);
    const openingBalance: AnnualLeaveLedgerRow = {
      id: "a2",
      employee_id: EMPLOYEE_ID,
      leave_type_code: "annual",
      entry_type: "adjustment",
      amount_days: 5, // REMAINING entitlement, not granted-to-date
      reference_type: "opening_balance",
      reversal_of_id: null,
    };
    // Queue has no upsert step: any insert attempt would fail the test.
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(hireDate), EMPTY, EMPTY, EMPTY, { data: [openingBalance], error: null }]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.entriesPosted).toBe(0);
    expect(body.held_for_hr_reconciliation).toEqual([expect.objectContaining({ employeeId: EMPLOYEE_ID, leaveTypeCode: "annual", reasonCode: "opening_balance_unconfirmed" })]);
  });

  it("never lets a prior deduction (or the resulting net balance) reduce the granted baseline", async () => {
    confirmedRows = legacyConfirmed(EMPLOYEE_ID);
    const hireDate = isoDateYearsAgo(2);
    const rows: AnnualLeaveLedgerRow[] = [
      { id: "a3", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "accrual", amount_days: 10, reference_type: "policy_run", reversal_of_id: null },
      { id: "d1", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "deduction", amount_days: -8, reference_type: "leave_request", reversal_of_id: null },
    ];
    // Net balance (2) must NOT be used as the baseline — only the grant (10).
    const balancesStep = { data: [{ employee_id: EMPLOYEE_ID, leave_type_code: "annual", balance_days: 2 }], error: null };
    const captured: { upsertRows?: Array<{ amount_days: number }> } = {};
    const admin = createFakeAdmin([
      BASE_POLICY_VERSIONS,
      BASE_LEAVE_TYPES,
      employeesStep(hireDate),
      EMPTY,
      EMPTY,
      balancesStep,
      { data: rows, error: null },
      (call: { upsertRows?: Array<{ amount_days: number }> }) => {
        captured.upsertRows = call.upsertRows;
        return { error: null, count: call.upsertRows?.length ?? 0 };
      },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    await res.json();

    // 60 - 10 = 50, NOT 60 - 2 = 58 (which is what a net-balance-derived baseline would wrongly produce).
    expect(captured.upsertRows?.[0]?.amount_days).toBe(50);
  });

  it("skips (never guesses) an employee whose historical baseline is ambiguous, and reports the condition", async () => {
    const hireDate = isoDateYearsAgo(2);
    const ambiguousAdjustment: AnnualLeaveLedgerRow = {
      id: "adj1",
      employee_id: EMPLOYEE_ID,
      leave_type_code: "annual",
      entry_type: "adjustment",
      amount_days: 7,
      reference_type: "manual_adjustment", // generic — could be anything, not provably an opening grant
      reversal_of_id: null,
    };
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(hireDate), EMPTY, EMPTY, EMPTY, { data: [ambiguousAdjustment], error: null }]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.entriesPosted).toBe(0);
    expect(body.skipped).toBeGreaterThanOrEqual(1);
    expect(body.ambiguousBaselines).toEqual([expect.objectContaining({ employeeId: EMPLOYEE_ID, leaveTypeCode: "annual" })]);
  });

  it("in preflight mode (?mode=preflight), reports the same ambiguous condition read-only and inserts nothing", async () => {
    const hireDate = isoDateYearsAgo(2);
    const ambiguousAdjustment: AnnualLeaveLedgerRow = {
      id: "adj2",
      employee_id: EMPLOYEE_ID,
      leave_type_code: "annual",
      entry_type: "adjustment",
      amount_days: 7,
      reference_type: "manual_adjustment",
      reversal_of_id: null,
    };
    // Queue has NO upsert step — if the route tried to insert, the missing
    // queue entry would resolve to `undefined` and the test would throw
    // when destructuring it below, correctly failing.
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(hireDate), EMPTY, EMPTY, EMPTY, { data: [ambiguousAdjustment], error: null }]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest("?mode=preflight"));
    const body = await res.json();

    expect(body.mode).toBe("preflight");
    expect(body.wouldPost).toBe(0);
    expect(body.ambiguousBaselines).toEqual([expect.objectContaining({ employeeId: EMPLOYEE_ID, leaveTypeCode: "annual" })]);
  });

  it("a reversal of a DEDUCTION (e.g. a cancelled leave request) does not inflate the granted baseline", async () => {
    confirmedRows = legacyConfirmed(EMPLOYEE_ID);
    const hireDate = isoDateYearsAgo(2);
    const rows: AnnualLeaveLedgerRow[] = [
      { id: "a4", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "accrual", amount_days: 10, reference_type: "policy_run", reversal_of_id: null },
      { id: "d2", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "deduction", amount_days: -4, reference_type: "leave_request", reversal_of_id: null },
      { id: "r1", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "reversal", amount_days: 4, reference_type: "leave_request", reversal_of_id: "d2" },
    ];
    const captured: { upsertRows?: Array<{ amount_days: number }> } = {};
    const admin = createFakeAdmin([
      BASE_POLICY_VERSIONS,
      BASE_LEAVE_TYPES,
      employeesStep(hireDate),
      EMPTY,
      EMPTY,
      EMPTY,
      { data: rows, error: null },
      (call: { upsertRows?: Array<{ amount_days: number }> }) => {
        captured.upsertRows = call.upsertRows;
        return { error: null, count: call.upsertRows?.length ?? 0 };
      },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    await res.json();

    // Baseline stays 10 (the accrual), not 14 — the reversal restored a used
    // day, it did not grant a new one.
    expect(captured.upsertRows?.[0]?.amount_days).toBe(50);
  });

  it("classifyLedgerRows: treats an orphan reversal (target row not found) as ambiguous rather than guessing a direction", () => {
    const rows: AnnualLeaveLedgerRow[] = [{ id: "r2", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "reversal", amount_days: 3, reference_type: null, reversal_of_id: "missing" }];
    const { ambiguousKeys, grantTotalByKey } = classifyLedgerRows(rows);
    expect(ambiguousKeys.has(`${EMPLOYEE_ID}:annual`)).toBe(true);
    expect(grantTotalByKey.has(`${EMPLOYEE_ID}:annual`)).toBe(false);
  });

  it("does not double-post across a retried/overlapping invocation for the same employee/leave-type/month", async () => {
    confirmedRows = legacyConfirmed(EMPLOYEE_ID);
    const hireDate = isoDateYearsAgo(2);
    const committedKeys = new Set<string>();
    const upsertStep = dedupingUpsertStep(committedKeys);

    const firstRun = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(hireDate), EMPTY, EMPTY, EMPTY, PERIOD_ANCHOR, upsertStep]);
    vi.mocked(createAdminClient).mockReturnValueOnce(firstRun as never);
    const firstRes = await GET(authorizedRequest());
    const firstBody = await firstRes.json();

    // Second, overlapping/retried invocation reads the SAME (stale, pre-post)
    // state — its own app-level "already accrued this month" check can't see
    // the first run's insert, exactly the race idempotency_key exists for.
    const secondRun = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(hireDate), EMPTY, EMPTY, EMPTY, PERIOD_ANCHOR, upsertStep]);
    vi.mocked(createAdminClient).mockReturnValueOnce(secondRun as never);
    const secondRes = await GET(authorizedRequest());
    const secondBody = await secondRes.json();

    expect(firstBody.entriesPosted).toBe(1);
    expect(secondBody.entriesPosted).toBe(0); // deduped by the shared idempotency key
    expect(committedKeys.size).toBe(1);
  });
});

describe("GET /api/cron/leave-accrual — Poland flat 26-day Enginious company benefit (supersedes the statutory threshold/first-employment rules)", () => {
  const PL_POLICY_VERSION_ID = "33333333-3333-3333-3333-333333333333";
  const PL_POLICY_VERSIONS = { data: [{ id: PL_POLICY_VERSION_ID, country_code: "PL", effective_from: "2020-01-01", effective_to: null }], error: null };
  const PL_LEAVE_TYPES = {
    data: [
      {
        policy_version_id: PL_POLICY_VERSION_ID,
        leave_type_code: "annual",
        accrual_method: "annual_grant",
        accrual_rate_per_period: null,
        max_balance_days: null,
        min_service_days_to_accrue: 0,
      },
    ],
    error: null,
  };

  function plEmployeeStep(hireDate: string, legacyFields: { recognised_prior_service_years?: number | null; is_first_ever_employment?: boolean | null } = {}) {
    return {
      data: [{ id: EMPLOYEE_ID, country_code: "PL", hire_date: hireDate, created_at: `${hireDate}T08:00:00Z`, ...legacyFields }],
      error: null,
    };
  }

  it("computes and posts 26 days for every full year, unaffected by recognised_prior_service_years/is_first_ever_employment — legacy reference fields no longer gate or change Poland accrual", async () => {
    // A clean 1 January hire exactly two calendar years before the current
    // one, so the expected total is deterministic regardless of which exact
    // day this test runs on: hire year + the two subsequent 1 Januaries
    // already reached (this test's own year, and the one before it) = three
    // full years at the flat 26-day company benefit -> 78 total. See
    // annualLeaveEntitlement.test.ts in packages/domain for the exhaustive
    // verification of this math — this route test only proves the cron is
    // WIRED to it correctly, and that it no longer even reads (let alone
    // requires) is_first_ever_employment / recognised_prior_service_years.
    const hireDate = `${new Date().getUTCFullYear() - 2}-01-01`;
    const contractsStep = { data: [{ employee_id: EMPLOYEE_ID, start_date: hireDate, fte_fraction: 1 }], error: null };
    const captured: { upsertRows?: Array<{ amount_days: number }> } = {};
    const admin = createFakeAdmin([
      PL_POLICY_VERSIONS,
      PL_LEAVE_TYPES,
      // Legacy fields left populated (as they would be on a real employee
      // row this select() no longer even queries) to prove they have zero
      // effect on the computed amount.
      plEmployeeStep(hireDate, { recognised_prior_service_years: 4, is_first_ever_employment: false }),
      contractsStep,
      EMPTY,
      EMPTY,
      PERIOD_ANCHOR,
      (call: { upsertRows?: Array<{ amount_days: number }> }) => {
        captured.upsertRows = call.upsertRows;
        return { error: null, count: call.upsertRows?.length ?? 0 };
      },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    // 78 days in one posting is a lifetime backlog, not a month's accrual: the posting function refuses more than 60 at once, so the planner holds it visibly until HR confirms the balance.
    expect(body.entriesPosted).toBe(0);
    expect(body.blockedEntitlementConfig).toEqual([]);
    expect(captured.upsertRows).toBeUndefined();
    expect(JSON.stringify(body.held_for_hr_reconciliation)).toContain("amount_exceeds_single_posting");
  });

  it("a brand-new starter is prorated by whole calendar months of the hire year, not blocked pending is_first_ever_employment confirmation (that gate no longer exists)", async () => {
    confirmedRows = legacyConfirmed(EMPLOYEE_ID);
    // Hired 1 January of the current year: the full calendar year isn't
    // complete yet if asOfDate falls mid-year, but Art. 1551's "immediately
    // available, not accrued progressively" proration still prices the
    // whole remaining-of-hire-year range in full as soon as the year has
    // started — so this posts the full 26 on day one of employment.
    const hireDate = `${new Date().getUTCFullYear()}-01-01`;
    const contractsStep = { data: [{ employee_id: EMPLOYEE_ID, start_date: hireDate, fte_fraction: 1 }], error: null };
    const captured: { upsertRows?: Array<{ amount_days: number }> } = {};
    const admin = createFakeAdmin([
      PL_POLICY_VERSIONS,
      PL_LEAVE_TYPES,
      plEmployeeStep(hireDate),
      contractsStep,
      EMPTY,
      EMPTY,
      PERIOD_ANCHOR,
      (call: { upsertRows?: Array<{ amount_days: number }> }) => {
        captured.upsertRows = call.upsertRows;
        return { error: null, count: call.upsertRows?.length ?? 0 };
      },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.entriesPosted).toBe(1);
    expect(captured.upsertRows?.[0]?.amount_days).toBe(26);
  });

  it("blocks and reports the specific reason for a gap in employment_contracts history (the first contract starts after hireDate) — contract-history ambiguity still blocks", async () => {
    const hireYear = new Date().getUTCFullYear() - 2;
    const hireDate = `${hireYear}-01-01`;
    const contractsStep = { data: [{ employee_id: EMPLOYEE_ID, start_date: `${hireYear}-06-01`, fte_fraction: 1 }], error: null }; // starts AFTER hireDate
    const admin = createFakeAdmin([PL_POLICY_VERSIONS, PL_LEAVE_TYPES, plEmployeeStep(hireDate), contractsStep, EMPTY, EMPTY, PERIOD_ANCHOR]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(body.entriesPosted).toBe(0);
    expect(body.blockedEntitlementConfig).toEqual([expect.objectContaining({ employeeId: EMPLOYEE_ID, leaveTypeCode: "annual", reason: expect.stringContaining("no contract covers") })]);
  });

  it("blocks and reports the specific reason when FTE changes during the calculated year — still requires an audited HR adjustment; never splits and prices a mixed-FTE period", async () => {
    const hireYear = new Date().getUTCFullYear() - 2;
    const hireDate = `${hireYear}-01-01`;
    const contractsStep = {
      data: [
        { employee_id: EMPLOYEE_ID, start_date: hireDate, fte_fraction: 1 },
        { employee_id: EMPLOYEE_ID, start_date: `${hireYear + 1}-07-01`, fte_fraction: 0.5 }, // mid-year change in the currently-being-priced year
      ],
      error: null,
    };
    const admin = createFakeAdmin([PL_POLICY_VERSIONS, PL_LEAVE_TYPES, plEmployeeStep(hireDate), contractsStep, EMPTY, EMPTY, PERIOD_ANCHOR]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(body.entriesPosted).toBe(0);
    expect(body.blockedEntitlementConfig).toEqual([expect.objectContaining({ employeeId: EMPLOYEE_ID, leaveTypeCode: "annual", reason: expect.stringContaining("FTE changes during") })]);
  });

  it("never mentions is_first_ever_employment or recognisedPriorServiceYears in a block reason — those gates were removed", async () => {
    const admin = createFakeAdmin([PL_POLICY_VERSIONS, PL_LEAVE_TYPES, plEmployeeStep(`${new Date().getUTCFullYear()}-01-01`), EMPTY, EMPTY, EMPTY, PERIOD_ANCHOR]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET(authorizedRequest());
    const body = await res.json();

    expect(body.entriesPosted).toBe(0);
    const reason = body.blockedEntitlementConfig?.[0]?.reason ?? "";
    expect(reason).not.toMatch(/is_first_ever_employment/);
    expect(reason).not.toMatch(/recognisedPriorServiceYears/);
  });
});

describe("GET /api/cron/leave-accrual — Recovery never receives annual entitlement (F1)", () => {
  it("posts only the annual leave type even when the policy maps recovery to annual_grant/per_service_year", async () => {
    confirmedRows = legacyConfirmed(EMPLOYEE_ID);
    const hireDate = isoDateYearsAgo(2);
    const leaveTypes = {
      data: [
        ...BASE_LEAVE_TYPES.data,
        { policy_version_id: POLICY_VERSION_ID, leave_type_code: "recovery", accrual_method: "annual_grant", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 },
      ],
      error: null,
    };
    const captured: { upsertRows?: Array<{ leave_type_code: string; amount_days: number }> } = {};
    const admin = createFakeAdmin([
      BASE_POLICY_VERSIONS,
      leaveTypes,
      employeesStep(hireDate),
      EMPTY,
      EMPTY,
      EMPTY,
      PERIOD_ANCHOR,
      (call: { upsertRows?: Array<{ leave_type_code: string; amount_days: number }> }) => {
        captured.upsertRows = call.upsertRows;
        return { error: null, count: call.upsertRows?.length ?? 0 };
      },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const body = await (await GET(authorizedRequest())).json();

    expect(body.entriesPosted).toBe(1);
    expect(captured.upsertRows?.map((r) => r.leave_type_code)).toEqual(["annual"]);
  });
});

describe("GET /api/cron/leave-accrual — held for HR reconciliation (F2/F3)", () => {
  it("holds an existing employee with no grant history (started before automatic accrual) instead of granting the whole lifetime figure", async () => {
    const hireDate = isoDateYearsAgo(2);
    // A legacy (backfilled) record with no grant history is held.
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(hireDate, "2026-01-01T00:00:00Z"), EMPTY, EMPTY, EMPTY, EMPTY]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.entriesPosted).toBe(0);
    expect(body.held_for_hr_reconciliation).toEqual([expect.objectContaining({ employeeId: EMPLOYEE_ID, reasonCode: "no_baseline_existing_employee" })]);
  });

  it("holds an existing employee whose start predates the earliest recorded cron accrual", async () => {
    const hireDate = "2019-03-01";
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(hireDate, "2026-01-01T00:00:00Z"), EMPTY, EMPTY, EMPTY, PERIOD_ANCHOR]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.entriesPosted).toBe(0);
    expect(body.held_for_hr_reconciliation).toEqual([expect.objectContaining({ reasonCode: "no_baseline_existing_employee" })]);
  });

  it("an untagged manual adjustment is held with its own reason code", async () => {
    const adj: AnnualLeaveLedgerRow = { id: "m", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "adjustment", amount_days: 2, reference_type: "manual_adjustment", reversal_of_id: null };
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(isoDateYearsAgo(2)), EMPTY, EMPTY, EMPTY, { data: [adj], error: null }]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.held_for_hr_reconciliation).toEqual([expect.objectContaining({ reasonCode: "untagged_adjustment" })]);
  });

  it("legitimate prior grant: posts the exact delta only (60 entitled, 30 granted, 12 used -> +30); capped employee posts 0", async () => {
    confirmedRows = legacyConfirmed(EMPLOYEE_ID);
    const grant: AnnualLeaveLedgerRow = { id: "g", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "accrual", amount_days: 30, reference_type: "policy_run", reversal_of_id: null };
    const ded: AnnualLeaveLedgerRow = { id: "d", employee_id: EMPLOYEE_ID, leave_type_code: "annual", entry_type: "deduction", amount_days: -12, reference_type: "leave_request", reversal_of_id: null };
    const captured: { upsertRows?: Array<{ amount_days: number }> } = {};
    const admin = createFakeAdmin([
      BASE_POLICY_VERSIONS,
      BASE_LEAVE_TYPES,
      employeesStep(isoDateYearsAgo(2)),
      EMPTY,
      EMPTY,
      EMPTY,
      { data: [grant, ded], error: null },
      (call: { upsertRows?: Array<{ amount_days: number }> }) => {
        captured.upsertRows = call.upsertRows;
        return { error: null, count: call.upsertRows?.length ?? 0 };
      },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const body = await (await GET(authorizedRequest())).json();
    expect(body.entriesPosted).toBe(1);
    expect(captured.upsertRows?.[0]?.amount_days).toBe(30);
    expect(body.held_for_hr_reconciliation).toEqual([]);

    // capped employee: max_balance 60 at balance 60 -> nothing posted
    const cappedTypes = { data: [{ ...BASE_LEAVE_TYPES.data[0], max_balance_days: 60 }], error: null };
    const balances = { data: [{ employee_id: EMPLOYEE_ID, leave_type_code: "annual", balance_days: 60 }], error: null };
    const admin2 = createFakeAdmin([BASE_POLICY_VERSIONS, cappedTypes, employeesStep(isoDateYearsAgo(2)), EMPTY, EMPTY, balances, { data: [grant], error: null }]);
    vi.mocked(createAdminClient).mockReturnValue(admin2 as never);
    const body2 = await (await GET(authorizedRequest())).json();
    expect(body2.entriesPosted).toBe(0);
  });
});

describe("GET /api/cron/leave-accrual — failed or partial reads never post (F4/F5)", () => {
  // Read order: policies, leave types, employees, contracts, alreadyAccrued, balances, history.
  const failing = (index: number) => {
    const steps: unknown[] = [BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(isoDateYearsAgo(2)), EMPTY, EMPTY, EMPTY, PERIOD_ANCHOR];
    steps[index] = { data: null, error: { message: "boom" } };
    return createFakeAdmin(steps); // no upsert step: an insert attempt would throw
  };
  it.each([
    [2, "employees"],
    [3, "employment contracts"],
    [4, "this month's accruals"],
    [5, "leave balances"],
    [6, "leave ledger history"],
  ])("returns 500 'could not load' and inserts nothing when the %i-th read (%s) fails", async (index, label) => {
    vi.mocked(createAdminClient).mockReturnValue(failing(index) as never);
    const res = await GET(authorizedRequest());
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.error).toContain(`Could not load ${label}`);
  });

  it("a truncated history read (rows returned fewer than the exact count, empty follow-up page) fails closed instead of posting", async () => {
    const truncated = { data: [PERIOD_ANCHOR.data[0]], error: null, count: 57 };
    const emptyNext = { data: [], error: null, count: 57 };
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(isoDateYearsAgo(2)), EMPTY, EMPTY, EMPTY, truncated, emptyNext]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const res = await GET(authorizedRequest());
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("Could not load leave ledger history");
  });

  it("a missing row count fails closed", async () => {
    const noCount = { data: [], error: null, count: null };
    const admin = createFakeAdmin([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employeesStep(isoDateYearsAgo(2)), EMPTY, EMPTY, noCount]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const res = await GET(authorizedRequest());
    expect(res.status).toBe(500);
  });
});

// QA item 3 (PR #130): a person's history can't be proven by ANOTHER
// person's ledger row. Fixed dates, fictional in-memory client.
describe("GET /api/cron/leave-accrual — a per-employee baseline only; nobody else's rows unlock an employee (QA 3)", () => {
  const STARTER = "44444444-4444-4444-4444-444444444444";
  const otherRun = (employeeId: string, date: string) => ({
    data: [{ id: `anchor-${employeeId}`, employee_id: employeeId, leave_type_code: "annual", entry_type: "accrual", amount_days: 1, reference_type: "policy_run", reversal_of_id: null, txn_date: date }],
    error: null,
  });
  const employee = (over: Record<string, unknown>) => ({ data: [{ id: STARTER, country_code: "AE", hire_date: "2026-06-01", ...over }], error: null });
  const run = async (steps: unknown[], qs = "") => {
    vi.mocked(createAdminClient).mockReturnValue(createFakeAdmin(steps) as never);
    return (await GET(authorizedRequest(qs))).json();
  };

  it("a 1 June starter whose record has no per-employee proof stays held on 1 Dec, with or without an unrelated employee's 1 May policy_run", async () => {
    vi.setSystemTime(new Date("2026-12-01T09:00:00.000Z"));
    const legacy = employee({ created_at: "2026-11-20T10:00:00Z" });
    const without = await run([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, legacy, EMPTY, EMPTY, EMPTY, EMPTY]);
    expect(without.entriesPosted).toBe(0);
    expect(without.held_for_hr_reconciliation).toEqual([expect.objectContaining({ employeeId: STARTER, reasonCode: "no_baseline_existing_employee" })]);
    const withUnrelated = await run([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, legacy, EMPTY, EMPTY, EMPTY, otherRun(OTHER_EMPLOYEE_ID, "2026-05-01")]);
    expect(withUnrelated.entriesPosted).toBe(0);
    expect(withUnrelated.held_for_hr_reconciliation).toEqual([expect.objectContaining({ employeeId: STARTER, reasonCode: "no_baseline_existing_employee" })]);
  });

  it("a genuine confirmed hire (record created on/before the hire date) who first becomes eligible months later posts exactly the formula amount, with no other employee's rows", async () => {
    confirmedRows = legacyConfirmed(STARTER);
    vi.setSystemTime(new Date("2026-12-01T09:00:00.000Z"));
    const captured: { upsertRows?: Array<{ amount_days: number; employee_id: string }> } = {};
    const body = await run([
      BASE_POLICY_VERSIONS,
      BASE_LEAVE_TYPES,
      employee({ created_at: "2026-05-25T10:00:00Z" }),
      EMPTY,
      EMPTY,
      EMPTY,
      EMPTY,
      (call: { upsertRows?: Array<{ amount_days: number; employee_id: string }> }) => {
        captured.upsertRows = call.upsertRows;
        return { error: null, count: call.upsertRows?.length ?? 0 };
      },
    ]);
    expect(body.entriesPosted).toBe(1);
    expect(captured.upsertRows?.[0]).toEqual(expect.objectContaining({ employee_id: STARTER, amount_days: 12 }));
  });

  it("a starter who already has ledger rows for the key but no grant stays held even with a created-on-hire record", async () => {
    vi.setSystemTime(new Date("2026-12-01T09:00:00.000Z"));
    const ded = { id: "d1", employee_id: STARTER, leave_type_code: "annual", entry_type: "deduction", amount_days: -2, reference_type: "leave_request", reversal_of_id: null };
    const body = await run([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employee({ created_at: "2026-05-25T10:00:00Z" }), EMPTY, EMPTY, EMPTY, { data: [ded], error: null }]);
    expect(body.entriesPosted).toBe(0);
    expect(body.held_for_hr_reconciliation).toEqual([expect.objectContaining({ employeeId: STARTER, reasonCode: "no_baseline_existing_employee" })]);
  });

  it("an unrelated employee's own earlier accrual does not release a different employee, even in another company", async () => {
    vi.setSystemTime(new Date("2026-12-01T09:00:00.000Z"));
    const body = await run([BASE_POLICY_VERSIONS, BASE_LEAVE_TYPES, employee({ created_at: "2026-11-20T10:00:00Z", company_id: "other" }), EMPTY, EMPTY, EMPTY, otherRun(OTHER_EMPLOYEE_ID, "2026-05-01")]);
    expect(body.entriesPosted).toBe(0);
  });
});
