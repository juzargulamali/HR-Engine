"use client";

import { useActionState } from "react";
import { checkExitLeaveTaken, recordExitLeaveTaken, type ExitLeaveActionState } from "@/lib/actions/exitLeave";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const initial: ExitLeaveActionState = { error: null };

function Result({ state }: { state: ExitLeaveActionState }) {
  return (
    <>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}
    </>
  );
}

export function RecordDaysTakenForm({ employeeId, requestId, lastDay, charged, chargedRecovery = 0, maxTaken, label, again, recordId, rowState }: {
  employeeId: string; requestId: string; lastDay: string; charged: number; chargedRecovery?: number; maxTaken: number; label: string; again: boolean; recordId: string | null; rowState: string;
}) {
  const [state, action, pending] = useActionState(recordExitLeaveTaken, initial);
  const id = `exit-leave-${requestId}`;
  return (
    <form action={action} className="space-y-3" aria-label={`Days taken: ${label}`} data-testid="exit-leave-record-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="lastDay" value={lastDay} />
      <input type="hidden" name="charged" value={charged} />
      <input type="hidden" name="expectedRecord" value={recordId ?? ""} />
      <input type="hidden" name="expectedState" value={rowState} />
      <div className="max-w-xs space-y-1.5">
        <Label htmlFor={`${id}-days`}>Days actually taken through the last day (0 to {maxTaken})</Label>
        <Input id={`${id}-days`} name="daysTaken" type="number" min={0} max={maxTaken} step={0.5} required defaultValue={state.values?.daysTaken ?? ""} />
      </div>
      {chargedRecovery > 0 ? (
        <div className="max-w-xs space-y-1.5">
          <Label htmlFor={`${id}-recovery`}>Of the days not taken, how many were Recovery Leave (optional)</Label>
          <Input id={`${id}-recovery`} name="restoreRecovery" type="number" min={0} max={chargedRecovery} step={0.5} defaultValue={state.values?.restoreRecovery ?? ""} />
          <p className="text-sm text-muted-foreground">{chargedRecovery} day(s) of this booking came from Recovery Leave. Those not taken are recorded and not returned. Blank takes Annual Leave first.</p>
        </div>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-reason`}>What this is based on</Label>
        <Textarea id={`${id}-reason`} name="reason" rows={2} required minLength={5} maxLength={1000} defaultValue={state.values?.reason ?? ""} />
      </div>
      <Result state={state} />
      <Button type="submit" size="sm" variant={again ? "outline" : "default"} disabled={pending}>{pending ? "Saving…" : again ? "Record again" : "Record days taken"}</Button>
    </form>
  );
}

export function CheckDaysTakenForm({ employeeId, recordId, label }: { employeeId: string; recordId: string; label: string }) {
  const [state, action, pending] = useActionState(checkExitLeaveTaken, initial);
  const id = `exit-check-${recordId}`;
  return (
    <form action={action} className="space-y-3" aria-label={`Finance check: ${label}`} data-testid="exit-leave-check-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="recordId" value={recordId} />
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-note`}>Note (optional)</Label>
        <Textarea id={`${id}-note`} name="note" rows={2} maxLength={1000} defaultValue={state.values?.note ?? ""} />
      </div>
      <Result state={state} />
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Recording…" : "I checked this: apply the adjustment"}</Button>
    </form>
  );
}
