/**
 * The exception to send an approved, unsent payroll run that still has a known or uncertain leave pay difference (row 97).
 * Finance asks with a reason; either founder (the CEO or CTO for all companies and all countries) approves or declines it once. The original payroll
 * approval does not authorise it, and approving does not settle, pay, deduct or correct the difference. Read only here: the database
 * (payroll_release_exception_view / _list) decides who may do what. Anything that does not have the expected shape is "could not load",
 * never an empty or permissive state. No private note text is read or shown.
 */
export type ExceptionStatus = "requested" | "approved" | "declined" | "superseded";
export type ExceptionNextActor = "finance" | "executive" | "hr_finance";

export interface ExceptionRecord {
  id: string;
  status: ExceptionStatus;
  reason: string;
  requestedBy: string | null;
  requestedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  basisKey: string;
}
export interface ExceptionFinding {
  findingId: string;
  period: string;
  employeeName: string;
  leaveStart: string | null;
  leaveEnd: string | null;
  kind: "difference" | "unresolved";
  noteState: string | null;
}
export interface ExceptionView {
  exception: ExceptionRecord | null;
  findings: ExceptionFinding[];
  approved: { currencyTotals: { currency: string; total: number; lines: number; people: number }[]; lineCount: number };
  canRequest: boolean;
  canDecide: boolean;
  nextActor: ExceptionNextActor | null;
  blockedBecause: string | null;
  noEligibleExecutive: boolean;
  /** An earlier exception was approved and a NEW difference now holds the run: the earlier approval is kept as decided and covers only what it named. */
  newHoldAfterApproval: boolean;
  earlierApproved: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const STATUSES: ExceptionStatus[] = ["requested", "approved", "declined", "superseded"];
const ACTORS: ExceptionNextActor[] = ["finance", "executive", "hr_finance"];

export function parseExceptionView(value: unknown): ExceptionView | null {
  if (!isObject(value)) return null;
  if (typeof value.can_request !== "boolean" || typeof value.can_decide !== "boolean" || typeof value.no_eligible_executive !== "boolean") return null;
  if (!Array.isArray(value.findings) || !isObject(value.approved) || !Array.isArray(value.approved.currency_totals)) return null;
  const nextActor = value.next_actor === null || value.next_actor === undefined ? null : ACTORS.find((a) => a === value.next_actor) ?? undefined;
  if (nextActor === undefined) return null;

  let exception: ExceptionRecord | null = null;
  if (value.exception !== null && value.exception !== undefined) {
    const e = value.exception;
    if (!isObject(e) || typeof e.id !== "string" || typeof e.reason !== "string" || typeof e.basis_key !== "string") return null;
    const status = STATUSES.find((s) => s === e.status);
    if (!status) return null;
    exception = { id: e.id, status, reason: e.reason, requestedBy: text(e.requested_by_name), requestedAt: text(e.requested_at), decidedBy: text(e.decided_by_name), decidedAt: text(e.decided_at), decisionNote: text(e.decision_note), basisKey: e.basis_key };
  }
  const findings: ExceptionFinding[] = [];
  for (const f of value.findings) {
    if (!isObject(f) || typeof f.finding_id !== "string" || typeof f.employee_name !== "string" || typeof f.period !== "string" || !/^\d{4}-\d{2}$/.test(f.period)) return null;
    if (f.kind !== "difference" && f.kind !== "unresolved") return null;
    findings.push({ findingId: f.finding_id, period: f.period, employeeName: f.employee_name, leaveStart: text(f.leave_start), leaveEnd: text(f.leave_end), kind: f.kind, noteState: text(f.note_state) });
  }
  const currencyTotals: ExceptionView["approved"]["currencyTotals"] = [];
  for (const t of value.approved.currency_totals) {
    if (!isObject(t) || typeof t.currency !== "string" || !finite(t.total) || !finite(t.lines) || !finite(t.people)) return null;
    currencyTotals.push({ currency: t.currency, total: t.total, lines: t.lines, people: t.people });
  }
  return {
    exception, findings, approved: { currencyTotals, lineCount: finite(value.approved.line_count) ? value.approved.line_count : currencyTotals.reduce((n, t) => n + t.lines, 0) },
    newHoldAfterApproval: value.new_hold_after_approval === true, earlierApproved: finite(value.earlier_approved) ? value.earlier_approved : 0, canRequest: value.can_request, canDecide: value.can_decide, nextActor, blockedBecause: text(value.blocked_because), noEligibleExecutive: value.no_eligible_executive,
  };
}

export interface ExceptionListItem {
  exceptionId: string;
  runId: string;
  companyName: string;
  period: string;
  status: ExceptionStatus;
  requestedBy: string | null;
  requestedAt: string | null;
  canDecide: boolean;
}

/** The list for Approvals; null when the answer is not a list this page understands. */
export function parseExceptionList(value: unknown): ExceptionListItem[] | null {
  if (!Array.isArray(value)) return null;
  const out: ExceptionListItem[] = [];
  for (const r of value) {
    if (!isObject(r) || typeof r.exception_id !== "string" || typeof r.run_id !== "string" || typeof r.period !== "string" || typeof r.can_decide !== "boolean") return null;
    const status = STATUSES.find((s) => s === r.status);
    if (!status) return null;
    out.push({ exceptionId: r.exception_id, runId: r.run_id, companyName: text(r.company_name) ?? "Company name not recorded", period: r.period, status, requestedBy: text(r.requested_by_name), requestedAt: text(r.requested_at), canDecide: r.can_decide });
  }
  return out;
}

export const EXCEPTION_AUTHORISES =
  "Approving authorises sending the unchanged approved figures. The difference stays open and Finance and HR still reconcile it after payment; it is not paid, deducted or corrected by this approval.";
export const EXCEPTION_DECLINED_NEXT = "Settle the difference with HR first, or request again with a new reason.";
export const EXCEPTION_ALREADY_DECIDED = "This exception was already decided. Nothing new was saved. Refresh to read the decision.";
export const EXCEPTION_BASIS_CHANGED = "The run or its open differences changed since you read this. Nothing was saved. Refresh this page and read it again before you decide.";
export const EXCEPTION_NO_EXECUTIVE = "The run stays on hold: no CEO or CTO for all companies and all countries is available to decide it (a CEO or CTO limited to one company or one country cannot). Ask the System Administrator to check who holds those roles, or settle the difference with HR first.";

/**
 * `sendHeld` is true when another hold blocks sending that this view does not list (a leave request still waiting for a Finance review, read from the
 * run state) or when the run state could not be read. The approved sentence is then not shown: nothing here may say a run can be sent while something else holds it.
 */
export function exceptionNextWords(view: ExceptionView, sendHeld = false): string | null {
  const e = view.exception;
  // A later difference after an approval is a new hold: the earlier approval never covers it and nothing here says the run can be sent.
  if (view.newHoldAfterApproval || view.findings.length > 0 && e?.status === "approved") {
    if (view.canRequest) return "A new difference is holding this run. The earlier approval stays as decided and does not cover it. Finance asks again for the differences listed above.";
    return view.nextActor === "hr_finance" ? "A new difference is holding this run. The earlier approval does not cover it. HR and Finance settle it first." : "A new difference is holding this run. The earlier approval does not cover it.";
  }
  if (e?.status === "approved") return sendHeld ? null : "Approved. Finance can mark the run as sent.";
  if (e?.status === "declined") return EXCEPTION_DECLINED_NEXT;
  if (e?.status === "requested") return "Next: the CEO or the CTO approves or declines. One of them is enough.";
  switch (view.nextActor) {
    case "finance": return "Next: Finance requests the exception, with a reason.";
    case "executive": return "Next: the CEO or the CTO decides.";
    case "hr_finance": return "Next: HR and Finance settle the difference first.";
    default: return null;
  }
}

export const exceptionKindWords = (k: ExceptionFinding["kind"]): string => (k === "difference" ? "pay difference recorded" : "not yet known");
