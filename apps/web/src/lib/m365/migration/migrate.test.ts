import { beforeEach, describe, expect, it } from "vitest";
import { FakeDrive } from "../fake";
import { sha256Hex } from "../hash";
import type { AccessGroup, Family, PrivateLibrary, RefRow, RefStore } from "../private-store";
import { MemoryCheckpoints, migrate, StageCrash, type MigrationDeps, type MigrationRow } from "./migrate";
import { factsFromRows } from "./record-facts.fixture";

// REHEARSAL on synthetic fixtures only: the old store is an in-memory read-only map, Microsoft is the FakeDrive stub. None of this is evidence about a real tenant.
const C = "11111111-1111-4111-8111-111111111111", C2 = "33333333-3333-4333-8333-333333333333";
const text = (s: string, n = 600) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${s}`)); return b; };

class Refs implements RefStore {
  rows: (RefRow & { legacy: string | null })[] = []; registers = 0; destinations: (string | null | undefined)[] = []; failRegister = false;
  async register(a: Parameters<RefStore["register"]>[0]) {
    this.registers++; this.destinations.push(a.destination);
    if (this.failRegister) throw new Error("db down");
    const dup = this.rows.find((r) => a.legacySource && r.legacy === a.legacySource);
    if (dup) { if (dup.state === "confirmed" && dup.company_id === a.company && dup.family === a.family && dup.record_id === a.record && dup.slot === a.slot && dup.purpose === a.purpose && (dup.destination ?? null) === (a.destination ?? null) && dup.item_id === a.itemId && dup.version_id === a.versionId && dup.sha256 === a.sha256) return dup.id; throw new Error("different mapping"); }     // idempotent by legacy_source for the EXACT mapping only, as the SQL function is
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", legacy: a.legacySource ?? null, legacy_source: a.legacySource ?? null, destination: a.destination ?? null } as RefRow & { legacy: string | null };
    this.rows.push(row); return row.id;
  }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async bySource(k: string) { return this.rows.find((x) => x.legacy === k && x.state === "confirmed") ?? null; }
  async remove() { return false; }
}
let drives: Record<AccessGroup, FakeDrive>; let refs: Refs; let old: Map<string, Uint8Array>; let reads: string[]; let rows: MigrationRow[]; let cp: MemoryCheckpoints;
let access = true; let libraryReady = true;
const row = (i: number, over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `employee-documents/${C}/e${i}/visa/f${i}.pdf`, module: "People & HR", family: "hr_employee_document", companyId: C, recordId: `00000000-0000-4000-8000-00000000000${i}`, purpose: "visa", mime: "application/pdf", bucket: "employee-documents", path: `${C}/e${i}/visa/f${i}.pdf`, state: "live", ...over });
const deps = (o: Partial<MigrationDeps> = {}): MigrationDeps => ({
  source: { read: async (b, p) => { reads.push(`${b}/${p}`); return old.get(`${b}/${p}`) ?? null; } },
  refs, checkpoints: cp, actorId: "migration-actor",
  library: async (g) => libraryReady ? ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId } as PrivateLibrary, port: drives[g] }) : { ok: false, message: "not configured" },
  fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
    const r = await drives.hr.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body);
    return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
  }) as typeof fetch,
  accessPolicy: () => (access ? { readers: ["grp-1"] } : null),
  recordFacts: factsFromRows(() => rows),
  ...o,
});
const fix = (n: number) => { for (let i = 1; i <= n; i++) { const r = row(i); rows.push(r); old.set(`${r.bucket}/${r.path}`, text(`file ${i}`)); } };

beforeEach(() => {
  drives = { hr: new FakeDrive("d-hr", "root-hr"), commercial: new FakeDrive("d-com", "root-com"), shared: new FakeDrive("d-sh", "root-sh") };
  for (const d of Object.values(drives)) d.setPermissions(d.rootId, { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
  refs = new Refs(); old = new Map(); reads = []; rows = []; cp = new MemoryCheckpoints(); access = true; libraryReady = true;
});

describe("migration rehearsal (synthetic fixtures; FakeDrive stub)", () => {
  it("D1. a DRY RUN reads the old store and the references but writes nothing anywhere, and reports what it would copy by module and company", async () => {
    fix(3); rows.push(row(4, { companyId: C2, path: `${C2}/e4/visa/f4.pdf`, key: `employee-documents/${C2}/e4/visa/f4.pdf`, module: "People & HR (other)" })); old.set(`${rows[3]!.bucket}/${rows[3]!.path}`, text("x"));
    const rep = await migrate(deps(), rows);
    expect(rep.mode).toBe("dry-run"); expect(rep.totals).toEqual({ would_copy: 4 });
    expect(rep.byCompany[C]).toEqual({ would_copy: 3 }); expect(rep.byCompany[C2]).toEqual({ would_copy: 1 }); expect(rep.retirementBlocked).toBe(true);
    expect(refs.registers).toBe(0); expect(drives.hr.requests.filter((r) => /upload|folder/i.test(r))).toEqual([]); expect(cp.map.size).toBe(0);
  });
  it("A1. APPLY copies, verifies length+digest+destination+version+access, then registers: identical bytes at the destination, the source untouched", async () => {
    fix(2); const before = new Map(old);
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ migrated: 2 }); expect(rep.retirementBlocked).toBe(false);
    for (const r of refs.rows) { const it = await drives.hr.getItem(r.item_id); expect(sha256Hex(await drives.hr.readVersion(it!.id, it!.versionId!, 1e6))).toBe(r.sha256); expect(r.legacy).toMatch(/^employee-documents\//); expect(r.opaque_name).toMatch(/^[0-9a-f]{32}\.pdf$/); }
    expect([...old.keys()].sort()).toEqual([...before.keys()].sort());                          // nothing deleted or renamed in the old store (the port cannot)
  });
  it("A2. running it AGAIN is a success that adds no row and no copy (idempotent), and re-verifies the existing reference", async () => {
    fix(2); await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    const items = drives.hr.requests.filter((r) => r.startsWith("upload.PUT")).length;
    const again = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(again.totals).toEqual({ already_migrated: 2 }); expect(refs.rows).toHaveLength(2); expect(drives.hr.requests.filter((r) => r.startsWith("upload.PUT")).length).toBe(items);
  });
  it("I1. INTERRUPTED after the copy: a re-run resumes, reuses the copy (no second item), verifies and registers once", async () => {
    fix(1); let n = 0;
    await expect(migrate(deps({ onStage: (_k, s) => { if (s === "copied" && ++n === 1) throw new Error("power cut"); } }), rows, { apply: true, listing: rows.map((r) => r.key) })).rejects.toBeInstanceOf(StageCrash);
    expect(refs.rows).toHaveLength(0); expect(cp.get(rows[0]!.key)?.stage).toBe("copied");
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ migrated: 1 }); expect(refs.rows).toHaveLength(1);
    const folder = await drives.hr.getItem(refs.rows[0]!.item_id); const kids = await drives.hr.listChildren(folder!.parentId!, null); expect(kids.items).toHaveLength(1);
  });
  it("I2. INTERRUPTED between verify and register: nothing is referenced yet; the re-run registers once", async () => {
    fix(1);
    await expect(migrate(deps({ onStage: (_k, s) => { if (s === "verified") throw new Error("crash"); } }), rows, { apply: true, listing: rows.map((r) => r.key) })).rejects.toBeInstanceOf(StageCrash);
    expect(refs.rows).toHaveLength(0);
    expect((await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ migrated: 1 }); expect(refs.rows).toHaveLength(1);
  });
  it("M1. DIGEST MISMATCH: the destination holds different bytes (same length): NO reference, source untouched, retirement blocked, and a re-run does not 'fix' it by replacing", async () => {
    fix(1);
    await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) }); const it0 = await drives.hr.getItem(refs.rows[0]!.item_id);
    refs.rows = []; cp = new MemoryCheckpoints();                                               // pretend the reference was never made; the copy is then altered in Microsoft
    drives.hr.edit(it0!.id, text("TAMPERED"));
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ mismatch: 1 }); expect(refs.rows).toHaveLength(0); expect(rep.retirementBlocked).toBe(true); expect(rep.blockers).toContain("mismatch");
    expect(cp.get(rows[0]!.key)?.stage).toBe("blocked");
  });
  it("M2. a destination that went MISSING or is the wrong place (a folder or a foreign drive) never registers", async () => {
    fix(1);
    const wrap = (f: (it: import("../types").CloudItem | null) => import("../types").CloudItem | null) => deps({ library: async (g) => { const l = await deps().library(g, C); return l.ok ? { ...l, port: new Proxy(l.port, { get: (t, k) => (k === "getItem" ? async (id: string) => f(await t.getItem(id)) : (t as never)[k]) }) as never } : l; } });
    expect((await migrate(wrap(() => null), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ destination_wrong: 1 });
    expect((await migrate(wrap((it) => (it ? { ...it, driveId: "someone-elses-drive" } : it)), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ destination_wrong: 1 });
    expect((await migrate(wrap((it) => (it ? { ...it, isShortcut: true } : it)), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ destination_wrong: 1 });
    expect(refs.rows).toHaveLength(0);
  });
  it("S1. an access proof that fails blocks the row: copied but not registered", async () => {
    fix(1); access = false;
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ access_unproven: 1 }); expect(refs.rows).toHaveLength(0);
    access = true; expect((await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ migrated: 1 });     // fixed access: the same copy is reused and verified
  });
  it("L1. LOST REPLY on the upload (it landed, the answer was lost): the re-run finds the copy by its opaque name and finishes with no duplicate", async () => {
    fix(1); drives.hr.failNextUpload({ method: "PUT", kind: "network", times: 3, lostReply: true });
    const first = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(["migrated", "retry"]).toContain(first.rows[0]!.outcome);
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(refs.rows).toHaveLength(1); expect(["migrated", "already_migrated"]).toContain(rep.rows[0]!.outcome);
    const it = await drives.hr.getItem(refs.rows[0]!.item_id); expect((await drives.hr.listChildren(it!.parentId!, null)).items).toHaveLength(1);
  });
  it("T1. a STALE upload session / refused upload is a 'retry' with a fixed word, registers nothing, and works on the next run", async () => {
    fix(1); drives.hr.failNextUpload({ method: "PUT", kind: "status", status: 404, times: 1 });
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ retry: 1 }); expect(rep.rows[0]!.detail).toBe("upload_expired"); expect(JSON.stringify(rep.rows.map((r) => r.detail))).not.toMatch(/secret|http/i); expect(refs.rows).toHaveLength(0);
    expect((await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ migrated: 1 });
  });
  it("U1. a MISSING destination configuration blocks the row with 'library_unready' and writes nothing; no other copy is tried", async () => {
    fix(2); libraryReady = false;
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ library_unready: 2 }); expect(refs.rows).toHaveLength(0); expect(drives.commercial.requests).toEqual([]); expect(drives.shared.requests).toEqual([]);
  });
  it("D1. every migrated reference carries its business destination (row 102's register functions and the app's open check require it)", async () => {
    fix(1);
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ migrated: 1 });
    expect(refs.destinations).toEqual([`${C}/e1/visa`]);
  });
  it("R1. a REGISTRATION failure after a verified copy leaves no half-state: the re-run registers (the SQL is idempotent by legacy_source)", async () => {
    fix(1); refs.failRegister = true;
    expect((await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ retry: 1 });
    refs.failRegister = false; expect((await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) })).totals).toEqual({ migrated: 1 }); expect(refs.rows).toHaveLength(1);
  });
  it("C1. the inventory classes: absent original, orphan, removed, in-progress attempt and a SHARED path are reported, never copied, and each blocks retirement", async () => {
    fix(1);
    rows.push(row(2)); /* absent: not in the old store */
    rows.push(row(3, { state: "orphan" }), row(4, { state: "removed" }), row(5, { state: "in_progress" }));
    const a = row(6), b = row(7, { path: a.path, key: a.key }); rows.push(a, b); old.set(`${a.bucket}/${a.path}`, text("shared"));
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ migrated: 1, absent: 1, skipped_orphan: 1, skipped_removed: 1, skipped_in_progress: 1, skipped_shared: 2 });
    expect(rep.retirementBlocked).toBe(true); expect(refs.rows).toHaveLength(1);
  });
  it("N1. a record that already has a DIFFERENT current reference is never replaced by the migration", async () => {
    fix(1); await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    old.set(`${rows[0]!.bucket}/${rows[0]!.path}`, text("a newer legacy edit"));
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.totals).toEqual({ newer_reference_exists: 1 }); expect(refs.rows).toHaveLength(1);
  });
  it("W1. the old store is READ ONLY to the tool: only `read` is ever called and only for recorded originals", async () => {
    fix(2); rows.push(row(9, { state: "orphan" }));
    await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(new Set(reads)).toEqual(new Set(rows.slice(0, 2).map((r) => `${r.bucket}/${r.path}`)));       // the orphan is never even read
  });
  it("F1. an unexpected error surfaces as a fixed word, never exception text", async () => {
    fix(1);
    const rep = await migrate(deps({ source: { read: async () => { throw new Error("SECRET connection string at db.example.test"); } } }), rows);
    expect(rep.rows[0]).toEqual({ key: rows[0]!.key, module: "People & HR", companyId: C, outcome: "retry", detail: "unexpected" });
  });
});

// PACKAGE 6 (C): a migration must never report success for something it did not reconcile. These were written FIRST against the unchanged S2 code (see the failing-first log).
describe("P6-C. false migration success is blocked", () => {
  const A = "00000000-0000-4000-8000-0000000000a1";
  const letter = (key: string, over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `letters/${key}`, module: "People & HR", family: "hr_letter", companyId: C, recordId: A, purpose: "letters", mime: "application/pdf", bucket: "letters", path: key, state: "live", ...over });
  it("C1. two DIFFERENT source keys for identical letters sharing one record and slot are not one mapping: the second is a blocked conflict, never 'already migrated'", async () => {
    const one = letter(`${C}/e1/letters/1766000000000-a.pdf`), two = letter(`${C}/e1/letters/1766000000001-b.pdf`);
    const same = text("identical letter"); old.set(`${one.bucket}/${one.path}`, same); old.set(`${two.bucket}/${two.path}`, same);
    const rep = await migrate(deps(), [one, two], { apply: true, listing: [one.key, two.key] });
    expect(rep.totals.already_migrated ?? 0).toBe(0);
    expect(rep.rows.map((r) => r.outcome)).not.toContain("already_migrated");
    expect(rep.retirementBlocked).toBe(true);
    expect(refs.rows.filter((r) => r.record_id === A)).toHaveLength(0);                        // neither is copied until the owner decides which one is the record's file
  });
  it("C2. a DRY RUN reports the same ambiguity (it cannot say 'ready' for two keys that map to one record and slot)", async () => {
    const one = letter(`${C}/e1/letters/1766000000000-a.pdf`), two = letter(`${C}/e1/letters/1766000000001-b.pdf`);
    old.set(`${one.bucket}/${one.path}`, text("x")); old.set(`${two.bucket}/${two.path}`, text("x"));
    const rep = await migrate(deps(), [one, two]);
    expect(rep.totals.would_copy ?? 0).toBe(0); expect(rep.retirementBlocked).toBe(true);
  });
  it("C3. a letter path that belongs to ANOTHER company is not migrated under the declared company", async () => {
    const foreign = letter(`${C2}/e9/letters/1766000000000-x.pdf`);                               // declared company C, path owned by C2
    old.set(`${foreign.bucket}/${foreign.path}`, text("foreign"));
    const rep = await migrate(deps(), [foreign], { apply: true, listing: [foreign.key] });
    expect(refs.rows).toHaveLength(0); expect(drives.hr.requests.filter((r) => /upload/.test(r))).toEqual([]);
    expect(rep.rows[0]!.outcome).toBe("ownership_conflict"); expect(rep.retirementBlocked).toBe(true);
  });
  it("C4. a reference that was NOT made by this source key (another key, or a native upload with the same bytes) is never accepted as 'already migrated'", async () => {
    fix(1); await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    refs.rows[0]!.legacy = null; refs.rows[0]!.legacy_source = null;                                                                      // the same bytes are recorded, but not as THIS key's mapping
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(rep.rows[0]!.outcome).toBe("mapping_conflict"); expect(rep.retirementBlocked).toBe(true);
  });
  it("C5. a reference whose destination or purpose differs from what this source key implies is a blocked conflict (restart after registration re-reconciles everything)", async () => {
    fix(1); await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    refs.rows[0]!.purpose = "something-else";
    expect((await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) })).rows[0]!.outcome).toBe("mapping_conflict");
  });
});
