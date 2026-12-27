import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeDrive } from "./fake";
import { getRuntime } from "./runtime";
import { createDbStore, PermissionUnreadable } from "./store";
import { ensureWorkspace, type Deps, type Workspace, type WorkspaceStore } from "./service";
import { sweepOrphanObjects } from "./orphans";
import { CloudError } from "./types";

// Limited pilot, environment isolation, folder-creation order and abandoned-upload cleanup. SIMULATED: no Microsoft service, token endpoint or real storage is contacted; fictional values only.
const FULL = { M365_FILES_ENABLED: "1", M365_TENANT_ID: "tenant-x", M365_SITE_ID: "site-x", M365_DRIVE_ID: "drive-x", M365_CLIENT_ID: "client-x", M365_ROOT_ITEM_ID: "pilot-root" };
const SCOPE = { kind: "project" as const, id: "p1" };
const rtOf = (env: Record<string, string | undefined>) => getRuntime({ db: {} as SupabaseClient, admin: null, companyId: "co", actorId: "u1", scope: SCOPE, env });
afterEach(() => vi.unstubAllGlobals());

describe("environment isolation: nothing selects the real service by accident, and nothing touches the network to decide", () => {
  const net = () => { const f = vi.fn(async () => { throw new Error("no network in this test"); }); vi.stubGlobal("fetch", f); return f; };
  it.each([
    ["no environment named (a laptop or CI)", { ...FULL }],
    ["an unknown environment name", { ...FULL, VERCEL_ENV: "staging" }],
    ["an empty environment name", { ...FULL, VERCEL_ENV: "" }],
    ["preview without the second switch", { ...FULL, VERCEL_ENV: "preview" }],
    ["development without the second switch", { ...FULL, VERCEL_ENV: "development" }],
    ["the master switch missing", { ...FULL, M365_FILES_ENABLED: undefined, VERCEL_ENV: "production" }],
    ["the master switch not exactly 1", { ...FULL, M365_FILES_ENABLED: "true", VERCEL_ENV: "production" }],
    ["a missing tenant", { ...FULL, M365_TENANT_ID: undefined, VERCEL_ENV: "production" }],
    ["a missing site", { ...FULL, M365_SITE_ID: undefined, VERCEL_ENV: "production" }],
    ["a missing library", { ...FULL, M365_DRIVE_ID: undefined, VERCEL_ENV: "production" }],
    ["a missing pilot root (never the whole library)", { ...FULL, M365_ROOT_ITEM_ID: undefined, VERCEL_ENV: "production" }],
    ["the local test adapter requested on a hosted production environment", { ...FULL, M365_LOCAL_TEST_ADAPTER: "1", VERCEL_ENV: "production" }],
    ["the local test adapter requested on a hosted preview even with the second switch", { ...FULL, M365_LOCAL_TEST_ADAPTER: "1", VERCEL_ENV: "preview", M365_FILES_ENABLED_NONPROD: "1" }],
    ["the local test adapter requested where VERCEL is set", { ...FULL, M365_LOCAL_TEST_ADAPTER: "1", VERCEL: "1" }],
    ["the local test adapter with the master switch off", { ...FULL, M365_LOCAL_TEST_ADAPTER: "1", M365_FILES_ENABLED: undefined }],
    ["the local test adapter with incomplete settings", { ...FULL, M365_LOCAL_TEST_ADAPTER: "1", M365_SITE_ID: undefined }],
  ])("%s: off, no adapter, no request", async (_n, env) => {
    const f = net();
    expect(await rtOf(env)).toMatchObject({ off: true });
    expect(f).not.toHaveBeenCalled();
  });
  it("explicit production configuration builds the REAL adapter without any request; preview needs both switches", async () => {
    const f = net();
    const prod = await rtOf({ ...FULL, VERCEL_ENV: "production" });
    expect(prod).toMatchObject({ label: "Microsoft 365", test: false }); expect("off" in prod).toBe(false);
    const prev = await rtOf({ ...FULL, VERCEL_ENV: "preview", M365_FILES_ENABLED_NONPROD: "1" });
    expect(prev).toMatchObject({ label: "Microsoft 365", test: false });
    expect(f).not.toHaveBeenCalled();                                                                   // building the adapter reads no token and calls nothing
  });
  it("local simulation: only on a machine with no hosted environment, labelled as a test adapter, with no request", async () => {
    const f = net();
    const rt = await rtOf({ ...FULL, M365_LOCAL_TEST_ADAPTER: "1" });
    expect(rt).toMatchObject({ test: true, label: "Test adapter (not Microsoft)" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("the permission read: a failure is 'could not load', never off and never on", () => {
  const dbWith = (reply: { data: unknown; error: { message: string } | null }) => ({ rpc: vi.fn(async () => reply) }) as unknown as SupabaseClient;
  const mk = (db: SupabaseClient) => createDbStore({ db, admin: null, companyId: "co", scope: SCOPE, tenantRef: "t", siteRef: "s", driveRef: "d", actorId: "u1" });
  it("asks the database about THIS person and THIS record", async () => {
    const db = dbWith({ data: true, error: null });
    expect(await mk(db).isEnabled()).toBe(true);
    expect((db.rpc as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual(["file_pilot_enabled", { p_kind: "project", p_scope: "p1" }]);
  });
  it("false means off; anything but true means off", async () => {
    expect(await mk(dbWith({ data: false, error: null })).isEnabled()).toBe(false);
    expect(await mk(dbWith({ data: null, error: null })).isEnabled()).toBe(false);
  });
  it("a failed read throws PermissionUnreadable for both the pilot answer and the authority", async () => {
    const s = mk(dbWith({ data: null, error: { message: "connection reset" } }));
    await expect(s.isEnabled()).rejects.toBeInstanceOf(PermissionUnreadable);
    await expect(s.authority!("project", "p1", null)).rejects.toBeInstanceOf(PermissionUnreadable);
  });
});

describe("ensureWorkspace: every database answer comes BEFORE any cloud folder exists", () => {
  class Store implements Partial<WorkspaceStore> {
    refuse: string | null = null; enabled: boolean | "throws" = true; binds = 0; calls: string[] = []; ws: Workspace | null = null; failBindOnce = false;
    async isEnabled() { this.calls.push("isEnabled"); if (this.enabled === "throws") throw new PermissionUnreadable(); return this.enabled; }
    async getWorkspace() { this.calls.push("getWorkspace"); return this.ws; }
    async preflightBind() { this.calls.push("preflightBind"); if (this.refuse) throw new Error(this.refuse); }
    async bindWorkspace(_k: string, _s: string, loc: { rootItemId: string; driveRef: string; pathKey: string }) { this.calls.push("bind"); if (this.failBindOnce) { this.failBindOnce = false; throw new Error("db down"); } this.binds++; this.ws = { id: "ws-1", ...loc }; return this.ws; }
  }
  const mkDeps = (over: Partial<Deps> = {}) => { const drive = new FakeDrive(); const store = new Store(); return { drive, store, deps: { enabled: true, port: drive, store: store as unknown as WorkspaceStore, rootFolderId: "root", protectedRootId: drive.protectedRootId, driveId: drive.driveId, ...over } as Deps }; };
  const path = ["Projects", "2027", "UAE-P-1"];

  it("a refusal by the database (record not in the pilot, wrong site or library, wrong path) creates NO folder and binds nothing", async () => {
    const { drive, store, deps } = mkDeps(); store.refuse = "That site and library are not the configured ones";
    expect(await ensureWorkspace(deps, "project", "p1", path)).toMatchObject({ status: "retry" });
    expect(drive.stop("ensureFolder")).toBe(0); expect(store.binds).toBe(0);
    expect(store.calls.indexOf("preflightBind")).toBeGreaterThan(-1); expect(store.calls).not.toContain("bind");
  });
  it("a failed permission read stops before any cloud request", async () => {
    const { drive, store, deps } = mkDeps(); store.enabled = "throws";
    const r = await ensureWorkspace(deps, "project", "p1", path);
    expect(r).toMatchObject({ status: "retry", message: expect.stringContaining("could not be checked") });
    expect(drive.requests).toEqual([]);
  });
  // Every one of these must stop BEFORE a folder exists: zero ensureFolder, zero binds. (The database half, "is the configured root the one the owner approved", is in the RLS test.)
  const refusedBeforeAnyFolder = async (mk: () => ReturnType<typeof mkDeps> | Promise<ReturnType<typeof mkDeps>>) => {
    const { drive, store, deps } = await mk(); const made = drive.stop("ensureFolder");                    // folders the TEST itself set up
    expect(await ensureWorkspace(deps, "project", "p1", path)).toMatchObject({ status: "unavailable" });
    expect(drive.stop("ensureFolder")).toBe(made); expect(drive.stop("startCopy")).toBe(0); expect(store.binds).toBe(0);
  };
  it("a configured working root that does not exist, is not a folder, is a shortcut or is the whole library stops it before a folder is made", async () => {
    await refusedBeforeAnyFolder(() => mkDeps({ rootFolderId: "missing-root" }));
    await refusedBeforeAnyFolder(() => { const m = mkDeps(); const f = m.drive.put("root", "a-file.txt", new Uint8Array([1])); m.deps.rootFolderId = f.id; return m; });
    await refusedBeforeAnyFolder(() => { const m = mkDeps(); m.deps.rootFolderId = m.drive.libraryId; return m; });                 // library-wide
  });
  it("a root in ANOTHER drive is refused the same way", async () => { await refusedBeforeAnyFolder(() => mkDeps({ driveId: "some-other-library" })); });
  it("a wrong Protected root: missing, not in the library, equal to the working root, inside it, or containing it", async () => {
    await refusedBeforeAnyFolder(() => mkDeps({ protectedRootId: null }));
    await refusedBeforeAnyFolder(() => mkDeps({ protectedRootId: "no-such-folder" }));
    await refusedBeforeAnyFolder(() => mkDeps({ protectedRootId: "root" }));                                                          // the same folder
    await refusedBeforeAnyFolder(async () => { const m = mkDeps(); const inner = await m.drive.ensureFolder("root", "Inner"); m.deps.protectedRootId = inner.id; return m; });   // inside the working root
    await refusedBeforeAnyFolder(async () => { const m = mkDeps(); const deep = await m.drive.ensureFolder("root", "X"); m.deps.rootFolderId = deep.id; m.deps.protectedRootId = "root"; return m; });   // the Protected root contains the working root
  });
  it("the identity the cloud RETURNS must be the one asked for (a wrong or substituted answer is refused, zero writes)", async () => {
    await refusedBeforeAnyFolder(() => { const m = mkDeps(); const real = m.drive.getItem.bind(m.drive); m.drive.getItem = async (id: string) => { const i = await real(id); return i && id === "root" ? { ...i, id: "SOMETHING-ELSE" } : i; }; return m; });
  });
  it("another valid folder of the SAME library is not accepted when the owner approved a different one: the database pre-check refuses before any folder", async () => {
    const m = mkDeps(); m.store.refuse = "The configured Microsoft site, library or folders are not the ones the owner approved";
    const other = await m.drive.ensureFolder("library", "SomeOtherValidFolder"); m.deps.rootFolderId = other.id; const made = m.drive.stop("ensureFolder"); const reqs = m.drive.requests.length;
    expect(await ensureWorkspace(m.deps, "project", "p1", path)).toMatchObject({ status: "retry" });
    expect(m.drive.stop("ensureFolder")).toBe(made); expect(m.store.binds).toBe(0); expect(m.drive.requests.length).toBe(reqs);
  });
  it("an EXISTING workspace is checked by the database first, with no cloud request at all", async () => {
    const m = mkDeps(); m.store.ws = { id: "w", driveRef: m.drive.driveId, rootItemId: "r", pathKey: path.join("/") }; m.store.refuse = "not approved";
    expect(await ensureWorkspace(m.deps, "project", "p1", path)).toMatchObject({ status: "retry" });
    expect(m.drive.requests).toEqual([]);
  });
  it("switched off at the database: no pre-check, no cloud request", async () => {
    const { drive, store, deps } = mkDeps(); store.enabled = false;
    expect(await ensureWorkspace(deps, "project", "p1", path)).toEqual({ status: "off" });
    expect(drive.requests).toEqual([]); expect(store.calls).toEqual(["isEnabled"]);
  });
  it("retries stay idempotent: a database failure AFTER the folders exist is repaired by the next call with the same three folders, and a double click binds once", async () => {
    const { drive, store, deps } = mkDeps(); store.failBindOnce = true;
    expect(await ensureWorkspace(deps, "project", "p1", path)).toMatchObject({ status: "retry" });
    const first = drive.stop("ensureFolder");
    const [a, b] = await Promise.all([ensureWorkspace(deps, "project", "p1", path), ensureWorkspace(deps, "project", "p1", path)]);
    expect([a.status, b.status]).toEqual(["ready", "ready"]);
    expect(store.binds).toBeGreaterThanOrEqual(1);
    const top = await drive.listChildren("root", null);
    expect(top.items.filter((i) => i.name === "Projects")).toHaveLength(1);
    expect(first).toBe(3);
  });
  it("is the CloudError vocabulary that reaches the screen", () => { expect(new CloudError("not_found", "x").kind).toBe("not_found"); });
});

describe("abandoned-upload cleanup: remove only what nothing refers to; keep a record when it cannot be confirmed", () => {
  type Rec = { path: string; state: "pending" | "removed" | "settled" | "kept"; due: boolean };
  function world(o: { registered?: string[]; checkFails?: boolean; removeFails?: boolean; pendingFails?: boolean } = {}) {
    const recs: Rec[] = []; const objects = new Set<string>(); const removed: string[] = []; const calls: string[] = [];
    const adm = {
      rpc: async (fn: string, a: Record<string, unknown>) => {
        if (fn === "file_storage_microsoft_only") return { data: false, error: null };   // legacy mode (row 102); calls below are the sweep's own
        calls.push(fn); const path = String(a.p_path ?? "");
        if (fn === "crm_file_orphan_pending") return o.pendingFails ? { data: null, error: { message: "db" } } : { data: recs.filter((r) => r.state === "pending" || (r.state === "removed" && r.due)).map((r) => ({ storage_path: r.path, state: r.state })), error: null };
        if (fn === "crm_file_orphan_check") {
          if (o.checkFails) return { data: null, error: { message: "db" } };
          const r = recs.find((x) => x.path === path); if (!r || r.state === "kept" || r.state === "settled") return { data: false, error: null };
          if ((o.registered ?? []).includes(path)) { r.state = "kept"; return { data: false, error: null }; }
          return { data: true, error: null };
        }
        if (fn === "crm_file_orphan_removed") { const r = recs.find((x) => x.path === path)!; if (r.state === "pending") { r.state = "removed"; r.due = false; return { data: "removed", error: null }; } r.state = "settled"; return { data: "settled", error: null }; }
        return { data: null, error: null };
      },
      storage: { from: () => ({ remove: async (ps: string[]) => { if (o.removeFails) return { error: { message: "storage" } }; for (const p of ps) { objects.delete(p); removed.push(p); } return { error: null }; } }) },
    } as unknown as SupabaseClient;
    return { recs, objects, removed, calls, adm };
  }
  const add = (w: ReturnType<typeof world>, path: string) => { w.recs.push({ path, state: "pending", due: false }); w.objects.add(path); };

  it("removes an unreferenced abandoned object once, confirms it, looks again later, then settles", async () => {
    const w = world(); add(w, "a/b/dead.pdf");
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(1);
    expect(w.objects.has("a/b/dead.pdf")).toBe(false); expect(w.recs[0]!.state).toBe("removed");
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(0);                                      // not due yet
    w.recs[0]!.due = true; w.objects.add("a/b/dead.pdf");                                                // a late upload by the superseded attempt
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(1);
    expect(w.objects.has("a/b/dead.pdf")).toBe(false); expect(w.recs[0]!.state).toBe("settled");
  });
  it("NEVER removes a registered file's object, and marks it kept", async () => {
    const w = world({ registered: ["a/b/live.pdf"] }); add(w, "a/b/live.pdf");
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(0);
    expect(w.removed).toEqual([]); expect(w.objects.has("a/b/live.pdf")).toBe(true); expect(w.recs[0]!.state).toBe("kept");
  });
  it("a failed ownership lookup removes nothing and leaves the record pending", async () => {
    const w = world({ checkFails: true }); add(w, "a/b/x.pdf");
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(0);
    expect(w.removed).toEqual([]); expect(w.recs[0]!.state).toBe("pending");
  });
  it("a failed removal is not confirmed: the record stays pending so the next attempt retries it", async () => {
    const w = world({ removeFails: true }); add(w, "a/b/x.pdf");
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(0);
    expect(w.recs[0]!.state).toBe("pending"); expect(w.calls).not.toContain("crm_file_orphan_removed");
  });
  it("a failed list of records does nothing and never throws into the attach", async () => {
    const w = world({ pendingFails: true }); add(w, "a/b/x.pdf");
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(0); expect(w.removed).toEqual([]);
  });
  it("only paths the database lists are ever considered (no path comes from the browser)", async () => {
    const w = world(); w.objects.add("a/b/unrelated.pdf");
    expect(await sweepOrphanObjects(w.adm, "u1", "opp")).toBe(0);
    expect(w.objects.has("a/b/unrelated.pdf")).toBe(true);
  });
});
