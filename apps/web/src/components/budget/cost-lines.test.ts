import { describe, expect, it } from "vitest";
import { costLines, costTotals, type Cost } from "./cost-lines";

const part = (claim_id: string, currency: string, amount: number, counted = 0): Cost => ({ claim_id, claimant: "Fictional", purpose: null, date: "2030-01-01", currency, amount, counted, state: "pending", budget: "within" });

describe("employee expenses on a project", () => {
  it("takes the linked amount off once across parts and keeps currencies and their decimals apart", () => {
    const lines = costLines([part("a", "KWD", 1.001, 1.5), part("a", "KWD", 2.002, 1.5), part("b", "USD", 9)]);
    expect(lines.map((l) => [l.currency, l.amount, l.counted])).toEqual([["KWD", 3.003, 1.5], ["USD", 9, 0]]);
    expect(costTotals(lines)).toEqual([{ state: "in_final_expenses", currency: "KWD", value: 1.5 }, { state: "pending", currency: "KWD", value: 1.503 }, { state: "pending", currency: "USD", value: 9 }]);
  });
});
