import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createFm1Store } from "./store";

// The store speaks the REAL row 92 shapes (checked against the database in packages/rls-tests/test/fm_integration.rls.test.ts). These tests pin the argument names and the answers it maps.
const client = (answers: Record<string, unknown | ((a: Record<string, unknown>) => { data?: unknown; error?: unknown })>) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const c = { rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); const a = answers[fn]; const r = typeof a === "function" ? (a as (x: Record<string, unknown>) => { data?: unknown; error?: unknown })(args) : { data: a, error: null }; return { data: r.data ?? null, error: r.error ?? null }; }) };
  return { c: c as unknown as SupabaseClient, calls };
};
const mk = (db: SupabaseClient, admin: SupabaseClient | null = db) => createFm1Store({ db, admin, actorId: "actor-1" });

describe("store: begin", () => {
  it("passes the safe name and year, and maps the database's own name, parent and recorded path", async () => {
    const { c, calls } = client({ fm1_container_begin: { id: "c1", state: "ready", item_id: "it1", intended_parent: "Enquiries/2027", intended_name: "OPP-1 - Stand", recorded_path: "Enquiries/2027/OPP-1 - Stand", recorded_parent_item_id: "y1", project_id: null, attempts_due: false } });
    const row = await mk(c).begin("opp", 2027, "Stand");
    expect(calls[0]).toEqual({ fn: "fm1_container_begin", args: { p_actor: "actor-1", p_opportunity: "opp", p_year: 2027, p_name: "Stand" } });
    expect(row).toMatchObject({ id: "c1", itemId: "it1", intendedName: "OPP-1 - Stand", intendedParent: "Enquiries/2027", recordedPath: "Enquiries/2027/OPP-1 - Stand", recordedParentItemId: "y1" });
  });
  it("'not switched on' means FM1 does not apply (null, nothing written); any other refusal is raised, never read as 'off'", async () => {
    const off = client({ fm1_container_begin: () => ({ error: { code: "23514", message: "Job folders are not switched on for this company" } }) });
    expect(await mk(off.c).begin("opp", 2027, "x")).toBeNull();
    const bad = client({ fm1_container_begin: () => ({ error: { code: "23514", message: "The configured Microsoft site, library or folders are not the ones the owner approved" } }) });
    await expect(mk(bad.c).begin("opp", 2027, "x")).rejects.toThrow(/owner approved/);
  });
});

describe("store: container view", () => {
  it("the database names the destination (\"Projects in Progress\"); the button and dialog say what it does: Move to ...", async () => {
    const { mapContainer } = await import("./store");
    expect(mapContainer({ id: "c1", state: "ready", location: "enquiries", destination: "Projects in Progress", planned_kind: "to_in_progress", risks: [] }).destination).toEqual({ kind: "to_in_progress", label: "Move to Projects in Progress" });
    expect(mapContainer({ id: "c1", state: "ready", location: "enquiries", destination: { kind: "to_completed", label: "Move to Completed Projects" }, risks: [] }).destination).toEqual({ kind: "to_completed", label: "Move to Completed Projects" });
  });
});

describe("store: moves", () => {
  it("a plan is read back as the person (the plan answer is only a summary)", async () => {
    const { c, calls } = client({ fm1_transition_plan: { id: "t1", kind: "to_in_progress", state: "planned" }, fm1_transition_get: { id: "t1", container_id: "c1", kind: "to_in_progress", state: "planned", to_name: "n", to_path_intended: "Projects in Progress/n", to_branch_kind: "in_progress", requires: ["access_boundary"], risks: [{ code: "project_not_accepted", text: "x" }], container_item_id: "it1" } });
    const t = await mk(c).transitionPlan("c1", "to_in_progress");
    expect(calls.map((x) => x.fn)).toEqual(["fm1_transition_plan", "fm1_transition_get"]);
    expect(t).toMatchObject({ id: "t1", containerId: "c1", requires: ["accessBoundary"], toBranchKind: "in_progress", toParentItemId: null, risks: [{ code: "project_not_accepted" }] });
  });
  it("begin sends the destination parent (branch or year folder) and the permission fingerprint with the database's argument names", async () => {
    const { c, calls } = client({ fm1_transition_begin: { attempts: 2, took_ownership: true, resumed: false } });
    expect(await mk(c).transitionBegin("t1", { parentItemId: "y1", permFpBefore: "a".repeat(64) })).toEqual({ attempts: 2, tookOwnership: true, resumed: false });
    expect(calls[0]!.args).toEqual({ p_actor: "actor-1", p_transition: "t1", p_to_parent_item: "y1", p_perm_fp_before: "a".repeat(64) });
  });
  it("QA3: only an answer that says took_ownership:true owns the attempt; a resumed answer, or one that says nothing, is a follower that never sends", async () => {
    expect(await mk(client({ fm1_transition_begin: { attempts: 1, resumed: true, took_ownership: false } }).c).transitionBegin("t", { parentItemId: "y", permFpBefore: "a".repeat(64) })).toMatchObject({ tookOwnership: false, resumed: true });
    expect(await mk(client({ fm1_transition_begin: { attempts: 1 } }).c).transitionBegin("t", { parentItemId: "y", permFpBefore: "a".repeat(64) })).toMatchObject({ tookOwnership: false });
  });
  it("QA3: the reconcile carries the owner flag and an open young attempt is a wait with its own cause", async () => {
    const { c, calls } = client({ fm1_transition_reconcile: { state: "moving", reason: "attempt_active", guidance: "wait" } });
    expect(await mk(c).transitionReconcile("t1", { found: true })).toEqual({ state: "moving", action: "wait", cause: "active" });
    await mk(c).transitionReconcile("t1", { found: true }, true);
    expect(calls.map((x) => x.args.p_owner)).toEqual([false, true]);
  });
  it("QA3: the transfer track passes only the id and the expiry (never an address)", async () => {
    const { c, calls } = client({ fm1_transfer_track: { id: "x1", expiry_known: true } });
    await mk(c).transferTrack("x1", "2027-02-01T00:00:00.000Z"); await mk(c).transferTrack("x1", null);
    expect(calls.map((x) => x.args)).toEqual([{ p_actor: "actor-1", p_transfer: "x1", p_expires_at: "2027-02-01T00:00:00.000Z" }, { p_actor: "actor-1", p_transfer: "x1", p_expires_at: null }]);
  });
  it("a reconcile answer is mapped: finished, back to confirmed (one more move), review with its cause, or wait", async () => {
    const answers = [{ state: "moved_verified" }, { state: "confirmed", reason: "still_at_origin" }, { state: "needs_review", reason: "renamed" }, { state: "needs_review", reason: "not_found" }, { state: "moving", reason: "timeout", guidance: "retry" }];
    const out = [];
    for (const a of answers) out.push(await mk(client({ fm1_transition_reconcile: a }).c).transitionReconcile("t1", { found: true }));
    expect(out).toEqual([{ state: "moved_verified", action: "finished" }, { state: "confirmed", action: "retry" }, { state: "needs_review", action: "needs_review", cause: "renamed" }, { state: "needs_review", action: "needs_review", cause: "missing" }, { state: "moving", action: "wait", cause: "unreadable" }]);
  });
  it("a manager's review sends the observed place (with its branch) and a reviewed confirmation", async () => {
    const { c, calls } = client({ fm1_container_reconcile: { state: "ready" } });
    await mk(c).containerReconcile("c1", { found: true, itemId: "it1", parentItemId: "y1", name: "n", path: "Enquiries/2027/n", branchKind: "enquiries", chainOk: true, permReadable: true }, { activeEditing: false, linkedMedia: false, accessBoundary: true, documents: false, note: "ok" });
    expect(calls[0]!.args.p_observed).toMatchObject({ item_id: "it1", parent_item_id: "y1", branch_kind: "enquiries", path: "Enquiries/2027/n", chain_ok: true });
    expect(calls[0]!.args.p_confirmation).toMatchObject({ reviewed: true, access_boundary: true, note: "ok" });
  });
  it("the documents gate: 'clear' is ok, 'blocked' blocks, anything else (including off) is unchecked", async () => {
    const r = async (d: unknown) => (await mk(client({ fm2_completion_gate: d }).c).completionGate("p1")).state;
    expect([await r({ state: "clear", unresolved: 0 }), await r({ state: "blocked", unresolved: 2 }), await r({ state: "unchecked", reason: "no_requirements" }), await r(null)]).toEqual(["ok", "blocked", "unchecked", "unchecked"]);
  });
});
