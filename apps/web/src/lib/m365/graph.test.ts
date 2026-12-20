import { describe, expect, it } from "vitest";
import { createGraphAdapter } from "./graph";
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
  it("proves an item restricted only from its OWN complete permission list: no link, no other application, no person above read, our app can write; anything missing, partial or unidentified is not proof", async () => {
    const mkp = (pages: unknown[][], status = 200) => { let i = 0; return createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", protectedRootId: "PROOT", clientId: "app", readerIds: ["rev"],
      fetchImpl: (async () => { const v = pages[Math.min(i, pages.length - 1)]; const last = i >= pages.length - 1; i++; return json({ value: v, ...(last ? {} : { "@odata.nextLink": "https://graph.microsoft.com/v1.0/next" }) }, status); }) as unknown as typeof fetch }); };
    const app = { grantedToV2: { application: { id: "app" } }, roles: ["write"] };
    const reader = { grantedToV2: { user: { id: "rev" } }, roles: ["read"] };
    expect(await mkp([[app, reader]]).protectionOf("F")).toBe("restricted");
    expect(await mkp([[app], [reader]]).protectionOf("F")).toBe("restricted");                 // a later page is read too
    expect(await mkp([[app, { grantedToV2: { user: { id: "staff" } }, roles: ["write"] }]]).protectionOf("F")).toBe("inherited");   // a person who can edit
    expect(await mkp([[app, { grantedToV2: { user: { id: "o" } }, roles: ["owner"] }]]).protectionOf("F")).toBe("inherited");
    expect(await mkp([[app, { grantedToV2: { application: { id: "other-app" } }, roles: ["read"] }]]).protectionOf("F")).toBe("inherited");   // an unexpected application
    expect(await mkp([[app, { grantedToV2: { user: { id: "x" } }, roles: ["read"], inheritedFrom: { id: "PROJECT" } }]]).protectionOf("F")).toBe("inherited");
    expect(await mkp([[app, { link: { type: "view" }, roles: ["read"] }]]).protectionOf("F")).toBe("inherited");                       // direct sharing link
    expect(await mkp([[app, { grantedToV2: { user: { id: "stranger" } }, roles: ["read"] }]]).protectionOf("F")).toBe("unknown");   // a reader nobody named as the expected audience
    expect(await mkp([[app, { grantedToV2: { group: { id: "all-staff" } }, roles: ["read"] }]]).protectionOf("F")).toBe("unknown");   // an arbitrary read group
    expect(await mkp([[app, { grantedToIdentitiesV2: [{ application: { id: "app" } }, { user: { id: "rev" } }], roles: ["write"] }]]).protectionOf("F")).toBe("unknown");   // a mixed application and person grant
    expect(await mkp([[app, { roles: ["read"] }]]).protectionOf("F")).toBe("unknown");          // an entry that does not say who it is for
    expect(await mkp([[app]]).protectionOf("F")).toBe("unknown");                               // readers are named but none is visible: a partial view of the grants, not proof
    expect(await mkp([[app], [], []]).protectionOf("F")).toBe("unknown");                       // clean extra pages prove nothing about what was hidden from the caller
    expect(await mkp([[app, reader, { grantedToV2: { user: { id: "rev" } }, roles: ["write"] }]]).protectionOf("F")).toBe("inherited");   // the same reader ALSO listed with edit
    expect(await mkp([[reader]]).protectionOf("F")).toBe("unknown");                            // our own grant is not visible: the list is not the real one
    expect(await mkp([[{ ...app, roles: ["read"] }, reader]]).protectionOf("F")).toBe("unknown");   // the app cannot write: not a usable protected area
    expect(await mkp([[app, reader]], 403).protectionOf("F")).toBe("unknown");                  // cannot read permissions: cannot prove
    expect(await mkp([[]]).protectionOf("F")).toBe("unknown");
    const endless = createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", protectedRootId: "PROOT", clientId: "app", fetchImpl: (async () => json({ value: [app], "@odata.nextLink": "https://graph.microsoft.com/v1.0/more" })) as unknown as typeof fetch });
    expect(await endless.protectionOf("F")).toBe("unknown");                                    // more pages than are read is incomplete
    // missing reader configuration (M365_PROTECTED_READER_IDS unset): an application-only grant is still proof of protection, but any named reader is an unexpected one, so nothing is proven
    const noReaders = (list: unknown[]) => createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", protectedRootId: "PROOT", clientId: "app", fetchImpl: (async () => json({ value: list })) as unknown as typeof fetch });
    expect(await noReaders([app]).protectionOf("F")).toBe("restricted");
    expect(await noReaders([app, reader]).protectionOf("F")).toBe("unknown");
    expect(await createGraphAdapter({ driveId: "drive-1", getToken: async () => "t", fetchImpl: (async () => json({ value: [app] })) as unknown as typeof fetch }).protectionOf("F")).toBe("unknown");   // no configured protected area or app id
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
