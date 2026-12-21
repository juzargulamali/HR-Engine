import { OsBadge, type OsTone } from "@/components/os/pills";

/**
 * Shared across Leave, Reimbursements and Approvals — the one place the
 * submitted/pending_approval/approved/rejected/cancelled workflow states map
 * to a badge color and a plain-English "what happens next" line, instead of
 * each page keeping its own copy of both.
 */
const TONE_BY_STATUS: Record<string, OsTone> = {
  draft: "neutral",
  submitted: "blue",
  pending_approval: "amber",
  approved: "green",
  rejected: "red",
  cancelled: "quiet",
};

/** Said under a request that is waiting when no pending approval step was read for it: neutral, and not a repeat of the badge. */
const UNCONFIRMED = "Not confirmed with an approver yet.";

const NEXT_ACTION_BY_STATUS: Record<string, string> = {
  draft: "Not submitted yet.",
  // Without evidence of a waiting approval step neither status proves an approver has the request (see statusNextAction).
  submitted: UNCONFIRMED,
  pending_approval: UNCONFIRMED,
  approved: "Approved — no further action needed.",
  rejected: "Rejected — no further action needed.",
  cancelled: "Cancelled.",
};

export function StatusBadge({ status }: { status: string }) {
  return <OsBadge tone={TONE_BY_STATUS[status] ?? "neutral"} dot={status !== "cancelled"}>{status.replace(/_/g, " ")}</OsBadge>;
}

/**
 * `asApprover` swaps the pending_approval line to address the person who
 * can act on it, rather than the person waiting on someone else.
 *
 * `queued` is true only when a pending approval step was actually read for this request: then, and only then, a submitted request says
 * or pending request says "Awaiting approval.". The status alone does not prove an approver received it, so without that evidence both say
 * "Not confirmed with an approver yet." (never a repeat of the badge).
 */
export function statusNextAction(status: string, { asApprover = false, queued = false }: { asApprover?: boolean; queued?: boolean } = {}): string {
  if (asApprover && status === "pending_approval") return "Awaiting your decision below.";
  if (queued && (status === "submitted" || status === "pending_approval")) return "Awaiting approval.";
  return NEXT_ACTION_BY_STATUS[status] ?? "";
}
