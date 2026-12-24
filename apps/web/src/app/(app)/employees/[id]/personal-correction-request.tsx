"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { requestPersonalCorrection, withdrawPersonalCorrection, type PersonalCorrectionState } from "@/lib/actions/personalCorrections";
import { PERSONAL_CORRECTION_CATEGORIES, PERSONAL_CORRECTION_CATEGORY_LABELS, personalCorrectionStatusText, type PersonalCorrection, type PersonalCorrectionCategory } from "@/lib/hr/personal-corrections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Alert } from "@/components/ui/alert";

const initialState: PersonalCorrectionState = { error: null };
const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const newKey = () => `pcr-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

/**
 * Shown on a person's OWN Employment tab when they hold HR Admin or Finance for their own company: they cannot post a correction to their
 * own record, so they ask for one here. Every field stays as typed after a failed save. The key sent with the request is kept until the
 * request is saved, so pressing Send twice (or retrying after a lost reply) creates one request.
 *
 * `only` (HR Batch 1 round 2, Q19): the form is for that one kind and offers no choice. My Attendance Clock uses it with "attendance", the one kind every
 * employee may ask for; the database refuses the other kinds for anyone who is not an HR Admin or Finance holder.
 */
export function PersonalCorrectionRequestForm({ today, only }: { today: string; only?: PersonalCorrectionCategory }) {
  const [state, formAction, pending] = useActionState(requestPersonalCorrection, initialState);
  // Sent from onSubmit rather than the form's action: React resets a form after its action, and a select then shows its first option
  // although the choice is still held. Sending it this way leaves every field exactly as it was chosen when a save is refused.
  const send = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const data = new FormData(e.currentTarget); startTransition(() => formAction(data)); };
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(newKey);
  const [category, setCategory] = useState<string>(only ?? "");
  const [subject, setSubject] = useState("");
  const [currentValue, setCurrentValue] = useState("");
  const [proposedValue, setProposedValue] = useState("");
  const [difference, setDifference] = useState("");
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState("");

  // After a saved request: clear the form and take a new key, so the next request is a new one.
  const [handled, setHandled] = useState(state);
  if (state !== handled) {
    setHandled(state);
    if (state.saved) {
      setKey(newKey()); setCategory(only ?? ""); setSubject(""); setCurrentValue(""); setProposedValue(""); setDifference(""); setReason(""); setDate(today); setOpen(false);
    }
  }

  if (!open) {
    return (
      <div className="space-y-2">
        {state.saved ? <Alert data-testid="personal-correction-saved">{state.saved}</Alert> : null}
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>Ask for a correction</Button>
      </div>
    );
  }
  return (
    <form onSubmit={send} className="space-y-3" data-testid="personal-correction-form">
      <input type="hidden" name="requestKey" value={key} />
      <p className="text-sm text-muted-foreground">
        Your current reporting manager decides this request. If nobody eligible can, it is kept and shows who can name a reviewer.
        After approval a different authorised person makes the correction. You cannot post it yourself.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {only ? <input type="hidden" name="category" value={only} /> : (
        <div className="space-y-1.5">
          <Label htmlFor="pcr-category">What is it about?</Label>
          <Select id="pcr-category" name="category" value={category} onChange={(e) => setCategory(e.target.value)} required>
            <option value="" disabled>Select…</option>
            {PERSONAL_CORRECTION_CATEGORIES.map((c) => <option key={c} value={c}>{PERSONAL_CORRECTION_CATEGORY_LABELS[c]}</option>)}
          </Select>
        </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="pcr-subject">Which record?</Label>
          <Input id="pcr-subject" name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="For example: attendance on 14 March" maxLength={200} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcr-current">Recorded now</Label>
          <Input id="pcr-current" name="currentValue" value={currentValue} onChange={(e) => setCurrentValue(e.target.value)} maxLength={500} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcr-proposed">Should be</Label>
          <Input id="pcr-proposed" name="proposedValue" value={proposedValue} onChange={(e) => setProposedValue(e.target.value)} maxLength={500} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcr-difference">Difference (optional)</Label>
          <Input id="pcr-difference" name="difference" value={difference} onChange={(e) => setDifference(e.target.value)} placeholder="For example: +4 hours" maxLength={200} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pcr-date">{only === "attendance" ? "Date of the attendance" : "Takes effect on"}</Label>
          <Input id="pcr-date" name="effectiveDate" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pcr-reason">Reason</Label>
        <Textarea id="pcr-reason" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} required />
      </div>
      {currentValue && proposedValue ? (
        <p className="text-sm" data-testid="personal-correction-effect">
          Recorded now: <span className="font-medium">{currentValue}</span>. Should be: <span className="font-medium">{proposedValue}</span>
          {difference ? <> (difference {difference})</> : null}{date ? <>, from {longDate(date)}</> : null}. Nothing changes until it is approved and corrected by someone else.
        </p>
      ) : null}
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send request"}</Button>
        <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Close</Button>
      </div>
    </form>
  );
}

function WithdrawButton({ requestId }: { requestId: string }) {
  const [state, formAction, pending] = useActionState(withdrawPersonalCorrection, initialState);
  return (
    <form action={formAction} className="mt-2 space-y-2">
      <input type="hidden" name="requestId" value={requestId} />
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? "Withdrawing…" : "Withdraw request"}</Button>
    </form>
  );
}

/** The person's own requests: what was recorded, what was asked, where it stands, who is responsible and what happens next. */
export function MyPersonalCorrections({ requests }: { requests: PersonalCorrection[] }) {
  if (requests.length === 0) return <p className="text-sm text-muted-foreground">You have not asked for a correction to your own record.</p>;
  return (
    <ul className="space-y-3" data-testid="my-personal-corrections">
      {requests.map((c) => (
        <li key={c.id} className="rounded-md border border-border p-3 text-sm">
          <p className="font-medium">{c.subject} <span className="font-normal text-muted-foreground">· {PERSONAL_CORRECTION_CATEGORY_LABELS[c.category] ?? c.category}</span></p>
          <p>Recorded: {c.current_value} · Asked for: {c.proposed_value}{c.difference ? ` · Difference: ${c.difference}` : ""} · From {longDate(c.effective_date)}</p>
          <p><span className="font-medium">{personalCorrectionStatusText(c)}</span>{c.responsible ? <> · Responsible: {c.responsible}</> : null}</p>
          <p className="text-muted-foreground">{c.next_step}</p>
          {c.status === "waiting" ? <WithdrawButton requestId={c.id} /> : null}
        </li>
      ))}
    </ul>
  );
}
