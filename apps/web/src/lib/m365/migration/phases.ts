// D10: the separate phases of the move, each a command of its own, none of which runs by itself:
//   inventory   read-only: a fresh manifest for the owner to review (no write anywhere)
//   transfer    copy each ready original ONCE and verify it; no reference is recorded
//   transition  record the references for the verified copies (never uploads, never creates a folder)
//   verify      read-only re-check of every recorded reference against its original
//   retention   the day-30 eligibility REPORT (no deletion exists in this tool)
// Global write cutover, retirement of legacy reads and deletion are OWNER decisions taken outside this tool; it has no command for them.
// A transfer or transition is bound to a reviewed manifest and an approval: anything that changed since the review stops the run before a write.
import { closeSync, openSync, unlinkSync } from "node:fs";
import { buildManifest, driftOf, type Approval, type Drift, type Manifest } from "./manifest";
import { migrate, type MigrationDeps, type MigrationRow, type Report } from "./migrate";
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

/** Read-only verification of every recorded reference. */
export const runVerify = (deps: MigrationDeps, rows: MigrationRow[], listing: string[] | undefined) => migrate({ ...deps, checkpoints: { get: () => undefined, set: () => undefined } }, rows, { apply: false, listing });

/**
 * What the day-30 report is told, from the LATEST verify evidence. Every count must be present; `recovery` is the number of items the owner has open in recovery (supplied, never assumed to be zero);
 * the evidence must name THIS manifest, and only a run against the real target counts as live. Anything else comes back as a reason the review cannot be held.
 */
export function findingsOf(evidence: { totals?: unknown; target?: unknown; simulated?: unknown; manifestHash?: unknown; generatedAt?: unknown; integrity?: unknown }, manifest: { hash: string; rows: { hold: boolean }[] }, recovery: number | null): { findings: Findings | null; refusal: string | null } {
  const { integrity, ...ev } = evidence;
  if (typeof integrity !== "string" || integrity !== integrityOf(ev)) return { findings: null, refusal: "The evidence was changed after it was written, or is not evidence from this tool." };
  if ((ev.target === "live") === (ev.simulated === true)) return { findings: null, refusal: "The evidence does not say clearly whether it is a real run." };
  const t = ev.totals;
  if (!t || typeof t !== "object" || Array.isArray(t) || !Object.values(t).every((v) => typeof v === "number" && Number.isInteger(v) && v >= 0) || Object.keys(t).length === 0) return { findings: null, refusal: "The evidence has no complete totals." };
  if (ev.manifestHash !== manifest.hash) return { findings: null, refusal: "The evidence does not belong to this manifest." };
  if (recovery === null || !Number.isInteger(recovery) || recovery < 0) return { findings: null, refusal: "The number of items open in recovery must be stated." };
  const totals = t as Record<string, number>;
  const n = (...o: string[]) => o.reduce((a, k) => a + (totals[k] ?? 0), 0);
  return { refusal: null, findings: {
    changed: n("mismatch", "newer_reference_exists", "mapping_conflict", "record_mismatch"),
    unresolved: n("library_unready", "access_unproven", "destination_wrong", "absent", "inventory_unreconciled", "record_unproven", "invalid_row", "ownership_conflict", "ambiguous_mapping"),
    failed: n("retry"),
    recovery,
    holds: manifest.rows.filter((r) => r.hold).length,
    copiedNotTransitioned: n("would_copy", "copied_verified"),
    verifiedRows: Object.values(totals).reduce((a, v) => a + v, 0),
    manifestRows: manifest.rows.length,
    evidenceLive: ev.target === "live" && ev.simulated === false,
    evidenceAt: typeof ev.generatedAt === "string" ? ev.generatedAt : null,
  } };
}
