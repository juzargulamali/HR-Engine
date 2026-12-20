"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { resolveInitialApprover } from "./approvals";
import { checkEncashmentHold, ENCASHMENT_LINE_KEPT, ENCASHMENT_QUANTITY_FIXED, HOLD_COULD_NOT_CHECK, HOLD_ERROR, isAutoEncashmentLine } from "./payroll-encashment-hold";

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
  if (error || !data) return { error: error?.message ?? "Could not create the export run." };

  const { error: linesError } = await supabase.rpc("generate_payroll_export_lines", { p_run_id: data.id });
  if (linesError) return { error: `Run created, but generating lines failed: ${linesError.message}` };

  revalidatePath("/payroll");
  redirect(`/payroll/${data.id}`);
}

export async function regenerateLines(runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("generate_payroll_export_lines", { p_run_id: runId });
  revalidatePath(`/payroll/${runId}`);
  return { error: error?.message ?? null };
}

export async function submitPayrollRun(runId: string, companyId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  // Hold: a run with automatic leave-encashment days cannot go to approval; an unreadable check never passes.
  const hold = await checkEncashmentHold(supabase, runId);
  if (hold.state === "unknown") return { error: HOLD_COULD_NOT_CHECK };
  if (hold.affected) return { error: HOLD_ERROR };

  const resolved = await resolveInitialApprover(supabase, "payroll_export_run", companyId, "", user.id); // employee_id unused for payroll's role-based steps
  if ("error" in resolved) return resolved;

  // Only a DRAFT is submitted. An old page, a second request or a retry after a lost reply finds the run already moved on: nothing is written
  // and the answer says so (the database refuses the same moves for a direct write: payroll_runs_status_transition_guard).
  const { data: moved, error: updateError } = await supabase.from("payroll_export_runs").update({ status: "submitted" }).eq("id", runId).eq("status", "draft").select("id");
  if (updateError) { revalidatePath(`/payroll/${runId}`); return { error: updateError.message }; }
  if (!moved || moved.length === 0) {
    const { data: now, error: readError } = await supabase.from("payroll_export_runs").select("status").eq("id", runId).maybeSingle();
    revalidatePath("/payroll");
    revalidatePath(`/payroll/${runId}`);
    if (readError || !now) return { error: "This run was not submitted, and its current status could not be loaded. Reload the page to see where it stands." };
    return { error: `This run was not submitted again: it is no longer a draft (status: ${String(now.status).replace(/_/g, " ")}). Nothing was changed. This page has been refreshed.` };
  }

  const { error: approvalError } = await supabase.rpc("create_initial_approval", {
    p_entity_type: "payroll_export_run",
    p_entity_id: runId,
  });
  if (approvalError) {
    // Without this, a failure here leaves the run stuck "submitted" with no approval step and no one able to act on it. It goes back to
    // draft (not cancelled) so Finance can press "Submit for approval" again. The recovery only ever undoes THIS submit: it matches a run
    // that is still "submitted", and the database refuses it once an approval step exists, so it cannot undo another request's success.
    const { data: reverted, error: revertError } = await supabase.from("payroll_export_runs").update({ status: "draft" }).eq("id", runId).eq("status", "submitted").select("id");
    revalidatePath("/payroll");
    revalidatePath(`/payroll/${runId}`);
    if (!revertError && reverted && reverted.length === 1) return { error: `Could not route this run for approval, so it was reverted to draft: ${approvalError.message}. Please try submitting again.` };
    return { error: `Could not route this run for approval: ${approvalError.message}. It was not changed back to draft, because it has moved on or is already with an approver. Reload the page to see where it stands.` };
  }

  revalidatePath("/payroll");
  revalidatePath(`/payroll/${runId}`);
  revalidatePath("/approvals");
  return { error: null };
}

export async function markPayrollSent(runId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data: run, error: readError } = await supabase.from("payroll_export_runs").select("status, sent_at").eq("id", runId).maybeSingle();
  if (readError) return { error: `Could not load this payroll run: ${readError.message}` };
  if (!run) return { error: "Could not find this payroll run." };
  // Only a CEO-approved run can have gone to the provider; the first sent date is never overwritten.
  if (run.status !== "approved") return { error: "Only an approved run can be marked as sent." };
  if (run.sent_at) return { error: `This run was already marked as sent on ${String(run.sent_at).slice(0, 10)}; that date is kept.` };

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
  if (error) return { error: error.message };
  if (!updated || updated.length === 0) return { error: "The run was not marked as sent: it changed or was already marked. Reload and check its status." };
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
  if (error) return { error: error.message };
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
  if (error) return { error: error.message };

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
  if (fetchError || !line) return { error: fetchError?.message ?? "Line not found." };
  // The stored quantity of an automatic leave-encashment line is days from the leave entry; it is not edited here (the database refuses it too).
  if (isAutoEncashmentLine(line)) return { error: ENCASHMENT_QUANTITY_FIXED };

  const { error } = await supabase
    .from("payroll_export_lines")
    .update({ amount: signedAmount(line.component_code, newAmount), is_manual: true })
    .eq("id", lineId);
  if (error) return { error: error.message };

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
  const { error } = await supabase.from("payroll_export_lines").delete().eq("id", lineId);
  if (error) return { error: error.message };
  revalidatePath(`/payroll/${runId}`);
  return { error: null };
}
