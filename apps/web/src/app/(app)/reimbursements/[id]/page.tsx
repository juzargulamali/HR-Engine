import { DocumentLinkButton } from "../../employees/[id]/document-link-button";
import { viewerTimeZone } from "@/lib/format/business-date";
import Link from "next/link";
import { claimAmount } from "@/lib/format/claim-amount";
import { notFound } from "next/navigation";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadQueuedRequestIds } from "@/lib/approvals/pending";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AddLineForm } from "./add-line-form";
import { DeleteLineButton } from "./delete-line-button";
import { ClaimActions } from "./claim-actions";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge, statusNextAction } from "@/components/ui/status-badge";
import { claimPayrollText, type ClaimPosition } from "@/lib/payroll/claim-position";
import { BackLink } from "@/components/workspace/list-memory";
import { LoadError } from "@/components/workspace/states";
import { companyToday, expenseRpc, type ExpenseDetail, type ExpenseJob } from "@/lib/expenses/data";
import { ClassifyDraft } from "./classify-draft";
import { ExpenseDetailView } from "./expense-detail";

export const metadata = { title: "Reimbursement" };

export default async function ClaimDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getCurrentSession();
  if (!session) return null;

  const supabase = await createClient();
  // A classified expense has its own page, decided by the database for this reader. An unreadable answer never falls back to the older view.
  const { data: expense, error: expenseError } = await expenseRpc(supabase, "expense_view", { p_claim: id });
  if (expenseError) return <LoadError what="this expense" retryHref={`/reimbursements/${id}`} />;
  if (expense) return <ExpenseDetailView x={expense as ExpenseDetail} today={await companyToday(supabase, session.employeeId)} />;
  const { data: claim, error: claimError } = await supabase
    .from("reimbursement_claims")
    .select("id, employee_id, claim_date, currency, total_amount, status")
    .eq("id", id)
    .maybeSingle();
  // "Not found" is only for a claim that is absent or not visible; a failed read says it could not load.
  if (claimError) return <LoadError what="this claim" retryHref={`/reimbursements/${id}`} />;
  if (!claim) notFound();

  const { data: lines, error: linesError } = await supabase
    .from("reimbursement_claim_lines")
    .select("id, line_no, expense_date, category, amount, description, receipt_file_path")
    .eq("claim_id", id)
    .order("line_no");

  // No receipt address is put in this page (M365AI-07): View asks the server when pressed (see DocumentLinkButton).
  const linesWithReceiptUrl = (lines ?? []).map((line) => ({ ...line, hasReceipt: Boolean(line.receipt_file_path) }));

  const isOwner = claim.employee_id === session.employeeId;
  const isDraft = claim.status === "draft";
  const isCancellable = claim.status === "submitted" || claim.status === "pending_approval";
  // "Awaiting approval." is said only when this claim's waiting approval step was actually read (wording only).
  const queued = isCancellable ? await loadQueuedRequestIds(supabase, "reimbursement_claim", [claim.id]) : null;
  // An approved claim says where it stands on payroll (its own read; a failure is said as such, never "no further action").
  let payrollText: string | null = null;
  if (claim.status === "approved") {
    const { data: pos, error: posError } = await supabase.rpc("claim_payroll_positions", { p_claim_ids: [claim.id] });
    payrollText = claimPayrollText(((pos ?? []) as ClaimPosition[])[0], Boolean(posError), await viewerTimeZone(supabase, claim.employee_id));
  }

  const jobsRead = isOwner && isDraft ? await expenseRpc(supabase, "expense_jobs", { p_query: null }) : { data: [], error: null };

  return (
    <div className="space-y-6">
      <BackLink section="reimbursements" fallback="/reimbursements">Back to reimbursements</BackLink>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">
            Claim — {claim.currency} {claimAmount(claim.total_amount)}
          </h1>
          <p className="text-muted-foreground">{claim.claim_date}</p>
          <p className="break-all text-sm text-muted-foreground">Claim reference {claim.id}</p>
        </div>
        <div className="space-y-0.5 text-right">
          <StatusBadge status={claim.status} />
          <p className="text-sm text-muted-foreground">{payrollText ?? statusNextAction(claim.status, { queued: queued?.has(claim.id) })}</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Expense lines</CardTitle>
        </CardHeader>
        <CardContent>
          {linesError ? <LoadError what="the expense lines" retryHref={`/reimbursements/${id}`} /> : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Receipt</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {linesWithReceiptUrl.map((line) => (
                <TableRow key={line.id}>
                  <TableCell>{line.expense_date}</TableCell>
                  <TableCell className="capitalize">{line.category}</TableCell>
                  <TableCell>{line.amount}</TableCell>
                  <TableCell className="max-w-xs whitespace-normal break-words text-muted-foreground">{line.description ?? "—"}</TableCell>
                  <TableCell>
                    {line.hasReceipt ? (
                      <DocumentLinkButton store="receipt" documentId={line.id} label="View" />
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>{isOwner && isDraft ? <DeleteLineButton lineId={line.id} claimId={claim.id} /> : null}</TableCell>
                </TableRow>
              ))}
              {linesWithReceiptUrl.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6}>
                    <EmptyState dense title="No expense lines yet." />
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          )}
        </CardContent>
      </Card>

      {isOwner && isDraft ? (
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle>Add an expense line</CardTitle>
          </CardHeader>
          <CardContent>
            <AddLineForm claimId={claim.id} />
          </CardContent>
        </Card>
      ) : null}

      {isOwner && isDraft ? <ClassifyDraft claimId={claim.id} jobs={jobsRead.error ? null : ((jobsRead.data ?? []) as ExpenseJob[])} hasExpense={(lines ?? []).length > 0} /> : null}
      {isOwner && isCancellable ? <ClaimActions claimId={claim.id} isDraft={false} isCancellable hasExpense={(lines ?? []).length > 0} /> : null}
    </div>
  );
}
