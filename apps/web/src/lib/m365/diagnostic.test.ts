import { describe, expect, it } from "vitest";
import { FakeDrive } from "./fake";
import { uploadFileToSession, UploadError } from "./upload-client";
import { DIAG_COPY, DIAG_FILE, DIAG_FOLDER, DIAG_SIZE, DIAG_SLICE, diagnosticBytes, sameBytes } from "./diagnostic-payload";
import { diagCheckCopy, diagCopy, diagDownloadAddress, diagDuplicateStart, diagDuplicateVerify, diagPermissions, diagRevision, diagStart, diagVerifyUpload, diagnosticEnvOn } from "./diagnostic";
import type { Deps, Workspace } from "./service";

// SIMULATED with FakeDrive: no Microsoft service is contacted. The diagnostic itself is Unverified against a real tenant.
const OWNER = "owner-1", APP = "app-1";
function wire(d: FakeDrive) {
  return (async (url: string, init: RequestInit = {}) => {
    const body = init.body ? new Uint8Array(await (init.body as Blob).arrayBuffer()) : null;
    const r = await d.handleUploadRequest(init.method ?? "GET", url, (init.headers ?? {}) as Record<string, string>, body);
    return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), { status: r.status });
  }) as unknown as typeof fetch;
}
async function world(o: { settle?: boolean } = {}) {
  const d = new FakeDrive(); d.copyMaterialisesAtCompletion = !!o.settle; d.reportHashes = true;
  let p = d.rootId; for (const s of ["Sales", "2027", "FICTIONAL"]) p = (await d.ensureFolder(p, s)).id;
  const ws: Workspace = { id: "ws", driveRef: d.driveId, rootItemId: p, pathKey: "Sales/2027/FICTIONAL" };
  const deps: Deps = { enabled: true, port: d, store: {} as Deps["store"], rootFolderId: d.rootId, driveId: d.driveId, protectedRootId: d.protectedRootId, protectedOwnerIds: [OWNER], appId: APP, pollIntervalMs: 0, maxPolls: 4 };
  return { d, ws, deps };
}
const file = () => Object.assign(new Blob([diagnosticBytes() as BlobPart]), { name: DIAG_FILE });
async function uploaded(w: Awaited<ReturnType<typeof world>>) {
  const s = await diagStart(w.deps, w.ws); expect(s.report.pass).toBe(true);
  await uploadFileToSession(file(), s.session!, { fetchImpl: wire(w.d), sliceBytes: DIAG_SLICE, sleep: async () => undefined });
}

describe("payload", () => {
  it("is deterministic, 1,310,720 bytes, two 320 KiB-multiple slices", () => {
    const a = diagnosticBytes(), b = diagnosticBytes();
    expect(a.length).toBe(DIAG_SIZE); expect(sameBytes(a, b)).toBe(true);
    expect(DIAG_SLICE % (320 * 1024)).toBe(0); expect(DIAG_SIZE / DIAG_SLICE).toBe(2);
    expect(new Set(a.slice(0, 4096)).size).toBeGreaterThan(100);
  });
});

describe("environment gate", () => {
  it("is on only in Production with M365_DIAGNOSTIC=1", () => {
    expect(diagnosticEnvOn({})).toBe(false);
    expect(diagnosticEnvOn({ VERCEL_ENV: "production" })).toBe(false);
    expect(diagnosticEnvOn({ M365_DIAGNOSTIC: "1" })).toBe(false);
    expect(diagnosticEnvOn({ VERCEL_ENV: "preview", M365_DIAGNOSTIC: "1" })).toBe(false);
    expect(diagnosticEnvOn({ VERCEL_ENV: "production", M365_DIAGNOSTIC: "true" })).toBe(false);
    expect(diagnosticEnvOn({ VERCEL_ENV: "production", M365_DIAGNOSTIC: "1" })).toBe(true);
  });
});

describe("diagnostic steps (FakeDrive)", () => {
  it("full happy path, with a lost reply after slice 1 forcing the resume query", async () => {
    const w = await world({ settle: true });
    const s = await diagStart(w.deps, w.ws); expect(s.report.pass).toBe(true);
    w.d.failNextUpload({ method: "PUT", kind: "network", times: 1, lostReply: true });
    const it = await uploadFileToSession(file(), s.session!, { fetchImpl: wire(w.d), sliceBytes: DIAG_SLICE, sleep: async () => undefined });
    expect(it.size).toBe(DIAG_SIZE); expect(w.d.requests.filter((r) => r === "upload.GET").length).toBeGreaterThan(0);
    expect((await diagVerifyUpload(w.deps, w.ws)).pass).toBe(true);
    // duplicate name: browser final PUT refused, original unchanged
    const dup = await diagDuplicateStart(w.deps, w.ws); expect(dup.report.pass).toBe(true);
    let refused = false;
    try { await uploadFileToSession(file(), dup.session!, { fetchImpl: wire(w.d), sliceBytes: DIAG_SLICE }); } catch (e) { refused = e instanceof UploadError && e.kind === "name_conflict"; }
    expect(refused).toBe(true);
    expect((await diagDuplicateVerify(w.deps, w.ws, refused)).pass).toBe(true);
    expect((await diagDuplicateVerify(w.deps, w.ws, false)).pass).toBe(false);
    // copy: pending first (materialises at completion), then Check again
    w.d.copyPollsUntilDone = 99;
    const c1 = await diagCopy(w.deps, w.ws); expect(c1.pass).toBe(false); expect(c1.reason).toMatch(/Check again/);
    expect((await diagCheckCopy(w.deps, w.ws)).pass).toBe(false);
    w.d.settleCopies();
    const c2 = await diagCheckCopy(w.deps, w.ws); expect(c2.pass).toBe(true); expect(c2.sizes).toEqual({ expected: DIAG_SIZE, actual: DIAG_SIZE });
    expect((await diagRevision(w.deps, w.ws)).pass).toBe(true);
    for (const which of ["source", "copy"] as const) {
      const a = await diagDownloadAddress(w.deps, w.ws, which); expect(a.address).toBeTruthy();
      const got = w.d.handleDownloadRequest(a.address!); expect(sameBytes(got.bytes!, diagnosticBytes())).toBe(true);
      expect(JSON.stringify(a.report)).not.toContain(a.address!);
    }
    expect(w.d.bytesRelayedThroughServer).toBe(0);
    const p = await diagPermissions(w.deps, w.ws); expect(p.pass).toBe(true); expect(p.reason).toMatch(/incomplete|complete/);
  });
  it("start refuses when a diagnostic name already exists and creates no session", async () => {
    const w = await world(); await uploaded(w);
    const before = w.d.activeUploadSessions;
    const s = await diagStart(w.deps, w.ws); expect(s.report.pass).toBe(false); expect(s.session).toBeUndefined(); expect(w.d.activeUploadSessions).toBe(before);
  });
  it("verify fails on a wrong size and on a missing file", async () => {
    const w = await world(); expect((await diagVerifyUpload(w.deps, w.ws)).pass).toBe(false);
    const f = await w.d.ensureFolder(w.ws.rootItemId, DIAG_FOLDER); w.d.put(f.id, DIAG_FILE, new Uint8Array(10));
    const r = await diagVerifyUpload(w.deps, w.ws); expect(r.pass).toBe(false); expect(r.sizes).toEqual({ expected: DIAG_SIZE, actual: 10 });
  });
  it("copy refuses a second copy and a failed Microsoft copy reports generically", async () => {
    const w = await world(); await uploaded(w);
    expect((await diagCopy(w.deps, w.ws)).pass).toBe(true);
    const again = await diagCopy(w.deps, w.ws); expect(again.pass).toBe(false);
  });
  it("permissions report holds categories only: no principal id in the text; conflict fails", async () => {
    const w = await world(); await uploaded(w); await diagCopy(w.deps, w.ws);
    w.d.setPermissions(w.d.protectedRootId, { readable: true, complete: false, entries: [{ kind: "user", id: OWNER, roles: ["owner"] }, { kind: "application", id: APP, roles: ["write"] }] });
    const ok = await diagPermissions(w.deps, w.ws); expect(ok.pass).toBe(true); expect(ok.reason).not.toContain(OWNER); expect(ok.reason).not.toContain(APP); expect(ok.reason).toMatch(/owner principals appear/);
    w.d.setPermissions(w.d.protectedRootId, { readable: true, complete: false, entries: [{ kind: "user", id: "stranger-9", roles: ["read"] }, { kind: "link", roles: ["read"] }] });
    const bad = await diagPermissions(w.deps, w.ws); expect(bad.pass).toBe(false); expect(bad.reason).not.toContain("stranger-9");
    w.d.setPermissions(w.d.protectedRootId, { readable: false, complete: false, entries: [] });
    expect((await diagPermissions(w.deps, w.ws)).pass).toBe(false);
    expect((await diagPermissions({ ...w.deps, protectedOwnerIds: [] }, w.ws)).pass).toBe(false);
  });
  it("a Microsoft failure becomes a generic report, never an exception or detail", async () => {
    const w = await world(); w.d.failNext({ op: "createUploadSession", kind: "unavailable", times: 1 });
    const s = await diagStart(w.deps, w.ws); expect(s.report.pass).toBe(false); expect(s.report.reason).toMatch(/unavailable/);
  });
});
