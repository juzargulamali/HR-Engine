import { assessProtectedPermissions } from "./protected";
import { isUnderRoot, isValidChild, verifyRoots, type Deps, type Workspace } from "./service";
import { CloudError, type CloudItem, type PermissionsView, type UploadSession } from "./types";
import { DIAG_COPY, DIAG_FILE, DIAG_FOLDER, DIAG_SIZE } from "./diagnostic-payload";

// TEMPORARY founder-only capability diagnostic for Microsoft 365 (default OFF, independent of the active pilot). Each function below is ONE step the founder triggers; it returns a
// pass/fail with a short generic reason and NEVER an id, address, name of a person or token. Nothing is stored or logged. Unverified: not run against anything real.
// Removal plan: docs/enginious-os/modules/m365-capability-diagnostic-removal.md
//
// The caller (actions/m365Diagnostic.ts) has already passed the gates (Production + M365_DIAGNOSTIC + pilot + founder + the approved fictional enquiry + verified workspace). Folders are fixed:
//   <enquiry working folder>/_diagnostic/diagnostic-seed.bin      (browser direct upload)
//   <Protected root>/_diagnostic/diagnostic-seed-copy.bin         (server-side copy)

export type DiagStep = "start" | "upload" | "verify_upload" | "duplicate" | "copy" | "revision" | "download" | "permissions";
export type DiagReport = { step: DiagStep; pass: boolean; reason: string; sizes?: { expected?: number; actual?: number };
  /** True when the evidence needed to judge is simply not visible (not a failure of the thing tested, not a pass). */ inconclusive?: boolean };

/** True only in Production with M365_DIAGNOSTIC=1. Checked before anything else, in addition to config.ts. */
export function diagnosticEnvOn(env: Record<string, string | undefined>): boolean { return env.VERCEL_ENV === "production" && env.M365_DIAGNOSTIC === "1"; }

const ok = (step: DiagStep, reason: string, sizes?: DiagReport["sizes"]): DiagReport => ({ step, pass: true, reason, ...(sizes ? { sizes } : {}) });
const bad = (step: DiagStep, reason: string, sizes?: DiagReport["sizes"]): DiagReport => ({ step, pass: false, reason, ...(sizes ? { sizes } : {}) });
const unclear = (step: DiagStep, reason: string): DiagReport => ({ step, pass: false, inconclusive: true, reason });
const failure = (step: DiagStep, e: unknown): DiagReport => bad(step, e instanceof CloudError ? `Microsoft answered "${e.kind}". Nothing was changed beyond the diagnostic folders. Try again.` : "Microsoft could not be reached. Try again.");

async function children(d: Deps, folderId: string): Promise<CloudItem[]> {
  const all: CloudItem[] = []; let cursor: string | null = null;
  for (let i = 0; i < 20; i++) { const p = await d.port.listChildren(folderId, cursor); all.push(...p.items); if (!p.nextCursor) return all; cursor = p.nextCursor; }
  throw new CloudError("unavailable", "too many entries");
}
const named = (items: CloudItem[], name: string) => items.filter((i) => i.name.toLowerCase() === name.toLowerCase());

/** The fixed diagnostic folder under a parent, created when missing (idempotent by name). */
async function folderUnder(d: Deps, parentId: string): Promise<CloudItem | null> {
  const f = await d.port.ensureFolder(parentId, DIAG_FOLDER);
  return isValidChild(d, f, parentId, DIAG_FOLDER) ? f : null;
}
async function sourceFolder(d: Deps, ws: Workspace) { return folderUnder(d, ws.rootItemId); }
async function protectedFolder(d: Deps): Promise<CloudItem | null> { return d.protectedRootId ? folderUnder(d, d.protectedRootId) : null; }
/** The one file with the fixed name directly in the folder, proven by id, never a shortcut or a folder. */
async function onlyFile(d: Deps, folder: CloudItem, name: string): Promise<{ item: CloudItem } | { problem: "missing" | "duplicate" | "invalid" }> {
  const hit = named(await children(d, folder.id), name);
  if (!hit.length) return { problem: "missing" };
  if (hit.length > 1) return { problem: "duplicate" };
  const fresh = await d.port.getItem(hit[0]!.id);
  if (!fresh || fresh.id !== hit[0]!.id || fresh.isFolder || fresh.isShortcut || fresh.driveId !== d.driveId || fresh.parentId !== folder.id || fresh.name !== name) return { problem: "invalid" };
  return { item: fresh };
}

const UNRELATED = "A diagnostic folder holds files that are not diagnostic test files, so nothing was created or copied. A SharePoint owner removes the unrelated items (see the cleanup guidance); the app never touches them.";
/** True when a diagnostic folder holds anything but the one expected test file name (a folder, a shortcut or any other name is unrelated content). */
async function hasUnrelated(d: Deps, folder: CloudItem, allowed: string): Promise<boolean> { return (await children(d, folder.id)).some((i) => i.name.toLowerCase() !== allowed.toLowerCase() || i.isFolder || i.isShortcut); }

// (1) Refuse when diagnostic names already exist; otherwise create the upload session. The address goes to the browser once.
export async function diagStart(d: Deps, ws: Workspace): Promise<{ report: DiagReport; session?: UploadSession }> {
  try {
    const bad0 = await verifyRoots(d); if (bad0) return { report: bad("start", "The configured folders could not be proven. Nothing was created.") };
    const src = await sourceFolder(d, ws); const prot = await protectedFolder(d);
    if (!src || !prot) return { report: bad("start", "A diagnostic folder is not where it was asked to be. Nothing more was created.") };
    if (await hasUnrelated(d, src, DIAG_FILE) || await hasUnrelated(d, prot, DIAG_COPY)) return { report: bad("start", UNRELATED) };
    if (named(await children(d, src.id), DIAG_FILE).length || named(await children(d, prot.id), DIAG_COPY).length)
      return { report: bad("start", "Diagnostic files already exist. A SharePoint owner removes them first (see the cleanup guidance). Nothing was changed.") };
    const session = await d.port.createUploadSession(src.id, DIAG_FILE);
    return { report: ok("start", "The upload address was created for the fixed test file."), session };
  } catch (e) { return { report: failure("start", e) }; }
}

// (3) After the browser upload: exactly one item, the expected size, and the metadata Microsoft reports.
export async function diagVerifyUpload(d: Deps, ws: Workspace): Promise<DiagReport> {
  try {
    const src = await sourceFolder(d, ws); if (!src) return bad("verify_upload", "The diagnostic folder is not where it was asked to be.");
    if (await hasUnrelated(d, src, DIAG_FILE)) return bad("verify_upload", UNRELATED);
    const f = await onlyFile(d, src, DIAG_FILE);
    if ("problem" in f) return bad("verify_upload", f.problem === "missing" ? "The test file is not in the folder." : f.problem === "duplicate" ? "More than one test file with that name exists." : "The test file is not a plain file of this library.");
    const it = f.item; const sizes = { expected: DIAG_SIZE, actual: it.size };
    if (it.size !== DIAG_SIZE) return bad("verify_upload", "The uploaded size differs from the test file.", sizes);
    const missing = [!it.etag && "eTag", !it.contentTag && "cTag", !it.versionId && "version", !it.createdAt && "created time"].filter(Boolean);
    if (missing.length) return bad("verify_upload", `Microsoft did not report: ${missing.join(", ")}.`, sizes);
    return ok("verify_upload", `The file arrived once with the right size. Version, eTag, cTag and created time were reported. A content hash was ${it.quickXorHash ? "reported" : "not reported (extra evidence only)"}.`, sizes);
  } catch (e) { return failure("verify_upload", e); }
}

// (4a) The same name again: only creates a second session (the server never sees bytes). The browser's final PUT must be refused. Returns a BASELINE of the original item (id, revision, eTag, cTag, size, created time, parent)
// taken before the attempt; the verification compares the actual item and revision with it, never a version count (the current revision is a synthetic entry, so a count of one proves nothing).
export type DiagBaseline = { id: string; parentId: string | null; versionId: string | null; etag: string | null; contentTag: string | null; size: number; createdAt: string | null };
/** Everything the unchanged-original comparison needs. A comparison with anything missing on either side never passes (an absent value equal to an absent value proves nothing). */
const missingOriginalEvidence = (b: Pick<DiagBaseline, "id" | "parentId" | "versionId" | "etag" | "contentTag" | "createdAt" | "size">): string[] =>
  [!b.id && "item id", !b.parentId && "folder", !b.versionId && "revision", !b.etag && "eTag", !b.contentTag && "cTag", !b.createdAt && "creation time", typeof b.size !== "number" && "size"].filter((x): x is string => !!x);
const baselineOf = (i: CloudItem): DiagBaseline => ({ id: i.id, parentId: i.parentId, versionId: i.versionId, etag: i.etag, contentTag: i.contentTag, size: i.size, createdAt: i.createdAt ?? null });
export async function diagDuplicateStart(d: Deps, ws: Workspace): Promise<{ report: DiagReport; session?: UploadSession; baseline?: string }> {
  try {
    const src = await sourceFolder(d, ws); if (!src) return { report: bad("duplicate", "The diagnostic folder is not where it was asked to be.") };
    if (await hasUnrelated(d, src, DIAG_FILE)) return { report: bad("duplicate", UNRELATED) };
    const f = await onlyFile(d, src, DIAG_FILE);
    if ("problem" in f) return { report: bad("duplicate", "The original test file must be uploaded and verified first.") };
    if (missingOriginalEvidence(baselineOf(f.item)).length > 0) return { report: unclear("duplicate", `Microsoft did not report the original's ${missingOriginalEvidence(baselineOf(f.item)).join(", ")}, so the duplicate test would be inconclusive. Nothing was created.`) };
    const baselineText = JSON.stringify(baselineOf(f.item));                                   // captured BEFORE either path
    let session: UploadSession;
    try { session = await d.port.createUploadSession(src.id, DIAG_FILE); }
    catch (e) {
      if (e instanceof CloudError && e.kind === "conflict" && e.detail === "name_exists") {
        // Path A: Microsoft refused at the START and said the name exists. No address was created, so there is no browser step; the original is checked here, against the baseline.
        const checked = await diagDuplicateVerify(d, ws, true, baselineText);
        return { report: checked.pass ? ok("duplicate", "The duplicate name was refused when the upload was started; the original item and revision are exactly as before and no duplicate exists.", checked.sizes) : checked };
      }
      if (e instanceof CloudError && e.kind === "conflict") return { report: bad("duplicate", "Microsoft refused the second upload address with a conflict that is not a name collision, so this step cannot pass. Nothing was changed. Try again, or ask the owner to check the folder.") };
      throw e;
    }
    return { report: ok("duplicate", "A second upload address was created for the same name."), session, baseline: baselineText };   // Path B: the browser's final PUT must be refused
  } catch (e) { return { report: failure("duplicate", e) }; }
}
// (4b) After the browser's refused final PUT: the SAME item (id, parent, revision, eTag, cTag, size, created time) is still there, alone, and there is no duplicate or leftover.
export async function diagDuplicateVerify(d: Deps, ws: Workspace, browserRefused: boolean, baselineText?: string): Promise<DiagReport> {
  try {
    let base: DiagBaseline | null = null;
    try { base = baselineText ? (JSON.parse(baselineText) as DiagBaseline) : null; } catch { base = null; }
    if (!base || typeof base.id !== "string") return unclear("duplicate", "The original's state from before the duplicate attempt is missing, so nothing can be compared. Start the duplicate step again.");
    const src = await sourceFolder(d, ws); if (!src) return bad("duplicate", "The diagnostic folder is not where it was asked to be.");
    const all = await children(d, src.id);
    const f = await onlyFile(d, src, DIAG_FILE);
    if ("problem" in f) return bad("duplicate", "The original test file is not intact.");
    if (f.item.id !== base.id) return bad("duplicate", "The file in the folder is not the same file as before the duplicate attempt (it was replaced).", { expected: DIAG_SIZE, actual: f.item.size });
    const incompleteBefore = missingOriginalEvidence(base), incompleteNow = missingOriginalEvidence(baselineOf(f.item));
    if (incompleteBefore.length > 0 || incompleteNow.length > 0) {
      return unclear("duplicate", `The original cannot be compared because Microsoft did not report its ${[...new Set([...incompleteBefore, ...incompleteNow])].join(", ")}. This step cannot pass on an incomplete comparison. Nothing was changed. Try again, or ask the owner to check the folder.`);
    }
    const same = f.item.parentId === base.parentId && f.item.versionId === base.versionId && f.item.etag === base.etag && f.item.contentTag === base.contentTag && f.item.size === base.size && (f.item.createdAt ?? null) === base.createdAt;
    if (!same || all.length !== 1 || f.item.size !== DIAG_SIZE) return bad("duplicate", "The folder changed: the original's revision, a duplicate, a leftover or a new version differs from before the attempt.", { expected: DIAG_SIZE, actual: f.item.size });
    if (!browserRefused) return bad("duplicate", "The final upload of the duplicate name was not refused by Microsoft (the original is still unchanged).");
    return ok("duplicate", "The duplicate name was refused at the final step; the original item and revision are exactly as before and no duplicate exists.", { expected: DIAG_SIZE, actual: f.item.size });
  } catch (e) { return failure("duplicate", e); }
}

// (5/6) Server-side copy into the diagnostic "protected-like" folder, bounded monitoring, then the exact destination.
async function establishCopy(d: Deps, ws: Workspace, monitorId: string | null): Promise<DiagReport> {
  const src = await sourceFolder(d, ws); const prot = await protectedFolder(d);
  if (!src || !prot) return bad("copy", "A diagnostic folder is not where it was asked to be.");
  const s = await onlyFile(d, src, DIAG_FILE); if ("problem" in s) return bad("copy", "The source test file is not intact.");
  const c = await onlyFile(d, prot, DIAG_COPY);
  if ("problem" in c) return c.problem === "missing" ? bad("copy", "The copy is not there yet. Press Check again in a moment.") : bad("copy", c.problem === "duplicate" ? "More than one copy exists." : "The copy is not a plain file of this library.");
  const sizes = { expected: s.item.size, actual: c.item.size };
  if (monitorId && monitorId !== c.item.id) return bad("copy", "The copy Microsoft reported is not the file found in the folder.", sizes);
  if (c.item.size !== s.item.size) return bad("copy", "The copy has a different size than the source.", sizes);
  if (!c.item.versionId || !c.item.etag) return bad("copy", "Microsoft did not report the copy's revision.", sizes);
  if (!(await isUnderRoot(d, c.item, d.protectedRootId!))) return bad("copy", "The copy is not under the Protected area.", sizes);
  const srcNow = await d.port.getItem(s.item.id);
  if (!srcNow || srcNow.versionId !== s.item.versionId || srcNow.etag !== s.item.etag) return bad("copy", "The source changed during the copy.", sizes);
  return ok("copy", `The copy is one file in the diagnostic Protected folder with the source's size. Destination identity established${monitorId ? " and agrees with Microsoft's copy report" : " from the folder (no report id was available)"}.`, sizes);
}
export async function diagCopy(d: Deps, ws: Workspace): Promise<DiagReport> {
  try {
    const bad0 = await verifyRoots(d); if (bad0) return bad("copy", "The configured folders could not be proven. Nothing was copied.");
    const src = await sourceFolder(d, ws); const prot = await protectedFolder(d);
    if (!src || !prot) return bad("copy", "A diagnostic folder is not where it was asked to be.");
    if (await hasUnrelated(d, src, DIAG_FILE) || await hasUnrelated(d, prot, DIAG_COPY)) return bad("copy", UNRELATED);
    const s = await onlyFile(d, src, DIAG_FILE); if ("problem" in s || !s.item.versionId) return bad("copy", "Upload and verify the test file first.");
    if (named(await children(d, prot.id), DIAG_COPY).length) return bad("copy", "A diagnostic copy already exists. Use Check again, or clean up first.");
    const handle = await d.port.startCopy(s.item.id, s.item.versionId, prot.id, DIAG_COPY);        // conflict: fail
    const maxPolls = d.maxPolls ?? 8, step = d.pollIntervalMs ?? 2500;
    for (let n = 0; n < maxPolls; n++) {
      let st: Awaited<ReturnType<typeof d.port.getCopyStatus>> | null = null;
      try { st = await d.port.getCopyStatus(handle); } catch { /* a failed status read says nothing: keep waiting inside the bound */ }
      if (st?.state === "failed") return bad("copy", "Microsoft reported that the copy failed.");
      if (st?.state === "completed") return await establishCopy(d, ws, st.resultItemId ?? null);
      if (step > 0 && n < maxPolls - 1) await new Promise((r) => setTimeout(r, step));
    }
    return bad("copy", "The copy is still running. Press Check again in a moment (it never starts a second copy).");
  } catch (e) { return failure("copy", e); }
}
export async function diagCheckCopy(d: Deps, ws: Workspace): Promise<DiagReport> { try { return await establishCopy(d, ws, null); } catch (e) { return failure("copy", e); } }

// (5) Revision metadata of the destination.
export async function diagRevision(d: Deps, ws: Workspace): Promise<DiagReport> {
  try {
    const prot = await protectedFolder(d); if (!prot) return bad("revision", "The diagnostic Protected folder is not where it was asked to be.");
    const c = await onlyFile(d, prot, DIAG_COPY); if ("problem" in c) return bad("revision", "The copy is not there.");
    const versions = await d.port.listVersions(c.item.id);
    const sizes = { expected: DIAG_SIZE, actual: c.item.size };
    if (!versions.length) return bad("revision", "Microsoft listed no revisions for the copy.", sizes);
    if (!versions.some((v) => v.id === c.item.versionId)) return bad("revision", "The copy's current revision is not in its revision list.", sizes);
    const missing = [!c.item.etag && "eTag", !c.item.contentTag && "cTag", !c.item.createdAt && "created time"].filter(Boolean);
    if (missing.length) return bad("revision", `Microsoft did not report: ${missing.join(", ")}.`, sizes);
    void ws;
    return ok("revision", `The copy has ${versions.length} listed revision(s); its current revision, eTag, cTag and created time were reported. A content hash was ${c.item.quickXorHash ? "reported" : "not reported (extra evidence only)"}.`, sizes);
  } catch (e) { return failure("revision", e); }
}

// (6) A temporary download address for the browser, which compares every byte itself. The address is returned once to the caller and never kept here.
export async function diagDownloadAddress(d: Deps, ws: Workspace, which: "source" | "copy"): Promise<{ report: DiagReport; address?: string; size?: number }> {
  try {
    const folder = which === "source" ? await sourceFolder(d, ws) : await protectedFolder(d);
    if (!folder) return { report: bad("download", "The diagnostic folder is not where it was asked to be.") };
    const f = await onlyFile(d, folder, which === "source" ? DIAG_FILE : DIAG_COPY);
    if ("problem" in f) return { report: bad("download", "The test file is not there.") };
    const a = await d.port.downloadAddress(f.item.id, f.item.versionId ?? undefined);
    return { report: ok("download", "A temporary download address was issued."), address: a.address, size: f.item.size };
  } catch (e) { return { report: failure("download", e) }; }
}

// (7) Permission visibility and how owner principals are represented: categories and counts only, never an id or a name.
export async function diagPermissions(d: Deps, ws: Workspace): Promise<DiagReport> {
  try {
    void ws;
    const prot = await protectedFolder(d); if (!prot || !d.protectedRootId) return bad("permissions", "The diagnostic Protected folder is not where it was asked to be.");
    const c = await onlyFile(d, prot, DIAG_COPY); if ("problem" in c) return bad("permissions", "The copy is not there.");
    const owners = (d.protectedOwnerIds ?? []).map((x) => x.trim()).filter(Boolean);
    if (!owners.length || !d.appId) return bad("permissions", "The expected Owners or the application id are not configured, so the permissions cannot be judged.");
    const parts: string[] = []; const evidence: string[] = []; let pass = true; let unseen = false;
    for (const [label, id] of [["folder", prot.id], ["copy", c.item.id]] as const) {
      const view: PermissionsView = await d.port.permissionsView(id);
      const a = assessProtectedPermissions(view, { ownerIds: owners, appId: d.appId, protectedRootId: d.protectedRootId });
      const kinds: Record<string, number> = {}; for (const e of view.entries) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
      const ownerSeen = a.ownerRecognised === true;                                  // only an entry proven by the owner evidence counts; a number or a name that merely looks like an owner does not
      const kindText = Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
      parts.push(`${label}: ${view.readable ? "readable" : "unreadable"}, ${view.complete ? "complete" : "incomplete"}, entries ${kindText}, owner principals ${ownerSeen ? "appear" : "do not appear"}, judgement ${a.state}${a.reasons.length && a.state === "conflict" ? ` (${a.reasons.length} concern(s))` : ""}`);
      if (a.state === "conflict" || a.state === "unreadable") pass = false;
      else if (a.state === "needs_evidence") { unseen = true; evidence.push(...(a.missingEvidence ?? [])); }
      else if (!ownerSeen) unseen = true;
    }
    if (!pass) return { step: "permissions", pass: false, reason: parts.join(" | ") + ". Visible permissions never prove protection." };
    if (unseen) return { step: "permissions", pass: false, inconclusive: true, reason: parts.join(" | ") + ". Inconclusive: the expected owner principals are not visible to the app, so it cannot tell whether the folder is closed to everyone else. " + [...new Set(evidence)].join(" ") + " The owner checks this in SharePoint." };
    return { step: "permissions", pass: true, reason: parts.join(" | ") + ". Visible permissions never prove protection." };
  } catch (e) { return failure("permissions", e); }
}
