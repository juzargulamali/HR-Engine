import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Rehearsal of the Microsoft file-management owner packs (supabase/manual-sql, numbers 40 to 49 and 95) on a POPULATED disposable database that already holds the ACTIVE restricted pilot (switch ON, approved roots,
// one founder, one fictional enquiry, audit rows). Fictional data; no name, e-mail or id is checked in any read-only output.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const MIG = path.join(DIR, "../../../supabase/migrations");
const MINE = "20270126000100_microsoft_file_management.sql";
const FOLLOWUP = "20270126000200_microsoft_file_management_followup.sql";
const M3 = "20270124000300_proj_file_reference_guard.sql";
const pack = (n: string) => readFileSync(path.join(DIR, "../../../supabase/manual-sql", n), "utf8");
const P = { pre: "crm_file_pilot_40_cloud_files_preflight_readonly.sql", verify: "crm_file_pilot_41_cloud_files_verify_readonly.sql", pres: "crm_file_pilot_42_cloud_files_preservation_readonly.sql",
  ver: "crm_file_pilot_43_protected_owner_verification.sql", clr: "crm_file_pilot_44_protected_verification_clear.sql", person: "crm_file_pilot_45_pilot_add_person.sql", rec: "crm_file_pilot_46_pilot_add_record.sql",
  sw: "crm_file_pilot_47_cloud_files_switch.sql", off: "crm_file_pilot_48_emergency_switch_off.sql", resume: "crm_file_pilot_49_resumption_check_readonly.sql", rb: "crm_file_pilot_95_cloud_files_rollback.sql", rb96: "crm_file_pilot_96_cloud_files_followup_rollback.sql" };
const id = () => randomUUID();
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
    // row 89 alone: pack 41 reports the row 90 objects as MISSING (not an error of row 89), every other row is ok
    const v89 = rowsOf(await c.db.seed(pack(P.verify))).filter((r) => r.check_name);
    for (const r of v89) expect(String(r.result), String(r.check_name)).toMatch(String(r.check_name).startsWith("row 90") && String(r.result).startsWith("MISSING") ? /^MISSING/ : String(r.check_name).startsWith("row 90 function") ? /^(MISSING|OLD BODY INSTALLED)/ : /^ok/);
    expect(v89.filter((r) => String(r.check_name).startsWith("row 90")).length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(rowsOf(await c.db.seed(pack(P.pre))))).toMatch(/ok \(not installed; row 89 is installed, row 90 may follow\)/);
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
    expect(err).toMatch(/run pack 96/);                                                              // row 90 is installed: named in the same refusal, the audit refusal is unchanged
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

  it("pack 95 refuses while Microsoft file evidence, audit or a switch exists (forward recovery is the way back); with row 90 installed it first names pack 96", async () => {
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/follow-up migration 20270126000200 .* depends on this migration: run pack 96/);
    await c.db.seed(pack(P.rb96));                                   // row 90 off (clean: no plan attachment of a Microsoft file); pack 95 then gives its own, unchanged refusal
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/REFUSED: rolling back would destroy or strand data/);
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/Cloud audit rows exist/);
    expect((await c.q<{ n: string }>(`select count(*) n from file_integration_settings`))[0]!.n).toBe("1");
    await c.db.applyMigration(FOLLOWUP);
  });
});

describe("Microsoft file management rollback pack on a clean ACTIVE-pilot install", () => {
  let c: Awaited<ReturnType<typeof build>>;
  const shape = async () => JSON.stringify(await c.q(`select (select md5(string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f') f,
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
    await expect(c.db.seed(pack(P.rb))).rejects.toThrow(/run pack 96/);                         // row 89 cannot go while row 90 depends on it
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
