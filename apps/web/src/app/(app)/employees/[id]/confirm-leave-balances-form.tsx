"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { classifyRecoveryCredit, confirmLeaveBalances, loadLeaveBalanceFacts, previewLeaveBalanceConfirmation, type ConfirmResult } from "@/lib/actions/leaveBalanceConfirmation";
import { days, parseFigure, signed, NO_TEST_APPROVAL_NOTE, type ConfirmMode, type KindPreview, type LeaveBalanceFacts, type LeaveBalancePreview, type RecoveryCredit } from "@/lib/hr/leaveBalances";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { InfoHint } from "@/components/ui/info-hint";
import { BalanceStatusBadge } from "./balance-status-badge";
import { BreakdownEditor, draftsToRows, emptyRow, type BreakdownDraft } from "./balance-breakdown-editor";

const fmtDate = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

type Step = "edit" | "preview" | "done";

/**
 * The one HR form for confirming an employee's leave balances ("Confirm leave balances"), on the Leave tab. Everything shown (hire date, country, the balances,
 * days already deducted for approved future leave, pending requests) is read from the database; HR enters the days REMAINING through the chosen date. A blank
 * field leaves that kind unconfirmed, an explicit 0 confirms zero. Nothing is posted until HR has seen the preview, ticked the confirmation (and given a reason where one
 * is required). The idempotency key belongs to one previewed form: a double tap or a retry sends the same key, and the database returns the same result.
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
}: {
  facts: LeaveBalanceFacts;
  employeeName: string;
  companyName: string;
  open: boolean;
  automationLines?: string[] | null;
  automationError?: string | null;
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
  const [preview, setPreview] = useState<LeaveBalancePreview | null>(null);
  const [reason, setReason] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<ConfirmResult | null>(null);
  const [pending, startTransition] = useTransition();
  const key = useRef(newKey());
  // Set synchronously on the first confirm, so a double click or double tap sends ONE save.
  const submitting = useRef(false);

  const hire = facts.employee.hire_date;
  const today = facts.employee.local_today;
  const freshAllowed = facts.annual.fresh_start_allowed && date === hire;
  const effectiveMode: ConfirmMode | "" = freshAllowed ? mode : "imported_balance";
  const aFig = parseFigure(annualFigure);
  const rFig = parseFigure(recoveryFigure);
  const increase = typeof rFig === "number" ? Math.round((rFig - facts.recovery.spendable) * 100) / 100 : 0;
  const needsBreakdown = increase > 0;
  const pastDate = date < today;
  const pastNote = pastDate && (!facts.annual.reconstructable ? facts.annual.reconstruct_note : !facts.recovery.reconstructable ? facts.recovery.reconstruct_note : null);

  const reloadFacts = (forDate: string, keepMessage?: string) =>
    startTransition(async () => {
      const r = await loadLeaveBalanceFacts({ employeeId: facts.employee.id, confirmedThrough: forDate });
      if (r.error || !r.facts) { setError(r.error ?? "Could not load the leave balances."); return; }
      setFacts(r.facts);
      setDate(r.facts.confirmed_through);
      setStale(false);
      setError(null);
      setNotice(keepMessage ?? null);
      setStep("edit");
      setPreview(null);
      setUnderstood(false);
    });

  const buildInput = () => {
    const annual = typeof aFig === "number" && effectiveMode ? { figure: aFig, mode: effectiveMode } : null;
    const recovery = typeof rFig === "number" ? { figure: rFig, breakdown: needsBreakdown && !unclassified ? draftsToRows(rows) : [], acknowledgeUnclassified: needsBreakdown && unclassified } : null;
    return { employeeId: facts.employee.id, confirmedThrough: date, annual, recovery };
  };

  const goPreview = () => {
    setError(null);
    setNotice(null);
    if (aFig === null) return setError("Annual days: enter a number such as 12 or 12.5, or leave it blank to leave Annual unconfirmed.");
    if (rFig === null) return setError("Recovery days: enter a number such as 2 or 2.5, or leave it blank to leave Recovery unconfirmed.");
    if (aFig === undefined && rFig === undefined) return setError("Enter the remaining Annual days, the remaining Recovery days, or both. A blank field is left unconfirmed; type 0 to confirm zero.");
    if (aFig !== undefined && !effectiveMode) return setError("Choose whether the Annual figure already includes the joining-date entitlement (imported balance) or the entitlement should be added (fresh start).");
    if (needsBreakdown && !unclassified && rows.every((r) => !r.days && !r.earned && !r.expiry)) return setError(`The Recovery figure is ${days(increase)} higher than the spendable balance. Add the dates for those days, or choose "I have no dates".`);
    startTransition(async () => {
      const out = await previewLeaveBalanceConfirmation(buildInput());
      if (out.error || !out.preview) { setError(out.error ?? "Could not prepare the preview."); return; }
      key.current = newKey();
      submitting.current = false;
      setPreview(out.preview);
      setReason("");
      setUnderstood(false);
      setStep("preview");
    });
  };

  const submit = () => {
    if (submitting.current || !preview) return;
    if (!understood) return setError("Tick the box to confirm you have checked the figures.");
    if (preview.reasonRequired && reason.trim().length === 0) return setError(`A reason is required. ${preview.reasonWhy ?? ""}`.trim());
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      const out = await confirmLeaveBalances({ ...buildInput(), reason: reason.trim() || undefined, evidenceToken: preview.evidenceToken, idempotencyKey: key.current, understood: true });
      if (out.error || !out.result) {
        setError(out.error ?? "Could not save.");
        setStale(out.stale);
        // A stale or failed save can be retried after a reload; a double tap cannot send two.
        submitting.current = false;
        return;
      }
      setResult(out.result);
      setStep("done");
      router.refresh();
    });
  };

  const input = "h-11";
  const summary = (p: KindPreview) => (
    <section key={p.kind} className="space-y-2 rounded-md border border-border p-3" data-testid={`preview-${p.kind}`} aria-label={`${p.title} preview`}>
      <h4 className="text-sm font-semibold">{p.title}</h4>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">Current amount{p.kind === "annual" ? " (before leave already deducted)" : " (spendable)"}</dt><dd data-testid={`preview-${p.kind}-current`}>{days(p.current)}</dd></div>
        <div><dt className="text-muted-foreground">HR figure</dt><dd data-testid={`preview-${p.kind}-hr`}>{days(p.hrFigure)}</dd></div>
        <div><dt className="text-muted-foreground">Difference to post</dt><dd className="font-medium" data-testid={`preview-${p.kind}-difference`}>{p.difference === 0 ? "0 (nothing is posted; the confirmation is still recorded)" : `${signed(p.difference)} day${Math.abs(p.difference) === 1 ? "" : "s"}`}</dd></div>
        <div><dt className="text-muted-foreground">Effective date</dt><dd data-testid={`preview-${p.kind}-date`}>{fmtDate(p.effectiveDate)}</dd></div>
        <div><dt className="text-muted-foreground">Balance after confirming</dt><dd className="font-medium" data-testid={`preview-${p.kind}-result`}>{days(p.resultingBalance)}</dd></div>
        {p.alreadyDeducted !== null ? <div><dt className="text-muted-foreground">Already deducted for approved future leave</dt><dd data-testid="preview-already-deducted">{days(p.alreadyDeducted)} (not subtracted again)</dd></div> : null}
        {p.grantDue !== null ? <div><dt className="text-muted-foreground">Granted by this confirmation (joining-date entitlement)</dt><dd data-testid="preview-grant-due">{days(p.grantDue)}</dd></div> : null}
      </dl>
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

  return (
    <details id="opening-balances" open={open || step !== "edit" || undefined} className="rounded-md border border-border p-3" data-testid="opening-balances-card">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
        Confirm leave balances{" "}
        <BalanceStatusBadge status={facts.annual.status === "needs_review" || facts.recovery.status === "needs_review" ? "needs_review" : facts.annual.status === "confirmed" && facts.recovery.status === "confirmed" ? "confirmed" : "pending"} testId="status-overall" />
      </summary>
      <div className="mt-3 space-y-4">
        <p className="text-sm text-muted-foreground" data-testid="opening-balances-context">
          For <span className="font-medium text-foreground">{employeeName}</span> · {companyName}
        </p>

        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2" data-testid="balance-facts">
          <div><dt className="text-muted-foreground">Hire date</dt><dd data-testid="fact-hire-date">{fmtDate(hire)}</dd></div>
          <div><dt className="text-muted-foreground">Country</dt><dd data-testid="fact-country">{facts.employee.country_code}</dd></div>
          <div><dt className="text-muted-foreground">Annual Leave balance now</dt><dd data-testid="fact-annual-net">{days(facts.annual.ledger_net)}</dd></div>
          <div><dt className="text-muted-foreground">Recovery Leave spendable now</dt><dd data-testid="fact-recovery-spendable">{days(facts.recovery.spendable)}</dd></div>
          <div><dt className="text-muted-foreground">Already deducted for approved future leave</dt><dd data-testid="fact-future-deducted">{days(facts.annual.future_deducted_days)}</dd></div>
          <div><dt className="text-muted-foreground">Pending requests (not deducted yet, not counted)</dt><dd data-testid="fact-pending-days">{days(facts.annual.pending_request_days)}</dd></div>
          {statusRow("Annual Leave", "annual")}
          {statusRow("Recovery Leave", "recovery")}
        </dl>

        {automationError ? <p className="text-sm text-warning" data-testid="automation-error">{automationError}</p> : null}
        {automationLines && automationLines.length > 0 ? (
          <ul className="space-y-0.5 text-sm text-muted-foreground" data-testid="automation-status">{automationLines.map((l) => <li key={l}>{l}</li>)}</ul>
        ) : null}

        {facts.recovery.unclassified_days > 0 ? (
          <UnclassifiedCredits facts={facts} onDone={(m) => reloadFacts(date, m)} />
        ) : null}

        {step === "done" && result ? (
          <div className="space-y-3" data-testid="confirm-saved">
            <Alert variant="success">
              {result.replayed ? "Already recorded: this exact confirmation was saved before, nothing was posted again. " : "Saved. "}
              Confirmed through {fmtDate(result.confirmed_through)}.
              {result.annual ? ` Annual Leave: ${result.annual.posted_delta === 0 ? "nothing posted" : `${signed(result.annual.posted_delta)} days posted`}, balance ${days(result.annual.resulting_balance)}${result.annual.status === "needs_review" ? " (needs review: automatic accrual stays held until it is resolved)" : ""}.` : ""}
              {result.recovery ? ` Recovery Leave: ${result.recovery.posted_delta === 0 ? "nothing posted" : `${signed(result.recovery.posted_delta)} days posted`}, balance ${days(result.recovery.resulting_balance)}${result.recovery.unclassified_days ? `, ${days(result.recovery.unclassified_days)} kept unclassified for review` : ""}.` : ""}
            </Alert>
            <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" onClick={() => { setAnnualFigure(""); setRecoveryFigure(""); setMode(""); setRows([emptyRow()]); setUnclassified(false); setResult(null); reloadFacts(date); }}>Done</Button>
          </div>
        ) : step === "preview" && preview ? (
          <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }} data-testid="confirm-preview">
            <h3 className="text-sm font-semibold">Check before saving: {employeeName}, through {fmtDate(preview.confirmedThrough)}</h3>
            {[preview.annual, preview.recovery].filter((p): p is KindPreview => p !== null).map(summary)}
            {preview.exceptions.length > 0 ? (
              <Alert variant="warning" data-testid="preview-exceptions">
                <p className="font-medium">Needs your attention</p>
                <ul className="list-disc pl-5">{preview.exceptions.map((x) => <li key={x}>{x}</li>)}</ul>
              </Alert>
            ) : null}
            <p className="text-sm" data-testid="deduction-statement">{preview.deductionStatement}</p>
            <p className="text-sm text-muted-foreground">{NO_TEST_APPROVAL_NOTE}</p>
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-reason`}>Reason{preview.reasonRequired ? " (required, kept in the audit history)" : " (optional)"}</Label>
              {preview.reasonWhy ? <p className="text-sm text-muted-foreground">{preview.reasonWhy}</p> : null}
              <Textarea id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required={preview.reasonRequired} className="min-h-20" data-testid="confirm-reason" />
            </div>
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 size-5 shrink-0" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} data-testid="confirm-understood" />
              <span>I have checked these figures for {employeeName}. I understand leave already deducted is not subtracted again and that saving posts only the difference shown.</span>
            </label>
            {error ? <Alert variant="destructive" data-testid="confirm-error">{error}</Alert> : null}
            {stale ? (
              <div className="space-y-2" data-testid="confirm-stale">
                <p className="text-sm">Your typed figures are kept. Reload the latest balances, then preview and confirm again.</p>
                <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => reloadFacts(date, "The balances were reloaded. Your figures are still filled in: preview them again before confirming.")}>Reload the latest balances</Button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} data-testid="confirm-submit">{pending ? "Saving…" : "Confirm leave balances"}</Button>
                <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => { setStep("edit"); setError(null); }}>Back to edit</Button>
              </div>
            )}
          </form>
        ) : (
          <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); goPreview(); }} data-testid="confirm-edit">
            <p className="flex items-center gap-1 text-sm">
              Enter the days the person has <span className="font-medium">left</span> through the date below. Blank means not confirmed; 0 confirms zero.
              <InfoHint label="Confirm leave balances">
                <p>Saving never rewrites history. If your figure differs from the ledger, only the difference is posted, as one linked, audited entry. A match posts nothing and still records the confirmation. Later automatic accrual adds only what is earned after this date.</p>
              </InfoHint>
            </p>

            {facts.annual.fresh_start_allowed && !facts.annual.has_ledger_history ? (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="text-sm">New starter with nothing carried over?</p>
                <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" data-testid="fresh-start-shortcut"
                  onClick={() => { setDate(hire); setAnnualFigure("0"); setRecoveryFigure("0"); setMode("fresh_start"); setNotice("Filled in for a new starter: confirmed on the joining date, 0 Annual extra days and 0 Recovery days. Press Preview to check it."); if (date !== hire) reloadFacts(hire, "Filled in for a new starter: confirmed on the joining date, 0 Annual extra days and 0 Recovery days. Press Preview to check it."); }}>
                  Confirm 0 and 0 for a new starter
                </Button>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-date`}>Confirmation date (the person&apos;s local calendar)</Label>
              <Input id={`${uid}-date`} className={input} type="date" min={hire} max={today} value={date} data-testid="confirm-date"
                onChange={(e) => { setDate(e.target.value); if (e.target.value && e.target.value >= hire && e.target.value <= today) reloadFacts(e.target.value); }} />
              <p className="text-sm text-muted-foreground">Default is today ({fmtDate(today)}), or the joining date for a new starter. Not before {fmtDate(hire)}, not in the future.</p>
              {pastNote ? <p className="text-sm text-warning" data-testid="past-date-note">{pastNote}</p> : null}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-annual`}>Annual Leave days remaining</Label>
                <Input id={`${uid}-annual`} className={input} type="number" inputMode="decimal" min={0} step={0.5} placeholder="Blank = not confirmed" value={annualFigure} onChange={(e) => setAnnualFigure(e.target.value)} data-testid="annual-figure" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-recovery`}>Recovery Leave days remaining</Label>
                <Input id={`${uid}-recovery`} className={input} type="number" inputMode="decimal" min={0} step={0.5} placeholder="Blank = not confirmed" value={recoveryFigure} onChange={(e) => setRecoveryFigure(e.target.value)} data-testid="recovery-figure" />
              </div>
            </div>

            {freshAllowed && aFig !== undefined ? (
              <fieldset className="space-y-2 rounded-md border border-border p-3" data-testid="mode-choice">
                <legend className="px-1 text-sm font-medium">Does the Annual figure already include the entitlement due on the joining date?</legend>
                <label className="flex min-h-11 items-start gap-3 text-sm"><input type="radio" name={`${uid}-mode`} className="mt-1 size-5 shrink-0" checked={mode === "fresh_start"} onChange={() => setMode("fresh_start")} data-testid="mode-fresh" /><span><span className="font-medium">No: new starter.</span> Add the entitlement due on the joining date, then the figure above on top (usually 0).</span></label>
                <label className="flex min-h-11 items-start gap-3 text-sm"><input type="radio" name={`${uid}-mode`} className="mt-1 size-5 shrink-0" checked={mode === "imported_balance"} onChange={() => setMode("imported_balance")} data-testid="mode-imported" /><span><span className="font-medium">Yes: imported balance.</span> The figure above is the total remaining and already includes it. Nothing is added on top.</span></label>
              </fieldset>
            ) : aFig !== undefined ? (
              <p className="text-sm text-muted-foreground" data-testid="mode-imported-note">The Annual figure is treated as an imported balance: it is the total remaining and already includes any entitlement granted up to the date.</p>
            ) : null}

            {needsBreakdown ? (
              <div className="space-y-3 rounded-md border border-border p-3" data-testid="recovery-breakdown-section">
                <p className="text-sm font-medium">{days(increase)} more Recovery days than are spendable now. When were they earned?</p>
                <p className="text-sm text-muted-foreground">Give each part with the date it was earned or its documented expiry date. The rows must add up to {days(increase)}. Expiry follows the documented date or the existing Recovery window; nothing is guessed.</p>
                <label className="flex min-h-11 items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-1 size-5 shrink-0" checked={unclassified} onChange={(e) => setUnclassified(e.target.checked)} data-testid="recovery-unclassified" />
                  <span>I have no dates; keep these {days(increase)} as unclassified for review. They never expire on their own and stay flagged for HR until dates are supplied.</span>
                </label>
                {!unclassified ? <BreakdownEditor idPrefix="recovery" rows={rows} onChange={setRows} target={increase} disabled={pending} /> : null}
              </div>
            ) : null}

            {notice ? <Alert data-testid="confirm-notice">{notice}</Alert> : null}
            {error ? <Alert variant="destructive" data-testid="confirm-error">{error}</Alert> : null}
            <p className="text-sm text-muted-foreground">Nothing is saved yet. Preview shows the exact difference first.</p>
            <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} data-testid="preview-submit">{pending ? "Working…" : "Preview"}</Button>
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
      <h3 className="text-sm font-semibold">Unclassified Recovery Leave: {days(facts.recovery.unclassified_days)} for review</h3>
      <p className="text-sm text-muted-foreground">These days keep their rights and do not expire on their own. When the dates are found, classify the remaining days once: the balance does not change.</p>
      {credits.map((c) => <ClassifyCredit key={c.id} credit={c} employeeId={facts.employee.id} evidenceToken={facts.evidence_token} today={facts.employee.local_today} onDone={onDone} />)}
    </section>
  );
}

function ClassifyCredit({ credit, employeeId, evidenceToken, today, onDone }: { credit: RecoveryCredit; employeeId: string; evidenceToken: string; today: string; onDone: (m: string) => void }) {
  const uid = useId();
  const [rows, setRows] = useState<BreakdownDraft[]>([emptyRow()]);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const key = useRef(newKey());
  const busy = useRef(false);
  const save = () => {
    if (busy.current) return;
    if (reason.trim().length === 0) return setError("A reason is required.");
    busy.current = true;
    setError(null);
    startTransition(async () => {
      const out = await classifyRecoveryCredit({ employeeId, creditId: credit.id, breakdown: draftsToRows(rows), reason: reason.trim(), evidenceToken, idempotencyKey: key.current });
      if (out.error || !out.result) { setError(out.error ?? "Could not classify."); busy.current = false; return; }
      onDone(`Classified ${days(credit.remaining)}. The balance did not change.`);
    });
  };
  return (
    <form className="space-y-3 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); save(); }} data-testid={`classify-${credit.id}`}>
      <p className="text-sm font-medium">{days(credit.remaining)} unclassified{credit.will_expire_at_next_run ? " (would expire at the next run once dated)" : ""}</p>
      <BreakdownEditor idPrefix={`classify-${credit.id}`} rows={rows} onChange={setRows} target={credit.remaining} disabled={pending} />
      {rows.some((r) => (r.earned && r.earned > today) ) ? <p className="text-sm text-warning">An earned date cannot be in the future.</p> : null}
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-reason`}>Reason (required)</Label>
        <Input id={`${uid}-reason`} className="h-11" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <p className="text-sm text-muted-foreground">Dates in the past can make these days expire at the next scheduled run if automation is on. The balance does not change when you classify.</p>
      <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending}>{pending ? "Classifying…" : "Classify these days"}</Button>
    </form>
  );
}

