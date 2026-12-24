import { sha256Hex } from "./hash";
import { CloudError, type CloudFilePort, type CloudItem } from "./types";

// Orchestration over the cloud-file port and the OS records. Rules that hold for every function here:
//  - When the integration is off, NOTHING is called on the port (the guard is the first line, before any await).
//  - A cloud failure never throws into the caller's business transaction: it returns a state the screen shows with a retry.
//  - An item counts only if the SERVER found it under the workspace root, in the workspace drive, and it is not a shortcut. A name, path, URL or client-sent id is never trusted.
//  - A protected copy is bound to the exact version that was copied, verified by comparing the bytes' own SHA-256, and never overwrites anything.

export type Workspace = { id: string; driveRef: string; rootItemId: string; pathKey: string };
export type RecordedItem = { driveItemId: string; name: string; purpose: string; taskId: string | null; language: string | null };
export type ProtectedCopy = { versionId: string; protectedItemId: string; protectedVersionId: string; sha256: string; sizeBytes: number; verifiedAt: string };

/** What the OS stores. Implemented over the database functions of migration 20270124000500; a fake implements it in tests. */
export interface WorkspaceStore {
  getWorkspace(kind: "enquiry" | "project", scopeId: string): Promise<Workspace | null>;
  /** What the caller may do with this scope's folders, decided in the database. "provision" creates folders, "task" opens one task's folders, "read" only looks. A failed read is null. */
  authority?(kind: "enquiry" | "project", scopeId: string, taskId?: string | null): Promise<"provision" | "task" | "read" | null>;
  /** When the cloud was last observed for this workspace (ISO time), or null. */
  lastChecked?(workspaceId: string): Promise<string | null>;
  /** Server-only: record that THIS decision's fresh check passed (bound to the deciding person and the exact protected version and bytes). */
  /** ONE database transaction: check, decision and consumption together. A refusal or an interruption leaves nothing usable behind. */
  decideApproved?(versionId: string, c: { protectedVersionId: string; sha256: string }, note: string | null): Promise<Record<string, unknown>>;
  /** Server-only: remove any unused approval check of this person for this version (a refused or interrupted decision leaves nothing reusable). */
  bindWorkspace(kind: "enquiry" | "project", scopeId: string, loc: { rootItemId: string; driveRef: string; pathKey: string }): Promise<Workspace>;
  listRecorded(workspaceId: string): Promise<RecordedItem[]>;
  recordItem(workspaceId: string, item: { driveItemId: string; name: string; etag: string | null; versionId: string | null; size: number; purpose: string; taskId: string | null; language: string | null; state: "matched" | "missing" | "moved_out" }): Promise<void>;
  /** Read-only, BEFORE any cloud folder exists: may this person bind this record in the configured site and library at this canonical path? Throws when not. */
  preflightBind?(kind: "enquiry" | "project", scopeId: string, loc: { driveRef: string; pathKey: string }): Promise<void>;
  /** The database answer for the signed-in person and THIS record (company switch, listed person, listed record). Throws when the read fails. The service asks it BEFORE any cloud call, in addition to the environment switch. */
  isEnabled(): Promise<boolean>;
  getProtectedCopy(versionId: string): Promise<ProtectedCopy | null>;
  /** Server-only: open the pilot submission for a version BEFORE any copy, so approval is blocked while the evidence is pending. */
  beginSubmission?(versionId: string, workspaceId: string): Promise<void>;
  /** Evidence no longer matches or no longer exists: recorded so approval is blocked (server-only in the database). */
  markEvidence?(versionId: string, state: "changed" | "withdrawn", seen: { protectedItemId: string; protectedVersionId: string }): Promise<void>;
  recordProtectedCopy(workspaceId: string, c: { versionId: string; sourceItemId: string; sourceVersionId: string; protectedItemId: string; protectedVersionId: string; sha256: string; sizeBytes: number }): Promise<void>;
}

export type Deps = { enabled: boolean; port: CloudFilePort; store: WorkspaceStore; rootFolderId: string; driveId: string; protectedRootId?: string | null; /** Expected Owner principals of the Protected area (config.ts M365_PROTECTED_OWNER_IDS). */ protectedOwnerIds?: string[]; /** The app's own client id (the one application allowed in the Protected area). */ appId?: string; now?: () => Date; maxPolls?: number; /** Pause between copy-status reads (ms); tests set 0. */ pollIntervalMs?: number; maxPages?: number; maxDepth?: number };
const off = { status: "off" as const };
const unreadable = { status: "retry" as const, message: "Microsoft availability could not be checked. Nothing was changed" };
/** Environment switch, then the database's pilot answer. A failed permission read is "unreadable" (the screen says it could not load), never "off" and never "on". */
async function gateState(d: Deps): Promise<"on" | "off" | "unreadable" | "mismatch"> {
  if (!d.enabled) return "off";
  try { return (await d.store.isEnabled()) ? "on" : "off"; } catch (e) { return (e as { code?: string })?.code === "config_mismatch" ? "mismatch" : "unreadable"; }
}
const mismatch = { status: "retry" as const, message: "The Microsoft setup does not match what the owner approved. Nothing was contacted or changed." };
/** The one answer every entry point gives for a gate that is not "on" (the caller returns it as is). */
function refused(g: "off" | "unreadable" | "mismatch") { return g === "off" ? off : g === "mismatch" ? mismatch : unreadable; }
/** QA3: WHY a read could not be made, kept apart all the way to the person and the database: refused (denied), a temporary problem (transient: timeout, throttled, unavailable) or anything else that stopped the read (failed_read). */
export type CheckFailure = "denied" | "failed_read" | "transient";
export const failureOf = (e: unknown): CheckFailure => e instanceof CloudError ? (e.kind === "forbidden" ? "denied" : e.kind === "timeout" || e.kind === "throttled" || e.kind === "unavailable" ? "transient" : "failed_read") : "failed_read";
const retry = (e: unknown) => ({ status: "retry" as const, message: e instanceof CloudError ? `${e.kind}: ${e.message}` : "unavailable", failure: failureOf(e) });
const CHANGED_WHILE_COPYING = "The working file changed after you chose this version, so that exact version cannot be copied. Choose the current version and submit again. Your working file was not changed.";
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120);

export async function ensureWorkspace(d: Deps, kind: "enquiry" | "project", scopeId: string, pathSegments: string[]) {
  const g = await gateState(d); if (g !== "on") return refused(g);
  try {
    const existing = await d.store.getWorkspace(kind, scopeId);
    // The database answers FIRST for an existing workspace too (owner-approved site, library and roots; canonical path), with no cloud contact at all.
    if (existing) { await d.store.preflightBind?.(kind, scopeId, { driveRef: d.driveId, pathKey: existing.pathKey }); return { status: "ready" as const, workspace: existing, created: false }; }
    // ORDER IS THE SAFETY RULE: the database answers (pilot, owner-approved site, library, working root and Protected root, canonical path) and then the cloud identities are proven BEFORE any
    // cloud folder is created: both roots are the configured folders themselves (not another valid folder of the library), real folders, no shortcut, never the whole library, never one
    // inside the other. A refusal leaves nothing behind; a retry after a later failure finds the same folders (ensureFolder is idempotent by name).
    await d.store.preflightBind?.(kind, scopeId, { driveRef: d.driveId, pathKey: pathSegments.join("/") });
    const bad = await verifyRoots(d); if (bad) return { status: "unavailable" as const, message: bad };
    let parent = (await libraryRootId(d)) ?? d.rootFolderId;
    for (const seg of pathSegments) {
      const child = await d.port.ensureFolder(parent, seg);                                  // idempotent by name: a retry or a double click never duplicates
      // what the cloud returns is checked before it is used for the next step or bound: a real folder of this library, directly under the folder asked for, with the name asked for
      if (!isValidChild(d, child, parent, seg)) return { status: "unavailable" as const, message: "Microsoft returned a folder that is not where it was asked to be. Nothing more was created and nothing was bound. Try again; the owner checks the setup if it repeats." };
      parent = child.id;
    }
    const workspace = await d.store.bindWorkspace(kind, scopeId, { rootItemId: parent, driveRef: d.driveId, pathKey: pathSegments.join("/") });
    return { status: "ready" as const, workspace, created: true };
  } catch (e) { return retry(e); }
}

/**
 * Prove, from what the cloud ITSELF reports, that the two configured roots are the folders the app was configured with and are safe to use: the working root and the Protected root are
 * each a folder of the configured library (the id Microsoft returns is the id asked for), not a shortcut, not the library root, not the same folder and not inside one another. Read only.
 * Returns a plain sentence when anything is wrong, or null.
 */
/** How far up the ancestry is read before it is called unproven. Exhausting it, or a missing or inconsistent ancestor, proves NOTHING (never "not inside"). */
const MAX_HOPS = 16;
/**
 * The ids of every ancestor of an item, from its parent up to the library (the item with no parent), each one read from the cloud and checked: the id returned is the id asked for, it is
 * a folder (not a shortcut) of the configured library. Returns null when the chain cannot be proven (missing or foreign ancestor, wrong answer, or longer than the bound).
 */
export async function proveAncestry(d: Deps, item: CloudItem): Promise<string[] | null> {
  const ids: string[] = []; let cur = item;
  for (let hops = 0; hops < MAX_HOPS; hops++) {
    if (!cur.parentId) return cur.isRoot ? ids : null;                                        // the library itself is POSITIVELY marked; a folder with no parent information is unproven
    const parent: CloudItem | null = await d.port.getItem(cur.parentId);
    if (!parent || parent.id !== cur.parentId || !parent.isFolder || parent.isShortcut || parent.driveId !== d.driveId) return null;
    ids.push(parent.id); cur = parent;
  }
  return null;
}
/** What the cloud returned for a folder we asked for: a real folder of this library, directly under the folder asked for, with the name asked for. */
export function isValidChild(d: Deps, c: CloudItem | null | undefined, parentId: string, name: string): c is CloudItem {
  return !!c && !!c.id && c.isFolder && !c.isShortcut && c.driveId === d.driveId && c.parentId === parentId && c.name === name;
}
const APART = "The Protected folder and the working folders are not kept apart (one is inside the other, or this could not be proven). Nothing was read, created or changed. The owner checks the setup.";

export async function verifyRoots(d: Deps): Promise<string | null> {
  const BAD = "The configured Microsoft folders could not be proven to be the approved working and Protected folders. Nothing was created or changed. The owner checks the setup.";
  if (!d.protectedRootId) return "The restricted Protected area is not set up for this library, so nothing was prepared. The owner sets it up once (see the pilot checklist).";
  const folderOf = async (id: string) => { const i = await d.port.getItem(id); return i && i.id === id && i.isFolder && !i.isShortcut && i.driveId === d.driveId && i.parentId ? i : null; };   // no parent = the library itself
  const work = await folderOf(d.rootFolderId); const prot = await folderOf(d.protectedRootId);
  if (!work || !prot || work.id === prot.id) return BAD;
  const aw = await proveAncestry(d, work); const ap = await proveAncestry(d, prot);
  if (!aw || !ap) return APART;                                                               // an unproven ancestry is NOT proof of separation
  if (ap.includes(work.id) || aw.includes(prot.id)) return BAD;
  return null;                                                                                // a cloud failure while reading is thrown to the caller: it is a retry, never a verdict
}

/** Is the Protected area clear of this workspace (not the same folder, not inside it, not containing it), proven from the cloud's own answers? Null when proven apart, else a plain sentence. */
export async function protectedApartFrom(d: Deps, wsRootId: string, wsChain: string[], workingRootId: string): Promise<string | null> {
  if (!d.protectedRootId) return null;                                                        // no Protected area is in use here
  const prot = await d.port.getItem(d.protectedRootId);
  if (!prot || prot.id !== d.protectedRootId || !prot.isFolder || prot.isShortcut || prot.driveId !== d.driveId) return APART;
  const ap = await proveAncestry(d, prot);
  if (!ap || prot.id === wsRootId || prot.id === workingRootId || ap.includes(wsRootId) || ap.includes(workingRootId) || wsChain.includes(prot.id)) return APART;
  return null;
}

/** Walk up from an item to the workspace root, with a depth limit. A item that is not under the root (moved out, foreign) is refused. */
export async function isUnderRoot(d: Deps, item: CloudItem, rootId: string): Promise<boolean> {
  if (item.isShortcut || item.driveId !== d.driveId) return false;
  let cur: CloudItem | null = item; let hops = 0;
  while (cur && hops++ < 12) {
    if (cur.parentId === rootId) return true;
    if (!cur.parentId) return false;
    cur = await d.port.getItem(cur.parentId);
  }
  return false;
}

/** The id of the configured library root. "root" is Graph's alias: the real parent id of the top-level folders is looked up, so an ancestry walk can compare ids. */
async function libraryRootId(d: Deps): Promise<string | null> {
  if (d.rootFolderId !== "root") return d.rootFolderId;
  const r = await d.port.getItem("root"); return r && r.isFolder ? r.id : null;
}

/**
 * The stored folder identity must still be a real folder of THIS library with the COMPLETE canonical ancestry recorded at binding: its own name and every parent name up to the
 * configured library root (for example Sales / 2027 / OPP-0001). The same name moved to another year or branch, a folder replaced by a look-alike, or one moved out of the library
 * is refused: nothing is read or written there. Returns a plain sentence when it is not, or null when it is fine.
 */
export async function verifyWorkspaceRoot(d: Deps, ws: Workspace): Promise<string | null> { return (await rootProblem(d, ws))?.message ?? null; }
/** The same proof, with the TYPE of what stopped it (QA3): a refusal by Microsoft is `denied`, a temporary problem `transient`, anything else (the folder is not where it was prepared, not proven) `failed_read`. */
export async function rootProblem(d: Deps, ws: Workspace): Promise<{ message: string; failure: CheckFailure } | null> {
  const lostText = "The working folder is not where it was prepared (it was moved, deleted or replaced). Nothing was read or changed. The person who manages this asks the owner to restore it.";
  const lost = { message: lostText, failure: "failed_read" as CheckFailure };
  const fail = (message: string): { message: string; failure: CheckFailure } => ({ message, failure: "failed_read" });
  try {
    const segs = ws.pathKey.split("/").filter(Boolean);
    let cur = await d.port.getItem(ws.rootItemId); const chain: string[] = [];
    if (!cur || cur.id !== ws.rootItemId || !cur.isFolder || cur.isShortcut || cur.driveId !== d.driveId || !segs.length) return lost;
    for (let i = segs.length - 1; i >= 0; i--) {
      if (cur.name !== segs[i]) return lost;
      if (!cur.parentId) return lost;
      const parent: CloudItem | null = await d.port.getItem(cur.parentId);
      if (!parent || parent.id !== cur.parentId || !parent.isFolder || parent.isShortcut || parent.driveId !== d.driveId) return lost;
      cur = parent; chain.push(parent.id);
      if (i === 0) break;
    }
    const lib = await libraryRootId(d);
    if (!lib || cur.id !== lib) return fail("The working folder is no longer inside the configured library area. Nothing was read or changed. The person who manages this asks the owner to restore it.");
    if (!d.protectedRootId) return null;
    const up = await proveAncestry(d, cur);                                                   // the working root's OWN ancestors: the whole root under Protected, or an unproven parent, refuses
    if (!up) return fail(APART);
    const apart = await protectedApartFrom(d, ws.rootItemId, [...chain, ...up], cur.id);
    return apart ? fail(apart) : null;                               // the Protected area is never reached through, or under, an ordinary workspace
  } catch (e) { return { message: "The working folder could not be checked just now. Nothing was changed. Try again.", failure: failureOf(e) }; }
}

export type Classify = (item: CloudItem) => { purpose: string; taskId: string | null; language: string | null } | null;
export type Observation = { status: "observed"; observedAt: string; matched: string[]; unmatched: string[]; missing: string[]; incomplete: boolean };

/** "Check now": looks only inside the workspace root, reports what the CLOUD showed at the stated time, and says nothing about unsynced local changes. */
export async function checkNow(d: Deps, ws: Workspace, classify: Classify) {
  const g = await gateState(d); if (g !== "on") return refused(g);
  const now = d.now ?? (() => new Date());
  const maxPages = d.maxPages ?? 20, maxDepth = d.maxDepth ?? 4;
  try {
    const seen = new Map<string, CloudItem>();
    const queue: { id: string; depth: number }[] = [{ id: ws.rootItemId, depth: 0 }];
    let pages = 0; let incomplete = false;
    while (queue.length) {
      const { id, depth } = queue.shift()!;
      let cursor: string | null = null;
      do {
        if (pages++ >= maxPages) { incomplete = true; break; }
        const page = await d.port.listChildren(id, cursor);
        for (const it of page.items) {
          if (it.isShortcut || it.driveId !== ws.driveRef) continue;                    // shortcuts and foreign items are excluded
          if (it.isFolder) { if (depth + 1 <= maxDepth) queue.push({ id: it.id, depth: depth + 1 }); else incomplete = true; continue; }
          seen.set(it.id, it);
        }
        cursor = page.nextCursor;
      } while (cursor);
      if (incomplete) break;
    }
    const matched: string[] = [], unmatched: string[] = [];
    for (const it of seen.values()) {
      const c = classify(it);
      if (!c) { unmatched.push(it.name); continue; }
      try { await d.store.recordItem(ws.id, { driveItemId: it.id, name: it.name, etag: it.etag, versionId: it.versionId, size: it.size, ...c, state: "matched" }); matched.push(it.name); }
      catch (e) { if (/another task or language/.test(e instanceof Error ? e.message : "")) unmatched.push(it.name); else throw e; }   // an item moved to a different task or language folder is not re-bound: it is reported, not trusted
    }
    const missing: string[] = [];
    if (!incomplete) {
      for (const r of await d.store.listRecorded(ws.id)) {
        if (seen.has(r.driveItemId)) continue;
        const now_ = await d.port.getItem(r.driveItemId);
        const state = !now_ ? "missing" : "moved_out";
        await d.store.recordItem(ws.id, { driveItemId: r.driveItemId, name: r.name, etag: null, versionId: null, size: 0, purpose: r.purpose, taskId: r.taskId, language: r.language, state });
        missing.push(r.name);
      }
    }
    return { status: "observed" as const, observedAt: now().toISOString(), matched, unmatched, missing, incomplete } satisfies Observation;
  } catch (e) { return retry(e); }
}

export type SubmitResult =
  | { status: "off" }
  | { status: "verified"; copy: ProtectedCopy; reused: boolean }
  | { status: "pending" }
  | { status: "unavailable"; message: string }
  | { status: "retry"; message: string };

/**
 * Submit one export for review: copy the chosen version (not "the latest"), wait for the copy to finish, verify the bytes, then bind. Anything short of a verified, bound
 * copy is "pending" or "unavailable": the OS never records a submission it could not prove.
 */
export async function protectExport(d: Deps, ws: Workspace, o: { versionId: string; sourceItemId: string; sourceVersionId?: string; expectedSha256?: string; protectedFolderId: string; /** The exact folder name of THIS project under the Protected area. */ protectedFolderName: string; maxBytes: number }): Promise<SubmitResult> {
  const g = await gateState(d); if (g !== "on") return refused(g);
  const now = d.now ?? (() => new Date());
  try {
    const done = await d.store.getProtectedCopy(o.versionId);
    if (done) {                                                                              // a saved copy alone is not "verified now": it is re-read and re-hashed, otherwise the answer says only that it was already submitted
      const again = await verifyEvidence(d, o.versionId, o.maxBytes, o.protectedFolderName);
      if (again.status === "ok") return { status: "verified", copy: again.copy, reused: true };
      if (again.status === "off") return off;
      return { status: "unavailable", message: `Already submitted. Its protected copy could not be re-checked just now (${again.message}).` };
    }
    await d.store.beginSubmission?.(o.versionId, ws.id);                                     // from here the version cannot be approved until verified evidence is bound                      // double click / retry after a lost answer: no second copy
    const badRoots = await verifyRoots(d); if (badRoots) return { status: "unavailable", message: badRoots };
    const src = await d.port.getItem(o.sourceItemId);
    if (!src || src.isFolder) return { status: "unavailable", message: "The export is not in the workspace any more." };
    if (!(await isUnderRoot(d, src, ws.rootItemId))) return { status: "unavailable", message: "The export is not inside this workspace." };
    const dest = await d.port.getItem(o.protectedFolderId);
    if (!d.protectedRootId) return { status: "unavailable", message: "The restricted Protected area is not set up for this library, so a protected copy cannot be made yet. The owner sets it up once (see the pilot checklist)." };
    if (!dest || !dest.isFolder || dest.isShortcut || dest.driveId !== d.driveId || dest.parentId !== d.protectedRootId || dest.name !== o.protectedFolderName) return { status: "unavailable", message: "The protected folder is not this project's own folder inside the restricted Protected area." };
    if ((await d.port.protectionOf(dest.id)) !== "restricted") return { status: "unavailable", message: "The Protected folder could not be proven read-only for reviewers and closed to ordinary staff edits and deletes, so no protected copy was made. The owner checks the folder's permissions." };
    if (src.size > o.maxBytes) return { status: "unavailable", message: "This export is larger than the pilot verifies. Submit a smaller export." };
    const versionId = o.sourceVersionId ?? src.versionId;                                    // the version the person chose, fixed now
    if (!versionId) return { status: "unavailable", message: "The service did not report a version for this file." };
    const versions = await d.port.listVersions(src.id);
    if (!versions.some((v) => v.id === versionId)) return { status: "unavailable", message: "That version of the export no longer exists." };

    const name = `${safeName(o.versionId)}__${safeName(src.name)}`;                         // unique per submission: a protected item is never overwritten
    const sourceBytes = await d.port.readVersion(src.id, versionId, o.maxBytes);
    const want = sha256Hex(sourceBytes);
    if (o.expectedSha256 && o.expectedSha256 !== want) return { status: "unavailable", message: "The working file changed while it was being submitted. Nothing was submitted as evidence." };

    let copyItemId: string | null = null;
    const existing = (await listAll(d, o.protectedFolderId)).find((i) => i.name === name && !i.isShortcut);
    if (existing) copyItemId = existing.id;                                                  // a copy from an earlier attempt whose answer was lost: verified below, never trusted
    else {
      const handle = await d.port.startCopy(src.id, versionId, o.protectedFolderId, name);
      const polls = d.maxPolls ?? 5;
      for (let i = 0; i < polls && !copyItemId; i++) {
        const s = await d.port.getCopyStatus(handle);
        if (s.state === "failed") return { status: "unavailable", message: "The copy failed. Nothing was submitted." };
        if (s.state === "completed") copyItemId = s.resultItemId ?? null;
      }
      if (!copyItemId) return { status: "pending" };                                         // queued is not done
    }
    const srcAfter = await d.port.getItem(src.id);                                          // the source is re-read after the copy: an edit during the copy means the copy cannot be vouched for
    if (!srcAfter || srcAfter.versionId !== src.versionId) return { status: "unavailable", message: CHANGED_WHILE_COPYING };
    const copy = await d.port.getItem(copyItemId);
    if (!copy || !copy.versionId) return { status: "pending" };
    if (copy.driveId !== d.driveId || copy.parentId !== o.protectedFolderId) return { status: "unavailable", message: "The protected copy is not where it should be." };
    if ((await d.port.protectionOf(copy.id)) !== "restricted") return { status: "unavailable", message: "The protected copy could not be proven read-only for reviewers and closed to ordinary staff edits and deletes, so it is not used as evidence. The owner checks the folder's permissions." };
    const copyBytes = await d.port.readVersion(copy.id, copy.versionId, o.maxBytes);
    if (sha256Hex(copyBytes) !== want) return { status: "unavailable", message: "The protected copy does not match the export. Nothing was submitted." };

    await d.store.recordProtectedCopy(ws.id, { versionId: o.versionId, sourceItemId: src.id, sourceVersionId: versionId, protectedItemId: copy.id, protectedVersionId: copy.versionId, sha256: want, sizeBytes: copyBytes.length });
    return { status: "verified", copy: { versionId: o.versionId, protectedItemId: copy.id, protectedVersionId: copy.versionId, sha256: want, sizeBytes: copyBytes.length, verifiedAt: now().toISOString() }, reused: false };
  } catch (e) { return e instanceof CloudError && e.kind === "conflict" && /no longer the current/.test(e.message) ? { status: "unavailable", message: CHANGED_WHILE_COPYING } : retry(e); }
}

async function listAll(d: Deps, folderId: string): Promise<CloudItem[]> {
  const out: CloudItem[] = []; let cursor: string | null = null; let pages = 0;
  do { const p = await d.port.listChildren(folderId, cursor); out.push(...p.items); cursor = p.nextCursor; } while (cursor && ++pages < (d.maxPages ?? 20));
  return out;
}

export type EvidenceResult = { status: "off" } | { status: "ok"; bytes: Uint8Array; copy: ProtectedCopy } | { status: "missing" | "unavailable" | "mismatch" | "retry"; message: string };

/** The reviewer's check, repeated at the decision: the recorded protected copy is still there, is the recorded version, and still hashes to the recorded value. No "latest" fallback. */
export async function verifyEvidence(d: Deps, versionId: string, maxBytes: number, expectedFolderName?: string): Promise<EvidenceResult> {
  const g = await gateState(d); if (g !== "on") return refused(g);
  try {
    const c = await d.store.getProtectedCopy(versionId);
    if (!c) return { status: "missing", message: "No verified copy was bound to this version." };
    const badRoots = await verifyRoots(d); if (badRoots) return { status: "unavailable", message: badRoots };     // before any read of the item: a wrong library or root never marks evidence
    const seen = { protectedItemId: c.protectedItemId, protectedVersionId: c.protectedVersionId };
    const item = await d.port.getItem(c.protectedItemId);
    if (!item) { await d.store.markEvidence?.(versionId, "withdrawn", seen); return { status: "unavailable", message: "The protected copy is no longer available." }; }
    // 1. WHICH item and WHERE: the exact recorded item, in this library, directly in this project's own folder of the Protected area. Anything else is an inconclusive read, never evidence of a change.
    const WRONG = { status: "unavailable" as const, message: "The protected copy is not where it should be. Nothing was changed." };
    if (item.id !== c.protectedItemId || item.isFolder || item.isShortcut || item.driveId !== d.driveId) return WRONG;
    const parent = d.protectedRootId && item.parentId ? await d.port.getItem(item.parentId) : null;
    if (!parent || parent.id !== item.parentId || !parent.isFolder || parent.isShortcut || parent.driveId !== d.driveId || parent.parentId !== d.protectedRootId || (expectedFolderName !== undefined && parent.name !== expectedFolderName)) return { status: "unavailable", message: "The protected copy is not in this project's own folder of the Protected area. Nothing was changed." };
    // 2. A USABLE revision: an answer with no revision is an incomplete read and says nothing about whether the copy changed.
    if (!item.versionId) return { status: "unavailable", message: "Microsoft did not give a revision for the protected copy, so it could not be checked just now. Nothing was changed. Try again." };
    // 3. Only now is a different revision of THAT item in THAT place an edit. The protected copy is made once and never edited: a newer version means someone changed it, even if the recorded version's bytes are intact.
    if (item.versionId !== c.protectedVersionId) { await d.store.markEvidence?.(versionId, "changed", seen); return { status: "mismatch", message: "The protected copy was edited after it was made, so it no longer matches what was submitted." }; }
    // the destination is proven restricted AGAIN at the decision, not only when the copy was made
    const PROOF = "The Protected folder can no longer be proven read-only for reviewers and closed to ordinary staff edits and deletes.";
    if ((await d.port.protectionOf(parent.id)) !== "restricted" || (await d.port.protectionOf(item.id)) !== "restricted") return { status: "unavailable", message: PROOF };   // the folder AND the actual file
    const versions = await d.port.listVersions(item.id);
    if (!versions.some((v) => v.id === c.protectedVersionId)) { await d.store.markEvidence?.(versionId, "withdrawn", seen); return { status: "unavailable", message: "The protected version no longer exists." }; }
    const bytes = await d.port.readVersion(item.id, c.protectedVersionId, maxBytes);
    if (sha256Hex(bytes) !== c.sha256) { await d.store.markEvidence?.(versionId, "changed", seen); return { status: "mismatch", message: "The protected copy no longer matches what was submitted." }; }
    return { status: "ok", bytes, copy: c };
  } catch (e) {
    if ((e as { mismatch?: boolean })?.mismatch) return { status: "unavailable", message: "This evidence does not belong to this project or to the configured library. Nothing was read or changed." };
    const r = retry(e); return { status: "retry", message: r.message };
  }
}
