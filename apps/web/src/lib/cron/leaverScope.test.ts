import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { planCompDayExpiry, type ExpiryEmployee, type ExpiryLedgerRow } from "@/lib/cron/compExpiryPlanner";
import { loadAndPlan } from "@/lib/cron/annualAccrualLoad";
import { planAnnualAccrual } from "@/lib/cron/annualAccrualPlanner";
import { stubAdmin } from "@/lib/cron/testing/stubAdmin";

/**
 * ONE scope rule (apps/web/src/lib/cron/eligibility.ts, twin of lbc_employee_in_scope): active, not deleted, hire date reached on the COUNTRY's local date.
 * A person outside it is never a posting, in any confirmation state (a confirmed leaver included), and is shown to the owner as an aggregate. FICTIONAL people.
 */
const NOW = new Date("2026-12-19T12:00:00Z");
const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const person = (n: number, o: Partial<ExpiryEmployee> = {}): ExpiryEmployee => ({ id: id(n), company_id: A, country_code: "AE", employment_status: "active", hire_date: "2024-01-01", deleted_at: null, ...o });
const lot = (employee: number, creditId: string, o: Partial<ExpiryLedgerRow> = {}): ExpiryLedgerRow => ({ id: creditId, employee_id: id(employee), entry_type: "earned", days: 2, txn_date: "2026-01-01", expiry_date: "2026-06-30", reference_id: null, reversal_of_id: null, created_at: "2026-01-01T08:00:00Z", ...o });
const plan = (employees: ExpiryEmployee[], entries: ExpiryLedgerRow[], confirmed: number[]) => planCompDayExpiry({ now: NOW, employees, entries, confirmedEmployeeIds: new Set(confirmed.map(id)) });

describe("Recovery expiry: a person outside the scope is never a posting, even with a current Recovery confirmation", () => {
  it("a CONFIRMED leaver's lapsed credit is not planned as a posting; it is counted once in the outside-scope aggregate", () => {
    const p = plan([person(1), person(2, { employment_status: "terminated" })], [lot(1, "c1"), lot(2, "c2")], [1, 2]);
    expect(p.postings.map((x) => x.employeeId)).toEqual([id(1)]);
    expect(p.outsideScope).toEqual({ people: 1, lots: 1, days: 2, heldForReview: 0 });
  });
  it("a deleted person and a future starter are outside the scope too (confirmed or not)", () => {
    const p = plan([person(1), person(2, { deleted_at: "2026-12-01T00:00:00Z" }), person(3, { hire_date: "2027-03-01" }), person(4, { employment_status: "resigned" })], [lot(1, "c1"), lot(2, "c2"), lot(3, "c3"), lot(4, "c4")], [2, 4]);
    expect(p.postings.map((x) => x.employeeId)).toEqual([]);
    expect(p.outsideScope).toEqual({ people: 3, lots: 3, days: 6, heldForReview: 0 });
    // the active person has no confirmation: held (confirmation_pending), and NOT part of the outside-scope count
    expect(p.pendingConfirmation).toEqual({ people: 1, days: 2 });
  });
  it("a suspect (ambiguous) lot of someone outside the scope is counted as held for review in the same aggregate, once, and is not in the ordinary held list", () => {
    // a spend decided AFTER the credit lapsed: the days it consumed are ambiguously placed, so the credit is suspect (held, never swept)
    const entries = [lot(2, "c2", { days: 5 }), lot(2, "r2", { entry_type: "redeemed", days: -2, expiry_date: null, txn_date: "2026-07-15", created_at: "2026-07-15T08:00:00Z" })];
    const p = plan([person(2, { employment_status: "terminated" })], entries, [2]);
    expect(p.outsideScope).toEqual({ people: 1, lots: 1, days: 3, heldForReview: 1 });
    expect(p.postings).toEqual([]);
    expect(p.held).toEqual([]);
  });
  it("the scope is judged on the COUNTRY's local date: the same hire date has been reached in Dubai but not yet in Warsaw", () => {
    const edge = new Date("2026-12-19T21:00:00Z"); // 2026-12-20 01:00 in Dubai, still 2026-12-19 22:00 in Warsaw
    const employees = [person(1, { country_code: "AE", hire_date: "2026-12-20" }), person(2, { country_code: "PL", hire_date: "2026-12-20" })];
    const p = planCompDayExpiry({ now: edge, employees, entries: [lot(1, "c1"), lot(2, "c2")], confirmedEmployeeIds: new Set([id(1), id(2)]) });
    expect(p.postings.map((x) => x.employeeId)).toEqual([id(1)]);
    expect(p.outsideScope.people).toBe(1);
  });
});

describe("Annual accrual: only people inside the scope are loaded, counted or planned", () => {
  const POLICY = "22222222-2222-4222-8222-222222222221";
  const tables = (employees: unknown[]) => ({
    policy_versions: [{ id: POLICY, country_code: "AE", effective_from: "2020-01-01", effective_to: null }],
    policy_leave_types: [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }],
    employees,
    employment_contracts: [],
    leave_balances: [],
    leave_ledger: [],
    leave_balance_confirmations: [],
  });
  const e = (n: number, o: Record<string, unknown> = {}) => ({ id: id(n), company_id: A, country_code: "AE", hire_date: "2024-01-01", created_at: "2023-12-20T08:00:00Z", ...o });

  it("a future starter in a country WITHOUT a policy is not a policy gap (they are not counted yet)", async () => {
    const stub = stubAdmin({ tables: tables([e(1), e(2, { country_code: "KE", hire_date: "2027-02-01" })]) });
    const loaded = await loadAndPlan(stub.client as never, NOW);
    expect(loaded.ok && loaded.policyGaps).toEqual([]);
  });
  it("a gap is still reported for a started person in a country without a policy (the exclusion is only for the not-started)", async () => {
    const stub = stubAdmin({ tables: tables([e(1), e(2, { country_code: "KE", hire_date: "2026-02-01" })]) });
    const loaded = await loadAndPlan(stub.client as never, NOW);
    expect(loaded.ok && loaded.policyGaps).toEqual([{ countryCode: "KE", reason: "no_active_policy", employees: 1 }]);
  });
  it("the planner itself refuses an out-of-scope person it is handed (never a posting, never a hold)", () => {
    const planned = planAnnualAccrual({
      now: NOW,
      employees: [{ id: id(3), company_id: A, country_code: "AE", hire_date: "2024-01-01", created_at: "2023-12-20T08:00:00Z", employment_status: "terminated" } as never, { id: id(4), company_id: A, country_code: "AE", hire_date: "2027-01-01", created_at: "2026-12-01T08:00:00Z" }],
      leaveTypesByCountry: new Map([["AE", [{ policy_version_id: POLICY, leave_type_code: "annual", accrual_method: "per_service_year", accrual_rate_per_period: null, max_balance_days: null, min_service_days_to_accrue: 0 }]]]),
      fteFractionHistoryByEmployee: new Map(),
      fteSignatureByEmployee: new Map(),
      alreadyAccruedKeys: new Set(),
      balanceByKey: new Map(),
      historyRows: [],
      confirmations: [{ id: "c-1", employeeId: id(3), leaveTypeCode: "annual", boundaryAt: "2026-01-01T00:00:00Z", entitlementCovered: 0, basisMissingReason: null }],
    });
    expect(planned.postings).toEqual([]);
    expect(planned.held).toEqual([]);
    expect(planned.accounts).toEqual([]);
  });
});
