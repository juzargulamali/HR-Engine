import { NextResponse } from "next/server";
import { getBusinessDateString, resolveCountryTimeZone, type FteFractionPeriod } from "@enginious-hr/domain";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { parseCronMode } from "@/lib/cron/mode";
import { fteSignature, type FteSignatureRow } from "@/lib/cron/fteSignature";
import { fetchAllRows, DEFAULT_PAGE_SIZE } from "@/lib/cron/paging";
import { companyCounts, emptyCounts, postRows, readJobSwitch, recordRun, sanitizeReason, type RpcClient } from "@/lib/cron/automationJob";
import { annualQueryWindow, ENTITLEMENT_FORMULA_LEAVE_TYPE, planAnnualAccrual, usesEntitlementFormula, type AnnualPlan, type PlannerEmployee, type PlannerHistoryRow, type PlannerLeaveType } from "@/lib/cron/annualAccrualPlanner";
import { classifyLedgerRows, type AnnualConfirmation, type AnnualLeaveLedgerRow, type AmbiguousBaseline } from "@/lib/leaveLedger/classifyLedgerRows";

// Re-exported for this route's own test file and any other existing
// importer — the classification logic itself lives in
// lib/leaveLedger/classifyLedgerRows.ts, shared with the Poland termination
// true-up (lib/actions/polandTermination.ts), so both stay byte-for-byte
// consistent rather than drifting as two copies.
export { classifyLedgerRows, type AnnualLeaveLedgerRow, type AmbiguousBaseline };

const JOB = "leave_accrual" as const;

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
 * Call with ?mode=preview (legacy alias ?mode=preflight) to run the full
 * computation read-only: nothing is written, and the response reports what
 * would post, what is held and why, what is blocked, and which accounts are
 * still unconfirmed. The preview and the real run use ONE planner
 * (lib/cron/annualAccrualPlanner.ts), so the preview is exactly the logic
 * the real run applies.
 *
 * A real run (no mode) first asks the database switch automation_job_enabled
 * ('leave_accrual', off by default): disabled => 200 {status:"disabled"} with
 * the preview body and no writes; an unreadable switch => 500, no writes. When
 * on, rows are posted through leave_accrual_post_batch (per-employee locks,
 * re-verified at write time: stale rows are skipped and recomputed next run)
 * and the outcome is recorded with automation_record_run (aggregate counts per
 * company only). An employee with a current HR confirmation is owed only the
 * entitlement earned after the confirmed date, never a top-up to lifetime.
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

  // An explicit but unsupported mode is refused BEFORE anything else (no switch read, no data read, no write): only an absent mode is the posting run.
  const parsedMode = parseCronMode(request.url);
  if (!parsedMode.ok) return NextResponse.json({ error: parsedMode.error }, { status: 400 });
  const modeParam = parsedMode.mode;
  const isPreview = modeParam !== "run";
  const admin = createAdminClient();
  const rpcClient = admin as unknown as RpcClient;
  const now = new Date();

  // The owner's switch is read FIRST in a real run: nothing else happens until it is known (an unreadable switch never defaults to on).
  let switchState: "enabled" | "disabled" = "enabled";
  if (!isPreview) {
    const sw = await readJobSwitch(rpcClient, JOB);
    if (sw.state === "unreadable") return NextResponse.json({ status: "failed", error: sw.error }, { status: 500 });
    switchState = sw.state;
  }

  const loaded = await loadAndPlan(admin, now);
  if (!loaded.ok) {
    if (!isPreview && switchState === "enabled") await recordRun(rpcClient, JOB, "failed", loaded.error, {});
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }
  const { plan, ranAt, note, policyGaps } = loaded;
  const previewBody = {
    ranAt,
    ...(note ? { note } : {}),
    wouldPost: plan.postings.length,
    wouldPostDays: round2(plan.postings.reduce((a, p) => a + p.amountDays, 0)),
    skipped: plan.skipped,
    postings: plan.postings.map((p) => ({ employeeId: p.employeeId, companyId: p.companyId, leaveTypeCode: p.leaveTypeCode, amountDays: p.amountDays, txnDate: p.txnDate, confirmed: p.confirmationId !== null, entitlementToDate: p.entitlementToDate, entitlementCovered: p.entitlementCovered, grantsConsidered: p.grantsConsidered, netBalance: p.netBalance, maxBalanceDays: p.maxBalanceDays })),
    ambiguousBaselines: plan.held,
    held_for_hr_reconciliation: plan.held,
    blockedEntitlementConfig: plan.blocked,
    // Countries with active employees whose policy is missing or has no Annual row: REPORTED here, never read as "nothing due".
    policyGaps,
    ...accountSummary(plan),
  };

  // Log who is held so HR can reconcile them; nothing is posted for these keys and nothing historical is rewritten.
  if (plan.held.length > 0) {
    console.warn(`[leave-accrual] held_for_hr_reconciliation: ${plan.held.length} employee/leave-type key(s) held out of automatic accrual`, plan.held.map((h) => `${h.employeeId}:${h.leaveTypeCode}:${h.reasonCode}`));
  }

  if (isPreview) return NextResponse.json({ mode: modeParam, ...previewBody });
  if (switchState === "disabled") {
    console.info(`[leave-accrual] switch is OFF: nothing posted (a run would post ${plan.postings.length}, hold ${plan.held.length})`);
    return NextResponse.json({ status: "disabled", mode: "run", message: "The leave_accrual automation switch is off: nothing was posted. This is what a run would do.", entriesPosted: 0, ...previewBody });
  }

  // Posting. Each row is re-verified inside the database under the employee's lock; a stale row is skipped (the next run recomputes it), a duplicate was already posted.
  const runId = crypto.randomUUID();
  const { posted, failures } = await postRows(rpcClient, "leave_accrual_post_batch", runId, plan.postings, (p) => ({
    employee_id: p.employeeId,
    leave_type_code: p.leaveTypeCode,
    txn_date: p.txnDate,
    entry_type: "accrual",
    reference_type: "policy_run",
    amount_days: p.amountDays,
    idempotency_key: p.idempotencyKey,
    expected_confirmation_id: p.confirmationId,
    expected_grants: p.grantsConsidered,
    expected_ledger_count: p.ledgerRowCount,
    max_balance_days: p.maxBalanceDays,
    entitlement_to_date: p.entitlementToDate,
    entitlement_covered: p.entitlementCovered,
    // Evidence the plan used: the posting function recomputes each under the employee's lock and answers `stale` on any difference (never a post on stale hire, country, FTE or policy evidence).
    expected_hire_date: p.expectedHireDate,
    expected_country: p.expectedCountry,
    expected_fte_signature: p.expectedFteSignature,
    expected_policy_version_id: p.expectedPolicyVersionId,
  }));
  const counts = emptyCounts();
  for (const r of posted) {
    counts[r.outcome] += 1;
    if (r.outcome === "refused") failures.push(`A posting was refused: ${sanitizeReason(r.reason) ?? "no reason given"}`);
  }
  const failed = failures.length > 0;
  const unconfirmed = plan.accounts.filter((a) => !a.confirmed);
  const recordError = await recordRun(rpcClient, JOB, failed ? (counts.posted > 0 ? "partial" : "failed") : "success", failed ? failures[0]! : null, {
    ...companyCounts(posted, (p) => p.companyId, { held: plan.held, unconfirmed }),
    skipped: plan.skipped,
    blocked: plan.blocked.length,
    policy_gaps: policyGaps.length,
  });
  if (recordError) failures.push(recordError);

  console.info(`[leave-accrual] run ${runId} ${failures.length > 0 ? "FAILED" : "completed"}: posted=${counts.posted} duplicate=${counts.duplicate} stale=${counts.stale} refused=${counts.refused} held=${plan.held.length} unconfirmed=${unconfirmed.length} blocked=${plan.blocked.length}`);
  // A non-2xx status is what makes a real failure visible to Vercel Cron's own monitoring/alerting.
  return NextResponse.json(
    { status: failures.length > 0 ? "failed" : "completed", mode: "run", runId, ...previewBody, wouldPost: undefined, wouldPostDays: undefined, postings: undefined, entriesPosted: counts.posted, duplicates: counts.duplicate, stale: counts.stale, staleReasons: staleReasons(posted), refused: counts.refused, failures, ...(failures.length > 0 ? { error: failures[0] } : {}) },
    { status: failures.length > 0 ? 500 : 200 },
  );
}

/** Stale rows by (id-free) reason: a stale row is normal after a concurrent change and is NEVER retried in this run (the next run recomputes it), but it is always counted and reported. */
function staleReasons(posted: ReadonlyArray<{ outcome: string; reason: string | null }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of posted) {
    if (r.outcome !== "stale") continue;
    const key = sanitizeReason(r.reason) ?? "no reason given";
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function accountSummary(plan: AnnualPlan) {
  const unconfirmed = plan.accounts.filter((a) => !a.confirmed);
  return {
    confirmedAccounts: plan.accounts.length - unconfirmed.length,
    unconfirmedAccounts: unconfirmed.length,
    // Everyone HR still has to confirm, with what this run does for them today: a valid unconfirmed history posts on the old safe path, everything else is held.
    unconfirmed: unconfirmed.map((a) => ({ employeeId: a.employeeId, companyId: a.companyId, leaveTypeCode: a.leaveTypeCode, outcome: a.outcome, ...(a.reasonCode ? { reasonCode: a.reasonCode } : {}) })),
    confirmed: plan.accounts.filter((a) => a.confirmed).map((a) => ({ employeeId: a.employeeId, companyId: a.companyId, leaveTypeCode: a.leaveTypeCode, confirmationId: a.confirmationId, outcome: a.outcome, ...(a.reasonCode ? { reasonCode: a.reasonCode } : {}) })),
  };
}

interface PolicyRow {
  id: string;
  country_code: string;
  effective_from: string;
  effective_to: string | null;
}
type LeaveTypeRow = PlannerLeaveType & { policy_version_id: string };
export interface PolicyGap {
  countryCode: string;
  reason: "no_active_policy" | "no_annual_leave_type";
  employees: number;
}
type Loaded = { ok: true; plan: AnnualPlan; ranAt: string; note?: string; policyGaps: PolicyGap[] } | { ok: false; error: string };

/**
 * Every bulk read is paged (stable order, exact count) and fails closed: a failed or truncated read returns "could not load" BEFORE anything is posted — never a silent
 * empty/partial map that would bypass the balance cap or re-grant days already posted. The planner is then a pure function of what was read.
 */
async function loadAndPlan(admin: ReturnType<typeof createAdminClient>, now: Date): Promise<Loaded> {
  const { today, earliestToday, monthStart } = annualQueryWindow(now);
  const pageSize = DEFAULT_PAGE_SIZE;
  const couldNotLoad = (message: string): Loaded => ({ ok: false, error: message });

  // Mirrors resolve_policy()'s own filter ('active' alone isn't enough: a future-dated or superseded policy must not accrue) but only as a coarse OUTER bound across every time
  // zone: from <= the latest local date anywhere, to >= the earliest. Which policy is in force for a COUNTRY is decided below on that country's own local date.
  // Paged with an exact count (a capped read would silently drop a country's policy: nothing would accrue there and nobody would see why), fail closed.
  const policiesRead = await fetchAllRows<PolicyRow>(
    "the active leave_rules policies",
    (from, to) =>
      admin
        .from("policy_versions")
        .select("id, country_code, effective_from, effective_to", { count: "exact" })
        .eq("policy_type", "leave_rules")
        .eq("status", "active")
        .lte("effective_from", today)
        .or(`effective_to.is.null,effective_to.gte.${earliestToday}`)
        .order("id")
        .range(from, to),
    pageSize,
  );
  if (policiesRead.error !== null) return couldNotLoad(policiesRead.error);
  const malformed = policiesRead.data.find((p) => typeof p.country_code !== "string" || typeof p.effective_from !== "string" || !(p.effective_to === null || typeof p.effective_to === "string"));
  if (malformed) return couldNotLoad("Could not load the active leave_rules policies: a policy row is missing its country or effective dates, so nothing was posted");

  const policyIds = policiesRead.data.map((p) => p.id);
  let leaveTypeRows: LeaveTypeRow[] = [];
  if (policyIds.length > 0) {
    const typesRead = await fetchAllRows<LeaveTypeRow>(
      "the policy leave types",
      (from, to) =>
        admin
          .from("policy_leave_types")
          .select("policy_version_id, leave_type_code, accrual_method, accrual_rate_per_period, max_balance_days, min_service_days_to_accrue", { count: "exact" })
          .in("policy_version_id", policyIds)
          .order("id")
          .range(from, to),
      pageSize,
    );
    if (typesRead.error !== null) return couldNotLoad(typesRead.error);
    leaveTypeRows = typesRead.data;
  }

  const employeesRead = await fetchAllRows<PlannerEmployee>(
    "employees",
    (from, to) => admin.from("employees").select("id, company_id, country_code, hire_date, created_at", { count: "exact" }).eq("employment_status", "active").is("deleted_at", null).order("id").range(from, to),
    pageSize,
  );
  if (employeesRead.error !== null) return couldNotLoad(employeesRead.error);

  // The policy in force for each country on THAT country's local date (never one global "today": around midnight Dubai/Riyadh and Warsaw are on different dates).
  const inForce = new Map<string, PolicyRow>();
  for (const policy of policiesRead.data) {
    const localToday = getBusinessDateString(resolveCountryTimeZone(policy.country_code), now);
    if (policy.effective_from > localToday || (policy.effective_to !== null && policy.effective_to < localToday)) continue;
    if (inForce.has(policy.country_code)) return couldNotLoad(`Could not load the active leave_rules policies: two policies are in force for ${policy.country_code} on its local date, so nothing was posted`);
    inForce.set(policy.country_code, policy);
  }
  const leaveTypesByCountry = new Map<string, PlannerLeaveType[]>();
  for (const [country, policy] of inForce) leaveTypesByCountry.set(country, leaveTypeRows.filter((t) => t.policy_version_id === policy.id));
  // A country with employees but no Annual row (or no policy at all) is REPORTED, never read as "nothing due".
  const employeeCountsByCountry = new Map<string, number>();
  for (const e of employeesRead.data) employeeCountsByCountry.set(e.country_code, (employeeCountsByCountry.get(e.country_code) ?? 0) + 1);
  const policyGaps: PolicyGap[] = [];
  for (const [countryCode, count] of [...employeeCountsByCountry].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const types = leaveTypesByCountry.get(countryCode);
    if (!types) policyGaps.push({ countryCode, reason: "no_active_policy", employees: count });
    else if (!types.some((t) => t.leave_type_code === ENTITLEMENT_FORMULA_LEAVE_TYPE)) policyGaps.push({ countryCode, reason: "no_annual_leave_type", employees: count });
  }
  const noPolicy = inForce.size === 0 ? { note: "No active leave_rules policy in force anywhere: nothing to accrue." } : {};

  // Poland's entitlement needs the WHOLE effective-dated FTE history (every contract's start_date + fte_fraction), see computeAnnualLeaveEntitlementToDate.
  const contractsRead = await fetchAllRows<{ id: string; employee_id: string; start_date: string; fte_fraction: number | string }>(
    "employment contracts",
    (from, to) => admin.from("employment_contracts").select("id, employee_id, start_date, fte_fraction", { count: "exact" }).order("id").range(from, to),
    pageSize,
  );
  if (contractsRead.error !== null) return couldNotLoad(contractsRead.error);
  const fteFractionHistoryByEmployee = new Map<string, FteFractionPeriod[]>();
  const contractsByEmployee = new Map<string, FteSignatureRow[]>();
  for (const contract of contractsRead.data) {
    const list = contractsByEmployee.get(contract.employee_id) ?? [];
    list.push(contract);
    contractsByEmployee.set(contract.employee_id, list);
    const periods = fteFractionHistoryByEmployee.get(contract.employee_id) ?? [];
    periods.push({ effectiveFrom: contract.start_date, fteFraction: Number(contract.fte_fraction) });
    fteFractionHistoryByEmployee.set(contract.employee_id, periods);
  }

  // Keyed by employee:leaveType:YYYY-MM: the query window spans every known timezone, so each row's own txn_date month decides "already accrued THIS employee's local month".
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

  // Every historical Annual Leave ledger row (not just this cron's own): the "already granted" baseline must reflect EVERY grant mechanism, never inferred from the net balance.
  // Only the ANNUAL leave type is accrued by the entitlement formula (Recovery is earned only through approved attendance windows), so only its history is needed.
  const formulaCodes = [...new Set([...leaveTypesByCountry.values()].flat().filter((t) => usesEntitlementFormula(t.leave_type_code, t.accrual_method)).map((t) => t.leave_type_code))];
  let historyRows: PlannerHistoryRow[] = [];
  let confirmations: AnnualConfirmation[] = [];
  if (formulaCodes.length > 0) {
    const historyRead = await fetchAllRows<PlannerHistoryRow & { created_at?: string | null }>(
      "leave ledger history",
      (from, to) =>
        admin
          .from("leave_ledger")
          .select("id, employee_id, leave_type_code, entry_type, amount_days, reference_type, reversal_of_id, txn_date, created_at", { count: "exact" })
          .in("leave_type_code", formulaCodes)
          .order("id")
          .range(from, to),
      pageSize,
    );
    if (historyRead.error !== null) return couldNotLoad(historyRead.error);
    historyRows = historyRead.data;

    // The current Annual confirmations (one per employee at most). An unreadable table is a failed read, never "nobody is confirmed".
    const confirmationsRead = await fetchAllRows<{ id: string; employee_id: string; boundary_at: string; entitlement_covered: number | string | null; basis_missing_reason: string | null }>(
      "Annual balance confirmations",
      (from, to) =>
        admin
          .from("leave_balance_confirmations" as never)
          .select("id, employee_id, boundary_at, entitlement_covered, basis_missing_reason", { count: "exact" })
          .eq("leave_kind", "annual")
          .eq("status", "current")
          .order("id")
          .range(from, to),
      pageSize,
    );
    if (confirmationsRead.error !== null) return couldNotLoad(confirmationsRead.error);
    confirmations = confirmationsRead.data.map((c) => ({
      id: c.id,
      employeeId: c.employee_id,
      leaveTypeCode: "annual",
      boundaryAt: c.boundary_at,
      entitlementCovered: c.entitlement_covered === null ? null : Number(c.entitlement_covered),
      basisMissingReason: c.basis_missing_reason,
    }));
  }

  const fteSignatureByEmployee = new Map([...contractsByEmployee].map(([employeeId, rows]) => [employeeId, fteSignature(rows)]));
  const plan = planAnnualAccrual({ now, employees: employeesRead.data, leaveTypesByCountry, fteFractionHistoryByEmployee, fteSignatureByEmployee, alreadyAccruedKeys, balanceByKey, historyRows, confirmations });
  return { ok: true, ranAt: today, plan, policyGaps, ...noPolicy };
}
