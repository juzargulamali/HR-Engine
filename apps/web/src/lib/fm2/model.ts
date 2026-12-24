// FM2 pure rules (no database, no React). These mirror what the database derives so the rules can be tested and so a stale or partial answer can never hide an overdue item. Dates are company-local
// calendar days written YYYY-MM-DD (the company's own day, worked out by the DATABASE per item: this code never recomputes "today"); they are compared as text, never as instants, so a date near midnight cannot flip a day.
import { FM2_ALLOWED, FM2_EXCEPTION_CODES, FM2_HEALTHS, FM2_STATUSES, type Fm2Allowed, type Fm2ExceptionCode, type Fm2Health, type Fm2Item, type Fm2NoticeState, type Fm2Outcome, type Fm2RawItem, type Fm2ReviewerNotice, type Fm2Status } from "./types";

const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export type StatusInput = {
  outcome: Fm2Outcome; exceptionApproved: boolean; exceptionKind: "none" | "not_applicable" | "missing_accepted" | "deadline_extended";
  received: boolean; awaitingClient: boolean;
};
/** received > not applicable (reason or approved exception) > missing (only when a person confirmed it) > awaiting client > pending. "Unavailable after upload" is NOT a status: it is received plus a separate file health. */
export function deriveStatus(i: StatusInput): Fm2Status {
  if (i.outcome === "not_applicable" || (i.exceptionApproved && i.exceptionKind === "not_applicable")) return "not_applicable";
  if (i.received) return "received";
  if (i.outcome === "missing_confirmed" || (i.exceptionApproved && i.exceptionKind === "missing_accepted")) return "missing";
  if (i.awaitingClient) return "awaiting_client";
  return "pending";
}

export type ExceptionInput = {
  status: Fm2Status; health: Fm2Health; due: string | null; dueUnavailable?: boolean; ownerId: string | null; ownerEligible: boolean | null;
  exceptionRequested?: boolean; hasOtherDecider?: boolean; claimOpen?: boolean; changedReviewed?: boolean;
};
/** `ownerEligible` null = the check could not be made; it is not treated as ineligible (nothing invented), the item just is not flagged. */
export function deriveExceptions(i: ExceptionInput, today: string): Fm2ExceptionCode[] {
  const out: Fm2ExceptionCode[] = [];
  if ((i.status === "pending" || i.status === "awaiting_client" || i.status === "missing") && isDay(i.due) && i.due < today) out.push("overdue");
  if (i.status !== "not_applicable" && i.status !== "received") {
    if (!i.ownerId) out.push("no_owner");
    if (i.dueUnavailable) out.push("due_unavailable"); else if (!isDay(i.due)) out.push("no_due_date");
  }
  if (i.ownerId && i.ownerEligible === false && i.status !== "not_applicable") out.push("owner_unavailable");
  if (i.status === "received" && (i.health === "missing" || i.health === "denied" || i.health === "failed_read")) out.push("file_unavailable");
  if (i.status === "received" && i.health === "changed" && !i.changedReviewed) out.push("file_changed");
  if (i.exceptionRequested && !i.hasOtherDecider) out.push("exception_pending_review");
  if (i.claimOpen) out.push("pending_upload");
  return out;
}

/** No self-bypass: the person who asked for an exception, and the item's current owner, can never decide it. Nothing auto-approves; with no other decider it stays pending review. */
export function canDecideException(v: { viewerId: string; requesterId: string | null; ownerId: string | null; isManager: boolean }): { allowed: true } | { allowed: false; reason: string } {
  if (!v.isManager) return { allowed: false, reason: "Only a manager can decide an exception." };
  if (v.requesterId && v.viewerId === v.requesterId) return { allowed: false, reason: "You asked for this exception, so someone else has to decide it." };
  if (v.ownerId && v.viewerId === v.ownerId) return { allowed: false, reason: "You own this item, so someone else has to decide its exception." };
  return { allowed: true };
}

/** The assignee may act only on their own item and only while still eligible; a manager may always act. Checked on every call, so reassignment, deactivation or lost access ends it at once. */
export function canActOnItem(v: { viewerId: string; ownerId: string | null; viewerEligible: boolean; isManager: boolean }): boolean {
  if (v.isManager) return v.viewerEligible;
  return v.ownerId !== null && v.ownerId === v.viewerId && v.viewerEligible;
}

/** Where an item whose owner is gone is routed: to managers, with the owner kept in the record (attribution is never rewritten). */
export const routesToManagement = (codes: readonly Fm2ExceptionCode[]): boolean => codes.some((c) => c === "no_owner" || c === "owner_unavailable" || c === "no_due_date" || c === "due_unavailable" || c === "exception_pending_review");

const EXCEPTION_TEXT: Record<Fm2ExceptionCode, string> = {
  overdue: "Overdue", no_owner: "Nobody is responsible yet", owner_unavailable: "The person responsible can no longer act on this", no_due_date: "No due date set", due_unavailable: "The due date could not be worked out from the schedule",
  file_unavailable: "The file was uploaded but cannot be opened now", file_changed: "The file changed after it was received", exception_pending_review: "An exception is waiting for a manager's decision", pending_upload: "An upload is in progress",
};
export const fm2ExceptionText = (c: Fm2ExceptionCode): string => EXCEPTION_TEXT[c];
export const fm2StatusLabel = (s: Fm2Status): string => ({ pending: "Pending", awaiting_client: "Awaiting client", received: "Received", missing: "Missing", not_applicable: "Not applicable" })[s];
export const fm2HealthLabel = (h: Fm2Health): string => ({ current: "File is as received", changed: "File changed since received", missing: "File not found", denied: "No access to the file", unknown: "Not checked", failed_read: "Could not check the file", not_cloud: "Stored in the app" })[h];

const SEVERITY: Record<Fm2ExceptionCode, number> = { exception_pending_review: 0, file_unavailable: 1, overdue: 2, owner_unavailable: 3, no_owner: 4, due_unavailable: 5, no_due_date: 6, file_changed: 7, pending_upload: 8 };
const worst = (i: Fm2Item) => (i.exceptions.length ? Math.min(...i.exceptions.map((c) => SEVERITY[c])) : 99);
/** Items with the most serious exception first, then earliest due (undated last), then label. Stable and total, so paging never reshuffles. */
export function fm2SortItems(items: readonly Fm2Item[]): Fm2Item[] {
  return [...items].sort((a, b) => worst(a) - worst(b) || (a.due ?? "9999-12-31").localeCompare(b.due ?? "9999-12-31") || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}
/** The language as people read it (null for a requirement that has none). */
export const fm2LanguageName = (l: Fm2Item["language"]): string | null => (l === "ar" ? "Arabic" : l === "en" ? "English" : null);
/** The activation a requirement is for, in words: "Entrance: Welcome wall (D001)". When the page load did not name it (an older database, or the reader may not see the plan) a short stable reference from its id is used, so two activations never read the same. null: not an activation requirement. */
export function fm2ActivationName(i: Pick<Fm2Item, "activationItemId" | "activation">): string | null {
  if (!i.activationItemId) return null;
  const a = i.activation;
  if (!a) return `Activation ref ${i.activationItemId.replace(/-/g, "").slice(0, 6)}`;
  return `${a.zone.trim() ? `${a.zone.trim()}: ` : ""}${a.title}${a.key ? ` (${a.key})` : ""}`;
}
/** Where a requirement belongs, for a dialog or a work list: "Final export, English, for Entrance: Welcome wall (D001)". */
export function fm2ItemContext(i: Pick<Fm2Item, "label" | "language" | "activationItemId" | "activation">): string {
  const lang = fm2LanguageName(i.language); const act = fm2ActivationName(i);
  return `${i.label}${lang ? `, ${lang}` : ""}${act ? `, for ${act}` : ""}`;
}
export function groupByActivation(items: readonly Fm2Item[]): { activationItemId: string | null; name: string | null; items: Fm2Item[] }[] {
  const m = new Map<string | null, Fm2Item[]>();
  for (const i of items) m.set(i.activationItemId, [...(m.get(i.activationItemId) ?? []), i]);
  return [...m.entries()].map(([activationItemId, list]) => ({ activationItemId, name: fm2ActivationName(list[0]!), items: list }))
    .sort((a, b) => (a.activationItemId === null ? -1 : b.activationItemId === null ? 1 : (a.name ?? "").localeCompare(b.name ?? "") || a.activationItemId.localeCompare(b.activationItemId)));
}

export const emptyCounts = (): Record<Fm2ExceptionCode, number> => Object.fromEntries(FM2_EXCEPTION_CODES.map((c) => [c, 0])) as Record<Fm2ExceptionCode, number>;

const pick = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (typeof v === "string" && (all as readonly string[]).includes(v) ? (v as T) : fallback);
/** Raw database row -> screen item. Unknown values fail safe: an unknown status reads as pending, an unknown health as "unknown" (never "current"). The overdue / no owner / no due date exceptions are
 * also derived here from visible fields and merged, so a partial answer cannot hide them. Unknown "allowed" values are dropped (the database stays the authority on who may do what). */
export function normalizeItem(r: Fm2RawItem): Fm2Item {
  const today = isDay(r.today) ? r.today : null;             // the database's company day for THIS item; with none, nothing is derived from a date here (the database's own exceptions are still shown)
  const status = pick<Fm2Status>(r.status, FM2_STATUSES, "pending");
  const health = pick<Fm2Health>(r.health, FM2_HEALTHS, "unknown");
  const due = isDay(r.due) ? r.due : null;
  const given = (r.exceptions ?? []).filter((c): c is Fm2ExceptionCode => (FM2_EXCEPTION_CODES as readonly string[]).includes(c));
  const local = deriveExceptions({ status, health, due, ownerId: r.owner_id ?? null, ownerEligible: null, dueUnavailable: given.includes("due_unavailable") }, today ?? "0000-00-00")
    .filter((c) => c === "overdue" || c === "no_owner" || c === "no_due_date" || c === "due_unavailable" || c === "file_unavailable" || c === "file_changed");
  const exceptions = FM2_EXCEPTION_CODES.filter((c) => given.includes(c) || (local as Fm2ExceptionCode[]).includes(c));
  const rev = Number(r.revision);
  return {
    id: r.id, scope: (r.scope ?? r.scope_kind) === "project" ? "project" : "enquiry", scopeId: r.scope_id, category: r.category, label: r.label, language: r.language === "en" || r.language === "ar" ? r.language : null,
    activationItemId: r.activation_item_id ?? null, activation: r.activation && typeof r.activation.title === "string" && r.activation.title.trim() ? { key: String(r.activation.key ?? ""), zone: String(r.activation.zone ?? ""), title: r.activation.title } : null, external: r.external === true, stage: r.stage ?? "collect", ownerId: r.owner_id ?? null, ownerName: r.owner_name ?? null, due, nextAction: r.next_action ?? null,
    status, health, healthObservedAt: r.health_observed_at ?? null, exceptions, allowed: (r.allowed ?? []).filter((a): a is Fm2Allowed => (FM2_ALLOWED as readonly string[]).includes(a)),
    revision: Number.isInteger(rev) && rev > 0 ? rev : 1, ...(r.reason ? { reason: r.reason } : {}), ...(r.retired ? { retired: true } : {}),
    today, excEffect: typeof r.exc_effect === "string" ? r.exc_effect : null,
    folder: r.folder && typeof r.folder.container_id === "string" ? { containerId: r.folder.container_id, workspaceId: r.folder.workspace_id ?? null, state: String(r.folder.state ?? "") } : null,
  };
}

const NOTICE_STATES: readonly Fm2NoticeState[] = ["same", "newer_observed", "unavailable", "unknown"];
export function normalizeNotice(raw: Record<string, unknown> | null): Fm2ReviewerNotice {
  const n = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);
  return { state: pick<Fm2NoticeState>(raw?.state, NOTICE_STATES, "unknown"), submittedRevision: n(raw?.submitted_revision), observedRevision: n(raw?.observed_revision), observedAt: typeof raw?.observed_at === "string" ? raw.observed_at : null };
}
/** Reviewer wording. Says what is true and nothing more: the submitted copy is unchanged; no claim about who changed the working file; no claim that the app prevents deletion in SharePoint. */
export function reviewerNoticeText(n: Fm2ReviewerNotice, fmtTime: (iso: string) => string = (s) => s): string | null {
  if (n.state === "same") return null;
  if (n.state === "newer_observed") return `A newer working file was seen${n.observedAt ? ` at ${fmtTime(n.observedAt)}` : ""}. You are reviewing the submitted copy; it is unchanged and your decision applies to it.`;
  if (n.state === "unavailable") return "The check for a newer working file could not be made. You are reviewing the submitted copy.";
  return "It is not known whether the working file has changed since this copy was submitted. You are reviewing the submitted copy.";
}

/** The Delivery line of the completion page. A read that failed says so (never "0 deliverables"); the numbers are counts of deliverables only, not of documents and not of readiness to move. */
export function deliveryText(d: import("./types").Fm2Delivery): string | undefined {
  if (d.kind === "off") return undefined;
  if (d.kind === "failed") return "Delivery could not load. Nothing was changed. Refresh the page to try again.";
  if (d.deliverables === 0) return "No deliverables are set up for this project.";
  return `${d.accepted} of ${d.deliverables} deliverable${d.deliverables === 1 ? "" : "s"} accepted${d.open > 0 ? `, ${d.open} still open` : ""}.`;
}
