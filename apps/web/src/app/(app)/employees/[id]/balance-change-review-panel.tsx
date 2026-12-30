"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decideLeaveBalanceChange } from "@/lib/actions/leaveBalanceReview";
import { describeReview, leaveKindName, reviewNextStep, type BalanceChangeReview, type BalanceChangeReviews } from "@/lib/hr/leaveBalanceReview";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const fmtDate = (d: string) => (/^\d{4}-\d{2}-\d{2}/.test(d) ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`)) : "");

/**
 * The second-reviewer part of the Leave card (HR Batch 1): balance changes one HR Admin prepared that another must approve. It sits ON the confirmation card, so there is
 * no second queue. A waiting change shows what would change, who prepared it, the reason and the reference; the preparer can withdraw it, a different HR Admin can reject it
 * (with a reason) or approve it. A change to a confirmed figure is approved by confirming the same figure on the form below ("Use these figures" fills it in); an adjustment
 * or a return of unused leave is approved here. Nothing is posted until the second person approves, and the database posts it once.
 */
export function BalanceChangeReviewPanel({
  employeeId,
  reviews,
  loadError,
  onUseFigures,
}: {
  employeeId: string;
  /** null: the read failed (said so, never shown as "nothing waiting"). */
  reviews: BalanceChangeReviews | null;
  loadError?: string | null;
  /** Fills the confirmation form with the prepared figure so the reviewer can preview and confirm it. */
  onUseFigures?: (review: BalanceChangeReview) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState("");

  if (reviews === null) {
    return <Alert variant="destructive" data-testid="balance-reviews-load-failed">{loadError ?? "Could not load the balance changes waiting for review."} This is a problem loading the information, not an empty list. Reload the page to try again.</Alert>;
  }
  const decided = reviews.recent.filter((r) => r.status === "rejected").slice(0, 2);
  if (reviews.waiting.length === 0 && decided.length === 0 && !notice && !error) return null;

  const act = (review: BalanceChangeReview, decision: "approve" | "reject" | "withdraw") => {
    if (busy.current) return;
    if (decision === "reject" && note.trim().length < 3) return setError("Say why this change is rejected, so the preparer knows what to correct.");
    busy.current = true;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      let out: Awaited<ReturnType<typeof decideLeaveBalanceChange>>;
      try {
        out = await decideLeaveBalanceChange({ employeeId, reviewId: review.id, decision, note: decision === "reject" ? note.trim() : undefined });
      } catch {
        // The reply was lost: the decision may have been saved. Pressing again is safe (the database records one decision and posts once).
        setError("The connection was lost, so it is not known whether this was saved. Nothing is posted twice. Reload the page and check this card before trying again.");
        busy.current = false;
        return;
      }
      busy.current = false;
      if (out.error) return setError(out.error); // the note typed for a rejection is kept
      setRejecting(null);
      setNote("");
      setNotice(decision === "approve" ? "Approved. The change was posted once to the balance." : decision === "reject" ? "Rejected. Nothing was posted. The preparer can see your reason." : "Withdrawn. Nothing was posted.");
      router.refresh();
    });
  };

  return (
    <section className="space-y-3 rounded-md border border-warning/50 bg-warning/5 p-3" aria-label="Balance changes waiting for a second reviewer" data-testid="balance-reviews">
      {reviews.waiting.length > 0 ? <h3 className="text-sm font-semibold">Balance changes not yet posted</h3> : null}
      {reviews.waiting.map((r) => (
        <div key={r.id} className="space-y-2 text-sm" data-testid={`balance-review-${r.id}`}>
          <p className="font-medium" data-testid="balance-review-what">{describeReview(r)}</p>
          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Prepared by</dt><dd>{r.preparedByName ?? "An HR Admin"}{fmtDate(r.preparedAt) ? ` on ${fmtDate(r.preparedAt)}` : ""}</dd></div>
            <div><dt className="text-muted-foreground">Effective date</dt><dd>{fmtDate(r.effectiveDate) || "Not recorded"}</dd></div>
            <div><dt className="text-muted-foreground">Reason</dt><dd>{r.reason}</dd></div>
            <div><dt className="text-muted-foreground">Reference</dt><dd>{r.reference}</dd></div>
          </dl>
          <p data-testid="balance-review-next">{reviewNextStep(r, reviews.otherReviewerExists)}</p>
          {r.viewerIsEmployee ? null : r.viewerIsPreparer ? (
            <div className="flex flex-col gap-2 sm:flex-row">
            {r.preparerMayPost ? (
              r.source === "confirmation"
                ? (onUseFigures ? <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => onUseFigures(r)} data-testid="balance-review-use">Use these figures</Button> : null)
                : <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => act(r, "approve")} data-testid="balance-review-approve">{pending ? "Saving…" : `Post ${leaveKindName(r.leaveTypeCode)} change`}</Button>
            ) : null}
            <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => act(r, "withdraw")} data-testid="balance-review-withdraw">Withdraw</Button>
            </div>
          ) : rejecting === r.id ? (
            <div className="space-y-2">
              <Label htmlFor={`reject-${r.id}`}>Why is this rejected? (the preparer sees this)</Label>
              <Textarea id={`reject-${r.id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="min-h-20" data-testid="balance-review-reject-note" />
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="button" size="sm" variant="destructive" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => act(r, "reject")} data-testid="balance-review-reject-confirm">{pending ? "Saving…" : "Reject this change"}</Button>
                <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => { setRejecting(null); setError(null); }}>Back</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              {r.source === "confirmation" ? (
                onUseFigures ? <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => onUseFigures(r)} data-testid="balance-review-use">Use these figures</Button> : null
              ) : (
                <Button type="button" size="sm" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => act(r, "approve")} data-testid="balance-review-approve">{pending ? "Saving…" : `Approve and post ${leaveKindName(r.leaveTypeCode)} change`}</Button>
              )}
              <Button type="button" size="sm" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => { setRejecting(r.id); setError(null); }} data-testid="balance-review-reject">Reject</Button>
            </div>
          )}
        </div>
      ))}
      {decided.map((r) => (
        <p key={r.id} className="text-sm text-muted-foreground" data-testid="balance-review-rejected">
          Rejected{r.decidedByName ? ` by ${r.decidedByName}` : ""}{r.decidedAt && fmtDate(r.decidedAt) ? ` on ${fmtDate(r.decidedAt)}` : ""}: {describeReview(r)} Reason: {r.decisionNote ?? "not recorded"}. Nothing was posted.
        </p>
      ))}
      {notice ? <Alert variant="success" data-testid="balance-review-notice">{notice}</Alert> : null}
      {error ? <Alert variant="destructive" data-testid="balance-review-error">{error}</Alert> : null}
    </section>
  );
}
