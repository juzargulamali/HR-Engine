#!/usr/bin/env bash
# Rebuilds the throwaway local database, seeds the fictional people, builds the fictional enquiries and runs the connected browser flow. LOCAL STACK ONLY.
# Restart the production server (next start) before EACH run: the in-memory fake drive lives inside it, and leftover protection and rename state from an earlier run would break section H.
# Needs the local stack already running (data API, sign-in/Storage stand-in, the production build on port 3000). Usage: LOCAL_ENV=... SCRATCH=... file-pilot-run.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$HERE/../../.."
export PGPORT="${PGPORT:-54391}" LOCAL_DB_NAME="${LOCAL_DB_NAME:-hr_file_pilot}" BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
export RLS_TEST_ADMIN_URL="postgres://postgres@127.0.0.1:${PGPORT}/postgres"
export PILOT_STATE="${SCRATCH}/pilot-state.json" EVIDENCE_DIR="${SCRATCH}/evidence-pilot"; mkdir -p "$EVIDENCE_DIR"
# the rebuild drops the database, which ends the stand-in gateway's connection: stop the data API and the gateway first, start them again after the rebuild
export LOCAL_STACK_LOG_DIR="${SCRATCH}" LOCAL_DB_URL="postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" POSTGREST_BIN="${POSTGREST_BIN:-/tmp/pgrst/postgrest}"
for n in postgrest gateway; do [ -f "$SCRATCH/$n.pid" ] && kill "$(cat "$SCRATCH/$n.pid")" 2>/dev/null || true; done; sleep 1
bash "$ROOT/packages/e2e-tests/local-stack/build-db.sh" "$LOCAL_DB_NAME" >/dev/null
[ -z "${AFTER_DB_SQL:-}" ] || psql "postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" -v ON_ERROR_STOP=1 -q -f "$AFTER_DB_SQL" >/dev/null   # optional: an owner pack (for example 96) applied to the freshly built database
psql "postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" -v ON_ERROR_STOP=1 -q -f "$ROOT/packages/e2e-tests/local-stack/seed-file-pilot.sql" >/dev/null
bash "$ROOT/packages/e2e-tests/local-stack/start.sh" >/dev/null
sleep 3
node "$HERE/file-pilot-setup.mjs" >/dev/null
node "$HERE/file-pilot-flow.mjs"
