// D10: the separate phases of the move, each a command of its own, none of which runs by itself:
//   inventory   read-only: a fresh manifest for the owner to review (no write anywhere)
//   transfer    copy each ready original ONCE and verify it; no reference is recorded
//   transition  record the references for the verified copies (never uploads, never creates a folder)
//   verify      read-only re-check of every recorded reference against its original
//   retention   the day-30 eligibility REPORT (no deletion exists in this tool)
// Global write cutover, retirement of legacy reads and deletion are OWNER decisions taken outside this tool; it has no command for them.
// A transfer or transition is bound to a reviewed manifest and an approval: anything that changed since the review stops the run before a write.
import { closeSync, openSync, unlinkSync } from "node:fs";
import { bindOf, buildManifest, driftOf, verifyDrift, type Approval, type Drift, type Manifest, type ManifestRow } from "./manifest";
import { migrate, type MigrationDeps, type MigrationRow, type Outcome, type Report } from "./migrate";
import type { Findings } from "./retention";
import { integrityOf } from "./evidence";

export type PhaseOutcome = { refused: Drift[] | ["locked"]; report?: undefined } | { refused?: undefined; report: Report };

export async function runInventory(deps: MigrationDeps, rows: MigrationRow[], listing: string[] | undefined): Promise<Manifest> {
  return buildManifest({ ...deps, checkpoints: { get: () => undefined, set: () => undefined } }, rows, listing);
}

/** Exclusive run lock (a file created only if absent). A second run started while one is in progress is refused; the lock is removed when the run ends, and a crash leaves it for the owner to clear. */
export function acquireLock(file: string): (() => void) | null {
  try { const fd = openSync(file, "wx"); closeSync(fd); } catch { return null; }
  return () => { try { unlinkSync(file); } catch { /* already gone */ } };
}

export async function runGuarded(deps: MigrationDeps, rows: MigrationRow[], o: { reviewed: Manifest; approval: Approval; phase: "transfer" | "transition"; listing: string[] | undefined; now?: Date; concurrency?: number; lockFile?: string }): Promise<PhaseOutcome> {
  const release = o.lockFile ? acquireLock(o.lockFile) : () => undefined;
  if (!release) return { refused: ["locked"] };
  try {
    const fresh = await runInventory(deps, rows, o.listing);
    const drift = driftOf(o.reviewed, fresh, o.approval, o.phase, o.now ?? new Date());
    if (drift.length) return { refused: drift };                                    // nothing has been written: the manifest pass above only reads
    const report = await migrate(deps, rows, { apply: true, listing: o.listing, concurrency: o.concurrency, ...(o.phase === "transfer" ? { stopAfter: "verified" as const } : { registerOnly: true }) });
    return { report };
  } finally { release(); }
}

/** Read-only verification of every recorded reference. It is bound to the REVIEWED manifest: a fresh read-only pass must show exactly the reviewed items (same identities, same bytes) before anything is checked, and the evidence carries one bound result per item. */
export const runVerify = (deps: MigrationDeps, rows: MigrationRow[], listing: string[] | undefined) => migrate({ ...deps, checkpoints: { get: () => undefined, set: () => undefined } }, rows, { apply: false, listing });
export async function runVerifyBound(deps: MigrationDeps, rows: MigrationRow[], reviewed: Manifest, listing: string[] | undefined): Promise<{ refused: Drift[]; report?: undefined; binds?: undefined } | { refused?: undefined; report: Report; binds: Record<string, string> }> {
  const fresh = await runInventory(deps, rows, listing);
  const drift = verifyDrift(reviewed, fresh);
  if (drift.length) return { refused: drift };
  return { report: await runVerify(deps, rows, listing), binds: Object.fromEntries(reviewed.rows.map((r) => [r.id, bindOf(r)])) };
}

/** Every outcome the engine can report. Anything else in an evidence file is unknown and refused. */
const KNOWN: Outcome[] = ["would_copy", "already_migrated", "migrated", "copied_verified", "skipped_removed", "skipped_orphan", "skipped_in_progress", "skipped_shared", "skipped_temporary", "skipped_quarantined", "absent", "newer_reference_exists", "library_unready", "retry", "mismatch", "destination_wrong", "access_unproven", "ownership_conflict", "ambiguous_mapping", "mapping_conflict", "invalid_row", "record_unproven", "record_mismatch", "inventory_unreconciled"];
type EvRow = { id?: unknown; outcome?: unknown; bind?: unknown };
/**
 * What the day-30 report is told, from the LATEST verify evidence, recomputed from the evidence's own per-item results (never from a summed total).
 * The evidence must be a complete VERIFY result for THIS manifest: the verify phase only (a transfer or transition result never stands in), exactly one result per reviewed item, none missing, extra, repeated or
 * bound to a different item, every outcome a known one, totals that equal the results, and an intact fingerprint. `recovery` is what the owner has open in recovery (supplied, never assumed zero).
 * Only a run against the real target counts as live. Anything else comes back as a reason the review cannot be held.
 */
export function findingsOf(evidence: { totals?: unknown; target?: unknown; simulated?: unknown; manifestHash?: unknown; generatedAt?: unknown; integrity?: unknown; phase?: unknown; mode?: unknown; rows?: unknown; blockers?: unknown; engineBlocked?: unknown }, manifest: { hash: string; rows: ManifestRow[] }, recovery: number | null): { findings: Findings | null; refusal: string | null } {
  const no = (refusal: string) => ({ findings: null, refusal });
  const { integrity, ...ev } = evidence;
  if (typeof integrity !== "string" || integrity !== integrityOf(ev)) return no("The evidence was changed after it was written, or is not evidence from this tool.");
  if ((ev.target === "live") === (ev.simulated === true)) return no("The evidence does not say clearly whether it is a real run.");
  if (ev.phase !== "verify" || ev.mode !== "dry-run") return no("The evidence is not a verification result (a transfer, transition or other run cannot stand in for it).");
  if (ev.manifestHash !== manifest.hash) return no("The evidence does not belong to this manifest.");
  const t = ev.totals;
  if (!t || typeof t !== "object" || Array.isArray(t) || !Object.values(t).every((v) => typeof v === "number" && Number.isInteger(v) && v >= 0) || Object.keys(t).length === 0) return no("The evidence has no complete totals.");
  if (!Array.isArray(ev.rows)) return no("The evidence has no result for each item.");
  const results = ev.rows as EvRow[];
  const expected = new Map(manifest.rows.map((r) => [r.id, r]));
  if (expected.size !== manifest.rows.length) return no("The manifest lists the same item twice.");
  const seen = new Set<string>(); const tally: Record<string, number> = {};
  let verified = 0, changed = 0;
  for (const x of results) {
    if (typeof x.id !== "string" || typeof x.outcome !== "string") return no("A result in the evidence is malformed.");
    if (seen.has(x.id)) return no("The evidence has two results for the same item.");
    seen.add(x.id);
    const m = expected.get(x.id);
    if (!m) return no("The evidence has a result for an item that is not in the reviewed manifest.");
    if (x.bind !== bindOf(m)) return no("A result in the evidence is not bound to the reviewed item it names.");
    if (!KNOWN.includes(x.outcome as Outcome)) return no("The evidence has an outcome this tool does not know.");
    if (x.outcome === "migrated") return no("The evidence contains a write result, so it is not a read-only verification.");
    tally[x.outcome] = (tally[x.outcome] ?? 0) + 1;
    if (x.outcome === "already_migrated") { if (m.hold) changed++; else verified++; }
  }
  if (seen.size !== expected.size) return no("The evidence is missing a result for a reviewed item.");
  const tk = Object.keys(tally), ek = Object.keys(t as object);
  if (tk.length !== ek.length || tk.some((k) => (t as Record<string, number>)[k] !== tally[k])) return no("The totals in the evidence do not equal its results.");
  if (recovery === null || !Number.isInteger(recovery) || recovery < 0) return no("The number of items open in recovery must be stated.");
  const n = (...o: string[]) => o.reduce((a, k) => a + (tally[k] ?? 0), 0);
  const blockers = Array.isArray(ev.blockers) ? ev.blockers.length : 0;
  const unresolved = n("library_unready", "access_unproven", "destination_wrong", "absent", "inventory_unreconciled", "record_unproven", "invalid_row", "ownership_conflict", "ambiguous_mapping", "skipped_removed", "skipped_orphan", "skipped_in_progress", "skipped_shared", "skipped_temporary", "skipped_quarantined");
  return { refusal: null, findings: {
    changed: n("mismatch", "newer_reference_exists", "mapping_conflict", "record_mismatch") + changed,
    unresolved: unresolved === 0 && blockers > 0 && n("mismatch", "newer_reference_exists", "mapping_conflict", "record_mismatch", "retry") === 0 ? 1 : unresolved,
    failed: n("retry"),
    recovery,
    holds: manifest.rows.filter((r) => r.hold).length,
    copiedNotTransitioned: n("would_copy", "copied_verified"),
    verifiedRows: verified,
    manifestRows: manifest.rows.length,
    evidenceLive: ev.target === "live" && ev.simulated === false,
    evidenceAt: typeof ev.generatedAt === "string" ? ev.generatedAt : null,
    evidencePhase: "verify", evidenceManifest: ev.manifestHash as string, identitiesExact: true,
  } };
}
