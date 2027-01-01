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

/** What the day-30 report is told, from the LATEST verify evidence: a count per kind of problem (totals by outcome) and the number of held rows in the reviewed manifest. */
export function findingsOf(totals: Record<string, number>, holds: number): Findings {
  const n = (...o: string[]) => o.reduce((a, k) => a + (totals[k] ?? 0), 0);
  return {
    changed: n("mismatch", "newer_reference_exists", "mapping_conflict", "record_mismatch"),
    unresolved: n("library_unready", "access_unproven", "destination_wrong", "absent", "inventory_unreconciled", "record_unproven", "invalid_row", "ownership_conflict", "ambiguous_mapping"),
    failed: n("retry"),
    recovery: 0,
    holds,
    copiedNotTransitioned: n("would_copy", "copied_verified"),
  };
}
