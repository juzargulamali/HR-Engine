/**
 * LOCAL SIMULATION ONLY (Stage 6A feasibility). Not Web Push, not wired to any route, page or client component, never requests permission, sends nothing.
 * Facts about the real app are encoded as fixtures/inputs; the source file each came from is cited in rules.ts and docs/enginious-os/modules/pwa-notifications-feasibility.md.
 */

export const CATEGORIES = [
  "forgot_clock_out",
  "pending_approval",
  "leave_decision",
  "task_assigned",
  "task_deadline",
  "task_overdue",
  "handover_received",
] as const;
export type CategoryId = (typeof CATEGORIES)[number];

/** Per device, per category. Only "granted" ever delivers. */
export type OptInState =
  | "unsupported"
  | "default"
  | "granted"
  | "denied"
  | "disabled"
  | "revoked"
  | "ios_needs_home_screen_install"
  | "ios_needs_user_action";

export type Platform = "ios" | "ipados" | "android" | "desktop";

export interface Registration {
  deviceId: string;
  /** Owner of the subscription at the time it was made. */
  userId: string;
  platform: Platform;
  browserSupportsPush: boolean;
  /** Installed to the Home Screen (iOS/iPadOS push needs this). */
  installedToHomeScreen: boolean;
  /** The person explicitly tapped the enable control (iOS/iPadOS needs a user gesture). */
  explicitUserAction: boolean;
  permission: "default" | "granted" | "denied";
  /** Explicit per-category opt-in. Missing = not opted in. */
  categories: Partial<Record<CategoryId, boolean>>;
  subscription: "active" | "stale" | "unsubscribed";
}

// ---- World snapshot: current, authoritative state (what the database would say now). ----
export interface SimUser { active: boolean }
export interface AttendanceRecord { id: string; employeeId: string; clockInIso: string; clockOutIso: string | null }
export interface ApprovalStep {
  id: string;
  /** null = queue step (queue_roles): no single recipient. */
  approverId: string | null;
  decision: "pending" | "approved" | "rejected" | "skipped";
  requestId: string;
  /**
   * Position in the workflow (approvals.step_order, 20260926000000_phase3_leave_and_approvals.sql line ~162). The app inserts step N+1 only after step N is
   * approved (decide_leave_approval, lines ~309-322), so the ACTIVE step is the pending one with no lower-ordered pending sibling.
   */
  stepOrder: number;
}
export type RequestStatus = "draft" | "submitted" | "pending_approval" | "approved" | "rejected" | "cancelled";
export interface LeaveRequest { id: string; requesterId: string; status: RequestStatus }
export type TaskStatus = "todo" | "in_progress" | "ready_for_review" | "done" | "cancelled" | "deferred";
export interface Task {
  id: string;
  /** Project the task belongs to (proj_tasks.project_id); access is checked per project. */
  projectId: string;
  /** Identity of the CURRENT assignment (changes every time the assignee is set, including A -> B -> A). Distinguishes a new assignment from a replay. */
  assignmentEventId: string;
  assigneeId: string; status: TaskStatus;
  blocked: boolean;
  dueDate: string | null;
  countryCode: string | null;
}
export type HandoverStatus = "draft" | "submitted" | "pm_assigned" | "clarification_requested" | "accepted" | "withdrawn";
export interface Handover { id: string; projectId: string; status: HandoverStatus; pmUserId: string | null; pmAssignedAt: string | null }

export interface World {
  nowIso: string;
  users: Record<string, SimUser>;
  /** Current project-module access per user. */
  projectAccess: Record<string, boolean>;
  /** Per-project grants: userId -> project ids they may currently open. Both this and projectAccess must allow. Proposed model; the real per-project check is Unverified. */
  projectGrants: Record<string, string[]>;
  attendance: Record<string, AttendanceRecord>;
  approvals: Record<string, ApprovalStep>;
  leaveRequests: Record<string, LeaveRequest>;
  tasks: Record<string, Task>;
  handovers: Record<string, Handover>;
}

// ---- Rules supplied from outside (unresolved owner decisions are inputs, never defaults). ----
export interface ClockOutRuleResult { remind: boolean; occurrenceKey: string }
export type ClockOutReminderRule = (record: AttendanceRecord, nowIso: string) => ClockOutRuleResult;
export interface SimRules {
  /** null = the owner has not defined it: nothing is sent. */
  clockOutReminder: ClockOutReminderRule | null;
  /** Days before the due date to remind (0 = on the due date). null = not defined: no deadline reminder. */
  deadlineLeadDays: number | null;
}

// ---- Events (triggers only; recipients are derived from the world, never from the event). ----
export type SimEvent =
  | { kind: "clock_out_check"; recordId: string }
  | { kind: "approval_step_created"; approvalId: string }
  | { kind: "leave_final_decision"; requestId: string }
  | { kind: "task_assigned"; taskId: string; assigneeId: string; eventId: string }
  | { kind: "task_edited"; taskId: string }
  | { kind: "task_deadline_check"; taskId: string }
  | { kind: "task_overdue_check"; taskId: string }
  | { kind: "handover_pm_assigned"; handoverId: string };

export type SuppressReason =
  | "rule_unresolved" | "no_open_record" | "not_due" | "unrelated_event"
  | "queue_step_no_single_recipient" | "step_not_pending" | "step_not_active" | "request_not_awaiting_decision" | "not_current_approver"
  | "not_final" | "not_requester"
  | "not_current_assignee" | "task_closed" | "task_not_actionable" | "no_due_date" | "lead_time_unresolved" | "not_overdue"
  | "handover_not_pm_assigned" | "not_intended_recipient" | "no_project_access"
  | "recipient_inactive" | "missing_entity";

export type Decision =
  | { send: true; category: CategoryId; recipientId: string; dedupeKey: string }
  | { send: false; reason: SuppressReason; category: CategoryId | null };

/** What a lock screen shows: generic, no names, reasons, ids, buttons or deep links. `ref` is an opaque token, not an entity id. */
export interface DeliveredMessage { deviceId: string; recipientId: string; category: CategoryId; title: string; body: string; ref: string }

export type Session = { userId: string; valid: boolean } | null;
export type OpenResult =
  | "sign_in" | "denied" | "gone"
  | { status: "ok"; category: CategoryId; data: Record<string, unknown> };
