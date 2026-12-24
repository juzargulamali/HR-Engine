import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { parseLeaveSecondReviewsToDecide, type LeaveSecondReviewToDecide } from "@/lib/leave/waiting";
import { DecideLeaveSecondReview } from "./leave-hr-controls";

export type LeaveSecondReviewLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; rows: LeaveSecondReviewToDecide[] };

/**
 * The read for the section, made by the page (leave_request_reviews_to_decide): the second reviews of waiting leave requests that the
 * signed-in person may decide. HR Admin sees probation, older-than-seven-days and Polish half-day reviews of their companies; Finance sees
 * closed-period reviews of theirs. Never their own request. "absent" = not installed in this environment; "failed" = the read failed (said
 * on the page, never shown as nothing waiting). Everyone else gets an empty list from the database.
 */
export async function loadLeaveSecondReviews(supabase: Awaited<ReturnType<typeof createClient>>): Promise<LeaveSecondReviewLoad> {
  const { data, error } = await supabase.rpc("leave_request_reviews_to_decide");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  const rows = error ? null : parseLeaveSecondReviewsToDecide(data);
  if (rows === null) return { state: "failed" };
  return { state: "ok", rows };
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Remaining corrections (Q11, Q12). A small section of the Approvals page for HR Admin and Finance: leave requests that need their
 * agreement as well as the reviewer's. They do not approve or reject the request here. Drawn only when there is something to decide, or
 * when the read failed. The employee's reason is not shown here.
 */
export function LeaveSecondReviews({ load }: { load: LeaveSecondReviewLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Leave requests that also need your agreement</CardTitle></CardHeader>
        <CardContent><LoadError what="the leave requests that also need your agreement" retryHref="/approvals" /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="leave-second-reviews">
      <CardHeader><CardTitle>Leave requests that also need your agreement</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">You do not approve or reject these requests here. Each one needs your agreement as well as its reviewer&apos;s decision before it can be approved. Declining does not reject the request: its reviewer rejects it, or the employee cancels it.</p>
        <ul className="space-y-4">
          {load.rows.map((r) => (
            <li key={`${r.requestId}-${r.kind}`} id={`second-review-${r.requestId}-${r.kind}`} className="scroll-mt-16 space-y-2 rounded-md border p-3">
              <p className="text-sm">
                <strong>{r.employeeName}</strong>
                <span className="text-muted-foreground"> · <span className="capitalize">{r.leaveTypeCode.replace(/_/g, " ")}</span> · {r.startDate === r.endDate ? r.startDate : `${r.startDate} to ${r.endDate}`} · {days(r.totalDays)}</span>
              </p>
              <p className="text-sm">
                <span className="text-muted-foreground">Why it needs {r.reviewerRole === "finance" ? "Finance" : "HR"}: </span>{sentence(r.label)}.{r.basis ? ` ${r.basis}` : ""}
              </p>
              {r.canAgree ? null : (
                <p className="text-sm text-warning">This cannot be agreed yet: leave in Poland is counted by scheduled hours, and the app has no validated hours for this person. Nothing is taken from the balance. Leave it waiting, or decline it with a reason so the employee can send whole days.</p>
              )}
              {r.agreedMonths.length > 0 ? (
                <p className="text-sm text-muted-foreground" data-testid="already-agreed-months">Already agreed on unchanged payroll facts, not asked again: {r.agreedMonths.join(", ")}.</p>
              ) : null}
              {r.kind === "closed_period" ? (
                <p className="text-sm text-muted-foreground">Your decision covers exactly the months listed above, as their payroll stands now. If payroll changes before you decide, nothing is saved and you are asked to look again.</p>
              ) : null}
              {/* keyed by the review, NOT by what is shown: after a refused decision the page may re-render with the new months, and the
                  form must go on showing the refusal until the reviewer presses Refresh (it sends the key it is given at that moment) */}
              <DecideLeaveSecondReview key={`${r.requestId}-${r.kind}`} requestId={r.requestId} kind={r.kind} canAgree={r.canAgree} basisKey={r.basisKey} sentMonths={r.months.filter((m) => m.state === "sent").map((m) => m.month)} unsentMonths={r.kind === "closed_period" ? r.months.filter((m) => m.state !== "sent") : []} />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
