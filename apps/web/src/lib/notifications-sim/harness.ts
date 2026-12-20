/**
 * Local test double for notification dispatch. Records "delivered" messages in memory; nothing is sent, no permission is requested, no network.
 */
import { evaluate, ACCESS_REASONS } from "./rules";
import {
  type CategoryId, type DeliveredMessage, type OpenResult, type OptInState, type Registration, type Session, type SimEvent, type SimRules, type World,
} from "./types";

/** Generic lock-screen copy. Deliberately identical for both leave outcomes; no names, reasons, ids, buttons or links. */
export const LOCK_SCREEN_TEXT: Record<CategoryId, { title: string; body: string }> = {
  forgot_clock_out: { title: "Attendance reminder", body: "Open Enginious OS to check your attendance." },
  pending_approval: { title: "Approval waiting", body: "Open Enginious OS to see what needs you." },
  leave_decision: { title: "Leave request update", body: "Open Enginious OS to see the update." },
  task_assigned: { title: "New task", body: "Open Enginious OS to see your tasks." },
  task_deadline: { title: "Task deadline", body: "Open Enginious OS to see your tasks." },
  task_overdue: { title: "Task overdue", body: "Open Enginious OS to see your tasks." },
  handover_received: { title: "Project handover", body: "Open Enginious OS to see your handovers." },
};

/** Effective state of one device for one category. Only "granted" delivers. */
export function optInState(reg: Registration, category: CategoryId): OptInState {
  if (!reg.browserSupportsPush) return "unsupported";
  const ios = reg.platform === "ios" || reg.platform === "ipados";
  if (ios && !reg.installedToHomeScreen) return "ios_needs_home_screen_install";
  if (reg.permission === "denied") return "denied";
  if (reg.subscription !== "active") return "revoked"; // stale endpoint or unsubscribed
  if (reg.permission === "default") return ios && !reg.explicitUserAction ? "ios_needs_user_action" : "default";
  if (!reg.categories[category]) return "disabled";
  return "granted";
}

export class NotificationSim {
  world: World;
  rules: SimRules;
  registrations: Registration[] = [];
  /** Who is signed in on each device right now (null = signed out). */
  deviceSessions: Record<string, string | null> = {};
  /** The recorded "delivered" messages (the test double's whole output). */
  delivered: DeliveredMessage[] = [];
  private sent = new Set<string>();
  private refs = new Map<string, SimEvent>();
  private counter = 0;

  constructor(world: World, rules: SimRules) { this.world = world; this.rules = rules; }

  register(reg: Registration, signedInUserId: string | null = reg.userId): void {
    // Idempotent per device: the latest registration (owner, opt-outs, subscription) replaces any earlier one for the same device id.
    this.registrations = this.registrations.filter((r) => r.deviceId !== reg.deviceId);
    this.registrations.push(reg);
    this.deviceSessions[reg.deviceId] = signedInUserId;
  }

  /** Which accounts currently own a registration for this device (at most one: the latest registration replaces any earlier one). */
  ownersOf(deviceId: string): string[] { return this.registrations.filter((r) => r.deviceId === deviceId).map((r) => r.userId); }

  /** Logout on a device: its subscription is unsubscribed (live delivery would delete the push endpoint) and the session cleared. */
  logout(deviceId: string): void {
    this.deviceSessions[deviceId] = null;
    for (const r of this.registrations) if (r.deviceId === deviceId) r.subscription = "unsubscribed";
  }

  /** Another person signs in on a shared device: nothing of the previous owner's carries over. */
  signInOnDevice(deviceId: string, userId: string): void { this.deviceSessions[deviceId] = userId; }

  /** Dispatch: re-derive the recipient from current state, suppress duplicates, deliver only to the recipient's own opted-in, signed-in devices. */
  dispatch(event: SimEvent): DeliveredMessage[] {
    const d = evaluate(this.world, event, this.rules);
    if (!d.send || this.sent.has(d.dedupeKey)) return [];
    const out: DeliveredMessage[] = [];
    for (const reg of this.registrations) {
      if (reg.userId !== d.recipientId) continue; // subscription belongs to someone else
      if (this.deviceSessions[reg.deviceId] !== d.recipientId) continue; // signed out, or another account now on the device
      if (optInState(reg, d.category) !== "granted") continue;
      const ref = `n${++this.counter}`; // opaque, not an entity id
      this.refs.set(ref, event);
      const text = LOCK_SCREEN_TEXT[d.category];
      out.push({ deviceId: reg.deviceId, recipientId: d.recipientId, category: d.category, title: text.title, body: text.body, ref });
    }
    if (out.length > 0) { this.sent.add(d.dedupeKey); this.delivered.push(...out); }
    return out;
  }

  /** Opening requires a valid session for the intended recipient and refetches CURRENT authorised data; it never trusts the notification. */
  openNotification(session: Session, ref: string): OpenResult {
    const event = this.refs.get(ref);
    if (!event) return "gone";
    if (!session || !session.valid) return "sign_in";
    const d = evaluate(this.world, event, this.rules);
    // The intended recipient is whoever the notification was delivered to.
    const intended = this.delivered.find((m) => m.ref === ref)?.recipientId;
    if (!intended || session.userId !== intended) return "denied";
    if (!this.world.users[session.userId]?.active) return "denied";
    if (!d.send) return ACCESS_REASONS.includes(d.reason) ? "denied" : "gone";
    if (d.recipientId !== session.userId) return "denied";
    return { status: "ok", category: d.category, data: this.currentData(event) };
  }

  private currentData(event: SimEvent): Record<string, unknown> {
    const w = this.world;
    switch (event.kind) {
      case "leave_final_decision": return { leaveStatus: w.leaveRequests[event.requestId]?.status };
      case "approval_step_created": return { decision: w.approvals[event.approvalId]?.decision };
      case "task_assigned": case "task_deadline_check": case "task_overdue_check": case "task_edited": {
        const t = w.tasks[event.taskId]; return { taskStatus: t?.status, dueDate: t?.dueDate };
      }
      case "handover_pm_assigned": return { handoverStatus: w.handovers[event.handoverId]?.status };
      case "clock_out_check": return { open: w.attendance[event.recordId]?.clockOutIso === null };
    }
  }
}
