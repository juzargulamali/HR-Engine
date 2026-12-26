import { CloudError, type CloudFilePort, type BoundAddress, type CloudItem, type CloudVersion, type CopyHandle, type CopyStatus, type DownloadAddress, type Page, type PermissionsView, type UploadSession } from "./types";

// An in-memory drive for tests: the same contract as the real adapter, with failure injection and request counting. It is never used outside tests.
type Stored = { item: CloudItem; versions: { v: CloudVersion; bytes: Uint8Array }[] };
export type Failure = { op: string; kind: "timeout" | "throttled" | "unavailable"; times: number; /** the operation really happened, only the answer was lost */ lostSuccess?: boolean };

/** Slice rule of the upload-session protocol: every slice except the last is a multiple of 320 KiB (and at most 60 MiB). */
export const SLICE_UNIT = 320 * 1024;
export const MAX_SLICE = 60 * 1024 * 1024;
export type UploadReply = { status: number; json?: Record<string, unknown>; headers?: Record<string, string> };
export type UploadFault = { method: "PUT" | "GET" | "DELETE"; kind: "network" | "status"; status?: number; times: number; /** the request really took effect, only the reply was lost */ lostReply?: boolean };
type Session = { id: string; parentId: string; name: string; chunks: Uint8Array[]; next: number; total: number | null; expiresAt: number; done: boolean };

export class FakeDrive implements CloudFilePort {
  readonly requests: string[] = [];
  private items = new Map<string, Stored>();
  private failures: Failure[] = [];
  private copies = new Map<string, { polls: number; resultId: string | null; fail: boolean; pending?: { destFolderId: string; newName: string; bytes: Uint8Array } }>();
  private seq = 0;
  private sessions = new Map<string, Session>();
  private downloads = new Map<string, { itemId: string; versionId: string; expiresAt: number }>();
  private uploadFaults: UploadFault[] = [];
  private permissions = new Map<string, PermissionsView>();
  /** Injectable clock (epoch ms) so a test can expire a session or an address. */
  nowMs = () => Date.now();
  sessionTtlMs = 60 * 60 * 1000;
  /** When true the copy appears only when it completes (a poll after copyPollsUntilDone, or settleCopies()); its monitor result id equals the new item id. Default false keeps the old behaviour (item exists at start). */
  copyMaterialisesAtCompletion = false;
  /** Report a quickXorHash on items (a stand-in value, never a real digest). Default off: a service that does not report one. */
  reportHashes = false;
  /** Counters for proofs. bytesRelayedThroughServer: bytes moved by readVersion (a server-side read). It stays 0 on the upload, copy and download-address paths. */
  bytesRelayedThroughServer = 0;
  /** Bytes the browser PUT straight to an upload session (never through the app). */
  directUploadBytes = 0;
  directDownloadBytes = 0;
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
  private hashOf(bytes: Uint8Array): string | null { if (!this.reportHashes) return null; let h = 0; for (const b of bytes) h = (h * 31 + b) >>> 0; return `fakeqx-${bytes.length}-${h}`; }
  private id(p: string) { return `${p}-${++this.seq}`; }
  /** Upload-session and download tokens name their drive (except the default test drive), so several stand-in drives behind one bridge never answer for each other's addresses. */
  private token(p: string) { return this.driveId === "drive-test" ? this.id(p) : `${p}-${this.driveId}-${++this.seq}`; }
  /** Optional external clock (epoch ms) so a test can keep the drive and its model of the database on ONE timeline. Default: a fixed 2027 date. Every item gets a distinct second. */
  clock: (() => number) | null = null;
  /** Report item times on the real wall clock (the browser proof, where the application compares creation times with its own clock). The default fixed 2027 date is a LATER time than "now", which the copy check correctly refuses as "created in the future". */
  useWallClock() { this.clock = () => Date.now() - this.seq * 1000; }
  private now() { return new Date((this.clock ? this.clock() : Date.parse("2027-03-01T00:00:00Z")) + this.seq * 1000).toISOString(); }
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
    const item: CloudItem = { id, name, parentId, isFolder: false, isShortcut: !!opts.shortcut, driveId: opts.foreignDrive ? "drive-FOREIGN" : this.driveId, size: bytes.length, etag: this.id("e"), contentTag: this.id("ct"), versionId: v, modifiedAt: this.now(), createdAt: this.now(), quickXorHash: this.hashOf(bytes), webUrl: `https://fake-sharepoint.test/open/${id}` };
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
    s.item = { ...s.item, size: bytes.length, etag: this.id("e"), contentTag: this.id("ct"), versionId: v, modifiedAt: this.now(), quickXorHash: this.hashOf(bytes) };
    s.versions.push({ v: { id: v, size: bytes.length, modifiedAt: s.item.modifiedAt }, bytes });
    return s.item;
  }
  rename(id: string, name: string) { const s = this.items.get(id)!; s.item = { ...s.item, name, etag: this.id("e") }; }
  move(id: string, parentId: string) { const s = this.items.get(id)!; s.item = { ...s.item, parentId, etag: this.id("e") }; }
  remove(id: string) { this.items.delete(id); }
  /** The port's move: by id, the name never changes, a clash or stale etag is a conflict, same parent = no-op success; `failNext({op:"moveItem", lostSuccess:true})` = the move happened, the reply was lost. */
  async moveItem(itemId: string, newParentId: string, opts: { expectedName?: string; ifMatchEtag?: string | null } = {}): Promise<CloudItem> {
    this.count("moveItem");
    const apply = () => {
      const s = this.items.get(itemId); if (!s) throw new CloudError("not_found", "item");
      const dest = this.items.get(newParentId); if (!dest?.item.isFolder) throw new CloudError("not_found", "destination");
      if (s.item.parentId === newParentId) return s.item;                                      // already there: nothing to do (retry after a lost reply)
      if (opts.expectedName !== undefined && s.item.name !== opts.expectedName) throw new CloudError("conflict", "the item was renamed");
      if (opts.ifMatchEtag && s.item.etag !== opts.ifMatchEtag) throw new CloudError("conflict", "the item changed");
      for (let cur: CloudItem | undefined = dest.item, hops = 0; cur && hops++ < 64; cur = cur.parentId ? this.items.get(cur.parentId)?.item : undefined) if (cur.id === itemId) throw new CloudError("conflict", "cannot move a folder into itself");
      if ([...this.items.values()].some((x) => x.item.parentId === newParentId && x.item.name === s.item.name && x.item.id !== itemId)) throw new CloudError("conflict", "that name is already used there");
      if (s.item.driveId !== dest.item.driveId) throw new CloudError("conflict", "another drive");
      this.move(itemId, newParentId);
      return this.items.get(itemId)!.item;
    };
    let done: CloudItem | null = null;
    this.maybeFail("moveItem", () => { done = apply(); });
    return done ?? apply();
  }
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
  /** A service that does not report an item's creation time (the field is absent in every read). Default off. */
  withholdCreatedTime = false;
  private view(i: CloudItem): CloudItem { return this.withholdCreatedTime ? { ...i, createdAt: null } : i; }
  async getItem(itemId: string): Promise<CloudItem | null> { this.count("getItem"); this.maybeFail("getItem", () => undefined); const i = this.items.get(itemId)?.item ?? null; return i ? this.view(i) : null; }
  async listChildren(folderId: string, cursor: string | null): Promise<Page<CloudItem>> {
    this.count("listChildren"); this.maybeFail("listChildren", () => undefined);
    const all = [...this.items.values()].filter((s) => s.item.parentId === folderId).map((s) => s.item).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
    const from = cursor ? Number(cursor) : 0;
    const items = all.slice(from, from + this.pageSize).map((i) => this.view(i));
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
    const nameTaken = () => [...this.items.values()].some((x) => x.item.parentId === destFolderId && x.item.name === newName);
    if (nameTaken()) throw new CloudError("conflict", "a protected item of that name exists");   // conflict behaviour FAIL
    const handle = { monitor: this.id("mon") };
    const bytes = ver.bytes;                                                                   // the content as it was when the copy was accepted: a later edit of the source never changes the copy
    const create = () => {
      if (this.copyMaterialisesAtCompletion) { this.copies.set(handle.monitor, { polls: 0, resultId: null, fail: false, pending: { destFolderId, newName, bytes } }); return; }
      const copy = this.put(destFolderId, newName, bytes);
      this.copies.set(handle.monitor, { polls: 0, resultId: copy.id, fail: false });
    };
    this.maybeFail("startCopy", create);
    create();
    return handle;
  }
  private settle(c: { resultId: string | null; fail: boolean; pending?: { destFolderId: string; newName: string; bytes: Uint8Array } }) {
    if (!c.pending || c.fail || c.resultId) return;
    const { destFolderId, newName, bytes } = c.pending;
    if ([...this.items.values()].some((x) => x.item.parentId === destFolderId && x.item.name === newName)) { c.fail = true; return; }   // the name was taken meanwhile: the copy fails, it never overwrites
    c.resultId = this.put(destFolderId, newName, bytes).id;
  }
  /** Test helper: finish every pending asynchronous copy now (a late copy landing). */
  settleCopies() { for (const c of this.copies.values()) this.settle(c); }
  async getCopyStatus(handle: CopyHandle): Promise<CopyStatus> {
    this.count("getCopyStatus"); this.maybeFail("getCopyStatus", () => undefined);
    const c = this.copies.get(handle.monitor); if (!c) return { state: "failed" };
    c.polls += 1;
    if (c.fail) return { state: "failed" };
    if (c.polls > this.copyPollsUntilDone) { this.settle(c); if (c.fail) return { state: "failed" }; return { state: "completed", resultItemId: c.resultId! }; }
    return { state: "pending" };
  }
  async readVersion(itemId: string, versionId: string, maxBytes: number): Promise<Uint8Array> {
    this.count("readVersion"); this.maybeFail("readVersion", () => undefined);
    const s = this.items.get(itemId); const v = s?.versions.find((x) => x.v.id === versionId);
    if (!s || !v) throw new CloudError("not_found", "version");
    if (v.v.size > maxBytes) throw new CloudError("too_large", "version is larger than the pilot verifies");
    this.bytesRelayedThroughServer += v.bytes.length;
    return v.bytes;
  }
  // ---- direct upload sessions (the browser talks to these; the server only creates them) ----
  async createUploadSession(parentId: string, name: string): Promise<UploadSession> {
    this.count("createUploadSession"); this.maybeFail("createUploadSession", () => undefined);
    if (!this.items.get(parentId)?.item.isFolder) throw new CloudError("not_found", "folder");
    // Microsoft may refuse at the START when the name exists (conflictBehavior fail), or only at the final PUT; a refusal for another reason is a different conflict.
    if (this.startConflict === "other") throw new CloudError("conflict", "the service refused the request with a conflict that is not a name collision", "other_conflict");
    if (this.startConflict === "name" && [...this.items.values()].some((x) => x.item.parentId === parentId && x.item.name === name)) throw new CloudError("conflict", "an item with that name already exists", "name_exists");
    const id = this.token("us");
    const expiresAt = this.nowMs() + this.sessionTtlMs;
    this.sessions.set(id, { id, parentId, name, chunks: [], next: 0, total: null, expiresAt, done: false });
    return { address: `https://fake-upload.sharepoint.com/session/${id}`, expiresAt: new Date(expiresAt).toISOString() };
  }
  /** Test control: how the upload START answers a duplicate name. `name`: refuses it at once (confirmed collision). `other`: always refuses with a conflict that is not a name collision. null: only the final PUT refuses. */
  startConflict: null | "name" | "other" = null;
  get activeUploadSessions(): number { return [...this.sessions.values()].filter((x) => !x.done).length; }
  expireSession(address: string) { const s = this.sessions.get(address.split("/").pop()!); if (s) s.expiresAt = this.nowMs() - 1; }
  failNextUpload(f: UploadFault) { this.uploadFaults.push({ ...f }); }
  /** Local test only: does this stand-in drive own the upload session at this address? */
  hasUploadSession(address: string) { return this.sessions.has(address.split("/").pop() ?? ""); }
  /** Local test only: drop every armed upload fault that was not consumed. */
  clearUploadFaults() { this.uploadFaults.length = 0; }
  /** What Microsoft's upload address would answer. The adapter never sees this: only the browser client, through a fetch wired to this method. */
  async handleUploadRequest(method: string, address: string, headers: Record<string, string>, body: Uint8Array | null): Promise<UploadReply> {
    const m = method.toUpperCase();
    this.count(`upload.${m}`);
    const fault = this.uploadFaults.find((x) => x.method === m && x.times > 0);
    if (fault) { fault.times -= 1; if (!fault.lostReply) { if (fault.kind === "network") throw new TypeError("network"); return { status: fault.status ?? 503 }; } }
    const reply = this.applyUpload(m, address, headers, body);
    if (fault?.lostReply) { if (fault.kind === "network") throw new TypeError("network"); return { status: fault.status ?? 503 }; }
    return reply;
  }
  private applyUpload(m: string, address: string, headers: Record<string, string>, body: Uint8Array | null): UploadReply {
    const sess = this.sessions.get(address.split("/").pop() ?? "");
    if (!sess || sess.done || sess.expiresAt <= this.nowMs()) return { status: 404, json: { error: { code: "itemNotFound" } } };
    const expiry = new Date(sess.expiresAt).toISOString();
    if (m === "DELETE") { this.sessions.delete(sess.id); return { status: 204 }; }
    if (m === "GET") return { status: 200, json: { expirationDateTime: expiry, nextExpectedRanges: [sess.total === null ? `${sess.next}-` : `${sess.next}-${sess.total - 1}`] } };
    if (m !== "PUT" || !body) return { status: 400 };
    const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers["Content-Range"] ?? headers["content-range"] ?? "");
    if (!cr) return { status: 400, json: { error: { code: "invalidRange" } } };
    const [start, end, total] = [Number(cr[1]), Number(cr[2]), Number(cr[3])];
    const len = body.length;
    if (end - start + 1 !== len || end >= total) return { status: 400, json: { error: { code: "invalidRange" } } };
    if (sess.total !== null && sess.total !== total) return { status: 400, json: { error: { code: "invalidRange" } } };
    if (start !== sess.next) return { status: 416, json: { error: { code: "invalidRange" } } };   // contiguous ranges only
    const final = end + 1 === total;
    if (len > MAX_SLICE || (!final && len % SLICE_UNIT !== 0)) return { status: 400, json: { error: { code: "invalidRange", message: "slice size" } } };
    sess.total = total; sess.chunks.push(body.slice()); sess.next = end + 1; this.directUploadBytes += len;
    if (!final) return { status: 202, json: { expirationDateTime: expiry, nextExpectedRanges: [`${sess.next}-${total - 1}`] } };
    if ([...this.items.values()].some((x) => x.item.parentId === sess.parentId && x.item.name === sess.name)) { sess.done = true; return { status: 409, json: { error: { code: "nameAlreadyExists" } } }; }   // conflict FAIL, decided when the last slice lands
    const all = new Uint8Array(total); let at = 0; for (const c of sess.chunks) { all.set(c, at); at += c.length; }
    const it = this.put(sess.parentId, sess.name, all); sess.done = true; sess.chunks = [];
    return { status: 201, json: { id: it.id, name: it.name, size: it.size, eTag: it.etag, cTag: it.contentTag } };
  }
  // ---- temporary download addresses ----
  async downloadAddress(itemId: string, versionId?: string): Promise<DownloadAddress> {
    this.count("downloadAddress"); this.maybeFail("downloadAddress", () => undefined);
    const s = this.items.get(itemId); if (!s || s.item.isFolder) throw new CloudError("not_found", "item");
    const vid = versionId ?? s.item.versionId!;
    if (!s.versions.some((x) => x.v.id === vid)) throw new CloudError("not_found", "version");
    const token = this.token("dl"); const expiresAt = this.nowMs() + 5 * 60 * 1000;
    this.downloads.set(token, { itemId, versionId: vid, expiresAt });
    return { address: `https://fake-download.sharepoint.com/dl/${token}`, expiresAt: new Date(expiresAt).toISOString() };
  }
  /** What the pre-authenticated address would answer to the BROWSER (counted as direct, not relayed). */
  handleDownloadRequest(address: string): { status: number; bytes?: Uint8Array } {
    this.count("download.GET");
    const d = this.downloads.get(address.split("/").pop() ?? "");
    if (!d || d.expiresAt <= this.nowMs()) return { status: 404 };
    const v = this.items.get(d.itemId)?.versions.find((x) => x.v.id === d.versionId);
    if (!v) return { status: 404 };
    this.directDownloadBytes += v.bytes.length;
    return { status: 200, bytes: v.bytes };
  }
  /** Test hooks: run a function in the middle of an issuance (after the request arrived, before the answer is built) = an edit DURING issuance; or answer without an address (the service gave none with the metadata). */
  duringIssue: ((itemId: string) => void) | null = null;
  omitAddressWithMetadata = false;
  async issueBoundAddress(itemId: string, versionId: string): Promise<BoundAddress> {
    this.count("issueBoundAddress"); this.maybeFail("issueBoundAddress", () => undefined);
    this.duringIssue?.(itemId);
    const s = this.items.get(itemId); if (!s || s.item.isFolder || s.item.isShortcut) throw new CloudError("not_found", "item");
    if (this.omitAddressWithMetadata) throw new CloudError("unavailable", "no address with the metadata");
    if (!s.versions.some((x) => x.v.id === versionId)) throw new CloudError("not_found", "version");
    const token = this.token("dl"); const expiresAt = this.nowMs() + 5 * 60 * 1000;
    this.downloads.set(token, { itemId, versionId, expiresAt });
    return { address: `https://fake-download.sharepoint.com/dl/${token}`, expiresAt: new Date(expiresAt).toISOString(), item: { ...s.item } };
  }
  // ---- permissions as the app is shown them ----
  setPermissions(itemId: string, view: Partial<PermissionsView>) { this.permissions.set(itemId, { readable: true, complete: true, entries: [], ...view }); }
  /** Test helper: remove an item's OWN permission view so it inherits from the nearest ancestor again. */
  clearPermissions(itemId: string) { this.permissions.delete(itemId); }
  async permissionsView(itemId: string): Promise<PermissionsView> {
    this.count("permissionsView"); this.maybeFail("permissionsView", () => undefined);
    let cur = this.items.get(itemId)?.item; let hops = 0;
    while (cur && hops++ < 12) { const v = this.permissions.get(cur.id); if (v) return { ...v, entries: v.entries.map((e) => ({ ...e, roles: [...e.roles] })) }; cur = cur.parentId ? this.items.get(cur.parentId)?.item : undefined; }
    return { readable: true, complete: true, entries: [] };
  }
  /** Corrupt a stored version's bytes without changing its size (proves the byte comparison, not the metadata, decides). */
  corrupt(itemId: string, versionId: string) { const v = this.items.get(itemId)!.versions.find((x) => x.v.id === versionId)!; v.bytes = new Uint8Array(v.bytes.map((b) => b ^ 0xff)); }
}
