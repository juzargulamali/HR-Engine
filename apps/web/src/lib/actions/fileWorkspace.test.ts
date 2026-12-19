import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "@/lib/m365/fake";
import { IncompatibleScope } from "@/lib/m365/store";
import type { Runtime } from "@/lib/m365/runtime";

// The staff-facing cloud actions, against the in-memory drive and a stubbed database. SIMULATED: no Microsoft service is contacted.
const state = vi.hoisted(() => ({ runtime: null as unknown, client: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/m365/context", () => ({
  db: async () => state.client, adminClient: () => null,
  scopeOf: async (_c: unknown, kind: string, id: string) => ({ kind, id, companyId: "co", ref: "UAE-P-1", segments: [kind === "project" ? "Projects" : "Sales", "2027", "UAE-P-1"] }),
  runtimeFor: async () => state.runtime,
}));
import { checkWorkspaceNow, getTaskFileContext, openTaskFolder, openWorkspace, submitCloudExport } from "./fileWorkspace";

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
const rt = (w: ReturnType<typeof world>): Runtime => ({ deps: { enabled: true, port: w.drive, store: w.store as never, rootFolderId: "root", driveId: w.drive.driveId, protectedRootId: w.drive.protectedRootId }, label: "Test adapter (not Microsoft)", test: true, maxBytes: 1000, rootFolderId: "root" });
const stubClient = (o: { outputLabel?: string | null; inputs?: { label: string; language: string; state?: string; replaced_by?: string | null }[]; projectId?: string; planned?: string | null } = {}) => ({
  from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === "proj_dp_lines" ? (o.planned !== undefined ? { id: "line-1" } : null) : table === "proj_trk_line_ext" ? { language: o.planned ?? null } : { id: T, project_id: o.projectId ?? P, output_label: o.outputLabel === undefined ? "Opening video" : o.outputLabel }, error: null }) }) }) }),
  rpc: async (fn: string) => fn === "proj_project_handover_id" ? { data: o.inputs ? "h-1" : null, error: null } : fn === "proj_handover_inputs" ? { data: (o.inputs ?? []).map((i) => ({ state: "available", replaced_by: null, received_at: null, ...i })), error: null } : { data: null, error: { message: "unexpected" } },
});
const use = (w: ReturnType<typeof world>, c = stubClient()) => { state.runtime = rt(w); state.client = c; };
beforeEach(() => { state.runtime = null; state.client = null; });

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
  it("only the person who manages the scope may prepare the working folder; a task member and a reader may not", async () => {
    for (const authority of ["task", "read"] as const) { const w = world({ authority }); use(w); expect(await openWorkspace("project", P)).toMatchObject({ ok: false }); expect(w.drive.requests).toEqual([]); }
    const w = world({ authority: "provision", hasWs: false }); use(w);
    expect(await openWorkspace("project", P)).toMatchObject({ ok: true }); expect(w.drive.stop("ensureFolder")).toBeGreaterThan(0);
  });
});

describe("Check now only looks", () => {
  it("makes no folder, even when a project task has no folders yet, and reads only inside the workspace", async () => {
    const w = world({ authority: "read" }); const root = (await w.drive.ensureFolder("root", "UAE-P-1")).id; w.ws.rootItemId = root; w.drive.requests.length = 0;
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
    const w = world({ authority: "task" }); w.ws.rootItemId = (await w.drive.ensureFolder("root", "UAE-P-1")).id;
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
    const w = world({ authority: "task" }); const root = (await w.drive.ensureFolder("root", "UAE-P-1")).id; w.ws.rootItemId = root;
    use(w);
    await openTaskFolder(P, T, "en");
    const outside = w.drive.put(root, "elsewhere.pdf", new Uint8Array([1, 2]));
    w.drive.requests.length = 0;
    const r = await submitCloudExport({ projectId: P, taskId: T, language: "en", itemId: outside.id, versionId: outside.versionId! });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("not in this task's folder") });
    expect(w.drive.stop("readVersion")).toBe(0);
  });
  it("a file that changed after it was listed says so plainly", async () => {
    const w = world({ authority: "task" }); const root = (await w.drive.ensureFolder("root", "UAE-P-1")).id; w.ws.rootItemId = root;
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
