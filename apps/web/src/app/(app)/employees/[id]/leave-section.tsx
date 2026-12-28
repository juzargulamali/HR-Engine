import { createClient } from "@/lib/supabase/server";
import { EVENT_TYPE_LABELS } from "@/lib/recovery/labels";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import Link from "next/link";
import { LoadError } from "@/components/workspace/states";
import { formatDate } from "@/components/sales/format";
import { OvernightRecoveryForm } from "./overnight-recovery-form";
import { ConfirmLeaveBalancesCard } from "./confirm-leave-balances-form";
import { BalanceStatusBadge } from "./balance-status-badge";
import { readAutomationStatus, readLeaveBalanceFacts, type RpcClient } from "@/lib/hr/leaveBalanceData";
import { readBalanceChangeReviews } from "@/lib/hr/leaveBalanceReview";
import { ReturnUnusedLeave } from "./return-unused-leave";
import { exitLeaveNotice } from "./exit-leave-notice";
import { automationLine } from "@/lib/hr/leaveBalances";
import { RecoveryCreditsCard } from "./recovery-credits-card";
import type { RecoveryCreditLot } from "@/lib/actions/recoveryCredit";
import { leaveTypeLabel } from "@/lib/leave/type-label";

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  submitted: "secondary",
  pending_approval: "secondary",
  approved: "default",
  rejected: "destructive",
  cancelled: "outline",
};

/**
 * Read-only summary — the actionable "request leave"/"cancel" flow stays on
 * /leave (the employee's own self-service page); this tab exists so
 * HR/manager/Finance/CEO/CTO can see the same balances and history without
 * leaving the employee's profile. Reuses the exact same queries and badge
 * mapping as /leave/page.tsx rather than introducing a new pattern.
 */
export async function LeaveSection({
  employeeId,
  canRecordOvernightRecovery = false,
  confirmBalances,
  canDecide = false,
}: {
  employeeId: string;
  /** The viewer may decide this person's requests (HR Admin, or their manager): a pending request then links to its row in Approvals, where the decision is made on the original request. */
  canDecide?: boolean;
  canRecordOvernightRecovery?: boolean;
  /** Present only for an HR Admin of the employee's company: the "Confirm leave balances" form. `open` expands it (the person came from the setup step). */
  confirmBalances?: { employeeName: string; companyName: string; open: boolean };
}) {
  const supabase = await createClient();
  const [{ data: leaveBalances, error: balancesError }, { data: compBalance, error: compError }, { data: requests, error: requestsError }, { data: recoveryCreditRequests, error: recoveryError }, balanceFacts, automation, balanceReviews] = await Promise.all([
    supabase.from("leave_balances").select("leave_type_code, balance_days").eq("employee_id", employeeId),
    supabase.rpc("comp_day_spendable", { p_employee_id: employeeId }),
    supabase
      .from("leave_requests")
      .select("id, leave_type_code, start_date, end_date, total_days, status")
      .eq("employee_id", employeeId)
      .order("start_date", { ascending: false })
      .limit(20),
    // Recovery Leave EARNING status — a separate approval chain from the
    // leave_requests table above (which only covers CONSUMING an
    // already-earned day). RLS (recovery_credit_requests_select) already
    // scopes this to the employee themselves, their manager, or HR Admin.
    supabase
      .from("recovery_credit_requests")
      .select("id, work_date, event_type, proposed_days, status")
      .eq("employee_id", employeeId)
      .order("work_date", { ascending: false })
      .limit(20),
    // The confirmation facts (hire date, country, balances, days already deducted, pending requests, status) and the automation status, only for the HR Admin who can
    // confirm. Both come from the database functions through this viewer's own session; a failed read says so below and never shows zero.
    confirmBalances ? readLeaveBalanceFacts(supabase as unknown as RpcClient, employeeId) : Promise.resolve(null),
    confirmBalances ? readAutomationStatus(supabase as unknown as RpcClient) : Promise.resolve(null),
    // HR Batch 1: balance changes waiting for a second reviewer, shown on the same confirmation card (no second queue). A failed read says so on the card.
    confirmBalances ? readBalanceChangeReviews(supabase as unknown as RpcClient, employeeId) : Promise.resolve(null),
  ]);

  // HR Batch 1: the person's Recovery credits with each one's last usable date; an HR Admin of the company can hold a disputed credit, release it and record a
  // documented extension here. `undefined` = not installed in this environment (nothing is drawn); `null` = the read failed (said on the card).
  const lotsRes = await supabase.rpc("recovery_credit_lots", { p_employee_id: employeeId });
  const creditLots: RecoveryCreditLot[] | null | undefined = lotsRes.error && (lotsRes.error.code === "42883" || lotsRes.error.code === "PGRST202") ? undefined
    : lotsRes.error || !Array.isArray(lotsRes.data) ? null
      : (lotsRes.data as RecoveryCreditLot[]).map((l) => ({ ...l, days_remaining: Number(l.days_remaining) }));

  // Each part stands alone: a failed read says so (never "0 days" or "No ... yet") and the other parts still show.
  const balancesFailed = !!(balancesError || compError || compBalance === null || compBalance === undefined);
  const here = `/employees/${employeeId}`;

  const bookingsNotice = confirmBalances ? await exitLeaveNotice(employeeId) : null;

  return (
    <div className="space-y-4">
      {balancesFailed ? <LoadError what="the leave balances" retryHref={here} note="This is a problem loading the information, not zero days." /> : (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {(leaveBalances ?? []).map((b) => (
          <Card key={b.leave_type_code}>
            <CardHeader>
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {leaveTypeLabel(b.leave_type_code)}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1">
              <p className="text-2xl font-semibold">{b.balance_days} days</p>
              {/* A balance below zero is advance leave (taken before it was earned), never shown as a plain shortfall or as zero. */}
              {b.leave_type_code === "annual" && Number(b.balance_days) < 0 ? <p className="text-sm text-warning" data-testid="annual-advance-outstanding">{Math.abs(Number(b.balance_days))} days of advance leave outstanding. Kept for reconciliation; never turned into unpaid leave or a wage deduction automatically.</p> : null}
              {b.leave_type_code === "annual" ? <p className="text-xs text-muted-foreground" data-testid="annual-carry-note">Carry-over limits are not applied automatically. HR applies them when confirming this balance.</p> : null}
              {balanceFacts?.facts && b.leave_type_code === "annual" ? <BalanceStatusBadge status={balanceFacts.facts.annual.status} testId="annual-card-status" label="Balance" /> : null}
            </CardContent>
          </Card>
        ))}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium text-muted-foreground">Comp-off</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-semibold">{Number(compBalance)} days</p>
            {balanceFacts?.facts ? <BalanceStatusBadge status={balanceFacts.facts.recovery.status} testId="recovery-card-status" label="Balance" /> : null}
          </CardContent>
        </Card>
      </div>
      )}

      {/* The confirmation card sits right under the balance summary, above the request histories, so HR never scrolls for it. */}
      {bookingsNotice}
      {confirmBalances ? (
        balanceFacts?.facts ? (
          <ConfirmLeaveBalancesCard
            facts={balanceFacts.facts}
            employeeName={confirmBalances.employeeName}
            companyName={confirmBalances.companyName}
            open={confirmBalances.open}
            automationLines={automation?.jobs ? automation.jobs.map(automationLine) : null}
            automationError={automation?.error ?? null}
            reviews={balanceReviews?.reviews ?? null}
            reviewsError={balanceReviews?.error ?? null}
          />
        ) : (
          <LoadError what="the leave balances to confirm" retryHref={`${here}?tab=leave`} note="Confirming is withheld until this loads, so a figure is never saved against balances you could not see. This is a problem loading the information, not zero days." />
        )
      ) : null}

      {creditLots === undefined ? null : <RecoveryCreditsCard lots={creditLots} canManage={!!confirmBalances} retryHref={`${here}?tab=leave`} />}

      {!requestsError && !recoveryError ? (() => {
        const waiting = [
          ...(requests ?? []).filter((r) => r.status === "submitted" || r.status === "pending_approval").map((r) => ({ id: r.id, text: `${r.leave_type_code.replace(/_/g, " ")} · ${r.start_date === r.end_date ? formatDate(r.start_date) : `${formatDate(r.start_date)} to ${formatDate(r.end_date)}`} · ${r.total_days} days`, status: r.status })),
          ...(recoveryCreditRequests ?? []).filter((r) => r.status === "submitted" || r.status === "pending_approval").map((r) => ({ id: r.id, text: `Recovery Leave earning · ${formatDate(r.work_date)} · ${r.proposed_days} days`, status: r.status })),
        ];
        if (waiting.length === 0) return null;
        return (
          <Card data-testid="pending-requests">
            <CardHeader><CardTitle className="text-base">Pending requests ({waiting.length})</CardTitle></CardHeader>
            <CardContent>
              <ul className="divide-y divide-border">
                {waiting.map((w) => (
                  <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span className="capitalize">{w.text} · <Badge variant="secondary">{w.status.replace(/_/g, " ")}</Badge></span>
                    {canDecide ? <Link href={`/approvals#request-${w.id}`} className="font-medium text-accent hover:underline">Open in Approvals</Link> : <span className="text-muted-foreground">Waiting for the approver</span>}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })() : null}

      {requestsError ? <LoadError what="the leave requests" retryHref={here} /> : (
      <Table stack>
        <TableHeader>
          <TableRow>
            <TableHead>Type</TableHead>
            <TableHead>Dates</TableHead>
            <TableHead>Days</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(requests ?? []).map((r) => (
            <TableRow key={r.id}>
              <TableCell>{leaveTypeLabel(r.leave_type_code)}</TableCell>
              <TableCell>{r.start_date === r.end_date ? r.start_date : `${r.start_date} – ${r.end_date}`}</TableCell>
              <TableCell>{r.total_days}</TableCell>
              <TableCell className="space-y-2">
                <Badge variant={STATUS_VARIANT[r.status] ?? "outline"}>{r.status.replace(/_/g, " ")}</Badge>
                {/* HR only, approved leave that has started (the employee can no longer cancel it): unused days go back through the second-reviewer step. Recovery Leave has its own corrections. */}
                {confirmBalances && balanceFacts?.facts && r.status === "approved" && r.leave_type_code !== "recovery" && r.start_date <= balanceFacts.facts.employee.local_today ? (
                  <ReturnUnusedLeave employeeId={employeeId} requestId={r.id} leaveTypeCode={r.leave_type_code} totalDays={Number(r.total_days)} />
                ) : null}
              </TableCell>
            </TableRow>
          ))}
          {(requests ?? []).length === 0 ? (
            <TableRow>
              <TableCell colSpan={4}>
                <EmptyState dense title="No leave requests yet." />
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
      )}

      <div className="space-y-2 border-t border-border pt-4">
        <h3 className="text-sm font-medium">Recovery Leave earning (Reporting Manager → HR Admin approval)</h3>
        {recoveryError ? <LoadError what="the recovery credit requests" retryHref={here} /> : (
        <Table stack>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Days</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(recoveryCreditRequests ?? []).map((r) => (
              <TableRow key={r.id}>
                <TableCell>{r.work_date}</TableCell>
                <TableCell>{EVENT_TYPE_LABELS[r.event_type] ?? r.event_type}</TableCell>
                <TableCell>{r.proposed_days}</TableCell>
                <TableCell>
                  <Badge variant={STATUS_VARIANT[r.status] ?? "outline"}>{r.status.replace(/_/g, " ")}</Badge>
                </TableCell>
              </TableRow>
            ))}
            {(recoveryCreditRequests ?? []).length === 0 ? (
              <TableRow>
                <TableCell colSpan={4}>
                  <EmptyState dense title="No recovery credit requests yet." />
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
        )}
      </div>

      {canRecordOvernightRecovery ? <OvernightRecoveryForm employeeId={employeeId} /> : null}
    </div>
  );
}
