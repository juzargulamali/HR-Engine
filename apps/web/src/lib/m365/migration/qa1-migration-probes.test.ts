import { beforeEach, describe, expect, it } from "vitest";
import { FakeDrive } from "../fake";
import { sha256Hex } from "../hash";
import type { AccessGroup, Family, PrivateLibrary, RefRow, RefStore } from "../private-store";
import { factOf } from "./record-facts.fixture";
import { MemoryCheckpoints, migrate, type MigrationDeps, type MigrationRow } from "./migrate";

// QA1-C: a private record is migrated only into the library its OWN bucket, family, record, company and parent allow. Synthetic fixtures; the old store is a read-only map and Microsoft is the FakeDrive stub.
const C = "11111111-1111-4111-8111-111111111111", E = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", REC = "00000000-0000-4000-8000-000000000001", OPP = "22222222-2222-4222-8222-222222222222", PROP = "44444444-4444-4444-8444-444444444444";
const pdf = (s: string, n = 600) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${s}`)); return b; };

class Refs implements RefStore {
  rows: (RefRow & { legacy: string | null; destination: string | null })[] = []; registers = 0; lie = false;
  async register(a: Parameters<RefStore["register"]>[0]) {
    this.registers++;
    const dup = this.rows.find((r) => a.legacySource && r.legacy === a.legacySource); if (dup) return dup.id;                       // the old fixture store: any source key already seen is "success"
    if (this.lie) return "r-lie";
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", legacy: a.legacySource ?? null, legacy_source: a.legacySource ?? null, destination: a.destination ?? null, submission_key: a.submission } as never;
    this.rows.push(row); return (row as { id: string }).id;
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
  // the authoritative record list (an independent export; the unchanged engine ignores it)
  recordFacts: async (family: Family, id: string) => { const r = rows.find((x) => x.family === family && x.recordId === id); return r ? factOf(r) : null; },
  ...o,
});
const letter = (over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `letters/${C}/${E}/first.pdf`, module: "People & HR", family: "hr_letter", companyId: C, recordId: REC, purpose: "letter", mime: "application/pdf", bucket: "letters", path: `${C}/${E}/first.pdf`, state: "live", ...over });
const put = (r: MigrationRow, bytes = pdf("letter")) => { old.set(`${r.bucket}/${r.path}`, bytes); return r; };
beforeEach(() => {
  drives = { hr: new FakeDrive("d-hr", "root-hr"), commercial: new FakeDrive("d-com", "root-com"), shared: new FakeDrive("d-sh", "root-sh") };
  for (const d of Object.values(drives)) d.setPermissions(d.rootId, { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
  refs = new Refs(); old = new Map(); cp = new MemoryCheckpoints();
});
const apply = (rows: MigrationRow[], o: Partial<MigrationDeps> = {}) => migrate(deps(rows, o), rows, { apply: true, listing: rows.map((r) => r.key) });

describe("QA1-C. a record is migrated only into the library its own bucket, family and parent allow", () => {
  it("C0 (control). a valid letter goes to the HR library, registers with the exact mapping and resolves by the ordinary lookup", async () => {
    const r = put(letter()); const rep = await apply([r]);
    expect(rep.totals).toEqual({ migrated: 1 });
    const ref = await refs.bySource(r.key); expect(ref).toMatchObject({ family: "hr_letter", record_id: REC, drive_ref: "d-hr" });
    expect(await refs.current("hr_letter", REC, "file")).toMatchObject({ id: ref!.id });
  });
  it("C1. the SAME private letter, with only its family changed to company_logo, is refused in the dry run and the apply: nothing reaches the shared drive", async () => {
    const r = put(letter({ family: "company_logo" }));
    const dry = await migrate(deps([r]), [r]); expect(dry.totals.would_copy ?? 0).toBe(0);
    const rep = await apply([r]); expect(rep.totals.migrated ?? 0).toBe(0);
    expect(uploads()).toBe(0); expect(refs.rows).toHaveLength(0); expect(refs.registers).toBe(0); expect(rep.retirementBlocked).toBe(true);
  });
  it("C2. unsupported combinations are refused BEFORE any byte is sent: bucket/family mismatch, no purpose, a type the family does not take, a foreign slot, a wrong shape, another company's or employee's record", async () => {
    const bad: [string, MigrationRow][] = [
      ["crm bucket, HR family", put({ ...letter(), key: `crm-files/${C}/${OPP}/x.pdf`, bucket: "crm-files", path: `${C}/${OPP}/x.pdf` })],
      ["letters, Sales family", put(letter({ family: "commercial_original" }))],
      ["no purpose", put(letter({ purpose: " " }))],
      ["a letter that is not a PDF", put(letter({ mime: "text/plain" }), new TextEncoder().encode("hello"))],
      ["a slot the family does not have", put(letter({ slot: "extra" }))],
      ["logo with a deep path", put({ ...letter({ family: "company_logo", mime: "image/png" }), key: `company-logos/${C}/a/b.png`, bucket: "company-logos", path: `${C}/a/b.png` })],
      ["another employee's record", put({ ...letter(), recordId: "00000000-0000-4000-8000-000000000002", path: `${C}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/first.pdf`, key: `letters/${C}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/first.pdf` })],
    ];
    for (const [why, r] of bad) {
      const facts = (family: string, id: string) => (id === REC ? { companyId: C, parentId: E, sourceKey: `letters/${C}/${E}/first.pdf`, purpose: "letter", slot: "file" } : null);       // the authoritative list knows only the real letter of employee E
      const rep = await apply([r], { recordFacts: async (f, i) => facts(f, i) });
      expect(rep.totals.migrated ?? 0, why).toBe(0); expect(uploads(), why).toBe(0); expect(refs.registers, why).toBe(0);
    }
  });
  it("C3. apply without a matching independent listing refuses INSIDE the engine (not only the CLI): nothing is read or copied", async () => {
    const r = put(letter()); const rep = await migrate(deps([r]), [r], { apply: true });
    expect(rep.totals.migrated ?? 0).toBe(0); expect(uploads()).toBe(0); expect(refs.registers).toBe(0); expect(rep.retirementBlocked).toBe(true);
    const rep2 = await migrate(deps([r]), [r], { apply: true, listing: ["letters/other.pdf"] });
    expect(rep2.totals.migrated ?? 0).toBe(0); expect(uploads()).toBe(0);
  });
  it("C4. FIXTURE STORE REUSE: a valid source migrated once, then its target record changed and rerun, is NOT reported migrated, copies nothing and leaves the first mapping untouched", async () => {
    const r = put(letter()); await apply([r]); const first = await refs.bySource(r.key); const up = uploads();
    const moved = { ...r, recordId: "00000000-0000-4000-8000-000000000009" };
    const rep = await apply([moved], { recordFacts: async () => ({ companyId: C, parentId: E, sourceKey: `letters/${C}/${E}/first.pdf`, purpose: "letter", slot: "file" }) });
    expect(rep.totals.migrated ?? 0).toBe(0); expect(rep.totals.already_migrated ?? 0).toBe(0); expect(uploads()).toBe(up);
    expect(await refs.current("hr_letter", moved.recordId, "file")).toBeNull(); expect((await refs.bySource(r.key))!.id).toBe(first!.id);
    expect(rep.retirementBlocked).toBe(true);
  });
  it("C5. a store that answers 'registered' without a CURRENT reference for exactly this mapping is never reported migrated", async () => {
    refs.lie = true; const r = put(letter()); const rep = await apply([r]);
    expect(rep.totals.migrated ?? 0).toBe(0); expect(rep.retirementBlocked).toBe(true);
  });
});
