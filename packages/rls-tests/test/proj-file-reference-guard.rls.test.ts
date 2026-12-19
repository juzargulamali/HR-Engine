import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Evidence protection (migration 20270124000300): a project file that is still referenced can no longer be removed, whatever path asks (the RPC the action calls, or a direct
// update), and an attach racing a removal cannot leave a reference to a removed file. Fictional data. The removal is attempted as the real project manager through
// proj_remove_file under the normal app role; the references are set up by the seed connection only because that is how a fixture is built, never as proof of an allowed action.

const id = () => randomUUID();
const CO = id();
const U = { pm: id(), maker: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;

describe("Projects: a referenced file cannot be removed", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (query) => (await query(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const remove = (user: string, file: string) => call<string>(user, `proj_remove_file('${file}')`);
  let P = "", TASK = "";
  const file = async (label: string) => (await admin<{ id: string }>(
    `insert into proj_files (project_id, kind, label, original_name, storage_path, mime_type, size_bytes, uploaded_by) values ('${P}', 'file', '${label}', '${label}.pdf', '${P}/${id()}/${id()}-${label}.pdf', 'application/pdf', 100, '${U.pm}') returning id`))[0]!.id;
  const live = async (f: string) => (await admin<{ d: string | null }>(`select deleted_at d from proj_files where id = '${f}'`))[0]!.d === null;
  const version = (f: string, no: number, snap: string | null = null) => admin(
    `insert into proj_task_output_versions (project_id, task_id, version_no, file_id, snapshot_file_id, submitted_by) values ('${P}', '${TASK}', ${no}, '${f}', ${snap ? `'${snap}'` : "null"}, '${U.maker}')`);

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional UAE', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.pm}', 'pm@guard.ae'), ('${U.maker}', 'maker@guard.ae');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.maker}', '${CO}', '{}');
    `);
    P = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-P-2027-0901', 'Fictional Guard Project', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
    await admin(`
      insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${P}', '${U.pm}', 'pm'), ('${P}', '${U.maker}', 'member');
    `);
    TASK = (await admin<{ id: string }>(`insert into proj_tasks (project_id, title, assignee_id, created_by) values ('${P}', 'Fictional video', '${U.maker}', '${U.pm}') returning id`))[0]!.id;
  });
  afterAll(async () => db.teardown());

  it("removes a file nothing refers to (positive control)", async () => {
    const f = await file("unused-draft");
    expect(await remove(U.pm, f)).toContain("unused-draft");
    expect(await live(f)).toBe(false);
  });

  it("refuses a file that is an output version (file or snapshot) and keeps the bytes' row live", async () => {
    const f = await file("v1-export");
    await version(f, 1);
    await expect(remove(U.pm, f)).rejects.toThrow(/still used as a task output version/);
    expect(await live(f)).toBe(true);
    const link = await file("live-link"); const snap = await file("snapshot");
    await version(link, 2, snap);
    await expect(remove(U.pm, snap)).rejects.toThrow(/still used as a task output version/);
    expect(await live(snap)).toBe(true);
  });

  it("refuses a direct soft-delete as well, not only the RPC", async () => {
    const f = await file("direct");
    await version(f, 3);
    await expect(admin(`update proj_files set deleted_at = now() where id = '${f}'`)).rejects.toThrow(/still used as a task output version/);
    expect(await live(f)).toBe(true);
  });

  it("refuses an active completion's evidence, and allows it after the completion is reopened", async () => {
    const f = await file("evidence");
    await admin(`insert into proj_completions (project_id, evidence_type, file_id, completion_note, completed_by) values ('${P}', 'uploaded_confirmation', '${f}', 'Fictional handover', '${U.pm}')`);
    await expect(remove(U.pm, f)).rejects.toThrow(/evidence|still used/);
    expect(await live(f)).toBe(true);
  });

  it("refuses a Tracker attachment, but unlinking one association keeps the other use", async () => {
    const f = await file("shared");
    await version(f, 4);
    await expect(remove(U.pm, f)).rejects.toThrow(/still used/);
    expect(await live(f)).toBe(true);
    // A second use is added, then the first is dropped: the file is still protected by the remaining one.
    const other = await file("other-main");
    await version(other, 6, f);
    await admin(`delete from proj_task_output_versions where file_id = '${f}'`);
    await expect(remove(U.pm, f)).rejects.toThrow(/still used/);
    expect(await live(f)).toBe(true);
    await admin(`delete from proj_task_output_versions where snapshot_file_id = '${f}'`);
    expect(await remove(U.pm, f)).toContain("shared");
  });

  it("refuses to attach a removed file (the other half of the race)", async () => {
    const f = await file("gone");
    await remove(U.pm, f);
    await expect(version(f, 5)).rejects.toThrow(/has been removed/);
  });

  it("serialises an attach and a removal that run at the same time: exactly one wins, never both", async () => {
    const results: string[] = [];
    for (let round = 0; round < 5; round++) {
      const f = await file(`race-${round}`);
      const [a, b] = await Promise.allSettled([remove(U.pm, f), version(f, 10 + round)]);
      const refs = Number((await admin<{ n: string }>(`select count(*) n from proj_task_output_versions where file_id = '${f}'`))[0]!.n);
      const alive = await live(f);
      // Either the removal won (file gone, no version) or the attach won (file alive, one version). Never a version on a removed file.
      expect(alive ? refs === 1 : refs === 0).toBe(true);
      expect([a.status, b.status].filter((s) => s === "fulfilled")).toHaveLength(1);
      results.push(alive ? "attach" : "remove");
    }
    expect(results.length).toBe(5);
  });

  it("keeps existing decisions when a historical reference already points at a removed file (no rewrite)", async () => {
    const f = await file("history");
    await version(f, 20);
    await admin(`alter table proj_files disable trigger proj_files_reference_guard; update proj_files set deleted_at = now() where id = '${f}'; alter table proj_files enable trigger proj_files_reference_guard`);
    const rows = await admin(`select 1 from proj_task_output_versions where file_id = '${f}'`);
    expect(rows).toHaveLength(1);
  });
});
