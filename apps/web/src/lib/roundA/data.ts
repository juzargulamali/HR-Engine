/**
 * Round A (database updates 113 to 116): leave decisions waiting for HR's final word, corrections waiting for the employee or a reviewer, and pay or
 * last-day changes waiting for a CEO or CTO. A value that cannot be read is `null` (the screen says it could not load), never an empty list.
 */
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const list = <T extends Obj>(v: unknown, keys: string[]): T[] | null =>
  Array.isArray(v) && v.every((x) => isObj(x) && keys.every((k) => typeof x[k] === "string" && x[k] !== "")) ? (v as T[]) : null;

export interface HrFinalLeave {
  approval_id: string; request_id: string; employee_name: string; leave_type_code: string; start_date: string; end_date: string; total_days: number | string;
  reason: string | null; step_since: string; submitted_at: string; reasons: { kind: string; label: string }[]; manager_name: string | null; manager_note: string | null; finance_waiting: boolean;
}
export const parseHrFinalLeave = (v: unknown): HrFinalLeave[] | null => {
  const rows = list<Obj>(v, ["approval_id", "request_id", "employee_name", "leave_type_code", "start_date", "end_date"]);
  return rows && rows.every((r) => Array.isArray(r.reasons)) ? (rows as unknown as HrFinalLeave[]) : null;
};

export interface CorrectionNotice {
  id: string; revision: number; kind: "leave_balance" | "attendance" | "exit_date"; employee_name: string; mine: boolean | null; reason: string | null; effect: string;
  adverse: boolean; effective: boolean; status: string; changed_by: string | null; changed_at: string; response_note: string | null; response_suggestion: string | null;
  resolution_note: string | null; resolved_by: string | null; old?: Obj | null; new?: Obj | null; time_zone?: string | null; work_date?: string | null; change_kind?: string | null; superseded?: boolean; can_withdraw?: boolean; subject_id?: string; facts?: { by: string | null; note: string }[]; can_apply?: boolean | null; can_add_facts?: boolean | null; can_respond: boolean | null; can_record_answer: boolean | null; can_resolve: boolean; can_refer: boolean | null;
}
export const parseCorrectionNotices = (v: unknown): CorrectionNotice[] | null => {
  const rows = list<Obj>(v, ["id", "kind", "effect", "status", "employee_name"]);
  return rows && rows.every((r) => typeof r.revision === "number") ? (rows as unknown as CorrectionNotice[]) : null;
};

export interface PayProgress {
  id: string; employee_name: string; current_base: number | string | null; proposed_base: number | string; current_allowances: Obj | null; proposed_allowances: Obj | null;
  currency: string | null; effective_date: string; reason: string; prepared_by: string | null; needs_authority: boolean; authorised_by: string | null;
  founder_names: string | null; finance_names: string | null; can_authorise: boolean | null; prepared_at: string;
}
export const parsePayProgress = (v: unknown): PayProgress[] | null => list<Obj>(v, ["id", "employee_name", "effective_date"]) as unknown as PayProgress[] | null;

export const NOTICE_STATUS: Record<string, string> = {
  awaiting_employee: "Waiting for the employee", confirmed: "Confirmed by the employee", disputed: "Concern raised, waiting for review", needs_review: "No answer, waiting for review",
  referred: "With a CEO or CTO for review", cleared: "Reviewed: the change stands", upheld: "Reviewed: the concern was upheld", noted: "Noted",
};
/** "2 days" since an instant, in whole days; "today" under one day. */
export const waitingSince = (iso: string, now = Date.now()) => {
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000);
  return !Number.isFinite(days) ? "" : days < 1 ? "since today" : `for ${days} day${days === 1 ? "" : "s"}`;
};

export interface AttentionItem { kind: "leave" | "payroll" | "record_change" | "attendance_report"; ref_id: string; subject: string; since: string; working_days: number | null; problem: "calendar_missing" | "no_reviewer" | "overdue" | "urgent"; country: string; waiting_for: string | null; date: string | null }
export const parseAttentionItems = (v: unknown): AttentionItem[] | null => list<Obj>(v, ["kind", "ref_id", "subject", "problem", "since"]) as unknown as AttentionItem[] | null;

export interface AttendanceGap {
  id: string; employee_name: string; work_date: string; from_time: string; to_time: string; work_mode: string; project_name: string | null; facts: string; status: string;
  reviewer_name: string | null; reviewer_role: string; route_note: string | null; reviewer_answer: string | null; resolution_note: string | null; mine: boolean | null; can_respond: boolean | null; can_resolve: boolean;
  next_names?: string[] | null; next_role?: string | null;
}
export const parseAttendanceGaps = (v: unknown): AttendanceGap[] | null => list<Obj>(v, ["id", "employee_name", "work_date", "status", "reviewer_role"]) as unknown as AttendanceGap[] | null;
const GAP_ROLE: Record<string, string> = { site_lead: "Site lead", project_manager: "Project Manager", line_manager: "Line manager", hr: "HR" };
/** Who is next, by name and role, and what they do. "Could not check" and "nobody available" are said as such. */
export const gapWaiting = (g: AttendanceGap): string => {
  if (g.status === "recorded") return "Recorded by HR";
  if (g.status === "declined") return "Declined by HR";
  if (!Array.isArray(g.next_names) || !g.next_role) return "We could not check who is next. Reload the page.";
  const role = GAP_ROLE[g.next_role] ?? "Reviewer";
  if (g.next_names.length === 0) return g.next_role === "hr" ? "No HR Admin is available to decide this. Someone with authority has to assign one." : `No ${role} is available.`;
  return `Waiting for ${g.next_names.join(" or ")} · ${role} to ${g.next_role === "hr" ? "record or decline it" : "confirm the facts"}`;
};
