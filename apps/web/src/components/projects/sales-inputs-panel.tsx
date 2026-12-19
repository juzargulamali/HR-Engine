import { LoadError } from "@/components/workspace/states";
import { Panel, Muted } from "@/components/projects/parts";
import { HandoverInputsList } from "@/components/projects/handover-inputs-list";
import { loadProjectSalesInputs } from "@/lib/projects/handover-inputs-data";

/**
 * "Files from Sales" on a project: the drawings and brief Sales chose, with their language and (for a later change) the Project Manager's review. Shown on Project Files, the Tracker
 * and Work, always the same list. Active for everyone on the project from the moment the handover was accepted; nothing commercial is ever in it. Absent for a project that
 * did not come from a Sales handover.
 */
export async function SalesInputsPanel({ projectId, isPm, retryHref }: { projectId: string; isPm: boolean; retryHref: string }) {
  const r = await loadProjectSalesInputs(projectId);
  if (r.kind === "none") return null;
  if (r.kind === "failed") return <Panel title="Files from Sales" description="The drawings and brief Sales handed over."><LoadError what="the files from Sales" retryHref={retryHref} note="Nothing was changed." /></Panel>;
  const awaiting = r.inputs.filter((i) => i.reviewState === "awaiting_review").length;
  return (
    <Panel title="Files from Sales" description="The drawings and brief Sales handed over. Active for the whole team since the handover was accepted. Priced and commercial documents are never here.">
      {awaiting > 0 && isPm ? <p className="mb-2 text-sm font-medium text-amber-900" role="status" data-testid="sales-inputs-awaiting">{awaiting} later change{awaiting === 1 ? "" : "s"} from Sales {awaiting === 1 ? "is" : "are"} waiting for your review. The earlier files stay available until you review.</p> : null}
      {r.inputs.length === 0 ? <Muted>Sales has not shared any files for this project.</Muted> : <HandoverInputsList asProject inputs={r.inputs} canReceive={isPm} canReview={isPm} />}
    </Panel>
  );
}
