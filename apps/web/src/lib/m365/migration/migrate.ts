// Existing-file migration to Microsoft 365 (Phase 3). DRY-RUN FIRST; resumable; never deletes, purges or edits a source row; never reads from or writes to hosted anything by itself:
// everything it touches comes through the ports below, so a rehearsal runs on synthetic fixtures and the in-memory FakeDrive.
//
// One row, in order:   read the recorded original -> (apply only) copy into the approved library under an opaque name -> VERIFY the real content (length + SHA-256), the destination
// (exact drive, parent folder, file not folder/shortcut), the version, and the access -> ONLY THEN register the reference (file_private_refs, legacy_source = the old key).
// A mismatch registers nothing, leaves the source reference untouched, and blocks retirement. No failover to a different copy, ever: an old record keeps reading its recorded original
// until its reference exists and verifies (hr-private.ts looks the reference up first).
import { CloudError, type CloudFilePort, type CloudItem } from "../types";
import { sha256Hex } from "../hash";
import { UploadError, uploadFileToSession } from "../upload-client";
import { ensureChain, findByName, GROUP_OF, type AccessGroup, type Family, type PrivateLibrary, type RefStore } from "../private-store";
import { proveAccess, type AccessPolicy } from "./access";
import { legacyDestination } from "../legacy-resolve";
import { allSafe, migrationFileName, migrationFolderSegments } from "./paths";
import { contentProblem, factProblem, pathParent, pinnedHash, rowProblem, type RecordFacts } from "./validity";

export type RowState = "live" | "removed" | "orphan" | "in_progress";
export type MigrationRow = {
  /** Stable id of the OLD location, `bucket/path`. It becomes the reference's legacy_source (the idempotency key). */
  key: string; module: string; family: Family; companyId: string; recordId: string; slot?: string; purpose: string; mime: string; bucket: string; path: string;
  /** live = a record points at it; removed = the record was removed; orphan = no record; in_progress = an upload attempt that never finished. */
  state: RowState;
};
/** READ ONLY by construction: this interface has no write, move or delete, so the tool cannot change the old store. */
export interface SourcePort { read(bucket: string, path: string): Promise<Uint8Array | null> }
export type Stage = "copied" | "verified" | "registered" | "blocked";
export type CheckpointEntry = { stage: Stage; itemId?: string; versionId?: string; sha256?: string; size?: number; reason?: string };
export interface CheckpointStore { get(key: string): CheckpointEntry | undefined; set(key: string, e: CheckpointEntry): void }
export class MemoryCheckpoints implements CheckpointStore {
  readonly map = new Map<string, CheckpointEntry>();
  get(k: string) { return this.map.get(k); }
  set(k: string, e: CheckpointEntry) { this.map.set(k, e); }
}
export type MigrationDeps = {
  source: SourcePort; refs: RefStore; checkpoints: CheckpointStore;
  library(group: AccessGroup, companyId: string): Promise<{ ok: true; lib: PrivateLibrary; port: CloudFilePort } | { ok: false; message: string }>;
  fetchImpl: typeof fetch;
  /** The owner's POSITIVE, company-specific access evidence (who may read this company's files of this kind). Absent or null for a company = access unproven = a block, never a pass. See access.ts. */
  accessPolicy?: AccessPolicy;
  /** Id recorded as the actor of the registration (a dedicated migration identity, never a person). */
  actorId: string;
  maxBytes?: number;
  /** The AUTHORITATIVE record list (an independent export, never the inventory's own claim): each record's company and parent. Absent = every row is "record_unproven" and nothing is copied. */
  recordFacts?: RecordFacts;
  /** Rehearsal hook, called after each stage is saved: a throw here simulates a crash. */
  onStage?(key: string, stage: Stage): void;
};
export type Outcome =
  | "would_copy" | "already_migrated" | "migrated" | "copied_verified"
  | "skipped_removed" | "skipped_orphan" | "skipped_in_progress" | "skipped_shared" | "skipped_temporary" | "skipped_quarantined" | "absent" | "newer_reference_exists"
  | "library_unready" | "retry" | "mismatch" | "destination_wrong" | "access_unproven"
  | "ownership_conflict" | "ambiguous_mapping" | "mapping_conflict" | "invalid_row" | "record_unproven" | "record_mismatch" | "inventory_unreconciled";
export type RowReport = { key: string; module: string; companyId: string; outcome: Outcome; detail?: string };
export type Report = { mode: "dry-run" | "apply"; rows: RowReport[]; totals: Record<string, number>; byModule: Record<string, Record<string, number>>; byCompany: Record<string, Record<string, number>>; retirementBlocked: boolean; blockers: string[] };

const DEFAULT_MAX = 25 * 1024 * 1024;
/** Quarantined and temporary objects are HELD by the reviewed manifest; the engine itself also refuses them, so a transfer or a transition can never copy or register one whatever a manifest says. */
export const QUARANTINE_BUCKETS = ["crm-quarantine", "proj-quarantine"];
export const TEMP_PATH = /(^|\/)(tmp|temp|\.tmp)(\/|$)|\.(part|tmp|crdownload)$/i;
const BLOCKING: Outcome[] = ["skipped_temporary", "skipped_quarantined", "skipped_orphan", "skipped_removed", "mismatch", "destination_wrong", "access_unproven", "absent", "skipped_shared", "skipped_in_progress", "library_unready", "retry", "newer_reference_exists", "invalid_row", "record_unproven", "record_mismatch", "inventory_unreconciled", "ownership_conflict", "ambiguous_mapping", "mapping_conflict"];

/**
 * AUTHORITATIVE OWNERSHIP of an old path. The old stores keep the owning company as the first segment of the path (HR buckets, Sales, Projects and logos alike), and HR letters, documents, identity,
 * insurance and receipts keep the employee as the second. A row whose declared company is not the company its own path belongs to is never migrated under the declared one: that would file one
 * company's letter in another company's library. Pinned quotation assets are addressed by proposal, so they carry no company segment and are checked by their record instead.
 */
export function pathOwnerConflict(r: Pick<MigrationRow, "bucket" | "path" | "companyId">): boolean {
  if (r.bucket === "quotation-assets") return false;
  const first = r.path.split("/")[0] ?? "";
  return first.toLowerCase() !== r.companyId.toLowerCase();
}
/** Two LIVE rows with different source keys that claim the same family, record and slot cannot both be that record's file: a record has one current file per slot. */
export function ambiguousMappings(rows: MigrationRow[]): Set<string> {
  const byTarget = new Map<string, Set<string>>();
  for (const r of rows) if (r.state === "live") (byTarget.get(`${r.family}:${r.recordId}:${r.slot ?? "file"}`) ?? byTarget.set(`${r.family}:${r.recordId}:${r.slot ?? "file"}`, new Set()).get(`${r.family}:${r.recordId}:${r.slot ?? "file"}`)!).add(r.key);
  const out = new Set<string>();
  for (const r of rows) if (r.state === "live" && (byTarget.get(`${r.family}:${r.recordId}:${r.slot ?? "file"}`)?.size ?? 0) > 1) out.add(r.key);
  return out;
}

/** Classification that needs no Microsoft call: a path referenced by two different live records is SHARED and waits for an owner decision (a copy per record would break the one-file-one-meaning rule). */
export function classify(rows: MigrationRow[]): Map<string, "ready" | "shared" | "removed" | "orphan" | "in_progress"> {
  const liveByPath = new Map<string, Set<string>>();
  for (const r of rows) if (r.state === "live") (liveByPath.get(`${r.bucket}/${r.path}`) ?? liveByPath.set(`${r.bucket}/${r.path}`, new Set()).get(`${r.bucket}/${r.path}`)!).add(`${r.family}:${r.recordId}:${r.slot ?? "file"}`);
  const out = new Map<string, "ready" | "shared" | "removed" | "orphan" | "in_progress">();
  for (const r of rows) {
    out.set(`${r.key}#${r.recordId}`, r.state === "removed" ? "removed" : r.state === "orphan" ? "orphan" : r.state === "in_progress" ? "in_progress" : (liveByPath.get(`${r.bucket}/${r.path}`)?.size ?? 0) > 1 ? "shared" : "ready");
  }
  return out;
}

/** Independent completeness check: `listing` is a SEPARATE export of every object key in the old store. Both directions must agree. Nothing here clears retirement by itself. */
export function reconcileInventory(rows: MigrationRow[], listing: string[] | undefined): string[] {
  if (listing === undefined) return [rows.length === 0 ? "empty_inventory_unreconciled" : "inventory_unreconciled"];
  const have = new Set(rows.map((r) => r.key)), listed = new Set(listing);
  const out: string[] = [];
  if ([...listed].some((k) => !have.has(k))) out.push("inventory_incomplete");          // the store holds something the inventory does not describe
  if ([...have].some((k) => !listed.has(k))) out.push("inventory_unlisted");            // the inventory describes something the independent listing does not show
  return out;
}

export type MigrateOptions = {
  apply: boolean; listing?: string[];
  /** "verified": copy and verify each original but register NO reference (the transfer phase). The reference transition is a separate, later run. */
  stopAfter?: "verified";
  /** The reference transition: record references for copies that already exist and are verified. It never uploads and never creates a folder; a missing copy is a retry outcome that names the transfer phase. */
  registerOnly?: boolean;
  /** Rows of different companies and kinds may run side by side (at most 4 lanes); rows of ONE company and kind always run one after another, so a shared parent folder is never created twice at once. */
  concurrency?: number;
};
export async function migrate(deps: MigrationDeps, rows: MigrationRow[], opts: MigrateOptions = { apply: false }): Promise<Report> {
  const klass = classify(rows);
  const ambiguous = ambiguousMappings(rows);
  // APPLY needs the independent listing to match the inventory in BOTH directions, decided here (not only by the command line): otherwise nothing is read, copied or registered.
  if (opts.apply && reconcileInventory(rows, opts.listing).length > 0) {
    const refused = rows.map((r): RowReport => ({ key: r.key, module: r.module, companyId: r.companyId, outcome: "inventory_unreconciled", detail: "the independent source listing is missing or does not match the inventory" }));
    return summarise("apply", refused, reconcileInventory(rows, opts.listing));
  }
  const work = async (r: MigrationRow): Promise<RowReport> => {
    const k = klass.get(`${r.key}#${r.recordId}`)!;
    const base = { key: r.key, module: r.module, companyId: r.companyId };
    const done = (outcome: Outcome, detail?: string): RowReport => ({ ...base, outcome, ...(detail ? { detail } : {}) });
    if (QUARANTINE_BUCKETS.includes(r.bucket)) return done("skipped_quarantined");
    if (TEMP_PATH.test(r.path)) return done("skipped_temporary");
    if (k === "removed") return done("skipped_removed");
    if (k === "orphan") return done("skipped_orphan");
    if (k === "in_progress") return done("skipped_in_progress");
    if (k === "shared") return done("skipped_shared");
    if (pathOwnerConflict(r)) return done("ownership_conflict", "the old path belongs to a different company than the one declared");
    if (ambiguous.has(r.key)) return done("ambiguous_mapping", "more than one old file claims this record and slot; an owner decision is needed");
    const bad = await rowRefusal(deps, r); if (bad) return done(bad[0], bad[1]);
    try { return done(...(await one(deps, r, opts.apply, { stopAfter: opts.stopAfter, registerOnly: opts.registerOnly }))); }
    catch (e) {
      if (e instanceof StageCrash) throw e;                                                      // a rehearsal crash is not an outcome
      return done("retry", e instanceof CloudError ? e.kind : e instanceof UploadError ? `upload_${e.kind}` : "unexpected");                   // fixed words only: no exception text, no file or person names
    }
  };
  const results: RowReport[] = new Array(rows.length);
  const lanes = new Map<string, number[]>();
  rows.forEach((r, i) => { const key = `${r.family}|${r.companyId.toLowerCase()}`; (lanes.get(key) ?? lanes.set(key, []).get(key)!).push(i); });
  const queue = [...lanes.values()];
  const width = Math.max(1, Math.min(Math.floor(opts.concurrency ?? 1) || 1, 4));
  await Promise.all(Array.from({ length: Math.min(width, queue.length) }, async () => {
    for (;;) { const lane = queue.shift(); if (!lane) return; for (const i of lane) results[i] = await work(rows[i]!); }
  }));
  return summarise(opts.apply ? "apply" : "dry-run", results, reconcileInventory(rows, opts.listing));
}
/** Everything that must hold BEFORE a byte is read or sent: the row fits its bucket, family, purpose, slot and type, and the authoritative record agrees on its company and parent. */
export async function rowRefusal(deps: MigrationDeps, r: MigrationRow): Promise<[Outcome, string] | null> {
  const p = rowProblem(r); if (p) return ["invalid_row", p];
  if (!deps.recordFacts) return ["record_unproven", "no authoritative record list was supplied"];
  let fact; try { fact = await deps.recordFacts(r.family, r.recordId); } catch { return ["record_unproven", "the authoritative record list could not be read"]; }
  if (!fact) return ["record_mismatch", "the record is not in the authoritative list"];
  if (fact.companyId.toLowerCase() !== r.companyId.toLowerCase()) return ["record_mismatch", "the record belongs to a different company"];
  if (r.bucket === "company-logos" ? r.recordId.toLowerCase() !== r.companyId.toLowerCase() && (fact.parentId ?? "").toLowerCase() !== pathParent(r).toLowerCase()
      : (fact.parentId ?? "").toLowerCase() !== pathParent(r).toLowerCase()) return ["record_mismatch", "the record's parent is not the one the old path names"];
  const f = factProblem(r, fact); if (f) return ["record_mismatch", f];
  return null;
}
export class StageCrash extends Error {}
const stage = (deps: MigrationDeps, key: string, e: CheckpointEntry) => { deps.checkpoints.set(key, e); try { deps.onStage?.(key, e.stage); } catch (x) { throw new StageCrash(x instanceof Error ? x.message : "crash"); } };

type Lib = { ok: true; lib: PrivateLibrary; port: CloudFilePort } | { ok: false; message: string };
type Bad = { ok: false; outcome: Outcome; detail: string };

/** Read-only walk of the expected folder chain. null = a folder is missing (nothing is created here). */
async function findChain(l: { lib: PrivateLibrary; port: CloudFilePort }, segments: string[]): Promise<CloudItem | null> {
  let parent = l.lib.rootItemId; let last: CloudItem | null = null;
  for (const seg of segments) {
    let hit: CloudItem | null = null; let cursor: string | null = null;
    for (let i = 0; i < 50 && !hit; i++) { const p = await l.port.listChildren(parent, cursor); hit = p.items.find((x) => x.isFolder && !x.isShortcut && x.name === seg && x.driveId === l.lib.driveId) ?? null; if (!p.nextCursor) break; cursor = p.nextCursor; }
    if (!hit) return null;
    parent = hit.id; last = hit;
  }
  return last;
}

/** Readiness of the destination for THIS company and kind of file, without any write: the library is configured, its root is a folder of the approved drive, and the access evidence for this company holds on it. */
async function destinationReady(deps: MigrationDeps, group: AccessGroup, companyId: string, l: Lib): Promise<Bad | null> {
  if (!l.ok) return { ok: false, outcome: "library_unready", detail: "destination not configured" };
  const root = await l.port.getItem(l.lib.rootItemId);
  if (!root || !root.isFolder || root.isShortcut || root.driveId !== l.lib.driveId) return { ok: false, outcome: "destination_wrong", detail: "the approved library folder is not where it should be" };
  if (!(await proveAccess(l.port, root.id, deps.accessPolicy?.(group, companyId) ?? null))) return { ok: false, outcome: "access_unproven", detail: "the library's access could not be proven for this company" };
  return null;
}

async function one(deps: MigrationDeps, r: MigrationRow, apply: boolean, mode: { stopAfter?: "verified"; registerOnly?: boolean } = {}): Promise<[Outcome, string?]> {
  const { stopAfter, registerOnly } = mode;
  const slot = r.slot ?? "file";
  const bytes = await deps.source.read(r.bucket, r.path);
  if (!bytes) return ["absent", "the recorded original is not in the old store"];
  const sha = sha256Hex(bytes);
  const content = contentProblem(r, bytes); if (content) return ["invalid_row", content];
  const pinned = pinnedHash(r); if (pinned && pinned !== sha) return ["invalid_row", "a pinned picture's name is its content hash and the bytes do not match it"];
  const cur = await deps.refs.current(r.family, r.recordId, slot);
  // the durable source mapping is checked BEFORE anything is copied: an old file already mapped to another record, family, purpose or place is never mapped a second time
  const mapped = deps.refs.bySource ? await deps.refs.bySource(r.key) : null;
  if (mapped && !sameMapping(mapped, r, slot)) return ["mapping_conflict", "this old file is already mapped to a different record, family, purpose or place"];
  const group = GROUP_OF[r.family];
  const segments = migrationFolderSegments(r), name = migrationFileName(r);
  if (!allSafe(segments, name)) return ["destination_wrong", "a generated folder or file name is not an acceptable name"];
  if (cur && (cur.sha256 !== sha || cur.size_bytes !== bytes.length)) return ["newer_reference_exists", "a different file is already recorded for this record; nothing is replaced by the migration"];
  const l = await deps.library(group, r.companyId);
  const notReady = await destinationReady(deps, group, r.companyId, l);
  if (notReady) return [notReady.outcome, notReady.detail];
  const lib = l as { ok: true; lib: PrivateLibrary; port: CloudFilePort };
  if (cur) {                                                                                      // EVERY run: the existing reference must STILL be this record's file, in this exact place
    if (cur.company_id !== r.companyId || cur.family !== r.family || cur.record_id !== r.recordId || cur.slot !== slot) return ["destination_wrong", "the reference belongs to a different record"];
    // the reference must be THIS source key's own durable mapping: same key, purpose and destination. Identical bytes recorded some other way (another key, a native upload) prove nothing about this original.
    if (cur.legacy_source !== r.key || cur.purpose !== r.purpose || (cur.destination ?? null) !== legacyDestination(r.bucket, r.path)) return ["mapping_conflict", "the recorded reference is not the mapping of this exact old file"];
    if (cur.drive_ref !== lib.lib.driveId || cur.tenant_ref !== lib.lib.tenantRef || cur.site_ref !== lib.lib.siteRef || cur.opaque_name !== name) return ["destination_wrong", "the reference does not point at the approved library and file name"];
    const folder = await findChain(lib, segments);
    if (!folder) return ["destination_wrong", "the approved folder for this record is missing"];
    const v = await verifyDestination(deps, group, lib, r, bytes, sha, { itemId: cur.item_id, versionId: cur.version_id, folderId: folder.id, name });
    return v.ok ? ["already_migrated"] : [v.outcome, v.detail];
  }
  if (!apply) return ["would_copy"];

  // the transition phase never writes to Microsoft: the verified copy must already be there
  const folder = registerOnly ? await findChain(lib, segments) : await ensureChain(lib, segments);
  if (!folder) return ["retry", "the verified copy is not there yet; run the transfer phase first"];
  let item = await findByName(lib.port, folder.id, name);
  if (!item && registerOnly) return ["retry", "the verified copy is not there yet; run the transfer phase first"];                                       // a resumed run or a lost reply: the copy may already be there
  if (!item) {
    const s = await lib.port.createUploadSession(folder.id, name);
    const file = Object.assign(new Blob([bytes.slice().buffer as ArrayBuffer]), { name });
    await uploadFileToSession(file, { address: s.address, expiresAt: s.expiresAt }, { fetchImpl: deps.fetchImpl, sleep: async () => undefined, maxRetries: 2 });
    item = await findByName(lib.port, folder.id, name);
    if (!item) return ["retry", "the copy was not found after upload"];
  }
  stage(deps, r.key, { stage: "copied", itemId: item.id, sha256: sha, size: bytes.length });

  const v = await verifyDestination(deps, group, lib, r, bytes, sha, { itemId: item.id, versionId: item.versionId ?? "", folderId: folder.id, name });
  if (!v.ok) { deps.checkpoints.set(r.key, { stage: "blocked", itemId: item.id, sha256: sha, size: bytes.length, reason: v.outcome }); return [v.outcome, v.detail]; }
  stage(deps, r.key, { stage: "verified", itemId: item.id, versionId: v.versionId, sha256: sha, size: bytes.length });
  if (stopAfter === "verified") return ["copied_verified"];      // the transfer phase ends here: the copy is verified, no reference is recorded yet

  await deps.refs.register({ actor: deps.actorId, company: r.companyId, family: r.family, record: r.recordId, slot, purpose: r.purpose, lib: lib.lib, itemId: item.id, versionId: v.versionId, size: bytes.length, sha256: sha, mime: r.mime, opaque: name, submission: null, replace: false, legacySource: r.key, destination: legacyDestination(r.bucket, r.path) });
  // the database's answer is not enough: the CURRENT reference for this record must be exactly this mapping (source key, company, family, purpose, destination, item, revision and bytes)
  const after = await deps.refs.current(r.family, r.recordId, slot);
  const bad = (why: string): [Outcome, string] => { deps.checkpoints.set(r.key, { stage: "blocked", itemId: item!.id, sha256: sha, size: bytes.length, reason: "mapping_conflict" }); return ["mapping_conflict", why]; };
  if (!after || !sameMapping(after, r, slot) || after.item_id !== item.id || after.version_id !== v.versionId || after.sha256 !== sha || after.size_bytes !== bytes.length || after.state !== "confirmed")
    return bad("after registering, the current reference is not exactly this mapping");
  // ... and it must point at the APPROVED library: tenant, site, drive and the generated name; then the bytes are read back from that exact place once more
  if (after.tenant_ref !== lib.lib.tenantRef || after.site_ref !== lib.lib.siteRef || after.drive_ref !== lib.lib.driveId || after.opaque_name !== name) return bad("after registering, the reference does not name the approved library and file");
  const again = await verifyDestination(deps, group, lib, r, bytes, sha, { itemId: item.id, versionId: v.versionId, folderId: folder.id, name });
  if (!again.ok) return bad("after registering, the file at the recorded place could not be verified again");
  stage(deps, r.key, { stage: "registered", itemId: item.id, versionId: v.versionId, sha256: sha, size: bytes.length });
  return ["migrated"];
}

/** A reference is THIS row's mapping only when its source key, company, family, record, slot, purpose and destination are all this row's. */
const sameMapping = (x: { legacy_source?: string | null; company_id: string; family: Family; record_id: string; slot: string; purpose: string; destination?: string | null; state?: string }, r: MigrationRow, slot: string) =>
  x.legacy_source === r.key && x.company_id.toLowerCase() === r.companyId.toLowerCase() && x.family === r.family && x.record_id.toLowerCase() === r.recordId.toLowerCase() && x.slot === slot
  && x.purpose === r.purpose && (x.destination ?? null) === legacyDestination(r.bucket, r.path) && (x.state ?? "confirmed") === "confirmed";

async function verifyDestination(deps: MigrationDeps, group: AccessGroup, l: { lib: PrivateLibrary; port: CloudFilePort }, r: MigrationRow, source: Uint8Array, sha: string, at: { itemId: string; versionId: string; folderId: string; name: string }):
  Promise<{ ok: true; versionId: string } | Bad> {
  const port = l.port;
  const it = await port.getItem(at.itemId);
  if (!it) return { ok: false, outcome: "destination_wrong", detail: "the copy is missing at the destination" };
  if (it.isFolder || it.isShortcut || it.driveId !== l.lib.driveId || it.parentId !== at.folderId || it.name !== at.name) return { ok: false, outcome: "destination_wrong", detail: "the copy is not the named file in the approved library folder" };
  if (!it.versionId || (at.versionId && it.versionId !== at.versionId)) return { ok: false, outcome: "destination_wrong", detail: "the version is not the one recorded" };
  const got = await port.readVersion(it.id, it.versionId, deps.maxBytes ?? DEFAULT_MAX);
  if (got.length !== source.length || sha256Hex(got) !== sha) return { ok: false, outcome: "mismatch", detail: "length or SHA-256 differs from the recorded original" };
  const again = await port.getItem(it.id);
  if (!again || again.versionId !== it.versionId || again.parentId !== at.folderId) return { ok: false, outcome: "destination_wrong", detail: "the copy changed while it was being verified" };
  if (!(await proveAccess(port, it.id, deps.accessPolicy?.(group, r.companyId) ?? null))) return { ok: false, outcome: "access_unproven", detail: "the library's access could not be proven for this company" };
  return { ok: true, versionId: it.versionId };
}

function summarise(mode: "dry-run" | "apply", rows: RowReport[], inventoryBlockers: string[]): Report {
  const totals: Record<string, number> = {}; const byModule: Report["byModule"] = {}; const byCompany: Report["byCompany"] = {};
  for (const r of rows) {
    totals[r.outcome] = (totals[r.outcome] ?? 0) + 1;
    (byModule[r.module] ??= {})[r.outcome] = (byModule[r.module]![r.outcome] ?? 0) + 1;
    (byCompany[r.companyId] ??= {})[r.outcome] = (byCompany[r.companyId]![r.outcome] ?? 0) + 1;
  }
  const blockers = [...new Set([...rows.filter((r) => BLOCKING.includes(r.outcome)).map((r) => r.outcome as string), ...inventoryBlockers])];
  return { mode, rows, totals, byModule, byCompany, retirementBlocked: blockers.length > 0 || rows.some((r) => r.outcome === "would_copy" || r.outcome === "copied_verified"), blockers };
}
