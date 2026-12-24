import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// QA2 (row 92 correction), item F: the grants block works on EXACT owned signatures and refuses strangers; the guarded rollback takes its lock BEFORE it counts, keeps it to the end, drops exact signatures without
// CASCADE, refuses after first use, preserves unrelated objects, and is safe against a concurrent writer (two sessions). Disposable databases under the hosted default privileges. Fictional data.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.join(DIR, "../../..");
const SQL = (n: string) => readFileSync(path.join(REPO, "supabase/manual-sql", n), "utf8");
const MINE = "20270126000400_microsoft_folder_lifecycle_and_file_accountability.sql";
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const rowsOf = (out: unknown): Row[] => ((Array.isArray(out) ? out : [out]) as { rows?: Row[] }[]).flatMap((r) => r.rows ?? []);
const CO = randomUUID();

async function fresh(install = true) {
  const db = new RlsTestDatabase();
  await db.setupBefore(MINE, { supabaseDefaults: "hosted" });
  await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Rollback LLC', 'AE', 'AED')`);
  if (install) await db.applyMigration(MINE);
  const q = async (sql: string) => rowsOf(await db.seed(sql));
  const mine = async () => (await q(`select (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'fm1\\_%' or proname like 'fm2\\_%' or proname = 'fm_audit_frozen')) f,
      (select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and (relname like 'fm1\\_%' or relname like 'fm2\\_%')) t`))[0] as { f: number; t: number };
  const client = async () => { const c = new pg.Client({ connectionString: new URL(`/${db.dbName}`, process.env.RLS_TEST_ADMIN_URL).toString() }); await c.connect(); return c; };
  return { db, q, mine, client };
}

describe("QA2 F: exact-signature grants and the guarded rollback", () => {
  it("F1. the install refuses a stranger: an extra overload, an unexpected fm1_/fm2_ table, or a foreign dependency on a row 92 function stops the whole migration and installs nothing; removing it lets the install through", async () => {
    const x = await fresh(false);
    try {
      await x.db.seed(`create function public.fm1_flags(p integer) returns integer language sql as $$ select p $$`);
      await expect(x.db.applyMigration(MINE)).rejects.toThrow(/unexpected function.*fm1_flags/);
      expect(await x.mine()).toEqual({ f: 1, t: 0 });                                                  // only the stranger exists: the transaction rolled back
      await x.db.seed(`drop function public.fm1_flags(integer); create table public.fm2_stray (id int)`);
      await expect(x.db.applyMigration(MINE)).rejects.toThrow(/unexpected relation fm2_stray/);
      await x.db.seed(`drop table public.fm2_stray`);
      await x.db.applyMigration(MINE);
      expect((await x.mine()).t).toBe(13);
      await x.db.applyMigration(MINE);                                                                  // idempotent
      await x.db.seed(`create view public.v_foreign as select public.fm1_company_on('${CO}') as on_`);
      await expect(x.db.applyMigration(MINE)).rejects.toThrow(/another object depends on/);
      await x.db.seed(`drop view public.v_foreign`);
      await x.db.applyMigration(MINE);
      const owner = (await x.q(`select count(*)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\\_%' or p.proname like 'fm2\\_%') and p.proowner <> (select oid from pg_roles where rolname = current_user)`))[0]!.n;
      expect(owner).toBe(0);
    } finally { await x.db.teardown(); }
  });

  it("F2. rollback on a clean install removes exactly row 92, without CASCADE, and leaves an unrelated fm1_ named object alone; a foreign dependency makes it refuse and change nothing", async () => {
    const x = await fresh();
    try {
      await x.db.seed(`create function public.fm1_unrelated_helper() returns integer language sql as $$ select 1 $$; create table public.unrelated_keep (id int)`);
      await x.db.seed(`create view public.v_foreign as select public.fm1_company_on('${CO}') as on_`);
      const before = await x.mine();
      await expect(x.db.seed(SQL("fm1_90_rollback.sql"))).rejects.toThrow(/depend on/);               // no cascade: the view is NOT dropped, and nothing else was either
      expect(await x.mine()).toEqual(before);
      expect((await x.q(`select count(*)::int n from pg_views where viewname = 'v_foreign'`))[0]!.n).toBe(1);
      await x.db.seed(`drop view public.v_foreign`);
      const out = rowsOf(await x.db.seed(SQL("fm1_90_rollback.sql")));
      expect(out.at(-1)).toMatchObject({ "fm1_/fm2_ tables left (must be 0)": "0" });
      expect(await x.mine()).toEqual({ f: 1, t: 0 });                                                  // only the unrelated helper remains
      expect((await x.q(`select proname from pg_proc where proname = 'fm1_unrelated_helper'`))).toHaveLength(1);
      expect((await x.q(`select count(*)::int n from pg_class where relname = 'unrelated_keep'`))[0]!.n).toBe(1);
      expect((await x.q(`select to_regprocedure('public.file_pilot_enabled(text,uuid)') is not null as ok`))[0]!.ok).toBe(true);   // rows 82 to 91 untouched
      await x.db.seed(`drop function public.fm1_unrelated_helper()`);
      await x.db.applyMigration(MINE);                                                                  // forward again
      expect((await x.mine()).t).toBe(13);
    } finally { await x.db.teardown(); }
  });

  it("F3. rollback refuses after first use of ANY row 92 table (including the new ones) and changes nothing", async () => {
    const x = await fresh();
    try {
      const n = (await x.mine());
      await x.db.seed(`select fm1_boundary_audience_set('${CO}', 'container', '${"1".repeat(64)}', 'x')`);     // the owner's approved audience (also writes an audit row)
      await expect(x.db.seed(SQL("fm1_90_rollback.sql"))).rejects.toThrow(/REFUSED.*(fm1_boundary_audiences|fm1_audit) holds/);
      expect(await x.mine()).toEqual(n);
      await x.db.seed(`set session_replication_role = replica; delete from fm1_boundary_audiences; delete from fm1_audit; set session_replication_role = default`);   // the test removes its own rows only to probe the next table
      await x.db.seed(`insert into fm2_settings (company_id, fm2_enabled) values ('${CO}', false)`);
      await expect(x.db.seed(SQL("fm1_90_rollback.sql"))).rejects.toThrow(/REFUSED.*fm2_settings holds 1 row/);
      expect(await x.mine()).toEqual(n);
      await x.db.seed(`delete from fm2_settings`);
      await x.db.seed(SQL("fm1_90_rollback.sql"));
      expect(await x.mine()).toEqual({ f: 0, t: 0 });
    } finally { await x.db.teardown(); }
  });

  it("F4. two sessions: a writer that is already inside makes the rollback wait for it and then refuse; a writer that arrives while the rollback is open waits and then finds the tables gone", async () => {
    // (1) a writer holds an uncommitted row: the rollback's lock waits for it, counts AFTER it commits, and refuses
    const x = await fresh();
    try {
      const w = await x.client(); const r = await x.client();
      try {
        await w.query("begin"); await w.query(`insert into fm2_settings (company_id, fm2_enabled) values ('${CO}', false)`);
        const rolling = r.query(SQL("fm1_90_rollback.sql")).then(() => "done", (e: Error) => e.message);
        await new Promise((res) => setTimeout(res, 500));
        await w.query("commit");
        expect(await rolling).toMatch(/REFUSED.*fm2_settings holds 1 row/);
        await r.query("rollback");
      } finally { await w.end(); await r.end(); }
      expect((await x.mine()).t).toBe(13);
      await x.db.seed(`delete from fm2_settings`);
    } finally { await x.db.teardown(); }
    // (2) the rollback is open (lock held, drops done, not committed): a writer waits, then fails because the table is gone; nothing was inserted in between
    const y = await fresh();
    try {
      const r = await y.client(); const w = await y.client();
      try {
        await r.query(SQL("fm1_90_rollback.sql").replace(/\ncommit;\s*$/, "\n"));                      // everything except the commit
        const writing = w.query(`insert into fm2_settings (company_id, fm2_enabled) values ('${CO}', false)`).then(() => "inserted", (e: Error) => e.message);
        await new Promise((res) => setTimeout(res, 500));
        await r.query("commit");
        expect(await writing).toMatch(/does not exist/);
      } finally { await r.end(); await w.end(); }
      expect(await y.mine()).toEqual({ f: 0, t: 0 });
    } finally { await y.db.teardown(); }
  });

  it("F5. the pack headers keep their warnings: row 92 is rolled back first, forward recovery after first use; the FM2 preflight names the real shared preservation pack", () => {
    const rb = SQL("fm1_90_rollback.sql");
    expect(rb).toMatch(/rolled back FIRST/); expect(rb).toMatch(/FORWARD RECOVERY/); expect(rb).toMatch(/lock table/); expect(rb).not.toMatch(/cascade;/i);
    expect(rb.indexOf("lock table")).toBeLessThan(rb.indexOf("select count(*)"));
    const pf = SQL("fm2_00_preflight_readonly.sql");
    expect(pf).not.toMatch(/fm2_05/); expect(pf).toMatch(/fm1_05_preservation_check_readonly\.sql/);
  });
});
