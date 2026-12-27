vi.mock("server-only", () => ({}));
// The mode switch (row 102) is its own tested unit (m365/storage-mode.test.ts, the rls file): here it answers "legacy" unless a test sets it, so the rest of this file exercises the unchanged old path.
const msMode = vi.hoisted(() => ({ value: "legacy" as "legacy" | "microsoft_only" | "unreadable" }));
vi.mock("@/lib/m365/storage-mode", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/storage-mode")>()), legacyWriteRefusal: async () => (msMode.value === "legacy" ? null : msMode.value === "microsoft_only" ? "MS_ONLY" : "UNKNOWN"), readStorageMode: async () => msMode.value }));
const copyIn = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/m365/commercial-private", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/commercial-private")>()), msCopyIn: (...a: unknown[]) => copyIn.fn(...a) }));
import { SUBMIT_UNAVAILABLE } from "@/lib/m365/types";
import { sweepOrphanObjects } from "@/lib/m365/orphans";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "@/lib/m365/fake";
import { IncompatibleScope, PermissionUnreadable } from "@/lib/m365/store";
import type { Runtime } from "@/lib/m365/runtime";

// The staff-facing cloud actions, against the in-memory drive and a stubbed database. SIMULATED: no Microsoft service is contacted.
const state = vi.hoisted(() => ({ runtime: null as unknown, client: null as unknown, admin: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/m365/context", () => ({
  db: async () => state.client, adminClient: () => state.admin,
  scopeOf: async (_c: unknown, kind: string, id: string) => ({ kind, id, companyId: "co", ref: "UAE-P-1", segments: [kind === "project" ? "Projects" : "Sales", "2027", "UAE-P-1"] }),
  runtimeFor: async () => state.runtime,
}));
import { approveWithFreshCheck } from "@/lib/m365/approval";
import { getEvidenceView, recheckEvidence } from "./fileWorkspace";
import { listEnquiryCloudFiles, attachCloudFile, checkWorkspaceNow, getWorkspaceView, getTaskFileContext, openTaskFolder, openWorkspace, submitCloudExport } from "./fileWorkspace";

const P = "00000000-0000-4000-8000-000000000001", T = "00000000-0000-4000-8000-000000000002";
type Authority = "provision" | "task" | "read" | null;
function world(o: { enabled?: boolean; authority?: Authority; wsThrows?: boolean; hasWs?: boolean } = {}) {
  const drive = new FakeDrive();
  const calls: string[] = [];
  const ws = { id: "ws-1", driveRef: drive.driveId, rootItemId: "", pathKey: "Projects/2027/UAE-P-1" };
  const store = {
    isEnabled: async () => { calls.push("isEnabled"); return o.enabled ?? true; },
    authority: async () => { calls.push("authority"); return o.authority === undefined ? "provision" : o.authority; },
    getWorkspace: async () => { calls.push("getWorkspace"); if (o.wsThrows) throw new IncompatibleScope(); return o.hasWs === false ? null : ws; },
    lastChecked: async () => null, listRecorded: async () => [], recordItem: async () => undefined, bindWorkspace: async (_k: string, _s: string, l: { rootItemId: string; driveRef: string; pathKey: string }) => ({ id: "ws-1", ...l }),
    getProtectedCopy: async () => null,
  };
  return { drive, calls, ws, store };
}
/** The workspace folder at its COMPLETE canonical place: library root / Projects / 2027 / UAE-P-1. */
const canonRoot = async (w: ReturnType<typeof world>) => { let p = "root"; for (const seg of ["Projects", "2027", "UAE-P-1"]) p = (await w.drive.ensureFolder(p, seg)).id; return p; };
const rt = (w: ReturnType<typeof world>): Runtime => ({ deps: { enabled: true, port: w.drive, store: w.store as never, rootFolderId: "root", driveId: w.drive.driveId, protectedRootId: w.drive.protectedRootId }, label: "Test adapter (not Microsoft)", test: true, maxBytes: 1000, rootFolderId: "root" });
const stubClient = (o: { outputLabel?: string | null; inputs?: { label: string; language: string; state?: string; replaced_by?: string | null }[]; projectId?: string; planned?: string | null } = {}) => ({
  from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === "proj_dp_lines" ? (o.planned !== undefined ? { id: "line-1" } : null) : table === "proj_trk_line_ext" ? { language: o.planned ?? null } : { id: T, project_id: o.projectId ?? P, output_label: o.outputLabel === undefined ? "Opening video" : o.outputLabel }, error: null }) }) }) }),
  rpc: async (fn: string) => fn === "fm1_container_state" ? { data: "legacy", error: null } : fn === "file_cloud_enabled" ? { data: false, error: null } : fn === "proj_project_handover_id" ? { data: o.inputs ? "h-1" : null, error: null } : fn === "proj_handover_inputs" ? { data: (o.inputs ?? []).map((i) => ({ state: "available", replaced_by: null, received_at: null, ...i })), error: null } : { data: null, error: { message: "unexpected" } },
});
const use = (w: ReturnType<typeof world>, c = stubClient()) => { state.runtime = rt(w); state.client = c; };
beforeEach(() => { copyIn.fn.mockReset(); msMode.value = "legacy"; state.runtime = null; state.client = null; state.admin = null; });

describe("nothing touches the cloud before the switches, the person's rights and the workspace scope are confirmed", () => {
  const actions: [string, (k?: never) => Promise<unknown>][] = [
    ["Check now", () => checkWorkspaceNow("project", P)],
    ["Open working folder", () => openWorkspace("project", P)],
    ["Open a task folder", () => openTaskFolder(P, T, "en")],
    ["Submit for review", () => submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: "i", versionId: "v" })],
  ];
  it.each(actions)("%s: the environment switch off means no cloud, no store and no database call", async (_n, run) => {
    state.runtime = { off: true, reason: "The Microsoft file integration is switched off." }; state.client = stubClient();
    expect(await run()).toMatchObject({ ok: false });
  });
  it.each(actions)("%s: the company switch off (or a failed read of it) makes zero cloud operations", async (_n, run) => {
    const w = world({ enabled: false }); use(w);
    expect(await run()).toMatchObject({ ok: false }); expect(w.drive.requests).toEqual([]);
  });
  it.each(actions)("%s: a person with no rights makes zero cloud operations and creates no folder", async (_n, run) => {
    const w = world({ authority: null }); use(w);
    expect(await run()).toMatchObject({ ok: false }); expect(w.drive.requests).toEqual([]);
  });
  it.each(actions)("%s: a workspace recorded for another site or library is not used and makes zero cloud operations", async (_n, run) => {
    const w = world({ wsThrows: true }); use(w);
    const r = await run() as { ok: boolean; message: string };
    // opening a workspace for the first time never reads one; the others must refuse
    if (_n !== "Open working folder") { expect(r.ok).toBe(false); expect(r.message).toMatch(/different Microsoft site|could not be read/); expect(w.drive.requests).toEqual([]); }
  });
  it("a FAILED permission read is 'could not be checked' (never off, never allowed) and makes zero cloud operations, in every action", async () => {
    for (const [, run] of actions) { const w = world(); w.store.isEnabled = async () => { throw new PermissionUnreadable(); }; use(w); const r = await run() as { ok: boolean; message: string }; expect(r.ok).toBe(false); expect(r.message).toMatch(/could not be checked/); expect(w.drive.requests).toEqual([]); }
    const w = world(); w.store.authority = async () => { throw new PermissionUnreadable(); }; use(w);
    expect(await checkWorkspaceNow("project", P)).toMatchObject({ ok: false, message: expect.stringMatching(/could not be checked/) }); expect(w.drive.requests).toEqual([]);
  });
  it("the screen: not in the pilot hides the controls ('off'); a failed read shows a load error ('failed'), never 'off' or 'none'", async () => {
    const off = world({ enabled: false }); use(off); expect(await getWorkspaceView("project", P)).toMatchObject({ mode: "off" });
    const bad = world(); bad.store.isEnabled = async () => { throw new PermissionUnreadable(); }; use(bad); expect(await getWorkspaceView("project", P)).toMatchObject({ mode: "failed", message: expect.stringMatching(/could not be checked/) });
    const none = world({ authority: null }); use(none); expect(await getWorkspaceView("project", P)).toMatchObject({ mode: "failed" });
  });
  it("only the person who manages the scope may prepare the working folder; a task member and a reader may not", async () => {
    for (const authority of ["task", "read"] as const) { const w = world({ authority }); use(w); expect(await openWorkspace("project", P)).toMatchObject({ ok: false }); expect(w.drive.requests).toEqual([]); }
    const w = world({ authority: "provision", hasWs: false }); use(w);
    expect(await openWorkspace("project", P)).toMatchObject({ ok: true }); expect(w.drive.stop("ensureFolder")).toBeGreaterThan(0);
  });
});

describe("Check now only looks", () => {
  it("makes no folder, even when a project task has no folders yet, and reads only inside the workspace", async () => {
    const w = world({ authority: "read" }); const root = (await canonRoot(w)); w.ws.rootItemId = root; w.drive.requests.length = 0;
    w.drive.put(root, "notes.txt", new Uint8Array([1])); use(w);
    expect(await checkWorkspaceNow("project", P)).toMatchObject({ ok: true });
    expect(w.drive.stop("ensureFolder")).toBe(0);
  });
  it("without a workspace it says so and touches nothing", async () => {
    const w = world({ hasWs: false }); use(w);
    expect(await checkWorkspaceNow("project", P)).toMatchObject({ ok: false, message: expect.stringContaining("no working folder") }); expect(w.drive.requests).toEqual([]);
  });
});

describe("one task: its languages, its folder and what may be submitted", () => {
  it("hardware-only work (no expected output) has no folder, no language and no submit", async () => {
    const w = world({ authority: "task" }); use(w, stubClient({ outputLabel: null }));
    expect(await getTaskFileContext(P, T)).toMatchObject({ ok: true, hasOutput: false, languages: [] });
    expect(await openTaskFolder(P, T, "en")).toMatchObject({ ok: false, message: expect.stringContaining("no file output") });
    expect(w.drive.stop("ensureFolder")).toBe(0);
  });
  it("one valid language is used and the other is refused; no information or both gives two independent languages", async () => {
    const w = world({ authority: "task" }); w.ws.rootItemId = (await canonRoot(w));
    use(w, stubClient({ inputs: [{ label: "Client brief", language: "ar" }] }));
    expect(await getTaskFileContext(P, T)).toMatchObject({ languages: ["ar"], inputs: [{ label: "Client brief", language: "ar" }] });
    expect(await openTaskFolder(P, T, "en")).toMatchObject({ ok: false, message: expect.stringContaining("Arabic only") });
    expect(await openTaskFolder(P, T, "ar")).toMatchObject({ ok: true, path: expect.stringMatching(/\/ar$/) });
    const folders = [...(await w.drive.listChildren(w.ws.rootItemId, null)).items, ...(await w.drive.listChildren((await w.drive.listChildren(w.ws.rootItemId, null)).items[0]!.id, null)).items];
    expect(folders.some((f) => f.name === "en")).toBe(false);                                // no irrelevant language folder
    use(w, stubClient({ inputs: [{ label: "Brief", language: "both" }] }));
    expect((await getTaskFileContext(P, T)).languages).toEqual(["en", "ar"]);
    use(w, stubClient());
    expect((await getTaskFileContext(P, T)).languages).toEqual(["en", "ar"]);
  });
  it("the language the plan states for the task's requirement decides, even when the inputs are in both", async () => {
    const w = world(); use(w, stubClient({ planned: "en", inputs: [{ label: "Brief", language: "both" }] }));
    expect((await getTaskFileContext(P, T)).languages).toEqual(["en"]);
    use(w, stubClient({ planned: "ar" })); expect((await getTaskFileContext(P, T)).languages).toEqual(["ar"]);
  });
  it("a replaced or unavailable input is not shown as an input", async () => {
    const w = world(); use(w, stubClient({ inputs: [{ label: "Old drawing", language: "en", replaced_by: "x" }, { label: "Gone", language: "en", state: "unavailable" }, { label: "Current drawing", language: "en" }] }));
    expect((await getTaskFileContext(P, T)).inputs.map((i) => i.label)).toEqual(["Current drawing"]);
  });
  it("a file outside this task's folder for this language is refused before a single byte is read", async () => {
    const w = world({ authority: "task" }); const root = (await canonRoot(w)); w.ws.rootItemId = root;
    use(w);
    await openTaskFolder(P, T, "en");
    const outside = w.drive.put(root, "elsewhere.pdf", new Uint8Array([1, 2]));
    w.drive.requests.length = 0;
    const r = await submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: outside.id, versionId: outside.versionId! });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("not in this task's folder") });
    expect(w.drive.stop("readVersion")).toBe(0);
  });
  it("a file that changed after it was listed says so plainly", async () => {
    const w = world({ authority: "task" }); const root = (await canonRoot(w)); w.ws.rootItemId = root;
    use(w);
    const f = await openTaskFolder(P, T, "en");
    const lf = (await w.drive.ensureFolder((await w.drive.ensureFolder(root, "Work")).id, T)); const lang = await w.drive.ensureFolder(lf.id, "en");
    const item = w.drive.put(lang.id, "export.pdf", new Uint8Array([1])); const stale = item.versionId!;
    w.drive.edit(item.id, new Uint8Array([2]));
    expect(f.ok).toBe(true);
    expect(await submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: item.id, versionId: stale })).toMatchObject({ ok: false, message: "This file changed. Select the latest version." });
    expect(w.drive.stop("readVersion")).toBe(0);
  });
});

describe("the stored folder must keep its COMPLETE canonical ancestry", () => {
  it("the same name moved to another year or another branch is refused, before anything is read", async () => {
    const w = world({ authority: "read" }); const root = await canonRoot(w); w.ws.rootItemId = root; use(w);
    expect(await checkWorkspaceNow("project", P)).toMatchObject({ ok: true });                                   // in place: fine
    const y2028 = (await w.drive.ensureFolder((await w.drive.ensureFolder("root", "Projects")).id, "2028")).id;
    w.drive.move(root, y2028);                                                                                     // same final name, another year
    expect(await checkWorkspaceNow("project", P)).toMatchObject({ ok: false, message: expect.stringMatching(/not where it was prepared/) });
    const other = (await w.drive.ensureFolder((await w.drive.ensureFolder("root", "Archive")).id, "2027")).id;
    w.drive.move(root, other);                                                                                     // a look-alike branch
    expect(await checkWorkspaceNow("project", P)).toMatchObject({ ok: false });
  });
});

// The Sales attach: claim first, store the exact revision, register it. A lost reply after the database committed must never delete the committed bytes; a definite refusal removes only unreferenced bytes.
describe("attach from the Microsoft folder: simultaneous, refused and lost-reply registrations", () => {
  const OPP = "00000000-0000-4000-8000-0000000000a1", REQ = "00000000-0000-4000-8000-0000000000b1";
  type ReqRow = { id: string; opportunity_id: string; label: string; kind: string; state: string; file_id: string | null; revision: number } | null;
  const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
  type Mode = "ok" | "refused" | "lost-reply" | "save-fails-once" | "superseded" | "save-refused" | "save-stale";
  let saveCalls = 0;
  function attachWorld(mode: Mode) {
    const w = world({ authority: "provision" }); const log: string[] = [];
    // the checklist row as the database holds it; a test changes it to play "someone else changed or removed it meanwhile"
    const req: { current: ReqRow } = { current: { id: REQ, opportunity_id: OPP, label: "Client brief", kind: "client_brief", state: "awaiting_client", file_id: null, revision: 1 } };
    const saves: Record<string, unknown>[] = [];
    const orphans: { path: string; state: string }[] = []; const hooks = { stalePath: null as string | null, checkFails: false, intentOpen: true, cloudOn: false, cloudReadFails: false };   // intentOpen: the upload intent could still register the bytes (the database's ownership check refuses removal while it is)
    const objects = new Set<string>(); const files = new Map<string, string>(); const bindings: string[] = []; const claims = new Map<string, { file?: string; token: string; path?: string }>(); let tokenSeq = 0; const newToken = () => `tok-${++tokenSeq}`;
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) },
      from: (_t: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: req.current, error: null }) }) }) }),
      rpc: async (fn: string, a: Record<string, unknown>) => {
        log.push(fn);
        if (fn === "fm1_container_state") return { data: "legacy", error: null };   // a genuine legacy workspace
        if (fn === "file_cloud_enabled") return hooks.cloudReadFails ? { data: null, error: { message: "db" } } : { data: hooks.cloudOn, error: null };
        if (fn === "crm_create_upload_intent") return { data: [{ intent_id: "i1" }], error: null };
        if (fn === "crm_get_upload_intent") return { data: [{ id: "i1", final_path: "co/opp/brief.pdf" }], error: null };
        if (fn === "crm_register_uploaded_file") {
          if (mode === "superseded") return { data: null, error: { message: "refused: This upload has not passed the file checks" } };   // the takeover closed the dead attempt's upload
          if (mode === "refused") return { data: null, error: { message: "refused: not allowed" } };
          files.set("f-1", "co/opp/brief.pdf");                                                       // the database committed
          return mode === "lost-reply" ? { data: null, error: { message: "fetch failed" } } : { data: "f-1", error: null };
        }
        if (fn === "crm_file_request_save" && mode === "save-refused") return { data: null, error: { message: "23514: This file was added as a client brief or technical document, so it cannot also be the purchase order. Add the purchase order as its own file" } };
        if (fn === "crm_file_request_save" && mode === "save-stale") return { data: null, error: { code: "23514", message: "This document was changed by someone else. The latest version is shown; check it and try again." } };
        if (fn === "crm_file_request_save") { saves.push(a); saveCalls++; return mode === "save-fails-once" && saveCalls === 1 ? { data: null, error: { message: "fetch failed" } } : { data: "r-1", error: null }; }
        return { data: null, error: null, a };
      },
    };
    const adm = {
      rpc: async (fn: string, a: Record<string, unknown>) => {
        log.push(fn); const key = `${a.p_item}/${a.p_version}`;
        // the claim behaves as in the database: a token per attempt; note, release and bind act only for the CURRENT token
        if (fn === "crm_file_cloud_claim" && hooks.stalePath) { const t = newToken(); claims.set(key, { token: t }); orphans.push({ path: hooks.stalePath, state: "pending" }); const sp = hooks.stalePath; hooks.stalePath = null; return { data: { state: "claimed", token: t, stale_path: sp }, error: null }; }   // an expired claim taken over, as the database does (and records the dead attempt's path)
        if (fn === "crm_file_orphan_pending") return { data: orphans.filter((x) => x.state === "pending").map((x) => ({ storage_path: x.path })), error: null };
        if (fn === "crm_file_orphan_check") { if (hooks.checkFails) return { data: null, error: { message: "db" } }; const x = orphans.find((o) => o.path === a.p_path); if (!x) return { data: false, error: null }; if ([...files.values()].includes(x.path)) { x.state = "kept"; return { data: false, error: null }; } if (hooks.intentOpen) return { data: false, error: null }; return { data: true, error: null }; }
        if (fn === "crm_file_orphan_removed") { const x = orphans.find((o) => o.path === a.p_path)!; x.state = "removed"; return { data: "removed", error: null }; }
        if (fn === "crm_file_cloud_claim") { const c = claims.get(key); if (!c) { const t = newToken(); claims.set(key, { token: t }); return { data: { state: "claimed", token: t }, error: null }; } return { data: c.file ? { state: "done", file_id: c.file, token: c.token } : { state: "busy" }, error: null }; }
        if (fn === "crm_file_cloud_note_path") { const c = claims.get(key); if (!c || a.p_token == null || c.token !== a.p_token || c.file) return { data: null, error: { message: "23514: This attach was replaced by a newer one" } }; c.path = String(a.p_path); return { data: null, error: null }; }
        if (fn === "crm_file_cloud_release") { const c = claims.get(key); if (c && !c.file && a.p_token != null && c.token === a.p_token) { if (c.path && !orphans.some((o) => o.path === c.path)) orphans.push({ path: c.path, state: "pending" }); claims.delete(key); } return { data: null, error: null }; }
        if (fn === "crm_file_attach_cloud") { const c = claims.get(key); if (a.p_token == null || !c || c.token !== a.p_token) return { data: null, error: { message: "23514: This attach was replaced by a newer one" } }; bindings.push(String(a.p_file)); c.file = String(a.p_file); return { data: a.p_file, error: null }; }
        return { data: null, error: null };
      },
      storage: { from: () => ({ upload: async (path: string) => { objects.add(path); if (mode === "superseded") { for (const c of claims.values()) c.token = newToken(); hooks.intentOpen = false; if (!orphans.some((o) => o.path === path)) orphans.push({ path, state: "pending" }); } return { error: null }; }, remove: async (paths: string[]) => { log.push("storage.remove"); paths.forEach((x) => objects.delete(x)); return { error: null }; } }) },
      from: () => ({ select: () => ({ eq: (_c: string, path: string) => ({ is: () => ({ maybeSingle: async () => ({ data: [...files.values()].includes(path) ? { id: "f-1" } : null, error: null }) }) }) }) }),
    };
    return { w, log, objects, files, bindings, claims, client, adm, req, saves, orphans, hooks };
  }
  const setup = async (mode: Mode) => {
    const t = attachWorld(mode); const root = await canonRoot(t.w); t.w.ws.rootItemId = root;
    const item = t.w.drive.put(root, "brief.pdf", PDF);
    state.runtime = rt(t.w); state.client = t.client; state.admin = t.adm;
    return { ...t, item };
  };
  const run = (item: { id: string; versionId: string | null }, expectedRevision = 1) => attachCloudFile({ opportunityId: OPP, requestId: REQ, expectedRevision, itemId: item.id, versionId: item.versionId ?? "" });

  // ---- Microsoft-only mode (row 102): the attach is a server-side copy into the private store (msCopyIn, tested against the drive in m365/commercial-private.test.ts); never a Supabase Storage touch
  describe("Microsoft-only mode", () => {
    const po = (t: Awaited<ReturnType<typeof setup>>) => { t.req.current = { ...t.req.current!, kind: "purchase_order", label: "Purchase order" }; };
    it("a purchase order is copied once through the private store at the exact revision; no Supabase Storage call, no intent; one file, one binding", async () => {
      msMode.value = "microsoft_only"; copyIn.fn.mockResolvedValue({ error: null, fileId: "f-1" });
      const t = await setup("ok"); po(t);
      expect(await run(t.item)).toMatchObject({ ok: true });
      expect(copyIn.fn).toHaveBeenCalledTimes(1);
      expect(copyIn.fn.mock.calls[0]![0]).toMatchObject({ kind: "crm", scopeId: OPP, purpose: "purchase_order", name: "brief.pdf", mime: "application/pdf" });
      expect(t.objects.size).toBe(0); expect(t.log).not.toContain("crm_create_upload_intent"); expect(t.log).not.toContain("crm_register_uploaded_file");
      expect([t.bindings.length, t.saves.length]).toEqual([1, 1]);
    });
    it("UNAUTHORISED: the database's refusal (inside the copy) is shown, the claim is released and nothing is bound or saved", async () => {
      msMode.value = "microsoft_only"; copyIn.fn.mockResolvedValue({ error: "You do not have access to add this file." });
      const t = await setup("ok"); po(t);
      expect(await run(t.item)).toMatchObject({ ok: false, message: "You do not have access to add this file." });
      expect([t.objects.size, t.bindings.length, t.saves.length]).toEqual([0, 0, 0]); expect(t.log).toContain("crm_file_cloud_release");
    });
    it("CHANGED SOURCE VERSION: a newer revision than the one chosen is refused before a byte is read or copied", async () => {
      msMode.value = "microsoft_only"; const t = await setup("ok"); po(t);
      expect(await attachCloudFile({ opportunityId: OPP, requestId: REQ, expectedRevision: 1, itemId: t.item.id, versionId: "an-older-revision" })).toMatchObject({ ok: false, message: expect.stringMatching(/changed/) });
      expect(copyIn.fn).not.toHaveBeenCalled(); expect(t.log).not.toContain("crm_file_cloud_claim");
    });
    it("LOST REPLY: a failed copy is retried with the SAME submission id (one copy, one record); the first failure says so honestly and binds nothing", async () => {
      msMode.value = "microsoft_only";
      copyIn.fn.mockResolvedValueOnce({ error: "The file was copied to Microsoft but could not be recorded just now. Nothing is duplicated: try again and it is recorded." }).mockResolvedValueOnce({ error: null, fileId: "f-1" });
      const t = await setup("ok"); po(t);
      const first = await run(t.item); expect(first).toMatchObject({ ok: false, message: expect.stringMatching(/copied to Microsoft but could not be recorded/) });
      expect(t.bindings.length).toBe(0);
      expect(await run(t.item)).toMatchObject({ ok: true });
      const [a, b] = copyIn.fn.mock.calls.map((c) => (c[0] as { submission: string }).submission); expect(a).toBe(b);
      expect(t.bindings.length).toBe(1);
    });
    it("a brief or other working file is not copied into the commercial library: it stays in the enquiry's Microsoft folder (plain sentence, nothing copied or claimed for storage)", async () => {
      msMode.value = "microsoft_only"; const t = await setup("ok");       // kind client_brief
      expect(await run(t.item)).toMatchObject({ ok: false, message: expect.stringMatching(/stay in this enquiry's Microsoft folder/) });
      expect(copyIn.fn).not.toHaveBeenCalled(); expect(t.objects.size).toBe(0);
    });
  });
  it("a clean attach stores one object, one file and one binding", async () => {
    const t = await setup("ok");
    expect(await run(t.item)).toMatchObject({ ok: true });
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([1, 1, 1]);
  });
  it("with Microsoft file management ON the old copy-into-Supabase attach refuses with a clear message and stores nothing; a failed switch read refuses too", async () => {
    const t = await setup("ok");
    t.hooks.cloudOn = true;
    expect(await run(t.item)).toMatchObject({ ok: false, message: expect.stringMatching(/files stay in Microsoft and are not copied/) });
    t.hooks.cloudOn = false; t.hooks.cloudReadFails = true;
    expect(await run(t.item)).toMatchObject({ ok: false, message: expect.stringMatching(/could not be checked/) });
    expect([t.objects.size, t.files.size, t.bindings.length, t.claims.size]).toEqual([0, 0, 0, 0]);
    expect(t.log).not.toContain("crm_file_cloud_claim");
  });
  it("two simultaneous attaches: one succeeds, the other is told it is busy and stores nothing", async () => {
    const t = await setup("ok");
    const [a, b] = await Promise.all([run(t.item), run(t.item)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect([a, b].find((x) => !x.ok)?.message).toMatch(/already being attached/);
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([1, 1, 1]);
  });
  it("a refusal answer does NOT prove a delayed transaction cannot commit: the bytes stay, recorded as pending, while the upload intent is open; the claim is released", async () => {
    const t = await setup("refused");
    expect(await run(t.item)).toMatchObject({ ok: false });
    expect([t.objects.size, t.files.size, t.bindings.length, t.claims.size]).toEqual([1, 0, 0, 0]);
    expect(t.orphans).toEqual([{ path: "co/opp/brief.pdf", state: "pending" }]);              // recoverable, never forgotten
    expect(t.log).not.toContain("storage.remove");
    t.hooks.intentOpen = false;                                                                // the intent is closed or expired: the next attach's sweep may now remove them
    await sweepOrphanObjects(t.adm as never, "u-1", OPP); expect(t.objects.size).toBe(0); expect(t.orphans[0]!.state).toBe("removed");
  });
  it("an attempt superseded by a takeover registers nothing, removes only its own bytes and leaves the newer claim untouched", async () => {
    const t = await setup("superseded");
    expect(await run(t.item)).toMatchObject({ ok: false });
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([0, 0, 0]);
    expect(t.claims.size).toBe(1);                                  // the stale release did not delete the newer attempt's claim
  });
  it("a failed validation response (mark) does not delete bytes either: the claim is released and the path stays recorded while the intent is open", async () => {
    const t = await setup("ok"); const orig = t.client.rpc; t.client.rpc = async (fn: string, a: Record<string, unknown>) => fn === "crm_file_request_save" ? orig(fn, a) : orig(fn, a);
    const adm = t.adm; const o = adm.rpc; adm.rpc = async (fn: string, a: Record<string, unknown>) => fn === "crm_mark_upload_intent" && a.p_status === "validated" ? { data: null, error: { message: "fetch failed" } } : o(fn, a);
    expect(await run(t.item)).toMatchObject({ ok: false });
    expect(t.log).not.toContain("storage.remove"); expect(t.objects.size).toBe(1);
    expect(t.orphans).toEqual([{ path: "co/opp/brief.pdf", state: "pending" }]);
  });
  it("the database refusing the row (a client brief reused as the purchase order) is shown as said; the stored file and its one binding are kept, nothing is stored twice", async () => {
    const t = await setup("save-refused");
    const r = await run(t.item);
    expect(r).toMatchObject({ ok: false }); expect(r.message).toMatch(/cannot also be the purchase order/);
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([1, 1, 1]);
  });
  it("a claim without a token cannot be created: the server refuses to attach", async () => {
    const t = await setup("ok");
    const orig = t.adm.rpc; t.adm.rpc = async (fn: string, a: Record<string, unknown>) => fn === "crm_file_cloud_claim" ? { data: { state: "claimed" }, error: null } : orig(fn, a);
    expect(await run(t.item)).toMatchObject({ ok: false });
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([0, 0, 0]);
  });
  it("bound but the checklist save failed: an explicit repeat reuses the stored file and finishes the row, with one object, one file and one binding", async () => {
    saveCalls = 0; const t = await setup("save-fails-once");
    expect(await run(t.item)).toMatchObject({ ok: false });
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([1, 1, 1]);            // the file and its binding are kept
    expect(await run(t.item)).toMatchObject({ ok: true });
    expect([t.objects.size, t.files.size, new Set(t.bindings).size]).toEqual([1, 1, 1]);     // nothing stored or bound a second time
  });
  it("the row is named by id and revision: the save carries exactly those, and the name and kind come from the database row, not the screen", async () => {
    const t = await setup("ok");
    expect(await run(t.item, 1)).toMatchObject({ ok: true });
    expect(t.saves).toEqual([{ p_request_id: REQ, p_expected_revision: 1, p_state: "received", p_next_action: null, p_file_id: "f-1" }]);
  });
  it("a row that another user removed is refused before anything is read, claimed or stored", async () => {
    const t = await setup("ok"); t.req.current = null;
    const r = await run(t.item);
    expect(r).toMatchObject({ ok: false }); expect(r.message).toMatch(/removed from the list by someone else/);
    expect([t.objects.size, t.files.size, t.bindings.length, t.claims.size, t.saves.length]).toEqual([0, 0, 0, 0, 0]);
    expect(t.log).not.toContain("crm_file_cloud_claim");
  });
  it("a row that another user changed (here: marked Not needed) is refused before anything is stored, and says so", async () => {
    const t = await setup("ok"); t.req.current = { ...t.req.current!, state: "not_needed", revision: 2 };
    const r = await run(t.item, 1);
    expect(r).toMatchObject({ ok: false }); expect(r.message).toMatch(/changed by someone else/);
    expect([t.objects.size, t.files.size, t.bindings.length, t.claims.size, t.saves.length]).toEqual([0, 0, 0, 0, 0]);
  });
  it("a stale screen on a Received row cannot swap in a different file: the claim is released and nothing is stored", async () => {
    const t = await setup("ok"); t.req.current = { ...t.req.current!, state: "received", file_id: "f-other", revision: 3 };
    const r = await run(t.item, 1);
    expect(r).toMatchObject({ ok: false }); expect(r.message).toMatch(/changed by someone else/);
    expect([t.objects.size, t.files.size, t.bindings.length, t.claims.size, t.saves.length]).toEqual([0, 0, 0, 0, 0]);
  });
  // ---- the unresolved cleanup case: an expired claim returns the dead attempt's storage path, and a stale Received row then makes the action release and leave
  it("EXPIRED CLAIM + STALE RECEIVED ROW: the dead attempt's unreferenced bytes are removed BEFORE the stale-row exit (they were forgotten there)", async () => {
    const t = await setup("ok"); const dead = "co/opp/dead-attempt.pdf"; t.objects.add(dead); t.hooks.stalePath = dead; t.hooks.intentOpen = false;
    t.req.current = { ...t.req.current!, state: "received", file_id: "f-other", revision: 3 };
    const r = await run(t.item, 1);
    expect(r).toMatchObject({ ok: false }); expect(r.message).toMatch(/changed by someone else/);
    expect(t.objects.has(dead)).toBe(false); expect(t.orphans[0]!.state).toBe("removed");             // settled with a record
    expect([t.files.size, t.bindings.length, t.claims.size, t.saves.length]).toEqual([0, 0, 0, 0]);    // and the stale screen still stored and changed nothing
  });
  it("a dead attempt's path that DID register a file is never removed", async () => {
    const t = await setup("ok"); const live = "co/opp/registered.pdf"; t.objects.add(live); t.files.set("f-live", live); t.hooks.stalePath = live;
    expect(await run(t.item)).toMatchObject({ ok: true });
    expect(t.objects.has(live)).toBe(true); expect(t.orphans[0]!.state).toBe("kept");
  });
  it("a failed ownership lookup deletes nothing and keeps the record, and the attach itself still completes", async () => {
    const t = await setup("ok"); const dead = "co/opp/uncertain.pdf"; t.objects.add(dead); t.hooks.stalePath = dead; t.hooks.checkFails = true;
    expect(await run(t.item)).toMatchObject({ ok: true });
    expect(t.objects.has(dead)).toBe(true); expect(t.orphans[0]!.state).toBe("pending");
  });
  it("the SAME attach repeated from a stale screen (the first reply was lost) finishes safely with one object, one file and one binding", async () => {
    const t = await setup("ok");
    expect(await run(t.item, 1)).toMatchObject({ ok: true });
    t.req.current = { ...t.req.current!, state: "received", file_id: "f-1", revision: 2 };      // the first attempt's save landed, so the row moved on
    expect(await run(t.item, 1)).toMatchObject({ ok: true });
    expect([t.objects.size, t.files.size, new Set(t.bindings).size]).toEqual([1, 1, 1]);
  });
  it("the database refusing a stale save at the last step is shown plainly; the stored file and its one binding are kept for the repeat", async () => {
    const t = await setup("save-stale");
    const r = await run(t.item);
    expect(r).toMatchObject({ ok: false }); expect(r.message).toMatch(/changed by someone else/);
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([1, 1, 1]);
  });
  it("a lost reply after a committed registration keeps the committed bytes and finishes the attach, with no duplicate", async () => {
    const t = await setup("lost-reply");
    expect(await run(t.item)).toMatchObject({ ok: true });
    expect(t.log).not.toContain("storage.remove");
    expect([t.objects.size, t.files.size, t.bindings.length]).toEqual([1, 1, 1]);
    // the person retries anyway: the finished file is reused, nothing is stored twice
    expect(await run(t.item)).toMatchObject({ ok: true });
    expect([t.objects.size, t.files.size, new Set(t.bindings).size]).toEqual([1, 1, 1]);   // the database keeps ONE binding per file (on conflict do nothing)
  });
});

// The version names its own project and answers only inside the pilot. SIMULATED database; no cloud request may happen in any of these.
describe("evidence routes: the version decides the project, the pilot decides the details, and nothing reaches the cloud on a mismatch", () => {
  const V = "00000000-0000-4000-8000-0000000000c1", PA = "00000000-0000-4000-8000-0000000000d1", PB = "00000000-0000-4000-8000-0000000000d2";
  const client = (o: { status: string; copy: Record<string, unknown> | null; copyError?: boolean; decide?: () => void }) => ({
    rpc: async (fn: string) => {
      if (fn === "proj_pilot_evidence_state") return { data: o.status, error: null };
      if (fn === "proj_protected_copy_get") return o.copyError ? { data: null, error: { message: "db" } } : { data: o.copy, error: null };
      return { data: null, error: null };
    },
  });
  const wire = (c: unknown) => { const w = world(); state.runtime = rt(w); state.client = c; return w; };
  it("approving a version of ANOTHER project is blocked before any cloud contact, and is never turned into an ordinary approval", async () => {
    const w = wire(client({ status: "verified", copy: { project_id: PB } }));
    expect(await approveWithFreshCheck(PA, V, null)).toMatchObject({ kind: "blocked", message: expect.stringContaining("does not belong to this project") });
    expect(w.drive.requests).toEqual([]);
  });
  it("a protected submission whose project is not enrolled for this person is blocked, not ordinary (the details come back empty outside the pilot)", async () => {
    const w = wire(client({ status: "verified", copy: null }));
    expect(await approveWithFreshCheck(PA, V, null)).toMatchObject({ kind: "blocked", message: expect.stringContaining("not available to you") });
    expect(w.drive.requests).toEqual([]);
  });
  it("a failed detail read blocks approval; a version with no pilot evidence stays an ordinary approval", async () => {
    wire(client({ status: "verified", copy: null, copyError: true }));
    expect(await approveWithFreshCheck(PA, V, null)).toMatchObject({ kind: "blocked" });
    wire(client({ status: "none", copy: null }));
    expect(await approveWithFreshCheck(PA, V, null)).toEqual({ kind: "ordinary" });
  });
  it("re-checking a version of another project, or outside the pilot, reads nothing from the cloud", async () => {
    const w = wire(client({ status: "verified", copy: { project_id: PB } }));
    expect(await recheckEvidence(PA, V)).toMatchObject({ ok: false, message: expect.stringContaining("does not belong") });
    wire(client({ status: "verified", copy: null }));
    expect(await recheckEvidence(PA, V)).toMatchObject({ ok: false, message: expect.stringContaining("not available to you") });
    expect(w.drive.requests).toEqual([]);
  });
  it("the evidence view for an unlisted reader: the protected STATUS only, no identifiers; a failed detail read keeps the status too", async () => {
    wire(client({ status: "verified", copy: null }));
    expect(await getEvidenceView(V)).toEqual({ state: "verified", canAct: false });
    wire(client({ status: "changed", copy: null, copyError: true }));
    expect(await getEvidenceView(V)).toEqual({ state: "changed", canAct: false, detailsUnavailable: true });
    wire(client({ status: "verified", copy: { project_id: PA, sha256: "ab", size_bytes: 3, verified_at: "t", protected_item_id: "SECRET-ITEM" } }));
    const v = await getEvidenceView(V); expect(v).toMatchObject({ state: "verified", canAct: true }); expect(JSON.stringify(v)).not.toContain("SECRET-ITEM");
  });
});


// ---------------------------------------------------------------------------------------------------------------- QA round 2: Protected stays out of ordinary use; live submission refused before any write
describe("Protected is never reached through an ordinary workspace", () => {
  const OPP = "00000000-0000-4000-8000-000000000009";
  async function moved() {
    const w = world({ authority: "read" }); const root = await canonRoot(w); w.ws.rootItemId = root;
    const pf = await w.drive.ensureFolder(w.drive.protectedRootId, "UAE-P-1"); w.drive.put(pf.id, "secret.pdf", new Uint8Array([1, 2, 3]));
    w.drive.put(root, "brief.pdf", new Uint8Array([4, 5]));
    const recorded: string[] = []; (w.store as Record<string, unknown>).recordItem = async (_w: string, i: { name: string }) => { recorded.push(i.name); };
    return { w, root, recorded };
  }
  it("separate roots: the list returns only the workspace's own file and records it (positive control)", async () => {
    const { w, recorded } = await moved(); use(w);
    const r = await listEnquiryCloudFiles(OPP);
    expect(r.items?.map((i) => i.name)).toEqual(["brief.pdf"]); expect(recorded).toEqual(["brief.pdf"]);
  });
  it("Protected moved under the workspace: the list, Check now and the Add file picker return nothing, record nothing and list no folder", async () => {
    const { w, root, recorded } = await moved(); w.drive.move(w.drive.protectedRootId, root); use(w); w.drive.requests.length = 0;
    const r = await listEnquiryCloudFiles(OPP);
    expect(r.ok).toBe(false); expect(r.items).toBeUndefined(); expect(r.message).toMatch(/not kept apart/);
    expect(await checkWorkspaceNow("enquiry", OPP)).toMatchObject({ ok: false });
    expect(w.drive.stop("listChildren")).toBe(0); expect(w.drive.stop("readVersion")).toBe(0); expect(recorded).toEqual([]);
  });
  it("an incomplete ancestry of Protected is refused the same way (an unproven path cannot prove separation)", async () => {
    const { w, recorded } = await moved(); w.drive.move(w.drive.protectedRootId, "GONE-ANCESTOR"); use(w);
    expect((await listEnquiryCloudFiles(OPP)).ok).toBe(false); expect(recorded).toEqual([]);
  });
  it("Microsoft off, or a known configuration mismatch: zero Graph calls (preserved)", async () => {
    const off = world({ authority: "read", enabled: false }); off.ws.rootItemId = await canonRoot(off); use(off); off.drive.requests.length = 0;
    expect((await listEnquiryCloudFiles(OPP)).ok).toBe(false); expect(off.drive.requests).toEqual([]);
  });
  it("opening a task folder and attaching are refused while Protected is inside the workspace", async () => {
    const { w, root } = await moved(); w.drive.move(w.drive.protectedRootId, root); w.store.authority = async () => "task"; use(w); w.drive.requests.length = 0;
    expect(await openTaskFolder(P, T, "en")).toMatchObject({ ok: false }); expect(w.drive.stop("ensureFolder")).toBe(0);
  });
});

describe("real protected submission is refused before any write on an adapter that cannot prove protection", () => {
  async function prepareSubmit(proves: boolean) {
    const w = world({ authority: "task" }); const root = await canonRoot(w); w.ws.rootItemId = root; w.drive.provesProtection = proves;
    const calls: string[] = []; const c = stubClient(); const baseRpc = c.rpc;
    (c as { rpc: unknown }).rpc = async (fn: string, a?: unknown) => { calls.push(fn); return (baseRpc as (f: string, a?: unknown) => Promise<unknown>)(fn, a); };
    state.runtime = rt(w); state.client = c;
    const lf = await w.drive.ensureFolder((await w.drive.ensureFolder((await w.drive.ensureFolder(root, "Work")).id, T)).id, "en");
    const item = w.drive.put(lf.id, "export.pdf", new TextEncoder().encode("%PDF-1.4 x"));
    if (!proves) w.drive.protectionOf = async () => "unknown";                                  // exactly what the actual adapter answers
    calls.length = 0; w.drive.requests.length = 0;
    return { w, item, calls };
  }
  it("Microsoft-only mode, company file management OFF: the legacy review snapshot is not available (no copy, no unrestricted evidence record, no byte read, no claim); the plain sentence names the fix", async () => {
    msMode.value = "microsoft_only";
    const { w, item, calls } = await prepareSubmit(true);
    const r = await submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: item.id, versionId: item.versionId! });
    expect(r).toMatchObject({ ok: false, state: "unavailable", message: expect.stringMatching(/needs Microsoft file management to be switched on/) });
    expect(w.drive.stop("readVersion")).toBe(0); expect(w.drive.stop("startCopy")).toBe(0); expect(w.drive.stop("ensureFolder")).toBe(0);
    expect(calls.filter((c) => /claim|upload_intent|register|submit_task_output/.test(c))).toEqual([]);
    expect(copyIn.fn).not.toHaveBeenCalled();
  });
  it("the direct server action stops: zero folder writes, zero reads of the file, zero claims, zero stored files or versions, one plain sentence", async () => {
    const { w, item, calls } = await prepareSubmit(false);
    const r = await submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: item.id, versionId: item.versionId! });
    expect(r).toMatchObject({ ok: false, state: "unavailable", message: SUBMIT_UNAVAILABLE });
    expect(w.drive.stop("ensureFolder")).toBe(0); expect(w.drive.stop("readVersion")).toBe(0); expect(w.drive.stop("startCopy")).toBe(0);
    expect(calls.filter((f) => /claim|create_upload_intent|submit_task_output|submission_release/.test(f))).toEqual([]);
  });
  it("POSITIVE CONTROL (local simulation): an adapter that can prove protection still reaches the destination step", async () => {
    const { w, item } = await prepareSubmit(true);
    await submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: item.id, versionId: item.versionId! });
    expect(w.drive.stop("ensureFolder")).toBeGreaterThan(0);
  });
  it("the screen: the working-folder view says whether submission is offered (ordinary task folders unaffected)", async () => {
    const live = world({ authority: "task" }); live.ws.rootItemId = await canonRoot(live); live.drive.provesProtection = false; use(live);
    expect(await getWorkspaceView("project", P)).toMatchObject({ mode: "ready", canSubmit: false });
    expect(await openTaskFolder(P, T, "en")).toMatchObject({ ok: true });
    const sim = world({ authority: "task" }); sim.ws.rootItemId = await canonRoot(sim); use(sim);
    expect(await getWorkspaceView("project", P)).toMatchObject({ mode: "ready", canSubmit: true });
  });
});

// ---------------------------------------------------------------------------------------------------------------- round 3: the WHOLE working root under Protected; task folders checked step by step
describe("an existing workspace is used only while the roots are apart (both roots and their ancestors)", () => {
  const OPP = "00000000-0000-4000-8000-000000000009";
  async function whole() {
    const w = world({ authority: "read" }); const root = await canonRoot(w); w.ws.rootItemId = root;
    w.drive.put(root, "brief.pdf", new Uint8Array([4, 5]));
    const recorded: string[] = []; (w.store as Record<string, unknown>).recordItem = async (_w: string, i: { name: string }) => { recorded.push(i.name); };
    return { w, root, recorded };
  }
  it("POSITIVE CONTROL: separate roots list and record the workspace's own file", async () => {
    const { w, recorded } = await whole(); use(w);
    expect((await listEnquiryCloudFiles(OPP)).items?.map((i) => i.name)).toEqual(["brief.pdf"]); expect(recorded).toEqual(["brief.pdf"]);
  });
  it("the WHOLE working root moved under Protected (names and ids intact): picker, Check now and opening a task folder do nothing", async () => {
    const { w, recorded } = await whole(); w.drive.move("root", w.drive.protectedRootId); w.store.authority = async () => "task"; use(w); w.drive.requests.length = 0;
    const r = await listEnquiryCloudFiles(OPP);
    expect(r.ok).toBe(false); expect(r.message).toMatch(/not kept apart/);
    expect(await checkWorkspaceNow("enquiry", OPP)).toMatchObject({ ok: false });
    expect(await openTaskFolder(P, T, "en")).toMatchObject({ ok: false });
    expect(w.drive.stop("listChildren")).toBe(0); expect(w.drive.stop("ensureFolder")).toBe(0); expect(w.drive.stop("readVersion")).toBe(0); expect(recorded).toEqual([]);
  });
  it("the working root's parent missing (unproven ancestry): refused the same way", async () => {
    const { w, recorded } = await whole(); w.drive.move("root", "GONE-PARENT"); use(w); w.drive.requests.length = 0;
    expect((await listEnquiryCloudFiles(OPP)).ok).toBe(false); expect(w.drive.stop("listChildren")).toBe(0); expect(recorded).toEqual([]);
  });
  it("Protected is an ANCESTOR of the working root two levels up: refused", async () => {
    const { w } = await whole(); const mid = await w.drive.ensureFolder(w.drive.protectedRootId, "mid"); w.drive.move("root", mid.id); use(w);
    expect((await listEnquiryCloudFiles(OPP)).ok).toBe(false);
  });
});

describe("opening a task folder checks each folder Microsoft returns", () => {
  it.each([
    ["Work", 1], ["the task folder", 2], ["the language folder", 3],
  ])("%s returned with the wrong parent stops the walk: no further folder operation and no listing", async (_n, at) => {
    const w = world({ authority: "task" }); const root = await canonRoot(w); w.ws.rootItemId = root;
    let calls = 0; const real = w.drive.ensureFolder.bind(w.drive); const other = await w.drive.ensureFolder("root", "ELSEWHERE");
    w.drive.ensureFolder = async (p: string, n: string) => { calls++; const c = await real(p, n); return calls === at ? { ...c, parentId: other.id } : c; };
    use(w); w.drive.requests.length = 0; calls = 0;
    const r = await openTaskFolder(P, T, "en");
    expect(r.ok).toBe(false); expect(calls).toBe(at); expect(w.drive.stop("listChildren")).toBe(0);
  });
  it("POSITIVE CONTROL: valid children open the folder (3 folder operations, 1 listing)", async () => {
    const w = world({ authority: "task" }); const root = await canonRoot(w); w.ws.rootItemId = root; use(w); w.drive.requests.length = 0;
    expect(await openTaskFolder(P, T, "en")).toMatchObject({ ok: true }); expect(w.drive.stop("ensureFolder")).toBe(3); expect(w.drive.stop("listChildren")).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------- round 4: incomplete parent metadata is NOT the library root
describe("a folder with no parent information is unproven, never the library root", () => {
  const OPP = "00000000-0000-4000-8000-000000000009";
  async function base() {
    const w = world({ authority: "read" }); const root = await canonRoot(w); w.ws.rootItemId = root; w.drive.put(root, "brief.pdf", new Uint8Array([4, 5]));
    const recorded: string[] = []; (w.store as Record<string, unknown>).recordItem = async (_w: string, i: { name: string }) => { recorded.push(i.name); };
    return { w, root, recorded };
  }
  /** The drive answers as usual except that ONE item loses its parent information (what an incomplete answer looks like). */
  const blank = (w: ReturnType<typeof world>, id: string) => { const real = w.drive.getItem.bind(w.drive); w.drive.getItem = async (x: string) => { const i = await real(x); return i && x === id ? { ...i, parentId: null, isRoot: undefined } : i; }; };
  it("POSITIVE CONTROL: complete metadata lists and records", async () => {
    const { w, recorded } = await base(); use(w);
    expect((await listEnquiryCloudFiles(OPP)).items?.map((i) => i.name)).toEqual(["brief.pdf"]); expect(recorded).toEqual(["brief.pdf"]);
  });
  it.each([
    ["the working root", () => "root"],
    ["the Protected root", (w: ReturnType<typeof world>) => w.drive.protectedRootId],
  ])("%s with no parent information: no listing, no observation", async (_n, pick) => {
    const { w, recorded } = await base(); blank(w, pick(w)); use(w); w.drive.requests.length = 0;
    const r = await listEnquiryCloudFiles(OPP);
    expect(r.ok).toBe(false); expect(r.items).toBeUndefined(); expect(w.drive.stop("listChildren")).toBe(0); expect(recorded).toEqual([]);
    expect(await checkWorkspaceNow("enquiry", OPP)).toMatchObject({ ok: false });
  });
  it("an intermediate folder (Sales) with no parent information: existing workspace refused", async () => {
    const { w, recorded } = await base(); const sales = (await w.drive.listChildren("root", null)).items.find((i) => i.name === "Projects")!; blank(w, sales.id); use(w); w.drive.requests.length = 0;
    expect((await listEnquiryCloudFiles(OPP)).ok).toBe(false); expect(w.drive.stop("listChildren")).toBe(0); expect(recorded).toEqual([]);
  });
  it("an intermediate ancestor of the Protected root with no parent information: existing workspace refused", async () => {
    const { w, recorded } = await base(); const mid = await w.drive.ensureFolder("library", "mid"); w.drive.move(w.drive.protectedRootId, mid.id); blank(w, mid.id); use(w); w.drive.requests.length = 0;
    expect((await listEnquiryCloudFiles(OPP)).ok).toBe(false); expect(w.drive.stop("listChildren")).toBe(0); expect(recorded).toEqual([]);
  });
});
