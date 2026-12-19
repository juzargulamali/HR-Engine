"use client";

import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getHandoverInputUrl, receiveHandoverInput, reviewHandoverInput, selectHandoverInput, withdrawHandoverInput } from "@/lib/actions/handoverInputs";
import type { HandoverInput, OfferableFile } from "@/lib/projects/handover-inputs-data";
import { formatDateTime } from "@/components/sales/format";

const size = (n: number | null) => (n == null ? "" : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const STATE_NOTE = { withdrawn: "Withdrawn by Sales", unavailable: "File no longer available" } as const;
const LANG = { en: "English", ar: "Arabic", both: "English and Arabic" } as const;

/** Read side: the chosen inputs for the receiving project manager and, after acceptance, every member. Open issues a short link only after the database allows it. */
export function HandoverInputsList({ inputs, canReceive, canReview = false, asProject = false }: { inputs: HandoverInput[]; canReceive: boolean; canReview?: boolean; asProject?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const open = (id: string) => start(async () => { setError(null); const r = await getHandoverInputUrl(id, asProject); if (r.url) window.open(r.url, "_blank", "noopener"); else setError(r.error ?? "The file could not be opened."); });
  const review = (id: string) => start(async () => { setError(null); const r = await reviewHandoverInput(id); if (r.error) setError(r.error); });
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
              <p className="text-xs"><span className="rounded bg-muted px-1.5 py-0.5" data-testid="input-language">{LANG[i.language]}</span>{i.reviewState === "awaiting_review" ? <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">Later change: review it before the team uses it</span> : null}{i.reviewState === "reviewed" ? <span className="ml-1.5 text-muted-foreground">Later change, reviewed</span> : null}</p>
              {i.replaces && i.reviewState !== "awaiting_review" ? <p className="text-xs text-muted-foreground">Replaces an earlier file. The earlier file is kept below.</p> : null}
              {i.replacedBy ? <p className="text-xs text-muted-foreground" data-testid="input-replaced">A newer file replaces this one{inputs.find((n) => n.id === i.replacedBy)?.reviewState === "awaiting_review" ? ", once its review is done" : ""}. This one is kept for reference.</p> : null}
              {i.state !== "available" ? <p className="text-xs text-destructive">{STATE_NOTE[i.state]}</p> : null}
            </div>
            <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end">
              <Button type="button" size="sm" className="min-h-10 sm:min-h-8" variant="outline" disabled={pending || i.state !== "available"} onClick={() => open(i.id)}>Open</Button>
              {canReview && i.reviewState === "awaiting_review" && i.state === "available" ? <Button type="button" size="sm" className="min-h-10 sm:min-h-8" disabled={pending} onClick={() => review(i.id)}>Review this change</Button> : null}
              {canReceive && !i.receivedAt && i.state === "available" ? <Button type="button" size="sm" className="min-h-10 sm:min-h-8" disabled={pending} onClick={() => receive(i.id)}>Mark received</Button> : null}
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
  const [lang, setLang] = useState<Record<string, "en" | "ar" | "both">>({});
  const [repl, setRepl] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const chosenFiles = new Set(chosen.filter((c) => c.state !== "withdrawn").map((c) => c.fileId));
  const share = (fileId: string) => start(async () => { setError(null); const r = await selectHandoverInput(opportunityId, handoverId, fileId, !!confirm[fileId], lang[fileId] ?? "both", repl[fileId] || null); if (r.error) setError(r.error); });
  const withdraw = (id: string) => start(async () => { setError(null); const r = await withdrawHandoverInput(opportunityId, id); if (r.error) setError(r.error); });
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Receiving: {receivers}. Only files classified as the client brief or a technical document appear here, and you choose only ones that are safe for the whole project team. Unclassified files, priced orders, quotations, proposals and authorising emails stay on the enquiry. Nothing is chosen unless you choose it, and a changed drawing needs a new choice.</p>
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
        offerable.filter((f) => !chosenFiles.has(f.id)).length === 0 ? <p className="text-sm text-muted-foreground">No other file classified as a brief is available. Upload a separately prepared technical copy on the Files tab and classify it as a brief first.</p> : (
          <ul className="divide-y rounded-md border">
            {offerable.filter((f) => !chosenFiles.has(f.id)).map((f) => (
              <li key={f.id} className="space-y-2 p-3 text-sm">
                <p className="font-medium">{f.label} <span className="text-xs font-normal text-muted-foreground">{size(f.sizeBytes)}</span></p>
                <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 h-4 w-4" checked={!!confirm[f.id]} onChange={(e) => setConfirm((p) => ({ ...p, [f.id]: e.target.checked }))} />
                  <span>I confirm this exact file ({f.name}, {size(f.sizeBytes)}) is a clean technical copy with no prices, and everyone assigned to the project ({receivers}) may see it. I have checked its contents: the system cannot detect prices inside a file.</span></label>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label>Language <select aria-label={`Language of ${f.label}`} className="ml-1 h-8 rounded-md border bg-background px-1" value={lang[f.id] ?? "both"} onChange={(e) => { const v = e.target.value as "en" | "ar" | "both"; setLang((p) => ({ ...p, [f.id]: v })); setRepl((p) => { const cur = chosen.find((c) => c.id === p[f.id]); return cur && cur.language !== v ? { ...p, [f.id]: "" } : p; }); }}><option value="both">English and Arabic</option><option value="en">English</option><option value="ar">Arabic</option></select></label>
                  {chosen.some((c) => c.state !== "withdrawn" && c.language === (lang[f.id] ?? "both")) ? <label>Replaces <select aria-label={`Replaced by ${f.label}`} className="ml-1 h-8 rounded-md border bg-background px-1" value={repl[f.id] ?? ""} onChange={(e) => setRepl((p) => ({ ...p, [f.id]: e.target.value }))}><option value="">A new file (replaces nothing)</option>{chosen.filter((c) => c.state !== "withdrawn" && c.language === (lang[f.id] ?? "both")).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label> : null}
                </div>
                <Button type="button" size="sm" disabled={pending || !confirm[f.id]} onClick={() => share(f.id)}>Share with project</Button>
              </li>
            ))}
          </ul>
        )
      ) : <p className="text-xs text-muted-foreground">{readOnlyReason ?? "Files can be chosen while the handover is a draft, waiting for clarification, or accepted (a later file is a change the project manager reviews)."}</p>}
    </div>
  );
}
