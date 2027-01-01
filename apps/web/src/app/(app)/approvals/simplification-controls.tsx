"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSafeForm } from "@/lib/roundA/useSafeForm";
import type { RoundAState } from "@/lib/actions/roundA";
import { clearAsManager, confirmDirect, decideOverdueLeave, decideOwnFinish, finishOwnFinish, moveToOtherFounder, proposeOwnFinish, reconcileAlerts, reconcileDirect, releaseDirect, repayReversal, reserveDirect, reviewReversal, unsureDirect, verifyAndApprove } from "@/lib/actions/simplification";

const button = "min-h-11 w-full sm:w-auto";
const Outcome = ({ state }: { state: RoundAState }) =>
  state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : state.done ? <p role="status" className="text-sm text-muted-foreground">{state.done}</p> : null;

type Server = (prev: RoundAState, data: FormData) => Promise<RoundAState>;
const HIDDEN = (fields: Record<string, string | number>) => Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);

/** One button, one call. */
function One({ server, what, label, fields, confirm, variant }: { server: Server; what: string; label: string; fields: Record<string, string | number>; confirm?: string; variant?: "outline" }) {
  const [state, submit, pending] = useSafeForm(server, what, confirm);
  return (
    <form onSubmit={submit} className="space-y-2">
      {HIDDEN(fields)}
      <Button type="submit" size="sm" variant={variant} className={button} disabled={pending}>{pending ? "Saving…" : label}</Button>
      <Outcome state={state} />
    </form>
  );
}

/** A reason with one or two actions. The typed text stays after a refusal. */
function WithReason({ server, what, fields, label, name = "reason", actions, min = 3, idKey }: {
  server: Server; what: string; fields: Record<string, string | number>; label: string; name?: string; min?: number; idKey: string;
  actions: { label: string; value?: [string, string]; variant?: "outline"; needsText?: boolean }[];
}) {
  const [state, submit, pending] = useSafeForm(server, what);
  const [text, setText] = useState("");
  return (
    <form onSubmit={submit} className="space-y-2">
      {HIDDEN(fields)}
      <Label htmlFor={`${idKey}-${name}`}>{label}</Label>
      <Textarea id={`${idKey}-${name}`} name={name} rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-col gap-2 sm:flex-row">
        {actions.map((a) => (
          <Button key={a.label} type="submit" size="sm" variant={a.variant} className={button} name={a.value?.[0]} value={a.value?.[1]} disabled={pending || (a.needsText !== false && text.trim().length < min)}>{a.label}</Button>
        ))}
      </div>
      <Outcome state={state} />
    </form>
  );
}

export const OwnFinishDecision = ({ id, revision }: { id: string; revision: number }) => (
  <WithReason server={decideOwnFinish} what="your decision" idKey={id} name="note" label="Note (needed to return it)" fields={{ proposalId: id, revision }}
    actions={[{ label: "Approve", value: ["decision", "approve"], needsText: false }, { label: "Return", value: ["decision", "reject"], variant: "outline" }]} />
);
export const OwnFinishApply = ({ id, revision }: { id: string; revision: number }) => <One server={finishOwnFinish} what="the change" label="Apply now" fields={{ proposalId: id, revision }} />;

/** The HR employee's own missed finish time: the exact time they worked to, and why. */
export function OwnFinishPropose({ sessionId }: { sessionId: string }) {
  const [state, submit, pending] = useSafeForm(proposeOwnFinish, "your finish time");
  const [at, setAt] = useState("");
  const [reason, setReason] = useState("");
  const iso = at ? new Date(at).toISOString() : "";
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="sessionId" value={sessionId} />
      <input type="hidden" name="clockOut" value={iso} />
      <Label htmlFor={`at-${sessionId}`}>When you finished (your device time)</Label>
      <Input id={`at-${sessionId}`} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="max-w-64" />
      <Label htmlFor={`why-${sessionId}`}>What happened</Label>
      <Textarea id={`why-${sessionId}`} name="reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button type="submit" size="sm" className={button} disabled={pending || !at || reason.trim().length < 3}>{pending ? "Sending…" : "Send for checking"}</Button>
      <Outcome state={state} />
    </form>
  );
}

export const OverdueLeaveDecision = ({ approvalId }: { approvalId: string }) => (
  <WithReason server={decideOverdueLeave} what="your decision" idKey={approvalId} name="note" min={5} label="Team cover or the actual absence you confirmed" fields={{ approvalId }}
    actions={[{ label: "Approve", value: ["decision", "approve"] }, { label: "Reject", value: ["decision", "reject"], variant: "outline" }]} />
);

export function FounderCoverForm({ approvalId, founders }: { approvalId: string; founders: { employee_id: string; name: string }[] }) {
  const [state, submit, pending] = useSafeForm(moveToOtherFounder, "the move");
  const [reason, setReason] = useState("");
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="approvalId" value={approvalId} />
      <Label htmlFor={`to-${approvalId}`}>Move to</Label>
      <select id={`to-${approvalId}`} name="founderId" className="h-11 w-full max-w-64 rounded-md border border-input bg-background px-3 text-sm">
        {founders.map((f) => <option key={f.employee_id} value={f.employee_id}>{f.name}</option>)}
      </select>
      <Label htmlFor={`cover-${approvalId}`}>Why</Label>
      <Textarea id={`cover-${approvalId}`} name="reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button type="submit" size="sm" variant="outline" className={button} disabled={pending || reason.trim().length < 5}>Move the decision</Button>
      <Outcome state={state} />
    </form>
  );
}

export const ClearAsManager = ({ claimId, version }: { claimId: string; version: number }) => (
  <One server={clearAsManager} what="your approval" label="Confirm purpose and approve" fields={{ claimId, version }} confirm="Confirm the purpose and financially approve this exact expense?" />
);
export const ReserveDirect = ({ claimId }: { claimId: string }) => (
  <One server={reserveDirect} what="the hold" label="Pay directly instead" variant="outline" fields={{ claimId }} confirm="Hold this expense out of payroll and pay it directly? Record the proof afterwards." />
);
export const ReleaseDirect = ({ claimId }: { claimId: string }) => (
  <WithReason server={releaseDirect} what="the change" idKey={claimId} min={10} label="Nothing was paid: why (returns it to payroll)" fields={{ claimId }} actions={[{ label: "Give back to payroll", variant: "outline" }]} />
);
export const ConfirmDirect = ({ claimId, proofId, question }: { claimId: string; proofId: string; question: string }) => <One server={confirmDirect} what="your confirmation" label="Confirm payment" fields={{ claimId, proofId }} confirm={question} />;
export const ReconcileDirect = ({ claimId, proofId, hasProof }: { claimId: string; proofId: string | null; hasProof: boolean }) => (
  <WithReason server={reconcileDirect} what="the reconciliation" idKey={claimId} min={10} label="What you checked" fields={proofId ? { claimId, proofId } : { claimId }}
    actions={[...(hasProof ? [{ label: "It was paid", value: ["outcome", "paid"] as [string, string] }] : []), { label: "It was not paid", value: ["outcome", "not_paid"] as [string, string], variant: "outline" as const }]} />
);
export const UnsureDirect = ({ claimId }: { claimId: string }) => (
  <WithReason server={unsureDirect} what="the report" idKey={`unsure-${claimId}`} min={10} label="What happened (it stays held)" fields={{ claimId }} actions={[{ label: "Keep held for Finance", variant: "outline" }]} />
);
export const ReviewReversal = ({ reversalId, partial }: { reversalId: string; partial: boolean }) => (
  <WithReason server={reviewReversal} what="your check" idKey={reversalId} name="note" min={10} label="What you checked at the bank" fields={{ reversalId }}
    actions={[...(partial ? [] : [{ label: "It was reversed", value: ["outcome", "confirm"] as [string, string] }]),
      { label: "The payment stands", value: ["outcome", "reject"] as [string, string], variant: "outline" as const },
      { label: "Unclear: keep held", value: ["outcome", "hold"] as [string, string], variant: "outline" as const }]} />
);
export const RepayReversal = ({ reversalId, direct }: { reversalId: string; direct: boolean }) => (
  <div className="flex flex-col gap-2 sm:flex-row">
    <One server={repayReversal} what="the choice" label="Pay through payroll" fields={{ reversalId, route: "payroll" }} confirm="Pay this expense through payroll?" />
    {direct ? <One server={repayReversal} what="the choice" label="Pay directly again" variant="outline" fields={{ reversalId, route: "direct" }} confirm="Hold it for a new direct payment?" /> : null}
  </div>
);
export const VerifyAndApprove = ({ requestId, revision }: { requestId: string; revision: number }) => (
  <WithReason server={verifyAndApprove} what="your decision" idKey={requestId} name="note" label="What you checked" fields={{ requestId, revision }} actions={[{ label: "Verify & Approve" }]} />
);
export const ReconcileAlerts = ({ companyId, expected, label }: { companyId: string; expected: string; label: string }) => <One server={reconcileAlerts} what="the check" label={label} variant="outline" fields={{ companyId, expected }} />;
