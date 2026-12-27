import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Row 102 on SEEDED data: the schema is built up to (not including) row 102, fictional legacy data is seeded, THEN the migration is installed, repeated, forced to fail halfway, rolled back and reinstalled.
// Everything is observed through the application roles or the owner connection on a disposable local database. Says nothing about a hosted project or a Microsoft tenant.
const FILE = "20270126001400_microsoft_only_file_storage.sql";
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "../../..");
const migration = () => readFileSync(path.join(ROOT, "supabase/migrations", FILE), "utf8");
const pack = (f: string) => readFileSync(path.join(ROOT, "supabase/manual-sql", f), "utf8");
const id = () => randomUUID();
const CO = id(), U = id();
const sha = "a".repeat(64);

describe("row 102 on seeded data: permissions, preservation, repeat install, forced failure, recovery", () => {
  const db = new RlsTestDatabase();
  type Pool = { connect(): Promise<{ query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; release(): void }> };
  const pool = () => (db as unknown as { requirePool(): Pool }).requirePool();
  const owner = async <R = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as R[];
  const asRole = async (role: string, sql: string): Promise<{ ok: boolean; msg: string; rows: Record<string, unknown>[] }> => {
    const c = await pool().connect();
    try { await c.query("BEGIN"); await c.query(`SET LOCAL ROLE ${role}`); const r = await c.query(sql); return { ok: true, msg: "", rows: r.rows }; }
    catch (e) { return { ok: false, msg: String((e as Error).message), rows: [] }; }
    finally { await c.query("ROLLBACK"); c.release(); }
  };
  /** A row count of every ordinary table that existed before row 102 (the data the install must not touch). */
  const snapshot = async () => {
    const t = await owner<{ table_name: string }>("select table_name from information_schema.tables where table_schema in ('public','storage') and table_type = 'BASE TABLE' and table_name not like 'file\\_%' order by 1");
    const out: Record<string, number> = {};
    for (const x of t) out[x.table_name] = Number((await owner<{ n: string }>(`select count(*) n from ${x.table_name === "objects" || x.table_name === "buckets" ? "storage." : "public."}${x.table_name}`))[0]!.n);
    return out;
  };
  const installed = async () => (await owner<{ n: number }>("select count(*)::int n from pg_class where relname in ('file_private_refs','file_private_libraries','file_storage_mode')"))[0]!.n;
  const refSql = (record: string, legacy: string | null, dest: string | null) => `select file_private_ref_register('${U}'::uuid, '${CO}'::uuid, 'hr_letter', '${record}'::uuid, 'file', 'letters', 't', 's', 'drive-hr', 'root-hr', 'item-${record}', 'v1', 100::bigint, '${sha}', 'application/pdf', '0123456789abcdef0123456789abcdef.pdf', null, ${legacy ? `'${legacy}'` : "null"}, false, '${dest ?? `${CO}/e/letters`}')`;

  beforeAll(async () => {
    await db.setupBefore(FILE);
    await owner(`grant usage on schema storage to service_role; grant all on storage.objects, storage.buckets to service_role;
      insert into storage.buckets (id, name, public) values ('letters', 'letters', false), ('crm-files', 'crm-files', false) on conflict do nothing;
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Seeded LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U}', 'u@seeded.test');
      insert into storage.objects (bucket_id, name) values ('letters', '${CO}/e/letters/1766000000000-template.pdf'), ('letters', '${CO}/e/letters/1766000000001-offer.pdf'), ('crm-files', '${CO}/o/1700-brief.pdf');`);
  });
  afterAll(async () => db.teardown());

  let before: Record<string, number>;
  it("S0. before: legacy data is seeded and row 102 is NOT installed", async () => {
    expect(await installed()).toBe(0);
    before = await snapshot();
    expect(before.objects).toBe(3); expect(before.companies).toBe(1);
  });

  it("S1. FORCED FAILURE: a failing statement at the end of the install rolls the whole file back; nothing is left half-installed, and the seeded data is untouched", async () => {
    const text = migration();
    expect(text.trimEnd().endsWith("commit;")).toBe(true);
    const broken = text.trimEnd().replace(/commit;\s*$/, "select 1/0;\ncommit;");
    const c = await pool().connect();
    let failed = "";
    try { await c.query(broken); } catch (e) { failed = String((e as Error).message); }
    await c.query("ROLLBACK").catch(() => undefined); c.release();
    expect(failed).toMatch(/division by zero/);
    expect(await installed()).toBe(0);
    expect((await owner<{ n: number }>("select count(*)::int n from pg_proc where proname like 'file\\_private\\_%' or proname like 'file\\_storage\\_%' or proname in ('crm_ms_upload_check','crm_register_microsoft_file','proj_ms_upload_check','proj_register_microsoft_file')"))[0]!.n).toBe(0);
    expect((await owner<{ n: number }>("select count(*)::int n from pg_trigger where tgname like 'file\\_storage%' or tgname like 'file\\_private%'"))[0]!.n).toBe(0);
    expect(await snapshot()).toEqual(before);
    // and the old behaviour is intact: the application role can still write legacy storage
    expect((await asRole("service_role", "insert into storage.objects (bucket_id, name) values ('letters', 'still-writable')")).ok).toBe(true);
  });

  it("S2. INSTALL over the seeded data: nothing existing changes; the switch is INACTIVE; legacy reads are allowed by default", async () => {
    await db.applyMigration(FILE);
    expect(await installed()).toBe(3);
    const after = await snapshot();
    expect(after).toEqual(before);
    expect((await owner<{ m: boolean }>("select file_storage_microsoft_only() m"))[0]!.m).toBe(false);
    expect((await owner<{ m: boolean }>("select file_storage_legacy_reads_allowed() m"))[0]!.m).toBe(true);
    expect((await asRole("service_role", "insert into storage.objects (bucket_id, name) values ('letters', 'after-install')")).ok).toBe(true);
  });

  it("S3. PERMISSIONS of the new objects: by-source and legacy-read answers are for the service role only; the legacy-read setter is for the owner only, needs Microsoft-only mode and a reason, and is logged", async () => {
    for (const r of ["anon", "authenticated"]) {
      expect((await asRole(r, "select * from file_private_ref_by_source('letters/x')")).msg, r).toMatch(/permission denied/);
      expect((await asRole(r, "select file_storage_legacy_reads_allowed()")).msg, r).toMatch(/permission denied/);
    }
    expect((await asRole("service_role", "select * from file_private_ref_by_source('letters/x')")).ok).toBe(true);
    expect((await asRole("service_role", "select file_storage_legacy_reads_allowed()")).ok).toBe(true);
    for (const r of ["anon", "authenticated", "service_role"]) expect((await asRole(r, "select file_storage_set_legacy_reads(false, 'rehearsal fully migrated')")).msg, r).toMatch(/permission denied/);
    await expect(owner("select file_storage_set_legacy_reads(false, 'rehearsal fully migrated')")).rejects.toThrow(/only be switched off while Microsoft-only mode is on/);
    await owner("select file_storage_set_microsoft_only(true, 'rehearsal switch on')");
    await expect(owner("select file_storage_set_legacy_reads(false, 'short')")).rejects.toThrow(/reason/);
    await owner("select file_storage_set_legacy_reads(false, 'rehearsal fully migrated')");
    expect((await asRole("service_role", "select file_storage_legacy_reads_allowed() v")).rows[0]!.v).toBe(false);
    expect((await owner<{ reason: string }>("select reason from file_storage_mode_log order by changed_at desc limit 1"))[0]!.reason).toMatch(/legacy reads switched off: rehearsal fully migrated/);
    await owner("select file_storage_set_legacy_reads(true, 'rehearsal reopened for a re-run')");
    await owner("select file_storage_set_microsoft_only(false, 'rehearsal switch off', false)");
  });

  it("S3b. the owner approves one library per company and kind (seeded after the install)", async () => {
    await owner(`insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values ('${CO}', 'hr', 't', 's', 'drive-hr', 'root-hr'), ('${CO}', 'commercial', 't', 's', 'drive-com', 'root-com')`);
    expect((await asRole("service_role", `select drive_ref from file_private_library_get('${CO}', 'hr')`)).rows).toEqual([{ drive_ref: "drive-hr" }]);
  });

  it("S4. the source-to-record mapping: a reference registered for an OLD path (timestamp name, no id) is found by that path, only while confirmed, and carries its destination", async () => {
    const rec = id(); const src = `letters/${CO}/e/letters/1766000000000-template.pdf`;
    await owner(refSql(rec, src, `${CO}/e/letters`)).catch(async (e) => { throw new Error(`register failed: ${(e as Error).message}`); });
    const got = await asRole("service_role", `select record_id, family, destination, legacy_source from file_private_ref_by_source('${src}')`);
    expect(got.rows).toEqual([{ record_id: rec, family: "hr_letter", destination: `${CO}/e/letters`, legacy_source: src }]);
    expect((await asRole("service_role", "select * from file_private_ref_by_source('letters/other')")).rows).toEqual([]);
    await owner(`select file_private_ref_remove('${U}'::uuid, '${(await owner<{ id: string }>(`select id from file_private_refs where record_id = '${rec}'`))[0]!.id}'::uuid)`);
    expect((await asRole("service_role", `select * from file_private_ref_by_source('${src}')`)).rows).toEqual([]);   // an ended reference is not a mapping
  });

  it("S5. REPEAT INSTALL over live references: applied again, every reference, the switch and the legacy-read state are kept; the verify and privilege packs say OK", async () => {
    const rec = id(); await owner(refSql(rec, `crm-files/${CO}/o/1700-brief.pdf`, null));
    await owner("select file_storage_set_microsoft_only(true, 'rehearsal switch on')"); await owner("select file_storage_set_legacy_reads(false, 'rehearsal fully migrated')");
    const refs = (await owner<{ n: number }>("select count(*)::int n from file_private_refs"))[0]!.n;
    await db.applyMigration(FILE); await db.applyMigration(FILE);
    expect((await owner<{ n: number }>("select count(*)::int n from file_private_refs"))[0]!.n).toBe(refs);
    expect((await owner<{ m: boolean; l: boolean }>("select file_storage_microsoft_only() m, file_storage_legacy_reads_allowed() l"))[0]).toEqual({ m: true, l: false });
    for (const f of ["m365store_20_verify_readonly.sql", "m365store_25_effective_privileges_readonly.sql"]) {
      const rows = (await owner<{ kind: string; check_name: string; result: string }>(pack(f))).filter((r) => r.kind === "check");
      for (const r of rows) expect(r.result, `${f}: ${r.check_name}`).toBe("OK");
    }
  });

  it("S6. RECOVERY: the rollback pack refuses while Microsoft-only references exist; once they are gone (and the switch is off) it removes every object, the seeded legacy data is intact, and the reinstall works", async () => {
    await expect(owner(pack("m365store_90_rollback.sql"))).rejects.toThrow(/references exist/);
    expect(await installed()).toBe(3);
    // the owner's documented way back: legacy resumes only deliberately; here the test database has no real Microsoft files, so the references are cleared with the privileged connection
    await owner("select file_storage_set_microsoft_only(false, 'rehearsal switch off', true)");
    await owner("alter table file_private_refs disable trigger all; delete from file_private_refs; alter table file_private_refs enable trigger all;");
    await owner(pack("m365store_90_rollback.sql"));
    expect(await installed()).toBe(0);
    expect((await owner<{ n: number }>("select count(*)::int n from pg_proc where proname in ('file_private_ref_by_source','file_storage_legacy_reads_allowed','file_storage_set_legacy_reads','file_private_library_get','file_private_ref_register')"))[0]!.n).toBe(0);
    expect((await owner<{ n: number }>("select count(*)::int n from storage.objects where bucket_id in ('letters','crm-files') and name like '%template.pdf'"))[0]!.n).toBe(1);   // legacy objects untouched
    await db.applyMigration(FILE);
    expect(await installed()).toBe(3);
    expect((await owner<{ m: boolean; l: boolean }>("select file_storage_microsoft_only() m, file_storage_legacy_reads_allowed() l"))[0]).toEqual({ m: false, l: true });
    for (const f of ["m365store_20_verify_readonly.sql", "m365store_25_effective_privileges_readonly.sql"]) for (const r of (await owner<{ kind: string; check_name: string; result: string }>(pack(f))).filter((x) => x.kind === "check")) expect(r.result, `${f}: ${r.check_name}`).toBe("OK");
  });
});
