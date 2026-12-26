import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Row 102 (20270126001400_microsoft_only_file_storage.sql). Fictional data. A privileged connection builds fixtures; every decision under test is observed through the application roles
// (anon, authenticated, service_role) against the EFFECTIVE objects: the trigger and the restrictive policies on storage.objects, the table and function privileges, the write-once references.
// This is a seeded local rehearsal. It says nothing about a hosted project or a Microsoft tenant.
const id = () => randomUUID();
const CO = id(), CO2 = id(), U = id();
const T = "tenant-1", S = "site-1";
const sha = (c: string) => c.repeat(64).slice(0, 64);
const ref = (over: Partial<Record<string, string | number | boolean | null>> = {}) => {
  const a = { actor: U, company: CO, family: "hr_employee_document", record: id(), slot: "file", purpose: "contract", tenant: T, site: S, drive: "drive-hr", root: "root-hr", item: "item-" + id(), version: "v1", size: 100, sha: sha("a"), mime: "application/pdf", opaque: "0123456789abcdef0123456789abcdef.pdf", sub: null as string | null, legacy: null as string | null, replace: false, destination: "company/employee/type" as string | null, ...over };
  const q = (v: unknown) => (v === null ? "null" : typeof v === "number" || typeof v === "boolean" ? String(v) : `'${String(v)}'`);
  return { a, sql: `select file_private_ref_register(${q(a.actor)}::uuid, ${q(a.company)}::uuid, ${q(a.family)}, ${q(a.record)}::uuid, ${q(a.slot)}, ${q(a.purpose)}, ${q(a.tenant)}, ${q(a.site)}, ${q(a.drive)}, ${q(a.root)}, ${q(a.item)}, ${q(a.version)}, ${q(a.size)}::bigint, ${q(a.sha)}, ${q(a.mime)}, ${q(a.opaque)}, ${q(a.sub)}, ${q(a.legacy)}, ${q(a.replace)}, ${q(a.destination)}) as id` };
};

describe("Microsoft-only file storage: durable references, approved libraries and the Supabase Storage write ban", () => {
  const db = new RlsTestDatabase();
  const asRole = async (role: string, sql: string, user: string | null = null): Promise<{ ok: boolean; msg: string; rows: Record<string, unknown>[] }> => {
    const c = await (db as unknown as { requirePool(): { connect(): Promise<{ query(s: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; release(): void }> } }).requirePool().connect();
    try {
      await c.query("BEGIN");
      await c.query(`SET LOCAL ROLE ${role}`);
      if (user) await c.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
      const r = await c.query(sql);
      return { ok: true, msg: "", rows: r.rows };
    } catch (e) { return { ok: false, msg: String((e as Error).message), rows: [] }; }
    finally { await c.query("ROLLBACK"); c.release(); }
  };
  const owner = async <R = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as R[];
  const ins = (name: string) => `insert into storage.objects (bucket_id, name) values ('crm-files', '${name}')`;

  beforeAll(async () => {
    await db.setup();
    await db.applyMigration("20270126001400_microsoft_only_file_storage.sql");   // the blanket test grant undoes the migration's revokes: apply it again (also proves it is idempotent)
    await owner(`grant usage on schema storage to service_role; grant all on storage.objects, storage.buckets to service_role;
      insert into storage.buckets (id, name, public) values ('crm-files', 'crm-files', false), ('employee-documents', 'employee-documents', false) on conflict do nothing;
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Store LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U}', 'u@store.test');
      insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values ('${CO}', 'hr', '${T}', '${S}', 'drive-hr', 'root-hr'), ('${CO}', 'commercial', '${T}', '${S}', 'drive-com', 'root-com'), ('${CO}', 'shared', '${T}', '${S}', 'drive-shared', 'root-shared');`);
  });
  afterAll(async () => db.teardown());

  describe("the switch", () => {
    it("W1. is INACTIVE by default and the answer is readable by the server", async () => {
      expect((await owner<{ m: boolean }>("select file_storage_microsoft_only() as m"))[0]!.m).toBe(false);
      expect((await asRole("service_role", "select file_storage_microsoft_only() as m")).rows[0]!.m).toBe(false);
    });
    it("W2. while off, application roles can still write legacy storage (existing installations are unchanged)", async () => {
      expect((await asRole("service_role", ins("w2-a"))).ok).toBe(true);
    });
    it("W3. only the owner can flip it: no application role may call the setter, and a reason is required", async () => {
      for (const r of ["anon", "authenticated", "service_role"]) expect((await asRole(r, "select file_storage_set_microsoft_only(true, 'rehearsal switch on')")).msg).toMatch(/permission denied/);
      expect((await owner("select 1")).length).toBe(1);
      await expect(owner("select file_storage_set_microsoft_only(true, 'short')")).rejects.toThrow(/reason/);
    });
    it("W4. a missing mode row is a refusal, never 'legacy'", async () => {
      const r = await asRole("postgres", "delete from file_storage_mode; select file_storage_microsoft_only()");
      expect(r.ok).toBe(false); // a multi-statement simple query raises from the second statement
      expect(r.msg).toMatch(/could not be read/);
    });
    it("W5. ON: every application-role write to storage is refused (insert, update), by the trigger and the policy; deletes by signed-in roles too; owner SQL is not blocked", async () => {
      await owner("insert into storage.objects (bucket_id, name) values ('crm-files', 'w5-existing')");
      await owner("select file_storage_set_microsoft_only(true, 'rehearsal: simulate cutover')");
      expect((await asRole("service_role", ins("w5-new"))).msg).toMatch(/Supabase Storage no longer accepts writes/);
      expect((await asRole("service_role", "update storage.objects set metadata = '{\"x\":1}' where name = 'w5-existing'")).msg).toMatch(/no longer accepts writes/);
      expect((await asRole("authenticated", ins("w5-auth"), U)).ok).toBe(false);
      await asRole("authenticated", "delete from storage.objects where name = 'w5-existing'", U);   // no delete policy matches: nothing is removed (checked below)
      expect((await owner<{ n: number }>("select count(*)::int n from storage.objects where name = 'w5-existing'"))[0]!.n).toBe(1);
      await owner(ins("w5-owner"));                                   // the owner (retirement, recovery) is never blocked
    });
    it("W5b. the Storage API's own role may not create a NEW object either (an old signed upload address stops working), but can still update bookkeeping so reads keep working", async () => {
      await owner("do $$ begin if not exists (select 1 from pg_roles where rolname = 'supabase_storage_admin') then create role supabase_storage_admin nologin bypassrls; end if; end $$; alter role supabase_storage_admin bypassrls; grant usage on schema storage to supabase_storage_admin; grant all on storage.objects to supabase_storage_admin;");
      expect((await asRole("supabase_storage_admin", ins("w5b-new"))).msg).toMatch(/no longer accepts writes/);
      expect((await asRole("supabase_storage_admin", "update storage.objects set metadata = '{\"seen\":1}' where name = 'w5-existing'")).ok).toBe(true);
    });
    it("W6. the log records the change and the reason", async () => {
      const l = await owner<{ microsoft_only: boolean; reason: string }>("select microsoft_only, reason from file_storage_mode_log order by id");
      expect(l.map((x) => x.microsoft_only)).toEqual([true]);
      expect(l[0]!.reason).toMatch(/simulate cutover/);
    });
    it("W7. the log and the mode table are unreadable to signed-in roles", async () => {
      for (const t of ["file_storage_mode", "file_storage_mode_log", "file_private_libraries", "file_private_refs"]) {
        expect((await asRole("authenticated", `select 1 from ${t}`, U)).msg).toMatch(/permission denied/);
        expect((await asRole("anon", `select 1 from ${t}`)).msg).toMatch(/permission denied/);
      }
    });
  });

  describe("approved libraries and references", () => {
    it("R1. a reference in a library the owner did not approve is refused (wrong drive, wrong site, wrong group, other company)", async () => {
      for (const o of [{ drive: "drive-x" }, { site: "site-x" }, { root: "root-x" }, { company: CO2 }, { drive: "drive-com" }]) {
        const r = await asRole("service_role", ref(o).sql);
        expect(r.msg, JSON.stringify(o)).toMatch(/not the one the owner approved/);
      }
    });
    it("R1b. the approved destination is read per COMPANY and group by the service role only: another company, a retired row and a wrong group give nothing", async () => {
      const got = await asRole("service_role", `select drive_ref, root_item_id from file_private_library_get('${CO}', 'hr')`);
      expect(got.rows).toEqual([{ drive_ref: "drive-hr", root_item_id: "root-hr" }]);
      expect((await asRole("service_role", `select * from file_private_library_get('${CO2}', 'hr')`)).rows).toEqual([]);
      expect((await asRole("service_role", `select * from file_private_library_get('${CO}', 'nonsense')`)).rows).toEqual([]);
      expect((await asRole("authenticated", `select * from file_private_library_get('${CO}', 'hr')`, U)).ok).toBe(false);
      expect((await asRole("anon", `select * from file_private_library_get('${CO}', 'hr')`)).ok).toBe(false);
    });
    it("R2. HR and commercial files cannot share one library (one drive serves one access group)", async () => {
      await expect(owner(`insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values ('${CO2}', 'hr', '${T}', '${S}', 'drive-hr', 'r')`)).rejects.toThrow(/duplicate key/);
    });
    it("R2b. (Package 6) a DIFFERING site label cannot let another company or access group reuse an active drive: one active library per tenant and drive", async () => {
      await expect(owner(`insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values ('${CO2}', 'hr', '${T}', 'another-site-label', 'drive-hr', 'r')`)).rejects.toThrow(/duplicate key/);
      await expect(owner(`insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values ('${CO}', 'shared', '${T}', 'yet-another-label', 'drive-hr', 'r')`)).rejects.toThrow(/duplicate key/);
    });
    it("R2c. (Package 6) a reference without its exact business destination is never recorded (a null destination cannot grant access later)", async () => {
      await expect(owner(ref({ destination: null }).sql)).rejects.toThrow(/destination/);
      await expect(owner(ref({ destination: "  " }).sql)).rejects.toThrow(/destination/);
    });
    it("R3. a good reference is recorded once; a lost reply (same submission key) returns the SAME row; a different file under that key is refused", async () => {
      const a = ref({ sub: "sub-1" });
      const first = await owner<{ id: string }>(a.sql); const again = await owner<{ id: string }>(a.sql);
      expect(again[0]!.id).toBe(first[0]!.id);
      await expect(owner(ref({ ...a.a, sub: "sub-1", item: "item-other" }).sql)).rejects.toThrow(/different file/);
      expect((await owner<{ n: number }>(`select count(*)::int n from file_private_refs where record_id = '${a.a.record}'`))[0]!.n).toBe(1);
    });
    it("R3b. (QA1) an attempt whose reference was REMOVED or SUPERSEDED can never be returned as a successful retry", async () => {
      const a = ref({ sub: "sub-removed" }); const first = await owner<{ id: string }>(a.sql);
      await owner(`select file_private_ref_remove('${U}', '${first[0]!.id}')`);
      await expect(owner(a.sql)).rejects.toThrow(/replaced or removed/);
      const b = ref({ sub: "sub-old" }); await owner(b.sql);
      await owner(ref({ ...b.a, sub: "sub-new", item: "item-new", sha: sha("d"), replace: true }).sql);                  // the record's file is replaced: the old attempt is superseded
      await expect(owner(b.sql)).rejects.toThrow(/replaced or removed/);
      expect((await owner<{ n: number }>(`select count(*)::int n from file_private_refs where record_id = '${b.a.record}' and state = 'confirmed'`))[0]!.n).toBe(1);
    });
    it("R4. one current file per record and slot; replacement or renewal supersedes and keeps the old revision", async () => {
      const a = ref(); await owner(a.sql);
      await expect(owner(ref({ ...a.a, item: "item-2" }).sql)).rejects.toThrow(/already has a file/);
      await owner(ref({ ...a.a, item: "item-2", version: "v2", replace: true }).sql);
      const rows = await owner<{ state: string; version_id: string }>(`select state, version_id from file_private_refs where record_id = '${a.a.record}' order by created_at`);
      expect(rows.map((r) => r.state).sort()).toEqual(["confirmed", "superseded"]);
      expect((await owner<{ n: number }>(`select count(*)::int n from file_private_ref_current('hr_employee_document', '${a.a.record}')`))[0]!.n).toBe(1);
    });
    it("R5. content-defining columns are write-once and a row is never deleted, even by the owner; only the state moves, forward", async () => {
      const a = ref(); const id1 = (await owner<{ id: string }>(a.sql))[0]!.id;
      await expect(owner(`update file_private_refs set version_id = 'v9' where id = '${id1}'`)).rejects.toThrow(/for good/);
      await expect(owner(`update file_private_refs set sha256 = '${sha("b")}' where id = '${id1}'`)).rejects.toThrow(/for good/);
      await expect(owner(`delete from file_private_refs where id = '${id1}'`)).rejects.toThrow(/never deleted/);
      await owner(`select file_private_ref_remove('${U}', '${id1}')`);
      await expect(owner(`update file_private_refs set state = 'confirmed' where id = '${id1}'`)).rejects.toThrow(/no longer current/);
    });
    it("R6. the migration source is recorded once: the same source and content is idempotent, a different item for the same source is refused", async () => {
      const a = ref({ legacy: "employee-documents/x/y/z.pdf", family: "hr_identity_document" });
      const one = await owner<{ id: string }>(a.sql); const two = await owner<{ id: string }>(a.sql);
      expect(two[0]!.id).toBe(one[0]!.id);
      await expect(owner(ref({ ...a.a, legacy: "employee-documents/x/y/z.pdf", item: "item-new", sha: sha("c") }).sql)).rejects.toThrow(/different item/);
    });
    it("R6b. (QA1) a source mapping is replayed only when EVERYTHING agrees: another record, purpose, destination, family, revision or a no-longer-current reference is refused", async () => {
      const src = "employee-documents/q/r/s.pdf"; const a = ref({ legacy: src, family: "hr_identity_document", purpose: "identity-documents", destination: "co/emp/passport" });
      const one = await owner<{ id: string }>(a.sql);
      expect((await owner<{ id: string }>(a.sql))[0]!.id).toBe(one[0]!.id);                                               // exact replay
      for (const over of [{ record: id() }, { purpose: "letter" }, { destination: "co/other/passport" }, { family: "hr_letter" }, { version: "v2" }, { slot: "other" }]) {
        await expect(owner(ref({ ...a.a, ...over }).sql), JSON.stringify(over)).rejects.toThrow(/different item, place or purpose/);
      }
      await owner(`select file_private_ref_remove('${U}', '${one[0]!.id}')`);
      await expect(owner(a.sql)).rejects.toThrow(/no longer current|different item/);                                      // an ended reference is not a successful replay
    });
    it("R7. effective privileges: only the service role may execute the register, read and remove functions; nobody signed in can touch the tables", async () => {
      for (const r of ["anon", "authenticated"]) {
        expect((await asRole(r, ref().sql)).msg).toMatch(/permission denied/);
        expect((await asRole(r, "select * from file_private_ref_current('hr_receipt', gen_random_uuid())")).msg).toMatch(/permission denied/);
        expect((await asRole(r, `select file_private_ref_remove('${U}', gen_random_uuid())`)).msg).toMatch(/permission denied/);
      }
      expect((await asRole("service_role", ref().sql)).ok).toBe(true);
    });
    it("R8. turning the mode OFF after Microsoft-only files exist is refused unless the owner says so, and that is logged", async () => {
      await expect(owner("select file_storage_set_microsoft_only(false, 'rehearsal: try to resume')")).rejects.toThrow(/resume Supabase Storage writes/);
      expect((await owner<{ m: boolean }>("select file_storage_microsoft_only() m"))[0]!.m).toBe(true);
      await owner("select file_storage_set_microsoft_only(false, 'rehearsal: deliberate resume', true)");
      const l = await owner<{ resumed_legacy_after_writes: boolean }>("select resumed_legacy_after_writes from file_storage_mode_log order by id desc limit 1");
      expect(l[0]!.resumed_legacy_after_writes).toBe(true);
    });
  });
  describe("owner packs", () => {
    const PACKS = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/manual-sql");
    const pack = (f: string) => readFileSync(path.join(PACKS, f), "utf8");
    it("K1. verify and effective-privilege packs: every check row says OK on the installed schema", async () => {
      for (const f of ["m365store_20_verify_readonly.sql", "m365store_25_effective_privileges_readonly.sql"]) {
        const rows = (await owner<{ kind: string; check_name: string; result: string }>(pack(f))).filter((r) => r.kind === "check");
        expect(rows.length).toBeGreaterThan(3);
        for (const r of rows) expect(r.result, `${f}: ${r.check_name}`).toBe("OK");
      }
    });
    it("K2. the preservation pack runs and changes nothing; the preflight reports ALREADY INSTALLED, not an error", async () => {
      const a = await owner(pack("m365store_05_preservation_check_readonly.sql")); const b = await owner(pack("m365store_05_preservation_check_readonly.sql"));
      expect(b).toEqual(a);
      const pre = await owner<{ check_name: string; result: string }>(pack("m365store_00_preflight_readonly.sql"));
      expect(pre.find((r) => r.check_name.startsWith("not installed yet"))!.result).toMatch(/ALREADY INSTALLED/);
    });
    it("K3. the rollback REFUSES once Microsoft-only references exist (recovery is forward), and the schema is intact afterwards", async () => {
      await expect(owner(pack("m365store_90_rollback.sql"))).rejects.toThrow(/references exist/);
      expect((await owner<{ n: number }>("select count(*)::int n from file_private_refs"))[0]!.n).toBeGreaterThan(0);
    });
    it("K4. the migration is idempotent: applying it again over live data keeps every reference and the switch", async () => {
      const before = (await owner<{ n: number }>("select count(*)::int n from file_private_refs"))[0]!.n;
      await db.applyMigration("20270126001400_microsoft_only_file_storage.sql");
      expect((await owner<{ n: number }>("select count(*)::int n from file_private_refs"))[0]!.n).toBe(before);
      expect((await owner<{ n: number }>("select count(*)::int n from file_storage_mode"))[0]!.n).toBe(1);
    });
  });
});
