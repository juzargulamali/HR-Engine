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
  it("limited pilot: preflight and preservation are read-only; the migration changes no row and enrols nobody; verify says ok everywhere", async () => {
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref) values ('${CO}', false, 't', 's', 'l') on conflict do nothing`);
    const pre = await rowsOf("crm_file_pilot_30_limited_pilot_preflight_readonly.sql");
    expect(pre.find((r) => /earlier pilot migrations/.test(r.check_name!))!.result).toBe("ok");
    expect(pre.find((r) => /not installed yet/.test(r.check_name!))!.result).toMatch(/^ok/);
    const fp = JSON.stringify(await rowsOf("crm_file_pilot_32_limited_pilot_preservation_readonly.sql"));
    await db.applyMigration(LP);
    expect(JSON.stringify(await rowsOf("crm_file_pilot_32_limited_pilot_preservation_readonly.sql"))).toBe(fp);          // not one row changed
    expect(JSON.stringify(await counts())).toBe(JSON.stringify(before));
    const ver = (await rowsOf("crm_file_pilot_31_limited_pilot_verify_readonly.sql")).filter((r) => r.check_name);
    expect(ver.length).toBeGreaterThanOrEqual(8);
    for (const r of ver) expect(r.result, r.check_name).toMatch(/^ok/);
    expect(await admin(`select (select count(*) from file_pilot_participants) a, (select count(*) from file_pilot_scopes) b`)).toEqual([{ a: "0", b: "0" }]);
    expect(JSON.stringify(await rowsOf("crm_file_pilot_30_limited_pilot_preflight_readonly.sql"))).toMatch(/already installed/);
  });
  it("limited pilot: applying the migration twice changes nothing; the guarded rollback refuses while enrolments exist, then restores the earlier function bodies, keeps every evidence row, and the migration re-applies", async () => {
    const fns = async () => JSON.stringify(await admin(`select proname, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace and proname like any (array['file_pilot%', 'file_workspace_bind%', 'crm_file_orphan%']) order by 1`));
    const first = await fns(); await db.applyMigration(LP); expect(await fns()).toBe(first);
    const fp = JSON.stringify(await rowsOf("crm_file_pilot_32_limited_pilot_preservation_readonly.sql"));
    await admin(`insert into file_pilot_participants (company_id, user_id) values ('${CO}', '${U.sara}')`);
    await expect(db.seed(pack("crm_file_pilot_91_limited_pilot_rollback.sql"))).rejects.toThrow(/enrolment, audit or recovery records exist/);
    expect(await admin(`select to_regclass('public.file_pilot_participants') is not null as t`)).toEqual([{ t: true }]);       // nothing was removed by the refused run
    await admin(`delete from file_pilot_participants; alter table file_pilot_audit disable trigger file_pilot_audit_frozen; delete from file_pilot_audit; alter table file_pilot_audit enable trigger file_pilot_audit_frozen`);
    await db.seed(pack("crm_file_pilot_91_limited_pilot_rollback.sql"));
    expect(await admin(`select to_regclass('public.file_pilot_scopes') as t, to_regprocedure('public.file_pilot_enabled(text,uuid)') as f`)).toEqual([{ t: null, f: null }]);
    expect(JSON.stringify(await rowsOf("crm_file_pilot_32_limited_pilot_preservation_readonly.sql"))).toBe(fp);                  // the evidence rows are the same after the rollback
    const authSrc = (await admin<{ s: string }>(`select prosrc as s from pg_proc where proname = 'file_folder_authority'`))[0]!.s;
    expect(authSrc).toMatch(/file_integration_enabled\(v_company\)/); expect(authSrc).not.toMatch(/file_pilot/);                // the company-wide body is back
    await db.applyMigration(LP);
    expect(await fns()).toBe(first);
    for (const r of (await rowsOf("crm_file_pilot_31_limited_pilot_verify_readonly.sql")).filter((x) => x.check_name)) expect(r.result, r.check_name).toMatch(/^ok/);
  });
});
