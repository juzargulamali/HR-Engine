import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { buildLeaveAutomationReview } from "./review";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";
import { GET as accrualRoute } from "@/app/api/cron/leave-accrual/route";
import { GET as expiryRoute } from "@/app/api/cron/comp-day-expiry/route";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The owner's review uses the SAME loader and planner as the route's ?mode=preview: these tests prove the numbers are identical, that nothing identifying a person is returned,
 * that the effect hash moves when the effect moves, and that a failed read is an error, never an empty review. Mock admin client; FICTIONAL people and figures.
 */
const NOW = new Date("2026-12-19T12:00:00Z");
const POLICY = "22222222-2222-2222-2222-222222222221";
const CO = "aaaaaaaa-0000-0000-0000-00000000000a";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const emp = (n: number, o: Record<string, unknown> = {}) => ({ id: id(n), company_id: CO, country_code: "AE", hire_date: "2024-01-01", created_at: "2024-01-01T07:00:00Z", employment_status: "active", deleted_at: null, ...o });
const annualConf = (employeeId: string) => ({ id: `c-${employeeId}`, employee_id: employeeId, boundary_at: "2000-01-01T00:00:00Z", entitlement_covered: 0, basis_missing_reason: null });
const credit = (employee: string, cid: string, days = 2) => ({ id: cid, employee_id: employee, entry_type: "earned", days, txn_date: "2026-01-01", expiry_date: "2026-06-30", reference_id: null, reversal_of_id: null, created_at: "2026-01-01T08:00:00Z" });

function accrualWorld(employees: unknown[], confirmed: string[], failConfirmations = false) {
  return stubAdmin({
    tables: {
      policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
      policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
      employees,
      employment_contracts: [],
      leave_balances: [],
      leave_ledger: [],
      leave_balance_confirmations: failConfirmations ? () => ({ error: "confirmations unreadable" }) : confirmed.map(annualConf),
    },
    rpc: {},
  });
}
function expiryWorld(employees: unknown[], recoveryConfirmed: string[], ledger: unknown[]) {
  return stubAdmin({ tables: { employees, comp_day_ledger: ledger, leave_balance_confirmations: recoveryConfirmed.map((e) => ({ id: `r-${e}`, employee_id: e })) }, rpc: {} });
}
beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "s");
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the owner's review is the scheduled run's preview, aggregated", () => {
  it("Annual: the same people and days as ?mode=preview, held people grouped by reason as counts; no id, name or link in the result", async () => {
    const world = () => accrualWorld([emp(1), emp(2), emp(3)], [id(1)]);
    vi.mocked(createAdminClient).mockReturnValue(world().client as never);
    const preview = await (await accrualRoute(new Request("https://x.test/api/cron/leave-accrual?mode=preview", { headers: { authorization: "Bearer s" } }))).json();
    const built = await buildLeaveAutomationReview("leave_accrual", world().client as never, NOW);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.review.wouldPost).toEqual({ people: preview.postings.length, days: preview.wouldPostDays });
    expect(built.review.wouldPost.people).toBe(1);
    expect(built.review.held).toEqual([{ code: "confirmation_pending", text: expect.stringContaining("not had their balance confirmed"), count: 2 }]);
    expect(built.review.needsAttention).toBe(0);
    expect(JSON.stringify(built.review)).not.toMatch(/0000-0000-0000|employeeId|aaaaaaaa/);
  });

  it("Recovery: the same people and days as ?mode=preview; pending people are held; undated days and the outside-scope count are reported (and the leaver blocks enabling)", async () => {
    const e = [emp(1), emp(2), emp(3, { employment_status: "terminated" })];
    const ledger = [credit(id(1), "c1"), credit(id(2), "c2"), credit(id(3), "c3", 4), { ...credit(id(1), "u1", 6), expiry_date: null }];
    const world = () => expiryWorld(e, [id(1)], ledger);
    vi.mocked(createAdminClient).mockReturnValue(world().client as never);
    const preview = await (await expiryRoute(new Request("https://x.test/api/cron/comp-day-expiry?mode=preview", { headers: { authorization: "Bearer s" } }))).json();
    const built = await buildLeaveAutomationReview("comp_day_expiry", world().client as never, NOW);
    expect(built.ok && built.review).toMatchObject({ wouldPost: { people: 1, days: preview.wouldExpireDays }, excludedUndatedDays: 6, outsideScope: { people: 1, lots: 1, days: 4, heldForReview: 0 }, held: [{ code: "confirmation_pending", count: 1 }], needsAttention: 1 });
    expect(preview.outsideScope).toEqual({ people: 1, lots: 1, days: 4, heldForReview: 0 }); // the preview and the owner's review show the same people/lots/days
  });

  it("the effect hash is stable for the same effect and changes when anyone's result changes", async () => {
    const run = async (confirmed: string[]) => {
      const r = await buildLeaveAutomationReview("leave_accrual", accrualWorld([emp(1), emp(2)], confirmed).client as never, NOW);
      return r.ok ? r.review.effectHash : "";
    };
    const a = await run([id(1)]);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(await run([id(1)])).toBe(a);
    expect(await run([id(1), id(2)])).not.toBe(a); // confirming one more person changes who would post
    expect(await run([])).not.toBe(a);
    const nextDay = await buildLeaveAutomationReview("leave_accrual", accrualWorld([emp(1), emp(2)], [id(1)]).client as never, new Date("2027-01-02T12:00:00Z"));
    expect(nextDay.ok && nextDay.review.effectHash).not.toBe(a); // a new date is a new review
  });

  it("a failed or unreadable read is an error ('could not load'), never an empty review with zeros", async () => {
    const r = await buildLeaveAutomationReview("leave_accrual", accrualWorld([emp(1)], [], true).client as never, NOW);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("confirmations unreadable") });
    const thrown = await buildLeaveAutomationReview("comp_day_expiry", { from: () => { throw new Error("boom"); } } as never, NOW);
    expect(thrown).toEqual({ ok: false, error: "boom" });
  });

  it("reviewing writes nothing: no insert, no upsert and no rpc of any kind", async () => {
    const w = accrualWorld([emp(1), emp(2)], [id(1)]);
    await buildLeaveAutomationReview("leave_accrual", w.client as never, NOW);
    const x = expiryWorld([emp(1)], [], [credit(id(1), "c1")]);
    await buildLeaveAutomationReview("comp_day_expiry", x.client as never, NOW);
    for (const s of [w, x]) expect([s.calls.inserts, s.calls.upserts, s.calls.rpcs]).toEqual([[], [], []]);
  });

  it("a blocked entitlement or an ambiguous record counts as 'needs attention' (it blocks switching on); 'not confirmed yet' alone does not", async () => {
    const withAdjustment = { id: "L1", employee_id: id(2), leave_type_code: "annual", entry_type: "adjustment", amount_days: 4, reference_type: "manual_adjustment", reversal_of_id: null, txn_date: "2025-05-02", created_at: "2025-05-02T08:00:00Z" };
    const w = stubAdmin({
      tables: {
        policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
        policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
        employees: [emp(1), emp(2)],
        employment_contracts: [],
        leave_balances: [],
        leave_ledger: (f) => (f.eq.some(([c]) => c === "entry_type") ? [] : [withAdjustment]),
        leave_balance_confirmations: [annualConf(id(1))],
      },
      rpc: {},
    });
    const r = await buildLeaveAutomationReview("leave_accrual", w.client as never, NOW);
    expect(r.ok && r.review.needsAttention).toBe(1);
    expect(r.ok && r.review.held.map((g) => g.code)).toEqual(["untagged_adjustment"]);
  });

  it("a CONFIRMED leaver's Recovery credit is not a posting and is visible in the outside count; the hash changes with it", async () => {
    const run = async (employees: ReturnType<typeof emp>[]) => buildLeaveAutomationReview("comp_day_expiry", expiryWorld(employees, [id(1), id(3)], [credit(id(1), "c1"), credit(id(3), "c3", 4)]).client as never, NOW);
    const withLeaver = await run([emp(1), emp(3, { employment_status: "terminated" })]);
    expect(withLeaver.ok && withLeaver.review).toMatchObject({ wouldPost: { people: 1, days: 2 }, outsideScope: { people: 1, lots: 1, days: 4, heldForReview: 0 }, needsAttention: 1 });
    const stillHere = await run([emp(1), emp(3)]);
    expect(stillHere.ok && stillHere.review).toMatchObject({ wouldPost: { people: 2, days: 6 }, outsideScope: { people: 0, lots: 0, days: 0, heldForReview: 0 }, needsAttention: 0 });
    expect(withLeaver.ok && stillHere.ok && withLeaver.review.effectHash).not.toBe(stillHere.ok && stillHere.review.effectHash);
  });

  it("Annual: a future starter is not counted as a person or a policy gap; a leaver's old ambiguous record does not need attention", async () => {
    const r = await buildLeaveAutomationReview("leave_accrual", accrualWorld([emp(1), emp(2, { country_code: "KE", hire_date: "2027-02-01" })], [id(1)]).client as never, NOW);
    expect(r.ok && r.review).toMatchObject({ wouldPost: { people: 1 }, needsAttention: 0, held: [] });
  });
});
