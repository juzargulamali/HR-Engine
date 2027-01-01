"use client";

import { CARRIED_CORRECTIONS_HREF, leavePayHoldWords } from "@/lib/payroll/carried-correction";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { decidePayrollRun } from "@/lib/actions/payroll";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { FigureField, Money, ShowFiguresFirst, useFiguresHidden } from "@/components/payroll/figures";

/**
 * The Finance check, or the executive decision, on the run being shown (payroll roles, row 96 B10). The decision carries the VERSION of
 * the figures this page was built from; the database refuses an approval of figures that changed, and tells the second of two people who
 * decide at once who decided first. Returning the run is always open to a holder of the step's role and always needs a reason.
 */
export function RunDecision({
  runId,
  canDecide,
  stage,
  version,
  canApprove,
  blockedBecause,
  alternates,
  openReviews,
  leaveReviewsWaiting,
  leavePayHolds = 0,
  changedAfterCheck,
  materialChanges,
  onHold,
  totalsText,
}: {
  runId: string;
  /** False when the step is no longer this person's to decide (somebody decided it, or it moved on). The card then shows only what it last said. */
  canDecide: boolean;
  stage: "finance" | "executive";
  /** The version of the figures on this page; null when it could not be read (then nothing can be approved from here). */
  version: string | null;
  canApprove: boolean;
  blockedBecause: string | null;
  alternates: string | null;
  openReviews: number;
  leaveReviewsWaiting: number;
  /** Leave pay differences Finance recorded for this month that are not settled: neither the Finance check nor the final approval goes on. */
  leavePayHolds?: number;
  /** Executive step only: the figures are no longer the ones Finance checked. */
  changedAfterCheck: boolean;
  /** People whose records changed, in a way that affects this period, since the lines were checked. */
  materialChanges: number;
  onHold: boolean;
  /** The recorded net per currency. While figures are hidden it is masked, and nothing here can be decided until they are shown. */
  totalsText?: string;
}) {
  const router = useRouter();
  const hidden = useFiguresHidden();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");

  const isFinance = stage === "finance";
  const approveLabel = isFinance ? "Checked: forward to the CEO or CTO" : "Approve this payroll run";
  const whyNot = !canApprove
    ? null // said in full below, with who else can decide
    : version === null ? "The version of these figures could not be read. Reload the page."
    : onHold ? "On hold: an approved monetary basis for leave encashment is pending."
    : materialChanges > 0 ? "The records changed after this run was checked. It can only be returned."
    : changedAfterCheck ? "The figures changed after Finance checked them. It can only be returned."
    : isFinance && openReviews > 0 ? "Every Finance review case above needs a decision first."
    : isFinance && leaveReviewsWaiting > 0 ? "A leave request for this month is still waiting for a Finance review."
    : leavePayHolds > 0 ? "On hold: a leave pay difference for this month is not settled. It can be returned."
    : null;

  const decide = (decision: "approved" | "rejected") => {
    if (hidden) return; // never send a decision on figures that are not in view
    startTransition(async () => {
      setError(null);
      const result = await decidePayrollRun({ runId, stage, decision, reason: decision === "rejected" ? reason : undefined, version: version ?? "unread" });
      if (result.error) {
        setError(result.error);
        setStale(Boolean(result.stale));
        return;
      }
      setStale(false);
      setReturning(false);
      setReason("");
      setDone(result.already ? "Your decision was already recorded. Nothing new was saved." : decision === "rejected" ? "Returned with your reason. HR sees it on the run." : isFinance ? "Checked and forwarded. The CEO and the CTO can both see it; either gives the final approval." : "Approved. Finance can now take the reconciliation file and mark the run as sent.");
      router.refresh();
    });
  };

  if (!canDecide) {
    // Nothing to decide here now. What this card last said stays readable; the page above already shows where the run stands.
    if (!done && !error) return null;
    return (
      <Card className="max-w-2xl" data-testid="run-decision">
        <CardHeader>
          <CardTitle>Your decision on this run</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {done ? <Alert data-testid="decision-done">{done}</Alert> : null}
          {error ? (
            <Alert variant="destructive" data-testid="decision-error">
              {error}
              <span className="mt-2 block">
                <Button variant="outline" onClick={() => { setError(null); setStale(false); setReturning(false); router.refresh(); }}>{stale ? "Refresh this run" : "Dismiss"}</Button>
              </span>
            </Alert>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="max-w-2xl" data-testid="run-decision">
      <CardHeader>
        <CardTitle>{isFinance ? "Finance check" : "Final approval (CEO or CTO)"}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {done ? <Alert data-testid="decision-done">{done}</Alert> : null}
        {!done ? (
          <>
            <p className="text-sm text-muted-foreground">
              {isFinance
                ? "Check the figures, allowances, deductions, claims and the cases above. Forwarding sends exactly the figures on this page to the CEO and the CTO. No second Finance signature is needed."
                : "You are approving exactly the figures on this page, as Finance checked them. One approval is final: the CEO or the CTO, whoever decides first."}
            </p>
            {totalsText ? <p className="text-sm font-medium tabular-nums" data-testid="decision-figures">On this run: <Money>{totalsText}</Money></p> : null}
            {!canApprove && blockedBecause ? (
              <Alert data-testid="decision-conflict">
                <strong>You can return this run, but not {isFinance ? "give its Finance check" : "approve it"}:</strong> {blockedBecause}. {alternates ?? ""}
              </Alert>
            ) : null}
            {isFinance && leaveReviewsWaiting > 0 ? (
              <p className="text-sm" data-testid="leave-reviews-waiting">
                {leaveReviewsWaiting === 1 ? "1 leave request" : `${leaveReviewsWaiting} leave requests`} for this month {leaveReviewsWaiting === 1 ? "is" : "are"} waiting for a Finance review. <Link className="underline" href="/approvals">Decide in Approvals</Link>, then forward this run.
              </p>
            ) : null}
            {leavePayHolds > 0 ? (
              <p className="text-sm" data-testid="leave-pay-holds">
                {leavePayHoldWords(leavePayHolds)} {isFinance
                  ? <>Return this run so that HR prepares it again, or settle the difference in <Link className="underline" href={CARRIED_CORRECTIONS_HREF}>Approvals, Leave pay differences</Link>.</>
                  : "Return it with a reason so that HR prepares it again, or wait until Finance has settled it."}
              </p>
            ) : null}
            {whyNot ? <p className="text-sm text-muted-foreground" data-testid="decision-why-not">{whyNot}</p> : null}
            <ShowFiguresFirst to={isFinance ? "check and forward or return this run" : "approve or return this run"} />
            <div className="flex flex-wrap gap-2">
              {canApprove ? (
                <Button disabled={hidden || pending || whyNot !== null || returning} {...(hidden ? {} : { "data-figure": "" })} title={whyNot ?? undefined} onClick={() => decide("approved")}>
                  {pending && !returning ? "Saving…" : approveLabel}
                </Button>
              ) : null}
              {!returning ? (
                <Button variant="outline" disabled={pending} onClick={() => { setReturning(true); setError(null); }}>
                  Return with a reason
                </Button>
              ) : null}
            </div>
            {returning ? (
              <FigureField><div className="flex flex-col gap-2">
                <label className="text-sm font-medium" htmlFor="payroll-return-reason">Reason for returning this run (HR reads it on the run)</label>
                <textarea
                  id="payroll-return-reason"
                  className="min-h-20 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                  value={reason}
                  maxLength={2000}
                  onChange={(e) => setReason(e.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  <Button variant="destructive" disabled={hidden || pending || reason.trim().length < 3} onClick={() => decide("rejected")}>
                    {pending ? "Returning…" : "Return this run"}
                  </Button>
                  <Button variant="outline" disabled={pending} onClick={() => { setReturning(false); setReason(""); }}>
                    Keep it here
                  </Button>
                </div>
                <p className="text-sm text-muted-foreground">A returned run pays nothing and stays on record. HR prepares the period again as a linked replacement, which needs a new Finance check and a new approval.</p>
              </div></FigureField>
            ) : null}
          </>
        ) : null}
        {error ? (
          <Alert variant="destructive" data-testid="decision-error">
            {error}
            {stale ? (
              <span className="mt-2 block">
                <Button variant="outline" onClick={() => { setError(null); setStale(false); setReturning(false); router.refresh(); }}>Refresh this run</Button>
              </span>
            ) : null}
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
