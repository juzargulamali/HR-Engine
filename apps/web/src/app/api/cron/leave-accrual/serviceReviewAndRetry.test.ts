import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";
import { countServiceReview, isInScope, serviceReviewStatus } from "@/lib/cron/eligibility";
import { planCompDayExpiry, type ExpiryEmployee, type ExpiryLedgerRow } from "@/lib/cron/compExpiryPlanner";

/**
 * HR Batch 1, F9 / F10 / Q03 / Q06, ISOLATED: the admin client is a MOCK (stubAdmin, no database, no schedule, no switch is changed). People are FICTIONAL.
 *  - a status label alone does not decide: people recorded as on leave or suspended are never accrued for by the run and never silently dropped; they are counted
 *    apart (on leave / suspended) as waiting for HR's service review;
 *  - a run that is repeated in the same month posts nothing more, and a run that was missed catches up with the SAME amount once, against the SAME confirmation:
 *    the confirmed cut-off is never moved by a retry.
 */
const SECRET = "test-cron-secret";
const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const POLICY = "22222222-2222-2222-2222-222222222221";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
type Emp = { id: string; company_id: string; country_code: string; hire_date: string; created_at: string; employment_status: string; deleted_at: string | null };
const emp = (n: number, o: Partial<Emp> = {}): Emp => ({ id: id(n), company_id: A, country_code: "AE", hire_date: "2024-01-01", created_at: "2025-03-01T08:00:00Z", employment_status: "active", deleted_at: null, ...o });
const confirmation = (n: number) => ({ id: `c000000${n}-0000-0000-0000-000000000000`, employee_id: id(n), boundary_at: "2026-12-19T10:00:00Z", entitlement_covered: 60, basis_missing_reason: null });
const accrual = (n: number, txnDate: string) => ({ id: `g${n}`, employee_id: id(n), leave_type_code: "annual", entry_type: "accrual", amount_days: 30, reference_type: "policy_run", reversal_of_id: null, txn_date: txnDate, created_at: `${txnDate}T05:00:00Z` });

function world(employees: Emp[], ledger: ReturnType<typeof accrual>[] = []) {
  return stubAdmin({
    tables: {
      policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
      policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
      employees,
      employment_contracts: [],
      leave_balances: [],
      leave_ledger: () => ledger,
      leave_balance_confirmations: employees.map((e) => confirmation(Number(e.id.slice(-12)))),
    },
    rpc: {
      automation_job_enabled: () => ({ data: true, error: null }),
      automation_record_run: () => ({ data: null, error: null }),
      leave_accrual_post_batch: (args) => ({ data: { results: (args.p_rows as unknown[]).map(() => ({ outcome: "posted" })) }, error: null }),
    },
  });
}
const get = (stub: ReturnType<typeof world>, qs = "") => {
  vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
  return GET(new Request(`https://example.test/api/cron/leave-accrual${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));
};
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const batches = (stub: ReturnType<typeof world>) => stub.calls.rpcs.filter((r) => r.fn === "leave_accrual_post_batch").flatMap((r) => r.args.p_rows as Array<Record<string, unknown>>);
const runRecords = (stub: ReturnType<typeof world>) => stub.calls.rpcs.filter((r) => r.fn === "automation_record_run").map((r) => r.args.p_counts as Record<string, unknown>);

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.useFakeTimers();
  at("2027-01-01T12:00:00Z");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the status label alone does not decide (F9, Q03)", () => {
  const NOW = new Date("2027-01-01T12:00:00Z");
  it("on leave and suspended are told apart from each other, from active, and from people who left, were removed or have not started", () => {
    expect(serviceReviewStatus({ employment_status: "on_leave", hire_date: "2024-01-01", country_code: "AE" }, NOW)).toBe("on_leave");
    expect(serviceReviewStatus({ employment_status: "suspended", hire_date: "2024-01-01", country_code: "AE" }, NOW)).toBe("suspended");
    for (const other of [
      { employment_status: "active", hire_date: "2024-01-01" },
      { employment_status: "terminated", hire_date: "2024-01-01" },
      { employment_status: "on_leave", hire_date: "2024-01-01", deleted_at: "2026-12-01T00:00:00Z" },
      { employment_status: "suspended", hire_date: "2027-06-01" }, // has not started
      { employment_status: "on_leave", hire_date: null },
      { employment_status: null },
      {},
    ]) expect(serviceReviewStatus({ country_code: "AE", ...other }, NOW)).toBeNull();
    // neither status is "in scope" for an automatic posting
    expect(isInScope({ employment_status: "on_leave", hire_date: "2024-01-01", country_code: "AE" }, NOW)).toBe(false);
    expect(isInScope({ employment_status: "suspended", hire_date: "2024-01-01", country_code: "AE" }, NOW)).toBe(false);
    expect(countServiceReview([{ employment_status: "on_leave" }, { employment_status: "on_leave" }, { employment_status: "suspended" }, { employment_status: "active" }, { employment_status: "terminated" }], NOW)).toEqual({ onLeave: 2, suspended: 1 });
  });

  it("the accrual run posts for the active person only; the person on leave and the suspended person are reported apart as waiting for HR, not dropped and not posted", async () => {
    const stub = world([emp(1), emp(2, { employment_status: "on_leave" }), emp(3, { employment_status: "suspended" }), emp(4, { employment_status: "on_leave" })]);
    const preview = await (await get(stub, "?mode=preview")).json();
    expect(preview.serviceReviewPending).toEqual({ onLeave: 2, suspended: 1 });
    expect(preview.postings.map((p: { employeeId: string }) => p.employeeId)).toEqual([id(1)]);
    expect(preview.policyGaps).toEqual([]);
    expect(JSON.stringify(preview.held_for_hr_reconciliation)).not.toContain(id(2)); // not an ordinary hold either: a separate, visible count
    expect(stub.calls.rpcs.filter((r) => r.fn === "leave_accrual_post_batch")).toEqual([]); // a preview writes nothing

    const run = world([emp(1), emp(2, { employment_status: "on_leave" }), emp(3, { employment_status: "suspended" })]);
    const body = await (await get(run)).json();
    expect(batches(run).map((r) => r.employee_id)).toEqual([id(1)]);
    expect(body.serviceReviewPending).toEqual({ onLeave: 1, suspended: 1 });
    expect(runRecords(run)[0]).toMatchObject({ service_review_on_leave: 1, service_review_suspended: 1 });
  });

  it("nobody on leave or suspended means the count is zero, said as zero for both", async () => {
    const body = await (await get(world([emp(1)]), "?mode=preview")).json();
    expect(body.serviceReviewPending).toEqual({ onLeave: 0, suspended: 0 });
  });

  it("Recovery expiry: lapsed credits of people on leave or suspended are never expired by the run, and are counted apart from people who left", () => {
    const person = (n: number, status: string): ExpiryEmployee => ({ id: id(n), company_id: A, country_code: "AE", employment_status: status, hire_date: "2024-01-01", deleted_at: null });
    const lot = (n: number): ExpiryLedgerRow => ({ id: `c${n}`, employee_id: id(n), entry_type: "earned", days: 2, txn_date: "2026-01-01", expiry_date: "2026-06-30", reference_id: null, reversal_of_id: null, created_at: "2026-01-01T08:00:00Z" });
    const p = planCompDayExpiry({ now: new Date("2026-12-19T12:00:00Z"), employees: [person(1, "active"), person(2, "on_leave"), person(3, "suspended"), person(4, "terminated")], entries: [lot(1), lot(2), lot(3), lot(4)], confirmedEmployeeIds: new Set([1, 2, 3, 4].map(id)) });
    expect(p.postings.map((x) => x.employeeId)).toEqual([id(1)]);
    expect(p.outsideScope).toMatchObject({ people: 3, lots: 3, days: 6 });
    expect(p.outsideScopeByStatus).toEqual({ onLeave: 1, suspended: 1, other: 1 });
  });
});

describe("a repeated or late run never credits twice and never moves the confirmed cut-off (F10, Q06)", () => {
  it("the run on the 1st posts once; the same month's retries (the 8th, the 15th) post nothing more", async () => {
    const first = world([emp(1)]);
    expect((await (await get(first)).json()).entriesPosted).toBe(1);
    const [posted] = batches(first);
    expect(posted).toMatchObject({ amount_days: 30, idempotency_key: `accrual:${id(1)}:annual:2027-01`, expected_confirmation_id: confirmation(1).id, entitlement_covered: 60 });

    for (const day of ["2027-01-08", "2027-01-15"]) {
      at(`${day}T12:00:00Z`);
      const retry = world([emp(1)], [accrual(1, "2027-01-01")]);
      const res = await get(retry);
      expect(res.status).toBe(200);
      expect((await res.json()).entriesPosted).toBe(0);
      expect(batches(retry)).toEqual([]);
    }
  });

  it("a retry in the same month after a FAILED first attempt uses the same request key, so the database can only ever keep one of them", async () => {
    const attempt1 = world([emp(1)]);
    await get(attempt1);
    at("2027-01-08T12:00:00Z");
    const attempt2 = world([emp(1)]); // nothing was recorded by the first attempt
    await get(attempt2);
    expect(batches(attempt2)[0]!.idempotency_key).toBe(batches(attempt1)[0]!.idempotency_key);
    expect(batches(attempt2)[0]!.amount_days).toBe(batches(attempt1)[0]!.amount_days);
  });

  it("a period that was missed is made up once with the amount that was owed, against the same confirmation; the next month owes nothing more", async () => {
    at("2027-02-15T12:00:00Z"); // January never ran
    const late = world([emp(1)]);
    await get(late);
    const [r] = batches(late);
    // the same 30 the January run would have posted: not 30 plus anything for the weeks that passed, and the confirmation (the cut-off) is the same one
    expect(r).toMatchObject({ amount_days: 30, expected_confirmation_id: confirmation(1).id, entitlement_covered: 60, entitlement_to_date: 90 });
    // KNOWN LIMIT (held for the owner, not changed here): the catch-up is dated the day it runs, not the first day of the period it was owed for.
    expect(r!.txn_date).toBe("2027-02-15");

    at("2027-03-01T12:00:00Z");
    const next = world([emp(1)], [accrual(1, "2027-02-15")]);
    expect((await (await get(next, "?mode=preview")).json()).wouldPost).toBe(0);
  });
});
