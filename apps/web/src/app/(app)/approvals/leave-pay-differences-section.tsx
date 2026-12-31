import Link from "next/link";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { conflictWords, findingWords, needsWords, parseLeavePayFindings, type FinancePayFinding, type HrPayFinding, type LeavePayFinding } from "@/lib/leave/payFindings";
import { ClassifyLeaveForPay, RequestSendException, SettleLeavePayFinding, WithdrawCarriedCorrection, type SettleChoice } from "./leave-pay-differences-controls";

import { payFindingIsMine } from "./work";

export type LeavePayDifferencesLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; rows: LeavePayFinding[] };

/**
 * The read for the section, made by the page (leave_pay_findings_to_act). "absent" = not installed in this environment; "failed" = the
 * read failed, or a row could not be understood (said on the page, never shown as nothing waiting).
 */
export async function loadLeavePayDifferences(supabase: Awaited<ReturnType<typeof createClient>>): Promise<LeavePayDifferencesLoad> {
  const { data, error } = await supabase.rpc("leave_pay_findings_to_act");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  const rows = error ? null : parseLeavePayFindings(data);
  if (rows === null) return { state: "failed" };
  return { state: "ok", rows };
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const leaveLine = (r: LeavePayFinding) => `${r.leaveTypeCode.replace(/_/g, " ")} · ${r.startDate === r.endDate ? r.startDate : `${r.startDate} to ${r.endDate}`} · ${days(r.totalDays)} · leave ${r.leaveStatus.replace(/_/g, " ")}`;

/** Which settlements the database can accept for this row now (it checks again when the form is sent). */
function choicesFor(f: FinancePayFinding): SettleChoice[] {
  if (f.needs === "hold") return f.runState === "approved_unsent" ? ["no_difference"] : ["no_difference", "settled_on_run"];
  if (f.runState === "sent") return ["underpaid", "recover", "no_difference"];
  return ["no_difference"];
}

function FinanceRow({ f }: { f: FinancePayFinding }) {
  const hasProposal = (f.finding === "underpaid" || f.finding === "recover") && f.amount !== null;
  const conflict = conflictWords(f);
  return (
    <li id={`finding-${f.findingId}`} data-actionable={payFindingIsMine(f) || undefined} className="scroll-mt-16 space-y-2 rounded-md border p-3" data-testid={`pay-finding-${f.findingId}`}>
      <p className="text-sm"><strong>{f.employeeName}</strong><span className="text-muted-foreground"> · payroll month {f.month} · <span className="capitalize">{leaveLine(f)}</span></span></p>
      {f.carried ? (
        <p className="text-sm" data-testid="carried-figure">
          <span className="text-muted-foreground">Carried: </span>{f.carried.direction === "recover" ? "recovery from pay" : "owed to the employee"}, {f.carried.currency} {f.carried.amount.toFixed(2)}
          {f.carried.onRunId ? <> · on <Link className="underline" href={`/payroll/${f.carried.onRunId}`}>a payroll run ({(f.carried.onRunStatus ?? "").replace(/_/g, " ")})</Link></> : " · not on a payroll run yet"}
        </p>
      ) : (
        <p className="text-sm">
          <span className="text-muted-foreground">Recorded: </span>{findingWords(f.finding)}{hasProposal ? `, ${f.currency ?? ""} ${f.amount!.toFixed(2)}` : ""}{f.reason ? `. ${f.reason}` : ""}{f.authorisation ? ` Authorised by: ${f.authorisation}` : ""}
          {f.released ? " An exception to send the approved run was approved." : ""}
        </p>
      )}
      {f.hrDecision ? (
        <p className="text-sm" data-testid="hr-answer"><span className="text-muted-foreground">HR ({f.hrBy ?? "name not recorded"}): </span>{f.hrDecision === "confirmed" ? "confirmed how the leave is recorded" : "disputed how the leave is recorded"}{f.hrNote ? `. ${f.hrNote}` : ""}</p>
      ) : null}
      <p className="text-sm text-muted-foreground" data-testid="finding-next">{conflict && !f.carried ? "Waiting for another Finance person." : needsWords(f)}{f.runId && f.needs === "hold" ? <> <Link className="underline" href={`/payroll/${f.runId}`}>Open the payroll run</Link>.</> : null}</p>
      {f.carried ? (
        f.carried.canWithdraw ? <WithdrawCarriedCorrection adjustmentId={f.carried.adjustmentId} onRun={f.carried.onRunStatus === "draft" ? "draft" : f.carried.onRunId ? "waiting" : "none"} /> : null
      ) : conflict ? (
        <p className="rounded-md border border-dashed p-2 text-sm" data-testid="finding-conflict">{conflict}</p>
      ) : (
        <SettleLeavePayFinding findingId={f.findingId} month={f.month} choices={choicesFor(f)} proposed={{ finding: f.finding, amount: f.amount, currency: f.currency, reason: f.reason, authorisation: f.authorisation }} />
      )}
      {!f.carried && !conflict && f.needs === "hold" && f.runState === "approved_unsent" && f.runId ? <RequestSendException runId={f.runId} /> : null}
      {f.canHrConfirm ? <HrBlock findingId={f.findingId} /> : null}
    </li>
  );
}

function HrBlock({ findingId }: { findingId: string }) {
  return (
    <div className="space-y-2">
      <p className="text-sm">Is this leave recorded as it should be (its type, dates and days)? You confirm the leave record only. The amount is Finance&apos;s to verify and is not shown to HR.</p>
      <ClassifyLeaveForPay findingId={findingId} />
    </div>
  );
}

function HrRow({ r }: { r: HrPayFinding }) {
  return (
    <li id={`finding-${r.findingId}`} data-actionable className="scroll-mt-16 space-y-2 rounded-md border p-3" data-testid={`pay-finding-${r.findingId}`}>
      <p className="text-sm"><strong>{r.employeeName}</strong><span className="text-muted-foreground"> · payroll month {r.month} · <span className="capitalize">{leaveLine(r)}</span></span></p>
      <p className="text-sm text-muted-foreground">Finance found a pay difference for this month, which was already paid ({r.direction === "recover" ? "an amount to recover from pay" : "an amount owed to the employee"}). Nothing is carried to payroll until HR has confirmed the leave record.</p>
      <HrBlock findingId={r.findingId} />
    </li>
  );
}

/**
 * Late leave payroll corrections. A section of the Approvals page for Finance and HR Admin, drawn only when there is something to do or
 * the read failed. Finance: pay differences it recorded while reviewing leave (a held month, a month to reconcile, a figure waiting for
 * HR or for its own verification) and carried figures that can still be withdrawn. HR: the leave it is asked to classify, with no amount.
 */
export function LeavePayDifferences({ load }: { load: LeavePayDifferencesLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card id="leave-pay-differences">
        <CardHeader><CardTitle>Leave pay differences</CardTitle></CardHeader>
        <CardContent><LoadError what="the leave pay differences" retryHref="/approvals" note="This is a problem loading the list, not an empty one." /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  const finance = load.rows.some((r) => r.role === "finance");
  return (
    <Card id="leave-pay-differences" className="scroll-mt-16" data-testid="leave-pay-differences">
      <CardHeader><CardTitle>Leave pay differences</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {finance
            ? "What you recorded about payroll while reviewing leave, until it is settled. The app works out no amount, pays nothing and deducts nothing by itself: a verified figure appears once, as a locked line, on the next payroll run, where it is checked and approved. Sent is not paid."
            : "Leave whose record HR is asked to confirm before Finance carries a pay difference to payroll. You approve no amount here."}
        </p>
        <ul className="space-y-4">
          {load.rows.map((r) => (r.role === "finance" ? <FinanceRow key={r.findingId} f={r} /> : <HrRow key={r.findingId} r={r} />))}
        </ul>
      </CardContent>
    </Card>
  );
}
