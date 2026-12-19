/**
 * Leave balance confirmation: shapes, wording and the pure preview arithmetic shared by the HR form, its server actions and the directory indicator.
 * The database owns the numbers (hr_leave_balance_facts, hr_confirm_leave_balances, hr_leave_balance_status, hr_leave_automation_status; contract in the
 * lead's DESIGN.md). Nothing here reads or writes data.
 */
import { confirmationDelta } from "@enginious-hr/domain";

export type BalanceStatus = "pending" | "confirmed" | "needs_review";
export type OverallBalanceStatus = BalanceStatus;

export const BALANCE_STATUS_LABEL: Record<BalanceStatus, string> = { pending: "Pending", confirmed: "Confirmed", needs_review: "Needs review" };
export const BALANCE_FILTER_VALUES = ["pending", "confirmed", "review"] as const;
export type BalanceFilter = (typeof BALANCE_FILTER_VALUES)[number];
export const filterToStatus = (f: BalanceFilter): BalanceStatus => (f === "review" ? "needs_review" : f);

/** One employee's combined status: any Needs review wins, then any Pending; Confirmed only when both Annual and Recovery are confirmed. */
export function overallBalanceStatus(annual: BalanceStatus, recovery: BalanceStatus): OverallBalanceStatus {
  if (annual === "needs_review" || recovery === "needs_review") return "needs_review";
  if (annual === "pending" || recovery === "pending") return "pending";
  return "confirmed";
}

export type BalanceKind = "annual" | "recovery";
export const BALANCE_KIND_LABEL: Record<BalanceKind, string> = { annual: "Annual Leave", recovery: "Recovery Leave" };

/** The kind HR should deal with next: a Needs review kind first, then a Pending one (Annual before Recovery); null when both are confirmed. The other kind's status is never hidden by this. */
export function nextUnresolvedKind(annual: BalanceStatus, recovery: BalanceStatus): BalanceKind | null {
  if (annual === "needs_review") return "annual";
  if (recovery === "needs_review") return "recovery";
  if (annual === "pending") return "annual";
  if (recovery === "pending") return "recovery";
  return null;
}

/** The accessible name of the Employees-list status shortcut: the visible word, the person, and the kind that needs action. */
export function balanceShortcutLabel(name: string, annual: BalanceStatus, recovery: BalanceStatus): string {
  const overall = overallBalanceStatus(annual, recovery);
  const kind = nextUnresolvedKind(annual, recovery);
  if (!kind) return `${BALANCE_STATUS_LABEL[overall]}. Open leave balances for ${name}: Annual and Recovery Leave are confirmed; review or correct.`;
  const st = kind === "annual" ? annual : recovery;
  return `${BALANCE_STATUS_LABEL[overall]}. Open leave balances for ${name}: ${BALANCE_KIND_LABEL[kind]} ${st === "needs_review" ? "needs review" : "needs confirming"}.`;
}

export interface ConfirmationRecord {
  id: string;
  confirmed_through: string;
  hr_figure: number;
  posted_delta: number;
  resulting_balance: number;
  entitlement_covered?: number | null;
  mode?: ConfirmMode | null;
  created_at: string;
  created_by_name?: string | null;
  reason?: string | null;
  kind?: string;
  status?: string;
  supersedes_id?: string | null;
}

export type ConfirmMode = "fresh_start" | "imported_balance";

export interface RecoveryCredit { id: string; remaining: number; earned_date: string | null; expiry_date: string | null; undated: boolean; unclassified: boolean; will_expire_at_next_run?: boolean; source?: string | null }

export interface LeaveBalanceFacts {
  employee: { id: string; full_name: string; company_id: string; company_name: string; hire_date: string; country_code: string; employment_status: string; local_today: string };
  confirmed_through: string;
  evidence_token: string;
  annual: {
    status: BalanceStatus;
    reasons: string[];
    ledger_net: number;
    future_deducted_days: number;
    /** Days earned through the chosen date BEFORE approved future leave is taken off (the figure HR types). Null when the database could not work it out (it then refuses). */
    figure_as_of_date: number | null;
    pending_request_days: number;
    has_ledger_history: boolean;
    has_opening_balance: boolean;
    has_untagged_adjustment: boolean;
    reconstructable: boolean;
    reconstruct_note: string | null;
    fresh_start_allowed: boolean;
    /** The database's own answer (the planner's safe path): an unconfirmed employee the monthly job may accrue once the owner switches it on. */
    safe_unconfirmed_path?: boolean;
    current: ConfirmationRecord | null;
    history: ConfirmationRecord[];
  };
  recovery: {
    status: BalanceStatus;
    reasons: string[];
    spendable: number;
    unclassified_days: number;
    undated_days: number;
    lapsing_days?: number;
    review_needed?: number;
    has_ledger_history?: boolean;
    /** The database's own answer: a zero Recovery confirmation is allowed only when there is no Recovery history at all. */
    fresh_zero_allowed?: boolean;
    credits: RecoveryCredit[];
    reconstructable: boolean;
    reconstruct_note: string | null;
    current: ConfirmationRecord | null;
    history: ConfirmationRecord[];
  };
  automation_next: { annual: string; recovery: string };
}

/** What the database showed for one Recovery part at the preview: the EFFECTIVE dates (an earned-only part takes its expiry from the Recovery window rule), the amount and the lapse state. Sent back unchanged; the save derives them again under the lock and refuses any difference. */
export interface ReviewedPart { days: number; earned_date: string | null; expiry_date: string; lapsed: boolean }
export interface BreakdownRow { days: number; earned_date?: string | null; expiry_date?: string | null; note?: string | null; reviewed?: ReviewedPart | null }

export const num = (n: number) => String(Number(Number(n).toFixed(2)));
export const signed = (n: number) => (n > 0 ? `+${num(n)}` : n < 0 ? `-${num(Math.abs(n))}` : "0");
export const days = (n: number) => `${num(n)} day${Math.abs(n) === 1 ? "" : "s"}`;
export const cents = (n: number) => Math.round(n * 100);

/** The most days a confirmed figure can be: the same limit as the database (hr_confirm_leave_balances: 0 to 400). One constant for the form, the action and the tests. */
export const MAX_FIGURE = 400;

/** The exact signed difference a confirmation posts for an imported figure: the figure HR typed minus the OS figure (the shared domain rule, rounded to two decimals). */
export const confirmationDifference = confirmationDelta;

/** Blank means "not confirmed"; explicit 0 is a confirmed zero. Returns undefined (blank), a number, or null (not a valid amount). */
export function parseFigure(raw: string): number | undefined | null {
  const t = raw.trim();
  if (t === "") return undefined;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && n <= MAX_FIGURE ? n : null;
}

/** Sum of breakdown rows (in cents, to avoid float drift) and whether it equals the target amount. */
export function breakdownSum(rows: readonly BreakdownRow[]): number {
  return rows.reduce((s, r) => s + cents(Number.isFinite(r.days) ? r.days : 0), 0) / 100;
}
const longDate = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** A row whose earned date is after its expiry date can never be valid (the database refuses it too). Expiry-only and earned-only rows are fine. Null when the row is not reversed. */
export function reversedDatesProblem(r: { earned_date?: string | null; expiry_date?: string | null }, rowNumber?: number): string | null {
  const earned = r.earned_date || null;
  const expiry = r.expiry_date || null;
  if (!earned || !expiry || earned <= expiry) return null;
  return `${rowNumber === undefined ? "The" : `Row ${rowNumber}: the`} earned date (${longDate(earned)}) is after the expiry date (${longDate(expiry)}). Check both dates.`;
}

export function breakdownProblem(rows: readonly BreakdownRow[], target: number, today: string): string | null {
  if (rows.length === 0) return `Add at least one row, or choose "I have no dates".`;
  for (const [i, r] of rows.entries()) {
    if (!(r.days > 0)) return `Row ${i + 1}: enter the number of days (more than 0).`;
    const earned = r.earned_date || null;
    const expiry = r.expiry_date || null;
    if (!earned && !expiry) return `Row ${i + 1}: give the date the days were earned or the documented expiry date.`;
    if (earned && earned > today) return `Row ${i + 1}: the earned date cannot be in the future.`;
    const reversed = reversedDatesProblem(r, i + 1);
    if (reversed) return reversed;
  }
  const sum = breakdownSum(rows);
  if (cents(sum) !== cents(target)) return `The rows add up to ${days(sum)} but ${days(target)} must be classified. They must match exactly.`;
  return null;
}

export type ActionInputAnnual = { figure: number; mode: ConfirmMode };
export type ActionInputRecovery = { figure: number; breakdown: BreakdownRow[]; acknowledgeUnclassified: boolean };

export interface PreviewLine { label: string; value: string; strong?: boolean }
export interface KindPreview {
  kind: "annual" | "recovery";
  title: string;
  current: number;
  hrFigure: number;
  /** HR figure minus the ledger figure through the date, signed and rounded to two decimals. */
  difference: number;
  effectiveDate: string;
  resultingBalance: number;
  /** Annual only: days already deducted for future approved leave (never subtracted again). */
  alreadyDeducted: number | null;
  /** Annual fresh start: the entitlement due on the joining date that the confirmation itself grants. */
  grantDue: number | null;
  /** Annual: the cumulative entitlement the later runs will treat as already covered (null when it could not be worked out). */
  entitlementCovered: number | null;
  basisMissingReason: string | null;
  mode: ConfirmMode | null;
  notes: string[];
  automationNext: string;
  /** Recovery with dated parts: each part with its effective dates as the database derived them (what the save compares against). */
  parts?: ClassificationPart[] | null;
}

/** What HR saw for one kind, kept with the frozen preview so the save can refuse if the computed result or basis is different by then. */
export interface ReviewedKind { difference: number; resultingBalance: number; entitlementCovered?: number | null; grantDue?: number | null }
export interface ReviewedSummary { annual: ReviewedKind | null; recovery: ReviewedKind | null }

/** The exact input a preview was computed for. Confirm sends this and nothing the form holds now. */
export interface FrozenPayload {
  employeeId: string;
  confirmedThrough: string;
  annual: ActionInputAnnual | null;
  recovery: ActionInputRecovery | null;
}

export interface LeaveBalancePreview {
  confirmedThrough: string;
  evidenceToken: string;
  /** The entitlement basis the database issued for THIS preview (lbc_issue_entitlement_basis). Null for a Recovery-only preview. Short-lived and single-use. */
  basis: { id: string; expiresAt: string } | null;
  /** The input this preview describes, normalised by the server. Immutable once received. */
  payload: FrozenPayload;
  reviewed: ReviewedSummary;
  annual: KindPreview | null;
  recovery: KindPreview | null;
  /** True when HR must give a reason (a current confirmation exists, or a non-zero change touches existing history). */
  reasonRequired: boolean;
  reasonWhy: string | null;
  exceptions: string[];
  /** Fixed sentence: the safety statement the owner asked for. */
  deductionStatement: string;
  /** Facts at the preview, so the form can show the same numbers it will save against. */
  facts: LeaveBalanceFacts;
}

export const DEDUCTION_STATEMENT =
  "Leave already deducted for approved future absences is not subtracted again: the figure you enter is compared with the balance before that leave, and only the difference is posted.";

export const NO_TEST_APPROVAL_NOTE = "Nothing is posted until you confirm. Do not approve a real leave request to test this.";

/** Pure arithmetic for the Annual preview from the facts and what HR typed. `grantDue`/`entitlementCovered` come from computeConfirmationBasis (server only). */
export function annualPreview(
  facts: LeaveBalanceFacts,
  input: { figure: number; mode: ConfirmMode },
  basis: { ok: true; entitlementCovered: number; grantDue: number } | { ok: false; reason: string },
): KindPreview {
  const a = facts.annual;
  const grantDue = input.mode === "fresh_start" && basis.ok ? basis.grantDue : 0;
  const earnedThrough = a.figure_as_of_date as number; // the action refuses a null before it gets here
  const difference = confirmationDelta(input.figure, earnedThrough);
  // Resulting balance = ledger net + what is posted. A fresh start also grants the entitlement due on the joining date, then the figure is added on top.
  const posted = input.mode === "fresh_start" ? Math.round((grantDue + input.figure - earnedThrough) * 100) / 100 : difference;
  const resulting = Math.round((a.ledger_net + posted) * 100) / 100;
  const notes: string[] = [];
  if (input.mode === "fresh_start") notes.push(`Fresh start: the entitlement due on the joining date (${days(grantDue)}) is granted by this confirmation, then ${days(input.figure)} extra.`);
  else notes.push("Imported balance: the figure already includes any entitlement granted up to this date, so nothing is added on top.");
  if (!basis.ok) notes.push(`The entitlement already covered could not be worked out (${basis.reason}). The balance difference is still recorded, the account is marked Needs review and automatic accrual stays held.`);
  if (resulting < 0) notes.push(`The resulting balance is below zero because ${days(a.future_deducted_days)} for approved future leave were already deducted.`);
  return {
    kind: "annual",
    title: "Annual Leave",
    current: earnedThrough,
    hrFigure: input.figure,
    difference: input.mode === "fresh_start" ? posted : difference,
    effectiveDate: facts.confirmed_through,
    resultingBalance: resulting,
    alreadyDeducted: a.future_deducted_days,
    grantDue: input.mode === "fresh_start" ? grantDue : null,
    entitlementCovered: basis.ok ? basis.entitlementCovered : null,
    basisMissingReason: basis.ok ? null : basis.reason,
    mode: input.mode,
    notes,
    automationNext: facts.automation_next.annual,
  };
}

export function recoveryPreview(facts: LeaveBalanceFacts, input: { figure: number; breakdown: BreakdownRow[]; acknowledgeUnclassified: boolean }, parts: ClassificationPart[] | null = null): KindPreview {
  const r = facts.recovery;
  const difference = confirmationDelta(input.figure, r.spendable);
  const notes: string[] = [];
  if (difference > 0) {
    if (input.acknowledgeUnclassified) notes.push(`${days(difference)} will be kept as unclassified for review: they never expire on their own and are flagged for HR until dates are supplied.`);
    else notes.push(`${days(difference)} will be classified by the dates you gave (${input.breakdown.length} row${input.breakdown.length === 1 ? "" : "s"}). Expiry follows the documented date or the existing Recovery window.`);
  } else if (difference < 0) {
    const plan = reductionPlan(facts, -difference);
    notes.push(plan.ok ? `${days(-difference)} will be taken off one credit (${plan.credit.label}) as a linked reduction. Nothing is rewritten.` : plan.message);
  }
  else notes.push("The figure matches the spendable Recovery balance: nothing is posted, the confirmation is still recorded.");
  notes.push("No worked day is credited and no Recovery claim is approved by this form.");
  return {
    kind: "recovery",
    title: "Recovery Leave",
    current: r.spendable,
    hrFigure: input.figure,
    difference,
    effectiveDate: facts.confirmed_through,
    resultingBalance: input.figure,
    alreadyDeducted: null,
    grantDue: null,
    entitlementCovered: null,
    basisMissingReason: null,
    mode: null,
    notes,
    automationNext: facts.automation_next.recovery,
    parts,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Recovery reductions: which alternative really exists for which kind of credit
// ---------------------------------------------------------------------------------------------------------------------------------------------------

/** Credits that an approved Recovery window created. Only these can be lowered by the Recovery window reduction approval (20261108000000: hr_acknowledge_recovery_reduction acts on a window_reduction request). */
const WINDOW_SOURCES = new Set(["recovery_window", "recovery_window_top_up"]);
const SOURCE_LABEL: Record<string, string> = {
  unclassified_confirmation: "a leave balance confirmation without dates",
  confirmation_dated: "a leave balance confirmation",
  classified_recovery: "a Recovery classification",
  holiday_worked: "a worked holiday",
  recovery_window: "an approved Recovery window",
  recovery_window_top_up: "an approved Recovery window",
  opening_balance: "an opening balance",
};
export const sourceLabel = (source: string | null | undefined) => (source ? SOURCE_LABEL[source] ?? "an earlier entry" : "an earlier entry");

type SpendableCredit = RecoveryCredit & { label: string };

/**
 * Mirrors the database rule for a Recovery reduction made through the confirmation (hr_confirm_leave_balances): only ONE spendable credit may hold days, and it
 * must hold at least the reduction. Otherwise it is refused, and the message names an alternative ONLY when one exists for that kind of credit.
 */
export function reductionPlan(facts: LeaveBalanceFacts, reduction: number): { ok: true; credit: SpendableCredit } | { ok: false; message: string } {
  const spendable = facts.recovery.credits.filter((c) => c.remaining > 0 && !c.will_expire_at_next_run);
  if (spendable.length === 1 && spendable[0]!.remaining + 0.004 >= reduction) return { ok: true, credit: { ...spendable[0]!, label: sourceLabel(spendable[0]!.source) } };
  return { ok: false, message: reductionRefusal(facts, reduction) };
}

export function reductionRefusal(facts: LeaveBalanceFacts, reduction: number): string {
  const spendable = facts.recovery.credits.filter((c) => c.remaining > 0 && !c.will_expire_at_next_run);
  const fromWindow = spendable.filter((c) => c.source && WINDOW_SOURCES.has(c.source));
  const other = spendable.filter((c) => !(c.source && WINDOW_SOURCES.has(c.source)));
  const head = `The Recovery figure is ${days(reduction)} lower than the spendable balance, and that reduction cannot be matched to a single credit without guessing. Nothing is saved.`;
  const otherLabels = [...new Set(other.map((c) => sourceLabel(c.source)))].join(", ");
  if (other.length === 0 && fromWindow.length > 0) return `${head} These days were credited by approved Recovery windows: a reduction for them goes through the Recovery window reduction approval in Approvals, which this form cannot start.`;
  if (fromWindow.length > 0) return `${head} Days credited by an approved Recovery window can only be lowered by the Recovery window reduction approval in Approvals. For the other days (from ${otherLabels}) OS has no reduction action, so leave this figure as it is and raise it with the owner.`;
  return `${head} OS has no reduction action for days recorded by ${otherLabels || "an earlier entry"}, so leave the Recovery figure as it is and raise it with the owner.`;
}

/**
 * Whether HR must give a reason: always when a current confirmation exists for a kind being confirmed (a correction), and when a non-zero change would post to a
 * kind that already has ledger history. A first confirmation with no history, or one that changes nothing, needs none.
 */
/** The database rule (`has_ledger_history`): any Recovery ledger row at all, so a fully used or expired credit with nothing remaining still counts. */
export function recoveryHasHistory(facts: LeaveBalanceFacts): boolean {
  if (typeof facts.recovery.has_ledger_history === "boolean") return facts.recovery.has_ledger_history;
  return facts.recovery.credits.length > 0 || facts.recovery.spendable !== 0; // an older reply without the flag
}

export function reasonNeeded(facts: LeaveBalanceFacts, annual: KindPreview | null, recovery: KindPreview | null): { required: boolean; why: string | null } {
  if (annual && facts.annual.current) return { required: true, why: "Annual Leave already has a confirmation, so this is a correction." };
  if (recovery && facts.recovery.current) return { required: true, why: "Recovery Leave already has a confirmation, so this is a correction." };
  if (annual && annual.difference !== 0 && facts.annual.has_ledger_history) return { required: true, why: "This changes an Annual Leave balance that already has history." };
  if (recovery && recovery.difference !== 0 && recoveryHasHistory(facts)) return { required: true, why: "This changes a Recovery Leave balance that already has history." };
  return { required: false, why: null };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Error wording
// ---------------------------------------------------------------------------------------------------------------------------------------------------

export const STALE_MESSAGE = "The balances changed since you opened this. Reload and confirm again.";
export const BASIS_STALE_MESSAGE = "The entitlement figures changed or expired since the preview. Preview again before confirming.";
export const REPLAY_CONFLICT_MESSAGE = "This request was already used for different figures: open the Leave card to check what was saved before trying again.";
export const connectionLostMessage = (button: string) => `The connection was lost, so it is not known whether this was saved. Nothing is posted twice. Press ${button} again to find out, or open the Leave card to check.`;
export const PARTS_CHANGED_MESSAGE = "The dates or amount of a Recovery part changed since you previewed it (for example the Recovery window rule). Preview again before confirming.";
export const RESULT_CHANGED_MESSAGE = "The result changed since you previewed it. Preview again before confirming.";

/** Database messages that are safe and meant to be shown exactly (written for HR). Anything else is mapped to a generic sentence. */
const KNOWN: RegExp[] = [
  /^The balances changed since you opened this\./,
  /^Only HR Admin /,
  /^A reason is required/,
  /^The reason must be /,
  /^Confirm at least one/,
  /^Enter at least one/,
  /^Choose the date /,
  /^The confirmation date /,
  /^Confirm the figure the person has today/,
  /^This figure was already confirmed/,
  /^This request was already used/,
  /^Recovery days /,
  /^The Recovery /,
  /^The breakdown /,
  /^A reduction /,
  /^The Annual /,
  /^Part \d+ /,
  /^This credit /,
  /^Only an unclassified credit /,
  /^The parts add up /,
  /^This employee /,
  /^Employee not found/,
];

export interface MappedError { message: string; stale: boolean }

/** Maps a database error (message and SQLSTATE) to plain words. Unknown errors are never echoed raw. */
export function mapConfirmError(error: { message?: string | null; code?: string | null } | null | undefined, fallback = "Could not save. Nothing was changed that you can rely on; reload and check the balances before trying again."): MappedError {
  const message = error?.message ?? "";
  const code = error?.code ?? "";
  if (/entitlement basis|preview again|basis (has )?expired|basis .*no longer/i.test(message)) return { message: BASIS_STALE_MESSAGE, stale: true };
  if (code === "40001" || /balances changed since you opened/i.test(message)) return { message: STALE_MESSAGE, stale: true };
  if (code === "42501" || /permission denied|row-level security|not authori[sz]ed/i.test(message)) return { message: "Only an active HR Admin of this employee's company can confirm leave balances.", stale: false };
  if (code === "23505" || /idempotency|already used/i.test(message)) return { message: REPLAY_CONFLICT_MESSAGE, stale: false };
  // P0001 is a message this application's own functions raised in plain words for HR; any other database error is never echoed.
  if (code === "P0001" || KNOWN.some((re) => re.test(message))) return { message, stale: false };
  return { message: fallback, stale: false };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Automation status line (hr_leave_automation_status)
// ---------------------------------------------------------------------------------------------------------------------------------------------------

export interface AutomationJobStatus {
  job: string;
  label: string;
  enabled: boolean;
  lastRunAt: string | null;
  outcome: string | null;
  reason: string | null;
  counts: Record<string, number>;
}

const JOB_LABEL: Record<string, string> = { leave_accrual: "Annual Leave accrual", comp_day_expiry: "Recovery expiry" };

/** Reads the status defensively (array of jobs or an object keyed by job); returns null when the shape is not understood so the screen says it could not load. */
export function parseAutomationStatus(data: unknown): AutomationJobStatus[] | null {
  if (!data || typeof data !== "object") return null;
  // The database answers { jobs: [...], confirmations: {...} } (hr_leave_automation_status); older shapes stay accepted.
  const jobsField = (data as { jobs?: unknown }).jobs;
  if (Array.isArray(jobsField)) data = jobsField;
  const entries: [string, Record<string, unknown>][] = Array.isArray(data)
    ? (data as Record<string, unknown>[]).filter((x) => x && typeof x === "object").map((x) => [String(x.job_key ?? x.job ?? ""), x])
    : Object.entries(data as Record<string, unknown>).filter(([, v]) => v && typeof v === "object").map(([k, v]) => [k, v as Record<string, unknown>]);
  const out: AutomationJobStatus[] = [];
  for (const [key, v] of entries) {
    if (!key) continue;
    const last = (v.last_run && typeof v.last_run === "object" ? v.last_run : {}) as Record<string, unknown>;
    const countsSrc = (last.counts ?? v.counts ?? {}) as Record<string, unknown>;
    const counts: Record<string, number> = {};
    for (const [k, c] of Object.entries(countsSrc)) if (typeof c === "number") counts[k] = c;
    out.push({
      job: key,
      label: JOB_LABEL[key] ?? key.replace(/_/g, " "),
      enabled: v.enabled === true,
      lastRunAt: typeof (last.finished_at ?? v.last_run_at) === "string" ? String(last.finished_at ?? v.last_run_at) : null,
      outcome: typeof (last.outcome ?? v.outcome) === "string" ? String(last.outcome ?? v.outcome) : null,
      reason: typeof (last.reason ?? v.reason) === "string" ? String(last.reason ?? v.reason) : null,
      counts,
    });
  }
  return out.length > 0 ? out : null;
}

export function automationLine(j: AutomationJobStatus): string {
  if (!j.enabled) return `${j.label}: off. Nothing is posted automatically until the owner switches it on.`;
  if (!j.lastRunAt) return `${j.label}: on, no run recorded yet.`;
  const when = j.lastRunAt.slice(0, 10);
  const held = j.counts.held ?? j.counts.refused;
  return `${j.label}: on, last run ${when}${j.outcome ? ` (${j.outcome.replace(/_/g, " ")})` : ""}${j.reason ? `: ${j.reason}` : ""}${typeof held === "number" && held > 0 ? `, ${held} held for review` : ""}.`;
}


// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Recovery classification preview (hr_preview_recovery_classification, read-only)
// ---------------------------------------------------------------------------------------------------------------------------------------------------

export interface ClassificationPart { days: number; earnedDate: string | null; expiryDate: string; note: string | null; lapsed: boolean }
export interface ClassificationPreview {
  creditId: string;
  creditRemaining: number;
  parts: ClassificationPart[];
  lapsingDays: number;
  spendableNow: number;
  spendableAfter: number;
  /** Plain-word problems that are not the per-part lapsed acknowledgement (that has its own tick). Empty when only acknowledgements are missing. */
  problems: string[];
  evidenceToken: string;
  /** The exact rows this preview describes. The save sends these rows and only the parts that are lapsed AND ticked carry an acknowledgement. */
  rows: BreakdownRow[];
}

/** What the later expiry run records for a lapsed part, in words HR can read. */
export const lapsedSweepText = (p: ClassificationPart) => `Not spendable: the next expiry run records the expiry of ${days(p.days)} (expired on ${p.expiryDate}).`;

/** The reviewed record for one part, exactly as the database derived it. */
export const reviewedOfPart = (p: ClassificationPart): ReviewedPart => ({ days: p.days, earned_date: p.earnedDate, expiry_date: p.expiryDate, lapsed: p.lapsed });

/** True when the part the database derives now is the part HR reviewed: same amount, same effective earned and expiry date, same lapse state. Anything else needs a new preview. */
export function reviewedPartMatches(reviewed: ReviewedPart | null | undefined, now: ClassificationPart): boolean {
  if (!reviewed) return false;
  return cents(reviewed.days) === cents(now.days) && (reviewed.earned_date ?? null) === (now.earnedDate ?? null) && reviewed.expiry_date === now.expiryDate && reviewed.lapsed === now.lapsed;
}
