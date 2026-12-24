"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { reconcileContainer, retryMove } from "@/lib/actions/fm1Container";
import type { JobFolderView } from "@/lib/m365/fm1/types";
import { CONFIRM_TEXT, Fm1MoveDialog } from "./move-dialog";
import { guidanceText } from "./guidance";

type T = NonNullable<Extract<JobFolderView, { mode: "container" }>["openTransition"]>;
const WORD: Record<string, string> = { planned: "Planned, not confirmed", confirmed: "Confirmed, not started", moving: "Moving", needs_review: "Needs review", moved_verified: "Moved and checked" };

/** The open move of this job folder: where it stands, how many tries, the one sentence that says what happens next, and the guarded retry or the manager's review. A retry first checks where the folder really is. */
export function Fm1TransitionStatus({ transition, containerId }: { transition: T; containerId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [reconfirm, setReconfirm] = useState(false);       // QA3: the documentation changed after the person confirmed: the same move dialog reads the plan again and confirms again
  const [again, setAgain] = useState(false);
  const retry = () => start(async () => { setMsg(null); const r = await retryMove(transition.id); setMsg({ ok: r.ok, text: guidanceText(r) }); setReconfirm(!r.ok && r.code === "reconfirm"); router.refresh(); });
  const canRetry = transition.state === "confirmed" || transition.state === "moving";
  return (
    <div className="space-y-2 rounded-md border border-dashed p-2 text-xs" data-testid="fm1-transition">
      <p><span className="font-medium">Move: </span><span data-testid="fm1-transition-state">{WORD[transition.state] ?? transition.state}</span>{transition.attempts > 0 ? <span className="text-muted-foreground"> ({transition.attempts} {transition.attempts === 1 ? "try" : "tries"})</span> : null}</p>
      <p data-testid="fm1-transition-guidance">{transition.guidance}</p>
      {!transition.confirmed && transition.state === "planned" ? <p className="text-muted-foreground">It starts only when a person confirms it.</p> : null}
      <div className="flex flex-wrap gap-2">
        {canRetry && transition.confirmed ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={retry}>Check and retry</Button> : null}
        {reconfirm && transition.state === "confirmed" ? <Button type="button" size="sm" disabled={pending} onClick={() => setAgain(true)} data-testid="fm1-reconfirm">Review the checks again</Button> : null}
      </div>
      {msg ? <Alert variant={msg.ok ? "default" : "destructive"} role={msg.ok ? "status" : "alert"}>{msg.text}</Alert> : null}
      {again ? /* mounted fresh each time: the plan is read again and nothing is ticked */ <Fm1MoveDialog open onClose={() => { setAgain(false); setReconfirm(false); }} containerId={containerId} kind={transition.kind} destinationLabel="Review the checks again" /> : null}
    </div>
  );
}

/** A folder that was renamed or moved outside the OS (or whose move needs a look): a manager accepts it where it is, with the checks they made. Others see who decides and that files stay paused. */
export function Fm1ReviewFolder({ containerId, canConfirm }: { containerId: string; canConfirm: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [review, setReview] = useState(false);
  const [ticks, setTicks] = useState({ activeEditing: false, linkedMedia: false, accessBoundary: false, documents: false });
  const reconcile = () => start(async () => { setMsg(null); const r = await reconcileContainer(containerId, ticks); setMsg({ ok: r.ok, text: guidanceText(r) }); if (r.ok) setReview(false); router.refresh(); });
  return (
    <div className="space-y-2 text-xs">
      {canConfirm ? <Button type="button" size="sm" variant="outline" onClick={() => setReview(true)}>Review this folder</Button> : <p className="text-muted-foreground" data-testid="fm1-review-manager">A manager reviews this. Files for this job stay paused until then.</p>}
      {msg ? <Alert variant={msg.ok ? "default" : "destructive"} role={msg.ok ? "status" : "alert"} data-testid="fm1-review-msg">{msg.text}</Alert> : null}
      <Modal open={review} onClose={() => setReview(false)} title="Review the job folder" description="Confirm only what you have checked. Nothing is moved by this; the folder is accepted where it is.">
        <fieldset className="space-y-2 text-xs" disabled={pending}>
          {(Object.keys(ticks) as (keyof typeof ticks)[]).map((k) => <label key={k} className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={ticks[k]} onChange={(e) => setTicks((t) => ({ ...t, [k]: e.target.checked }))} /><span>{CONFIRM_TEXT[k]}</span></label>)}
        </fieldset>
        <div className="mt-3 flex justify-end gap-2"><Button type="button" variant="outline" size="sm" onClick={() => setReview(false)}>Cancel</Button><Button type="button" size="sm" disabled={pending || !Object.values(ticks).every(Boolean)} onClick={reconcile}>Accept this folder</Button></div>
      </Modal>
    </div>
  );
}
