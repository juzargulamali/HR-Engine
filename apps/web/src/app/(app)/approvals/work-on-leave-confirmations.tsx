"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { confirmLeaveDayWork } from "@/lib/actions/leaveDayReview";
import { confirmedWorkLabel, type ManagerLeaveDayWorkRow } from "@/lib/attendance/leave-day-review";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const hm = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, "0")}m`;
const fmtDate = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
const CHOICES: { value: 0 | 0.5 | 1; label: string }[] = [
  { value: 0, label: "No work to count" },
  { value: 0.5, label: "Half a day" },
  { value: 1, label: "The whole day" },
];

/**
 * Work recorded on an approved Annual Leave day of someone who reports to the viewer. The manager says how much of the day was really worked (none, half
 * a day, the whole day) with a note. Nothing is restored here: HR reviews the day on the attendance register and can restore at most the confirmed part.
 * A confirmation is recorded once and cannot be changed on this screen.
 */
export function WorkOnLeaveConfirmations({ rows }: { rows: ManagerLeaveDayWorkRow[] }) {
  const waiting = rows.filter((r) => r.confirmed_days === null);
  const done = rows.filter((r) => r.confirmed_days !== null);
  return (
    <Card data-testid="work-on-leave-confirmations">
      <CardHeader>
        <CardTitle>Work recorded on approved leave</CardTitle>
        <p className="text-sm text-muted-foreground">
          Time was recorded on these leave days. Confirm how much of the day was really worked. A recorded clock-in does not restore leave on its own: HR restores at most the part you confirm.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {waiting.map((r) => (
          <ConfirmRow key={`${r.request_id}:${r.local_date}`} row={r} />
        ))}
        {done.length > 0 ? (
          <ul className="space-y-1 text-sm text-muted-foreground" data-testid="work-on-leave-confirmed">
            {done.map((r) => (
              <li key={`${r.request_id}:${r.local_date}`}>
                {r.employee_name}, {fmtDate(r.local_date)}: {confirmedWorkLabel(r.confirmed_days ?? 0)} (confirmed{r.confirmed_by_me ? " by you" : ""}). HR reviews the day.
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ConfirmRow({ row }: { row: ManagerLeaveDayWorkRow }) {
  const router = useRouter();
  const [choice, setChoice] = useState<0 | 0.5 | 1 | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();
  // Set synchronously, so a double click or double tap sends ONE confirmation.
  const submitting = useRef(false);
  const id = `work-on-leave-note-${row.request_id}-${row.local_date}`;

  const submit = () => {
    if (submitting.current || choice === null || note.trim().length === 0) return;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      const out = await confirmLeaveDayWork({ requestId: row.request_id, localDate: row.local_date, confirmedDays: choice, note });
      if (out.error || out.confirmedDays === null) {
        setError(out.error ?? "Could not save the confirmation.");
        if (!/already been confirmed/i.test(out.error ?? "")) submitting.current = false;
        return;
      }
      setSaved(out.confirmedDays);
      router.refresh();
    });
  };

  if (saved !== null) {
    return (
      <Alert variant="success" data-testid="work-on-leave-saved">
        Saved: {confirmedWorkLabel(saved)} for {row.employee_name} on {fmtDate(row.local_date)}. HR reviews the day next; nothing was restored by this step.
      </Alert>
    );
  }
  return (
    <form
      className="space-y-2 rounded-md border p-3"
      data-testid="work-on-leave-row"
      data-actionable
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-sm font-medium">
        {row.employee_name}, {fmtDate(row.local_date)} · {hm(row.recorded_minutes)} recorded
      </p>
      <fieldset className="space-y-2" disabled={pending}>
        <legend className="sr-only">How much of this day was worked</legend>
        <div className="flex flex-wrap gap-2">
          {CHOICES.map((c) => (
            <Button key={c.value} type="button" size="sm" variant={choice === c.value ? "default" : "outline"} aria-pressed={choice === c.value} className="min-h-11" onClick={() => setChoice(c.value)}>
              {c.label}
            </Button>
          ))}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id}>What was the work? (required, HR sees this)</Label>
          <Textarea id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required className="min-h-16" />
        </div>
      </fieldset>
      <Button type="submit" size="sm" className="min-h-11" disabled={pending || choice === null || note.trim().length === 0}>
        {pending ? "Saving…" : "Confirm (cannot be changed afterwards)"}
      </Button>
      {error ? <Alert variant="destructive" data-testid="work-on-leave-error">{error}</Alert> : null}
    </form>
  );
}
