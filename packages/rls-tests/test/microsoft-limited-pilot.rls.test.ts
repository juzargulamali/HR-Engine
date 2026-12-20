import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Microsoft limited pilot (migration 20270124000700). Fictional data; a privileged connection only builds fixtures and the owner's own enrolment. Every decision is observed as the signed-in
// person under the normal app role, or as the trusted server acting for that person (service-only functions). The case: ONE fictional job (enquiry E1 and its project P1) is in the pilot
// with named people; an UNRELATED job (enquiry E2, project P2) in the same company is the negative control; a second company has its own switch and its own job.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = id(), CO2 = id();
const U = { jz: id(), sara: id(), omar: id(), pm: id(), eng: id(), rev: id(), crew: id(), outsider: id(), x2: id() };
const M3 = "20270124000300_proj_file_reference_guard.sql";
const SRC = "b".repeat(64);
const OFF = /switched off for this person or this record/;

describe("Microsoft limited pilot: named people, named records, nothing by default", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  let E1 = "", E2 = "", EX = "", P1 = "", P2 = "", T1 = "", T2 = "", WS1 = "", V1 = "";
  const enrolPerson = (u: string, co = CO) => admin(`insert into file_pilot_participants (company_id, user_id) values ('${co}', '${u}') on conflict (company_id, user_id) do update set removed_at = null`);
  const enrolScope = (k: string, s: string, co = CO) => admin(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('${k}', '${s}', '${co}') on conflict (scope_kind, scope_id) do update set removed_at = null`);
  const removePerson = (u: string, co = CO) => admin(`update file_pilot_participants set removed_at = now() where company_id = '${co}' and user_id = '${u}'`);
  const removeScope = (k: string, s: string) => admin(`update file_pilot_scopes set removed_at = now() where scope_kind = '${k}' and scope_id = '${s}'`);
  const auth = (u: string, kind: string, scope: string, task: string | null = null) => call<string | null>(u, `file_folder_authority('${kind}', '${scope}', ${task ? `'${task}'` : "null"})`);
  const enabled = (u: string, kind: string, scope: string) => call<boolean>(u, `file_pilot_enabled('${kind}', '${scope}')`);
  const canon = async (kind: string, scope: string) => (await admin<{ p: string }>(`select file_canonical_path('${kind}', '${scope}') as p`))[0]!.p;
  const bind = async (u: string, kind: string, scope: string, o: { site?: string; root?: string } = {}) => (await admin<{ v: string }>(`select file_workspace_bind('${u}', '${kind}', '${scope}', 'tenant-1', '${o.site ?? "site-1"}', 'drive-1', '${o.root ?? `root-${scope.slice(0, 8)}`}', '${await canon(kind, scope)}') as v`))[0]!.v;
  const check = async (u: string, kind: string, scope: string, o: { site?: string; path?: string; working?: string; prot?: string } = {}) => admin(`select file_workspace_bind_check('${u}', '${kind}', '${scope}', 'tenant-1', '${o.site ?? "site-1"}', 'drive-1', '${o.working ?? "WORK-ROOT"}', '${o.prot ?? "PROT-ROOT"}', '${o.path ?? await canon(kind, scope)}')`);
  const workspaces = async () => (await admin(`select 1 from file_workspaces`)).length;

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Pilot LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@pilot.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M3).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{founder}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE'), ('${CO2}', 'OTH') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.rev}', '${CO}', '{}'), ('${U.crew}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{}');`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= M3).sort()) await db.applyMigration(f);
    const org = (await db.asUserCommit(U.jz, async (c) => (await c(`select crm_create_organisation_profile(p_name => 'Fictional Pilot Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    const opp = async (ref: string, co = CO, owner = U.sara) => (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) values ('${co}', '${ref}', 'Fictional enquiry', 'qualified', 'direct_client', '${org}', '${owner}', '${owner}', 1000, 'AED') returning id`))[0]!.id;
    E1 = await opp("OPP-PL-0001"); E2 = await opp("OPP-PL-0002"); EX = await opp("OPP-PL-0003", CO2, U.x2);
    const proj = async (ref: string, pm: string) => (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', '${ref}', 'Fictional job', 'internal', 'in_progress', '${pm}', '${pm}') returning id`))[0]!.id;
    P1 = await proj("UAE-P-2027-0101", U.pm); P2 = await proj("UAE-P-2027-0102", U.pm);
    for (const p of [P1, P2]) await admin(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${p}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${p}', '${U.pm}', 'pm'), ('${p}', '${U.eng}', 'member'), ('${p}', '${U.rev}', 'member')`);
    const task = async (p: string) => (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${p}', 'Fictional video', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
    T1 = await task(P1); T2 = await task(P2);
  });
  afterAll(async () => db.teardown());

  it("1. installing it enrols nobody: with the company switch ON, no person and no record is in the pilot, so Microsoft is off for EVERYONE, a founder included", async () => {
    expect(await admin(`select 1 from file_pilot_participants`)).toHaveLength(0);
    expect(await admin(`select 1 from file_pilot_scopes`)).toHaveLength(0);
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, 'tenant-1', 'site-1', 'drive-1', 'WORK-ROOT', 'PROT-ROOT'), ('${CO2}', true, 'tenant-1', 'site-1', 'drive-1', 'WORK-ROOT', 'PROT-ROOT')`);
    for (const [u, k, s] of [[U.jz, "enquiry", E1], [U.sara, "enquiry", E1], [U.omar, "enquiry", E1], [U.pm, "project", P1], [U.eng, "project", P1], [U.x2, "enquiry", EX]] as const) {
      expect(await enabled(u, k, s), `${u} ${k}`).toBe(false);
      expect(await auth(u, k, s, T1), `${u} ${k} authority`).toBeNull();
    }
    await expect(bind(U.sara, "enquiry", E1)).rejects.toThrow(OFF);
    await expect(check(U.pm, "project", P1)).rejects.toThrow(OFF);
    expect(await workspaces()).toBe(0);
  });

  it("2. the tables are the owner's: the app roles can neither read nor change them, and the audit is append-only", async () => {
    for (const t of ["file_pilot_participants", "file_pilot_scopes", "file_pilot_audit"]) {
      await expect(db.asUserCommit(U.jz, async (q) => q(`select * from ${t}`))).rejects.toThrow(/permission denied/);
      await expect(db.asUserCommit(U.jz, async (q) => q(`delete from ${t}`))).rejects.toThrow(/permission denied/);
    }
    await expect(db.asUserCommit(U.jz, async (q) => q(`insert into file_pilot_participants (company_id, user_id) values ('${CO}', '${U.jz}')`))).rejects.toThrow(/permission denied/);
    await expect(call(U.jz, `file_pilot_allows('${CO}', '${U.jz}', 'enquiry', '${E1}')`)).rejects.toThrow(/permission denied/);
    await enrolPerson(U.crew); await removePerson(U.crew);
    await expect(admin(`update file_pilot_audit set change = 'enrolled'`)).rejects.toThrow(/append-only/);
    await expect(admin(`delete from file_pilot_audit`)).rejects.toThrow(/append-only/);
    await admin(`delete from file_pilot_participants where user_id = '${U.crew}'`);
    expect((await admin<{ change: string }>(`select change from file_pilot_audit order by id`)).map((r) => r.change)).toEqual(["enrolled", "removed", "deleted"]);
  });

  it("3. a record cannot be enrolled under another company", async () => {
    await expect(enrolScope("enquiry", E1, CO2)).rejects.toThrow(/does not belong to that company/);
    await expect(enrolScope("project", P1, CO2)).rejects.toThrow(/does not belong to that company/);
    expect(await admin(`select 1 from file_pilot_scopes`)).toHaveLength(0);
  });

  it("4. both must match: a listed person on an unlisted record, an unlisted person on a listed record, and the unrelated job are all OFF", async () => {
    await enrolPerson(U.sara); await enrolScope("enquiry", E1);
    expect(await enabled(U.sara, "enquiry", E1)).toBe(true);
    expect(await auth(U.sara, "enquiry", E1)).toBe("provision");
    expect(await enabled(U.sara, "enquiry", E2)).toBe(false);                                // listed person, UNRELATED enquiry (negative control)
    expect(await auth(U.sara, "enquiry", E2)).toBeNull();
    expect(await enabled(U.omar, "enquiry", E1)).toBe(false);                                // same company, same enquiry, not listed
    expect(await enabled(U.jz, "enquiry", E1)).toBe(false);                                  // the founder has no implicit exemption
    await expect(bind(U.sara, "enquiry", E2)).rejects.toThrow(OFF);
    await expect(bind(U.jz, "enquiry", E1)).rejects.toThrow(OFF);
    expect(await workspaces()).toBe(0);
  });

  it("5. the bind pre-check answers BEFORE any folder exists and writes nothing; a wrong site, library or path is refused too", async () => {
    await check(U.sara, "enquiry", E1);                                                      // allowed: nothing is written
    expect(await workspaces()).toBe(0);
    await expect(check(U.sara, "enquiry", E1, { site: "site-OTHER" })).rejects.toThrow(/not the ones the owner approved/);
    await expect(check(U.sara, "enquiry", E1, { working: "ANOTHER-FOLDER" })).rejects.toThrow(/not the ones the owner approved/);   // another valid folder of the same library
    await expect(check(U.sara, "enquiry", E1, { prot: "WORK-ROOT" })).rejects.toThrow(/not the ones the owner approved/);
    await check(U.sara, "enquiry", E1);
    await expect(check(U.sara, "enquiry", E1, { path: "Sales/2027/OTHER" })).rejects.toThrow(/not the one for this record/);
    await expect(check(U.omar, "enquiry", E1)).rejects.toThrow(/Not allowed|switched off/);
    await expect(db.asUserCommit(U.sara, async (q) => q(`select file_workspace_bind_check('${U.sara}', 'enquiry', '${E1}', 'tenant-1', 'site-1', 'drive-1', 'WORK-ROOT', 'PROT-ROOT', '${await canon("enquiry", E1)}')`))).rejects.toThrow(/permission denied/);
    expect(await workspaces()).toBe(0);
  });

  it("6. a pilot entry grants no right of its own: enrolling people who have no Sales or project right gives them nothing", async () => {
    await enrolPerson(U.outsider); await enrolPerson(U.omar); await enrolPerson(U.crew);
    await enrolScope("project", P1);
    expect(await enabled(U.outsider, "enquiry", E1)).toBe(false);                            // no company access at all
    expect(await auth(U.outsider, "enquiry", E1)).toBeNull();
    expect(await auth(U.omar, "enquiry", E1)).toBe("read");                                  // a Sales peer: exactly what Sales already gave (read), never provision
    await expect(bind(U.omar, "enquiry", E1)).rejects.toThrow(/Not allowed/);
    expect(await auth(U.crew, "project", P1, T1)).toBeNull();                                // a project-company person who is not on the job
    expect(await auth(U.crew, "project", P1)).toBeNull();
    await admin(`delete from file_pilot_participants where user_id in ('${U.outsider}', '${U.omar}', '${U.crew}')`);
  });

  it("7. the project job: the named PM and assignee work, an unlisted one does not, the unrelated project is off for both", async () => {
    await enrolPerson(U.pm); await enrolPerson(U.eng);
    expect(await auth(U.pm, "project", P1)).toBe("provision");
    expect(await auth(U.eng, "project", P1, T1)).toBe("task");
    expect(await auth(U.pm, "project", P2)).toBeNull();
    expect(await auth(U.eng, "project", P2, T2)).toBeNull();                                 // retains project access in the OS, but not Microsoft on the other job
    expect(await auth(U.rev, "project", P1)).toBeNull();                                     // a member of the job who is not listed
    WS1 = await bind(U.pm, "project", P1);
    expect(await bind(U.pm, "project", P1)).toBe(WS1);                                       // idempotent retry
    await expect(bind(U.pm, "project", P2)).rejects.toThrow(OFF);
    const rec = (a: string, item: string) => admin(`select file_item_ref_record('${a}', '${WS1}', '${item}', 'working_file', '${T1}', 'en', 'x.pdf', null, 'v1', 1, 'matched')`);
    await rec(U.eng, "it-1");
    await expect(rec(U.rev, "it-2")).rejects.toThrow(/switched off for this person|Not allowed/);
    expect(await workspaces()).toBe(1);
  });

  it("8. removal takes effect at once, in every route: authority, bind, item record, submit and claim", async () => {
    await removePerson(U.eng);
    expect(await auth(U.eng, "project", P1, T1)).toBeNull();
    await expect(admin(`select file_item_ref_record('${U.eng}', '${WS1}', 'it-3', 'working_file', '${T1}', 'en', 'x.pdf', null, 'v1', 1, 'matched')`)).rejects.toThrow(OFF);
    await call(U.pm, `proj_set_task_output('${T1}', 'Fictional video', 1, true, null)`);
    await expect(call(U.eng, `proj_pilot_submission_claim('${T1}', 'removed-key-001', '${WS1}', '${SRC}', 'work-1', 'w-v4', 'en')`)).rejects.toThrow(OFF);
    expect(await admin(`select 1 from proj_pilot_submission_claims`)).toHaveLength(0);
    await enrolPerson(U.eng);                                                                // re-enrolment restores it
    expect(await auth(U.eng, "project", P1, T1)).toBe("task");
    await removeScope("project", P1);
    expect(await auth(U.pm, "project", P1)).toBeNull();                                      // the record leaving the pilot stops the named people too
    await enrolScope("project", P1);
    expect(await auth(U.pm, "project", P1)).toBe("provision");
  });

  it("9. cross company: a person listed in one company, or a record of another company, gives nothing; the switch is per company", async () => {
    await enrolPerson(U.x2, CO2); await enrolScope("enquiry", EX, CO2);
    expect(await enabled(U.x2, "enquiry", EX)).toBe(true);
    expect(await enabled(U.x2, "enquiry", E1)).toBe(false);                                  // no access to the other company's record
    await enrolPerson(U.sara, CO2);                                                          // listed in the other company, but not in the company where she works on E1
    await removePerson(U.sara, CO);
    expect(await enabled(U.sara, "enquiry", E1)).toBe(false);
    await enrolPerson(U.sara, CO);
    await admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`);
    expect(await enabled(U.sara, "enquiry", E1)).toBe(false);                                // company switch off: everyone off, whatever the lists say
    expect(await enabled(U.x2, "enquiry", EX)).toBe(true);                                   // the other company is unaffected
    await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
  });

  it("10. a protected submission is never decided as an ordinary one: removal of the reviewer, the record or the switch blocks approval; a rejection stays possible", async () => {
    const f = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P1}', 'file', 'v', 'v.pdf', '${P1}/${id()}/${id()}-v.pdf', 'application/pdf', 100, '${U.eng}') returning id`))[0]!.id;
    const c = await call<{ state: string }>(U.eng, `proj_pilot_submission_claim('${T1}', 'guard-key-0001', '${WS1}', '${SRC}', 'work-1', 'w-v4', 'en')`);
    expect(c.state).toBe("claimed");
    V1 = (await call<{ id: string }>(U.eng, `proj_pilot_submit_task_output('${T1}', '${f}', 1, null, 'guard-key-0001', null, '${WS1}', '${SRC}')`)).id;
    await admin(`select proj_pilot_submission_begin('${V1}', '${WS1}', '${U.eng}')`);
    await admin(`select proj_protected_copy_attest('${U.eng}', '${V1}', 'work-1', 'w-v4', 'prot-1', 'p-v1', '${SRC}', 100)`);
    const decideA = (actor: string) => admin(`select proj_pilot_decide_approved('${actor}', '${V1}', 'p-v1', '${SRC}', 'ok')`);
    await removePerson(U.pm);
    await expect(decideA(U.pm)).rejects.toThrow(OFF);                                        // the reviewer who is not (or no longer) in the pilot cannot approve it, however the app is called
    await enrolPerson(U.pm);
    await expect(call(U.pm, `proj_decide_task_output('${V1}', 'approved', 'ok')`)).rejects.toThrow(/not freshly checked/);   // and nothing turns it into an ordinary approval
    await removeScope("project", P1);
    await expect(decideA(U.pm)).rejects.toThrow(OFF);
    await expect(admin(`select proj_protected_copy_attest('${U.eng}', '${V1}', 'work-1', 'w-v4', 'prot-2', 'p-v2', '${SRC}', 100)`)).rejects.toThrow(OFF);
    await enrolScope("project", P1);
    await admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`);
    await expect(decideA(U.pm)).rejects.toThrow(OFF);
    await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
    expect(await call(U.pm, `proj_pilot_evidence_state('${V1}')`)).toBe("verified");      // ordinary reading of the stored evidence still works
    const ok = await decideA(U.pm);                                                          // the named reviewer, record and switch all on: approved by the one transaction
    expect(JSON.stringify(ok)).toMatch(/approved/);
    expect((await admin<{ status: string }>(`select status from proj_task_output_versions where id = '${V1}'`))[0]!.status).toBe("approved");
  });

  it("11. a rejection is not blocked by the pilot (only approval needs the evidence)", async () => {
    const f = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P1}', 'file', 'r', 'r.pdf', '${P1}/${id()}/${id()}-r.pdf', 'application/pdf', 100, '${U.eng}') returning id`))[0]!.id;
    await call(U.eng, `proj_pilot_submission_claim('${T1}', 'guard-key-0002', '${WS1}', '${SRC}', 'work-2', 'w-v5', 'en')`);
    const v = (await call<{ id: string }>(U.eng, `proj_pilot_submit_task_output('${T1}', '${f}', 1, null, 'guard-key-0002', null, '${WS1}', '${SRC}')`)).id;
    await removeScope("project", P1);
    await call(U.pm, `proj_decide_task_output('${v}', 'changes_requested', 'not this one')`);
    expect((await admin<{ status: string }>(`select status from proj_task_output_versions where id = '${v}'`))[0]!.status).toBe("changes_requested");
    await enrolScope("project", P1);
  });

  it("12. the audit shows every enrolment change by person and by record, with no names or reasons", async () => {
    const rows = await admin<{ change: string; subject: string }>(`select change, subject from file_pilot_audit order by id`);
    expect(rows.filter((r) => r.subject === "person").some((r) => r.change === "removed")).toBe(true);
    expect(rows.filter((r) => r.subject === "record").some((r) => r.change === "re-enrolled")).toBe(true);
  });

  // ---------------------------------------------------------------------------------------------------------- abandoned uploads (the cleanup case), through the real claim functions
  describe("abandoned uploads are recorded, then removed only when nothing refers to them", () => {
    let WSE = "";
    const P = (n: string) => `${CO}/${E1}/00000000-0000-4000-8000-000000000000-${n}.pdf`;
    const ITEM = "cloud-item-1", VER = "current:v1";
    const claim = (u: string, item = ITEM) => admin<{ v: { state: string; token?: string; stale_path?: string } }>(`select crm_file_cloud_claim('${u}', '${E1}', '${WSE}', '${item}', '${VER}') as v`).then((r) => r[0]!.v);
    const note = (u: string, tok: string, path: string, item = ITEM) => admin(`select crm_file_cloud_note_path('${u}', '${WSE}', '${item}', '${VER}', '${tok}', '${path}')`);
    const age = () => admin(`update crm_file_cloud_claims set claimed_at = now() - interval '6 minutes'`);
    const orphan = async (path: string) => (await admin<{ state: string }>(`select state from crm_file_orphan_objects where storage_path = '${path}'`))[0]?.state;
    const pending = async (u: string) => (await admin<{ storage_path: string }>(`select * from crm_file_orphan_pending('${u}', '${E1}')`)).map((r) => r.storage_path);
    const checkO = async (u: string, path: string, opp = E1) => (await admin<{ v: boolean }>(`select crm_file_orphan_check('${u}', '${opp}', '${path}') as v`))[0]!.v;
    const removedO = async (u: string, path: string) => (await admin<{ v: string }>(`select crm_file_orphan_removed('${u}', '${E1}', '${path}') as v`))[0]!.v;
    const reg = (path: string, by: string) => admin(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E1}', '${CO}', 'file', 'x', 'x.pdf', '${path}', 'application/pdf', 2048, 'other', '${by}')`);

    it("13. a takeover after five minutes hands back the dead attempt's path AND records it durably, so a caller that stops there forgets nothing", async () => {
      WSE = await bind(U.sara, "enquiry", E1);
      const a = await claim(U.sara); expect(a.state).toBe("claimed");
      await note(U.sara, a.token!, P("dead-1"));
      expect((await claim(U.sara)).state).toBe("busy");                                      // not abandoned yet: no takeover, nothing recorded
      expect(await orphan(P("dead-1"))).toBeUndefined();
      await age();
      const b = await claim(U.sara);
      expect(b).toMatchObject({ state: "claimed", stale_path: P("dead-1") });
      expect(await orphan(P("dead-1"))).toBe("pending");
      expect(await pending(U.sara)).toEqual([P("dead-1")]);
    });

    it("14. the object may be removed only when no file row refers to it; removal is confirmed, looked at once more later, then settled", async () => {
      expect(await checkO(U.sara, P("dead-1"))).toBe(true);
      expect(await removedO(U.sara, P("dead-1"))).toBe("removed");
      expect(await pending(U.sara)).toEqual([]);                                             // not due for the second look yet
      await admin(`update crm_file_orphan_objects set recheck_at = now() - interval '1 minute'`);
      expect(await pending(U.sara)).toEqual([P("dead-1")]);                          // a late upload by the superseded attempt would be caught here
      expect(await checkO(U.sara, P("dead-1"))).toBe(true);
      expect(await removedO(U.sara, P("dead-1"))).toBe("settled");
      expect(await pending(U.sara)).toEqual([]);
      expect(await checkO(U.sara, P("dead-1"))).toBe(false);                         // settled: never touched again
    });

    it("15. a path that IS registered (even later removed from the list) is kept and never offered for removal; an unknown path and another enquiry's path are refused", async () => {
      const a = await claim(U.sara, "cloud-item-2"); await note(U.sara, a.token!, P("kept-1"), "cloud-item-2");
      await reg(P("kept-1"), U.sara);
      await age(); await claim(U.sara, "cloud-item-2");                                       // takeover: the registered file is reused ('done'), no stale path
      expect(await orphan(P("kept-1"))).toBeUndefined();
      await admin(`insert into crm_file_orphan_objects (storage_path, opportunity_id) values ('${P("kept-2")}', '${E1}')`);
      await reg(P("kept-2"), U.sara); await admin(`update crm_files set deleted_at = now() where storage_path = '${P("kept-2")}'`);
      expect(await checkO(U.sara, P("kept-2"))).toBe(false);                         // a removed file row still owns its object
      expect(await orphan(P("kept-2"))).toBe("kept");
      expect(await checkO(U.sara, P("never-recorded"))).toBe(false);
      await admin(`insert into crm_file_orphan_objects (storage_path, opportunity_id) values ('${P("e1-only")}', '${E1}')`);
      await expect(checkO(U.sara, P("e1-only"), E2)).rejects.toThrow(OFF);           // not this enquiry's record (and that enquiry is not in the pilot)
    });

    it("16. a release after an upload was noted records the path too (the caller may remove the bytes itself; the record settles either way)", async () => {
      const a = await claim(U.sara, "cloud-item-3"); await note(U.sara, a.token!, P("released-1"), "cloud-item-3");
      await admin(`select crm_file_cloud_release('${U.sara}', '${WSE}', 'cloud-item-3', '${VER}', '${a.token}')`);
      expect(await orphan(P("released-1"))).toBe("pending");
      expect(await admin(`select 1 from crm_file_cloud_claims where drive_item_id = 'cloud-item-3'`)).toHaveLength(0);
    });

    it("17. only a person who may change the checklist and is in the pilot can read or settle the records; nobody else, and the app roles cannot call them", async () => {
      await expect(admin(`select * from crm_file_orphan_pending('${U.omar}', '${E1}')`)).rejects.toThrow(/Not allowed|switched off/);
      await expect(call(U.sara, `crm_file_orphan_check('${U.sara}', '${E1}', 'x')`)).rejects.toThrow(/permission denied/);
      await removePerson(U.sara);
      await expect(claim(U.sara, "cloud-item-4")).rejects.toThrow(OFF);                      // an un-enrolled owner cannot claim, so cannot reach any upload step
      await enrolPerson(U.sara);
    });

    it("18. confirmation is idempotent and the delay is enforced by the database: an early duplicate or a second worker's acknowledgement cannot settle a path", async () => {
      await admin(`insert into crm_file_orphan_objects (storage_path, opportunity_id) values ('${P("dup-1")}', '${E1}')`);
      const [a, b] = await Promise.all([removedO(U.sara, P("dup-1")), removedO(U.sara, P("dup-1"))]);   // two overlapping sweeps took the same pending path
      expect([a, b]).toEqual(["removed", "removed"]);
      expect(await orphan(P("dup-1"))).toBe("removed");
      const due = (await admin<{ r: string }>(`select recheck_at::text as r from crm_file_orphan_objects where storage_path = '${P("dup-1")}'`))[0]!.r;
      expect(await removedO(U.sara, P("dup-1"))).toBe("removed");                           // an EARLY duplicate acknowledgement changes nothing
      expect((await admin<{ r: string }>(`select recheck_at::text as r from crm_file_orphan_objects where storage_path = '${P("dup-1")}'`))[0]!.r).toBe(due);
      expect(await orphan(P("dup-1"))).toBe("removed");
      await admin(`update crm_file_orphan_objects set recheck_at = now() - interval '1 minute' where storage_path = '${P("dup-1")}'`);
      expect(await removedO(U.sara, P("dup-1"))).toBe("settled");
      expect(await removedO(U.sara, P("dup-1"))).toBe("settled");                           // a repeat after settling is still settled, never an error
    });

    it("19. an OPEN upload intent keeps the path recoverable (pending, never 'kept', never removable) until it is rejected or expires; a late registration turns the second look into 'kept'", async () => {
      const intent = (path: string, status: string, expires: string) => admin(`insert into crm_upload_intents (opportunity_id, company_id, user_id, original_name, mime_type, size_bytes, purpose, quarantine_path, final_path, status, expires_at)
        values ('${E1}', '${CO}', '${U.sara}', 'x.pdf', 'application/pdf', 2048, 'other', 'q/${path}', '${path}', '${status}', ${expires})`);
      await admin(`insert into crm_file_orphan_objects (storage_path, opportunity_id) values ('${P("open-1")}', '${E1}')`);
      await intent(P("open-1"), "validated", "now() + interval '1 hour'");
      expect(await checkO(U.sara, P("open-1"))).toBe(false);                                // a validated, unexpired intent could still register it
      expect(await orphan(P("open-1"))).toBe("pending");                                    // and the record stays recoverable
      await admin(`update crm_upload_intents set expires_at = now() - interval '1 minute' where final_path = '${P("open-1")}'`);
      expect(await checkO(U.sara, P("open-1"))).toBe(true);                                 // expired: it can never register, so the bytes may go
      await admin(`insert into crm_file_orphan_objects (storage_path, opportunity_id) values ('${P("late-1")}', '${E1}')`);
      expect(await removedO(U.sara, P("late-1"))).toBe("removed");                           // first removal confirmed
      await reg(P("late-1"), U.sara);                                                       // a late upload by the superseded attempt registers before the second look
      await admin(`update crm_file_orphan_objects set recheck_at = now() - interval '1 minute' where storage_path = '${P("late-1")}'`);
      expect(await removedO(U.sara, P("late-1"))).toBe("kept");
      expect(await checkO(U.sara, P("late-1"))).toBe(false);
    });

    it("20. a person who is no longer in the pilot cannot read, check or settle recovery work, yet the trusted release still records what must not be forgotten", async () => {
      const a = await claim(U.sara, "cloud-item-9"); await note(U.sara, a.token!, P("rel-1"), "cloud-item-9");
      await admin(`insert into crm_file_orphan_objects (storage_path, opportunity_id) values ('${P("rem-1")}', '${E1}')`);
      await removePerson(U.sara);
      await expect(admin(`select * from crm_file_orphan_pending('${U.sara}', '${E1}')`)).rejects.toThrow(OFF);
      await expect(checkO(U.sara, P("rem-1"))).rejects.toThrow(OFF);
      await expect(removedO(U.sara, P("rem-1"))).rejects.toThrow(OFF);
      expect(await orphan(P("rem-1"))).toBe("pending");                                      // untouched
      await admin(`select crm_file_cloud_release('${U.sara}', '${WSE}', 'cloud-item-9', '${VER}', '${a.token}')`);
      expect(await orphan(P("rel-1"))).toBe("pending");                                      // trusted cleanup on release still keeps the record
      await enrolPerson(U.sara);
    });

    it("21. an enrolment cannot be re-pointed to another person or record without an audit row, nor hidden inside a removal; removal and re-enrolment stay audited", async () => {
      const n = async () => Number((await admin<{ c: string }>(`select count(*)::text as c from file_pilot_audit`))[0]!.c);
      const before = await n();
      await expect(admin(`update file_pilot_participants set user_id = '${U.outsider}' where user_id = '${U.sara}'`)).rejects.toThrow(/cannot be re-pointed/);
      await expect(admin(`update file_pilot_participants set user_id = '${U.outsider}', removed_at = now() where user_id = '${U.sara}'`)).rejects.toThrow(/cannot be re-pointed/);
      await expect(admin(`update file_pilot_scopes set scope_id = '${id()}' where scope_id = '${E1}'`)).rejects.toThrow(/cannot be re-pointed|does not belong/);
      await expect(admin(`update file_pilot_scopes set company_id = '${CO2}' where scope_id = '${E1}'`)).rejects.toThrow(/cannot be re-pointed|does not belong/);
      expect(await n()).toBe(before);
      await admin(`update file_pilot_participants set note = 'a note' where user_id = '${U.sara}'`);   // a note edit is allowed and is not an enrolment change
      expect(await n()).toBe(before);
      await removePerson(U.sara); await enrolPerson(U.sara);
      expect(await n()).toBe(before + 2);
    });
  });

  describe("Microsoft-only details and the evidence writes stay inside the pilot", () => {
    it("22. an authorised OS reader who is unlisted, removed or on a disabled record still sees the protected STATUS but no workspace, item names, folder identifiers or copy identifiers", async () => {
      await enrolPerson(U.pm); await enrolScope("project", P1);
      const copy = await call<{ project_id: string; protected_item_id: string } | null>(U.pm, `proj_protected_copy_get('${V1}')`);
      expect(copy?.project_id).toBe(P1); expect(copy?.protected_item_id).toBeTruthy();
      expect(await call(U.pm, `file_workspace_get('project', '${P1}')`)).toMatchObject({ id: WS1 });
      const states = async () => ({ st: await call<string>(U.pm, `proj_pilot_evidence_state('${V1}')`), get: await call(U.pm, `proj_protected_copy_get('${V1}')`), ws: await call(U.pm, `file_workspace_get('project', '${P1}')`), refs: await call<unknown[]>(U.pm, `file_item_refs_list('${WS1}')`) });
      const open = await states();
      expect(open.st).not.toBe("none");
      const offs: Array<() => Promise<unknown>> = [
        () => removePerson(U.pm),                                                                                                 // removed person
        () => admin(`update file_pilot_participants set removed_at = null where user_id = '${U.pm}'`).then(() => removeScope("project", P1)),   // record not listed
        () => enrolScope("project", P1).then(() => admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`)),   // disabled
      ];
      for (const off of offs) {
        await off(); const x = await states();
        expect(x.st).toBe(open.st);                                                         // the protected status is preserved
        expect(x.get).toBeNull(); expect(x.ws).toBeNull(); expect(x.refs).toEqual([]);       // nothing Microsoft-specific
        await enrolPerson(U.pm); await enrolScope("project", P1); await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
      }
      expect((await states()).get).not.toBeNull();
    });

    it("23. evidence writes name the CURRENT person and match the recorded evidence: removed or wrong callers change nothing, the installed unnamed forms are refused", async () => {
      const f = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P1}', 'file', 'm', 'm.pdf', '${P1}/${id()}/${id()}-m.pdf', 'application/pdf', 100, '${U.eng}') returning id`))[0]!.id;
      await call(U.eng, `proj_pilot_submission_claim('${T1}', 'guard-key-0003', '${WS1}', '${SRC}', 'work-3', 'w-v6', 'en')`);
      const V = (await call<{ id: string }>(U.eng, `proj_pilot_submit_task_output('${T1}', '${f}', 1, null, 'guard-key-0003', null, '${WS1}', '${SRC}')`)).id;
      await admin(`select proj_pilot_submission_begin('${V}', '${WS1}', '${U.eng}')`);
      const attest = (actor: string, item = "prot-9") => admin(`select proj_protected_copy_attest('${actor}', '${V}', 'work-3', 'w-v6', '${item}', 'p-v9', '${SRC}', 100)`);
      await expect(admin(`select proj_protected_copy_attest('${V}', 'work-3', 'w-v6', 'prot-9', 'p-v9', '${SRC}', 100)`)).rejects.toThrow(/names the acting person/);     // the installed form
      await removePerson(U.crew); await expect(attest(U.crew)).rejects.toThrow(OFF);                                    // not in the pilot
      await enrolPerson(U.crew); await expect(attest(U.crew)).rejects.toThrow(/Not allowed/);   // listed, but not this task's assignee or manager
      await removePerson(U.eng); await expect(attest(U.eng)).rejects.toThrow(OFF); await enrolPerson(U.eng);
      await attest(U.eng);
      const state = async () => (await admin<{ state: string }>(`select state from proj_output_protected_copies where version_id = '${V}'`))[0]!.state;
      const mark = (actor: string, st: string, item = "prot-9", ver = "p-v9") => admin(`select proj_protected_copy_mark('${actor}', '${V}', '${st}', '${item}', '${ver}')`);
      await expect(admin(`select proj_protected_copy_mark('${V}', 'withdrawn')`)).rejects.toThrow(/names the acting person/);
      await removePerson(U.pm); await expect(mark(U.pm, "withdrawn")).rejects.toThrow(OFF); expect(await state()).toBe("verified");   // removed while the read was pending: evidence intact
      await enrolPerson(U.pm);
      await expect(mark(U.pm, "withdrawn", "some-other-item")).rejects.toThrow(/not for the recorded protected copy/); expect(await state()).toBe("verified");
      await expect(mark(U.pm, "withdrawn", "prot-9", "other-revision")).rejects.toThrow(/not for the recorded protected copy/); expect(await state()).toBe("verified");
      await mark(U.pm, "changed"); expect(await state()).toBe("changed");
    });

    it("24. the working and Protected roots must be the owner-approved ones: no approval on file, or another valid folder, is refused at the pre-check AND at the bind", async () => {
      await admin(`update file_integration_settings set working_root_ref = null where company_id = '${CO}'`);
      await expect(check(U.sara, "enquiry", E1)).rejects.toThrow(/not the ones the owner approved/);
      await expect(bind(U.sara, "enquiry", E1)).rejects.toThrow(/not the ones the owner approved/);
      await admin(`update file_integration_settings set working_root_ref = 'WORK-ROOT', protected_root_ref = 'WORK-ROOT' where company_id = '${CO}'`);   // approved roots that are the same folder
      await expect(check(U.sara, "enquiry", E1, { prot: "WORK-ROOT" })).rejects.toThrow(/not the ones the owner approved/);
      await admin(`update file_integration_settings set protected_root_ref = 'PROT-ROOT' where company_id = '${CO}'`);
      await check(U.sara, "enquiry", E1);
      expect(await call<boolean>(U.sara, `file_integration_config_ok('enquiry', '${E1}', 'tenant-1', 'site-1', 'drive-1', 'WORK-ROOT', 'PROT-ROOT')`)).toBe(true);
      expect(await call<boolean>(U.sara, `file_integration_config_ok('enquiry', '${E1}', 'tenant-1', 'site-1', 'drive-1', 'OTHER', 'PROT-ROOT')`)).toBe(false);
    });
  });
});
