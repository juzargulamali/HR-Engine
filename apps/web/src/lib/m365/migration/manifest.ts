// D10: the REVIEWED INVENTORY (manifest). A fresh, read-only pass over the old store that classifies every object and fingerprints what the owner will approve. A later transfer is bound to it:
// if any byte, class, company, library identity or approval differs, the run stops BEFORE anything is written. Restricted evidence: opaque row ids (hash of the old key), counts and identities of
// approved libraries; never a file name, path, address, person or pay value. Pure apart from the ports it is given (all read-only).
import { sha256Hex } from "../hash";
import { GROUP_OF, type AccessGroup } from "../private-store";
import { rowId } from "./checkpoints";
import { QUARANTINE_BUCKETS, TEMP_PATH, ambiguousMappings, classify, pathOwnerConflict, reconcileInventory, rowRefusal, type MigrationDeps, type MigrationRow } from "./migrate";
import { rowProblem } from "./validity";

export type RowClass =
  | "ready" | "already_migrated" | "removed" | "orphaned" | "in_progress" | "shared_path" | "quarantined" | "temporary" | "missing" | "conflicting" | "invalid" | "record_unproven";
/** Only these are ever copied. Every other class is HELD for a named owner and blocks retirement. */
export const COPYABLE: RowClass[] = ["ready", "already_migrated"];
/** Each approved row is bound to: its company, family, parent record (hashed), slot, purpose, audience (access group), the destination library it would be written to (hashed) and the exact revision (sha256 and size). If ANY of them differs in a fresh pass, nothing is written. */
export type ManifestRow = { id: string; module: string; company: string; family: string; record: string; slot: string; purpose: string; audience: string; destination: string | null; class: RowClass; sha256: string | null; size: number | null; hold: boolean };
export type LibraryIdentity = { company: string; group: AccessGroup; tenantHash: string; siteHash: string; driveHash: string; rootHash: string };
export type Manifest = { version: 1; rows: ManifestRow[]; libraries: LibraryIdentity[]; counts: Record<string, number>; listingProblems: string[]; hash: string };

export { QUARANTINE_BUCKETS };
const short = (v: string) => sha256Hex(new TextEncoder().encode(v)).slice(0, 16);
export const manifestHash = (m: Pick<Manifest, "rows" | "libraries" | "listingProblems">) =>
  sha256Hex(new TextEncoder().encode(JSON.stringify({ r: [...m.rows].sort((a, b) => a.id.localeCompare(b.id)), l: [...m.libraries].sort((a, b) => `${a.company}${a.group}`.localeCompare(`${b.company}${b.group}`)), p: m.listingProblems })));

/** The exact identity of one reviewed item: who it belongs to, where it goes and which bytes. Verification evidence carries this for every item, so a result can only stand for the item that was reviewed. */
export const bindOf = (r: ManifestRow): string => short(JSON.stringify([r.id, r.module, r.company, r.family, r.record, r.slot, r.purpose, r.audience, r.destination, r.sha256, r.size]));
/** Classify ONE row with reads only. Never copies, never registers. Order matters: the most specific reason wins and every reason but "ready" is a hold. */
export async function classifyRow(deps: MigrationDeps, rows: MigrationRow[], r: MigrationRow, ctx = { klass: classify(rows), amb: ambiguousMappings(rows) }): Promise<{ class: RowClass; sha256: string | null; size: number | null }> {
  const none = (c: RowClass) => ({ class: c, sha256: null, size: null });
  if (QUARANTINE_BUCKETS.includes(r.bucket)) return none("quarantined");
  if (TEMP_PATH.test(r.path)) return none("temporary");
  const k = ctx.klass.get(`${r.key}#${r.recordId}`)!;
  if (k === "removed") return none("removed");
  if (k === "orphan") return none("orphaned");
  if (k === "in_progress") return none("in_progress");
  if (k === "shared") return none("shared_path");
  if (pathOwnerConflict(r) || ctx.amb.has(r.key)) return none("conflicting");
  if (rowProblem(r)) return none("invalid");
  const bytes = await deps.source.read(r.bucket, r.path);
  if (!bytes) return none("missing");
  const fingerprint = { sha256: sha256Hex(bytes), size: bytes.length };
  const refusal = await rowRefusal(deps, r);
  if (refusal) return { class: refusal[0] === "record_unproven" ? "record_unproven" : "conflicting", ...fingerprint };
  const mapped = deps.refs.bySource ? await deps.refs.bySource(r.key) : null;
  if (mapped) return { class: mapped.sha256 === fingerprint.sha256 && mapped.size_bytes === fingerprint.size ? "already_migrated" : "conflicting", ...fingerprint };
  return { class: "ready", ...fingerprint };
}

export async function buildManifest(deps: MigrationDeps, rows: MigrationRow[], listing: string[] | undefined): Promise<Manifest> {
  const ctx = { klass: classify(rows), amb: ambiguousMappings(rows) };
  const classes: { r: MigrationRow; c: Awaited<ReturnType<typeof classifyRow>> }[] = [];
  for (const r of rows) classes.push({ r, c: await classifyRow(deps, rows, r, ctx) });
  // the identity of every approved library the run would write to: read through the SAME resolution as the app; only hashes are kept
  const libraries: LibraryIdentity[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const group = GROUP_OF[r.family]; const key = `${r.companyId.toLowerCase()}|${group}`;
    if (!group || seen.has(key)) continue; seen.add(key);
    const l = await deps.library(group, r.companyId);
    if (l.ok) libraries.push({ company: r.companyId.toLowerCase(), group, tenantHash: short(l.lib.tenantRef), siteHash: short(l.lib.siteRef), driveHash: short(l.lib.driveId), rootHash: short(l.lib.rootItemId) });
  }
  const destOf = (company: string, group: string) => { const l = libraries.find((x) => x.company === company && x.group === group); return l ? short(`${company}|${group}|${l.tenantHash}|${l.siteHash}|${l.driveHash}|${l.rootHash}`) : null; };
  const out: ManifestRow[] = classes.map(({ r, c }) => {
    const company = r.companyId.toLowerCase(); const audience = GROUP_OF[r.family] ?? "";
    return { id: rowId(r.key), module: r.module, company, family: r.family, record: short(r.recordId.toLowerCase()), slot: r.slot ?? "", purpose: r.purpose, audience, destination: destOf(company, audience), class: c.class, sha256: c.sha256, size: c.size, hold: !COPYABLE.includes(c.class) };
  });
  const counts: Record<string, number> = {};
  for (const m of out) counts[m.class] = (counts[m.class] ?? 0) + 1;
  const listingProblems = reconcileInventory(rows, listing);
  const base = { rows: out, libraries, listingProblems };
  return { version: 1, ...base, counts, hash: manifestHash(base) };
}

// ---- the owner's approval of ONE reviewed manifest, for named phases, until a time ----
export type Approval = { version: 1; manifestHash: string; approvedBy: string; approvedAt: string; expiresAt: string; phases: ("transfer" | "transition")[] };
export class ApprovalError extends Error {}
export function parseApproval(text: string): Approval {
  let d: Partial<Approval> | null; try { d = JSON.parse(text); } catch { throw new ApprovalError("The approval file is not valid JSON."); }
  if (!d || d.version !== 1 || typeof d.manifestHash !== "string" || !/^[0-9a-f]{64}$/.test(d.manifestHash) || typeof d.approvedBy !== "string" || d.approvedBy.trim().length < 2 || /@|https?:/.test(d.approvedBy)
      || Number.isNaN(Date.parse(String(d.approvedAt))) || Number.isNaN(Date.parse(String(d.expiresAt))) || !Array.isArray(d.phases) || d.phases.length === 0 || d.phases.some((p) => p !== "transfer" && p !== "transition"))
    throw new ApprovalError("The approval must name the reviewed manifest, a named approver (a role or name, no address), when it was given, when it ends and the phases it covers.");
  return d as Approval;
}

export type Drift = "binding_changed" | "approval_wrong_manifest" | "approval_expired" | "approval_not_for_phase" | "source_changed" | "class_changed" | "library_changed" | "target_unresolved" | "listing_unreconciled" | "row_set_changed";
/** Compare a FRESH manifest with the reviewed one and the approval. Any entry means: stop, write nothing. */
export function driftOf(reviewed: Manifest, fresh: Manifest, approval: Approval, phase: "transfer" | "transition", now: Date): Drift[] {
  const out = new Set<Drift>();
  if (approval.manifestHash !== reviewed.hash) out.add("approval_wrong_manifest");
  if (Date.parse(approval.expiresAt) <= now.getTime() || Date.parse(approval.approvedAt) > now.getTime()) out.add("approval_expired");
  if (!approval.phases.includes(phase)) out.add("approval_not_for_phase");
  if (fresh.listingProblems.length) out.add("listing_unreconciled");
  const before = new Map(reviewed.rows.map((r) => [r.id, r]));
  if (fresh.rows.length !== reviewed.rows.length || fresh.rows.some((r) => !before.has(r.id))) out.add("row_set_changed");
  for (const r of fresh.rows) {
    const b = before.get(r.id); if (!b) continue;
    // in the transition phase a row the transfer already registered is "already_migrated" where the reviewed manifest said "ready": that is progress, not drift
    const progressed = phase === "transition" && b.class === "ready" && r.class === "already_migrated";
    if (b.sha256 !== r.sha256 || b.size !== r.size) { if (!progressed || b.sha256 !== r.sha256) out.add("source_changed"); }
    if (b.class !== r.class && !progressed) out.add("class_changed");
    // the approval is for THIS row of THIS company, record, slot, purpose, audience and destination: swapping two rows' mappings, or moving a row to another company or library, is never progress
    if (b.company !== r.company || b.family !== r.family || b.module !== r.module || b.record !== r.record || b.slot !== r.slot || b.purpose !== r.purpose || b.audience !== r.audience || b.destination !== r.destination) out.add("binding_changed");
  }
  const lib = (m: Manifest) => new Map(m.libraries.map((l) => [`${l.company}|${l.group}`, JSON.stringify(l)]));
  const a = lib(reviewed), b = lib(fresh);
  for (const [k, v] of a) { if (!b.has(k)) out.add("target_unresolved"); else if (b.get(k) !== v) out.add("library_changed"); }
  for (const k of b.keys()) if (!a.has(k)) out.add("library_changed");
  return [...out];
}

/**
 * Verification is read-only and is bound to the REVIEWED manifest: the fresh pass must show exactly the reviewed items, each with the same company, family, module, record, slot, purpose, audience, destination and bytes,
 * in the same approved libraries. The only change allowed is the legitimate one: a reviewed "ready" item that is now "already_migrated". Anything else means the evidence would not be about the reviewed items: stop.
 */
export function verifyDrift(reviewed: Manifest, fresh: Manifest): Drift[] {
  const out = new Set<Drift>();
  if (fresh.listingProblems.length) out.add("listing_unreconciled");
  const before = new Map(reviewed.rows.map((r) => [r.id, r]));
  if (before.size !== reviewed.rows.length || fresh.rows.length !== reviewed.rows.length || new Set(fresh.rows.map((r) => r.id)).size !== fresh.rows.length || fresh.rows.some((r) => !before.has(r.id))) out.add("row_set_changed");
  for (const r of fresh.rows) {
    const b = before.get(r.id); if (!b) continue;
    if (b.sha256 !== r.sha256 || b.size !== r.size) out.add("source_changed");
    if (b.class !== r.class && !(b.class === "ready" && r.class === "already_migrated")) out.add("class_changed");
    if (bindOf({ ...b, sha256: r.sha256, size: r.size }) !== bindOf(r)) out.add("binding_changed");
  }
  const lib = (m: Manifest) => new Map(m.libraries.map((l) => [`${l.company}|${l.group}`, JSON.stringify(l)]));
  const a = lib(reviewed), b = lib(fresh);
  for (const [k, v] of a) { if (!b.has(k)) out.add("target_unresolved"); else if (b.get(k) !== v) out.add("library_changed"); }
  for (const k of b.keys()) if (!a.has(k)) out.add("library_changed");
  return [...out];
}
