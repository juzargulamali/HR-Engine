/**
 * Annual Leave booked across or after a last day (migration 20270126001700). The database works out which bookings are involved, what may be
 * recorded and who may do it; these are the shapes of exit_leave_view and the words for its states. Days only, never a pay figure.
 */
export type ExitLeaveState = "waiting_decision" | "blocked" | "to_record" | "changed" | "waiting_finance" | "verified";

export interface ExitLeaveRow {
  request_id: string;
  start_date: string;
  end_date: string;
  half_day_start: boolean;
  half_day_end: boolean;
  status: string;
  last_day: string;
  charged_days: number;
  still_charged_days: number;
  /** Database update 108: which sources the booking was taken from. Absent before it. */
  charged_annual?: number;
  charged_recovery?: number;
  max_taken: number | null;
  blocked_reason: string | null;
  state: ExitLeaveState;
  record_id: string | null;
}

export interface ExitLeaveRecord {
  id: string;
  request_id: string;
  last_day: string;
  start_date: string;
  end_date: string;
  charged_days: number;
  days_taken: number;
  restore_days: number;
  restore_recovery_days?: number;
  balance_before: number;
  balance_proposed: number;
  balance_after: number | null;
  reason: string;
  status: "recorded" | "finance_checked" | "superseded";
  recorded_by: string;
  recorded_by_name: string | null;
  recorded_at: string;
  checked_by_name: string | null;
  checked_at: string | null;
  check_note: string | null;
}

export interface ExitLeaveView {
  viewer: { is_hr: boolean; is_finance: boolean; user_id: string };
  annual_balance: number;
  rows: ExitLeaveRow[];
  records: ExitLeaveRecord[];
}

export function isExitLeaveView(v: unknown): v is ExitLeaveView {
  const x = v as Partial<ExitLeaveView> | null;
  return !!x && typeof x === "object" && !!x.viewer && Array.isArray(x.rows) && Array.isArray(x.records);
}

export const openExitLeaveRows = (v: ExitLeaveView) => v.rows.filter((r) => r.state !== "verified");

export const EXIT_LEAVE_STATE_LABELS: Record<ExitLeaveState, string> = {
  waiting_decision: "Waiting for a leave decision",
  blocked: "Held: it cannot be settled here yet",
  to_record: "HR to record the days taken",
  changed: "Changed since it was recorded: HR records it again",
  waiting_finance: "Waiting for the Finance check",
  verified: "Checked by Finance",
};

/** Days with a sign, for an adjustment to a balance. */
export const signedDays = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n * 100) / 100}`;

export const EXIT_LEAVE_SENTENCE = "Annual Leave across or after the last day holds the exit leave figure until HR records the days actually taken and Finance checks them (Compensation tab).";
