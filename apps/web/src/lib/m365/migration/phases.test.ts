import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "../fake";
import { sha256Hex } from "../hash";
import type { AccessGroup, Family, PrivateLibrary, RefRow, RefStore } from "../private-store";
import type { CloudFilePort } from "../types";
import { MemoryCheckpoints, StageCrash, type MigrationDeps, type MigrationRow } from "./migrate";
import { strictSharePoint } from "./strict";
import { factsFromRows } from "./record-facts.fixture";
import { bindOf, buildManifest, driftOf, parseApproval, type Approval, type Manifest, type ManifestRow } from "./manifest";
import { acquireLock, findingsOf, runGuarded, runInventory, runVerify } from "./phases";
import { earliestReview, eligibilityReport, retentionStart } from "./retention";
import { recoveryFor, restoreOriginals } from "./recovery";
import { integrityOf } from "./evidence";
import { listAllKeys, ListingError, supabaseLister, type ObjectLister } from "./listing";
import { liveGate, liveTarget } from "./live";
import { runPhaseCli } from "./phasesCli";
import { fixtureTarget } from "./cli";

// D10 on SYNTHETIC fixtures only: fictional names, in-memory strict stand-ins for Microsoft, a map for the "old store". Nothing here is evidence about a real tenant, a real database or real files.
const C = "11111111-1111-4111-8111-111111111111", C2 = "33333333-3333-4333-8333-333333333333";
const text = (s: string, n = 600) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode(`%PDF-1.4 ${s}`)); return b; };
class Refs implements RefStore {
  rows: (RefRow & { legacy: string | null })[] = [];
  async register(a: Parameters<RefStore["register"]>[0]) {
    const dup = this.rows.find((r) => a.legacySource && r.legacy === a.legacySource);
    if (dup) { if (dup.state === "confirmed" && dup.company_id === a.company && dup.record_id === a.record && dup.sha256 === a.sha256) return dup.id; throw new Error("This source file was already moved elsewhere."); }
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", legacy_source: a.legacySource ?? null, destination: a.destination ?? null, legacy: a.legacySource ?? null } as unknown as RefRow & { legacy: string | null };
    this.rows.push(row); return row.id;
  }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async bySource(k: string) { return this.rows.find((x) => x.legacy === k && x.state === "confirmed") ?? null; }
  async remove(_actor: string, id: string) { const r = this.rows.find((x) => x.id === id && x.state === "confirmed"); if (r) r.state = "removed"; return !!r; }
}
let drives: Record<AccessGroup, FakeDrive>; let refs: Refs; let old: Map<string, Uint8Array>; let cp: MemoryCheckpoints; let lost = false; let corrupt = false; let uploads = 0;
const grant = (d: FakeDrive, ids = ["grp-1"]) => d.setPermissions(d.rootId, { entries: ids.map((id) => ({ kind: "group" as const, id, roles: ["read"] })) });
const rec = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const row = (i: number, over: Partial<MigrationRow> = {}): MigrationRow => ({ key: `employee-documents/${C}/e${i}/f${i}.pdf`, module: "People & HR", family: "hr_employee_document", companyId: C, recordId: rec(i), purpose: "visa", mime: "application/pdf", bucket: "employee-documents", path: `${C}/e${i}/f${i}.pdf`, state: "live", ...over });
const seen: MigrationRow[] = [];
const put = (r: MigrationRow, s = r.key) => { seen.push(r); old.set(`${r.bucket}/${r.path}`, text(s)); return r; };
const deps = (o: Partial<MigrationDeps> = {}): MigrationDeps => ({
  source: { read: async (b, p) => old.get(`${b}/${p}`) ?? null },
  refs, checkpoints: cp, actorId: "migration-actor",
  library: async (g) => ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId } as PrivateLibrary, port: strictSharePoint(drives[g]) as CloudFilePort }),
  accessPolicy: () => ({ readers: ["grp-1"] }),
  recordFacts: factsFromRows(() => seen),
  fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
    let body = init?.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : null; const headers: Record<string, string> = {}; new Headers(init?.headers).forEach((v, k) => { headers[k.replace(/(^|-)(\w)/g, (_m, a, c) => a + c.toUpperCase())] = v; });
    if (corrupt && body && body.length > 40) { body = body.slice(); body[30] = body[30]! ^ 0xff; }
    const r = await drives.hr.handleUploadRequest(String(init?.method ?? "GET"), String(input), headers, body);
    if ((init?.method ?? "GET") === "PUT") uploads++;
    if (lost && (init?.method ?? "GET") === "PUT" && r.status < 300 && r.json) { lost = false; throw new TypeError("connection lost after the provider answered"); }
    return new Response(r.json ? JSON.stringify(r.json) : null, { status: r.status, headers: r.headers });
  }) as typeof fetch,
  ...o,
} as MigrationDeps);
const names = async (d: FakeDrive, id: string, out: { name: string; folder: boolean }[] = []) => { let c: string | null = null; do { const p = await d.listChildren(id, c); for (const i of p.items) { out.push({ name: i.name, folder: i.isFolder }); if (i.isFolder) await names(d, i.id, out); } c = p.nextCursor; } while (c); return out; };
const files = async () => (await names(drives.hr, "root-hr")).filter((n) => !n.folder).length;
const approve = (m: Manifest, o: Partial<Approval> = {}): Approval => ({ version: 1, manifestHash: m.hash, approvedBy: "Fictional Owner", approvedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), phases: ["transfer", "transition"], ...o });
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "m365-phases-"));
  drives = { hr: new FakeDrive("d-hr", "root-hr"), commercial: new FakeDrive("d-com", "root-com"), shared: new FakeDrive("d-sh", "root-sh") };
  for (const d of Object.values(drives)) grant(d);
  seen.length = 0; refs = new Refs(); old = new Map(); cp = new MemoryCheckpoints(); lost = false; corrupt = false; uploads = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("D10 inventory: a fresh read-only manifest over mixed legacy content", () => {
  it("classifies every kind of item, writes nothing anywhere, and holds everything that is not plainly ready", async () => {
    const rows = [
      put(row(1)), put(row(2, { state: "removed" })), put(row(3, { state: "orphan" })), put(row(4, { state: "in_progress" })),
      put(row(5, { key: `crm-quarantine/${C}/q5/f.pdf`, bucket: "crm-quarantine", path: `${C}/q5/f.pdf`, family: "crm_working_file", module: "Sales" })),
      put(row(6, { key: `employee-documents/${C}/e6/tmp/f6.pdf.part`, path: `${C}/e6/tmp/f6.pdf.part` })),
      row(7), put(row(8, { key: `employee-documents/${C2}/e8/f8.pdf`, path: `${C2}/e8/f8.pdf` })),               // the old path belongs to another company than the one declared
      put(row(9, { mime: "text/plain" })),
    ];
    seen.push(rows[6]!);                                                    // row 7: listed, but its object is not in the old store
    const shared = put(row(10)); const twin = put(row(11, { key: shared.key, path: shared.path, recordId: rec(11) }), shared.key);
    void twin;
    const before = { files: await files(), refs: refs.rows.length };
    const m = await runInventory(deps(), [...rows.filter((r) => !seen.includes(r) || true), ], rows.map((r) => r.key));
    expect(m.counts).toMatchObject({ ready: 1, removed: 1, orphaned: 1, in_progress: 1, quarantined: 1, temporary: 1, missing: 1, conflicting: 1, invalid: 1 });
    expect(m.rows.filter((r) => r.hold).length).toBe(rows.length - 1);
    expect(m.rows.every((r) => !/\.pdf|\/e\d|employee-documents|Fictional/.test(JSON.stringify(r)))).toBe(true);      // opaque ids only: no path or file name text in a row
    expect({ files: await files(), refs: refs.rows.length, requests: drives.hr.requests.filter((q) => /upload|POST|PUT/i.test(q)) }).toEqual({ ...before, requests: [] });
    expect(cp.map.size).toBe(0);
  });
  it("a shared path (two live records, one old file) is held, never copied twice", async () => {
    const a = put(row(1)); const b = put(row(2, { key: a.key, path: a.path }), a.key);
    const m = await runInventory(deps(), [a, b], undefined);
    expect(m.counts.shared_path).toBe(2);
  });
});

describe("D10 transfer and transition: separate phases bound to a reviewed manifest", () => {
  const set = (n = 3) => { const rows = Array.from({ length: n }, (_x, i) => put(row(i + 1))); return { rows, listing: rows.map((r) => r.key) }; };
  it("transfer copies and verifies once and records NO reference; a second pass uploads nothing; transition records references and uploads nothing; a third pass changes nothing", async () => {
    const { rows, listing } = set();
    const m = await runInventory(deps(), rows, listing); const a = approve(m);
    const t1 = await runGuarded(deps(), rows, { reviewed: m, approval: a, phase: "transfer", listing });
    expect(t1.report!.totals).toEqual({ copied_verified: 3 }); expect(refs.rows).toHaveLength(0); expect(uploads).toBe(3); expect(await files()).toBe(3);
    expect(t1.report!.retirementBlocked).toBe(true);
    const t2 = await runGuarded(deps(), rows, { reviewed: m, approval: a, phase: "transfer", listing });
    expect(t2.report!.totals).toEqual({ copied_verified: 3 }); expect(uploads).toBe(3); expect(await files()).toBe(3);     // copy once: the second pass found and re-verified the copies
    const x = await runGuarded(deps(), rows, { reviewed: m, approval: a, phase: "transition", listing });
    expect(x.report!.totals).toEqual({ migrated: 3 }); expect(refs.rows).toHaveLength(3); expect(uploads).toBe(3);
    const again = await runGuarded(deps(), rows, { reviewed: m, approval: a, phase: "transition", listing });
    expect(again.report!.totals).toEqual({ already_migrated: 3 }); expect(refs.rows).toHaveLength(3); expect(uploads).toBe(3);
    const v = await runVerify(deps(), rows, listing);
    expect(v.totals).toEqual({ already_migrated: 3 }); expect(v.retirementBlocked).toBe(false);
  });
  it("the transition never copies: with no verified copy it stops each row with a retry that names the transfer phase, and creates no folder", async () => {
    const { rows, listing } = set(2);
    const m = await runInventory(deps(), rows, listing);
    const before = await names(drives.hr, "root-hr");
    const x = await runGuarded(deps(), rows, { reviewed: m, approval: approve(m), phase: "transition", listing });
    expect(x.report!.totals).toEqual({ retry: 2 }); expect(refs.rows).toHaveLength(0); expect(uploads).toBe(0); expect(await names(drives.hr, "root-hr")).toEqual(before);
  });
  it("stops before ANY write when the source changed since review, a class changed, or a row appeared", async () => {
    const { rows, listing } = set(2);
    const m = await runInventory(deps(), rows, listing);
    old.set(`${rows[0]!.bucket}/${rows[0]!.path}`, text("changed after review"));
    const o = await runGuarded(deps(), rows, { reviewed: m, approval: approve(m), phase: "transfer", listing });
    expect(o.refused).toContain("source_changed"); expect(uploads).toBe(0); expect(refs.rows).toHaveLength(0); expect(cp.map.size).toBe(0);
    old.set(`${rows[0]!.bucket}/${rows[0]!.path}`, text(rows[0]!.key));
    const extra = put(row(9)); const o2 = await runGuarded(deps(), [...rows, extra], { reviewed: m, approval: approve(m), phase: "transfer", listing: [...listing, extra.key] });
    expect(o2.refused).toContain("row_set_changed"); expect(uploads).toBe(0);
    seen[1] = { ...seen[1]!, state: "removed" }; const o3 = await runGuarded(deps(), [rows[0]!, { ...rows[1]!, state: "removed" }], { reviewed: m, approval: approve(m), phase: "transfer", listing });
    expect(o3.refused).toContain("class_changed"); expect(uploads).toBe(0);
  });
  it("an approved row is bound to its company, record, slot, audience, destination and revision: swapping two rows' mappings stops BEFORE any write, a legitimate resume still works", async () => {
    const a = put(row(1, { companyId: C, key: `employee-documents/${C}/e1/a1.pdf`, path: `${C}/e1/a1.pdf` })); const b = put(row(2, { companyId: C2, key: `employee-documents/${C2}/e2/b2.pdf`, path: `${C2}/e2/b2.pdf` }));
    const rows = [a, b]; const listing = rows.map((r) => r.key);
    const m = await runInventory(deps(), rows, listing);
    expect(new Set(m.libraries.map((l) => `${l.company}|${l.group}`))).toEqual(new Set([`${C}|hr`, `${C2}|hr`]));        // the SAME two libraries before and after the swap: the old comparison saw no difference
    const appr = approve(m);
    const swapped = [{ ...a, companyId: C2 }, { ...b, companyId: C }];
    const o = await runGuarded(deps(), swapped, { reviewed: m, approval: appr, phase: "transfer", listing });
    expect(o.refused).toContain("binding_changed"); expect(uploads).toBe(0); expect(refs.rows).toHaveLength(0); expect(cp.map.size).toBe(0);
    // the comparison itself, with nothing else different: two manifests with the same libraries, classes, hashes and sizes, and only the two rows' companies swapped
    const twin: Manifest = { ...m, rows: m.rows.map((r, i) => ({ ...r, company: m.rows[1 - i]!.company, destination: m.rows[1 - i]!.destination })) };
    expect(driftOf(m, twin, appr, "transfer", new Date())).toEqual(["binding_changed"]);
    // each of the other bound fields on its own
    for (const change of [{ recordId: rec(77) }, { slot: "other" }, { purpose: "passport" }, { family: "hr_letter" as Family }]) {
      const o2 = await runGuarded(deps(), [{ ...a, ...change }, b], { reviewed: m, approval: appr, phase: "transfer", listing });
      expect(o2.refused, JSON.stringify(change)).toBeTruthy(); expect(uploads).toBe(0);
    }
    // nothing changed: the approved run goes ahead, is interrupted, and resumes under the SAME approval
    lost = true;
    await runGuarded(deps(), rows, { reviewed: m, approval: appr, phase: "transfer", listing }).catch(() => undefined);
    const resumed = await runGuarded(deps(), rows, { reviewed: m, approval: appr, phase: "transfer", listing });
    expect(resumed.refused ?? []).toEqual([]); expect(resumed.report!.totals).toEqual({ copied_verified: 2 });
    const trans = await runGuarded(deps(), rows, { reviewed: m, approval: approve(m, { phases: ["transfer", "transition"] }), phase: "transition", listing });      // the transition phase carries the same binding
    expect(trans.refused ?? []).toEqual([]); expect(refs.rows.filter((r) => r.state === "confirmed").length).toBe(2);
  });
  it("stops on a wrong or missing destination, a permission/library change, a stale or mis-targeted approval and a stale listing", async () => {
    const { rows, listing } = set(1);
    const m = await runInventory(deps(), rows, listing);
    const moved = deps({ library: async (g) => ({ ok: true, lib: { group: g, tenantRef: "t", siteRef: "a-different-site", driveId: drives[g].driveId, rootItemId: drives[g].rootId } as PrivateLibrary, port: strictSharePoint(drives[g]) as CloudFilePort }) });
    expect((await runGuarded(moved, rows, { reviewed: m, approval: approve(m), phase: "transfer", listing })).refused).toContain("library_changed");
    const gone = deps({ library: async () => ({ ok: false, message: "not ready" }) });
    expect((await runGuarded(gone, rows, { reviewed: m, approval: approve(m), phase: "transfer", listing })).refused).toContain("target_unresolved");
    expect((await runGuarded(deps(), rows, { reviewed: m, approval: approve(m, { expiresAt: new Date(Date.now() - 1000).toISOString() }), phase: "transfer", listing })).refused).toContain("approval_expired");
    expect((await runGuarded(deps(), rows, { reviewed: m, approval: approve(m, { manifestHash: "0".repeat(64) }), phase: "transfer", listing })).refused).toContain("approval_wrong_manifest");
    expect((await runGuarded(deps(), rows, { reviewed: m, approval: approve(m, { phases: ["transition"] }), phase: "transfer", listing })).refused).toContain("approval_not_for_phase");
    expect((await runGuarded(deps(), rows, { reviewed: m, approval: approve(m), phase: "transfer", listing: [...listing, "employee-documents/unknown/extra.pdf"] })).refused).toContain("listing_unreconciled");
    expect(uploads).toBe(0); expect(refs.rows).toHaveLength(0);
  });
  it("an interrupted copy resumes without a second copy; a reply lost after the provider answered is reconciled, not repeated", async () => {
    const { rows, listing } = set(2);
    const m = await runInventory(deps(), rows, listing); const a = approve(m);
    const crash = deps({ onStage: (_k, s) => { if (s === "copied") throw new Error("power cut"); } });
    await expect(runGuarded(crash, rows, { reviewed: m, approval: a, phase: "transfer", listing })).rejects.toThrow();
    expect(await files()).toBe(1);
    const resumed = await runGuarded(deps(), rows, { reviewed: m, approval: a, phase: "transfer", listing });
    expect(resumed.report!.totals).toEqual({ copied_verified: 2 }); expect(await files()).toBe(2);
    // lost reply on a fresh item
    const one = set(1).rows[0]!; void one;
    const more = put(row(20)); const all = [...rows, more]; const m2 = await runInventory(deps(), all, all.map((r) => r.key));
    lost = true;
    const first = await runGuarded(deps(), all, { reviewed: m2, approval: approve(m2), phase: "transfer", listing: all.map((r) => r.key) });
    expect(Object.keys(first.report!.totals).sort()).toContain("retry");
    const second = await runGuarded(deps(), all, { reviewed: m2, approval: approve(m2), phase: "transfer", listing: all.map((r) => r.key) });
    expect(second.report!.totals).toEqual({ copied_verified: 3 }); expect(await files()).toBe(3);
  });
  it("changed bytes at the destination fail verification: no reference is recorded, the checkpoint blocks, and retirement stays blocked", async () => {
    const { rows, listing } = set(1);
    const m = await runInventory(deps(), rows, listing);
    corrupt = true;
    const t = await runGuarded(deps(), rows, { reviewed: m, approval: approve(m), phase: "transfer", listing });
    expect(t.report!.totals).toEqual({ mismatch: 1 }); expect(refs.rows).toHaveLength(0); expect(t.report!.retirementBlocked).toBe(true);
    expect([...cp.map.values()][0]).toMatchObject({ stage: "blocked", reason: "mismatch" });
  });
  it("two runs started at once: the second is refused by the run lock and changes nothing; bounded concurrency still writes each item once", async () => {
    const { rows, listing } = set(2);
    const m = await runInventory(deps(), rows, listing);
    const lock = join(dir, "run.lock");
    const release = acquireLock(lock)!; expect(acquireLock(lock)).toBeNull();
    expect((await runGuarded(deps(), rows, { reviewed: m, approval: approve(m), phase: "transfer", listing, lockFile: lock })).refused).toEqual(["locked"]);
    expect(uploads).toBe(0); release();
    const multi = [put(row(30)), put(row(31, { companyId: C2, key: `employee-documents/${C2}/e31/f31.pdf`, path: `${C2}/e31/f31.pdf` })), put(row(32))]; const ml = multi.map((r) => r.key);
    const mm = await runInventory(deps(), multi, ml);
    const t = await runGuarded(deps(), multi, { reviewed: mm, approval: approve(mm), phase: "transfer", listing: ml, concurrency: 3, lockFile: lock });
    expect(t.report!.totals).toEqual({ copied_verified: 3 }); expect(await files()).toBe(3); expect(existsSync(lock)).toBe(false);
    expect(t.report!.rows.map((r) => r.key)).toEqual(ml);                                                   // reports stay in the order of the manifest, whatever finished first
  });
});

describe("D10 approval file, retention and recovery", () => {
  it("parses only a complete approval with a named approver and no address", () => {
    const ok = { version: 1, manifestHash: "a".repeat(64), approvedBy: "Fictional Owner", approvedAt: "2027-01-01T00:00:00Z", expiresAt: "2027-01-02T00:00:00Z", phases: ["transfer"] };
    expect(parseApproval(JSON.stringify(ok)).phases).toEqual(["transfer"]);
    for (const bad of [{ ...ok, approvedBy: "owner@example.test" }, { ...ok, phases: [] }, { ...ok, phases: ["delete"] }, { ...ok, manifestHash: "abc" }, { ...ok, expiresAt: "soon" }]) expect(() => parseApproval(JSON.stringify(bad))).toThrow();
  });
  it("the clock starts at the LATER of verified transition and accepted cutover; the earliest review is 30 full days later; day 30 is a report that deletes nothing", () => {
    const L = { manifestHash: "h", transitionVerifiedAt: "2027-02-01T10:00:00Z", cutoverAcceptedAt: "2027-02-10T09:00:00Z" };
    expect(retentionStart(L)!.toISOString()).toBe("2027-02-10T09:00:00.000Z");
    expect(retentionStart({ ...L, cutoverAcceptedAt: "2027-01-20T09:00:00Z" })!.toISOString()).toBe("2027-02-01T10:00:00.000Z");
    expect(retentionStart({ ...L, cutoverAcceptedAt: null })).toBeNull();
    expect(earliestReview(retentionStart(L)!).toISOString()).toBe("2027-03-12T09:00:00.000Z");
    const clean = { changed: 0, unresolved: 0, failed: 0, recovery: 0, holds: 0, copiedNotTransitioned: 0, verifiedRows: 8, manifestRows: 8, evidenceLive: true, evidenceAt: "2027-03-01T00:00:00Z", evidencePhase: "verify", evidenceManifest: "h", identitiesExact: true };
    const early = eligibilityReport(L, clean, new Date("2027-03-12T08:59:59Z"));
    expect(early).toMatchObject({ eligibleForOwnerReview: false, reasons: ["thirty_days_not_complete"], action: "none", deletes: 0 });
    const day30 = eligibilityReport(L, clean, new Date("2027-03-12T09:00:00Z"));
    expect(day30).toMatchObject({ eligibleForOwnerReview: true, reasons: [], action: "none", deletes: 0, daysRemaining: 0 });
    for (const k of ["changed", "unresolved", "failed", "recovery", "holds", "copiedNotTransitioned"] as const) expect(eligibilityReport(L, { ...clean, [k]: 1 }, new Date("2027-06-01T00:00:00Z")).eligibleForOwnerReview).toBe(false);
    expect(eligibilityReport({ ...L, cutoverAcceptedAt: null }, clean, new Date("2027-06-01T00:00:00Z")).reasons).toContain("write_cutover_not_accepted");
  });
  it("review is refused for missing or partial totals, a recovery count of one, simulated or stale evidence and a malformed date; a later change restarts the 30 days and is never earlier", () => {
    const L = { manifestHash: "h", transitionVerifiedAt: "2027-02-01T10:00:00Z", cutoverAcceptedAt: "2027-02-10T09:00:00Z" };
    const good = { changed: 0, unresolved: 0, failed: 0, recovery: 0, holds: 0, copiedNotTransitioned: 0, verifiedRows: 8, manifestRows: 8, evidenceLive: true, evidenceAt: "2027-03-01T00:00:00Z", evidencePhase: "verify", evidenceManifest: "h", identitiesExact: true };
    const later = new Date("2027-06-01T00:00:00Z"); const why = (l: typeof L & { lastChangeAt?: string | null }, f: unknown) => eligibilityReport(l, f as never, later).reasons;
    expect(why(L, good)).toEqual([]);
    expect(why(L, null)).toEqual(["findings_incomplete"]);
    expect(why(L, { ...good, changed: undefined })).toEqual(["findings_incomplete"]);                    // a missing count is never zero
    expect(why(L, { ...good, verifiedRows: 7 })).toEqual(["totals_incomplete"]);                         // not every row of the manifest is accounted for
    expect(why(L, { ...good, recovery: 1 })).toEqual(["recovery_in_progress"]);                          // one item in recovery blocks
    expect(why(L, { ...good, evidenceLive: false })).toEqual(["evidence_not_live"]);
    expect(why(L, { ...good, evidencePhase: "transition" })).toEqual(["evidence_not_verification"]);       // a transfer or transition result never stands in for verification
    expect(why(L, { ...good, identitiesExact: false })).toEqual(["evidence_not_verification"]);
    expect(why(L, { ...good, evidenceManifest: "other" })).toEqual(["evidence_wrong_manifest"]);
    expect(why(L, { ...good, evidencePhase: undefined, evidenceManifest: undefined, identitiesExact: undefined })).toEqual(["evidence_not_verification", "evidence_wrong_manifest"]);
    expect(why(L, { ...good, evidenceAt: "2027-02-05T00:00:00Z" })).toEqual(["evidence_stale"]);
    expect(why(L, { ...good, evidenceAt: "garbage" })).toEqual(["evidence_date_invalid"]);
    expect(why({ ...L, transitionVerifiedAt: "not-a-date" }, good)).toContain("date_invalid");
    // a later transition, hold or recovery moves the start; an earlier one changes nothing
    expect(retentionStart({ ...L, lastChangeAt: "2027-05-20T00:00:00Z" })!.toISOString()).toBe("2027-05-20T00:00:00.000Z");
    expect(retentionStart({ ...L, lastChangeAt: "2027-02-02T00:00:00Z" })!.toISOString()).toBe("2027-02-10T09:00:00.000Z");
    expect(why({ ...L, lastChangeAt: "2027-05-20T00:00:00Z" }, { ...good, evidenceAt: "2027-05-21T00:00:00Z" })).toEqual(["thirty_days_not_complete"]);
    expect(why({ ...L, lastChangeAt: "2027-05-20T00:00:00Z" }, good)).toContain("evidence_stale");       // evidence from before the change does not count
  });
  it("findings are recomputed from the evidence's own per-item results, bound to the reviewed items (refusals keep the wording plain)", () => {
    const mrow = (i: number, hold = false): ManifestRow => ({ id: `id${i}`, module: "People & HR", company: "c1", family: "hr_employee_document", record: `rec${i}`, slot: "file", purpose: "document", audience: "hr", destination: "dest1", class: hold ? "temporary" : "ready", sha256: `s${i}`, size: 10 + i, hold });
    const rows = [mrow(1), mrow(2), mrow(3, true), mrow(4)]; const man = { hash: "H", rows };
    const results = (o: Record<string, string> = {}) => rows.map((r) => ({ id: r.id, module: r.module, company: r.company, outcome: o[r.id] ?? (r.hold ? "skipped_temporary" : "already_migrated"), bind: bindOf(r) }));
    const tallyOf = (rs: { outcome: string }[]) => { const t: Record<string, number> = {}; for (const r of rs) t[r.outcome] = (t[r.outcome] ?? 0) + 1; return t; };
    const mk = (o: Record<string, unknown> = {}, rs = results()) => { const b = { mode: "dry-run", phase: "verify", target: "live", simulated: false, manifestHash: "H", generatedAt: "2027-03-01T00:00:00Z", totals: tallyOf(rs), blockers: ["skipped_temporary"], engineBlocked: true, rows: rs, ...o }; return { ...b, integrity: integrityOf(b) }; };
    const ev = mk();
    expect(findingsOf(ev, man, 0).findings).toEqual({ changed: 0, unresolved: 1, failed: 0, recovery: 0, holds: 1, copiedNotTransitioned: 0, verifiedRows: 3, manifestRows: 4, evidenceLive: true, evidenceAt: "2027-03-01T00:00:00Z", evidencePhase: "verify", evidenceManifest: "H", identitiesExact: true });
    expect(findingsOf(ev, man, 1).findings!.recovery).toBe(1);                                              // the stated recovery count is carried, never forced to zero
    expect(findingsOf(ev, man, null)).toMatchObject({ findings: null, refusal: expect.stringMatching(/recovery/) });
    expect(findingsOf(mk({ manifestHash: "other" }), man, 0)).toMatchObject({ findings: null, refusal: expect.stringMatching(/does not belong/) });
    expect(findingsOf(mk({ target: "simulated", simulated: true }), man, 0).findings!.evidenceLive).toBe(false);
    expect(findingsOf({ ...ev, target: "simulated" }, man, 0)).toMatchObject({ findings: null, refusal: expect.stringMatching(/changed after it was written/) });      // a simulated file edited to look live
    expect(findingsOf(mk({ target: "live", simulated: true }), man, 0).refusal).toMatch(/does not say clearly/);
    // ---- the three false positives found by independent review, and their neighbours: each must be refused, not counted ----
    const refused = (e: unknown, re: RegExp) => expect(findingsOf(e as never, man, 0)).toMatchObject({ findings: null, refusal: expect.stringMatching(re) });
    // (1) a reviewed item A and a verified item B: the totals match in number, the identities do not
    const swapped = results(); swapped[3] = { ...swapped[3]!, id: "idB", bind: bindOf({ ...mrow(4), id: "idB" }) };
    refused(mk({}, swapped), /not in the reviewed manifest/);
    const rebound = results(); rebound[3] = { ...rebound[3]!, bind: bindOf({ ...mrow(4), destination: "other-dest" }) };     // right id, but the result is for a different destination
    refused(mk({}, rebound), /not bound to the reviewed item/);
    // missing, repeated and extra identities
    refused(mk({}, results().slice(0, 3)), /missing a result/);
    refused(mk({}, [...results().slice(0, 3), results()[0]!]), /two results for the same item/);
    refused(mk({}, [...results(), { id: "idX", module: "m", company: "c1", outcome: "already_migrated", bind: "x" }]), /not in the reviewed manifest/);
    // (2) a blocked temporary skip is a finding, never a verified row; (3) an apply-only (transfer or transition) result is not verification
    expect(findingsOf(mk(), man, 0).findings).toMatchObject({ unresolved: 1, holds: 1, verifiedRows: 3 });
    refused(mk({ phase: "transition", mode: "apply" }), /not a verification/);
    refused(mk({ phase: "transfer", mode: "apply" }), /not a verification/);
    refused(mk({ phase: undefined }), /not a verification/);
    refused(mk({}, results({ id1: "migrated" })), /write result/);
    refused(mk({}, results({ id1: "probably_fine" })), /does not know/);
    refused(mk({ totals: { already_migrated: 4 } }), /totals in the evidence do not equal/);       // consistent totals are required
    refused(mk({ totals: undefined }), /no complete totals/);
    // a held item that the evidence calls verified is a change, not a verified row; a would-copy item is copied and not switched
    expect(findingsOf(mk({}, results({ id3: "already_migrated" })), man, 0).findings).toMatchObject({ changed: 1, verifiedRows: 3 });
    expect(findingsOf(mk({}, results({ id2: "would_copy" })), man, 0).findings).toMatchObject({ copiedNotTransitioned: 1, verifiedRows: 2 });
    const base = { copied: false, registered: false, originalStillHeld: true, createdAfterCutover: false };
    expect(recoveryFor({ ...base, copied: true }).case).toBe("copied");
    expect(recoveryFor({ ...base, copied: true, registered: true }).case).toBe("switched");
    expect(recoveryFor({ ...base, copied: true, registered: true, createdAfterCutover: true }).case).toBe("new_only");
    expect(recoveryFor({ ...base, copied: true, registered: true, originalStillHeld: false }).case).toBe("blocked");
    for (const s of [base, { ...base, copied: true }, { ...base, registered: true }]) expect(recoveryFor(s).forbidden.join(" ")).toMatch(/delete an original/);
  });
});

describe("D10 listing and live adapters (local fakes at the transport boundary only)", () => {
  it("lists fresh and paginated, read only; a failed or non-advancing page fails the whole listing", async () => {
    const tree: Record<string, { entries: { name: string; isFolder: boolean }[]; pages?: number }> = { "b1|": { entries: [{ name: "a", isFolder: true }, { name: "x.pdf", isFolder: false }] }, "b1|a": { entries: [{ name: "y.pdf", isFolder: false }] } };
    const calls: string[] = [];
    const lister: ObjectLister = { async list(b, p, cursor, limit) { calls.push(`${b}|${p}|${cursor}|${limit}`); const t = tree[`${b}|${p}`]; if (!t) return { entries: [], next: null }; return cursor ? { entries: t.entries.slice(1), next: null } : { entries: t.entries.slice(0, 1), next: t.entries.length > 1 ? "1" : null }; } };
    expect(await listAllKeys(lister, ["b1"], { pageSize: 1 })).toEqual(["b1/a/y.pdf", "b1/x.pdf"]);
    expect(calls.length).toBeGreaterThan(2);
    await expect(listAllKeys({ list: async () => { throw new Error("down"); } }, ["b1"])).rejects.toThrow(ListingError);
    await expect(listAllKeys({ list: async () => ({ entries: [], next: "same" }) }, ["b1"])).rejects.toThrow(/did not advance/);
    const client = { storage: { from: () => ({ list: async (_p: string, o: { limit: number; offset: number }) => ({ data: o.offset === 0 ? [{ name: "k", id: null }, { name: "f.pdf", id: "1" }] : [], error: null }) }) } };
    expect(await supabaseLister(client as never).list("b", "", null, 2)).toEqual({ entries: [{ name: "k", isFolder: true }, { name: "f.pdf", isFolder: false }], next: "2" });
  });
  it("the live gate stays shut unless the owner's switch, the reviewed manifest's fingerprint and the credentials are ALL present", () => {
    const env = { M365_MIGRATE_LIVE: "1", M365_MIGRATE_LIVE_ACK: "abcdef0123456789", M365_TENANT_ID: "t", M365_CLIENT_ID: "c", M365_MIGRATE_SUPABASE_URL: "u", M365_MIGRATE_SUPABASE_SERVICE_KEY: "k" };
    const h = "abcdef0123456789" + "0".repeat(48);
    expect(liveGate({ env, phase: "transfer", manifestHash: h })).toEqual({ ok: true });
    expect(liveGate({ env: { ...env, M365_MIGRATE_LIVE: "0" }, phase: "transfer", manifestHash: h })).toEqual({ ok: false, open: "run_switch_off" });
    expect(liveGate({ env: { ...env, M365_MIGRATE_LIVE_ACK: "something-else" }, phase: "transfer", manifestHash: h })).toEqual({ ok: false, open: "acknowledgement_missing" });
    expect(liveGate({ env, phase: "transfer" })).toEqual({ ok: false, open: "acknowledgement_missing" });
    expect(liveGate({ env: { ...env, M365_MIGRATE_LIVE_ACK: "read-only-inventory" }, phase: "transfer", manifestHash: h })).toEqual({ ok: false, open: "acknowledgement_missing" });       // the read-only word never opens a writing phase
    expect(liveGate({ env: { ...env, M365_MIGRATE_LIVE_ACK: "read-only-inventory" }, phase: "inventory" })).toEqual({ ok: true });
    expect(liveGate({ env: { ...env, M365_MIGRATE_SUPABASE_SERVICE_KEY: undefined }, phase: "transfer", manifestHash: h })).toEqual({ ok: false, open: "credentials_missing" });
  });
  it("the live composition resolves the approved library through the database function and talks only to Microsoft Graph with the app token (recorded transport, no network)", async () => {
    const seenUrls: { url: string; auth: string | null }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => { seenUrls.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") }); return new Response(JSON.stringify({ id: "root-x", name: "root", folder: {}, parentReference: { driveId: "drive-x" } }), { status: 200, headers: { "content-type": "application/json" } }); }) as typeof fetch;
    const rpc = vi.fn(async (fn: string) => fn === "file_private_library_get" ? { data: [{ tenant_ref: "tenant-1", site_ref: "site-1", drive_ref: "drive-x", root_item_id: "root-x" }], error: null } : { data: null, error: { message: "unexpected" } });
    const admin = { rpc, storage: { from: () => ({ download: async () => ({ data: null, error: { statusCode: "404", message: "not found" } }), list: async () => ({ data: [], error: null }) }) } };
    const live = liveTarget({ admin: admin as never, tenantId: "tenant-1", clientId: "client-1", getToken: async () => "fictional-token", fetchImpl });
    const lib = await live.target.library("hr", C); expect(lib.ok).toBe(true);
    if (lib.ok) await lib.port.getItem("root-x");
    expect(rpc).toHaveBeenCalledWith("file_private_library_get", { p_company: C, p_group: "hr" });
    expect(seenUrls.length).toBeGreaterThan(0);
    for (const u of seenUrls) { expect(new URL(u.url).origin).toBe("https://graph.microsoft.com"); expect(u.auth).toBe("Bearer fictional-token"); }
    // another tenant than the registered app: refused before any Microsoft call
    const other = liveTarget({ admin: admin as never, tenantId: "tenant-2", clientId: "client-1", getToken: async () => "t", fetchImpl });
    const before = seenUrls.length; expect((await other.target.library("hr", C)).ok).toBe(false); expect(seenUrls.length).toBe(before);
    // the old store is read only: there is no write on the source port
    expect(Object.keys(live.source)).toEqual(["read"]);
    expect(await live.source.read("receipts", "x/y.pdf")).toBeNull();
  });
});

describe("D10 command words", () => {
  const mkTarget = () => { const base = fixtureTarget(); return { ...base, accessPolicy: () => ({ readers: ["grp-1"] }), library: async (g: AccessGroup) => ({ ok: true as const, lib: { group: g, tenantRef: "t", siteRef: `s-${g}`, driveId: drives[g].driveId, rootItemId: drives[g].rootId } as PrivateLibrary, port: strictSharePoint(drives[g]) as CloudFilePort }), fetchImpl: deps().fetchImpl, refs }; };
  it("a FRESH paginated listing drives the whole rehearsal: temporary, quarantined and unresolved objects stay held through transfer and transition, and a later writer stops the run", async () => {
    const rows = [
      put(row(1)), put(row(2)),                                                                                         // ready
      put(row(3, { key: `employee-documents/${C}/e3/tmp/f3.pdf.part`, path: `${C}/e3/tmp/f3.pdf.part` })),           // temporary
      put(row(4, { key: `crm-quarantine/${C}/q4/f.pdf`, bucket: "crm-quarantine", path: `${C}/q4/f.pdf`, family: "crm_working_file", module: "Sales" })),   // quarantined
      put(row(5, { state: "orphan" })),                                                                                 // unresolved: no record points at it
    ];
    writeFileSync(join(dir, "inv.json"), JSON.stringify({ version: 1, rows }));
    const pages: string[] = []; const listed = (): { bucket: string; path: string }[] => [...old.keys()].map((k) => ({ bucket: k.split("/")[0]!, path: k.split("/").slice(1).join("/") }));
    const lister = { async list(bucket: string, prefix: string, cursor: string | null, limit: number) {
      pages.push(`${bucket}|${prefix}|${cursor ?? ""}`);
      const under = listed().filter((o) => o.bucket === bucket && (prefix === "" || o.path.startsWith(`${prefix}/`)));
      const names = new Map<string, boolean>(); for (const o of under) { const rest = prefix ? o.path.slice(prefix.length + 1) : o.path; const [head, ...more] = rest.split("/"); names.set(head!, more.length > 0); }
      const all = [...names.entries()].sort(([a], [b]) => a.localeCompare(b)); const off = cursor ? Number(cursor) : 0;
      return { entries: all.slice(off, off + limit).map(([name, isFolder]) => ({ name, isFolder })), next: off + limit < all.length ? String(off + limit) : null };
    } };
    const out: string[] = []; const hooks = { log: (l: string) => out.push(l), lister, source: { read: async (b: string, p: string) => old.get(`${b}/${p}`) ?? null }, recordFacts: factsFromRows(() => seen), makeFixtureTarget: mkTarget as never };
    const common = ["--target", "fixture", "--inventory", join(dir, "inv.json"), "--source-listing", "fresh"];
    expect(await runPhaseCli(["inventory", ...common, "--manifest", join(dir, "m.json")], hooks)).toBe(0);
    expect(pages.length).toBeGreaterThan(2);                                                                             // folders were walked and listed in pages
    const m = JSON.parse(readFileSync(join(dir, "m.json"), "utf8")) as Manifest;
    expect(m.counts).toMatchObject({ ready: 2, temporary: 1, quarantined: 1, orphaned: 1 }); expect(m.listingProblems).toEqual([]);
    writeFileSync(join(dir, "appr.json"), JSON.stringify(approve(m, { phases: ["transfer", "transition"] })));
    const w = [...common, "--manifest", join(dir, "m.json"), "--approval", join(dir, "appr.json"), "--checkpoint", join(dir, "cp.json")];
    // a LATER WRITER: a new object appears in the old store after the review. The fresh listing sees it, the inventory does not name it: nothing is written.
    old.set(`employee-documents/${C}/late/new.pdf`, text("late")); const copiesBefore = await files();
    expect(await runPhaseCli(["transfer", ...w], hooks)).toBe(2); expect(out.join(" ")).toMatch(/listing_unreconciled|row_set_changed/); expect(await files()).toBe(copiesBefore); expect(refs.rows).toHaveLength(0);
    old.delete(`employee-documents/${C}/late/new.pdf`);
    expect(await runPhaseCli(["transfer", ...w, "--evidence", join(dir, "e1.json")], hooks)).toBe(1);                   // two copies verified; the held rows block retirement
    expect(await files()).toBe(2); expect(refs.rows).toHaveLength(0);
    expect(await runPhaseCli(["transition", ...w, "--evidence", join(dir, "e2.json")], hooks)).toBe(1);                 // two references recorded; still blocked by the three holds
    expect(refs.rows.filter((r) => r.state === "confirmed")).toHaveLength(2); expect(await files()).toBe(2);             // nothing was made for a held object
    const held = m.rows.filter((r) => r.hold).map((r) => r.id).sort(); expect(held).toHaveLength(3);
    for (const e of ["e1.json", "e2.json"]) { const ev = JSON.parse(readFileSync(join(dir, e), "utf8")) as { rows: { id: string; outcome: string }[] }; for (const r of ev.rows.filter((x) => held.includes(x.id))) expect(r.outcome).toMatch(/^skipped_|absent|in_progress/); }
    // 30 days later the review is still refused because of the holds
    expect(await runPhaseCli(["verify", ...common, "--manifest", join(dir, "m.json"), "--evidence", join(dir, "ev.json")], hooks)).toBe(1);
  });
  it("RECOVERY on fictional data: an interrupted registration resumes with the totals kept; a switched reference is restored to the held original; a copy-only item and a Microsoft-only file are told apart; nothing is deleted", async () => {
    const a = put(row(1)), b = put(row(2)), c = put(row(3)); const rows = [a, b, c]; const listing = rows.map((r) => r.key);
    const m = await runInventory(deps(), rows, listing); const appr = approve(m, { phases: ["transfer", "transition"] });
    expect((await runGuarded(deps(), rows, { reviewed: m, approval: appr, phase: "transfer", listing })).report!.totals).toEqual({ copied_verified: 3 });
    // the registration is interrupted after the first record (a power cut), then resumed under the same approval and checkpoint
    let n = 0;
    await expect(runGuarded(deps({ onStage: (_k, s) => { if (s === "registered" && ++n === 1) throw new StageCrash("power cut"); } }), rows, { reviewed: m, approval: appr, phase: "transition", listing })).rejects.toBeInstanceOf(StageCrash);
    expect(refs.rows.filter((r) => r.state === "confirmed")).toHaveLength(1);
    const copiesBefore = await files();
    const done = await runGuarded(deps(), rows, { reviewed: m, approval: appr, phase: "transition", listing });
    expect(done.report!.totals).toEqual({ already_migrated: 1, migrated: 2 }); expect(refs.rows.filter((r) => r.state === "confirmed")).toHaveLength(3);
    expect(await files()).toBe(copiesBefore);                                                                             // the resume made no second copy
    // a Microsoft-only file created after the cutover (no old original) and a copy that was never registered
    const newer = { ...row(9), key: `employee-documents/${C}/e9/new.pdf`, path: `${C}/e9/new.pdf` } as MigrationRow;
    refs.rows.push({ ...refs.rows[0]!, id: "rnew", record_id: rec(9), legacy: null, state: "confirmed" });
    // item c is switched back first; item b's original changes after the copy; item a stays switched
    refs.rows.find((r) => r.legacy === c.key)!.state = "confirmed";
    old.set(`${b.bucket}/${b.path}`, text("changed after the copy"));
    const orphanCopy = put(row(8));                                                                                       // present in the old store, never copied or registered
    const rep = await restoreOriginals({ refs, source: { read: async (bk, p) => old.get(`${bk}/${p}`) ?? null }, actor: "owner" }, [a, b, c, orphanCopy, newer], new Set([newer.key]));
    expect(rep.rows.map((r) => r.outcome)).toEqual(["restored_to_original", "blocked_original_changed", "restored_to_original", "nothing_to_restore_copy_only", "kept_new_in_microsoft"]);
    expect(rep).toMatchObject({ deletes: 0, totals: { restored_to_original: 2, blocked_original_changed: 1, nothing_to_restore_copy_only: 1, kept_new_in_microsoft: 1 } });
    expect(refs.rows.filter((r) => r.legacy === a.key || r.legacy === c.key).every((r) => r.state === "removed")).toBe(true);        // pointed back; the history row stays
    expect(refs.rows.find((r) => r.legacy === b.key)!.state).toBe("confirmed");                                           // blocked: not touched
    expect(refs.rows.find((r) => r.id === "rnew")!.state).toBe("confirmed");                                              // the Microsoft-only file is never reversed
    expect(old.has(`${a.bucket}/${a.path}`) && old.has(`${c.bucket}/${c.path}`)).toBe(true); expect(await files()).toBe(copiesBefore);           // nothing deleted anywhere
    expect((await restoreOriginals({ refs, source: { read: async (bk, p) => old.get(`${bk}/${p}`) ?? null }, actor: "owner" }, [a, c], new Set())).totals).toEqual({ nothing_to_restore_copy_only: 2 });   // running it again changes nothing more
  });
  it("refuses a live target unless every owner gate holds, contacting nothing; offers no word for cutover, retirement or deletion", async () => {
    const out: string[] = []; const live = vi.fn();
    for (const word of ["cutover", "delete", "purge", "retire"]) expect(await runPhaseCli([word], { log: (l) => out.push(l) })).toBe(2);
    const { rows } = { rows: [put(row(1))] };
    writeFileSync(join(dir, "inv.json"), JSON.stringify({ version: 1, rows }));
    expect(await runPhaseCli(["inventory", "--target", "live", "--inventory", join(dir, "inv.json"), "--manifest", join(dir, "m.json")], { log: (l) => out.push(l), env: {}, live: live as never, recordFacts: factsFromRows(() => seen) })).toBe(2);
    expect(live).not.toHaveBeenCalled(); expect(out.join(" ")).toMatch(/run_switch_off/); expect(existsSync(join(dir, "m.json"))).toBe(false);
  });
  it("runs inventory, transfer, transition, verify and the retention report as separate commands, and the report deletes nothing", async () => {
    const rows = [put(row(1)), put(row(2))];
    writeFileSync(join(dir, "inv.json"), JSON.stringify({ version: 1, rows })); writeFileSync(join(dir, "listing.json"), JSON.stringify({ version: 1, keys: rows.map((r) => r.key) }));
    const out: string[] = []; const common = ["--target", "fixture", "--inventory", join(dir, "inv.json"), "--source-listing", join(dir, "listing.json")];
    const hooks = { log: (l: string) => out.push(l), source: { read: async (b: string, p: string) => old.get(`${b}/${p}`) ?? null }, recordFacts: factsFromRows(() => seen), makeFixtureTarget: mkTarget as never };
    expect(await runPhaseCli(["inventory", ...common, "--manifest", join(dir, "m.json")], hooks)).toBe(0);
    const m = JSON.parse(readFileSync(join(dir, "m.json"), "utf8")) as Manifest;
    writeFileSync(join(dir, "appr.json"), JSON.stringify(approve(m)));
    const w = [...common, "--manifest", join(dir, "m.json"), "--approval", join(dir, "appr.json"), "--checkpoint", join(dir, "cp.json")];
    expect(await runPhaseCli(["transfer", ...common], hooks)).toBe(2);                                        // no manifest, approval or checkpoint
    expect(await runPhaseCli(["transfer", ...w, "--evidence", join(dir, "ev1.json")], hooks)).toBe(1);        // copies verified, retirement still blocked
    expect(refs.rows).toHaveLength(0);
    expect(await runPhaseCli(["transition", ...w, "--evidence", join(dir, "ev2.json")], hooks)).toBe(0);
    expect(refs.rows).toHaveLength(2);
    expect(await runPhaseCli(["verify", ...common, "--manifest", join(dir, "m.json"), "--evidence", join(dir, "ev3.json")], hooks)).toBe(0);
    // verification is bound to the reviewed items: if an original changed since the review, the command stops and writes NO evidence
    const r2 = rows[1]!; const orig = old.get(`${r2.bucket}/${r2.path}`)!; old.set(`${r2.bucket}/${r2.path}`, text("changed since review"));
    out.length = 0; expect(await runPhaseCli(["verify", ...common, "--manifest", join(dir, "m.json"), "--evidence", join(dir, "ev-drift.json")], hooks)).toBe(2);
    expect(out.join(" ")).toMatch(/not the reviewed inventory \(source_changed, class_changed\)/); expect(existsSync(join(dir, "ev-drift.json"))).toBe(false);
    old.set(`${r2.bucket}/${r2.path}`, orig);
    expect(await runPhaseCli(["verify", ...common, "--evidence", join(dir, "ev-nomanifest.json")], hooks)).toBe(2);       // a verify without the reviewed manifest is refused
    expect(existsSync(join(dir, "ev-nomanifest.json"))).toBe(false);
    const ledger = join(dir, "ledger.json"); const evFile = join(dir, "ev3.json"); const man = join(dir, "m.json");
    const ret = async (extra: string[], at: string, ev = evFile) => { out.length = 0; const code = await runPhaseCli(["retention", "--ledger", ledger, "--manifest", man, "--evidence", ev, ...extra], { ...hooks, now: () => new Date(at) }); return { code, j: JSON.parse(out[0]!) as { eligibleForOwnerReview: boolean; reasons: string[] } }; };
    expect((await ret(["--transition-verified-at", "2027-02-01T00:00:00Z", "--recovery-open", "0"], "2027-03-01T00:00:00Z")).j.reasons).toContain("write_cutover_not_accepted");
    expect(out.join(" ")).toMatch(/Nothing was deleted/);
    // the evidence of a SIMULATED run (this one) is never accepted as live, however long ago the dates were
    const sim = await ret(["--cutover-accepted-at", "2027-02-05T00:00:00Z", "--recovery-open", "0"], "2027-03-08T00:00:00Z");
    expect(sim.code).toBe(1); expect(sim.j.reasons).toContain("evidence_not_live");
    // the same evidence edited by hand to say it was a real run no longer matches its own fingerprint
    const live = JSON.parse(readFileSync(evFile, "utf8")); writeFileSync(join(dir, "edited.json"), JSON.stringify({ ...live, target: "live", simulated: false, generatedAt: "2027-03-07T00:00:00Z" }));
    expect((await ret(["--recovery-open", "0"], "2027-03-08T00:00:00Z", join(dir, "edited.json"))).j.reasons).toContain("evidence_refused");
    // real-run evidence is what the tool writes for a live target (built here by the same function; no real service is involved)
    // the same real verification result, marked as from the real target and re-signed (no real service is involved): one bound result per reviewed item
    const realOf = (at: string, o: Record<string, unknown> = {}) => { const { integrity: _i, ...b } = JSON.parse(readFileSync(evFile, "utf8")); const body = { ...b, target: "live", simulated: false, generatedAt: at, ...o }; return { ...body, integrity: integrityOf(body) }; };
    expect(JSON.parse(readFileSync(evFile, "utf8"))).toMatchObject({ phase: "verify", mode: "dry-run", totals: { already_migrated: 2 } });
    const realBody = realOf("2027-03-07T00:00:00Z");
    writeFileSync(join(dir, "real.json"), JSON.stringify(realBody));
    expect((await ret([], "2027-03-08T00:00:00Z", join(dir, "real.json"))).j.reasons).toContain("evidence_refused");                                        // the open-recovery count must be stated
    expect((await ret(["--recovery-open", "1"], "2027-03-08T00:00:00Z", join(dir, "real.json"))).j.reasons).toContain("recovery_in_progress");
    // an apply-only evidence file (the transition run's own result, as the tool wrote it) is refused, however real it is made to look
    const { integrity: _t, ...tb } = JSON.parse(readFileSync(join(dir, "ev2.json"), "utf8")); const tbody = { ...tb, target: "live", simulated: false, generatedAt: "2027-03-07T00:00:00Z" };
    writeFileSync(join(dir, "apply.json"), JSON.stringify({ ...tbody, integrity: integrityOf(tbody) }));
    expect((await ret(["--recovery-open", "0"], "2027-03-08T00:00:00Z", join(dir, "apply.json"))).j.reasons).toContain("evidence_refused");
    // a reviewed item swapped for another, with the same totals, is refused at the command
    const { integrity: _s, ...sb } = realBody; const swap = { ...sb, rows: sb.rows.map((r: { id: string }, i: number) => (i === 0 ? { ...r, id: "0".repeat(16) } : r)) };
    writeFileSync(join(dir, "swap.json"), JSON.stringify({ ...swap, integrity: integrityOf(swap) }));
    expect((await ret(["--recovery-open", "0"], "2027-03-08T00:00:00Z", join(dir, "swap.json"))).j.reasons).toContain("evidence_refused");
    const eligible = await ret(["--recovery-open", "0"], "2027-03-08T00:00:00Z", join(dir, "real.json"));      // 30 days after the later of the two dates, real-run evidence naming this manifest, every row accounted for
    expect(eligible).toMatchObject({ code: 0, j: { eligibleForOwnerReview: true, reasons: [] } });
    expect(await runPhaseCli(["retention", "--ledger", ledger, "--manifest", man, "--evidence", join(dir, "real.json"), "--cutover-accepted-at", "2027-01-01T00:00:00Z", "--recovery-open", "0"], { ...hooks, now: () => new Date("2027-03-08T00:00:00Z") })).toBe(2);   // a recorded date is never moved
    expect(out.join(" ")).toMatch(/already recorded/);
    const other = JSON.parse(readFileSync(man, "utf8")); writeFileSync(join(dir, "m2.json"), JSON.stringify({ ...other, hash: "f".repeat(64) }));
    expect(await runPhaseCli(["retention", "--ledger", ledger, "--manifest", join(dir, "m2.json"), "--evidence", join(dir, "real.json")], { ...hooks, now: () => new Date("2027-03-08T00:00:00Z") })).toBe(2);        // a manifest whose fingerprint does not match itself
    // a later change restarts the clock; with the real-run evidence dated before it, the review is refused until a newer run
    expect((await ret(["--later-change-at", "2027-03-08T00:00:00Z", "--recovery-open", "0"], "2027-04-01T00:00:00Z", join(dir, "real.json"))).j.reasons).toEqual(expect.arrayContaining(["evidence_stale", "thirty_days_not_complete"]));
    const fresh = realOf("2027-03-30T00:00:00Z");
    writeFileSync(join(dir, "fresh.json"), JSON.stringify(fresh));
    const done = await ret(["--recovery-open", "0"], "2027-04-01T00:00:00Z", join(dir, "fresh.json"));
    expect(done.j.reasons).toEqual(["thirty_days_not_complete"]);      // 30 days from the later change, not from the first dates
    expect(sha256Hex(new TextEncoder().encode("x")).length).toBe(64);
    expect(await files()).toBe(2);                                                                             // the report removed nothing
  });
});
