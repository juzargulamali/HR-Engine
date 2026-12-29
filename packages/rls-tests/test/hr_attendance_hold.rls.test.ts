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

/** The revision on screen travels with Apply and Withdraw: the latest notice of this proposal. */
const ref = async (changeId: string) => {
  const [n] = await read(`select id, revision from hr_correction_notices where subject_id = '${changeId}' order by revision desc limit 1`);
  return `'${changeId}', '${n!.id}', ${n!.revision}`;
};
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
    await refused("hr", `select hr_attendance_change_apply(${await ref(c.id)})`, /not confirmed/);
    await as("emp", `select hr_correction_respond('${items[0]!.id}', ${items[0]!.revision}, 'confirm')`);
    expect(await entry("2026-03-02")).toMatchObject({ status: "present" });
    await refused("emp", `select hr_attendance_change_apply(${await ref(c.id)})`);
    await as("hr", `select hr_attendance_change_apply(${await ref(c.id)})`);
    await as("hr", `select hr_attendance_change_apply(${await ref(c.id)})`);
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
    await refused("hr", `select hr_attendance_change_apply(${await ref(c.id)})`);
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
    await refused("hr", `select hr_attendance_change_apply(${await ref((await change("2026-03-05")).id)})`, /changed after this was proposed/);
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
    await as("hr", `select hr_attendance_change_withdraw(${await ref(c.id)})`);
    expect((await as("hr", `select hr_attendance_change_withdraw(${await ref(c.id)}) as r`))[0]).toEqual({ r: "withdrawn" });
    await refused("hr", `select hr_attendance_change_apply(${await ref(c.id)})`);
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
    await refused("hr", `select hr_attendance_change_apply(${await ref((await change("2026-03-06")).id)})`, /not confirmed/);
    await db.seed(`update hr_integrity_switches set enabled = true where key = 'correction_employee_review'`);
  });
});

// PR152 findings 1 and 3: the comparison belongs to the revision on screen, and Apply/Withdraw name that revision.
describe("the revision on screen", () => {
  const list = async (who: string, date: string) => (await notice(who, date)).filter((n) => !n.effective);
  const open = async (date: string) => (await read(`select id, status from hr_attendance_changes where employee_id = '${emp}' and work_date = '${date}' and status = 'waiting'`))[0]!;

  it("stale Apply and Withdraw leave a newer, even confirmed, revision untouched; a changed reason asks again; true retries are harmless", async () => {
    await as("hr", save("2026-03-10", "present", 8));
    await as("hr", save("2026-03-10", "partial_day", 4, "Fictional first reason"));
    const c = await open("2026-03-10");
    const one = await ref(c.id);
    const first = (await list("emp", "2026-03-10"))[0]!;
    await as("emp", `select hr_correction_respond('${first.id}', ${first.revision}, 'confirm')`);
    // the same figures with a different reason are a new revision: the old consent does not carry over
    await as("hr", save("2026-03-10", "partial_day", 4, "Fictional second reason"));
    const second = (await list("emp", "2026-03-10")).find((n) => !n.superseded)!;
    expect(second).toMatchObject({ revision: first.revision + 1, status: "awaiting_employee", can_respond: true, reason: "Fictional second reason" });
    expect((await list("hr", "2026-03-10")).filter((n) => n.can_apply || n.can_withdraw).map((n) => n.id)).toEqual([second.id]);
    for (const verb of ["apply", "withdraw"]) await refused("hr", `select hr_attendance_change_${verb}(${one})`, /changed after you opened it/);
    await as("emp", `select hr_correction_respond('${second.id}', ${second.revision}, 'confirm')`);
    for (const verb of ["apply", "withdraw"]) await refused("hr", `select hr_attendance_change_${verb}(${one})`, /changed after you opened it/);
    await refused("hr", `select hr_attendance_change_apply('${c.id}', null, null)`, /changed after you opened it/);
    await refused("hr", `select hr_attendance_change_apply('${c.id}')`, /does not exist/);
    await refused("hr", `select hr_attendance_change_withdraw('${c.id}')`, /does not exist/);
    expect([await entry("2026-03-10"), (await open("2026-03-10")).status]).toEqual([expect.objectContaining({ status: "present", hours: 8 }), "waiting"]);
    const two = await ref(c.id);
    expect((await as("hr", `select hr_attendance_change_apply(${two}) as r`))[0]).toEqual({ r: "applied" });
    expect((await as("hr", `select hr_attendance_change_apply(${two}) as r`))[0]).toEqual({ r: "applied" });
    expect(await entry("2026-03-10")).toMatchObject({ status: "partial_day", hours: 4 });
    expect((await read(`select count(*)::int as n from hr_correction_events v join hr_correction_notices n on n.id = v.notice_id where n.subject_id = '${c.id}' and v.event = 'applied'`))[0]).toEqual({ n: 1 });
    // one private notice per revision
    expect((await read(`select count(*)::int as n from notifications x join hr_correction_notices n on x.payload->>'notice_id' = n.id::text where n.subject_id = '${c.id}' and x.type = 'correction_notice' and x.user_id = '${people.emp!.user}'`))[0]).toEqual({ n: 2 });
  });

  it("a removal with only its reason changed is a new revision, and an exact repeat is not", async () => {
    await as("hr", save("2026-03-11", "present", 8));
    const e = await entry("2026-03-11");
    for (const why of ["Fictional duplicate", "Fictional duplicate", "Fictional wrong person"]) await as("hr", `select hr_remove_attendance_reviewed('${e!.id}', '${why}')`);
    const all = (await as<{ l: Row[] }>("emp", "select hr_correction_notices_list() as l"))[0]!.l.filter((n) => !n.effective && n.work_date === "2026-03-11");
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ revision: 2, change_kind: "delete", reason: "Fictional wrong person", old: { status: "present", hours: 8, work_mode: "office" }, new: { removed: true }, time_zone: "Asia/Dubai" });
  });

  it("an intern's held overnight correction carries both sides with dates, and pending changes nothing", async () => {
    const intern = { user: randomUUID(), employee: randomUUID() };
    people.intern = intern;
    await db.seed(`insert into auth.users (id, email) values ('${intern.user}', 'intern@hold.test')`);
    await db.seed(`insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_status, employment_type, user_id, manager_id)
      values ('${intern.employee}', '${company}', 'AE', 'intern', 'Person', '2026-01-05', 'active', 'intern', '${intern.user}', '${people.boss!.employee}')`);
    await db.seed(`insert into profiles (id, email, full_name, is_active) values ('${intern.user}', 'intern@hold.test', 'intern Person', true) on conflict (id) do update set full_name = excluded.full_name`);
    // the current Recovery calculation, so the session can be corrected (inserted the way only the activation function otherwise may)
    await db.seed(`begin; select set_config('app.recovery_policy_activation', 'on', true);
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, created_by, payload) values ('AE', 'overtime_rules', 3, '2026-01-01', 'active', '${people.hr!.user}',
        jsonb_build_object('model', 'recovery_windows', 'rules', jsonb_build_object('window_hours', 24, 'rest_gap_hours', 8, 'alert_work_hours', 20, 'normal_day_required_hours', 9,
          'normal_day', jsonb_build_object('zero_max_hours', 13, 'half_max_hours', 17), 'rest_day', jsonb_build_object('zero_below_hours', 2, 'half_max_hours', 6), 'max_days_per_window', 1, 'expiry_days', 180)));
      commit;`);
    const [{ s }] = await as<{ s: string }>("hr", `select hr_add_missing_attendance('${intern.employee}', '2026-03-02 18:00+04', '2026-03-03 02:00+04', 'office', null, null, 'Fictional late shift') as s`) as [{ s: string }];
    // one addition, one notice, carrying HR's reason and no invented earlier value
    expect(await read(`select reason, old_values as old, effect from hr_correction_notices where employee_id = '${intern.employee}'`)).toEqual([{ reason: "Fictional late shift", old: {}, effect: "Attendance was added for you by hand. It is in effect." }]);
    const before = await read(`select clock_in_at, clock_out_at from attendance_sessions where id = '${s}'`);
    const ledger = async () => (await read(`select coalesce(sum(days), 0)::float8 as d, count(*)::int as n from comp_day_ledger where employee_id = '${intern.employee}'`))[0];
    const days = await ledger();
    expect((await as("hr", `select hr_correct_attendance_reviewed('${s}', '2026-03-02 20:00+04', '2026-03-03 01:00+04', 'Fictional door log') as r`))[0]).toEqual({ r: "held" });
    const mine = (await as<{ l: Row[] }>("intern", "select hr_correction_notices_list() as l"))[0]!.l.find((n) => !n.effective)!;
    expect(mine).toMatchObject({ mine: true, can_respond: true, change_kind: "session", work_date: "2026-03-02", time_zone: "Asia/Dubai", changed_by: "hr Person", reason: "Fictional door log" });
    expect([Date.parse(mine.old.clock_in), Date.parse(mine.old.clock_out), Date.parse(mine.new.clock_in), Date.parse(mine.new.clock_out)])
      .toEqual(["2026-03-02T14:00Z", "2026-03-02T22:00Z", "2026-03-02T16:00Z", "2026-03-02T21:00Z"].map((x) => Date.parse(x)));
    // what the attendance report, Recovery and the ledger say before, while pending, and after it is applied
    const readback = async () => {
      const rows = (await as<{ v: Row }>("hr", `select rpt_report('attendance', '2026-03-01', '2026-03-05', '{"employee":"${intern.employee}"}'::jsonb, 'screen', 50, 0) as v`))[0]!.v.rows as Row[];
      const windows = (await read(`select (coalesce(sum(w.recorded_seconds), 0) / 3600)::float8 as h, coalesce(sum(w.entitlement_days), 0)::float8 as d from recovery_windows w join recovery_periods p on p.id = w.period_id where w.employee_id = '${intern.employee}' and p.superseded_at is null`))[0];
      return { report: rows.map((r) => [r.date, r.clock_in, r.clock_out, Number(r.hours), Number(r.corrections), r.exceptions ?? null]), windows, ledger: await ledger() };
    };
    const pending = await readback();
    expect(await read(`select clock_in_at, clock_out_at from attendance_sessions where id = '${s}'`)).toEqual(before);
    expect(await ledger()).toEqual(days);
    expect(pending.report).toEqual([["2026-03-02", "18:00", "02:00 (next day)", 8, 1, ""]]);
    await as("intern", `select hr_correction_respond('${mine.id}', ${mine.revision}, 'confirm')`);
    expect(await readback()).toEqual(pending);
    const id = (await read(`select id from hr_attendance_changes where target_id = '${s}'`))[0]!.id as string;
    await as("hr", `select hr_attendance_change_apply(${await ref(id)})`);
    await as("hr", `select hr_attendance_change_apply(${await ref(id)})`);
    const after = await readback();
    expect(after.report).toEqual([["2026-03-02", "20:00", "01:00 (next day)", 5, 2, ""]]);
    expect([pending.windows, after.windows, after.ledger]).toEqual([{ h: 8, d: 0 }, { h: 5, d: 0 }, pending.ledger]);
  });
});
