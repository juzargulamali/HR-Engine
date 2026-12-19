import type { JobKey } from "@/lib/cron/automationJob";
import type { ChecksView, RowView, ReviewView } from "@/lib/leaveAutomation/types";

/** Plain wording for the owner's Leave automation section. Pure, so it is tested without rendering. Never an invented next-run time, never a technical term. */
export const JOB_LABEL: Record<JobKey, string> = { leave_accrual: "Annual accrual (monthly)", comp_day_expiry: "Recovery expiry (daily)" };
export const JOB_PLAIN: Record<JobKey, string> = {
  leave_accrual: "Adds each person's Annual leave as it is earned, once a month.",
  comp_day_expiry: "Takes off Recovery days that have passed their expiry date, once a day.",
};

const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const shortDate = (iso: string) => dayMonth.format(new Date(iso));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "6 of 8 checked · 2 left" (dynamic, never a constant). */
export function checksLine(c: ChecksView): string {
  if (c.eligible === 0) return "No employees to check yet";
  return c.left === 0 ? `All ${c.eligible} checked` : `${c.confirmed} of ${c.eligible} checked · ${c.left} left`;
}

export type RowTone = "off" | "on" | "warn" | "unknown";
export interface RowText {
  chip: string;
  tone: RowTone;
  line: string;
}

/** The truthful state of one job. A configured schedule is never described as a success; only a recorded run is. */
export function rowText(row: RowView, checks: ChecksView | null): RowText {
  const s = row.status;
  if (!s) return { chip: "Unknown", tone: "unknown", line: "Could not load the current status. You can still pause it." };
  if (!s.enabled) {
    const where = s.paused ? "Paused. Nothing more is posted; what was already posted stays." : "Nothing is posted automatically.";
    const ready = checks ? (checks.ready[row.job] ? " Ready to review." : checks.left > 0 ? ` ${checks.left} ${checks.left === 1 ? "person" : "people"} left to check.` : "") : "";
    return { chip: s.paused ? "Paused" : "Off", tone: "off", line: `${where}${ready}` };
  }
  const run = s.lastRun;
  const date = run ? shortDate(run.at) : "";
  const result = run ? (run.posted === null || run.held === null ? "Result not available" : `posted ${run.posted} · ${run.held} held`) : "";
  switch (s.state) {
    case "enabled_awaiting_first_run":
      return { chip: "On", tone: "on", line: "Awaiting first run." };
    case "last_ok":
      return { chip: "On", tone: run && result === "Result not available" ? "unknown" : "on", line: run ? `Last run: ${date}, ${result}` : "Last run completed." };
    case "last_partial":
      return { chip: "On", tone: "warn", line: run ? `Partly done on ${date}: ${result}` : "Partly done: the last run did not finish everything." };
    case "last_failed":
      return { chip: "On", tone: "warn", line: run ? `Last run failed (${date}).` : "Last run failed." };
    default:
      return { chip: "On", tone: "unknown", line: "On, but the last result could not be read." };
  }
}

/** What Review shows first: the size of today's effect, in the job's own unit. */
export function effectLine(v: ReviewView): string {
  const { people, days } = v.review.wouldPost;
  if (people === 0) return "Nothing would change today.";
  return v.job === "leave_accrual" ? `Would add ${days} ${days === 1 ? "day" : "days"} of Annual leave for ${plural(people, "person", "people")} today.` : `Would take off ${days} ${days === 1 ? "day" : "days"} of expired Recovery leave for ${plural(people, "person", "people")} today.`;
}

export function excludedLines(v: ReviewView): string[] {
  const lines: string[] = [];
  for (const e of v.excluded) {
    if (e.count <= 0) continue;
    if (e.reason === "future_hire") lines.push(`${plural(e.count, "person starts", "people start")} later and ${e.count === 1 ? "is" : "are"} not counted yet.`);
    else if (e.reason === "not_active") lines.push(`${plural(e.count, "person is", "people are")} no longer active and ${e.count === 1 ? "is" : "are"} not counted.`);
    else lines.push(`${plural(e.count, "person is", "people are")} not counted (${e.reason.replace(/_/g, " ")}).`);
  }
  if (v.review.excludedUndatedDays > 0) lines.push(`${v.review.excludedUndatedDays} undated Recovery ${v.review.excludedUndatedDays === 1 ? "day is" : "days are"} left alone: they never expire.`);
  const out = v.review.outsideScope;
  if (out.people > 0) lines.push(`${plural(out.people, "person who is", "people who are")} no longer active or ${out.people === 1 ? "has" : "have"} not started ${out.people === 1 ? "has" : "have"} ${out.days} Recovery ${out.days === 1 ? "day" : "days"} that would expire. They are held and nothing is posted for them.`);
  return lines;
}
