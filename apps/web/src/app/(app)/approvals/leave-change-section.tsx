import Link from "next/link";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { dayCount, leaveChangeAsk, leaveChangeEffect, leaveChargeLine, parseLeaveChangesToActOn, type LeaveChangeToDecide, type LeaveChangesToActOn } from "@/lib/leave/change";
import { DecideLeaveChange, SendLeaveChangeToManager } from "./leave-change-controls";

export type LeaveChangeLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; lists: LeaveChangesToActOn };

/**
 * The read for the section, made by the page (leave_changes_to_act_on): changes to approved leave that this person decides, and for an
 * HR Admin those that cannot move without HR. "absent" = not installed in this environment; "failed" = the read failed (said on the page,
 * never shown as nothing waiting).
 */
export async function loadLeaveChangesToActOn(supabase: Awaited<ReturnType<typeof createClient>>): Promise<LeaveChangeLoad> {
  const { data, error } = await supabase.rpc("leave_changes_to_act_on");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  const lists = error ? null : parseLeaveChangesToActOn(data);
  if (lists === null) return { state: "failed" };
  return { state: "ok", lists };
}

export const leaveChangesEmpty = (load: LeaveChangeLoad) => load.state === "absent" || (load.state === "ok" && load.lists.toDecide.length === 0 && load.lists.forHr.length === 0);

function Facts({ row }: { row: LeaveChangeToDecide }) {
  const { change, state } = row;
  return (
    <div className="space-y-1">
      <p className="text-sm">
        <strong>{row.employeeName}</strong>
        <span className="text-muted-foreground"> · <span className="capitalize">{row.leaveTypeCode.replace(/_/g, " ")}</span> · {state.startDate === state.endDate ? state.startDate : `${state.startDate} to ${state.endDate}`}</span>
      </p>
      <p className="text-sm" data-testid="leave-change-ask">Asked: {leaveChangeAsk(change)}</p>
      {change.reason ? <p className="text-sm">Reason given: {change.reason}</p> : null}
      <p className="text-sm tabular-nums" data-testid="leave-charge-line">{leaveChargeLine(state)}</p>
    </div>
  );
}

/**
 * On the Approvals page: changes to approved leave. The leave stays booked and charged while a change waits; approving applies only the
 * difference, once. Drawn only when there is something to do, or when the read failed.
 */
export function LeaveChangesSection({ load }: { load: LeaveChangeLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Changes to approved leave</CardTitle></CardHeader>
        <CardContent><LoadError what="the changes to approved leave waiting on you" retryHref="/approvals" /></CardContent>
      </Card>
    );
  }
  const { toDecide, forHr } = load.lists;
  if (toDecide.length === 0 && forHr.length === 0) return null;
  return (
    <Card data-testid="leave-changes">
      <CardHeader><CardTitle>Changes to approved leave</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {toDecide.length > 0 ? (
          <>
            <p className="text-sm text-muted-foreground">Approved leave the employee asks to cancel, move or partly return. It stays booked and charged until you decide; rejecting changes nothing.</p>
            <ul className="space-y-4">
              {toDecide.map((row) => (
                <li key={row.change.id} id={`leave-change-${row.change.id}`} data-actionable={!!row.change.approvalId || undefined} className="scroll-mt-16 space-y-3 rounded-md border p-3">
                  <Facts row={row} />
                  <p className="text-sm">{leaveChangeEffect(row.change)}</p>
                  {row.change.approvalId ? <DecideLeaveChange approvalId={row.change.approvalId} kind={row.change.kind} /> : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {forHr.length > 0 ? (
          <>
            <p className="text-sm text-muted-foreground">For HR: these cannot move until HR does something. You do not approve or reject the change here.</p>
            <ul className="space-y-4">
              {forHr.map((row) => (
                <li key={row.change.id} id={`leave-change-hr-${row.change.id}`} data-actionable className="scroll-mt-16 space-y-3 rounded-md border p-3">
                  <Facts row={row} />
                  {row.needs === "hr_reconciliation" ? (
                    <div className="space-y-2">
                      <p className="text-sm">
                        {row.change.managerName ?? "The manager"} confirmed {dayCount(row.change.unusedDays ?? 0)} as not taken{row.change.managerNote ? `: ${row.change.managerNote}` : "."} Nothing has been returned yet. Check it against the attendance record, then return the days from the employee&apos;s Leave tab; a second HR Admin approves it before anything is posted. No more than the confirmed days can be returned.
                      </p>
                      <Link href={`/employees/${row.state.employeeId}?tab=leave`} className="inline-flex min-h-11 items-center text-sm font-medium underline">Open the employee&apos;s Leave tab</Link>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-sm text-warning">
                        {row.needs === "no_manager"
                          ? "Nobody can decide this: no active manager is assigned to this person. Assign the manager on the employee's profile, then send it on. (For a CEO or CTO it needs another active CEO or CTO; a System Administrator sets that up.) The leave stays booked as it is."
                          : "The person this was sent to no longer decides this employee's leave. Send it to the current manager. The leave stays booked as it is."}
                      </p>
                      <SendLeaveChangeToManager changeId={row.change.id} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
