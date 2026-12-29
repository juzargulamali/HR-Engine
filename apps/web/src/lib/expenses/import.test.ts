import { describe, expect, it } from "vitest";
import { buildRows, guessMapping, readAmount, readDate, repeatedInBatch, rowProblem, type Shared } from "./import";

const jobs = [{ project_id: "p1", reference: "P-001", name: "Expo Stand" }, { project_id: "p2", reference: "P-002", name: "Expo Stand" }];
const shared: Shared = { kind: "internal", projectId: "", currency: "AED", category: "", paidBy: "employee", employeeId: "" };

describe("expense import rows", () => {
  it("matches the template's and a differently headed sheet's columns", () => {
    expect(guessMapping(["Date", "Amount", "Currency", "Purpose"])).toMatchObject({ date: 0, amount: 1, currency: 2, purpose: 3 });
    expect(guessMapping(["Invoice Date", "Description", "Total", "Project code"])).toMatchObject({ date: 0, purpose: 1, amount: 2, job: 3 });
  });
  it("never guesses an ambiguous date or amount", () => {
    expect(readDate("03/04/2026", "").problem).toMatch(/two different days/);
    expect(readDate("03/04/2026", "dmy").date).toBe("2026-04-03");
    expect(readDate("25/04/2026", "").date).toBe("2026-04-25");
    expect(readDate("31/02/2026", "dmy").problem).toMatch(/not a real date/);
    expect(readAmount("1,234.50").amount).toBe("1234.5");
    expect(readAmount("1,23").problem).toMatch(/not a clear amount/);
    expect(readAmount("").problem).toMatch(/formula/);
  });
  it("reports an ambiguous job, keeps the row, and applies shared values", () => {
    const map = { date: 0, amount: 1, purpose: 2, job: 3 };
    const [a, b, c] = buildRows([{ source: 2, cells: ["2026-12-01", "10", "Taxi", ""] }, { source: 3, cells: ["2026-12-01", "20", "Foam", "Expo Stand"] }, { source: 4, cells: ["2026-12-01", "30", "Tape", "P-002"] }], map, shared, jobs, [], "", "k");
    expect([a!.kind, a!.currency, a!.problem]).toEqual(["internal", "AED", ""]);
    expect(b!.problem).toMatch(/more than one job/);
    expect([c!.projectId, c!.key]).toEqual(["p2", "k:3"]);
    expect(rowProblem(b!, new Set())).toBe("Choose the job.");
    expect(rowProblem(a!, new Set())).toMatch(/No receipt/);
    expect(rowProblem({ ...a!, receipt: "Taxi.PDF" }, new Set(["taxi.pdf"]))).toBe("");
    expect([...repeatedInBatch([a!, { ...a!, key: "k:9" }])].sort()).toEqual(["k:1", "k:9"]);
  });
});
