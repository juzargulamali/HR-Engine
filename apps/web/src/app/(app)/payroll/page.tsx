import Link from "next/link";
import { canManagePayrollExport, canViewPayrollExport } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { NewPayrollRunForm } from "./new-payroll-run-form";
import { EmptyState } from "@/components/ui/empty-state";
import { ClickableRow } from "@/components/workspace/clickable-row";
import { RememberList } from "@/components/workspace/list-memory";
import { AccessNotice } from "@/components/os/access-notice";
import { LoadError } from "@/components/workspace/states";

export const metadata = { title: "Payroll" };

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  draft: "outline",
  submitted: "secondary",
  pending_approval: "secondary",
  approved: "default",
  rejected: "destructive",
  cancelled: "outline",
};

export default async function PayrollPage() {
  const session = await getCurrentSession();
  if (!session) return null;

  // A failed role / employee read is not "restricted to HR Admin...": say it could not load, and do not show the no-access notice.
  if (session.loadFailed) return <LoadError what="your account" retryHref="/payroll" />;

  const supabase = await createClient();
  const { data: employee, error: employeeError } = session.employeeId
    ? await supabase.from("employees").select("company_id").eq("id", session.employeeId).single()
    : { data: null, error: null };
  if (employeeError) return <LoadError what="your employee record" retryHref="/payroll" note="Payroll access could not be checked. This is a problem loading the information, not a missing permission." />;

  const canManage = employee ? canManagePayrollExport(session.grants, employee.company_id) : false;
  const canView = employee ? canViewPayrollExport(session.grants, employee.company_id) : false;

  if (!canView) {
    return <AccessNotice title="Payroll">Payroll export is restricted to HR Admin, Finance, CEO, and CTO.</AccessNotice>;
  }

  const { data: runs, error: runsError } = await supabase
    .from("payroll_export_runs")
    .select("id, period_month, period_year, status, sent_at")
    .eq("company_id", employee!.company_id)
    .order("period_year", { ascending: false })
    .order("period_month", { ascending: false });

  return (
    <div className="space-y-6">
      <RememberList section="payroll" />
      <div>
        <h1 className="text-2xl font-semibold">Payroll-variable export</h1>
        <p className="text-muted-foreground">
          Every export requires both Finance review and CEO sign-off before it can be downloaded — no exceptions,
          regardless of amount.
        </p>
      </div>

      {canManage ? (
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle>Start a new export</CardTitle>
          </CardHeader>
          <CardContent>
            <NewPayrollRunForm companyId={employee!.company_id} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Export runs</CardTitle>
        </CardHeader>
        <CardContent>
          {runsError ? <LoadError what="the export runs" retryHref="/payroll" /> : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Sent</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(runs ?? []).map((r) => (
                <ClickableRow key={r.id} href={`/payroll/${r.id}`}>
                  <TableCell>
                    <Link href={`/payroll/${r.id}`} className="hover:underline">
                      {r.period_month}/{r.period_year}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[r.status] ?? "outline"}>{r.status.replace(/_/g, " ")}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{r.sent_at ? new Date(r.sent_at).toLocaleDateString() : "—"}</TableCell>
                </ClickableRow>
              ))}
              {(runs ?? []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={3}>
                    <EmptyState dense title="No export runs yet." />
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
