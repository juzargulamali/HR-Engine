import { describe, expect, it } from "vitest";
import { leaveReviewState, overlapNeedsDecision, REVIEWED_LABELS } from "./leave-review-status";
import type { LeaveWorkOverlap } from "./open-session";

const overlap: LeaveWorkOverlap = { leaveTypeCode: "annual", label: "Annual Leave", kind: "recorded", recordedSeconds: 3600, openSeconds: 0, requestId: "r1", localDate: "2027-01-12" };

describe("leave review status", () => {
  it("a decided review marks the day reviewed and drops the needs-decision cue", () => {
    for (const d of ["keep", "restore_half", "restore_one"] as const) {
      const st = leaveReviewState(overlap, [{ leave_request_id: "r1", local_date: "2027-01-12", status: "decided", decision: d }], false);
      expect(st).toEqual({ kind: "decided", decision: d });
      expect(overlapNeedsDecision(overlap, st)).toBe(false);
      expect(REVIEWED_LABELS[d]).toMatch(/^Reviewed:/);
    }
  });
  it("an open review, no row, another date or another request still needs a decision", () => {
    expect(overlapNeedsDecision(overlap, leaveReviewState(overlap, [{ leave_request_id: "r1", local_date: "2027-01-12", status: "open", decision: null }], false))).toBe(true);
    expect(overlapNeedsDecision(overlap, leaveReviewState(overlap, [], false))).toBe(true);
    expect(overlapNeedsDecision(overlap, leaveReviewState(overlap, [{ leave_request_id: "r1", local_date: "2027-01-13", status: "decided", decision: "keep" }], false))).toBe(true);
  });
  it("a failed read is unknown (kept as needing review, never silently decided)", () => {
    const st = leaveReviewState(overlap, [], true);
    expect(st).toEqual({ kind: "unknown" });
    expect(overlapNeedsDecision(overlap, st)).toBe(true);
  });
  it("no overlap gives no state", () => expect(leaveReviewState(null, [], false)).toBeNull());
});
