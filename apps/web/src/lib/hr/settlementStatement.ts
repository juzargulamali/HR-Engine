import { SETTLEMENT_INPUT_LABELS } from "@enginious-hr/domain";

/**
 * What final_settlement_view (migration 20270126000800) returns, and the small pure helpers the settlement card uses to put it in words.
 * The database works out every figure and every unresolved item; nothing here calculates money.
 */
export interface SettlementItem {
  code: string;
  component: "dates" | "pay" | "leave" | "eosb" | "claims" | "loans";
  /** blocking = no final approval while it stands; hr = HR says how it was reconciled when saving; finance = Finance says how it was checked. */
  kind: "blocking" | "hr" | "finance";
  owner: string;
  message: string;
}

export interface SettlementClaim {
  id: string;
  claim_date: string;
  amount: number;
  currency: string;
  status: string;
  run: { id: string; period_month: number; period_year: number; status: string; sent_at: string | null } | null;
  /** Why a saved version lists it without adding it (database update 131). */
  hold?: "paid" | "unconfirmed" | "other_settlement";
}

export interface SettlementLoan { id: string; loan_type: string; amount: number; currency: string; issued_date: string }

export interface SettlementValidation {
  id: string;
  applies: boolean;
  rule_version: string;
  regime: string;
  pay_basis: string;
  daily_rate_divisor: number | null;
  effective_from: string;
  worked_example_ref: string;
  local_reviewer_name: string;
  validated_on: string;
}

export interface SettlementFigures {
  currency: string | null;
  years_of_service: number | null;
  leave: {
    status: "figure" | "withheld" | "advance";
    days: number;
    daily_rate: number | null;
    rate_basis: string | null;
    amount: number | null;
    entitlement_through_exit: number | null;
    credited_days: number | null;
    difference_days: number | null;
    earlier_period_days: number | null;
    reviewer: string | null;
    rule_version: string | null;
  };
  eosb: { status: "figure" | "withheld" | "not_applicable"; amount: number | null; reviewer: string | null; rule_version: string | null; policy_version_no: string | null };
  claims: { payable_amount: number | null; approved_not_on_run: SettlementClaim[]; included_not_sent: SettlementClaim[]; sent: SettlementClaim[]; unresolved: SettlementClaim[]; held?: SettlementClaim[] };
  loans: { deduction_amount: number | null; other_currency: SettlementLoan[] };
  can_be_final: boolean;
  total: number | null;
  payment_status: string;
}

export interface SettlementInputs {
  employee: { id: string; company_id: string; country_code: string; hire_date: string; period_start: string; termination_date: string | null; employment_status: string };
  compensation: { base_salary: number; currency: string } | null;
  leave: {
    balance_days: number;
    last_change_at: string | null;
    confirmation: { confirmed_through: string; boundary_at: string } | null;
    confirmation_fresh: boolean;
    last_whole_step: string | null;
    poland: { recorded: boolean; termination_date: string | null; excess_requiring_review_days: number; excess_reviewed: boolean; ready: boolean;
      /** (20270126000500 section 8b) why HR must look, or null/absent. The record is the one of THIS exit; an earlier exit's is never shown here. */
      review?: "last_day_changed" | "rehired_no_record" | "earlier_record_unattributed" | null; rehired?: boolean; earlier_records?: number } | null;
  };
  rate_input: { leave_encashment_daily_rate: number } | null;
  /** True when a rate is on file but was entered for an earlier employment period (it is then not used). */
  rate_input_from_earlier_period?: boolean;
  validations: Partial<Record<"exit_leave" | "end_of_service_benefit", SettlementValidation>>;
  display: { rate_entered_by: string | null; rate_entered_at: string | null; validation_recorded_by: Record<string, string> };
}

export interface SettlementVersion {
  id: string;
  version_no: number;
  status: "hr_confirmed" | "finance_checked" | "approved" | "reopened";
  period_start: string;
  period_end: string;
  figures: SettlementFigures;
  unresolved: SettlementItem[];
  currency: string | null;
  total_amount: number | null;
  prepared_by: string;
  prepared_by_name: string | null;
  prepared_at: string;
  hr_note: string | null;
  finance_checked_by: string | null;
  finance_checked_by_name: string | null;
  finance_checked_at: string | null;
  finance_note: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  reopened_by_name: string | null;
  reopened_at: string | null;
  reopen_reason: string | null;
}

export interface SettlementView {
  viewer: { is_hr: boolean; is_finance: boolean; is_executive: boolean; is_subject: boolean; user_id: string };
  live: { inputs: SettlementInputs; figures: SettlementFigures & { unresolved: SettlementItem[] }; fingerprint: string };
  versions: SettlementVersion[];
  latest_out_of_date: boolean;
  latest_changed: string[];
}

/** The view is trusted only when it has the parts the card reads; anything else is treated as "could not load", never as an empty statement. */
export function isSettlementView(value: unknown): value is SettlementView {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Partial<SettlementView>;
  return typeof v.viewer === "object" && v.viewer !== null && typeof v.live === "object" && v.live !== null && typeof v.live.figures === "object" && v.live.figures !== null
    && Array.isArray(v.live.figures.unresolved) && typeof v.live.fingerprint === "string" && Array.isArray(v.versions);
}

/** An amount with its currency, or the word for a withheld amount. Never "0" for a missing figure. */
export function money(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return "Withheld";
  return `${currency ?? ""} ${Number(amount).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "March 2027 payroll run", so a person can find the run without an id. */
export function runLabel(run: NonNullable<SettlementClaim["run"]>): string {
  return `${MONTHS[run.period_month - 1] ?? `month ${run.period_month}`} ${run.period_year} payroll run`;
}

/** A stored timestamp as a plain UTC date and time (the server renders it; no browser time zone is guessed). */
export function when(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** "pay, and loans or cash advances" from the changed input groups the database reports. */
export function changedInputsText(keys: readonly string[]): string {
  const names = keys.map((k) => SETTLEMENT_INPUT_LABELS[k] ?? "another input");
  const unique = [...new Set(names)];
  if (unique.length === 0) return "an input";
  if (unique.length === 1) return unique[0]!;
  return `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
}

/** What the signed-in person can do next on the latest version, in one place so the card and its tests agree. */
export function nextStep(view: SettlementView): { action: "save" | "finance_check" | "approve" | "none"; message: string } {
  const { viewer, versions, latest_out_of_date: outOfDate, live } = view;
  const latest = versions[0];
  const open = latest && latest.status !== "reopened" && !outOfDate ? latest : null;
  if (!open) {
    if (viewer.is_hr) return { action: "save", message: latest ? "Check the figures, then save a new version." : "Check the dates and balances, then save the first version." };
    return { action: "none", message: "Waiting for HR Admin to confirm the dates and balances and save a version." };
  }
  if (open.status === "hr_confirmed") {
    if (viewer.is_finance && open.prepared_by !== viewer.user_id) return { action: "finance_check", message: "Check pay, claims, loans and currency, then record the Finance check." };
    return { action: "none", message: viewer.is_finance ? "You prepared this version, so a different Finance person must check it." : "Waiting for the Finance check." };
  }
  if (open.status === "finance_checked") {
    if (!live.figures.can_be_final) return { action: "none", message: "This version cannot be approved while an amount is withheld. The items below say who resolves each one; HR then saves a new version." };
    if (viewer.is_executive && open.prepared_by !== viewer.user_id && open.finance_checked_by !== viewer.user_id) return { action: "approve", message: "Review the checked version, then approve it as a liability." };
    return { action: "none", message: viewer.is_executive ? "You prepared or checked this version, so a different CEO or CTO must approve it." : "Waiting for a CEO or CTO of this company to approve." };
  }
  return { action: "none", message: "Approved as a liability. Payment is not tracked in OS." };
}

export const CLAIM_HOLD_TEXT: Record<string, string> = {
  paid: "Paid with the final settlement (Finance confirmed)",
  unconfirmed: "Finance needs to confirm payment",
  other_settlement: "Included in final settlement",
};

/** What final_settlement_payment_checks returns: the reimbursements of reopened versions still awaiting Finance, the answers given and any corrections. */
export interface SettlementClaimRef { claim_id: string; claim_date: string; amount: number; currency: string; version_no: number; description: string | null; can_view: boolean }
export interface SettlementPaymentCheck extends SettlementClaimRef {
  statement_id: string;
  last_answer: "unsure" | null; last_note: string | null; last_by: string | null; last_at: string | null;
  can_answer: boolean; reopened_by_you: boolean; finance_names: string | null; unpaid_blocked: string | null;
}
export interface SettlementPaymentAnswer extends SettlementClaimRef {
  answer_id: string; answer: "paid" | "unpaid"; note: string | null; by: string | null; at: string;
  by_correction: boolean; in_force: boolean; can_correct: boolean;
}
export interface SettlementCorrection extends SettlementClaimRef {
  correction_id: string; prior_answer: "paid" | "unpaid"; proposed: "paid" | "unpaid"; reason: string; evidence: string;
  raised_by: string | null; raised_at: string; answered_by: string | null; status: "waiting" | "verified" | "rejected";
  reviews: { outcome: "verified" | "rejected" | "unsure"; note: string; reconciliation: string | null; by: string | null; at: string }[];
  can_review: boolean; finance_names: string | null; blockers: { record: string; step: string; hard: boolean }[];
}
export interface SettlementPaymentChecks {
  open: SettlementPaymentCheck[];
  answered: SettlementPaymentAnswer[];
  corrections: SettlementCorrection[];
}
export const isPaymentChecks = (v: unknown): v is SettlementPaymentChecks =>
  !!v && Array.isArray((v as SettlementPaymentChecks).open) && Array.isArray((v as SettlementPaymentChecks).answered) && Array.isArray((v as SettlementPaymentChecks).corrections);

/** Sums kept apart by currency, in words: nothing is converted. */
export const totalsByCurrency = (rows: { amount: number; currency: string }[]) =>
  Object.entries(rows.reduce<Record<string, number>>((t, r) => ({ ...t, [r.currency]: Math.round(((t[r.currency] ?? 0) + Number(r.amount)) * 1000) / 1000 }), {}))
    .map(([currency, amount]) => money(amount, currency)).join(" and ");
