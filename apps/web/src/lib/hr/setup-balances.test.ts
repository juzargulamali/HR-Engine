import { describe, expect, it } from "vitest";
import { computeExceptions, computeSetup, remainingSteps, setupSummary, type SetupInput } from "./setup";
import type { BalanceStatus } from "./leaveBalances";

const base: SetupInput = {
  employeeId: "e1", employmentStatus: "active", removed: false,
  counts: { contracts: 1, compensation: 1, identityDocuments: 1, employeeDocuments: 0 },
  leaveBalances: { annual: "pending", recovery: "pending" },
  linkedUserId: "u1", viewerCanInvite: false, viewerCanOpenAccess: true,
};
const step = (a: BalanceStatus, r: BalanceStatus, over: Partial<SetupInput> = {}) => computeSetup({ ...base, leaveBalances: { annual: a, recovery: r }, ...over }).find((s) => s.key === "opening_balances")!;

describe("setup step: Confirm leave balances", () => {
  it("keeps its key, anchor and link so existing links and the checklist still work", () => {
    const s = step("pending", "pending");
    expect(s.key).toBe("opening_balances");
    expect(s.label).toBe("Confirm leave balances");
    expect(s.href).toBe("/employees/e1?tab=leave&step=opening-balances");
  });
  it("is Done only when both Annual and Recovery are confirmed", () => {
    expect(step("confirmed", "confirmed").status).toBe("done");
    expect(step("confirmed", "pending").status).toBe("todo");
    expect(step("pending", "confirmed").status).toBe("todo");
  });
  it("pending is outstanding (To do, counted) until confirmed, but never blocks creating or setting up the employee", () => {
    const steps = computeSetup(base);
    expect(steps.find((s) => s.key === "opening_balances")!.status).toBe("todo");
    expect(setupSummary(steps).text).toBe("1 of 5 setup steps to do");
    expect(remainingSteps(steps).map((s) => s.key)).toEqual(["opening_balances"]);
    expect(steps.find((s) => s.key === "opening_balances")!.detail).toMatch(/nothing is blocked/);
  });
  it("a completed step stays Done when reopened, and offers only a correction", () => {
    const s = step("confirmed", "confirmed");
    expect(s.status).toBe("done");
    expect(s.actionLabel).toBe("Review or correct");
  });
  it("the Employees flag says plainly when only the leave balances are left, and links to the form", () => {
    const steps = computeSetup(base);
    const ex = computeExceptions({ employeeId: "e1", employmentStatus: "active", removed: false, jobTitle: "Rigger", managerId: "m", managerNotExpected: true, steps, expiredDocuments: 0, expiringDocuments: 0, scheduledChanges: 0 });
    expect(ex.find((x) => x.key === "setup")).toMatchObject({ label: "Leave balances to confirm", href: "/employees/e1?tab=leave&step=opening-balances" });
  });
  it("a non-HR viewer (no status) gets no balance step and no flag", () => {
    const steps = computeSetup({ ...base, leaveBalances: null });
    expect(computeExceptions({ employeeId: "e1", employmentStatus: "active", removed: false, jobTitle: "Rigger", managerId: "m", managerNotExpected: true, steps, expiredDocuments: 0, expiringDocuments: 0, scheduledChanges: 0 })).toEqual([]);
  });
  it("needs review is to do, with the reason in words", () => {
    const s = step("confirmed", "needs_review");
    expect(s.status).toBe("todo");
    expect(s.detail).toMatch(/Recovery Leave needs review/);
    expect(s.detail).toMatch(/Annual Leave confirmed/);
  });
  it("a viewer who cannot see the status gets no step (never 'to do')", () => {
    expect(computeSetup({ ...base, leaveBalances: null }).some((s) => s.key === "opening_balances")).toBe(false);
  });
  it("is not applicable for someone who has left", () => {
    expect(step("pending", "pending", { employmentStatus: "terminated" }).status).toBe("not_applicable");
  });
});
