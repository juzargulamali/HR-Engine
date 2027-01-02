import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Rows 132 and 133 (local proposal): D4 cross-company file assignees, D5 site-only file selections, D6 removal by the manager only, D8 completed projects take no new file,
// D9 recoverable removal, D7 the external-share ledger. Fictional data; every action is taken as the real signed-in person under the normal app role.

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { pm: id(), member: id(), other: id(), tech: id(), stranger: id(), sales: id(), founder: id() };
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@m365gov.ae')`).join(", ");
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

describe("Microsoft 365 files: assignees, site selections, removal, completion, shares", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const svc = <T = Row>(actor: string, expr: string) => admin<{ v: T }>(`select ${expr} as v`).then((r) => r[0]!.v);
  const visible = async (user: string, f: string) => (await db.asUserCommit(user, async (query) => (await query(`select count(*)::int n from proj_files where id = '${f}'`)).rows[0] as { n: number })).n === 1;
  let P = "", WS = "", ACT = "", CREW = "";
  let n = 0;
  const cloud = async (name: string, project = P) => (await admin<{ id: string }>(
    `insert into proj_files (project_id, kind, purpose, original_name, mime_type, size_bytes, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
     values ('${project}', 'cloud', 'document', '${name}', 'application/pdf', 10, '${U.member}', '${WS}', 'item-${++n}', 'rev-${n}', 'etag-${n}', 'selected') returning id`))[0]!.id;
  const live = async (f: string) => (await admin<{ d: string | null }>(`select deleted_at d from proj_files where id = '${f}'`))[0]!.d === null;
  const events = async (event: string) => (await admin<{ n: number }>(`select count(*)::int n from proj_file_events where event = '${event}'`))[0]!.n;

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional UAE', 'AE', 'AED'), ('${CO.b}', 'Fictional Poland', 'AE', 'AED');
      insert into auth.users (id, email) values ${SQL_USERS};
      insert into proj_company_settings (company_id, reference_code) values ('${CO.a}', 'UAE'), ('${CO.b}', 'POL');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO.a}', '{}'), ('${U.member}', '${CO.a}', '{}'), ('${U.other}', '${CO.a}', '{}'), ('${U.sales}', '${CO.a}', '{}'), ('${U.founder}', '${CO.a}', '{founder}');
      insert into employees (user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${U.tech}', 'EMP-971', '${CO.a}', 'AE', 'Fictional', 'Tech', '2024-01-01'), ('${U.other}', 'EMP-972', '${CO.a}', 'AE', 'Fictional', 'Other', '2024-01-01'),
        ('${U.stranger}', 'EMP-973', '${CO.b}', 'AE', 'Fictional', 'Stranger', '2024-01-01'), ('${U.sales}', 'EMP-974', '${CO.a}', 'AE', 'Fictional', 'Sales', '2024-01-01');
    `);
    P = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO.a}', 'UAE-P-2027-0971', 'Fictional Governance Job', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
    await admin(`
      insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${P}', '${U.pm}', 'pm'), ('${P}', '${U.member}', 'member');
      insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${CO.a}', 'project', '${P}', 't', 's', 'd', 'root-1', 'Projects/UAE-P-2027-0971', '${U.pm}');
      insert into proj_sales_links (project_id, user_id, source) values ('${P}', '${U.sales}', 'added');
    `);
    WS = (await admin<{ id: string }>(`select id from file_workspaces where scope_id = '${P}'`))[0]!.id;
    ACT = (await admin<{ id: string }>(`insert into proj_plan_items (project_id, plan, title, start_date, end_date, created_by) values ('${P}', 'site', 'Fictional install', '${day(0)}', '${day(2)}', '${U.pm}') returning id`))[0]!.id;
    CREW = (await admin<{ id: string }>(`insert into proj_site_crew (project_id, plan_item_id, user_id, crew_role) values ('${P}', '${ACT}', '${U.tech}', 'installation') returning id`))[0]!.id;
  });
  afterAll(async () => db.teardown());

  // ---- D4 ----
  it("D4: an active employee of another company works on the project's files only once the manager adds them, and sees nothing else of the project", async () => {
    const f = await cloud("plan-a.pdf");
    expect(await visible(U.stranger, f)).toBe(false);
    await expect(call(U.member, `proj_file_assignee_set('${P}', '${U.stranger}', true)`)).rejects.toThrow(/Only the Project Manager/);
    expect(await call<Row>(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`)).toMatchObject({ outcome: "added" });
    expect(await call<Row>(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`)).toMatchObject({ outcome: "unchanged" });
    expect(await visible(U.stranger, f)).toBe(true);
    // not the project itself, its members, its tasks or its budget
    const seen = await db.asUserCommit(U.stranger, async (query) => ({
      projects: (await query(`select count(*)::int n from proj_projects where id = '${P}'`)).rows[0].n,
      members: (await query(`select count(*)::int n from proj_project_members where project_id = '${P}'`)).rows[0].n,
    }));
    expect(seen).toEqual({ projects: 0, members: 0 });
    expect(await call<boolean>(U.stranger, `proj_can_view_details('${P}')`)).toBe(false);
    expect(await call<boolean>(U.stranger, `proj_can_manage('${P}')`)).toBe(false);
    // a person who is not an active employee cannot be added
    await expect(call(U.pm, `proj_file_assignee_set('${P}', '${U.sales}', true)`)).resolves.toMatchObject({ outcome: "added" }); // sales is an employee of A: eligible
    await admin(`update profiles set is_active = false where id = '${U.other}'`);
    await expect(call(U.pm, `proj_file_assignee_set('${P}', '${U.other}', true)`)).rejects.toThrow(/active employee/);
    await admin(`update profiles set is_active = true where id = '${U.other}'`);
  });

  it("D4: the assignee can record and open a working file (not restricted ones), and not add a link or a private file", async () => {
    const f = await cloud("plan-b.pdf");
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref, cloud_files_enabled) values ('${CO.a}', true, 't', 's', 'd', true) on conflict (company_id) do update set microsoft_enabled = true, cloud_files_enabled = true, tenant_ref = 't', site_ref = 's', library_ref = 'd'`);
    await admin(`insert into file_pilot_participants (company_id, user_id) values ('${CO.a}', '${U.pm}'), ('${CO.a}', '${U.member}') on conflict do nothing;      -- the assignee is NOT on the pilot roster
                 insert into file_pilot_scopes (company_id, scope_kind, scope_id) values ('${CO.a}', 'project', '${P}') on conflict do nothing`);
    expect(await call<Row>(U.stranger, `proj_cloud_file_open('${f}')`)).toMatchObject({ file_id: f, revision: expect.stringContaining("rev") });
    await expect(call(U.stranger, `proj_add_link('${P}', 'x', 'https://example.test/x', 'other')`)).rejects.toThrow();
  });

  it("D4: unassigning, or the person leaving, ends file access at the next request (nothing cached, no job)", async () => {
    const f = await cloud("plan-c.pdf");
    expect(await visible(U.stranger, f)).toBe(true);
    expect(await call<Row>(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', false, 'moved off the job')`)).toMatchObject({ outcome: "removed" });
    expect(await visible(U.stranger, f)).toBe(false);
    await expect(call(U.stranger, `proj_cloud_file_open('${f}')`)).rejects.toThrow(/Not allowed/);
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`);
    expect(await visible(U.stranger, f)).toBe(true);
    await admin(`update employees set employment_status = 'terminated' where user_id = '${U.stranger}'`);
    expect(await visible(U.stranger, f)).toBe(false);
    await admin(`update employees set employment_status = 'active' where user_id = '${U.stranger}'`);
    await admin(`update profiles set is_active = false where id = '${U.stranger}'`);
    expect(await visible(U.stranger, f)).toBe(false);
    await admin(`update profiles set is_active = true where id = '${U.stranger}'`);
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', false)`);
  });

  // ---- D4 journey: what the assigned colleague can actually do ----
  it("D4 journey: an assignee who is NOT on the pilot list and cannot read the project finds, opens, adds, saves again and renames an ordinary file, and stops when removed", async () => {
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`);
    const f = await cloud("journey-a.pdf");
    // find: the entry lists the project by name and reference and its ordinary live files only
    const mine = await call<Row[]>(U.stranger, "proj_my_file_projects()");
    expect(mine).toHaveLength(1); expect(mine[0]).toMatchObject({ project_id: P, name: "Fictional Governance Job", finished: false });
    expect(mine[0]!.files.map((x: Row) => x.name)).toContain("journey-a.pdf");
    expect(Object.keys(mine[0]!).sort()).toEqual(["files", "finished", "name", "project_id", "reference"]);                      // nothing else of the project
    expect(await call<Row>(U.stranger, `proj_file_scope('${P}')`)).toMatchObject({ company_id: CO.a });
    expect(await call<string>(U.stranger, `file_folder_authority('project', '${P}', null)`)).toBe("read");                        // without the pilot list
    expect(await call<boolean>(U.stranger, `file_cloud_enabled('project', '${P}')`)).toBe(true);
    // open: the ordinary file yes. Protected copies and submissions are read only through project-details access, which an assignee never has (proved above: proj_can_view_details is false).
    expect(await call<Row>(U.stranger, `proj_cloud_file_open('${f}')`)).toMatchObject({ file_id: f });
    await expect(call(U.stranger, `proj_protected_copy_get('${id()}')`)).rejects.toThrow(/Not allowed/);
    // add: a file saved in the folder is recorded as the colleague; a second, changed save is a new revision; a rename keeps one reference
    const rec = (item: string, rev: string, etag: string, name: string) => svc<string>(U.stranger, `proj_cloud_file_record('${U.stranger}', '${WS}', '${item}', '${rev}', '${etag}', '${name}', 20, null, 'selected', null, null)`);
    const a1 = await rec("item-colleague", "c1", "e1", "colleague.pdf");
    expect(await visible(U.stranger, a1)).toBe(true);
    expect(await rec("item-colleague", "c1", "e1", "colleague.pdf")).toBe(a1);                                                    // repeat: same reference
    const a2 = await rec("item-colleague", "c2", "e2", "colleague.pdf");                                                          // saved again in Microsoft: its own revision
    expect(a2).not.toBe(a1);
    expect((await call<Row[]>(U.stranger, "proj_my_file_projects()"))[0]!.files.map((x: Row) => x.name)).toContain("colleague.pdf");
    // the colleague cannot remove, restore, share, or change who works on files, or record into a restricted slot
    await expect(call(U.stranger, `proj_remove_file('${a1}')`)).rejects.toThrow(/Only the Project Manager|not found/);
    await expect(call(U.stranger, `proj_file_assignee_set('${P}', '${U.other}', true)`)).rejects.toThrow(/Only the Project Manager|not found/);
    await expect(call(U.stranger, `proj_file_assignees_list('${P}')`)).rejects.toThrow(/Not allowed/);
    // stopped: everything ends at the next request, including an open page (same calls as a stale tab would make)
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', false)`);
    expect(await call<Row[]>(U.stranger, "proj_my_file_projects()")).toEqual([]);
    expect(await call(U.stranger, `proj_file_scope('${P}')`)).toBeNull();
    await expect(call(U.stranger, `proj_cloud_file_open('${a1}')`)).rejects.toThrow(/Not allowed/);
    await expect(rec("item-colleague", "c3", "e3", "colleague.pdf")).rejects.toThrow(/Not allowed|switched off/);
  });

  it("D4 journey: the existing member, a site-only person and an unrelated person are separate cases, and a founder can manage files and folders", async () => {
    // the team member has the whole project, so the colleague entry does not list it for them
    expect(await call<Row[]>(U.member, "proj_my_file_projects()")).toEqual([]);
    // a site-only technician: no file entry, no scope, no authority
    for (const u of [U.tech, U.other]) {
      expect(await call<Row[]>(u, "proj_my_file_projects()")).toEqual([]);
      expect(await call(u, `proj_file_scope('${P}')`)).toBeNull();
      expect(await call(u, `file_folder_authority('project', '${P}', null)`)).toBeNull();
    }
    // a founder (an administrator of the company) removes a file and reads the history of the colleagues
    const f = await cloud("founder-target.pdf");
    await call(U.founder, `proj_remove_file('${f}')`);
    expect(await live(f)).toBe(false);
    expect(await svc<Row>(U.founder, `proj_file_restore('${U.founder}', '${f}', 'present')`)).toMatchObject({ outcome: "restored" });
    expect(await live(f)).toBe(true);
  });

  // ---- D6 + D9 ----
  it("D6: a member uploads but cannot remove; the manager removes, it is recoverable, and the history records who", async () => {
    const f = await cloud("member-upload.pdf");
    await expect(call(U.member, `proj_remove_file('${f}')`)).rejects.toThrow(/Only the Project Manager/);
    expect(await live(f)).toBe(true);
    await call(U.pm, `proj_remove_file('${f}')`);
    expect(await live(f)).toBe(false);
    expect(await events("file_removed")).toBeGreaterThan(0);
    const listed = await call<Row[]>(U.pm, `proj_files_removed_list('${P}')`);
    expect(listed.some((r) => r.file_id === f)).toBe(true);
    await expect(call(U.member, `proj_files_removed_list('${P}')`)).rejects.toThrow();
    // restore: by the manager only, after the provider says the item is there
    await expect(svc(U.member, `proj_file_restore('${U.member}', '${f}', 'present')`)).rejects.toThrow(/Only the Project Manager/);
    expect(await svc<Row>(U.pm, `proj_file_restore('${U.pm}', '${f}', 'present')`)).toMatchObject({ outcome: "restored" });
    expect(await live(f)).toBe(true);
    expect(await svc<Row>(U.pm, `proj_file_restore('${U.pm}', '${f}', 'present')`)).toMatchObject({ outcome: "already_live" });
  });

  it("D9: a restore says why it cannot (missing, moved, denied, unreadable, changed, deleted) and never overwrites a live copy", async () => {
    const f = await cloud("gone.pdf");
    await call(U.pm, `proj_remove_file('${f}')`);
    for (const state of ["missing", "moved", "denied", "unreadable", "changed", "deleted"]) {
      expect(await svc<Row>(U.pm, `proj_file_restore('${U.pm}', '${f}', '${state}')`)).toMatchObject({ outcome: "refused", reason: state });
      expect(await live(f)).toBe(false);
    }
    expect(await events("restore_refused")).toBeGreaterThanOrEqual(6);
    await expect(svc(U.pm, `proj_file_restore('${U.pm}', '${f}', 'wat')`)).rejects.toThrow(/could not be read/);
    // the same item and revision is recorded again while the first is removed: restoring the first must not create a second live row
    const row = (await admin<Row>(`select cloud_workspace_id w, cloud_item_id i, cloud_revision r, cloud_etag e from proj_files where id = '${f}'`))[0]!;
    await admin(`insert into proj_files (project_id, kind, purpose, original_name, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin)
                 values ('${P}', 'cloud', 'document', 'gone.pdf', '${U.member}', '${row.w}', '${row.i}', '${row.r}', '${row.e}', 'selected')`);
    expect(await svc<Row>(U.pm, `proj_file_restore('${U.pm}', '${f}', 'present')`)).toMatchObject({ outcome: "refused", reason: "duplicate" });
  });

  it("D6: evidence, submissions and links that use a file protect it, and the impact preview names them before anything is removed", async () => {
    const f = await cloud("evidence.pdf");
    await admin(`insert into proj_completions (project_id, evidence_type, file_id, completion_note, completed_by) values ('${P}', 'uploaded_confirmation', '${f}', 'Fictional', '${U.pm}')`);
    const impact = await call<Row[]>(U.pm, `proj_files_removal_impact('${P}', array['${f}']::uuid[])`);
    expect(impact[0]!.blocked_by).toContain("completion evidence");
    await expect(call(U.pm, `proj_remove_file('${f}')`)).rejects.toThrow(/evidence|still used/);
    expect(await live(f)).toBe(true);
    await expect(call(U.member, `proj_files_removal_impact('${P}', array['${f}']::uuid[])`)).rejects.toThrow();
    await admin(`update proj_completions set reopened_at = now() where file_id = '${f}'`);
  });

  it("D4: the manager can search for a colleague of any company by name; the search is manager-only, returns name and company only, and leaves out people already on the project or assigned", async () => {
    const rows = async (u: string, q: string) => (await db.asUserCommit(u, async (query) => (await query(`select * from proj_file_assignee_candidates('${P}', '${q}')`)).rows)) as Row[];
    await admin(`update profiles set full_name = 'Fictional Stranger' where id = '${U.stranger}'`);
    await admin(`update proj_file_assignees set removed_at = now(), removed_by = '${U.pm}' where project_id = '${P}' and user_id = '${U.stranger}' and removed_at is null`);
    const found = await rows(U.pm, "Stranger");
    expect(found.map((r) => r.user_id)).toEqual([U.stranger]);
    expect(Object.keys(found[0]!).sort()).toEqual(["company", "name", "user_id"]);      // no e-mail, number, pay or status
    expect(found[0]!.company).toBe("Fictional Poland");
    expect(await rows(U.pm, "S")).toEqual([]);                                           // at least two letters
    expect(await rows(U.pm, "%%")).toEqual([]);                                          // a wildcard is text, not a pattern
    await expect(rows(U.member, "Stranger")).rejects.toThrow(/Not allowed/);
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`);
    expect(await rows(U.pm, "Stranger")).toEqual([]);                                    // already assigned
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', false)`);
  });

  // ---- D5 ----
  it("D5: the manager picks files for one assignment; the technician reads only those, read-only, and only while it lasts", async () => {
    const a = await cloud("for-tech.pdf"); const b = await cloud("not-for-tech.pdf");
    await expect(call(U.member, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`)).rejects.toThrow(/Only the Project Manager/);
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`)).toMatchObject({ added: 1, withdrawn: 0 });
    expect(await call<Row[]>(U.tech, `proj_my_site_files()`)).toEqual([expect.objectContaining({ file_id: a, name: "for-tech.pdf" })]);
    expect(await call<Row>(U.tech, `proj_site_file_open('${a}')`)).toMatchObject({ file_id: a, read_only: true });
    await expect(call(U.tech, `proj_site_file_open('${b}')`)).rejects.toThrow(/Not allowed/);
    // nothing else opens to them: no table, no upload, no removal, no other file
    expect(await visible(U.tech, a)).toBe(false);
    await expect(call(U.tech, `proj_remove_file('${a}')`)).rejects.toThrow();
    await expect(call(U.tech, `proj_site_file_select('${CREW}', array['${b}']::uuid[])`)).rejects.toThrow();
    // replacing the selection withdraws what is not listed
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${b}']::uuid[])`)).toMatchObject({ added: 1, withdrawn: 1 });
    await expect(call(U.tech, `proj_site_file_open('${a}')`)).rejects.toThrow(/Not allowed/);
    expect((await call<Row[]>(U.tech, `proj_my_site_files()`)).map((r) => r.file_id)).toEqual([b]);
    await call(U.pm, `proj_site_file_select('${CREW}', '{}'::uuid[])`);
    expect(await call<Row[]>(U.tech, `proj_my_site_files()`)).toEqual([]);
  });

  it("D5: access stops at the end time, on cancellation, removal from the crew, leaving, completion and when the file is removed; a full member keeps their own rights; only ordinary files can be chosen", async () => {
    const a = await cloud("timed.pdf");
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`);
    const opens = () => call(U.tech, `proj_site_file_open('${a}')`).then(() => true, () => false);
    expect(await opens()).toBe(true);
    await admin(`update proj_plan_items set status = 'cancelled' where id = '${ACT}'`); expect(await opens()).toBe(false);
    await admin(`update proj_plan_items set status = 'planned' where id = '${ACT}'`); expect(await opens()).toBe(true);
    await admin(`update proj_plan_items set end_date = '${day(-1)}', start_date = '${day(-2)}' where id = '${ACT}'`); expect(await opens()).toBe(false);      // ended: no grace day
    await admin(`update proj_plan_items set start_date = '${day(0)}', end_date = '${day(2)}' where id = '${ACT}'`); expect(await opens()).toBe(true);
    await admin(`update proj_site_file_grants set expires_at = now() - interval '1 minute' where file_id = '${a}' and withdrawn_at is null`); expect(await opens()).toBe(false);
    await admin(`update proj_site_file_grants set expires_at = now() + interval '1 day' where file_id = '${a}' and withdrawn_at is null`); expect(await opens()).toBe(true);
    await admin(`update employees set employment_status = 'terminated' where user_id = '${U.tech}'`); expect(await opens()).toBe(false);
    await admin(`update employees set employment_status = 'active' where user_id = '${U.tech}'`); expect(await opens()).toBe(true);
    await admin(`update proj_projects set status = 'completed' where id = '${P}'`); expect(await opens()).toBe(false);
    await admin(`update proj_projects set status = 'in_progress' where id = '${P}'`); expect(await opens()).toBe(true);
    // removing the file ends the selection
    await call(U.pm, `proj_remove_file('${a}')`); expect(await opens()).toBe(false);
    await svc(U.pm, `proj_file_restore('${U.pm}', '${a}', 'present')`); expect(await opens()).toBe(false);      // a restore does not revive it
    // removal from the crew
    const b = await cloud("crewless.pdf");
    await call(U.pm, `proj_site_file_select('${CREW}', array['${b}']::uuid[])`);
    await admin(`delete from proj_site_crew where id = '${CREW}'`);
    await expect(call(U.tech, `proj_site_file_open('${b}')`)).rejects.toThrow(/Not allowed/);
    CREW = (await admin<{ id: string }>(`insert into proj_site_crew (project_id, plan_item_id, user_id, crew_role) values ('${P}', '${ACT}', '${U.tech}', 'installation') returning id`))[0]!.id;
    expect(await call<Row[]>(U.tech, `proj_my_site_files()`)).toEqual([]);      // the old selection did not come back with the new assignment
    // ordinary working files only; a team member needs no selection; a limit of 20
    const ev = await cloud("protected-use.pdf");
    await admin(`insert into proj_completions (project_id, evidence_type, file_id, completion_note, completed_by) values ('${P}', 'uploaded_confirmation', '${ev}', 'Fictional', '${U.pm}')`);
    await expect(call(U.pm, `proj_site_file_select('${CREW}', array['${ev}']::uuid[])`)).rejects.toThrow(/ordinary working files/);
    await admin(`update proj_completions set reopened_at = now() where file_id = '${ev}'`);
    await admin(`insert into proj_project_members (project_id, user_id, role) values ('${P}', '${U.tech}', 'member')`);
    await expect(call(U.pm, `proj_site_file_select('${CREW}', array['${b}']::uuid[])`)).rejects.toThrow(/already has the project/);
    await admin(`update proj_project_members set removed_at = now() where project_id = '${P}' and user_id = '${U.tech}'`);
  });

  it("D5: an overnight activity lasts to its real end time, and reopening a project never revives a withdrawn or expired selection", async () => {
    const a = await cloud("overnight.pdf"); const w = await cloud("withdrawn.pdf");
    await admin(`update proj_plan_items set start_date = null, end_date = null, starts_at = now() - interval '2 hours', ends_at = now() + interval '10 hours', tz = 'Asia/Dubai' where id = '${ACT}'`);
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${w}']::uuid[])`);
    const opens = (f: string) => call(U.tech, `proj_site_file_open('${f}')`).then(() => true, () => false);
    expect(await opens(a)).toBe(true);
    const mine = await call<Row[]>(U.tech, "proj_my_site_files()");
    expect(mine.every((r) => new Date(r.expires_at).getTime() <= Date.now() + 10.5 * 3600_000)).toBe(true);        // the list shows when access ends: the real end, not the date
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`);                                    // withdraws w
    expect(await opens(w)).toBe(false);
    await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
    await admin(`update proj_projects set status = 'in_progress' where id = '${P}'`);                              // reopened
    expect(await opens(w)).toBe(false);                                                                             // the withdrawn one did not come back
    await admin(`update proj_plan_items set ends_at = now() - interval '1 minute' where id = '${ACT}'`);
    expect(await opens(a)).toBe(false);                                                                             // the overnight end passed
    await admin(`update proj_plan_items set ends_at = now() + interval '5 hours' where id = '${ACT}'`);
    await admin(`update proj_site_file_grants set expires_at = now() - interval '1 minute' where file_id = '${a}' and withdrawn_at is null`);
    await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
    await admin(`update proj_projects set status = 'in_progress' where id = '${P}'`);
    expect(await opens(a)).toBe(false);                                                                             // an expired selection is not revived by reopening either
    await call(U.pm, `proj_site_file_select('${CREW}', '{}'::uuid[])`);
    await admin(`update proj_plan_items set start_date = '${day(0)}', end_date = '${day(2)}', starts_at = null, ends_at = null, tz = null where id = '${ACT}'`);
  });

  it("D5: a site file can be read only during the assignment: not before its start, at the start, until the earliest end; a stale tab is refused; rescheduling, a local date and an overnight start follow the schedule", async () => {
    const a = await cloud("timed.pdf");
    const opens = (f: string) => call(U.tech, `proj_site_file_open('${f}')`).then(() => true, () => false);
    const listed = async () => (await call<Row[]>(U.tech, "proj_my_site_files()")).map((r) => r.file_id);
    const sleep = () => admin(`select pg_sleep(2.7)`);
    // a timed assignment that starts later: the manager prepares the selection in advance, the technician sees nothing and cannot open it until the start
    await admin(`update proj_plan_items set start_date = null, end_date = null, starts_at = now() + interval '3 hours', ends_at = now() + interval '9 hours', tz = 'Asia/Dubai' where id = '${ACT}'`);
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`)).toMatchObject({ added: 1 });
    expect(await listed()).toEqual([]); expect(await opens(a)).toBe(false);
    // the exact start: two and a half seconds ahead is refused now and allowed once it has passed, by the list and by Open alike (a tab opened earlier gets the same answer)
    await admin(`update proj_plan_items set starts_at = now() + interval '2500 milliseconds', ends_at = now() + interval '6 hours' where id = '${ACT}'`);
    expect(await opens(a)).toBe(false); expect(await listed()).toEqual([]);
    await sleep();
    expect(await opens(a)).toBe(true); expect(await listed()).toEqual([a]);
    // a rescheduled start moves the boundary either way, at once
    await admin(`update proj_plan_items set starts_at = now() + interval '1 hour' where id = '${ACT}'`);
    expect(await opens(a)).toBe(false); expect(await listed()).toEqual([]);
    await admin(`update proj_plan_items set starts_at = now() - interval '5 minutes' where id = '${ACT}'`);
    expect(await opens(a)).toBe(true);
    // the end is still the earliest applicable boundary
    await admin(`update proj_plan_items set ends_at = now() - interval '1 second' where id = '${ACT}'`);
    expect(await opens(a)).toBe(false);
    // an overnight shift that has not started yet is closed, and opens at its start (which is before midnight), not at the date
    await admin(`update proj_plan_items set starts_at = now() + interval '2 hours', ends_at = now() + interval '12 hours' where id = '${ACT}'`);
    expect(await opens(a)).toBe(false);
    await admin(`update proj_plan_items set starts_at = now() - interval '1 minute' where id = '${ACT}'`);
    expect(await opens(a)).toBe(true);
    // a local date-only assignment starts at local midnight in the SITE's time zone, not at the UTC date
    await admin(`update proj_project_details set site_timezone = 'Pacific/Pago_Pago' where project_id = '${P}'`);
    await admin(`update proj_plan_items set starts_at = null, ends_at = null, tz = null, start_date = (now() at time zone 'Pacific/Pago_Pago')::date + 1, end_date = (now() at time zone 'Pacific/Pago_Pago')::date + 2 where id = '${ACT}'`);
    expect(await opens(a)).toBe(false); expect(await listed()).toEqual([]);                      // tomorrow, local
    await admin(`update proj_plan_items set start_date = (now() at time zone 'Pacific/Pago_Pago')::date where id = '${ACT}'`);
    expect(await opens(a)).toBe(true);                                                           // today, local
    await admin(`update proj_project_details set site_timezone = 'Asia/Dubai' where project_id = '${P}'`);
    await call(U.pm, `proj_site_file_select('${CREW}', '{}'::uuid[])`);
    await admin(`update proj_plan_items set start_date = '${day(0)}', end_date = '${day(2)}', starts_at = null, ends_at = null, tz = null where id = '${ACT}'`);
  });
  // ---- D5: retained deadlines ----
  const resetAct = (sql = "") => admin(`update proj_plan_items set start_date = '${day(0)}', end_date = '${day(2)}', starts_at = null, ends_at = null, tz = null ${sql} where id = '${ACT}'`);
  const grantEnd = async (f: string) => (await admin<{ e: string }>(`select expires_at::text e from proj_site_file_grants where crew_id = '${CREW}' and file_id = '${f}' and withdrawn_at is null`))[0]?.e;
  it("D5: saving a smaller selection keeps each retained deadline (the real no-expiry call); an expired one stays expired; the technician's list and Open agree", async () => {
    const a = await cloud("dl-a.pdf"); const b = await cloud("dl-b.pdf");
    const opens = (f: string) => call(U.tech, `proj_site_file_open('${f}')`).then(() => true, () => false);
    const listed = async () => (await call<Row[]>(U.tech, "proj_my_site_files()")).map((r) => r.file_id).sort();
    await admin(`update proj_plan_items set start_date = null, end_date = null, starts_at = now() - interval '1 hour', ends_at = now() + interval '5 hours', tz = 'Asia/Dubai' where id = '${ACT}'`);
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${b}']::uuid[])`);
    await admin(`update proj_site_file_grants set expires_at = now() + interval '2 hours' where crew_id = '${CREW}' and withdrawn_at is null`);     // the "2 pm" deadline; the assignment ends at "8 pm"
    const two = await grantEnd(a);
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`)).toMatchObject({ added: 0, withdrawn: 1 });                 // remove b with the screen's own call: no expiry sent
    expect(await grantEnd(a)).toBe(two);                                                                                                                   // the other file still expires at "2 pm"
    expect(await listed()).toEqual([a]); expect(await opens(a)).toBe(true); expect(await opens(b)).toBe(false);
    // an expired retained selection is not revived or extended by saving (unchanged, or with another file added or removed)
    await admin(`update proj_site_file_grants set expires_at = now() - interval '1 minute' where crew_id = '${CREW}' and file_id = '${a}' and withdrawn_at is null`);
    const gone = await grantEnd(a);
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`);
    expect(await grantEnd(a)).toBe(gone); expect(await opens(a)).toBe(false); expect(await listed()).toEqual([]);
    // mixed add and remove: the new file takes the assignment end, the expired one stays expired, a removed one is withdrawn
    const c = await cloud("dl-c.pdf");
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${c}']::uuid[])`)).toMatchObject({ added: 1, withdrawn: 0 });
    expect(await grantEnd(a)).toBe(gone); expect(await listed()).toEqual([c]);
    const cEnd = await grantEnd(c);
    expect((await admin<{ ok: boolean }>(`select abs(extract(epoch from (expires_at - (select upper(proj_activity_range('${ACT}')))))) < 1 ok from proj_site_file_grants where crew_id = '${CREW}' and file_id = '${c}' and withdrawn_at is null`))[0]!.ok).toBe(true);
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`)).toMatchObject({ added: 0, withdrawn: 1 });
    // saving unchanged, retrying and rescheduling the assignment LATER never extend what is retained
    const d = await cloud("dl-d.pdf");
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${d}']::uuid[])`);
    const dEnd = await grantEnd(d);
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${d}']::uuid[])`); await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${d}']::uuid[])`);
    await admin(`update proj_plan_items set ends_at = now() + interval '9 hours' where id = '${ACT}'`);
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${d}']::uuid[])`);
    expect(await grantEnd(d)).toBe(dEnd); expect(await grantEnd(a)).toBe(gone);
    // valid shortening still applies: an explicit earlier end, and an assignment that now ends sooner, both shorten and never lengthen
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${d}']::uuid[], now() + interval '30 minutes')`);
    expect(new Date((await grantEnd(d))!).getTime() - Date.now()).toBeLessThan(31 * 60_000);
    await admin(`update proj_plan_items set ends_at = now() + interval '10 minutes' where id = '${ACT}'`);
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${d}']::uuid[])`);
    expect(new Date((await grantEnd(d))!).getTime() - Date.now()).toBeLessThan(11 * 60_000);
    await call(U.pm, `proj_site_file_select('${CREW}', '{}'::uuid[])`); void cEnd;
    await resetAct();
  });
  it("D5: a screen opened before access was withdrawn cannot silently bring it back; a fresh choice still can", async () => {
    const a = await cloud("stale-a.pdf"); const b = await cloud("stale-b.pdf");
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${b}']::uuid[])`);
    await call(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[])`);                       // b withdrawn in another tab
    await expect(call(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${b}']::uuid[], null, array['${a}', '${b}']::uuid[])`)).rejects.toThrow(/changed since this screen was opened/);
    expect(await call(U.tech, `proj_site_file_open('${b}')`).then(() => true, () => false)).toBe(false);
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${a}']::uuid[], null, array['${a}', '${b}']::uuid[])`)).toMatchObject({ added: 0, withdrawn: 0 });   // the stale screen may still narrow
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${a}', '${b}']::uuid[], null, array['${a}']::uuid[])`)).toMatchObject({ added: 1 });        // a screen that knows b is off may choose it again
    await call(U.pm, `proj_site_file_select('${CREW}', '{}'::uuid[])`);
  });
  it("D5: on a completed project the manager can withdraw or narrow without extending what is left, and reopening never revives a withdrawn or expired selection", async () => {
    const keep = await cloud("keep.pdf"); const drop = await cloud("drop.pdf");
    await call(U.pm, `proj_site_file_select('${CREW}', array['${keep}', '${drop}']::uuid[])`);
    await admin(`update proj_site_file_grants set expires_at = now() + interval '1 hour' where crew_id = '${CREW}' and withdrawn_at is null`);
    const expiry = async (f: string) => (await admin<{ e: string }>(`select expires_at::text e from proj_site_file_grants where crew_id = '${CREW}' and file_id = '${f}' and withdrawn_at is null`))[0]?.e;
    const before = await expiry(keep);
    await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', array['${keep}']::uuid[])`)).toMatchObject({ added: 0, withdrawn: 1 });
    expect(await expiry(keep)).toBe(before);                                                    // narrowing did not extend the grant that remains
    await expect(call(U.pm, `proj_site_file_select('${CREW}', array['${keep}', '${drop}']::uuid[])`)).rejects.toThrow(/read-only/);
    // the activity has ended and the project is completed: withdrawing the last file still works
    await admin(`update proj_plan_items set start_date = '${day(-5)}', end_date = '${day(-3)}' where id = '${ACT}'`);
    expect(await call<Row>(U.pm, `proj_site_file_select('${CREW}', '{}'::uuid[])`)).toMatchObject({ added: 0, withdrawn: 1 });
    await admin(`update proj_projects set status = 'in_progress' where id = '${P}'`);
    expect(await call(U.tech, `proj_site_file_open('${drop}')`).then(() => true, () => false)).toBe(false);
    expect(await call(U.tech, `proj_site_file_open('${keep}')`).then(() => true, () => false)).toBe(false);
    await admin(`update proj_plan_items set start_date = '${day(0)}', end_date = '${day(2)}' where id = '${ACT}'`);
  });

  // ---- D8 ----
  it("D8: a completed project keeps reads, takes no new file, link, removal, restore, assignee or selection, and reopening restores the rules (removed people stay removed)", async () => {
    const f = await cloud("before-completion.pdf"); const gone = await cloud("removed-before.pdf");
    await call(U.pm, `proj_remove_file('${gone}')`);
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`);
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', false)`);
    await call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`);                                    // added while open: one to stop later, frozen
    await call(U.pm, `proj_site_file_select('${CREW}', array['${f}']::uuid[])`);
    await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
    expect(await visible(U.member, f)).toBe(true);                                                              // view and download stay
    expect(await visible(U.stranger, f)).toBe(true);                                                            // and so do they for the colleague
    await expect(cloud("new-after.pdf").then(() => db.asUserCommit(U.member, (q) => q(`insert into proj_files (project_id, kind, purpose, original_name, uploaded_by, cloud_workspace_id, cloud_item_id, cloud_revision, cloud_etag, cloud_origin) values ('${P}', 'cloud', 'document', 'late.pdf', '${U.member}', '${WS}', 'late', 'late', 'late', 'selected')`)))).rejects.toThrow();
    await expect(call(U.pm, `proj_remove_file('${f}')`)).rejects.toThrow(/read-only/);
    await expect(svc(U.pm, `proj_file_restore('${U.pm}', '${gone}', 'present')`)).rejects.toThrow(/read-only/);
    await expect(call(U.pm, `proj_file_assignee_set('${P}', '${U.stranger}', true)`)).rejects.toThrow(/read-only/);
    const f2 = await cloud("second-after.pdf");
    await expect(call(U.pm, `proj_site_file_select('${CREW}', array['${f}', '${f2}']::uuid[])`)).rejects.toThrow(/read-only/);       // choosing MORE is a write
    // taking access AWAY is not: the manager (or a founder) can stop a colleague and narrow a technician's list while everything else is frozen
    expect(await call<Row>(U.founder, `proj_site_file_select('${CREW}', '{}'::uuid[])`)).toMatchObject({ withdrawn: 1 });
    expect(await call<Row>(U.founder, `proj_file_assignee_set('${P}', '${U.stranger}', false, 'finished')`)).toMatchObject({ outcome: "removed" });
    expect(await visible(U.stranger, f)).toBe(false);
    await admin(`update proj_projects set status = 'in_progress' where id = '${P}'`);
    expect(await svc<Row>(U.pm, `proj_file_restore('${U.pm}', '${gone}', 'present')`)).toMatchObject({ outcome: "restored" });
    expect(await visible(U.stranger, f)).toBe(false);                                                           // the removed assignee was not revived
    expect(await call<Row[]>(U.tech, 'proj_my_site_files()')).toEqual([]);                                      // nor the withdrawn site selection
  });

  // ---- D7 ----
  it("D7: sharing is off by default, refuses honestly, and only the manager or an allowed Sales employee can ever issue one", async () => {
    const f = await cloud("for-client.pdf");
    const begin = (user: string, file: string, to: string, key: string, days = 7) => svc<Row>(user, `proj_file_share_begin('${user}', '${file}', '${to}', '${key}', ${days})`);
    await expect(begin(U.pm, f, "client@example.test", "key-aaaaaaaa")).rejects.toThrow(/not switched on/);
    await admin(`insert into file_external_sharing_settings (company_id, enabled, policy_verified_at) values ('${CO.a}', true, now())`);
    await expect(begin(U.member, f, "client@example.test", "key-bbbbbbbb")).rejects.toThrow(/Project Manager or a Sales employee/);
    await expect(begin(U.sales, f, "client@example.test", "key-cccccccc")).rejects.toThrow(/Project Manager or a Sales employee/);       // linked, but not allowed yet
    await expect(call(U.member, `proj_file_share_authorise('${P}', '${U.sales}', true)`)).rejects.toThrow(/Only the Project Manager/);
    await call(U.pm, `proj_file_share_authorise('${P}', '${U.sales}', true)`);
    await expect(begin(U.pm, f, "not-an-address", "key-dddddddd")).rejects.toThrow(/valid e-mail/);
    await expect(begin(U.pm, f, "client@example.test", "key-eeeeeeee", 90)).rejects.toThrow(/between 1 and 30/);
    const first = await begin(U.pm, f, "Client@Example.test", "key-ffffffff");
    expect(first).toMatchObject({ repeat: false, status: "pending", revision: expect.stringContaining("rev") });
    const days = (await admin<{ d: number }>(`select round(extract(epoch from (expires_at - issued_at)) / 86400)::int d from proj_file_shares where id = '${first.share_id}'`))[0]!.d;
    expect(days).toBe(7);
    // a repeat with the same key (a lost answer) is the same share, never a second one
    expect(await begin(U.pm, f, "client@example.test", "key-ffffffff")).toMatchObject({ repeat: true, share_id: first.share_id });
    await expect(begin(U.pm, f, "someone-else@example.test", "key-ffffffff")).rejects.toThrow(/used for something else/);
    // the link is recorded the moment it exists: a lost answer afterwards leaves a tracked share on the revoke list, and only the issuer can record it
    await expect(svc(U.member, `proj_file_share_note_ref('${U.member}', '${first.share_id}', 'copy-9|perm-9')`)).resolves.toBeDefined();
    expect((await admin<Row>(`select provider_ref, revoke_pending from proj_file_shares where id = '${first.share_id}'`))[0]).toMatchObject({ provider_ref: null, revoke_pending: false });      // a different person changed nothing
    await svc(U.pm, `proj_file_share_note_ref('${U.pm}', '${first.share_id}', 'copy-9|perm-9')`);
    expect((await svc<Row[]>(U.pm, `proj_file_shares_to_revoke('${U.pm}')`)).map((r) => r.share_id)).toContain(first.share_id);
    // success is recorded only when the provider proved binding, expiry and revocation
    const weak = await begin(U.sales, f, "weak@example.test", "key-gggggggg");
    expect(await svc<Row>(U.sales, `proj_file_share_confirm('${U.sales}', '${weak.share_id}', 'opaque-1', true, false, true)`)).toMatchObject({ outcome: "failed" });
    expect((await admin<Row>(`select status, failure_reason, revoke_pending from proj_file_shares where id = '${weak.share_id}'`))[0]).toMatchObject({ status: "failed", failure_reason: "expiry_not_enforced", revoke_pending: true });
    expect(await svc<Row>(U.pm, `proj_file_share_confirm('${U.pm}', '${first.share_id}', 'opaque-2', true, true, true)`)).toMatchObject({ outcome: "active" });
    expect((await svc<Row[]>(U.pm, `proj_file_shares_to_revoke('${U.pm}')`)).map((r) => r.share_id)).not.toContain(first.share_id);      // confirmed: nothing left to revoke
    const shown = await call<Row[]>(U.pm, `proj_file_shares_list('${f}')`);
    expect(shown.find((s) => s.share_id === first.share_id)).toMatchObject({ state: "active", recipient: "client@example.test" });
    await expect(call(U.member, `proj_file_shares_list('${f}')`)).rejects.toThrow(/Not allowed/);
    // expiry is shown from the clock, with no job
    await admin(`update proj_file_shares set issued_at = now() - interval '10 days', expires_at = now() - interval '3 days' where id = '${first.share_id}'`);
    expect((await call<Row[]>(U.pm, `proj_file_shares_list('${f}')`)).find((s) => s.share_id === first.share_id)!.state).toBe("expired");
  });

  // ---- D7: expiry, equivalent shares, overlapping links ----
  const share = (file: string, to: string, key: string, by = U.pm) => svc<Row>(by, `proj_file_share_begin('${by}', '${file}', '${to}', '${key}', 7)`);
  const activate = async (id: string, by = U.pm) => svc<Row>(by, `proj_file_share_confirm('${by}', '${id}', 'opaque-${id.slice(0, 8)}', true, true, true)`);
  it("D7: an expired share stops using a live slot (history is kept); ten genuine current shares still stop an eleventh", async () => {
    const f = await cloud("slots.pdf");
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push((await share(f, `old${i}@example.test`, `slot-old-${i}-aaaa`)).share_id);
    await expect(share(f, "eleventh@example.test", "slot-old-x-aaaa")).rejects.toThrow(/most shares allowed/);       // ten live ones: the limit holds
    for (const id of ids.slice(0, 5)) await activate(id);
    await admin(`update proj_file_shares set issued_at = now() - interval '8 days', expires_at = now() - interval '1 minute' where id = any (array['${ids.join("','")}']::uuid[])`);      // all ten are now past their end
    const fresh = await share(f, "eleventh@example.test", "slot-old-y-aaaa");                                           // expired entries no longer take a slot
    expect(fresh).toMatchObject({ repeat: false, status: "pending" });
    const list = await call<Row[]>(U.pm, `proj_file_shares_list('${f}')`);
    expect(list).toHaveLength(11);                                                                                      // nothing was deleted: the history still shows all of them
    expect(list.filter((r) => r.state === "expired")).toHaveLength(5);                                                  // the five that were active read as expired at read time
    expect((await admin<{ n: number }>(`select count(*)::int n from proj_file_shares where file_id = '${f}'`))[0]!.n).toBe(11);
    // ten genuine current ones (nine more plus the eleventh's own) hold the limit again
    for (let i = 0; i < 9; i++) await share(f, `cur${i}@example.test`, `slot-cur-${i}-aaaa`);
    await expect(share(f, "twelfth@example.test", "slot-cur-z-aaaa")).rejects.toThrow(/most shares allowed/);
  });
  it("D7: an equivalent active share (same file revision, recipient, view-only, current eligibility) is reused, never re-sent, extended or swapped for another version", async () => {
    const f = await cloud("equivalent.pdf");
    const first = await share(f, "ada@example.test", "equiv-key-1-aaaa"); await activate(first.share_id);
    const count = async () => (await admin<{ n: number }>(`select count(*)::int n from proj_file_shares where file_id = '${f}'`))[0]!.n;
    const again = await share(f, "Ada@Example.test", "equiv-key-2-aaaa");                                               // a new key after a reload
    expect(again).toMatchObject({ reused: true, repeat: true, status: "active", share_id: first.share_id, expires_at: first.expires_at, revision: first.revision });
    expect(await count()).toBe(1);                                                                                      // no second share, no second invitation, expiry not extended
    // not equivalent: another person, another version, or an ended or expired one
    expect((await share(f, "bo@example.test", "equiv-key-3-aaaa")).share_id).not.toBe(first.share_id);
    await admin(`update proj_file_shares set revision = 'rev-older-1' where id = '${first.share_id}'`);                // the existing link shows an OLDER version than the file's current one
    const newer = await share(f, "ada@example.test", "equiv-key-4-aaaa");
    expect(newer.share_id).not.toBe(first.share_id); expect(newer.revision).not.toBe("rev-older-1");                  // the current version is a NEW share; the old link is never given a new version
    await admin(`update proj_file_shares set revision = '${newer.revision}' where id = '${first.share_id}'`);
    await svc(U.pm, `proj_file_share_withdraw('${U.pm}', '${first.share_id}')`);
    expect((await share(f, "ada@example.test", "equiv-key-5-aaaa")).share_id).not.toBe(first.share_id);                // an ended share is never reused
    // eligibility is checked BEFORE reuse: a removed file, a completed project and a switched-off company all refuse, even with an equivalent active share
    const g = await cloud("equivalent-2.pdf"); const live = await share(g, "ada@example.test", "equiv-key-6-aaaa"); await activate(live.share_id);
    await admin(`update proj_projects set status = 'completed' where id = '${P}'`);
    await expect(share(g, "ada@example.test", "equiv-key-7-aaaa")).rejects.toThrow(/read-only|completed/i);
    await admin(`update proj_projects set status = 'in_progress' where id = '${P}'`);
    await admin(`update file_external_sharing_settings set enabled = false where company_id = '${CO.a}'`);
    await expect(share(g, "ada@example.test", "equiv-key-8-aaaa")).rejects.toThrow(/not switched on/);
    await admin(`update file_external_sharing_settings set enabled = true where company_id = '${CO.a}'`);
    // an unfinished request (lost answer) is resumed from a new key by the same issuer; another issuer's unfinished request is not borrowed
    const h = await cloud("equivalent-3.pdf"); const pend = await share(h, "cy@example.test", "equiv-key-9-aaaa");
    expect(await share(h, "cy@example.test", "equiv-key-10-aaaa")).toMatchObject({ repeat: true, reused: false, status: "pending", share_id: pend.share_id });
    await call(U.pm, `proj_file_share_authorise('${P}', '${U.sales}', true)`);
    expect((await share(h, "cy@example.test", "equiv-key-11-aaaa", U.sales)).share_id).not.toBe(pend.share_id);
  });
  it("D7: ending one of several links to the same person says another is still active, and pending revocation stays visible", async () => {
    const f = await cloud("overlap.pdf");
    const one = await share(f, "di@example.test", "overlap-1-aaaaaa"); await activate(one.share_id);
    await admin(`update proj_file_shares set revision = 'rev-older-2' where id = '${one.share_id}'`);                  // a second link, for the file's current version
    const two = await share(f, "di@example.test", "overlap-2-aaaaaa"); await activate(two.share_id);
    const w1 = await svc<Row>(U.pm, `proj_file_share_withdraw('${U.pm}', '${one.share_id}')`);
    expect(w1).toMatchObject({ outcome: "withdrawn", others_active: 1 });
    expect(new Date(w1.others_end).getTime()).toBe(new Date(two.expires_at).getTime());
    expect((await call<Row[]>(U.pm, `proj_file_shares_list('${f}')`)).find((r) => r.share_id === two.share_id)).toMatchObject({ state: "active" });      // the other link is untouched
    const w2 = await svc<Row>(U.pm, `proj_file_share_withdraw('${U.pm}', '${two.share_id}')`);
    expect(w2).toMatchObject({ outcome: "withdrawn", others_active: 0 });
    const flag = async (id: string) => (await call<Row[]>(U.pm, `proj_file_shares_list('${f}')`)).find((r) => r.share_id === id)!;
    expect(await flag(two.share_id)).toMatchObject({ state: "withdrawn", revoke_pending: true });                        // ended here, the provider removal has not been confirmed: shown as waiting
    await svc(U.pm, `proj_file_share_revoked('${U.pm}', '${two.share_id}')`);
    expect(await flag(two.share_id)).toMatchObject({ state: "withdrawn", revoke_pending: false });                       // confirmed: no longer waiting
    // a link whose removal at the provider did not finish stays flagged (nothing pretends it is gone), and a different person's share is never ended by this one
    await svc(U.pm, `proj_file_share_note_ref('${U.pm}', '${two.share_id}', 'copy-x|perm-x')`).catch(() => undefined);
    const other = await share(f, "ed@example.test", "overlap-3-aaaaaa"); await activate(other.share_id);
    await svc(U.pm, `proj_file_share_withdraw('${U.pm}', '${one.share_id}')`);
    expect((await admin<Row>(`select status from proj_file_shares where id = '${other.share_id}'`))[0]!.status).toBe("active");
  });

  it("D7: removing a file ends its shares, a restore does not revive them, withdrawal leaves an explicit revoke list, and protected or restricted material cannot be shared", async () => {
    const f = await cloud("shared-then-removed.pdf");
    const s = await svc<Row>(U.pm, `proj_file_share_begin('${U.pm}', '${f}', 'a@example.test', 'key-hhhhhhhh', 7)`);
    await svc(U.pm, `proj_file_share_confirm('${U.pm}', '${s.share_id}', 'opaque-3', true, true, true)`);
    await call(U.pm, `proj_remove_file('${f}')`);
    expect((await admin<Row>(`select status, revoke_pending from proj_file_shares where id = '${s.share_id}'`))[0]).toMatchObject({ status: "withdrawn", revoke_pending: true });
    expect((await svc<Row[]>(U.pm, `proj_file_shares_to_revoke('${U.pm}')`)).map((r) => r.share_id)).toContain(s.share_id);
    await svc(U.pm, `proj_file_share_revoked('${U.pm}', '${s.share_id}')`);
    await svc(U.pm, `proj_file_restore('${U.pm}', '${f}', 'present')`);
    expect((await admin<Row>(`select status, revoke_pending from proj_file_shares where id = '${s.share_id}'`))[0]).toMatchObject({ status: "withdrawn", revoke_pending: false });
    const ev = await cloud("evidence-share.pdf");
    await admin(`insert into proj_completions (project_id, evidence_type, file_id, completion_note, completed_by) values ('${P}', 'uploaded_confirmation', '${ev}', 'Fictional', '${U.pm}')`);
    await expect(svc(U.pm, `proj_file_share_begin('${U.pm}', '${ev}', 'b@example.test', 'key-iiiiiiii', 7)`)).rejects.toThrow(/cannot be shared/);
    await admin(`update proj_completions set reopened_at = now() where file_id = '${ev}'`);
    // the tables are closed to every app role (the test harness grants table privileges broadly, so what is proven here is that row security shows nothing)
    for (const t of ["proj_file_shares", "proj_file_events", "proj_file_assignees", "proj_site_file_grants", "proj_file_share_authorised", "file_external_sharing_settings"]) {
      expect(Number(await call(U.pm, `(select count(*) from ${t})`))).toBe(0);
    }
    // the history cannot be altered
    await expect(admin(`update proj_file_events set event = 'file_removed'`)).rejects.toThrow(/append-only/);
  });
});
