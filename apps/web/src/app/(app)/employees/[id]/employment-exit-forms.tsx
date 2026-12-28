"use client";

import { useActionState, useState, useTransition } from "react";
import {
  applyExitNow, cancelExit, decideExitCorrection, previewExit, previewExitCorrection, reconcilePeriodBalance, rehireEmployee, requestExitCorrection, runPolandLeaveTrueUp, scheduleExit,
  withdrawExitCorrection, type ExitActionState,
} from "@/lib/actions/employmentExit";
import { correctionImpactLines, exitImpactLines, longDate, wallTimeToInstant, zoneLabel, type CorrectionImpact, type ExitImpact, type ImpactLine } from "@/lib/hr/exit";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const initial: ExitActionState = { error: null };

/** The result of an action: what was saved, anything HR still has to do, or why nothing was saved. Typed input stays in the form either way. */
function Outcome({ state }: { state: ExitActionState }) {
  return (
    <>
      {state.error ? <Alert variant="destructive" role="alert">{state.error}</Alert> : null}
      {!state.error && state.saved ? <Alert variant="success" role="status">{state.saved}</Alert> : null}
      {!state.error && state.warning ? <Alert variant="warning" role="status">{state.warning}</Alert> : null}
    </>
  );
}

function ImpactList({ lines, testId }: { lines: readonly ImpactLine[]; testId: string }) {
  return (
    <ul className="space-y-1.5 rounded-md border border-border p-3 text-sm" data-testid={testId}>
      {lines.map((l) => (
        <li key={l.key} className={l.tone === "warning" ? "font-medium text-warning" : "text-foreground"} data-tone={l.tone}>{l.text}</li>
      ))}
    </ul>
  );
}

/**
 * The explicit "End employment" step (HR Admin). Three things are asked: the last day, when access ends (a date and time in the company's own time zone; by default the end of the
 * last day) and a reason. Nothing can be saved until the impact has been loaded for that exact last day and HR has ticked the confirmation; changing the last day asks for the review again.
 */
export function EndEmploymentForm({ employeeId, employeeName, timeZone, today, hireDate }: { employeeId: string; employeeName: string; timeZone: string; today: string; hireDate: string }) {
  const [state, formAction, pending] = useActionState(scheduleExit, initial);
  const [open, setOpen] = useState(false);
  const [lastDay, setLastDay] = useState("");
  const [mode, setMode] = useState<"end_of_last_day" | "custom">("end_of_last_day");
  const [cutoffDate, setCutoffDate] = useState("");
  const [cutoffTime, setCutoffTime] = useState("18:00");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [impact, setImpact] = useState<{ forDay: string; value: ExitImpact } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, startPreview] = useTransition();

  const reviewed = impact !== null && impact.forDay === lastDay;
  const customCutoff = mode === "custom" ? wallTimeToInstant(cutoffDate, cutoffTime, timeZone) : null;
  const review = () => {
    setPreviewError(null); setConfirmed(false);
    startPreview(async () => {
      const r = await previewExit(employeeId, lastDay);
      if (r.impact) setImpact({ forDay: lastDay, value: r.impact }); else { setImpact(null); setPreviewError(r.error ?? "Couldn’t load the impact. Try again."); }
    });
  };

  if (!open) {
    return (
      <div className="space-y-2">
        <Outcome state={state} />
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="end-employment-open">End employment</Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-4" data-testid="end-employment-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <p className="text-sm">Ending employment for <span className="font-medium">{employeeName}</span>. Dates and times are in {zoneLabel(timeZone)}; today there is {longDate(today)}.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="exit-last-day">Last day of employment</Label>
          <Input id="exit-last-day" name="lastDay" type="date" min={hireDate} value={lastDay} onChange={(e) => { setLastDay(e.target.value); setConfirmed(false); }} required />
          <p className="text-sm text-muted-foreground">The person is still employed on this day. A later date changes nothing until the day after.</p>
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Access to the system ends</legend>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="cutoffMode" value="end_of_last_day" checked={mode === "end_of_last_day"} onChange={() => setMode("end_of_last_day")} className="h-4 w-4" /> At the end of the last day (midnight, {zoneLabel(timeZone)})</label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="cutoffMode" value="custom" checked={mode === "custom"} onChange={() => setMode("custom")} className="h-4 w-4" /> At a different date and time</label>
          {mode === "custom" ? (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label htmlFor="exit-cutoff-date">Date</Label><Input id="exit-cutoff-date" name="cutoffDate" type="date" value={cutoffDate} onChange={(e) => setCutoffDate(e.target.value)} required /></div>
              <div className="space-y-1"><Label htmlFor="exit-cutoff-time">Time ({zoneLabel(timeZone)})</Label><Input id="exit-cutoff-time" name="cutoffTime" type="time" value={cutoffTime} onChange={(e) => setCutoffTime(e.target.value)} required /></div>
            </div>
          ) : null}
        </fieldset>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="exit-reason">Reason</Label>
        <Textarea id="exit-reason" name="reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required className="min-h-20" />
        <p className="text-sm text-muted-foreground">Kept on the exit record. Seen by HR Admin, the CEO and the CTO of this company only.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={review} disabled={!lastDay || loading}>{loading ? "Loading the impact…" : reviewed ? "Reload the impact" : "Review the impact"}</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={pending}>Close</Button>
      </div>
      {previewError ? <Alert variant="destructive" role="alert">{previewError}</Alert> : null}
      {impact && !reviewed ? <Alert variant="warning" role="status">The last day changed. Review the impact again before saving.</Alert> : null}
      {reviewed ? (
        <div className="space-y-3">
          <p className="text-sm font-medium">What this will do</p>
          <ImpactList lines={exitImpactLines(impact.value, customCutoff)} testId="exit-impact" />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirmed" value="1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4" />
            <span>I have read the impact above and confirm the end of employment for {employeeName} with {longDate(lastDay)} as the last day.</span>
          </label>
        </div>
      ) : null}
      <Outcome state={state} />
      <Button type="submit" variant="destructive" size="sm" disabled={pending || !reviewed || !confirmed || !reason.trim() || (mode === "custom" && !customCutoff)}>
        {pending ? "Saving…" : reviewed && impact.value.takes_effect_now ? "Confirm: end employment now" : "Confirm: schedule the end of employment"}
      </Button>
    </form>
  );
}

/** Cancel a scheduled exit (HR Admin): a reason, then a second tap. */
export function CancelExitForm({ employeeId, exitId }: { employeeId: string; exitId: string }) {
  const [state, formAction, pending] = useActionState(cancelExit, initial);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <form action={formAction} className="space-y-2" data-testid="cancel-exit-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="exitId" value={exitId} />
      <Outcome state={state} />
      {asking ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="cancel-exit-reason">Why is the exit cancelled?</Label>
            <Input id="cancel-exit-reason" name="reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="destructive" size="sm" disabled={pending || !reason.trim()}>{pending ? "Cancelling…" : "Yes, cancel the scheduled exit"}</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setAsking(false)} disabled={pending}>Keep it</Button>
            <span className="text-sm text-muted-foreground">Employment continues as before. The record stays in the history as cancelled.</span>
          </div>
        </>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setAsking(true)}>Cancel the scheduled exit</Button>
      )}
    </form>
  );
}

/** Applies what is already due on an exit (a scheduled run that was missed). Never anything early. */
export function ApplyExitNowButton({ employeeId, exitId }: { employeeId: string; exitId: string }) {
  const [state, formAction, pending] = useActionState(applyExitNow, initial);
  return (
    <form action={formAction} className="space-y-2" data-testid="apply-exit-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="exitId" value={exitId} />
      <Outcome state={state} />
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Applying…" : "Apply now"}</Button>
    </form>
  );
}

/** HR prepares a correction of the recorded last day. The impact is shown first; nothing changes until a different authorised person approves. */
export function CorrectExitDateForm({ employeeId, currentLastDay, today }: { employeeId: string; currentLastDay: string; today: string }) {
  const [state, formAction, pending] = useActionState(requestExitCorrection, initial);
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [impact, setImpact] = useState<{ forDay: string; value: CorrectionImpact } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, startPreview] = useTransition();
  const reviewed = impact !== null && impact.forDay === day;
  const review = () => {
    setPreviewError(null); setConfirmed(false);
    startPreview(async () => {
      const r = await previewExitCorrection(employeeId, day);
      if (r.impact) setImpact({ forDay: day, value: r.impact }); else { setImpact(null); setPreviewError(r.error ?? "Couldn’t load the impact. Try again."); }
    });
  };
  if (!open) {
    return (
      <div className="space-y-2">
        <Outcome state={state} />
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="correct-exit-open">Correct exit date</Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-3" data-testid="correct-exit-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <p className="text-sm">Recorded last day: <span className="font-medium">{longDate(currentLastDay)}</span>. A correction is reviewed by a different authorised person before it takes effect.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="correct-exit-day">Corrected last day</Label>
          <Input id="correct-exit-day" name="newLastDay" type="date" max={today} value={day} onChange={(e) => { setDay(e.target.value); setConfirmed(false); }} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="correct-exit-reason">Reason and evidence</Label>
          <Textarea id="correct-exit-reason" name="reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required className="min-h-20" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={review} disabled={!day || loading}>{loading ? "Loading the impact…" : "Review the impact"}</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={pending}>Close</Button>
      </div>
      {previewError ? <Alert variant="destructive" role="alert">{previewError}</Alert> : null}
      {reviewed ? (
        <>
          <ImpactList lines={correctionImpactLines(impact.value)} testId="correction-impact" />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirmed" value="1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4" />
            <span>I have read the impact and want to send this correction for review.</span>
          </label>
        </>
      ) : null}
      <Outcome state={state} />
      <Button type="submit" size="sm" disabled={pending || !reviewed || !confirmed || !reason.trim()}>{pending ? "Sending…" : "Send for review"}</Button>
    </form>
  );
}

/** The independent decision on a correction: approve, or reject with a reason. Shown only to someone who may review it (the database refuses the preparer and the employee concerned). */
export function DecideCorrectionForm({ employeeId, correctionId }: { employeeId: string; correctionId: string }) {
  const [state, formAction, pending] = useActionState(decideExitCorrection, initial);
  const [note, setNote] = useState("");
  return (
    <form action={formAction} className="space-y-2" data-testid="decide-correction-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="correctionId" value={correctionId} />
      <div className="space-y-1.5">
        <Label htmlFor={`decide-note-${correctionId}`}>Note (needed to reject)</Label>
        <Input id={`decide-note-${correctionId}`} name="note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <Outcome state={state} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" name="decision" value="approve" size="sm" disabled={pending}>{pending ? "Saving…" : "Approve the correction"}</Button>
        <Button type="submit" name="decision" value="reject" variant="outline" size="sm" disabled={pending || !note.trim()}>Reject</Button>
      </div>
    </form>
  );
}

export function WithdrawCorrectionButton({ employeeId, correctionId }: { employeeId: string; correctionId: string }) {
  const [state, formAction, pending] = useActionState(withdrawExitCorrection, initial);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="correctionId" value={correctionId} />
      <Outcome state={state} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? "Withdrawing…" : "Withdraw the correction"}</Button>
    </form>
  );
}

/** Rehire (HR Admin): the same person, a new employment period. What it does and does not do is stated before the confirmation. */
export function RehireForm({ employeeId, employeeName, lastDay, annualBalance, hasAccount }: { employeeId: string; employeeName: string; lastDay: string; annualBalance: number | null; hasAccount: boolean }) {
  const [state, formAction, pending] = useActionState(rehireEmployee, initial);
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  if (!open) {
    return (
      <div className="space-y-2">
        <Outcome state={state} />
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="rehire-open">Rehire this person</Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-3" data-testid="rehire-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <p className="text-sm">A new employment period for <span className="font-medium">{employeeName}</span> on this same record. The earlier period (ended {longDate(lastDay)}) is kept in the history.</p>
      <ul className="list-disc space-y-1 ps-5 text-sm" data-testid="rehire-effects">
        <li>Recovery Leave forfeited when the earlier period ended is not given back.</li>
        <li>
          {annualBalance === null ? "The Annual Leave balance from the earlier period could not be read here; if one remains it is held back." : annualBalance === 0 ? "No Annual Leave balance remains from the earlier period." : `The Annual Leave balance from the earlier period (${annualBalance} ${Math.abs(annualBalance) === 1 ? "day" : "days"}) stays with that period, marked “payment not tracked: HR and Finance to reconcile”.`}
          {annualBalance === 0 ? "" : " Nothing is cleared, carried over or paid automatically. The result of the rehire says whether it holds new Annual Leave."}
        </li>
        <li>{hasAccount ? "The account is not reactivated and no earlier role or module access is restored. A System Administrator reviews access in People & Access and records the review first." : "No sign-in account is linked. One is invited in People & Access as for a new joiner."}</li>
        <li>Pay, contract and manager for the new period are recorded on the Employment and Compensation tabs as usual.</li>
      </ul>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="rehire-start">New start date</Label>
          <Input id="rehire-start" name="startDate" type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
          <p className="text-sm text-muted-foreground">Must be after {longDate(lastDay)}.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rehire-reason">Reason</Label>
          <Textarea id="rehire-reason" name="reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required className="min-h-20" />
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirmed" value="1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4" />
        <span>I have read the points above and confirm the rehire{start ? ` from ${longDate(start)}` : ""}.</span>
      </label>
      <Outcome state={state} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending || !start || !reason.trim() || !confirmed}>{pending ? "Saving…" : "Confirm the rehire"}</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={pending}>Close</Button>
      </div>
    </form>
  );
}

/** HR records that the earlier period's Annual Leave was reconciled with Finance. The database asks for a balance confirmation made after the rehire first, and says so. */
export function ReconcileBalanceForm({ employeeId, periodId }: { employeeId: string; periodId: string }) {
  const [state, formAction, pending] = useActionState(reconcilePeriodBalance, initial);
  const [note, setNote] = useState("");
  return (
    <form action={formAction} className="space-y-2" data-testid="reconcile-balance-form">
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="periodId" value={periodId} />
      <div className="space-y-1.5">
        <Label htmlFor={`reconcile-${periodId}`}>What HR and Finance agreed</Label>
        <Input id={`reconcile-${periodId}`} name="reason" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} required />
      </div>
      <Outcome state={state} />
      <Button type="submit" variant="outline" size="sm" disabled={pending || !note.trim()}>{pending ? "Saving…" : "Record the reconciliation"}</Button>
    </form>
  );
}

/** Poland only: runs the existing Annual Leave true-up for a person whose employment ended on its scheduled date. */
export function PolandTrueUpButton({ employeeId }: { employeeId: string }) {
  const [state, formAction, pending] = useActionState(runPolandLeaveTrueUp, initial);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="employeeId" value={employeeId} />
      <Outcome state={state} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? "Working…" : "Run the Poland Annual Leave true-up"}</Button>
    </form>
  );
}
