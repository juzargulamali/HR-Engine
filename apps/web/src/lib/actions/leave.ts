"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { computeLeaveDays, getBusinessDateString, leaveChargeNeedsHolidayCalendar, leaveChargeRule, resolveCountryTimeZone, resolvePolicyVersionAsOf } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { resolveInitialApprover } from "./approvals";
import { notifyLeaveSubmitted } from "@/lib/email/leave-notifications";
import { mapLeaveChangeError } from "@/lib/leave/change";
import { calendarMissingMessage, mapConfirmAdvanceError, mapSubmitLeaveError, parseLeaveRequestImpact, parseLeaveRequestPreview, PAST_DATE_REASON_MISSING, pastDateRule, type LeaveRequestImpact, type LeaveRequestPreview } from "@/lib/leave/requestPreview";
import { leaveCovers } from "@/lib/leave/effective";

const submitLeaveRequestSchema = z
  .object({
    leaveTypeCode: z.string().min(1, "Pick a leave type"),
    startDate: z.string().min(1),
    endDate: z.string().min(1),
    halfDayStart: z.coerce.boolean().optional(),
    halfDayEnd: z.coerce.boolean().optional(),
    reason: z.string().optional(),
    /** Q01: the person ticked "I am asking for these days as advance leave". The database decides whether an advance is involved and refuses without it. */
    confirmAdvance: z.coerce.boolean().optional(),
    /** Recovery Leave limit: the reason for asking for an exception on THIS request. Sent only when the form showed the request is over the usual limit. */
    exceptionReason: z.string().trim().max(500, "The reason for the exception must be 500 characters or fewer.").optional(),
  })
  .refine((v) => v.endDate >= v.startDate, { message: "End date must be on or after the start date", path: ["endDate"] });

export async function submitLeaveRequest(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = submitLeaveRequestSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const d = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const { data: employee, error: employeeError } = await supabase
    .from("employees")
    .select("id, company_id, country_code, manager_id, first_name, last_name")
    .eq("user_id", user.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (employeeError) return { error: "Could not check your employee record. Please try again." };
  if (!employee) return { error: "No employee record is linked to your account." };

  // Q12: dates that have already begun (by the person's own calendar day) need a reason. Up to seven days back it is an ordinary correction, routed as usual;
  // further back the request is still recorded with its reason and the HR work list shows it. Nothing is refused for being late, only for having no reason.
  if (pastDateRule(d.startDate, getBusinessDateString(resolveCountryTimeZone(employee.country_code))).kind !== "none" && (d.reason ?? "").trim() === "") {
    return { error: PAST_DATE_REASON_MISSING };
  }

  const { data: country } = await supabase.from("countries").select("week_start_day, working_weekdays").eq("code", employee.country_code).single();
  if (!country) return { error: "Could not resolve your country's working week." };

  // No uncontrolled leave-type strings: the form no longer offers a
  // free-text fallback, but this is the authoritative check regardless of
  // what the request actually sends. Resolved as of the leave's OWN
  // start_date, not today — the same rule the leave/new page's leave-type
  // dropdown and guard_leave_request_type() apply — so a request starting
  // after a newer policy takes effect is validated against that policy, not
  // whichever one happens to be active right now. If no leave_rules policy
  // covers the start date, submission is blocked outright with a clear
  // HR-configuration message rather than silently accepting whatever leave
  // type code was posted.
  const { data: policyVersions, error: policyError } = await supabase
    .from("policy_versions")
    .select("id, status, effective_from, effective_to, version_no, payload")
    .eq("country_code", employee.country_code)
    .eq("policy_type", "leave_rules");
  // A failed read is not "HR has not activated a policy": say it could not be checked.
  if (policyError) return { error: "Could not check your leave policy, try again." };
  const activePolicy = resolvePolicyVersionAsOf(
    (policyVersions ?? []).map((v) => ({
      id: v.id,
      effectiveFrom: v.effective_from,
      effectiveTo: v.effective_to,
      versionNo: v.version_no,
      status: v.status,
      payload: v.payload as Record<string, unknown> | null,
    })),
    d.startDate,
  );
  if (!activePolicy) {
    return { error: "No active leave policy covers this start date for your country yet — pick a different date or ask HR Admin to activate one." };
  }

  const { data: leaveTypeRows, error: leaveTypesError } = await supabase
    .from("policy_leave_types")
    .select("leave_type_code")
    .eq("policy_version_id", activePolicy.id);
  if (leaveTypesError) return { error: "Could not check your leave policy, try again." };
  const validLeaveTypeCodes = new Set((leaveTypeRows ?? []).map((r) => r.leave_type_code));
  if (!validLeaveTypeCodes.has(d.leaveTypeCode)) {
    return { error: "That isn't a valid leave type under your country's active leave policy." };
  }

  // Two overlapping requests for the same employee is a data-integrity
  // problem regardless of business judgment (unlike balance, where the
  // system already lets an approver knowingly approve past a warning) —
  // block it outright rather than letting it through for the approver to
  // notice.
  const { data: overlapping, error: overlapError } = await supabase
    .from("leave_requests")
    .select("start_date, end_date, employment_ended_on")
    .eq("employee_id", employee.id)
    .in("status", ["submitted", "pending_approval", "approved"])
    .lte("start_date", d.endDate)
    .gte("end_date", d.startDate)
    // After a rehire, dates past the earlier last day no longer count: leave those requests out here, as the database's own rule does.
    .or(`employment_ended_on.is.null,employment_ended_on.gte.${d.startDate}`);
  if (overlapError) return { error: "Could not check your existing leave requests, try again." };
  if ((overlapping ?? []).some((r) => leaveCovers(r, d.startDate, d.endDate))) {
    return { error: "You already have a leave request that overlaps these dates." };
  }

  const { data: holidayRows, error: holidaysError } = await supabase
    .from("public_holidays")
    .select("holiday_date")
    .eq("country_code", employee.country_code)
    .gte("holiday_date", d.startDate)
    .lte("holiday_date", d.endDate);
  // Without the holidays the day count could be wrong: stop rather than submit a different number.
  if (holidaysError) return { error: "Could not check the public holidays for these dates, try again." };

  // The resolved policy's deduction_mode/extend_for_holidays (set by the
  // regional Annual Leave rules — UAE/Saudi calendar-day deduction, Saudi's
  // holiday-extends-leave rule) apply to every leave type under it,
  // Recovery Leave included, so the same day count always matches what
  // decide_leave_approval() will actually deduct. Both default to
  // computeLeaveDays' own pre-existing defaults (workingDays, no holiday
  // extension) when a policy doesn't set them, so a country with no
  // deduction_mode configured behaves exactly as before this field existed.
  // HR Batch 1 (LEAVE-02): Recovery Leave is the exception. It is charged on scheduled workdays only (never a rest day or a public holiday),
  // whatever the policy says for Annual Leave; leaveChargeRule() is the one place that says so and the database applies the same rule.
  const chargeRule = leaveChargeRule(d.leaveTypeCode, activePolicy.payload);
  const { deductionMode, extendForHolidays } = chargeRule;

  // An incomplete calendar is said, never silently charged: when the count depends on public holidays and a year of the request has none
  // entered at all, stop with the year and who resolves it (the database refuses the same request for the same reason).
  if (leaveChargeNeedsHolidayCalendar(chargeRule)) {
    for (let year = Number(d.startDate.slice(0, 4)); year <= Number(d.endDate.slice(0, 4)); year += 1) {
      const { count, error: yearError } = await supabase
        .from("public_holidays")
        .select("holiday_date", { count: "exact", head: true })
        .eq("country_code", employee.country_code)
        .gte("holiday_date", `${year}-01-01`)
        .lte("holiday_date", `${year}-12-31`);
      if (yearError || count === null) return { error: "Could not check the public holidays for these dates, try again." };
      if (count === 0) return { error: calendarMissingMessage(year) };
    }
  }

  const totalDays = computeLeaveDays({
    startDate: d.startDate,
    endDate: d.endDate,
    weekStartDay: country.week_start_day,
    // Prefers working_weekdays (AE/SA/PL's resolved schedule) over the
    // week_start_day-derived contiguous work week — same precedence
    // record_attendance_and_recovery() uses server-side.
    workingWeekdays: country.working_weekdays,
    holidays: (holidayRows ?? []).map((h) => h.holiday_date),
    halfDayStart: d.halfDayStart,
    halfDayEnd: d.halfDayEnd,
    deductionMode,
    extendForHolidays,
  });
  if (totalDays <= 0) {
    return { error: "That date range has no working days (weekends/holidays only)." };
  }

  // Purely an early, friendly check — its result isn't used below.
  // submit_leave_request() re-resolves the workflow/approver itself, inside
  // the same transaction as the insert, which is what actually guarantees
  // correctness; this just avoids making the employee wait on a real insert
  // attempt for the common, easily-detected case (no workflow configured,
  // no approver resolvable, self-approval).
  const resolved = await resolveInitialApprover(supabase, "leave_request", employee.company_id, employee.id, user.id);
  if ("error" in resolved) return resolved;

  // The insert and its initial approval routing used to be two separate
  // round trips (an insert, then a create_initial_approval RPC, with a
  // best-effort cancel if only the SECOND call came back with an error) —
  // if the second call never reached the database at all, the request was
  // left permanently stuck "submitted" with no approval and no one able to
  // act on it. submit_leave_request() does both writes in one transaction,
  // so a failure at any point (no workflow configured, no approver
  // resolvable, self-approval) rolls back the insert too: either the
  // request is fully submitted and routed, or nothing was written at all.
  // HR Batch 1 (Recovery limit): a request over the usual Recovery Leave limit is sent with the reason for an exception ON THE SAME REQUEST. The database
  // records the exception with the request in one transaction; the manager decides the request and an HR Admin decides the exception.
  const exceptionReason = d.exceptionReason ?? "";
  if (exceptionReason !== "" && d.confirmAdvance) {
    // The exception path cannot carry an advance of Annual Leave as well. Said plainly rather than sending a request that would be refused.
    return { error: "This request asks for both an advance of Annual Leave and a Recovery Leave exception, and one request cannot carry both. Nothing was sent. Shorten it, or split the dates into two requests, or speak to HR." };
  }
  const common = {
    p_leave_type_code: d.leaveTypeCode,
    p_start_date: d.startDate,
    p_end_date: d.endDate,
    p_half_day_start: d.halfDayStart ?? false,
    p_half_day_end: d.halfDayEnd ?? false,
    p_total_days: totalDays,
    p_reason: d.reason || null,
  };
  const { data: requestId, error: submitError } = exceptionReason !== ""
    ? await supabase.rpc("submit_leave_request_with_recovery_exception", { ...common, p_exception_reason: exceptionReason })
    : await supabase.rpc("submit_leave_request", { ...common, p_confirm_advance: d.confirmAdvance ?? false });
  if (submitError || !requestId) {
    // The function's own refusals (advance limit, advance not confirmed, calendar, routing) are written for staff; anything else is never echoed raw.
    return { error: mapSubmitLeaveError(submitError) };
  }

  await notifyLeaveSubmitted(supabase, {
    employeeUserId: user.id,
    employeeName: `${employee.first_name} ${employee.last_name}`,
    managerEmployeeId: employee.manager_id,
    companyId: employee.company_id,
    leaveTypeCode: d.leaveTypeCode,
    startDate: d.startDate,
    endDate: d.endDate,
    totalDays,
  });

  revalidatePath("/leave");
  revalidatePath("/approvals");
  redirect("/leave");
}

export async function cancelLeaveRequest(requestId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  // A plain table update can't touch approvals (no UPDATE grant for
  // authenticated at all) — cancel_leave_request() closes out any
  // still-pending approval step atomically with the status change, so a
  // withdrawn request stops showing up in the approver's queue and count.
  // HR Batch 1 round 2 (owner answer 14): a request that is still waiting is withdrawn at once. For APPROVED leave the same function only
  // records the ask and sends it to the manager; nothing is cancelled or returned until the manager approves (My Leave uses
  // requestLeaveChange for that, with a reason). The database's refusals are written for staff; nothing else is echoed.
  const { error } = await supabase.rpc("cancel_leave_request", { p_request_id: requestId });
  revalidatePath("/leave");
  revalidatePath("/approvals");
  return { error: error ? mapLeaveChangeError(error, "This could not be withdrawn. Nothing was changed. Reload the page to see where it stands.") : null };
}


export interface LeavePreviewOutcome { error: string | null; preview: LeaveRequestPreview | null }

const previewSchema = z.object({
  leaveTypeCode: z.string().min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  halfDayStart: z.boolean().optional(),
  halfDayEnd: z.boolean().optional(),
});

/**
 * Read-only: what this request would charge and what it does to the balance, BEFORE it is sent (leave_request_preview). The days charged, the day back at work,
 * available / waiting / booked / left, whether HR has confirmed the balance, any shortfall or advance, and who decides first. A failed read is an error, never zero.
 */
export async function previewLeaveRequest(input: z.input<typeof previewSchema>): Promise<LeavePreviewOutcome> {
  const parsed = previewSchema.safeParse(input);
  if (!parsed.success) return { error: "Choose a start date and an end date.", preview: null };
  const d = parsed.data;
  if (d.endDate < d.startDate) return { error: "End date must be on or after the start date.", preview: null };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("leave_request_preview", {
    p_leave_type_code: d.leaveTypeCode,
    p_start_date: d.startDate,
    p_end_date: d.endDate,
    p_half_day_start: d.halfDayStart ?? false,
    p_half_day_end: d.halfDayEnd ?? false,
  });
  const preview = error ? null : parseLeaveRequestPreview(data);
  if (!preview) return { error: "Could not load what this request would use. This is a problem loading the information, not a zero balance. You can still try again.", preview: null };
  return { error: null, preview };
}

export interface LeaveImpactOutcome { error: string | null; impact: LeaveRequestImpact | null }

/** Read-only: the balance effect of one request for the people who handle it (leave_request_impact: requester, assigned approver, manager, HR Admin of the company). */
export async function loadLeaveRequestImpact(requestId: string): Promise<LeaveImpactOutcome> {
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return { error: "Invalid request.", impact: null };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("leave_request_impact", { p_request_id: requestId });
  const impact = error ? null : parseLeaveRequestImpact(data);
  if (!impact) return { error: "Could not load the balance for this request.", impact: null };
  return { error: null, impact };
}

/**
 * HR Batch 1 round 2 (Q01): the person's explicit agreement to the advance their own waiting request needs NOW (confirm_leave_advance). `days` is the figure they
 * were shown; the database works the figure out again and saves nothing when the two differ, when the balance is not confirmed, or when the limit would be passed.
 * Nothing is taken off the balance here: HR and the approver still decide.
 */
export async function confirmLeaveAdvance(requestId: string, days: number): Promise<{ error: string | null }> {
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || !Number.isFinite(days) || days <= 0) return { error: "Reload the page and confirm the figure shown. Nothing was changed." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("confirm_leave_advance", { p_request_id: requestId, p_days: days });
  revalidatePath("/leave");
  revalidatePath("/approvals");
  return { error: error ? mapConfirmAdvanceError(error) : null };
}
