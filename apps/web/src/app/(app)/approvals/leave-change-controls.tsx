"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decideLeaveChange, sendLeaveChangeToManager, type LeaveChangeResult } from "@/lib/actions/leaveChange";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const LOST = "The connection was lost, so it is not known whether this was saved. Nothing is saved twice. Reload the page to see where it stands before trying again.";

/**
 * The assigned manager approves or rejects a change to approved leave. For unused days after the leave started, approving is the
 * manager's confirmation: a note saying what is confirmed is required, and HR checks it before any day is returned. What was typed is
 * kept when the decision is refused.
 */
export function DecideLeaveChange({ approvalId, kind }: { approvalId: string; kind: "cancel" | "amend" | "return_unused" }) {
  const router = useRouter();
  const uid = useId();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  const confirms = kind === "return_unused";

  const decide = (decision: "approved" | "rejected") => {
    if (busy.current) return;
    if (decision === "approved" && confirms && note.trim().length < 3) return setError("Say what you are confirming: which days were not taken and how you know. HR checks it before any day is returned.");
    if (decision === "rejected" && note.trim().length < 3) return setError("Give a reason for not approving. The employee reads it.");
    busy.current = true;
    setError(null);
    startTransition(async () => {
      let out: LeaveChangeResult & { stale?: boolean };
      try {
        out = await decideLeaveChange({ approvalId, decision, note: note.trim() || undefined });
      } catch {
        busy.current = false;
        setError(LOST);
        return;
      }
      busy.current = false;
      if (out.stale) {
        router.replace("/approvals?updated=closed");
        return;
      }
      if (out.error) return setError(out.error);
      setSaved(decision === "approved" ? (confirms ? "Confirmed. HR now checks it; nothing is returned until HR has approved it." : "Approved. The change was applied once.") : "Not approved. The leave was kept exactly as it was.");
      router.refresh();
    });
  };

  if (saved) return <Alert data-testid={`leave-change-decided-${approvalId}`}>{saved}</Alert>;
  return (
    <div className="space-y-2" data-testid={`decide-leave-change-${approvalId}`}>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-note`}>{confirms ? "What you are confirming (required to confirm; a reason is required to reject)" : "Note (a reason is required to reject)"}</Label>
        <Textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} className="min-h-20" />
      </div>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" size="sm" className="min-h-11" disabled={pending} onClick={() => decide("approved")}>{pending ? "Saving…" : confirms ? "Confirm unused days" : kind === "cancel" ? "Approve cancellation" : "Approve new dates"}</Button>
        <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={pending} onClick={() => decide("rejected")}>Reject</Button>
      </div>
    </div>
  );
}

/** HR Admin: send a waiting change to the person who decides this employee's leave now. HR decides nothing by this. */
export function SendLeaveChangeToManager({ changeId }: { changeId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  const send = () => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    startTransition(async () => {
      let out: LeaveChangeResult;
      try {
        out = await sendLeaveChangeToManager(changeId);
      } catch {
        busy.current = false;
        setError(LOST);
        return;
      }
      busy.current = false;
      if (out.error) return setError(out.error);
      setSaved(out.saved ?? "Sent.");
      router.refresh();
    });
  };
  if (saved) return <Alert>{saved}</Alert>;
  return (
    <div className="space-y-2">
      <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={pending} onClick={send} data-testid={`send-leave-change-${changeId}`}>{pending ? "Sending…" : "Send to the current manager"}</Button>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
    </div>
  );
}
