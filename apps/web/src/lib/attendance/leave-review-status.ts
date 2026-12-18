import type { LeaveDayDecision } from "./leave-day-review";
import type { LeaveWorkOverlap } from "./open-session";

/** HR's review status for the work-on-leave day shown in a register row (one batched read of leave_day_reviews, HR only through row-level security). */
export type LeaveReviewState = { kind: "decided"; decision: LeaveDayDecision } | { kind: "open" } | { kind: "unknown" };

export interface LeaveReviewRowFact { leave_request_id: string; local_date: string; status: string; decision: string | null }

export const reviewKey = (requestId: string, localDate: string) => `${requestId}:${localDate}`;

/** Wording of a reviewed day in the register. */
export const REVIEWED_LABELS: Record<LeaveDayDecision, string> = {
  keep: "Reviewed: kept (no leave restored)",
  restore_half: "Reviewed: restored half a day",
  restore_one: "Reviewed: restored one day",
};
export const REVIEW_STATUS_UNKNOWN_TEXT = "Could not load review status for this day.";

/** The state per overlap: `failed` means the batched read failed (never shown as "needs decision" silently). */
export function leaveReviewState(overlap: LeaveWorkOverlap | null, rows: readonly LeaveReviewRowFact[], failed: boolean): LeaveReviewState | null {
  if (!overlap || !overlap.requestId || !overlap.localDate) return null;
  if (failed) return { kind: "unknown" };
  const hit = rows.find((r) => r.leave_request_id === overlap.requestId && r.local_date === overlap.localDate);
  if (hit && hit.status === "decided" && (hit.decision === "keep" || hit.decision === "restore_half" || hit.decision === "restore_one")) return { kind: "decided", decision: hit.decision };
  return { kind: "open" };
}

/** True when the work-on-leave overlap still asks HR for a decision (not yet decided). An unknown status keeps the cue. */
export function overlapNeedsDecision(overlap: LeaveWorkOverlap | null, review: LeaveReviewState | null): boolean {
  return !!overlap && review?.kind !== "decided";
}
