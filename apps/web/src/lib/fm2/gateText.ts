import type { CompletionGate } from "@/lib/m365/fm1/store";

// ONE sentence for the documentation decision (`fm2_completion_gate`). The readiness line and the move refusal use this same function on the same database answer, so the two can never disagree.
// Missing, changed, unchecked, denied and could-not-read are said separately: a file that was not looked at is not "missing", and a refused read is not "fine".
const n = (c: number, one: string, many: string) => `${c} ${c === 1 ? one : many}`;
export function gateSentence(g: CompletionGate): string {
  const parts: string[] = [];
  if (g.missing) parts.push(`${n(g.missing, "required document is", "required documents are")} genuinely missing (not received, or accepted as missing, which still counts as missing)`);
  if (g.open - g.missing > 0) parts.push(`${n(g.open - g.missing, "required document is", "required documents are")} not received yet`);
  if (g.changed) parts.push(`${n(g.changed, "received file", "received files")} changed after it was received`);
  if (g.exceptionsPending) parts.push(`${n(g.exceptionsPending, "exception is", "exceptions are")} waiting for a manager's decision`);
  if (g.state === "blocked") return `${parts.length ? parts.join("; ") : "Required documents are open"}.`;
  if (g.state === "ok") return "All required documents are received and were checked, or are not applicable.";
  // unchecked
  if (g.reason === "no_requirements") return "No required documents are listed yet, so nothing can be shown as complete. A person confirms the documents.";
  if (g.reason === "off") return "Document tracking is not switched on here. A person confirms the documents.";
  const un: string[] = [];
  if (g.unchecked) un.push(`${g.unchecked} not checked in Microsoft yet`);
  if (g.denied) un.push(`${g.denied} could not be opened (access denied)`);
  if (g.failedRead) un.push(`${g.failedRead} could not be read just now`);
  return `Nothing is known to be missing, but the received files could not all be verified (${un.length ? un.join("; ") : "some files were not checked"}). A person confirms the documents.`;
}
