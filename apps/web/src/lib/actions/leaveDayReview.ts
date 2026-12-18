"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { mapReviewError, type LeaveDayDecision, type LeaveDayDecisionResult, type LeaveDayReview } from "@/lib/attendance/leave-day-review";

const idSchema = z.object({ requestId: z.string().uuid(), localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
const decideSchema = idSchema.extend({
  decision: z.enum(["keep", "restore_half", "restore_one"]),
  evidenceToken: z.string().min(1, "Reload this day before deciding.").max(64),
  reason: z.string().trim().min(1, "A reason is required for this decision.").max(500, "The reason must be 500 characters or fewer."),
});

export interface LeaveDayReviewRead {
  error: string | null;
  review: LeaveDayReview | null;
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
  return { error: null, review: data as LeaveDayReview };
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
