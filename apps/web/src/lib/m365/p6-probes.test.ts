import { beforeEach, describe, expect, it, vi } from "vitest";

// PACKAGE 6 probes (A and B): each test states the SAFE behaviour and was first run against S2 `6c1f4e06` to show the failure (p6-before.log). Simulated Graph (FakeDrive), in-memory reference store: nothing here is evidence about a real tenant or the hosted database. Fictional ids.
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
import { decide, finaliseUpload, openPrivate, prepareUpload, putGenerated, type FamilyAuthority, type PrivateDeps, type RefRow, type RefStore, type Family } from "./private-store";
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

describe("P6-A an upload stays with its intended employee", () => {
  it("A1: bytes prepared and sent for employee A (reply lost before registration) can never be finalised for employee B with the same submission id", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const pa = await prep(deps); if (!pa.ok || !pa.session) throw new Error("setup");
    await send("d-hr-A", pa.session.address, pdfBody(60, "AAA"));                 // A's bytes are on the drive; the reply is lost: nothing is registered
    const pb = await prep(deps, { destination: EMP_B });                          // a FRESH prepare, same submission id and declaration, for employee B
    if (pb.ok && pb.session) await send("d-hr-A", pb.session.address, pdfBody(60, "BBB")); // B's own browser would send B's file
    const fb = pb.ok ? await fin(deps, pb.attempt, { destination: EMP_B }) : pb;
    expect(refs.rows.filter((r) => r.destination === EMP_B && r.sha256 === sha256Hex(pdfBody(60, "AAA")))).toHaveLength(0);   // B is never attached to A's bytes
    if (fb.ok) expect(fb.sha256).toBe(sha256Hex(pdfBody(60, "BBB")));              // if B succeeded it is with B's own bytes only
  });
  it("A2: B's prepare when only A's bytes exist and B sends nothing: finalise refuses and registers nothing", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const pa = await prep(deps); if (!pa.ok || !pa.session) throw new Error("setup");
    await send("d-hr-A", pa.session.address, pdfBody(60, "AAA"));
    const pb = await prep(deps, { destination: EMP_B });
    const fb = pb.ok ? await fin(deps, pb.attempt, { destination: EMP_B }) : pb;
    expect(fb.ok).toBe(false); expect(refs.rows).toHaveLength(0);
  });
  it("A3: the same employee retrying with different equal-length content is refused, never registered as the new file", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const sha1 = sha256Hex(pdfBody(60, "AAA")), sha2 = sha256Hex(pdfBody(60, "CCC"));
    const pa = await prep(deps, { declared: { name: "visa.pdf", size: 60, type: "application/pdf", sha256: sha1 } }); if (!pa.ok || !pa.session) throw new Error("setup");
    await send("d-hr-A", pa.session.address, pdfBody(60, "AAA"));
    const again = await prep(deps, { declared: { name: "visa.pdf", size: 60, type: "application/pdf", sha256: sha2 } });   // the person chose another file of the same length
    const f = again.ok ? await fin(deps, again.attempt, { declared: { name: "visa.pdf", size: 60, type: "application/pdf", sha256: sha2 } }) : again;
    expect(again.ok && f.ok && refs.rows.some((r) => r.sha256 === sha1)).toBe(false);
    expect(refs.rows.filter((r) => r.sha256 === sha1)).toHaveLength(0);
  });
  it("A4: a genuine lost reply: the exact retry leaves ONE record for the right employee, with the bytes that were sent", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const sha = sha256Hex(pdfBody(60, "AAA")); const declared = { name: "visa.pdf", size: 60, type: "application/pdf", sha256: sha };
    const p1 = await prep(deps, { declared }); if (!p1.ok || !p1.session) throw new Error("setup");
    await send("d-hr-A", p1.session.address, pdfBody(60, "AAA"));
    const f1 = await fin(deps, p1.attempt, { declared }); expect(f1.ok).toBe(true);
    const p2 = await prep(deps, { declared }); expect(p2.ok).toBe(true);                       // retry after the lost reply
    const f2 = await fin(deps, p2.ok ? p2.attempt : null, { declared }); expect(f2.ok).toBe(true);
    expect(refs.rows).toHaveLength(1); expect(refs.rows[0]!.destination).toBe(EMP_A);
  });
  it("A5: authority revoked between prepare and finalise: refused, nothing recorded", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const p = await prep(deps); if (!p.ok || !p.session) throw new Error("setup"); await send("d-hr-A", p.session.address, pdfBody(60, "AAA"));
    const f = await fin(deps, p.attempt, { authority: async () => ({ allow: false, reason: "denied" }) }); expect(f.ok).toBe(false); expect(refs.rows).toHaveLength(0);
  });
  it("A6: two simultaneous completions for the same attempt leave one record", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const p = await prep(deps); if (!p.ok || !p.session) throw new Error("setup"); await send("d-hr-A", p.session.address, pdfBody(60, "AAA"));
    const [x, y] = await Promise.all([fin(deps, p.attempt), fin(deps, p.attempt)]);
    expect(x.ok && y.ok).toBe(true); expect(refs.rows).toHaveLength(1);
  });
});

describe("P6-B the exact private destination is enforced", () => {
  const stored = async (deps: PrivateDeps, drive: string) => { const p = await prep(deps); if (!p.ok || !p.session) throw new Error("setup"); await send(drive, p.session.address, pdfBody(60, "AAA")); const f = await fin(deps, p.attempt); if (!f.ok) throw new Error("setup2"); return f; };
  const open = (deps: PrivateDeps, over: Record<string, unknown> = {}) => openPrivate(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), recordId: "sub-1", download: true, destination: (d: string) => d === EMP_A, ...over } as never);
  it("B1: an unchanged authorised file still opens", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world(); await stored(deps, "d-hr-A");
    const o = await open(deps); expect(o.ok).toBe(true);
  });
  it("B2: the item moved to a sibling folder under the same approved root is NOT opened (zero addresses issued)", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world(); const f = await stored(deps, "d-hr-A");
    const d = driveBy("d-hr-A")!; const sibling = await d.ensureFolder(d.rootId, "somewhere-else"); d.move(f.itemId, sibling.id);
    const before = d.requests.filter((r) => /download|createLink|content/i.test(String(r))).length;
    const o = await open(deps); expect(o.ok).toBe(false);
    expect(d.requests.filter((r) => /download|createLink|content/i.test(String(r))).length).toBe(before);
  });
  it("B3: a reference whose stored destination is null can never open a file, whatever the caller asks", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world(); await stored(deps, "d-hr-A");
    (refs.rows[0] as { destination: string | null }).destination = null;
    expect((await open(deps)).ok).toBe(false); expect((await open(deps, { destination: undefined })).ok).toBe(false);
  });
  it("B4: a mismatching business destination is refused", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world(); await stored(deps, "d-hr-A");
    expect((await open(deps, { destination: (d: string) => d === EMP_B })).ok).toBe(false);
  });
  it("B5: an item moved DURING validation (after it was checked, before the address is issued) is refused", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world(); const f = await stored(deps, "d-hr-A");
    const d = driveBy("d-hr-A")!; const sibling = await d.ensureFolder(d.rootId, "elsewhere"); const orig = d.issueBoundAddress.bind(d);
    d.issueBoundAddress = (async (id: string, rev: string) => { d.move(f.itemId, sibling.id); return orig(id, rev); }) as typeof d.issueBoundAddress;
    expect((await open(deps)).ok).toBe(false);
  });
  it("B6: a library whose root is not a folder of its own drive is refused BEFORE any transfer", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world();
    const bad: PrivateDeps = { ...deps, library: async (g, c) => { const l = await deps.library(g, c); return l.ok ? { ...l, lib: { ...l.lib, rootItemId: "no-such-root" } } : l; } };
    const before = calls(); const p = await prep(bad); expect(p.ok).toBe(false);
    expect(driveBy("d-hr-A")!.requests.filter((r) => /createUploadSession|upload/i.test(String(r)))).toHaveLength(0); void before;
  });
});
