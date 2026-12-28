/**
 * Employment cases, early return and late pay review (migration 20270126002000). The database decides every step; this file only names what it
 * returns and works out wording for it.
 */
export interface CaseViewer { full: boolean; subject: boolean; manager: boolean; hr: boolean; can_decide: boolean }
export interface HandoverItem { item: string; owner: string; due: string | null; done: boolean }
export interface CaseTerms {
  version_no: number; notice_start: string; last_day_worked: string; last_day_employed: string; access_cutoff_at: string | null;
  contract_notice_days: number | null; contract_notice_confirmed: boolean; applied_notice_days: number; rationale?: string; instructions: string | null; handover: HandoverItem[];
}
export interface CaseEvent { at: string; kind: string; note: string | null; detail: Record<string, unknown>; version_no: number; by: string | null }
export interface EmploymentCase {
  id: string; employee_id: string; employee_name: string; kind: "resignation" | "termination" | "non_renewal";
  status: "open" | "awaiting_approval" | "approved" | "communicated" | "scheduled" | "withdrawn" | "rejected" | "closed";
  rev: number; notice_date: string; time_zone: string; version_no: number; communicated_at: string | null; employee_response: string | null; response_current: boolean; viewer: CaseViewer;
  proposed_last_day?: string; withdrawal_requested?: boolean; message?: string; terms?: CaseTerms; reason?: string | null; on_behalf?: boolean; channel?: string | null;
  evidence_ref?: string | null; not_ready?: string | null; competing?: boolean; approver_available?: boolean; events?: CaseEvent[];
  exit_status?: string | null; contract_end_date?: string | null; contract_changed?: boolean; no_manager?: boolean;
  cover?: { employee_id: string; name: string; until: string; expired: boolean } | null;
  outstanding?: { leave_from_notice: number; assets: number; approvals_to_decide: number; direct_reports: number };
}
export interface ReturnQueue {
  to_verify: { change_id: string; employee_id: string; employee_name: string; start_date: string; end_date: string; first_day_back: string; half: boolean; unused_days: number; note: string | null; manager_note: string | null; reported_by: string | null }[];
  clocked_in: { request_id: string; employee_id: string; employee_name: string; date: string }[];
  hours_for_hr?: { id: string; employee_id: string; employee_name: string; first_day_back: string; note: string }[];
}
export interface PayReview {
  id: string; employee_name: string; month: string; status: "open" | "recorded"; outcome: string | null; note: string | null; change: string | null;
  run_id: string | null; run_state: "draft" | "with_approvers" | "approved_unsent" | "sent"; choices: ("no_impact" | "difference" | "unresolved" | "to_reconcile")[]; own: boolean;
}
export const isPayReviewList = (v: unknown): v is PayReview[] => Array.isArray(v) && v.every((r) => !!r && typeof r === "object" && "id" in r && "month" in r && "choices" in r);

export const isCaseList = (v: unknown): v is EmploymentCase[] => Array.isArray(v) && v.every((c) => !!c && typeof c === "object" && "id" in c && "kind" in c && "viewer" in c);
export const isReturnQueue = (v: unknown): v is ReturnQueue => !!v && typeof v === "object" && Array.isArray((v as ReturnQueue).to_verify) && Array.isArray((v as ReturnQueue).clocked_in);

/** The database answers "not installed" with these codes; the screens then say so instead of showing an empty list. */
export const notInstalled = (e: { code?: string | null } | null | undefined): boolean => !!e && ["42883", "PGRST202", "42703", "PGRST204", "42P01", "PGRST205"].includes(e.code ?? "");
export const NOT_INSTALLED = "This needs database update 108, which is not installed here yet. Nothing was saved. Ask the system administrator.";

/** The functions' own sentences are written for staff (these codes); anything else gets the plain fallback. */
export function plainError(error: { message?: string; code?: string }, fallback: string): string {
  if (notInstalled(error)) return NOT_INSTALLED;
  const own = ["P0001", "55000", "23514", "22023"].includes(error.code ?? "") || (error.code === "42501" && !/^permission denied/i.test(error.message ?? ""));
  return own && error.message ? error.message : fallback;
}

export function caseStatusLabel(c: Pick<EmploymentCase, "kind" | "status" | "withdrawal_requested">): string {
  if (c.withdrawal_requested && c.status !== "withdrawn") return "Withdrawal requested";
  const labels: Record<EmploymentCase["status"], string> = {
    open: c.kind === "resignation" ? "Open" : "Being prepared by HR", awaiting_approval: "Waiting for a CEO or CTO", approved: "Confirmed, not yet communicated",
    communicated: "Communicated", scheduled: "On the employment record", withdrawn: "Withdrawn", rejected: "Not confirmed", closed: "Closed",
  };
  return labels[c.status];
}

/** Who has the next step, in one sentence, from what the database returned. */
export function caseNextStep(c: EmploymentCase): string {
  if (c.status === "withdrawn" || c.status === "rejected" || c.status === "closed") return "Nothing more to do.";
  if (c.withdrawal_requested) return "HR answers the withdrawal request.";
  if (c.status === "scheduled") return "Employment ends after the last day. HR tracks the handover and clearance.";
  if (c.kind === "non_renewal") {
    if (c.contract_changed) return "The contract changed. HR closes this case, or starts again from the current contract.";
    if (c.version_no === 0) return "HR confirms the arrangements for the contract end date.";
    return c.status === "communicated" ? "HR puts the end of employment on the record." : "HR records how the non-renewal was communicated.";
  }
  if (c.kind === "termination") {
    if (c.status === "awaiting_approval") return c.approver_available === false ? "No independent CEO or CTO is available. The case stays private and pending." : "An independent CEO or CTO confirms or declines.";
    if (c.status === "approved") return "HR records the formal communication.";
    if (c.status === "communicated") return "HR schedules the end of employment.";
    return c.version_no === 0 ? "HR confirms the arrangements." : "HR sends the arrangements to a CEO or CTO.";
  }
  if (c.version_no === 0) return "HR confirms the arrangements. The manager may answer in the meantime.";
  if (c.employee_response === "clarification" && c.response_current) return "HR answers the question and confirms the arrangements again.";
  if (!(c.response_current && (c.employee_response === "accepted" || c.employee_response === "accepted_externally"))) return "The employee accepts these arrangements or asks for clarification.";
  return "HR schedules the end of employment.";
}

/** A probation of whole months ends the day before the same date that many months on (the database does the same and stores it). */
export function probationEnd(start: string, months: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
  if (!m || !Number.isInteger(months) || months < 1) return null;
  const y = Number(m[1]), mo = Number(m[2]) - 1 + months, d = Number(m[3]);
  const lastOfMonth = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(y, mo, Math.min(d, lastOfMonth)));
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}

export const PROBATION_CHOICES = [
  { value: "", label: "Not recorded yet" }, { value: "none", label: "No probation" }, { value: "3", label: "3 months" }, { value: "4", label: "4 months" },
  { value: "5", label: "5 months" }, { value: "6", label: "6 months" }, { value: "custom", label: "Another end date" },
] as const;

export function probationText(choice: string | null | undefined, end: string | null | undefined, format: (iso: string) => string): string {
  if (choice === "none") return "No probation";
  if (end) return `Probation to ${format(end)}`;
  return "Probation not recorded";
}

export const RESPONSE_LABELS: Record<string, string> = {
  accepted: "Accepted", accepted_externally: "Accepted in writing outside the system", clarification: "Asked for clarification", acknowledged: "Acknowledged receipt", refused: "Refused", no_response: "No response", delivered_externally: "Delivered outside the system",
};
export const PAY_OUTCOMES: Record<PayReview["choices"][number], string> = {
  no_impact: "No effect on pay", difference: "The pay for this month is different", unresolved: "Cannot tell yet", to_reconcile: "Sent already: to be reconciled",
};
export const RUN_STATE_LABELS: Record<PayReview["run_state"], string> = { draft: "a draft again", with_approvers: "with the approvers", approved_unsent: "approved, not sent", sent: "sent" };
