import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round A decision 2: missing attendance goes to the person who led that work on that date, is recorded once by HR, and gives nobody project access.
const db = new RlsTestDatabase();
const company = randomUUID();
const project = randomUUID();
const item = randomUUID();
const people = Object.fromEntries(["emp", "lead", "pm", "boss", "hr", "other"].map((k) => [k, { user: randomUUID(), employee: randomUUID() }])) as Record<string, { user: string; employee: string }>;

beforeAll(async () => {
  await db.setup();
  await db.seed(`insert into companies (id, legal_name, country_code, default_currency) values ('${company}', 'Gap Co', 'AE', 'AED')`);
  for (const [k, p] of Object.entries(people)) {
    await db.seed(`insert into auth.users (id, email) values ('${p.user}', '${k}@gap.test')`);
    await db.seed(`insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_status, user_id)
      values ('${p.employee}', '${company}', 'AE', '${k}', 'Person', '2024-01-01', 'active', '${p.user}')`);
    await db.seed(`insert into profiles (id, email, full_name, is_active) values ('${p.user}', '${k}@gap.test', '${k} Person', true)
      on conflict (id) do update set full_name = excluded.full_name`);
  }
  await db.seed(`update employees set manager_id = '${people.boss!.employee}' where id = '${people.emp!.employee}'`);
  await db.seed(`insert into user_roles (user_id, role, company_id) values ('${people.hr!.user}', 'hr_admin', '${company}')`);
  await db.seed(`insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${project}', '${company}', 'GAP-1', 'Gap project', 'internal', '${people.pm!.user}', '${people.pm!.user}')`);
  await db.seed(`insert into proj_plan_items (id, project_id, plan, title, start_date, end_date, owner_id, created_by) values ('${item}', '${project}', 'site', 'Setup', '2026-03-02', '2026-03-03', '${people.lead!.user}', '${people.pm!.user}')`);
  await db.seed(`insert into proj_site_crew (project_id, plan_item_id, user_id, crew_role) values ('${project}', '${item}', '${people.emp!.user}', 'installation')`);
}, 300_000);
afterAll(async () => { await db.teardown(); });

const as = <T>(who: string, sql: string) => db.asUserCommit(people[who]!.user, async (q) => (await q(sql)).rows as T[]);
const refused = (who: string, sql: string) => expect(as(who, sql)).rejects.toThrow();
type Item = { id: string; status: string; reviewer_name: string | null; reviewer_role: string; can_respond: boolean; can_resolve: boolean };
const list = (who: string) => as<Item>(who, "select * from hr_attendance_gap_list()");

describe("missing attendance", () => {
  it("goes to the site lead, then HR records it once, overnight included", async () => {
    const report = `select hr_attendance_gap_report('2026-03-02', '20:00', '02:00', 'site_work', '${project}', 'Fictional night setup') as id`;
    const [{ id }] = await as<{ id: string }>("emp", report) as [{ id: string }];
    expect((await as<{ id: string }>("emp", report))[0]!.id).toBe(id);
    expect((await list("lead"))[0]).toMatchObject({ reviewer_name: "lead Person", reviewer_role: "site_lead", can_respond: true, can_resolve: false });
    expect(await list("other")).toEqual([]);
    await refused("other", `select hr_attendance_gap_respond('${id}', true, null)`);
    await refused("emp", `select hr_attendance_gap_resolve('${id}', true, 'self')`);
    await as("lead", `select hr_attendance_gap_respond('${id}', true, null)`);
    expect((await as<{ n: number }>("lead", "select count(*)::int as n from proj_projects"))[0]!.n).toBe(0);
    expect((await as("hr", `select count(*)::int as n from attendance_sessions where employee_id = '${people.emp!.employee}'`))[0]).toEqual({ n: 0 });
    await as("hr", `select hr_attendance_gap_resolve('${id}', true, 'Lead confirmed')`);
    await refused("hr", `select hr_attendance_gap_resolve('${id}', true, 'again')`);
    const sessions = await as<{ hours: number }>("hr", `select extract(epoch from clock_out_at - clock_in_at)::int / 3600 as hours from attendance_sessions where employee_id = '${people.emp!.employee}'`);
    expect(sessions).toEqual([{ hours: 6 }]);
  });

  it("uses the line manager for ordinary work, and HR when nobody can be named", async () => {
    await as("emp", `select hr_attendance_gap_report('2026-03-04', '09:00', '17:00', 'office', null, 'Fictional office day')`);
    expect((await list("boss"))[0]).toMatchObject({ reviewer_role: "line_manager", can_respond: true });
    await as("other", `select hr_attendance_gap_report('2026-03-04', '09:00', '17:00', 'office', null, 'No manager recorded')`);
    expect((await list("other"))[0]).toMatchObject({ reviewer_role: "hr", status: "waiting_hr", reviewer_name: null });
    await refused("emp", `select hr_attendance_gap_report('2099-01-01', '09:00', '17:00', 'office', null, 'Future')`);
  });
});
