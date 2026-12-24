import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";

/**
 * THE one scope rule of the leave automation (TypeScript twin of lbc_employee_in_scope in the database): a person is IN SCOPE only when they are active, not deleted, and their hire date has
 * been reached on the local date of THEIR OWN country (the same time-zone helper the planners use for every other date decision). Everyone else is out of scope in every state of
 * confirmation: nothing is ever posted for them, they are never counted as people to accrue or policy gaps, and the owner sees them as an aggregate (never names).
 *
 * `undefined` (a property the caller did not select) is treated as "not stated" so unit fixtures stay small; a real read always selects all of them, and an explicit null or any other value
 * for `employment_status` or `hire_date` is OUT of scope (fail closed).
 */
export interface ScopeFacts {
  employment_status?: string | null;
  hire_date?: string | null;
  deleted_at?: string | null;
  country_code?: string | null;
}

/** The employee's local calendar date (the shared helper; the Dubai fallback is for display only and never decides scope for an unknown country: such a person is judged on that fallback like the rest of the planners). */
export function localDateFor(countryCode: string | null | undefined, now: Date): string {
  return getBusinessDateString(resolveCountryTimeZone(countryCode), now);
}

export function isInScope(e: ScopeFacts, now: Date): boolean {
  if (e.deleted_at) return false;
  if (e.employment_status !== undefined && e.employment_status !== "active") return false;
  if (e.hire_date !== undefined) {
    if (!e.hire_date) return false;
    if (e.hire_date > localDateFor(e.country_code, now)) return false;
  }
  return true;
}

/**
 * People whose record says "on leave" or "suspended" (HR Batch 1, F9 / Q03). The status label alone does not decide what they are owed: whether a period of
 * leave or suspension counts as service depends on its kind and dates, which HR reviews. So the automation neither accrues for them nor forgets them: nothing
 * is posted, and they are counted SEPARATELY (on leave and suspended apart, as numbers, never names) as waiting for HR's service review. A deleted record or a
 * person who has not started is not part of this count (they are simply out of scope).
 */
export type ServiceReviewStatus = "on_leave" | "suspended";
export interface ServiceReviewCount {
  onLeave: number;
  suspended: number;
}

export function serviceReviewStatus(e: ScopeFacts, now: Date): ServiceReviewStatus | null {
  if (e.deleted_at) return null;
  if (e.employment_status !== "on_leave" && e.employment_status !== "suspended") return null;
  if (e.hire_date !== undefined && (!e.hire_date || e.hire_date > localDateFor(e.country_code, now))) return null;
  return e.employment_status;
}

export function countServiceReview(people: ReadonlyArray<ScopeFacts>, now: Date): ServiceReviewCount {
  const out: ServiceReviewCount = { onLeave: 0, suspended: 0 };
  for (const p of people) {
    const s = serviceReviewStatus(p, now);
    if (s === "on_leave") out.onLeave += 1;
    else if (s === "suspended") out.suspended += 1;
  }
  return out;
}
