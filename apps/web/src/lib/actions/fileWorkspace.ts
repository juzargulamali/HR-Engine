"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fileExtension, inspectCrmFileBytes, sanitizeCrmFileName, validateCrmFileMeta, CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { db, adminClient as admin, scopeOf, runtimeFor, type Scope } from "@/lib/m365/context";
import type { Runtime } from "@/lib/m365/runtime";
import { IncompatibleScope } from "@/lib/m365/store";
import { checkNow, ensureWorkspace, protectExport, verifyEvidence, type Classify, type Workspace } from "@/lib/m365/service";
import { sha256Hex } from "@/lib/m365/hash";
import { CloudError, type CloudItem } from "@/lib/m365/types";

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
  | { mode: "ready"; label: string; test: boolean; path: string; observed: null; lastChecked: string | null; canOpen: boolean };

type Gate = { stop: { ok: false; message: string; off?: boolean } } | { rt: Live; ws: Workspace | null; authority: "provision" | "task" | "read"; scope: Scope };

async function gate(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string, o: { taskId?: string; need: "read" | "task" | "provision"; requireWorkspace: boolean }): Promise<Gate> {
  const scope = await scopeOf(client, kind, scopeId);
  if (!scope) return { stop: { ok: false, message: "The record could not be loaded." } };
  const rt = await runtimeFor(client, scope);                                                  // environment switches only: reading configuration touches no network
  if ("off" in rt) return { stop: { ok: false, message: rt.reason, off: true } };
  if (!(await rt.deps.store.isEnabled())) return { stop: { ok: false, message: "The Microsoft file integration is switched off for this company.", off: true } };
  const authority = (await rt.deps.store.authority?.(kind, scopeId, o.taskId ?? null)) ?? null;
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
    if (!(await rt.deps.store.isEnabled())) return { mode: "off", reason: "The Microsoft file integration is switched off for this company." };
    const authority = (await rt.deps.store.authority?.(kind, scopeId, null)) ?? null;
    if (!authority) return { mode: "failed", message: "You do not have access to this working folder." };
    const ws = await rt.deps.store.getWorkspace(kind, scopeId);
    const canOpen = authority === "provision";
    return ws ? { mode: "ready", label: rt.label, test: rt.test, path: ws.pathKey, observed: null, lastChecked: (await rt.deps.store.lastChecked?.(ws.id)) ?? null, canOpen } : { mode: "none", label: rt.label, test: rt.test, canOpen };
  } catch (e) {
    console.error("[files] workspace view failed", (e as Error).message);
    return { mode: "failed", message: e instanceof IncompatibleScope ? e.message : "The working folder could not be loaded. Nothing was changed." };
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
  try {
    const classify = kind === "enquiry" ? ENQUIRY_CLASSIFY : await observeProjectFolders(g.rt, ws);
    const r = await checkNow(g.rt.deps, ws, classify);
    if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
    if (r.status === "retry") return { ok: false, message: `The folder could not be checked (${r.message}). Nothing was changed. Try again.` };
    revalidatePath(kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`);
    return { ok: true, message: r.incomplete ? "Checked part of the folder; it is large, so the rest was not read." : "Checked.", observedAt: r.observedAt, matched: r.matched, unmatched: r.unmatched, missing: r.missing, incomplete: r.incomplete };
  } catch (e) { return { ok: false, message: `The folder could not be checked (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was changed. Try again.` }; }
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
  return { ok: { client, rt: g.rt, ws: g.ws!, scope: g.scope, ctx } };
}

/** The person's working folder for ONE task and language: its path, and the files in it right now. The folders are made here only for a task the caller may work on, in a language the task uses. */
export async function openTaskFolder(projectId: string, taskId: string, language: "en" | "ar"): Promise<TaskFolderView> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(taskId).success || !(LANGS as readonly string[]).includes(language)) return { ok: false, message: "Missing task." };
  const tg = await taskGate(projectId, taskId, language);
  if ("stop" in tg) return tg.stop;
  const { rt, ws } = tg.ok;
  try {
    const work = await rt.deps.port.ensureFolder(ws.rootItemId, "Work");
    const tf = await rt.deps.port.ensureFolder(work.id, taskId);
    const lf = await rt.deps.port.ensureFolder(tf.id, language);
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

const stable = (task: string, item: string, version: string) => `cloud-${sha256Hex(new TextEncoder().encode(`${task}|${item}|${version}`)).slice(0, 40)}`;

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
  const clientKey = stable(p.data.taskId, p.data.itemId, p.data.versionId);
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

  // An earlier attempt of THIS submission may already have made the version: reuse it, never store the file or make a version twice.
  const prior = await client.from("proj_task_output_versions").select("id, version_no, file_id").eq("task_id", p.data.taskId).eq("client_key", clientKey).maybeSingle();
  let made: { id: string; version_no?: number } | null = prior.data ? { id: prior.data.id, version_no: prior.data.version_no } : null;
  let sha: string | undefined;
  if (!made) {
    try { bytes = await rt.deps.port.readVersion(item.id, p.data.versionId, cap); }
    catch (e) { return { ok: false, message: e instanceof CloudError && e.kind === "conflict" ? "This file changed. Select the latest version." : `The file could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was submitted.`, state: e instanceof CloudError && e.kind === "conflict" ? "unavailable" : "retry" }; }
    sha = sha256Hex(bytes);
    const stored = await storeProjectBytes(client, p.data.projectId, name, bytes);
    if ("error" in stored) return { ok: false, message: stored.error, state: "unavailable" };
    // ONE database transaction creates the version AND marks it as awaiting verified evidence, so there is never an approvable pilot version without a pending marker.
    const { data: sub, error } = await client.rpc("proj_pilot_submit_task_output", { p_task: p.data.taskId, p_file: stored.fileId, p_item_count: p.data.itemCount ?? 1, p_note: p.data.note ?? null, p_client_key: clientKey, p_expected_current: null, p_workspace: ws.id });
    if (error) return { ok: false, message: error.message.replace(/^.*?:\s*/, "") || "The submission was refused.", state: "unavailable" };
    const m = (sub ?? {}) as { id?: string; version_no?: number };
    if (!m.id) return { ok: false, message: "The submission was not recorded." };
    made = { id: m.id, version_no: m.version_no };
  }
  const prot = await ensureProtectedFolder(rt, ws, scope.ref);
  if ("error" in prot) return { ok: true, state: "pending", versionNo: made.version_no, message: `Version ${made.version_no} was submitted. ${prot.error} It cannot be approved until its protected copy is verified. Submit again to retry; no second version is made.` };
  const r = await protectExport(rt.deps, ws, { versionId: made.id, sourceItemId: p.data.itemId, sourceVersionId: p.data.versionId, expectedSha256: sha, protectedFolderId: prot.id, maxBytes: cap });
  revalidatePath(`/projects/${p.data.projectId}`); revalidatePath("/projects/work");
  if (r.status === "verified") return { ok: true, state: "verified", versionNo: made.version_no, message: `Version ${made.version_no} submitted with a verified copy of exactly this file.` };
  if (r.status === "pending") return { ok: true, state: "pending", versionNo: made.version_no, message: `Version ${made.version_no} was submitted. The protected copy is still being made, so it cannot be approved yet. Submit again to continue.` };
  if (r.status === "off") return { ok: false, state: "off", message: "The Microsoft file integration is switched off." };
  return { ok: r.status !== "unavailable", state: r.status === "unavailable" ? "unavailable" : "retry", versionNo: made.version_no, message: `Version ${made.version_no} was submitted, but its evidence is not verified: ${r.message} It cannot be approved until it is.` };
}

/** The project's protected folder: under the owner-provisioned restricted area, one folder per project. Never inside the working folders ordinary staff edit. */
async function ensureProtectedFolder(rt: Live, ws: Workspace, projectRef: string): Promise<{ id: string } | { error: string }> {
  if (!rt.deps.protectedRootId) return { error: "The restricted Protected area is not set up for this library yet, so no protected copy can be made." };
  try { return { id: (await rt.deps.port.ensureFolder(rt.deps.protectedRootId, projectRef.replace(/[^A-Za-z0-9._-]+/g, "_"))).id }; }
  catch { return { error: "The protected folder could not be prepared just now." }; }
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
  if (reg.error || !reg.data) { await adm.storage.from(BUCKET).remove([row.final_path]); return { error: reg.error?.message ?? "The file could not be registered." }; }
  return { fileId: String(reg.data) };
}

export type EvidenceView = { state: "none" | "pending" | "verified" | "changed" | "withdrawn" | "unknown"; protectedItemId?: string; protectedVersionId?: string; sha256?: string; sizeBytes?: number; verifiedAt?: string; message?: string };

/** What a reviewer sees about the evidence of one version. A failed read says "unknown", never "none". */
export async function getEvidenceView(versionId: string): Promise<EvidenceView> {
  if (!uuid.safeParse(versionId).success) return { state: "unknown", message: "Missing version." };
  const client = await db();
  const st = await client.rpc("proj_pilot_evidence_state", { p_version: versionId });
  if (st.error) return { state: "unknown", message: "The evidence could not be loaded." };
  const state = st.data as EvidenceView["state"];
  if (state === "none" || state === "pending") return { state };
  const c = await client.rpc("proj_protected_copy_get", { p_version: versionId });
  const j = (c.data ?? null) as Record<string, any> | null;
  return { state, protectedItemId: j?.protected_item_id, protectedVersionId: j?.protected_version_id, sha256: j?.sha256, sizeBytes: j?.size_bytes, verifiedAt: j?.verified_at };
}

/** Re-read the protected copy and compare it with what was recorded. A mismatch or a missing copy blocks approval (the database is told by the trusted server only). */
export async function recheckEvidence(projectId: string, versionId: string): Promise<{ ok: boolean; message: string }> {
  if (!uuid.safeParse(versionId).success || !uuid.safeParse(projectId).success) return { ok: false, message: "Missing version." };
  const client = await db();
  const scope = await scopeOf(client, "project", projectId);
  if (!scope) return { ok: false, message: "The project could not be loaded." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { ok: false, message: rt.reason };
  const r = await verifyEvidence(rt.deps, versionId, Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES));
  revalidatePath(`/projects/${projectId}`);
  if (r.status === "ok") return { ok: true, message: "The protected copy is still exactly what was submitted." };
  if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
  return { ok: false, message: r.message };
}
