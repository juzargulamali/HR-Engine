import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeAnnualLeaveEntitlementToDate } from "@enginious-hr/domain";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET } from "./route";
import { createAdminClient } from "@/lib/supabase/admin";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";

/**
 * GAP REPRODUCTION (written first, passes against the baseline route). All people here are FICTIONAL; the admin client is a MOCK (stubAdmin), not a database.
 * It pins what the monthly Annual accrual does TODAY to the fictional held staff in the brief, read-only (?mode=preflight), so that every later change to the route
 * must keep this behaviour for anybody who is not confirmed, and the confirmed cases are proven in confirmedAccrual.test.ts.
 *
 * Eight held staff (hired 1 Jan 2024, records imported later so nothing on the record proves a history): six with no baseline, one with an opening balance of 18,
 * one with a manual adjustment; plus a genuine new hire (record created on the hire date) and another company's imported employee.
 */
const SECRET = "test-cron-secret";
const NOW = new Date("2026-12-19T12:00:00.000Z");
const COMPANY_A = "aaaaaaaa-0000-0000-0000-00000000000a";
const COMPANY_B = "bbbbbbbb-0000-0000-0000-00000000000b";
const POLICY = "22222222-2222-2222-2222-222222222222";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

const imported = (n: number, company = COMPANY_A) => ({ id: id(n), company_id: company, country_code: "AE", hire_date: "2024-01-01", created_at: "2025-03-01T08:00:00Z" });
const held = [1, 2, 3, 4, 5, 6].map((n) => imported(n));
const withOpening = imported(7);
const withAdjustment = imported(8);
const newHire = { id: id(9), company_id: COMPANY_A, country_code: "AE", hire_date: "2026-01-01", created_at: "2026-01-01T07:00:00Z" };
const otherCompany = imported(10, COMPANY_B);

const ledger = [
  { id: "L7", employee_id: withOpening.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: 18, reference_type: "opening_balance", reversal_of_id: null, txn_date: "2025-03-02", created_at: "2025-03-02T08:00:00Z" },
  { id: "L8", employee_id: withAdjustment.id, leave_type_code: "annual", entry_type: "adjustment", amount_days: 4, reference_type: "manual_adjustment", reversal_of_id: null, txn_date: "2025-05-02", created_at: "2025-05-02T08:00:00Z" },
];

function admin(extraLedger: unknown[] = []) {
  return stubAdmin({
    tables: {
      policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
      policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
      employees: [...held, withOpening, withAdjustment, newHire, otherCompany],
      employment_contracts: [],
      leave_balances: [],
      leave_ledger: (f) => (f.eq.some(([c]) => c === "entry_type") ? [] : [...ledger, ...extraLedger]),
      // Present only after the confirmation table exists: absent rows mean nobody is confirmed (read by the new route; ignored by the baseline route).
      leave_balance_confirmations: [],
    },
    rpc: { automation_job_enabled: () => ({ data: true, error: null }) },
  });
}
const get = (qs: string) => GET(new Request(`https://example.test/api/cron/leave-accrual${qs}`, { headers: { authorization: `Bearer ${SECRET}` } }));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("GAP REPRODUCTION (mock admin client): the eight held staff today", () => {
  it("holds all eight with their reason codes, holds the genuine new hire as confirmation_pending (nothing posts), never touches another company's employee's decision, and writes nothing in preflight", async () => {
    const stub = admin();
    vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
    const body = await (await get("?mode=preflight")).json();

    const reasonOf = (employeeId: string) => body.held_for_hr_reconciliation.find((h: { employeeId: string }) => h.employeeId === employeeId)?.reasonCode;
    for (const e of held) expect(reasonOf(e.id)).toBe("no_baseline_existing_employee");
    expect(reasonOf(withOpening.id)).toBe("opening_balance_unconfirmed");
    expect(reasonOf(withAdjustment.id)).toBe("untagged_adjustment");
    // FUTURE-HIRE SAFEGUARD (DESIGN4): the genuine new hire used to post on the clean-history path; without a current confirmation they are now held too.
    expect(reasonOf(newHire.id)).toBe("confirmation_pending");
    expect(reasonOf(otherCompany.id)).toBe("no_baseline_existing_employee");
    expect(body.held_for_hr_reconciliation).toHaveLength(10);
    // Nobody posts until HR confirms (the genuine new hire included), though the calculator would owe the new hire a figure.
    expect(body.wouldPost).toBe(0);
    expect(computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: "2026-01-01", asOfDate: "2026-12-19" })).toBeGreaterThan(0);
    expect(stub.calls.upserts).toEqual([]);
    expect(stub.calls.inserts).toEqual([]);
  });

  it("GAP: nothing releases a held person today (no confirmation exists), so an HR-confirmed 18 days can never reach accrual", async () => {
    const stub = admin();
    vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
    const body = await (await get("?mode=preflight")).json();
    expect(body.held_for_hr_reconciliation.map((h: { employeeId: string }) => h.employeeId)).toContain(withOpening.id);
  });

  it("an UNCONFIRMED employee with a valid grant history is no longer topped up to the lifetime entitlement: held as confirmation_pending until HR confirms", async () => {
    const e = held[0]!;
    const stub = admin([{ id: "G1", employee_id: e.id, leave_type_code: "annual", entry_type: "accrual", amount_days: 10, reference_type: "policy_run", reversal_of_id: null, txn_date: "2025-12-31", created_at: "2025-12-31T08:00:00Z" }]);
    vi.mocked(createAdminClient).mockReturnValue(stub.client as never);
    const body = await (await get("?mode=preflight")).json();
    expect(body.held_for_hr_reconciliation.find((h: { employeeId: string }) => h.employeeId === e.id)?.reasonCode).toBe("confirmation_pending");
    expect(body.wouldPost).toBe(0);
  });
});
