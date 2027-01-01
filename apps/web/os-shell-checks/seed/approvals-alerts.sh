#!/usr/bin/env bash
# LOCAL throwaway database only: fresh local stack database plus the fictional cases for approvals-alerts-flow.mjs. Usage: seed/approvals-alerts.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$HERE/../stack.sh" reset
PGPASSWORD="${PGPASSWORD:-postgres}" psql -h 127.0.0.1 -p "${PGPORT:-5432}" -U postgres -d hr_local_stack -q -v ON_ERROR_STOP=1 -f "$HERE/approvals-alerts.sql" >/dev/null
echo "approvals and alerts cases seeded"
