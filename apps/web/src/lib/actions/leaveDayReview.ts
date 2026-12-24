"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { mapReviewError, type LeaveDayDecision, type LeaveDayDecisionResult, type LeaveDayReview, type LeaveDayWorkConfirmation } from "@/lib/attendance/leave-day-review";

const idSchema = z.object({ requestId: z.string().uuid(), localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
const decideSchema = idSchema.extend({
  decision: z.enum(["keep", "restore_half", "restore_one"]),
  evidenceToken: z.string().min(1, "Reload this day before deciding.").max(64),
  reason: z.string().trim().min(1, "A reason is required for this decision.").max(500, "The reason must be 500 characters or fewer."),
});

export interface LeaveDayReviewRead {
  error: string | null;
  review: LeaveDayReview | null;
  /** The manager's confirmation for this day: `null` when there is none yet. HR restores at most what the manager confirmed. */
  confirmation?: LeaveDayWorkConfirmation | null;
  /** True when the confirmation could not be read: the panel then says so instead of "not confirmed". */
  confirmationFailed?: boolean;
  /** True when the person has no manager on record, so nobody can confirm the work: the panel says a manager must be assigned first. `null` = could not be read. */
  noManager?: boolean | null;
}
export interface LeaveDayDecisionOutcome {
  error: string | null;
  result: LeaveDayDecisionResult | null;
}

/**
 * Read-only detail of work recorded on one approved leave day (hr_get_leave_day_review). Runs through the signed-in user's own session, so the database
 * decides who may see it (HR Admin of the employee's company); nothing is written. A failed read says it could not load.
 */
export async function getLeaveDayReview(input: z.input<typeof idSchema>): Promise<LeaveDayReviewRead> {
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input.", review: null };
  const session = await getCurrentSession();
  if (!session) return { error: "Not signed in.", review: null };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("hr_get_leave_day_review", { p_request_id: parsed.data.requestId, p_local_date: parsed.data.localDate });
  if (error || !data) return { error: mapReviewError(error?.message, "Could not load this review. Try again."), review: null };
  const conf = await supabase.from("leave_day_work_confirmations").select("confirmed_days, note, confirmed_at").eq("leave_request_id", parsed.data.requestId).eq("local_date", parsed.data.localDate).maybeSingle();
  // Only asked when no confirmation exists: whether anyone CAN confirm. HR Admin may read the employee's record; a failed read is not "has a manager".
  let noManager: boolean | null = false;
  if (!conf.error && !conf.data) {
    const req = await supabase.from("leave_requests").select("employee_id").eq("id", parsed.data.requestId).maybeSingle();
    const emp = req.error || !req.data ? null : await supabase.from("employees").select("manager_id").eq("id", req.data.employee_id).maybeSingle();
    noManager = !emp || emp.error || !emp.data ? null : emp.data.manager_id === null;
  }
  return {
    error: null,
    noManager,
    review: data as LeaveDayReview,
    confirmation: conf.error || !conf.data ? null : { confirmed_days: Number(conf.data.confirmed_days), note: conf.data.note, confirmed_at: conf.data.confirmed_at },
    confirmationFailed: !!conf.error,
  };
}

/**
 * HR's decision for one confirmed full Annual Leave day (hr_decide_leave_day_review): keep, restore half a day or restore one day, with a required reason.
 * The database re-checks everything, records the audit row and posts at most one linked restoration; the same decision sent twice returns the same result
 * with `replayed` true. Nothing is refunded from clocked hours automatically.
 */
export async function decideLeaveDayReview(input: z.input<typeof decideSchema>): Promise<LeaveDayDecisionOutcome> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", result: null };
  const d = parsed.data;
  const session = await getCurrentSession();
  if (!session) return { error: "Not signed in.", result: null };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("hr_decide_leave_day_review", { p_request_id: d.requestId, p_local_date: d.localDate, p_decision: d.decision as LeaveDayDecision, p_reason: d.reason, p_evidence_token: d.evidenceToken });
  if (error || !data) return { error: mapReviewError(error?.message, "Could not save the decision. Nothing was changed that you can rely on; reload and check before trying again."), result: null };
  revalidatePath("/attendance");
  revalidatePath("/leave");
  return { error: null, result: data as LeaveDayDecisionResult };
}

const confirmSchema = idSchema.extend({
  confirmedDays: z.union([z.literal(0), z.literal(0.5), z.literal(1)]),
  note: z.string().trim().min(1, "Say what you are confirming.").max(500, "The note must be 500 characters or fewer."),
});

/**
 * The manager's confirmation of how much of one leave day was actually worked: none, half a day or the whole day, with a note
 * (manager_confirm_leave_day_work). It restores nothing by itself: HR reviews the day afterwards and can restore at most the confirmed part. The database
 * decides who may confirm (the employee's manager, never the employee) and records it once; sending the same confirmation again returns the first one.
 */
export async function confirmLeaveDayWork(input: z.input<typeof confirmSchema>): Promise<{ error: string | null; confirmedDays: number | null }> {
  const parsed = confirmSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", confirmedDays: null };
  const d = parsed.data;
  const session = await getCurrentSession();
  if (!session) return { error: "Not signed in.", confirmedDays: null };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("manager_confirm_leave_day_work", { p_request_id: d.requestId, p_local_date: d.localDate, p_confirmed_days: d.confirmedDays, p_note: d.note });
  if (error || !data) return { error: mapReviewError(error?.message, "Could not save the confirmation. Reload the page and check before trying again."), confirmedDays: null };
  revalidatePath("/approvals");
  revalidatePath("/attendance");
  return { error: null, confirmedDays: Number((data as { confirmed_days: number }).confirmed_days) };
}
