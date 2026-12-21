"use client";

import { useState, useTransition } from "react";
import { deletePayrollRun, markPayrollSent, regenerateLines, submitPayrollRun } from "@/lib/actions/payroll";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";

export function RunActions({
  runId,
  companyId,
  status,
  sentAt,
  onHold = false,
  needsRouting = false,
}: {
  runId: string;
  companyId: string;
  status: string;
  sentAt: string | null;
  onHold?: boolean;
  /** A submitted run with no approval history at all (decided on the server from positive evidence only). */
  needsRouting?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // Nothing to press and nothing to say (for example a run already with its approver, or already sent): no empty card is drawn.
  const hasAction = status === "draft" || (status === "submitted" && needsRouting) || (status === "approved" && !sentAt);
  if (!hasAction && !error) return null;

  return (
    <Card className="max-w-2xl">
      <CardContent className="flex flex-col gap-3 pt-6">
        <div className="flex flex-wrap gap-2">
          {status === "draft" ? (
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
                disabled={pending || onHold}
                title={onHold ? "On hold: an approved monetary basis for leave encashment is pending." : undefined}
                onClick={() =>
                  startTransition(async () => {
                    const result = await submitPayrollRun(runId, companyId);
                    setError(result.error);
                  })
                }
              >
                {pending ? "Submitting…" : "Submit for approval"}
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
          {status === "submitted" && needsRouting ? (
            <Button
              disabled={pending || onHold}
              title={onHold ? "On hold: an approved monetary basis for leave encashment is pending." : undefined}
              onClick={() =>
                startTransition(async () => {
                  const result = await submitPayrollRun(runId, companyId);
                  setError(result.error);
                })
              }
            >
              {pending ? "Sending…" : "Send for approval"}
            </Button>
          ) : null}
          {status === "approved" && !sentAt ? (
            <Button
              disabled={pending || onHold}
              title={onHold ? "On hold: an approved monetary basis for leave encashment is pending." : undefined}
              onClick={() => {
                if (!window.confirm("Mark this run as sent? This confirms the file has actually gone to the payroll provider.")) return;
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
        {status === "submitted" && needsRouting && !onHold && !pending ? (
          <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">Ready to send for approval.</span> This run was submitted but never reached an approver. Sending it changes nothing else about the run.</p>
        ) : null}
        {onHold && status === "submitted" && needsRouting ? (
          <p className="text-sm text-muted-foreground">On hold: an approved monetary basis for leave encashment is pending, so this run cannot be sent for approval yet.</p>
        ) : null}
        {onHold && (status === "draft" || (status === "approved" && !sentAt)) ? (
          <p className="text-sm text-muted-foreground">On hold: an approved monetary basis for leave encashment is pending, so this run cannot {status === "draft" ? "be submitted" : "be marked as sent"} yet.</p>
        ) : null}
        {error ? <Alert variant="destructive">{error}</Alert> : null}
      </CardContent>
    </Card>
  );
}
