import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Enginious OS 2B private media: who may attach and list a file on an activation / requirement / input (migration 20270120000400: proj_dp_link_file, proj_dp_unlink_file,
// proj_dp_os_extras, table proj_trk_file_links), against a real Postgres. Fictional data throughout. This file proves the access rules at the database; the signed-URL step
// (apps/web/src/lib/actions/projectsMedia.ts) is covered by its own unit tests with a mocked client.

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { pm: id(), content: id(), site: id(), member: id(), summary: id(), outsider: id() };
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@tracker-media.ae')`).join(", ");
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
const SECRET = { label: "Signed contract (restricted)", name: "secret-contract-9183.pdf", size: 987654 };

describe("Tracker 2B media: access on association and on listing", () => {
  const db = new RlsTestDatabase();
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const count = async (sql: string) => Number((await admin<{ n: string }>(`select count(*) n from (${sql}) x`))[0]!.n);
  const extras = (user: string, project: string) => call<Row>(user, `proj_dp_os_extras('${project}')`);
  const link = (user: string, type: string, target: string, file: string, role = "reference", project = P) => call<Row>(user, `proj_dp_link_file('${project}', '${type}', '${target}', '${file}', '${role}')`);
  const saveItem = (user: string, project: string, fields: Row) => call<Row>(user, `proj_dp_save_item('${project}', null, ${j(fields)})`);
  const quick = (user: string, item: string, section: string, rows: Row[]) => call<Row>(user, `proj_dp_add_lines('${item}', '${section}', ${j(rows)}, false)`);

  let P = "", OTHER = "", ITEM = "", OTHER_ITEM = "", LINE_SITE = "", LINE_CONTENT = "", INPUT = "";
  let F_OPEN = "", F_PDF = "", F_RESTRICTED = "", F_OTHER = "", F_DELETED = "";

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional UAE', 'AE', 'AED'), ('${CO.b}', 'Fictional Other Co', 'AE', 'AED');
      insert into auth.users (id, email) values ${SQL_USERS};
      insert into inv_company_settings (company_id, reference_code) values ('${CO.a}', 'UAE'), ('${CO.b}', 'OTH');
      insert into proj_company_settings (company_id, reference_code) values ('${CO.a}', 'UAE'), ('${CO.b}', 'OTH');
      insert into proj_company_grants (user_id, company_id, capabilities) values
        ('${U.pm}', '${CO.a}', '{}'), ('${U.content}', '${CO.a}', '{}'), ('${U.site}', '${CO.a}', '{}'), ('${U.member}', '${CO.a}', '{}'), ('${U.summary}', '${CO.a}', '{}'), ('${U.outsider}', '${CO.b}', '{}');
    `);
    const proj = async (co: string, ref: string, name: string, pm: string) => (await admin<{ id: string }>(
      `insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${co}', '${ref}', '${name}', 'internal', 'in_progress', '${pm}', '${pm}') returning id`))[0]!.id;
    P = await proj(CO.a, "UAE-P-2027-0401", "Fictional Media Project", U.pm);
    OTHER = await proj(CO.b, "OTH-P-2027-0004", "Fictional other company job", U.outsider);
    await db.seed(`
      insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb), ('${OTHER}', 'Elsewhere', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values
        ('${P}', '${U.pm}', 'pm'), ('${P}', '${U.content}', 'member'), ('${P}', '${U.site}', 'member'), ('${P}', '${U.member}', 'member'), ('${OTHER}', '${U.outsider}', 'pm');
    `);
    ITEM = (await saveItem(U.pm, P, { title: "Screen 1", needed_by: "2027-06-01", owner_id: U.content })).id;
    OTHER_ITEM = (await saveItem(U.outsider, OTHER, { title: "Foreign activation" })).id;
    await call(U.pm, `proj_dp_delegate('${P}', 'content', '${U.content}')`);
    await call(U.pm, `proj_dp_delegate('${P}', 'site', '${U.site}')`);
    LINE_SITE = (await quick(U.pm, ITEM, "site", [{ description: "Install the wall" }])).lines[0];
    LINE_CONTENT = (await quick(U.pm, ITEM, "content", [{ description: "Intro loop" }])).lines[0];
    INPUT = (await call<Row>(U.pm, `proj_dp_save_input('${P}', null, ${j({ title: "Client logo pack", responsible_kind: "client", item_id: ITEM })}, null, null)`)).id;

    const stored = async (project: string, name: string, label: string, size: number, restricted: boolean, by: string) => (await admin<{ id: string }>(
      `insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, restricted, uploaded_by)
       values ('${project}', 'file', '${label}', '${name}', '${project}/${id()}/${id()}-${name}', 'application/pdf', ${size}, ${restricted}, '${by}') returning id`))[0]!.id;
    const url = async (project: string, label: string, by: string) => (await admin<{ id: string }>(
      `insert into proj_files (project_id, kind, label, url, uploaded_by) values ('${project}', 'link', '${label}', 'https://files.example.test/${label.replace(/ /g, "-")}', '${by}') returning id`))[0]!.id;
    F_OPEN = await url(P, "Moodboard", U.pm);
    F_PDF = await stored(P, "layout-plan.pdf", "Layout plan", 2048, false, U.pm);
    F_RESTRICTED = await stored(P, SECRET.name, SECRET.label, SECRET.size, true, U.pm);
    F_OTHER = await url(OTHER, "Other company file", U.outsider);
    F_DELETED = await url(P, "Deleted deck", U.pm);
    await admin(`alter table proj_files disable trigger proj_files_reference_guard; update proj_files set deleted_at = now() where id = '${F_DELETED}'; alter table proj_files enable trigger proj_files_reference_guard`);
  });
  afterAll(async () => db.teardown());

  describe("access is checked when a file is attached", () => {
    it("lets the manager attach to an activation, a requirement and an input", async () => {
      expect(await link(U.pm, "item", ITEM, F_OPEN)).toMatchObject({ created: true });
      expect(await link(U.pm, "line", LINE_SITE, F_OPEN, "install_evidence")).toMatchObject({ created: true });
      expect(await link(U.pm, "input", INPUT, F_OPEN)).toMatchObject({ created: true });
    });
    it("refuses a member with no section", async () => {
      for (const [t, target] of [["item", ITEM], ["line", LINE_SITE], ["input", INPUT]] as const) await expect(link(U.member, t, target, F_PDF)).rejects.toThrow(/cannot attach/);
    });
    it("lets a section delegate attach only inside their own section", async () => {
      expect(await link(U.site, "line", LINE_SITE, F_PDF, "workshop_photo")).toMatchObject({ created: true });
      await expect(link(U.site, "line", LINE_CONTENT, F_PDF)).rejects.toThrow(/cannot attach/);
      expect(await link(U.content, "line", LINE_CONTENT, F_PDF)).toMatchObject({ created: true });
      await expect(link(U.content, "line", LINE_SITE, F_PDF, "install_evidence")).rejects.toThrow(/cannot attach/);
    });
    it("refuses a summary-only company user and an outsider", async () => {
      for (const u of [U.summary, U.outsider]) await expect(link(u, "item", ITEM, F_PDF)).rejects.toThrow();
    });
    it("refuses a file of another project, a deleted file, and a restricted file for a non-manager", async () => {
      await expect(link(U.pm, "item", ITEM, F_OTHER)).rejects.toThrow(/not available/);
      await expect(link(U.pm, "item", ITEM, F_DELETED)).rejects.toThrow(/not available/);
      await expect(link(U.content, "item", ITEM, F_RESTRICTED)).rejects.toThrow(/not available/);
      await expect(link(U.site, "line", LINE_SITE, F_RESTRICTED)).rejects.toThrow(/not available/);
      expect(await count(`select 1 from proj_trk_file_links where file_id in ('${F_OTHER}', '${F_DELETED}', '${F_RESTRICTED}')`)).toBe(0);
    });
    it("refuses a target of another project and a project that is not the target's, whoever asks", async () => {
      await expect(link(U.pm, "item", OTHER_ITEM, F_OPEN)).rejects.toThrow(/cannot attach/);
      await expect(link(U.outsider, "item", ITEM, F_OTHER, "reference", OTHER)).rejects.toThrow(/cannot attach/);
      await expect(link(U.outsider, "item", OTHER_ITEM, F_OPEN, "reference", OTHER)).rejects.toThrow(/not available/);
      await expect(link(U.pm, "line", randomUUID(), F_OPEN)).rejects.toThrow(/cannot attach/);
      expect(await count(`select 1 from proj_trk_file_links where target_id = '${OTHER_ITEM}'`)).toBe(0);
    });
    it("refuses an unknown role and an unknown target type", async () => {
      await expect(link(U.pm, "item", ITEM, F_OPEN, "passport")).rejects.toThrow(/Choose reference/);
      await expect(link(U.pm, "project", ITEM, F_OPEN)).rejects.toThrow(/Choose what the file belongs to/);
    });
    it("is idempotent: a repeat (double submit) returns the same link and adds none", async () => {
      const before = await count(`select 1 from proj_trk_file_links`);
      const a = await link(U.pm, "item", ITEM, F_OPEN);
      const b = await link(U.pm, "item", ITEM, F_OPEN);
      expect(a).toMatchObject({ existing: true });
      expect(b.id).toBe(a.id);
      expect(await count(`select 1 from proj_trk_file_links`)).toBe(before);
    });
  });

  describe("one stored object in several places", () => {
    it("is linked in three places, and unlinking one leaves the others and the file", async () => {
      expect(await count(`select 1 from proj_trk_file_links where file_id = '${F_OPEN}'`)).toBe(3);
      const k = (await admin<{ id: string }>(`select id from proj_trk_file_links where file_id = '${F_OPEN}' and target_type = 'input'`))[0]!.id;
      await call(U.pm, `proj_dp_unlink_file('${k}')`);
      expect(await count(`select 1 from proj_trk_file_links where file_id = '${F_OPEN}'`)).toBe(2);
      expect(await count(`select 1 from proj_files where id = '${F_OPEN}' and deleted_at is null`)).toBe(1);
      const e = await extras(U.member, P);
      expect(e.file_links.filter((x: Row) => x.file_id === F_OPEN).map((x: Row) => x.target_type).sort()).toEqual(["item", "line"]);
      await link(U.pm, "input", INPUT, F_OPEN);      // put it back for the listing tests
    });
    it("lets a delegate remove only a link they made; the manager removes any; a plain member none", async () => {
      const own = (await admin<{ id: string }>(`select id from proj_trk_file_links where file_id = '${F_PDF}' and target_id = '${LINE_CONTENT}'`))[0]!.id;
      const others = (await admin<{ id: string }>(`select id from proj_trk_file_links where file_id = '${F_PDF}' and target_id = '${LINE_SITE}'`))[0]!.id;
      await expect(call(U.site, `proj_dp_unlink_file('${own}')`)).rejects.toThrow(/cannot change/);
      await expect(call(U.member, `proj_dp_unlink_file('${others}')`)).rejects.toThrow(/cannot change/);
      await expect(call(U.summary, `proj_dp_unlink_file('${own}')`)).rejects.toThrow();
      await expect(call(U.outsider, `proj_dp_unlink_file('${own}')`)).rejects.toThrow();
      await call(U.content, `proj_dp_unlink_file('${own}')`);
      await call(U.pm, `proj_dp_unlink_file('${others}')`);
      expect(await count(`select 1 from proj_trk_file_links where file_id = '${F_PDF}'`)).toBe(0);
      expect(await count(`select 1 from proj_files where id = '${F_PDF}'`)).toBe(1);
    });
  });

  describe("access is checked when files are listed", () => {
    beforeAll(async () => {
      await link(U.pm, "item", ITEM, F_RESTRICTED, "reference");
      await call(U.pm, `proj_dp_receive_input('${INPUT}', '${F_RESTRICTED}', 'Signed copy arrived', null, 'recv-key-0001')`);
      await link(U.pm, "line", LINE_CONTENT, F_PDF);
    });
    it("shows the manager the restricted file, with its name, type and size", async () => {
      const e = await extras(U.pm, P);
      expect(e.file_links.find((x: Row) => x.file_id === F_RESTRICTED)).toMatchObject({ label: SECRET.label, mime_type: "application/pdf", size_bytes: SECRET.size });
      expect(e.inputs.find((x: Row) => x.id === INPUT)).toMatchObject({ received_file_id: F_RESTRICTED, received_file_hidden: false });
    });
    it("never lets a restricted file's name, label, type, size or id reach a non-manager, including through the input and its events", async () => {
      for (const u of [U.member, U.content, U.site]) {
        const e = await extras(u, P);
        const text = JSON.stringify(e);
        expect(text).not.toContain(SECRET.label);
        expect(text).not.toContain(SECRET.name);
        expect(text).not.toContain(String(SECRET.size));
        expect(text).not.toContain(F_RESTRICTED);
        expect(e.file_links.some((x: Row) => x.file_id === F_RESTRICTED)).toBe(false);
        const input = e.inputs.find((x: Row) => x.id === INPUT);
        expect(input).toMatchObject({ received_file_id: null, received_file_hidden: true });
        expect(input.events.every((ev: Row) => ev.file_id === null)).toBe(true);
        expect(input.events.some((ev: Row) => ev.kind === "received")).toBe(true);     // the event itself is still shown, only the file is not
      }
    });
    it("lists a file that is open to the reader, and no file of another project or a deleted one", async () => {
      const e = await extras(U.member, P);
      expect(e.file_links.map((x: Row) => x.label).sort()).toEqual(["Layout plan", "Moodboard", "Moodboard", "Moodboard"]);
      expect(JSON.stringify(e)).not.toContain("Other company file");
      // The state a guard-less (older) database may hold: a link row whose file is already removed. The new guard refuses to create it, so it is set up with the guard off.
      await admin(`alter table proj_trk_file_links disable trigger proj_file_ref_lock_guard; insert into proj_trk_file_links (project_id, file_id, target_type, target_id, role) values ('${P}', '${F_DELETED}', 'item', '${ITEM}', 'reference'); alter table proj_trk_file_links enable trigger proj_file_ref_lock_guard`);
      expect(JSON.stringify(await extras(U.member, P))).not.toContain("Deleted deck");
      await admin(`delete from proj_trk_file_links where file_id = '${F_DELETED}'`);
    });
    it("drops a link from the list once its file is deleted, without deleting the link row", async () => {
      await admin(`alter table proj_files disable trigger proj_files_reference_guard; update proj_files set deleted_at = now() where id = '${F_PDF}'; alter table proj_files enable trigger proj_files_reference_guard`);
      expect((await extras(U.pm, P)).file_links.some((x: Row) => x.file_id === F_PDF)).toBe(false);
      await admin(`update proj_files set deleted_at = null where id = '${F_PDF}'`);
      expect((await extras(U.pm, P)).file_links.some((x: Row) => x.file_id === F_PDF)).toBe(true);
    });
    it("is refused to a summary-only company user and an outsider (not even a count)", async () => {
      for (const u of [U.summary, U.outsider]) await expect(extras(u, P)).rejects.toThrow(/Project not found/);
    });
    it("has no direct table access to the links for anyone, the manager included", async () => {
      for (const u of [U.pm, U.content, U.member, U.summary, U.outsider]) {
        expect(await db.asUserCommit(u, async (q) => (await q(`select * from proj_trk_file_links`)).rows)).toEqual([]);
      }
      expect(await count(`select 1 from proj_trk_file_links`)).toBeGreaterThan(0);
    });
    it("keeps the received file id of an input private on every direct read, and shows no restricted metadata through the function", async () => {
      await call(U.pm, `proj_dp_receive_input('${INPUT}', '${F_RESTRICTED}', 'Signed copy', null, 'media-recv-000001')`);
      const ev = (await admin<Row>(`select id, file_id from proj_trk_input_events where input_id = '${INPUT}' and file_id is not null`))[0]!;
      expect(ev.file_id).toBe(F_RESTRICTED);
      // The direct read paths give nobody anything (the manager included): the file ids cannot be read from the tables.
      for (const u of [U.pm, U.content, U.member, U.summary, U.outsider]) {
        expect(await db.asUserCommit(u, async (q) => (await q(`select received_file_id from proj_trk_inputs`)).rows)).toEqual([]);
        expect(await db.asUserCommit(u, async (q) => (await q(`select file_id, body from proj_trk_input_events`)).rows)).toEqual([]);
      }
      // The function hides the id and the name from a member who may not open the file, and keeps the text and the history.
      const asMember = (await extras(U.member, P)).inputs.find((i: Row) => i.id === INPUT);
      expect(asMember).toMatchObject({ received_file_id: null, received_file_hidden: true, received_version: expect.any(Number) });
      expect(JSON.stringify(asMember)).not.toContain(F_RESTRICTED);
      expect(JSON.stringify(asMember)).not.toContain(SECRET.name);
      expect(asMember.events.some((e: Row) => e.kind === "received" && e.body === "Signed copy")).toBe(true);
      expect((await extras(U.pm, P)).inputs.find((i: Row) => i.id === INPUT).received_file_id).toBe(F_RESTRICTED);
    });
    it("cannot write the links table directly", async () => {
      await expect(db.asUserCommit(U.pm, async (q) => q(`insert into proj_trk_file_links (project_id, file_id, target_type, target_id, role) values ('${P}', '${F_OPEN}', 'item', '${ITEM}', 'workshop_photo')`))).rejects.toThrow();
      const before = await count(`select 1 from proj_trk_file_links`);
      await db.asUserCommit(U.pm, async (q) => q(`delete from proj_trk_file_links`)).catch(() => null);      // refused, or row security leaves it no row to delete: either way nothing goes
      expect(await count(`select 1 from proj_trk_file_links`)).toBe(before);
    });
  });

  describe("a completed project", () => {
    it("refuses to attach or detach, and still lists the files", async () => {
      const k = (await admin<{ id: string }>(`select id from proj_trk_file_links where file_id = '${F_OPEN}' limit 1`))[0]!.id;
      await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
      await expect(link(U.pm, "item", ITEM, F_PDF, "workshop_photo")).rejects.toThrow(/read-only/);
      await expect(call(U.pm, `proj_dp_unlink_file('${k}')`)).rejects.toThrow(/read-only/);
      expect((await extras(U.member, P)).file_links.length).toBeGreaterThan(0);
    });
  });
});
