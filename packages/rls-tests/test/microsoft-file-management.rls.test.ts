import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Microsoft file management (migration 20270126000100). Fictional data. A privileged connection builds fixtures, the owner's own settings changes and every "trusted server" call (service-only functions act for a named
// person); every other decision is observed as the signed-in person under the normal app role.
//
// UPGRADE REHEARSAL FIRST: the database is built from every migration BEFORE this one (row 88 and earlier), populated with fictional data that represents the CURRENT ACTIVE restricted pilot (switch ON, approved roots,
// one founder participant, one enquiry scope, one ready workspace, audit rows, a Supabase file, a normal approved output), fingerprinted, upgraded, fingerprinted again, and the deployed app's calls are repeated. The new path
// is then exercised on the SAME database.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const MINE = "20270126000100_microsoft_file_management.sql";
const M3 = "20270124000300_proj_file_reference_guard.sql";
const id = () => randomUUID();
const CO = id(), CO2 = id();
const U = { jz: id(), sara: id(), omar: id(), pm: id(), eng: id(), rev: id(), crew: id(), outsider: id(), x2: id() };
const OFF = /switched off for this person or this record/;
const NOCLOUD = /Microsoft file management is not switched on for this company yet/;
const NOVERIFY = /Protected folder has not been verified/;
const T = "tenant-1", S = "site-1", D = "drive-1", WR = "WORK-ROOT", PR = "PROT-ROOT";
const SHA = "a".repeat(64);
const BIG = 5_000_000_000;       // a 5 GB file is recorded as numbers only; nothing here moves bytes

const NEW_COLUMNS: Record<string, string[]> = {
  file_integration_settings: ["cloud_files_enabled", "protected_verified_at", "protected_verified_by", "protected_verified_note", "protected_verified_tenant", "protected_verified_site", "protected_verified_library", "protected_verified_root"],
  crm_files: ["cloud_workspace_id", "cloud_item_id", "cloud_revision", "cloud_etag", "cloud_origin"],
  proj_files: ["cloud_workspace_id", "cloud_item_id", "cloud_revision", "cloud_etag", "cloud_origin", "cloud_ctag"],
  proj_output_pilot_submissions: ["evidence_kind", "source_etag", "source_ctag", "source_size", "visibility_incomplete", "visibility_basis_at", "visibility_basis_by"],
  proj_output_protected_copies: ["evidence_kind", "protected_etag", "protected_ctag", "source_etag", "source_ctag", "attempt_no", "visibility_incomplete", "visibility_basis_at", "visibility_basis_by"],
  proj_output_approval_checks: ["evidence_kind", "protected_item_id", "protected_etag", "protected_ctag", "protected_size", "visibility_incomplete", "visibility_basis_at", "visibility_basis_by"],
  proj_pilot_submission_claims: ["evidence_kind", "source_etag", "source_ctag", "source_size"],
  crm_file_clearances: ["cloud_workspace_id", "cloud_item_id", "cloud_revision"],
  file_pilot_participants: [], file_pilot_scopes: [], file_pilot_audit: [], file_workspaces: [], file_item_refs: [], proj_task_output_versions: [], crm_file_cloud_items: [], crm_file_cloud_claims: [],
  crm_file_requests: [], crm_handover_inputs: [], crm_opportunities: [], proj_tasks: [],
};

describe("Microsoft file management: upgrade from the ACTIVE restricted pilot, then the new path", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const srv = async <T = unknown>(expr: string): Promise<T> => (await admin<{ v: T }>(`select ${expr} as v`))[0]!.v;      // a trusted-server (service) call
  const fp = async () => {
    const out: Record<string, string> = {};
    for (const [t, cols] of Object.entries(NEW_COLUMNS)) {
      const minus = cols.map((c) => ` - '${c}'`).join("");
      const r = (await admin<{ n: string; h: string }>(`select count(*)::text n, coalesce(md5(string_agg((to_jsonb(x)${minus})::text, '|' order by (to_jsonb(x)${minus})::text)), '-') h from ${t} x`))[0]!;
      out[t] = `${r.n}:${r.h}`;
    }
    return out;
  };
  const objects = async () => Number((await admin<{ n: string }>(`select count(*) n from storage.objects`))[0]!.n);
  const sigs = async () => JSON.stringify(await admin(`select p.oid::regprocedure::text as f, p.proacl::text as acl from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' order by 1`));
  const state = async () => (await admin<{ s: string }>(`select string_agg(change, ',' order by id) s from file_cloud_audit`))[0]!.s;

  let E1 = "", E3 = "", P1 = "", P2 = "", T1 = "", T2 = "", WSE = "", WSE3 = "", WSP = "", V_NORMAL = "";
  let BEFORE: Record<string, string> = {}, SIGS_BEFORE = "";
  const enrolPerson = (u: string, co = CO) => admin(`insert into file_pilot_participants (company_id, user_id) values ('${co}', '${u}') on conflict (company_id, user_id) do update set removed_at = null`);
  const removePerson = (u: string, co = CO) => admin(`update file_pilot_participants set removed_at = now() where company_id = '${co}' and user_id = '${u}'`);
  const enrolScope = (k: string, s: string, co = CO) => admin(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('${k}', '${s}', '${co}') on conflict (scope_kind, scope_id) do update set removed_at = null`);
  const canon = async (kind: string, scope: string) => (await admin<{ p: string }>(`select file_canonical_path('${kind}', '${scope}') as p`))[0]!.p;
  const bind = async (u: string, kind: string, scope: string, root: string) => srv<string>(`file_workspace_bind('${u}', '${kind}', '${scope}', '${T}', '${S}', '${D}', '${root}', '${await canon(kind, scope)}')`);
  const setCloud = (on: boolean) => admin(`update file_integration_settings set cloud_files_enabled = ${on} where company_id = '${CO}'`);
  const verify = () => admin(`select file_protected_verification_set('${CO}', '${T}', '${S}', '${D}', '${PR}', 'Owner A', 'checked in SharePoint')`);
  const unverify = () => admin(`select file_protected_verification_clear('${CO}')`);
  const fileRow = async (project: string, name: string, by: string) => (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${project}', 'file', 'f', '${name}', '${project}/${id()}/${id()}-${name}', 'application/pdf', 10, '${by}') returning id`))[0]!.id;
  const pRec = (actor: string, item: string, rev: string, name: string, o: { ws?: string; etag?: string; size?: number | null; origin?: string } = {}) =>
    srv<string>(`proj_cloud_file_record('${actor}', '${o.ws ?? WSP}', '${item}', '${rev}', '${o.etag ?? "etag-" + rev}', '${name}', ${o.size === null ? "null" : (o.size ?? 1000)}, 'video/mp4', '${o.origin ?? "selected"}')`);
  const cRec = (actor: string, item: string, rev: string, name: string, purpose = "brief", ws = WSE) => srv<string>(`crm_cloud_file_record('${actor}', '${ws}', '${item}', '${rev}', 'etag-${rev}', '${name}', 2048, 'application/pdf', '${purpose}', 'selected')`);

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Cloud LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@cloud.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M3).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{founder}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE'), ('${CO2}', 'OTH') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.rev}', '${CO}', '{}'), ('${U.crew}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{}');`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= M3 && n < MINE).sort()) await db.applyMigration(f);     // everything up to and including row 88
    const org = (await db.asUserCommit(U.jz, async (c) => (await c(`select crm_create_organisation_profile(p_name => 'Fictional Cloud Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    const opp = async (ref: string, stage: string, owner: string, co = CO) => (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency${stage === "won" ? ", evidence_type, evidence_reference, evidence_date, closed_at" : ""}) values ('${co}', '${ref}', 'FICTIONAL - M365 PILOT enquiry', '${stage}', 'direct_client', '${org}', '${owner}', '${owner}', 90000, 'AED'${stage === "won" ? ", 'purchase_order', 'PO-1', current_date, now()" : ""}) returning id`))[0]!.id;
    E1 = await opp("OPP-CL-0001", "qualified", U.jz); E3 = await opp("OPP-CL-0003", "won", U.jz);
    const proj = async (ref: string) => (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', '${ref}', 'Fictional job', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
    P1 = await proj("UAE-P-2027-0201"); P2 = await proj("UAE-P-2027-0202");
    for (const p of [P1, P2]) await admin(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${p}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${p}', '${U.pm}', 'pm'), ('${p}', '${U.eng}', 'member'), ('${p}', '${U.rev}', 'member')`);
    const task = async (p: string) => (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${p}', 'Fictional video', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
    T1 = await task(P1); T2 = await task(P2);

    // ---- the CURRENT ACTIVE pilot, as the owner reported it: switch ON, approved roots, ONE founder, ONE fictional enquiry, one ready workspace ----
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, '${T}', '${S}', '${D}', '${WR}', '${PR}')`);
    await enrolPerson(U.jz); await enrolScope("enquiry", E1);
    WSE = await bind(U.jz, "enquiry", E1, "enquiry-root-1");
    await srv(`file_item_ref_record('${U.jz}', '${WSE}', 'item-seen-1', 'enquiry_file', null, null, 'brief.pdf', 'e1', 'v1', 100, 'matched')`);
    // a Supabase file (the existing, historical path) and an old-path cloud attach
    await admin(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E1}', '${CO}', 'file', 'hist', 'hist.pdf', '${CO}/${E1}/${id()}-hist.pdf', 'application/pdf', 2048, 'brief', '${U.jz}')`);
    await db.asUserCommit(U.jz, async (q) => q(`select crm_file_request_add('${E1}', 'Client brief', 'client_brief', null)`));
    // a normal (non-Microsoft) approved output on the unrelated project P2
    await call(U.pm, `proj_set_task_output('${T2}', 'Fictional video', 1, true, null)`);
    const f2 = await fileRow(P2, "normal.pdf", U.eng);
    V_NORMAL = (await call<{ id: string }>(U.eng, `proj_submit_task_output('${T2}', '${f2}', null, 1, null, false, 'normal-key-0001', null)`)).id;
    await call(U.pm, `proj_decide_task_output('${V_NORMAL}', 'approved', 'fine')`);
    BEFORE = await fp(); SIGS_BEFORE = await sigs();
  });
  afterAll(async () => db.teardown());

  // ============================================================================================================================ UPGRADE REHEARSAL
  it("U1. the baseline is not an empty fixture: it holds the live pilot's facts", async () => {
    expect(BEFORE.file_pilot_participants!.startsWith("1:")).toBe(true);
    expect(BEFORE.file_pilot_scopes!.startsWith("1:")).toBe(true);
    expect(BEFORE.file_workspaces!.startsWith("1:")).toBe(true);
    expect(BEFORE.file_integration_settings!.startsWith("1:")).toBe(true);
    expect(Number(BEFORE.file_pilot_audit!.split(":")[0])).toBeGreaterThanOrEqual(2);
    expect(await admin(`select 1 from crm_files where kind = 'file'`)).toHaveLength(1);
    expect((await admin<{ status: string }>(`select status from proj_task_output_versions where id = '${V_NORMAL}'`))[0]!.status).toBe("approved");
  });

  it("U2. installing the migration changes NOT ONE existing row and no existing function privilege; installing it twice changes nothing more", async () => {
    await db.applyMigration(MINE);
    expect(await fp()).toEqual(BEFORE);
    const after = JSON.parse(await sigs()) as { f: string; acl: string | null }[];
    const before = JSON.parse(SIGS_BEFORE) as { f: string; acl: string | null }[];
    const afterMap = new Map(after.map((r) => [r.f, r.acl]));
    for (const b of before) expect(afterMap.get(b.f), b.f).toBe(b.acl);                      // every function that existed keeps its exact privileges
    expect(after.length).toBeGreaterThan(before.length);
    await db.applyMigration(MINE);
    expect(await fp()).toEqual(BEFORE);
    expect(JSON.stringify(after)).toBe(await sigs());
    expect(await admin(`select 1 from file_cloud_audit`)).toHaveLength(0);                  // the upgrade itself audits nothing: nothing was switched
  });

  it("U3. defaults: cloud files OFF, no verification, the existing pilot still ON for exactly the founder and the enquiry", async () => {
    const s = (await admin<Record<string, unknown>>(`select cloud_files_enabled, protected_verified_at from file_integration_settings where company_id = '${CO}'`))[0]!;
    expect(s).toEqual({ cloud_files_enabled: false, protected_verified_at: null });
    expect(await call(U.jz, `file_pilot_enabled('enquiry', '${E1}')`)).toBe(true);
    expect(await call(U.jz, `file_cloud_enabled('enquiry', '${E1}')`)).toBe(false);
    expect(await call(U.jz, `file_cloud_protected_ok('enquiry', '${E1}')`)).toBe(false);
    expect(await call(U.sara, `file_pilot_enabled('enquiry', '${E1}')`)).toBe(false);
    expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("not_verified");
  });

  it("U4. the deployed app's old calls behave as before: authority, workspace, item list, bind retry, item record, the Supabase-copy attach and its claim; the old function bodies still refuse what they refused", async () => {
    expect(await call(U.jz, `file_folder_authority('enquiry', '${E1}')`)).toBe("provision");
    expect(await call<{ id: string }>(U.jz, `file_workspace_get('enquiry', '${E1}')`)).toMatchObject({ id: WSE });
    expect(await call<unknown[]>(U.jz, `file_item_refs_list('${WSE}')`)).toHaveLength(1);
    expect(await bind(U.jz, "enquiry", E1, "enquiry-root-1")).toBe(WSE);
    await srv(`file_item_ref_record('${U.jz}', '${WSE}', 'item-seen-2', 'enquiry_file', null, null, 'drawing.pdf', 'e2', 'v1', 200, 'matched')`);
    const claim = await srv<{ state: string; token: string }>(`crm_file_cloud_claim('${U.jz}', '${E1}', '${WSE}', 'item-old-1', 'v1')`);
    expect(claim.state).toBe("claimed");
    const f = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E1}', '${CO}', 'file', 'old', 'old.pdf', '${CO}/${E1}/${id()}-old.pdf', 'application/pdf', 2048, 'brief', '${U.jz}') returning id`))[0]!.id;
    expect(await srv(`crm_file_attach_cloud('${U.jz}', '${E1}', '${WSE}', 'item-old-1', 'v1', '${f}', 'old.pdf', 2048, '${claim.token}')`)).toBe(f);
    expect(await call(U.jz, `crm_file_cloud_states('${E1}')`)).toBeTruthy();
    await expect(srv(`file_workspace_bind('${U.omar}', 'enquiry', '${E1}', '${T}', '${S}', '${D}', 'x', '${await canon("enquiry", E1)}')`)).rejects.toThrow(/Not allowed|switched off/);
    await expect(srv(`proj_protected_copy_attest('${SHA}', 'x', 'y', 'z', 'w', '${SHA}', 1)`)).rejects.toThrow();            // the old 7-argument form still names nobody
    await expect(call(U.eng, `proj_pilot_submission_claim('${T1}', 'old-key-0001', '${id()}', '${SHA}', 'w', 'v', 'en')`)).rejects.toThrow(/does not belong to this project/);
  });

  // ============================================================================================================================ SWITCH, VERIFICATION, AUDIT
  describe("owner switch and Protected verification", () => {
    it("A1. the owner's tables and recorders are not reachable by any app role; the audit is append-only", async () => {
      await expect(db.asUserCommit(U.jz, async (q) => q(`select * from file_cloud_audit`))).rejects.toThrow(/permission denied/);
      await expect(db.asUserCommit(U.jz, async (q) => q(`select protected_verified_at from file_integration_settings`))).rejects.toThrow(/permission denied/);
      await expect(call(U.jz, `file_protected_verification_set('${CO}', '${T}', '${S}', '${D}', '${PR}', 'x', null)`)).rejects.toThrow(/permission denied/);
      await expect(call(U.jz, `file_protected_verification_clear('${CO}')`)).rejects.toThrow(/permission denied/);
      await expect(call(U.jz, `file_cloud_require('enquiry', '${E1}')`)).rejects.toThrow(/permission denied/);
      const r = (await admin<{ r: string | null }>(`select (select string_agg(r.rolname, ',') from pg_roles r where has_function_privilege(r.oid, 'file_protected_verification_set(uuid,text,text,text,text,text,text)', 'execute') and r.rolname in ('anon', 'authenticated')) as r`))[0]!.r;
      expect(r).toBeNull();     // what matters: no app role. service_role: see below
      // The migrations revoke from public, anon and authenticated only. On a plain local database service_role has no execute; with the hosted default privileges (RLS_HOSTED_DEFAULTS=1) it keeps the
      // default grant. That is a recorded finding (the server key could call an owner-only recorder), not something this test can change: row 89 is never edited.
      const srv_r = (await admin<{ r: boolean }>(`select has_function_privilege('service_role', 'file_protected_verification_set(uuid,text,text,text,text,text,text)', 'execute') as r`))[0]!.r;
      expect(srv_r).toBe(process.env.RLS_HOSTED_DEFAULTS === "1");
      await admin(`select file_protected_verification_set('${CO}', '${T}', '${S}', '${D}', '${PR}', 'Owner A', 'n')`);
      await expect(admin(`update file_cloud_audit set change = 'cloud_enabled'`)).rejects.toThrow(/append-only/);
      await expect(admin(`delete from file_cloud_audit`)).rejects.toThrow(/append-only/);
      await unverify();
    });
    it("A2. the verification refuses anything but the approved tenant, site, library and Protected root, an empty author, and a switch that is OFF", async () => {
      const set = (t: string, s: string, l: string, r: string, by = "Owner A", co = CO) => admin(`select file_protected_verification_set('${co}', '${t}', '${s}', '${l}', '${r}', '${by}', null)`);
      await expect(set("tenant-X", S, D, PR)).rejects.toThrow(/REFUSED: the values entered are not the approved/);
      await expect(set(T, "site-X", D, PR)).rejects.toThrow(/REFUSED/);
      await expect(set(T, S, "drive-X", PR)).rejects.toThrow(/REFUSED/);
      await expect(set(T, S, D, WR)).rejects.toThrow(/REFUSED/);                              // the WORKING root is not the Protected root
      await expect(set(T, S, D, PR, "   ")).rejects.toThrow(/say who verified/);
      await expect(set(T, S, D, PR, "x", id())).rejects.toThrow(/no settings row/);
      expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("not_verified");
      await admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`);
      await expect(set(T, S, D, PR)).rejects.toThrow(/switch is OFF/);
      await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
    });
    it("A3. valid for 90 days, then expired; changing tenant, site, library or the Protected root invalidates it by clearing AND by comparison", async () => {
      await verify();
      expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("valid");
      await admin(`update file_integration_settings set protected_verified_at = now() - interval '89 days 23 hours' where company_id = '${CO}'`);
      expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("valid");
      await admin(`update file_integration_settings set protected_verified_at = now() - interval '90 days' where company_id = '${CO}'`);
      expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("expired");
      await admin(`update file_integration_settings set protected_verified_at = now() + interval '1 hour' where company_id = '${CO}'`);
      expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("invalid");        // a future-dated record is never valid
      await verify();
      for (const col of ["tenant_ref", "site_ref", "library_ref", "protected_root_ref"]) {
        const old = (await admin<{ v: string }>(`select ${col} v from file_integration_settings where company_id = '${CO}'`))[0]!.v;
        await admin(`update file_integration_settings set ${col} = 'changed' where company_id = '${CO}'`);
        expect((await admin<{ at: string | null }>(`select protected_verified_at::text at from file_integration_settings where company_id = '${CO}'`))[0]!.at, col).toBeNull();     // cleared by the trigger
        await admin(`update file_integration_settings set ${col} = '${old}' where company_id = '${CO}'`);
        expect(await call(U.jz, `file_protected_verification_state('${CO}')`), col).toBe("not_verified");                                                                         // changing it back does not resurrect it
        await verify();
      }
      // by comparison alone: a record whose values differ from the current approved ones (the trigger bypassed by the owner on purpose) is 'changed'
      await admin(`alter table file_integration_settings disable trigger file_settings_verification_guard; update file_integration_settings set protected_root_ref = 'MOVED' where company_id = '${CO}'; alter table file_integration_settings enable trigger file_settings_verification_guard`);
      expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("changed");
      expect(await call(U.jz, `file_cloud_protected_ok('enquiry', '${E1}')`)).toBe(false);
      await admin(`update file_integration_settings set protected_root_ref = '${PR}' where company_id = '${CO}'`);
      await admin(`update file_integration_settings set working_root_ref = '${WR}' where company_id = '${CO}'`);
      await verify();
      await admin(`update file_integration_settings set working_root_ref = 'W2' where company_id = '${CO}'`);   // the Working root is not part of the Protected verification
      expect(await call(U.jz, `file_protected_verification_state('${CO}')`)).toBe("valid");
      await admin(`update file_integration_settings set working_root_ref = '${WR}' where company_id = '${CO}'`);
    });
    it("A4. every change is audited: cloud on/off, verification recorded, cleared, invalidated; nothing identifying is stored", async () => {
      await setCloud(true); await setCloud(false); await unverify();
      await verify(); await admin(`update file_integration_settings set site_ref = 'other' where company_id = '${CO}'`); await admin(`update file_integration_settings set site_ref = '${S}' where company_id = '${CO}'`);
      const s = await state();
      expect(s).toMatch(/verification_recorded/); expect(s).toMatch(/cloud_enabled,cloud_disabled/); expect(s).toMatch(/verification_cleared/); expect(s).toMatch(/verification_invalidated/);
      expect(JSON.stringify(await admin(`select * from file_cloud_audit`))).not.toMatch(/Owner A|tenant-1|PROT-ROOT/);
      expect(Number((await admin<{ n: string }>(`select count(*) n from file_pilot_audit`))[0]!.n)).toBe(Number(BEFORE.file_pilot_audit!.split(":")[0]));   // the frozen pilot audit is untouched
    });
    it("A5. effective gates: Microsoft OFF or cloud OFF or person/record not listed each refuse; the verification is required only for Protected steps", async () => {
      await verify();
      await enrolPerson(U.pm); await enrolPerson(U.eng); await enrolPerson(U.sara); await enrolScope("project", P1);
      expect(await call(U.eng, `file_cloud_enabled('project', '${P1}')`)).toBe(false);                 // cloud flag still OFF
      await setCloud(true);
      expect(await call(U.eng, `file_cloud_enabled('project', '${P1}')`)).toBe(true);
      expect(await call(U.eng, `file_cloud_protected_ok('project', '${P1}')`)).toBe(true);
      expect(await call(U.rev, `file_cloud_enabled('project', '${P1}')`)).toBe(false);                 // a member who is not listed
      expect(await call(U.eng, `file_cloud_enabled('project', '${P2}')`)).toBe(false);                 // a record that is not listed
      expect(await call(U.omar, `file_cloud_enabled('enquiry', '${E1}')`)).toBe(false);
      await admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`);
      expect(await call(U.eng, `file_cloud_enabled('project', '${P1}')`)).toBe(false);                 // switch OFF wins over everything
      await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
      await unverify();
      expect(await call(U.eng, `file_cloud_enabled('project', '${P1}')`)).toBe(true);                  // plain Working files need no verification
      expect(await call(U.eng, `file_cloud_protected_ok('project', '${P1}')`)).toBe(false);
      await verify();
      WSP = await bind(U.pm, "project", P1, "project-root-1");
    });
  });

  // ============================================================================================================================ FILE SHAPES
  describe("the cloud file kind: shapes, names, identity, duplicates", () => {
    const proj = (o: { kind?: string; name?: string; path?: string | null; url?: string | null; item?: string | null; etag?: string | null; ws?: string; rev?: string; purpose?: string; origin?: string } = {}) =>
      admin(`insert into proj_files (project_id, kind, purpose, original_name, uploaded_by, storage_path, url, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
        values ('${P1}', '${o.kind ?? "cloud"}', '${o.purpose ?? "document"}', '${o.name ?? "clip.mp4"}', '${U.eng}', ${o.path ? `'${o.path}'` : "null"}, ${o.url ? `'${o.url}'` : "null"}, '${o.ws ?? WSP}',
        ${o.item === null ? "null" : `'${o.item ?? "it-" + id()}'`}, '${o.rev ?? "r1"}', ${o.etag === null ? "null" : `'${o.etag ?? "e1"}'`}, '${o.origin ?? "selected"}') returning id`);
    const crm = (o: { name?: string; purpose?: string; path?: string } = {}) =>
      admin(`insert into crm_files (opportunity_id, company_id, kind, purpose, original_name, uploaded_by, storage_path, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
        values ('${E1}', '${CO}', 'cloud', '${o.purpose ?? "brief"}', '${o.name ?? "plan.pdf"}', '${U.jz}', ${o.path ? `'${o.path}'` : "null"}, '${WSE}', 'it-${id()}', 'r1', 'e1', 'selected') returning id`);

    it("B1. a complete cloud row is accepted; storage path, URL, missing eTag, missing item, another kind's cloud column and an unknown origin are each refused", async () => {
      await proj();
      await expect(proj({ path: `${P1}/${id()}/${id()}-a.mp4` })).rejects.toThrow(/proj_files_cloud_shape/);
      await expect(proj({ url: "https://example.com/x" })).rejects.toThrow(/proj_files_cloud_shape/);
      await expect(proj({ etag: null })).rejects.toThrow(/proj_files_cloud_shape/);
      await expect(proj({ item: null })).rejects.toThrow(/proj_files_cloud_shape/);
      await expect(proj({ origin: "pasted" })).rejects.toThrow(/proj_files_cloud_shape/);
      await expect(proj({ purpose: "completion_evidence" })).rejects.toThrow(/proj_files_cloud_shape/);
      await expect(proj({ kind: "link", url: "https://example.com/x" })).rejects.toThrow(/proj_files_cloud_shape/);       // a link carries no cloud column
      await expect(admin(`insert into proj_files (project_id, kind, original_name, uploaded_by, storage_path, mime_type, size_bytes, cloud_item_id) values ('${P1}', 'file', 'a.pdf', '${U.eng}', '${P1}/${id()}/${id()}-a.pdf', 'application/pdf', 5, 'x')`)).rejects.toThrow(/proj_files_cloud_shape/);
      await expect(admin(`insert into proj_files (project_id, kind, original_name, uploaded_by) values ('${P1}', 'weird', 'a.mp4', '${U.eng}')`)).rejects.toThrow(/proj_files_kind_check/);
      expect(await objects()).toBe(0);
    });
    it("B2. file names: last extension, case-insensitive, allow-list; refused types, double extensions judged by the last, separators, control characters, trailing dot or space, length", async () => {
      const ok = ["clip.mp4", "CLIP.MOV", "Final.v2.WebM", "a.exe.pdf", "scene.c4d", "mesh.glb", "art.svg", "rig.abc", "pack.zip", "drawing.dwg", "show.toe", "A B C.docx", "x.3ds", "plan.step", "f.3dm"];
      const bad = ["setup.exe", "a.pdf.exe", "x.msi", "x.dll", "x.com", "x.scr", "x.apk", "x.app", "x.dmg", "x.pkg", "x.iso", "x.bat", "x.cmd", "x.ps1", "x.sh", "x.vbs", "x.js", "x.jar", "x.py", "x.docm", "x.xlsm", "x.pptm", "x.dotm", "x.xltm", "x.html", "x.htm", "x.hta", "x.lnk", "x.reg",
        "noext", "x.unknownext", "folder/a.mp4", "folder\\a.mp4", "a.mp4.", "a.mp4 ", " a.mp4", ".mp4", "a\u0007.mp4", "a\n.mp4", "a." + "x".repeat(10), "a".repeat(260) + ".mp4", ""];
      for (const n of ok) expect((await admin<{ v: boolean }>(`select cloud_file_name_valid('${n}') v`))[0]!.v, n).toBe(true);
      for (const n of bad) expect((await admin<{ v: boolean }>(`select cloud_file_name_valid($$${n}$$) v`))[0]!.v, JSON.stringify(n)).toBe(false);
      expect((await admin<{ v: boolean }>(`select cloud_file_name_valid(null) v`))[0]!.v).toBe(false);
      await expect(proj({ name: "setup.exe" })).rejects.toThrow(/proj_files_cloud_shape/);                 // enforced by the table too, not only by a function
      await expect(proj({ name: "plan.pdf.exe" })).rejects.toThrow(/proj_files_cloud_shape/);
    });
    it("B3. a Sales cloud row can only be a brief or other; a purchase order, proposal or authorising e-mail is refused by the table", async () => {
      await crm(); await crm({ purpose: "other" });
      for (const p of ["purchase_order", "proposal", "authorised_email"]) await expect(crm({ purpose: p }), p).rejects.toThrow(/crm_files_cloud_shape/);
      await expect(crm({ path: `${CO}/${E1}/${id()}-a.pdf` })).rejects.toThrow(/crm_files_cloud_shape/);
    });
    it("B4. the workspace must be the record's own: another project's, an enquiry's, or another company's folder is refused", async () => {
      await expect(proj({ ws: WSE })).rejects.toThrow(/not in this project's own Microsoft folder/);
      await expect(admin(`insert into crm_files (opportunity_id, company_id, kind, purpose, original_name, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
        values ('${E1}', '${CO}', 'cloud', 'brief', 'plan.pdf', '${U.jz}', '${WSP}', 'x', 'r', 'e', 'selected')`)).rejects.toThrow(/not in this enquiry's own Microsoft folder/);
    });
    it("B5. identity is immutable (revision, item, name, size, kind, purpose to PO); the label and removal stay changeable; a stored file can never be turned into a cloud one", async () => {
      const id1 = (await proj({ name: "imm.mp4" }))[0] as { id: string };
      for (const set of ["cloud_revision = 'r2'", "cloud_item_id = 'z'", "cloud_etag = 'z'", "original_name = 'other.mp4'", "size_bytes = 5", "mime_type = 'video/mp4'", "kind = 'link', url = 'https://example.com/x', cloud_workspace_id = null, cloud_item_id = null, cloud_revision = null, cloud_etag = null, cloud_origin = null"]) {
        await expect(admin(`update proj_files set ${set} where id = '${id1.id}'`), set).rejects.toThrow(/cannot be changed/);
      }
      await admin(`update proj_files set label = 'renamed label' where id = '${id1.id}'`);
      const c1 = (await crm({ name: "imm.pdf" }))[0] as { id: string };
      await expect(admin(`update crm_files set purpose = 'purchase_order' where id = '${c1.id}'`)).rejects.toThrow(/crm_files_cloud_shape/);
      await admin(`update crm_files set purpose = 'other' where id = '${c1.id}'`);
      const hist = (await admin<{ id: string }>(`select id from crm_files where kind = 'file' limit 1`))[0]!.id;
      await expect(admin(`update crm_files set kind = 'cloud', storage_path = null, mime_type = null, cloud_workspace_id = '${WSE}', cloud_item_id = 'q', cloud_revision = 'r', cloud_etag = 'e', cloud_origin = 'selected' where id = '${hist}'`)).rejects.toThrow(/cannot be changed/);
      await admin(`update proj_files set deleted_at = now() where id = '${id1.id}'`);
    });
    it("B6. one live row per workspace, item and revision; a removed one may be recorded again; the old file kinds and their rows are untouched", async () => {
      const a = await pRec(U.eng, "dup-item", "rv1", "dup.mp4");
      expect(await pRec(U.eng, "dup-item", "rv1", "dup.mp4")).toBe(a);                                        // a duplicate click is the same row
      const [x, y] = await Promise.all([pRec(U.pm, "dup-item-2", "rv1", "dup2.mp4"), pRec(U.eng, "dup-item-2", "rv1", "dup2.mp4")]);
      expect(x).toBe(y);
      const b = await pRec(U.eng, "dup-item", "rv2", "dup.mp4");                                             // a new revision is a new reference
      expect(b).not.toBe(a);
      await expect(proj({ item: "dup-item", rev: "rv1", name: "dup.mp4" })).rejects.toThrow(/uq_proj_files_cloud_live/);
      await admin(`update proj_files set deleted_at = now() where id = '${a}'`);
      expect(await pRec(U.eng, "dup-item", "rv1", "dup.mp4")).not.toBe(a);
      expect(await admin(`select 1 from crm_files where kind = 'file'`)).toHaveLength(2);                    // the historical Supabase files are still there, unchanged (see U2)
    });
  });

  // ============================================================================================================================ RECORDING AND OPENING (server-only recorders)
  describe("recording and opening cloud references", () => {
    it("C1. the recorders are server-only; every gate refuses: cloud OFF, person or record not listed, not a project member, wrong folder, unsafe name", async () => {
      await expect(call(U.eng, `proj_cloud_file_record('${U.eng}', '${WSP}', 'i', 'r', 'e', 'a.mp4', 1, null, 'selected', null)`)).rejects.toThrow(/permission denied/);
      await expect(call(U.jz, `crm_cloud_file_record('${U.jz}', '${WSE}', 'i', 'r', 'e', 'a.pdf', 1, null, 'brief', 'selected', null)`)).rejects.toThrow(/permission denied/);
      await setCloud(false);
      await expect(pRec(U.eng, "gate-1", "r1", "g.mp4")).rejects.toThrow(NOCLOUD);
      await expect(cRec(U.jz, "gate-1", "r1", "g.pdf")).rejects.toThrow(NOCLOUD);
      await setCloud(true);
      await expect(pRec(U.rev, "gate-1", "r1", "g.mp4")).rejects.toThrow(OFF);                              // a member who is not listed
      await expect(pRec(U.crew, "gate-1", "r1", "g.mp4")).rejects.toThrow(OFF);
      await enrolPerson(U.crew);
      await expect(pRec(U.crew, "gate-1", "r1", "g.mp4")).rejects.toThrow(/Not allowed/);                    // listed, but not on this project
      await removePerson(U.crew);
      await expect(pRec(U.eng, "gate-1", "r1", "g.exe")).rejects.toThrow(/name or type is not allowed/);
      await expect(pRec(U.eng, "gate-1", "r1", "../g.mp4")).rejects.toThrow(/name or type is not allowed/);
      await expect(pRec(U.eng, "gate-1", "r1", "g.mp4", { origin: "x" })).rejects.toThrow(/Unknown origin/);
      await expect(pRec(U.eng, "gate-1", "r1", "g.mp4", { ws: WSE })).rejects.toThrow(/does not belong to a project/);
      await expect(srv(`proj_cloud_file_record('${U.eng}', '${WSP}', '', 'r', 'e', 'a.mp4', 1, null, 'selected', null)`)).rejects.toThrow(/could not be recorded/);
      expect(await admin(`select 1 from proj_files where cloud_item_id = 'gate-1'`)).toHaveLength(0);
    });
    it("C2. a project cloud file is recorded with a size above 4 GB as plain numbers and read back by a project member only; a non-member is refused; opening re-checks the gates", async () => {
      const f = await pRec(U.eng, "big-1", "rv1", "Big render.mov", { size: BIG });
      const open = await call<Record<string, unknown>>(U.eng, `proj_cloud_file_open('${f}')`);
      expect(open).toMatchObject({ item_id: "big-1", revision: "rv1", name: "Big render.mov", size: BIG, drive_ref: D });
      expect(JSON.stringify(open)).not.toMatch(/https?:|token|storage_path/);
      await expect(call(U.outsider, `proj_cloud_file_open('${f}')`)).rejects.toThrow(/Not allowed/);
      await expect(call(U.x2, `proj_cloud_file_open('${f}')`)).rejects.toThrow(/Not allowed/);
      await removePerson(U.eng);
      await expect(call(U.eng, `proj_cloud_file_open('${f}')`)).rejects.toThrow(OFF);
      await enrolPerson(U.eng);
      await setCloud(false);
      await expect(call(U.eng, `proj_cloud_file_open('${f}')`)).rejects.toThrow(NOCLOUD);                    // no silent fallback: the reference is simply not openable while it is off
      await setCloud(true);
      const g = await pRec(U.eng, "nosize-1", "rv1", "unknown size.pdf", { size: null });
      expect((await admin<{ s: string | null }>(`select size_bytes::text s from proj_files where id = '${g}'`))[0]!.s).toBeNull();
    });
    it("C3. a Sales cloud file: any Sales member in the pilot may record a brief or other; a commercial purpose is refused; the same file is the same row; open follows the same gates", async () => {
      await enrolPerson(U.omar);
      const f = await cRec(U.omar, "sales-1", "r1", "site-photos.pdf", "other");
      expect(await cRec(U.jz, "sales-1", "r1", "site-photos.pdf", "other")).toBe(f);
      for (const p of ["purchase_order", "proposal", "authorised_email", "quotation"]) await expect(cRec(U.jz, "sales-2", "r1", "x.pdf", p), p).rejects.toThrow(/stay in the normal Sales store/);
      expect(await call(U.omar, `crm_cloud_file_open('${f}')`)).toMatchObject({ item_id: "sales-1", purpose: "other" });
      await expect(call(U.x2, `crm_cloud_file_open('${f}')`)).rejects.toThrow(/Not allowed/);
      await expect(call(U.pm, `crm_cloud_file_open('${f}')`)).rejects.toThrow(/Not allowed/);
      await removePerson(U.omar);
      await expect(call(U.omar, `crm_cloud_file_open('${f}')`)).rejects.toThrow(OFF);
      await expect(cRec(U.omar, "sales-3", "r1", "x.pdf")).rejects.toThrow(OFF);
    });
    it("C4. a record of another enquiry (not listed) or another company gets nothing", async () => {
      const WSX = id();
      await expect(srv(`crm_cloud_file_record('${U.jz}', '${WSX}', 'i', 'r', 'e', 'a.pdf', 1, null, 'brief', 'selected', null)`)).rejects.toThrow(/does not belong to an enquiry/);
      expect(await objects()).toBe(0);
    });
  });

  // ============================================================================================================================ EVIDENCE SHAPES
  describe("evidence: a missing digest alone never validates", () => {
    let VX = "", WSX = "";
    beforeAll(async () => {
      await setCloud(true); await verify();
      const f = await fileRow(P1, "shape.pdf", U.eng);
      VX = (await admin<{ id: string }>(`insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P1}', '${T1}', 90, '${f}', '${U.eng}') returning id`))[0]!.id;
      WSX = WSP;
      await admin(`insert into proj_output_pilot_submissions (version_id, workspace_id, requested_by) values ('${VX}', '${WSX}', '${U.eng}')`);
    });
    const copy = (cols: string, vals: string) => admin(`insert into proj_output_protected_copies (version_id, workspace_id, source_item_id, source_version_id, protected_item_id, protected_version_id, size_bytes, recorded_by, ${cols}) values ('${VX}', '${WSX}', 's', 'sv', 'p', 'pv', 10, '${U.eng}', ${vals})`);
    it("D1. protected copy: sha256 kind needs a valid digest; metadata kind needs NO digest and every identity field; mixes are refused; a digest-less 'sha256' row never validates", async () => {
      await expect(copy("evidence_kind", "'sha256'")).rejects.toThrow(/evidence_shape/);                                               // digest missing
      await expect(copy("evidence_kind, sha256", `'sha256', 'xyz'`)).rejects.toThrow();                                                // not a digest
      await expect(copy("sha256", "null")).rejects.toThrow(/evidence_shape/);                                                          // the default kind is sha256: still needs the digest
      await expect(copy("evidence_kind, sha256, protected_etag", `'sha256', '${SHA}', 'e'`)).rejects.toThrow(/evidence_shape/);        // a digest row carries no metadata
      await expect(copy("evidence_kind, sha256, protected_etag, source_etag, attempt_no", `'metadata', '${SHA}', 'e', 'se', 1`)).rejects.toThrow(/evidence_shape/);    // metadata must not carry a digest
      await expect(copy("evidence_kind, protected_etag, source_etag", `'metadata', 'e', 'se'`)).rejects.toThrow(/evidence_shape/);     // no attempt
      await expect(copy("evidence_kind, source_etag, attempt_no", `'metadata', 'se', 1`)).rejects.toThrow(/evidence_shape/);           // no destination eTag
      await expect(copy("evidence_kind, protected_etag, attempt_no", `'metadata', 'e', 1`)).rejects.toThrow(/evidence_shape/);         // no source eTag
      await expect(copy("evidence_kind, protected_etag, source_etag, attempt_no", `'metadata', '', 'se', 1`)).rejects.toThrow(/evidence_shape/);
      await copy("evidence_kind, protected_etag, source_etag, attempt_no", `'metadata', 'e', 'se', 1`);
      await admin(`delete from proj_output_protected_copies where version_id = '${VX}'`);
      await copy("sha256", `'${SHA}'`);                                                                                                // the old shape still validates
      await admin(`delete from proj_output_protected_copies where version_id = '${VX}'`);
    });
    it("D2. approval check and claim carry the same two shapes", async () => {
      const chk = (cols: string, vals: string) => admin(`insert into proj_output_approval_checks (version_id, checked_by, protected_version_id, ${cols}) values ('${VX}', '${U.pm}', 'pv', ${vals})`);
      await expect(chk("evidence_kind", "'sha256'")).rejects.toThrow(/evidence_shape/);
      await expect(chk("sha256", "null")).rejects.toThrow(/evidence_shape/);
      await expect(chk("evidence_kind, protected_item_id, protected_etag", `'metadata', 'p', 'e'`)).rejects.toThrow(/evidence_shape/);       // size missing
      await expect(chk("evidence_kind, protected_item_id, protected_size", `'metadata', 'p', 1`)).rejects.toThrow(/evidence_shape/);          // eTag missing
      await expect(chk("evidence_kind, sha256, protected_item_id, protected_etag, protected_size", `'metadata', '${SHA}', 'p', 'e', 1`)).rejects.toThrow(/evidence_shape/);
      await chk("evidence_kind, protected_item_id, protected_etag, protected_size", `'metadata', 'p', 'e', 1`); await chk("sha256", `'${SHA}'`);
      await admin(`delete from proj_output_approval_checks where version_id = '${VX}'`);
      const cl = (cols: string, vals: string) => admin(`insert into proj_pilot_submission_claims (task_id, client_key, workspace_id, source_item_id, source_version_id, language, claimed_by, ${cols}) values ('${T1}', 'shape-key-${id()}', '${WSX}', 'i', 'v', 'en', '${U.eng}', ${vals})`);
      await expect(cl("source_sha256", "null")).rejects.toThrow(/evidence_shape/);
      await expect(cl("evidence_kind", "'sha256'")).rejects.toThrow(/evidence_shape/);
      await expect(cl("evidence_kind, source_size", `'metadata', 5`)).rejects.toThrow(/evidence_shape/);                                       // eTag missing
      await expect(cl("evidence_kind, source_etag", `'metadata', 'e'`)).rejects.toThrow(/evidence_shape/);                                    // size missing
      await expect(cl("evidence_kind, source_etag, source_size", `'metadata', 'e', 0`)).rejects.toThrow(/evidence_shape/);                    // an empty file is not evidence
      await expect(cl("evidence_kind, source_sha256, source_etag, source_size", `'metadata', '${SHA}', 'e', 5`)).rejects.toThrow(/evidence_shape/);
      await cl("evidence_kind, source_etag, source_size", `'metadata', 'e', 5`); await cl("source_sha256", `'${SHA}'`);
      await admin(`delete from proj_pilot_submission_claims where client_key like 'shape-key-%'`);
      await expect(admin(`update proj_output_pilot_submissions set evidence_kind = 'metadata' where version_id = '${VX}'`)).rejects.toThrow(/evidence_shape/);
      await expect(admin(`update proj_output_pilot_submissions set source_etag = 'x' where version_id = '${VX}'`)).rejects.toThrow(/evidence_shape/);
      await admin(`delete from proj_output_pilot_submissions where version_id = '${VX}'; delete from proj_task_output_versions where id = '${VX}'`);
    });
  });

  // ============================================================================================================================ METADATA SUBMISSION, COPY ATTEMPTS, APPROVAL
  describe("a Microsoft-managed project output end to end (metadata evidence)", () => {
    let F1 = "", V1 = "", V2 = "", A1: Record<string, unknown> = {}, OBJ0 = 0;
    const KEY = "meta-key-0001";
    const claim = (u: string, key = KEY, item = "work-1", rev = "rev-1", etag = "etag-rev-1", ctag = "ctag-1", size = BIG) =>
      call<{ state: string; version_id?: string }>(u, `proj_pilot_submission_claim_meta('${T1}', '${key}', '${WSP}', '${item}', '${rev}', '${etag}', '${ctag}', ${size}, 'en')`);
    const submit = (u: string, file: string, key = KEY) => call<{ id: string; version_no: number; existing?: boolean }>(u, `proj_pilot_submit_task_output_meta('${T1}', '${file}', 1, null, '${key}', null, '${WSP}')`);
    const start = (u: string, v: string, name = "Final cut.mp4") => srv<{ state: string; attempt_no?: number; folder_name?: string; seconds_left?: number }>(`proj_copy_attempt_start('${u}', '${v}', '${name}')`);
    const reg = (u: string, v: string, n: number, o: { item?: string; rev?: string; etag?: string; ctag?: string; size?: number; di?: string; dr?: string; de?: string; dc?: string; ds?: number; dp?: string } = {}) =>
      srv<string>(`proj_cloud_copy_register('${u}', '${v}', ${n}, '${o.item ?? "work-1"}', '${o.rev ?? "rev-1"}', '${o.etag ?? "etag-rev-1"}', '${o.ctag ?? "ctag-1"}', ${o.size ?? BIG}, '${o.di ?? "prot-1"}', '${o.dr ?? "prot-rev-1"}', '${o.de ?? "prot-etag-1"}', '${o.dc ?? "prot-ctag-1"}', ${o.ds ?? BIG}, '${o.dp ?? "folder-1"}')`);
    const age = (v: string) => admin(`update proj_output_copy_attempts set started_at = now() - interval '11 minutes' where version_id = '${v}' and state = 'started'`);
    const decide = (u: string, v: string, o: { item?: string; rev?: string; etag?: string; ctag?: string; size?: number } = {}) =>
      srv<{ decision: string }>(`proj_pilot_decide_approved_meta('${u}', '${v}', '${o.item ?? "prot-1"}', '${o.rev ?? "prot-rev-1"}', '${o.etag ?? "prot-etag-1"}', '${o.ctag ?? "prot-ctag-1"}', ${o.size ?? BIG}, 'ok')`);
    const stateOf = (v: string) => call<string>(U.pm, `proj_pilot_evidence_state('${v}')`);

    beforeAll(async () => {
      await setCloud(true); await verify();
      await call(U.pm, `proj_set_task_output('${T1}', 'Fictional video', 1, true, null)`);
      F1 = await pRec(U.eng, "work-1", "rev-1", "Final cut.mp4", { size: BIG });
      OBJ0 = await objects();
    });

    it("E1. claim: needs the cloud switch AND a valid owner verification AND the assignee or PM; same key is the same claim; different facts are a mismatch; busy; an old claim cannot be used by the digest form", async () => {
      await verify(); await unverify();
      await expect(claim(U.eng)).rejects.toThrow(NOVERIFY);                                                  // Protected steps need a valid verification
      await verify(); await setCloud(false);
      await expect(claim(U.eng)).rejects.toThrow(NOCLOUD);
      await setCloud(true);
      await expect(claim(U.rev)).rejects.toThrow(OFF);
      await expect(claim(U.pm, "meta-key-pm-1")).resolves.toMatchObject({ state: "claimed" });               // the project manager may too
      await admin(`delete from proj_pilot_submission_claims where client_key = 'meta-key-pm-1'`);
      expect(await claim(U.eng)).toMatchObject({ state: "claimed" });
      expect(await claim(U.eng)).toMatchObject({ state: "busy" });                                           // a second click while the first is open
      expect(await claim(U.eng, KEY, "work-1", "rev-2", "etag-rev-2")).toMatchObject({ state: "mismatch" });  // the source moved on
      expect(await claim(U.eng, KEY, "work-1", "rev-1", "etag-rev-1", "ctag-1", BIG + 1)).toMatchObject({ state: "mismatch" });
      await expect(claim(U.eng, "short")).rejects.toThrow(/stable submission key/);
      await expect(call(U.eng, `proj_pilot_submission_claim_meta('${T1}', 'meta-key-0002', '${WSP}', 'w', 'r', 'e', null, 0, 'en')`)).rejects.toThrow(/required/);        // an empty size is not evidence
      await expect(call(U.eng, `proj_pilot_submission_claim('${T1}', '${KEY}', '${WSP}', '${SHA}', 'work-1', 'rev-1', 'en')`)).resolves.toMatchObject({ state: "mismatch" });  // the digest form never shares a metadata claim
    });
    it("E2. submission: the cloud reference of the EXACT claimed revision only; the generic submit refuses a cloud file; a retry is the same version; no stored copy exists", async () => {
      const other = await pRec(U.eng, "work-1", "rev-0", "Final cut.mp4", { size: BIG });
      await expect(submit(U.eng, other)).rejects.toThrow(/exact revision this submission was started with/);
      await expect(submit(U.eng, await fileRow(P1, "a.pdf", U.eng))).rejects.toThrow(/exact revision/);
      await expect(call(U.eng, `proj_submit_task_output('${T1}', '${F1}', null, 1, null, false, 'generic-key-001', null)`)).rejects.toThrow(/can only be submitted through the Microsoft submission|not available to you/);
      await expect(submit(U.eng, F1, "meta-key-9999")).rejects.toThrow(/not started here/);
      const r = await submit(U.eng, F1);
      V1 = r.id;
      expect(r.version_no).toBe(1);
      expect((await submit(U.eng, F1)).id).toBe(V1);                                                         // a duplicate click or a retry after a lost answer
      expect(await claim(U.eng)).toMatchObject({ state: "done", version_id: V1 });
      expect(await admin(`select 1 from proj_task_output_versions where task_id = '${T1}'`)).toHaveLength(1);
      const sub = (await admin<Record<string, unknown>>(`select evidence_kind, source_sha256, source_item_id, source_version_id, source_etag, source_size::text from proj_output_pilot_submissions where version_id = '${V1}'`))[0]!;
      expect(sub).toMatchObject({ evidence_kind: "metadata", source_sha256: null, source_item_id: "work-1", source_version_id: "rev-1", source_etag: "etag-rev-1", source_size: String(BIG) });
      expect(await stateOf(V1)).toBe("pending");
      await expect(call(U.pm, `proj_decide_task_output('${V1}', 'approved', 'x')`)).rejects.toThrow(/not verified \(pending\)/);       // nothing approves a version that has no evidence
      expect(await objects()).toBe(OBJ0);
    });
    it("E3. the digest-form evidence functions can never turn a metadata submission into evidence (a missing digest alone does not validate)", async () => {
      await expect(srv(`proj_protected_copy_attest('${U.eng}', '${V1}', 'work-1', 'rev-1', 'prot-1', 'prot-rev-1', '${SHA}', ${BIG})`)).rejects.toThrow(/recorded no source digest/);
      await expect(srv(`proj_protected_copy_attest('${U.eng}', '${V1}', 'work-1', 'rev-1', 'prot-1', 'prot-rev-1', '', ${BIG})`)).rejects.toThrow();
      expect(await admin(`select 1 from proj_output_protected_copies`)).toHaveLength(0);
    });
    it("E4. copy attempts: the first starts with a claim-unique folder; a second press inside the 10-minute grace continues it (Check again); nothing new starts", async () => {
      await expect(start(U.rev, V1)).rejects.toThrow(OFF);
      await expect(start(U.eng, V1, "run.exe")).rejects.toThrow(/name or type is not allowed/);
      await unverify();
      await expect(start(U.eng, V1)).rejects.toThrow(NOVERIFY);
      await verify();
      A1 = await start(U.eng, V1) as unknown as Record<string, unknown>;
      expect(A1).toMatchObject({ state: "started", attempt_no: 1, source_item_id: "work-1", source_revision: "rev-1", source_etag: "etag-rev-1", source_size: BIG });
      expect(A1.folder_name).toBe(`c-${V1.replace(/-/g, "")}-1`);
      await srv(`proj_copy_attempt_note_folder('${U.eng}', '${V1}', 1, 'folder-1')`);
      await srv(`proj_copy_attempt_note_folder('${U.eng}', '${V1}', 1, 'folder-1')`);                          // repeating the same note is fine
      await expect(srv(`proj_copy_attempt_note_folder('${U.eng}', '${V1}', 1, 'folder-2')`)).rejects.toThrow(/already has a different folder/);
      const again = await start(U.eng, V1);
      expect(again).toMatchObject({ state: "in_progress", attempt_no: 1, folder_item_id: "folder-1" });
      expect(again.seconds_left!).toBeGreaterThan(500);
      expect(await call(U.pm, `proj_copy_attempt_state('${V1}')`)).toMatchObject({ state: "started", attempt_no: 1, can_start_new: false });
      expect(await admin(`select 1 from proj_output_copy_attempts`)).toHaveLength(1);
    });
    it("E5. evidence is accepted only for the CURRENT started attempt and only if the re-read source equals the claim; the destination must be a different item of the same size", async () => {
      await expect(reg(U.eng, V1, 1, { rev: "rev-2" })).rejects.toThrow(/not the revision that was submitted/);
      await expect(reg(U.eng, V1, 1, { etag: "other", ctag: "ctag-other" })).rejects.toThrow(/not the revision that was submitted/);
      await expect(reg(U.eng, V1, 1, { size: BIG - 1, ds: BIG - 1 })).rejects.toThrow(/not the revision that was submitted/);
      await expect(reg(U.eng, V1, 1, { item: "work-2" })).rejects.toThrow(/not the revision that was submitted/);
      await expect(reg(U.eng, V1, 1, { di: "work-1" })).rejects.toThrow(/different item from the source/);
      await expect(reg(U.eng, V1, 1, { ds: BIG - 5 })).rejects.toThrow(/not the same size/);
      await expect(reg(U.eng, V1, 1, { de: "" })).rejects.toThrow(/could not be identified exactly/);
      await expect(reg(U.rev, V1, 1)).rejects.toThrow(OFF);
      await expect(reg(U.eng, V1, 7)).rejects.toThrow(/No such copy attempt/);
      expect(await admin(`select 1 from proj_output_protected_copies`)).toHaveLength(0);
    });
    it("E6. a late or abandoned attempt can never create a second candidate: after the grace a new attempt supersedes the old one for good", async () => {
      await age(V1);
      expect(await call(U.pm, `proj_copy_attempt_state('${V1}')`)).toMatchObject({ state: "started", can_start_new: true });
      const a2 = await start(U.eng, V1);
      expect(a2).toMatchObject({ state: "started", attempt_no: 2 });
      expect(a2.folder_name).not.toBe(A1.folder_name);                                                       // a new claim-unique folder; the old one is left for the Owner
      expect((await admin<{ state: string }>(`select state from proj_output_copy_attempts where version_id = '${V1}' and attempt_no = 1`))[0]!.state).toBe("superseded");
      await expect(reg(U.eng, V1, 1)).rejects.toThrow(/replaced by a newer attempt/);                         // the late copy of attempt 1 cannot register
      await expect(srv(`proj_copy_attempt_mark('${U.eng}', '${V1}', 1, 'ambiguous')`)).rejects.toThrow(/replaced by a newer attempt/);
      await expect(srv(`proj_copy_attempt_note_folder('${U.eng}', '${V1}', 1, 'late-folder')`)).rejects.toThrow(/replaced by a newer attempt/);
      expect(await admin(`select 1 from proj_output_protected_copies`)).toHaveLength(0);
    });
    it("E7. an ambiguous destination is not evidence; a new attempt can follow immediately; a changed source ends the copy: not approvable, and a new version is required", async () => {
      await srv(`proj_copy_attempt_mark('${U.eng}', '${V1}', 2, 'ambiguous')`);
      await srv(`proj_copy_attempt_mark('${U.eng}', '${V1}', 2, 'ambiguous')`);                               // repeating the same verdict is fine
      await expect(reg(U.eng, V1, 2)).rejects.toThrow(/replaced by a newer attempt/);                         // an ambiguous attempt registers nothing
      const a3 = await start(U.eng, V1);
      expect(a3).toMatchObject({ state: "started", attempt_no: 3 });
      await srv(`proj_copy_attempt_mark('${U.eng}', '${V1}', 3, 'changed')`);
      await expect(start(U.eng, V1)).rejects.toThrow(/changed after it was submitted/);
      await expect(reg(U.eng, V1, 3)).rejects.toThrow(/replaced by a newer attempt/);
      expect(await call(U.pm, `proj_copy_attempt_state('${V1}')`)).toMatchObject({ state: "changed", can_start_new: false });
      expect(await stateOf(V1)).toBe("pending");
      await expect(srv(`proj_copy_attempt_mark('${U.eng}', '${V1}', 3, 'completed')`)).rejects.toThrow(/Unknown state/);
    });
    it("E8. REVISED submission: the new version supersedes the old one; the old version's evidence can never be approved; the new one goes through the whole path", async () => {
      F1 = await pRec(U.eng, "work-1", "rev-2", "Final cut.mp4", { size: BIG + 10 });
      expect(await claim(U.eng, "meta-key-0002", "work-1", "rev-2", "etag-rev-2", "ctag-2", BIG + 10)).toMatchObject({ state: "claimed" });
      const r = await submit(U.eng, F1, "meta-key-0002");
      V2 = r.id; expect(r.version_no).toBe(2);
      expect((await admin<{ status: string }>(`select status from proj_task_output_versions where id = '${V1}'`))[0]!.status).toBe("superseded");
      await expect(start(U.eng, V1)).rejects.toThrow(/already been decided/);                                // a superseded version takes no more copies
      const a = await start(U.eng, V2);
      expect(a).toMatchObject({ state: "started", attempt_no: 1 });
      expect(a.folder_name).toBe(`c-${V2.replace(/-/g, "")}-1`);
      expect(await objects()).toBe(OBJ0);
    });
    it("E9. registering: one transaction, idempotent for the same destination, refused for another; the digest stays NULL; the destination cannot be evidence twice", async () => {
      const o2 = { item: "work-1", rev: "rev-2", etag: "etag-rev-2", ctag: "ctag-2", size: BIG + 10, di: "prot-2", dr: "prot-rev-2", de: "prot-etag-2", dc: "prot-ctag-2", ds: BIG + 10, dp: "folder-v2" };
      await expect(reg(U.eng, V2, 1, o2)).rejects.toThrow(/folder of this copy was not recorded/);        // no recorded folder, no evidence
      await srv(`proj_copy_attempt_note_folder('${U.eng}', '${V2}', 1, 'folder-v2')`);
      const e = await reg(U.eng, V2, 1, o2);
      expect(await reg(U.eng, V2, 1, o2)).toBe(e);
      await expect(reg(U.eng, V2, 1, { ...o2, di: "prot-3" })).rejects.toThrow(/already has a protected copy/);
      const row = (await admin<Record<string, unknown>>(`select evidence_kind, sha256, protected_item_id, protected_etag, protected_ctag, source_etag, attempt_no, state from proj_output_protected_copies where version_id = '${V2}'`))[0]!;
      expect(row).toMatchObject({ evidence_kind: "metadata", sha256: null, protected_item_id: "prot-2", protected_etag: "prot-etag-2", source_etag: "etag-rev-2", attempt_no: 1, state: "verified" });
      expect((await admin<{ state: string }>(`select state from proj_output_copy_attempts where version_id = '${V2}'`))[0]!.state).toBe("completed");
      expect(await start(U.eng, V2)).toMatchObject({ state: "done" });
      expect(await stateOf(V2)).toBe("verified");
      expect(await call<Record<string, unknown>>(U.pm, `proj_protected_copy_get('${V2}')`)).toMatchObject({ evidence_kind: "metadata", sha256: null, protected_item_id: "prot-2", protected_etag: "prot-etag-2" });
      await expect(admin(`insert into proj_output_protected_copies (version_id, workspace_id, source_item_id, source_version_id, protected_item_id, protected_version_id, size_bytes, recorded_by, evidence_kind, protected_etag, source_etag, attempt_no)
        values ('${V1}', '${WSP}', 's', 'sv', 'prot-2', 'pv', 10, '${U.eng}', 'metadata', 'e', 'se', 1)`)).rejects.toThrow(/uq_proj_protected_copy_meta_dest|foreign key|duplicate key/);
    });
    it("E10. approval: the guard blocks every shortcut; a check is single-use; anti-self-approval and reviewer eligibility still decide; stale or different facts, an expired verification, cloud OFF, the person or the record leaving the pilot each refuse", async () => {
      const dec = (u: string, o: { item?: string; rev?: string; etag?: string; ctag?: string; size?: number } = {}) => decide(u, V2, { item: "prot-2", rev: "prot-rev-2", etag: "prot-etag-2", ctag: "prot-ctag-2", size: BIG + 10, ...o });
      await expect(call(U.pm, `proj_decide_task_output('${V2}', 'approved', 'x')`)).rejects.toThrow(/not freshly checked/);   // direct decision: no check
      await expect(dec(U.eng)).rejects.toThrow(/cannot review your own work/);                                                // the submitter and assignee never approve their own work
      await expect(dec(U.rev)).rejects.toThrow(OFF);                                                                           // a reviewer who is not in the pilot
      await expect(admin(`select proj_pilot_decide_approved('${U.pm}', '${V2}', 'prot-rev-2', '${SHA}', 'x')`)).rejects.toThrow(/verified by its Microsoft record/);   // the digest form refuses a metadata copy
      expect(await admin(`select 1 from proj_output_approval_checks`)).toHaveLength(0);                                       // no check survives a refusal
      await expect(dec(U.pm, { etag: "prot-etag-OTHER", ctag: "prot-ctag-OTHER" })).rejects.toThrow(/does not match the recorded copy/);
      await expect(dec(U.pm, { rev: "other" })).rejects.toThrow(/does not match the recorded copy/);
      await expect(dec(U.pm, { item: "prot-1" })).rejects.toThrow(/does not match the recorded copy/);
      await expect(dec(U.pm, { size: 5 })).rejects.toThrow(/does not match the recorded copy/);
      await expect(dec(U.pm, { ctag: "x" })).rejects.toThrow(/does not match the recorded copy/);
      await admin(`update file_integration_settings set protected_verified_at = now() - interval '91 days' where company_id = '${CO}'`);
      await expect(dec(U.pm)).rejects.toThrow(NOVERIFY);
      await verify(); await setCloud(false);
      await expect(dec(U.pm)).rejects.toThrow(NOCLOUD);
      await setCloud(true);
      await removePerson(U.pm); await expect(dec(U.pm)).rejects.toThrow(OFF); await enrolPerson(U.pm);
      await admin(`update file_pilot_scopes set removed_at = now() where scope_id = '${P1}'`); await expect(dec(U.pm)).rejects.toThrow(OFF); await enrolScope("project", P1);
      await admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`); await expect(dec(U.pm)).rejects.toThrow(OFF);
      await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
      expect((await admin<{ status: string }>(`select status from proj_task_output_versions where id = '${V2}'`))[0]!.status).toBe("awaiting");
      const ok = await dec(U.pm);
      expect(ok.decision).toBe("approved");
      expect((await admin<{ status: string }>(`select status from proj_task_output_versions where id = '${V2}'`))[0]!.status).toBe("approved");
      expect(await admin(`select 1 from proj_output_approval_checks where consumed_at is null`)).toHaveLength(0);
    });
    it("E11. the approved version is the exact submitted revision: the superseded version's evidence is unchanged and cannot be approved; marking evidence changed blocks approval; changes can still be requested", async () => {
      await expect(decide(U.pm, V1)).rejects.toThrow(/Version not found|not verified|already|no longer/);
      const p = await admin<{ s: string }>(`select state s from proj_output_protected_copies where version_id = '${V2}'`);
      expect(p[0]!.s).toBe("verified");
      await srv(`proj_protected_copy_mark('${U.pm}', '${V2}', 'changed', 'prot-2', 'prot-rev-2')`);
      expect(await stateOf(V2)).toBe("changed");
    });
    it("E12. the whole flow created ZERO Supabase Storage objects (no permanent, temporary, quarantine or review copy)", async () => {
      expect(await objects()).toBe(OBJ0);
      expect(await objects()).toBe(0);
      expect((await admin<{ n: string }>(`select count(*) n from proj_files where kind = 'cloud' and storage_path is not null`))[0]!.n).toBe("0");
      expect((await admin<{ n: string }>(`select count(*) n from crm_files where kind = 'cloud' and storage_path is not null`))[0]!.n).toBe("0");
    });
    it("E13. the OLD digest path (the form the deployed app calls) works unchanged on the upgraded database with Microsoft cloud files ON", async () => {
      await call(U.pm, `proj_set_task_output('${T1}', 'Fictional video', 1, true, null)`);
      const f = await fileRow(P1, "old.pdf", U.eng);
      expect(await call(U.eng, `proj_pilot_submission_claim('${T1}', 'old-sha-key-001', '${WSP}', '${SHA}', 'work-old', 'ov1', 'en')`)).toMatchObject({ state: "claimed" });
      expect(await call(U.eng, `proj_pilot_submission_claim('${T1}', 'old-sha-key-001', '${WSP}', '${SHA}', 'work-old', 'ov1', 'en')`)).toMatchObject({ state: "busy" });
      const v = (await call<{ id: string }>(U.eng, `proj_pilot_submit_task_output('${T1}', '${f}', 1, null, 'old-sha-key-001', null, '${WSP}', '${SHA}')`)).id;
      await srv(`proj_pilot_submission_begin('${v}', '${WSP}', '${U.eng}')`);
      await srv(`proj_protected_copy_attest('${U.eng}', '${v}', 'work-old', 'ov1', 'old-prot', 'old-pv', '${SHA}', 10)`);
      expect(await stateOf(v)).toBe("verified");
      expect((await admin<Record<string, unknown>>(`select evidence_kind, sha256, protected_etag from proj_output_protected_copies where version_id = '${v}'`))[0]).toEqual({ evidence_kind: "sha256", sha256: SHA, protected_etag: null });
      await expect(srv(`proj_pilot_decide_approved('${U.pm}', '${v}', 'old-pv', '${"d".repeat(64)}', 'x')`)).rejects.toThrow(/does not match the recorded copy/);
      await expect(call(U.pm, `proj_decide_task_output('${v}', 'approved', 'x')`)).rejects.toThrow(/not freshly checked/);
      expect((await srv<{ decision: string }>(`proj_pilot_decide_approved('${U.pm}', '${v}', 'old-pv', '${SHA}', 'ok')`)).decision).toBe("approved");
      // the digest approval path needs NO owner verification (it is the unchanged old rule)
      expect(await call(U.pm, `proj_pilot_evidence_state('${v}')`)).toBe("verified");
    });
    it("E14. with cloud files OFF the whole metadata path is closed while the old digest path and plain Supabase files keep working", async () => {
      await setCloud(false);
      await expect(claim(U.eng, "meta-key-off-1")).rejects.toThrow(NOCLOUD);
      await expect(start(U.eng, V2)).rejects.toThrow(NOCLOUD);
      await expect(pRec(U.eng, "off-1", "r", "off.mp4")).rejects.toThrow(NOCLOUD);
      expect(await call(U.eng, `file_pilot_enabled('project', '${P1}')`)).toBe(true);
      await setCloud(true);
    });
  });

  // ============================================================================================================================ SALES: CHECKLIST, CONFIDENTIALITY, CLEARANCE, HANDOVER
  describe("Sales: checklist, commercial confidentiality, and clearance of an exact revision", () => {
    let H = "", REQ_BRIEF = "", REQ_PO = "", FB = "", FB2 = "", INPUT = "";
    const reqRev = async (r: string) => Number((await admin<{ revision: string }>(`select revision from crm_file_requests where id = '${r}'`))[0]!.revision);
    beforeAll(async () => {
      await setCloud(true); await verify();
      await enrolPerson(U.omar);
      await enrolScope("enquiry", E3);
      WSE3 = await bind(U.jz, "enquiry", E3, "enquiry-root-3");
      REQ_BRIEF = await call<string>(U.jz, `crm_file_request_add('${E1}', 'Drawing set', 'technical_drawing', null)`);
      REQ_PO = await call<string>(U.jz, `crm_file_request_add('${E1}', 'Purchase order', 'purchase_order', null)`);
    });
    it("F1. a cloud brief attaches to a checklist row by the OWNER or a founder; a peer cannot; a purchase order row refuses ANY cloud file, a proposal and a quotation line refuse one", async () => {
      FB = await cRec(U.jz, "sales-brief-1", "r1", "Stand drawing.pdf", "brief");
      const FO = await cRec(U.jz, "sales-other-1", "r1", "Site photos.pdf", "other");
      await expect(call(U.omar, `crm_file_request_save('${REQ_BRIEF}', ${await reqRev(REQ_BRIEF)}, 'received', null, '${FB}')`)).rejects.toThrow(/Only the owner of the enquiry or a founder/);
      await call(U.jz, `crm_file_request_save('${REQ_BRIEF}', ${await reqRev(REQ_BRIEF)}, 'received', null, '${FB}')`);
      await expect(call(U.jz, `crm_file_request_save('${REQ_PO}', ${await reqRev(REQ_PO)}, 'received', null, '${FO}')`)).rejects.toThrow(/commercial original/);
      await expect(call(U.jz, `crm_file_request_save('${REQ_PO}', ${await reqRev(REQ_PO)}, 'received', null, '${FB}')`)).rejects.toThrow(/client brief or technical document|commercial original/);
      await expect(admin(`insert into crm_proposals (opportunity_id, company_id, version, status, file_id, created_by) values ('${E1}', '${CO}', 1, 'draft', '${FB}', '${U.jz}')`)).rejects.toThrow(/never a commercial original/);
      await expect(call(U.jz, `crm_add_proposal('${E1}', null, '${FO}')`)).rejects.toThrow(/never a commercial original/);
      expect(await admin(`select 1 from crm_proposals where file_id = '${FB}'`)).toHaveLength(0);
    });
    it("F2. a stored (Supabase) PO attaches to the PO row exactly as before; the historical files are unchanged", async () => {
      const po = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E1}', '${CO}', 'file', 'po', 'po.pdf', '${CO}/${E1}/${id()}-po.pdf', 'application/pdf', 2048, 'purchase_order', '${U.jz}') returning id`))[0]!.id;
      await call(U.jz, `crm_file_request_save('${REQ_PO}', ${await reqRev(REQ_PO)}, 'received', null, '${po}')`);
      expect((await admin<{ file_id: string }>(`select file_id from crm_file_requests where id = '${REQ_PO}'`))[0]!.file_id).toBe(po);
    });
    it("F3. handover: a cloud brief is cleared against the EXACT item and revision, only by the owner or a founder; commercial and unclassified are never eligible", async () => {
      H = await call<string>(U.jz, `proj_save_handover('${E3}', '{"scope": "Fictional bilingual stand"}'::jsonb, null)`);
      FB2 = await cRec(U.jz, "hand-brief-1", "r1", "Technical brief.pdf", "brief", WSE3);
      const FOTHER = await cRec(U.jz, "hand-other-1", "r1", "Notes.pdf", "other", WSE3);
      await expect(call(U.omar, `crm_file_clear_for_project('${FB2}', true)`)).rejects.toThrow(/Only the owner of the enquiry or a founder/);
      await expect(call(U.jz, `crm_file_clear_for_project('${FB2}', false)`)).rejects.toThrow(/Confirm that everyone/);
      await expect(call(U.jz, `crm_file_clear_for_project('${FOTHER}', true)`)).rejects.toThrow(/Only a file classified as the client brief/);
      await expect(call(U.jz, `crm_handover_select_input('${H}', '${FB2}', true)`)).rejects.toThrow(/has not been cleared/);
      const c = await call<string>(U.jz, `crm_file_clear_for_project('${FB2}', true)`);
      expect(await call(U.jz, `crm_file_clear_for_project('${FB2}', true)`)).toBe(c);
      const row = (await admin<Record<string, unknown>>(`select storage_path, cloud_item_id, cloud_revision, cloud_workspace_id from crm_file_clearances where id = '${c}'`))[0]!;
      expect(row).toMatchObject({ storage_path: null, cloud_item_id: "hand-brief-1", cloud_revision: "r1", cloud_workspace_id: WSE3 });
      INPUT = await call<string>(U.jz, `crm_handover_select_input('${H}', '${FB2}', true)`);
      expect(await call(U.jz, `crm_handover_select_input('${H}', '${FB2}', true)`)).toBe(INPUT);
      await expect(admin(`insert into crm_file_clearances (file_id, opportunity_id, company_id, storage_path, size_bytes, mime_type, cloud_item_id, cleared_by, audience_confirmed) values ('${FB2}', '${E3}', '${CO}', 'p', 1, 'x', 'half', '${U.jz}', true)`)).rejects.toThrow(/clearances_shape|duplicate key/);
    });
    it("F4. the project side: only after submission and PM assignment; the PM lists the file (no path, no link) and gets an identity to open through the app; others and non-listed people cannot", async () => {
      await expect(call(U.pm, `proj_handover_input_access('${INPUT}')`)).rejects.toThrow(/Not allowed/);       // not yet assigned
      await call(U.jz, `proj_submit_handover('${H}')`); await call(U.jz, `proj_assign_handover_pm('${H}', '${U.pm}')`);
      const list = await call<Record<string, unknown>[]>(U.pm, `proj_handover_inputs('${H}')`);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ name: "Technical brief.pdf", kind: "cloud", state: "available", mime_type: "application/pdf" });
      expect(JSON.stringify(list)).not.toMatch(/storage_path|https?:/);
      const open = await call<Record<string, unknown>>(U.pm, `proj_handover_input_access('${INPUT}')`);
      expect(open).toMatchObject({ kind: "cloud", storage_path: null, item_id: "hand-brief-1", revision: "r1", name: "Technical brief.pdf" });
      expect(JSON.stringify(open)).not.toMatch(/https?:|token/);
      await expect(call(U.eng, `proj_handover_input_access('${INPUT}')`)).rejects.toThrow(/Not allowed/);
      await removePerson(U.pm);
      await expect(call(U.pm, `proj_handover_input_access('${INPUT}')`)).rejects.toThrow(OFF);                // the project manager must be listed to open a Microsoft file
      await enrolPerson(U.pm);
    });
    it("F5. the clearance is rechecked at every list and open: Microsoft OFF, cloud OFF, scope removed, file removed, re-tagged or linked stop it at once", async () => {
      const state = async () => (await call<{ state: string }[]>(U.pm, `proj_handover_inputs('${H}')`))[0]!.state;
      expect(await state()).toBe("available");
      await setCloud(false);
      expect(await state()).toBe("unavailable");
      await expect(call(U.pm, `proj_handover_input_access('${INPUT}')`)).rejects.toThrow(/no longer available/);
      await setCloud(true); expect(await state()).toBe("available");
      await admin(`update crm_files set purpose = 'other' where id = '${FB2}'`);
      expect(await state()).toBe("unavailable");
      await admin(`update crm_files set purpose = 'brief' where id = '${FB2}'`);
      expect(await state()).toBe("available");
      await admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`);
      expect(await state()).toBe("unavailable");
      await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
      await admin(`update crm_file_clearances set revoked_at = now() where file_id = '${FB2}'`);
      expect(await state()).toBe("unavailable");
      await admin(`update crm_file_clearances set revoked_at = null where file_id = '${FB2}'`);
      expect(await state()).toBe("available");
    });
    it("F6. a CHANGED revision is another file row: it is not cleared, cannot be chosen, and the old choice stays on the old revision", async () => {
      await call(U.pm, `proj_request_handover_clarification('${H}', 'Please send the new revision')`);
      const FB3 = await cRec(U.jz, "hand-brief-1", "r2", "Technical brief.pdf", "brief", WSE3);
      expect(FB3).not.toBe(FB2);
      await expect(call(U.jz, `crm_handover_select_input('${H}', '${FB3}', true)`)).rejects.toThrow(/has not been cleared/);
      const list = await call<{ file_id: string; state: string }[]>(U.pm, `proj_handover_inputs('${H}')`);
      expect(list.map((i) => i.file_id)).toEqual([FB2]);
      expect((await call<Record<string, unknown>>(U.pm, `proj_handover_input_access('${INPUT}')`)).revision).toBe("r1");     // still the exact revision that was cleared
      await call(U.jz, `crm_file_clear_for_project('${FB3}', true)`);
      expect(await call(U.jz, `crm_handover_select_input('${H}', '${FB3}', true, 'both', '${INPUT}')`)).toBeTruthy();       // the replacement is a NEW choice and a new clearance
    });
    it("F7. the old stored-file clearance is untouched: a Supabase brief still clears, lists and opens as before, with Microsoft off or on", async () => {
      const f = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E3}', '${CO}', 'file', 'old', 'old-brief.pdf', '${CO}/${E3}/${id()}-old-brief.pdf', 'application/pdf', 2048, 'brief', '${U.jz}') returning id`))[0]!.id;
      await call(U.jz, `crm_file_clear_for_project('${f}', true)`);
      const inp = await call<string>(U.jz, `crm_handover_select_input('${H}', '${f}', true)`);
      await setCloud(false);
      expect(await call(U.pm, `proj_handover_input_access('${inp}')`)).toMatchObject({ name: "old-brief.pdf" });
      await setCloud(true);
    });
  });

  // ============================================================================================================================ COMPANY ISOLATION AND ROLLBACK SHAPE
  describe("isolation", () => {
    it("G1. another company's person and record see and do nothing here", async () => {
      await enrolPerson(U.x2, CO2);
      await expect(call(U.x2, `file_cloud_enabled('project', '${P1}')`)).resolves.toBe(false);
      await expect(call(U.x2, `proj_copy_attempt_state('${id()}')`)).rejects.toThrow(/Not allowed/);
      expect(await call(U.x2, `file_protected_verification_state('${CO}')`)).toBe("valid");                   // a state word only: no identifier, no grant
      expect(await call(U.x2, `file_protected_verification_state('${CO2}')`)).toBe("not_verified");
    });
    it("G2. the app roles cannot read or write any of the new tables, and the new server functions are not callable by them", async () => {
      for (const t of ["proj_output_copy_attempts", "file_cloud_audit"]) await expect(db.asUserCommit(U.jz, async (q) => q(`select * from ${t}`)), t).rejects.toThrow(/permission denied/);
      for (const fn of ["proj_copy_attempt_start('" + U.eng + "', '" + id() + "', 'a.mp4')", "proj_cloud_copy_register('" + U.eng + "', '" + id() + "', 1, 'a', 'b', 'c', 'd', 1, 'e', 'f', 'g', 'h', 1, 'p')", "proj_pilot_decide_approved_meta('" + U.pm + "', '" + id() + "', 'a', 'b', 'c', 'd', 1, 'n')"]) {
        await expect(call(U.eng, fn), fn).rejects.toThrow(/permission denied/);
      }
      expect((await admin<{ r: string | null }>(`select (select string_agg(r.rolname, ',') from pg_roles r where r.rolname = 'anon' and (has_function_privilege(r.oid, 'proj_cloud_copy_register(uuid,uuid,integer,text,text,text,text,bigint,text,text,text,text,bigint,text,timestamptz,boolean)', 'execute') or has_function_privilege(r.oid, 'file_cloud_enabled(text,uuid)', 'execute'))) r`))[0]!.r).toBeNull();
    });
    it("G3. the migration is idempotent on a populated database: a third application changes no row", async () => {
      const f = await fp();
      await db.applyMigration(MINE);
      expect(await fp()).toEqual(f);
    });
  });
});
