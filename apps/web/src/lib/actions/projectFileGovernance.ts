"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db, adminClient, runtimeFor, scopeOf } from "@/lib/m365/context";
import { isUnderRoot, verifyWorkspaceRoot } from "@/lib/m365/service";
import { providerStateOf, RESTORE_MESSAGES } from "@/lib/m365/restoreState";
import { friendlyProjectError } from "@/lib/projects/errors";
import { openLatestSavedContent, openRecordedRevision } from "@/lib/m365/boundOpen";
import { projectFilePolicy, type PolicyReader } from "@/lib/m365/workingPolicy";
import { TEMP_ADDRESS_NOTICE } from "@/lib/m365/types";
import type { FileAddress } from "./fileWorkspace";
import { SHARE_MESSAGES } from "@/lib/m365/external-share";

// D4 to D9 staff actions around project working files: who may work on a file, which files a site-only technician is shown, what a removal would affect, and the manager's restore.
// Every decision is made by the database at the moment of the request (migrations 132 and 133). Nothing here touches Microsoft except the restore's read-only check, and nothing here runs unless the
// signed-in person is already allowed by the database to see the project.
const uuid = z.string().uuid();
type R<T = object> = ({ error: null } & T) | { error: string };

export type Impact = { fileId: string; name: string | null; blockedBy: string[] };
/** D6: what removing these files would affect (references, completion evidence). Read-only; only the Project Manager gets an answer. */
export async function getRemovalImpact(projectId: string, fileIds: string[]): Promise<R<{ impact: Impact[] }>> {
  if (!uuid.safeParse(projectId).success || fileIds.length === 0 || fileIds.length > 200 || !fileIds.every((f) => uuid.safeParse(f).success)) return { error: "Choose the files first." };
  const { data, error } = await (await db()).rpc("proj_files_removal_impact", { p_project: projectId, p_file_ids: fileIds });
  if (error) return { error: friendlyProjectError(error.message) };
  return { error: null, impact: ((data ?? []) as { file_id: string; name: string | null; blocked_by: string[] }[]).map((r) => ({ fileId: r.file_id, name: r.name, blockedBy: r.blocked_by })) };
}

export type RemovedFile = { fileId: string; name: string | null; kind: string; removedAt: string };
/** D9: the removed files the manager may bring back. A failed read says so; it is never an empty list. */
export async function listRemovedFiles(projectId: string): Promise<R<{ files: RemovedFile[] }>> {
  if (!uuid.safeParse(projectId).success) return { error: "Missing project." };
  const { data, error } = await (await db()).rpc("proj_files_removed_list", { p_project: projectId });
  if (error) return { error: "The removed files could not be loaded. Try again." };
  return { error: null, files: ((data ?? []) as { file_id: string; name: string | null; kind: string; removed_at: string }[]).map((r) => ({ fileId: r.file_id, name: r.name, kind: r.kind, removedAt: r.removed_at })) };
}

/**
 * D9: bring a removed file back. For a Microsoft file the item is READ first (never changed): it must still exist, still be inside this project's working folder, and be readable. Each refusal names its
 * own cause. A restore never revives a site-only selection or an outside share that the removal ended.
 */
export async function restoreProjectFile(projectId: string, fileId: string): Promise<R<{ message: string }>> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(fileId).success) return { error: "Missing file." };
  const client = await db();
  const listed = await client.rpc("proj_files_removed_list", { p_project: projectId });                      // the manager's own list: proves who is asking before anything else
  if (listed.error) return { error: "Only the Project Manager can restore a file." };
  const { data: auth } = await client.auth.getUser(); const actor = auth.user?.id;
  const adm = adminClient();
  if (!actor || !adm) return { error: "The file could not be restored just now. Nothing was changed." };
  const row = await adm.from("proj_files").select("project_id, kind, deleted_at, cloud_workspace_id, cloud_item_id, cloud_etag, cloud_origin").eq("id", fileId).maybeSingle();
  if (row.error || !row.data || row.data.project_id !== projectId) return { error: "File not found." };
  let state = "present";
  if (row.data.kind === "cloud") {
    const scope = await scopeOf(client, "project", projectId);
    if (!scope) return { error: "The project could not be loaded." };
    const rt = await runtimeFor(client, scope);
    if ("off" in rt) return { error: rt.reason };
    try {
      const ws = await rt.deps.store.getWorkspace("project", projectId);
      if (!ws) return { error: RESTORE_MESSAGES.unreadable! };
      const moved = await verifyWorkspaceRoot(rt.deps, ws);
      state = moved ? "unreadable" : await providerStateOf(rt.deps.port, rt.deps.driveId, { itemId: row.data.cloud_item_id as string }, (it) => isUnderRoot(rt.deps, it, ws.rootItemId));
    } catch { state = "unreadable"; }
  }
  const r = await adm.rpc("proj_file_restore", { p_actor: actor, p_file: fileId, p_provider_state: state });
  if (r.error) return { error: friendlyProjectError(r.error.message) };
  const out = r.data as { outcome: string; reason?: string };
  if (out.outcome === "restored" || out.outcome === "already_live") { revalidatePath(`/projects/${projectId}`, "layout"); return { error: null, message: RESTORE_MESSAGES[out.outcome]! }; }
  return { error: RESTORE_MESSAGES[out.reason ?? "unreadable"] ?? RESTORE_MESSAGES.unreadable! };
}

export type Colleague = { userId: string; name: string; company: string };
/** D4: search active colleagues of any company by name (two letters at least). Manager only; a name and a company are all that comes back. A failed search says so. */
export async function findFileColleagues(projectId: string, query: string): Promise<R<{ people: Colleague[] }>> {
  if (!uuid.safeParse(projectId).success) return { error: "Missing project." };
  if (query.trim().length < 2) return { error: null, people: [] };
  const { data, error } = await (await db()).rpc("proj_file_assignee_candidates", { p_project: projectId, p_query: query.trim().slice(0, 60) });
  if (error) return { error: "The search could not be done just now. Try again." };
  return { error: null, people: ((data ?? []) as { user_id: string; name: string | null; company: string | null }[]).map((r) => ({ userId: r.user_id, name: r.name ?? "Unnamed", company: r.company ?? "" })) };
}

/** D4: let an active employee of any company work on this project's files, or stop. The Project Manager only; the reason is kept in the history. */
export async function setFileAssignee(projectId: string, userId: string, active: boolean, reason?: string): Promise<R> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(userId).success) return { error: "Choose a person first." };
  const { error } = await (await db()).rpc("proj_file_assignee_set", { p_project: projectId, p_user: userId, p_active: active, p_reason: reason?.trim().slice(0, 200) || null });
  if (error) return { error: friendlyProjectError(error.message) };
  revalidatePath(`/projects/${projectId}`, "layout");
  return { error: null };
}

/** D5: the files a site-only technician is shown for ONE assignment (read-only, until the assignment ends or the chosen date). An empty list withdraws the selection. */
export async function selectSiteFiles(projectId: string, crewId: string, fileIds: string[], expiresAt?: string): Promise<R<{ added: number }>> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(crewId).success || fileIds.length > 20 || !fileIds.every((f) => uuid.safeParse(f).success)) return { error: "Choose up to 20 files." };
  const { data, error } = await (await db()).rpc("proj_site_file_select", { p_crew: crewId, p_file_ids: fileIds, p_expires_at: expiresAt ?? null });
  if (error) return { error: friendlyProjectError(error.message) };
  revalidatePath(`/projects/${projectId}`, "layout");
  return { error: null, added: Number((data as { added?: number } | null)?.added ?? 0) };
}

/**
 * D5: a site-only technician opens ONE file the Project Manager picked for their assignment. Read-only: only a temporary address is issued, nothing can be added, changed or removed. The database decides at
 * this moment (selection live, assignment not over, not expired, person still eligible, file still in the project, company and record switched on); a technician has no Projects access, so the project and
 * its folder are read with the service client only AFTER that decision, and only to check the file still sits inside the project's working folder.
 */
export async function openSiteFile(fileId: string): Promise<FileAddress> {
  if (!uuid.safeParse(fileId).success) return { ok: false, state: "refused", message: "Missing file." };
  const client = await db();
  const o = await client.rpc("proj_site_file_open", { p_file: fileId });
  if (o.error) return { ok: false, state: "refused", message: "You cannot open this file. It may have been withdrawn or the assignment may have ended." };
  const f = (o.data ?? {}) as { project_id?: string; drive_ref?: string; item_id?: string; revision?: string; size?: number | null };
  const adm = adminClient();
  if (!adm || !f.project_id || !f.item_id || !f.revision) return { ok: false, state: "retry", message: "The file could not be opened just now. Try again." };
  const pr = await adm.from("proj_projects").select("company_id, reference, created_at").eq("id", f.project_id).maybeSingle();
  const wsr = await adm.from("file_workspaces").select("root_item_id, drive_ref").eq("scope_kind", "project").eq("scope_id", f.project_id).maybeSingle();
  if (!pr.data || !wsr.data) return { ok: false, state: "retry", message: "The file could not be opened just now. Try again." };
  const scope = { kind: "project" as const, id: f.project_id, companyId: pr.data.company_id as string, ref: pr.data.reference as string, segments: [] as string[] };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { ok: false, state: "off", message: rt.reason };
  if (f.drive_ref !== rt.deps.driveId || wsr.data.drive_ref !== rt.deps.driveId) return { ok: false, state: "refused", message: "This file belongs to a different Microsoft library than the one configured, so it is not opened." };
  const root = wsr.data.root_item_id as string;
  const inFolder = async (it: import("@/lib/m365/types").CloudItem) => ((await isUnderRoot(rt.deps, it, root)) ? null : "The file is no longer in the project's working folder, so it was not opened.");
  const policy = await projectFilePolicy(adm as unknown as PolicyReader, fileId);
  if (policy.use === "latest") {
    const l = await openLatestSavedContent(rt.deps.port, rt.deps.driveId, { itemId: f.item_id, revision: f.revision }, inFolder);
    if (!l.ok) return { ok: false, state: l.state === "missing" || l.state === "denied" ? "refused" : l.state, message: l.message };
    return { ok: true, address: l.address, expiresAt: l.expiresAt, name: l.item.name, sizeBytes: l.item.size, notice: TEMP_ADDRESS_NOTICE };
  }
  const r = await openRecordedRevision(rt.deps.port, rt.deps.driveId, { itemId: f.item_id, revision: f.revision, etag: null, ctag: null, size: f.size ?? null }, inFolder);
  if (!r.ok) return { ok: false, state: r.state === "refused" ? "refused" : r.state, message: r.message };
  return { ok: true, address: r.address, expiresAt: r.expiresAt, name: r.item.name, sizeBytes: r.item.size, notice: TEMP_ADDRESS_NOTICE };
}

/**
 * D7: share ONE reviewed file with ONE named person, view only, for a fixed time. OFF by default. The database is asked first (company switch on AND the site policy recorded as verified by the owner, and this
 * person allowed to share); if it says no, nothing else happens. The live provider step (a people-restricted, expiring link whose binding is read back before success is reported) is in
 * lib/m365/external-share.ts and is not connected to a live adapter in this release: until the owner pack connects it, an allowed person is told plainly that it cannot be done yet, and no record is created.
 */
export async function shareProjectFile(projectId: string, fileId: string, recipient: string): Promise<R<{ message: string }>> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(fileId).success) return { error: "Missing file." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient.trim()) || recipient.length > 200) return { error: "Enter the recipient's e-mail address." };
  const allowed = await (await db()).rpc("proj_file_share_allowed", { p_project: projectId });
  if (allowed.error || allowed.data !== true) return { error: SHARE_MESSAGES.off };
  return { error: SHARE_MESSAGES.notEnforced };
}


export type SiteFileChoice = { crewId: string; userId: string; files: { id: string; name: string; selected: boolean; expiresAt: string | null }[] };
/** D5: for ONE site activity, each site-only crew member with the project's ordinary working files and which of them are picked for that person now, with when access ends. Manager only (the database decides). */
export async function getSiteFileChoices(projectId: string, activityId: string, userIds: string[]): Promise<R<{ people: SiteFileChoice[] }>> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(activityId).success || userIds.length === 0 || userIds.length > 20 || !userIds.every((u) => uuid.safeParse(u).success)) return { error: "Missing assignment." };
  const client = await db();
  const [crew, files] = await Promise.all([
    client.from("proj_site_crew").select("id, user_id").eq("project_id", projectId).eq("plan_item_id", activityId).in("user_id", userIds),
    client.from("proj_files").select("id, original_name").eq("project_id", projectId).eq("kind", "cloud").eq("purpose", "document").is("deleted_at", null).order("original_name").limit(200),
  ]);
  if (crew.error || files.error) return { error: "The files could not be loaded. Nothing was changed. Try again." };
  const people: SiteFileChoice[] = [];
  for (const c of (crew.data ?? []) as { id: string; user_id: string }[]) {
    const sel = await client.rpc("proj_site_file_selection", { p_crew: c.id });
    if (sel.error) return { error: "The files could not be loaded. Nothing was changed. Try again." };
    const picked = new Map(((sel.data ?? []) as { file_id: string; expires_at: string }[]).map((x) => [x.file_id, x.expires_at]));
    people.push({ crewId: c.id, userId: c.user_id, files: ((files.data ?? []) as { id: string; original_name: string }[]).map((f) => ({ id: f.id, name: f.original_name, selected: picked.has(f.id), expiresAt: picked.get(f.id) ?? null })) });
  }
  return { error: null, people };
}
