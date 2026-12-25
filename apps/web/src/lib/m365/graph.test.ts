import { describe, expect, it } from "vitest";
import { createGraphAdapter, isAllowedMicrosoftAddress } from "./graph";
import { CloudError } from "./types";

// Contract test of the REAL adapter against a stubbed fetch. SIMULATED: no Microsoft service is contacted, so endpoint behaviour stays UNVERIFIED until the owner's pilot.
type Call = { method: string; url: string; auth: string | undefined };
const mk = (script: (c: Call, i: number) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { const c = { method: init.method ?? "GET", url, auth: (init.headers as Record<string, string>).Authorization }; calls.push(c); return script(c, calls.length - 1); }) as unknown as typeof fetch;
  return { calls, adapter: createGraphAdapter({ driveId: "drive-1", getToken: async () => "SECRET-TOKEN", fetchImpl }) };
};
const json = (o: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers });

describe("graph adapter", () => {
  it("scopes every request to the configured drive and sends the token only to Graph", async () => {
    const { calls, adapter } = mk((c) => c.url.includes("/versions") ? json({ value: [{ id: "1.0", size: 3 }] }) : json({ id: "i1", name: "a.mp4", file: {}, cTag: "c1", parentReference: { id: "p", driveId: "drive-1" }, size: 3 }));
    await adapter.getItem("i1");
    expect(calls[0]!.url).toContain("/drives/drive-1/items/i1");
    expect(calls[0]!.auth).toBe("Bearer SECRET-TOKEN");
  });
  it("maps 404 to null, 429 to throttled, 403 to forbidden, and never leaks the token into an error", async () => {
    for (const [status, kind] of [[429, "throttled"], [403, "forbidden"]] as const) {
      const { adapter } = mk(() => new Response("SECRET-TOKEN in body", { status }));
      const e = await adapter.getItem("x").catch((x) => x as CloudError);
      expect((e as CloudError).kind).toBe(kind); expect((e as Error).message).not.toMatch(/SECRET/);
    }
    expect(await mk(() => new Response("", { status: 404 })).adapter.getItem("x")).toBeNull();
  });
  it("marks a shortcut (remoteItem) and follows paging only to a Microsoft host", async () => {
    const { adapter } = mk(() => json({ value: [{ id: "s", name: "s", remoteItem: {}, parentReference: { id: "p", driveId: "other" } }], "@odata.nextLink": "https://evil.example/next" }));
    await expect(adapter.listChildren("f", null)).rejects.toThrow(/does not point at Microsoft/);
    const ok = mk(() => json({ value: [{ id: "s", name: "s", remoteItem: {}, parentReference: { id: "p", driveId: "other" } }] }));
    const page = await ok.adapter.listChildren("f", null);
    expect(page.items[0]).toMatchObject({ isShortcut: true, driveId: "other" });
    await expect(ok.adapter.listChildren("f", "http://graph.microsoft.com/insecure")).rejects.toThrow();
  });
  const versions = (ids: string[], next?: string) => json({ value: ids.map((id) => ({ id, size: 3, lastModifiedDateTime: "2027-03-01T00:00:00Z" })), ...(next ? { "@odata.nextLink": next } : {}) });
  const itemJson = (cTag: string) => json({ id: "i1", name: "a.mp4", file: {}, cTag, eTag: "E1", parentReference: { id: "p", driveId: "drive-1" }, size: 3 });
  it("names the CURRENT content from the item itself (current:<cTag>, no history call per item) and lists previous versions separately, across pages", async () => {
    const { calls, adapter } = mk((c) => c.url.includes("/versions") ? (c.url.includes("page2") ? versions(["1.0"]) : versions(["2.0"], "https://contoso.sharepoint.com/versions?page2")) : itemJson("CTAG-xyz"));
    const it = (await adapter.getItem("i1"))!;
    expect(it.contentTag).toBe("CTAG-xyz"); expect(it.versionId).toBe("current:CTAG-xyz");
    expect(calls.filter((c) => c.url.includes("/versions"))).toHaveLength(0);                 // listing or reading an item costs no history request
    expect((await adapter.listVersions("i1")).map((v) => v.id)).toEqual(["current:CTAG-xyz", "2.0", "1.0"]);
  });
  it("listing a folder makes ONE request and never reads version history per file", async () => {
    const { calls, adapter } = mk(() => json({ value: [1, 2, 3].map((n) => ({ id: `f${n}`, name: `f${n}.pdf`, file: {}, cTag: `c${n}`, parentReference: { id: "p", driveId: "drive-1" }, size: 3 })) }));
    const page = await adapter.listChildren("root", null);
    expect(page.items.map((i) => i.versionId)).toEqual(["current:c1", "current:c2", "current:c3"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("/drives/drive-1/items/root/children");                  // the default root alias is a valid item id in the configured drive
  });
  it("refuses a version history that loops forever, and one that points off Microsoft", async () => {
    const loop = mk(() => versions(["1.0"], "https://contoso.sharepoint.com/versions?again"));
    await expect(loop.adapter.listVersions("i1")).rejects.toThrow(/too long/);
    await expect(mk(() => versions(["1.0"], "https://evil.example/v")).adapter.listVersions("i1")).rejects.toThrow(/does not point at Microsoft/);
  });
  it("copies only the pinned CURRENT content, refuses an earlier version and a content change, and sends no token to the monitor URL", async () => {
    const { calls, adapter } = mk((c) => c.method === "GET" && c.url.includes("/items/i1?") ? itemJson("c-new")
      : c.method === "POST" ? new Response("", { status: 202, headers: { Location: "https://contoso.sharepoint.com/monitor/abc" } }) : json({ status: "completed", resourceId: "copy-1" }));
    await expect(adapter.startCopy("i1", "1.0", "dest", "n.mp4")).rejects.toMatchObject({ kind: "conflict" });          // an earlier version cannot be copied exactly
    await expect(adapter.startCopy("i1", "current:c-old", "dest", "n.mp4")).rejects.toMatchObject({ kind: "conflict" });  // the content changed since it was chosen
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    const h = await adapter.startCopy("i1", "current:c-new", "dest", "n.mp4");
    expect(await adapter.getCopyStatus(h)).toEqual({ state: "completed", resultItemId: "copy-1" });
    expect(calls.at(-1)!.auth).toBeUndefined();
  });
  it("reads CURRENT content from the item content route and a PREVIOUS version from the version route, each re-checked against the pinned content tag", async () => {
    const { calls, adapter } = mk((c) => c.url.includes("/items/i1?") ? itemJson("c1") : new Response(new Uint8Array([7, 7])));
    expect(Array.from(await adapter.readVersion("i1", "current:c1", 10))).toEqual([7, 7]);
    expect(calls.map((c) => c.url.replace(/^.*\/items\//, "").replace(/\?.*$/, ""))).toEqual(["i1", "i1/content", "i1"]);    // metadata before, content, metadata after
    calls.length = 0;
    expect(Array.from(await adapter.readVersion("i1", "2.0", 10))).toEqual([7, 7]);
    expect(calls).toHaveLength(1); expect(calls[0]!.url).toContain("/items/i1/versions/2.0/content");
  });
  it("refuses bytes when the content changed before the read or DURING it", async () => {
    let meta = 0;
    const before = mk((c) => c.url.includes("/items/i1?") ? itemJson("c-moved") : new Response("x"));
    await expect(before.adapter.readVersion("i1", "current:c1", 10)).rejects.toMatchObject({ kind: "conflict" });
    expect(before.calls.some((c) => c.url.endsWith("/content"))).toBe(false);
    const during = mk((c) => c.url.includes("/items/i1?") ? itemJson(++meta === 1 ? "c1" : "c2") : new Response("x"));
    await expect(during.adapter.readVersion("i1", "current:c1", 10)).rejects.toMatchObject({ kind: "conflict" });
  });
  it("sends the app token to the Graph origin only: not to the download redirect, a continuation link or the copy monitor", async () => {
    const { calls, adapter } = mk((c) => c.url.includes("/items/i1?") ? itemJson("c1") : c.url.startsWith("https://graph.microsoft.com") ? new Response("", { status: 302, headers: { Location: "https://contoso.sharepoint.com/dl/abc" } }) : new Response(new Uint8Array([1])));
    await adapter.readVersion("i1", "current:c1", 10);
    const off = calls.filter((c) => !c.url.startsWith("https://graph.microsoft.com"));
    expect(off.length).toBeGreaterThan(0); for (const c of off) expect(c.auth).toBeUndefined();
    expect(calls.filter((c) => c.url.startsWith("https://graph.microsoft.com")).every((c) => c.auth === "Bearer SECRET-TOKEN")).toBe(true);
  });
  it("maps throttling during a read or a copy to a retryable error, and a redirect loop or a redirect to another host to a refusal", async () => {
    for (const run of [(a: ReturnType<typeof mk>["adapter"]) => a.readVersion("i1", "2.0", 10), (a: ReturnType<typeof mk>["adapter"]) => a.getCopyStatus({ monitor: "https://contoso.sharepoint.com/m" })]) {
      await expect(run(mk(() => new Response("", { status: 429, headers: { "Retry-After": "5" } })).adapter)).rejects.toMatchObject({ kind: "throttled" });
    }
    const loop = mk(() => new Response("", { status: 302, headers: { Location: "https://contoso.sharepoint.com/again" } }));
    await expect(loop.adapter.readVersion("i1", "2.0", 10)).rejects.toThrow(/could not follow/);
  });
  it("an interrupted copy job is pending while running, failed when Microsoft says so, and an unreachable monitor is an error, never a success", async () => {
    expect(await mk(() => json({ status: "inProgress" })).adapter.getCopyStatus({ monitor: "https://contoso.sharepoint.com/m" })).toEqual({ state: "pending" });
    expect(await mk(() => json({ status: "failed" })).adapter.getCopyStatus({ monitor: "https://contoso.sharepoint.com/m" })).toEqual({ state: "failed" });
    const down = createGraphAdapter({ driveId: "d", getToken: async () => "t", fetchImpl: (async () => { throw new TypeError("network"); }) as unknown as typeof fetch });
    await expect(down.getCopyStatus({ monitor: "https://contoso.sharepoint.com/m" })).rejects.toMatchObject({ kind: "unavailable" });
  });
  it("a transient monitor read (500, 502, 504, 404, 400, 429, 503, unreadable body, network error) is never 'failed'; only Microsoft's explicit failed status is", async () => {
    const m = { monitor: "https://contoso.sharepoint.com/m" };
    for (const status of [500, 502, 504, 404, 400]) expect(await mk(() => new Response("oops", { status })).adapter.getCopyStatus(m)).toEqual({ state: "pending" });
    expect(await mk(() => new Response("not json", { status: 200 })).adapter.getCopyStatus(m)).toEqual({ state: "pending" });
    for (const status of [429, 503]) await expect(mk(() => new Response("", { status })).adapter.getCopyStatus(m)).rejects.toMatchObject({ kind: "throttled" });
    expect(await mk(() => json({ status: "failed", errorCode: "x" })).adapter.getCopyStatus(m)).toEqual({ state: "failed" });
  });
  it("upload, download, monitor and paging addresses: approved Microsoft host formats are accepted, everything else is refused (live tenant compatibility UNVERIFIED)", async () => {
    const ok = ["https://contoso.sharepoint.com/sites/x/_api/v2.0/drives/b!abc/items/01ABC/uploadSession?guid='g'&overwrite=False&rtag=r&dc=0&tempauth=T",
      "https://contoso-my.sharepoint.com/personal/jo_contoso_com/_api/v2.0/drives/b!abc/items/01ABC/uploadSession?guid='g'", "https://contoso-eur.sharepoint.com/sites/x/_api/v2.0/uploadSession", "https://graph.microsoft.com/v1.0/drives/d/items/i/children?$skiptoken=x", "https://CONTOSO.SharePoint.com/a"];
    const bad = ["http://contoso.sharepoint.com/a", "https://sharepoint.com/a", "https://sharepoint.com.evil.example/a", "https://contoso.sharepoint.com.evil.example/a", "https://evil.example/contoso.sharepoint.com", "https://contoso.sharepoint.com@evil.example/a",
      "https://user:pw@contoso.sharepoint.com/a", "https://contoso.sharepoint.com:8443/a", "https://contoso.sharepoint.com./a", "https://a.b.sharepoint.com/a", "https://onedrive.live.com/a", "https://api.onedrive.com/v1.0/a", "https://contoso.sharepoint.us/a", "https://contoso.sharepoint.com.cn/a", "https://evil-sharepoint.com/a", "ftp://contoso.sharepoint.com/a", "not a url", ""];
    for (const u of ok) expect(isAllowedMicrosoftAddress(u), u).toBe(true);
    for (const u of bad) expect(isAllowedMicrosoftAddress(u), u).toBe(false);
    const up = (uploadUrl: string) => mk(() => json({ uploadUrl, expirationDateTime: "2027-01-01T00:00:00Z" })).adapter.createUploadSession("p", "a.mp4");
    expect((await up(ok[1]!)).address).toContain("contoso-my.sharepoint.com");
    const e = await up("https://sharepoint.com.evil.example/up?tempauth=SECRET-UPLOAD").catch((x) => x as Error);
    expect((e as CloudError).kind).toBe("unavailable"); expect((e as Error).message).not.toMatch(/SECRET|evil/);
  });
  it("the live adapter REFUTES protection when it sees a way in, but never PROVES it: app-only, all expected readers visible, a clean complete list, extra pages and no reader list are all unverified", async () => {
    const mkp = (pages: unknown[][], status = 200, readerIds: string[] | undefined = ["rev"]) => { let i = 0; return createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", protectedRootId: "PROOT", clientId: "app", readerIds,
      fetchImpl: (async () => { const v = pages[Math.min(i, pages.length - 1)]; const last = i >= pages.length - 1; i++; return json({ value: v, ...(last ? {} : { "@odata.nextLink": "https://graph.microsoft.com/v1.0/next" }) }, status); }) as unknown as typeof fetch }); };
    const app = { grantedToV2: { application: { id: "app" } }, roles: ["write"] };
    const reader = { grantedToV2: { user: { id: "rev" } }, roles: ["read"] };
    // a clean, complete-looking list is NOT proof (a hidden grant or inherited access is invisible to a non-owner)
    expect(await mkp([[app]], 200, undefined).protectionOf("F")).toBe("unknown");              // app-only, no reader configuration
    expect(await mkp([[app]], 200, []).protectionOf("F")).toBe("unknown");
    expect(await mkp([[app, reader]]).protectionOf("F")).toBe("unknown");                      // the app and every expected reader are visible
    expect(await mkp([[app], [reader]]).protectionOf("F")).toBe("unknown");                    // paged completely
    expect(await mkp([[app], [], []]).protectionOf("F")).toBe("unknown");                      // clean extra pages
    // a way in that IS visible is refused outright
    expect(await mkp([[app, { grantedToV2: { user: { id: "staff" } }, roles: ["write"] }]]).protectionOf("F")).toBe("inherited");   // an extra editor
    expect(await mkp([[app, { grantedToV2: { user: { id: "o" } }, roles: ["owner"] }]]).protectionOf("F")).toBe("inherited");
    expect(await mkp([[app, { grantedToV2: { application: { id: "other-app" } }, roles: ["read"] }]]).protectionOf("F")).toBe("inherited");
    expect(await mkp([[app, { grantedToV2: { user: { id: "x" } }, roles: ["read"], inheritedFrom: { id: "PROJECT" } }]]).protectionOf("F")).toBe("inherited");
    expect(await mkp([[app, { link: { type: "view" }, roles: ["read"] }]]).protectionOf("F")).toBe("inherited");                       // a sharing link
    expect(await mkp([[app, reader, { grantedToV2: { user: { id: "rev" } }, roles: ["write"] }]]).protectionOf("F")).toBe("inherited");
    // missing inheritance information, unidentified entries, a stranger, partial views and failures are never proof either
    expect(await mkp([[app, { grantedToV2: { user: { id: "stranger" } }, roles: ["read"] }]]).protectionOf("F")).toBe("unknown");
    expect(await mkp([[app, { roles: ["read"] }]]).protectionOf("F")).toBe("unknown");
    expect(await mkp([[reader]]).protectionOf("F")).toBe("unknown");
    expect(await mkp([[app, reader]], 403).protectionOf("F")).toBe("unknown");
    expect(await mkp([[]]).protectionOf("F")).toBe("unknown");
    const endless = createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", protectedRootId: "PROOT", clientId: "app", fetchImpl: (async () => json({ value: [app], "@odata.nextLink": "https://graph.microsoft.com/v1.0/more" })) as unknown as typeof fetch });
    expect(await endless.protectionOf("F")).toBe("unknown");                                    // partial paging
    expect(await createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", fetchImpl: (async () => json({ value: [app] })) as unknown as typeof fetch }).protectionOf("F")).toBe("unknown");
  });
  it("takes the copied item id from the Location of a 303 when the body does not name it", async () => {
    const { adapter } = mk(() => new Response("", { status: 303, headers: { Location: "https://contoso.sharepoint.com/_api/drives/d/items/NEW-ITEM?x=1" } }));
    expect(await adapter.getCopyStatus({ monitor: "https://contoso.sharepoint.com/monitor/abc" })).toEqual({ state: "completed", resultItemId: "NEW-ITEM" });
  });
  it("refuses an oversized version before reading it, and stops a streamed body with no length header at the limit", async () => {
    const { adapter } = mk(() => new Response("x", { status: 200, headers: { "Content-Length": "999999" } }));
    await expect(adapter.readVersion("i", "2.0", 1000)).rejects.toMatchObject({ kind: "too_large" });
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(ctl) { pulled += 400; ctl.enqueue(new Uint8Array(400)); if (pulled > 100_000) ctl.close(); } });
    const big = mk(() => new Response(stream, { status: 200 }));
    await expect(big.adapter.readVersion("i", "2.0", 1000)).rejects.toMatchObject({ kind: "too_large" });
    expect(pulled).toBeLessThan(5000);                                                       // cancelled early, never buffered whole
    expect(Array.from(await mk(() => new Response(new Uint8Array([1, 2, 3]))).adapter.readVersion("i", "2.0", 1000))).toEqual([1, 2, 3]);
  });
  it("follows a download redirect only to a Microsoft host, by hand, without the app token", async () => {
    const ok = mk((c) => c.auth ? new Response("", { status: 302, headers: { Location: "https://contoso.sharepoint.com/dl/abc" } }) : new Response(new Uint8Array([9])));
    expect(Array.from(await ok.adapter.readVersion("i", "2.0", 10))).toEqual([9]);
    expect(ok.calls.at(-1)!.auth).toBeUndefined();
    const bad = mk(() => new Response("", { status: 302, headers: { Location: "https://evil.example/steal" } }));
    await expect(bad.adapter.readVersion("i", "2.0", 10)).rejects.toThrow(/does not point at Microsoft/);
  });
});

describe("graph adapter: address bound to metadata (Round 2)", () => {
  const item = (cTag: string, extra: Record<string, unknown> = {}) => ({ id: "i1", name: "a.mp4", file: {}, cTag, eTag: "E1", parentReference: { id: "p", driveId: "drive-1" }, size: 3, ...extra });
  it("takes the address from the SAME item response as the metadata (one call, no /content request)", async () => {
    const { calls, adapter } = mk(() => json(item("C1", { "@microsoft.graph.downloadUrl": "https://contoso.sharepoint.com/dl?tempauth=x" })));
    const b = await adapter.issueBoundAddress("i1", "current:C1");
    expect(calls).toHaveLength(1); expect(calls[0]!.url).toContain("downloadUrl"); expect(calls[0]!.url).not.toContain("/content");
    expect(b.item.versionId).toBe("current:C1"); expect(b.address).toContain("contoso.sharepoint.com");
  });
  it("refuses drift (conflict) when the metadata is no longer the requested revision, and issues nothing when no address comes with the metadata", async () => {
    const drift = mk(() => json(item("C2", { "@microsoft.graph.downloadUrl": "https://contoso.sharepoint.com/dl" })));
    expect(((await drift.adapter.issueBoundAddress("i1", "current:C1").catch((e) => e)) as CloudError).kind).toBe("conflict");
    const none = mk(() => json(item("C1")));
    expect(((await none.adapter.issueBoundAddress("i1", "current:C1").catch((e) => e)) as CloudError).kind).toBe("unavailable");
  });
  it("refuses an address that does not point at Microsoft", async () => {
    const { adapter } = mk(() => json(item("C1", { "@microsoft.graph.downloadUrl": "https://evil.example/dl" })));
    await expect(adapter.issueBoundAddress("i1", "current:C1")).rejects.toThrow(/does not point at Microsoft/);
  });
});

describe("graph adapter: Open and Download keep the address and the revision evidence in ONE Microsoft answer", () => {
  const full = (cTag: string, extra: Record<string, unknown> = {}) => ({ id: "i1", name: "brief.pdf", file: {}, cTag, eTag: "E1", parentReference: { id: "p", driveId: "drive-1" }, size: 27000, ...extra });
  const DL = "https://contoso.sharepoint.com/sites/x/_layouts/15/download.aspx?UniqueId=u&tempauth=SECRET-TEMP";
  const shape = (u: string) => (u.includes("downloadUrl") ? "A" : "B");
  const both = (a: () => Response, b: () => Response) => mk((c) => (shape(c.url) === "A" ? a() : b()));
  const reasonOf = async (adapter: ReturnType<typeof mk>["adapter"]) => ((await adapter.issueBoundAddress("i1", "current:C1").catch((e) => e)) as CloudError);
  it("shape A (select naming the annotation) is one call; the plain item response (shape B) is the second supported shape and is again ONE answer; the /content redirect is never used for a current revision", async () => {
    const a = mk(() => json(full("C1", { "@microsoft.graph.downloadUrl": DL })));
    expect((await a.adapter.issueBoundAddress("i1", "current:C1")).address).toContain("contoso.sharepoint.com"); expect(a.calls).toHaveLength(1);
    for (const [label, annotated] of [["no annotation in A", () => json(full("C1"))], ["A refused (400)", () => new Response("{}", { status: 400 })], ["A server error", () => new Response("", { status: 500 })], ["A unreadable", () => new Response("<html>", { status: 200 })]] as const) {
      const w = both(annotated, () => json(full("C1", { "@microsoft.graph.downloadUrl": DL })));
      const b = await w.adapter.issueBoundAddress("i1", "current:C1");
      expect(b.item.versionId, label).toBe("current:C1");
      expect(w.calls.map((c) => shape(c.url)), label).toEqual(["A", "B"]); expect(w.calls.some((c) => c.url.includes("/content")), label).toBe(false);
      expect(w.calls.every((c) => c.auth === "Bearer SECRET-TOKEN")).toBe(true);
    }
    const legacy = mk(() => json(full("C1", { "@content.downloadUrl": DL })));
    expect((await legacy.adapter.issueBoundAddress("i1", "current:C1")).address).toContain("contoso.sharepoint.com");
  });
  it("QA scenario: metadata that agrees before and after a redirect proves nothing, so an address is NEVER taken from a separate request: with no address in either answer nothing is issued and no /content request is made", async () => {
    const w = mk(() => json(full("C1")));
    const e = await reasonOf(w.adapter);
    expect(e.kind).toBe("unavailable"); expect(e.detail).toBe("no_address"); expect(w.calls.some((c) => c.url.includes("/content"))).toBe(false);
  });
  it("an answer for a different item, or with incomplete evidence, is refused: wrong id never retried; missing cTag, size, eTag, parent or file facet gives metadata_incomplete", async () => {
    const wrong = mk(() => json(full("C1", { id: "other", "@microsoft.graph.downloadUrl": DL })));
    expect((await reasonOf(wrong.adapter)).detail).toBe("metadata_mismatch"); expect(wrong.calls).toHaveLength(1);
    const otherDrive = mk(() => json(full("C1", { parentReference: { id: "p", driveId: "drive-9" }, "@microsoft.graph.downloadUrl": DL })));
    expect((await reasonOf(otherDrive.adapter)).detail).toBe("metadata_mismatch");
    for (const drop of ["cTag", "size", "eTag", "parentReference", "file"]) {
      const o = full("C1", { "@microsoft.graph.downloadUrl": DL }) as Record<string, unknown>; delete o[drop];
      const w = mk(() => json(o)); const e = await reasonOf(w.adapter);
      expect(e.detail, drop).toBe("metadata_incomplete"); expect(w.calls.some((c) => c.url.includes("/content"))).toBe(false);
    }
    const noId = mk(() => json({ name: "x", "@microsoft.graph.downloadUrl": DL })); expect((await reasonOf(noId.adapter)).detail).toBe("metadata_incomplete");
  });
  it("a changed revision is a conflict and no second request is made; folder or shortcut is not_found; not found, throttled and refused keep their kinds", async () => {
    const changed = mk(() => json(full("C2", { "@microsoft.graph.downloadUrl": DL })));
    expect((await reasonOf(changed.adapter)).kind).toBe("conflict"); expect(changed.calls).toHaveLength(1);
    expect((await reasonOf(mk(() => json(full("C1", { file: undefined, folder: {}, "@microsoft.graph.downloadUrl": DL }))).adapter)).kind).toBe("not_found");
    for (const [status, kind] of [[404, "not_found"], [429, "throttled"], [403, "forbidden"]] as const) {
      const r = mk(() => new Response("", { status })); expect((await reasonOf(r.adapter)).kind).toBe(kind); expect(r.calls).toHaveLength(1);
    }
  });
  it("an address that does not point at Microsoft is refused outright in either shape and never worked around", async () => {
    for (const w of [mk(() => json(full("C1", { "@microsoft.graph.downloadUrl": "https://evil.example/dl" }))), both(() => json(full("C1")), () => json(full("C1", { "@content.downloadUrl": "http://contoso.sharepoint.com/dl" })))]) {
      const e = await reasonOf(w.adapter); expect(e.detail).toBe("address_untrusted"); expect(e.message).toMatch(/does not point at Microsoft/);
    }
  });
  it("explicit contradictions in answer A are judged BEFORE missing evidence and are never retried, even when A also lacks eTag or size and answer B looks valid", async () => {
    const good = () => json(full("C1", { "@microsoft.graph.downloadUrl": DL }));
    const contradictions: [string, Record<string, unknown>, string, string][] = [
      ["changed revision", { cTag: "C2" }, "kind", "conflict"],
      ["different drive", { parentReference: { id: "p", driveId: "drive-9" } }, "detail", "metadata_mismatch"],
      ["unsafe address", { "@microsoft.graph.downloadUrl": "https://evil.example/dl" }, "detail", "address_untrusted"],
      ["folder", { folder: {}, file: undefined }, "kind", "not_found"],
      ["shortcut", { remoteItem: {}, file: undefined }, "kind", "not_found"],
      ["different item id", { id: "other" }, "detail", "metadata_mismatch"],
    ];
    for (const [label, bad, field, want] of contradictions) {
      for (const missing of ["eTag", "size"]) {
        const a = { ...full("C1", { "@microsoft.graph.downloadUrl": DL }), ...bad } as Record<string, unknown>; delete a[missing];
        const w = both(() => json(a), good);
        const e = await reasonOf(w.adapter);
        expect((e as unknown as Record<string, unknown>)[field], `${label} without ${missing}`).toBe(want);
        expect(w.calls, `${label} without ${missing}: no second request`).toHaveLength(1);
      }
    }
  });
  it("the drive must be stated by the answer that issues the address: missing drive identity is incomplete (never filled in from configuration), and a genuinely incomplete answer A still recovers through a complete answer B", async () => {
    const noDrive = (): Response => { const o = full("C1", { "@microsoft.graph.downloadUrl": DL }) as Record<string, any>; o.parentReference = { id: "p" }; return json(o); };
    const w = mk(() => noDrive()); const e = await reasonOf(w.adapter);
    expect(e.detail).toBe("metadata_incomplete"); expect(w.calls).toHaveLength(2);
    for (const drop of ["eTag", "size", "cTag"]) {
      const a = full("C1", { "@microsoft.graph.downloadUrl": DL }) as Record<string, unknown>; delete a[drop];
      const r = both(() => json(a), () => json(full("C1", { "@microsoft.graph.downloadUrl": DL })));
      expect((await r.adapter.issueBoundAddress("i1", "current:C1")).item.versionId, drop).toBe("current:C1"); expect(r.calls).toHaveLength(2);
    }
    expect((await mk(() => noDrive()).adapter.issueBoundAddress("i1", "current:C1").catch(() => "refused"))).toBe("refused");
  });
  it("a network failure is a fixed reason: on the first request address_request_failed; on the SECOND request the ORIGINAL safe diagnostic is kept; refusal and throttling keep their kinds", async () => {
    const down = mk(() => { throw new TypeError("fetch failed https://x/y?tempauth=SECRET"); });
    const e1 = await reasonOf(down.adapter); expect(e1.kind).toBe("unavailable"); expect(e1.detail).toBe("address_request_failed"); expect(e1.message).not.toMatch(/SECRET|tempauth/);
    const timeout = mk(() => { const x = new Error("t"); x.name = "TimeoutError"; throw x; });
    const e2 = await reasonOf(timeout.adapter); expect(e2.kind).toBe("timeout"); expect(e2.detail).toBe("address_request_failed");
    let n = 0;
    for (const original of [() => json(full("C1")), () => new Response("{}", { status: 400 })]) {
      n = 0; const w = mk((c) => { if (++n === 1) return original(); throw new TypeError("fetch failed"); });
      const e = await reasonOf(w.adapter); expect(e.detail, "original kept").toBe(original().status === 400 ? "metadata_refused_4xx" : "no_address");
    }
    n = 0; const thr = mk(() => (++n === 1 ? json(full("C1")) : new Response("", { status: 429 })));
    expect((await reasonOf(thr.adapter)).kind).toBe("throttled");
  });
  it("when the second attempt also fails, the ORIGINAL failure and its code are the ones reported", async () => {
    const w = both(() => new Response("{}", { status: 400 }), () => new Response("", { status: 500 }));
    expect((await reasonOf(w.adapter)).detail).toBe("metadata_refused_4xx");
    const v = both(() => json(full("C1")), () => new Response("", { status: 500 }));
    expect((await reasonOf(v.adapter)).detail).toBe("no_address");
  });
});

describe("graph adapter: a 409 on upload start or copy is a filename collision only when Microsoft says so", () => {
  it("nameAlreadyExists is a confirmed name collision; any other 409 (a lock, a limit, no body) is a different conflict, and the body is never echoed", async () => {
    for (const [body, detail] of [[{ error: { code: "nameAlreadyExists", message: "SECRET-TOKEN" } }, "name_exists"], [{ error: { innerError: { code: "nameAlreadyExists" } } }, "name_exists"], [{ error: { code: "resourceLocked" } }, "other_conflict"], [{}, "other_conflict"]] as const) {
      const e = await mk(() => json(body, 409)).adapter.createUploadSession("p", "a.mp4").catch((x) => x as CloudError);
      expect(e).toBeInstanceOf(CloudError); expect((e as CloudError).kind).toBe("conflict"); expect((e as CloudError).detail).toBe(detail); expect((e as Error).message).not.toMatch(/SECRET/);
    }
    const unreadable = await mk(() => new Response("<html>", { status: 409 })).adapter.createUploadSession("p", "a.mp4").catch((x) => x as CloudError);
    expect((unreadable as CloudError).detail).toBe("other_conflict");
  });
  it("the protected copy distinguishes them the same way", async () => {
    const item = { id: "i1", name: "a.mp4", file: {}, cTag: "c-new", parentReference: { id: "p", driveId: "drive-1" } };
    for (const [code, detail] of [["nameAlreadyExists", "name_exists"], ["activityLimitReached", "other_conflict"]] as const) {
      const { adapter } = mk((c) => c.method === "POST" ? json({ error: { code } }, 409) : json(item));
      const e = await adapter.startCopy("i1", "current:c-new", "dest", "n.mp4").catch((x) => x as CloudError);
      expect((e as CloudError).detail, JSON.stringify(e)).toBe(detail);
    }
  });
});
