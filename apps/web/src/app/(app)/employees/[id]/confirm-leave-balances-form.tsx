"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { classifyRecoveryCredit, confirmLeaveBalances, loadLeaveBalanceFacts, previewLeaveBalanceConfirmation, previewRecoveryClassification, type ConfirmResult } from "@/lib/actions/leaveBalanceConfirmation";
import { BALANCE_KIND_LABEL, nextUnresolvedKind, confirmationDifference, connectionLostMessage, days, lapsedSweepText, MAX_FIGURE, parseFigure, reversedDatesProblem, reviewedOfPart, signed, NO_TEST_APPROVAL_NOTE, type ClassificationPreview, type ConfirmMode, type KindPreview, type LeaveBalanceFacts, type LeaveBalancePreview, type RecoveryCredit } from "@/lib/hr/leaveBalances";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { InfoHint } from "@/components/ui/info-hint";
import { prepareLeaveBalanceChange } from "@/lib/actions/leaveBalanceReview";
import { leaveKindName, reviewNeed, typedChange, type BalanceChangeReview, type BalanceChangeReviews } from "@/lib/hr/leaveBalanceReview";
import { BalanceStatusBadge } from "./balance-status-badge";
import { BalanceChangeReviewPanel } from "./balance-change-review-panel";
import { BreakdownEditor, draftsToRows, emptyRow, type BreakdownDraft } from "./balance-breakdown-editor";

const fmtDate = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

type Step = "edit" | "preview" | "done" | "sent";

/**
 * The one HR form for confirming an employee's leave balances ("Confirm leave balances"), on the Leave tab. Everything shown (hire date, country, the balances,
 * days already reserved for approved future leave, pending requests) is read from the database. For Annual, HR types the days EARNED THROUGH the chosen date (before the
 * approved future leave is taken off); the expected figure is shown beside the entry before typing. A blank field leaves that kind unconfirmed, an explicit 0 confirms zero.
 *
 * What is saved is exactly what was previewed (QA 1a). A preview reply is applied only if nothing was edited since it was requested; it is then FROZEN (the server's
 * normalised payload, the entitlement basis id, the evidence token and its own idempotency key) and Confirm sends only that frozen preview, never the live fields. Any
 * edit of the date, the figures, the mode or the breakdown discards it and requires a new preview; the reason and the tick may change. A retry of the same frozen preview
 * reuses its key; a new preview gets a new one. Date-facts loads are sequenced the same way, so a slow reply for an older date cannot overwrite a newer one.
 *
 * Layout: single column on a phone, two columns from `sm`; every control is at least 44px tall; no horizontal scrolling.
 */
export function ConfirmLeaveBalancesCard({
  facts: initialFacts,
  employeeName,
  companyName,
  open,
  automationLines,
  automationError,
  reviews,
  reviewsError,
}: {
  facts: LeaveBalanceFacts;
  employeeName: string;
  companyName: string;
  open: boolean;
  automationLines?: string[] | null;
  automationError?: string | null;
  /**
   * HR Batch 1: balance changes waiting for a second reviewer, shown on this same card. `null` means the read failed (the card says so). Left out entirely, the card
   * offers no second-reviewer step of its own; the database still refuses a changed figure that nobody else prepared.
   */
  reviews?: BalanceChangeReviews | null;
  reviewsError?: string | null;
}) {
  const router = useRouter();
  const uid = useId();
  const [facts, setFacts] = useState(initialFacts);
  const [date, setDate] = useState(initialFacts.confirmed_through);
  const [annualFigure, setAnnualFigure] = useState("");
  const [mode, setMode] = useState<ConfirmMode | "">("");
  const [recoveryFigure, setRecoveryFigure] = useState("");
  const [rows, setRows] = useState<BreakdownDraft[]>([emptyRow()]);
  const [unclassified, setUnclassified] = useState(false);
  const [step, setStep] = useState<Step>("edit");
  /** The frozen preview: set only from a reply that is still current, cleared by every edit. `key` is its idempotency key. */
  const [frozen, setFrozen] = useState<{ preview: LeaveBalancePreview; key: string } | null>(null);
  const [reason, setReason] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** The date whose facts could not be loaded (set by a failed load, cleared by a successful one). While it is set, nothing about the old date may be shown or saved. */
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  const [result, setResult] = useState<ConfirmResult | null>(null);
  const [reference, setReference] = useState("");
  const [sentFor, setSentFor] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  // Bumped by every edit that changes what a preview would describe. A reply that was requested under an older value is discarded.
  const editVersion = useRef(0);
  // Bumped by every date change and every facts load: only the latest load may apply.
  const factsSeq = useRef(0);
  // Set synchronously on the first confirm, so a double click or double tap sends ONE save.
  const submitting = useRef(false);

  const hire = facts.employee.hire_date;
  const today = facts.employee.local_today;
  // The facts on screen belong to facts.confirmed_through. When the chosen date is another one (still loading, out of range, or the load failed) the old figures must not be
  // shown or used: the form shows the date field and the state of the load instead.
  const blocked = loadFailed !== null || date !== facts.confirmed_through;
  const dateInRange = date !== "" && date >= hire && date <= today;
  const hasHistory = facts.annual.has_ledger_history || facts.annual.has_opening_balance || !!facts.annual.current;
  const atToday = facts.confirmed_through === today;
  const freshAllowed = facts.annual.fresh_start_allowed && date === hire;
  const effectiveMode: ConfirmMode | "" = freshAllowed ? mode : "imported_balance";
  // A kind whose figure cannot be worked out for the chosen date shows no numbers at all and cannot be entered; the other kind is unaffected.
  const annualOk = facts.annual.reconstructable !== false && facts.annual.figure_as_of_date !== null && facts.annual.figure_as_of_date !== undefined;
  const recoveryOk = facts.recovery.reconstructable !== false;
  const annualWhy = facts.annual.reconstruct_note || `The Annual Leave balance through ${fmtDate(facts.confirmed_through)} could not be worked out reliably. Choose another date, such as today.`;
  const recoveryWhy = facts.recovery.reconstruct_note || `The Recovery Leave balance on ${fmtDate(facts.confirmed_through)} could not be worked out reliably. Choose another date, such as today.`;
  const aFig = annualOk ? parseFigure(annualFigure) : undefined;
  const rFig = recoveryOk ? parseFigure(recoveryFigure) : undefined;
  const increase = typeof rFig === "number" ? Math.round((rFig - facts.recovery.spendable) * 100) / 100 : 0;
  const needsBreakdown = increase > 0;
  const pastDate = date < today;
  const pastNote = pastDate && (!facts.annual.reconstructable ? facts.annual.reconstruct_note : !facts.recovery.reconstructable ? facts.recovery.reconstruct_note : null);
  const annualKnown = annualOk;
  const corrected = !!(facts.annual.current || facts.recovery.current);
  // Shortcut rules come only from the database's facts: never offered when it says a fresh start is not allowed, or when a confirmation already exists; the Recovery zero is only
  // filled in when Recovery has no history at all (a zero would otherwise try to overwrite existing Recovery days).
  const recoveryHasHistory = facts.recovery.fresh_zero_allowed !== undefined ? !facts.recovery.fresh_zero_allowed : !!(facts.recovery.has_ledger_history || facts.recovery.credits.length > 0 || facts.recovery.spendable !== 0 || facts.recovery.current);
  const nextKind = nextUnresolvedKind(facts.annual.status, facts.recovery.status);
  const showShortcut = facts.annual.fresh_start_allowed && !facts.annual.current && !facts.recovery.current;

  /** Every edit calls this first: it makes any preview that is in flight or shown obsolete. */
  const edited = () => {
    editVersion.current += 1;
    setFrozen(null);
    setUnderstood(false);
    setStale(false);
  };

  const reloadFacts = (forDate: string, keepMessage?: string) => {
    const mine = ++factsSeq.current;
    startTransition(async () => {
      let r: Awaited<ReturnType<typeof loadLeaveBalanceFacts>>;
      try { r = await loadLeaveBalanceFacts({ employeeId: facts.employee.id, confirmedThrough: forDate }); } catch { r = { error: "network" } as typeof r; } // a lost connection is a failed load, never an error page
      if (mine !== factsSeq.current) return; // a newer date or load exists: this reply is obsolete
      if (r.error || !r.facts) {
        // Never keep the old figures under the new date: the form blocks and offers a retry.
        editVersion.current += 1;
        setFrozen(null);
        setUnderstood(false);
        setLoadFailed(forDate);
        return;
      }
      editVersion.current += 1; // new facts make any preview computed from the old ones obsolete
      setLoadFailed(null);
      setFacts(r.facts);
      setDate(r.facts.confirmed_through);
      setStale(false);
      setError(null);
      setNotice(keepMessage ?? null);
      setStep("edit");
      setFrozen(null);
      setUnderstood(false);
    });
  };

  const buildInput = () => {
    const annual = typeof aFig === "number" && effectiveMode ? { figure: aFig, mode: effectiveMode } : null;
    const recovery = typeof rFig === "number" ? { figure: rFig, breakdown: needsBreakdown && !unclassified ? draftsToRows(rows) : [], acknowledgeUnclassified: needsBreakdown && unclassified } : null;
    return { employeeId: facts.employee.id, confirmedThrough: date, annual, recovery };
  };

  const goPreview = () => {
    setError(null);
    setNotice(null);
    if (blocked) return setError("The balances for this date are not loaded. Load them first.");
    const reversedRow = needsBreakdown && !unclassified ? draftsToRows(rows).map((r, i) => reversedDatesProblem(r, i + 1)).find((x) => x) : null;
    if (reversedRow) return setError(reversedRow);
    if (aFig === null) return setError(`Annual days: enter a number from 0 to ${MAX_FIGURE} such as 12 or 12.5, or leave it blank to leave Annual unconfirmed.`);
    if (rFig === null) return setError(`Recovery days: enter a number from 0 to ${MAX_FIGURE} such as 2 or 2.5, or leave it blank to leave Recovery unconfirmed.`);
    if (aFig === undefined && rFig === undefined) return setError("Enter the Annual days earned through the date, the Recovery days spendable, or both. A blank field is left unconfirmed; type 0 to confirm zero.");
    if (aFig !== undefined && !effectiveMode) return setError("Choose whether the Annual figure already includes the joining-date entitlement (imported balance) or the entitlement should be added (fresh start).");
    if (needsBreakdown && !unclassified && rows.every((r) => !r.days && !r.earned && !r.expiry)) return setError(`The Recovery figure is ${days(increase)} higher than the spendable balance. Add the dates for those days, or choose "I have no dates".`);
    // The input is captured NOW. If the person edits anything before the reply arrives, the reply is discarded (editVersion moved on).
    const asked = editVersion.current;
    const snapshot = buildInput();
    startTransition(async () => {
      let out: Awaited<ReturnType<typeof previewLeaveBalanceConfirmation>>;
      try { out = await previewLeaveBalanceConfirmation(snapshot); } catch { out = { error: "The connection was lost before the preview arrived. Nothing was saved. Check your connection and press Preview again." } as typeof out; }
      if (asked !== editVersion.current) {
        setNotice("You changed the form while the preview was loading, so that preview was discarded. Press Preview again to check the new figures.");
        return;
      }
      if (out.error || !out.preview) { setError(out.error ?? "Could not prepare the preview."); return; }
      submitting.current = false;
      setFrozen({ preview: out.preview, key: newKey() });
      setReason("");
      setUnderstood(false);
      setStale(false);
      setStep("preview");
    });
  };

  const submit = () => {
    if (submitting.current || !frozen) return;
    if (!understood) return setError("Tick the box to confirm you have checked the figures.");
    const pv = frozen.preview;
    if (pv.reasonRequired && reason.trim().length === 0) return setError(`A reason is required. ${pv.reasonWhy ?? ""}`.trim());
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      // Exactly the frozen preview: its payload, basis, evidence token and key. Nothing from the live fields.
      let out: Awaited<ReturnType<typeof confirmLeaveBalances>>;
      try {
        out = await confirmLeaveBalances({ ...pv.payload, reason: reason.trim() || undefined, evidenceToken: pv.evidenceToken, basisId: pv.basis?.id ?? null, reviewed: pv.reviewed, idempotencyKey: frozen.key, understood: true });
      } catch {
        // The reply was lost: the save may have been committed. The same frozen preview and key are kept, so pressing the button again returns the original receipt, never a second posting.
        setError(connectionLostMessage("Confirm"));
        submitting.current = false;
        return;
      }
      if (out.error || !out.result) {
        setError(out.error ?? "Could not save.");
        setStale(out.stale);
        // A failed save can be retried with the same frozen preview and key (never a second posting); a stale one needs a new preview.
        submitting.current = false;
        return;
      }
      setResult(out.result);
      setStep("done");
      router.refresh();
    });
  };

  /** HR Batch 1: a figure that changes a balance goes to a second reviewer. Sends exactly the frozen preview (its payload, evidence token and key); posts nothing. */
  const sendForReview = () => {
    if (submitting.current || !frozen) return;
    if (!understood) return setError("Tick the box to confirm you have checked the figures.");
    if (reason.trim().length < 3) return setError("A reason is required: say why the balance is being changed. The second reviewer reads it.");
    if (reference.trim().length < 2) return setError("A reference is required: name the record this figure comes from (for example the leave card, payslip or case number).");
    const pv = frozen.preview;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      let out: Awaited<ReturnType<typeof prepareLeaveBalanceChange>>;
      try {
        out = await prepareLeaveBalanceChange({
          employeeId: pv.payload.employeeId,
          confirmedThrough: pv.payload.confirmedThrough,
          annual: pv.payload.annual ? { figure: pv.payload.annual.figure, mode: pv.payload.annual.mode } : null,
          recovery: pv.payload.recovery ? { figure: pv.payload.recovery.figure, breakdown: pv.payload.recovery.breakdown.map((r) => ({ days: r.days, earned_date: r.earned_date ?? null, expiry_date: r.expiry_date ?? null, note: r.note ?? null })), acknowledgeUnclassified: pv.payload.recovery.acknowledgeUnclassified } : null,
          reason: reason.trim(),
          reference: reference.trim(),
          evidenceToken: pv.evidenceToken,
          idempotencyKey: frozen.key,
        });
      } catch {
        // The reply was lost: it may have been sent. The same frozen preview and key are kept, so pressing again never makes a second one.
        setError(connectionLostMessage("Send to a second reviewer"));
        submitting.current = false;
        return;
      }
      submitting.current = false;
      if (out.error || !out.review) { setError(out.error ?? "Could not send this for review."); return; } // everything typed is kept
      setSentFor((out.reviews ?? [out.review]).map((r) => leaveKindName(r.leaveTypeCode)));
      setStep("sent");
      router.refresh();
    });
  };

  /** The second reviewer presses "Use these figures": the prepared figure, date and mode are filled in, ready to preview. Nothing is saved by this. */
  const fillReviewFigures = (r: BalanceChangeReview) => {
    edited();
    setError(null);
    setStep("edit");
    if (r.leaveKind === "annual") { setAnnualFigure(String(r.proposedFigure)); if (r.mode) setMode(r.mode); }
    if (r.leaveKind === "recovery") setRecoveryFigure(String(r.proposedFigure));
    if (r.effectiveDate && r.effectiveDate !== date) {
      setDate(r.effectiveDate);
      reloadFacts(r.effectiveDate, `The figure ${r.preparedByName ?? "the preparer"} sent for review is filled in. Check it against the record named in the reference, then preview and confirm.`);
    } else {
      setNotice(`The figure ${r.preparedByName ?? "the preparer"} sent for review is filled in. Check it against the record named in the reference, then preview and confirm.`);
    }
  };

  const input = "h-11";
  const preview = frozen?.preview ?? null;
  // Which button the preview step offers. Without the reviews (older callers) the card behaves as before and the database refuses a changed figure nobody else prepared.
  const need = preview && reviews !== undefined ? reviewNeed(preview, reviews?.waiting ?? [], reviews?.secondReviewerRequired ?? true) : null;
  const waitingCount = reviews?.waiting.length ?? 0;
  const asOf = fmtDate(facts.confirmed_through);
  const summary = (p: KindPreview) => (
    <section key={p.kind} className="space-y-2 rounded-md border border-border p-3" data-testid={`preview-${p.kind}`} aria-label={`${p.title} preview`}>
      <h4 className="text-sm font-semibold">{p.title}</h4>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">{p.kind === "annual" ? `Annual Leave balance left through ${fmtDate(p.effectiveDate)} on the ledger (after leave already taken, before approved future leave)` : p.effectiveDate === today ? "Recovery Leave spendable now" : `Recovery Leave spendable on ${fmtDate(p.effectiveDate)}`}</dt><dd data-testid={`preview-${p.kind}-current`}>{days(p.current)}</dd></div>
        <div><dt className="text-muted-foreground">HR figure</dt><dd data-testid={`preview-${p.kind}-hr`}>{days(p.hrFigure)}</dd></div>
        <div><dt className="text-muted-foreground">Difference to post</dt><dd className="font-medium" data-testid={`preview-${p.kind}-difference`}>{p.difference === 0 ? "0 (nothing is posted; the confirmation is still recorded)" : `${signed(p.difference)} day${Math.abs(p.difference) === 1 ? "" : "s"}`}</dd></div>
        <div><dt className="text-muted-foreground">Effective date</dt><dd data-testid={`preview-${p.kind}-date`}>{fmtDate(p.effectiveDate)}</dd></div>
        <div><dt className="text-muted-foreground">{p.kind === "annual" ? "Annual Leave available after confirming" : p.effectiveDate === today ? "Recovery Leave spendable after confirming" : `Recovery Leave spendable on ${fmtDate(p.effectiveDate)} after confirming`}</dt><dd className="font-medium" data-testid={`preview-${p.kind}-result`}>{days(p.resultingBalance)}</dd></div>
        {p.alreadyDeducted !== null ? <div><dt className="text-muted-foreground">Already reserved for future approved leave</dt><dd data-testid="preview-already-deducted">{days(p.alreadyDeducted)} (already deducted, not subtracted again)</dd></div> : null}
        {p.grantDue !== null ? <div><dt className="text-muted-foreground">Granted by this confirmation (joining-date entitlement)</dt><dd data-testid="preview-grant-due">{days(p.grantDue)}</dd></div> : null}
      </dl>
      {p.parts && p.parts.length > 0 ? (
        <ul className="space-y-1 text-sm" data-testid="preview-recovery-parts">
          {p.parts.map((part, i) => (
            <li key={i} data-testid={`preview-recovery-part-${i}`}>
              <span className="font-medium">Part {i + 1}: {days(part.days)}</span>{part.earnedDate ? `, earned ${fmtDate(part.earnedDate)}` : ""}, expires {fmtDate(part.expiryDate)}{!part.earnedDate ? " (the documented date)" : preview?.payload.recovery?.breakdown[i]?.expiry_date ? " (the documented date)" : " (from the Recovery window rule)"}.
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{p.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      <p className="text-sm" data-testid={`preview-${p.kind}-next`}><span className="font-medium">What automation does next: </span>{p.automationNext}</p>
    </section>
  );

  const statusRow = (label: string, k: "annual" | "recovery") => (
    <div className="space-y-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="space-y-1">
        <BalanceStatusBadge status={facts[k].status} testId={`status-${k}`} />
        {facts[k].current ? <span className="block text-muted-foreground">Confirmed through {fmtDate(facts[k].current!.confirmed_through)}: {days(facts[k].current!.hr_figure)}{facts[k].current!.created_by_name ? ` by ${facts[k].current!.created_by_name}` : ""}.</span> : null}
        {facts[k].reasons.map((r) => <span key={r} className="block text-warning">{r}</span>)}
      </dd>
    </div>
  );

  const a = facts.annual;
  const earned = a.figure_as_of_date;
  const basisRow = (label: string, testId: string, value: string, note?: string) => (
    <div className="flex flex-wrap justify-between gap-x-3"><dt className="text-muted-foreground">{label}</dt><dd className="font-medium" data-testid={testId}>{value}{note ? <span className="font-normal text-muted-foreground"> {note}</span> : null}</dd></div>
  );

  return (
    <details id="opening-balances" open={open || step !== "edit" || waitingCount > 0 || reviews === null || undefined} className="rounded-md border border-border p-3" data-testid="opening-balances-card">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
        Confirm leave balances{" "}
        <BalanceStatusBadge status={facts.annual.status === "needs_review" || facts.recovery.status === "needs_review" ? "needs_review" : facts.annual.status === "confirmed" && facts.recovery.status === "confirmed" ? "confirmed" : "pending"} testId="status-overall" />
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-normal text-muted-foreground" data-testid="summary-kinds">
          <BalanceStatusBadge status={facts.annual.status} label="Annual" testId="summary-annual" />
          <BalanceStatusBadge status={facts.recovery.status} label="Recovery" testId="summary-recovery" />
          {nextKind ? <span data-testid="next-balance">Next: {BALANCE_KIND_LABEL[nextKind]}</span> : null}
          {waitingCount > 0 ? <span className="font-medium text-warning" data-testid="summary-waiting-review">Waiting for a second reviewer</span> : null}
        </span>
      </summary>
      <div className="mt-3 space-y-4">
        <p className="text-sm text-muted-foreground" data-testid="opening-balances-context">
          For <span className="font-medium text-foreground">{employeeName}</span> · {companyName}
        </p>

        {reviews !== undefined ? <BalanceChangeReviewPanel employeeId={facts.employee.id} reviews={reviews} loadError={reviewsError} onUseFigures={fillReviewFigures} /> : null}

        {blocked ? null : <>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2" data-testid="balance-facts">
          <div><dt className="text-muted-foreground">Hire date</dt><dd data-testid="fact-hire-date">{fmtDate(hire)}</dd></div>
          <div><dt className="text-muted-foreground">Country</dt><dd data-testid="fact-country">{facts.employee.country_code}</dd></div>
          <div><dt className="text-muted-foreground">{atToday ? "Annual Leave available now" : `Annual Leave available on ${asOf}`}</dt><dd data-testid="fact-annual-net">{annualOk ? days(facts.annual.ledger_net) : "Not available for this date"}</dd></div>
          <div><dt className="text-muted-foreground">{atToday ? "Recovery Leave spendable now" : `Recovery Leave spendable on ${asOf}`}</dt><dd data-testid="fact-recovery-spendable">{recoveryOk ? days(facts.recovery.spendable) : "Not available for this date"}</dd></div>
          <div><dt className="text-muted-foreground">Annual Leave already reserved for future approved leave</dt><dd data-testid="fact-future-deducted">{annualOk ? days(facts.annual.future_deducted_days) : "Not available for this date"}</dd></div>
          <div><dt className="text-muted-foreground">Annual Leave pending requests (separate: not reserved yet, not counted)</dt><dd data-testid="fact-pending-days">{annualOk ? days(facts.annual.pending_request_days) : "Not available for this date"}</dd></div>
          {statusRow("Annual Leave", "annual")}
          {statusRow("Recovery Leave", "recovery")}
        </dl>

        <div className="space-y-1 text-sm" data-testid="automation-next" data-safe-unconfirmed-path={facts.annual.safe_unconfirmed_path === undefined ? undefined : String(facts.annual.safe_unconfirmed_path)}>
          <p data-testid="automation-next-annual"><span className="font-medium">Annual Leave, what automation does next: </span>{facts.automation_next.annual}</p>
          <p data-testid="automation-next-recovery"><span className="font-medium">Recovery Leave, what automation does next: </span>{facts.automation_next.recovery}</p>
          <p className="text-muted-foreground" data-testid="baseline-note">Saving a confirmation stores a baseline. It does not switch any job on: the lines below say whether each job is on.</p>
        </div>
        {automationError ? <p className="text-sm text-warning" data-testid="automation-error">{automationError}</p> : null}
        {automationLines && automationLines.length > 0 ? (
          <ul className="space-y-0.5 text-sm text-muted-foreground" data-testid="automation-status">{automationLines.map((l) => <li key={l}>{l}</li>)}</ul>
        ) : null}

        {facts.recovery.unclassified_days > 0 ? (
          <UnclassifiedCredits facts={facts} onDone={(m) => reloadFacts(date, m)} />
        ) : null}
        </>}

        {loadFailed !== null && step !== "edit" ? (
          <div className="space-y-2" data-testid="date-load-failed">
            <Alert variant="destructive">Could not load the balances for {fmtDate(loadFailed)}. Nothing was saved and the figures on screen are not current.</Alert>
            <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => reloadFacts(loadFailed)} data-testid="date-load-retry">Try loading them again</Button>
          </div>
        ) : null}

        {step === "sent" ? (
          <div className="space-y-3" data-testid="confirm-sent-for-review">
            <Alert variant="success">
              Sent to a second reviewer{sentFor.length > 0 ? ` (${sentFor.join(" and ")})` : ""}. Nothing has been posted and the balance is unchanged. Another HR Admin of {companyName} must check it and confirm the same figure; you will see the result on this card.
            </Alert>
            <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" onClick={() => { edited(); setAnnualFigure(""); setRecoveryFigure(""); setMode(""); setRows([emptyRow()]); setUnclassified(false); setReason(""); setReference(""); setStep("edit"); reloadFacts(date); }}>Done</Button>
          </div>
        ) : step === "done" && result ? (
          <div className="space-y-3" data-testid="confirm-saved">
            <Alert variant="success">
              {result.replayed ? "Already saved: this exact confirmation was saved earlier, so nothing was posted again. " : "Saved. "}
              Confirmed through {fmtDate(result.confirmed_through)}.
              {result.annual ? ` Annual Leave: ${result.annual.posted_delta === 0 ? "nothing posted" : `${signed(result.annual.posted_delta)} days posted`}, balance ${days(result.annual.resulting_balance)}${result.annual.status === "needs_review" ? " (needs review: automatic accrual stays held until it is resolved)" : ""}.` : ""}
              {result.recovery ? ` Recovery Leave: ${result.recovery.posted_delta === 0 ? "nothing posted" : `${signed(result.recovery.posted_delta)} days posted`}, balance ${days(result.recovery.resulting_balance)}${result.recovery.unclassified_days ? `, ${days(result.recovery.unclassified_days)} kept unclassified for review` : ""}.` : ""}
            </Alert>
            <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" onClick={() => { edited(); setAnnualFigure(""); setRecoveryFigure(""); setMode(""); setRows([emptyRow()]); setUnclassified(false); setResult(null); reloadFacts(date); }}>Done</Button>
          </div>
        ) : step === "preview" && preview ? (
          <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (need?.kind === "send") sendForReview(); else if (need?.kind !== "own" && need?.kind !== "different") submit(); }} data-testid="confirm-preview">
            <h3 className="text-sm font-semibold">Check before saving: {employeeName}, through {fmtDate(preview.confirmedThrough)}</h3>
            {[preview.annual, preview.recovery].filter((p): p is KindPreview => p !== null).map(summary)}
            {preview.exceptions.length > 0 ? (
              <Alert variant="warning" data-testid="preview-exceptions">
                <p className="font-medium">Needs your attention</p>
                <ul className="list-disc pl-5">{preview.exceptions.map((x) => <li key={x}>{x}</li>)}</ul>
              </Alert>
            ) : null}
            {[preview.annual, preview.recovery].filter((p): p is KindPreview => p !== null && p.kind === "annual" && (p.current < 0 || p.resultingBalance < 0)).map((p) => (
              <Alert key="advance" variant="warning" data-testid="preview-advance">
                {p.current < 0 ? `The Annual Leave balance through this date is ${days(-p.current)} of advance leave outstanding (leave taken before it was earned), not a zero balance. ` : ""}
                {p.resultingBalance < 0 ? `After this confirmation ${days(-p.resultingBalance)} of advance Annual Leave stay outstanding. They are kept as a negative balance for reconciliation and are never turned into unpaid leave or a wage deduction automatically.` : "After this confirmation no advance leave is outstanding."}
              </Alert>
            ))}
            {need?.kind === "send" ? (
              <Alert variant="warning" data-testid="review-needed">
                {need.changed.map((p) => `${p.title}: ${signed(typedChange(p))} days against the ledger.`).join(" ")} A change to a balance is prepared by one HR Admin and approved by another, so this is sent to a second reviewer. Sending posts nothing.
              </Alert>
            ) : need?.kind === "approve" ? (
              <Alert variant="default" data-testid="review-approving">
                {need.reviews.map((r) => `${r.preparedByName ?? "Another HR Admin"} prepared this ${leaveKindName(r.leaveTypeCode)} figure (reason: ${r.reason}; reference: ${r.reference}).`).join(" ")} You are the second reviewer: confirming approves it and posts the difference once.
              </Alert>
            ) : need?.kind === "own" ? (
              <Alert variant="warning" data-testid="review-own">You prepared this change, so a different HR Admin must review and confirm it. It is waiting for a second reviewer; nothing has been posted.</Alert>
            ) : need?.kind === "different" ? (
              <Alert variant="warning" data-testid="review-different">
                {need.reviews.map((r) => `${r.preparedByName ?? "Another HR Admin"} sent a different ${leaveKindName(r.leaveTypeCode)} figure for review (${days(r.proposedFigure)} through ${fmtDate(r.effectiveDate)}).`).join(" ")} Use those figures to approve them, or reject that change at the top of this card before entering another.
              </Alert>
            ) : null}
            <p className="text-sm" data-testid="deduction-statement">{preview.deductionStatement}</p>
            <p className="text-sm text-muted-foreground">{NO_TEST_APPROVAL_NOTE}</p>
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-reason`}>Reason{preview.reasonRequired || need?.kind === "send" ? " (required, kept in the audit history)" : " (optional)"}</Label>
              {preview.reasonWhy ? <p className="text-sm text-muted-foreground">{preview.reasonWhy}</p> : null}
              <Textarea id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required={preview.reasonRequired} className="min-h-20" data-testid="confirm-reason" />
            </div>
            {need?.kind === "send" ? (
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-reference`}>Reference (required): the record this figure comes from</Label>
                <p className="text-sm text-muted-foreground">For example the leave card, payslip or case number. The second reviewer checks the figure against it.</p>
                <Input id={`${uid}-reference`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} className="h-11" data-testid="confirm-reference" />
              </div>
            ) : null}
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 size-5 shrink-0" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} data-testid="confirm-understood" />
              <span>I have checked these figures for {employeeName}. I understand leave already reserved is not subtracted again and that saving posts only the difference shown.</span>
            </label>
            {error ? <Alert variant="destructive" data-testid="confirm-error">{error}</Alert> : null}
            {stale ? (
              <div className="space-y-2" data-testid="confirm-stale">
                <p className="text-sm">Your typed figures are kept. Reload the latest balances, then preview and confirm again.</p>
                <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => reloadFacts(date, "The balances were reloaded. Your figures are still filled in: preview them again before confirming.")}>Reload the latest balances</Button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row">
                {need?.kind === "send" ? (
                  <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} data-testid="confirm-send-review">{pending ? "Sending…" : "Send to a second reviewer"}</Button>
                ) : need?.kind === "own" || need?.kind === "different" ? null : (
                  <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} data-testid="confirm-submit">{pending ? "Saving…" : need?.kind === "approve" ? "Approve and confirm" : "Confirm leave balances"}</Button>
                )}
                <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => { edited(); setStep("edit"); setError(null); }}>Back to edit</Button>
              </div>
            )}
          </form>
        ) : (
          <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); goPreview(); }} data-testid="confirm-edit">
            {!blocked && corrected ? (
              <p className="rounded-md border border-border p-3 text-sm" data-testid="correct-heading">
                <span className="font-medium">Correct a confirmed balance.</span> {facts.annual.current && facts.recovery.current ? "Annual Leave and Recovery Leave are" : facts.annual.current ? "Annual Leave is" : "Recovery Leave is"} already confirmed. Enter the corrected figure, preview it, and give a reason: the earlier confirmation stays in the history and only the difference is posted.
              </p>
            ) : null}
            {blocked ? null : <p className="flex items-center gap-1 text-sm">
              {a.current || facts.recovery.current ? "Enter the corrected figures." : "Enter the figures to confirm."} Blank means not confirmed; 0 confirms zero.
              <InfoHint label="Confirm leave balances">
                <p>Saving never rewrites history. If your figure differs from the ledger, only the difference is posted, as one linked, audited entry. A match posts nothing and still records the confirmation. Once the owner switches the monthly job on, it adds only what is earned after this date.</p>
              </InfoHint>
            </p>}

            {!blocked && showShortcut ? (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="text-sm">New starter with nothing carried over?</p>
                <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" data-testid="fresh-start-shortcut"
                  onClick={() => {
                    edited();
                    const withRecovery = !recoveryHasHistory;
                    const msg = withRecovery
                      ? "Filled in for a new starter: confirmed on the joining date, 0 Annual extra days and 0 Recovery days. Press Preview to check it."
                      : "Filled in for a new starter: confirmed on the joining date, 0 Annual extra days. Recovery Leave already has history, so its figure is left blank. Press Preview to check it.";
                    setDate(hire); setAnnualFigure("0"); setRecoveryFigure(withRecovery ? "0" : ""); setMode("fresh_start"); setNotice(msg);
                    if (date !== hire) reloadFacts(hire, msg); else factsSeq.current += 1;
                  }}>
                  {!recoveryHasHistory ? "Confirm 0 and 0 for a new starter" : "Confirm 0 Annual days for a new starter"}
                </Button>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-date`}>Confirmation date (the person&apos;s local calendar)</Label>
              <Input id={`${uid}-date`} className={input} type="date" min={hire} max={today} value={date} data-testid="confirm-date"
                onChange={(e) => { edited(); setDate(e.target.value); factsSeq.current += 1; if (e.target.value && e.target.value >= hire && e.target.value <= today) reloadFacts(e.target.value); }} />
              <p className="text-sm text-muted-foreground">The date starts at the one OS suggests for this person. Not before {fmtDate(hire)}, not in the future.</p>
              {pastNote && !blocked ? <p className="text-sm text-warning" data-testid="past-date-note">{pastNote}</p> : null}
            </div>

            {blocked ? (
              !dateInRange ? (
                <p className="text-sm text-warning" data-testid="date-invalid">Choose a date from {fmtDate(hire)} to {fmtDate(today)}. The balances are shown once a valid date is chosen.</p>
              ) : loadFailed !== null ? (
                <div className="space-y-2" data-testid="date-load-failed">
                  <Alert variant="destructive">Could not load the balances for {fmtDate(loadFailed)}. Nothing was saved and no figures are shown for this date.</Alert>
                  <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => reloadFacts(loadFailed)} data-testid="date-load-retry">Try loading them again</Button>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground" role="status" data-testid="date-loading">Loading the balances for {fmtDate(date)}…</p>
              )
            ) : (<>
            <div className="grid gap-4 sm:grid-cols-2">
              <fieldset className="space-y-3 rounded-md border border-border p-3" data-testid="annual-entry">
                <legend className="px-1 text-sm font-semibold">Annual Leave</legend>
                <p className="text-sm" data-testid="annual-explainer">Enter the balance left after leave already taken and before approved future leave. That is the days credited, minus the days already used. Leave approved for later dates is not taken off it.</p>
                <dl className="space-y-1 text-sm" data-testid="annual-basis" aria-label="Annual Leave: what OS shows through the chosen date">
                  {!annualKnown ? (
                    <div className="text-warning" data-testid="basis-annual-unknown">{annualWhy} Annual cannot be confirmed for this date.</div>
                  ) : hasHistory ? (
                    basisRow(`OS shows left through ${asOf} (after leave taken, before approved future leave)`, "basis-annual-earned", days(earned as number))
                  ) : (
                    <div className="text-warning" data-testid="basis-annual-nohistory">OS holds no leave history for this person, so the starting figure is unknown. Check your own records (contract, last payslip or leave card) and enter what the person had. OS suggests no number.</div>
                  )}
                  {annualOk ? basisRow("Already reserved for future approved leave", "basis-annual-reserved", days(a.future_deducted_days)) : null}
                  {annualOk ? basisRow(atToday ? "Available now" : `Available on ${asOf}`, "basis-annual-available", days(a.ledger_net)) : null}
                  {annualOk ? basisRow("Pending requests (separate, not reserved, not counted)", "basis-annual-pending", days(a.pending_request_days)) : null}
                </dl>
                <div className="space-y-1.5">
                  <Label htmlFor={`${uid}-annual`}>Annual Leave balance through {asOf} (after leave taken, before approved future leave)</Label>
                  <Input id={`${uid}-annual`} className={input} type="number" inputMode="decimal" min={0} max={MAX_FIGURE} step={0.5} placeholder="Blank = not confirmed" value={annualOk ? annualFigure : ""} disabled={!annualKnown} onChange={(e) => { edited(); setAnnualFigure(e.target.value); }} data-testid="annual-figure" aria-describedby={`${uid}-annual-hint`} />
                  {annualKnown && hasHistory ? <p className="text-sm" data-testid="annual-os-figure">OS figure to compare: <span className="font-medium">{days(earned as number)}</span> through {asOf}.</p> : null}
                  {annualKnown && hasHistory && typeof aFig === "number" ? (
                    <p className="text-sm font-medium" role="status" aria-live="polite" data-testid="annual-difference">
                      {confirmationDifference(aFig, earned as number) === 0
                        ? `Posts nothing (0 days): your figure matches OS. Available stays ${days(a.ledger_net)}.`
                        : `Difference to post: ${signed(confirmationDifference(aFig, earned as number))} day${Math.abs(confirmationDifference(aFig, earned as number)) === 1 ? "" : "s"} (you entered ${days(aFig)}, OS shows ${days(earned as number)}).`}
                    </p>
                  ) : null}
                  <p id={`${uid}-annual-hint`} className="text-sm text-muted-foreground" data-testid="annual-hint">
                    {!annualKnown ? "Not available for this date." : !hasHistory ? "Blank leaves Annual unconfirmed; 0 confirms zero." : a.future_deducted_days > 0
                      ? `Do not type the available figure (${days(a.ledger_net)}): the ${days(a.future_deducted_days)} reserved for approved future leave are already taken off it. Blank leaves Annual unconfirmed; 0 confirms zero.`
                      : "Blank leaves Annual unconfirmed; 0 confirms zero."}
                  </p>
                </div>
              </fieldset>
              <fieldset className="space-y-3 rounded-md border border-border p-3" data-testid="recovery-entry">
                <legend className="px-1 text-sm font-semibold">Recovery Leave</legend>
                <dl className="space-y-1 text-sm" data-testid="recovery-basis" aria-label="Recovery Leave: what the ledger shows through the chosen date">
                  {!recoveryOk ? <div className="text-warning" data-testid="basis-recovery-unknown">{recoveryWhy} Recovery cannot be confirmed for this date.</div> : null}
                  {recoveryOk ? basisRow(atToday ? "Spendable now" : `Spendable on ${asOf}`, "basis-recovery-spendable", days(facts.recovery.spendable)) : null}
                  {recoveryOk && facts.recovery.unclassified_days > 0 ? basisRow("Without dates (unclassified)", "basis-recovery-unclassified", days(facts.recovery.unclassified_days)) : null}
                  {recoveryOk && (facts.recovery.lapsing_days ?? 0) > 0 ? basisRow("Already lapsed, not spendable", "basis-recovery-lapsing", days(facts.recovery.lapsing_days as number), "(the next expiry run records them)") : null}
                </dl>
                <div className="space-y-1.5">
                  <Label htmlFor={`${uid}-recovery`}>Recovery Leave days spendable {atToday ? "now" : `on ${asOf}`}</Label>
                  <Input id={`${uid}-recovery`} className={input} type="number" inputMode="decimal" min={0} max={MAX_FIGURE} step={0.5} placeholder="Blank = not confirmed" value={recoveryOk ? recoveryFigure : ""} disabled={!recoveryOk} onChange={(e) => { edited(); setRecoveryFigure(e.target.value); }} data-testid="recovery-figure" />
                  <p className="text-sm text-muted-foreground">{recoveryOk ? "Type the days the person can spend. This is separate from Annual Leave." : "Not available for this date."}</p>
                </div>
              </fieldset>
            </div>

            {freshAllowed && aFig !== undefined ? (
              <fieldset className="space-y-2 rounded-md border border-border p-3" data-testid="mode-choice">
                <legend className="px-1 text-sm font-medium">Does the Annual figure already include the entitlement due on the joining date?</legend>
                <label className="flex min-h-11 items-start gap-3 text-sm"><input type="radio" name={`${uid}-mode`} className="mt-1 size-5 shrink-0" checked={mode === "fresh_start"} onChange={() => { edited(); setMode("fresh_start"); }} data-testid="mode-fresh" /><span><span className="font-medium">No: new starter.</span> Add the entitlement due on the joining date, then the figure above on top (usually 0).</span></label>
                <label className="flex min-h-11 items-start gap-3 text-sm"><input type="radio" name={`${uid}-mode`} className="mt-1 size-5 shrink-0" checked={mode === "imported_balance"} onChange={() => { edited(); setMode("imported_balance"); }} data-testid="mode-imported" /><span><span className="font-medium">Yes: imported balance.</span> The figure above is the balance the person has and already includes it. Nothing is added on top.</span></label>
              </fieldset>
            ) : aFig !== undefined ? (
              <p className="text-sm text-muted-foreground" data-testid="mode-imported-note">The Annual figure is treated as an imported balance: it is the balance left through the date and already includes any entitlement granted up to it.</p>
            ) : null}

            {needsBreakdown ? (
              <div className="space-y-3 rounded-md border border-border p-3" data-testid="recovery-breakdown-section">
                <p className="text-sm font-medium">{days(increase)} more Recovery Leave days than are spendable now. When were they earned?</p>
                <p className="text-sm text-muted-foreground">Give each part with the date it was earned or its documented expiry date. The rows must add up to {days(increase)}. Expiry follows the documented date or the existing Recovery window; nothing is guessed. The earned date cannot be after the expiry date. A part that has already expired cannot be added here.</p>
                <label className="flex min-h-11 items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-1 size-5 shrink-0" checked={unclassified} onChange={(e) => { edited(); setUnclassified(e.target.checked); }} data-testid="recovery-unclassified" />
                  <span>I have no dates; keep these {days(increase)} as unclassified for review. They never expire on their own and stay flagged for HR until dates are supplied.</span>
                </label>
                {!unclassified ? <BreakdownEditor idPrefix="recovery" rows={rows} onChange={(r) => { edited(); setRows(r); }} target={increase} disabled={pending} /> : null}
              </div>
            ) : null}
            </>)}

            {notice ? <Alert data-testid="confirm-notice">{notice}</Alert> : null}
            {error ? <Alert variant="destructive" data-testid="confirm-error">{error}</Alert> : null}
            <p className="text-sm text-muted-foreground">Nothing is saved yet. Preview shows the exact difference first.</p>
            <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending || blocked || (!annualOk && !recoveryOk)} data-testid="preview-submit">{pending ? "Working…" : corrected ? "Preview correction" : "Preview"}</Button>
          </form>
        )}

        {facts.annual.history.length + facts.recovery.history.length > 0 ? (
          <details className="text-sm" data-testid="confirmation-history">
            <summary className="min-h-11 cursor-pointer py-2 font-medium">Earlier confirmations</summary>
            <ul className="space-y-1 text-muted-foreground">
              {[...facts.annual.history.map((h) => ({ ...h, label: "Annual" })), ...facts.recovery.history.map((h) => ({ ...h, label: "Recovery" }))].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).map((h) => (
                <li key={h.id}>{h.label}: {fmtDate(h.confirmed_through)}, {days(h.hr_figure)} ({h.kind === "correction" ? "correction" : "confirmation"}{h.status === "superseded" ? ", replaced" : ""}){h.reason ? `. Reason: ${h.reason}` : ""}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </details>
  );
}

/** Unclassified Recovery amounts waiting for HR review, and the action that classifies the REMAINING units once when dates are found. */
function UnclassifiedCredits({ facts, onDone }: { facts: LeaveBalanceFacts; onDone: (message: string) => void }) {
  const credits = facts.recovery.credits.filter((c) => c.unclassified);
  return (
    <section className="space-y-3 rounded-md border border-warning/50 p-3" data-testid="unclassified-credits" aria-label="Unclassified Recovery Leave">
      <h3 className="text-sm font-semibold">Recovery Leave without dates: {days(facts.recovery.unclassified_days)} for review</h3>
      <p className="text-sm text-muted-foreground">These Recovery Leave days keep their rights and do not expire on their own. When the dates are found, classify the remaining days once. The preview shows first how many days will be spendable afterwards: a part whose expiry date has already passed is not spendable, and you must tick that part yourself before it is saved. Annual Leave confirmation is not affected.</p>
      {credits.map((c) => <ClassifyCredit key={c.id} credit={c} employeeId={facts.employee.id} today={facts.employee.local_today} onDone={onDone} />)}
    </section>
  );
}

function ClassifyCredit({ credit, employeeId, today, onDone }: { credit: RecoveryCredit; employeeId: string; today: string; onDone: (m: string) => void }) {
  const uid = useId();
  const id = `classify-${credit.id}`;
  const [rows, setRows] = useState<BreakdownDraft[]>([emptyRow()]);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [frozen, setFrozen] = useState<{ preview: ClassificationPreview; key: string } | null>(null);
  /** One tick per part, by position. Only a part the preview marks lapsed can be ticked, and only a ticked lapsed part is ever acknowledged. */
  const [acks, setAcks] = useState<boolean[]>([]);
  const [pending, startTransition] = useTransition();
  const editVersion = useRef(0);
  const busy = useRef(false);

  const edited = (next: BreakdownDraft[]) => { editVersion.current += 1; setFrozen(null); setAcks([]); setRows(next); };

  const goPreview = () => {
    setError(null);
    setNotice(null);
    const reversed = rows.map((r, i) => reversedDatesProblem({ earned_date: r.earned, expiry_date: r.expiry }, i + 1)).find((x) => x);
    if (reversed) return setError(reversed);
    const asked = editVersion.current;
    startTransition(async () => {
      let out: Awaited<ReturnType<typeof previewRecoveryClassification>>;
      try { out = await previewRecoveryClassification({ employeeId, creditId: credit.id, breakdown: draftsToRows(rows) }); } catch { out = { error: "The connection was lost before the preview arrived. Nothing was saved. Check your connection and press Preview again." } as typeof out; }
      if (asked !== editVersion.current) { setNotice("You changed the dates while the preview was loading, so it was discarded. Preview again."); return; }
      if (out.error || !out.preview) { setError(out.error ?? "Could not prepare the preview."); return; }
      busy.current = false;
      setFrozen({ preview: out.preview, key: newKey() });
      setAcks(out.preview.parts.map(() => false));
    });
  };

  const save = () => {
    if (busy.current || !frozen) return;
    const pv = frozen.preview;
    if (pv.problems.length > 0) return setError(pv.problems[0]!);
    const unticked = pv.parts.findIndex((p, i) => p.lapsed && !acks[i]);
    if (unticked >= 0) return setError(`Part ${unticked + 1} has already expired. Tick it to confirm you accept that it is not spendable, or go back and change its dates.`);
    if (reason.trim().length === 0) return setError("A reason is required: say where the dates come from.");
    busy.current = true;
    setError(null);
    startTransition(async () => {
      let out: Awaited<ReturnType<typeof classifyRecoveryCredit>>;
      try {
        out = await classifyRecoveryCredit({
        employeeId,
        creditId: credit.id,
        breakdown: pv.rows.map((r, i) => ({ days: r.days, earned_date: r.earned_date ?? null, expiry_date: r.expiry_date ?? null, note: r.note ?? null, reviewed: reviewedOfPart(pv.parts[i]!), ...(pv.parts[i]?.lapsed && acks[i] ? { acknowledge_lapsed: true } : {}) })),
        reason: reason.trim(),
        evidenceToken: pv.evidenceToken,
        idempotencyKey: frozen.key,
        reviewed: { lapsingDays: pv.lapsingDays, spendableAfter: pv.spendableAfter },
        });
      } catch {
        // The reply was lost: the classification may have been committed. The same frozen preview and key are kept, so pressing the button again returns the original receipt.
        setError(connectionLostMessage("Classify these days"));
        busy.current = false;
        return;
      }
      if (out.error || !out.result) { setError(out.error ?? "Could not classify."); busy.current = false; if (out.stale) { setFrozen(null); setAcks([]); } return; }
      const was = out.result.replayed === true;
      onDone(`${was ? "Already saved: this classification was saved earlier, so nothing was posted again. " : ""}Classified ${days(credit.remaining)}. Recovery Leave spendable: ${days(pv.spendableNow)} before, ${days(pv.spendableAfter)} after.`);
    });
  };

  const pv = frozen?.preview ?? null;
  return (
    <form className="space-y-3 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); if (pv) save(); else goPreview(); }} data-testid={id}>
      <p className="text-sm font-medium">{days(credit.remaining)} Recovery Leave without dates{credit.will_expire_at_next_run ? " (would expire at the next run once dated)" : ""}</p>
      {!pv ? (
        <>
          <BreakdownEditor idPrefix={id} rows={rows} onChange={edited} target={credit.remaining} disabled={pending} />
          {rows.some((r) => r.earned && r.earned > today) ? <p className="text-sm text-warning">An earned date cannot be in the future.</p> : null}
          {notice ? <Alert data-testid={`${id}-notice`}>{notice}</Alert> : null}
          {error ? <Alert variant="destructive" data-testid={`${id}-error`}>{error}</Alert> : null}
          <p className="text-sm text-muted-foreground">Preview shows each part, which parts have already expired, and the spendable Recovery Leave before and after. Nothing is changed until you save.</p>
          <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} data-testid={`${id}-preview-btn`}>{pending ? "Working…" : "Preview classification"}</Button>
        </>
      ) : (
        <div className="space-y-3" data-testid={`${id}-review`}>
          <h4 className="text-sm font-semibold">Check before classifying</h4>
          <ul className="space-y-2 text-sm" data-testid={`${id}-parts`}>
            {pv.parts.map((p, i) => (
              <li key={i} className="space-y-1 rounded-md border border-border p-2" data-testid={`${id}-part-${i}`} data-lapsed={p.lapsed ? "true" : "false"}>
                <p><span className="font-medium">Part {i + 1}: {days(p.days)}</span>{p.earnedDate ? `, earned ${fmtDate(p.earnedDate)}` : ""}, expires {fmtDate(p.expiryDate)}{p.note ? ` (${p.note})` : ""}.</p>
                {p.lapsed ? (
                  <>
                    <p className="text-warning" data-testid={`${id}-part-${i}-sweep`}>{lapsedSweepText({ ...p, expiryDate: fmtDate(p.expiryDate) })}</p>
                    <label className="flex min-h-11 items-start gap-3">
                      <input type="checkbox" className="mt-1 size-5 shrink-0" checked={!!acks[i]} onChange={(e) => setAcks(acks.map((x, j) => (j === i ? e.target.checked : x)))} data-testid={`${id}-ack-${i}`} />
                      <span>I understand part {i + 1} has already expired: it is not spendable and the next expiry run records its expiry.</span>
                    </label>
                  </>
                ) : <p className="text-muted-foreground" data-testid={`${id}-part-${i}-sweep`}>Spendable until it expires. The later expiry run records nothing for it before that date.</p>}
              </li>
            ))}
          </ul>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Recovery Leave spendable before</dt><dd className="font-medium" data-testid={`${id}-spendable-before`}>{days(pv.spendableNow)}</dd></div>
            <div><dt className="text-muted-foreground">Recovery Leave spendable after classifying</dt><dd className="font-medium" data-testid={`${id}-spendable-after`}>{days(pv.spendableAfter)}</dd></div>
          </dl>
          {pv.lapsingDays > 0 ? <p className="text-sm" data-testid={`${id}-lapsing`}>{days(pv.lapsingDays)} would not be spendable: the next expiry run records their expiry. The expired days are not removed by this form, and nothing is posted twice.</p> : <p className="text-sm text-muted-foreground">Every part is still valid: the spendable total does not change.</p>}
          {pv.problems.length > 0 ? <Alert variant="destructive" data-testid={`${id}-problems`}><ul className="list-disc pl-5">{pv.problems.map((x) => <li key={x}>{x}</li>)}</ul></Alert> : null}
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-reason`}>Reason (required)</Label>
            <Input id={`${uid}-reason`} className="h-11" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-testid={`${id}-reason`} />
          </div>
          {error ? <Alert variant="destructive" data-testid={`${id}-error`}>{error}</Alert> : null}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending || pv.problems.length > 0} data-testid={`${id}-save`}>{pending ? "Classifying…" : "Classify these days"}</Button>
            <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => { editVersion.current += 1; setFrozen(null); setAcks([]); setError(null); }}>Back to edit</Button>
          </div>
        </div>
      )}
    </form>
  );
}
