"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

/**
 * Late leave payroll corrections: what Finance and HR do under "Leave pay differences" on the Approvals page.
 *   - Finance settles a finding (leave_pay_finding_resolve): no difference, settled on the run that was prepared again, or its own verified figure for a month that was sent and paid;
 *   - HR confirms or disputes how the leave is recorded (leave_pay_finding_hr_confirm). HR sees and decides no figure;
 *   - Finance withdraws a carried figure whose source is wrong (leave_payroll_adjustment_withdraw), with a reason.
 * The database decides who may do each, checks every figure and refuses the rest. Nothing about eligibility or amounts is taken from
 * the browser on trust, and nothing here computes pay. A refusal written for staff is passed on in its own words; any other failure
 * says only that nothing was changed.
 */
export interface LeavePayFindingState {
  error: string | null;
}

const KNOWN: RegExp[] = [
  /^This finding could not be found, or it is not yours to (settle|confirm)\.$/,
  /^You cannot settle a pay finding about your own leave\./,
  /^Say how this is settled\.$/,
  /^This finding for \d{4}-\d{2} was already settled, differently /,
  /^Give the reason\. Nothing was saved\.$/,
  /^Only a month whose run is approved and not yet sent/,
  /^The run for \d{4}-\d{2} was already released as approved\./,
  /^That can be said only once the run you reviewed has been returned/,
  /^A figure can be carried to the next payroll only for a month whose payroll was sent\./,
  /^A pay difference for \d{4}-\d{2} can be carried /,
  /^Give the amount as a positive number and its currency for /,
  /^The currency for \d{4}-\d{2} must be /,
  /^A recovery from pay for \d{4}-\d{2} needs /,
  /^This leave request was rejected or cancelled/,
  /^You cannot confirm the classification of your own leave\./,
  /^You recorded this pay finding as Finance/,
  // one person never classifies the leave as HR and proposes or verifies its figure as Finance (either order); each names the next step
  /^You confirmed this leave as HR, so you cannot also settle its pay figure as Finance\./,
  /^The HR agreement on this leave is yours, so you cannot also verify its pay figure as Finance\./,
  /^You proposed or verified this pay figure as Finance, so you cannot also confirm the leave as HR\./,
  /^Choose Confirm or Dispute\.$/,
  /^HR has already answered this /,
  /^This finding is not waiting for HR\./,
  /^Say what is not right about how this leave is recorded\./,
  /^The note must be 500 characters or fewer\.$/,
  /^You cannot withdraw a pay difference recorded for yourself\./,
  /^Give the reason for withdrawing this pay difference\.$/,
  /^This pay difference is on a payroll run that is already approved/,
];
const plain = (message: string | null | undefined, fallback: string) => (message && KNOWN.some((re) => re.test(message)) ? message : fallback);

function done() {
  revalidatePath("/approvals");
  revalidatePath("/payroll");
}

/**
 * A stale page asks again for something already settled. The database words every such refusal as "settled differently", which is wrong for the same
 * choice sent again (another reason, or a second tab): that one is simply already settled, and the next safe step is to refresh. A genuinely different
 * decision keeps the database's own words. If the finding cannot be read, the database's words stand.
 */
async function settledMessage(supabase: Awaited<ReturnType<typeof createClient>>, findingId: string, chosen: string, databaseWords: string): Promise<string> {
  try {
    // The table is read-only for Finance by policy and is not in the generated types (the screens read it through leave_pay_findings_to_act).
    const reader = supabase as unknown as { from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: unknown; error: unknown }> } } } };
    const { data, error } = await reader.from("leave_pay_findings").select("status, resolution").eq("id", findingId).maybeSingle();
    const row = data as { status?: string; resolution?: { finding?: string } | null } | null;
    if (error || !row || row.status !== "settled" || row.resolution?.finding !== chosen) return databaseWords;
    const month = /for (\d{4}-\d{2})/.exec(databaseWords)?.[1];
    return `This finding${month ? ` for ${month}` : ""} is already settled, with the same choice. Nothing was changed and nothing more is needed here. Refresh to see how it was settled.`;
  } catch {
    return databaseWords;
  }
}

const resolveSchema = z.object({
  findingId: z.string().uuid(),
  finding: z.enum(["no_difference", "settled_on_run", "underpaid", "recover"], { message: "Choose how this is settled." }),
  reason: z.string().trim().min(3, "Give the reason (at least 3 characters).").max(500, "Keep the reason under 500 characters."),
  amount: z.string().trim().max(30),
  currency: z.string().trim().max(3),
  authorisation: z.string().trim().max(500, "Keep the authorisation under 500 characters."),
  paymentConfirmed: z.boolean(),
});

export async function resolveLeavePayFinding(_prev: LeavePayFindingState, formData: FormData): Promise<LeavePayFindingState> {
  const parsed = resolveSchema.safeParse({
    findingId: formData.get("findingId"), finding: formData.get("finding"), reason: formData.get("reason") ?? "", amount: formData.get("amount") ?? "",
    currency: formData.get("currency") ?? "", authorisation: formData.get("authorisation") ?? "", paymentConfirmed: formData.get("paymentConfirmed") === "true",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  const figure = d.finding === "underpaid" || d.finding === "recover";
  // Only what was typed is sent. Whether the month was sent, whether HR has classified the leave and whether the figure may be carried
  // are decided by the database from its own records.
  const resolution: Record<string, string | boolean> = { finding: d.finding, reason: d.reason };
  if (figure) {
    resolution.amount = d.amount;
    resolution.currency = d.currency.toUpperCase();
    if (d.paymentConfirmed) resolution.payment_confirmed = true;
    if (d.finding === "recover") resolution.authorisation = d.authorisation;
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("leave_pay_finding_resolve", { p_finding_id: d.findingId, p_resolution: resolution });
  if (error) {
    const shown = plain(error.message, "Could not save this. Nothing was changed. Reload the page and try again.");
    if (error.hint === "finding_already_settled") return { error: await settledMessage(supabase, d.findingId, d.finding, shown) };
    return { error: shown };
  }
  done();
  const result = (data ?? {}) as { needs?: unknown; carried?: unknown };
  redirect(`/approvals?updated=${result.needs === "hr_classification" ? "finding_needs_hr" : result.needs === "reconcile" ? "finding_released" : result.carried === true ? "finding_carried" : "finding_settled"}`);
}

const hrSchema = z.object({
  findingId: z.string().uuid(),
  decision: z.enum(["confirmed", "disputed"], { message: "Choose Confirm or Dispute." }),
  note: z.string().trim().max(500, "The note must be 500 characters or fewer."),
});

export async function confirmLeavePayFindingAsHr(_prev: LeavePayFindingState, formData: FormData): Promise<LeavePayFindingState> {
  const parsed = hrSchema.safeParse({ findingId: formData.get("findingId"), decision: formData.get("decision"), note: formData.get("note") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  if (parsed.data.decision === "disputed" && parsed.data.note.length < 3) return { error: "Say what is not right about how this leave is recorded. Finance reads it." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("leave_pay_finding_hr_confirm", { p_finding_id: parsed.data.findingId, p_decision: parsed.data.decision, p_note: parsed.data.note === "" ? null : parsed.data.note });
  if (error) return { error: plain(error.message, "Could not save your answer. Nothing was changed. Reload the page and try again.") };
  done();
  redirect(`/approvals?updated=${parsed.data.decision === "confirmed" ? "finding_hr_confirmed" : "finding_hr_disputed"}`);
}

const withdrawSchema = z.object({
  adjustmentId: z.string().uuid(),
  reason: z.string().trim().min(3, "Give the reason for withdrawing this pay difference.").max(500, "Keep the reason under 500 characters."),
});

export async function withdrawCarriedCorrection(_prev: LeavePayFindingState, formData: FormData): Promise<LeavePayFindingState> {
  const parsed = withdrawSchema.safeParse({ adjustmentId: formData.get("adjustmentId"), reason: formData.get("reason") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("leave_payroll_adjustment_withdraw", { p_id: parsed.data.adjustmentId, p_reason: parsed.data.reason });
  if (error) return { error: plain(error.message, "Could not withdraw this. Nothing was changed. Reload the page and try again.") };
  done();
  redirect(`/approvals?updated=${data === "withdrawn_return_run" ? "correction_withdrawn_return" : "correction_withdrawn"}`);
}
