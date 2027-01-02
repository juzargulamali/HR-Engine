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
import { issueShare, SHARE_MESSAGES, withdrawShare, type ShareDb, type SharePort } from "@/lib/m365/external-share";
import { shareProviderFor } from "@/lib/m365/share-runtime";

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
      // The rule is explicit. An ordinary working file follows its LATEST saved content, so a newer save since the removal is fine as long as it is the same item in this project's folder. A file that something
      // protects (completion evidence, a submission, a link, or anything we cannot rule out) must come back as exactly the revision that was recorded. A removal is refused while a file is protected, so this is a
      // second, defensive check: if it cannot be answered it counts as protected and needs the recorded revision.
      const protectedFile = await isProtected(adm, fileId);
      state = moved ? "unreadable" : await providerStateOf(rt.deps.port, rt.deps.driveId, { itemId: row.data.cloud_item_id as string, etag: (row.data.cloud_etag as string | null) ?? null, exactRevision: protectedFile }, (it) => isUnderRoot(rt.deps, it, ws.rootItemId));
    } catch { state = "unreadable"; }
  }
  const r = await adm.rpc("proj_file_restore", { p_actor: actor, p_file: fileId, p_provider_state: state });
  if (r.error) return { error: friendlyProjectError(r.error.message) };
  const out = r.data as { outcome: string; reason?: string };
  if (out.outcome === "restored" || out.outcome === "already_live") { revalidatePath(`/projects/${projectId}`, "layout"); return { error: null, message: RESTORE_MESSAGES[out.outcome]! }; }
  return { error: RESTORE_MESSAGES[out.reason ?? "unreadable"] ?? RESTORE_MESSAGES.unreadable! };
}

/** True when the file is used as completion evidence or by a link or submission, or when that could not be read (fail safe: then the exact recorded revision is required). */
async function isProtected(adm: NonNullable<ReturnType<typeof adminClient>>, fileId: string): Promise<boolean> {
  try {
    const c = await adm.from("proj_completions").select("id").eq("file_id", fileId).is("reopened_at", null).limit(1);
    if (c.error) return true;
    if ((c.data ?? []).length > 0) return true;
    const refs = await (adm as unknown as { rpc: (fn: string, a: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> }).rpc("proj_file_references", { p_file: fileId });
    if (refs.error) return true;
    return Array.isArray(refs.data) && refs.data.length > 0;
  } catch { return true; }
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
export async function selectSiteFiles(projectId: string, crewId: string, fileIds: string[], expiresAt?: string, baseline?: string[]): Promise<R<{ added: number }>> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(crewId).success || fileIds.length > 20 || !fileIds.every((f) => uuid.safeParse(f).success) || (baseline !== undefined && (baseline.length > 200 || !baseline.every((f) => uuid.safeParse(f).success)))) return { error: "Choose up to 20 files." };
  const { data, error } = await (await db()).rpc("proj_site_file_select", { p_crew: crewId, p_file_ids: fileIds, p_expires_at: expiresAt ?? null, p_baseline: baseline ?? null });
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
 * D7: share ONE file outside the company: one named recipient, view only, seven days, on a frozen copy of the reviewed revision. The database decides first (sharing switched on for the company, the
 * policy verified, the person allowed to share); if it says no nothing else happens. The provider step (`issueShare`) runs only through a provider that is connected: in this release that is the local
 * stand-in, switched on explicitly and never in a hosted environment, so on a real system the honest answer is "not connected" and nothing is shared. `key` identifies ONE attempt: repeating it after an
 * unclear outcome reads back what was started and never sends a second invitation.
 */
const endDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export async function shareProjectFile(projectId: string, fileId: string, recipient: string, key: string): Promise<R<{ message: string; address: string | null; unclear: boolean }>> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(fileId).success) return { error: "Missing file." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient.trim()) || recipient.length > 200) return { error: "Enter the recipient's e-mail address." };
  if (key.length < 8 || key.length > 100) return { error: "The request could not be identified. Reload and try again." };
  const client = await db();
  const allowed = await client.rpc("proj_file_share_allowed", { p_project: projectId });
  if (allowed.error || allowed.data !== true) return { error: SHARE_MESSAGES.off };
  const provider = shareProviderFor();
  if (!provider) return { error: SHARE_MESSAGES.notConnected };
  const adm = adminClient();
  const { data: auth } = await client.auth.getUser();
  const f = await client.from("proj_files").select("id, cloud_item_id, cloud_revision, original_name").eq("id", fileId).eq("project_id", projectId).eq("kind", "cloud").is("deleted_at", null).maybeSingle();
  if (!adm || !auth.user || f.error || !f.data?.cloud_item_id || !f.data.cloud_revision) return { error: SHARE_MESSAGES.unavailable };
  const safeName = String(f.data.original_name).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "file";
  const r = await issueShare({ db: adm as unknown as ShareDb, files: provider.files, share: provider.share, actor: auth.user.id, shareFolderId: provider.shareFolderId },
    { fileId, recipient, key, itemId: f.data.cloud_item_id as string, revisionId: f.data.cloud_revision as string, safeName });
  if (!r.ok) return "unclear" in r && r.unclear ? { error: null, message: r.message, address: null, unclear: true } : { error: r.message };
  revalidatePath(`/projects/${projectId}/documents`);
  // an equivalent share was already in place: say so, with its real end date. The address was shown once when it was made and is never shown again; nothing new was sent.
  if (r.repeat) return { error: null, message: `${recipient.trim().toLowerCase()} can already view this version until ${endDay(r.expiresAt)}. Nothing new was sent. The link was shown once when it was made; the entry below is the record.`, address: null, unclear: false };
  return { error: null, message: `${SHARE_MESSAGES.done.replace("until the end date", `until ${endDay(r.expiresAt)}`)}`, address: r.address, unclear: false };
}

export type FileShare = { shareId: string; recipient: string; revision: string; expiresAt: string; state: string; revokePending: boolean };
/** D7: the history of shares of one file (recipient, revision, end date, state). Expired ones read as ended. No address is ever kept or shown here. Manager or an allowed Sales employee; a failed read says so. */
export async function listFileShares(fileId: string): Promise<R<{ shares: FileShare[] }>> {
  if (!uuid.safeParse(fileId).success) return { error: "Missing file." };
  const r = await (await db()).rpc("proj_file_shares_list", { p_file: fileId });
  if (r.error) return { error: "The sharing history could not be loaded." };
  return { error: null, shares: ((r.data ?? []) as { share_id: string; recipient: string; revision: string; expires_at: string; state: string; revoke_pending: boolean }[]).map((x) => ({ shareId: x.share_id, recipient: x.recipient, revision: x.revision, expiresAt: x.expires_at, state: x.state, revokePending: x.revoke_pending })) };
}

/** D7: end a share now. It ends in Enginious OS at once; the provider link is then revoked, and if that cannot be done right now it stays on the list to retry (it says so). */
export async function withdrawFileShare(projectId: string, shareId: string): Promise<R<{ message: string }>> {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(shareId).success) return { error: "Missing share." };
  const client = await db(); const adm = adminClient(); const { data: auth } = await client.auth.getUser();
  if (!adm || !auth.user) return { error: SHARE_MESSAGES.unavailable };
  const provider = shareProviderFor();
  const noProvider: SharePort = { createLink: async () => { throw new Error("none"); }, grant: async () => {}, inspect: async () => { throw new Error("none"); }, list: async () => [], revoke: async () => { throw new Error("not connected"); } };
  const r = await withdrawShare({ db: adm as unknown as ShareDb, share: provider?.share ?? noProvider, actor: auth.user.id }, shareId);
  if (!r.ok) return { error: r.message };
  revalidatePath(`/projects/${projectId}/documents`);
  const more = r.othersActive > 0 ? ` The same person still has ${r.othersActive === 1 ? "another link" : `${r.othersActive} other links`} to this file${r.othersEnd ? `, the latest until ${endDay(r.othersEnd)}` : ""}. End ${r.othersActive === 1 ? "it" : "those"} too to stop all of their access.` : "";
  return { error: null, message: (r.revoked ? "This link no longer works." : "This link is ended here. Removing it at Microsoft could not be done just now; it is kept on the list to retry and shows as waiting.") + more };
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
