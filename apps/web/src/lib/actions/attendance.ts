"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { plainMessage } from "@/lib/messages/plain";

/**
 * Deletes/corrects a single day's attendance record — recording it now
 * only happens through the dedicated bulk daily register
 * (bulkRecordAttendance below); the per-employee single-day input form
 * this used to pair with was removed as a duplicate entry point.
 *
 * Goes through delete_attendance_record() rather than a bare table delete:
 * a plain delete would leave any active comp_day_ledger 'earned' credit for
 * this record orphaned (referencing a row that no longer exists) instead of
 * reversing it atomically first. It also now REFUSES to delete a record
 * that has a recovery credit request on file at all (Phase 2b correction
 * round — that history is never destroyed), so the RPC's own message is
 * surfaced verbatim rather than a generic failure string: it tells the
 * caller exactly why, and that correcting the day's status instead is the
 * right next step.
 */
export async function deleteAttendanceRecord(recordId: string, employeeId: string, reason: string): Promise<{ error: string | null; held?: boolean }> {
  const supabase = await createClient();
  // Database update 114: removing an entry that could cost pay or days is proposed to the employee instead of done at once.
  const { data, error } = await supabase.rpc("hr_remove_attendance_reviewed", { p_record_id: recordId, p_reason: reason });
  revalidatePath(`/employees/${employeeId}`);
  revalidatePath("/attendance");
  return { error: error ? plainMessage(error.message) : null, held: data === "held" };
}

const bulkRowSchema = z.object({
  employeeId: z.string().uuid(),
  status: z.enum(["not_recorded", "present", "absent", "leave", "partial_day"]),
  workMode: z.enum(["office", "client_site", "work_from_home", "field_work", "business_travel"]).optional(),
  hoursWorked: z.number().min(0).max(24).optional(),
  reason: z.string().trim().max(500, "Keep the reason under 500 characters.").optional(),
});

const bulkAttendanceSchema = z.object({
  workDate: z.string().min(1),
  rows: z.array(bulkRowSchema).min(1),
});

export interface BulkAttendanceResult {
  error: string | null;
  creditedCount: number;
  needsPolicyReviewCount: number;
  /** Rows that could cost pay or days: proposed to the employee, not applied (database update 114). */
  heldCount?: number;
}

/**
 * The daily HR register: fills in *only the rows the admin actually
 * touched* for one date in a single call — an untouched "Not recorded"
 * default is never written, so opening a day and clicking Save without
 * changing anything creates zero rows instead of one per employee. All of
 * what IS sent — the attendance upsert, re-deriving whether today is a
 * recovery day (weekend/public holiday), and any resulting comp-day credit
 * or reversal — happens inside record_attendance_and_recovery(), one
 * atomic transaction per call. Nothing here tells the database whether a
 * day is a recovery day; that's re-derived server-side from
 * countries.week_start_day and public_holidays every time, never trusted
 * from the browser.
 */
export async function bulkRecordAttendance(input: {
  workDate: string;
  rows: { employeeId: string; status: string; workMode?: string; hoursWorked?: number; reason?: string }[];
}): Promise<BulkAttendanceResult> {
  const parsed = bulkAttendanceSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input.", creditedCount: 0, needsPolicyReviewCount: 0 };
  const { workDate, rows } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in.", creditedCount: 0, needsPolicyReviewCount: 0 };

  // record_attendance_register (20270126001800) skips unchanged rows, keeps the old and new values with the reason, and then runs
  // record_attendance_and_recovery() for each changed row, all in one transaction.
  const { data, error } = await supabase.rpc("hr_record_attendance_register_reviewed", {
    p_work_date: workDate,
    p_rows: rows.map((r) => ({
      employee_id: r.employeeId,
      status: r.status,
      work_mode: r.workMode ?? null,
      hours_worked: r.hoursWorked ?? null,
      ...(r.reason ? { reason: r.reason } : {}),
    })),
  });
  // 23514 is this function's own sentence about the missing or over-long reason; anything else gets the plain line.
  if (error) return { error: error.code === "23514" && /reason/i.test(error.message) ? plainMessage(error.message) : "Could not save attendance. Nothing was changed. Please try again.", creditedCount: 0, needsPolicyReviewCount: 0 };

  revalidatePath("/attendance");
  // 'credited' now means "a recovery credit request was submitted for
  // Line-Manager-then-HR-Admin approval" — record_attendance_and_recovery()
  // no longer posts an immediate comp_day_ledger row itself (see the
  // Phase 2b correction round); bulk-attendance-form.tsx's copy reflects
  // this, not "comp day(s) credited".
  const creditedCount = (data ?? []).filter((r) => r.credited).length;
  const needsPolicyReviewCount = (data ?? []).filter((r) => r.needs_policy_review).length;
  return { error: null, creditedCount, needsPolicyReviewCount, heldCount: (data ?? []).filter((r) => r.held).length };
}

const recordOvernightRecoveryCreditSchema = z.object({
  employeeId: z.string().uuid(),
  workDate: z.string().min(1),
  completedNormalScheduledDay: z.coerce.boolean().optional(),
  activeHoursAfterMidnight: z.coerce.number().min(0),
});

export interface RecoveryCreditActionState extends ActionState {
  submitted?: boolean;
}

/**
 * HR Admin/manager attestation for Recovery Leave's exceptional overnight
 * extension — see record_overnight_recovery_credit() (SECURITY DEFINER;
 * RLS-equivalent authorization enforced there, not here). Only ever creates
 * a recovery_credit_requests row pending approval; never posts a ledger
 * credit directly.
 */
export async function recordOvernightRecoveryCredit(
  _prevState: RecoveryCreditActionState,
  formData: FormData,
): Promise<RecoveryCreditActionState> {
  const parsed = recordOvernightRecoveryCreditSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const d = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_overnight_recovery_credit", {
    p_employee_id: d.employeeId,
    p_work_date: d.workDate,
    p_completed_normal_scheduled_day: d.completedNormalScheduledDay ?? false,
    p_active_hours_after_midnight: d.activeHoursAfterMidnight,
  });
  if (error) return { error: plainMessage(error.message) };

  revalidatePath(`/employees/${d.employeeId}`);
  const credited = data?.[0]?.credited ?? false;
  return {
    error: null,
    submitted: credited,
  };
}
