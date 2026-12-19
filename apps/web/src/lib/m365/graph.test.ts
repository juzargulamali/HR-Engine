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
    const { calls, adapter } = mk(() => json({ id: "i1", name: "a.mp4", file: {}, cTag: "c1", parentReference: { id: "p", driveId: "drive-1" }, size: 3 }));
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
  it("refuses to copy a version that is no longer current (an exact older version cannot be copied) and sends no token to the monitor URL", async () => {
    const { calls, adapter } = mk((c) => c.method === "GET" && c.url.includes("/items/i1?")
      ? json({ id: "i1", name: "a.mp4", file: {}, cTag: "NEW", parentReference: { id: "p", driveId: "drive-1" } })
      : c.method === "POST" ? new Response("", { status: 202, headers: { Location: "https://contoso.sharepoint.com/monitor/abc" } }) : json({ status: "completed", resourceId: "copy-1" }));
    await expect(adapter.startCopy("i1", "OLD", "dest", "n.mp4")).rejects.toMatchObject({ kind: "conflict" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    const h = await adapter.startCopy("i1", "NEW", "dest", "n.mp4");
    expect(await adapter.getCopyStatus(h)).toEqual({ state: "completed", resultItemId: "copy-1" });
    expect(calls.at(-1)!.auth).toBeUndefined();
  });
  it("refuses an oversized version before reading it", async () => {
    const { adapter } = mk(() => new Response("x", { status: 200, headers: { "Content-Length": "999999" } }));
    await expect(adapter.readVersion("i", "v", 1000)).rejects.toMatchObject({ kind: "too_large" });
  });
});
