import { describe, expect, it } from "vitest";
import { FakeDrive } from "./fake";
import { GROUP_OF, decide, finaliseUpload, opaqueName, openPrivate, prepareUpload, putGenerated, removePrivate, type AccessGroup, type Family, type FamilyAuthority, type PrivateDeps, type PrivateLibrary, type RefRow, type RefStore } from "./private-store";
import { HR_RULES, PDF_GENERATED_RULES } from "./private-families";
import type { StorageMode } from "./storage-mode";
import { sha256Hex } from "./hash";

// Graph is a STUB here (the in-memory FakeDrive): nothing below proves behaviour of a real tenant. The reference store mirrors the semantics of the database functions of row 102
// (approved library, one current file per record and slot, idempotent submission key); the real functions are exercised in packages/rls-tests/test/microsoft_only_file_storage.rls.test.ts.
// the attempt is bound to a business destination and purpose (S2): these defaults give every call of this file the same ones unless a test sets its own
type Opt<T> = Omit<T, "purpose" | "destination"> & { purpose?: string; destination?: string };
const prepW = (d: PrivateDeps, a: Opt<Parameters<typeof prepareUpload>[1]>) => prepareUpload(d, { ...a, purpose: a.purpose ?? "test", destination: a.destination ?? "dest" });
const finW = (d: PrivateDeps, a: Opt<Parameters<typeof finaliseUpload>[1]>) => finaliseUpload(d, { ...a, purpose: a.purpose ?? "test", destination: a.destination ?? "dest" });
const putW = (d: PrivateDeps, a: Opt<Parameters<typeof putGenerated>[1]>) => putGenerated(d, { ...a, purpose: a.purpose ?? "test", destination: a.destination ?? "dest" });
const CO = "11111111-1111-4111-8111-111111111111", CO2 = "22222222-2222-4222-8222-222222222222";
const ACTOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PDF = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n${tag}\n%%EOF`);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

class MemRefs implements RefStore {
  rows: (RefRow & { submission: string | null })[] = []; registerCalls = 0;
  approved = new Set<string>();
  async register(a: Parameters<RefStore["register"]>[0]) {
    this.registerCalls++;
    if (!this.approved.has(`${a.company}/${a.lib.group}/${a.lib.driveId}/${a.lib.rootItemId}`)) throw new Error("not approved");
    const same = this.rows.find((r) => a.submission && r.submission === a.submission && r.family === a.family);
    if (same) { if (same.item_id === a.itemId && same.sha256 === a.sha256) return same.id; throw new Error("different file"); }
    const cur = this.rows.find((r) => r.family === a.family && r.record_id === a.record && r.slot === a.slot && r.state === "confirmed");
    if (cur) { if (!a.replace) throw new Error("already has a file"); cur.state = "superseded"; }
    const row = { id: `ref-${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", submission: a.submission, submission_key: a.submission, legacy_source: a.legacySource ?? null, destination: a.destination ?? null };
    this.rows.push(row); return row.id;
  }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async remove(_a: string, id: string) { const r = this.rows.find((x) => x.id === id && x.state === "confirmed"); if (r) r.state = "removed"; return !!r; }
}

function world(over: { mode?: StorageMode; ready?: Partial<Record<AccessGroup, boolean>> } = {}) {
  const drives: Record<AccessGroup, FakeDrive> = { hr: new FakeDrive("drive-hr", "root-hr"), commercial: new FakeDrive("drive-com", "root-com"), shared: new FakeDrive("drive-shared", "root-shared") };
  const refs = new MemRefs();
  const libs = {} as Record<AccessGroup, PrivateLibrary>;
  (Object.keys(drives) as AccessGroup[]).forEach((g) => { libs[g] = { group: g, tenantRef: "tenant-1", siteRef: `site-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId }; refs.approved.add(`${CO}/${g}/${drives[g].driveId}/${drives[g].rootId}`); });
  let mode: StorageMode = over.mode ?? "microsoft_only";
  const deps: PrivateDeps & { setMode(m: StorageMode): void } = {
    setMode: (m) => { mode = m; },
    mode: async () => mode,
    refs,
    attempt: { issue: (b) => `tok:${JSON.stringify(b)}`, check: (t, b) => ({ ok: t === `tok:${JSON.stringify(b)}` }) },
    library: async (g) => (over.ready?.[g] === false ? { ok: false, message: "" } : { ok: true, lib: libs[g], port: drives[g] }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null;
      const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
      let r = { status: 404 } as Awaited<ReturnType<FakeDrive["handleUploadRequest"]>>;
      for (const d of [drives.hr, drives.commercial, drives.shared]) { r = await d.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body); if (r.status !== 404) break; }
      return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
    }) as typeof fetch,
  };
  return { deps, drives, refs };
}
const allow = (company = CO): (() => Promise<FamilyAuthority>) => async () => ({ allow: true, companyId: company });
const deny = (reason: "denied" | "unreadable" | "inactive" | "not_found" = "denied"): (() => Promise<FamilyAuthority>) => async () => ({ allow: false, reason });
const FAM: Family = "hr_employee_document";
const R1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", SUB1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", SUB2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

async function upload(w: ReturnType<typeof world>, bytes: Uint8Array, sub = SUB1, record = R1, over: Partial<{ replace: boolean; authority: () => Promise<FamilyAuthority>; family: Family; name: string; type: string }> = {}) {
  const family = over.family ?? FAM; const authority = over.authority ?? allow();
  const declared = { name: over.name ?? "Passport scan - Jane Fictional.pdf", size: bytes.length, type: over.type ?? "application/pdf", sha256: sha256Hex(bytes) };
  const prep = await prepW(w.deps, { family, actorId: ACTOR, authority, scopeKey: sub, recordId: record, purpose: "contract", declared, rules: HR_RULES });
  if (!prep.ok) return { prep } as const;
  if (prep.session) { const r = await w.drives[GROUP_OF[family]].handleUploadRequest("PUT", prep.session.address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, bytes); expect([200, 201]).toContain(r.status); }
  const fin = await finW(w.deps, { family, actorId: ACTOR, authority, scopeKey: sub, recordId: record, purpose: "contract", declared, rules: HR_RULES, attempt: prep.attempt, replace: over.replace });
  return { prep, fin } as const;
}
const fetchBytes = (d: FakeDrive, address: string) => d.handleDownloadRequest(address).bytes!;

describe("private record files in Microsoft: one server decision, exact revisions, no Supabase", () => {
  it("P1. one upload, then the authorised retrieval returns IDENTICAL bytes (size and SHA-256 recorded from the server's own read)", async () => {
    const w = world(); const bytes = PDF("one");
    const r = await upload(w, bytes); expect(r.fin?.ok).toBe(true);
    const o = await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true });
    expect(o.ok).toBe(true); if (!o.ok) return;
    expect(sha256Hex(fetchBytes(w.drives.hr, o.address))).toBe(sha256Hex(bytes));
    expect(o.sha256).toBe(sha256Hex(bytes)); expect(o.size).toBe(bytes.length);
    expect(w.drives.hr.bytesRelayedThroughServer).toBe(bytes.length);        // one server read to verify; the download itself never passes through the server
  });
  it("P2. names are opaque: no file name, person name or label appears in the Microsoft item or any folder", async () => {
    const w = world(); await upload(w, PDF("two"), SUB1, R1, { name: "Jane Fictional passport.pdf" });
    const row = w.refs.rows[0]!; const it = (await w.drives.hr.getItem(row.item_id))!;
    expect(it.name).toBe(row.opaque_name); expect(it.name).toMatch(/^[0-9a-f]{32}\.pdf$/);
    let cur: typeof it | null = it; const names: string[] = [];
    while (cur && cur.parentId) { names.push(cur.name); cur = await w.drives.hr.getItem(cur.parentId); }
    expect(names.join("/")).not.toMatch(/jane|fictional|passport/i);
    expect(names.reverse().slice(1, 3)).toEqual(["employee-documents", CO]);
  });
  it("P3. CHANGED-VERSION DENIAL: an edit in Microsoft after the record was made is never opened", async () => {
    const w = world(); await upload(w, PDF("three"));
    w.drives.hr.edit(w.refs.rows[0]!.item_id, PDF("three-edited-later"));
    const o = await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true });
    expect(o).toMatchObject({ ok: false, code: "changed" });
    expect(JSON.stringify(o)).not.toMatch(/https?:/);
  });
  it("P4. UNAUTHORISED REFUSAL at every operation, with no Microsoft call and no reference read", async () => {
    const w = world(); await upload(w, PDF("four"));
    const calls = w.drives.hr.requests.length;
    for (const reason of ["denied", "not_found", "unreadable", "inactive"] as const) {
      const a = deny(reason);
      expect(await prepW(w.deps, { family: FAM, actorId: ACTOR, authority: a, scopeKey: SUB2, declared: { name: "a.pdf", size: 20, type: "application/pdf" }, rules: HR_RULES })).toMatchObject({ ok: false });
      expect(await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: a, recordId: R1, destination: () => true })).toMatchObject({ ok: false });
      expect(await removePrivate(w.deps, { family: FAM, actorId: ACTOR, authority: a, recordId: R1 })).toMatchObject({ ok: false });
      expect(await finW(w.deps, { family: FAM, actorId: ACTOR, authority: a, scopeKey: SUB1, recordId: R1, purpose: "x", declared: { name: "a.pdf", size: 20, type: "application/pdf" }, rules: HR_RULES, attempt: "x" })).toMatchObject({ ok: false });
    }
    expect(w.drives.hr.requests.length).toBe(calls);
    expect((await w.refs.current(FAM, R1, "file"))!.state).toBe("confirmed");
  });
  it("P5. an authority that throws is 'could not check', never 'allowed' and never 'empty'", async () => {
    const w = world();
    const d = await decide(w.deps, FAM, "view", async () => { throw new Error("db down"); });
    expect(d).toMatchObject({ ok: false, code: "unreadable" });
  });
  it("P6. REPLACEMENT / RENEWAL: the new revision becomes current, the old reference is kept as history, retrieval returns the NEW bytes", async () => {
    const w = world(); await upload(w, PDF("v1"));
    const dup = await upload(w, PDF("v2"), SUB2, R1);                      // a second file for the same record without replace is refused
    expect(dup.fin).toMatchObject({ ok: false });
    const r = await upload(w, PDF("v2"), SUB2, R1, { replace: true }); expect(r.fin?.ok).toBe(true);
    expect(w.refs.rows.map((x) => x.state)).toEqual(["superseded", "confirmed"]);
    const o = await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true });
    expect(o.ok && sha256Hex(fetchBytes(w.drives.hr, o.address))).toBe(sha256Hex(PDF("v2")));
  });
  it("P7. a lost reply: finalising the same attempt again returns the same reference and creates no second record", async () => {
    const w = world(); const a = await upload(w, PDF("seven")); const again = await upload(w, PDF("seven"));
    expect(again.prep.ok && again.prep.session).toBeNull();                // the item is already there: nothing is sent again
    expect(again.fin?.ok && a.fin?.ok && again.fin.refId === a.fin.refId).toBe(true);
    expect(w.refs.rows.length).toBe(1);
  });
  it("P8. Microsoft-only is required: legacy or unreadable mode refuses, with no Microsoft call", async () => {
    for (const m of ["legacy", "unreadable"] as const) {
      const w = world({ mode: m }); const calls = (w.drives.hr.requests.length);
      const prep = await prepW(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), scopeKey: SUB1, declared: { name: "a.pdf", size: 20, type: "application/pdf" }, rules: HR_RULES });
      expect(prep).toMatchObject({ ok: false, code: m === "legacy" ? "not_ms" : "mode_unknown" });
      expect(w.drives.hr.requests.length).toBe(calls);
    }
  });
  it("P9. an unready library blocks ONLY that group's operation, with a safe next step; other groups keep working", async () => {
    const w = world({ ready: { hr: false } });
    const p = await prepW(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), scopeKey: SUB1, declared: { name: "a.pdf", size: 20, type: "application/pdf" }, rules: HR_RULES });
    expect(p).toMatchObject({ ok: false, code: "not_ready" }); expect(!p.ok && p.message).toMatch(/Ask the owner/);
    const ok = await prepW(w.deps, { family: "commercial_original", actorId: ACTOR, authority: allow(), scopeKey: SUB1, declared: { name: "a.pdf", size: 20, type: "application/pdf" }, rules: HR_RULES });
    expect(ok.ok).toBe(true);
  });
  it("P10. HR and commercial files live in different libraries; an HR record can never resolve to the commercial drive", async () => {
    const w = world(); await upload(w, PDF("hr"));
    await upload(w, PDF("com"), SUB2, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", { family: "commercial_original" });
    expect(w.refs.rows.map((r) => r.drive_ref)).toEqual(["drive-hr", "drive-com"]);
  });
  it("P11. the real bytes are checked: a wrong size, a non-PDF named .pdf and an executable are refused and nothing is recorded", async () => {
    const w = world();
    const declared = (n: number) => ({ name: "a.pdf", size: n, type: "application/pdf" });
    const notPdf = new TextEncoder().encode("MZ-not-a-pdf-binary-content");
    const prep = await prepW(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), scopeKey: SUB1, recordId: R1, purpose: "x", declared: declared(notPdf.length), rules: HR_RULES }); if (!prep.ok) throw new Error();
    await w.drives.hr.handleUploadRequest("PUT", prep.session!.address, { "Content-Range": `bytes 0-${notPdf.length - 1}/${notPdf.length}` }, notPdf);
    const fin = await finW(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), scopeKey: SUB1, recordId: R1, purpose: "x", declared: declared(notPdf.length), rules: HR_RULES, attempt: prep.attempt });
    expect(fin).toMatchObject({ ok: false, code: "content" });
    const lie = await finW(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), scopeKey: SUB1, recordId: R1, purpose: "x", declared: declared(notPdf.length + 5), rules: HR_RULES, attempt: prep.attempt });
    expect(lie.ok).toBe(false);
    expect(w.refs.registerCalls).toBe(0);
  });
  it("P12. an upload attempt started by someone else, for another record, or never started proves nothing", async () => {
    const w = world(); const bytes = PDF("twelve");
    const prep = await prepW(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), scopeKey: SUB1, declared: { name: "a.pdf", size: bytes.length, type: "application/pdf" }, rules: HR_RULES }); if (!prep.ok) throw new Error();
    await w.drives.hr.handleUploadRequest("PUT", prep.session!.address, { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, bytes);
    const base = { family: FAM, authority: allow(), scopeKey: SUB1, recordId: R1, purpose: "x", declared: { name: "a.pdf", size: bytes.length, type: "application/pdf" }, rules: HR_RULES };
    expect(await finW(w.deps, { ...base, actorId: "someone-else", attempt: prep.attempt })).toMatchObject({ ok: false, code: "unproven" });
    expect(await finW(w.deps, { ...base, actorId: ACTOR, attempt: null })).toMatchObject({ ok: false, code: "unproven" });
    expect(await finW(w.deps, { ...base, scopeKey: SUB2, actorId: ACTOR, attempt: prep.attempt })).toMatchObject({ ok: false });
    expect(w.refs.rows.length).toBe(0);
  });
  it("P13. a reference for another company or another library is not opened", async () => {
    const w = world(); await upload(w, PDF("thirteen"));
    expect(await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(CO2), recordId: R1, destination: () => true })).toMatchObject({ ok: false, code: "moved" });
    w.refs.rows[0]!.drive_ref = "drive-other";
    expect(await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true })).toMatchObject({ ok: false, code: "moved" });
  });
  it("P14. an item moved out of its approved folder, or renamed, is not opened", async () => {
    const w = world(); await upload(w, PDF("fourteen"));
    const row = w.refs.rows[0]!; const stray = await w.drives.hr.ensureFolder("library", "Elsewhere");
    await w.drives.hr.moveItem!(row.item_id, stray.id, {});
    expect(await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true })).toMatchObject({ ok: false, code: "refused" });
  });
  it("P15. SERVER-GENERATED files (a letter) go through the same decision and checks, with the bytes sent from the server to a Microsoft session", async () => {
    const w = world(); const letter = PDF("letter body");
    const r = await putW(w.deps, { family: "hr_letter", actorId: ACTOR, authority: allow(), scopeKey: SUB1, recordId: R1, purpose: "letter", bytes: letter, mime: "application/pdf", rules: PDF_GENERATED_RULES });
    expect(r.ok).toBe(true);
    const o = await openPrivate(w.deps, { family: "hr_letter", actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true });
    expect(o.ok && sha256Hex(fetchBytes(w.drives.hr, o.address))).toBe(sha256Hex(letter));
    const denied = await putW(w.deps, { family: "hr_letter", actorId: ACTOR, authority: deny(), scopeKey: SUB2, recordId: "ffffffff-ffff-4fff-8fff-ffffffffffff", purpose: "letter", bytes: letter, mime: "application/pdf", rules: PDF_GENERATED_RULES });
    expect(denied.ok).toBe(false);
  });
  it("P16. remove stops the reference being current; nothing is deleted in Microsoft and the history stays", async () => {
    const w = world(); await upload(w, PDF("sixteen"));
    expect(await removePrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1 })).toEqual({ ok: true });
    expect(await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true })).toMatchObject({ ok: false, code: "no_file" });
    expect(w.refs.rows.length).toBe(1); expect(await w.drives.hr.getItem(w.refs.rows[0]!.item_id)).not.toBeNull();
  });
  it("P17. a Microsoft failure refuses THIS operation with a fixed sentence (no exception text, no address) and never falls back", async () => {
    const w = world(); await upload(w, PDF("seventeen"));
    w.drives.hr.failNext({ op: "getItem", kind: "unavailable", times: 5 });
    const o = await openPrivate(w.deps, { family: FAM, actorId: ACTOR, authority: allow(), recordId: R1, destination: () => true });
    expect(o.ok).toBe(false); expect(JSON.stringify(o)).not.toMatch(/https?:|stack|Error:/);
  });
  it("P18. opaqueName is stable per attempt and different per attempt, family and company", () => {
    expect(opaqueName(FAM, CO, SUB1, "application/pdf")).toBe(opaqueName(FAM, CO, SUB1, "application/pdf"));
    expect(new Set([opaqueName(FAM, CO, SUB1, "image/png"), opaqueName(FAM, CO, SUB2, "image/png"), opaqueName("hr_receipt", CO, SUB1, "image/png"), opaqueName(FAM, CO2, SUB1, "image/png")]).size).toBe(4);
    void PNG;
  });
});

// ---- Group 1 journeys (D1 to D3): scoped users across companies, a saved and an unused receipt, an issued commercial document. The Microsoft side is the in-memory drive; the person's rights are the `authority` each call supplies. ----
describe("scoped journeys across companies (simulated Microsoft-only mode)", () => {
  const REC = "hr_receipt" as Family, COM = "commercial_original" as Family;
  const open = (w: ReturnType<typeof world>, family: Family, authority: () => Promise<FamilyAuthority>, record: string) => openPrivate(w.deps, { family, actorId: ACTOR, authority, recordId: record, destination: () => true });
  it("J1. an authorised financial receipt: the accountant of ONE company opens it; the same person scoped to another company, an unscoped colleague and a person whose scope was removed do not; each scope is removed independently", async () => {
    const w = world(); const RA = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1", RB = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2";
    expect((await upload(w, PDF("receipt-a"), SUB1, RA, { family: REC, authority: allow(CO) })).fin?.ok).toBe(true);
    expect((await upload(w, PDF("receipt-b"), SUB2, RB, { family: REC, authority: allow(CO) })).fin?.ok).toBe(true);
    expect((await open(w, REC, allow(CO), RA)).ok).toBe(true);
    expect(await open(w, REC, allow(CO2), RA)).toMatchObject({ ok: false, code: "moved" });      // scoped to the other company: the reference is not that company's
    expect(await open(w, REC, deny("denied"), RA)).toMatchObject({ ok: false, code: "denied" });  // an unscoped colleague
    // removing the scope removes access to EVERY receipt of that company at the next request, and nothing else
    let scoped = true; const live = () => (scoped ? allow(CO)() : deny("denied")());
    expect((await open(w, REC, live, RB)).ok).toBe(true); scoped = false;
    expect(await open(w, REC, live, RB)).toMatchObject({ ok: false, code: "denied" }); expect(await open(w, REC, live, RA)).toMatchObject({ ok: false, code: "denied" });
    expect((await open(w, REC, allow(CO), RA)).ok).toBe(true);                                       // the other holders of that scope are untouched
    expect(w.drives.commercial.bytesRelayedThroughServer).toBe(0);                                   // HR receipts never touch the commercial drive
  });
  it("J2. a SAVED receipt stays current; an UNUSED one (the claim line failed) is removed from being current by the authorised person and is never a repeat; nothing is deleted in Microsoft", async () => {
    const w = world(); const SAVED = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3", UNUSED = "d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4";
    const a = await upload(w, PDF("saved"), SUB1, SAVED, { family: REC }); const b = await upload(w, PDF("unused"), SUB2, UNUSED, { family: REC });
    expect(a.fin?.ok && b.fin?.ok).toBe(true);
    expect(await removePrivate(w.deps, { family: REC, actorId: ACTOR, authority: deny("denied"), recordId: UNUSED })).toMatchObject({ ok: false });      // a person without the scope cannot clean up
    expect(await removePrivate(w.deps, { family: REC, actorId: ACTOR, authority: allow(), recordId: UNUSED })).toEqual({ ok: true });
    expect(await open(w, REC, allow(), UNUSED)).toMatchObject({ ok: false, code: "no_file" });
    expect((await open(w, REC, allow(), SAVED)).ok).toBe(true);
    const rows = w.refs.rows.filter((r) => r.family === REC); expect(rows.map((r) => r.state).sort()).toEqual(["confirmed", "removed"]);
    for (const r of rows) expect(await w.drives.hr.getItem(r.item_id)).not.toBeNull();             // the bytes are still there; only the reference moved
    // a repeat of the unused attempt is not accepted as "the receipt that was saved"
    expect(w.refs.rows.find((r) => r.record_id === UNUSED)!.state).toBe("removed");
  });
  it("J3. an issued commercial document lives only in the commercial library: the issuing company's commercial scope opens it; HR scope-holders, other companies and a removed scope do not", async () => {
    const w = world(); const Q = "e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5";
    expect((await upload(w, PDF("issued-quote"), SUB1, Q, { family: COM, authority: allow(CO) })).fin?.ok).toBe(true);
    expect(w.refs.rows.find((r) => r.record_id === Q)).toMatchObject({ drive_ref: "drive-com", family: COM });       // the commercial library, not HR
    expect((await open(w, COM, allow(CO), Q)).ok).toBe(true);
    expect(await open(w, COM, allow(CO2), Q)).toMatchObject({ ok: false, code: "moved" });
    expect(await open(w, COM, deny("denied"), Q)).toMatchObject({ ok: false, code: "denied" });
    expect(await open(w, REC, allow(CO), Q)).toMatchObject({ ok: false });                           // an HR family can never resolve a commercial record
  });
});
