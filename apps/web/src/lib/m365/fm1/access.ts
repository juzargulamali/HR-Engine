import { sha256Hex } from "../hash";
import type { Deps } from "../service";
import type { PermissionsView } from "../types";
import type { AccessItem, DirectOpenCheck, Fm1Store } from "./store";

// Access evidence for FM1 (QA2). The app READS who can open an exact folder and tells the database; the DATABASE decides whether that is adequate (fm1_access_gaps). This file never grants, widens or repairs
// anything. A reading is "complete" only when every page of the permission list was read and no entry is of a kind the app cannot name; Microsoft's live adapter marks every reading incomplete (it cannot
// see SharePoint inheritance or hidden grants), so with the live adapter a move and a direct address stay unavailable and the person is told why. That is a live limitation, never papered over.
type Role = AccessItem["role"];
type Port = Deps["port"];

/** Fingerprint of the FULL effective audience of one folder: sorted principals and roles. Inheritance origin is NOT part of it (the same people are the same audience); the principal list is never stored. */
export function audienceFingerprint(v: PermissionsView): string {
  const rows = v.entries.map((e) => `${e.kind}|${e.id ?? ""}|${[...e.roles].sort().join(",")}`).sort();
  return sha256Hex(new TextEncoder().encode(`audience-v1\n${rows.join("\n")}`));
}

/** What one read of a folder's permissions establishes. Anything short of a complete, nameable list is `complete:false` (and carries no fingerprint). */
export function toReading(role: Role, itemId: string, v: PermissionsView | null): AccessItem {
  const none: AccessItem = { role, item_id: itemId, complete: false, inherits: false, inherits_from: null, audience_fp: null };
  if (!v || !v.readable || !v.complete) return none;
  if (v.entries.some((e) => e.kind === "unknown")) return none;                          // an entry that does not say who it is for: the audience cannot be established
  const from = [...new Set(v.entries.map((e) => e.inheritedFromId).filter((x): x is string => !!x))];
  if (from.length > 1) return none;                                                      // permissions inherited from more than one folder cannot be attributed
  return { role, item_id: itemId, complete: true, inherits: from.length === 1, inherits_from: from[0] ?? null, audience_fp: audienceFingerprint(v) };
}

export type Target = { role: Role; id: string };
/** Read the exact folders' audiences (one permission read each). Never throws: a failed read is an incomplete reading. */
export async function readAudiences(port: Port, targets: Target[]): Promise<{ readings: AccessItem[]; views: Record<string, PermissionsView | null> }> {
  const readings: AccessItem[] = []; const views: Record<string, PermissionsView | null> = {};
  for (const t of targets) {
    let v: PermissionsView | null = null;
    try { v = port.permissionsView ? await port.permissionsView(t.id) : null; } catch { v = null; }
    views[t.role] = v; readings.push(toReading(t.role, t.id, v));
  }
  return { readings, views };
}

/** Sentence for a set of readings that cannot be accepted, or null. Plain: which folder, and that nothing was changed or granted. */
export function incompleteSentence(readings: AccessItem[]): string | null {
  const bad = readings.filter((r) => !r.complete);
  if (!bad.length) return null;
  return "Who can open these folders could not be fully established (the Microsoft connection shows only part of the access list), so the folder is not moved and no direct address is given. Nothing was changed or granted. Use the files listed in the app.";
}

const GAP_TEXT: Record<string, string> = {
  no_evidence: "who can open it was not read", expired: "the reading is out of date", incomplete: "only part of the access list could be read", approved_audience_missing: "the owner has not confirmed the approved audience",
  audience_not_approved: "more or different people can open it than the owner approved", audience_would_change: "the move would change who can open it", unsafe_inheritance: "it inherits access from the wrong folder", audience_drift: "who can open it changed during the move",
  statement_missing: "the owner has not confirmed who can see the folders", not_ready: "the job folder is not ready",
};
const ROLE_TEXT: Record<string, string> = { source_parent: "the current location", destination_parent: "the destination", container: "the job folder", sales_root: "the Sales folder", project_root: "the Project folder", boundary: "the site" };
/** The database found a folder whose audience is not the one the owner approved (or changed since it was last read): it is held for review. Plain words; nothing was changed or granted. */
export const driftSentence = (roles: string[]): string =>
  `${[...new Set(roles.map((r) => ROLE_TEXT[r] ?? r))].join(", ")}: more or different people can open it than the owner approved (or who can open it changed). The job folder is held for review and nothing was moved, changed or granted. A manager asks the owner to review who can see these folders.`;
export const gapSentence = (gaps: { role: string; code: string }[]): string =>
  `Current access to the folders could not be established, so nothing was moved: ${gaps.map((g) => `${ROLE_TEXT[g.role] ?? g.role}: ${GAP_TEXT[g.code] ?? g.code}`).join("; ")}. Nothing was changed or granted; a manager asks the owner to review who can see these folders.`;

export const DIRECT_BLOCKED = "A direct folder address is not given because who can open this folder could not be confirmed. Nothing was changed or granted. Use the files listed in the app.";

/** For a direct address: read the audiences of the exact folders being opened, record them, then ask the database. Allowed only on `allowed:true`. A failure anywhere is "not allowed" (never open). */
export async function directOpenAllowed(fm: Fm1Store, port: Port, container: { id: string; itemId: string | null }, kind: "container" | "enquiry" | "project", own: { rootItemId: string } | null): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    // The job folder's own id is shown only to people who manage it; for everybody else it is the parent of the child folder being opened. The database compares the exact id with the one it recorded, so a wrong
    // folder here simply has no evidence and the address is refused.
    let itemId = container.itemId;
    if (!itemId && own) itemId = (await port.getItem(own.rootItemId))?.parentId ?? null;
    if (!itemId) return { ok: false, message: DIRECT_BLOCKED };
    const targets: Target[] = [{ role: "container", id: itemId }];
    if (kind !== "container" && own) targets.push({ role: kind === "enquiry" ? "sales_root" : "project_root", id: own.rootItemId });
    const { readings } = await readAudiences(port, targets);
    await fm.recordAccessEvidence(container.id, readings);
    const check: DirectOpenCheck | null = await fm.directOpenCheck(container.id, kind);
    if (!check || !check.allowed) return { ok: false, message: check && check.gaps.length && check.gaps.every((g) => g.code === "statement_missing") ? "Direct folder access has not been confirmed for this site. Use the files listed here instead." : DIRECT_BLOCKED };
    return { ok: true };
  } catch { return { ok: false, message: DIRECT_BLOCKED }; }
}
