// Plain words for the reason codes stored with a payroll run (payroll_run_inclusions) and for the basis shown beside them.
// The codes are written by the database when lines are generated; nothing here computes pay.

export const REASON_WORDS: Record<string, string> = {
  in_force_whole_period: "Employed and paid on one pay record for the whole period",
  record_removed: "Employee record removed",
  left_before_period: "Left before this period",
  not_yet_joined: "Joins after this period",
  no_pay_record: "No pay record",
  no_pay_record_for_period: "No pay record in force for this period",
  joined_during_period: "Joined during this period",
  earlier_employment_before_rehire: "Worked in an earlier employment in this period, before being rehired: Finance records the salary still due, or why no salary line is due",
  left_during_period: "Left during this period",
  left_after_period: "Has left since this period",
  termination_date_missing: "Marked as left, with no leaving date",
  on_leave: "Status is On leave",
  suspended: "Status is Suspended",
  pay_changed_during_period: "Pay changed during this period",
  pay_history_unclear: "Pay history is out of order",
  basic_pay_not_positive: "Basic pay on the pay record is zero",
  exit_scheduled_during_period: "An exit is recorded with a last day in this period (not yet in effect)",
  exit_scheduled_before_period: "An exit is recorded with a last day before this period and has not been applied",
  pay_change_scheduled_not_applied: "A pay change dated in or before this period is recorded and not yet in force",
  hand_entered_pay_before_pay_change: "The pay record changed after a pay line was entered by hand",
  unpaid_internship: "Unpaid internship: no pay",
  stipend_not_set: "Paid internship with no stipend recorded",
  converted_during_period: "Converted from intern to employee during this period: Finance records the stipend part and the salary part",
  converted_from_unpaid_internship: "Converted from an unpaid internship during this period: Finance records the salary part only",
  internship_ends_during_period: "The internship ends during this period",
  internship_expired: "The internship ended before this period with no decision",
  unpaid_leave_for_stipend: "Approved unpaid leave in this period affects the stipend",
  stipend_awaiting_finance: "Exceptional stipend not yet reviewed by Finance",
};

export const NOTE_WORDS: Record<string, string> = {
  no_linked_account: "No sign-in account is linked to this employee record",
};

export const OUTCOME_WORDS: Record<string, string> = {
  included: "Included",
  excluded: "Not on this run",
  needs_review: "Finance review",
  no_salary_line_after_review: "No salary line (Finance review)",
  not_recorded: "Not recorded (run generated before reasons were kept)",
};

export const reasonWords = (codes: readonly string[] | null | undefined): string => (codes ?? []).map((c) => REASON_WORDS[c] ?? c.replace(/_/g, " ")).join("; ");
export const noteWords = (codes: readonly string[] | null | undefined): string => (codes ?? []).map((c) => NOTE_WORDS[c] ?? c.replace(/_/g, " ")).join("; ");

type Pay = { effective_from?: string; basic_salary?: number | string; other_allowance?: number | string | null; currency?: string };
export type InclusionBasis = {
  period_start?: string; period_end?: string; employment_status?: string; hire_date?: string; termination_date?: string;
  pay?: Pay; pay_at_period_start?: Pay; current_pay_effective_from?: string;
  scheduled_last_day?: string; scheduled_pay_change_from?: string; pay_when_entered_by_hand?: Pay;
  earlier_period_start?: string; earlier_last_day?: string; rehired_from?: string; earlier_settlement_approved?: boolean;
  also_in_period?: string;
};

const money = (p: Pay): string => {
  const basic = `${p.currency ?? ""} ${Number(p.basic_salary ?? 0).toFixed(2)}`.trim();
  const other = p.other_allowance !== null && p.other_allowance !== undefined && Number(p.other_allowance) > 0 ? ` plus other allowance ${Number(p.other_allowance).toFixed(2)}` : "";
  return `${basic}${other}`;
};

/** The facts a decision rests on, as short sentences: dates first, then the pay record(s). Full monthly figures only; nothing is prorated. */
export function basisLines(basis: InclusionBasis | null | undefined): string[] {
  const b = basis ?? {};
  const out: string[] = [];
  if (b.period_start && b.period_end) out.push(`Period ${b.period_start} to ${b.period_end}`);
  if (b.hire_date) out.push(`Joined ${b.hire_date}`);
  if (b.termination_date) out.push(`Left ${b.termination_date}`);
  if (b.rehired_from) out.push(`Earlier employment ${b.earlier_period_start} to ${b.earlier_last_day}; rehired from ${b.rehired_from}. Pay shown is the pay record in force for this period`);
  if (b.also_in_period) out.push(`Another employment also falls in this period: ${b.also_in_period}. Each keeps its own terms; the salary line is divided in the first salary check`);
  if (b.earlier_settlement_approved) out.push("A final settlement was approved for that exit. It does not by itself show that this period's salary was paid: check before recording an amount");
  if (b.employment_status && b.employment_status !== "active") out.push(`Status now: ${b.employment_status.replace(/_/g, " ")}`);
  if (b.pay_at_period_start) out.push(`Monthly pay at the start of the period: ${money(b.pay_at_period_start)} (from ${b.pay_at_period_start.effective_from ?? "an unknown date"})`);
  if (b.pay) out.push(`Monthly pay ${b.pay_at_period_start ? "at the end of the period" : "in force for the period"}: ${money(b.pay)} (from ${b.pay.effective_from ?? "an unknown date"})`);
  if (b.current_pay_effective_from) out.push(`The current pay record is dated ${b.current_pay_effective_from}`);
  if (b.scheduled_last_day) out.push(`Recorded last day: ${b.scheduled_last_day} (the exit has not taken effect yet)`);
  if (b.scheduled_pay_change_from) out.push(`A pay change dated ${b.scheduled_pay_change_from} is recorded and not in force yet`);
  if (b.pay_when_entered_by_hand) out.push(`Monthly pay on record when the line was entered by hand: ${money(b.pay_when_entered_by_hand)}`);
  return out;
}

/** One person whose records changed since the run's lines were last checked (payroll_run_changes_since_check). */
export type ChangedCase = {
  employee_id: string; employee_number: string | null; employee_name: string | null; change_kind: string; material: boolean;
  recorded_outcome: string | null; recorded_reasons: string[] | null; current_outcome: string | null; current_reasons: string[] | null;
};

const caseWords = (outcome: string | null, reasons: string[] | null): string =>
  outcome === null ? "" : `${OUTCOME_WORDS[outcome] ?? outcome.replace(/_/g, " ")}${(reasons ?? []).length > 0 ? ` (${reasonWords(reasons)})` : ""}`;

/** What changed for one person, in one sentence: what the last check recorded and what the records say now. Nothing here computes pay. */
export function changedCaseWords(c: ChangedCase): string {
  if (c.change_kind === "carried_correction_due") return "A leave pay correction for an earlier month became due after this draft was last checked. It is not on the run yet: re-check to add it.";
  if (c.change_kind === "carried_correction_changed") return "The leave pay correction carried on this run was withdrawn or no longer matches its source, so the line shown is out of date.";
  if (c.change_kind === "not_on_the_last_check") return `Not on the last check. Now: ${caseWords(c.current_outcome, c.current_reasons)}`;
  if (c.change_kind === "no_longer_with_this_company") return `No longer with this company. At the last check: ${caseWords(c.recorded_outcome, c.recorded_reasons)}`;
  const was = caseWords(c.recorded_outcome, c.recorded_reasons);
  const now = caseWords(c.current_outcome, c.current_reasons);
  return was === now ? `The dates or pay figures behind this case changed. Now: ${now}` : `At the last check: ${was}. Now: ${now}`;
}
