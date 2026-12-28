import { createClient } from "@/lib/supabase/server";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { longDate } from "@/lib/hr/exit";
import { EXIT_LEAVE_STATE_LABELS, isExitLeaveView, openExitLeaveRows, signedDays, type ExitLeaveRecord, type ExitLeaveRow } from "@/lib/hr/exitLeave";
import { when } from "@/lib/hr/settlementStatement";
import { CheckDaysTakenForm, RecordDaysTakenForm } from "./exit-leave-forms";

const range = (start: string, end: string) => (start === end ? longDate(start) : `${longDate(start)} to ${longDate(end)}`);

/**
 * Annual and Recovery Leave booked across or after a last day, on the Compensation tab (migration 20270126001700). Shown only when there is something to
 * show, also after a rehire. HR Admin records, a different person in Finance checks; a CEO or CTO can read it.
 */
export async function ExitLeaveSection({ employeeId }: { employeeId: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("exit_leave_view", { p_employee_id: employeeId });
  if (error || !isExitLeaveView(data)) {
    return <LoadError what="leave booked across or after a last day" retryHref={`/employees/${employeeId}?tab=compensation`} note="This does not mean there is none." />;
  }
  if (data.rows.length === 0 && data.records.length === 0) return null;
  const open = openExitLeaveRows(data).length;
  // Database update 108 separates the earlier balance at rehire: an unfinished old booking then holds nothing in the new period. Not readable: say nothing about it.
  const period = open > 0 ? await supabase.from("employment_periods").select("*").eq("employee_id", employeeId).order("period_no", { ascending: false }).limit(1) : null;
  // the newest period is clean once its earlier balance is separated, or that period was reconciled
  const newest = period && !period.error ? (period.data?.[0] as { balance_separated_at?: string | null; annual_balance_status?: string } | undefined) : undefined;
  const freshPeriod = !!newest && (!!newest.balance_separated_at || newest.annual_balance_status === "reconciled");

  return (
    <Card data-testid="exit-leave">
      <CardHeader>
        <CardTitle>Leave across or after the last day</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {open > 0 ? (
          <Alert variant="warning" data-testid="exit-leave-held">
            {open} booking{open === 1 ? " is" : "s are"} not reconciled. Until then the exit leave figure and the settlement total are withheld{freshPeriod ? "; the new employment period is not held by this" : " and the new Annual Leave balance cannot be confirmed"}. Nothing is reversed or deducted automatically.
          </Alert>
        ) : (
          <p className="text-sm text-muted-foreground">Every booking below has been checked by Finance.</p>
        )}
        <ul className="space-y-4">
          {data.rows.map((r) => {
            const record = data.records.find((x) => x.id === r.record_id) ?? null;
            return <Booking key={r.request_id} employeeId={employeeId} row={r} record={record} balance={Number(data.annual_balance)} viewer={data.viewer} />;
          })}
        </ul>
        {data.records.length > 0 ? (
          <details className="rounded-md border border-border p-3 text-sm" data-testid="exit-leave-history">
            <summary className="cursor-pointer font-medium">History ({data.records.length})</summary>
            <ul className="mt-2 space-y-3">
              {data.records.map((x) => <li key={x.id} className="border-t border-border pt-2 first:border-t-0 first:pt-0"><RecordLines x={x} /></li>)}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Booking({ employeeId, row, record, balance, viewer }: {
  employeeId: string; row: ExitLeaveRow; record: ExitLeaveRecord | null; balance: number; viewer: { is_hr: boolean; is_finance: boolean; user_id: string };
}) {
  const label = `${Number(row.charged_annual ?? row.charged_days) > 0 ? "Annual Leave" : "Recovery Leave"} ${range(row.start_date, row.end_date)}`;
  const returned = Number(row.charged_days) - Number(row.still_charged_days);
  const recoveryNotReturned = Number(record?.restore_recovery_days ?? 0); // recorded, never put back
  const canRecord = viewer.is_hr && !row.blocked_reason && row.max_taken !== null && row.state !== "waiting_decision";
  return (
    <li className="space-y-2 rounded-md border border-border p-3 text-sm" data-testid="exit-leave-booking">
      <p className="font-medium">{label}</p>
      <p className="text-muted-foreground">
        Original booking: {row.charged_days} day(s) taken off the balance{row.half_day_start ? ", first day a half day" : ""}{row.half_day_end ? ", last day a half day" : ""}. Last day of employment: {longDate(row.last_day)}.
      </p>
      <p><span className="text-muted-foreground">Status: </span>{EXIT_LEAVE_STATE_LABELS[row.state]}</p>
      {row.state === "waiting_decision" ? <p className="text-muted-foreground">Approve or reject the request first (Approvals).</p> : null}
      {row.blocked_reason ? <Alert variant="warning">{row.blocked_reason} It stays held until then.</Alert> : null}
      {record ? <RecordLines x={record} /> : null}
      {record && row.state === "waiting_finance" ? (
        <p data-testid="exit-leave-proposed">
          Balance now {balance} day(s), proposed adjustment {signedDays(Number(record.restore_days) - recoveryNotReturned - returned)}, result {Math.round((balance + Number(record.restore_days) - recoveryNotReturned - returned) * 100) / 100} day(s).
          {recoveryNotReturned > 0 ? ` ${recoveryNotReturned} Recovery Leave day(s) not taken are recorded and not returned.` : ""}
        </p>
      ) : null}
      {row.state === "waiting_finance" && record ? (
        viewer.is_finance && record.recorded_by !== viewer.user_id
          ? <CheckDaysTakenForm key={record.id} employeeId={employeeId} recordId={record.id} label={label} />
          : <p className="text-muted-foreground">A different person in Finance checks this.</p>
      ) : null}
      {canRecord && row.state !== "verified" ? (
        row.state === "waiting_finance" ? (
          <details>
            <summary className="cursor-pointer text-accent">Correct the recorded days</summary>
            <div className="mt-2"><RecordDaysTakenForm recordId={row.record_id} rowState={row.state} employeeId={employeeId} requestId={row.request_id} lastDay={row.last_day} charged={row.charged_days} chargedRecovery={Number(row.charged_recovery ?? 0)} maxTaken={Number(row.max_taken)} label={label} again /></div>
          </details>
        ) : (
          <RecordDaysTakenForm recordId={row.record_id} rowState={row.state} employeeId={employeeId} requestId={row.request_id} lastDay={row.last_day} charged={row.charged_days} chargedRecovery={Number(row.charged_recovery ?? 0)} maxTaken={Number(row.max_taken)} label={label} again={false} />
        )
      ) : null}
    </li>
  );
}

function RecordLines({ x }: { x: ExitLeaveRecord }) {
  return (
    <div className="space-y-0.5">
      <p>
        Recorded: {x.days_taken} of {x.charged_days} day(s) taken through {longDate(x.last_day)}; {Number(x.restore_days) - Number(x.restore_recovery_days ?? 0)} day(s) to return{Number(x.restore_recovery_days ?? 0) > 0 ? `, ${x.restore_recovery_days} Recovery Leave day(s) not returned` : ""} ({range(x.start_date, x.end_date)}).
        {x.status === "superseded" ? " Replaced by a later record." : ""}
      </p>
      <p className="text-muted-foreground">By {x.recorded_by_name ?? "a person whose name is not on record"} on {when(x.recorded_at)}: {x.reason}</p>
      <p className="text-muted-foreground">Balance then: {x.balance_before} day(s), proposed {x.balance_proposed}{x.balance_after !== null ? `, after the check ${x.balance_after}` : ""}.</p>
      {x.checked_at ? <p className="text-muted-foreground">Checked by {x.checked_by_name ?? "Finance"} on {when(x.checked_at)}{x.check_note ? `: ${x.check_note}` : "."}</p> : null}
    </div>
  );
}
