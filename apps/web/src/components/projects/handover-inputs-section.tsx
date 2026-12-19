import { LoadError } from "@/components/workspace/states";
import { loadHandoverInputs } from "@/lib/projects/handover-inputs-data";
import { HandoverInputsList } from "./handover-inputs-list";

/** The chosen inputs of one handover for the receiving PM, and after acceptance for every member. A refusal shows nothing here (the database decided); a failed read says so. */
export async function HandoverInputsSection({ handoverId, canReceive, retryHref }: { handoverId: string; canReceive: boolean; retryHref: string }) {
  const r = await loadHandoverInputs(handoverId, undefined, true);
  if (r.kind === "denied") return null;
  return (
    <section aria-label="Files from Sales" className="space-y-2" data-testid="handover-inputs">
      <h3 className="text-sm font-semibold">Files from Sales</h3>
      {r.kind === "failed"
        ? <LoadError what="the files from Sales" retryHref={retryHref} note="Nothing was changed. Ask Sales if you need them before this loads." />
        : <HandoverInputsList inputs={r.inputs} canReceive={canReceive} asProject />}
    </section>
  );
}
