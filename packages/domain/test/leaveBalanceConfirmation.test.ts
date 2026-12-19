import { describe, expect, it } from "vitest";
import { computeConfirmationBasis, confirmedAnnualAccrualDelta, confirmationDelta } from "../src/leaveBalanceConfirmation";
import { computeAnnualLeaveEntitlementToDate } from "../src/annualLeaveEntitlement";

describe("computeConfirmationBasis", () => {
  it("brief example: AE hire 2024-01-01, imported through 2026-12-19, covers 60 and grants nothing", () => {
    const b = computeConfirmationBasis({ countryCode: "AE", hireDate: "2024-01-01", confirmedThrough: "2026-12-19", mode: "imported_balance" });
    expect(b.ok && b.entitlementCovered).toBe(60);
    expect(b.ok && b.grantDue).toBe(0);
    // at the next anniversary the existing calculator says 90: the run owes 30, once
    expect(computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: "2024-01-01", asOfDate: "2027-01-01" })).toBe(90);
    expect(confirmedAnnualAccrualDelta({ entitlementToDate: 90, entitlementCovered: 60, grantsAfterBoundary: 0, netBalance: 18, maxBalanceDays: null })).toBe(30);
    expect(confirmedAnnualAccrualDelta({ entitlementToDate: 90, entitlementCovered: 60, grantsAfterBoundary: 30, netBalance: 48, maxBalanceDays: null })).toBe(0);
  });
  it("a fresh start grants what the policy gives on the joining date (UAE: 0) and covers the same amount", () => {
    const b = computeConfirmationBasis({ countryCode: "AE", hireDate: "2026-12-19", confirmedThrough: "2026-12-19", mode: "fresh_start" });
    expect(b.ok && b.grantDue).toBe(b.ok && b.entitlementCovered);
  });
  it("refuses a date before employment, a fresh start on another day, an unsupported country and a blocked Poland history", () => {
    expect(computeConfirmationBasis({ countryCode: "AE", hireDate: "2024-01-01", confirmedThrough: "2023-12-31", mode: "imported_balance" }).ok).toBe(false);
    expect(computeConfirmationBasis({ countryCode: "AE", hireDate: "2024-01-01", confirmedThrough: "2024-02-01", mode: "fresh_start" }).ok).toBe(false);
    expect(computeConfirmationBasis({ countryCode: "IN", hireDate: "2024-01-01", confirmedThrough: "2026-01-01", mode: "imported_balance" }).ok).toBe(false);
    const pl = computeConfirmationBasis({ countryCode: "PL", hireDate: "2024-01-01", confirmedThrough: "2026-01-01", mode: "imported_balance" });
    expect(pl.ok).toBe(false);
  });
});

describe("confirmedAnnualAccrualDelta", () => {
  it("never tops up to lifetime entitlement and respects the cap using the net balance only for room", () => {
    expect(confirmedAnnualAccrualDelta({ entitlementToDate: 60, entitlementCovered: 60, grantsAfterBoundary: 0, netBalance: 3, maxBalanceDays: null })).toBe(0);
    expect(confirmedAnnualAccrualDelta({ entitlementToDate: 90, entitlementCovered: 60, grantsAfterBoundary: 0, netBalance: 40, maxBalanceDays: 50 })).toBe(10);
    expect(confirmedAnnualAccrualDelta({ entitlementToDate: 90, entitlementCovered: 60, grantsAfterBoundary: 0, netBalance: 60, maxBalanceDays: 50 })).toBe(0);
    expect(confirmedAnnualAccrualDelta({ entitlementToDate: Number.NaN, entitlementCovered: 0, grantsAfterBoundary: 0, netBalance: 0, maxBalanceDays: null })).toBe(0);
  });
});

describe("confirmationDelta", () => {
  it("is signed and exact to two decimals", () => {
    expect(confirmationDelta(18, 18)).toBe(0);
    expect(confirmationDelta(12.5, 15)).toBe(-2.5);
    expect(confirmationDelta(0.3, 0.1)).toBe(0.2);
  });
});
