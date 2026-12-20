"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decideApproval } from "@/lib/actions/approvals";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useInterruptedText, useWritesHeld } from "@/lib/pwa/write-tracker";

export function DecisionButtons({ approvalId }: { approvalId: string }) {
  const [pendingT, startTransition] = useTransition();
  // Off while a save of unknown outcome has not been compared with the server: a decision is never sent twice by accident.
  const held = useWritesHeld();
  const pending = pendingT || held;
  const [error, setError] = useState<string | null>(null);
  const [interrupted, setInterrupted] = useState<string | null>(null);
  const interruptedText = useInterruptedText(interrupted);
  const shown = error ?? interruptedText;
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const router = useRouter();

  // A step that is no longer open (the request was withdrawn, or decided elsewhere): reload the list with one line saying why the row went.
  // A call that throws (the save was interrupted) is handled by the callers: the write tracker holds the buttons until the page has re-read.
  function settle(result: { error: string | null; stale?: "withdrawn" | "closed" }): boolean {
    if (result.stale) {
      router.replace(`/approvals?updated=${result.stale}`);
      return false;
    }
    setError(result.error);
    return !result.error;
  }

  function approve() {
    if (!window.confirm("Approve this request?")) return;
    startTransition(async () => {
      setInterrupted(null);
      try {
        settle(await decideApproval({ approvalId, decision: "approved" }));
      } catch {
        setInterrupted("your decision");
      }
    });
  }

  function confirmReject() {
    startTransition(async () => {
      setInterrupted(null);
      try {
        if (settle(await decideApproval({ approvalId, decision: "rejected", comments: reason.trim() || undefined }))) setRejecting(false);
      } catch {
        setInterrupted("your decision");
      }
    });
  }

  if (rejecting) {
    return (
      <div className="flex flex-col items-end gap-1.5">
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Reason for rejecting (shown to the requester)"
          rows={2}
          className="w-64"
        />
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setRejecting(false)}>
            Cancel
          </Button>
          <Button size="sm" variant="destructive" disabled={pending} onClick={confirmReject}>
            Confirm reject
          </Button>
        </div>
        {shown ? <p className="text-sm text-destructive">{shown}</p> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <Button size="sm" disabled={pending} onClick={approve}>
          Approve
        </Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => setRejecting(true)}>
          Reject
        </Button>
      </div>
      {shown ? <p className="text-sm text-destructive">{shown}</p> : null}
    </div>
  );
}
