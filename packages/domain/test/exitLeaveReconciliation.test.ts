import { describe, expect, it } from "vitest";
import { computeFinalSettlement, reconcileExitLeave, SETTLEMENT_METHOD_NOT_VALIDATED, type ExitLeaveLedgerRow } from "../src/finalSettlement";

// HR Batch 1 (R0C, Session A finding F4, owner answer Q04): leave earned between the last posting and the last employment date.
// Every person and figure is fictional. Each expected number is derived by hand in the comment beside it from the posting rules the repository
// already holds (packages/domain/src/annualLeaveEntitlement.ts): it is not read back from the function under test.
let seq = 0;
const row = (txnDate: string, amountDays: number, entryType = "accrual", extra: Partial<ExitLeaveLedgerRow> = {}): ExitLeaveLedgerRow => ({
  id: `row-${++seq}`, txnDate, amountDays, entryType, referenceType: null, reversalOfId: null, ...extra,
});

describe("the reported gap (F4): a leaver just before a posting", () => {
  // Hired 15 Jan 2025 in the UAE. The 1 Jan 2026 posting saw 11 completed months: 11 x 2 = 22 days credited.
  // On 15 Jan 2026 the first year completes: 30 days are due. The person's last day is 20 Jan 2026, before the 1 Feb posting.
  const ledger = [row("2026-01-01", 22)];

  it("the ledger alone understates the settlement: it holds 22 days although 30 are due", () => {
    const ledgerBalance = ledger.reduce((t, r) => t + r.amountDays, 0);
    expect(ledgerBalance).toBe(22);
    // What the old screen did: pay the ledger balance, with nothing to say eight days were missing.
    expect(computeFinalSettlement({ hireDate: "2025-01-15", terminationDate: "2026-01-20", dailyRate: 300, unusedLeaveDays: ledgerBalance, pendingApprovedReimbursements: 0, outstandingLoans: 0, eosbPolicy: null }).leaveEncashmentAmount).toBe(6600);
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2025-01-15", lastEmploymentDate: "2026-01-20", ledgerRows: ledger });
    expect(r).toMatchObject({ status: "difference", balanceDays: 22, entitlementThroughExit: 30, creditedDays: 22, differenceDays: 8 });
  });

  it("the days after the last whole step have no validated rule: a note, never a number", () => {
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2025-01-15", lastEmploymentDate: "2026-01-20", ledgerRows: ledger });
    expect(r.partPeriod).toEqual({ from: "2026-01-15", to: "2026-01-20", note: SETTLEMENT_METHOD_NOT_VALIDATED });
    expect(SETTLEMENT_METHOD_NOT_VALIDATED).toBe("method not validated: local payroll reviewer and HR owner to confirm");
  });
});

describe("United Arab Emirates", () => {
  it("month end: the last day of the month completes a month the day before does not", () => {
    // Hired 31 Mar 2025. 30 Oct is 6 completed months (12 days); 31 Oct is 7 (14 days). Both had 12 posted on 1 Oct.
    const ledger = [row("2025-10-01", 12)];
    expect(reconcileExitLeave({ countryCode: "AE", periodStart: "2025-03-31", lastEmploymentDate: "2025-10-30", ledgerRows: ledger })).toMatchObject({ status: "reconciled", entitlementThroughExit: 12, differenceDays: 0 });
    expect(reconcileExitLeave({ countryCode: "AE", periodStart: "2025-03-31", lastEmploymentDate: "2025-10-31", ledgerRows: ledger })).toMatchObject({ status: "difference", entitlementThroughExit: 14, differenceDays: 2, partPeriod: null });
  });

  it("a missed posting shows as days due and not credited", () => {
    // Hired 10 Jan 2025. July posted 12 (6 months), August 2 more (7 months = 14). September was missed. Last day 12 Oct = 9 months = 18 due.
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2025-01-10", lastEmploymentDate: "2025-10-12", ledgerRows: [row("2025-07-10", 12), row("2025-08-10", 2)] });
    expect(r).toMatchObject({ status: "difference", entitlementThroughExit: 18, creditedDays: 14, differenceDays: 4 });
  });

  it("leave taken does not hide or create a difference: credits are compared, not the balance", () => {
    // Hired 1 Feb 2023, last day 1 Feb 2025: two years = 60 due, 60 credited, 25 taken, one cancelled day restored: balance 36.
    const taken = row("2024-06-01", -25, "deduction");
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2023-02-01", lastEmploymentDate: "2025-02-01", ledgerRows: [row("2024-02-01", 30), row("2025-02-01", 30), taken, row("2024-06-20", 1, "reversal", { reversalOfId: taken.id })] });
    expect(r).toMatchObject({ status: "reconciled", balanceDays: 36, creditedDays: 60, entitlementThroughExit: 60, differenceDays: 0 });
  });

  it("a posting that was reversed is not a credit", () => {
    // Hired 1 Feb 2024, last day 1 Feb 2025: 30 due. 30 posted, then reversed by mistake: 0 credited, 30 missing.
    const posted = row("2025-02-01", 30);
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2024-02-01", lastEmploymentDate: "2025-02-01", ledgerRows: [posted, row("2025-02-01", -30, "reversal", { reversalOfId: posted.id })] });
    expect(r).toMatchObject({ status: "difference", balanceDays: 0, creditedDays: 0, differenceDays: 30 });
  });

  it("rehire: the earlier period's days are reported apart and not counted again", () => {
    // First period: 30 credited, 10 taken, 20 left and settled outside OS. Second period from 1 Mar 2024; last day 15 Apr 2025 = 13 months = one year = 30 due.
    const ledger = [row("2022-12-31", 30), row("2023-03-10", -10, "deduction"), row("2025-03-01", 30)];
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2024-03-01", lastEmploymentDate: "2025-04-15", ledgerRows: ledger });
    expect(r).toMatchObject({ status: "reconciled", balanceDays: 30, earlierPeriodDays: 20, entitlementThroughExit: 30, creditedDays: 30, differenceDays: 0 });
    expect(r.reasons.join(" ")).toContain("payment is not tracked in OS");
    // Counting from the first hire date instead would have asked for 90 days (three completed years) and paid the settled 20 a second time.
    const wrong = reconcileExitLeave({ countryCode: "AE", periodStart: "2022-01-01", lastEmploymentDate: "2025-04-15", ledgerRows: ledger });
    expect(wrong).toMatchObject({ balanceDays: 50, entitlementThroughExit: 90 });
  });
});

describe("Saudi Arabia", () => {
  // Hired 10 Jun 2020: 21 days for each of the first five completed years, 30 from the sixth.
  it("the anniversary decides: the day before it the fifth year is not complete", () => {
    expect(reconcileExitLeave({ countryCode: "SA", periodStart: "2020-06-10", lastEmploymentDate: "2025-06-09", ledgerRows: [row("2025-01-01", 84)] })).toMatchObject({ status: "reconciled", entitlementThroughExit: 84, partPeriod: { from: "2024-06-10", to: "2025-06-09" } }); // 4 x 21
    expect(reconcileExitLeave({ countryCode: "SA", periodStart: "2020-06-10", lastEmploymentDate: "2025-06-10", ledgerRows: [row("2025-01-01", 84)] })).toMatchObject({ status: "difference", entitlementThroughExit: 105, differenceDays: 21, partPeriod: null }); // 5 x 21
  });
  it("the sixth year is credited at the higher rate", () => {
    expect(reconcileExitLeave({ countryCode: "SA", periodStart: "2020-06-10", lastEmploymentDate: "2026-06-10", ledgerRows: [row("2026-01-01", 105)] })).toMatchObject({ entitlementThroughExit: 135, differenceDays: 30 }); // 105 + 30
  });
});

describe("Poland", () => {
  const fullTime = [{ effectiveFrom: "2024-01-01", fteFraction: 1 }];
  it("the final year is proportional through the exit month, so a full-year posting is over-credited", () => {
    // Hired 1 Jan 2024 full time: 26 for 2024, 26 for 2025. Last day 10 Apr 2026: four months (a part month counts whole) = 4/12 x 26 = 8.67, rounded up to 9. Due 61.
    // The January posting credited the whole of 2026: 78 credited, so 17 were credited and not earned.
    const r = reconcileExitLeave({ countryCode: "PL", periodStart: "2024-01-01", lastEmploymentDate: "2026-04-10", fteFractionHistory: fullTime, ledgerRows: [row("2024-01-01", 26), row("2025-01-01", 26), row("2026-01-01", 26)] });
    expect(r).toMatchObject({ status: "difference", entitlementThroughExit: 61, creditedDays: 78, differenceDays: -17, partPeriod: null });
  });
  it("after the termination true-up the ledger agrees", () => {
    const r = reconcileExitLeave({ countryCode: "PL", periodStart: "2024-01-01", lastEmploymentDate: "2026-04-10", fteFractionHistory: fullTime,
      ledgerRows: [row("2024-01-01", 26), row("2025-01-01", 26), row("2026-01-01", 26), row("2026-04-10", -17, "adjustment", { referenceType: "termination_settlement" })] });
    expect(r).toMatchObject({ status: "reconciled", creditedDays: 61, differenceDays: 0, balanceDays: 61 });
  });
  it("a contract history that cannot price the period needs reconciliation: no figure is guessed", () => {
    const r = reconcileExitLeave({ countryCode: "PL", periodStart: "2024-01-01", lastEmploymentDate: "2026-04-10", ledgerRows: [row("2024-01-01", 26)] });
    expect(r).toMatchObject({ status: "needs_reconciliation", entitlementThroughExit: null, differenceDays: null });
    expect(r.reasons.length).toBeGreaterThan(0);
  });
});

describe("needs reconciliation, never zero", () => {
  it("a missing last employment date", () => {
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2024-01-01", lastEmploymentDate: null, ledgerRows: [row("2025-01-01", 30)] });
    expect(r).toMatchObject({ status: "needs_reconciliation", entitlementThroughExit: null, creditedDays: null, differenceDays: null });
    expect(r.reasons).toContain("the last employment date is not recorded");
  });
  it("an unconfirmed opening balance or manual adjustment", () => {
    const r = reconcileExitLeave({ countryCode: "AE", periodStart: "2024-01-01", lastEmploymentDate: "2025-01-01", ledgerRows: [row("2024-06-01", 12, "adjustment", { referenceType: "opening_balance" })] });
    expect(r).toMatchObject({ status: "needs_reconciliation", entitlementThroughExit: 30, creditedDays: null, differenceDays: null });
  });
  it("a country with no rule in the repository: method not validated", () => {
    const r = reconcileExitLeave({ countryCode: "QA", periodStart: "2024-01-01", lastEmploymentDate: "2025-01-01", ledgerRows: [row("2025-01-01", 30)] });
    expect(r).toMatchObject({ status: "needs_reconciliation", entitlementThroughExit: null, differenceDays: null });
    expect(r.reasons.join(" ")).toContain(SETTLEMENT_METHOD_NOT_VALIDATED);
  });
});
