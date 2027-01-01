import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { parseHrWaitingLeaveRequests, type HrWaitingLeaveRequest } from "@/lib/leave/waiting";
import { DecideLeaveAdvance, DecideLeaveRecoveryException, NameLeaveReviewer } from "./leave-hr-controls";

import { hrLeaveIsMine } from "./work";

export type LeaveHrLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; rows: HrWaitingLeaveRequest[] };

/**
 * The read for the section, made by the page (hr_leave_requests_waiting_on_hr): the waiting leave requests of the HR Admin's companies on
 * which HR has something to do. Never the HR Admin's own request. "absent" = not installed in this environment; "failed" = the read failed
 * (said on the page, never shown as nothing waiting). Someone who is HR Admin of no company gets an empty list from the database.
 */
export async function loadLeaveRequestsWaitingOnHr(supabase: Awaited<ReturnType<typeof createClient>>): Promise<LeaveHrLoad> {
  const { data, error } = await supabase.rpc("hr_leave_requests_waiting_on_hr");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  const rows = error ? null : parseHrWaitingLeaveRequests(data);
  if (rows === null) return { state: "failed" };
  return { state: "ok", rows };
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/**
 * A small section of the Approvals page for HR Admin: leave requests that cannot move until HR does something. HR does not decide the
 * request here: HR names a reviewer when the present one cannot act, agrees to an advance of Annual Leave, or decides a Recovery Leave
 * exception. Drawn only when there is something to do, or when the read failed.
 */
export function LeaveRequestsWaitingOnHr({ load }: { load: LeaveHrLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Leave requests waiting for HR</CardTitle></CardHeader>
        <CardContent><LoadError what="the leave requests waiting for HR" retryHref="/approvals" /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="leave-waiting-on-hr">
      <CardHeader><CardTitle>Leave requests waiting for HR</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">You do not approve or reject these requests here. Each one needs something from HR before its reviewer can decide it.</p>
        <ul className="space-y-4">
          {load.rows.map((r) => (
            <li key={r.requestId} id={`hr-leave-${r.requestId}`} data-actionable={hrLeaveIsMine(r) || undefined} className="scroll-mt-16 space-y-3 rounded-md border p-3">
              <p className="text-sm">
                <strong>{r.employeeName}</strong>
                <span className="text-muted-foreground"> · <span className="capitalize">{r.leaveTypeCode.replace(/_/g, " ")}</span> · {r.startDate === r.endDate ? r.startDate : `${r.startDate} to ${r.endDate}`} · {days(r.totalDays)}</span>
              </p>
              {r.step?.state === "needs_reassignment" ? (
                <div className="space-y-2">
                  <p className="text-sm text-warning">Waiting for reassignment. {r.step.reason ?? "Its reviewer cannot act."}</p>
                  <p className="text-sm" data-testid={`hr-leave-owner-${r.requestId}`}>
                    <span className="text-muted-foreground">With now: </span>HR (nobody can decide it until a reviewer is named).{" "}
                    <span className="text-muted-foreground">Next: </span>
                    {r.reviewerCandidates.length > 0 ? "name a reviewer below. The request, its dates and its history stay as they are." : "nobody can be named yet (see below). The request is kept and stays on this list."}
                  </p>
                  <NameLeaveReviewer approvalId={r.step.approvalId} candidates={r.reviewerCandidates} rule={r.step.reviewerRule} />
                </div>
              ) : null}
              {r.advance?.status === "requested" ? (
                <div className="space-y-2">
                  <p className="text-sm">This request includes {days(r.advance.days)} of advance Annual Leave (leave taken before it is earned). It cannot be approved until an HR Admin agrees to the advance.</p>
                  <DecideLeaveAdvance requestId={r.requestId} />
                </div>
              ) : null}
              {r.recoveryException?.status === "requested" ? (
                <div className="space-y-2">
                  <p className="text-sm">An exception to the Recovery Leave limit was asked for: {days(r.recoveryException.recoveryDays)} in this break, where the usual limit is {days(r.recoveryException.usualLimit)}. Reason given: {r.recoveryException.reason || "none recorded"}</p>
                  <DecideLeaveRecoveryException requestId={r.requestId} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
