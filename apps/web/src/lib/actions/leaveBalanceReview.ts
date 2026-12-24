"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditEmployeeCore } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import type { RpcClient } from "@/lib/hr/leaveBalanceData";
import { mapReviewError, parseReview, readBalanceChangeReviews, type BalanceChangeReview, type ReviewsRead } from "@/lib/hr/leaveBalanceReview";

// HR Batch 1 (20270126000600): the second-reviewer steps of a manual leave balance change. Every rule (who may prepare, who may approve, never one's
// own balance, posts once) is enforced by the database functions called here; these actions only carry the request and put refusals in plain words.

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().trim().max(max);

export interface ReviewOutcome { error: string | null; review: BalanceChangeReview | null; reviews?: BalanceChangeReview[] }

type Ready = { rpc: RpcClient } | { error: string };

/** The viewer must be an HR Admin of the employee's company (the same early check the confirmation uses; the database is the authority). */
async function ready(employeeId: string): Promise<Ready> {
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { data: employee, error } = await supabase.from("employees").select("id, company_id").eq("id", employeeId).maybeSingle();
  if (error) return { error: "Could not load this employee. Nothing was saved. Try again." };
  if (!employee) return { error: "You cannot see this employee record." };
  if (!canEditEmployeeCore(session.grants, employee.company_id)) return { error: "Only an HR Admin of this employee's company can change leave balances." };
  return { rpc: supabase as unknown as RpcClient };
}

const refresh = (employeeId: string) => {
  revalidatePath(`/employees/${employeeId}`);
  revalidatePath("/leave");
};

export async function loadLeaveBalanceChangeReviews(input: { employeeId: string }): Promise<ReviewsRead> {
  const p = z.object({ employeeId: z.string().uuid() }).safeParse(input);
  if (!p.success) return { reviews: null, error: "Invalid input." };
  const r = await ready(p.data.employeeId);
  if ("error" in r) return { reviews: null, error: r.error };
  return readBalanceChangeReviews(r.rpc, p.data.employeeId);
}

const prepareSchema = z.object({
  employeeId: z.string().uuid(),
  confirmedThrough: date,
  annual: z.object({ figure: z.number().min(0).max(400), mode: z.enum(["fresh_start", "imported_balance"]) }).nullable(),
  recovery: z.object({
    figure: z.number().min(0).max(400),
    breakdown: z.array(z.object({ days: z.number(), earned_date: z.string().nullish(), expiry_date: z.string().nullish(), note: z.string().nullish() })).max(40),
    acknowledgeUnclassified: z.boolean(),
  }).nullable(),
  reason: text(500),
  reference: text(200),
  evidenceToken: z.string().min(1).max(200),
  idempotencyKey: z.string().min(8).max(200),
});

/** Step 1 of a confirmation that changes a figure: send exactly the previewed figures to a second reviewer. Posts nothing. */
export async function prepareLeaveBalanceChange(input: z.input<typeof prepareSchema>): Promise<ReviewOutcome> {
  const parsed = prepareSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", review: null };
  const d = parsed.data;
  if (d.reason.length < 3) return { error: "A reason is required: say why the balance is being changed.", review: null };
  if (d.reference.length < 2) return { error: "A reference is required: name the record this figure comes from (for example the leave card, payslip or case number).", review: null };
  const r = await ready(d.employeeId);
  if ("error" in r) return { error: r.error, review: null };
  const { data, error } = await r.rpc.rpc("hr_prepare_leave_balance_change", {
    p_employee_id: d.employeeId,
    p_confirmed_through: d.confirmedThrough,
    p_annual: d.annual ? { figure: d.annual.figure, mode: d.annual.mode } : null,
    p_recovery: d.recovery ? { figure: d.recovery.figure, breakdown: d.recovery.acknowledgeUnclassified ? [] : d.recovery.breakdown, acknowledge_unclassified: d.recovery.acknowledgeUnclassified } : null,
    p_reason: d.reason,
    p_reference: d.reference,
    p_evidence_token: d.evidenceToken,
    p_idempotency_key: d.idempotencyKey,
  });
  const rows = data && typeof data === "object" && Array.isArray((data as { reviews?: unknown }).reviews) ? ((data as { reviews: unknown[] }).reviews.map(parseReview)) : null;
  if (error || !rows || rows.length === 0 || rows.some((x) => x === null)) {
    return { error: mapReviewError(error, "Could not send this for review. It is not known whether it was sent: reload the page and look for it on this card before trying again."), review: null };
  }
  refresh(d.employeeId);
  return { error: null, review: rows[0]!, reviews: rows as BalanceChangeReview[] };
}

const adjustmentSchema = z.object({
  employeeId: z.string().uuid(),
  leaveTypeCode: z.string().min(1).max(60),
  amountDays: z.number().refine((n) => n !== 0 && Math.abs(n) <= 60 && Math.round(n * 2) === n * 2, "Enter the change in days, in whole or half days, up to 60. Zero is not a change."),
  reason: text(500),
  reference: text(200),
  /** Present when unused days of approved leave that has started are returned. */
  leaveRequestId: z.string().uuid().nullish(),
  idempotencyKey: z.string().min(8).max(200),
});

/** Prepares a manual adjustment, or the return of unused days of leave that has started. Posts nothing: a second reviewer approves it. */
export async function prepareLeaveAdjustment(input: z.input<typeof adjustmentSchema>): Promise<ReviewOutcome> {
  const parsed = adjustmentSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", review: null };
  const d = parsed.data;
  if (d.reason.length < 3) return { error: "A reason is required: say why the balance is being changed.", review: null };
  if (d.reference.length < 2) return { error: "A reference is required: name the record this change comes from (for example the leave card, payslip or case number).", review: null };
  const r = await ready(d.employeeId);
  if ("error" in r) return { error: r.error, review: null };
  const { data, error } = await r.rpc.rpc("hr_prepare_leave_adjustment", {
    p_employee_id: d.employeeId,
    p_leave_type_code: d.leaveTypeCode,
    p_amount_days: d.amountDays,
    p_reason: d.reason,
    p_reference: d.reference,
    p_leave_request_id: d.leaveRequestId ?? null,
    p_idempotency_key: d.idempotencyKey,
  });
  const review = data && typeof data === "object" ? parseReview((data as { review?: unknown }).review) : null;
  if (error || !review) {
    return { error: mapReviewError(error, "Could not send this for review. It is not known whether it was sent: reload the page and look for it on the Leave card before trying again."), review: null };
  }
  refresh(d.employeeId);
  return { error: null, review };
}

const decideSchema = z.object({
  employeeId: z.string().uuid(),
  reviewId: z.string().uuid(),
  decision: z.enum(["approve", "reject", "withdraw"]),
  note: text(500).optional(),
});

/** Step 2: the preparer withdraws, or a DIFFERENT HR Admin rejects (with a reason) or approves an adjustment or leave return (posts once; a repeat posts nothing). */
export async function decideLeaveBalanceChange(input: z.input<typeof decideSchema>): Promise<ReviewOutcome> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", review: null };
  const d = parsed.data;
  if (d.decision === "reject" && (d.note ?? "").length < 3) return { error: "Say why this change is rejected, so the preparer knows what to correct.", review: null };
  const r = await ready(d.employeeId);
  if ("error" in r) return { error: r.error, review: null };
  const { data, error } = await r.rpc.rpc("hr_decide_leave_balance_change", { p_review_id: d.reviewId, p_decision: d.decision, p_note: d.note || null });
  const review = data && typeof data === "object" ? parseReview((data as { review?: unknown }).review) : null;
  if (error || !review) {
    return { error: mapReviewError(error, "Could not save the decision. It is not known whether it was saved: reload the page and check this card before trying again."), review: null };
  }
  refresh(d.employeeId);
  return { error: null, review };
}
