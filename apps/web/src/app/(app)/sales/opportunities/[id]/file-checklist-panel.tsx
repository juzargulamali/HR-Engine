import { Panel } from "./parts";
import { LoadError } from "@/components/workspace/states";
import { WorkspaceControls } from "@/components/files/workspace-controls";
import { Fm1JobFolderSlot } from "@/components/fm1/job-folder-slot";
import { Fm2SalesFiles } from "@/components/fm2/sales-files";
import { getWorkspaceView } from "@/lib/actions/fileWorkspace";
import { loadFileRequests } from "@/lib/crm/file-requests-data";
import { createClient } from "@/lib/supabase/server";
import { FileChecklistList } from "./file-checklist-list";
import type { OppView } from "./view";

/**
 * The documents the team has asked the client for: what, where it stands, who chases it and the next step. Every Sales member of the company can read it; only the owner or a
 * founder changes it (the database repeats that rule). A received item points at the file already on the enquiry, so nothing is uploaded twice.
 */
export async function FileChecklistPanel({ view }: { view: OppView }) {
  const { opp, detail, ctx, canEdit, isLost, failed } = view;
  const [requests, workspace] = await Promise.all([loadFileRequests(opp.id), getWorkspaceView("enquiry", opp.id)]);
  // The state of each attached Microsoft file (current / changed / missing / unknown, from crm_file_cloud_states). A failed read is reported (cloudFailed), never shown as empty or "current".
  let cloud: Record<string, string> = {}; let cloudFailed = false;
  if (workspace.mode === "ready") {
    try {
      const { data, error } = await ((await createClient()) as unknown as { rpc: (f: string, a: object) => PromiseLike<{ data: unknown; error: unknown }> }).rpc("crm_file_cloud_states", { p_opportunity: opp.id });
      if (error || !Array.isArray(data)) cloudFailed = true;
      else cloud = Object.fromEntries((data as { file_id: string; state: string }[]).filter((c) => c && typeof c.file_id === "string" && typeof c.state === "string").map((c) => [c.file_id, c.state]));
    } catch { cloudFailed = true; }
  }
  const retry = `/sales/opportunities/${opp.id}?tab=proposals`;
  return (
    <Panel title="Documents to collect" description="What the team has asked the client for, where each document stands, who is chasing it and what happens next.">
      {requests.kind === "failed" ? <LoadError what="the document checklist" retryHref={retry} note="Nothing was changed." /> : (
        <FileChecklistList
          opportunityId={opp.id} requests={requests.requests} canEdit={canEdit && !isLost}
          files={failed.has("files") ? [] : detail.files.filter((f) => f.kind !== "link").map((f) => ({ id: f.id, name: f.label ?? f.original_name ?? "File", purpose: f.purpose ?? null, cloud: f.kind === "cloud" }))}
          people={view.people} personName={Object.fromEntries(view.people.map((p) => [p.id, p.name]))} currentUserId={ctx.userId} cloud={cloud} cloudFailed={cloudFailed} cloudReady={workspace.mode === "ready" && workspace.canOpen} />
      )}
      <div className="mt-4"><WorkspaceControls kind="enquiry" scopeId={opp.id} view={workspace} /></div>
      <div className="mt-4 empty:hidden"><Fm1JobFolderSlot kind="enquiry" scopeId={opp.id} /></div>
      <div className="mt-4 empty:hidden"><Fm2SalesFiles opportunityId={opp.id} people={view.people.map((p) => ({ id: p.id, name: p.name }))} files={failed.has("files") ? [] : detail.files.filter((f) => f.kind !== "link").map((f) => ({ id: f.id, name: f.label ?? f.original_name ?? "File" }))} /></div>
    </Panel>
  );
}
