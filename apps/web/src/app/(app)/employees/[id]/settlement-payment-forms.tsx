"use client";

import { useActionState, useId } from "react";
import { answerSettlementPayment, raiseSettlementCorrection, reviewSettlementCorrection, type SettlementActionState } from "@/lib/actions/finalSettlement";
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
        <Textarea id={`${id}-note`} name="note" rows={2} maxLength={500} defaultValue={state.values?.note ?? ""} aria-label={`What you checked, or the reference, for ${label}`} />
      </div>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Recording…" : "Record answer"}</Button>
    </form>
  );
}

function Note({ name, text, label, value }: { name: string; text: string; label: string; value: string | undefined }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{text}</Label>
      <Textarea id={id} name={name} rows={2} maxLength={500} defaultValue={value ?? ""} aria-label={`${text} for ${label}`} />
    </div>
  );
}

/** Flags a wrong yes or no. It changes nothing by itself: the claim is held until a second Finance person checks it. */
export function CorrectAnswerForm({ employeeId, answerId, label }: { employeeId: string; answerId: string; label: string }) {
  const [state, action, pending] = useActionState(raiseSettlementCorrection, initial);
  return (
    <form action={action} className="space-y-2" data-testid="settlement-correct-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="answerId" value={answerId} />
      <Note name="reason" text="Why the recorded answer is wrong" label={label} value={state.values?.reason} />
      <Note name="evidence" text="The reference, or what you checked" label={label} value={state.values?.evidence} />
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? "Raising…" : "Raise correction and hold"}</Button>
    </form>
  );
}

const OUTCOMES = [["verified", "Verify the change"], ["rejected", "Reject it"], ["unsure", "Unsure or part paid: keep held"]] as const;

export function ReviewCorrectionForm({ employeeId, correctionId, label, needsReconciliation }: { employeeId: string; correctionId: string; label: string; needsReconciliation: boolean }) {
  const [state, action, pending] = useActionState(reviewSettlementCorrection, initial);
  return (
    <form action={action} className="space-y-2" data-testid="settlement-review-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="correctionId" value={correctionId} />
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="sr-only">{`Check the correction for ${label}`}</legend>
        {OUTCOMES.map(([value, text]) => (
          <label key={value} className="flex min-h-9 items-center gap-2">
            <input type="radio" name="outcome" value={value} required defaultChecked={state.values?.outcome === value} />
            <span>{text}</span>
          </label>
        ))}
      </fieldset>
      <Note name="note" text="What you checked" label={label} value={state.values?.note} />
      {needsReconciliation ? <Note name="reconciliation" text="What you reconciled for the records shown (needed to verify)" label={label} value={state.values?.reconciliation} /> : null}
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success">{state.ok}</Alert> : null}
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Recording…" : "Record check"}</Button>
    </form>
  );
}
