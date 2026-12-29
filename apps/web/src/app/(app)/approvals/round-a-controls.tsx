"use client";

import { useState } from "react";
import { actOnAttendanceChange, addCorrectionFacts, answerAttendanceGap, authorisePayTerms, resolveCorrection, respondToCorrection, type RoundAState } from "@/lib/actions/roundA";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useSafeForm } from "@/lib/roundA/useSafeForm";

const initial: RoundAState = { error: null, done: null };
const button = "min-h-11 w-full sm:w-auto";
const Outcome = ({ state }: { state: RoundAState }) =>
  state.error ? (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-destructive">{state.error}</p>
      {state.stale ? <Button type="button" size="sm" variant="outline" className={button} onClick={() => window.location.reload()}>Reload the list</Button> : null}
    </div>
  ) : state.done ? <p role="status" className="text-sm text-muted-foreground">{state.done}</p> : null;


/** Confirm, or raise a concern with what is wrong. With `offline`, HR records a written answer and where it is kept. Typed text stays after a refusal. */
export function CorrectionAnswerForm({ noticeId, revision, offline }: { noticeId: string; revision: number; offline: boolean }) {
  const [state, submit, pending] = useSafeForm(respondToCorrection, "your answer");
  const [note, setNote] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [evidence, setEvidence] = useState("");
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="noticeId" value={noticeId} />
      <input type="hidden" name="revision" value={revision} />
      <details>
        <summary className="min-h-11 cursor-pointer text-sm text-accent">{offline ? "Record the written answer" : "Something is wrong?"}</summary>
        <div className="space-y-2 pt-2">
          <Label htmlFor={`note-${noticeId}`}>What is wrong (needed to raise a concern)</Label>
          <Textarea id={`note-${noticeId}`} name="note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          <Label htmlFor={`sug-${noticeId}`}>What it should be (optional)</Label>
          <Textarea id={`sug-${noticeId}`} name="suggestion" maxLength={1000} value={suggestion} onChange={(e) => setSuggestion(e.target.value)} />
          <Label htmlFor={`ev-${noticeId}`}>{offline ? "Where the written answer is kept (required)" : "Evidence (optional)"}</Label>
          <Textarea id={`ev-${noticeId}`} name="evidence" maxLength={500} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          <Button type="submit" name="response" value="concern" size="sm" variant="outline" className={button} disabled={pending || !note.trim()}>Raise a concern</Button>
        </div>
      </details>
      <Outcome state={state} />
      <Button type="submit" name="response" value="confirm" size="sm" className={button} disabled={pending}>{pending ? "Saving…" : "Confirm"}</Button>
    </form>
  );
}

export function CorrectionReviewForm({ noticeId, revision, canResolve, canRefer }: { noticeId: string; revision: number; canResolve: boolean; canRefer: boolean }) {
  const [state, submit, pending] = useSafeForm(resolveCorrection, "your decision");
  const [note, setNote] = useState("");
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="noticeId" value={noticeId} />
      <input type="hidden" name="revision" value={revision} />
      <Label htmlFor={`rev-${noticeId}`}>Facts and reason (the employee is told the outcome)</Label>
      <Textarea id={`rev-${noticeId}`} name="note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      <Outcome state={state} />
      <div className="flex flex-col gap-2 sm:flex-row">
        {canResolve ? <Button type="submit" name="action" value="clear" size="sm" className={button} disabled={pending || note.trim().length < 3}>The change stands</Button> : null}
        {canResolve ? <Button type="submit" name="action" value="uphold" size="sm" variant="outline" className={button} disabled={pending || note.trim().length < 3}>Uphold the concern</Button> : null}
        {canRefer ? <Button type="submit" name="action" value="refer" size="sm" variant="outline" className={button} disabled={pending || note.trim().length < 3}>Refer to CEO or CTO</Button> : null}
      </div>
    </form>
  );
}

export function AuthorisePayForm({ approvalId, name }: { approvalId: string; name: string }) {
  const [state, submit, pending] = useSafeForm(authorisePayTerms, "your authorisation", `Authorise these exact pay terms for ${name}?`);
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="approvalId" value={approvalId} />
      <Outcome state={state} />
      <Button type="submit" size="sm" className={button} disabled={pending}>{pending ? "Saving…" : "Authorise these terms"}</Button>
    </form>
  );
}

/** The assigned person confirms the facts; HR records or declines. Typed text stays after a refusal. */
export function GapAnswerForm({ gapId, canRespond }: { gapId: string; canRespond: boolean }) {
  const [state, submit, pending] = useSafeForm(answerAttendanceGap, "your answer");
  const [note, setNote] = useState("");
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="gapId" value={gapId} />
      <Label htmlFor={`gap-${gapId}`}>{canRespond ? "Note (needed if something is different)" : "Reason for your decision"}</Label>
      <Textarea id={`gap-${gapId}`} name="note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      <Outcome state={state} />
      <div className="flex flex-col gap-2 sm:flex-row">
        {canRespond ? (
          <>
            <Button type="submit" name="action" value="confirm" size="sm" className={button} disabled={pending}>Confirm the facts</Button>
            <Button type="submit" name="action" value="not_confirmed" size="sm" variant="outline" className={button} disabled={pending || note.trim().length < 3}>Something is different</Button>
          </>
        ) : (
          <>
            <Button type="submit" name="action" value="record" size="sm" className={button} disabled={pending || note.trim().length < 3}>Record attendance</Button>
            <Button type="submit" name="action" value="decline" size="sm" variant="outline" className={button} disabled={pending || note.trim().length < 3}>Decline</Button>
          </>
        )}
      </div>
    </form>
  );
}

type ChangeRef = { changeId: string; noticeId: string; revision: number };
/** The proposal and the exact revision on screen travel together; the database refuses if a newer one has replaced it. */
const Ref = ({ changeId, noticeId, revision }: ChangeRef) => (
  <>
    <input type="hidden" name="changeId" value={changeId} />
    <input type="hidden" name="noticeId" value={noticeId} />
    <input type="hidden" name="revision" value={revision} />
  </>
);

export function ApplyChangeForm(ref: ChangeRef) {
  const [state, submit, pending] = useSafeForm(actOnAttendanceChange, "this change");
  return (
    <form onSubmit={submit} className="space-y-2">
      <Ref {...ref} />
      <Outcome state={state} />
      <Button type="submit" name="action" value="apply" size="sm" className={button} disabled={pending}>{pending ? "Saving…" : "Apply the change"}</Button>
    </form>
  );
}

export function FactsForm({ noticeId, revision }: { noticeId: string; revision: number }) {
  const [state, submit, pending] = useSafeForm(addCorrectionFacts, "your note");
  const [note, setNote] = useState("");
  return (
    <form onSubmit={submit} className="space-y-2">
      <input type="hidden" name="noticeId" value={noticeId} />
      <input type="hidden" name="revision" value={revision} />
      <Label htmlFor={`facts-${noticeId}`}>Facts you know (this decides nothing)</Label>
      <Textarea id={`facts-${noticeId}`} name="note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      <Outcome state={state} />
      <Button type="submit" size="sm" variant="outline" className={button} disabled={pending || note.trim().length < 3}>Add facts</Button>
    </form>
  );
}

/** HR takes back its own waiting proposal. It changes nothing on the record; it is not a decision on anyone's concern. */
export function WithdrawChangeForm(ref: ChangeRef) {
  const [state, submit, pending] = useSafeForm(actOnAttendanceChange, "the withdrawal", "Withdraw this proposed change? The record stays as it is now.");
  return (
    <form onSubmit={submit} className="space-y-2">
      <Ref {...ref} />
      <Outcome state={state} />
      <Button type="submit" name="action" value="withdraw" size="sm" variant="outline" className={button} disabled={pending}>{pending ? "Saving…" : "Withdraw the change"}</Button>
    </form>
  );
}
