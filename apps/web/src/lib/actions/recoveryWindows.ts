"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canManageAttendance, canSeedPolicyDrafts, getBusinessDateString, isWeekend, localDateTimeToUtcIso, resolveCountryTimeZone, SEED_POLICY_DRAFTS_BLOCKED_REASON } from "@enginious-hr/domain";
import { addDaysToDate, segmentLocalDates, uncoveredDates } from "@/lib/attendance/open-session";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { effectiveEnd, leaveCovers } from "@/lib/leave/effective";
import { plainMessage } from "@/lib/messages/plain";

export interface RecoveryActionResult {
  error: string | null;
  /** True when the change was proposed to the employee instead of applied (database update 114). */
  held?: boolean;
}

const WORK_MODES = ["office", "wfh", "site_work", "client_meeting", "business_travel"] as const;

function revalidateRecoveryPages() {
  revalidatePath("/attendance");
  revalidatePath("/attendance-clock");
  revalidatePath("/approvals");
  revalidatePath("/alerts");
  revalidatePath("/");
}

/**
 * Wall-clock times HR types are ALWAYS interpreted in the EMPLOYEE'S own
 * employment-country timezone — never the HR user's browser or device. The
 * timezone is looked up server-side from the employee record, so the browser
 * cannot choose one.
 */
async function employeeTimeZone(employeeId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("employees").select("country_code").eq("id", employeeId).maybeSingle();
  if (!data) return null;
  return resolveCountryTimeZone(data.country_code);
}

const correctSchema = z.object({
  sessionId: z.string().uuid(),
  clockInLocal: z.string().min(1, "Enter the corrected clock-in."),
  clockOutLocal: z.string().min(1, "Enter the corrected clock-out."),
  reason: z.string().trim().min(1, "A reason is required."),
});

/** HR corrects the recorded start/end of a CLOSED session (hr_correct_attendance_session). */
export async function correctAttendanceSession(input: z.input<typeof correctSchema>): Promise<RecoveryActionResult> {
  const parsed = correctSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const { data: session } = await supabase.from("attendance_sessions").select("employee_id").eq("id", d.sessionId).maybeSingle();
  if (!session) return { error: "Attendance session not found." };
  const timeZone = await employeeTimeZone(session.employee_id);
  if (!timeZone) return { error: "Employee not found." };

  const clockIn = localDateTimeToUtcIso(timeZone, d.clockInLocal);
  const clockOut = localDateTimeToUtcIso(timeZone, d.clockOutLocal);
  if (!clockIn || !clockOut) return { error: `That time does not exist in ${timeZone} (a daylight-saving gap). Pick another time.` };

  // Database update 114: a change that shortens or moves recorded time is proposed to the employee instead of applied.
  const { data, error } = await supabase.rpc("hr_correct_attendance_reviewed", {
    p_session_id: d.sessionId,
    p_clock_in_at: clockIn,
    p_clock_out_at: clockOut,
    p_reason: d.reason,
  });
  revalidateRecoveryPages();
  return { error: error ? plainMessage(error.message) : null, held: data === "held" };
}

const addMissingSchema = z.object({
  employeeId: z.string().uuid(),
  clockInLocal: z.string().min(1, "Enter the clock-in."),
  clockOutLocal: z.string().min(1, "Enter the clock-out."),
  workMode: z.enum(WORK_MODES),
  projectName: z.string().trim().optional(),
  projectLeadEmployeeId: z.string().uuid().optional().or(z.literal("")),
  reason: z.string().trim().min(1, "A reason is required."),
});

/** "Add missing attendance": a past shift HR records on the employee's behalf, flagged "Recorded by HR". */
export async function addMissingAttendance(input: z.input<typeof addMissingSchema>): Promise<RecoveryActionResult> {
  const parsed = addMissingSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const timeZone = await employeeTimeZone(d.employeeId);
  if (!timeZone) return { error: "Employee not found." };
  const clockIn = localDateTimeToUtcIso(timeZone, d.clockInLocal);
  const clockOut = localDateTimeToUtcIso(timeZone, d.clockOutLocal);
  if (!clockIn || !clockOut) return { error: `That time does not exist in ${timeZone} (a daylight-saving gap). Pick another time.` };

  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_add_missing_attendance", {
    p_employee_id: d.employeeId,
    p_clock_in_at: clockIn,
    p_clock_out_at: clockOut,
    p_work_mode: d.workMode,
    p_project_name: d.projectName || null,
    p_project_lead_employee_id: d.projectLeadEmployeeId || null,
    p_reason: d.reason,
  });
  revalidateRecoveryPages();
  return { error: error ? plainMessage(error.message) : null };
}

const verifySchema = z.object({ windowId: z.string().uuid(), note: z.string().trim().min(1, "Describe what you checked.") });

/** HR verifies a window that carries a review condition (forgotten clock-out, unusual long work, travel, ...). */
export async function verifyRecoveryWindow(input: z.input<typeof verifySchema>): Promise<RecoveryActionResult> {
  const parsed = verifySchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_verify_recovery_window", { p_window_id: parsed.data.windowId, p_note: parsed.data.note });
  revalidateRecoveryPages();
  return { error: error ? plainMessage(error.message) : null };
}

const reductionSchema = z.object({ requestId: z.string().uuid(), note: z.string().trim().min(1, "A note is required.") });

/** HR explicitly acknowledges a reduction that touches credit already used (never a silent negative balance). */
export async function acknowledgeRecoveryReduction(input: z.input<typeof reductionSchema>): Promise<RecoveryActionResult> {
  const parsed = reductionSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_acknowledge_recovery_reduction", { p_request_id: parsed.data.requestId, p_note: parsed.data.note });
  revalidateRecoveryPages();
  return { error: error ? plainMessage(error.message) : null };
}

const alertSchema = z.object({ alertId: z.string().uuid(), note: z.string().trim().optional() });

export async function acknowledgeRecoveryAlert(input: z.input<typeof alertSchema>): Promise<RecoveryActionResult> {
  const parsed = alertSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("acknowledge_recovery_alert", { p_alert_id: parsed.data.alertId, p_note: parsed.data.note || null });
  revalidateRecoveryPages();
  return { error: error ? plainMessage(error.message) : null };
}

export interface RecoveryWindowsDraftResult {
  error: string | null;
  results: { countryCode: string; versionNo: number | null; action: string }[];
}

/** Creates the NEXT Recovery Leave version as a DRAFT for UAE/Saudi Arabia/Poland. Never activates anything. */
export async function createRecoveryWindowsPolicyDrafts(): Promise<RecoveryWindowsDraftResult> {
  // The same test as the Policies page's button and as the database function (it needs the HR Admin role for all of AE, SA and PL, unscoped by company).
  const session = await getCurrentSession();
  if (!session) return { error: "Not signed in.", results: [] };
  if (!canSeedPolicyDrafts(session.grants)) return { error: SEED_POLICY_DRAFTS_BLOCKED_REASON, results: [] };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("seed_recovery_windows_policy_drafts");
  revalidatePath("/policies");
  if (error) return { error: plainMessage(error.message), results: [] };
  return { error: null, results: (data ?? []).map((r) => ({ countryCode: r.country_code, versionNo: r.version_no, action: r.action })) };
}

const activateSchema = z.object({
  policyVersionId: z.string().uuid(),
  /** HR Admin chooses the date. The CEO/CTO omit it: they may only activate on the date HR already set on the draft. */
  effectiveFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the effective date.")
    .nullish(),
});

/**
 * The ONLY activation path for a window-based Recovery Leave policy. Who may use it is the same as for every other policy
 * version (HR Admin, or CEO/CTO activating without changing the draft; never the drafter) — the database enforces that,
 * the controlled effective date, and that the 5-minute processor is verified running.
 */
export async function activateRecoveryWindowsPolicy(input: z.input<typeof activateSchema>): Promise<RecoveryActionResult> {
  const parsed = activateSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("activate_recovery_windows_policy", {
    p_policy_version_id: parsed.data.policyVersionId,
    p_effective_from: parsed.data.effectiveFrom ?? null,
  });
  revalidatePath("/policies");
  revalidatePath(`/policies/${parsed.data.policyVersionId}`);
  revalidatePath("/alerts");
  return { error: error ? plainMessage(error.message) : null };
}

const deactivateSchema = z.object({
  policyVersionId: z.string().uuid(),
  lastEffectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the last day the window rules apply."),
});

/** Stops the window model for NEW working periods from the day after the chosen date. Deletes and rewrites nothing. */
export async function deactivateRecoveryWindowsPolicy(input: z.input<typeof deactivateSchema>): Promise<RecoveryActionResult> {
  const parsed = deactivateSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("deactivate_recovery_windows_policy", {
    p_policy_version_id: parsed.data.policyVersionId,
    p_last_effective_date: parsed.data.lastEffectiveDate,
  });
  revalidatePath("/policies");
  revalidatePath(`/policies/${parsed.data.policyVersionId}`);
  revalidatePath("/alerts");
  return { error: error ? plainMessage(error.message) : null };
}

const plannedDateSchema = z.object({
  policyVersionId: z.string().uuid(),
  plannedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the planned effective date."),
});

/**
 * HR Admin sets the planned effective date ON THE DRAFT (the existing draft-edit path: a plain update that RLS and
 * guard_policy_version_update already restrict to HR Admin). The CEO/CTO then activate on exactly that date — they can
 * never change it.
 */
export async function setRecoveryWindowsDraftDate(input: z.input<typeof plannedDateSchema>): Promise<RecoveryActionResult> {
  const parsed = plannedDateSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const supabase = await createClient();
  const { error } = await supabase
    .from("policy_versions")
    .update({ effective_from: parsed.data.plannedDate })
    .eq("id", parsed.data.policyVersionId)
    .eq("status", "draft");
  revalidatePath(`/policies/${parsed.data.policyVersionId}`);
  return { error: error ? plainMessage(error.message) : null };
}

const closeSchema = z.object({
  sessionId: z.string().uuid(),
  clockOutLocal: z.string().min(1, "Enter the clock-out time."),
  reason: z.string().trim().min(1, "A reason is required."),
});

/**
 * "Close missing clock-out" for a session still open: HR sets the end time (in the
 * EMPLOYEE'S own timezone) with a mandatory reason. Wraps hr_close_attendance_session(),
 * which refuses a future time; the original clock-in is never altered.
 */
export async function closeMissingClockOut(input: z.input<typeof closeSchema>): Promise<RecoveryActionResult> {
  const parsed = closeSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const { data: session } = await supabase.from("attendance_sessions").select("employee_id").eq("id", d.sessionId).maybeSingle();
  if (!session) return { error: "Attendance session not found." };
  const timeZone = await employeeTimeZone(session.employee_id);
  if (!timeZone) return { error: "Employee not found." };
  const clockOut = localDateTimeToUtcIso(timeZone, d.clockOutLocal);
  if (!clockOut) return { error: `That time does not exist in ${timeZone} (a daylight-saving gap). Pick another time.` };

  const { error } = await supabase.rpc("hr_close_attendance_session", {
    p_session_id: d.sessionId,
    p_corrected_clock_out_at: clockOut,
    p_reason: d.reason,
  });
  revalidateRecoveryPages();
  return { error: error ? plainMessage(error.message) : null };
}

const gapSchema = z.object({ employeeId: z.string().uuid(), finishLocalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

export interface UncoveredDatesResult {
  error: string | null;
  dates: string[];
  truncated: boolean;
}

/**
 * After HR closes an old open session: the later dates (up to yesterday, in the employee's own time zone) that carry no recorded work, no attendance record
 * and no approved leave, and were working days. READ ONLY, run once on demand after a save (never per row, never polled), through the signed-in user's own
 * row-level security: someone who cannot see the employee's attendance gets an error, not a list. It records nothing; the dates only become shortcuts to
 * the existing "Add missing attendance" form.
 */
export async function listUncoveredDatesAfterClose(input: z.input<typeof gapSchema>): Promise<UncoveredDatesResult> {
  const fail = (error: string): UncoveredDatesResult => ({ error, dates: [], truncated: false });
  const parsed = gapSchema.safeParse(input);
  if (!parsed.success) return fail("Invalid input.");
  const { employeeId, finishLocalDate } = parsed.data;
  const session = await getCurrentSession();
  if (!session) return fail("Not signed in.");
  const supabase = await createClient();
  const { data: emp, error: empError } = await supabase.from("employees").select("country_code, company_id").eq("id", employeeId).maybeSingle();
  if (empError) return fail("Could not load the employee.");
  if (!emp) return fail("Employee not found.");
  // The same test as the register itself and the database functions: HR Admin of the employee's own company.
  if (!canManageAttendance(session.grants, emp.company_id)) return fail("Only HR Admin of this company may add or correct attendance.");
  const timeZone = resolveCountryTimeZone(emp.country_code);
  const today = getBusinessDateString(timeZone);
  // The finish date itself is offered when the session really ended before its end of day (e.g. closed exactly at 00:00); coverage comes from the real segment overlap below.
  const from = finishLocalDate;
  const to = addDaysToDate(today, -1);
  if (from > to) return { error: null, dates: [], truncated: false };

  const windowStart = new Date(`${from}T00:00:00Z`).getTime() - 26 * 3600_000;
  const windowEnd = new Date(`${today}T00:00:00Z`).getTime() + 26 * 3600_000;
  const [segs, records, leave, holidays, country] = await Promise.all([
    supabase.from("attendance_segments").select("segment_start, segment_end").eq("employee_id", employeeId).lt("segment_start", new Date(windowEnd).toISOString()).or(`segment_end.is.null,segment_end.gte.${new Date(windowStart).toISOString()}`),
    supabase.from("attendance_records").select("work_date, status, source").eq("employee_id", employeeId).gte("work_date", from).lte("work_date", to),
    supabase.from("leave_requests").select("start_date, end_date, employment_ended_on").eq("employee_id", employeeId).eq("status", "approved").is("deleted_at", null).lte("start_date", to).gte("end_date", from),
    supabase.from("public_holidays").select("holiday_date").eq("country_code", emp.country_code).gte("holiday_date", from).lte("holiday_date", to),
    supabase.from("countries").select("week_start_day, working_weekdays").eq("code", emp.country_code).single(),
  ]);
  if (segs.error || records.error || leave.error || holidays.error || country.error) return fail("Could not load the later dates. Nothing was changed; try again.");

  const workDates = new Set<string>();
  for (const s of segs.data ?? []) {
    for (const d of segmentLocalDates(s.segment_start, s.segment_end, timeZone, today)) workDates.add(d);
  }
  const holidaySet = new Set((holidays.data ?? []).map((h) => h.holiday_date));
  const { dates, truncated } = uncoveredDates({
    from,
    to,
    workDates,
    // A stale self-clock row reset to not_recorded (migration 20270123000200) is not a record: it must not hide a genuine gap. Manual records of any status count.
    recordDates: new Set((records.data ?? []).filter((r) => !(r.status === "not_recorded" && r.source === "self_clock")).map((r) => r.work_date)),
    leave: (leave.data ?? []).filter((l) => leaveCovers(l, from, to)).map((l) => ({ start: l.start_date, end: effectiveEnd(l) })),
    isRestDay: (d) => holidaySet.has(d) || isWeekend(d, country.data?.week_start_day ?? 1, country.data?.working_weekdays),
  });
  return { error: null, dates, truncated };
}
