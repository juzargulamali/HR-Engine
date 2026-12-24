"use client";

import { useActionState, useState } from "react";
import { decidePayChange, withdrawPayChange, type PayChangeDecisionState } from "@/lib/actions/employmentChanges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert } from "@/components/ui/alert";

const initialState: PayChangeDecisionState = { error: null };

function Result({ state }: { state: PayChangeDecisionState }) {
  if (state.error) return <Alert variant="destructive">{state.error}</Alert>;
  if (state.saved) return <Alert role="status">{state.saved}</Alert>;
  return null;
}

/**
 * The second person approves or declines a pay change someone else prepared. The note stays as typed after a refusal; declining needs a
 * reason. When pay moved after the change was prepared it cannot be approved as it stands, so only Decline is offered.
 */
export function DecidePayChange({ approvalId, employeeId, stale }: { approvalId: string; employeeId: string; stale: boolean }) {
  const [state, formAction, pending] = useActionState(decidePayChange, initialState);
  const [note, setNote] = useState("");
  return (
    <form action={formAction} className="space-y-2" data-testid={`decide-pay-change-${approvalId}`}>
      <input type="hidden" name="approvalId" value={approvalId} />
      <input type="hidden" name="employeeId" value={employeeId} />
      <div className="space-y-1.5">
        <Label htmlFor={`pay-note-${approvalId}`}>Note (needed to decline)</Label>
        <Input id={`pay-note-${approvalId}`} name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </div>
      <Result state={state} />
      <div className="flex flex-wrap gap-2">
        {stale ? null : <Button type="submit" name="decision" value="approved" size="sm" disabled={pending}>Approve</Button>}
        <Button type="submit" name="decision" value="declined" size="sm" variant="outline" disabled={pending}>Decline</Button>
      </div>
    </form>
  );
}

/** The person who prepared a pay change takes it back before anyone decided it. Two steps, so a stray tap cannot withdraw it. */
export function WithdrawPayChange({ approvalId, employeeId }: { approvalId: string; employeeId: string }) {
  const [state, formAction, pending] = useActionState(withdrawPayChange, initialState);
  const [asking, setAsking] = useState(false);
  return (
    <form action={formAction} className="space-y-2" data-testid={`withdraw-pay-change-${approvalId}`}>
      <input type="hidden" name="approvalId" value={approvalId} />
      <input type="hidden" name="employeeId" value={employeeId} />
      <Result state={state} />
      {asking ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="destructive" size="sm" disabled={pending}>{pending ? "Withdrawing…" : "Yes, withdraw it"}</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setAsking(false)} disabled={pending}>Keep it</Button>
          <span className="text-xs text-muted-foreground">Nothing was in force, so nothing changes. It stays in the list as withdrawn.</span>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setAsking(true)}>Withdraw</Button>
      )}
    </form>
  );
}
