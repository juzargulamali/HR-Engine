import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeAnnualLeaveEntitlementToDate, computeConfirmationBasis } from "@enginious-hr/domain";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin, type RpcHandler } from "@/lib/cron/testing/stubAdmin";

/**
 * Confirmed-employee Annual accrual through the real route and planner. The admin client is a MOCK (stubAdmin, no database, no SQL): the database re-verification
 * and locking are proven against real PostgreSQL in packages/rls-tests. People are FICTIONAL. Expected figures come from the domain calculator, not from the code under test.
 */
const SECRET = "test-cron-secret";
const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const B = "bbbbbbbb-0000-0000-0000-00000000000b";
const POLICY = (country: string) => `22222222-2222-2222-2222-22222222222${country === "AE" ? 1 : country === "SA" ? 2 : 3}`;
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const calc = (countryCode: "AE" | "SA" | "PL", hireDate: string, asOfDate: string, fte?: { effectiveFrom: string; fteFraction: number }[]) => computeAnnualLeaveEntitlementToDate({ countryCode, hireDate, asOfDate, fteFractionHistory: fte });

type Emp = { id: string; company_id: string; country_code: string; hire_date: string; created_at: string };
const emp = (n: number, o: Partial<Emp> = {}): Emp => ({ id: id(n), company_id: A, country_code: "AE", hire_date: "2024-01-01", created_at: "2025-03-01T08:00:00Z", ...o });
const row = (o: Record<string, unknown>) => ({ reversal_of_id: null, txn_date: "2025-01-01", created_at: "2025-01-01T00:00:00Z", reference_type: null, ...o });
const confirmation = (employeeId: string, covered: number | null, boundary = "2026-12-19T10:00:00Z", reason: string | null = null, n = 1) => ({ id: `c000000${n}-0000-0000-0000-000000000000`, employee_id: employeeId, boundary_at: boundary, entitlement_covered: covered, basis_missing_reason: reason });

interface World {
  employees: Emp[];
  ledger?: unknown[];
  balances?: Array<{ employee_id: string; leave_type_code: string; balance_days: number }>;
  confirmations?: unknown[];
  contracts?: unknown[];
  maxBalance?: number | null;
  countries?: string[];
  rpc?: Record<string, RpcHandler>;
}
function world(w: World) {
  const countries = w.countries ?? ["AE"];
  return stubAdmin({
    tables: {
      policy_versions: countries.map((c) => ({ id: POLICY(c), country_code: c, effective_from: "2020-01-01", effective_to: null })),
      policy_leave_types: countries.map((c) => ({ policy_version_id: POLICY(c), leave_type_code: "annual", accrual_method: c === "PL" ? "annual_grant" : "per_service_year", accrual_rate_per_period: null, max_balance_days: w.maxBalance ?? null, min_service_days_to_accrue: 0 })),
      employees: w.employees,
      employment_contracts: w.contracts ?? [],
      leave_balances: w.balances ?? [],
      leave_ledger: (f) => (f.eq.some(([c]) => c === "entry_type") ? (w.ledger ?? []).filter((r) => (r as { entry_type: string; reference_type: string }).entry_type === "accrual" && (r as { reference_type: string }).reference_type === "policy_run") : (w.ledger ?? [])),
      leave_balance_confirmations: w.confirmations ?? [],
    },
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }),
      automation_record_run: () => ({ data: null, error: null }),
      leave_accrual_post_batch: (args) => ({ data: { results: (args.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
      ...(w.rpc ?? {}),
    },
  });
}
const get = (stub: ReturnType<typeof world>, qs = "") => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return GET(new Request(`https://example.test/api/cron/leave-accrual${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));
};
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const batches = (stub: ReturnType<typeof world>) => stub.calls.rpcs.filter((r) => r.fn === "leave_accrual_post_batch").flatMap((r) => r.args.p_rows as Array<Record<string, unknown>>);

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.useFakeTimers();
  at("2026-12-19T12:00:00Z");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// The brief's worked example: AE hire 1 Jan 2024, HR confirms 18 through 19 Dec 2026, covered 60.
const E = emp(1);
const oldRows = [
  row({ id: "o1", employee_id: E.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: 25, reference_type: "opening_balance", created_at: "2025-03-02T00:00:00Z" }),
  row({ id: "m1", employee_id: E.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: -3, reference_type: "manual_adjustment", created_at: "2025-06-02T00:00:00Z" }),
  row({ id: "cf", employee_id: E.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: -4, reference_type: "balance_confirmation", created_at: "2026-12-19T10:00:00Z" }),
];

describe("confirmed Annual accrual, worked example (mock admin client)", () => {
  it("the calculator agrees with the brief: 60 covered on 19 Dec 2026, 90 on 1 Jan 2027", () => {
    expect(calc("AE", "2024-01-01", "2026-12-19")).toBe(60);
    expect(calc("AE", "2024-01-01", "2027-01-01")).toBe(90);
  });

  it("on the confirmation day it posts nothing (a stale opening balance and manual adjustment no longer hold the employee, no top-up to the lifetime 60)", async () => {
    const stub = world({ employees: [E], ledger: oldRows, balances: [{ employee_id: E.id, leave_type_code: "annual", balance_days: 18 }], confirmations: [confirmation(E.id, 60)] });
    const body = await (await get(stub, "?mode=preview")).json();
    expect(body.wouldPost).toBe(0);
    expect(body.held_for_hr_reconciliation).toEqual([]);
    expect(body.confirmed).toEqual([expect.objectContaining({ employeeId: E.id, outcome: "nothing_due" })]);
  });

  it("at the anniversary it posts 30 once (balance 18 -> 48); two days deducted afterwards leave 46 and change nothing owed", async () => {
    at("2027-01-01T12:00:00Z");
    const stub = world({ employees: [E], ledger: oldRows, balances: [{ employee_id: E.id, leave_type_code: "annual", balance_days: 16 }], confirmations: [confirmation(E.id, 60)] });
    const res = await get(stub);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.entriesPosted).toBe(1);
    const [r] = batches(stub);
    expect(r).toMatchObject({ employee_id: E.id, amount_days: 30, entry_type: "accrual", reference_type: "policy_run", expected_confirmation_id: "c0000001-0000-0000-0000-000000000000", expected_grants: 0, idempotency_key: `accrual:${E.id}:annual:2027-01` });
  });

  it("a missed run catches up ONCE: a run months later posts the same 30, then the posted accrual (a grant after the boundary) makes the next owed 0", async () => {
    at("2027-03-10T12:00:00Z");
    const ledgerAfter = [...oldRows, row({ id: "g1", employee_id: E.id, leave_type_code: "annual", entry_type: "accrual", amount_days: 30, reference_type: "policy_run", txn_date: "2027-03-10", created_at: "2027-03-10T05:00:00Z" })];
    const first = world({ employees: [E], ledger: oldRows, confirmations: [confirmation(E.id, 60)] });
    expect((await (await get(first)).json()).entriesPosted).toBe(1);
    expect(batches(first)[0]!.amount_days).toBe(30);
    at("2027-04-12T12:00:00Z");
    const second = world({ employees: [E], ledger: ledgerAfter, confirmations: [confirmation(E.id, 60)] });
    const body = await (await get(second, "?mode=preview")).json();
    expect(body.wouldPost).toBe(0);
  });

  it("a deducted day, a cancelled (reversed) deduction and a later HR adjustment after the boundary never trigger a replacement grant", async () => {
    at("2027-01-01T12:00:00Z");
    const extra = [
      row({ id: "d1", employee_id: E.id, leave_type_code: "annual", entry_type: "deduction", amount_days: -2, reference_type: "leave_request", created_at: "2026-12-20T00:00:00Z" }),
      row({ id: "rd", employee_id: E.id, leave_type_code: "annual", entry_type: "reversal", amount_days: 2, reversal_of_id: "d1", created_at: "2026-12-21T00:00:00Z" }),
      row({ id: "m2", employee_id: E.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: 5, reference_type: "manual_adjustment", created_at: "2026-12-22T00:00:00Z" }),
    ];
    const body = await (await get(world({ employees: [E], ledger: [...oldRows, ...extra], confirmations: [confirmation(E.id, 60)] }), "?mode=preview")).json();
    expect(body.held_for_hr_reconciliation).toEqual([]);
    expect(body.postings).toEqual([expect.objectContaining({ amountDays: 30, grantsConsidered: 0 })]);
  });

  it("a grant already posted after the boundary is subtracted (owed 30, 12 posted => 18)", async () => {
    at("2027-01-05T12:00:00Z");
    const grant = row({ id: "g", employee_id: E.id, leave_type_code: "annual", entry_type: "accrual", amount_days: 12, reference_type: "carryover_run", created_at: "2026-12-30T00:00:00Z" });
    const body = await (await get(world({ employees: [E], ledger: [...oldRows, grant], confirmations: [confirmation(E.id, 60)] }), "?mode=preview")).json();
    expect(body.postings[0]).toMatchObject({ amountDays: 18, grantsConsidered: 12 });
  });

  // HR Batch 1 (Q02, Session A F8, LEAVE-06): this test used to assert that a policy maximum of 40 cut the 30 days due to 22 (net 18) and to nothing (net 40).
  // That was the reported defect: days carried in used up the room under the maximum and suppressed the new entitlement. The full entitlement due is planned
  // whatever the balance; carry-over limits are applied by HR when the balance is confirmed.
  it("the policy maximum never reduces the entitlement due (maximum 40: net 18, net 40 and net 5 all plan the 30 days owed)", async () => {
    at("2027-01-01T12:00:00Z");
    const mk = (net: number) => world({ employees: [E], ledger: oldRows, maxBalance: 40, balances: [{ employee_id: E.id, leave_type_code: "annual", balance_days: net }], confirmations: [confirmation(E.id, 60)] });
    expect((await (await get(mk(18), "?mode=preview")).json()).postings[0].amountDays).toBe(30);
    expect((await (await get(mk(40), "?mode=preview")).json()).postings[0].amountDays).toBe(30);
    expect((await (await get(mk(5), "?mode=preview")).json()).postings[0].amountDays).toBe(30);
  });

  it("the owner's carry-in example: 7 days carried in and a year's entitlement newly due under a maximum equal to that entitlement: all of it is planned (7 + 30 = 37 here; 7 + 26 = 33 for a 26-day year)", async () => {
    at("2027-01-01T12:00:00Z");
    const w = world({ employees: [E], ledger: oldRows, maxBalance: 30, balances: [{ employee_id: E.id, leave_type_code: "annual", balance_days: 7 }], confirmations: [confirmation(E.id, 60)] });
    const body = await (await get(w, "?mode=preview")).json();
    expect(body.postings[0].amountDays).toBe(30); // before the fix: 23, the 7 carried days suppressed 7 new days
    expect(7 + body.postings[0].amountDays).toBe(37);
  });

  it("mid-month cutoff: owed is exactly the calculator's entitlement after the confirmed date, whatever the days remaining (AE, hired 15 Mar 2026, confirmed 20 Sep, run 15 Oct)", async () => {
    at("2026-10-15T12:00:00Z");
    const hire = emp(2, { hire_date: "2026-03-15", created_at: "2026-03-15T07:00:00Z" });
    const covered = computeConfirmationBasis({ countryCode: "AE", hireDate: "2026-03-15", confirmedThrough: "2026-09-20", mode: "imported_balance" });
    if (!covered.ok) throw new Error(covered.reason);
    const expected = (calc("AE", "2026-03-15", "2026-10-15") ?? 0) - covered.entitlementCovered;
    const body = await (await get(world({ employees: [hire], ledger: [], confirmations: [confirmation(hire.id, covered.entitlementCovered, "2026-09-20T09:00:00Z")] }), "?mode=preview")).json();
    expect(expected).toBeGreaterThan(0);
    expect(body.postings[0].amountDays).toBe(expected);
  });

  it("first-day entitlement (fresh start): the confirmation grants the due amount, the next run adds only the growth", async () => {
    at("2027-01-02T12:00:00Z");
    const hire = emp(3, { country_code: "PL", hire_date: "2026-12-19", created_at: "2026-12-19T07:00:00Z" });
    const basis = computeConfirmationBasis({ countryCode: "PL", hireDate: "2026-12-19", confirmedThrough: "2026-12-19", mode: "fresh_start", fteFractionHistory: [{ effectiveFrom: "2026-12-19", fteFraction: 1 }] });
    if (!basis.ok) throw new Error(basis.reason);
    const contracts = [{ id: "k1", employee_id: hire.id, start_date: "2026-12-19", fte_fraction: 1 }];
    const grantRow = row({ id: "fs", employee_id: hire.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: basis.grantDue, reference_type: "balance_confirmation", created_at: "2026-12-19T07:30:00Z" });
    const body = await (await get(world({ countries: ["PL"], employees: [hire], ledger: [grantRow], contracts, confirmations: [confirmation(hire.id, basis.entitlementCovered, "2026-12-19T07:30:00Z")] }), "?mode=preview")).json();
    const growth = (calc("PL", "2026-12-19", "2027-01-02", [{ effectiveFrom: "2026-12-19", fteFraction: 1 }]) ?? 0) - basis.entitlementCovered;
    if (growth > 0) expect(body.postings[0].amountDays).toBe(growth);
    else expect(body.wouldPost).toBe(0);
    expect(body.held_for_hr_reconciliation).toEqual([]);
  });

  it("SA boundary: a confirmed SA employee is owed the calculator growth after the confirmed date and is never topped up to lifetime", async () => {
    at("2027-02-01T12:00:00Z");
    const sa = emp(4, { country_code: "SA", hire_date: "2022-02-01", created_at: "2025-01-01T00:00:00Z" });
    const covered = calc("SA", "2022-02-01", "2026-12-19")!;
    const body = await (await get(world({ countries: ["SA"], employees: [sa], ledger: [], confirmations: [confirmation(sa.id, covered)] }), "?mode=preview")).json();
    const expected = calc("SA", "2022-02-01", "2027-02-01")! - covered;
    expect(expected).toBeGreaterThan(0);
    expect(body.postings[0].amountDays).toBe(expected);
    expect(expected).toBeLessThan(calc("SA", "2022-02-01", "2027-02-01")!);
  });

  it("PL with an FTE change in the period stays BLOCKED with the calculator's reason even when confirmed (no guess)", async () => {
    at("2027-01-02T12:00:00Z");
    const pl = emp(5, { country_code: "PL", hire_date: "2025-01-01" });
    const contracts = [
      { id: "k1", employee_id: pl.id, start_date: "2025-01-01", fte_fraction: 1 },
      { id: "k2", employee_id: pl.id, start_date: "2026-06-01", fte_fraction: 0.5 },
    ];
    const body = await (await get(world({ countries: ["PL"], employees: [pl], contracts, ledger: [], confirmations: [confirmation(pl.id, 26)] }), "?mode=preview")).json();
    expect(body.wouldPost).toBe(0);
    expect(body.blockedEntitlementConfig).toEqual([expect.objectContaining({ employeeId: pl.id })]);
    expect(body.confirmed[0]).toMatchObject({ outcome: "blocked" });
  });

  it("a confirmation with no computed entitlement holds with its stored reason; an orphan reversal still holds a confirmed employee", async () => {
    at("2027-01-01T12:00:00Z");
    const e2 = emp(6);
    const orphan = row({ id: "rx", employee_id: e2.id, leave_type_code: "annual", entry_type: "reversal", amount_days: 3, reversal_of_id: "missing", created_at: "2026-12-25T00:00:00Z" });
    const body = await (await get(world({ employees: [E, e2], ledger: [...oldRows, orphan], confirmations: [confirmation(E.id, null, "2026-12-19T10:00:00Z", "Poland FTE history is incomplete", 1), confirmation(e2.id, 60, "2026-12-19T10:00:00Z", null, 2)] }), "?mode=preview")).json();
    expect(body.wouldPost).toBe(0);
    expect(body.held_for_hr_reconciliation).toEqual(
      expect.arrayContaining([expect.objectContaining({ employeeId: E.id, reasonCode: "confirmation_needs_review", reason: "Poland FTE history is incomplete" }), expect.objectContaining({ employeeId: e2.id, reasonCode: "orphan_reversal" })]),
    );
  });
});

describe("confirming one person leaves everyone else untouched; other companies; unconfirmed are listed (mock admin client)", () => {
  it("eight held staff, a new hire and another company's employee: confirming only #7 posts only #7's growth, the other held stay held, the other company is untouched and every unconfirmed account is listed", async () => {
    at("2027-01-01T12:00:00Z");
    const held = [1, 2, 3, 4, 5, 6].map((n) => emp(n));
    const opening = emp(7);
    const adjusted = emp(8);
    const newHire = emp(9, { hire_date: "2026-01-01", created_at: "2026-01-01T07:00:00Z" });
    const other = emp(10, { company_id: B });
    const ledger = [
      row({ id: "o7", employee_id: opening.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: 18, reference_type: "opening_balance", created_at: "2025-03-02T00:00:00Z" }),
      row({ id: "m8", employee_id: adjusted.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: 4, reference_type: "manual_adjustment", created_at: "2025-05-02T00:00:00Z" }),
    ];
    const stub = world({ employees: [...held, opening, adjusted, newHire, other], ledger, confirmations: [confirmation(opening.id, 60)] });
    const body = await (await get(stub, "?mode=preview")).json();
    const posted = body.postings.map((p: { employeeId: string }) => p.employeeId).sort();
    // The genuine new hire used to post on the clean-history path; without a current confirmation they are now held (confirmation_pending), like everyone else unconfirmed.
    expect(posted).toEqual([opening.id]);
    const heldIds = body.held_for_hr_reconciliation.map((h: { employeeId: string }) => h.employeeId).sort();
    expect(heldIds).toEqual([...held, adjusted, newHire, other].map((e) => e.id).sort());
    expect(body.held_for_hr_reconciliation.find((h: { employeeId: string }) => h.employeeId === newHire.id)?.reasonCode).toBe("confirmation_pending");
    expect(body.confirmedAccounts).toBe(1);
    expect(body.unconfirmed.map((u: { employeeId: string }) => u.employeeId).sort()).toEqual([...held, adjusted, newHire, other].map((e) => e.id).sort());
    expect(body.unconfirmed.find((u: { employeeId: string }) => u.employeeId === other.id)).toMatchObject({ companyId: B, outcome: "held" });
    expect(body.unconfirmed.find((u: { employeeId: string }) => u.employeeId === newHire.id)).toMatchObject({ outcome: "held", reasonCode: "confirmation_pending" });
    expect(stub.calls.rpcs.filter((r) => r.fn === "leave_accrual_post_batch")).toEqual([]); // preview wrote nothing
  });
});

describe("gating, bookkeeping and failure (mock admin client)", () => {
  const confirmedWorld = (over: Partial<World> = {}) => {
    at("2027-01-01T12:00:00Z");
    return world({ employees: [E, emp(10, { company_id: B, hire_date: "2024-01-01" })], ledger: oldRows, confirmations: [confirmation(E.id, 60)], ...over });
  };

  it("preview and posting use the same planner: the rows posted are exactly the preview's postings", async () => {
    const preview = await (await get(confirmedWorld(), "?mode=preview")).json();
    const stub = confirmedWorld();
    await get(stub);
    const rows = batches(stub);
    expect(rows.map((r) => [r.employee_id, r.amount_days, r.idempotency_key])).toEqual(preview.postings.map((p: { employeeId: string; amountDays: number }) => [p.employeeId, p.amountDays, `accrual:${p.employeeId}:annual:2027-01`]));
  });

  it("?mode=preflight is the same read-only preview and never calls the switch or the posting function", async () => {
    const stub = confirmedWorld();
    const body = await (await get(stub, "?mode=preflight")).json();
    expect(body.mode).toBe("preflight");
    expect(stub.calls.rpcs).toEqual([]);
  });

  it("switch OFF: a scheduled call answers 200 'disabled' CHEAPLY: it reads no employee, policy or ledger data, plans nothing, posts nothing and records no run; the preview still works", async () => {
    const stub = confirmedWorld({ rpc: { automation_job_enabled: () => ({ data: false, error: null }) } });
    const res = await get(stub);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: "disabled", entriesPosted: 0 });
    expect(body.wouldPost).toBeUndefined();
    expect(stub.calls.reads).toEqual([]);
    expect(stub.calls.rpcs.map((r) => r.fn)).toEqual(["automation_job_enabled"]);
    expect(stub.calls.inserts).toEqual([]);
    expect(stub.calls.upserts).toEqual([]);
    const preview = world({ employees: [E], ledger: oldRows, confirmations: [confirmation(E.id, 60)], rpc: { automation_job_enabled: () => ({ data: false, error: null }) } });
    expect((await (await get(preview, "?mode=preview")).json()).mode).toBe("preview");
    expect(preview.calls.rpcs).toEqual([]);
  });

  it("switch unreadable (error, or an answer that is not a boolean): 500, no reads, no writes", async () => {
    for (const handler of [() => ({ data: null, error: { message: "boom" } }), () => ({ data: null, error: null })] as RpcHandler[]) {
      const stub = confirmedWorld({ rpc: { automation_job_enabled: handler } });
      const res = await get(stub);
      expect(res.status).toBe(500);
      expect(stub.calls.rpcs.map((r) => r.fn)).toEqual(["automation_job_enabled"]);
      expect(stub.calls.reads).toEqual([]);
    }
  });

  it("an incomplete read (history cut short) returns 500, posts nothing and records a failed run", async () => {
    at("2027-01-01T12:00:00Z");
    const broken = stubAdmin({
      tables: {
        policy_versions: [{ id: POLICY("AE"), country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
        policy_leave_types: [{ policy_version_id: POLICY("AE"), leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
        employees: [E],
        employment_contracts: [],
        leave_balances: [],
        leave_ledger: (f) => (f.eq.some(([c]) => c === "entry_type") ? [] : { error: "history read failed" }),
        leave_balance_confirmations: [],
      },
      rpc: { automation_job_enabled: () => ({ data: true, error: null }), automation_record_run: () => ({ data: null, error: null }) },
    });
    vi.mocked(createAdminClient).mockReturnValue(broken.client as never);
    const res = await GET(new Request("https://example.test/api/cron/leave-accrual", { headers: { authorization: `Bearer ${SECRET}` } }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("Could not load leave ledger history");
    expect(broken.calls.rpcs.map((r) => r.fn)).toEqual(["automation_job_enabled", "automation_record_run"]);
    expect(broken.calls.rpcs[1]!.args).toMatchObject({ p_job: "leave_accrual", p_outcome: "failed" });
  });

  it("an unreadable confirmations table is a failed read (never 'nobody is confirmed')", async () => {
    at("2027-01-01T12:00:00Z");
    const broken = stubAdmin({
      tables: {
        policy_versions: [{ id: POLICY("AE"), country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
        policy_leave_types: [{ policy_version_id: POLICY("AE"), leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
        employees: [E], employment_contracts: [], leave_balances: [], leave_ledger: [],
        leave_balance_confirmations: () => ({ error: "relation does not exist" }),
      },
      rpc: { automation_job_enabled: () => ({ data: true, error: null }), automation_record_run: () => ({ data: null, error: null }) },
    });
    vi.mocked(createAdminClient).mockReturnValue(broken.client as never);
    const res = await GET(new Request("https://example.test/api/cron/leave-accrual?mode=preview", { headers: { authorization: `Bearer ${SECRET}` } }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("Could not load Annual balance confirmations");
  });

  it("records the run with per-company aggregate counts only (counts.by_company) (no employee ids, no names)", async () => {
    const stub = confirmedWorld();
    await get(stub);
    const rec = stub.calls.rpcs.find((r) => r.fn === "automation_record_run")!;
    expect(rec.args).toMatchObject({ p_job: "leave_accrual", p_outcome: "success", p_reason: null });
    const counts = rec.args.p_counts as { by_company: Record<string, Record<string, number>>; total: Record<string, number> };
    expect(counts.by_company[A]).toEqual({ posted: 1 });
    expect(counts.by_company[B]).toMatchObject({ held: 1, unconfirmed: 1 });
    expect(JSON.stringify(rec.args)).not.toContain(E.id);
  });

  it("stale rows are skipped without failing; a refused row fails the run with the first error and is recorded without ids", async () => {
    const stale = confirmedWorld({ rpc: { leave_accrual_post_batch: (a) => ({ data: { results: (a.p_rows as unknown[]).map(() => ({ outcome: "stale", reason: "confirmation changed" })) }, error: null }) } });
    const r1 = await get(stale);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ entriesPosted: 0, stale: 1 });

    const refused = confirmedWorld({ rpc: { leave_accrual_post_batch: (a) => ({ data: { results: (a.p_rows as unknown[]).map(() => ({ outcome: "refused", reason: `employee ${E.id} is over the cap` })) }, error: null }) } });
    const r2 = await get(refused);
    const body = await r2.json();
    expect(r2.status).toBe(500);
    expect(body.refused).toBe(1);
    const rec = refused.calls.rpcs.find((r) => r.fn === "automation_record_run")!;
    expect(rec.args.p_outcome).toBe("failed");
    expect(String(rec.args.p_reason)).not.toContain(E.id);
  });

  it("a failed posting call (database error) returns non-2xx with the first error and records a failed run", async () => {
    const stub = confirmedWorld({ rpc: { leave_accrual_post_batch: () => ({ data: null, error: { message: "deadlock detected" } }) } });
    const res = await get(stub);
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.error).toBe("deadlock detected");
  });

  it("repeated and concurrent runs post no duplicates (shared idempotency store in the mock)", async () => {
    const committed = new Set<string>();
    const handler: RpcHandler = (a) => ({ data: { results: (a.p_rows as Array<{ idempotency_key: string }>).map((r) => ({ outcome: committed.has(r.idempotency_key) ? "duplicate" : (committed.add(r.idempotency_key), "posted") })) }, error: null });
    const runs = await Promise.all([1, 2, 3].map(async () => (await get(confirmedWorld({ rpc: { leave_accrual_post_batch: handler } }))).json()));
    expect(runs.reduce((n, b) => n + b.entriesPosted, 0)).toBe(1);
    expect(runs.reduce((n, b) => n + b.duplicates, 0)).toBe(2);
    expect(committed.size).toBe(1);
  });
});
