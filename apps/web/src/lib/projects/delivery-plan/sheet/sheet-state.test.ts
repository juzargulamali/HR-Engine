import { describe, expect, it } from "vitest";
import { buildSheet, type SheetRow } from "./sheet-model";
import { buildBatch } from "./sheet-ops";
import { initialSheetState, rebase, sheetReducer, stageCell, statusCounts, statusSentence, type SheetAction, type SheetState } from "./sheet-state";
import { extras, ids, line, people, plan, stock } from "./sheet-fixtures";

const ctx = { people, stock };
const build = (p = plan()) => buildSheet(p, extras(), { readOnly: false, today: "2027-03-01", userId: ids.eli });
const run = (s: SheetState, ...a: SheetAction[]) => a.reduce(sheetReducer, s);
const l1 = (m = build()) => m.rows.find((r) => r.rowId === ids.l1)!;
const stage = (r: SheetRow, f: Parameters<typeof stageCell>[1], raw: string, clear = false): SheetAction => ({ type: "stage", cells: [stageCell(r, f, raw, clear)], ctx });

describe("staging", () => {
  it("stages a valid edit with the base value and the version the person saw", () => {
    const s = run(initialSheetState, stage(l1(), "qty", "5"));
    const e = Object.values(s.edits)[0]!;
    expect(e).toMatchObject({ field: "qty", target: "line", targetId: ids.l1, value: 5, valid: true, status: "staged", version: 2, baseValue: 2 });
  });
  it("typing what is already there stages nothing; blank leaves as it is and drops a staged edit", () => {
    expect(run(initialSheetState, stage(l1(), "qty", "2"))).toBe(initialSheetState);
    const s = run(initialSheetState, stage(l1(), "qty", "5"), stage(l1(), "qty", "  "));
    expect(Object.keys(s.edits)).toHaveLength(0);
  });
  it("an invalid cell is kept with its words and is never sent", () => {
    const s = run(initialSheetState, stage(l1(), "qty", "lots"), stage(l1(), "notes", "ok"));
    const bad = Object.values(s.edits).find((e) => e.field === "qty")!;
    expect(bad).toMatchObject({ valid: false, status: "failed", raw: "lots" });
    expect(bad.message).toMatch(/not a quantity/);
    expect(buildBatch(s).edits.map((e) => (e.kind === "update" ? e.field : "add"))).toEqual(["notes"]);
  });
  it("clearing is an explicit gesture, only where a value may be empty, and sends null", () => {
    const m = build(plan({ items: [plan().items[0]!] }));
    const r = m.rows.find((x) => x.rowId === ids.l3)!;
    const s = run(initialSheetState, stage(r, "assignee", "", true), stage(r, "description", "", true));
    expect(s.edits[`l:${ids.l3}|assignee`]).toMatchObject({ clear: true, value: null, valid: true });
    expect(s.edits[`l:${ids.l3}|description`]).toMatchObject({ valid: false, status: "failed" });
    expect(buildBatch(s).edits).toEqual([{ id: `l:${ids.l3}|assignee`, kind: "update", target: "line", targetId: ids.l3, field: "assignee", value: null, expectedVersion: 5 }]);
  });
  it("an activation cell is one cell however many rows show it", () => {
    const m = build();
    const s = run(initialSheetState, stage(m.rows[0]!, "zone", "Atrium"));
    expect(Object.keys(s.edits)).toEqual([`i:${ids.i1}|zone`]);
    expect(s.edits[`i:${ids.i1}|zone`]).toMatchObject({ target: "item", targetId: ids.i1, version: 3 });
  });
});

describe("undo and redo of staged edits", () => {
  it("undoes and redoes one gesture at a time, and a multi-cell stage is one step", () => {
    const m = build();
    let s = run(initialSheetState, stage(l1(m), "qty", "5"), { type: "stage", cells: [stageCell(l1(m), "notes", "a"), stageCell(l1(m), "zone", "Z")], ctx });
    expect(Object.keys(s.edits)).toHaveLength(3);
    s = run(s, { type: "undo" }); expect(Object.keys(s.edits)).toEqual([`l:${ids.l1}|qty`]);
    s = run(s, { type: "undo" }); expect(s.edits).toEqual({});
    s = run(s, { type: "undo" }); expect(s.edits).toEqual({});
    s = run(s, { type: "redo" }, { type: "redo" }); expect(Object.keys(s.edits)).toHaveLength(3);
    s = run(s, { type: "undo" }, stage(l1(m), "notes", "other")); expect(s.redo).toHaveLength(0);   // a new edit ends the redo path
  });
  it("discard drops cells and is itself undoable", () => {
    let s = run(initialSheetState, stage(l1(), "qty", "5"));
    s = run(s, { type: "discard", keys: Object.keys(s.edits) }); expect(s.edits).toEqual({});
    s = run(s, { type: "undo" }); expect(Object.keys(s.edits)).toHaveLength(1);
  });
});

describe("saving and the status of each cell", () => {
  const saved = (m = build()) => {
    let s = run(initialSheetState, stage(l1(m), "qty", "5"), stage(l1(m), "notes", "n"), { type: "stage", cells: [stageCell(m.rows[2]!, "assignee", "eli")], ctx });
    const keys = buildBatch(s).keys; s = run(s, { type: "saving", keys });
    return { s, keys };
  };
  it("marks cells saving, then applies each answer to its own cell", () => {
    const { s, keys } = saved();
    expect(keys).toHaveLength(3);
    expect(statusCounts(s).saving).toBe(3);
    const r = run(s, { type: "results", results: [
      { id: `l:${ids.l1}|qty`, status: "saved", version: 3 },
      { id: `l:${ids.l1}|notes`, status: "invalid", message: "The note is too long" },
      { id: `l:${ids.l3}|assignee`, status: "protected", message: "Released" },
    ] });
    expect(r.edits[`l:${ids.l1}|qty`]).toMatchObject({ status: "saved", savedVersion: 3 });
    expect(r.edits[`l:${ids.l1}|notes`]).toMatchObject({ status: "failed", message: "The note is too long", raw: "n" });   // retained
    expect(r.edits[`l:${ids.l3}|assignee`]).toMatchObject({ status: "protected" });
    expect(statusSentence(statusCounts(r))).toBe("1 not saved, 1 protected, 1 saved");
    expect(r.undo).toHaveLength(0);
  });
  it("a whole-call failure keeps every edit, marked not saved, and they can be sent again", () => {
    const { s } = saved();
    const r = run(s, { type: "results", results: [], failure: "The save could not be reached" });
    expect(Object.values(r.edits).every((e) => e.status === "failed" && e.message === "The save could not be reached")).toBe(true);
    expect(buildBatch(r).edits).toHaveLength(3);
  });
  it("a cell being saved is not overwritten by typing", () => {
    const { s } = saved();
    const r = run(s, stage(l1(), "qty", "9"));
    expect(r.edits[`l:${ids.l1}|qty`]!.raw).toBe("5");
  });
});

describe("conflicts: nothing is overwritten silently", () => {
  const conflicted = () => {
    let s = run(initialSheetState, stage(l1(), "notes", "mine"));
    s = run(s, { type: "saving", keys: Object.keys(s.edits) }, { type: "results", results: [{ id: `l:${ids.l1}|notes`, status: "conflict", message: "changed", current: { value: "theirs", label: "theirs" }, currentVersion: 4 }] });
    return s;
  };
  it("a conflict keeps my text and their value, and is not sent again until resolved", () => {
    const s = conflicted();
    expect(s.edits[`l:${ids.l1}|notes`]).toMatchObject({ status: "conflict", raw: "mine", theirs: { value: "theirs", label: "theirs" }, theirsVersion: 4 });
    expect(buildBatch(s).edits).toHaveLength(0);
  });
  it("Keep mine stages it again against their version; Use theirs drops it", () => {
    const mine = run(conflicted(), { type: "resolve", key: `l:${ids.l1}|notes`, choice: "mine" });
    expect(mine.edits[`l:${ids.l1}|notes`]).toMatchObject({ status: "staged", version: 4, raw: "mine", baseValue: "theirs" });
    expect(buildBatch(mine).edits[0]).toMatchObject({ value: "mine", expectedVersion: 4 });
    const theirs = run(conflicted(), { type: "resolve", key: `l:${ids.l1}|notes`, choice: "theirs" });
    expect(theirs.edits).toEqual({});
  });
  it("rebase: a newer plan that did not touch my cell moves my edit to the new version; one that did makes a conflict", () => {
    const s = run(initialSheetState, stage(l1(), "notes", "mine"), stage(l1(), "qty", "7"));
    const newer = build(plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, key: "L0001", description: "Fictional display", qty: 2, notes: "changed by them", version: 3 })] }] }));
    const r = rebase(s, newer.rows);
    expect(r.edits[`l:${ids.l1}|qty`]).toMatchObject({ status: "staged", version: 3 });
    expect(r.edits[`l:${ids.l1}|notes`]).toMatchObject({ status: "conflict", theirs: { value: "changed by them" }, theirsVersion: 3 });
  });
  it("rebase drops a saved edit once the plan has caught up, and a new row once its line is in the plan", () => {
    const m = build();
    let s = run(initialSheetState, stage(l1(m), "qty", "5"));
    s = run(s, { type: "saving", keys: Object.keys(s.edits) }, { type: "results", results: [{ id: `l:${ids.l1}|qty`, status: "saved", version: 3 }] });
    expect(rebase(s, m.rows)).toBe(s);                                   // plan not yet refreshed
    const newer = build(plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, qty: 5, version: 3 })] }] }));
    expect(rebase(s, newer.rows).edits).toEqual({});
  });
});

describe("new rows", () => {
  it("adds are idempotent by clientKey in the batch and take the result's line id; the row leaves once the plan has it", () => {
    const m = build();
    const nr = { clientKey: "k1", itemId: ids.i1, section: "content" as const };
    let s = run(initialSheetState, { type: "add-row", ...nr });
    s = run(s, { type: "add-row", ...nr });
    expect(Object.keys(s.newRows)).toEqual(["k1"]);
    const r = { rowId: "new:k1", lineId: null, clientKey: "k1", itemId: ids.i1, lineVersion: 0, itemVersion: 3, values: {}, display: {} } as unknown as SheetRow;
    s = run(s, { type: "stage", ctx, cells: [stageCell(r, "description", "Moodboard")] });
    const b = buildBatch(s);
    expect(b.edits).toEqual([{ kind: "add", itemId: ids.i1, section: "content", clientKey: "k1", fields: { description: "Moodboard" } }]);
    s = run(s, { type: "saving", keys: b.keys }, { type: "results", results: [{ id: "k1", status: "saved", lineId: ids.l5 }] });
    expect(s.newRows.k1!.savedLineId).toBe(ids.l5);
    const withIt = build(plan({ items: [{ ...plan().items[0]!, lines: [...plan().items[0]!.lines, line({ id: ids.l5, key: "L0005", section: "content", description: "Moodboard", supply_route: null })] }] }));
    expect(rebase(s, withIt.rows).newRows).toEqual({});
    void m;
  });
});
