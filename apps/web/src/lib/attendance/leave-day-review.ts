/** Shapes and wording for HR's review of work recorded on an approved leave day (RPCs hr_get_leave_day_review / hr_decide_leave_day_review). */

export type LeaveDayDecision = "keep" | "restore_half" | "restore_one";

export interface LeaveDayReview {
  request_id: string;
  employee_name: string;
  time_zone: string;
  local_date: string;
  leave_type_code: string;
  request_status: string;
  start_date: string;
  end_date: string;
  half_day_start: boolean;
  half_day_end: boolean;
  request_total_days: number;
  eligibility: "actionable" | "review_only";
  review_only_reasons: string[];
  original_charge: number | null;
  funding: { source: "leave_ledger" | "comp_day_ledger"; ledger_id: string; entry_type: string; amount_days: number; restored_days: number; remaining_days: number }[];
  recorded_minutes: number;
  open_clock: boolean;
  work_segments: { session_id: string; segment_id: string; work_mode: string; project_name: string | null; minutes_on_date: number; segment_start: string; segment_end: string }[];
  related_recovery: { overlaps_work?: boolean; blocking?: string | null; window_id: string; window_index: number; window_start: string; window_end: string; recorded_seconds: number; entitlement_days: number; band: string | null; status: string; credited_days: number }[];
  previously_adjusted: boolean;
  restorable_days: number;
  /** reference to the material evidence HR loaded; sent back with the decision, which the database refuses if the evidence changed */
  evidence_token: string;
  review: null | { id: string; status: "open" | "decided"; decision: LeaveDayDecision | null; reason: string | null; decided_by: string | null; decided_at: string | null; restored_days: number | null };
  decided: boolean;
}

/** The manager's confirmation of how much of a leave day was worked (leave_day_work_confirmations). HR can restore at most this much. */
export interface LeaveDayWorkConfirmation {
  confirmed_days: number;
  note: string;
  confirmed_at: string;
}

/** One approved Annual Leave day of a direct report with recorded work, as the manager sees it (manager_leave_day_work_list). */
export interface ManagerLeaveDayWorkRow {
  request_id: string;
  employee_id: string;
  employee_name: string;
  local_date: string;
  recorded_minutes: number;
  confirmed_days: number | null;
  confirmed_at: string | null;
  confirmed_by_me: boolean | null;
  note: string | null;
}

export const CONFIRMED_WORK_LABELS: Record<string, string> = { "0": "No work to count", "0.5": "Half a day worked", "1": "The whole day worked" };
export const confirmedWorkLabel = (days: number) => CONFIRMED_WORK_LABELS[String(Number(days))] ?? `${Number(days)} day worked`;

export interface LeaveDayDecisionResult {
  review_id: string;
  local_date: string;
  decision: LeaveDayDecision;
  restored_days: number;
  reason: string;
  decided_at: string;
  replayed: boolean;
}

/** Plain-language wording for each review-only reason code returned by the database. */
export const REVIEW_ONLY_REASON_TEXT: Record<string, string> = {
  request_not_approved: "The leave request is not approved.",
  recovery_leave_review_only: "Recovery Leave days are review only.",
  leave_type_not_supported: "Only full Annual Leave days can be changed here.",
  date_outside_request: "This date is outside the leave request.",
  funding_not_single_annual_row: "The day was not charged as one clear Annual Leave deduction.",
  mixed_funding: "The day was funded from more than one source.",
  comp_day_funding: "The day was funded from Recovery credits.",
  ledger_total_mismatch: "The recorded charge does not match the request total.",
  charge_not_derivable: "The charge for this day cannot be worked out with certainty.",
  zero_charge_day: "No leave was charged for this day (holiday or non-working day).",
  partial_day_charge: "Less than a full day was charged for this day.",
  half_day_boundary: "This day is a half day of the request.",
  no_recorded_work: "There is no completed recorded work on this day.",
  open_clock: "A clock is still open on this day, so the work is not final.",
  overlapping_sessions: "Recorded sessions overlap on this day.",
  business_travel_segment: "The recorded time includes business travel.",
  multiple_project_leads: "The recorded time involves more than one project lead.",
  evidence_edited_after_approval: "The attendance record was edited by HR after the leave was approved.",
  previously_adjusted: "The charge for this request was already adjusted.",
  public_holiday: "This day is a public holiday, so it can only be reviewed, not changed.",
  recovery_credit_unresolved: "Recovery credit for this work is still open, pending or unresolved.",
  recovery_credit_overlap: "Recovery credit may already cover this work, or it cannot be tied to this day alone.",
  nothing_left_to_restore: "Nothing is left to restore on this day.",
};

export function reviewOnlyReasonText(code: string): string {
  return REVIEW_ONLY_REASON_TEXT[code] ?? "This day needs HR judgement and cannot be changed here.";
}

export const DECISION_LABELS: Record<LeaveDayDecision, string> = { keep: "Keep", restore_half: "Restore half (0.5 day)", restore_one: "Restore one day" };
export const DECISION_PAST: Record<LeaveDayDecision, string> = { keep: "Kept: no leave restored", restore_half: "Restored 0.5 day of Annual Leave", restore_one: "Restored 1 day of Annual Leave" };

/** Database messages that are safe and meant to be shown exactly. Anything else is a read/write failure shown generically. */
export const KNOWN_REVIEW_ERRORS: RegExp[] = [
  /^Only HR Admin may review work during approved leave\.$/,
  /^Leave request not found\.$/,
  /^Choose Keep, Restore half or Restore one day\.$/,
  /^A reason is required for this decision\.$/,
  /^The reason must be 500 characters or fewer\.$/,
  /^This day can only be reviewed, not changed: /,
  /^This day has already been reviewed /,
  /^Reload this day before deciding: the evidence reference is missing\.$/,
  /^The evidence for this day has changed since you opened it\. Reload it and review again\.$/,
  /^Not enough charge is left on this day to restore that much\.$/,
  /^The employee's manager has not confirmed the work on this day yet\. /,
  /^The manager confirmed [\d.]+ day of work on this day\. You can restore at most that\.$/,
  /^You cannot review work on your own leave\. Ask another HR Admin\.$/,
  /^Only the employee's manager may confirm work on a leave day\.$/,
  /^Choose a day inside an approved leave request\.$/,
  /^Choose No work, Half a day or The whole day\.$/,
  /^Say what you are confirming\.$/,
  /^The note must be 500 characters or fewer\.$/,
  /^Work on this day has already been confirmed \([\d.]+ day\)\. It cannot be changed here: HR reviews the day\.$/,
];

export function mapReviewError(message: string | undefined | null, fallback: string): string {
  if (message && KNOWN_REVIEW_ERRORS.some((re) => re.test(message))) return message;
  return fallback;
}

/** Reads the manager's list as the database returns it (a JSON array). Anything else is treated as a failed read, never as an empty list. */
export function parseManagerLeaveDayWork(data: unknown): ManagerLeaveDayWorkRow[] | null {
  if (!Array.isArray(data)) return null;
  return (data as ManagerLeaveDayWorkRow[]).map((r) => ({ ...r, recorded_minutes: Number(r.recorded_minutes), confirmed_days: r.confirmed_days == null ? null : Number(r.confirmed_days) }));
}
