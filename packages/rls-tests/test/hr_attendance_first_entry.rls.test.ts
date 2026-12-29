import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";

// Round A decisions 2 to 4: a FIRST manual entry is judged by what it could take away, with the hold ON throughout. 2026-03-02 is a Monday; the 7th and 8th are the weekend.
const db = new RlsTestDatabase();
const company = randomUUID();
const project = randomUUID();
const people = Object.fromEntries(["emp", "hr", "boss", "fin", "cto", "founder", "pm", "lead"].map((k) => [k, { user: randomUUID(), employee: randomUUID() }])) as Record<string, { user: string; employee: string }>;
const emp = people.emp!.employee;

beforeAll(async () => {
  await db.setup();
  await db.seed(`insert into companies (id, legal_name, country_code, default_currency) values ('${company}', 'First Entry Co', 'AE', 'AED')`);
  for (const [k, p] of Object.entries(people)) {
    await db.seed(`insert into auth.users (id, email) values ('${p.user}', '${k}@first.test')`);
    await db.seed(`insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_status, user_id)
      values ('${p.employee}', '${company}', 'AE', '${k}', 'Person', '2024-01-01', 'active', '${p.user}')`);
    await db.seed(`insert into profiles (id, email, full_name, is_active) values ('${p.user}', '${k}@first.test', '${k} Person', true) on conflict (id) do update set full_name = excluded.full_name`);
  }
  await db.seed(`update employees set manager_id = '${people.boss!.employee}' where id = '${emp}'`);
  await db.seed(`insert into user_roles (user_id, role, company_id) values ('${people.hr!.user}', 'hr_admin', '${company}'), ('${people.fin!.user}', 'finance', '${company}')`);
  await db.seed(`insert into user_roles (user_id, role) values ('${people.cto!.user}', 'cto'), ('${people.founder!.user}', 'ceo')`);
  await db.seed(`insert into public_holidays (country_code, holiday_date, name) values ('AE', '2026-04-20', 'Fictional holiday') on conflict do nothing`);
  await confirmFixtureCalendar(db, "AE", 2026);
  const item = randomUUID();
  await db.seed(`insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${project}', '${company}', 'FE-1', 'Fictional site', 'internal', '${people.pm!.user}', '${people.pm!.user}')`);
  await db.seed(`insert into proj_plan_items (id, project_id, plan, title, start_date, end_date, owner_id, created_by) values ('${item}', '${project}', 'site', 'Setup', '2026-03-14', '2026-03-14', '${people.lead!.user}', '${people.pm!.user}')`);
  await db.seed(`insert into proj_site_crew (project_id, plan_item_id, user_id, crew_role) values ('${project}', '${item}', '${people.emp!.user}', 'installation')`);
}, 300_000);
afterAll(async () => { await db.teardown(); });
// no case may leave the rule off for the next one
afterEach(async () => { expect((await read(`select hr_integrity_enabled('correction_employee_review') as on`))[0]).toEqual({ on: true }); });

type Row = Record<string, any>;
const as = <T = Row>(who: string, sql: string) => db.asUserCommit(people[who]!.user, async (q) => (await q(sql)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const refused = (who: string, sql: string, why?: RegExp) => expect(as(who, sql)).rejects.toThrow(why);
const entry = async (date: string) => (await read(`select id, status, hours_worked::float8 as hours from attendance_records where employee_id = '${emp}' and work_date = '${date}'`))[0];
const row = (status: string, hours: number | "", reason: string) => `'[{"employee_id":"${emp}","status":"${status}","work_mode":"office","hours_worked":"${hours}","reason":"${reason}"}]'`;
const save = (date: string, status: string, hours: number | "" = "", reason = "Fictional register reason") => `select * from hr_record_attendance_register_reviewed('${date}', ${row(status, hours, reason)})`;
const notices = async (who: string, date: string) =>
  ((await as<{ l: Row[] }>(who, "select hr_correction_notices_list() as l"))[0]!.l).filter((n) => n.kind === "attendance" && n.effect.includes(date));
const change = async (date: string) => (await read(`select id, kind, status from hr_attendance_changes where employee_id = '${emp}' and work_date = '${date}' order by created_at desc`))[0]!;
/** What the statement, the summary, the balances, Recovery and payroll say about the person right now. */
const downstream = async (date: string) => {
  const report = async (key: string) => (await as<{ v: Row }>("founder", `select rpt_report('${key}', '${date}', '${date}', '{"employee":"${emp}"}'::jsonb, 'screen', 200, 0) as v`))[0]!.v.rows as Row[];
  return {
    statement: (await report("attendance")).map((r) => [r.date, r.hours ?? null, r.exceptions ?? ""]),
    exceptions: Number((await report("summary")).find((r) => r.section === "Attendance")?.value ?? 0),
    ...(await read(`select (select coalesce(sum(amount_days), 0)::float8 from leave_ledger where employee_id = '${emp}') as annual,
      (select coalesce(sum(days), 0)::float8 from comp_day_ledger where employee_id = '${emp}') as recovery,
      (select count(*)::int from recovery_credit_requests where employee_id = '${emp}') as recovery_requests,
      (select count(*)::int from payroll_export_lines where employee_id = '${emp}') as payroll_lines`))[0]!,
  };
};
const confirmAndApply = async (date: string) => {
  const n = (await notices("emp", date)).find((x) => !x.effective)!;
  await as("emp", `select hr_correction_respond('${n.id}', ${n.revision}, 'confirm')`);
  await as("hr", `select hr_attendance_change_apply(${await ref((await change(date)).id)})`);
};

/** The revision on screen travels with Apply and Withdraw: the latest notice of this proposal. */
const ref = async (changeId: string) => {
  const [n] = await read(`select id, revision from hr_correction_notices where subject_id = '${changeId}' order by revision desc limit 1`);
  return `'${changeId}', '${n!.id}', ${n!.revision}`;
};
describe("first entries", () => {
  it("an absence on a scheduled day with no approved leave is held: no entry exists and nothing downstream moves until confirmed, then HR records it once", async () => {
    const before = await downstream("2026-03-02");
    await refused("hr", save("2026-03-02", "absent", "", ""), /Give the reason/);
    expect((await as("hr", save("2026-03-02", "absent")))[0]).toMatchObject({ held: true });
    expect((await as("hr", save("2026-03-02", "absent")))[0]).toMatchObject({ held: true });
    expect(await entry("2026-03-02")).toBeUndefined();
    expect(await downstream("2026-03-02")).toEqual(before);
    const items = await notices("emp", "2026-03-02");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ adverse: true, effective: false, can_respond: true, changed_by: "hr Person", old: { status: "no record" } });
    expect(items[0]!.effect).toContain("scheduled working day with no approved leave");
    expect(await change("2026-03-02")).toMatchObject({ kind: "first", status: "waiting" });
    await confirmAndApply("2026-03-02");
    expect(await entry("2026-03-02")).toMatchObject({ status: "absent" });
    const after = await downstream("2026-03-02");
    expect(after.statement).toHaveLength(1);
    expect({ ...after, statement: [] }).toEqual({ ...before, statement: [] });
  });

  it("an unrecorded site day is held even at the weekend; the assigned site lead supplies facts and decides nothing", async () => {
    expect((await as("hr", save("2026-03-14", "absent")))[0]).toMatchObject({ held: true });
    expect(await entry("2026-03-14")).toBeUndefined();
    const n = (await notices("emp", "2026-03-14"))[0]!;
    expect(n.effect).toContain("assigned to site work");
    expect(await notices("lead", "2026-03-14")).toHaveLength(0);
    await as("emp", `select hr_correction_respond('${n.id}', ${n.revision}, 'concern', 'I was on the site all day')`);
    expect((await notices("lead", "2026-03-14"))[0]).toMatchObject({ status: "disputed", can_add_facts: true, can_resolve: false, can_apply: false });
    expect(await notices("pm", "2026-03-14")).toHaveLength(0);
    await as("lead", `select hr_correction_add_facts('${n.id}', ${n.revision}, 'They were on the crew until six')`);
    await refused("lead", `select hr_attendance_change_apply(${await ref((await change("2026-03-14")).id)})`);
    await refused("hr", `select hr_attendance_change_apply(${await ref((await change("2026-03-14")).id)})`, /not confirmed/);
    expect(await entry("2026-03-14")).toBeUndefined();
  });

  it("an absence that takes nothing away posts at once, only with a reason, with a private notice; rest day and no record stay distinct", async () => {
    await refused("hr", save("2026-03-08", "absent", "", ""), /Give the reason/);
    expect(await entry("2026-03-08")).toBeUndefined();
    expect((await as("hr", save("2026-03-08", "absent", "", "Weekend roster check")))[0]).toMatchObject({ held: false });
    expect(await entry("2026-03-08")).toMatchObject({ status: "absent" });
    expect((await notices("emp", "2026-03-08"))[0]).toMatchObject({ adverse: false, effective: true, reason: "Weekend roster check" });
    expect(await notices("boss", "2026-03-08")).toHaveLength(0);
    // approved full-day leave on a working day is the other evidenced case
    await db.seed(`set session_replication_role = replica; insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, reason) values ('${emp}', 'annual', '2026-03-09', '2026-03-09', 1, 'approved', 'Fictional'); set session_replication_role = origin;`);
    expect((await as("hr", save("2026-03-09", "absent", "", "Away on leave")))[0]).toMatchObject({ held: false });
    // a half day of leave does not cover an absence, and a partial or leave entry with nothing behind it is held
    await db.seed(`set session_replication_role = replica; insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, reason, half_day_start) values ('${emp}', 'annual', '2026-03-10', '2026-03-10', 0.5, 'approved', 'Fictional', true); set session_replication_role = origin;`);
    expect((await as("hr", save("2026-03-10", "absent")))[0]).toMatchObject({ held: true });
    expect((await as("hr", save("2026-03-11", "partial_day", 4)))[0]).toMatchObject({ held: true });
    expect((await as("hr", save("2026-03-12", "leave")))[0]).toMatchObject({ held: true });
    expect((await as("hr", save("2026-03-13", "present", 0)))[0]).toMatchObject({ held: true });
    // a public holiday, then a year whose calendar is not confirmed
    expect((await as("hr", save("2026-04-20", "absent", "", "Holiday roster check")))[0]).toMatchObject({ held: false });
    expect((await as("hr", save("2027-03-06", "absent")))[0]).toMatchObject({ held: true });
    expect((await notices("emp", "2027-03-06"))[0]!.effect).toContain("calendar for this date is not confirmed");
    // routine present and site work post as before, with no reason
    expect((await as("hr", save("2026-03-16", "present", 8, "")))[0]).toMatchObject({ held: false });
  });

  it("the older register calls and a direct write cannot create an adverse first entry", async () => {
    await refused("hr", `select * from record_attendance_register('2026-03-17', ${row("absent", "", "Fictional")})`, /could cost pay/);
    await refused("hr", `select * from record_attendance_and_recovery('2026-03-17', ${row("absent", "", "Fictional")})`, /could cost pay/);
    await refused("hr", `insert into attendance_records (employee_id, work_date, status, source) values ('${emp}', '2026-03-17', 'absent', 'manual')`, /could cost pay|row-level security|permission/);
    expect(await entry("2026-03-17")).toBeUndefined();
    // a blank "not recorded" row is not a way round it
    await as("hr", save("2026-03-18", "not_recorded", "", ""));
    expect((await as("hr", save("2026-03-18", "absent")))[0]).toMatchObject({ held: true });
    await refused("hr", `select * from record_attendance_register('2026-03-18', ${row("absent", "", "Fictional")})`, /could cost pay/);
    expect(await entry("2026-03-18")).toMatchObject({ status: "not_recorded" });
  });
});

// The six earlier failures ran with the hold switched off in their own files. The same situations with it ON (register cases here; the report and
// successive-correction ones in their own files).
describe("register corrections with Recovery behind them, hold on", () => {
  const rest = "2026-03-21";
  const approve = async (recordId: string) => {
    for (let i = 0; i < 4; i += 1) {
      const p = (await read(`select a.id, a.approver_id, r.id as request from approvals a join recovery_credit_requests r on r.id = a.entity_id
        where a.entity_type = 'recovery_credit' and a.decision = 'pending' and r.attendance_record_id = '${recordId}' order by a.step_order limit 1`))[0];
      if (!p) return;
      const who = Object.keys(people).find((k) => people[k]!.user === p.approver_id);
      if (who) await as(who, `select decide_leave_approval('${p.id}', 'approved', 'ok')`);
      else await as("hr", `select decide_recovery_credit_request('${p.request}', 'approved', 'checked', 'ok')`);
    }
  };
  const credit = async () => (await read(`select coalesce(sum(days), 0)::float8 as b from comp_day_ledger where employee_id = '${emp}'`))[0]!.b;

  it("an earned credit stays while a correction away from present is held, and reverses only when it is applied", async () => {
    await as("hr", save(rest, "present", 8, ""));
    const record = (await entry(rest))!;
    await approve(record.id);
    expect(await credit()).toBe(1);
    expect((await as("hr", save(rest, "absent")))[0]).toMatchObject({ held: true });
    expect([await credit(), (await entry(rest))!.status]).toEqual([1, "present"]);
    await confirmAndApply(rest);
    expect([await credit(), (await entry(rest))!.status]).toEqual([0, "absent"]);
  });

  it("removing an entry is held and removed only when applied; an entry with a credit request on file is refused and keeps it", async () => {
    await as("hr", save("2026-03-23", "present", 8, ""));
    const plain = (await entry("2026-03-23"))!;
    expect((await as("hr", `select hr_remove_attendance_reviewed('${plain.id}', 'Fictional duplicate') as r`))[0]).toEqual({ r: "held" });
    expect(await entry("2026-03-23")).toBeTruthy();
    const n = (await notices("emp", "2026-03-23")).find((x) => !x.effective)!;
    await as("emp", `select hr_correction_respond('${n.id}', ${n.revision}, 'confirm')`);
    await as("hr", `select hr_attendance_change_apply(${await ref((await change("2026-03-23")).id)})`);
    expect(await entry("2026-03-23")).toBeUndefined();

    await as("hr", save("2026-03-28", "present", 8, ""));
    const pending = (await entry("2026-03-28"))!;
    await refused("hr", `select hr_remove_attendance_reviewed('${pending.id}', 'Fictional duplicate')`, /recovery credit request on file/);
    expect(await entry("2026-03-28")).toBeTruthy();
    expect((await read(`select status from recovery_credit_requests where attendance_record_id = '${pending.id}'`))[0]).toEqual({ status: "submitted" });
    expect((await read(`select count(*)::int as n from hr_attendance_changes where target_id = '${pending.id}'`))[0]).toEqual({ n: 0 });
  });
});
