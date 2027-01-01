import { LoadError } from "@/components/workspace/states";
import { Muted, Panel } from "@/components/projects/parts";
import { listRemovedFiles } from "@/lib/actions/projectFileGovernance";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatDateTime } from "@/lib/projects/format";
import { AssigneeControls, RestoreFileButton } from "./file-governance-client";

/**
 * The Project Manager's view of who may work on the files (colleagues from any company) and of the files that were removed and can come back. Shown to the manager only; a failed read says it could not load.
 * Reading is done as the signed-in person, so the database decides (proj_file_assignees_list / proj_files_removed_list answer the manager only).
 */
export async function FileGovernancePanel({ projectId, people, finished }: { projectId: string; people: { id: string; name: string }[]; finished: boolean }) {
  const supabase = (await createClient()) as unknown as SupabaseClient;       // the two functions are new in row 132 and not in the generated types yet
  const [removed, assignees] = await Promise.all([listRemovedFiles(projectId), supabase.rpc("proj_file_assignees_list", { p_project: projectId })]);
  const assigned = ((assignees.data ?? []) as { user_id: string; name: string | null; eligible: boolean }[]).map((a) => ({ id: a.user_id, name: a.name ?? "Unnamed", eligible: a.eligible }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="Colleagues working on files" description="Anyone you add can open and add working files for this project, whatever their company. It gives no other access to the project."
        hint={<>They stop being able to open files as soon as you stop them, when they leave the company, or when their account is deactivated. Site-only technicians are handled from the assignment, not here.</>}>
        {assignees.error ? <LoadError what="the people working on files" retryHref={`/projects/${projectId}/documents`} note="This is not an empty list." />
          : finished ? <Muted>This project is finished. No one can be added.</Muted>
          : <AssigneeControls projectId={projectId} people={people} assigned={assigned} />}
      </Panel>
      <Panel title="Removed files" description="Only you can remove or restore files. A removed file is kept and can come back while the project is open.">
        {removed.error !== null ? <LoadError what="the removed files" retryHref={`/projects/${projectId}/documents`} note="This is not an empty list." />
          : removed.files.length === 0 ? <Muted>No files have been removed.</Muted>
          : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {removed.files.map((f) => (
                <li key={f.fileId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0"><span className="block break-words font-medium">{f.name ?? "Untitled"}</span><span className="text-os-ui text-muted-foreground">Removed {formatDateTime(f.removedAt)}</span></span>
                  {finished ? null : <RestoreFileButton projectId={projectId} fileId={f.fileId} label={f.name ?? "file"} />}
                </li>
              ))}
            </ul>
          )}
      </Panel>
    </div>
  );
}
