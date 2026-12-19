import Link from "next/link";
import { FileSpreadsheet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { LoadError } from "@/components/workspace/states";
import { formatDate, formatDateTime } from "@/components/sales/format";
import { ActionForm } from "@/components/sales/action-form";
import { createQuotation } from "@/lib/actions/quotations";
import { loadQuotationList, type QuotationListItem } from "@/lib/crm/quotations/data";
import { QUOTATION_STATE_LABEL, quotationState } from "@/lib/crm/quotations/model";
import { crmStageLabel } from "@enginious-hr/domain";
import { RecordEstimateSentButton } from "./estimate-sent-form";
import { Muted, Panel, RestrictedPanel } from "./parts";
import { money } from "./quotations/[proposalId]/money";
import { anyFailed, type OppView } from "./view";

/**
 * "Estimates": priced bills of quantities built in the app. Each one IS a proposal row (its approval and numbering are the existing ones) but never an
 * official quotation: finalising only freezes it. Shown here with its reference and revision. Only the enquiry owner or a founder can start or edit one.
 */
export async function QuotationsPanel({ view }: { view: OppView }) {
  const { detail, opp, canEdit, isOpen } = view;
  if (opp.commercial_visible === false) return <RestrictedPanel title="Estimates" description="Estimates and quotations for this enquiry." />;
  // The list is built from this enquiry's proposal versions and shows which are waiting for approval: either failing is "could not load" (never "No estimate yet").
  if (anyFailed(view, "proposals", "approvals")) return <LoadError what="the estimates" retryHref={`/sales/opportunities/${opp.id}?tab=quotations`} note="Nothing can be started or opened here until the proposal versions load." />;
  let items: QuotationListItem[];
  try {
    items = await loadQuotationList(opp.id, detail.proposals);
  } catch {
    return <LoadError what="the estimates" retryHref={`/sales/opportunities/${opp.id}?tab=quotations`} />;
  }
  const pendingBy = new Set(detail.approvals.filter((a) => a.state === "pending").map((a) => a.proposal_id));
  // Which revisions were explicitly recorded as sent. A failed read is said, never shown as "not sent" (and the action is then not offered, so nothing is recorded twice).
  const sendsFailed = anyFailed(view, "estimateSends");
  const sentBy = new Map(detail.estimateSends.map((s) => [s.proposal_id, s]));
  return (
    <div className="space-y-6">
      <Panel title="Estimates" hint="A priced bill of quantities built in the app. Each estimate is also a proposal version, but never an official quotation. Only the enquiry owner or a founder can start or change one.">
        {/* The three steps and what each one does, always visible: finalising freezes, and recording as sent only records. */}
        <ol className="mb-4 grid gap-2 text-sm sm:grid-cols-3" aria-label="How an estimate goes out">
          <li className="rounded-md border border-border p-3"><p className="font-semibold">1. Create draft</p><p className="mt-0.5 text-muted-foreground">Starts an editable draft with a new reference. Nothing is sent, reserved or promised.</p></li>
          <li className="rounded-md border border-border p-3"><p className="font-semibold">2. Finalise</p><p className="mt-0.5 text-muted-foreground">Makes a frozen copy: a finalised version cannot be edited again (a change needs a new revision). Nothing is sent.</p></li>
          <li className="rounded-md border border-border p-3"><p className="font-semibold">3. Record as sent</p><p className="mt-0.5 text-muted-foreground">After you have sent a finalised estimate to the client yourself, record it as sent here. It records the exact revision and the date: nothing is emailed from here, and the enquiry&apos;s stage does not change.</p></li>
        </ol>
        {sendsFailed ? <p role="alert" className="mb-3 text-sm text-destructive">Could not load which estimates were recorded as sent, so that is not shown and cannot be recorded right now. Reload the page.</p> : null}
        {items.length === 0 ? <Muted>No estimate yet.{canEdit && isOpen ? " Start one below." : ""}</Muted> : (
          <ul className="divide-y divide-border/70">
            {items.map(({ header, proposal, totalGross }) => {
              const state = quotationState(header, proposal.status, pendingBy.has(proposal.id));
              return (
                <li key={proposal.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0">
                  <FileSpreadsheet className="h-4 w-4" aria-hidden />
                  <Link href={`/sales/opportunities/${opp.id}/quotations/${proposal.id}`} className="text-sm font-semibold underline-offset-2 hover:underline">{header.reference} · revision {header.revision}</Link>
                  <Badge variant={state === "issued" ? "success" : state === "superseded" ? "secondary" : "warning"}>{QUOTATION_STATE_LABEL[state]}</Badge>
                  {proposal.status === "sent" || proposal.status === "accepted" ? <Badge variant="outline">{proposal.status === "sent" ? "Recorded as sent" : "Accepted"}</Badge> : null}
                  {sentBy.has(proposal.id) ? <><Badge variant="outline">Sent to client {formatDate(sentBy.get(proposal.id)!.sent_on)}</Badge><span className="text-sm text-muted-foreground" data-testid="estimate-send-record">recorded {formatDateTime(sentBy.get(proposal.id)!.recorded_at)} by {view.ctx.personName(sentBy.get(proposal.id)!.recorded_by)}</span></> : null}
                  <span className="text-sm text-muted-foreground">
                    {header.issue_date ? `finalised ${formatDate(header.issue_date)}` : `updated ${formatDate(header.content_changed_at)}`}{totalGross && header.currency ? ` · ${money(totalGross, header.currency)} incl. VAT` : ""}
                  </span>
                  {/* Only a finalised revision that was not replaced, on an enquiry that is not closed, by the owner or a founder; the database repeats each of these. */}
                  {state !== "issued" && state !== "superseded" && canEdit && isOpen ? <Link href={`/sales/opportunities/${opp.id}/quotations/${proposal.id}`} className="ml-auto text-sm font-medium underline underline-offset-2">Continue the draft, then finalise</Link> : null}
                  {state === "issued" && canEdit && isOpen && detail.estimateSendsInstalled && !sendsFailed && !sentBy.has(proposal.id) ? (
                    <span className="ml-auto">
                      <RecordEstimateSentButton proposalId={proposal.id} opportunityId={opp.id} version={opp.version} label={`${header.reference} · revision ${header.revision}`} issueDate={header.issue_date}
                        stageLabel={crmStageLabel(opp.stage)} />
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      {canEdit && isOpen ? (
        <Panel title="New estimate" description="Step 1. Starts a draft with a new reference and opens it. Everything can stay incomplete until you finalise it.">
          <ActionForm action={createQuotation} submitLabel="Create draft estimate" pendingLabel="Creating…">
            <input type="hidden" name="opportunityId" value={opp.id} />
          </ActionForm>
        </Panel>
      ) : !canEdit && isOpen ? <Muted>Only the owner ({view.ownerName}) or a founder can start or change estimates.</Muted> : null}
    </div>
  );
}
