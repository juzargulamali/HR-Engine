"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fileExtension, inspectCrmFileBytes, sanitizeCrmFileName, validateCrmFileMeta, CRM_MAX_FILE_BYTES } from "@enginious-hr/domain";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getRuntime, type Runtime } from "@/lib/m365/runtime";
import { checkNow, ensureWorkspace, protectExport, verifyEvidence, type Classify, type Workspace } from "@/lib/m365/service";
import { sha256Hex } from "@/lib/m365/hash";
import { CloudError, type CloudItem } from "@/lib/m365/types";

// The staff-facing cloud-file actions. Each one: reads the scope as the signed-in person (the database decides who may), asks the runtime for the adapter (OFF means no
// adapter and no network call), and returns a plain state the screen shows. A cloud failure is a "retry", never a thrown error, and never an invented success.
const uuid = z.string().uuid();
const db = async () => (await createClient()) as unknown as SupabaseClient;
const admin = () => { try { return createAdminClient() as unknown as SupabaseClient; } catch { return null; } };

export type WorkspaceView =
  | { mode: "off"; reason: string }
  | { mode: "failed"; message: string }
  | { mode: "none"; label: string; test: boolean }
  | { mode: "ready"; label: string; test: boolean; path: string; observed: null };

type Scope = { kind: "enquiry" | "project"; id: string; companyId: string; ref: string; segments: string[] };

async function scopeOf(client: SupabaseClient, kind: "enquiry" | "project", id: string): Promise<Scope | null> {
  if (kind === "enquiry") {
    const { data } = await client.from("crm_opportunities").select("company_id, reference").eq("id", id).maybeSingle();
    return data ? { kind, id, companyId: data.company_id, ref: data.reference, segments: ["Sales", data.reference] } : null;
  }
  const { data } = await client.from("proj_projects").select("company_id, reference").eq("id", id).maybeSingle();
  return data ? { kind, id, companyId: data.company_id, ref: data.reference, segments: ["Projects", data.reference] } : null;
}

async function runtimeFor(client: SupabaseClient, scope: Scope): Promise<Runtime> {
  const { data: auth } = await client.auth.getUser();
  return getRuntime({ db: client, admin: admin(), companyId: scope.companyId, actorId: auth.user?.id ?? "" });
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
    const ws = await rt.deps.store.getWorkspace(kind, scopeId);
    return ws ? { mode: "ready", label: rt.label, test: rt.test, path: ws.pathKey, observed: null } : { mode: "none", label: rt.label, test: rt.test };
  } catch (e) {
    console.error("[files] workspace view failed", (e as Error).message);
    return { mode: "failed", message: "The working folder could not be loaded. Nothing was changed." };
  }
}

export async function openWorkspace(kind: "enquiry" | "project", scopeId: string): Promise<{ ok: boolean; message: string; path?: string }> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const client = await db();
  const scope = await scopeOf(client, kind, scopeId);
  if (!scope) return { ok: false, message: "The record could not be loaded." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { ok: false, message: rt.reason };
  const r = await ensureWorkspace(rt.deps, kind, scopeId, scope.segments);
  if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
  if (r.status === "retry") return { ok: false, message: `The working folder could not be prepared (${r.message}). Try again in a moment.` };
  revalidatePath(kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`);
  return { ok: true, message: r.created ? "The working folder is ready." : "The working folder was already there.", path: r.workspace.pathKey };
}

const NAME_PURPOSE: Classify = () => ({ purpose: "enquiry_file", taskId: null, language: null });

export type CheckView = { ok: boolean; message: string; observedAt?: string; matched?: string[]; unmatched?: string[]; missing?: string[]; incomplete?: boolean };

/** "Check now": what the CLOUD showed just now, inside this workspace only. It does not claim anything about unsynced files on a person's computer. */
export async function checkWorkspaceNow(kind: "enquiry" | "project", scopeId: string): Promise<CheckView> {
  if (!uuid.safeParse(scopeId).success) return { ok: false, message: "Missing record." };
  const client = await db();
  const scope = await scopeOf(client, kind, scopeId);
  if (!scope) return { ok: false, message: "The record could not be loaded." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { ok: false, message: rt.reason };
  const ws = await rt.deps.store.getWorkspace(kind, scopeId).catch(() => null);
  if (!ws) return { ok: false, message: "There is no working folder yet. Open the folder first." };
  const classify = kind === "enquiry" ? NAME_PURPOSE : await projectClassifier(client, rt, ws, scopeId);
  const r = await checkNow(rt.deps, ws, classify);
  if (r.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
  if (r.status === "retry") return { ok: false, message: `The folder could not be checked (${r.message}). Nothing was changed. Try again.` };
  revalidatePath(kind === "enquiry" ? `/sales/opportunities/${scopeId}` : `/projects/${scopeId}`);
  return { ok: true, message: r.incomplete ? "Checked part of the folder; it is large, so the rest was not read." : "Checked.", observedAt: r.observedAt, matched: r.matched, unmatched: r.unmatched, missing: r.missing, incomplete: r.incomplete };
}

/** A file counts for a task and language only when it sits in that task's own language folder: the folder, not the file name, is the identity. */
async function projectClassifier(client: SupabaseClient, rt: Exclude<Runtime, { off: true }>, ws: Workspace, projectId: string): Promise<Classify> {
  const { data } = await client.from("proj_tasks").select("id").eq("project_id", projectId);
  const map = new Map<string, { taskId: string; language: string }>();
  for (const t of (data ?? []) as { id: string }[]) {
    const root = await rt.deps.port.ensureFolder(ws.rootItemId, "Work").catch(() => null);
    if (!root) continue;
    const tf = await rt.deps.port.ensureFolder(root.id, t.id).catch(() => null);
    if (!tf) continue;
    for (const lang of ["en", "ar"]) { const lf = await rt.deps.port.ensureFolder(tf.id, lang).catch(() => null); if (lf) map.set(lf.id, { taskId: t.id, language: lang }); }
  }
  return (item) => { const hit = item.parentId ? map.get(item.parentId) : undefined; return hit ? { purpose: "working_file", taskId: hit.taskId, language: hit.language } : null; };
}

export type TaskFolderView = { ok: boolean; message: string; incomplete?: boolean; path?: string; items?: { id: string; name: string; sizeBytes: number; versionId: string | null; modifiedAt: string | null; tooLarge: boolean }[]; maxBytes?: number };

/** The person's working folder for ONE task and language: the path to show, and the files in it right now (identity from the folder, versions from the service). */
export async function openTaskFolder(projectId: string, taskId: string, language: "en" | "ar"): Promise<TaskFolderView> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(taskId).success || !["en", "ar"].includes(language)) return { ok: false, message: "Missing task." };
  const client = await db();
  const scope = await scopeOf(client, "project", projectId);
  if (!scope) return { ok: false, message: "The project could not be loaded." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { ok: false, message: rt.reason };
  const opened = await ensureWorkspace(rt.deps, "project", projectId, scope.segments);
  if (opened.status === "off") return { ok: false, message: "The Microsoft file integration is switched off." };
  if (opened.status === "retry") return { ok: false, message: `The working folder could not be prepared (${opened.message}). Try again. If the project's working folder has never been opened, the Project Manager opens it once with Open working folder on the project Files page; it then appears here for everyone on the project.` };
  try {
    const ws = opened.workspace;
    const work = await rt.deps.port.ensureFolder(ws.rootItemId, "Work");
    const tf = await rt.deps.port.ensureFolder(work.id, taskId);
    const lf = await rt.deps.port.ensureFolder(tf.id, language);
    // Read every page the cloud returns, up to a bound; if the folder is bigger than that, say so instead of silently showing part of it.
    const listed: CloudItem[] = []; let cursor: string | null = null; let pages = 0; let incomplete = false;
    do {
      const pg = await rt.deps.port.listChildren(lf.id, cursor); listed.push(...pg.items); cursor = pg.nextCursor; pages++;
      if (cursor && (pages >= 10 || listed.length >= 300)) { incomplete = true; break; }
    } while (cursor);
    const items = [];
    for (const it of listed.filter((i) => !i.isFolder && !i.isShortcut && i.driveId === rt.deps.driveId)) {
      const full = await rt.deps.port.getItem(it.id);
      items.push({ id: it.id, name: it.name, sizeBytes: it.size, versionId: full?.versionId ?? null, modifiedAt: it.modifiedAt, tooLarge: it.size > Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES) });
    }
    return { ok: true, message: "", incomplete, path: `${ws.pathKey}/Work/${taskId}/${language}`, items, maxBytes: Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES) };
  } catch (e) {
    return { ok: false, message: `The folder could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Your files were not changed. Try again.` };
  }
}

export type SubmitView = { ok: boolean; message: string; state?: "verified" | "pending" | "unavailable" | "retry" | "off"; versionNo?: number };

/**
 * Submit ONE chosen version of a working file for review. Order matters: (1) the exact bytes of the version the person chose are read; (2) they are stored as the review
 * snapshot and the OS output version is created from them; (3) the pilot submission is opened (approval is blocked from here); (4) the trusted server copies the SAME version
 * into the protected folder, reads the copy back and compares its SHA-256 with the snapshot; (5) only then is the evidence bound. The working file stays editable and
 * is never changed by this action.
 */
export async function submitCloudExport(input: { projectId: string; taskId: string; itemId: string; versionId: string; clientKey: string; itemCount?: number; note?: string }): Promise<SubmitView> {
  const p = z.object({ projectId: uuid, taskId: uuid, itemId: z.string().min(1).max(200), versionId: z.string().min(1).max(200), clientKey: z.string().min(8).max(80), itemCount: z.number().int().min(1).max(999).optional(), note: z.string().max(2000).optional() }).safeParse(input);
  if (!p.success) return { ok: false, message: "Choose the file and version to submit." };
  const client = await db();
  const scope = await scopeOf(client, "project", p.data.projectId);
  if (!scope) return { ok: false, message: "The project could not be loaded." };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { ok: false, message: rt.reason, state: "off" };
  if (!(await rt.deps.store.isEnabled())) return { ok: false, message: "The Microsoft file integration is switched off.", state: "off" };
  const ws = await rt.deps.store.getWorkspace("project", p.data.projectId).catch(() => null);
  if (!ws) return { ok: false, message: "There is no working folder yet. Open it first." };
  const cap = Math.min(rt.maxBytes, CRM_MAX_FILE_BYTES);
  let bytes: Uint8Array; let name = "export";
  try {
    const item = await rt.deps.port.getItem(p.data.itemId);
    if (!item || item.isFolder || item.isShortcut) return { ok: false, message: "That file is not in the working folder any more. Check the folder and choose it again.", state: "unavailable" };
    if (item.size > cap) return { ok: false, message: `This file is larger than the ${Math.round(cap / 1048576)} MB the pilot verifies. It stays in Microsoft and cannot be submitted here yet.`, state: "unavailable" };
    const versions = await rt.deps.port.listVersions(item.id);
    if (!versions.some((v) => v.id === p.data.versionId)) return { ok: false, message: "That version no longer exists. Choose a version again.", state: "unavailable" };
    if (item.versionId !== p.data.versionId) return { ok: false, message: "The working file changed after you chose this version, so that exact version cannot be copied. Choose the current version and submit again. Your working file was not changed.", state: "unavailable" };
    name = item.name;
    bytes = await rt.deps.port.readVersion(item.id, p.data.versionId, cap);
  } catch (e) {
    return { ok: false, message: `The file could not be read (${e instanceof CloudError ? e.kind : "unavailable"}). Nothing was submitted.`, state: "retry" };
  }
  const sha = sha256Hex(bytes);
  const stored = await storeProjectBytes(client, p.data.projectId, name, bytes);
  if ("error" in stored) return { ok: false, message: stored.error, state: "unavailable" };
  const { data: sub, error } = await client.rpc("proj_submit_task_output", { p_task_id: p.data.taskId, p_file_id: stored.fileId, p_snapshot_file_id: null, p_item_count: p.data.itemCount ?? 1, p_note: p.data.note ?? null, p_mutable_link: false, p_client_key: p.data.clientKey, p_expected_current: null });
  if (error) return { ok: false, message: error.message.replace(/^.*?:\s*/, "") || "The submission was refused.", state: "unavailable" };
  const made = (sub ?? {}) as { id?: string; version_no?: number };
  if (!made.id) return { ok: false, message: "The submission was not recorded." };
  const prot = await ensureProtectedFolder(rt, ws);
  if (!prot) return { ok: true, state: "pending", versionNo: made.version_no, message: `Version ${made.version_no} was submitted but the protected copy could not be made yet, so it cannot be approved. Submit again to retry.` };
  const r = await protectExport(rt.deps, ws, { versionId: made.id, sourceItemId: p.data.itemId, sourceVersionId: p.data.versionId, expectedSha256: sha, protectedFolderId: prot, maxBytes: cap });
  revalidatePath(`/projects/${p.data.projectId}`); revalidatePath("/projects/work");
  if (r.status === "verified") return { ok: true, state: "verified", versionNo: made.version_no, message: `Version ${made.version_no} submitted with a verified copy of exactly this file.` };
  if (r.status === "pending") return { ok: true, state: "pending", versionNo: made.version_no, message: `Version ${made.version_no} was submitted. The protected copy is still being made, so it cannot be approved yet.` };
  if (r.status === "off") return { ok: false, state: "off", message: "The Microsoft file integration is switched off." };
  return { ok: r.status !== "unavailable", state: r.status === "unavailable" ? "unavailable" : "retry", versionNo: made.version_no, message: `Version ${made.version_no} was submitted, but its evidence is not verified: ${r.message} It cannot be approved until it is.` };
}

async function ensureProtectedFolderId(rt: Exclude<Runtime, { off: true }>, ws: Workspace) { return (await rt.deps.port.ensureFolder(ws.rootItemId, "Protected")).id; }
async function ensureProtectedFolder(rt: Exclude<Runtime, { off: true }>, ws: Workspace): Promise<string | null> { try { return await ensureProtectedFolderId(rt, ws); } catch { return null; } }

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
  const j = (c.data ?? null) as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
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
