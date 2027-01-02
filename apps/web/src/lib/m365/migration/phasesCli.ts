// D10: the command words of the separate phases:  inventory | transfer | transition | verify | retention.
// Every run is a dry, read-only or bound run; there is NO command for the global write cutover, the end of legacy reads, or deletion. Targets: fixture and simulated (local) and live. A live target is built
// only when liveGate holds (see live.ts) and is never built by a test against a real service. Output carries counts, opaque ids and fixed words only.
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { AccessPolicyError, parseAccessPolicy, type AccessPolicy } from "./access";
import { FileCheckpoints } from "./checkpoints";
import { evidenceOf } from "./evidence";
import { InventoryError, parseInventory, parseListing, parseRecordFacts } from "./inventory";
import { ApprovalError, manifestHash, parseApproval, type Manifest } from "./manifest";
import { MIGRATION_ACTOR } from "./pgRefs";
import { findingsOf, runGuarded, runInventory, runVerifyBound } from "./phases";
import { eligibilityReport, type RetentionLedger } from "./retention";
import { directorySource } from "./source";
import { fixtureTarget, simulatedTarget, type CliHooks, type CliTarget } from "./cli";
import { liveGate, liveTargetFromEnv, type LiveTarget } from "./live";
import { directoryLister, listAllKeys, ListingError, type ObjectLister } from "./listing";
import { QUARANTINE_BUCKETS } from "./manifest";
import type { MigrationDeps, SourcePort } from "./migrate";
import type { RecordFacts } from "./validity";
import { setupMatrix, type Probe } from "../setup-matrix";
import type { SupabaseClient } from "@supabase/supabase-js";

const WORDS = ["readiness", "inventory", "transfer", "transition", "verify", "retention"] as const;
type Word = typeof WORDS[number];
const KNOWN = new Set(["--target", "--inventory", "--objects", "--checkpoint", "--evidence", "--access-policy", "--source-listing", "--buckets", "--sim-state", "--record-facts", "--manifest", "--approval", "--ledger", "--later-change-at", "--recovery-open", "--transition-verified-at", "--cutover-accepted-at", "--concurrency"]);
const write = (file: string, data: unknown) => { const tmp = `${file}.tmp`; writeFileSync(tmp, JSON.stringify(data, null, 1)); renameSync(tmp, file); };

export type PhaseHooks = CliHooks & { now?: () => Date; live?: () => Promise<LiveTarget>; lister?: ObjectLister; readiness?: { admin: Pick<SupabaseClient, "rpc" | "from">; tenantId: string; probe?: Probe } };

export async function runPhaseCli(argv: string[], hooks: PhaseHooks = {}): Promise<number> {
  const log = hooks.log ?? ((l: string) => console.log(l));
  const env = hooks.env ?? process.env;
  const word = argv[0] as Word;
  if (!WORDS.includes(word)) { log(`Refused: the phases are ${WORDS.join(", ")}. There is no command for the cutover, the end of legacy reads or deletion.`); return 2; }
  const f = new Map<string, string>();
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!; const v = argv[i + 1];
    if (!KNOWN.has(a) || !v || v.startsWith("--")) { log("Refused: an option is unknown or has no value."); return 2; }
    f.set(a, v); i++;
  }
  const now = hooks.now?.() ?? new Date();

  // ---- readiness: the owner's READ-ONLY check of the three-company by three-group setup before the one storage switch. It reads the companies and the approved destinations and prints fixed words and counts.
  // It changes nothing, never turns the switch on and contacts no Microsoft service unless a probe is supplied by the caller (this command supplies none, so "effective access" stays "not checked").
  if (word === "readiness") {
    let admin = hooks.readiness?.admin; const tenantId = hooks.readiness?.tenantId ?? env.M365_TENANT_ID;
    if (!admin) {
      if (!env.M365_MIGRATE_SUPABASE_URL || !env.M365_MIGRATE_SUPABASE_SERVICE_KEY) { log("Refused: readiness needs M365_MIGRATE_SUPABASE_URL and M365_MIGRATE_SUPABASE_SERVICE_KEY (a read of the database you point it at)."); return 2; }
      const { createClient } = await import("@supabase/supabase-js");
      admin = createClient(env.M365_MIGRATE_SUPABASE_URL, env.M365_MIGRATE_SUPABASE_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) as unknown as Pick<SupabaseClient, "rpc" | "from">;
    }
    if (!tenantId) { log("Refused: M365_TENANT_ID is needed to tell a destination of another tenant."); return 2; }
    const m = await setupMatrix(admin, { tenantId }, undefined, hooks.readiness?.probe);
    log(JSON.stringify({ configuredReady: m.configuredReady, effectiveAccess: m.effective, readyToSwitch: m.readyToSwitch, storageMode: m.mode, cells: m.cells.map((c) => `${c.group}:${c.state}:${c.effective}`), blockers: m.blockers }));
    log("This is a READ-ONLY report. Nothing was changed and the storage switch was not touched.");
    return m.readyToSwitch ? 0 : 1;
  }

  // ---- retention report: needs no target at all; reads two files and prints a report. It cannot delete.
  if (word === "retention") {
    const ledgerFile = f.get("--ledger"), manFile = f.get("--manifest"), evFile = f.get("--evidence");
    if (!ledgerFile || !manFile || !evFile) { log("Refused: retention needs --ledger, --manifest and --evidence (the latest verify evidence)."); return 2; }
    let man: Manifest, ev: Record<string, unknown>;
    try { man = JSON.parse(readFileSync(manFile, "utf8")) as Manifest; ev = JSON.parse(readFileSync(evFile, "utf8")) as Record<string, unknown>; } catch { log("Refused: the manifest or the evidence could not be read."); return 2; }
    if (!man || typeof man.hash !== "string" || !Array.isArray(man.rows) || manifestHash(man) !== man.hash) { log("Refused: the manifest is not the one that was reviewed (its fingerprint does not match)."); return 2; }
    let ledger: RetentionLedger;
    try { ledger = existsSync(ledgerFile) ? JSON.parse(readFileSync(ledgerFile, "utf8")) as RetentionLedger : { manifestHash: man.hash, transitionVerifiedAt: null, cutoverAcceptedAt: null, lastChangeAt: null }; } catch { log("Refused: the ledger could not be read."); return 2; }
    if (!ledger || ledger.manifestHash !== man.hash) { log("Refused: the ledger belongs to a different manifest."); return 2; }
    const tv = f.get("--transition-verified-at"), ca = f.get("--cutover-accepted-at"), lc = f.get("--later-change-at");
    for (const x of [tv, ca, lc]) if (x !== undefined && (Number.isNaN(Date.parse(x)) || Date.parse(x) > now.getTime() + 5 * 60_000)) { log("Refused: a date is not valid or is in the future."); return 2; }
    // a recorded date is never moved: a correction is a new manifest, so the 30 days cannot be shortened by editing a date. The latest-change date only moves forward.
    if (tv) { if (ledger.transitionVerifiedAt && ledger.transitionVerifiedAt !== tv) { log("Refused: the verified transition date is already recorded."); return 2; } ledger = { ...ledger, transitionVerifiedAt: tv }; }
    if (ca) { if (ledger.cutoverAcceptedAt && ledger.cutoverAcceptedAt !== ca) { log("Refused: the cutover date is already recorded."); return 2; } ledger = { ...ledger, cutoverAcceptedAt: ca }; }      // the owner's accepted cutover is only ever what the owner states here; the tool never infers it
    if (lc) ledger = { ...ledger, lastChangeAt: ledger.lastChangeAt && Date.parse(ledger.lastChangeAt) > Date.parse(lc) ? ledger.lastChangeAt : lc };
    write(ledgerFile, ledger);
    const openRecovery = f.get("--recovery-open") === undefined ? null : Number(f.get("--recovery-open"));
    const { findings, refusal } = findingsOf(ev, man, openRecovery);
    const rep = eligibilityReport(ledger, findings, now);
    log(JSON.stringify(refusal ? { ...rep, reasons: [...rep.reasons, "evidence_refused"], evidenceNote: refusal } : rep));
    log("This is a REPORT for a separate owner decision. Nothing was deleted and nothing can be deleted by this tool.");
    return rep.eligibleForOwnerReview && !refusal ? 0 : 1;
  }

  const targetKind = f.get("--target");
  const inv = f.get("--inventory"), objects = f.get("--objects"), manFile = f.get("--manifest"), apprFile = f.get("--approval"), cpFile = f.get("--checkpoint"), evFile = f.get("--evidence");
  if (targetKind !== "fixture" && targetKind !== "simulated" && targetKind !== "live") { log("Refused: choose --target fixture, simulated or live."); return 2; }
  if (!inv) { log("Refused: --inventory is required."); return 2; }
  if (targetKind !== "live" && !objects && !hooks.source) { log("Refused: --objects is required for a local target."); return 2; }
  let rows; try { rows = parseInventory(readFileSync(inv, "utf8")); } catch (e) { log(e instanceof InventoryError ? `Refused: ${e.message}` : "Refused: the inventory could not be read."); return 2; }
  let listing: string[] | undefined; const lf = f.get("--source-listing");
  const freshListing = lf === "fresh";          // "--source-listing fresh": list the old store NOW (paginated, read only) instead of reading a supplied file
  if (lf && !freshListing) { try { listing = parseListing(readFileSync(lf, "utf8")); } catch { log("Refused: the source listing could not be read."); return 2; } }
  let policy: AccessPolicy | null = null; const pf = f.get("--access-policy");
  if (pf) { try { policy = parseAccessPolicy(readFileSync(pf, "utf8")); } catch (e) { log(e instanceof AccessPolicyError ? `Refused: ${e.message}` : "Refused: the access evidence could not be read."); return 2; } }
  let recordFacts: RecordFacts | undefined = hooks.recordFacts; const rf = f.get("--record-facts");
  if (rf) { try { recordFacts = parseRecordFacts(readFileSync(rf, "utf8")); } catch { log("Refused: the record list could not be read."); return 2; } }
  if (!recordFacts) { log("Refused: an independent --record-facts list is required for every phase."); return 2; }

  // the reviewed manifest and approval are required by the two phases that write
  let reviewed: Manifest | undefined; let approval;
  if (word === "transfer" || word === "transition") {
    if (!manFile || !apprFile || !cpFile) { log("Refused: this phase needs --manifest (reviewed), --approval and --checkpoint. Nothing was changed."); return 2; }
    try { reviewed = JSON.parse(readFileSync(manFile, "utf8")) as Manifest; approval = parseApproval(readFileSync(apprFile, "utf8")); }
    catch (e) { log(e instanceof ApprovalError ? `Refused: ${e.message}` : "Refused: the manifest or the approval could not be read."); return 2; }
    if (!policy && !hooks.makeFixtureTarget) { log("Refused: this phase needs --access-policy (the owner's list of who may read each company's files). Nothing was changed."); return 2; }
  }

  let target: CliTarget; let source: SourcePort; let lister: ObjectLister | undefined = hooks.lister;
  try {
    if (targetKind === "live") {
      const gate = liveGate({ env, phase: word, manifestHash: reviewed?.hash ?? (manFile && existsSync(manFile) ? (JSON.parse(readFileSync(manFile, "utf8")) as Manifest).hash : undefined) });
      if (!gate.ok) { log(`Refused: the live run is not switched on by the owner (${gate.open}). Nothing was contacted or changed.`); return 2; }
      const live = await (hooks.live ?? (() => liveTargetFromEnv(env)))();
      target = live.target; source = hooks.source ?? live.source; lister ??= live.lister;
    } else {
      const ctx = { policy, companyIds: [...new Set(rows.map((r) => r.companyId))] };
      target = targetKind === "simulated" ? await simulatedTarget(ctx, f.get("--sim-state") ?? "", hooks, env) : (hooks.makeFixtureTarget ?? fixtureTarget)(ctx);
      source = hooks.source ?? directorySource(objects!);
      if (objects) lister ??= directoryLister(objects, { readdir: (d) => readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, isDirectory: e.isDirectory() })) });
    }
    if (freshListing) {
      if (!lister) { log("Refused: there is nothing to list (give --objects for a local run)."); return 2; }
      // every bucket the inventory uses, the quarantine buckets, and any the owner adds: an object in one of them that the inventory does not name is a LATER WRITER and stops the run as an unreconciled listing
      const buckets = [...new Set([...rows.map((r) => r.bucket), ...QUARANTINE_BUCKETS, ...(f.get("--buckets")?.split(",").map((b) => b.trim()).filter(Boolean) ?? [])])].sort();
      try { listing = await listAllKeys(lister, buckets); } catch (e) { log(e instanceof ListingError ? `Refused: ${e.message}` : "Refused: the old store could not be listed. Nothing was changed."); return 2; }
    }
  } catch (e) { log(e instanceof Error && e.message.startsWith("Refused:") ? e.message : "Refused: the target could not be prepared. Nothing was changed."); return 2; }

  let checkpoints;
  try { checkpoints = hooks.checkpoints ?? new FileCheckpoints(cpFile ?? `${inv}.phase-unused`); } catch (e) { log(`Refused: ${(e as Error).message}`); return 2; }
  const writes = word === "transfer" || word === "transition";
  const deps: MigrationDeps = { source, refs: target.refs, checkpoints: writes ? checkpoints : { get: () => undefined, set: () => undefined }, library: target.library, fetchImpl: target.fetchImpl, accessPolicy: target.accessPolicy ?? policy ?? undefined, actorId: MIGRATION_ACTOR, recordFacts,
    onStage: (k, s) => { target.persist?.(); hooks.onStage?.(k, s); } };
  log(`${word.toUpperCase()} on a ${targetKind} target.${targetKind === "live" ? "" : " Readiness rehearsal only."}`);
  try {
    if (word === "inventory") {
      if (!manFile) { log("Refused: --manifest <output file> is required."); return 2; }
      const m = await runInventory(deps, rows, listing);
      write(manFile, m);
      log(`Manifest ${m.hash.slice(0, 16)}: ${JSON.stringify(m.counts)}${m.listingProblems.length ? `; listing problems: ${m.listingProblems.join(", ")}` : ""}. Review it, then approve it by fingerprint. Nothing was written anywhere else.`);
      return m.listingProblems.length ? 1 : 0;
    }
    if (word === "verify") {
      if (!manFile) { log("Refused: verify needs --manifest (the reviewed one). Nothing was changed."); return 2; }
      let rv: Manifest; try { rv = JSON.parse(readFileSync(manFile, "utf8")) as Manifest; } catch { log("Refused: the reviewed manifest could not be read."); return 2; }
      if (!rv || !Array.isArray(rv.rows) || manifestHash(rv) !== rv.hash) { log("Refused: the manifest does not match its own fingerprint."); return 2; }
      const v = await runVerifyBound(deps, rows, rv, listing);
      if (v.refused) { log(`Stopped: what is in the old store or the approved libraries is not the reviewed inventory (${v.refused.join(", ")}). No evidence was written.`); return 2; }
      if (evFile) write(evFile, evidenceOf(v.report, { target: targetKind, inventoryRows: rows.length, simulated: targetKind !== "live", manifestHash: rv.hash, generatedAt: now.toISOString(), phase: "verify", binds: v.binds }));
      log(`Result: ${JSON.stringify(v.report.totals)}`);
      return v.report.retirementBlocked ? 1 : 0;
    }
    const out = await runGuarded(deps, rows, { reviewed: reviewed!, approval: approval!, phase: word, listing, now, concurrency: Number(f.get("--concurrency") ?? 1), lockFile: `${cpFile}.lock` });
    if (out.refused) { log(`Stopped before any change: ${out.refused.join(", ")}.`); return 2; }
    if (evFile) write(evFile, evidenceOf(out.report, { target: targetKind, inventoryRows: rows.length, simulated: targetKind !== "live", manifestHash: reviewed?.hash, generatedAt: now.toISOString(), phase: word }));
    log(`Result: ${JSON.stringify(out.report.totals)}`);
    return out.report.retirementBlocked ? 1 : 0;
  } catch { log("Interrupted. Re-run the same command to resume from the checkpoint file."); return 3; }
  finally { target.persist?.(); await target.close?.(); }
}
