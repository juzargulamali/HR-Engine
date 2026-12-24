import { randomUUID } from "node:crypto";
import type { RlsTestDatabase } from "./harness";

// HR Batch 1 round 2 (owner answer 14): approved leave is cancelled only when the manager approves the employee's ask.
// Suites that need "this approved leave was cancelled" as a step of another story use these helpers. They go through the same functions
// the screens call: the employee asks (cancel_leave_request), and the person assigned the open step decides it (decide_leave_approval).

/** The open step of a change to approved leave (cancel, change of dates, unused days), or null when none is waiting for a manager. */
export async function openLeaveChangeStep(db: RlsTestDatabase, requestId: string): Promise<{ approvalId: string; approverId: string; changeId: string } | null> {
  const row = (await db.seed(`
    select a.id as approval_id, a.approver_id, c.id as change_id
    from leave_change_requests c join approvals a on a.id = c.approval_id
    where c.leave_request_id = '${requestId}' and c.status = 'waiting_manager' and a.decision = 'pending'`)).rows[0] as { approval_id: string; approver_id: string; change_id: string } | undefined;
  return row ? { approvalId: row.approval_id, approverId: row.approver_id, changeId: row.change_id } : null;
}

/**
 * The employee asks to cancel. A request that was still waiting is withdrawn at once ("withdrawn"; also the answer on a database from
 * before this rule, where the requester's own call cancelled approved leave). For approved leave that has not started, the assigned
 * approver then approves the cancellation ("cancelled_with_approval"): the net days come back once, in the approver's session.
 * `fixtureManager`: for suites whose fixture employees have no manager. When the ask finds nobody to decide it, a fictional manager is
 * written for the employee (as the database owner) and the employee sends the ask on (leave_change_send_to_manager), as they would after
 * HR assigned one. Throws when nobody can be found to decide.
 */
export async function cancelLeaveWithApproval(db: RlsTestDatabase, requesterUserId: string, requestId: string, opts: { fixtureManager?: boolean } = {}): Promise<"withdrawn" | "cancelled_with_approval"> {
  await db.asUserCommit(requesterUserId, (q) => q("select cancel_leave_request($1)", [requestId]));
  const status = ((await db.seed(`select status::text as status from leave_requests where id = '${requestId}'`)).rows[0] as { status: string }).status;
  if (status === "cancelled") return "withdrawn";
  let step = await openLeaveChangeStep(db, requestId);
  if (!step && opts.fixtureManager) {
    const e = (await db.seed(`select e.id, e.company_id, e.country_code from employees e join leave_requests r on r.employee_id = e.id where r.id = '${requestId}'`)).rows[0] as { id: string; company_id: string; country_code: string };
    const userId = randomUUID();
    const employeeId = randomUUID();
    await db.seed(`
      insert into auth.users (id, email) values ('${userId}', 'fixture-manager-${userId.slice(0, 8)}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date)
        values ('${employeeId}', '${userId}', 'FM-${employeeId.slice(0, 8)}', '${e.company_id}', '${e.country_code}', 'Fictional', 'Manager', '2024-01-01');
      update employees set manager_id = '${employeeId}' where id = '${e.id}';`);
    const change = (await db.seed(`select id from leave_change_requests where leave_request_id = '${requestId}' and status = 'waiting_manager'`)).rows[0] as { id: string } | undefined;
    if (change) await db.asUserCommit(requesterUserId, (q) => q("select leave_change_send_to_manager($1)", [change.id]));
    step = await openLeaveChangeStep(db, requestId);
  }
  if (!step) {
    throw new Error(`The cancellation of leave request ${requestId} has nobody to decide it (status ${status}): give the employee an active manager in this fixture.`);
  }
  const decider = step;
  await db.asUserCommit(decider.approverId, (q) => q("select decide_leave_approval($1, 'approved'::approval_decision, null)", [decider.approvalId]));
  return "cancelled_with_approval";
}
