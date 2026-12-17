import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

import { applySheetEdits } from "./projectsSheet";
import { extras, ids, line, plan } from "@/lib/projects/delivery-plan/sheet/sheet-fixtures";
import type { DeliveryPlan } from "@/lib/projects/delivery-plan/model";
import type { SheetAdd, SheetEdit } from "@/lib/projects/delivery-plan/sheet/sheet-types";

// Fictional data only. The mocked database answers by function name; `calls` lists what was sent.
let current: DeliveryPlan;
let answers: Record<string, (args: Record<string, unknown>) => { data?: unknown; error?: { code?: string; message: string } | null }>;
const calls = () => rpc.mock.calls.filter(([n]) => n !== "proj_dp_plan" && n !== "proj_dp_os_extras").map(([n, a]) => [n, a] as [string, Record<string, unknown>]);
const upd = (o: { id?: string; field: string; value: string | number | null; target?: "item" | "line"; targetId?: string; v?: number }): SheetEdit => ({ id: o.id ?? o.field, kind: "update", target: o.target ?? "line", targetId: o.targetId ?? ids.l1, field: o.field as never, value: o.value, expectedVersion: o.v ?? 2 });
const run = (edits: SheetEdit[]) => applySheetEdits({ projectId: ids.p, edits });
let naLangs: { item_id: string; language: "en" | "ar"; applicable: boolean }[] = [];
const by = (r: Awaited<ReturnType<typeof run>>, id: string) => r.results.find((x) => x.id === id)!;

beforeEach(() => {
  current = plan();
  answers = {};
  naLangs = [];
  revalidatePath.mockReset();
  rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "proj_dp_plan") return { data: current, error: null };
    if (name === "proj_dp_os_extras") return { data: extras({ item_langs: naLangs, line_ext: [{ line_id: ids.l3, language: "ar", verified_at: null, verified_by_name: null, verified_note: null }] }), error: null };
    const a = answers[name];
    return a ? { data: null, error: null, ...a(args) } : { data: { updated: true }, error: null };
  });
});

describe("protection comes first, before any database call", () => {
  it("a released row, read-only or unknown fields and an earlier-plan row are protected and nothing is sent", async () => {
    const r = await run([upd({ id: "a", field: "qty", value: 3, targetId: ids.l2, v: 1 }), upd({ id: "b", field: "progress", value: "done" }), upd({ id: "c", field: "released_at", value: "2027-01-01" }), upd({ id: "d", field: "description", value: "x", targetId: ids.l4, v: 1 })]);
    expect(r.results.map((x) => [x.id, x.status])).toEqual([["a", "protected"], ["b", "protected"], ["c", "protected"], ["d", "protected"]]);
    expect(calls()).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it("a released activation is protected; an activation field on a line target is protected", async () => {
    current = plan({ items: [{ ...plan().items[0]!, released_at: "2027-01-01" }] });
    const r = await run([upd({ id: "a", field: "zone", value: "Z", target: "item", targetId: ids.i1, v: 3 }), upd({ id: "b", field: "zone", value: "Z" })]);
    expect(r.results.map((x) => x.status)).toEqual(["protected", "protected"]);
    expect(calls()).toEqual([]);
  });
  it("the client is not trusted about the section: supply on content, language on hardware", async () => {
    const r = await run([upd({ id: "a", field: "supply", value: "buy", targetId: ids.l3, v: 5 }), upd({ id: "b", field: "language", value: "en" })]);
    expect(r.results.map((x) => x.status)).toEqual(["protected", "protected"]);
  });
  it("a delegate cannot change another section or the activation: denied before the database", async () => {
    current = plan({ can_manage: false, my_sections: ["content"] });
    const r = await run([upd({ id: "a", field: "qty", value: 3 }), upd({ id: "b", field: "zone", value: "Z", target: "item", targetId: ids.i1, v: 3 }), upd({ id: "c", field: "notes", value: "ok", targetId: ids.l3, v: 5 })]);
    expect(r.results.map((x) => x.status)).toEqual(["denied", "denied", "saved"]);
    expect(calls()).toHaveLength(1);
  });
});

describe("validation is the shared entry rules, again on the server", () => {
  it("refuses bad, blank and mistyped values; a blank is not a clear; null is", async () => {
    const r = await run([upd({ id: "a", field: "qty", value: -2 }), upd({ id: "b", field: "description", value: "   " }), upd({ id: "c", field: "start", value: "31/02/2027" }), upd({ id: "d", field: "assignee", value: "Cara" }), upd({ id: "e", field: "description", value: null }), upd({ id: "f", field: "notes", value: null })]);
    expect(r.results.map((x) => x.status)).toEqual(["invalid", "invalid", "invalid", "invalid", "invalid", "saved"]);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]![1].p_fields).toEqual({ notes: null });
  });
  it("a malformed edit or too many edits are answered without touching the plan", async () => {
    expect((await run([{ nope: 1 } as never])).results[0]).toMatchObject({ status: "invalid" });
    const many = Array.from({ length: 201 }, (_, i) => upd({ id: `e${i}`, field: "notes", value: "x" }));
    expect((await run(many)).error).toMatch(/at most 200/);
    expect((await applySheetEdits({ projectId: "nope", edits: [] })).error).toBeTruthy();
  });
});

describe("saving, versions and conflicts", () => {
  it("edits of one row against one version travel in one call and come back saved with the new version", async () => {
    const r = await run([upd({ id: "a", field: "qty", value: 4 }), upd({ id: "b", field: "notes", value: "Handle with care" }), upd({ id: "c", field: "supply", value: "buy" })]);
    expect(calls()).toEqual([["proj_dp_save_line", { p_item_id: ids.i1, p_line_id: ids.l1, p_fields: { qty: 4, notes: "Handle with care", supply_route: "buy" }, p_expected_version: 2 }]]);
    expect(r.results).toEqual([{ id: "a", status: "saved", version: 3 }, { id: "b", status: "saved", version: 3 }, { id: "c", status: "saved", version: 3 }]);
    expect(revalidatePath).toHaveBeenCalled();
  });
  it("an activation edit goes to proj_dp_save_item with its own version", async () => {
    const r = await run([upd({ id: "z", field: "zone", value: "Atrium", target: "item", targetId: ids.i1, v: 3 })]);
    expect(calls()).toEqual([["proj_dp_save_item", { p_project_id: ids.p, p_item_id: ids.i1, p_fields: { zone: "Atrium" }, p_expected_version: 3 }]]);
    expect(r.results[0]).toEqual({ id: "z", status: "saved", version: 4 });
  });
  it("a stale version is a conflict that carries the server's CURRENT value and version, and nothing is written", async () => {
    current = plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l1, qty: 9, version: 4, notes: "theirs" })] }] });
    const r = await run([upd({ id: "a", field: "qty", value: 3, v: 2 }), upd({ id: "b", field: "notes", value: "mine", v: 2 })]);
    expect(by(r, "a")).toEqual({ id: "a", status: "conflict", message: expect.any(String), current: { value: 9, label: "9" }, currentVersion: 4 });
    expect(by(r, "b")).toMatchObject({ status: "conflict", current: { value: "theirs", label: "theirs" }, currentVersion: 4 });
    expect(calls()).toEqual([]);
  });
  it("a version race the database catches (40001) is also a conflict, from a fresh read", async () => {
    answers.proj_dp_save_line = () => ({ error: { code: "40001", message: "This line was changed by someone else. Reload and try again" } });
    const r = await run([upd({ id: "a", field: "qty", value: 3 })]);
    expect(r.results[0]).toMatchObject({ status: "conflict", currentVersion: 2 });
    expect(rpc.mock.calls.filter(([n]) => n === "proj_dp_plan")).toHaveLength(2);
  });
  it("a language conflict names the current language", async () => {
    current = plan({ items: [{ ...plan().items[0]!, lines: [line({ id: ids.l3, section: "content", version: 6, supply_route: null })] }] });
    const r = await run([upd({ id: "a", field: "language", value: "en", targetId: ids.l3, v: 5 })]);
    expect(r.results[0]).toMatchObject({ status: "conflict", current: { value: "ar", label: "Arabic" }, currentVersion: 6 });
  });
  it("language goes through proj_dp_set_line_language", async () => {
    const r = await run([upd({ id: "a", field: "language", value: "ar", targetId: ids.l3, v: 5 })]);
    expect(calls()).toEqual([["proj_dp_set_line_language", { p_line_id: ids.l3, p_language: "ar", p_expected: "*" }]]);
    expect(r.results[0]).toMatchObject({ status: "saved" });
  });
  it("sends the language the cell showed, so a second tab's change is refused rather than overwritten", async () => {
    const e = upd({ id: "a", field: "language", value: "ar", targetId: ids.l3, v: 5 });
    await run([{ ...e, expectedValue: "en" } as typeof e]);
    expect(calls()).toEqual([["proj_dp_set_line_language", { p_line_id: ids.l3, p_language: "ar", p_expected: "en" }]]);
    await run([{ ...e, expectedValue: null } as typeof e]);
    expect(calls().at(-1)).toEqual(["proj_dp_set_line_language", { p_line_id: ids.l3, p_language: "ar", p_expected: "" }]);
  });
});

describe("database refusals and independence", () => {
  it("one bad edit never blocks the others: one answer per edit, matched by its id", async () => {
    answers.proj_dp_save_line = (a) => ((a.p_fields as Record<string, unknown>).qty === 3 ? { error: { code: "22023", message: "The quantity must be more than zero" } } : {});
    const r = await run([upd({ id: "a", field: "qty", value: 3 }), upd({ id: "b", field: "description", value: "Panel", targetId: ids.l3, v: 5 }), upd({ id: "c", field: "qty", value: -1 })]);
    expect([by(r, "a").status, by(r, "b").status, by(r, "c").status]).toEqual(["invalid", "saved", "invalid"]);
    expect(r.results).toHaveLength(3);
  });
  it("a refused group of several cells is retried cell by cell so one bad cell does not take the others down", async () => {
    answers.proj_dp_save_line = (a) => { const f = a.p_fields as Record<string, unknown>; return "notes" in f && Object.keys(f).length > 1 ? { error: { code: "22023", message: "bad" } } : "notes" in f ? { error: { code: "22023", message: "That note is not allowed" } } : {}; };
    const r = await run([upd({ id: "a", field: "qty", value: 3 }), upd({ id: "b", field: "notes", value: "x" })]);
    expect(by(r, "a").status).toBe("saved");
    expect(by(r, "b")).toMatchObject({ status: "invalid", message: "That note is not allowed" });
    expect(calls()).toHaveLength(3);
  });
  it("42501 is denied; a completed project is protected; anything else is an error in words", async () => {
    answers.proj_dp_save_line = () => ({ error: { code: "42501", message: "Only the Project Manager, or the person this section was delegated to, can change this section" } });
    expect((await run([upd({ field: "qty", value: 3 })])).results[0]).toMatchObject({ status: "denied", message: expect.stringMatching(/Project Manager/) });
    answers.proj_dp_save_line = () => ({ error: { code: "23514", message: "A completed project is read-only. Reopen it first" } });
    expect((await run([upd({ field: "qty", value: 3 })])).results[0]).toMatchObject({ status: "protected", message: expect.stringMatching(/read-only/) });
    answers.proj_dp_save_line = () => ({ error: { message: "TimeoutError: signal timed out" } });
    expect((await run([upd({ field: "qty", value: 3 })])).results[0]).toMatchObject({ status: "error", message: expect.stringMatching(/did not finish in time/) });
  });
  it("a database that turns a change into a proposal is reported as protected, never as saved", async () => {
    answers.proj_dp_save_line = () => ({ data: { id: ids.l1, proposed: "chg" } });
    expect((await run([upd({ field: "qty", value: 3 })])).results[0]).toMatchObject({ status: "protected" });
  });
  it("an outsider or a signed-out caller is denied for every edit, and nothing is written", async () => {
    rpc.mockImplementation(async () => ({ data: null, error: { code: "P0002", message: "Project not found" } }));
    const r = await run([upd({ id: "a", field: "qty", value: 3 }), upd({ id: "b", field: "notes", value: "x" })]);
    expect(r.results.map((x) => x.status)).toEqual(["denied", "denied"]);
    rpc.mockImplementation(async () => ({ data: null, error: { code: "42501", message: "permission denied for function proj_dp_plan" } }));
    expect((await run([upd({ id: "a", field: "qty", value: 3 })])).results[0]).toMatchObject({ status: "denied" });
    expect(rpc.mock.calls.every(([n]) => n === "proj_dp_plan")).toBe(true);
  });
  it("the plan is read once per call (twice only to answer a version race)", async () => {
    await run([upd({ id: "a", field: "qty", value: 3 }), upd({ id: "b", field: "notes", value: "n", targetId: ids.l3, v: 5 }), upd({ id: "c", field: "zone", value: "Z", target: "item", targetId: ids.i1, v: 3 })]);
    expect(rpc.mock.calls.filter(([n]) => n === "proj_dp_plan")).toHaveLength(1);
  });
});

describe("new rows", () => {
  const add = (key: string, description: string, extra: Record<string, string | number | null> = {}): SheetAdd => ({ kind: "add", itemId: ids.i1, section: "hardware", clientKey: key, fields: { description, ...extra } });
  it("several adds of one activation and section are ONE all-or-nothing call", async () => {
    answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6"], created: 2, existing: 0 } });
    const r = await run([add("k1", "Panel A", { qty: 2, supply: "buy" }), add("k2", "Panel B")]);
    expect(calls()).toEqual([["proj_dp_add_lines", { p_item_id: ids.i1, p_section: "hardware", p_rows: [{ description: "Panel A", qty: 2, supply_route: "buy" }, { description: "Panel B" }], p_chain: false }]]);
    expect(r.results).toEqual([{ id: "k1", status: "saved", lineId: ids.l5, existing: false }, { id: "k2", status: "saved", lineId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6", existing: false }]);
  });
  it("a refused batch refuses every row of it (and names the row), but not the updates beside it", async () => {
    answers.proj_dp_add_lines = () => ({ error: { code: "22023", message: "Row 2: The quantity must be more than zero" } });
    const r = await run([add("k1", "Panel A"), add("k2", "Panel B"), upd({ id: "u", field: "notes", value: "fine" })]);
    expect(by(r, "k1")).toMatchObject({ status: "invalid", message: "Row 2: The quantity must be more than zero" });
    expect(by(r, "k2")).toMatchObject({ status: "invalid" });
    expect(by(r, "u").status).toBe("saved");
  });
  it("is idempotent: the same clientKey twice is one row, and an exact retry of a saved row is 'existing' without a database call", async () => {
    answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 1, existing: 0 } });
    const r = await run([add("k1", "Panel A"), add("k1", "Panel A")]);
    expect((calls()[0]![1].p_rows as unknown[])).toHaveLength(1);
    expect(r.results).toEqual([{ id: "k1", status: "saved", lineId: ids.l5, existing: false }]);
    rpc.mockClear();
    const again = await run([add("k9", " FICTIONAL display ", { qty: 2 })]);
    expect(calls()).toEqual([]);
    expect(again.results).toEqual([{ id: "k9", status: "saved", lineId: ids.l1, existing: true }]);
  });
  it("a new row that matches an existing requirement by name never changes it: different values are refused, kept and explained, nothing is sent or retagged", async () => {
    const content = (key: string, description: string, fields: Record<string, string | number | null> = {}): SheetAdd => ({ kind: "add", itemId: ids.i1, section: "content", clientKey: key, fields: { description, ...fields } });
    const r = await run([content("k1", " storyBOARD ", { language: "ar", notes: "arabic notes" })]);
    expect(calls()).toEqual([]);
    expect(r.results[0]).toMatchObject({ id: "k1", status: "invalid" });
    expect((r.results[0] as { message: string }).message).toMatch(/already exists.*distinct name.*Your values are kept/s);
  });
  it("same-batch rows: identical duplicates are one requirement, different ones refuse the later row, the first is saved with its own language", async () => {
    answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 1, existing: 0 } });
    const content = (key: string, description: string, fields: Record<string, string | number | null> = {}): SheetAdd => ({ kind: "add", itemId: ids.i1, section: "content", clientKey: key, fields: { description, ...fields } });
    const r = await run([content("a", "Launch video", { language: "en", notes: "n1" }), content("b", " launch VIDEO ", { language: "en", notes: "n1" }), content("c", "LAUNCH video", { language: "ar", notes: "n2" })]);
    expect(calls().map(([n]) => n)).toEqual(["proj_dp_add_lines", "proj_dp_set_line_language"]);
    expect((calls()[0]![1].p_rows as unknown[])).toHaveLength(1);
    expect(calls()[1]![1]).toEqual({ p_line_id: ids.l5, p_language: "en", p_expected: "" });
    expect(by(r, "a")).toMatchObject({ status: "saved", lineId: ids.l5, existing: false });
    expect(by(r, "b")).toMatchObject({ status: "saved", lineId: ids.l5, existing: true });
    expect(by(r, "c")).toMatchObject({ status: "invalid" });
  });
  it("a requirement that appears while saving gets no language from here and the row says so", async () => {
    answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 0, existing: 1 } });
    const r = await run([{ kind: "add", itemId: ids.i1, section: "content", clientKey: "k", fields: { description: "Brand new", language: "ar" } }]);
    expect(calls().map(([n]) => n)).toEqual(["proj_dp_add_lines"]);
    expect(r.results[0]).toMatchObject({ status: "partial", lineId: ids.l5, message: expect.stringMatching(/already exists.*not applied.*Do not add it again/s) });
  });
  it("a language marked not applicable is caught before insertion: nothing is saved untagged, values are kept, the valid row saves once", async () => {
    naLangs = [{ item_id: ids.i1, language: "ar", applicable: false }];
    answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 1, existing: 0 } });
    const c = (key: string, d: string, language: string | null): SheetAdd => ({ kind: "add", itemId: ids.i1, section: "content", clientKey: key, fields: { description: d, notes: "n", ...(language ? { language } : {}) } });
    const r = await run([c("a", "Arabic trailer", "ar"), c("b", "Valid extra clip", null)]);
    expect(by(r, "a")).toMatchObject({ status: "invalid", message: expect.stringMatching(/not applicable.*not added.*Your values are kept/s) });
    expect(by(r, "b")).toMatchObject({ status: "saved", lineId: ids.l5 });
    const adds = calls().filter(([n]) => n === "proj_dp_add_lines");
    expect(adds).toHaveLength(1);
    expect((adds[0]![1].p_rows as { description: string }[]).map((x) => x.description)).toEqual(["Valid extra clip"]);
    expect(calls().some(([n]) => n === "proj_dp_set_line_language")).toBe(false);
  });
  describe("a save that renames a row and adds rows together judges the additions against the plan as it now is", () => {
    const rename = (to: string) => { answers.proj_dp_save_line = () => { current = plan(); const it0 = current.items[0]!; it0.lines = it0.lines.map((l) => (l.id === ids.l3 ? { ...l, description: to, version: l.version + 1 } : l)); return {}; }; };
    const addC = (key: string, d: string, language: string | null, notes?: string): SheetAdd => ({ kind: "add", itemId: ids.i1, section: "content", clientKey: key, fields: { description: d, ...(notes ? { notes } : {}), ...(language ? { language } : {}) } });
    const planReads = () => rpc.mock.calls.filter(([n]) => n === "proj_dp_plan").length;
    it("keeps a conflicting new row staged (invalid), never retags the renamed row, and still saves the distinct row with its language", async () => {
      rename("Trailer");
      answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 1, existing: 0 } });
      const r = await run([upd({ field: "description", value: "Trailer", targetId: ids.l3, v: 5 }), addC("a", "Trailer", "ar", "Arabic notes"), addC("b", "End card", "ar", "end note")]);
      expect(by(r, "a")).toMatchObject({ status: "invalid", message: expect.stringMatching(/already exists.*Your values are kept/s) });
      expect(by(r, "b")).toMatchObject({ status: "saved", lineId: ids.l5, existing: false });
      const adds = calls().filter(([n]) => n === "proj_dp_add_lines");
      expect(adds).toHaveLength(1);
      expect((adds[0]![1].p_rows as { description: string }[]).map((x) => x.description)).toEqual(["End card"]);
      expect(calls().filter(([n]) => n === "proj_dp_set_line_language")).toEqual([["proj_dp_set_line_language", { p_line_id: ids.l5, p_language: "ar", p_expected: "" }]]);
      expect(planReads()).toBe(2);                                   // the plan once at the start and once after the rename: one fresh read, not one per row
    });
    it("a name freed by a rename in the same save can be added again and really is inserted", async () => {
      rename("Trailer");
      answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 1, existing: 0 } });
      const r = await run([upd({ field: "description", value: "Trailer", targetId: ids.l3, v: 5 }), addC("a", "Storyboard", "ar")]);
      expect(by(r, "a")).toMatchObject({ status: "saved", lineId: ids.l5, existing: false });
      expect(calls().filter(([n]) => n === "proj_dp_add_lines")).toHaveLength(1);
      expect(calls().some(([n, a]) => n === "proj_dp_set_line_language" && a.p_line_id === ids.l5)).toBe(true);
    });
    it("without an edit in the same save the plan is read once", async () => {
      answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 1, existing: 0 } });
      await run([addC("a", "End card", null)]);
      expect(planReads()).toBe(1);
    });
  });
  it("a language failure is reported on that row only", async () => {
    answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6"], created: 2, existing: 0 } });
    answers.proj_dp_set_line_language = () => ({ error: { code: "23514", message: "That language is marked not applicable for this activation" } });
    const c = (key: string, d: string, language: string | null): SheetAdd => ({ kind: "add", itemId: ids.i1, section: "content", clientKey: key, fields: { description: d, ...(language ? { language } : {}) } });
    const r = await run([c("a", "One", "ar"), c("b", "Two", null)]);
    expect(by(r, "a")).toMatchObject({ status: "partial", lineId: ids.l5, message: expect.stringMatching(/saved .*WITHOUT its language.*Do not add it again/s) });
    expect(by(r, "b")).toMatchObject({ status: "saved" });
    expect((by(r, "b") as { note?: string }).note).toBeUndefined();
  });
  it("needs a name, a current section the caller may edit, and no activation or unknown fields", async () => {
    const r = await run([
      add("a", "  "), { ...add("b", "x"), section: "programming" }, { ...add("c", "x"), section: "content", fields: { description: "x", supply: "buy" } } as SheetEdit,
      { ...add("d", "x"), fields: { description: "x", zone: "Z" } } as SheetEdit, { ...add("e", "x"), itemId: ids.p },
    ]);
    expect(r.results.map((x) => x.status)).toEqual(["invalid", "protected", "protected", "protected", "error"]);
    expect(calls()).toEqual([]);
  });
  it("a delegate may add only to their own section", async () => {
    current = plan({ can_manage: false, my_sections: ["content"] });
    const r = await run([add("a", "Panel A"), { ...add("b", "Moodboard"), section: "content" }]);
    expect(r.results.map((x) => x.status)).toEqual(["denied", "saved"]);
  });
  it("sets the language of an added content row through the language function", async () => {
    answers.proj_dp_add_lines = () => ({ data: { lines: [ids.l5], created: 1, existing: 0 } });
    await run([{ kind: "add", itemId: ids.i1, section: "content", clientKey: "k", fields: { description: "Moodboard", language: "ar" } }]);
    expect(calls().map(([n]) => n)).toEqual(["proj_dp_add_lines", "proj_dp_set_line_language"]);
    expect(calls()[1]![1]).toEqual({ p_line_id: ids.l5, p_language: "ar", p_expected: "" });
  });
});
