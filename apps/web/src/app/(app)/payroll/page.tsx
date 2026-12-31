import { buttonVariants } from "@/components/ui/button";
import { RunStepper } from "./[id]/run-stepper";
import { parsePayrollRunState, payrollStageWords, type PayrollRunState } from "@/lib/payroll/run-state";
import { figure } from "@/lib/payroll/breakdown";
import { NetFigures } from "@/components/payroll/net-figures";
import { FiguresToggle, Money } from "@/components/payroll/figures";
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

/** How many of the newest runs show their figures in the list; older ones are read when opened. */
const RUNS_WITH_FIGURES = 6;
const periodWords = (month: number, year: number) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));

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
  // The net per currency of the newest runs, as the database records it (payroll_run_state): the same figures the run itself shows. An answer that cannot be read is said, never shown as zero.
  const figures = new Map<string, PayrollRunState | null>(await Promise.all((runsError ? [] : (runs ?? []).slice(0, RUNS_WITH_FIGURES)).map(async (r) => {
    const { data, error } = await supabase.rpc("payroll_run_state", { p_run_id: r.id });
    return [r.id, error ? null : parsePayrollRunState(data)] as [string, PayrollRunState | null];
  })));
  // A run holding leave encashment in days has a total that leaves those days out: it is marked partial. If that cannot be checked, the list says so.
  const shownIds = [...figures.keys()];
  const { data: heldLines, error: heldError } = shownIds.length === 0 ? { data: [], error: null } : await supabase.from("payroll_export_lines").select("run_id").in("run_id", shownIds).or("component_code.eq.leave_encashment,source_reference_type.eq.leave_ledger");
  const held = new Set((heldLines ?? []).map((l) => l.run_id));
  const latest = runsError ? undefined : (runs ?? [])[0];
  const latestState = latest ? figures.get(latest.id) ?? null : null;

  return (
    <div className="space-y-6">
      <RememberList section="payroll" />
      <div>
        <h1 className="text-2xl font-semibold">Payroll runs: {company.legal_name}</h1>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <CompanyChooser companies={viewable} selectedId={company.id} basePath="/payroll" remember={remember} />
        <FiguresToggle />
      </div>
      {refused ? <CompanyNotice refused shown={company.legal_name} what="its payroll runs" /> : null}

      {latest ? (
        latestState ? (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]" data-testid="latest-run">
            <Card>
              <CardHeader><CardTitle className="text-base">Net on the {periodWords(latest.period_month, latest.period_year)} run</CardTitle></CardHeader>
              <CardContent><NetFigures totals={latestState.totals} affected={held.has(latest.id)} /></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-base">Where it stands: {payrollStageWords(latestState).owner}</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                <RunStepper state={latestState} />
                <p className="font-medium">{payrollStageWords(latestState).next}</p>
                <Link className={buttonVariants({ size: "sm" })} href={`/payroll/${latest.id}`}>Open the run</Link>
              </CardContent>
            </Card>
          </div>
        ) : <LoadError what="the figures of the newest run" retryHref={`/payroll?company=${company.id}`} note="No total is shown: it is not zero, it could not be read. The list below is complete." />
      ) : null}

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
          {heldError ? <p className="mb-2 text-sm text-muted-foreground">Whether any total leaves out leave encashment recorded in days could not be checked. Open a run before relying on its total.</p> : null}
          {runsError ? <LoadError what="the payroll runs" retryHref={`/payroll?company=${company.id}`} /> : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Net by currency</TableHead>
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
                  <TableCell className="tabular-nums" data-testid={`run-net-${r.id}`}>
                    {!figures.has(r.id) ? <span className="text-muted-foreground">Open the run</span> : !figures.get(r.id) ? <span className="text-muted-foreground">Could not load</span> : figures.get(r.id)!.totals.length === 0 ? <span className="text-muted-foreground">No money lines</span> : <><Money>{figures.get(r.id)!.totals.map((t) => `${t.currency} ${figure(t.total)}`).join(" · ")}</Money>{held.has(r.id) ? <span className="text-muted-foreground"> (partial: leave days left out)</span> : null}</>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{momentDateText(r.sent_at, resolveCountryTimeZone(company.country_code))}</TableCell>
                </ClickableRow>
              ))}
              {(runs ?? []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4}>
                    <EmptyState dense title={`No payroll runs yet for ${company.legal_name}.`} />
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          )}
        </CardContent>
      </Card>

      {/* How a run moves: read once, so it follows the figures and the list. */}
        <p className="max-w-3xl text-sm text-muted-foreground">
          HR prepares and submits each run, one Finance person checks and forwards it, and either the CEO or the CTO gives the one final
          approval, whatever the amount. Finance then has the payment made outside the app and marks the run as sent. Once a run is
          approved, a reconciliation file (CSV) can be downloaded from the run. It is for checking, it is not a bank file, and neither the file nor &quot;sent&quot; shows
          that anyone was paid.
        </p>
    </div>
  );
}
