"use client";

import { useState, useTransition } from "react";
import { confirmLeaveAdvance } from "@/lib/actions/leave";
import { Button } from "@/components/ui/button";
import { advanceRecheckLine, dayCount, type AdvanceRecheck } from "@/lib/leave/requestPreview";

/**
 * HR Batch 1 round 2 (Q01), on the person's own waiting Annual Leave request: what a decision made now would meet. When the advance has grown since the request
 * was sent, the person confirms the new figure here (their explicit agreement); HR and the approver then decide. `undefined` = the read failed: said so.
 * "Waiting for HR to agree" and "HR did not agree" are already said by the waiting lines above, so they are not repeated.
 */
export function AdvanceRecheckNote({ requestId, recheck }: { requestId: string; recheck: AdvanceRecheck | null | undefined }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (recheck === undefined) {
    return <p className="text-sm text-destructive" data-testid="advance-recheck-failed">Could not load whether this request needs advance leave. Reload the page to try again.</p>;
  }
  if (!recheck || recheck.state === "covered" || recheck.state === "ready" || recheck.state === "hr_needed" || recheck.state === "hr_declined") return null;
  const line = advanceRecheckLine(recheck, "requester");
  const needed = recheck.advanceNeeded ?? 0;
  return (
    <div className="space-y-1" data-testid="advance-recheck">
      {line ? <p className="text-sm text-warning">{line}</p> : null}
      {recheck.state === "consent_needed" && needed > 0 && !done ? (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          data-testid="advance-recheck-confirm"
          onClick={() => {
            const question = `Ask for ${dayCount(needed)} of advance Annual Leave on this request? After it, ${dayCount(recheck.advanceAfter ?? needed)} of advance leave would be outstanding (the limit is ${dayCount(recheck.advanceLimit ?? 0)}). HR and your approver still decide. Nothing is taken off your balance now.`;
            if (!window.confirm(question)) return;
            startTransition(async () => {
              const result = await confirmLeaveAdvance(requestId, needed);
              setError(result.error);
              if (!result.error) setDone(true);
            });
          }}
        >
          {pending ? "Saving…" : `I am asking for ${dayCount(needed)} as advance leave`}
        </Button>
      ) : null}
      {done ? <p className="text-sm" data-testid="advance-recheck-done">Saved. HR now decides the advance, and your approver decides the request.</p> : null}
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}
