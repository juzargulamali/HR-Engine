"use server";

import { legacyWriteRefusal, readStorageMode } from "@/lib/m365/storage-mode";
import { msCopyIn, submissionFromClaim } from "@/lib/m365/commercial-private";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fileExtension, inspectCrmFileBytes, sanitizeCrmFileName, validateCrmFileMeta, CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { db, adminClient as admin, scopeOf, runtimeFor, type Scope } from "@/lib/m365/context";
import type { Runtime } from "@/lib/m365/runtime";
import { IncompatibleScope, PermissionUnreadable } from "@/lib/m365/store";
import { checkNow, ensureWorkspace, failureOf, isUnderRoot, isValidChild, protectExport, rootProblem, verifyEvidence, verifyRoots, verifyWorkspaceRoot, type CheckFailure, type Classify, type Workspace } from "@/lib/m365/service";
import { sha256Hex } from "@/lib/m365/hash";
import { attentionFiles, type AttentionClient } from "@/lib/crm/working-file-attention";
import { openLatestSavedContent, openRecordedRevision } from "@/lib/m365/boundOpen";
import { projectFilePolicy, type PolicyReader } from "@/lib/m365/workingPolicy";
import { ATTEMPT_UNPROVEN_MESSAGE, checkUploadAttempt, issueUploadAttempt, type AttemptBinding } from "@/lib/m365/uploadAttempt";
import { UNCONFIRMED_MESSAGE, verifyUploadedItem } from "@/lib/m365/uploadVerify";
import { CloudError, MICROSOFT_MAX_UPLOAD_BYTES, SUBMIT_UNAVAILABLE, TEMP_ADDRESS_NOTICE, type CloudItem, type CloudSubmitView } from "@/lib/m365/types";
import { validateMicrosoftFileName, suggestAlternativeName } from "@/lib/m365/fileTypes";
import { checkMetadataSubmission, submitMetadataExport, type MetaCtx } from "@/lib/m365/metaSubmission";
import { safeFolderName } from "@/lib/m365/approval";
import { readRecordedFolder, verifyProtectedPlacement } from "@/lib/m365/placement";
import { sweepOrphanObjects } from "@/lib/m365/orphans";
import { containerBlock, routeOpenWorkspace, directOpenBlock, directAddressAllowed, checkBudget } from "@/lib/m365/fm1/actionsCore";
import { recordFileCheckFailure } from "@/lib/fm2/checkRecord";
import { beginTransfer, closeTransfer, trackTransfer, transferKey } from "@/lib/m365/fm1/transfers";
import { plainMessage } from "@/lib/messages/plain";

// The staff-facing cloud-file actions. ORDER IS THE SAFETY RULE: every action first asks, with no cloud contact at all, (1) are both environment switches on, (2) is the company
// switch on (a failed read of it means off), (3) may THIS person do THIS here (decided in the database), (4) is the recorded workspace the configured site and library. Only
// then does anything touch the cloud: no token, no network call and no folder is made before those four answers. A cloud failure is a "retry", never a thrown error.
const uuid = z.string().uuid();
const LANGS = ["en", "ar"] as const;
type Lang = (typeof LANGS)[number];
type Live = Exclude<Runtime, { off: true }>;

export type WorkspaceView =
  | { mode: "off"; reason: string }
  | { mode: "failed"; message: string }
  | { mode: "none"; label: string; test: boolean; canOpen: boolean }
  | { mode: "ready"; label: string; test: boolean; path: string; observed: null; lastChecked: string | null; canOpen: boolean; /** False when this adapter cannot prove the Protected folder is restricted (the live one): the Submit control is then not offered. */ canSubmit: boolean };

type Gate = { stop: { ok: false; message: string; off?: boolean } } | { rt: Live; ws: Workspace | null; authority: "provision" | "task" | "read"; scope: Scope };

async function gate(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string, o: { taskId?: string; need: "read" | "task" | "provision"; requireWorkspace: boolean }): Promise<Gate> {
  const scope = await scopeOf(client, kind, scopeId);
  if (!scope) return { stop: { ok: false, message: "The record could not be loaded." } };
  const rt = await runtimeFor(client, scope);                                                  // environment switches only: reading configuration touches no network
  if ("off" in rt) return { stop: { ok: false, message: rt.reason, off: true } };
  // Pilot answer from the database (company switch, THIS person listed, THIS record listed). A failed read is "could not load" and stops, never "off" and never "allowed".
  let authority: "provision" | "task" | "read" | null;
  try {
    if (!(await rt.deps.store.isEnabled())) return { stop: { ok: false, message: "The Microsoft file integration is not switched on for you on this record.", off: true } };
    authority = (await rt.deps.store.authority?.(kind, scopeId, o.taskId ?? null)) ?? null;
  } catch (e) { return { stop: { ok: false, message: e instanceof PermissionUnreadable ? plainMessage(e.message) : "Microsoft availability could not be checked. Nothing was changed. Try again." } }; }
  const rank = { read: 1, task: 2, provision: 3 } as const;
  if (!authority || rank[authority] < rank[o.need]) return { stop: { ok: false, message: o.need === "provision" ? "Only the person who manages this can prepare its working folder." : "You do not have access to this working folder." } };
  let ws: Workspace | null = null;
  try { ws = await rt.deps.store.getWorkspace(kind, scopeId); }
  catch (e) { return { stop: { ok: false, message: e instanceof IncompatibleScope ? plainMessage(e.message) : "The working folder could not be read. Nothing was changed." } }; }
  if (o.requireWorkspace && !ws) return { stop: { ok: false, message: "There is no working folder yet. The person who manages this prepares it first." } };
  if (ws) { const paused = await containerBlock(client, ws.id); if (paused) return { stop: { ok: false, message: paused } }; }   // FM1: a job folder being moved or under review pauses file actions (fail closed)
  return { rt, ws, authority, scope };
}

export async function getWorkspaceView(kind: "enquiry" | "project", scopeId: string): Promise<WorkspaceView> {
  if (!uuid.safeParse(scopeId).success) return { mode: "failed", message: "Missing record." };
  try {
    const client = await db();
    const scope = await scopeOf(client, kind, scopeId);
    if (!scope) return { mode: "failed", message: "The record could not be loaded." };
    const rt = await runtimeFor(client, scope);
    if ("off" in rt) return { mode: "off", reason: rt.reason };
    if (!(await rt.deps.store.isEnabled())) return { mode: "off", reason: "The Microsoft file integration is not switched on for you on this record." };
    const authority = (await rt.deps.store.authority?.(kind, scopeId, null)) ?? null;
    if (!authority) return { mode: "failed", message: "You do not have access to this working folder." };
    const ws = await rt.deps.store.getWorkspace(kind, scopeId);
    const canOpen = authority === "provision";
    return ws ? { mode: "ready", label: rt.label, test: rt.test, path: ws.pathKey, observed: null, lastChecked: (await rt.deps.store.lastChecked?.(ws.id)) ?? null, canOpen, canSubmit: rt.deps.port.provesProtection === true } : { mode: "none", label: rt.label, test: rt.test, canOpen };
  } catch (e) {
    console.error("[files] workspace view failed", (e as Error).message);
    return { mode: "failed", message: e instanceof IncompatibleScope || e instanceof PermissionUnreadable ? plainMessage(e.message) : "The working folder could not be loaded. Nothing was changed." };
  }
}

/** Prepare the working folder of an enquiry or project (idempotent). Only the person who manages it; the database is asked BEFORE any folder is created. */
export async function openWorkspace(kind: "enquiry" | "project", scopeId: string): Promise<{ ok: boolean; message: string; path?: string }> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const routed = await routeOpenWorkspace(await db(), kind, scopeId); if (routed) { revalidatePath(kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`); return routed; }   // FM1 job folder: the same job, never a second workspace
  const g = await gate(await db(), kind, scopeId, { need: "provision", requireWorkspace: false });
  if ("stop" in g) return g.stop;
  const r = await ensureWorkspace(g.rt.deps, kind, scopeId, g.scope.segments);
  if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
  if (r.status === "retry") return { ok: false, message: `The working folder could not be prepared (${r.message}). Try again in a moment.` };
  if (r.status === "unavailable") return { ok: false, message: `${r.message}` };
  revalidatePath(kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`);
  return { ok: true, message: r.created ? "The working folder is ready." : "The working folder was already there.", path: r.workspace.pathKey };
}

export type CheckView = { ok: boolean; message: string; /** INT-4 (Sales): the recorded files this check found changed or missing, each with its next step; `attentionFailed` = which files changed could not be loaded (their last known status is kept). */ attention?: { name: string; what: string }[]; attentionFailed?: boolean; observedAt?: string; matched?: string[]; unmatched?: string[]; missing?: string[]; incomplete?: boolean; /** QA3: why the folder could not be read (refused, temporary or other), kept apart. */ failure?: CheckFailure };
const FAILURE_TEXT: Record<CheckFailure, string> = {
  denied: "The folder could not be checked: Microsoft refused access to it. Nothing was changed. A manager asks the owner to check the app's access.",
  transient: "The folder could not be checked just now (a temporary problem). Nothing was changed. Try again.",
  failed_read: "The folder could not be checked (it could not be read). Nothing was changed. Try again.",
};
const NOT_RECORDED = " The documentation status could not be updated, so it may still show the earlier result. Try again.";

/**
 * "Check now": an optional refresh of what the CLOUD shows inside this workspace. It only LOOKS: it never creates a folder, and it makes no token or network call unless both
 * switches are on, the caller may use this workspace, and the recorded workspace is the configured one.
 * QA3: a check that could not read the folder (the root is refused or not proven, the listing is refused or fails, or only part was read) is RECORDED with its own type for every received file it did not see, in one
 * database call, so the documentation status says "could not be checked" and never keeps an earlier clear verdict for a file nobody looked at. Known missing and changed evidence is kept; a later complete check restores it.
 */
export async function checkWorkspaceNow(kind: "enquiry" | "project", scopeId: string): Promise<CheckView> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const g = await gate(await db(), kind, scopeId, { need: "read", requireWorkspace: true });
  if ("stop" in g) return g.stop;
  const ws = g.ws!;
  const startedAt = new Date();
  const record = async (failure: CheckFailure, since?: Date): Promise<boolean> => (await recordFileCheckFailure(await db(), admin(), kind, scopeId, failure === "denied" ? "denied" : "failed_read", since)).ok;
  const moved = await rootProblem(g.rt.deps, ws);
  if (moved) { const ok = await record(moved.failure); return { ok: false, message: `${moved.failure === "failed_read" ? moved.message : FAILURE_TEXT[moved.failure]}${ok ? "" : NOT_RECORDED}`, failure: moved.failure }; }   // the files were not looked at: recorded as "could not be checked", never as fine and never as missing
  const path = kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`;
  try {
    const classify = kind === "enquiry" ? ENQUIRY_CLASSIFY : await observeProjectFolders(g.rt, ws);
    const r = await checkNow(await checkBudget(await db(), ws.id, g.rt.deps), ws, classify);   // FM1: a job folder's prepared skeleton needs a bigger (still bounded) page budget
    if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
    if (r.status === "retry") { const failure: CheckFailure = (r as { failure?: CheckFailure }).failure ?? "failed_read"; const ok = await record(failure); return { ok: false, message: `${FAILURE_TEXT[failure]}${ok ? "" : NOT_RECORDED}`, failure }; }   // a gate that is not "on" (setup mismatch) reads nothing: "could not be checked"
    if (r.incomplete) {
      // QA4: part of the folder was not read: the files this check did NOT observe must be recorded as "could not be checked", never carried forward as clear. If that write failed, the person is told the check FAILED (retryable),
      // the earlier status may remain, and no "observed" time is returned that could be read as fresh clearance.
      const ok = await record("failed_read", startedAt);
      if (!ok) { revalidatePath(path); return { ok: false, incomplete: true, failure: "failed_read", message: `Part of the folder could not be read, and the documentation status could not be updated, so files that were not reached may still show an earlier result. Try Check files now again.` }; }
    }
    revalidatePath(path);
    const att = kind === "enquiry" ? await attentionFiles((await db()) as unknown as AttentionClient, scopeId) : null;
    return { ok: true, ...(att ? (att === "failed" ? { attentionFailed: true } : { attention: att }) : {}), message: r.incomplete ? "Checked part of the folder; it is large, so the rest was not read. Files that were not reached show as not checked." : "Checked.", observedAt: r.observedAt, matched: r.matched, unmatched: r.unmatched, missing: r.missing, incomplete: r.incomplete };
  } catch (e) { const failure = failureOf(e); const ok = await record(failure); return { ok: false, message: `${FAILURE_TEXT[failure]}${ok ? "" : NOT_RECORDED}`, failure }; }
}

/** The real Microsoft folder of a scope, for the person to open under their OWN sign-in. Looked up on demand (a click), never on page load; read-only (no folder is made). */
export async function openWorkspaceFolder(kind: "enquiry" | "project", scopeId: string): Promise<{ ok: boolean; message: string; webUrl?: string | null }> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const g = await gate(await db(), kind, scopeId, { need: "read", requireWorkspace: true });
  if ("stop" in g) return g.stop;
  const noDirect = await directOpenBlock(await db(), g.rt.deps, kind, scopeId, g.ws!); if (noDirect) return { ok: false, message: noDirect };   // FM1: a direct link only with current, complete, owner-approved access evidence for the exact folders
  const moved = await verifyWorkspaceRoot(g.rt.deps, g.ws!); if (moved) return { ok: false, message: moved };
  try { const root = await g.rt.deps.port.getItem(g.ws!.rootItemId); return root?.webUrl ? { ok: true, message: "", webUrl: root.webUrl } : { ok: false, message: "The folder has no web address to open. Open it from Microsoft." }; }
  catch (e) { return { ok: false, message: `The folder could not be opened (${e instanceof CloudError ? e.kind : "unavailable"}). Try again.` }; }
}

export type CloudFileOption = { id: string; name: string; sizeBytes: number; versionId: string };
const ATTACH_EXT = /\.(pdf|png|jpe?g|webp|docx|xlsx|pptx|txt|csv)$/i;

/** READ ONLY, on demand: the files that are in the enquiry's Microsoft folder right now (saved through Windows or SharePoint), for the Add file choice. Nothing is created. */
export async function listEnquiryCloudFiles(opportunityId: string): Promise<{ ok: boolean; message: string; items?: CloudFileOption[]; incomplete?: boolean; checkedAt?: string }> {
  if (!uuid.safeParse(opportunityId).success) return { ok: false, message: "Missing enquiry." };
  const g = await gate(await db(), "enquiry", opportunityId, { need: "read", requireWorkspace: true });
  if ("stop" in g) return g.stop;
  const ws = g.ws!;
  const moved = await verifyWorkspaceRoot(g.rt.deps, ws); if (moved) return { ok: false, message: moved };
  try {
    const found: CloudItem[] = []; const queue: { id: string; depth: number }[] = [{ id: ws.rootItemId, depth: 0 }]; let pages = 0; let incomplete = false;
    while (queue.length && !incomplete) {
      const { id, depth } = queue.shift()!; let cursor: string | null = null;
      do {
        if (pages++ >= 10) { incomplete = true; break; }
        const pg = await g.rt.deps.port.listChildren(id, cursor);
        for (const it of pg.items) { if (it.isShortcut || it.driveId !== ws.driveRef) continue; if (it.isFolder) { if (depth < 2) queue.push({ id: it.id, depth: depth + 1 }); else incomplete = true; } else found.push(it); }
        cursor = pg.nextCursor;
      } while (cursor);
    }
    const items = found.filter((i) => ATTACH_EXT.test(i.name) && i.versionId && i.size > 0).slice(0, 100).map((i) => ({ id: i.id, name: i.name, sizeBytes: i.size, versionId: i.versionId! }));
    for (const i of found.filter((x) => x.versionId)) await g.rt.deps.store.recordItem(ws.id, { driveItemId: i.id, name: i.name, etag: i.etag, versionId: i.versionId, size: i.size, purpose: "enquiry_file", taskId: null, language: null, state: "matched" });   // an observation, so a later change or removal is noticed
    return { ok: true, message: "", items, incomplete, checkedAt: new Date().toISOString() };
  } catch (e) { return { ok: false, message: `The folder could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
}

const STALE_ROW_REMOVED = "This document was removed from the list by someone else. The latest list is shown.";
const STALE_ROW_CHANGED = "This document was changed by someone else. The latest version is shown; check it and try again.";

/** Attach ONE file from the enquiry's Microsoft folder to a checklist row: the exact revision is recorded once and the row becomes Received. No second upload, no clearance, no sharing link. */
export async function attachCloudFile(input: { opportunityId: string; requestId: string; expectedRevision: number; itemId: string; versionId: string }): Promise<{ ok: boolean; message: string }> {
  const p = z.object({ opportunityId: uuid, requestId: uuid, expectedRevision: z.number().int().min(1), itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200) }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file to attach." };
  const client = await db();
  const g = await gate(client, "enquiry", p.data.opportunityId, { need: "provision", requireWorkspace: true });     // the owner or a founder, as for the checklist itself
  if ("stop" in g) return g.stop;
  // With Microsoft file management ON this old path (it COPIES the bytes into Supabase Storage) must never run: the screen uses selectEnquiryMicrosoftFile (by reference) instead. A failed read refuses too.
  const cloudOn = await client.rpc("file_cloud_enabled", { p_kind: "enquiry", p_scope: p.data.opportunityId });
  if (cloudOn.error) return { ok: false, message: "Microsoft file management could not be checked. Nothing was changed. Try again." };
  if (cloudOn.data !== true && cloudOn.data !== false) return { ok: false, message: "Microsoft file management could not be checked. Nothing was changed. Try again." };
  if (cloudOn.data === true) return { ok: false, message: "Microsoft file management is on for this company, so files stay in Microsoft and are not copied. Choose the file from the Microsoft folder list instead. Nothing was changed." };
  const ws = g.ws!; const adm = admin();
  if (!adm) return { ok: false, message: "The trusted server connection is not configured." };
  // The row is named by its id, and its name and kind are read from the database, never taken from the screen. A row that was removed is refused here, before anything is read or stored.
  const reqRes = await client.from("crm_file_requests").select("id, opportunity_id, label, kind, state, file_id, revision").eq("id", p.data.requestId).maybeSingle();
  if (reqRes.error) return { ok: false, message: "The document list could not be loaded. Nothing was changed. Try again." };
  const req = reqRes.data as { id: string; opportunity_id: string; label: string; kind: "client_brief" | "purchase_order" | "technical_drawing" | "site_photos" | "other"; state: string; file_id: string | null; revision: number | string } | null;
  if (!req || req.opportunity_id !== p.data.opportunityId) { revalidatePath(`/sales/opportunities/${p.data.opportunityId}`); return { ok: false, message: STALE_ROW_REMOVED }; }
  const rowStale = Number(req.revision) !== p.data.expectedRevision;
  if (rowStale && req.state !== "received") { revalidatePath(`/sales/opportunities/${p.data.opportunityId}`); return { ok: false, message: STALE_ROW_CHANGED }; }   // someone changed it since this screen loaded: nothing is read or stored
  const moved = await verifyWorkspaceRoot(g.rt.deps, ws); if (moved) return { ok: false, message: moved };
  let item: CloudItem | null = null;
  try {
    item = await g.rt.deps.port.getItem(p.data.itemId);
    if (!item || item.isFolder || item.isShortcut || item.driveId !== ws.driveRef || !(await isUnderRoot(g.rt.deps, item, ws.rootItemId))) return { ok: false, message: "That file is not in this enquiry's folder any more. Refresh the list and choose it again." };
    if (item.versionId !== p.data.versionId) return { ok: false, message: "This file changed. Select the latest version." };
    if (!ATTACH_EXT.test(item.name)) return { ok: false, message: "That kind of file cannot be attached here." };
  } catch (e) { return { ok: false, message: `The file could not be checked (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
  const { data: au } = await client.auth.getUser(); const me = au.user?.id ?? null;
  // CLAIM (workspace, item, revision) BEFORE any side effect: a simultaneous attach is told it is busy and stores nothing; a retry after a lost reply finds the finished file.
  const claim = await adm.rpc("crm_file_cloud_claim", { p_actor: me, p_opportunity: p.data.opportunityId, p_workspace: ws.id, p_item: item.id, p_version: p.data.versionId });
  if (claim.error) return { ok: false, message: plainMessage(claim.error.message.replace(/^.*?:\s*/, ""), "The file could not be attached.") };
  const cs = (claim.data ?? {}) as { state?: string; file_id?: string; token?: string; stale_path?: string };
  if (cs.state === "busy") return { ok: false, message: "This file is already being attached. Wait a moment, then check the row." };
  let fileId: string | null = cs.state === "done" ? cs.file_id ?? null : null;
  const token = cs.token ?? null;
  if (!token) return { ok: false, message: "The file could not be attached. Nothing was changed. Try again." };       // every claim-controlled step needs the claim's token
  // Abandoned bytes of a dead or superseded earlier attempt are settled FIRST, before any early exit below (a stale screen used to release and leave without ever reaching the cleanup).
  // The database holds a durable record of each path; an object is removed only after it confirms no file row refers to it; a failed lookup or removal leaves the record pending.
  await sweepOrphanObjects(adm, me, p.data.opportunityId);
  const release = () => adm.rpc("crm_file_cloud_release", { p_actor: me, p_workspace: ws.id, p_item: item!.id, p_version: p.data.versionId, p_token: token });
  // A stale screen on a Received row may only REPEAT the attach that already completed (same stored file). Anything else is a different change: refuse before reading or storing bytes.
  if (rowStale && !(fileId && req.file_id === fileId)) { await release(); revalidatePath(`/sales/opportunities/${p.data.opportunityId}`); return { ok: false, message: STALE_ROW_CHANGED }; }
  if (!fileId) {
    // Read the EXACT revision once and keep it as the person's own private upload (same size, type and content checks as any upload): no second upload by the person, no link to a folder others cannot open.
    let bytes: Uint8Array;
    try { bytes = await g.rt.deps.port.readVersion(item.id, p.data.versionId, CRM_MAX_FILE_BYTES); }
    catch (e) { await release(); return { ok: false, message: e instanceof CloudError && e.kind === "conflict" ? "This file changed. Select the latest version." : `The file could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
    const mime = /\.pdf$/i.test(item.name) ? "application/pdf" : /\.png$/i.test(item.name) ? "image/png" : /\.jpe?g$/i.test(item.name) ? "image/jpeg" : /\.webp$/i.test(item.name) ? "image/webp" : /\.docx$/i.test(item.name) ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : /\.xlsx$/i.test(item.name) ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : /\.pptx$/i.test(item.name) ? "application/vnd.openxmlformats-officedocument.presentationml.presentation" : /\.csv$/i.test(item.name) ? "text/csv" : "text/plain";
    const metaError = validateCrmFileMeta({ name: item.name, size: bytes.length, type: mime }) ?? inspectCrmFileBytes(bytes, fileExtension(item.name));
    if (metaError) { await release(); return { ok: false, message: metaError }; }
    const purpose = req.kind === "client_brief" ? "brief" : req.kind === "purchase_order" ? "purchase_order" : "other";
    // Microsoft-only mode (row 102): the copy goes server-side into the restricted commercial library (never Supabase Storage). The exact source revision was read above; the database re-checks this person's
    // permission for the enquiry; the destination is verified (size, content, revision, hash); ONE record is made. A retry after a lost reply reuses the same copy. Briefs and other working files are not
    // commercial originals: they stay in the enquiry's own Microsoft folder, where this file already is, and are attached by reference (Microsoft file management on), never copied.
    if ((await readStorageMode(adm as never)) === "microsoft_only") {
      if (purpose !== "purchase_order") { await release(); return { ok: false, message: "Briefs and other working files stay in this enquiry's Microsoft folder, where this file already is, and are attached there by reference. Nothing was copied." }; }
      const copied = await msCopyIn({ kind: "crm", scopeId: p.data.opportunityId, purpose, label: req.label, name: item.name, mime, bytes, submission: submissionFromClaim(`${ws.id}:${item.id}:${p.data.versionId}`) });
      if (copied.error !== null) { await release(); return { ok: false, message: copied.error }; }
      if (!copied.fileId) { await release(); return { ok: false, message: "The file was copied but its record could not be confirmed. Try again; nothing is duplicated." }; }
      fileId = copied.fileId;
    } else {
    const ms = await legacyWriteRefusal(adm as never);        // an unreadable mode refuses: never a silent Supabase write
    if (ms) { await release(); return { ok: false, message: ms }; }
    const intentRes = await client.rpc("crm_create_upload_intent", { p_opportunity_id: p.data.opportunityId, p_original_name: item.name, p_mime_type: mime, p_size_bytes: bytes.length, p_safe_name: sanitizeCrmFileName(item.name), p_purpose: purpose, p_label: req.label });
    const intent = (intentRes.data as { intent_id: string }[] | null)?.[0];
    if (intentRes.error || !intent) { await release(); return { ok: false, message: plainMessage(intentRes.error?.message?.replace(/^.*?:\s*/, ""), "The file could not be attached.") }; }
    const got = await client.rpc("crm_get_upload_intent", { p_intent_id: intent.intent_id });
    const row = (got.data as { id: string; final_path: string }[] | null)?.[0];
    if (!row) { await release(); return { ok: false, message: "The file could not be stored. Nothing was changed." }; }
    const noted = await adm.rpc("crm_file_cloud_note_path", { p_actor: me, p_workspace: ws.id, p_item: item.id, p_version: p.data.versionId, p_token: token, p_path: row.final_path });
    if (noted.error) { await adm.rpc("crm_mark_upload_intent", { p_intent_id: row.id, p_status: "rejected", p_reason: "superseded" }); return { ok: false, message: "This file is already being attached. Wait a moment, then check the row." }; }   // a newer attempt owns the claim: store nothing
    const put = await adm.storage.from("crm-files").upload(row.final_path, bytes, { contentType: mime, upsert: false });
    if (put.error) { await adm.rpc("crm_mark_upload_intent", { p_intent_id: row.id, p_status: "rejected", p_reason: "storage failed" }); await release(); return { ok: false, message: "The file could not be stored. Nothing was changed." }; }
    const mark = await adm.rpc("crm_mark_upload_intent", { p_intent_id: row.id, p_status: "validated" });
    // The answer may have been lost AFTER the database committed, so this proves nothing about the bytes: the claim is released (which records the path durably) and the SAME ownership check
    // used everywhere decides later whether they may be removed. Never a direct removal here.
    if (mark.error) { await release(); await sweepOrphanObjects(adm, me, p.data.opportunityId); return { ok: false, message: "The upload expired. Try again." }; }
    const reg = await client.rpc("crm_register_uploaded_file", { p_intent_id: row.id });
    if (reg.error || !reg.data) {
      // The reply may have been lost AFTER the database committed: look at the durable result before touching the bytes. Only a path with no registered file is removed.
      const committed = await adm.from("crm_files").select("id").eq("storage_path", row.final_path).is("deleted_at", null).maybeSingle();
      if (committed.data?.id) fileId = String(committed.data.id);
      else if (!committed.error) { await release(); await sweepOrphanObjects(adm, me, p.data.opportunityId); return { ok: false, message: plainMessage(reg.error?.message?.replace(/^.*?:\s*/, ""), "The file could not be registered.") }; }   // a negative live lookup is not proof (a delayed transaction may still commit): the durable check decides
      else return { ok: false, message: "The file may have been added. Check the row, then try again if it is missing." };   // unknown: nothing is deleted
    } else fileId = String(reg.data);
    }
  }
  const made = await adm.rpc("crm_file_attach_cloud", { p_actor: me, p_opportunity: p.data.opportunityId, p_workspace: ws.id, p_item: item.id, p_version: p.data.versionId, p_file: fileId, p_name: item.name, p_size: item.size, p_token: token });
  if (made.error || !made.data) return { ok: false, message: plainMessage(made.error?.message?.replace(/^.*?:\s*/, ""), "The file could not be attached.") };
  // The database decides, under the row lock: the row must still be the one this screen showed. The same attach repeated succeeds without a change.
  const saved = await client.rpc("crm_file_request_save", { p_request_id: req.id, p_expected_revision: p.data.expectedRevision, p_state: "received", p_next_action: null, p_file_id: fileId });
  if (saved.error) { revalidatePath(`/sales/opportunities/${p.data.opportunityId}`); return { ok: false, message: plainMessage(saved.error.message.replace(/^\d{5}:\s*/, "")) }; }
  revalidatePath(`/sales/opportunities/${p.data.opportunityId}`);
  return { ok: true, message: `${item.name} is attached.` };
}

const ENQUIRY_CLASSIFY: Classify = () => ({ purpose: "enquiry_file", taskId: null, language: null });

async function childFolders(rt: Live, parentId: string): Promise<CloudItem[]> {
  const out: CloudItem[] = []; let cursor: string | null = null; let pages = 0;
  do { const pg = await rt.deps.port.listChildren(parentId, cursor); out.push(...pg.items.filter((i) => i.isFolder && !i.isShortcut && i.driveId === rt.deps.driveId)); cursor = pg.nextCursor; } while (cursor && ++pages < 10);
  return out;
}

/** READ ONLY: which existing folders are a task's language folder. A folder that does not exist is simply not there; nothing is ever created here. */
async function observeProjectFolders(rt: Live, ws: Workspace): Promise<Classify> {
  const map = new Map<string, { taskId: string; language: string }>();
  const work = (await childFolders(rt, ws.rootItemId)).find((f) => f.name === "Work");
  if (work) for (const tf of await childFolders(rt, work.id)) for (const lf of await childFolders(rt, tf.id)) if ((LANGS as readonly string[]).includes(lf.name)) map.set(lf.id, { taskId: tf.name, language: lf.name });
  return (item) => { const hit = item.parentId ? map.get(item.parentId) : undefined; return hit ? { purpose: "working_file", taskId: hit.taskId, language: hit.language } : null; };
}

// ---------------------------------------------------------------------------------------------------------------- one task's working folder

export type TaskFileContext = {
  ok: boolean; message?: string;
  /** The languages this task works in. One language is used and shown as such; two are kept apart. Empty when the task has no file output (hardware-only work). */
  languages: Lang[]; hasOutput: boolean; outputLabel: string | null;
  inputs: { label: string; language: "en" | "ar" | "both" }[];
  /** Whether Microsoft-managed files (direct upload, Protected copy) apply to this project: the company's cloud switch from the database. "unreadable" = the switch could not be read (never shown as off). Absent on older answers = off. */
  cloud?: "on" | "off" | "unreadable";
};

/** What the screen needs to show for ONE task: whether it has an expected output at all, which language(s), and the accepted inputs from Sales. A failed read says so; it never shows "none". */
export async function getTaskFileContext(projectId: string, taskId: string): Promise<TaskFileContext> {
  const empty = { languages: [] as Lang[], hasOutput: false, outputLabel: null, inputs: [] };
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(taskId).success) return { ok: false, message: "Missing task.", ...empty };
  try {
    const client = await db();
    const { data: t, error } = await client.from("proj_tasks").select("id, project_id, output_label").eq("id", taskId).maybeSingle();
    if (error || !t || t.project_id !== projectId) return { ok: false, message: "The task could not be loaded.", ...empty };
    const hasOutput = !!t.output_label;
    const h = await client.rpc("proj_project_handover_id", { p_project_id: projectId });
    if (h.error) return { ok: false, message: "The inputs from Sales could not be loaded.", ...empty, hasOutput, outputLabel: t.output_label };
    let inputs: TaskFileContext["inputs"] = [];
    if (h.data) {
      const r = await client.rpc("proj_handover_inputs", { p_handover_id: String(h.data), p_as_project: true });
      if (r.error) return { ok: false, message: "The inputs from Sales could not be loaded.", ...empty, hasOutput, outputLabel: t.output_label };
      inputs = ((r.data ?? []) as { label: string | null; language: "en" | "ar" | "both"; state: string; replaced_by: string | null; received_at: string | null }[])
        .filter((i) => i.state === "available" && !i.replaced_by && i.label).map((i) => ({ label: String(i.label), language: i.language }));
    }
    // The language the plan states for THIS task's requirement is authoritative. Without one, the languages of the accepted inputs decide; with no information, or both, both are offered, kept apart.
    const line = await client.from("proj_dp_lines").select("id").eq("task_id", taskId).maybeSingle();
    if (line.error) return { ok: false, message: "The task's language could not be loaded.", ...empty, hasOutput, outputLabel: t.output_label };
    let planned: Lang | null = null;
    if (line.data) {
      const ext = await client.from("proj_trk_line_ext").select("language").eq("line_id", line.data.id).maybeSingle();
      if (ext.error) return { ok: false, message: "The task's language could not be loaded.", ...empty, hasOutput, outputLabel: t.output_label };
      planned = ext.data?.language === "en" || ext.data?.language === "ar" ? ext.data.language : null;
    }
    const set = new Set<Lang>();
    for (const i of inputs) { if (i.language === "both") { set.add("en"); set.add("ar"); } else set.add(i.language); }
    const languages: Lang[] = !hasOutput ? [] : planned ? [planned] : set.size === 1 ? [[...set][0]!] : ["en", "ar"];
    return { ok: true, languages, hasOutput, outputLabel: t.output_label, inputs, cloud: await cloudFlag(client, projectId) };
  } catch { return { ok: false, message: "The task could not be loaded.", ...empty }; }
}

export type TaskFolderView = { ok: boolean; message: string; incomplete?: boolean; path?: string; webUrl?: string | null; items?: { id: string; name: string; sizeBytes: number; versionId: string | null; modifiedAt: string | null; tooLarge: boolean }[]; maxBytes?: number };

type Stop = { ok: false; message: string; off?: boolean };
type TaskOk = { client: SupabaseClient; rt: Live; ws: Workspace; scope: Scope; ctx: TaskFileContext };
async function taskGate(projectId: string, taskId: string, language: string, o: { requireCloud?: boolean } = {}): Promise<{ stop: Stop } | { ok: TaskOk }> {
  const client = await db();
  const g = await gate(client, "project", projectId, { taskId, need: "task", requireWorkspace: true });
  if ("stop" in g) return { stop: g.stop };
  const ctx = await getTaskFileContext(projectId, taskId);
  if (!ctx.ok) return { stop: { ok: false, message: ctx.message ?? "The task could not be loaded." } };
  if (!ctx.hasOutput) return { stop: { ok: false, message: "This task has no file output, so it has no working folder." } };
  if (!(ctx.languages as string[]).includes(language)) return { stop: { ok: false, message: `This task works in ${ctx.languages[0] === "ar" ? "Arabic" : "English"} only.` } };
  if (o.requireCloud) {                                                                        // the company's cloud switch is a DATABASE answer: asked before the first read of the library
    const flag = await cloudFlag(client, projectId);
    if (flag === "unreadable") return { stop: { ok: false, message: CLOUD_UNREADABLE } };
    if (flag === "off") return { stop: { ok: false, message: CLOUD_OFF, off: true } };
  }
  const moved = await verifyWorkspaceRoot(g.rt.deps, g.ws!); if (moved) return { stop: { ok: false, message: moved } };
  return { ok: { client, rt: g.rt, ws: g.ws!, scope: g.scope, ctx } };
}

/** The person's working folder for ONE task and language: its path, and the files in it right now. The folders are made here only for a task the caller may work on, in a language the task uses. */
export async function openTaskFolder(projectId: string, taskId: string, language: "en" | "ar"): Promise<TaskFolderView> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(taskId).success || !(LANGS as readonly string[]).includes(language)) return { ok: false, message: "Missing task." };
  const tg = await taskGate(projectId, taskId, language);
  if ("stop" in tg) return tg.stop;
  const { rt, ws } = tg.ok;
  try {
    const BAD_CHILD = { ok: false as const, message: "Microsoft returned a folder that is not where it was asked to be. Nothing more was created. Try again; the owner checks the setup if it repeats." };
    const work = await rt.deps.port.ensureFolder(ws.rootItemId, "Work"); if (!isValidChild(rt.deps, work, ws.rootItemId, "Work")) return BAD_CHILD;
    const tf = await rt.deps.port.ensureFolder(work.id, taskId); if (!isValidChild(rt.deps, tf, work.id, taskId)) return BAD_CHILD;
    const lf = await rt.deps.port.ensureFolder(tf.id, language); if (!isValidChild(rt.deps, lf, tf.id, language)) return BAD_CHILD;
    // Read every page the cloud returns, up to a bound; if the folder is bigger than that, say so instead of silently showing part of it.
    const listed: CloudItem[] = []; let cursor: string | null = null; let pages = 0; let incomplete = false;
    do {
      const pg = await rt.deps.port.listChildren(lf.id, cursor); listed.push(...pg.items); cursor = pg.nextCursor; pages++;
      if (cursor && (pages >= 10 || listed.length >= 300)) { incomplete = true; break; }
    } while (cursor);
    const cap = Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES);
    const items = listed.filter((i) => !i.isFolder && !i.isShortcut && i.driveId === rt.deps.driveId)
      .map((it) => ({ id: it.id, name: it.name, sizeBytes: it.size, versionId: it.versionId, modifiedAt: it.modifiedAt, tooLarge: it.size > cap }));   // versions come from the listing itself: no request per file
    const direct = await directAddressAllowed(await db(), "project", projectId, ws.id);       // FM1 job folder: a direct address only while the database holds current approved evidence (a database read, no Microsoft call); otherwise the in-app list is the route
    return { ok: true, message: "", incomplete, path: `${ws.pathKey}/Work/${taskId}/${language}`, webUrl: direct ? (lf.webUrl ?? null) : null, items, maxBytes: cap };
  } catch (e) {
    return { ok: false, message: `The folder could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Your files were not changed. Try again.` };
  }
}

export type SubmitView = { ok: boolean; message: string; state?: "verified" | "pending" | "unavailable" | "retry" | "off"; versionNo?: number;
  /** Present for a Microsoft-managed submission (company cloud switch ON): the full result (state ready/copying/refused/changed/stale/retry/off, code, buttons). The legacy `state` above is its summary. */ cloud?: CloudSubmitView };

const stable = (workspace: string, task: string, language: string, item: string, version: string) => `cloud-${sha256Hex(new TextEncoder().encode(`${workspace}|${task}|${language}|${item}|${version}`)).slice(0, 40)}`;

/**
 * Submit ONE chosen version of a working file for review. Nothing is read, stored or created until the caller, task, language, workspace and the file's exact folder are
 * confirmed. The submission has one stable identity (task + file + version), so a retry after a lost answer finds the same version and its evidence instead of making another.
 * The working file is never changed by this action.
 */
export async function submitCloudExport(input: { projectId: string; taskId: string; language: "en" | "ar"; itemId: string; versionId: string; itemCount?: number; note?: string; /** The version number the person last saw as current, so a revision cannot silently replace a newer one. */ expectedCurrent?: number | null }): Promise<SubmitView> {
  const p = z.object({ projectId: uuid, taskId: uuid, language: z.enum(LANGS), itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200), itemCount: z.number().int().min(1).max(999).optional(), note: z.string().max(2000).optional(), expectedCurrent: z.number().int().min(1).nullable().optional() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file and version to submit." };
  const tg = await taskGate(p.data.projectId, p.data.taskId, p.data.language);
  if ("stop" in tg) return { ok: false, message: tg.stop.message, state: tg.stop.off ? "off" : undefined };
  const { client, rt, ws, scope } = tg.ok;
  // Microsoft-managed (company cloud switch ON): metadata evidence, no Supabase Storage object, no byte through the server, never a silent fallback to the old path.
  const flag = await cloudFlag(client, p.data.projectId);
  if (flag === "unreadable") return { ok: false, state: "retry", message: CLOUD_UNREADABLE };
  if (flag === "on") {
    const r = await withTaskFolder(tg.ok, p.data.taskId, p.data.language, async (lf) => submitMetadataExport(await metaCtx(client, rt, scope), { taskId: p.data.taskId, language: p.data.language, workspaceId: ws.id, taskFolderId: lf, itemId: p.data.itemId, versionId: p.data.versionId, itemCount: p.data.itemCount, note: p.data.note, expectedCurrent: p.data.expectedCurrent ?? null }));
    revalidatePath(`/projects/${p.data.projectId}`); revalidatePath("/projects/work");
    return toSubmitView(r);
  }
  // Microsoft-only mode (row 102): the review snapshot of the older path is a COPY of the file into Supabase Storage, which is not allowed, and it must never be moved into a Microsoft library as unrestricted
  // evidence to get around the Project Manager rule. A Microsoft-managed company submits by the metadata path above (the exact revision, no copy, no new visibility). Anything else is refused here, before a byte is read.
  if ((await readStorageMode(admin() as never)) !== "legacy") return { ok: false, state: "unavailable", message: "Submitting for review needs Microsoft file management to be switched on for this company while files are kept in Microsoft 365. Nothing was submitted. Ask an administrator." };
  // The live adapter cannot prove the Protected folder is restricted, so a protected submission is refused HERE, before any folder, byte, claim, file or version exists.
  if (rt.deps.port.provesProtection !== true) return { ok: false, state: "unavailable", message: SUBMIT_UNAVAILABLE };
  const clientKey = stable(ws.id, p.data.taskId, p.data.language, p.data.itemId, p.data.versionId);
  const cap = Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES);
  let bytes: Uint8Array | null = null; let name = "export"; let item: CloudItem | null = null;
  try {
    item = await rt.deps.port.getItem(p.data.itemId);
    if (!item || item.isFolder || item.isShortcut) return { ok: false, message: "That file is not in the working folder any more. Check the folder and choose it again.", state: "unavailable" };
    // the exact expected folder: this workspace's Work / task / language folder. A client-sent item id outside it is refused before a single byte is read.
    const work = (await childFolders(rt, ws.rootItemId)).find((f) => f.name === "Work");
    const tf = work ? (await childFolders(rt, work.id)).find((f) => f.name === p.data.taskId) : undefined;
    const lf = tf ? (await childFolders(rt, tf.id)).find((f) => f.name === p.data.language) : undefined;
    if (!lf || item.parentId !== lf.id || item.driveId !== rt.deps.driveId) return { ok: false, message: "That file is not in this task's folder for this language, so it cannot be submitted from here.", state: "unavailable" };
    if (item.size > cap) return { ok: false, message: `This file is larger than the ${Math.round(cap / 1048576)} MB the pilot verifies. It stays in Microsoft and cannot be submitted here yet.`, state: "unavailable" };
    if (item.versionId !== p.data.versionId) return { ok: false, message: "This file changed. Select the latest version.", state: "unavailable" };
    name = item.name;
  } catch (e) { return { ok: false, message: `The file could not be checked (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was submitted.`, state: "retry" }; }

  // 1. THE DESTINATION FIRST: a known missing or unproven Protected folder is refused before a byte is read or stored, so no ordinary-looking file, version or message is left behind.
  const prot = await ensureProtectedFolder(rt, scope.ref);
  if ("error" in prot) return { ok: false, state: "unavailable", message: `${prot.error} Nothing was submitted.` };

  // 2. Read the exact chosen revision once. Its SHA-256 is the submission's durable fingerprint.
  let sha: string;
  try { bytes = await rt.deps.port.readVersion(item.id, p.data.versionId, cap); }
  catch (e) { return { ok: false, message: e instanceof CloudError && e.kind === "conflict" ? "This file changed. Select the latest version." : `The file could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was submitted.`, state: e instanceof CloudError && e.kind === "conflict" ? "unavailable" : "retry" }; }
  sha = sha256Hex(bytes);

  // 3. CLAIM the stable identity (workspace, task, language, file, revision) with that fingerprint BEFORE any side effect: a simultaneous request is told it is busy; a retry after a lost
  //    answer finds the finished version; a retry whose bytes differ is refused. Nothing is stored by anyone who does not hold the claim.
  const claim = await client.rpc("proj_pilot_submission_claim", { p_task: p.data.taskId, p_client_key: clientKey, p_workspace: ws.id, p_sha256: sha, p_item: item.id, p_version: p.data.versionId, p_language: p.data.language });
  if (claim.error) return { ok: false, message: plainMessage(claim.error.message.replace(/^.*?:\s*/, ""), "The submission was refused."), state: "unavailable" };
  const cs = (claim.data ?? {}) as { state?: string; version_id?: string };
  if (cs.state === "mismatch") return { ok: false, message: "This file changed. Select the latest version.", state: "unavailable" };
  if (cs.state === "busy") return { ok: false, message: "This file is already being submitted. Wait a moment, then check the list.", state: "retry" };
  let made: { id: string; version_no?: number } | null = null;
  if (cs.state === "done" && cs.version_id) {
    const prior = await client.from("proj_task_output_versions").select("id, version_no").eq("id", cs.version_id).maybeSingle();
    if (!prior.data) return { ok: false, message: "The earlier submission could not be read. Try again.", state: "retry" };
    made = { id: prior.data.id, version_no: prior.data.version_no };
  } else if (cs.state === "claimed") {
    const stored = await storeProjectBytes(client, p.data.projectId, name, bytes);
    if ("error" in stored) { await client.rpc("proj_pilot_submission_release", { p_task: p.data.taskId, p_client_key: clientKey }); return { ok: false, message: stored.error, state: "unavailable" }; }
    // ONE database transaction creates the version, marks it as awaiting verified evidence (with the source fingerprint) and ends the claim.
    const { data: sub, error } = await client.rpc("proj_pilot_submit_task_output", { p_task: p.data.taskId, p_file: stored.fileId, p_item_count: p.data.itemCount ?? 1, p_note: p.data.note ?? null, p_client_key: clientKey, p_expected_current: null, p_workspace: ws.id, p_sha256: sha });
    const m = (sub ?? {}) as { id?: string; version_no?: number };
    let committed: { id?: string; version_no?: number } = m;
    if (error || !m.id) {
      // A lost reply may follow a COMMITTED submission: ask the claim for the durable outcome before cleaning anything up.
      const again = await client.rpc("proj_pilot_submission_claim", { p_task: p.data.taskId, p_client_key: clientKey, p_workspace: ws.id, p_sha256: sha, p_item: item.id, p_version: p.data.versionId, p_language: p.data.language });
      const st = (again.data ?? {}) as { state?: string; version_id?: string };
      if (st.state === "done" && st.version_id) { const v = await client.from("proj_task_output_versions").select("id, version_no").eq("id", st.version_id).maybeSingle(); if (v.data) committed = { id: v.data.id, version_no: v.data.version_no }; }
      else if (again.error) return { ok: false, message: "The submission may have been recorded. Check the list, then try again.", state: "retry" };            // unknown: delete nothing
    }
    if (!committed.id) {
      await discardStored(client, stored.fileId);                                               // no unrelated visible file and no orphaned object after a refused submit
      await client.rpc("proj_pilot_submission_release", { p_task: p.data.taskId, p_client_key: clientKey });
      return { ok: false, message: error ? plainMessage(error.message.replace(/^.*?:\s*/, ""), "The submission was refused.") : "The submission was not recorded.", state: "unavailable" };
    }
    made = { id: committed.id, version_no: committed.version_no };
  } else return { ok: false, message: "The submission could not be started. Try again.", state: "retry" };

  const r = await protectExport(rt.deps, ws, { versionId: made.id, sourceItemId: p.data.itemId, sourceVersionId: p.data.versionId, expectedSha256: sha, protectedFolderId: prot.id, protectedFolderName: prot.name, maxBytes: cap });
  revalidatePath(`/projects/${p.data.projectId}`); revalidatePath("/projects/work");
  if (r.status === "verified") return { ok: true, state: "verified", versionNo: made.version_no, message: `Version ${made.version_no} submitted with a verified copy of exactly this file.` };
  if (r.status === "pending") return { ok: true, state: "pending", versionNo: made.version_no, message: `Version ${made.version_no} was submitted. The protected copy is still being made, so it cannot be approved yet. Submit again to continue.` };
  if (r.status === "off") return { ok: false, state: "off", message: "The Microsoft file integration is switched off." };
  return { ok: r.status !== "unavailable", state: r.status === "unavailable" ? "unavailable" : "retry", versionNo: made.version_no, message: `Version ${made.version_no} was submitted, but its evidence is not verified: ${r.message} It cannot be approved until it is.` };
}

/** Remove a review snapshot that never became part of a version (unreferenced, so the reference guard allows it) and its stored object. */
async function discardStored(client: SupabaseClient, fileId: string): Promise<void> {
  try {
    const { data: path } = await client.rpc("proj_remove_file", { p_file_id: fileId });
    const adm = admin();
    if (adm && typeof path === "string" && path && !(await legacyWriteRefusal(adm as never))) await adm.storage.from(BUCKET).remove([path]);   // Microsoft-only: left in place, never a Storage write
  } catch { /* best effort: the file is unreferenced and hidden once removed */ }
}

/** The project's OWN protected folder, directly under the owner-provisioned restricted area, proven restricted BEFORE anything is stored. */
async function ensureProtectedFolder(rt: Live, projectRef: string): Promise<{ id: string; name: string } | { error: string }> {
  const root = rt.deps.protectedRootId;
  if (!root) return { error: "The restricted Protected area is not set up for this library yet, so no protected copy can be made." };
  const name = safeFolderName(projectRef);
  try {
    const f = await rt.deps.port.ensureFolder(root, name);
    if (!f.isFolder || f.parentId !== root || f.name !== name) return { error: "The project's protected folder is not where it should be." };
    if ((await rt.deps.port.protectionOf(f.id)) !== "restricted") return { error: "The project's protected folder could not be proven read-only for reviewers and closed to ordinary staff edits and deletes. The owner checks its permissions." };
    return { id: f.id, name };
  } catch { return { error: "The protected folder could not be checked just now. Try again." }; }
}

const BUCKET = "proj-files";
/** The review snapshot: the exact bytes, stored through the same intent, content check and registration as any project upload. */
async function storeProjectBytes(client: SupabaseClient, projectId: string, rawName: string, bytes: Uint8Array): Promise<{ fileId: string } | { error: string }> {
  const mime = /\.pdf$/i.test(rawName) ? "application/pdf" : /\.png$/i.test(rawName) ? "image/png" : /\.jpe?g$/i.test(rawName) ? "image/jpeg" : /\.mp4$/i.test(rawName) ? "video/mp4" : "application/octet-stream";
  const metaError = validateCrmFileMeta({ name: rawName, size: bytes.length, type: mime });
  if (metaError) return { error: metaError };
  const contentError = inspectCrmFileBytes(bytes, fileExtension(rawName));
  if (contentError) return { error: contentError };
  const msRefusal = await legacyWriteRefusal(admin() as never);       // Microsoft-only mode (row 102): refused before any intent or Storage write (never reached: see submitCloudExport)
  if (msRefusal) return { error: msRefusal };
  const { data, error } = await client.rpc("proj_create_upload_intent", { p_project_id: projectId, p_original_name: rawName, p_mime_type: mime, p_size_bytes: bytes.length, p_safe_name: sanitizeCrmFileName(rawName), p_purpose: "document", p_label: `Submitted export: ${rawName}`, p_restricted: false });
  const intent = (data as { intent_id: string }[] | null)?.[0];
  if (error || !intent) return { error: plainMessage(error?.message, "The submission could not be started.") };
  const { data: rows } = await client.rpc("proj_get_upload_intent", { p_intent_id: intent.intent_id });
  const row = (rows as { id: string; final_path: string }[] | null)?.[0];
  const adm = admin();
  if (!row || !adm) return { error: "The submission could not be stored." };
  const put = await adm.storage.from(BUCKET).upload(row.final_path, bytes, { contentType: mime, upsert: false });
  if (put.error) return { error: "The file could not be stored. Nothing was submitted." };
  const mark = await adm.rpc("proj_mark_upload_intent", { p_intent_id: row.id, p_status: "validated" });
  if (mark.error) { await adm.storage.from(BUCKET).remove([row.final_path]); return { error: "The upload expired. Try again." }; }
  const reg = await client.rpc("proj_register_uploaded_file", { p_intent_id: row.id });
  if (reg.error || !reg.data) {
    // The reply may have been lost AFTER the database committed: read the durable result first. Only bytes with no registered file are removed.
    const committed = await adm.from("proj_files").select("id").eq("storage_path", row.final_path).is("deleted_at", null).maybeSingle();
    if (committed.data?.id) return { fileId: String(committed.data.id) };
    if (committed.error) return { error: "The submission may have been stored. Nothing was deleted; try again." };
    await adm.storage.from(BUCKET).remove([row.final_path]); return { error: plainMessage(reg.error?.message, "The file could not be registered.") };
  }
  return { fileId: String(reg.data) };
}

export type EvidenceView = { state: "none" | "pending" | "verified" | "changed" | "withdrawn" | "unknown"; sha256?: string; sizeBytes?: number; verifiedAt?: string; message?: string;
  /** True only for a listed person on a listed record: the cloud details and the re-check are shown to them. Otherwise only the safe historical status is shown. */ canAct?: boolean; detailsUnavailable?: boolean;
  /** "metadata" = the Protected copy was made inside Microsoft and recorded by its exact revision, eTag and size (no digest, no Supabase file); "digest" = the older byte-for-byte check. */ kind?: "digest" | "metadata" };

/**
 * What a reviewer sees about the evidence of one version. The STATUS (pending, verified, changed, withdrawn) is always read from the ordinary status function, so a protected submission
 * stays visibly protected even when the details cannot be read. No Microsoft identifier is ever returned. A failed read says "unknown", never "none".
 */
export async function getEvidenceView(versionId: string): Promise<EvidenceView> {
  if (!uuid.safeParse(versionId).success) return { state: "unknown", message: "Missing version." };
  const client = await db();
  const st = await client.rpc("proj_pilot_evidence_state", { p_version: versionId });
  if (st.error) return { state: "unknown", message: "The evidence could not be loaded." };
  const state = st.data as EvidenceView["state"];
  if (state === "none" || state === "pending") return { state };
  const c = await client.rpc("proj_protected_copy_get", { p_version: versionId });
  if (c.error) return { state, canAct: false, detailsUnavailable: true };                      // the status is kept; the details could not be read
  const j = (c.data ?? null) as Record<string, any> | null;
  if (!j) return { state, canAct: false };                                                    // not listed for this record: status only, no cloud details, no actions
  return { state, canAct: true, sha256: j.sha256, sizeBytes: j.size_bytes, verifiedAt: j.verified_at, kind: j.evidence_kind === "metadata" ? "metadata" : j.evidence_kind === "sha256" || j.evidence_kind === "digest" ? "digest" : undefined };   // an unknown kind is NOT shown as a byte comparison
}

/** Re-read the protected copy and compare it with what was recorded. A mismatch or a missing copy blocks approval (the database is told by the trusted server only). */
export async function recheckEvidence(projectId: string, versionId: string): Promise<{ ok: boolean; message: string }> {
  if (!uuid.safeParse(versionId).success || !uuid.safeParse(projectId).success) return { ok: false, message: "Missing version." };
  const client = await db();
  // The version decides the project, never the screen: the database names the project this evidence belongs to (and answers only inside the pilot) BEFORE any cloud contact.
  const own = await client.rpc("proj_protected_copy_get", { p_version: versionId });
  if (own.error) return { ok: false, message: "The evidence could not be loaded, so it was not re-checked. Nothing was changed. Try again." };
  const j = (own.data ?? null) as { project_id?: string } | null;
  if (!j) return { ok: false, message: "Microsoft is not available to you on this record, so the copy cannot be re-checked here. Nothing was changed." };
  if (j.project_id !== projectId) return { ok: false, message: "This version does not belong to this project. Nothing was read or changed." };
  const scope = await scopeOf(client, "project", projectId);
  if (!scope) return { ok: false, message: "The project could not be loaded." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { ok: false, message: rt.reason };
  const r = await verifyEvidence(rt.deps, versionId, Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES), safeFolderName(scope.ref));
  revalidatePath(`/projects/${projectId}`);
  if (r.status === "ok") return { ok: true, message: "The protected copy is still exactly what was submitted." };
  if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
  return { ok: false, message: r.message };
}

// ================================================================================================================================ Microsoft-managed Projects files
// For a company with Microsoft file management switched ON (file_cloud_enabled), SharePoint holds every byte. These actions move NO file content: the browser uploads straight to an upload session
// the server creates, Microsoft copies server-side into the Protected area, and a reviewer gets a temporary address on demand. Nothing here writes a Supabase Storage object, and no temporary address
// is ever stored, logged or put in a message. Real Microsoft behaviour is UNVERIFIED (simulated drive only).
const CLOUD_UNREADABLE = "Microsoft file management could not be checked. Nothing was changed. Try again.";
const CLOUD_OFF = "Microsoft file management is not switched on for this company yet. Files are stored in the normal way.";

/** The company's cloud switch for this project, from the database (never the cloud). A failed read is "unreadable", never off and never on. */
async function cloudFlag(client: SupabaseClient, projectId: string): Promise<"on" | "off" | "unreadable"> {
  const r = await client.rpc("file_cloud_enabled", { p_kind: "project", p_scope: projectId });
  if (r.error) return "unreadable";
  if (r.data === true) return "on";
  if (r.data === false) return "off";
  return "unreadable";   // null / missing / malformed is an unknown answer, never off
}

async function metaCtx(client: SupabaseClient, rt: Live, scope: Scope): Promise<MetaCtx> {
  const { data: auth } = await client.auth.getUser();
  return { port: rt.deps.port, driveId: rt.deps.driveId, protectedRootId: rt.deps.protectedRootId ?? null, protectedOwnerIds: rt.deps.protectedOwnerIds ?? [], appId: rt.deps.appId ?? "",
    client, admin: admin(), actorId: auth.user?.id ?? "", projectId: scope.id, projectRef: scope.ref, companyId: scope.companyId, maxPolls: rt.deps.maxPolls, pollIntervalMs: rt.deps.pollIntervalMs, nowMs: rt.deps.now ? () => rt.deps.now!().getTime() : undefined };
}

/** The task's language folder, READ ONLY (never created here). Undefined when it does not exist. */
async function findTaskFolder(rt: Live, ws: Workspace, taskId: string, language: string): Promise<CloudItem | undefined> {
  const work = (await childFolders(rt, ws.rootItemId)).find((f) => f.name === "Work");
  const tf = work ? (await childFolders(rt, work.id)).find((f) => f.name === taskId) : undefined;
  return tf ? (await childFolders(rt, tf.id)).find((f) => f.name === language) : undefined;
}
async function withTaskFolder(ok: TaskOk, taskId: string, language: string, fn: (folderId: string) => Promise<CloudSubmitView>): Promise<CloudSubmitView> {
  try {
    const lf = await findTaskFolder(ok.rt, ok.ws, taskId, language);
    if (!lf) return { ok: false, state: "refused", code: "source_missing", message: "This task's working folder is not there yet. Open the task folder first, then choose the file." };
    return await fn(lf.id);
  } catch (e) { return { ok: false, state: "retry", code: "retry", message: `The folder could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
}
function toSubmitView(r: CloudSubmitView): SubmitView {
  const state: SubmitView["state"] = r.state === "ready" ? "verified" : r.state === "copying" ? "pending" : r.state === "retry" ? "retry" : r.state === "off" ? "off" : "unavailable";
  return { ok: r.ok, state, message: r.message, versionNo: r.versionNo, cloud: r };
}

/**
 * CHECK AGAIN for a copy that was still running: never starts a copy and never creates a version. It reads the attempt, and when the copy has landed verifies it exactly (destination identity,
 * the source re-read) and registers the evidence. `outputVersionId` is the id the submit answer returned (`cloud.outputVersionId`).
 */
export async function checkCloudSubmission(input: { projectId: string; taskId: string; language: "en" | "ar"; itemId: string; versionId: string; outputVersionId: string }): Promise<SubmitView> {
  const p = z.object({ projectId: uuid, taskId: uuid, language: z.enum(LANGS), itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200), outputVersionId: uuid }).safeParse(input);
  if (!p.success) return { ok: false, message: "Missing submission." };
  const tg = await taskGate(p.data.projectId, p.data.taskId, p.data.language, { requireCloud: true });
  if ("stop" in tg) return { ok: false, message: tg.stop.message, state: tg.stop.off ? "off" : "retry" };
  const { client, rt, ws, scope } = tg.ok;
  const r = await withTaskFolder(tg.ok, p.data.taskId, p.data.language, async (lf) => checkMetadataSubmission(await metaCtx(client, rt, scope), { taskId: p.data.taskId, language: p.data.language, workspaceId: ws.id, taskFolderId: lf, itemId: p.data.itemId, versionId: p.data.versionId, outputVersionId: p.data.outputVersionId }));
  revalidatePath(`/projects/${p.data.projectId}`);
  return toSubmitView(r);
}

type CloudGate = { stop: { ok: false; message: string; off?: boolean } } | { ok: TaskOk };
/** The task gate plus the company's cloud switch (database answer, before any cloud contact). */
async function cloudTaskGate(projectId: string, taskId: string, language: string): Promise<CloudGate> {
  const tg = await taskGate(projectId, taskId, language, { requireCloud: true });
  return "stop" in tg ? { stop: tg.stop } : tg;
}

async function listFolder(rt: Live, folderId: string): Promise<{ items: CloudItem[]; complete: boolean }> {
  const items: CloudItem[] = []; let cursor: string | null = null; let pages = 0;
  do { const pg = await rt.deps.port.listChildren(folderId, cursor); items.push(...pg.items); cursor = pg.nextCursor; pages++; } while (cursor && pages < 20);
  return { items, complete: !cursor };
}

// ---------------------------------------------------------------------------------------------------------------- direct upload of a working file
export type UploadStart =
  | { ok: true; state: "ready"; message: string; /** The temporary upload address. Give it to the browser upload client only; never store, log or display it. */ address: string; expiresAt: string | null; fileName: string; /** Server time the session was created (display only). */ startedAt: string; /** The server-issued attempt (signed, scoped to you, this task folder, this name and size). Pass it back to registerTaskFileUpload; without it nothing is recorded automatically. null = automatic confirmation is not available here. */ attempt: string | null }
  | { ok: false; state: "refused" | "exists" | "off" | "retry"; code: string; message: string; /** For state "exists": a free name ("a (2).pdf") and the existing file's id to open instead. */ suggestedName?: string; existingItemId?: string };

/**
 * Step 1 of uploading a working file: validate the name and size, make sure the task's language folder exists, refuse a name that is already there, and ask Microsoft for an upload session.
 * The browser sends the bytes straight to the returned address in slices; this server never sees them.
 */
export async function startTaskFileUpload(input: { projectId: string; taskId: string; language: "en" | "ar"; fileName: string; sizeBytes: number }): Promise<UploadStart> {
  const p = z.object({ projectId: uuid, taskId: uuid, language: z.enum(LANGS), fileName: z.string().min(1).max(400), sizeBytes: z.number().int().min(1).max(MICROSOFT_MAX_UPLOAD_BYTES) }).safeParse(input);
  if (!p.success) return { ok: false, state: "refused", code: "refused", message: "Choose a file to upload (it cannot be empty)." };
  const nm = validateMicrosoftFileName(p.data.fileName);
  if (!nm.ok) return { ok: false, state: "refused", code: "file_type", message: nm.error };
  const tg = await cloudTaskGate(p.data.projectId, p.data.taskId, p.data.language);
  if ("stop" in tg) return { ok: false, state: tg.stop.off ? "off" : "retry", code: tg.stop.off ? "cloud_off" : "retry", message: tg.stop.message };
  const { client: startClient, rt, ws } = tg.ok;
  try {
    const work = await rt.deps.port.ensureFolder(ws.rootItemId, "Work"); if (!isValidChild(rt.deps, work, ws.rootItemId, "Work")) return BAD_FOLDER;
    const tf = await rt.deps.port.ensureFolder(work.id, p.data.taskId); if (!isValidChild(rt.deps, tf, work.id, p.data.taskId)) return BAD_FOLDER;
    const lf = await rt.deps.port.ensureFolder(tf.id, p.data.language); if (!isValidChild(rt.deps, lf, tf.id, p.data.language)) return BAD_FOLDER;
    const { items, complete } = await listFolder(rt, lf.id);
    if (!complete) return { ok: false, state: "retry", code: "retry", message: "This folder has too many files to check for a duplicate name. Nothing was uploaded. Ask the owner to tidy the folder." };
    const clash = items.find((i) => i.name.toLowerCase() === p.data.fileName.toLowerCase());
    if (clash) return { ok: false, state: "exists", code: "exists", message: "A file with this name is already in the folder. Upload it as a new name, or open the existing one. Nothing was replaced.", suggestedName: suggestAlternativeName(p.data.fileName, items.map((i) => i.name)), existingItemId: clash.id };
    const { data: who } = await startClient.auth.getUser(); const now = Date.now();
    // FM1: the transfer is recorded BEFORE the signed upload address exists, so it is open work from the first moment (from any window) and a start during a move is refused
    const scopeRef = { scopeKind: "project" as const, scopeId: p.data.projectId, workspaceId: ws.id };
    const tkey = transferKey(who.user?.id ?? "", `task:${p.data.projectId}:${p.data.taskId}:${p.data.language}`, p.data.fileName, p.data.sizeBytes, now);
    const tr = await beginTransfer(startClient, scopeRef, "task_file", tkey, null);
    if (!tr.ok) return { ok: false, state: "retry", code: "retry", message: tr.message };
    let s: Awaited<ReturnType<typeof rt.deps.port.createUploadSession>>;
    try { s = await rt.deps.port.createUploadSession(lf.id, p.data.fileName); } catch (e) { await closeTransfer(startClient, scopeRef, "task_file", tkey, "cancel", "start_failed"); throw e; }
    await trackTransfer(startClient, tr.ticket, s.expiresAt);                              // QA3: the session exists now: its own expiry (or "none given", which stays unresolved) replaces the reservation
    const attempt = issueUploadAttempt(taskAttempt(who.user?.id ?? "", rt.deps.driveId, p.data, lf.id), now);
    return { ok: true, state: "ready", message: "", address: s.address, expiresAt: s.expiresAt, fileName: p.data.fileName, startedAt: new Date(now).toISOString(), attempt };
  } catch (e) {
    if (e instanceof CloudError && e.kind === "conflict" && e.detail === "name_exists") return { ok: false, state: "exists", code: "exists", message: "A file with this name is already in the folder. Nothing was replaced." };
    return { ok: false, state: "retry", code: "retry", message: `The upload could not be started (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was uploaded. Try again.` };
  }
}
/** What an upload attempt is scoped to for a task file: the person, the task and language, the library, the exact folder, the name and the size. */
const taskAttempt = (actorId: string, driveId: string, p: { projectId: string; taskId: string; language: string; fileName: string; sizeBytes: number }, folderId: string): AttemptBinding =>
  ({ actorId, recordKey: `task:${p.projectId}:${p.taskId}:${p.language}`, driveId, folderId, name: p.fileName, sizeBytes: p.sizeBytes });
/** The browser gave up (cancelled, expired, refused): close the started transfer so it no longer holds completion or a move. Best effort; an abandoned one also expires on its own. */
export async function cancelTaskFileUpload(input: { projectId: string; taskId: string; language: "en" | "ar"; fileName: string; sizeBytes: number; attempt?: string }): Promise<{ ok: boolean }> {
  const p = z.object({ projectId: uuid, taskId: uuid, language: z.enum(LANGS), fileName: z.string().min(1).max(400), sizeBytes: z.number().int().min(1), attempt: z.string().max(200).optional() }).safeParse(input);
  if (!p.success) return { ok: false };
  const client = await db();
  const g = await gate(client, "project", p.data.projectId, { taskId: p.data.taskId, need: "task", requireWorkspace: true });
  if ("stop" in g || !g.ws) return { ok: false };
  const m = /^(\d{10,16})\./.exec(p.data.attempt ?? ""); if (!m) return { ok: false };
  const { data: who } = await client.auth.getUser();
  await closeTransfer(client, { scopeKind: "project", scopeId: p.data.projectId, workspaceId: g.ws.id }, "task_file", transferKey(who.user?.id ?? "", `task:${p.data.projectId}:${p.data.taskId}:${p.data.language}`, p.data.fileName, p.data.sizeBytes, Number(m[1])), "cancel", "abandoned");
  return { ok: true };
}
const BAD_FOLDER = { ok: false as const, state: "retry" as const, code: "retry", message: "Microsoft returned a folder that is not where it was asked to be. Nothing was created. Try again; the owner checks the setup if it repeats." };

export type UploadCandidate = { id: string; name: string; sizeBytes: number; versionId: string | null };
export type UploadRegistered =
  | { ok: true; state: "recorded"; message: string; fileId: string; item: { id: string; name: string; sizeBytes: number; versionId: string } }
  /** "unconfirmed": there is no completion receipt (an interrupted or lost final reply). Nothing is recorded and nothing is re-sent; `candidates` are the same-name files now in the folder, for an EXPLICIT choice (recordTaskFileSelection). */
  | { ok: false; state: "unconfirmed"; code: "unconfirmed"; message: string; candidates: UploadCandidate[] }
  | { ok: false; state: "not_found" | "refused" | "off" | "retry"; code: string; message: string };

/** Same-name files in the folder, or null when the folder could not be read completely (never an empty list in its place: an incomplete read must not suggest the file is absent). */
async function sameNameCandidates(rt: Live, folderId: string, name: string): Promise<UploadCandidate[] | null> {
  const { items, complete } = await listFolder(rt, folderId);
  if (!complete) return null;
  return items.filter((i) => !i.isFolder && !i.isShortcut && i.driveId === rt.deps.driveId && i.name === name).map((i): UploadCandidate => ({ id: i.id, name: i.name, sizeBytes: i.size, versionId: i.versionId }));
}

/** Is this recorded (kind cloud) project file already recorded by somebody else? A read as the signed-in person; a failed read is a retryable stop, never "no". */
async function recordedByOther(client: SupabaseClient, wsId: string, itemId: string, me: string): Promise<"yes" | "no" | "unknown"> {
  const r = await client.from("proj_files").select("id, uploaded_by").eq("kind", "cloud").eq("cloud_workspace_id", wsId).eq("cloud_item_id", itemId).is("deleted_at", null);
  if (r.error) return "unknown";
  return ((r.data ?? []) as { uploaded_by: string | null }[]).some((x) => x.uploaded_by && x.uploaded_by !== me) ? "yes" : "no";
}

/**
 * Step 2, after the browser finished the last slice. The browser passes the item id from Microsoft's COMPLETION RECEIPT; the server uses it only as a hint and proves the item itself (verifyUploadedItem: library,
 * the task's language folder, the exact name and size, a reported revision, created no earlier than the upload start), and refuses an item somebody else already recorded. WITHOUT a receipt nothing is
 * recorded: state "unconfirmed" with the same-name files as candidates for an explicit choice, and nothing is sent again.
 */
export async function registerTaskFileUpload(input: { projectId: string; taskId: string; language: "en" | "ar"; fileName: string; sizeBytes: number; /** The completion receipt (uploadFileToSession's result): `itemId` and the content tags of the revision that finished. */ itemId?: string; etag?: string | null; ctag?: string | null; /** `attempt` returned by startTaskFileUpload. */ attempt?: string }): Promise<UploadRegistered> {
  const p = z.object({ projectId: uuid, taskId: uuid, language: z.enum(LANGS), fileName: z.string().min(1).max(400), sizeBytes: z.number().int().min(1).max(MICROSOFT_MAX_UPLOAD_BYTES), itemId: z.string().min(1).max(200).optional(), etag: z.string().max(300).nullish(), ctag: z.string().max(300).nullish(), attempt: z.string().max(200).optional() }).safeParse(input);
  if (!p.success) return { ok: false, state: "refused", code: "refused", message: "Missing file." };
  const nm = validateMicrosoftFileName(p.data.fileName);
  if (!nm.ok) return { ok: false, state: "refused", code: "file_type", message: nm.error };
  const tg = await cloudTaskGate(p.data.projectId, p.data.taskId, p.data.language);
  if ("stop" in tg) return { ok: false, state: tg.stop.off ? "off" : "retry", code: tg.stop.off ? "cloud_off" : "retry", message: tg.stop.message };
  const { client, rt, ws } = tg.ok; const adm = admin();
  if (!adm) return { ok: false, state: "retry", code: "retry", message: "The trusted server connection is not configured. Nothing was recorded." };
  try {
    const lf = await findTaskFolder(rt, ws, p.data.taskId, p.data.language);
    if (!lf) return { ok: false, state: "not_found", code: "not_found", message: "The task's folder is not there. Nothing was recorded." };
    const { data: who } = await client.auth.getUser();
    // The attempt proves WHO started this upload, for which task folder, name and size. Without a valid one (none, another person's, altered, expired, wrong folder) nothing is recorded automatically.
    const att = p.data.itemId ? checkUploadAttempt(p.data.attempt, taskAttempt(who.user?.id ?? "", rt.deps.driveId, p.data, lf.id)) : null;
    if (!p.data.itemId || !att?.ok) {
      const { items, complete } = await listFolder(rt, lf.id);
      if (!complete) return { ok: false, state: "retry", code: "incomplete", message: "The folder could not be read completely. Nothing was recorded. Try again." };
      const candidates = items.filter((i) => !i.isFolder && !i.isShortcut && i.driveId === rt.deps.driveId && i.name === p.data.fileName).map((i): UploadCandidate => ({ id: i.id, name: i.name, sizeBytes: i.size, versionId: i.versionId }));
      return { ok: false, state: "unconfirmed", code: "unconfirmed", message: p.data.itemId ? ATTEMPT_UNPROVEN_MESSAGE : UNCONFIRMED_MESSAGE, candidates };
    }
    const v = await verifyUploadedItem(rt.deps.port, { driveId: rt.deps.driveId, folderId: lf.id, name: p.data.fileName, sizeBytes: p.data.sizeBytes, itemId: p.data.itemId, startedAt: new Date(att.startedAtMs).toISOString(), receipt: { etag: p.data.etag, ctag: p.data.ctag } });
    if (!v.ok && v.code === "unproven") { const candidates = await sameNameCandidates(rt, lf.id, p.data.fileName); return candidates ? { ok: false, state: "unconfirmed", code: "unconfirmed", message: v.message, candidates } : { ok: false, state: "retry", code: "incomplete", message: "The folder could not be read completely. Nothing was recorded. Try again." }; }
    if (!v.ok) return { ok: false, state: v.code === "not_found" ? "not_found" : v.code === "retry" ? "retry" : "refused", code: v.code, message: v.message };
    const it = v.item;
    const { data: auth } = await client.auth.getUser(); const me = auth.user?.id ?? "";
    const other = await recordedByOther(client, ws.id, it.id, me);
    if (other === "unknown") return { ok: false, state: "retry", code: "retry", message: "Whether this file was already recorded could not be checked. Nothing was recorded. Try again." };
    if (other === "yes") return { ok: false, state: "refused", code: "recorded_by_other", message: "This file was already recorded by someone else, so it was not recorded for you." };
    const rec = await adm.rpc("proj_cloud_file_record", { p_actor: me, p_workspace: ws.id, p_item: it.id, p_revision: it.versionId, p_etag: it.etag, p_name: it.name, p_size: it.size, p_mime: null, p_origin: "uploaded", p_label: null, p_ctag: it.contentTag });
    if (rec.error || !rec.data) return { ok: false, state: "refused", code: "refused", message: plainMessage(rec.error?.message?.replace(/^.*?:\s*/, ""), "The file could not be recorded.") };
    await closeTransfer(client, { scopeKind: "project", scopeId: p.data.projectId, workspaceId: ws.id }, "task_file", transferKey(me, `task:${p.data.projectId}:${p.data.taskId}:${p.data.language}`, p.data.fileName, p.data.sizeBytes, att.startedAtMs), "finish");   // the transfer is closed only when the file is recorded
    revalidatePath(`/projects/${p.data.projectId}`);
    return { ok: true, state: "recorded", message: "The file is in the task's working folder.", fileId: String(rec.data), item: { id: it.id, name: it.name, sizeBytes: it.size, versionId: it.versionId! } };
  } catch (e) { return { ok: false, state: "retry", code: "retry", message: `The folder could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was recorded. Try again.` }; }
}

/**
 * EXPLICIT selection of a file that is already in the task's language folder (for example after an "unconfirmed" upload): a fresh read by id proves it is a plain supported file directly in the folder with the
 * revision the person saw, and records exactly that revision. A changed file is refused ("changed"): choose it again from a fresh list. Previous records and evidence are untouched.
 */
export async function recordTaskFileSelection(input: { projectId: string; taskId: string; language: "en" | "ar"; itemId: string; versionId: string; /** The attempt of the upload this choice settles (closes its started transfer). */ attempt?: string }): Promise<UploadRegistered> {
  const p = z.object({ projectId: uuid, taskId: uuid, language: z.enum(LANGS), itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200), attempt: z.string().max(200).optional() }).safeParse(input);
  if (!p.success) return { ok: false, state: "refused", code: "refused", message: "Choose the file." };
  const tg = await cloudTaskGate(p.data.projectId, p.data.taskId, p.data.language);
  if ("stop" in tg) return { ok: false, state: tg.stop.off ? "off" : "retry", code: tg.stop.off ? "cloud_off" : "retry", message: tg.stop.message };
  const { client, rt, ws } = tg.ok; const adm = admin();
  if (!adm) return { ok: false, state: "retry", code: "retry", message: "The trusted server connection is not configured. Nothing was recorded." };
  try {
    const lf = await findTaskFolder(rt, ws, p.data.taskId, p.data.language);
    if (!lf) return { ok: false, state: "not_found", code: "not_found", message: "The task's folder is not there. Nothing was recorded." };
    const it = await rt.deps.port.getItem(p.data.itemId);
    if (!it || it.isFolder || it.isShortcut || it.driveId !== rt.deps.driveId || it.parentId !== lf.id) return { ok: false, state: "refused", code: "refused", message: "That item is not a file in this task's folder, so it was not recorded." };
    if (!validateMicrosoftFileName(it.name).ok) return { ok: false, state: "refused", code: "file_type", message: "That kind of file cannot be used here. Ask the owner to add this type if it is needed." };
    if (!it.versionId || !it.etag) return { ok: false, state: "retry", code: "retry", message: "Microsoft has not reported the file's revision yet. Wait a moment and try again." };
    if (it.versionId !== p.data.versionId) return { ok: false, state: "refused", code: "changed", message: "This file changed since the list was shown. Choose it again from the current list." };
    if (it.size < 1) return { ok: false, state: "refused", code: "refused", message: "This file is empty, so it was not recorded." };
    const { data: auth } = await client.auth.getUser();
    const rec = await adm.rpc("proj_cloud_file_record", { p_actor: auth.user?.id ?? "", p_workspace: ws.id, p_item: it.id, p_revision: it.versionId, p_etag: it.etag, p_name: it.name, p_size: it.size, p_mime: null, p_origin: "selected", p_label: null, p_ctag: it.contentTag });
    if (rec.error || !rec.data) return { ok: false, state: "refused", code: "refused", message: plainMessage(rec.error?.message?.replace(/^.*?:\s*/, ""), "The file could not be recorded.") };
    const am = /^(\d{10,16})\./.exec(p.data.attempt ?? "");
    if (am) await closeTransfer(client, { scopeKind: "project", scopeId: p.data.projectId, workspaceId: ws.id }, "task_file", transferKey(auth.user?.id ?? "", `task:${p.data.projectId}:${p.data.taskId}:${p.data.language}`, it.name, it.size, Number(am[1])), "finish");
    revalidatePath(`/projects/${p.data.projectId}`);
    return { ok: true, state: "recorded", message: "The file is selected.", fileId: String(rec.data), item: { id: it.id, name: it.name, sizeBytes: it.size, versionId: it.versionId } };
  } catch (e) { return { ok: false, state: "retry", code: "retry", message: `The file could not be checked (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was recorded. Try again.` }; }
}

// ---------------------------------------------------------------------------------------------------------------- the working files with their submission state
export type TaskWorkingFile = { id: string; name: string; sizeBytes: number; versionId: string | null; modifiedAt: string | null;
  /** The recorded database file of this exact revision, when there is one. */ fileId: string | null;
  /** A submission of THIS exact revision, if any. Submit is not offered again for it (use Check again if its copy is running). */ submitted: { outputVersionId: string; versionNo: number; status: string } | null;
  /** How many earlier revisions of this file were submitted (a revised submission is a new version). */ earlierSubmissions: number };
export type TaskWorkingFiles = { ok: boolean; message: string; incomplete?: boolean; path?: string; webUrl?: string | null; files?: TaskWorkingFile[];
  /** True when the submission flags could not be read: the files are listed but "already submitted" is NOT known (never shown as "not submitted"). */ flagsUnavailable?: boolean; /** The task-wide latest version number (any language); null = the task has NO version (a real zero). */ latestVersionNo?: number | null; /** True when the latest version could not be read: it is NOT zero and NOT unknown-as-none; do not offer a revised submission. */ latestUnknown?: boolean };

/** The files in a task's working folder (the existing listing) with whether each revision was already submitted. A failed flag read says so; it never claims "not submitted". */
export async function listTaskWorkingFiles(projectId: string, taskId: string, language: "en" | "ar"): Promise<TaskWorkingFiles> {
  const base = await openTaskFolder(projectId, taskId, language);
  if (!base.ok) return { ok: false, message: base.message };
  const items = base.items ?? [];
  const bare = (): TaskWorkingFile[] => items.map((i) => ({ id: i.id, name: i.name, sizeBytes: i.sizeBytes, versionId: i.versionId, modifiedAt: i.modifiedAt, fileId: null, submitted: null, earlierSubmissions: 0 }));
  try {
    const client = await db();
    const flag = await cloudFlag(client, projectId);
    if (flag === "unreadable") throw new Error("flag");
    if (flag === "off") return { ok: true, message: "", incomplete: base.incomplete, path: base.path, webUrl: base.webUrl, files: bare() };
    const ids = items.map((i) => i.id);
    const rows = ids.length ? await client.from("proj_files").select("id, cloud_item_id, cloud_revision").eq("project_id", projectId).eq("kind", "cloud").is("deleted_at", null).in("cloud_item_id", ids) : { data: [], error: null };
    if (rows.error) throw new Error("files");
    const fileRows = (rows.data ?? []) as { id: string; cloud_item_id: string; cloud_revision: string }[];
    const vers = fileRows.length ? await client.from("proj_task_output_versions").select("id, file_id, version_no, status").eq("task_id", taskId).in("file_id", fileRows.map((r) => r.id)) : { data: [], error: null };
    if (vers.error) throw new Error("versions");
    const byFile = new Map(((vers.data ?? []) as { id: string; file_id: string; version_no: number; status: string }[]).map((v) => [v.file_id, v]));
    const files = items.map((i): TaskWorkingFile => {
      const mine = fileRows.filter((r) => r.cloud_item_id === i.id);
      const cur = mine.find((r) => r.cloud_revision === i.versionId);
      const sub = cur ? byFile.get(cur.id) : undefined;
      return { id: i.id, name: i.name, sizeBytes: i.sizeBytes, versionId: i.versionId, modifiedAt: i.modifiedAt, fileId: cur?.id ?? null,
        submitted: sub ? { outputVersionId: sub.id, versionNo: Number(sub.version_no), status: sub.status } : null,
        earlierSubmissions: mine.filter((r) => r !== cur && byFile.has(r.id)).length };
    });
    // The task's ACTUAL latest version across every language and file (database), not the latest among the files listed here: an empty folder or the other language still has the real number.
    const lat = await client.rpc("proj_task_latest_output", { p_task: taskId });
    const l = (lat.data ?? null) as { version_count?: number; latest_version_no?: number | null } | null;
    if (lat.error || !l || typeof l.version_count !== "number") return { ok: true, message: "The task's latest version could not be loaded, so a revised submission is not offered until it can.", incomplete: base.incomplete, path: base.path, webUrl: base.webUrl, files, latestUnknown: true };
    return { ok: true, message: "", incomplete: base.incomplete, path: base.path, webUrl: base.webUrl, files, latestVersionNo: l.version_count === 0 ? null : Number(l.latest_version_no) };
  } catch { return { ok: true, message: "The submission state of these files could not be loaded.", incomplete: base.incomplete, path: base.path, webUrl: base.webUrl, files: bare(), flagsUnavailable: true }; }
}

export type TaskSubmissionRow = { outputVersionId: string; versionNo: number; status: string; submittedAt: string; fileName: string | null; note: string | null; language: string | null; evidenceKind: "digest" | "metadata" | null;
  /** The permission listing could not show every grant when this was submitted; it relied on the owner's verification (durable, recorded with the submission). */ visibilityIncomplete: boolean;
  evidence: EvidenceView["state"]; copy: { state: string; canSubmitAgain: boolean; secondsLeft: number | null } | null };

/** Earlier submissions (versions) of one task with their evidence and copy state: THREE database reads in all (versions, file names, ONE batch summary), however many versions (up to 50). A failed read says so, never "none". */
export async function listTaskSubmissions(projectId: string, taskId: string): Promise<{ ok: boolean; message: string; versions?: TaskSubmissionRow[] }> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(taskId).success) return { ok: false, message: "Missing task." };
  try {
    const client = await db();
    const v = await client.from("proj_task_output_versions").select("id, version_no, status, attached_at, file_id, note").eq("project_id", projectId).eq("task_id", taskId).order("version_no", { ascending: false }).limit(50);
    if (v.error) return { ok: false, message: "The earlier submissions could not be loaded." };
    const rows = (v.data ?? []) as { id: string; version_no: number; status: string; attached_at: string; file_id: string; note: string | null }[];
    const names = rows.length ? await client.from("proj_files").select("id, original_name").in("id", rows.map((r) => r.file_id)) : { data: [], error: null };
    const nameOf = new Map(((names.data ?? []) as { id: string; original_name: string }[]).map((n) => [n.id, n.original_name]));
    type Sum = { version_id: string; error?: string; evidence_state?: string; attempt?: { state?: string; can_start_new?: boolean; seconds_left?: number | null } | null; evidence_kind?: string | null; language?: string | null; visibility_incomplete?: boolean };
    let sums: Map<string, Sum> | null = null;
    if (rows.length) {
      const b = await client.rpc("proj_output_versions_summary", { p_versions: rows.map((r) => r.id) });
      if (!b.error && Array.isArray(b.data)) sums = new Map((b.data as Sum[]).map((x) => [x.version_id, x]));
    }
    const out: TaskSubmissionRow[] = rows.map((r) => {
      const x = sums?.get(r.id); const bad = !x || !!x.error;
      const c = bad ? null : x!.attempt ?? null;
      return { outputVersionId: r.id, versionNo: Number(r.version_no), status: r.status, submittedAt: r.attached_at, fileName: nameOf.get(r.file_id) ?? null, note: r.note, language: bad ? null : x!.language ?? null,
        evidenceKind: bad ? null : x!.evidence_kind === "metadata" ? "metadata" : x!.evidence_kind === "sha256" || x!.evidence_kind === "digest" ? "digest" : null, visibilityIncomplete: !bad && x!.visibility_incomplete === true,
        evidence: bad ? "unknown" : (x!.evidence_state as EvidenceView["state"]), copy: c && c.state ? { state: String(c.state), canSubmitAgain: c.can_start_new === true, secondsLeft: c.seconds_left ?? null } : null };
    });
    return { ok: true, message: "", versions: out };
  } catch { return { ok: false, message: "The earlier submissions could not be loaded." }; }
}

// ---------------------------------------------------------------------------------------------------------------- on-demand open / download addresses
export type FileAddress = { ok: true; address: string; expiresAt: string | null; name: string; sizeBytes: number | null; /** Shown with the address: it is temporary but cannot be recalled. */ notice: string } | { ok: false; state: "refused" | "off" | "retry" | "changed"; message: string };

async function projectRuntime(client: SupabaseClient, projectId: string): Promise<{ rt: Live; scope: Scope; ws: Workspace } | { stop: Extract<FileAddress, { ok: false }> }> {
  const scope = await scopeOf(client, "project", projectId);
  if (!scope) return { stop: { ok: false, state: "refused", message: "The project could not be loaded." } };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { stop: { ok: false, state: "off", message: rt.reason } };
  try {
    if (!(await rt.deps.store.isEnabled())) return { stop: { ok: false, state: "off", message: "The Microsoft file integration is not switched on for you on this record." } };
    const flag = await cloudFlag(client, projectId);
    if (flag === "unreadable") return { stop: { ok: false, state: "retry", message: CLOUD_UNREADABLE } };
    if (flag === "off") return { stop: { ok: false, state: "off", message: CLOUD_OFF } };
    const ws = await rt.deps.store.getWorkspace("project", projectId);
    if (!ws) return { stop: { ok: false, state: "refused", message: "There is no working folder for this project." } };
    return { rt, scope, ws };
  } catch (e) { return { stop: { ok: false, state: "retry", message: e instanceof IncompatibleScope || e instanceof PermissionUnreadable ? plainMessage(e.message) : "Microsoft availability could not be checked. Nothing was changed. Try again." } }; }
}

/**
 * A temporary address to open or download a recorded working file (a project file of kind cloud), issued NOW for the signed-in person after the database confirms they may open it
 * (`proj_cloud_file_open`, rechecked at every open). The address is returned to the browser only: never stored, logged or put in a message. No byte passes through this server.
 */
export async function getCloudFileAddress(projectId: string, fileId: string): Promise<FileAddress> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(fileId).success) return { ok: false, state: "refused", message: "Missing file." };
  const client = await db();
  const o = await client.rpc("proj_cloud_file_open", { p_file: fileId });
  if (o.error) return { ok: false, state: "refused", message: "You cannot open this file, or Microsoft file management is not switched on for it." };
  const f = (o.data ?? {}) as { project_id?: string; name?: string; size?: number | null; drive_ref?: string; item_id?: string; revision?: string };
  if (f.project_id !== projectId || !f.item_id || !f.revision) return { ok: false, state: "refused", message: "This file does not belong to this project." };
  const g = await projectRuntime(client, projectId); if ("stop" in g) return g.stop;
  if (f.drive_ref !== g.rt.deps.driveId) return { ok: false, state: "refused", message: "This file belongs to a different Microsoft library than the one configured, so it is not opened." };
  const inFolder = async (it: CloudItem) => {
    const moved = await verifyWorkspaceRoot(g.rt.deps, g.ws);                                // the workspace is still where it was prepared, inside Working and apart from Protected
    if (moved) return moved;
    return (await isUnderRoot(g.rt.deps, it, g.ws.rootItemId)) ? null : "The file is no longer in the project's working folder, so it was not opened.";
  };
  // WHICH version opens is decided here, on the server, from how the file is used (workingPolicy.ts). An ordinary working file opens the latest saved content of the same authorised item. A submission source without a
  // snapshot, a snapshot, a Protected copy, completion evidence, a received client input, a Tracker attachment or a plan picture keeps its exact recorded revision, and so does anything that could not be classified.
  const policy = await projectFilePolicy(admin() as unknown as PolicyReader | null, fileId);
  if (policy.use === "latest") {
    const l = await openLatestSavedContent(g.rt.deps.port, g.rt.deps.driveId, { itemId: f.item_id, revision: f.revision }, inFolder);
    if (!l.ok) return { ok: false, state: l.state === "missing" || l.state === "denied" ? "refused" : l.state, message: l.message };
    return { ok: true, address: l.address, expiresAt: l.expiresAt, name: l.item.name, sizeBytes: l.item.size, notice: l.newerThanRecorded ? `${TEMP_ADDRESS_NOTICE} This is the latest saved version of the file in Microsoft.` : TEMP_ADDRESS_NOTICE };
  }
  const o2 = await openRecordedRevision(g.rt.deps.port, g.rt.deps.driveId, { itemId: f.item_id, revision: f.revision, etag: null, ctag: null, size: f.size ?? null }, inFolder);
  if (!o2.ok) return { ok: false, state: o2.state === "refused" ? "refused" : o2.state, message: o2.message };
  return { ok: true, address: o2.address, expiresAt: o2.expiresAt, name: o2.item.name, sizeBytes: o2.item.size, notice: TEMP_ADDRESS_NOTICE };
}

/**
 * A temporary address for a reviewer to open the PROTECTED COPY of a submitted version through Enginious OS (never a SharePoint link). The database decides who may see the evidence
 * (`proj_protected_copy_get`: pilot-listed and able to view the project); the copy is re-read by its recorded item id and must still be exactly the recorded revision, eTag and size.
 */
export async function getSubmittedCopyAddress(projectId: string, outputVersionId: string): Promise<FileAddress> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(outputVersionId).success) return { ok: false, state: "refused", message: "Missing version." };
  const client = await db();
  const own = await client.rpc("proj_protected_copy_get", { p_version: outputVersionId });
  if (own.error) return { ok: false, state: "retry", message: "The evidence could not be loaded. Nothing was opened. Try again." };
  const c = (own.data ?? null) as { project_id?: string; evidence_kind?: string; state?: string; protected_item_id?: string; protected_version_id?: string; protected_etag?: string; protected_ctag?: string | null; size_bytes?: number } | null;
  if (!c) return { ok: false, state: "refused", message: "Microsoft is not available to you on this record, so the copy cannot be opened here." };
  if (c.project_id !== projectId) return { ok: false, state: "refused", message: "This version does not belong to this project." };
  if (c.evidence_kind !== "metadata" || c.state !== "verified" || !c.protected_item_id || !c.protected_version_id) return { ok: false, state: "refused", message: "This copy is not available to open here." };
  const g = await projectRuntime(client, projectId); if ("stop" in g) return g.stop;
  const root = g.rt.deps.protectedRootId;
  const adm = admin();
  const o2 = await openRecordedRevision(g.rt.deps.port, g.rt.deps.driveId, { itemId: c.protected_item_id, revision: c.protected_version_id, etag: c.protected_etag ?? null, ctag: c.protected_ctag ?? null, size: Number(c.size_bytes) },
    async (it) => {
      // Open and download use the SAME placement rule as registration and approval: copy -> the attempt folder the database recorded -> THIS project's Protected folder -> the configured Protected root (+ drive, identity, permissions).
      try { const bad = await verifyRoots(g.rt.deps); if (bad) return bad; } catch { return "The Microsoft folders could not be checked just now, so the copy was not opened. Try again."; }
      const place = await verifyProtectedPlacement({ port: g.rt.deps.port, driveId: g.rt.deps.driveId, protectedRootId: root ?? null, projectFolderName: safeFolderName(g.scope.ref), recorded: await readRecordedFolder(adm, outputVersionId),
        permissions: { ownerIds: g.rt.deps.protectedOwnerIds ?? [], appId: g.rt.deps.appId ?? "" } }, it);
      return place.ok ? null : place.message.replace(/so it was not used\./, "so it was not opened.").replace(/so the copy was not used\./, "so it was not opened.");
    });
  if (!o2.ok) return { ok: false, state: o2.state === "changed" ? "changed" : o2.state, message: o2.state === "changed" ? "The protected copy is no longer exactly what was recorded, so it was not opened." : o2.message };
  return { ok: true, address: o2.address, expiresAt: o2.expiresAt, name: o2.item.name, sizeBytes: o2.item.size, notice: TEMP_ADDRESS_NOTICE };
}


// ---------------------------------------------------------------------------------------------------------------- files for a colleague who has the project's FILES only (D4)
export type ProjectFolderFile = { id: string; name: string; sizeBytes: number; versionId: string; recorded: boolean };
/** READ ONLY, on demand: the files in the project's working folder right now, each marked when it is already in the project's file list. Nothing is created. Needs read authority on the project's files. */
export async function listProjectFolderFiles(projectId: string): Promise<{ ok: boolean; message: string; files?: ProjectFolderFile[]; incomplete?: boolean }> {
  if (!uuid.safeParse(projectId).success) return { ok: false, message: "Missing project." };
  const client = await db();
  const g = await gate(client, "project", projectId, { need: "read", requireWorkspace: true });
  if ("stop" in g) return g.stop;
  const ws = g.ws!;
  const moved = await verifyWorkspaceRoot(g.rt.deps, ws); if (moved) return { ok: false, message: moved };
  try {
    const found: CloudItem[] = []; const queue: { id: string; depth: number }[] = [{ id: ws.rootItemId, depth: 0 }]; let pages = 0; let incomplete = false;
    while (queue.length && !incomplete) {
      const { id, depth } = queue.shift()!; let cursor: string | null = null;
      do {
        if (pages++ >= 10) { incomplete = true; break; }
        const pg = await g.rt.deps.port.listChildren(id, cursor);
        for (const it of pg.items) { if (it.isShortcut || it.driveId !== ws.driveRef) continue; if (it.isFolder) { if (depth < 2) queue.push({ id: it.id, depth: depth + 1 }); else incomplete = true; } else found.push(it); }
        cursor = pg.nextCursor;
      } while (cursor);
    }
    const usable = found.filter((i) => ATTACH_EXT.test(i.name) && i.versionId && i.size > 0).slice(0, 100);
    const rows = usable.length ? await client.from("proj_files").select("cloud_item_id, cloud_revision").eq("project_id", projectId).eq("kind", "cloud").is("deleted_at", null).in("cloud_item_id", usable.map((i) => i.id)) : { data: [], error: null };
    const have = rows.error ? null : new Set(((rows.data ?? []) as { cloud_item_id: string; cloud_revision: string }[]).map((r) => `${r.cloud_item_id}|${r.cloud_revision}`));
    return { ok: true, message: have ? "" : "Which of these are already in the project's list could not be read.", incomplete,
      files: usable.map((i) => ({ id: i.id, name: i.name, sizeBytes: i.size, versionId: i.versionId!, recorded: have ? have.has(`${i.id}|${i.versionId}`) : false })) };
  } catch (e) { return { ok: false, message: `The folder could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
}

/**
 * Adds ONE file of the project's working folder to the project's file list, as the exact revision the person saw. The database decides who may add (`proj_cloud_file_record`: a team member, or an active file
 * colleague while the project is open). A changed file is refused: choose it again from a fresh list. A completed project takes no new file.
 */
export async function recordProjectFile(input: { projectId: string; itemId: string; versionId: string }): Promise<{ ok: boolean; message: string; fileId?: string }> {
  const p = z.object({ projectId: uuid, itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200) }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file." };
  const client = await db();
  const g = await gate(client, "project", p.data.projectId, { need: "read", requireWorkspace: true });
  if ("stop" in g) return g.stop;
  const ws = g.ws!; const adm = admin();
  if (!adm) return { ok: false, message: "The trusted server connection is not configured. Nothing was recorded." };
  const moved = await verifyWorkspaceRoot(g.rt.deps, ws); if (moved) return { ok: false, message: moved };
  try {
    const it = await g.rt.deps.port.getItem(p.data.itemId);
    if (!it || it.isFolder || it.isShortcut || it.driveId !== ws.driveRef || !(await isUnderRoot(g.rt.deps, it, ws.rootItemId))) return { ok: false, message: "That item is not a file in this project's working folder, so it was not recorded." };
    if (!validateMicrosoftFileName(it.name).ok) return { ok: false, message: "That kind of file cannot be used here. Ask the owner to add this type if it is needed." };
    if (!it.versionId || !it.etag) return { ok: false, message: "Microsoft has not reported the file's revision yet. Wait a moment and try again." };
    if (it.versionId !== p.data.versionId) return { ok: false, message: "This file changed since the list was shown. Choose it again from the current list." };
    if (it.size < 1) return { ok: false, message: "This file is empty, so it was not recorded." };
    const { data: auth } = await client.auth.getUser();
    const rec = await adm.rpc("proj_cloud_file_record", { p_actor: auth.user?.id ?? "", p_workspace: ws.id, p_item: it.id, p_revision: it.versionId, p_etag: it.etag, p_name: it.name, p_size: it.size, p_mime: null, p_origin: "selected", p_label: null, p_ctag: it.contentTag });
    if (rec.error || !rec.data) return { ok: false, message: plainMessage(rec.error?.message?.replace(/^.*?:\s*/, ""), "The file could not be recorded.") };
    revalidatePath(`/projects/${p.data.projectId}`); revalidatePath("/");
    return { ok: true, message: "The file is added.", fileId: String(rec.data) };
  } catch (e) { return { ok: false, message: `The file could not be checked (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was recorded. Try again.` }; }
}
