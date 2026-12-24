import { getJobFolderView } from "@/lib/actions/fm1Container";
import { createClient } from "@/lib/supabase/server";
import { Fm1ActivationFolders, type ConfirmedActivation } from "./activation-folders";
import { Fm1JobFolder } from "./job-folder";

/** Confirmed (released, not removed) activations of a project, read as the signed-in person. A failed read shows no button (nothing is invented); the job folder panel itself is unaffected. */
async function confirmedActivations(projectId: string): Promise<ConfirmedActivation[]> {
  try {
    const { data, error } = await (await createClient()).from("proj_dp_items").select("id, title").eq("project_id", projectId).is("removed_at", null).not("released_at", "is", null).order("sort_order").limit(50);
    return error ? [] : ((data ?? []) as { id: string; title: string }[]).map((a) => ({ id: a.id, title: a.title }));
  } catch { return []; }
}

/** Server wrapper: one database read (no Microsoft call), then the client panel. This is the only line a page needs to mount the job folder. Renders nothing when the feature is off. */
export async function Fm1JobFolderSlot({ kind, scopeId }: { kind: "enquiry" | "project"; scopeId: string }) {
  const view = await getJobFolderView(kind, scopeId).catch(() => ({ mode: "failed" as const, message: undefined }));
  const activations = kind === "project" && view.mode === "container" && view.state === "ready" ? await confirmedActivations(scopeId) : [];
  return <><Fm1JobFolder kind={kind} scopeId={scopeId} view={view} />{activations.length ? <Fm1ActivationFolders projectId={scopeId} activations={activations} /> : null}</>;
}
