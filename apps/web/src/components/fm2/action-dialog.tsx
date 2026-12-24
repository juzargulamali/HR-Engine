"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { assignItem, attachItemFile, decideException, explainException, requestException, setItemOutcome } from "@/lib/actions/fm2Accountability";
import { fm2ItemContext } from "@/lib/fm2/model";
import type { Fm2ExceptionKind, Fm2Item, Fm2Outcome } from "@/lib/fm2/types";

export type Person = { id: string; name: string };
export type FileChoice = { id: string; name: string };
export type ActionMode = "assign" | "attach" | "outcome" | "exception" | "decide";
const TITLE: Record<ActionMode, string> = { assign: "Owner, due date and next step", attach: "Attach a file", outcome: "Record the outcome", exception: "Ask for an exception", decide: "Decide the exception" };
const STALE = /changed by someone else|removed from the list by someone else/i;

/** One dialog for every item action. The server decides who may do what and says so in words; a refusal is shown here and nothing is silently dropped. A stale item (someone else changed it) refreshes the page. */
export function Fm2ActionDialog({ mode, item, people, files, onClose }: { mode: ActionMode; item: Fm2Item; people?: Person[]; files?: FileChoice[]; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [owner, setOwner] = useState(item.ownerId ?? "");
  const [due, setDue] = useState(item.due ?? "");
  const [next, setNext] = useState(item.nextAction ?? "");
  const [fileId, setFileId] = useState("");
  const [outcome, setOutcome] = useState<Fm2Outcome>("not_applicable");
  const [kind, setKind] = useState<Fm2ExceptionKind>("not_applicable");
  const [reason, setReason] = useState("");
  // What an exception DOES is shown before it is asked for or decided (the database's own words; an accepted "missing" stays missing and still blocks completion). No text means no approval.
  const [explained, setExplained] = useState<{ kind: Fm2ExceptionKind; text: string | null } | null>(null);
  const explain: string | null | "loading" = explained?.kind === kind ? explained.text : "loading";   // loading until the text for the CHOSEN kind has arrived
  useEffect(() => {
    if (mode !== "exception") return undefined;
    let live = true;
    explainException(kind).then((r) => { if (live) setExplained({ kind, text: r.text }); }).catch(() => { if (live) setExplained({ kind, text: null }); });
    return () => { live = false; };
  }, [mode, kind]);
  const effect = mode === "decide" ? (item.excEffect ?? null) : mode === "exception" ? (explain === "loading" ? null : explain) : null;
  const base = { scope: item.scope, scopeId: item.scopeId, itemId: item.id } as const;
  const rev = { ...base, expectedRevision: item.revision };

  const submit = (decision?: boolean) => start(async () => {
    setErr(null);
    let r: { error: string | null };
    if (mode === "assign") r = await assignItem({ ...rev, ...(owner && owner !== item.ownerId ? { ownerId: owner } : {}), ...(due && due !== item.due ? { due } : {}), ...(next.trim() !== (item.nextAction ?? "") && next.trim() ? { nextAction: next.trim() } : {}) });
    else if (mode === "attach") r = fileId ? await attachItemFile({ ...rev, fileId }) : { error: "Choose a file first." };
    else if (mode === "outcome") r = await setItemOutcome({ ...rev, outcome, ...(outcome !== "open" ? { reason: reason.trim() } : {}) });
    else if (mode === "exception") r = await requestException({ ...rev, kind, reason: reason.trim() });
    else r = await decideException({ ...base, approve: decision === true, ...(reason.trim() ? { reason: reason.trim() } : {}) });
    if (r.error) { setErr(STALE.test(r.error) ? `${r.error} The list has been refreshed.` : r.error); if (STALE.test(r.error)) router.refresh(); return; }
    router.refresh(); onClose();
  });
  const needsReason = mode === "exception" || (mode === "outcome" && outcome !== "open");
  return (
    <Modal open onClose={onClose} title={TITLE[mode]} description={fm2ItemContext(item)}>
      <form className="space-y-3 text-sm" onSubmit={(e) => { e.preventDefault(); if (mode !== "decide") submit(); }} data-testid={`fm2-dialog-${mode}`}>
        {mode === "assign" ? (<>
          {people ? <div className="space-y-1"><Label htmlFor="fm2-owner">Responsible person</Label><Select id="fm2-owner" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Not chosen</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></div> : null}
          <div className="space-y-1"><Label htmlFor="fm2-due">Due date</Label><Input id="fm2-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="fm2-next">Next step</Label><Input id="fm2-next" value={next} maxLength={200} onChange={(e) => setNext(e.target.value)} /></div>
        </>) : null}
        {mode === "attach" ? (files && files.length ? <div className="space-y-1"><Label htmlFor="fm2-file">File</Label><Select id="fm2-file" value={fileId} onChange={(e) => setFileId(e.target.value)}><option value="">Choose a file</option>{files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select><p className="text-xs text-muted-foreground">One file for this item. For more files, use another item.</p></div> : <p className="text-xs text-muted-foreground" data-testid="fm2-no-files">There is no file to attach yet. Add the file to the record first, then attach it here.</p>) : null}
        {mode === "outcome" ? <div className="space-y-1"><Label htmlFor="fm2-outcome">Outcome</Label><Select id="fm2-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value as Fm2Outcome)}><option value="not_applicable">Not applicable</option><option value="missing_confirmed">Confirmed missing</option><option value="open">Back to open</option></Select></div> : null}
        {mode === "exception" ? <div className="space-y-1"><Label htmlFor="fm2-kind">What do you ask for?</Label><Select id="fm2-kind" value={kind} onChange={(e) => setKind(e.target.value as Fm2ExceptionKind)}><option value="not_applicable">This is not needed for this job</option><option value="missing_accepted">Go ahead without this file</option><option value="deadline_extended">Give more time</option></Select><p className="text-xs text-muted-foreground">A manager other than you and the person responsible decides.</p></div> : null}
        {needsReason || mode === "decide" ? <div className="space-y-1"><Label htmlFor="fm2-reason">{mode === "decide" ? "Reason (needed to decline)" : "Reason"}</Label><Textarea id="fm2-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div> : null}
        {mode === "exception" || mode === "decide" ? (effect ? <Alert role="status" data-testid="fm2-exception-effect"><strong>What this does: </strong>{effect}</Alert> : mode === "exception" && explain === "loading" ? <p className="text-xs text-muted-foreground" role="status">Loading what this exception does…</p> : <Alert variant="warning" role="status" data-testid="fm2-exception-effect-missing">What this exception does could not be shown, so it is not offered. Nothing was changed.</Alert>) : null}
        {err ? <Alert variant="destructive" role="alert" data-testid="fm2-dialog-error">{err}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          {mode === "decide" ? <><Button type="button" variant="outline" size="sm" disabled={pending || !reason.trim()} onClick={() => submit(false)}>Decline</Button><Button type="button" size="sm" disabled={pending || !effect} onClick={() => submit(true)}>Approve</Button></>
            : <Button type="submit" size="sm" disabled={pending || (needsReason && !reason.trim()) || (mode === "exception" && !effect)}>{pending ? "Saving…" : "Save"}</Button>}
        </div>
      </form>
    </Modal>
  );
}
