"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { notifyAfterLeaveDecision } from "@/lib/email/leave-notifications";
import { plainMessage } from "@/lib/messages/plain";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

export type ApprovableEntityType = "leave_request" | "reimbursement_claim" | "timesheet" | "generated_letter" | "payroll_export_run";

/**
 * Resolves an approval workflow's own step 1 approver (the same resolver
 * decide_leave_approval() uses to advance later steps) BEFORE creating
 * anything, so a request/claim/letter/run never lands with no one able to
 * decide it — e.g. an employee with no manager assigned yet. Shared across
 * every entity type this engine handles (docs/09-extending-the-system.md).
 *
 * payroll_export_run has no single employee (it's company-wide), so its
 * role:finance/role:ceo steps resolve through resolve_approver_for_company()
 * instead of the employee-centric resolve_approver() every other entity
 * type uses — same split decide_leave_approval() itself makes.
 */
export async function resolveInitialApprover(
  supabase: SupabaseClient,
  entityType: ApprovableEntityType,
  companyId: string,
  employeeId: string,
  requesterUserId: string,
): Promise<{ workflowId: string; approverId: string } | { error: string }> {
  const { data: workflows } = await supabase
    .from("approval_workflows")
    .select("id")
    .eq("company_id", companyId)
    .eq("entity_type", entityType)
    .eq("is_active", true)
    .order("created_at", { ascending: true })
    .limit(1);
  const workflow = workflows?.[0];
  if (!workflow) return { error: "No approval workflow is configured for your company. Contact HR Admin." };

  const { data: step } = await supabase
    .from("approval_workflow_steps")
    .select("approver_type")
    .eq("workflow_id", workflow.id)
    .eq("step_order", 1)
    .single();
  if (!step) return { error: "This workflow has no first step configured. Contact HR Admin." };

  // CEO/CTO applicants (decision 19; HR Batch 1 correction, Q13): the database routes their leave itself — processed on submission only for a CEO or CTO
  // for all companies, otherwise sent to another all-companies CEO or CTO, or kept for HR to name a reviewer — so this pre-check never refuses them for
  // "no manager". Their reimbursement claims go
  // straight to Finance. Mirrors create_initial_approval(); this pre-check just
  // has to agree with it so a CEO is never refused for "no manager".
  const isExecutive =
    entityType === "leave_request" || entityType === "reimbursement_claim"
      ? (await supabase.rpc("i_am_c_level", { p_company_id: companyId })).data === true
      : false;
  if (isExecutive && entityType === "leave_request") {
    return { workflowId: workflow.id, approverId: requesterUserId };
  }
  const approverType = isExecutive ? "role:finance" : step.approver_type;

  // A payroll run's first step never goes to the person submitting it: the database picks the longest-standing OTHER eligible holder of the
  // role (create_initial_approval, HR Batch 1). This pre-check agrees with it: with two Finance holders either can submit; with one, the
  // message says what is needed and who arranges it, before anything is written.
  if (entityType === "payroll_export_run") {
    const other = await supabase.rpc("resolve_approver_for_company_excluding", { p_approver_type: approverType, p_company_id: companyId, p_exclude_user: requesterUserId });
    const notInstalled = !!other.error && (other.error.code === "42883" || other.error.code === "PGRST202");
    if (other.error && !notInstalled) return { error: "Couldn’t check who approves this payroll run. Nothing was changed. Try again." };
    if (!notInstalled) {
      if (other.data) return { workflowId: workflow.id, approverId: other.data };
      const { data: anyHolder } = await supabase.rpc("resolve_approver_for_company", { p_approver_type: approverType, p_company_id: companyId });
      if (anyHolder) {
        const who = approverType === "role:finance" ? "Finance" : approverType === "role:ceo" ? "executive" : approverType === "role:hr_admin" ? "HR" : approverType.replace("role:", "").replace(/_/g, " ");
        return { error: `This payroll run needs a second authorised ${who} person for this company to approve it, and you are the only one. Nothing was sent. A System Administrator can give that role for this company to an alternate in People & Access, HR roles.` };
      }
      return { error: "No approver could be resolved (e.g. no manager assigned, or no one holds the required role). Contact HR Admin." };
    }
  }

  const { data: approverId } =
    entityType === "payroll_export_run"
      ? await supabase.rpc("resolve_approver_for_company", { p_approver_type: approverType, p_company_id: companyId })
      : await supabase.rpc("resolve_approver", { p_approver_type: approverType, p_employee_id: employeeId });
  if (!approverId) {
    return { error: "No approver could be resolved (e.g. no manager assigned, or no one holds the required role). Contact HR Admin." };
  }
  // decide_leave_approval() already refuses to route any LATER step back to
  // the requester (self-approval prevention) — this first step is created
  // client-side before that function ever runs, so it needs the same check
  // here, or a single-Finance-user company could submit and approve their
  // own payroll run, for example.
  if (approverId === requesterUserId) {
    return {
      error: `The resolved approver for this workflow's first step (${approverType}) is you — you can't approve your own request. Contact HR Admin to assign a different approver.`,
    };
  }

  return { workflowId: workflow.id, approverId };
}

const decideSchema = z.object({
  approvalId: z.string().uuid(),
  decision: z.enum(["approved", "rejected"]),
  comments: z.string().optional(),
});

/**
 * One Server Action for every approvable entity type (leave, reimbursement
 * claims, timesheets, and whatever's next) — decide_leave_approval() itself
 * is entity-generic (supabase/migrations/20260927000000_...sql), so this
 * doesn't need to know which kind of approval it's deciding.
 */
export async function decideApproval(input: { approvalId: string; decision: "approved" | "rejected"; comments?: string }): Promise<{ error: string | null; stale?: "withdrawn" | "closed" }> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };

  const supabase = await createClient();

  const { data: approvalBefore } = await supabase
    .from("approvals")
    .select("entity_type, entity_id, approver_id")
    .eq("id", parsed.data.approvalId)
    .maybeSingle();

  const { error } = await supabase.rpc("decide_leave_approval", {
    p_approval_id: parsed.data.approvalId,
    p_decision: parsed.data.decision,
    p_comments: parsed.data.comments || null,
  });

  // leave_request approvals always resolve to a specific approver_id — only
  // recovery_credit's role-queue step (see schema.sql) ever leaves it null.
  // This can't happen for a leave_request here, but the column is nullable
  // now, so guard rather than assert.
  if (!error && approvalBefore?.entity_type === "leave_request" && approvalBefore.approver_id) {
    await notifyAfterLeaveDecision(supabase, { requestId: approvalBefore.entity_id, decidedByUserId: approvalBefore.approver_id });
  }

  revalidatePath("/approvals");
  revalidatePath("/leave");
  revalidatePath("/reimbursements");
  if (!error) return { error: null };

  // The decision was refused. When the step is no longer open (the person withdrew the request, or it was decided from another tab), say that
  // in one sentence and mark the answer `stale`: the page reloads its list, so the row that could not be decided is gone.
  const { data: approvalAfter } = await supabase.from("approvals").select("decision").eq("id", parsed.data.approvalId).maybeSingle();
  const withdrawn = approvalAfter?.decision === "cancelled" || /was cancelled by the person who sent it/.test(error.message);
  const closed = withdrawn || (approvalAfter && approvalAfter.decision !== "pending") || /already been decided|no longer waiting for a decision|no longer exists/.test(error.message);
  if (withdrawn) return { error: "This request was cancelled by the person who sent it, so there is nothing to decide. Your list has been updated.", stale: "withdrawn" as const };
  if (closed) return { error: "This request was already decided or closed, so nothing was changed. Your list has been updated.", stale: "closed" as const };
  // Annual Leave whose balance on record covers the days but is not confirmed by HR: held, never a shortfall (hint advance_confirmation_needed).
  if ((error as { hint?: string }).hint === "advance_confirmation_needed") return { error: LEAVE_CONFIRMATION_NEEDED };
  return { error: plainMessage(error.message) };
}

/** Said on the approve button's refusal when HR's confirmation of the Annual Leave balance is missing. Nothing was approved or taken off. */
const LEAVE_CONFIRMATION_NEEDED = "Next: HR confirms this Annual Leave balance, then you can approve. The balance on record is provisional. Nothing was approved or taken off.";
