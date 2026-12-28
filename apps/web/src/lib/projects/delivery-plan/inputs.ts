import type { DeliveryPlan } from "./model";
import { inputIsOpen, inputNext, type InputStatus, type OsInput } from "./os";

/** Client / agency / internal input tracking: pure rules for ordering, "what is missing", the decisions offered and the links. No database, no React. */

/** The one message for a refused stale edit. Typed text stays in the form. */
export const STALE_INPUT_MESSAGE = "This was changed by someone else. Reload the page to see the latest version; what you typed is still in the form.";
/** Client-input writes refuse a stale version with 55000 (20270126001600): 40001 is retried by the data service and never answers. Other delivery-plan writes still use 40001 and a database that lacks the new row does too. */
export const isStaleRefusal = (error: { code?: string; message: string }): boolean => error.code === "40001" || (error.code === "55000" && /was changed by someone else/i.test(error.message));
/** A database error as a sentence: a stale version is always the same words. */
export const friendlyDpError = (error: { code?: string; message: string }, friendly: (m: string) => string): string => (isStaleRefusal(error) ? STALE_INPUT_MESSAGE : friendly(error.message));

/** Late first (open and past its deadline), then the other open ones by deadline (none last), then closed ones; ties by title. */
export function sortInputs<T extends Pick<OsInput, "status" | "deadline" | "title" | "responsible_kind" | "responsible_org" | "follow_up_owner_name" | "outstanding_question">>(inputs: readonly T[], today: string): T[] {
  const rank = (i: T) => (!inputIsOpen(i) ? 2 : inputNext(i, today).late ? 0 : 1);
  return [...inputs].sort((a, b) => rank(a) - rank(b) || (a.deadline ?? "9999-12-31").localeCompare(b.deadline ?? "9999-12-31") || a.title.localeCompare(b.title));
}

/** What is still missing on an input, one phrase each. Empty when it is closed. */
export function inputMissing(i: Pick<OsInput, "status" | "received_version" | "outstanding_question" | "follow_up_owner_id" | "deadline">): string[] {
  if (!inputIsOpen(i)) return [];
  const out: string[] = [];
  switch (i.status) {
    case "requested": out.push("Nothing received yet"); break;
    case "clarification": out.push(`An answer to: ${i.outstanding_question ?? "the open question"}`); break;
    case "rejected": out.push("A corrected version"); break;
    case "received": out.push(`A decision on version ${i.received_version}`); break;
  }
  if (!i.follow_up_owner_id) out.push("A named follow-up owner");
  if (!i.deadline) out.push("A deadline");
  return out;
}

/** The decisions the database offers from each state (mirrors `proj_dp_decide_input`). */
export type InputDecision = "accepted" | "rejected" | "clarification" | "requested" | "not_needed";
export const DECISION_LABELS: Record<InputDecision, string> = { accepted: "Accept this version", rejected: "Reject with a reason", clarification: "Ask a question", requested: "Reopen: ask for it again", not_needed: "Not needed" };
export const decisionsFor = (status: InputStatus): InputDecision[] => {
  switch (status) {
    case "received": return ["accepted", "rejected", "clarification", "not_needed"];
    case "requested": return ["not_needed"];
    case "clarification": case "rejected": case "accepted": return ["requested", "not_needed"];
    default: return ["requested"];
  }
};
/** A note is required to reject or to ask a question. */
export const decisionNeedsNote = (d: InputDecision): boolean => d === "rejected" || d === "clarification";
/** Receipt is possible until the input is accepted or not needed. */
export const canReceive = (i: Pick<OsInput, "status">): boolean => ["requested", "received", "clarification", "rejected"].includes(i.status);
/** Removing is only for an input nothing was received on (otherwise "not needed" keeps the history). */
export const canRemove = (i: Pick<OsInput, "received_version">): boolean => i.received_version === 0;

/** Where the resulting task is: the real task page route is the project's Work page with the task open. */
export const taskHref = (projectId: string, taskId: string): string => `/projects/${projectId}/work?task=${taskId}`;

export interface NeededOnOption { value: string; label: string }
/** "Needed on" choices: an activation, or one of its requirements. Value is `item:<id>` or `line:<id>`. */
export function neededOnOptions(plan: Pick<DeliveryPlan, "items">): NeededOnOption[] {
  return plan.items.flatMap((it) => [{ value: `item:${it.id}`, label: `${it.title}` }, ...it.lines.map((l) => ({ value: `line:${l.id}`, label: `${it.title}: ${l.description}` }))]);
}
export const neededOnValue = (i: Pick<OsInput, "item_id" | "line_id">): string => (i.line_id ? `line:${i.line_id}` : i.item_id ? `item:${i.item_id}` : "");
/** Words for what an input is needed on; "Activation removed" when it can no longer be found (never blank). */
export function neededOnText(i: Pick<OsInput, "item_id" | "line_id">, plan: Pick<DeliveryPlan, "items">): string {
  if (!i.item_id && !i.line_id) return "Not linked to an activation";
  const it = plan.items.find((x) => x.id === i.item_id);
  if (!it) return "Activation removed";
  const l = i.line_id ? it.lines.find((x) => x.id === i.line_id) : null;
  return i.line_id ? (l ? `${it.title}: ${l.description}` : `${it.title}: requirement removed`) : it.title;
}
/** Parses `item:<id>` / `line:<id>` / "" into the two database fields. */
export function parseNeededOn(v: string): { itemId: string | null; lineId: string | null } | null {
  if (v === "") return { itemId: null, lineId: null };
  const m = /^(item|line):([0-9a-f-]{36})$/i.exec(v);
  return m ? (m[1] === "item" ? { itemId: m[2]!, lineId: null } : { itemId: null, lineId: m[2]! }) : null;
}
