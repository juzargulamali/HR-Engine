"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { localDateTimeToUtcIso } from "@enginious-hr/domain";
import { closeMissingClockOut, listUncoveredDatesAfterClose } from "@/lib/actions/recoveryWindows";
import { checkFinish, closeErrorMessage, FORGOT_CLOCK_OUT_REASON, formatOpenFor, formatSince, localDateOf } from "@/lib/attendance/open-session";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AddMissingAttendanceForm } from "./edit-panels";
import type { Colleague, OpenSessionRef } from "./register-types";

const dayLabel = (date: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${date}T00:00:00Z`));

/**
 * Resolve an old open session on the register itself. It acts on exactly the session it was opened for (by id, kept in this component): if that
 * session was closed or replaced meanwhile the save is refused by the database and says so; it never retargets a newer session. The close is the
 * existing audited action (hr_close_attendance_session via closeMissingClockOut): the original clock-in is kept, a reason is required, and the
 * Recovery Leave calculation re-runs once in the same transaction. After saving, Done is available at once; the later-dates shortcuts are optional.
 */
export function ResolveOpenSessionForm({
  employeeId,
  employeeName,
  session,
  timeZone,
  colleagues,
  onDone,
}: {
  employeeId: string;
  employeeName: string;
  session: OpenSessionRef;
  timeZone: string;
  colleagues: Colleague[];
  onDone: () => void;
}) {
  const [openedAtMs] = useState(() => Date.now());
  const originalDate = localDateOf(session.clockIn, timeZone);
  const [finishDate, setFinishDate] = useState(originalDate);
  const [finishTime, setFinishTime] = useState("");
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [saved, setSaved] = useState<{ finishLocal: string } | null>(null);
  const [gaps, setGaps] = useState<{ loading: boolean; error: string | null; dates: string[]; truncated: boolean } | null>(null);
  const [addFor, setAddFor] = useState<string | null>(null);
  // Set synchronously on the first submit, so a double click or a double tap sends ONE save (state updates alone are asynchronous).
  const submitting = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  // The form is longer than the saved message: keep the result in view instead of leaving the screen scrolled past it.
  useEffect(() => {
    if (saved) panelRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [saved]);

  const finishLocal = finishDate && finishTime ? `${finishDate}T${finishTime}` : "";
  const check = checkFinish({
    clockInIso: session.clockIn,
    finishUtcIso: finishLocal ? localDateTimeToUtcIso(timeZone, finishLocal) : null,
    finishTyped: finishLocal !== "",
    nowIso: new Date().toISOString(),
  });
  const refreshGaps = async () => {
    const g = await listUncoveredDatesAfterClose({ employeeId, finishLocalDate: finishDate });
    setGaps({ loading: false, error: g.error, dates: g.dates, truncated: g.truncated });
  };
  const canSave = check.ok && reason.trim().length > 0 && !pending && !stale && !saved;

  return (
    <div ref={panelRef} className="space-y-3 rounded-md border border-warning/50 bg-background p-3" data-testid="resolve-panel" data-session-id={session.id}>
      <div>
        <p className="text-sm font-medium">Resolve {employeeName}&apos;s open session</p>
        <p className="text-sm text-muted-foreground">
          {saved ? (
            <>Clocked in {formatSince(session.clockIn, timeZone)} ({timeZone}). The session is now closed.</>
          ) : (
            <>
              Clocked in {formatSince(session.clockIn, timeZone)} ({timeZone}), still open for {formatOpenFor(openedAtMs - Date.parse(session.clockIn))}. Enter when the work really finished.
              The original clock-in is kept; the finish and your reason are saved with it.
            </>
          )}
        </p>
      </div>

      {!saved ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (submitting.current || !canSave) return;
            submitting.current = true;
            setError(null);
            startTransition(async () => {
              const result = await closeMissingClockOut({ sessionId: session.id, clockOutLocal: finishLocal, reason });
              if (result.error) {
                const gone = /open attendance session not found/i.test(result.error);
                setError(closeErrorMessage(result.error));
                if (gone) setStale(true);
                else submitting.current = false;
                return;
              }
              setSaved({ finishLocal });
              setGaps({ loading: true, error: null, dates: [], truncated: false });
              await refreshGaps();
            });
          }}
        >
          <div className="flex flex-wrap gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`rf-date-${session.id}`}>Finish date ({timeZone})</Label>
              <Input id={`rf-date-${session.id}`} type="date" value={finishDate} min={originalDate} onChange={(e) => setFinishDate(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`rf-time-${session.id}`}>Actual finish time</Label>
              <Input id={`rf-time-${session.id}`} type="time" value={finishTime} onChange={(e) => setFinishTime(e.target.value)} required />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">For work that ran overnight, pick the next day&apos;s date.</p>
          {finishLocal && check.ok && check.durationMs != null ? <p className="text-sm" data-testid="resolve-duration">Recorded work would be {formatOpenFor(check.durationMs)}.</p> : null}
          {finishLocal && !check.ok && check.message ? <p className="text-sm text-warning" data-testid="resolve-check">{check.message}</p> : null}
          <div className="space-y-1.5">
            <Label htmlFor={`rf-reason-${session.id}`}>Reason (required, kept with the original clock-in)</Label>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setReason(FORGOT_CLOCK_OUT_REASON)}>
                {FORGOT_CLOCK_OUT_REASON}
              </Button>
            </div>
            <Textarea id={`rf-reason-${session.id}`} value={reason} onChange={(e) => setReason(e.target.value)} required className="min-h-16" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={!canSave}>
              {pending ? "Saving…" : "Close session"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onDone}>
              Cancel
            </Button>
          </div>
          {error ? <Alert variant="destructive" data-testid="resolve-error">{error}</Alert> : null}
        </form>
      ) : (
        <div className="space-y-3" data-testid="resolve-saved">
          <Alert variant="success">Saved. The session is closed at {saved.finishLocal.replace("T", " ")} ({timeZone}) and the register has refreshed.</Alert>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={onDone} data-testid="resolve-done">
              Done
            </Button>
          </div>
          {gaps?.loading ? <p className="text-sm text-muted-foreground">Checking later dates…</p> : null}
          {gaps?.error ? <Alert variant="destructive">{gaps.error}</Alert> : null}
          {gaps && !gaps.loading && !gaps.error && (gaps.dates.length > 0 || addFor) ? (
            <div className="space-y-2" data-testid="resolve-gap-dates">
              {gaps.dates.length > 0 ? <p className="text-sm font-medium">Optional: these later dates have no work, no record and no approved leave.</p> : null}
              <p className="text-sm text-muted-foreground">Add attendance only for a day the person genuinely worked. Skipping a date records nothing and does not mark an absence.</p>
              <div className="flex flex-wrap gap-2">
                {gaps.dates.map((d) => (
                  <Button key={d} type="button" size="sm" variant={addFor === d ? "default" : "outline"} onClick={() => setAddFor(addFor === d ? null : d)}>
                    Add attendance for {dayLabel(d)}
                  </Button>
                ))}
              </div>
              {gaps.truncated ? <p className="text-sm text-muted-foreground">Only the first {gaps.dates.length} dates are listed. Use Edit, then Add missing attendance, for any other date.</p> : null}
              {addFor ? <AddMissingAttendanceForm key={addFor} employeeId={employeeId} timeZone={timeZone} defaultDate={addFor} colleagues={colleagues} blankTimes onSaved={() => void refreshGaps()} /> : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
