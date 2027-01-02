import { momentDateText } from "@/lib/format/business-date";
// Where an APPROVED reimbursement claim stands on payroll, in plain words. The app does not track payment: "sent" means the payroll run
// was marked as sent, which is not proof that the claim was paid.

export interface ClaimPosition { claim_id: string; payroll_position: string; run_id: string | null; period_month: number | null; period_year: number | null; run_status: string | null; sent_at: string | null }

const period = (p: ClaimPosition) => (p.period_month && p.period_year ? `${p.period_month}/${p.period_year}` : "an unknown month");

/** One sentence for an approved claim. `position` undefined means it could not be read: say so, never "nothing to do". */
export function claimPayrollText(position: ClaimPosition | undefined, failed: boolean, timeZone: string = "Asia/Dubai"): string {
  if (failed || !position) return "Approved. Its place on payroll could not be loaded.";
  switch (position.payroll_position) {
    case "not_on_a_run":
      return "Approved. Not on a payroll run yet.";
    case "paid_directly":
      return "Cleared and reimbursed directly. It is not on payroll.";
    case "direct_not_confirmed":
      return "Cleared and held for a direct payment. Payroll does not pick it up.";
    case "reversal_held":
      return "Held: a bank reversal is being checked. Nothing is paid again until it is settled.";
    case "in_final_settlement":
      return "Approved. Included in final settlement, so it is not on payroll. Payment is not tracked in this app.";
    case "settlement_paid":
      return "Finance confirmed it was paid with the final settlement.";
    case "settlement_unconfirmed":
      return "Held: Finance needs to confirm payment. Nothing is paid again meanwhile.";
    case "company_card":
      return "Cleared. Paid by company card, so nothing is owed to you.";
    case "company_bill":
      return "Cleared. Billed to the company, so nothing is owed to you. Paying the supplier is not tracked here.";
    case "advance":
      return "Cleared. Paid from a cash advance, so nothing is owed to you.";
    case "outside_employment":
      return "Cleared, but the date is outside employment, so it is not paid. Finance reopens and returns it.";
    case "on_a_run_not_sent":
      return `Approved. Included in the ${period(position)} payroll run (${(position.run_status ?? "").replace(/_/g, " ") || "status unknown"}, not sent yet).`;
    case "on_a_sent_run":
      return `Approved. On the ${period(position)} payroll run, marked as sent${position.sent_at ? ` on ${momentDateText(position.sent_at, timeZone)}` : ""}. Sent is not proof of payment: Finance confirms payment outside this app.`;
    default:
      return "Approved. Its place on payroll is not known.";
  }
}

export const CLAIM_POSITION_SHORT: Record<string, string> = {
  not_on_a_run: "Not on a run",
  on_a_run_not_sent: "On a run, not sent",
  paid_directly: "Reimbursed directly",
  direct_not_confirmed: "Held for direct payment",
  reversal_held: "Held: bank reversal",
  in_final_settlement: "Included in final settlement",
  settlement_paid: "Paid with the final settlement",
  settlement_unconfirmed: "Finance needs to confirm payment",
  company_card: "Company card",
  company_bill: "Billed to the company",
  advance: "From an advance",
  outside_employment: "Held: date outside employment",
  on_a_sent_run: "On a sent run (not proof of payment)",
};
