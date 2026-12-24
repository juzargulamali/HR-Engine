"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { mapReviewError, parseReview } from "@/lib/hr/leaveBalanceReview";

const adjustmentSchema = z.object({
  employeeId: z.string().uuid(),
  leaveTypeCode: z.string().min(1),
  amountDays: z.coerce.number().refine((n) => n !== 0, "Amount must not be zero"),
  note: z.string().optional(),
});

/**
 * The ONE normal path for a manual leave-balance correction typed by HR Admin or taken from an HR suggestion (docs/04-user-journeys.md §4.11 step 3).
 *
 * HR Batch 1 (20270126000600, Session A F3, owner answer Q27): one person no longer posts a manual balance change. This action PREPARES the change
 * (hr_prepare_leave_adjustment) under HR Admin's own identity, with a reason and a reference; it is posted once, only when a DIFFERENT HR Admin approves it
 * on the employee's Confirm leave balances card. Nobody prepares or approves a change to their own balance. Nothing is inserted into leave_ledger from here:
 * the database refuses a direct insert from any signed-in person.
 */
export async function postLeaveLedgerAdjustment(input: {
  employeeId: string;
  leaveTypeCode: string;
  amountDays: number;
  note?: string;
  /** The record the change comes from (for example "HR suggestion <id>"). Required by the review. */
  reference?: string;
  /** Makes a retry of the same request return the same prepared change instead of a second one. */
  idempotencyKey?: string;
}): Promise<{ error: string | null; reviewId?: string }> {
  const parsed = adjustmentSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const { data, error } = await supabase.rpc("hr_prepare_leave_adjustment", {
    p_employee_id: d.employeeId,
    p_leave_type_code: d.leaveTypeCode,
    p_amount_days: d.amountDays,
    p_reason: (d.note ?? "").trim() || "Balance correction prepared by HR Admin",
    p_reference: (input.reference ?? "").trim() || "Manual correction (no record named)",
    p_leave_request_id: null,
    p_idempotency_key: input.idempotencyKey ?? `adjust:${user.id}:${d.employeeId}:${d.leaveTypeCode}:${d.amountDays}:${new Date().toISOString().slice(0, 10)}`,
  });
  const review = data && typeof data === "object" ? parseReview((data as { review?: unknown }).review) : null;
  if (error || !review) return { error: mapReviewError(error, "Could not send the adjustment for review. Nothing was posted.") };

  revalidatePath("/ai-suggestions");
  revalidatePath(`/employees/${d.employeeId}`);
  return { error: null, reviewId: review.id };
}
