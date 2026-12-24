"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { decideLeaveAdvance, decideLeaveRecoveryException, decideLeaveSecondReview, nameLeaveReviewer, type LeaveHrState } from "@/lib/actions/leaveHr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";

const initialState: LeaveHrState = { error: null };

function Result({ state }: { state: LeaveHrState }) {
  if (state.error) return <Alert variant="destructive">{state.error}</Alert>;
  if (state.saved) return <Alert>{state.saved}</Alert>;
  return null;
}

// Sent from onSubmit rather than the form's action: React resets a form after its action, so a refused save would clear what was typed.
// Sending it this way leaves every field exactly as it was when a save is refused. The pressed button's value travels with the data.
function useKeptForm(formAction: (data: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(e.currentTarget);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    startTransition(() => formAction(data));
  };
}

/** HR names another person for the one waiting step. It gives HR no right to decide the request. */
export function NameLeaveReviewer({ approvalId, candidates, rule = null }: { approvalId: string; candidates: { employeeId: string; name: string }[]; rule?: "global_executive" | "line_or_executive" | null }) {
  const [state, formAction, pending] = useActionState(nameLeaveReviewer, initialState);
  const send = useKeptForm(formAction);
  const [reviewer, setReviewer] = useState("");
  const [reason, setReason] = useState("");
  if (state.saved) return <Result state={state} />;
  // Round 2 (Q13): an executive's own leave is decided only by a different, active CEO or CTO for all companies. No other role stands in.
  if (candidates.length === 0 && rule === "global_executive") {
    return <Alert variant="destructive" data-testid={`no-reviewer-${approvalId}`}>Nobody can be named yet. An executive&apos;s own leave can only be decided by a different, active CEO or CTO for all companies, and there is none who can be named now. The request is kept and stays on this list until there is one; a CEO or CTO of one company, a manager or HR cannot decide it instead. A System Administrator manages who holds a role for all companies in People &amp; Access.</Alert>;
  }
  if (candidates.length === 0) {
    return <Alert variant="destructive" data-testid={`no-reviewer-${approvalId}`}>Nobody can be named yet: there is no other active CEO or CTO for this company and nobody above this person in the reporting line. A System Administrator can give the role in People &amp; Access, or an HR Admin can record the person&apos;s manager on their profile.</Alert>;
  }
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`name-reviewer-${approvalId}`}>
      <input type="hidden" name="approvalId" value={approvalId} />
      {rule === "global_executive" ? <p className="text-sm text-muted-foreground">An executive&apos;s own leave: only a different, active CEO or CTO for all companies can be named. They are checked again when they decide.</p> : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`reviewer-${approvalId}`}>Reviewer</Label>
          <Select id={`reviewer-${approvalId}`} name="reviewerEmployeeId" value={reviewer} onChange={(e) => setReviewer(e.target.value)} required>
            <option value="" disabled>Select…</option>
            {candidates.map((p) => <option key={p.employeeId} value={p.employeeId}>{p.name}</option>)}
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`reviewer-why-${approvalId}`}>Why a reviewer is being named</Label>
          <Input id={`reviewer-why-${approvalId}`} name="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
        </div>
      </div>
      <Result state={state} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? "Saving…" : "Name reviewer"}</Button>
    </form>
  );
}

/** HR agrees to, or declines, the advance of Annual Leave on one request. The reviewer still decides the request. */
export function DecideLeaveAdvance({ requestId }: { requestId: string }) {
  const [state, formAction, pending] = useActionState(decideLeaveAdvance, initialState);
  const send = useKeptForm(formAction);
  const [note, setNote] = useState("");
  if (state.saved) return <Result state={state} />;
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`decide-advance-${requestId}`}>
      <input type="hidden" name="requestId" value={requestId} />
      <div className="space-y-1.5">
        <Label htmlFor={`advance-note-${requestId}`}>Note (needed to decline; the employee and the manager see it)</Label>
        <Input id={`advance-note-${requestId}`} name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </div>
      <Result state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="agreed" size="sm" disabled={pending}>Agree to the advance</Button>
        <Button type="submit" name="decision" value="declined" size="sm" variant="outline" disabled={pending}>Decline the advance</Button>
      </div>
    </form>
  );
}

const FINDINGS: { value: string; label: string }[] = [
  { value: "no_difference", label: "No pay difference" },
  { value: "to_reconcile", label: "To reconcile outside the app (payment not confirmed, or not yet known)" },
  { value: "underpaid", label: "Underpaid: pay the difference on the next payroll" },
  { value: "recover", label: "Overpaid: recover on the next payroll (needs authorisation)" },
];

/** What Finance found for one month whose payroll was already sent. Nothing is worked out here: every figure is the reviewer's own statement. */
function SentMonthFinding({ id, month }: { id: string; month: string }) {
  const [finding, setFinding] = useState("");
  const carries = finding === "underpaid" || finding === "recover";
  return (
    <fieldset className="space-y-2 rounded-md border p-3" data-testid={`sent-month-${month}`}>
      <legend className="px-1 text-sm font-medium">Payroll for {month} was already sent</legend>
      <p className="text-xs text-muted-foreground">Sent is not paid: the app holds no payment confirmation. Nothing is resent or deducted automatically. Say what you found for this month.</p>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-finding-${month}`}>What you found (needed to agree)</Label>
        <Select id={`${id}-finding-${month}`} name={`rec.${month}.finding`} value={finding} onChange={(e) => setFinding(e.target.value)}>
          <option value="">Select…</option>
          {FINDINGS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </Select>
      </div>
      {finding === "to_reconcile" || carries ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-reason-${month}`}>{carries ? "Reason for the pay difference" : "What has to be reconciled"}</Label>
          <Input id={`${id}-reason-${month}`} name={`rec.${month}.reason`} maxLength={500} />
        </div>
      ) : null}
      {carries ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-amount-${month}`}>Amount (your own figure)</Label>
              <Input id={`${id}-amount-${month}`} name={`rec.${month}.amount`} inputMode="decimal" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-currency-${month}`}>Currency paid on that run</Label>
              <Input id={`${id}-currency-${month}`} name={`rec.${month}.currency`} maxLength={3} placeholder="AED" />
            </div>
          </div>
          {finding === "recover" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-auth-${month}`}>Who authorised the recovery</Label>
              <Input id={`${id}-auth-${month}`} name={`rec.${month}.authorisation`} maxLength={500} />
            </div>
          ) : null}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name={`rec.${month}.payment_confirmed`} value="true" className="mt-1" />
            <span>I have confirmed with whoever pays that {month} was paid. Once HR has confirmed how this leave is recorded, the figure is carried once, as its own locked line, to the next payroll run, where it is checked and approved like any other line.</span>
          </label>
        </>
      ) : null}
    </fieldset>
  );
}

const UNSENT_WORDS: Record<string, string> = {
  with_approvers: "is with Finance or the executive",
  approved_unsent: "is approved and not sent yet",
};

/**
 * What this leave means for a month whose payroll run exists but was NOT sent. Finance says it in so many words: an Agree that says
 * nothing about the figures releases nothing. "Unchanged" lets the month go on. A known difference, or one Finance cannot judge yet,
 * holds that month's run until it is returned and prepared again, settled, or (approved runs) released with a reason.
 */
function UnsentMonthFinding({ id, month, state }: { id: string; month: string; state: string }) {
  const [finding, setFinding] = useState("");
  return (
    <fieldset className="space-y-2 rounded-md border p-3" data-testid={`unsent-month-${month}`}>
      <legend className="px-1 text-sm font-medium">Payroll for {month} {UNSENT_WORDS[state] ?? "has not been sent"}</legend>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-finding-${month}`}>What this leave means for that run (needed to agree)</Label>
        <Select id={`${id}-finding-${month}`} name={`rec.${month}.finding`} value={finding} onChange={(e) => setFinding(e.target.value)}>
          <option value="">Select…</option>
          <option value="unchanged">The run&apos;s figures are unchanged by this leave</option>
          <option value="difference">The run&apos;s figures differ because of this leave</option>
          <option value="unresolved">I cannot tell yet</option>
        </Select>
      </div>
      {finding === "difference" || finding === "unresolved" ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-reason-${month}`}>{finding === "difference" ? "What differs" : "What you still have to find out"}</Label>
            <Input id={`${id}-reason-${month}`} name={`rec.${month}.reason`} maxLength={500} />
          </div>
          <p className="text-xs text-muted-foreground" data-testid={`unsent-month-hold-${month}`}>
            The leave request can go on. The payroll run for {month} is held: it cannot be forwarded, approved, downloaded or marked as sent until {state === "approved_unsent"
              ? "you settle this with HR, or the CEO or CTO approves an exception to send it as approved (you request it under \"Leave pay differences\" on this page). The approved run itself is not changed."
              : "it is returned and prepared again, or you settle this under \"Leave pay differences\" on this page."}
          </p>
        </>
      ) : null}
    </fieldset>
  );
}

/**
 * Remaining corrections (Q11, Q12): HR Admin or Finance agrees to, or declines, one second review. The reviewer still decides the request.
 * When the review cannot be agreed (a half-day in Poland with no validated hours) only Decline is offered, with the reason said above it.
 *
 * Payroll and late leave (Q12): the form carries the key of exactly what is shown (basisKey). If payroll changed, or somebody decided
 * first, the database records nothing; the form then says so once, clears the note that was written for the old facts, and offers a
 * refresh. Deciding is held until the refreshed months are on screen. The section re-mounts this form when the key changes.
 */
export function DecideLeaveSecondReview({ requestId, kind, canAgree, basisKey, sentMonths = [], unsentMonths = [] }: { requestId: string; kind: string; canAgree: boolean; basisKey: string | null; sentMonths?: string[]; unsentMonths?: { month: string; state: string }[] }) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(decideLeaveSecondReview, initialState);
  const send = useKeptForm(formAction);
  const [note, setNote] = useState("");
  const [seenStale, setSeenStale] = useState<LeaveHrState | null>(null);
  // The refusal the reviewer has read and refreshed past. Until then nothing can be decided, even if the page re-rendered with new months.
  const [refreshedPast, setRefreshedPast] = useState<LeaveHrState | null>(null);
  // A refused decision on changed facts: the note written for the old months is not kept for the new ones.
  if (state.stale && seenStale !== state) {
    setSeenStale(state);
    setNote("");
  }
  if (state.saved) return <Result state={state} />;
  const id = `second-review-${requestId}-${kind}`;
  if (basisKey === null) {
    return <Alert variant="destructive" data-testid={`second-review-unreadable-${requestId}-${kind}`}>What this review covers could not be read, so it cannot be decided from here. Reload the page. Nothing was changed.</Alert>;
  }
  if (state.stale && refreshedPast !== state) {
    return (
      <div className="space-y-2" data-testid={`second-review-stale-${requestId}-${kind}`}>
        <Alert variant="destructive">{state.error}</Alert>
        <p className="text-sm text-muted-foreground">Next step: refresh, read what is listed now, then decide. Your earlier note was cleared.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => { setRefreshedPast(state); router.refresh(); }}>Refresh the months</Button>
      </div>
    );
  }
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`decide-second-review-${requestId}-${kind}`}>
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="basisKey" value={basisKey} />
      {canAgree ? unsentMonths.map((m) => <UnsentMonthFinding key={m.month} id={id} month={m.month} state={m.state} />) : null}
      {canAgree ? sentMonths.map((month) => <SentMonthFinding key={month} id={id} month={month} />) : null}
      <div className="space-y-1.5">
        <Label htmlFor={`second-review-note-${requestId}-${kind}`}>Note (needed to decline)</Label>
        <Input id={`second-review-note-${requestId}-${kind}`} name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} aria-describedby={`second-review-note-help-${requestId}-${kind}`} />
        <p id={`second-review-note-help-${requestId}-${kind}`} className="text-xs text-muted-foreground" data-testid="second-review-note-help">Kept with the review. The manager&apos;s view does not show it, so tell the employee the reason yourself, in private. No medical or private details.</p>
      </div>
      {state.stale ? null : <Result state={state} />}
      <div className="flex flex-wrap gap-2">
        {canAgree ? <Button type="submit" name="decision" value="agreed" size="sm" disabled={pending}>Agree</Button> : null}
        <Button type="submit" name="decision" value="declined" size="sm" variant="outline" disabled={pending}>Decline</Button>
      </div>
    </form>
  );
}

/** HR decides the Recovery Leave exception asked for on one request. It changes nobody else's limit. */
export function DecideLeaveRecoveryException({ requestId }: { requestId: string }) {
  const [state, formAction, pending] = useActionState(decideLeaveRecoveryException, initialState);
  const send = useKeptForm(formAction);
  const [note, setNote] = useState("");
  if (state.saved) return <Result state={state} />;
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`decide-exception-${requestId}`}>
      <input type="hidden" name="requestId" value={requestId} />
      <div className="space-y-1.5">
        <Label htmlFor={`exception-note-${requestId}`}>Reason for your decision</Label>
        <Input id={`exception-note-${requestId}`} name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required />
      </div>
      <Result state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="approved" size="sm" disabled={pending}>Approve the exception</Button>
        <Button type="submit" name="decision" value="declined" size="sm" variant="outline" disabled={pending}>Decline the exception</Button>
      </div>
    </form>
  );
}
