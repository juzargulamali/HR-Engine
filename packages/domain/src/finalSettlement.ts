/**
 * computeFinalSettlement() — docs/05-automation-rules.md §5.2. Composes
 * unused-leave encashment, pending approved reimbursements, and an
 * end-of-service/severance amount into one settlement figure at
 * termination. Every number that varies by country lives in the resolved
 * `end_of_service_benefit` policy payload (docs/02-database-schema.md
 * §2.4), never in this function — a Poland-only notice-pay rule and a
 * UAE-style tiered gratuity rule are both just a different `tiers` array.
 *
 * The saved, reviewed statement is worked out by the database (migration
 * 20270126000800, fss_evaluate), which applies the same tier arithmetic and
 * shows a figure only when a reviewer has validated the method for the
 * company and country. This function remains the reference for that
 * arithmetic; it never returns zero for a missing policy.
 *
 * Deliberately simple and country-agnostic: the tiered "N days of the daily
 * rate per year of service, up to a threshold, then a different rate after
 * it" shape covers UAE-style gratuity structurally, but is NOT a verified
 * implementation of any specific country's law — same disclaimer as the
 * seeded draft policies in supabase/seed.sql. Legal review before go-live.
 */

import { addMonthsClamped } from "./addMonthsClamped";
import {
  completedMonthsBetween,
  computeAnnualLeaveEntitlementToDate,
  computePolandAnnualLeaveEntitlementAtTermination,
  explainPolandTerminationEntitlementBlock,
  type FteFractionPeriod,
} from "./annualLeaveEntitlement";

export interface EosbTier {
  /** Years of service this tier's rate applies up to, or null for the open-ended final tier. */
  upToYears: number | null;
  daysPerYear: number;
}

export interface EosbPolicyPayload {
  tiers: readonly EosbTier[];
}

export interface FinalSettlementInput {
  hireDate: string;
  terminationDate: string;
  /** One day's pay, derived from compensation_details.base_salary by the caller. */
  dailyRate: number;
  /**
   * The wage basis used for unused-leave encashment specifically. Enginious
   * settles unused Annual Leave using basic salary where legally
   * permitted (UAE); where mandatory local law requires another wage
   * basis or statutory formula (e.g. Poland's pecuniary-equivalent
   * calculation, or Saudi's statutory wage basis), the caller resolves
   * that figure and passes it here instead. Defaults to `dailyRate` —
   * every existing call site (basic-salary-only) is unaffected by this
   * field's addition.
   */
  leaveEncashmentDailyRate?: number;
  /** Unused leave balance at termination (leave_balances), in days. */
  unusedLeaveDays: number;
  /** Sum of reimbursement_claims.total_amount for claims already approved but not yet paid. */
  pendingApprovedReimbursements: number;
  /** Sum of employee_loans.amount still outstanding — netted against the payout, not added to it. */
  outstandingLoans: number;
  /** Resolved end_of_service_benefit policy payload as of terminationDate, or null if unconfigured. */
  eosbPolicy: EosbPolicyPayload | null;
}

export interface FinalSettlementResult {
  yearsOfService: number;
  leaveEncashmentAmount: number;
  /** null = withheld: no end-of-service policy was supplied. A missing method is never shown as zero. */
  eosbAmount: number | null;
  pendingReimbursementsAmount: number;
  loanDeductionsAmount: number;
  /** null whenever a component is withheld: a total that leaves a component out is not a total. */
  totalAmount: number | null;
}

const DAYS_PER_YEAR = 365.25;

function computeYearsOfService(hireDate: string, terminationDate: string): number {
  const days = (Date.parse(terminationDate) - Date.parse(hireDate)) / (24 * 60 * 60 * 1000);
  return Math.max(0, days / DAYS_PER_YEAR);
}

function computeEosbAmount(yearsOfService: number, dailyRate: number, policy: EosbPolicyPayload | null): number | null {
  if (!policy || policy.tiers.length === 0) return null;

  let remainingYears = yearsOfService;
  let yearsConsumed = 0;
  let totalDays = 0;

  for (const tier of policy.tiers) {
    if (remainingYears <= 0) break;
    const tierCapacity = tier.upToYears === null ? remainingYears : Math.max(0, tier.upToYears - yearsConsumed);
    const yearsInTier = Math.min(remainingYears, tierCapacity);
    totalDays += yearsInTier * tier.daysPerYear;
    remainingYears -= yearsInTier;
    yearsConsumed += yearsInTier;
  }

  return round2(totalDays * dailyRate);
}

function round2(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function computeFinalSettlement(input: FinalSettlementInput): FinalSettlementResult {
  const yearsOfService = computeYearsOfService(input.hireDate, input.terminationDate);
  const leaveEncashmentAmount = round2(Math.max(0, input.unusedLeaveDays) * (input.leaveEncashmentDailyRate ?? input.dailyRate));
  const eosbAmount = computeEosbAmount(yearsOfService, input.dailyRate, input.eosbPolicy);
  const pendingReimbursementsAmount = round2(Math.max(0, input.pendingApprovedReimbursements));
  const loanDeductionsAmount = round2(Math.max(0, input.outstandingLoans));

  return {
    yearsOfService: Math.round(yearsOfService * 100) / 100,
    leaveEncashmentAmount,
    eosbAmount,
    pendingReimbursementsAmount,
    loanDeductionsAmount,
    totalAmount: eosbAmount === null ? null : round2(leaveEncashmentAmount + eosbAmount + pendingReimbursementsAmount - loanDeductionsAmount),
  };
}

// -----------------------------------------------------------------------------
// Exit leave: what is due through the last employment date, against what was credited
// -----------------------------------------------------------------------------

/** Shown wherever the repository holds no validated rule for a figure. Never replaced by a number. */
export const SETTLEMENT_METHOD_NOT_VALIDATED = "method not validated: local payroll reviewer and HR owner to confirm";

export interface ExitLeaveLedgerRow {
  id: string;
  /** leave_ledger.txn_date ('YYYY-MM-DD'). */
  txnDate: string;
  entryType: string;
  amountDays: number;
  referenceType: string | null;
  reversalOfId: string | null;
}

export interface ExitLeaveReconciliationInput {
  countryCode: string;
  /** First day of the CURRENT employment period. Entries dated before it belong to an earlier period and are never counted again. */
  periodStart: string;
  /** The effective last employment date; null when it is not recorded. */
  lastEmploymentDate: string | null;
  /** Poland only: contract history, as the entitlement calculator needs it. */
  fteFractionHistory?: readonly FteFractionPeriod[];
  /** Every Annual Leave ledger row for the person (all periods). */
  ledgerRows: readonly ExitLeaveLedgerRow[];
}

export interface ExitLeaveReconciliation {
  /** 'reconciled' = credits equal what is due; 'difference' = they differ (HR reconciles; nothing is posted automatically); 'needs_reconciliation' = it could not be compared. */
  status: "reconciled" | "difference" | "needs_reconciliation";
  /** Net ledger balance of the current employment period only. */
  balanceDays: number;
  /** Net days dated before the current period: reported apart, never added to the figure. */
  earlierPeriodDays: number;
  /** What the country's posting rule gives through the last day, or null when it cannot be derived. */
  entitlementThroughExit: number | null;
  /** Entitlement credits posted inside the current period, or null when the record cannot be classified. */
  creditedDays: number | null;
  /** entitlementThroughExit - creditedDays: positive = earned and not posted; negative = posted and not earned. */
  differenceDays: number | null;
  /** UAE and Saudi Arabia: the days after the last whole step the rule credits. The repository holds no validated rule for them, so there is no number. */
  partPeriod: { from: string; to: string; note: string } | null;
  reasons: string[];
}

const EXIT_LEAVE_GRANT_TYPES = new Set(["accrual", "carryover"]);
const isExitLeaveGrant = (r: ExitLeaveLedgerRow) => EXIT_LEAVE_GRANT_TYPES.has(r.entryType) || (r.entryType === "adjustment" && r.referenceType === "termination_settlement");

/**
 * Compares the Annual Leave a leaver is due through the last employment date with what the ledger credited, for one employment period.
 * It posts nothing and returns no money figure. The entitlement comes from the same calculators the monthly posting uses (UAE, Saudi Arabia) and
 * from Poland's through-exit-date proportional calculation; any other country, a missing date, or a ledger that cannot be classified gives
 * 'needs_reconciliation' with the reason, never zero. The database applies the same comparison when it builds the statement (fss_collect).
 */
export function reconcileExitLeave(input: ExitLeaveReconciliationInput): ExitLeaveReconciliation {
  const { countryCode, periodStart, lastEmploymentDate } = input;
  const inPeriod = input.ledgerRows.filter((r) => r.txnDate >= periodStart);
  const earlier = input.ledgerRows.filter((r) => r.txnDate < periodStart);
  const sum = (rows: readonly ExitLeaveLedgerRow[]) => Math.round(rows.reduce((t, r) => t + r.amountDays, 0) * 100) / 100;
  const reasons: string[] = [];
  const result: ExitLeaveReconciliation = {
    status: "needs_reconciliation",
    balanceDays: sum(inPeriod),
    earlierPeriodDays: sum(earlier),
    entitlementThroughExit: null,
    creditedDays: null,
    differenceDays: null,
    partPeriod: null,
    reasons,
  };
  if (earlier.length > 0) reasons.push(`${result.earlierPeriodDays} day(s) dated before this employment period are not included; payment is not tracked in OS, so HR and Finance must reconcile them`);

  if (!lastEmploymentDate) {
    reasons.push("the last employment date is not recorded");
    return result;
  }
  if (lastEmploymentDate < periodStart) {
    reasons.push("the last employment date is before the start of the employment period");
    return result;
  }

  if (countryCode === "AE" || countryCode === "SA") {
    result.entitlementThroughExit = computeAnnualLeaveEntitlementToDate({ countryCode, hireDate: periodStart, asOfDate: lastEmploymentDate });
    const months = completedMonthsBetween(periodStart, lastEmploymentDate);
    const lastStep = countryCode === "AE" && months < 12 ? addMonthsClamped(periodStart, months) : addMonthsClamped(periodStart, Math.floor(months / 12) * 12);
    if (lastStep < lastEmploymentDate) result.partPeriod = { from: lastStep, to: lastEmploymentDate, note: SETTLEMENT_METHOD_NOT_VALIDATED };
  } else if (countryCode === "PL") {
    const plInput = { hireDate: periodStart, terminationDate: lastEmploymentDate, fteFractionHistory: input.fteFractionHistory };
    result.entitlementThroughExit = computePolandAnnualLeaveEntitlementAtTermination(plInput);
    if (result.entitlementThroughExit === null) reasons.push(explainPolandTerminationEntitlementBlock(plInput) ?? "the Poland entitlement could not be determined");
  } else {
    reasons.push(`leave entitlement for ${countryCode}: ${SETTLEMENT_METHOD_NOT_VALIDATED}`);
  }

  // Credits: the same classification the monthly posting uses. A manual adjustment or an opening balance is not a credit and makes the record unclassifiable.
  const byId = new Map(input.ledgerRows.map((r) => [r.id, r]));
  let credited = 0;
  let classifiable = true;
  for (const r of inPeriod) {
    if (isExitLeaveGrant(r)) credited += r.amountDays;
    else if (r.entryType === "adjustment") {
      classifiable = false;
      reasons.push("the leave record holds an opening balance or a manual adjustment that HR has not confirmed");
    } else if (r.entryType === "reversal") {
      const original = r.reversalOfId ? byId.get(r.reversalOfId) : undefined;
      if (!original) {
        classifiable = false;
        reasons.push("the leave record holds a reversal whose original entry cannot be found");
      } else if (isExitLeaveGrant(original)) credited += r.amountDays;
    }
  }
  if (classifiable) result.creditedDays = Math.round(credited * 100) / 100;

  if (result.entitlementThroughExit !== null && result.creditedDays !== null) {
    result.differenceDays = Math.round((result.entitlementThroughExit - result.creditedDays) * 100) / 100;
    result.status = result.differenceDays === 0 ? "reconciled" : "difference";
  }
  return result;
}

/** Plain names for the groups of inputs a saved statement version records (the database reports which groups changed since a version was saved). */
export const SETTLEMENT_INPUT_LABELS: Record<string, string> = {
  employee: "employment dates or status",
  compensation: "pay",
  compensation_records: "pay records",
  leave: "the leave record or its confirmation",
  rate_input: "the daily rate entered for exit leave",
  claims: "claims or their payroll run",
  loans: "loans or cash advances",
  eosb_policy: "the end-of-service policy",
  validations: "a validated method",
};

/** Plain status of a saved statement version. "Approved" is a liability decision only: nothing here says anything was paid. */
export const SETTLEMENT_VERSION_STATUS_LABELS: Record<string, string> = {
  hr_confirmed: "HR confirmed: waiting for the Finance check",
  finance_checked: "Finance checked: waiting for executive approval",
  approved: "Approved liability (payment not tracked in OS)",
  reopened: "Reopened: kept for the record",
};
