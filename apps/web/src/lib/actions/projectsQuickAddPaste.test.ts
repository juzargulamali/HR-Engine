import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
let ctx: unknown = { userId: "u-ada" };
let view: unknown = null;
let planRead: unknown = null;
vi.mock("@/lib/projects/context", () => ({ getProjectsContext: async () => ctx }));
vi.mock("@/lib/projects/data", () => ({ loadProjectView: async () => view, memberOptions: (v: { people: { user_id: string; full_name: string }[] }) => v.people.map((p) => ({ id: p.user_id, name: p.full_name })) }));
vi.mock("@/lib/projects/delivery-plan/data", () => ({ loadDeliveryPlan: async () => planRead }));

import { confirmPastedLines, previewPastedLines, type PasteRequest } from "./projectsQuickAddPaste";

/** Fictional project, people and plan. */
const P = "11111111-1111-4111-8111-111111111111";
const I = "33333333-3333-4333-8333-333333333333";
const member = (over: Record<string, unknown> = {}) => ({ level: "details", project: { id: P, status: "active" }, people: [{ user_id: "u-ada", full_name: "Ada Fixture" }], ...over });
const line = (key: string, section: string, description: string, released = false) => ({ id: `id-${key}`, key, section, description, qty: null, released_at: released ? "2027-01-01T00:00:00Z" : null });
const plan = (over: Record<string, unknown> = {}) => ({
  rev: 5, can_manage: true, my_sections: [], delegations: [], corrections: [], changes: [],
  items: [{ id: I, key: "D001", zone: "", title: "Welcome wall", lines: [line("L0001", "hardware", "Batak unit"), line("L0002", "hardware", "Power box", true)] }], ...over,
});
const req = (over: Partial<PasteRequest> = {}): PasteRequest => ({ projectId: P, itemId: I, text: "Batak unit\t4\nFlight case\t2\nFlight case\t2", columns: ["description", "qty"], firstRowIsHeader: null, defaultSection: "hardware", ...over });

beforeEach(() => {
  ctx = { userId: "u-ada" }; view = member(); planRead = { state: "ok", plan: plan() };
  rpc.mockReset().mockImplementation(async (fn: string) => (fn === "proj_dp_add_lines" ? { data: { lines: ["new-1"], created: 1, existing: 0 }, error: null } : { data: {}, error: null }));
  revalidatePath.mockReset();
});

describe("preview: writes nothing, says what would happen", () => {
  it("returns the plan revision and sorts rows into matches, additions and duplicates", async () => {
    const r = await previewPastedLines(req());
    expect(r).toMatchObject({ ok: true, rev: 5, itemLabel: "Welcome wall" });
    if (!r.ok) throw new Error();
    expect(r.plan.counts).toEqual({ additions: 1, matches: 1, duplicates: 1, invalid: 0, protected: 0 });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuses, in words, the signed out, an outsider, a summary-only viewer, a finished project, an unreadable plan", async () => {
    ctx = null; expect(await previewPastedLines(req())).toMatchObject({ ok: false, error: expect.stringMatching(/Sign in/) });
    ctx = { userId: "u" }; view = null; expect(await previewPastedLines(req())).toMatchObject({ ok: false, error: "Project not found." });
    view = member({ level: "summary" }); expect(await previewPastedLines(req())).toMatchObject({ ok: false, error: expect.stringMatching(/people working on this project/) });
    view = member({ project: { id: P, status: "completed" } }); expect(await previewPastedLines(req())).toMatchObject({ ok: false, error: expect.stringMatching(/finished/) });
    view = member();
    planRead = { state: "error" }; expect(await previewPastedLines(req())).toMatchObject({ ok: false, error: expect.stringMatching(/Could not load the Delivery plan/) });
    planRead = { state: "denied" }; expect(await previewPastedLines(req())).toMatchObject({ ok: false, error: expect.stringMatching(/cannot open/) });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a malformed request and an activation that is gone are refused", async () => {
    expect(await previewPastedLines(req({ itemId: "nope" }))).toMatchObject({ ok: false });
    expect(await previewPastedLines(req({ itemId: "44444444-4444-4444-8444-444444444444" }))).toMatchObject({ ok: false, error: expect.stringMatching(/no longer in the plan/) });
  });
});

describe("confirm: re-reads the plan and the person's rights, then sends only the additions", () => {
  it("adds the true additions through proj_dp_add_lines, never the matches or duplicates, and refreshes the pages", async () => {
    const r = await confirmPastedLines({ ...req(), rev: 5 });
    expect(r).toMatchObject({ ok: true, added: 1 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("proj_dp_add_lines", { p_item_id: I, p_section: "hardware", p_rows: [{ description: "Flight case", qty: 2 }], p_chain: false });
    expect(revalidatePath).toHaveBeenCalled();
    if (r.ok) expect(r.notice).toMatch(/1 new requirement added; 2 were already in the plan or repeated, so nothing was added twice/);
  });
  it("a stale revision is refused before anything is written", async () => {
    planRead = { state: "ok", plan: plan({ rev: 6 }) };
    expect(await confirmPastedLines({ ...req(), rev: 5 })).toMatchObject({ ok: false, stale: true, error: expect.stringMatching(/plan changed after this preview/) });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a missing revision means the paste was never previewed", async () => {
    expect(await confirmPastedLines({ ...req(), rev: undefined as never })).toMatchObject({ ok: false, error: expect.stringMatching(/Preview the paste first/) });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("RETRY: after the first confirm the plan holds the rows, so the same paste adds nothing and does not call the database", async () => {
    await confirmPastedLines({ ...req(), rev: 5 });
    rpc.mockClear();
    planRead = { state: "ok", plan: plan({ rev: 6, items: [{ id: I, key: "D001", zone: "", title: "Welcome wall", lines: [line("L0001", "hardware", "Batak unit"), line("L0002", "hardware", "Power box", true), line("L0003", "hardware", "Flight case")] }] }) };
    const again = await confirmPastedLines({ ...req(), rev: 6 });
    expect(again).toMatchObject({ ok: true, added: 0, notice: expect.stringMatching(/Nothing to add/) });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("RETRY after a dropped connection (the plan never showed the rows): the database treats the same name as the same line, so nothing is added twice", async () => {
    rpc.mockResolvedValue({ data: { lines: ["l-3"], created: 0, existing: 1 }, error: null });
    const r = await confirmPastedLines({ ...req(), rev: 5 });
    expect(r).toMatchObject({ ok: true, added: 0, existing: 1 });
  });
  it("any invalid cell refuses the whole paste: nothing is sent, not even the good rows", async () => {
    const r = await confirmPastedLines({ ...req({ text: "Flight case\t2\nWall\tmany" }), rev: 5 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/One problem stops this paste/) });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a section this person cannot edit refuses the whole paste (other-section denial), even if their own rows are fine", async () => {
    planRead = { state: "ok", plan: plan({ can_manage: false, my_sections: ["content"] }) };
    const r = await confirmPastedLines({ ...req({ text: "Requirement\tSection\nStoryboard\tContent\nPower box 2\tHardware" }), rev: 5 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/stops this paste/) });
    expect(rpc).not.toHaveBeenCalled();
    const own = await confirmPastedLines({ ...req({ text: "Storyboard", defaultSection: "content" }), rev: 5 });
    expect(own).toMatchObject({ ok: true });
    expect(rpc).toHaveBeenCalledWith("proj_dp_add_lines", expect.objectContaining({ p_section: "content" }));
  });
  it("an outsider or restricted (summary-only) person and a completed project are refused with nothing written", async () => {
    view = null; expect(await confirmPastedLines({ ...req(), rev: 5 })).toMatchObject({ ok: false });
    view = member({ level: "summary" }); expect(await confirmPastedLines({ ...req(), rev: 5 })).toMatchObject({ ok: false });
    view = member({ project: { id: P, status: "archived" } }); expect(await confirmPastedLines({ ...req(), rev: 5 })).toMatchObject({ ok: false, error: expect.stringMatching(/finished/) });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("sets the language tag only on the lines that were just added, in the order sent, and never on a row without one", async () => {
    rpc.mockImplementation(async (fn: string) => (fn === "proj_dp_add_lines" ? { data: { lines: ["n-1", "n-2", "n-3"], created: 3, existing: 0 }, error: null } : { data: {}, error: null }));
    const r = await confirmPastedLines({ ...req({ text: "Requirement\tLanguage\nArabic script\tArabic\nUntagged\t\nIntro\tEnglish", defaultSection: "content" }), rev: 5 });
    expect(r).toMatchObject({ ok: true, added: 3 });
    const tags = rpc.mock.calls.filter((c) => c[0] === "proj_dp_set_line_language").map((c) => c[1]);
    expect(tags).toEqual([{ p_line_id: "n-1", p_language: "ar", p_expected: "" }, { p_line_id: "n-3", p_language: "en", p_expected: "" }]);
  });
  it("a database refusal is said in words and nothing is claimed to have been added", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Only the Project Manager, or the person this section was delegated to, can change this section", code: "42501" } });
    const r = await confirmPastedLines({ ...req(), rev: 5 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/^Nothing was added\. Only the Project Manager/) });
  });
});
