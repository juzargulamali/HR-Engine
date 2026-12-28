/**
 * The dates of a leave request that still count. A request sent in an employment period that has since ended covers nothing after that period's
 * last day (leave_requests.employment_ended_on, set by the database after a rehire). The request keeps its own dates as the record of what was
 * approved; anything asking "is this person on leave" or "does this overlap" uses these. Same rule as leave_effective_range in the database.
 */
export interface DatedLeave { start_date: string; end_date: string; employment_ended_on?: string | null }

export function effectiveEnd(r: DatedLeave): string {
  return r.employment_ended_on && r.employment_ended_on < r.end_date ? r.employment_ended_on : r.end_date;
}

/** Does the request still cover any date from `from` to `to`? */
export function leaveCovers(r: DatedLeave, from: string, to: string): boolean {
  const end = effectiveEnd(r);
  return end >= r.start_date && r.start_date <= to && end >= from;
}
