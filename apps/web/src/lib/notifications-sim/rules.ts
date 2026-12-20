/**
 * Recipient + eligibility rules per category. Each cites the repo source it was traced from. PROPOSED QA rules, not policy: gaps are listed in
 * docs/enginious-os/modules/pwa-notifications-feasibility.md. Pure functions of (world, event, rules); no I/O.
 */
import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import type { CategoryId, Decision, SimEvent, SimRules, SuppressReason, World } from "./types";

/** No rule defined: the forgot-to-clock-out reminder and deadline lead time are owner decisions (see feasibility doc), so nothing is sent. */
export const UNRESOLVED_RULES: SimRules = { clockOutReminder: null, deadlineLeadDays: null };

const no = (category: CategoryId | null, reason: SuppressReason): Decision => ({ send: false, reason, category });

/** Task statuses the app treats as the assignee's actionable work. Source: apps/web/src/lib/projects/work-attention.ts (OPEN todo/in_progress/ready_for_review; the assignee's own overdue/due-today list also skips ready_for_review and blocked tasks, lines ~79-82). */
const ACTIONABLE: readonly string[] = ["todo", "in_progress"];
/** Source: supabase/migrations/20261120000100_proj_core_tables.sql proj_tasks.status check. */
const CLOSED: readonly string[] = ["done", "cancelled", "deferred"];

function businessToday(w: World, countryCode: string | null): string {
  // Task due_date is a plain date (proj_tasks.due_date date). Time zone for "today": company country via packages/domain/src/businessTime.ts. Which country applies to a task is Unverified.
  return getBusinessDateString(resolveCountryTimeZone(countryCode), new Date(w.nowIso));
}

function hasProjectAccess(w: World, userId: string, projectId: string): boolean {
  return !!w.projectAccess[userId] && !!w.projectGrants[userId]?.includes(projectId);
}

function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Decide whether `event` should notify, and exactly whom, from CURRENT world state. Used at dispatch and again at open (re-evaluated), so a stale
 * event can never reach, or reveal data to, someone who is no longer the right recipient.
 */
export function evaluate(w: World, event: SimEvent, rules: SimRules): Decision {
  switch (event.kind) {
    case "task_edited":
      return no(null, "unrelated_event");

    case "clock_out_check": {
      // Source for "open session": apps/web/src/lib/attendance/open-session.ts (clock-in without clock-out). No reminder rule exists in the repo (grep: only HR's after-the-fact close, hr_close_attendance_session, and FORGOT_CLOCK_OUT_REASON): rule is injected.
      const c: CategoryId = "forgot_clock_out";
      const rec = w.attendance[event.recordId];
      if (!rec) return no(c, "missing_entity");
      if (rec.clockOutIso) return no(c, "no_open_record");
      if (!w.users[rec.employeeId]?.active) return no(c, "recipient_inactive");
      if (!rules.clockOutReminder) return no(c, "rule_unresolved");
      const r = rules.clockOutReminder(rec, w.nowIso);
      if (!r.remind) return no(c, "not_due");
      return { send: true, category: c, recipientId: rec.employeeId, dedupeKey: `${c}:${rec.id}:${r.occurrenceKey}` };
    }

    case "approval_step_created": {
      // Source: approvals row (supabase/migrations/20260926000000_phase3_leave_and_approvals.sql) and decide_leave_approval(): only approvals.approver_id may decide while decision='pending'. Queue steps (approver_id null, queue_roles; 20261106000000_...) have several eligible deciders (apps/web/src/lib/approvals/pending.ts isQueueDecisionEligible): out of scope here, flagged.
      const c: CategoryId = "pending_approval";
      const step = w.approvals[event.approvalId];
      if (!step) return no(c, "missing_entity");
      if (step.approverId === null) return no(c, "queue_step_no_single_recipient");
      if (step.decision !== "pending") return no(c, "step_not_pending");
      // Active step only: a step with a lower-ordered pending sibling is not yet theirs (the app creates step N+1 only after N is approved).
      if (Object.values(w.approvals).some((o) => o.requestId === step.requestId && o.id !== step.id && o.decision === "pending" && o.stepOrder < step.stepOrder)) return no(c, "step_not_active");
      const req = w.leaveRequests[step.requestId];
      if (!req || (req.status !== "submitted" && req.status !== "pending_approval")) return no(c, "request_not_awaiting_decision");
      if (req.requesterId === step.approverId) return no(c, "not_current_approver"); // own request is never theirs to decide (pending.ts isQueueDecisionEligible)
      if (!w.users[step.approverId]?.active) return no(c, "recipient_inactive");
      return { send: true, category: c, recipientId: step.approverId, dedupeKey: `${c}:${step.id}:${step.approverId}` };
    }

    case "leave_final_decision": {
      // Source: leave_requests.status set to approved/rejected by decide_leave_approval (20260926000000 lines ~302, ~367); cancelled is not a decision (20261026000001).
      const c: CategoryId = "leave_decision";
      const req = w.leaveRequests[event.requestId];
      if (!req) return no(c, "missing_entity");
      if (req.status !== "approved" && req.status !== "rejected") return no(c, "not_final");
      if (!w.users[req.requesterId]?.active) return no(c, "recipient_inactive");
      return { send: true, category: c, recipientId: req.requesterId, dedupeKey: `${c}:${req.id}:${req.status}` };
    }

    case "task_assigned": {
      // Source: proj_tasks.assignee_id (20261120000100_proj_core_tables.sql); existing in-app text: project_task_assigned in apps/web/src/lib/projects/notification-text.ts.
      const c: CategoryId = "task_assigned";
      const t = w.tasks[event.taskId];
      if (!t) return no(c, "missing_entity");
      if (t.assigneeId !== event.assigneeId || t.assignmentEventId !== event.eventId) return no(c, "not_current_assignee"); // reassigned since, or a stale earlier assignment event
      if (CLOSED.includes(t.status)) return no(c, "task_closed");
      if (!w.users[t.assigneeId]?.active) return no(c, "recipient_inactive");
      if (!hasProjectAccess(w, t.assigneeId, t.projectId)) return no(c, "no_project_access");
      // Key is the assignment event identity: A -> B -> A is three events (three notices); the same event delivered twice is one.
      return { send: true, category: c, recipientId: t.assigneeId, dedupeKey: `${c}:${t.id}:${t.assigneeId}:${event.eventId}` };
    }

    case "task_deadline_check": {
      const c: CategoryId = "task_deadline";
      const t = w.tasks[event.taskId];
      if (!t) return no(c, "missing_entity");
      if (CLOSED.includes(t.status)) return no(c, "task_closed");
      if (!ACTIONABLE.includes(t.status) || t.blocked) return no(c, "task_not_actionable");
      if (!t.dueDate) return no(c, "no_due_date");
      if (rules.deadlineLeadDays === null) return no(c, "lead_time_unresolved");
      if (!w.users[t.assigneeId]?.active) return no(c, "recipient_inactive");
      if (!hasProjectAccess(w, t.assigneeId, t.projectId)) return no(c, "no_project_access");
      const today = businessToday(w, t.countryCode);
      if (today > t.dueDate) return no(c, "not_due"); // already overdue: the overdue category owns that
      if (today < addDays(t.dueDate, -rules.deadlineLeadDays)) return no(c, "not_due");
      // Key includes the due date: rescheduling creates a new, single reminder for the new date.
      return { send: true, category: c, recipientId: t.assigneeId, dedupeKey: `${c}:${t.id}:${t.assigneeId}:${t.dueDate}` };
    }

    case "task_overdue_check": {
      // Source: work-attention.ts "late = due_date < today" (strictly after the due date's business day).
      const c: CategoryId = "task_overdue";
      const t = w.tasks[event.taskId];
      if (!t) return no(c, "missing_entity");
      if (CLOSED.includes(t.status)) return no(c, "task_closed");
      if (!ACTIONABLE.includes(t.status) || t.blocked) return no(c, "task_not_actionable");
      if (!t.dueDate) return no(c, "no_due_date");
      if (!w.users[t.assigneeId]?.active) return no(c, "recipient_inactive");
      if (!hasProjectAccess(w, t.assigneeId, t.projectId)) return no(c, "no_project_access");
      if (!(businessToday(w, t.countryCode) > t.dueDate)) return no(c, "not_overdue");
      return { send: true, category: c, recipientId: t.assigneeId, dedupeKey: `${c}:${t.id}:${t.assigneeId}:${t.dueDate}` };
    }

    case "handover_pm_assigned": {
      // Source: proj_handovers.status/pm_user_id (20261120000100); handover-process.ts (pm_assigned = PM must accept or clarify); notification-text.ts project_handover_assigned.
      const c: CategoryId = "handover_received";
      const h = w.handovers[event.handoverId];
      if (!h) return no(c, "missing_entity");
      if (h.status !== "pm_assigned") return no(c, "handover_not_pm_assigned"); // withdrawn, accepted, clarification_requested, ...
      if (!h.pmUserId) return no(c, "not_intended_recipient");
      if (!w.users[h.pmUserId]?.active) return no(c, "recipient_inactive");
      if (!hasProjectAccess(w, h.pmUserId, h.projectId)) return no(c, "no_project_access");
      return { send: true, category: c, recipientId: h.pmUserId, dedupeKey: `${c}:${h.id}:${h.pmUserId}:${h.pmAssignedAt ?? ""}` };
    }
  }
}

/** Reasons that mean "you may no longer see this" (denied) rather than "this is no longer pending" (gone), for the on-open check. */
export const ACCESS_REASONS: readonly SuppressReason[] = [
  "not_current_approver", "step_not_active", "not_current_assignee", "not_intended_recipient", "no_project_access", "recipient_inactive", "not_requester",
];
