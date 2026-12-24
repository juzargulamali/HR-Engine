import { Alert } from "@/components/ui/alert";
import type { Fm2List } from "@/lib/fm2/types";
import { gateSentence } from "@/lib/fm2/gateText";
import type { CompletionGate } from "@/lib/m365/fm1/store";
import type { JobFolderView } from "@/lib/m365/fm1/types";

export type GateRead = { kind: "ok"; gate: CompletionGate } | { kind: "off" } | { kind: "failed" };

export const unresolvedCount = (l: Extract<Fm2List, { kind: "ok" }>) => l.items.filter((i) => i.status === "pending" || i.status === "awaiting_client" || i.status === "missing").length;

/** Delivery, documentation and readiness to move are three different facts and are shown as three separate lines. A fact that could not be read says so; it is never shown as done or as zero. */
export function Fm1Readiness({ documents, move, deliveryText, gate }: { documents: Fm2List; move: JobFolderView; deliveryText?: string; gate?: GateRead }) {
  if (move.mode === "off" || move.mode === "legacy") return null;
  // The documentation line is the database's ONE decision (the same answer the move uses). Blocked, unchecked and clear are said differently; "missing" is never used for a file that was not looked at.
  const doc = gate?.kind === "failed" ? "The documents could not load. Nothing was changed. Refresh the page to try again."
    : gate?.kind === "off" ? "Document tracking is not switched on here."
    : gate?.kind === "ok" ? `${gate.gate.state === "blocked" ? "Blocked: " : gate.gate.state === "unchecked" ? "Not yet checked: " : "Clear: "}${gateSentence(gate.gate)}`
    : documents.kind === "failed" ? "The documents could not load. Nothing was changed. Refresh the page to try again."
    : documents.kind === "off" ? "Document tracking is not switched on here."
    : (() => { const n = unresolvedCount(documents); return documents.total > documents.items.length ? `${n} of the first ${documents.items.length} required documents are still open. Open the project's files list to see the rest.` : n === 0 ? "All required documents are received or have an approved exception." : `${n} required ${n === 1 ? "document is" : "documents are"} still open.`; })();
  const ready = move.mode !== "container" ? "Readiness to move could not load. Nothing was changed."
    : move.openTransition ? "A move is already in progress for this job folder."
    : move.risks.length ? `Not ready to move: ${move.risks.map((r) => r.text).join(" ")}`
    : move.canPlan && move.destination ? `Ready to start: ${move.destination.label}. A person still confirms the checks first.`
    : "No move is available to you from here.";
  return (
    <section aria-label="Readiness" className="space-y-2 text-sm" data-testid="fm1-readiness">
      <dl className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-md border p-2"><dt className="text-xs font-medium text-muted-foreground">Delivery</dt><dd className="text-xs" data-testid="fm1-ready-delivery">{deliveryText ?? "Delivery is tracked in the Tracker, not here."}</dd></div>
        <div className="rounded-md border p-2"><dt className="text-xs font-medium text-muted-foreground">Documentation</dt><dd className="text-xs" data-testid="fm1-ready-docs">{doc}</dd></div>
        <div className="rounded-md border p-2"><dt className="text-xs font-medium text-muted-foreground">Readiness to move</dt><dd className="text-xs" data-testid="fm1-ready-move">{ready}</dd></div>
      </dl>
      {documents.kind === "failed" || gate?.kind === "failed" || move.mode === "failed" ? <Alert variant="destructive" role="alert">Some readiness information could not load. Treat it as unknown, not as complete.</Alert> : null}
      <p className="text-xs text-muted-foreground">Moving the job folder to Completed Projects only moves the Microsoft folder. It is not a backup and not an archive.</p>
    </section>
  );
}
