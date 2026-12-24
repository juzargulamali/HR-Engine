import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// HR Batch 1, row 93 (R0B): employment end dates, access cutoff, exit-date correction and rehire (migration 20270126000500).
// Fictional people and companies only. Each test builds its own employee, so the tests do not depend on each other.

const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id(), pl: id(), solo: id() };
const U = { sys1: id(), sys2: id(), hrA1: id(), hrA2: id(), ceoA: id(), ctoA: id(), hrB: id(), hrPl: id(), finA: id(), plain: id() };
const E = { hrA1: id() };
const POLICY = id();

describe("Employment exits, access cutoff, correction and rehire (HR Batch 1, row 93)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const one = async <T = Row>(sql: string) => (await admin<T>(sql))[0]!;
  const commit = <T = Row>(user: string, sql: string) => db.asUserCommit(user, async (q) => (await q(sql)).rows as T[]);
  const call = async (user: string, sql: string) => (await commit<{ r: Row }>(user, `select ${sql} as r`))[0]!.r;
  const esc = (s: string) => s.replace(/'/g, "''");
  let n = 0;

  /** A fictional employee with a linked, active account. */
  async function person(company: string, country: string, opts: { hire?: string; recovery?: number; annual?: number; linked?: boolean } = {}) {
    const user = id(); const emp = id(); n += 1;
    await admin(`
      insert into auth.users (id, email) values ('${user}', 'exit-person-${n}@example.test');
      update profiles set account_status = 'active' where id = '${user}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date)
        values ('${emp}', ${opts.linked === false ? "null" : `'${user}'`}, 'X-${n}', '${company}', '${country}', 'Test', 'Person ${n}', '${opts.hire ?? "2024-01-01"}');
      ${opts.recovery ? `insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by) values ('${emp}', current_date - 30, 'earned', ${opts.recovery}, 'manager_grant', '${U.hrA1}');` : ""}
      ${opts.annual ? `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${emp}', 'annual', current_date - 30, 'accrual', ${opts.annual}, 'policy_run', '${U.hrA1}');` : ""}
    `);
    return { user, emp };
  }
  const state = async (emp: string) => one(`
    select e.employment_status as status, e.termination_date::text as last_day, e.hire_date::text as hire,
           (select coalesce(sum(days), 0)::float from comp_day_ledger where employee_id = e.id) as recovery,
           (select count(*)::int from comp_day_ledger where employee_id = e.id) as recovery_rows,
           (select count(*)::int from comp_day_ledger where employee_id = e.id and source = 'termination_forfeiture') as forfeitures,
           (select coalesce(sum(amount_days), 0)::float from leave_ledger where employee_id = e.id) as annual,
           (select count(*)::int from leave_ledger where employee_id = e.id) as annual_rows,
           (select p.account_status::text from profiles p where p.id = e.user_id) as account,
           (select p.is_active from profiles p where p.id = e.user_id) as active,
           (select count(*)::int from audit_log a where a.table_name = 'employees' and a.record_id = e.id) as audits
      from employees e where e.id = '${emp}'`);
  const exitOf = async (emp: string) => (await admin(`select id, status, last_day::text as last_day, access_cutoff_at, access_outcome, access_blocker, forfeited_recovery_days::float as forfeited, effect_applied_at, access_applied_at
      from employment_exits where employee_id = '${emp}' order by scheduled_at desc limit 1`))[0];
  const today = async (country: string) => (await one<{ d: string }>(`select hr_business_date('${country}', now())::text as d`)).d;
  const day = async (offset: number, country = "AE") => (await one<{ d: string }>(`select (hr_business_date('${country}', now()) + ${offset})::text as d`)).d;
  const schedule = (by: string, emp: string, lastDay: string, cutoff: string | null = null, reason = "Resignation accepted") =>
    call(by, `hr_schedule_exit('${emp}', '${lastDay}', ${cutoff ? `'${cutoff}'` : "null"}, '${esc(reason)}')`);
  /** A leaver recorded BEFORE this migration's functions were used: status and date only, no exit record. */
  async function legacyLeaver(company: string, country: string, lastDay: string, opts: Parameters<typeof person>[2] = {}) {
    const p = await person(company, country, opts);
    await admin(`update employees set employment_status = 'terminated', termination_date = '${lastDay}' where id = '${p.emp}'`);
    return p;
  }

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('PL', 'Poland', 'PLN') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values
        ('${CO.a}', 'Aurora Test Trading', 'AE', 'AED'), ('${CO.b}', 'Borealis Test Works', 'AE', 'AED'), ('${CO.pl}', 'Polaris Test Sp', 'PL', 'PLN'), ('${CO.solo}', 'Solo Test Holdings', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@example.test')`).join(", ")};
      update profiles set account_status = 'active';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${E.hrA1}', '${U.hrA1}', 'HR-1', '${CO.a}', 'AE', 'Hana', 'Tester', '2023-01-01');
      insert into user_roles (user_id, role, company_id) values
        ('${U.sys1}', 'sys_admin', null), ('${U.sys2}', 'sys_admin', null),
        ('${U.hrA1}', 'hr_admin', '${CO.a}'), ('${U.hrA2}', 'hr_admin', '${CO.a}'), ('${U.ceoA}', 'ceo', '${CO.a}'), ('${U.ctoA}', 'cto', '${CO.a}'), ('${U.finA}', 'finance', '${CO.a}'),
        ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.hrPl}', 'hr_admin', '${CO.pl}'), ('${U.hrA1}', 'hr_admin', '${CO.solo}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 301, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${U.hrA1}', '${U.ceoA}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${POLICY}', 'sick', 'Sick Leave', 'monthly_accrual');
    `);
  }, 120_000);
  afterAll(async () => db.teardown());

  describe("PEOPLE-01: an existing leaver keeps the recorded last day", () => {
    it("saving twice (the old terminate call and an ordinary field save) changes neither the date, the ledger nor the exit history", async () => {
      const p = await legacyLeaver(CO.a, "AE", "2026-10-31", { recovery: 2 });
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, created_by) values ('${p.emp}', '2026-10-31', 'reversal', -2, 'termination_forfeiture', 'employee', '${p.emp}', '${U.hrA1}')`);
      const before = await state(p.emp);
      expect(before).toMatchObject({ status: "terminated", last_day: "2026-10-31", recovery: 0, forfeitures: 1 });
      for (let i = 0; i < 2; i++) {
        // what the previous web build did on every save of a leaver's profile
        await commit(U.hrA1, `select terminate_employee('${p.emp}', '${await today("AE")}')`);
        await commit(U.hrA1, `select terminate_employee('${p.emp}')`);
        await commit(U.hrA1, `update employees set job_title = 'Unrelated edit ${i}' where id = '${p.emp}'`);
      }
      const after = await state(p.emp);
      expect(after).toMatchObject({ status: "terminated", last_day: "2026-10-31", recovery: 0, forfeitures: 1, recovery_rows: before.recovery_rows });
      // the only audit entries are the two job-title saves; none of them touched the last day
      const audits = await admin(`select before_data ->> 'termination_date' as b, after_data ->> 'termination_date' as a from audit_log where table_name = 'employees' and record_id = '${p.emp}' and action = 'update' and actor_id = '${U.hrA1}'`);
      expect(audits).toHaveLength(2);
      for (const a of audits) expect(a).toEqual({ b: "2026-10-31", a: "2026-10-31" });
      expect(await exitOf(p.emp)).toBeUndefined();
    });

    it("a Recovery credit that appears after the exit is not forfeited by a repeat (one forfeiture per employment period)", async () => {
      const p = await person(CO.a, "AE", { recovery: 3 });
      await schedule(U.hrA1, p.emp, await day(-2));
      expect(await state(p.emp)).toMatchObject({ status: "terminated", recovery: 0, forfeitures: 1 });
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by) values ('${p.emp}', current_date, 'earned', 1, 'manager_grant', '${U.hrA1}')`);
      await commit(U.hrA1, `select terminate_employee('${p.emp}')`);
      expect((await commit(U.hrA1, `select forfeited_days::float as d from forfeit_recovery_leave_on_termination('${p.emp}')`))[0]).toEqual({ d: 0 });
      expect(await state(p.emp)).toMatchObject({ recovery: 1, forfeitures: 1 });
    });

    it("a signed-in HR Admin cannot end, restart or re-date employment with a plain table update; nothing changes", async () => {
      const active = await person(CO.a, "AE", { recovery: 1 });
      const leaver = await legacyLeaver(CO.a, "AE", "2026-09-30");
      const a0 = await state(active.emp); const l0 = await state(leaver.emp);
      await expect(commit(U.hrA1, `update employees set employment_status = 'terminated', termination_date = current_date where id = '${active.emp}'`)).rejects.toThrow(/End employment/);
      await expect(commit(U.hrA1, `update employees set termination_date = current_date where id = '${active.emp}'`)).rejects.toThrow(/last day of employment is changed only/);
      await expect(commit(U.hrA1, `update employees set termination_date = current_date where id = '${leaver.emp}'`)).rejects.toThrow(/last day of employment is changed only/);
      await expect(commit(U.hrA1, `update employees set employment_status = 'active' where id = '${leaver.emp}'`)).rejects.toThrow(/Rehire/);
      expect(await state(active.emp)).toEqual(a0);
      expect(await state(leaver.emp)).toEqual(l0);
      // the ordinary statuses still save
      await commit(U.hrA1, `update employees set employment_status = 'suspended' where id = '${active.emp}'`);
      expect((await state(active.emp)).status).toBe("suspended");
    });

    it("terminate_employee refuses a future last day and one's own record, and still ends employment for today or earlier with one forfeiture", async () => {
      const p = await person(CO.a, "AE", { recovery: 2 });
      const s0 = await state(p.emp);
      await expect(commit(U.hrA1, `select terminate_employee('${p.emp}', '${await day(10)}')`)).rejects.toThrow(/future last day/);
      await expect(commit(U.hrA1, `select terminate_employee('${E.hrA1}')`)).rejects.toThrow(/your own employment/);
      await expect(commit(U.plain, `select terminate_employee('${p.emp}')`)).rejects.toThrow(/Only HR Admin/);
      expect(await state(p.emp)).toEqual(s0);
      await commit(U.hrA1, `select terminate_employee('${p.emp}', '${await day(-1)}')`);
      expect(await state(p.emp)).toMatchObject({ status: "terminated", last_day: await day(-1), recovery: 0, forfeitures: 1 });
      expect(await exitOf(p.emp)).toMatchObject({ status: "effective", forfeited: 2 });
    });
  });

  describe("a future last day does not end employment early", () => {
    for (const c of [{ name: "Poland (Europe/Warsaw)", co: () => CO.pl, country: "PL", hr: () => U.hrPl, tz: "Europe/Warsaw" }, { name: "UAE (Asia/Dubai)", co: () => CO.a, country: "AE", hr: () => U.hrA1, tz: "Asia/Dubai" }]) {
      it(`${c.name}: status, access and Recovery credit stay until local midnight after the last day, then each effect is applied once`, async () => {
        const p = await person(c.co(), c.country, { recovery: 2.5 });
        const last = await day(40, c.country);
        const before = await state(p.emp);
        const res = await schedule(c.hr(), p.emp, last);
        expect(res).toMatchObject({ status: "scheduled", effect_applied: false, access: null, replayed: false });
        expect(await state(p.emp)).toEqual(before);
        // local midnight after the last day, as an instant
        const { midnight, utc_day } = await one<{ midnight: string; utc_day: string }>(`select ((date '${last}' + 1)::timestamp at time zone '${c.tz}')::text as midnight, ((((date '${last}' + 1)::timestamp at time zone '${c.tz}') at time zone 'UTC')::date)::text as utc_day`);
        expect(utc_day).toBe(last); // in UTC it is still the last day: the rule is the company's local day, not the server's
        expect((await exitOf(p.emp))!.access_cutoff_at.toISOString()).toBe(new Date((await one<{ t: Date }>(`select '${midnight}'::timestamptz as t`)).t).toISOString());

        // one second before local midnight: nothing
        const early = await one<{ r: Row }>(`select hr_process_due_exits('${midnight}'::timestamptz - interval '1 second') as r`);
        expect(early.r).toMatchObject({ effects_applied: 0, access_removed: 0, failed: 0 });
        expect(await state(p.emp)).toEqual(before);
        // at local midnight: employment ends, the credit is forfeited once, the account is deactivated
        const due = await one<{ r: Row }>(`select hr_process_due_exits('${midnight}'::timestamptz) as r`);
        expect(due.r).toMatchObject({ effects_applied: 1, access_removed: 1, failed: 0, deactivated_user_ids: [p.user] });
        expect(await state(p.emp)).toMatchObject({ status: "terminated", last_day: last, recovery: 0, forfeitures: 1, account: "deactivated", active: false });
        // a repeat applies nothing more
        const again = await one<{ r: Row }>(`select hr_process_due_exits('${midnight}'::timestamptz + interval '1 day') as r`);
        expect(again.r).toMatchObject({ effects_applied: 0, access_removed: 0, failed: 0 });
        expect(await state(p.emp)).toMatchObject({ forfeitures: 1, recovery_rows: before.recovery_rows + 1 });
      });
    }

    it("the last day itself is still a working day: an exit dated today waits", async () => {
      const p = await person(CO.a, "AE", { recovery: 1 });
      expect(await schedule(U.hrA1, p.emp, await today("AE"))).toMatchObject({ status: "scheduled", effect_applied: false });
      expect(await state(p.emp)).toMatchObject({ status: "active", recovery: 1, active: true });
    });

    it("the same request again returns the same record; a different one is refused until the first is cancelled", async () => {
      const p = await person(CO.a, "AE");
      const last = await day(20);
      const first = await schedule(U.hrA1, p.emp, last);
      const second = await schedule(U.hrA1, p.emp, last);
      expect(second).toMatchObject({ replayed: true, status: "scheduled" });
      expect(second.exit.id).toBe(first.exit.id);
      await expect(schedule(U.hrA2, p.emp, await day(25))).rejects.toThrow(/already scheduled/);
      expect((await admin(`select count(*)::int as n from employment_exits where employee_id = '${p.emp}'`))[0]).toEqual({ n: 1 });
    });

    it("validation: a reason, a last day on or after the start date", async () => {
      const p = await person(CO.a, "AE", { hire: "2025-06-01" });
      await expect(schedule(U.hrA1, p.emp, await day(5), null, "  ")).rejects.toThrow(/reason is required/);
      await expect(schedule(U.hrA1, p.emp, "2025-05-31")).rejects.toThrow(/before the start date/);
      expect(await exitOf(p.emp)).toBeUndefined();
    });
  });

  describe("cancelling a scheduled exit", () => {
    it("leaves nothing behind: status, credit and access as before, and later runs do nothing", async () => {
      const p = await person(CO.a, "AE", { recovery: 2 });
      const before = await state(p.emp);
      const res = await schedule(U.hrA1, p.emp, await day(15));
      await expect(call(U.hrA1, `hr_cancel_exit('${res.exit.id}', '')`)).rejects.toThrow(/reason is required/);
      expect(await call(U.hrA2, `hr_cancel_exit('${res.exit.id}', 'Resignation withdrawn')`)).toMatchObject({ status: "cancelled", replayed: false, access_already_removed: false });
      expect(await call(U.hrA2, `hr_cancel_exit('${res.exit.id}', 'Resignation withdrawn')`)).toMatchObject({ status: "cancelled", replayed: true });
      const far = await one<{ r: Row }>(`select hr_process_due_exits(now() + interval '90 days') as r`);
      expect(far.r.deactivated_user_ids).not.toContain(p.user);
      expect(await state(p.emp)).toEqual(before);
      expect(await exitOf(p.emp)).toMatchObject({ status: "cancelled", effect_applied_at: null, access_applied_at: null });
      // a new exit can be recorded afterwards
      expect(await schedule(U.hrA1, p.emp, await day(30))).toMatchObject({ status: "scheduled", replayed: false });
    });

    it("an exit that has taken effect cannot be cancelled", async () => {
      const p = await person(CO.a, "AE");
      const res = await schedule(U.hrA1, p.emp, await day(-3));
      expect(res).toMatchObject({ status: "effective", effect_applied: true, access: "deactivated" });
      await expect(call(U.hrA1, `hr_cancel_exit('${res.exit.id}', 'Mistake')`)).rejects.toThrow(/already taken effect/);
      expect(await state(p.emp)).toMatchObject({ status: "terminated" });
    });
  });

  describe("the access cutoff", () => {
    it("is separate from the last day and is applied in the person's existing session on the next page load", async () => {
      const p = await person(CO.a, "AE", { recovery: 1 });
      const cutoff = (await one<{ t: string }>(`select (now() + interval '2 hours')::text as t`)).t;
      await schedule(U.hrA1, p.emp, await day(30), cutoff);
      // before the cutoff: the session check changes nothing
      expect(await call(p.user, `session_employment_check()`)).toMatchObject({ active: true, cutoff_applied: false });
      expect(await state(p.emp)).toMatchObject({ status: "active", account: "active", active: true });
      expect(await commit(p.user, `select id from employees where id = '${p.emp}'`)).toHaveLength(1);
      // the cutoff time passes with no scheduled run
      await admin(`update employment_exits set access_cutoff_at = now() - interval '1 minute' where employee_id = '${p.emp}'`);
      // somebody else's page load does not apply it
      expect(await call(U.plain, `session_employment_check()`)).toMatchObject({ active: true, cutoff_applied: false });
      expect((await state(p.emp)).active).toBe(true);
      // the person's own next page load does
      expect(await call(p.user, `session_employment_check()`)).toMatchObject({ active: false, cutoff_applied: true });
      const s = await state(p.emp);
      expect(s).toMatchObject({ status: "active", last_day: null, recovery: 1, forfeitures: 0, account: "deactivated", active: false }); // access ended; employment did not end early
      expect(await exitOf(p.emp)).toMatchObject({ status: "scheduled", access_outcome: "deactivated", effect_applied_at: null });
      // the surviving session no longer reads its own HR record
      expect(await commit(p.user, `select id from employees where id = '${p.emp}'`)).toHaveLength(0);
      expect(await call(p.user, `session_employment_check()`)).toMatchObject({ active: false, cutoff_applied: false });
      // the reason is recorded for a System Administrator
      expect((await commit<{ r: Row }>(U.sys1, `select account_status_details('${p.user}') as r`))[0]!.r.status_reason).toMatch(/access cutoff/);
    });

    it("an account that must not be deactivated (the only CEO of a company) is recorded for HR instead of failing, and is closed once that is resolved", async () => {
      const p = await person(CO.solo, "AE", { recovery: 1 });
      await admin(`insert into user_roles (user_id, role, company_id) values ('${p.user}', 'ceo', '${CO.solo}')`);
      const res = await schedule(U.hrA1, p.emp, await day(-1));
      expect(res).toMatchObject({ status: "effective", effect_applied: true, access: "blocked" });
      expect(await state(p.emp)).toMatchObject({ status: "terminated", recovery: 0, account: "active", active: true });
      expect((await exitOf(p.emp))!.access_blocker).toMatch(/only CEO or CTO of Solo Test Holdings/);
      const run = await one<{ r: Row }>(`select hr_process_due_exits() as r`);
      expect(run.r.access_blocked.map((b: Row) => b.employee_id)).toContain(p.emp);
      expect(run.r.failed).toBe(0);
      const other = await person(CO.solo, "AE");
      await admin(`insert into user_roles (user_id, role, company_id) values ('${other.user}', 'cto', '${CO.solo}')`);
      expect(await call(U.hrA1, `hr_apply_exit_now('${res.exit.id}')`)).toMatchObject({ effect_applied: false, access: "deactivated" });
      expect(await state(p.emp)).toMatchObject({ account: "deactivated", active: false, forfeitures: 1 });
      expect(await exitOf(p.emp)).toMatchObject({ access_outcome: "deactivated", access_blocker: null });
    });

    it("a person with no linked account is recorded as such", async () => {
      const p = await person(CO.a, "AE", { linked: false });
      expect(await schedule(U.hrA1, p.emp, await day(-1))).toMatchObject({ status: "effective", access: "no_account" });
    });
  });

  describe("emergency suspension", () => {
    it("the immediate deactivation by a System Administrator still works for a person with a future exit, and does not end employment", async () => {
      const p = await person(CO.a, "AE", { recovery: 2 });
      const last = await day(20);
      await schedule(U.hrA1, p.emp, last);
      await commit(U.sys1, `select set_account_status('${p.user}', 'deactivated', 'Emergency suspension')`);
      expect(await state(p.emp)).toMatchObject({ status: "active", last_day: null, recovery: 2, forfeitures: 0, account: "deactivated", active: false });
      expect(await exitOf(p.emp)).toMatchObject({ status: "scheduled", access_applied_at: null });
      expect(await call(p.user, `session_employment_check()`)).toMatchObject({ active: false, cutoff_applied: false });
      // when the exit becomes due the account is simply recorded as already inactive
      const due = await one<{ r: Row }>(`select hr_process_due_exits(((date '${last}' + 1)::timestamp at time zone 'Asia/Dubai')) as r`);
      expect(due.r.deactivated_user_ids).not.toContain(p.user);
      expect(await exitOf(p.emp)).toMatchObject({ status: "effective", access_outcome: "already_inactive" });
      expect(await state(p.emp)).toMatchObject({ status: "terminated", forfeitures: 1 });
    });

    it("keeps its existing rules (System Administrator only, not oneself, a reason, the last-administrator rule)", async () => {
      const p = await person(CO.a, "AE");
      await expect(commit(U.hrA1, `select set_account_status('${p.user}', 'deactivated', 'x')`)).rejects.toThrow(/Only a System Administrator/);
      await expect(commit(U.sys1, `select set_account_status('${U.sys1}', 'deactivated', 'x')`)).rejects.toThrow(/own account status/);
      await expect(commit(U.sys1, `select set_account_status('${p.user}', 'deactivated', ' ')`)).rejects.toThrow(/reason is required/);
      expect((await state(p.emp)).active).toBe(true);
      // an ordinary deactivate / reactivate of someone who has not left is unchanged
      await commit(U.sys1, `select set_account_status('${p.user}', 'deactivated', 'Leave of absence')`);
      await commit(U.sys1, `select set_account_status('${p.user}', 'active', 'Back')`);
      expect(await state(p.emp)).toMatchObject({ account: "active", active: true });
    });
  });

  describe("missed processing and catch-up", () => {
    it("an exit whose day passed with no run is caught up by HR's apply-now, each effect exactly once", async () => {
      const p = await person(CO.a, "AE", { recovery: 4 });
      const res = await schedule(U.hrA1, p.emp, await day(10));
      // three days pass after the last day and the scheduled run never happened
      await admin(`update employment_exits set last_day = '${await day(-3)}', access_cutoff_at = now() - interval '2 days' where id = '${res.exit.id}'`);
      expect(await state(p.emp)).toMatchObject({ status: "active", recovery: 4, active: true });
      expect(await call(U.hrA2, `hr_apply_exit_now('${res.exit.id}')`)).toMatchObject({ effect_applied: true, access: "deactivated" });
      const s1 = await state(p.emp);
      expect(s1).toMatchObject({ status: "terminated", last_day: await day(-3), recovery: 0, forfeitures: 1, account: "deactivated" });
      expect(await call(U.hrA2, `hr_apply_exit_now('${res.exit.id}')`)).toMatchObject({ effect_applied: false, access: null });
      await admin(`select hr_process_due_exits()`);
      await admin(`select hr_process_due_exits(now() + interval '5 days')`);
      expect(await state(p.emp)).toEqual(s1);
    });

    it("apply-now never applies anything early", async () => {
      const p = await person(CO.a, "AE", { recovery: 1 });
      const res = await schedule(U.hrA1, p.emp, await day(10));
      const before = await state(p.emp);
      expect(await call(U.hrA1, `hr_apply_exit_now('${res.exit.id}')`)).toMatchObject({ effect_applied: false, access: null });
      expect(await state(p.emp)).toEqual(before);
    });

    it("concurrent processing (two scheduled runs, HR's apply-now and the person's own session) applies each effect once", async () => {
      const p = await person(CO.a, "AE", { recovery: 3 });
      const res = await schedule(U.hrA1, p.emp, await day(10));
      await admin(`update employment_exits set last_day = '${await day(-2)}', access_cutoff_at = now() - interval '1 day' where id = '${res.exit.id}'`);
      const results = await Promise.allSettled([
        admin(`select hr_process_due_exits()`), admin(`select hr_process_due_exits()`),
        call(U.hrA1, `hr_apply_exit_now('${res.exit.id}')`), call(U.hrA2, `hr_apply_exit_now('${res.exit.id}')`),
        call(p.user, `session_employment_check()`),
      ]);
      expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      expect(await state(p.emp)).toMatchObject({ status: "terminated", recovery: 0, forfeitures: 1, recovery_rows: 2, account: "deactivated", active: false });
      const audit = await admin(`select count(*)::int as n from audit_log where table_name = 'employees' and record_id = '${p.emp}' and action = 'update' and after_data ->> 'employment_status' = 'terminated' and before_data ->> 'employment_status' <> 'terminated'`);
      expect(audit[0]).toEqual({ n: 1 });
      const deact = await admin(`select count(*)::int as n from audit_log where table_name = 'profiles' and record_id = '${p.user}' and after_data ->> 'account_status' = 'deactivated' and before_data ->> 'account_status' = 'active'`);
      expect(deact[0]).toEqual({ n: 1 });
    });

    it("the scheduled run is not callable by a signed-in person", async () => {
      await expect(commit(U.hrA1, `select hr_process_due_exits()`)).rejects.toThrow(/permission denied/);
      await expect(commit(U.sys1, `select hr_process_due_exits()`)).rejects.toThrow(/permission denied/);
    });
  });

  describe("who may manage an exit", () => {
    it("another company's HR, Finance, a CEO, a System Administrator and an ordinary person are refused, with no change", async () => {
      const p = await person(CO.a, "AE", { recovery: 1 });
      const sched = await schedule(U.hrA1, p.emp, await day(12));
      const before = await state(p.emp); const x0 = await exitOf(p.emp);
      for (const who of [U.hrB, U.hrPl, U.finA, U.ceoA, U.sys1, U.plain, p.user]) {
        await expect(call(who, `hr_exit_impact('${p.emp}', null)`), who).rejects.toThrow(/not allowed to manage/);
        await expect(schedule(who, p.emp, await day(3)), who).rejects.toThrow(/not allowed to manage/);
        await expect(call(who, `hr_cancel_exit('${sched.exit.id}', 'no')`), who).rejects.toThrow(/not allowed to manage/);
        await expect(call(who, `hr_apply_exit_now('${sched.exit.id}')`), who).rejects.toThrow(/not allowed to manage/);
        await expect(call(who, `hr_rehire_employee('${p.emp}', '${await day(50)}', 'x')`), who).rejects.toThrow(/not allowed to manage/);
        await expect(call(who, `hr_request_exit_correction('${p.emp}', '${await day(-5)}', 'x')`), who).rejects.toThrow(/not allowed to manage/);
      }
      expect(await state(p.emp)).toEqual(before);
      expect(await exitOf(p.emp)).toEqual(x0);
    });

    it("an HR Admin cannot schedule, cancel, apply, correct or restart their own employment", async () => {
      // hrA2 is given an employee record in company A; hrA1 schedules their exit
      const me = id();
      await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${me}', '${U.hrA2}', 'HR-2-${++n}', '${CO.a}', 'AE', 'Hugo', 'Tester', '2023-01-01')`);
      await expect(schedule(U.hrA2, me, await day(5))).rejects.toThrow(/your own employment/);
      const sched = await schedule(U.hrA1, me, await day(12));
      const x0 = await exitOf(me);
      await expect(call(U.hrA2, `hr_cancel_exit('${sched.exit.id}', 'I changed my mind')`)).rejects.toThrow(/your own employment/);
      await expect(call(U.hrA2, `hr_apply_exit_now('${sched.exit.id}')`)).rejects.toThrow(/your own employment/);
      await expect(call(U.hrA2, `hr_exit_impact('${me}', null)`)).rejects.toThrow(/your own employment/);
      expect(await exitOf(me)).toEqual(x0);
      await call(U.hrA1, `hr_cancel_exit('${sched.exit.id}', 'Test clean-up')`);
      await admin(`update employees set user_id = null where id = '${me}'`);
    });

    it("a deactivated HR Admin's surviving session is refused", async () => {
      const hr = id(); const p = await person(CO.a, "AE");
      await admin(`insert into auth.users (id, email) values ('${hr}', 'former-hr-${++n}@example.test'); insert into user_roles (user_id, role, company_id) values ('${hr}', 'hr_admin', '${CO.a}'); update profiles set account_status = 'deactivated', is_active = false where id = '${hr}';`);
      await expect(schedule(hr, p.emp, await day(3))).rejects.toThrow(/not active/);
      expect(await exitOf(p.emp)).toBeUndefined();
    });

    it("exit records are read only by HR Admin, CEO and CTO of the company; never by the employee, another company or by a direct write", async () => {
      const p = await person(CO.a, "AE");
      await schedule(U.hrA1, p.emp, await day(12), null, "Confidential reason");
      const q = `select reason from employment_exits where employee_id = '${p.emp}'`;
      for (const who of [U.hrA1, U.hrA2, U.ceoA, U.ctoA]) expect(await commit(who, q), who).toHaveLength(1);
      for (const who of [p.user, U.hrB, U.finA, U.plain, U.sys1]) expect(await commit(who, q), who).toHaveLength(0);
      expect(await commit(U.hrA1, `update employment_exits set last_day = current_date - 10 where employee_id = '${p.emp}' returning id`)).toHaveLength(0);
      await expect(commit(U.hrA1, `insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, scheduled_by) values ('${p.emp}', '${CO.a}', current_date, now(), 'UTC', 'x', '${U.hrA1}')`)).rejects.toThrow(/row-level security|permission denied/);
    });

    it("the impact preview shows what the exit touches", async () => {
      const p = await person(CO.a, "AE", { recovery: 1.5, annual: 6 });
      const asset = id();
      await admin(`
        insert into assets (id, company_id, asset_tag, category) values ('${asset}', '${CO.a}', 'LAP-${++n}', 'laptop');
        insert into asset_assignments (asset_id, employee_id, issued_by) values ('${asset}', '${p.emp}', '${U.hrA1}');
        insert into user_roles (user_id, role, company_id) values ('${p.user}', 'line_manager', '${CO.a}');
        insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values
          ('${p.emp}', 'annual', current_date + 20, current_date + 22, 3, 'approved'), ('${p.emp}', 'annual', current_date + 2, current_date + 3, 2, 'approved');
      `);
      const last = await day(10);
      const r = await call(U.hrA1, `hr_exit_impact('${p.emp}', '${last}')`);
      expect(r).toMatchObject({ time_zone: "Asia/Dubai", last_day: last, takes_effect_on: await day(11), takes_effect_now: false, recovery_days_to_forfeit: 1.5, annual_leave_balance: 6, access_blockers: [] });
      expect(r.leave_after_last_day).toHaveLength(1);
      expect(r.assets_outstanding).toHaveLength(1);
      expect(r.roles).toEqual([{ role: "line_manager", company: "Aurora Test Trading" }]);
      expect(r.account).toMatchObject({ linked: true, active: true });
      // read-only
      expect(await exitOf(p.emp)).toBeUndefined();
    });
  });

  describe("correcting a recorded last day", () => {
    it("needs an independent reviewer: the preparer, the employee concerned and outsiders are refused with nothing changed; rejection keeps the original", async () => {
      // a leaver who still holds an HR Admin role and an active account (recorded before access cutoffs existed)
      const p = await legacyLeaver(CO.a, "AE", "2026-10-31");
      await admin(`insert into user_roles (user_id, role, company_id) values ('${p.user}', 'hr_admin', '${CO.a}')`);
      await expect(call(p.user, `hr_request_exit_correction('${p.emp}', '2026-10-15', 'My own date')`)).rejects.toThrow(/your own employment/);
      await expect(call(U.hrA1, `hr_request_exit_correction('${p.emp}', '${await day(5)}', 'Future')`)).rejects.toThrow(/must already have passed/);
      await expect(call(U.hrA1, `hr_request_exit_correction('${p.emp}', '2026-10-31', 'Same')`)).rejects.toThrow(/already the recorded last day/);

      const preview = await call(U.hrA1, `hr_exit_correction_impact('${p.emp}', '2026-10-15')`);
      expect(preview).toMatchObject({ current_last_day: "2026-10-31", proposed_last_day: "2026-10-15", difference_days: -16, pending: null });
      expect(preview.eligible_reviewers).toBeGreaterThanOrEqual(3); // hrA2, the CEO and the CTO; never the preparer or the employee

      const req = await call(U.hrA1, `hr_request_exit_correction('${p.emp}', '2026-10-15', 'Payroll evidence shows the 15th')`);
      expect(req).toMatchObject({ status: "pending", replayed: false });
      expect(await call(U.hrA1, `hr_request_exit_correction('${p.emp}', '2026-10-15', 'Payroll evidence shows the 15th')`)).toMatchObject({ replayed: true, correction_id: req.correction_id });
      await expect(call(U.hrA2, `hr_request_exit_correction('${p.emp}', '2026-10-20', 'Another')`)).rejects.toThrow(/already waiting for review/);
      const before = await state(p.emp);
      expect(before.last_day).toBe("2026-10-31"); // a pending correction changes nothing
      const decide = (who: string, approve: boolean, note = "Checked") => call(who, `hr_decide_exit_correction('${req.correction_id}', ${approve}, '${note}')`);
      await expect(decide(U.hrA1, true)).rejects.toThrow(/prepared a correction cannot review it/);
      await expect(decide(U.hrA1, false)).rejects.toThrow(/prepared a correction cannot review it/);
      await expect(decide(p.user, true)).rejects.toThrow(/your own last day/);
      for (const who of [U.hrB, U.finA, U.sys1, U.plain]) await expect(decide(who, true), who).rejects.toThrow(/not allowed to review/);
      expect(await state(p.emp)).toEqual(before);
      expect((await admin(`select status from employment_exit_corrections where id = '${req.correction_id}'`))[0]).toEqual({ status: "pending" });
      // rehire waits for the decision
      await expect(call(U.hrA1, `hr_rehire_employee('${p.emp}', '${await day(1)}', 'Returning')`)).rejects.toThrow(/waiting for review/);

      await expect(decide(U.hrA2, false, "")).rejects.toThrow(/why the correction is rejected/);
      expect(await decide(U.hrA2, false, "Evidence does not support it")).toMatchObject({ status: "rejected", last_day: "2026-10-31" });
      expect(await state(p.emp)).toEqual(before);
      await expect(decide(U.ceoA, true)).rejects.toThrow(/already been decided/);
    });

    it("an approved correction changes the date once, keeps the original in history and repeats no forfeiture", async () => {
      const p = await person(CO.a, "AE", { recovery: 2 });
      const original = await day(-10); const corrected = await day(-14);
      await schedule(U.hrA1, p.emp, original);
      const before = await state(p.emp);
      expect(before).toMatchObject({ status: "terminated", last_day: original, forfeitures: 1 });
      const req = await call(U.hrA2, `hr_request_exit_correction('${p.emp}', '${corrected}', 'Handover record shows the earlier date')`);
      expect(await call(U.ceoA, `hr_decide_exit_correction('${req.correction_id}', true, null)`)).toMatchObject({ status: "approved", replayed: false, last_day: corrected });
      expect(await call(U.ceoA, `hr_decide_exit_correction('${req.correction_id}', true, null)`)).toMatchObject({ status: "approved", replayed: true });
      const after = await state(p.emp);
      expect(after).toMatchObject({ status: "terminated", last_day: corrected, forfeitures: 1, recovery_rows: before.recovery_rows, account: "deactivated" });
      expect((await admin(`select original_last_day::text as o, proposed_last_day::text as p, status, prepared_by, decided_by from employment_exit_corrections where id = '${req.correction_id}'`))[0])
        .toEqual({ o: original, p: corrected, status: "approved", prepared_by: U.hrA2, decided_by: U.ceoA });
      expect((await exitOf(p.emp))!.last_day).toBe(corrected);
      const audit = await admin(`select actor_id from audit_log where table_name = 'employees' and record_id = '${p.emp}' and before_data ->> 'termination_date' = '${original}' and after_data ->> 'termination_date' = '${corrected}'`);
      expect(audit).toEqual([{ actor_id: U.ceoA }]);
    });

    it("a correction prepared against a date that has since changed is not approved; the preparer may withdraw one", async () => {
      const p = await legacyLeaver(CO.a, "AE", "2026-10-31");
      const req = await call(U.hrA1, `hr_request_exit_correction('${p.emp}', '2026-10-20', 'First')`);
      await admin(`update employees set termination_date = '2026-10-25' where id = '${p.emp}'`);
      await expect(call(U.hrA2, `hr_decide_exit_correction('${req.correction_id}', true, null)`)).rejects.toThrow(/changed after this correction was prepared/);
      expect((await state(p.emp)).last_day).toBe("2026-10-25");
      expect(await call(U.hrA1, `hr_withdraw_exit_correction('${req.correction_id}')`)).toMatchObject({ status: "withdrawn", replayed: false });
      expect(await call(U.hrA1, `hr_withdraw_exit_correction('${req.correction_id}')`)).toMatchObject({ status: "withdrawn", replayed: true });
    });
  });

  describe("rehire", () => {
    it("starts a new period on the same person, keeps the earlier one, revives no balance, repeats no forfeiture and restores no access", async () => {
      const p = await person(CO.a, "AE", { hire: "2024-03-01", recovery: 2, annual: 5 });
      await admin(`insert into user_roles (user_id, role, company_id) values ('${p.user}', 'line_manager', '${CO.a}'); insert into crm_company_grants (user_id, company_id, capabilities, granted_by) values ('${p.user}', '${CO.a}', '{}', '${U.sys1}');`);
      const last = await day(-20); const start = await day(-2);
      const ex = await schedule(U.hrA1, p.emp, last, null, "End of contract");
      const left = await state(p.emp);
      expect(left).toMatchObject({ status: "terminated", recovery: 0, forfeitures: 1, annual: 5, account: "deactivated", active: false });
      const grants = async () => one(`select (select count(*)::int from user_roles where user_id = '${p.user}' and revoked_at is null) as roles, (select count(*)::int from crm_company_grants where user_id = '${p.user}' and revoked_at is null) as crm`);
      const g0 = await grants();

      // a leaver's account cannot be reactivated
      await expect(commit(U.sys1, `select set_account_status('${p.user}', 'active', 'Asked by a manager')`)).rejects.toThrow(/employment has ended/);
      await expect(call(U.hrA1, `hr_rehire_employee('${p.emp}', '${last}', 'Returning')`)).rejects.toThrow(/must be after the earlier last day/);

      const res = await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${start}', 'Returning after a break')`);
      expect(res).toMatchObject({ status: "rehired", replayed: false, period_no: 1, annual_balance_at_rehire: 5, annual_balance_status: "payment_not_tracked", recovery_balance_at_rehire: 0, access_review_required: true });
      expect(await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${start}', 'Returning after a break')`)).toMatchObject({ status: "rehired", replayed: true, period_id: res.period_id });
      const back = await state(p.emp);
      // the employee row: active, the new start date, no last day. Ledgers untouched: no restored Recovery Leave, no cleared or paid Annual Leave. The account stays deactivated.
      expect(back).toMatchObject({ status: "active", hire: start, last_day: null, recovery: 0, forfeitures: 1, recovery_rows: left.recovery_rows, annual: 5, annual_rows: left.annual_rows, account: "deactivated", active: false });
      expect(await grants()).toEqual(g0);
      expect((await admin(`select period_no, start_date::text as s, end_date::text as e, exit_id, exit_reason, rehire_start_date::text as r, recovery_forfeited_days::float as f, annual_balance_status as st from employment_periods where employee_id = '${p.emp}'`)))
        .toEqual([{ period_no: 1, s: "2024-03-01", e: last, exit_id: ex.exit.id, exit_reason: "End of contract", r: start, f: 2, st: "payment_not_tracked" }]);
      expect((await admin(`select closed_by_rehire_at is not null as closed, status from employment_exits where id = '${ex.exit.id}'`))[0]).toEqual({ closed: true, status: "effective" });

      // reactivation needs a fresh access review recorded by a System Administrator
      await expect(commit(U.sys1, `select set_account_status('${p.user}', 'active', 'Rehired')`)).rejects.toThrow(/record the access review/);
      expect((await state(p.emp)).active).toBe(false);
      expect(await call(U.sys1, `account_rehire_review_state('${p.user}')`)).toMatchObject({ employment_ended: false, review_required: true });
      await expect(call(U.hrA1, `record_rehire_access_review('${p.user}', 'Looks fine')`)).rejects.toThrow(/Only a System Administrator/);
      await expect(call(U.hrA1, `account_rehire_review_state('${p.user}')`)).rejects.toThrow(/Only a System Administrator/);
      await expect(call(U.sys1, `record_rehire_access_review('${p.user}', '')`)).rejects.toThrow(/reason is required/);
      expect(await call(U.sys1, `record_rehire_access_review('${p.user}', 'Line manager role kept; Sales access to be removed')`)).toMatchObject({ status: "reviewed", replayed: false });
      expect(await call(U.sys2, `record_rehire_access_review('${p.user}', 'again')`)).toMatchObject({ status: "reviewed", replayed: true });
      expect(await grants()).toEqual(g0); // the review itself changes no grant
      const snap = await one(`select access_review_snapshot -> 'roles' as roles, access_reviewed_by from employment_periods where id = '${res.period_id}'`);
      expect(snap.access_reviewed_by).toBe(U.sys1);
      expect(snap.roles).toEqual([{ role: "line_manager", company: "Aurora Test Trading" }]);
      await commit(U.sys1, `select set_account_status('${p.user}', 'active', 'Rehired; access reviewed')`);
      expect(await state(p.emp)).toMatchObject({ account: "active", active: true });
    });

    // ---- round 2 (QA R0B/R0C, second bullet): the REAL path. Nothing below writes a confirmation, a review or a ledger entry directly.
    const position = async (emp: string, days = 2) => (await one(`select leave_balance_position('${emp}', 'annual', ${days}, null) as p`)).p as Row;
    const facts = async (who: string, emp: string) => (await db.asUser(who, async (q) => (await q("select hr_leave_balance_facts($1, null) as v", [emp])).rows[0].v)) as Row;
    const withParams = <T = Row>(user: string, sql: string, params: unknown[]) => db.asUserCommit(user, async (q) => (await q(sql, params)).rows as T[]);
    /** One HR Admin prepares the Annual figure for a second reviewer (row 94, hr_prepare_leave_balance_change). */
    async function prepareAnnual(who: string, emp: string, figure: number) {
      const f = await facts(who, emp);
      return (await withParams<{ v: Row }>(who, "select hr_prepare_leave_balance_change($1, $2, $3::jsonb, null, $4, $5, $6, $7) as v",
        [emp, f.confirmed_through, JSON.stringify({ figure, mode: "imported_balance" }), "Fictional: earlier period settled", "Fictional settlement sheet 1", f.evidence_token, id()]))[0]!.v;
    }
    /** What the web does on Confirm leave balances: the protected function issues the entitlement basis for THIS HR person, then the person confirms (hr_confirm_leave_balances). */
    async function confirmAnnual(who: string, emp: string, figure: number) {
      const f = await facts(who, emp);
      const basis = (await one(`select (lbc_issue_entitlement_basis('${who}', '${emp}', '${f.confirmed_through}', 'imported_balance', round(lbc_entitlement_to_date('${emp}', '${f.confirmed_through}'), 2), 0, '{}'::jsonb, null))->>'basis_id' as id`)).id as string;
      return (await withParams<{ v: Row }>(who, "select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v",
        [emp, f.confirmed_through, JSON.stringify({ figure, mode: "imported_balance", basis_id: basis }), "Fictional: checked against the settlement sheet", f.evidence_token, id()]))[0]!.v;
    }
    const book = (emp: string) => admin(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${emp}', 'annual', current_date + 5, current_date + 6, 2, 'submitted') returning id`);
    const settlement = async (who: string, emp: string) => (await call(who, `final_settlement_view('${emp}')`)) as Row;
    const asPerson = <T = Row>(user: string, sql: string) => db.asUser(user, async (q) => (await q(sql)).rows as T[]);

    it("seven old Annual days: isolated at rehire, removed only by a prepared and independently confirmed balance, never available or bookable in the new period, and reported apart at the next exit", async () => {
      const p = await person(CO.a, "AE", { annual: 7 });
      await admin(`insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${p.emp}', '2024-01-01', 9000, 'AED', '${U.hrA1}')`);
      const first = await schedule(U.hrA1, p.emp, await day(-30));
      const res = await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${await day(-20)}', 'Returning')`);
      expect(res).toMatchObject({ annual_balance_at_rehire: 7, annual_balance_status: "payment_not_tracked" });

      // At rehire: nothing is zeroed (the 7 days stay on the record), nothing is available in the new period, and nothing can be booked.
      expect(await state(p.emp)).toMatchObject({ annual: 7, annual_rows: 1 });
      expect(await position(p.emp)).toMatchObject({ available: 0, confirmed: false });
      await expect(book(p.emp)).rejects.toThrow(/earlier employment period has not been reconciled/);
      // other leave is not blocked
      await admin(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days) values ('${p.emp}', 'sick', current_date + 15, current_date + 16, 2)`);
      await expect(call(U.hrA1, `hr_reconcile_period_balance('${res.period_id}', 'Agreed with Finance')`)).rejects.toThrow(/Confirm this person's Annual Leave balance/);
      await expect(call(U.hrB, `hr_reconcile_period_balance('${res.period_id}', 'x')`)).rejects.toThrow(/not allowed to manage/);

      // The real Confirm leave balances step. One HR Admin alone cannot remove the 7 days; the preparer cannot confirm their own figure; a second HR Admin can.
      await expect(confirmAnnual(U.hrA1, p.emp, 0)).rejects.toThrow(/second reviewer must approve it first/);
      const prepared = await prepareAnnual(U.hrA1, p.emp, 0);
      expect(prepared.reviews[0]).toMatchObject({ source: "confirmation", status: "waiting", current_figure: 7, proposed_figure: 0, difference: -7, prepared_by: U.hrA1 });
      expect(await state(p.emp)).toMatchObject({ annual: 7, annual_rows: 1 }); // preparing posts nothing
      await expect(confirmAnnual(U.hrA1, p.emp, 0)).rejects.toThrow(/a different HR Admin must review and confirm it/);
      await expect(call(U.hrA2, `hr_decide_leave_balance_change('${prepared.reviews[0].id}', 'approve', null)`)).rejects.toThrow(/Confirm leave balances/);
      const confirmed = await confirmAnnual(U.hrA2, p.emp, 0);
      expect(Number(confirmed.annual.posted_delta)).toBe(-7);
      expect((await admin(`select status, prepared_by, decided_by from leave_balance_change_reviews where employee_id = '${p.emp}'`))).toEqual([{ status: "approved", prepared_by: U.hrA1, decided_by: U.hrA2 }]);
      expect(await state(p.emp)).toMatchObject({ annual: 0, annual_rows: 2 }); // the original 7 days stay on the record; one correcting entry by the reviewer
      // Confirmed but not yet reconciled: still isolated.
      expect(await position(p.emp)).toMatchObject({ available: 0 });
      await expect(book(p.emp)).rejects.toThrow(/earlier employment period has not been reconciled/);

      // The reconciliation with Finance (HR's note). It posts nothing itself and records which entries closed the earlier period.
      const rowsBefore = (await state(p.emp)).annual_rows;
      expect(await call(U.hrA1, `hr_reconcile_period_balance('${res.period_id}', 'Finance confirmed the 7 days were paid in the final settlement')`)).toMatchObject({ status: "reconciled", replayed: false, carried_days: 0, closing_entries: 1 });
      expect(await call(U.hrA1, `hr_reconcile_period_balance('${res.period_id}', 'again')`)).toMatchObject({ status: "reconciled", replayed: true });
      expect((await state(p.emp)).annual_rows).toBe(rowsBefore);
      const period = await one(`select annual_balance_at_rehire::float as at_rehire, annual_carried_days::float as carried, array_length(annual_reconciliation_entry_ids, 1) as entries, annual_reconciled_by from employment_periods where id = '${res.period_id}'`);
      expect(period).toEqual({ at_rehire: 7, carried: 0, entries: 1, annual_reconciled_by: U.hrA1 }); // payment itself is still not tracked: only HR's note says what Finance did

      // The NEW period: none of the old days is available, and a booking is an ordinary booking against the new period (2 days asked, 0 available: 2 short).
      expect(await position(p.emp)).toMatchObject({ available: 0, confirmed: true, projected: -2, shortfall: 2 });
      expect(await book(p.emp)).toHaveLength(1);
      await admin(`delete from leave_requests where employee_id = '${p.emp}'`);

      // The NEXT exit. The settlement view reports the earlier period apart; the entry that closed it is not leave taken in advance in the new period.
      expect(await schedule(U.hrA1, p.emp, await day(-1), null, "Second exit")).toMatchObject({ status: "effective" });
      const v = await settlement(U.hrA1, p.emp);
      expect(v.live.inputs.leave).toMatchObject({ balance_days: 0, earlier_period_days: 0, earlier_period_rows: 2, ledger_rows: 2 });
      expect(v.live.figures.leave.days).toBe(0);
      expect(v.live.figures.leave.status).not.toBe("advance");
      const codes = (v.live.figures.unresolved as Row[]).map((i) => i.code);
      expect(codes).toContain("earlier_period");
      expect(codes).not.toContain("leave_advance");
      expect((v.live.figures.unresolved as Row[]).find((i) => i.code === "earlier_period")!.message).toContain("Payment is not tracked in OS");
      // History: both exits and the period are still on the record.
      expect((await admin(`select status, closed_by_rehire_at is not null as closed from employment_exits where employee_id = '${p.emp}' order by scheduled_at`))).toEqual([{ status: "effective", closed: true }, { status: "effective", closed: false }]);
      expect(first.exit.id).toBeTruthy();
    });

    it("carrying earlier days into the new period is never one person's decision: the HR Admin who confirmed the balance cannot also record the reconciliation", async () => {
      const p = await person(CO.a, "AE", { annual: 7 });
      await schedule(U.hrA1, p.emp, await day(-30));
      const res = await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${await day(-20)}', 'Returning')`);
      // Confirming the figure as it stands changes nothing on the ledger, so the confirmation itself needs no second reviewer.
      expect(Number((await confirmAnnual(U.hrA1, p.emp, 7)).annual.posted_delta)).toBe(0);
      expect(await position(p.emp)).toMatchObject({ available: 0 }); // still isolated
      await expect(call(U.hrA1, `hr_reconcile_period_balance('${res.period_id}', 'Carry them')`)).rejects.toThrow(/7 day\(s\) of the earlier period's Annual Leave would carry into the new period. A different HR Admin/);
      expect((await one(`select annual_balance_status as st from employment_periods where id = '${res.period_id}'`)).st).toBe("payment_not_tracked");
      expect(await call(U.hrA2, `hr_reconcile_period_balance('${res.period_id}', 'Finance confirmed the 7 days were not paid; agreed to carry them')`)).toMatchObject({ status: "reconciled", carried_days: 7, closing_entries: 0 });
      expect(await position(p.emp)).toMatchObject({ available: 7, confirmed: true });
    });

    it("an old account that was still active at rehire gets nothing back until a System Administrator records the access review", async () => {
      // A leaver from before this migration: no exit record, so the account was never deactivated and still holds its old role.
      const p = await legacyLeaver(CO.a, "AE", await day(-40));
      await admin(`insert into user_roles (user_id, role, company_id) values ('${p.user}', 'hr_admin', '${CO.a}')`);
      const sees = async () => ({
        role: (await asPerson(p.user, `select has_role('hr_admin', '${CO.a}') as r`))[0]!.r,
        me: (await asPerson(p.user, `select current_employee_id() as e`))[0]!.e,
        staff: (await asPerson(p.user, `select count(*)::int as c from employees`))[0]!.c,
        active: (await asPerson(p.user, `select pay_session_active() as a`))[0]!.a,
      });
      expect(await sees()).toMatchObject({ role: true, me: p.emp, active: true }); // before the rehire: the legacy gap (out of scope: no retrospective repair)
      const res = await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${await day(-2)}', 'Returning')`);
      expect(res).toMatchObject({ access_review_required: true });
      expect(await state(p.emp)).toMatchObject({ account: "active", active: true }); // the rehire changes no account and no grant
      expect(await sees()).toEqual({ role: false, me: null, staff: 0, active: false });
      const check = (await db.asUserCommit(p.user, async (q) => (await q("select session_employment_check() as r")).rows))[0]!.r as Row;
      expect(check).toMatchObject({ active: false, account_active: true, access_held: true });
      // the person cannot record their own review; HR cannot either
      await expect(call(p.user, `record_rehire_access_review('${p.user}', 'Me')`)).rejects.toThrow();
      await expect(call(U.hrA1, `record_rehire_access_review('${p.user}', 'Looks fine')`)).rejects.toThrow(/Only a System Administrator/);
      expect(await call(U.sys1, `record_rehire_access_review('${p.user}', 'HR Admin role confirmed for the new period')`)).toMatchObject({ status: "reviewed", replayed: false });
      expect(await sees()).toMatchObject({ role: true, me: p.emp, active: true });
    });

    it("a future-dated rehire: no access and no balance work before the new start date, even with the access review recorded", async () => {
      const p = await legacyLeaver(CO.a, "AE", await day(-40), { annual: 7 });
      await admin(`insert into user_roles (user_id, role, company_id) values ('${p.user}', 'line_manager', '${CO.a}')`);
      const res = await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${await day(5)}', 'Returning next week')`);
      expect(res).toMatchObject({ status: "rehired", annual_balance_status: "payment_not_tracked" });
      await call(U.sys1, `record_rehire_access_review('${p.user}', 'Line manager role kept')`);
      const role = async () => (await asPerson(p.user, `select has_role('line_manager', '${CO.a}') as r, current_employee_id() as e, pay_session_active() as a`))[0]!;
      expect(await role()).toEqual({ r: false, e: null, a: false });
      // The balance cannot be confirmed before the new period starts, so it cannot be reconciled and stays isolated.
      await expect(confirmAnnual(U.hrA1, p.emp, 7)).rejects.toThrow(/cannot be before the hire date/);
      await expect(call(U.hrA1, `hr_reconcile_period_balance('${res.period_id}', 'Early')`)).rejects.toThrow(/Confirm this person's Annual Leave balance/);
      await expect(book(p.emp)).rejects.toThrow(/earlier employment period has not been reconciled/);
      expect(await position(p.emp)).toMatchObject({ available: 0 });
      expect(await state(p.emp)).toMatchObject({ annual: 7, annual_rows: 1 });
    });

    // ---- Poland: the termination leave reconciliation belongs to ONE exit (remaining corrections; Q05/Q22/Q23, PEOPLE-05/19; 20270126000500 section 8b) ----
    const plRecords = (emp: string) => admin(`select to_jsonb(r) - 'id' as r, r.exit_id, r.termination_date::text as d from poland_termination_leave_reconciliations r where r.employee_id = '${emp}' order by r.created_at, r.termination_date`);
    const post = async (who: string, emp: string, days: number) => (await commit<Row>(who, `select applied_days::float as applied, excess_requiring_review::float as excess, already_posted from post_poland_termination_leave_adjustment('${emp}', ${days}, 'Fictional true-up')`))[0]!;
    const polandItem = (v: Row) => (v.live.figures.unresolved as Row[]).find((i) => i.code === "poland_reconciliation");

    it("CHANGED (was a known limitation): two exits in Poland around a rehire. Each exit has its own record; the first is kept as it was and never reused; nothing is credited twice or revived", async () => {
      const p = await person(CO.pl, "PL", { annual: 7 });
      const firstLast = await day(-30, "PL");
      await schedule(U.hrPl, p.emp, firstLast);
      const firstExit = (await exitOf(p.emp))!.id;

      // First exit: the true-up posts once and is tied to that exit. A retry answers "already posted" and writes nothing.
      expect(await post(U.hrPl, p.emp, -7)).toEqual({ applied: -7, excess: 0, already_posted: false });
      const afterFirst = await state(p.emp);
      expect(afterFirst).toMatchObject({ annual: 0, annual_rows: 2 });
      expect(await post(U.hrPl, p.emp, -7)).toEqual({ applied: 0, excess: 0, already_posted: true });
      expect(await post(U.hrPl, p.emp, 3)).toEqual({ applied: 0, excess: 0, already_posted: true }); // a retry with another amount changes nothing either
      expect(await state(p.emp)).toMatchObject({ annual: 0, annual_rows: 2 });
      const firstRecord = await plRecords(p.emp);
      expect(firstRecord).toHaveLength(1);
      expect(firstRecord[0]).toMatchObject({ exit_id: firstExit, d: firstLast });
      expect((await settlement(U.hrPl, p.emp)).live.inputs.leave.poland).toMatchObject({ recorded: true, ready: true, termination_date: firstLast, exit_id: firstExit, review: null, earlier_records: 0 });

      // Rehire, then a second exit.
      await call(U.hrPl, `hr_rehire_employee('${p.emp}', '${await day(-20, "PL")}', 'Returning')`);
      const secondLast = await day(-1, "PL");
      await schedule(U.hrPl, p.emp, secondLast, null, "Second exit");
      const secondExit = (await exitOf(p.emp))!.id;
      expect(secondExit).not.toBe(firstExit);

      // The statement reads THIS exit: nothing is recorded for it, and the first exit's figures are not shown as its own.
      let v = await settlement(U.hrPl, p.emp);
      expect(v.live.inputs.leave.poland).toMatchObject({ recorded: false, ready: false, termination_date: null, applied_days: null, review: "rehired_no_record", rehired: true, earlier_records: 1 });
      expect(polandItem(v)).toMatchObject({ kind: "blocking" });
      expect(polandItem(v)!.message).toMatch(/Needs HR review: this person was rehired.*The record of the earlier exit is kept and is not reused/);

      // The automatic true-up is refused for a second employment period: it posts nothing, writes no record and does not answer "already posted" from the first exit.
      const before = await state(p.emp);
      await expect(post(U.hrPl, p.emp, 4)).rejects.toThrow(/was rehired, so the automatic Annual Leave true-up does not apply to this exit.*Nothing was posted/);
      await expect(post(U.hrPl, p.emp, -4)).rejects.toThrow(/was rehired/);
      // The first exit's excess acknowledgement cannot be used for this exit either.
      await expect(call(U.hrPl, `acknowledge_poland_termination_leave_excess('${p.emp}')`)).rejects.toThrow(/No termination Annual Leave reconciliation exists/);
      expect(await state(p.emp)).toEqual(before);
      expect(await plRecords(p.emp)).toEqual(firstRecord);

      // HR's review route: confirming the ledger was reconciled by hand records a zero marker for THIS exit and posts nothing. Retries add nothing.
      await call(U.hrPl, `confirm_poland_termination_leave_manually_reconciled('${p.emp}')`);
      await call(U.hrPl, `confirm_poland_termination_leave_manually_reconciled('${p.emp}')`);
      expect(await post(U.hrPl, p.emp, 4)).toEqual({ applied: 0, excess: 0, already_posted: true }); // now answered by this exit's own record
      const both = await plRecords(p.emp);
      expect(both).toHaveLength(2);
      expect(both[0]).toEqual(firstRecord[0]); // prior evidence unchanged, field for field
      expect(both[1]).toMatchObject({ exit_id: secondExit, d: secondLast });
      expect(both[1]!.r).toMatchObject({ raw_delta_days: 0, applied_days: 0, excess_requiring_review_days: 0 });
      expect(await state(p.emp)).toEqual(before); // no ledger entry: no duplicate credit, no revived balance
      expect((await admin(`select count(*)::int as n from leave_ledger where employee_id = '${p.emp}' and reference_type = 'termination_settlement'`))[0]).toEqual({ n: 1 });
      v = await settlement(U.hrPl, p.emp);
      expect(v.live.inputs.leave.poland).toMatchObject({ recorded: true, ready: true, termination_date: secondLast, exit_id: secondExit, review: null, earlier_records: 1 });
      expect(polandItem(v)).toBeUndefined();
      // Payment is still not recorded anywhere: exit leave pay stays withheld for its method.
      expect((v.live.figures.unresolved as Row[]).some((i) => i.code === "exit_leave_method" && i.kind === "blocking")).toBe(true);
    });

    it("a rehired person whose earlier period still holds unreconciled Annual Leave: the second exit cannot be confirmed over it; the earlier days stay reported apart for HR", async () => {
      const p = await person(CO.pl, "PL", { annual: 7 });
      await schedule(U.hrPl, p.emp, await day(-30, "PL"));
      await call(U.hrPl, `confirm_poland_termination_leave_manually_reconciled('${p.emp}')`); // first exit: HR confirmed by hand, the 7 days stay on the ledger
      const first = await plRecords(p.emp);
      const res = await call(U.hrPl, `hr_rehire_employee('${p.emp}', '${await day(-20, "PL")}', 'Returning')`);
      expect(res).toMatchObject({ annual_balance_status: "payment_not_tracked" });
      await schedule(U.hrPl, p.emp, await day(-1, "PL"), null, "Second exit");
      const before = await state(p.emp);
      await expect(call(U.hrPl, `confirm_poland_termination_leave_manually_reconciled('${p.emp}')`)).rejects.toThrow(/earlier employment period has not been reconciled yet.*Nothing was recorded/);
      await expect(post(U.hrPl, p.emp, -7)).rejects.toThrow(/was rehired/);
      expect(await state(p.emp)).toEqual(before);
      expect(await plRecords(p.emp)).toEqual(first);
      const v = await settlement(U.hrPl, p.emp);
      expect(v.live.inputs.leave).toMatchObject({ earlier_period_days: 7 });
      expect(v.live.inputs.leave.poland).toMatchObject({ recorded: false, ready: false, review: "rehired_no_record" });
      expect(polandItem(v)).toMatchObject({ kind: "blocking" });
    });

    it("a record made before exits were recorded: it serves a person who was never rehired, and is ambiguous (kept, not reused, for HR review) once they were", async () => {
      const p = await person(CO.pl, "PL");
      const firstLast = await day(-30, "PL");
      await schedule(U.hrPl, p.emp, firstLast);
      // FIXTURE: a record as 20261102000000 wrote it, with no exit attached.
      await admin(`insert into poland_termination_leave_reconciliations (employee_id, termination_date, raw_delta_days, applied_days, created_by) values ('${p.emp}', '${firstLast}', 0, 0, '${U.hrPl}')`);
      const legacy = await plRecords(p.emp);
      expect((await settlement(U.hrPl, p.emp)).live.inputs.leave.poland).toMatchObject({ recorded: true, ready: true, exit_id: null, termination_date: firstLast, review: null });
      expect(await post(U.hrPl, p.emp, 2)).toMatchObject({ already_posted: true });

      await call(U.hrPl, `hr_rehire_employee('${p.emp}', '${await day(-20, "PL")}', 'Returning')`);
      await schedule(U.hrPl, p.emp, await day(-1, "PL"), null, "Second exit");
      const v = await settlement(U.hrPl, p.emp);
      expect(v.live.inputs.leave.poland).toMatchObject({ recorded: false, ready: false, termination_date: null, review: "earlier_record_unattributed", earlier_records: 1 });
      expect(polandItem(v)!.message).toMatch(/Needs HR review: this person was rehired/);
      const rowsBefore = (await state(p.emp)).annual_rows;
      await expect(post(U.hrPl, p.emp, 1)).rejects.toThrow(/was rehired/);
      expect((await state(p.emp)).annual_rows).toBe(rowsBefore);
      expect(await plRecords(p.emp)).toEqual(legacy);
    });

    it("a corrected last day in Poland: the true-up is not run again or changed; the record keeps the date it was made for and the statement waits for HR review", async () => {
      const p = await person(CO.pl, "PL", { annual: 7 });
      const original = await day(-10, "PL"); const corrected = await day(-14, "PL");
      await schedule(U.hrPl, p.emp, original);
      expect(await post(U.hrPl, p.emp, -3)).toEqual({ applied: -3, excess: 0, already_posted: false });
      const record = await plRecords(p.emp);
      const before = await state(p.emp);
      await admin(`insert into user_roles (user_id, role, company_id) values ('${U.ceoA}', 'ceo', '${CO.pl}') on conflict do nothing`); // FIXTURE: a second reviewer for the Polish company
      const impact = await call(U.hrPl, `hr_exit_correction_impact('${p.emp}', '${corrected}')`);
      expect(impact.poland_true_up_recorded_for).toBe(original);
      const req = await call(U.hrPl, `hr_request_exit_correction('${p.emp}', '${corrected}', 'Handover record shows the earlier date')`);
      expect(await call(U.ceoA, `hr_decide_exit_correction('${req.correction_id}', true, null)`)).toMatchObject({ status: "approved", last_day: corrected });
      expect(await state(p.emp)).toMatchObject({ last_day: corrected, annual: before.annual, annual_rows: before.annual_rows });
      expect(await plRecords(p.emp)).toEqual(record); // still the original date and figures
      // Retries after the correction post nothing and add no record.
      expect(await post(U.hrPl, p.emp, -5)).toEqual({ applied: 0, excess: 0, already_posted: true });
      await call(U.hrPl, `confirm_poland_termination_leave_manually_reconciled('${p.emp}')`);
      expect(await plRecords(p.emp)).toEqual(record);
      expect(await state(p.emp)).toMatchObject({ annual: before.annual, annual_rows: before.annual_rows });
      const v = await settlement(U.hrPl, p.emp);
      expect(v.live.inputs.leave.poland).toMatchObject({ recorded: true, ready: false, termination_date: original, review: "last_day_changed" });
      expect(polandItem(v)!.message).toMatch(/Needs HR review: Poland's Annual Leave was reconciled for a different last day.*nothing is posted again automatically/);
    });

    it("a period that ended with no Annual Leave needs no reconciliation; a later exit in the new period forfeits only the new period's credit", async () => {
      const p = await person(CO.a, "AE", { recovery: 2, linked: false });
      await schedule(U.hrA1, p.emp, await day(-40));
      const res = await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${await day(-20)}', 'Returning')`);
      expect(res).toMatchObject({ annual_balance_status: "none", access_review_required: false });
      await admin(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days) values ('${p.emp}', 'annual', current_date + 5, current_date + 6, 2)`);
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by) values ('${p.emp}', current_date - 5, 'earned', 1, 'manager_grant', '${U.hrA1}')`);
      expect(await schedule(U.hrA1, p.emp, await day(-1), null, "Second exit")).toMatchObject({ status: "effective" });
      expect(await state(p.emp)).toMatchObject({ status: "terminated", recovery: 0, forfeitures: 2 });
      expect((await exitOf(p.emp))!.forfeited).toBe(1);
      const again = await call(U.hrA1, `hr_rehire_employee('${p.emp}', '${await today("AE")}', 'Returning again')`);
      expect(again).toMatchObject({ period_no: 2 });
    });

    it("only a leaver can be rehired, never by themselves, and a scheduled exit must be settled first", async () => {
      const active = await person(CO.a, "AE");
      await expect(call(U.hrA1, `hr_rehire_employee('${active.emp}', '${await day(1)}', 'x')`)).rejects.toThrow(/Only a person whose employment has ended/);
      const p = await legacyLeaver(CO.a, "AE", "2026-10-31");
      await admin(`insert into user_roles (user_id, role, company_id) values ('${p.user}', 'hr_admin', '${CO.a}')`);
      await expect(call(p.user, `hr_rehire_employee('${p.emp}', '${await day(1)}', 'Me again')`)).rejects.toThrow(/your own employment/);
      expect(await state(p.emp)).toMatchObject({ status: "terminated", last_day: "2026-10-31" });
    });
  });
});

// The owner pack for row 93, rehearsed on its own disposable database: preflight, the migration a second time, verification, a failure case and forward recovery.
describe("Row 93 owner pack: preflight, verify and forward recovery (supabase/manual-sql/hrb1_r93_*)", () => {
  const db = new RlsTestDatabase();
  const REPO = path.resolve(__dirname, "../../..");
  const file = (name: string) => readFileSync(path.join(REPO, "supabase/manual-sql", name), "utf8");
  const MIGRATION = readFileSync(path.join(REPO, "supabase/migrations/20270126000500_hr_employment_exit_access_rehire.sql"), "utf8");
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const rowsOf = (name: string) => admin<{ row_no: number; kind: string; check_name: string; result: string; detail: string }>(file(name));
  const call = async (user: string, sql: string) => (await db.asUserCommit(user, async (q) => (await q(`select ${sql} as r`)).rows as { r: Row }[]))[0]!.r;
  const C = id(); const HR = id(); const HR2 = id();
  let n = 0;
  async function person() {
    const user = id(); const emp = id(); n += 1;
    await admin(`insert into auth.users (id, email) values ('${user}', 'pack-person-${n}@example.test'); update profiles set account_status = 'active' where id = '${user}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${emp}', '${user}', 'P-${n}', '${C}', 'AE', 'Pack', 'Person ${n}', '2024-01-01');`);
    return { user, emp };
  }
  const status = async (emp: string) => (await admin<{ s: string; d: string | null; active: boolean }>(`select e.employment_status as s, e.termination_date::text as d, p.is_active as active from employees e join profiles p on p.id = e.user_id where e.id = '${emp}'`))[0]!;
  const day = async (offset: number) => (await admin<{ d: string }>(`select (hr_business_date('AE', now()) + ${offset})::text as d`))[0]!.d;

  beforeAll(async () => {
    await db.setup();
    // The harness's blanket test grant gives signed-in people every privilege on every table and function. The migration is idempotent, so running the FILE again restores exactly
    // what it withdraws (the same technique the harness uses for the gated stage). This is also the "install again" rehearsal.
    await db.seed(MIGRATION);
    await admin(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${C}', 'Pack Test Trading', 'AE', 'AED');
      insert into auth.users (id, email) values ('${HR}', 'pack-hr-1@example.test'), ('${HR2}', 'pack-hr-2@example.test'); update profiles set account_status = 'active';
      insert into user_roles (user_id, role, company_id) values ('${HR}', 'hr_admin', '${C}'), ('${HR2}', 'hr_admin', '${C}');`);
  }, 180_000);
  afterAll(async () => db.teardown());

  it("the three files are read-only or one transaction, name no schedule, and carry the same state block as each other", () => {
    const state = (t: string) => t.slice(t.indexOf("-- hrb1-r93-state:begin"), t.indexOf("-- hrb1-r93-state:end"));
    const pre = file("hrb1_r93_00_preflight_readonly.sql"); const ver = file("hrb1_r93_20_verify_readonly.sql"); const rec = file("hrb1_r93_90_forward_recovery.sql");
    expect(state(pre).length).toBeGreaterThan(500);
    expect(state(ver)).toBe(state(pre));
    expect(rec.split(state(pre)).length - 1).toBe(2); // checked before any write and again before commit
    for (const readOnly of [pre, ver]) expect(readOnly).not.toMatch(/^\s*(insert|update|delete|create|alter|drop|grant|revoke|truncate|begin|commit)\b/im);
    expect(rec.match(/^begin;$/gm)).toHaveLength(1);
    expect(rec.match(/^commit;$/gm)).toHaveLength(1);
    for (const t of [pre, ver, rec, MIGRATION]) expect(t).not.toMatch(/cron\.schedule|cron\.alter_job|create extension/i);
    // the fingerprints in the migration's own guard are the ones the files recognise
    for (const fp of state(pre).match(/'[0-9a-f]{32}'/g)!) expect(MIGRATION).toContain(fp);
    // forward only: the recovery file never re-creates a replaced function
    for (const fn of ["terminate_employee", "forfeit_recovery_leave_on_termination", "set_account_status", "guard_employee_self_update", "guard_profiles_self_update", "employees_exit_guard",
      "pay_session_active", "session_account_active", "has_role", "has_role_any_scope", "current_employee_id", "employee_private_fields"]) {
      expect(rec).not.toMatch(new RegExp(`create or replace function public\\.${fn}\\b`));
    }
  });

  it("installed (and installed again): the preflight says INSTALLED and every verification check passes", async () => {
    expect((await rowsOf("hrb1_r93_00_preflight_readonly.sql")).find((r) => r.row_no === 1)!.result).toBe("PASS: INSTALLED");
    const checks = (await rowsOf("hrb1_r93_20_verify_readonly.sql")).filter((r) => r.kind === "check");
    expect(checks).toHaveLength(23); // round 2: rows 21 and 22 (the session switches) and 24 (rehire) were added; remaining corrections: rows 25 (the other modules) and 26 (Poland, one reconciliation per exit)
    expect(checks.filter((r) => r.result !== "PASS").map((r) => `${r.row_no} ${r.check_name}`)).toEqual([]);
  });

  it("round 2: the access-list check reads every API role, so one stray grant fails it and names the function; it never samples", async () => {
    const row8 = async () => (await rowsOf("hrb1_r93_20_verify_readonly.sql")).find((r) => r.row_no === 8)!;
    expect(await row8()).toMatchObject({ result: "PASS", detail: "34 functions: 17 internal with no API role, 16 for signed-in people only, 1 (hr_process_due_exits) for the service role only" });
    // the hosted default this guards against: a NEW function is executable by anon, authenticated and service_role unless revoked
    for (const [grant, fn, found, want] of [
      ["service_role", "public._hr_process_exit(uuid,timestamptz,text)", "service_role", "none"],
      ["authenticated", "public._hr_access_held()", "authenticated", "none"],
      ["service_role", "public.hr_rehire_employee(uuid,date,text)", "authenticated,service_role", "authenticated"],
      ["public", "public.hr_schedule_exit(uuid,date,timestamptz,text)", "PUBLIC,authenticated", "authenticated"],
      ["authenticated", "public.hr_process_due_exits(timestamptz)", "authenticated,service_role", "service_role"],
    ] as const) {
      await admin(`grant execute on function ${fn} to ${grant}`);
      try {
        const r = await row8();
        expect(r.result).toBe("FAIL");
        expect(r.detail).toBe(`${fn}: found [${found}], intended [${want}]`);
      } finally {
        await admin(`revoke execute on function ${fn} from ${grant}`);
      }
    }
    expect((await row8()).result).toBe("PASS");
    // row 13 states that it is not the R0A verdict and names the file that is
    const row13 = (await rowsOf("hrb1_r93_20_verify_readonly.sql")).find((r) => r.row_no === 13)!;
    expect(row13.check_name).toMatch(/NOT THE R0A VERDICT/);
    expect(row13.check_name).toMatch(/r0a_20_verify_readonly\.sql/);
    // and the unchanged R0A verifier itself reads CORRECTED with all 8 checks OK on this database (row 93 installed)
    const r0a = await admin<{ row_no: number; kind: string; result: string }>(file("r0a_20_verify_readonly.sql"));
    const r0aChecks = r0a.filter((r) => r.kind === "check");
    expect(r0aChecks).toHaveLength(8);
    expect(r0aChecks.find((r) => r.row_no === 1)!.result).toBe("OK: CORRECTED");
    expect(r0aChecks.filter((r) => !r.result.startsWith("OK"))).toEqual([]);
  });

  it("failure case: a replaced function changed by someone else is UNRECOGNISED; the migration and the recovery file both refuse and change nothing", async () => {
    const before = (await admin<{ src: string }>(`select prosrc as src from pg_proc where oid = 'public.guard_profiles_self_update()'::regprocedure`))[0]!.src;
    await admin(`create or replace function public.guard_profiles_self_update() returns trigger language plpgsql as $f$ begin /* a later edit by someone else */ return new; end; $f$`);
    try {
      expect((await rowsOf("hrb1_r93_00_preflight_readonly.sql")).find((r) => r.row_no === 1)!.result).toBe("FAIL: UNRECOGNISED");
      const failed = (await rowsOf("hrb1_r93_20_verify_readonly.sql")).filter((r) => r.kind === "check" && r.result !== "PASS").map((r) => r.row_no);
      expect(failed).toEqual(expect.arrayContaining([1, 7]));
      await expect(db.seed(MIGRATION)).rejects.toThrow(/was written from other definitions of: public\.guard_profiles_self_update\(\)/);
      await db.seed("rollback");
      await expect(db.seed(file("hrb1_r93_90_forward_recovery.sql"))).rejects.toThrow(/only for a database where migration 20270126000500 is fully installed/);
      await db.seed("rollback");
      // nothing was changed by either refusal: the foreign body is still there and so is the scheduled run
      expect((await admin<{ src: string }>(`select prosrc as src from pg_proc where oid = 'public.guard_profiles_self_update()'::regprocedure`))[0]!.src).toContain("a later edit by someone else");
      expect((await admin<{ src: string }>(`select prosrc as src from pg_proc where oid = 'public.hr_process_due_exits(timestamptz)'::regprocedure`))[0]!.src).toContain("_hr_process_exit(");
    } finally {
      await db.seed("rollback").catch(() => undefined);
      await admin(`create or replace function public.guard_profiles_self_update() returns trigger language plpgsql as $hrb1fix$${before}$hrb1fix$`);
    }
    expect((await rowsOf("hrb1_r93_00_preflight_readonly.sql")).find((r) => r.row_no === 1)!.result).toBe("PASS: INSTALLED");
  });

  it("forward recovery switches the new actions off, keeps every protection, is safe to repeat, and the migration switches them back on", async () => {
    const scheduled = await person(); const leaver = await person(); const late = await person(); const cut = await person();
    // before recovery: one exit scheduled for later, one person already gone, one cutoff already due but unprocessed
    await call(HR, `hr_schedule_exit('${scheduled.emp}', '${await day(10)}', null, 'Planned exit')`);
    await call(HR, `hr_schedule_exit('${leaver.emp}', '${await day(-3)}', null, 'Left')`);
    await call(HR, `hr_schedule_exit('${cut.emp}', '${await day(20)}', (now() + interval '1 hour')::text::timestamptz, 'Early cutoff')`);
    await admin(`update employment_exits set access_cutoff_at = now() - interval '1 minute' where employee_id = '${cut.emp}'`);
    expect(await status(leaver.emp)).toMatchObject({ s: "terminated", d: await day(-3), active: false });

    const ownRecord = async (who: { user: string; emp: string }) => (await db.asUser(who.user, async (q) => (await q(`select id from employees where id = '${who.emp}'`)).rows)).length;
    expect(await ownRecord(cut)).toBe(0); // installed: closed at the cutoff instant with nothing processed
    expect(await ownRecord(scheduled)).toBe(1);

    await db.seed(file("hrb1_r93_90_forward_recovery.sql"));
    await db.seed(file("hrb1_r93_90_forward_recovery.sql")); // a repeat changes nothing
    expect((await rowsOf("hrb1_r93_00_preflight_readonly.sql")).find((r) => r.row_no === 1)!.result).toBe("PASS: SWITCHED_OFF");
    const checks = (await rowsOf("hrb1_r93_20_verify_readonly.sql")).filter((r) => r.kind === "check");
    // CHANGED (round 2, installation review): while forward recovery is in force row 1 no longer says PASS; it names the state. Every other row still passes.
    expect(checks.filter((r) => r.result !== "PASS").map((r) => `${r.row_no} ${r.result}`)).toEqual(["1 SWITCHED OFF (forward recovery is in force; this is not an installed reading)"]);

    // OFF: the scheduled run and the own-session check apply nothing
    const run = (await admin<{ r: Row }>(`select hr_process_due_exits(now() + interval '90 days') as r`))[0]!.r;
    expect(run).toMatchObject({ switched_off: true, effects_applied: 0, access_removed: 0 });
    expect(await status(scheduled.emp)).toMatchObject({ s: "active", d: null, active: true });
    // BEFORE the switch-off (installed): the person whose cutoff is due but unprocessed already reads nothing, although the account row still says active
    // (asserted just above the recovery run, below). SWITCHED OFF: the session helpers answer as they did before the migration, so that session is open again
    // until HR presses Apply now. This is the stated cost of switching off.
    expect(await call(cut.user, `session_employment_check()`)).toMatchObject({ active: true, cutoff_applied: false, switched_off: true, access_held: false });
    expect((await status(cut.emp)).active).toBe(true);
    expect(await ownRecord(cut)).toBe(1);
    // OFF: nothing can be scheduled for today or later; correction and rehire are not callable
    await expect(call(HR, `hr_schedule_exit('${late.emp}', '${await day(5)}', null, 'Later')`)).rejects.toThrow(/switched off at the moment/);
    await expect(call(HR, `hr_schedule_exit('${late.emp}', '${await day(0)}', null, 'Today')`)).rejects.toThrow(/switched off at the moment/);
    await expect(call(HR, `hr_rehire_employee('${leaver.emp}', '${await day(1)}', 'Back')`)).rejects.toThrow(/permission denied for function hr_rehire_employee/);
    await expect(call(HR, `hr_request_exit_correction('${leaver.emp}', '${await day(-4)}', 'Wrong day')`)).rejects.toThrow(/permission denied for function hr_request_exit_correction/);
    expect(await status(late.emp)).toMatchObject({ s: "active", d: null });
    // STILL ON: ending employment that has already ended, cancelling a scheduled exit, HR applying what is due
    expect(await call(HR, `hr_schedule_exit('${late.emp}', '${await day(-1)}', null, 'Left yesterday')`)).toMatchObject({ status: "effective", effect_applied: true });
    expect(await status(late.emp)).toMatchObject({ s: "terminated", d: await day(-1), active: false });
    const cutExit = (await admin<{ id: string }>(`select id from employment_exits where employee_id = '${cut.emp}'`))[0]!.id;
    expect(await call(HR, `hr_apply_exit_now('${cutExit}')`)).toMatchObject({ access: "deactivated", effect_applied: false });
    const schedExit = (await admin<{ id: string }>(`select id from employment_exits where employee_id = '${scheduled.emp}'`))[0]!.id;
    expect(await call(HR, `hr_cancel_exit('${schedExit}', 'Staying')`)).toMatchObject({ status: "cancelled" });
    // KEPT: the PEOPLE-01 protection (a leaver's last day is not overwritten by the old call or by a plain update)
    await db.asUserCommit(HR, async (q) => { await q(`select terminate_employee('${leaver.emp}', current_date)`); });
    expect((await status(leaver.emp)).d).toBe(await day(-3));
    await expect(db.asUserCommit(HR, async (q) => { await q(`update employees set termination_date = current_date where id = '${leaver.emp}'`); })).rejects.toThrow();
    expect((await status(leaver.emp)).d).toBe(await day(-3));

    // back ON: the migration again
    await db.seed(MIGRATION);
    expect((await rowsOf("hrb1_r93_00_preflight_readonly.sql")).find((r) => r.row_no === 1)!.result).toBe("PASS: INSTALLED");
    expect((await rowsOf("hrb1_r93_20_verify_readonly.sql")).filter((r) => r.kind === "check" && r.result !== "PASS")).toEqual([]);
    const again = await person();
    expect(await call(HR, `hr_schedule_exit('${again.emp}', '${await day(5)}', null, 'Later')`)).toMatchObject({ status: "scheduled" });
    // back ON: a due, unprocessed cutoff closes the open session again
    await call(HR, `hr_schedule_exit('${again.emp}', '${await day(5)}', null, 'Later')`);
    expect(await ownRecord(again)).toBe(1);
    await admin(`update employment_exits set access_cutoff_at = now() - interval '1 minute' where employee_id = '${again.emp}'`);
    expect(await ownRecord(again)).toBe(0);
    expect(await call(HR, `hr_rehire_employee('${leaver.emp}', '${await day(1)}', 'Back')`)).toMatchObject({ status: "rehired" });
  }, 120_000);
});
