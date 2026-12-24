"use client";

import { useState, useTransition } from "react";
import { cancelLeaveRequest } from "@/lib/actions/leave";
import { Button } from "@/components/ui/button";

export function CancelRequestButton({ requestId, restoresBalance = false }: { requestId: string; restoresBalance?: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => {
          // Approved leave (only where the manager-approval rule is not installed in this environment): the database decides what happens.
          const confirmMessage = restoresBalance
            ? "Ask to cancel this approved leave? It stays booked and charged until your manager approves."
            : "Withdraw this leave request? It has not been decided yet, so it is withdrawn at once.";
          if (!window.confirm(confirmMessage)) return;
          startTransition(async () => {
            const result = await cancelLeaveRequest(requestId);
            setError(result.error);
          });
        }}
      >
        {pending ? "Cancelling…" : "Cancel"}
      </Button>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
