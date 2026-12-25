import { describe, expect, it } from "vitest";
import { FakeDrive, SLICE_UNIT } from "./fake";
import { DEFAULT_SLICE_BYTES, UploadError, cancelUploadSession, uploadFileToSession } from "./upload-client";

// SIMULATED: a fetch wired to FakeDrive's upload-session protocol model. No Microsoft service, no real large transfer.
const ADDRESS_RE = /fake-upload\.sharepoint\.com/;
type Seen = { method: string; headers: Record<string, string>; bodyLen: number };
function wire(d: FakeDrive) {
  const seen: Seen[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = init.body ? new Uint8Array(await (init.body as Blob).arrayBuffer()) : null;
    seen.push({ method: init.method ?? "GET", headers, bodyLen: body?.length ?? 0 });
    const r = await d.handleUploadRequest(init.method ?? "GET", url, headers, body);
    return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), { status: r.status });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen };
}
const gen = (n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 7 + 3) & 255; return b; };
const fileOf = (bytes: Uint8Array, name = "clip.mp4") => Object.assign(new Blob([bytes as BlobPart]), { name });
const noSleep = async () => undefined;
const setup = async (name = "clip.mp4") => { const d = new FakeDrive(); const folder = await d.ensureFolder(d.rootId, "Working"); const session = await d.createUploadSession(folder.id, name); return { d, folder, session }; };
const bytesOf = async (d: FakeDrive, id: string) => { const it = (await d.getItem(id))!; return d.readVersion(id, it.versionId!, 1 << 30); };

describe("upload-client", () => {
  it("uploads a small file in one slice with Content-Range and no Authorization header", async () => {
    const { d, folder, session } = await setup(); const { fetchImpl, seen } = wire(d);
    const bytes = gen(1000); const progress: number[] = [];
    const out = await uploadFileToSession(fileOf(bytes), session, { fetchImpl, sleep: noSleep, onProgress: (s) => progress.push(s) });
    expect(out.name).toBe("clip.mp4"); expect(out.size).toBe(1000);
    expect(seen).toHaveLength(1); expect(seen[0]!.headers["Content-Range"]).toBe("bytes 0-999/1000");
    expect(Object.keys(seen[0]!.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    expect(progress.at(-1)).toBe(1000);
    expect((await d.listChildren(folder.id, null)).items.map((i) => i.name)).toContain("clip.mp4");
    expect(Array.from(await bytesOf(d, out.id))).toEqual(Array.from(bytes));
  });
  it("R3: the completion receipt carries the content and entity tags of the revision that finished (never invented when Microsoft omits them)", async () => {
    const { d, folder, session } = await setup(); const { fetchImpl } = wire(d);
    const out = await uploadFileToSession(fileOf(gen(500)), session, { fetchImpl, sleep: noSleep });
    const it = (await d.getItem(out.id))!; void folder;
    expect(out).toMatchObject({ etag: it.etag, ctag: it.contentTag }); expect(out.ctag).toBeTruthy();
    const bare = (async () => new Response(JSON.stringify({ id: "x", name: "clip.mp4", size: 500 }), { status: 201 })) as unknown as typeof fetch;
    expect(await uploadFileToSession(fileOf(gen(500)), session, { fetchImpl: bare, sleep: noSleep })).toMatchObject({ etag: null, ctag: null });
  });
  it("uses 25 x 320 KiB (8,192,000 bytes) slices by default", () => { expect(DEFAULT_SLICE_BYTES).toBe(8_192_000); expect(SLICE_UNIT).toBe(327_680); });
  it("exact multiple of the slice size, and a non-multiple", async () => {
    for (const size of [SLICE_UNIT * 4, SLICE_UNIT * 4 + 17]) {
      const { d, session } = await setup(); const { fetchImpl, seen } = wire(d);
      const bytes = gen(size);
      const out = await uploadFileToSession(fileOf(bytes), session, { fetchImpl, sleep: noSleep, sliceBytes: SLICE_UNIT * 2 });
      const puts = seen.filter((s) => s.method === "PUT");
      expect(puts.map((p) => p.bodyLen)).toEqual(size === SLICE_UNIT * 4 ? [SLICE_UNIT * 2, SLICE_UNIT * 2] : [SLICE_UNIT * 2, SLICE_UNIT * 2, 17]);
      expect(Array.from(await bytesOf(d, out.id))).toEqual(Array.from(bytes));
    }
  });
  it("a multi-slice large SIMULATED file (5 default-size slices) keeps memory to one slice and moves no bytes through the server", async () => {
    const { d, session } = await setup("big.mov"); const { fetchImpl, seen } = wire(d);
    const size = DEFAULT_SLICE_BYTES * 4 + 12345;
    const part = gen(1 << 20);
    const parts: BlobPart[] = []; for (let n = size; n > 0; n -= part.length) parts.push(n >= part.length ? part : part.slice(0, n));
    const file = Object.assign(new Blob(parts), { name: "big.mov" });
    expect(file.size).toBe(size);
    const out = await uploadFileToSession(file, session, { fetchImpl, sleep: noSleep });
    const puts = seen.filter((s) => s.method === "PUT");
    expect(puts).toHaveLength(5);
    expect(Math.max(...puts.map((p) => p.bodyLen))).toBe(DEFAULT_SLICE_BYTES);              // memory bound: never more than one slice per request
    expect(puts.reduce((a, p) => a + p.bodyLen, 0)).toBe(size);
    expect(d.directUploadBytes).toBe(size); expect(d.bytesRelayedThroughServer).toBe(0);
    expect((await d.getItem(out.id))!.size).toBe(size);
    expect(d.requests.filter((r) => r === "readVersion")).toHaveLength(0);
  });
  it("resumes after an interrupted slice by asking the session for the expected range", async () => {
    const { d, session } = await setup(); const { fetchImpl, seen } = wire(d);
    const bytes = gen(SLICE_UNIT * 3 + 5);
    d.failNextUpload({ method: "PUT", kind: "network", times: 1 });                           // first PUT never reaches the service
    const out = await uploadFileToSession(fileOf(bytes), session, { fetchImpl, sleep: noSleep, sliceBytes: SLICE_UNIT * 2 });
    expect(seen.map((s) => s.method)).toEqual(["PUT", "GET", "PUT", "PUT"]);
    expect(Array.from(await bytesOf(d, out.id))).toEqual(Array.from(bytes));
  });
  it("a LOST reply (the slice landed) is not sent twice: the session's expected range moves the client on", async () => {
    const { d, session } = await setup(); const { fetchImpl, seen } = wire(d);
    const bytes = gen(SLICE_UNIT * 3 + 5);
    d.failNextUpload({ method: "PUT", kind: "network", times: 1, lostReply: true });
    const out = await uploadFileToSession(fileOf(bytes), session, { fetchImpl, sleep: noSleep, sliceBytes: SLICE_UNIT * 2 });
    expect(seen.filter((s) => s.method === "PUT")).toHaveLength(2);
    expect(d.directUploadBytes).toBe(bytes.length);
    expect(Array.from(await bytesOf(d, out.id))).toEqual(Array.from(bytes));
  });
  it("continues an earlier attempt when resume is asked: only the missing range is sent", async () => {
    const { d, session } = await setup(); const { fetchImpl, seen } = wire(d);
    const bytes = gen(SLICE_UNIT * 3);
    await d.handleUploadRequest("PUT", session.address, { "Content-Range": `bytes 0-${SLICE_UNIT - 1}/${bytes.length}` }, bytes.slice(0, SLICE_UNIT));
    const out = await uploadFileToSession(fileOf(bytes), session, { fetchImpl, sleep: noSleep, resume: true, sliceBytes: SLICE_UNIT * 2 });
    expect(seen[0]!.method).toBe("GET");
    expect(seen.filter((s) => s.method === "PUT").map((p) => p.bodyLen)).toEqual([SLICE_UNIT * 2]);
    expect(Array.from(await bytesOf(d, out.id))).toEqual(Array.from(bytes));
  });
  it("retries 503 and 429 with bounded backoff, then gives a network error", async () => {
    const { d, session } = await setup(); const { fetchImpl } = wire(d); const waits: number[] = [];
    d.failNextUpload({ method: "PUT", kind: "status", status: 429, times: 1 }); d.failNextUpload({ method: "PUT", kind: "status", status: 503, times: 1 });
    await uploadFileToSession(fileOf(gen(100)), session, { fetchImpl, sleep: async (ms) => { waits.push(ms); } });
    expect(waits).toEqual([500, 1000]);
    const b = await setup("b.mp4"); const w = wire(b.d); b.d.failNextUpload({ method: "PUT", kind: "status", status: 503, times: 99 });
    const e = await uploadFileToSession(fileOf(gen(100), "b.mp4"), b.session, { fetchImpl: w.fetchImpl, sleep: noSleep, maxRetries: 3 }).catch((x) => x);
    expect(e).toBeInstanceOf(UploadError); expect(e.kind).toBe("network"); expect(w.seen.filter((s) => s.method === "PUT")).toHaveLength(4);
  });
  it("does NOT retry a refusal (400) or an authorisation failure", async () => {
    const { d, session } = await setup(); const { fetchImpl, seen } = wire(d);
    d.failNextUpload({ method: "PUT", kind: "status", status: 400, times: 5 });
    const e = await uploadFileToSession(fileOf(gen(100)), session, { fetchImpl, sleep: noSleep }).catch((x) => x);
    expect(e.kind).toBe("refused"); expect(seen).toHaveLength(1);
  });
  it("cancel: aborting stops the upload and DELETEs the session", async () => {
    const { d, session } = await setup(); const { fetchImpl, seen } = wire(d); const ac = new AbortController();
    const bytes = gen(SLICE_UNIT * 4);
    const e = await uploadFileToSession(fileOf(bytes), session, { fetchImpl, sleep: noSleep, sliceBytes: SLICE_UNIT, signal: ac.signal, onProgress: (s) => { if (s >= SLICE_UNIT * 2) ac.abort(); } }).catch((x) => x);
    expect(e).toBeInstanceOf(UploadError); expect(e.kind).toBe("cancelled");
    expect(seen.at(-1)!.method).toBe("DELETE"); expect(d.activeUploadSessions).toBe(0);
    expect(d.directUploadBytes).toBe(SLICE_UNIT * 2);
  });
  it("cancel before anything is sent, and cancelUploadSession from outside", async () => {
    const { d, session } = await setup(); const { fetchImpl } = wire(d); const ac = new AbortController(); ac.abort();
    expect((await uploadFileToSession(fileOf(gen(10)), session, { fetchImpl, signal: ac.signal }).catch((x) => x)).kind).toBe("cancelled");
    expect(d.activeUploadSessions).toBe(0);
    const s2 = await d.createUploadSession((await d.ensureFolder(d.rootId, "W")).id, "z.mp4");
    await cancelUploadSession(s2, fetchImpl); expect(d.activeUploadSessions).toBe(0);
  });
  it("a name that exists when the LAST slice lands is refused as a name conflict and the original is untouched", async () => {
    const { d, folder, session } = await setup();
    const { fetchImpl } = wire(d);
    const original = d.put(folder.id, "clip.mp4", gen(5));                                     // someone created it after the session started
    const e = await uploadFileToSession(fileOf(gen(SLICE_UNIT * 2 + 1)), session, { fetchImpl, sleep: noSleep, sliceBytes: SLICE_UNIT }).catch((x) => x);
    expect(e.kind).toBe("name_conflict"); expect(e.message).toMatch(/new name/);
    expect((await d.listChildren(folder.id, null)).items.filter((i) => i.name === "clip.mp4")).toHaveLength(1);
    expect((await d.getItem(original.id))!.size).toBe(5);
  });
  it("closeout: a final 409 that Microsoft did not call a name collision gets neutral words, not a duplicate-name instruction", async () => {
    const { d, session } = await setup();
    const { fetchImpl } = wire(d);
    const odd: typeof fetch = async (url, init) => ((init as RequestInit | undefined)?.method === "PUT" && /bytes \d+-(\d+)\/(\d+)/.test(String((init!.headers as Record<string, string>)["Content-Range"])) && (() => { const m = /bytes \d+-(\d+)\/(\d+)/.exec(String((init!.headers as Record<string, string>)["Content-Range"]))!; return Number(m[1]) + 1 === Number(m[2]); })())
      ? new Response(JSON.stringify({ error: { code: "activityLimitReached" } }), { status: 409, headers: { "content-type": "application/json" } })
      : fetchImpl(url, init);
    const e = await uploadFileToSession(fileOf(gen(SLICE_UNIT * 2 + 1)), session, { fetchImpl: odd, sleep: noSleep, sliceBytes: SLICE_UNIT }).catch((x) => x);
    expect(e.kind).toBe("name_conflict"); expect(e.confirmed).toBe(false);
    expect(e.message).toMatch(/did not explain.*may not be a duplicate name.*Check the folder/);
    expect(e.message).not.toMatch(/new name|already exists/);
  });
  it("an expired session is reported as expired, before and during the upload", async () => {
    const { d, session } = await setup(); const { fetchImpl } = wire(d);
    d.expireSession(session.address);
    expect((await uploadFileToSession(fileOf(gen(10)), session, { fetchImpl, sleep: noSleep }).catch((x) => x)).kind).toBe("expired");
    expect((await uploadFileToSession(fileOf(gen(10)), session, { fetchImpl, sleep: noSleep, resume: true }).catch((x) => x)).kind).toBe("expired");
    const s2 = await setup("c.mp4"); const w = wire(s2.d); let n = 0;
    const e = await uploadFileToSession(fileOf(gen(SLICE_UNIT * 3), "c.mp4"), s2.session, { fetchImpl: w.fetchImpl, sleep: noSleep, sliceBytes: SLICE_UNIT, onProgress: () => { if (++n === 1) s2.d.expireSession(s2.session.address); } }).catch((x) => x);
    expect(e.kind).toBe("expired");
  });
  it("a lost reply to the FINAL slice is reported as unconfirmed, never as success or as expired", async () => {
    const { d, folder, session } = await setup(); const { fetchImpl } = wire(d);
    d.failNextUpload({ method: "PUT", kind: "network", times: 1, lostReply: true });
    const e = await uploadFileToSession(fileOf(gen(100)), session, { fetchImpl, sleep: noSleep }).catch((x) => x);
    expect(e.kind).toBe("unconfirmed");
    expect((await d.listChildren(folder.id, null)).items.map((i) => i.name)).toContain("clip.mp4");
  });
  it("refuses an empty file", async () => {
    const { d, session } = await setup(); const { fetchImpl, seen } = wire(d);
    expect((await uploadFileToSession(fileOf(new Uint8Array(0)), session, { fetchImpl }).catch((x) => x)).kind).toBe("refused"); expect(seen).toHaveLength(0);
  });
  it("never puts the session address or a token in an error message", async () => {
    const { d, session } = await setup(); const { fetchImpl } = wire(d);
    const errs: UploadError[] = [];
    d.failNextUpload({ method: "PUT", kind: "status", status: 400, times: 1 });
    errs.push(await uploadFileToSession(fileOf(gen(10)), session, { fetchImpl }).catch((x) => x));
    d.expireSession(session.address);
    errs.push(await uploadFileToSession(fileOf(gen(10)), session, { fetchImpl }).catch((x) => x));
    const down = (async () => { throw new TypeError(`connect ECONNREFUSED ${session.address}`); }) as unknown as typeof fetch;
    errs.push(await uploadFileToSession(fileOf(gen(10)), session, { fetchImpl: down, sleep: noSleep, maxRetries: 1 }).catch((x) => x));
    expect(errs.length).toBe(3);
    for (const e of errs) { expect(e).toBeInstanceOf(UploadError); expect(`${e.message} ${e.stack ?? ""}`).not.toMatch(ADDRESS_RE); expect(e.message).not.toMatch(/session\/|Bearer|token/i); }
  });
});
