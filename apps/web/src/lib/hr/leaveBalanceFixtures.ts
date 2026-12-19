import type { LeaveBalanceFacts } from "./leaveBalances";

/** Fictional facts for tests: Test Person, hired 2024-01-01, AE, 18 Annual days, 25 undated Recovery days, 2 days already deducted for approved future leave. */
export function makeFacts(over: { annual?: Partial<LeaveBalanceFacts["annual"]>; recovery?: Partial<LeaveBalanceFacts["recovery"]>; employee?: Partial<LeaveBalanceFacts["employee"]>; confirmed_through?: string } = {}): LeaveBalanceFacts {
  return {
    employee: { id: "11111111-1111-4111-8111-111111111111", full_name: "Test Person", company_id: "c1", company_name: "Test Co", hire_date: "2024-01-01", country_code: "AE", employment_status: "active", local_today: "2026-12-19", ...over.employee },
    confirmed_through: over.confirmed_through ?? "2026-12-19",
    evidence_token: "tok-1",
    annual: {
      status: "pending", reasons: [], ledger_net: 16, future_deducted_days: 2, figure_as_of_date: 18, pending_request_days: 1,
      has_ledger_history: true, has_opening_balance: false, has_untagged_adjustment: false, reconstructable: true, reconstruct_note: null, fresh_start_allowed: false,
      current: null, history: [], ...over.annual,
    },
    recovery: {
      status: "pending", reasons: [], spendable: 25, unclassified_days: 0, undated_days: 25,
      credits: [{ id: "22222222-2222-4222-8222-222222222222", remaining: 25, earned_date: null, expiry_date: null, undated: true, unclassified: false }],
      reconstructable: true, reconstruct_note: null, current: null, history: [], ...over.recovery,
    },
    automation_next: { annual: "At the next monthly run only the entitlement earned after 19 Dec 2026 is added (the job is off until the owner switches it on).", recovery: "No new days are created; expiry follows each credit's own date." },
  };
}
