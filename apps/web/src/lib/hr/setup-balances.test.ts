import { describe, expect, it } from "vitest";
import { computeSetup, remainingSteps, setupSummary, type SetupInput } from "./setup";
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
    expect(step("confirmed", "pending").status).toBe("optional");
    expect(step("pending", "confirmed").status).toBe("optional");
  });
  it("pending never blocks: it is optional and not counted as a step to do", () => {
    const steps = computeSetup(base);
    expect(steps.find((s) => s.key === "opening_balances")!.status).toBe("optional");
    expect(setupSummary(steps).text).toBe("Setup complete");
    expect(remainingSteps(steps)).toEqual([]);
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
