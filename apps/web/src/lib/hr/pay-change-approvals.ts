/**
 * A salary or allowance change waiting for, or decided by, a second authorised person (HR Batch 1 round 2, migration 20270126000700,
 * section 1b). One person prepares the change, a different HR Admin or Finance holder of the company approves it, and only then does the
 * pay move. The database functions are the boundary (decide_pay_change reads who may decide at that moment); this file only names the
 * shape list_pay_change_approvals() returns and the words the screens share.
 */
export interface PayChangeApproval {
  id: string;
  employee_id: string;
  employee_name: string | null;
  company_name: string | null;
  /** A raise, promotion or scheduled change ("change"), or a pay record that was entered wrongly ("correction"). */
  kind: "change" | "correction";
  new_job_title: string | null;
  currency: string | null;
  current_effective_from: string | null;
  current_base_salary: number | null;
  current_allowances: Record<string, unknown> | null;
  proposed_effective_date: string;
  proposed_base_salary: number;
  proposed_allowances: Record<string, unknown> | null;
  basic_difference: number | null;
  allowance_difference: number | null;
  reason: string;
  status: "waiting" | "approved" | "applied" | "declined" | "withdrawn";
  /** Pay moved after this was prepared: it can no longer be approved as it stands. */
  stale: boolean;
  prepared_by_name: string | null;
  prepared_at: string;
  decided_by_name: string | null;
  decision_note: string | null;
  /** The people who could approve it right now. Empty = nobody can yet. */
  approvers: string[];
  /** The System Administrators who can name an alternate in People & Access when nobody can approve. */
  resolvers: string[];
  approved_payroll_runs: { run_id: string; period_month: number; period_year: number }[];
  /** The signed-in person's part: they may approve or decline it, they prepared it (and may withdraw it), or they only see it. */
  my_part: "approve" | "prepared" | "view";
  next_step: string;
}

const isApproval = (v: unknown): v is PayChangeApproval =>
  typeof v === "object" && v !== null && typeof (v as { id?: unknown }).id === "string" && typeof (v as { status?: unknown }).status === "string"
  && typeof (v as { next_step?: unknown }).next_step === "string" && typeof (v as { my_part?: unknown }).my_part === "string" && Array.isArray((v as { approvers?: unknown }).approvers);

/** Reads the list. `null` means the read failed (say so; never show it as "nothing waiting"). */
export function parsePayChangeApprovals(data: unknown): PayChangeApproval[] | null {
  if (!Array.isArray(data) || !data.every(isApproval)) return null;
  return data;
}

export const PAY_CHANGE_STATUS_LABELS: Record<PayChangeApproval["status"], string> = {
  waiting: "Waiting for a second person",
  approved: "Approved, scheduled",
  applied: "Approved, in force",
  declined: "Declined",
  withdrawn: "Withdrawn",
};

const numbers = (a: Record<string, unknown> | null) => Object.entries(a ?? {}).filter((e): e is [string, number] => typeof e[1] === "number");
/** The sum of the numeric allowances of a pay record. */
export const allowanceTotal = (a: Record<string, unknown> | null) => numbers(a).reduce((sum, [, v]) => sum + v, 0);

const amount = (n: number, currency: string | null) => `${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;
/** "+600.00 AED", "-50.00 AED" or "No change". */
export function signedAmount(n: number | null, currency: string | null): string {
  if (n === null) return "Not on record before";
  if (n === 0) return "No change";
  return `${n > 0 ? "+" : "-"}${amount(Math.abs(n), currency)}`;
}

/** "basic 5,000.00 AED, allowances 1,100.00 AED" for one side of the comparison. */
export function payFigures(basic: number | null, allowances: Record<string, unknown> | null, currency: string | null): string {
  if (basic === null) return "No pay on record";
  return `basic ${amount(Number(basic), currency)}, allowances ${amount(allowanceTotal(allowances), currency)}`;
}

/**
 * What the person who just prepared a pay change is told. Nothing has changed yet; it names who can approve, or, when nobody can, who
 * can resolve that (a System Administrator names an alternate in People & Access).
 */
export function awaitingApprovalMessage(what: string, approvers: string[], resolvers: string[]): string {
  if (approvers.length > 0) {
    return `Sent for approval. Nothing has changed yet: the ${what} takes effect only after a second authorised person approves it (${approvers.join(", ")}).`;
  }
  const who = resolvers.length > 0 ? `A System Administrator (${resolvers.join(", ")})` : "A System Administrator";
  return `Saved, but nobody else can approve it for this company yet, so nothing has changed. ${who} can give the HR Admin or Finance role for this company to a named alternate in People & Access, HR roles.`;
}

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
/** The approvers and resolvers a prepare call returned, read defensively. */
export const readApproverNames = (result: unknown) => {
  const r = (result ?? {}) as { approvers?: unknown; resolvers?: unknown };
  return { approvers: names(r.approvers), resolvers: names(r.resolvers) };
};
