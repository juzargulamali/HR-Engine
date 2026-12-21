import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Rehearsal of the owner packs in supabase/manual-sql on a POPULATED disposable database, in owner order:
// membership check (read-only) -> migrations 300/400/500 -> verify (read-only) -> preservation -> guarded rollback -> re-apply. Fictional data, no names in any output.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const MIG = path.join(DIR, "../../../supabase/migrations");
const pack = (n: string) => readFileSync(path.join(DIR, "../../../supabase/manual-sql", n), "utf8");
const id = () => randomUUID();
const CO = id();
const U = { jz: id(), sara: id(), omar: id(), deleg: id(), gone: id() };
const PILOT = ["20270124000300_proj_file_reference_guard.sql", "20270124000400_handover_inputs.sql", "20270124000500_file_integration_foundation.sql", "20270124000600_enquiry_file_requests.sql"];

describe("File pilot owner packs rehearsal", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const counts = async () => (await admin<Record<string, string>>(`select (select count(*) from crm_opportunities) o, (select count(*) from crm_files) f, (select count(*) from crm_proposals) p, (select count(*) from proj_files) pf`))[0]!;
  let before: Record<string, string> = {};

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Packs LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@packs.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < PILOT[0]!).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}'), ('${U.deleg}', '${CO}', '{assign_owner}')`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities, revoked_at) values ('${U.gone}', '${CO}', '{}', now())`);
    const org = (await db.asUserCommit(U.jz, async (q) => (await q(`select crm_create_organisation_profile(p_name => 'Fictional Packs Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    const o = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) values ('${CO}', 'OPP-PK-0001', 'Fictional', 'qualified', 'other', '${org}', '${U.sara}', '${U.sara}', 5000, 'AED') returning id`))[0]!.id;
    await admin(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${o}', '${CO}', 'file', 'f', 'f.pdf', '${CO}/${o}/${id()}-f.pdf', 'application/pdf', 10, 'other', '${U.sara}')`);
    before = await counts();
  });
  afterAll(async () => db.teardown());

  it("the membership check is read-only, runs on a populated database, and exposes counts and patterns but no names, e-mails or ids", async () => {
    const out = await db.seed(pack("crm_shared_sales_00_membership_readonly.sql"));
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/@packs\.test|jz|sara|omar/);
    expect(JSON.stringify(await counts())).toBe(JSON.stringify(before));
    const rows = (Array.isArray(out) ? out : [out]).flatMap((r) => (r as { rows?: Record<string, unknown>[] }).rows ?? []);
    expect(Array.isArray(out) ? out.length : 1).toBe(1);                                       // ONE result set
    const g = rows.filter((r) => r.kind === "grants");
    expect(g.map((r) => `${r.pattern}:${r.grant_holders}`).sort()).toEqual(["delegate:1", "founder:1", "salesperson:2"]);
    const d = g.find((r) => r.pattern === "delegate")!;
    expect(String(d.owner_decision)).toMatch(/support-only/);                                  // the smallest decision is named for the ambiguous grant
    const tot = rows.find((r) => r.kind === "total")!;
    expect(Number(tot.grant_holders)).toBe(4);
    expect(String(tot.owner_decision)).toMatch(/1\./);                                         // the revoked grant reads nothing
  });

  it("the migrations apply to the populated database without touching a row; verify says ok everywhere; the read check still returns the same patterns", async () => {
    // rows 80 and 81 (Leave automation, PR #133) are already installed before these four rows, as on main
    expect((await admin<{ a: string | null; b: string | null }>(`select to_regclass('public.leave_automation_operators') a, to_regprocedure('public.lbc_readiness_compute()') b`))[0]).toEqual({ a: "leave_automation_operators", b: "lbc_readiness_compute()" });
    for (const f of PILOT) await db.applyMigration(f);
    expect(JSON.stringify(await counts())).toBe(JSON.stringify(before));
    const v = (await db.seed(pack("crm_file_pilot_20_verify_readonly.sql")) as unknown as { rows: { check_name?: string; result?: string }[] }[]);
    const results = (Array.isArray(v) ? v : [v]).flatMap((r) => r.rows ?? []).filter((r) => r.check_name);
    expect(results.length).toBeGreaterThanOrEqual(8);
    for (const r of results) expect(r.result, r.check_name).toMatch(/^ok/);
  });

  it("the rollback refuses while pilot records exist, then removes only the pilot objects when none do, and the migrations re-apply", async () => {
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref) values ('${CO}', false, 't', 's', 'l')`);
    await admin(`insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${CO}', 'enquiry', '${id()}', 't', 's', 'l', 'r', 'k', '${U.jz}')`);
    await expect(db.seed(pack("crm_file_pilot_90_rollback.sql"))).rejects.toThrow(/Pilot records exist/);
    await admin(`delete from file_workspaces`);
    await db.seed(pack("crm_file_pilot_90_rollback.sql"));
    expect(await admin(`select to_regclass('public.crm_handover_inputs') as t`)).toEqual([{ t: null }]);
    expect(JSON.stringify(await counts())).toBe(JSON.stringify(before));
    for (const f of PILOT) await db.applyMigration(f);
    expect(await admin(`select to_regclass('public.crm_handover_inputs') is not null as t`)).toEqual([{ t: true }]);
  });

  it("applying the migrations a second time changes nothing (idempotent), and verify still says ok everywhere", async () => {
    const snap = async () => JSON.stringify(await admin(`select (select count(*) from pg_proc where proname like 'crm_file_request%') as fns, (select count(*) from pg_indexes where tablename = 'crm_file_requests') as idx, (select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_name = 'crm_file_requests') as cols`));
    const first = await snap();
    for (const f of PILOT) await db.applyMigration(f);
    expect(await snap()).toBe(first);
    const v = (await db.seed(pack("crm_file_pilot_20_verify_readonly.sql")) as unknown as { rows: { check_name?: string; result?: string }[] }[]);
    for (const r of (Array.isArray(v) ? v : [v]).flatMap((x) => x.rows ?? []).filter((x) => x.check_name)) expect(r.result, r.check_name).toMatch(/^ok/);
  });

  // ------------------------------------------------------------------------------------------------ migration 20270124000700 (limited pilot): its own preflight, verify, preservation and rollback
  const LP = "20270124000700_microsoft_limited_pilot.sql";
  const rowsOf = async (file: string) => { const v = (await db.seed(pack(file)) as unknown as { rows: Record<string, string>[] }[]); return (Array.isArray(v) ? v : [v]).flatMap((r) => r.rows ?? []); };
  // A populated baseline BEFORE migration 0700: a project workspace, a protected submission and a verified protected copy (direct inserts; fictional).
  let BASE = "";
  const fp32 = async () => JSON.stringify(await rowsOf("crm_file_pilot_32_limited_pilot_preservation_readonly.sql"));
  const ver31 = async () => (await rowsOf("crm_file_pilot_31_limited_pilot_verify_readonly.sql")).filter((r) => r.check_name);
  const fns = async () => JSON.stringify(await admin(`select proname, pg_get_function_identity_arguments(oid) a, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'file_pilot%' or proname like 'file_workspace%' or proname like 'crm_file_orphan%' or proname like 'proj_protected_copy%' or proname like 'file_integration%' or proname like 'file_item_refs%') order by 1, 2`));
  const evidenceRows = async () => JSON.stringify(await admin(`select (select count(*) from file_workspaces) w, (select count(*) from proj_output_pilot_submissions) s, (select count(*) from proj_output_protected_copies where state = 'verified') c`));
  const SRC = "c".repeat(64);
  const seedBaseline = async () => {
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref) values ('${CO}', false, 't', 's', 'l') on conflict do nothing`);
    await admin(`insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing`);
    const P = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-P-2027-0099', 'Fictional Packs Project', 'internal', 'in_progress', '${U.sara}', '${U.sara}') returning id`))[0]!.id;
    const T = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P}', 'Fictional video', '${U.omar}', '${U.sara}') returning id`))[0]!.id;
    const F = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', 'v', 'v.pdf', '${P}/${id()}/${id()}-v.pdf', 'application/pdf', 10, '${U.omar}') returning id`))[0]!.id;
    const V = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${T}', 1, '${F}', '${U.omar}') returning id`))[0]!.id;
    BASE = (await admin<{ id: string }>(`insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${CO}', 'project', '${P}', 't', 's', 'l', 'baseline-root', 'k-base', '${U.sara}') returning id`))[0]!.id;
    await admin(`insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by, source_sha256, source_item_id, source_version_id, language) values ('${V}', '${BASE}', '${U.omar}', '${SRC}', 'work-1', 'w-v1', 'en')`);
    await admin(`insert into proj_output_protected_copies (version_id, workspace_id, source_item_id, source_version_id, protected_item_id, protected_version_id, sha256, size_bytes, state, recorded_by) values ('${V}', '${BASE}', 'work-1', 'w-v1', 'prot-1', 'p-v1', '${SRC}', 10, 'verified', '${U.omar}')`);
  };
  it("limited pilot: on a populated database (workspace, protected submission, verified copy) the preflight and preservation packs are read-only, the migration changes no row and enrols nobody, and verify says ok everywhere", async () => {
    await seedBaseline();
    const baseCounts = JSON.stringify(await counts());
    const pre = await rowsOf("crm_file_pilot_30_limited_pilot_preflight_readonly.sql");
    expect(pre.find((r) => /earlier pilot migrations/.test(r.check_name!))!.result).toBe("ok");
    expect(pre.find((r) => /not installed yet/.test(r.check_name!))!.result).toMatch(/^ok/);
    const fp = await fp32(); expect(await fp32()).toBe(fp);                                                                   // the baseline pack is repeatable and read-only
    expect(fp).toMatch(/proj_output_protected_copies/);
    const ev = await evidenceRows(); expect(JSON.parse(ev)[0]).toEqual({ w: "1", s: "1", c: "1" });                           // not an empty fixture
    await db.applyMigration(LP);
    expect(await fp32()).toBe(fp);                                                                                           // not one row or evidence column changed
    expect(await evidenceRows()).toBe(ev);
    expect(JSON.stringify(await counts())).toBe(baseCounts);
    const ver = await ver31();
    expect(ver.length).toBeGreaterThanOrEqual(25);
    for (const r of ver) expect(r.result, r.check_name).toMatch(/^ok/);
    expect(await admin(`select (select count(*) from file_pilot_participants) a, (select count(*) from file_pilot_scopes) b`)).toEqual([{ a: "0", b: "0" }]);
    expect(JSON.stringify(await rowsOf("crm_file_pilot_30_limited_pilot_preflight_readonly.sql"))).toMatch(/already installed/);
  });
  it("limited pilot: verify DETECTS a missing function, a wrong body and an over-broad privilege", async () => {
    const bad = async (sql: string, restore: string, name: RegExp) => {
      await admin(sql);
      try { const r = (await ver31()).filter((x) => !/^ok/.test(x.result!)); expect(r.map((x) => x.check_name).join("|"), sql).toMatch(name); } finally { await admin(restore); }
    };
    await bad(`revoke execute on function proj_protected_copy_get(uuid) from authenticated`, `grant execute on function proj_protected_copy_get(uuid) to authenticated`, /proj_protected_copy_get/);
    await bad(`grant execute on function file_workspace_bind(uuid, text, uuid, text, text, text, text, text) to authenticated`, `revoke execute on function file_workspace_bind(uuid, text, uuid, text, text, text, text, text) from authenticated`, /file_workspace_bind/);
    await bad(`alter table file_integration_settings drop column working_root_ref`, `alter table file_integration_settings add column working_root_ref text`, /settings|working_root/i);
    await bad(`drop function crm_file_orphan_removed(uuid, uuid, text)`, `select 1`, /crm_file_orphan_removed/);
    await db.applyMigration(LP);                                                                                             // put everything back
    for (const r of await ver31()) expect(r.result, r.check_name).toMatch(/^ok/);
  });
  it("limited pilot: applying twice changes nothing; the guarded rollback refuses (switch on, enrolments, audit or recovery history, recorded roots) and preserves the audit; once cleared it restores the earlier bodies and every evidence row is unchanged; re-apply gives the same functions", async () => {
    const f1 = await fns(); await db.applyMigration(LP); expect(await fns()).toBe(f1);
    const fp = await fp32(); const ev = await evidenceRows();
    const refuse = async (setup: string, undo: string, re: RegExp) => { await admin(setup); await expect(db.seed(pack("crm_file_pilot_91_limited_pilot_rollback.sql"))).rejects.toThrow(re); expect(await admin(`select to_regclass('public.file_pilot_scopes') is not null as t`)).toEqual([{ t: true }]); await admin(undo); };
    await refuse(`update file_integration_settings set working_root_ref = 'W', protected_root_ref = 'P', microsoft_enabled = false`, `update file_integration_settings set working_root_ref = null, protected_root_ref = null`, /roots are recorded/);
    await refuse(`update file_integration_settings set tenant_ref='t', site_ref='s', library_ref='l', working_root_ref='W', protected_root_ref='P'; update file_integration_settings set microsoft_enabled = true`, `update file_integration_settings set microsoft_enabled = false, working_root_ref = null, protected_root_ref = null`, /switch is ON/);
    await admin(`insert into file_pilot_participants (company_id, user_id) values ('${CO}', '${U.sara}')`);
    await expect(db.seed(pack("crm_file_pilot_91_limited_pilot_rollback.sql"))).rejects.toThrow(/enrolment, audit or recovery records exist/);
    expect(Number((await admin<{ n: string }>(`select count(*) n from file_pilot_audit`))[0]!.n)).toBeGreaterThan(0);          // the enrolment was audited and the refused rollback kept it
    await admin(`delete from file_pilot_participants`);
    await expect(db.seed(pack("crm_file_pilot_91_limited_pilot_rollback.sql"))).rejects.toThrow(/enrolment, audit or recovery records exist/);   // the history alone also blocks it
    expect(Number((await admin<{ n: string }>(`select count(*) n from file_pilot_audit`))[0]!.n)).toBeGreaterThan(0);
    await admin(`alter table file_pilot_audit disable trigger file_pilot_audit_frozen; delete from file_pilot_audit; alter table file_pilot_audit enable trigger file_pilot_audit_frozen`);   // test-only: the owner clears history after exporting it
    await db.seed(pack("crm_file_pilot_91_limited_pilot_rollback.sql"));
    expect(await admin(`select to_regclass('public.file_pilot_scopes') as t, to_regprocedure('public.file_pilot_enabled(text,uuid)') as f, (select count(*) from information_schema.columns where table_name = 'file_integration_settings' and column_name = 'working_root_ref') as c`)).toEqual([{ t: null, f: null, c: "0" }]);
    expect(await fp32()).toBe(fp);                                                                                           // evidence rows identical after the rollback
    expect(await evidenceRows()).toBe(ev);
    const authSrc = (await admin<{ s: string }>(`select prosrc as s from pg_proc where proname = 'file_folder_authority'`))[0]!.s;
    expect(authSrc).toMatch(/file_integration_enabled\(v_company\)/); expect(authSrc).not.toMatch(/file_pilot/);
    await db.applyMigration(LP);
    expect(await fns()).toBe(f1);
    expect(await fp32()).toBe(fp);
    for (const r of await ver31()) expect(r.result, r.check_name).toMatch(/^ok/);
  });
});
