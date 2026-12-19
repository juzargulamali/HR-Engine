"use client";

import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getHandoverInputUrl, receiveHandoverInput, selectHandoverInput, withdrawHandoverInput } from "@/lib/actions/handoverInputs";
import type { HandoverInput, OfferableFile } from "@/lib/projects/handover-inputs-data";
import { formatDateTime } from "@/components/sales/format";

const size = (n: number | null) => (n == null ? "" : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const STATE_NOTE = { withdrawn: "Withdrawn by Sales", unavailable: "File no longer available" } as const;

/** Read side: the chosen inputs for the receiving project manager and, after acceptance, every member. Open issues a short link only after the database allows it. */
export function HandoverInputsList({ inputs, canReceive }: { inputs: HandoverInput[]; canReceive: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const open = (id: string) => start(async () => { setError(null); const r = await getHandoverInputUrl(id); if (r.url) window.open(r.url, "_blank", "noopener"); else setError(r.error ?? "The file could not be opened."); });
  const receive = (id: string) => start(async () => { setError(null); const r = await receiveHandoverInput(id); if (r.error) setError(r.error); });
  if (inputs.length === 0) return <p className="text-sm text-muted-foreground">Sales has not chosen any files for this handover. Ask Sales for the drawings and brief you need.</p>;
  return (
    <div className="space-y-2">
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
      <ul className="divide-y rounded-md border">
        {inputs.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div className="min-w-0">
              <p className="truncate font-medium">{i.label}</p>
              <p className="text-xs text-muted-foreground">{[i.name !== i.label ? i.name : null, size(i.sizeBytes), `chosen ${formatDateTime(i.selectedAt)}`, i.receivedAt ? `received ${formatDateTime(i.receivedAt)}` : "not marked received"].filter(Boolean).join(" · ")}</p>
              {i.state !== "available" ? <p className="text-xs text-destructive">{STATE_NOTE[i.state]}</p> : null}
            </div>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" disabled={pending || i.state !== "available"} onClick={() => open(i.id)}>Open</Button>
              {canReceive && !i.receivedAt && i.state === "available" ? <Button type="button" size="sm" disabled={pending} onClick={() => receive(i.id)}>Mark received</Button> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Sales side: nothing is ticked by default; each file needs its own audience confirmation. */
export function HandoverInputsChooser({ opportunityId, handoverId, offerable, chosen, receivers, editable, readOnlyReason }: {
  opportunityId: string; handoverId: string; offerable: OfferableFile[]; chosen: HandoverInput[]; receivers: string; editable: boolean; readOnlyReason?: string | null;
}) {
  const [confirm, setConfirm] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const chosenFiles = new Set(chosen.filter((c) => c.state !== "withdrawn").map((c) => c.fileId));
  const share = (fileId: string) => start(async () => { setError(null); const r = await selectHandoverInput(opportunityId, handoverId, fileId, !!confirm[fileId]); if (r.error) setError(r.error); });
  const withdraw = (id: string) => start(async () => { setError(null); const r = await withdrawHandoverInput(opportunityId, id); if (r.error) setError(r.error); });
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Receiving: {receivers}. Choose only files that are safe for the whole project team: a drawing, the client brief or a technical specification. Priced orders, quotations, proposals and authorising emails stay on the enquiry, even if a file is labelled brief. Nothing is chosen unless you choose it, and a changed drawing needs a new choice.</p>
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
      {chosen.filter((c) => c.state !== "withdrawn").length > 0 ? (
        <ul className="divide-y rounded-md border">
          {chosen.filter((c) => c.state !== "withdrawn").map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <span className="min-w-0 truncate">{c.label} <span className="text-xs text-muted-foreground">{c.receivedAt ? `received ${formatDateTime(c.receivedAt)}` : "not yet received"}{c.state === "unavailable" ? " · file no longer available" : ""}</span></span>
              {editable ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => withdraw(c.id)}>Withdraw</Button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No files chosen yet.</p>}
      {editable ? (
        offerable.filter((f) => !chosenFiles.has(f.id)).length === 0 ? <p className="text-sm text-muted-foreground">No other uploaded drawing, brief or picture is available. Upload a separately prepared technical copy on the Files tab first.</p> : (
          <ul className="divide-y rounded-md border">
            {offerable.filter((f) => !chosenFiles.has(f.id)).map((f) => (
              <li key={f.id} className="space-y-2 p-3 text-sm">
                <p className="font-medium">{f.label} <span className="text-xs font-normal text-muted-foreground">{size(f.sizeBytes)}</span></p>
                <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 h-4 w-4" checked={!!confirm[f.id]} onChange={(e) => setConfirm((p) => ({ ...p, [f.id]: e.target.checked }))} />
                  <span>I confirm this file is safe for everyone assigned to the project to see. It is not a priced or commercial original.</span></label>
                <Button type="button" size="sm" disabled={pending || !confirm[f.id]} onClick={() => share(f.id)}>Share with project</Button>
              </li>
            ))}
          </ul>
        )
      ) : <p className="text-xs text-muted-foreground">{readOnlyReason ?? "Files can be chosen while the handover is a draft or waiting for clarification."}</p>}
    </div>
  );
}
