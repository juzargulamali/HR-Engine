#!/usr/bin/env bash
# FM1/FM2 job-folder journey (cloud files ON, job folders ON, file accountability ON), local stack only: rebuilds a throwaway database, seeds the fictional pilot company, starts the production build against the
# in-memory Microsoft stand-in ("test adapter") and runs fm-job-folder-flow.mjs. Needs a local Postgres (trust auth) on $PGPORT and a PostgREST binary. Nothing here talks to Microsoft, Vercel or a hosted database.
# Usage: LOCAL_ENV=<env file with the local stack keys and M365_* test settings> SCRATCH=<dir for logs and evidence> fm-job-folder-run.sh      (APPDIR=<other worktree with its own build>, KEEP_STACK=1 as in m365-cloud-run.sh)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$HERE/../../.."
: "${LOCAL_ENV:?}" "${SCRATCH:?}"; mkdir -p "$SCRATCH"
export PGPORT="${PGPORT:-54431}" LOCAL_DB_NAME="${LOCAL_DB_NAME:-hr_fm_proof}" APP_PORT="${APP_PORT:-3110}" GATEWAY_PORT="${GATEWAY_PORT:-54441}" POSTGREST_PORT="${POSTGREST_PORT:-3111}" PGRST_LOG_LEVEL=info
export BASE_URL="http://127.0.0.1:${APP_PORT}" RLS_TEST_ADMIN_URL="postgres://postgres@127.0.0.1:${PGPORT}/postgres" POSTGREST_BIN="${POSTGREST_BIN:-/tmp/pgrst/postgrest}"
export EVIDENCE_DIR="$SCRATCH/evidence" LOCAL_STACK_LOG_DIR="$SCRATCH" LOCAL_DB_URL="postgres://postgres@127.0.0.1:${PGPORT}/${LOCAL_DB_NAME}" LOCAL_ENV
mkdir -p "$EVIDENCE_DIR"
stop() { for n in postgrest gateway next; do [ -f "$SCRATCH/$n.pid" ] && kill $(cat "$SCRATCH/$n.pid") 2>/dev/null || true; done; }
stop; sleep 1
bash "$ROOT/packages/e2e-tests/local-stack/build-db.sh" "$LOCAL_DB_NAME" >/dev/null
[ -z "${AFTER_DB_SQL:-}" ] || psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -q -f "$AFTER_DB_SQL" >/dev/null   # optional: an extra SQL file applied to the fresh database (for example a disposable copy of another branch's migration)
psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/packages/e2e-tests/local-stack/seed-file-pilot.sql" >/dev/null
bash "$ROOT/packages/e2e-tests/local-stack/start.sh" >/dev/null
APPDIR="${APPDIR:-$ROOT}"   # the app is restarted for every run: the in-memory drive lives inside it
# The signed upload attempt (lib/m365/uploadAttempt.ts) needs a server-only secret of 32+ characters in a production-mode build; without one NO attempt is issued and an upload is never recorded automatically (explicit selection only).
# A throwaway one is generated for this run, exported to the app only, never printed or written to a file. A caller may set FM_NO_ATTEMPT_SECRET=1 to run the journey in the "no secret" mode on purpose.
# Protected-area owners the server expects (a fictional object id; the stand-in lists no entries, so any id verifies): without it protected submission is refused by design ("owners are not configured").
export M365_PROTECTED_OWNER_IDS="${M365_PROTECTED_OWNER_IDS:-00000000-0000-4000-8000-0000000000f1}"
if [ -z "${FM_NO_ATTEMPT_SECRET:-}" ]; then export JARVIS_CONFIRMATION_SECRET="${JARVIS_CONFIRMATION_SECRET:-$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')}"; export FM_ATTEMPT_SECRET_PROVIDED=1; fi
( cd "$APPDIR/apps/web"; set -a; . "$LOCAL_ENV"; set +a; nohup "$APPDIR/node_modules/.bin/next" start -p "$APP_PORT" -H 127.0.0.1 >"$SCRATCH/next.log" 2>&1 & echo $! >"$SCRATCH/next.pid" )
sleep 8
rc=0; export PGPASSWORD=x; node "$HERE/${FLOW:-fm-job-folder-flow.mjs}" || rc=$?
[ -n "${KEEP_STACK:-}" ] || stop
exit $rc
