import Link from "next/link";
import { notFound } from "next/navigation";
import { canManagePayrollExport, canViewPayrollExport } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { encashmentLineText, employeeSubtotalText, runTotalText } from "./hold-totals";
import { ENCASHMENT_PENDING_NOTE, isAffectedRun, isAutoEncashmentLine } from "@/lib/actions/payroll-encashment-hold";
import { Alert } from "@/components/ui/alert";
import { RunActions } from "./run-actions";
import { EditPayrollLineForm } from "./edit-payroll-line-form";
import { DeletePayrollLineButton } from "./delete-payroll-line-button";
import { AddManualPayrollLineForm } from "./add-manual-payroll-line-form";
import { BackLink } from "@/components/workspace/list-memory";
import { AccessNotice } from "@/components/os/access-notice";
import { LoadError } from "@/components/workspace/states";

export const metadata = { title: "Payroll run" };

const COMPONENT_LABELS: Record<string, string> = {
  basic_salary: "Basic salary",
  other_allowance: "Other allowance",
  reimbursement: "Reimbursement",
  leave_encashment: "Leave encashment",
  bonus: "Bonus",
  deduction: "Deduction",
};

export default async function PayrollRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getCurrentSession();
  if (!session) return null;

  const supabase = await createClient();
  const { data: run, error: runError } = await supabase
    .from("payroll_export_runs")
    .select("id, company_id, period_month, period_year, status, authorized_by, authorized_at, sent_at")
    .eq("id", id)
    .maybeSingle();
  // "Not found" is only for a run that is absent or not visible; a failed read says it could not load.
  if (runError) return <LoadError what="this payroll run" retryHref={`/payroll/${id}`} />;
  if (!run) notFound();

  // The list page already blocks non-viewers outright; this detail page is
  // reachable directly by URL regardless of whether a link to it was ever
  // shown, so it needs the same gate — RLS alone (payroll_runs_select)
  // would otherwise be the only thing standing between an unauthorized
  // signed-in user and this run's full salary line items.
  if (!canViewPayrollExport(session.grants, run.company_id)) {
    return <AccessNotice title="Payroll">Payroll export is restricted to HR Admin, Finance, CEO, and CTO.</AccessNotice>;
  }

  const [{ data: lines, error: linesError }, { data: employees, error: employeesError }, { data: company, error: companyError }] = await Promise.all([
    supabase
      .from("payroll_export_lines")
      .select("id, employee_id, component_code, amount, currency, label, is_manual, source_reference_type")
      .eq("run_id", id),
    supabase.from("employees").select("id, first_name, last_name").eq("company_id", run.company_id).is("deleted_at", null).order("first_name"),
    supabase.from("companies").select("default_currency").eq("id", run.company_id).single(),
  ]);

  const employeeName = new Map((employees ?? []).map((e) => [e.id, `${e.first_name} ${e.last_name}`]));
  const canManage = canManagePayrollExport(session.grants, run.company_id);
  const isDraft = run.status === "draft";

  type PayrollLine = NonNullable<typeof lines>[number];
  const linesByEmployee = new Map<string, PayrollLine[]>();
  for (const line of lines ?? []) {
    const bucket = linesByEmployee.get(line.employee_id);
    if (bucket) bucket.push(line);
    else linesByEmployee.set(line.employee_id, [line]);
  }
  // Employees with at least one line, ordered by name.
  const employeeIds = [...linesByEmployee.keys()].sort((a, b) =>
    (employeeName.get(a) ?? "").localeCompare(employeeName.get(b) ?? ""),
  );
  const affected = !linesError && isAffectedRun(lines ?? []);
  // A run already sent is history, not a hold: it shows its original sent date and explains the day quantity. Approved-but-unsent affected runs stay held.
  const historical = affected && Boolean(run.sent_at);
  const onHold = affected && !run.sent_at;
  const grandTotal = runTotalText(lines ?? [], historical);

  // Exceptional recovery, this page only: a run marked "submitted" with NO approval history at all (left by a reply lost in the earlier
  // two-request submit) can be sent to its first approver by Finance. Offered only on positive evidence: the signed-in helper (which
  // answers only an active Finance person of this company) must say exactly `false`; an error or anything else offers nothing. The run must
  // carry no authorisation and no sent date. The database rechecks all of it when the button is pressed (submit_payroll_run).
  let needsRouting = false;
  if (canManage && run.status === "submitted" && !run.authorized_by && !run.authorized_at && !run.sent_at && !linesError) {
    const { data: hasStep, error: stepError } = await supabase.rpc("payroll_run_has_approval_step", { p_run_id: run.id });
    needsRouting = !stepError && hasStep === false;
  }

  return (
    <div className="space-y-6">
      <BackLink section="payroll" fallback="/payroll">Back to payroll</BackLink>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">
            Payroll export — {run.period_month}/{run.period_year}
          </h1>
          <p className="text-muted-foreground">
            {run.authorized_at ? `Authorized ${new Date(run.authorized_at).toLocaleString()}` : "Awaiting authorization"}
          </p>
        </div>
        <Badge>{run.status.replace(/_/g, " ")}</Badge>
      </div>

      {onHold ? (
        <Alert>
          <strong>On hold.</strong> {ENCASHMENT_PENDING_NOTE} This run contains leave encashment recorded in days, which is not money. You can review it, but it cannot be submitted, approved or marked as sent until that is settled. Totals below are partial and leave out the days.
        </Alert>
      ) : null}

      {historical ? (
        <Alert>
          <strong>Sent on {new Date(run.sent_at as string).toLocaleDateString()}.</strong> This is sent history. It records leave encashment as a quantity of days, not as money: those days are left out of the totals below, and this page does not show or verify what, if anything, was paid for them. Nothing here needs to be submitted again.
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>
            {linesError ? "Payroll table" : `Payroll table (${employeeIds.length} employee${employeeIds.length === 1 ? "" : "s"}) — net total ${grandTotal}`}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {linesError ? <LoadError what="the payroll lines" retryHref={`/payroll/${id}`} note="No total is shown: it is not zero, the lines could not be read." /> : null}
          {employeesError && !linesError ? <LoadError what="the employee names" retryHref={`/payroll/${id}`} note="The lines and totals below are correct; only the names could not be read." /> : null}
          {!linesError && employeeIds.length === 0 ? <p className="text-center text-sm text-muted-foreground">No lines yet.</p> : null}
          {employeeIds.map((employeeId) => {
            const empLines = linesByEmployee.get(employeeId) ?? [];
            return (
              <div key={employeeId} className="space-y-2 rounded-md border border-border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{employeeName.get(employeeId) ?? (employeesError ? "Name could not load" : "—")}</h3>
                  <span className="text-sm font-medium">
                    Subtotal: {employeeSubtotalText(empLines, historical)}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {empLines.map((l) => (
                    <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-1.5 first:border-0 first:pt-0">
                      <div className="min-w-0">
                        <span className="capitalize">{COMPONENT_LABELS[l.component_code] ?? l.component_code.replace(/_/g, " ")}</span>
                        {l.label ? <span className="ml-2 text-sm text-muted-foreground">— {l.label}</span> : null}
                        {l.is_manual ? (
                          <span className="ml-2 rounded bg-secondary px-1.5 py-0.5 text-os-ui uppercase tracking-wide text-muted-foreground">
                            manual
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-3">
                        {isAutoEncashmentLine(l) ? (
                          <>
                            <span>{encashmentLineText(l.amount, historical, l.is_manual)}</span>
                            {isDraft && canManage ? <span className="text-sm text-muted-foreground">Kept while on hold</span> : null}
                          </>
                        ) : isDraft && canManage ? (
                          <>
                            <EditPayrollLineForm lineId={l.id} runId={run.id} currentAmount={Number(l.amount)} />
                            <DeletePayrollLineButton lineId={l.id} runId={run.id} />
                          </>
                        ) : (
                          <span>
                            {l.currency} {l.amount}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {linesError ? null : (
          <div className="flex justify-end border-t border-border pt-3">
            <span className="text-base font-semibold">Grand total: {grandTotal}</span>
          </div>
          )}
        </CardContent>
      </Card>

      {canManage && isDraft ? (
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle>Add manual line</CardTitle>
          </CardHeader>
          <CardContent>
            {employeesError || companyError ? (
              <LoadError what="the employees and currency" retryHref={`/payroll/${id}`} note="A manual line cannot be added until they load." />
            ) : (
              <AddManualPayrollLineForm
                runId={run.id}
                employees={(employees ?? []).map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}` }))}
                defaultCurrency={company?.default_currency ?? ""}
              />
            )}
          </CardContent>
        </Card>
      ) : null}

      {canManage ? (
        <RunActions runId={run.id} companyId={run.company_id} status={run.status} sentAt={run.sent_at} onHold={onHold} needsRouting={needsRouting} />
      ) : null}
    </div>
  );
}
