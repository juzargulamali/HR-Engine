import { describe, expect, it } from "vitest";
import { encashmentLineText, employeeSubtotalText, runTotalText } from "./hold-totals";
import { formatGrandTotal, formatSubtotal } from "./currency-totals";

type L = { amount: string | number; currency: string; component_code: string; source_reference_type?: string | null };
const salary: L = { amount: "6000", currency: "AED", component_code: "basic_salary" };
const enc: L = { amount: "3", currency: "AED", component_code: "leave_encashment", source_reference_type: "leave_ledger" };
const bonus3: L = { amount: "3", currency: "AED", component_code: "bonus" };

describe("run totals with automatic leave encashment", () => {
  it("3 days are shown as days, never as money, and left out of every total", () => {
    expect(encashmentLineText("3.00")).toBe("3 days - amount pending");
    expect(encashmentLineText(1)).toBe("1 day - amount pending");
    expect(employeeSubtotalText([salary, enc])).toBe("AED 6000.00 (partial, leave encashment pending)");
    expect(runTotalText([salary, enc])).toBe("6000.00 (partial, leave encashment pending)");
    expect(runTotalText([salary, enc])).not.toContain("6003");
  });
  it("a run or employee with only encashment shows no total, not zero", () => {
    expect(employeeSubtotalText([enc])).toBe("No monetary amount yet (leave encashment pending)");
    expect(runTotalText([enc])).toBe("not available (leave encashment pending)");
  });
  it("mixed currencies stay separate and are marked partial", () => {
    expect(runTotalText([salary, { amount: "250", currency: "USD", component_code: "bonus" }, enc])).toBe("AED 6000.00 + USD 250.00 (partial, leave encashment pending)");
  });
  it("a genuine monetary line of 3 and unaffected runs render exactly as before", () => {
    const run = [salary, bonus3];
    expect(employeeSubtotalText(run)).toBe(formatSubtotal(run));
    expect(runTotalText(run)).toBe(formatGrandTotal(run));
    expect(runTotalText(run)).toBe("6003.00");
    expect(runTotalText([])).toBe("0.00");
  });
  it("the marker is the stored source: a leave-ledger source is affected even if re-labelled, an edited amount does not clear it", () => {
    expect(runTotalText([salary, { ...enc, component_code: "bonus", amount: "250" }])).toContain("partial");
  });
});

describe("sent history wording", () => {
  const L = [{ amount: "6000", currency: "AED", component_code: "basic_salary" }, { amount: "3", currency: "AED", component_code: "leave_encashment", source_reference_type: "leave_ledger" }];
  it("days stay days, and the totals say they leave the days out without claiming what was paid", () => {
    expect(encashmentLineText("3", true)).toBe("3 days - historical quantity, not an amount");
    expect(employeeSubtotalText(L, true)).toContain("excludes leave encashment days recorded in this run");
    expect(runTotalText(L, true)).toContain("excludes leave encashment days");
    expect(runTotalText([L[1]!], true)).toMatch(/not available/);
    expect(runTotalText(L)).toContain("partial, leave encashment pending");
  });
});

describe("edited quantity", () => {
  it("an edited automatic line shows no number, no currency", () => {
    expect(encashmentLineText("250", false, true)).toBe("quantity unverified (edited after generation) - amount pending");
    expect(encashmentLineText("250", true, true)).toContain("not shown as days or money");
    expect(encashmentLineText("3", false, false)).toBe("3 days - amount pending");
  });
});
