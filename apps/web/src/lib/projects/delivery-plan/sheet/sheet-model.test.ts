import { describe, expect, it } from "vitest";
import { buildSheet, byNextBlocker, checkValue, columnsFor, groupsFor, isEditable, lockReason, resolveCell, sameValue, tabOf, newRow } from "./sheet-model";
import { planFill, planPaste, buildBatch } from "./sheet-ops";
import { initialSheetState, sheetReducer, stageCell } from "./sheet-state";
import { parseEntrySection } from "../entry-rules";
import { extras, ids, item, line, people, plan, stock } from "./sheet-fixtures";

const ctx = { people, stock };
const model = (p = plan(), ro = false) => buildSheet(p, extras(), { readOnly: ro, today: "2027-03-01", userId: ids.eli });
const row = (m: ReturnType<typeof model>, id: string) => m.rows.find((r) => r.rowId === id)!;

describe("rows and editability", () => {
  it("a row is a requirement of the Tracker with its own id and version, in plan order", () => {
    const m = model();
    expect(m.rows.map((r) => [r.rowId, r.lineVersion, r.itemVersion])).toEqual([[ids.l1, 2, 3], [ids.l2, 1, 3], [ids.l3, 5, 3], [ids.l4, 1, 3]]);
    expect(m.items.map((i) => i.key)).toEqual(["D001", "D002"]);
  });
  it("legacy sections are the 'earlier plan' tab and read only; fabrication reads as hardware", () => {
    const m = model();
    expect(tabOf("programming")).toBe("earlier"); expect(tabOf("testing")).toBe("earlier");
    expect(row(m, ids.l4).tab).toBe("earlier");
    expect(lockReason(row(m, ids.l4), "description")).toMatch(/Earlier plan/);
    expect(tabOf(parseEntrySection("fabrication").ok ? (parseEntrySection("fabrication") as { value: "hardware" }).value : "site")).toBe("hardware");
  });
  it("released rows and activations are read only with the reason; draft rows of my section are editable", () => {
    const m = model();
    expect(isEditable(row(m, ids.l1), "description")).toBe(true);
    expect(lockReason(row(m, ids.l2), "qty")).toMatch(/Released/);
    expect(isEditable(row(m, ids.l1), "zone")).toBe(true);
    const released = model(plan({ items: [item({ released_at: "2027-01-01", lines: [line({})] })] }));
    expect(lockReason(released.rows[0]!, "zone")).toMatch(/released/);
  });
  it("a delegate edits only their section and never the activation; a read-only project edits nothing", () => {
    const d = model(plan({ can_manage: false, my_sections: ["content"] }));
    expect(isEditable(row(d, ids.l3), "notes")).toBe(true);
    expect(isEditable(row(d, ids.l1), "notes")).toBe(false);
    expect(lockReason(row(d, ids.l3), "zone")).toMatch(/Project Manager/);
    const ro = model(plan(), true);
    expect(ro.rows.every((r) => !isEditable(r, "description"))).toBe(true);
  });
  it("supply and stock exist only on hardware, language only on content", () => {
    const m = model();
    expect(lockReason(row(m, ids.l3), "supply")).toBeTruthy();
    expect(lockReason(row(m, ids.l1), "language")).toBeTruthy();
    expect(columnsFor("hardware").map((c) => c.id)).toEqual(expect.arrayContaining(["qty", "supply", "stock"]));
    expect(columnsFor("content").map((c) => c.id)).toContain("language");
    expect(columnsFor("earlier").filter((c) => c.field).length).toBeGreaterThan(0);
  });
});

describe("cells", () => {
  it("resolves through the shared entry rules: names to ids, dates to ISO, supply words, blank leaves as it is", () => {
    expect(resolveCell("assignee", "cara", ctx)).toEqual({ ok: true, value: ids.cara });
    expect(resolveCell("start", "1/6/2027", ctx)).toEqual({ ok: true, value: "2027-06-01" });
    expect(resolveCell("supply", "purchase", ctx)).toEqual({ ok: true, value: "buy" });
    expect(resolveCell("stock", "LED panel", ctx)).toEqual({ ok: true, value: ids.stock });
    expect(resolveCell("qty", "0", ctx).ok).toBe(false);
    expect(resolveCell("notes", "  ", ctx)).toEqual({ ok: true, value: undefined });
  });
  it("the server check re-validates resolved values and refuses blanks and bad ids", () => {
    expect(checkValue("qty", 3)).toEqual({ ok: true, value: 3 });
    expect(checkValue("qty", -1).ok).toBe(false);
    expect(checkValue("qty", "3").ok).toBe(false);
    expect(checkValue("description", "").ok).toBe(false);
    expect(checkValue("description", null).ok).toBe(false);
    expect(checkValue("notes", null)).toEqual({ ok: true, value: null });
    expect(checkValue("assignee", "Cara").ok).toBe(false);
    expect(checkValue("assignee", ids.cara).ok).toBe(true);
    expect(checkValue("start", "2027-02-30").ok).toBe(false);
    expect(checkValue("supply", "rent")).toEqual({ ok: true, value: "rent" });
    expect(checkValue("language", "ar")).toEqual({ ok: true, value: "ar" });
    expect(sameValue(2, "2")).toBe(true);
  });
});

describe("tabs, groups and the phone order", () => {
  it("groups rows by activation for a tab; an empty activation offers an add only when nothing is filtered", () => {
    const m = model();
    const g = groupsFor(m, "hardware", { filter: "all", query: "" });
    expect(g.map((x) => [x.item.key, x.rows.length])).toEqual([["D001", 2], ["D002", 0]]);
    expect(groupsFor(m, "hardware", { filter: "all", query: "display" }).map((x) => x.item.key)).toEqual(["D001"]);
    expect(groupsFor(m, "earlier", { filter: "all", query: "" }).map((x) => x.item.key)).toEqual(["D001"]);
  });
  it("the Hardware, Arabic and Client inputs filters work per row, from the same facts as the Tracker", () => {
    const base = model();
    const hw = base.rows.filter((r) => r.section === "hardware"), other = base.rows.find((r) => r.section !== "hardware")!;
    const ex = extras({
      line_ext: [{ line_id: other.lineId!, language: "ar", verified_at: null, verified_by_name: null, verified_note: null }],
      inputs: [{ id: "in1", item_id: other.itemId, line_id: other.lineId, title: "Logo", destination: null, format: null, responsible_kind: "client", responsible_org: null, follow_up_owner_id: null, follow_up_owner_name: null, deadline: null, status: "requested", received_version: 0, received_at: null, outstanding_question: null, decided_at: null, decision_note: null, assigned_task_id: null, version: 1, received_file_id: null, received_file_hidden: false, events: [] }],
    });
    const m = buildSheet(plan(), ex, { readOnly: false, today: "2027-03-01", userId: ids.eli });
    const ids_ = (f: "hardware" | "arabic" | "inputs") => m.rows.filter((r) => ({ hardware: r.isHardware, arabic: r.isArabic, inputs: r.waitsForInput })[f]).map((r) => r.rowId).sort();
    expect(ids_("hardware")).toEqual(hw.map((r) => r.rowId).sort());
    expect(ids_("arabic")).toEqual([other.rowId]);
    expect(ids_("inputs")).toEqual([other.rowId]);
    const tabOfOther = other.tab;
    expect(groupsFor(m, tabOfOther, { filter: "arabic", query: "" }).flatMap((g) => g.rows.map((r) => r.rowId))).toEqual([other.rowId]);
    expect(groupsFor(m, tabOfOther, { filter: "inputs", query: "" }).flatMap((g) => g.rows.map((r) => r.rowId))).toEqual([other.rowId]);
    expect(groupsFor(m, "hardware", { filter: "arabic", query: "" }).flatMap((g) => g.rows)).toEqual([]);
  });
  it("puts the row that needs something first", () => {
    const p = plan({ items: [item({ lines: [
      line({ id: ids.l1, key: "L1", section: "content", description: "A fine one", assignee_id: ids.cara, assignee_name: "Cara", released_at: "x", task: { id: "t", title: "t", status: "in_progress", due_date: null, blocked: false, assignee_name: "Cara" }, supply_route: null }),
      line({ id: ids.l3, key: "L3", section: "content", description: "Blocked one", assignee_id: ids.cara, assignee_name: "Cara", released_at: "x", task: { id: "t3", title: "t3", status: "in_progress", due_date: null, blocked: true, blocked_reason: "waiting for client", assignee_name: "Cara" }, supply_route: null }),
    ] })] });
    const rows = byNextBlocker(model(p).rows);
    expect(rows.map((r) => r.lineKey)).toEqual(["L3", "L1"]);
    expect(rows[0]!.next.text).toMatch(/blocked/i);
  });
});

describe("fill down and paste (staging only)", () => {
  const m = model();
  const hw = groupsFor(m, "hardware", { filter: "all", query: "" }).flatMap((g) => g.rows);
  it("fills down, skipping a read-only (released) row", () => {
    const st = sheetReducer(initialSheetState, { type: "stage", cells: [stageCell(hw[0]!, "notes", "Pack with care")], ctx });
    const f = planFill(hw, st, "notes", 0, 1);
    expect(f.cells).toHaveLength(0); expect(f.skipped).toBe(1);          // the only other row is released
  });
  it("a paste maps to rows by position and adds NEW rows past the end; read-only cells are skipped, invalid text is kept", () => {
    const cols = columnsFor("hardware");
    const at = cols.findIndex((c) => c.id === "description");
    let n = 0;
    const plan1 = planPaste(hw, cols, { row: 0, col: at }, "Panel A\t4\nPanel B\tabc\nPanel C\t1", { itemOf: (id) => m.items.find((i) => i.id === id), newKey: () => `k${++n}` });
    expect(plan1.newRows).toHaveLength(1);                               // row 1 is the released row, row 2 is past the end
    expect(plan1.cells.filter((c) => c.rowId === ids.l2)).toHaveLength(0); // the released row's cells were skipped
    expect(plan1.skipped).toBe(2);
    const st = sheetReducer(initialSheetState, { type: "stage", cells: plan1.cells, ctx, rows: plan1.newRows });
    const edits = Object.values(st.edits);
    expect(edits.find((e) => e.field === "description" && e.target === "line")?.raw).toBe("Panel A");
    expect(edits.some((e) => e.target === "new" && e.field === "description" && e.raw === "Panel C" && e.valid)).toBe(true);
    expect(Object.keys(st.newRows)).toEqual(["k1"]);
    const batch = buildBatch(st);
    expect(batch.edits.filter((e) => e.kind === "add")).toHaveLength(1);
    expect(batch.edits.find((e) => e.kind === "add")).toMatchObject({ itemId: ids.i1, section: "hardware", clientKey: "k1", fields: { description: "Panel C", qty: 1 } });
  });
  it("a block with a bad cell keeps it with its message and does not send it", () => {
    const cols = columnsFor("hardware"); const at = cols.findIndex((c) => c.id === "qty");
    const p = planPaste(hw, cols, { row: 0, col: at }, "abc", { itemOf: () => undefined, newKey: () => "x" });
    const st = sheetReducer(initialSheetState, { type: "stage", cells: p.cells, ctx });
    const e = Object.values(st.edits)[0]!;
    expect(e).toMatchObject({ valid: false, status: "failed", raw: "abc" });
    expect(e.message).toMatch(/not a quantity/);
    expect(buildBatch(st).edits).toHaveLength(0);
  });
  it("a new row with no name is flagged, not sent", () => {
    const nr = newRow(m.items[0]!, "hardware", "k9");
    const st = sheetReducer(initialSheetState, { type: "stage", cells: [stageCell(nr, "qty", "3")], ctx, rows: [{ clientKey: "k9", itemId: ids.i1, section: "hardware" }] });
    const b = buildBatch(st);
    expect(b.edits).toHaveLength(0);
    expect(b.incomplete).toEqual([{ clientKey: "k9", message: expect.stringMatching(/Name the requirement/) }]);
  });
});
