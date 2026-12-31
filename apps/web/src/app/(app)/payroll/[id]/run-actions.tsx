"use client";

import { CARRIED_CORRECTIONS_HREF, leavePayHoldWords } from "@/lib/payroll/carried-correction";
import Link from "next/link";
import { useState, useTransition } from "react";
import { deletePayrollRun, markPayrollSent, regenerateLines, replaceRejectedRun, submitPayrollRun } from "@/lib/actions/payroll";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { ShowFiguresFirst, useFiguresHidden } from "@/components/payroll/figures";

/**
 * The buttons of a payroll run that are not a decision (payroll roles, row 96 B10):
 *   HR Admin   on a draft: Re-check, Submit to Finance, Delete draft; on a run that never reached Finance: Send to Finance; on a returned run: Prepare a replacement.
 *   Finance    on an approved run: Mark as sent.
 * Which of them this person gets is read from the database (payroll_run_state) by the page; the database checks again when one is pressed.
 * The Finance check and the executive decision are in RunDecision.
 */
export function RunActions({
  runId,
  canPrepare,
  canMarkSent,
  status,
  sentAt,
  onHold = false,
  leavePayHolds = 0,
  reviewHold = false,
  needsRouting = false,
  openReviews = 0,
  changedSinceCheck = 0,
  unchecked = false,
  canReplace = false,
}: {
  runId: string;
  /** An HR Admin of the run's company (the preparer's side). */
  canPrepare: boolean;
  /** A Finance person of the run's company, on an approved run not yet marked as sent. */
  canMarkSent: boolean;
  status: string;
  sentAt: string | null;
  onHold?: boolean;
  /** Leave pay differences Finance recorded for this month that are not settled or released: the run is not marked as sent. */
  leavePayHolds?: number;
  /** A leave request waits for a Finance review: the page says so once, above; Mark as sent stays off. */
  reviewHold?: boolean;
  /** A submitted run with no approval history at all (decided on the server from positive evidence only). */
  needsRouting?: boolean;
  /** Review cases still waiting for a Finance decision. They go to Finance with the run and do not stop HR submitting; null when they could not be read (then submitting is not offered). */
  openReviews?: number | null;
  /** People whose records changed since the lines were last checked; null when that could not be read (then submitting is not offered). */
  changedSinceCheck?: number | null;
  /** A draft whose lines were never successfully checked (never generated, or the generation failed): submitting is not offered. */
  unchecked?: boolean;
  /** A rejected run with no replacement yet (read from the database; false when that could not be read). */
  canReplace?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const hidden = useFiguresHidden();

  // Nothing to press and nothing to say (for example a run already with its approver, or already sent): no empty card is drawn.
  const isDraft = status === "draft" && canPrepare;
  const canRoute = status === "submitted" && needsRouting && canPrepare;
  const canSend = status === "approved" && !sentAt && canMarkSent;
  const canPrepareReplacement = status === "rejected" && canReplace && canPrepare;
  const hasAction = isDraft || canRoute || canSend || canPrepareReplacement;
  if (!hasAction && !error) return null;

  return (
    <Card className="max-w-2xl">
      <CardContent className="flex flex-col gap-3 pt-6">
        {isDraft || canRoute ? <ShowFiguresFirst to="send this run to Finance" /> : null}
        <div className="flex flex-wrap gap-2">
          {isDraft ? (
            <>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const result = await regenerateLines(runId);
                    setError(result.error);
                  })
                }
              >
                {pending ? "Refreshing…" : "Re-check for new lines"}
              </Button>
              <Button
                disabled={hidden || pending || onHold || unchecked || openReviews === null || changedSinceCheck === null || changedSinceCheck > 0}
                title={unchecked ? "Not checked yet: use Re-check for new lines first." : onHold ? "On hold: an approved monetary basis for leave encashment is pending." : changedSinceCheck === null ? "Whether the records changed since the last check could not be loaded." : changedSinceCheck > 0 ? "The records changed since the last check. Re-check for new lines first." : openReviews === null ? "The review cases could not be loaded." : undefined}
                onClick={() =>
                  startTransition(async () => {
                    const result = await submitPayrollRun(runId);
                    setError(result.error);
                  })
                }
              >
                {pending ? "Submitting…" : "Submit to Finance"}
              </Button>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => {
                  if (!window.confirm("Delete this draft run? Its lines are removed too, and their source claims/encashments become available for a future run.")) return;
                  startTransition(async () => {
                    const result = await deletePayrollRun(runId);
                    setError(result.error);
                  });
                }}
              >
                {pending ? "Deleting…" : "Delete draft"}
              </Button>
            </>
          ) : null}
          {canPrepareReplacement ? (
            <Button
              disabled={pending}
              onClick={() => {
                if (!window.confirm("Prepare a replacement run for this period? A new draft is created from the records as they are now. It needs a new Finance check and a new approval. The returned run stays on record.")) return;
                startTransition(async () => {
                  const result = await replaceRejectedRun(runId);
                  setError(result.error);
                });
              }}
            >
              {pending ? "Preparing…" : "Prepare a replacement run"}
            </Button>
          ) : null}
          {canRoute ? (
            <Button
              disabled={hidden || pending || onHold}
              title={onHold ? "On hold: an approved monetary basis for leave encashment is pending." : undefined}
              onClick={() =>
                startTransition(async () => {
                  const result = await submitPayrollRun(runId);
                  setError(result.error);
                })
              }
            >
              {pending ? "Sending…" : "Send to Finance"}
            </Button>
          ) : null}
          {canSend ? (
            <Button
              disabled={pending || onHold || leavePayHolds > 0 || reviewHold}
              title={onHold ? "On hold: an approved monetary basis for leave encashment is pending." : reviewHold ? "Payroll is on hold: a leave request is waiting for a Finance review." : leavePayHolds > 0 ? "On hold: a leave pay difference for this month is not settled." : undefined}
              onClick={() => {
                if (!window.confirm("Mark this run as sent? Do this only after the figures have actually gone to whoever makes the payments. It records today's date and your name. It does not show that anyone was paid.")) return;
                startTransition(async () => {
                  const result = await markPayrollSent(runId);
                  setError(result.error);
                });
              }}
            >
              {pending ? "Marking…" : "Mark as sent"}
            </Button>
          ) : null}
        </div>
        {/* One reason at a time: "Ready" only while the button can be pressed (not while a send is in progress); a held run says only why it is held. */}
        {canRoute && !onHold && !pending ? (
          <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">Ready to send to Finance.</span> This run was submitted but never reached Finance. Sending it changes nothing else about the run.</p>
        ) : null}
        {onHold && canRoute ? (
          <p className="text-sm text-muted-foreground">On hold: an approved monetary basis for leave encashment is pending, so this run cannot be sent to Finance yet.</p>
        ) : null}
        {onHold && (isDraft || canSend) ? (
          <p className="text-sm text-muted-foreground">On hold: an approved monetary basis for leave encashment is pending, so this run cannot {isDraft ? "be submitted" : "be marked as sent"} yet.</p>
        ) : null}
        {leavePayHolds > 0 && canSend && !reviewHold ? (
          <p className="text-sm" data-testid="sent-held-by-leave-pay">
            <span className="font-medium">On hold.</span> {leavePayHoldWords(leavePayHolds)} These approved figures cannot be marked as sent, and their file cannot be downloaded, until you settle it, or the CEO or CTO approves an exception to send it as approved: <Link className="underline" href={CARRIED_CORRECTIONS_HREF}>Approvals, Leave pay differences</Link>. The approved run itself is not changed.
          </p>
        ) : null}
        {canPrepareReplacement && !pending ? (
          <p className="text-sm text-muted-foreground">This returned run stays on record with its decisions and reason. One replacement can be prepared; if it exists, this opens it.</p>
        ) : null}
        {isDraft && unchecked ? (
          <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">Not checked yet.</span> The lines of this draft were never generated, or generating them did not finish, so it cannot be submitted. Use &quot;Re-check for new lines&quot;, then submit.</p>
        ) : null}
        {isDraft && openReviews === null ? (
          <p className="text-sm text-muted-foreground">The Finance review cases could not be loaded, so this run cannot be submitted yet. Reload the page.</p>
        ) : null}
        {isDraft && changedSinceCheck === null ? (
          <p className="text-sm text-muted-foreground">Whether the records changed since the last check could not be loaded, so this run cannot be submitted yet. Reload the page.</p>
        ) : null}
        {isDraft && changedSinceCheck !== null && changedSinceCheck > 0 ? (
          <p className="text-sm text-muted-foreground">The records for {changedSinceCheck === 1 ? "1 person" : `${changedSinceCheck} people`} changed since the lines were last checked. Use &quot;Re-check for new lines&quot;, then submit.</p>
        ) : null}
        {isDraft && openReviews !== null && openReviews > 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="reviews-travel">{openReviews === 1 ? "1 person needs" : `${openReviews} people need`} a Finance decision (listed above). You can submit: the {openReviews === 1 ? "case goes" : "cases go"} to Finance with the run, and Finance cannot forward it until {openReviews === 1 ? "it is" : "they are"} decided.</p>
        ) : null}
        {error ? <Alert variant="destructive">{error}</Alert> : null}
      </CardContent>
    </Card>
  );
}
