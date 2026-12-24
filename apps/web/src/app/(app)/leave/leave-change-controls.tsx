"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { requestLeaveChange, sendLeaveChangeToManager, withdrawLeaveChange, type LeaveChangeRequestInput, type LeaveChangeResult } from "@/lib/actions/leaveChange";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type Form = "cancel" | "amend" | "return_unused";

export interface LeaveChangeControlsProps {
  requestId: string;
  startDate: string;
  endDate: string;
  remainingCharge: number;
  canAskCancel: boolean;
  canAskChange: boolean;
  canAskReturn: boolean;
  /** The change that is waiting, if any: it can be withdrawn, and sent on when nobody was found to decide it. */
  open: { id: string; needsManager: boolean } | null;
}

const LOST = "The connection was lost, so it is not known whether this was sent. Nothing is sent twice. Reload the page to see where your leave stands.";

/**
 * My Leave, on the employee's own APPROVED leave. Nothing here cancels or moves the leave: each form sends an ask to the manager, and the
 * leave stays booked and charged until the manager decides (after the start, until HR has also checked it). What was typed is kept when
 * the ask is refused.
 */
export function LeaveChangeControls({ requestId, startDate, endDate, remainingCharge, canAskCancel, canAskChange, canAskReturn, open }: LeaveChangeControlsProps) {
  const router = useRouter();
  const uid = useId();
  const [form, setForm] = useState<Form | null>(null);
  const [reason, setReason] = useState("");
  const [newStart, setNewStart] = useState(startDate);
  const [newEnd, setNewEnd] = useState(endDate);
  const [halfStart, setHalfStart] = useState(false);
  const [halfEnd, setHalfEnd] = useState(false);
  const [daysText, setDaysText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  const run = (call: () => Promise<LeaveChangeResult>) => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    startTransition(async () => {
      let out: LeaveChangeResult;
      try {
        out = await call();
      } catch {
        busy.current = false;
        setError(LOST);
        return;
      }
      busy.current = false;
      if (out.error) return setError(out.error); // what was typed is kept
      setSaved(out.saved ?? "Saved.");
      setForm(null);
      router.refresh();
    });
  };

  const send = () => {
    let input: LeaveChangeRequestInput;
    if (form === "cancel") {
      input = { kind: "cancel", requestId, reason: reason.trim() || undefined };
    } else if (form === "amend") {
      if (!newStart || !newEnd) return setError("Choose a new start date and a new end date.");
      if (newEnd < newStart) return setError("The new end date must be on or after the new start date.");
      if (reason.trim().length < 3) return setError("Give a reason: your manager reads it before deciding.");
      input = { kind: "amend", requestId, reason: reason.trim(), newStartDate: newStart, newEndDate: newEnd, halfDayStart: halfStart, halfDayEnd: halfEnd };
    } else {
      const n = Number(daysText.replace(",", "."));
      if (daysText.trim() === "" || !Number.isFinite(n) || n <= 0 || Math.round(n * 2) !== n * 2) return setError("Enter the unused days as a whole or half number, such as 1 or 0.5.");
      if (n > remainingCharge) return setError(`Only ${remainingCharge} day${remainingCharge === 1 ? " is" : "s are"} still charged for this leave, so no more than that can be asked for.`);
      if (reason.trim().length < 3) return setError("Give a reason: say which days you did not take. Your manager reads it before confirming.");
      input = { kind: "return_unused", requestId, reason: reason.trim(), unusedDays: n };
    }
    run(() => requestLeaveChange(input));
  };

  if (saved) return <p className="text-sm" role="status" data-testid={`leave-change-saved-${requestId}`}>{saved}</p>;

  if (open) {
    return (
      <div className="space-y-2" data-testid={`leave-change-open-${requestId}`}>
        {open.needsManager ? (
          <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={pending} onClick={() => run(() => sendLeaveChangeToManager(open.id))}>
            {pending ? "Sending…" : "Send to my current manager"}
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={pending} onClick={() => run(() => withdrawLeaveChange(open.id))}>
          {pending ? "Working…" : "Withdraw this ask"}
        </Button>
        {error ? <Alert variant="destructive">{error}</Alert> : null}
      </div>
    );
  }

  if (!canAskCancel && !canAskChange && !canAskReturn) return null;

  if (!form) {
    const choose = (f: Form) => { setForm(f); setError(null); };
    return (
      <div className="flex flex-col gap-2" data-testid={`leave-change-actions-${requestId}`}>
        {canAskCancel ? <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => choose("cancel")}>Ask to cancel</Button> : null}
        {canAskChange ? <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => choose("amend")}>Ask to change dates</Button> : null}
        {canAskReturn ? <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => choose("return_unused")}>Ask to return unused days</Button> : null}
      </div>
    );
  }

  return (
    <form noValidate className="w-full min-w-56 space-y-3 rounded-md border border-border p-3 text-left" onSubmit={(e) => { e.preventDefault(); send(); }} data-testid={`leave-change-form-${requestId}`}>
      <p className="text-sm">
        {form === "cancel"
          ? "Your manager decides this. Your leave stays booked and charged until they approve; then the days still charged come back once."
          : form === "amend"
            ? "Your manager decides this. Your leave stays on its present dates until they approve; then only the difference in days comes back. To take more days, keep this leave and send a new request for the extra days."
            : "Your manager confirms the days you did not take, then HR checks it. Nothing comes back until HR has approved it."}
      </p>
      {form === "amend" ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-start`}>New start date</Label>
              <Input id={`${uid}-start`} type="date" value={newStart} onChange={(e) => setNewStart(e.target.value)} className="h-11" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-end`}>New end date</Label>
              <Input id={`${uid}-end`} type="date" value={newEnd} onChange={(e) => setNewEnd(e.target.value)} className="h-11" />
            </div>
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={halfStart} onChange={(e) => setHalfStart(e.target.checked)} /> Half day on the first day</label>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={halfEnd} onChange={(e) => setHalfEnd(e.target.checked)} /> Half day on the last day</label>
        </>
      ) : null}
      {form === "return_unused" ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-days`}>Days not taken (of {remainingCharge} still charged)</Label>
          <Input id={`${uid}-days`} inputMode="decimal" value={daysText} onChange={(e) => setDaysText(e.target.value)} className="h-11" />
        </div>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-reason`}>{form === "cancel" ? "Reason (optional)" : "Reason"}</Label>
        <Textarea id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="min-h-20" />
      </div>
      {error ? <Alert variant="destructive" data-testid={`leave-change-error-${requestId}`}>{error}</Alert> : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending}>{pending ? "Sending…" : "Send to my manager"}</Button>
        <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => { setForm(null); setError(null); }}>Close</Button>
      </div>
    </form>
  );
}
