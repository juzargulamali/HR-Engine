import { describe, expect, it } from "vitest";
import { readM365Config } from "./config";
import { FakeDrive } from "./fake";
import { createGraphAdapter } from "./graph";
import { assessProtectedPermissions } from "./protected";
import { CloudError } from "./types";

// SIMULATED: stubbed fetch / in-memory drive. No Microsoft service is contacted; every endpoint behaviour is UNVERIFIED until the owner's live test.
type Call = { method: string; url: string; auth: string | undefined; body: string | undefined; redirect: string | undefined };
const mk = (script: (c: Call, i: number) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { const c = { method: init.method ?? "GET", url, auth: (init.headers as Record<string, string>).Authorization, body: init.body as string | undefined, redirect: init.redirect }; calls.push(c); return script(c, calls.length - 1); }) as unknown as typeof fetch;
  return { calls, adapter: createGraphAdapter({ driveId: "drive-1", getToken: async () => "SECRET-TOKEN", fetchImpl }) };
};
const json = (o: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers });
const UPLOAD = "https://contoso.sharepoint.com/upload/SECRET-UPLOAD-ADDR";
const noSecrets = (e: unknown) => { const m = `${(e as Error).message} ${(e as Error).stack ?? ""}`; expect(m).not.toMatch(/SECRET/); };

describe("graph createUploadSession", () => {
  it("POSTs the documented shape with conflictBehavior fail and returns the address and expiry", async () => {
    const { calls, adapter } = mk(() => json({ uploadUrl: UPLOAD, expirationDateTime: "2027-03-02T00:00:00Z" }));
    const s = await adapter.createUploadSession("PARENT", "Brief v2.pdf");
    expect(s).toEqual({ address: UPLOAD, expiresAt: "2027-03-02T00:00:00Z" });
    expect(calls[0]).toMatchObject({ method: "POST", auth: "Bearer SECRET-TOKEN" });
    expect(calls[0]!.url).toBe("https://graph.microsoft.com/v1.0/drives/drive-1/items/PARENT:/Brief%20v2.pdf:/createUploadSession");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ item: { "@microsoft.graph.conflictBehavior": "fail", name: "Brief v2.pdf" } });
  });
  it("maps a name conflict, throttling, outage, a missing folder, and refuses an address that is not Microsoft", async () => {
    await expect(mk(() => json({}, 409)).adapter.createUploadSession("P", "a.pdf")).rejects.toMatchObject({ kind: "conflict" });
    await expect(mk(() => json({}, 404)).adapter.createUploadSession("P", "a.pdf")).rejects.toMatchObject({ kind: "not_found" });
    for (const status of [429, 503]) await expect(mk(() => json({}, status)).adapter.createUploadSession("P", "a.pdf")).rejects.toMatchObject({ kind: "throttled" });
    await expect(mk(() => json({}, 500)).adapter.createUploadSession("P", "a.pdf")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(mk(() => json({ uploadUrl: "https://evil.example/u" })).adapter.createUploadSession("P", "a.pdf")).rejects.toThrow(/does not point at Microsoft/);
    await expect(mk(() => json({})).adapter.createUploadSession("P", "a.pdf")).rejects.toMatchObject({ kind: "unavailable" });
  });
  it("no secret appears in any thrown message", async () => {
    for (const r of [json({ uploadUrl: "https://evil.example/SECRET-UPLOAD-ADDR" }), new Response("SECRET-TOKEN", { status: 500 }), new Response("SECRET-TOKEN", { status: 403 })]) {
      const e = await mk(() => r.clone()).adapter.createUploadSession("P", "a.pdf").catch((x) => x); expect(e).toBeInstanceOf(Error); noSecrets(e);
    }
  });
});

describe("graph downloadAddress", () => {
  it("asks for the content without following the redirect and returns the Location after the host check", async () => {
    const { calls, adapter } = mk(() => new Response(null, { status: 302, headers: { Location: "https://contoso.sharepoint.com/dl/SECRET-DL" } }));
    expect(await adapter.downloadAddress("I1")).toEqual({ address: "https://contoso.sharepoint.com/dl/SECRET-DL", expiresAt: null });
    expect(calls).toHaveLength(1); expect(calls[0]!.url).toBe("https://graph.microsoft.com/v1.0/drives/drive-1/items/I1/content"); expect(calls[0]!.redirect).toBe("manual");
    await adapter.downloadAddress("I1", "current:abc"); expect(calls[1]!.url).toMatch(/items\/I1\/content$/);
    await adapter.downloadAddress("I1", "2.0"); expect(calls[2]!.url).toMatch(/items\/I1\/versions\/2\.0\/content$/);
  });
  it("refuses a non-Microsoft Location, a missing Location, a body answer, and maps 404/403/429", async () => {
    await expect(mk(() => new Response(null, { status: 302, headers: { Location: "https://evil.example/SECRET-DL" } })).adapter.downloadAddress("I")).rejects.toThrow(/does not point at Microsoft/);
    await expect(mk(() => new Response(null, { status: 302 })).adapter.downloadAddress("I")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(mk(() => new Response("bytes", { status: 200 })).adapter.downloadAddress("I")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(mk(() => new Response("", { status: 404 })).adapter.downloadAddress("I")).rejects.toMatchObject({ kind: "not_found" });
    await expect(mk(() => new Response("", { status: 403 })).adapter.downloadAddress("I")).rejects.toMatchObject({ kind: "forbidden" });
    await expect(mk(() => new Response("", { status: 429 })).adapter.downloadAddress("I")).rejects.toMatchObject({ kind: "throttled" });
    const e = await mk(() => new Response(null, { status: 302, headers: { Location: "https://evil.example/SECRET-DL" } })).adapter.downloadAddress("I").catch((x) => x); noSecrets(e);
  });
});

describe("graph permissionsView", () => {
  const app = { grantedToV2: { application: { id: "app" } }, roles: ["write"] };
  it("a worked listing is readable but NEVER complete; entries are mapped by kind", async () => {
    const { adapter } = mk(() => json({ value: [app, { grantedToV2: { user: { id: "u1" } }, roles: ["owner"], inheritedFrom: { id: "PROOT" } }, { grantedToV2: { group: { id: "g1" } }, roles: ["read"] }, { grantedToV2: { siteGroup: { id: "sg" } }, roles: ["read"] }, { link: { type: "view" }, roles: ["read"] }, { roles: ["read"] }] }));
    const v = await adapter.permissionsView("F");
    expect(v.readable).toBe(true); expect(v.complete).toBe(false);
    expect(v.entries).toEqual([
      { kind: "application", id: "app", roles: ["write"], source: "v2" }, { kind: "user", id: "u1", roles: ["owner"], inheritedFromId: "PROOT", source: "v2" }, { kind: "group", id: "g1", roles: ["read"], source: "v2" },
      { kind: "siteGroup", id: "sg", roles: ["read"], source: "v2" }, { kind: "link", roles: ["read"], source: "v2", linkType: "view" }, { kind: "unknown", roles: ["read"], source: "v2" }]);
  });
  it("an empty successful list is readable with no entries (not unreadable)", async () => {
    expect(await mk(() => json({ value: [] })).adapter.permissionsView("F")).toEqual({ readable: true, complete: false, entries: [] });
  });
  it("a failed request, a refusal, throttling, a network error, an unreadable body and an endless listing are all unreadable", async () => {
    const un = { readable: false, complete: false, entries: [] };
    for (const status of [403, 404, 429, 500, 503]) expect(await mk(() => json({}, status)).adapter.permissionsView("F")).toEqual(un);
    expect(await mk(() => new Response("not json", { status: 200 })).adapter.permissionsView("F")).toEqual(un);
    expect(await mk(() => json({ nope: 1 })).adapter.permissionsView("F")).toEqual(un);
    const down = createGraphAdapter({ driveId: "d", getToken: async () => "t", fetchImpl: (async () => { throw new TypeError("network"); }) as unknown as typeof fetch });
    expect(await down.permissionsView("F")).toEqual(un);
    expect(await mk(() => json({ value: [app], "@odata.nextLink": "https://graph.microsoft.com/v1.0/next" })).adapter.permissionsView("F")).toEqual(un);
    expect(await mk(() => json({ value: [app], "@odata.nextLink": "https://evil.example/n" })).adapter.permissionsView("F")).toEqual(un);
  });
  it("pages are followed and combined", async () => {
    const { adapter } = mk((c) => c.url.includes("p2") ? json({ value: [{ grantedToV2: { user: { id: "u" } }, roles: ["read"] }] }) : json({ value: [app], "@odata.nextLink": "https://graph.microsoft.com/v1.0/x?p2" }));
    expect((await adapter.permissionsView("F")).entries.map((e) => e.kind)).toEqual(["application", "user"]);
  });
  it("feeds assessProtectedPermissions: a clean live listing is incomplete, never proof; provesProtection stays false", async () => {
    const { adapter } = mk(() => json({ value: [app, { grantedToV2: { user: { id: "own1" } }, roles: ["owner"] }] }));
    const a = assessProtectedPermissions(await adapter.permissionsView("F"), { ownerIds: ["own1"], appId: "app", protectedRootId: "PROOT" });
    expect(a.state).toBe("visible_ok_incomplete"); expect(adapter.provesProtection).toBe(false);
  });
});

describe("graph item fields and copy", () => {
  it("selects createdDateTime and reads quickXorHash only (never sha256Hash)", async () => {
    const { calls, adapter } = mk(() => json({ id: "i", name: "a.mp4", file: { hashes: { quickXorHash: "QX==", sha256Hash: "SHA" } }, cTag: "c", createdDateTime: "2027-03-01T00:00:00Z", parentReference: { id: "p", driveId: "drive-1" }, size: 3 }));
    const it = (await adapter.getItem("i"))!;
    expect(calls[0]!.url).toContain("createdDateTime"); expect(calls[0]!.url).not.toMatch(/sha256/i);
    expect(it).toMatchObject({ createdAt: "2027-03-01T00:00:00Z", quickXorHash: "QX==" }); expect(JSON.stringify(it)).not.toContain("SHA");
    const bare = (await mk(() => json({ id: "i", name: "a", file: {}, cTag: "c", parentReference: { id: "p" } })).adapter.getItem("i"))!;
    expect(bare.quickXorHash).toBeNull(); expect(bare.createdAt).toBeNull();
  });
  it("startCopy uses conflictBehavior fail with the destination folder and name; a 409 is a conflict; throttling is retryable", async () => {
    const item = json({ id: "i1", name: "a.mp4", file: {}, cTag: "c1", parentReference: { id: "p", driveId: "drive-1" }, size: 3 });
    const { calls, adapter } = mk((c) => c.method === "GET" ? item.clone() : new Response("", { status: 202, headers: { Location: "https://contoso.sharepoint.com/monitor/SECRET-MON" } }));
    await adapter.startCopy("i1", "current:c1", "DEST", "S-1_v1.mp4");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("https://graph.microsoft.com/v1.0/drives/drive-1/items/i1/copy?@microsoft.graph.conflictBehavior=fail");
    expect(JSON.parse(post.body!)).toEqual({ parentReference: { driveId: "drive-1", id: "DEST" }, name: "S-1_v1.mp4" });
    const c409 = mk((c) => c.method === "GET" ? item.clone() : new Response("", { status: 409 }));
    await expect(c409.adapter.startCopy("i1", "current:c1", "DEST", "n.mp4")).rejects.toMatchObject({ kind: "conflict" });
    const t = mk((c) => c.method === "GET" ? item.clone() : new Response("", { status: 503 }));
    await expect(t.adapter.startCopy("i1", "current:c1", "DEST", "n.mp4")).rejects.toMatchObject({ kind: "throttled" });
    const e = await mk((c) => c.method === "GET" ? item.clone() : new Response("", { status: 202, headers: { Location: "https://evil.example/SECRET-MON" } })).adapter.startCopy("i1", "current:c1", "D", "n.mp4").catch((x) => x); noSecrets(e);
  });
});

describe("FakeDrive new behaviour", () => {
  const bytes = (n: number) => new Uint8Array(n).map((_, i) => i & 255);
  it("copy with conflict fail refuses an existing name; destination folder is honoured", async () => {
    const d = new FakeDrive(); const src = d.put(d.rootId, "a.mp4", bytes(10)); const dest = await d.ensureFolder(d.protectedRootId, "claim-1");
    await d.startCopy(src.id, src.versionId!, dest.id, "S_v1.mp4");
    await expect(d.startCopy(src.id, src.versionId!, dest.id, "S_v1.mp4")).rejects.toMatchObject({ kind: "conflict" });
    expect((await d.listChildren(dest.id, null)).items.map((i) => i.name)).toEqual(["S_v1.mp4"]);
  });
  it("asynchronous completion: the copy appears only on completion and the monitor result id equals the new item id", async () => {
    const d = new FakeDrive(); d.copyMaterialisesAtCompletion = true; d.copyPollsUntilDone = 2;
    const src = d.put(d.rootId, "a.mp4", bytes(10)); const dest = await d.ensureFolder(d.protectedRootId, "c");
    const h = await d.startCopy(src.id, src.versionId!, dest.id, "n.mp4");
    expect((await d.listChildren(dest.id, null)).items).toHaveLength(0);
    expect(await d.getCopyStatus(h)).toEqual({ state: "pending" }); expect(await d.getCopyStatus(h)).toEqual({ state: "pending" });
    const done = await d.getCopyStatus(h);
    expect(done.state).toBe("completed");
    const kids = (await d.listChildren(dest.id, null)).items; expect(kids).toHaveLength(1); expect(done.resultItemId).toBe(kids[0]!.id);
    expect(kids[0]!.createdAt).toBeTruthy(); expect(kids[0]!.size).toBe(10);
  });
  it("source edited during copying: the copy holds the accepted content; abandoned and late copies are controllable; a taken name fails the copy", async () => {
    const d = new FakeDrive(); d.copyMaterialisesAtCompletion = true; d.copyPollsUntilDone = 99;
    const src = d.put(d.rootId, "a.mp4", bytes(10)); const dest = await d.ensureFolder(d.protectedRootId, "c");
    const h = await d.startCopy(src.id, src.versionId!, dest.id, "n.mp4");
    d.edit(src.id, bytes(20));
    expect(await d.getCopyStatus(h)).toEqual({ state: "pending" });                          // abandoned: never completes by itself
    d.settleCopies();                                                                          // a late copy lands
    expect((await d.listChildren(dest.id, null)).items[0]!.size).toBe(10);
    const h2 = await d.startCopy(src.id, (await d.getItem(src.id))!.versionId!, dest.id, "m.mp4");
    d.put(dest.id, "m.mp4", bytes(1)); d.copyPollsUntilDone = 0;
    expect(await d.getCopyStatus(h2)).toEqual({ state: "failed" });
  });
  it("a lost reply to startCopy still creates the copy (default mode)", async () => {
    const d = new FakeDrive(); const src = d.put(d.rootId, "a.mp4", bytes(5)); const dest = await d.ensureFolder(d.protectedRootId, "c");
    d.failNext({ op: "startCopy", kind: "timeout", times: 1, lostSuccess: true });
    await expect(d.startCopy(src.id, src.versionId!, dest.id, "n.mp4")).rejects.toBeInstanceOf(CloudError);
    expect((await d.listChildren(dest.id, null)).items.map((i) => i.name)).toEqual(["n.mp4"]);
  });
  it("downloadAddress serves bytes to the browser without counting as a server relay; expiry and unknown items are refused", async () => {
    const d = new FakeDrive(); const it = d.put(d.rootId, "a.mp4", bytes(100));
    const a = await d.downloadAddress(it.id);
    const r = d.handleDownloadRequest(a.address);
    expect(r.status).toBe(200); expect(r.bytes!.length).toBe(100);
    expect(d.directDownloadBytes).toBe(100); expect(d.bytesRelayedThroughServer).toBe(0);
    let t = Date.now(); d.nowMs = () => t; const b = await d.downloadAddress(it.id); t += 6 * 60 * 1000;
    expect(d.handleDownloadRequest(b.address).status).toBe(404);
    await expect(d.downloadAddress("nope")).rejects.toMatchObject({ kind: "not_found" });
    await expect(d.downloadAddress(it.id, "nope")).rejects.toMatchObject({ kind: "not_found" });
  });
  it("readVersion counts as a server relay, the new paths do not", async () => {
    const d = new FakeDrive(); const it = d.put(d.rootId, "a.mp4", bytes(100));
    await d.createUploadSession(d.rootId, "x.mp4"); await d.downloadAddress(it.id); await d.permissionsView(it.id);
    expect(d.bytesRelayedThroughServer).toBe(0);
    await d.readVersion(it.id, it.versionId!, 1000); expect(d.bytesRelayedThroughServer).toBe(100);
  });
  it("upload slice rules: contiguous ranges, 320 KiB multiples except the last, expected ranges, expiry, cancel", async () => {
    const d = new FakeDrive(); const s = await d.createUploadSession(d.rootId, "f.mp4"); const U = 320 * 1024; const total = U * 2 + 5;
    const put = (a: number, b: number, len = b - a + 1) => d.handleUploadRequest("PUT", s.address, { "Content-Range": `bytes ${a}-${b}/${total}` }, new Uint8Array(len));
    expect((await put(0, 99)).status).toBe(400);                                              // not a multiple and not final
    expect((await put(U, U * 2 - 1)).status).toBe(416);                                       // gap
    expect((await put(0, U - 1)).status).toBe(202);
    expect((await d.handleUploadRequest("GET", s.address, {}, null)).json).toEqual(expect.objectContaining({ nextExpectedRanges: [`${U}-${total - 1}`] }));
    expect((await put(0, U - 1)).status).toBe(416);                                           // overlap / repeat
    expect((await put(U, U * 2 - 1)).status).toBe(202);
    expect((await put(U * 2, total - 1)).status).toBe(201);
    expect((await d.handleUploadRequest("GET", s.address, {}, null)).status).toBe(404);       // a finished session is gone
    const s2 = await d.createUploadSession(d.rootId, "g.mp4"); expect(d.activeUploadSessions).toBe(1);
    expect((await d.handleUploadRequest("DELETE", s2.address, {}, null)).status).toBe(204); expect(d.activeUploadSessions).toBe(0);
    const s3 = await d.createUploadSession(d.rootId, "h.mp4"); let t = Date.now(); d.nowMs = () => t; const s4 = await d.createUploadSession(d.rootId, "i.mp4"); t += 2 * 60 * 60 * 1000;
    expect((await d.handleUploadRequest("GET", s4.address, {}, null)).status).toBe(404); void s3;
  });
  it("permissionsView is settable (readable, complete, entries) and inherited down the tree", async () => {
    const d = new FakeDrive(); const f = await d.ensureFolder(d.protectedRootId, "p");
    expect(await d.permissionsView(f.id)).toEqual({ readable: true, complete: true, entries: [] });
    d.setPermissions(d.protectedRootId, { complete: false, entries: [{ kind: "user", id: "o", roles: ["owner"] }] });
    expect(await d.permissionsView(f.id)).toMatchObject({ readable: true, complete: false, entries: [{ id: "o" }] });
    d.setPermissions(f.id, { readable: false }); expect((await d.permissionsView(f.id)).readable).toBe(false);
  });
  it("reports hashes only when asked, and never fabricates one otherwise", () => {
    const d = new FakeDrive(); expect(d.put(d.rootId, "a.mp4", bytes(3)).quickXorHash).toBeNull();
    d.reportHashes = true; expect(d.put(d.rootId, "b.mp4", bytes(3)).quickXorHash).toMatch(/^fakeqx-3-/);
  });
});

describe("config: owner ids and diagnostic", () => {
  const full = { M365_FILES_ENABLED: "1", M365_TENANT_ID: "t", M365_SITE_ID: "s", M365_DRIVE_ID: "d", M365_CLIENT_ID: "c", VERCEL_ENV: "production" };
  it("reads a comma list of owner ids, trimmed, empty by default", () => {
    expect(readM365Config(full)).toMatchObject({ enabled: true, protectedOwnerIds: [], diagnostic: false });
    expect(readM365Config({ ...full, M365_PROTECTED_OWNER_IDS: " a , b,,c " })).toMatchObject({ protectedOwnerIds: ["a", "b", "c"] });
  });
  it("diagnostic is on only when M365_DIAGNOSTIC is exactly 1 AND VERCEL_ENV is production", () => {
    expect(readM365Config({ ...full, M365_DIAGNOSTIC: "1" })).toMatchObject({ diagnostic: true });
    for (const v of ["0", "true", "", "yes"]) expect(readM365Config({ ...full, M365_DIAGNOSTIC: v })).toMatchObject({ diagnostic: false });
    expect(readM365Config({ ...full, VERCEL_ENV: "preview", M365_FILES_ENABLED_NONPROD: "1", M365_DIAGNOSTIC: "1" })).toMatchObject({ enabled: true, diagnostic: false });
    expect(readM365Config({ ...full, VERCEL_ENV: "development", M365_FILES_ENABLED_NONPROD: "1", M365_DIAGNOSTIC: "1" })).toMatchObject({ diagnostic: false });
  });
});

describe("stand-in drive on the wall clock (local browser proof)", () => {
  it("useWallClock reports creation times at the real now (the default fixed 2027 date would be refused as 'created in the future')", async () => {
    const d = new FakeDrive("drive-x");
    const dflt = d.put("root", "a.pdf", new Uint8Array([1]));
    expect(Date.parse(dflt.createdAt!)).toBeGreaterThan(Date.now() + 24 * 3600 * 1000 * 30);   // default: a fixed date well after now
    d.useWallClock();
    const before = Date.now();
    for (let i = 0; i < 200; i++) d.put("root", `f${i}.pdf`, new Uint8Array([i]));            // many items: the per-item second offset must not drift the times into the future
    const last = d.put("root", "last.pdf", new Uint8Array([9]));
    const t = Date.parse(last.createdAt!);
    expect(t).toBeGreaterThanOrEqual(before - 1000); expect(t).toBeLessThanOrEqual(Date.now() + 1000);
  });
});
