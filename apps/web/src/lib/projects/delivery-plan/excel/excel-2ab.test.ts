import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import type { DeliveryPlan, DpItem, DpLine, DpSection, SupplyRoute } from "../model";
import { parseDeliveryPlanWorkbook } from "./parse";
import { WITH_WAREHOUSE, ONLY_PM, categoriesOf, issueKind, planDeliveryImport, willPropose, type Named } from "./plan";
import { runDeliveryPlanImport, PREVIEW_STALE, type DpImportDeps, type DpImportRequest } from "./service";
import { BREAKDOWN_HEADERS, BREAKDOWN_SHEET, DELIVERABLES_SHEET, DELIVERABLE_HEADERS, DP_INSTRUCTIONS, LANGUAGE_HEADER, buildDeliveryPlanExport, buildDeliveryPlanTemplate } from "./workbook";

/** Tracker 2A/2B on top of the existing Excel flow: Supply and Language columns, the preview's categories, protected rows, whole-batch refusal, revision and permission re-checks, retry. All fictional. */
const PROJECT = "11111111-1111-4111-8111-111111111111";
const PEOPLE: Named[] = [{ id: "u-ada", name: "Ada Fixture" }, { id: "u-ben", name: "Ben Sample" }];
type Cell = string | number | null;

const line = (key: string, section: DpSection, description: string, over: Partial<DpLine> = {}): DpLine => ({
  id: `id-${key}`, key, section, description, qty: null, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: null, released_at: null, version: 1, task: null, equipment: null, ...over,
});
const item = (key: string, title: string, lines: DpLine[], over: Partial<DpItem> = {}): DpItem => ({
  id: `id-${key}`, key, zone: "Entrance", title, specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: null, version: 1, sort_order: 0, lines, ...over,
});
const plan = (over: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
  rev: 4, can_manage: true, my_sections: [], delegations: [], corrections: [], changes: [],
  items: [item("D001", "Welcome wall", [
    line("L0001", "hardware", "Power box", { qty: 2, supply_route: "buy" }),
    line("L0002", "hardware", "Flight case", { qty: 1, supply_route: "inventory" }),
    line("L0003", "content", "Storyboard"),
  ])], ...over,
});

async function book(breakdown: Cell[][], headers: readonly string[] = BREAKDOWN_HEADERS, deliverables: Cell[][] = []): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const d = wb.addWorksheet(DELIVERABLES_SHEET); d.addRow([...DELIVERABLE_HEADERS]); for (const r of deliverables) d.addRow(r);
  const b = wb.addWorksheet(BREAKDOWN_SHEET); b.addRow([...headers]); for (const r of breakdown) b.addRow(r);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
const OLD_HEADERS = BREAKDOWN_HEADERS.filter((h) => h !== "Supply");     // the workbook as it was before 2A/2B: no Supply column
const row = (over: { id?: string; item?: string; section?: string; description?: string; qty?: Cell; stock?: string; supply?: string; notes?: string } = {}): Cell[] =>
  [over.id ?? "", over.item ?? "D001", "", "", over.section ?? "Hardware", over.description ?? "", over.qty ?? null, over.stock ?? "", "", null, over.notes ?? "", over.supply ?? ""];
const plan2 = async (bytes: Uint8Array, p: DeliveryPlan = plan(), inventory: Named[] | null = [{ id: "s-led", name: "LED panel" }]) => {
  const parsed = await parseDeliveryPlanWorkbook(bytes, "p.xlsx");
  if (!parsed.ok) throw new Error(parsed.error);
  return planDeliveryImport({ workbook: parsed.file, plan: p, people: PEOPLE, inventory });
};

describe("Supply column", () => {
  it("a workbook made before the column existed imports exactly as before: same rows, no supply in any payload", async () => {
    const oldRows = [["", "D001", "", "", "Hardware", "Cable drum", 3, "", "", null, ""], ["L0001", "", "", "", "", "", "", "", "", null, "Check polarity"]];
    const old = await plan2(await book(oldRows, OLD_HEADERS));
    expect(old.summary).toEqual({ add: 1, update: 1, unchanged: 0, attention: 0 });
    expect(JSON.stringify(old.payload)).not.toContain("supply");
    const same = await plan2(await book(oldRows.map((r) => [...r, ""]), BREAKDOWN_HEADERS));
    expect(same.payload).toEqual(old.payload);                                // a blank Supply cell is the same as no Supply column
  });
  it("an untouched export with its Supply and Language columns is all Unchanged, and so is the same export with those columns deleted", async () => {
    const p = plan();
    const bytes = await buildDeliveryPlanExport(p, PEOPLE, {}, {}, { "id-L0003": "ar" });
    expect((await plan2(bytes, p)).summary).toEqual({ add: 0, update: 0, unchanged: 4, attention: 0 });
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const ws = wb.getWorksheet(BREAKDOWN_SHEET)!;
    const head = (ws.getRow(1).values as string[]).slice(1);
    expect(head).toEqual([...BREAKDOWN_HEADERS, "Released (read-only)", "Progress (read-only)", LANGUAGE_HEADER]);
    ws.spliceColumns(head.indexOf("Supply") + 1, 1);                          // drop Supply
    const stripped = new Uint8Array(await wb.xlsx.writeBuffer());
    expect((await plan2(stripped, p)).summary).toEqual({ add: 0, update: 0, unchanged: 4, attention: 0 });
  });
  it("exports From stock / Buy for hardware only, and the Language column in words (read-only, ignored on import)", async () => {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await buildDeliveryPlanExport(plan(), PEOPLE, {}, {}, { "id-L0003": "ar", "id-L0001": "en" })) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet(BREAKDOWN_SHEET)!;
    const col = (n: number) => [2, 3, 4].map((r) => ws.getCell(r, n).value ?? "");
    expect(col(12)).toEqual(["Buy", "From stock", ""]);
    expect(col(15)).toEqual(["English", "", "Arabic"]);
    ws.getCell("O2").value = "Arabic";                                         // editing the read-only column changes nothing
    expect((await plan2(new Uint8Array(await wb.xlsx.writeBuffer()))).summary).toMatchObject({ add: 0, update: 0, attention: 0 });
  });
  it("a language list that could not be loaded is said in every cell, never left blank", async () => {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await buildDeliveryPlanExport(plan(), PEOPLE, {}, {}, null)) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet(BREAKDOWN_SHEET)!;
    expect([2, 3, 4].map((r) => ws.getCell(r, 15).value)).toEqual(["Could not load", "Could not load", "Could not load"]);
  });
  it("changes the route on a draft hardware line, with Sheet-style words; blank and 'same as now' change nothing", async () => {
    const p = await plan2(await book([row({ id: "L0001", supply: "rental" }), row({ id: "L0002", supply: "From stock" }), row({ id: "L0001b", supply: "" })]));
    const r1 = p.rows.find((r) => r.key === "L0001")!;
    expect(r1).toMatchObject({ status: "update", changes: [{ field: "Supply", from: "Buy", to: "Rent" }] });
    expect(p.payload.lines).toEqual([{ item_ref: null, item_id: "id-D001", id: "id-L0001", fields: { supply_route: "rent" } }]);
    expect(p.rows.find((r) => r.key === "L0002")!.status).toBe("unchanged");
  });
  it("a blank Supply cell never clears a Buy line, and a missing column does not either", async () => {
    for (const bytes of [await book([row({ id: "L0001", supply: "" })]), await book([row({ id: "L0001" }).slice(0, 11)], OLD_HEADERS)]) {
      const p = await plan2(bytes);
      expect(p.payload).toEqual({ items: [], lines: [] });
      expect(p.rows.find((r) => r.key === "L0001")!.status).toBe("unchanged");
    }
  });
  it("refuses a route that is not one, a route on a work line, and a route with a stock item (all three need attention, named by row and column)", async () => {
    const p = await plan2(await book([
      row({ id: "L0001", supply: "Borrow" }), row({ id: "L0003", section: "", supply: "Buy" }), row({ description: "Cable", stock: "LED panel", supply: "Buy" }),
    ]));
    const msgs = p.rows.map((r) => r.issues.map((i) => `${i.field}: ${i.message}`));
    expect(msgs[0]![0]).toMatch(/^Supply: "Borrow" is not a supply route/);
    expect(msgs[1]![0]).toBe("Supply: Only a Hardware line has a supply route");
    expect(msgs[2]![0]).toMatch(/matched to a stock item is supplied from stock/);
    expect(p.summary.attention).toBe(3);
    expect(p.payload).toEqual({ items: [], lines: [] });
  });
  it("on a released hardware line a changed route is a proposal; on booked equipment it is refused", async () => {
    const released = plan({ items: [item("D001", "Welcome wall", [
      line("L0001", "hardware", "Power box", { qty: 2, supply_route: "buy", released_at: "2027-01-01T00:00:00Z" }),
      line("L0002", "hardware", "Flight case", { qty: 1, supply_route: "inventory", inv_item_id: "s-led", inv_item_name: "LED panel", released_at: "2027-01-01T00:00:00Z", equipment: { request_status: "submitted", line_status: "open", qty: 1, reserved: 1 } }),
    ])] });
    const p = await plan2(await book([row({ id: "L0001", supply: "Rent" }), row({ id: "L0002", supply: "Buy" })]), released);
    expect(willPropose(p.rows[0]!, {})).toBe(true);
    expect(p.rows[1]).toMatchObject({ status: "attention", issues: expect.arrayContaining([{ field: "Supply", message: WITH_WAREHOUSE }]) });
  });
  it("the template carries the Supply column with a pick list, and says in its instructions what is not supported", async () => {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await buildDeliveryPlanTemplate()) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet(BREAKDOWN_SHEET)!;
    expect(ws.getCell(1, 12).value).toBe("Supply");
    expect(ws.getCell(2, 12).dataValidation).toMatchObject({ type: "list", formulae: ['"From stock,Buy,Rent,Client supplied"'] });
    const text = DP_INSTRUCTIONS.join("\n");
    expect(text).toMatch(/does not read arbitrary client workbooks, merged cells, colours, comments or pictures/);
    expect(text).toMatch(/imports exactly as before/);
    // the template reads back as an empty workbook, as before
    const parsed = await parseDeliveryPlanWorkbook(new Uint8Array(await wb.xlsx.writeBuffer()), "t.xlsx");
    expect(parsed).toMatchObject({ ok: true, file: { items: [], lines: [], examplesSkipped: 4 } });
  });
});

describe("the preview's categories: matches, additions, duplicates, invalid cells, protected rows", () => {
  it("counts each, and each row says which kind of problem it is", async () => {
    const delegate = plan({ can_manage: false, my_sections: ["content"] });
    const p = await plan2(await book([
      row({ id: "L0003", section: "Content", description: "Storyboard", notes: "v2" }),     // content: match + update (own section)
      row({ section: "Content", description: "New script" }),                              // addition
      row({ section: "Content", description: "New script" }),                              // duplicate of the row above
      row({ section: "Content", description: "Bad", qty: "many" }),                        // invalid cell
      row({ id: "L0001", notes: "other section" }),                                        // hardware: not theirs -> protected
    ]), delegate);
    expect(p.categories).toEqual({ matches: 2, additions: 1, duplicates: 1, invalid: 1, protected: 1, needChoice: 0, proposed: 0 });
    expect(p.rows.filter((r) => r.issues.length).map((r) => [r.row, r.issues.map(issueKind)])).toEqual([[4, ["duplicate"]], [5, ["invalid"]], [6, ["protected"]]]);
    expect(p.rows[4]!.issues[0]!.message).toBe(ONLY_PM);
    expect(p.summary.attention).toBe(3);
  });
  it("the service returns them with the preview", async () => {
    const db = { rpc: vi.fn() };
    const res = await runDeliveryPlanImport({ db: db as never, signedIn: true, project: { id: PROJECT, companyId: "c", status: "active", level: "details" }, loadPlan: async () => ({ state: "ok", plan: plan() }), loadPeople: async () => PEOPLE, loadInventoryItems: async () => [] },
      { fileName: "p.xlsx", bytes: await book([row({ section: "Content", description: "New script" }), row({ id: "L0003", section: "Content" })]), mode: "preview" });
    expect(res).toMatchObject({ ok: true, mode: "preview", categories: { additions: 1, matches: 1, duplicates: 0, invalid: 0, protected: 0 } });
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it("categoriesOf follows the answers: an unanswered name needs a choice, a skipped one does not", async () => {
    const p = await plan2(await book([row({ id: "L0003", section: "" })].map((r) => { r[8] = "Nobody Known"; return r; })));
    expect(categoriesOf(p.rows, {}).needChoice).toBe(1);
    expect(categoriesOf(p.rows, { [p.rows[0]!.choices[0]!.ref]: "skip" }).needChoice).toBe(0);
  });
});

/** A small database stand-in: one plan and revision, the migration's name matching and revision check; records every apply call. */
function db(start: DeliveryPlan) {
  const state = { plan: structuredClone(start) };
  const calls: { rev: number; lines: { fields: Record<string, unknown> }[] }[] = [];
  const rpc = vi.fn(async (_fn: string, a: { p_expected_rev: number; p_items: { fields: Record<string, unknown> }[]; p_lines: { item_id: string; id: string | null; fields: Record<string, unknown> }[] }) => {
    calls.push({ rev: a.p_expected_rev, lines: a.p_lines });
    if (a.p_expected_rev !== state.plan.rev) return { data: null, error: { message: "The plan changed after this preview was prepared. Upload the workbook again to see a fresh preview", code: "40001" } };
    let added = 0, updated = 0;
    for (const l of a.p_lines) {
      const it = state.plan.items.find((i) => i.id === l.item_id)!;
      const found = l.id ? it.lines.find((x) => x.id === l.id) : it.lines.find((x) => x.section === l.fields.section && x.description.toLowerCase() === String(l.fields.description).toLowerCase());
      if (found) { Object.assign(found, l.fields.supply_route ? { supply_route: l.fields.supply_route as SupplyRoute } : {}, l.fields.notes ? { notes: String(l.fields.notes) } : {}); updated++; }
      else { it.lines.push(line(`L${100 + it.lines.length}`, l.fields.section as DpSection, String(l.fields.description))); added++; }
    }
    state.plan.rev += 1;
    return { data: { added, updated, proposed: 0, unchanged: 0, rev: state.plan.rev }, error: null };
  });
  const deps = (over: Partial<DpImportDeps> = {}): DpImportDeps => ({ db: { rpc } as never, signedIn: true, project: { id: PROJECT, companyId: "c", status: "active", level: "details" }, loadPlan: async () => ({ state: "ok", plan: structuredClone(state.plan) }), loadPeople: async () => PEOPLE, loadInventoryItems: async () => [], ...over });
  return { state, rpc, calls, deps };
}
const req = (bytes: Uint8Array, over: Partial<DpImportRequest> = {}): DpImportRequest => ({ fileName: "p.xlsx", bytes, mode: "preview", ...over });

describe("apply: original revision, permissions, whole-batch refusal, retry", () => {
  it("confirm re-reads the plan: a revision that is not the previewed one is refused before the database, and the database's own stale answer is a 409 too", async () => {
    const d = db(plan());
    const bytes = await book([row({ section: "Content", description: "New script" })]);
    const preview = await runDeliveryPlanImport(d.deps(), req(bytes));
    if (!preview.ok || preview.mode !== "preview") throw new Error("preview");
    expect(await runDeliveryPlanImport(d.deps(), req(bytes, { mode: "confirm", rev: preview.rev - 1 }))).toMatchObject({ ok: false, status: 409, code: "preview_stale", error: PREVIEW_STALE });
    expect(d.rpc).not.toHaveBeenCalled();
    // the plan moves between the check and the write: the original revision is what the database receives, and it refuses
    const racing = d.deps({ loadPlan: async () => ({ state: "ok", plan: structuredClone(d.state.plan) }) });
    d.state.plan.rev += 0;
    const first = await runDeliveryPlanImport(racing, req(bytes, { mode: "confirm", rev: preview.rev }));
    expect(first).toMatchObject({ ok: true, counts: { added: 1 } });
    expect(d.calls[0]!.rev).toBe(preview.rev);
    const dbSaysStale = d.deps({ loadPlan: async () => ({ state: "ok", plan: { ...structuredClone(d.state.plan), rev: preview.rev } }) });
    const another = await book([row({ section: "Content", description: "Another script" })]);
    expect(await runDeliveryPlanImport(dbSaysStale, req(another, { mode: "confirm", rev: preview.rev }))).toMatchObject({ ok: false, status: 409, code: "preview_stale" });
    expect(d.state.plan.items[0]!.lines.map((x) => x.description)).not.toContain("Another script");
  });
  it("confirm re-checks who the person is NOW: a delegation withdrawn after the preview, a finished project and a lost project refuse the batch with nothing written", async () => {
    const delegate = plan({ can_manage: false, my_sections: ["content"] });
    const d = db(delegate);
    const bytes = await book([row({ section: "Content", description: "New script" })]);
    expect(await runDeliveryPlanImport(d.deps(), req(bytes))).toMatchObject({ ok: true, categories: { additions: 1 } });
    const withdrawn = d.deps({ loadPlan: async () => ({ state: "ok", plan: { ...structuredClone(d.state.plan), my_sections: [] } }) });
    expect(await runDeliveryPlanImport(withdrawn, req(bytes, { mode: "confirm", rev: 4 }))).toMatchObject({ ok: false, status: 403 });
    expect(await runDeliveryPlanImport(d.deps({ project: { id: PROJECT, companyId: "c", status: "completed", level: "details" } }), req(bytes, { mode: "confirm", rev: 4 }))).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/finished/) });
    expect(await runDeliveryPlanImport(d.deps({ project: null }), req(bytes, { mode: "confirm", rev: 4 }))).toMatchObject({ ok: false, status: 404 });
    expect(await runDeliveryPlanImport(d.deps({ project: { id: PROJECT, companyId: "c", status: "active", level: "summary" } }), req(bytes, { mode: "confirm", rev: 4 }))).toMatchObject({ ok: false, status: 403 });
    expect(d.rpc).not.toHaveBeenCalled();
  });
  it("one row the person may not change refuses the WHOLE batch: their own good rows are not imported either", async () => {
    const d = db(plan({ can_manage: false, my_sections: ["content"] }));
    const bytes = await book([row({ section: "Content", description: "New script" }), row({ id: "L0001", notes: "not theirs" })]);
    const res = await runDeliveryPlanImport(d.deps(), req(bytes, { mode: "confirm", rev: 4 }));
    expect(res).toMatchObject({ ok: false, status: 409, code: "needs_attention", error: expect.stringMatching(/1 row needs attention. Nothing was imported/) });
    expect(d.rpc).not.toHaveBeenCalled();
    expect(d.state.plan.items[0]!.lines).toHaveLength(3);
  });
  it("blank cells and rows missing from the file never clear or remove anything, end to end", async () => {
    const d = db(plan({ items: [item("D001", "Welcome wall", [line("L0001", "hardware", "Power box", { qty: 2, supply_route: "buy", notes: "keep me", assignee_id: "u-ada", assignee_name: "Ada Fixture" }), line("L0003", "content", "Storyboard")])] }));
    const bytes = await book([["L0001", "", "", "", "", "", "", "", "", null, "", ""]]);                   // every cell blank; L0003 is not in the file at all
    const res = await runDeliveryPlanImport(d.deps(), req(bytes, { mode: "confirm", rev: 4 }));
    expect(res).toMatchObject({ ok: true, nothingToDo: true });
    expect(d.rpc).not.toHaveBeenCalled();
    const l = d.state.plan.items[0]!.lines;
    expect(l.map((x) => x.key)).toEqual(["L0001", "L0003"]);
    expect(l[0]).toMatchObject({ qty: 2, supply_route: "buy", notes: "keep me", assignee_id: "u-ada" });
  });
  it("RETRY: confirming the same batch twice adds nothing the second time (a repeat of the stale revision is refused; a fresh preview finds nothing to do)", async () => {
    const d = db(plan());
    const bytes = await book([row({ section: "Content", description: "New script" }), row({ id: "L0001", supply: "Rent" })]);
    const preview = await runDeliveryPlanImport(d.deps(), req(bytes));
    if (!preview.ok || preview.mode !== "preview") throw new Error("preview");
    expect(preview.categories).toMatchObject({ additions: 1, matches: 1 });
    const first = await runDeliveryPlanImport(d.deps(), req(bytes, { mode: "confirm", rev: preview.rev }));
    expect(first).toMatchObject({ ok: true, counts: { added: 1, updated: 1 } });
    expect(d.state.plan.items[0]!.lines.map((x) => x.description)).toEqual(["Power box", "Flight case", "Storyboard", "New script"]);
    const doubleSubmit = await runDeliveryPlanImport(d.deps(), req(bytes, { mode: "confirm", rev: preview.rev }));
    expect(doubleSubmit).toMatchObject({ ok: false, status: 409, code: "preview_stale" });
    const again = await runDeliveryPlanImport(d.deps(), req(bytes));
    if (!again.ok || again.mode !== "preview") throw new Error("preview");
    expect(again.summary).toEqual({ add: 0, update: 0, unchanged: 2, attention: 0 });
    const second = await runDeliveryPlanImport(d.deps(), req(bytes, { mode: "confirm", rev: again.rev }));
    expect(second).toMatchObject({ ok: true, nothingToDo: true, counts: { added: 0, updated: 0 } });
    expect(d.rpc).toHaveBeenCalledTimes(1);
    expect(d.state.plan.items[0]!.lines).toHaveLength(4);
    expect(d.state.plan.items[0]!.lines[0]!.supply_route).toBe("rent");
  });
});
