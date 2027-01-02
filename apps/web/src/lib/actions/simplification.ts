"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { plainMessage } from "@/lib/messages/plain";
import type { RoundAState } from "@/lib/actions/roundA";

/**
 * The actions added with database updates 128 to 131. Each is one call to a function that checks who may do it; nothing is retried here.
 * A lost answer is handled by the form (useSafeForm), which says to check before trying again.
 */
const id = z.string().uuid();
const words = z.string().trim().max(1000);

async function call(fn: string, args: Record<string, unknown>, done: string): Promise<RoundAState> {
  const supabase = await createClient();
  const { data, error } = await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }).rpc(fn, args);
  if (error) return { error: error.code ? plainMessage(error.message) : "We couldn't confirm the change. Refresh to check the status.", done: null };
  for (const path of ["/approvals", "/attendance", "/alerts", "/leave", "/reimbursements"]) revalidatePath(path);
  // The decision was recorded, and the database says what became of it: never report a held or replaced change as applied.
  if (data === "approved_held") return { error: null, done: "Approved. It is not applied yet: the reason is shown with the request." };
  if (data === "superseded") return { error: null, done: "The shift changed after this was sent, so nothing was changed. A new request is needed." };
  return { error: null, done };
}

const parse = <T extends z.ZodRawShape>(shape: T, form: FormData) => z.object(shape).safeParse(Object.fromEntries(form));
const invalid = (what: string): RoundAState => ({ error: `${what} Nothing was saved.`, done: null });

export async function proposeOwnFinish(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ sessionId: id, clockOut: z.string().datetime({ offset: true }), reason: words.min(3) }, form);
  if (!d.success) return invalid("Give the finish time and a short reason.");
  return call("hr_self_clock_propose", { p_session_id: d.data.sessionId, p_clock_out_at: d.data.clockOut, p_reason: d.data.reason }, "Sent for checking. Your shift changes only after approval.");
}
export async function decideOwnFinish(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ proposalId: id, revision: z.coerce.number().int(), decision: z.enum(["approve", "reject"]), note: words.optional() }, form);
  if (!d.success) return invalid("Check the request and try again.");
  if (d.data.decision === "reject" && (d.data.note ?? "").length < 3) return invalid("Say why you are returning it.");
  return call("hr_self_clock_decide", { p_id: d.data.proposalId, p_revision: d.data.revision, p_approve: d.data.decision === "approve", p_note: d.data.note || null }, d.data.decision === "approve" ? "Approved and applied." : "Returned with your reason.");
}
export async function finishOwnFinish(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ proposalId: id, revision: z.coerce.number().int() }, form);
  if (!d.success) return invalid("Check the request and try again.");
  return call("hr_self_clock_finish", { p_id: d.data.proposalId, p_revision: d.data.revision }, "Applied.");
}
export async function verifyAndApprove(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ requestId: id, note: words.min(3), revision: z.coerce.number().int().optional() }, form);
  if (!d.success) return invalid("Record what you checked.");
  return call("recovery_verify_and_approve", { p_request_id: d.data.requestId, p_note: d.data.note, p_revision: d.data.revision ?? null }, "Hours verified and Recovery Leave approved.");
}
export async function reconcileAlerts(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ companyId: id, expected: z.string().regex(/^[0-9a-f]{32}$/) }, form);
  if (!d.success) return invalid("Reload the page and try again.");
  const supabase = await createClient();
  const { data, error } = await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }> }).rpc("recovery_alerts_reconcile", { p_company_id: d.data.companyId, p_apply: true, p_expected: d.data.expected });
  revalidatePath("/alerts"); // also after a refusal, so the number shown is read again
  if (error) return { error: plainMessage(error.message), done: null };
  const moved = Number((data as { moved_to_history?: number } | null)?.moved_to_history ?? 0);
  return { error: null, done: moved === 0 ? "Checked. No resolved alert was left in the list." : `${moved} resolved ${moved === 1 ? "alert" : "alerts"} moved to history.` };
}
export async function decideOverdueLeave(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ approvalId: id, decision: z.enum(["approve", "reject"]), note: words.min(5).max(500) }, form);
  if (!d.success) return invalid("Confirm team cover or the absence in a short reason.");
  return call("leave_hr_direct_decide", { p_approval_id: d.data.approvalId, p_approve: d.data.decision === "approve", p_note: d.data.note }, d.data.decision === "approve" ? "Approved." : "Rejected.");
}
export async function moveToOtherFounder(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ approvalId: id, founderId: id, reason: words.min(5).max(500) }, form);
  if (!d.success) return invalid("Choose the CEO or CTO and say why.");
  return call("leave_founder_cover", { p_approval_id: d.data.approvalId, p_founder_employee_id: d.data.founderId, p_reason: d.data.reason }, "Moved. The waiting time is kept.");
}
export async function clearAsManager(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ claimId: id, version: z.coerce.number().int(), note: words.optional() }, form);
  if (!d.success) return invalid("Check the expense and try again.");
  return call("expense_founder_clear", { p_claim: d.data.claimId, p_version: d.data.version, p_note: d.data.note || null }, "Approved. It is paid through payroll unless a direct payment is started.");
}
export async function reserveDirect(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ claimId: id }, form);
  if (!d.success) return invalid("Check the expense and try again.");
  return call("expense_direct_reserve", { p_claim: d.data.claimId }, "Held for direct payment. Payroll will not pick it up.");
}
export async function releaseDirect(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ claimId: id, reason: words.min(10) }, form);
  if (!d.success) return invalid("Confirm that nothing was paid, and why (at least 10 characters).");
  return call("expense_direct_release", { p_claim: d.data.claimId, p_reason: d.data.reason }, "Given back. It is paid through payroll.");
}
export async function confirmDirect(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ claimId: id, proofId: id }, form);
  if (!d.success) return invalid("Reload the page and check the proof.");
  return call("expense_direct_confirm", { p_claim: d.data.claimId, p_proof: d.data.proofId }, "Payment confirmed.");
}
export async function reconcileDirect(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ claimId: id, proofId: id.optional(), outcome: z.enum(["paid", "not_paid"]), reason: words.min(10) }, form);
  if (!d.success) return invalid("Record what you checked (at least 10 characters).");
  return call("expense_direct_reconcile", { p_claim: d.data.claimId, p_paid: d.data.outcome === "paid", p_reason: d.data.reason, p_proof: d.data.proofId ?? null }, d.data.outcome === "paid" ? "Recorded as paid." : "Recorded as not paid. It is paid through payroll.");
}
export async function unsureDirect(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ claimId: id, reason: words.min(10) }, form);
  if (!d.success) return invalid("Say what happened to the transfer (at least 10 characters).");
  return call("expense_direct_unsure", { p_claim: d.data.claimId, p_reason: d.data.reason }, "Held. Finance will check it.");
}
export async function reviewReversal(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ reversalId: id, outcome: z.enum(["confirm", "reject", "hold"]), note: words.min(10) }, form);
  if (!d.success) return invalid("Record what you checked (at least 10 characters).");
  return call("expense_reversal_review", { p_reversal: d.data.reversalId, p_outcome: d.data.outcome, p_note: d.data.note },
    d.data.outcome === "confirm" ? "Reversal confirmed. Nothing is paid until a route is chosen." : d.data.outcome === "reject" ? "Recorded: the payment stands." : "Held for manual review.");
}
export async function repayReversal(_p: RoundAState, form: FormData): Promise<RoundAState> {
  const d = parse({ reversalId: id, route: z.enum(["payroll", "direct"]) }, form);
  if (!d.success) return invalid("Choose how it is paid.");
  return call("expense_reversal_repay", { p_reversal: d.data.reversalId, p_route: d.data.route }, d.data.route === "payroll" ? "It will be paid through payroll." : "Held for a new direct payment.");
}
