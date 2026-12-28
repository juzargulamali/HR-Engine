import { describe, expect, it } from "vitest";
import { cellText, filtersOf, periodFor, readQuery } from "./model";

describe("report periods and cells", () => {
  it("works out each preset from the company's own today, weeks from Monday", () => {
    const at = "2027-03-03"; // a Wednesday
    expect(periodFor("yesterday", at)).toEqual({ from: "2027-03-02", to: "2027-03-02" });
    expect(periodFor("this_week", at)).toEqual({ from: "2027-03-01", to: "2027-03-07" });
    expect(periodFor("last_week", at)).toEqual({ from: "2027-02-22", to: "2027-02-28" });
    expect(periodFor("last_month", at)).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(periodFor("quarter", at)).toEqual({ from: "2027-01-01", to: "2027-03-31" });
    expect(periodFor("custom", at, "2027-02-02", "2027-02-01")).toBeNull();
  });
  it("never shows an unknown figure as zero", () => {
    expect(cellText({ key: "x", label: "X", type: "money", sum: false }, null)).toBe("Not recorded");
    expect(cellText({ key: "x", label: "X", type: "money", sum: false }, 0)).toBe("0.00");
  });
  it("sends only the filters that narrow", () => {
    expect(filtersOf(readQuery({ report: "leave", company: "all", employment: "former", bogus: "1" }))).toEqual({ employment: "former" });
  });
});
