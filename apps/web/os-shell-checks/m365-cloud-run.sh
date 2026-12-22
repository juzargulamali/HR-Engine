#!/usr/bin/env bash
# Microsoft-managed file path (cloud files ON), local stack only: rebuilds a throwaway database, seeds the fictional pilot, starts the production build against the in-memory Microsoft stand-in
# ("test adapter") and runs m365-cloud-flow.mjs. Needs a local Postgres (trust auth) on $PGPORT and a PostgREST binary. Nothing here talks to Microsoft, Vercel or a hosted database.
# Usage: LOCAL_ENV=<env file with the local stack keys and M365_* test settings> SCRATCH=<dir for logs, state, evidence> m365-cloud-run.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$HERE/../../.."
: "${LOCAL_ENV:?}" "${SCRATCH:?}"; mkdir -p "$SCRATCH"
export PGPORT="${PGPORT:-54431}" LOCAL_DB_NAME="${LOCAL_DB_NAME:-hr_m365_proof}" APP_PORT="${APP_PORT:-3110}" GATEWAY_PORT="${GATEWAY_PORT:-54441}" POSTGREST_PORT="${POSTGREST_PORT:-3111}"
export BASE_URL="http://127.0.0.1:${APP_PORT}" RLS_TEST_ADMIN_URL="postgres://postgres@127.0.0.1:${PGPORT}/postgres" POSTGREST_BIN="${POSTGREST_BIN:-/tmp/pgrst/postgrest}"
export PILOT_STATE="$SCRATCH/pilot-state.json" EVIDENCE_DIR="$SCRATCH/evidence" LOCAL_STACK_LOG_DIR="$SCRATCH" LOCAL_DB_URL="postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" LOCAL_ENV
mkdir -p "$EVIDENCE_DIR"
stop() { for n in postgrest gateway next; do [ -f "$SCRATCH/$n.pid" ] && kill $(cat "$SCRATCH/$n.pid") 2>/dev/null || true; done; }
stop; sleep 1
bash "$ROOT/packages/e2e-tests/local-stack/build-db.sh" "$LOCAL_DB_NAME" >/dev/null
[ -z "${AFTER_DB_SQL:-}" ] || psql "postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" -v ON_ERROR_STOP=1 -q -f "$AFTER_DB_SQL" >/dev/null   # optional: an owner pack (for example 96) applied to the freshly built database
psql "postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" -v ON_ERROR_STOP=1 -q -f "$ROOT/packages/e2e-tests/local-stack/seed-file-pilot.sql" >/dev/null
bash "$ROOT/packages/e2e-tests/local-stack/start.sh" >/dev/null
# the app is restarted for every run: the in-memory drive lives inside it
APPDIR="${APPDIR:-$ROOT}"   # APPDIR=<another worktree with its own build> runs that build against this database and flow
( cd "$APPDIR/apps/web"; set -a; . "$LOCAL_ENV"; set +a; nohup "$APPDIR/node_modules/.bin/next" start -p "$APP_PORT" >"$SCRATCH/next.log" 2>&1 & echo $! >"$SCRATCH/next.pid" )
sleep 8
node "$HERE/file-pilot-setup.mjs" >/dev/null
rc=0; node "$HERE/m365-cloud-flow.mjs" || rc=$?
[ -n "${KEEP_STACK:-}" ] || stop      # KEEP_STACK=1 leaves the local stack running for debugging (stop it with the pid files in $SCRATCH)
exit $rc
