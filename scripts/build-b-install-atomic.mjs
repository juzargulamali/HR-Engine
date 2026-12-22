#!/usr/bin/env node
// Builds ONE owner SQL file that installs Session B's Microsoft file management package on a CLEAN database all-or-nothing:
//   supabase/manual-sql/crm_file_pilot_51_b_install_atomic.sql   (CHANGES THE DATABASE; one transaction)
// = a clean-baseline guard + row 89 (20270126000100, byte for byte) + row 91 (20270126000300, byte for byte) + owner pack 41's checks (verbatim, as a subquery) turned into a RAISE before COMMIT.
// Why: the Supabase SQL editor cannot include files, and installing row 89 and row 91 as two separate commits leaves a committed state in which row 89's hosted-default function grants
// (service_role can run owner-only and app-only functions) are not yet corrected by row 91 section 4. One transaction has no such intermediate committed state.
// The migration files are NOT edited and stay independent versions. This file never writes a migration-history row and never contains Session C's migration.
//
//   node scripts/build-b-install-atomic.mjs           write the file
//   node scripts/build-b-install-atomic.mjs --check   rebuild in memory and fail if the committed file differs from the rebuild or an embedded body differs from its source file. Needs no database.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUT = path.join(ROOT, "supabase/manual-sql/crm_file_pilot_51_b_install_atomic.sql");
const ROW89 = "20270126000100_microsoft_file_management.sql";
const ROW91 = "20270126000300_microsoft_file_management_followup.sql";
const P41 = "crm_file_pilot_41_cloud_files_verify_readonly.sql";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

export function build() {
  const m89 = read(`supabase/migrations/${ROW89}`), m91 = read(`supabase/migrations/${ROW91}`), p41 = read(`supabase/manual-sql/${P41}`);
  for (const [n, t] of [["row 89", m89], ["row 91", m91]]) {
    if (/^\s*(begin|commit|rollback|start\s+transaction)\s*;/im.test(t)) throw new Error(`${n} contains its own transaction control; it cannot be embedded in one transaction`);
    if (/concurrently|\balter\s+type\b[^;]*\badd\s+value\b/i.test(t)) throw new Error(`${n} contains a statement that cannot run inside a transaction`);
    if (/\$(guard|check)\$/.test(t)) throw new Error(`${n} uses a dollar-quote tag reserved by this builder`);
  }
  const p41body = p41.replace(/;\s*$/, "\n");
  const header = `-- OWNER-RUN. CHANGES THE DATABASE. GENERATED FILE: do not edit; regenerate with  node scripts/build-b-install-atomic.mjs  (the check  node scripts/build-b-install-atomic.mjs --check  and a test fail when this file drifts).
-- Installs Session B's Microsoft file management (install-order row 89 then row 91) on a CLEAN database in ONE TRANSACTION: if the guard, any statement or the final verification fails, NOTHING is installed (the transaction
-- aborts before COMMIT). There is no committed state in which row 89 is installed without row 91's server-role privilege correction.
--   embedded unchanged: supabase/migrations/${ROW89}  (${Buffer.byteLength(m89)} bytes, sha256 ${sha(m89)})
--   embedded unchanged: supabase/migrations/${ROW91}  (${Buffer.byteLength(m91)} bytes, sha256 ${sha(m91)})
--   checks embedded verbatim: supabase/manual-sql/${P41}  (${Buffer.byteLength(p41)} bytes, sha256 ${sha(p41)})
-- WHEN TO USE IT. Only on a CLEAN BASELINE: pack 50 says CLASSIFICATION CLEAN with "row 89 base absent" and the follow-up absent (and pack 40 has been read). The guard below REFUSES (and changes nothing) if any object of row 89 or row 91 already exists:
-- then STOP and send pack 50's output to the reviewer (forward reconciliation, never this file). A committed row 89 ALONE is NOT enough: always install row 91 with it (this file does both). Pack 96 will not restore the stricter
-- server-role grants this file leaves in place, and pack 43's audit permanently blocks pack 95 even after pack 44.
-- WHAT IT DOES NOT DO. It does not install Session C's migration (separate path, row 90), writes NO migration-history row (the Supabase history table is never touched; if your route needs a history row that is a separate owner decision),
-- switches nothing ON, enrols nobody. Where a tooling route (the Supabase CLI applying the two files one by one) cannot give the same guarantee it is HELD for this package: use this file for the manual owner route.
-- HOW: paste the whole file into the SQL editor and run it ONCE. A result row  'B install: committed'  means every check passed. An error means nothing was installed; copy the message to the reviewer.
begin;
`;
  const guard = `
-- ===== GUARD (clean baseline only) =====
do $guard$
declare found text;
begin
  select string_agg(x, ', ') into found from (
    select 'function ' || f as x from unnest(array['crm_cloud_file_record','proj_cloud_file_record','proj_file_plan_usable','crm_cloud_observe','proj_plan_file_choices','file_protected_verification_set','proj_copy_attempt_start','cloud_file_extension']) f
      where exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = f)
    union all select 'table ' || t from unnest(array['file_cloud_audit','proj_output_copy_attempts']) t where to_regclass('public.' || t) is not null
    union all select 'column file_integration_settings.cloud_files_enabled' where exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.file_integration_settings') and a.attname = 'cloud_files_enabled' and not a.attisdropped)
    union all select 'column proj_files.cloud_workspace_id' where exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.proj_files') and a.attname = 'cloud_workspace_id' and not a.attisdropped)
    union all select 'column crm_files.cloud_workspace_id' where exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.crm_files') and a.attname = 'cloud_workspace_id' and not a.attisdropped)
  ) s;
  if found is not null then
    raise exception 'STOP (nothing was changed): this is not a clean baseline, these objects of row 89 or row 91 already exist: %. Run pack 50 and send its output to the reviewer; do not use this file here.', found;
  end if;
  if to_regclass('public.crm_file_cloud_claims') is null or to_regclass('public.file_workspaces') is null or to_regprocedure('public.crm_file_cloud_states(uuid)') is null or to_regprocedure('public.proj_file_usable(uuid,uuid)') is null then
    raise exception 'STOP (nothing was changed): the rows row 89 needs (82 to 86) are not installed; install them first (pack 40 reports it).';
  end if;
end
$guard$;
`;
  const check = `
-- ===== FINAL CHECK inside the same transaction: owner pack 41's checks, verbatim; ANY row that does not start with 'ok' aborts the transaction (nothing is committed) =====
do $check$
declare bad text; n int;
begin
  select count(*), string_agg(check_name || ' => ' || result, E'\\n' order by check_name) into n, bad
  from (
${p41body}  ) q
  where result not like 'ok%';
  if n > 0 then
    raise exception 'B install ABORTED, nothing is installed: % verification row(s) are not ok:%', n, E'\\n' || bad;
  end if;
  -- the effective execute right of the server role is part of pack 41 (it checks anon, authenticated and service_role for every listed function); this makes sure that check really ran
  if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('proj_dp_os_extras','crm_cloud_observe','proj_plan_file_choices')) <> 3 then
    raise exception 'B install ABORTED, nothing is installed: the row 91 functions are not all present.';
  end if;
end
$check$;
select 'B install: committed (guard, row 89, row 91 and every pack 41 check passed in one transaction)' as result;
commit;
`;
  return `${header}${guard}
-- ===== BEGIN MIGRATION ${ROW89} (${Buffer.byteLength(m89)} bytes, sha256 ${sha(m89)}) =====
${m89.endsWith("\n") ? m89 : m89 + "\n"}-- ===== END MIGRATION ${ROW89} =====

-- ===== BEGIN MIGRATION ${ROW91} (${Buffer.byteLength(m91)} bytes, sha256 ${sha(m91)}) =====
${m91.endsWith("\n") ? m91 : m91 + "\n"}-- ===== END MIGRATION ${ROW91} =====
${check}`;
}

export function embeddedBodies(text) {
  const grab = (name) => { const a = text.indexOf(`-- ===== BEGIN MIGRATION ${name} (`); const s = text.indexOf("\n", a) + 1; const e = text.indexOf(`-- ===== END MIGRATION ${name} =====`); return text.slice(s, e); };
  return { row89: grab(ROW89), row91: grab(ROW91) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const want = build();
  if (process.argv.includes("--check")) {
    let have = "";
    try { have = readFileSync(OUT, "utf8"); } catch { /* missing */ }
    const b = embeddedBodies(have), m89 = read(`supabase/migrations/${ROW89}`), m91 = read(`supabase/migrations/${ROW91}`);
    const ok = have === want && b.row89.trimEnd() === m89.trimEnd() && b.row91.trimEnd() === m91.trimEnd();
    if (!ok) { console.error("crm_file_pilot_51_b_install_atomic.sql differs from its sources: run node scripts/build-b-install-atomic.mjs"); process.exit(1); }
    console.log(`ok: pack 51 equals row 89 (${sha(m89)}) + row 91 (${sha(m91)}) + pack 41 checks`);
  } else { writeFileSync(OUT, want); console.log(`wrote ${path.relative(ROOT, OUT)}`); }
}
