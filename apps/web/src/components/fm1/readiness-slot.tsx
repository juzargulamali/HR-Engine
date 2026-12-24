import { getJobFolderView } from "@/lib/actions/fm1Container";
import { loadFm2Delivery, loadFm2Gate, loadFm2Items } from "@/lib/fm2/data";
import { deliveryText } from "@/lib/fm2/model";
import { Fm1JobFolder } from "./job-folder";
import { Fm1Readiness } from "./readiness";

/** Read-only mount for the project completion page: the job folder panel (move to Completed, reopen) and the three separate readiness facts. Three reads (delivery, documents, job folder), no Microsoft call; nothing here changes the completion form. */
export async function Fm1CompletionSlot({ projectId }: { projectId: string }) {
  const [move, documents, delivery, gate] = await Promise.all([
    getJobFolderView("project", projectId).catch(() => ({ mode: "failed" as const })),
    loadFm2Items("project", projectId, { limit: 50 }),
    loadFm2Delivery(projectId),
    loadFm2Gate(projectId),
  ]);
  if (move.mode === "off" || move.mode === "legacy") return null;
  return (
    <div className="space-y-3" data-testid="fm1-completion-slot">
      <Fm1Readiness gate={gate} documents={documents} move={move} deliveryText={deliveryText(delivery)} />
      <Fm1JobFolder kind="project" scopeId={projectId} view={move} />
    </div>
  );
}
