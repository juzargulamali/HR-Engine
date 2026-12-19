import { describe, expect, it } from "vitest";
import { computeExceptions, computeSetup, remainingSteps, type SetupInput } from "./setup";
import { balanceShortcutLabel, overallBalanceStatus, type BalanceStatus } from "./leaveBalances";
import { buildOnboarding } from "./onboarding";
import { idsWithStatus, readBalanceStatuses, rowOverall, type BalanceStatusRow } from "./leaveBalanceData";

/**
 * ONE answer for the Recovery balance status. The database function hr_leave_balance_status is the only place the rule lives (a Recovery balance made ONLY of deliberately undated,
 * already-reviewed credits is `confirmed`; genuine unresolved history stays `needs_review`; nobody confirmed yet is `pending`). The app holds no second copy: every consumer below
 * (the directory status and filter, the shortcut, the setup step, the Employees flag, the onboarding step) reads that one answer, so for the same database rows they cannot disagree.
 * FICTIONAL people.
 */
const row = (n: number, annual: BalanceStatus, recovery: BalanceStatus): BalanceStatusRow => ({ employee_id: `e${n}`, company_id: "c1", annual_status: annual, annual_reason: null, recovery_status: recovery, recovery_reason: null, annual_confirmed_through: null, recovery_confirmed_through: null, hire_date: "2024-01-01", country_code: "AE" });
const reviewedUndated = row(1, "confirmed", "confirmed"); // what the database answers for a reviewed undated credit alone
const unresolved = row(2, "confirmed", "needs_review"); // what it answers for genuine unresolved history
const input = (r: BalanceStatusRow): SetupInput => ({
  employeeId: r.employee_id, employmentStatus: "active", removed: false,
  counts: { contracts: 1, compensation: 1, identityDocuments: 1, employeeDocuments: 0 },
  leaveBalances: { annual: r.annual_status, recovery: r.recovery_status },
  linkedUserId: "u1", viewerCanInvite: false, viewerCanOpenAccess: true,
});
const balanceStep = (r: BalanceStatusRow) => computeSetup(input(r)).find((s) => s.key === "opening_balances")!;

describe("a Recovery balance of only reviewed, deliberately undated credits is confirmed everywhere", () => {
  it("the combined status, filter and shortcut all say confirmed", async () => {
    const read = await readBalanceStatuses({ rpc: async () => ({ data: [reviewedUndated, unresolved], error: null }) });
    expect(rowOverall(reviewedUndated)).toBe("confirmed");
    expect(idsWithStatus(read.byEmployee!, "confirmed")).toEqual(["e1"]);
    expect(idsWithStatus(read.byEmployee!, "needs_review")).toEqual(["e2"]);
    expect(balanceShortcutLabel("Test Person", "confirmed", "confirmed")).toContain("confirmed; review or correct");
  });
  it("the setup / onboarding step is Done, not on the to-do list, and the Employees flag does not appear", () => {
    const steps = computeSetup(input(reviewedUndated));
    const s = steps.find((x) => x.key === "opening_balances")!;
    expect(s.status).toBe("done");
    expect(s.detail).toContain("Annual and Recovery balances are confirmed");
    expect(remainingSteps(steps).map((x) => x.key)).not.toContain("opening_balances");
    const ex = computeExceptions({ employeeId: "e1", employmentStatus: "active", removed: false, jobTitle: "Rigger", managerId: "m", managerNotExpected: true, steps, expiredDocuments: 0, expiringDocuments: 0, scheduledChanges: 0 });
    expect(ex).toEqual([]);
  });
});

describe("genuine unresolved Recovery history stays 'needs review' everywhere", () => {
  it("the step is To do with 'Review balances', the shortcut names Recovery, the overall status is needs review", () => {
    const s = balanceStep(unresolved);
    expect(s).toMatchObject({ status: "todo", actionLabel: "Review balances" });
    expect(s.detail).toContain("Recovery Leave needs review");
    expect(overallBalanceStatus("confirmed", "needs_review")).toBe("needs_review");
    expect(balanceShortcutLabel("Test Person", "confirmed", "needs_review")).toContain("Recovery Leave needs review");
  });
  it("a person nobody has confirmed yet is still 'Confirm leave balances' (pending), not 'Review balances'", () => {
    const s = balanceStep(row(3, "pending", "pending"));
    expect(s).toMatchObject({ status: "todo", actionLabel: "Confirm leave balances" });
  });
});

describe("the onboarding page shows the same step", () => {
  const CO = "00000000-0000-4000-8000-00000000000a";
  const onboarding = (r: BalanceStatusRow) =>
    buildOnboarding({
      employee: { id: r.employee_id, companyId: CO, fullName: "Riya Rigger", removed: false, terminated: false, linkedUserId: null },
      companyNames: new Map([[CO, "Enginious UAE"]]),
      setup: computeSetup(input(r)),
      plan: { inviteEmail: "new.hire@example.test", hrRoles: [], modules: [] },
      snapshot: null,
      accountExistsForEmail: false,
      viewer: { grants: [{ role: "hr_admin", companyId: CO, countryCode: null }], moduleGrants: [] },
    }).balances;
  it("a reviewed undated credit alone: Done", () => {
    expect(onboarding(reviewedUndated)).toMatchObject({ status: "done" });
  });
  it("unresolved Recovery history: To do, 'Review balances'", () => {
    expect(onboarding(unresolved)).toMatchObject({ status: "todo", actionLabel: "Review balances" });
  });
});
