/**
 * HR Batch 1 correction (Q13, Q01, Recovery limit): where a waiting leave request stands, in the words staff read. Everything here comes from the database reads
 * leave_request_waiting_state / my_leave_waiting_states / hr_leave_requests_waiting_on_hr. A value that cannot be parsed is `null` (the screen then says it could
 * not load); nothing is assumed.
 */

import { momentDateText } from "@/lib/format/business-date";

export interface LeaveWaitingStep {
  approvalId: string;
  state: "with_reviewer" | "needs_reassignment";
  reviewerName: string | null;
  reason: string | null;
  /** Round 2 (Q13): who holds the request now. `null` when the database does not say (an older installation). */
  owner: "reviewer" | "hr" | null;
  /** Who may be named for it: only a CEO or CTO for all companies (an executive's own leave), or the reporting line and the company's executives. */
  reviewerRule: "global_executive" | "line_or_executive" | null;
  /** Whether anyone eligible exists for HR to name right now. `null` when not said. */
  canBeNamed: boolean | null;
  /** What happens next, in the database's own plain words. */
  nextAction: string | null;
  /** Database update 113: who the step is with in words, since when, and why HR decides after the manager. Absent or empty on an older installation. */
  role?: string | null;
  since?: string | null;
  hrReasons?: string[];
  hrNames?: string | null;
}
export interface LeaveWaitingAdvance { days: number; status: "requested" | "agreed" | "declined"; note: string | null }
export interface LeaveWaitingException { status: "requested" | "approved" | "declined"; reason: string; recoveryDays: number; usualLimit: number; note: string | null }
export type LeaveSecondReviewKind = "probation" | "older_than_seven_days" | "closed_period" | "pl_part_day";
/** Remaining corrections (Q11, Q12): a second review the request needs before it can be approved. Kind, the database's words and status only: never a note. */
export interface LeaveSecondReview { kind: LeaveSecondReviewKind; label: string; reviewerRole: "hr_admin" | "finance"; status: "requested" | "agreed" | "declined" }
export interface LeaveWaitingState {
  requestId: string;
  waiting: boolean;
  step: LeaveWaitingStep | null;
  advance: LeaveWaitingAdvance | null;
  recoveryException: LeaveWaitingException | null;
  /** Empty when none apply, and on an installation that does not report them yet. */
  reviews: LeaveSecondReview[];
}
/** One row of the work list of HR Admin and Finance: a review this person may decide. */
export interface LeaveSecondReviewToDecide extends LeaveSecondReview {
  requestId: string;
  canAgree: boolean;
  employeeName: string;
  leaveTypeCode: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  /** Recorded facts the review was recognised from, in words. `null` when none are recorded. */
  basis: string | null;
  /**
   * The key of exactly what this review asks (payroll and late leave, Q12): for a closed period the months and the version of the payroll
   * facts behind each, for the other kinds the request's own facts. It goes back with the decision; the database refuses a decision whose
   * key is no longer what is outstanding. `null` when the database sent none (then nothing can be decided from this row).
   */
  basisKey: string | null;
  /** Closed period only: the months this decision covers, each with where its payroll run stands. Empty for the other kinds. */
  months: LeaveReviewMonth[];
  /** Closed period only: months Finance already agreed on facts that have not changed. They are not asked again. */
  agreedMonths: string[];
}
export type LeaveReviewMonthState = "with_approvers" | "approved_unsent" | "sent";
export interface LeaveReviewMonth { month: string; state: LeaveReviewMonthState }

const MONTH_STATE_WORDS: Record<LeaveReviewMonthState, string> = {
  with_approvers: "payroll submitted, not yet approved",
  approved_unsent: "payroll approved, not yet sent",
  sent: "payroll already sent",
};
/** "2031-03 (payroll already sent)". */
export const leaveReviewMonthWords = (m: LeaveReviewMonth) => `${m.month} (${MONTH_STATE_WORDS[m.state]})`;

function reviewMonths(basis: unknown): LeaveReviewMonth[] | null {
  if (!isObj(basis) || !Array.isArray(basis.months)) return [];
  const states = isObj(basis.states) ? basis.states : {};
  const out: LeaveReviewMonth[] = [];
  for (const m of basis.months) {
    if (typeof m !== "string" || !/^\d{4}-\d{2}$/.test(m)) return null;
    const state = states[m];
    // A month with no recognised state is not shown as something else: the row is unreadable.
    if (state !== "with_approvers" && state !== "approved_unsent" && state !== "sent") return null;
    out.push({ month: m, state });
  }
  return out;
}
export interface ReviewerCandidate { employeeId: string; name: string }
export interface HrWaitingLeaveRequest extends LeaveWaitingState {
  employeeName: string;
  leaveTypeCode: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  reviewerCandidates: ReviewerCandidate[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

export function parseLeaveWaitingState(raw: unknown): LeaveWaitingState | null {
  if (!isObj(raw)) return null;
  const requestId = str(raw.request_id);
  if (!requestId || typeof raw.waiting !== "boolean") return null;

  let step: LeaveWaitingStep | null = null;
  if (raw.step !== null && raw.step !== undefined) {
    if (!isObj(raw.step)) return null;
    const approvalId = str(raw.step.approval_id);
    const state = raw.step.state;
    if (!approvalId || (state !== "with_reviewer" && state !== "needs_reassignment")) return null;
    const owner = raw.step.owner === "reviewer" || raw.step.owner === "hr" ? raw.step.owner : null;
    const reviewerRule = raw.step.reviewer_rule === "global_executive" || raw.step.reviewer_rule === "line_or_executive" ? raw.step.reviewer_rule : null;
    step = {
      approvalId, state, reviewerName: str(raw.step.reviewer_name), reason: str(raw.step.reason),
      owner, reviewerRule, canBeNamed: typeof raw.step.can_be_named === "boolean" ? raw.step.can_be_named : null, nextAction: str(raw.step.next_action),
      role: str(raw.step.role), since: str(raw.step.since), hrNames: str(raw.step.hr_names),
      hrReasons: Array.isArray(raw.step.hr_reasons) ? raw.step.hr_reasons.flatMap((r) => (isObj(r) && str(r.label) ? [str(r.label)!] : [])) : [],
    };
  }

  let advance: LeaveWaitingAdvance | null = null;
  if (raw.advance !== null && raw.advance !== undefined) {
    if (!isObj(raw.advance)) return null;
    const days = num(raw.advance.days);
    const status = raw.advance.status;
    if (days === null || (status !== "requested" && status !== "agreed" && status !== "declined")) return null;
    advance = { days, status, note: str(raw.advance.decision_note) };
  }

  let recoveryException: LeaveWaitingException | null = null;
  if (raw.recovery_exception !== null && raw.recovery_exception !== undefined) {
    if (!isObj(raw.recovery_exception)) return null;
    const x = raw.recovery_exception;
    const status = x.status;
    const recoveryDays = num(x.recovery_days);
    const usualLimit = num(x.usual_limit);
    if (recoveryDays === null || usualLimit === null || (status !== "requested" && status !== "approved" && status !== "declined")) return null;
    recoveryException = { status, reason: str(x.reason) ?? "", recoveryDays, usualLimit, note: str(x.decision_note) };
  }
  let reviews: LeaveSecondReview[] = [];
  if (raw.reviews !== null && raw.reviews !== undefined) {
    if (!Array.isArray(raw.reviews)) return null;
    for (const r of raw.reviews) {
      const parsed = parseSecondReview(r);
      if (!parsed) return null;
      reviews.push(parsed);
    }
  } else reviews = [];
  return { requestId, waiting: raw.waiting, step, advance, recoveryException, reviews };
}

const REVIEW_KINDS: LeaveSecondReviewKind[] = ["probation", "older_than_seven_days", "closed_period", "pl_part_day"];
function parseSecondReview(raw: unknown): LeaveSecondReview | null {
  if (!isObj(raw)) return null;
  const kind = REVIEW_KINDS.find((k) => k === raw.kind);
  const label = str(raw.label);
  const status = raw.status;
  const reviewerRole = raw.reviewer_role;
  if (!kind || !label || (status !== "requested" && status !== "agreed" && status !== "declined") || (reviewerRole !== "hr_admin" && reviewerRole !== "finance")) return null;
  return { kind, label, reviewerRole, status };
}

function basisWords(kind: LeaveSecondReviewKind, basis: unknown): string | null {
  if (!isObj(basis)) return null;
  if (kind === "probation") { const d = str(basis.probation_end_date); return d ? `Probation ends on ${d}.` : null; }
  if (kind === "older_than_seven_days") { const n = num(basis.days_back); return n !== null ? `Sent ${n} days after its first day.` : null; }
  if (kind === "closed_period") {
    const months = reviewMonths(basis);
    if (months && months.length > 0) return `Month${months.length === 1 ? "" : "s"} to review: ${months.map(leaveReviewMonthWords).join(", ")}.`;
    // An answer from before the payroll state was sent with each month: the months alone.
    return Array.isArray(basis.months) && basis.months.every((m) => typeof m === "string") && basis.months.length > 0 ? `Month${basis.months.length === 1 ? "" : "s"}: ${(basis.months as string[]).join(", ")}.` : null;
  }
  return null;
}

/** The reviews the signed-in person may decide (leave_request_reviews_to_decide). `null` when the answer is not the expected list (a failed read, never "nothing waiting"). */
export function parseLeaveSecondReviewsToDecide(raw: unknown): LeaveSecondReviewToDecide[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LeaveSecondReviewToDecide[] = [];
  for (const item of raw) {
    const base = parseSecondReview(isObj(item) ? { ...item, status: "requested" } : item);
    if (!base || !isObj(item)) return null;
    const requestId = str(item.request_id);
    const employeeName = str(item.employee_name);
    const leaveTypeCode = str(item.leave_type_code);
    const startDate = str(item.start_date);
    const endDate = str(item.end_date);
    const totalDays = num(item.total_days);
    if (!requestId || !employeeName || !leaveTypeCode || !startDate || !endDate || totalDays === null || typeof item.can_agree !== "boolean") return null;
    const months = base.kind === "closed_period" ? reviewMonths(item.basis) ?? [] : [];
    const agreed = isObj(item.basis) && Array.isArray(item.basis.agreed_months) ? item.basis.agreed_months.filter((m): m is string => typeof m === "string") : [];
    out.push({ ...base, requestId, canAgree: item.can_agree, employeeName, leaveTypeCode, startDate, endDate, totalDays, basis: basisWords(base.kind, item.basis),
      basisKey: isObj(item.basis) ? str(item.basis.key) : null, months, agreedMonths: agreed });
  }
  return out;
}

/** A list of states keyed by request. `null` when the answer is not the expected list (a failed read, never "nothing waiting"). */
export function parseLeaveWaitingStates(raw: unknown): Map<string, LeaveWaitingState> | null {
  if (!Array.isArray(raw)) return null;
  const out = new Map<string, LeaveWaitingState>();
  for (const item of raw) {
    const s = parseLeaveWaitingState(item);
    if (!s) return null;
    out.set(s.requestId, s);
  }
  return out;
}

export function parseHrWaitingLeaveRequests(raw: unknown): HrWaitingLeaveRequest[] | null {
  if (!Array.isArray(raw)) return null;
  const out: HrWaitingLeaveRequest[] = [];
  for (const item of raw) {
    const base = parseLeaveWaitingState(item);
    if (!base || !isObj(item)) return null;
    const employeeName = str(item.employee_name);
    const leaveTypeCode = str(item.leave_type_code);
    const startDate = str(item.start_date);
    const endDate = str(item.end_date);
    const totalDays = num(item.total_days);
    if (!employeeName || !leaveTypeCode || !startDate || !endDate || totalDays === null || !Array.isArray(item.reviewer_candidates)) return null;
    const reviewerCandidates: ReviewerCandidate[] = [];
    for (const c of item.reviewer_candidates) {
      if (!isObj(c)) return null;
      const employeeId = str(c.employee_id);
      const name = str(c.name);
      if (!employeeId || !name) return null;
      reviewerCandidates.push({ employeeId, name });
    }
    out.push({ ...base, employeeName, leaveTypeCode, startDate, endDate, totalDays, reviewerCandidates });
  }
  return out;
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/**
 * The lines shown under a waiting request's status, for the person who sent it ("requester") or for the person deciding it ("reviewer").
 * Only what is still in the way is said; an ordinary request waiting with its reviewer adds nothing here.
 */
export function leaveWaitingLines(state: LeaveWaitingState, audience: "requester" | "reviewer", { timeZone = "Asia/Dubai", held = false }: { timeZone?: string; held?: boolean } = {}): { text: string; tone: "info" | "warning" }[] {
  if (!state.waiting) return [];
  const lines: { text: string; tone: "info" | "warning" }[] = [];
  // A second review still outstanding is what is next: naming the reviewer as well would read as two people to wait for.
  const reviewFirst = state.reviews.some((r) => r.status === "requested" && r.kind !== "pl_part_day");
  if (state.step?.state === "needs_reassignment") {
    // Round 2 (Q13): who holds the request now, why, and what happens next. The reason often ends with who arranges it; that is said once.
    const why = state.step.reason ? state.step.reason.replace(/\s*An HR Admin of the company can name a reviewer\.\s*$/, "").trim() : "";
    lines.push(state.step.nextAction
      ? { text: `${audience === "requester" ? "Your request is with HR now, not with a reviewer." : "This request is with HR now, not with a reviewer."}${why ? ` ${why}` : ""} ${state.step.nextAction}`, tone: "warning" }
      : { text: `Waiting for reassignment: HR can arrange it.${state.step.reason ? ` ${state.step.reason}` : ""} Your request is kept.`, tone: "warning" });
  } else if (state.step?.state === "with_reviewer" && state.step.owner === "reviewer" && audience === "requester" && !held && !(reviewFirst && !(state.step.hrReasons?.length))) {
    // While the request is held (its note says on whom), nobody is named as next: the reviewer cannot act yet.
    lines.push({ text: state.step.role
      ? `Waiting for ${state.step.reviewerName ?? "a reviewer (name not available)"} · ${state.step.role}${state.step.since ? `, since ${momentDateText(state.step.since, timeZone)}` : ""}.`
      : `Now with ${state.step.reviewerName ?? "its reviewer"}, who decides it.`, tone: "info" });
  }
  // Database update 113: when HR reasons apply, the manager confirms cover first and HR makes one final decision. The separate "HR must agree first" lines do not apply.
  const hrReasons = state.step?.hrReasons ?? [];
  const managerFirst = hrReasons.length > 0;
  if (managerFirst) {
    const why = hrReasons.join("; ");
    const names = state.step?.hrNames ?? "HR (nobody is available yet: HR access must be given in People & Access)";
    lines.push({
      text: state.step?.role === "HR"
        ? audience === "requester" ? `The manager has confirmed cover. HR makes the final decision because: ${why}.` : `Cover is confirmed. One HR decision settles this: ${why}.`
        : audience === "requester" ? `The manager first confirms team cover; then ${names} makes the final decision because: ${why}.` : `Confirm team cover or the absence. This does not approve the leave: HR (${names}) decides afterwards because: ${why}.`,
      tone: "info",
    });
  }
  if (state.advance?.status === "requested" && !managerFirst) {
    lines.push({
      text: audience === "requester"
        ? `Waiting for HR to agree to the advance (${days(state.advance.days)} of advance Annual Leave). Your manager also decides the request.`
        : `Waiting for HR to agree to the advance (${days(state.advance.days)} of advance Annual Leave). It cannot be approved until an HR Admin has agreed.`,
      tone: "info",
    });
  } else if (state.advance?.status === "declined") {
    lines.push({
      text: audience === "requester"
        ? `HR did not agree to the advance${state.advance.note ? `: ${state.advance.note}` : "."} This request cannot be approved as it is. You can cancel it and send a shorter one.`
        : `HR did not agree to the advance${state.advance.note ? `: ${state.advance.note}` : "."} This request cannot be approved. Reject it, or ask the person to cancel and shorten it.`,
      tone: "warning",
    });
  } else if (state.advance?.status === "agreed" && audience === "reviewer") {
    lines.push({ text: `HR agreed to the advance (${days(state.advance.days)}).`, tone: "info" });
  }
  // Remaining corrections (Q11, Q12): what else the request needs before it can be approved. The reviewer alone is not enough.
  for (const r of state.reviews) {
    if (managerFirst && r.reviewerRole === "hr_admin" && r.status === "requested" && r.kind !== "pl_part_day") continue;
    const who = r.reviewerRole === "finance" ? "Finance" : "HR";
    if (r.kind === "pl_part_day" && r.status !== "agreed") {
      lines.push({
        text: audience === "requester"
          ? "This half-day cannot be approved yet. In Poland leave is counted by scheduled hours, and the app has no validated hours for you. Nothing is taken from your balance. Your request is kept for HR; you can cancel it and send whole days instead."
          : "This half-day cannot be approved or charged. In Poland leave is counted by scheduled hours, and the app has no validated hours for this person. The request is kept for HR.",
        tone: "warning",
      });
    } else if (r.status === "requested") {
      lines.push({
        text: audience === "requester"
          // Leave QA: who acts next, first; the reason after it. Nothing here asks the reader to know a payroll rule.
          ? `Next: ${who} must agree before ${state.step?.reviewerName ?? "your reviewer"} can approve this (${r.label}). There is nothing you need to do.`
          : `Next: ${who} must agree before you can approve this (${r.label}). You can still reject it.`,
        tone: "info",
      });
    } else if (r.status === "declined") {
      lines.push({
        text: audience === "requester"
          ? `${who} did not agree (${r.label}). This request cannot be approved as it is. ${who} can tell you why; you can cancel it.`
          : `${who} did not agree (${r.label}). This request cannot be approved. Reject it, or ask the person to cancel it.`,
        tone: "warning",
      });
    } else if (audience === "reviewer") {
      lines.push({ text: `${who} agreed (${r.label}).`, tone: "info" });
    }
  }
  const x = state.recoveryException;
  if (x?.status === "requested" && !managerFirst) {
    lines.push({
      text: audience === "requester"
        ? `Waiting for HR to decide the Recovery Leave exception (${days(x.recoveryDays)} in this break; the usual limit is ${days(x.usualLimit)}).`
        : `Waiting for HR to decide the Recovery Leave exception (${days(x.recoveryDays)} in this break; the usual limit is ${days(x.usualLimit)}). It cannot be approved until an HR Admin has decided. Reason given: ${x.reason || "none recorded"}`,
      tone: "info",
    });
  } else if (x?.status === "declined") {
    lines.push({
      text: audience === "requester"
        ? `HR declined the Recovery Leave exception${x.note ? `: ${x.note}` : "."} This request cannot be approved as it is. You can cancel it and send a shorter one.`
        : `HR declined the Recovery Leave exception${x.note ? `: ${x.note}` : "."} This request cannot be approved. Reject it, or ask the person to cancel and shorten it.`,
      tone: "warning",
    });
  } else if (x?.status === "approved" && audience === "reviewer") {
    lines.push({ text: `HR approved a Recovery Leave exception for this request (${days(x.recoveryDays)}; the usual limit is ${days(x.usualLimit)}).`, tone: "info" });
  }
  return lines;
}

export type ExecutiveLeaveRoute = { kind: "auto" } | { kind: "person"; name: string | null } | { kind: "needs_reviewer" };

/** `undefined` = the answer could not be understood (a failed read); `null` = the person is not a CEO or CTO of their company (the ordinary route applies). */
export function parseExecutiveLeaveRoute(raw: unknown): ExecutiveLeaveRoute | null | undefined {
  if (raw === null) return null;
  if (!isObj(raw)) return undefined;
  if (raw.kind === "auto") return { kind: "auto" };
  if (raw.kind === "needs_reviewer") return { kind: "needs_reviewer" };
  if (raw.kind === "person") return { kind: "person", name: str(raw.name) };
  return undefined;
}
