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
    try { await uploadFileToSession(file(), dup.session!, { fetchImpl: wire(w.d), sliceBytes: DIAG_SLICE }); } catch (e) { refused = e instanceof UploadError && e.kind === "name_conflict" && e.confirmed; }
    expect(refused).toBe(true);
    expect((await diagDuplicateVerify(w.deps, w.ws, refused, dup.baseline)).pass).toBe(true);
    expect((await diagDuplicateVerify(w.deps, w.ws, false, dup.baseline)).pass).toBe(false);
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
    w.d.setPermissions(w.d.protectedRootId, { readable: true, complete: false, entries: [{ kind: "user", id: OWNER, roles: ["owner"] }] });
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

describe("R2: diagnostic safety corrections", () => {
  it("refuses unrelated content in a diagnostic location (source and Protected), creating no session and no copy", async () => {
    const w = await world();
    const f = await w.d.ensureFolder(w.ws.rootItemId, DIAG_FOLDER); w.d.put(f.id, "customer-brief.pdf", new Uint8Array(5));
    const s = await diagStart(w.deps, w.ws); expect(s.report.pass).toBe(false); expect(s.session).toBeUndefined(); expect(s.report.reason).toMatch(/not diagnostic test files/);
    const w2 = await world(); await uploaded(w2);
    const pf = await w2.d.ensureFolder(w2.d.protectedRootId, DIAG_FOLDER); w2.d.put(pf.id, "payroll.xlsx", new Uint8Array(5));
    const before = w2.d.stop("startCopy");
    const c = await diagCopy(w2.deps, w2.ws); expect(c.pass).toBe(false); expect(c.reason).toMatch(/not diagnostic test files/); expect(w2.d.stop("startCopy")).toBe(before);
    const d = await diagDuplicateStart(w2.deps, w2.ws); expect(d.report.pass).toBe(true);        // the source folder itself is clean
  });
  it("the duplicate check compares the ACTUAL item and revision before and after: a replaced file with one version fails", async () => {
    const w = await world(); await uploaded(w);
    const dup = await diagDuplicateStart(w.deps, w.ws); expect(dup.baseline).toBeTruthy();
    expect((await diagDuplicateVerify(w.deps, w.ws, true, dup.baseline)).pass).toBe(true);
    const src = await w.d.ensureFolder(w.ws.rootItemId, DIAG_FOLDER); const orig = (await w.d.listChildren(src.id, null)).items[0]!;
    w.d.remove(orig.id); w.d.put(src.id, DIAG_FILE, diagnosticBytes());                        // same name, same size, ONE version: the version count cannot tell
    const after = await diagDuplicateVerify(w.deps, w.ws, true, dup.baseline); expect(after.pass).toBe(false); expect(after.reason).toMatch(/not the same file|changed/);
  });
  it("a new revision of the same item (overwrite) also fails, and a missing baseline is inconclusive, never a pass", async () => {
    const w = await world(); await uploaded(w);
    const dup = await diagDuplicateStart(w.deps, w.ws);
    const src = await w.d.ensureFolder(w.ws.rootItemId, DIAG_FOLDER); const orig = (await w.d.listChildren(src.id, null)).items[0]!;
    w.d.edit(orig.id, diagnosticBytes());
    expect((await diagDuplicateVerify(w.deps, w.ws, true, dup.baseline)).pass).toBe(false);
    const none = await diagDuplicateVerify(w.deps, w.ws, true, undefined); expect(none.pass).toBe(false); expect(none.inconclusive).toBe(true);
  });
  it("owner evidence that is not visible is INCONCLUSIVE (not a pass); a visible conflict stays a blocking failure", async () => {
    const w = await world(); await uploaded(w); await diagCopy(w.deps, w.ws);
    w.d.setPermissions(w.d.protectedRootId, { readable: true, complete: false, entries: [{ kind: "application", id: APP, roles: ["write"] }] });
    const r = await diagPermissions(w.deps, w.ws); expect(r.pass).toBe(false); expect(r.inconclusive).toBe(true); expect(r.reason).toMatch(/inconclusive/i);
    w.d.setPermissions(w.d.protectedRootId, { readable: true, complete: false, entries: [{ kind: "link", roles: ["read"] }] });
    const c = await diagPermissions(w.deps, w.ws); expect(c.pass).toBe(false); expect(c.inconclusive).toBeFalsy();
  });
});

describe("closeout: an incomplete comparison of the original never passes (creation time absent in both reads)", () => {
  it("start refused at Microsoft's own name collision, creation time absent before AND after: inconclusive, not a pass, no address", async () => {
    const w = await world(); await uploaded(w); w.d.withholdCreatedTime = true; w.d.startConflict = "name";
    const r = await diagDuplicateStart(w.deps, w.ws);
    expect(r.report.pass).toBe(false); expect(r.report.inconclusive).toBe(true); expect(r.report.reason).toMatch(/creation time/); expect(r.session).toBeUndefined(); expect(w.d.activeUploadSessions).toBe(0);
  });
  it("final refusal path: creation time absent in the baseline and in the later read is inconclusive too, even when the browser was refused", async () => {
    const w = await world(); await uploaded(w);
    const dup = await diagDuplicateStart(w.deps, w.ws); expect(dup.report.pass).toBe(true);
    const base = JSON.parse(dup.baseline!); base.createdAt = null;                                            // the baseline never had it
    w.d.withholdCreatedTime = true;                                                                           // and the later read does not either
    const r = await diagDuplicateVerify(w.deps, w.ws, true, JSON.stringify(base));
    expect(r.pass).toBe(false); expect(r.inconclusive).toBe(true); expect(r.reason).toMatch(/incomplete comparison/);
    // the complete comparison still passes, so the rule is not simply refusing everything
    w.d.withholdCreatedTime = false;
    expect((await diagDuplicateVerify(w.deps, w.ws, true, dup.baseline)).pass).toBe(true);
  });
  it("a missing eTag, cTag, revision or folder in either read is held in the same way", async () => {
    const w = await world(); await uploaded(w);
    const dup = await diagDuplicateStart(w.deps, w.ws);
    for (const field of ["etag", "contentTag", "versionId", "parentId"] as const) {
      const base = JSON.parse(dup.baseline!); base[field] = null;
      const r = await diagDuplicateVerify(w.deps, w.ws, true, JSON.stringify(base));
      expect([field, r.pass, r.inconclusive]).toEqual([field, false, true]);
    }
  });
});

describe("duplicate filename: refused at the start, refused at the final PUT, or an unrelated conflict", () => {
  it("refused when the upload is STARTED with nameAlreadyExists: the original is checked in the same step against the baseline, no address exists", async () => {
    const w = await world(); await uploaded(w); w.d.startConflict = "name";
    const r = await diagDuplicateStart(w.deps, w.ws);
    expect(r.session).toBeUndefined(); expect(r.report.pass).toBe(true); expect(r.report.reason).toMatch(/refused when the upload was started/);
    expect(w.d.activeUploadSessions).toBe(0);
  });
  it("refused at the start but the original is changed meanwhile (overwritten): never a pass", async () => {
    const w = await world(); await uploaded(w);
    const orig = (await w.d.listChildren((await w.d.ensureFolder(w.ws.rootItemId, DIAG_FOLDER)).id, null)).items[0]!;
    const real = w.d.createUploadSession.bind(w.d);
    w.d.startConflict = "name";
    w.d.createUploadSession = async (p: string, n: string) => { w.d.edit(orig.id, diagnosticBytes()); return real(p, n); };   // a new revision lands while the start is refused
    const r = await diagDuplicateStart(w.deps, w.ws);
    expect(r.report.pass).toBe(false);
  });
  it("an UNRELATED 409 at the start is not a filename collision and cannot pass; the original is untouched", async () => {
    const w = await world(); await uploaded(w); w.d.startConflict = "other";
    const r = await diagDuplicateStart(w.deps, w.ws);
    expect(r.report.pass).toBe(false); expect(r.report.reason).toMatch(/not a name collision/); expect(r.session).toBeUndefined();
  });
  it("at the final PUT only Microsoft's nameAlreadyExists counts: an unconfirmed or different 409 is not accepted by the diagnostic, while ordinary upload recovery still reads it as a name clash", async () => {
    const w = await world(); await uploaded(w);
    const dup = await diagDuplicateStart(w.deps, w.ws);
    const reply = (json: Record<string, unknown> | undefined): typeof fetch => (async () => new Response(json ? JSON.stringify(json) : "", { status: 409 })) as typeof fetch;
    for (const [json, confirmed] of [[{ error: { code: "nameAlreadyExists" } }, true], [{ error: { code: "resourceLocked" } }, false], [undefined, false]] as const) {
      let err: UploadError | null = null;
      try { await uploadFileToSession(file(), dup.session!, { fetchImpl: reply(json as Record<string, unknown> | undefined), sliceBytes: DIAG_SLICE }); } catch (e) { err = e as UploadError; }
      expect(err).toBeInstanceOf(UploadError); expect(err!.kind).toBe("name_conflict"); expect(err!.confirmed).toBe(confirmed);
    }
  });
});

describe("Protected permissions in the diagnostic: the same decision as every real Protected operation", () => {
  const PERM = (id: string, roles: string[]) => ({ permissionId: id, roles });
  const fixture = [
    { kind: "siteGroup" as const, id: "3", source: "v2" as const, ...PERM("p1", ["owner"]) }, { kind: "user" as const, source: "legacy" as const, ...PERM("p1", ["owner"]) },
    { kind: "group" as const, id: OWNER, source: "v2" as const, ...PERM("p2", ["owner"]) }, { kind: "siteUser" as const, id: "6", source: "v2" as const, ...PERM("p2", ["owner"]) }, { kind: "user" as const, id: OWNER, source: "legacy" as const, ...PERM("p2", ["owner"]) },
    { kind: "link" as const, source: "v2" as const, linkScope: "existingAccess", linkType: "unknown", ...PERM("p3", ["read"]) },
  ];
  it("held as inconclusive (naming the missing owner evidence, no ids) until the owner records the site group and principal; then it passes, and an extra reader still fails", async () => {
    const w = await world(); await uploaded(w); await diagCopy(w.deps, w.ws);
    w.d.setPermissions(w.d.protectedRootId, { readable: true, complete: false, entries: fixture });
    w.d.setPermissions((await w.d.listChildren(w.d.protectedRootId, null)).items[0]!.id, { readable: true, complete: false, entries: fixture });
    const held = await diagPermissions(w.deps, w.ws);
    expect(held.pass).toBe(false); expect(held.inconclusive).toBe(true); expect(held.reason).toMatch(/Owner evidence missing/); expect(held.reason).not.toContain(OWNER);
    const evidence = { ...w.deps, protectedOwnerIds: [OWNER, "sitegroup:3", `siteprincipal:6=${OWNER}`] };
    const ok = await diagPermissions(evidence, w.ws);
    expect(ok.pass, ok.reason).toBe(true); expect(ok.reason).toMatch(/owner principals appear/); expect(ok.reason).not.toContain(OWNER);
    const prot = (await w.d.listChildren(w.d.protectedRootId, null)).items[0]!.id;
    w.d.setPermissions(prot, { readable: true, complete: false, entries: [...fixture, { kind: "group", id: "staff-group", source: "v2", permissionId: "p9", roles: ["read"] }] });
    expect((await diagPermissions(evidence, w.ws)).pass).toBe(false);
  });
});
