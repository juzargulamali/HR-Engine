import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// File workspace foundation (migration 20270124000500): switch off by default, identity binding, one entry per item, server-attested, write-once protected copy that gates approval. Fictional data. Every refusal and success below is observed as the signed-in person under the
// normal app role; a privileged connection only builds the fixtures. The case: a salesperson (sara) holds a client brief, a drawing, and a priced PO on one enquiry.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = id();
const U = { jz: id(), rf: id(), sara: id(), omar: id(), pm: id(), eng: id(), crew: id(), outsider: id() };
const M3 = "20270124000300_proj_file_reference_guard.sql";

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
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M3).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.rf}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.crew}', '${CO}', '{}'), ('${U.sara}', '${CO}', '{}');`);
    for (const f of [M3, "20270124000400_handover_inputs.sql", "20270124000500_file_integration_foundation.sql"]) await db.applyMigration(f);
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

  it("an enquiry workspace: every Sales member of the company READS it; only the owner or a founder manages it; the PM is refused", async () => {
    await expect(ws(U.pm, "enquiry", OPP)).rejects.toThrow(/Not allowed/);
    await expect(ws(U.omar, "enquiry", OPP)).rejects.toThrow(/Not allowed/);                 // a peer reads, but binding is an action
    expect(await ws(U.sara, "enquiry", OPP, "drive-1", "root-enq")).toBeTruthy();
    expect(await call(U.rf, `file_workspace_get('enquiry', '${OPP}')`)).toMatchObject({ root_item_id: "root-enq" });
    expect(await call(U.omar, `file_workspace_get('enquiry', '${OPP}')`)).toMatchObject({ root_item_id: "root-enq" });
    await expect(call(U.pm, `file_workspace_get('enquiry', '${OPP}')`)).rejects.toThrow(/Not allowed/);
    await expect(call(U.omar, `file_item_ref_record('${WS}', 'x', 'enquiry_file', null, null, 'x.pdf', null, null, 1, 'matched')`)).rejects.toThrow(/Not allowed/);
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

  const begin = (v: string, actor: string) => admin(`select proj_pilot_submission_begin('${v}', '${WS}', '${actor}')`);
  const attest = (v: string, item: string, ver: string, sha = SHA) => admin<{ id: string }>(`select proj_protected_copy_attest('${v}', 'work-1', 'w-v4', '${item}', '${ver}', '${sha}', 500) as id`).then((r) => r[0]!.id);

  it("ordinary clients cannot begin or attest evidence: only the trusted server path can", async () => {
    await expect(call(U.eng, `proj_pilot_submission_begin('${V1}', '${WS}', '${U.eng}')`)).rejects.toThrow(/permission denied/);
    await expect(call(U.pm, `proj_protected_copy_attest('${V1}', 'a', 'b', 'c', 'd', '${SHA}', 1)`)).rejects.toThrow(/permission denied/);
    await expect(call(U.pm, `proj_protected_copy_mark('${V1}', 'withdrawn')`)).rejects.toThrow(/permission denied/);
    await expect(db.asUserCommit(U.eng, async (q) => q(`insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by) values ('${V1}', '${WS}', '${U.eng}')`))).rejects.toThrow(/permission denied/);
  });

  it("a pilot submission cannot be begun for someone else's task; evidence is pending, then verified, bound once; no fallback to latest", async () => {
    await expect(begin(V1, U.crew)).rejects.toThrow(/Not allowed/);
    expect(await call(U.pm, `proj_pilot_evidence_state('${V1}')`)).toBe("none");
    await begin(V1, U.eng);
    expect(await call(U.pm, `proj_pilot_evidence_state('${V1}')`)).toBe("pending");
    expect(await call(U.pm, `proj_protected_copy_get('${V1}')`)).toBeNull();
    const a = await attest(V1, "prot-1", "p-v1");
    expect(await attest(V1, "prot-1", "p-v1")).toBe(a);                                        // harmless retry
    await expect(attest(V1, "prot-2", "p-v1")).rejects.toThrow(/already has a protected copy/);
    await expect(attest(V1, "prot-1", "p-v1", "z".repeat(64))).rejects.toThrow();
    expect(await call(U.pm, `proj_pilot_evidence_state('${V1}')`)).toBe("verified");
    expect(await call(U.pm, `proj_protected_copy_get('${V1}')`)).toMatchObject({ protected_item_id: "prot-1", protected_version_id: "p-v1", sha256: SHA, state: "verified" });
    await expect(call(U.outsider, `proj_protected_copy_get('${V1}')`)).rejects.toThrow(/Not allowed/);
  });

  it("approval is blocked while evidence is missing, changed or withdrawn, and allowed once verified; non-pilot versions are untouched", async () => {
    const f2 = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', 'v2', 'v2.pdf', '${P}/${id()}/${id()}-v2.pdf', 'application/pdf', 10, '${U.eng}') returning id`))[0]!.id;
    V2 = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 2, '${f2}', '${U.eng}') returning id`))[0]!.id;
    expect(await call(U.pm, `proj_protected_copy_get('${V2}')`)).toBeNull();                      // nothing carries over from v1
    const approve = (v: string) => admin(`update proj_task_output_versions set status = 'approved', decided_by = '${U.pm}', decided_at = now(), approved_by = '${U.pm}', approved_at = now() where id = '${v}'`);
    await begin(V2, U.eng);
    await expect(approve(V2)).rejects.toThrow(/not verified \(pending\)/);                    // missing
    await attest(V2, "prot-9", "p-v9");
    await admin(`select proj_protected_copy_mark('${V2}', 'changed')`);
    await expect(approve(V2)).rejects.toThrow(/not verified \(changed\)/);
    expect(await call(U.pm, `proj_pilot_evidence_state('${V2}')`)).toBe("changed");
    await admin(`select proj_protected_copy_mark('${V1}', 'withdrawn')`);
    await expect(approve(V1)).rejects.toThrow(/not verified \(withdrawn\)/);
    await admin(`update proj_output_protected_copies set state = 'verified' where version_id = '${V1}'`);   // restored only by an operator in this fixture
    await approve(V1);
    expect(await admin(`select 1 from proj_task_output_versions where id = '${V1}' and status = 'approved'`)).toHaveLength(1);
    const plain = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 3, '${f2}', '${U.eng}') returning id`))[0]!.id;
    await approve(plain);                                                                       // not a pilot submission: existing path unchanged
  });

  it("the settings, workspaces, items and copies are closed to direct reads and writes", async () => {
    for (const t of ["file_integration_settings", "file_workspaces", "file_item_refs", "proj_output_protected_copies", "proj_output_pilot_submissions"]) {
      await expect(db.asUser(U.jz, async (q) => q(`select * from ${t}`))).rejects.toThrow(/permission denied/);
    }
  });
});
