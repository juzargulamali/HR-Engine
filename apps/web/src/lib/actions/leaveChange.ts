"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { mapLeaveChangeError } from "@/lib/leave/change";

/**
 * HR Batch 1 round 2 (owner answer 14): asking to cancel, move or return unused days of APPROVED leave, and the manager's decision on it.
 * Every rule is in the database (request_leave_change, withdraw_leave_change, leave_change_send_to_manager, decide_leave_approval and the
 * trigger that applies an approved change); these actions only pass the request on and say what the database answered. No message is
 * sent to anyone from here: the manager finds it on Approvals.
 */
export interface LeaveChangeResult { error: string | null; saved?: string }

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const requestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cancel"), requestId: uuid, reason: z.string().trim().max(500).optional() }),
  z.object({ kind: z.literal("amend"), requestId: uuid, reason: z.string().trim().min(3, "Give a reason: your manager reads it before deciding.").max(500), newStartDate: isoDate, newEndDate: isoDate, halfDayStart: z.boolean(), halfDayEnd: z.boolean() }),
  z.object({ kind: z.literal("return_unused"), requestId: uuid, reason: z.string().trim().min(3, "Give a reason: your manager reads it before deciding.").max(500), unusedDays: z.number().positive().refine((n) => Math.round(n * 2) === n * 2, "Enter the unused days in whole or half days.") }),
]);
export type LeaveChangeRequestInput = z.input<typeof requestSchema>;

function refresh() {
  revalidatePath("/leave");
  revalidatePath("/approvals");
}

const NOT_SENT = "This could not be sent. Your leave is as it was: nothing was changed. Try again, or reload the page to see where it stands.";

export async function requestLeaveChange(input: LeaveChangeRequestInput): Promise<LeaveChangeResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered." };
  const d = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_leave_change", {
    p_request_id: d.requestId,
    p_kind: d.kind,
    p_reason: d.reason ? d.reason : null,
    p_new_start_date: d.kind === "amend" ? d.newStartDate : null,
    p_new_end_date: d.kind === "amend" ? d.newEndDate : null,
    p_new_half_day_start: d.kind === "amend" ? d.halfDayStart : null,
    p_new_half_day_end: d.kind === "amend" ? d.halfDayEnd : null,
    p_unused_days: d.kind === "return_unused" ? d.unusedDays : null,
  });
  refresh();
  if (error) return { error: mapLeaveChangeError(error, NOT_SENT) };
  return { error: null, saved: "Sent to your manager. Your leave stays booked and charged as it is until they decide." };
}

export async function withdrawLeaveChange(changeId: string): Promise<LeaveChangeResult> {
  if (!uuid.safeParse(changeId).success) return { error: "This could not be found. Reload the page." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("withdraw_leave_change", { p_change_id: changeId });
  refresh();
  if (error) return { error: mapLeaveChangeError(error, "This could not be withdrawn. Nothing was changed. Reload the page to see where it stands.") };
  return { error: null, saved: "Withdrawn. Your leave is exactly as it was." };
}

/** The employee, or an HR Admin of their company, sends a waiting change to the person who decides the employee's leave now. HR decides nothing by this. */
export async function sendLeaveChangeToManager(changeId: string): Promise<LeaveChangeResult> {
  if (!uuid.safeParse(changeId).success) return { error: "This could not be found. Reload the page." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("leave_change_send_to_manager", { p_change_id: changeId });
  refresh();
  if (error) return { error: mapLeaveChangeError(error, "This could not be sent on. Nothing was changed. Reload the page to see where it stands.") };
  return { error: null, saved: "Sent to the current manager. The leave stays booked as it is until they decide." };
}

const decideSchema = z.object({ approvalId: uuid, decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(2000).optional() });

/**
 * The assigned manager approves or rejects a change to approved leave. `stale` = the step was no longer open (withdrawn, sent to someone
 * else, or decided from another tab): the page reloads its list.
 */
export async function decideLeaveChange(input: { approvalId: string; decision: "approved" | "rejected"; note?: string }): Promise<LeaveChangeResult & { stale?: boolean }> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("decide_leave_approval", { p_approval_id: parsed.data.approvalId, p_decision: parsed.data.decision, p_comments: parsed.data.note ? parsed.data.note : null });
  refresh();
  if (!error) return { error: null, saved: parsed.data.decision === "approved" ? "Approved." : "Not approved. The leave was kept exactly as it was." };
  if (/already been decided|no longer waiting for a decision|no longer exists|was cancelled by the person who sent it/.test(error.message)) {
    return { error: "This was already decided, withdrawn or sent to someone else, so nothing was changed. Your list has been updated.", stale: true };
  }
  return { error: mapLeaveChangeError(error, "Your decision could not be saved. Nothing was changed. Reload the page before trying again.") };
}
