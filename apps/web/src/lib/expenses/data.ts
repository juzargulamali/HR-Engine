import { formatAmount } from "./money";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type RpcResult = { data: unknown; error: { message?: string; code?: string } | null };

/** The expense functions are newer than the generated database types, so they are called through one narrow, named door. */
export const expenseRpc = (supabase: Supabase, fn: string, args: Record<string, unknown> = {}): PromiseLike<RpcResult> =>
  (supabase as unknown as { rpc(name: string, params: Record<string, unknown>): PromiseLike<RpcResult> }).rpc(fn, args);

export type ExpenseStage = "draft" | "held_job" | "waiting_confirmation" | "waiting_review" | "waiting_finance" | "waiting_founder" | "cleared" | "returned" | "rejected" | "withdrawn";
export type ExpenseStep = { people: string[]; all?: boolean; next: string | null; blocker: string | null; since: string; submitted_at: string | null };
export type ExpenseRow = {
  claim_id: string; stage: ExpenseStage; version: number; kind: "project" | "internal"; claimant: string; job: string; purpose: string | null; category: string;
  expense_date: string; currency: string; amount?: number; payable_currency: string; payable_amount?: number; paid_by: string; not_owed: string | null;
  late_days: number | null; batch_id: string | null; step: ExpenseStep; mine?: boolean; action?: string;
  /** The amount shown is only the reader's own part of a divided cost. */
  share?: boolean;
};
export type ExpenseAllocation = { seq: number; project_id: string | null; job: string; amount: number; project_currency: string | null; project_amount: number | null; verified_by: string | null; budget: string | null; covers: string | null; allocated_by: string | null };
export type ExpenseDetail = ExpenseRow & {
  company_currency: string; recorded_by: string | null; incurred_by: string | null; project_id: string | null; job_reference: string | null;
  missing_receipt_reason: string | null; receipt_exception_note: string | null; has_receipt: boolean; can_view_receipt: boolean;
  original_required: boolean; original_received_at: string | null; fx: { rate: number; source: string; date: string } | null;
  date_problem?: string | null; duplicate_reason: string | null; duplicates: number; actual_match?: boolean; confirmed_note: string | null; allocations: ExpenseAllocation[];
  events: { at: string; who: string | null; action: string; note: string | null; version: number }[];
  payments: { id: string; paid_on: string; amount: number; currency: string; reference: string; payee: string; reversed_at: string | null; reversal_reason: string | null }[];
  evidence: { id: string; note: string; added_by: string | null; added_at: string; resolved_at: string | null; resolution: string | null }[];
  founder_done: boolean; linked_claim_id: string | null; linked_from: string | null; finance_cover: { name: string; until: string; current: boolean } | null;
  payroll: { run_id: string; month: number; year: number; status: string; sent_at: string | null } | null;
  can: Record<string, boolean>;
};
export type ExpenseJob = { project_id: string; reference: string; name: string; company: string; pm_name: string | null };
export type Colleague = { employee_id: string; name: string; employee_number: string };

export const STAGE_LABEL: Record<ExpenseStage, string> = {
  draft: "Draft", held_job: "Job to be identified", waiting_confirmation: "Waiting for confirmation", waiting_review: "Waiting for review", waiting_finance: "Waiting for Finance",
  waiting_founder: "Waiting for an exception decision", cleared: "Cleared", returned: "Returned to fix", rejected: "Rejected", withdrawn: "Withdrawn",
};

/** A list read that failed is `null`: the screen says it could not load, never "nothing". */
export async function loadExpenseList(supabase: Supabase, fn: "expense_list" | "expense_my_queue"): Promise<ExpenseRow[] | null> {
  try {
    const { data, error } = await expenseRpc(supabase, fn);
    return error || !Array.isArray(data) ? null : (data as ExpenseRow[]);
  } catch {
    return null;
  }
}

export const money = (currency: string, amount: number | string | null | undefined) => (amount == null ? "" : `${currency} ${formatAmount(currency, amount)}`);
export const waitedDays = (since: string | null | undefined, now = new Date()) => (since ? Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 86_400_000)) : 0);

/** Today in the signed-in person's company calendar (falls back to UAE time only when it cannot be read; the database decides either way). */
export async function companyToday(supabase: Supabase, employeeId: string | null): Promise<string> {
  try {
    const { data: e } = employeeId ? await supabase.from("employees").select("country_code").eq("id", employeeId).maybeSingle() : { data: null };
    const { data } = await expenseRpc(supabase, "leave_local_today", { p_country_code: e?.country_code ?? "AE" });
    if (typeof data === "string") return data;
  } catch { /* fall through */ }
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
}
