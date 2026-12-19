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
  it("keeps the content tag (cTag) apart from the real version id, even when they differ, and reads the id from the version history across pages", async () => {
    const { calls, adapter } = mk((c) => c.url.includes("/versions") ? (c.url.includes("page2") ? versions(["1.0"]) : versions(["3.0", "2.0"], "https://contoso.sharepoint.com/versions?page2")) : itemJson("CTAG-xyz"));
    const it = (await adapter.getItem("i1"))!;
    expect(it.contentTag).toBe("CTAG-xyz");
    expect(it.versionId).toBe("3.0");
    expect(it.versionId).not.toBe(it.contentTag);
    expect((await adapter.listVersions("i1")).map((v) => v.id)).toEqual(["3.0", "2.0", "1.0"]);
    expect(calls.filter((c) => c.url.includes("/versions")).length).toBeGreaterThanOrEqual(2);
  });
  it("refuses a version history that loops forever, and one that points off Microsoft", async () => {
    const loop = mk(() => versions(["1.0"], "https://contoso.sharepoint.com/versions?again"));
    await expect(loop.adapter.listVersions("i1")).rejects.toThrow(/too long/);
    await expect(mk(() => versions(["1.0"], "https://evil.example/v")).adapter.listVersions("i1")).rejects.toThrow(/does not point at Microsoft/);
  });
  it("refuses to copy a version that is no longer current (an exact older version cannot be copied) and sends no token to the monitor URL", async () => {
    const { calls, adapter } = mk((c) => c.method === "GET" && c.url.includes("/versions") ? versions(["2.0", "1.0"])
      : c.method === "GET" && c.url.includes("/items/i1?") ? itemJson("c-new")
      : c.method === "POST" ? new Response("", { status: 202, headers: { Location: "https://contoso.sharepoint.com/monitor/abc" } }) : json({ status: "completed", resourceId: "copy-1" }));
    await expect(adapter.startCopy("i1", "1.0", "dest", "n.mp4")).rejects.toMatchObject({ kind: "conflict" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    const h = await adapter.startCopy("i1", "2.0", "dest", "n.mp4");
    expect(await adapter.getCopyStatus(h)).toEqual({ state: "completed", resultItemId: "copy-1" });
    expect(calls.at(-1)!.auth).toBeUndefined();
  });
  it("takes the copied item id from the Location of a 303 when the body does not name it", async () => {
    const { adapter } = mk(() => new Response("", { status: 303, headers: { Location: "https://contoso.sharepoint.com/_api/drives/d/items/NEW-ITEM?x=1" } }));
    expect(await adapter.getCopyStatus({ monitor: "https://contoso.sharepoint.com/monitor/abc" })).toEqual({ state: "completed", resultItemId: "NEW-ITEM" });
  });
  it("refuses an oversized version before reading it, and stops a streamed body with no length header at the limit", async () => {
    const { adapter } = mk(() => new Response("x", { status: 200, headers: { "Content-Length": "999999" } }));
    await expect(adapter.readVersion("i", "v", 1000)).rejects.toMatchObject({ kind: "too_large" });
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(ctl) { pulled += 400; ctl.enqueue(new Uint8Array(400)); if (pulled > 100_000) ctl.close(); } });
    const big = mk(() => new Response(stream, { status: 200 }));
    await expect(big.adapter.readVersion("i", "v", 1000)).rejects.toMatchObject({ kind: "too_large" });
    expect(pulled).toBeLessThan(5000);                                                       // cancelled early, never buffered whole
    expect(Array.from(await mk(() => new Response(new Uint8Array([1, 2, 3]))).adapter.readVersion("i", "v", 1000))).toEqual([1, 2, 3]);
  });
  it("follows a download redirect only to a Microsoft host, by hand, without the app token", async () => {
    const ok = mk((c) => c.auth ? new Response("", { status: 302, headers: { Location: "https://contoso.sharepoint.com/dl/abc" } }) : new Response(new Uint8Array([9])));
    expect(Array.from(await ok.adapter.readVersion("i", "v", 10))).toEqual([9]);
    expect(ok.calls.at(-1)!.auth).toBeUndefined();
    const bad = mk(() => new Response("", { status: 302, headers: { Location: "https://evil.example/steal" } }));
    await expect(bad.adapter.readVersion("i", "v", 10)).rejects.toThrow(/does not point at Microsoft/);
  });
});
