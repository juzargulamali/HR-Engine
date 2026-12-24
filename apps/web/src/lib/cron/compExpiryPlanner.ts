import { COUNTRY_TIMEZONES, explainCompDayExpiry, getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { isInScope, serviceReviewStatus } from "@/lib/cron/eligibility";

/**
 * THE planner for the daily Recovery Leave expiry sweep. Pure over rows the route has already read (paged, complete, fail-closed). The read-only preview
 * (?mode=preview) and the posting run both call it, so the preview is exactly the real logic. The expiry rule itself is the shared domain replay
 * (packages/domain/src/compDayExpiry.ts, twin of comp_day_replay in SQL): a credit expires only on its own expiry date in the employee's country time zone, only for
 * the REMAINING days (partial expiry), undated and unclassified credits never expire, and a credit whose placement is ambiguous is held for review, never swept.
 * An employee with Recovery history but no known country/time zone makes the whole plan incomplete (nothing is posted): the sweep never guesses a time zone.
 */
export interface ExpiryEmployee {
  id: string;
  country_code: string | null;
  company_id?: string | null;
  /** The scope facts (lib/cron/eligibility.ts, twin of lbc_employee_in_scope). The loader reads them for EVERY employee that has lots, active or not. */
  employment_status?: string | null;
  hire_date?: string | null;
  deleted_at?: string | null;
}
export interface ExpiryLedgerRow {
  id: string;
  employee_id: string;
  entry_type: "earned" | "redeemed" | "expired" | "adjustment" | "reversal";
  days: number | string;
  txn_date: string;
  expiry_date: string | null;
  reference_id: string | null;
  reversal_of_id: string | null;
  created_at: string;
}
export interface ExpiryPosting {
  employeeId: string;
  companyId: string | null;
  earnedEntryId: string;
  /** Positive: the lapsed remainder of the credit. The ledger row stores it negative. */
  days: number;
  expiryDate: string;
  creditSize: number;
  partial: boolean;
  txnDate: string;
  idempotencyKey: string;
  /** The country the plan resolved the time zone from; the posting function refuses the row as stale when the employee's country changed since (QA PR #131, D3). */
  expectedCountry: string;
}
export interface ExpiryPlan {
  postings: ExpiryPosting[];
  skipped: number;
  employeesSwept: number;
  /** Lapsed credits held for HR review (ambiguous placement): not posted. */
  held: { employeeId: string; companyId: string | null; earnedEntryId: string; remaining: number; expiryDate: string; reasonCode?: "confirmation_pending" | "ambiguous_placement" }[];
  undatedDays: number;
  /** Lapses held because the person has no current Recovery confirmation (twin of comp_expiry_post_batch's confirmation_pending refusal). */
  pendingConfirmation: { people: number; days: number };
  /**
   * People OUTSIDE the scope (not active, not started on their country's local date, or deleted) who have lapsed credits a run would otherwise expire: shown to the owner, NEVER posted, in
   * every confirmation state (a leaver with a current Recovery confirmation included). `people` are distinct people, `lots` the credits, `days` the days, `heldForReview` how many of the
   * lots were suspect (ambiguous placement). They are not repeated in `held` or `pendingConfirmation`: each is counted once.
   */
  outsideScope: { people: number; lots: number; days: number; heldForReview: number };
  /**
   * The same people as `outsideScope.people`, split by why: on leave and suspended apart (they wait for HR's service review: the status label alone does not
   * decide whether their credits lapse), everyone else (left, not started, deleted, unknown) together. Absent on an empty plan.
   */
  outsideScopeByStatus?: { onLeave: number; suspended: number; other: number };
  incompleteRead?: string;
}

export function planCompDayExpiry(input: { now: Date; employees: readonly ExpiryEmployee[]; entries: readonly ExpiryLedgerRow[]; confirmedEmployeeIds: ReadonlySet<string> }): ExpiryPlan {
  const { now, employees, entries, confirmedEmployeeIds } = input;
  const employeeById = new Map(employees.map((e) => [e.id, e]));
  const countryByEmployee = new Map(employees.map((e) => [e.id, e.country_code]));
  const companyByEmployee = new Map(employees.map((e) => [e.id, e.company_id ?? null]));

  // How many sweep 'expired' rows already exist per credit: a credit restored by a cancellation after a partial expiry can need a SECOND expiry posting; its key must
  // differ from the first (the first keeps the legacy `expiry:<id>` key).
  const priorExpiryRows = new Map<string, number>();
  for (const entry of entries) {
    if (entry.entry_type === "expired" && entry.reference_id) priorExpiryRows.set(entry.reference_id, (priorExpiryRows.get(entry.reference_id) ?? 0) + 1);
  }
  const byEmployee = new Map<string, ExpiryLedgerRow[]>();
  for (const entry of entries) {
    const list = byEmployee.get(entry.employee_id) ?? [];
    list.push(entry);
    byEmployee.set(entry.employee_id, list);
  }

  // Every employee being processed needs a KNOWN country with a known time zone (the resolver's Dubai fallback is for display, not for deciding who has lost a day).
  const unresolved = [...byEmployee.keys()].filter((id) => {
    const code = countryByEmployee.get(id);
    return !code || !Object.prototype.hasOwnProperty.call(COUNTRY_TIMEZONES, code);
  });
  if (unresolved.length > 0) {
    return {
      postings: [],
      skipped: 0,
      employeesSwept: 0,
      held: [],
      undatedDays: 0,
      pendingConfirmation: { people: 0, days: 0 },
      outsideScope: { people: 0, lots: 0, days: 0, heldForReview: 0 },
      incompleteRead: `Could not resolve the country and time zone for ${unresolved.length} employee(s) with Recovery Leave history (${unresolved.slice(0, 5).join(", ")}${unresolved.length > 5 ? ", ..." : ""}); nothing was posted`,
    };
  }

  const postings: ExpiryPosting[] = [];
  const held: ExpiryPlan["held"] = [];
  let skipped = 0;
  let undatedDays = 0;
  const pendingPeople = new Set<string>();
  const outsidePeople = new Set<string>();
  const outsideByStatus = { onLeave: 0, suspended: 0, other: 0 };
  let pendingDays = 0;
  let outsideDays = 0;
  let outsideLots = 0;
  let outsideSuspect = 0;
  for (const [employeeId, employeeEntries] of byEmployee) {
    const timeZone = resolveCountryTimeZone(countryByEmployee.get(employeeId));
    const employeeToday = getBusinessDateString(timeZone, now);
    const companyId = companyByEmployee.get(employeeId) ?? null;
    // The same shared rule the approval uses (comp_day_replay in the database): a spend is decided on the day it was POSTED in the employee's time zone, a cancellation
    // returns to the credit its spend consumed and keeps that credit's original expiry, so the sweep posts exactly the lapsed remainder of each credit.
    const explained = explainCompDayExpiry(
      employeeEntries.map((e) => ({
        id: e.id,
        entryType: e.entry_type,
        days: Number(e.days),
        txnDate: e.txn_date,
        expiryDate: e.expiry_date,
        createdAt: e.created_at,
        eventDate: getBusinessDateString(timeZone, new Date(e.created_at)),
        referenceId: e.reference_id,
        reversalOfId: e.reversal_of_id,
      })),
      employeeToday,
    );
    undatedDays += explained.undatedDays;
    // SCOPE FIRST, for every candidate and before any confirmation question (twin of lbc_employee_in_scope): somebody outside it is never a posting and never an ordinary hold. Their lapsed
    // (and suspect) credits are only counted, once, as people / lots / days, so the owner sees them and enabling is blocked until they are looked at.
    const person = employeeById.get(employeeId);
    if (!person || !isInScope(person, now)) {
      let touched = false;
      for (const h of explained.heldCredits) {
        touched = true;
        outsideLots += 1;
        outsideSuspect += 1;
        outsideDays += h.remaining;
      }
      for (const p of explained.postings) {
        if (!Number.isFinite(p.expiredDays) || p.expiredDays <= 0) continue;
        touched = true;
        outsideLots += 1;
        outsideDays += p.expiredDays;
      }
      if (touched && !outsidePeople.has(employeeId)) {
        outsidePeople.add(employeeId);
        const why = person ? serviceReviewStatus(person, now) : null;
        if (why === "on_leave") outsideByStatus.onLeave += 1;
        else if (why === "suspended") outsideByStatus.suspended += 1;
        else outsideByStatus.other += 1;
      }
      continue;
    }
    for (const h of explained.heldCredits) held.push({ employeeId, companyId, earnedEntryId: h.id, remaining: h.remaining, expiryDate: h.expiryDate, reasonCode: "ambiguous_placement" });
    for (const p of explained.postings) {
      // NaN fails every comparison inside the replay's pure maths; guard it here rather than let a NaN `days` reach the database.
      if (!Number.isFinite(p.expiredDays) || p.expiredDays <= 0) {
        skipped += 1;
        continue;
      }
      if (!confirmedEmployeeIds.has(employeeId)) {
        // Held, not posted: no current Recovery confirmation (the future-hire safeguard). Nothing is invented and nothing is lost: the lapse is re-derived from the ledger once HR confirms.
        held.push({ employeeId, companyId, earnedEntryId: p.earnedEntryId, remaining: p.expiredDays, expiryDate: p.expiryDate, reasonCode: "confirmation_pending" });
        pendingPeople.add(employeeId);
        pendingDays += p.expiredDays;
        continue;
      }
      const prior = priorExpiryRows.get(p.earnedEntryId) ?? 0;
      postings.push({
        employeeId,
        companyId,
        earnedEntryId: p.earnedEntryId,
        days: p.expiredDays,
        expiryDate: p.expiryDate,
        creditSize: p.creditSize,
        partial: p.partial,
        txnDate: employeeToday,
        idempotencyKey: prior === 0 ? `expiry:${p.earnedEntryId}` : `expiry:${p.earnedEntryId}:${prior}`,
        expectedCountry: countryByEmployee.get(employeeId) as string, // resolved above: every employee here has a known country
      });
    }
  }
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    postings,
    skipped,
    employeesSwept: byEmployee.size,
    held,
    undatedDays,
    pendingConfirmation: { people: pendingPeople.size, days: round2(pendingDays) },
    outsideScope: { people: outsidePeople.size, lots: outsideLots, days: round2(outsideDays), heldForReview: outsideSuspect },
    outsideScopeByStatus: outsideByStatus,
  };
}
