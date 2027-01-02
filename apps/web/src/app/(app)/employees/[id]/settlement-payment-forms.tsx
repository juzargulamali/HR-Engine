"use client";

import { useActionState, useId } from "react";
import { answerSettlementPayment, type SettlementActionState } from "@/lib/actions/finalSettlement";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const initial: SettlementActionState = { error: null };
const CHOICES = [["paid", "Yes, paid"], ["unpaid", "No, unpaid"], ["unsure", "Unsure"]] as const;

/** Finance: was this one reimbursement already paid? The database decides who may answer and keeps every answer. */
export function SettlementPaymentAnswerForm({ employeeId, statementId, claimId, label, unpaidBlocked }: { employeeId: string; statementId: string; claimId: string; label: string; unpaidBlocked: string | null }) {
  const [state, action, pending] = useActionState(answerSettlementPayment, initial);
  const id = useId();
  return (
    <form action={action} className="space-y-2" data-testid="settlement-payment-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="statementId" value={statementId} />
      <input type="hidden" name="claimId" value={claimId} />
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="sr-only">{`Has the reimbursement of ${label} already been paid?`}</legend>
        {CHOICES.map(([value, text]) => (
          <label key={value} className="flex min-h-9 items-center gap-2">
            <input type="radio" name="answer" value={value} required disabled={value === "unpaid" && Boolean(unpaidBlocked)} defaultChecked={state.values?.answer === value} />
            <span>{text}</span>
          </label>
        ))}
      </fieldset>
      {unpaidBlocked ? <p className="text-muted-foreground">{unpaidBlocked}</p> : null}
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-note`}>What you checked, or the reference (needed for yes or no)</Label>
        <Textarea id={`${id}-note`} name="note" rows={2} maxLength={500} defaultValue={state.values?.note ?? ""} />
      </div>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Recording…" : "Record answer"}</Button>
    </form>
  );
}
