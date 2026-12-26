import { describe, expect, it } from "vitest";
import { leaveTypeLabel } from "./type-label";

describe("leaveTypeLabel", () => {
  it("names each kind the same way everywhere", () => {
    expect(leaveTypeLabel("annual")).toBe("Annual Leave");
    expect(leaveTypeLabel("sick")).toBe("Sick Leave");
    expect(leaveTypeLabel("unpaid_leave")).toBe("Unpaid Leave");
    expect(leaveTypeLabel("maternity")).toBe("Maternity Leave");
  });
  it("uses Recovery Leave for the recovery code and any comp-day spelling", () => {
    for (const c of ["recovery", "comp_day", "comp day", "Recovery"]) expect(leaveTypeLabel(c)).toBe("Recovery Leave");
  });
});
