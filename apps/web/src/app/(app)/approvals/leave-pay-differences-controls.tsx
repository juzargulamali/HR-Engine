"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { confirmLeavePayFindingAsHr, resolveLeavePayFinding, withdrawCarriedCorrection, type LeavePayFindingState } from "@/lib/actions/leavePayFindings";
import { requestPayrollReleaseException } from "@/lib/actions/payrollReleaseException";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";
import { InfoHint } from "@/components/ui/info-hint";

const initialState: LeavePayFindingState = { error: null };

// Sent from onSubmit rather than the form's action: React resets a form after its action, so a refused save would clear what was typed.
function useKeptForm(formAction: (data: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(e.currentTarget);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    startTransition(() => formAction(data));
  };
}

export type SettleChoice = "no_difference" | "settled_on_run" | "underpaid" | "recover";
const CHOICE_WORDS: Record<SettleChoice, string> = {
  no_difference: "No pay difference: the figures stand",
  settled_on_run: "The run was prepared again and now shows this leave",
  underpaid: "The employee was underpaid: carry my figure to the next payroll",
  recover: "An amount is to be recovered from pay: carry my figure to the next payroll",
};

/** Finance settles one finding. Every figure is the Finance person's own statement; nothing is worked out for them. */
export function SettleLeavePayFinding({ findingId, month, choices, proposed }: {
  findingId: string; month: string; choices: SettleChoice[];
  proposed?: { finding: string; amount: number | null; currency: string | null; reason: string | null; authorisation: string | null };
}) {
  const [state, formAction, pending] = useActionState(resolveLeavePayFinding, initialState);
  const send = useKeptForm(formAction);
  const start = proposed && (proposed.finding === "underpaid" || proposed.finding === "recover") && choices.includes(proposed.finding) ? proposed.finding : "";
  const [choice, setChoice] = useState<string>(start);
  const figure = choice === "underpaid" || choice === "recover";
  const id = `settle-${findingId}`;
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`settle-finding-${findingId}`}>
      <input type="hidden" name="findingId" value={findingId} />
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-finding`}>What you found</Label>
        <Select id={`${id}-finding`} name="finding" value={choice} onChange={(e) => setChoice(e.target.value)} required>
          <option value="">Select…</option>
          {choices.map((c) => <option key={c} value={c}>{CHOICE_WORDS[c]}</option>)}
        </Select>
      </div>
      {figure ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-amount`}>Amount (your own figure)</Label>
              <Input id={`${id}-amount`} name="amount" inputMode="decimal" defaultValue={proposed?.amount ?? ""} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-currency`}>Currency paid on that run</Label>
              <Input id={`${id}-currency`} name="currency" maxLength={3} placeholder="AED" defaultValue={proposed?.currency ?? ""} required />
            </div>
          </div>
          {choice === "recover" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-auth`}>Who authorised the recovery</Label>
              <Input id={`${id}-auth`} name="authorisation" maxLength={500} defaultValue={proposed?.authorisation ?? ""} required />
            </div>
          ) : null}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="paymentConfirmed" value="true" className="mt-1" />
            <span>I have confirmed with whoever pays that {month} was paid. Sent is not paid: the app holds no payment confirmation.</span>
          </label>
        </>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-reason`}>Reason</Label>
        <Input id={`${id}-reason`} name="reason" maxLength={500} defaultValue={figure ? proposed?.reason ?? "" : ""} key={figure ? "figure" : "plain"} required />
      </div>
      {figure ? (
        <p className="text-xs text-muted-foreground">Carried to the next payroll only once HR has confirmed how this leave is recorded.<InfoHint label="how a carried figure appears" className="ml-1">It appears once, as a locked line, on the next payroll run, and is checked and approved like any other line.</InfoHint></p>
      ) : null}
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}

/** Finance withdraws a carried figure whose source is wrong. The line on a draft goes with it; an approved run is never changed. */
export function WithdrawCarriedCorrection({ adjustmentId, onRun }: { adjustmentId: string; onRun: "none" | "draft" | "waiting" }) {
  const [state, formAction, pending] = useActionState(withdrawCarriedCorrection, initialState);
  const send = useKeptForm(formAction);
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`withdraw-correction-${adjustmentId}`}>
      <input type="hidden" name="adjustmentId" value={adjustmentId} />
      <div className="space-y-1.5">
        <Label htmlFor={`withdraw-reason-${adjustmentId}`}>If this figure is wrong: why it is withdrawn</Label>
        <Input id={`withdraw-reason-${adjustmentId}`} name="reason" maxLength={500} required />
      </div>
      <p className="text-xs text-muted-foreground">
        {onRun === "waiting"
          ? "This figure is on a payroll run that is with Finance or the executive. Withdrawing it stops that run from being forwarded or approved; it must be returned and prepared again."
          : onRun === "draft" ? "This figure is on a draft payroll run. Withdrawing it removes its line from that draft."
          : "This figure is not on a payroll run yet."} The withdrawn figure stays on record. You can then record the right one here, and it is checked again in full.
      </p>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? "Withdrawing…" : "Withdraw this figure"}</Button>
    </form>
  );
}

/** HR confirms or disputes how the leave is recorded. HR sees no amount and decides none. */
export function ClassifyLeaveForPay({ findingId }: { findingId: string }) {
  const [state, formAction, pending] = useActionState(confirmLeavePayFindingAsHr, initialState);
  const send = useKeptForm(formAction);
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`classify-finding-${findingId}`}>
      <input type="hidden" name="findingId" value={findingId} />
      <div className="space-y-1.5">
        <Label htmlFor={`classify-note-${findingId}`}>Note (needed to dispute)</Label>
        <Input id={`classify-note-${findingId}`} name="note" maxLength={500} />
        <p className="text-xs text-muted-foreground">Finance reads this note. No medical or private details.</p>
      </div>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="confirmed" size="sm" disabled={pending}>Confirm: recorded correctly</Button>
        <Button type="submit" name="decision" value="disputed" size="sm" variant="outline" disabled={pending}>Dispute</Button>
      </div>
    </form>
  );
}

/**
 * Finance asks for an exception to send the approved, unsent run as approved (row 97). It releases nothing by itself: the CEO or the CTO
 * decides on the run page. HR and Finance settle first; this is for when Finance still wants to send the unchanged approved figures.
 */
export function RequestSendException({ runId }: { runId: string }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const id = `exception-${runId}`;
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPending(true); setError(null);
    const r = await requestPayrollReleaseException({ runId, reason });
    setPending(false);
    if (r.error) { setError(r.error); return; }
    setDone(r.already ? "This request was already recorded. Nothing new was saved." : "Requested. The CEO or the CTO decides on the payroll run.");
  };
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`request-exception-${runId}`}>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-reason`}>Request an exception to send as approved: your reason</Label>
        <Input id={`${id}-reason`} name="reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required />
      </div>
      <p className="text-xs text-muted-foreground">
        This sends nothing by itself. The CEO or the CTO approves or declines it on <Link className="underline" href={`/payroll/${runId}`}>the payroll run</Link>. The difference stays open and Finance and HR still reconcile it after payment.
      </p>
      {done ? <Alert data-testid="exception-requested">{done}</Alert> : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Button type="submit" size="sm" variant="outline" disabled={pending || done !== null || reason.trim().length < 3}>{pending ? "Requesting…" : "Request an exception to send as approved"}</Button>
    </form>
  );
}
