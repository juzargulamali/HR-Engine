import { NextResponse } from "next/server";
import { COUNTRY_TIMEZONES, computeCompDayExpiry, getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest, SYSTEM_ACTOR_ID } from "@/lib/cron/auth";
import { chunk } from "@/lib/cron/batch";
import { fetchAllRows, DEFAULT_PAGE_SIZE } from "@/lib/cron/paging";

const INSERT_BATCH_SIZE = 500;
const pageSize = DEFAULT_PAGE_SIZE;

/**
 * Daily comp-day expiry sweep (docs/05-automation-rules.md §5.1). Re-derives
 * expiry from the FULL ledger history every run via computeCompDayExpiry()
 * (packages/domain, unit-tested) rather than tracking "have I swept this
 * entry" state — a run's own 'expired' postings become part of next run's
 * consumption pool, so re-running (including a retried/duplicate cron hit)
 * naturally posts nothing further for an entry already fully accounted for.
 *
 * That self-correction only holds for runs that don't overlap: two
 * invocations racing each other both read the ledger before either has
 * posted, so both compute the same "remaining" balance for an earned entry
 * and would both post its full expiry — double-expiring it. idempotency_key
 * (unique in the database, one per earned entry ever) is what actually
 * closes that race.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();
  const now = new Date();
  // Recovery Leave (comp_day_ledger) expiry is a per-employee, country-
  // sensitive "has this day already passed?" check — a single UTC `today`
  // wrongly treats it as not-yet-expired (or already-expired) for up to a
  // few hours around a country's own midnight, depending on the direction.
  // Paged, stable-ordered, exact-count read (same helper as the ledger): a single capped read
  // would silently drop employees, and a missing one must never fall through to the Dubai default.
  const employeesRead = await fetchAllRows<{ id: string; country_code: string | null }>(
    "employee countries",
    (from, to) => admin.from("employees").select("id, country_code", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (employeesRead.error !== null) return NextResponse.json({ error: employeesRead.error }, { status: 500 });
  const countryByEmployee = new Map(employeesRead.data.map((e) => [e.id, e.country_code]));
  const businessDateForCountry = (countryCode: string | null | undefined) => getBusinessDateString(resolveCountryTimeZone(countryCode), now);
  // Used only for the response payload's `ranAt` — an approximate,
  // human-readable "when did this run happen" figure, never a per-employee
  // calculation input.
  const today = getBusinessDateString(resolveCountryTimeZone(null), now);

  // Paged, stable-ordered, exact-count read: a row-capped (truncated) read
  // would hide earned/redeemed rows and mis-compute expiry. Fails closed.
  const ledgerRead = await fetchAllRows<{ id: string; employee_id: string; entry_type: "earned" | "redeemed" | "expired" | "adjustment" | "reversal"; days: number | string; txn_date: string; expiry_date: string | null; reference_id: string | null; reversal_of_id: string | null; created_at: string }>(
    "the Recovery Leave ledger",
    (from, to) => admin.from("comp_day_ledger").select("id, employee_id, entry_type, days, txn_date, expiry_date, reference_id, reversal_of_id, created_at", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (ledgerRead.error !== null) return NextResponse.json({ error: ledgerRead.error }, { status: 500 });
  const entries = ledgerRead.data;

  // How many sweep 'expired' rows already exist per earned entry: a credit
  // restored by a cancellation after a partial expiry can need a SECOND
  // expiry posting for the same earned entry; its key must differ from the
  // first (the first keeps the legacy `expiry:<id>` key).
  const priorExpiryRows = new Map<string, number>();
  for (const entry of entries) {
    if (entry.entry_type === "expired" && entry.reference_id) priorExpiryRows.set(entry.reference_id, (priorExpiryRows.get(entry.reference_id) ?? 0) + 1);
  }

  const byEmployee = new Map<string, typeof entries>();
  for (const entry of entries) {
    const list = byEmployee.get(entry.employee_id) ?? [];
    list.push(entry);
    byEmployee.set(entry.employee_id, list);
  }

  // Every employee being processed needs a KNOWN country with a known time zone. Never guess
  // (the resolver's Dubai fallback is for display, not for deciding who has lost a day). One
  // incomplete lookup stops the whole run before any write, so a retry sees a complete picture.
  const unresolved = [...byEmployee.keys()].filter((id) => {
    const code = countryByEmployee.get(id);
    return !code || !Object.prototype.hasOwnProperty.call(COUNTRY_TIMEZONES, code);
  });
  if (unresolved.length > 0) {
    return NextResponse.json(
      { error: `Could not resolve the country and time zone for ${unresolved.length} employee(s) with Recovery Leave history (${unresolved.slice(0, 5).join(", ")}${unresolved.length > 5 ? ", ..." : ""}); nothing was posted` },
      { status: 500 },
    );
  }

  // One bulk insert for the whole run rather than one round trip per
  // posting — at realistic headcount (hundreds of employees, each
  // potentially posting several expiry entries) a sequential per-row
  // insert risks a serverless function timeout; a single batched insert
  // keeps this a constant number of round trips regardless of headcount.
  const rows: {
    employee_id: string;
    txn_date: string;
    entry_type: "expired";
    days: number;
    reference_type: string;
    reference_id: string;
    created_by: string;
    idempotency_key: string;
  }[] = [];
  let skipped = 0;

  for (const [employeeId, employeeEntries] of byEmployee) {
    const employeeToday = businessDateForCountry(countryByEmployee.get(employeeId));
    const employeeTimeZone = resolveCountryTimeZone(countryByEmployee.get(employeeId));
    // The same shared rule the approval uses (comp_day_replay in the database): a spend is decided on the day it was POSTED in the employee's time zone, a cancellation
    // returns to the credit its spend consumed and keeps that credit's original expiry, so the sweep posts exactly the lapsed remainder of each credit.
    const postings = computeCompDayExpiry(
      employeeEntries.map((e) => ({
        id: e.id,
        entryType: e.entry_type,
        days: Number(e.days),
        txnDate: e.txn_date,
        expiryDate: e.expiry_date,
        createdAt: e.created_at,
        eventDate: getBusinessDateString(employeeTimeZone, new Date(e.created_at)),
        referenceId: e.reference_id,
        reversalOfId: e.reversal_of_id,
      })),
      employeeToday,
    );

    for (const posting of postings) {
      // A malformed `days` value somewhere in this employee's history could
      // in principle carry a NaN through computeCompDayExpiry()'s running
      // totals — NaN fails every comparison, so it wouldn't be caught by
      // any check inside that pure function. Guard it here instead of
      // letting it reach the insert as a NaN `days` column.
      if (!Number.isFinite(posting.expiredDays) || posting.expiredDays <= 0) {
        skipped += 1;
        continue;
      }
      rows.push({
        employee_id: employeeId,
        txn_date: employeeToday,
        entry_type: "expired",
        days: -posting.expiredDays,
        reference_type: "comp_day_expiry_sweep",
        reference_id: posting.earnedEntryId,
        created_by: SYSTEM_ACTOR_ID,
        idempotency_key: (priorExpiryRows.get(posting.earnedEntryId) ?? 0) === 0 ? `expiry:${posting.earnedEntryId}` : `expiry:${posting.earnedEntryId}:${priorExpiryRows.get(posting.earnedEntryId)}`,
      });
    }
  }

  // One chunk at a time (not one giant insert): a single bad row rejected
  // by the database would otherwise fail the entire run's insert and post
  // nothing at all, for anyone. Chunking bounds that blast radius to the
  // other rows in the same chunk.
  let posted = 0;
  const failures: string[] = [];
  for (const batch of chunk(rows, INSERT_BATCH_SIZE)) {
    // upsert + ignoreDuplicates (not insert): idempotency_key is unique, so
    // a row that lost the race to a concurrent invocation is silently
    // dropped instead of failing the whole batch.
    const { error: insertError, count } = await admin
      .from("comp_day_ledger")
      .upsert(batch, { onConflict: "idempotency_key", ignoreDuplicates: true, count: "exact" });
    if (insertError) failures.push(insertError.message);
    else posted += count ?? batch.length;
  }

  // A non-2xx status is what makes a real failure visible to Vercel Cron's
  // own monitoring/alerting — returning 200 while `failures` is non-empty
  // would report this run as healthy even though it dropped rows.
  return NextResponse.json(
    { ranAt: today, employeesSwept: byEmployee.size, entriesPosted: posted, skipped, failures },
    { status: failures.length > 0 ? 500 : 200 },
  );
}
