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
    const first = (await as<{ id: { id: string; replayed: boolean } }>("emp", report))[0]!.id;
    const id = first.id;
    expect(first.replayed).toBe(false);
    expect((await as<{ id: { id: string; replayed: boolean } }>("emp", report))[0]!.id).toMatchObject({ id, replayed: true });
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

  // PR152 finding 2: the assigned reviewer answers first, checked again at the moment of each action.
  type Next = Item & { next_names: string[] | null; next_role: string | null; route_note: string | null; reviewer_answer: string | null };
  const one = async (who: string, id: string) => ((await list(who)) as Next[]).find((g) => g.id === id)!;
  const report = async (date: string, mode: string, proj: string | null, facts = "Fictional work", from = "09:00") =>
    (await as<{ r: { id: string; status: string; replayed: boolean } }>("emp", `select hr_attendance_gap_report('${date}', '${from}', '17:00', '${mode}', ${proj ? `'${proj}'` : "null"}, '${facts}') as r`))[0]!.r;
  const shifts = async (date: string) => (await db.seed(`select count(*)::int as n from attendance_sessions where employee_id = '${people.emp!.employee}' and (clock_in_at at time zone 'Asia/Dubai')::date = '${date}'`)).rows[0];

  it("ordinary work that names a project still goes to the line manager, and HR cannot close it first", async () => {
    const { id } = await report("2026-03-09", "office", project);
    expect(await one("emp", id)).toMatchObject({ status: "waiting_reviewer", reviewer_role: "line_manager", next_names: ["boss Person"], next_role: "line_manager" });
    expect(await one("hr", id)).toMatchObject({ can_resolve: false, can_respond: false });
    for (const rec of ["true", "false"]) await expect(as("hr", `select hr_attendance_gap_resolve('${id}', ${rec}, 'Fictional early close')`)).rejects.toThrow(/waiting for boss Person \(Line manager\)/);
    expect((await list("pm")).find((g) => g.id === id)).toBeUndefined();
    await as("boss", `select hr_attendance_gap_respond('${id}', false, 'Fictional: left at three')`);
    expect(await one("hr", id)).toMatchObject({ can_resolve: true, next_names: ["hr Person"], next_role: "hr", reviewer_answer: "Not confirmed: Fictional: left at three" });
    await as("hr", `select hr_attendance_gap_resolve('${id}', true, 'Door log shows five')`);
    expect((await db.seed(`select recorded_by_hr_reason as r from attendance_sessions where employee_id = '${people.emp!.employee}' and (clock_in_at at time zone 'Asia/Dubai')::date = '2026-03-09'`)).rows)
      .toEqual([{ r: "Missing attendance reported by the employee (the reviewer did not confirm it): Door log shows five" }]);
  });

  it("a fallback is stated, and a reviewer who becomes available again is waited for even on an older HR page", async () => {
    await db.seed(`update profiles set is_active = false where id = '${people.boss!.user}'`);
    const { id, status } = await report("2026-03-10", "office", null);
    expect(status).toBe("waiting_hr");
    expect(await one("hr", id)).toMatchObject({ can_resolve: true, next_names: ["hr Person"], next_role: "hr" });
    expect((await one("emp", id)).route_note).toMatch(/No line manager can confirm this/);
    await db.seed(`update profiles set is_active = true where id = '${people.boss!.user}'`);
    await expect(as("hr", `select hr_attendance_gap_resolve('${id}', true, 'Older page')`)).rejects.toThrow(/waiting for boss Person/);
    expect(await shifts("2026-03-10")).toEqual({ n: 0 });
    await db.seed(`update profiles set is_active = false where id = '${people.boss!.user}'`);
    await as("hr", `select hr_attendance_gap_resolve('${id}', true, 'Fictional swipe card')`);
    expect(await shifts("2026-03-10")).toEqual({ n: 1 });
    await db.seed(`update profiles set is_active = true where id = '${people.boss!.user}'`);
  });

  // PR152 finding 4
  it("an identical retry is the same item once; different details are refused and change nothing", async () => {
    const first = await report("2026-03-11", "office", null, "Fictional  cabling");
    expect(await report("2026-03-11", "office", null, " Fictional cabling ")).toMatchObject({ id: first.id, replayed: true });
    for (const [mode, facts, from] of [["office", "Fictional painting", "09:00"], ["wfh", "Fictional cabling", "09:00"], ["office", "Fictional cabling", "08:00"]])
      await expect(report("2026-03-11", mode!, null, facts, from)).rejects.toThrow(/Your new details were not saved/);
    expect((await db.seed(`select count(*)::int as n, min(facts) as f, min(from_time)::text as t from hr_attendance_gaps where work_date = '2026-03-11'`)).rows).toEqual([{ n: 1, f: "Fictional  cabling", t: "09:00:00" }]);
    expect((await db.seed(`select count(*)::int as n from notifications where payload->>'gap_id' = '${first.id}'`)).rows).toEqual([{ n: 1 }]);
    const pair = await Promise.allSettled([report("2026-03-12", "office", null, "Fictional A"), report("2026-03-12", "office", null, "Fictional B")]);
    expect(pair.map((p) => p.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await db.seed(`select count(*)::int as n from hr_attendance_gaps where work_date = '2026-03-12'`)).rows).toEqual([{ n: 1 }]);
    await as("boss", `select hr_attendance_gap_respond('${first.id}', true, null)`);
    await as("hr", `select hr_attendance_gap_resolve('${first.id}', true, 'Manager confirmed')`);
    expect(await report("2026-03-11", "office", null, "Fictional cabling")).toMatchObject({ id: first.id, status: "recorded", replayed: true });
    await expect(report("2026-03-11", "office", null, "Fictional painting")).rejects.toThrow(/it is recorded/);
    expect(await shifts("2026-03-11")).toEqual({ n: 1 });
  });

  it("uses the line manager for ordinary work, and HR when nobody can be named", async () => {
    await as("emp", `select hr_attendance_gap_report('2026-03-04', '09:00', '17:00', 'office', null, 'Fictional office day')`);
    expect((await list("boss"))[0]).toMatchObject({ reviewer_role: "line_manager", can_respond: true });
    await as("other", `select hr_attendance_gap_report('2026-03-04', '09:00', '17:00', 'office', null, 'No manager recorded')`);
    expect((await list("other"))[0]).toMatchObject({ reviewer_role: "hr", status: "waiting_hr", reviewer_name: null });
    await refused("emp", `select hr_attendance_gap_report('2099-01-01', '09:00', '17:00', 'office', null, 'Future')`);
  });

  it("never counts one shift twice when HR also enters it by hand, and keeps a separate shift on the same date", async () => {
    const add = (date: string, from: string, to: string) => as("hr", `select hr_add_missing_attendance('${people.emp!.employee}', '${date}T${from}+04', '${date}T${to}+04', 'office', null, null, 'Fictional: reader offline')`);
    const resolve = async (id: string, record: boolean) => (await as<{ r: string }>("hr", `select hr_attendance_gap_resolve('${id}', ${record}, 'Fictional older page') as r`))[0]!.r;
    const ready = async (date: string) => {
      const { id } = await report(date, "office", null);
      await as("boss", `select hr_attendance_gap_respond('${id}', true, null)`);
      return id;
    };
    const hours = async (date: string) => (await db.seed(`select hours_worked::float as h from attendance_records where employee_id = '${people.emp!.employee}' and work_date = '${date}'`)).rows[0]?.h;

    // HR enters the same shift while the report waits, then finishes the report from an older page
    const first = await ready("2026-03-16");
    await add("2026-03-16", "09:00", "17:00");
    await expect(resolve(first, false)).rejects.toThrow(/already recorded .* cannot be declined/);
    expect(await resolve(first, true)).toBe("already_recorded");
    await expect(resolve(first, true)).rejects.toThrow(/already resolved/);
    expect([(await shifts("2026-03-16")).n, await hours("2026-03-16"), (await one("emp", first)).status]).toEqual([1, 8, "recorded"]);
    // the older manual form sent again after that adds nothing either
    await expect(add("2026-03-16", "09:00", "17:00")).rejects.toThrow(/already recorded and overlaps/);

    // a partly matching entry is neither merged nor duplicated: HR is told to correct it or decline
    const second = await ready("2026-03-17");
    await add("2026-03-17", "09:00", "12:00");
    await expect(resolve(second, true)).rejects.toThrow(/only partly matches/);
    expect([(await shifts("2026-03-17")).n, (await one("hr", second)).status]).toEqual([1, "waiting_hr"]);
    expect(await resolve(second, false)).toBe("declined");

    // a genuine separate shift on the same date stays separate, in either order
    const third = await ready("2026-03-18");
    await add("2026-03-18", "18:00", "20:00");
    expect(await resolve(third, true)).toBe("recorded");
    expect([(await shifts("2026-03-18")).n, await hours("2026-03-18")]).toEqual([2, 10]);
  });
});
