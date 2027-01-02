import type { createClient } from "@/lib/supabase/server";
import { logServerError } from "@/lib/log";

/** Readers for database updates 128 to 131. "absent" = not installed here (nothing is said); "failed" = said as could not load, never as nothing waiting. */
export type Load<T> = { state: "absent" } | { state: "failed" } | { state: "ok"; data: T };
type Client = Awaited<ReturnType<typeof createClient>>;

export type OwnFinishItem = {
  id: string; revision: number; session_id: string; employee_name: string; mine: boolean; clock_in: string; clock_out: string; time_zone: string; reason: string;
  status: "waiting_approval" | "approved_held" | "applied" | "rejected" | "withdrawn" | "superseded"; hold_reason: string | null; sent_at: string; approvers: string | null;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null; applied_at: string | null; can_decide: boolean; can_finish: boolean;
};
export type OwnFinish = { open_shifts: { session_id: string; clock_in: string; time_zone: string; approvers: string | null }[]; items: OwnFinishItem[] };
export type LeaveStep = {
  approval_id: string; request_id: string; employee_name: string; leave_type_code: string; start_date: string; end_date: string; total_days: number; step_since: string;
  manager_name: string | null; working_days: number | null; urgent: boolean; ordinary: boolean; calendar_missing: boolean; can_decide: boolean;
};
export type FounderCover = {
  approval_id: string; request_id: string; employee_name: string; leave_type_code: string; start_date: string; end_date: string; with_name: string | null; step_since: string;
  working_days: number | null; urgent: boolean; founders: { employee_id: string; name: string }[] | null; can_move: boolean; mine: boolean;
};
export type DirectClaim = {
  claim_id: string; version: number; claimant_name: string; mine: boolean; category: string; purpose: string | null; expense_date: string; amount: number; currency: string; receipts: number;
  stage: string; held: "reserved" | "proof_recorded" | null; unsure: boolean; reference: string | null; paid_on: string | null; proof_id: string | null; paid: boolean; payment_id: string | null;
  approver_name: string | null; reconcile_reason: "approver_unavailable" | "claim_changed" | "claimant_authority" | "unsure" | "approver_overdue" | null; finance_names: string | null;
  reversal: { id: string; status: "reported" | "held_for_review" | "confirmed"; amount: number; reversed_on: string; reason: string; prepared_by: string | null; partial: boolean } | null;
  can_clear: boolean; can_reserve: boolean; can_proof: boolean; can_release: boolean; can_unsure: boolean; can_confirm: boolean; can_reconcile: boolean;
  settlement?: "in_final_settlement" | "settlement_paid" | "settlement_unconfirmed" | null; can_evidence?: boolean; can_report_reversal: boolean; can_review_reversal: boolean; can_route: boolean; can_route_direct: boolean;
};

async function read<T>(supabase: Client, fn: string, ok: (v: unknown) => boolean): Promise<Load<T>> {
  try {
    const { data, error } = await (supabase as unknown as { rpc(n: string): PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }> }).rpc(fn);
    if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
    if (!error && ok(data)) return { state: "ok", data: data as T };
    logServerError({ route: "/approvals", operation: `load ${fn}` }, error ?? { message: "unreadable answer" });
  } catch (e) {
    logServerError({ route: "/approvals", operation: `load ${fn}` }, { message: e instanceof Error ? e.message : String(e) });
  }
  return { state: "failed" };
}
const list = (v: unknown) => Array.isArray(v);

export const loadOwnFinish = (s: Client) => read<OwnFinish>(s, "hr_self_clock_list", (v) => !!v && list((v as OwnFinish).items) && list((v as OwnFinish).open_shifts));
export const loadLeaveSteps = (s: Client) => read<LeaveStep[]>(s, "leave_manager_steps_waiting", list);
export const loadFounderCover = (s: Client) => read<FounderCover[]>(s, "leave_founder_cover_options", list);
export const loadDirectClaims = (s: Client) => read<DirectClaim[]>(s, "expense_direct_list", list);

export type SettlementPaymentTask = { employee_id: string; employee_name: string; claims: number };
export const loadSettlementPayments = (s: Client) => read<SettlementPaymentTask[]>(s, "final_settlement_payment_tasks", list);

export async function loadSimplification(supabase: Client) {
  const [ownFinish, leaveSteps, founderCover, direct, settlementPayments] = await Promise.all([loadOwnFinish(supabase), loadLeaveSteps(supabase), loadFounderCover(supabase), loadDirectClaims(supabase), loadSettlementPayments(supabase)]);
  return { ownFinish, leaveSteps, founderCover, direct, settlementPayments };
}
export type Simplification = Awaited<ReturnType<typeof loadSimplification>>;

const rows = <T,>(l: Load<T[]>): T[] => (l.state === "ok" ? l.data : []);
/** A payment step this person can do now. One rule for the Approvals list, the count, My Day and the menu. */
export const directIsMine = (c: DirectClaim) => c.can_clear || c.can_confirm || c.can_reconcile || c.can_review_reversal || c.can_route || (c.mine && c.can_proof && c.held === "reserved" && !c.unsure);
const directTitle = (c: DirectClaim) => c.can_confirm ? "Payment to confirm" : c.can_reconcile ? "Payment to reconcile" : c.can_clear ? "Expense to approve"
  : c.can_review_reversal ? "Bank reversal to check" : c.can_route ? "Reversed payment to route" : "Payment proof to record";
export type Action = { key: string; title: string; since: string | null; href: string };

/**
 * The tasks from these readers that this person can do NOW, one per step. The Approvals count, My Day and the menu all use this, so they agree.
 * A key matching another list's key (expense:<claim>) is the same task and is counted once.
 */
export function simplificationActions(l: Simplification): Action[] {
  const own = l.ownFinish.state === "ok" ? l.ownFinish.data.items : [];
  const decidable = new Set(rows(l.leaveSteps).filter((r) => r.can_decide).map((r) => r.approval_id));
  return [
    ...own.filter((i) => i.can_decide || i.can_finish).map((i) => ({ key: `own-finish:${i.id}`, title: `Finish time to check: ${i.employee_name}`, since: i.sent_at, href: "/approvals#own-finish" })),
    ...rows(l.leaveSteps).filter((r) => r.can_decide).map((r) => ({ key: `approval:${r.approval_id}`, title: `Delayed leave you can decide: ${r.employee_name}`, since: r.step_since, href: "/approvals#delayed-leave" })),
    // moving the decision is this person's one task on it; whoever can also decide it already has the entry above
    ...rows(l.founderCover).filter((c) => c.can_move && !decidable.has(c.approval_id)).map((c) => ({ key: `approval:${c.approval_id}`, title: `Leave you can move to the other CEO or CTO: ${c.employee_name}`, since: c.step_since, href: "/approvals#founder-cover" })),
    ...rows(l.direct).filter(directIsMine).map((c) => ({ key: `expense:${c.claim_id}`, title: `${directTitle(c)}: ${c.claimant_name}`, since: null, href: "/approvals#direct-expenses" })),
    // one task for each person, however many of their claims wait for an answer
    ...rows(l.settlementPayments).map((t) => ({ key: `settlement-payment:${t.employee_id}`, title: `Reimbursement payment to confirm: ${t.employee_name}`, since: null, href: `/employees/${t.employee_id}?tab=compensation#settlement-payment` })),
  ];
}
export const simplificationFailed = (l: Simplification) =>
  [l.ownFinish, l.leaveSteps, l.founderCover, l.direct, l.settlementPayments].some((x) => x.state === "failed");
