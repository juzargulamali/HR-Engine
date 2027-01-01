import { plainMessage } from "@/lib/messages/plain";
import type { SupabaseClient } from "@supabase/supabase-js";
import { validateMicrosoftFileName } from "./fileTypes";
import { assessProtectedPermissions } from "./protected";
import { sameContent } from "./contentRule";
import { SOURCE_MOVED, sourceInTask, verifyProtectedPlacement } from "./placement";
import { CloudError, type CloudFilePort, type CloudItem, type CloudSubmitView } from "./types";

// Metadata-evidence Protected submission for Microsoft-managed task files. NOT a server action file: nothing here is callable from a browser.
//
// What it never does: store a byte in Supabase Storage, read a file's bytes through the server, hash anything, keep a temporary address or the copy monitor.
// What it does, in this order (each step is repeat-safe, a lost reply or a second click finds the same state):
//   verification state (database)  ->  source identity (Microsoft)  ->  claim (database, stable key)  ->  permission gate on the Protected area (Microsoft, read only)  ->
//   cloud file row + the version (database)  ->  copy attempt (database; names the claim-unique folder)  ->  folder + server-side copy (Microsoft, conflict FAIL)  ->
//   bounded polling inside this request only  ->  establish the EXACT destination  ->  re-read the SOURCE  ->  register evidence (database; only the CURRENT attempt can).
// A copy that is not finished when the polling budget ends is reported as "copying"; the person presses "Check again" (no new attempt). After the 10-minute grace "Submit again" starts a NEW attempt
// with a new folder; the old attempt can never register. Nothing uncertain is ever deleted: stale folders are left for the Owner.

type Rpc = Pick<SupabaseClient, "rpc" | "from">;
export type MetaCtx = {
  port: CloudFilePort; driveId: string; protectedRootId: string | null;
  /** Expected Owner principals of the Protected area, and the app's own client id (config.ts). */
  protectedOwnerIds: string[]; appId: string;
  /** The signed-in person's client (the database decides what they may do) and the trusted server client (acts for the verified actor). */
  client: Rpc; admin: Rpc | null; actorId: string;
  projectId: string; projectRef: string; companyId: string;
  /** Polling budget inside ONE request: at most maxPolls status reads, spaced pollIntervalMs, inside pollBudgetMs. */
  maxPolls?: number; pollIntervalMs?: number; pollBudgetMs?: number;
  nowMs?: () => number; sleep?: (ms: number) => Promise<void>;
};
export type MetaInput = {
  taskId: string; language: "en" | "ar"; workspaceId: string;
  /** The exact Work / task / language folder the caller already proved; the source must sit directly in it. */
  taskFolderId: string; itemId: string; versionId: string;
  itemCount?: number; note?: string; expectedCurrent?: number | null;
};
export const safeFolderName = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, "_");
export const claimKey = (workspace: string, task: string, language: string, item: string, revision: string) => `cm-${hash40(`${workspace}|${task}|${language}|${item}|${revision}`)}`;
/** Not a security hash: a stable short identifier for an idempotency key (FNV-1a, two lanes). */
function hash40(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ c, 0x85ebca6b) >>> 0; b = (b << 13 | b >>> 19) >>> 0; }
  return (a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0") + (s.length * 2654435761 >>> 0).toString(16).padStart(8, "0")).slice(0, 24);
}

const view = (v: CloudSubmitView): CloudSubmitView => v;
const label = (n: number | undefined) => (n ? `Version ${n}` : "The submission");
const refused = (code: string, message: string): CloudSubmitView => view({ ok: false, state: "refused", code, message });
const retryV = (code: string, message: string): CloudSubmitView => view({ ok: false, state: "retry", code, message });
const kindOf = (e: unknown) => (e instanceof CloudError ? e.kind : "unavailable");
const cloudRetry = (e: unknown, what: string): CloudSubmitView => retryV("retry", `${what} (${kindOf(e)}). Nothing was lost; try again in a moment.`);
const dbText = (m: string | undefined, fallback: string) => plainMessage((m ?? "").replace(/^.*?:\s*/, ""), fallback);
type Reply = { data: any; error: { message: string } | null };
const call = (r: Rpc, fn: string, args: Record<string, unknown>) => r.rpc(fn, args) as unknown as Promise<Reply>;

const VERIFICATION_TEXT: Record<string, [string, string]> = {
  not_verified: ["not_verified", "The owner has not verified the Protected folder yet, so protected submission is not available. Ask the owner."],
  expired: ["verification_expired", "The owner's verification of the Protected folder has expired (it lasts 90 days). Ask the owner to verify it again."],
  changed: ["verification_changed", "The Microsoft site, library or Protected folder changed since the owner verified it. Ask the owner to verify it again."],
  invalid: ["not_verified", "The owner's verification of the Protected folder is not valid. Ask the owner."],
};
/** The owner's verification of the Protected folder must be VALID (database). A failed read is "could not check", never "valid". */
export async function verificationGate(ctx: MetaCtx): Promise<CloudSubmitView | null> {
  const st = await call(ctx.client, "file_protected_verification_state", { p_company: ctx.companyId });
  if (st.error) return retryV("retry", "The owner's verification of the Protected folder could not be checked. Nothing was changed. Try again.");
  if (st.data === "valid") return null;
  const [code, message] = VERIFICATION_TEXT[String(st.data)] ?? VERIFICATION_TEXT.not_verified!;
  return refused(code, message);
}

/**
 * Read-only look at who can see a Protected folder, judged by assessProtectedPermissions. conflict => refuse; unreadable (failed, timed out, unreadable body) => temporary refusal; a successful but
 * inherently incomplete listing proceeds ONLY because the verification gate already passed, and is reported as "visibility incomplete", never as proof.
 */
export async function permissionGate(ctx: MetaCtx, folderId: string): Promise<{ ok: true; incomplete: boolean } | { ok: false; view: CloudSubmitView }> {
  if (!ctx.protectedRootId) return { ok: false, view: refused("protected_not_set_up", "The restricted Protected area is not set up for this library, so nothing was copied. The owner sets it up once.") };
  if (!ctx.protectedOwnerIds.length || !ctx.appId) return { ok: false, view: refused("owners_not_configured", "The expected owners of the Protected area are not configured on the server, so protected submission is not available. Nothing was copied. Ask the owner.") };
  let pv;
  try { pv = await ctx.port.permissionsView(folderId); } catch { return { ok: false, view: retryV("permissions_unreadable", "The Protected folder's permissions could not be read just now. Nothing was copied. Try again in a moment.") }; }
  const a = assessProtectedPermissions(pv, { ownerIds: ctx.protectedOwnerIds, appId: ctx.appId, protectedRootId: ctx.protectedRootId });
  if (a.state === "unreadable") return { ok: false, view: retryV("permissions_unreadable", "The Protected folder's permissions could not be read just now. Nothing was copied. Try again in a moment.") };
  if (a.state === "conflict") return { ok: false, view: refused("permissions_conflict", `The Protected folder is not closed to everyone but the owners (${a.reasons.join(" ")}). Nothing was copied. Ask the owner to fix it.`) };
  if (a.state === "needs_evidence") return { ok: false, view: refused("owner_evidence_missing", `The Protected folder's permissions include something the app cannot recognise yet, so it is held. Nothing was copied. ${(a.missingEvidence ?? []).join(" ")} Ask the owner.`) };
  return { ok: true, incomplete: a.state === "visible_ok_incomplete" };
}

const INCOMPLETE = " The permission listing cannot show every grant, so this relies on the owner's verification of the Protected folder; it is not proof.";

/** The source as the claim records it. Null when the item cannot be a source (missing, folder, shortcut, foreign drive, wrong folder, no revision or eTag). */
function sourceProblem(ctx: MetaCtx, i: MetaInput, src: CloudItem | null): CloudSubmitView | null {
  if (!src || src.isFolder || src.isShortcut) return refused("source_missing", "That file is not in the working folder any more. Check the folder and choose it again.");
  if (src.driveId !== ctx.driveId || src.parentId !== i.taskFolderId) return refused("source_missing", "That file is not in this task's folder for this language, so it cannot be submitted from here.");
  const nm = validateMicrosoftFileName(src.name);
  if (!nm.ok) return refused("source_unsupported", nm.error);
  if (!src.versionId || !src.etag) return retryV("retry", "Microsoft did not report this file's revision just now. Try again in a moment.");
  if (src.versionId !== i.versionId) return view({ ok: false, state: "changed", code: "source_changed", message: "This file changed. Select the latest version." });
  if (src.size < 1) return refused("source_empty", "This file is empty, so it cannot be submitted.");
  return null;
}

async function listAll(port: CloudFilePort, folderId: string, maxPages = 5): Promise<{ items: CloudItem[]; complete: boolean }> {
  const out: CloudItem[] = []; let cursor: string | null = null; let pages = 0;
  do { const p = await port.listChildren(folderId, cursor); out.push(...p.items); cursor = p.nextCursor; pages++; } while (cursor && pages < maxPages);
  return { items: out, complete: !cursor };
}

async function versionNoOf(ctx: MetaCtx, id: string): Promise<number | undefined> {
  const r = await ctx.client.from("proj_task_output_versions").select("id, version_no").eq("id", id).maybeSingle();
  return r.data ? Number((r.data as { version_no: number }).version_no) : undefined;
}

const sleepFor = (ctx: MetaCtx, ms: number) => (ctx.sleep ?? ((n: number) => new Promise<void>((r) => setTimeout(r, n))))(ms);

type Attempt = { outputVersionId: string; attemptNo: number; startedAt: string | null; withinGrace: boolean; secondsLeft?: number };
type Source = { item: CloudItem; revision: string; etag: string; ctag: string | null; size: number };
/** What the DATABASE recorded for the current attempt (proj_copy_attempt_resume). Resume, Check again and a reload read this, never anything the browser supplied. */
type Recorded = { state: string; attempt_no?: number; started_at?: string; folder_name?: string; dest_name?: string; folder_item_id?: string | null; folder_parent_id?: string | null; expected_dest_item_id?: string | null;
  source_item_id?: string; source_revision?: string; source_etag?: string; source_ctag?: string | null; source_size?: number | string; seconds_left?: number | null; can_start_new?: boolean };
const copying = (a: Attempt, versionNo: number | undefined, incomplete: boolean): CloudSubmitView => view({ ok: true, state: "copying", code: "copying", versionNo, outputVersionId: a.outputVersionId, canCheckAgain: true, secondsLeft: a.secondsLeft,
  message: `${label(versionNo)} was submitted. Microsoft is still copying the file into the Protected folder, so it cannot be approved yet. Press Check again in a minute.`, visibilityIncomplete: incomplete || undefined });
const CREATED_SKEW_MS = 2 * 60 * 1000;

async function resumeOf(ctx: MetaCtx, outputVersionId: string): Promise<Recorded | null> {
  const r = await call(ctx.admin!, "proj_copy_attempt_resume", { p_actor: ctx.actorId, p_version: outputVersionId });
  return r.error || !r.data ? null : (r.data as Recorded);
}
const attemptOf = (outputVersionId: string, rec: Recorded): Attempt => ({ outputVersionId, attemptNo: Number(rec.attempt_no), startedAt: rec.started_at ?? null, withinGrace: (rec.seconds_left ?? 0) > 0, secondsLeft: rec.seconds_left ?? undefined });

/**
 * Establish the destination EXACTLY and register the evidence for the CURRENT attempt. Never creates anything in Microsoft. Everything it trusts comes from the database's record of THIS attempt: the claim-unique
 * folder's id and parent, the destination the copy monitor reported, the attempt's start time and the source revision. The folder is read BY ID (a replaced same-name folder has another id), the destination
 * must sit directly in it, be the reported item, have a credible creation time, and the destination folder's permissions must still be closed. A superseded attempt, a conflicting result or an ambiguous candidate
 * is refused and marked; the database refuses the registration of anything else.
 */
async function finalize(ctx: MetaCtx, i: MetaInput, outputVersionId: string, hint: { resultItemId?: string | null }, incomplete: boolean): Promise<CloudSubmitView> {
  const versionNo = await versionNoOf(ctx, outputVersionId);
  const rec = await resumeOf(ctx, outputVersionId);
  if (!rec) return retryV("retry", "The copy state could not be read. Nothing was changed. Try again.");
  if (rec.state === "done" || rec.state === "completed") return view({ ok: true, state: "ready", code: "ready", versionNo, outputVersionId, message: "The protected copy is recorded and can be reviewed." });
  if (rec.state === "changed") return view({ ok: false, state: "changed", code: "source_changed", versionNo, outputVersionId, message: "The working file changed after it was submitted, so this submission cannot be approved. Submit the file again as a new version. Your working file was not changed." });
  if (rec.state !== "started") return view({ ok: false, state: "stale", code: rec.state === "ambiguous" ? "copy_ambiguous" : "copy_stale", canSubmitAgain: rec.can_start_new === true, versionNo, outputVersionId, message: "This copy attempt can no longer finish. Nothing recorded for it is used. Press Submit again to start a new one; nothing was deleted." });
  const a = attemptOf(outputVersionId, rec);
  const mark = async (state: "changed" | "ambiguous" | "abandoned") => { try { await call(ctx.admin!, "proj_copy_attempt_mark", { p_actor: ctx.actorId, p_version: outputVersionId, p_attempt: a.attemptNo, p_state: state }); } catch { /* the next look finds the same facts */ } };
  const ambiguous = async (message: string): Promise<CloudSubmitView> => { await mark("ambiguous"); return view({ ok: false, state: "stale", code: "copy_ambiguous", canSubmitAgain: true, versionNo, outputVersionId, message }); };
  const stillWaiting = async (): Promise<CloudSubmitView> => {
    if (a.withinGrace) return copying(a, versionNo, incomplete);
    await mark("ambiguous");
    return view({ ok: false, state: "stale", code: "copy_stale", canSubmitAgain: true, versionNo, outputVersionId, message: "The copy did not appear in the Protected folder within 10 minutes. It was not used. Press Submit again to start a new copy; nothing was deleted." });
  };
  try {
    if (!rec.source_item_id || !rec.source_revision || !rec.source_etag || rec.source_size == null) return retryV("retry", "The submitted file's identity could not be read. Nothing was changed. Try again.");
    const recSrc = { revision: rec.source_revision, etag: rec.source_etag, ctag: rec.source_ctag ?? null, size: Number(rec.source_size) };
    // 1. the SOURCE as it is now: an edit (or removal) after the claim ends this attempt
    const srcNow = await ctx.port.getItem(rec.source_item_id);
    if (!srcNow || srcNow.isFolder || srcNow.isShortcut || srcNow.driveId !== ctx.driveId || !sameContent({ revision: srcNow.versionId, etag: srcNow.etag, ctag: srcNow.contentTag, size: srcNow.size }, recSrc)) {
      await mark("changed");
      return view({ ok: false, state: "changed", code: "source_changed", versionNo, outputVersionId, message: "The working file was edited after it was submitted, so this copy cannot be vouched for and this submission cannot be approved. Submit the file again as a new version. Your working file was not changed." });
    }
    // 1b. the source still sits in the authorised task folder (moving it elsewhere, e.g. into another task, does not change its content but ends this look: reversible, so nothing is marked)
    if (!sourceInTask(srcNow, i.taskFolderId, ctx.driveId)) return view({ ok: false, state: "refused", code: "source_moved", versionNo, outputVersionId, canCheckAgain: true, message: SOURCE_MOVED });
    // 2. the claim-unique folder, by the id the database recorded; it must be a real folder with the recorded name directly under the recorded parent
    if (!rec.folder_item_id) return await stillWaiting();                                     // nothing was ever copied without a recorded folder
    const folder = await ctx.port.getItem(rec.folder_item_id);
    if (!folder) return await ambiguous("The folder recorded for this copy is no longer there (it was removed or replaced), so no copy can be identified. Nothing was used or deleted. Press Submit again.");
    if (folder.id !== rec.folder_item_id || !folder.isFolder || folder.isShortcut || folder.driveId !== ctx.driveId || (rec.folder_name && folder.name !== rec.folder_name) || (rec.folder_parent_id && folder.parentId !== rec.folder_parent_id))
      return await ambiguous("The folder for this copy is not the one that was recorded. Nothing was used or deleted. Press Submit again.");
    // 3. exactly one file in it, and it is the one the copy reported when it reported one
    const { items, complete } = await listAll(ctx.port, folder.id);
    const files = items.filter((x) => !x.isFolder);
    if (files.length >= 2 || !complete) return await ambiguous("The Protected folder for this copy holds more than one file, so no single copy can be identified. Nothing was used or deleted. Ask the owner to look, then press Submit again.");
    let dest: CloudItem | null = files[0] ?? null;
    const expected = rec.expected_dest_item_id ?? hint.resultItemId ?? null;
    if (!dest && expected) { const byId = await ctx.port.getItem(expected); if (byId && byId.parentId === folder.id) dest = byId; }
    if (!dest) return await stillWaiting();
    if (expected && expected !== dest.id) return await ambiguous("Microsoft's answer and the folder's content disagree about which file is the copy. Nothing was used. Press Submit again.");
    // 4. the exact destination, read again by id: parent, drive, file (not a shortcut), name, size, a credible creation time, a reported revision
    const fresh = await ctx.port.getItem(dest.id);
    if (!fresh || fresh.id !== dest.id) return await stillWaiting();
    if (fresh.isFolder || fresh.isShortcut || fresh.driveId !== ctx.driveId || fresh.parentId !== folder.id || fresh.name !== (rec.dest_name ?? srcNow.name)) return await ambiguous("What is in the Protected folder is not the expected copy of this file. Nothing was used. Press Submit again.");
    if (!fresh.versionId || !fresh.etag) return await stillWaiting();                         // Microsoft has not reported its revision yet: still not evidence (never indefinitely "copying")
    if (fresh.size !== recSrc.size) return await ambiguous("The copy is not the same size as the submitted file. Nothing was used. Press Submit again.");
    const made = fresh.createdAt ? Date.parse(fresh.createdAt) : NaN; const started = a.startedAt ? Date.parse(a.startedAt) : NaN; const nowMs = (ctx.nowMs ?? Date.now)();
    if (Number.isNaN(made)) return await stillWaiting();                                      // no creation time = cannot tie it to this attempt
    if (!Number.isNaN(started) && made < started - CREATED_SKEW_MS) return await ambiguous("The file in the Protected folder is older than this attempt, so it is not used. Press Submit again.");
    if (made > nowMs + CREATED_SKEW_MS) return await ambiguous("The file in the Protected folder claims to be created in the future, so it is not used. Press Submit again.");
    if (srcNow.quickXorHash && fresh.quickXorHash && srcNow.quickXorHash !== fresh.quickXorHash) return await ambiguous("Microsoft reports different content fingerprints for the file and its copy. Nothing was used. Press Submit again.");
    // 5. the destination folder is still closed to everyone but the owners
    const leaf = await permissionGate(ctx, folder.id); if (!leaf.ok) return leaf.view;
    const inc = incomplete || leaf.incomplete;
    // 5b. nothing moved while the reads above were in flight: the source is still in the task folder, and the destination is still destination -> recorded attempt folder -> THIS project's Protected folder -> the Protected root
    const srcLast = await ctx.port.getItem(rec.source_item_id);
    if (!sourceInTask(srcLast, i.taskFolderId, ctx.driveId) || !srcLast || !sameContent({ revision: srcLast.versionId, etag: srcLast.etag, ctag: srcLast.contentTag, size: srcLast.size }, recSrc)) return view({ ok: false, state: "refused", code: "source_moved", versionNo, outputVersionId, canCheckAgain: true, message: SOURCE_MOVED });
    const place = await verifyProtectedPlacement({ port: ctx.port, driveId: ctx.driveId, protectedRootId: ctx.protectedRootId, projectFolderName: safeFolderName(ctx.projectRef), recorded: { folderId: rec.folder_item_id ?? null, parentId: rec.folder_parent_id ?? null, folderName: rec.folder_name ?? null } }, fresh);
    if (!place.ok) return place.retry ? retryV("retry", place.message) : view({ ok: false, state: "refused", code: "copy_misplaced", versionNo, outputVersionId, canCheckAgain: true, message: place.message });
    // 6. register for the CURRENT attempt only (the database re-checks folder, parent, reported item, creation time, source revision and the attempt)
    const reg = await call(ctx.admin!, "proj_cloud_copy_register", { p_actor: ctx.actorId, p_version: outputVersionId, p_attempt: a.attemptNo, p_source_item: rec.source_item_id, p_source_revision: srcNow.versionId, p_source_etag: srcNow.etag, p_source_ctag: srcNow.contentTag ?? "", p_source_size: srcNow.size,
      p_dest_item: fresh.id, p_dest_revision: fresh.versionId, p_dest_etag: fresh.etag, p_dest_ctag: fresh.contentTag ?? "", p_dest_size: fresh.size, p_dest_parent: folder.id, p_dest_created: fresh.createdAt, p_visibility_incomplete: inc });
    if (reg.error) {
      if (/replaced by a newer attempt/i.test(reg.error.message)) return view({ ok: false, state: "stale", code: "copy_stale", canSubmitAgain: true, versionNo, outputVersionId, message: "This copy was replaced by a newer attempt, so it was not recorded. Use the newest attempt." });
      if (/not the revision that was submitted/i.test(reg.error.message)) { await mark("changed"); return view({ ok: false, state: "changed", code: "source_changed", versionNo, outputVersionId, message: "The working file is not the revision that was submitted. Submit the file again as a new version." }); }
      if (/not in the folder recorded|not the item the copy reported|not created during this attempt|folder of this copy was not recorded/i.test(reg.error.message)) return await ambiguous("The database did not accept this file as the copy for this attempt. Nothing was used. Press Submit again.");
      return refused("refused", dbText(reg.error.message, "The copy could not be recorded."));
    }
    return view({ ok: true, state: "ready", code: "ready", versionNo, outputVersionId, visibilityIncomplete: inc || undefined,
      message: `${label(versionNo)} submitted. Its protected copy is identified by Microsoft's own record (file, revision and size) and can now be reviewed.` + (inc ? INCOMPLETE : "") });
  } catch (e) { return cloudRetry(e, "The Protected folder could not be read"); }
}

const sourceOf = (src: CloudItem): Source => ({ item: src, revision: src.versionId!, etag: src.etag!, ctag: src.contentTag ?? null, size: src.size });

/** Poll the copy a bounded number of times inside this request only. Returns the monitor's answer, or "pending" when the budget ends (the person presses Check again). */
async function pollCopy(ctx: MetaCtx, handle: { monitor: string }): Promise<{ state: "pending" } | { state: "failed" } | { state: "completed"; resultItemId: string | null }> {
  const maxPolls = ctx.maxPolls ?? 8, step = ctx.pollIntervalMs ?? 2500, budget = ctx.pollBudgetMs ?? 20000; const now = ctx.nowMs ?? Date.now; const t0 = now();
  for (let n = 0; n < maxPolls; n++) {
    try {
      const s = await ctx.port.getCopyStatus(handle);
      if (s.state === "failed") return { state: "failed" };
      if (s.state === "completed") return { state: "completed", resultItemId: s.resultItemId ?? null };
    } catch { /* a status read that failed says nothing about the copy: keep waiting inside the budget */ }
    if (now() - t0 + step >= budget || n === maxPolls - 1) break;
    await sleepFor(ctx, step);
  }
  return { state: "pending" };
}

/**
 * SUBMIT: the whole flow for one selected working file revision. Safe to repeat: the same click twice, a lost reply, a closed browser or a later retry find the same claim, version and attempt.
 * `mode: "check"` (Check again) never starts a copy and never creates a version: it only looks.
 */
export async function submitMetadataExport(ctx: MetaCtx, i: MetaInput): Promise<CloudSubmitView> {
  if (!ctx.admin) return retryV("retry", "The trusted server connection is not configured, so nothing was submitted.");
  const vg = await verificationGate(ctx); if (vg) return vg;
  let src: CloudItem | null;
  try { src = await ctx.port.getItem(i.itemId); } catch (e) { return cloudRetry(e, "The file could not be checked"); }
  const bad = sourceProblem(ctx, i, src); if (bad) return bad;
  const s = sourceOf(src!);
  const key = claimKey(i.workspaceId, i.taskId, i.language, s.item.id, s.revision);

  // 1. CLAIM the stable identity (task, file, revision) with the source's own revision, eTag, cTag and size
  const claimArgs = { p_task: i.taskId, p_client_key: key, p_workspace: i.workspaceId, p_item: s.item.id, p_revision: s.revision, p_etag: s.etag, p_ctag: s.ctag ?? "", p_size: s.size, p_language: i.language };
  const claim = await call(ctx.client, "proj_pilot_submission_claim_meta", claimArgs);
  if (claim.error) return refused("refused", dbText(claim.error.message, "The submission was refused."));
  const cs = (claim.data ?? {}) as { state?: string; version_id?: string };
  if (cs.state === "mismatch") return view({ ok: false, state: "changed", code: "source_changed", message: "This file changed. Select the latest version." });
  if (cs.state === "busy") return retryV("busy", "This file is already being submitted. Wait a moment, then check again.");
  const release = () => call(ctx.client, "proj_pilot_submission_release", { p_task: i.taskId, p_client_key: key }).then(() => undefined, () => undefined);

  // 2. PERMISSION GATE on the Protected area before anything is written there
  const gate = await permissionGate(ctx, ctx.protectedRootId ?? "");
  if (!gate.ok) { if (cs.state === "claimed") await release(); return gate.view; }
  let incomplete = gate.incomplete;

  // 3. the cloud file row and the version (ONE transaction in the database); skipped when the claim is already done
  let outputVersionId = cs.state === "done" ? cs.version_id ?? null : null;
  if (cs.state === "claimed") {
    const rec = await call(ctx.admin, "proj_cloud_file_record", { p_actor: ctx.actorId, p_workspace: i.workspaceId, p_item: s.item.id, p_revision: s.revision, p_etag: s.etag, p_name: s.item.name, p_size: s.size, p_mime: null, p_origin: "selected", p_label: null, p_ctag: s.ctag });
    if (rec.error || !rec.data) { await release(); return refused("refused", dbText(rec.error?.message, "The file could not be recorded.")); }
    const sub = await call(ctx.client, "proj_pilot_submit_task_output_meta", { p_task: i.taskId, p_file: rec.data, p_item_count: i.itemCount ?? 1, p_note: i.note ?? null, p_client_key: key, p_expected_current: i.expectedCurrent ?? null, p_workspace: i.workspaceId, p_visibility_incomplete: incomplete });
    let made = (sub.data ?? {}) as { id?: string };
    if (sub.error || !made.id) {
      // a lost reply may follow a COMMITTED submission: the claim holds the durable outcome
      const again = await call(ctx.client, "proj_pilot_submission_claim_meta", claimArgs);
      const st = (again.data ?? {}) as { state?: string; version_id?: string };
      if (st.state === "done" && st.version_id) made = { id: st.version_id };
      else if (again.error) return retryV("retry", "The submission may have been recorded. Check the list, then try again.");
      else { await release(); return refused("refused", dbText(sub.error?.message, "The submission was not recorded.")); }
    }
    outputVersionId = made.id ?? null;
  }
  if (!outputVersionId) return retryV("retry", "The earlier submission could not be read. Try again.");

  // 4. the copy attempt (database decides: start, continue within the grace, or start a NEW one after it)
  const destName = s.item.name;
  const st = await call(ctx.admin, "proj_copy_attempt_start", { p_actor: ctx.actorId, p_version: outputVersionId, p_dest_name: destName });
  if (st.error) {
    if (/changed after it was submitted/i.test(st.error.message)) return view({ ok: false, state: "changed", code: "source_changed", outputVersionId, message: "The working file changed after it was submitted, so this submission cannot be approved. Submit the file again as a new version." });
    return refused("refused", dbText(st.error.message, "The copy could not be started."));
  }
  const at = (st.data ?? {}) as { state?: string; attempt_no?: number; folder_name?: string; folder_item_id?: string | null; seconds_left?: number };
  const versionNo = await versionNoOf(ctx, outputVersionId);
  if (at.state === "done") return view({ ok: true, state: "ready", code: "ready", versionNo, outputVersionId, message: `${label(versionNo)} is already submitted with its protected copy recorded.` });
  const attempt: Attempt = { outputVersionId, attemptNo: Number(at.attempt_no), startedAt: null, withinGrace: true, secondsLeft: at.seconds_left };
  if (at.state === "in_progress") return await finalize(ctx, i, outputVersionId, {}, incomplete);   // a copy is already running: look, never start a second one
  if (at.state !== "started" || !at.folder_name) return retryV("retry", "The copy could not be started. Try again.");
  attempt.startedAt = new Date((ctx.nowMs ?? Date.now)()).toISOString();

  // 5. the project's Protected folder and the claim-unique, empty destination folder
  const markAttempt = (state: "abandoned") => call(ctx.admin!, "proj_copy_attempt_mark", { p_actor: ctx.actorId, p_version: outputVersionId!, p_attempt: attempt.attemptNo, p_state: state }).then(() => undefined, () => undefined);
  let folder: CloudItem; let handle: { monitor: string };
  try {
    const pname = safeFolderName(ctx.projectRef);
    const pf = await ctx.port.ensureFolder(ctx.protectedRootId!, pname);
    if (!pf.isFolder || pf.isShortcut || pf.driveId !== ctx.driveId || pf.parentId !== ctx.protectedRootId || pf.name !== pname) { await markAttempt("abandoned"); return refused("refused", "The project's Protected folder is not where it should be. Nothing was copied."); }
    folder = await ctx.port.ensureFolder(pf.id, at.folder_name);
    if (!folder.isFolder || folder.isShortcut || folder.driveId !== ctx.driveId || folder.parentId !== pf.id || folder.name !== at.folder_name) { await markAttempt("abandoned"); return refused("refused", "Microsoft returned a folder that is not where it was asked to be. Nothing was copied."); }
    const n = await call(ctx.admin, "proj_copy_attempt_note_folder", { p_actor: ctx.actorId, p_version: outputVersionId, p_attempt: attempt.attemptNo, p_folder_item: folder.id, p_parent_item: pf.id });
    if (n.error) return refused("copy_stale", dbText(n.error.message, "This copy was replaced by a newer attempt."));
    const leaf = await permissionGate(ctx, folder.id);                                      // the destination as Microsoft shows it: nothing shared, nothing foreign, nothing inherited from outside
    if (!leaf.ok) { await markAttempt("abandoned"); return leaf.view; }
    incomplete = incomplete || leaf.incomplete;
    if ((await listAll(ctx.port, folder.id)).items.length) { await call(ctx.admin, "proj_copy_attempt_mark", { p_actor: ctx.actorId, p_version: outputVersionId, p_attempt: attempt.attemptNo, p_state: "ambiguous" }).catch(() => undefined); return view({ ok: false, state: "stale", code: "copy_ambiguous", canSubmitAgain: true, versionNo, outputVersionId, message: "The destination folder was not empty, so nothing was copied. Press Submit again." }); }
    handle = await ctx.port.startCopy(s.item.id, s.revision, folder.id, destName);
  } catch (e) {
    // a definite refusal means no copy exists: free the attempt so "Submit again" works at once. A timeout or unavailable may have started it: leave it (grace) and look later.
    if (e instanceof CloudError && ["conflict", "not_found", "forbidden", "throttled", "too_large"].includes(e.kind)) { await markAttempt("abandoned"); return view({ ok: false, state: "retry", code: "copy_failed", canSubmitAgain: true, versionNo, outputVersionId, message: `Microsoft refused the copy (${e.kind}). Nothing was copied. Press Submit again in a moment.` }); }
    return view({ ok: true, state: "copying", code: "copying", canCheckAgain: true, versionNo, outputVersionId, message: "The copy may have started but Microsoft did not answer. Press Check again in a minute; nothing was lost." });
  }

  // 6. bounded polling, then look at what is there
  const p = await pollCopy(ctx, handle);
  if (p.state === "failed") { await markAttempt("abandoned"); return view({ ok: false, state: "stale", code: "copy_failed", canSubmitAgain: true, versionNo, outputVersionId, message: "Microsoft reported that the copy failed. Nothing was used. Press Submit again." }); }
  if (p.state === "pending") return await finalize(ctx, i, outputVersionId, {}, incomplete);
  if (p.resultItemId) {                                                                      // the destination the copy monitor reported is recorded for THIS attempt; a different one later marks it ambiguous
    const n = await call(ctx.admin, "proj_copy_attempt_note_destination", { p_actor: ctx.actorId, p_version: outputVersionId, p_attempt: attempt.attemptNo, p_dest_item: p.resultItemId });
    if (n.error) return retryV("retry", "The copy's result could not be recorded just now. Press Check again.");
  }
  return await finalize(ctx, i, outputVersionId, { resultItemId: p.resultItemId }, incomplete);
}

/**
 * CHECK AGAIN: never starts a copy, never creates a version. It reads the CURRENT attempt from the database (the recorded folder, destination, start time and source revision), looks at Microsoft, and
 * when the copy has landed verifies it exactly and registers the evidence. The browser's own item and revision are not used: a reload, another tab or a stale screen reads the same record.
 */
export async function checkMetadataSubmission(ctx: MetaCtx, i: MetaInput & { outputVersionId: string }): Promise<CloudSubmitView> {
  if (!ctx.admin) return retryV("retry", "The trusted server connection is not configured. Nothing was changed.");
  const vg = await verificationGate(ctx); if (vg) return vg;
  const rec = await resumeOf(ctx, i.outputVersionId);
  if (!rec) return retryV("retry", "The copy state could not be read. Nothing was changed. Try again.");
  if (rec.state === "none") return refused("cloud_off", "Microsoft file management is not available to you on this record, or nothing was submitted.");
  if (rec.source_item_id && rec.source_item_id !== i.itemId) return refused("refused", "This is not the file that was submitted. Nothing was changed.");
  const gate = await permissionGate(ctx, ctx.protectedRootId ?? ""); if (!gate.ok) return gate.view;
  return await finalize(ctx, i, i.outputVersionId, {}, gate.incomplete);
}

/**
 * The fresh verification before an approval (and the same placement rule used at open and download): the destination, read again by its recorded item id, must still be exactly what was registered, must still sit
 * in the attempt folder the database recorded, under THIS project's Protected folder, under the configured Protected root, and the Protected area must still look closed. Null recorded folder = cannot be proven = refused (retry).
 */
export async function freshMetadataCheck(ctx: Pick<MetaCtx, "port" | "driveId" | "protectedRootId" | "protectedOwnerIds" | "appId"> & { projectFolderName: string; recorded: { folderId: string | null; parentId?: string | null; folderName?: string | null } | null },
  rec: { itemId: string; revision: string; etag: string; ctag: string | null; size: number }): Promise<{ ok: true; incomplete: boolean } | { ok: false; retry: boolean; message: string }> {
  try {
    const it = await ctx.port.getItem(rec.itemId);
    if (!it || it.id !== rec.itemId || it.isFolder || it.isShortcut || it.driveId !== ctx.driveId) return { ok: false, retry: false, message: "The protected copy is no longer there, so this cannot be approved." };
    if (!sameContent({ revision: it.versionId, etag: it.etag, ctag: it.contentTag, size: it.size }, { revision: rec.revision, etag: rec.etag, ctag: rec.ctag, size: rec.size })) return { ok: false, retry: false, message: "The protected copy changed after it was recorded, so this cannot be approved. Ask the submitter to submit again." };
    const place = await verifyProtectedPlacement({ port: ctx.port, driveId: ctx.driveId, protectedRootId: ctx.protectedRootId, projectFolderName: ctx.projectFolderName, recorded: ctx.recorded, permissions: { ownerIds: ctx.protectedOwnerIds, appId: ctx.appId } }, it);
    if (!place.ok) return { ok: false, retry: place.retry, message: place.message.replace(/so it was not used\./, "so this cannot be approved.").replace(/so the copy was not used\./, "so this cannot be approved.") };
    // the copy's own permissions as well (an item can carry its own sharing)
    const a = assessProtectedPermissions(await ctx.port.permissionsView(it.id), { ownerIds: ctx.protectedOwnerIds, appId: ctx.appId, protectedRootId: ctx.protectedRootId! });
    if (a.state === "unreadable") return { ok: false, retry: true, message: "The Protected folder's permissions could not be read just now. Try again in a moment." };
    if (a.state === "conflict") return { ok: false, retry: false, message: `The Protected folder is not closed to everyone but the owners (${a.reasons.join(" ")}). Ask the owner to fix it.` };
    if (a.state === "needs_evidence") return { ok: false, retry: false, message: `The Protected folder's permissions include something the app cannot recognise yet, so this is held. ${(a.missingEvidence ?? []).join(" ")} Ask the owner.` };
    return { ok: true, incomplete: place.incomplete || a.state === "visible_ok_incomplete" };
  } catch (e) { return { ok: false, retry: true, message: `The protected copy could not be checked just now (${kindOf(e)}). Try again.` }; }
}
