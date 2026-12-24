#!/usr/bin/env bash
# Runs ONE HR browser flow against a fresh LOCAL throwaway database (fictional data only; never anything hosted).
# Usage: FLOW=<script.mjs> LOCAL_ENV=<env file with the local stack keys> SCRATCH=<dir for logs, shots and pid files> [SEED_SQL=<extra SQL applied after the base seed>] hr-flow-run.sh
# The base seed is packages/e2e-tests/local-stack/seed.sql (hr1@ and hr@ are two unscoped HR Admins of the UAE company, ceo@, mgr@, emp@ ...).
# Ports and the Postgres port come from the environment (PGPORT, APP_PORT, GATEWAY_PORT, POSTGREST_PORT). Stops what it started, by pid.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$HERE/../../.."
: "${FLOW:?}" "${LOCAL_ENV:?}" "${SCRATCH:?}"; mkdir -p "$SCRATCH"
export PGPORT="${PGPORT:-54431}" LOCAL_DB_NAME="${LOCAL_DB_NAME:-hr_hr_proof}" APP_PORT="${APP_PORT:-3110}" GATEWAY_PORT="${GATEWAY_PORT:-54441}" POSTGREST_PORT="${POSTGREST_PORT:-3111}" PGRST_LOG_LEVEL=info
export BASE_URL="http://127.0.0.1:${APP_PORT}" RLS_TEST_ADMIN_URL="postgres://postgres@127.0.0.1:${PGPORT}/postgres" POSTGREST_BIN="${POSTGREST_BIN:-/tmp/pgrst/postgrest}"
export LOCAL_STACK_LOG_DIR="$SCRATCH" LOCAL_DB_URL="postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" LOCAL_ENV SHOTS_DIR="${SHOTS_DIR:-$SCRATCH/shots}"
mkdir -p "$SHOTS_DIR"
stop() { for n in postgrest gateway next; do [ -f "$SCRATCH/$n.pid" ] && kill $(cat "$SCRATCH/$n.pid") 2>/dev/null || true; done; }
stop; sleep 1
bash "$ROOT/packages/e2e-tests/local-stack/build-db.sh" "$LOCAL_DB_NAME" >/dev/null
psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/packages/e2e-tests/local-stack/seed.sql" >/dev/null
[ -z "${SEED_SQL:-}" ] || psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -q -f "$SEED_SQL" >/dev/null
bash "$ROOT/packages/e2e-tests/local-stack/start.sh" >/dev/null
APPDIR="${APPDIR:-$ROOT}"
export CRON_SECRET=local   # fictional, local only; forced onto the app after local.env is sourced (the cron preview routes need a known value)
( cd "$APPDIR/apps/web"; set -a; . "$LOCAL_ENV"; set +a; export CRON_SECRET=local; nohup "$APPDIR/node_modules/.bin/next" start -p "$APP_PORT" -H 127.0.0.1 >"$SCRATCH/next.log" 2>&1 & echo $! >"$SCRATCH/next.pid" )
sleep 8
rc=0; export PGPASSWORD=x; node "$HERE/$FLOW" || rc=$?
[ -n "${KEEP_STACK:-}" ] || stop
exit $rc
