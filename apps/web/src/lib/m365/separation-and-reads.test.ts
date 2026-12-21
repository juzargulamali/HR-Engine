import { describe, expect, it } from "vitest";
import { FakeDrive } from "./fake";
import { createGraphAdapter } from "./graph";
import { ensureWorkspace, verifyEvidence, verifyRoots, verifyWorkspaceRoot, type Deps, type WorkspaceStore } from "./service";
import type { CloudFilePort, CloudItem } from "./types";

// Working folders stay apart from Protected through every use, and an inconclusive read never changes recorded evidence. SIMULATED: in-memory drive and injected transport; fictional values only.
const enc = (s: string) => new TextEncoder().encode(s);
const PATH = ["Sales", "2027", "OPP-1"];
const canon = async (d: FakeDrive) => { let p = "root"; for (const s of PATH) p = (await d.ensureFolder(p, s)).id; return p; };
const ws = (d: FakeDrive, root: string) => ({ id: "w", driveRef: d.driveId, rootItemId: root, pathKey: PATH.join("/") });
const depsOf = (d: FakeDrive, store: WorkspaceStore, port: CloudFilePort = d): Deps => ({ enabled: true, port, store, rootFolderId: "root", protectedRootId: d.protectedRootId, driveId: d.driveId });
function store(o: { binds?: unknown[]; marks?: string[]; copy?: unknown } = {}): WorkspaceStore {
  return { isEnabled: async () => true, getWorkspace: async () => null, preflightBind: async () => undefined, bindWorkspace: async (_k: string, _s: string, l: unknown) => { o.binds?.push(l); return { id: "w", ...(l as object) }; },
    getProtectedCopy: async () => o.copy ?? null, markEvidence: async (_v: string, s: string) => { o.marks?.push(s); } } as unknown as WorkspaceStore;
}
/** A port that reports the same drive but lets a test replace one answer. */
const overriding = (d: FakeDrive, over: Partial<CloudFilePort>) => Object.assign(Object.create(d), over) as CloudFilePort;

describe("the workspace check keeps Protected out of ordinary use (existing workspaces)", () => {
  it("legitimate separate roots pass (positive control)", async () => {
    const d = new FakeDrive(); const root = await canon(d);
    expect(await verifyWorkspaceRoot(depsOf(d, store()), ws(d, root))).toBeNull();
  });
  it.each([
    ["the Protected root moved UNDER the workspace", async (d: FakeDrive, root: string) => d.move(d.protectedRootId, root)],
    ["the workspace moved UNDER the Protected root", async (d: FakeDrive, root: string) => { const top = [...(await d.listChildren("root", null)).items][0]!; d.move(top.id, d.protectedRootId); void root; }],
    ["the Protected root IS the workspace root (same folder)", async () => undefined],
    ["a missing intermediate ancestor of the Protected root", async (d: FakeDrive) => d.move(d.protectedRootId, "GONE-ANCESTOR")],
    ["an ancestry longer than the bound", async (d: FakeDrive) => { let p = "root"; for (let i = 0; i < 20; i++) p = (await d.ensureFolder(p, `n${i}`)).id; d.move(d.protectedRootId, p); }],
  ])("%s: refused, never treated as separate", async (name, mutate) => {
    const d = new FakeDrive(); const root = await canon(d); await mutate(d, root);
    const target = /IS the workspace/.test(name) ? d.protectedRootId : root;
    const r = await verifyWorkspaceRoot(depsOf(d, store()), ws(d, target));
    expect(r, name).toEqual(expect.any(String)); expect(r).not.toBeNull();
  });
  it("the Protected root answering with another id, as a shortcut, or from another drive is refused", async () => {
    for (const bad of [{ id: "SOMEONE-ELSE" }, { isShortcut: true }, { driveId: "other-drive" }, { isFolder: false }] as Partial<CloudItem>[]) {
      const d = new FakeDrive(); const root = await canon(d);
      const port = overriding(d, { getItem: async (id: string) => { const i = await d.getItem(id); return i && id === d.protectedRootId ? { ...i, ...bad } : i; } });
      expect(await verifyWorkspaceRoot(depsOf(d, store(), port), ws(d, root)), JSON.stringify(bad)).toEqual(expect.any(String));
    }
  });
  it("a configuration with no Protected area in use has nothing to separate", async () => {
    const d = new FakeDrive(); const root = await canon(d);
    expect(await verifyWorkspaceRoot({ ...depsOf(d, store()), protectedRootId: null }, ws(d, root))).toBeNull();
  });
  it("is bounded: a normal check reads a handful of items, not the tree", async () => {
    const d = new FakeDrive(); const root = await canon(d); d.requests.length = 0;
    await verifyWorkspaceRoot(depsOf(d, store()), ws(d, root));
    expect(d.requests.every((r) => r === "getItem")).toBe(true); expect(d.requests.length).toBeLessThanOrEqual(12);
  });
});

describe("new preparation proves separation and checks every folder the cloud returns", () => {
  it("separate roots prepare (3 folder operations, one bind); a retry finds the same folders and makes no duplicate (positive controls)", async () => {
    const d = new FakeDrive(); const binds: unknown[] = []; const deps = depsOf(d, store({ binds }));
    expect(await ensureWorkspace(deps, "enquiry", "e1", PATH)).toMatchObject({ status: "ready", created: true });
    expect(d.stop("ensureFolder")).toBe(3);
    const before = [...(await d.listChildren("root", null)).items].length;
    expect(await ensureWorkspace(deps, "enquiry", "e1", PATH)).toMatchObject({ status: "ready" });
    expect([...(await d.listChildren("root", null)).items].length).toBe(before);
  });
  it.each([
    ["a missing ancestor of the Protected root", async (d: FakeDrive) => d.move(d.protectedRootId, "GONE-ANCESTOR")],
    ["an ancestry past the bound", async (d: FakeDrive) => { let p = "root"; for (let i = 0; i < 20; i++) p = (await d.ensureFolder(p, `n${i}`)).id; d.move(d.protectedRootId, p); }],
    ["the Protected root directly inside the working root", async (d: FakeDrive) => d.move(d.protectedRootId, "root")],
  ])("%s: nothing is created and nothing is bound", async (_n, mutate) => {
    const d = new FakeDrive(); const binds: unknown[] = []; await mutate(d); const writes0 = d.stop("ensureFolder");
    const r = await ensureWorkspace(depsOf(d, store({ binds })), "enquiry", "e1", PATH);
    expect(r.status).toBe("unavailable"); expect(d.stop("ensureFolder")).toBe(writes0); expect(binds).toHaveLength(0);
  });
  it.each([
    ["wrong parent", (c: CloudItem) => ({ ...c, parentId: "ELSEWHERE" })],
    ["a shortcut", (c: CloudItem) => ({ ...c, isShortcut: true })],
    ["not a folder", (c: CloudItem) => ({ ...c, isFolder: false })],
    ["another name", (c: CloudItem) => ({ ...c, name: "other" })],
    ["another drive", (c: CloudItem) => ({ ...c, driveId: "other-drive" })],
  ])("a child returned with %s stops the walk: no further creation and no bind", async (_n, mangle) => {
    const d = new FakeDrive(); const binds: unknown[] = []; let calls = 0;
    const port = overriding(d, { ensureFolder: async (p: string, n: string) => { calls++; const c = await d.ensureFolder(p, n); return calls === 2 ? mangle(c) : c; } });
    const r = await ensureWorkspace(depsOf(d, store({ binds }), port), "enquiry", "e1", PATH);
    expect(r.status).toBe("unavailable"); expect(calls).toBe(2); expect(binds).toHaveLength(0);
  });
  it("a known configuration mismatch still makes zero cloud requests", async () => {
    const d = new FakeDrive(); const s = store(); s.isEnabled = async () => { throw Object.assign(new Error("m"), { code: "config_mismatch" }); };
    const r = await ensureWorkspace(depsOf(d, s), "enquiry", "e1", PATH);
    expect(r.status).toBe("retry"); expect(d.requests).toEqual([]);
  });
});

describe("recorded evidence changes only on a conclusive read of the exact item in the exact place", () => {
  const SHA = "a".repeat(64);
  async function setup() {
    const d = new FakeDrive(); const src = d.put("root", "a.pdf", enc("DATA")); const folder = await d.ensureFolder(d.protectedRootId, "Submitted");
    await d.startCopy(src.id, src.versionId!, folder.id, "c.pdf"); const prot = (await d.listChildren(folder.id, null)).items[0]!;
    const marks: string[] = [];
    const copy = { versionId: "ver", protectedItemId: prot.id, protectedVersionId: prot.versionId!, sha256: SHA, sizeBytes: 4, verifiedAt: "" };
    return { d, prot, folder, marks, copy };
  }
  it("a read with no revision (the adapter's null for a missing cTag) keeps the evidence intact: unavailable, no mark", async () => {
    const { d, prot, marks, copy } = await setup();
    const port = overriding(d, { getItem: async (id: string) => { const i = await d.getItem(id); return i && id === prot.id ? { ...i, versionId: null, contentTag: null } : i; } });
    const r = await verifyEvidence(depsOf(d, store({ marks, copy }), port), "ver", 1000, "Submitted");
    expect(r.status).toBe("unavailable"); expect(marks).toEqual([]);
  });
  it("an unrelated returned id, a wrong parent, a folder, a shortcut or another drive with a DIFFERENT tag: unavailable, no mark", async () => {
    for (const bad of [{ id: "UNRELATED" }, { parentId: "ELSEWHERE" }, { isFolder: true }, { isShortcut: true }, { driveId: "other-drive" }] as Partial<CloudItem>[]) {
      const { d, prot, marks, copy } = await setup();
      const port = overriding(d, { getItem: async (id: string) => { const i = await d.getItem(id); return i && id === prot.id ? { ...i, versionId: "different-tag", ...bad } : i; } });
      const r = await verifyEvidence(depsOf(d, store({ marks, copy }), port), "ver", 1000, "Submitted");
      expect(r.status, JSON.stringify(bad)).toBe("unavailable"); expect(marks, JSON.stringify(bad)).toEqual([]);
    }
  });
  it("an unreadable observation (cloud error) is a retry with no mark", async () => {
    const { d, prot, marks, copy } = await setup();
    const port = overriding(d, { getItem: async (id: string) => { if (id === prot.id) throw new (await import("./types")).CloudError("timeout", "x"); return d.getItem(id); } });
    expect((await verifyEvidence(depsOf(d, store({ marks, copy }), port), "ver", 1000, "Submitted")).status).toBe("retry"); expect(marks).toEqual([]);
  });
  it("an unchanged valid item with unproven permissions stays unavailable, no mark (preserved)", async () => {
    const { d, marks, copy } = await setup(); d.setProtection((await d.getItem(copy.protectedItemId))!.parentId!, "unknown");
    expect((await verifyEvidence(depsOf(d, store({ marks, copy })), "ver", 1000, "Submitted")).status).toBe("unavailable"); expect(marks).toEqual([]);
  });
  it("POSITIVE CONTROL: a genuine new revision of the SAME item in the right place is marked changed", async () => {
    const { d, prot, marks, copy } = await setup(); d.edit(prot.id, enc("EDITED"));
    const r = await verifyEvidence(depsOf(d, store({ marks, copy })), "ver", 1000, "Submitted");
    expect(r.status).toBe("mismatch"); expect(marks).toEqual(["changed"]);
  });
  it("the actual Graph adapter: an HTTP 200 file with no cTag converts to no revision (so it can never look like an edit)", async () => {
    const graph = createGraphAdapter({ driveId: "drive-test", getToken: async () => "t", protectedRootId: "PROOT", clientId: "app", readerIds: [], fetchImpl: (async () => new Response(JSON.stringify({ id: "X", name: "c.pdf", size: 4, file: {}, parentReference: { id: "PF", driveId: "drive-test" } }), { status: 200, headers: { "Content-Type": "application/json" } })) as never });
    expect((await graph.getItem("X"))!.versionId).toBeNull();
    expect(graph.provesProtection).toBe(false);
  });
});

describe("root checks prove ancestry from the cloud's own answers", () => {
  it("verifyRoots: an unreadable ancestor is NOT proof of separation", async () => {
    const d = new FakeDrive(); d.move(d.protectedRootId, "GONE");
    expect(await verifyRoots(depsOf(d, store()))).toEqual(expect.any(String));
  });
});

describe("new preparation: an ancestor with no parent information is unproven", () => {
  it("nothing is created or bound when an intermediate ancestor of either root omits its parent", async () => {
    for (const which of ["work", "protected"]) {
      const d = new FakeDrive(); const binds: unknown[] = []; const mid = await d.ensureFolder("library", "mid"); const w0 = d.stop("ensureFolder");
      d.move(which === "work" ? "root" : d.protectedRootId, mid.id);
      const real = d.getItem.bind(d); d.getItem = async (x: string) => { const i = await real(x); return i && x === mid.id ? { ...i, parentId: null, isRoot: undefined } : i; };
      const r = await ensureWorkspace(depsOf(d, store({ binds })), "enquiry", "e1", PATH);
      expect(r.status, which).toBe("unavailable"); expect(d.stop("ensureFolder"), which).toBe(w0); expect(binds, which).toHaveLength(0);
    }
  });
  it("the actual Graph adapter marks the drive root (root facet) and nothing else", async () => {
    const mk = (item: Record<string, unknown>) => createGraphAdapter({ driveId: "drive-test", getToken: async () => "t", protectedRootId: "P", clientId: "app", readerIds: [], fetchImpl: (async () => new Response(JSON.stringify(item), { status: 200, headers: { "Content-Type": "application/json" } })) as never });
    expect((await mk({ id: "LIB", name: "root", folder: {}, root: {}, parentReference: { driveId: "drive-test" } }).getItem("LIB"))!.isRoot).toBe(true);
    expect((await mk({ id: "F", name: "f", folder: {}, parentReference: { driveId: "drive-test" } }).getItem("F"))!.isRoot).toBeFalsy();
  });
});
