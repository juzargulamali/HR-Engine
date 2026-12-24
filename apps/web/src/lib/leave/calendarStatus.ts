// HR Batch 1 round 2 (Q10, LEAVE-16): whether the public holiday calendar of a country and year counts for a leave day count (leave_calendar_status).
// A year with holidays entered is not a checked calendar: it counts only once HR has confirmed it, and again after any later change.

export type CalendarYearState = "confirmed" | "none_entered" | "not_confirmed" | "changed";

export interface CalendarYearStatus {
  countryCode: string;
  year: number;
  state: CalendarYearState;
  holidayCount: number;
  confirmedAt: string | null;
  confirmedByName: string | null;
  confirmedHolidayCount: number | null;
  /** The signed-in person may confirm this country's calendar (the same people who may enter its holidays). */
  mayConfirm: boolean;
}

const STATES: CalendarYearState[] = ["confirmed", "none_entered", "not_confirmed", "changed"];

/** Null when the answer is not understood: the page then says the status could not be loaded, never "confirmed" and never "nothing to do". */
export function parseCalendarStatus(raw: unknown): CalendarYearStatus[] | null {
  if (!Array.isArray(raw)) return null;
  const out: CalendarYearStatus[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const r = item as Record<string, unknown>;
    const state = STATES.find((s) => s === r.state);
    if (typeof r.country_code !== "string" || typeof r.year !== "number" || !state) return null;
    out.push({
      countryCode: r.country_code,
      year: r.year,
      state,
      holidayCount: typeof r.holiday_count === "number" ? r.holiday_count : 0,
      confirmedAt: typeof r.confirmed_at === "string" ? r.confirmed_at : null,
      confirmedByName: typeof r.confirmed_by_name === "string" && r.confirmed_by_name.trim() ? r.confirmed_by_name : null,
      confirmedHolidayCount: typeof r.confirmed_holiday_count === "number" ? r.confirmed_holiday_count : null,
      mayConfirm: r.may_confirm === true,
    });
  }
  return out;
}

const holidays = (n: number) => `${n} holiday${n === 1 ? "" : "s"}`;

/** One line per country and year, in plain words: what the state is and what it means for leave requests. */
export function calendarStatusText(s: CalendarYearStatus): { text: string; tone: "ok" | "warning" } {
  const when = s.confirmedAt ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(s.confirmedAt)) : null;
  if (s.state === "confirmed") {
    return { text: `Confirmed${s.confirmedByName ? ` by ${s.confirmedByName}` : ""}${when ? ` on ${when}` : ""} (${holidays(s.holidayCount)}). Leave for this year can be counted.`, tone: "ok" };
  }
  if (s.state === "changed") {
    return { text: `Changed after it was confirmed${when ? ` on ${when}` : ""} (${holidays(s.confirmedHolidayCount ?? 0)} then, ${holidays(s.holidayCount)} now). Leave that is counted around public holidays cannot be requested for this year until the calendar is confirmed again.`, tone: "warning" };
  }
  if (s.state === "not_confirmed") {
    return { text: `${holidays(s.holidayCount)} entered, not confirmed as complete. Leave that is counted around public holidays cannot be requested for this year until the calendar is confirmed.`, tone: "warning" };
  }
  return { text: "No holidays entered. Add them first, then confirm the calendar.", tone: "warning" };
}
