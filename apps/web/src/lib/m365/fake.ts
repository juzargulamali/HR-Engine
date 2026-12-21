import { CloudError, type CloudFilePort, type CloudItem, type CloudVersion, type CopyHandle, type CopyStatus, type Page } from "./types";

// An in-memory drive for tests: the same contract as the real adapter, with failure injection and request counting. It is never used outside tests.
type Stored = { item: CloudItem; versions: { v: CloudVersion; bytes: Uint8Array }[] };
export type Failure = { op: string; kind: "timeout" | "throttled" | "unavailable"; times: number; /** the operation really happened, only the answer was lost */ lostSuccess?: boolean };

export class FakeDrive implements CloudFilePort {
  readonly requests: string[] = [];
  private items = new Map<string, Stored>();
  private failures: Failure[] = [];
  private copies = new Map<string, { polls: number; resultId: string | null; fail: boolean }>();
  private seq = 0;
  pageSize = 2;
  copyPollsUntilDone = 1;
  readonly driveId: string;
  readonly rootId: string;
  /** The owner-provisioned restricted area (SIMULATED): folders under it are restricted unless a test says otherwise. */
  readonly protectedRootId = "protected-root";
  /** The library (drive root) of the simulated site: the approved working root and the Protected root are folders INSIDE it, never the library itself. */
  readonly libraryId = "library";
  /** The simulation CAN prove protection (this is the local positive path); the live adapter cannot. */
  provesProtection = true;
  private protection = new Map<string, "restricted" | "inherited" | "unknown">();
  constructor(driveId = "drive-test", rootId = "root") {
    this.driveId = driveId; this.rootId = rootId;
    this.items.set(this.libraryId, { item: { id: this.libraryId, name: "library", parentId: null, isRoot: true, isFolder: true, isShortcut: false, driveId, size: 0, etag: "e-lib", contentTag: null, versionId: null, modifiedAt: null }, versions: [] });   // the library itself: no parent
    this.items.set(rootId, { item: { id: rootId, name: "root", parentId: this.libraryId, isFolder: true, isShortcut: false, driveId, size: 0, etag: "e0", contentTag: null, versionId: null, modifiedAt: null }, versions: [] });
    this.items.set(this.protectedRootId, { item: { id: this.protectedRootId, name: "Protected", parentId: this.libraryId, isFolder: true, isShortcut: false, driveId, size: 0, etag: "ep", contentTag: null, versionId: null, modifiedAt: null }, versions: [] });
  }
  /** Test helper: what the service can prove about one folder's permissions. */
  setProtection(folderId: string, state: "restricted" | "inherited" | "unknown") { this.protection.set(folderId, state); }
  async protectionOf(itemId: string): Promise<"restricted" | "inherited" | "unknown"> {
    this.count("protectionOf"); this.maybeFail("protectionOf", () => undefined);
    let cur = this.items.get(itemId)?.item; let hops = 0;
    while (cur && hops++ < 12) {                                                              // the item's OWN permissions first, then each folder above it up to the Protected area
      const explicit = this.protection.get(cur.id); if (explicit && explicit !== "restricted") return explicit;
      if (cur.id === this.protectedRootId) return "restricted";
      cur = cur.parentId ? this.items.get(cur.parentId)?.item : undefined;
    }
    return "inherited";
  }
  private id(p: string) { return `${p}-${++this.seq}`; }
  private now() { return `2027-03-01T00:${String(this.seq % 60).padStart(2, "0")}:00Z`; }
  private count(op: string) { this.requests.push(op); }
  failNext(f: Failure) { this.failures.push({ ...f }); }
  private maybeFail(op: string, done: () => void) {
    const f = this.failures.find((x) => x.op === op && x.times > 0);
    if (!f) return;
    f.times -= 1;
    if (f.lostSuccess) done();
    throw new CloudError(f.kind, `${op}: ${f.kind}`);
  }
  // ---- test-side helpers (what a person does in Explorer or in the browser) ----
  put(parentId: string, name: string, bytes: Uint8Array, opts: { id?: string; foreignDrive?: boolean; shortcut?: boolean } = {}): CloudItem {
    const id = opts.id ?? this.id("it");
    const existing = this.items.get(id);
    if (existing) { return this.edit(id, bytes); }
    const v = this.id("v");
    const item: CloudItem = { id, name, parentId, isFolder: false, isShortcut: !!opts.shortcut, driveId: opts.foreignDrive ? "drive-FOREIGN" : this.driveId, size: bytes.length, etag: this.id("e"), contentTag: this.id("ct"), versionId: v, modifiedAt: this.now(), webUrl: `https://fake-sharepoint.test/open/${id}` };
    this.items.set(id, { item, versions: [{ v: { id: v, size: bytes.length, modifiedAt: item.modifiedAt }, bytes }] });
    return item;
  }
  /** Metadata only: an item that REPORTS a size (e.g. 300 MB or 1 GB) without holding the bytes. Reads of it are refused as too large before any byte is read. */
  putMeta(parentId: string, name: string, size: number): CloudItem {
    const it = this.put(parentId, name, new Uint8Array([0]));
    const s = this.items.get(it.id)!; s.item = { ...s.item, size }; s.versions[0]!.v.size = size;
    return s.item;
  }
  edit(id: string, bytes: Uint8Array): CloudItem {
    const s = this.items.get(id)!; const v = this.id("v");
    s.item = { ...s.item, size: bytes.length, etag: this.id("e"), contentTag: this.id("ct"), versionId: v, modifiedAt: this.now() };
    s.versions.push({ v: { id: v, size: bytes.length, modifiedAt: s.item.modifiedAt }, bytes });
    return s.item;
  }
  rename(id: string, name: string) { const s = this.items.get(id)!; s.item = { ...s.item, name, etag: this.id("e") }; }
  move(id: string, parentId: string) { const s = this.items.get(id)!; s.item = { ...s.item, parentId, etag: this.id("e") }; }
  remove(id: string) { this.items.delete(id); }
  stop(op: string) { return this.requests.filter((r) => r === op).length; }
  // ---- the port ----
  async ensureFolder(parentId: string, name: string): Promise<CloudItem> {
    this.count("ensureFolder");
    const create = () => {
      const found = [...this.items.values()].find((s) => s.item.parentId === parentId && s.item.isFolder && s.item.name === name);
      if (found) return found.item;
      const fid = this.id("fo");
      const item: CloudItem = { id: fid, name, parentId, isFolder: true, isShortcut: false, driveId: this.driveId, size: 0, etag: this.id("e"), contentTag: null, versionId: null, modifiedAt: this.now(), webUrl: `https://fake-sharepoint.test/open/${fid}` };
      this.items.set(item.id, { item, versions: [] });
      return item;
    };
    let made: CloudItem | null = null;
    this.maybeFail("ensureFolder", () => { made = create(); });
    return made ?? create();
  }
  async getItem(itemId: string): Promise<CloudItem | null> { this.count("getItem"); this.maybeFail("getItem", () => undefined); return this.items.get(itemId)?.item ?? null; }
  async listChildren(folderId: string, cursor: string | null): Promise<Page<CloudItem>> {
    this.count("listChildren"); this.maybeFail("listChildren", () => undefined);
    const all = [...this.items.values()].filter((s) => s.item.parentId === folderId).map((s) => s.item).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
    const from = cursor ? Number(cursor) : 0;
    const items = all.slice(from, from + this.pageSize);
    return { items, nextCursor: from + this.pageSize < all.length ? String(from + this.pageSize) : null };
  }
  async listVersions(itemId: string): Promise<CloudVersion[]> {
    this.count("listVersions"); this.maybeFail("listVersions", () => undefined);
    const s = this.items.get(itemId); if (!s) throw new CloudError("not_found", "item");
    return s.versions.map((x) => x.v);
  }
  async startCopy(itemId: string, versionId: string, destFolderId: string, newName: string): Promise<CopyHandle> {
    this.count("startCopy");
    const s = this.items.get(itemId); if (!s) throw new CloudError("not_found", "item");
    const ver = s.versions.find((x) => x.v.id === versionId); if (!ver) throw new CloudError("not_found", "version");
    const dest = this.items.get(destFolderId); if (!dest?.item.isFolder) throw new CloudError("not_found", "destination");
    if ([...this.items.values()].some((x) => x.item.parentId === destFolderId && x.item.name === newName)) throw new CloudError("conflict", "a protected item of that name exists");
    const handle = { monitor: this.id("mon") };
    let resultId: string | null = null;
    const create = () => {
      const copy = this.put(destFolderId, newName, ver.bytes);
      resultId = copy.id;
      this.copies.set(handle.monitor, { polls: 0, resultId, fail: false });
    };
    this.maybeFail("startCopy", create);
    create();
    return handle;
  }
  async getCopyStatus(handle: CopyHandle): Promise<CopyStatus> {
    this.count("getCopyStatus"); this.maybeFail("getCopyStatus", () => undefined);
    const c = this.copies.get(handle.monitor); if (!c) return { state: "failed" };
    c.polls += 1;
    if (c.fail) return { state: "failed" };
    return c.polls > this.copyPollsUntilDone ? { state: "completed", resultItemId: c.resultId! } : { state: "pending" };
  }
  async readVersion(itemId: string, versionId: string, maxBytes: number): Promise<Uint8Array> {
    this.count("readVersion"); this.maybeFail("readVersion", () => undefined);
    const s = this.items.get(itemId); const v = s?.versions.find((x) => x.v.id === versionId);
    if (!s || !v) throw new CloudError("not_found", "version");
    if (v.v.size > maxBytes) throw new CloudError("too_large", "version is larger than the pilot verifies");
    return v.bytes;
  }
  /** Corrupt a stored version's bytes without changing its size (proves the byte comparison, not the metadata, decides). */
  corrupt(itemId: string, versionId: string) { const v = this.items.get(itemId)!.versions.find((x) => x.v.id === versionId)!; v.bytes = new Uint8Array(v.bytes.map((b) => b ^ 0xff)); }
}
