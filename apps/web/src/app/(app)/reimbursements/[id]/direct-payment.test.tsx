import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DirectPayment } from "./direct-payment";
import type { DirectClaim } from "@/lib/approvals/simplification";

vi.mock("../../approvals/direct-steps", () => ({ DirectSteps: () => null }));

// The claimant's own card for a claim a final settlement covers. A person who has left cannot sign in, so this is checked here.
describe("the claimant's card for a claim a final settlement covers", () => {
  const card = (settlement: string) => renderToStaticMarkup(<DirectPayment claimId="c1" today="2027-01-02" load={{ state: "ok", data: [{ claim_id: "c1", mine: true, stage: "cleared", can_clear: false, paid: false, held: null, reversal: null, settlement } as unknown as DirectClaim] }} />);
  it.each([
    ["in_final_settlement", "Approved. Included in final settlement, so payroll does not add it."],
    ["settlement_paid", "Finance confirmed it was paid with the final settlement."],
    ["settlement_unconfirmed", "Held: Finance needs to confirm payment."],
  ])("%s", (state, words) => {
    const shown = card(state);
    expect(shown).toContain(words);
    expect(shown).not.toContain("Payroll pays it");
  });
});
