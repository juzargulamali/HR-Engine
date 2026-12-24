import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Microsoft file management, ROUND 2 corrections (migration 20270126000100, amended in place). Fictional data; local disposable database; no Microsoft call. Each block reproduces a QA finding:
//   1. a rename moves the eTag and not the cTag: the same content must not be refused again and again, while a content change is always refused (cloud_same_content);
//   2. the destination must be the one the database recorded for the CURRENT attempt (folder, reported item, creation window), and the server-recorded attempt can be read back to resume;
//   3. a cheap precheck says "no" BEFORE any Microsoft read (cloud OFF, mismatched approved configuration, expired verification, authority);
//   4. incomplete visibility is recorded durably with its verification basis;
//   5. the task-wide latest version and a batch summary replace per-version calls.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const MINE = "20270126000100_microsoft_file_management.sql";
const M3 = "20270124000300_proj_file_reference_guard.sql";
const id = () => randomUUID();
const CO = id();
const U = { jz: id(), pm: id(), eng: id(), rev: id(), outsider: id() };
const T = "tenant-1", S = "site-1", D = "drive-1", WR = "WORK-ROOT", PR = "PROT-ROOT";
const BIG = 5_000_000_000;

describe("Microsoft file management: round 2 corrections", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const srv = async <T = unknown>(expr: string): Promise<T> => (await admin<{ v: T }>(`select ${expr} as v`))[0]!.v;
  const setCloud = (on: boolean) => admin(`update file_integration_settings set cloud_files_enabled = ${on} where company_id = '${CO}'`);
  const verify = () => admin(`select file_protected_verification_set('${CO}', '${T}', '${S}', '${D}', '${PR}', 'Owner A', 'checked in SharePoint')`);
  const unverify = () => admin(`select file_protected_verification_clear('${CO}')`);
  let P1 = "", T1 = "", WSP = "";
  let n = 0;

  // one complete submission of a fresh source revision; returns the version id and the claim facts
  type Src = { item: string; rev: string; etag: string; ctag: string; size: number; lang?: string };
  const newSource = (item: string): Src => ({ item, rev: `current:ct-${item}-${++n}`, etag: `et-${item}-${n}`, ctag: `ct-${item}-${n}`, size: BIG, lang: "en" });
  const claim = (u: string, key: string, s: Src, etag = s.etag) =>
    call<{ state: string; version_id?: string }>(u, `proj_pilot_submission_claim_meta('${T1}', '${key}', '${WSP}', '${s.item}', '${s.rev}', '${etag}', '${s.ctag}', ${s.size}, '${s.lang ?? "en"}')`);
  const record = (u: string, s: Src, etag = s.etag, name = "Cut.mp4") =>
    srv<string>(`proj_cloud_file_record('${u}', '${WSP}', '${s.item}', '${s.rev}', '${etag}', '${name}', ${s.size}, 'video/mp4', 'selected', null, '${s.ctag}')`);
  const submit = (u: string, file: string, key: string, vis = false) =>
    call<{ id: string; version_no: number }>(u, `proj_pilot_submit_task_output_meta('${T1}', '${file}', 1, null, '${key}', null, '${WSP}', ${vis})`);
  const submitAll = async (item: string, vis = false) => {
    const s = newSource(item), key = `r2-key-${n}-${id().slice(0, 8)}`;
    await claim(U.eng, key, s);
    const f = await record(U.eng, s);
    const v = await submit(U.eng, f, key, vis);
    return { s, key, f, v: v.id, no: v.version_no };
  };
  const start = (v: string, name = "Cut.mp4") => srv<{ state: string; attempt_no?: number }>(`proj_copy_attempt_start('${U.eng}', '${v}', '${name}')`);
  const note = (v: string, a: number, folder: string, parent: string | null = "prot-project-folder") => srv(`proj_copy_attempt_note_folder('${U.eng}', '${v}', ${a}, '${folder}', ${parent ? `'${parent}'` : "null"})`);
  const reg = (v: string, a: number, s: Src, o: { sEtag?: string; sCtag?: string; di?: string; de?: string; dc?: string; dp?: string; created?: string | null; vis?: boolean } = {}) =>
    srv<string>(`proj_cloud_copy_register('${U.eng}', '${v}', ${a}, '${s.item}', '${s.rev}', '${o.sEtag ?? s.etag}', '${o.sCtag ?? s.ctag}', ${s.size}, '${o.di ?? "prot-" + s.item}', 'prot-rev-${s.item}', '${o.de ?? "prot-etag-" + s.item}', '${o.dc ?? "prot-ctag-" + s.item}', ${s.size}, '${o.dp ?? "folder-" + s.item}', ${o.created === null || o.created === undefined ? "null" : `'${o.created}'::timestamptz`}, ${o.vis ?? false})`);
  const decide = (v: string, item: string, o: { etag?: string; ctag?: string; vis?: boolean } = {}) =>
    srv<{ decision: string }>(`proj_pilot_decide_approved_meta('${U.pm}', '${v}', 'prot-${item}', 'prot-rev-${item}', '${o.etag ?? "prot-etag-" + item}', '${o.ctag ?? "prot-ctag-" + item}', ${BIG}, 'ok', ${o.vis ?? false})`);
  const attemptRow = async (v: string, a: number) => (await admin<Record<string, unknown>>(`select * from proj_output_copy_attempts where version_id = '${v}' and attempt_no = ${a}`))[0]!;

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional R2 LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@r2.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((x) => x.endsWith(".sql") && x >= "20261115000000" && x < M3).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.rev}', '${CO}', '{}'), ('${U.outsider}', '${CO}', '{}')`);
    for (const f of readdirSync(MIG).filter((x) => x.endsWith(".sql") && x >= M3).sort()) await db.applyMigration(f);     // through row 89 (the amended file)
    P1 = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-P-2027-0301', 'Fictional job', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
    await admin(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P1}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${P1}', '${U.pm}', 'pm'), ('${P1}', '${U.eng}', 'member'), ('${P1}', '${U.rev}', 'member')`);
    T1 = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P1}', 'Fictional video', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, '${T}', '${S}', '${D}', '${WR}', '${PR}')`);
    for (const u of [U.pm, U.eng, U.rev]) await admin(`insert into file_pilot_participants (company_id, user_id) values ('${CO}', '${u}')`);
    await admin(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('project', '${P1}', '${CO}')`);
    const canon = (await admin<{ p: string }>(`select file_canonical_path('project', '${P1}') as p`))[0]!.p;
    WSP = await srv<string>(`file_workspace_bind('${U.pm}', 'project', '${P1}', '${T}', '${S}', '${D}', 'project-root-1', '${canon}')`);
    await setCloud(true); await verify();
    await call(U.pm, `proj_set_task_output('${T1}', 'Fictional video', 1, true, null)`);
  }, 120_000);
  afterAll(async () => db.teardown());

  // ============================================================================================================================ 1. revision comparison
  describe("1. a rename moves the eTag and not the cTag", () => {
    it("R1. the rule: same revision + size + cTag = same content whatever the eTag; any content change, a missing cTag with another eTag, or another size is NOT the same", async () => {
      const same = (a: string, b: string) => call<boolean>(U.eng, `cloud_same_content(${a}, ${b})`);
      expect(await same("'v1','e1','c1',10", "'v1','e2','c1',10")).toBe(true);        // rename: eTag moved, cTag same
      expect(await same("'v1','e1','c1',10", "'v1','e1','c1',10")).toBe(true);
      expect(await same("'v1','e1','c1',10", "'v1','e2','c2',10")).toBe(false);       // content edit
      expect(await same("'v1','e1','c1',10", "'v2','e1','c1',10")).toBe(false);       // another revision id
      expect(await same("'v1','e1','c1',10", "'v1','e1','c1',11")).toBe(false);       // another size
      expect(await same("'v1','e1',null,10", "'v1','e2',null,10")).toBe(false);       // no cTag on either side: eTag must match
      expect(await same("'v1','e1',null,10", "'v1','e2','c1',10")).toBe(false);
      expect(await same("'v1','e1',null,10", "'v1','e1','c1',10")).toBe(true);        // same eTag, one side has no cTag
      expect(await same("'v1','e1','c1',10", "'v1','e1','c2',10")).toBe(false);       // same eTag but cTag disagrees
      expect(await same("'current:CT','e1',null,10", "'current:CT','e2',null,10")).toBe(true);   // current:<cTag> carries its cTag
      expect(await same("'current:CT','e1',null,10", "'current:CT2','e1',null,10")).toBe(false);
      expect(await same("null,'e1','c1',10", "null,'e1','c1',10")).toBe(false);
    });

    it("R2. a rename between listing and submitting: the same claim, the same file reference and the same version are accepted; the claim takes the fresh eTag; a content change is refused", async () => {
      const s = newSource("ren-1"), key = "r2-ren-key-0001";
      expect(await claim(U.eng, key, s)).toMatchObject({ state: "claimed" });
      const f = await record(U.eng, s);
      expect(await record(U.eng, s, "et-renamed-1")).toBe(f);                                        // a fresh selection after a rename is the SAME reference (no second row, no repeated refusal)
      expect(await claim(U.eng, key, s, "et-renamed-1")).toMatchObject({ state: "busy" });           // not 'mismatch'
      expect((await admin<{ source_etag: string }>(`select source_etag from proj_pilot_submission_claims where client_key = '${key}'`))[0]!.source_etag).toBe("et-renamed-1");
      const v = await submit(U.eng, f, key);                                                          // file row holds the old eTag, claim the new: same content
      expect(v.version_no).toBeGreaterThan(0);
      // content change under the same key / the same item: refused or a new reference, never silently the same
      expect(await claim(U.eng, key, { ...s, rev: "current:other" }, "x")).toMatchObject({ state: "mismatch" });
      expect(await claim(U.eng, key, { ...s, ctag: "ct-other" }, "et-other")).toMatchObject({ state: "mismatch" });
      expect(await claim(U.eng, key, { ...s, size: BIG + 1 }, "et-renamed-1")).toMatchObject({ state: "mismatch" });
      await expect(srv(`proj_cloud_file_record('${U.eng}', '${WSP}', '${s.item}', '${s.rev}', 'et-x', 'Cut.mp4', ${s.size}, null, 'selected', null, 'ct-different')`)).rejects.toThrow(/different content/);
      const fresh = await record(U.eng, { ...s, rev: "current:ct-edited", ctag: "ct-edited" }, "et-edited");       // a changed file is a NEW reference; the earlier one stays
      expect(fresh).not.toBe(f);
      expect((await admin(`select 1 from proj_files where id = '${f}' and deleted_at is null`))).toHaveLength(1);
    });

    it("R3. a rename of the SOURCE during the copy and of the PROTECTED copy before approval do not force a refusal; a content change in either always does; the earlier evidence is preserved", async () => {
      const x = await submitAll("ren-2");
      const a = await start(x.v);
      await note(x.v, a.attempt_no!, "folder-ren-2");
      await expect(reg(x.v, a.attempt_no!, x.s, { sCtag: "ct-edited-during-copy" })).rejects.toThrow(/not the revision that was submitted/);          // an edit during the copy
      const e = await reg(x.v, a.attempt_no!, x.s, { sEtag: "et-renamed-during-copy" });                                                             // rename: same content
      expect(e).toBeTruthy();
      const row = (await admin<Record<string, unknown>>(`select source_etag, protected_etag, evidence_kind from proj_output_protected_copies where version_id = '${x.v}'`))[0]!;
      expect(row).toMatchObject({ source_etag: x.s.etag, protected_etag: "prot-etag-ren-2", evidence_kind: "metadata" });                           // the RECORDED identity is evidence
      await expect(decide(x.v, "ren-2", { etag: "prot-etag-OTHER", ctag: "prot-ctag-OTHER" })).rejects.toThrow(/does not match the recorded copy/);   // content change of the copy
      expect((await decide(x.v, "ren-2", { etag: "prot-etag-renamed" })).decision).toBe("approved");                                                  // the copy was renamed: same cTag, accepted
      expect((await admin<{ protected_etag: string }>(`select protected_etag from proj_output_approval_checks where version_id = '${x.v}' and consumed_at is not null`))[0]!.protected_etag).toBe("prot-etag-ren-2");
      // a fresh selection of a NEW revision of the same item: a new version; the earlier version and its evidence row stay untouched
      const y = await submitAll("ren-2");
      expect((await admin(`select 1 from proj_output_protected_copies where version_id = '${x.v}'`))).toHaveLength(1);
      expect((await admin<{ status: string }>(`select status from proj_task_output_versions where id = '${x.v}'`))[0]!.status).toBe("approved");
      expect(y.v).not.toBe(x.v);
    });
  });

  // ============================================================================================================================ 2. destination identity
  describe("2. the registered destination is the one recorded for the current attempt", () => {
    it("R4. folder, parent, reported item and creation window are enforced from the recorded attempt; resume returns what the server recorded; a conflicting monitor result ends the attempt as ambiguous", async () => {
      const y = await submitAll("dst-1");
      const a1 = (await start(y.v)).attempt_no!;
      expect(a1).toBe(1);
      expect(await srv(`proj_copy_attempt_resume('${U.eng}', '${y.v}')`)).toMatchObject({ state: "started", attempt_no: 1, folder_item_id: null, expected_dest_item_id: null, source_item_id: y.s.item, source_revision: y.s.rev, source_size: BIG });
      await expect(reg(y.v, a1, y.s)).rejects.toThrow(/folder of this copy was not recorded/);                          // nothing recorded at the attempt: no evidence
      await note(y.v, a1, "folder-dst-1", "prot-project-folder");
      await expect(note(y.v, a1, "folder-dst-1", "another-parent")).rejects.toThrow(/different parent folder/);
      const r = await srv<Record<string, unknown>>(`proj_copy_attempt_resume('${U.eng}', '${y.v}')`);
      expect(r).toMatchObject({ state: "started", folder_item_id: "folder-dst-1", folder_parent_id: "prot-project-folder", can_start_new: false });
      expect(String(r.started_at)).toMatch(/^20/);
      await expect(reg(y.v, a1, y.s, { dp: "a-replaced-folder-with-the-same-name" })).rejects.toThrow(/not in the folder recorded for this attempt/);
      await expect(reg(y.v, a1, y.s, { dp: "prot-project-folder" })).rejects.toThrow(/not in the folder recorded for this attempt/);     // the parent folder is not the claim folder
      await srv(`proj_copy_attempt_note_destination('${U.eng}', '${y.v}', ${a1}, 'prot-dst-1')`);
      await srv(`proj_copy_attempt_note_destination('${U.eng}', '${y.v}', ${a1}, 'prot-dst-1')`);                       // the same report again
      await expect(srv(`proj_copy_attempt_note_destination('${U.eng}', '${y.v}', ${a1}, '${y.s.item}')`)).rejects.toThrow(/different item from the source/);
      await expect(reg(y.v, a1, y.s, { di: "prot-some-other-file" })).rejects.toThrow(/not the item the copy reported/);
      await expect(reg(y.v, a1, y.s, { dp: "folder-dst-1", created: new Date(Date.now() - 3600_000).toISOString() })).rejects.toThrow(/not created during this attempt/);   // there before the attempt started
      await expect(reg(y.v, a1, y.s, { dp: "folder-dst-1", created: new Date(Date.now() + 3600_000).toISOString() })).rejects.toThrow(/not created during this attempt/);   // from the future
      expect((await srv<Record<string, unknown>>(`proj_copy_attempt_resume('${U.eng}', '${y.v}')`)).expected_dest_item_id).toBe("prot-dst-1");
      // a conflicting second monitor result: the attempt is ambiguous, nothing registers, a new attempt can follow
      await srv(`proj_copy_attempt_note_destination('${U.eng}', '${y.v}', ${a1}, 'prot-dst-DIFFERENT')`);
      expect(await srv(`proj_copy_attempt_resume('${U.eng}', '${y.v}')`)).toMatchObject({ state: "ambiguous", can_start_new: true });
      await expect(reg(y.v, a1, y.s, { dp: "folder-dst-1", di: "prot-dst-1" })).rejects.toThrow(/replaced by a newer attempt/);
      const a2 = (await start(y.v)).attempt_no!;
      expect(a2).toBe(2);
      await note(y.v, a2, "folder-dst-1b", "prot-project-folder");
      await expect(reg(y.v, a1, y.s, { dp: "folder-dst-1", di: "prot-dst-1" })).rejects.toThrow(/replaced by a newer attempt/);       // a late result of the superseded attempt
      await expect(reg(y.v, a2, y.s, { dp: "folder-dst-1" })).rejects.toThrow(/not in the folder recorded for this attempt/);          // the old attempt's folder is not this attempt's
      expect(await reg(y.v, a2, y.s, { dp: "folder-dst-1b", created: new Date().toISOString() })).toBeTruthy();
      expect(await srv(`proj_copy_attempt_resume('${U.eng}', '${y.v}')`)).toMatchObject({ state: "done", attempt_no: 2, folder_item_id: "folder-dst-1b" });
      expect((await attemptRow(y.v, 2)).dest_created_at).not.toBeNull();
      await expect(srv(`proj_copy_attempt_resume('${U.rev}', '${y.v}')`)).rejects.toThrow();                            // acts for a verified assignee or manager only
      await expect(call(U.eng, `proj_copy_attempt_resume('${U.eng}', '${y.v}')`)).rejects.toThrow(/permission denied/);
    });
  });

  // ============================================================================================================================ 3. authority before any Microsoft read
  describe("3. the precheck refuses BEFORE any Microsoft read", () => {
    const pre = (u: string, v: string, o: { t?: string; s?: string; d?: string; w?: string; p?: string } = {}) =>
      srv<string>(`proj_cloud_approval_precheck('${u}', '${v}', '${o.t ?? T}', '${o.s ?? S}', '${o.d ?? D}', '${o.w ?? WR}', '${o.p ?? PR}')`);
    it("R5. pilot ON + cloud OFF refuses; mismatched approved configuration refuses; expired, missing verification refuse; then authority; 'ok' only when every fact holds", async () => {
      const z = await submitAll("pre-1");
      const a = (await start(z.v)).attempt_no!;
      expect(await pre(U.pm, z.v)).toBe("no_evidence");                                                   // no verified protected copy yet
      await note(z.v, a, "folder-pre-1");
      await reg(z.v, a, z.s);
      expect(await pre(U.pm, z.v)).toBe("ok");
      // the original pilot is ON for this person and record; only the cloud switch is OFF
      expect(await call(U.pm, `file_pilot_enabled('project', '${P1}')`)).toBe(true);
      await setCloud(false);
      expect(await pre(U.pm, z.v)).toBe("cloud_off");
      await setCloud(true);
      for (const o of [{ t: "other-tenant" }, { s: "other-site" }, { d: "other-drive" }, { w: "OTHER-WORK" }, { p: "OTHER-PROT" }, { p: "" }]) expect(await pre(U.pm, z.v, o), JSON.stringify(o)).toBe("config_mismatch");
      await admin(`update file_integration_settings set protected_verified_at = now() - interval '91 days' where company_id = '${CO}'`);
      expect(await pre(U.pm, z.v)).toBe("verification_expired");
      await unverify();
      expect(await pre(U.pm, z.v)).toBe("not_verified");
      await verify();
      expect(await pre(U.pm, z.v)).toBe("ok");
      // authority
      expect(await pre(U.eng, z.v)).toBe("own_work");                                                     // anti-self-approval is visible before any read
      expect(await pre(U.rev, z.v)).toBe("not_reviewer");
      expect(await pre(U.outsider, z.v)).toBe("pilot_off");
      expect(await pre(U.pm, id())).toBe("version_not_found");
      await admin(`update file_pilot_scopes set removed_at = now() where scope_id = '${P1}'`);
      expect(await pre(U.pm, z.v)).toBe("pilot_off");
      await admin(`update file_pilot_scopes set removed_at = null where scope_id = '${P1}'`);
      await admin(`update file_integration_settings set microsoft_enabled = false where company_id = '${CO}'`);
      expect(await pre(U.pm, z.v)).toBe("pilot_off");
      await admin(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
      // a newer version: the old one is superseded and the new one has no evidence yet
      const z2 = await submitAll("pre-1");
      expect(await pre(U.pm, z.v)).toBe("not_awaiting");
      expect(await pre(U.pm, z2.v)).toBe("no_evidence");
      await expect(call(U.pm, `proj_cloud_approval_precheck('${U.pm}', '${z.v}', '${T}', '${S}', '${D}', '${WR}', '${PR}')`)).rejects.toThrow(/permission denied/);   // the app role cannot call it
      // it decides nothing: the guard and the decision function still refuse a direct approval
      await expect(call(U.pm, `proj_decide_task_output('${z2.v}', 'approved', 'x')`)).rejects.toThrow(/not verified|not freshly checked/);
    });
  });

  // ============================================================================================================================ 4. incomplete visibility
  describe("4. incomplete visibility is recorded with its verification basis", () => {
    it("R6. submission, registered copy, approval check and the reviewer view carry visibility_incomplete and the verification date and person; the default records nothing", async () => {
      const q = await submitAll("vis-1", true);
      const sub = (await admin<Record<string, unknown>>(`select visibility_incomplete, visibility_basis_at is not null as has_at, visibility_basis_by from proj_output_pilot_submissions where version_id = '${q.v}'`))[0]!;
      expect(sub).toEqual({ visibility_incomplete: true, has_at: true, visibility_basis_by: "Owner A" });
      const a = (await start(q.v)).attempt_no!;
      await note(q.v, a, "folder-vis-1");
      await reg(q.v, a, q.s, { vis: true });
      expect((await admin<Record<string, unknown>>(`select visibility_incomplete, visibility_basis_by from proj_output_protected_copies where version_id = '${q.v}'`))[0]).toEqual({ visibility_incomplete: true, visibility_basis_by: "Owner A" });
      expect((await attemptRow(q.v, a)).visibility_incomplete).toBe(true);
      expect(await call(U.pm, `proj_protected_copy_get('${q.v}')`)).toMatchObject({ visibility_incomplete: true });
      expect((await decide(q.v, "vis-1", { vis: true })).decision).toBe("approved");
      expect((await admin<Record<string, unknown>>(`select visibility_incomplete, visibility_basis_by from proj_output_approval_checks where version_id = '${q.v}' and consumed_at is not null`))[0]).toEqual({ visibility_incomplete: true, visibility_basis_by: "Owner A" });
      // the default (old calls and every complete view) records nothing
      const p = await submitAll("vis-2");
      expect((await admin<Record<string, unknown>>(`select visibility_incomplete, visibility_basis_at from proj_output_pilot_submissions where version_id = '${p.v}'`))[0]).toEqual({ visibility_incomplete: false, visibility_basis_at: null });
      // a basis cannot be invented or left out
      await expect(admin(`update proj_output_pilot_submissions set visibility_incomplete = true where version_id = '${p.v}'`)).rejects.toThrow(/visibility_basis/);
      // the basis is the verification itself: it survives clearing the verification (the audit of what was relied on)
      await unverify(); await verify();
      expect((await admin<{ visibility_basis_by: string }>(`select visibility_basis_by from proj_output_pilot_submissions where version_id = '${q.v}'`))[0]!.visibility_basis_by).toBe("Owner A");
    });
  });

  // ============================================================================================================================ 5. task-wide latest version and batch
  describe("5. the task-wide latest version and one batch call", () => {
    it("R7. the latest version is across all languages; an empty task is zero (not an error); a failed read is an error; the batch returns every version in one call and marks unreadable ones", async () => {
      const t2 = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P1}', 'Empty task', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
      expect(await call(U.eng, `proj_task_latest_output('${t2}')`)).toEqual({ version_count: 0, latest_version_no: null, latest_version_id: null, latest_status: null, latest_language: null });
      const ar = { ...newSource("lang-ar"), lang: "ar" };
      const key = `r2-ar-${id().slice(0, 8)}`;
      await claim(U.eng, key, ar);
      const v = await submit(U.eng, await record(U.eng, ar, ar.etag, "Arabic cut.mp4"), key);
      const top = (await admin<{ m: number; c: string }>(`select max(version_no) m, count(*)::text c from proj_task_output_versions where task_id = '${T1}'`))[0]!;
      expect(await call(U.eng, `proj_task_latest_output('${T1}')`)).toEqual({ version_count: Number(top.c), latest_version_no: top.m, latest_version_id: v.id, latest_status: "awaiting", latest_language: "ar" });
      await expect(call(U.outsider, `proj_task_latest_output('${T1}')`)).rejects.toThrow(/Not allowed/);
      await expect(call(U.eng, `proj_task_latest_output('${id()}')`)).rejects.toThrow(/Not allowed/);                   // a missing task is an error, never "zero"
      const ids = (await admin<{ id: string }>(`select id from proj_task_output_versions where task_id = '${T1}' order by version_no`)).map((r) => r.id);
      expect(ids.length).toBeGreaterThan(5);
      const out = await call<Record<string, unknown>[]>(U.pm, `proj_output_versions_summary(array[${ids.map((i) => `'${i}'::uuid`).join(",")}, '${id()}'::uuid])`);
      expect(out).toHaveLength(ids.length + 1);
      expect(out.slice(0, ids.length).every((e) => e.version_id && !e.error && typeof e.evidence_state === "string")).toBe(true);
      expect(out[ids.length]).toMatchObject({ error: "unreadable" });
      const withCopy = out.find((e) => e.copy !== null && e.copy !== undefined)!;
      expect(withCopy).toMatchObject({ evidence_kind: "metadata", copy: { evidence_kind: "metadata" } });
      const lang = out.find((e) => e.version_id === v.id)!;
      expect(lang).toMatchObject({ language: "ar", evidence_state: "pending", attempt: { state: "none" }, copy: null });
      expect(await call<Record<string, unknown>[]>(U.outsider, `proj_output_versions_summary(array['${ids[0]}'::uuid])`)).toEqual([{ version_id: ids[0], error: "unreadable" }]);
      await expect(call(U.pm, `proj_output_versions_summary(array(select gen_random_uuid() from generate_series(1, 101)))`)).rejects.toThrow(/at most 100/);
      expect(await call(U.pm, `proj_output_versions_summary(null)`)).toEqual([]);
    });
  });

  // ============================================================================================================================ 7. old callers with the pilot ON and cloud files OFF
  describe("7. the deployed app's old calls on the upgraded schema: pilot ON, cloud files OFF", () => {
    it("R8. the old digest path and the existing reads work; every new Microsoft step is closed with the plain message; the precheck says cloud_off; a missing flag never opens anything", async () => {
      await setCloud(false);
      try {
        const SHA = "a".repeat(64);
        expect(await call(U.pm, `file_pilot_enabled('project', '${P1}')`)).toBe(true);
        expect(await call(U.pm, `file_cloud_enabled('project', '${P1}')`)).toBe(false);
        const t3 = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P1}', 'Old path task', '${U.eng}', '${U.pm}') returning id`))[0]!.id;
        await call(U.pm, `proj_set_task_output('${t3}', 'Old path task', 1, true, null)`);
        expect(await call(U.eng, `proj_pilot_submission_claim('${t3}', 'old-r2-key-0001', '${WSP}', '${SHA}', 'work-old', 'ov1', 'en')`)).toMatchObject({ state: "claimed" });
        await expect(claim(U.eng, "r2-off-key-0001", newSource("off-1"))).rejects.toThrow(/Microsoft file management is not switched on for this company yet/);
        await expect(record(U.eng, newSource("off-2"))).rejects.toThrow(/not switched on for this company yet/);
        const ids = (await admin<{ id: string }>(`select id from proj_task_output_versions where task_id = '${T1}' order by version_no desc limit 2`)).map((r) => r.id);
        expect(await srv<string>(`proj_cloud_approval_precheck('${U.pm}', '${ids[0]}', '${T}', '${S}', '${D}', '${WR}', '${PR}')`)).toBe("cloud_off");
        // reads still work while OFF: the latest-version read, the evidence state and the summary never need the cloud switch
        expect(await call(U.eng, `proj_task_latest_output('${T1}')`)).toMatchObject({ latest_language: "ar" });
        expect(await call<unknown[]>(U.pm, `proj_output_versions_summary(array['${ids[0]}'::uuid])`)).toHaveLength(1);
        expect(await call(U.pm, `proj_pilot_evidence_state('${ids[0]}')`)).toBeTruthy();
      } finally { await setCloud(true); }
    });
  });
});
