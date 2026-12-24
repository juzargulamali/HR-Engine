import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: state.rpc }) }));
import { loadFm2Delivery, loadFm2Flags, loadFm2Items, loadFm2MyWork } from "./data";

const row = (id: string, over: Record<string, unknown> = {}) => ({ id, scope_kind: "project", scope_id: "p1", category: "boq", label: id, status: "pending", health: "not_cloud", due: "2026-12-30", owner_id: "u1", revision: 1, exceptions: [], allowed: ["attach"], ...over });
const NOW = new Date("2026-12-23T08:00:00Z");
beforeEach(() => state.rpc.mockReset());

describe("fm2 loaders", () => {
  it("one batched call for the whole page, with a capped page size and no per-file call", async () => {
    state.rpc.mockResolvedValue({ data: { items: Array.from({ length: 50 }, (_, i) => row(`i${i}`)), total: 120, counts: {}, can_manage: true, flags: { fm2: true } }, error: null });
    const r = await loadFm2Items("project", "p1", { limit: 500, offset: 50 });
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith("fm2_items_list", { p_scope_kind: "project", p_scope: "p1", p_limit: 50, p_offset: 50 });
    expect(r).toMatchObject({ kind: "ok", total: 120, canManage: true, page: { limit: 50, offset: 50 } });
    if (r.kind === "ok") expect(r.items).toHaveLength(50);
  });
  it("negative or silly paging is clamped", async () => {
    state.rpc.mockResolvedValue({ data: { items: [], total: 0, flags: { fm2: true } }, error: null });
    await loadFm2MyWork({ limit: 0, offset: -9 });
    expect(state.rpc).toHaveBeenCalledWith("fm2_my_items", { p_limit: 1, p_offset: 0 });
  });
  it("a failed read says failed, never an empty list", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { message: "boom", code: "XX000" } });
    expect(await loadFm2Items("enquiry", "e1")).toEqual({ kind: "failed" });
    state.rpc.mockRejectedValue(new Error("network"));
    expect(await loadFm2MyWork()).toEqual({ kind: "failed" });
    state.rpc.mockResolvedValue({ data: {}, error: null });
    expect(await loadFm2Items("enquiry", "e1")).toEqual({ kind: "failed" });
    state.rpc.mockResolvedValue({ data: null, error: null });
    expect(await loadFm2Items("enquiry", "e1")).toEqual({ kind: "failed" });
  });
  it("cloud off / feature off / migration absent behave as before: off, nothing to render", async () => {
    state.rpc.mockResolvedValue({ data: { items: [], total: 0, flags: { fm2: false } }, error: null });
    expect(await loadFm2Items("project", "p1")).toEqual({ kind: "off" });
    state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function public.fm2_items_list" } });
    expect(await loadFm2Items("project", "p1")).toEqual({ kind: "off" });
    expect(await loadFm2Flags()).toEqual({ kind: "ok", fm2: false });
  });
  it("the company day is the database's own, per item: 20:30 UTC on 23 Dec 2026 is the 24th in Dubai and still the 23rd in Riyadh and Warsaw", async () => {
    state.rpc.mockResolvedValueOnce({ data: { items: [row("ae", { due: "2026-12-23", today: "2026-12-24" })], total: 1, today: "2026-12-24", flags: { fm2: true } }, error: null });
    state.rpc.mockResolvedValueOnce({ data: { items: [row("sa", { due: "2026-12-23", today: "2026-12-23" }), row("pl", { due: "2026-12-23", today: "2026-12-23" })], total: 2, today: "2026-12-23", flags: { fm2: true } }, error: null });
    const ae = await loadFm2Items("project", "p1"); const sa = await loadFm2Items("project", "p2");
    expect(ae.kind === "ok" && ae.items[0]!.exceptions).toContain("overdue");
    expect(sa.kind === "ok" && sa.items.map((i) => i.exceptions.includes("overdue"))).toEqual([false, false]);
  });
  it("paging: has_more and next_offset are passed on, so a page of 50 with 51 in total can be continued", async () => {
    state.rpc.mockResolvedValue({ data: { items: Array.from({ length: 50 }, (_, i) => row(`i${i}`)), total: 51, has_more: true, next_offset: 50, flags: { fm2: true } }, error: null });
    const r = await loadFm2Items("project", "p1");
    expect(r).toMatchObject({ kind: "ok", total: 51, hasMore: true, nextOffset: 50 });
  });
  it("My Work asks the database to filter by kind BEFORE counts and paging", async () => {
    state.rpc.mockResolvedValue({ data: { items: [], total: 0, flags: { fm2: true } }, error: null });
    await loadFm2MyWork({ limit: 50 }, undefined, { kind: "project" });
    expect(state.rpc).toHaveBeenCalledWith("fm2_my_items", { p_limit: 50, p_offset: 0, p_scope_kind: "project" });
  });
  it("review notices: ONE call for the whole project, keyed by version; ordinary outputs have no entry", async () => {
    vi.resetModules();
    state.rpc.mockResolvedValue({ data: [{ version_id: "v1", notice: { kind: "changed", text: "x" } }, { version_id: "v2", notice: { off: true, reason: "not_protected" } }], error: null });
    const { loadFm2ReviewNotices } = await import("./data");
    const r = await loadFm2ReviewNotices("p1");
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith("fm2_review_revision_notices", { p_project: "p1" });
    expect(r.kind === "ok" && Object.keys(r.byVersion)).toEqual(["v1"]);
  });
  it("received but unreadable files are reported with the right separate health", async () => {
    state.rpc.mockResolvedValue({ data: { items: [row("m", { status: "received", health: "missing" }), row("d", { status: "received", health: "denied" }), row("f", { status: "received", health: "failed_read" }), row("c", { status: "received", health: "changed" })], total: 4, flags: { fm2: true } }, error: null });
    const r = await loadFm2Items("project", "p1", undefined);
    if (r.kind !== "ok") throw new Error("x");
    expect(Object.fromEntries(r.items.map((i) => [i.id, [i.status, i.health, ...i.exceptions]]))).toEqual({
      m: ["received", "missing", "file_unavailable"], d: ["received", "denied", "file_unavailable"], f: ["received", "failed_read", "file_unavailable"], c: ["received", "changed", "file_changed"],
    });
  });
  it("an inactive or lost-access owner reported by the database is kept in the record and routed (owner stays named)", async () => {
    state.rpc.mockResolvedValue({ data: { items: [row("x", { owner_name: "Former Colleague", exceptions: ["owner_unavailable"], allowed: ["assign"] })], total: 1, can_manage: true, flags: { fm2: true } }, error: null });
    const r = await loadFm2Items("project", "p1", undefined);
    expect(r.kind === "ok" && r.items[0]).toMatchObject({ ownerName: "Former Colleague", exceptions: ["owner_unavailable"], allowed: ["assign"] });
  });
});

describe("the database's own item shape", () => {
  it("reads the scope from `scope` (what fm2_item_json returns) as well as `scope_kind`", async () => {
    const { scope_kind: _drop, ...r } = row("i1"); void _drop;
    state.rpc.mockResolvedValue({ data: { items: [{ ...r, scope: "project" }, { ...r, id: "i2", scope: "enquiry" }], total: 2, counts: {}, can_manage: false, flags: { fm2: true } }, error: null });
    const l = await loadFm2Items("project", "p1", undefined);
    expect(l.kind === "ok" && l.items.map((i) => i.scope).sort()).toEqual(["enquiry", "project"]);
  });
});

describe("loadFm2Delivery", () => {
  it("one call, the delivery counts only; off when the function is absent or the company switch is off; a failed read is failed, never zero", async () => {
    state.rpc.mockResolvedValue({ data: { delivery: { deliverables: 4, accepted: "3", open: 1 }, documentation: { state: "clear" }, readiness: { state: "ready" } }, error: null });
    expect(await loadFm2Delivery("p1")).toEqual({ kind: "ok", deliverables: 4, accepted: 3, open: 1 });
    expect(state.rpc).toHaveBeenCalledWith("fm2_delivery_view", { p_project: "p1" });
    state.rpc.mockResolvedValue({ data: { delivery: { deliverables: 0 }, documentation: { state: "unchecked", reason: "off" } }, error: null });
    expect(await loadFm2Delivery("p1")).toEqual({ kind: "off" });
    state.rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "function fm2_delivery_view does not exist" } });
    expect(await loadFm2Delivery("p1")).toEqual({ kind: "off" });
    state.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    expect(await loadFm2Delivery("p1")).toEqual({ kind: "failed" });
    state.rpc.mockResolvedValue({ data: {}, error: null });
    expect(await loadFm2Delivery("p1")).toEqual({ kind: "failed" });
  });
});
