// Owner-operated entry for the existing-file migration (SIMULATED targets only in this build: fixture = in-memory, simulated = disposable local Postgres + simulated Microsoft kept in a file). Run from the repo root:
//   npx tsx scripts/m365-migrate.ts --target fixture --inventory inv.json --objects ./objects --access-policy pol.json --source-listing listing.json [--checkpoint cp.json] [--evidence ev.json] [--apply]
//   M365_MIGRATE_DATABASE_URL=<disposable local db> npx tsx scripts/m365-migrate.ts --target simulated --sim-state sim.json ... (same flags)
// Dry run is the default. A simulated result never clears retirement. See docs/enginious-os/modules/m365-file-storage-runbook.md.
import { runCli } from "../apps/web/src/lib/m365/migration/cli";

runCli(process.argv.slice(2)).then((code) => { process.exitCode = code; }, () => { console.log("Stopped unexpectedly. Nothing was deleted or edited in the old store."); process.exitCode = 3; });
