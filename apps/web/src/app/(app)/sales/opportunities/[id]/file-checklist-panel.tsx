import { Panel } from "./parts";
import { LoadError } from "@/components/workspace/states";
import { WorkspaceControls } from "@/components/files/workspace-controls";
import { getWorkspaceView } from "@/lib/actions/fileWorkspace";
import { loadFileRequests } from "@/lib/crm/file-requests-data";
import { FileChecklistList } from "./file-checklist-list";
import type { OppView } from "./view";

/**
 * The documents the team has asked the client for: what, where it stands, who chases it and the next step. Every Sales member of the company can read it; only the owner or a
 * founder changes it (the database repeats that rule). A received item points at the file already on the enquiry, so nothing is uploaded twice.
 */
export async function FileChecklistPanel({ view }: { view: OppView }) {
  const { opp, detail, ctx, canEdit, isLost, failed } = view;
  const [requests, workspace] = await Promise.all([loadFileRequests(opp.id), getWorkspaceView("enquiry", opp.id)]);
  const retry = `/sales/opportunities/${opp.id}?tab=proposals`;
  return (
    <Panel title="Documents to collect" description="What the team has asked the client for, where each document stands, who is chasing it and what happens next.">
      {requests.kind === "failed" ? <LoadError what="the document checklist" retryHref={retry} note="Nothing was changed." /> : (
        <FileChecklistList
          opportunityId={opp.id} requests={requests.requests} canEdit={canEdit && !isLost}
          files={failed.has("files") ? [] : detail.files.filter((f) => f.kind === "file").map((f) => ({ id: f.id, name: f.label ?? f.original_name ?? "File" }))}
          people={view.people} personName={Object.fromEntries(view.people.map((p) => [p.id, p.name]))} currentUserId={ctx.userId} />
      )}
      <div className="mt-4"><WorkspaceControls kind="enquiry" scopeId={opp.id} view={workspace} /></div>
    </Panel>
  );
}
