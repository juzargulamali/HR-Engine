import { currentVersions, expiryState, EXPIRING_SOON_DAYS } from "./document-types";
import { caseNextStep, caseStatusLabel, type EmploymentCase, type ReturnQueue } from "./lifecycle";

/**
 * The HR work queue's shared read model. The Alerts page, My Day and the employee profile all read their HR flags from here, so one issue has one status, one set of words and one
 * link everywhere. Nothing here is stored except an acknowledgement: whether an issue is still open is ALWAYS worked out again from the source record, so fixing the record (renewing a
 * document, confirming probation, correcting a day) removes the item from every view on the next load, and acknowledging can never hide an issue that still needs action.
 *
 *   states      needs_action   overdue, expired, or a condition that needs a person (not yet seen)
 *               due_soon       coming up inside its look-ahead, not yet seen
 *               acknowledged   somebody saw it; it stays listed, with the same link, for as long as the source says it is still open
 */
export type QueueKind = "contract_end" | "probation" | "employee_document" | "identity_document" | "attendance" | "recovery_alert" | "ai_suggestion" | "employment_exit" | "scheduled_change" | "leave_review" | "employment_case" | "internship";
/** The kinds "Mark as seen" exists for. An AI suggestion is decided on its own screen; an overdue exit or scheduled change cannot be acknowledged away, only applied or cancelled; a leave request listed for HR goes when the request is decided or withdrawn. */
export type AcknowledgeableKind = Exclude<QueueKind, "ai_suggestion" | "employment_exit" | "scheduled_change" | "leave_review" | "employment_case" | "internship">;
export const isAcknowledgeable = (kind: QueueKind): kind is AcknowledgeableKind => kind !== "ai_suggestion" && kind !== "employment_exit" && kind !== "scheduled_change" && kind !== "leave_review" && kind !== "employment_case" && kind !== "internship";
export type QueueState = "needs_action" | "due_soon" | "acknowledged";

/** Contracts and probation use the Alerts page's existing 30-day horizon; documents use the profile's existing 60-day look-ahead. */
export const CONTRACT_LOOKAHEAD_DAYS = 30;
export const DOCUMENT_LOOKAHEAD_DAYS = EXPIRING_SOON_DAYS;

export const KIND_LABEL: Record<QueueKind, string> = {
  contract_end: "Contract",
  probation: "Probation",
  employee_document: "Document",
  identity_document: "Identity document",
  attendance: "Attendance",
  recovery_alert: "Recovery Leave",
  ai_suggestion: "AI suggestion",
  employment_exit: "End of employment",
  scheduled_change: "Job or pay change",
  leave_review: "Leave request for HR",
  employment_case: "Resignation or employment case",
  internship: "Internship",
};

/** The groups a person thinks in (HR says "documents", not "employee documents and identity documents"). The Alerts filter and My Day's HR rows use the same groups and words. */
export const QUEUE_GROUPS: readonly { value: string; label: string; kinds: readonly QueueKind[] }[] = [
  { value: "", label: "All types", kinds: [] },
  { value: "contracts", label: "Contract renewals", kinds: ["contract_end"] },
  { value: "probation", label: "Probation", kinds: ["probation"] },
  { value: "documents", label: "Document expiries", kinds: ["employee_document", "identity_document"] },
  { value: "attendance", label: "Attendance exceptions", kinds: ["attendance"] },
  { value: "recovery", label: "Recovery Leave alerts", kinds: ["recovery_alert"] },
  { value: "ai", label: "AI suggestions", kinds: ["ai_suggestion"] },
  { value: "exits", label: "Ends of employment", kinds: ["employment_exit"] },
  { value: "changes", label: "Overdue job or pay changes", kinds: ["scheduled_change"] },
  { value: "leave", label: "Leave requests for HR", kinds: ["leave_review"] },
  { value: "cases", label: "Cases and early returns", kinds: ["employment_case"] },
  { value: "internships", label: "Internships", kinds: ["internship"] },
];

export const STATE_LABEL: Record<QueueState, string> = { needs_action: "Needs action", due_soon: "Due soon", acknowledged: "Acknowledged" };

export interface QueueItem {
  /** Stable across loads: kind + source record + the date it is about. */
  key: string;
  kind: QueueKind;
  sourceId: string;
  /** The contract end / probation end / expiry / work date the item is about (an acknowledgement belongs to this date). */
  sourceDate: string | null;
  /** Other warnings about the same incident, marked as seen with this one. */
  alsoIds?: string[];
  employeeId: string | null;
  employeeName: string | null;
  companyId: string | null;
  companyName: string | null;
  /** What is wrong, in the words the profile uses for the same thing. */
  issue: string;
  dueDate: string | null;
  /** Whole days until the due date (negative: overdue); null when the item has no date. */
  days: number | null;
  /** The underlying urgency, independent of acknowledgement: an acknowledged item that is still overdue says so. */
  urgency: "overdue" | "due_soon" | "attention";
  state: QueueState;
  /** Who acts next, in words ("You (HR Admin)", "HR Admin of Aurora Trading"). */
  actsNext: string;
  canAcknowledge: boolean;
  acknowledged?: { at: string; note: string | null };
  /** The one direct action: where the exact record opens, with the employee, company and record already chosen. */
  href: string;
  actionLabel: string;
}

export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** "expired 3 days ago", "expires today", "expires in 12 days": the one phrase every view uses. `verb` is the noun's verb: expire / end. */
export function whenPhrase(days: number, verb: "expire" | "end" | "be due"): string {
  const past = verb === "expire" ? "expired" : verb === "end" ? "ended" : "was due";
  const present = verb === "expire" ? "expires" : verb === "end" ? "ends" : "is due";
  if (days < 0) return `${past} ${-days === 1 ? "1 day" : `${-days} days`} ago`;
  if (days === 0) return `${present} today`;
  return `${present} in ${days === 1 ? "1 day" : `${days} days`}`;
}

export function stateOf(urgency: QueueItem["urgency"], acknowledged: boolean): QueueState {
  if (acknowledged) return "acknowledged";
  return urgency === "due_soon" ? "due_soon" : "needs_action";
}

export interface Viewer {
  /** The viewer may act on an item for this company (they hold HR Admin for it); the database checks again on every write. */
  canActFor(companyId: string | null): boolean;
}

export function makeViewer(isHrAdminFor: (companyId: string) => boolean): Viewer {
  return { canActFor: (c) => !!c && isHrAdminFor(c) };
}

export function actsNext(viewer: Viewer, companyId: string | null, companyName: string | null, role: "HR Admin" | "HR Admin or System Administrator" = "HR Admin"): string {
  if (role === "HR Admin" && viewer.canActFor(companyId)) return "You (HR Admin)";
  if (role !== "HR Admin") return role;
  return companyName ? `HR Admin of ${companyName}` : "HR Admin";
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Builders: one per source. Each takes plain rows and returns items; none reads the database.
// ---------------------------------------------------------------------------------------------------------------------------------------------------

interface Ctx {
  today: string;
  viewer: Viewer;
  employees: ReadonlyMap<string, { name: string; companyId: string }>;
  companies: ReadonlyMap<string, string>;
  /** Acknowledgements by `${kind}:${sourceId}:${sourceDate}`. */
  acks: ReadonlyMap<string, { at: string; note: string | null }>;
}

const who = (c: Ctx, employeeId: string) => {
  const e = c.employees.get(employeeId);
  return { employeeId, employeeName: e?.name ?? null, companyId: e?.companyId ?? null, companyName: e ? c.companies.get(e.companyId) ?? null : null };
};
export const ackKey = (kind: QueueKind, sourceId: string, sourceDate: string | null) => `${kind}:${sourceId}:${sourceDate ?? ""}`;

function base(c: Ctx, kind: QueueKind, sourceId: string, sourceDate: string | null, employeeId: string) {
  const w = who(c, employeeId);
  const ack = c.acks.get(ackKey(kind, sourceId, sourceDate));
  return { key: ackKey(kind, sourceId, sourceDate), kind, sourceId, sourceDate, ...w, ack, canAcknowledge: c.viewer.canActFor(w.companyId) && !ack, actsNext: actsNext(c.viewer, w.companyId, w.companyName) };
}

export interface ContractRow { id: string; employee_id: string; contract_type: string; end_date: string | null; probation_end_date: string | null }

/** Current contracts ending, and probation periods ending, inside the look-ahead or already past. A contract that is no longer current (a renewal or confirmation was recorded) is never passed in. */
export function contractItems(rows: readonly ContractRow[], c: Ctx): QueueItem[] {
  const out: QueueItem[] = [];
  for (const r of rows) {
    if (!c.employees.has(r.employee_id)) continue;
    const profile = `/employees/${r.employee_id}?tab=employment`;
    if (r.end_date) {
      const days = daysBetween(c.today, r.end_date);
      if (days <= CONTRACT_LOOKAHEAD_DAYS) {
        const b = base(c, "contract_end", r.id, r.end_date, r.employee_id);
        const urgency = days < 0 ? "overdue" : days === 0 ? "overdue" : "due_soon";
        out.push({ ...pick(b), issue: `${r.contract_type.replace(/_/g, " ")} contract ${whenPhrase(days, "end")}`, dueDate: r.end_date, days, urgency, state: stateOf(urgency, !!b.ack), ...(b.ack ? { acknowledged: b.ack } : {}), href: profile, actionLabel: "Renew or change contract" });
      }
    }
    if (r.probation_end_date) {
      const days = daysBetween(c.today, r.probation_end_date);
      if (days <= CONTRACT_LOOKAHEAD_DAYS) {
        const b = base(c, "probation", r.id, r.probation_end_date, r.employee_id);
        const urgency = days <= 0 ? "overdue" : "due_soon";
        out.push({ ...pick(b), issue: `Probation review ${whenPhrase(days, "be due")}`, dueDate: r.probation_end_date, days, urgency, state: stateOf(urgency, !!b.ack), ...(b.ack ? { acknowledged: b.ack } : {}), href: profile, actionLabel: "Open employment" });
      }
    }
  }
  return out;
}

export interface DocRow { id: string; employee_id: string; document_type: string; expiry_date: string | null; created_at: string; deleted_at?: string | null }

const humanise = (t: string) => { const s = t.replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

/**
 * Documents that are expired or expiring inside the look-ahead, judged from their dates (never from the status a daily job may not have written yet). The rows passed in are EVERY version,
 * including ones with no expiry date: `currentVersions` (the profile's own rule) picks the current version of each type first, and only then is its expiry evaluated, so a renewal with a
 * shorter date is judged on its own date and a renewal with no date clears the type. `labelFor` gives the type's label (the profile's rule names).
 */
export function documentItems(kind: "employee_document" | "identity_document", rows: readonly DocRow[], c: Ctx, labelFor: (type: string) => string = humanise): QueueItem[] {
  const latest = currentVersions(rows);
  const out: QueueItem[] = [];
  for (const r of latest) {
    if (!r.expiry_date || !c.employees.has(r.employee_id)) continue;
    const state = expiryState(r.expiry_date, c.today, DOCUMENT_LOOKAHEAD_DAYS);
    if (state !== "expired" && state !== "expiring") continue;
    const days = daysBetween(c.today, r.expiry_date);
    const b = base(c, kind, r.id, r.expiry_date, r.employee_id);
    const urgency = state === "expired" ? "overdue" : "due_soon";
    const type = r.document_type;
    const store = kind === "identity_document" ? "identity" : "employee";
    out.push({
      ...pick(b), issue: `${labelFor(type)} ${state === "expired" ? "expired" : "expiring soon"}: ${whenPhrase(days, "expire")}`, dueDate: r.expiry_date, days, urgency,
      state: stateOf(urgency, !!b.ack), ...(b.ack ? { acknowledged: b.ack } : {}),
      // The profile's Documents tab with the shared Add document form already open for a renewal of this document (the earlier one stays in the history).
      href: `/employees/${r.employee_id}?tab=documents&add=${store}:${type}&renew=1&docId=${r.id}`, actionLabel: "Renew document",
    });
  }
  return out;
}

export interface PresenceConflictRow { id: string; employee_id: string; work_date: string }
export interface WindowReviewRow { id: string; employee_id: string; starting_local_date: string }

/** Attendance exceptions HR must look at: a day where a manual entry and the clock disagree, and a recovery window waiting for HR to verify it. Both open the register on that employee and date. */
export function attendanceItems(conflicts: readonly PresenceConflictRow[], windows: readonly WindowReviewRow[], c: Ctx): QueueItem[] {
  const out: QueueItem[] = [];
  const push = (id: string, employeeId: string, date: string, issue: string) => {
    if (!c.employees.has(employeeId)) return;
    const b = base(c, "attendance", id, date, employeeId);
    const w = c.employees.get(employeeId)!;
    out.push({ ...pick(b), issue, dueDate: date, days: daysBetween(c.today, date), urgency: "attention", state: stateOf("attention", !!b.ack), ...(b.ack ? { acknowledged: b.ack } : {}), href: attendanceHref(w.companyId, date, employeeId), actionLabel: "Review in the register" });
  };
  for (const r of conflicts) push(r.id, r.employee_id, r.work_date, "Manual entry and clock records differ");
  for (const r of windows) push(r.id, r.employee_id, r.starting_local_date, "Recovery window waiting for HR verification");
  return out;
}

/** The register on one company and date with the employee's row open. Unfiltered: a record that no longer "needs review" must still be there. */
export function attendanceHref(companyId: string, date: string, employeeId: string): string {
  return `/attendance?${new URLSearchParams({ companyId, date, employee: employeeId }).toString()}`;
}

/** Adds `resolve=<session id>` so the register opens Resolve on that exact session. Without a match the link is the plain register link. */
export function resolveHref(href: string, sessionId: string | null): string {
  return sessionId ? `${href.replace(/#.*$/, "")}&resolve=${sessionId}${href.includes("#") ? href.slice(href.indexOf("#")) : ""}` : href;
}

export interface RecoveryAlertRow { id: string; company_id: string; employee_id: string; alert_type: string; triggered_at: string; status: "open" | "acknowledged"; acknowledged_at: string | null; acknowledgement_note: string | null }

/** Recovery Leave work alerts keep their own acknowledgement (recovery_alerts.status); open ones need action, acknowledged ones stay listed as seen. */
export function recoveryAlertItems(
  rows: readonly RecoveryAlertRow[],
  c: Ctx,
  typeLabel: (t: string) => string,
  localDate: (iso: string, employeeId: string) => string,
  /** The employee's open session that was already running when the alert fired (id), or null. Lets the alert open Resolve on exactly that session. */
  openSessionFor: (employeeId: string, triggeredAt: string) => string | null = () => null,
): QueueItem[] {
  return rows.filter((r) => c.employees.has(r.employee_id)).map((r) => {
    const w = who(c, r.employee_id);
    const date = localDate(r.triggered_at, r.employee_id);
    const ack = r.status === "acknowledged";
    const sessionId = !ack ? openSessionFor(r.employee_id, r.triggered_at) : null;
    return {
      key: `recovery_alert:${r.id}`, kind: "recovery_alert" as const, sourceId: r.id, sourceDate: date, ...w, issue: `${typeLabel(r.alert_type)} (recovery work)`, dueDate: date, days: daysBetween(c.today, date),
      urgency: "attention" as const, state: stateOf("attention", ack), actsNext: actsNext(c.viewer, w.companyId, w.companyName), canAcknowledge: c.viewer.canActFor(w.companyId) && !ack,
      ...(ack && r.acknowledged_at ? { acknowledged: { at: r.acknowledged_at, note: r.acknowledgement_note } } : {}),
      href: resolveHref(attendanceHref(w.companyId ?? "", date, r.employee_id), sessionId),
      actionLabel: sessionId ? "Resolve the open session" : "Review in the register",
    };
  });
}

export interface AiDraftRow { id: string; entity_type: string; proposed_action: string; created_by_agent: string; created_at: string }

/** AI suggestions waiting for a decision: only that one exists, who proposed it and when; the proposal's own content stays on the review screen (its payload can hold private details). */
export function aiSuggestionItems(rows: readonly AiDraftRow[], c: Ctx): QueueItem[] {
  return rows.map((r) => ({
    key: `ai_suggestion:${r.id}`, kind: "ai_suggestion" as const, sourceId: r.id, sourceDate: r.created_at.slice(0, 10), employeeId: null, employeeName: null, companyId: null, companyName: null,
    issue: `AI suggestion waiting for a decision: ${r.proposed_action.replace(/_/g, " ")} on ${r.entity_type.replace(/_/g, " ")}`, dueDate: null, days: null, urgency: "attention" as const, state: "needs_action" as const,
    actsNext: "HR Admin or System Administrator", canAcknowledge: false, href: `/ai-suggestions#draft-${r.id}`, actionLabel: "Review the suggestion",
  }));
}

export interface ExitQueueRow { id: string; employee_id: string; last_day: string; access_cutoff_at: string; status: string; access_applied_at: string | null; access_blocker: string | null; closed_by_rehire_at: string | null }

/**
 * Ends of employment that are DUE and have not been applied (the daily run missed them, or has not reached them yet), and access cutoffs that have passed without the account being
 * deactivated. Judged from the record's own dates against the employee's own calendar day (`todayFor`) and the current instant (`now`), never from a status a missed run did not
 * write. These cannot be acknowledged away: the item goes when the exit is applied (the daily run, or HR's Apply now on the profile) or cancelled. A cutoff the database could not
 * apply because the account is the only active holder of something names that reason and who must act. The same reason is shown BEFORE the cutoff (due soon) as soon as the
 * database has recorded it, so it can be resolved in time.
 */
export function exitItems(rows: readonly ExitQueueRow[], c: Ctx, todayFor: (employeeId: string) => string, now: string): QueueItem[] {
  const out: QueueItem[] = [];
  for (const r of rows) {
    if (!c.employees.has(r.employee_id) || r.status === "cancelled" || r.closed_by_rehire_at) continue;
    const w = who(c, r.employee_id);
    const today = todayFor(r.employee_id);
    const href = `/employees/${r.employee_id}`;
    const common = { kind: "employment_exit" as const, sourceId: r.id, ...w, urgency: "overdue" as const, state: "needs_action" as const, canAcknowledge: false, href };
    if (r.status === "scheduled" && today > r.last_day) {
      const due = new Date(Date.parse(`${r.last_day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      out.push({ ...common, key: `employment_exit:${r.id}:effect`, sourceDate: r.last_day, issue: `End of employment overdue: the last day was ${r.last_day} and it has not been applied`, dueDate: due, days: daysBetween(today, due), actsNext: actsNext(c.viewer, w.companyId, w.companyName), actionLabel: "Open the profile and apply now" });
    }
    if (!r.access_applied_at && Date.parse(r.access_cutoff_at) <= Date.parse(now)) {
      const cutoffDay = r.access_cutoff_at.slice(0, 10);
      out.push({
        ...common, key: `employment_exit:${r.id}:access`, sourceDate: cutoffDay, dueDate: cutoffDay, days: daysBetween(now.slice(0, 10), cutoffDay),
        issue: r.access_blocker ? `Access not removed at the cutoff: ${r.access_blocker}` : "Access cutoff overdue: the cutoff has passed and the account is still active",
        actsNext: r.access_blocker ? "System Administrator" : actsNext(c.viewer, w.companyId, w.companyName),
        actionLabel: r.access_blocker ? "Open the profile" : "Open the profile and apply now",
      });
    }
    // BEFORE the cutoff: the database has already worked out that the account cannot be deactivated when the cutoff comes (20270126000500, _hr_process_exit). Shown now so a
    // System Administrator can appoint another holder in time. The person's own session is refused at the cutoff either way; this is about the account and what it alone holds.
    if (!r.access_applied_at && r.access_blocker && Date.parse(r.access_cutoff_at) > Date.parse(now)) {
      const cutoffDay = r.access_cutoff_at.slice(0, 10);
      out.push({
        ...common, urgency: "due_soon", state: "due_soon", key: `employment_exit:${r.id}:access_ahead`, sourceDate: cutoffDay, dueDate: cutoffDay, days: daysBetween(now.slice(0, 10), cutoffDay),
        issue: `Resolve before the access cutoff: ${r.access_blocker}`, actsNext: "System Administrator", actionLabel: "Open the profile",
      });
    }
  }
  return out;
}

export interface ScheduledChangeRow { id: string; employee_id: string; effective_date: string; conflict_reason?: string | null }

/**
 * Scheduled job or pay changes whose date has arrived (by the employee's own calendar) and that are still not in force: the daily run missed them, or held them back for review.
 * The rows passed in are unapplied, not cancelled. They cannot be acknowledged away: the item goes when the change is applied or HR cancels it on the Employment tab.
 * A pay change that is waiting for its second authorised person (HR Batch 1 round 2) is held too, and says that: it is not in force because nobody has approved it yet.
 */
export function scheduledChangeItems(rows: readonly ScheduledChangeRow[], c: Ctx, todayFor: (employeeId: string) => string): QueueItem[] {
  const out: QueueItem[] = [];
  for (const r of rows) {
    if (!c.employees.has(r.employee_id)) continue;
    const today = todayFor(r.employee_id);
    if (r.effective_date > today) continue;
    const w = who(c, r.employee_id);
    out.push({
      key: `scheduled_change:${r.id}`, kind: "scheduled_change", sourceId: r.id, sourceDate: r.effective_date, ...w,
      issue: (r.conflict_reason ?? "").startsWith("Waiting for a second authorised person") ? `Pay change dated ${r.effective_date} is waiting for a second authorised person to approve it: it is not in force`
        : r.conflict_reason ? `Scheduled job or pay change held for review since ${r.effective_date}: it was not applied` : `Scheduled job or pay change overdue: due ${r.effective_date} and not applied`,
      dueDate: r.effective_date, days: daysBetween(today, r.effective_date), urgency: "overdue", state: "needs_action", actsNext: actsNext(c.viewer, w.companyId, w.companyName), canAcknowledge: false,
      href: `/employees/${r.employee_id}?tab=employment`, actionLabel: "Open employment",
    });
  }
  return out;
}

export interface LeaveReviewRow { id: string; employee_id: string; leave_type_code: string; start_date: string; end_date: string; half_day_start: boolean | null; half_day_end: boolean | null; created_at: string }
/** What the builder needs to know about the person who sent a request. Null means "not known to this viewer": that reason is then simply not raised. */
export interface LeaveReviewPerson { countryCode: string | null; probationEnd: string | null }
/** How many calendar days back a request may begin and still be an ordinary correction (owner answer Q12). The leave form uses the same number. */
export const LEAVE_LATE_WINDOW_DAYS = 7;

/**
 * WAITING leave requests that HR should look at (HR Batch 1 round 2; owner answers Q11 and Q12). This list decides nothing itself: it keeps the request in front of HR.
 * Since the remaining corrections the database also holds each of these until HR has acted (leave_request_reviews, 20270126000600): HR agrees or declines on Approvals.
 *   - sent more than seven calendar days after its first day ("HR handles older requests"), judged on the day it was sent by the person's own calendar (`sentOn`);
 *   - dates inside the person's probation period (probation requests go "through manager and HR");
 *   - a half-day in Poland (leave there is counted by scheduled hours, which the app does not calculate: it is kept and never approved or charged).
 * One item per request, with every reason that applies. The rows passed in are waiting requests only. `self` is the viewer's own employee record: their own request
 * is never listed for them to handle.
 */
export function leaveReviewItems(rows: readonly LeaveReviewRow[], c: Ctx, sentOn: (createdAt: string, employeeId: string) => string, person: (employeeId: string) => LeaveReviewPerson, self: string | null = null): QueueItem[] {
  const out: QueueItem[] = [];
  for (const r of rows) {
    if (!c.employees.has(r.employee_id) || r.employee_id === self) continue;
    const p = person(r.employee_id);
    const reasons: string[] = [];
    const daysBack = daysBetween(r.start_date, sentOn(r.created_at, r.employee_id));
    if (daysBack > LEAVE_LATE_WINDOW_DAYS) reasons.push(`sent ${daysBack} days after its first day, more than seven days back, so HR handles it (it needs HR's agreement on Approvals)`);
    if (p.probationEnd && r.start_date <= p.probationEnd) reasons.push(`its dates are inside the probation period (to ${p.probationEnd}), so it needs HR's agreement on Approvals as well as its reviewer's decision`);
    if (p.countryCode === "PL" && (r.half_day_start || r.half_day_end)) reasons.push("a half-day in Poland cannot be approved or charged, because the app does not count scheduled hours: it is kept until HR declines it or the person cancels it");
    if (reasons.length === 0) continue;
    const w = who(c, r.employee_id);
    const dates = r.start_date === r.end_date ? r.start_date : `${r.start_date} to ${r.end_date}`;
    out.push({
      key: `leave_review:${r.id}`, kind: "leave_review", sourceId: r.id, sourceDate: r.start_date, ...w,
      issue: `Leave request waiting (${r.leave_type_code.replace(/_/g, " ")}, ${dates}): ${reasons.join("; ")}`,
      dueDate: r.start_date, days: daysBetween(c.today, r.start_date), urgency: "attention", state: "needs_action", actsNext: actsNext(c.viewer, w.companyId, w.companyName), canAcknowledge: false,
      href: `/employees/${r.employee_id}?tab=leave`, actionLabel: "Open the person's leave",
    });
  }
  return out;
}

/**
 * Open employment cases and early returns that wait for the viewer (database update 108). What a viewer may know about is decided by the database;
 * a confidential case never reaches anyone else's list. Nothing here can be acknowledged away: it goes when the step is taken.
 */
export function employmentCaseItems(cases: readonly EmploymentCase[], returns: ReturnQueue["to_verify"], c: Ctx): QueueItem[] {
  const out: QueueItem[] = [];
  for (const k of cases) {
    if (!["open", "awaiting_approval", "approved", "communicated"].includes(k.status) || !(k.viewer.hr || k.viewer.can_decide) || !c.employees.has(k.employee_id)) continue;
    const w = who(c, k.employee_id);
    out.push({
      key: `employment_case:${k.id}`, kind: "employment_case", sourceId: k.id, sourceDate: k.notice_date, ...w,
      issue: `${k.kind === "resignation" ? "Resignation" : "Termination (confidential)"}: ${caseStatusLabel(k).toLowerCase()}. ${caseNextStep(k)}`,
      dueDate: k.proposed_last_day ?? null, days: k.proposed_last_day ? daysBetween(c.today, k.proposed_last_day) : null, urgency: "attention", state: "needs_action",
      actsNext: k.viewer.can_decide ? "You (CEO or CTO)" : actsNext(c.viewer, w.companyId, w.companyName), canAcknowledge: false, href: `/employment?employee=${k.employee_id}`, actionLabel: "Open the case",
    });
  }
  for (const r of returns) {
    if (!c.employees.has(r.employee_id)) continue;
    const w = who(c, r.employee_id);
    out.push({
      key: `employment_case:return:${r.change_id}`, kind: "employment_case", sourceId: r.change_id, sourceDate: r.first_day_back, ...w,
      issue: `Early return confirmed by the manager: verify it (first day back ${r.first_day_back}, ${r.unused_days} unused day(s))`,
      dueDate: r.first_day_back, days: daysBetween(c.today, r.first_day_back), urgency: "attention", state: "needs_action", actsNext: actsNext(c.viewer, w.companyId, w.companyName), canAcknowledge: false, href: "/leave", actionLabel: "Verify the return",
    });
  }
  return out;
}

/** One row of ic_queue (row 109): the database decides who sees which item. */
export interface InternQueueRow { kind: "expiring" | "expired" | "recommendation" | "conversion_decision" | "stipend_review" | "recovery_exception" | "conversion_failed"; source_id: string; employee_id: string; date: string | null; stage: number | null }

const INTERN_ISSUE: Record<InternQueueRow["kind"], (r: InternQueueRow, days: number | null) => string> = {
  expiring: (r, days) => `Internship ${whenPhrase(days ?? 0, "end")}: extend, convert or complete it (${r.stage ?? 30}-day reminder)`,
  expired: () => "Internship ended with no decision. Their own access is stopped; employment has not been ended. Extend, convert or complete it",
  recommendation: () => "A supervisor recommended a change to this internship: HR to prepare or return it",
  conversion_decision: () => "Internship conversion waiting for an independent CEO or CTO",
  stipend_review: () => "Exceptional stipend waiting for Finance review",
  recovery_exception: () => "Recovery exception waiting for Finance to verify it",
  conversion_failed: () => "An approved internship conversion is not in force yet. Nothing about the person changed: try again, or return it to preparation",
};

export function internshipItems(rows: readonly InternQueueRow[], c: Ctx): QueueItem[] {
  return rows.filter((r) => c.employees.has(r.employee_id)).map((r) => {
    const days = r.date ? daysBetween(c.today, r.date) : null;
    const w = who(c, r.employee_id);
    const next = r.kind === "conversion_decision" ? "CEO or CTO" : r.kind === "stipend_review" || r.kind === "recovery_exception" ? "Finance" : actsNext(c.viewer, w.companyId, w.companyName);
    return {
      key: `internship:${r.kind}:${r.source_id}`, kind: "internship" as const, sourceId: r.source_id, sourceDate: r.date, ...w, issue: INTERN_ISSUE[r.kind](r, days), dueDate: r.date, days,
      urgency: r.kind === "expired" || r.kind === "conversion_failed" ? "overdue" as const : r.kind === "expiring" ? "due_soon" as const : "attention" as const,
      state: r.kind === "expiring" ? "due_soon" as const : "needs_action" as const, actsNext: next, canAcknowledge: false, href: `/employees/${r.employee_id}#internship`, actionLabel: "Open the internship",
    };
  });
}

/** Everything but the pieces a builder fills in itself. */
function pick(b: ReturnType<typeof base>) {
  return { key: b.key, kind: b.kind, sourceId: b.sourceId, sourceDate: b.sourceDate, employeeId: b.employeeId, employeeName: b.employeeName, companyId: b.companyId, companyName: b.companyName, actsNext: b.actsNext, canAcknowledge: b.canAcknowledge };
}

export const STATE_ORDER: Record<QueueState, number> = { needs_action: 0, due_soon: 1, acknowledged: 2 };

/** Most overdue first, then soonest; items without a date last. */
export function sortItems(items: readonly QueueItem[]): QueueItem[] {
  return [...items].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.days ?? Number.MAX_SAFE_INTEGER) - (b.days ?? Number.MAX_SAFE_INTEGER) || a.key.localeCompare(b.key));
}

export function countByState(items: readonly QueueItem[]): Record<QueueState, number> {
  const out = { needs_action: 0, due_soon: 0, acknowledged: 0 };
  for (const i of items) out[i.state]++;
  return out;
}
