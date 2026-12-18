/**
 * Pure helpers for the attendance register's "Resolve" cue on an old open session, the finish-time check, the later-dates shortcut and the
 * work-on-approved-leave review cue. No database access here: every input is a value the register already has (or reads once, in one batch).
 */

/** A session still open this long is shown with a Resolve cue. A shift that started yesterday evening and is still running overnight stays compact. */
export const OPEN_CUE_AFTER_HOURS = 16;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function localParts(iso: string, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour"), mi: get("minute") };
}

/** "14 Dec, 9 AM" / "14 Dec, 9:30 AM", in the EMPLOYEE'S own time zone. */
export function formatSince(iso: string, timeZone: string): string {
  const p = localParts(iso, timeZone);
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  const minutes = p.mi === 0 ? "" : `:${String(p.mi).padStart(2, "0")}`;
  return `${p.d} ${MONTHS[p.mo - 1]}, ${h12}${minutes} ${p.h < 12 ? "AM" : "PM"}`;
}

/** "4d 2h", "4d", "18h 5m". Whole minutes, rounded down; never negative. */
export function formatOpenFor(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(totalMinutes / 1440);
  const h = Math.floor((totalMinutes % 1440) / 60);
  const m = totalMinutes % 60;
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

export interface OpenSessionCue {
  /** "Since 14 Dec, 9 AM" */
  since: string;
  /** "Open 4d 2h" */
  open: string;
  elapsedMs: number;
}

/**
 * The register's cue for a session that has been open a long time. Computed ONLY from the session's clock-in and the supplied "now": it does not read
 * the work mode, the date filter, a Recovery Leave window or the live clock widget. Returns null for an ordinary (shorter) open session.
 */
export function openSessionCue(clockInIso: string | null, nowIso: string, timeZone: string): OpenSessionCue | null {
  if (!clockInIso) return null;
  const elapsedMs = Date.parse(nowIso) - Date.parse(clockInIso);
  if (!Number.isFinite(elapsedMs) || elapsedMs < OPEN_CUE_AFTER_HOURS * 3_600_000) return null;
  return { since: `Since ${formatSince(clockInIso, timeZone)}`, open: `Open ${formatOpenFor(elapsedMs)}`, elapsedMs };
}

/** The local calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localDateOf(iso: string, timeZone: string): string {
  const p = localParts(iso, timeZone);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

export function addDaysToDate(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export const FORGOT_CLOCK_OUT_REASON = "Forgot to clock out";

export interface FinishCheck {
  ok: boolean;
  /** Plain-language reason the finish cannot be saved yet; null when ok. */
  message: string | null;
  /** The recorded duration the finish would give, shown before saving. */
  durationMs: number | null;
}

/** Client-side check of a finish time before it is sent. The database still decides (a future time, an overlap, an already-closed session). */
export function checkFinish(input: { clockInIso: string; finishUtcIso: string | null; finishTyped: boolean; nowIso: string }): FinishCheck {
  if (!input.finishTyped) return { ok: false, message: "Enter the actual finish time.", durationMs: null };
  if (!input.finishUtcIso) return { ok: false, message: "That time does not exist in this time zone (a daylight-saving gap). Pick another time.", durationMs: null };
  const finish = Date.parse(input.finishUtcIso);
  const durationMs = finish - Date.parse(input.clockInIso);
  if (durationMs <= 0) return { ok: false, message: "The finish must be after the clock-in.", durationMs };
  if (finish > Date.parse(input.nowIso)) return { ok: false, message: "The finish cannot be in the future.", durationMs };
  return { ok: true, message: null, durationMs };
}

/** What a failed close says, in words: a session that was already closed or replaced is never silently re-targeted. */
export function closeErrorMessage(raw: string): string {
  if (/open attendance session not found/i.test(raw)) {
    return "This session is no longer open. It was already closed (or changed) by someone else. Nothing was saved. Refresh the register to see its current state.";
  }
  return raw;
}

export interface CoverageInput {
  /** First date to consider (the day after the closed session finished), local, YYYY-MM-DD. */
  from: string;
  /** Last date to consider (the day before the employee's local "today"), local, YYYY-MM-DD. */
  to: string;
  /** Dates that already carry recorded work: every local date from a segment's start to its end. */
  workDates: ReadonlySet<string>;
  /** Dates with any attendance record (present, leave, absent, partial: anything HR or the clock already recorded). */
  recordDates: ReadonlySet<string>;
  /** Approved leave ranges, inclusive. */
  leave: readonly { start: string; end: string }[];
  /** Weekly rest days and public holidays: nothing is expected, so none is offered. */
  isRestDay: (date: string) => boolean;
  /** The most dates offered. */
  max?: number;
}

/**
 * Dates after a closed old session that carry no work, no record and no approved leave and were working days, so HR MAY add genuine missing
 * attendance there through the existing form. Nothing is ever recorded by this: it only lists dates. Never includes today or a future date.
 */
export function uncoveredDates(i: CoverageInput): { dates: string[]; truncated: boolean } {
  const max = i.max ?? 14;
  const out: string[] = [];
  let truncated = false;
  for (let d = i.from; d <= i.to; d = addDaysToDate(d, 1)) {
    if (i.workDates.has(d) || i.recordDates.has(d)) continue;
    if (i.leave.some((l) => l.start <= d && d <= l.end)) continue;
    if (i.isRestDay(d)) continue;
    if (out.length >= max) { truncated = true; break; }
    out.push(d);
  }
  return { dates: out, truncated };
}

export interface LeaveRequestFact { leaveTypeCode: string; startDate: string; endDate: string; halfDayStart: boolean; halfDayEnd: boolean }
export interface LeaveWorkOverlap { leaveTypeCode: "annual" | "recovery"; label: string }

const OVERLAP_LABELS: Record<string, string> = { annual: "Annual Leave", recovery: "Recovery Leave" };

/**
 * The review cue for recorded work on a date that is a FULL approved Annual or Recovery Leave day. A half day (the leave's start or end date marked half)
 * is legitimate work and is never flagged, and any other leave type is out of scope. One result per employee and date, never one per segment.
 */
export function leaveWorkOverlap(date: string, recordedSeconds: number, requests: readonly LeaveRequestFact[]): LeaveWorkOverlap | null {
  if (!(recordedSeconds > 0)) return null;
  for (const code of ["annual", "recovery"] as const) {
    const fullDay = requests.some((r) => r.leaveTypeCode === code && r.startDate <= date && date <= r.endDate && !((date === r.startDate && r.halfDayStart) || (date === r.endDate && r.halfDayEnd)));
    if (fullDay) return { leaveTypeCode: code, label: OVERLAP_LABELS[code]! };
  }
  return null;
}
