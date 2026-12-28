// HR Batch 1 (owner answers Q01, Q12, Q28; audit LEAVE-07, LEAVE-12): what the person sees BEFORE sending a leave request, and what the approver sees on it.
// The figures come from the database (leave_request_preview, leave_request_impact). This module only reads them defensively and puts them in words.
// A figure that could not be read is `null` and is said to be unknown: never shown as zero.

export interface LeavePosition {
  kind: "annual" | "recovery" | "none";
  days: number | null;
  available: number | null;
  pending: number | null;
  booked: number | null;
  projected: number | null;
  /** HR has confirmed this balance. False: the figures are provisional. Null: this leave type keeps no balance. */
  confirmed: boolean | null;
  confirmedThrough: string | null;
  /** Annual only. "stale": HR confirmed it, but the confirmation no longer describes the balance (the reason says why). Null when not reported. */
  confirmationState: "confirmed" | "none" | "stale" | null;
  confirmationReason: string | null;
  shortfall: number | null;
  /** Annual with a confirmed balance only. */
  existingAdvance: number | null;
  advanceNeeded: number | null;
  advanceAfter: number | null;
  advanceLimit: number | null;
  overLimit: boolean | null;
}

export type CalendarGapReason = "none_entered" | "not_confirmed" | "changed";
const gapReason = (v: unknown): CalendarGapReason | null => (v === "none_entered" || v === "not_confirmed" || v === "changed" ? v : null);

export type NextDecider = { kind: "person"; name: string | null } | { kind: "auto" } | { kind: "none"; why: string };

export interface LeaveRequestPreview {
  leaveTypeCode: string;
  localToday: string;
  /** Null when the days cannot be counted yet (see calendarMissingYear). */
  chargeDays: number | null;
  calendarMissingYear: number | null;
  /** Why that year's calendar does not count: nothing entered, entered but not confirmed by HR, or changed after HR confirmed it. */
  calendarMissingReason: CalendarGapReason | null;
  recoveryWorkdaysOnly: boolean;
  returnDate: string | null;
  returnsSameDay: boolean;
  position: LeavePosition | null;
  next: NextDecider | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const isoDate = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

export function parsePosition(raw: unknown): LeavePosition | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const kind = p.kind === "annual" || p.kind === "recovery" || p.kind === "none" ? p.kind : null;
  if (!kind) return null;
  return {
    kind,
    days: num(p.days),
    available: num(p.available),
    pending: num(p.pending),
    booked: num(p.booked),
    projected: num(p.projected),
    confirmed: bool(p.confirmed),
    confirmedThrough: isoDate(p.confirmed_through),
    confirmationState: p.confirmation_state === "confirmed" || p.confirmation_state === "none" || p.confirmation_state === "stale" ? p.confirmation_state : null,
    confirmationReason: typeof p.confirmation_reason === "string" && p.confirmation_reason.trim() ? p.confirmation_reason : null,
    shortfall: num(p.shortfall),
    existingAdvance: num(p.existing_advance),
    advanceNeeded: num(p.advance_needed),
    advanceAfter: num(p.advance_after),
    advanceLimit: num(p.advance_limit),
    overLimit: bool(p.over_limit),
  };
}

/** The preview as the database returns it; null when the shape is not understood (the form then says it could not load). */
export function parseLeaveRequestPreview(raw: unknown): LeaveRequestPreview | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const localToday = isoDate(r.local_today);
  if (typeof r.leave_type_code !== "string" || !localToday) return null;
  const chargeDays = num(r.charge_days);
  const missing = num(r.calendar_missing_year);
  if (chargeDays === null && missing === null) return null;
  const position = r.position === null || r.position === undefined ? null : parsePosition(r.position);
  if (chargeDays !== null && position === null) return null;
  let next: NextDecider | null = null;
  if (r.next && typeof r.next === "object") {
    const n = r.next as Record<string, unknown>;
    if (n.kind === "person") next = { kind: "person", name: typeof n.name === "string" && n.name.trim() ? n.name : null };
    else if (n.kind === "auto") next = { kind: "auto" };
    else if (n.kind === "none") next = { kind: "none", why: typeof n.why === "string" ? n.why : "Nobody can be found to decide your leave. HR Admin can arrange it." };
  }
  return {
    leaveTypeCode: r.leave_type_code,
    localToday,
    chargeDays,
    calendarMissingYear: missing,
    calendarMissingReason: missing === null ? null : gapReason(r.calendar_missing_reason) ?? "none_entered",
    recoveryWorkdaysOnly: r.recovery_workdays_only === true,
    returnDate: isoDate(r.return_date),
    returnsSameDay: r.returns_same_day === true,
    position,
    next,
  };
}

/**
 * Round 2 (Q01): what a decision made NOW would meet. The advance is worked out again from the balance as it is, before anything is taken off.
 *   covered          the balance on record covers the days
 *   balance_unknown  it does not, and HR's confirmation is absent or out of date: kept for HR, nothing is posted
 *   confirmation_needed  it DOES cover the days (no shortfall, no advance), but HR's confirmation of the Annual balance is absent, out of date or held:
 *                    approval and the day deduction are held until HR confirms; the request is kept and earlier reviews stay valid (row 97)
 *   unknown          a state this page does not know (a newer database): held and said as "could not tell", never treated as covered
 *   over_limit       more than the limit would be outstanding
 *   hr_declined      HR declined the advance
 *   consent_needed   the advance is now more than the employee agreed to
 *   hr_needed        the employee agreed; HR has not agreed to that amount
 *   ready            the employee and HR have agreed to at least the amount needed
 */
export type AdvanceRecheckState = "covered" | "balance_unknown" | "confirmation_needed" | "unknown" | "over_limit" | "hr_declined" | "consent_needed" | "hr_needed" | "ready";
export interface AdvanceRecheck {
  state: AdvanceRecheckState;
  days: number | null;
  balance: number | null;
  existingAdvance: number | null;
  advanceNeeded: number | null;
  advanceAfter: number | null;
  advanceLimit: number | null;
  consentedDays: number | null;
  confirmationReason: string | null;
}
const RECHECK_STATES: AdvanceRecheckState[] = ["covered", "balance_unknown", "confirmation_needed", "over_limit", "hr_declined", "consent_needed", "hr_needed", "ready"];

/** Null when there is nothing to recheck (not Annual Leave, or no longer waiting) or the shape is not understood. */
export function parseAdvanceRecheck(raw: unknown): AdvanceRecheck | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  // A state this page does not know is kept as "unknown" (held), never read as "nothing holds this request".
  const known = RECHECK_STATES.find((s) => s === r.state);
  if (!known && (typeof r.state !== "string" || r.state.length === 0 || r.state === "not_applicable" || r.state === "none")) return null;
  const state: AdvanceRecheckState = known ?? "unknown";
  return {
    state, days: num(r.days), balance: num(r.balance), existingAdvance: num(r.existing_advance), advanceNeeded: num(r.advance_needed), advanceAfter: num(r.advance_after),
    advanceLimit: num(r.advance_limit), consentedDays: num(r.consented_days),
    confirmationReason: typeof r.confirmation_reason === "string" && r.confirmation_reason.trim() ? r.confirmation_reason : null,
  };
}

export interface LeaveRequestImpact {
  requestId: string;
  status: string;
  waiting: boolean;
  totalDays: number | null;
  advanceDays: number | null;
  position: LeavePosition;
  /** Present for a waiting Annual Leave request once the database reports it. */
  recheck?: AdvanceRecheck | null;
}

export function parseLeaveRequestImpact(raw: unknown): LeaveRequestImpact | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const position = parsePosition(r.position);
  if (typeof r.request_id !== "string" || typeof r.status !== "string" || !position) return null;
  return { requestId: r.request_id, status: r.status, waiting: r.waiting === true, totalDays: num(r.total_days), advanceDays: num(r.advance_days), position, recheck: parseAdvanceRecheck(r.recheck) };
}

export const dayCount = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const unknown = "not known";
const fig = (n: number | null) => (n === null ? unknown : dayCount(n));

export function formatLongDate(d: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
}

/**
 * The sentence used when the days cannot be counted because the public-holiday calendar of a year does not count yet. Names what is missing and who resolves it.
 * Round 2: a year with some holidays entered is not a checked calendar. It counts only once HR has confirmed it, and again after any later change.
 */
export function calendarMissingMessage(year: number, reason: CalendarGapReason = "none_entered"): string {
  const who = "An HR Admin who manages public holidays does this on the Holidays page";
  if (reason === "not_confirmed") {
    return `The days for these dates cannot be counted yet: holidays are entered for ${year}, but HR has not confirmed that the ${year} calendar is complete, and this kind of leave is counted around public holidays. ${who}; until then choose dates in a year HR has confirmed, or ask HR. Nothing was sent.`;
  }
  if (reason === "changed") {
    return `The days for these dates cannot be counted yet: the ${year} public holiday calendar was changed after HR confirmed it, and HR has not confirmed it again. ${who}; until then choose dates in a year HR has confirmed, or ask HR. Nothing was sent.`;
  }
  return `The days for these dates cannot be counted yet: no public holidays have been entered for ${year}, and this kind of leave is counted around public holidays. HR Admin enters the ${year} holidays in Admin and confirms the calendar; until then choose dates in a year HR has confirmed, or ask HR. Nothing was sent.`;
}

export interface PositionLine { label: string; value: string; testId: string; tone?: "warning" }

/** The balance lines of a request, for the requester (before sending) and for the approver (on the request). */
export function positionLines(p: LeavePosition, opts: { waiting: boolean } = { waiting: true }): PositionLine[] {
  if (p.kind === "none") return [];
  const lines: PositionLine[] = [
    { label: p.kind === "annual" ? "Annual Leave available now" : "Recovery Leave available now", value: fig(p.available), testId: "pos-available" },
    { label: "Waiting for a decision (other requests)", value: fig(p.pending), testId: "pos-pending" },
    { label: "Approved and still to come (already taken off the balance)", value: fig(p.booked), testId: "pos-booked" },
    { label: opts.waiting ? "Left if this request is approved" : "Left now", value: p.projected === null ? unknown : p.projected < 0 ? `${dayCount(-p.projected)} short` : dayCount(p.projected), testId: "pos-projected", ...(p.projected !== null && p.projected < 0 ? { tone: "warning" as const } : {}) },
  ];
  return lines;
}

/** Confirmed or provisional, in one sentence. */
export function confirmationLine(p: LeavePosition): string | null {
  if (p.kind === "none" || p.confirmed === null) return null;
  const name = p.kind === "annual" ? "Annual Leave" : "Recovery Leave";
  if (p.confirmed) return `HR has confirmed this ${name} balance${p.confirmedThrough ? ` through ${formatLongDate(p.confirmedThrough)}` : ""}.`;
  if (p.confirmationState === "stale") {
    return `Provisional: HR's confirmation of this ${name} balance is out of date${p.confirmationReason ? ` (${p.confirmationReason.replace(/\.$/, "")})` : ""}, so these figures may change. You can ask HR to review your balance.`;
  }
  return `Provisional: HR has not confirmed this ${name} balance yet, so these figures may change. You can ask HR to review your balance.`;
}

export type AdvanceState =
  /** No advance is involved (or the balance is not confirmed, so advance figures are not offered). */
  | { kind: "none" }
  /** The request needs advance days within the limit: the person must say so explicitly. */
  | { kind: "needs_confirmation"; needed: number; existing: number; after: number; limit: number; message: string }
  /** The request would pass the limit: refused, with the figures. */
  | { kind: "over_limit"; needed: number; existing: number; after: number; limit: number; allowedMore: number; message: string };

/** Q01: an explicit advance, at most `limit` days outstanding at any one time. Six outstanding leaves at most four more. */
export function advanceState(p: LeavePosition | null): AdvanceState {
  if (!p || p.kind !== "annual" || p.confirmed !== true || p.advanceNeeded === null || p.advanceAfter === null || p.advanceLimit === null) return { kind: "none" };
  const needed = p.advanceNeeded;
  if (needed <= 0) return { kind: "none" };
  const existing = p.existingAdvance ?? 0;
  const limit = p.advanceLimit;
  if (p.overLimit) {
    const allowedMore = Math.max(0, Math.round((limit - existing) * 100) / 100);
    return {
      kind: "over_limit", needed, existing, after: p.advanceAfter, limit, allowedMore,
      message: `This request needs ${dayCount(needed)} of advance Annual Leave (leave taken before it is earned). You already have ${dayCount(existing)} of advance outstanding and the limit is ${dayCount(limit)} at any one time, so at most ${dayCount(allowedMore)} more can be asked for. Shorten the request or speak to HR.`,
    };
  }
  return {
    kind: "needs_confirmation", needed, existing, after: p.advanceAfter, limit,
    message: `This request uses ${dayCount(needed)} more Annual Leave than you have after your existing bookings. You can ask for them as advance leave: ${existing > 0 ? `you already have ${dayCount(existing)} of advance outstanding, and ` : ""}after this request ${dayCount(p.advanceAfter)} would be outstanding (the limit is ${dayCount(limit)} at any one time). Advance leave is kept as a negative balance until you earn it back. It is never turned into unpaid leave or a wage deduction automatically.`,
  };
}

/**
 * Round 2 (Q01): the recheck in words, for the person deciding ("reviewer"), for HR ("hr") and for the person whose leave it is ("requester").
 * Null when nothing holds the request (the balance covers it, or everyone has agreed to the amount now needed).
 */
export function advanceRecheckLine(c: AdvanceRecheck | null | undefined, audience: "reviewer" | "hr" | "requester"): string | null {
  if (!c || c.state === "covered") return null;
  const needed = dayCount(c.advanceNeeded ?? 0);
  const agreed = dayCount(c.consentedDays ?? 0);
  const why = c.confirmationReason ? c.confirmationReason.replace(/\.$/, "") : "HR has not confirmed this balance";
  const mine = audience === "requester";
  switch (c.state) {
    case "confirmation_needed":
      return mine
        ? "Your request is waiting for HR to confirm your Annual Leave balance. The balance on record is provisional. Your request and what you typed are kept; you do not need to send it again."
        : audience === "hr"
          ? "Next: HR confirms this Annual Leave balance, then the reviewer can approve. The balance on record is provisional. Confirm it on the employee's Leave tab, then retry."
          : "Next: HR confirms this Annual Leave balance, then you can approve. The balance on record is provisional.";
    case "unknown":
      return mine
        ? "We could not tell whether your Annual Leave balance covers this request, so it is held. Your request is kept; you do not need to send it again."
        : "Cannot be approved yet: we could not tell whether the balance covers this request, so it is held. Nothing is taken off and the request is kept. Reload the page, or ask HR.";
    case "balance_unknown":
      return mine
        ? `Your Annual Leave balance on record (${fig(c.balance)}) does not cover this request, and the shortfall cannot be worked out yet: ${why}. Your request is kept. HR Admin confirms your balance; you do not need to send it again.`
        : `Cannot be approved yet: the balance on record (${fig(c.balance)}) does not cover this request of ${fig(c.days)}, and the shortfall cannot be known: ${why}. Nothing is taken off and the request is kept. ${audience === "hr" ? "Confirm the Annual Leave balance on the employee's Leave tab." : "An HR Admin of the employee's company confirms the balance on the employee's Leave tab."}`;
    case "over_limit":
      return mine
        ? `This request now needs ${needed} of advance Annual Leave, which would leave ${fig(c.advanceAfter)} outstanding. The limit is ${fig(c.advanceLimit)} at any one time, so it cannot be approved as it is. Cancel it and send a shorter request, or speak to HR.`
        : `Cannot be approved as it is: it would leave ${fig(c.advanceAfter)} of advance Annual Leave outstanding, above the limit of ${fig(c.advanceLimit)}. Reject it, or the employee cancels it and sends a shorter request.`;
    case "hr_declined":
      return mine ? "HR did not agree to advance leave on this request, so it cannot be approved. Cancel it and send a shorter request, or speak to HR." : "HR did not agree to the advance, so this request cannot be approved. Reject it, or the employee cancels it.";
    case "consent_needed":
      return mine
        ? `Your balance changed while this request was waiting. It now needs ${needed} of advance Annual Leave (leave taken before it is earned)${(c.consentedDays ?? 0) > 0 ? `; you agreed to ${agreed} when you sent it` : ""}. Confirm the new figure below, or cancel the request. HR and your approver then decide. It is kept as a negative balance and is never turned into unpaid leave or a wage deduction automatically.`
        : `Cannot be approved yet: the balance changed while this request was waiting. It now needs ${needed} of advance Annual Leave and the employee has agreed to ${agreed}. The employee confirms the new figure on My Leave; then HR agrees; then it can be approved. Nothing is taken off until then.`;
    case "hr_needed":
      return mine
        ? `Waiting for HR to agree to ${needed} of advance Annual Leave. Your approver also decides the request.`
        : audience === "hr"
          ? `The employee has agreed to ${needed} of advance Annual Leave. It cannot be approved until an HR Admin agrees to the advance.`
          : `Advance leave: approving this takes ${needed} before they are earned; ${fig(c.advanceAfter)} would then be outstanding (limit ${fig(c.advanceLimit)}). The employee has agreed to this. It cannot be approved until an HR Admin has agreed.`;
    case "ready":
      return mine ? null : `Advance leave: approving this takes ${needed} before they are earned; ${fig(c.advanceAfter)} would then be outstanding (limit ${fig(c.advanceLimit)}). The employee and HR have agreed to this amount.`;
  }
}

/** Plain words for a refusal by confirm_leave_advance. Its own messages are written for staff; anything else is never echoed raw. */
export function mapConfirmAdvanceError(error: { message?: string | null } | null | undefined): string {
  const m = error?.message ?? "";
  const own = [/^Your Annual Leave balance covers this request now/i, /^The advance cannot be worked out yet/i, /^This request now needs .* advance Annual Leave/i, /^HR did not agree to advance leave/i,
    /^This request needs .* advance Annual Leave now, not /i, /^This request is no longer waiting/i, /^Leave request not found, or it is not yours/i];
  if (own.some((re) => re.test(m))) return m;
  return "Could not save your confirmation. Nothing was changed. Reload the page and try again, or contact HR Admin if the problem continues.";
}

/** What the approver and HR read on a request that carries advance days or leaves the balance short. Null when there is nothing to flag. */
export function impactWarning(i: LeaveRequestImpact): string | null {
  const p = i.position;
  if (p.kind === "none") return null;
  // Round 2: where the database reports the recheck, it is the authority on what a decision made now would meet.
  if (i.waiting && i.recheck && i.recheck.state !== "covered") return advanceRecheckLine(i.recheck, "reviewer");
  if (p.kind === "annual" && p.confirmed === true && i.waiting && (p.advanceNeeded ?? 0) > 0) {
    const limit = p.advanceLimit ?? 0;
    return p.overLimit
      ? `Approving this would leave ${dayCount(p.advanceAfter ?? 0)} of advance Annual Leave outstanding, above the limit of ${dayCount(limit)}. It cannot be approved as it is.`
      : `Advance leave: approving this takes ${dayCount(p.advanceNeeded ?? 0)} before they are earned${(p.existingAdvance ?? 0) > 0 ? ` (${dayCount(p.existingAdvance ?? 0)} already outstanding)` : ""}; ${dayCount(p.advanceAfter ?? 0)} would then be outstanding (limit ${dayCount(limit)}). The employee asked for this as advance leave. HR must also agree to an advance.`;
  }
  if (i.waiting && p.shortfall !== null && p.shortfall > 0) {
    return p.confirmed === false
      ? `The balance is ${dayCount(p.shortfall)} short for this request, and ${p.confirmationState === "stale" ? "HR's confirmation of this balance is out of date" : "HR has not confirmed this balance yet"}, so the figure is provisional.`
      : `The balance is ${dayCount(p.shortfall)} short for this request.`;
  }
  if (!i.waiting && p.kind === "annual" && p.available !== null && p.available < 0) return `${dayCount(-p.available)} of advance Annual Leave are outstanding for this person.`;
  return null;
}

/**
 * Q12: planning reminders, ADVICE ONLY. 3 to 5 days off: 7 days' notice; 6 to 14: 14; 15 or more: 30. Short, same-day and urgent requests are always allowed,
 * so this never blocks and never changes what is sent. Returns null when there is nothing to say.
 */
export function planningNotice(chargeDays: number | null, startDate: string, today: string): string | null {
  if (chargeDays === null || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const wanted = chargeDays >= 15 ? 30 : chargeDays >= 6 ? 14 : chargeDays >= 3 ? 7 : 0;
  if (wanted === 0) return null;
  const given = Math.round((Date.parse(`${startDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (given >= wanted) return null;
  return `Planning reminder: for ${dayCount(chargeDays)} off, ${wanted} days' notice helps your team plan. This request gives ${given < 0 ? "none (it starts in the past)" : given === 0 ? "none (it starts today)" : dayCount(given)}. You can still send it: urgent and short-notice requests are allowed. Adding the reason helps your approver.`;
}

/**
 * Q12: a request for dates that have already begun. "Allow a reasoned correction up to seven calendar days back. HR handles older requests."
 * Never a refusal: up to seven days back the request needs a reason and goes to the approver as usual; further back it also needs a reason, is still
 * recorded, is listed for HR (the HR work list reads the same rule) and, since the remaining corrections, cannot be approved without an HR Admin's
 * agreement (leave_request_reviews, 20270126000600). `today` is the person's own calendar day.
 */
export const PAST_DATE_WINDOW_DAYS = 7;
export type PastDateRule = { kind: "none" } | { kind: "reason_required"; daysBack: number } | { kind: "hr_review"; daysBack: number };

export function pastDateRule(startDate: string, today: string): PastDateRule {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return { kind: "none" };
  const daysBack = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000);
  if (daysBack <= 0) return { kind: "none" };
  return daysBack <= PAST_DATE_WINDOW_DAYS ? { kind: "reason_required", daysBack } : { kind: "hr_review", daysBack };
}

/** What the form says about dates in the past; null when the dates are not in the past. */
export function pastDateNotice(rule: PastDateRule): string | null {
  if (rule.kind === "none") return null;
  if (rule.kind === "reason_required") {
    return `These dates began ${dayCount(rule.daysBack)} ago. A request for dates up to seven days back can be sent as a correction: give the reason below. It goes to your approver as usual.`;
  }
  return `These dates began ${dayCount(rule.daysBack)} ago, which is more than seven days back. It is not refused: give the reason below and send it. It is kept as you sent it and put on HR's work list, because HR handles requests this far back: it needs an HR Admin's agreement as well as your approver's decision. It is not agreed until both have decided.`;
}

/** What the server action answers when a request for past dates comes without a reason. */
export const PAST_DATE_REASON_MISSING = "These dates have already begun, so the request needs a reason. Add the reason, then send it again. Nothing was sent.";

/** The line shown with a waiting request that was sent after its first day, for the approver and for the person; null when it was sent in time. */
export function sentLateLine(startDate: string, sentOn: string): string | null {
  const rule = pastDateRule(startDate, sentOn);
  if (rule.kind === "none") return null;
  return rule.kind === "reason_required"
    ? `Sent ${dayCount(rule.daysBack)} after its first day (a correction within seven days).`
    : `Sent ${dayCount(rule.daysBack)} after its first day, which is more than seven days back: HR handles requests this far back, and it is on HR's work list. It needs an HR Admin's agreement as well as the approver's decision.`;
}

export function nextDeciderText(next: NextDecider | null): { text: string; problem: boolean } {
  if (!next) return { text: "Could not load who decides this request.", problem: true };
  if (next.kind === "person") return { text: `${next.name ?? "Your approver"} decides this request first.`, problem: false };
  if (next.kind === "auto") return { text: "As a CEO or CTO for all companies your own leave needs no approver: it is approved when you send it and recorded in your name.", problem: false };
  // An executive whose request will be kept for HR to name a reviewer can still send it: that is a route, not a problem with the form.
  if (/it is kept, and an HR Admin of your company names a reviewer/.test(next.why)) return { text: next.why, problem: false };
  // Round 2 (Q13): the same holds for anyone whose manager is missing or cannot act. The request is kept for HR, not refused.
  if (/^Nobody can be found to decide your leave/.test(next.why)) return { text: "Nobody can decide your leave yet (no manager is recorded for you, or that person's account is not active). You can still send the request: it is kept, and an HR Admin of your company names a reviewer.", problem: false };
  return { text: next.why, problem: true };
}

/** Plain words for a refusal by submit_leave_request. Its own messages are written for staff and shown as they are; anything else is never echoed raw. */
/** P2: the employee-facing words for an earlier employment period whose Annual Leave is not reconciled (the database refuses the request). */
export const ANNUAL_LEAVE_HOLD_MESSAGE = "HR and Finance need to review your previous leave balance before you can request Annual Leave. Please contact HR.";

export function mapSubmitLeaveError(error: { message?: string | null; code?: string | null } | null | undefined): string {
  const m = error?.message ?? "";
  const own = [
    /^This request needs .* advance Annual Leave/i,
    /^This request uses .* more Annual Leave than you have/i,
    /^The number of leave days/i,
    /^The public holidays for \d{4} have not been entered/i,
    /^The \d{4} public holiday calendar for your country /i,
    /^No approver could be resolved/i,
    /^No approval workflow is configured/i,
    /^The resolved approver .* is you/i,
    /^No active leave policy/i,
    /^Leave can only be requested/i,
    /^This break would include .* Recovery Leave day/i,
    /^Give a reason for the exception\.$/i,
    /^The reason must be 500 characters or fewer\.$/i,
    /^This Recovery credit is on hold /i,
    /^This request needs .* of Recovery Leave and you can use /i,
  ];
  if (own.some((re) => re.test(m))) return m;
  if (/earlier employment period has not been reconciled/i.test(m)) return ANNUAL_LEAVE_HOLD_MESSAGE;
  if (/conflicting key value violates exclusion constraint|overlap/i.test(m)) return "You already have a leave request that overlaps these dates.";
  return "Could not submit the leave request. Nothing was sent. Please try again, or contact HR Admin if the problem continues.";
}
