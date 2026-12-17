import { isAffectedRun, isAutoEncashmentLine } from "@/lib/actions/payroll-encashment-hold";
import { formatGrandTotal, formatSubtotal } from "./currency-totals";

// Totals for a run that may hold automatic leave-encashment lines. Days are never money: those lines are left out of every monetary sum, and an affected total says it is partial.
// A run without such lines renders exactly as before (currency-totals.ts).
type L = { amount: string | number; currency: string; component_code: string; source_reference_type?: string | null };

export const PARTIAL = "partial, leave encashment pending";

export function monetaryLines<T extends L>(lines: readonly T[]): T[] {
  return lines.filter((l) => !isAutoEncashmentLine(l));
}

/** Employee subtotal. Affected: "AED 6000.00 (partial, leave encashment pending)"; nothing monetary: "No monetary amount yet (leave encashment pending)". */
export function employeeSubtotalText(lines: readonly L[]): string {
  if (!isAffectedRun(lines)) return formatSubtotal(lines);
  const money = monetaryLines(lines);
  return money.length === 0 ? "No monetary amount yet (leave encashment pending)" : `${formatSubtotal(money)} (${PARTIAL})`;
}

/** Run total (per currency when mixed). Affected: marked incomplete; with no monetary line at all it says no total is available rather than showing 0. */
export function runTotalText(lines: readonly L[]): string {
  if (!isAffectedRun(lines)) return formatGrandTotal(lines);
  const money = monetaryLines(lines);
  return money.length === 0 ? "not available (leave encashment pending)" : `${formatGrandTotal(money)} (${PARTIAL})`;
}

/** The stored day quantity for an automatic encashment line, never with a currency. */
export function encashmentLineText(amount: string | number): string {
  const n = Number(amount);
  return `${n} ${n === 1 ? "day" : "days"} - amount pending`;
}
