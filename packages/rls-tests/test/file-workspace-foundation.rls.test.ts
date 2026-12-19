import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// File workspace foundation (migration 20270124000500): switch off by default, identity binding, one entry per item, write-once protected copy. Fictional data. Every refusal and success below is observed as the signed-in person under the
// normal app role; a privileged connection only builds the fixtures. The case: a salesperson (sara) holds a client brief, a drawing, and a priced PO on one enquiry.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = id();
const U = { jz: id(), rf: id(), sara: id(), omar: id(), pm: id(), eng: id(), crew: id(), outsider: id() };
const M1 = "20270124000100_commercial_authority.sql";

const SHA = "a".repeat(64);
describe("File workspaces: off by default, bound by identity, write-once evidence", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  let OPP = "", P = "", TASK = "", WS = "", V1 = "", V2 = "";
  const ws = (user: string, kind: string, scope: string, drive = "drive-1", root = "root-1") => call<string>(user, `file_workspace_bind('${kind}', '${scope}', 'tenant-1', 'site-1', '${drive}', '${root}', 'Projects/2027/UAE-P-0001')`);

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Files LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@file-ws.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M1).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.rf}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.crew}', '${CO}', '{}'), ('${U.sara}', '${CO}', '{}');`);
    await db.applyMigration(M1);
    await admin(`insert into crm_commercial_authorities (company_id, user_id) values ('${CO}', '${U.jz}'), ('${CO}', '${U.rf}')`);
    for (const f of ["20270124000200_commercial_access_enforcement.sql", "20270124000300_proj_file_reference_guard.sql", "20270124000400_handover_inputs.sql", "20270124000500_file_integration_foundation.sql"]) await db.applyMigration(f);
    await admin(`select crm_apply_commercial_column_privileges()`);
    const org = (await db.asUserCommit(U.jz, async (q) => (await q(`select crm_create_organisation_profile(p_name => 'Fictional Expo Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    OPP = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, currency) values ('${CO}', 'OPP-FW-0001', 'Fictional enquiry', 'qualified', 'direct_client', '${org}', '${U.sara}', '${U.sara}', 'AED') returning id`))[0]!.id;
    P = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-P-2027-0001', 'Fictional Files Project', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
    await admin(`
      insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${P}', '${U.pm}', 'pm'), ('${P}', '${U.eng}', 'member');`);
    TASK = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P}', 'Fictional video', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
    const f = async (n: string) => (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', '${n}', '${n}.pdf', '${P}/${id()}/${id()}-${n}.pdf', 'application/pdf', 10, '${U.eng}') returning id`))[0]!.id;
    V1 = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 1, '${await f("v1")}', '${U.eng}') returning id`))[0]!.id;
  });
  afterAll(async () => db.teardown());

  it("is OFF by default: nothing can be bound or recorded and the state reads false", async () => {
    expect(await call(U.pm, `file_integration_enabled('${CO}')`)).toBe(false);
    await expect(ws(U.pm, "project", P)).rejects.toThrow(/switched off/);
    expect(await admin(`select 1 from file_workspaces`)).toHaveLength(0);
  });

  it("the switch needs the site and library to be configured, and is not writable by any staff role", async () => {
    await expect(admin(`insert into file_integration_settings (company_id, microsoft_enabled) values ('${CO}', true)`)).rejects.toThrow(/file_integration_configured/);
    await expect(db.asUserCommit(U.jz, async (q) => q(`update file_integration_settings set microsoft_enabled = true`))).rejects.toThrow(/permission denied/);
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref) values ('${CO}', true, 'tenant-1', 'site-1', 'drive-1')`);
    expect(await call(U.pm, `file_integration_enabled('${CO}')`)).toBe(true);
    expect(await call(U.outsider, `file_integration_enabled('${CO}')`)).toBe(false);
  });

  it("binding is idempotent, checked against the configured site, and never silently rebound", async () => {
    WS = await ws(U.pm, "project", P);
    expect(await ws(U.pm, "project", P)).toBe(WS);
    await expect(ws(U.pm, "project", P, "drive-1", "root-OTHER")).rejects.toThrow(/another location/);
    await expect(ws(U.pm, "project", P, "drive-FOREIGN")).rejects.toThrow(/not the configured/);
    await expect(ws(U.eng, "project", P)).rejects.toThrow(/Not allowed/);
    expect(await admin(`select 1 from file_workspaces`)).toHaveLength(1);
  });

  it("an enquiry workspace follows the commercial rule: owner and authorities only; the PM and a peer are refused", async () => {
    await expect(ws(U.pm, "enquiry", OPP)).rejects.toThrow(/Not allowed/);
    await expect(ws(U.omar, "enquiry", OPP)).rejects.toThrow(/Not allowed/);
    expect(await ws(U.sara, "enquiry", OPP, "drive-1", "root-enq")).toBeTruthy();
    expect(await call(U.rf, `file_workspace_get('enquiry', '${OPP}')`)).toMatchObject({ root_item_id: "root-enq" });
    await expect(call(U.omar, `file_workspace_get('enquiry', '${OPP}')`)).rejects.toThrow(/Not allowed/);
  });

  it("the same cloud item seen twice (Explorer sync and web) is ONE entry; a task and language stick once set", async () => {
    const rec = (user: string, name: string, lang: string | null) => call<string>(user, `file_item_ref_record('${WS}', 'item-77', 'working_file', '${TASK}', ${lang ? `'${lang}'` : "null"}, '${name}', 'etag-1', 'v3', 100, 'matched')`);
    const a = await rec(U.eng, "video-en.mp4", "en");
    const b = await rec(U.eng, "video-en (renamed).mp4", "ar");
    expect(b).toBe(a);
    const row = (await admin<{ observed_name: string; language: string }>(`select observed_name, language from file_item_refs`))[0]!;
    expect(row).toMatchObject({ observed_name: "video-en (renamed).mp4", language: "en" });
    await expect(call(U.crew, `file_item_ref_record('${WS}', 'item-78', 'working_file', null, null, 'x.mp4', null, null, 1, 'matched')`)).rejects.toThrow(/Not allowed/);
  });

  it("a protected copy binds once to the awaiting version; a retry is harmless; a different one is refused; no fallback to latest", async () => {
    expect(await call(U.pm, `proj_protected_copy_get('${V1}')`)).toBeNull();
    const rec = (item: string, ver: string, sha = SHA) => call<string>(U.eng, `proj_protected_copy_record('${V1}', '${WS}', 'work-1', 'w-v4', '${item}', '${ver}', '${sha}', 500)`);
    const a = await rec("prot-1", "p-v1");
    expect(await rec("prot-1", "p-v1")).toBe(a);
    await expect(rec("prot-2", "p-v1")).rejects.toThrow(/already has a protected copy/);
    await expect(rec("prot-1", "p-v1", "z".repeat(64))).rejects.toThrow();
    expect(await call(U.pm, `proj_protected_copy_get('${V1}')`)).toMatchObject({ protected_item_id: "prot-1", protected_version_id: "p-v1", sha256: SHA });
    await expect(call(U.outsider, `proj_protected_copy_get('${V1}')`)).rejects.toThrow(/Not allowed/);
    await expect(call(U.crew, `proj_protected_copy_record('${V1}', '${WS}', 'a', 'b', 'c', 'd', '${SHA}', 1)`)).rejects.toThrow(/Not allowed/);
  });

  it("v2 of the same task starts with no protected copy (nothing carries over) and a decided version cannot be bound", async () => {
    const f2 = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', 'v2', 'v2.pdf', '${P}/${id()}/${id()}-v2.pdf', 'application/pdf', 10, '${U.eng}') returning id`))[0]!.id;
    V2 = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 2, '${f2}', '${U.eng}') returning id`))[0]!.id;
    expect(await call(U.pm, `proj_protected_copy_get('${V2}')`)).toBeNull();
    await admin(`update proj_task_output_versions set status = 'superseded' where id = '${V2}'`);
    await expect(call(U.eng, `proj_protected_copy_record('${V2}', '${WS}', 'a', 'b', 'c', 'd', '${SHA}', 1)`)).rejects.toThrow(/already been decided/);
  });

  it("the settings, workspaces, items and copies are closed to direct reads and writes", async () => {
    for (const t of ["file_integration_settings", "file_workspaces", "file_item_refs", "proj_output_protected_copies"]) {
      await expect(db.asUser(U.jz, async (q) => q(`select * from ${t}`))).rejects.toThrow(/permission denied/);
    }
  });
});
