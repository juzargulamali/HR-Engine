import { describe, expect, it } from "vitest";
import { reconciledBreakdown } from "./breakdown";
import { maskFigures } from "./mask-figures";

const line = (amount: string, currency: string, component_code: string) => ({ amount, currency, component_code });
const label = (l: { component_code: string }) => l.component_code;

describe("payroll breakdown", () => {
  const lines = [line("4000.10", "AED", "basic_salary"), line("500.20", "AED", "other_allowance"), line("-100", "AED", "deduction"), line("250", "USD", "reimbursement"), line("3", "AED", "leave_encashment")];
  it("is given per currency only when it matches the recorded totals to the cent, leaving out days", () => {
    const out = reconciledBreakdown(lines, [{ currency: "AED", total: 4400.3 }, { currency: "USD", total: 250 }], label);
    expect(out?.map((b) => [b.currency, b.parts.map((p) => p.total)])).toEqual([["AED", [4000.1, 500.2, -100]], ["USD", [250]]]);
  });
  it("is withheld when a total differs or a currency is missing", () => {
    expect(reconciledBreakdown(lines, [{ currency: "AED", total: 4400.31 }, { currency: "USD", total: 250 }], label)).toBeNull();
    expect(reconciledBreakdown(lines, [{ currency: "AED", total: 4400.3 }], label)).toBeNull();
  });
});

describe("hidden figures", () => {
  it("replaces amounts and keeps dates, counts and words", () => {
    expect(maskFigures("AED 4,000.00 (2 people, 3 lines)")).toBe("AED hidden (2 people, 3 lines)");
    expect(maskFigures("Subtotal AED 6000 + USD -250.5 from 2026-12-01")).toBe("Subtotal AED hidden + USD hidden from 2026-12-01");
    expect(maskFigures("4000.00")).toBe("hidden");
    expect(maskFigures("Monthly pay: AED 4000.00, other allowance AED 500.00 (from 2026-01-01)")).toBe("Monthly pay: AED hidden, other allowance AED hidden (from 2026-01-01)");
  });
});
