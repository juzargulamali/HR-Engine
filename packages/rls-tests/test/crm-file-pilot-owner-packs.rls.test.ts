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
});
