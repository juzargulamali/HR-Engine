import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Microsoft file management, round 4 follow-up (migration 20270126000200). Fictional data. A privileged connection builds fixtures and acts as the trusted server; every decision is observed as the signed-in person.
// Part 1: D5b (the Sales checklist's Microsoft state). Part 2: the delivery plan route. Part 3: older-build compatibility, idempotence, a database built through row 89.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const MINE = "20270126000200_microsoft_file_management_followup.sql";
const id = () => randomUUID();
const CO = id(), CO2 = id();
const U = { jz: id(), sara: id(), pm: id(), eng: id(), mem: id(), x2: id(), outsider: id() };
const T = "tenant-1", S = "site-1", D = "drive-1", WR = "WORK-ROOT", PR = "PROT-ROOT";
const OFF = /switched off for this person or this record/;
const NOCLOUD = /Microsoft file management is not switched on for this company yet/;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Microsoft files follow-up (D5b and the delivery plan route)", () => {
  const db = new RlsTestDatabase();
  const admin = async <R = Row>(sql: string) => (await db.seed(sql)).rows as R[];
  const call = async <R = unknown>(user: string, expr: string): Promise<R> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: R })).v;
  const srv = async <R = unknown>(expr: string): Promise<R> => (await admin<{ v: R }>(`select ${expr} as v`))[0]!.v;
  const canon = async (kind: string, scope: string) => (await admin<{ p: string }>(`select file_canonical_path('${kind}', '${scope}') as p`))[0]!.p;
  const bind = async (u: string, kind: string, scope: string, root: string) => srv<string>(`file_workspace_bind('${u}', '${kind}', '${scope}', '${T}', '${S}', '${D}', '${root}', '${await canon(kind, scope)}')`);
  const setCloud = (on: boolean) => admin(`update file_integration_settings set cloud_files_enabled = ${on} where company_id = '${CO}'`);
  const enrol = (u: string) => admin(`insert into file_pilot_participants (company_id, user_id) values ('${CO}', '${u}') on conflict (company_id, user_id) do update set removed_at = null`);
  const unenrol = (u: string) => admin(`update file_pilot_participants set removed_at = now() where company_id = '${CO}' and user_id = '${u}'`);
  const states = async (user: string, opp: string) => (await call<Row[]>(user, `(select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from crm_file_cloud_states('${opp}') s)`));
  const stateOf = async (user: string, opp: string, file: string) => (await states(user, opp)).find((r) => r.file_id === file)?.state as string | undefined;
  const observe = (item: string, version: string | null, state = "matched", ws = () => WSE) =>
    admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by) values ('${ws()}', '${item}', 'enquiry_file', 'x.pdf', ${version === null ? "null" : `'${version}'`}, '${state}', '${U.jz}')
           on conflict (workspace_id, drive_item_id) do update set observed_version = excluded.observed_version, state = excluded.state, observed_at = now()`);
  const cRec = (item: string, rev: string, name = "brief.pdf", purpose = "brief") => srv<string>(`crm_cloud_file_record('${U.jz}', '${WSE}', '${item}', '${rev}', 'etag-${rev}', '${name}', 2048, 'application/pdf', '${purpose}', 'selected')`);
  const pRec = (actor: string, item: string, rev: string, name = "work.mp4") => srv<string>(`proj_cloud_file_record('${actor}', '${WSP}', '${item}', '${rev}', 'etag-${rev}', '${name}', 1000, 'video/mp4', 'selected')`);

  let E1 = "", E2 = "", P = "", P2 = "", WSE = "", WSE2 = "", WSP = "", WSP2 = "", ITEM = "", LINE = "", INPUT = "", TASK = "";
  let legacyFile = "";

  beforeAll(async () => {
    await db.setupBefore(MINE);
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Cloud LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@followup.test')`).join(", ")};`).catch(() => undefined);
  });
  afterAll(async () => db.teardown());

  // The real build-up happens in the first test of each describe so a failed fixture names itself. setupBefore stops before the follow-up migration (the first sort position after row 89).
  describe("on a database built through row 89", () => {
    it("F0. fixtures, then the follow-up is applied (twice: idempotent) over rows that already exist", async () => {
      await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
      await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{founder}');
        insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE'), ('${CO2}', 'OTH') on conflict do nothing;
        insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.mem}', '${CO}', '{}'), ('${U.x2}', '${CO2}', '{}');`);
      const org = (await db.asUserCommit(U.jz, async (c) => (await c(`select crm_create_organisation_profile(p_name => 'Fictional Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
      const opp = async (ref: string) => (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) values ('${CO}', '${ref}', 'Fictional enquiry', 'qualified', 'referral', '${org}', '${U.jz}', '${U.jz}', 1000, 'AED') returning id`))[0]!.id;
      E1 = await opp("OPP-FU-0001"); E2 = await opp("OPP-FU-0002");
      const proj = async (ref: string) => (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', '${ref}', 'Fictional job', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
      P = await proj("UAE-P-2027-0401"); P2 = await proj("UAE-P-2027-0402");
      for (const p of [P, P2]) await admin(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${p}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
        insert into proj_project_members (project_id, user_id, role) values ('${p}', '${U.pm}', 'pm'), ('${p}', '${U.eng}', 'member'), ('${p}', '${U.mem}', 'member')`);
      TASK = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P}', 'Fictional video', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
      await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, '${T}', '${S}', '${D}', '${WR}', '${PR}')`);
      await enrol(U.jz); await enrol(U.pm); await enrol(U.eng);
      await admin(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${E1}', '${CO}'), ('enquiry', '${E2}', '${CO}'), ('project', '${P}', '${CO}'), ('project', '${P2}', '${CO}')`);
      WSE = await bind(U.jz, "enquiry", E1, "enquiry-root-1"); WSE2 = await bind(U.jz, "enquiry", E2, "enquiry-root-2");
      WSP = await bind(U.pm, "project", P, "project-root-1"); WSP2 = await bind(U.pm, "project", P2, "project-root-2");
      // a legacy (Supabase copy + attach) Sales row, an ordinary private file and a link, made BEFORE the follow-up exists
      legacyFile = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${E1}', '${CO}', 'file', 'old', 'old.pdf', '${CO}/${E1}/${id()}-old.pdf', 'application/pdf', 2048, 'brief', '${U.jz}') returning id`))[0]!.id;
      await admin(`insert into crm_file_cloud_items (file_id, workspace_id, drive_item_id, version_id, size_bytes, recorded_by) values ('${legacyFile}', '${WSE}', 'legacy-1', 'v1', 2048, '${U.jz}');
        insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by) values ('${WSE}', 'legacy-1', 'enquiry_file', 'old.pdf', 'v1', 'matched', '${U.jz}')`);
      const before = await call<Row[]>(U.jz, `(select jsonb_agg(to_jsonb(s)) from crm_file_cloud_states('${E1}') s)`);
      expect(before).toHaveLength(1);
      // plan fixtures
      await call(U.pm, `proj_dp_save_item('${P}', null, '{"title":"Screen 1","needed_by":"2027-06-01"}'::jsonb)`).then((r) => { ITEM = (r as Row).id; });
      LINE = ((await call<Row>(U.pm, `proj_dp_add_lines('${ITEM}', 'site', '[{"description":"Install the wall"}]'::jsonb, false)`)) as Row).lines[0];
      INPUT = ((await call<Row>(U.pm, `proj_dp_save_input('${P}', null, '{"title":"Final artwork"}'::jsonb, null, null)`)) as Row).id;
      await db.applyMigration(MINE);
      await db.applyMigration(MINE);
      // the legacy row is returned exactly as before the follow-up existed (cloud switch is still OFF)
      expect(await call<Row[]>(U.jz, `(select jsonb_agg(to_jsonb(s)) from crm_file_cloud_states('${E1}') s)`)).toEqual(before);
    });

    it("O1. older build: every function it calls keeps its signature, return columns and grants; the new functions are additions", async () => {
      const sig = async (name: string) => admin<{ args: string; ret: string }>(`select pg_get_function_identity_arguments(p.oid) args, pg_get_function_result(p.oid) ret from pg_proc p where p.proname = '${name}' and p.pronamespace = 'public'::regnamespace`);
      expect(await sig("crm_file_cloud_states")).toEqual([{ args: "p_opportunity uuid", ret: "TABLE(file_id uuid, state text, observed_at timestamp with time zone)" }]);
      expect(await sig("proj_dp_link_file")).toEqual([{ args: "p_project_id uuid, p_target_type text, p_target_id uuid, p_file_id uuid, p_role text", ret: "jsonb" }]);
      expect(await sig("proj_dp_os_extras")).toEqual([{ args: "p_project_id uuid", ret: "jsonb" }]);
      expect((await sig("crm_cloud_file_record"))[0]!.args).toBe("p_actor uuid, p_workspace uuid, p_item text, p_revision text, p_etag text, p_name text, p_size bigint, p_mime text, p_purpose text, p_origin text, p_label text");
      expect((await sig("proj_file_usable"))[0]!.args).toBe("p_file_id uuid, p_project_id uuid");
      const acl = async (fn: string, role: string) => (await admin<{ v: boolean }>(`select has_function_privilege('${role}', '${fn}', 'execute') v`))[0]!.v;
      for (const f of ["crm_file_cloud_states(uuid)", "proj_dp_link_file(uuid,text,uuid,uuid,text)", "proj_dp_os_extras(uuid)", "proj_plan_file_choices(uuid)", "proj_file_plan_usable(uuid,uuid)"]) { expect(await acl(f, "authenticated"), f).toBe(true); expect(await acl(f, "anon"), f).toBe(false); }
      expect(await acl("crm_cloud_file_record(uuid,uuid,text,text,text,text,bigint,text,text,text,text)", "authenticated")).toBe(false);
      expect(await acl("crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)", "authenticated")).toBe(false);
      expect(await acl("crm_cloud_observe(uuid,text,text,text,text,bigint,uuid,boolean)", "anon")).toBe(false);
    });

    // ================================================================ D5b
    describe("D5b: the checklist's Microsoft state", () => {
      let F1 = "", F2 = "", F3 = "";
      it("S1. cloud OFF: new rows are 'unknown' (never changed or missing), the legacy row is exactly as before, one row per file", async () => {
        await setCloud(false);
        await expect(cRec("item-a", "ra1")).rejects.toThrow(NOCLOUD);
        await setCloud(true);
        F1 = await cRec("item-a", "ra1");
        await setCloud(false);
        const rows = await states(U.jz, E1);
        expect(rows.map((r) => r.file_id).sort()).toEqual([F1, legacyFile].sort());
        expect(await stateOf(U.jz, E1, F1)).toBe("unknown");
        expect(rows.find((r) => r.file_id === F1)!.observed_at).toBeNull();
        expect(await stateOf(U.jz, E1, legacyFile)).toBe("current");
        await setCloud(true);
      });
      it("S2. registering records an observation at the recorded revision: current at once, with no Check now", async () => {
        expect(await stateOf(U.jz, E1, F1)).toBe("current");
        const r = (await admin<Row>(`select observed_version, state, purpose from file_item_refs where workspace_id = '${WSE}' and drive_item_id = 'item-a'`))[0]!;
        expect(r).toMatchObject({ observed_version: "ra1", state: "matched", purpose: "enquiry_file" });
      });
      it("S3. changed in Microsoft (Check now sees a newer revision): the attached row is 'changed'; selecting the latest gives a new row that is 'current' and the old one stays 'changed' (one row each)", async () => {
        await observe("item-a", "ra2");
        expect(await stateOf(U.jz, E1, F1)).toBe("changed");
        F2 = await cRec("item-a", "ra2");
        expect(F2).not.toBe(F1);
        expect(await stateOf(U.jz, E1, F2)).toBe("current");
        expect(await stateOf(U.jz, E1, F1)).toBe("changed");
        const rows = await states(U.jz, E1);
        expect(rows.filter((r) => [F1, F2].includes(r.file_id))).toHaveLength(2);
        expect(new Set(rows.map((r) => r.file_id)).size).toBe(rows.length);
      });
      it("S4. idempotent: registering the same revision again returns the same row and does not turn a newer observation back (no false 'current' for the old revision)", async () => {
        expect(await cRec("item-a", "ra1")).toBe(F1);                                    // the repeat is the same row
        expect(await stateOf(U.jz, E1, F1)).toBe("changed");                              // the existing newer observation (ra2) was not replaced by the repeat
        expect(await stateOf(U.jz, E1, F2)).toBe("current");
        expect(await cRec("item-a", "ra2")).toBe(F2);
        expect(await admin(`select 1 from crm_files where cloud_item_id = 'item-a' and deleted_at is null`)).toHaveLength(2);
      });
      it("S5. a missing observation is 'unknown', never 'missing' or 'changed'; an observation without a version, and an 'unmatched' one, also", async () => {
        await setCloud(true);
        F3 = await cRec("item-b", "rb1");
        await admin(`delete from file_item_refs where workspace_id = '${WSE}' and drive_item_id = 'item-b'`);
        expect(await stateOf(U.jz, E1, F3)).toBe("unknown");
        await observe("item-b", null);
        expect(await stateOf(U.jz, E1, F3)).toBe("unknown");
        await observe("item-b", "rb0", "unmatched");
        expect(await stateOf(U.jz, E1, F3)).toBe("unknown");
      });
      it("S6. 'missing' only when a check recorded the item as gone; an observation OLDER than the record never proves a change", async () => {
        await observe("item-b", null, "missing");                                          // how Check now records a deleted file: no version
        expect(await stateOf(U.jz, E1, F3)).toBe("missing");
        await observe("item-b", "rb1", "missing");
        expect(await stateOf(U.jz, E1, F3)).toBe("missing");
        await observe("item-b", null, "matched");                                          // matched with no version is not evidence of anything
        expect(await stateOf(U.jz, E1, F3)).toBe("unknown");
        await observe("item-b", "rb1", "missing");
        await observe("item-b", "rb1", "moved_out");
        expect(await stateOf(U.jz, E1, F3)).toBe("missing");
        await observe("item-b", "rb-older", "matched");
        await admin(`update file_item_refs set observed_at = now() - interval '1 day' where workspace_id = '${WSE}' and drive_item_id = 'item-b'`);
        expect(await stateOf(U.jz, E1, F3)).toBe("unknown");                              // stale observation, not a change
        await observe("item-b", "rb1", "matched");
        expect(await stateOf(U.jz, E1, F3)).toBe("current");
      });
      it("S7. exact workspace and item: an observation of the same item id in ANOTHER workspace changes nothing", async () => {
        await admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by) values ('${WSE2}', 'item-b', 'enquiry_file', 'x', 'zzz', 'matched', '${U.jz}')`);
        expect(await stateOf(U.jz, E1, F3)).toBe("current");
        expect(await states(U.jz, E2)).toEqual([]);
      });
      it("S8. deleted rows are not listed; a lost enquiry does not matter to the reader; the raw item metadata is never returned", async () => {
        await admin(`update crm_files set deleted_at = now() where id = '${F3}'`);
        expect((await states(U.jz, E1)).map((r) => r.file_id)).not.toContain(F3);
        expect(Object.keys((await states(U.jz, E1))[0]!).sort()).toEqual(["file_id", "observed_at", "state"]);
      });
      it("S9. who may ask: another company, a person with no access to the enquiry and a signed-out caller are refused; the pilot being switched off turns a person's new rows into 'unknown', not an error", async () => {
        await expect(call(U.x2, `(select count(*) from crm_file_cloud_states('${E1}'))`)).rejects.toThrow(/Not allowed/);
        await expect(call(U.outsider, `(select count(*) from crm_file_cloud_states('${E1}'))`)).rejects.toThrow(/Not allowed/);
        await expect(db.asUserCommit(null, async (q) => q(`select * from crm_file_cloud_states('${E1}')`))).rejects.toThrow();
        await expect(call(U.jz, `(select count(*) from crm_file_cloud_states('${id()}'))`)).rejects.toThrow(/Not allowed/);
        await unenrol(U.jz);
        expect(await stateOf(U.jz, E1, F1)).toBe("unknown");
        expect(await stateOf(U.jz, E1, legacyFile)).toBe("current");                       // legacy rows keep their old answer whatever the pilot says
        await enrol(U.jz);
        expect(await stateOf(U.jz, E1, F1)).toBe("changed");
      });
      it("S10. legacy rows keep every old result: current, changed, missing (no observation or not matched)", async () => {
        await admin(`update file_item_refs set observed_version = 'v2' where workspace_id = '${WSE}' and drive_item_id = 'legacy-1'`);
        expect(await stateOf(U.jz, E1, legacyFile)).toBe("changed");
        await admin(`update file_item_refs set state = 'missing' where workspace_id = '${WSE}' and drive_item_id = 'legacy-1'`);
        expect(await stateOf(U.jz, E1, legacyFile)).toBe("missing");
        await admin(`delete from file_item_refs where workspace_id = '${WSE}' and drive_item_id = 'legacy-1'`);
        expect(await stateOf(U.jz, E1, legacyFile)).toBe("missing");
        await admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by) values ('${WSE}', 'legacy-1', 'enquiry_file', 'old.pdf', 'v1', 'matched', '${U.jz}')`);
        expect(await stateOf(U.jz, E1, legacyFile)).toBe("current");
      });
      it("S11. a Sales read of an ordinary private file or link is unaffected (not listed unless it is a legacy attach)", async () => {
        await admin(`insert into crm_files (opportunity_id, company_id, kind, label, url, purpose, uploaded_by) values ('${E1}', '${CO}', 'link', 'a link', 'https://files.example.test/x', 'other', '${U.jz}')`);
        const rows = await states(U.jz, E1);
        expect(rows.map((r) => r.file_id)).toContain(legacyFile);
        expect(rows.every((r) => ["current", "changed", "missing", "unknown"].includes(r.state))).toBe(true);
      });
    });

    // ================================================================ plan route
    describe("the delivery plan route", () => {
      let CF = "", CF_OUT = "", CF_EXPORT = "", CF_PROT = "", CF_OTHERPROJ = "", PRIV = "", RESTR = "", LNK = "", LNK_DEL = "";
      const link = (u: string, target: string, tid: string, file: string, role = "reference") => call<Row>(u, `proj_dp_link_file('${P}', '${target}', '${tid}', '${file}', '${role}')`);
      const extras = (u: string) => call<Row>(u, `proj_dp_os_extras('${P}')`);
      const choices = (u: string) => call<Row[]>(u, `proj_plan_file_choices('${P}')`);

      it("L0. fixtures: a task working file, an output, a protected item, an export, a private file, a restricted file, a link, another project's file", async () => {
        await setCloud(true);
        CF = await pRec(U.eng, "work-1", "rw1");
        CF_OUT = await pRec(U.eng, "work-out", "ro1", "out.mp4");
        CF_EXPORT = await pRec(U.eng, "work-exp", "re1", "exp.mp4");
        CF_PROT = await pRec(U.eng, "prot-item-9", "rp1", "prot.mp4");
        CF_OTHERPROJ = await srv<string>(`proj_cloud_file_record('${U.pm}', '${WSP2}', 'work-2', 'rw2', 'etag-rw2', 'other.mp4', 10, 'video/mp4', 'selected')`);
        PRIV = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', 'Moodboard', 'm.pdf', '${P}/${id()}/${id()}-m.pdf', 'application/pdf', 10, '${U.pm}') returning id`))[0]!.id;
        RESTR = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, restricted, uploaded_by) values ('${P}', 'file', 'Contract', 'c.pdf', '${P}/${id()}/${id()}-c.pdf', 'application/pdf', 10, true, '${U.pm}') returning id`))[0]!.id;
        LNK = (await admin<{ id: string }>(`insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${P}', 'link', 'Board', 'https://files.example.test/board', '${U.pm}') returning id`))[0]!.id;
        // CF_OUT is a submitted output version's file (the Microsoft submission sets the transaction-local flag); CF_EXPORT's item is a recorded submission export; CF_PROT's item is a Protected copy's item
        await admin(`select set_config('enginious.cloud_output', 'on', true);
          insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 1, '${CF_OUT}', '${U.eng}');`);
        await admin(`insert into file_item_refs (workspace_id, drive_item_id, purpose, task_id, language, observed_name, observed_version, state, recorded_by) values ('${WSP}', 'work-exp', 'submission_export', '${TASK}', 'en', 'exp.mp4', 're1', 'matched', '${U.eng}')`);
        await admin(`set session_replication_role = replica;
          insert into proj_output_protected_copies (version_id, workspace_id, source_item_id, source_version_id, protected_item_id, protected_version_id, sha256, size_bytes, recorded_by) values ('${id()}', '${WSP}', 'src-x', 'v', 'prot-item-9', 'pv', '${"a".repeat(64)}', 10, '${U.eng}');
          set session_replication_role = origin;`);
      });
      it("L1. the plan rule: proj_file_usable still refuses the Microsoft file (unchanged); the plan rule allows the task working file only", async () => {
        expect((await admin<{ d: string }>(`select pg_get_functiondef('proj_file_usable(uuid,uuid)'::regprocedure) d`))[0]!.d).toContain("enginious.cloud_output");     // still refuses a Microsoft file outside the Microsoft submission
        expect(await call(U.pm, `proj_file_plan_usable('${CF}', '${P}')`)).toBe(true);
        for (const f of [CF_OUT, CF_EXPORT, CF_PROT, CF_OTHERPROJ]) expect(await call(U.pm, `proj_file_plan_usable('${f}', '${P}')`), f).toBe(false);
        expect(await call(U.pm, `proj_file_plan_usable('${PRIV}', '${P}')`)).toBe(true);        // ordinary rows: exactly proj_file_usable
        expect(await call(U.eng, `proj_file_plan_usable('${RESTR}', '${P}')`)).toBe(false);
        expect(await call(U.pm, `proj_file_plan_usable('${RESTR}', '${P}')`)).toBe(true);
        expect(await call(U.pm, `proj_file_plan_usable('${LNK}', '${P}')`)).toBe(true);
        expect(await call(U.outsider, `proj_file_plan_usable('${CF}', '${P}')`)).toBe(false);
        expect(await call(U.pm, `proj_file_plan_usable('${id()}', '${P}')`)).toBe(false);
      });
      it("L2. attach a task-backed Microsoft file as reference and as installation evidence to an item, a line and an input; the same file twice is one link (idempotent); reload lists it; the exact revision opens", async () => {
        const a = await link(U.pm, "item", ITEM, CF);
        expect(a.created).toBe(true);
        expect(await link(U.pm, "item", ITEM, CF)).toMatchObject({ existing: true, id: a.id });
        await link(U.pm, "line", LINE, CF, "install_evidence");
        await link(U.pm, "input", INPUT, CF, "reference");
        expect((await extras(U.mem)).file_links.some((l: Row) => l.file_id === CF)).toBe(false);     // a member who is not on the pilot sees no Microsoft attachment (and cannot open it)
        await expect(call(U.mem, `proj_cloud_file_open('${CF}')`)).rejects.toThrow(OFF);
        await enrol(U.mem);
        const e = await extras(U.mem);
        const mine = (e.file_links as Row[]).filter((l) => l.file_id === CF);
        expect(mine.map((l) => [l.target_type, l.role]).sort()).toEqual([["input", "reference"], ["item", "reference"], ["line", "install_evidence"]]);
        expect(mine[0]).toMatchObject({ kind: "cloud", label: "work.mp4" });
        expect(Object.keys(mine[0]!).sort()).toEqual(["file_id", "id", "kind", "label", "linked_at", "linked_by_name", "mime_type", "role", "size_bytes", "target_id", "target_type"]);   // no item id, revision or address
        const open = await call<Row>(U.mem, `proj_cloud_file_open('${CF}')`);
        expect(open).toMatchObject({ file_id: CF, item_id: "work-1", revision: "rw1", etag: "etag-rw1" });
        expect(JSON.stringify(open)).not.toMatch(/https?:/);                                // the database holds no temporary address
        expect(await admin(`select 1 from storage.objects`)).toHaveLength(0);               // no storage object is ever made
      });
      it("L3. the picker offers exactly what the link accepts: the working file, the ordinary files and the link; not outputs, exports, Protected items, another project's file, nor a restricted file to a non-manager", async () => {
        const forEng = (await choices(U.eng)).map((c) => c.id);
        expect(forEng).toContain(CF); expect(forEng).toContain(PRIV); expect(forEng).toContain(LNK);
        for (const f of [CF_OUT, CF_EXPORT, CF_PROT, CF_OTHERPROJ, RESTR]) expect(forEng, f).not.toContain(f);
        expect((await choices(U.pm)).map((c) => c.id)).toContain(RESTR);
        expect(Object.keys((await choices(U.eng))[0]!).sort()).toEqual(["id", "kind", "name"]);
        await expect(choices(U.outsider)).rejects.toThrow(/Project not found/);
        // every offered file links; every refused file stays refused
        for (const c of await choices(U.pm)) await link(U.pm, "item", ITEM, c.id).catch((e) => { throw new Error(`offered but refused: ${c.id}: ${e}`); });
      });
      it("L4. refused: a submitted output's file, an export item, a Protected item, another project's file, an unknown file", async () => {
        for (const f of [CF_OUT, CF_EXPORT, CF_PROT, CF_OTHERPROJ]) await expect(link(U.pm, "item", ITEM, f), f).rejects.toThrow(/not available/);
        await expect(link(U.pm, "item", ITEM, id())).rejects.toThrow(/not available/);
      });
      it("L5. a workshop photo role is not allowed for a Microsoft file, with an accurate message; ordinary files keep every role", async () => {
        await expect(link(U.pm, "item", ITEM, CF, "workshop_photo")).rejects.toThrow(/reference or as installation evidence/);
        await expect(link(U.pm, "item", ITEM, PRIV, "workshop_photo")).resolves.toMatchObject({ created: true });
        await expect(link(U.pm, "item", ITEM, CF, "passport")).rejects.toThrow(/Choose reference/);
      });
      it("L6. target-level edit authority is kept: a member with no section cannot attach, a restricted file is refused to a non-manager, a target of another project is refused", async () => {
        await expect(link(U.mem, "item", ITEM, CF)).rejects.toThrow(/cannot attach/);
        await expect(link(U.eng, "item", ITEM, RESTR)).rejects.toThrow();
        await expect(link(U.outsider, "item", ITEM, CF)).rejects.toThrow();
        await expect(link(U.pm, "item", id(), CF)).rejects.toThrow(/cannot attach/);
      });
      it("L7. the pilot or the owner's switch OFF: the plan does not offer, link, list or open the Microsoft file; the earlier link returns when it is switched back on; private files and links never move", async () => {
        await setCloud(false);
        expect((await choices(U.pm)).map((c) => c.id)).not.toContain(CF);
        expect((await choices(U.pm)).map((c) => c.id)).toContain(PRIV);
        await expect(link(U.pm, "line", LINE, CF)).rejects.toThrow(NOCLOUD);
        expect((await extras(U.pm)).file_links.map((l: Row) => l.file_id)).not.toContain(CF);
        expect((await extras(U.pm)).file_links.map((l: Row) => l.file_id)).toContain(PRIV);
        await expect(call(U.pm, `proj_cloud_file_open('${CF}')`)).rejects.toThrow(NOCLOUD);
        await setCloud(true);
        await unenrol(U.eng);
        await expect(call(U.eng, `proj_dp_link_file('${P}', 'item', '${ITEM}', '${CF}', 'reference')`)).rejects.toThrow();    // not on the pilot (and no section): refused
        expect((await choices(U.eng)).map((c) => c.id)).not.toContain(CF);
        expect((await extras(U.eng)).file_links.map((l: Row) => l.file_id)).not.toContain(CF);
        await enrol(U.eng);
        expect((await extras(U.eng)).file_links.map((l: Row) => l.file_id)).toContain(CF);
        expect((await extras(U.pm)).file_links.map((l: Row) => l.file_id)).toContain(PRIV);
      });
      it("L8. a changed file: a new revision is its own reference; the plan link keeps pointing at the exact revision attached and opens that one", async () => {
        const v2 = await pRec(U.eng, "work-1", "rw2", "work.mp4");
        expect(v2).not.toBe(CF);
        expect(await call<Row>(U.mem, `proj_cloud_file_open('${CF}')`)).toMatchObject({ revision: "rw1" });
        expect((await extras(U.mem)).file_links.filter((l: Row) => l.file_id === v2)).toHaveLength(0);
        await link(U.pm, "item", ITEM, v2);
        expect((await extras(U.mem)).file_links.filter((l: Row) => l.file_id === CF)).not.toHaveLength(0);
        expect(await call<Row>(U.mem, `proj_cloud_file_open('${v2}')`)).toMatchObject({ revision: "rw2" });
      });
      it("L9. a second reader without access sees and opens nothing; a removed file is not listed; unlink removes only the link", async () => {
        await expect(extras(U.outsider)).rejects.toThrow(/Project not found/);
        await expect(call(U.outsider, `proj_cloud_file_open('${CF}')`)).rejects.toThrow(/Not allowed/);
        const l = (await extras(U.pm)).file_links.find((x: Row) => x.file_id === CF && x.target_type === "item");
        await call(U.pm, `proj_dp_unlink_file('${l.id}')`);
        expect((await extras(U.pm)).file_links.some((x: Row) => x.id === l.id)).toBe(false);
        expect(await admin(`select 1 from proj_files where id = '${CF}' and deleted_at is null`)).toHaveLength(1);
        LNK_DEL = LNK;
        await admin(`delete from proj_trk_file_links where file_id = '${LNK_DEL}'`);
        await admin(`update proj_files set deleted_at = now() where id = '${LNK_DEL}'`);
        expect((await extras(U.pm)).file_links.some((x: Row) => x.file_id === LNK_DEL)).toBe(false);
      });
      it("L10. a file that later becomes a submitted output disappears from the plan list (never shown as an attachment) and cannot be linked again", async () => {
        await admin(`select set_config('enginious.cloud_output', 'on', true);
          insert into proj_task_output_versions (project_id, task_id, version_no, file_id, submitted_by) values ('${P}', '${TASK}', 2, '${CF}', '${U.eng}');`);
        expect((await extras(U.pm)).file_links.some((x: Row) => x.file_id === CF)).toBe(false);
        await expect(link(U.pm, "line", LINE, CF, "install_evidence")).rejects.toThrow(/not available/);
      });
      it("L10b. owner usability: the retained plan link of that submitted output STILL blocks pack 96 (it is not shown in the plan, but it is evidence and is never deleted); with cloud files OFF the refusal names the attachment, nothing changes, and recovery is forward (switch OFF, keep the schema)", async () => {
        const pack96 = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/manual-sql/crm_file_pilot_96_cloud_files_followup_rollback.sql"), "utf8");
        const cnt = async () => JSON.stringify((await admin(`select (select count(*) from proj_trk_file_links) links, (select count(*) from proj_task_output_versions) outputs, (select count(*) from proj_files where kind = 'cloud') files, (select count(*) from file_cloud_audit) audit`))[0]);
        expect(Number((await admin<{ n: string }>(`select count(*) n from proj_trk_file_links where file_id = '${CF}'`))[0]!.n)).toBeGreaterThan(0);   // the link is retained although the plan list no longer shows it
        await setCloud(false);                                                    // owner step 1: switch OFF (pack 47 OFF or the emergency pack 48); the schema stays installed
        const before = await cnt();
        mkdirSync(path.join(path.dirname(new URL(import.meta.url).pathname), "../../../.proof-out5"), { recursive: true });
        appendFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "../../../.proof-out5/pack-counts.txt"), `L10 pack 96 BEFORE (cloud OFF, retained link of a submitted output): ${before}\n`);
        await expect(admin(pack96)).rejects.toThrow(/REFUSED: \d+ delivery-plan attachment\(s\) of Microsoft files exist/);
        expect(await cnt()).toBe(before);
        appendFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "../../../.proof-out5/pack-counts.txt"), `L10 pack 96 AFTER (refused): ${await cnt()}\n`);
        expect(await admin(`select 1 from pg_proc where proname = 'proj_file_plan_usable'`)).toHaveLength(1);   // the follow-up is still installed
        await setCloud(true);
      });
      it("L11. the generic output path still refuses a Microsoft file (the plan rule is not reachable from it)", async () => {
        await call(U.pm, `proj_set_task_output('${TASK}', 'Fictional video', 1, true, null)`);
        await expect(call(U.eng, `proj_submit_task_output('${TASK}', '${CF_EXPORT}', null, 1, null, false, 'generic-key-009', null)`)).rejects.toThrow(/Microsoft submission|not available/);
      });
    });

    it("I1. the follow-up applied a third time changes no row and no function ACL", async () => {
      const snap = async () => JSON.stringify({ r: await admin(`select (select count(*) from file_item_refs) a, (select count(*) from crm_files) b, (select count(*) from proj_files) c, (select count(*) from proj_trk_file_links) d`),
        f: await admin(`select p.oid::regprocedure::text f, p.proacl::text acl from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' order by 1`) });
      const a = await snap();
      await db.applyMigration(MINE);
      expect(await snap()).toBe(a);
    });
  });
});

