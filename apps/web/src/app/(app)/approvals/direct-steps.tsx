import { money } from "@/lib/expenses/data";
import type { DirectClaim } from "@/lib/approvals/simplification";
import { dateText } from "@/lib/projects/format";
import { DocumentLinkButton } from "../employees/[id]/document-link-button";
import { DirectProofForm, ReversalForm } from "../reimbursements/[id]/direct-proof-form";
import { ClearAsManager, ConfirmDirect, ReconcileDirect, ReleaseDirect, RepayReversal, ReserveDirect, ReviewReversal, UnsureDirect } from "./simplification-controls";

const WHY: Record<NonNullable<DirectClaim["reconcile_reason"]>, string> = {
  approver_unavailable: "The approving manager can no longer confirm it.",
  claim_changed: "The expense changed after it was approved.",
  claimant_authority: "The claimant's Finance access has changed.",
  unsure: "The claimant is not sure it was paid.",
  approver_overdue: "The approving manager has not confirmed it for 4 working days.",
};
const Fold = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <details><summary className="min-h-11 cursor-pointer content-center sm:min-h-6">{label}</summary><div className="pt-2">{children}</div></details>
);
const NOBODY = "Nobody independent has Finance access in this company. A System Administrator gives it to another person in People & Access; it stays held until then.";

/**
 * One payment, the same on Approvals and on the claim page: the exact payee, amount, date, reference and proof, then only what this person
 * can do now. Nothing here decides who may act: the database says, and checks again on every press.
 */
export function DirectSteps({ c, today }: { c: DirectClaim; today: string }) {
  const amount = money(c.currency, c.amount);
  const facts = `${amount} to ${c.claimant_name}${c.paid_on ? `, paid ${dateText(c.paid_on)}` : ""}${c.reference ? `, reference ${c.reference}` : ""}`;
  const reversal = c.reversal;
  return (
    <div className="space-y-2">
      {c.held === "proof_recorded" || (c.paid && c.reference) ? <p className="font-medium">{facts}</p> : null}
      {c.proof_id ? <p><DocumentLinkButton store="expense-proof" documentId={c.proof_id} label="Open the payment proof" /></p> : null}
      {c.unsure ? <p>The claimant reported that it may not have been paid. It stays held.</p> : null}

      {c.can_clear ? <ClearAsManager claimId={c.claim_id} version={c.version} /> : null}
      {c.can_reserve ? <ReserveDirect claimId={c.claim_id} /> : null}
      {c.unsure && c.can_proof && c.held === "reserved" ? <p>If the bank shows it was sent, attach that evidence. It stays held until independent Finance checks it.</p> : null}
      {c.can_proof ? (c.held === "reserved"
        ? <DirectProofForm claimId={c.claim_id} today={today} replaces={null} />
        : <Fold label="Replace the proof"><DirectProofForm claimId={c.claim_id} today={today} replaces={c.proof_id} /></Fold>) : null}
      {c.can_confirm && c.proof_id ? <ConfirmDirect claimId={c.claim_id} proofId={c.proof_id} question={`Confirm that ${facts}? Open the proof first.`} /> : null}
      {c.can_release ? <Fold label="I sent nothing"><ReleaseDirect claimId={c.claim_id} /></Fold> : null}
      {c.can_unsure ? <Fold label="The transfer failed, was cancelled, or I'm not sure"><UnsureDirect claimId={c.claim_id} /></Fold> : null}
      {c.can_reconcile && c.reconcile_reason ? (<>
        <p>{WHY[c.reconcile_reason]}</p>
        <p>Reserved for {amount} to {c.claimant_name}.{c.held === "reserved" ? " If the bank shows it was paid, attach that evidence first, then record it. Do not mark it unpaid." : ""}</p>
        {c.can_evidence ? <Fold label={c.held === "reserved" ? "Attach bank evidence" : "Replace the evidence"}><DirectProofForm claimId={c.claim_id} today={today} replaces={c.held === "reserved" ? null : c.proof_id} independent /></Fold> : null}
        <ReconcileDirect claimId={c.claim_id} proofId={c.proof_id} hasProof={c.held === "proof_recorded"} />
      </>) : null}
      {c.held && !c.can_reconcile && !c.can_confirm && (c.reconcile_reason || c.mine) ? (
        <p className="text-muted-foreground">{c.reconcile_reason ? `${WHY[c.reconcile_reason]} Finance settles it: ${c.finance_names ?? NOBODY}` : c.finance_names ? `If ${c.approver_name ?? "the approver"} cannot confirm within 4 working days, Finance settles it: ${c.finance_names}.` : NOBODY}</p>
      ) : null}

      {reversal ? (
        <div className="space-y-2 rounded-md border p-3" data-testid="reversal">
          <p className="font-medium">Bank reversal: {money(c.currency, reversal.amount)} of {amount} on {dateText(reversal.reversed_on)}</p>
          <p className="text-muted-foreground">Reported by {reversal.prepared_by ?? "Finance"}: {reversal.reason}</p>
          <p><DocumentLinkButton store="expense-proof" documentId={reversal.id} label="Open the bank evidence" /></p>
          <p>{reversal.status === "confirmed" ? "Confirmed. Nothing is paid until Finance chooses how." : reversal.status === "held_for_review" ? "Held for manual review. The amount is not paid again." : "Waiting for a second Finance check. The amount is not paid again."}</p>
          {c.can_review_reversal ? <ReviewReversal reversalId={reversal.id} partial={reversal.partial} /> : null}
          {c.can_route ? <RepayReversal reversalId={reversal.id} direct={c.can_route_direct} /> : null}
          {!c.can_review_reversal && !c.can_route ? <p className="text-muted-foreground">Finance who can act: {c.finance_names ?? NOBODY}</p> : null}
        </div>
      ) : null}
      {c.can_report_reversal && c.payment_id ? <Fold label="The bank reversed this payment"><ReversalForm claimId={c.claim_id} paymentId={c.payment_id} amount={c.amount} currency={c.currency} today={today} /></Fold> : null}
    </div>
  );
}
