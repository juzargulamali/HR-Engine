import { readFileSync, writeFileSync } from "node:fs";
import type { Family, RefRow, RefStore } from "../private-store";
import { AccessPolicyError, parseAccessPolicy, type AccessPolicy } from "./access";
import { FileCheckpoints } from "./checkpoints";
import { evidenceOf } from "./evidence";
import { InventoryError, parseInventory, parseListing, parseRecordFacts } from "./inventory";
import type { RecordFacts } from "./validity";
import { migrate, reconcileInventory, type CheckpointStore, type MigrationDeps } from "./migrate";
import { assertDisposableDatabase, MIGRATION_ACTOR, PgRefs, pgRpc, type SqlClient } from "./pgRefs";
import { resolveApprovedLibrary } from "../approved-library";
import { newSimDrives, loadState, provisionSimulatedAccess, saveState, simulatedFetch, simulatedLibrary, SIM_TENANT, type SimDrives } from "./simulated";
import { strictSharePoint } from "./strict";
import { directorySource } from "./source";
import type { SourcePort } from "./migrate";

export type CliTarget = { refs: RefStore; library: MigrationDeps["library"]; fetchImpl: typeof fetch; accessPolicy?: AccessPolicy; /** simulated targets only: keep the simulated Microsoft between processes */ persist?: () => void; close?: () => Promise<void> };
export type CliHooks = {
  /** Builds the fixture target. Tests may replace it; there is no hook for any other target kind. The owner's access evidence (if any) and the companies in the inventory are passed in. */
  makeFixtureTarget?: (ctx: { policy: AccessPolicy | null; companyIds: string[] }) => CliTarget;
  /** Test only: replaces the source (default is the read-only directory source over --objects). */
  source?: SourcePort;
  /** Test only: replaces the authoritative record list (default is the file given with --record-facts). */
  recordFacts?: RecordFacts;
  onStage?: MigrationDeps["onStage"];
  checkpoints?: CheckpointStore;
  /** Test only: a ready SQL client for the simulated target. */
  sql?: SqlClient;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
};

export class MemoryRefs implements RefStore {
  rows: (RefRow & { legacy: string | null })[] = [];
  /** Mirrors row 102's register: a source key already recorded is replayed ONLY for the exact same mapping; anything else is refused (never "success"). */
  async register(a: Parameters<RefStore["register"]>[0]) {
    const dup = this.rows.find((r) => a.legacySource && r.legacy === a.legacySource);
    if (dup) {
      if (dup.state === "confirmed" && dup.company_id === a.company && dup.family === a.family && dup.record_id === a.record && dup.slot === a.slot && dup.purpose === a.purpose && (dup.destination ?? null) === (a.destination ?? null)
        && dup.drive_ref === a.lib.driveId && dup.item_id === a.itemId && dup.version_id === a.versionId && dup.sha256 === a.sha256) return dup.id;
      throw new Error("This source file was already moved to a different item, place or purpose, or its reference is no longer current.");
    }
    const row = { id: `r${this.rows.length + 1}`, company_id: a.company, family: a.family, record_id: a.record, slot: a.slot, purpose: a.purpose, tenant_ref: a.lib.tenantRef, site_ref: a.lib.siteRef, drive_ref: a.lib.driveId, item_id: a.itemId, version_id: a.versionId, size_bytes: a.size, sha256: a.sha256, mime_type: a.mime, opaque_name: a.opaque, state: "confirmed", legacy: a.legacySource ?? null, legacy_source: a.legacySource ?? null, destination: a.destination ?? null } as RefRow & { legacy: string | null };
    this.rows.push(row); return row.id;
  }
  async current(f: Family, r: string, s: string) { return this.rows.find((x) => x.family === f && x.record_id === r && x.slot === s && x.state === "confirmed") ?? null; }
  async bySource(k: string) { return this.rows.find((x) => x.legacy === k && x.state === "confirmed") ?? null; }
  async remove() { return false; }
}

/** Fixture target: in-memory references and in-memory strict stand-in drives. The access evidence of the library roots is SIMULATED from the owner's evidence file; with no file nothing is granted. */
export function fixtureTarget(ctx: { policy: AccessPolicy | null; companyIds: string[] } = { policy: null, companyIds: [] }): CliTarget {
  const drives = newSimDrives();
  provisionSimulatedAccess(drives, ctx.policy, ctx.companyIds);
  return { refs: new MemoryRefs(), library: simulatedLibrary(drives), fetchImpl: simulatedFetch(drives) };
}

/** Simulated target: DURABLE references in a disposable local Postgres (row 102 objects) and a simulated Microsoft whose state is kept in --sim-state between processes. */
export async function simulatedTarget(ctx: { policy: AccessPolicy | null; companyIds: string[] }, stateFile: string, hooks: CliHooks, env: Record<string, string | undefined>): Promise<CliTarget> {
  let sql = hooks.sql; let close: (() => Promise<void>) | undefined;
  if (!sql) {
    const url = env.M365_MIGRATE_DATABASE_URL;
    if (!url) throw new Error("Refused: set M365_MIGRATE_DATABASE_URL to a disposable local database.");
    assertDisposableDatabase(url);
    const { Client } = await import("pg");
    const c = new Client({ connectionString: url }); await c.connect(); sql = c as unknown as SqlClient; close = () => c.end();
  }
  const drives: SimDrives = newSimDrives();
  loadState(stateFile, drives);
  provisionSimulatedAccess(drives, ctx.policy, ctx.companyIds);
  saveState(stateFile, drives);
  const rpc = pgRpc(sql) as never;       // ONE source of truth: the same approved-library resolution as the app (row 102 file_private_library_get); only the port is the simulated drive
  const library: CliTarget["library"] = (g, companyId) => resolveApprovedLibrary(rpc, { tenantId: SIM_TENANT }, g, companyId, (lib) => { const d = Object.values(drives).find((x) => x.driveId === lib.driveId); if (!d) throw new Error("no simulated drive"); return { port: strictSharePoint(d), rootItemId: d.rootId }; });
  return { refs: new PgRefs(sql), library, fetchImpl: simulatedFetch(drives), persist: () => saveState(stateFile, drives), close };
}

const USAGE = "Usage: m365-migrate --target fixture|simulated --inventory <file.json> --objects <dir> [--access-policy <file.json>] [--source-listing <file.json>] [--record-facts <file.json>] [--checkpoint <file.json>] [--evidence <file.json>] [--sim-state <file.json>] [--apply]";
function parse(argv: string[]): { flags: Map<string, string | true> } | { error: string } {
  const flags = new Map<string, string | true>();
  const known = new Set(["--target", "--inventory", "--objects", "--checkpoint", "--evidence", "--apply", "--access-policy", "--source-listing", "--sim-state", "--record-facts"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!known.has(a)) return { error: `Unknown option. ${USAGE}` };
    if (a === "--apply") { flags.set(a, true); continue; }
    const v = argv[++i]; if (!v || v.startsWith("--")) return { error: `${a} needs a value. ${USAGE}` };
    flags.set(a, v);
  }
  return { flags };
}
/** Fixed stage words for the one line shown when a run stops: nothing from an exception ever reaches the output. */
const STOP_WORDS = new Set(["copied", "verified", "registered"]);

/**
 * Exit codes: 0 finished with no blocker in THIS (simulated) run, 1 finished with blockers, would-copy rows or unreconciled inventory, 2 refused (bad arguments, target, inventory, evidence, missing safety input), 3 interrupted.
 * Every result here is SIMULATED readiness. It never clears retirement: the evidence always says so, and the owner's own proof on the real tenant and database is a separate, later step.
 */
export async function runCli(argv: string[], hooks: CliHooks = {}): Promise<number> {
  if (argv[0] && !argv[0].startsWith("--")) return (await import("./phasesCli")).runPhaseCli(argv, hooks);       // the separate phases (D10) have their own command words
  const log = hooks.log ?? ((l: string) => console.log(l));
  const env = hooks.env ?? process.env;
  const p = parse(argv);
  if ("error" in p) { log(p.error); return 2; }
  const f = p.flags;
  const targetKind = f.get("--target");
  if (targetKind !== "fixture" && targetKind !== "simulated") { log("Refused: this tool only runs against an explicit local simulated target (--target fixture or --target simulated). No real tenant or database is wired. Nothing was read or changed."); return 2; }
  const inv = f.get("--inventory"), objects = f.get("--objects"), cpFile = f.get("--checkpoint"), evFile = f.get("--evidence"), apply = f.get("--apply") === true;
  const polFile = f.get("--access-policy"), listFile = f.get("--source-listing"), stateFile = f.get("--sim-state"), factsFile = f.get("--record-facts");
  if (typeof inv !== "string" || (typeof objects !== "string" && !hooks.source)) { log(`Refused: --inventory and --objects are required. ${USAGE}`); return 2; }
  if (apply && typeof cpFile !== "string" && !hooks.checkpoints) { log("Refused: --apply needs --checkpoint <file> so an interrupted run can resume. Nothing was changed."); return 2; }
  if (targetKind === "simulated" && typeof stateFile !== "string") { log("Refused: --target simulated needs --sim-state <file>. Nothing was changed."); return 2; }
  let rows;
  try { rows = parseInventory(readFileSync(inv, "utf8")); } catch (e) { log(e instanceof InventoryError ? `Refused: ${e.message}` : "Refused: the inventory file could not be read."); return 2; }
  let policy: AccessPolicy | null = null;
  if (typeof polFile === "string") { try { policy = parseAccessPolicy(readFileSync(polFile, "utf8")); } catch (e) { log(e instanceof AccessPolicyError ? `Refused: ${e.message}` : "Refused: the access evidence file could not be read."); return 2; } }
  let listing: string[] | undefined;
  if (typeof listFile === "string") { try { listing = parseListing(readFileSync(listFile, "utf8")); } catch (e) { log(e instanceof InventoryError ? `Refused: ${e.message}` : "Refused: the source listing file could not be read."); return 2; } }
  let recordFacts: RecordFacts | undefined = hooks.recordFacts;
  if (typeof factsFile === "string") { try { recordFacts = parseRecordFacts(readFileSync(factsFile, "utf8")); } catch (e) { log(e instanceof InventoryError ? `Refused: ${e.message}` : "Refused: the record list file could not be read."); return 2; } }
  if (apply && !recordFacts) { log("Refused: --apply needs --record-facts <file> (an independent export of the authoritative records: each record's company and parent). Nothing was changed."); return 2; }
  if (apply) {
    if (!policy && !hooks.makeFixtureTarget) { log("Refused: --apply needs --access-policy <file> (the owner's list of who may read each company's files). Nothing was changed."); return 2; }
    const gaps = reconcileInventory(rows, listing);
    if (gaps.length) { log(`Refused: --apply needs an independent --source-listing that matches the inventory (${gaps.join(", ")}). Nothing was changed.`); return 2; }
  }
  let checkpoints: CheckpointStore;
  try { checkpoints = hooks.checkpoints ?? new FileCheckpoints(typeof cpFile === "string" ? cpFile : `${inv}.dryrun-unused`); } catch (e) { log(`Refused: ${(e as Error).message}`); return 2; }
  const ctx = { policy, companyIds: [...new Set(rows.map((r) => r.companyId))] };
  let target: CliTarget;
  try { target = targetKind === "simulated" ? await simulatedTarget(ctx, stateFile as string, hooks, env) : (hooks.makeFixtureTarget ?? fixtureTarget)(ctx); }
  catch (e) { log(e instanceof Error && e.message.startsWith("Refused:") ? e.message : "Refused: the simulated target could not be prepared. Nothing was changed."); return 2; }
  const crashAt = targetKind === "simulated" ? env.M365_MIGRATE_SIM_CRASH_AT : undefined;           // TEST ONLY, simulated target only: kill this process right after a stage was saved
  const onStage: MigrationDeps["onStage"] = (k, s) => {
    target.persist?.();
    if (crashAt && STOP_WORDS.has(crashAt) && s === crashAt) process.kill(process.pid, "SIGKILL");
    hooks.onStage?.(k, s);
  };
  const deps: MigrationDeps = { source: hooks.source ?? directorySource(objects as string), refs: target.refs, checkpoints: apply ? checkpoints : { get: () => undefined, set: () => undefined }, library: target.library, fetchImpl: target.fetchImpl, accessPolicy: target.accessPolicy ?? policy ?? undefined, recordFacts, actorId: MIGRATION_ACTOR, onStage };
  log(`${apply ? "APPLY" : "DRY RUN (nothing is copied; pass --apply to copy)"} on a SIMULATED ${targetKind} target. This is readiness rehearsal only.`);
  let report;
  try { report = await migrate(deps, rows, { apply, listing }); }
  catch { target.persist?.(); await target.close?.(); log("Interrupted. Re-run the same command to resume from the checkpoint file."); return 3; }
  target.persist?.(); await target.close?.();
  const evidence = evidenceOf(report, { target: targetKind, inventoryRows: rows.length, simulated: true });
  if (typeof evFile === "string") writeFileSync(evFile, JSON.stringify(evidence, null, 1));
  log(`Result: ${JSON.stringify(report.totals)}`);
  log(report.retirementBlocked ? `Retirement stays BLOCKED${report.blockers.length ? `: ${report.blockers.join(", ")}` : " (rows still to copy)"}.` : "No blocker in this SIMULATED run. This is readiness only: it does not clear retirement. Retirement needs the owner's own proof on the real tenant and database.");
  return report.retirementBlocked ? 1 : 0;
}
