import Link from "next/link";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { advanceRecheckLine, dayCount, parseAdvanceRecheck, type AdvanceRecheck } from "@/lib/leave/requestPreview";

import { advanceRecheckIsMine } from "./work";

export interface HrAdvanceRecheckRow { requestId: string; employeeId: string; employeeName: string; startDate: string; endDate: string; totalDays: number; recheck: AdvanceRecheck }
export type LeaveAdvanceRecheckLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; rows: HrAdvanceRecheckRow[] };

/** Null when the answer is not understood: the section then says it could not load, never "nothing waiting". */
export function parseHrAdvanceRechecks(raw: unknown): HrAdvanceRecheckRow[] | null {
  if (!Array.isArray(raw)) return null;
  const out: HrAdvanceRecheckRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const r = item as Record<string, unknown>;
    const recheck = parseAdvanceRecheck(r);
    if (!recheck || typeof r.request_id !== "string" || typeof r.employee_id !== "string" || typeof r.start_date !== "string" || typeof r.end_date !== "string") return null;
    out.push({
      requestId: r.request_id, employeeId: r.employee_id, employeeName: typeof r.employee_name === "string" && r.employee_name.trim() ? r.employee_name : "Employee",
      startDate: r.start_date, endDate: r.end_date, totalDays: Number(r.total_days) || 0, recheck,
    });
  }
  return out;
}

/**
 * The read, made by the page (hr_leave_advance_rechecks): waiting Annual Leave requests of the HR Admin's companies that cannot be approved yet because the
 * balance does not cover them and is not confirmed, because the employee has not agreed to the advance now needed, or because the limit would be passed.
 * "absent" = not installed in this environment; "failed" = the read failed (said on the page, never shown as nothing waiting).
 */
export async function loadLeaveAdvanceRechecksForHr(supabase: Awaited<ReturnType<typeof createClient>>): Promise<LeaveAdvanceRecheckLoad> {
  const { data, error } = await supabase.rpc("hr_leave_advance_rechecks");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  // 42501 here is "not an HR Admin session": this section is for HR only, so it is left out rather than reported as a failure.
  if (error && error.code === "42501") return { state: "absent" };
  const rows = error ? null : parseHrAdvanceRechecks(data);
  if (rows === null) return { state: "failed" };
  return { state: "ok", rows };
}

/**
 * For HR Admin on Approvals, next to "Leave requests waiting for HR". HR does not approve or reject the request here. Where the balance is not confirmed, HR
 * confirms it on the employee's Leave tab (the existing balance confirmation); the other lines say who acts next. Drawn only when there is something to show.
 */
export function LeaveAdvanceRechecksForHr({ load }: { load: LeaveAdvanceRecheckLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Leave requests held for a balance check</CardTitle></CardHeader>
        <CardContent><LoadError what="the leave requests held for a balance check" retryHref="/approvals" /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="leave-advance-rechecks">
      <CardHeader><CardTitle>Leave requests held for a balance check</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">These Annual Leave requests cannot be approved yet. Nothing has been taken off any balance, and each request is kept as it was sent.</p>
        <ul className="space-y-3">
          {load.rows.map((r) => (
            <li key={r.requestId} data-actionable={advanceRecheckIsMine(r.recheck.state) || undefined} className="space-y-1 rounded-md border p-3" data-testid={`leave-advance-recheck-${r.recheck.state}`}>
              <p className="text-sm">
                <strong>{r.employeeName}</strong>
                <span className="text-muted-foreground"> · Annual Leave · {r.startDate === r.endDate ? r.startDate : `${r.startDate} to ${r.endDate}`} · {dayCount(r.totalDays)}</span>
              </p>
              <p className="text-sm text-warning">{advanceRecheckLine(r.recheck, "hr")}</p>
              {r.recheck.state === "balance_unknown" || r.recheck.state === "confirmation_needed" ? (
                <>
                  <p className="text-sm"><Link className="underline" href={`/employees/${r.employeeId}?tab=leave`}>Open the employee&apos;s Leave tab to confirm the balance (Confirm leave balances)</Link></p>
                  {r.recheck.state === "confirmation_needed" ? <p className="text-sm text-muted-foreground" data-testid="recheck-then-retry">Once the balance is confirmed, the reviewer approves again. The request and earlier reviews are kept.</p> : null}
                </>
              ) : r.recheck.state === "unknown" ? (
                <p className="text-sm text-muted-foreground">Reload the page. If this stays, the app could not tell the state of this request and it remains held.</p>
              ) : r.recheck.state === "consent_needed" ? (
                <p className="text-sm text-muted-foreground">Next: the employee confirms the figure on My Leave. The request then appears under &quot;Leave requests waiting for HR&quot; for your agreement.</p>
              ) : (
                <p className="text-sm text-muted-foreground">Next: the reviewer rejects it, or the employee cancels it and sends a shorter request.</p>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
