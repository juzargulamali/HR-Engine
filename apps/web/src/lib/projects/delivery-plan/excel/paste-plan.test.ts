import { describe, expect, it } from "vitest";
import type { DpItem, DpLine, DpSection } from "../model";
import { validateEntryCell } from "../entry-rules";
import { PASTE_ADD_LIMIT, planPaste, type PasteInput } from "./paste-plan";

/** Everything here is fictional. */
const line = (key: string, section: DpSection, description: string, released = false): DpLine => ({
  id: `id-${key}`, key, section, description, qty: null, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: null, released_at: released ? "2027-01-01T00:00:00Z" : null, version: 1, task: null, equipment: null,
});
const item = (lines: DpLine[]): Pick<DpItem, "lines"> => ({ lines });
const PEOPLE = [{ id: "u-ada", name: "Ada Fixture" }, { id: "u-ben", name: "Ben Sample" }];
const base = (over: Partial<PasteInput> = {}): PasteInput => ({
  text: "", order: ["description", "qty"], firstRowIsHeader: null, defaultSection: "hardware", item: item([]), plan: { can_manage: true, my_sections: [] }, people: PEOPLE, ...over,
});

describe("paste planner: columns", () => {
  it("maps by the header row when there is one, whatever the order", () => {
    const p = planPaste(base({ text: "Quantity\tRequirement\tNotes\n4\tBatak unit\tspare\n" }));
    expect(p.headerRow).toBe(true);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ status: "add", row: 2, payload: { description: "Batak unit", qty: 4, notes: "spare" } });
  });
  it("uses the chosen column order when there is no header, and the first row is then data", () => {
    const p = planPaste(base({ text: "Batak unit\t4\nFlight case\t", order: ["description", "qty"] }));
    expect(p.headerRow).toBe(false);
    expect(p.rows.map((r) => r.payload)).toEqual([{ description: "Batak unit", qty: 4 }, { description: "Flight case" }]);
    const swapped = planPaste(base({ text: "4\tBatak unit", order: ["qty", "description"] }));
    expect(swapped.rows[0]!.payload).toEqual({ description: "Batak unit", qty: 4 });
  });
  it("a first row that is data is never taken for a header, and 'not a header' can be forced", () => {
    expect(planPaste(base({ text: "Name tag\t2" })).headerRow).toBe(false);
    const forced = planPaste(base({ text: "Name\t2", firstRowIsHeader: false }));
    expect(forced.rows[0]).toMatchObject({ label: "Name", status: "add" });
  });
  it("says so when a marked header names no requirement column, or a column is chosen twice", () => {
    expect(planPaste(base({ text: "Foo\tBar\n1\t2", firstRowIsHeader: true })).problems.join(" ")).toMatch(/none of its headings is Requirement/);
    const dup = planPaste(base({ text: "x\ty", order: ["description", "description"] }));
    expect(dup.problems.join(" ")).toMatch(/chosen for two columns/);
    expect(dup.blocking).toBeGreaterThan(0);
  });
  it("an empty paste has nothing to add", () => {
    expect(planPaste(base({ text: "  \n\t\n" })).problems.join(" ")).toMatch(/nothing to add/);
  });
});

describe("paste planner: the same cell rules as the Sheet", () => {
  it("every cell goes through validateEntryCell, with its words", () => {
    const p = planPaste(base({ text: "Requirement\tQuantity\tSupply\tNeeded by\tLanguage\tAssigned to\nWall\t0\tMaybe\t31/02/2027\tKlingon\tNobody Here\n" }));
    const r = p.rows[0]!;
    expect(r.status).toBe("invalid");
    expect(r.blocking).toBe(true);
    const sheet = (f: Parameters<typeof validateEntryCell>[0], v: string) => { const x = validateEntryCell(f, v, { people: PEOPLE }); return x.ok ? "" : x.message; };
    expect(r.issues.find((i) => i.column === "qty")!.message).toBe(sheet("qty", "0"));
    expect(r.issues.find((i) => i.column === "supply")!.message).toBe(sheet("supply", "Maybe"));
    expect(r.issues.find((i) => i.column === "needed_by")!.message).toBe(sheet("needed_by", "31/02/2027"));
    expect(r.issues.find((i) => i.column === "language")!.message).toBe(sheet("language", "Klingon"));
    expect(r.issues.find((i) => i.column === "assignee")!.message).toBe(sheet("assignee", "Nobody Here"));
    expect(p.groups).toEqual([]);
  });
  it("accepts day-first dates, quantity words, supply words, a section cell and a named person", () => {
    const p = planPaste(base({ text: "Requirement\tQuantity\tSupply\tNeeded by\tSection\tAssigned to\nPower box\t2\tBuy\t1/6/2027\tHardware\tada fixture\nStoryboard\t\t\t\tContent\tBen Sample", defaultSection: "hardware" }));
    expect(p.rows[0]!.payload).toEqual({ description: "Power box", qty: 2, supply_route: "buy", needed_by: "2027-06-01", assignee_id: "u-ada" });
    expect(p.rows[1]).toMatchObject({ section: "content", status: "add", payload: { description: "Storyboard", assignee_id: "u-ben" } });
    expect(p.groups.map((g) => g.section)).toEqual(["hardware", "content"]);
  });
  it("a supply route on a non-hardware line, and a due date before the start, are refused", () => {
    const p = planPaste(base({ text: "Requirement\tSupply\tStart\tNeeded by\nA\tBuy\t2027-02-01\t2027-01-01", defaultSection: "content" }));
    expect(p.rows[0]!.issues.map((i) => i.column).sort()).toEqual(["needed_by", "supply"]);
  });
  it("an earlier section (programming) is not offered for new requirements", () => {
    const p = planPaste(base({ text: "Requirement\tSection\nA\tProgramming" }));
    expect(p.rows[0]).toMatchObject({ status: "invalid" });
  });
});

describe("paste planner: matches, duplicates, protected rows", () => {
  const existing = item([line("L0001", "hardware", "Batak unit"), line("L0002", "hardware", "Power box", true), line("L0003", "content", "Batak unit")]);
  it("sorts every row into one place and counts them", () => {
    const p = planPaste(base({ item: existing, text: "batak  UNIT\t9\nPower box\nFlight case\t1\nflight case\t5\nBatak unit\t0" }));
    expect(p.rows.map((r) => [r.status, r.matchKey])).toEqual([["match", "L0001"], ["protected", "L0002"], ["add", null], ["duplicate", null], ["invalid", null]]);
    expect(p.counts).toEqual({ additions: 1, matches: 1, duplicates: 1, invalid: 1, protected: 1 });
    expect(p.rows[1]!.blocking).toBe(false);                                   // a released match is skipped, not a refusal
    expect(p.rows[4]!.blocking).toBe(true);
    expect(p.groups).toEqual([{ section: "hardware", rows: [{ description: "Flight case", qty: 1 }], languages: [null] }]);   // only the true addition is ever sent
  });
  it("the same name in ANOTHER section is a different requirement", () => {
    const p = planPaste(base({ item: existing, text: "Requirement\tSection\nBatak unit\tApps" }));
    expect(p.rows[0]!.status).toBe("add");
  });
  it("a duplicate of a match is a duplicate, and the match is only counted once", () => {
    const p = planPaste(base({ item: existing, text: "Batak unit\nBatak unit" }));
    expect(p.rows.map((r) => r.status)).toEqual(["match", "duplicate"]);
  });
  it("a section the person cannot edit is protected and blocks the whole paste; their own section is fine", () => {
    const delegate = { can_manage: false, my_sections: ["content" as DpSection] };
    const mixed = planPaste(base({ plan: delegate, text: "Requirement\tSection\nStoryboard\tContent\nPower box\tHardware" }));
    expect(mixed.rows.map((r) => [r.status, r.blocking])).toEqual([["add", false], ["protected", true]]);
    expect(mixed.blocking).toBe(1);
    expect(mixed.rows[1]!.issues[0]!.message).toMatch(/cannot add to Hardware/);
    const own = planPaste(base({ plan: delegate, defaultSection: "content", text: "Storyboard" }));
    expect(own.blocking).toBe(0);
  });
  it("carries the language tag for additions only", () => {
    const p = planPaste(base({ item: existing, text: "Requirement\tLanguage\nArabic script\tArabic\nBatak unit\tEnglish" }));
    expect(p.groups[0]!.languages).toEqual(["ar"]);
  });
  it("more additions than one batch takes is a problem that blocks the paste", () => {
    const text = Array.from({ length: PASTE_ADD_LIMIT + 1 }, (_, n) => `Line ${n}`).join("\n");
    const p = planPaste(base({ text }));
    expect(p.counts.additions).toBe(PASTE_ADD_LIMIT + 1);
    expect(p.blocking).toBeGreaterThan(0);
  });
  it("handles a quoted cell with a tab or a line break inside, as a spreadsheet copies it", () => {
    const p = planPaste(base({ text: 'Requirement\tNotes\n"Wall, 3 x 2"\t"line one\nline two"' }));
    expect(p.rows[0]!.payload).toEqual({ description: "Wall, 3 x 2", notes: "line one\nline two" });
  });
});
