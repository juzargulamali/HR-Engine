import Link from "next/link";
import { resolveCountryTimeZone } from "@enginious-hr/domain";
import { momentDateText } from "@/lib/format/business-date";
import { canPreparePayrollRun, canViewPayrollExport, hasRole } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { NewPayrollRunForm } from "./new-payroll-run-form";
import { PayReviews, loadPayReviews } from "./pay-reviews";
import { EmptyState } from "@/components/ui/empty-state";
import { ClickableRow } from "@/components/workspace/clickable-row";
import { RememberList } from "@/components/workspace/list-memory";
import { AccessNotice } from "@/components/os/access-notice";
import { LoadError } from "@/components/workspace/states";
import { CompanyChooser, CompanyNotice } from "@/components/workspace/company-chooser";
import { resolveWorkCompany } from "@/lib/company/work-company-server";
import { redirect } from "next/navigation";

export const metadata = { title: "Payroll" };

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  draft: "outline",
  submitted: "secondary",
  pending_approval: "secondary",
  approved: "default",
  rejected: "destructive",
  cancelled: "outline",
};

/** Who has the run, in the words of the route: HR prepares, Finance checks, the CEO or CTO approves. */
const STATUS_WORDS: Record<string, string> = {
  draft: "draft (with HR)",
  submitted: "with Finance",
  pending_approval: "with the CEO or CTO",
  approved: "approved",
  rejected: "returned",
};

export default async function PayrollPage({ searchParams }: { searchParams?: Promise<{ company?: string }> } = {}) {
  const session = await getCurrentSession();
  if (!session) return null;

  // A failed role / employee read is not "restricted to HR Admin...": say it could not load, and do not show the no-access notice.
  if (session.loadFailed) return <LoadError what="your account" retryHref="/payroll" />;

  const supabase = await createClient();
  // The companies come from the person's ROLES, not from their own employee record: a Finance or HR person covering several companies
  // works in each of them, one at a time, and a role holder with no employee record works within the companies they were granted.
  const { data: companies, error: companiesError } = await supabase.from("companies").select("id, legal_name, country_code");
  if (companiesError) return <LoadError what="the companies" retryHref="/payroll" note="Payroll access could not be checked. This is a problem loading the information, not a missing permission." />;

  const viewable = (companies ?? []).filter((c) => canViewPayrollExport(session.grants, c.id));
  if (viewable.length === 0) {
    return <AccessNotice title="Payroll">You do not have access to payroll. Payroll export is restricted to HR Admin, Finance, CEO, and CTO of a company.</AccessNotice>;
  }
  const requested = (await searchParams)?.company;
  const { company, refused, remember } = await resolveWorkCompany(supabase, session, viewable, requested);
  // The company is written into the address, so this page (and a form left open on it) stays on it whatever is chosen in another tab.
  if (company && !requested && viewable.length > 1) redirect(`/payroll?company=${company.id}`);
  if (!company) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold">Payroll runs</h1>
        <CompanyChooser companies={viewable} selectedId={null} basePath="/payroll" remember={remember} />
        <CompanyNotice refused={refused} shown={null} what="its payroll runs" />
      </div>
    );
  }
  // An HR Admin of the company starts a run (payroll roles, row 96 B10); Finance checks it, the CEO or CTO approves it.
  const canPrepare = canPreparePayrollRun(session.grants, company.id);

  // One company only: the list is filtered by the chosen company as well as by the row policies.
  const { data: runs, error: runsError } = await supabase
    .from("payroll_export_runs")
    .select("id, period_month, period_year, status, sent_at")
    .eq("company_id", company.id)
    .order("period_year", { ascending: false })
    .order("period_month", { ascending: false });

  const payReviews = await loadPayReviews(supabase, company.id);

  return (
    <div className="space-y-6">
      <RememberList section="payroll" />
      <div>
        <h1 className="text-2xl font-semibold">Payroll runs: {company.legal_name}</h1>
        <p className="max-w-3xl text-muted-foreground">
          HR prepares and submits each run, one Finance person checks and forwards it, and either the CEO or the CTO gives the one final
          approval, whatever the amount. Finance then has the payment made outside the app and marks the run as sent. Once a run is
          approved, a reconciliation file (CSV) can be downloaded from the run. It is for checking, it is not a bank file, and neither the file nor &quot;sent&quot; shows
          that anyone was paid.
        </p>
      </div>

      <CompanyChooser companies={viewable} selectedId={company.id} basePath="/payroll" remember={remember} />
      {refused ? <CompanyNotice refused shown={company.legal_name} what="its payroll runs" /> : null}

      {canPrepare ? (
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle>Start a new run for {company.legal_name}</CardTitle>
          </CardHeader>
          <CardContent>
            <NewPayrollRunForm key={company.id} companyId={company.id} />
          </CardContent>
        </Card>
      ) : null}

      <PayReviews rows={payReviews} companyId={company.id} canRecord={hasRole(session.grants, "finance", { companyId: company.id })} />

      {!canPrepare ? (
        <p className="max-w-3xl text-sm text-muted-foreground" data-testid="who-starts">A run is started by an HR Admin of {company.legal_name}. Runs waiting for your check or approval are also listed in Approvals.</p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Runs</CardTitle>
        </CardHeader>
        <CardContent>
          {runsError ? <LoadError what="the payroll runs" retryHref={`/payroll?company=${company.id}`} /> : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Marked as sent</TableHead>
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
                    <Badge variant={STATUS_VARIANT[r.status] ?? "outline"}>{STATUS_WORDS[r.status] ?? r.status.replace(/_/g, " ")}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{momentDateText(r.sent_at, resolveCountryTimeZone(company.country_code))}</TableCell>
                </ClickableRow>
              ))}
              {(runs ?? []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={3}>
                    <EmptyState dense title={`No payroll runs yet for ${company.legal_name}.`} />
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
