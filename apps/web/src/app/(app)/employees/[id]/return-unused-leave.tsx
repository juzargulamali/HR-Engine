"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { prepareLeaveAdjustment } from "@/lib/actions/leaveBalanceReview";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * HR Admin, on an approved leave request that has already started: return unused days to the balance (for example the person came back early, or worked a verified
 * half-day). It is prepared here with a reason and a reference and is posted from the Confirm leave balances card; the employee is told and can raise a concern. The database
 * links the return to the original deduction and never returns more than is still charged, so the same time cannot come back twice. The request itself stays as it was.
 */
export function ReturnUnusedLeave({ employeeId, requestId, leaveTypeCode, totalDays }: { employeeId: string; requestId: string; leaveTypeCode: string; totalDays: number }) {
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [daysText, setDaysText] = useState("");
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  // One key per opened form: pressing the button twice, or again after a lost reply, never prepares a second return.
  const key = useRef(newKey());

  if (sent) return <p className="text-sm text-muted-foreground" data-testid="return-unused-sent">Prepared. Nothing is returned until another HR Admin approves it on the Confirm leave balances card.</p>;
  if (!open) {
    return <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setOpen(true)} data-testid="return-unused-open">Return unused days</Button>;
  }

  const send = () => {
    if (busy.current) return;
    const n = Number(daysText.replace(",", "."));
    if (daysText.trim() === "" || !Number.isFinite(n) || n <= 0 || Math.round(n * 2) !== n * 2) return setError("Enter the days to return as a whole or half number, such as 1 or 0.5.");
    if (n > totalDays) return setError(`This leave was ${totalDays} day${totalDays === 1 ? "" : "s"}, so no more than that can be returned.`);
    if (reason.trim().length < 3) return setError("A reason is required: say why these days were not used.");
    if (reference.trim().length < 2) return setError("A reference is required: name the record that shows it (for example the attendance record or the manager's confirmation).");
    busy.current = true;
    setError(null);
    startTransition(async () => {
      let out: Awaited<ReturnType<typeof prepareLeaveAdjustment>>;
      try {
        out = await prepareLeaveAdjustment({ employeeId, leaveTypeCode, amountDays: n, reason: reason.trim(), reference: reference.trim(), leaveRequestId: requestId, idempotencyKey: key.current });
      } catch {
        setError("The connection was lost, so it is not known whether this was sent. Nothing is sent twice. Press Send again, or reload and look on the Confirm leave balances card.");
        busy.current = false;
        return;
      }
      busy.current = false;
      if (out.error) return setError(out.error); // what was typed is kept
      setSent(true);
      router.refresh();
    });
  };

  return (
    <form noValidate className="space-y-3 rounded-md border border-border p-3 text-left" onSubmit={(e) => { e.preventDefault(); send(); }} data-testid="return-unused-form">
      <p className="text-sm">Return unused days of this leave to the balance. The employee asks for them from My Leave and the manager confirms the days on Approvals first; you can return no more than the manager confirmed. The request stays as it is; the return is then posted from the Confirm leave balances card, and the employee is told.</p>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-days`}>Days to return (of {totalDays})</Label>
        <Input id={`${uid}-days`} inputMode="decimal" value={daysText} onChange={(e) => setDaysText(e.target.value)} className="h-11" data-testid="return-unused-days" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-reason`}>Reason</Label>
        <Textarea id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="min-h-20" data-testid="return-unused-reason" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-reference`}>Reference: the record that shows it</Label>
        <Input id={`${uid}-reference`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} className="h-11" data-testid="return-unused-reference" />
      </div>
      {error ? <Alert variant="destructive" data-testid="return-unused-error">{error}</Alert> : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} data-testid="return-unused-send">{pending ? "Sending…" : "Prepare the return"}</Button>
        <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => { setOpen(false); setError(null); }}>Close</Button>
      </div>
    </form>
  );
}
