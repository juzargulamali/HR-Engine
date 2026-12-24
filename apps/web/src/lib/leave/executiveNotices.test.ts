import { describe, expect, it } from "vitest";
import { parseExecutiveLeaveNotices } from "./executiveNotices";

// HR Batch 1 round 2 (Q13): the in-app notice for an all-companies executive's own leave. Pure parsing; fictional data.
const notice = (payload: Record<string, unknown>) => ({ id: "n1", created_at: "2026-12-01T08:00:00Z", payload: { leave_request_id: "r1", employee_name: "Fictional Chief", leave_type_code: "annual", start_date: "2027-01-04", end_date: "2027-01-05", total_days: 2, ...payload } });

describe("notices that an executive's leave was processed without a reviewer", () => {
  it("reads each notice, with days sent as a number or as text", () => {
    expect(parseExecutiveLeaveNotices([notice({}), { ...notice({ total_days: "0.5" }), id: "n2" }])).toEqual([
      { id: "n1", leaveRequestId: "r1", employeeName: "Fictional Chief", leaveTypeCode: "annual", startDate: "2027-01-04", endDate: "2027-01-05", totalDays: 2 },
      { id: "n2", leaveRequestId: "r1", employeeName: "Fictional Chief", leaveTypeCode: "annual", startDate: "2027-01-04", endDate: "2027-01-05", totalDays: 0.5 },
    ]);
    expect(parseExecutiveLeaveNotices([])).toEqual([]);
  });

  it("an answer that is not the expected list, or a notice with a missing part, is null (said as a failed read), never an empty list", () => {
    expect(parseExecutiveLeaveNotices(null)).toBeNull();
    expect(parseExecutiveLeaveNotices({})).toBeNull();
    expect(parseExecutiveLeaveNotices([notice({ employee_name: "" })])).toBeNull();
    expect(parseExecutiveLeaveNotices([notice({ total_days: "many" })])).toBeNull();
    expect(parseExecutiveLeaveNotices([{ id: "n1", payload: null }])).toBeNull();
  });
});
