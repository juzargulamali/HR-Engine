/**
 * The before-and-after of one correction notice, in words, from that notice's own stored values: what an employee is asked to confirm is exactly this
 * revision. Only the employee-safe values are read (status, hours, work mode, clock times, leave days). Nothing here estimates pay.
 */
import { leaveTypeLabel } from "@/lib/leave/type-label";
import { workModeLabel } from "@/lib/recovery/labels";
import type { CorrectionNotice } from "./data";

type Obj = Record<string, unknown>;
const zone = (tz: string | null | undefined) => tz || "UTC";

/** "Tue 3 Mar 2026, 20:00" on the employee's country clock. */
export function localDateTime(iso: unknown, tz: string | null | undefined): string {
  const at = typeof iso === "string" ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "time not available";
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone(tz), weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}
export const localDate = (ymd: unknown): string =>
  typeof ymd === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ymd)
    ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(Date.parse(`${ymd}T00:00:00Z`))
    : "date not available";

const STATUS: Record<string, string> = { present: "Present", partial_day: "Partial day", absent: "Absent", leave: "Leave", not_recorded: "Not recorded", holiday: "Holiday", weekend: "Weekend" };
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const amount = (n: number) => `${Math.round(n * 100) / 100}`;
const days = (n: number) => `${amount(n)} day${Math.abs(n) === 1 ? "" : "s"}`;

function attendanceValue(v: Obj, tz: string | null | undefined): string {
  if (v.removed === true) return "No entry (the entry is removed)";
  if ("clock_in" in v || "clock_out" in v) {
    const from = Date.parse(String(v.clock_in)), to = v.clock_out ? Date.parse(String(v.clock_out)) : NaN;
    const hours = Number.isFinite(from) && Number.isFinite(to) ? ` (${amount((to - from) / 3_600_000)} h)` : "";
    return `In ${localDateTime(v.clock_in, tz)} · Out ${v.clock_out ? localDateTime(v.clock_out, tz) : "not recorded"}${hours}`;
  }
  const status = typeof v.status === "string" ? v.status : null;
  if (status === null || status === "no record") return "No record";
  const hours = num(v.hours);
  const mode = typeof v.work_mode === "string" && v.work_mode ? ` · ${workModeLabel(v.work_mode)}` : "";
  return `${STATUS[status] ?? status} · ${hours === null ? "hours not stated" : `${amount(hours)} h`}${mode}`;
}

export interface Comparison { day: string | null; rows: { before: string; after: string; beforeLabel: string; afterLabel: string }; effects: string[]; state: string }

/** `null` when the notice carries no readable values: the screen then says so instead of showing an empty comparison. */
export function noticeComparison(n: CorrectionNotice): Comparison | null {
  const before = n.old, after = n.new;
  if (!before || !after || Object.keys(after).length === 0) return null;
  const effects: string[] = [];
  let was: string, will: string;
  if (n.kind === "leave_balance") {
    const a = num(before.days), b = num(after.days);
    if (a === null || b === null) return null;
    const type = leaveTypeLabel(String(after.balance ?? before.balance ?? ""));
    was = `${days(a)} of ${type}`;
    will = `${days(b)} of ${type}`;
    effects.push(`Balance effect: ${b - a > 0 ? "+" : ""}${days(b - a)}. ${n.effective ? "Balance after this change" : "Balance if it is applied"}: ${days(b)}.`);
    effects.push("Effect on pay: not calculated here.");
  } else if (n.kind === "exit_date") {
    if (!before.last_day || !after.last_day) return null;
    was = `Last working day ${localDate(before.last_day)}`;
    will = `Last working day ${localDate(after.last_day)}`;
    effects.push("Effect on pay, leave and settlement: not calculated here.");
  } else {
    was = attendanceValue(before, n.time_zone);
    will = attendanceValue(after, n.time_zone);
    if (!/no pay or days are affected/i.test(n.effect)) effects.push("Effect on pay and Recovery days: not calculated here.");
  }
  const state = n.superseded ? "An earlier version. A newer one has replaced it."
    : n.effective ? "In effect."
      : n.status === "upheld" ? "Not applied: the concern was upheld."
        : "Pending: not applied. Your record, pay and days are unchanged until it is applied.";
  return {
    day: n.kind === "attendance" && n.work_date ? localDate(n.work_date) : null,
    rows: { before: was, after: will, beforeLabel: n.effective ? "Before" : "Now", afterLabel: n.effective ? "After" : "Proposed" },
    effects,
    state: n.mine ? state : state.replace("Your record", "The record"),
  };
}
