import { describe, expect, it } from "vitest";
import { claimPayrollText, type ClaimPosition } from "./claim-position";

const p = (over: Partial<ClaimPosition>): ClaimPosition => ({ claim_id: "c", payroll_position: "not_on_a_run", run_id: null, period_month: null, period_year: null, run_status: null, sent_at: null, ...over });

describe("claimPayrollText", () => {
  it("says each position separately and never 'no further action needed'", () => {
    expect(claimPayrollText(p({}), false)).toBe("Approved. Not on a payroll run yet.");
    expect(claimPayrollText(p({ payroll_position: "on_a_run_not_sent", period_month: 2, period_year: 2030, run_status: "pending_approval" }), false)).toBe("Approved. Included in the 2/2030 payroll run (pending approval, not sent yet).");
    expect(claimPayrollText(p({ payroll_position: "on_a_sent_run", period_month: 2, period_year: 2030, run_status: "approved", sent_at: "2030-03-02T08:00:00Z" }), false))
      .toBe("Approved. On the 2/2030 payroll run, marked as sent on 2030-03-02. Sent is not proof of payment: Finance confirms payment outside this app.");
    for (const text of [claimPayrollText(p({}), false), claimPayrollText(undefined, true)]) expect(text).not.toMatch(/no further action/i);
  });
  it("a failed or missing read says it could not be loaded, not that the claim is off payroll", () => {
    expect(claimPayrollText(undefined, false)).toBe("Approved. Its place on payroll could not be loaded.");
    expect(claimPayrollText(p({}), true)).toBe("Approved. Its place on payroll could not be loaded.");
  });
});
