#!/usr/bin/env bash
# Microsoft-ONLY file storage (migration row 102 switch ON), local stack only. Rebuilds a throwaway database, seeds the fictional pilot plus People & HR actors, approves the three
# private libraries and turns the mode ON with the owner function (exactly what the owner pack does, locally), starts the PRODUCTION BUILD against the in-memory Microsoft stand-in
# ("test adapter") and runs m365-only-flow.mjs. Nothing here talks to Microsoft, Vercel or a hosted database; it refuses anything but a local Postgres.
# Build first (the public keys and the sign-in address are compiled in):   bash os-shell-checks/stack.sh build        (from apps/web; default ports 3000 / 54321 / 3001)
# Then:   PGPORT=54561 PGPASSWORD=x POSTGREST_BIN=/tmp/pgrst/postgrest bash os-shell-checks/m365-only-run.sh
# Optional: SCRATCH=<dir for logs, state, evidence> (default /tmp/m365-only), LOCAL_DB_NAME (default hr_m365_only), KEEP_STACK=1 (leave it running), APPDIR=<worktree with the build>.
# It does NOT start or stop anything it did not start itself: it stops only the processes recorded in the pid files of $SCRATCH.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$HERE/../../.."
SCRATCH="${SCRATCH:-/tmp/m365-only}"; mkdir -p "$SCRATCH"
export PGHOST=127.0.0.1 PGPORT="${PGPORT:-54561}" PGPASSWORD="${PGPASSWORD:-x}" LOCAL_DB_NAME="${LOCAL_DB_NAME:-hr_m365_only}"
export APP_PORT="${APP_PORT:-3000}" GATEWAY_PORT="${GATEWAY_PORT:-54321}" POSTGREST_PORT="${POSTGREST_PORT:-3001}"
export BASE_URL="http://127.0.0.1:${APP_PORT}" POSTGREST_BIN="${POSTGREST_BIN:-/tmp/pgrst/postgrest}"
[ "$APP_PORT" = 3000 ] && [ "$GATEWAY_PORT" = 54321 ] || echo "note: the build compiles in http://127.0.0.1:54321 and :3000; other ports need a build made with them" >&2
ADMIN="postgres://postgres:${PGPASSWORD}@127.0.0.1:${PGPORT}/postgres"; DBURL="postgres://postgres:${PGPASSWORD}@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}"
export RLS_TEST_ADMIN_URL="$ADMIN" LOCAL_DB_URL="$DBURL" LOCAL_STACK_LOG_DIR="$SCRATCH" PILOT_STATE="$SCRATCH/pilot-state.json" EVIDENCE_DIR="$SCRATCH/evidence" LOCAL_ENV="$SCRATCH/local.env"
mkdir -p "$EVIDENCE_DIR"
case "$LOCAL_DB_NAME" in hr_*) ;; *) echo "refusing: the database name must start with hr_ (a throwaway)" >&2; exit 2 ;; esac
[ -x "$POSTGREST_BIN" ] || { echo "PostgREST binary not found at $POSTGREST_BIN (set POSTGREST_BIN)" >&2; exit 2; }
stop() { for n in postgrest gateway next; do [ -f "$SCRATCH/$n.pid" ] && kill "$(cat "$SCRATCH/$n.pid")" 2>/dev/null || true; done; }
stop; sleep 1
# the app environment: local keys, the local data API, the test adapter. The destination is NOT configuration: it comes from the approved library rows (seed/m365-only.sql).
KEYS="$(node "$ROOT/packages/e2e-tests/local-stack/gateway.mjs" --keys)"
{
  echo "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:${GATEWAY_PORT}"; echo "NEXT_PUBLIC_SITE_URL=http://127.0.0.1:${APP_PORT}"; echo "CRON_SECRET=local"; echo "NEXT_TELEMETRY_DISABLED=1"
  echo "NEXT_PUBLIC_SUPABASE_ANON_KEY=$(echo "$KEYS" | python3 -c 'import sys,json;print(json.load(sys.stdin)["anon"])')"
  echo "SUPABASE_SERVICE_ROLE_KEY=$(echo "$KEYS" | python3 -c 'import sys,json;print(json.load(sys.stdin)["service"])')"
  echo "M365_FILES_ENABLED=1"; echo "M365_FILES_ENABLED_NONPROD=1"; echo "M365_LOCAL_TEST_ADAPTER=1"; echo "M365_TENANT_ID=tenant-local"; echo "M365_CLIENT_ID=client-local"
  echo "JARVIS_CONFIRMATION_SECRET=local-only-confirmation-secret-0123456789"
} > "$LOCAL_ENV"
bash "$ROOT/packages/e2e-tests/local-stack/build-db.sh" "$LOCAL_DB_NAME" >/dev/null
psql "$DBURL" -v ON_ERROR_STOP=1 -q -f "$ROOT/packages/e2e-tests/local-stack/seed-file-pilot.sql" >/dev/null
psql "$DBURL" -v ON_ERROR_STOP=1 -q -f "$HERE/seed/m365-only.sql" >/dev/null
psql "$DBURL" -q -c "notify pgrst, 'reload schema'" >/dev/null
bash "$ROOT/packages/e2e-tests/local-stack/start.sh" >/dev/null
( cd "$ROOT/apps/web"; set -a; . "$LOCAL_ENV"; set +a; unset VERCEL VERCEL_ENV   # never set on a local run: the test adapter is ignored on Vercel
  nohup "${APPDIR:-$ROOT}/node_modules/.bin/next" start -p "$APP_PORT" -H 127.0.0.1 >"$SCRATCH/next.log" 2>&1 & echo $! >"$SCRATCH/next.pid" )
for i in $(seq 1 40); do curl -s -o /dev/null "$BASE_URL/login" && break; sleep 1; done
# the fictional Sales / Projects base data is made BEFORE the switch (it writes legacy objects the mode would refuse)
node "$HERE/file-pilot-setup.mjs" >/dev/null
# OWNER STATEMENT (local): the mode switch of row 102, with its logged reason. After this the database refuses every Supabase Storage write by the application roles.
psql "$DBURL" -v ON_ERROR_STOP=1 -Atq -c "select file_storage_set_microsoft_only(true, 'local browser proof of Microsoft-only storage', false)" >/dev/null
rc=0; node "$HERE/m365-only-flow.mjs" || rc=$?
[ -n "${KEEP_STACK:-}" ] || stop
exit $rc
