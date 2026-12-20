import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { NotificationSim, optInState, LOCK_SCREEN_TEXT } from "./harness";
import { UNRESOLVED_RULES } from "./rules";
import { CATEGORIES, type CategoryId, type Registration, type SimRules, type World } from "./types";

const NOW = "2026-12-20T09:00:00Z";
// TEST FIXTURE ONLY, not policy: the real reminder rule is an unresolved owner decision (see feasibility doc).
const fixtureClockOutRule: SimRules["clockOutReminder"] = (rec, now) => ({ remind: Date.parse(now) - Date.parse(rec.clockInIso) > 10 * 3600_000, occurrenceKey: "fixture-1" });
const RULES: SimRules = { clockOutReminder: fixtureClockOutRule, deadlineLeadDays: 1 };

function world(over: Partial<World> = {}): World {
  const u = (active = true) => ({ active });
  return {
    nowIso: NOW,
    users: { emp: u(), mgr: u(), mgr2: u(), pm: u(), other: u(), asg: u(), asg2: u() },
    projectAccess: { pm: true, asg: true, asg2: true, other: true },
    projectGrants: { pm: ["P1"], asg: ["P1", "P2"], asg2: ["P1", "P2"], other: ["P1"] },
    attendance: { a1: { id: "a1", employeeId: "emp", clockInIso: "2026-12-19T20:00:00Z", clockOutIso: null } },
    approvals: { s1: { id: "s1", approverId: "mgr", decision: "pending", requestId: "L1", stepOrder: 1 }, q1: { id: "q1", approverId: null, decision: "pending", requestId: "L1", stepOrder: 1 } },
    leaveRequests: { L1: { id: "L1", requesterId: "emp", status: "pending_approval" } },
    tasks: { T1: { id: "T1", projectId: "P1", assignmentEventId: "e1", assigneeId: "asg", status: "todo", blocked: false, dueDate: "2026-12-21", countryCode: "AE" } },
    handovers: { H1: { id: "H1", projectId: "P1", status: "pm_assigned", pmUserId: "pm", pmAssignedAt: "2026-12-19T10:00:00Z" } },
    ...over,
  };
}
function reg(deviceId: string, userId: string, over: Partial<Registration> = {}): Registration {
  return {
    deviceId, userId, platform: "desktop", browserSupportsPush: true, installedToHomeScreen: false, explicitUserAction: true, permission: "granted",
    categories: Object.fromEntries(CATEGORIES.map((c) => [c, true])), subscription: "active", ...over,
  };
}
function sim(w = world(), rules = RULES) {
  const s = new NotificationSim(w, rules);
  for (const id of ["emp", "mgr", "mgr2", "pm", "other", "asg", "asg2"]) s.register(reg(`d-${id}`, id));
  return s;
}
const who = (s: NotificationSim) => s.delivered.map((m) => m.recipientId);

describe("routing: one right recipient per category", () => {
  it("1 forgot to clock out: only the employee with the open record", () => {
    const s = sim(); s.dispatch({ kind: "clock_out_check", recordId: "a1" });
    expect(who(s)).toEqual(["emp"]);
  });
  it("1 suppressed after clock-out and when the rule is unresolved (never a default cutoff)", () => {
    const w = world(); w.attendance.a1!.clockOutIso = "2026-12-20T08:00:00Z";
    expect(sim(w).dispatch({ kind: "clock_out_check", recordId: "a1" })).toEqual([]);
    expect(sim(world(), UNRESOLVED_RULES).dispatch({ kind: "clock_out_check", recordId: "a1" })).toEqual([]);
  });
  it("1 does not remind inside the rule's window and does not change attendance", () => {
    const w = world(); w.attendance.a1!.clockInIso = "2026-12-20T08:00:00Z";
    const before = JSON.stringify(w.attendance);
    expect(sim(w).dispatch({ kind: "clock_out_check", recordId: "a1" })).toEqual([]);
    expect(JSON.stringify(w.attendance)).toBe(before);
  });
  it("2 pending approval: only the current approver; not requester, not other managers", () => {
    const s = sim(); s.dispatch({ kind: "approval_step_created", approvalId: "s1" });
    expect(who(s)).toEqual(["mgr"]);
  });
  it("2 suppressed after decision, cancellation, reassignment, queue step", () => {
    for (const mutate of [
      (w: World) => { w.approvals.s1!.decision = "approved"; },
      (w: World) => { w.approvals.s1!.decision = "rejected"; },
      (w: World) => { w.leaveRequests.L1!.status = "cancelled"; },
    ]) { const w = world(); mutate(w); expect(sim(w).dispatch({ kind: "approval_step_created", approvalId: "s1" })).toEqual([]); }
    const w = world(); w.approvals.s1!.approverId = "mgr2";
    const s = sim(w); s.dispatch({ kind: "approval_step_created", approvalId: "s1" });
    expect(who(s)).toEqual(["mgr2"]); // follows the CURRENT approver, never the old one
    expect(sim().dispatch({ kind: "approval_step_created", approvalId: "q1" })).toEqual([]); // queue: no single recipient (flagged)
  });
  it("3 leave approved and rejected: only the requester, final decision only, identical lock-screen text", () => {
    const texts: string[] = [];
    for (const status of ["approved", "rejected"] as const) {
      const w = world(); w.leaveRequests.L1!.status = status;
      const s = sim(w); s.dispatch({ kind: "leave_final_decision", requestId: "L1" });
      expect(who(s)).toEqual(["emp"]);
      texts.push(`${s.delivered[0]!.title}|${s.delivered[0]!.body}`);
    }
    expect(texts[0]).toBe(texts[1]);
    for (const status of ["pending_approval", "cancelled", "submitted"] as const) {
      const w = world(); w.leaveRequests.L1!.status = status;
      expect(sim(w).dispatch({ kind: "leave_final_decision", requestId: "L1" })).toEqual([]);
    }
  });
  it("4 new task: current assignee only; unrelated edits ignored; reassignment", () => {
    const s = sim(); s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" });
    expect(who(s)).toEqual(["asg"]);
    expect(s.dispatch({ kind: "task_edited", taskId: "T1" })).toEqual([]);
    const w = world(); w.tasks.T1!.assigneeId = "asg2"; w.tasks.T1!.assignmentEventId = "e2"; // reassigned before the first notice went out
    expect(sim(w).dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    const s2 = sim(w); s2.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg2", eventId: "e2" });
    expect(who(s2)).toEqual(["asg2"]);
  });
  it("5 deadline: assignee, lead time injected, open task with due date; none when lead time unresolved", () => {
    const s = sim(); s.dispatch({ kind: "task_deadline_check", taskId: "T1" });
    expect(who(s)).toEqual(["asg"]);
    expect(sim(world(), UNRESOLVED_RULES).dispatch({ kind: "task_deadline_check", taskId: "T1" })).toEqual([]);
    const w = world(); w.tasks.T1!.dueDate = null;
    expect(sim(w).dispatch({ kind: "task_deadline_check", taskId: "T1" })).toEqual([]);
    const w2 = world(); w2.tasks.T1!.dueDate = "2026-12-30";
    expect(sim(w2).dispatch({ kind: "task_deadline_check", taskId: "T1" })).toEqual([]);
  });
  it("5 rescheduling gives one new reminder for the new date, not a repeat for the old one", () => {
    const w = world(); const s = sim(w);
    s.dispatch({ kind: "task_deadline_check", taskId: "T1" });
    s.dispatch({ kind: "task_deadline_check", taskId: "T1" });
    expect(s.delivered).toHaveLength(1);
    w.nowIso = "2026-12-21T09:00:00Z"; w.tasks.T1!.dueDate = "2026-12-22"; // moved later; lead 1 day -> due today in Dubai
    s.dispatch({ kind: "task_deadline_check", taskId: "T1" });
    expect(s.delivered).toHaveLength(2);
  });
  it("5/6 date-only deadlines use the business time zone, not UTC", () => {
    // 2026-12-20T21:00Z is 21 Dec 01:00 in Dubai (UTC+4) but still 20 Dec in Warsaw (UTC+1).
    const at = { nowIso: "2026-12-20T21:00:00Z" };
    const w1 = world({ ...at }); w1.tasks.T1!.dueDate = "2026-12-20"; w1.tasks.T1!.countryCode = "AE";
    const w2 = world({ ...at }); w2.tasks.T1!.dueDate = "2026-12-20"; w2.tasks.T1!.countryCode = "PL";
    expect(sim(w1).dispatch({ kind: "task_overdue_check", taskId: "T1" })).toHaveLength(1);
    expect(sim(w2).dispatch({ kind: "task_overdue_check", taskId: "T1" })).toHaveLength(0);
    expect(sim(w2).dispatch({ kind: "task_deadline_check", taskId: "T1" })).toHaveLength(1);
  });
  it("6 overdue: after the due day only, distinct from deadline, no repeats, suppressed on completion/cancel", () => {
    const w = world(); w.nowIso = "2026-12-22T09:00:00Z";
    const s = sim(w);
    expect(s.dispatch({ kind: "task_deadline_check", taskId: "T1" })).toEqual([]); // overdue is not "deadline"
    s.dispatch({ kind: "task_overdue_check", taskId: "T1" }); s.dispatch({ kind: "task_overdue_check", taskId: "T1" });
    expect(s.delivered.map((m) => m.category)).toEqual(["task_overdue"]);
    for (const st of ["done", "cancelled"] as const) { const w2 = world(); w2.nowIso = w.nowIso; w2.tasks.T1!.status = st; expect(sim(w2).dispatch({ kind: "task_overdue_check", taskId: "T1" })).toEqual([]); }
    expect(sim(world()).dispatch({ kind: "task_overdue_check", taskId: "T1" })).toEqual([]); // not yet due
  });
  it("7 handover: only the named PM with current project access; not withdrawn, accepted, or duplicated", () => {
    const s = sim(); s.dispatch({ kind: "handover_pm_assigned", handoverId: "H1" }); s.dispatch({ kind: "handover_pm_assigned", handoverId: "H1" });
    expect(who(s)).toEqual(["pm"]);
    for (const st of ["withdrawn", "accepted", "submitted", "clarification_requested"] as const) {
      const w = world(); w.handovers.H1!.status = st; expect(sim(w).dispatch({ kind: "handover_pm_assigned", handoverId: "H1" })).toEqual([]);
    }
    const w = world(); w.projectAccess.pm = false;
    expect(sim(w).dispatch({ kind: "handover_pm_assigned", handoverId: "H1" })).toEqual([]);
  });
});

describe("opt-in per device and per category", () => {
  it("each state, and only granted delivers", () => {
    expect(optInState(reg("x", "emp", { browserSupportsPush: false }), "task_assigned")).toBe("unsupported");
    expect(optInState(reg("x", "emp", { permission: "default" }), "task_assigned")).toBe("default");
    expect(optInState(reg("x", "emp", { permission: "denied" }), "task_assigned")).toBe("denied");
    expect(optInState(reg("x", "emp", { categories: { task_assigned: false } }), "task_assigned")).toBe("disabled");
    expect(optInState(reg("x", "emp", { subscription: "stale" }), "task_assigned")).toBe("revoked");
    expect(optInState(reg("x", "emp"), "task_assigned")).toBe("granted");
  });
  it("a category opted out on one device still delivers on another device of the same person", () => {
    const s = new NotificationSim(world(), RULES);
    s.register(reg("phone", "asg", { categories: { task_assigned: false } }));
    s.register(reg("laptop", "asg", { categories: { task_assigned: true } }));
    s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" });
    expect(s.delivered.map((m) => m.deviceId)).toEqual(["laptop"]);
  });
  it("opting in to one category does not enable another", () => {
    const s = new NotificationSim(world(), RULES);
    s.register(reg("phone", "asg", { categories: { task_overdue: true } }));
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
  });
  it("denied/unsupported/revoked/default devices receive nothing", () => {
    for (const o of [{ permission: "denied" }, { browserSupportsPush: false }, { subscription: "stale" }, { permission: "default" }] as Partial<Registration>[]) {
      const s = new NotificationSim(world(), RULES); s.register(reg("d", "asg", o));
      expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    }
  });
  it("iOS/iPadOS needs Home Screen install and an explicit user action", () => {
    for (const platform of ["ios", "ipados"] as const) {
      expect(optInState(reg("x", "emp", { platform, installedToHomeScreen: false }), "task_assigned")).toBe("ios_needs_home_screen_install");
      expect(optInState(reg("x", "emp", { platform, installedToHomeScreen: true, permission: "default", explicitUserAction: false }), "task_assigned")).toBe("ios_needs_user_action");
      expect(optInState(reg("x", "emp", { platform, installedToHomeScreen: true }), "task_assigned")).toBe("granted");
    }
    const s = new NotificationSim(world(), RULES); s.register(reg("iphone", "asg", { platform: "ios", installedToHomeScreen: false }));
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
  });
});

describe("privacy", () => {
  it("lock-screen text has no names, reasons, ids, buttons or links, and ref is opaque", () => {
    const s = sim();
    const events = [
      { kind: "clock_out_check", recordId: "a1" }, { kind: "approval_step_created", approvalId: "s1" }, { kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" },
      { kind: "handover_pm_assigned", handoverId: "H1" },
    ] as const;
    for (const e of events) s.dispatch(e);
    expect(s.delivered.length).toBe(4);
    for (const m of s.delivered) {
      const t = `${m.title} ${m.body} ${m.ref}`;
      expect(t).not.toMatch(/https?:|\/|approve|reject|decline|T1|H1|L1|a1|s1|emp|mgr|\bpm\b|asg|reason/i);
      expect(Object.keys(m).sort()).toEqual(["body", "category", "deviceId", "recipientId", "ref", "title"]);
    }
    for (const c of CATEGORIES) expect(LOCK_SCREEN_TEXT[c].body).toMatch(/^Open Enginious OS/);
  });
});

describe("opening a notification", () => {
  const setup = () => { const w = world(); const s = sim(w); s.dispatch({ kind: "approval_step_created", approvalId: "s1" }); return { w, s, ref: s.delivered[0]!.ref }; };
  it("requires a valid session; refetches current data", () => {
    const { w, s, ref } = setup();
    expect(s.openNotification(null, ref)).toBe("sign_in");
    expect(s.openNotification({ userId: "mgr", valid: false }, ref)).toBe("sign_in");
    expect(s.openNotification({ userId: "mgr", valid: true }, ref)).toEqual({ status: "ok", category: "pending_approval", data: { decision: "pending" } });
    w.approvals.s1!.decision = "approved";
    expect(s.openNotification({ userId: "mgr", valid: true }, ref)).toBe("gone");
  });
  it("a different signed-in account is denied (shared device, account change)", () => {
    const { s, ref } = setup();
    expect(s.openNotification({ userId: "mgr2", valid: true }, ref)).toBe("denied");
  });
  it("reassigned approver / revoked access / deactivation at open", () => {
    const a = setup(); a.w.approvals.s1!.approverId = "mgr2";
    expect(a.s.openNotification({ userId: "mgr", valid: true }, a.ref)).toBe("denied");
    const b = setup(); b.w.users.mgr!.active = false;
    expect(b.s.openNotification({ userId: "mgr", valid: true }, b.ref)).toBe("denied");
    const w = world(); const s = sim(w); s.dispatch({ kind: "handover_pm_assigned", handoverId: "H1" }); w.projectAccess.pm = false;
    expect(s.openNotification({ userId: "pm", valid: true }, s.delivered[0]!.ref)).toBe("denied");
    expect(s.openNotification({ userId: "pm", valid: true }, "nope")).toBe("gone");
  });
  it("leave outcome is only visible after sign-in, from current data", () => {
    const w = world(); w.leaveRequests.L1!.status = "rejected"; const s = sim(w);
    s.dispatch({ kind: "leave_final_decision", requestId: "L1" });
    expect(s.openNotification(null, s.delivered[0]!.ref)).toBe("sign_in");
    expect(s.openNotification({ userId: "emp", valid: true }, s.delivered[0]!.ref)).toMatchObject({ data: { leaveStatus: "rejected" } });
  });
});

describe("dispatch-time revocation, shared device, accounts", () => {
  it("deactivated recipient or revoked access at dispatch: nothing", () => {
    const w = world(); w.users.asg!.active = false;
    expect(sim(w).dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    const w2 = world(); w2.projectAccess.asg = false;
    expect(sim(w2).dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    const w3 = world(); w3.projectAccess.pm = false;
    expect(sim(w3).dispatch({ kind: "handover_pm_assigned", handoverId: "H1" })).toEqual([]);
  });
  it("logout stops delivery to that device (subscription removed)", () => {
    const s = sim(); s.logout("d-asg");
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    expect(s.registrations.find((r) => r.deviceId === "d-asg")!.subscription).toBe("unsubscribed");
  });
  it("shared device: after account change the previous owner's notices do not show for the new person", () => {
    const s = new NotificationSim(world(), RULES);
    s.register(reg("shared", "asg"));
    s.logout("shared"); s.signInOnDevice("shared", "other");
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    // the new person has no subscription of their own on it until they opt in
    s.dispatch({ kind: "handover_pm_assigned", handoverId: "H1" });
    expect(s.delivered).toEqual([]);
  });
  it("shared device signed in as someone else without logout: subscription owner mismatch blocks delivery", () => {
    const s = new NotificationSim(world(), RULES); s.register(reg("shared", "asg")); s.signInOnDevice("shared", "other");
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
  });
  it("changed grants: a notice queued for the old role never reaches the person after reassignment", () => {
    const w = world(); w.tasks.T1!.dueDate = "2026-12-19"; // genuinely overdue: due yesterday relative to NOW (2026-12-20 in Dubai)
    expect(sim(w).dispatch({ kind: "task_overdue_check", taskId: "T1" })).toHaveLength(1); // baseline: the fixture really is overdue for the assignee
    const s = sim(w); w.tasks.T1!.assigneeId = "asg2"; w.tasks.T1!.assignmentEventId = "e2";
    const out = s.dispatch({ kind: "task_overdue_check", taskId: "T1" });
    expect(out.map((m) => m.recipientId)).toEqual(["asg2"]); // follows the CURRENT assignee only
    expect(who(s)).not.toContain("asg");
  });
  it("stale subscription is skipped, the person's fresh one still receives", () => {
    const s = new NotificationSim(world(), RULES);
    s.register(reg("old", "asg", { subscription: "stale" })); s.register(reg("new", "asg"));
    s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" });
    expect(s.delivered.map((m) => m.deviceId)).toEqual(["new"]);
  });
  it("duplicate suppression is per recipient, per event key; no delivery means the key stays available", () => {
    const w = world(); const s = new NotificationSim(w, RULES);
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    s.register(reg("d", "asg"));
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toHaveLength(1);
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toHaveLength(0);
  });
});

describe("QA round: idempotent registration, assignment identity, per-project grants, active approval step", () => {
  it("defect1: the same device registered twice yields one notice; latest opt-out wins", () => {
    const s = new NotificationSim(world(), RULES);
    s.register(reg("phone", "asg")); s.register(reg("phone", "asg"));
    expect(s.registrations).toHaveLength(1);
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toHaveLength(1);
    const s2 = new NotificationSim(world(), RULES);
    s2.register(reg("phone", "asg")); s2.register(reg("phone", "asg", { categories: { task_assigned: false } }));
    expect(s2.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
  });
  it("defect1: a shared device re-registered by B is owned by B only; signing A back in WITHOUT a fresh registration does not revive A's old subscription", () => {
    const s = new NotificationSim(world(), RULES);
    s.register(reg("shared", "asg")); s.register(reg("shared", "other"));
    expect(s.ownersOf("shared")).toEqual(["other"]); // B replaced A: only B owns the registration
    // A's event: B owns the device, A has no registration left.
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    // The signed-in user on the device switches back to A, but A never registered again: nothing of A's old subscription comes back.
    s.signInOnDevice("shared", "asg");
    expect(s.ownersOf("shared")).toEqual(["other"]);
    const w = world(); w.tasks.T1!.assignmentEventId = "e1b";
    const s2 = new NotificationSim(w, RULES); s2.register(reg("shared", "asg")); s2.register(reg("shared", "other")); s2.signInOnDevice("shared", "asg");
    expect(s2.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1b" })).toEqual([]);
    // B's own event still reaches B once B is the signed-in user again.
    const w2 = world(); w2.tasks.T1!.assigneeId = "other"; w2.tasks.T1!.assignmentEventId = "e2";
    const s3 = new NotificationSim(w2, RULES); s3.register(reg("shared", "asg")); s3.register(reg("shared", "other"));
    expect(s3.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "other", eventId: "e2" }).map((m) => m.deviceId)).toEqual(["shared"]);
  });
  it("defect1: two different devices of one person each still get a notice", () => {
    const s = new NotificationSim(world(), RULES);
    s.register(reg("phone", "asg")); s.register(reg("laptop", "asg")); s.register(reg("phone", "asg"));
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" }).map((m) => m.deviceId).sort()).toEqual(["laptop", "phone"]);
  });
  it("defect2: assignment A -> B -> A notifies each genuine assignment; replay of the same event stays suppressed", () => {
    const w = world(); const s = sim(w);
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toHaveLength(1);
    w.tasks.T1!.assigneeId = "asg2"; w.tasks.T1!.assignmentEventId = "e2";
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg2", eventId: "e2" })).toHaveLength(1);
    w.tasks.T1!.assigneeId = "asg"; w.tasks.T1!.assignmentEventId = "e3";
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e3" })).toHaveLength(1);
    expect(who(s)).toEqual(["asg", "asg2", "asg"]);
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e3" })).toEqual([]); // replay
    expect(s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]); // stale earlier assignment event
  });
  it("defect3: losing access to P1 while keeping P2 suppresses P1 notices at dispatch and denies on open; P2 still works", () => {
    const w = world(); w.tasks.T2 = { id: "T2", projectId: "P2", assignmentEventId: "f1", assigneeId: "asg", status: "todo", blocked: false, dueDate: "2026-12-21", countryCode: "AE" };
    const s = sim(w);
    s.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" }); // delivered before the grant is lost
    s.dispatch({ kind: "task_assigned", taskId: "T2", assigneeId: "asg", eventId: "f1" });
    const [p1, p2] = s.delivered.map((m) => m.ref);
    w.projectGrants.asg = ["P2"];
    expect(s.openNotification({ userId: "asg", valid: true }, p1!)).toBe("denied");
    expect(s.openNotification({ userId: "asg", valid: true }, p2!)).toMatchObject({ status: "ok" });
    const w2 = world(); w2.tasks.T2 = { ...w.tasks.T2! }; w2.projectGrants.asg = ["P2"];
    const s2 = sim(w2);
    expect(s2.dispatch({ kind: "task_assigned", taskId: "T1", assigneeId: "asg", eventId: "e1" })).toEqual([]);
    expect(s2.dispatch({ kind: "task_assigned", taskId: "T2", assigneeId: "asg", eventId: "f1" })).toHaveLength(1);
  });
  describe("defect5: approval notice goes to the ACTIVE step's approver only", () => {
    // Invariant: decide_leave_approval inserts step N+1 only after step N is approved, so one pending step is active (20260926000000_phase3_leave_and_approvals.sql ~309-322).
    const two = () => {
      const w = world();
      w.approvals = {
        s1: { id: "s1", approverId: "mgr", decision: "pending", requestId: "L1", stepOrder: 1 },
        s2: { id: "s2", approverId: "mgr2", decision: "pending", requestId: "L1", stepOrder: 2 },
      };
      return w;
    };
    it("a later pending step's approver gets nothing while an earlier step is pending", () => {
      const s = sim(two());
      expect(s.dispatch({ kind: "approval_step_created", approvalId: "s2" })).toEqual([]);
      expect(s.dispatch({ kind: "approval_step_created", approvalId: "s1" }).map((m) => m.recipientId)).toEqual(["mgr"]);
    });
    it("an earlier, already decided step's approver gets nothing; the new active step notifies its approver", () => {
      const w = two(); w.approvals.s1!.decision = "approved";
      const s = sim(w);
      expect(s.dispatch({ kind: "approval_step_created", approvalId: "s1" })).toEqual([]);
      expect(s.dispatch({ kind: "approval_step_created", approvalId: "s2" }).map((m) => m.recipientId)).toEqual(["mgr2"]);
    });
    it("after the step advances, the old approver's notice is not openable (gone) and the other approver is denied", () => {
      const w = two(); const s = sim(w);
      s.dispatch({ kind: "approval_step_created", approvalId: "s1" });
      const ref = s.delivered[0]!.ref;
      w.approvals.s1!.decision = "approved";
      expect(s.openNotification({ userId: "mgr", valid: true }, ref)).toBe("gone");
      expect(s.openNotification({ userId: "mgr2", valid: true }, ref)).toBe("denied");
    });
    it("a step that is not active at open is not shown (earlier step reopened while later pending)", () => {
      const w = two(); w.approvals.s1!.decision = "approved"; const s = sim(w);
      s.dispatch({ kind: "approval_step_created", approvalId: "s2" });
      w.approvals.s1!.decision = "pending"; // synthetic: earlier step pending again
      expect(s.openNotification({ userId: "mgr2", valid: true }, s.delivered[0]!.ref)).toBe("denied");
    });
  });
});

describe("isolation of the simulation", () => {
  const srcRoot = join(__dirname, "..", "..");
  const simDir = __dirname;
  function walk(dir: string, out: string[] = []): string[] {
    for (const n of readdirSync(dir)) {
      if (n === "node_modules" || n === ".next") continue;
      const p = join(dir, n); const st = statSync(p);
      if (st.isDirectory()) walk(p, out); else if (/\.(ts|tsx|mts|js|jsx)$/.test(n)) out.push(p);
    }
    return out;
  }
  it("nothing outside lib/notifications-sim imports the simulation", () => {
    const offenders = walk(srcRoot).filter((f) => !f.startsWith(simDir + sep) && /notifications-sim/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(srcRoot, f))).toEqual([]);
  });
  it("the simulation never references Notification, PushManager, serviceWorker, fetch or process.env", () => {
    for (const f of ["types.ts", "harness.ts", "rules.ts"]) {
      const code = readFileSync(join(simDir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/\bNotification\b(?!s)|PushManager|serviceWorker|\bfetch\s*\(|process\.env|XMLHttpRequest|WebSocket/);
    }
  });
});
