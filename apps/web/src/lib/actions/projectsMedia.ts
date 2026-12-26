"use server";

import { z } from "zod";
import { storedLookup, storedOpen } from "@/lib/m365/commercial-private";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { fail, firstIssue, refreshProjects, uuid, type ProjectActionState } from "@/lib/projects/action-utils";
import { getCloudFileAddress } from "@/lib/actions/fileWorkspace";
import { friendlyProjectError } from "@/lib/projects/errors";
import { previewKind, type PreviewKind } from "@/lib/projects/media";

/**
 * Private media on the Tracker (2B). Links hold ids only (proj_trk_file_links); a file is shown through a short-lived URL minted at the moment of a click and used at once. Nothing here
 * ever returns a URL inside a link object, and nothing stores one.
 */
const BUCKET = "proj-files";
const linkSchema = z.object({
  projectId: uuid, targetType: z.enum(["item", "line", "input"], { message: "Choose what the file belongs to." }), targetId: uuid, fileId: uuid,
  role: z.enum(["reference", "workshop_photo", "install_evidence"], { message: "Choose reference, workshop photo or installation evidence." }),
});

/** Attach an existing project file (one stored object may sit in many places). A repeat is not an error: the database answers "existing" and the person is told. */
export async function linkPlanFile(_prev: ProjectActionState, fd: FormData): Promise<ProjectActionState & { notice?: string }> {
  const p = linkSchema.safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0]?.path[0] === "fileId" ? "Choose a file." : firstIssue(p.error) };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("proj_dp_link_file" as never, { p_project_id: p.data.projectId, p_target_type: p.data.targetType, p_target_id: p.data.targetId, p_file_id: p.data.fileId, p_role: p.data.role } as never);
  if (error) return fail(error.message);
  refreshProjects(p.data.projectId);
  const r = (data ?? {}) as { id?: string; existing?: boolean };
  return r.existing ? { error: null, id: r.id, notice: "That file is already attached here." } : { error: null, id: r.id, notice: "File attached." };
}

/** Remove ONE link. The stored file and its other links stay. */
export async function unlinkPlanFile(linkId: string): Promise<ProjectActionState> {
  if (!uuid.safeParse(linkId).success) return { error: "Missing file link." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("proj_dp_unlink_file" as never, { p_link_id: linkId } as never);
  if (error) return { error: friendlyProjectError(error.message) };
  refreshProjects();
  return { error: null };
}

export interface PlanFilePreview { kind: PreviewKind | null; url: string | null; name: string | null; mime: string | null; error: string | null }
const DENIED_TEXT = "This file is not available to you here.";
const deny = (error = DENIED_TEXT): PlanFilePreview => ({ kind: null, url: null, name: null, mime: null, error });

interface ExtrasForLinks {
  file_links?: { file_id?: string }[];
  inputs?: { received_file_id?: string | null; events?: { file_id?: string | null }[] }[];
}

/**
 * A short-lived (60 s) URL for ONE file shown on a plan row, minted only when somebody clicks. Order matters and nothing is revealed before it passes:
 *  1. the caller's OWN session reads the file row (row security: another project's file, a restricted file for a non-manager and a deleted file are not returned);
 *  2. the caller's own session reads the plan's extras (which list a file only when it is linked in this project AND the caller may open it) and the file must be one of them
 *     (a row link, an input's received file or an input event's file);
 *  3. only then does the admin client sign. Every refusal is the same words with no name, type or size, so a restricted file is not confirmed to exist.
 * `download` is for the Download button (the file saves under its name); the dialog's inline view uses none.
 */
export async function getPlanFilePreview(fileId: string, projectId: string, opts: { download?: boolean } = {}): Promise<PlanFilePreview> {
  if (!uuid.safeParse(fileId).success || !uuid.safeParse(projectId).success) return deny("Missing file.");
  const supabase = await createClient();
  const { data: file } = await supabase.from("proj_files").select("id, kind, label, original_name, url, storage_path, mime_type, deleted_at").eq("id", fileId).eq("project_id", projectId).maybeSingle();
  if (!file || file.deleted_at) return deny();
  const { data: extras, error: extrasError } = await supabase.rpc("proj_dp_os_extras" as never, { p_project_id: projectId } as never);
  if (extrasError) return deny(/not found/i.test(extrasError.message) ? DENIED_TEXT : "The file could not be checked just now. Try again.");
  const e = (extras ?? {}) as ExtrasForLinks;
  const linked = (e.file_links ?? []).some((l) => l.file_id === fileId)
    || (e.inputs ?? []).some((i) => i.received_file_id === fileId || (i.events ?? []).some((v) => v.file_id === fileId));
  if (!linked) return deny();

  const name = file.label ?? file.original_name ?? "File";
  if (file.kind === "link" || file.url) {
    // A link is a stored address the person already sees in the project's files; it is not a signed URL.
    return file.url ? { kind: "link", url: file.url, name, mime: null, error: null } : deny();
  }
  if ((file.kind as string) === "cloud") {
    // A Microsoft file linked in the plan (the plan list above already applied the pilot/switch/visibility rule for THIS caller). The open is the same exact-revision open used for task files: the database re-checks
    // the person, the item is read by id and must still be the recorded revision, and the temporary address goes to the browser only (never stored, never logged).
    const a = await getCloudFileAddress(projectId, fileId).catch(() => null) as { ok?: boolean; address?: unknown; message?: unknown } | null;
    if (!a) return deny("The file could not be opened. Nothing was changed. Try again.");
    if (a.ok !== true) return deny(typeof a.message === "string" && a.message ? a.message : "The file could not be opened.");
    if (typeof a.address !== "string" || !a.address) return deny("The file could not be opened.");
    return { kind: "other", url: a.address, name, mime: null, error: null };
  }
  if (!file.storage_path) return deny();
  // A restricted or evidence file kept in Microsoft (Microsoft-only mode): the exact recorded revision, after the checks above. Unreadable refuses; no reference = an older file.
  const inMs = await storedLookup("proj-files", file.storage_path);
  if (inMs === "unreadable") return deny("The file could not be opened just now. Try again.");
  if (inMs !== "none") { const o = await storedOpen(inMs, file.storage_path, !!opts.download); return o.url ? { kind: previewKind(file.mime_type), url: o.url, name, mime: file.mime_type ?? null, error: null } : deny(o.error ?? undefined); }
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUrl(file.storage_path, 60, opts.download ? { download: file.original_name ?? true } : undefined);
  if (error || !data) return deny("The file could not be opened.");
  return { kind: previewKind(file.mime_type), url: data.signedUrl, name, mime: file.mime_type ?? null, error: null };
}
