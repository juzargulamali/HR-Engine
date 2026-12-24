vi.mock("server-only", () => ({}));
import { afterEach, describe, expect, it, vi } from "vitest";
import { workspaceRoute, containerBlock, directOpenBlock, directAddressAllowed } from "./actionsCore";
import { beginTransfer } from "./transfers";
import { MemFm1Store } from "./testkit";
vi.mock("../context", () => ({ db: async () => null, adminClient: () => null }));

// QA4 item 1 (FM-150, FM-151): named schema-cache misses of ALL the row 92 functions look the same for an older database and for a stale or half-installed one. The old route needs a statement from OUTSIDE the cache.
const STALE = (fn: string) => ({ code: "PGRST202", message: `Could not find the function public.${fn}(p_workspace) in the schema cache` });
const world = () => {
  const log: string[] = [];
  return { log, client: { auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) }, rpc: async (fn: string) => { log.push(fn); return { data: null, error: STALE(fn) }; } } as never };
};
afterEach(() => { delete process.env.FM1_SCHEMA_PRE92; });

describe("QA4: three named cache misses without a declaration are unavailable, never legacy", () => {
  it("route, container block, direct open and direct address all stop; no further probe is made", async () => {
    const w = world();
    expect((await workspaceRoute(w.client, "w")).kind).toBe("unavailable");
    expect(await containerBlock(w.client, "w")).toMatch(/could not be checked/i);
    expect(await directOpenBlock(w.client, {} as never, "project", "p1", { id: "w", rootItemId: "r" })).toMatch(/could not be checked/i);
    expect(await directAddressAllowed(w.client, "project", "p1", "w")).toBe(false);
    expect(w.log.filter((f) => f === "fm1_flags" || f === "fm2_flags")).toEqual([]);   // no same-cache guessing
  });
  it("transfer start: no upload session (ok:false), no tracking call", async () => {
    const fm = new MemFm1Store();
    const r = await beginTransfer(world().client, { scopeKind: "project", scopeId: "p1", workspaceId: "w" }, "task_file", "k", null, { fm: () => fm as never });
    expect(r.ok).toBe(false); expect(fm.calls).toEqual([]);
  });
});

describe("QA4: the declared pre-92 database keeps the old route (the valid legacy control)", () => {
  it("with the declaration, the same answers are legacy: normal folder, direct address as before, untracked upload", async () => {
    process.env.FM1_SCHEMA_PRE92 = "1"; const w = world(); const fm = new MemFm1Store();
    expect(await workspaceRoute(w.client, "w")).toEqual({ kind: "legacy" });
    expect(await containerBlock(w.client, "w")).toBeNull();
    expect(await directAddressAllowed(w.client, "project", "p1", "w")).toBe(true);
    expect(await beginTransfer(w.client, { scopeKind: "project", scopeId: "p1", workspaceId: "w" }, "task_file", "k", null, { fm: () => fm as never })).toEqual({ ok: true, ticket: { id: null } });
  });
  it("declared, but one marker still answers (row 92 is at least partly there): unavailable", async () => {
    process.env.FM1_SCHEMA_PRE92 = "1";
    const c = { rpc: async (fn: string) => (fn === "fm2_flags" ? { data: { fm2: false }, error: null } : { data: null, error: STALE(fn) }) } as never;
    expect((await workspaceRoute(c, "w")).kind).toBe("unavailable");
  });
});
