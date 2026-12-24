#!/usr/bin/env bash
# QA2 short journey (FM1/FM2 corrections): thin wrapper of fm-job-folder-run.sh that runs fm-qa2-flow.mjs on a fresh throwaway local stack. Local only; nothing talks to Microsoft, Vercel or a hosted database.
# Usage: LOCAL_ENV=<env file> SCRATCH=<dir> bash fm-qa2-run.sh      (same variables as fm-job-folder-run.sh: PGPORT, APPDIR, KEEP_STACK, AFTER_DB_SQL)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export FLOW=fm-qa2-flow.mjs LOCAL_DB_NAME="${LOCAL_DB_NAME:-hr_fm_qa2}"
exec bash "$HERE/fm-job-folder-run.sh"
