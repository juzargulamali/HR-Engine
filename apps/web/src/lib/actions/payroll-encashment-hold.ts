// Temporary owner decision: days are never money. A payroll run that holds an AUTOMATICALLY generated leave-encashment line (the days quantity copied into "amount" by
// generate_payroll_export_lines, supabase/migrations/20261022000000_full_payroll_table.sql:167) is "affected": it can be opened and reviewed, but not submitted, approved or marked sent
// until an approved monetary basis exists. The marker is the line's OWN stored data (never a client flag); the database enforces the same rule (proposal payroll_encashment_hold.sql).
// This file is plain TypeScript (no "use server") so the page and the actions share one definition.

export const ENCASHMENT_PENDING_NOTE = "An approved monetary basis for leave encashment is pending.";
export const HOLD_ERROR = `This payroll run is on hold: it contains leave encashment recorded in days. ${ENCASHMENT_PENDING_NOTE} It cannot be submitted, approved or marked as sent yet.`;
export const ENCASHMENT_LINE_KEPT = "This leave encashment line cannot be removed while its leave entry is unresolved. The run stays on hold. Rejecting the run or deleting the whole draft only starts it again, and the line comes back and holds again until an approved monetary basis for leave encashment exists.";
export const ENCASHMENT_QUANTITY_FIXED = "The days on an automatic leave encashment line come from the leave entry and cannot be edited here.";
export const HOLD_COULD_NOT_CHECK = "Could not check whether this payroll run contains leave encashment, so nothing was changed. Reload and try again.";

type Marked = { component_code: string; source_reference_type?: string | null };

/** Automatic leave-encashment line: the component, or its leave-ledger source. A genuine monetary line (bonus, reimbursement, ...) with amount 3 matches neither. */
export function isAutoEncashmentLine(line: Marked): boolean {
  return line.component_code === "leave_encashment" || line.source_reference_type === "leave_ledger";
}

export function isAffectedRun(lines: readonly Marked[]): boolean {
  return lines.some(isAutoEncashmentLine);
}

/** "3 days" / "1.5 days" - the stored quantity, never labelled with a currency. */
export function formatEncashmentDays(amount: string | number): string {
  const n = Number(amount);
  return `${n} ${n === 1 ? "day" : "days"}`;
}

type Reader = {
  from: (table: string) => { select: (cols: string) => { eq: (col: string, v: string) => PromiseLike<{ data: unknown; error: { message: string } | null }> } };
};

/** "ok" with the answer, or "unknown" when the lines could not be read (the caller must refuse, never assume unaffected). */
export async function checkEncashmentHold(supabase: unknown, runId: string): Promise<{ state: "ok"; affected: boolean } | { state: "unknown" }> {
  const { data, error } = await (supabase as Reader).from("payroll_export_lines").select("component_code, source_reference_type").eq("run_id", runId);
  if (error) return { state: "unknown" };
  if (data !== null && !Array.isArray(data)) return { state: "unknown" };
  return { state: "ok", affected: isAffectedRun((data as Marked[] | null) ?? []) };
}
