import {
  computeAnnualLeaveEntitlementToDate,
  explainPolandEntitlementBlock,
  type FteFractionPeriod,
} from "./annualLeaveEntitlement";

/**
 * Leave balance confirmation: the pure rules shared by the HR "Confirm leave balances" action, the monthly Annual accrual route and their tests.
 * Nothing here reads or writes data. The cumulative entitlement is ALWAYS the existing country calculator (computeAnnualLeaveEntitlementToDate); this file only
 * decides what to snapshot at a confirmation and what a later run may add on top of it.
 *
 * Two ways to confirm an Annual figure (the owner's wording):
 *   fresh_start       a new starter with no earlier grants: the entitlement due ON the joining date (whatever the country's policy gives that day, possibly 0)
 *                     is granted by the confirmation itself, then the HR figure (usually 0 more) is the balance.
 *   imported_balance  the HR figure is the days remaining through the date and ALREADY includes any grant up to that date: nothing is granted on top.
 * In both cases `entitlementCovered` is the cumulative entitlement through the confirmed date: the baseline later runs subtract. It is independent of the
 * remaining days (days spent, old opening balances and old adjustments never change it).
 */
export type ConfirmationMode = "fresh_start" | "imported_balance";

export interface ConfirmationBasisInput {
  countryCode: string;
  hireDate: string;
  /** The employee's local calendar date the HR figure is "through". */
  confirmedThrough: string;
  mode: ConfirmationMode;
  fteFractionHistory?: readonly FteFractionPeriod[];
}

export type ConfirmationBasis =
  | {
      ok: true;
      /** Cumulative entitlement already covered through `confirmedThrough` (the snapshot stored with the confirmation). */
      entitlementCovered: number;
      /** Days the confirmation itself must grant (fresh_start only: the entitlement due on the joining date). 0 for imported_balance. */
      grantDue: number;
      basis: { calculator: "computeAnnualLeaveEntitlementToDate"; countryCode: string; hireDate: string; asOf: string; mode: ConfirmationMode; fteHistoryPeriods: number };
    }
  | { ok: false; reason: string };

const SUPPORTED = new Set(["AE", "SA", "PL"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function computeConfirmationBasis(input: ConfirmationBasisInput): ConfirmationBasis {
  const { countryCode, hireDate, confirmedThrough, mode } = input;
  if (!SUPPORTED.has(countryCode)) return { ok: false, reason: `Automatic Annual Leave is only defined for AE, SA and PL; ${countryCode || "no country"} stays manual.` };
  if (!DATE.test(hireDate) || !DATE.test(confirmedThrough)) return { ok: false, reason: "The hire date and the confirmation date must be calendar dates." };
  if (confirmedThrough < hireDate) return { ok: false, reason: "The confirmation date cannot be before the hire date: nothing accrues before employment." };
  if (mode === "fresh_start" && confirmedThrough !== hireDate) return { ok: false, reason: "A fresh start is confirmed on the joining date. For a later date, confirm the figure the person actually has." };
  const calcInput = { countryCode: countryCode as "AE" | "SA" | "PL", hireDate, asOfDate: confirmedThrough, fteFractionHistory: input.fteFractionHistory };
  const covered = computeAnnualLeaveEntitlementToDate(calcInput);
  if (covered === null) return { ok: false, reason: explainPolandEntitlementBlock(calcInput) ?? "The entitlement could not be determined from the contract history." };
  return {
    ok: true,
    entitlementCovered: covered,
    grantDue: mode === "fresh_start" ? covered : 0,
    basis: { calculator: "computeAnnualLeaveEntitlementToDate", countryCode, hireDate, asOf: confirmedThrough, mode, fteHistoryPeriods: input.fteFractionHistory?.length ?? 0 },
  };
}

/**
 * The Annual days a run may add for ONE confirmed employee: only the entitlement earned AFTER the confirmed date, less grants already credited after the
 * confirmation's ledger boundary. Negative or zero results post nothing. Never tops up to lifetime entitlement. Since HR Batch 1 the policy maximum
 * no longer reduces this amount (see the note inside).
 */
export function confirmedAnnualAccrualDelta(i: { entitlementToDate: number; entitlementCovered: number; grantsAfterBoundary: number; netBalance: number; maxBalanceDays: number | null }): number {
  const owed = i.entitlementToDate - i.entitlementCovered - i.grantsAfterBoundary;
  if (!Number.isFinite(owed) || owed <= 0) return 0;
  // HR Batch 1 (owner answer Q02, Session A F8, audit LEAVE-06): the policy maximum does NOT reduce the entitlement that is due. It used to limit the
  // "room" left under the maximum by the net balance, so days carried in from an earlier year suppressed the same number of new days (7 carried with a
  // maximum of 26 posted 19 instead of 26, leaving 26 instead of 33). The full entitlement due is posted; carry-over limits are applied by HR when the
  // balance is confirmed, never by silently withholding entitlement. netBalance and maxBalanceDays stay in the input (callers and the wire row still
  // carry them) and are deliberately not used here.
  return owed;
}

/** Signed difference between the HR figure and the ledger figure through the date (what a confirmation posts). Rounded to the ledger's two decimals. */
export function confirmationDelta(hrFigure: number, ledgerFigureThroughDate: number): number {
  return Math.round((hrFigure - ledgerFigureThroughDate) * 100) / 100;
}
