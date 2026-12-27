import { describe, expect, it } from "vitest";
import { FakeDrive } from "./fake";
import { ensureWorkspace, proveAncestry, type Deps, type Workspace, type WorkspaceStore } from "./service";
import { openRecordedRevision } from "./boundOpen";
import { sha256Hex } from "./hash";

// INT-3. An isolated FICTIONAL replica of the live pilot location Working/Sales/2026/OPP-UAE-2026-0014 in the in-memory drive. The record's own Prepare route (ensureWorkspace), its retry, a double click, a neighbouring
// enquiry and the retrieval route (the recorded-revision open with the folder-ancestry check) all run on the SAME folder and item ids. SIMULATED: no Microsoft service is contacted. This does not touch the real pilot.
const PATH = ["Sales", "2026", "OPP-UAE-2026-0014"];
class Store implements Partial<WorkspaceStore> {
  ws = new Map<string, Workspace>(); binds = 0;
  async isEnabled() { return true; }
  async getWorkspace(_k: string, id: string) { return this.ws.get(id) ?? null; }
  async preflightBind() { /* the database pre-check is covered by the RLS tests */ }
  async bindWorkspace(_k: string, id: string, loc: { rootItemId: string; driveRef: string; pathKey: string }) { this.binds++; const w = { id: `ws-${id}`, ...loc } as Workspace; this.ws.set(id, w); return w; }
}
async function replica() {
  const drive = new FakeDrive(); const store = new Store();
  const sales = await drive.ensureFolder("root", PATH[0]!); const year = await drive.ensureFolder(sales.id, PATH[1]!); const job = await drive.ensureFolder(year.id, PATH[2]!);
  const bytes = new TextEncoder().encode("%PDF-1.4 fictional pilot brief"); const brief = drive.put(job.id, "brief.pdf", bytes);
  const deps = { enabled: true, port: drive, store: store as unknown as WorkspaceStore, rootFolderId: "root", protectedRootId: drive.protectedRootId, driveId: drive.driveId } as Deps;
  return { drive, store, deps, ids: { sales: sales.id, year: year.id, job: job.id, brief: brief.id }, bytes };
}
const writes = (d: FakeDrive) => d.requests.filter((r) => ["moveItem", "renameItem", "deleteItem", "startCopy"].includes(r));

describe("INT-3: the 0014 replica keeps its folder and item ids through Prepare, retry and retrieval", () => {
  it("Prepare binds the EXISTING 0014 folder (same ids), creates no second workspace, and renames, moves or deletes nothing; a retry and a double click change nothing", async () => {
    const { drive, store, deps, ids } = await replica();
    const r = await ensureWorkspace(deps, "enquiry", "opp-14", PATH);
    expect(r).toMatchObject({ status: "ready", created: true }); expect((r as { workspace: Workspace }).workspace.rootItemId).toBe(ids.job);
    const [a, b] = await Promise.all([ensureWorkspace(deps, "enquiry", "opp-14", PATH), ensureWorkspace(deps, "enquiry", "opp-14", PATH)]);
    expect([a, b].map((x) => x.status)).toEqual(["ready", "ready"]); expect(store.binds).toBe(1);
    expect(((await drive.listChildren("root", null)).items.filter((i) => i.name === "Sales"))).toHaveLength(1);
    expect(((await drive.listChildren(ids.sales, null)).items.filter((i) => i.name === "2026"))).toHaveLength(1);
    expect(((await drive.listChildren(ids.year, null)).items.filter((i) => i.name === "OPP-UAE-2026-0014"))).toHaveLength(1);
    expect((await drive.getItem(ids.job))).toMatchObject({ name: "OPP-UAE-2026-0014", parentId: ids.year }); expect((await drive.getItem(ids.brief))).toMatchObject({ name: "brief.pdf", parentId: ids.job });
    expect(writes(drive)).toEqual([]);
  });
  it("a neighbouring 0099 is prepared beside it without touching 0014; 0099 proves nothing about 0014 (each has its own folder id)", async () => {
    const { drive, deps, ids } = await replica();
    await ensureWorkspace(deps, "enquiry", "opp-14", PATH);
    const n = await ensureWorkspace(deps, "enquiry", "opp-99", ["Sales", "2026", "OPP-UAE-2026-0099"]);
    expect((n as { workspace: Workspace }).workspace.rootItemId).not.toBe(ids.job);
    expect((await drive.getItem(ids.job))!.name).toBe("OPP-UAE-2026-0014"); expect(((await drive.listChildren(ids.job, null)).items.map((i) => i.name))).toEqual(["brief.pdf"]);
    expect(writes(drive)).toEqual([]);
  });
  it("an already bound 0014 is answered by the database alone: ready, no cloud request, no new ids", async () => {
    const { drive, store, deps, ids } = await replica();
    store.ws.set("opp-14", { id: "ws", driveRef: drive.driveId, rootItemId: ids.job, pathKey: PATH.join("/") } as Workspace);
    const before = drive.requests.length;
    expect(await ensureWorkspace(deps, "enquiry", "opp-14", PATH)).toMatchObject({ status: "ready", created: false });
    expect(drive.requests.length).toBe(before);
  });
  it("retrieval: the file in 0014 opens through the recorded-revision route with identical bytes, only while it is still inside the bound 0014 folder", async () => {
    const { drive, deps, ids, bytes } = await replica();
    const ws = ((await ensureWorkspace(deps, "enquiry", "opp-14", PATH)) as { workspace: Workspace }).workspace;
    const brief = (await drive.getItem(ids.brief))!;
    const locate = async (item: Parameters<typeof proveAncestry>[1]) => { const chain = await proveAncestry(deps, item); return chain && chain.includes(ws.rootItemId) ? null : "This file is no longer in the enquiry's folder."; };
    const rec = { itemId: brief.id, revision: brief.versionId!, ctag: brief.contentTag, size: brief.size };
    const ok = await openRecordedRevision(drive, drive.driveId, rec, locate);
    expect(ok.ok).toBe(true); expect(sha256Hex(drive.handleDownloadRequest((ok as { address: string }).address).bytes!)).toBe(sha256Hex(bytes));
    const other = await drive.ensureFolder("root", "Elsewhere"); await drive.moveItem(ids.brief, other.id);
    expect(await openRecordedRevision(drive, drive.driveId, rec, locate)).toMatchObject({ ok: false, state: "refused" });
  });
});
