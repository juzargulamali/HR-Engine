"use client";

import Link from "next/link";
import { startTransition, useActionState, useEffect, useMemo, useRef, useState } from "react";
import { resolvePolicyVersionAsOf, type PolicyVersionLike } from "@enginious-hr/domain";
import { previewLeaveRequest, submitLeaveRequest } from "@/lib/actions/leave";
import type { ActionState } from "@/lib/actions/companies";
import { previewRecoveryLimit } from "@/lib/actions/recoveryCredit";
import { parseRecoveryLimitCheck, type RecoveryLimitNotice } from "@/lib/leave/recoveryLimit";
import { recoveryUsableNotice, type RecoveryUsable } from "@/lib/leave/recoveryUsable";
import { ANNUAL_LEAVE_HOLD_MESSAGE, advanceState, calendarMissingMessage, confirmationLine, dayCount, formatLongDate, nextDeciderText, pastDateNotice, pastDateRule, planningNotice, positionLines, type LeaveRequestPreview } from "@/lib/leave/requestPreview";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";

const initialState: ActionState = { error: null };

interface LeaveRequestFormProps {
  versions: (PolicyVersionLike & { id: string })[];
  leaveTypesByVersion: Record<string, { code: string; name: string }[]>;
  today: string;
  /** Said under the half-day choices where part of a day is not counted by a validated method for the person's country (Q11); nothing is hidden or refused. */
  partDayNote?: string;
  /** Recovery Leave that can be used now and what is waiting for HR. undefined = not installed here; null = could not be read. */
  recoveryUsable?: RecoveryUsable | null;
  /** (Q15) Names of the HR Admins of the person's company, the safe contact for a kind of leave the form does not list. undefined = not installed here; null = could not be read; [] = none recorded. */
  hrContacts?: string[] | null;
  /** (P2) Is Annual Leave on hold until HR and Finance review an earlier employment period? undefined = not installed here; null = could not be read. */
  annualHold?: boolean | null;
}

type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; preview: LeaveRequestPreview };

// The Recovery Leave limit for these dates, asked alongside the preview. "failed" is said on the form; it is never read as "within the limit".
type LimitState = { status: "ok"; notice: RecoveryLimitNotice | null } | { status: "failed" };

// Which leave types are offered depends on the leave's chosen start_date,
// not today — the same rule submitLeaveRequest() and
// guard_leave_request_type() apply authoritatively server-side and at the
// database layer. Recomputing this client-side as the start date changes
// (rather than resolving once at page load) is what keeps the three in
// sync: a request starting after a newer policy takes effect sees that
// policy's leave types here too, instead of whatever's active today.
//
// HR Batch 1 (Q01, Q12, Q28): every field is held in state, so what the person typed stays on screen after a refused or failed submit. Once
// the dates and the leave type are chosen the form shows, from the database, what the request would charge, the day back at work, the
// balance before and after, whether HR has confirmed that balance, any shortfall or advance, and who decides first. Planning-notice
// reminders are advice only and never block.
export function LeaveRequestForm({ versions, leaveTypesByVersion, today, partDayNote, recoveryUsable, hrContacts, annualHold }: LeaveRequestFormProps) {
  const [state, formAction, pending] = useActionState(submitLeaveRequest, initialState);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [leaveType, setLeaveType] = useState("");
  const [halfStart, setHalfStart] = useState(false);
  const [halfEnd, setHalfEnd] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmAdvance, setConfirmAdvance] = useState(false);
  const [exceptionReason, setExceptionReason] = useState("");
  const [answer, setAnswer] = useState<{ key: string; state: PreviewState; limit: LimitState } | null>(null);
  const [retry, setRetry] = useState(0);
  const seq = useRef(0);

  const activeVersion = useMemo(() => resolvePolicyVersionAsOf(versions, startDate || today), [versions, startDate, today]);
  const leaveTypes = useMemo(() => (activeVersion ? (leaveTypesByVersion[activeVersion.id] ?? []) : []), [activeVersion, leaveTypesByVersion]);
  // The chosen type is kept while the policy still offers it; otherwise the first offered type is used.
  const effectiveType = leaveTypes.some((t) => t.code === leaveType) ? leaveType : (leaveTypes[0]?.code ?? "");
  const datesReady = startDate !== "" && endDate !== "" && endDate >= startDate && effectiveType !== "";

  // The answer is kept with the choices it was asked for, so the state shown is derived (never set inside the effect): no dates yet is idle, an
  // answer for other choices is "loading", and only an answer for exactly these choices is shown.
  const key = datesReady ? JSON.stringify([effectiveType, startDate, endDate, halfStart, halfEnd, retry]) : null;
  useEffect(() => {
    if (key === null) return;
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      let out: Awaited<ReturnType<typeof previewLeaveRequest>>;
      let limit: LimitState;
      const choices = { leaveTypeCode: effectiveType, startDate, endDate, halfDayStart: halfStart, halfDayEnd: halfEnd };
      const [previewRes, limitRes] = await Promise.allSettled([previewLeaveRequest(choices), previewRecoveryLimit(choices)]);
      if (previewRes.status === "fulfilled") out = previewRes.value;
      else out = { error: "Could not load what this request would use: the connection was lost. This is a problem loading the information, not a zero balance.", preview: null };
      if (limitRes.status === "fulfilled" && limitRes.value.check) {
        const parsed = parseRecoveryLimitCheck(limitRes.value.check);
        limit = parsed === undefined ? { status: "failed" } : { status: "ok", notice: parsed };
      } else limit = { status: "failed" };
      if (mine !== seq.current) return; // a newer choice exists: this answer is obsolete
      setAnswer({ key, state: out.preview ? { status: "ready", preview: out.preview } : { status: "failed", message: out.error ?? "Could not load what this request would use." }, limit });
    }, 250);
    return () => clearTimeout(timer);
  }, [key, effectiveType, startDate, endDate, halfStart, halfEnd]);
  const preview: PreviewState = key === null ? { status: "idle" } : answer && answer.key === key ? answer.state : { status: "loading" };

  const limit: LimitState | null = key !== null && answer && answer.key === key ? answer.limit : null;
  const limitNotice = limit?.status === "ok" ? limit.notice : null;
  // The limit only matters to a request that uses Recovery Leave itself or joins a Recovery Leave break; a failed check is said for Recovery Leave requests.
  const limitFailed = limit?.status === "failed" && effectiveType === "recovery";
  const pv = preview.status === "ready" ? preview.preview : null;
  const advance = advanceState(pv?.position ?? null);
  const notice = pv ? planningNotice(pv.chargeDays, startDate, pv.localToday) : null;
  const decider = pv ? nextDeciderText(pv.next) : null;
  const typeName = leaveTypes.find((t) => t.code === effectiveType)?.name ?? "leave";
  // Only what cannot be sent at all disables the button; a planning reminder or a shortfall without an advance rule never does.
  const blockedByPreview = pv !== null && (pv.calendarMissingYear !== null || pv.chargeDays === 0 || advance.kind === "over_limit" || (advance.kind === "needs_confirmation" && !confirmAdvance));
  // Over the usual Recovery Leave limit: it can be sent only with a reason for an exception (the database refuses it otherwise).
  const blockedByLimit = limitNotice !== null && exceptionReason.trim() === "";
  // Q12: dates that have already begun are never refused, but they need a reason (up to seven days back it is an ordinary correction; further back HR handles it).
  const past = pastDateRule(startDate, pv?.localToday ?? today);
  const pastNotice = pastDateNotice(past);
  const blockedByPast = past.kind !== "none" && reason.trim() === "";
  // Round 2: Recovery days waiting for HR (on hold, or with no date) cannot be used. Said for a Recovery Leave request only; a request for more than can be used is not sent.
  const usableNotice = effectiveType === "recovery" && recoveryUsable ? recoveryUsableNotice(recoveryUsable, pv?.chargeDays ?? null) : null;
  const usableFailed = effectiveType === "recovery" && recoveryUsable === null;
  const blockedByUsable = usableNotice?.blocked === true;

  // P2: once the hold is known (read with the page, or said by a refused send) nothing about advances, balances or retrying is offered for Annual Leave.
  const held = effectiveType === "annual" && (annualHold === true || state.error === ANNUAL_LEAVE_HOLD_MESSAGE);

  return (
    <form
      className="space-y-4"
      // Sent by hand rather than through the form's action: a form action makes the browser reset the form when it returns, which put the leave type
      // list back to its first entry after a refused submit. This way every field keeps exactly what the person chose.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="startDate">Start date</Label>
          <Input
            id="startDate"
            name="startDate"
            type="date"
            required
            value={startDate}
            onChange={(e) => { setStartDate(e.target.value); setConfirmAdvance(false); }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="endDate">End date</Label>
          <Input id="endDate" name="endDate" type="date" required value={endDate} min={startDate || undefined} onChange={(e) => { setEndDate(e.target.value); setConfirmAdvance(false); }} />
        </div>
      </div>

      {leaveTypes.length === 0 ? (
        <Alert variant="destructive">
          {startDate
            ? "No active leave policy covers this start date for your country yet — pick a different date or ask HR Admin to activate one."
            : "Your country's active leave policy doesn't define any leave types yet. Ask HR Admin to add at least one before you can request leave."}
        </Alert>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="leaveTypeCode">Leave type</Label>
          <Select id="leaveTypeCode" name="leaveTypeCode" value={effectiveType} onChange={(e) => { setLeaveType(e.target.value); setConfirmAdvance(false); }}>
            {leaveTypes.map((t) => (
              <option key={t.code} value={t.code}>
                {t.name}
              </option>
            ))}
          </Select>
          {/* Leave QA: one short disclosure instead of a paragraph every request had to read past. Closed by default; an ordinary request never opens it. */}
          <details className="text-sm" data-testid="leave-type-missing-note">
            <summary className="cursor-pointer text-muted-foreground underline-offset-2 hover:underline">Leave type missing?</summary>
            <div className="mt-2 space-y-1 rounded-md bg-secondary/60 p-2">
              <p>Do not use Annual Leave instead. This form cannot take other kinds yet (for example sickness, family, parental, bereavement or study leave). Speak to an HR Admin of your company in private: it is not refused, and nothing is taken from your Annual Leave.</p>
              {hrContacts === undefined ? null : (
                <p data-testid="leave-hr-contacts">
                  {hrContacts === null ? "The names of your HR Admins could not be loaded just now. Reload the page, or ask your manager who the HR Admin is; you do not need to say why."
                    : hrContacts.length === 0 ? "No other HR Admin is recorded for your company. Ask a director of your company who handles HR; you do not need to say why."
                    : `Your HR Admin${hrContacts.length === 1 ? " is" : "s are"} ${hrContacts.join(", ")}. You do not need to tell your manager the reason.`}
                </p>
              )}
            </div>
          </details>
        </div>
      )}

      <div className="flex gap-6">
        <label className="flex items-center gap-2 in-[.os-signature]:pointer-coarse:min-h-[40px] text-sm">
          <input type="checkbox" name="halfDayStart" value="true" className="size-4 rounded border-input" checked={halfStart} onChange={(e) => { setHalfStart(e.target.checked); setConfirmAdvance(false); }} />
          Half-day (start)
        </label>
        <label className="flex items-center gap-2 in-[.os-signature]:pointer-coarse:min-h-[40px] text-sm">
          <input type="checkbox" name="halfDayEnd" value="true" className="size-4 rounded border-input" checked={halfEnd} onChange={(e) => { setHalfEnd(e.target.checked); setConfirmAdvance(false); }} />
          Half-day (end)
        </label>
      </div>
      {partDayNote ? <p className="text-sm text-muted-foreground" data-testid="leave-part-day-note">{partDayNote}</p> : null}

      <div className="space-y-1.5">
        <Label htmlFor="reason">{past.kind !== "none" ? "Reason (needed: these dates have already begun)" : "Reason (optional)"}</Label>
        <textarea
          id="reason"
          name="reason"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required={past.kind !== "none"}
          className="w-full rounded-md border border-input bg-field px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <p className="text-sm text-muted-foreground" data-testid="leave-reason-privacy">Your approver and HR read this. No medical or private details: tell HR in private.</p>
        {pastNotice ? <p className={past.kind === "hr_review" ? "rounded-md bg-secondary/60 p-2 text-sm text-warning" : "rounded-md bg-secondary/60 p-2 text-sm"} data-testid="leave-past-date-notice">{pastNotice}</p> : null}
      </div>

      {effectiveType === "annual" && annualHold === null && !held ? (
        <Alert variant="destructive" data-testid="leave-hold-check-failed">Could not check whether your Annual Leave is waiting for a review by HR. This is a problem loading the information. Reload the page to check again; what you have typed will need to be entered again.</Alert>
      ) : null}

      {held ? (
        <Alert variant="warning" data-testid="leave-annual-hold">{ANNUAL_LEAVE_HOLD_MESSAGE}</Alert>
      ) : (
      <section className="space-y-3 rounded-md border border-border p-3" aria-label="What this request uses" aria-live="polite" data-testid="leave-preview">
        <h2 className="text-sm font-semibold">What this request uses</h2>
        {preview.status === "idle" ? (
          <p className="text-sm text-muted-foreground" data-testid="leave-preview-idle">Choose the dates and the leave type to see the days charged, your balance and who decides.</p>
        ) : preview.status === "loading" ? (
          <p className="text-sm text-muted-foreground" data-testid="leave-preview-loading">Working it out…</p>
        ) : preview.status === "failed" ? (
          <div className="space-y-2" data-testid="leave-preview-failed">
            <Alert variant="destructive">{preview.message}</Alert>
            <Button type="button" size="sm" variant="outline" onClick={() => setRetry((n) => n + 1)}>Try again</Button>
          </div>
        ) : pv ? (
          <div className="space-y-3 text-sm">
            {pv.calendarMissingYear !== null ? (
              <Alert variant="destructive" data-testid="leave-preview-calendar-missing">{calendarMissingMessage(pv.calendarMissingYear, pv.calendarMissingReason ?? "none_entered").replace(" Nothing was sent.", "")}</Alert>
            ) : (
              <>
                <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">Days charged to {typeName}</dt>
                    <dd className="font-medium" data-testid="leave-preview-charge">{pv.chargeDays === null ? "not known" : dayCount(pv.chargeDays)}</dd>
                    {pv.recoveryWorkdaysOnly ? <dd className="text-muted-foreground">Recovery Leave is charged on your scheduled workdays only: rest days and public holidays inside these dates are not charged.</dd> : null}
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Back at work</dt>
                    <dd className="font-medium" data-testid="leave-preview-return">{pv.returnsSameDay ? `${formatLongDate(endDate)} (half day)` : pv.returnDate ? formatLongDate(pv.returnDate) : "not known"}</dd>
                  </div>
                  {pv.position ? positionLines(pv.position).map((l) => (
                    <div key={l.testId}>
                      <dt className="text-muted-foreground">{l.label}</dt>
                      <dd className={l.tone === "warning" ? "font-medium text-warning" : "font-medium"} data-testid={`leave-preview-${l.testId}`}>{l.value}</dd>
                    </div>
                  )) : null}
                </dl>
                {pv.chargeDays === 0 ? <Alert variant="destructive" data-testid="leave-preview-no-days">These dates have no days to charge (rest days or public holidays only). Choose other dates.</Alert> : null}
                {pv.position && pv.position.kind === "none" ? <p className="text-muted-foreground" data-testid="leave-preview-no-balance">This kind of leave has no balance of its own here, and it is not taken from your Annual Leave. HR checks it against the rule for this leave.</p> : null}
                {pv.position && confirmationLine(pv.position) ? <p className={pv.position.confirmed ? "text-muted-foreground" : "text-warning"} data-testid="leave-preview-confirmation">{confirmationLine(pv.position)}</p> : null}
                {pv.position && pv.position.shortfall !== null && pv.position.shortfall > 0 && advance.kind === "none" ? (
                  <Alert variant="warning" data-testid="leave-preview-shortfall">
                    This request is {dayCount(pv.position.shortfall)} more than you have after your existing bookings{pv.position.confirmed === false ? " (on a balance HR has not confirmed yet)" : ""}. You can still send it; your approver sees the same figure and may refuse it. You can also shorten it or ask HR to review your balance.
                  </Alert>
                ) : null}
                {advance.kind === "over_limit" ? <Alert variant="destructive" data-testid="leave-preview-advance-over">{advance.message}</Alert> : null}
                {advance.kind === "needs_confirmation" ? (
                  <div className="space-y-2" data-testid="leave-preview-advance">
                    <Alert variant="warning">{advance.message} Your manager and HR must both agree to an advance.</Alert>
                    <label className="flex min-h-11 items-start gap-3">
                      <input type="checkbox" name="confirmAdvance" value="true" className="mt-1 size-5 shrink-0" checked={confirmAdvance} onChange={(e) => setConfirmAdvance(e.target.checked)} data-testid="leave-confirm-advance" />
                      <span>I am asking for {dayCount(advance.needed)} as advance Annual Leave.</span>
                    </label>
                  </div>
                ) : null}
                {notice ? <p className="rounded-md bg-secondary/60 p-2" data-testid="leave-preview-notice">{notice}</p> : null}
              </>
            )}
            {usableNotice ? <Alert variant={usableNotice.blocked ? "destructive" : "warning"} data-testid="leave-recovery-usable">{usableNotice.text}</Alert> : null}
            {usableFailed ? <Alert variant="destructive" data-testid="leave-recovery-usable-failed">Could not check whether any of your Recovery Leave is waiting for HR. This is a problem loading the information, not a sign that all of it can be used. You can still send the request; if it uses days that are waiting for HR it will be refused with the reason.</Alert> : null}
            {limitFailed ? <Alert variant="destructive" data-testid="leave-limit-failed">Could not check the Recovery Leave limit for these dates. This is a problem loading the information, not a sign that the request is within the limit. You can still send it; if it is over the limit it will be refused with the reason.</Alert> : null}
            {limitNotice ? (
              <div className="space-y-2" data-testid="leave-limit-exception">
                <Alert variant="warning">
                  {limitNotice.message} You can shorten the request, or ask for an exception on this request and give a reason. Your manager decides the request and an HR Admin of your company decides the exception.
                </Alert>
                <div className="space-y-1.5">
                  <Label htmlFor="exceptionReason">Reason for the exception</Label>
                  <Input id="exceptionReason" name="exceptionReason" value={exceptionReason} onChange={(e) => setExceptionReason(e.target.value)} maxLength={500} data-testid="leave-exception-reason" />
                </div>
              </div>
            ) : null}
            {decider ? <p className={decider.problem ? "text-destructive" : undefined} data-testid="leave-preview-next">{decider.text}</p> : null}
          </div>
        ) : null}
      </section>
      )}

      {state.error && state.error !== ANNUAL_LEAVE_HOLD_MESSAGE ? <Alert variant="destructive" data-testid="leave-submit-error">{preview.status === "failed" && state.error.startsWith(preview.message) ? "Nothing was sent, for the reason above." : state.error} What you entered is still here.</Alert> : null}
      <div className="flex gap-3">
        <Button type="submit" disabled={pending || held || leaveTypes.length === 0 || blockedByPreview || blockedByLimit || blockedByPast || blockedByUsable} data-testid="leave-submit">
          {pending ? "Submitting…" : "Submit request"}
        </Button>
        <Link href="/leave" className={buttonVariants({ variant: "outline" })}>
          Cancel
        </Link>
      </div>
      <p className="text-sm text-muted-foreground">
        Days are counted automatically from your country&apos;s working week and public holidays, then routed to your
        approver.
      </p>
    </form>
  );
}
