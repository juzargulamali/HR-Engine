#!/usr/bin/env node
// Builds ONE owner SQL file that installs Batch 2 rows 98 to 101 all-or-nothing in the SQL editor (which cannot include files and runs what it is given):
//   supabase/manual-sql/b2_r98_101_10_install_atomic.sql   (CHANGES THE DATABASE; one transaction)
// = the preflight's 'check' rows turned into a RAISE (a missing, doubled or ambiguous founder post, or a missing earlier row, stops everything) + the four migrations byte for byte
//   + the verification file turned into a RAISE before COMMIT.  Installing the four files one by one leaves committed intermediate states; one transaction has none.
// The migration files are NOT edited and stay independent versions. No migration-history row is written.
//
//   node scripts/build-b2-install-atomic.mjs           write the file
//   node scripts/build-b2-install-atomic.mjs --check   rebuild in memory and fail if the committed file differs or an embedded body differs from its source. Needs no database.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUT = path.join(ROOT, "supabase/manual-sql/b2_r98_101_10_install_atomic.sql");
const ROWS = ["20270126001000_handover_authority.sql", "20270126001100_commercial_decision_guard.sql", "20270126001200_equipment_single_demand.sql", "20270126001300_warehouse_scope_and_transfer_receipt.sql"];
const PRE = "supabase/manual-sql/b2_r98_101_00_preflight_readonly.sql";
const VER = "supabase/manual-sql/b2_r98_101_20_verify_readonly.sql";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const body = (t) => t.replace(/--[^\n]*\n/g, (m) => m).replace(/;\s*$/, "\n");

export function build() {
  const migs = ROWS.map((f) => [f, read(`supabase/migrations/${f}`)]);
  for (const [f, t] of migs) {
    if (/^\s*(begin|commit|rollback|start\s+transaction)\s*;/im.test(t)) throw new Error(`${f} contains its own transaction control`);
    if (/concurrently|\balter\s+type\b[^;]*\badd\s+value\b/i.test(t)) throw new Error(`${f} contains a statement that cannot run inside a transaction`);
    if (/\$(guard|check)\$/.test(t)) throw new Error(`${f} uses a dollar-quote tag reserved by this builder`);
  }
  const pre = body(read(PRE)), ver = body(read(VER));
  const header = `-- OWNER-RUN. CHANGES THE DATABASE. GENERATED FILE: do not edit; regenerate with  node scripts/build-b2-install-atomic.mjs  (the check  node scripts/build-b2-install-atomic.mjs --check  needs no database).
-- Installs Batch 2 rows 98 to 101 in ONE TRANSACTION: if the preflight guard, any statement, or the final verification fails, NOTHING is installed (the error aborts before COMMIT).
${migs.map(([f, t]) => `--   embedded unchanged: supabase/migrations/${f}  (${Buffer.byteLength(t)} bytes, sha256 ${sha(t)})`).join("\n")}
-- GUARD: the preflight's 'check' rows (b2_r98_101_00_preflight_readonly.sql, embedded verbatim) must all say OK: rows 93 to 97 and R0A installed, Sales/Projects/Inventory present, exactly one active global CEO and one
--   active global CTO (or an empty database). A STOP raises and changes nothing. Read the preflight's 'review' rows yourself first: this file does not.
-- FINAL CHECK: the verification file (b2_r98_101_20_verify_readonly.sql, embedded verbatim): every row must say PASS (row 107 may say WARN when the installing role cannot add the guard on auth.users).
-- A repeat is safe (every statement is create or replace / if not exists / guarded). NOT a recovery: use b2_r98_101_90_forward_recovery.sql for that. No migration-history row is written, nothing is switched on.
-- HOW: paste the whole file into the SQL editor and run it ONCE. The last statement runs only AFTER the commit succeeded. An error at any point means nothing was installed.
begin;
`;
  const guard = `
do $guard$
declare bad text; n int;
begin
  select count(*), string_agg('row ' || row_no || ': ' || result, E'\\n' order by row_no) into n, bad from (
${pre}  ) q where kind = 'check' and result not like 'OK%';
  if n > 0 then raise exception 'STOP (nothing was changed): % preflight check(s) are not OK:%', n, E'\\n' || bad; end if;
end
$guard$;
`;
  const check = `
do $check$
declare bad text; n int;
begin
  select count(*), string_agg(check_name || ' => ' || result, E'\\n' order by row_no) into n, bad from (
${ver}  ) q where result not like 'PASS%' and result not like 'WARN%';
  if n > 0 then raise exception 'Batch 2 install ABORTED, nothing is installed: % verification row(s) did not pass:%', n, E'\\n' || bad; end if;
end
$check$;
commit;
select 'Batch 2 rows 98 to 101: committed (preflight guard, four migrations and every verification row in one transaction)' as result;
`;
  return `${header}${guard}${migs.map(([f, t]) => `
-- ===== BEGIN MIGRATION ${f} (${Buffer.byteLength(t)} bytes, sha256 ${sha(t)}) =====
${t.endsWith("\n") ? t : t + "\n"}-- ===== END MIGRATION ${f} =====
`).join("")}${check}`;
}

export function embeddedBodies(text) {
  const out = {};
  for (const f of ROWS) { const a = text.indexOf(`-- ===== BEGIN MIGRATION ${f} (`); const s = text.indexOf("\n", a) + 1; const e = text.indexOf(`-- ===== END MIGRATION ${f} =====`); out[f] = text.slice(s, e); }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const want = build();
  if (process.argv.includes("--check")) {
    let have = ""; try { have = readFileSync(OUT, "utf8"); } catch { /* missing */ }
    const b = embeddedBodies(have);
    const ok = have === want && ROWS.every((f) => b[f].trimEnd() === read(`supabase/migrations/${f}`).trimEnd());
    if (!ok) { console.error("b2_r98_101_10_install_atomic.sql differs from its sources: run node scripts/build-b2-install-atomic.mjs"); process.exit(1); }
    console.log(`ok: the Batch 2 atomic install equals rows 98 to 101 (${ROWS.map((f) => sha(read(`supabase/migrations/${f}`)).slice(0, 12)).join(", ")}) + preflight guard + verification`);
  } else { writeFileSync(OUT, want); console.log(`wrote ${path.relative(ROOT, OUT)}`); }
}
