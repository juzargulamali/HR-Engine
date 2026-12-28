import { getBusinessDateString, resolveCountryTimeZone, type FteFractionPeriod } from "@enginious-hr/domain";
import type { createAdminClient } from "@/lib/supabase/admin";
import { fteSignature, type FteSignatureRow } from "@/lib/cron/fteSignature";
import { fetchAllRows, DEFAULT_PAGE_SIZE } from "@/lib/cron/paging";
import { annualQueryWindow, ENTITLEMENT_FORMULA_LEAVE_TYPE, planAnnualAccrual, usesEntitlementFormula, type AnnualPlan, type PlannerEmployee, type PlannerHistoryRow, type PlannerLeaveType } from "@/lib/cron/annualAccrualPlanner";
import { countServiceReview, isInScope, type ServiceReviewCount } from "@/lib/cron/eligibility";
import type { AnnualConfirmation } from "@/lib/leaveLedger/classifyLedgerRows";

/**
 * The reads behind the Annual accrual planner, shared by the cron route (preview and real run) and the owner's private review, so there is ONE load and ONE planner.
 * Every bulk read is paged and fails closed (see loadAndPlan).
 */
type EmploymentStartRow = PlannerEmployee & { employment_type?: string | null; employment_start_date?: string | null };

/**
 * Internships (row 110): an intern without a mandatory Annual entitlement is not accrued for, and a continuously converted intern counts from the employment start date, never the
 * original hire date. The database says who; it is asked only when such a person is in the list.
 */
async function applyEntitlementStarts(admin: unknown, rows: PlannerEmployee[]): Promise<{ data: PlannerEmployee[]; error: null } | { data: null; error: string }> {
  if (!(rows as EmploymentStartRow[]).some((e) => e.employment_type === "intern" || e.employment_start_date)) return { data: rows, error: null };
  const client = admin as { rpc: (fn: string, args: object) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
  const { data, error } = await client.rpc("ic_entitlement_exceptions", {});
  if (error || !Array.isArray(data)) return { data: null, error: `Could not load the internship entitlement exceptions: ${error?.message ?? "no data"}` };
  const byId = new Map((data as { employee_id: string; entitlement_start: string; eligible: boolean }[]).map((r) => [r.employee_id, r]));
  return { data: rows.flatMap((e) => { const x = byId.get(e.id); return !x ? [e] : x.eligible ? [{ ...e, hire_date: x.entitlement_start }] : []; }), error: null };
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
/**
 * `serviceReview`: people recorded as on leave or suspended (counted apart). Nothing is posted for them and they are not silently dropped: whether the period
 * counts as service is HR's review, so they are reported as waiting for it (see lib/cron/eligibility.ts).
 */
export type Loaded = { ok: true; plan: AnnualPlan; ranAt: string; note?: string; policyGaps: PolicyGap[]; serviceReview: ServiceReviewCount } | { ok: false; error: string };

/**
 * Every bulk read is paged (stable order, exact count) and fails closed: a failed or truncated read returns "could not load" BEFORE anything is posted — never a silent
 * empty/partial map that would bypass the balance cap or re-grant days already posted. The planner is then a pure function of what was read.
 */
export async function loadAndPlan(admin: ReturnType<typeof createAdminClient>, now: Date): Promise<Loaded> {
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

  const readEmployees = (columns: string) => fetchAllRows<PlannerEmployee>(
    "employees",
    (from, to) => admin.from("employees").select(columns, { count: "exact" }).in("employment_status", ["active", "on_leave", "suspended"]).is("deleted_at", null).order("id").range(from, to) as never,
    pageSize,
  );
  const columns = "id, company_id, country_code, hire_date, created_at, employment_status, deleted_at";
  let employeesRead = await readEmployees(`${columns}, employment_type, employment_start_date`);
  // Before database update 109 the employment start column does not exist: everyone then counts from the hire date, as before.
  if (employeesRead.error !== null && /employment_start_date/.test(employeesRead.error)) employeesRead = await readEmployees(columns);
  if (employeesRead.error !== null) return couldNotLoad(employeesRead.error);
  const entitled = await applyEntitlementStarts(admin, employeesRead.data);
  if (entitled.error !== null) return couldNotLoad(entitled.error);
  // ONE scope rule (lib/cron/eligibility.ts, twin of lbc_employee_in_scope): a future starter is not a person to accrue for and not a policy gap either, so they are dropped HERE, before any country or gap counting.
  const inScopeEmployees = entitled.data.filter((e) => isInScope(e, now));
  // On leave and suspended people are read too (they used to be left out of the read, so nobody saw them): never accrued for by this run, counted apart for HR's service review.
  const serviceReview = countServiceReview(entitled.data, now);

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
  for (const e of inScopeEmployees) employeeCountsByCountry.set(e.country_code, (employeeCountsByCountry.get(e.country_code) ?? 0) + 1);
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
  }

  // The current Annual confirmations (one per employee at most), always read: an employee without one is held for Annual (confirmation_pending), whatever the policy method. An unreadable table is a failed read, never "nobody is confirmed".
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
  const confirmations: AnnualConfirmation[] = confirmationsRead.data.map((c) => ({
    id: c.id,
    employeeId: c.employee_id,
    leaveTypeCode: "annual",
    boundaryAt: c.boundary_at,
    entitlementCovered: c.entitlement_covered === null ? null : Number(c.entitlement_covered),
    basisMissingReason: c.basis_missing_reason,
  }));

  const fteSignatureByEmployee = new Map([...contractsByEmployee].map(([employeeId, rows]) => [employeeId, fteSignature(rows)]));
  const plan = planAnnualAccrual({ now, employees: inScopeEmployees, leaveTypesByCountry, fteFractionHistoryByEmployee, fteSignatureByEmployee, alreadyAccruedKeys, balanceByKey, historyRows, confirmations });
  return { ok: true, ranAt: today, plan, policyGaps, serviceReview, ...noPolicy };
}
