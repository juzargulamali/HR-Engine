import { describe, expect, it } from "vitest";
import { receiptChoice, SEPARATE, type AdvanceReceipt } from "./advance-receipts";

const r = (claim_id: string, amount: number | null, over: Partial<AdvanceReceipt> = {}): AdvanceReceipt => ({ claim_id, user_id: "u1", claimant: "Fictional", date: "2030-01-01", purpose: "Stand", currency: "AED", amount, eligible: true, ...over });
const line = (amount: number, claim_id = "", payer = "u1") => ({ claim_id, amount, payer });

describe("which receipt is an advance line", () => {
  it("asks, and picks nothing, when receipts of the same payer could be it", () => {
    const c = receiptChoice([r("aaaaaaaa-1", 80), r("bbbbbbbb-2", 80), r("cccccccc-3", 80, { user_id: "u2" })], line(80), []);
    expect(c.needsAnswer).toBe(true);
    expect(c.options.map((o) => o.id)).toEqual(["aaaaaaaa-1", "bbbbbbbb-2"]);
    expect(c.options[0]!.label).toContain("AED 80.00 · ref aaaaaaaa · Stand · 2030-01-01");
    expect(receiptChoice([r("a", 80)], line(80, SEPARATE), []).needsAnswer).toBe(false);
    expect(receiptChoice([r("a", 80)], line(80, "a"), []).needsAnswer).toBe(false);
    // an answer that is not among this payer's receipts is no answer
    expect(receiptChoice([r("a", 80), r("b", 80, { user_id: "u2" })], line(80, "a", "u2"), [])).toMatchObject({ answer: "", needsAnswer: true });
  });
  it("never offers a single receipt to a grouped figure, and counts what other lines already took", () => {
    expect(receiptChoice([r("a", 80), r("b", 80)], line(160), [])).toEqual({ options: [], answer: "", needsAnswer: false, noneCovers: true });
    expect(receiptChoice([r("a", 80)], line(50), [{ claim_id: "a", amount: 50 }]).options).toEqual([]);
    expect(receiptChoice([r("a", 80)], line(30), [{ claim_id: "a", amount: 50 }]).options).toHaveLength(1);
  });
  it("shows a receipt without its rate but does not let it be chosen; a rejected one only where it is already linked", () => {
    const c = receiptChoice([r("a", null)], line(20), []);
    expect([c.needsAnswer, c.options[0]!.disabled, c.options[0]!.label.includes("not recorded yet")]).toEqual([true, true, true]);
    expect(receiptChoice([r("a", 80, { eligible: false })], line(80), []).options).toEqual([]);
    expect(receiptChoice([r("a", 80, { eligible: false })], line(80, "a"), []).options).toHaveLength(1);
  });
  it("uses the currency's own decimals", () => {
    expect(receiptChoice([r("a", 3.003, { currency: "KWD" })], line(3.003), []).options[0]!.label).toContain("KWD 3.003");
  });
});
