import { beforeEach, describe, expect, it } from "vitest";
import { FakeDrive } from "../fake";
import { sha256Hex } from "../hash";
import type { AccessGroup, Family, PrivateLibrary, RefRow, RefStore } from "../private-store";
import { parseRecordFacts } from "./inventory";
import { keyFingerprint } from "./validity";
import { MemoryCheckpoints, migrate, type MigrationDeps, type MigrationRow } from "./migrate";

// QA2-C: a private record is migrated only into the library its OWN bucket, family, record, company and parent allow. Synthetic fixtures; the old store is a read-only map and Microsoft is the FakeDrive stub.
const C = "11111111-1111-4111-8111-111111111111", E = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", REC = "00000000-0000-4000-8000-000000000001", OPP = "22222222-2222-4222-8222-222222222222", PROP = "44444444-4444-4444-8444-444444444444";
const pdf = (s: string, n = 600) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${s}`)); return b; };

class Refs implements RefStore {
  rows: (RefRow & { legacy: string | null; destination: string | null })[] = []; registers = 0; lie = false; tamper = "";
  async register(a: Parameters<RefStore["register"]>[0]) {
    this.registers++;
    const dup = this.rows.find((r) => a.legacySource && r.legacy === a.legacySource); if (dup) return dup.id;                       // the old fixture store: any source key already seen is "success"
    if (this.lie) return "r-lie";
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", legacy: a.legacySource ?? null, legacy_source: a.legacySource ?? null, destination: a.destination ?? null, submission_key: a.submission } as never;
    if (this.tamper) (row as Record<string, unknown>)[this.tamper] = this.tamper === "size_bytes" ? 1 : "tampered"; this.rows.push(row); return (row as { id: string }).id;
  }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async bySource(k: string) { return this.rows.find((x) => x.legacy === k && x.state === "confirmed") ?? null; }
  async remove() { return false; }
}
let drives: Record<AccessGroup, FakeDrive>; let refs: Refs; let old: Map<string, Uint8Array>; let cp: MemoryCheckpoints;
const uploads = () => Object.values(drives).reduce((n, d) => n + d.requests.filter((r) => r.startsWith("upload.PUT")).length, 0);
const deps = (rows: MigrationRow[], o: Partial<MigrationDeps> = {}): MigrationDeps => ({
  source: { read: async (b, p) => old.get(`${b}/${p}`) ?? null }, refs, checkpoints: cp, actorId: "migration-actor",
  library: async (g) => ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId } as PrivateLibrary, port: drives[g] }),
  fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
    let r = { status: 404 } as Awaited<ReturnType<FakeDrive["handleUploadRequest"]>>;
    for (const d of Object.values(drives)) { r = await d.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body); if (r.status !== 404) break; }
    return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
  }) as typeof fetch,
  accessPolicy: () => ({ readers: ["grp-1"] }),
  recordFacts: authFacts(),
  ...o,
});
type Auth = { family: Family; recordId: string; companyId: string; parentId: string; sourceKey: string; purpose: string; slot: string; restricted?: boolean };
let AUTH: Auth[] = [];
/** The owner's export from the OLD TABLES (each record's own stored path, purpose, restriction): built from AUTH, never from the inventory rows under test. */
const authFacts = (): NonNullable<MigrationDeps["recordFacts"]> => async (family, id) => { const a = AUTH.find((x) => x.family === family && x.recordId === id); return a ? ({ companyId: a.companyId, parentId: a.parentId, sourceKey: a.sourceKey, purpose: a.purpose, slot: a.slot, ...(a.restricted === undefined ? {} : { restricted: a.restricted }) } as never) : null; };
const letter = (over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `letters/${C}/${E}/first.pdf`, module: "People & HR", family: "hr_letter", companyId: C, recordId: REC, purpose: "letter", mime: "application/pdf", bucket: "letters", path: `${C}/${E}/first.pdf`, state: "live", ...over });
const put = (r: MigrationRow, bytes = pdf("letter")) => { old.set(`${r.bucket}/${r.path}`, bytes); return r; };
beforeEach(() => {
  drives = { hr: new FakeDrive("d-hr", "root-hr"), commercial: new FakeDrive("d-com", "root-com"), shared: new FakeDrive("d-sh", "root-sh") };
  for (const d of Object.values(drives)) d.setPermissions(d.rootId, { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
  refs = new Refs(); old = new Map(); cp = new MemoryCheckpoints();
});
const apply = (rows: MigrationRow[], o: Partial<MigrationDeps> = {}) => migrate(deps(rows, o), rows, { apply: true, listing: rows.map((r) => r.key) });


const PRJ = "55555555-5555-4555-8555-555555555555", PRIV = "00000000-0000-4000-8000-0000000000a1", WORK = "00000000-0000-4000-8000-0000000000a2", OPP2 = "66666666-6666-4666-8666-666666666666", COMM = "00000000-0000-4000-8000-0000000000b1", WKS = "00000000-0000-4000-8000-0000000000b2";
const U1 = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01", U2 = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02";
const row = (bucket: string, family: Family, rec: string, parent: string, name: string, over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `${bucket}/${C}/${parent}/${name}`, module: bucket === "proj-files" ? "Projects" : "Sales & CRM", family, companyId: C, recordId: rec, purpose: "document", mime: "application/pdf", bucket, path: `${C}/${parent}/${name}`, state: "live", ...over });
const auth = (r: MigrationRow, parent: string, restricted: boolean): Auth => ({ family: r.family, recordId: r.recordId, companyId: C, parentId: parent, sourceKey: r.key, purpose: r.purpose, slot: "file", restricted });
const privProj = () => row("proj-files", "proj_private_media", PRIV, PRJ, `${U1}-private-plan.pdf`);
const workProj = () => row("proj-files", "proj_working_file", WORK, PRJ, `${U2}-working-note.pdf`);
const commOpp = () => row("crm-files", "commercial_original", COMM, OPP2, `${U1}-signed-po.pdf`, { purpose: "purchase_order" });
const workOpp = () => row("crm-files", "crm_working_file", WKS, OPP2, `${U2}-site-photo-list.pdf`, { purpose: "proposal" });
const swapPaths = (a: MigrationRow, b: MigrationRow): [MigrationRow, MigrationRow] => [{ ...a, key: b.key, path: b.path }, { ...b, key: a.key, path: a.path }];

describe("QA2-C. a record is bound to its own original bucket and object key; a swapped inventory moves nothing", () => {
  const setup = (rows: [MigrationRow, string, boolean][]) => { AUTH = rows.map(([r, p, x]) => auth(r, p, x)); for (const [r] of rows) put(r, pdf(`bytes-of-${r.recordId}`)); };
  it("C0 (control). private Project media goes to the commercial library, the working file to the shared one, and Sales' commercial original and working file likewise", async () => {
    const a = privProj(), b = workProj(), c = commOpp(), d = workOpp();
    setup([[a, PRJ, true], [b, PRJ, false], [c, OPP2, true], [d, OPP2, false]]);
    const rep = await apply([a, b, c, d]); expect(rep.totals).toEqual({ migrated: 4 });
    for (const [r, drive] of [[a, "d-com"], [b, "d-sh"], [c, "d-com"], [d, "d-sh"]] as [MigrationRow, string][]) expect(await refs.bySource(r.key), r.key).toMatchObject({ family: r.family, drive_ref: drive });
  });
  for (const [label, mk] of [["Projects", () => [privProj(), workProj(), PRJ, true] as const], ["Sales", () => [commOpp(), workOpp(), OPP2, true] as const]] as const) {
    it(`C1. ${label}: the same two records with ONLY their paths and keys swapped in the inventory are refused in dry run and apply; nothing is uploaded or registered for them`, async () => {
      const [a, b, parent] = mk(); setup([[a, parent, true], [b, parent, false]]);
      const [sa, sb] = swapPaths(a, b); put(sa); put(sb);                                          // the old store holds both keys; only the inventory's claim is swapped
      const dry = await migrate(deps([sa, sb]), [sa, sb]); expect(dry.totals.would_copy ?? 0).toBe(0); expect(dry.totals.record_mismatch).toBe(2);
      const rep = await apply([sa, sb]); expect(rep.totals.migrated ?? 0).toBe(0); expect(rep.totals.record_mismatch).toBe(2);
      expect(uploads()).toBe(0); expect(refs.registers).toBe(0); expect(refs.rows).toHaveLength(0); expect(rep.retirementBlocked).toBe(true);
      // the valid control on a fresh target still routes each file to its own library
      refs = new Refs(); drives.hr = new FakeDrive("d-hr", "root-hr"); drives.commercial = new FakeDrive("d-com", "root-com"); drives.shared = new FakeDrive("d-sh", "root-sh");
      for (const d of Object.values(drives)) d.setPermissions(d.rootId, { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
      const ok = await apply([a, b]); expect(ok.totals).toEqual({ migrated: 2 }); expect((await refs.bySource(a.key))!.drive_ref).toBe("d-com"); expect((await refs.bySource(b.key))!.drive_ref).toBe("d-sh");
    });
  }
  it("C2. evidence that is missing, contradictory or ambiguous is refused before any transfer (no source, another source, a contradicting restriction, a different purpose, no restriction on a project file, no record at all)", async () => {
    const a = privProj(); put(a);
    const base = auth(a, PRJ, true);
    const cases: [string, Partial<Auth> | null][] = [
      ["no source key", { sourceKey: "" }], ["another object's key", { sourceKey: `proj-files/${C}/${PRJ}/${U2}-working-note.pdf` }],
      ["the record says working (not restricted)", { restricted: false }], ["no restriction recorded", { restricted: undefined }],
      ["another purpose", { purpose: "letter" }], ["another slot", { slot: "extra" }], ["another parent", { parentId: OPP2 }], ["no record at all", null],
    ];
    for (const [why, over] of cases) {
      AUTH = over === null ? [] : [{ ...base, ...over } as Auth];
      const dry = await migrate(deps([a]), [a]); const rep = await apply([a]);
      expect((dry.totals.would_copy ?? 0) + (rep.totals.migrated ?? 0), why).toBe(0);
      expect(["record_mismatch", "record_unproven"].some((o) => (rep.totals[o] ?? 0) === 1), why).toBe(true);
      expect(uploads(), why).toBe(0); expect(refs.registers, why).toBe(0);
    }
  });
  it("C3. a project row with the purpose letter is still refused (an HR purpose on a project record), and a purpose the record does not carry is never inferred", async () => {
    const a = privProj(); const bad = { ...a, purpose: "letter" }; put(bad); AUTH = [auth(a, PRJ, true)];
    const rep = await apply([bad]); expect(rep.totals.migrated ?? 0).toBe(0); expect(uploads()).toBe(0);
  });
  it("C4. after registering, a readback that names a different drive, site, tenant, item, revision, name or bytes is refused and nothing is reported as migrated", async () => {
    for (const field of ["drive_ref", "site_ref", "tenant_ref", "item_id", "version_id", "opaque_name", "sha256", "size_bytes"]) {
      refs = new Refs(); cp = new MemoryCheckpoints(); const a = privProj(); setup([[a, PRJ, true]]); refs.tamper = field;
      const rep = await apply([a]); expect(rep.totals.migrated ?? 0, field).toBe(0); expect(rep.totals.mapping_conflict, field).toBe(1); expect(rep.retirementBlocked, field).toBe(true);
    }
  });
  it("C5. the record export itself is strict: a missing field, both or neither key forms, a record listed twice, and two records claiming one original are refused when it is read", () => {
    const rec = (o: Record<string, unknown> = {}) => ({ family: "proj_private_media", recordId: PRIV, companyId: C, parentId: PRJ, sourceKey: "proj-files/a/b/c.pdf", purpose: "document", slot: "file", restricted: true, ...o });
    const doc = (...r: unknown[]) => JSON.stringify({ version: 1, records: r });
    expect(() => parseRecordFacts(doc(rec()))).not.toThrow();
    expect(() => parseRecordFacts(doc(rec({ purpose: undefined })))).toThrow(/purpose and slot/);
    expect(() => parseRecordFacts(doc(rec({ slot: undefined })))).toThrow(/purpose and slot/);
    expect(() => parseRecordFacts(doc(rec({ sourceKey: undefined })))).toThrow(/exactly one/);
    expect(() => parseRecordFacts(doc(rec({ sourceKeySha256: "a".repeat(64) })))).toThrow(/exactly one/);
    expect(() => parseRecordFacts(doc(rec({ sourceKey: "https://x/?token=1" })))).toThrow(/plain old/);
    expect(() => parseRecordFacts(doc(rec({ restricted: "yes" })))).toThrow(/true or false/);
    expect(() => parseRecordFacts(doc(rec(), rec()))).toThrow(/twice/);
    expect(() => parseRecordFacts(doc(rec(), rec({ recordId: WORK, family: "proj_working_file" })))).toThrow(/ambiguous/);
    expect(() => parseRecordFacts(doc(rec({ sourceKey: undefined, sourceKeySha256: keyFingerprint("proj-files/a/b/c.pdf") }), rec({ recordId: WORK, family: "proj_working_file" })))).toThrow(/ambiguous/);
  });
});
