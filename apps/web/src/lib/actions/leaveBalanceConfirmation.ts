"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditEmployeeCore, computeConfirmationBasis, type FteFractionPeriod } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { readLeaveBalanceFacts, type RpcClient } from "@/lib/hr/leaveBalanceData";
import {
  annualPreview,
  breakdownProblem,
  DEDUCTION_STATEMENT,
  mapConfirmError,
  reasonNeeded,
  recoveryPreview,
  type BreakdownRow,
  type LeaveBalanceFacts,
  type LeaveBalancePreview,
} from "@/lib/hr/leaveBalances";

/**
 * HR's "Confirm leave balances" actions. Every figure shown or saved comes from the database functions (hr_leave_balance_facts, hr_confirm_leave_balances,
 * hr_classify_recovery_credit) through the signed-in user's own session, so the database decides who may see and change what. The only thing computed here is the
 * Annual entitlement basis, by the shared domain calculator (computeConfirmationBasis), from the employee's own country, hire date and contract history read with the
 * same session: a figure sent by the form is never trusted for entitlement.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date the figures are through.");
const figure = z.number({ message: "Enter days as a number." }).min(0, "Days cannot be negative.").max(1000, "That is more days than a balance can hold.");
const row = z.object({
  days: z.number().positive("Each row needs more than 0 days."),
  earned_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  note: z.string().trim().max(200).nullish(),
});
const annualSchema = z.object({ figure, mode: z.enum(["fresh_start", "imported_balance"]) });
const recoverySchema = z.object({ figure, breakdown: z.array(row).max(50).default([]), acknowledgeUnclassified: z.boolean().default(false) });

const previewSchema = z.object({
  employeeId: z.string().uuid(),
  confirmedThrough: date,
  annual: annualSchema.nullable(),
  recovery: recoverySchema.nullable(),
});
const confirmSchema = previewSchema.extend({
  reason: z.string().trim().max(500, "The reason must be 500 characters or fewer.").optional(),
  evidenceToken: z.string().min(1, "Reload the balances before confirming.").max(200),
  idempotencyKey: z.string().min(8).max(100),
  understood: z.literal(true, { message: "Tick the box to confirm you have checked the figures." }),
});
const classifySchema = z.object({
  employeeId: z.string().uuid(),
  creditId: z.string().uuid(),
  breakdown: z.array(row).min(1, "Add at least one row.").max(50),
  reason: z.string().trim().min(1, "A reason is required.").max(500, "The reason must be 500 characters or fewer."),
  evidenceToken: z.string().min(1).max(200),
  idempotencyKey: z.string().min(8).max(100),
});

export interface FactsOutcome { error: string | null; facts: LeaveBalanceFacts | null }
export interface PreviewOutcome { error: string | null; preview: LeaveBalancePreview | null }
export interface ConfirmedKind { confirmation_id: string; kind: string; posted_delta: number; resulting_balance: number; ledger_entry_id: string | null; status: string; unclassified_days?: number }
export interface ConfirmResult { replayed: boolean; confirmed_through: string; annual: ConfirmedKind | null; recovery: ConfirmedKind | null }
export interface ConfirmOutcome { error: string | null; stale: boolean; result: ConfirmResult | null }
export interface ClassifyOutcome { error: string | null; stale: boolean; result: Record<string, unknown> | null }

type Failure = { error: string };
interface Prepared {
  supabase: Awaited<ReturnType<typeof createClient>>;
  rpc: RpcClient;
  facts: LeaveBalanceFacts;
  employee: { id: string; company_id: string; hire_date: string; country_code: string };
}

const REVALIDATE = (id: string) => {
  revalidatePath(`/employees/${id}`);
  revalidatePath("/employees");
  revalidatePath("/leave");
  revalidatePath("/approvals");
};

/** Session, employee read, HR Admin check of the employee's company, then the facts for the chosen date. Shared by every action here. */
async function prepare(employeeId: string, confirmedThrough: string | null): Promise<Failure | Prepared> {
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { data: employee, error } = await supabase.from("employees").select("id, company_id, hire_date, country_code, employment_status, deleted_at").eq("id", employeeId).maybeSingle();
  if (error) return { error: "Could not load this employee. Nothing was saved. Try again." };
  if (!employee) return { error: "You cannot see this employee record." };
  if (employee.deleted_at) return { error: "This employee record was removed. Restore it before confirming balances." };
  if (employee.employment_status === "terminated") return { error: "This person has left, so their balances are not confirmed here." };
  if (!canEditEmployeeCore(session.grants, employee.company_id)) return { error: "Only an HR Admin of this employee's company can confirm leave balances." };
  const rpc = supabase as unknown as RpcClient;
  const read = await readLeaveBalanceFacts(rpc, employee.id, confirmedThrough);
  if (!read.facts) return { error: "Could not load the leave balances. Nothing was saved. Try again." };
  return { supabase, rpc, facts: read.facts, employee };
}

/** The Annual basis for the chosen date: contract history is read (Poland only) with the viewer's session; a failed read is an error, never "no history". */
async function annualBasis(p: Prepared, mode: "fresh_start" | "imported_balance", confirmedThrough: string): Promise<Failure | { basis: ReturnType<typeof computeConfirmationBasis> }> {
  let history: FteFractionPeriod[] | undefined;
  if (p.employee.country_code === "PL") {
    const { data, error } = await p.supabase.from("employment_contracts").select("start_date, fte_fraction").eq("employee_id", p.employee.id);
    if (error || !data) return { error: "Could not load the contract history that Poland's entitlement needs. Nothing was saved. Try again." };
    history = data.map((c) => ({ effectiveFrom: c.start_date, fteFraction: Number(c.fte_fraction) }));
  }
  return { basis: computeConfirmationBasis({ countryCode: p.employee.country_code, hireDate: p.employee.hire_date, confirmedThrough, mode, fteFractionHistory: history }) };
}

/** Refuses what the form must never send: a future date, a date before hire, a past date that cannot be reconstructed, a fresh start that is not allowed. */
function dateProblem(facts: LeaveBalanceFacts, confirmedThrough: string, annual: boolean, recovery: boolean, mode: string | null): string | null {
  const today = facts.employee.local_today;
  if (confirmedThrough > today) return "The confirmation date cannot be in the future.";
  if (confirmedThrough < facts.employee.hire_date) return "The confirmation date cannot be before the hire date: nothing accrues before employment.";
  if (confirmedThrough < today) {
    if (annual && !facts.annual.reconstructable) return facts.annual.reconstruct_note ?? "That date cannot be rebuilt reliably from the ledger. Confirm the figure the person has today instead.";
    if (recovery && !facts.recovery.reconstructable) return facts.recovery.reconstruct_note ?? "That date cannot be rebuilt reliably from the ledger. Confirm the figure the person has today instead.";
  }
  if (annual && mode === "fresh_start" && !facts.annual.fresh_start_allowed) return "A fresh start is only possible for someone with no Annual Leave history, confirmed on the joining date. Confirm the figure the person has instead.";
  return null;
}

function recoveryProblem(r: z.infer<typeof recoverySchema>, facts: LeaveBalanceFacts): string | null {
  const increase = Math.round((r.figure - facts.recovery.spendable) * 100) / 100;
  if (increase <= 0) return null;
  if (r.acknowledgeUnclassified) return null;
  return breakdownProblem(r.breakdown as BreakdownRow[], increase, facts.employee.local_today);
}

function buildPreview(facts: LeaveBalanceFacts, d: z.infer<typeof previewSchema>, annualBasisResult: ReturnType<typeof computeConfirmationBasis> | null): LeaveBalancePreview {
  const annual = d.annual && annualBasisResult ? annualPreview(facts, d.annual, annualBasisResult.ok ? { ok: true, entitlementCovered: annualBasisResult.entitlementCovered, grantDue: annualBasisResult.grantDue } : annualBasisResult) : null;
  const recovery = d.recovery ? recoveryPreview(facts, { figure: d.recovery.figure, breakdown: d.recovery.breakdown as BreakdownRow[], acknowledgeUnclassified: d.recovery.acknowledgeUnclassified }) : null;
  const exceptions: string[] = [];
  if (d.annual) for (const r of facts.annual.reasons) exceptions.push(`Annual Leave: ${r}`);
  if (d.recovery) for (const r of facts.recovery.reasons) exceptions.push(`Recovery Leave: ${r}`);
  if (facts.annual.pending_request_days > 0 && d.annual) exceptions.push(`${facts.annual.pending_request_days} Annual day${facts.annual.pending_request_days === 1 ? "" : "s"} of pending requests are not counted: they are not deducted yet.`);
  const why = reasonNeeded(facts, annual, recovery);
  return {
    confirmedThrough: facts.confirmed_through,
    evidenceToken: facts.evidence_token,
    annual,
    recovery,
    reasonRequired: why.required,
    reasonWhy: why.why,
    exceptions,
    deductionStatement: DEDUCTION_STATEMENT,
    facts,
  };
}

/** Loads the facts for an employee and date (the form calls this when the date changes or after a stale refusal). Read-only. */
export async function loadLeaveBalanceFacts(input: { employeeId: string; confirmedThrough?: string | null }): Promise<FactsOutcome> {
  const p = z.object({ employeeId: z.string().uuid(), confirmedThrough: date.nullish() }).safeParse(input);
  if (!p.success) return { error: "Invalid input.", facts: null };
  const prep = await prepare(p.data.employeeId, p.data.confirmedThrough ?? null);
  if ("error" in prep) return { error: prep.error, facts: null };
  return { error: null, facts: prep.facts };
}

/**
 * Preview BEFORE saving: current amount, HR figure, exact signed difference, effective date, resulting balance, exceptions and what automation does next.
 * Read-only: nothing is posted. Uses the facts function for the figures and the shared domain calculator for the Annual entitlement basis.
 */
export async function previewLeaveBalanceConfirmation(input: z.input<typeof previewSchema>): Promise<PreviewOutcome> {
  const parsed = previewSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", preview: null };
  const d = parsed.data;
  if (!d.annual && !d.recovery) return { error: "Enter the remaining Annual days, the remaining Recovery days, or both. A blank field is left unconfirmed.", preview: null };
  const prep = await prepare(d.employeeId, d.confirmedThrough);
  if ("error" in prep) return { error: prep.error, preview: null };
  const problem = dateProblem(prep.facts, d.confirmedThrough, !!d.annual, !!d.recovery, d.annual?.mode ?? null);
  if (problem) return { error: problem, preview: null };
  if (d.recovery) {
    const rp = recoveryProblem(d.recovery, prep.facts);
    if (rp) return { error: rp, preview: null };
  }
  let basis: ReturnType<typeof computeConfirmationBasis> | null = null;
  if (d.annual) {
    const b = await annualBasis(prep, d.annual.mode, d.confirmedThrough);
    if ("error" in b) return { error: b.error, preview: null };
    basis = b.basis;
    if (!basis.ok && d.annual.mode === "fresh_start") return { error: `A fresh start needs the entitlement due on the joining date, which could not be worked out: ${basis.reason}`, preview: null };
  }
  return { error: null, preview: buildPreview(prep.facts, d, basis) };
}

/**
 * Saves the confirmation in ONE database call (hr_confirm_leave_balances): fresh access and evidence checks, locks, idempotency and the audit row all happen there,
 * so a failure leaves nothing partial. The idempotency key belongs to one form instance; the same key sent twice returns the same result. A stale evidence token is
 * refused with the database's own message and the form offers a safe reload. Success is only reported when the database returned a result.
 */
export async function confirmLeaveBalances(input: z.input<typeof confirmSchema>): Promise<ConfirmOutcome> {
  const parsed = confirmSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", stale: false, result: null };
  const d = parsed.data;
  if (!d.annual && !d.recovery) return { error: "Enter the remaining Annual days, the remaining Recovery days, or both. A blank field is left unconfirmed.", stale: false, result: null };
  const prep = await prepare(d.employeeId, d.confirmedThrough);
  if ("error" in prep) return { error: prep.error, stale: false, result: null };

  const problem = dateProblem(prep.facts, d.confirmedThrough, !!d.annual, !!d.recovery, d.annual?.mode ?? null);
  if (problem) return { error: problem, stale: false, result: null };
  if (d.recovery) {
    const rp = recoveryProblem(d.recovery, prep.facts);
    if (rp) return { error: rp, stale: false, result: null };
  }

  let pAnnual: Record<string, unknown> | null = null;
  let annualP = null;
  if (d.annual) {
    const b = await annualBasis(prep, d.annual.mode, d.confirmedThrough);
    if ("error" in b) return { error: b.error, stale: false, result: null };
    const basis = b.basis;
    if (!basis.ok && d.annual.mode === "fresh_start") return { error: `A fresh start needs the entitlement due on the joining date, which could not be worked out: ${basis.reason}`, stale: false, result: null };
    annualP = annualPreview(prep.facts, d.annual, basis.ok ? { ok: true, entitlementCovered: basis.entitlementCovered, grantDue: basis.grantDue } : basis);
    pAnnual = basis.ok
      ? { figure: d.annual.figure, mode: d.annual.mode, entitlement_covered: basis.entitlementCovered, grant_due: basis.grantDue, basis: basis.basis, basis_missing_reason: null }
      : { figure: d.annual.figure, mode: d.annual.mode, entitlement_covered: null, grant_due: 0, basis: null, basis_missing_reason: basis.reason };
  }
  const recoveryP = d.recovery ? recoveryPreview(prep.facts, { figure: d.recovery.figure, breakdown: d.recovery.breakdown as BreakdownRow[], acknowledgeUnclassified: d.recovery.acknowledgeUnclassified }) : null;
  const pRecovery = d.recovery
    ? {
        figure: d.recovery.figure,
        breakdown: d.recovery.acknowledgeUnclassified ? [] : d.recovery.breakdown.map((r) => ({ days: r.days, earned_date: r.earned_date || null, expiry_date: r.expiry_date || null, note: r.note || null })),
        acknowledge_unclassified: d.recovery.acknowledgeUnclassified,
      }
    : null;

  const why = reasonNeeded(prep.facts, annualP, recoveryP);
  if (why.required && !d.reason) return { error: `A reason is required. ${why.why ?? ""}`.trim(), stale: false, result: null };

  const { data, error } = await prep.rpc.rpc("hr_confirm_leave_balances", {
    p_employee_id: d.employeeId,
    p_confirmed_through: d.confirmedThrough,
    p_annual: pAnnual,
    p_recovery: pRecovery,
    p_reason: d.reason ?? null,
    p_evidence_token: d.evidenceToken,
    p_idempotency_key: d.idempotencyKey,
  });
  if (error || !data || typeof data !== "object") {
    const m = mapConfirmError(error);
    return { error: m.message, stale: m.stale, result: null };
  }
  REVALIDATE(d.employeeId);
  return { error: null, stale: false, result: data as ConfirmResult };
}

/**
 * Classifies the REMAINING units of an unclassified Recovery credit once (hr_classify_recovery_credit): rows of days with an earned or documented expiry date that
 * add up to the credit's remaining days exactly. The balance is never duplicated; the database links the result to the credit and refuses a second classification.
 */
export async function classifyRecoveryCredit(input: z.input<typeof classifySchema>): Promise<ClassifyOutcome> {
  const parsed = classifySchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", stale: false, result: null };
  const d = parsed.data;
  const prep = await prepare(d.employeeId, null);
  if ("error" in prep) return { error: prep.error, stale: false, result: null };
  const credit = prep.facts.recovery.credits.find((c) => c.id === d.creditId);
  if (!credit || !credit.unclassified) return { error: "That credit is not waiting for classification. Reload and check.", stale: false, result: null };
  const bp = breakdownProblem(d.breakdown as BreakdownRow[], credit.remaining, prep.facts.employee.local_today);
  if (bp) return { error: bp, stale: false, result: null };
  const { data, error } = await prep.rpc.rpc("hr_classify_recovery_credit", {
    p_employee_id: d.employeeId,
    p_credit_id: d.creditId,
    p_breakdown: d.breakdown.map((r) => ({ days: r.days, earned_date: r.earned_date || null, expiry_date: r.expiry_date || null, note: r.note || null })),
    p_reason: d.reason,
    p_evidence_token: d.evidenceToken,
    p_idempotency_key: d.idempotencyKey,
  });
  if (error || !data || typeof data !== "object") {
    const m = mapConfirmError(error, "Could not classify these days. Nothing was changed that you can rely on; reload and check before trying again.");
    return { error: m.message, stale: m.stale, result: null };
  }
  REVALIDATE(d.employeeId);
  return { error: null, stale: false, result: data as Record<string, unknown> };
}
