"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { plainMessage } from "@/lib/messages/plain";

export interface RecoveryCreditActionResult {
  error: string | null;
}

const adjustSchema = z.object({
  requestId: z.string().uuid(),
  correctedWorkDate: z.string().min(1),
  correctedHours: z.coerce.number().positive(),
  correctionReason: z.string().optional(),
  checkedWith: z.string().optional(),
});

/**
 * HR's correction step, saved independently of the decision itself (see
 * adjust_recovery_credit_request() in schema.sql — it requires a reason
 * only when the date/hours actually change, and recomputes the proposed
 * credit server-side via the same ≤4h/>4h threshold every recording path
 * shares). The ORIGINAL values are never touched by this — they stay on
 * the originating attendance evidence for the approval screen's own
 * "original vs. corrected" display.
 */
export async function adjustRecoveryCreditRequest(input: {
  requestId: string;
  correctedWorkDate: string;
  correctedHours: number;
  correctionReason?: string;
  checkedWith?: string;
}): Promise<RecoveryCreditActionResult> {
  const parsed = adjustSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.rpc("adjust_recovery_credit_request", {
    p_request_id: d.requestId,
    p_corrected_work_date: d.correctedWorkDate,
    p_corrected_hours: d.correctedHours,
    p_correction_reason: d.correctionReason || null,
    p_checked_with: d.checkedWith || null,
  });

  revalidatePath("/approvals");
  return { error: error ? plainMessage(error.message) : null };
}

const decideSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(["approved", "rejected"]),
  checkedWith: z.string().optional(),
  comments: z.string().optional(),
});

/**
 * HR's decision on a Recovery Leave credit — a dedicated action (never the
 * generic decideApproval() other entity types use), since
 * decide_recovery_credit_request() requires "whom HR checked this with"
 * before an APPROVAL (the product brief: HR verifies the work with the
 * relevant project lead outside the application first) and delegates the
 * actual state transition to the SAME decide_leave_approval() every other
 * entity type uses, so the ledger is still posted in exactly one place.
 */
export async function decideRecoveryCreditRequest(input: {
  requestId: string;
  decision: "approved" | "rejected";
  checkedWith?: string;
  comments?: string;
}): Promise<RecoveryCreditActionResult> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.rpc("decide_recovery_credit_request", {
    p_request_id: d.requestId,
    p_decision: d.decision,
    p_checked_with: d.checkedWith || null,
    p_comments: d.comments || null,
  });

  revalidatePath("/approvals");
  return { error: error ? plainMessage(error.message) : null };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// HR Batch 1 (migration 20270126000600): Recovery credit hold, documented expiry extension, the per-break limit and its exception.
// Every action runs through the signed-in person's own session; the database function decides who may act (HR Admin of the employee's
// company, never on their own record) and refuses with a plain message, which is shown as written. Anything else is a generic failure.
// ---------------------------------------------------------------------------------------------------------------------------------

const KNOWN_RECOVERY_ERRORS: RegExp[] = [
  /^Only HR Admin may (change a Recovery credit|decide a Recovery Leave exception)\.$/,
  /^You cannot (change your own Recovery credit|decide an exception on your own leave request|confirm, classify, extend or adjust your own Recovery Leave balance)\. Ask another HR Admin\.$/,
  /^A reason is required /,
  /^Give a reason for the exception\.$/,
  /^Say how the review ended before releasing the hold\.$/,
  /^The (reason|resolution) must be 500 characters or fewer\.$/,
  /^The new expiry date must be after the current one /,
  /^This credit /,
  /^This Recovery credit is on hold /,
  /^This request reference was already used for a different extension\.$/,
  /^Choose Approve or Decline\.$/,
  /^No exception was asked for on this request\.$/,
  /^This exception has already been decided /,
  /^This request is no longer waiting for a decision /,
  /^This break (would include|includes) /,
  /^Recovery credits not found\.$/,
  /^Leave request not found\.$/,
  /^Choose a start date and an end date /,
];
const recoveryError = (message: string | undefined | null, fallback: string) => (message && KNOWN_RECOVERY_ERRORS.some((re) => re.test(message)) ? message : fallback);

const uuid = z.string().uuid();
const text500 = (what: string) => z.string().trim().min(1, what).max(500, "Use 500 characters or fewer.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export interface RecoveryCreditLot {
  credit_id: string;
  earned_date: string;
  days_remaining: number;
  /** The first date the credit can no longer be used; `final_usable_date` is the last local date it can be used. Null when the credit has no date yet. */
  expiry_date: string | null;
  final_usable_date: string | null;
  state: "usable" | "no_date" | "lapsed" | "on_hold";
  source: string | null;
  hold_reason: string | null;
  extended_from: string | null;
  needs_review: boolean;
}

/** The remaining Recovery credits of one person (their own when no employee is given), earliest expiry first, credits without a date last and marked. Read only. */
export async function getRecoveryCreditLots(employeeId?: string): Promise<{ error: string | null; lots: RecoveryCreditLot[] }> {
  if (employeeId !== undefined && !uuid.safeParse(employeeId).success) return { error: "Invalid input.", lots: [] };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("recovery_credit_lots", { p_employee_id: employeeId ?? null });
  if (error || !Array.isArray(data)) return { error: recoveryError(error?.message, "Could not load the Recovery credits. Try again."), lots: [] };
  return { error: null, lots: data.map((l) => ({ ...l, days_remaining: Number(l.days_remaining), state: l.state as RecoveryCreditLot["state"] })) };
}

/** HR puts a disputed credit on hold: its dates are kept as they are and it cannot be expired until the hold is released. */
export async function holdRecoveryCredit(input: { creditId: string; reason: string }): Promise<RecoveryCreditActionResult> {
  const parsed = z.object({ creditId: uuid, reason: text500("A reason is required to put a credit on hold.") }).safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_hold_recovery_credit", { p_credit_id: parsed.data.creditId, p_reason: parsed.data.reason });
  if (error) return { error: recoveryError(error.message, "Could not put the credit on hold. Nothing was changed.") };
  revalidatePath("/leave");
  return { error: null };
}

/** HR releases a hold and says how the review ended. The credit's dates are unchanged by the release. */
export async function releaseRecoveryCreditHold(input: { holdId: string; resolution: string }): Promise<RecoveryCreditActionResult> {
  const parsed = z.object({ holdId: uuid, resolution: text500("Say how the review ended before releasing the hold.") }).safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_release_recovery_credit_hold", { p_hold_id: parsed.data.holdId, p_resolution: parsed.data.resolution });
  if (error) return { error: recoveryError(error.message, "Could not release the hold. Nothing was changed.") };
  revalidatePath("/leave");
  return { error: null };
}

/** HR releases the hold on one credit, named by the credit (the profile lists credits, not holds). The database finds the active hold and records the release. */
export async function releaseRecoveryCreditHoldForCredit(input: { creditId: string; resolution: string }): Promise<RecoveryCreditActionResult> {
  const parsed = z.object({ creditId: uuid, resolution: text500("Say how the review ended before releasing the hold.") }).safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_release_recovery_credit_hold_for_credit", { p_credit_id: parsed.data.creditId, p_resolution: parsed.data.resolution });
  if (error) return { error: recoveryError(error.message, "Could not release the hold. Nothing was changed.") };
  revalidatePath("/leave");
  return { error: null };
}

/**
 * HR's documented extension of one credit's expiry date (reason required, recorded under the HR Admin, never on their own credit). The original entry is
 * kept: the database voids it and issues the same days again with the new date, linked to the original. `requestKey` makes a repeat return the first result.
 */
export async function extendRecoveryCredit(input: { creditId: string; newExpiryDate: string; reason: string; requestKey: string }): Promise<RecoveryCreditActionResult> {
  const parsed = z.object({ creditId: uuid, newExpiryDate: isoDate, reason: text500("A reason is required to extend a credit."), requestKey: z.string().min(8).max(100) }).safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_extend_recovery_credit", { p_credit_id: d.creditId, p_new_expiry_date: d.newExpiryDate, p_reason: d.reason, p_idempotency_key: d.requestKey });
  if (error) return { error: recoveryError(error.message, "Could not extend the credit. Nothing was changed that you can rely on; reload and check before trying again.") };
  revalidatePath("/leave");
  return { error: null };
}

export interface RecoveryLimitCheck {
  break_start: string;
  break_end: string;
  joined_to_annual: boolean;
  usual_limit: number;
  recovery_days: number;
  this_request_recovery_days: number;
  over_limit: boolean;
}

/** What the Recovery Leave limit says about a request before it is sent (3 working days on its own, 10 when joined to Annual Leave). Read only. */
export async function previewRecoveryLimit(input: { startDate: string; endDate: string; halfDayStart?: boolean; halfDayEnd?: boolean; leaveTypeCode?: string }): Promise<{ error: string | null; check: RecoveryLimitCheck | null }> {
  const parsed = z.object({ startDate: isoDate, endDate: isoDate, halfDayStart: z.boolean().optional(), halfDayEnd: z.boolean().optional(), leaveTypeCode: z.string().min(1).max(40).optional() }).safeParse(input);
  if (!parsed.success) return { error: "Choose a start date and an end date.", check: null };
  const d = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("recovery_limit_preview", { p_start_date: d.startDate, p_end_date: d.endDate, p_half_day_start: d.halfDayStart ?? false, p_half_day_end: d.halfDayEnd ?? false, p_leave_type_code: d.leaveTypeCode ?? "recovery" });
  if (error || !data) return { error: recoveryError(error?.message, "Could not check the Recovery Leave limit. Try again."), check: null };
  return { error: null, check: data as RecoveryLimitCheck };
}

/** HR's decision on the exception asked for on one over-limit request. It changes nobody else's limit and no earlier approval. */
export async function decideRecoveryLimitException(input: { requestId: string; decision: "approved" | "declined"; note: string }): Promise<RecoveryCreditActionResult> {
  const parsed = z.object({ requestId: uuid, decision: z.enum(["approved", "declined"]), note: text500("A reason is required for this decision.") }).safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_decide_recovery_limit_exception", { p_request_id: parsed.data.requestId, p_decision: parsed.data.decision, p_note: parsed.data.note });
  if (error) return { error: recoveryError(error.message, "Could not save the decision. Nothing was changed.") };
  revalidatePath("/leave");
  revalidatePath("/approvals");
  return { error: null };
}
