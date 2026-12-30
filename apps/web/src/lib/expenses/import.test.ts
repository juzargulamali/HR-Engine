import { describe, expect, it } from "vitest";
import { addFiles, buildRows, checkSignature, FIELDS, fileFor, guessMapping, nameOfKey, readAmount, readDate, repeatedInBatch, rowProblem, UNRESOLVED, type Shared } from "./import";

const jobs = [{ project_id: "p1", reference: "P-001", name: "Expo Stand" }, { project_id: "p2", reference: "P-002", name: "Expo Stand" }];
const shared: Shared = { kind: "internal", projectId: "", currency: "AED", category: "", paidBy: "employee", employeeId: "" };

describe("expense import rows", () => {
  it("matches the template's and a differently headed sheet's columns", () => {
    expect(guessMapping(["Date", "Amount", "Currency", "Purpose"])).toMatchObject({ date: 0, amount: 1, currency: 2, purpose: 3 });
    expect(guessMapping(["Invoice Date", "Description", "Total", "Project code"])).toMatchObject({ date: 0, purpose: 1, amount: 2, job: 3 });
  });
  it("matches every column of the downloadable template by itself", () => {
    const headers = FIELDS.map(([, label]) => label.replace(/ \(.*/, "")); // as the template route writes them
    expect(guessMapping(headers)).toEqual(Object.fromEntries(FIELDS.map(([field], i) => [field, i])));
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

  it("never fills an unknown person or payment method with a default; blanks take the shared value; the importer's own name is known", () => {
    const map = { date: 0, amount: 1, purpose: 2, person: 3, paidBy: 4 };
    const people = [{ employee_id: "e1", name: "Sam Lee", employee_number: "X-1" }, { employee_id: "e2", name: "Sam Lee", employee_number: "X-2" }];
    const cells = [["", ""], ["Sam Lee", "company card"], ["Nobody Known", "bitcoin"], ["x-2", ""], ["Pat Importer", "advance"]];
    const rows = buildRows(cells.map((c, i) => ({ source: i + 2, cells: ["2026-12-01", "10", "Taxi", ...c] })), map, { ...shared, employeeId: "e1" }, jobs, people, "", "k", { name: "Pat Importer", employee_number: "X-9" });
    expect(rows.map((r) => [r.employeeId, r.paidBy])).toEqual([["e1", "employee"], [UNRESOLVED, "company_card"], [UNRESOLVED, ""], ["e2", "employee"], ["", "advance"]]);
    expect(rows.map((r) => rowProblem({ ...r, reason: "lost" }, new Set()))).toEqual(["", "Choose the person: the sheet says “Sam Lee”.", "Choose the person: the sheet says “Nobody Known”.", "", ""]);
    expect(rowProblem({ ...rows[2]!, employeeId: "e1", reason: "lost" }, new Set())).toBe("Choose who paid: the sheet says “bitcoin”.");
  });
  it("keeps two different files with one name apart until the row says which; the same file chosen again is one file", () => {
    const file = (name: string, size: number) => ({ name, size, lastModified: 1 });
    let files = addFiles(new Map(), [file("Receipt.pdf", 10)]);
    files = addFiles(files, [file("receipt.pdf", 10), file("Receipt.pdf", 20)]);
    expect([files.size, [...files.keys()].map(nameOfKey)]).toEqual([2, ["receipt.pdf", "receipt.pdf"]]);
    const [row] = buildRows([{ source: 2, cells: ["2026-12-01", "10", "Taxi", "receipt.pdf"] }], { date: 0, amount: 1, purpose: 2, receipt: 3 }, shared, jobs, [], "", "k");
    const keys = new Set(files.keys());
    expect(fileFor(row!, keys)).toBe("ambiguous");
    expect(rowProblem(row!, keys)).toMatch(/Two different files/);
    const second = [...keys][1]!;
    expect([fileFor({ ...row!, fileKey: second }, keys), rowProblem({ ...row!, fileKey: second }, keys)]).toEqual([second, ""]);
    expect(rowProblem(row!, new Set(), true)).toBe(""); // already stored on the saved draft
  });
  it("marks a preview out of date when anything its checks used has changed", () => {
    const [a] = buildRows([{ source: 2, cells: ["2026-12-01", "10", "Taxi"] }], { date: 0, amount: 1, purpose: 2 }, shared, jobs, [], "", "k");
    const before = checkSignature([a!]);
    expect(checkSignature([{ ...a!, purpose: "Other words" }])).toBe(before);
    for (const change of [{ date: "2026-12-02" }, { amount: "11" }, { employeeId: "e2" }, { include: false }]) expect(checkSignature([{ ...a!, ...change }])).not.toBe(before);
  });
});
