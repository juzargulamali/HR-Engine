import { NextResponse } from "next/server";
import {
  computeAnnualLeaveEntitlementToDate,
  explainPolandEntitlementBlock,
  getBusinessDateString,
  getBusinessMonthStartString,
  resolveCountryTimeZone,
  COUNTRY_TIMEZONES,
  type FteFractionPeriod,
} from "@enginious-hr/domain";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest, SYSTEM_ACTOR_ID } from "@/lib/cron/auth";
import { chunk } from "@/lib/cron/batch";
import { fetchAllRows, DEFAULT_PAGE_SIZE } from "@/lib/cron/paging";
import { classifyLedgerRows, HELD_REASON_TEXT, type AnnualLeaveLedgerRow, type AmbiguousBaseline } from "@/lib/leaveLedger/classifyLedgerRows";

// Re-exported for this route's own test file and any other existing
// importer — the classification logic itself now lives in
// lib/leaveLedger/classifyLedgerRows.ts, shared with the Poland termination
// true-up (lib/actions/polandTermination.ts), so both stay byte-for-byte
// consistent rather than drifting as two copies.
export { classifyLedgerRows, type AnnualLeaveLedgerRow, type AmbiguousBaseline };

const INSERT_BATCH_SIZE = 500;

// amount_days arrives as a numeric string from PostgREST; classifyLedgerRows applies Number().
type HistoryRow = Omit<AnnualLeaveLedgerRow, "amount_days"> & { amount_days: number | string; txn_date?: string | null };

function daysBetween(from: string, to: string): number {
  return Math.floor((Date.parse(to) - Date.parse(from)) / (24 * 60 * 60 * 1000));
}

const ENTITLEMENT_TO_DATE_COUNTRIES = new Set(["AE", "SA", "PL"]);

// Owner rule: Recovery Leave never receives annual entitlement. The
// entitlement-to-date formula is the ANNUAL leave formula; only this leave
// type may be accrued by it, whatever accrual_method a policy row carries
// for another leave type (the V2 policy maps 'recovery' to 'annual_grant').
// Recovery is earned only through approved attendance windows
// (comp_day_ledger).
const ENTITLEMENT_FORMULA_LEAVE_TYPE = "annual";

/**
 * Monthly leave accrual run (docs/05-automation-rules.md §5.1).
 *
 * 'monthly_accrual' posts a fixed number of days per run, respecting
 * min_service_days_to_accrue and capped at max_balance_days — unchanged.
 *
 * 'per_service_year' (UAE/Saudi) and 'annual_grant' (Poland) are
 * delta-based: each run computes the employee's cumulative Annual Leave
 * entitlement AS OF TODAY via computeAnnualLeaveEntitlementToDate (the
 * regional rules in packages/domain — for Poland, a flat 26-working-day/year
 * Enginious company benefit, calendar-month-prorated for a partial hire
 * year), compares it against an unambiguous inventory of every historical
 * Annual Leave grant ever posted for that employee/leave type — not just
 * this cron's own 'policy_run' entries, and never inferred from the net
 * balance, which deductions and reversals would make unreliable (see
 * classifyLedgerRows) — and posts only the positive difference. This
 * reproduces UAE's "2 days per completed month between 6-12 months, then 30
 * at each anniversary" naturally, as whatever the calculator's month-over-
 * month delta implies, without this cron needing its own
 * anniversary-detection logic. Only implemented for AE/SA/PL
 * specifically (the three countries this rule set targets) — any other
 * country using these accrual methods is skipped with a review flag rather
 * than guessing a formula for it.
 *
 * If an employee/leave-type's historical baseline can't be determined
 * unambiguously (an 'adjustment' row exists that isn't tagged
 * 'opening_balance' — e.g. a legacy opening-balance grant recorded before
 * that tag existed, or any other unclassified manual correction), that key
 * is skipped entirely and reported rather than guessed. Existing balances
 * are never rewritten by this cron either way.
 *
 * Call with ?mode=preflight to run the full computation read-only: no rows
 * are inserted, and the response reports how many would post, how many
 * would be skipped, and exactly which employee/leave-type keys have an
 * ambiguous baseline so HR/engineering can review before it ever blocks (or
 * silently would have mis-posted) real accrual.
 *
 * Idempotent per calendar month: an employee/leave-type pair that already
 * has a 'policy_run' accrual posted this month is skipped, so a retried or
 * manually re-triggered run this same month can't double-pay. That
 * app-level check alone can't stop two overlapping invocations (a Vercel
 * Cron retry racing the original request) from both passing it before
 * either has inserted — idempotency_key (unique in the database) is what
 * actually closes that race; the check above just avoids the redundant
 * work in the ordinary sequential case.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const isPreflight = new URL(request.url).searchParams.get("mode") === "preflight";
  const admin = createAdminClient();
  const now = new Date();
  // A single UTC "today" wrongly treats a UAE (UTC+4) employee's calendar
  // month as still last month for up to 4 hours after UTC midnight, and a
  // Poland (UTC+1/+2) employee's as already next month up to 2 hours before
  // it — this cron processes AE/SA/PL together every run, so it needs each
  // employee's OWN business-local date, not one global instant. `today` and
  // `monthStart` below are used only for the two country-agnostic bulk
  // query windows (the active-policy filter, and the "already accrued"
  // lookup) — deliberately widened to the OUTER bound across all three
  // known timezones so neither window can ever exclude a country whose
  // local day has (or hasn't) rolled over yet; every actual per-employee
  // calculation and idempotency key uses businessDateForCountry/
  // businessMonthStartForCountry below instead.
  const zones = Object.values(COUNTRY_TIMEZONES);
  const candidateDates = zones.map((tz) => getBusinessDateString(tz, now)).sort();
  const candidateMonthStarts = zones.map((tz) => getBusinessMonthStartString(tz, now)).sort();
  const today = candidateDates.at(-1)!;
  const monthStart = candidateMonthStarts[0]!;
  const businessDateForCountry = (countryCode: string) => getBusinessDateString(resolveCountryTimeZone(countryCode), now);
  const businessMonthStartForCountry = (countryCode: string) => getBusinessMonthStartString(resolveCountryTimeZone(countryCode), now);

  // Mirrors resolve_policy()'s own filter (schema.sql): 'active' status
  // alone isn't enough — a policy can be activated ahead of time with a
  // future effective_from (or left with a past effective_to after being
  // superseded), and the exclusion constraint on this table only stops
  // *overlapping* active ranges per country, not multiple non-overlapping
  // active rows existing at once. Without this date window, a future-dated
  // policy started accruing at its new rate the moment someone activated
  // it, months before it was supposed to take effect.
  const { data: activePolicies, error: policiesError } = await admin
    .from("policy_versions")
    .select("id, country_code")
    .eq("policy_type", "leave_rules")
    .eq("status", "active")
    .lte("effective_from", today)
    .or(`effective_to.is.null,effective_to.gte.${today}`);
  if (policiesError) return NextResponse.json({ error: policiesError.message }, { status: 500 });
  if (!activePolicies || activePolicies.length === 0) {
    return NextResponse.json({ ranAt: today, note: "No active leave_rules policy anywhere — nothing to accrue.", entriesPosted: 0 });
  }

  const { data: leaveTypeRows, error: leaveTypesError } = await admin
    .from("policy_leave_types")
    .select("policy_version_id, leave_type_code, accrual_method, accrual_rate_per_period, max_balance_days, min_service_days_to_accrue")
    .in(
      "policy_version_id",
      activePolicies.map((p) => p.id),
    );
  if (leaveTypesError) return NextResponse.json({ error: leaveTypesError.message }, { status: 500 });

  const leaveTypesByCountry = new Map<string, typeof leaveTypeRows>();
  for (const policy of activePolicies) {
    const types = (leaveTypeRows ?? []).filter((t) => t.policy_version_id === policy.id);
    leaveTypesByCountry.set(policy.country_code, types);
  }

  // Every bulk read below is paged (stable order, exact count) and fails
  // closed: a failed or truncated read returns 500 "could not load" BEFORE
  // anything is inserted — never a silent empty/partial map that would
  // bypass the balance cap or re-grant days already posted (Part B F4/F5).
  const pageSize = DEFAULT_PAGE_SIZE;
  const couldNotLoad = (message: string) => NextResponse.json({ error: message }, { status: 500 });

  const employeesRead = await fetchAllRows<{ id: string; country_code: string; hire_date: string; created_at?: string | null }>(
    "employees",
    (from, to) => admin.from("employees").select("id, country_code, hire_date, created_at", { count: "exact" }).eq("employment_status", "active").is("deleted_at", null).order("id").range(from, to),
    pageSize,
  );
  if (employeesRead.error !== null) return couldNotLoad(employeesRead.error);
  const employees = employeesRead.data;

  // Poland's entitlement calculation needs the employee's WHOLE effective-
  // dated FTE history (every employment_contracts row's start_date +
  // fte_fraction, not just is_current's single current value) so a
  // mid-service FTE change prices only the years it actually affects — see
  // computeAnnualLeaveEntitlementToDate's fteFractionHistory input.
  const contractsRead = await fetchAllRows<{ id: string; employee_id: string; start_date: string; fte_fraction: number | string }>(
    "employment contracts",
    (from, to) => admin.from("employment_contracts").select("id, employee_id, start_date, fte_fraction", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (contractsRead.error !== null) return couldNotLoad(contractsRead.error);
  const fteFractionHistoryByEmployee = new Map<string, FteFractionPeriod[]>();
  for (const contract of contractsRead.data) {
    const periods = fteFractionHistoryByEmployee.get(contract.employee_id) ?? [];
    periods.push({ effectiveFrom: contract.start_date, fteFraction: Number(contract.fte_fraction) });
    fteFractionHistoryByEmployee.set(contract.employee_id, periods);
  }

  // Keyed by employee:leaveType:YYYY-MM (not just employee:leaveType) — the
  // query window above is deliberately widened across every known timezone,
  // so a row's own txn_date month is what actually decides "already accrued
  // THIS employee's business-local month," checked per employee below via
  // businessMonthStartForCountry rather than trusting the query window's
  // country-agnostic bounds.
  const alreadyAccruedRead = await fetchAllRows<{ id: string; employee_id: string; leave_type_code: string; txn_date: string }>(
    "this month's accruals",
    (from, to) =>
      admin
        .from("leave_ledger")
        .select("id, employee_id, leave_type_code, txn_date", { count: "exact" })
        .eq("entry_type", "accrual")
        .eq("reference_type", "policy_run")
        .gte("txn_date", monthStart)
        .lte("txn_date", today)
        .order("id")
        .range(from, to),
    pageSize,
  );
  if (alreadyAccruedRead.error !== null) return couldNotLoad(alreadyAccruedRead.error);
  const alreadyAccruedKeys = new Set(alreadyAccruedRead.data.map((r) => `${r.employee_id}:${r.leave_type_code}:${String(r.txn_date).slice(0, 7)}`));

  const balancesRead = await fetchAllRows<{ employee_id: string; leave_type_code: string; balance_days: number | string }>(
    "leave balances",
    (from, to) => admin.from("leave_balances").select("employee_id, leave_type_code, balance_days", { count: "exact" }).order("employee_id").order("leave_type_code").range(from, to),
    pageSize,
  );
  if (balancesRead.error !== null) return couldNotLoad(balancesRead.error);
  const balanceByKey = new Map(balancesRead.data.map((b) => [`${b.employee_id}:${b.leave_type_code}`, Number(b.balance_days)]));

  // Every historical Annual Leave ledger row for the leave-type codes that
  // use entitlement-to-date accrual — not just this cron's own 'policy_run'
  // accruals — so the "already granted" baseline reflects EVERY grant
  // mechanism that has ever posted to this employee (onboarding opening
  // balances, this cron, any future carryover run), never just a slice of
  // them. Never inferred from leave_balances (the net balance): deductions
  // and reversals make a net figure unusable as a lifetime grant total.
  // Only the ANNUAL leave type is accrued by the entitlement formula (see
  // ENTITLEMENT_FORMULA_LEAVE_TYPE), so only its history is needed.
  const usesEntitlementFormula = (leaveTypeCode: string, accrualMethod: string) =>
    leaveTypeCode === ENTITLEMENT_FORMULA_LEAVE_TYPE && (accrualMethod === "per_service_year" || accrualMethod === "annual_grant");
  const entitlementToDateLeaveTypeCodes = [
    ...new Set((leaveTypeRows ?? []).filter((t) => usesEntitlementFormula(t.leave_type_code, t.accrual_method)).map((t) => t.leave_type_code)),
  ];
  let historyRows: HistoryRow[] = [];
  if (entitlementToDateLeaveTypeCodes.length > 0) {
    const historyRead = await fetchAllRows<HistoryRow>(
      "leave ledger history",
      (from, to) =>
        admin
          .from("leave_ledger")
          .select("id, employee_id, leave_type_code, entry_type, amount_days, reference_type, reversal_of_id, txn_date", { count: "exact" })
          .in("leave_type_code", entitlementToDateLeaveTypeCodes)
          .order("id")
          .range(from, to),
      pageSize,
    );
    if (historyRead.error !== null) return couldNotLoad(historyRead.error);
    historyRows = historyRead.data;
  }

  const { grantTotalByKey, ambiguousKeys, heldReasonByKey } = classifyLedgerRows(historyRows as unknown as AnnualLeaveLedgerRow[]);
  // QA item 3: NO global / cross-employee baseline. Another employee's
  // ledger row (the earliest policy_run, a rolling first-of-month, another
  // company's data) says nothing about THIS person's history, so it never
  // releases anyone. With no grant history, an employee is released only by
  // their OWN record: it was created on/before their own hire date (so it
  // cannot pre-date the system) and they have no other ledger row for the
  // key. Anything else stays held for HR (owner decision pending: an
  // explicit per-employee accrual-start marker; see the pack notes).
  const keysWithAnyHistory = new Set(historyRows.map((r) => `${r.employee_id}:${r.leave_type_code}`));
  const recordCreatedOnOrBeforeHire = (employee: { hire_date: string; created_at?: string | null }) => {
    if (!employee.created_at) return false;
    const created = Date.parse(employee.created_at);
    // One day of slack for a record created late on the eve of the hire date in another timezone.
    return Number.isFinite(created) && created <= Date.parse(employee.hire_date) + 2 * 24 * 60 * 60 * 1000 - 1;
  };
  const heldForHr: AmbiguousBaseline[] = [];
  const holdKey = (employeeId: string, leaveTypeCode: string, code: keyof typeof HELD_REASON_TEXT) =>
    heldForHr.push({ employeeId, leaveTypeCode, reasonCode: code, reason: HELD_REASON_TEXT[code] });
  for (const key of ambiguousKeys) {
    const separatorIndex = key.indexOf(":");
    holdKey(key.slice(0, separatorIndex), key.slice(separatorIndex + 1), heldReasonByKey.get(key) ?? "untagged_adjustment");
  }

  // Collect rows and insert them in one bulk call at the end rather than
  // one round trip per employee/leave-type pair — at realistic headcount
  // (hundreds of employees across several leave types) a sequential
  // per-row insert risks a serverless function timeout; a single batched
  // insert keeps this a constant number of round trips regardless of
  // headcount.
  const rows: {
    employee_id: string;
    leave_type_code: string;
    txn_date: string;
    entry_type: "accrual";
    amount_days: number;
    reference_type: string;
    created_by: string;
    idempotency_key: string;
  }[] = [];
  let skipped = 0;
  // Poland-only: employees whose entitlement can't be computed because
  // there's no FTE history at all, or their contract history is ambiguous
  // (a gap, an overlapping/conflicting row, or an FTE change mid-period) —
  // a distinct, separately-reported reason from heldForHr above
  // (which is about historical ledger provenance, not configuration).
  const blockedEntitlementConfig: AmbiguousBaseline[] = [];

  for (const employee of employees) {
    // Each employee's OWN business-local "today"/accrual month — never the
    // single global `today`/`monthStart` above, which exist only to bound
    // the two bulk queries. This is what actually decides which calendar
    // day/month this employee's accrual is computed and posted against.
    const employeeToday = businessDateForCountry(employee.country_code);
    const employeeAccrualMonth = businessMonthStartForCountry(employee.country_code).slice(0, 7);
    const leaveTypes = leaveTypesByCountry.get(employee.country_code) ?? [];
    for (const leaveType of leaveTypes) {
      const key = `${employee.id}:${leaveType.leave_type_code}`;
      if (alreadyAccruedKeys.has(`${key}:${employeeAccrualMonth}`)) {
        skipped += 1;
        continue;
      }

      const minServiceDays = leaveType.min_service_days_to_accrue;
      if (minServiceDays !== null && daysBetween(employee.hire_date, employeeToday) < minServiceDays) {
        skipped += 1;
        continue;
      }

      const maxBalance = leaveType.max_balance_days ? Number(leaveType.max_balance_days) : null;
      const currentBalance = balanceByKey.get(key) ?? 0;

      let amount: number;
      if (leaveType.accrual_method === "monthly_accrual") {
        const rate = leaveType.accrual_rate_per_period ? Number(leaveType.accrual_rate_per_period) : 0;
        if (rate <= 0) {
          skipped += 1;
          continue;
        }
        amount = maxBalance !== null ? Math.min(rate, Math.max(0, maxBalance - currentBalance)) : rate;
      } else if (
        usesEntitlementFormula(leaveType.leave_type_code, leaveType.accrual_method) &&
        ENTITLEMENT_TO_DATE_COUNTRIES.has(employee.country_code)
      ) {
        if (ambiguousKeys.has(key)) {
          // This employee/leave-type has at least one historical ledger row
          // whose grant-or-not status can't be determined unambiguously —
          // never guess an accrual against an unknown baseline. Reported in
          // heldForHr (always) and surfaced prominently in preflight mode.
          skipped += 1;
          continue;
        }
        if (!grantTotalByKey.has(key)) {
          // No recorded grant history at all. A genuine post-go-live starter
          // is fine (their first posting is exactly the entitlement); an
          // employee who started on/before the automatic-accrual period began
          // has days taken/granted before the system that nobody can see, so
          // the whole lifetime figure must not be granted. Never guess.
          if (keysWithAnyHistory.has(key) || !recordCreatedOnOrBeforeHire(employee)) {
            skipped += 1;
            holdKey(employee.id, leaveType.leave_type_code, "no_baseline_existing_employee");
            continue;
          }
        }
        const entitlementInput = {
          countryCode: employee.country_code as "AE" | "SA" | "PL",
          hireDate: employee.hire_date,
          asOfDate: employeeToday,
          fteFractionHistory: fteFractionHistoryByEmployee.get(employee.id),
        };
        const entitlementToDate = computeAnnualLeaveEntitlementToDate(entitlementInput);
        if (entitlementToDate === null) {
          // Poland only — the specific reason (no FTE history at all, a
          // gap/overlap/invalid fraction in the employment_contracts
          // history, or an FTE change mid-period) comes straight from the
          // domain calculator that actually detected it — never guessed
          // here. Poland's Annual Leave is now a flat 26-day/year Enginious
          // company benefit for every employee (see
          // packages/domain/src/annualLeaveEntitlement.ts) — it no longer
          // depends on recognised prior service or first-ever-employment
          // status, so neither can block accrual any more.
          skipped += 1;
          blockedEntitlementConfig.push({
            employeeId: employee.id,
            leaveTypeCode: leaveType.leave_type_code,
            reason: explainPolandEntitlementBlock(entitlementInput) ?? "entitlement could not be determined",
          });
          continue;
        }
        const alreadyGranted = grantTotalByKey.get(key) ?? 0;
        const delta = entitlementToDate - alreadyGranted;
        // Capped the same way a monthly_accrual amount is: never post past
        // max_balance_days regardless of what the entitlement curve implies.
        amount = maxBalance !== null ? Math.min(delta, Math.max(0, maxBalance - currentBalance)) : delta;
      } else {
        // 'per_service_year'/'annual_grant' for a country outside AE/SA/PL,
        // or any other accrual_method — not silently mis-accrued; skipped
        // for HR/engineering to review, same as before this correction.
        skipped += 1;
        continue;
      }

      // NaN fails every comparison (including `<= 0`), so a malformed
      // accrual_rate_per_period/max_balance_days would otherwise slip past
      // that check and reach the insert as a NaN amount_days — rejecting
      // that one row at the database, and (pre-chunking) the whole batch
      // with it. Catch it here instead: skip just this one row, with a
      // reason, and keep going.
      if (!Number.isFinite(amount) || amount <= 0) {
        skipped += 1;
        continue;
      }

      rows.push({
        employee_id: employee.id,
        leave_type_code: leaveType.leave_type_code,
        txn_date: employeeToday,
        entry_type: "accrual",
        amount_days: amount,
        reference_type: "policy_run",
        created_by: SYSTEM_ACTOR_ID,
        idempotency_key: `accrual:${employee.id}:${leaveType.leave_type_code}:${employeeAccrualMonth}`,
      });
    }
  }

  // Log (and return, below) who is held so HR can reconcile them; nothing
  // is posted for these keys and nothing historical is rewritten.
  if (heldForHr.length > 0) {
    console.warn(`[leave-accrual] held_for_hr_reconciliation: ${heldForHr.length} employee/leave-type key(s) held out of automatic accrual`, heldForHr.map((h) => `${h.employeeId}:${h.leaveTypeCode}:${h.reasonCode}`));
  }

  // Read-only mode: report exactly what a real run would do — including
  // every ambiguous-baseline employee/leave-type it would refuse to touch —
  // without inserting anything. Lets HR/engineering review before (or
  // instead of) ever running for real.
  if (isPreflight) {
    return NextResponse.json({
      ranAt: today,
      mode: "preflight",
      wouldPost: rows.length,
      skipped,
      ambiguousBaselines: heldForHr,
      held_for_hr_reconciliation: heldForHr,
      blockedEntitlementConfig,
    });
  }

  // One chunk at a time (not one giant insert): a single bad row rejected
  // by the database — a stale employee_id, say — would otherwise fail the
  // entire run's insert and post nothing at all, for anyone. Chunking
  // bounds that blast radius to the other rows in the same chunk.
  let posted = 0;
  const failures: string[] = [];
  for (const batch of chunk(rows, INSERT_BATCH_SIZE)) {
    // upsert + ignoreDuplicates (not insert): idempotency_key is unique, so
    // a row that lost the race to a concurrent invocation is silently
    // dropped instead of failing the whole batch.
    const { error: insertError, count } = await admin
      .from("leave_ledger")
      .upsert(batch, { onConflict: "idempotency_key", ignoreDuplicates: true, count: "exact" });
    if (insertError) failures.push(insertError.message);
    else posted += count ?? batch.length;
  }

  // A non-2xx status is what makes a real failure visible to Vercel Cron's
  // own monitoring/alerting — returning 200 while `failures` is non-empty
  // would report this run as healthy even though it dropped rows.
  return NextResponse.json(
    { ranAt: today, entriesPosted: posted, skipped, ambiguousBaselines: heldForHr, held_for_hr_reconciliation: heldForHr, blockedEntitlementConfig, failures },
    { status: failures.length > 0 ? 500 : 200 },
  );
}
