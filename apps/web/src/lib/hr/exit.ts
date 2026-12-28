import { EXIT_LEAVE_SENTENCE } from "./exitLeave";
/**
 * Pure helpers for ending employment, correcting a recorded last day and rehire (HR Batch 1, row 93). No reads and no writes here: the database functions of migration
 * 20270126000500 decide everything; these turn their answers into the words the profile, the Alerts queue and the forms share.
 */

export interface ExitRecord {
  id: string;
  employee_id: string;
  last_day: string;
  access_cutoff_at: string;
  time_zone: string;
  reason?: string | null;
  status: "scheduled" | "effective" | "cancelled";
  effect_applied_at: string | null;
  forfeited_recovery_days: number | null;
  access_applied_at: string | null;
  access_outcome: "deactivated" | "no_account" | "already_inactive" | null;
  access_blocker: string | null;
  closed_by_rehire_at?: string | null;
}

export interface LeaveLine { id: string; leave_type_code: string; start_date: string; end_date: string; total_days: number; status: string }

export interface ExitImpact {
  employee: { id: string; status: string; hire_date: string; termination_date: string | null; country_code: string };
  time_zone: string;
  local_today: string;
  last_day: string;
  takes_effect_on: string;
  takes_effect_now: boolean;
  default_access_cutoff_at: string;
  open_exit: ExitRecord | null;
  recovery_days_to_forfeit: number;
  annual_leave_balance: number;
  leave_after_last_day: LeaveLine[];
  assets_outstanding: { asset_tag: string; category: string; issued_date: string | null }[];
  /** Equipment issued through Inventory that is in this person's custody; null when Inventory is not installed. */
  equipment_held: number | null;
  account: { linked: boolean; status?: string; active?: boolean };
  access_blockers: string[];
  roles: { role: string; company: string | null }[];
  pending_approvals: number;
  direct_reports: number;
  scheduled_changes: number;
}

export interface CorrectionImpact {
  current_last_day: string | null;
  proposed_last_day: string | null;
  difference_days: number | null;
  local_today: string;
  hire_date: string;
  country_code: string;
  recovery_forfeited_days: number | null;
  leave_in_changed_days: LeaveLine[];
  poland_true_up_recorded_for: string | null;
  pending: { id: string; proposed_last_day: string; prepared_at: string } | null;
  eligible_reviewers: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The database's impact answer, or null when it is not the shape this screen can show (then the screen says it could not load; it never shows an empty impact). */
export function parseExitImpact(data: unknown): ExitImpact | null {
  if (!isObject(data) || !isObject(data.employee) || typeof data.last_day !== "string" || typeof data.time_zone !== "string" || typeof data.default_access_cutoff_at !== "string") return null;
  if (!Array.isArray(data.leave_after_last_day) || !Array.isArray(data.assets_outstanding) || !Array.isArray(data.roles) || !Array.isArray(data.access_blockers) || !isObject(data.account)) return null;
  if (typeof data.recovery_days_to_forfeit !== "number" || typeof data.annual_leave_balance !== "number") return null;
  return data as unknown as ExitImpact;
}

export function parseCorrectionImpact(data: unknown): CorrectionImpact | null {
  if (!isObject(data) || typeof data.local_today !== "string" || !Array.isArray(data.leave_in_changed_days) || typeof data.eligible_reviewers !== "number") return null;
  return data as unknown as CorrectionImpact;
}

export const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const ZONE_NAMES: Record<string, string> = { "Asia/Dubai": "UAE time", "Asia/Riyadh": "Saudi Arabia time", "Europe/Warsaw": "Poland time" };
/** "UAE time": the words a person reads next to a clock time. An unknown zone is shown by its own name rather than guessed. */
export const zoneLabel = (timeZone: string) => ZONE_NAMES[timeZone] ?? timeZone;

/** "31 Jan 2027, 23:30 (UAE time)": an instant, in the company's own time zone. */
export function formatInZone(iso: string, timeZone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an unreadable time";
  const text = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${text} (${zoneLabel(timeZone)})`;
}

/** The calendar date and clock time of an instant in a zone, as the values of a date and a time input. */
export function zonedParts(iso: string, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/**
 * A date and clock time typed for a zone, as an instant (ISO, UTC). Null when either part is not a real date or time. Worked out from the zone's own offset at that moment (checked
 * twice, so the hour around a clock change resolves to the later offset rather than drifting by an hour).
 */
export function wallTimeToInstant(date: string, time: string, timeZone: string): string | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const tm = /^(\d{2}):(\d{2})$/.exec(time);
  if (!dm || !tm) return null;
  const [y, mo, d, h, mi] = [Number(dm[1]), Number(dm[2]), Number(dm[3]), Number(tm[1]), Number(tm[2])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(wall).getUTCDate() !== d) return null; // 31 February and the like
  const offsetAt = (instant: number) => {
    const p = zonedParts(new Date(instant).toISOString(), timeZone);
    return Date.parse(`${p.date}T${p.time}:00Z`) - instant;
  };
  let instant = wall - offsetAt(wall);
  instant = wall - offsetAt(instant);
  return new Date(instant).toISOString();
}

export interface ExitTiming {
  /** The exit effect (status, last day, Recovery forfeiture) is due by the employee's calendar and has not been applied. */
  effectDue: boolean;
  /** The access cutoff time has passed and the account has not been dealt with (includes "could not be removed"). */
  accessDue: boolean;
  /** The account could not be deactivated when the cutoff was reached; the reason is on the record. */
  accessBlocked: boolean;
  /** Whole days since the exit should have taken effect (0 on the first day); null when not due. */
  daysLate: number | null;
}

/** What is outstanding on an exit record, from its own fields (never from a status a missed run did not write). `today` is the employee's calendar day; `now` an instant. */
export function exitTiming(x: Pick<ExitRecord, "status" | "last_day" | "access_cutoff_at" | "access_applied_at" | "access_blocker" | "closed_by_rehire_at">, today: string, now: string): ExitTiming {
  const open = x.status !== "cancelled" && !x.closed_by_rehire_at;
  const effectDue = open && x.status === "scheduled" && today > x.last_day;
  const accessDue = open && !x.access_applied_at && Date.parse(x.access_cutoff_at) <= Date.parse(now);
  const daysLate = effectDue ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${x.last_day}T00:00:00Z`)) / 86_400_000) - 1 : null;
  return { effectDue, accessDue, accessBlocked: accessDue && !!x.access_blocker, daysLate };
}

const LEAVE_STATUS: Record<string, string> = { approved: "approved", submitted: "waiting for approval", pending_approval: "waiting for approval" };
const leaveName = (code: string) => (code === "annual" ? "Annual Leave" : code === "recovery" ? "Recovery Leave" : `${code.replace(/_/g, " ")} leave`);
export const leaveLine = (l: LeaveLine) => `${leaveName(l.leave_type_code)}, ${longDate(l.start_date)} to ${longDate(l.end_date)} (${plural(Number(l.total_days), "day")}, ${LEAVE_STATUS[l.status] ?? l.status})`;

export interface ImpactLine { key: string; text: string; tone: "info" | "warning" }

/**
 * The impact of ending employment, as the sentences shown before HR confirms. Every line states a fact the database returned; a count the database could not give is said to be
 * unavailable (never shown as none).
 */
export function exitImpactLines(i: ExitImpact, cutoffIso: string | null): ImpactLine[] {
  const out: ImpactLine[] = [];
  const cutoff = cutoffIso ?? i.default_access_cutoff_at;
  out.push(i.takes_effect_now
    ? { key: "when", tone: "warning", text: `The last day (${longDate(i.last_day)}) has already passed, so employment ends as soon as you confirm.` }
    : { key: "when", tone: "info", text: `Employment continues until the end of ${longDate(i.last_day)}. Nothing changes before ${longDate(i.takes_effect_on)} (${zoneLabel(i.time_zone)}): status, leave and pay stay as they are.` });
  if (!i.account.linked) out.push({ key: "access", tone: "info", text: "No sign-in account is linked to this person, so there is no access to end." });
  else if (i.access_blockers.length > 0) out.push({ key: "access", tone: "warning", text: `Access is due to end on ${formatInZone(cutoff, i.time_zone)}, but the account cannot be deactivated yet: ${i.access_blockers[0]}. A System Administrator must resolve this first.` });
  else out.push({ key: "access", tone: Date.parse(cutoff) <= Date.now() ? "warning" : "info", text: Date.parse(cutoff) <= Date.now() ? `Access ends as soon as you confirm (the cutoff, ${formatInZone(cutoff, i.time_zone)}, has passed).` : `Access to the system ends on ${formatInZone(cutoff, i.time_zone)}.` });
  out.push(i.recovery_days_to_forfeit > 0
    ? { key: "recovery", tone: "warning", text: `${plural(i.recovery_days_to_forfeit, "day")} of unused Recovery Leave will be forfeited when employment ends. This cannot be undone.` }
    : { key: "recovery", tone: "info", text: "No unused Recovery Leave to forfeit." });
  out.push({ key: "annual", tone: "info", text: `Annual Leave balance today: ${plural(i.annual_leave_balance, "day")}. It is not changed here; it is settled in the final settlement.` });
  if (i.leave_after_last_day.length > 0) out.push({ key: "leave", tone: "warning", text: `${plural(i.leave_after_last_day.length, "leave request")} run past the last day and are not cancelled automatically: ${i.leave_after_last_day.map(leaveLine).join("; ")}. Review them on the Leave tab.${i.leave_after_last_day.some((l) => l.leave_type_code === "annual") ? ` ${EXIT_LEAVE_SENTENCE}` : ""}` });
  if (i.assets_outstanding.length > 0) out.push({ key: "assets", tone: "warning", text: `${plural(i.assets_outstanding.length, "item")} from the asset register still to return: ${i.assets_outstanding.map((a) => `${a.asset_tag} (${a.category})`).join(", ")}.` });
  if (i.equipment_held === null) out.push({ key: "equipment", tone: "info", text: "Equipment issued through Inventory could not be counted here. Check the Assets tab." });
  else if (i.equipment_held > 0) out.push({ key: "equipment", tone: "warning", text: `${plural(i.equipment_held, "piece")} of equipment issued through Inventory in this person's custody. See the Assets tab.` });
  if (i.assets_outstanding.length === 0 && i.equipment_held === 0) out.push({ key: "assets", tone: "info", text: "Nothing outstanding in the asset register or in Inventory custody." });
  if (i.roles.length > 0) out.push({ key: "roles", tone: "warning", text: `Roles still held: ${i.roles.map((r) => `${r.role.replace(/_/g, " ")}${r.company ? ` (${r.company})` : " (all companies)"}`).join(", ")}. They are not removed automatically; a System Administrator reviews them in People & Access.` });
  if (i.pending_approvals > 0) out.push({ key: "approvals", tone: "warning", text: `${plural(i.pending_approvals, "request")} waiting for this person's approval. They stay with this person until someone changes who decides.` });
  if (i.direct_reports > 0) out.push({ key: "reports", tone: "warning", text: `${i.direct_reports === 1 ? "1 person reports" : `${i.direct_reports} people report`} to this person and will need a new manager.` });
  if (i.scheduled_changes > 0) out.push({ key: "changes", tone: "warning", text: `${plural(i.scheduled_changes, "scheduled job or pay change")} will not be applied after the person has left. Cancel them on the Employment tab.` });
  return out;
}

/** The impact of correcting a recorded last day. */
export function correctionImpactLines(i: CorrectionImpact): ImpactLine[] {
  const out: ImpactLine[] = [];
  if (i.current_last_day && i.proposed_last_day && i.difference_days != null) {
    const n = Math.abs(i.difference_days);
    out.push({ key: "dates", tone: "info", text: `Recorded last day: ${longDate(i.current_last_day)}. Proposed: ${longDate(i.proposed_last_day)} (${plural(n, "day")} ${i.difference_days < 0 ? "earlier" : "later"}).` });
  }
  out.push({ key: "review", tone: i.eligible_reviewers > 0 ? "info" : "warning", text: i.eligible_reviewers > 0
    ? "Nothing changes until a different authorised person approves it: another HR Admin, the CEO or the CTO of this company. You cannot approve your own correction."
    : "Nobody else can review this at the moment: the company has no other active HR Admin, CEO or CTO. The correction will wait until a System Administrator gives someone that role." });
  out.push({ key: "settlement", tone: "warning", text: "Service length and the final settlement are worked out from the last day, so their figures change when the correction is approved. A settlement already prepared must be reviewed again." });
  if (i.recovery_forfeited_days != null && i.recovery_forfeited_days > 0) out.push({ key: "recovery", tone: "info", text: `${plural(i.recovery_forfeited_days, "day")} of Recovery Leave were forfeited when employment ended. The correction neither repeats nor reverses that.` });
  if (i.leave_in_changed_days.length > 0) out.push({ key: "leave", tone: "warning", text: `Leave touching the changed days: ${i.leave_in_changed_days.map(leaveLine).join("; ")}. Review it on the Leave tab.` });
  if (i.country_code === "PL") out.push({ key: "poland", tone: "warning", text: i.poland_true_up_recorded_for
    ? `The Poland Annual Leave true-up was worked out for ${longDate(i.poland_true_up_recorded_for)}. After approval HR must reconcile it for the corrected date before the final settlement.`
    : "The Poland Annual Leave true-up has not been recorded yet; run it after the correction is approved." });
  return out;
}

/** The database's own sentences for a refusal are written for people (these codes); anything else is replaced by a plain "could not" line. */
export function exitActionError(error: { code?: string; message: string } | null | undefined, fallback: string): string {
  if (!error) return fallback;
  // The step exists but this session may not call it: it was switched off (supabase/manual-sql/hrb1_r93_90_forward_recovery.sql). Not shown as the raw database message.
  if (error.code === "42501" && /permission denied for function/i.test(error.message)) return "This step is switched off at the moment. Nothing was saved.";
  if (["42501", "22023", "28000", "40001", "P0001"].includes(error.code ?? "")) return error.message;
  if (error.code === "42883" || error.code === "PGRST202") return "This step is not installed in this environment yet. Nothing was saved.";
  return fallback;
}
