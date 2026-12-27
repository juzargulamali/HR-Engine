import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeDrive } from "../fake";
import { sha256Hex } from "../hash";
import type { AccessGroup, Family, PrivateLibrary, RefRow, RefStore } from "../private-store";
import type { CloudFilePort } from "../types";
import { fixtureTarget, runCli } from "./cli";
import { MemoryCheckpoints, migrate, type MigrationDeps, type MigrationRow, type Report } from "./migrate";
import { isSafeSharePointName, strictSharePoint } from "./strict";
import { factsFromRows } from "./record-facts.fixture";

// Round 2 S2.3 probes (a) to (d), engine level, on synthetic fixtures. The destination is a STRICT stand-in (SharePoint's real naming rules), never a real tenant.
const C = "11111111-1111-4111-8111-111111111111", C2 = "33333333-3333-4333-8333-333333333333";
const text = (s: string, n = 600) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${s}`)); return b; };
class Refs implements RefStore {
  rows: (RefRow & { legacy: string | null })[] = [];
  async register(a: Parameters<RefStore["register"]>[0]) {
    const dup = this.rows.find((r) => a.legacySource && r.legacy === a.legacySource);
    if (dup) { if (dup.state === "confirmed" && dup.company_id === a.company && dup.family === a.family && dup.record_id === a.record && dup.slot === a.slot && dup.purpose === a.purpose && (dup.destination ?? null) === (a.destination ?? null) && dup.item_id === a.itemId && dup.version_id === a.versionId && dup.sha256 === a.sha256) return dup.id; throw new Error("different mapping"); }
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", legacy: a.legacySource ?? null, legacy_source: a.legacySource ?? null, destination: a.destination ?? null } as RefRow & { legacy: string | null };
    this.rows.push(row); return row.id;
  }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async bySource(k: string) { return this.rows.find((x) => x.legacy === k && x.state === "confirmed") ?? null; }
  async remove() { return false; }
}
let drives: Record<AccessGroup, FakeDrive>; let refs: Refs; let old: Map<string, Uint8Array>; let cp: MemoryCheckpoints;
let readers: Record<string, string[]>;
const grant = (d: FakeDrive, ids = ["grp-1"]) => d.setPermissions(d.rootId, { entries: ids.map((id) => ({ kind: "group" as const, id, roles: ["read"] })) });
const rec = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const row = (i: number, over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `employee-documents/${C}/e${i}/f${i}.pdf`, module: "People & HR", family: "hr_employee_document", companyId: C, recordId: rec(i), purpose: "visa", mime: "application/pdf", bucket: "employee-documents", path: `${C}/e${i}/f${i}.pdf`, state: "live", ...over });
const seen: MigrationRow[] = [];
const put = (r: MigrationRow, s = r.key) => { seen.push(r); return old.set(`${r.bucket}/${r.path}`, text(s)); };
const deps = (o: Partial<MigrationDeps> = {}): MigrationDeps => ({
  source: { read: async (b, p) => old.get(`${b}/${p}`) ?? null },
  refs, checkpoints: cp, actorId: "migration-actor",
  library: async (g) => ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId } as PrivateLibrary, port: strictSharePoint(drives[g]) as CloudFilePort }),
  accessPolicy: (_g, company) => (readers[company] ? { readers: readers[company]! } : null),
  recordFacts: factsFromRows(() => seen),
  fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
    const r = await drives.hr.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body);
    return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
  }) as typeof fetch,
  ...o,
} as MigrationDeps);
const names = async (d: FakeDrive, id: string, out: { name: string; folder: boolean }[] = []) => {
  let cursor: string | null = null;
  do { const p = await d.listChildren(id, cursor); for (const i of p.items) { out.push({ name: i.name, folder: i.isFolder }); if (i.isFolder) await names(d, i.id, out); } cursor = p.nextCursor; } while (cursor);
  return out;
};
const totalsOf = (r: Report) => r.totals;
beforeEach(() => {
  drives = { hr: new FakeDrive("d-hr", "root-hr"), commercial: new FakeDrive("d-com", "root-com"), shared: new FakeDrive("d-sh", "root-sh") };
  for (const d of Object.values(drives)) grant(d);
  seen.length = 0; refs = new Refs(); old = new Map(); cp = new MemoryCheckpoints(); readers = { [C]: ["grp-1"], [C2]: ["grp-2"] };
});

describe("(a) logical keys are not physical SharePoint names", () => {
  const SLOTS = ["file", "id card.", "CON", "Front", "front", "a".repeat(80), "x:y*z?", " lead and trail ", "..", "a/b\\c", "été"];
  it("A1. every record folder and file name the tool generates is accepted by a strict destination, for reserved characters, trailing dots/spaces, long slots and case twins; no collisions", async () => {
    // the NAMING stress runs on the helpers (the app has one slot, "file"; the engine refuses any other), the ENGINE run uses one real record per file
    const p = await import("./paths");
    const segs = SLOTS.map((slot) => { const r = { family: "hr_employee_document" as Family, companyId: C, recordId: rec(1), slot, mime: "application/pdf" }; return [...p.migrationFolderSegments(r), p.migrationFileName(r)]; });
    for (const parts of segs) for (const n of parts) expect(isSafeSharePointName(n), n).toBe(true);
    expect(new Set(segs.map((x) => x.join("/").toLowerCase())).size).toBe(SLOTS.length);
    const rows = SLOTS.map((_s, i) => row(i + 1, { key: `employee-documents/${C}/e${i + 1}/s${i}.pdf`, path: `${C}/e${i + 1}/s${i}.pdf` }));
    rows.forEach((r) => put(r));
    const rep = await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) });
    expect(totalsOf(rep)).toEqual({ migrated: SLOTS.length });
    expect(refs.rows).toHaveLength(SLOTS.length); expect(new Set(refs.rows.map((r) => r.opaque_name)).size).toBe(SLOTS.length);
    const all = await names(drives.hr, "root-hr");
    for (const n of all) expect(isSafeSharePointName(n.name), n.name).toBe(true);
    expect(new Set(all.filter((n) => n.folder && n.name.startsWith("m-")).map((n) => n.name.toLowerCase())).size).toBe(SLOTS.length);
  });
  it("A1b. a slot the family does not have is refused before anything is copied (the app has only the slot 'file')", async () => {
    const r = row(1, { slot: "front" }); put(r);
    const rep = await migrate(deps(), [r], { apply: true, listing: [r.key] });
    expect(totalsOf(rep)).toEqual({ invalid_row: 1 }); expect(refs.rows).toHaveLength(0); expect((await names(drives.hr, "root-hr")).length).toBe(0);
  });
  it("A2. the physical folder is stable: a repeat run adds no folder and no copy", async () => {
    const rows = [row(1, { key: `employee-documents/${C}/e1/a.pdf`, path: `${C}/e1/a.pdf` }), row(2, { key: `employee-documents/${C}/e2/b.pdf`, path: `${C}/e2/b.pdf` })]; rows.forEach((r) => put(r));
    await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) }); const before = (await names(drives.hr, "root-hr")).length;
    expect(totalsOf(await migrate(deps(), rows, { apply: true, listing: rows.map((r) => r.key) }))).toEqual({ already_migrated: 2 }); expect((await names(drives.hr, "root-hr")).length).toBe(before);
  });
  it("A3. the path helpers: deterministic, fixed length, safe for any logical input, and distinct for case twins", async () => {
    const p = await import("./paths");
    const a = { family: "hr_letter" as Family, companyId: C, recordId: rec(1), slot: "Front" }, b = { ...a, slot: "front" };
    expect(p.physicalScopeSegment(a)).toBe(p.physicalScopeSegment({ ...a })); expect(p.physicalScopeSegment(a)).not.toBe(p.physicalScopeSegment(b));
    for (const slot of SLOTS) for (const s of p.migrationFolderSegments({ ...a, slot })) expect(isSafeSharePointName(s), s).toBe(true);
    expect(p.logicalScope(a)).toBe(`legacy:${rec(1)}:Front`); expect(p.physicalScopeSegment(a)).toMatch(/^m-[0-9a-f]{32}$/);
  });
});

describe("(b) positive, company-specific access evidence", () => {
  const link = { kind: "link" as const, roles: ["read"], linkScope: "anonymous", linkType: "view" };
  const go = async (r = row(1)) => { put(r); return migrate(deps(), [r], { apply: true, listing: [r].map((r) => r.key) }); };
  it("B1. a COMPLETE, readable permission list that contains an anonymous read link FAILS", async () => {
    drives.hr.setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }, link] });
    expect(totalsOf(await go())).toEqual({ access_unproven: 1 }); expect(refs.rows).toHaveLength(0);
  });
  it("B2. an EMPTY list, a partial list and an unreadable list are not proof", async () => {
    drives.hr.setPermissions("root-hr", { entries: [] }); expect(totalsOf(await go())).toEqual({ access_unproven: 1 });
    drives.hr.setPermissions("root-hr", { complete: false, entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] }); expect(totalsOf(await go())).toEqual({ access_unproven: 1 });
    drives.hr.setPermissions("root-hr", { readable: false, entries: [] }); expect(totalsOf(await go())).toEqual({ access_unproven: 1 });
    expect(refs.rows).toHaveLength(0);
  });
  it("B3. a principal outside THIS company's allowed readers, or no evidence for the company, is rejected (conflicting or unproven)", async () => {
    drives.hr.setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }, { kind: "user", id: "someone-else", roles: ["read"] }] });
    expect(totalsOf(await go())).toEqual({ access_unproven: 1 });
    drives.hr.setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
    const other = row(2, { companyId: C2, key: `employee-documents/${C2}/e2/f2.pdf`, path: `${C2}/e2/f2.pdf` }); put(other);   // company 2 allows only grp-2: the destination shows grp-1
    expect(totalsOf(await migrate(deps(), [other], { apply: true, listing: [other].map((r) => r.key) }))).toEqual({ access_unproven: 1 });
    readers = {}; expect(totalsOf(await go(row(3)))).toEqual({ access_unproven: 1 });
    expect(refs.rows).toHaveLength(0);
  });
  it("B4. a positive, matching list succeeds; and access is checked BEFORE anything is copied", async () => {
    drives.hr.setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }, link] });
    const r = row(1); put(r); await migrate(deps(), [r], { apply: true, listing: [r].map((r) => r.key) });
    expect(drives.hr.requests.filter((x) => /upload|ensureFolder/i.test(x))).toEqual([]);                  // nothing written to an unproven destination
    drives.hr.setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
    expect(totalsOf(await migrate(deps(), [r], { apply: true, listing: [r].map((r) => r.key) }))).toEqual({ migrated: 1 });
  });
  it("B5. the CLI fixture target does not default to allowing access", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m365-b5-")); const out: string[] = [];
    try {
      const r = row(1); mkdirSync(join(dir, "o", r.bucket, C, "e1"), { recursive: true }); writeFileSync(join(dir, "o", r.bucket, r.path), text("x"));
      writeFileSync(join(dir, "inv.json"), JSON.stringify({ version: 1, rows: [r] }));
      const code = await runCli(["--target", "fixture", "--inventory", join(dir, "inv.json"), "--objects", join(dir, "o"), "--evidence", join(dir, "ev.json")], { makeFixtureTarget: () => fixtureTarget(), recordFacts: factsFromRows(() => [r]), log: (l) => out.push(l) });
      const ev = JSON.parse(readFileSync(join(dir, "ev.json"), "utf8"));
      expect(ev.totals).not.toHaveProperty("would_copy"); expect(ev.totals).toEqual({ access_unproven: 1 }); expect(code).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("(c) every run revalidates the exact destination, identity, version, content and access", () => {
  const first = async () => { const r = row(1); put(r); await migrate(deps(), [r], { apply: true, listing: [r].map((r) => r.key) }); return r; };
  it("C1. a file MOVED to another folder of the same drive is not 'already_migrated' (apply and dry run)", async () => {
    const r = await first(); const elsewhere = await drives.hr.ensureFolder("root-hr", "elsewhere");
    drives.hr.move(refs.rows[0]!.item_id, elsewhere.id);
    expect(totalsOf(await migrate(deps(), [r], { apply: true, listing: [r].map((r) => r.key) }))).toEqual({ destination_wrong: 1 });
    expect(totalsOf(await migrate(deps(), [r]))).toEqual({ destination_wrong: 1 });
    expect(refs.rows).toHaveLength(1);
  });
  it("C2. a reference that points at another drive, another company or another file name is not trusted", async () => {
    const r = await first(); const ref = refs.rows[0]!;
    ref.drive_ref = "another-drive"; expect(totalsOf(await migrate(deps(), [r]))).toEqual({ destination_wrong: 1 }); ref.drive_ref = "d-hr";
    ref.company_id = C2; expect(totalsOf(await migrate(deps(), [r]))).toEqual({ mapping_conflict: 1 }); ref.company_id = C;      // caught BEFORE anything else: the source key is mapped to another company
    ref.opaque_name = "0".repeat(32) + ".pdf"; expect(totalsOf(await migrate(deps(), [r]))).toEqual({ destination_wrong: 1 }); ref.opaque_name = refs.rows[0]!.opaque_name;
  });
  it("C3. a NEW version or changed content in Microsoft after migration is reported, on a fresh process (new checkpoints, new reference object)", async () => {
    const r = await first(); drives.hr.edit(refs.rows[0]!.item_id, text("edited later"));
    expect(totalsOf(await migrate(deps({ checkpoints: new MemoryCheckpoints() }), [r], { apply: true, listing: [r].map((r) => r.key) }))).toEqual({ destination_wrong: 1 });
  });
  it("C4. access that is withdrawn or widened after migration is reported on the next run, including a dry run", async () => {
    const r = await first();
    drives.hr.setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }, { kind: "link", roles: ["read"], linkScope: "anonymous" }] });
    expect(totalsOf(await migrate(deps(), [r]))).toEqual({ access_unproven: 1 });
  });
  it("C5. a clean repeat still re-verifies and reports already_migrated", async () => {
    const r = await first(); const reads = drives.hr.bytesRelayedThroughServer;
    expect(totalsOf(await migrate(deps(), [r]))).toEqual({ already_migrated: 1 }); expect(drives.hr.bytesRelayedThroughServer).toBeGreaterThan(reads);   // content was read again
  });
});

describe("(d) dry run and completeness", () => {
  it("D1. an EMPTY inventory never clears retirement; only independent listing evidence of an empty store does", async () => {
    const a = await migrate(deps(), [], { apply: false }); expect(a.retirementBlocked).toBe(true); expect(a.blockers).toContain("empty_inventory_unreconciled");
    const b = await migrate(deps(), [], { apply: false, listing: [] }); expect(b.retirementBlocked).toBe(false);
    const c = await migrate(deps(), [], { apply: false, listing: ["employee-documents/x/y.pdf"] }); expect(c.retirementBlocked).toBe(true); expect(c.blockers).toContain("inventory_incomplete");
  });
  it("D2. an apply without an independent listing, or with one that disagrees, is refused INSIDE the engine (nothing copied) and stays blocked; a matching listing runs", async () => {
    const r = row(1); put(r);
    const a = await migrate(deps(), [r], { apply: true }); expect(a.totals).toEqual({ inventory_unreconciled: 1 }); expect(a.retirementBlocked).toBe(true); expect(a.blockers).toContain("inventory_unreconciled"); expect(refs.rows).toHaveLength(0);
    const b = await migrate(deps(), [r], { apply: true, listing: [r.key, "employee-documents/not/in/inventory.pdf"] }); expect(b.blockers).toContain("inventory_incomplete"); expect(b.totals).toEqual({ inventory_unreconciled: 1 }); expect(refs.rows).toHaveLength(0);
    const c = await migrate(deps(), [r], { apply: true, listing: [r.key] }); expect(c.totals).toEqual({ migrated: 1 }); expect(c.retirementBlocked).toBe(false);
  });
  it("D3. a DRY RUN checks destination readiness without any write: not ready, access unproven, wrong library", async () => {
    const r = row(1); put(r);
    expect(totalsOf(await migrate(deps({ library: async () => ({ ok: false as const, message: "no" }) }), [r]))).toEqual({ library_unready: 1 });
    drives.hr.setPermissions("root-hr", { entries: [] }); expect(totalsOf(await migrate(deps(), [r]))).toEqual({ access_unproven: 1 });
    drives.hr.setPermissions("root-hr", { entries: [{ kind: "group", id: "grp-1", roles: ["read"] }] });
    expect(totalsOf(await migrate(deps(), [r]))).toEqual({ would_copy: 1 });
    expect(drives.hr.requests.filter((x) => /ensureFolder|upload/i.test(x))).toEqual([]); expect(cp.map.size).toBe(0); expect(refs.rows).toHaveLength(0);
  });
  it("D4. the CLI refuses --apply without evidence and reports simulated results as never clearing retirement", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m365-d4-")); const out: string[] = [];
    try {
      writeFileSync(join(dir, "inv.json"), JSON.stringify({ version: 1, rows: [] })); mkdirSync(join(dir, "o"));
      const code = await runCli(["--target", "fixture", "--inventory", join(dir, "inv.json"), "--objects", join(dir, "o"), "--evidence", join(dir, "ev.json")], { makeFixtureTarget: () => fixtureTarget(), log: (l) => out.push(l) });
      const ev = JSON.parse(readFileSync(join(dir, "ev.json"), "utf8"));
      expect(code).toBe(1); expect(ev.retirementBlocked).toBe(true); expect(ev.simulated).toBe(true); expect(out.join("\n")).not.toMatch(/No blocker/);
      expect(sha256Hex(new Uint8Array(0))).toHaveLength(64);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("legacy resolution does not depend on what the old path looks like", () => {
  it("L1. a letter stored as a timestamped template name (no record id in the path) is migrated for the record the INVENTORY names, and the durable source-to-record mapping finds it", async () => {
    const r = row(7, { family: "hr_letter", key: `letters/${C}/e7/1767225600000-template.pdf`, bucket: "letters", path: `${C}/e7/1767225600000-template.pdf`, purpose: "letter" }); put(r);
    expect(totalsOf(await migrate(deps(), [r], { apply: true, listing: [r].map((r) => r.key) }))).toEqual({ migrated: 1 });
    const ref = refs.rows.find((x) => x.legacy === r.key)!; expect(ref.record_id).toBe(rec(7)); expect(r.path).not.toContain(rec(7));
    expect(totalsOf(await migrate(deps(), [r]))).toEqual({ already_migrated: 1 });
  });
  it("L2. in the migrated state an outage of the old store is a fixed-word retry: nothing is written, nothing replaced, no other store is tried", async () => {
    const r = row(1); put(r); await migrate(deps(), [r], { apply: true, listing: [r].map((r) => r.key) });
    const writes = drives.hr.requests.length; const down = deps({ source: { read: async () => { throw new Error("storage down"); } } });
    const rep = await migrate(down, [r], { apply: true, listing: [r].map((r) => r.key) });
    expect(rep.rows[0]).toMatchObject({ outcome: "retry", detail: "unexpected" }); expect(refs.rows).toHaveLength(1); expect(drives.hr.requests.length).toBe(writes);
  });
});
