import { LoadError } from "@/components/workspace/states";
import { viewerTimeZone } from "@/lib/format/business-date";
import { claimAmount } from "@/lib/format/claim-amount";
import Link from "next/link";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadQueuedRequestIds } from "@/lib/approvals/pending";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ExpenseForm } from "./expense-form";
import { UnusedUploads, type UnusedUpload } from "./unused-uploads";
import { ExpenseCards } from "./expense-table";
import { companyToday, expenseRpc, loadExpenseList, type Colleague, type ExpenseJob } from "@/lib/expenses/data";
import { DeleteDraftClaimButton } from "./delete-draft-claim-button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge, statusNextAction } from "@/components/ui/status-badge";
import { ClickableRow } from "@/components/workspace/clickable-row";
import { RememberList } from "@/components/workspace/list-memory";
import { canManagePayrollExport } from "@enginious-hr/domain";
import { CompanyChooser, pickCompany } from "@/components/workspace/company-chooser";
import { CLAIM_POSITION_SHORT, claimPayrollText, type ClaimPosition } from "@/lib/payroll/claim-position";

export const metadata = { title: "Reimbursements" };

export default async function ReimbursementsPage({ searchParams }: { searchParams?: Promise<{ company?: string; project?: string }> } = {}) {
  const session = await getCurrentSession();
  if (!session) return null;

  // A failed role / employee read is not "no employee record": say it could not load.
  if (session.loadFailed) return <LoadError what="your account" />;

  const supabase = await createClient();

  // Finance: the approved claims of ONE company it holds the Finance role for (the claims read policy already allows this; nothing is
  // widened). Whether a person is Finance somewhere is read from their roles, so it works with or without an employee record.
  const financeSomewhere = session.grants.some((g) => g.role === "finance");
  let financeCompanies: { id: string; legal_name: string }[] = [];
  let financeFailed = false;
  if (financeSomewhere) {
    const { data: companies, error: companiesError } = await supabase.from("companies").select("id, legal_name");
    if (companiesError) financeFailed = true;
    else financeCompanies = (companies ?? []).filter((c) => canManagePayrollExport(session.grants, c.id));
  }
  const params = await searchParams;
  const financeCompany = pickCompany(financeCompanies, params?.company);
  type FinanceClaim = { id: string; employee_id: string; claim_date: string; currency: string; total_amount: number | string; status: string };
  let financeClaims: FinanceClaim[] = [];
  const financeNames = new Map<string, string>();
  if (financeCompany) {
    const { data: people, error: peopleError } = await supabase.from("employees").select("id, first_name, last_name").eq("company_id", financeCompany.id);
    if (peopleError) financeFailed = true;
    else {
      for (const e of people ?? []) financeNames.set(e.id, `${e.first_name} ${e.last_name}`);
      const ids = (people ?? []).map((e) => e.id);
      if (ids.length > 0) {
        const { data: approved, error: approvedError } = await supabase.from("reimbursement_claims").select("id, employee_id, claim_date, currency, total_amount, status").eq("status", "approved").in("employee_id", ids).order("claim_date", { ascending: false });
        if (approvedError) financeFailed = true;
        else financeClaims = (approved ?? []) as FinanceClaim[];
      }
    }
  }

  if (!session.employeeId && !financeSomewhere) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>My Reimbursements</CardTitle>
        </CardHeader>
        <CardContent className="text-muted-foreground">
          No employee record is linked to your account yet — nothing to show here.
        </CardContent>
      </Card>
    );
  }

  const [{ data: claims, error: claimsError }, { data: employee, error: employeeError }] = session.employeeId
    ? await Promise.all([
        supabase
          .from("reimbursement_claims")
          .select("id, claim_date, currency, total_amount, status")
          .eq("employee_id", session.employeeId)
          .order("claim_date", { ascending: false }),
        supabase.from("employees").select("company_id").eq("id", session.employeeId).single(),
      ])
    : [{ data: [] as { id: string; claim_date: string; currency: string; total_amount: number | string; status: string }[], error: null }, { data: null, error: null }];

  // Where each approved claim stands on payroll (own claims and the Finance list in one read). A failed read is said as such.
  const approvedIds = [...new Set([...(claims ?? []).filter((c) => c.status === "approved").map((c) => c.id), ...financeClaims.map((c) => c.id)])];
  const ownZone = await viewerTimeZone(supabase, session.employeeId);
  const positions = new Map<string, ClaimPosition>();
  let positionsFailed = false;
  if (approvedIds.length > 0) {
    const { data: pos, error: posError } = await supabase.rpc("claim_payroll_positions", { p_claim_ids: approvedIds });
    if (posError) positionsFailed = true;
    else for (const p of (pos ?? []) as ClaimPosition[]) positions.set(p.claim_id, p);
  }

  // "Awaiting approval." is said only for a claim whose waiting approval step was actually read (wording only).
  const queued = await loadQueuedRequestIds(supabase, "reimbursement_claim", (claims ?? []).filter((c) => c.status === "submitted" || c.status === "pending_approval").map((c) => c.id));

  // The currency comes from the company; when it cannot be read the form is not shown with a made-up "AED".
  let defaultCurrency: string | null = "AED";
  let currencyFailed = !!employeeError;
  if (employee) {
    const { data: company, error: companyError } = await supabase.from("companies").select("default_currency").eq("id", employee.company_id).single();
    if (companyError) currencyFailed = true;
    else if (company) defaultCurrency = company.default_currency;
  }
  if (currencyFailed) defaultCurrency = null;

  // Classified expenses (own and entered for others) with what waits for this person; a failed read says so.
  const [expenses, waiting, jobsRead, colleagueRead, unusedRead, othersRead] = await Promise.all([
    loadExpenseList(supabase, "expense_list"),
    loadExpenseList(supabase, "expense_my_queue"),
    expenseRpc(supabase, "expense_jobs", { p_query: null }),
    expenseRpc(supabase, "expense_colleagues", { p_query: null }),
    expenseRpc(supabase, "expense_unused_uploads"),
    expenseRpc(supabase, "expense_can_enter_for_others"),
  ]);
  const jobs = jobsRead.error ? null : ((jobsRead.data ?? []) as ExpenseJob[]);
  const colleagues = (colleagueRead.data ?? []) as Colleague[];
  const projectId = jobs?.some((j) => j.project_id === params?.project) ? params!.project! : null;
  const today = session.employeeId ? await companyToday(supabase, session.employeeId) : "";
  const classified = new Set((expenses ?? []).map((x) => x.claim_id));
  const olderClaims = (claims ?? []).filter((c) => !classified.has(c.id));

  return (
    <div className="space-y-6">
      <RememberList section="reimbursements" />
      <div>
        <h1 className="text-2xl font-semibold">{session.employeeId ? "My Reimbursements" : "Reimbursements"}</h1>
        <p className="text-muted-foreground">{session.employeeId ? "Submit an expense claim, track its approval and see where it stands on payroll." : "Approved claims for the companies you cover as Finance."}</p>
      </div>

      {waiting === null ? <LoadError what="what is waiting for you" retryHref="/reimbursements" /> : waiting.length > 0 ? (
        <Card data-testid="expenses-waiting">
          <CardHeader><CardTitle>Waiting for you ({waiting.length})</CardTitle></CardHeader>
          <CardContent><ExpenseCards rows={waiting} showClaimant /></CardContent>
        </Card>
      ) : null}

      {session.employeeId ? (<>
      <Card className="max-w-2xl" id="add">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>Add expense</CardTitle>
          <Link href="/reimbursements/import" className="inline-flex min-h-[40px] items-center text-sm text-accent hover:underline">Several receipts or a spreadsheet</Link>
        </CardHeader>
        <CardContent>
          {defaultCurrency === null ? <LoadError what="your company's currency" retryHref="/reimbursements" note="This is a problem loading the information, so the form is not shown with a guessed currency." />
            : <ExpenseForm jobs={jobs} colleagues={colleagues} canFindOthers={othersRead.data === true} defaultCurrency={defaultCurrency} today={today} projectId={projectId} />}
          {unusedRead.error ? <LoadError what="your unused uploads" retryHref="/reimbursements" /> : <UnusedUploads files={(unusedRead.data ?? []) as UnusedUpload[]} timeZone={ownZone} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>My expenses</CardTitle></CardHeader>
        <CardContent>
          {expenses === null ? <LoadError what="your expenses" retryHref="/reimbursements" note="This is a problem loading the information, not an empty list. Do not enter an expense twice until it loads." />
            : expenses.length === 0 ? <EmptyState dense title="No expenses yet." /> : <ExpenseCards rows={expenses} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Earlier claims</CardTitle>
        </CardHeader>
        <CardContent>
          {claimsError ? <LoadError what="your claims" retryHref="/reimbursements" note="This is a problem loading the information, not an empty list. Do not start a duplicate claim until it loads." /> : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead className="md:text-right">Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {olderClaims.map((c) => (
                <ClickableRow key={c.id} href={`/reimbursements/${c.id}`}>
                  <TableCell>{c.claim_date}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums md:text-right">
                    <Link href={`/reimbursements/${c.id}`} className="hover:underline in-[.os-signature]:pointer-coarse:inline-flex in-[.os-signature]:pointer-coarse:items-center in-[.os-signature]:pointer-coarse:min-h-[40px]">
                      {c.currency} {claimAmount(c.total_amount)}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div className="space-y-0.5">
                      <StatusBadge status={c.status} />
                      <p className="text-sm text-muted-foreground">{c.status === "approved" ? claimPayrollText(positions.get(c.id), positionsFailed, ownZone) : statusNextAction(c.status, { queued: queued?.has(c.id) })}</p>
                    </div>
                  </TableCell>
                  <TableCell>{c.status === "draft" ? <DeleteDraftClaimButton claimId={c.id} /> : null}</TableCell>
                </ClickableRow>
              ))}
              {olderClaims.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4}>
                    <EmptyState dense title="No earlier claims." />
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          )}
        </CardContent>
      </Card>
      </>) : null}

      {financeSomewhere ? (
        <Card data-testid="finance-approved-claims">
          <CardHeader>
            <CardTitle>Approved claims{financeCompany ? `: ${financeCompany.legal_name}` : ""}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="max-w-3xl text-sm text-muted-foreground">
              For Finance. Each approved claim of this company and where it stands on payroll. A claim goes onto one payroll run only.
              &quot;Sent&quot; means the run was marked as sent; it is not proof of payment, and this app does not record payments.
            </p>
            {financeCompany ? <CompanyChooser companies={financeCompanies} selectedId={financeCompany.id} basePath="/reimbursements" /> : null}
            {financeFailed ? <LoadError what="the approved claims" retryHref="/reimbursements" note="This is a problem loading the information, not an empty list." /> : !financeCompany ? (
              <p className="text-sm text-muted-foreground">You do not hold the Finance role for a company, so there are no approved claims to show here.</p>
            ) : (
              <Table stack>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead className="md:text-right">Amount</TableHead>
                    <TableHead>On payroll</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {financeClaims.map((c) => {
                    const pos = positions.get(c.id);
                    return (
                      <TableRow key={c.id}>
                        <TableCell className="min-w-0 break-words">{financeNames.get(c.employee_id) ?? "Name could not load"}</TableCell>
                        <TableCell>{c.claim_date}</TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums md:text-right">
                          <Link href={`/reimbursements/${c.id}`} className="hover:underline">{c.currency} {claimAmount(c.total_amount)}</Link>
                        </TableCell>
                        <TableCell>
                          {positionsFailed || !pos ? "Could not be loaded" : (
                            <>
                              {CLAIM_POSITION_SHORT[pos.payroll_position] ?? "Not known"}
                              {pos.run_id ? <>{" · "}<Link href={`/payroll/${pos.run_id}`} className="text-accent hover:underline">{pos.period_month}/{pos.period_year} run</Link></> : null}
                            </>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {financeClaims.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4}>
                        <EmptyState dense title={`No approved claims for ${financeCompany.legal_name}.`} />
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
