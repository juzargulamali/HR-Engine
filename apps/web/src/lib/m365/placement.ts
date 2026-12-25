import type { SupabaseClient } from "@supabase/supabase-js";
import { assessProtectedPermissions } from "./protected";
import { CloudError, type CloudFilePort, type CloudItem } from "./types";

// ONE bounded check of WHERE an item really is, reused at copy recovery, registration, approval, open and download. It reads folders by id (never by search, never a listing), at most
// PLACEMENT_READS items, and answers with a plain sentence. A moved, unreadable or substituted path never yields "ok" (an unreadable one is a retry, never a pass).
//
//   source item  ->  the authorised task folder (the Work/<task>/<language> folder the caller proved from the recorded workspace)
//   destination  ->  the recorded attempt folder  ->  THIS project's Protected folder (name and parent)  ->  the configured Protected root  [+ drive, identity, permissions]
//
// Unverified against a live tenant: it relies only on getItem (id, name, parent, drive, folder/shortcut facets), which the Graph adapter already provides.

export const PLACEMENT_READS = 4;
export type Placement = { ok: true; incomplete: boolean } | { ok: false; retry: boolean; message: string };
const no = (message: string, retry = false): Placement => ({ ok: false, retry, message });

/** The source must sit directly in the authorised task folder, in the configured drive, as a file. */
export function sourceInTask(src: CloudItem | null, taskFolderId: string, driveId: string): boolean {
  return !!src && !src.isFolder && !src.isShortcut && src.driveId === driveId && src.parentId === taskFolderId;
}
export const SOURCE_MOVED = "The working file is no longer in this task's folder (it was moved or replaced), so this cannot go on. Put it back in the task's folder, then press Check again, or submit it again.";

export type ProtectedPlacementInput = {
  port: CloudFilePort; driveId: string; protectedRootId: string | null;
  /** The project's Protected folder name (safeFolderName(project reference)). */
  projectFolderName: string;
  /** What the database recorded for the attempt: the claim-unique folder and its parent (the project's Protected folder). Required: nothing is accepted without it. */
  recorded: { folderId: string | null; parentId?: string | null; folderName?: string | null } | null;
  /** When given, the attempt folder's permissions are assessed too (conflict = refused, unreadable = retry). */
  permissions?: { ownerIds: string[]; appId: string };
};

export async function verifyProtectedPlacement(i: ProtectedPlacementInput, dest: CloudItem): Promise<Placement> {
  try {
    if (!i.protectedRootId) return no("The restricted Protected area is not set up for this library, so the protected copy cannot be used.");
    if (!i.recorded?.folderId) return no("The folder recorded for this protected copy could not be read, so it was not used. Try again; if it repeats, ask the owner.", true);
    if (dest.isFolder || dest.isShortcut || dest.driveId !== i.driveId) return no("The protected copy is not a file in the configured library, so it was not used.");
    if (dest.parentId !== i.recorded.folderId) return no("The protected copy is not in the folder that was recorded for this submission (it was moved or replaced), so it was not used.");
    const folder = await i.port.getItem(i.recorded.folderId);
    if (!folder) return no("The folder of this protected copy is no longer there, so it was not used.");
    if (folder.id !== i.recorded.folderId || !folder.isFolder || folder.isShortcut || folder.driveId !== i.driveId || (i.recorded.folderName && folder.name !== i.recorded.folderName)) return no("The folder of this protected copy is not the one that was recorded, so it was not used.");
    if (!folder.parentId || (i.recorded.parentId && folder.parentId !== i.recorded.parentId)) return no("The folder of this protected copy is not under the project folder that was recorded, so it was not used.");
    const project = await i.port.getItem(folder.parentId);
    if (!project) return no("This project's Protected folder is no longer there, so the copy was not used.");
    if (project.id !== folder.parentId || !project.isFolder || project.isShortcut || project.driveId !== i.driveId || project.name !== i.projectFolderName) return no("The copy is under another project's Protected folder, so it was not used.");
    if (project.parentId !== i.protectedRootId) return no("This project's Protected folder is no longer inside the Protected area, so the copy was not used.");
    const root = await i.port.getItem(i.protectedRootId);
    if (!root || root.id !== i.protectedRootId || !root.isFolder || root.isShortcut || root.driveId !== i.driveId) return no("The configured Protected area could not be confirmed, so the copy was not used.");
    if (!i.permissions) return { ok: true, incomplete: false };
    if (!i.permissions.ownerIds.length || !i.permissions.appId) return no("The expected owners of the Protected area are not configured, so the copy was not used. Ask the owner.");
    const a = assessProtectedPermissions(await i.port.permissionsView(folder.id), { ownerIds: i.permissions.ownerIds, appId: i.permissions.appId, protectedRootId: i.protectedRootId });
    if (a.state === "unreadable") return no("The Protected folder's permissions could not be read just now. Try again in a moment.", true);
    if (a.state === "conflict") return no(`The Protected folder is not closed to everyone but the owners (${a.reasons.join(" ")}). Ask the owner to fix it.`);
    if (a.state === "needs_evidence") return no(`The Protected folder's permissions include something the app cannot recognise yet, so the copy was not used. ${(a.missingEvidence ?? []).join(" ")} Ask the owner.`);
    return { ok: true, incomplete: a.state === "visible_ok_incomplete" };
  } catch (e) { return no(`The protected copy's place could not be checked just now (${e instanceof CloudError ? e.kind : "unavailable"}). Try again.`, true); }
}

/**
 * The attempt folder the DATABASE recorded for the registered copy, read by the trusted server client (the table is not readable by the signed-in person). A reviewer cannot call the attempt functions (they act for the
 * submitter), and no function returns the folder to a reviewer; this direct service read needs no schema change. Null folder = unreadable or never recorded (callers refuse with "try again").
 */
export async function readRecordedFolder(admin: Pick<SupabaseClient, "from"> | null, versionId: string): Promise<{ folderId: string | null; parentId: string | null; folderName: string | null } | null> {
  if (!admin) return null;
  try {
    const r = await admin.from("proj_output_copy_attempts").select("dest_folder_item_id, dest_folder_parent_id, dest_folder_name, state, attempt_no").eq("version_id", versionId).eq("state", "completed").order("attempt_no", { ascending: false }).limit(1).maybeSingle();
    const d = r.data as { dest_folder_item_id?: string | null; dest_folder_parent_id?: string | null; dest_folder_name?: string | null } | null;
    if (r.error || !d?.dest_folder_item_id) return null;
    return { folderId: d.dest_folder_item_id, parentId: d.dest_folder_parent_id ?? null, folderName: d.dest_folder_name ?? null };
  } catch { return null; }
}
