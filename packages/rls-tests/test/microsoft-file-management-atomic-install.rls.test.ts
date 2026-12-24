import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { pinnedSql } from "../src/fixtures";

// Round 5c/5d (LOCAL): owner pack 51 = row 89 + row 91 installed all-or-nothing in ONE transaction on a clean database (the manual owner route). Disposable PostgreSQL only; fictional/no data.
// Proves: the generated file equals its sources (drift fails), success under the HOSTED DEFAULT privileges (all objects, effective grants equal intent for anon, authenticated and service_role),
// a forced failure leaves NO partial installation, the guard refuses a non-clean database, and no history row / Session C text is ever part of it.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.join(DIR, "../../..");
const MIG = (n: string) => readFileSync(path.join(REPO, "supabase/migrations", n), "utf8");
const SQL = (n: string) => readFileSync(path.join(REPO, "supabase/manual-sql", n), "utf8");
const MINE = "20270126000100_microsoft_file_management.sql";
const FOLLOWUP = "20270126000300_microsoft_file_management_followup.sql";
const PACK51 = SQL("crm_file_pilot_51_b_install_atomic.sql");
const P41 = SQL("crm_file_pilot_41_cloud_files_verify_readonly.sql");
const PACK50 = SQL("crm_file_pilot_50_followup_identification_readonly.sql");
const OUTFILE = path.join(REPO, ".proof-out5d/atomic-counts.txt");
const note = (s: string) => { mkdirSync(path.dirname(OUTFILE), { recursive: true }); appendFileSync(OUTFILE, s + "\n"); };
type Row = Record<string, unknown>;
const rowsOf = (out: unknown): Row[] => ((Array.isArray(out) ? out : [out]) as { rows?: Row[] }[]).flatMap((r) => r.rows ?? []);
const INTENT = [...P41.matchAll(/^\s*\('(public\.[^']+)',\s*'(?:[^']|'')*',\s*(true|false),\s*(true|false)\)/gm)].map((m) => ({ sig: m[1]!, app: m[2] === "true", server: m[3] === "true" }));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("pack 51 generated file: equals its sources, nothing else", () => {
  it("is exactly what scripts/build-b-install-atomic.mjs generates; both migrations are embedded byte for byte (row 89 sha256 unchanged); it fails when either source changes", async () => {
    const mod = (await import(pathToFileURL(path.join(REPO, "scripts/build-b-install-atomic.mjs")).href)) as { build: () => string; embeddedBodies: (t: string) => { row89: string; row91: string } };
    expect(PACK51).toBe(mod.build());
    const b = mod.embeddedBodies(PACK51);
    expect(b.row89).toBe(MIG(MINE));
    expect(b.row91).toBe(MIG(FOLLOWUP));
    expect(sha(MIG(MINE))).toBe("94b45a76c56df91b9c90d6f5d3f3f73e3ba8157b8771bad3e17c2aacbdb8b251");
    expect(PACK51).toContain(`sha256 ${sha(MIG(MINE))}`);
    expect(PACK51).toContain(`sha256 ${sha(MIG(FOLLOWUP))}`);
    expect(PACK51).toContain(`sha256 ${sha(P41)}`);
    // drift detection: a changed source byte changes the generated text (so the committed file would no longer equal the rebuild)
    expect(PACK51.replace(MIG(FOLLOWUP), MIG(FOLLOWUP) + "\n-- drift")).not.toBe(PACK51);
  });

  it("holds one transaction (begin ... commit once), never writes a history row, never contains Session C's migration, and the two migration files stay independent versions", () => {
    const code = PACK51.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
    expect((code.match(/^begin;$/gm) ?? []).length).toBe(1);
    expect((code.match(/^commit;$/gm) ?? []).length).toBe(1);
    const a = PACK50.indexOf("-- ===== BEGIN SHARED CLASSIFICATION =====\n"), b = PACK50.indexOf("\n-- ===== END SHARED CLASSIFICATION =====");
    const own = code.replace(PACK50.slice(a, b).split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n"), "");   // outside the shared (read-only) classification the file never mentions the history table
    expect(own).not.toMatch(/schema_migrations/i);
    expect(code).not.toMatch(/(insert\s+into|update|delete\s+from|alter\s+table|drop\s+table|create\s+table)\s+supabase_migrations/i);
    // Session C's names occur only inside pack 50's shared READ-ONLY classification (it must recognise C's objects to keep C's path independent); none of C's migration text, and no statement that creates them
    expect(PACK51).not.toContain(pinnedSql("c").trim().slice(0, 400));
    expect(code).not.toMatch(/create\s+(or\s+replace\s+)?function\s+(public\.)?(approval_decide_internal|decide_leave_approval|recovery_route_request)/i);
    expect(MIG(FOLLOWUP)).not.toBe(MIG(MINE));
  });

  it("Round 5d: the guard IS pack 50's shared classification (embedded unchanged, one source), it runs before row 89 and row 91, and 'committed' is never reported before the COMMIT statement", () => {
    const a = PACK50.indexOf("-- ===== BEGIN SHARED CLASSIFICATION =====\n"), b = PACK50.indexOf("\n-- ===== END SHARED CLASSIFICATION =====");
    expect(a).toBeGreaterThan(0);
    const block = PACK50.slice(a, b);
    expect(PACK51).toContain(block);
    expect(PACK51.split(block).length - 1).toBe(1);
    expect(PACK51.indexOf(block)).toBeLessThan(PACK51.indexOf("-- ===== BEGIN MIGRATION 20270126000100"));
    expect(PACK51).toMatch(/v_code is distinct from 'CLEAN' or v_base is distinct from 'absent' or v_b is distinct from 'absent'/);
    const code = PACK51.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
    expect(code.indexOf("B install: committed")).toBeGreaterThan(code.indexOf("\ncommit;"));   // the success row is a statement AFTER the commit
    expect(code.indexOf("\ncommit;\n")).toBeGreaterThan(code.indexOf("$check$;"));
    expect((code.match(/committed/g) ?? []).length).toBe(1);
  });

  it("the transaction-unsafe statements are absent from both embedded files (no concurrently, no enum add value, no own transaction control)", () => {
    for (const t of [MIG(MINE), MIG(FOLLOWUP)]) { expect(t).not.toMatch(/concurrently/i); expect(t).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im); }
  });
});

describe("pack 51 on a clean disposable database that starts from the HOSTED DEFAULT privileges", () => {
  let db: RlsTestDatabase;
  const q = async (sql: string) => rowsOf(await db.seed(sql));
  const client = async () => { const u = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres"); u.pathname = `/${db.dbName}`; const c = new Client({ connectionString: u.toString() }); await c.connect(); return c; };
  // everything the two migrations can leave behind, as counts and hashes (catalog only)
  const footprint = async () => JSON.stringify((await q(`select
      (select count(*) from pg_proc where pronamespace = 'public'::regnamespace) fns,
      (select md5(string_agg(oid::regprocedure::text || md5(prosrc) || coalesce(proacl::text, ''), ',' order by oid::regprocedure::text)) from pg_proc where pronamespace = 'public'::regnamespace) fn_md5,
      (select count(*) from pg_class where relnamespace = 'public'::regnamespace) rels,
      (select md5(string_agg(c.relname || coalesce(c.relacl::text, ''), ',' order by c.relname)) from pg_class c where c.relnamespace = 'public'::regnamespace) rel_acl_md5,
      (select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped) cols,
      (select count(*) from pg_trigger where not tgisinternal) triggers,
      (select count(*) from pg_constraint where connamespace = 'public'::regnamespace) cons,
      (select count(*) from pg_policy) policies,
      (select count(*) from pg_index i join pg_class c on c.oid = i.indrelid where c.relnamespace = 'public'::regnamespace) idx`))[0]);
  const runPack = async (text: string) => { const c = await client(); try { return await c.query(text); } finally { await c.query("rollback").catch(() => undefined); await c.end(); } };
  const fresh = async () => { if (db) await db.teardown(); db = new RlsTestDatabase(); await db.setupBefore(MINE, { supabaseDefaults: "hosted" }); };
  const mismatches = async () => {
    const out: string[] = [];
    for (const f of INTENT) {
      if (!(await q(`select to_regprocedure('${f.sig}') is not null as e`))[0]!.e) { out.push(`${f.sig} missing`); continue; }
      for (const [role, want] of [["anon", false], ["authenticated", f.app], ["service_role", f.server]] as const) {
        const got = (await q(`select has_function_privilege('${role}', '${f.sig}', 'execute') as r`))[0]!.r as boolean;
        if (got !== want) out.push(`${f.sig} ${role} want ${want} got ${got}`);
      }
    }
    return out;
  };
  afterAll(async () => { if (db) await db.teardown(); });

  it("SUCCESS: one run commits, the result row says so, every object exists, no history row is written, effective grants equal the intent for anon, authenticated and service_role, pack 41 is all ok", async () => {
    await fresh();
    expect(await code50(), "the permitted baseline: recognised pre-89 objects, no history table").toBe("CLEAN");
    expect((await q(`select to_regclass('supabase_migrations.schema_migrations') is null as none`))[0]!.none).toBe(true);
    const before = await footprint();
    const res = await runPack(PACK51) as unknown as { rows: Row[] }[];
    expect(res.flatMap((r) => r.rows ?? []).some((r) => String(r.result).startsWith("B install: committed"))).toBe(true);
    expect(await footprint()).not.toBe(before);
    for (const sig of ["crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)", "proj_file_plan_usable(uuid,uuid)", "proj_plan_file_choices(uuid)", "file_protected_verification_set(uuid,text,text,text,text,text,text)"])
      expect((await q(`select to_regprocedure('public.${sig}') is not null as e`))[0]!.e, sig).toBe(true);
    expect((await q(`select to_regclass('supabase_migrations.schema_migrations') is null as none`))[0]!.none).toBe(true);   // no history table was created or written
    expect(await mismatches()).toEqual([]);
    const v41 = (await q(P41)).filter((r) => r.check_name);
    expect(v41.filter((r) => !String(r.result).startsWith("ok")), "pack 41 rows that are not ok").toEqual([]);
    expect(v41.length).toBe(68);
    const unique = new Set(INTENT.map((f) => f.sig));
    const excluded = INTENT.filter((f) => !f.server), kept = INTENT.filter((f) => f.server);
    note(`SUCCESS (hosted defaults): pack 41 rows ${v41.length}, all ok; intent entries ${INTENT.length} covering ${unique.size} unique functions (crm_cloud_file_record twice); excluded from server access ${new Set(excluded.map((f) => f.sig)).size} (${excluded.length} entries), retaining it ${new Set(kept.map((f) => f.sig)).size} (${kept.length} entries); grant mismatches 0`);
    const sr = (await q(`select count(*)::int n from unnest(array[${[...unique].map((s) => `'${s}'`).join(",")}]) s where has_function_privilege('service_role', s, 'execute')`))[0]!.n;
    note(`effective service_role execute among the ${unique.size}: ${sr} (the ${new Set(kept.map((f) => f.sig)).size} that retain it)`);
    expect(INTENT.length).toBe(51);
    expect(unique.size).toBe(50);
    expect(excluded.length).toBe(39);
    expect(new Set(kept.map((f) => f.sig)).size).toBe(11);   // 11 unique functions retain server access (crm_cloud_file_record is listed twice)
    expect(new Set(excluded.map((f) => f.sig)).size).toBe(39);
    expect(sr).toBe(11);
  }, 240_000);

  it("a committed row 89 ALONE is not enough: under the hosted defaults service_role can run functions pack 41 lists as not server-callable (what pack 51 prevents)", async () => {
    await fresh();
    await db.applyMigration(MINE);
    const bad = (await mismatches()).filter((m) => m.includes("service_role"));
    expect(bad.length).toBeGreaterThan(0);
    note(`ROW 89 ALONE (hosted defaults): ${bad.length} service_role grant mismatches (and the row 91 functions missing); pack 51 leaves none`);
  }, 240_000);

  it("FORCED FAILURE 1 (an injected failing check at the end): the whole transaction aborts, the catalog footprint is IDENTICAL to before (zero objects, zero grant changes), nothing is committed", async () => {
    await fresh();
    const before = await footprint();
    const injected = PACK51.replace("  where result not like 'ok%';", "  where result like 'ok%';");   // every row is now a failure
    expect(injected).not.toBe(PACK51);
    await expect(runPack(injected)).rejects.toThrow(/B install ABORTED, nothing is installed/);
    expect(await footprint()).toBe(before);
    expect((await q(`select to_regprocedure('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)') is null as gone`))[0]!.gone).toBe(true);
    note("FORCED FAILURE 1: footprint identical before and after (functions, relations, columns, triggers, constraints, policies, indexes, function and relation ACL hashes)");
  }, 240_000);

  it("FORCED FAILURE 2 (a second overload of crm_file_cloud_states): refused by the shared guard before row 89 runs, footprint unchanged", async () => {
    await fresh();
    await db.seed("create function public.crm_file_cloud_states(p_x text) returns int language sql as $$ select 1 $$");
    const before = await footprint();
    await expect(runPack(PACK51)).rejects.toThrow(/STOP \(nothing was changed\): pack 50 classification is STOP_DEFINITIONS/);   // Round 5d: refused by the guard, before any statement of row 89
    expect(await footprint()).toBe(before);
    note("FORCED FAILURE 2: footprint identical before and after");
  }, 240_000);

  it("FORCED FAILURE 3 (a statement of row 91 fails after row 89 succeeded): nothing of row 89 remains either", async () => {
    await fresh();
    const before = await footprint();
    const broken = PACK51.replace("-- ===== END MIGRATION 20270126000300_microsoft_file_management_followup.sql =====", "select 1 / 0;\n-- ===== END MIGRATION 20270126000300_microsoft_file_management_followup.sql =====");
    await expect(runPack(broken)).rejects.toThrow(/division by zero/);
    expect(await footprint()).toBe(before);
    note("FORCED FAILURE 3: footprint identical before and after");
  }, 240_000);

  it("GUARD: a database that already has row 89 (or any of its objects) is refused with STOP and nothing is changed", async () => {
    await fresh();
    await db.applyMigration(MINE);
    const before = await footprint();
    await expect(runPack(PACK51)).rejects.toThrow(/STOP \(nothing was changed\): pack 50 classification is CLEAN \(row 89 base present/);
    expect(await footprint()).toBe(before);
    note("GUARD: refused on a database with row 89, footprint unchanged");
  }, 240_000);

  // ---- Round 5d: pack 51 refuses every state pack 50 does not call CLEAN, run DIRECTLY, with the pre-existing state (catalog, grants, history rows) unchanged ----
  const pack50 = async () => { const m: Record<string, string> = {}; for (const r of rowsOf(await db.seed(`${PACK50}\nrollback;`))) if (r.check_name) m[String(r.check_name)] = String(r.result); return m; };
  const code50 = async () => (await pack50())["CLASSIFICATION (the single source of ACTION and RECONCILIATION)"]!;
  const histState = async () => String(((await q(`select case when to_regclass('supabase_migrations.schema_migrations') is null then 'no table' else (xpath('//r/text()', query_to_xml('select coalesce(string_agg(version || '':'' || coalesce(name, ''''), '','' order by version), ''empty'') as r from supabase_migrations.schema_migrations', false, false, '')))[1]::text end as h`))[0]!.h));
  const histInsert = (rows: [string, string][]) => `create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text); ${rows.map(([v, n]) => `insert into supabase_migrations.schema_migrations (version, name) values ('${v}', '${n}');`).join(" ")}`;
  const REFUSALS: [string, string, string, string?][] = [
    ["A. stale history row 20270126000100:microsoft_file_management, row 89 absent (possible prior rollback)", "STOP_HISTORY_CONFLICT", histInsert([["20270126000100", "microsoft_file_management"]])],
    ["B. proj_dp_os_extras (a required predecessor) missing", "STOP_PREDECESSOR_MISSING", "drop function public.proj_dp_os_extras(uuid)"],
    ["B. proj_dp_link_file (a required predecessor) missing", "STOP_PREDECESSOR_MISSING", "drop function public.proj_dp_link_file(uuid,text,uuid,uuid,text)"],
    ["B. a restated predecessor of rows 59 to 86 missing (crm_input_still_cleared)", "STOP_PREDECESSOR_MISSING", "drop function public.crm_input_still_cleared(uuid,uuid)"],
    ["B. an unrecognised definition of a predecessor (proj_dp_link_file edited)", "STOP_DEFINITIONS", "DEF:proj_dp_link_file(uuid,text,uuid,uuid,text)"],
    ["C. a lone nullable column file_integration_settings.protected_verified_note (partial row 89)", "STOP_BASE_INCOMPLETE", "alter table file_integration_settings add column protected_verified_note text"],
    ["C. a leftover table file_cloud_audit (partial row 89)", "STOP_BASE_INCOMPLETE", "create table file_cloud_audit (id int)"],
  ];
  for (const [name, expected, setup] of REFUSALS) {
    it(`REFUSED when run directly, state unchanged: ${name}`, async () => {
      await fresh();
      if (setup.startsWith("DEF:")) {
        const sig = setup.slice(4);
        const def = String((await q(`select pg_get_functiondef(to_regprocedure('public.${sig}')) as d`))[0]!.d);
        await db.seed(def.replace(/AS \$function\$/, "AS $function$ /* edited by hand */"));
      } else await db.seed(setup);
      const before = await footprint(), hist = await histState();
      expect(await code50(), "pack 50 and pack 51 take the same decision").toBe(expected);
      await expect(runPack(PACK51)).rejects.toThrow(new RegExp(`STOP \\(nothing was changed\\): pack 50 classification is ${expected} `));
      expect(await footprint()).toBe(before);
      expect(await histState()).toBe(hist);                                            // history rows (and the absence of a table) untouched
      expect((await q(`select to_regprocedure('public.crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)') is null as gone`))[0]!.gone).toBe(true);
      note(`REFUSAL (direct run, ${name}): pack 50 = ${expected}; footprint and history identical before and after`);
    }, 240_000);
  }

  it("REFUSED when run directly: an EXISTING B base (row 89 applied) and a COMPLETE B (row 89 + row 91): the forward-review path, never this file; state unchanged", async () => {
    await fresh();
    await db.applyMigration(MINE);
    let before = await footprint();
    expect(await code50()).toBe("CLEAN");                                              // pack 50 calls it the (separate) forward path; pack 51 still refuses
    await expect(runPack(PACK51)).rejects.toThrow(/STOP \(nothing was changed\): pack 50 classification is CLEAN \(row 89 base present/);
    expect(await footprint()).toBe(before);
    await db.applyMigration(FOLLOWUP);
    before = await footprint();
    expect(String(await code50())).toMatch(/^STOP_B_COMPLETE/);
    await expect(runPack(PACK51)).rejects.toThrow(/STOP \(nothing was changed\): pack 50 classification is STOP_B_COMPLETE/);
    expect(await footprint()).toBe(before);
    note("REFUSAL (direct run): existing row 89 base, and complete B: footprint identical before and after");
  }, 240_000);

  it("PERMITTED: a readable history table with no row for 100/200/300 installs, and leaves that table's rows exactly as they were (no row written)", async () => {
    await fresh();
    await db.seed(histInsert([["20260101000000", "unrelated"]]));
    expect(await code50()).toBe("CLEAN");
    const hist = await histState();
    const res = await runPack(PACK51) as unknown as { rows: Row[] }[];
    expect(res.flatMap((r) => r.rows ?? []).some((r) => String(r.result).startsWith("B install: committed"))).toBe(true);
    expect(await histState()).toBe(hist);
    note("PERMITTED (readable history, no row for 100/200/300): installed, history rows unchanged");
  }, 240_000);

  it("GUARD: a database without rows 82 to 86 is refused (prerequisites) and nothing is changed", async () => {
    await fresh();
    await db.seed("drop table crm_file_cloud_claims cascade");
    const before = await footprint();
    await expect(runPack(PACK51)).rejects.toThrow(/STOP \(nothing was changed\): pack 50 classification is STOP_/);
    expect(await footprint()).toBe(before);
  }, 240_000);
});

describe("pack 41 on the plain test harness (blanket test grant) versus the clean targeted check", () => {
  let plain: RlsTestDatabase, clean: RlsTestDatabase;
  beforeAll(async () => {
    plain = new RlsTestDatabase(); await plain.setup();   // every migration, then the harness's BLANKET test grant (this is what produced 67 of 68)
    clean = new RlsTestDatabase(); await clean.setupBefore(MINE, { supabaseDefaults: "hosted" }); await clean.seed(PACK51);
  }, 300_000);
  afterAll(async () => { await plain.teardown(); await clean.teardown(); });
  it("the harness database gives one row that is not ok (its blanket grant of every function to service_role); the clean database installed by pack 51 gives every row ok", async () => {
    const a = rowsOf(await plain.seed(P41)).filter((r) => r.check_name), b = rowsOf(await clean.seed(P41)).filter((r) => r.check_name);
    const notOkPlain = a.filter((r) => !String(r.result).startsWith("ok"));
    note(`pack 41 rows: harness (blanket test grant) ${a.length - notOkPlain.length}/${a.length} ok, not ok: ${notOkPlain.map((r) => String(r.check_name).slice(0, 70)).join(" | ")}`);
    note(`pack 41 rows: clean database through pack 51 ${b.length}/${b.length} ok`);
    expect(b.filter((r) => !String(r.result).startsWith("ok"))).toEqual([]);
    expect(b.length).toBe(a.length);
    expect(a.length).toBe(68);
    expect(notOkPlain.length).toBe(1);                 // 67 of 68 in the harness; the row is the harness grant, not a defect of the migrations
  });
});
