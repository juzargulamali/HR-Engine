import { describe, expect, it } from "vitest";
import { formatGrandTotal, formatSubtotal } from "./currency-totals";

type L = { amount: string | number; currency: string };
// The pre-fix page summed every amount and printed the first line's currency: these are the exact strings it produced for single-currency runs.
const legacySubtotal = (ls: L[]) => `${ls[0]?.currency} ${ls.reduce((s, l) => s + Number(l.amount), 0).toFixed(2)}`;
const legacyGrand = (ls: L[]) => ls.reduce((s, l) => s + Number(l.amount), 0).toFixed(2);

describe("payroll run totals by currency", () => {
  const aed: L[] = [{ amount: "5000.00", currency: "AED" }, { amount: "250", currency: "AED" }, { amount: "-100.5", currency: "AED" }];
  it("a single-currency run renders exactly the strings the page produced before", () => {
    expect(formatSubtotal(aed)).toBe(legacySubtotal(aed));
    expect(formatSubtotal(aed)).toBe("AED 5149.50");
    expect(formatGrandTotal(aed)).toBe(legacyGrand(aed));
    expect(formatGrandTotal(aed)).toBe("5149.50");
    expect(formatGrandTotal([])).toBe("0.00");
  });
  it("one employee with two currencies shows separate labelled amounts, never a mixed sum", () => {
    const mixed: L[] = [{ amount: "4000", currency: "AED" }, { amount: "250", currency: "USD" }];
    expect(formatSubtotal(mixed)).toBe("AED 4000.00 + USD 250.00");
    expect(formatGrandTotal(mixed)).toBe("AED 4000.00 + USD 250.00");
    expect(formatGrandTotal(mixed)).not.toContain("4250");
  });
  it("sums per currency across lines and keeps first-seen order", () => {
    const m: L[] = [{ amount: "100", currency: "USD" }, { amount: "4000", currency: "AED" }, { amount: "50", currency: "USD" }];
    expect(formatGrandTotal(m)).toBe("USD 150.00 + AED 4000.00");
  });
});
