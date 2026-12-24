import {
  COUNTRY_TIMEZONES,
  computeAnnualLeaveEntitlementToDate,
  confirmedAnnualAccrualDelta,
  explainPolandEntitlementBlock,
  getBusinessDateString,
  getBusinessMonthStartString,
  resolveCountryTimeZone,
  type FteFractionPeriod,
} from "@enginious-hr/domain";
import { fteSignature } from "@/lib/cron/fteSignature";
import { isInScope } from "@/lib/cron/eligibility";
import { classifyLedgerRows, HELD_REASON_TEXT, type AmbiguousBaseline, type AnnualConfirmation, type AnnualLeaveLedgerRow, type HeldReasonCode } from "@/lib/leaveLedger/classifyLedgerRows";

/**
 * THE planner for the monthly Annual accrual. Pure: it works only on rows the route has already read (paged, complete, fail-closed) and returns what a run would post,
 * hold, skip or block. The read-only preview (?mode=preview, legacy ?mode=preflight) and the posting run both call this one function, so the preview can never describe
 * logic the real run does not use. Nothing here reads or writes data, the clock is the `now` passed in.
 *
 * Policy rules preserved from the route this was extracted from: AE/SA/PL business-local dates, the monthly idempotency key accrual:<employee>:<type>:<YYYY-MM>, min
 * service days, FTE safeguards (Poland entitlement null => blocked with the calculator's reason), rounding (the calculator's), max_balance_days caps for a per-period rate
 * only (HR Batch 1: the maximum never reduces the Annual entitlement that is due, so 7 days carried in plus 26 newly due make 33), Annual only (Recovery
 * is never accrued by the entitlement formula), and the safe path for UNCONFIRMED employees (valid history posts the lifetime delta, anything else is held).
 * New: an employee with a current HR confirmation is owed only entitlementToDate - entitlementCovered - grantsAfterBoundary (confirmedAnnualAccrualDelta), the net balance
 * no longer limits it (HR Batch 1), and the old opening/adjustment rows the confirmation covers no longer hold them.
 */
export const ENTITLEMENT_FORMULA_LEAVE_TYPE = "annual";
const ENTITLEMENT_TO_DATE_COUNTRIES = new Set(["AE", "SA", "PL"]);
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PlannerEmployee {
  id: string;
  company_id?: string | null;
  country_code: string;
  hire_date: string;
  created_at?: string | null;
  /** Scope facts (lib/cron/eligibility.ts): the loader selects them; a fixture may leave them out. */
  employment_status?: string | null;
  deleted_at?: string | null;
}
export interface PlannerLeaveType {
  policy_version_id?: string;
  leave_type_code: string;
  accrual_method: string;
  accrual_rate_per_period: number | string | null;
  max_balance_days: number | string | null;
  min_service_days_to_accrue: number | null;
}
export type PlannerHistoryRow = Omit<AnnualLeaveLedgerRow, "amount_days"> & { amount_days: number | string; txn_date?: string | null };

export interface AccrualPosting {
  employeeId: string;
  companyId: string | null;
  leaveTypeCode: string;
  txnDate: string;
  amountDays: number;
  idempotencyKey: string;
  /** Current HR confirmation this amount was computed against (null for an unconfirmed employee on the safe path). The posting function re-checks it. */
  confirmationId: string | null;
  /** Grants the amount was computed against: after the boundary for a confirmed employee, all-time for an unconfirmed one. The posting function re-checks it. */
  grantsConsidered: number;
  maxBalanceDays: number | null;
  /** Annual ledger rows this employee had when planned: the posting function refuses an UNCONFIRMED row whose ledger changed since (stale). */
  ledgerRowCount: number;
  entitlementToDate: number | null;
  entitlementCovered: number | null;
  netBalance: number;
  /** Evidence the plan was computed from; the posting function recomputes each under the employee's lock and refuses the row as stale on any difference (QA PR #131, D3). */
  expectedHireDate: string;
  expectedCountry: string;
  expectedFteSignature: string;
  expectedPolicyVersionId: string | null;
}
export interface HeldItem extends AmbiguousBaseline {
  companyId?: string | null;
}
export interface AccountListing {
  employeeId: string;
  companyId: string | null;
  leaveTypeCode: string;
  confirmed: boolean;
  confirmationId: string | null;
  /** would_post | nothing_due | held | blocked | skipped */
  outcome: string;
  reasonCode?: HeldReasonCode;
}
export interface AnnualPlan {
  postings: AccrualPosting[];
  held: HeldItem[];
  skipped: number;
  /** Poland (or any) entitlement that cannot be computed from the contract history: reported with the calculator's own reason. */
  blocked: HeldItem[];
  /** Every formula-accrued Annual key, confirmed or not, with what this run does for it. Unconfirmed accounts are the ones HR still has to confirm. */
  accounts: AccountListing[];
  /** Set when the plan could not be trusted (never set by this planner today: reads fail closed in the route before it is called). */
  incompleteRead?: string;
}

function daysBetween(from: string, to: string): number {
  return Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

/** The country-agnostic OUTER bounds used only to bound the two bulk queries (never a per-employee decision). */
export function annualQueryWindow(now: Date): { today: string; earliestToday: string; monthStart: string } {
  const zones = Object.values(COUNTRY_TIMEZONES);
  const dates = zones.map((tz) => getBusinessDateString(tz, now)).sort();
  const months = zones.map((tz) => getBusinessMonthStartString(tz, now)).sort();
  // today = the LATEST local date anywhere, earliestToday = the EARLIEST: a policy row is read when it could be in force on any of them; the per-country local date decides.
  return { today: dates.at(-1)!, earliestToday: dates[0]!, monthStart: months[0]! };
}

export function usesEntitlementFormula(leaveTypeCode: string, accrualMethod: string): boolean {
  return leaveTypeCode === ENTITLEMENT_FORMULA_LEAVE_TYPE && (accrualMethod === "per_service_year" || accrualMethod === "annual_grant");
}

export function planAnnualAccrual(input: {
  now: Date;
  employees: readonly PlannerEmployee[];
  leaveTypesByCountry: ReadonlyMap<string, readonly PlannerLeaveType[]>;
  fteFractionHistoryByEmployee: ReadonlyMap<string, FteFractionPeriod[]>;
  /** lbc_fte_signature twin per employee (lib/cron/fteSignature.ts); an employee without contract rows is absent and hashes the empty list. */
  fteSignatureByEmployee: ReadonlyMap<string, string>;
  /** `${employee}:${leaveType}:${YYYY-MM}` of every policy_run accrual already posted. */
  alreadyAccruedKeys: ReadonlySet<string>;
  balanceByKey: ReadonlyMap<string, number>;
  historyRows: readonly PlannerHistoryRow[];
  confirmations: readonly AnnualConfirmation[];
}): AnnualPlan {
  const { now, employees, leaveTypesByCountry, fteFractionHistoryByEmployee, alreadyAccruedKeys, balanceByKey, historyRows, confirmations } = input;
  const noContractsSignature = fteSignature([]);
  const businessDateForCountry = (countryCode: string) => getBusinessDateString(resolveCountryTimeZone(countryCode), now);
  const businessMonthForCountry = (countryCode: string) => getBusinessMonthStartString(resolveCountryTimeZone(countryCode), now).slice(0, 7);

  const { grantTotalByKey, ambiguousKeys, heldReasonByKey, confirmedKeys, heldDetailByKey } = classifyLedgerRows(historyRows as unknown as AnnualLeaveLedgerRow[], confirmations);
  // No global / cross-employee baseline (QA item 3): another person's row says nothing about this one. With no grant history an UNCONFIRMED employee is released only
  // by their own record (created on/before their hire date, no other ledger row for the key); anything else stays held until HR confirms the balance.
  const keysWithAnyHistory = new Set(historyRows.map((r) => `${r.employee_id}:${r.leave_type_code}`));
  const ledgerRowCountByKey = new Map<string, number>();
  for (const r of historyRows) {
    const k = `${r.employee_id}:${r.leave_type_code}`;
    ledgerRowCountByKey.set(k, (ledgerRowCountByKey.get(k) ?? 0) + 1);
  }
  const recordCreatedOnOrBeforeHire = (employee: PlannerEmployee) => {
    if (!employee.created_at) return false;
    const created = Date.parse(employee.created_at);
    // One day of slack for a record created late on the eve of the hire date in another timezone.
    return Number.isFinite(created) && created <= Date.parse(employee.hire_date) + 2 * DAY_MS - 1;
  };

  const companyByEmployee = new Map(employees.map((e) => [e.id, e.company_id ?? null]));
  const held: HeldItem[] = [];
  const holdKey = (employeeId: string, leaveTypeCode: string, code: HeldReasonCode, detail?: string) =>
    held.push({ employeeId, leaveTypeCode, reasonCode: code, reason: detail ?? HELD_REASON_TEXT[code], companyId: companyByEmployee.get(employeeId) ?? null });
  const inScopeIds = new Set(employees.filter((e) => isInScope(e, now)).map((e) => e.id));
  for (const key of ambiguousKeys) {
    const sep = key.indexOf(":");
    // History of somebody outside the scope (left, deleted, not started) is not this job's business: no hold, no needs-attention count.
    if (!inScopeIds.has(key.slice(0, sep))) continue;
    holdKey(key.slice(0, sep), key.slice(sep + 1), heldReasonByKey.get(key) ?? "untagged_adjustment", heldDetailByKey.get(key));
  }

  const postings: AccrualPosting[] = [];
  const blocked: HeldItem[] = [];
  const accounts: AccountListing[] = [];
  let skipped = 0;

  for (const employee of employees) {
    // ONE scope rule (twin of lbc_employee_in_scope): somebody outside it is never planned, held or listed, whatever their confirmation state.
    if (!isInScope(employee, now)) continue;
    const employeeToday = businessDateForCountry(employee.country_code);
    const employeeAccrualMonth = businessMonthForCountry(employee.country_code);
    const leaveTypes = leaveTypesByCountry.get(employee.country_code) ?? [];
    for (const leaveType of leaveTypes) {
      const key = `${employee.id}:${leaveType.leave_type_code}`;
      const isFormula = usesEntitlementFormula(leaveType.leave_type_code, leaveType.accrual_method) && ENTITLEMENT_TO_DATE_COUNTRIES.has(employee.country_code);
      const confirmation = isFormula ? confirmedKeys.get(key) : undefined;
      const listing: AccountListing | null = isFormula
        ? { employeeId: employee.id, companyId: employee.company_id ?? null, leaveTypeCode: leaveType.leave_type_code, confirmed: !!confirmation, confirmationId: confirmation?.confirmationId ?? null, outcome: "skipped" }
        : null;
      if (listing) accounts.push(listing);
      const finish = (outcome: string, reasonCode?: HeldReasonCode) => {
        if (listing) {
          listing.outcome = outcome;
          if (reasonCode) listing.reasonCode = reasonCode;
        }
      };

      if (alreadyAccruedKeys.has(`${key}:${employeeAccrualMonth}`)) {
        skipped += 1;
        finish("nothing_due");
        continue;
      }
      const minServiceDays = leaveType.min_service_days_to_accrue;
      if (minServiceDays !== null && daysBetween(employee.hire_date, employeeToday) < minServiceDays) {
        skipped += 1;
        finish("skipped");
        continue;
      }

      // null/absent = the policy has no cap. 0 is a cap of 0 (nothing may accrue), never "no cap"; a value that is not a number >= 0 blocks the row (the database compares the cap it re-reads with this one).
      const maxBalance = leaveType.max_balance_days === null || leaveType.max_balance_days === undefined ? null : Number(leaveType.max_balance_days);
      if (maxBalance !== null && (!Number.isFinite(maxBalance) || maxBalance < 0)) {
        skipped += 1;
        blocked.push({ employeeId: employee.id, leaveTypeCode: leaveType.leave_type_code, reason: "the policy's maximum balance is not a valid number", companyId: employee.company_id ?? null });
        finish("blocked");
        continue;
      }
      const currentBalance = balanceByKey.get(key) ?? 0;

      let amount: number;
      let entitlementToDate: number | null = null;
      let entitlementCovered: number | null = null;
      let grantsConsidered = 0;
      let confirmationId: string | null = null;
      if (leaveType.accrual_method === "monthly_accrual") {
        const rate = leaveType.accrual_rate_per_period ? Number(leaveType.accrual_rate_per_period) : 0;
        if (rate <= 0) {
          skipped += 1;
          continue;
        }
        amount = maxBalance !== null ? Math.min(rate, Math.max(0, maxBalance - currentBalance)) : rate;
      } else if (isFormula) {
        if (ambiguousKeys.has(key)) {
          // At least one ledger row (or an unfinished confirmation) makes the baseline undeterminable: never guess an accrual against an unknown baseline.
          skipped += 1;
          finish("held", heldReasonByKey.get(key));
          continue;
        }
        if (!confirmation && !grantTotalByKey.has(key)) {
          // No recorded grant history. A genuine post-go-live starter is fine (their first posting is exactly the entitlement); anyone else has days taken or granted
          // before the system that nobody can see, so the whole lifetime figure must not be granted.
          if (keysWithAnyHistory.has(key) || !recordCreatedOnOrBeforeHire(employee)) {
            skipped += 1;
            holdKey(employee.id, leaveType.leave_type_code, "no_baseline_existing_employee");
            finish("held", "no_baseline_existing_employee");
            continue;
          }
        }
        const entitlementInput = {
          countryCode: employee.country_code as "AE" | "SA" | "PL",
          hireDate: employee.hire_date,
          asOfDate: employeeToday,
          fteFractionHistory: fteFractionHistoryByEmployee.get(employee.id),
        };
        entitlementToDate = computeAnnualLeaveEntitlementToDate(entitlementInput);
        if (entitlementToDate === null) {
          // The calculator itself names the reason (no FTE history, a gap or overlap, an FTE change mid-period): never guessed here.
          skipped += 1;
          blocked.push({ employeeId: employee.id, leaveTypeCode: leaveType.leave_type_code, reason: explainPolandEntitlementBlock(entitlementInput) ?? "entitlement could not be determined", companyId: employee.company_id ?? null });
          finish("blocked");
          continue;
        }
        grantsConsidered = grantTotalByKey.get(key) ?? 0;
        if (confirmation) {
          entitlementCovered = confirmation.entitlementCovered; // non-null here: a null snapshot is in ambiguousKeys and was held above
          confirmationId = confirmation.confirmationId;
          amount = confirmedAnnualAccrualDelta({ entitlementToDate, entitlementCovered: entitlementCovered as number, grantsAfterBoundary: grantsConsidered, netBalance: currentBalance, maxBalanceDays: maxBalance });
        } else {
          // HR Batch 1 (Q02, F8, LEAVE-06): the entitlement due is never cut to fit under the policy maximum (see confirmedAnnualAccrualDelta): with 7 days
          // carried in and 26 newly due, 26 are due and the balance becomes 33. Carry-over limits are applied by HR when the balance is confirmed.
          amount = entitlementToDate - grantsConsidered;
        }
      } else {
        // 'per_service_year'/'annual_grant' outside AE/SA/PL, or any other accrual_method: not silently mis-accrued, left for HR/engineering to review.
        skipped += 1;
        continue;
      }

      // NaN fails every comparison, so a malformed rate/cap would otherwise reach the insert as a NaN amount: skip just this row.
      if (!Number.isFinite(amount) || amount <= 0) {
        skipped += 1;
        finish("nothing_due");
        continue;
      }
      // The posting function refuses a single row above 60 days. That only happens for someone with no confirmed baseline (a lifetime backlog): hold them visibly instead of failing the run each month.
      if (amount > 60) {
        skipped += 1;
        holdKey(employee.id, leaveType.leave_type_code, "amount_exceeds_single_posting");
        finish("held", "amount_exceeds_single_posting");
        continue;
      }
      // Future-hire safeguard (twin of leave_accrual_post_batch): an employee WITHOUT a current Annual confirmation is held for Annual, even with a clean history or a genuine zero
      // starter. A hire that has not started yet never reaches this point (outside the scope above). Confirmed employees and the other leave kind are unaffected.
      if (leaveType.leave_type_code === ENTITLEMENT_FORMULA_LEAVE_TYPE && !confirmedKeys.has(key)) {
        skipped += 1;
        holdKey(employee.id, leaveType.leave_type_code, "confirmation_pending");
        finish("held", "confirmation_pending");
        continue;
      }
      postings.push({
        employeeId: employee.id,
        companyId: employee.company_id ?? null,
        leaveTypeCode: leaveType.leave_type_code,
        txnDate: employeeToday,
        amountDays: amount,
        idempotencyKey: `accrual:${employee.id}:${leaveType.leave_type_code}:${employeeAccrualMonth}`,
        confirmationId,
        grantsConsidered,
        maxBalanceDays: maxBalance,
        ledgerRowCount: ledgerRowCountByKey.get(key) ?? 0,
        entitlementToDate,
        entitlementCovered,
        netBalance: currentBalance,
        expectedHireDate: employee.hire_date,
        expectedCountry: employee.country_code,
        expectedFteSignature: input.fteSignatureByEmployee.get(employee.id) ?? noContractsSignature,
        expectedPolicyVersionId: leaveType.policy_version_id ?? null,
      });
      finish("would_post");
    }
  }
  return { postings, held, skipped, blocked, accounts };
}
