import { createClient } from "@/lib/supabase/server";
import { expenseRpc, money, STAGE_LABEL, waitedDays, type ExpenseDetail, type ExpenseJob } from "@/lib/expenses/data";
import { claimPayrollText, type ClaimPosition } from "@/lib/payroll/claim-position";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { BackLink } from "@/components/workspace/list-memory";
import { DocumentLinkButton } from "../../employees/[id]/document-link-button";
import { ExpenseForm } from "../expense-form";
import { ExpenseActions } from "./expense-actions";
import { DirectPayment } from "./direct-payment";
import { loadDirectClaims } from "@/lib/approvals/simplification";

const BUDGET: Record<string, string> = { within: "within the approved budget", over: "over the approved budget", no_budget: "the project has no budget", not_approved: "the budget is not approved yet", closed: "the project account is settled", overhead: "company overhead", needs_project_rate: "needs a rate into the project's currency" };

export async function ExpenseDetailView({ x, today }: { x: ExpenseDetail; today: string }) {
  const supabase = await createClient();
  const directRead = await loadDirectClaims(supabase);
  const direct = directRead.state === "ok" ? directRead.data.find((c) => c.claim_id === x.claim_id) : undefined;
  const needsJobs = x.can.edit || x.can.send_again || x.can.route_job || x.can.split;
  const [jobsRead, coverRead] = await Promise.all([
    needsJobs ? expenseRpc(supabase, "expense_jobs", { p_query: null, p_on: x.expense_date }) : Promise.resolve({ data: [], error: null }),
    x.can.cover ? expenseRpc(supabase, "expense_cover_candidates", { p_claim: x.claim_id }) : Promise.resolve({ data: [], error: null }),
  ]);
  const jobs = jobsRead.error ? null : ((jobsRead.data ?? []) as ExpenseJob[]);
  let payroll: string | null = null;
  // a cleared expense whose date no longer fits still says where it stands: it may already be on a run or paid
  if (x.stage === "cleared" && (!x.not_owed || x.not_owed === "outside_employment")) {
    const { data, error } = await supabase.rpc("claim_payroll_positions", { p_claim_ids: [x.claim_id] });
    payroll = claimPayrollText(((data ?? []) as ClaimPosition[])[0], Boolean(error));
  }
  const open = !["cleared", "rejected", "withdrawn"].includes(x.stage);
  const returned = x.events.filter((e) => e.action === "returned" || e.action === "rejected").at(-1);
  const rows: [string, React.ReactNode][] = [
    ["Claim reference", x.claim_id], ["Claimant", x.claimant], ["Entered by", x.recorded_by], ["Job", x.job], ["Date of expense", x.expense_date], ["What for", x.purpose],
    ["Paid by", { employee: "The claimant's own money", company_card: "Company card", company_bill: "Company bill", advance: "Cash advance" }[x.paid_by]],
    [x.share ? "Your part" : "Amount", x.amount == null ? null : money(x.currency, x.amount)],
    ["To reimburse", x.payable_amount != null && x.payable_currency !== x.currency ? `${money(x.payable_currency, x.payable_amount)}${x.fx ? ` (rate ${x.fx.rate}, ${x.fx.source}, ${x.fx.date})` : ""}` : null],
    ["Receipt", x.has_receipt ? (x.can_view_receipt ? <DocumentLinkButton key="r" store="expense" documentId={x.claim_id} label="View receipt" /> : `On file, held by Finance: this cost is divided between jobs, so you are shown your part and what it covers.`) : `None. ${x.missing_receipt_reason ?? ""}`],
    ["Finance cover", x.finance_cover ? `${x.finance_cover.name}, until ${x.finance_cover.until}${x.finance_cover.current ? "" : " (no longer applies)"}` : null],
    ["Sent again as", x.linked_from ? <a key="l" className="underline" href={`/reimbursements/${x.linked_from}`}>Open the new expense</a> : null],
    ["Follows", x.linked_claim_id ? <a key="f" className="underline" href={`/reimbursements/${x.linked_claim_id}`}>The rejected expense</a> : null],
    ["Paper original", x.original_received_at ? "Received and checked" : x.original_required ? "Still to be handed in" : null],
    ["Entered late", x.late_days ? `${x.late_days} days after the expense date` : null],
    ["Confirmation recorded", x.confirmed_note],
  ];
  return (
    <div className="space-y-5">
      <BackLink section="reimbursements" fallback="/reimbursements">Back to reimbursements</BackLink>
      <div>
        <h1 className="break-words text-2xl font-semibold">{x.purpose || x.category}{x.amount == null ? "" : ` · ${x.share ? "your part " : ""}${money(x.currency, x.amount)}`}</h1>
        <p className="text-sm" data-testid="expense-status">
          <strong>{STAGE_LABEL[x.stage]}</strong>
          {open && x.step.people.length > 0 ? ` · with ${x.step.people.join(x.step.all ? " and " : " or ")}` : ""}
          {payroll ? ` · ${payroll}` : x.step.next ? ` · ${x.step.next}` : ""}
        </p>
        {open && x.stage !== "draft" ? <p className="text-sm text-muted-foreground">{waitedDays(x.step.since)} days at this step, {waitedDays(x.step.submitted_at)} days in total.</p> : null}
      </div>
      {x.date_problem ? (
        <Alert variant="destructive" data-testid="expense-date-problem">
          {x.date_problem}{" "}
          {x.stage === "cleared" ? "It is not paid from here: Finance reopens and returns it. Anything already paid stays as recorded and needs Finance to look at it."
            : x.stage === "draft" || x.stage === "returned" ? "Change the date, then send it."
            : x.can.resolve ? "Neither the person who paid nor whoever entered it can act, so it cannot be confirmed or corrected. Resolve it below."
            : "It cannot go forward: return or withdraw it so that the date can be corrected."}
        </Alert>
      ) : null}
      {x.step.blocker && open ? <Alert variant="destructive">{x.step.blocker}</Alert> : null}
      {(x.stage === "returned" || x.stage === "rejected") && returned ? <Alert data-testid="expense-reason">{returned.who}: {returned.note}</Alert> : null}

      <Card>
        <CardHeader><CardTitle>Details</CardTitle></CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[12rem_1fr]">
            {rows.filter(([, v]) => v != null && v !== "").map(([k, v]) => (<div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>))}
          </dl>
          {x.share || x.allocations.length > 1 || x.allocations.some((a) => a.budget || a.covers) ? (
            <ul className="mt-3 divide-y divide-border text-sm" data-testid="allocations">
              {x.allocations.map((a) => (
                <li key={a.seq} className="py-1.5">{a.job}: {money(x.currency, a.amount)}{a.project_amount != null ? ` = ${money(a.project_currency!, a.project_amount)}` : ""}{a.budget ? ` · ${BUDGET[a.budget] ?? a.budget}` : ""}{a.verified_by ? ` · verified by ${a.verified_by}` : ""}
                  {a.covers ? <span className="block text-muted-foreground">Covers: {a.covers}{a.allocated_by ? ` (set by ${a.allocated_by} from the receipt)` : ""}</span> : null}</li>
              ))}
            </ul>
          ) : null}
          {x.payments.length > 0 ? <ul className="mt-3 space-y-1 text-sm">{x.payments.map((p) => <li key={p.id}>Reimbursed directly {p.paid_on} to {p.payee}: {money(p.currency, p.amount)}, reference {p.reference}{p.reversed_at ? ` (reversed: ${p.reversal_reason})` : ""} <DocumentLinkButton store="expense-proof" documentId={p.id} label="View proof of payment" /></li>)}</ul> : null}
          {x.evidence.length > 0 ? <ul className="mt-3 space-y-1 text-sm" data-testid="evidence">{x.evidence.map((v) => <li key={v.id}>Later evidence from {v.added_by} on {v.added_at.slice(0, 10)}: {v.note}. {v.resolved_at ? `Finance: ${v.resolution}` : "Waiting for Finance to review; nothing has changed yet."} <DocumentLinkButton store="expense-proof" documentId={v.id} label="View evidence" /></li>)}</ul> : null}
        </CardContent>
      </Card>

      {x.can.edit ? (
        <Card>
          <CardHeader><CardTitle>{x.stage === "returned" ? "Fix and send again" : "Finish and send"}</CardTitle></CardHeader>
          <CardContent>
            <ExpenseForm jobs={jobs} defaultCurrency={x.currency} today={today} initial={{ claimant: x.claimant, delegated: x.claimant !== x.recorded_by, claimId: x.claim_id, version: x.version, kind: x.kind, projectId: x.project_id, jobReference: x.job_reference, expenseDate: x.expense_date,
              amount: Number(x.amount), currency: x.currency, purpose: x.purpose ?? "", category: x.category, paidBy: x.paid_by, missingReceiptReason: x.missing_receipt_reason ?? "", hasReceipt: x.has_receipt }} />
          </CardContent>
        </Card>
      ) : null}

      {x.can.send_again ? (
        <details className="rounded-md border border-border p-3"><summary className="min-h-[24px] cursor-pointer text-sm font-medium">I have new evidence: send it again</summary>
          <p className="my-2 text-sm text-muted-foreground">This starts a new expense linked to this one. The rejection and its reason stay as they are.</p>
          <ExpenseForm jobs={jobs} defaultCurrency={x.currency} today={today} linkedClaimId={x.claim_id} initial={{ claimant: x.claimant, delegated: x.claimant !== x.recorded_by, claimId: null, version: null, kind: x.kind, projectId: x.project_id, jobReference: x.job_reference, expenseDate: x.expense_date,
            amount: Number(x.amount), currency: x.currency, purpose: x.purpose ?? "", category: x.category, paidBy: x.paid_by, missingReceiptReason: "", hasReceipt: false }} />
        </details>
      ) : null}

      <DirectPayment load={directRead} claimId={x.claim_id} today={today} />

      {Object.entries(x.can).some(([k, v]) => v && k !== "send_again") ? (
        <Card><CardHeader><CardTitle>Your actions</CardTitle></CardHeader><CardContent>
          {jobsRead.error ? <Alert variant="destructive">The job list could not be loaded.</Alert> : null}
          <ExpenseActions x={x} bankReversalOnly={direct?.payment_id ?? null} jobs={jobs ?? []} covers={(coverRead.data ?? []) as { user_id: string; name: string }[]} today={today} />
        </CardContent></Card>
      ) : null}

      <details className="rounded-md border border-border p-3">
        <summary className="min-h-[24px] cursor-pointer text-sm font-medium">View progress</summary>
        <ol className="mt-2 space-y-1 text-sm">
          {x.events.map((e, i) => <li key={i} className="break-words">{e.at.slice(0, 16).replace("T", " ")} · {e.who ?? "System"} · {e.action}{e.note ? `: ${e.note}` : ""}</li>)}
        </ol>
      </details>
    </div>
  );
}
