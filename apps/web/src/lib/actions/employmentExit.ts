"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { resolveCountryTimeZone } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { blockSignIn } from "@/lib/auth/sign-in-block";
import { createClient } from "@/lib/supabase/server";
import { isRealCalendarDate } from "@/lib/calendar-date";
import { exitActionError, formatInZone, longDate, parseCorrectionImpact, parseExitImpact, wallTimeToInstant, type CorrectionImpact, type ExitImpact } from "@/lib/hr/exit";
import type { ActionState } from "./companies";
import { applyPolandTerminationLeaveTrueUp } from "./polandTermination";

/**
 * Ending employment, correcting a recorded last day and rehire (HR Batch 1, row 93). Every action here only relays to one database function of migration 20270126000500, which is
 * the real boundary: it checks the caller (an active HR Admin of the employee's company, never the employee themselves; an independent reviewer for a correction), decides what is due
 * from the employee's own country calendar, and is safe to repeat. Nothing here decides a date, a permission or an amount. The words of a refusal are the database's own sentences.
 */
export interface ExitActionState extends ActionState {
  /** What was done, in one sentence; null or absent when nothing was saved. */
  saved?: string | null;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;
type ProcessResult = { status?: string; replayed?: boolean; effect_applied?: boolean; access?: string | null; access_already_removed?: boolean; exit?: { access_user_id?: string | null; last_day?: string; access_cutoff_at?: string; time_zone?: string; access_blocker?: string | null } };

const reason = z.string().trim().min(1, "Give a reason.").max(500, "Keep the reason under 500 characters.");
const uuid = z.string().uuid();
const date = z.string().refine(isRealCalendarDate, "Enter a real calendar date.");

async function signedIn(): Promise<{ supabase: Supabase } | { error: string }> {
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  return { supabase: await createClient() };
}

type EmployeeRead = { ok: true; employee: { id: string; country_code: string; hire_date: string; termination_date: string | null; employment_status: string } } | { ok: false; error: string };

async function readEmployee(supabase: Supabase, employeeId: string): Promise<EmployeeRead> {
  const { data, error } = await supabase.from("employees").select("id, country_code, hire_date, termination_date, employment_status").eq("id", employeeId).maybeSingle();
  if (error) return { ok: false, error: "Couldn’t read this employee’s record. Nothing was saved. Try again." };
  if (!data) return { ok: false, error: "You cannot see this employee record." };
  return { ok: true, employee: data };
}

/**
 * After the database applied something: block the deactivated account from signing in again, and for a Poland employee whose employment has just ended run the existing Annual Leave
 * true-up (unchanged, lib/actions/polandTermination.ts). Neither can undo what was saved; a problem is returned as a warning for HR.
 */
async function afterProcessing(supabase: Supabase, employeeId: string, res: ProcessResult): Promise<string | null> {
  const warnings: string[] = [];
  if (res.access === "deactivated" && res.exit?.access_user_id) {
    if (!(await blockSignIn(res.exit.access_user_id))) warnings.push("The account is now inactive, but the sign-in block could not be placed. Ask a System Administrator to deactivate the account in People & Access.");
  }
  if (res.access === "blocked") warnings.push(`Access could not be removed: ${res.exit?.access_blocker ?? "the account cannot be deactivated yet"}. A System Administrator must resolve this; it stays listed under Alerts until then.`);
  if (res.effect_applied) {
    const emp = await readEmployee(supabase, employeeId);
    if (emp.ok && emp.employee.country_code === "PL" && emp.employee.termination_date) {
      const w = await applyPolandTerminationLeaveTrueUp(supabase, employeeId, emp.employee.hire_date, emp.employee.termination_date);
      if (w) warnings.push(w);
    }
  }
  return warnings.length > 0 ? warnings.join(" ") : null;
}

/** READ-ONLY: what ending employment on that last day would touch. Shown before HR confirms. */
export async function previewExit(employeeId: string, lastDay: string | null): Promise<{ impact: ExitImpact | null; error: string | null }> {
  const ctx = await signedIn();
  if ("error" in ctx) return { impact: null, error: ctx.error };
  if (!uuid.safeParse(employeeId).success || (lastDay !== null && !isRealCalendarDate(lastDay))) return { impact: null, error: "Enter the last day as a real calendar date." };
  const { data, error } = await ctx.supabase.rpc("hr_exit_impact", { p_employee_id: employeeId, p_last_day: lastDay });
  if (error) return { impact: null, error: exitActionError(error, "Couldn’t load the impact of ending employment. Nothing was saved. Try again.") };
  const impact = parseExitImpact(data);
  return impact ? { impact, error: null } : { impact: null, error: "Couldn’t load the impact of ending employment. Nothing was saved. Try again." };
}

const scheduleSchema = z.object({
  employeeId: uuid,
  lastDay: date,
  cutoffMode: z.enum(["end_of_last_day", "custom"]),
  cutoffDate: z.string().optional(),
  cutoffTime: z.string().optional(),
  reason,
  confirmed: z.literal("1", { message: "Review the impact and tick the confirmation first." }),
});

/** HR records the end of employment: last day, access cutoff (in the company's time zone) and reason. A last day already past takes effect at once; a later one waits for its date. */
export async function scheduleExit(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = scheduleSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const emp = await readEmployee(ctx.supabase, d.employeeId);
  if (!emp.ok) return { error: emp.error };

  // A typed cutoff is a clock time in the company's own time zone; "end of the last day" is left to the database (local midnight).
  let cutoff: string | null = null;
  if (d.cutoffMode === "custom") {
    cutoff = wallTimeToInstant(d.cutoffDate ?? "", d.cutoffTime ?? "", resolveCountryTimeZone(emp.employee.country_code));
    if (!cutoff) return { error: "Enter the date and time access ends, or choose the end of the last day." };
  }

  const { data, error } = await ctx.supabase.rpc("hr_schedule_exit", { p_employee_id: d.employeeId, p_last_day: d.lastDay, p_access_cutoff_at: cutoff, p_reason: d.reason });
  if (error) return { error: exitActionError(error, "Couldn’t record the end of employment. Nothing was saved. Try again.") };
  const res = (data ?? {}) as ProcessResult;
  const warning = await afterProcessing(ctx.supabase, d.employeeId, res);
  revalidatePath(`/employees/${d.employeeId}`);
  const tz = res.exit?.time_zone ?? resolveCountryTimeZone(emp.employee.country_code);
  const accessText = res.exit?.access_cutoff_at ? ` Access ends on ${formatInZone(res.exit.access_cutoff_at, tz)}.` : "";
  const saved = res.status === "effective"
    ? `Employment ended. The last day is ${longDate(d.lastDay)}.${res.access === "deactivated" ? " The account has been deactivated." : res.access === "no_account" ? " No account was linked." : res.access === "already_inactive" ? " The account was already inactive." : accessText}`
    : `Scheduled. Employment continues until the end of ${longDate(d.lastDay)}; nothing changes before then.${res.access === "deactivated" ? " Access has already ended because the cutoff you set has passed." : accessText}`;
  return { error: null, saved, warning };
}

const cancelSchema = z.object({ employeeId: uuid, exitId: uuid, reason });

/** HR cancels a scheduled exit before it takes effect. The record stays in the history as cancelled; nothing else was changed, so nothing is left behind. */
export async function cancelExit(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = cancelSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("hr_cancel_exit", { p_exit_id: parsed.data.exitId, p_reason: parsed.data.reason });
  if (error) return { error: exitActionError(error, "Couldn’t cancel the scheduled exit. Nothing was changed. Try again.") };
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  const res = (data ?? {}) as ProcessResult;
  return {
    error: null,
    saved: "The scheduled exit was cancelled. Employment continues as before.",
    warning: res.access_already_removed ? "Access had already ended at the cutoff. It is not restored automatically: a System Administrator reactivates the account in People & Access." : null,
  };
}

const applySchema = z.object({ employeeId: uuid, exitId: uuid });

/** HR's "apply now": applies whatever is already due on this exit (for a scheduled run that was missed). It never applies anything early, and pressing twice changes nothing more. */
export async function applyExitNow(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = applySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Check the form and try again." };
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("hr_apply_exit_now", { p_exit_id: parsed.data.exitId });
  if (error) return { error: exitActionError(error, "Couldn’t apply the exit. Nothing was changed. Try again.") };
  const res = (data ?? {}) as ProcessResult;
  const warning = await afterProcessing(ctx.supabase, parsed.data.employeeId, res);
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  const done = [res.effect_applied ? "employment ended" : null, res.access === "deactivated" ? "the account was deactivated" : null].filter(Boolean);
  return { error: null, saved: done.length > 0 ? `Applied: ${done.join(" and ")}.` : "Nothing was due yet, so nothing was changed.", warning };
}

/** READ-ONLY: what correcting the recorded last day would touch. */
export async function previewExitCorrection(employeeId: string, newLastDay: string): Promise<{ impact: CorrectionImpact | null; error: string | null }> {
  const ctx = await signedIn();
  if ("error" in ctx) return { impact: null, error: ctx.error };
  if (!uuid.safeParse(employeeId).success || !isRealCalendarDate(newLastDay)) return { impact: null, error: "Enter the corrected last day as a real calendar date." };
  const { data, error } = await ctx.supabase.rpc("hr_exit_correction_impact", { p_employee_id: employeeId, p_new_last_day: newLastDay });
  if (error) return { impact: null, error: exitActionError(error, "Couldn’t load the impact of this correction. Nothing was saved. Try again.") };
  const impact = parseCorrectionImpact(data);
  return impact ? { impact, error: null } : { impact: null, error: "Couldn’t load the impact of this correction. Nothing was saved. Try again." };
}

const correctionSchema = z.object({ employeeId: uuid, newLastDay: date, reason, confirmed: z.literal("1", { message: "Review the impact and tick the confirmation first." }) });

/** HR prepares a correction of a recorded last day. Nothing changes until a different authorised person approves it. */
export async function requestExitCorrection(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = correctionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("hr_request_exit_correction", { p_employee_id: parsed.data.employeeId, p_new_last_day: parsed.data.newLastDay, p_reason: parsed.data.reason });
  if (error) return { error: exitActionError(error, "Couldn’t save the correction. Nothing was saved. Try again.") };
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  const res = (data ?? {}) as { eligible_reviewers?: number };
  return {
    error: null,
    saved: `Sent for review. The recorded last day stays as it is until another HR Admin, the CEO or the CTO approves ${longDate(parsed.data.newLastDay)}.`,
    warning: res.eligible_reviewers === 0 ? "Nobody else can review this at the moment. Ask a System Administrator to give another person the HR Admin, CEO or CTO role for this company." : null,
  };
}

const decideSchema = z.object({ employeeId: uuid, correctionId: uuid, decision: z.enum(["approve", "reject"]), note: z.string().trim().max(500, "Keep the note under 500 characters.").optional() });

/** The independent decision on a correction (another HR Admin, the CEO or the CTO of the company; never the preparer or the employee concerned: the database refuses both). */
export async function decideExitCorrection(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = decideSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  if (d.decision === "reject" && !d.note) return { error: "Say why the correction is rejected." };
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("hr_decide_exit_correction", { p_correction_id: d.correctionId, p_approve: d.decision === "approve", p_note: d.note || null });
  if (error) return { error: exitActionError(error, "Couldn’t save the decision. Nothing was changed. Try again.") };
  revalidatePath(`/employees/${d.employeeId}`);
  const res = (data ?? {}) as { status?: string; last_day?: string };
  if (res.status === "approved") return { error: null, saved: `Approved. The recorded last day is now ${res.last_day ? longDate(res.last_day) : "the corrected date"}. The earlier date stays in the history.` };
  return { error: null, saved: "Rejected. The recorded last day was not changed." };
}

const withdrawSchema = z.object({ employeeId: uuid, correctionId: uuid });

export async function withdrawExitCorrection(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = withdrawSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Check the form and try again." };
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.rpc("hr_withdraw_exit_correction", { p_correction_id: parsed.data.correctionId });
  if (error) return { error: exitActionError(error, "Couldn’t withdraw the correction. Nothing was changed. Try again.") };
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  return { error: null, saved: "The correction was withdrawn. The recorded last day was not changed." };
}

const rehireSchema = z.object({ employeeId: uuid, startDate: date, reason, confirmed: z.literal("1", { message: "Read what a rehire does and tick the confirmation first." }) });

/**
 * HR starts a new employment period for a person who has left. The database keeps the earlier period, posts nothing to any leave ledger, restores no forfeited Recovery Leave and
 * leaves the account, roles and module access exactly as they are (the account stays deactivated until a System Administrator records a fresh access review).
 */
export async function rehireEmployee(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = rehireSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("hr_rehire_employee", { p_employee_id: d.employeeId, p_start_date: d.startDate, p_reason: d.reason });
  if (error) return { error: exitActionError(error, "Couldn’t record the rehire. Nothing was saved. Try again.") };
  revalidatePath(`/employees/${d.employeeId}`);
  const res = (data ?? {}) as { annual_balance_status?: string; access_review_required?: boolean; period_id?: string };
  // The function's answer is worked out before the leave-booking hold of 20270126001700 is applied to the new period, so the stored status is read.
  let held = res.annual_balance_status === "payment_not_tracked";
  let separated = false;
  if (res.period_id) {
    // every column: database update 108 adds the separation mark, which the earlier database does not have
    const { data: period, error: periodError } = await ctx.supabase.from("employment_periods").select("*").eq("id", res.period_id).maybeSingle();
    held = held || (!periodError && period?.annual_balance_status === "payment_not_tracked");
    separated = !periodError && !!(period as { balance_separated_at?: string | null } | null)?.balance_separated_at;
  }
  const notes = [
    held ? (separated ? "The Annual Leave balance of the earlier period stays with that period (payment not tracked): HR and Finance to settle it. The new period starts at zero and new leave is not held."
      : "The Annual Leave balance from the earlier period is held back (payment not tracked): HR and Finance reconcile it before any Annual Leave can be booked.") : null,
    res.access_review_required ? "The account was not reactivated and no earlier access was restored: a System Administrator reviews roles and module access in People & Access first." : null,
  ].filter(Boolean);
  return { error: null, saved: `Rehired. The new employment period starts on ${longDate(d.startDate)}; the earlier period is kept in the history.`, warning: notes.length > 0 ? notes.join(" ") : null };
}

const reconcileSchema = z.object({ employeeId: uuid, periodId: uuid, reason });

/** HR records that the earlier period's Annual Leave balance was reconciled with Finance (after confirming the balance for the new period on the Leave tab). Posts nothing itself. */
export async function reconcilePeriodBalance(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = reconcileSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.supabase.rpc("hr_reconcile_period_balance", { p_period_id: parsed.data.periodId, p_note: parsed.data.reason });
  if (error) return { error: exitActionError(error, "Couldn’t record the reconciliation. Nothing was saved. Try again.") };
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  return { error: null, saved: "Recorded." };
}

const trueUpSchema = z.object({ employeeId: uuid });

/**
 * Poland only: runs the existing Annual Leave true-up for a person whose employment ended through the scheduled run (which cannot run it, because the calculation lives in the web
 * layer). The same function, unchanged, that used to run on the profile save; it is safe to repeat (it posts once per employee).
 */
export async function runPolandLeaveTrueUp(_prev: ExitActionState, formData: FormData): Promise<ExitActionState> {
  const parsed = trueUpSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Check the form and try again." };
  const ctx = await signedIn();
  if ("error" in ctx) return { error: ctx.error };
  const emp = await readEmployee(ctx.supabase, parsed.data.employeeId);
  if (!emp.ok) return { error: emp.error };
  if (emp.employee.country_code !== "PL" || emp.employee.employment_status !== "terminated" || !emp.employee.termination_date) return { error: "This step is only for a Poland employee whose employment has ended." };
  const warning = await applyPolandTerminationLeaveTrueUp(ctx.supabase, emp.employee.id, emp.employee.hire_date, emp.employee.termination_date);
  revalidatePath(`/employees/${emp.employee.id}`);
  return warning ? { error: warning } : { error: null, saved: "The Poland Annual Leave true-up was recorded for the last day." };
}
