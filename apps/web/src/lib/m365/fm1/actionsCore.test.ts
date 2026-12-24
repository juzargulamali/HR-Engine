vi.mock("server-only", () => ({}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "../fake";
import { ConfigMismatch, IncompatibleScope } from "../store";
import type { Runtime } from "../runtime";
import { activationFolders, workspaceRoute, checkBudget, confirmAndRunMoveCore, containerBlock, jobFolderView, openFolderCore, parseConfirmation, planMoveCore, planWinTransition, prepareEnquiryContainer, reconcileContainerCore, retryMoveCore, routeOpenWorkspace, viewOf, linkProject } from "./actionsCore";
import { MemFm1Store } from "./testkit";
import { Fm1DbError, type ContainerRow } from "./store";

// SIMULATED: in-memory drive, in-memory stand-ins for the database functions and a stub client. No Microsoft service, no database, fictional records.
const state = vi.hoisted(() => ({ runtime: null as unknown, scopeCompany: "co-1" }));
vi.mock("../context", () => ({
  db: async () => null, adminClient: () => null,
  scopeOf: async (_c: unknown, kind: string, id: string) => ({ kind, id, companyId: state.scopeCompany, ref: "OPP-0042", segments: [] }),
  runtimeFor: async () => state.runtime,
}));

const OPP = "00000000-0000-4000-8000-000000000011", PRJ = "00000000-0000-4000-8000-000000000022", ACT = "00000000-0000-4000-8000-000000000033";
const ALL = { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true };
type World = Awaited<ReturnType<typeof world>>;
async function world(o: { enabled?: boolean | "mismatch" | "unreadable"; cloudOn?: boolean | "error"; authority?: "provision" | "read" | null; legacyWs?: boolean; flagsError?: { code?: string; message: string } } = {}) {
  const drive = new FakeDrive(); const fm = new MemFm1Store(); fm.projectOpp.set(PRJ, OPP);
  const wsMap = new Map<string, { id: string; driveRef: string; rootItemId: string; pathKey: string }>();
  const store = {
    isEnabled: async () => { if (o.enabled === "mismatch") throw new ConfigMismatch(); if (o.enabled === "unreadable") throw new Error("x"); return o.enabled ?? true; },
    authority: async () => (o.authority === undefined ? "provision" : o.authority),
    getWorkspace: async (k: "enquiry" | "project") => { if (o.legacyWs && k === "enquiry") return { id: "legacy", driveRef: drive.driveId, rootItemId: "x", pathKey: "Sales/2027/OPP-0042" }; return wsMap.get(k) ?? (fm.binds.find((b) => b.scope === k) ? { id: `ws-${k}`, driveRef: drive.driveId, rootItemId: fm.binds.find((b) => b.scope === k)!.root, pathKey: fm.binds.find((b) => b.scope === k)!.pathKey } : null); },
  };
  const rpcs: string[] = [];
  const tables: Record<string, Record<string, unknown>[]> = {
    crm_opportunities: [{ reference: "OPP-0042", title: "Al Noor Stand", created_at: "2027-03-01T10:00:00Z" }],
    proj_dp_items: [{ id: ACT, title: "LED Wall", released_at: "2027-04-01T00:00:00Z", removed_at: null }], proj_trk_scope_links: [],
    proj_dp_lines: [{ section: "content", description: "Moodboard (English)" }, { section: "hardware", description: "Panel" }], proj_trk_item_langs: [{ language: "en", applicable: true }],
  };
  const q = (t: string) => { const c: Record<string, unknown> = { select: () => c, eq: () => c, is: () => c, limit: () => c, maybeSingle: async () => ({ data: tables[t]?.[0] ?? null, error: null }), then: (r: (v: unknown) => unknown) => r({ data: tables[t] ?? [], error: null }) }; return c; };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) }, from: q,
    rpc: async (fn: string) => {
      rpcs.push(fn);
      if (fn === "file_cloud_enabled") return o.cloudOn === "error" ? { data: null, error: { message: "x" } } : { data: o.cloudOn ?? true, error: null };
      if ((fn === "fm1_flags" || fn === "fm2_flags") && o.flagsError && (o.flagsError.code === "PGRST202" || o.flagsError.code === "42883")) return { data: null, error: { code: o.flagsError.code, message: `Could not find the function public.${fn} without parameters in the schema cache` } };   // an established old schema: every marker absent by name
      return { data: null, error: null };
    },
  };
  const rt: Runtime = { deps: { enabled: true, port: drive, store: store as never, rootFolderId: "root", driveId: drive.driveId, protectedRootId: drive.protectedRootId }, label: "Test", test: true, maxBytes: 1000, rootFolderId: "root", refs: { tenant: "t", site: "s", drive: drive.driveId, workingRoot: "root", protectedRoot: drive.protectedRootId } };
  state.runtime = rt;
  if (o.flagsError) fm.failNext.push({ fn: "flags", code: o.flagsError.code, times: 5, message: o.flagsError.message });
  const f = { fm: () => fm };
  return { drive, fm, client: client as never, rpcs, f, tables, store };
}
beforeEach(() => { state.runtime = null; state.scopeCompany = "co-1"; delete process.env.FM1_SCHEMA_PRE92; });

describe("gates: nothing is contacted unless environment, pilot, cloud switch, FM1 switch and rights all agree", () => {
  it("environment off: nothing at all (no database call, no cloud call); silent", async () => {
    const w = await world(); state.runtime = { off: true, reason: "off" };
    expect(await jobFolderView(w.client, "enquiry", OPP, w.f)).toEqual({ mode: "off" });
    expect(await prepareEnquiryContainer(w.client, OPP, w.f)).toMatchObject({ handled: false });
    expect(w.rpcs).toEqual([]); expect(w.fm.calls).toEqual([]); expect(w.drive.requests).toEqual([]);
  });
  it("not in the pilot / cloud switch off / FM1 off / FM1 not installed: silent legacy, zero cloud calls, and the old route is used (handled false)", async () => {
    process.env.FM1_SCHEMA_PRE92 = "1";   // QA4: the old route after a cache miss needs the deployment's declaration
    for (const o of [{ enabled: false }, { cloudOn: false }, { flagsError: { code: "PGRST202", message: "Could not find the function public.fm1_flags" } }] as const) {
      const w = await world(o); expect(await jobFolderView(w.client, "enquiry", OPP, w.f)).toEqual({ mode: "off" });
      const r = await prepareEnquiryContainer(w.client, OPP, w.f); expect(r.handled).toBe(false); expect(w.drive.requests).toEqual([]);
    }
    const w = await world(); w.fm.flagsOn = { fm1: false, moves: false, boundaryValid: false };
    expect(await jobFolderView(w.client, "enquiry", OPP, w.f)).toEqual({ mode: "off" }); expect((await prepareEnquiryContainer(w.client, OPP, w.f)).handled).toBe(false);
    expect(await routeOpenWorkspace(w.client, "enquiry", OPP, w.f)).toBeNull(); expect(w.drive.requests).toEqual([]);
  });
  it("QA4: the same cache miss WITHOUT the declaration is uncertain: provisioning stops as unreadable, nothing is created, no Microsoft call", async () => {
    delete process.env.FM1_SCHEMA_PRE92;
    const w = await world({ flagsError: { code: "PGRST202", message: "Could not find the function public.fm1_flags in the schema cache" } });
    const r = await prepareEnquiryContainer(w.client, OPP, w.f);
    expect(r.result).toMatchObject({ ok: false, code: "unreadable" }); expect(r.result.message).toMatch(/FM1_SCHEMA_PRE92|could not be checked/i);
    expect(w.drive.requests).toEqual([]); expect(w.fm.calls.filter((c: string) => /create|ensure|begin/i.test(c))).toEqual([]);
  });
  it("a failed read is 'could not load', never off and never allowed", async () => {
    for (const o of [{ cloudOn: "error" as const }, { enabled: "unreadable" as const }, { flagsError: { code: "XX000", message: "db down" } }]) {
      const w = await world(o); const v = await jobFolderView(w.client, "enquiry", OPP, w.f);
      expect(v).toMatchObject({ mode: "failed" }); expect((await prepareEnquiryContainer(w.client, OPP, w.f)).result).toMatchObject({ ok: false, code: "unreadable" }); expect(w.drive.requests).toEqual([]);
    }
    const w = await world({ enabled: "mismatch" }); expect((await prepareEnquiryContainer(w.client, OPP, w.f)).result).toMatchObject({ code: "config" }); expect(w.drive.requests).toEqual([]);
  });
  it("rights: a person without authority (another company, a stranger, a plain reader for a write) gets nothing and nothing is created", async () => {
    const w = await world({ authority: null }); expect(await jobFolderView(w.client, "enquiry", OPP, w.f)).toMatchObject({ mode: "failed" });
    expect((await prepareEnquiryContainer(w.client, OPP, w.f)).result).toMatchObject({ ok: false, code: "not_allowed" }); expect(w.drive.requests).toEqual([]); expect(w.fm.conts.size).toBe(0);
    const r = await world({ authority: "read" }); expect((await prepareEnquiryContainer(r.client, OPP, r.f)).result).toMatchObject({ code: "not_allowed" }); expect(r.drive.requests).toEqual([]);
  });
});

describe("enquiry save", () => {
  it("creates the one job folder once; a repeat save, a second person and a lost reply converge; ready costs no cloud call", async () => {
    const w = await world();
    const a = await prepareEnquiryContainer(w.client, OPP, w.f); expect(a).toMatchObject({ handled: true, result: { ok: true } });
    const calls = w.drive.requests.length;
    const [b, c] = await Promise.all([prepareEnquiryContainer(w.client, OPP, w.f), prepareEnquiryContainer(w.client, OPP, w.f)]);
    expect(b.result.ok && c.result.ok).toBe(true); expect(w.drive.requests.length).toBe(calls); expect(w.fm.conts.size).toBe(1); expect(w.fm.binds).toHaveLength(1);
  });
  it("an outage keeps FM1 in charge (handled true: no fallback to the old route), shows a calm pending, and the retry succeeds", async () => {
    const w = await world(); w.drive.failNext({ op: "ensureFolder", kind: "unavailable", times: 1 });
    const a = await prepareEnquiryContainer(w.client, OPP, w.f); expect(a).toMatchObject({ handled: true, result: { ok: false, code: "unreadable" } });
    expect(w.fm.binds).toHaveLength(0); expect((await jobFolderView(w.client, "enquiry", OPP, w.f))).toMatchObject({ mode: "container", state: "pending", guidance: expect.stringContaining("not ready") });
    expect((await prepareEnquiryContainer(w.client, OPP, w.f)).result.ok).toBe(true);
  });
  it("an enquiry that already has a legacy workspace is never re-homed", async () => {
    const w = await world({ legacyWs: true }); expect(await prepareEnquiryContainer(w.client, OPP, w.f)).toMatchObject({ handled: false }); expect(w.fm.conts.size).toBe(0); expect(w.drive.requests).toEqual([]);
  });
  it("ambiguous same-reference folders refuse without creating, with their own code", async () => {
    const w = await world(); const e = await w.drive.ensureFolder("root", "Enquiries"); const y = await w.drive.ensureFolder(e.id, "2027");
    await w.drive.ensureFolder(y.id, "OPP-0042 - A"); await w.drive.ensureFolder(y.id, "OPP-0042 - B");
    expect((await prepareEnquiryContainer(w.client, OPP, w.f)).result).toMatchObject({ ok: false, code: "ambiguous" });
    expect((await jobFolderView(w.client, "enquiry", OPP, w.f))).toMatchObject({ state: "needs_review", guidance: expect.stringContaining("More than one folder") });
  });
});

describe("win, acceptance, activation", () => {
  const ready = async (o: Parameters<typeof world>[0] = {}) => { const w = await world(o); await prepareEnquiryContainer(w.client, OPP, w.f); return w; };
  it("the confirmed win records a plan only when moves are on and the boundary is valid; no cloud call, no move; repeat = same plan", async () => {
    const w = await ready(); const before = w.drive.requests.length;
    await planWinTransition(w.client, OPP, w.f); await planWinTransition(w.client, OPP, w.f);
    expect(w.fm.trs.size).toBe(1); expect(w.drive.requests.length).toBe(before); expect([...w.fm.trs.values()][0]).toMatchObject({ state: "planned", kind: "to_in_progress" });
    const x = await ready(); x.fm.flagsOn = { fm1: true, moves: false, boundaryValid: true }; await planWinTransition(x.client, OPP, x.f); expect(x.fm.trs.size).toBe(0);
  });
  it("PM acceptance joins the same job folder: no second workspace; retries are idempotent; a job without a folder is legacy", async () => {
    const w = await ready();
    const a = await linkProject(w.client, PRJ, w.f), b = await linkProject(w.client, PRJ, w.f);
    expect(a).toMatchObject({ handled: true, result: { ok: true } }); expect(b.result.ok).toBe(true); expect(w.fm.binds.filter((x) => x.scope === "project")).toHaveLength(1);
    const none = await world(); expect(await linkProject(none.client, PRJ, none.f)).toMatchObject({ handled: false });
  });
  it("activation folders: only confirmed activations; unconfirmed, unreadable or removed ones make nothing", async () => {
    const w = await ready(); await linkProject(w.client, PRJ, w.f);
    w.tables.proj_dp_items = [{ id: ACT, title: "LED Wall", released_at: null, removed_at: null }];
    expect(await activationFolders(w.client, PRJ, ACT, w.f)).toMatchObject({ ok: false, message: expect.stringContaining("Confirm the activation") });
    w.tables.proj_trk_scope_links = [{ source_key: "tech:led" }];                             // confirmed through the scope link
    const r = await activationFolders(w.client, PRJ, ACT, w.f); expect(r).toMatchObject({ ok: true }); expect(r.created![0]).toBe("01 LED Wall");
    const again = await activationFolders(w.client, PRJ, ACT, w.f); expect(again).toMatchObject({ ok: true, created: [] });
    w.tables.proj_dp_items = [{ id: ACT, title: "LED Wall", released_at: "x", removed_at: "2027-05-01" }];
    expect(await activationFolders(w.client, PRJ, ACT, w.f)).toMatchObject({ ok: false });
  });
  it("activation folders on a legacy project say so and touch nothing", async () => {
    const w = await world(); const r = await activationFolders(w.client, PRJ, ACT, w.f); expect(r).toMatchObject({ ok: false, code: "off" }); expect(w.drive.requests).toEqual([]);
  });
});

describe("open folder: on demand, own scope only, nothing stored", () => {
  const ready = async () => { const w = await world(); await prepareEnquiryContainer(w.client, OPP, w.f); await linkProject(w.client, PRJ, w.f); return w; };
  it("returns the address of the caller's own child only, resolved now, and refuses without the owner's boundary confirmation", async () => {
    const w = await ready(); const sales = w.fm.binds.find((b) => b.scope === "enquiry")!.root, proj = w.fm.binds.find((b) => b.scope === "project")!.root;
    const a = await openFolderCore(w.client, "enquiry", OPP, w.f); const b = await openFolderCore(w.client, "project", PRJ, w.f);
    expect(a.webUrl).toContain(sales); expect(b.webUrl).toContain(proj); expect(a.webUrl).not.toContain(proj);
    w.fm.flagsOn = { fm1: true, moves: true, boundaryValid: false };
    expect(await openFolderCore(w.client, "enquiry", OPP, w.f)).toMatchObject({ ok: false, code: "boundary" });
  });
  it("distinct guidance: renamed, displaced, missing, unreadable, forbidden; pending/moving/review without any cloud call", async () => {
    const msgs = new Set<string>();
    for (const act of ["rename", "move", "remove", "unreadable"] as const) {
      const w = await ready(); const id = w.fm.byOpp(OPP) ? "" : ""; void id; const cont = [...w.fm.conts.values()][0]!;
      if (act === "rename") w.drive.rename(cont.itemId!, "X"); if (act === "move") w.drive.move(cont.itemId!, (await w.drive.ensureFolder("root", "Z")).id); if (act === "remove") w.drive.remove(cont.itemId!); if (act === "unreadable") w.drive.failNext({ op: "getItem", kind: "unavailable", times: 1 });
      const r = await openFolderCore(w.client, "enquiry", OPP, w.f); expect(r.ok).toBe(false); msgs.add(r.message);
      expect(r.code).toBe(act === "rename" ? "renamed" : act === "move" ? "displaced" : act === "remove" ? "missing" : "unreadable");
    }
    expect(msgs.size).toBe(4);
    const w = await ready(); const cont = [...w.fm.conts.values()][0]!; const calls = w.drive.requests.length;
    cont.state = "moving"; expect(await openFolderCore(w.client, "enquiry", OPP, w.f)).toMatchObject({ code: "moving" }); cont.state = "needs_review"; expect(await openFolderCore(w.client, "enquiry", OPP, w.f)).toMatchObject({ code: "needs_review" });
    expect(w.drive.requests.length).toBe(calls);
  });
  it("a record with no job folder is legacy (the caller uses the normal Open folder); a result never carries a token", async () => {
    const w = await world(); expect(await openFolderCore(w.client, "enquiry", OPP, w.f)).toMatchObject({ legacy: true });
    const r = await ready(); expect(JSON.stringify(await openFolderCore(r.client, "enquiry", OPP, r.f))).not.toMatch(/token|SECRET|upload|download/i);
  });
});

describe("moves through the gated actions", () => {
  const prep = async () => { const w = await world(); await prepareEnquiryContainer(w.client, OPP, w.f); await linkProject(w.client, PRJ, w.f); w.fm.win(OPP); const cont = [...w.fm.conts.values()][0]!;
    const sales = w.fm.binds.find((b) => b.scope === "enquiry")!.root, proj = w.fm.binds.find((b) => b.scope === "project")!.root;
    w.drive.setPermissions(sales, { entries: [{ kind: "group", id: "g1", roles: ["read"] }] }); w.drive.setPermissions(proj, { entries: [{ kind: "group", id: "g2", roles: ["read"] }] }); return { w, cont }; };
  it("plan then confirm-and-run moves the folder; flags off or no boundary refuse before any write; a stranger (RLS: no row) is denied", async () => {
    const { w, cont } = await prep();
    const plan = await planMoveCore(w.client, cont.id, "to_in_progress", w.f); expect(plan).toMatchObject({ ok: true, plan: { kind: "to_in_progress" } });
    const stranger = await planMoveCore(w.client, "00000000-0000-4000-8000-0000000000ff", "to_in_progress", w.f); expect(stranger).toMatchObject({ ok: false, code: "not_allowed" });
    w.fm.flagsOn = { fm1: true, moves: false, boundaryValid: true }; expect(await planMoveCore(w.client, cont.id, "to_in_progress", w.f)).toMatchObject({ code: "off" });
    w.fm.flagsOn = { fm1: true, moves: true, boundaryValid: false }; expect(await planMoveCore(w.client, cont.id, "to_in_progress", w.f)).toMatchObject({ code: "boundary" });
    w.fm.flagsOn = { fm1: true, moves: true, boundaryValid: true };
    expect(w.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
    const run = await confirmAndRunMoveCore(w.client, plan.plan!.transitionId, ALL, w.f); expect(run).toMatchObject({ ok: true, state: "moved" });
    expect(await retryMoveCore(w.client, plan.plan!.transitionId, w.f)).toMatchObject({ ok: true, state: "moved" }); expect(w.drive.requests.filter((x) => x === "moveItem")).toHaveLength(1);
  });
  it("cross-company: when the signed-in person's record is in another company the gate refuses and nothing is read or moved", async () => {
    const { w, cont } = await prep(); (w.store as { authority: () => Promise<null> }).authority = async () => null;   // the database answers no rights on this scope
    const r = await planMoveCore(w.client, cont.id, "to_in_progress", w.f); expect(r).toMatchObject({ ok: false, code: "not_allowed" });
    const t = await w.fm.transitionPlan(cont.id, "to_in_progress");
    expect(await confirmAndRunMoveCore(w.client, t.id, ALL, w.f)).toMatchObject({ ok: false, state: "refused" }); expect(w.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
  });
  it("review of a flagged folder needs a manager and the boundary confirmation", async () => {
    const { w, cont } = await prep(); w.drive.rename(cont.itemId!, "OPP-0042 - Renamed"); cont.state = "needs_review";
    w.fm.canConfirm = false; expect(await reconcileContainerCore(w.client, cont.id, ALL, w.f)).toMatchObject({ ok: false, code: "not_allowed" });
    w.fm.canConfirm = true; expect(await reconcileContainerCore(w.client, cont.id, { ...ALL, accessBoundary: false }, w.f)).toMatchObject({ ok: false });
    expect(await reconcileContainerCore(w.client, cont.id, ALL, w.f)).toMatchObject({ ok: true });
  });
  it("parseConfirmation: only an explicit true counts; anything else is false; notes are capped", () => {
    expect(parseConfirmation({ activeEditing: "yes", linkedMedia: 1, accessBoundary: true, documents: true, note: "x".repeat(500) })).toMatchObject({ activeEditing: false, linkedMedia: false, accessBoundary: true });
    expect(parseConfirmation({ activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true, note: "x".repeat(500) })!.note).toHaveLength(300); expect(parseConfirmation(null)).toBeNull();
  });
});

describe("pausing file actions while a job folder is uncertain", () => {
  const cl = (r: { data?: unknown; error?: { code?: string; message: string } | null }) => ({ rpc: async () => ({ data: r.data ?? null, error: r.error ?? null }) }) as never;
  it("containerBlock: legacy and ready pass; moving and needs review stop with their own sentence; a failed read stops; FM1 not installed behaves as before", async () => {
    expect(await containerBlock(cl({ data: "legacy" }), "w")).toBeNull(); expect(await containerBlock(cl({ data: "ready" }), "w")).toBeNull();
    const m = await containerBlock(cl({ data: "moving" }), "w"), n = await containerBlock(cl({ data: "needs_review" }), "w"); expect(m).toMatch(/being moved/); expect(n).toMatch(/review/); expect(m).not.toBe(n);
    expect(await containerBlock(cl({ error: { code: "XX000", message: "db" } }), "w")).toMatch(/could not be checked/);
    expect(await containerBlock(cl({ error: { code: "PGRST202", message: "Could not find the function" } }), "w")).toMatch(/could not be checked/);   // QA3: an unnamed absence proves nothing (the established old schema is in qa3Core.test.ts)
    expect(await containerBlock({ rpc: async () => { throw new Error("x"); } } as never, "w")).toMatch(/could not be checked/);
  });
});

describe("check budget for a job-folder workspace", () => {
  const cl = (r: { data?: unknown; error?: { code?: string; message: string } | null }) => ({ rpc: async () => ({ data: r.data ?? null, error: r.error ?? null }) }) as never;
  const deps = { enabled: true } as never;
  it("a workspace inside a job folder (a prepared skeleton of folders) gets a bigger page budget for the explicit Check now; any other workspace, a missing function or a failed read keeps the ordinary one", async () => {
    expect((await checkBudget(cl({ data: "ready" }), "w", deps)).maxPages).toBeGreaterThanOrEqual(60);
    expect((await checkBudget(cl({ data: null }), "w", deps)).maxPages).toBeUndefined();
    expect((await checkBudget(cl({ error: { code: "42883", message: "function does not exist" } }), "w", deps)).maxPages).toBeUndefined();
    expect((await checkBudget({ rpc: async () => { throw new Error("x"); } } as never, "w", deps)).maxPages).toBeUndefined();
  });
});

describe("view mapping", () => {
  const row = (o: Partial<ContainerRow> = {}): ContainerRow => ({ id: "c", state: "ready", location: "enquiries", generation: 0, path: "Enquiries/2027/X", winConfirmed: false, opportunityId: "o", projectId: null, itemId: null, parentItemId: null, attempts: 0, nextAttemptAfter: null, lastErrorKind: null, salesWorkspaceId: "w1", projectWorkspaceId: null, boundaryValid: true, movesEnabled: true, canPlan: true, canConfirm: true, destination: { kind: "to_in_progress", label: "Projects in Progress" }, risks: [], openTransition: null, ...o });
  it("direct opening only when ready, attested and the caller's own workspace exists; the project reader never gets the Sales child", () => {
    expect(viewOf("enquiry", row())).toMatchObject({ canOpenDirect: true, canPlan: true });
    expect(viewOf("project", row())).toMatchObject({ canOpenDirect: false });
    // QA2: a project manager who is not on the Sales side (canPlan false) still gets Prepare on a project whose own child is not bound yet; the database decides who may link
    expect(viewOf("project", row({ canPlan: false, projectWorkspaceId: null }))).toMatchObject({ canPrepare: true });
    expect(viewOf("enquiry", row({ canPlan: false, salesWorkspaceId: null }))).toMatchObject({ canPrepare: false });
    expect(viewOf("enquiry", row({ boundaryValid: false }))).toMatchObject({ canOpenDirect: false, directBlockedReason: expect.stringContaining("not been confirmed"), canPlan: false });
    expect(viewOf("enquiry", row({ state: "moving" }))).toMatchObject({ canOpenDirect: false, canPlan: false, guidance: expect.stringContaining("being moved") });
  });
  it("pending shows the retry and when it is due; an open transition shows its guidance", () => {
    expect(viewOf("enquiry", row({ state: "pending", nextAttemptAfter: new Date(Date.now() + 60_000).toISOString() }))).toMatchObject({ retry: { due: false } });
    expect(viewOf("enquiry", row({ state: "pending" }))).toMatchObject({ retry: { due: true } });
    const v = viewOf("enquiry", row({ state: "needs_review", openTransition: { id: "t", kind: "to_in_progress", state: "needs_review", attempts: 1, lastErrorKind: "renamed", fromPath: "", toPathIntended: "", confirmed: true } }));
    expect(v).toMatchObject({ canPlan: false, canConfirm: true, openTransition: { guidance: expect.stringContaining("renamed") } });
  });
  it("an unconfirmed PLAN (recorded at the win) still lets the person start the move: the plan is the move they are about to confirm; a confirmed or running move does not offer a second plan", () => {
    const t = (state: string, confirmed = false) => ({ id: "t", kind: "to_in_progress" as const, state, attempts: 0, lastErrorKind: null, fromPath: "", toPathIntended: "", confirmed });
    expect(viewOf("enquiry", row({ openTransition: t("planned") }))).toMatchObject({ canPlan: true, openTransition: { state: "planned" } });
    expect(viewOf("enquiry", row({ openTransition: t("confirmed", true) }))).toMatchObject({ canPlan: false });
    expect(viewOf("enquiry", row({ openTransition: t("moving", true) }))).toMatchObject({ canPlan: false });
  });
  void IncompatibleScope; void Fm1DbError;
});

describe("QA2: the route is a tri-state (legacy / job folder / unavailable)", () => {
  const cl = (r: { data?: unknown; error?: { code?: string; message: string } | null }) => ({ rpc: async () => ({ data: r.data ?? null, error: r.error ?? null }) }) as never;
  const deps = { enabled: true } as never;
  it("only a positive 'legacy' answer (or an absent function) is legacy; every recognised container state is a job folder; anything else is unavailable and never legacy", async () => {
    expect(await workspaceRoute(cl({ data: "legacy" }), "w")).toEqual({ kind: "legacy" });
    expect((await workspaceRoute(cl({ error: { code: "42883", message: "function fm1_container_state(uuid) does not exist" } }), "w")).kind).toBe("unavailable");   // QA3: the markers did not report absent, so row 92 is not proven absent (established old schema: qa3Core.test.ts)
    for (const st of ["ready", "moving", "needs_review"]) expect(await workspaceRoute(cl({ data: st }), "w")).toEqual({ kind: "fm1", state: st });
    for (const bad of [null, "", "retired", "weird", 7, {}]) expect((await workspaceRoute(cl({ data: bad }), "w")).kind).toBe("unavailable");
    expect((await workspaceRoute(cl({ error: { code: "XX000", message: "internal" } }), "w")).kind).toBe("unavailable");   // a present but failing function is NOT an absent one
    expect((await workspaceRoute(cl({ error: { code: "42501", message: "permission denied for function fm1_container_state" } }), "w")).kind).toBe("unavailable");
    expect((await workspaceRoute({ rpc: async () => { throw new Error("net"); } } as never, "w")).kind).toBe("unavailable");
  });
  it("only a CONFIRMED job-folder workspace gets the 80-page budget; legacy keeps the ordinary 20; an uncertain state gets no larger budget", async () => {
    expect((await checkBudget(cl({ data: "ready" }), "w", deps)).maxPages).toBe(80);
    expect((await checkBudget(cl({ data: "legacy" }), "w", deps)).maxPages).toBeUndefined();
    expect((await checkBudget(cl({ data: "weird" }), "w", deps)).maxPages).toBeUndefined();
    expect((await checkBudget(cl({ error: { code: "XX000", message: "x" } }), "w", deps)).maxPages).toBeUndefined();
  });
});
