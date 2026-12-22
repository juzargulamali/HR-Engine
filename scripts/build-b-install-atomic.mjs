#!/usr/bin/env node
// Builds ONE owner SQL file that installs Session B's Microsoft file management package on a CLEAN database all-or-nothing:
//   supabase/manual-sql/crm_file_pilot_51_b_install_atomic.sql   (CHANGES THE DATABASE; one transaction)
// = a clean-baseline guard + row 89 (20270126000100, byte for byte) + row 91 (20270126000300, byte for byte) + owner pack 41's checks (verbatim, as a subquery) turned into a RAISE before COMMIT.
// Why: the Supabase SQL editor cannot include files, and installing row 89 and row 91 as two separate commits leaves a committed state in which row 89's hosted-default function grants
// (service_role can run owner-only and app-only functions) are not yet corrected by row 91 section 4. One transaction has no such intermediate committed state.
// The clean-install decision is NOT written twice: the guard is pack 50's CLASSIFICATION block (between its BEGIN/END SHARED CLASSIFICATION markers) embedded unchanged and run as the first statement,
// so pack 50 and pack 51 cannot disagree; pack 51 refuses unless that decision is CLEAN with the row 89 base AND the follow-up both absent.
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
const P50 = "crm_file_pilot_50_followup_identification_readonly.sql";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

export function sharedClassification(p50 = read(`supabase/manual-sql/${P50}`)) {
  const a = p50.indexOf("-- ===== BEGIN SHARED CLASSIFICATION =====\n"), b = p50.indexOf("\n-- ===== END SHARED CLASSIFICATION =====");
  if (a < 0 || b < a) throw new Error("pack 50 has no shared classification block");
  const block = p50.slice(a, b);
  if (/\$\w*\$/.test(block)) throw new Error("the shared classification block contains a dollar quote; it cannot be embedded in a DO block");
  return block;
}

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
-- WHEN TO USE IT. Only on a CLEAN BASELINE: pack 50 says CLASSIFICATION CLEAN with "row 89 base absent" and the follow-up absent (and pack 40 has been read). The guard below IS pack 50's classification (the same text, embedded unchanged) and REFUSES
-- (changing nothing) unless it says CLEAN with both absent: a STOP, a stale history record, a partial or existing row 89, an unrecognised or missing earlier definition: then STOP and send pack 50's output to the reviewer (forward reconciliation, never this file). A committed row 89 ALONE is NOT enough: always install row 91 with it (this file does both). Pack 96 will not restore the stricter
-- server-role grants this file leaves in place, and pack 43's audit permanently blocks pack 95 even after pack 44.
-- WHAT IT DOES NOT DO. It does not install Session C's migration (separate path, row 90), writes NO migration-history row (the Supabase history table is never touched; if your route needs a history row that is a separate owner decision),
-- switches nothing ON, enrols nobody. Where a tooling route (the Supabase CLI applying the two files one by one) cannot give the same guarantee it is HELD for this package: use this file for the manual owner route.
-- HOW: paste the whole file into the SQL editor and run it ONCE. The last statement runs only AFTER the commit succeeded and returns the row  'B install: committed'. An error at any point means nothing was installed (the transaction
-- never reached COMMIT); copy the message to the reviewer.
begin;
`;
  const guard = `
-- ===== GUARD: pack 50's classification (shared, embedded unchanged); installs only on a CLEAN database with row 89 and the follow-up both absent =====
do $guard$
declare v_code text; v_base text; v_b text; v_agree text; v_hist text; v_have int; v_total int; v_why text;
begin
  with
${sharedClassification()}
  select code, base_state, b_verdict, agree, hstate, base_markers, base_total,
         coalesce(pred_missing_list, '') || case when n_pred_unrec > 0 then ' unrecognised: ' || coalesce(pred_unrec_list, '') else '' end || case when n_stray > 0 then ' (a function this package creates exists with another signature)' else '' end
    into v_code, v_base, v_b, v_agree, v_hist, v_have, v_total, v_why
  from dc;
  if v_code is distinct from 'CLEAN' or v_base is distinct from 'absent' or v_b is distinct from 'absent' then
    raise exception 'STOP (nothing was changed): pack 50 classification is % (row 89 base % with % of % objects, follow-up %, history %, details: % %). This file installs ONLY on a clean database; run pack 50 and send its output to the reviewer (forward reconciliation, never this file).',
      v_code, v_base, v_have, v_total, v_b, v_hist, case when v_code = 'STOP_HISTORY_CONFLICT' then v_agree else '' end, coalesce(nullif(v_why, ''), 'see pack 50');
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
commit;
-- Runs only if the COMMIT above succeeded (an error before it ends the script with nothing installed):
select 'B install: committed (guard, row 89, row 91 and every pack 41 check passed in one transaction)' as result;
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
