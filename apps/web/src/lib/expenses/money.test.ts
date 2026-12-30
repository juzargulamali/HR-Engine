import { describe, expect, it, vi } from "vitest";
import { cellText } from "@/lib/reports/model";
import { sumMoney, totalsByCurrency } from "./money";

vi.mock("server-only", () => ({}));

describe("currency-aware amounts", () => {
  it("keeps three decimals for a three-decimal currency and keeps currencies apart", () => {
    expect(sumMoney("KWD", [1.001, 2.002])).toBe(3.003);
    expect(totalsByCurrency([{ currency: "KWD", amount: "1.001" }, { currency: "AED", amount: "0.1" }, { currency: "KWD", amount: "2.002" }, { currency: "AED", amount: "0.2" }])).toBe("KWD 3.003 · AED 0.30");
    expect(totalsByCurrency([{ currency: "JPY", amount: "120" }])).toBe("JPY 120");
  });
  it("shows a report figure with its currency's decimals", () => {
    const money = { key: "amount", label: "Amount", type: "money" as const, sum: true };
    expect([cellText(money, 1.001, "KWD"), cellText(money, 90.6, "AED"), cellText(money, 90.6)]).toEqual(["1.001", "90.60", "90.60"]);
  });
});

describe("the Excel report", () => {
  it("formats a three-decimal currency's rows and totals with three decimals and leaves the others at two", async () => {
    const { reportWorkbook } = await import("@/lib/reports/excel");
    const ExcelJS = (await import("exceljs")).default;
    const bytes = await reportWorkbook({ title: "Reimbursements", company: "Fictional", period: "p", generated: "g" }, {
      columns: [{ key: "currency", label: "Currency", type: "text", sum: false }, { key: "amount", label: "Amount", type: "money", sum: true }],
      rows: [{ currency: "KWD", amount: 1.001 }, { currency: "AED", amount: 5 }], total_rows: 2,
      totals: [{ company: "Fictional", currency: "KWD", pending: false, values: { amount: 3.003 } }],
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes as unknown as ArrayBuffer);
    const formats: [unknown, string | undefined][] = [];
    book.worksheets[0]!.eachRow((row) => { const c = row.getCell(2); if (typeof c.value === "number") formats.push([c.value, c.numFmt]); });
    expect(formats).toEqual([[1.001, "#,##0.000"], [5, "#,##0.00"], [3.003, "#,##0.000"]]);
  });
});
