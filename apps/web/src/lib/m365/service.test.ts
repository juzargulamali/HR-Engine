import { describe, expect, it } from "vitest";
import { readM365Config } from "./config";
import { FakeDrive } from "./fake";
import { sha256Hex } from "./hash";
import { checkNow, ensureWorkspace, protectExport, verifyEvidence, type Deps, type ProtectedCopy, type RecordedItem, type Workspace, type WorkspaceStore } from "./service";
import { CloudError, type CloudFilePort } from "./types";

// Contract tests against the in-memory double. SIMULATED: no Microsoft service is contacted. Fictional files only.
const enc = (s: string) => new TextEncoder().encode(s);

class MemStore implements WorkspaceStore {
  dbOn = true; ws = new Map<string, Workspace>(); items = new Map<string, RecordedItem & { state: string }>(); copies = new Map<string, ProtectedCopy>(); calls: string[] = []; failBind = 0;
  async isEnabled() { this.calls.push("isEnabled"); return this.dbOn; }
  async getWorkspace(k: "enquiry" | "project", id: string) { this.calls.push("getWorkspace"); return this.ws.get(`${k}:${id}`) ?? null; }
  async bindWorkspace(k: "enquiry" | "project", id: string, loc: { rootItemId: string; driveRef: string; pathKey: string }) {
    this.calls.push("bind"); if (this.failBind-- > 0) throw new Error("db down");
    const w = this.ws.get(`${k}:${id}`) ?? { id: `ws-${this.ws.size + 1}`, ...loc }; this.ws.set(`${k}:${id}`, w); return w;
  }
  async listRecorded() { return [...this.items.values()]; }
  async recordItem(_w: string, i: { driveItemId: string; name: string; purpose: string; taskId: string | null; language: string | null; state: "matched" | "missing" | "moved_out" }) { this.items.set(i.driveItemId, { driveItemId: i.driveItemId, name: i.name, purpose: i.purpose, taskId: i.taskId, language: i.language, state: i.state }); }
  async getProtectedCopy(v: string) { return this.copies.get(v) ?? null; }
  async recordProtectedCopy(_w: string, c: { versionId: string; protectedItemId: string; protectedVersionId: string; sha256: string; sizeBytes: number }) {
    if (this.copies.has(c.versionId)) throw new Error("write-once");
    this.copies.set(c.versionId, { versionId: c.versionId, protectedItemId: c.protectedItemId, protectedVersionId: c.protectedVersionId, sha256: c.sha256, sizeBytes: c.sizeBytes, verifiedAt: "2027-03-01T00:00:00Z" });
  }
}
const PN = "Submitted";                                                                    // the project's own folder under the Protected area
const setup = (over: Partial<Deps> = {}) => {
  const drive = new FakeDrive(); const store = new MemStore();
  const deps: Deps = { enabled: true, port: drive, store, rootFolderId: "root", driveId: drive.driveId, protectedRootId: drive.protectedRootId, now: () => new Date("2027-03-01T10:00:00Z"), ...over };
  return { drive, store, deps };
};
const classify = (it: { name: string }) => it.name.endsWith(".mp4") ? { purpose: "working_file", taskId: "task-1", language: it.name.includes("-ar") ? "ar" : "en" } : null;

describe("configuration", () => {
  it("is off unless explicitly switched on, including Preview and a half-configured production", () => {
    expect(readM365Config({}).enabled).toBe(false);
    expect(readM365Config({ M365_FILES_ENABLED: "true" }).enabled).toBe(false);
    expect(readM365Config({ M365_FILES_ENABLED: "1", VERCEL_ENV: "production" })).toMatchObject({ enabled: false, reason: expect.stringContaining("not fully configured") });
    const full = { M365_FILES_ENABLED: "1", M365_TENANT_ID: "t", M365_SITE_ID: "s", M365_DRIVE_ID: "d", M365_CLIENT_ID: "c" };
    expect(readM365Config(full).enabled).toBe(false);                                                // no environment named (a laptop, CI): never the real service
    expect(readM365Config({ ...full, VERCEL_ENV: "staging" }).enabled).toBe(false);                  // an unknown environment name
    expect(readM365Config({ ...full, VERCEL_ENV: "" }).enabled).toBe(false);
    expect(readM365Config({ ...full, VERCEL_ENV: "production" }).enabled).toBe(true);
    expect(readM365Config({ ...full, VERCEL_ENV: "preview" }).enabled).toBe(false);
    expect(readM365Config({ ...full, VERCEL_ENV: "preview", M365_FILES_ENABLED_NONPROD: "1" }).enabled).toBe(true);
    expect(readM365Config({ ...full, VERCEL_ENV: "production", M365_MAX_PROTECTED_COPY_BYTES: "999999999999" })).toMatchObject({ maxProtectedCopyBytes: 50 * 1024 * 1024 });
  });
});

describe("switched off", () => {
  it("makes zero cloud calls and zero store calls from every entry point", async () => {
    const { drive, store, deps } = setup({ enabled: false });
    const ws: Workspace = { id: "w", driveRef: drive.driveId, rootItemId: "root", pathKey: "x" };
    expect(await ensureWorkspace(deps, "project", "p1", ["Projects", "2027", "P-1"])).toEqual({ status: "off" });
    expect(await checkNow(deps, ws, classify)).toEqual({ status: "off" });
    expect(await protectExport(deps, ws, { versionId: "v1", sourceItemId: "i", protectedFolderId: "f", protectedFolderName: "f", maxBytes: 1 })).toEqual({ status: "off" });
    expect(await verifyEvidence(deps, "v1", 1)).toEqual({ status: "off" });
    expect(drive.requests).toEqual([]); expect(store.calls).toEqual([]);
  });
});

describe("database switch", () => {
  it("environment on but database off: no cloud call is made", async () => {
    const { drive, store, deps } = setup(); store.dbOn = false;
    expect(await ensureWorkspace(deps, "project", "p1", ["Projects"])).toEqual({ status: "off" });
    expect(await protectExport(deps, { id: "w", driveRef: drive.driveId, rootItemId: "root", pathKey: "x" }, { versionId: "v", sourceItemId: "i", protectedFolderId: "f", protectedFolderName: "f", maxBytes: 1 })).toEqual({ status: "off" });
    expect(drive.requests).toEqual([]);
  });
  it("a protected folder outside the workspace is refused before any copy", async () => {
    const { drive, deps } = setup();
    const w = await ensureWorkspace(deps, "project", "p1", ["Projects", "P-1"]); if (w.status !== "ready") throw new Error();
    const item = drive.put(w.workspace.rootItemId, "a.mp4", enc("X")); const elsewhere = await drive.ensureFolder("root", "Elsewhere");
    expect(await protectExport(deps, w.workspace, { versionId: "v", sourceItemId: item.id, protectedFolderId: elsewhere.id, protectedFolderName: "Elsewhere", maxBytes: 100 })).toMatchObject({ status: "unavailable", message: expect.stringContaining("own folder") });
    expect(drive.stop("startCopy")).toBe(0);
  });
});

describe("workspace", () => {
  it("is created once under Enquiries / year / code, and a double click or retry never duplicates a folder", async () => {
    const { drive, deps } = setup();
    const a = await ensureWorkspace(deps, "enquiry", "e1", ["Enquiries", "2027", "OPP-2027-0001"]);
    const b = await ensureWorkspace(deps, "enquiry", "e1", ["Enquiries", "2027", "OPP-2027-0001"]);
    expect(a).toMatchObject({ status: "ready", created: true }); expect(b).toMatchObject({ status: "ready", created: false });
    expect(drive.stop("ensureFolder")).toBe(3);                                            // only the first call walked the path
  });
  it("a lost answer after the folder was really created is repaired by the retry (still one folder)", async () => {
    const { drive, deps } = setup();
    drive.failNext({ op: "ensureFolder", kind: "timeout", times: 1, lostSuccess: true });
    expect(await ensureWorkspace(deps, "project", "p1", ["Projects", "2027", "P-1"])).toMatchObject({ status: "retry" });
    expect(await ensureWorkspace(deps, "project", "p1", ["Projects", "2027", "P-1"])).toMatchObject({ status: "ready" });
    const top = await drive.listChildren("root", null);
    expect(top.items.filter((i) => i.name === "Projects")).toHaveLength(1);
  });
  it("a database failure after the folders exist returns a retry state and the retry binds the same folders", async () => {
    const { store, deps } = setup(); store.failBind = 1;
    expect(await ensureWorkspace(deps, "project", "p2", ["Projects", "2027", "P-2"])).toMatchObject({ status: "retry" });
    expect(await ensureWorkspace(deps, "project", "p2", ["Projects", "2027", "P-2"])).toMatchObject({ status: "ready", created: true });
  });
});

describe("Check now", () => {
  it("pages, excludes shortcuts and foreign items, reports unmatched names and the cloud observation time, and records the same item once after a rename", async () => {
    const { drive, store, deps } = setup();
    const w = (await ensureWorkspace(deps, "project", "p1", ["Projects", "P-1"]));
    if (w.status !== "ready") throw new Error("setup");
    const root = w.workspace.rootItemId;
    const en = drive.put(root, "video-en.mp4", enc("EN-1"));
    drive.put(root, "video-ar.mp4", enc("AR-1"));
    drive.put(root, "notes.txt", enc("scratch"));
    drive.put(root, "shortcut.mp4", enc("x"), { shortcut: true });
    drive.put(root, "foreign.mp4", enc("x"), { foreignDrive: true });
    const sub = await drive.ensureFolder(root, "Sub"); drive.put(sub.id, "video-en-extra.mp4", enc("E2"));
    const r1 = await checkNow(deps, w.workspace, classify);
    expect(r1).toMatchObject({ status: "observed", observedAt: "2027-03-01T10:00:00.000Z", incomplete: false });
    if (r1.status !== "observed") throw new Error();
    expect(r1.matched.sort()).toEqual(["video-ar.mp4", "video-en-extra.mp4", "video-en.mp4"]);
    expect(r1.unmatched).toEqual(["notes.txt"]);
    drive.rename(en.id, "final-video-en.mp4");                                                 // Explorer rename
    const r2 = await checkNow(deps, w.workspace, classify);
    if (r2.status !== "observed") throw new Error();
    expect([...store.items.values()].filter((i) => i.driveItemId === en.id)).toHaveLength(1);   // same item via sync and web = one entry
    expect(store.items.get(en.id)?.name).toBe("final-video-en.mp4");
  });
  it("reports a deleted item as missing and an item moved outside the workspace as moved out; arabic and english stay separate", async () => {
    const { drive, store, deps } = setup();
    const w = await ensureWorkspace(deps, "project", "p1", ["Projects", "P-1"]); if (w.status !== "ready") throw new Error();
    const root = w.workspace.rootItemId; const outside = await drive.ensureFolder("root", "Elsewhere");
    const en = drive.put(root, "a-en.mp4", enc("1")); const ar = drive.put(root, "a-ar.mp4", enc("2"));
    await checkNow(deps, w.workspace, classify);
    drive.remove(ar.id); drive.move(en.id, outside.id);
    const r = await checkNow(deps, w.workspace, classify); if (r.status !== "observed") throw new Error();
    expect(r.missing.sort()).toEqual(["a-ar.mp4", "a-en.mp4"]);
    expect(store.items.get(ar.id)?.state).toBe("missing"); expect(store.items.get(en.id)?.state).toBe("moved_out");
    expect(store.items.get(en.id)?.language).toBe("en"); expect(store.items.get(ar.id)?.language).toBe("ar");
  });
  it("marks a listing it could not finish as incomplete and does not declare anything missing", async () => {
    const { drive, deps } = setup({ maxPages: 1 });
    const w = await ensureWorkspace(deps, "project", "p1", ["Projects", "P-1"]); if (w.status !== "ready") throw new Error();
    for (let i = 0; i < 7; i++) drive.put(w.workspace.rootItemId, `f${i}.mp4`, enc(String(i)));
    const r = await checkNow(deps, w.workspace, classify); if (r.status !== "observed") throw new Error();
    expect(r.incomplete).toBe(true); expect(r.missing).toEqual([]);
  });
  it("a prepared job-folder skeleton (eleven sections, activation folders) does not fit the ordinary page budget: the file in Work/<task>/<language> is only seen with a bigger one", async () => {
    const mk = async (over: Partial<Deps>) => {
      const { drive, store, deps } = setup(over);
      const w = await ensureWorkspace(deps, "project", "p1", ["Projects", "P-1"]); if (w.status !== "ready") throw new Error();
      const root = w.workspace.rootItemId;
      for (let i = 0; i < 12; i++) { const s = await drive.ensureFolder(root, `0${i} Section`); for (const c of ["A", "B"]) await drive.ensureFolder(s.id, c); }
      const work = await drive.ensureFolder(root, "Work"); const task = await drive.ensureFolder(work.id, "task-1"); const en = await drive.ensureFolder(task.id, "en"); const f = drive.put(en.id, "a-en.mp4", enc("1"));
      const r = await checkNow(deps, w.workspace, classify); if (r.status !== "observed") throw new Error();
      return { r, seen: store.items.has(f.id) };
    };
    const small = await mk({}); expect(small.r.incomplete).toBe(true); expect(small.seen).toBe(false);          // the ordinary 20 pages are used up by empty section folders: the file is never observed
    const big = await mk({ maxPages: 80 }); expect(big.r.incomplete).toBe(false); expect(big.seen).toBe(true);
  });
  it("a timeout is a visible retry state, and the second try works; the request count of one check is recorded", async () => {
    const { drive, deps } = setup();
    const w = await ensureWorkspace(deps, "project", "p1", ["Projects", "P-1"]); if (w.status !== "ready") throw new Error();
    drive.put(w.workspace.rootItemId, "a-en.mp4", enc("1"));
    drive.requests.length = 0; drive.failNext({ op: "listChildren", kind: "timeout", times: 1 });
    expect(await checkNow(deps, w.workspace, classify)).toMatchObject({ status: "retry", message: expect.stringContaining("timeout") });
    drive.requests.length = 0;
    expect(await checkNow(deps, w.workspace, classify)).toMatchObject({ status: "observed" });
    expect(drive.requests).toEqual(["listChildren"]);                                         // one folder, one page, nothing else
  });
});

describe("submitting an export", () => {
  async function ready(over: Partial<Deps> = {}) {
    const s = setup(over); const w = await ensureWorkspace(s.deps, "project", "p1", ["Projects", "P-1"]); if (w.status !== "ready") throw new Error();
    const prot = await s.drive.ensureFolder(s.drive.protectedRootId, "Submitted");
    return { ...s, ws: w.workspace, root: w.workspace.rootItemId, prot: prot.id };
  }
  it("copies the chosen version, verifies the bytes and binds it; v1 is bound to v1 even after the draft is edited, and v2 is a separate bound copy", async () => {
    const { drive, store, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "launch-en.mp4", enc("V1-BYTES"));
    const r1 = await protectExport(deps, ws, { versionId: "ver-1", sourceItemId: item.id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 });
    expect(r1).toMatchObject({ status: "verified", reused: false }); if (r1.status !== "verified") throw new Error();
    expect(r1.copy.sha256).toBe(sha256Hex(enc("V1-BYTES")));
    drive.edit(item.id, enc("V2-BYTES-EDITED-AFTER-SUBMISSION"));
    const ev = await verifyEvidence(deps, "ver-1", 1000);
    expect(ev).toMatchObject({ status: "ok" }); if (ev.status === "ok") expect(new TextDecoder().decode(ev.bytes)).toBe("V1-BYTES");
    const r2 = await protectExport(deps, ws, { versionId: "ver-2", sourceItemId: item.id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 });
    expect(r2).toMatchObject({ status: "verified" });
    const ev2 = await verifyEvidence(deps, "ver-2", 1000); if (ev2.status !== "ok") throw new Error(); expect(new TextDecoder().decode(ev2.bytes)).toBe("V2-BYTES-EDITED-AFTER-SUBMISSION");
    expect(store.copies.size).toBe(2);
  });
  it("replacing the draft DURING the copy cannot change what was submitted: the copy is of the chosen version", async () => {
    const { drive, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "launch-en.mp4", enc("CHOSEN"));
    const chosen = item.versionId!;
    drive.edit(item.id, enc("REPLACED-DURING-COPY"));
    const r = await protectExport(deps, ws, { versionId: "ver-1", sourceItemId: item.id, sourceVersionId: chosen, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 });
    if (r.status !== "verified") throw new Error(JSON.stringify(r));
    expect(r.copy.sha256).toBe(sha256Hex(enc("CHOSEN")));
  });
  it("a queued copy is pending, never done; once it completes the same call verifies; a double click makes one copy", async () => {
    const { drive, deps, ws, root, prot } = await ready({ maxPolls: 1 });
    drive.copyPollsUntilDone = 3;
    const item = drive.put(root, "launch-en.mp4", enc("DATA"));
    const o = { versionId: "ver-1", sourceItemId: item.id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 };
    expect(await protectExport(deps, ws, o)).toEqual({ status: "pending" });
    drive.copyPollsUntilDone = 0;
    const [a, b] = await Promise.all([protectExport(deps, ws, o), protectExport(deps, ws, o)]).catch(() => [null, null] as const);
    expect(a ?? b).toBeTruthy();
    const prots = await drive.listChildren(prot, null);
    expect(prots.items.length + (prots.nextCursor ? 1 : 0)).toBe(1);                           // one protected item, however many clicks
  });
  it("a lost answer to the copy request is repaired by finding and verifying the existing copy, never a second one", async () => {
    const { drive, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "launch-en.mp4", enc("DATA"));
    drive.failNext({ op: "startCopy", kind: "timeout", times: 1, lostSuccess: true });
    const o = { versionId: "ver-1", sourceItemId: item.id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 };
    expect(await protectExport(deps, ws, o)).toMatchObject({ status: "retry" });
    expect(await protectExport(deps, ws, o)).toMatchObject({ status: "verified" });
    expect(drive.stop("startCopy")).toBe(1);
  });
  it("refuses a copy whose bytes differ even when its size and change tag look right", async () => {
    const { drive, store, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "launch-en.mp4", enc("DATA"));
    drive.failNext({ op: "getCopyStatus", kind: "throttled", times: 1 });
    const o = { versionId: "ver-1", sourceItemId: item.id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 };
    await protectExport(deps, ws, o);                                                         // first attempt: throttled -> retry; the copy exists
    const copy = (await drive.listChildren(prot, null)).items[0]!;
    drive.corrupt(copy.id, copy.versionId!);
    const r = await protectExport(deps, ws, o);
    expect(r).toMatchObject({ status: "unavailable", message: expect.stringContaining("does not match") });
    expect(store.copies.size).toBe(0);
  });
  it("reviewer evidence is blocked when the protected copy is deleted, altered or was never bound, with no fallback to the latest file", async () => {
    const { drive, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "launch-en.mp4", enc("DATA"));
    expect(await verifyEvidence(deps, "ver-1", 1000)).toMatchObject({ status: "missing" });
    await protectExport(deps, ws, { versionId: "ver-1", sourceItemId: item.id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 });
    const copy = (await drive.listChildren(prot, null)).items[0]!;
    drive.corrupt(copy.id, copy.versionId!);
    expect(await verifyEvidence(deps, "ver-1", 1000)).toMatchObject({ status: "mismatch" });
    drive.remove(copy.id);
    expect(await verifyEvidence(deps, "ver-1", 1000)).toMatchObject({ status: "unavailable" });
  });
  it("refuses an item outside the workspace, a shortcut, a foreign-drive item, a missing version and an oversized export (300 MB and 1 GB are metadata only)", async () => {
    const { drive, deps, ws, root, prot } = await ready();
    const o = (id: string, extra = {}) => ({ versionId: `v-${id}`, sourceItemId: id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000, ...extra });
    const outside = drive.put("root", "outside.mp4", enc("X"));
    const sc = drive.put(root, "sc.mp4", enc("X"), { shortcut: true });
    const fo = drive.put(root, "fo.mp4", enc("X"), { foreignDrive: true });
    const ok = drive.put(root, "ok.mp4", enc("X"));
    for (const it of [outside, sc, fo]) expect(await protectExport(deps, ws, o(it.id))).toMatchObject({ status: "unavailable" });
    expect(await protectExport(deps, ws, o(ok.id, { sourceVersionId: "no-such" }))).toMatchObject({ status: "unavailable", message: expect.stringContaining("no longer exists") });
    const big = drive.put(root, "big.mp4", enc("X")); (drive as unknown as { items: Map<string, { item: { size: number } }> }).items.get(big.id)!.item.size = 300 * 1024 * 1024;
    expect(await protectExport(deps, ws, o(big.id))).toMatchObject({ status: "unavailable", message: expect.stringContaining("larger") });
    (drive as unknown as { items: Map<string, { item: { size: number } }> }).items.get(big.id)!.item.size = 1024 ** 3;
    expect(await protectExport(deps, ws, o(big.id))).toMatchObject({ status: "unavailable" });
    expect(drive.stop("startCopy")).toBe(0);
  });
  it("an unrecoverable cloud error leaves a retry state and records nothing; it throws nothing into the caller", async () => {
    const { drive, store, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "launch-en.mp4", enc("DATA"));
    drive.failNext({ op: "getItem", kind: "unavailable", times: 1 });
    const r = await protectExport(deps, ws, { versionId: "ver-1", sourceItemId: item.id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 });
    expect(r).toMatchObject({ status: "retry" }); expect(store.copies.size).toBe(0);
  });
});

describe("the Protected destination must be PROVEN restricted", () => {
  async function ready(over: Partial<Deps> = {}) {
    const s = setup(over); const w = await ensureWorkspace(s.deps, "project", "p1", ["Projects", "P-1"]); if (w.status !== "ready") throw new Error();
    const prot = await s.drive.ensureFolder(s.drive.protectedRootId, "Submitted");
    return { ...s, ws: w.workspace, root: w.workspace.rootItemId, prot: prot.id };
  }
  const run = (deps: Deps, ws: Workspace, id: string, prot: string) => protectExport(deps, ws, { versionId: "ver-1", sourceItemId: id, protectedFolderId: prot, protectedFolderName: PN, maxBytes: 1000 });
  it("a folder whose permissions are inherited or cannot be read gets no copy, no copy call and no evidence; a restricted one does", async () => {
    for (const state of ["inherited", "unknown"] as const) {
      const { drive, store, deps, ws, root, prot } = await ready();
      const item = drive.put(root, "a.mp4", enc("DATA")); drive.setProtection(prot, state);
      expect(await run(deps, ws, item.id, prot)).toMatchObject({ status: "unavailable", message: expect.stringContaining("could not be proven") });
      expect(drive.stop("startCopy")).toBe(0); expect(store.copies.size).toBe(0);
    }
    const ok = await ready(); const item = ok.drive.put(ok.root, "a.mp4", enc("DATA"));
    expect(await run(ok.deps, ok.ws, item.id, ok.prot)).toMatchObject({ status: "verified" });
  });
  it("a folder outside the restricted Protected area, or no configured area at all, is refused before any read", async () => {
    const a = await ready(); const item = a.drive.put(a.root, "a.mp4", enc("DATA")); const open = await a.drive.ensureFolder(a.root, "Submitted");
    expect(await run(a.deps, a.ws, item.id, open.id)).toMatchObject({ status: "unavailable", message: expect.stringContaining("restricted Protected area") });
    const b = await ready(); b.deps.protectedRootId = null; const it2 = b.drive.put(b.root, "a.mp4", enc("DATA"));
    expect(await run(b.deps, b.ws, it2.id, b.prot)).toMatchObject({ status: "unavailable", message: expect.stringContaining("not set up") });
    expect(a.drive.stop("startCopy") + b.drive.stop("startCopy")).toBe(0);
  });
  it("the source changing DURING the copy means nothing is bound", async () => {
    const { drive, store, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "a.mp4", enc("BEFORE"));
    const real = drive.startCopy.bind(drive);
    drive.startCopy = async (...a) => { const h = await real(...a); drive.edit(item.id, enc("AFTER")); return h; };
    expect(await run(deps, ws, item.id, prot)).toMatchObject({ status: "unavailable", message: expect.stringContaining("changed") });
    expect(store.copies.size).toBe(0);
  });
  it("a NEW version of the protected copy (someone edited it) blocks approval as changed, even though the recorded version's bytes are intact", async () => {
    const { drive, store, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "a.mp4", enc("DATA"));
    expect(await run(deps, ws, item.id, prot)).toMatchObject({ status: "verified" });
    const copy = (await drive.listChildren(prot, null)).items[0]!;
    drive.edit(copy.id, enc("EDITED COPY"));
    expect(await verifyEvidence(deps, "ver-1", 1000)).toMatchObject({ status: "mismatch", message: expect.stringContaining("edited after it was made") });
    expect(store.copies.size).toBe(1);
  });
  it("the decision-time check fails when the Protected folder stops being provably restricted, even though the bytes still match", async () => {
    const { drive, store, deps, ws, root, prot } = await ready();
    const item = drive.put(root, "a.mp4", enc("DATA"));
    expect(await run(deps, ws, item.id, prot)).toMatchObject({ status: "verified" });
    expect(await verifyEvidence(deps, "ver-1", 1000)).toMatchObject({ status: "ok" });
    drive.setProtection(prot, "inherited");
    expect(await verifyEvidence(deps, "ver-1", 1000)).toMatchObject({ status: "unavailable", message: expect.stringContaining("can no longer be proven") });
    drive.setProtection(prot, "unknown");
    expect(await verifyEvidence(deps, "ver-1", 1000)).toMatchObject({ status: "unavailable" });
    expect(store.copies.size).toBe(1);
  });
});

describe("the port contract", () => {
  it("the double honours the same error vocabulary as the adapter", async () => {
    const p: CloudFilePort = new FakeDrive();
    await expect(p.listVersions("nope")).rejects.toBeInstanceOf(CloudError);
  });
});
