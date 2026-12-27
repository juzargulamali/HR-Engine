import { beforeEach, describe, expect, it, vi } from "vitest";

// PACKAGE 6 FOCUSED QA probes (A and B): each test states the SAFE behaviour and was first run against the submitted tree `483834cd` to show the failure (qa1-before-AB.log). Simulated Graph (FakeDrive), in-memory reference store: nothing here is evidence about a real tenant or the hosted database. Fictional ids.
// (harness copied from s2-probes.test.ts)
// S2 probes (sections 1 and 2): each test states the SAFE behaviour and was first run against the previous code to show the failure (b3r2/store-before.log). Simulated Graph (FakeDrive) and an
// in-memory reference store only: nothing here is evidence about a real tenant or the hosted database. Fictional ids.
vi.mock("server-only", () => ({}));
const S = vi.hoisted(() => ({ libs: new Map<string, Record<string, string>>(), libError: false, mode: true }));
vi.mock("./context", () => ({ adminClient: () => ({
  rpc: async (fn: string, a: Record<string, unknown>) => {
    if (fn === "file_storage_microsoft_only") return { data: S.mode, error: null };
    if (fn === "file_private_library_get") { if (S.libError) return { data: null, error: { message: "down" } }; const r = S.libs.get(`${a.p_company}/${a.p_group}`); return { data: r ? [r] : [], error: null }; }
    return { data: null, error: { message: "unexpected" } };
  },
}) }));

import { privateDeps } from "./private-runtime";
import { RefConflict, decide, finaliseUpload, openPrivate, prepareUpload, putGenerated, readPrivateBytes, type FamilyAuthority, type PrivateDeps, type RefRow, type RefStore, type Family } from "./private-store";
import { HR_RULES, PDF_GENERATED_RULES } from "./private-families";
import { sha256Hex } from "./hash";
import type { FakeDrive } from "./fake";

const A = "aaaaaaaa-0000-4000-8000-000000000001", B = "bbbbbbbb-0000-4000-8000-000000000002", ACTOR = "cccccccc-0000-4000-8000-000000000003";
const ENV = { M365_FILES_ENABLED: "1", M365_LOCAL_TEST_ADAPTER: "1", M365_TENANT_ID: "tenant-1", M365_CLIENT_ID: "client-1", M365_PRIVATE_HR_SITE_ID: "site-hr", M365_PRIVATE_HR_DRIVE_ID: "d-hr", M365_PRIVATE_HR_ROOT_ITEM_ID: "r-hr" };
const row = (drive: string, over: Record<string, string> = {}) => ({ tenant_ref: "tenant-1", site_ref: `site-${drive}`, drive_ref: drive, root_item_id: `root-${drive}`, ...over });
const allow = (c: string) => async (): Promise<FamilyAuthority> => ({ allow: true, companyId: c });
const PDF = (t: string) => new TextEncoder().encode(`%PDF-1.4\n${t}\n%%EOF`);
const drives = () => ((globalThis as { __localPrivateDrives?: Map<string, FakeDrive> }).__localPrivateDrives ?? new Map<string, FakeDrive>());
const calls = () => [...drives().values()].reduce((n, d) => n + d.requests.length, 0);
const driveBy = (id: string): FakeDrive | undefined => [...drives().values()].find((d) => d.driveId === id);
const idsContacted = () => [...drives().values()].map((d) => d.driveId);
const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
  let r = { status: 404 } as Awaited<ReturnType<FakeDrive["handleUploadRequest"]>>;
  for (const d of drives().values()) { r = await d.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body); if (r.status !== 404) break; }
  return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
}) as typeof fetch;

class Refs implements RefStore {
  rows: (RefRow & { sub: string | null; sha: string })[] = []; registers = 0;
  async register(a: Parameters<RefStore["register"]>[0]) {
    this.registers++;
    const same = this.rows.find((r) => a.submission && r.sub === a.submission && r.family === a.family); if (same) { if (same.sha256 === a.sha256) return same.id; throw new Error("different file"); }
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", destination: a.destination ?? null, submission_key: a.submission, legacy_source: a.legacySource ?? null, sub: a.submission, sha: a.sha256 } as RefRow & { sub: string | null; sha: string };
    this.rows.push(row); return row.id;
  }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async remove() { return true; }
}
const world = () => { const deps = privateDeps(ENV as never) as PrivateDeps; const refs = new Refs(); return { deps: { ...deps, fetchImpl, refs, mode: async () => "microsoft_only" as const, attempt: { issue: (b: unknown) => `tok:${JSON.stringify(b)}`, check: (t: string | null | undefined, b: unknown) => ({ ok: t === `tok:${JSON.stringify(b)}` }) } }, refs }; };

beforeEach(() => { S.libs.clear(); S.libError = false; S.mode = true; drives().clear(); });

const EMP_A = "A/employee-a/employee-documents", EMP_B = "A/employee-b/employee-documents";
const pdfBody = (n: number, tag: string) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${tag}`)); return b; };
const prep = (deps: PrivateDeps, over: Record<string, unknown> = {}) => prepareUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), scopeKey: "sub-1", purpose: "employee-documents", destination: EMP_A, declared: { name: "visa.pdf", size: 60, type: "application/pdf" }, rules: HR_RULES, ...over } as never);
const fin = (deps: PrivateDeps, attempt: string | null, over: Record<string, unknown> = {}) => finaliseUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), scopeKey: "sub-1", recordId: "sub-1", purpose: "employee-documents", destination: EMP_A, declared: { name: "visa.pdf", size: 60, type: "application/pdf" }, rules: HR_RULES, attempt, ...over } as never);
const send = async (drive: string, address: string, bytes: Uint8Array) => driveBy(drive)!.handleUploadRequest("PUT", address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, bytes);

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const X = pdfBody(60, "XXX"), Y = pdfBody(60, "YYY");
const decl = (b: Uint8Array) => ({ name: "visa.pdf", size: 60, type: "application/pdf", sha256: sha256Hex(b) });
const HR = { requireContent: true };
const itemOf = async (drive: FakeDrive, name: string) => { const stack = [drive.rootId]; while (stack.length) { const id = stack.pop()!; let c: string | null = null; do { const p = await drive.listChildren(id, c); for (const i of p.items) { if (i.name === name && !i.isFolder) return i; if (i.isFolder) stack.push(i.id); } c = p.nextCursor; } while (c); } return null; };
const setup = () => { S.libs.set(`${A}/hr`, row("d-hr-A")); return world(); };

describe("QA1-A: the wrong upload is never recorded", () => {
  for (const order of ["x then y", "y then x"] as const) {
    it(`A1 (${order}): two prepares before either upload lands, only the first file is sent: finishing the SECOND attempt is refused and records nothing; the first attempt records exactly its own file`, async () => {
      const { deps, refs } = setup(); const first = order === "x then y" ? X : Y, second = order === "x then y" ? Y : X;
      const p1 = await prep(deps, { declared: decl(first), ...HR }); const p2 = await prep(deps, { declared: decl(second), ...HR });
      if (!p1.ok || !p1.session || !p2.ok) throw new Error("setup");
      await send("d-hr-A", p1.session.address, first);
      const f2 = await fin(deps, p2.attempt, HR);
      expect(f2.ok).toBe(false); expect(refs.rows).toHaveLength(0);
      const f1 = await fin(deps, p1.attempt, HR);
      expect(f1.ok).toBe(true); if (f1.ok) expect(f1.sha256).toBe(sha256Hex(first)); expect(refs.rows).toHaveLength(1);
    });
  }
  it("A2: a different authorised actor's second prepare cannot finish with the first actor's bytes", async () => {
    const { deps, refs } = setup(); const OTHER = "dddddddd-0000-4000-8000-000000000004";
    const p1 = await prep(deps, { declared: decl(X), ...HR }); const p2 = await prep(deps, { actorId: OTHER, declared: decl(Y), ...HR });
    if (!p1.ok || !p1.session || !p2.ok) throw new Error("setup");
    await send("d-hr-A", p1.session.address, X);
    const f2 = await fin(deps, p2.attempt, { actorId: OTHER, ...HR });
    expect(f2.ok).toBe(false); expect(refs.rows).toHaveLength(0);
  });
  it("A3: a browser upload with no declared SHA-256 is refused before any folder or session exists (the chosen file cannot be tied to anything)", async () => {
    const { deps } = setup(); const before = calls();
    const p = await prep(deps, { declared: { name: "visa.pdf", size: 60, type: "application/pdf" }, ...HR });
    expect(p.ok).toBe(false); expect(calls() - before).toBeLessThanOrEqual(3);          // at most the library/root look; no folder, no session
    expect([...drives().values()].every((d) => !d.requests.includes("createUploadSession"))).toBe(true);
  });
  it("A4: access withdrawn while the bytes are being read records nothing (authority is checked again at registration)", async () => {
    const { deps, refs } = setup(); let n = 0;
    const p = await prep(deps, { declared: decl(X), ...HR }); if (!p.ok || !p.session) throw new Error("setup");
    await send("d-hr-A", p.session.address, X);
    const f = await fin(deps, p.attempt, { ...HR, authority: async () => (++n <= 1 ? { allow: true, companyId: A } : { allow: false, reason: "denied" }) });
    expect(f.ok).toBe(false); expect(refs.rows).toHaveLength(0);
  });
  it("A5 (control): an exact retry after a lost reply records ONE reference with the right bytes", async () => {
    const { deps, refs } = setup();
    const p = await prep(deps, { declared: decl(X), ...HR }); if (!p.ok || !p.session) throw new Error("setup");
    await send("d-hr-A", p.session.address, X);
    const a = await fin(deps, p.attempt, HR);                                              // the reply is "lost"
    const p2 = await prep(deps, { declared: decl(X), ...HR }); if (!p2.ok) throw new Error("retry prepare");
    const b = await fin(deps, p2.attempt, HR);
    expect(a.ok && b.ok).toBe(true); expect(refs.rows).toHaveLength(1); if (a.ok && b.ok) expect(b.refId).toBe(a.refId);
  });
  it("A6 (control): two simultaneous completions of one attempt give one reference", async () => {
    const { deps, refs } = setup();
    const p = await prep(deps, { declared: decl(X), ...HR }); if (!p.ok || !p.session) throw new Error("setup");
    await send("d-hr-A", p.session.address, X);
    const [a, b] = await Promise.all([fin(deps, p.attempt, HR), fin(deps, p.attempt, HR)]);
    expect(a.ok && b.ok).toBe(true); expect(refs.rows).toHaveLength(1);
  });
  it("A7: a database refusal at registration (a different file already recorded) is told as that, not as an outage", async () => {
    const { deps, refs } = setup(); refs.register = async () => { throw new RefConflict("This record already has a file. Replace it instead."); };
    const p = await prep(deps, { declared: decl(X), ...HR }); if (!p.ok || !p.session) throw new Error("setup");
    await send("d-hr-A", p.session.address, X);
    const f = await fin(deps, p.attempt, HR);
    expect(f.ok).toBe(false); if (!f.ok) { expect(f.message).not.toMatch(/Microsoft could not be reached/); }
  });
});

describe("QA1-B: the file is looked for again where it is, after every wait, before it is used", () => {
  const filed = async () => {
    const { deps, refs } = setup();
    const p = await prep(deps, { declared: decl(X), ...HR }); if (!p.ok || !p.session) throw new Error("setup");
    await send("d-hr-A", p.session.address, X);
    return { deps, refs, p, drive: driveBy("d-hr-A")! };
  };
  const moveToSibling = async (drive: FakeDrive, name: string) => { const it = (await itemOf(drive, name))!; const parent = (await drive.getItem(it.parentId!))!; const sib = await drive.ensureFolder(parent.parentId!, "sibling-scope"); await drive.moveItem(it.id, sib.id); };
  it("B1: the file is moved to a sibling while the revision is being read at finalisation: nothing is registered", async () => {
    const { deps, refs, p, drive } = await filed(); const orig = drive.readVersion.bind(drive);
    drive.readVersion = async (...a: Parameters<FakeDrive["readVersion"]>) => { const r = await orig(...a); await moveToSibling(drive, p.ok ? p.name : ""); return r; };
    const f = await fin(deps, p.ok ? p.attempt : null, HR);
    expect(f.ok).toBe(false); expect(refs.rows).toHaveLength(0);
  });
  const registered = async () => {
    const w = await filed(); const f = await fin(w.deps, w.p.ok ? w.p.attempt : null, HR); if (!f.ok) throw new Error("setup finalise"); return { ...w, ref: w.refs.rows[0]! };
  };
  it("B2: the file is moved while the server reads its bytes: no bytes are returned", async () => {
    const { deps, drive, p } = await registered(); const orig = drive.readVersion.bind(drive);
    drive.readVersion = async (...a: Parameters<FakeDrive["readVersion"]>) => { const r = await orig(...a); await moveToSibling(drive, p.ok ? p.name : ""); return r; };
    const r = await readPrivateBytes(deps, { family: "hr_employee_document", recordId: "sub-1", slot: "file", companyId: A, maxBytes: 1000, destinationPrefix: EMP_A, destination: (d: string) => d === EMP_A } as never);
    expect(r.ok).toBe(false);
  });
  it("B3: the containing folder is moved to another branch while the address is issued (its own parent id unchanged): no address is returned", async () => {
    const { deps, drive, p } = await registered();
    drive.duringIssue = () => { void 0; };
    const it = (await itemOf(drive, p.ok ? p.name : ""))!; const place = (await drive.getItem(it.parentId!))!; const other = await drive.ensureFolder(drive.rootId, "other-branch");
    drive.duringIssue = () => { moving = drive.moveItem(place.id, other.id); }; let moving: Promise<unknown> = Promise.resolve();
    const o = await openPrivate(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), recordId: "sub-1", slot: "file", destinationPrefix: EMP_A, destination: (d: string) => d === EMP_A } as never); await moving;
    expect(o.ok).toBe(false);
  });
  it("B4: a destination with arbitrary extra path components does not satisfy the expected destination", async () => {
    const { deps, refs, drive: _d } = setup() as unknown as Awaited<ReturnType<typeof filed>>; void _d;
    const p = await prep(deps, { destination: `${EMP_A}/extra/deep`, declared: decl(X), ...HR }); if (!p.ok || !p.session) throw new Error("setup");
    await send("d-hr-A", p.session.address, X);
    const f = await fin(deps, p.attempt, { destination: `${EMP_A}/extra/deep`, ...HR }); if (!f.ok) throw new Error("setup finalise");
    expect(refs.rows[0]!.destination).toBe(`${EMP_A}/extra/deep`);
    const o = await openPrivate(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), recordId: "sub-1", slot: "file", destinationPrefix: EMP_A, destination: (d: string) => d === EMP_A } as never);
    expect(o.ok).toBe(false);
    const r = await readPrivateBytes(deps, { family: "hr_employee_document", recordId: "sub-1", slot: "file", companyId: A, maxBytes: 1000, destinationPrefix: EMP_A, destination: (d: string) => d === EMP_A } as never);
    expect(r.ok).toBe(false);
  });
  it("B5 (control): the exact destination opens and reads; nothing is transferred when the approved library's drive or site has changed", async () => {
    const { deps, drive } = await registered();
    const exact = { destinationPrefix: EMP_A, destination: (d: string) => d === EMP_A };
    expect((await readPrivateBytes(deps, { family: "hr_employee_document", recordId: "sub-1", slot: "file", companyId: A, maxBytes: 1000, ...exact } as never)).ok).toBe(true);
    const reads = drive.requests.filter((r) => r === "readVersion" || r === "issueBoundAddress").length;
    S.libs.set(`${A}/hr`, row("d-hr-B"));                                   // the owner re-approved another drive
    expect((await readPrivateBytes(deps, { family: "hr_employee_document", recordId: "sub-1", slot: "file", companyId: A, maxBytes: 1000, ...exact } as never)).ok).toBe(false);
    expect((await openPrivate(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), recordId: "sub-1", slot: "file", ...exact } as never)).ok).toBe(false);
    expect(drive.requests.filter((r) => r === "readVersion" || r === "issueBoundAddress").length).toBe(reads);   // the old drive was not asked for bytes or an address again
    S.libs.set(`${A}/hr`, row("d-hr-A", { site_ref: "another-site" }));      // same drive id, different approved site
    expect((await openPrivate(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), recordId: "sub-1", slot: "file", ...exact } as never)).ok).toBe(false);
    expect(drive.requests.filter((r) => r === "readVersion" || r === "issueBoundAddress").length).toBe(reads);
  });
});
