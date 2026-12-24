import { describe, expect, it } from "vitest";
import { csvDocument, csvNumber, csvText } from "./csv";

describe("csvText", () => {
  it("neutralises anything a spreadsheet would run as a formula", () => {
    expect(csvText("=HYPERLINK(\"http://example.test\")")).toBe("\"'=HYPERLINK(\"\"http://example.test\"\")\"");
    expect(csvText("+1+1")).toBe("'+1+1");
    expect(csvText("-2+3")).toBe("'-2+3");
    expect(csvText("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvText("\tcmd")).toBe("'\tcmd");
  });
  it("leaves ordinary text alone and quotes commas, quotes and line breaks", () => {
    expect(csvText("Fictional Name")).toBe("Fictional Name");
    expect(csvText("Last, First")).toBe("\"Last, First\"");
    expect(csvText("a\nb")).toBe("\"a\nb\"");
    expect(csvText(null)).toBe("");
    expect(csvText(undefined)).toBe("");
  });
});

describe("csvNumber", () => {
  it("keeps real numbers as numbers, including a negative deduction, and refuses anything else", () => {
    expect(csvNumber(-50)).toBe("-50.00");
    expect(csvNumber("1234.5")).toBe("1234.50");
    expect(csvNumber(3, 0)).toBe("3");
    expect(csvNumber(null)).toBe("");
    expect(csvNumber("=1+1")).toBe("");
    expect(csvNumber(Number.NaN)).toBe("");
  });
});

describe("csvDocument", () => {
  it("joins rows with CRLF", () => {
    expect(csvDocument([["a", "b"], ["1", "2"]])).toBe("a,b\r\n1,2\r\n");
  });
});
