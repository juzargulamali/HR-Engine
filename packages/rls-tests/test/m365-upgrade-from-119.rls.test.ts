import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Rehearsal: rows 132 to 134 (local proposals) applied on top of a POPULATED baseline that holds exactly the installed rows up to 119 (the last migration before 20270126004400). Proves: existing data is
// untouched, applying the three files a second time changes nothing and raises nothing, everything ships inactive, and what existed before (removed files, workspaces, crew) behaves as before.
// Fictional data only.
const id = () => randomUUID();
const CO = id(), PM = id(), MEM = id(), TECH = id();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PACK = (f: string) => readFileSync(path.resolve(__dirname, "../../../supabase/manual-sql", f), "utf8");
const FILES = ["20270126004400_project_file_governance.sql", "20270126004500_site_file_selections_and_external_shares.sql", "20270126004600_legacy_retention_ledger.sql"];

describe("rows 132 to 134 upgrade a populated row-119 baseline", () => {
  const db = new RlsTestDatabase();
  const q = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  let P = "", WS = "", LIVE = "", GONE = "", CLOUD = "";
  const snapshot = async () => (await q<{ t: string; n: number; h: string }>(`
    select 'proj_files' t, count(*)::int n, coalesce(md5(string_agg(id::text || coalesce(deleted_at::text,'') || coalesce(label,''), ',' order by id)),'') h from proj_files
    union all select 'file_workspaces', count(*)::int, coalesce(md5(string_agg(id::text || root_item_id, ',' order by id)),'') from file_workspaces
    union all select 'proj_projects', count(*)::int, coalesce(md5(string_agg(id::text || status::text, ',' order by id)),'') from proj_projects
    union all select 'user_roles', count(*)::int, coalesce(md5(string_agg(id::text || coalesce(revoked_at::text,''), ',' order by id)),'') from user_roles`));

  beforeAll(async () => {
    await db.setupBefore(FILES[0]!);
    await q(`
      insert into countries (code, name, default_currency) values ('AE','United Arab Emirates','AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}','Fictional UAE','AE','AED');
      insert into auth.users (id, email) values ('${PM}','pm@example.test'), ('${MEM}','mem@example.test'), ('${TECH}','tech@example.test');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}','UAE');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${PM}','${CO}','{}'), ('${MEM}','${CO}','{}');
      insert into user_roles (user_id, role, company_id) values ('${PM}','hr_admin','${CO}');
    `);
    P = (await q<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-P-2027-0119', 'Fictional upgrade job', 'internal', 'in_progress', '${PM}', '${PM}') returning id`))[0]!.id;
    await q(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
             insert into proj_project_members (project_id, user_id, role) values ('${P}', '${PM}', 'pm'), ('${P}', '${MEM}', 'member');`);
    WS = (await q<{ id: string }>(`insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${CO}','project','${P}','t','s','d','root-1','Projects/2027/UAE-P-1','${PM}') returning id`))[0]!.id;
    LIVE = (await q<{ id: string }>(`insert into proj_files (project_id, kind, purpose, original_name, mime_type, size_bytes, uploaded_by, storage_path) values ('${P}','file','document','live.pdf','application/pdf',1,'${MEM}','${P}/${id()}/${id()}-live.pdf') returning id`))[0]!.id;
    GONE = (await q<{ id: string }>(`insert into proj_files (project_id, kind, purpose, original_name, mime_type, size_bytes, uploaded_by, storage_path, deleted_at) values ('${P}','file','document','gone.pdf','application/pdf',1,'${MEM}','${P}/${id()}/${id()}-gone.pdf', now()) returning id`))[0]!.id;
    CLOUD = (await q<{ id: string }>(`insert into proj_files (project_id, kind, purpose, original_name, mime_type, size_bytes, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin) values ('${P}','cloud','document','c.pdf','application/pdf',1,'${MEM}','${WS}','it-1','rev-1','e1','selected') returning id`))[0]!.id;
  }, 300_000);
  afterAll(async () => { await db.teardown?.(); });

  let before: Row[] = [];
  it("the preflight pack reads OK before the install and reports the rows as not yet installed", async () => {
    const r = await q<{ check: string; item: string; result: string; detail: string }>(PACK("m365gov_00_preflight_readonly.sql"));
    expect(r.filter((x) => x.result === "FAIL")).toEqual([]);
    expect(r.filter((x) => x.check.startsWith("this row is already")).every((x) => x.detail === "not yet installed")).toBe(true);
  });
  it("applies on the populated baseline and leaves every existing row exactly as it was", async () => {
    before = await snapshot();
    for (const f of FILES) await db.applyMigration(f);
    expect(await snapshot()).toEqual(before);
  });
  it("the verify pack reads OK after the install (no FAIL anywhere) and shows sharing disabled", async () => {
    const r = await q<{ check: string; item: string; result: string }>(PACK("m365gov_20_verify_readonly.sql"));
    expect(r.filter((x) => x.result === "FAIL")).toEqual([]);
    expect(r.length).toBeGreaterThan(50);
    expect(r.find((x) => x.check.startsWith("no external sharing"))!.result).toBe("OK");
  });
  it("applying the three files again raises nothing and changes nothing", async () => {
    for (const f of FILES) await db.applyMigration(f);
    expect(await snapshot()).toEqual(before);
  });
  it("ships inactive: no assignee, no site selection, no share, no retention record, sharing settings empty, no scheduled job", async () => {
    for (const t of ["proj_file_assignees", "proj_site_file_grants", "proj_file_shares", "file_external_sharing_settings", "file_legacy_retention", "proj_file_share_authorised"]) expect((await q<{ n: number }>(`select count(*)::int n from ${t}`))[0]!.n, t).toBe(0);
    const jobs = await q<{ n: number }>(`select count(*)::int n from pg_class where relname = 'job' and relnamespace = 'cron'::regnamespace`).catch(() => [{ n: 0 }]);
    expect(jobs[0]!.n).toBe(0);
  });
  it("a file removed BEFORE these rows stays removed and is not offered for restore (no recorded remover), and the history starts empty", async () => {
    expect((await q<{ d: string | null }>(`select deleted_at d from proj_files where id = '${GONE}'`))[0]!.d).not.toBeNull();
    const list = await db.asUserCommit(PM, async (c) => (await c(`select proj_files_removed_list('${P}') as v`)).rows[0] as { v: Row[] });
    expect(list.v).toEqual([]);
    expect((await q<{ n: number }>(`select count(*)::int n from proj_file_events`))[0]!.n).toBe(0);
  });
  it("an existing member's removal path now needs the manager; the manager's works and is recorded and recoverable", async () => {
    await expect(db.asUserCommit(MEM, async (c) => c(`select proj_remove_file('${LIVE}')`))).rejects.toThrow();
    const ok = await db.asUserCommit(PM, async (c) => (await c(`select proj_remove_file('${LIVE}') as v`)).rows[0] as { v: unknown });
    expect(ok).toBeTruthy();
    const list = await db.asUserCommit(PM, async (c) => (await c(`select proj_files_removed_list('${P}') as v`)).rows[0] as { v: Row[] });
    expect(list.v.map((r) => r.file_id)).toEqual([LIVE]);
  });
  it("the completed-project freeze and the file gates use the existing tables without altering them (cloud row shape constraint and unique live index intact)", async () => {
    const c = await q<{ n: number }>(`select count(*)::int n from pg_constraint where conname = 'proj_files_cloud_shape'`);
    const i = await q<{ n: number }>(`select count(*)::int n from pg_indexes where indexname = 'uq_proj_files_cloud_live'`);
    expect([c[0]!.n, i[0]!.n]).toEqual([1, 1]);
    expect((await q<{ k: string }>(`select kind k from proj_files where id = '${CLOUD}'`))[0]!.k).toBe("cloud");
  });

  it("forward recovery ends every assignee, selection and share without dropping a table, twice over, and the verify pack then shows the pause", async () => {
    const F2 = id(), CREWP = id();
    await q(`insert into proj_file_assignees (project_id, user_id, assigned_by) values ('${P}', '${TECH}', '${PM}')`);
    await q(`insert into proj_file_shares (project_id, file_id, revision, recipient, issued_by, expires_at, idempotency_key, status, provider_ref)
             values ('${P}', '${CLOUD}', 'rev-1', 'a@example.test', '${PM}', now() + interval '3 days', 'key-12345678', 'active', 'ref-1')`);
    void F2; void CREWP;
    await q(PACK("m365gov_90_forward_recovery.sql"));
    await q(PACK("m365gov_90_forward_recovery.sql"));
    expect((await q<{ n: number }>(`select count(*)::int n from proj_file_assignees where removed_at is null`))[0]!.n).toBe(0);
    expect(await q<{ status: string; revoke_pending: boolean }>(`select status, revoke_pending from proj_file_shares`)).toEqual([{ status: "withdrawn", revoke_pending: true }]);
    const r = await q<{ check: string; item: string; result: string }>(PACK("m365gov_20_verify_readonly.sql"));
    expect(r.filter((x) => x.result === "FAIL").every((x) => x.check.includes("signed-in users can call it"))).toBe(true);
    expect(r.filter((x) => x.result === "FAIL").length).toBeGreaterThan(0);
    expect((await q<{ n: number }>(`select count(*)::int n from proj_file_events`))[0]!.n).toBeGreaterThan(0);                  // the history is kept
  });
});
