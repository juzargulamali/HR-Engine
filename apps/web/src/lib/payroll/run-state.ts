/**
 * Where a payroll run stands, as the database says it (payroll_run_state / payroll_runs_to_decide, row 96 block B10): who prepared,
 * submitted, checked, approved and sent it, who can act next, the totals by currency, the version of the figures, and what the reader
 * themselves may do. Read only. Anything that does not have the expected shape is "could not load", never an empty or permissive state.
 */
export type PayrollStage = "draft" | "unrouted" | "finance" | "executive" | "needs_administrator" | "approved" | "sent" | "rejected" | "cancelled";

export interface PayrollRunState {
  run_id: string;
  status: string;
  stage: PayrollStage | string;
  version: string | null;
  period_year: number;
  period_month: number;
  company_id: string;
  company: string | null;
  prepared_by: string | null;
  prepared_at: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  finance_checked_by: string | null;
  finance_checked_at: string | null;
  changed_since_finance_check: boolean;
  authorised_by: string | null;
  authorised_at: string | null;
  sent_by: string | null;
  sent_at: string | null;
  open_review_cases: number;
  leave_reviews_waiting: number;
  /** Leave pay differences Finance recorded for this month that are not settled or released (they hold the forward, the approval, the file and "sent"). */
  leave_pay_holds: number;
  /** Carried leave pay corrections that are due and missing, or no longer agree with their source. */
  carried_issues: number;
  changed_cases: number;
  material_changes: number;
  totals: { currency: string; total: number; lines: number; people: number }[];
  history: { step: string; decision: string; person: string | null; decided_at: string | null; reason: string | null }[];
  next_people: string[];
  replaces_run_id: string | null;
  replaced_by_run_id: string | null;
  viewer: {
    is_hr: boolean;
    is_finance: boolean;
    is_executive: boolean;
    can_prepare: boolean;
    can_submit: boolean;
    can_record_review: boolean;
    can_decide: boolean;
    can_approve: boolean;
    approve_blocked_because: string | null;
    alternates: string | null;
    can_replace: boolean;
    can_export: boolean;
    can_mark_sent: boolean;
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One run's state, or null when the answer is not what this version of the page understands. */
export function parsePayrollRunState(value: unknown): PayrollRunState | null {
  if (!isObject(value) || !isObject(value.viewer)) return null;
  const v = value.viewer;
  const flags = ["is_hr", "is_finance", "is_executive", "can_prepare", "can_submit", "can_record_review", "can_decide", "can_approve", "can_replace", "can_export", "can_mark_sent"] as const;
  if (flags.some((f) => typeof v[f] !== "boolean")) return null;
  if (typeof value.run_id !== "string" || typeof value.status !== "string" || typeof value.stage !== "string" || typeof value.company_id !== "string") return null;
  const numbers = { period_year: count(value.period_year), period_month: count(value.period_month), open_review_cases: count(value.open_review_cases), leave_reviews_waiting: count(value.leave_reviews_waiting), changed_cases: count(value.changed_cases), material_changes: count(value.material_changes) };
  if (Object.values(numbers).some((n) => n === null)) return null;
  // Late leave payroll corrections. A database without that rule sends neither count and holds nothing (0 is then a fact, not a guess);
  // a count that is sent but is not a number makes the whole answer unreadable, like any other.
  const holds = value.leave_pay_holds === undefined ? 0 : count(value.leave_pay_holds);
  const carriedIssues = value.carried_issues === undefined ? 0 : count(value.carried_issues);
  if (holds === null || carriedIssues === null) return null;
  if (!Array.isArray(value.totals) || !Array.isArray(value.history) || !Array.isArray(value.next_people)) return null;
  const totals: PayrollRunState["totals"] = [];
  for (const t of value.totals) {
    // numeric totals arrive as a JSON number; anything else is not shown as a figure
    if (!isObject(t) || typeof t.currency !== "string" || count(t.total) === null || count(t.lines) === null || count(t.people) === null) return null;
    totals.push({ currency: t.currency, total: t.total as number, lines: t.lines as number, people: t.people as number });
  }
  const history: PayrollRunState["history"] = [];
  for (const h of value.history) {
    if (!isObject(h) || typeof h.step !== "string" || typeof h.decision !== "string") return null;
    history.push({ step: h.step, decision: h.decision, person: text(h.person), decided_at: text(h.decided_at), reason: text(h.reason) });
  }
  return {
    run_id: value.run_id, status: value.status, stage: value.stage, version: text(value.version),
    period_year: numbers.period_year!, period_month: numbers.period_month!, company_id: value.company_id, company: text(value.company),
    prepared_by: text(value.prepared_by), prepared_at: text(value.prepared_at), submitted_by: text(value.submitted_by), submitted_at: text(value.submitted_at),
    finance_checked_by: text(value.finance_checked_by), finance_checked_at: text(value.finance_checked_at), changed_since_finance_check: value.changed_since_finance_check === true,
    authorised_by: text(value.authorised_by), authorised_at: text(value.authorised_at), sent_by: text(value.sent_by), sent_at: text(value.sent_at),
    open_review_cases: numbers.open_review_cases!, leave_reviews_waiting: numbers.leave_reviews_waiting!, changed_cases: numbers.changed_cases!, material_changes: numbers.material_changes!,
    leave_pay_holds: holds, carried_issues: carriedIssues,
    totals, history, next_people: value.next_people.filter((n): n is string => typeof n === "string" && n.length > 0),
    replaces_run_id: text(value.replaces_run_id), replaced_by_run_id: text(value.replaced_by_run_id),
    viewer: {
      is_hr: v.is_hr as boolean, is_finance: v.is_finance as boolean, is_executive: v.is_executive as boolean, can_prepare: v.can_prepare as boolean, can_submit: v.can_submit as boolean,
      can_record_review: v.can_record_review as boolean, can_decide: v.can_decide as boolean, can_approve: v.can_approve as boolean,
      approve_blocked_because: text(v.approve_blocked_because), alternates: text(v.alternates),
      can_replace: v.can_replace as boolean, can_export: v.can_export as boolean, can_mark_sent: v.can_mark_sent as boolean,
    },
  };
}

/** The list for Approvals; null when the answer is not a list of runs this page understands. */
export function parsePayrollRunsToDecide(value: unknown): PayrollRunState[] | null {
  if (!Array.isArray(value)) return null;
  const runs = value.map(parsePayrollRunState);
  return runs.some((r) => r === null) ? null : (runs as PayrollRunState[]);
}

const people = (names: readonly string[]) => (names.length === 0 ? null : names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`);

/** One sentence: who has the run now and what happens next. Names come from the database's own list of who may act. */
export function payrollStageWords(state: PayrollRunState): { owner: string; next: string } {
  const who = people(state.next_people);
  switch (state.stage) {
    case "draft":
      return { owner: "With HR (draft)", next: `HR checks the roster and submits the run to Finance.${who ? ` Finance check: ${who}.` : " Nobody eligible is available for the Finance check yet: the run can be prepared, and a System Administrator arranges cover in People & Access."}` };
    case "unrouted":
      return { owner: "With HR (submitted, not yet with Finance)", next: "This run was submitted but never reached Finance. HR sends it again with the button below; nothing else about the run changes." };
    case "finance":
      return { owner: "With Finance", next: who ? `One Finance person checks the figures and forwards the run, or returns it to HR with a reason. Can check it: ${who}.` : "Nobody eligible is available for the Finance check (it is never given by the person who prepared or submitted the run, or whose own pay it changes). A System Administrator can give the Finance role to an alternate in People & Access." };
    case "executive":
      return { owner: "With the CEO or CTO", next: who ? `Either gives the one final approval, or returns the run with a reason. The first decision is the decision. Can decide: ${who}.` : "Nobody eligible is available for the final approval. A System Administrator can give the CEO or CTO role to an alternate in People & Access." };
    case "needs_administrator":
      return { owner: "Needs the administrator", next: "This run is waiting on a step this page does not know. Nothing can be decided here until the company's payroll approval route is put right." };
    case "approved":
      return { owner: "Approved, with Finance", next: "Finance takes the reconciliation file, has the payment made outside the app, then marks the run as sent. Approved is not paid." };
    case "sent":
      return { owner: "Sent", next: "Marked as sent by Finance. Sent is not paid: the app holds no payment confirmation." };
    case "rejected":
      return { owner: "Returned", next: state.replaced_by_run_id ? "This run was returned and has been replaced. It stays on record with its reason." : "This run was returned and pays nothing. HR prepares the period again with a replacement run." };
    default:
      return { owner: state.status.replace(/_/g, " "), next: "" };
  }
}

/** "AED 12,500.00" per currency; never a sum across currencies. */
export function payrollTotalsText(totals: PayrollRunState["totals"]): string {
  if (totals.length === 0) return "no money lines";
  return totals.map((t) => `${t.currency} ${t.total.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${t.people} ${t.people === 1 ? "person" : "people"}, ${t.lines} ${t.lines === 1 ? "line" : "lines"})`).join(" · ");
}
