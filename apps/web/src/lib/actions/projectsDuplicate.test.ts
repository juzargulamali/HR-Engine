import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
let ctx: unknown = { userId: "u-ada" };
let view: unknown = null;
let planRead: unknown = null;
let extrasRead: unknown = null;
vi.mock("@/lib/projects/context", () => ({ getProjectsContext: async () => ctx }));
vi.mock("@/lib/projects/data", () => ({ loadProjectView: async () => view }));
vi.mock("@/lib/projects/delivery-plan/data", () => ({ loadDeliveryPlan: async () => planRead }));
vi.mock("@/lib/projects/delivery-plan/os-data", () => ({ loadOsExtras: async () => extrasRead }));

import { duplicateActivationStructure } from "./projectsDuplicate";

/** Fictional. The source activation carries EVERYTHING that must not be copied, so the test can prove none of it is sent. */
const P = "11111111-1111-4111-8111-111111111111";
const SRC = "33333333-3333-4333-8333-333333333333";
const KEY = "55555555-5555-4555-8555-555555555555";
const ADA = "66666666-6666-4666-8666-666666666666";
const BEN = "77777777-7777-4777-8777-777777777777";
const released = "2027-01-01T00:00:00Z";
const source = {
  id: SRC, key: "D001", zone: "Entrance", title: "Welcome wall", specs: "3 m x 2 m", qty: 2, owner_id: ADA, owner_name: "Ada Fixture", needed_by: "2027-03-01", image_file_id: "f-image", released_at: released, version: 4, sort_order: 0,
  lines: [
    { id: "l1", key: "L0001", section: "hardware", description: "LED panels", qty: 24, inv_item_id: "s-led", inv_item_name: "LED panel", assignee_id: BEN, assignee_name: "Ben Sample", needed_by: "2027-02-20", start_date: "2027-02-01", notes: "Spare modules", released_at: released, version: 3, supply_route: "buy", milestone_id: "m1", plan_depends_on: [{ line_id: "x" }], task: { id: "t1", status: "done" }, equipment: { request_id: "r1", reserved: 24, dispatched: 24 }, task_pending: { fields: {} } },
    { id: "l2", key: "L0002", section: "content", description: "Welcome animation", qty: null, inv_item_id: null, assignee_id: ADA, assignee_name: "Ada Fixture", needed_by: null, notes: null, released_at: released, version: 1, task: { id: "t2", status: "in_progress" }, equipment: null },
    { id: "l3", key: "L0003", section: "content", description: "Arabic script", qty: null, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: "Right to left", released_at: null, version: 1, task: null, equipment: null },
  ],
};
const plan = (over: Record<string, unknown> = {}) => ({ rev: 9, can_manage: true, my_sections: [], delegations: [], items: [source], corrections: [{ id: "c1" }], changes: [{ id: "ch1" }], ...over });
const member = (over: Record<string, unknown> = {}) => ({ level: "details", project: { id: P, status: "active" }, ...over });
const fd = (o: Record<string, string> = {}, keep: string[] = []) => { const f = new FormData(); for (const [k, v] of Object.entries({ projectId: P, itemId: SRC, clientKey: KEY, attempt: "1", title: "Welcome wall (copy)", ...o })) f.append(k, v); for (const k of keep) f.append("keepName", k); return f; };
const EXT = { state: "ok", extras: { rev: 1, scope: [], item_langs: [], inputs: [{ id: "in1" }], file_links: [{ id: "fl1" }], line_ext: [{ line_id: "l3", language: "ar", verified_at: "2027-01-02", verified_by_name: "Ada", verified_note: "ok" }, { line_id: "l2", language: "en", verified_at: null, verified_by_name: null, verified_note: null }] } };

let created: string[];
beforeEach(() => {
  ctx = { userId: "u-ada" }; view = member(); planRead = { state: "ok", plan: plan() }; extrasRead = EXT; created = [];
  revalidatePath.mockReset();
  rpc.mockReset().mockImplementation(async (fn: string, a: Record<string, unknown>) => {
    if (fn === "proj_dp_save_item") return { data: { id: "NEW-ITEM", created: true }, error: null };
    if (fn === "proj_dp_add_lines") { const rows = a.p_rows as unknown[]; const ids = rows.map((_, n) => `new-${a.p_section}-${n}`); created.push(...ids); return { data: { lines: ids, created: rows.length, existing: 0 }, error: null }; }
    return { data: { id: "x" }, error: null };
  });
});
const calls = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1] as Record<string, unknown>);

describe("what is copied", () => {
  it("the structure only, as drafts, through the screen's own functions", async () => {
    const r = await duplicateActivationStructure({ error: null }, fd());
    expect(r.error).toBeNull();
    expect(r.id).toBe("NEW-ITEM");
    expect(calls("proj_dp_save_item")).toEqual([{ p_project_id: P, p_item_id: null, p_fields: { zone: "Entrance", title: "Welcome wall (copy)", specs: "3 m x 2 m", qty: 2 }, p_expected_version: null, p_source: "screen" }]);
    expect(calls("proj_dp_add_lines")).toEqual([
      { p_item_id: "NEW-ITEM", p_section: "hardware", p_rows: [{ description: "LED panels", qty: 24, notes: "Spare modules", supply_route: "buy" }], p_chain: false },
      { p_item_id: "NEW-ITEM", p_section: "content", p_rows: [{ description: "Welcome animation" }, { description: "Arabic script", notes: "Right to left" }], p_chain: false },
    ]);
    expect(calls("proj_dp_set_line_language")).toEqual([{ p_line_id: "new-content-0", p_language: "en" }, { p_line_id: "new-content-1", p_language: "ar" }]);
    expect(r.notice).toMatch(/Copied “Welcome wall” as “Welcome wall \(copy\)”: 3 of 3 requirements added as drafts\. Nothing was released/);
  });
  it("NONE of the omitted things exists on the copy: no approval, hold, equipment or stock link, file or image, task link, released state, input, output version, verification, history, date or owner", async () => {
    await duplicateActivationStructure({ error: null }, fd());
    // only these functions are ever called
    expect([...new Set(rpc.mock.calls.map((c) => c[0]))].sort()).toEqual(["proj_dp_add_lines", "proj_dp_save_item", "proj_dp_set_line_language"]);
    const sent = JSON.stringify(rpc.mock.calls);
    for (const omitted of ["image_file_id", "f-image", "needed_by", "start_date", "inv_item_id", "s-led", "request", "reserved", "dispatched", "task", "released", "milestone", "depends_on", "\"version\"", "verified", "input", "file_link", "owner_id", "assignee_id", "correction", "\"changes\"", "reason", "sort_order", "source_key", ADA, BEN]) {
      expect(sent, omitted).not.toContain(omitted);
    }
    // every line row carries only the five structural keys
    for (const c of calls("proj_dp_add_lines")) for (const row of c.p_rows as Record<string, unknown>[]) expect(Object.keys(row).every((k) => ["description", "qty", "notes", "supply_route"].includes(k))).toBe(true);
    // a line row is never released: the functions create drafts, and release is a different function that is never called
    expect(calls("proj_dp_release")).toEqual([]);
  });
  it("a name is copied only when the person ticked it", async () => {
    await duplicateActivationStructure({ error: null }, fd({}, [ADA, BEN]));
    expect(calls("proj_dp_save_item")[0]!.p_fields).toMatchObject({ owner_id: ADA });
    const rows = calls("proj_dp_add_lines").flatMap((c) => c.p_rows as Record<string, unknown>[]);
    expect(rows.find((r) => r.description === "LED panels")).toMatchObject({ assignee_id: BEN });
    expect(rows.find((r) => r.description === "Welcome animation")).toMatchObject({ assignee_id: ADA });
    rpc.mockClear();
    await duplicateActivationStructure({ error: null }, fd({}, [BEN]));          // owner not ticked
    expect(calls("proj_dp_save_item")[0]!.p_fields).not.toHaveProperty("owner_id");
    expect((await duplicateActivationStructure({ error: null }, fd({}, ["not-an-id"]))).error).toMatch(/Choose the names to keep/);
  });
  it("copies the language tags of the requirements that have one, and says it could not load them rather than copying without", async () => {
    extrasRead = { state: "error" };
    expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/Could not load the language tags.*Nothing was copied/);
    extrasRead = { state: "denied" };
    expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/Could not load the language tags/);
    expect(rpc).not.toHaveBeenCalled();
    extrasRead = { state: "not_installed" };                                    // a database without 2A/2B: the structure is copied, there are no tags
    expect((await duplicateActivationStructure({ error: null }, fd())).error).toBeNull();
    expect(calls("proj_dp_set_line_language")).toEqual([]);
  });
});

describe("who and when", () => {
  it("only the Project Manager creates an activation: a section lead, an outsider, a restricted viewer and a finished project are refused with nothing written", async () => {
    planRead = { state: "ok", plan: plan({ can_manage: false, my_sections: ["content"] }) };
    expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/Only the Project Manager can create an activation/);
    planRead = { state: "ok", plan: plan() };
    view = null; expect((await duplicateActivationStructure({ error: null }, fd())).error).toBe("Project not found.");
    view = member({ level: "summary" }); expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/people working on this project/);
    view = member({ project: { id: P, status: "completed" } }); expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/finished/);
    view = member(); ctx = null; expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/Sign in/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("says it could not load, and copies nothing, when the plan cannot be read", async () => {
    planRead = { state: "error" };
    expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/Could not load the Delivery plan/);
    planRead = { state: "denied" };
    expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/cannot open/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("checks the form first: a name is required, and a source that is gone is said so", async () => {
    expect((await duplicateActivationStructure({ error: null }, fd({ title: "  " }))).error).toMatch(/Name the copy/);
    expect((await duplicateActivationStructure({ error: null }, fd({ itemId: "44444444-4444-4444-8444-444444444444" }))).error).toMatch(/no longer in the plan/);
    expect((await duplicateActivationStructure({ error: null }, fd({ clientKey: "nope" }))).error).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });
  it("the database's own refusal (a stale write, a denial the screen did not foresee) is said in words, and nothing after it is attempted", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Only the Project Manager, a temporary project leader or a founder can change a deliverable", code: "42501" } });
    const r = await duplicateActivationStructure({ error: null }, fd());
    expect(r.error).toMatch(/^Only the Project Manager, a temporary project leader/);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("one copy, however many times it is submitted", () => {
  it("a name that is already taken is refused on the first attempt (it is a different activation), never merged into", async () => {
    planRead = { state: "ok", plan: plan({ items: [source, { ...source, id: "other", key: "D002", title: "Welcome wall (copy)", lines: [] }] }) };
    expect((await duplicateActivationStructure({ error: null }, fd())).error).toMatch(/An activation called “Welcome wall \(copy\)” already exists in Entrance/);
    expect((await duplicateActivationStructure({ error: null }, fd({ title: "welcome WALL" }))).error).toMatch(/different name from the original/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a retry of the same dialog (attempt 2) accepts the existing copy and tops up what is missing; where everything is there, nothing is added twice", async () => {
    planRead = { state: "ok", plan: plan({ items: [source, { ...source, id: "NEW-ITEM", key: "D002", title: "Welcome wall (copy)", lines: [] }] }) };
    rpc.mockImplementation(async (fn: string, a: Record<string, unknown>) => {
      if (fn === "proj_dp_save_item") return { data: { id: "NEW-ITEM", existing: true }, error: null };
      if (fn === "proj_dp_add_lines") { const rows = a.p_rows as unknown[]; return { data: { lines: rows.map((_, n) => `old-${n}`), created: 0, existing: rows.length }, error: null }; }
      return { data: {}, error: null };
    });
    const r = await duplicateActivationStructure({ error: null }, fd({ attempt: "2" }));
    expect(r).toMatchObject({ error: null, id: "NEW-ITEM", notice: expect.stringMatching(/^That copy already existed, so nothing was added twice/) });
    expect(calls("proj_dp_save_item")).toHaveLength(1);
  });
});
