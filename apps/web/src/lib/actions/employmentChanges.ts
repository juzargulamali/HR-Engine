"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditCompensation, canRecordCareerEvent } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { planChange } from "@/lib/hr/changes";
import { awaitingApprovalMessage, readApproverNames } from "@/lib/hr/pay-change-approvals";
import type { ActionState } from "./companies";
import { plainMessage } from "@/lib/messages/plain";

const schema = z.object({
  employeeId: z.string().uuid(),
  effectiveDate: z.string().min(1, "Enter the date the change takes effect."),
  newJobTitle: z.string().trim().max(120, "Keep the job title under 120 characters.").optional(),
  newBasicSalary: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().positive("Basic salary must be more than zero.").optional()),
  newOtherAllowance: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().min(0, "Others cannot be negative.").optional()),
  note: z.string().trim().max(500, "Keep the reason under 500 characters.").optional(),
});

export interface EmploymentChangeState extends ActionState {
  /** What was saved: in force now, scheduled for its date, or (a pay change) saved and waiting for a second authorised person. Null when nothing was saved. */
  saved?: { status: "applied" | "scheduled" | "awaiting_approval"; message: string } | null;
}

const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * The ONE place a job title and/or pay change is recorded (the Employment tab's "Change job or pay", and the Compensation tab's "Change salary" shortcut, which opens the same form).
 * The database function record_employment_change does the writing in a single transaction: a job-title-only change dated today or earlier is applied at once; a later date is saved as a
 * SCHEDULED change that the daily job applies on its date. A change that moves PAY (HR Batch 1 round 2) is saved and waits: a second authorised person (another HR Admin or Finance holder of
 * the company, never the person who prepared it or the employee) approves it before anything changes, title and pay together or not at all. The first salary of someone with none is set-up
 * and is in force at once. Its own checks are the real boundary (HR Admin of the company; Finance for pay only, in force now); the
 * pre-checks below only give the same answer in words before a round trip. "Today" is the employee's own country's calendar day and is decided BY THE DATABASE (hr_business_today, from
 * the employee's country): this action sends no date of its own as the cutoff, and it words its answer from what the database says it did (applied or scheduled), never from its own guess.
 */
export async function recordEmploymentChange(_prev: EmploymentChangeState, formData: FormData): Promise<EmploymentChangeState> {
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;

  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();

  const { data: employee, error: employeeError } = await supabase
    .from("employees")
    .select("id, company_id, country_code, job_title, deleted_at")
    .eq("id", d.employeeId)
    .maybeSingle();
  if (employeeError) return { error: "Couldn’t read this employee’s record. Nothing was saved. Try again." };
  if (!employee) return { error: "You cannot see this employee record." };

  // Your own record (HR Batch 1): nobody records, schedules or cancels a job or pay change on it, whatever roles they hold. The database
  // refuses it on every path (the function, a direct write, the daily job); this says so before a round trip.
  if (session.employeeId === employee.id) {
    return { error: "You cannot change your own job or pay. Another authorised person must make the change. You can ask for a correction from your own record." };
  }

  const isHr = canRecordCareerEvent(session.grants, employee.company_id);
  const canPay = canEditCompensation(session.grants, employee.company_id);
  if (!isHr && !canPay) return { error: "You are not allowed to change this employee’s job or pay." };

  const { data: current, error: compError } = await supabase
    .from("compensation_details")
    .select("base_salary, allowances")
    .eq("employee_id", employee.id)
    .eq("is_current", true)
    .maybeSingle();
  if (compError) return { error: "Couldn’t read the current pay. Nothing was saved. Try again." };
  const currentOther = typeof current?.allowances?.other === "number" ? current.allowances.other : 0;

  const { data: todayData, error: todayError } = await supabase.rpc("hr_business_today", { p_country_code: employee.country_code });
  if (todayError || typeof todayData !== "string") return { error: "Couldn’t read today’s date for this employee. Nothing was saved. Try again." };
  const today = todayData;
  const title = d.newJobTitle || null;
  const plan = planChange({
    effectiveDate: d.effectiveDate, today,
    newJobTitle: title, currentJobTitle: employee.job_title,
    newBasic: d.newBasicSalary ?? null, newOther: d.newOtherAllowance ?? null,
    currentBasic: current ? Number(current.base_salary) : null, currentOther,
  });
  if (!plan.ok) return { error: plan.error };
  if (plan.titleChanged && !isHr) return { error: "Only an HR Admin can change the job title." };
  if (plan.when === "scheduled" && !isHr) return { error: "Only an HR Admin can schedule a pay change for a later date." };
  if (plan.payChanged && !canPay) return { error: "You are not allowed to change this employee’s pay." };
  // A pay change is read by the second person who approves it, so it carries its reason. (The first salary of someone with none is set-up, not a change.)
  if (plan.payChanged && current && (d.note ?? "").length < 5) return { error: "Enter the reason for the pay change (at least 5 characters). The person who approves it reads it." };

  const { data: result, error } = await supabase.rpc("record_employment_change", {
    p_employee_id: employee.id,
    p_effective_date: d.effectiveDate,
    p_job_title: title,
    p_basic: d.newBasicSalary ?? null,
    p_other: d.newOtherAllowance ?? null,
    p_note: isHr || plan.payChanged ? d.note || null : null,
  });
  if (error) {
    // The database's own sentences for a refused or invalid change are written for people; anything else is not shown raw.
    if (error.code === "42501" || error.code === "22023") return { error: plainMessage(error.message) };
    if (error.code === "42883" || error.code === "PGRST202") return { error: "Job and pay changes are not installed in this environment yet. Nothing was saved." };
    return { error: "Couldn’t save the change. Nothing was saved: the job title and pay are saved together or not at all. Try again." };
  }

  revalidatePath(`/employees/${employee.id}`);
  const what = plan.kind === "both" ? "job title and pay" : plan.kind === "job" ? "job title" : "pay";
  // What the database actually did decides the words: the date it used as "today" is the employee's own calendar day, read there.
  const done = (result ?? {}) as { status?: string; business_date?: string };
  const businessToday = typeof done.business_date === "string" ? done.business_date : today;
  if (done.status === "awaiting_approval") {
    const { approvers, resolvers } = readApproverNames(result);
    return { error: null, saved: { status: "awaiting_approval", message: awaitingApprovalMessage(`new ${what} (from ${longDate(d.effectiveDate)})`, approvers, resolvers) } };
  }
  if (done.status === "scheduled" || (done.status !== "applied" && plan.when === "scheduled")) {
    return { error: null, saved: { status: "scheduled", message: `Scheduled. The new ${what} takes effect on ${longDate(d.effectiveDate)}; nothing changes until then, and it is applied automatically that day.` } };
  }
  return { error: null, saved: { status: "applied", message: `Saved. The new ${what} ${plan.kind === "both" ? "are" : "is"} in force${d.effectiveDate === businessToday ? " from today" : ` from ${longDate(d.effectiveDate)}`}.` } };
}

/**
 * HR cancels a scheduled change (including one the daily job held back because pay moved on). The database function is the boundary (HR Admin of the employee's company); the row stays in the
 * history marked cancelled and is never applied. Pressing twice is harmless.
 */
export async function cancelScheduledChange(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const eventId = z.string().uuid().safeParse(formData.get("eventId"));
  const employeeId = z.string().uuid().safeParse(formData.get("employeeId"));
  if (!eventId.success || !employeeId.success) return { error: "Couldn’t tell which change to cancel. Reload the page and try again." };
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("dismiss_employment_change", { p_event_id: eventId.data });
  if (error) {
    if (error.code === "42501" || error.code === "22023") return { error: plainMessage(error.message) };
    if (error.code === "42883" || error.code === "PGRST202") return { error: "Cancelling a scheduled change is not installed in this environment yet. Nothing was changed." };
    return { error: "Couldn’t cancel the change. Nothing was changed. Try again." };
  }
  revalidatePath(`/employees/${employeeId.data}`);
  return { error: null };
}

const decideSchema = z.object({
  approvalId: z.string().uuid(),
  employeeId: z.string().uuid(),
  decision: z.enum(["approved", "declined"]),
  note: z.string().trim().max(500, "Keep the note under 500 characters.").optional(),
});

export interface PayChangeDecisionState extends ActionState {
  saved?: string | null;
}

const payChangeRefusal = (error: { code?: string; message: string }, fallback: string) => {
  // The database's own sentences for a refused or invalid decision are written for people; anything else is not shown raw.
  if (error.code === "42501" || error.code === "22023" || error.code === "40001") return plainMessage(error.message);
  if (error.code === "42883" || error.code === "PGRST202") return "Approving pay changes is not installed in this environment yet. Nothing was changed.";
  return fallback;
};

/**
 * The SECOND person approves or declines a pay change or pay correction someone else prepared. decide_pay_change is the boundary: it reads who may decide at this moment (an HR Admin or
 * Finance holder of the company, never the preparer or the employee concerned; an HR Admin when the job title also moves), re-reads the pay the change was prepared from, and puts an
 * approved change in force in the same transaction (or leaves it scheduled for its date). A second press changes nothing.
 */
export async function decidePayChange(_prev: PayChangeDecisionState, formData: FormData): Promise<PayChangeDecisionState> {
  const parsed = decideSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const d = parsed.data;
  if (d.decision === "declined" && (d.note ?? "").length < 5) return { error: "Enter a short reason for declining (at least 5 characters)." };
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("decide_pay_change", { p_approval_id: d.approvalId, p_decision: d.decision, p_note: d.note || null });
  if (error) return { error: payChangeRefusal(error, "Couldn’t save the decision. Nothing was changed. Try again.") };
  revalidatePath(`/employees/${d.employeeId}`);
  revalidatePath("/approvals");
  const result = (data as { result?: string } | null)?.result;
  if (result === "already_decided") return { error: null, saved: "You had already decided this. Nothing was changed a second time." };
  if (d.decision === "declined") return { error: null, saved: "Declined. Nothing was changed, and the person who prepared it can see your reason." };
  return { error: null, saved: result === "approved_scheduled" ? "Approved. It stays scheduled and is applied automatically on its date." : "Approved. The change is now in force." };
}

/** The person who prepared a pay change takes it back before anyone decided it. Nothing was in force, so nothing moves. */
export async function withdrawPayChange(_prev: PayChangeDecisionState, formData: FormData): Promise<PayChangeDecisionState> {
  const approvalId = z.string().uuid().safeParse(formData.get("approvalId"));
  const employeeId = z.string().uuid().safeParse(formData.get("employeeId"));
  if (!approvalId.success || !employeeId.success) return { error: "Couldn’t tell which pay change to withdraw. Reload the page and try again." };
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("withdraw_pay_change", { p_approval_id: approvalId.data });
  if (error) return { error: payChangeRefusal(error, "Couldn’t withdraw the pay change. Nothing was changed. Try again.") };
  revalidatePath(`/employees/${employeeId.data}`);
  revalidatePath("/approvals");
  return { error: null, saved: "Withdrawn. Nothing was changed." };
}
