import { fm2ExceptionText } from "@/lib/fm2/model";
import type { Fm2Item } from "@/lib/fm2/types";

/** The one thing this person can do next about an item, in words, from what the server says they are allowed to do. Never offers an action the server did not list; says who to ask otherwise. */
export function permittedNextAction(i: Pick<Fm2Item, "allowed" | "exceptions" | "status" | "nextAction">): string {
  const a = new Set(i.allowed);
  if (i.exceptions.includes("exception_pending_review")) return a.has("decide_exception") ? "Decide the exception" : "Waiting for a manager's decision";
  if ((i.exceptions.includes("no_owner") || i.exceptions.includes("owner_unavailable")) && a.has("assign")) return "Choose who is responsible";
  if ((i.exceptions.includes("no_due_date") || i.exceptions.includes("due_unavailable")) && (a.has("set_due") || a.has("assign"))) return "Set a due date";
  if (a.has("attach") && i.status !== "received" && i.status !== "not_applicable") return "Attach the file";
  if (a.has("attach") && (i.exceptions.includes("file_unavailable") || i.exceptions.includes("file_changed"))) return "Check the file and attach it again";
  if (a.has("mark_outcome")) return "Record the outcome";
  return "Ask the project manager";
}
export const blockerText = (i: Pick<Fm2Item, "exceptions">): string => (i.exceptions.length ? i.exceptions.map(fm2ExceptionText).join("; ") : "");
