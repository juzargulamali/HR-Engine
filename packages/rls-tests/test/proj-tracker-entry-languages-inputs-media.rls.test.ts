import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Enginious OS 2A + 2B (migration 20270120000400_proj_tracker_entry_languages_inputs_media.sql), against a real Postgres. Fictional data throughout.
// Proves: grouping several accepted technologies under one activation once (retry and seed add nothing), language / not-applicable / verification, one input record from request to
// decision (retry, stale version, who may), and file links (same project, readable by the caller, restricted names never listed, one stored file linked in several places).

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { pm: id(), design: id(), member: id(), summary: id(), outsider: id() };
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@tracker-entry.ae')`).join(", ");
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;

describe("Tracker 2A + 2B: grouping, languages, inputs, file links", () => {
  const db = new RlsTestDatabase();
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const count = async (sql: string) => Number((await admin<{ n: string }>(`select count(*) n from (${sql}) x`))[0]!.n);
  const extras = (user: string, project: string) => call<Row>(user, `proj_dp_os_extras('${project}')`);
  const saveItem = (user: string, project: string, fields: Row) => call<Row>(user, `proj_dp_save_item('${project}', null, ${j(fields)})`);
  const quick = (user: string, item: string, section: string, rows: Row[]) => call<Row>(user, `proj_dp_add_lines('${item}', '${section}', ${j(rows)}, false)`);
  const group = (user: string, project: string, groups: Row[], rev: number | null = null) => call<Row>(user, `proj_dp_confirm_scope_links('${project}', ${j(groups)}, ${rev === null ? "null" : rev})`);

  let P = "", OTHER = "", SCREEN = "", F_OPEN = "", F_RESTRICTED = "", F_OTHER = "";

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional UAE', 'AE', 'AED'), ('${CO.b}', 'Fictional Other Co', 'AE', 'AED');
      insert into auth.users (id, email) values ${SQL_USERS};
      insert into inv_company_settings (company_id, reference_code) values ('${CO.a}', 'UAE'), ('${CO.b}', 'OTH');
      insert into proj_company_settings (company_id, reference_code) values ('${CO.a}', 'UAE'), ('${CO.b}', 'OTH');
      insert into proj_company_grants (user_id, company_id, capabilities) values
        ('${U.pm}', '${CO.a}', '{}'), ('${U.design}', '${CO.a}', '{}'), ('${U.member}', '${CO.a}', '{}'), ('${U.summary}', '${CO.a}', '{}'), ('${U.outsider}', '${CO.b}', '{}');
    `);
    const proj = async (co: string, ref: string, name: string, pm: string) => (await admin<{ id: string }>(
      `insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${co}', '${ref}', '${name}', 'internal', 'in_progress', '${pm}', '${pm}') returning id`))[0]!.id;
    P = await proj(CO.a, "UAE-P-2027-0301", "Fictional Activation Project", U.pm);
    OTHER = await proj(CO.b, "OTH-P-2027-0003", "Fictional other company job", U.outsider);
    const techs = [{ name: "LED wall", qty: 2 }, { name: "Media player", qty: 2 }, { name: "Kiosk", qty: 1 }, { name: "Speaker", qty: 1 }];
    await db.seed(`
      insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values
        ('${P}', 'Fictional Hall', 'Asia/Dubai', null, ${j(techs)}), ('${OTHER}', 'Elsewhere', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values
        ('${P}', '${U.pm}', 'pm'), ('${P}', '${U.design}', 'member'), ('${P}', '${U.member}', 'member'), ('${OTHER}', '${U.outsider}', 'pm');
    `);
    SCREEN = (await saveItem(U.pm, P, { title: "Screen 2", needed_by: "2027-06-01", owner_id: U.design })).id;
    await call(U.pm, `proj_dp_delegate('${P}', 'content', '${U.design}')`);
    const file = async (project: string, label: string, restricted: boolean, by: string) => (await admin<{ id: string }>(
      `insert into proj_files (project_id, kind, label, url, restricted, uploaded_by) values ('${project}', 'link', '${label}', 'https://files.example.test/${label.replace(/ /g, "-")}', ${restricted}, '${by}') returning id`))[0]!.id;
    F_OPEN = await file(P, "Moodboard", false, U.pm);
    F_RESTRICTED = await file(P, "Contract scan", true, U.pm);
    F_OTHER = await file(OTHER, "Other company file", false, U.outsider);
  });
  afterAll(async () => db.teardown());

  describe("handover grouping", () => {
    it("lists every accepted technology as unmatched before anything is grouped", async () => {
      const e = await extras(U.pm, P);
      expect(e.scope.map((s: Row) => [s.name, s.state])).toEqual([["LED wall", "unmatched"], ["Media player", "unmatched"], ["Kiosk", "unmatched"], ["Speaker", "unmatched"]]);
    });
    it("groups two technologies under one new activation with the summed quantity, once", async () => {
      const g = [{ title: "Screen 1", technologies: ["LED wall", "Media player"] }];
      const first = await group(U.pm, P, g);
      expect(first).toMatchObject({ linked: 2, existing: 0, created_items: 1 });
      const items = await count(`select 1 from proj_dp_items where project_id = '${P}' and title = 'Screen 1'`);
      expect(items).toBe(1);
      expect((await admin<Row>(`select qty from proj_dp_items where project_id = '${P}' and title = 'Screen 1'`))[0]!.qty).toBe("4.000");
      // Retry (a double submit, or reopening and confirming again): nothing added.
      const again = await group(U.pm, P, g);
      expect(again).toMatchObject({ linked: 0, existing: 2, created_items: 0 });
      expect(await count(`select 1 from proj_dp_items where project_id = '${P}' and title = 'Screen 1'`)).toBe(1);
      expect(await count(`select 1 from proj_trk_scope_links where project_id = '${P}'`)).toBe(2);
      await expect(group(U.pm, P, [{ title: "A", technologies: ["Kiosk"] }, { title: "B", technologies: ["kiosk"] }])).rejects.toThrow(/more than one group/);
      const e = await extras(U.pm, P);
      expect(e.scope.map((s: Row) => [s.name, s.state])).toEqual([["LED wall", "confirmed"], ["Media player", "confirmed"], ["Kiosk", "unmatched"], ["Speaker", "unmatched"]]);
    });
    it("bringing in the accepted scope afterwards adds only the technology that is still unmatched", async () => {
      const r = await call<Row>(U.pm, `proj_dp_seed_scope('${P}')`);
      expect(r).toMatchObject({ added: 2, existing: 2 });
      expect(await count(`select 1 from proj_dp_items where project_id = '${P}' and title in ('LED wall', 'Media player')`)).toBe(0);
      const e = await extras(U.pm, P);
      expect(e.scope.find((s: Row) => s.name === "Kiosk").state).toBe("matched");
    });
    it("a retry under a renamed activation is refused instead of creating a second, empty activation", async () => {
      const before = await count(`select 1 from proj_dp_items where project_id = '${P}'`);
      await expect(group(U.pm, P, [{ title: "Renamed elsewhere", technologies: ["LED wall"] }])).rejects.toThrow(/already grouped under another activation/);
      expect(await count(`select 1 from proj_dp_items where project_id = '${P}'`)).toBe(before);
    });
    it("refuses a technology that is not in the handover, a technology grouped elsewhere, and a repeated name, each whole-batch", async () => {
      await expect(group(U.pm, P, [{ title: "Ghost", technologies: ["Hologram"] }])).rejects.toThrow(/not in the accepted handover/);
      await expect(group(U.pm, P, [{ item_id: SCREEN, technologies: ["LED wall"] }])).rejects.toThrow(/already grouped under another activation/);
      expect(await count(`select 1 from proj_dp_items where project_id = '${P}' and title in ('Ghost', 'A', 'B')`)).toBe(0);
    });
    it("a draft grouping can be removed and grouped again: one live mapping per technology, no extra activation, history kept", async () => {
      const live = () => admin<Row>(`select sl.source_key, i.title, i.removed_at is null live from proj_trk_scope_links sl join proj_dp_items i on i.id = sl.item_id where sl.project_id = '${P}' and sl.source_key in ('tech:led wall', 'tech:media player') order by 1`);
      const itemsOf = () => count(`select 1 from proj_dp_items where project_id = '${P}' and removed_at is null`);
      const old = (await admin<Row>(`select id from proj_dp_items where project_id = '${P}' and title = 'Screen 1' and removed_at is null`))[0]!.id;
      const before = await itemsOf();
      await call(U.pm, `proj_dp_remove_item('${old}')`);
      expect(await itemsOf()).toBe(before - 1);
      // readback: the technologies of a removed grouping read as not grouped (and can be grouped again)
      expect((await extras(U.pm, P)).scope.filter((x: Row) => ["LED wall", "Media player"].includes(x.name)).every((x: Row) => x.state !== "confirmed")).toBe(true);
      const afterSeed = await itemsOf();
      const g = [{ title: "Screen 1", technologies: ["LED wall", "Media player"] }];
      const again = await group(U.pm, P, g);
      expect(again).toMatchObject({ linked: 2, created_items: 1 });
      expect(await itemsOf()).toBe(afterSeed + 1);
      expect(await live()).toEqual([expect.objectContaining({ title: "Screen 1", live: true }), expect.objectContaining({ title: "Screen 1", live: true })]);
      expect(await count(`select 1 from proj_trk_scope_links where project_id = '${P}' and source_key in ('tech:led wall', 'tech:media player')`)).toBe(2);
      // a retry, and a seed afterwards, change nothing
      expect(await group(U.pm, P, g)).toMatchObject({ linked: 0, existing: 2, created_items: 0 });
      await call(U.pm, `proj_dp_seed_scope('${P}')`);
      expect(await itemsOf()).toBe(afterSeed + 1);
      expect((await extras(U.pm, P)).scope.find((x: Row) => x.name === "LED wall").state).toBe("confirmed");
      // the removed activation stays in history (soft removed), and a release lock still protects a grouped activation
      expect(await count(`select 1 from proj_dp_items where id = '${old}' and removed_at is not null`)).toBe(1);
      const cur = (await admin<Row>(`select id from proj_dp_items where project_id = '${P}' and title = 'Screen 1' and removed_at is null`))[0]!.id;
      await admin(`update proj_dp_items set released_at = now() where id = '${cur}'`);
      await expect(call(U.pm, `proj_dp_remove_item('${cur}')`)).rejects.toThrow(/released work/);
      await admin(`update proj_dp_items set released_at = null where id = '${cur}'`);
    });
    it("is the Project Manager's alone, and refuses a stale plan revision", async () => {
      for (const u of [U.design, U.member, U.summary, U.outsider]) await expect(group(u, P, [{ item_id: SCREEN, technologies: ["Kiosk"] }])).rejects.toThrow();
      await expect(group(U.pm, P, [{ item_id: SCREEN, technologies: ["Kiosk"] }], 1)).rejects.toThrow(/plan changed/);
    });
  });

  describe("language, not applicable, verification", () => {
    let EN = "", AR = "";
    beforeAll(async () => {
      const r = await quick(U.pm, SCREEN, "content", [{ description: "Intro video (English)" }, { description: "Intro video (Arabic)" }]);
      const ids = r.lines as string[];
      EN = ids[0]!; AR = ids[1]!;
    });
    it("tags a requirement and keeps each language as its own line", async () => {
      expect(await call(U.design, `proj_dp_set_line_language('${EN}', 'en')`)).toMatchObject({ language: "en" });
      expect(await call(U.pm, `proj_dp_set_line_language('${AR}', 'ar')`)).toMatchObject({ language: "ar" });
      expect(await call(U.pm, `proj_dp_set_line_language('${AR}', 'ar')`)).toMatchObject({ unchanged: true });
      const e = await extras(U.member, P);
      expect(e.line_ext.filter((x: Row) => [EN, AR].includes(x.line_id)).map((x: Row) => x.language).sort()).toEqual(["ar", "en"]);
    });
    it("refuses a language change by someone with no section, and an unknown language", async () => {
      await expect(call(U.member, `proj_dp_set_line_language('${EN}', 'ar')`)).rejects.toThrow(/Only the Project Manager/);
      await expect(call(U.pm, `proj_dp_set_line_language('${EN}', 'fr')`)).rejects.toThrow(/English or Arabic/);
    });
    it("marks an unused language not applicable only when no requirement in it exists", async () => {
      await expect(call(U.pm, `proj_dp_set_item_language('${SCREEN}', 'ar', false)`)).rejects.toThrow(/still Arabic work/);
      const other = (await saveItem(U.pm, P, { title: "Screen 3", needed_by: "2027-06-03" })).id;
      expect(await call(U.design, `proj_dp_set_item_language('${other}', 'ar', false)`)).toMatchObject({ applicable: false });
      const e = await extras(U.member, P);
      expect(e.item_langs).toContainEqual(expect.objectContaining({ item_id: other, language: "ar", applicable: false, set_by_name: expect.any(String) }));
      const nl = await quick(U.pm, other, "content", [{ description: "Loop (Arabic)" }]);
      await expect(call(U.pm, `proj_dp_set_line_language('${nl.lines[0]}', 'ar')`)).rejects.toThrow(/not applicable/);
      await expect(call(U.member, `proj_dp_set_item_language('${other}', 'ar', true)`)).rejects.toThrow();
    });
    it("verifies only finished, released work; verification is separate from approval and can be withdrawn", async () => {
      await expect(call(U.pm, `proj_dp_verify_line('${EN}', true, null)`)).rejects.toThrow(/released work/);
      await call(U.pm, `proj_dp_release('${P}', array['${SCREEN}']::uuid[])`);
      await expect(call(U.pm, `proj_dp_verify_line('${EN}', true, null)`)).rejects.toThrow(/Finish and approve/);
      await admin(`update proj_tasks set status = 'done', completed_at = now() where id = (select task_id from proj_dp_lines where id = '${EN}')`);
      expect(await call(U.design, `proj_dp_verify_line('${EN}', true, 'Played on both players')`)).toMatchObject({ verified: true });
      expect(await call(U.design, `proj_dp_verify_line('${EN}', true, null)`)).toMatchObject({ unchanged: true });
      const e = await extras(U.member, P);
      expect(e.line_ext.find((x: Row) => x.line_id === EN)).toMatchObject({ verified_note: "Played on both players" });
      expect(e.line_ext.find((x: Row) => x.line_id === AR).verified_at).toBeNull();
      await expect(call(U.member, `proj_dp_verify_line('${EN}', false, null)`)).rejects.toThrow();
      expect(await call(U.pm, `proj_dp_verify_line('${EN}', false, 'Replayed')`)).toMatchObject({ verified: false });
    });
    it("reopening the Arabic task leaves the approved English output untouched", async () => {
      const task = async (line: string) => (await admin<{ task_id: string }>(`select task_id from proj_dp_lines where id = '${line}'`))[0]!.task_id;
      const tEn = await task(EN), tAr = await task(AR);
      expect(tEn).not.toBe(tAr);
      await admin(`update proj_tasks set status = 'in_progress', completed_at = null, output_label = 'Intro video', output_qty = 1 where id in ('${tEn}', '${tAr}')`);
      const v = async (t: string, key: string) => (await call<Row>(U.design, `proj_submit_task_output('${t}', '${F_OPEN}', null, 1, null, false, '${key}', null)`)).id as string;
      const vEn = await v(tEn, "en-submit-1"), vAr = await v(tAr, "ar-submit-1");
      await call(U.pm, `proj_decide_task_output('${vEn}', 'approved', null)`);
      await call(U.pm, `proj_decide_task_output('${vAr}', 'changes_requested', 'Arabic title is clipped')`);
      const states = await admin<Row>(`select task_id, version_no, status from proj_task_output_versions where task_id in ('${tEn}', '${tAr}') order by task_id, version_no`);
      expect(states.find((r) => r.task_id === tEn)).toMatchObject({ status: "approved" });
      expect(states.find((r) => r.task_id === tAr)).toMatchObject({ status: "changes_requested" });
    });
    const lang = (line: string) => admin<Row>(`select language from proj_trk_line_ext where line_id = '${line}'`).then((r) => r[0]?.language ?? null);
    it("refuses a stale Sheet save with the expected-language check; a same-value retry is unchanged", async () => {
      const item = (await saveItem(U.pm, P, { title: "Screen language", needed_by: "2027-06-04" })).id;
      const x = (await quick(U.pm, item, "content", [{ description: "Loop (either)" }])).lines[0] as string;
      expect(await call(U.pm, `proj_dp_set_line_language('${x}', 'en', '')`)).toMatchObject({ language: "en" });
      // a second tab still thinks it is untagged
      await expect(call(U.pm, `proj_dp_set_line_language('${x}', 'ar', '')`)).rejects.toThrow(/changed by someone else/);
      expect(await lang(x)).toBe("en");
      expect(await call(U.pm, `proj_dp_set_line_language('${x}', 'en', '')`)).toMatchObject({ unchanged: true });
      expect(await call(U.pm, `proj_dp_set_line_language('${x}', 'ar', 'en')`)).toMatchObject({ language: "ar" });
      expect(await count(`select 1 from proj_change_log where project_id = '${P}' and field like 'language: %'`)).toBeGreaterThan(0);
    });
    it("a released requirement's label is the Project Manager's, and approved work is never relabelled", async () => {
      await expect(call(U.design, `proj_dp_set_line_language('${EN}', 'ar', 'en')`)).rejects.toThrow(/released/);
      await expect(call(U.pm, `proj_dp_set_line_language('${EN}', 'ar', 'en')`)).rejects.toThrow(/approved work/);
      expect(await lang(EN)).toBe("en");
      // first-time tagging of a released, untagged requirement: the manager only
      const x = (await quick(U.pm, SCREEN, "content", [{ description: "Late addition" }])).lines[0] as string;
      await admin(`update proj_dp_lines set released_at = now() where id = '${x}'`);
      await expect(call(U.design, `proj_dp_set_line_language('${x}', 'ar', '')`)).rejects.toThrow(/released/);
      expect(await call(U.pm, `proj_dp_set_line_language('${x}', 'ar', '')`)).toMatchObject({ language: "ar" });
    });
    it("a verification belongs to the version it was made on: a newer version makes it stale, re-verifying is allowed, withdrawing is the manager's", async () => {
      const task = (await admin<{ task_id: string }>(`select task_id from proj_dp_lines where id = '${EN}'`))[0]!.task_id;
      await admin(`update proj_tasks set status = 'done', completed_at = now() where id = '${task}'`);
      expect(await call(U.design, `proj_dp_verify_line('${EN}', true, 'Device check 1')`)).toMatchObject({ verified: true });
      let ext = (await extras(U.pm, P)).line_ext.find((x: Row) => x.line_id === EN);
      expect(ext.verified_stale).toBeFalsy();
      await admin(`update proj_task_output_versions set decided_at = now() + interval '1 minute' where task_id = '${task}' and status = 'approved'`);
      ext = (await extras(U.pm, P)).line_ext.find((x: Row) => x.line_id === EN);
      expect(ext.verified_stale).toBe(true);
      expect(await call(U.design, `proj_dp_verify_line('${EN}', true, 'Device check 2')`)).toMatchObject({ verified: true });
      await admin(`update proj_trk_line_ext set verified_at = now() + interval '2 minutes' where line_id = '${EN}'`);
      await expect(call(U.design, `proj_dp_verify_line('${EN}', false, null)`)).rejects.toThrow(/Only the Project Manager can withdraw/);
      expect(await call(U.pm, `proj_dp_verify_line('${EN}', false, 'Withdrawn')`)).toMatchObject({ verified: false });
    });
  });

  describe("client inputs", () => {
    let N = "";
    const fields = { title: "Agency logo pack", destination: "Screen 1 intro", format: "SVG", responsible_kind: "agency", responsible_org: "Fictional Agency", follow_up_owner_id: U.design, deadline: "2027-05-20" };
    it("records one input once, with all its fields, and a retry adds none", async () => {
      const a = await call<Row>(U.pm, `proj_dp_save_input('${P}', null, ${j({ ...fields, item_id: SCREEN })}, null, 'client-key-0001')`);
      N = a.id;
      expect(a).toMatchObject({ created: true });
      expect(await call(U.pm, `proj_dp_save_input('${P}', null, ${j({ ...fields, item_id: SCREEN })}, null, 'client-key-0001')`)).toMatchObject({ existing: true });
      expect(await call(U.pm, `proj_dp_save_input('${P}', null, ${j({ ...fields, item_id: SCREEN })}, null, 'client-key-0002')`)).toMatchObject({ existing: true, id: N });
      expect(await count(`select 1 from proj_trk_inputs where project_id = '${P}'`)).toBe(1);
      const e = await extras(U.member, P);
      expect(e.inputs[0]).toMatchObject({ title: "Agency logo pack", status: "requested", responsible_kind: "agency", follow_up_owner_name: expect.any(String), received_version: 0 });
    });
    it("takes receipt as a numbered version (the follow-up owner may), then decides that version", async () => {
      const r1 = await call<Row>(U.design, `proj_dp_receive_input('${N}', '${F_OPEN}', 'First pack', null, 'recv-key-0001')`);
      expect(r1).toMatchObject({ version_no: 1, created: true });
      expect(await call(U.design, `proj_dp_receive_input('${N}', '${F_OPEN}', 'First pack', null, 'recv-key-0001')`)).toMatchObject({ existing: true, version_no: 1 });
      await expect(call(U.pm, `proj_dp_decide_input('${N}', 'rejected', null)`)).rejects.toThrow(/Say what is wrong/);
      expect(await call(U.pm, `proj_dp_decide_input('${N}', 'clarification', 'Which Arabic font?')`)).toMatchObject({ status: "clarification" });
      const r2 = await call<Row>(U.design, `proj_dp_receive_input('${N}', '${F_OPEN}', 'Second pack, Arabic font', null, 'recv-key-0002')`);
      expect(r2.version_no).toBe(2);
      expect(await call(U.pm, `proj_dp_decide_input('${N}', 'accepted', 'Looks right')`)).toMatchObject({ status: "accepted" });
      const e = await extras(U.member, P);
      expect(e.inputs[0]).toMatchObject({ status: "accepted", received_version: 2, outstanding_question: null });
      expect(e.inputs[0].events.map((x: Row) => x.kind)).toEqual(["requested", "received", "question", "received", "decision"]);
    });
    it("simultaneous receipt and decision from the same reading of the input: exactly one wins, the other is told it changed (stale page), and the record stays consistent (PROJ-14)", async () => {
      const a = await call<Row>(U.pm, `proj_dp_save_input('${P}', null, ${j({ ...fields, title: "Concurrent pack", item_id: SCREEN })}, null, 'client-key-conc1')`);
      const v0 = (await admin<{ version: number }>(`select version from proj_trk_inputs where id = '${a.id}'`))[0]!.version;
      // two people record the same arrival from the same page (same expected version, different keys): one version only
      const recv = await Promise.allSettled([
        call(U.design, `proj_dp_receive_input('${a.id}', '${F_OPEN}', 'Pack A', ${v0}, 'conc-recv-001')`),
        call(U.pm, `proj_dp_receive_input('${a.id}', '${F_OPEN}', 'Pack A', ${v0}, 'conc-recv-002')`),
      ]);
      expect(recv.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(recv.find((r) => r.status === "rejected")).toMatchObject({ reason: expect.objectContaining({ message: expect.stringMatching(/changed|version|someone else|reload/i) }) });
      expect(await count(`select 1 from proj_trk_input_events where input_id = '${a.id}' and kind = 'received'`)).toBe(1);
      // a decision and a second receipt from the page that saw "received": only one lands
      const v1 = (await admin<{ version: number }>(`select version from proj_trk_inputs where id = '${a.id}'`))[0]!.version;
      const mix = await Promise.allSettled([
        call(U.pm, `proj_dp_decide_input('${a.id}', 'accepted', 'Fine', ${v1})`),
        call(U.design, `proj_dp_receive_input('${a.id}', '${F_OPEN}', 'Pack B', ${v1}, 'conc-recv-003')`),
      ]);
      expect(mix.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const st = (await admin<{ status: string; received_version: number }>(`select status, received_version from proj_trk_inputs where id = '${a.id}'`))[0]!;
      expect(["accepted", "received"]).toContain(st.status);
      expect(st.received_version).toBe(st.status === "accepted" ? 1 : 2);
      await admin(`delete from proj_trk_input_events where input_id = '${a.id}'; delete from proj_trk_inputs where id = '${a.id}'`);   // leave the shared fixture as the later tests expect it
    });
    it("Save racing Receive or Decide on one input gives one save and one stale refusal, never a deadlock (R3 PROJ-14)", async () => {
      const made: string[] = [];
      try {
        for (const kind of ["receive", "decide"] as const) {
          for (let i = 0; i < 12; i++) {
            const id = (await call<Row>(U.pm, `proj_dp_save_input('${P}', null, ${j({ title: `Mixed ${kind} ${i}`, item_id: SCREEN })}, null, 'mixed-${kind}-${String(i).padStart(6, "0")}')`)).id as string;
            made.push(id);
            if (kind === "decide") await call(U.pm, `proj_dp_receive_input('${id}', null, 'arrived', null, 'mx-first-${String(i).padStart(6, "0")}')`);
            const v = (await admin<{ version: number }>(`select version from proj_trk_inputs where id = '${id}'`))[0]!.version;
            const save = () => call(U.design, `proj_dp_save_input('${P}', '${id}', ${j({ format: "new format" })}, ${v})`);
            const other = () => (kind === "receive"
              ? call(U.pm, `proj_dp_receive_input('${id}', null, 'second', ${v}, 'mx-recv-${String(i).padStart(6, "0")}')`)
              : call(U.pm, `proj_dp_decide_input('${id}', 'clarification', 'Which one?', ${v})`));
            const res = await Promise.allSettled(i % 2 ? [save(), other()] : [other(), save()]);
            expect(res.map((r) => (r.status === "fulfilled" ? "ok" : (r.reason as { code: string }).code)).sort()).toEqual(["55000", "ok"]);
            expect((await admin<{ version: number }>(`select version from proj_trk_inputs where id = '${id}'`))[0]!.version).toBe(v + 1);
          }
        }
      } finally {
        for (const id of made) await admin(`delete from proj_trk_input_events where input_id = '${id}'; delete from proj_trk_inputs where id = '${id}'`);
      }
    }, 120_000);

    it("a stale or competing EDIT is refused once with a code the data service does not retry (55000), and the stored input holds only the accepted save (R3 PROJ-14)", async () => {
      const id = (await call<Row>(U.pm, `proj_dp_save_input('${P}', null, ${j({ title: "Stale edit", item_id: SCREEN })}, null, 'stale-key-000001')`)).id as string;
      const row = async () => (await admin<{ version: number; format: string | null }>(`select version, format from proj_trk_inputs where id = '${id}'`))[0]!;
      const edit = (user: string, format: string, v: number) => call(user, `proj_dp_save_input('${P}', '${id}', ${j({ format })}, ${v})`);
      try {
        const v0 = (await row()).version;
        await edit(U.pm, "first", v0);
        await expect(edit(U.design, "late", v0)).rejects.toMatchObject({ code: "55000", message: expect.stringMatching(/changed by someone else/) });
        await expect(call(U.pm, `proj_dp_receive_input('${id}', null, 'arrived', ${v0}, 'stale-recv-0001')`)).rejects.toMatchObject({ code: "55000" });
        await expect(call(U.pm, `proj_dp_decide_input('${id}', 'not_needed', null, ${v0})`)).rejects.toMatchObject({ code: "55000" });
        expect(await row()).toEqual({ version: v0 + 1, format: "first" });
        const race = await Promise.allSettled([edit(U.pm, "A", v0 + 1), edit(U.design, "B", v0 + 1)]);
        expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(race.find((r) => r.status === "rejected")).toMatchObject({ reason: expect.objectContaining({ code: "55000" }) });
        expect((await row()).version).toBe(v0 + 2);
        expect(await count(`select 1 from proj_trk_input_events where input_id = '${id}'`)).toBe(1);   // only the request: a refused save writes no history
      } finally {
        await admin(`delete from proj_trk_input_events where input_id = '${id}'; delete from proj_trk_inputs where id = '${id}'`);
      }
    });
    it("records dated feedback and the resulting task on the same record", async () => {
      const t = (await admin<{ id: string }>(`select id from proj_tasks where project_id = '${P}' limit 1`))[0]!.id;
      await call(U.pm, `proj_dp_add_input_feedback('${N}', 'Client wants the red variant', null, 'fb-key-00001')`);
      await call(U.pm, `proj_dp_add_input_feedback('${N}', 'Client wants the red variant', null, 'fb-key-00001')`);
      await call(U.pm, `proj_dp_add_input_feedback('${N}', null, '${t}', 'fb-key-00002')`);
      const e = await extras(U.member, P);
      expect(e.inputs[0].assigned_task_id).toBe(t);
      expect(e.inputs[0].events.filter((x: Row) => x.kind === "feedback")).toHaveLength(1);
      expect(e.inputs[0].events.filter((x: Row) => x.kind === "assignment")).toHaveLength(1);
    });
    it("a note-only second receipt shows no file; the first version keeps its own file in history", async () => {
      const id = (await call<Row>(U.pm, `proj_dp_save_input('${P}', null, ${j({ title: "Receipt versions", item_id: SCREEN })}, null, 'ver-key-0000001')`)).id as string;
      try {
        await call(U.pm, `proj_dp_receive_input('${id}', '${F_OPEN}', 'v1 with a file', null, 'ver-recv-000001')`);
        await call(U.pm, `proj_dp_receive_input('${id}', null, 'v2 note only', null, 'ver-recv-000002')`);
        expect((await admin<Row>(`select received_version, received_file_id from proj_trk_inputs where id = '${id}'`))[0]).toMatchObject({ received_version: 2, received_file_id: null });
        const e = (await extras(U.pm, P)).inputs.find((x: Row) => x.id === id);
        const receipts = e.events.filter((x: Row) => x.kind === "received");
        expect(receipts.map((x: Row) => [x.version_no, x.file_id ?? null])).toEqual([[1, F_OPEN], [2, null]]);
        expect(e.received_file_id ?? null).toBeNull();
      } finally {
        await admin(`delete from proj_trk_input_events where input_id = '${id}'; delete from proj_trk_inputs where id = '${id}'`);
      }
    });
    it("an ordinary member is denied on an unassigned input, someone else's input and (for feedback and receipt) allowed only on their own", async () => {
      const mk = async (owner: string | null, key: string) => (await call<Row>(U.pm, `proj_dp_save_input('${P}', null, ${j({ title: `Perm ${key}`, item_id: SCREEN, ...(owner ? { follow_up_owner_id: owner } : {}) })}, null, 'perm-key-${key}')`)).id as string;
      const unassigned = await mk(null, "unassigned-0001"), others = await mk(U.design, "others-000001"), own = await mk(U.member, "own-0000000001");
      const snap = async (id: string) => (await admin<Row>(`select version, status, received_version, received_file_id, assigned_task_id, (select count(*)::int from proj_trk_input_events where input_id = i.id) events from proj_trk_inputs i where id = '${id}'`))[0];
      for (const id of [unassigned, others]) {
        const before = await snap(id);
        await expect(call(U.member, `proj_dp_receive_input('${id}', null, 'sneaky', null, null)`)).rejects.toThrow(/Only the Project Manager, a section lead or the follow-up owner/);
        await expect(call(U.member, `proj_dp_add_input_feedback('${id}', 'sneaky', null, null)`)).rejects.toThrow(/Only the Project Manager, a section lead or the follow-up owner/);
        expect(await snap(id)).toEqual(before);
      }
      // their own: receipt and feedback are allowed, nothing else (decide, edit, remove, link a file)
      expect(await call(U.member, `proj_dp_receive_input('${own}', null, 'Arrived by email', null, 'own-recv-000001')`)).toMatchObject({ version_no: 1 });
      expect(await call(U.member, `proj_dp_add_input_feedback('${own}', 'Thanks', null, 'own-fb-0000001')`)).toMatchObject({ created: true });
      await expect(call(U.member, `proj_dp_decide_input('${own}', 'accepted', null)`)).rejects.toThrow();
      await expect(call(U.member, `proj_dp_save_input('${P}', '${own}', ${j({ title: "Renamed" })}, null, null)`)).rejects.toThrow();
      await expect(call(U.member, `proj_dp_remove_input('${own}')`)).rejects.toThrow();
      // allowed: the manager and a section delegate on an unassigned input
      expect(await call(U.pm, `proj_dp_add_input_feedback('${unassigned}', 'PM note', null, 'pm-fb-00000001')`)).toMatchObject({ created: true });
      expect(await call(U.design, `proj_dp_receive_input('${unassigned}', null, 'Delegate receipt', null, 'dl-recv-0000001')`)).toMatchObject({ version_no: 1 });
      // controls: a person outside the project and a completed project
      await expect(call(U.outsider, `proj_dp_receive_input('${others}', null, 'x', null, null)`)).rejects.toThrow();
      await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
      try { await expect(call(U.pm, `proj_dp_receive_input('${others}', null, 'late', null, null)`)).rejects.toThrow(); } finally { await admin(`update proj_projects set status = 'in_progress' where id = '${P}'`); }
      // the previous tests expect exactly one input: remove these fixtures through admin
      await admin(`delete from proj_trk_input_events where input_id in ('${unassigned}', '${others}', '${own}'); delete from proj_trk_inputs where id in ('${unassigned}', '${others}', '${own}')`);
    });
    it("refuses a stale edit, a received input's removal, and every write by someone without a section", async () => {
      await expect(call(U.pm, `proj_dp_save_input('${P}', '${N}', ${j({ deadline: "2027-05-30" })}, 1, null)`)).rejects.toThrow(/changed by someone else/);
      await expect(call(U.pm, `proj_dp_remove_input('${N}')`)).rejects.toThrow(/already received/);
      await expect(call(U.member, `proj_dp_save_input('${P}', null, ${j({ title: "Extra" })}, null, null)`)).rejects.toThrow(/Only the Project Manager/);
      await expect(call(U.summary, `proj_dp_receive_input('${N}', null, 'x', null, null)`)).rejects.toThrow();
      await expect(call(U.outsider, `proj_dp_decide_input('${N}', 'accepted', null)`)).rejects.toThrow();
      await expect(call(U.pm, `proj_dp_save_input('${P}', null, ${j({ title: "Wrong", item_id: randomUUID() })}, null, null)`)).rejects.toThrow(/not found/);
    });
    it("is visible to project members and to nobody else; the direct table read follows the same rule", async () => {
      expect((await extras(U.member, P)).inputs).toHaveLength(1);
      await expect(extras(U.summary, P)).rejects.toThrow(/Project not found/);
      await expect(extras(U.outsider, P)).rejects.toThrow(/Project not found/);
      const rows = async (u: string) => await db.asUserCommit(u, async (q) => (await q(`select count(*)::int n from proj_trk_inputs`)).rows[0] as { n: number });
      // Inputs and their events hold file ids, so there is no direct read at all (even for a member): the function is the only reader.
      expect((await rows(U.member)).n).toBe(0);
      expect((await rows(U.summary)).n).toBe(0);
      expect((await rows(U.outsider)).n).toBe(0);
    });
  });

  describe("file links", () => {
    let LINE = "";
    beforeAll(async () => { LINE = (await quick(U.pm, SCREEN, "site", [{ description: "Install the wall" }])).lines[0]; });
    it("links one stored file to several places with a role each, and a repeat adds nothing", async () => {
      const a = await call<Row>(U.pm, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OPEN}', 'reference')`);
      expect(a.created).toBe(true);
      expect(await call(U.pm, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OPEN}', 'reference')`)).toMatchObject({ existing: true, id: a.id });
      await call(U.design, `proj_dp_link_file('${P}', 'line', '${LINE}', '${F_OPEN}', 'install_evidence')`).catch(() => null);   // design holds Content, not Site work
      await call(U.pm, `proj_dp_link_file('${P}', 'line', '${LINE}', '${F_OPEN}', 'install_evidence')`);
      expect(await count(`select 1 from proj_trk_file_links where file_id = '${F_OPEN}'`)).toBe(2);
      expect(await count(`select 1 from proj_files where project_id = '${P}' and label = 'Moodboard'`)).toBe(1);
      const e = await extras(U.member, P);
      expect(e.file_links.map((x: Row) => [x.target_type, x.role]).sort()).toEqual([["item", "reference"], ["line", "install_evidence"]]);
    });
    it("lets a section lead link only inside their section, and refuses a member with none", async () => {
      await expect(call(U.design, `proj_dp_link_file('${P}', 'line', '${LINE}', '${F_OPEN}', 'workshop_photo')`)).rejects.toThrow(/cannot attach/);
      await expect(call(U.member, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OPEN}', 'workshop_photo')`)).rejects.toThrow(/cannot attach/);
      await expect(call(U.summary, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OPEN}', 'workshop_photo')`)).rejects.toThrow();
      await expect(call(U.outsider, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OPEN}', 'workshop_photo')`)).rejects.toThrow();
    });
    it("refuses a file of another project, a restricted file for a non-manager, and a target of another project", async () => {
      await expect(call(U.pm, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OTHER}', 'reference')`)).rejects.toThrow(/not available/);
      await expect(call(U.design, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_RESTRICTED}', 'reference')`)).rejects.toThrow(/not available/);
      const foreignItem = (await saveItem(U.outsider, OTHER, { title: "Foreign" })).id;
      await expect(call(U.pm, `proj_dp_link_file('${P}', 'item', '${foreignItem}', '${F_OPEN}', 'reference')`)).rejects.toThrow(/cannot attach/);
      await expect(call(U.pm, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OPEN}', 'passport_scan')`)).rejects.toThrow(/Choose reference/);
    });
    it("never lists a restricted file to someone who cannot open it, but the manager sees it", async () => {
      await call(U.pm, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_RESTRICTED}', 'reference')`);
      const asMember = await extras(U.member, P);
      expect(JSON.stringify(asMember)).not.toContain("Contract scan");
      expect(asMember.file_links.some((x: Row) => x.file_id === F_RESTRICTED)).toBe(false);
      const asPm = await extras(U.pm, P);
      expect(asPm.file_links.some((x: Row) => x.label === "Contract scan")).toBe(true);
    });
    it("has no direct table access to the links, and unlinking removes only the link", async () => {
      // Row security with no policy: the table reads as empty to every signed-in user, the manager included.
      expect(await db.asUserCommit(U.pm, async (q) => (await q(`select * from proj_trk_file_links`)).rows)).toEqual([]);
      expect(await count(`select 1 from proj_trk_file_links`)).toBeGreaterThan(0);
      const link = (await admin<{ id: string }>(`select id from proj_trk_file_links where target_type = 'line' limit 1`))[0]!.id;
      await expect(call(U.member, `proj_dp_unlink_file('${link}')`)).rejects.toThrow(/cannot change/);
      await call(U.pm, `proj_dp_unlink_file('${link}')`);
      expect(await count(`select 1 from proj_files where id = '${F_OPEN}' and deleted_at is null`)).toBe(1);
      expect(await count(`select 1 from proj_trk_file_links where file_id = '${F_OPEN}'`)).toBe(1);
    });
  });

  describe("completed project", () => {
    it("is read-only for every new write and still readable", async () => {
      await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
      await expect(call(U.pm, `proj_dp_save_input('${P}', null, ${j({ title: "Late" })}, null, null)`)).rejects.toThrow(/read-only/);
      await expect(call(U.pm, `proj_dp_link_file('${P}', 'item', '${SCREEN}', '${F_OPEN}', 'workshop_photo')`)).rejects.toThrow(/read-only/);
      await expect(call(U.pm, `proj_dp_confirm_scope_links('${P}', ${j([{ item_id: SCREEN, technologies: ["Kiosk"] }])}, null)`)).rejects.toThrow(/read-only/);
      expect((await extras(U.member, P)).inputs.length).toBeGreaterThan(0);
    });
  });
});
