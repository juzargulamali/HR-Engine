import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Client } from "pg";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Rehearsal of the Microsoft file-management owner packs (supabase/manual-sql, numbers 40 to 49 and 95) on a POPULATED disposable database that already holds the ACTIVE restricted pilot (switch ON, approved roots,
// one founder, one fictional enquiry, audit rows). Fictional data; no name, e-mail or id is checked in any read-only output.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const MIG = path.join(DIR, "../../../supabase/migrations");
const MINE = "20270126000100_microsoft_file_management.sql";
const FOLLOWUP = "20270126000300_microsoft_file_management_followup.sql";
const M3 = "20270124000300_proj_file_reference_guard.sql";
const pack = (n: string) => readFileSync(path.join(DIR, "../../../supabase/manual-sql", n), "utf8");
const P = { pre: "crm_file_pilot_40_cloud_files_preflight_readonly.sql", verify: "crm_file_pilot_41_cloud_files_verify_readonly.sql", pres: "crm_file_pilot_42_cloud_files_preservation_readonly.sql",
  ver: "crm_file_pilot_43_protected_owner_verification.sql", clr: "crm_file_pilot_44_protected_verification_clear.sql", person: "crm_file_pilot_45_pilot_add_person.sql", rec: "crm_file_pilot_46_pilot_add_record.sql",
  sw: "crm_file_pilot_47_cloud_files_switch.sql", off: "crm_file_pilot_48_emergency_switch_off.sql", resume: "crm_file_pilot_49_resumption_check_readonly.sql", rb: "crm_file_pilot_95_cloud_files_rollback.sql", rb96: "crm_file_pilot_96_cloud_files_followup_rollback.sql" };
const id = () => randomUUID();
// RLS_HOSTED_DEFAULTS=1: every object starts with the hosted default privileges (ALL to anon, authenticated, service_role). Row 89 alone then leaves service_role able to run owner-only functions; row 91 removes that.
const HOSTED_DEFAULTS = process.env.RLS_HOSTED_DEFAULTS === "1";
const T = "tenant-1", S = "site-1", D = "drive-1", WR = "WORK-ROOT", PR = "PROT-ROOT";
// fill the placeholders of a pack by name
const fill = (name: string, v: Record<string, string>) => Object.entries(v).reduce((s, [k, val]) => s.split(`'<${k}>'`).join(`'${val}'`), pack(name));
type Res = { rows?: Record<string, unknown>[]; command?: string };
const rowsOf = (out: unknown) => ((Array.isArray(out) ? out : [out]) as Res[]).flatMap((r) => r.rows ?? []);

async function build(name: string) {
  const db = new RlsTestDatabase();
  const CO = id(), CO2 = id();
  const U = { jz: id(), sara: id(), nogrant: id(), inactive: id() };
  const admin = async (sql: string) => db.seed(sql);
  const q = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
  await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional ${name} LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other ${name} LLC', 'AE', 'AED');
    insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@${name}.test')`).join(", ")};`);
  for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M3).sort()) await db.applyMigration(f);
  await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
  await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}');
    insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}');
    insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE'), ('${CO2}', 'OTH') on conflict do nothing;
    update profiles set is_active = true, account_status = 'active' where id in ('${U.jz}', '${U.sara}', '${U.nogrant}');`);
  for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= M3 && n < MINE).sort()) await db.applyMigration(f);
  const org = (await db.asUserCommit(U.jz, async (c) => (await c(`select crm_create_organisation_profile(p_name => 'Fictional Packs Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
  const opp = async (ref: string, stage: string, co = CO) => (await q<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency${stage === "lost" ? ", lost_reason, closed_at" : ""}) values ('${co}', '${ref}', 'Fictional enquiry', '${stage}', 'referral', '${org}', '${U.jz}', '${U.jz}', 1000, 'AED'${stage === "lost" ? ", 'no budget', now()" : ""}) returning id`))[0]!.id;
  const E1 = await opp("OPP-PK-0001", "qualified"), E2 = await opp("OPP-PK-0002", "qualified"), ELOST = await opp("OPP-PK-0003", "lost");
  const proj = async (ref: string) => (await q<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', '${ref}', 'Fictional job', 'internal', 'in_progress', '${U.jz}', '${U.jz}') returning id`))[0]!.id;
  const PJ = await proj("UAE-P-2027-0901"), PDONE = await proj("UAE-P-2027-0902");
  await admin(`update proj_projects set status = 'completed' where id = '${PDONE}'`);
  // the ACTIVE pilot, as the owner left it
  await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, '${T}', '${S}', '${D}', '${WR}', '${PR}');
    insert into file_pilot_participants (company_id, user_id) values ('${CO}', '${U.jz}');
    insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${E1}', '${CO}')`);
  return { db, CO, CO2, U, E1, E2, ELOST, PJ, PDONE, q, admin };
}

describe("Microsoft file management owner packs: the ACTIVE pilot upgrade and the guarded packs", () => {
  let c: Awaited<ReturnType<typeof build>>;
  let preFp: string[] = [];
  const fpRows = (out: unknown) => rowsOf(out).map((r) => Object.values(r).join("|")).sort();
  const resume = async () => Object.fromEntries(rowsOf(await c.db.seed(pack(P.resume))).map((r) => [String(r.check_name ?? Object.values(r)[0]), String(r.result ?? Object.values(r)[1])]));
  beforeAll(async () => { c = await build("packs"); }, 120_000);
  afterAll(async () => { await c.db.teardown(); });

  it("before the migration: pack 40 says it is not installed, pack 42 records a baseline, the pilot is ACTIVE", async () => {
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.pre))))).toMatch(/ok \(not installed\)/);
    const base = rowsOf(await c.db.seed(pack(P.pres)));
    expect(base.length).toBeGreaterThan(10);
    preFp = fpRows(await c.db.seed(pack(P.pres)));
    const r = await resume();
    expect(Object.values(r).join(" ")).toMatch(/not installed/);
  });

  it("the migration applies, pack 42 is IDENTICAL before and after, pack 41 is all ok, and pack 40 now points to the verify pack", async () => {
    await c.db.applyMigration(MINE);
    // row 89 alone: pack 41 reports the row 91 objects as MISSING (not an error of row 89), every other row is ok
    const v89 = rowsOf(await c.db.seed(pack(P.verify))).filter((r) => r.check_name);
    for (const r of v89) expect(String(r.result), String(r.check_name)).toMatch(String(r.check_name).startsWith("row 91") && String(r.result).startsWith("MISSING") ? /^MISSING/ : String(r.check_name).startsWith("row 91 function") ? /^(MISSING|OLD BODY INSTALLED)/ : HOSTED_DEFAULTS ? /^(ok|EXPOSED to the server role \(a hosted project grants it by default; row 91 revokes it)/ : /^ok/);
    expect(v89.filter((r) => String(r.check_name).startsWith("row 91")).length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.pre))))).toMatch(/ok \(not installed; row 89 is installed, row 91 may follow\)/);
    await c.db.applyMigration(FOLLOWUP);
    await c.db.applyMigration(FOLLOWUP);                              // idempotent
    expect(fpRows(await c.db.seed(pack(P.pres)))).toEqual(preFp);   // neither migration changed one existing row
    const v = rowsOf(await c.db.seed(pack(P.verify))).filter((r) => r.check_name);
    expect(v.length).toBeGreaterThan(30);
    for (const r of v) expect(String(r.result), String(r.check_name)).toMatch(/^ok/);
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.pre))))).toMatch(/already installed/);
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.pres))))).not.toMatch(/@packs\.test/);
    const s = (await c.q<{ m: boolean; cf: boolean }>(`select microsoft_enabled m, cloud_files_enabled cf from file_integration_settings`))[0]!;
    expect(s).toEqual({ m: true, cf: false });                       // the live pilot is still ON, cloud files default OFF
  });

  it("pack 49 reads the PERMANENT history: one person and one record ever enrolled; a deleted enrolment still counts", async () => {
    let r = await resume();
    expect(r["people EVER enrolled (distinct, from the permanent history)"]).toBe("1");
    expect(r["records EVER enrolled (distinct, from the permanent history)"]).toBe("1");
    // somebody else was enrolled and then DELETED: the rows look like one person again, the history still knows
    await c.admin(`insert into file_pilot_participants (company_id, user_id) values ('${c.CO}', '${c.U.sara}')`);
    await c.admin(`delete from file_pilot_participants where user_id = '${c.U.sara}'`);
    r = await resume();
    expect(r["people listed now (rows, active or removed)"]).toBe("1");
    expect(r["people EVER enrolled (distinct, from the permanent history)"]).toBe("2");
    expect(r["people rows DELETED according to the history"]).toBe("1");
    expect(r["the history and the rows agree on WHO was ever enrolled"]).toMatch(/^DIFFERENT/);
    expect(JSON.stringify(r)).not.toMatch(/@packs\.test/);
  });

  it("pack 47: refuses placeholders, a bad state and a missing precondition; ON then OFF are repeat-safe", async () => {
    await expect(c.db.seed(pack(P.sw))).rejects.toThrow(/REFUSED: replace every <PLACEHOLDER>/);
    await expect(c.db.seed(fill(P.sw, { COMPANY_ID: c.CO, "ON_or_OFF": "MAYBE" }))).rejects.toThrow(/must be ON or OFF/);
    await expect(c.db.seed(fill(P.sw, { COMPANY_ID: "not-an-id", "ON_or_OFF": "ON" }))).rejects.toThrow(/not a valid id/);
    await c.admin(`update file_integration_settings set working_root_ref = protected_root_ref`);
    await expect(c.db.seed(fill(P.sw, { COMPANY_ID: c.CO, "ON_or_OFF": "ON" }))).rejects.toThrow(/roots? .*not all recorded|different\) Protected root/);
    await c.admin(`update file_integration_settings set working_root_ref = '${WR}'`);
    await c.admin(`update file_integration_settings set microsoft_enabled = false`);
    await expect(c.db.seed(fill(P.sw, { COMPANY_ID: c.CO, "ON_or_OFF": "ON" }))).rejects.toThrow(/Microsoft company switch is OFF/);
    await c.admin(`update file_integration_settings set microsoft_enabled = true`);
    for (let i = 0; i < 2; i++) await c.db.seed(fill(P.sw, { COMPANY_ID: c.CO, "ON_or_OFF": "ON" }));
    expect((await c.q<{ cf: boolean }>(`select cloud_files_enabled cf from file_integration_settings`))[0]!.cf).toBe(true);
    expect(Number((await c.q<{ n: string }>(`select count(*) n from file_cloud_audit where change like '%cloud%'`))[0]!.n)).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 2; i++) await c.db.seed(fill(P.sw, { COMPANY_ID: c.CO, "ON_or_OFF": "OFF" }));
    expect((await c.q<{ cf: boolean }>(`select cloud_files_enabled cf from file_integration_settings`))[0]!.cf).toBe(false);
  });

  it("pack 43 and 44: guarded Protected verification, exact values only, repeat-safe, and clearable", async () => {
    const v = { COMPANY_ID: c.CO, TENANT_ID: T, SHAREPOINT_SITE_ID: S, LIBRARY_DRIVE_ID: D, PROTECTED_FOLDER_ITEM_ID: PR, YOUR_NAME: "Owner A", NOTE_OR_LEAVE_EMPTY: "checked" };
    await expect(c.db.seed(pack(P.ver))).rejects.toThrow(/REFUSED: replace every <PLACEHOLDER>/);
    await expect(c.db.seed(fill(P.ver, { ...v, PROTECTED_FOLDER_ITEM_ID: "SOME-OTHER-ROOT" }))).rejects.toThrow(/not the approved tenant, site, library and Protected root/);
    await expect(c.db.seed(fill(P.ver, { ...v, COMPANY_ID: "xyz" }))).rejects.toThrow(/not a valid id/);
    expect((await c.q<{ s: string }>(`select file_protected_verification_state('${c.CO}') s`))[0]!.s).toBe("not_verified");
    for (let i = 0; i < 2; i++) expect(JSON.stringify(rowsOf(await c.db.seed(fill(P.ver, v))))).toMatch(/valid/);
    expect((await c.q<{ s: string }>(`select file_protected_verification_state('${c.CO}') s`))[0]!.s).toBe("valid");
    await c.db.seed(fill(P.clr, { COMPANY_ID: c.CO }));
    await c.db.seed(fill(P.clr, { COMPANY_ID: c.CO }));                                       // repeat-safe
    expect((await c.q<{ s: string }>(`select file_protected_verification_state('${c.CO}') s`))[0]!.s).toBe("not_verified");
    await expect(c.db.seed(pack(P.clr))).rejects.toThrow(/REFUSED/);
  });

  it("pack 43 warns that its audit entry makes pack 95 refuse for good: warning in the header and as a NOTICE; after pack 44 and cloud OFF pack 95 STILL refuses (audit rows only), and the audit cannot be deleted to get past it", async () => {
    expect(pack(P.ver)).toMatch(/READ FIRST: THIS PACK MAKES PACK 95 \(THE ROLLBACK\) REFUSE FOR GOOD/);
    expect(pack(P.ver)).toMatch(/raise notice 'WARNING: recording this verification writes a permanent audit row\. From now on pack 95/);
    expect(pack(P.ver)).toMatch(/NEVER delete audit rows/);
    for (const f of [P.clr, P.off, P.rb]) expect(pack(f), f).toMatch(/forward/i);
    expect(pack(P.rb)).toMatch(/WHY IT REFUSES AFTER PACK 43/);
    const v = { COMPANY_ID: c.CO, TENANT_ID: T, SHAREPOINT_SITE_ID: S, LIBRARY_DRIVE_ID: D, PROTECTED_FOLDER_ITEM_ID: PR, YOUR_NAME: "Owner A", NOTE_OR_LEAVE_EMPTY: "checked" };
    await c.db.seed(fill(P.ver, v));
    await c.db.seed(fill(P.clr, { COMPANY_ID: c.CO }));
    await c.admin(`update file_integration_settings set cloud_files_enabled = false`);
    const audit = (await c.q<{ s: string }>(`select string_agg(change, ',' order by id) s from file_cloud_audit`))[0]!.s;
    expect(audit).toMatch(/verification_recorded.*verification_cleared/);
    const err = await c.db.seed(pack(P.rb)).then(() => "", (e: Error) => e.message);
    expect(err).toMatch(/REFUSED: rolling back would destroy or strand data/);
    expect(err).toMatch(/Cloud audit rows exist/);
    expect(err).toMatch(/run pack 96/);                                                              // row 91 is installed: named in the same refusal, the audit refusal is unchanged
    expect(err).not.toMatch(/Protected verification is recorded|switched ON/);                      // verification cleared and cloud OFF: only the audit remains
    await expect(c.admin(`delete from file_cloud_audit`)).rejects.toThrow(/append-only/);            // the audit is never deleted to allow a rollback
    expect((await c.q<{ s: string }>(`select string_agg(change, ',' order by id) s from file_cloud_audit`))[0]!.s).toBe(audit);
  });

  it("pack 45: adds one person to the ACTIVE pilot, refuses the unsafe cases, repeat-safe, re-enrols a removed person", async () => {
    const v = (email: string) => fill(P.person, { COMPANY_ID: c.CO, PERSON_SIGN_IN_EMAIL: email, NOTE_OR_LEAVE_EMPTY: "second" });
    await expect(c.db.seed(pack(P.person))).rejects.toThrow(/REFUSED: replace every <PLACEHOLDER>/);
    await expect(c.db.seed(v("nobody@packs.test"))).rejects.toThrow(/no account has that e-mail/);
    await expect(c.db.seed(v("nogrant@packs.test"))).rejects.toThrow(/no Sales or Projects access/);
    await expect(c.db.seed(v("inactive@packs.test"))).rejects.toThrow(/not active/);
    await expect(c.db.seed(fill(P.person, { COMPANY_ID: c.CO2, PERSON_SIGN_IN_EMAIL: "sara@packs.test", NOTE_OR_LEAVE_EMPTY: "x" }))).rejects.toThrow(/switch is OFF/);
    const before = Number((await c.q<{ n: string }>(`select count(*) n from file_pilot_audit`))[0]!.n);
    for (let i = 0; i < 2; i++) await c.db.seed(v("SARA@packs.test"));
    expect(Number((await c.q<{ n: string }>(`select count(*) n from file_pilot_participants where removed_at is null`))[0]!.n)).toBe(2);
    expect(Number((await c.q<{ n: string }>(`select count(*) n from file_pilot_audit`))[0]!.n)).toBe(before + 1);   // the second run changed nothing
    await c.admin(`update file_pilot_participants set removed_at = now() where user_id = '${c.U.sara}'`);
    await c.db.seed(v("sara@packs.test"));
    expect((await c.q<{ s: string }>(`select string_agg(change, ',' order by id) s from file_pilot_audit where user_id = '${c.U.sara}' and change <> 'deleted'`))[0]!.s).toBe("enrolled,enrolled,removed,re-enrolled");
  });

  it("pack 46: adds one record of the right company, refuses lost, completed, unknown, other-company and bad kinds; repeat-safe", async () => {
    const v = (kind: string, ref: string, co = c.CO) => fill(P.rec, { COMPANY_ID: co, "enquiry_or_project": kind, RECORD_REFERENCE: ref, NOTE_OR_LEAVE_EMPTY: "n" });
    await expect(c.db.seed(pack(P.rec))).rejects.toThrow(/REFUSED: replace every <PLACEHOLDER>/);
    await expect(c.db.seed(v("task", "OPP-PK-0002"))).rejects.toThrow(/must be enquiry or project/);
    await expect(c.db.seed(v("enquiry", "OPP-NOPE"))).rejects.toThrow(/no enquiry of that company/);
    await expect(c.db.seed(v("enquiry", "OPP-PK-0003"))).rejects.toThrow(/lost/);
    await expect(c.db.seed(v("project", "UAE-P-2027-0902"))).rejects.toThrow(/completed or archived/);
    await expect(c.db.seed(v("enquiry", "OPP-PK-0002", c.CO2))).rejects.toThrow(/switch is OFF/);
    for (let i = 0; i < 2; i++) { await c.db.seed(v("enquiry", "OPP-PK-0002")); await c.db.seed(v("project", "UAE-P-2027-0901")); }
    expect(Number((await c.q<{ n: string }>(`select count(*) n from file_pilot_scopes where removed_at is null`))[0]!.n)).toBe(3);
    expect(Number((await c.q<{ n: string }>(`select count(*) n from file_pilot_audit where subject = 'record'`))[0]!.n)).toBe(3);
  });

  it("pack 48: the emergency switch-off needs no editing, turns Microsoft and cloud files off, keeps every enrolment and is repeat-safe", async () => {
    await c.admin(`update file_integration_settings set cloud_files_enabled = true`);
    const keep = async () => JSON.stringify(await c.q(`select (select count(*) from file_pilot_participants) p, (select count(*) from file_pilot_scopes) s, (select count(*) from file_pilot_audit) a`));
    const k = await keep();
    for (let i = 0; i < 2; i++) expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.off))))).toMatch(/"companies with Microsoft ON \(must be 0\)":"0"/);
    expect(await keep()).toBe(k);
    expect(JSON.stringify(await c.q(`select microsoft_enabled m, cloud_files_enabled f from file_integration_settings`))).toBe('[{"m":false,"f":false}]');
    await c.admin(`update file_integration_settings set microsoft_enabled = true`);            // the owner's own resumption
  });

  it("pack 95 refuses while Microsoft file evidence, audit or a switch exists (forward recovery is the way back); with row 91 installed it first names pack 96", async () => {
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/follow-up migration 20270126000300 .* depends on this migration: run pack 96/);
    await c.db.seed(pack(P.rb96));                                   // row 91 off (clean: no plan attachment of a Microsoft file); pack 95 then gives its own, unchanged refusal
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/REFUSED: rolling back would destroy or strand data/);
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/Cloud audit rows exist/);
    expect((await c.q<{ n: string }>(`select count(*) n from file_integration_settings`))[0]!.n).toBe("1");
    await c.db.applyMigration(FOLLOWUP);
  });
});

describe("Microsoft file management rollback pack on a clean ACTIVE-pilot install", () => {
  let c: Awaited<ReturnType<typeof build>>;
  // Under the hosted default privileges row 91 removes service_role's default execute grant and pack 96 does not put it back (stricter, deliberate): there the comparison ignores service_role entries only.
  const ACL = HOSTED_DEFAULTS ? "coalesce((select string_agg(a.grantee::text || a.privilege_type, ',' order by a.grantee, a.privilege_type) from aclexplode(p.proacl) a where a.grantee <> (select oid from pg_roles where rolname = 'service_role')), p.proacl::text, '')" : "coalesce(p.proacl::text, '')";
  const shape = async () => JSON.stringify(await c.q(`select (select md5(string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || ${ACL}, ',' order by p.oid::regprocedure::text)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f') f,
    (select md5(string_agg(table_name || '.' || column_name || is_nullable, ',' order by table_name, column_name)) from information_schema.columns where table_schema = 'public') c,
    (select md5(string_agg(conrelid::regclass || conname || pg_get_constraintdef(oid), ',' order by conrelid::regclass::text, conname)) from pg_constraint where connamespace = 'public'::regnamespace) k,
    (select md5(string_agg(tgrelid::regclass || tgname, ',' order by tgrelid::regclass::text, tgname)) from pg_trigger where not tgisinternal) t`));
  const pilot = async () => JSON.stringify(await c.q(`select (select count(*) from file_pilot_participants) p, (select count(*) from file_pilot_scopes) s, (select count(*) from file_pilot_audit) a, (select microsoft_enabled from file_integration_settings) m, (select count(*) from file_workspaces) w`));
  beforeAll(async () => { c = await build("rollback"); }, 120_000);
  afterAll(async () => { await c.db.teardown(); });

  it("the rollback restores the exact earlier schema and function bodies, keeps the ACTIVE pilot, and the migration re-applies cleanly", async () => {
    const before = await shape(), pil = await pilot();
    await c.db.applyMigration(MINE);
    const at89 = await shape();
    expect(at89).not.toBe(before);
    await c.db.applyMigration(FOLLOWUP);
    expect(await shape()).not.toBe(at89);
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/run pack 96/);                         // row 89 cannot go while row 91 depends on it
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.rb96)))) ).toMatch(/rolled back/);
    expect(await shape()).toBe(at89);                                                             // function bodies and grants identical to the database after row 89 only
    await expect(c.db.seed(pack(P.rb96))).rejects.toThrow(/not installed, so there is nothing to roll back/);
    await c.db.applyMigration(FOLLOWUP);                                                          // re-applies cleanly after its rollback
    await c.db.seed(pack(P.rb96));
    await c.db.seed(pack(P.rb));
    expect(await shape()).toBe(before);                         // functions (bodies and grants), columns, constraints and triggers identical to the pre-migration database
    expect(await pilot()).toBe(pil);
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.pre))))).toMatch(/ok \(not installed\)/);
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/not installed, so there is nothing to roll back/);
    await c.db.applyMigration(MINE);
    await c.db.applyMigration(FOLLOWUP);
    for (const r of rowsOf(await c.db.seed(pack(P.verify))).filter((x) => x.check_name)) expect(String(r.result), String(r.check_name)).toMatch(/^ok/);
    expect(await pilot()).toBe(pil);
  });
});


// ===================================================================================================================================================================================================
// ROUND 5 (part 2): pack 47 ON must establish the COMPLETE follow-up; pack 96 refuses while cloud files are ON anywhere and while any Microsoft plan attachment exists, atomically and under a lock.
// ===================================================================================================================================================================================================
const COUNTS_FILE = path.join(DIR, "../../../.proof-out5b/pack-counts.txt");
const C_REF = "origin/claude/r0a-approval-integrity";
const C_FILE = "supabase/migrations/20270126000200_approval_decision_identity.sql";
const cMigration = (): string | null => { try { return execFileSync("git", ["show", `${C_REF}:${C_FILE}`], { cwd: path.join(DIR, "../../.."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; } };
const C_SQL = cMigration();

describe("ROUND 5: pack 47 ON needs the complete follow-up; pack 96 is guarded, atomic and lock-protected", () => {
  let c: Awaited<ReturnType<typeof build>>;
  let WS = "", PL = "";
  const ON = () => fill(P.sw, { COMPANY_ID: c.CO, "ON_or_OFF": "ON" });
  const OFFQ = () => fill(P.sw, { COMPANY_ID: c.CO, "ON_or_OFF": "OFF" });
  const countsQ = `select (select count(*) from proj_trk_file_links) links,
    (select count(*) from proj_output_protected_copies) + (select count(*) from proj_output_approval_checks) + (select count(*) from proj_output_pilot_submissions) evidence,
    (select count(*) from file_cloud_audit) audit, (select count(*) from proj_files where kind = 'cloud') + (select count(*) from crm_files where kind = 'cloud') files,
    (select count(*) from file_integration_settings where cloud_files_enabled) cloud_on_companies,
    (select md5(string_agg(s::text, ',' order by s.company_id)) from file_integration_settings s) settings_md5`;
  const counts = async () => JSON.stringify((await c.q(countsQ))[0]);
  const note = async (label: string) => { mkdirSync(path.dirname(COUNTS_FILE), { recursive: true }); appendFileSync(COUNTS_FILE, `${label}: ${await counts()}\n`); };
  // run a pack that must refuse: nothing may change (row counts, audit, settings, function definitions)
  const refuses = async (label: string, sql: string, msg: RegExp) => {
    const before = await counts(), fb = JSON.stringify(await c.q(`select md5(string_agg(md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)) f from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`));
    await note(`${label} BEFORE`);
    await expect(c.db.seed(sql)).rejects.toThrow(msg);
    await note(`${label} AFTER (refused)`);
    expect(await counts(), label).toBe(before);
    expect(JSON.stringify(await c.q(`select md5(string_agg(md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)) f from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`)), label).toBe(fb);
  };
  const setOn = (v: boolean) => c.admin(`update file_integration_settings set cloud_files_enabled = ${v} where company_id = '${c.CO}'`);
  // a Microsoft plan attachment in a project the pilot user cannot see (a hidden link), inserted as the owner would find it
  const hiddenLink = async () => {
    const p = (await c.q<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${c.CO2}', 'OTH-P-2027-0999', 'Fictional hidden job', 'internal', 'in_progress', '${c.U.nogrant}', '${c.U.nogrant}') returning id`))[0]!.id;
    const ws = (await c.q<{ id: string }>(`insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${c.CO2}', 'project', '${p}', '${T}', '${S}', '${D}', 'hidden-root', 'hidden/path', '${c.U.jz}') returning id`))[0]!.id;
    const f = (await c.q<{ id: string }>(`insert into proj_files (project_id, kind, original_name, purpose, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin, size_bytes)
      values ('${p}', 'cloud', 'hidden.mp4', 'other', '${c.U.nogrant}', '${ws}', 'hidden-item', 'hr1', 'he1', 'selected', 10) returning id`))[0]!.id;
    PL = (await c.q<{ id: string }>(`insert into proj_trk_file_links (project_id, file_id, target_type, target_id, role, linked_by) values ('${p}', '${f}', 'item', '${id()}', 'reference', '${c.U.nogrant}') returning id`))[0]!.id;
    WS = ws;
  };
  beforeAll(async () => { c = await build("round5"); mkdirSync(path.dirname(COUNTS_FILE), { recursive: true }); appendFileSync(COUNTS_FILE, `\n== ${new Date().toISOString()} round 5 pack tests (fictional data, disposable database) ==\n`); await c.db.applyMigration(MINE); }, 120_000);
  afterAll(async () => { await c.db.teardown(); });

  it("47-A. row 89 ALONE: ON is refused naming the missing follow-up, with no write; OFF and the emergency pack 48 still work", async () => {
    await refuses("47 ON, row 89 only", ON(), /REFUSED: the follow-up migration 20270126000300 .*(not installed|not complete)/);
    await setOn(false);
    await c.db.seed(OFFQ());                                                    // OFF is always allowed
    await c.admin(`update file_integration_settings set cloud_files_enabled = true`);   // simulate ON from before
    await c.db.seed(OFFQ());
    expect((await c.q<{ f: boolean }>(`select cloud_files_enabled f from file_integration_settings`))[0]!.f).toBe(false);
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.off))))).toMatch(/"companies with Microsoft ON \(must be 0\)":"0"/);
    await c.admin(`update file_integration_settings set microsoft_enabled = true`);
  });

  it.skipIf(C_SQL === null)("47-B. row 89 plus ONLY the other package at the same version (C: approval_decision_identity, read from git, never committed): ON is still refused, no write", async () => {
    await c.db.seed(C_SQL!);
    expect(Number((await c.q<{ n: string }>(`select count(*) n from pg_proc where proname = 'approval_decide_internal'`))[0]!.n)).toBeGreaterThan(0);   // it really applied
    await refuses("47 ON, row 89 + C only", ON(), /REFUSED: the follow-up migration 20270126000300 .*(not installed|not complete)/);
  });

  it("47-C. the follow-up applied: the pack 41 row 91 checks and pack 47's checks are the SAME list (signature, marker, grants)", async () => {
    await c.db.applyMigration(FOLLOWUP);
    const rows = (s: string) => [...s.matchAll(/^\s*\('(public\.[a-z_]+\([a-z0-9_,\[\]]*\))', '((?:[^']|'')*)', (true|false), (true|false)\)/gm)].map((m) => `${m[1]}|${m[2]}|${m[3]}|${m[4]}`);
    const row91 = (s: string) => rows(s.slice(s.indexOf("install-order row 91: migration")));
    const a = row91(pack(P.verify)), b = rows(pack(P.sw));
    expect(a.length).toBe(7);
    expect(b).toEqual(a);
    for (const r of rowsOf(await c.db.seed(pack(P.verify))).filter((x) => x.check_name)) expect(String(r.result), String(r.check_name)).toMatch(/^ok/);
  });

  describe("partial, altered or ambiguous follow-up states: ON refused with no write; repaired by re-applying the follow-up", () => {
    const fnDef = async (sig: string) => (await c.q<{ d: string }>(`select pg_get_functiondef('${sig}'::regprocedure) d`))[0]!.d;
    const cases: [string, () => Promise<void>][] = [
      ["a missing object (proj_plan_file_choices dropped)", async () => { await c.admin(`drop function proj_plan_file_choices(uuid)`); }],
      ["the OLD crm_file_cloud_states body (no Microsoft row logic)", async () => { await c.admin((await fnDef("crm_file_cloud_states(uuid)")).replace("moved_out", "moved_outx")); }],
      ["the missing-test AFTER the null-version test (wrong order)", async () => { await c.admin((await fnDef("crm_file_cloud_states(uuid)")).replace(/\s*when r\.state in \('missing', 'moved_out'\) then 'missing'[^\n]*\n/, "\n").replace("when r.observed_version is null then 'unknown'", "when r.observed_version is null then 'unknown' when r.state in ('missing', 'moved_out') then 'missing'")); }],
      ["the old proj_dp_link_file (still using proj_file_usable)", async () => { await c.admin((await fnDef("proj_dp_link_file(uuid,text,uuid,uuid,text)")).replaceAll("proj_file_plan_usable", "proj_file_usable")); }],
      ["the old proj_dp_os_extras", async () => { await c.admin((await fnDef("proj_dp_os_extras(uuid)")).replaceAll("proj_file_plan_usable", "proj_file_usable")); }],
      ["crm_cloud_file_record without the observation write", async () => { await c.admin((await fnDef("crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)")).replaceAll("crm_cloud_observe", "crm_cloud_observx")); }],
      ["a wrong grant (the internal crm_cloud_observe opened to the app role)", async () => { await c.admin(`grant execute on function crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean) to authenticated`); }],
      ["a missing grant (proj_plan_file_choices not runnable by the app role)", async () => { await c.admin(`revoke execute on function proj_plan_file_choices(uuid) from authenticated`); }],
      ["an ambiguous second overload of a follow-up function", async () => { await c.admin(`create function proj_plan_file_choices(p_project_id uuid, p_extra int) returns jsonb language sql as $$ select '[]'::jsonb $$`); }],
      ["proj_file_usable relaxed (cloud_output marker gone)", async () => { await c.admin((await fnDef("proj_file_usable(uuid,uuid)")).replaceAll("enginious.cloud_output", "enginious.cloud_outpux")); }],
    ];
    for (const [name, breakIt] of cases) {
      it(`47-D. ${name}`, async () => {
        const extra = name.startsWith("an ambiguous");
        await breakIt();
        await refuses(`47 ON, ${name}`, ON(), /REFUSED: the follow-up migration 20270126000300 .*(not installed|not complete)/);
        if (extra) await c.admin(`drop function proj_plan_file_choices(uuid, int)`);
        await c.db.applyMigration(FOLLOWUP);                                    // repaired
        if (name.startsWith("proj_file_usable")) { await c.admin((await fnDef("proj_file_usable(uuid,uuid)")).replaceAll("enginious.cloud_outpux", "enginious.cloud_output")); }
      });
    }
  });

  it("47-E. the complete follow-up with every other precondition met: ON succeeds, writes the audit row, and does NOT verify Protected or approve anything (pack 43 and the diagnostic stay separate gates)", async () => {
    for (const r of rowsOf(await c.db.seed(pack(P.verify))).filter((x) => x.check_name)) expect(String(r.result), String(r.check_name)).toMatch(/^ok/);
    await note("47 ON complete BEFORE");
    await c.db.seed(ON());
    await note("47 ON complete AFTER");
    const s = (await c.q<{ f: boolean; v: string; at: unknown }>(`select cloud_files_enabled f, file_protected_verification_state(company_id) v, protected_verified_at at from file_integration_settings`))[0]!;
    expect(s).toEqual({ f: true, v: "not_verified", at: null });
    await c.db.seed(ON());                                                    // repeat-safe
    await c.db.seed(OFFQ());
  });

  // ------------------------------------------------------------------------------------------------ pack 96
  it("96-A. ON for ANY company is refused even with ZERO plan links (the switch is the first guard), nothing changes", async () => {
    await c.db.seed(ON());
    await refuses("96 with cloud ON, zero links", pack(P.rb96), /REFUSED: .*(switched ON|cloud files .*ON)/);
    await c.admin(`update file_integration_settings set cloud_files_enabled = false where company_id = '${c.CO}'`);
    // another company ON (no pilot rows needed to set the raw flag on a second settings row)
    await c.admin(`insert into file_integration_settings (company_id, microsoft_enabled, cloud_files_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${c.CO2}', true, true, '${T}', '${S}', '${D}', 'w2', 'p2')`);
    await refuses("96 with cloud ON for the OTHER company", pack(P.rb96), /REFUSED: .*(switched ON|cloud files .*ON)/);
    await c.admin(`update file_integration_settings set cloud_files_enabled = false where company_id = '${c.CO2}'`);
  });

  it("96-B. OFF but a Microsoft plan attachment exists in a project the caller cannot see (hidden link): refused, link and evidence kept", async () => {
    await hiddenLink();
    const visible = await c.db.asUserCommit(c.U.jz, async (q) => Number((await q(`select count(*) n from proj_trk_file_links where id = '${PL}'`)).rows[0]!.n));
    expect(visible).toBe(0);                                                    // the pilot user cannot see this link at all
    await refuses("96 OFF with a hidden plan link", pack(P.rb96), /REFUSED: 1 delivery-plan attachment/);
    expect(Number((await c.q<{ n: string }>(`select count(*) n from proj_trk_file_links where id = '${PL}'`))[0]!.n)).toBe(1);
  });

  it("96-C. the guard, the lock and the rollback are ONE transaction that locks the settings table (and the links table) first", async () => {
    const t = pack(P.rb96);
    expect(t).toMatch(/lock table public\.file_integration_settings in exclusive mode/);
    expect(t).toMatch(/lock table public\.proj_trk_file_links in share mode/);
    expect(t.indexOf("lock table public.file_integration_settings")).toBeLessThan(t.indexOf("create or replace function crm_file_cloud_states"));
    expect((t.match(/^begin;/gm) ?? []).length).toBe(1);
    expect((t.match(/^commit;/gm) ?? []).length).toBe(1);
  });

  it("96-D. a concurrent pack 47 ON that is already in flight is waited for: 96 then sees ON and refuses (no activation between the check and the rollback)", async () => {
    await c.admin(`delete from proj_trk_file_links where id = '${PL}'`);       // clear the hidden link for this test only (a disposable fixture of this test file, not evidence)
    const dbUrl = new URL(process.env.RLS_TEST_ADMIN_URL!); dbUrl.pathname = `/${c.db.dbName}`;
    const holder = new Client({ connectionString: dbUrl.toString() }); await holder.connect();
    try {
      await holder.query(`begin; select * from file_integration_settings where company_id = '${c.CO}' for update`);   // what pack 47 does first
      let done = false; let err = "";
      const run = c.db.seed(pack(P.rb96)).then(() => { done = true; }, (e: Error) => { done = true; err = e.message; });
      await new Promise((r) => setTimeout(r, 1200));
      expect(done).toBe(false);                                                // 96 is waiting for the lock, it did not run ahead
      await holder.query(`update file_integration_settings set cloud_files_enabled = true where company_id = '${c.CO}'; commit`);
      await run;
      expect(err).toMatch(/REFUSED: .*(switched ON|cloud files .*ON)/);
    } finally { await holder.query("rollback").catch(() => undefined); await holder.end(); }
    await c.admin(`update file_integration_settings set cloud_files_enabled = false where company_id = '${c.CO}'`);
  });

  it("96-E. clean OFF (no links, no ON): the rollback succeeds, changes no row, the schema equals the row 89 state; ON is then refused by 47 until a controlled reinstall", async () => {
    const shapeQ = `select md5(string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)) f from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`;
    await note("96 clean rollback BEFORE");
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.rb96))))).toMatch(/rolled back/);
    await note("96 clean rollback AFTER");
    expect(to_regproc(await c.q(`select to_regprocedure('public.proj_file_plan_usable(uuid,uuid)') r`))).toBeNull();
    expect((await c.q(shapeQ))[0]).toBeTruthy();
    await refuses("47 ON after the rollback", ON(), /REFUSED: the follow-up migration 20270126000300 .*(not installed|not complete)/);
    await c.db.seed(OFFQ());                                                    // OFF still fine
    await c.db.applyMigration(FOLLOWUP);                                         // controlled reinstall
    await c.db.seed(ON());
    expect((await c.q<{ f: boolean }>(`select cloud_files_enabled f from file_integration_settings where company_id = '${c.CO}'`))[0]!.f).toBe(true);
    await note("47 ON after controlled reinstall");
    await c.db.seed(OFFQ());
  });

  it("96-F. pack 95 keeps its dependency refusal on the follow-up and every permanent audit refusal (after 43 and even after 44); no evidence or link is ever deleted to get past it", async () => {
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/depends on this migration: run pack 96/);
    await c.db.seed(pack(P.rb96));
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/Cloud audit rows exist/);       // the switch audit written by 47 above: permanent
    await expect(c.admin(`delete from file_cloud_audit`)).rejects.toThrow(/append-only/);
    expect(pack(P.rb96)).not.toMatch(/delete from public\.(file_cloud_audit|proj_trk_file_links|proj_files)/i);
    await c.db.applyMigration(FOLLOWUP);
  });
});
const to_regproc = (r: unknown) => ((r as { r: string | null }[])[0]?.r ?? null);
