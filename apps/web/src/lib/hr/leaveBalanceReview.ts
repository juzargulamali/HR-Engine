import type { KindPreview, LeaveBalancePreview } from "./leaveBalances";
import type { RpcClient } from "./leaveBalanceData";

// HR Batch 1 (20270126000600): a manual change to a leave balance is prepared by one HR Admin and approved by another. This module holds what the
// Leave card needs to show that on the SAME card: the waiting change, who prepared it, what the viewer may do next. The database decides who may
// do what (hr_prepare_leave_balance_change, hr_prepare_leave_adjustment, hr_decide_leave_balance_change and the guards behind them); nothing here grants anything.

export interface BalanceChangeReview {
  id: string;
  source: "confirmation" | "adjustment" | "leave_return";
  leaveKind: "annual" | "recovery" | "other";
  leaveTypeCode: string;
  effectiveDate: string;
  mode: "fresh_start" | "imported_balance" | null;
  currentFigure: number;
  proposedFigure: number;
  difference: number;
  reason: string;
  reference: string;
  status: "waiting" | "approved" | "rejected" | "withdrawn";
  preparedByName: string | null;
  preparedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  viewerIsPreparer: boolean;
  viewerIsEmployee: boolean;
  /** The preparer may post it: an increase nobody disputes, or confirmed by the employee or cleared by an independent reviewer. */
  preparerMayPost?: boolean;
  /** Annual only, when the balance before the change is below zero: the advance leave outstanding. */
  advanceOutstanding: number | null;
}

export interface BalanceChangeReviews {
  waiting: BalanceChangeReview[];
  recent: BalanceChangeReview[];
  /** False when no other active HR Admin could review: the card then says who can arrange one. */
  otherReviewerExists: boolean;
  /** False only after the owner switched the second-reviewer rule for confirmations off (owner pack hrb1_r94a_90). Absent in an older answer: treated as required. */
  secondReviewerRequired: boolean;
}

export interface ReviewsRead { reviews: BalanceChangeReviews | null; error: string | null }

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** One review row as the database returns it; null when the shape is not understood (the card then says it could not load, never "none waiting"). */
export function parseReview(raw: unknown): BalanceChangeReview | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const current = num(r.current_figure);
  const proposed = num(r.proposed_figure);
  const difference = num(r.difference);
  const source = r.source;
  const status = r.status;
  if (!id || current === null || proposed === null || difference === null) return null;
  if (source !== "confirmation" && source !== "adjustment" && source !== "leave_return") return null;
  if (status !== "waiting" && status !== "approved" && status !== "rejected" && status !== "withdrawn") return null;
  const kind = r.leave_kind === "annual" || r.leave_kind === "recovery" ? r.leave_kind : "other";
  return {
    id,
    source,
    leaveKind: kind,
    leaveTypeCode: str(r.leave_type_code) ?? kind,
    effectiveDate: str(r.effective_date) ?? "",
    mode: r.mode === "fresh_start" || r.mode === "imported_balance" ? r.mode : null,
    currentFigure: current,
    proposedFigure: proposed,
    difference,
    reason: str(r.reason) ?? "",
    reference: str(r.reference) ?? "",
    status,
    preparedByName: str(r.prepared_by_name),
    preparedAt: str(r.prepared_at) ?? "",
    decidedByName: str(r.decided_by_name),
    decidedAt: str(r.decided_at),
    decisionNote: str(r.decision_note),
    viewerIsPreparer: r.viewer_is_preparer === true,
    viewerIsEmployee: r.viewer_is_employee === true,
    preparerMayPost: r.preparer_may_post === true,
    advanceOutstanding: num(r.advance_outstanding),
  };
}

export function parseReviews(data: unknown): BalanceChangeReviews | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.waiting) || !Array.isArray(d.recent) || typeof d.other_reviewer_exists !== "boolean") return null;
  const waiting = d.waiting.map(parseReview);
  const recent = d.recent.map(parseReview);
  if (waiting.some((x) => x === null) || recent.some((x) => x === null)) return null;
  return { waiting: waiting as BalanceChangeReview[], recent: recent as BalanceChangeReview[], otherReviewerExists: d.other_reviewer_exists, secondReviewerRequired: d.second_reviewer_required !== false };
}

/** Reads the reviews of one employee with the viewer's own session. A failed or unreadable answer is an error, never an empty list. */
export async function readBalanceChangeReviews(client: RpcClient, employeeId: string): Promise<ReviewsRead> {
  const failed = { reviews: null, error: "Could not load the balance changes waiting for review." };
  try {
    const { data, error } = await client.rpc("hr_leave_balance_change_reviews", { p_employee_id: employeeId });
    if (error) return failed;
    const reviews = parseReviews(data);
    return reviews ? { reviews, error: null } : failed;
  } catch {
    return failed;
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const dayWord = (n: number) => `${Math.abs(n)} day${Math.abs(n) === 1 ? "" : "s"}`;
const signedDays = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${dayWord(n)}`;
const KIND_NAME: Record<string, string> = { annual: "Annual Leave", recovery: "Recovery Leave" };
export const leaveKindName = (code: string) => KIND_NAME[code] ?? code.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** The typed change of one kind in a preview: the figure HR entered against the balance through the date. A fresh start's computed joining-date grant is not a typed change. */
export function typedChange(p: KindPreview | null): number {
  if (!p) return 0;
  return round2(p.hrFigure - p.current);
}

export type ReviewNeed =
  /** Nothing is being changed: one person confirms. */
  | { kind: "none" }
  /** A figure that takes days away, with no waiting review: it is sent for the employee's review first. */
  | { kind: "send"; changed: KindPreview[] }
  /** A different person prepared exactly these figures: confirming approves them. */
  | { kind: "approve"; reviews: BalanceChangeReview[] }
  /** The viewer prepared the waiting change and it still waits for the employee or an independent reviewer. */
  | { kind: "own"; reviews: BalanceChangeReview[] }
  /** A waiting change from someone else has different figures: it must be rejected (or matched) first. */
  | { kind: "different"; reviews: BalanceChangeReview[] };

/** What the preview step offers, from the frozen preview and the reviews already waiting. The database enforces the same rule; this only chooses the button and the words. */
export function reviewNeed(preview: Pick<LeaveBalancePreview, "annual" | "recovery" | "confirmedThrough">, waiting: BalanceChangeReview[], secondReviewerRequired = true): ReviewNeed {
  if (!secondReviewerRequired) return { kind: "none" };
  const changed = [preview.annual, preview.recovery].filter((p): p is KindPreview => p !== null && typedChange(p) !== 0);
  if (changed.length === 0) return { kind: "none" };
  const waitingFor = (p: KindPreview) => waiting.find((r) => r.source === "confirmation" && r.status === "waiting" && r.leaveTypeCode === p.kind);
  const pairs = changed.map((p) => ({ p, r: waitingFor(p) }));
  const own = pairs.filter((x) => x.r?.viewerIsPreparer).map((x) => x.r!);
  const matches = (p: KindPreview, r: BalanceChangeReview) =>
    round2(r.proposedFigure) === round2(p.hrFigure) && r.effectiveDate === preview.confirmedThrough && round2(r.difference) === typedChange(p) && (p.kind !== "annual" || r.mode === p.mode);
  const others = pairs.filter((x) => x.r && !x.r.viewerIsPreparer);
  const different = others.filter((x) => !matches(x.p, x.r!)).map((x) => x.r!);
  if (different.length > 0) return { kind: "different", reviews: different };
  const unmatched = pairs.filter((x) => !x.r).map((x) => x.p);
  // An increase is applied by one HR Admin and reviewed by the employee afterwards; only a loss of days is sent ahead.
  if (unmatched.some((p) => typedChange(p) < 0)) return { kind: "send", changed: unmatched.filter((p) => typedChange(p) < 0) };
  if (own.some((r) => !r.preparerMayPost)) return { kind: "own", reviews: own.filter((r) => !r.preparerMayPost) };
  const approve = pairs.filter((x) => x.r).map((x) => x.r!);
  return approve.length > 0 ? { kind: "approve", reviews: approve } : { kind: "none" };
}

/** One sentence for a review row: what would change, in days, with the advance outstanding named when the balance is below zero. */
export function describeReview(r: BalanceChangeReview): string {
  const name = leaveKindName(r.leaveTypeCode);
  const what = r.source === "leave_return"
    ? `Return ${dayWord(r.difference)} of unused ${name} to the balance`
    : r.source === "adjustment"
      ? `${name} adjustment of ${signedDays(r.difference)}`
      : `${name} balance confirmed at ${dayWord(r.proposedFigure)}`;
  const figures = `${r.currentFigure} to ${r.proposedFigure} days (${signedDays(r.difference)})`;
  const advance = r.advanceOutstanding && r.advanceOutstanding > 0 ? ` The balance before this change is ${dayWord(r.advanceOutstanding)} of advance leave outstanding, not a zero balance.` : "";
  return `${what}: ${figures}.${advance}`;
}

/** What the viewer can do with a waiting review, in words for the card. */
export function reviewNextStep(r: BalanceChangeReview, otherReviewerExists: boolean): string {
  if (r.viewerIsEmployee) return "This is your own balance, so another HR Admin of your company must decide it.";
  if (r.viewerIsPreparer) {
    if (r.preparerMayPost) return "You can post this now. The employee is told and can raise a concern. You can also withdraw it.";
    return r.difference < 0
      ? `This takes days away, so it waits for the employee to confirm it. If they disagree or do not answer, ${otherReviewerExists ? "another HR Admin reviews it, or " : ""}you can refer it to a CEO or CTO. Nothing has been posted. You can withdraw it.`
      : "The employee raised a concern, so someone other than you decides it. Nothing has been posted. You can withdraw it.";
  }
  return r.source === "confirmation"
    ? "You can review this. To approve, check the figure against the record named in the reference, then enter the same figure below, preview and confirm. To refuse, reject it with a reason."
    : "You can review this. Check it against the record named in the reference, then approve or reject it. Approving posts it once.";
}

const OWN_MESSAGES: RegExp[] = [
  /second reviewer must approve it first/i,
  /You prepared this change/i,
  /takes days away/i,
  /takes [\d.]+ day\(s\) from the/i,
  /cannot (confirm or change|prepare, approve or post a change to|post a change to) your own leave balance/i,
  /is not what was sent for review/i,
  /already waiting for a second reviewer/i,
  /Only the person who prepared this change can withdraw it/i,
  /This balance change was already/i,
  /The balance changed since this was prepared/i,
  /Say why this change is rejected/i,
  /nothing for a second reviewer to check/i,
  /Approve this on the Confirm leave balances form/i,
  /Only \d+(\.\d+)? day\(s\) of this leave are still charged/i,
  /Days can only be returned for approved leave/i,
  /This leave has not started yet/i,
  /Returning unused leave adds days back/i,
  /was not charged to the leave ledger as one entry/i,
  /Recovery Leave is not adjusted here/i,
  /not a leave type of this person's active leave policy/i,
  /Enter the change in days/i,
  /A reason is required/i,
  /A reference is required/i,
  /The (reason|reference) must be/i,
  /You cannot classify your own Recovery Leave/i,
];

/** The review rules' own refusals are written for HR and are shown as they are (whatever SQLSTATE they carry). Anything else returns null and goes to the caller's usual mapping. */
export function reviewRefusal(error: { message?: string | null } | null | undefined): string | null {
  const m = error?.message ?? "";
  return OWN_MESSAGES.some((re) => re.test(m)) ? m : null;
}

/** For any other failure of a review action: permission and stale cases in plain words, never a raw database error. */
export function mapReviewError(error: { message?: string | null; code?: string | null } | null | undefined, fallback: string): string {
  const own = reviewRefusal(error);
  if (own) return own;
  const code = error?.code ?? "";
  if (code === "42501") return "Only an active HR Admin of this employee's company can do this.";
  if (code === "40001") return "The balance changed while you were working. Reload the page and check the figures again. Nothing was posted.";
  if (code === "P0001" && error?.message) return error.message;
  return fallback;
}
