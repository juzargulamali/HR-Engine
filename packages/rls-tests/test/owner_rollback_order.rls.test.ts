import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// COMBINED INTEGRATION CORRECTION (local, disposable PostgreSQL, hosted default privileges, no data): owner recovery safety of rows 89, 91 and 92 with HR rows 93 to 96 present.
// Packs in this tree only (the "as submitted" comparison was run once from git and is in the handoff). Output only when OWNER_ROLLBACK_LOG is set.
const REPO = path.resolve(import.meta.dirname, "../../..");
const NEW = (n: string) => readFileSync(path.join(REPO, "supabase/manual-sql", n), "utf8");
const LOG = process.env.OWNER_ROLLBACK_LOG; const log = (s: string) => { if (LOG) appendFileSync(LOG, s + "\n"); };
const ADMIN = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
type Row = Record<string, unknown>;
const rowsOf = (out: unknown): Row[] => ((Array.isArray(out) ? out : [out]) as { rows?: Row[] }[]).flatMap((r) => r.rows ?? []);
const M = (f: string) => path.join(REPO, "supabase/migrations", f);
const B92 = "20270126000400_microsoft_folder_lifecycle_and_file_accountability.sql";
const dbs: RlsTestDatabase[] = []; const clients: Client[] = []; afterAll(async () => { for (const x of clients) await x.end().catch(() => undefined); for (const d of dbs) await d.teardown(); });
async function fresh(extra?: (c: Client) => Promise<void>) { const db = new RlsTestDatabase(); dbs.push(db); await db.setupBefore("99999999", { supabaseDefaults: "hosted" }); const u = new URL(ADMIN); u.pathname = `/${db.dbName}`; const c = new Client({ connectionString: u.toString() }); await c.connect(); clients.push(c); if (extra) await extra(c); return { db, c }; }
const run = async (c: Client, sql: string) => { try { const r = rowsOf(await c.query(sql)); return { ok: true as const, rows: r, msg: String(r.map((x) => x.result ?? x.message ?? "").filter(Boolean).slice(0, 1)) }; } catch (e) { await c.query("rollback").catch(() => undefined); return { ok: false as const, rows: [] as Row[], msg: (e as Error).message }; } };
// catalogue + grants + data + switches fingerprint of everything the rollback packs could touch
const FP = `select
 (select md5(coalesce(string_agg(p.oid::regprocedure::text || ':' || md5(p.prosrc) || ':' || coalesce(p.proacl::text, '') || ':' || p.proowner::regrole::text, '|' order by p.oid::regprocedure::text), '')) from pg_proc p where p.pronamespace = 'public'::regnamespace) functions,
 (select md5(coalesce(string_agg(c.relname || ':' || c.relkind::text || ':' || coalesce(c.relacl::text, ''), '|' order by c.relname), '')) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S')) relations,
 (select count(*) from pg_policy) policies, (select count(*) from pg_trigger where not tgisinternal) triggers,
 (select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped) columns,
 (select count(*) from file_cloud_audit) cloud_audit, (select count(*) from file_workspaces) workspaces, (select count(*) from file_pilot_participants) participants,
 (select count(*) from file_integration_settings) fis_rows, (select count(*) from file_integration_settings where cloud_files_enabled) cloud_on, (select count(*) from file_integration_settings where microsoft_enabled) ms_on,
 (select count(*) from fm1_settings) fm1_rows, (select count(*) from fm1_settings where fm1_enabled) fm1_on, (select count(*) from fm1_settings where moves_enabled) moves_on, (select count(*) from fm2_settings) fm2_rows, (select count(*) from fm2_settings where fm2_enabled) fm2_on`;
const fp = async (c: Client) => JSON.stringify((await c.query(FP)).rows[0]);
const FP_NO_FM = FP.replace(/,\n \(select count\(\*\) from fm1_settings\).*$/s, "");
const fpNoFm = async (c: Client) => JSON.stringify((await c.query(FP_NO_FM)).rows[0]);
const prereq = async (c: Client, pack: string, src: (n: string) => string) => { const r = await run(c, src(pack)); const x = r.rows.find((y) => String(y.check_name).startsWith("prerequisites present") || String(y.check_name).startsWith("earlier migrations present")); return x ? String(x.result).slice(0, 70) : "(row not found) " + r.msg.slice(0, 80); };
const row91 = async (c: Client) => (await c.query("select (to_regprocedure('public.proj_file_plan_usable(uuid,uuid)') is not null) a, (to_regprocedure('public.proj_plan_file_choices(uuid)') is not null) b, (to_regprocedure('public.crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)') is not null) c, (to_regclass('public.file_cloud_audit') is not null) row89, (to_regclass('public.fm1_settings') is not null) row92")).rows[0];
const r0a = async (c: Client) => rowsOf(await c.query(NEW("r0a_20_verify_readonly.sql"))).filter((x) => x.kind === "check" && /^OK/i.test(String(x.result))).length;
const bad = (rows: Row[]) => rows.filter((r) => /^(FAIL|STOP|ERROR|MISMATCH|NOT OK|UNEXPECTED|INSTALL FIRST)/i.test(String(r.result ?? "")));
const HRV = ["hrb1_r93", "hrb1_r94a", "hrb1_r94b", "hrb1_r95", "hrb1_r96a", "hrb1_r96b"].map((p) => `${p}_20_verify_readonly.sql`);

describe("owner recovery safety (combined copy)", () => {
  it("1. row 91 missing while row 92 remains (the state the out-of-order pack 96 left): the Microsoft verifiers and preflights say so; a green R0A proves nothing about Microsoft", async () => {
    log("\n=== 1. row 91 missing, row 92 present");
    const { c } = await fresh();
    for (const f of ["fm1_20_verify_readonly.sql", "fm2_20_verify_readonly.sql"]) expect(await prereq(c, f, NEW)).toBe("ok");
    for (const fn of ["proj_file_plan_usable(uuid,uuid)", "proj_plan_file_choices(uuid)", "crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)"]) await c.query(`drop function public.${fn}`);
    expect(await r0a(c)).toBe(8);   // R0A cannot see this
    for (const f of ["fm1_20_verify_readonly.sql", "fm2_20_verify_readonly.sql"]) expect(await prereq(c, f, NEW)).toMatch(/^MISMATCH/);
    for (const f of ["fm1_00_preflight_readonly.sql", "fm2_00_preflight_readonly.sql"]) expect(await prereq(c, f, NEW)).toMatch(/^INSTALL FIRST/);
    // a reverted (older) body of the checklist state function with every function present is also reported
    const r = await run(c, NEW("crm_file_pilot_95_cloud_files_rollback.sql")); expect(r.ok).toBe(false); expect(r.msg).toMatch(/row 92 migration/);   // pack 95 refuses for row 92 even when row 91 is already gone
    await c.end();
  }, 600_000);

  it("2. NEW packs: out-of-order rollbacks are refused and change nothing; the NEW verifier is clean on the complete install", async () => {
    log("\n=== 2. NEW packs, out of order");
    const { c } = await fresh();
    for (const f of ["fm1_20_verify_readonly.sql", "fm2_20_verify_readonly.sql"]) expect(bad(rowsOf(await c.query(NEW(f))))).toEqual([]);
    for (const f of ["fm1_00_preflight_readonly.sql"]) log("  NEW fm1_00 on a complete install (row 92 present): " + JSON.stringify(rowsOf(await c.query(NEW(f))).slice(0, 2).map((x) => String(x.result).slice(0, 50))));
    const before = await fp(c); const beforeR0a = await r0a(c);
    const r96 = await run(c, NEW("crm_file_pilot_96_cloud_files_followup_rollback.sql")); log(`  NEW pack 96, row 92 present: ok=${r96.ok} ${r96.msg.slice(0, 200)}`); expect(r96.ok).toBe(false); expect(r96.msg).toMatch(/REFUSED: the row 92/);
    const r95 = await run(c, NEW("crm_file_pilot_95_cloud_files_rollback.sql")); log(`  NEW pack 95, rows 91 and 92 present: ok=${r95.ok} ${r95.msg.slice(0, 260)}`); expect(r95.ok).toBe(false); expect(r95.msg).toMatch(/row 92 migration|follow-up migration/);
    const after = await fp(c); log("  catalogue/grants/data/switch fingerprint identical after both refusals: " + (before === after)); expect(after).toBe(before); expect(await r0a(c)).toBe(beforeR0a);
    // partial row 92: drop one fm2_ function by hand, the refusal still holds
    await c.query("drop function public.fm2_gate_evidence_fp(uuid)").catch(() => undefined);
    const r96b = await run(c, NEW("crm_file_pilot_96_cloud_files_followup_rollback.sql")); log(`  NEW pack 96, partial row 92: ok=${r96b.ok} ${r96b.msg.slice(0, 120)}`); expect(r96b.ok).toBe(false);
    await c.end();
    // row 92 absent, row 91 present, row 89 present: pack 95 still refuses for row 91 (existing guard), then partial row 91 is also caught
    const f2 = await fresh(async (x) => { const fm1 = readFileSync(path.join(REPO, "supabase/manual-sql/fm1_90_rollback.sql"), "utf8"); await x.query(fm1); });
    log("  row 92 removed (clean, fm1_90): " + JSON.stringify(await row91(f2.c)));
    const p95 = await run(f2.c, NEW("crm_file_pilot_95_cloud_files_rollback.sql")); log(`  NEW pack 95 with row 91 present, row 92 absent: ok=${p95.ok} ${p95.msg.slice(0, 160)}`); expect(p95.ok).toBe(false); expect(p95.msg).toMatch(/follow-up migration/);
    await f2.c.query("drop function public.proj_plan_file_choices(uuid)");   // a PARTIAL row 91 (its own function removed): pack 95 must still see it
    const p95b = await run(f2.c, NEW("crm_file_pilot_95_cloud_files_rollback.sql")); log(`  NEW pack 95 with a PARTIAL row 91 (proj_file_plan_usable present): ok=${p95b.ok} ${p95b.msg.slice(0, 120)}`); expect(p95b.ok).toBe(false);
    await f2.c.query("drop function public.proj_file_plan_usable(uuid,uuid)");
    const p95c = await run(f2.c, NEW("crm_file_pilot_95_cloud_files_rollback.sql")); log(`  NEW pack 95 with only crm_cloud_observe left of row 91: ok=${p95c.ok} ${p95c.msg.slice(0, 120)}`); expect(p95c.ok).toBe(false); expect(p95c.msg).toMatch(/partly present|follow-up migration/);
    await f2.c.end();
  }, 600_000);

  it("3. documented eligible sequence on a clean unused fixture with HR present: row 92 (fm1_90), then pack 96 (row 91), then pack 95 (row 89); restore in documented order; verify both packages, switches, R0A", async () => {
    log("\n=== 3. eligible sequence and restoration");
    const { db, c } = await fresh();
    const hrFp0 = await c.query("select md5(coalesce(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || coalesce(p.proacl::text,''), '|' order by p.oid::regprocedure::text), '')) h from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'hr\\_%' or p.proname like 'leave\\_%' or p.proname like 'payroll\\_%' or p.proname like 'approval\\_%')");
    const a = await run(c, NEW("fm1_90_rollback.sql")); log(`  fm1_90 (clean): ok=${a.ok} ${a.msg.slice(0, 100)}`); expect(a.ok).toBe(true); log("  after fm1_90: " + JSON.stringify(await row91(c)));
    const b = await run(c, NEW("crm_file_pilot_96_cloud_files_followup_rollback.sql")); log(`  pack 96: ok=${b.ok} ${b.msg.slice(0, 100)}`); expect(b.ok).toBe(true); log("  after pack 96: " + JSON.stringify(await row91(c)));
    const d = await run(c, NEW("crm_file_pilot_95_cloud_files_rollback.sql")); log(`  pack 95: ok=${d.ok} ${d.msg.slice(0, 100)}`); expect(d.ok).toBe(true); log("  after pack 95: " + JSON.stringify(await row91(c)));
    expect(await r0a(c)).toBe(8); for (const f of HRV) expect(bad(rowsOf(await c.query(NEW(f)))), f).toEqual([]);
    const hrFp1 = await c.query("select md5(coalesce(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || coalesce(p.proacl::text,''), '|' order by p.oid::regprocedure::text), '')) h from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'hr\\_%' or p.proname like 'leave\\_%' or p.proname like 'payroll\\_%' or p.proname like 'approval\\_%')");
    log("  HR/R0A function bodies and grants unchanged by the Microsoft rollbacks: " + (hrFp0.rows[0].h === hrFp1.rows[0].h)); expect(hrFp1.rows[0].h).toBe(hrFp0.rows[0].h);
    log("  HR verify packs and R0A after the rollbacks: all clean, R0A 8/8");
    // restore in documented order: pack 50 classification, pack 51 (rows 89+91 atomic), pack 41 verify, row 92, verifiers
    const p50 = rowsOf(await c.query(NEW("crm_file_pilot_50_followup_identification_readonly.sql"))).map((x) => String(x.result ?? "")); log("  pack 50 after the rollbacks: " + p50.filter((x) => /^(CLEAN|REPEAT|PARTIAL|HISTORY|UNKNOWN|BLOCK|NEEDS)/.test(x)).map((x) => x.slice(0, 40)).join(" | "));
    const p51 = await run(c, NEW("crm_file_pilot_51_b_install_atomic.sql")); log(`  pack 51: ok=${p51.ok} ${p51.msg.slice(0, 100)}`); expect(p51.ok).toBe(true);
    expect(bad(rowsOf(await c.query(NEW("crm_file_pilot_41_cloud_files_verify_readonly.sql"))))).toEqual([]);
    for (const f of ["fm1_00_preflight_readonly.sql", "fm2_00_preflight_readonly.sql"]) log(`  NEW ${f} before reinstalling row 92: ${await prereq(c, f, NEW)}`);
    await db.applyMigration(B92);
    for (const f of ["fm1_20_verify_readonly.sql", "fm2_20_verify_readonly.sql", ...HRV]) expect(bad(rowsOf(await c.query(NEW(f)))), f).toEqual([]);
    expect(await r0a(c)).toBe(8);
    const sw = (await c.query("select (select count(*) from fm1_settings) fm1_rows, (select count(*) from fm1_settings where fm1_enabled) fm1_on, (select count(*) from fm1_settings where moves_enabled) moves_on, (select count(*) from fm2_settings) fm2_rows, (select count(*) from fm2_settings where fm2_enabled) fm2_on, (select count(*) from file_integration_settings) fis_rows, (select count(*) from file_integration_settings where cloud_files_enabled) cloud_on")).rows[0];
    log("  after restoration, switch counts (nothing enabled): " + JSON.stringify(sw)); expect(Number(sw.fm1_on) + Number(sw.moves_on) + Number(sw.fm2_on) + Number(sw.cloud_on)).toBe(0);
    log("  restoration verified: pack 41, fm1_20 and fm2_20, HR verify packs, R0A 8/8"); await c.end();
  }, 600_000);

  it("4. refusal after use leads to forward recovery, never forced removal; HR forward recovery with Microsoft present", async () => {
    log("\n=== 4. use, refusal, forward recovery");
    const { c } = await fresh();
    await c.query("insert into companies (id, legal_name, country_code, default_currency) values ('00000000-0000-4000-8000-0000000fb001', 'Fictional Recovery Co', 'AE', 'AED') on conflict do nothing");
    await c.query("insert into file_integration_settings (company_id, microsoft_enabled) values ('00000000-0000-4000-8000-0000000fb001', false) on conflict do nothing");
    const s = await run(c, "select fm1_settings_set('00000000-0000-4000-8000-0000000fb001'::uuid, true, false) as result"); log(`  first use (one FM1 settings row, switched ON by the owner function): ok=${s.ok} ${s.msg.slice(0, 80)}`);
    const before = await fp(c);
    const a = await run(c, NEW("fm1_90_rollback.sql")); log(`  fm1_90 after use: ok=${a.ok} ${a.msg.slice(0, 160)}`); expect(a.ok).toBe(false);
    const b = await run(c, NEW("crm_file_pilot_96_cloud_files_followup_rollback.sql")); log(`  pack 96 after use: ok=${b.ok} ${b.msg.slice(0, 100)}`); expect(b.ok).toBe(false);
    const d = await run(c, NEW("crm_file_pilot_95_cloud_files_rollback.sql")); log(`  pack 95 after use: ok=${d.ok} ${d.msg.slice(0, 100)}`); expect(d.ok).toBe(false);
    log("  nothing changed by the three refusals: " + ((await fp(c)) === before)); expect(await fp(c)).toBe(before);
    const f1 = await run(c, NEW("fm1_48_switch_off.sql")); const f2 = await run(c, NEW("fm2_48_switch_off.sql")); log(`  forward recovery fm1_48 / fm2_48: ok=${f1.ok}/${f2.ok}`); expect(f1.ok && f2.ok).toBe(true);
    const sw = (await c.query("select (select count(*) from fm1_settings) fm1_rows, (select count(*) from fm1_settings where fm1_enabled) fm1_on, (select count(*) from fm2_settings where fm2_enabled) fm2_on")).rows[0]; log("  after forward recovery (rows kept, switches off): " + JSON.stringify(sw)); expect(Number(sw.fm1_on)).toBe(0); expect(Number(sw.fm1_rows)).toBeGreaterThan(0);
    for (const f of ["fm1_20_verify_readonly.sql", "fm2_20_verify_readonly.sql"]) expect(bad(rowsOf(await c.query(NEW(f)))), f).toEqual([]);
    // HR forward recovery with Microsoft present (focused: row 93 and row 96b), then the verify packs and R0A
    for (const f of ["hrb1_r93_90_forward_recovery.sql", "hrb1_r96b_90_forward_recovery.sql"]) { const r = await run(c, NEW(f)); log(`  HR ${f}: ok=${r.ok} ${r.msg.slice(0, 120)}`); }
    for (const f of ["fm1_20_verify_readonly.sql", "fm2_20_verify_readonly.sql"]) expect(bad(rowsOf(await c.query(NEW(f)))), f).toEqual([]);
    log("  Microsoft verifiers still clean after HR forward recovery; R0A " + await r0a(c) + "/8");
    for (const f of HRV) { const rr = rowsOf(await c.query(NEW(f))).filter((x) => x.kind === "check" || x.result); log(`  HR ${f} after forward recovery: ${bad(rr).length} not-clean rows ${JSON.stringify(bad(rr).slice(0, 2).map((x) => String(x.result).slice(0, 60)))}`); }
    await c.end();
  }, 600_000);
});
