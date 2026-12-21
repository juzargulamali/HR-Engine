"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fileExtension, inspectCrmFileBytes, sanitizeCrmFileName, validateCrmFileMeta, CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { db, adminClient as admin, scopeOf, runtimeFor, type Scope } from "@/lib/m365/context";
import type { Runtime } from "@/lib/m365/runtime";
import { IncompatibleScope, PermissionUnreadable } from "@/lib/m365/store";
import { checkNow, ensureWorkspace, isUnderRoot, isValidChild, protectExport, verifyEvidence, verifyWorkspaceRoot, type Classify, type Workspace } from "@/lib/m365/service";
import { sha256Hex } from "@/lib/m365/hash";
import { CloudError, SUBMIT_UNAVAILABLE, type CloudItem } from "@/lib/m365/types";
import { safeFolderName } from "@/lib/m365/approval";
import { sweepOrphanObjects } from "@/lib/m365/orphans";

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
  } catch (e) { return { stop: { ok: false, message: e instanceof PermissionUnreadable ? e.message : "Microsoft availability could not be checked. Nothing was changed. Try again." } }; }
  const rank = { read: 1, task: 2, provision: 3 } as const;
  if (!authority || rank[authority] < rank[o.need]) return { stop: { ok: false, message: o.need === "provision" ? "Only the person who manages this can prepare its working folder." : "You do not have access to this working folder." } };
  let ws: Workspace | null = null;
  try { ws = await rt.deps.store.getWorkspace(kind, scopeId); }
  catch (e) { return { stop: { ok: false, message: e instanceof IncompatibleScope ? e.message : "The working folder could not be read. Nothing was changed." } }; }
  if (o.requireWorkspace && !ws) return { stop: { ok: false, message: "There is no working folder yet. The person who manages this prepares it first." } };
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
    return { mode: "failed", message: e instanceof IncompatibleScope || e instanceof PermissionUnreadable ? e.message : "The working folder could not be loaded. Nothing was changed." };
  }
}

/** Prepare the working folder of an enquiry or project (idempotent). Only the person who manages it; the database is asked BEFORE any folder is created. */
export async function openWorkspace(kind: "enquiry" | "project", scopeId: string): Promise<{ ok: boolean; message: string; path?: string }> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const g = await gate(await db(), kind, scopeId, { need: "provision", requireWorkspace: false });
  if ("stop" in g) return g.stop;
  const r = await ensureWorkspace(g.rt.deps, kind, scopeId, g.scope.segments);
  if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
  if (r.status === "retry") return { ok: false, message: `The working folder could not be prepared (${r.message}). Try again in a moment.` };
  if (r.status === "unavailable") return { ok: false, message: `${r.message}` };
  revalidatePath(kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`);
  return { ok: true, message: r.created ? "The working folder is ready." : "The working folder was already there.", path: r.workspace.pathKey };
}

export type CheckView = { ok: boolean; message: string; observedAt?: string; matched?: string[]; unmatched?: string[]; missing?: string[]; incomplete?: boolean };

/**
 * "Check now": an optional refresh of what the CLOUD shows inside this workspace. It only LOOKS: it never creates a folder, and it makes no token or network call unless both
 * switches are on, the caller may use this workspace, and the recorded workspace is the configured one.
 */
export async function checkWorkspaceNow(kind: "enquiry" | "project", scopeId: string): Promise<CheckView> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const g = await gate(await db(), kind, scopeId, { need: "read", requireWorkspace: true });
  if ("stop" in g) return g.stop;
  const ws = g.ws!;
  const moved = await verifyWorkspaceRoot(g.rt.deps, ws); if (moved) return { ok: false, message: moved };
  try {
    const classify = kind === "enquiry" ? ENQUIRY_CLASSIFY : await observeProjectFolders(g.rt, ws);
    const r = await checkNow(g.rt.deps, ws, classify);
    if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
    if (r.status === "retry") return { ok: false, message: `The folder could not be checked (${r.message}). Nothing was changed. Try again.` };
    revalidatePath(kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`);
    return { ok: true, message: r.incomplete ? "Checked part of the folder; it is large, so the rest was not read." : "Checked.", observedAt: r.observedAt, matched: r.matched, unmatched: r.unmatched, missing: r.missing, incomplete: r.incomplete };
  } catch (e) { return { ok: false, message: `The folder could not be checked (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
}

/** The real Microsoft folder of a scope, for the person to open under their OWN sign-in. Looked up on demand (a click), never on page load; read-only (no folder is made). */
export async function openWorkspaceFolder(kind: "enquiry" | "project", scopeId: string): Promise<{ ok: boolean; message: string; webUrl?: string | null }> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const g = await gate(await db(), kind, scopeId, { need: "read", requireWorkspace: true });
  if ("stop" in g) return g.stop;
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
  if (claim.error) return { ok: false, message: claim.error.message.replace(/^.*?:\s*/, "") || "The file could not be attached." };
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
    const intentRes = await client.rpc("crm_create_upload_intent", { p_opportunity_id: p.data.opportunityId, p_original_name: item.name, p_mime_type: mime, p_size_bytes: bytes.length, p_safe_name: sanitizeCrmFileName(item.name), p_purpose: purpose, p_label: req.label });
    const intent = (intentRes.data as { intent_id: string }[] | null)?.[0];
    if (intentRes.error || !intent) { await release(); return { ok: false, message: (intentRes.error?.message ?? "The file could not be attached.").replace(/^.*?:\s*/, "") }; }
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
      else if (!committed.error) { await release(); await sweepOrphanObjects(adm, me, p.data.opportunityId); return { ok: false, message: (reg.error?.message ?? "The file could not be registered.").replace(/^.*?:\s*/, "") }; }   // a negative live lookup is not proof (a delayed transaction may still commit): the durable check decides
      else return { ok: false, message: "The file may have been added. Check the row, then try again if it is missing." };   // unknown: nothing is deleted
    } else fileId = String(reg.data);
  }
  const made = await adm.rpc("crm_file_attach_cloud", { p_actor: me, p_opportunity: p.data.opportunityId, p_workspace: ws.id, p_item: item.id, p_version: p.data.versionId, p_file: fileId, p_name: item.name, p_size: item.size, p_token: token });
  if (made.error || !made.data) return { ok: false, message: (made.error?.message ?? "The file could not be attached.").replace(/^.*?:\s*/, "") };
  // The database decides, under the row lock: the row must still be the one this screen showed. The same attach repeated succeeds without a change.
  const saved = await client.rpc("crm_file_request_save", { p_request_id: req.id, p_expected_revision: p.data.expectedRevision, p_state: "received", p_next_action: null, p_file_id: fileId });
  if (saved.error) { revalidatePath(`/sales/opportunities/${p.data.opportunityId}`); return { ok: false, message: saved.error.message.replace(/^\d{5}:\s*/, "") }; }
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
    return { ok: true, languages, hasOutput, outputLabel: t.output_label, inputs };
  } catch { return { ok: false, message: "The task could not be loaded.", ...empty }; }
}

export type TaskFolderView = { ok: boolean; message: string; incomplete?: boolean; path?: string; webUrl?: string | null; items?: { id: string; name: string; sizeBytes: number; versionId: string | null; modifiedAt: string | null; tooLarge: boolean }[]; maxBytes?: number };

type Stop = { ok: false; message: string; off?: boolean };
type TaskOk = { client: SupabaseClient; rt: Live; ws: Workspace; scope: Scope; ctx: TaskFileContext };
async function taskGate(projectId: string, taskId: string, language: string): Promise<{ stop: Stop } | { ok: TaskOk }> {
  const client = await db();
  const g = await gate(client, "project", projectId, { taskId, need: "task", requireWorkspace: true });
  if ("stop" in g) return { stop: g.stop };
  const ctx = await getTaskFileContext(projectId, taskId);
  if (!ctx.ok) return { stop: { ok: false, message: ctx.message ?? "The task could not be loaded." } };
  if (!ctx.hasOutput) return { stop: { ok: false, message: "This task has no file output, so it has no working folder." } };
  if (!(ctx.languages as string[]).includes(language)) return { stop: { ok: false, message: `This task works in ${ctx.languages[0] === "ar" ? "Arabic" : "English"} only.` } };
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
    return { ok: true, message: "", incomplete, path: `${ws.pathKey}/Work/${taskId}/${language}`, webUrl: lf.webUrl ?? null, items, maxBytes: cap };
  } catch (e) {
    return { ok: false, message: `The folder could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Your files were not changed. Try again.` };
  }
}

export type SubmitView = { ok: boolean; message: string; state?: "verified" | "pending" | "unavailable" | "retry" | "off"; versionNo?: number };

const stable = (workspace: string, task: string, language: string, item: string, version: string) => `cloud-${sha256Hex(new TextEncoder().encode(`${workspace}|${task}|${language}|${item}|${version}`)).slice(0, 40)}`;

/**
 * Submit ONE chosen version of a working file for review. Nothing is read, stored or created until the caller, task, language, workspace and the file's exact folder are
 * confirmed. The submission has one stable identity (task + file + version), so a retry after a lost answer finds the same version and its evidence instead of making another.
 * The working file is never changed by this action.
 */
export async function submitCloudExport(input: { projectId: string; taskId: string; language: "en" | "ar"; itemId: string; versionId: string; itemCount?: number; note?: string }): Promise<SubmitView> {
  const p = z.object({ projectId: uuid, taskId: uuid, language: z.enum(LANGS), itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200), itemCount: z.number().int().min(1).max(999).optional(), note: z.string().max(2000).optional() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file and version to submit." };
  const tg = await taskGate(p.data.projectId, p.data.taskId, p.data.language);
  if ("stop" in tg) return { ok: false, message: tg.stop.message, state: tg.stop.off ? "off" : undefined };
  const { client, rt, ws, scope } = tg.ok;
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
  if (claim.error) return { ok: false, message: claim.error.message.replace(/^.*?:\s*/, "") || "The submission was refused.", state: "unavailable" };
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
      return { ok: false, message: error ? error.message.replace(/^.*?:\s*/, "") || "The submission was refused." : "The submission was not recorded.", state: "unavailable" };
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
    if (adm && typeof path === "string" && path) await adm.storage.from(BUCKET).remove([path]);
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
  const { data, error } = await client.rpc("proj_create_upload_intent", { p_project_id: projectId, p_original_name: rawName, p_mime_type: mime, p_size_bytes: bytes.length, p_safe_name: sanitizeCrmFileName(rawName), p_purpose: "document", p_label: `Submitted export: ${rawName}`, p_restricted: false });
  const intent = (data as { intent_id: string }[] | null)?.[0];
  if (error || !intent) return { error: error?.message ?? "The submission could not be started." };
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
    await adm.storage.from(BUCKET).remove([row.final_path]); return { error: reg.error?.message ?? "The file could not be registered." };
  }
  return { fileId: String(reg.data) };
}

export type EvidenceView = { state: "none" | "pending" | "verified" | "changed" | "withdrawn" | "unknown"; sha256?: string; sizeBytes?: number; verifiedAt?: string; message?: string;
  /** True only for a listed person on a listed record: the cloud details and the re-check are shown to them. Otherwise only the safe historical status is shown. */ canAct?: boolean; detailsUnavailable?: boolean };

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
  return { state, canAct: true, sha256: j.sha256, sizeBytes: j.size_bytes, verifiedAt: j.verified_at };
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
