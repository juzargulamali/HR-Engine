"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { decideLeaveDayReview, getLeaveDayReview } from "@/lib/actions/leaveDayReview";
import { DECISION_LABELS, DECISION_PAST, confirmedWorkLabel, reviewOnlyReasonText, type LeaveDayDecision, type LeaveDayDecisionResult, type LeaveDayReview, type LeaveDayWorkConfirmation } from "@/lib/attendance/leave-day-review";
import { workModeLabel } from "@/lib/recovery/labels";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const LEAVE_NAMES: Record<string, string> = { annual: "Annual Leave", recovery: "Recovery Leave" };
const num = (n: number) => String(Number(n.toFixed(2)));
const hm = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, "0")}m`;
const fmtDate = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
const fmtTime = (iso: string, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

const CHOICES: { value: LeaveDayDecision; days: number }[] = [
  { value: "keep", days: 0 },
  { value: "restore_half", days: 0.5 },
  { value: "restore_one", days: 1 },
];

/**
 * HR's review of work recorded on one approved leave day. Opens on the register itself (same pattern as the Resolve panel). Everything shown is read from the
 * database function for that request and local date; only a confirmed full Annual Leave day offers choices, and nothing is refunded from the clocked hours
 * automatically: HR decides, gives a reason, confirms, and the database records one audited decision.
 */
export function LeaveDayReviewPanel({ requestId, localDate, onDone }: { requestId: string; localDate: string; onDone: () => void }) {
  const [state, setState] = useState<{ loading: boolean; error: string | null; review: LeaveDayReview | null; confirmation?: LeaveDayWorkConfirmation | null; confirmationFailed?: boolean; noManager?: boolean | null }>({ loading: true, error: null, review: null });
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState<LeaveDayDecision | null>(null);
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<LeaveDayDecisionResult | null>(null);
  const [pending, startTransition] = useTransition();
  // Set synchronously on the first confirm, so a double click or double tap sends ONE decision.
  const submitting = useRef(false);

  useEffect(() => {
    let cancelled = false;
    getLeaveDayReview({ requestId, localDate }).then((r) => {
      if (!cancelled) setState({ loading: false, error: r.error, review: r.review, confirmation: r.confirmation ?? null, confirmationFailed: r.confirmationFailed ?? false, noManager: r.noManager === undefined ? false : r.noManager });
    });
    return () => {
      cancelled = true;
    };
  }, [requestId, localDate, attempt]);

  const shell = (children: React.ReactNode) => (
    <div className="space-y-3 rounded-md border border-warning/50 bg-background p-3" data-testid="leave-review-panel">
      {children}
    </div>
  );

  if (state.loading) return shell(<p className="text-sm text-muted-foreground" data-testid="leave-review-loading">Loading the leave day review…</p>);
  if (state.error || !state.review) {
    return shell(
      <>
        <Alert variant="destructive" data-testid="leave-review-load-error">{state.error ?? "Could not load this review. Try again."}</Alert>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" className="pointer-coarse:min-h-11" onClick={() => {
            setState({ loading: true, error: null, review: null });
            setAttempt((a) => a + 1);
          }}>Try again</Button>
          <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={onDone}>Close</Button>
        </div>
      </>,
    );
  }

  const r = state.review;
  const tz = r.time_zone;
  const leaveName = LEAVE_NAMES[r.leave_type_code] ?? r.leave_type_code;
  const actionable = r.eligibility === "actionable" && !r.decided;
  const dateText = fmtDate(r.local_date);
  const decidedReview = r.decided ? r.review : null;

  const submit = () => {
    if (submitting.current || !choice) return;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      const out = await decideLeaveDayReview({ requestId, localDate, decision: choice, reason, evidenceToken: r.evidence_token });
      if (out.error || !out.result) {
        setError(out.error ?? "Could not save the decision.");
        // A decision that is already recorded cannot be retried; anything else may be.
        if (!/already been reviewed/i.test(out.error ?? "")) submitting.current = false;
        setConfirming(false);
        return;
      }
      setSaved(out.result);
    });
  };

  const confirmText =
    choice === "keep"
      ? `Keep the Annual Leave charge for ${r.employee_name} on ${dateText}? No leave is restored. This cannot be undone.`
      : `Restore ${choice === "restore_half" ? "0.5 day" : "1 day"} of Annual Leave to ${r.employee_name} for ${dateText}? This cannot be undone.`;

  return shell(
    <>
      <div>
        <p className="text-sm font-medium">Work on approved leave: {r.employee_name}, {dateText}</p>
        <p className="text-sm text-muted-foreground">Nothing changes unless HR decides below. Recorded hours never restore leave on their own.</p>
      </div>

      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-testid="leave-review-facts">
        <div>
          <dt className="text-muted-foreground">Leave</dt>
          <dd>{leaveName}, {fmtDate(r.start_date)} to {fmtDate(r.end_date)} ({num(r.request_total_days)} day{r.request_total_days === 1 ? "" : "s"} charged in total)</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Original charge for this date</dt>
          <dd data-testid="leave-review-charge">{r.original_charge == null ? "Not known" : `${num(r.original_charge)} day`}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Funding source</dt>
          <dd data-testid="leave-review-funding">
            {r.funding.length === 0
              ? "Not found"
              : r.funding.map((f) => `${f.source === "leave_ledger" ? "Annual Leave balance" : "Recovery credits"} (${num(Math.abs(f.amount_days))} day deducted${f.restored_days > 0 ? `, ${num(f.restored_days)} already restored` : ""})`).join("; ")}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Recorded time on this date ({tz})</dt>
          <dd data-testid="leave-review-recorded">
            {hm(r.recorded_minutes)}
            {r.open_clock ? <span className="block text-warning">A clock is still open on this date (not counted as worked time).</span> : null}
          </dd>
        </div>
      </dl>

      {r.work_segments.length > 0 ? (
        <ul className="space-y-1 text-sm" data-testid="leave-review-segments">
          {r.work_segments.map((s) => (
            <li key={s.segment_id}>
              {fmtTime(s.segment_start, tz)} to {fmtTime(s.segment_end, tz)} · {workModeLabel(s.work_mode)}{s.project_name ? ` · ${s.project_name}` : ""} · {hm(s.minutes_on_date)} on this date
            </li>
          ))}
        </ul>
      ) : null}

      {r.related_recovery.length > 0 ? (
        <div className="space-y-1 text-sm" data-testid="leave-review-recovery">
          <p className="font-medium">Related Recovery credit, for information — this recorded time is not proof of an earned credit</p>
          {r.related_recovery.map((w) => (
            <p key={w.window_id} className="text-muted-foreground">
              Window {fmtTime(w.window_start, tz)} to {fmtTime(w.window_end, tz)} · {hm(w.recorded_seconds / 60)} recorded · {w.status} · {num(w.credited_days)} day credited
            </p>
          ))}
        </div>
      ) : null}

      {actionable && !saved ? (
        <p className="text-sm" data-testid="leave-review-manager-confirmation">
          <span className="font-medium">Manager&apos;s confirmation: </span>
          {state.confirmationFailed
            ? "Could not load. Reload this day before restoring leave."
            : state.confirmation
              ? `${confirmedWorkLabel(state.confirmation.confirmed_days)}, confirmed ${fmtTime(state.confirmation.confirmed_at, tz)}. Note: ${state.confirmation.note}. You can restore at most the confirmed part.`
              : state.noManager === true
                ? "Nobody can confirm it yet, because no manager is recorded for this person. A manager must be assigned first: an HR Admin of the company records it in the Manager field on the person's employee profile. That manager then confirms the work on Approvals; until then leave can be kept but not restored."
                : state.noManager === null
                  ? "Not confirmed yet. Whether this person has a manager on record could not be checked; open their employee profile to see. Until the manager confirms the work on Approvals, leave can be kept but not restored."
                  : "Not confirmed yet. The employee's manager confirms the work on Approvals; until then leave can be kept but not restored."}
        </p>
      ) : null}

      {saved ? (
        <div className="space-y-3" data-testid="leave-review-saved">
          <Alert variant="success">
            {saved.replayed ? "Already recorded. " : "Saved. "}
            {DECISION_PAST[saved.decision]} for {r.employee_name} on {dateText}. Reason: {saved.reason}
          </Alert>
          <Button type="button" size="sm" className="pointer-coarse:min-h-11" onClick={onDone}>Done</Button>
        </div>
      ) : decidedReview ? (
        <div className="space-y-3" data-testid="leave-review-decided">
          <Alert>
            {decidedReview.decision ? DECISION_PAST[decidedReview.decision] : "Reviewed"}. Reason: {decidedReview.reason ?? "—"}. Decided {decidedReview.decided_at ? fmtTime(decidedReview.decided_at, tz) : ""}
            {decidedReview.decided_by ? " by HR" : ""}. A decision cannot be changed.
          </Alert>
          <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={onDone}>Close</Button>
        </div>
      ) : actionable ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!confirming) {
              if (choice && reason.trim().length > 0) setConfirming(true);
              return;
            }
            submit();
          }}
        >
          <fieldset className="space-y-2" disabled={pending || confirming}>
            <legend className="text-sm font-medium">Decision (up to {num(r.restorable_days)} day can be restored)</legend>
            <div className="flex flex-wrap gap-2">
              {CHOICES.map((c) => (
                <Button
                  key={c.value}
                  type="button"
                  size="sm"
                  variant={choice === c.value ? "default" : "outline"}
                  aria-pressed={choice === c.value}
                  disabled={c.days > r.restorable_days}
                  className="min-h-11"
                  onClick={() => setChoice(c.value)}
                >
                  {DECISION_LABELS[c.value]}
                </Button>
              ))}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="leave-review-reason">Reason (required, kept in the audit history)</Label>
              <Textarea id="leave-review-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required className="min-h-16" />
            </div>
          </fieldset>
          {confirming ? (
            <div className="space-y-2" data-testid="leave-review-confirm">
              <Alert variant="warning">{confirmText}</Alert>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" className="min-h-11" disabled={pending}>{pending ? "Saving…" : "Confirm"}</Button>
                <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={pending} onClick={() => setConfirming(false)}>Back</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" className="min-h-11" disabled={!choice || reason.trim().length === 0}>Continue</Button>
              <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={onDone}>Cancel</Button>
            </div>
          )}
          {error ? <Alert variant="destructive" data-testid="leave-review-error">{error}</Alert> : null}
        </form>
      ) : (
        <div className="space-y-3" data-testid="leave-review-only">
          <p className="text-sm font-medium">Review only — no change can be made here</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {r.review_only_reasons.length > 0 ? r.review_only_reasons.map((c) => <li key={c}>{reviewOnlyReasonText(c)}</li>) : <li>This day needs HR judgement and cannot be changed here.</li>}
          </ul>
          <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={onDone}>Close</Button>
        </div>
      )}
    </>,
  );
}
