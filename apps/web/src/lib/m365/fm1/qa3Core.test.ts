vi.mock("server-only", () => ({}));
import { afterEach, describe, expect, it, vi } from "vitest";
import { workspaceRoute, containerBlock } from "./actionsCore";
import { beginTransfer } from "./transfers";
import { MemFm1Store } from "./testkit";
import { functionAbsent, Fm1DbError } from "./store";
vi.mock("../context", () => ({ db: async () => null, adminClient: () => null }));
afterEach(() => { delete process.env.FM1_SCHEMA_PRE92; });

// QA3 CORE item 1 (FM-150, FM-151): a failed dependency, a partial install or a stale function cache is NEVER the old (legacy) route. Only an established pre-92 schema is.
type Err = { code?: string; message: string };
const ABSENT = (fn: string): Err => ({ code: "42883", message: `function public.${fn}() does not exist` });
const STALE = (fn: string): Err => ({ code: "PGRST202", message: `Could not find the function public.${fn}(p_workspace) in the schema cache` });
/** An rpc-aware stand-in: each function answers as scripted; anything unscripted is an absent function (by name). */
const db = (script: Record<string, { data?: unknown; error?: Err | null }>) => {
  const log: string[] = [];
  return { log, client: { auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) }, rpc: async (fn: string) => { log.push(fn); const r = script[fn]; return r ? { data: r.data ?? null, error: r.error ?? null } : { data: null, error: ABSENT(fn) }; } } as never };
};
const NESTED: Err = { code: "42883", message: "function fm1_pilot_ok(fm1_job_containers) does not exist" };

describe("QA3: functionAbsent names the function itself", () => {
  it("only a message naming THAT function counts; a nested function, a bare code and another error do not", () => {
    expect(functionAbsent(ABSENT("fm1_container_state"), "fm1_container_state")).toBe(true);
    expect(functionAbsent(STALE("fm1_container_state"), "fm1_container_state")).toBe(true);
    expect(functionAbsent(NESTED, "fm1_container_state")).toBe(false);
    expect(functionAbsent({ code: "PGRST202", message: "Could not find the function" }, "fm1_container_state")).toBe(false);
    expect(functionAbsent({ code: "42501", message: "permission denied for function fm1_container_state" }, "fm1_container_state")).toBe(false);
    expect(functionAbsent({ code: "42883", detail: "function fm1_pilot_ok(x) does not exist", message: "fm1_container_state: function fm1_pilot_ok(x) does not exist" }, "fm1_container_state")).toBe(false);
  });
});

describe("QA3: the route on a broken or partial FM1 installation", () => {
  it("a missing NESTED function inside fm1_container_state is unavailable, not legacy (row 92 is there: fm1_flags answers)", async () => {
    const d = db({ fm1_container_state: { error: NESTED }, fm1_flags: { data: { fm1: true } }, fm2_flags: { data: {} } });
    const r = await workspaceRoute(d.client, "w"); expect(r.kind).toBe("unavailable"); if (r.kind === "unavailable") expect(r.message).toMatch(/try again/i);
    expect(await containerBlock(d.client, "w")).toMatch(/could not be checked/);
  });
  it("a PARTIAL installation (the state function is absent but a marker function exists) is unavailable", async () => {
    expect((await workspaceRoute(db({ fm1_container_state: { error: STALE("fm1_container_state") }, fm1_flags: { data: { fm1: false } } }).client, "w")).kind).toBe("unavailable");
    expect((await workspaceRoute(db({ fm1_container_state: { error: ABSENT("fm1_container_state") }, fm2_flags: { data: {} } }).client, "w")).kind).toBe("unavailable");   // fm1_flags absent, fm2_flags present
  });
  it("a STALE function cache (a function that should exist reported absent, while its sibling answers) is unavailable", async () => {
    expect((await workspaceRoute(db({ fm1_container_state: { error: STALE("fm1_container_state") }, fm1_flags: { error: { code: "42501", message: "permission denied for function fm1_flags" } } }).client, "w")).kind).toBe("unavailable");
  });
  it("an ESTABLISHED old schema (the state function and every row 92 marker are absent by name, and the deployment declares it) keeps the legacy route", async () => {
    process.env.FM1_SCHEMA_PRE92 = "1";
    const d = db({ fm1_container_state: { error: STALE("fm1_container_state") }, fm1_flags: { error: STALE("fm1_flags") }, fm2_flags: { error: ABSENT("fm2_flags") } });
    expect(await workspaceRoute(d.client, "w")).toEqual({ kind: "legacy" }); expect(await containerBlock(d.client, "w")).toBeNull();
    expect(await workspaceRoute(db({}).client, "w")).toEqual({ kind: "legacy" });
  });
  it("an absent function with no name, or a probe that cannot be made, is never legacy", async () => {
    expect((await workspaceRoute(db({ fm1_container_state: { error: { code: "PGRST202", message: "Could not find the function" } } }).client, "w")).kind).toBe("unavailable");
    const throwing = { rpc: async (fn: string) => { if (fn === "fm1_container_state") return { data: null, error: ABSENT(fn) }; throw new Error("net"); } } as never;
    expect((await workspaceRoute(throwing, "w")).kind).toBe("unavailable");
  });
});

describe("QA3: an upload is never started untracked once FM1 is identified (or uncertain)", () => {
  const scope = { scopeKind: "project" as const, scopeId: "p1", workspaceId: "w" };
  const factory = (fm: MemFm1Store) => ({ fm: () => fm });
  it("uncertain state: zero transfer start (no rows), the person is told to try again", async () => {
    const fm = new MemFm1Store(); const d = db({ fm1_container_state: { error: NESTED }, fm1_flags: { data: {} } });
    const r = await beginTransfer(d.client, scope, "task_file", "k1", null, factory(fm) as never);
    expect(r).toMatchObject({ ok: false }); expect(fm.calls).toEqual([]); expect(d.log).not.toContain("fm1_transfer_start");
  });
  it("a positive job folder whose transfer function is missing or broken: NOT an untracked upload", async () => {
    for (const code of ["42883", "PGRST202"]) {
      const fm = new MemFm1Store(); let started = 0;
      fm.transferStart = async () => { started++; throw new Fm1DbError("fm1_transfer_start: x", code, true, "function public.fm1_transfer_start(p_scope_kind) does not exist"); };
      const r = await beginTransfer(db({ fm1_container_state: { data: "ready" } }).client, scope, "task_file", "k2", null, factory(fm) as never);
      expect(r).toMatchObject({ ok: false }); expect(started).toBe(1);
    }
  });
  it("an established (declared) old schema still uploads exactly as before (not tracked, not blocked)", async () => {
    process.env.FM1_SCHEMA_PRE92 = "1";
    const fm = new MemFm1Store(); const d = db({});
    expect(await beginTransfer(d.client, scope, "task_file", "k3", null, factory(fm) as never)).toEqual({ ok: true, ticket: { id: null } }); expect(fm.calls).toEqual([]);
  });
});
