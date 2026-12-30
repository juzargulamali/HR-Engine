import { formatAmount } from "@/lib/expenses/money";

/** A receipt paid from a cash advance on this project. `amount` is null until its rate into the project's currency is recorded. */
export type AdvanceReceipt = { claim_id: string; user_id: string | null; claimant: string; date: string; purpose: string | null; currency: string; amount: number | null; eligible: boolean };

/** Held in the form only: the person said this line is not one of the receipts. Nothing is sent for it. */
export const SEPARATE = "separate";

/** `answer` is what the control shows and what is sent: "" (not answered), SEPARATE, or a receipt offered to this line's payer. */
export type ReceiptChoice = { options: { id: string; label: string; disabled: boolean }[]; answer: string; needsAnswer: boolean; noneCovers: boolean };

/**
 * The receipts this line could be. Nothing is ever picked for the person. A receipt is offered only to the payer it belongs to and only when what is left
 * of it (after the other lines here that name it) covers the whole line, so one grouped figure can never take a single receipt.
 */
export function receiptChoice(receipts: AdvanceReceipt[], line: { claim_id: string; amount: number; payer: string }, others: { claim_id: string; amount: number }[]): ReceiptChoice {
  const theirs = receipts.filter((r) => r.user_id === line.payer && (r.eligible || r.claim_id === line.claim_id));
  let open = 0;
  const options = theirs.flatMap((r) => {
    const current = r.claim_id === line.claim_id;
    const left = r.amount === null ? null : Number(r.amount) - others.filter((o) => o.claim_id === r.claim_id).reduce((t, o) => t + o.amount, 0);
    if (left === null || left > 0) open++;
    if (!current && left !== null && left + 1e-9 < line.amount) return [];
    const value = r.amount === null ? "rate into the project currency not recorded yet" : `${r.currency} ${formatAmount(r.currency, r.amount)}`;
    return [{ id: r.claim_id, label: `${value} · ref ${r.claim_id.slice(0, 8)} · ${r.purpose ?? "Receipt"} · ${r.date}`, disabled: r.amount === null && !current }];
  });
  const answer = line.claim_id === SEPARATE || options.some((o) => o.id === line.claim_id && !o.disabled) ? line.claim_id : "";
  return { options, answer, needsAnswer: options.length > 0 && answer === "", noneCovers: options.length === 0 && open > 0 };
}
