import Link from "next/link";
import { money, totalsByCurrency, when, type SettlementClaimRef, type SettlementCorrection, type SettlementPaymentChecks } from "@/lib/hr/settlementStatement";
import { CorrectAnswerForm, ReviewCorrectionForm, SettlementPaymentAnswerForm } from "./settlement-payment-forms";

const WORDS = { paid: "already paid", unpaid: "not paid" } as const;
const CONSEQUENCE = {
  paid: "If verified, the claim stays out of every payment.",
  unpaid: "If verified, the claim is released to be paid once, by payroll or a new settlement version.",
} as const;
const NO_ONE = "No independent Finance person is available. A System Administrator gives the Finance role for this company to another person.";

/** One claim, named so that two of the same amount and date cannot be mistaken: what it was for and its whole reference. */
const claimName = (c: SettlementClaimRef) => `${money(c.amount, c.currency)}, ${c.description ?? "description not available to you"}, claim of ${c.claim_date}`;
const spoken = (c: SettlementClaimRef) => `${claimName(c)}, reference ${c.claim_id}`;

function Claim({ c }: { c: SettlementClaimRef }) {
  return (
    <div>
      <p className="break-words"><span className="font-medium">{claimName(c)}</span> <span className="text-muted-foreground">(version {c.version_no})</span></p>
      <p className="break-all text-muted-foreground">Claim reference {c.claim_id}</p>
      {c.can_view ? (
        // a new tab, so anything half typed here is still here on return
        <Link className="inline-flex min-h-11 items-center text-primary underline sm:min-h-0" href={`/reimbursements/${c.claim_id}`} target="_blank" aria-label={`View claim ${spoken(c)} (opens in a new tab)`}>View claim</Link>
      ) : null}
    </div>
  );
}

/** "Have these reimbursements already been paid?", the answers kept as history, and the exceptional correction of a wrong one. */
export function PaymentChecks({ employeeId, checks, finance }: { employeeId: string; checks: SettlementPaymentChecks; finance: boolean }) {
  const { open, answered, corrections } = checks;
  if (open.length === 0 && answered.length === 0 && corrections.length === 0) return null;
  const waiting = corrections.filter((c) => c.status === "waiting");
  const decided = corrections.filter((c) => c.status !== "waiting");
  return (
    <div className="space-y-3" id="settlement-payment" data-testid="settlement-payment">
      {open.length > 0 ? (
        <div className="space-y-3 rounded-md border border-warning/50 p-3 text-sm">
          <p className="font-medium">Have these reimbursements already been paid?</p>
          <p className="text-muted-foreground">
            An approved version included them and was then reopened, which does not show whether they were paid. {totalsByCurrency(open)} is held from every payment until Finance answers. Payment itself is checked outside OS.
          </p>
          <ul className="space-y-3">
            {open.map((c) => (
              <li key={c.claim_id} className="space-y-2 border-t border-border pt-3" data-testid={`settlement-payment-${c.claim_id}`}>
                <Claim c={c} />
                {c.last_answer === "unsure" ? <p className="text-muted-foreground">{c.last_by} answered unsure on {when(c.last_at)}{c.last_note ? `: ${c.last_note}` : "."}</p> : null}
                {c.can_answer ? (
                  <SettlementPaymentAnswerForm key={`${c.claim_id}-${c.last_at ?? ""}`} employeeId={employeeId} statementId={c.statement_id} claimId={c.claim_id} label={spoken(c)} unpaidBlocked={c.unpaid_blocked} />
                ) : (
                  <p data-testid="settlement-payment-waiting">
                    Finance needs to confirm payment. {c.reopened_by_you && finance ? "You reopened the version, so another Finance person answers. " : ""}
                    {c.finance_names ? `Who can answer: ${c.finance_names}.` : NO_ONE}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {waiting.length > 0 ? (
        <div className="space-y-3 rounded-md border border-warning/50 p-3 text-sm" data-testid="settlement-corrections">
          <p className="font-medium">Corrections to check</p>
          <p className="text-muted-foreground">Payment of these claims is held until a second Finance person verifies or rejects the correction.</p>
          <ul className="space-y-3">
            {waiting.map((c) => (
              <li key={c.correction_id} className="space-y-2 border-t border-border pt-3" data-testid={`settlement-correction-${c.claim_id}`}>
                <Claim c={c} />
                <CorrectionFacts c={c} />
                <p>{CONSEQUENCE[c.proposed]} If rejected, it stays recorded as {WORDS[c.prior_answer]}.</p>
                {c.blockers.length > 0 ? (
                  <div data-testid="settlement-correction-blockers">
                    <p className="font-medium">Records to reconcile first</p>
                    <ul className="list-disc space-y-1 pl-5">{c.blockers.map((b, n) => <li key={n}>{b.record} {b.step}</li>)}</ul>
                  </div>
                ) : null}
                {c.can_review ? (
                  <ReviewCorrectionForm key={`${c.correction_id}-${c.reviews.length}`} employeeId={employeeId} correctionId={c.correction_id} label={spoken(c)} needsReconciliation={c.blockers.length > 0} />
                ) : (
                  <p data-testid="settlement-correction-waiting">
                    Waiting for a Finance person who did not raise it, give the answer being corrected or reopen the version. {c.finance_names ? `Who can check: ${c.finance_names}.` : NO_ONE}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {answered.length > 0 || decided.length > 0 ? (
        <details className="rounded-md border border-border p-3 text-sm" data-testid="settlement-payment-history">
          <summary className="cursor-pointer font-medium">Payment answers ({answered.length})</summary>
          <ul className="mt-2 space-y-3">
            {answered.map((a) => (
              <li key={a.answer_id} className="space-y-1 border-t border-border pt-2" data-testid={`settlement-answer-${a.claim_id}`}>
                <Claim c={a} />
                <p>
                  {a.answer === "paid" ? "Already paid" : "Not paid"}, recorded by {a.by} on {when(a.at)}{a.by_correction ? " after a correction" : ""}{a.in_force ? "" : ". Replaced by a later answer"}{a.note ? `: ${a.note}` : "."}
                </p>
                {a.can_correct ? (
                  <details>
                    <summary className="min-h-11 cursor-pointer text-primary sm:min-h-0">Correct answer</summary>
                    <div className="space-y-2 pt-2">
                      <p>Recorded now: {WORDS[a.answer]}. Proposed: {WORDS[a.answer === "paid" ? "unpaid" : "paid"]}.</p>
                      <p>Only for a mistake. Payment of this claim is held at once, and a different Finance person verifies it. {CONSEQUENCE[a.answer === "paid" ? "unpaid" : "paid"]}</p>
                      <CorrectAnswerForm employeeId={employeeId} answerId={a.answer_id} label={spoken(a)} />
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
            {decided.map((c) => (
              <li key={c.correction_id} className="space-y-1 border-t border-border pt-2" data-testid={`settlement-corrected-${c.claim_id}`}>
                <Claim c={c} />
                <p className="font-medium">Correction {c.status}</p>
                <CorrectionFacts c={c} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function CorrectionFacts({ c }: { c: SettlementCorrection }) {
  return (
    <div className="space-y-1">
      <p>Recorded: {WORDS[c.prior_answer]}{c.answered_by ? ` (${c.answered_by})` : ""}. Proposed: {WORDS[c.proposed]}. Raised by {c.raised_by} on {when(c.raised_at)}.</p>
      <p className="break-words">Why: {c.reason}. Checked: {c.evidence}.</p>
      {c.reviews.map((r, n) => (
        <p key={n} className="break-words text-muted-foreground">
          {r.outcome === "unsure" ? "Kept held" : r.outcome === "verified" ? "Verified" : "Rejected"} by {r.by} on {when(r.at)}: {r.note}{r.reconciliation ? `. Reconciled: ${r.reconciliation}` : ""}
        </p>
      ))}
    </div>
  );
}
