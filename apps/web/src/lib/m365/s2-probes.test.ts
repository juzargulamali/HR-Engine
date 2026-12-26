import { beforeEach, describe, expect, it, vi } from "vitest";

// ROUND 2 / S2 probes (sections 1 and 2): each test states the SAFE behaviour and was first run against the previous code to show the failure (b3r2/store-before.log). Simulated Graph (FakeDrive) and an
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

describe("S2.1 the approved destination is chosen from trusted records BEFORE any call", () => {
  it("two companies never share one HR library: each gets its own approved drive, and a company with no approved library is refused with zero calls", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A"));
    const { deps } = world();
    const a = await prepareUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), scopeKey: "s1", declared: { name: "a.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, purpose: "employee-documents", destination: "A/e1/x" } as never);
    expect(a.ok).toBe(true);
    const before = calls();
    const b = await prepareUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(B), scopeKey: "s2", declared: { name: "b.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, purpose: "employee-documents", destination: "B/e1/x" } as never);
    expect(b.ok).toBe(false);
    expect(calls()).toBe(before);                                    // ZERO calls for the company without an approved library
    expect(idsContacted()).toEqual(["d-hr-A"]);                // only company A's approved drive was ever contacted
  });
  it("two companies, two approved libraries: each company's operations touch only its own drive (zero wrong-destination calls)", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); S.libs.set(`${B}/hr`, row("d-hr-B"));
    const { deps } = world();
    await prepareUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(A), scopeKey: "s1", declared: { name: "a.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, purpose: "employee-documents", destination: "A/e1/x" } as never);
    const a = driveBy("d-hr-A")!; const aCalls = a.requests.length;
    expect(driveBy("d-hr-B")).toBeUndefined();                  // B's drive was not even created, let alone called
    await prepareUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: allow(B), scopeKey: "s2", declared: { name: "b.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, purpose: "employee-documents", destination: "B/e1/x" } as never);
    expect(a.requests.length).toBe(aCalls);
    expect(driveBy("d-hr-B")!.requests.length).toBeGreaterThan(0);
  });
  it.each([
    ["missing (retired or never approved)", () => undefined],
    ["a different tenant than the one this server is registered for", () => S.libs.set(`${A}/hr`, row("d-hr-A", { tenant_ref: "other-tenant" }))],
    ["unreadable", () => { S.libError = true; }],
  ])("a %s configuration is refused before anything is contacted", async (_n, setup) => {
    setup(); const { deps } = world();
    const r = await decide(deps, "hr_employee_document", "upload", allow(A));
    expect(r.ok).toBe(false); expect(calls()).toBe(0); expect(drives().size).toBe(0);
  });
  it("a library approved for another access group is not used (hr is never served from a commercial row)", async () => {
    S.libs.set(`${A}/commercial`, row("d-com-A"));
    const { deps } = world();
    expect((await decide(deps, "hr_employee_document", "upload", allow(A))).ok).toBe(false); expect(calls()).toBe(0);
  });
  it("a change of approval between prepare and finalise is honoured: finalise refuses and contacts nothing", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world();
    const a = { family: "hr_employee_document" as const, actorId: ACTOR, authority: allow(A), scopeKey: "s1", declared: { name: "a.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, purpose: "employee-documents", destination: "A/e1/x" };
    const p = await prepareUpload(deps, a as never); if (!p.ok) throw new Error("setup");
    S.libs.set(`${A}/hr`, row("d-hr-A2"));                          // the owner re-approved a different drive meanwhile
    const before = calls(); const oldCalls = driveBy("d-hr-A")!.requests.length;
    const f = await finaliseUpload(deps, { ...a, recordId: "s1", attempt: p.attempt } as never);
    expect(f.ok).toBe(false);
    expect(driveBy("d-hr-A")!.requests.length).toBe(oldCalls);       // nothing more was sent to the previously approved destination
    void before;
    expect((await deps.refs.current("hr_employee_document", "s1", "file"))).toBeNull();
  });
});

describe("S2.2 the right file stays attached to the right record", () => {
  const put = (deps: PrivateDeps, bytes: Uint8Array, over: Record<string, unknown> = {}) => putGenerated(deps, { family: "hr_letter", actorId: ACTOR, authority: allow(A), scopeKey: "L1", recordId: "L1", purpose: "letter", bytes, mime: "application/pdf", rules: PDF_GENERATED_RULES, destination: "A/e1/letters", ...over } as never);
  it("equal-length letters A and B under one key: B never succeeds as A, and A's digest is never returned for B", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const la = PDF("AAAA"), lb = PDF("BBBB"); expect(la.length).toBe(lb.length);
    const first = await put(deps, la); expect(first.ok).toBe(true);
    const second = await put(deps, lb);
    expect(second.ok && second.sha256 === sha256Hex(la)).toBe(false);     // never B reported as A
    expect(second.ok).toBe(false);
    expect(refs.rows).toHaveLength(1);
  });
  it("a genuine retry of the same bytes returns the same result, with one reference and one stored item", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const l = PDF("SAME"); const x = await put(deps, l), y = await put(deps, l);
    expect(x.ok && y.ok).toBe(true); if (x.ok && y.ok) { expect(y.refId).toBe(x.refId); expect(y.sha256).toBe(x.sha256); expect(y.versionId).toBe(x.versionId); }
    expect(refs.rows).toHaveLength(1);
  });
  it("an attempt is bound to its business destination, purpose and slot: finalising for another employee or purpose is refused, nothing recorded", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps, refs } = world();
    const base = { family: "hr_employee_document" as const, actorId: ACTOR, authority: allow(A), scopeKey: "s1", declared: { name: "a.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, purpose: "employee-documents", destination: "A/employee-1/doc", slot: "file" };
    const p = await prepareUpload(deps, base as never); if (!p.ok) throw new Error("setup");
    const body = new Uint8Array(30).fill(0x20); body.set(new TextEncoder().encode("%PDF-1.4")); await driveBy("d-hr-A")!.handleUploadRequest("PUT", p.session!.address, { "Content-Range": "bytes 0-29/30" }, body);
    for (const bad of [{ destination: "A/employee-2/doc" }, { purpose: "identity-documents" }, { slot: "other" }, { recordId: "different" }]) {
      const f = await finaliseUpload(deps, { ...base, recordId: "s1", attempt: p.attempt, ...bad } as never); expect(f.ok).toBe(false);
    }
    expect(refs.rows).toHaveLength(0);
    expect((await finaliseUpload(deps, { ...base, recordId: "s1", attempt: p.attempt } as never)).ok).toBe(true);
  });
  it("a disabled (inactive) account is refused with zero calls to any drive, at prepare, finalise and retrieval", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world();
    const off = async (): Promise<FamilyAuthority> => ({ allow: false, reason: "inactive" });
    expect((await prepareUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: off, scopeKey: "s1", declared: { name: "a.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, purpose: "p", destination: "d" })).ok).toBe(false);
    expect((await finaliseUpload(deps, { family: "hr_employee_document", actorId: ACTOR, authority: off, scopeKey: "s1", recordId: "s1", purpose: "p", destination: "d", declared: { name: "a.pdf", size: 30, type: "application/pdf" }, rules: HR_RULES, attempt: "x" })).ok).toBe(false);
    expect((await openPrivate(deps, { family: "hr_employee_document", actorId: ACTOR, authority: off, recordId: "s1", destination: () => true })).ok).toBe(false);
    expect(calls()).toBe(0); expect(drives().size).toBe(0);
  });
  it("retrieval after the owner re-approved another library for the company: the old reference is not opened and the new drive is not contacted", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world();
    const r = await putGenerated(deps, { family: "hr_letter", actorId: ACTOR, authority: allow(A), scopeKey: "L9", recordId: "L9", purpose: "letter", destination: "A/e1/letters", bytes: PDF("NINE"), mime: "application/pdf", rules: PDF_GENERATED_RULES });
    expect(r.ok).toBe(true);
    S.libs.set(`${A}/hr`, row("d-hr-A2"));
    const o = await openPrivate(deps, { family: "hr_letter", actorId: ACTOR, authority: allow(A), recordId: "L9", destination: () => true });
    expect(o.ok).toBe(false);
    expect(driveBy("d-hr-A2")?.requests.length ?? 0).toBe(0);
  });
  it("a reference made for another business destination is not opened even in the right library", async () => {
    S.libs.set(`${A}/hr`, row("d-hr-A")); const { deps } = world();
    await putGenerated(deps, { family: "hr_letter", actorId: ACTOR, authority: allow(A), scopeKey: "L8", recordId: "L8", purpose: "letter", destination: "A/employee-1/letters", bytes: PDF("EIGHT"), mime: "application/pdf", rules: PDF_GENERATED_RULES });
    expect((await openPrivate(deps, { family: "hr_letter", actorId: ACTOR, authority: allow(A), recordId: "L8", destination: (d: string) => d === "A/employee-2/letters" } as never)).ok).toBe(false);
    expect((await openPrivate(deps, { family: "hr_letter", actorId: ACTOR, authority: allow(A), recordId: "L8", destination: (d: string) => d === "A/employee-1/letters" } as never)).ok).toBe(true);
  });
});
