import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), revalidated: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { state.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: state.rpc, from: (...a: unknown[]) => state.from(...a) }) }));
import { assignItem, attachItemFile, decideException, getReviewerNotice, openMarketingHandoff, requestException, seedRequirements, setItemOutcome } from "./fm2Accountability";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S = id(1), I = id(2), U = id(3), F = id(4);
const base = { scope: "project" as const, scopeId: S, itemId: I };
beforeEach(() => { state.rpc.mockReset(); state.from.mockReset(); state.revalidated = []; });

describe("assignItem", () => {
  it("sends only ids, the revision and the choices; dates are plain calendar days", async () => {
    state.rpc.mockResolvedValue({ error: null });
    expect(await assignItem({ ...base, expectedRevision: 2, ownerId: U, due: "2026-12-30", stage: "design", nextAction: "Chase the logo" })).toEqual({ error: null });
    expect(state.rpc).toHaveBeenCalledWith("fm2_item_assign", { p_item: I, p_owner: U, p_due: "2026-12-30", p_stage: "design", p_next_action: "Chase the logo", p_expected_revision: 2 });
    expect(state.revalidated).toEqual([`/projects/${S}`]);
  });
  it("refuses an impossible date, a bad stage and a missing revision before any call", async () => {
    expect((await assignItem({ ...base, expectedRevision: 1, due: "2026-02-30" })).error).toMatch(/valid date/);
    expect((await assignItem({ ...base, expectedRevision: 1, due: "tomorrow" })).error).toMatch(/valid date/);
    expect((await assignItem({ ...base, expectedRevision: 1, stage: "whenever" as never })).error).toBeTruthy();
    expect((await assignItem({ ...base, expectedRevision: 0 })).error).toBeTruthy();
    expect((await assignItem({ ...base, itemId: "nope", expectedRevision: 1 })).error).toBeTruthy();
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("an inactive person, a person from another company, or a non-manager is refused by the database and its sentence is shown, with no refresh", async () => {
    for (const m of ["That person is not active or has no access to this project.", "You are not allowed to do that."]) {
      state.rpc.mockResolvedValueOnce({ error: { code: "42501", message: m } });
      expect((await assignItem({ ...base, expectedRevision: 1, ownerId: U })).error).toBe(m);
    }
    state.rpc.mockResolvedValueOnce({ error: { code: "42501", message: "permission denied for table fm2_items" } });
    expect((await assignItem({ ...base, expectedRevision: 1, ownerId: U })).error).toBe("You are not allowed to do that.");
    expect(state.revalidated).toEqual([]);
  });
  it("two people saving the same item: the second, stale save is refused and the page refreshes to the latest", async () => {
    state.rpc.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { code: "23514", message: "This item was changed by someone else. The latest version is shown; check it and try again." } });
    expect((await assignItem({ ...base, expectedRevision: 3, ownerId: U })).error).toBeNull();
    expect((await assignItem({ ...base, expectedRevision: 3, ownerId: id(9) })).error).toMatch(/changed by someone else/);
    expect(state.revalidated).toHaveLength(2);
  });
  it("an enquiry item refreshes the enquiry page", async () => {
    state.rpc.mockResolvedValue({ error: null });
    await assignItem({ scope: "enquiry", scopeId: S, itemId: I, expectedRevision: 1, ownerId: U });
    expect(state.revalidated).toEqual([`/sales/opportunities/${S}`]);
  });
});
describe("outcomes and exceptions", () => {
  it("not applicable and missing need a reason; reopening does not", async () => {
    state.rpc.mockResolvedValue({ error: null });
    expect((await setItemOutcome({ ...base, expectedRevision: 1, outcome: "not_applicable" })).error).toMatch(/Say why/);
    expect((await setItemOutcome({ ...base, expectedRevision: 1, outcome: "missing_confirmed", reason: "  " })).error).toMatch(/Say why/);
    expect(state.rpc).not.toHaveBeenCalled();
    await setItemOutcome({ ...base, expectedRevision: 1, outcome: "not_applicable", reason: "Client has no video" });
    await setItemOutcome({ ...base, expectedRevision: 2, outcome: "open" });
    expect(state.rpc).toHaveBeenNthCalledWith(1, "fm2_item_set_status", { p_item: I, p_outcome: "not_applicable", p_reason: "Client has no video", p_expected_revision: 1 });
    expect(state.rpc).toHaveBeenNthCalledWith(2, "fm2_item_set_status", { p_item: I, p_outcome: "open", p_reason: null, p_expected_revision: 2 });
  });
  it("an unsupported exception kind is refused before the database", async () => {
    expect((await requestException({ ...base, expectedRevision: 1, kind: "waive_everything" as never, reason: "x" })).error).toBeTruthy();
    expect((await requestException({ ...base, expectedRevision: 1, kind: "not_applicable", reason: "" })).error).toMatch(/Say why/);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("request then decide go to their own functions; a decline needs a reason", async () => {
    state.rpc.mockResolvedValue({ error: null });
    await requestException({ ...base, expectedRevision: 1, kind: "missing_accepted", reason: "Client will not supply" });
    expect(state.rpc).toHaveBeenCalledWith("fm2_exception_request", { p_item: I, p_kind: "missing_accepted", p_reason: "Client will not supply", p_expected_revision: 1 });
    expect((await decideException({ ...base, approve: false })).error).toMatch(/Say why/);
    await decideException({ ...base, approve: true });
    expect(state.rpc).toHaveBeenLastCalledWith("fm2_exception_decide", { p_item: I, p_approve: true, p_reason: null });
  });
  it("self-bypass: the database refusal for the requester or owner is shown as is and nothing is approved", async () => {
    const m = "You asked for this exception, so someone else has to decide it.";
    state.rpc.mockResolvedValue({ error: { code: "42501", message: m } });
    expect((await decideException({ ...base, approve: true })).error).toBe(m);
    expect(state.revalidated).toEqual([]);
  });
});
describe("attach, seed, handoff", () => {
  it("attaches exactly one file to one slot", async () => {
    state.rpc.mockResolvedValue({ error: null });
    await attachItemFile({ ...base, expectedRevision: 4, fileId: F });
    expect(state.rpc).toHaveBeenCalledWith("fm2_item_attach_file", { p_item: I, p_file: F, p_expected_revision: 4 });
    expect((await attachItemFile({ ...base, expectedRevision: 4, fileId: "x" })).error).toBeTruthy();
  });
  it("seeding sends template items only and reports how many were added; a template change never sends updates or deletes", async () => {
    state.rpc.mockImplementation(async (fn: string) => fn === "fm2_flags" ? { data: { fm2: true }, error: null } : { data: 3, error: null });
    const r = await seedRequirements({ scope: "project", scopeId: S, activations: [{ itemId: U, sections: ["content"], languages: ["en", "ar"] }] });
    expect(r).toEqual({ error: null, seeded: 3 });
    const [fn, args] = state.rpc.mock.calls[1] as [string, { p_scope_kind: string; p_items: { template_key: string; activation_item_id: string | null }[] }];
    expect(state.rpc.mock.calls[0]![0]).toBe("fm2_flags");   // FM2 is checked FIRST
    expect(fn).toBe("fm2_item_seed");
    expect(args.p_scope_kind).toBe("project");
    expect(args.p_items.every((i) => typeof i.template_key === "string")).toBe(true);
    expect(args.p_items.some((i) => i.activation_item_id === U)).toBe(true);
    expect(state.rpc).toHaveBeenCalledTimes(2);
  });
  it("an enquiry's standard list is ONE atomic database call (fm2_enquiry_seed) after the FM2 check: no checklist row is written by the app, so a refused or half-finished call leaves nothing", async () => {
    state.rpc.mockImplementation(async (fn: string) => fn === "fm2_flags" ? { data: { fm2: true }, error: null } : { data: { items_added: 7 }, error: null });
    expect(await seedRequirements({ scope: "enquiry", scopeId: S })).toEqual({ error: null, seeded: 7 });
    expect(state.rpc.mock.calls.map((c) => c[0])).toEqual(["fm2_flags", "fm2_enquiry_seed"]);
    const args = state.rpc.mock.calls[1]![1] as { p_opportunity: string; p_items: { template_key: string; crm_kind: string; external: boolean }[] };
    expect(args.p_opportunity).toBe(S); expect(args.p_items.length).toBeGreaterThan(5); expect(args.p_items.every((i) => i.external === true && typeof i.crm_kind === "string")).toBe(true);
    expect(state.rpc.mock.calls.some((c) => c[0] === "crm_file_request_add" || c[0] === "fm2_item_seed")).toBe(false);
  });
  it("FM2 off or outside the pilot: nothing is written at all, not even a checklist row", async () => {
    state.rpc.mockImplementation(async (fn: string) => fn === "fm2_flags" ? { data: { fm2: false }, error: null } : { data: null, error: null });
    expect((await seedRequirements({ scope: "enquiry", scopeId: S })).error).toMatch(/not switched on/);
    expect((await seedRequirements({ scope: "project", scopeId: S })).error).toMatch(/not switched on/);
    expect(state.rpc.mock.calls.map((c) => c[0])).toEqual(["fm2_flags", "fm2_flags"]);
    state.rpc.mockReset(); state.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    expect((await seedRequirements({ scope: "enquiry", scopeId: S })).error).toMatch(/could not be checked/);
    expect(state.rpc).toHaveBeenCalledTimes(1);
  });
  it("a project's activation items come from its CONFIRMED activations and their applicable languages, read as the person", async () => {
    state.rpc.mockImplementation(async (fn: string) => fn === "fm2_flags" ? { data: { fm2: true }, error: null } : { data: 5, error: null });
    const tables: Record<string, unknown[]> = { proj_dp_items: [{ id: U }], proj_dp_lines: [{ item_id: U, section: "content" }, { item_id: U, section: "content" }], proj_trk_item_langs: [{ item_id: U, language: "en", applicable: true }, { item_id: U, language: "ar", applicable: false }] };
    const chain = (t: string): Record<string, unknown> => { const b: Record<string, unknown> = { select: () => b, eq: () => b, is: () => b, not: () => b, then: (r: (v: unknown) => unknown) => r({ data: tables[t], error: null }) }; return b; };
    state.from = vi.fn((t: string) => chain(t));
    await seedRequirements({ scope: "project", scopeId: S });
    const items = (state.rpc.mock.calls[1]![1] as { p_items: { activation_item_id: string | null; language: string | null; category: string }[] }).p_items;
    expect(items.filter((i) => i.activation_item_id === U && i.category === "editable_source").map((i) => i.language)).toEqual(["en"]);   // Arabic is not applicable: no Arabic item
  });
  it("a failed seed says so and does not claim a count", async () => {
    state.rpc.mockImplementation(async (fn: string) => fn === "fm2_flags" ? { data: { fm2: true }, error: null } : { data: null, error: { code: "42501", message: "You are not allowed to do that." } });
    expect(await seedRequirements({ scope: "enquiry", scopeId: S })).toEqual({ error: "You are not allowed to do that." });
  });
  it("marketing handoff needs named files and a named person, once each", async () => {
    state.rpc.mockResolvedValue({ error: null });
    expect((await openMarketingHandoff({ projectId: S, fileIds: [], ownerId: U })).error).toMatch(/at least one file/);
    await openMarketingHandoff({ projectId: S, fileIds: [F, F], ownerId: U });
    expect(state.rpc).toHaveBeenCalledWith("fm2_marketing_handoff_open", { p_project: S, p_files: [F], p_owner: U });
  });
});
describe("getReviewerNotice (read only)", () => {
  it("returns the notice and touches nothing else; no revalidation, only the read function is called", async () => {
    state.rpc.mockResolvedValue({ data: { state: "newer_observed", submitted_revision: 2, observed_revision: 3, observed_at: "2026-12-23T08:00:00Z" }, error: null });
    expect(await getReviewerNotice(I)).toEqual({ kind: "ok", notice: { state: "newer_observed", submittedRevision: 2, observedRevision: 3, observedAt: "2026-12-23T08:00:00Z" } });
    expect(state.rpc.mock.calls.map((c) => c[0])).toEqual(["fm2_review_revision_notice"]);
    expect(state.revalidated).toEqual([]);
  });
  it("cloud off / migration absent = off; a failed check is failed, never silently 'same'", async () => {
    state.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await getReviewerNotice(I)).toEqual({ kind: "off" });
    state.rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "boom" } });
    expect(await getReviewerNotice(I)).toEqual({ kind: "failed" });
    state.rpc.mockRejectedValueOnce(new Error("x"));
    expect(await getReviewerNotice(I)).toEqual({ kind: "failed" });
    state.rpc.mockResolvedValueOnce({ data: { state: "unavailable" }, error: null });
    expect(await getReviewerNotice(I)).toMatchObject({ kind: "ok", notice: { state: "unavailable" } });
    expect(await getReviewerNotice("bad")).toEqual({ kind: "failed" });
  });
});
