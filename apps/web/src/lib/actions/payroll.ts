"use server";

import { momentDateText } from "@/lib/format/business-date";
import { resolveCountryTimeZone } from "@enginious-hr/domain";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { callOnce, COULD_NOT_CONFIRM, databaseAnswered, freshStatus } from "./uncertain-outcome";
import { CARRIED_LINE_LOCKED, isCarriedCorrectionLine } from "@/lib/payroll/carried-correction";
import { checkEncashmentHold, ENCASHMENT_LINE_KEPT, ENCASHMENT_QUANTITY_FIXED, HOLD_COULD_NOT_CHECK, HOLD_ERROR, isAutoEncashmentLine } from "./payroll-encashment-hold";
import { plainMessage } from "@/lib/messages/plain";

const createRunSchema = z.object({
  companyId: z.string().uuid(),
  periodMonth: z.coerce.number().int().min(1).max(12),
  periodYear: z.coerce.number().int().min(2020).max(2100),
});

export async function createPayrollRun(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = createRunSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const { data, error } = await supabase
    .from("payroll_export_runs")
    .insert({ company_id: d.companyId, period_month: d.periodMonth, period_year: d.periodYear, generated_by: user.id })
    .select("id")
    .single();
  // Payroll roles (row 96 B10): an HR Admin of the company starts the run. The row policy refuses anyone else; say so in plain words.
  if (error && (error.code === "42501" || /row-level security/i.test((error?.message ?? "")))) return { error: "A payroll run is started by an HR Admin of this company. Nothing was created." };
  if (error || !data) return { error: plainMessage(error?.message, "Could not create the export run.") };

  const { error: linesError } = await supabase.rpc("generate_payroll_export_lines", { p_run_id: data.id });
  if (linesError) return { error: "The run was created, but its lines weren’t generated. Open the run and use Re-check for new lines." };

  revalidatePath("/payroll");
  redirect(`/payroll/${data.id}`);
}

export async function regenerateLines(runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("generate_payroll_export_lines", { p_run_id: runId });
  revalidatePath(`/payroll/${runId}`);
  return { error: error ? plainMessage(error.message) : null };
}

/**
 * "Prepare a replacement run" on a REJECTED run (payroll correction, Q25). The database creates ONE draft for the same company and period,
 * linked to the rejected run, and answers that same draft on a retry, a stale tab or a competing request (payroll_replace_rejected_run,
 * 20270126000800). The rejected run, its decisions and its history are not touched.
 *
 * The database also says whether THIS request created the draft. Only then are the draft's lines generated here. Opening a draft that
 * already exists is read-only: no generation, so no automatic line is rebuilt and no second check is recorded. Whether the draft was
 * created is decided in the database under its period lock; nothing here looks the draft up first.
 *
 * If the creating request's generation fails, the draft still opens. It shows as "not checked" and cannot be submitted until HR
 * presses "Re-check for new lines" (regenerateLines), which is the only other way a draft is generated.
 */
export async function replaceRejectedRun(runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("payroll_replace_rejected_run", { p_run_id: runId });
  const answer = data && typeof data === "object" && !Array.isArray(data) ? (data as { run_id?: unknown; created?: unknown }) : null;
  if (error || !answer || typeof answer.run_id !== "string" || typeof answer.created !== "boolean") {
    return { error: error && /^(Payroll run not found|Only a rejected payroll run|Only an HR Admin|A replacement run|Another payroll run|This rejected payroll run|Sign in)/.test(error.message) ? plainMessage(error.message) : "The replacement run could not be prepared. Nothing was changed. Try again." };
  }
  if (answer.created) {
    // A failure here is not reported as an error: the draft exists and opens unchecked, with Re-check on the page.
    await supabase.rpc("generate_payroll_export_lines", { p_run_id: answer.run_id });
  }
  revalidatePath("/payroll");
  redirect(`/payroll/${answer.run_id}`);
}

type PayrollCallError = { message?: string; code?: string; hint?: string } | null;
/** The database's own sentence when it wrote one for the person; otherwise the fallback. Never a raw constraint or permission text. */
function payrollRefusal(error: PayrollCallError, fallback: string): string {
  const message = error?.message ?? "";
  if (!message || /violates|row-level security|permission denied|relation |syntax error|function .* does not exist|Could not find the function|schema cache/i.test(message)) return fallback;
  if (message === "Not allowed") return "You do not have access to this payroll run, or your account is not active. Nothing was changed.";
  return /Nothing was (changed|saved)|Reload the page|Refresh to see/.test(message) ? message : `${message} Nothing was changed.`;
}

/**
 * "Submit to Finance" (payroll roles, row 96 B10). HR submits; the database opens the Finance step for an eligible Finance person who is
 * not the preparer or the submitter and has no pay change of their own on the run, and says so when there is none. Nothing is resolved
 * or routed here: who checks is decided in the database, under its locks, in the same transaction as the status move.
 */
export async function submitPayrollRun(runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  // Hold: a run with automatic leave-encashment days cannot go to approval; an unreadable check never passes.
  const hold = await checkEncashmentHold(supabase, runId);
  if (hold.state === "unknown") return { error: HOLD_COULD_NOT_CHECK };
  if (hold.affected) return { error: HOLD_ERROR };

  // ONE database call (submit_payroll_run): the status move and the first approval step succeed or fail together, as the signed-in person.
  // Only a draft is submitted; a repeat on a run already waiting changes nothing. The call is made once and never resent.
  const { data, error } = await callOnce(() => supabase.rpc("submit_payroll_run", { p_run_id: runId }));
  revalidatePath("/payroll");
  revalidatePath(`/payroll/${runId}`);
  revalidatePath("/approvals");
  if (data === "submitted" || data === "already_submitted") return { error: null };
  // The database refused: the whole call was rolled back, so the run, its lines and its history are as they were.
  if (error && databaseAnswered(error)) {
    return { error: payrollRefusal(error, "This run could not be submitted to Finance. Nothing was changed. Reload the page and try again.") };
  }
  // No answer (lost connection or lost reply): the run may have been submitted. Read it once; never report a draft on a guess.
  // "Submitted" alone proves nothing (a run can be marked submitted with no step): success is reported only when the status AND a real
  // pending approval step are both confirmed. Anything else, or anything unreadable, gets the short sentence.
  const now = await freshStatus(supabase, "payroll_export_runs", runId);
  if (now === "submitted" || now === "pending_approval") {
    const waiting = await callOnce(() => supabase.rpc("payroll_run_has_approval_step", { p_run_id: runId, p_pending_only: true }));
    if (!waiting.error && waiting.data === true) return { error: null };
  }
  return { error: COULD_NOT_CONFIRM };
}

const decideRunSchema = z.object({
  runId: z.string().uuid(),
  stage: z.enum(["finance", "executive"]),
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(2000).optional(),
  version: z.string().min(1).max(200),
});

export interface PayrollDecisionResult {
  error: string | null;
  /** The run on screen is no longer the run in the database (figures changed, or somebody decided first): the page offers a refresh. */
  stale?: boolean;
  /** This person had already recorded this same decision (a repeated press, a second tab): nothing new was written. */
  already?: boolean;
}

const STALE_HINTS = new Set(["payroll_version_changed", "payroll_already_decided", "payroll_not_waiting"]);

/**
 * The Finance check or the executive decision on a payroll run (payroll roles, row 96 B10). Two database calls by the signed-in person:
 *   1. payroll_decide_prepare(run, step, decision, reason, version): the person states which step, which decision and WHICH VERSION of
 *      the figures they are looking at. The database checks the person, their role now, the conflicts and the version, and refuses an
 *      approval of figures that changed. A repeat of a decision this person already recorded answers "replayed" and writes nothing.
 *   2. decide_leave_approval (unchanged, row 90): the decision itself. Its guard reads what was prepared, inside the decision's own
 *      transaction, and checks everything again; a decision that was not prepared is refused.
 * Either CEO or CTO may give the final decision; the first one recorded is the decision and the other is told who decided.
 * Nothing here chooses who may decide and no amount comes from the browser.
 */
export async function decidePayrollRun(input: { runId: string; stage: "finance" | "executive"; decision: "approved" | "rejected"; reason?: string; version: string }): Promise<PayrollDecisionResult> {
  const parsed = decideRunSchema.safeParse(input);
  if (!parsed.success) return { error: "This decision could not be read. Reload the page and try again. Nothing was changed." };
  const d = parsed.data;
  const reason = d.reason && d.reason.length > 0 ? d.reason : null;
  if (d.decision === "rejected" && (!reason || reason.length < 3)) return { error: "Give the reason for returning this payroll run. HR reads it on the run." };

  const supabase = await createClient();
  const prepare = () => callOnce(() => supabase.rpc("payroll_decide_prepare", { p_run_id: d.runId, p_stage: d.stage, p_decision: d.decision, p_reason: reason, p_version: d.version }));
  const refresh = () => { revalidatePath("/payroll"); revalidatePath(`/payroll/${d.runId}`); revalidatePath("/approvals"); };
  const answerOf = (data: unknown) => (data && typeof data === "object" && !Array.isArray(data) ? (data as { approval_id?: unknown; replayed?: unknown }) : null);

  const first = await prepare();
  if (first.error) {
    // A refusal does not re-render the page: the person reads the reason where they pressed, and "Refresh this run" reloads it.
    const e = first.error as PayrollCallError;
    if (databaseAnswered(e)) return { error: payrollRefusal(e, "This decision was refused. Nothing was changed. Reload the page."), stale: STALE_HINTS.has(e?.hint ?? "") };
    // Preparing is not deciding: nothing was decided, whatever happened to the reply.
    return { error: "The decision could not be sent. Nothing was decided. Check your connection and try again." };
  }
  const prepared = answerOf(first.data);
  if (prepared?.replayed === true) { refresh(); return { error: null, already: true }; }
  if (!prepared || typeof prepared.approval_id !== "string") { refresh(); return { error: "The decision could not be prepared. Nothing was decided. Reload the page and try again." }; }

  const decided = await callOnce(() => supabase.rpc("decide_leave_approval", { p_approval_id: prepared.approval_id as string, p_decision: d.decision, p_comments: reason }));
  if (!decided.error) { refresh(); return { error: null }; }
  const e = decided.error as PayrollCallError;
  if (databaseAnswered(e)) return { error: payrollRefusal(e, "This decision was refused. Nothing was changed. Reload the page."), stale: STALE_HINTS.has(e?.hint ?? "") };
  // No answer: the decision may have been recorded. Ask once what the database holds for this person and this step; never guess.
  const again = await prepare();
  if (!again.error && answerOf(again.data)?.replayed === true) { refresh(); return { error: null }; }
  if (again.error && databaseAnswered(again.error)) return { error: payrollRefusal(again.error as PayrollCallError, COULD_NOT_CONFIRM), stale: true };
  if (!again.error) return { error: "Your decision was not recorded. Nothing was changed. Press the button again." };
  return { error: COULD_NOT_CONFIRM, stale: true };
}

export async function markPayrollSent(runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data: run, error: readError } = await supabase.from("payroll_export_runs").select("status, sent_at, company_id").eq("id", runId).maybeSingle();
  if (readError) return { error: "This payroll run couldn’t be loaded. Nothing was changed. Reload and try again." };
  if (!run) return { error: "Could not find this payroll run." };
  // Only a CEO-approved run can have gone to the provider; the first sent date is never overwritten.
  if (run.status !== "approved") return { error: "Only an approved run can be marked as sent." };
  if (run.sent_at) {
    const { data: company } = await supabase.from("companies").select("country_code").eq("id", run.company_id).maybeSingle();
    return { error: `This run was already marked as sent on ${momentDateText(String(run.sent_at), resolveCountryTimeZone(company?.country_code))}; that date is kept.` };
  }

  // An approved run that still holds leave-encashment days (approved before the hold, or by a trusted path) cannot be marked sent.
  const hold = await checkEncashmentHold(supabase, runId);
  if (hold.state === "unknown") return { error: HOLD_COULD_NOT_CHECK };
  if (hold.affected) return { error: HOLD_ERROR };

  const { data: updated, error } = await supabase
    .from("payroll_export_runs")
    .update({ sent_at: new Date().toISOString() })
    .eq("id", runId)
    .eq("status", "approved")
    .is("sent_at", null)
    .select("id");
  // The database writes who marked it (sent_by) and refuses anyone who is not Finance for this company, and a month with a leave request still waiting for a Finance review.
  if (error) return { error: payrollRefusal(error, "The run was not marked as sent. Nothing was changed. Reload and check its status.") };
  if (!updated || updated.length === 0) return { error: "The run was not marked as sent: it changed, was already marked, or marking it is not yours to do (it is for Finance of this company). Reload and check its status." };
  revalidatePath(`/payroll/${runId}`);
  return { error: null };
}

/**
 * RLS only permits this while the run is still a draft — deleting it
 * cascades to its lines, releasing any reimbursement/leave-encashment rows
 * it had claimed back for a future run's generation (the same release a
 * rejection performs in decide_leave_approval()).
 */
export async function deletePayrollRun(runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.from("payroll_export_runs").delete().eq("id", runId);
  if (error) return { error: payrollRefusal(error, "The draft was not deleted. Nothing was changed.") };
  revalidatePath("/payroll");
  redirect("/payroll");
}

const MANUAL_COMPONENT_CODES = ["bonus", "deduction", "reimbursement", "basic_salary", "other_allowance"] as const;

const addManualLineSchema = z.object({
  runId: z.string().uuid(),
  employeeId: z.string().uuid(),
  componentCode: z.enum(MANUAL_COMPONENT_CODES),
  label: z.string().min(1, "A description is required for a manual line."),
  amount: z.coerce.number().positive("Amount must be a positive number."),
  currency: z.string().min(1),
});

/** Deductions are stored negative, everything else positive — matches
 * payroll_export_lines_component_sign_check. The Finance user always types
 * in a positive amount; this is the one place the sign is decided. */
function signedAmount(componentCode: string, amount: number): number {
  return componentCode === "deduction" ? -amount : amount;
}

export async function addManualPayrollLine(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = addManualLineSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const { error } = await supabase.from("payroll_export_lines").insert({
    run_id: d.runId,
    employee_id: d.employeeId,
    component_code: d.componentCode,
    amount: signedAmount(d.componentCode, d.amount),
    currency: d.currency,
    label: d.label,
    is_manual: true,
    source_reference_type: null,
    source_reference_id: null,
    created_by: user.id,
  });
  if (error) return { error: plainMessage(error.message) };

  revalidatePath(`/payroll/${d.runId}`);
  return { error: null };
}

/**
 * Applies the same sign convention as addManualPayrollLine, based on the
 * line's OWN component_code (fetched first, since the caller only sends the
 * positive value the user typed) — and marks the line is_manual = true so a
 * future "re-check for new lines" never stomps this correction, even if the
 * line started out auto-generated.
 */
export async function updatePayrollLineAmount(lineId: string, runId: string, newAmount: number): Promise<{ error: string | null }> {
  // A Server Action is a public endpoint — the client-side check in
  // EditPayrollLineForm doesn't bind the caller. Reject non-finite/non-positive
  // input here too: Postgres numeric's NaN sorts as "greater than everything"
  // for comparison purposes, so an unvalidated NaN could otherwise slip past
  // payroll_export_lines_component_sign_check's `< 0` / `> 0` tests.
  if (!Number.isFinite(newAmount) || newAmount <= 0) return { error: "Amount must be a positive number." };

  const supabase = await createClient();
  const { data: line, error: fetchError } = await supabase
    .from("payroll_export_lines")
    .select("component_code, source_reference_type")
    .eq("id", lineId)
    .single();
  if (fetchError || !line) return { error: plainMessage(fetchError?.message, "Line not found.") };
  // The stored quantity of an automatic leave-encashment line is days from the leave entry; it is not edited here (the database refuses it too).
  if (isAutoEncashmentLine(line)) return { error: ENCASHMENT_QUANTITY_FIXED };
  // A carried leave pay correction is never edited here, by anybody (the database refuses it too): it is withdrawn at its source.
  if (isCarriedCorrectionLine(line)) return { error: CARRIED_LINE_LOCKED };

  const { error } = await supabase
    .from("payroll_export_lines")
    .update({ amount: signedAmount(line.component_code, newAmount), is_manual: true })
    .eq("id", lineId);
  if (error) return { error: plainMessage(error.message) };

  revalidatePath(`/payroll/${runId}`);
  return { error: null };
}

/** RLS handles the Finance-only, draft-only restriction. */
export async function deletePayrollLine(lineId: string, runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  // An automatic leave-encashment line stays while its leave entry is unresolved (removing it would clear the hold). The database refuses it too; this stops a stale page early.
  const { data: line, error: readError } = await supabase.from("payroll_export_lines").select("component_code, source_reference_type").eq("id", lineId).maybeSingle();
  if (readError) return { error: "Could not check this line, so nothing was removed. Reload and try again." };
  if (line && isAutoEncashmentLine(line)) return { error: ENCASHMENT_LINE_KEPT };
  if (line && isCarriedCorrectionLine(line)) return { error: CARRIED_LINE_LOCKED };
  const { error } = await supabase.from("payroll_export_lines").delete().eq("id", lineId);
  if (error) return { error: plainMessage(error.message) };
  revalidatePath(`/payroll/${runId}`);
  return { error: null };
}

const reviewDecisionSchema = z.object({
  runId: z.string().uuid(),
  employeeId: z.string().uuid(),
  decision: z.enum(["pay_amount", "no_salary_line", "split"], { message: "Choose an amount to pay on this run, or no salary line on this run." }),
  amount: z.string().trim().optional(),
  stipend: z.string().trim().optional(),
  reason: z.string().trim().min(3, "Give the reason for this decision."),
});

export interface ReviewDecisionState extends ActionState {
  /** What the person typed, handed back so a refused save does not empty the form. */
  values?: { decision: string; amount: string; reason: string; stipend?: string };
  saved?: boolean;
}

/**
 * Finance's decision on one "needs Finance review" case of a draft run: the amount to pay on this run (stored as a hand-entered basic
 * salary line with the reason) or no salary line on this run. Nothing is calculated here. The database (payroll_record_review_decision)
 * checks the person, the company, the draft status and that it is not their own pay, records who decided, and treats a repeat of the
 * same decision as already done.
 */
export async function recordPayrollReviewDecision(_prevState: ReviewDecisionState, formData: FormData): Promise<ReviewDecisionState> {
  const values = { decision: String(formData.get("decision") ?? ""), amount: String(formData.get("amount") ?? ""), reason: String(formData.get("reason") ?? ""), ...(formData.has("stipend") ? { stipend: String(formData.get("stipend")) } : {}) };
  const parsed = reviewDecisionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the decision and try again.", values };
  const d = parsed.data;
  let amount: number | null = null;
  const stipend = Number(d.stipend);
  if (d.decision === "split" && (!d.stipend || !Number.isFinite(stipend) || stipend <= 0)) return { error: "Enter the stipend part as a positive number.", values };
  if (d.decision !== "no_salary_line") {
    amount = Number(d.amount);
    if (!d.amount || !Number.isFinite(amount) || amount <= 0) return { error: "Enter the amount to pay on this run as a positive number.", values };
  }

  const supabase = await createClient();
  const { data, error } = await callOnce(() => d.decision === "split"
    ? supabase.rpc("payroll_decide_conversion_split" as never, { p_run_id: d.runId, p_employee_id: d.employeeId, p_stipend: stipend, p_salary: amount, p_reason: d.reason } as never)
    : supabase.rpc("payroll_record_review_decision", { p_run_id: d.runId, p_employee_id: d.employeeId, p_decision: d.decision as "pay_amount" | "no_salary_line", p_amount: amount, p_reason: d.reason }));
  revalidatePath(`/payroll/${d.runId}`);
  if (data === "recorded" || data === "already") return { error: null, saved: true };
  if (error && databaseAnswered(error)) {
    const message = error.message ?? "";
    if (message === "Not allowed") return { error: "You do not have access to record this decision. It is for the Finance role of this run's company. Nothing was changed.", values };
    return { error: /Nothing was changed|Reload the page/.test(message) ? message : `${message} Nothing was changed.`, values };
  }
  // No answer: the decision may have been recorded. A repeat of the same decision is safe (the database answers "already").
  return { error: "The decision could not be confirmed. Reload the page to see whether it was recorded before trying again.", values };
}
