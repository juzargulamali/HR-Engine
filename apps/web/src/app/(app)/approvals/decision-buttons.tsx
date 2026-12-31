"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decideApproval } from "@/lib/actions/approvals";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { getWriteState, lostSave, useLostSave, useWritesHeld, type LostSave } from "@/lib/pwa/write-tracker";

/** `reasonRequired` is for leave requests: a rejection needs a short reason the person can read (the database refuses it otherwise, 20270126001800). */
export function DecisionButtons({ approvalId, reasonRequired = false, coverOnly = false }: { approvalId: string; reasonRequired?: boolean; /** The manager's step when HR decides afterwards. */ coverOnly?: boolean }) {
  const [pendingT, startTransition] = useTransition();
  // Off while a save of unknown outcome has not been compared with the server: a decision is never sent twice by accident.
  const held = useWritesHeld();
  const pending = pendingT || held;
  const [error, setError] = useState<string | null>(null);
  // A lost answer. While it is being checked the page-wide notice says so (the row may be gone afterwards); if the row is still here once checked, it says so itself.
  const [lost, setLost] = useState<LostSave | null>(null);
  const status = useLostSave(lost, (phase) => phase !== "checking" && phase !== "elsewhere");
  const shown = error ?? (status && status.phase !== "checking" && status.phase !== "elsewhere" ? (status.phase === "checked" ? "Your decision wasn’t saved. You can try again." : status.text) : null);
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
    if (!window.confirm(coverOnly ? "Confirm team cover for this absence? HR makes the final decision." : "Approve this request?")) return;
    const before = getWriteState().holdId;
    startTransition(async () => {
      setLost(null);
      try {
        settle(await decideApproval({ approvalId, decision: "approved" }));
      } catch {
        setLost(lostSave("your decision", before));
      }
    });
  }

  function confirmReject() {
    if (reasonRequired && reason.trim().length < 3) {
      setError("Give a short reason (3 to 500 characters) before rejecting. Nothing was rejected.");
      return;
    }
    setError(null);
    const before = getWriteState().holdId;
    startTransition(async () => {
      setLost(null);
      try {
        if (settle(await decideApproval({ approvalId, decision: "rejected", comments: reason.trim() || undefined }))) setRejecting(false);
      } catch {
        setLost(lostSave("your decision", before));
      }
    });
  }

  if (rejecting) {
    return (
      <div className="flex flex-col items-end gap-1.5">
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={reasonRequired ? "Reason for rejecting (required, shown to the requester)" : "Reason for rejecting (shown to the requester)"}
          aria-label={reasonRequired ? "Reason for rejecting (required, shown to the requester)" : "Reason for rejecting (shown to the requester)"}
          required={reasonRequired}
          maxLength={reasonRequired ? 500 : undefined}
          rows={2}
          className="w-64"
        />
        {reasonRequired ? <p className="w-64 text-sm text-muted-foreground">The person reads this. No confidential or medical details.</p> : null}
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
          {coverOnly ? "Confirm cover" : "Approve"}
        </Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => setRejecting(true)}>
          Reject
        </Button>
      </div>
      {shown ? <p className="text-sm text-destructive">{shown}</p> : null}
    </div>
  );
}
