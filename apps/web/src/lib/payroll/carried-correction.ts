/**
 * A leave pay correction carried from an earlier month (payroll_export_lines.source_reference_type = 'leave_pay_adjustment').
 * The generator writes it from the record Finance verified (leave_payroll_adjustments); nobody edits or removes the line itself.
 * If the figure is wrong, a Finance person who is not the person it concerns withdraws its source with a reason, in Approvals.
 * The database refuses the direct write as well (trigger payroll_lines_carried_lock, hint carried_correction_locked); these words
 * are what the run page and the two line actions say first. Nothing here computes pay.
 */
type Marked = { source_reference_type?: string | null };

export const CARRIED_CORRECTIONS_HREF = "/approvals#leave-pay-differences";

export function isCarriedCorrectionLine(line: Marked): boolean {
  return line.source_reference_type === "leave_pay_adjustment";
}

export const CARRIED_LINE_LOCKED =
  "This line is a leave pay correction carried from an earlier month. Its employee, amount and currency are the record Finance verified, so it cannot be changed or removed here. If it is wrong, a Finance person (not the person it is about) withdraws it with a reason in Approvals, under \"Leave pay differences\". Nothing was changed.";

/** Which way the money goes, from the sign the generator stored. */
export function carriedDirectionWords(amount: number | string): string {
  return Number(amount) < 0 ? "Recovery from pay" : "Owed to the employee";
}

/** The count of leave pay differences holding a month, in words. */
export function leavePayHoldWords(n: number): string {
  return n === 1 ? "Finance recorded a leave pay difference for this month that is not settled." : `Finance recorded ${n} leave pay differences for this month that are not settled.`;
}
