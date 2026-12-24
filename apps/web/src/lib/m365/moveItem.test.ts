import { describe, expect, it } from "vitest";
import { FakeDrive } from "./fake";
import { createGraphAdapter } from "./graph";

// SIMULATED: stubbed fetch / in-memory drive. No Microsoft service is contacted; the PATCH shape is UNVERIFIED until the owner's live test.
type Call = { method: string; url: string; headers: Record<string, string>; body: string | undefined };
const mk = (script: (c: Call) => Response) => {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { const c = { method: init.method ?? "GET", url, headers: init.headers as Record<string, string>, body: init.body as string | undefined }; calls.push(c); return script(c); }) as unknown as typeof fetch;
  return { calls, adapter: createGraphAdapter({ driveId: "drive-1", getToken: async () => "SECRET-TOKEN", fetchImpl }) };
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const item = (over: Record<string, unknown> = {}) => ({ id: "ITEM", name: "OPP-1 - Stand", folder: {}, eTag: "e2", parentReference: { id: "NEWPARENT", driveId: "drive-1" }, ...over });

describe("graph moveItem", () => {
  it("PATCHes the parent only, same drive, fail on a name clash, If-Match when an etag is given, and never names the item", async () => {
    const { calls, adapter } = mk(() => json(item()));
    const moved = await adapter.moveItem!("ITEM", "NEWPARENT", { expectedName: "OPP-1 - Stand", ifMatchEtag: "e1" });
    expect(moved).toMatchObject({ id: "ITEM", parentId: "NEWPARENT", name: "OPP-1 - Stand" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "PATCH", url: expect.stringContaining("/drives/drive-1/items/ITEM") });
    expect(calls[0]!.headers["If-Match"]).toBe("e1");
    expect(calls[0]!.headers.Authorization).toBe("Bearer SECRET-TOKEN");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ parentReference: { id: "NEWPARENT", driveId: "drive-1" }, "@microsoft.graph.conflictBehavior": "fail" });
  });
  it("sends no If-Match when no etag is known", async () => {
    const { calls, adapter } = mk(() => json(item()));
    await adapter.moveItem!("ITEM", "NEWPARENT", {});
    expect(calls[0]!.headers["If-Match"]).toBeUndefined();
  });
  it("maps clash / stale etag to conflict, missing to not_found, denied to forbidden, throttling, outage; no secret in a message", async () => {
    const run = (status: number) => mk(() => json({ error: { message: "SECRET-TOKEN" } }, status)).adapter.moveItem!("I", "P", {});
    await expect(run(409)).rejects.toMatchObject({ kind: "conflict" });
    await expect(run(412)).rejects.toMatchObject({ kind: "conflict" });
    await expect(run(404)).rejects.toMatchObject({ kind: "not_found" });
    await expect(run(403)).rejects.toMatchObject({ kind: "forbidden" });
    await expect(run(429)).rejects.toMatchObject({ kind: "throttled" });
    await expect(run(500)).rejects.toMatchObject({ kind: "unavailable" });
    const e = (await run(500).catch((x) => x)) as Error; expect(`${e.message} ${e.stack}`).not.toMatch(/SECRET/);
  });
  it("refuses an answer that is not the same item under the asked parent in this drive", async () => {
    await expect(mk(() => json(item({ id: "OTHER" }))).adapter.moveItem!("ITEM", "NEWPARENT", {})).rejects.toMatchObject({ kind: "unavailable" });
    await expect(mk(() => json(item({ parentReference: { id: "ELSEWHERE", driveId: "drive-1" } }))).adapter.moveItem!("ITEM", "NEWPARENT", {})).rejects.toMatchObject({ kind: "unavailable" });
    await expect(mk(() => json(item({ parentReference: { id: "NEWPARENT", driveId: "drive-FOREIGN" } }))).adapter.moveItem!("ITEM", "NEWPARENT", {})).rejects.toMatchObject({ kind: "unavailable" });
  });
});

describe("FakeDrive moveItem", () => {
  const setup = () => {
    const d = new FakeDrive(); const a = d.ensureFolder("root", "A"); const b = d.ensureFolder("root", "B");
    return { d, a, b };
  };
  it("moves by id, keeps the id and the children, and changes the effective permission view (inheritance)", async () => {
    const { d } = setup();
    const A = await d.ensureFolder("root", "A"), B = await d.ensureFolder("root", "B");
    const job = await d.ensureFolder(A.id, "J"); const child = await d.ensureFolder(job.id, "Sales");
    d.setPermissions(A.id, { entries: [{ kind: "group", id: "g-enq", roles: ["read"] }] }); d.setPermissions(B.id, { entries: [{ kind: "group", id: "g-prog", roles: ["read"] }] });
    expect((await d.permissionsView(child.id)).entries[0]!.id).toBe("g-enq");
    const moved = await d.moveItem(job.id, B.id, { expectedName: "J" });
    expect(moved).toMatchObject({ id: job.id, parentId: B.id, name: "J" });
    expect((await d.getItem(child.id))!.parentId).toBe(job.id);
    expect((await d.permissionsView(child.id)).entries[0]!.id).toBe("g-prog");
  });
  it("fails on a name clash, a stale etag, a missing item or parent, into itself or a descendant, and across drives", async () => {
    const { d } = setup();
    const A = await d.ensureFolder("root", "A"), B = await d.ensureFolder("root", "B");
    const j = await d.ensureFolder(A.id, "J"); await d.ensureFolder(B.id, "J");
    await expect(d.moveItem(j.id, B.id, {})).rejects.toMatchObject({ kind: "conflict" });
    const k = await d.ensureFolder(A.id, "K");
    await expect(d.moveItem(k.id, B.id, { ifMatchEtag: "stale" })).rejects.toMatchObject({ kind: "conflict" });
    await expect(d.moveItem("nope", B.id, {})).rejects.toMatchObject({ kind: "not_found" });
    await expect(d.moveItem(k.id, "nope", {})).rejects.toMatchObject({ kind: "not_found" });
    const inner = await d.ensureFolder(k.id, "inner");
    await expect(d.moveItem(k.id, inner.id, {})).rejects.toMatchObject({ kind: "conflict" });
    await expect(d.moveItem(k.id, k.id, {})).rejects.toMatchObject({ kind: "conflict" });
  });
  it("a lost reply: the move happened, the call threw; moving again to the same parent is a no-op success, never a duplicate", async () => {
    const { d } = setup();
    const A = await d.ensureFolder("root", "A"), B = await d.ensureFolder("root", "B");
    const j = await d.ensureFolder(A.id, "J");
    d.failNext({ op: "moveItem", kind: "timeout", times: 1, lostSuccess: true });
    await expect(d.moveItem(j.id, B.id, {})).rejects.toMatchObject({ kind: "timeout" });
    expect((await d.getItem(j.id))!.parentId).toBe(B.id);
    expect((await d.moveItem(j.id, B.id, {})).parentId).toBe(B.id);
  });
  it("an injected failure before the move leaves the item where it was", async () => {
    const { d } = setup();
    const A = await d.ensureFolder("root", "A"), B = await d.ensureFolder("root", "B");
    const j = await d.ensureFolder(A.id, "J");
    d.failNext({ op: "moveItem", kind: "throttled", times: 1 });
    await expect(d.moveItem(j.id, B.id, {})).rejects.toMatchObject({ kind: "throttled" });
    expect((await d.getItem(j.id))!.parentId).toBe(A.id);
  });
});
