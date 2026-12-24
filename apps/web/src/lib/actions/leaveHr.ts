"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { EXECUTIVE_LEAVE_NOTICE_TYPE } from "@/lib/leave/executiveNotices";

/**
 * HR Batch 1 correction: what an HR Admin does on a waiting leave request of their company without deciding the request itself.
 *   - name a reviewer when the present one cannot act (hr_reassign_leave_approval, Q13);
 *   - agree to, or decline, an advance of Annual Leave (hr_decide_leave_advance, Q01);
 *   - decide a Recovery Leave limit exception (hr_decide_recovery_limit_exception).
 * The database decides who may do each and refuses the rest; these actions pass the refusal on in its own words when it is one written for
 * staff, and otherwise say only that nothing was changed.
 */
export interface LeaveHrState {
  error: string | null;
  saved?: string;
  /** The facts on the form are no longer the facts in the database (payroll changed, or somebody decided first): the form offers a refresh. */
  stale?: boolean;
}

const KNOWN: RegExp[] = [
  /^This account is not active, so it cannot name a reviewer\.$/,
  /^You cannot name the reviewer of your own leave request\./,
  /^This request is no longer waiting for a decision/,
  /^Enter why a reviewer is being named/,
  /^Keep the reason under 500 characters\.$/,
  /^This request is with .*, who can still decide it\./,
  /^The person who sent the request cannot review it\./,
  /^You cannot name yourself/,
  /^Choose a current employee with an active account/,
  /^An executive's own leave can only be (decided|given) /,
  /^That person is the present reviewer and cannot act\./,
  /^Only HR Admin (of this employee's company )?may /,
  /^You cannot decide (the advance|an exception) on your own leave request\./,
  /^This request asks for no advance leave/,
  /^Choose (Agree|Approve) or Decline\.$/,
  /^Give a reason for declining/,
  /^The (note|reason) must be 500 characters or fewer\.$/,
  /^The advance on this request has already been decided/,
  /^A reason is required for this decision\.$/,
  /^No exception was asked for on this request\.$/,
  /^This exception has already been decided /,
  /^This leave request could not be found/,
  /^This review could not be found, or it is not yours to decide\.$/,
  /^You cannot decide a review of your own leave request\./,
  /^This review has already been decided/,
  /^A half-day in Poland cannot be agreed yet/,
  // payroll and late leave (Q12): the bound decision and the months already sent
  /^Payroll changed\. Review the updated months before deciding\./,
  /^This request changed after you opened it\./,
  /^The payroll details sent with this decision do not match the months shown\./,
  /^Payroll for \d{4}-\d{2} was already sent\./,
  /^Say what has to be reconciled for /,
  /^A pay difference for \d{4}-\d{2} can be carried /,
  /^Give the amount as a positive number/,
  /^The currency for \d{4}-\d{2} must be /,
  /^A recovery from pay for \d{4}-\d{2} needs /,
  /^HR has not yet agreed to this request\./,
  // late leave payroll corrections: a finding for every month, and a changed statement is never a repeat
  /^Payroll for \d{4}-\d{2} has not been sent\./,
  /^Say what differs, or what you still have to find out, for /,
  /^This review was already decided, with different payroll details /,
  /^You agreed to this leave as HR, so you cannot also state its pay figure as Finance\./,
];
const plain = (message: string | null | undefined, fallback: string) => (message && KNOWN.some((re) => re.test(message)) ? message : fallback);

function done() {
  revalidatePath("/approvals");
  revalidatePath("/leave");
}

const reassignSchema = z.object({
  approvalId: z.string().uuid(),
  reviewerEmployeeId: z.string().uuid({ message: "Choose who will review this request." }),
  reason: z.string().trim().min(5, "Enter why a reviewer is being named (at least 5 characters).").max(500, "Keep the reason under 500 characters."),
});

export async function nameLeaveReviewer(_prev: LeaveHrState, formData: FormData): Promise<LeaveHrState> {
  const parsed = reassignSchema.safeParse({ approvalId: formData.get("approvalId"), reviewerEmployeeId: formData.get("reviewerEmployeeId") ?? "", reason: formData.get("reason") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("hr_reassign_leave_approval", { p_approval_id: parsed.data.approvalId, p_reviewer_employee_id: parsed.data.reviewerEmployeeId, p_reason: parsed.data.reason });
  if (error) return { error: plain(error.message, "Could not name the reviewer. Nothing was changed. Try again.") };
  done();
  const name = typeof data === "object" && data !== null && "reviewer_name" in data && typeof (data as { reviewer_name: unknown }).reviewer_name === "string" ? (data as { reviewer_name: string }).reviewer_name : null;
  return { error: null, saved: name ? `${name} now decides this request.` : "The reviewer was named." };
}

const advanceSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(["agreed", "declined"], { message: "Choose Agree or Decline." }),
  note: z.string().trim().max(500, "The note must be 500 characters or fewer."),
});

export async function decideLeaveAdvance(_prev: LeaveHrState, formData: FormData): Promise<LeaveHrState> {
  const parsed = advanceSchema.safeParse({ requestId: formData.get("requestId"), decision: formData.get("decision"), note: formData.get("note") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  if (parsed.data.decision === "declined" && parsed.data.note === "") return { error: "Give a reason for declining: the employee and the manager see it." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_decide_leave_advance", { p_request_id: parsed.data.requestId, p_decision: parsed.data.decision, p_note: parsed.data.note });
  if (error) return { error: plain(error.message, "Could not save the decision on the advance. Nothing was changed. Try again.") };
  done();
  return { error: null, saved: parsed.data.decision === "agreed" ? "You agreed to the advance. The request still needs its reviewer's decision." : "You declined the advance. The request cannot be approved as it is." };
}

const secondReviewSchema = z.object({
  requestId: z.string().uuid(),
  kind: z.enum(["probation", "older_than_seven_days", "closed_period", "pl_part_day"]),
  decision: z.enum(["agreed", "declined"], { message: "Choose Agree or Decline." }),
  note: z.string().trim().max(500, "The note must be 500 characters or fewer."),
});

const MONTH = /^\d{4}-\d{2}$/;
const STALE_REVIEW = "Payroll changed. Review the updated months before deciding. Nothing was saved.";

/**
 * What Finance states for each month whose payroll was ALREADY SENT, read from the form's own fields (rec.<month>.<field>). Only the
 * form is read here: which months are sent, whether a figure may be carried and to whom are decided by the database from its own
 * records. Returns null when the form names nothing.
 */
function reconciliationFrom(formData: FormData): Record<string, Record<string, string | boolean>> | null {
  const out: Record<string, Record<string, string | boolean>> = {};
  for (const [name, value] of formData.entries()) {
    const m = /^rec\.(\d{4}-\d{2})\.(finding|payment_confirmed|amount|currency|reason|authorisation)$/.exec(name);
    if (!m || typeof value !== "string") continue;
    const month = m[1]!; const field = m[2]!;
    const text = value.trim().slice(0, 500);
    if (text === "") continue;
    (out[month] ??= {})[field] = field === "payment_confirmed" ? text === "true" : text;
  }
  for (const month of Object.keys(out)) if (!MONTH.test(month) || typeof out[month]!.finding !== "string") delete out[month];
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Remaining corrections (Q11, Q12): HR Admin (Finance for a closed period) agrees to, or declines, one second review of a waiting leave
 * request (leave_decide_request_review). It approves and rejects nothing: the request's reviewer still decides the request. The database
 * decides who may do this and refuses a Polish half-day agreement while no validated hours exist.
 *
 * Payroll and late leave (Q12): the decision is BOUND to what the reviewer was shown. The form carries the key of the months and payroll
 * facts on screen (basisKey); the database compares it, under the payroll period locks, with what is outstanding at that moment. A key
 * that is missing, old or altered records nothing and the reviewer is told to look again; a repeat of a decision this person already
 * recorded answers that decision and never reaches later months. Nothing about eligibility or amounts is taken from the browser on trust.
 */
export async function decideLeaveSecondReview(_prev: LeaveHrState, formData: FormData): Promise<LeaveHrState> {
  const parsed = secondReviewSchema.safeParse({ requestId: formData.get("requestId"), kind: formData.get("kind"), decision: formData.get("decision"), note: formData.get("note") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  if (parsed.data.decision === "declined" && parsed.data.note === "") return { error: "Give a reason for declining. Then tell the employee the reason yourself, in private." };
  const basisKey = formData.get("basisKey");
  // No key on the form (an old page, a hand-made request): nothing is sent, and nothing is decided.
  if (typeof basisKey !== "string" || !/^[0-9a-f]{32}$/.test(basisKey)) {
    return { error: parsed.data.kind === "closed_period" ? STALE_REVIEW : "This request changed after you opened it. Review it again before deciding. Nothing was saved.", stale: true };
  }
  const reconciliation = parsed.data.kind === "closed_period" && parsed.data.decision === "agreed" ? reconciliationFrom(formData) : null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("leave_decide_request_review", { p_request_id: parsed.data.requestId, p_kind: parsed.data.kind, p_decision: parsed.data.decision, p_note: parsed.data.note, p_basis_key: basisKey, p_reconciliation: reconciliation });
  if (error) {
    const hint = (error as { hint?: string }).hint ?? "";
    const stale = hint === "review_basis_changed" || hint === "review_already_decided";
    // A stale refusal does not re-render the list: the reviewer reads the message where they pressed, and "Refresh the months" reloads it.
    return { error: plain(error.message, "Could not save your decision on this review. Nothing was changed. Try again."), stale };
  }
  done();
  // Leave QA: the decided review leaves the list, and with it the form that would have shown the result. The outcome is said by the page's own
  // one-line notice instead (the same mechanism as a withdrawn or closed request), so the reviewer is never left with a section that just vanished.
  // A repeat of a decision already recorded lands on the same notice: the result is confirmed once, and nothing new was written.
  // Late leave payroll corrections: the notice says what the database actually recorded (its own answer), not what the form asked for.
  // A figure waiting for HR, or a month now held, is said in so many words; a repeat of the same statement lands on the same notice.
  const result = (data ?? {}) as { needs_hr_classification?: unknown; held_months?: unknown; carried?: unknown };
  const outcome = parsed.data.decision !== "agreed" ? "review_declined"
    : result.needs_hr_classification === true ? "review_agreed_needs_hr"
    : Array.isArray(result.held_months) && result.held_months.length > 0 ? "review_agreed_held"
    : typeof result.carried === "number" && result.carried > 0 ? "review_agreed_carried"
    : "review_agreed";
  redirect(`/approvals?updated=${outcome}`);
}

const exceptionSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(["approved", "declined"], { message: "Choose Approve or Decline." }),
  note: z.string().trim().min(1, "A reason is required for this decision.").max(500, "The reason must be 500 characters or fewer."),
});

export async function decideLeaveRecoveryException(_prev: LeaveHrState, formData: FormData): Promise<LeaveHrState> {
  const parsed = exceptionSchema.safeParse({ requestId: formData.get("requestId"), decision: formData.get("decision"), note: formData.get("note") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_decide_recovery_limit_exception", { p_request_id: parsed.data.requestId, p_decision: parsed.data.decision, p_note: parsed.data.note });
  if (error) return { error: plain(error.message, "Could not save the decision on the exception. Nothing was changed. Try again.") };
  done();
  return { error: null, saved: parsed.data.decision === "approved" ? "You approved the exception. The request still needs its reviewer's decision." : "You declined the exception. The request cannot be approved as it is." };
}

/**
 * Round 2 (Q13): the signed-in person marks their own "executive leave processed without a reviewer" notices as read. Only their own rows of
 * that one kind can change (the table's own rule, and the filters here); nothing about the leave itself is touched. A failed save leaves the
 * notices on the page.
 */
export async function markExecutiveLeaveNoticesRead(formData: FormData): Promise<void> {
  const ids = z.array(z.string().uuid()).min(1).max(50).safeParse(formData.getAll("noticeId"));
  if (!ids.success) return;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return;
  const { error } = await supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", auth.user.id).eq("type", EXECUTIVE_LEAVE_NOTICE_TYPE).is("read_at", null).in("id", ids.data);
  if (error) console.error("[approvals] executive leave notices could not be marked as read", error.message);
  revalidatePath("/approvals");
}
