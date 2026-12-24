/**
 * Late leave payroll corrections: the "Leave pay differences" work list (leave_pay_findings_to_act, migration 20270126000600).
 * Finance sees every open finding of its companies with what it needs next, and every carried figure that can still be withdrawn.
 * HR sees only the leave it is asked to classify: no amount, no reason, no authorisation. The database decides who sees what and
 * never lists a person's own leave. Nothing here computes pay; a row that does not parse fails the whole read (never a shorter list).
 */
export type LeavePayNeeds = "hr_classification" | "verify" | "hr_disputed" | "reconcile" | "hold" | "none";

interface Common {
  findingId: string;
  employeeName: string;
  leaveTypeCode: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  leaveStatus: string;
  month: string;
}
export interface FinancePayFinding extends Common {
  role: "finance";
  finding: string;
  needs: LeavePayNeeds;
  runId: string | null;
  runState: string | null;
  released: boolean;
  amount: number | null;
  currency: string | null;
  reason: string | null;
  authorisation: string | null;
  canHrConfirm: boolean;
  hrDecision: string | null;
  hrNote: string | null;
  hrBy: string | null;
  hrEvidence: boolean;
  /** Why THIS reader cannot settle the figure as Finance although a colleague can: they are the HR side of this correction. */
  conflict: "hr_confirmed_by_you" | "hr_agreement_is_yours" | null;
  carried: { adjustmentId: string; direction: string; amount: number; currency: string; onRunId: string | null; onRunStatus: string | null; canWithdraw: boolean } | null;
}
export interface HrPayFinding extends Common {
  role: "hr";
  direction: string;
}
export type LeavePayFinding = FinancePayFinding | HrPayFinding;

const NEEDS: LeavePayNeeds[] = ["hr_classification", "verify", "hr_disputed", "reconcile", "hold", "none"];
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** Parses the list. Returns null when the answer is not a list or any row is not one this page knows how to show. */
export function parseLeavePayFindings(data: unknown): LeavePayFinding[] | null {
  if (!Array.isArray(data)) return null;
  const out: LeavePayFinding[] = [];
  for (const raw of data) {
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    const findingId = str(r.finding_id); const employeeName = str(r.employee_name); const leaveTypeCode = str(r.leave_type_code);
    const startDate = str(r.start_date); const endDate = str(r.end_date); const totalDays = num(r.total_days); const month = str(r.month);
    if (!findingId || employeeName === null || !leaveTypeCode || !startDate || !endDate || totalDays === null || !month || !/^\d{4}-\d{2}$/.test(month)) return null;
    const common: Common = { findingId, employeeName, leaveTypeCode, startDate, endDate, totalDays, leaveStatus: str(r.leave_status) ?? "", month };
    if (r.role === "hr") {
      const direction = str(r.direction);
      if (direction !== "recover" && direction !== "pay_employee") return null;
      out.push({ ...common, role: "hr", direction });
      continue;
    }
    if (r.role !== "finance") return null;
    const needs = str(r.needs) as LeavePayNeeds | null; const finding = str(r.finding);
    if (!needs || !NEEDS.includes(needs) || !finding) return null;
    let carried: FinancePayFinding["carried"] = null;
    if (r.carried !== null && r.carried !== undefined) {
      const c = r.carried as Record<string, unknown>;
      const adjustmentId = str(c.adjustment_id); const direction = str(c.direction); const amount = num(c.amount); const currency = str(c.currency);
      if (!adjustmentId || !direction || amount === null || !currency) return null;
      carried = { adjustmentId, direction, amount, currency, onRunId: str(c.on_run_id), onRunStatus: str(c.on_run_status), canWithdraw: c.can_withdraw === true };
    }
    // absent (an older database) or null = no conflict; anything else this page does not know fails the read
    const conflict = r.conflict === undefined || r.conflict === null ? null : r.conflict === "hr_confirmed_by_you" || r.conflict === "hr_agreement_is_yours" ? r.conflict : undefined;
    if (conflict === undefined) return null;
    out.push({
      ...common, role: "finance", finding, needs, conflict, runId: str(r.run_id), runState: str(r.run_state), released: r.released === true,
      amount: num(r.amount), currency: str(r.currency), reason: str(r.reason), authorisation: str(r.authorisation), canHrConfirm: r.can_hr_confirm === true,
      hrDecision: str(r.hr_decision), hrNote: str(r.hr_note), hrBy: str(r.hr_by), hrEvidence: r.hr_evidence === true, carried,
    });
  }
  return out;
}

const FINDING_WORDS: Record<string, string> = {
  difference: "You said the run's figures differ because of this leave",
  unresolved: "You could not yet tell what this leave means for the run",
  to_reconcile: "To reconcile outside the app",
  underpaid: "Proposed: the employee was underpaid",
  recover: "Proposed: an amount to recover from pay",
};
export const findingWords = (finding: string): string => FINDING_WORDS[finding] ?? finding.replace(/_/g, " ");

/**
 * One person never classifies the leave as HR and proposes or verifies its figure as Finance. The short, accurate next step for the
 * person who is the HR side of this correction; null when the reader is free to settle it. The database refuses it as well.
 */
export function conflictWords(f: FinancePayFinding): string | null {
  if (f.conflict === "hr_confirmed_by_you") return "You confirmed this leave as HR, so another Finance person of your company settles the figure. It is in their list; there is nothing for you to do here.";
  if (f.conflict === "hr_agreement_is_yours") return "The HR agreement on this leave is yours, so another Finance person of your company verifies the figure. It is in their list; there is nothing for you to do here.";
  return null;
}

/** What happens next, in one sentence, for the Finance person reading the row. */
export function needsWords(f: FinancePayFinding): string {
  switch (f.needs) {
    case "hold": return f.runState === "approved_unsent"
      ? "The approved run of this month is on hold: its file cannot be downloaded and it cannot be marked as sent. Settle it with HR, or request an exception to send it as approved."
      : "The run of this month is on hold. Return it so that HR prepares it again, then say here that it is settled, or settle it as no difference.";
    case "hr_classification": return "Waiting for HR to confirm how this leave is recorded. Nothing is carried until then.";
    case "hr_disputed": return "HR disputed how this leave is recorded. Nothing is carried. Record the right outcome once the leave record is corrected.";
    case "verify": return "HR has confirmed how this leave is recorded. Verify your figure to carry it to the next payroll run.";
    case "reconcile": return f.runState === "sent"
      ? "Payroll for this month was sent. Once you know from whoever pays what was paid, record what you found."
      : "Still to reconcile. A figure can be carried only after the month's payroll was sent and you have confirmed it was paid.";
    default: return "Carried as a locked line. If the figure is wrong, withdraw it with a reason.";
  }
}
