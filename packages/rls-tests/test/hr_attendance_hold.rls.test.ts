import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round A decision 3: a manual attendance change that could lose pay or days stays proposed until the employee confirms that revision or a reviewer clears it.
const db = new RlsTestDatabase();
const company = randomUUID();
const people = Object.fromEntries(["emp", "hr", "boss", "fin", "cto", "other"].map((k) => [k, { user: randomUUID(), employee: randomUUID() }])) as Record<string, { user: string; employee: string }>;
const emp = people.emp!.employee;

beforeAll(async () => {
  await db.setup();
  await db.seed(`insert into companies (id, legal_name, country_code, default_currency) values ('${company}', 'Hold Co', 'AE', 'AED')`);
  for (const [k, p] of Object.entries(people)) {
    await db.seed(`insert into auth.users (id, email) values ('${p.user}', '${k}@hold.test')`);
    await db.seed(`insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_status, user_id)
      values ('${p.employee}', '${company}', 'AE', '${k}', 'Person', '2024-01-01', 'active', '${p.user}')`);
    await db.seed(`insert into profiles (id, email, full_name, is_active) values ('${p.user}', '${k}@hold.test', '${k} Person', true) on conflict (id) do update set full_name = excluded.full_name`);
  }
  await db.seed(`update employees set manager_id = '${people.boss!.employee}' where id = '${emp}'`);
  await db.seed(`insert into user_roles (user_id, role, company_id) values ('${people.hr!.user}', 'hr_admin', '${company}'), ('${people.fin!.user}', 'finance', '${company}')`);
  await db.seed(`insert into user_roles (user_id, role) values ('${people.cto!.user}', 'cto')`);
}, 300_000);
afterAll(async () => { await db.teardown(); });

type Row = Record<string, any>;
const as = <T = Row>(who: string, sql: string) => db.asUserCommit(people[who]!.user, async (q) => (await q(sql)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const refused = (who: string, sql: string, why?: RegExp) => expect(as(who, sql)).rejects.toThrow(why);
const entry = async (date: string) => (await read(`select id, status, hours_worked::float8 as hours from attendance_records where employee_id = '${emp}' and work_date = '${date}'`))[0];
const save = (date: string, status: string, hours: number | "", reason = "Fictional register reason") =>
  `select * from hr_record_attendance_register_reviewed('${date}', '[{"employee_id":"${emp}","status":"${status}","work_mode":"office","hours_worked":"${hours}","reason":"${reason}"}]')`;
const notice = async (who: string, date: string) =>
  ((await as<{ l: Row[] }>(who, "select hr_correction_notices_list() as l"))[0]!.l).filter((n) => n.kind === "attendance" && n.effect.includes(date));
const change = async (date: string) => (await read(`select id, status, payload from hr_attendance_changes where employee_id = '${emp}' and work_date = '${date}' order by created_at desc`))[0]!;

describe("attendance changes", () => {
  it("supported first entries and beneficial changes apply at once; a reduction stays proposed until the employee confirms, then HR applies it once", async () => {
    expect((await as("hr", save("2026-03-02", "present", 4)))[0]).toMatchObject({ held: false });
    expect((await as("hr", save("2026-03-02", "present", 8)))[0]).toMatchObject({ held: false });
    expect((await notice("emp", "2026-03-02"))[0]).toMatchObject({ adverse: false, effective: true });
    expect((await as("hr", save("2026-03-02", "absent", "")))[0]).toMatchObject({ held: true });
    expect((await as("hr", save("2026-03-02", "absent", "")))[0]).toMatchObject({ held: true });
    expect(await entry("2026-03-02")).toMatchObject({ status: "present", hours: 8 });
    const items = (await notice("emp", "2026-03-02")).filter((n) => !n.effective);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ adverse: true, can_respond: true, changed_by: "hr Person" });
    const c = await change("2026-03-02");
    await refused("hr", `select hr_attendance_change_apply('${c.id}')`, /not confirmed/);
    await as("emp", `select hr_correction_respond('${items[0]!.id}', ${items[0]!.revision}, 'confirm')`);
    expect(await entry("2026-03-02")).toMatchObject({ status: "present" });
    await refused("emp", `select hr_attendance_change_apply('${c.id}')`);
    await as("hr", `select hr_attendance_change_apply('${c.id}')`);
    await as("hr", `select hr_attendance_change_apply('${c.id}')`);
    expect(await entry("2026-03-02")).toMatchObject({ status: "absent" });
    expect((await read(`select count(*)::int as n from hr_correction_events v join hr_correction_notices n on n.id = v.notice_id where n.subject_id = '${c.id}' and v.event = 'applied'`))[0]).toEqual({ n: 1 });
  });

  it("every other route is refused at the table: old register call, direct write, delete and the older engine function", async () => {
    await as("hr", save("2026-03-03", "present", 8));
    const e = await entry("2026-03-03");
    const row = `'[{"employee_id":"${emp}","status":"absent","work_mode":"office","hours_worked":"","reason":"Fictional"}]'`;
    await refused("hr", `select * from record_attendance_register('2026-03-03', ${row})`, /could cost pay/);
    await refused("hr", `select * from record_attendance_and_recovery('2026-03-03', ${row})`, /could cost pay|Give the reason/);
    await refused("hr", `update attendance_records set hours_worked = 1 where id = '${e!.id}'`, /could cost pay|Give the reason/);
    await refused("hr", `delete from attendance_records where id = '${e!.id}'`, /could cost pay/);
    await refused("hr", `select delete_attendance_record('${e!.id}')`, /could cost pay/);
    expect(await entry("2026-03-03")).toMatchObject({ status: "present", hours: 8 });
    expect((await as("hr", `select hr_remove_attendance_reviewed('${e!.id}', 'Fictional duplicate') as r`))[0]).toEqual({ r: "held" });
    expect(await entry("2026-03-03")).toBeTruthy();
  });

  it("a dispute goes to review at once, a new revision needs a new answer, and an upheld concern leaves the record alone", async () => {
    await as("hr", save("2026-03-04", "present", 8));
    await as("hr", save("2026-03-04", "partial_day", 4));
    const first = (await notice("emp", "2026-03-04")).find((n) => !n.effective)!;
    await as("hr", save("2026-03-04", "partial_day", 6));
    const c = await change("2026-03-04");
    await refused("emp", `select hr_correction_respond('${first.id}', ${first.revision}, 'confirm')`, /changed/);
    const second = (await notice("emp", "2026-03-04")).find((n) => !n.effective)!;
    expect(second.revision).toBe(first.revision + 1);
    await as("emp", `select hr_correction_respond('${second.id}', ${second.revision}, 'concern', 'I stayed the whole day')`);
    expect((await notice("boss", "2026-03-04"))[0]).toMatchObject({ status: "disputed", can_add_facts: true, can_resolve: false, can_apply: false });
    await as("boss", `select hr_correction_add_facts('${second.id}', ${second.revision}, 'Saw them leave at five')`);
    await refused("hr", `select hr_attendance_change_apply('${c.id}')`);
    await refused("hr", `select hr_correction_resolve('${second.id}', ${second.revision}, 'clear', 'I prepared it')`);
    await as("hr", `select hr_correction_resolve('${second.id}', ${second.revision}, 'refer', 'Needs an independent decision')`);
    await as("cto", `select hr_correction_resolve('${second.id}', ${second.revision}, 'uphold', 'Door log supports the employee')`);
    expect(await change("2026-03-04")).toMatchObject({ status: "declined" });
    expect(await entry("2026-03-04")).toMatchObject({ status: "present", hours: 8 });
  });

  it("an offline written answer is recorded with its evidence, and a record changed meanwhile is not overwritten", async () => {
    await as("hr", save("2026-03-05", "present", 8));
    await as("hr", save("2026-03-05", "partial_day", 5));
    const n = (await notice("emp", "2026-03-05")).find((x) => !x.effective)!;
    await refused("hr", `select hr_correction_respond('${n.id}', ${n.revision}, 'confirm', null, null, 'Signed form in file')`);
    await db.seed(`update profiles set is_active = false where id = '${people.emp!.user}'`);
    await refused("hr", `select hr_correction_respond('${n.id}', ${n.revision}, 'confirm')`, /written answer is kept/);
    await as("hr", `select hr_correction_respond('${n.id}', ${n.revision}, 'confirm', null, null, 'Signed form in file')`);
    await db.seed(`update profiles set is_active = true where id = '${people.emp!.user}'`);
    await db.seed(`update attendance_records set hours_worked = 9 where employee_id = '${emp}' and work_date = '2026-03-05'`);
    await refused("hr", `select hr_attendance_change_apply('${(await change("2026-03-05")).id}')`, /changed after this was proposed/);
    expect(await entry("2026-03-05")).toMatchObject({ hours: 9 });
  });

  it("one HR Admin can act on new evidence: a repeated reply or withdrawal changes nothing, and a new proposal needs its own answer", async () => {
    await as("hr", save("2026-03-09", "present", 8));
    await as("hr", save("2026-03-09", "partial_day", 4));
    const n = (await notice("emp", "2026-03-09")).find((x) => !x.effective)!;
    await as("emp", `select hr_correction_respond('${n.id}', ${n.revision}, 'concern', 'Fictional: full day')`);
    expect((await as("emp", `select hr_correction_respond('${n.id}', ${n.revision}, 'concern', 'sent again after a lost reply') as r`))[0]!.r).toMatchObject({ replayed: true });
    await refused("emp", `select hr_correction_respond('${n.id}', ${n.revision}, 'confirm')`, /already been answered/);
    expect((await read(`select count(*)::int as n from hr_correction_events where notice_id = '${n.id}' and event = 'answer_disputed'`))[0]).toEqual({ n: 1 });
    await as("hr", `select hr_correction_resolve('${n.id}', ${n.revision}, 'refer', 'Fictional: disputed, needs a decision')`);
    await as("cto", `select hr_correction_resolve('${n.id}', ${n.revision}, 'clear', 'Fictional: rota shows a half day')`);
    await refused("cto", `select hr_correction_resolve('${n.id}', ${n.revision}, 'clear', 'sent again')`);
    // New evidence reaches the only HR Admin before anything is applied: withdraw, then nothing can be applied from the old answer.
    const c = await change("2026-03-09");
    expect((await notice("hr", "2026-03-09")).find((x) => x.id === n.id)).toMatchObject({ can_withdraw: true });
    await as("hr", `select hr_attendance_change_withdraw('${c.id}')`);
    await refused("hr", `select hr_attendance_change_withdraw('${c.id}')`, /no longer open/);
    await refused("hr", `select hr_attendance_change_apply('${c.id}')`);
    expect(await entry("2026-03-09")).toMatchObject({ status: "present", hours: 8 });
    await as("hr", save("2026-03-09", "partial_day", 6, "Fictional: door log, new evidence"));
    const again = (await notice("emp", "2026-03-09")).filter((x) => !x.effective);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ status: "awaiting_employee", can_respond: true });
  });

  it("switching the rule off stops new holds but never applies a held one", async () => {
    await as("hr", save("2026-03-06", "present", 8));
    await as("hr", save("2026-03-06", "absent", ""));
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('correction_employee_review', false, 'test') on conflict (key) do update set enabled = false`);
    expect(await entry("2026-03-06")).toMatchObject({ status: "present" });
    await refused("hr", `select hr_attendance_change_apply('${(await change("2026-03-06")).id}')`, /not confirmed/);
    await db.seed(`update hr_integrity_switches set enabled = true where key = 'correction_employee_review'`);
  });
});
