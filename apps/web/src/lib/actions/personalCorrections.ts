"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { PERSONAL_CORRECTION_CATEGORIES } from "@/lib/hr/personal-corrections";
import type { ActionState } from "./companies";
import { plainMessage } from "@/lib/messages/plain";

export interface PersonalCorrectionState extends ActionState {
  /** A short sentence when something was saved; null otherwise. */
  saved?: string | null;
}

/** The database's sentences for a refused or invalid request are written for people (42501, 22023); anything else is not shown raw. */
function refusal(error: { code?: string; message?: string }, fallback: string): string {
  if (error.code === "42501" || error.code === "22023") return plainMessage(error.message, fallback);
  if (error.code === "42883" || error.code === "PGRST202") return "Correction requests are not installed in this environment yet. Nothing was saved.";
  return fallback;
}

function refresh(employeeId?: string | null) {
  revalidatePath("/approvals");
  if (employeeId) revalidatePath(`/employees/${employeeId}`);
}

const requestSchema = z.object({
  category: z.enum(PERSONAL_CORRECTION_CATEGORIES, { message: "Choose what the correction is about." }),
  subject: z.string().trim().min(3, "Say which record needs correcting.").max(200, "Keep the record name under 200 characters."),
  currentValue: z.string().trim().min(1, "Enter what is recorded now.").max(500, "Keep it under 500 characters."),
  proposedValue: z.string().trim().min(1, "Enter what it should be.").max(500, "Keep it under 500 characters."),
  difference: z.string().trim().max(200, "Keep the difference under 200 characters.").optional(),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date the correction takes effect."),
  reason: z.string().trim().min(5, "Enter the reason (at least 5 characters).").max(1000, "Keep the reason under 1000 characters."),
  requestKey: z.string().min(8).max(100),
});

/**
 * An HR or Finance person asks for a correction to their own record. request_personal_correction() decides everything that matters: who the
 * requester is (the signed-in person's own employee record, never an id from the form), that they hold HR Admin or Finance for their own
 * company, and who handles it (their current reporting manager). The same request key sent twice creates one request.
 * Round 2 (Q19): any current employee may ask for an "attendance" correction; the database refuses the other kinds for anyone who is not an HR Admin or Finance holder.
 */
export async function requestPersonalCorrection(_prev: PersonalCorrectionState, formData: FormData): Promise<PersonalCorrectionState> {
  const parsed = requestSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  if (d.currentValue === d.proposedValue) return { error: "What it should be is the same as what is recorded now. Nothing to correct." };
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("request_personal_correction", {
    p_category: d.category, p_subject: d.subject, p_current_value: d.currentValue, p_proposed_value: d.proposedValue,
    p_difference: d.difference || null, p_effective_date: d.effectiveDate, p_reason: d.reason, p_request_key: d.requestKey,
  });
  if (error) return { error: refusal(error, "Couldn’t send the request. Nothing was saved. Try again.") };
  refresh(session.employeeId);
  const next = (data as { next_step?: string } | null)?.next_step;
  return { error: null, saved: `Sent. ${typeof next === "string" ? next : "It is waiting for a decision."}` };
}

const decideSchema = z.object({ requestId: z.string().uuid(), decision: z.enum(["approved", "declined"]), note: z.string().trim().max(500, "Keep the note under 500 characters.").optional() });

/** The requester's current manager (or the named reviewer) decides. decide_personal_correction() reads who that is at this moment. */
export async function decidePersonalCorrection(_prev: PersonalCorrectionState, formData: FormData): Promise<PersonalCorrectionState> {
  const parsed = decideSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  if (d.decision === "declined" && (d.note ?? "").length < 5) return { error: "Enter a short reason for declining (at least 5 characters)." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("decide_personal_correction", { p_request_id: d.requestId, p_decision: d.decision, p_note: d.note || null });
  if (error) return { error: refusal(error, "Couldn’t save the decision. Nothing was changed. Try again.") };
  refresh();
  return { error: null, saved: d.decision === "approved" ? "Approved. An authorised person other than the requester now makes the correction." : "Declined. The requester can see your reason." };
}

const reassignSchema = z.object({ requestId: z.string().uuid(), reviewerEmployeeId: z.string().uuid("Choose a reviewer."), note: z.string().trim().min(5, "Enter why a reviewer is being named (at least 5 characters).").max(500, "Keep the note under 500 characters.") });

/** Another HR Admin of the company names a reviewer. It gives the HR Admin no right to decide; the database refuses naming yourself. */
export async function reassignPersonalCorrection(_prev: PersonalCorrectionState, formData: FormData): Promise<PersonalCorrectionState> {
  const parsed = reassignSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reassign_personal_correction", { p_request_id: d.requestId, p_reviewer_employee_id: d.reviewerEmployeeId, p_note: d.note });
  if (error) return { error: refusal(error, "Couldn’t name the reviewer. Nothing was changed. Try again.") };
  refresh();
  const who = (data as { handler_name?: string } | null)?.handler_name;
  return { error: null, saved: `Reviewer named${typeof who === "string" ? `: ${who}` : ""}. They decide the request; you do not.` };
}

const LINK_KINDS = ["pay_change", "balance_review", "attendance_correction", "job_change", "employee_record_change"] as const;
const appliedSchema = z.object({
  requestId: z.string().uuid(),
  // "kind:id" of the recorded change chosen from the list the database offered. A typed note is not accepted: it proves nothing.
  change: z.preprocess((v) => (typeof v === "string" ? v : ""), z.string().regex(/^[a-z_]+:[0-9a-fA-F-]{36}$/, "Choose the recorded change that carried out this correction. A note is not enough.")),
});

/**
 * After approval: a different authorised person made the correction with the usual tool and links THAT RECORD here (HR Batch 1 round 2:
 * a typed reference no longer counts). The database checks that the record is a completed change to the requester's record, of the kind
 * the request is about, made after the approval by someone other than the requester; a pay change counts only once a second authorised
 * person approved it and it is in force. Nothing is posted by this action.
 */
export async function markPersonalCorrectionApplied(_prev: PersonalCorrectionState, formData: FormData): Promise<PersonalCorrectionState> {
  const parsed = appliedSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const supabase = await createClient();
  const [kind, changeId] = parsed.data.change.split(":") as [string, string];
  if (!(LINK_KINDS as readonly string[]).includes(kind)) return { error: "Choose the recorded change that carried out this correction." };
  const { error } = await supabase.rpc("mark_personal_correction_applied", { p_request_id: parsed.data.requestId, p_change_kind: kind, p_change_id: changeId });
  if (error) return { error: refusal(error, "Couldn’t link the correction. Nothing was changed. Try again.") };
  refresh();
  return { error: null, saved: "Linked to the recorded change. The request now shows as corrected." };
}

export async function withdrawPersonalCorrection(_prev: PersonalCorrectionState, formData: FormData): Promise<PersonalCorrectionState> {
  const requestId = z.string().uuid().safeParse(formData.get("requestId"));
  if (!requestId.success) return { error: "Couldn’t tell which request to withdraw. Reload the page and try again." };
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("withdraw_personal_correction", { p_request_id: requestId.data });
  if (error) return { error: refusal(error, "Couldn’t withdraw the request. Nothing was changed. Try again.") };
  refresh(session.employeeId);
  return { error: null, saved: "Withdrawn." };
}
