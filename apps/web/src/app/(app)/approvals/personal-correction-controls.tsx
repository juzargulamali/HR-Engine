"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { decidePersonalCorrection, markPersonalCorrectionApplied, reassignPersonalCorrection, type PersonalCorrectionState } from "@/lib/actions/personalCorrections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";

const initialState: PersonalCorrectionState = { error: null };

function Result({ state }: { state: PersonalCorrectionState }) {
  if (state.error) return <Alert variant="destructive">{state.error}</Alert>;
  if (state.saved) return <Alert>{state.saved}</Alert>;
  return null;
}

/** The current manager (or named reviewer) decides. The note stays as typed after a refusal; declining needs a reason. */
export function DecidePersonalCorrection({ requestId }: { requestId: string }) {
  const [state, formAction, pending] = useActionState(decidePersonalCorrection, initialState);
  const [note, setNote] = useState("");
  return (
    <form action={formAction} className="space-y-2" data-testid={`decide-correction-${requestId}`}>
      <input type="hidden" name="requestId" value={requestId} />
      <div className="space-y-1.5">
        <Label htmlFor={`note-${requestId}`}>Note (needed to decline)</Label>
        <Input id={`note-${requestId}`} name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </div>
      <Result state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="approved" size="sm" disabled={pending}>Approve</Button>
        <Button type="submit" name="decision" value="declined" size="sm" variant="outline" disabled={pending}>Decline</Button>
      </div>
    </form>
  );
}

/** Another HR Admin names a reviewer. It gives them no right to decide the request themselves. */
export function ArrangePersonalCorrectionReviewer({ requestId, people, peopleFailed }: { requestId: string; people: { id: string; name: string }[]; peopleFailed: boolean }) {
  const [state, formAction, pending] = useActionState(reassignPersonalCorrection, initialState);
  // Sent from onSubmit rather than the form's action: React resets a form after its action, and a select then shows its first option
  // although the choice is still held. Sending it this way leaves every field exactly as it was chosen when a save is refused.
  const send = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const data = new FormData(e.currentTarget); startTransition(() => formAction(data)); };
  const [reviewer, setReviewer] = useState("");
  const [note, setNote] = useState("");
  if (peopleFailed) return <Alert variant="destructive">Could not load the people who can be named as reviewer. This is a problem loading the list, not an empty list. Reload the page.</Alert>;
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`arrange-correction-${requestId}`}>
      <input type="hidden" name="requestId" value={requestId} />
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`reviewer-${requestId}`}>Reviewer (a manager or executive for this company)</Label>
          <Select id={`reviewer-${requestId}`} name="reviewerEmployeeId" value={reviewer} onChange={(e) => setReviewer(e.target.value)} required>
            <option value="" disabled>Select…</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`why-${requestId}`}>Why a reviewer is being named</Label>
          <Input id={`why-${requestId}`} name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required />
        </div>
      </div>
      <Result state={state} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? "Saving…" : "Name reviewer"}</Button>
    </form>
  );
}

/**
 * After approval: someone other than the requester made the correction with the usual tool, and links THAT RECORD here. The choices are
 * the completed changes the database found on the requester's record since the approval; a typed note is not accepted. `links` null =
 * the list could not be loaded (said, never shown as nothing to link); empty = the correction has not been made, or not finished, yet.
 */
export function LinkPersonalCorrection({ requestId, links, tool }: { requestId: string; links: { change_kind: string; change_id: string; label: string }[] | null; tool: string }) {
  const [state, formAction, pending] = useActionState(markPersonalCorrectionApplied, initialState);
  // Sent from onSubmit so the chosen record stays selected when a save is refused (React resets a form after its action).
  const send = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const data = new FormData(e.currentTarget); startTransition(() => formAction(data)); };
  const [change, setChange] = useState("");
  if (links === null) return <Alert variant="destructive">Could not load the recorded changes that can be linked. This is a problem loading the list, not an empty list. Reload the page.</Alert>;
  if (links.length === 0) {
    return (
      <div className="space-y-2" data-testid={`link-correction-none-${requestId}`}>
        <Alert variant="warning" role="status">No completed correction can be linked yet, so this request stays open. {tool} A note is not enough: the request is closed by the recorded change itself.</Alert>
        <Result state={state} />
      </div>
    );
  }
  return (
    <form onSubmit={send} className="space-y-2" data-testid={`link-correction-${requestId}`}>
      <input type="hidden" name="requestId" value={requestId} />
      <div className="space-y-1.5">
        <Label htmlFor={`link-${requestId}`}>The recorded change that carried out this correction</Label>
        <Select id={`link-${requestId}`} name="change" value={change} onChange={(e) => setChange(e.target.value)} required>
          <option value="" disabled>Select…</option>
          {links.map((l) => <option key={`${l.change_kind}:${l.change_id}`} value={`${l.change_kind}:${l.change_id}`}>{l.label}</option>)}
        </Select>
        <p className="text-xs text-muted-foreground">Only completed changes to this person&apos;s record, made after the request was approved by someone other than the requester, are listed. Each closes one request.</p>
      </div>
      <Result state={state} />
      <Button type="submit" size="sm" disabled={pending || change === ""}>{pending ? "Saving…" : "Mark as corrected"}</Button>
    </form>
  );
}
