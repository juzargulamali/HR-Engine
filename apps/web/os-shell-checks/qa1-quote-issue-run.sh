#!/usr/bin/env bash
# QA1-D: runs qa1-quote-issue-flow.mjs against a THROWAWAY local database through PostgREST and the local sign-in stand-in (NO app build, NO Microsoft, NO hosted anything). Local Postgres only; refuses anything else.
# Usage (from apps/web):  PGPORT=54561 PGPASSWORD=x POSTGREST_BIN=/tmp/pgrst/postgrest bash os-shell-checks/qa1-quote-issue-run.sh      Optional: SCRATCH=<dir>, LOCAL_DB_NAME (default hr_qa1_quote)
# It stops only the processes recorded in the pid files of $SCRATCH (the ones it started itself).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$HERE/../../.."
SCRATCH="${SCRATCH:-/tmp/qa1-quote}"; mkdir -p "$SCRATCH"
export PGHOST=127.0.0.1 PGPORT="${PGPORT:-54561}" PGPASSWORD="${PGPASSWORD:-x}" LOCAL_DB_NAME="${LOCAL_DB_NAME:-hr_qa1_quote}"
export GATEWAY_PORT="${GATEWAY_PORT:-54321}" POSTGREST_PORT="${POSTGREST_PORT:-3001}" BASE_URL="http://127.0.0.1:3000" POSTGREST_BIN="${POSTGREST_BIN:-/tmp/pgrst/postgrest}"
ADMIN="postgres://postgres:${PGPASSWORD}@127.0.0.1:${PGPORT}/postgres"; DBURL="postgres://postgres:${PGPASSWORD}@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}"
export RLS_TEST_ADMIN_URL="$ADMIN" LOCAL_DB_URL="$DBURL" LOCAL_STACK_LOG_DIR="$SCRATCH" EVIDENCE_DIR="$SCRATCH" LOCAL_ENV="$SCRATCH/local.env"
case "$LOCAL_DB_NAME" in hr_*) ;; *) echo "refusing: the database name must start with hr_ (a throwaway)" >&2; exit 2 ;; esac
[ -x "$POSTGREST_BIN" ] || { echo "PostgREST binary not found at $POSTGREST_BIN" >&2; exit 2; }
stop() { for n in postgrest gateway; do [ -f "$SCRATCH/$n.pid" ] && kill "$(cat "$SCRATCH/$n.pid")" 2>/dev/null || true; done; }
stop; sleep 1
KEYS="$(node "$ROOT/packages/e2e-tests/local-stack/gateway.mjs" --keys)"
{ echo "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:${GATEWAY_PORT}"; echo "CRON_SECRET=local"
  echo "NEXT_PUBLIC_SUPABASE_ANON_KEY=$(echo "$KEYS" | python3 -c 'import sys,json;print(json.load(sys.stdin)["anon"])')"
  echo "SUPABASE_SERVICE_ROLE_KEY=$(echo "$KEYS" | python3 -c 'import sys,json;print(json.load(sys.stdin)["service"])')"; } > "$LOCAL_ENV"
bash "$ROOT/packages/e2e-tests/local-stack/build-db.sh" "$LOCAL_DB_NAME" >/dev/null
psql "$DBURL" -v ON_ERROR_STOP=1 -q -f "$ROOT/packages/e2e-tests/local-stack/seed-file-pilot.sql" >/dev/null
psql "$DBURL" -v ON_ERROR_STOP=1 -q -f "$HERE/seed/m365-only.sql" >/dev/null
psql "$DBURL" -q -c "notify pgrst, 'reload schema'" >/dev/null
bash "$ROOT/packages/e2e-tests/local-stack/start.sh" >/dev/null
psql "$DBURL" -v ON_ERROR_STOP=1 -Atq -c "select file_storage_set_microsoft_only(true, 'local proof of the quotation issue in Microsoft-only storage', false)" >/dev/null
rc=0; node "$HERE/qa1-quote-issue-flow.mjs" || rc=$?
stop
exit $rc
