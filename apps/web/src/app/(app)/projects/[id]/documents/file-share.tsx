import { LoadError } from "@/components/workspace/states";
import { Muted, Panel } from "@/components/projects/parts";
import { listFileShares } from "@/lib/actions/projectFileGovernance";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ShareFileForm, type ShareFileChoice, type ShareRow } from "./file-share-client";

/**
 * D7: share one file outside the company. Shown only to a person the database allows to share for this project (the Project Manager, or a Sales employee the Project Manager allowed) and only while the company
 * has sharing switched on; when it is off nothing is drawn, so ordinary staff never see it. A failed read says it could not load; it is never shown as "no shares".
 */
export async function FileSharePanel({ projectId, finished }: { projectId: string; finished: boolean }) {
  const supabase = (await createClient()) as unknown as SupabaseClient;
  const allowed = await supabase.rpc("proj_file_share_allowed", { p_project: projectId });
  if (allowed.error || allowed.data !== true) return null;
  const files = await supabase.from("proj_files").select("id, original_name").eq("project_id", projectId).eq("kind", "cloud").eq("purpose", "document").is("deleted_at", null).order("original_name").limit(200);
  if (files.error) return <Panel title="Share a file outside the company"><LoadError what="the files" retryHref={`/projects/${projectId}/documents`} note="This is not an empty list." /></Panel>;
  const choices: ShareFileChoice[] = ((files.data ?? []) as { id: string; original_name: string }[]).map((f) => ({ id: f.id, name: f.original_name }));
  const history: ShareRow[] = []; let failed = false;
  for (const f of choices) {
    const r = await listFileShares(f.id);
    if (r.error !== null) { failed = true; break; }
    for (const s of r.shares) history.push({ ...s, fileId: f.id, fileName: f.name });
  }
  history.sort((a, b) => b.expiresAt.localeCompare(a.expiresAt));
  return (
    <Panel title="Share a file outside the company" description="One file, one named person, view only, for 7 days. They get a copy of the version you review here; later edits are never seen by them."
      hint={<>The link opens only for the person you name and stops on the end date. You can end it at any time. Nothing is shared unless Microsoft 365 confirms that only that person can open it.</>}>
      {finished ? <Muted>This project is finished. Existing shares can still be ended, but nothing new can be shared.</Muted> : null}
      {failed ? <LoadError what="the sharing history" retryHref={`/projects/${projectId}/documents`} note="This is not an empty list." /> : null}
      <ShareFileForm projectId={projectId} files={choices} history={history} historyFailed={failed} canShare={!finished} />
    </Panel>
  );
}
