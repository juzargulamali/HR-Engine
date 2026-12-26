// What a Microsoft file's recorded status means FOR THE PERSON, beside the file (owner clarification, 26 December). The state comes from crm_file_cloud_states (the database's last observation; this never calls Microsoft),
// so "current", "changed", "missing" and "unknown" are only ever what a check recorded. A failed read keeps the last known status and says so: it is never shown as current or empty.
export type CloudState = "current" | "changed" | "missing" | "unknown";
/** What the screen can PROVE about a file: ordinary (positive match), a document a Received row holds ("checklist"), a document a row holds that is not Received ("checklist_other"), a client brief that is on no row ("brief"),
 *  a client brief whose row lookup failed ("brief_unconfirmed"), or "unconfirmed" (an unknown purpose or a failed lookup for another file). */
export type FileUse = "ordinary" | "checklist" | "checklist_other" | "brief" | "brief_unconfirmed" | "unconfirmed";
/** What the page KNOWS about a file's checklist link: "linked" = a readable Received row holds it (the only state in which Add latest file exists), "linked_other" = a readable row that is not Received holds it,
 *  "none" = the list was read and no row holds it, "unconfirmed" = the list could not be read or is incomplete. */
export type LinkState = "linked" | "linked_other" | "none" | "unconfirmed";
/** What the person can do: "edit" = the enquiry owner or a founder on an open enquiry; "readonly" = anyone else who can read it; "closed" = a lost enquiry (nothing can be updated). */
export type Access = "edit" | "readonly" | "closed";
export type StatusLine = { tone: "info" | "warn" | "muted"; text: string; testId: string };

/** The use of a file for GUIDANCE (what row and control exist). It is separate from the server rule that decides which revision opens (workingPolicy.ts): a brief is always opened as recorded; a confirmed row never
 *  changes that. "ordinary" needs a POSITIVE match: purpose "other" AND a successful read that found no row. A failed or incomplete read is never "no row" and never "a row". */
export const fileUseOf = (purpose: string | null | undefined, link: LinkState): FileUse =>
  link === "linked" ? "checklist" : link === "linked_other" ? "checklist_other"
  : purpose === "brief" ? (link === "none" ? "brief" : "brief_unconfirmed")
  : purpose === "other" && link === "none" ? "ordinary" : "unconfirmed";

const WHO = "the enquiry owner or a founder";
// Guidance names only what the page KNOWS. When it could not classify a file it says nothing about which version opens (the server decides that independently: an ordinary file can still open its latest version),
// keeps the known facts, and tells the person how to retry. A control is named only for a person who has it and a row that offers it; nobody is pointed at a control they cannot use.
const RETRY = "We couldn't check how this file is used. Reload the page to try again.";

export function workingFileStatus(state: CloudState | "unreadable", use: FileUse, access: Access | boolean = "edit"): StatusLine | null {
  const acc: Access = access === true ? "edit" : access === false ? "readonly" : access;
  if (state === "unreadable") return { tone: "muted", testId: "file-status-unreadable", text: "The Microsoft status of this file could not be loaded, so its last known status is kept. Nothing is shown as current. Use Check now to refresh." };
  if (state === "missing") return { tone: "warn", testId: "file-status-missing", text: "Missing in Microsoft: it was moved out of the folder or deleted there. Use Open folder to look for it. A copy with the same name is a different file and is not used." };
  if (use === "unconfirmed") {
    const what = state === "changed" ? "Changed in Microsoft. " : state === "unknown" ? "Not checked in Microsoft yet. " : "";
    return { tone: "muted", testId: "file-status-unconfirmed", text: `${what}${RETRY}` };
  }
  const brief = (retry: boolean) => `The client brief changed in Microsoft. The recorded brief hasn't changed.${acc === "closed" ? "" : acc === "readonly" ? ` Ask ${WHO} to review the new version.` : " Review the new version in Microsoft."}${retry ? ` ${RETRY}` : ""}`;
  if ((use === "brief" || use === "brief_unconfirmed") && state === "changed") return { tone: use === "brief" ? "warn" : "muted", testId: use === "brief" ? "file-status-changed" : "file-status-unconfirmed", text: brief(use === "brief_unconfirmed") };
  if (state === "current") return null;
  if (state === "unknown") return { tone: "muted", testId: "file-status-unknown", text: "Not checked in Microsoft yet. Check now refreshes this." };
  if (use === "ordinary") return { tone: "info", testId: "file-status-newer", text: "A newer version was saved in Microsoft. Open and Download use the latest saved version. Nothing was approved or replaced." };
  const warn = (text: string): StatusLine => ({ tone: "warn", testId: "file-status-changed", text });
  const opensAsRecorded = "Changed in Microsoft since it was recorded on its document. It opens only as recorded.";
  if (use === "checklist_other") return warn(acc === "readonly" ? `${opensAsRecorded} Ask ${WHO} to review the change.` : opensAsRecorded);
  // "checklist": a readable Received row holds it. Only here does Add latest file exist, and only for a person who can use it.
  if (acc === "edit") return warn("Changed in Microsoft since it was recorded on its document. Use Add latest file on its row in Documents to collect, then open it. Until then it opens only as recorded.");
  return warn(acc === "readonly" ? `${opensAsRecorded} Ask ${WHO} to review the change.` : opensAsRecorded);
}

/** One short line for the Check now result: which file, what happened, the next step at that file. Nothing for a current or never-observed file. */
export function attentionLine(state: CloudState, use: FileUse): string | null {
  if (state === "missing") return "missing in Microsoft. Use Open folder to look for it";
  if (state !== "changed") return null;
  if (use === "unconfirmed" || use === "brief_unconfirmed") return "changed in Microsoft. We couldn't check how this file is used. Reload the page to try again";
  // The server does not know this person's controls, so this line stays neutral; the note beside the file names the next step that person can take.
  return use === "ordinary" ? "a newer version was saved. Open and Download use it" : "changed in Microsoft since it was recorded, so it opens only as recorded. See the note beside the file for what can be done";
}
