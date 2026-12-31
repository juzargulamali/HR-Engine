import { conflictWords, type LeavePayFinding } from "@/lib/leave/payFindings";
import type { HrWaitingLeaveRequest } from "@/lib/leave/waiting";
import type { CorrectionNotice } from "@/lib/roundA/data";

/**
 * What on the Approvals page the signed-in person can act on NOW. The header count, the empty state and "Review next" all come from these rules and
 * from the same loaded rows the sections draw, so they cannot disagree. Each decision has one key and is counted once. Rows that only wait on someone
 * else, or are for information, are still drawn but are not counted.
 */
export const noticeIsMine = (n: CorrectionNotice) =>
  !!(n.can_apply || n.can_respond || n.can_record_answer || (n.can_resolve && (n.status === "disputed" || n.status === "needs_review" || n.status === "referred")));

export const hrLeaveIsMine = (r: HrWaitingLeaveRequest) =>
  (r.step?.state === "needs_reassignment" && r.reviewerCandidates.length > 0) || r.advance?.status === "requested" || r.recoveryException?.status === "requested";

export const personalCorrectionIsMine = (c: { my_part: string | null; route_state?: string | null }) =>
  c.my_part === "decide" || c.my_part === "apply" || (c.my_part === "arrange" && c.route_state === "needs_reviewer");

export function payFindingIsMine(f: LeavePayFinding): boolean {
  if (f.role === "hr" || f.canHrConfirm) return true;
  if (f.carried || conflictWords(f) || f.needs === "hr_classification") return false;
  return !(f.needs === "reconcile" && f.runState !== "sent"); // the month's payroll has not been sent yet
}

export const advanceRecheckIsMine = (state: string) => state === "balance_unknown" || state === "confirmation_needed";
