/**
 * HR Batch 1 round 2 (owner answer 14): cancelling or changing APPROVED leave. Everything here comes from the database reads
 * my_leave_change_states / leave_request_change_state / leave_changes_to_act_on. A value that cannot be parsed is `null` (the screen then
 * says it could not load); nothing is assumed, and no figure is worked out in the browser.
 */

export type LeaveChangeKind = "cancel" | "amend" | "return_unused";
export type LeaveChangeStatus = "waiting_manager" | "waiting_hr" | "applied" | "rejected" | "withdrawn";

export interface LeaveChange {
  id: string;
  requestId: string;
  kind: LeaveChangeKind;
  status: LeaveChangeStatus;
  reason: string | null;
  originalStartDate: string;
  originalEndDate: string;
  originalDays: number;
  chargedBefore: number;
  newStartDate: string | null;
  newEndDate: string | null;
  newDays: number | null;
  unusedDays: number | null;
  /** What approving it would return, and what would stay charged. */
  daysToReturn: number;
  chargeAfter: number;
  /** Set once it has been applied. */
  daysReturned: number | null;
  remainingCharge: number | null;
  approvalId: string | null;
  approverName: string | null;
  needsManager: boolean;
  managerNote: string | null;
  managerName: string | null;
}

export interface LeaveChangeReturn { date: string; days: number; source: string }

export interface LeaveChangeState {
  requestId: string;
  employeeId: string;
  status: string;
  leaveTypeCode: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  started: boolean;
  originalDays: number;
  chargedDays: number;
  returnedDays: number;
  remainingCharge: number;
  returns: LeaveChangeReturn[];
  canWithdrawNow: boolean;
  canAskCancel: boolean;
  canAskChange: boolean;
  canAskReturn: boolean;
  openChange: LeaveChange | null;
  history: LeaveChange[];
}

export interface LeaveChangeToDecide { change: LeaveChange; employeeName: string; leaveTypeCode: string; state: LeaveChangeState }
export interface LeaveChangeForHr extends LeaveChangeToDecide { needs: "hr_reconciliation" | "no_manager" | "reviewer_cannot_act" }
export interface LeaveChangesToActOn { toDecide: LeaveChangeToDecide[]; forHr: LeaveChangeForHr[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const KINDS: LeaveChangeKind[] = ["cancel", "amend", "return_unused"];
const STATUSES: LeaveChangeStatus[] = ["waiting_manager", "waiting_hr", "applied", "rejected", "withdrawn"];

export function parseLeaveChange(raw: unknown): LeaveChange | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id);
  const requestId = str(raw.leave_request_id);
  const kind = KINDS.find((k) => k === raw.kind);
  const status = STATUSES.find((s) => s === raw.status);
  const originalStartDate = str(raw.original_start_date);
  const originalEndDate = str(raw.original_end_date);
  const originalDays = num(raw.original_days);
  const chargedBefore = num(raw.charged_before);
  const daysToReturn = num(raw.days_to_return);
  const chargeAfter = num(raw.charge_after);
  if (!id || !requestId || !kind || !status || !originalStartDate || !originalEndDate || originalDays === null || chargedBefore === null || daysToReturn === null || chargeAfter === null) return null;
  if (typeof raw.needs_manager !== "boolean") return null;
  return {
    id, requestId, kind, status, reason: str(raw.reason), originalStartDate, originalEndDate, originalDays, chargedBefore,
    newStartDate: str(raw.new_start_date), newEndDate: str(raw.new_end_date), newDays: num(raw.new_days), unusedDays: num(raw.unused_days),
    daysToReturn, chargeAfter, daysReturned: num(raw.days_returned), remainingCharge: num(raw.remaining_charge),
    approvalId: str(raw.approval_id), approverName: str(raw.approver_name), needsManager: raw.needs_manager,
    managerNote: str(raw.manager_note), managerName: str(raw.manager_name),
  };
}

export function parseLeaveChangeState(raw: unknown): LeaveChangeState | null {
  if (!isObj(raw)) return null;
  const requestId = str(raw.request_id);
  const employeeId = str(raw.employee_id);
  const status = str(raw.status);
  const leaveTypeCode = str(raw.leave_type_code);
  const startDate = str(raw.start_date);
  const endDate = str(raw.end_date);
  const totalDays = num(raw.total_days);
  const originalDays = num(raw.original_days);
  const chargedDays = num(raw.charged_days);
  const returnedDays = num(raw.returned_days);
  const remainingCharge = num(raw.remaining_charge);
  if (!requestId || !employeeId || !status || !leaveTypeCode || !startDate || !endDate || totalDays === null || originalDays === null || chargedDays === null || returnedDays === null || remainingCharge === null) return null;
  const flags = [raw.started, raw.can_withdraw_now, raw.can_ask_cancel, raw.can_ask_change, raw.can_ask_return];
  if (flags.some((f) => typeof f !== "boolean")) return null;
  if (!Array.isArray(raw.returns) || !Array.isArray(raw.history)) return null;
  const returns: LeaveChangeReturn[] = [];
  for (const r of raw.returns) {
    if (!isObj(r)) return null;
    const date = str(r.date);
    const days = num(r.days);
    const source = str(r.source);
    if (!date || days === null || !source) return null;
    returns.push({ date, days, source });
  }
  const history: LeaveChange[] = [];
  for (const h of raw.history) {
    const c = parseLeaveChange(h);
    if (!c) return null;
    history.push(c);
  }
  let openChange: LeaveChange | null = null;
  if (raw.open_change !== null && raw.open_change !== undefined) {
    openChange = parseLeaveChange(raw.open_change);
    if (!openChange) return null;
  }
  return {
    requestId, employeeId, status, leaveTypeCode, startDate, endDate, totalDays, started: raw.started as boolean, originalDays, chargedDays, returnedDays, remainingCharge, returns,
    canWithdrawNow: raw.can_withdraw_now as boolean, canAskCancel: raw.can_ask_cancel as boolean, canAskChange: raw.can_ask_change as boolean, canAskReturn: raw.can_ask_return as boolean,
    openChange, history,
  };
}

/** The My Leave read: one state per request, by request id. `null` when any part of it cannot be read. */
export function parseLeaveChangeStates(raw: unknown): Map<string, LeaveChangeState> | null {
  if (!Array.isArray(raw)) return null;
  const out = new Map<string, LeaveChangeState>();
  for (const item of raw) {
    const s = parseLeaveChangeState(item);
    if (!s) return null;
    out.set(s.requestId, s);
  }
  return out;
}

function parseToDecide(raw: unknown): LeaveChangeToDecide | null {
  if (!isObj(raw)) return null;
  const change = parseLeaveChange(raw.change);
  const state = parseLeaveChangeState(raw.state);
  const employeeName = str(raw.employee_name);
  const leaveTypeCode = str(raw.leave_type_code);
  if (!change || !state || !employeeName || !leaveTypeCode) return null;
  return { change, state, employeeName, leaveTypeCode };
}

export function parseLeaveChangesToActOn(raw: unknown): LeaveChangesToActOn | null {
  if (!isObj(raw) || !Array.isArray(raw.to_decide) || !Array.isArray(raw.for_hr)) return null;
  const toDecide: LeaveChangeToDecide[] = [];
  for (const item of raw.to_decide) {
    const row = parseToDecide(item);
    if (!row) return null;
    toDecide.push(row);
  }
  const forHr: LeaveChangeForHr[] = [];
  for (const item of raw.for_hr) {
    const row = parseToDecide(item);
    const needs = isObj(item) ? (["hr_reconciliation", "no_manager", "reviewer_cannot_act"] as const).find((n) => n === item.needs) : undefined;
    if (!row || !needs) return null;
    forHr.push({ ...row, needs });
  }
  return { toDecide, forHr };
}

export const dayCount = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const range = (a: string, b: string) => (a === b ? a : `${a} to ${b}`);

/** "Booked 3 days · 0.5 day returned · 2.5 days still charged": the three figures the employee and the manager both read. */
export function leaveChargeLine(s: Pick<LeaveChangeState, "originalDays" | "returnedDays" | "remainingCharge">): string {
  return `Booked ${dayCount(s.originalDays)} · ${dayCount(s.returnedDays)} returned · ${dayCount(s.remainingCharge)} still charged`;
}

/** What was asked, in one sentence. */
export function leaveChangeAsk(c: LeaveChange): string {
  if (c.kind === "cancel") return `Cancel this leave (${range(c.originalStartDate, c.originalEndDate)}).`;
  if (c.kind === "amend") return `Change the dates from ${range(c.originalStartDate, c.originalEndDate)} to ${range(c.newStartDate ?? "?", c.newEndDate ?? "?")}${c.newDays !== null ? ` (${dayCount(c.newDays)})` : ""}.`;
  return `Return ${c.unusedDays ?? 0} unused day${c.unusedDays === 1 ? "" : "s"} of this leave.`;
}

/** What approving it does to the balance. For unused days nothing is returned by the manager: HR checks it first. */
export function leaveChangeEffect(c: LeaveChange): string {
  if (c.kind === "return_unused") {
    return `If the manager confirms, HR checks it and then returns up to ${dayCount(c.daysToReturn)}. ${dayCount(c.chargeAfter)} would stay charged. Nothing is returned until HR has checked it.`;
  }
  const stay = `${dayCount(c.chargeAfter)} ${c.chargeAfter === 1 ? "stays" : "stay"} charged`;
  if (c.daysToReturn === 0) return `If approved, no days are returned: ${stay}.`;
  return `If approved, ${dayCount(c.daysToReturn)} ${c.daysToReturn === 1 ? "comes" : "come"} back once and ${stay}.`;
}

/** Where a waiting change stands, for the employee ("requester") or for someone else looking at it. */
export function leaveChangeWaitingLine(c: LeaveChange, viewer: "requester" | "other"): { text: string; tone: "info" | "warning" } | null {
  const keep = viewer === "requester" ? "Your leave stays booked and charged as it is until then." : "The leave stays booked and charged as it is until then.";
  if (c.status === "waiting_manager") {
    if (c.needsManager || !c.approverName) {
      return { text: `Nobody can decide this yet: no active manager is assigned. HR has been shown this. ${keep}`, tone: "warning" };
    }
    return { text: `Waiting for ${c.approverName} to decide. ${keep}`, tone: "info" };
  }
  if (c.status === "waiting_hr") {
    return { text: `${c.managerName ?? "The manager"} confirmed ${dayCount(c.unusedDays ?? 0)} as not taken. HR is checking it; the days come back when a second HR Admin approves. Nothing has been returned yet.`, tone: "info" };
  }
  return null;
}

/** One line for a change that is closed, for the history under the request. */
export function leaveChangeOutcome(c: LeaveChange): string | null {
  const what = c.kind === "cancel" ? "Cancellation" : c.kind === "amend" ? "Change of dates" : "Return of unused days";
  if (c.status === "applied") {
    return `${what} approved${c.managerName ? ` by ${c.managerName}` : ""}: ${dayCount(c.daysReturned ?? 0)} returned, ${dayCount(c.remainingCharge ?? 0)} still charged.`;
  }
  if (c.status === "rejected") return `${what} not approved${c.managerName ? ` by ${c.managerName}` : ""}${c.managerNote ? `: ${c.managerNote}` : "."} The leave was kept exactly as it was.`;
  if (c.status === "withdrawn") return `${what} withdrawn before it was decided. The leave was kept exactly as it was.`;
  return null;
}

/**
 * The refusals of these database functions are written for staff and are shown as they are. Anything else (a lost connection, an
 * unexpected database error) is never echoed: the fallback says nothing was changed.
 */
export function mapLeaveChangeError(error: { message?: string | null; code?: string | null } | null | undefined, fallback: string): string {
  const message = error?.message ?? "";
  const code = error?.code ?? "";
  const raw = /^permission denied|violates|duplicate key|syntax error|does not exist|deadlock|could not serialize/i.test(message);
  if (message && !raw && ["P0001", "23514", "23505", "42501", "22023"].includes(code)) return message;
  if (code === "40P01" || code === "40001") return "Someone else changed this at the same moment. Refresh the page and look again before trying once more. Nothing was changed by this attempt.";
  return fallback;
}
