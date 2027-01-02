"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { plainMessage } from "@/lib/messages/plain";

/**
 * The final settlement statement's steps (migration 20270126000800). Each action only passes what the person typed to the database function,
 * which checks who they are, their role for the employee's own company, the three-person separation and whether the inputs changed.
 * Every function is safe to repeat: a second identical call returns the result already saved.
 * `values` carries what was typed back to the form, so a failed save never loses it.
 */
export interface SettlementActionState {
  error: string | null;
  ok?: string | null;
  values?: Record<string, string>;
}

const uuid = z.string().uuid();
const text = (max: number) => z.preprocess((v) => (typeof v === "string" ? v.trim() : ""), z.string().max(max, `Keep this under ${max} characters.`));
const typed = (formData: FormData): Record<string, string> => Object.fromEntries([...formData].filter(([, v]) => typeof v === "string")) as Record<string, string>;

/**
 * The settlement functions raise their own staff-ready sentences (codes P0001, 42501 and 40001). Anything else (a network failure, a refused
 * grant, an unexpected database error) gets the plain fallback, so no technical wording reaches the screen.
 */
function plain(error: { message?: string; code?: string }, fallback: string): string {
  const own = error.code === "P0001" || error.code === "40001" || (error.code === "42501" && !/^permission denied/i.test((error?.message ?? "")));
  return own ? plainMessage(error.message, fallback) : fallback;
}

const saveSchema = z.object({ employeeId: uuid, fingerprint: z.string().min(1), note: text(2000) });

export async function saveSettlementVersion(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = saveSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("final_settlement_save", { p_employee_id: parsed.data.employeeId, p_expected_fingerprint: parsed.data.fingerprint, p_note: parsed.data.note || null });
  if (error) {
    // The figures moved while the page was open: show the new ones, keep the note.
    if (error.code === "40001") revalidatePath(`/employees/${parsed.data.employeeId}`);
    return { error: plain(error, "The version could not be saved. Nothing was changed. Check the figures and try again."), values };
  }
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  const version = (data as { version_no?: number } | null)?.version_no;
  return { error: null, ok: version ? `Version ${version} saved. It now waits for the Finance check.` : "Saved." };
}

const stepSchema = z.object({ employeeId: uuid, statementId: uuid, note: text(2000) });

export async function recordSettlementFinanceCheck(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = stepSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const supabase = await createClient();
  const { error } = await supabase.rpc("final_settlement_finance_check", { p_statement_id: parsed.data.statementId, p_note: parsed.data.note || null });
  if (error) {
    if (error.code === "40001") revalidatePath(`/employees/${parsed.data.employeeId}`);
    return { error: plain(error, "The Finance check could not be recorded. Nothing was changed. Try again."), values };
  }
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  return { error: null, ok: "Finance check recorded. The version now waits for a CEO or CTO to approve." };
}

const approveSchema = z.object({ employeeId: uuid, statementId: uuid, understood: z.literal("yes", { message: "Tick the box to confirm what approval means." }) });

export async function approveSettlementVersion(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = approveSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const supabase = await createClient();
  const { error } = await supabase.rpc("final_settlement_approve", { p_statement_id: parsed.data.statementId });
  if (error) {
    if (error.code === "40001") revalidatePath(`/employees/${parsed.data.employeeId}`);
    return { error: plain(error, "The approval could not be recorded. Nothing was changed. Try again."), values };
  }
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  return { error: null, ok: "Approved as a liability. Nothing has been marked as paid." };
}

const reopenSchema = z.object({ employeeId: uuid, statementId: uuid, reason: text(2000).pipe(z.string().min(5, "Give the reason for reopening review (at least 5 characters).")) });

export async function reopenSettlementVersion(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = reopenSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const supabase = await createClient();
  const { error } = await supabase.rpc("final_settlement_reopen", { p_statement_id: parsed.data.statementId, p_reason: parsed.data.reason });
  if (error) return { error: plain(error, "Review could not be reopened. Nothing was changed. Try again."), values };
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  return { error: null, ok: "Review reopened. The earlier version is kept for the record." };
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date.");
const validationSchema = z.object({
  employeeId: uuid,
  companyId: uuid,
  countryCode: z.string().min(2).max(3),
  component: z.enum(["exit_leave", "end_of_service_benefit"]),
  applies: z.enum(["yes", "no"]),
  ruleVersion: text(120).pipe(z.string().min(1, "Enter the rule version the reviewer validated.")),
  regime: text(300).pipe(z.string().min(1, "Enter the regime and contract type the method covers.")),
  payBasis: text(300).pipe(z.string().min(1, "Enter the pay basis the reviewer confirmed.")),
  divisor: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().positive("The divisor must be more than zero.").optional()),
  effectiveFrom: date,
  workedExampleRef: text(300).pipe(z.string().min(1, "Enter where the worked example is kept.")),
  localReviewerName: text(200).pipe(z.string().min(1, "Enter the local payroll reviewer's name.")),
  validatedOn: date,
});

export async function recordSettlementMethodValidation(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = validationSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const d = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("settlement_method_validation_record", {
    p_company_id: d.companyId, p_country_code: d.countryCode, p_component: d.component, p_applies: d.applies === "yes", p_rule_version: d.ruleVersion, p_regime: d.regime,
    p_pay_basis: d.payBasis, p_daily_rate_divisor: d.divisor ?? null, p_effective_from: d.effectiveFrom, p_worked_example_ref: d.workedExampleRef,
    p_local_reviewer_name: d.localReviewerName, p_validated_on: d.validatedOn,
  });
  if (error) return { error: plain(error, "The validation could not be recorded. Nothing was changed. Try again."), values };
  revalidatePath(`/employees/${d.employeeId}`);
  return { error: null, ok: "Validation recorded. Statements now show the reviewer and the rule version beside the figure." };
}

const answerSchema = z.object({ employeeId: uuid, statementId: uuid, claimId: uuid, answer: z.enum(["paid", "unpaid", "unsure"], { message: "Choose yes, no or unsure." }), note: text(500) });
const ANSWERED = { paid: "Recorded as paid. It stays out of every payment.", unpaid: "Recorded as not paid. It can now be paid once, by payroll or a new settlement version.", unsure: "Recorded as unsure. Payment stays held until Finance answers yes or no." } as const;

export async function answerSettlementPayment(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = answerSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const supabase = await createClient();
  const { error } = await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ error: { message: string; code?: string } | null }> }).rpc("final_settlement_payment_answer", {
    p_statement_id: parsed.data.statementId, p_claim_id: parsed.data.claimId, p_answer: parsed.data.answer, p_note: parsed.data.note || null,
  });
  // read again either way: someone else may have answered, and a lost reply must show what was saved
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  if (error) {
    const own = error.code === "22023" ? plainMessage(error.message) : plain(error, "We couldn't confirm the answer was recorded. Reload and check before trying again.");
    return { error: own, values };
  }
  revalidatePath("/approvals");
  revalidatePath("/reimbursements");
  return { error: null, ok: ANSWERED[parsed.data.answer] };
}

const raiseSchema = z.object({ employeeId: uuid, answerId: uuid, reason: text(500), evidence: text(500) });
const reviewSchema = z.object({ employeeId: uuid, correctionId: uuid, outcome: z.enum(["verified", "rejected", "unsure"], { message: "Choose verify, reject or keep held." }), note: text(500), reconciliation: text(500) });
const REVIEWED = { verified: "Verified. The corrected answer is now the one in force.", rejected: "Rejected. The earlier answer stays in force.", unsure: "Kept held. It can be finished later." } as const;

/** One database call, then the page is read again either way, so a lost reply shows what was saved. */
async function correction(name: string, args: Record<string, unknown>, employeeId: string, values: Record<string, string>, ok: string): Promise<SettlementActionState> {
  const supabase = await createClient();
  const { error } = await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ error: { message: string; code?: string } | null }> }).rpc(name, args);
  revalidatePath(`/employees/${employeeId}`);
  if (error) {
    return { error: error.code === "22023" ? plainMessage(error.message) : plain(error, "We couldn't confirm that was recorded. Reload and check before trying again."), values };
  }
  revalidatePath("/approvals");
  revalidatePath("/reimbursements");
  return { error: null, ok };
}

export async function raiseSettlementCorrection(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = raiseSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  return correction("final_settlement_correction_raise", { p_answer_id: parsed.data.answerId, p_reason: parsed.data.reason, p_evidence: parsed.data.evidence }, parsed.data.employeeId, values,
    "Correction raised. The claim is held until a second Finance person checks it.");
}

export async function reviewSettlementCorrection(_prev: SettlementActionState, formData: FormData): Promise<SettlementActionState> {
  const values = typed(formData);
  const parsed = reviewSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  return correction("final_settlement_correction_review", { p_correction_id: parsed.data.correctionId, p_outcome: parsed.data.outcome, p_note: parsed.data.note, p_reconciliation: parsed.data.reconciliation || null },
    parsed.data.employeeId, values, REVIEWED[parsed.data.outcome]);
}
