import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// Round A decisions 4 and 8 (row 114, hr_run_reminders) on a controlled clock: the pass is called with the time to act at. Fictional people only.
const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
let hr: Person;
let manager: Person;
type Row = Record<string, any>;
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const run = async (at: string) => (await read<{ v: Row }>(`select hr_run_reminders(${at}) as v`))[0]!.v;
const sent = async (p: Person, type: string) => (await read<{ n: number }>(`select count(*)::int as n from notifications where user_id = '${p.userId}' and type = '${type}'`))[0]!.n;
const person = async (country = "AE") => fx.newPerson(COMPANY_AE, country);
/** A proposal (held unless said otherwise) created at a fixed time. */
const create = async (p: Person, at: string, adverse = true, effective = false) => {
  await db.seed(`select _hr_notice_add('${p.employeeId}', 'attendance', gen_random_uuid(), '{}', '{}', 'Fictional reason', 'Fictional effect', ${adverse}, ${effective}, '${hr.userId}')`);
  const [n] = await read<{ id: string }>(`select id from hr_correction_notices where employee_id = '${p.employeeId}' and status = 'awaiting_employee' order by created_at desc limit 1`);
  await db.seed(`update hr_correction_notices set created_at = '${at}' where id = '${n!.id}'`);
  return n!.id;
};
const status = async (id: string) => (await read<{ status: string }>(`select status from hr_correction_notices where id = '${id}'`))[0]!.status;

beforeAll(async () => {
  await db.setup();
  await fx.setupDatabase();
  hr = await fx.newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  manager = await fx.newPerson(COMPANY_AE, "AE", ["line_manager"]);
  await db.seed(`delete from public_holidays where country_code in ('AE', 'PL');
    insert into public_holidays (country_code, holiday_date, name) values ('AE', '2027-06-09', 'Fictional holiday');
    update countries set working_weekdays = '{1,2,3,4,5}' where code in ('AE', 'PL')`);
});
afterAll(async () => { await db.teardown(); });

describe("record reminders", () => {
  it("48 elapsed hours: nothing just before, one at the threshold, none on repeat or after; a routine change in effect is never chased", async () => {
    const p = await person();
    const q = await person();
    await create(p, "2027-05-03 10:00+04");
    await create(q, "2027-05-03 10:00+04", false, true);
    await run("'2027-05-05 09:59:59+04'");
    expect(await sent(p, "correction_reminder")).toBe(0);
    await run("'2027-05-05 10:00+04'");
    await run("'2027-05-05 10:00+04'");
    await run("'2027-05-20 10:00+04'");
    expect(await sent(p, "correction_reminder")).toBe(1);
    expect(await sent(q, "correction_reminder")).toBe(0);
  });

  it("routes to review only after three whole working days, skipping a weekend and a holiday", async () => {
    const p = await person();
    // Monday 7 June 2027, 16:00. Tuesday counts, Wednesday is a holiday, Thursday and Friday count, then a weekend, then Monday.
    const id = await create(p, "2027-06-07 16:00+04");
    await run("'2027-06-11 23:59+04'"); // Friday, the third working day, still running
    expect(await status(id)).toBe("awaiting_employee");
    await run("'2027-06-12 00:00+04'");
    expect(await status(id)).toBe("needs_review");
    // With one HR Admin who also prepared it, that person is told (they may not clear it alone).
    expect((await read(`select 1 from notifications where user_id = '${hr.userId}' and payload->>'notice_id' = '${id}' and type = 'correction_needs_review'`))).toHaveLength(1);
  });

  it("uses the employee's own calendar and zone, across the Warsaw clock change", async () => {
    const ae = await person("AE");
    const pl = await person("PL");
    // Thursday 25 March 2027 23:30 in Warsaw is Friday 02:30 in Dubai. Europe changes clocks on Sunday 28 March.
    const a = await create(ae, "2027-03-25 22:30+00");
    const b = await create(pl, "2027-03-25 22:30+00");
    await run("'2027-03-30 22:30+00'"); // Wednesday 31 March in Warsaw: Fri, Mon, Tue have ended. Wednesday in Dubai: Mon, Tue ended.
    expect([await status(a), await status(b)]).toEqual(["awaiting_employee", "needs_review"]);
    expect((await read<{ n: number }>(`select hr_working_days_between('PL', '2027-03-26 00:00+01', '2027-03-29 00:00+02') as n`))[0]!.n).toBe(1);
  });

  it("a calendar that cannot be counted is reported and nothing is routed", async () => {
    const p = await person("PL");
    await db.seed(`insert into policy_versions (country_code, policy_type, version_no, status, effective_from, payload, created_by) values ('PL', 'leave_rules', 99, 'active', '2029-01-01', '{}'::jsonb, '${hr.userId}')`);
    const id = await create(p, "2029-02-01 10:00+01");
    const r = await run("'2029-02-20 10:00+01'");
    expect(r.calendar_unknown).toBeGreaterThan(0);
    expect(await status(id)).toBe("awaiting_employee");
    await db.seed(`update hr_correction_notices set status = 'withdrawn' where id = '${id}'`);
  });

  it("an unreachable recipient at 48 hours leaves no mark; restoring them alone delivers exactly one on the next pass", async () => {
    const p = await person();
    const id = await create(p, "2027-07-05 10:00+04");
    const mark = async () => (await read(`select (select reminded_at is not null from hr_correction_notices where id = '${id}') as marked, (select count(*)::int from hr_reminder_log where key = 'notice48:${id}') as logged`))[0];
    await db.seed(`update profiles set is_active = false where id = '${p.userId}'`);
    await run("'2027-07-07 10:00+04'");
    expect([await mark(), await sent(p, "correction_reminder")]).toEqual([{ marked: false, logged: 0 }, 0]);
    await db.seed(`update profiles set is_active = true where id = '${p.userId}'`);
    await run("'2027-07-07 12:00+04'");
    await run("'2027-07-07 13:00+04'");
    expect([await mark(), await sent(p, "correction_reminder")]).toEqual([{ marked: true, logged: 1 }, 1]);
  });

  it("still retried after the case moves to review while the answer is owed; a superseded or closed version is never chased", async () => {
    const p = await person();
    const id = await create(p, "2027-07-05 10:00+04");
    await db.seed(`update profiles set is_active = false where id = '${p.userId}'`);
    await run("'2027-07-12 10:00+04'");
    expect(await status(id)).toBe("needs_review");
    await db.seed(`update profiles set is_active = true where id = '${p.userId}'`);
    await run("'2027-07-13 10:00+04'");
    await run("'2027-07-14 10:00+04'");
    expect(await sent(p, "correction_reminder")).toBe(1);
    const q = await person();
    const old = await create(q, "2027-07-05 10:00+04");
    await db.seed(`update hr_correction_notices set status = 'withdrawn' where id = '${old}'`);
    await run("'2027-07-20 10:00+04'");
    expect(await sent(q, "correction_reminder")).toBe(0);
    expect(await status(old)).toBe("withdrawn");
  });

  it("one case that fails is counted and retried, and the others still go", async () => {
    const p = await person();
    const q = await person();
    await create(p, "2027-08-02 10:00+04");
    await create(q, "2027-08-02 10:00+04");
    await db.seed(`create function _test_fail() returns trigger language plpgsql as $f$ begin if new.user_id = '${p.userId}' and new.type = 'correction_reminder' then raise exception 'fictional delivery failure'; end if; return new; end $f$;
      create trigger _test_fail before insert on notifications for each row execute function _test_fail()`);
    const r = await run("'2027-08-04 10:00+04'");
    expect(r.failed).toBe(1);
    expect(await sent(q, "correction_reminder")).toBe(1);
    await db.seed(`drop trigger _test_fail on notifications; drop function _test_fail()`);
    await run("'2027-08-04 11:00+04'");
    expect(await sent(p, "correction_reminder")).toBe(1);
  });

  it("two passes at once send one reminder; a changed reviewer is reminded once; an old overdue step stays listed for HR with its full age", async () => {
    const p = await person();
    await create(p, "2027-09-06 10:00+04");
    await Promise.all([run("'2027-09-08 10:00+04'"), run("'2027-09-08 10:00+04'")]);
    expect(await sent(p, "correction_reminder")).toBe(1);
    const staff = await person();
    const other = await fx.newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const request = "00000000-0000-4000-8000-0000000000e1";
    await db.seed(`set session_replication_role = replica;
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, submitted_at) values ('${request}', '${staff.employeeId}', 'annual', '2027-12-01', '2027-12-02', 2, 'submitted', now());
      insert into approvals (entity_type, entity_id, step_order, approver_id, reviewer_basis, decision, created_at) values ('leave_request', '${request}', 1, '${manager.userId}', 'route:direct_manager', 'pending', now() - interval '20 days');
      set session_replication_role = origin`);
    await run("now()");
    await db.seed(`update approvals set approver_id = '${other.userId}' where entity_id = '${request}'`);
    await run("now()");
    await run("now()");
    expect([await sent(manager, "approval_reminder"), await sent(other, "approval_reminder"), await sent(hr, "approval_overdue")]).toEqual([1, 1, 1]);
    const list = (await db.asUser(hr.userId, async (q) => (await q("select hr_attention_items() as v")).rows[0]!.v)) as Row[];
    expect(list.find((r) => r.kind === "leave" && r.ref_id === request)!.working_days).toBeGreaterThanOrEqual(10);
    expect((await db.asUser(manager.userId, async (q) => (await q("select hr_attention_items() as v")).rows[0]!.v)) as Row[]).toEqual([]);
    expect((await read(`select decision from approvals where entity_id = '${request}'`))[0]!.decision).toBe("pending");
  });

  const attention = async (who: Person) => (await db.asUser(who.userId, async (q) => (await q("select hr_attention_items() as v")).rows[0]!.v)) as Row[];
  const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
  const step = async (id: string, staff: Person, approver: Person | null, age: string, start: string) => db.seed(`set session_replication_role = replica;
    insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, submitted_at) values ('${id}', '${staff.employeeId}', 'annual', ${start}, ${start}, 1, 'submitted', now());
    insert into approvals (entity_type, entity_id, step_order, approver_id, reviewer_basis, decision, created_at) values ('leave_request', '${id}', 1, ${approver ? `'${approver.userId}'` : "null"}, 'route:direct_manager', 'pending', ${age});
    set session_replication_role = origin`);

  it("a missing calendar is shown to HR without any job; restoring it restores the true age from the original time, with no release and no duplicate", async () => {
    const staff = await person("PL");
    const id = await create(staff, "2029-02-01 10:00+01");
    expect((await attention(hr)).find((r) => r.ref_id === id)).toBeUndefined(); // not listed while nothing is wrong with it
    await db.seed(`update hr_correction_notices set created_at = now() - interval '30 days' where id = '${id}';
      delete from policy_versions where country_code = 'PL' and policy_type = 'leave_rules';
      insert into policy_versions (country_code, policy_type, version_no, status, effective_from, payload, created_by) values ('PL', 'leave_rules', 100, 'active', '2020-01-01', '{}'::jsonb, '${hr.userId}')`);
    const flagged = (await attention(hr)).find((r) => r.ref_id === id)!;
    expect(flagged).toMatchObject({ kind: "record_change", problem: "calendar_missing", working_days: null, country: "PL" });
    expect((await attention(manager)).find((r) => r.ref_id === id)).toBeUndefined();
    await run("now()");
    expect(await status(id)).toBe("awaiting_employee");
    await db.seed(`delete from policy_versions where country_code = 'PL' and policy_type = 'leave_rules'`); // the calendar is countable again
    await run("now()");
    await run("now()");
    expect(await status(id)).toBe("needs_review");
    expect((await read(`select count(*)::int as n from hr_correction_events where notice_id = '${id}' and event = 'no_answer_routed'`))[0]).toEqual({ n: 1 });
    expect((await attention(hr)).find((r) => r.ref_id === id)).toBeUndefined();
  });

  it("a step nobody can act on is shown and flagged at once, and clears when a reviewer is restored", async () => {
    const staff = await person();
    const gone = await fx.newPerson(COMPANY_AE, "AE", ["line_manager"]);
    await db.seed(`update profiles set is_active = false where id = '${gone.userId}'`);
    await step(uuid(21), staff, gone, "now()", "(current_date + 60)");
    expect((await attention(hr)).find((r) => r.ref_id === uuid(21))).toMatchObject({ problem: "no_reviewer", kind: "leave" });
    const before = await sent(hr, "approval_overdue");
    await run("now()");
    await run("now()");
    expect(await sent(hr, "approval_overdue")).toBe(before + 1);
    await db.seed(`update profiles set is_active = true where id = '${gone.userId}'`);
    expect((await attention(hr)).find((r) => r.ref_id === uuid(21))).toBeUndefined();
  });

  it("a leave step whose calendar cannot be counted is flagged once, and recovers its true age without a second flag or a decision", async () => {
    const staff = await person("PL");
    const boss = await fx.newPerson(COMPANY_AE, "AE", ["line_manager"]);
    await step(uuid(31), staff, boss, "(now() - interval '30 days')", "(current_date + 60)");
    await db.seed(`delete from policy_versions where country_code = 'PL' and policy_type = 'leave_rules';
      insert into policy_versions (country_code, policy_type, version_no, status, effective_from, payload, created_by) values ('PL', 'leave_rules', 101, 'active', '2020-01-01', '{}'::jsonb, '${hr.userId}')`);
    const item = async () => (await attention(hr)).find((r) => r.ref_id === uuid(31));
    expect(await item()).toMatchObject({ problem: "calendar_missing", working_days: null });
    const flags = async () => (await read(`select count(*)::int as n from hr_reminder_log where key like 'step4:%' and key = 'step4:' || (select id from approvals where entity_id = '${uuid(31)}')`))[0]!.n;
    await run("now()");
    await run("now()");
    expect(await flags()).toBe(1);
    await db.seed(`delete from policy_versions where country_code = 'PL' and policy_type = 'leave_rules'`);
    await run("now()");
    expect((await item())!.working_days).toBeGreaterThanOrEqual(10);
    expect(await item()).toMatchObject({ problem: "overdue" });
    expect([await flags(), (await read(`select decision from approvals where entity_id = '${uuid(31)}'`))[0]!.decision]).toEqual([1, "pending"]);
  });

  it("imminent leave and a month whose payroll is open surface before the ordinary two and four days", async () => {
    const staff = await person();
    const boss = await fx.newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const oneDay = "(now() - interval '3 days')"; // one to two working days
    await step(uuid(22), staff, boss, oneDay, "(current_date + 1)");
    await step(uuid(23), staff, boss, oneDay, "'2028-03-10'");
    await step(uuid(24), staff, boss, oneDay, "'2028-05-10'");
    await db.seed(`set session_replication_role = replica; insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${uuid(25)}', '${COMPANY_AE}', 3, 2028, 'draft', '${hr.userId}'); set session_replication_role = origin`);
    const list = await attention(hr);
    expect([22, 23, 24].map((n) => list.find((r) => r.ref_id === uuid(n))?.problem)).toEqual(["urgent", "urgent", undefined]);
    // a payroll decision for a month already due, one working day in: the named person is reminded and HR or Finance told
    const fin = await fx.newPerson(COMPANY_AE, "AE", ["finance"]);
    await db.seed(`set session_replication_role = replica; update payroll_export_runs set status = 'submitted' where id = '${uuid(25)}';
      update payroll_export_runs set period_year = 2026, period_month = 1 where id = '${uuid(25)}';
      insert into approvals (entity_type, entity_id, step_order, approver_id, decision, created_at) values ('payroll_export_run', '${uuid(25)}', 1, '${fin.userId}', 'pending', ${oneDay});
      set session_replication_role = origin`);
    expect((await attention(hr)).find((r) => r.ref_id === uuid(25))).toMatchObject({ kind: "payroll", problem: "urgent" });
    const reminded = await sent(fin, "approval_reminder");
    await run("now()");
    await run("now()");
    expect(await sent(fin, "approval_reminder")).toBe(reminded + 1);
    expect((await read(`select decision from approvals where entity_id = '${uuid(25)}'`))[0]!.decision).toBe("pending");
  });

  it("a signed-in person cannot run the pass", async () => {
    await expect(db.asUserCommit(hr.userId, (q) => q("select hr_run_reminders(now())"))).rejects.toThrow(/permission denied/);
  });
});
