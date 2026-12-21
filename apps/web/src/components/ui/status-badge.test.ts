import { describe, expect, it } from "vitest";
import { statusNextAction } from "./status-badge";

// The line under a request's status, as the person who made the request reads it.
describe("statusNextAction", () => {
  it("a submitted request says 'Awaiting approval.' only when a waiting approval step was read", () => {
    expect(statusNextAction("submitted", { queued: true })).toBe("Awaiting approval.");
    expect(statusNextAction("pending_approval", { queued: true })).toBe("Awaiting approval.");
  });
  it("without that evidence the status alone is not proof an approver received it", () => {
    for (const s of ["submitted", "pending_approval"]) {
      expect(statusNextAction(s)).toBe("Not confirmed with an approver yet.");
      expect(statusNextAction(s, { queued: false })).toBe("Not confirmed with an approver yet.");
      expect(statusNextAction(s)).not.toMatch(/approver's decision|Awaiting approval/);
      // The badge above the line already reads "submitted" / "pending approval": the line never repeats it.
      expect(statusNextAction(s).toLowerCase()).not.toContain(s.replace(/_/g, " "));
    }
    expect(statusNextAction("submitted")).not.toMatch(/enter the approval queue/);
  });
  it("a decided or draft request is never said to be awaiting approval", () => {
    for (const s of ["draft", "approved", "rejected", "cancelled"]) expect(statusNextAction(s, { queued: true })).not.toBe("Awaiting approval.");
  });
  it("the approver's own line is unchanged", () => {
    expect(statusNextAction("pending_approval", { asApprover: true })).toBe("Awaiting your decision below.");
  });
});
