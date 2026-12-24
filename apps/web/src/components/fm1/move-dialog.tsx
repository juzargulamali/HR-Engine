"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { confirmAndRunMove, planMove } from "@/lib/actions/fm1Container";
import type { ConfirmationKey, MovePlan, TransitionKind } from "@/lib/m365/fm1/types";
import { guidanceText } from "./guidance";

/** What each human confirmation means. A check the OS cannot make by itself is a recorded person's confirmation, never assumed. */
export const CONFIRM_TEXT: Record<ConfirmationKey, string> = {
  activeEditing: "I have checked that nobody is editing files in this folder right now (including from a synced computer).",
  linkedMedia: "I have checked that linked Adobe media does not depend on the current folder location.",
  accessBoundary: "I have checked that the people who can open this folder still match who should see it.",
  documents: "I have checked the required documents, or the approved exceptions, are in place.",
};

/**
 * Plan, review and confirm one folder move. The plan is fetched when the dialog opens (no change is made by planning). The person sees the destination and what is still outstanding, ticks only the
 * checks the server requires, and the move runs once. This moves the Microsoft folder only: it is not a backup or an archive and says so.
 */
export function Fm1MoveDialog({ open, onClose, containerId, kind, destinationLabel }: { open: boolean; onClose: () => void; containerId: string; kind: TransitionKind; destinationLabel: string }) {
  const router = useRouter();
  const [plan, setPlan] = useState<MovePlan | null>(null);
  const [load, setLoad] = useState<"loading" | "ready" | "refused">("loading");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ticks, setTicks] = useState<Partial<Record<ConfirmationKey, boolean>>>({});
  const [note, setNote] = useState("");
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    planMove(containerId, kind).then((r) => { if (!live) return; if (r.ok && r.plan) { setPlan(r.plan); setLoad("ready"); } else { setLoad("refused"); setMsg({ ok: false, text: guidanceText(r) }); } })
      .catch(() => { if (live) { setLoad("refused"); setMsg({ ok: false, text: "The move plan could not load. Nothing was changed. Try again." }); } });
    return () => { live = false; };
  }, [open, containerId, kind]);

  const need = plan?.requires ?? [];
  const allTicked = need.every((k) => ticks[k] === true);
  const run = () => {
    if (!plan) return;
    start(async () => {
      setMsg(null);
      const c = { activeEditing: ticks.activeEditing === true, linkedMedia: ticks.linkedMedia === true, accessBoundary: ticks.accessBoundary === true, documents: ticks.documents === true, ...(note.trim() ? { note: note.trim() } : {}) };
      const r = await confirmAndRunMove(plan.transitionId, c);
      setMsg({ ok: r.ok, text: guidanceText(r) });
      if (r.ok && r.state === "moved") setDone(true);
      router.refresh();
    });
  };

  return (
    <Modal open={open} onClose={onClose} title={destinationLabel} description="This moves the job folder in Microsoft. It does not copy, back up or archive anything.">
      <div className="space-y-3 text-sm" data-testid="fm1-move-dialog">
        {load === "loading" ? <p role="status" data-testid="fm1-move-loading" className="text-muted-foreground">Checking what is outstanding. No actions are available yet.</p> : null}
        {plan ? (
          <>
            <dl className="grid gap-1 text-xs sm:grid-cols-[auto_1fr]">
              <dt className="text-muted-foreground">From</dt><dd className="font-mono break-all" data-testid="fm1-from">{plan.fromPath}</dd>
              <dt className="text-muted-foreground">To</dt><dd className="font-mono break-all" data-testid="fm1-to">{plan.toPath}</dd>
            </dl>
            <p className="text-xs text-muted-foreground" data-testid="fm1-owner-step">Who can open each folder is read from Microsoft and recorded before and after the move. The owner must confirm the approved audience.</p>
            {plan.risks.length ? <div data-testid="fm1-risks"><p className="font-medium">Still outstanding</p><ul className="list-disc pl-4 text-xs">{plan.risks.map((r) => <li key={r.code}>{r.text}</li>)}</ul></div> : <p className="text-xs text-muted-foreground" data-testid="fm1-no-risks">Nothing outstanding was found.</p>}
            {!done ? (
              <fieldset className="space-y-2" disabled={pending}>
                <legend className="font-medium">Confirm before moving</legend>
                {need.map((k) => (
                  <label key={k} className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 size-4" checked={ticks[k] === true} onChange={(e) => setTicks((t) => ({ ...t, [k]: e.target.checked }))} /><span>{CONFIRM_TEXT[k]}</span></label>
                ))}
                <label className="block text-xs"><span className="mb-1 block text-muted-foreground">Note (optional)</span><Textarea value={note} maxLength={300} rows={2} onChange={(e) => setNote(e.target.value)} /></label>
              </fieldset>
            ) : null}
          </>
        ) : null}
        {msg ? <Alert variant={msg.ok ? "success" : "destructive"} role={msg.ok ? "status" : "alert"} data-testid="fm1-move-msg">{msg.text}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{done ? "Close" : "Cancel"}</Button>
          {plan && !done ? <Button type="button" size="sm" disabled={pending || !allTicked} onClick={run}>{pending ? "Moving…" : "Confirm and move"}</Button> : null}
        </div>
      </div>
    </Modal>
  );
}
