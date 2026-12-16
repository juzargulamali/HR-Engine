#!/usr/bin/env bash
# Builds a THROWAWAY local database for the local full-stack browser verification: the same stubs + every migration +
# the same grants the RLS harness uses (packages/rls-tests/src/harness.ts), plus the PostgREST "authenticator" login role.
# Nothing here touches Supabase, Vercel or any real data. Usage: build-db.sh [dbname]
set -euo pipefail
DB="${1:-hr_local_stack}"
ADMIN="${RLS_TEST_ADMIN_URL:-postgres://postgres:postgres@127.0.0.1:5432/postgres}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
psql "$ADMIN" -v ON_ERROR_STOP=1 -q -c "drop database if exists ${DB} with (force)" -c "create database ${DB}"
DBURL="${ADMIN%/*}/${DB}"
run() { psql "$DBURL" -v ON_ERROR_STOP=1 -q -f "$1" >/dev/null; }
run "$ROOT/supabase/tests/stub-auth-schema.sql"
run "$ROOT/supabase/tests/stub-storage-schema.sql"
# MIGRATIONS_BEFORE=<file name> builds the database exactly as it stood BEFORE that migration (for the upgrade rehearsal of a populated database); nothing at or after it is applied.
CUT="${MIGRATIONS_BEFORE:-}"
for f in $(ls "$ROOT"/supabase/migrations/*.sql | sort); do
  if [ -n "$CUT" ] && [[ "$(basename "$f")" >  "$CUT" || "$(basename "$f")" == "$CUT" ]]; then break; fi
  run "$f"
done
run "$ROOT/supabase/tests/grant-authenticated-access.sql"
# The blanket test grant would undo Stage C (column-level read protection): re-apply that migration file itself (same mechanism as the RLS harness).
if [ -z "$CUT" ] && [ "${SKIP_STAGE_C:-}" != "1" ]; then psql "$DBURL" -v ON_ERROR_STOP=1 -q -c "set privbd.confirm_stage_c = 'yes'" -f "$ROOT/supabase/gated/20270119000300_employee_private_columns_restrict.sql" >/dev/null; fi
psql "$DBURL" -v ON_ERROR_STOP=1 -q <<'SQL'
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login password 'authenticator' noinherit;
  end if;
end $$;
grant anon, authenticated, service_role to authenticator;
-- The Supabase platform gives service_role every privilege on public tables, sequences and functions (it bypasses RLS, not grants).
-- The application's admin client and the account-security specs' setup rely on that, so the throwaway database has it too.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant all on functions to service_role;
SQL
echo "built ${DB}"
