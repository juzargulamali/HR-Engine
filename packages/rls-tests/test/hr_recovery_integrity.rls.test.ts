import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";

// 20270126000600_hr_leave_ledger_integrity.sql, part B (HR Batch 1, R0D): Recovery ledger integrity, Recovery limits per break, credit holds and extensions,
// the manager's confirmation before HR restores leave for work on a leave day, and no self-correction of attendance.
// Fictional data only. Country AE: Asia/Dubai, working week Monday to Friday, working-day deduction (policy payload {}).
const id = () => randomUUID();
const POLICY = id();
const CO = { a: id(), b: id() };
// hr and hr2 are HR Admins of company A (hr2 is also an employee there), hrB of company B, mgr is a line manager and an employee of company A.
const U = { hr: id(), hr2: id(), hrB: id(), mgr: id(), lead: id() };
const E = { hr2: id(), mgr: id(), lead: id() };
const UID: Record<string, string> = {};
const EMP: Record<string, string> = {};
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";

describe("HR Batch 1 R0D part B: Recovery Leave integrity", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  const admin = async (sql: string, params?: unknown[]) => (await (params ? (db as unknown as { pool: { query: (s: string, p: unknown[]) => Promise<{ rows: Row[] }> } }).pool.query(sql, params) : db.seed(sql))).rows as Row[];
  const call = <T = Row>(uid: string | null, sql: string, params: unknown[] = []) => db.asUserCommit(uid, async (q) => (await q(sql, params)).rows[0] as T);
  const read = <T = Row>(uid: string | null, sql: string, params: unknown[] = []) => db.asUser(uid, async (q) => (await q(sql, params)).rows as T[]);

  /** an employee of company A (or B) with their own account, reporting to the manager */
  async function employee(key: string, company = CO.a) {
    n += 1;
    UID[key] = id();
    EMP[key] = id();
    await admin(`insert into auth.users (id, email) values ('${UID[key]}', 'r94b${n}@example.invalid');
      insert into profiles (id, email, full_name) values ('${UID[key]}', 'r94b${n}@example.invalid', 'Fictional Person${n}') on conflict (id) do nothing;
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id)
      values ('${EMP[key]}', '${UID[key]}', 'R94B${n}', '${company}', 'AE', 'Fictional', 'Person${n}', '2024-01-01', ${company === CO.a ? `'${E.mgr}'` : "null"})`);
    return EMP[key]!;
  }
  /** everything that must be identical before and after a refused action */
  const state = async (emp: string) =>
    JSON.stringify(
      (
        await admin(`select
          (select coalesce(json_agg(json_build_array(id, entry_type, days, expiry_date, reference_type, reference_id, reversal_of_id, created_by, note) order by id), '[]'::json) from comp_day_ledger where employee_id = '${emp}') as comp,
          (select coalesce(json_agg(json_build_array(id, entry_type, amount_days, reference_id, reversal_of_id) order by id), '[]'::json) from leave_ledger where employee_id = '${emp}') as leave,
          (select coalesce(json_agg(json_build_array(id, status, start_date, end_date) order by id), '[]'::json) from leave_requests where employee_id = '${emp}') as requests,
          (select coalesce(json_agg(json_build_array(id, status, decided_by, recovery_days) order by id), '[]'::json) from recovery_limit_exceptions where employee_id = '${emp}') as exceptions,
          (select coalesce(json_agg(json_build_array(id, status) order by id), '[]'::json) from recovery_credit_holds where employee_id = '${emp}') as holds,
          (select coalesce(json_agg(json_build_array(id, new_expiry_date) order by id), '[]'::json) from recovery_credit_extensions where employee_id = '${emp}') as extensions,
          (select coalesce(json_agg(json_build_array(id, confirmed_days) order by id), '[]'::json) from leave_day_work_confirmations where employee_id = '${emp}') as confirmations,
          (select coalesce(json_agg(json_build_array(id, decision, restored_days) order by id), '[]'::json) from leave_day_reviews where employee_id = '${emp}') as reviews,
          (select coalesce(json_agg(json_build_array(id, entity_id, decision) order by id), '[]'::json) from approvals where entity_id in (select id from leave_requests where employee_id = '${emp}' union select id from recovery_credit_requests where employee_id = '${emp}')) as approvals`)
      )[0],
    );
  /** refused with the given message, and nothing about the employee changed */
  async function refused(emp: string, action: () => Promise<unknown>, message: RegExp) {
    const before = await state(emp);
    await expect(action()).rejects.toThrow(message);
    expect(await state(emp)).toBe(before);
  }
  /** a credit seeded as the owner (no signed-in person): the trusted path */
  async function credit(emp: string, days: number, earned: string, expiry: string | null, source = "holiday_worked") {
    const c = id();
    await admin(`insert into comp_day_ledger (id, employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at)
      values ('${c}', '${emp}', '${earned}', 'earned', ${days}, '${source}', ${expiry ? `'${expiry}'` : "null"}, '${U.hr}', now() - interval '2 days')`);
    return c;
  }
  const spendable = async (emp: string) => Number((await admin(`select comp_day_spendable('${emp}')::float8 as v`))[0]!.v);

  beforeAll(async () => {
    await db.setup();
    // Row 113 changed the order (manager confirms, then one HR decision), proved in hr_leave_manager_then_hr.rls.test.ts. This suite proves the rules underneath,
    // and HR agreements recorded before row 113, so it runs with the owner's forward-recovery switch off.
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_manager_then_hr', false, 'test: earlier order') on conflict (key) do update set enabled = false`);
    await admin(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'hr@example.invalid'), ('${U.hr2}', 'hr2@example.invalid'), ('${U.hrB}', 'hrb@example.invalid'), ('${U.mgr}', 'mgr@example.invalid'), ('${U.lead}', 'lead@example.invalid');
      insert into profiles (id, email, full_name) values ('${U.hr}', 'hr@example.invalid', 'Fictional HR One'), ('${U.hr2}', 'hr2@example.invalid', 'Fictional HR Two'), ('${U.hrB}', 'hrb@example.invalid', 'Fictional HR B'),
        ('${U.mgr}', 'mgr@example.invalid', 'Fictional Manager'), ('${U.lead}', 'lead@example.invalid', 'Fictional Lead') on conflict (id) do nothing;
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hr2}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.mgr}', 'line_manager', '${CO.a}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.mgr}', '${U.mgr}', 'R94B-M', '${CO.a}', 'AE', 'Fictional', 'Manager', '2023-01-01'),
        ('${E.hr2}', '${U.hr2}', 'R94B-H', '${CO.a}', 'AE', 'Fictional', 'HrTwo', '2023-01-01'),
        ('${E.lead}', '${U.lead}', 'R94B-L', '${CO.a}', 'AE', 'Fictional', 'Lead', '2023-01-01');
      update employees set manager_id = '${E.mgr}' where id in ('${E.hr2}', '${E.lead}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${POLICY}', 'recovery', 'Recovery Leave', 'annual_grant');
      insert into public_holidays (country_code, holiday_date, name) values ('AE', '2027-03-10', 'Fictional midweek holiday'), ('AE', '2028-01-03', 'Fictional new year holiday'), ('AE', '2099-12-01', 'Fictional far-future holiday: the calendar for 2099 exists') on conflict do nothing`);
    // HR Batch 1 round 2: a calendar counts for a day count only once HR has confirmed it. These fictional calendars are confirmed as fixtures.
    for (const year of [2027, 2028, 2099]) await confirmFixtureCalendar(db, "AE", year);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 180_000);
  afterAll(async () => {
    await db.teardown();
  });

  // ------------------------------------------------------------------------------------------------------------------------------------------------
  describe("1. Recovery ledger: manual entries, the real actor, no self-posting, original entries kept", () => {
    const manual = (uid: string, emp: string, o: { type?: string; days?: number; note?: string | null; by?: string; ref?: boolean; reversalOf?: string | null; expiry?: string | null }) =>
      call(uid, `insert into comp_day_ledger (employee_id, txn_date, entry_type, days, note, reference_type, reference_id, reversal_of_id, expiry_date, created_by)
        values ($1, current_date, $2::comp_day_entry_type, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [emp, o.type ?? "adjustment", o.days ?? -1, o.note === undefined ? "Fixture: counted twice in the old sheet" : o.note, o.ref === false ? null : "manual_adjustment", o.ref === false ? null : emp, o.reversalOf ?? null, o.expiry ?? null, o.by ?? uid]);

    it("an HR Admin cannot type in a credit: earned, a positive adjustment, a refund, a redemption and an expiry are all refused, nothing changes", async () => {
      const emp = await employee("manual");
      const c = await credit(emp, 2, "2026-11-01", "2099-01-01");
      await refused(emp, () => manual(U.hr, emp, { type: "earned", days: 1 }), /row-level security|can only reduce a balance/);
      await refused(emp, () => manual(U.hr, emp, { type: "adjustment", days: 1 }), /row-level security|can only reduce a balance/);
      await refused(emp, () => manual(U.hr, emp, { type: "reversal", days: 1, reversalOf: c }), /row-level security|can only reduce a balance/);
      await refused(emp, () => manual(U.hr, emp, { type: "redeemed", days: -1 }), /row-level security|can only reduce a balance/);
      await refused(emp, () => manual(U.hr, emp, { type: "expired", days: -1 }), /row-level security|can only reduce a balance/);
      expect(await spendable(emp)).toBe(2);
    });

    it("a manual reduction needs a reason, a reference and the real actor; then it posts once under the HR Admin's own name", async () => {
      const emp = await employee("manual2");
      const c = await credit(emp, 2, "2026-11-01", "2099-01-01");
      await refused(emp, () => manual(U.hr, emp, { note: null }), /row-level security|written reason/);
      await refused(emp, () => manual(U.hr, emp, { note: "   " }), /row-level security|written reason/);
      await refused(emp, () => manual(U.hr, emp, { ref: false }), /row-level security|needs a reference/);
      await refused(emp, () => manual(U.hr, emp, { by: U.hr2 }), /row-level security|recorded under the person who made it/); // misstated creator
      await refused(emp, () => manual(U.hr, emp, { type: "reversal", days: -3, reversalOf: c }), /cannot be larger than it/);
      await refused(emp, () => manual(U.hr, emp, { expiry: "2099-01-01" }), /cannot carry an expiry date/);
      const row = await manual(U.hr, emp, { days: -0.5 });
      const saved = (await admin(`select entry_type, days::float8 as days, created_by, note, reference_type from comp_day_ledger where id = '${row.id}'`))[0]!;
      expect(saved).toMatchObject({ entry_type: "adjustment", days: -0.5, created_by: U.hr, reference_type: "manual_adjustment" });
      expect(saved.note).toMatch(/counted twice/);
      const linked = await manual(U.hr, emp, { type: "reversal", days: -0.5, reversalOf: c });
      expect((await admin(`select reversal_of_id from comp_day_ledger where id = '${linked.id}'`))[0]!.reversal_of_id).toBe(c);
      // the original credit row is untouched
      expect((await admin(`select days::float8 as days, expiry_date::text as e from comp_day_ledger where id = '${c}'`))[0]).toMatchObject({ days: 2, e: "2099-01-01" });
    });

    it("self refused: an HR Admin cannot post to their own Recovery balance, even a reduction", async () => {
      await credit(E.hr2, 2, "2026-11-01", "2099-01-01");
      await refused(E.hr2, () => manual(U.hr2, E.hr2, { days: -1 }), /row-level security|your own Recovery Leave balance/);
      await refused(E.hr2, () => manual(U.hr2, E.hr2, { type: "earned", days: 1 }), /row-level security|can only reduce|your own/);
    });

    it("another company's HR Admin is refused, and an employee or a manager cannot post at all", async () => {
      const emp = await employee("othercompany");
      await credit(emp, 1, "2026-11-01", "2099-01-01");
      const NOT_HR = /Only an HR Admin of the employee's company may post to the Recovery Leave ledger/;
      await refused(emp, () => manual(U.hrB, emp, { days: -1 }), NOT_HR);
      await refused(emp, () => manual(UID.othercompany!, emp, { days: -1 }), NOT_HR);
      await refused(emp, () => manual(U.mgr, emp, { days: -1 }), NOT_HR);
      await refused(emp, () => call(null, `insert into comp_day_ledger (employee_id, txn_date, entry_type, days, created_by) values ('${emp}', current_date, 'adjustment', -1, '${U.hr}')`), /row-level security|permission denied|Sign in/);
    });

    it("original entries are kept: a signed-in person cannot edit or delete a ledger row", async () => {
      const emp = await employee("immutable");
      const c = await credit(emp, 1, "2026-11-01", "2099-01-01");
      const before = await state(emp);
      // row-level security hides the row from UPDATE and DELETE (no policy): nothing is changed, whoever asks
      for (const uid of [U.hr, UID.immutable!, U.mgr]) {
        await db.asUserCommit(uid, async (q) => { await q(`update comp_day_ledger set days = 30, expiry_date = '2199-01-01' where id = '${c}'`); }).catch(() => undefined);
        await db.asUserCommit(uid, async (q) => { await q(`delete from comp_day_ledger where id = '${c}'`); }).catch(() => undefined);
      }
      expect(await state(emp)).toBe(before);
      // and the guard itself refuses an edit made on behalf of a signed-in person by a privileged function (simulated: owner role, signed-in identity)
      const client = new Client({ connectionString: ADMIN_URL.replace(/\/[^/]*$/, `/${db.dbName}`) });
      await client.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U.hr, role: "authenticated" })]);
        await expect(client.query(`update comp_day_ledger set days = 30 where id = '${c}'`)).rejects.toThrow(/never edited/);
      } finally {
        await client.query("rollback").catch(() => undefined);
        await client.end();
      }
      expect(await state(emp)).toBe(before);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------------------------------
  describe("2. One earning route: an approved Recovery credit request (lead, then HR), exactly once", () => {
    /** a self-clocked Recovery credit request waiting for its project lead (step 1), then HR (step 2) */
    async function request(key: string, days = 1) {
      const emp = await employee(key);
      const s = id(), seg = id(), rq = id(), ap = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '2026-11-07T05:00:00Z', '2026-11-07T14:00:00Z', 'closed');
        insert into attendance_segments (id, session_id, employee_id, work_mode, project_name, project_lead_employee_id, segment_start, segment_end)
          values ('${seg}', '${s}', '${emp}', 'site_work', 'Fictional stand build', '${E.lead}', '2026-11-07T05:00:00Z', '2026-11-07T14:00:00Z');
        insert into recovery_credit_requests (id, employee_id, segment_id, work_date, event_type, proposed_days, status, created_by, work_mode, project_name, project_lead_employee_id, applicant_route)
          values ('${rq}', '${emp}', '${seg}', '2026-11-07', 'standard', ${days}, 'submitted', '${UID[key]}', 'site_work', 'Fictional stand build', '${E.lead}', 'employee_lead_then_hr');
        insert into approvals (id, entity_type, entity_id, step_order, approver_id, decision) values ('${ap}', 'recovery_credit', '${rq}', 1, '${U.lead}', 'pending')`);
      return { emp, rq, step1: ap };
    }
    const decide = (uid: string | null, approval: string, decision = "approved") => call(uid, `select decide_leave_approval($1, $2::approval_decision, 'Fixture')`, [approval, decision]);
    const step2 = async (rq: string) => (await admin(`select id from approvals where entity_id = '${rq}' and step_order = 2`))[0]!.id as string;
    const earned = (emp: string) => admin(`select id, days::float8 as days, created_by, reference_type, reference_id, expiry_date::text as expiry from comp_day_ledger where employee_id = '${emp}' and entry_type = 'earned' order by created_at`);

    it("lead then HR posts ONE credit under the HR Admin who decided; a repeat posts nothing more", async () => {
      const { emp, rq, step1 } = await request("earn");
      await decide(U.lead, step1);
      expect(await earned(emp)).toHaveLength(0); // the lead's decision alone credits nothing
      const hrStep = await step2(rq);
      await decide(U.hr, hrStep);
      const rows = await earned(emp);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ days: 1, created_by: U.hr, reference_type: "recovery_credit_request", reference_id: rq, expiry: "2027-05-06" }); // 180 days after the work date
      await refused(emp, () => decide(U.hr, hrStep), /already been decided/);
      await refused(emp, () => decide(U.hr2, hrStep), /already been decided/);
      expect(await earned(emp)).toHaveLength(1);
      expect(await spendable(emp)).toBe(1);
    });

    it("two HR Admins deciding at the same instant: exactly one credit", async () => {
      const { emp, rq, step1 } = await request("race");
      await decide(U.lead, step1);
      const hrStep = await step2(rq);
      const results = await Promise.allSettled([decide(U.hr, hrStep), decide(U.hr2, hrStep)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await earned(emp)).toHaveLength(1);
      expect(await spendable(emp)).toBe(1);
    });

    it("a second credit for the same request is refused on every signed-in path, and by the owner's own SQL too", async () => {
      const { emp, rq, step1 } = await request("second");
      await decide(U.lead, step1);
      await decide(U.hr, await step2(rq));
      // (a) typed in by HR: refused by the policy and the guard
      await refused(emp, () => call(U.hr, `insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, created_by, note) values ('${emp}', '2026-11-07', 'earned', 1, 'holiday_worked', 'recovery_credit_request', '${rq}', '${U.hr}', 'again')`), /row-level security|can only reduce/);
      // (b) a retry of the posting by a trusted session with no signed-in person: the existing one-active-credit check still refuses it
      await refused(emp, () => admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, created_by) values ('${emp}', '2026-11-07', 'earned', 1, 'holiday_worked', 'recovery_credit_request', '${rq}', '${U.hr}')`), /active \(unreversed\) earned comp-day credit already exists/);
      expect(await earned(emp)).toHaveLength(1);
    });

    it("no credit without the approval: a privileged function acting for a signed-in person cannot credit an undecided, rejected or foreign request", async () => {
      const a = await request("noapproval");
      const b = await request("rejected");
      await decide(U.lead, b.step1, "rejected");
      const other = await employee("foreign");
      // simulated privileged function: owner role with the HR Admin's signed-in identity (what a SECURITY DEFINER function sees)
      const asFunction = async (sql: string) => {
        const client = new Client({ connectionString: ADMIN_URL.replace(/\/[^/]*$/, `/${db.dbName}`) });
        await client.connect();
        try {
          await client.query("begin");
          await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U.hr, role: "authenticated" })]);
          await client.query(sql);
          await client.query("commit");
        } catch (e) {
          await client.query("rollback").catch(() => undefined);
          throw e;
        } finally {
          await client.end();
        }
      };
      const post = (emp: string, rq: string | null, by = U.hr, type = "recovery_credit_request") =>
        asFunction(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, created_by) values ('${emp}', '2026-11-07', 'earned', 1, 'holiday_worked', '2099-01-01', ${rq ? `'${type}'` : "null"}, ${rq ? `'${rq}'` : "null"}, '${by}')`);
      await refused(a.emp, () => post(a.emp, a.rq), /only through an approved Recovery credit request/); // step 1 still pending
      await decide(U.lead, a.step1);
      await refused(a.emp, () => post(a.emp, a.rq), /only through an approved Recovery credit request/); // step 2 still pending
      await refused(b.emp, () => post(b.emp, b.rq), /only through an approved Recovery credit request/); // rejected
      await refused(other, () => post(other, a.rq), /only through an approved Recovery credit request/); // somebody else's request
      await refused(other, () => post(other, null), /only through an approved Recovery credit request/); // no request at all
      await refused(other, () => post(other, id(), U.hr, "balance_confirmation"), /only with the confirmation the same HR Admin just recorded/);
      await refused(other, () => post(other, id(), U.hr, "recovery_classification"), /cannot exceed the days voided/);
      await refused(a.emp, () => post(a.emp, a.rq, U.hr2), /recorded under the person who made it/); // misstated creator
      await refused(other, () => asFunction(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, created_by) values ('${other}', current_date, 'adjustment', 2, '${U.hr}')`), /only through an approved Recovery credit request/);
    });

    it("the person who receives the credit cannot decide it, whatever role they hold", async () => {
      // hr2 is an HR Admin AND the employee: their own request's HR step is refused
      const s = id(), seg = id(), rq = id(), ap = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${E.hr2}', '2026-11-14T05:00:00Z', '2026-11-14T14:00:00Z', 'closed');
        insert into attendance_segments (id, session_id, employee_id, work_mode, segment_start, segment_end) values ('${seg}', '${s}', '${E.hr2}', 'office', '2026-11-14T05:00:00Z', '2026-11-14T14:00:00Z');
        insert into recovery_credit_requests (id, employee_id, segment_id, work_date, event_type, proposed_days, status, created_by, work_mode, applicant_route)
          values ('${rq}', '${E.hr2}', '${seg}', '2026-11-14', 'standard', 1, 'pending_approval', '${U.hr2}', 'office', 'manager_hr_direct');
        insert into approvals (id, entity_type, entity_id, step_order, queue_roles, decision) values ('${ap}', 'recovery_credit', '${rq}', 1, array['hr_admin']::app_role[], 'pending')`);
      await refused(E.hr2, () => decide(U.hr2, ap), /cannot decide a recovery credit request for your own attendance/);
      await refused(E.hr2, () => decide(U.hrB, ap), /Only an active hr_admin may decide this/); // another company's HR
      await decide(U.hr, ap);
      expect((await admin(`select created_by from comp_day_ledger where reference_id = '${rq}' and entry_type = 'earned'`))[0]!.created_by).toBe(U.hr);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------------------------------
  describe("3. Recovery limits per break (Q16)", () => {
    // 2027: 1 March is a Monday. 10 March is a fictional public holiday. Working week Monday to Friday.
    const submit = (uid: string, type: string, start: string, end: string, days: number, o: { hs?: boolean; he?: boolean; exception?: string } = {}) =>
      o.exception !== undefined
        ? call(uid, `select submit_leave_request_with_recovery_exception($1, $2, $3, $4, $5, $6, 'Fixture', $7) as id`, [type, start, end, o.hs ?? false, o.he ?? false, days, o.exception])
        : call(uid, `select submit_leave_request($1, $2, $3, $4, $5, $6, 'Fixture') as id`, [type, start, end, o.hs ?? false, o.he ?? false, days]);
    const preview = (uid: string, start: string, end: string, type = "recovery", hs = false, he = false) =>
      read(uid, `select recovery_limit_preview($1, $2, $3, $4, $5) as v`, [start, end, hs, he, type]).then((r) => r[0]!.v as Row);
    const approvalOf = async (rid: string) => (await admin(`select id, approver_id from approvals where entity_id = '${rid}' and decision = 'pending' order by step_order limit 1`))[0] as { id: string; approver_id: string } | undefined;
    const approve = async (rid: string) => {
      const a = await approvalOf(rid);
      if (!a) throw new Error("no pending approval step");
      return call(a.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [a.id]);
    };
    const status = async (rid: string) => (await admin(`select status from leave_requests where id = '${rid}'`))[0]!.status as string;
    const funded = async (key: string, days: number) => {
      const emp = await employee(key);
      await credit(emp, days, "2026-12-01", "2099-01-01");
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '2026-01-01', 'accrual', 30, '${U.hr}')`);
      await admin(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the days on record
      return emp;
    };

    it("three standalone days pass and are approved by the manager alone; half-days count", async () => {
      const emp = await funded("three", 5);
      expect(await preview(UID.three!, "2027-03-01", "2027-03-03")).toMatchObject({ usual_limit: 3, recovery_days: 3, over_limit: false, exception_needed: false, joined_to_annual: false });
      const r = await submit(UID.three!, "recovery", "2027-03-01", "2027-03-03", 3);
      await approve(r.id);
      expect(await status(r.id)).toBe("approved");
      expect(await spendable(emp)).toBe(2);
      expect((await admin(`select count(*)::int as n from recovery_limit_exceptions where employee_id = '${emp}'`))[0]!.n).toBe(0);
      // 3.5 days (Monday to Thursday, the last a half-day) is over the limit; 2.5 is not
      expect(await preview(UID.three!, "2027-04-05", "2027-04-08", "recovery", false, true)).toMatchObject({ recovery_days: 3.5, over_limit: true, exception_needed: true });
      expect(await preview(UID.three!, "2027-04-05", "2027-04-07", "recovery", false, true)).toMatchObject({ recovery_days: 2.5, over_limit: false });
    });

    it("four standalone days need an exception: refused without one, the usual limit is shown, nothing is saved", async () => {
      const emp = await funded("four", 6);
      expect(await preview(UID.four!, "2027-03-01", "2027-03-04")).toMatchObject({ usual_limit: 3, recovery_days: 4, over_limit: true, exception_needed: true });
      await refused(emp, () => submit(UID.four!, "recovery", "2027-03-01", "2027-03-04", 4), /would include 4 Recovery Leave day\(s\) on its own\. The usual limit is 3 day\(s\)\..*ask for an exception on this request/);
      await refused(emp, () => submit(UID.four!, "recovery", "2027-03-01", "2027-03-04", 4, { exception: "  " }), /Give a reason for the exception/);
      // a direct insert cannot slip past the limit either
      await refused(emp, () => call(UID.four!, `insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days) values ('${emp}', 'recovery', '2027-03-01', '2027-03-04', 4)`), /usual limit is 3 day|row-level security|permission denied/);
    });

    it("the exception is asked for on the same request, decided by the manager AND HR, and changes nobody else's limit", async () => {
      const emp = await funded("exception", 6);
      const other = await funded("neighbour", 6);
      const r = await submit(UID.exception!, "recovery", "2027-03-01", "2027-03-04", 4, { exception: "Fictional: four build days in a row abroad" });
      const x = (await admin(`select status, usual_limit::float8 as lim, recovery_days::float8 as days, reason, requested_by, joined_to_annual from recovery_limit_exceptions where leave_request_id = '${r.id}'`))[0]!;
      expect(x).toMatchObject({ status: "requested", lim: 3, days: 4, requested_by: UID.exception, joined_to_annual: false });
      // what the approver and HR see on the request
      const seen = (await read(U.mgr, `select recovery_limit_for_request($1) as v`, [r.id]))[0]!.v as Row;
      expect(seen).toMatchObject({ usual_limit: 3, recovery_days: 4, over_limit: true, exception_needed: true, can_decide_exception: false });
      expect(seen.exception).toMatchObject({ status: "requested" });
      // the manager cannot approve before HR has decided the exception; the decision is rolled back whole
      await refused(emp, () => approve(r.id), /HR has not decided the exception on this request yet/);
      // who may decide the exception: an HR Admin of the employee's company, with a reason; not the employee, the manager or another company's HR
      const decideX = (uid: string, decision = "approved", note: string | null = "Fictional: confirmed with the project lead") => call(uid, `select hr_decide_recovery_limit_exception($1, $2, $3) as v`, [r.id, decision, note]);
      await refused(emp, () => decideX(UID.exception!), /Only HR Admin may decide a Recovery Leave exception/);
      await refused(emp, () => decideX(U.mgr), /Only HR Admin may decide a Recovery Leave exception/);
      await refused(emp, () => decideX(U.hrB), /Only HR Admin may decide a Recovery Leave exception/);
      await refused(emp, () => call(null, `select hr_decide_recovery_limit_exception($1, 'approved', 'x')`, [r.id]), /permission denied|Only HR Admin/);
      await refused(emp, () => decideX(U.hr, "approved", " "), /A reason is required/);
      await refused(emp, () => decideX(U.hr, "maybe"), /Choose Approve or Decline/);
      // and nobody can write the exception table directly
      await refused(emp, () => call(U.hr, `update recovery_limit_exceptions set status = 'approved', decided_by = '${U.hr}' where leave_request_id = '${r.id}' returning id`).then((row) => { if (!row) throw new Error("row-level security: no row"); }), /row-level security|permission denied/);
      const first = (await decideX(U.hr)).v as Row;
      expect(first).toMatchObject({ status: "approved", approved_for_days: 4, usual_limit: 3, replayed: false });
      expect(((await decideX(U.hr)).v as Row).replayed).toBe(true); // a retry changes nothing
      await refused(emp, () => decideX(U.hr, "declined"), /already been decided \(approved\)/);
      await refused(emp, () => decideX(U.hr2), /already been decided/);
      await approve(r.id);
      expect(await status(r.id)).toBe("approved");
      expect(await spendable(emp)).toBe(2);
      // the neighbour's limit is still three
      await refused(other, () => submit(UID.neighbour!, "recovery", "2027-03-01", "2027-03-04", 4), /usual limit is 3 day/);
      // and the same employee's NEXT break is still limited to three
      await refused(emp, () => submit(UID.exception!, "recovery", "2027-04-05", "2027-04-08", 4), /usual limit is 3 day/);
    });

    it("HR declines: the request cannot be approved, and stays with the manager to reject", async () => {
      const emp = await funded("declined", 6);
      const r = await submit(UID.declined!, "recovery", "2027-03-01", "2027-03-04", 4, { exception: "Fictional reason" });
      await call(U.hr, `select hr_decide_recovery_limit_exception($1, 'declined', 'Fictional: cover is not available')`, [r.id]);
      await refused(emp, () => approve(r.id), /HR declined the Recovery Leave exception/);
      const a = (await approvalOf(r.id))!;
      await call(a.approver_id, `select decide_leave_approval($1, 'rejected', 'Fixture')`, [a.id]);
      expect(await status(r.id)).toBe("rejected");
      expect(await spendable(emp)).toBe(6);
    });

    it("an HR Admin cannot decide the exception on their own request", async () => {
      await credit(E.hr2, 6, "2026-12-01", "2099-01-01");
      const r = await submit(U.hr2, "recovery", "2027-03-01", "2027-03-04", 4, { exception: "Fictional reason" });
      await refused(E.hr2, () => call(U.hr2, `select hr_decide_recovery_limit_exception($1, 'approved', 'mine')`, [r.id]), /cannot decide an exception on your own leave request/);
      expect(((await read(U.hr2, `select recovery_limit_for_request($1) as v`, [r.id]))[0]!.v as Row).can_decide_exception).toBe(false);
    });

    it("joined to Annual Leave: five before plus five after pass; six plus five need an exception", async () => {
      const emp = await funded("joined", 12);
      // Annual Leave Monday 15 to Friday 19 March 2027
      const annual = await submit(UID.joined!, "annual", "2027-03-15", "2027-03-19", 5);
      await approve(annual.id);
      // five Recovery days before (Monday 8 to Friday 12 March; Wednesday 10 is a public holiday, so the working days are 8, 9, 11, 12 and Friday 5)
      expect(await preview(UID.joined!, "2027-03-05", "2027-03-12")).toMatchObject({ usual_limit: 10, joined_to_annual: true, recovery_days: 5, over_limit: false });
      const before = await submit(UID.joined!, "recovery", "2027-03-05", "2027-03-12", 5);
      // five after (Monday 22 to Friday 26 March): ten in the break, across two weekends and a holiday: allowed
      expect(await preview(UID.joined!, "2027-03-22", "2027-03-26")).toMatchObject({ usual_limit: 10, joined_to_annual: true, recovery_days: 10, over_limit: false });
      const after = await submit(UID.joined!, "recovery", "2027-03-22", "2027-03-26", 5);
      await approve(before.id);
      await approve(after.id);
      expect(await status(before.id)).toBe("approved");
      expect(await status(after.id)).toBe("approved");
      expect(await spendable(emp)).toBe(2);
      expect((await admin(`select count(*)::int as n from recovery_limit_exceptions where employee_id = '${emp}'`))[0]!.n).toBe(0);
      // a sixth day joined to the same break (Thursday 4 March) makes eleven: an exception is needed
      expect(await preview(UID.joined!, "2027-03-04", "2027-03-04")).toMatchObject({ usual_limit: 10, recovery_days: 11, over_limit: true, exception_needed: true });
      await refused(emp, () => submit(UID.joined!, "recovery", "2027-03-04", "2027-03-04", 1), /would include 11 Recovery Leave day\(s\) joined to Annual Leave\. The usual limit is 10 day\(s\)/);
      // earlier approvals are preserved untouched by the refusal
      expect(await status(before.id)).toBe("approved");
      expect(await status(after.id)).toBe("approved");
    });

    it("six before plus five after: the request that takes the break over ten needs the exception; once HR approves it, the rest of the break goes ahead", async () => {
      const emp = await funded("sixfive", 12);
      const annual = await submit(UID.sixfive!, "annual", "2027-05-17", "2027-05-21", 5);
      const six = await submit(UID.sixfive!, "recovery", "2027-05-07", "2027-05-14", 6); // Friday 7 to Friday 14 May: six working days
      await refused(emp, () => submit(UID.sixfive!, "recovery", "2027-05-24", "2027-05-28", 5), /would include 11 Recovery Leave day\(s\) joined to Annual Leave\. The usual limit is 10/);
      const five = await submit(UID.sixfive!, "recovery", "2027-05-24", "2027-05-28", 5, { exception: "Fictional: long install abroad" });
      expect((await admin(`select recovery_days::float8 as d, usual_limit::float8 as l, joined_to_annual as j from recovery_limit_exceptions where leave_request_id = '${five.id}'`))[0]).toMatchObject({ d: 11, l: 10, j: true });
      // the earlier, in-limit requests were accepted before the break went over; now that it is over, nothing in it can be approved until HR decides
      await refused(emp, () => approve(five.id), /HR has not decided the exception on this request yet/);
      await call(U.hr, `select hr_decide_recovery_limit_exception($1, 'approved', 'Fictional: agreed with the manager')`, [five.id]);
      await approve(annual.id);
      await approve(six.id);
      await approve(five.id);
      expect([await status(annual.id), await status(six.id), await status(five.id)]).toEqual(["approved", "approved", "approved"]);
      expect(await spendable(emp)).toBe(1);
    });

    it("a genuine scheduled return to work separates two breaks; rest days, a public holiday and a year end do not", async () => {
      const emp = await funded("gaps", 12);
      // Monday 7 to Wednesday 9 June 2027 (3 days), then Friday 11 June: Thursday 10 is a scheduled workday in between, so they are separate breaks
      const a = await submit(UID.gaps!, "recovery", "2027-06-07", "2027-06-09", 3);
      expect(await preview(UID.gaps!, "2027-06-11", "2027-06-11")).toMatchObject({ recovery_days: 1, over_limit: false, joined_requests: 0 });
      // but Thursday 10 June itself joins them: four in one break
      expect(await preview(UID.gaps!, "2027-06-10", "2027-06-10")).toMatchObject({ recovery_days: 4, over_limit: true, joined_requests: 1 });
      // across a weekend: Friday 4 June joins Monday 7 (rest days in between)
      expect(await preview(UID.gaps!, "2027-06-04", "2027-06-04")).toMatchObject({ recovery_days: 4, over_limit: true });
      // across a public holiday: Tuesday 9 March joins Thursday 11 March (Wednesday 10 is a holiday)
      const b = await submit(UID.gaps!, "recovery", "2027-03-08", "2027-03-09", 2);
      expect(await preview(UID.gaps!, "2027-03-11", "2027-03-12")).toMatchObject({ recovery_days: 4, over_limit: true, joined_requests: 1 });
      // across a year end: Thursday 30 and Friday 31 December 2027, the weekend, a holiday on Monday 3 January 2028, then Tuesday 4 and Wednesday 5 January
      const c = await submit(UID.gaps!, "recovery", "2027-12-30", "2027-12-31", 2);
      expect(await preview(UID.gaps!, "2028-01-04", "2028-01-05")).toMatchObject({ recovery_days: 4, over_limit: true, joined_requests: 1, break_start: "2027-12-30" });
      expect(await preview(UID.gaps!, "2028-01-04", "2028-01-04")).toMatchObject({ recovery_days: 3, over_limit: false });
      // a cancelled request no longer counts
      await call(UID.gaps!, `select cancel_leave_request($1)`, [c.id]);
      expect(await preview(UID.gaps!, "2028-01-04", "2028-01-05")).toMatchObject({ recovery_days: 2, over_limit: false, joined_requests: 0 });
      expect(emp && a.id && b.id).toBeTruthy();
    });

    it("the preview and the request read are private: another person's dates and request are not readable", async () => {
      const emp = await funded("private", 6);
      const r = await submit(UID.private!, "recovery", "2027-03-01", "2027-03-02", 2);
      const stranger = await employee("stranger", CO.b);
      await expect(read(UID.stranger!, `select recovery_limit_for_request($1) as v`, [r.id])).rejects.toThrow(/Leave request not found/);
      await expect(read(U.hrB, `select recovery_limit_for_request($1) as v`, [r.id])).rejects.toThrow(/Leave request not found/);
      await expect(read(null, `select recovery_limit_preview('2027-03-01', '2027-03-02')`)).rejects.toThrow(/permission denied|Sign in/);
      // the stranger's own preview never counts somebody else's requests
      expect(await preview(UID.stranger!, "2027-03-03", "2027-03-03")).toMatchObject({ recovery_days: 1, joined_requests: 0 });
      expect((await read(UID.stranger!, `select count(*)::int as n from recovery_limit_exceptions`))[0]!.n).toBe(0);
      expect(emp && stranger).toBeTruthy();
    });
    it("forward recovery: with the limit rule switched off by the owner the same request goes ahead; switched on again it is refused again", async () => {
      const emp = await employee("switchoff");
      await credit(emp, 6, "2026-12-01", "2099-01-01");
      const over = () => submit(UID.switchoff!, "recovery", "2027-06-07", "2027-06-10", 4);
      await refused(emp, over, /The usual limit is 3 day\(s\)/);
      await admin(`update hr_integrity_switches set enabled = false where key = 'recovery_limits'`);
      try {
        // nobody signed in can switch it or read it (refused outright, or no row is visible to change: the harness grants table privileges after the migrations)
        for (const uid of [UID.switchoff!, U.hr]) {
          await db.asUserCommit(uid, async (q) => { await q(`update hr_integrity_switches set enabled = true`); }).catch(() => undefined);
          expect(await db.asUser(uid, async (q) => (await q(`select count(*)::int as n from hr_integrity_switches`)).rows[0].n).catch(() => 0)).toBe(0);
        }
        expect((await admin(`select enabled from hr_integrity_switches where key = 'recovery_limits'`))[0]!.enabled).toBe(false);
        const r = await over();
        expect((await admin(`select status from leave_requests where id = '${r.id}'`))[0]!.status).toMatch(/submitted|pending_approval|approved/);
        expect((await admin(`select count(*)::int as n from recovery_limit_exceptions where leave_request_id = '${r.id}'`))[0]!.n).toBe(0);
      } finally {
        await admin(`update hr_integrity_switches set enabled = true where key = 'recovery_limits'`);
      }
      const emp2 = await employee("switchon");
      await credit(emp2, 6, "2026-12-01", "2099-01-01");
      await refused(emp2, () => submit(UID.switchon!, "recovery", "2027-06-07", "2027-06-10", 4), /The usual limit is 3 day\(s\)/);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------------------------------
  describe("4. Credits: the final usable date, hold, documented extension, undated credits (Q03, Q07, Q17)", () => {
    const lots = (uid: string, emp: string | null) => read(uid, `select credit_id, earned_date::text as earned, days_remaining::float8 as days, expiry_date::text as expiry, final_usable_date::text as final, state, hold_reason, extended_from::text as extended_from from recovery_credit_lots($1)`, [emp]);
    const extend = (uid: string, c: string, date: string, reason: string | null = "Fictional: site closed, leave could not be taken", key = id()) =>
      call(uid, `select hr_extend_recovery_credit($1, $2, $3, $4) as v`, [c, date, reason, key]).then((r) => r.v as Row);

    it("the employee sees each credit with its final usable date; an undated credit is listed apart and never dated by assumption", async () => {
      const emp = await employee("lots");
      const dated = await credit(emp, 1, "2026-12-10", "2099-06-08");
      const undated = await credit(emp, 2, "2026-01-01", null, "unclassified_confirmation");
      const mine = await lots(UID.lots!, null);
      expect(mine).toHaveLength(2);
      expect(mine[0]).toMatchObject({ credit_id: dated, days: 1, expiry: "2099-06-08", final: "2099-06-07", state: "usable" });
      expect(mine[1]).toMatchObject({ credit_id: undated, days: 2, expiry: null, final: null, state: "no_date" });
      // the manager line and HR of the company can read them; another company's HR and a colleague cannot
      expect(await lots(U.mgr, emp)).toHaveLength(2);
      expect(await lots(U.hr, emp)).toHaveLength(2);
      await expect(lots(U.hrB, emp)).rejects.toThrow(/Recovery credits not found/);
      const colleague = await employee("colleague");
      await expect(lots(UID.colleague!, emp)).rejects.toThrow(/Recovery credits not found/);
      expect(colleague).toBeTruthy();
      // an undated credit cannot be "extended" (that would invent a date): HR records its verified dates through the classification
      await refused(emp, () => extend(U.hr, undated, "2099-12-31"), /no expiry date, so there is nothing to extend/);
    });

    it("earliest valid expiry is used first; an expired credit cannot be spent; a cancellation returns the days with their ORIGINAL expiry", async () => {
      const emp = await employee("fifo");
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '2026-01-01', 'accrual', 5, '${U.hr}')`);
      await admin(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the days on record
      const expired = await credit(emp, 1, "2026-01-05", "2026-07-04"); // long past
      const soon = await credit(emp, 1, "2026-12-01", "2098-01-01");
      const late = await credit(emp, 1, "2026-12-02", "2099-01-01");
      expect(await spendable(emp)).toBe(2); // the expired credit is not spendable
      const r = await call(UID.fifo!, `select submit_leave_request('recovery', '2027-08-02', '2027-08-02', false, false, 1, 'Fixture') as id`);
      const a = (await admin(`select id, approver_id from approvals where entity_id = '${r.id}' and decision = 'pending'`))[0]!;
      await call(a.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [a.id]);
      let mine = await lots(UID.fifo!, null);
      expect(mine.find((l) => l.credit_id === soon)).toBeUndefined(); // the earliest valid expiry was used
      expect(mine.find((l) => l.credit_id === late)).toMatchObject({ days: 1, state: "usable" });
      expect(mine.find((l) => l.credit_id === expired)).toMatchObject({ days: 1, state: "lapsed" });
      // a request for more than the valid balance is refused at approval: the expired day is never spent
      const two = await call(UID.fifo!, `select submit_leave_request('recovery', '2027-08-09', '2027-08-10', false, false, 2, 'Fixture') as id`);
      const a2 = (await admin(`select id, approver_id from approvals where entity_id = '${two.id}' and decision = 'pending'`))[0]!;
      await refused(emp, () => call(a2.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [a2.id]), /Insufficient balance to approve this recovery: 2\.00 day\(s\) requested, only 1\.00 day\(s\) available/);
      // cancelling the first request returns its day to the SAME credit with the original expiry
      await cancelLeaveWithApproval(db, UID.fifo!, r.id); // round 2 (Q14): the employee asks, the manager approves; the refund is the same
      mine = await lots(UID.fifo!, null);
      expect(mine.find((l) => l.credit_id === soon)).toMatchObject({ days: 1, expiry: "2098-01-01", final: "2097-12-31", state: "usable" });
      expect(await spendable(emp)).toBe(2);
      // the refund cannot be returned a second time
      await refused(emp, () => call(UID.fifo!, `select cancel_leave_request($1)`, [r.id]), /can no longer be cancelled \(status: cancelled\)/);
    });

    it("an HR-approved documented extension: reason required, actor recorded, linked both ways, original row kept, a retry posts nothing more", async () => {
      const emp = await employee("extend");
      const c = await credit(emp, 2, "2026-12-01", "2027-05-30");
      const original = (await admin(`select row_to_json(l)::text as j from comp_day_ledger l where id = '${c}'`))[0]!.j;
      const today = (await admin(`select (now() at time zone 'Asia/Dubai')::date::text as d`))[0]!.d as string;
      await refused(emp, () => extend(U.hr, c, "2099-08-31", null), /A reason is required to extend a credit/);
      await refused(emp, () => extend(U.hr, c, "2027-05-30"), /must be after the current one/);
      await refused(emp, () => extend(U.hr, c, today), /must be after the current one .* and after today|after today/);
      await refused(emp, () => extend(UID.extend!, c, "2099-08-31"), /Only HR Admin may change a Recovery credit/);
      await refused(emp, () => extend(U.mgr, c, "2099-08-31"), /Only HR Admin may change a Recovery credit/);
      await refused(emp, () => extend(U.hrB, c, "2099-08-31"), /Only HR Admin may change a Recovery credit/);
      const before = await spendable(emp);
      const key = id();
      const x = await extend(U.hr, c, "2099-08-31", "Fictional: site closed, leave could not be taken", key);
      expect(x).toMatchObject({ credit_id: c, days_extended: 2, original_expiry_date: "2027-05-30", new_expiry_date: "2099-08-31", final_usable_date: "2099-08-30", replayed: false });
      expect((await extend(U.hr, c, "2099-08-31", "Fictional: site closed, leave could not be taken", key)).replayed).toBe(true);
      expect((await admin(`select count(*)::int as n from recovery_credit_extensions where employee_id = '${emp}'`))[0]!.n).toBe(1);
      expect(await spendable(emp)).toBe(before); // the days exist once
      expect((await admin(`select row_to_json(l)::text as j from comp_day_ledger l where id = '${c}'`))[0]!.j).toBe(original); // the original entry is untouched
      const rows = await admin(`select entry_type, days::float8 as days, expiry_date::text as expiry, txn_date::text as txn, reversal_of_id, created_by, note from comp_day_ledger where reference_type = 'recovery_expiry_extension' and reference_id = '${x.extension_id}' order by days`);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ entry_type: "reversal", days: -2, reversal_of_id: c, created_by: U.hr });
      expect(rows[1]).toMatchObject({ entry_type: "earned", days: 2, expiry: "2099-08-31", txn: "2026-12-01", created_by: U.hr }); // the ORIGINAL earned date
      expect(rows[1]!.note).toMatch(/site closed/);
      const mine = await lots(UID.extend!, null);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ credit_id: x.new_credit_id, days: 2, final: "2099-08-30", state: "usable", extended_from: "2027-05-30" });
      expect((await admin(`select review_needed from comp_day_replay('${emp}')`))[0]!.review_needed).toBe(0);
    });

    it("self refused: an HR Admin cannot hold or extend their own credit, or confirm or classify their own Recovery balance", async () => {
      const mine = (await admin(`select id from comp_day_ledger where employee_id = '${E.hr2}' and entry_type = 'earned' and expiry_date > current_date order by created_at limit 1`))[0]!.id as string;
      await refused(E.hr2, () => extend(U.hr2, mine, "2199-01-01"), /cannot change your own Recovery credit/);
      await refused(E.hr2, () => call(U.hr2, `select hr_hold_recovery_credit($1, 'mine')`, [mine]), /cannot change your own Recovery credit/);
    });

    it("LEAVE-13, Recovery side: an HR Admin cannot raise or lower their own Recovery balance through Confirm leave balances; another HR Admin can, and one alone cannot take days away", async () => {
      // a fresh HR Admin who is also an employee of the company
      const emp = await employee("selfconfirm");
      await admin(`insert into user_roles (user_id, role, company_id) values ('${UID.selfconfirm}', 'hr_admin', '${CO.a}')`);
      await credit(emp, 2, "2026-12-01", "2099-01-01");
      const confirmRecovery = async (uid: string, figure: number) => {
        const f = (await read(uid, `select hr_leave_balance_facts($1, null) as v`, [emp]))[0]!.v as Row;
        return call(uid, `select hr_confirm_leave_balances($1, $2, null, $3::jsonb, 'Fictional: counted from the old sheet', $4, $5) as v`, [emp, f.confirmed_through, JSON.stringify({ figure, acknowledge_unclassified: true }), f.evidence_token, id()]);
      };
      await refused(emp, () => confirmRecovery(UID.selfconfirm!, 5), /cannot confirm, classify, extend or adjust your own Recovery Leave balance|cannot confirm or change your own leave balance/);
      await refused(emp, () => confirmRecovery(UID.selfconfirm!, 1), /cannot confirm, classify, extend or adjust your own Recovery Leave balance|cannot confirm or change your own leave balance/);
      expect(await spendable(emp)).toBe(2);
      // HR Batch 1 correction: confirming their OWN Recovery balance at the figure it already is (no change at all) is refused too, and records nothing.
      const confirmationsBefore = (await admin(`select count(*)::int as n from leave_balance_confirmations where employee_id = '${emp}'`))[0]!.n;
      await refused(emp, () => confirmRecovery(UID.selfconfirm!, 2), /cannot confirm, classify, extend or adjust your own Recovery Leave balance|cannot confirm or change your own leave balance/);
      expect((await admin(`select count(*)::int as n from leave_balance_confirmations where employee_id = '${emp}'`))[0]!.n).toBe(confirmationsBefore);
      expect(await spendable(emp)).toBe(2);
      // Database update 114: another HR Admin alone may raise a figure (the employee is told and can dispute it), but cannot lower it alone. A decrease needs a prepared
      // change and the employee's confirmation or a second reviewer (hr_prepare_leave_balance_change / hr_decide_leave_balance_change, proven in
      // hr_leave_balance_change_review.rls.test.ts); a direct confirmation that would move the balance is refused and posts nothing.
      await refused(emp, () => confirmRecovery(U.hr, 1), /from the Recovery balance, so send it for the employee's review first/);
      expect(await spendable(emp)).toBe(2);
      // Both halves of row 94 together: prepared by one HR Admin, approved by a second, posted once, and the Recovery ledger guard accepts it.
      const f = (await read(U.hr, `select hr_leave_balance_facts($1, null) as v`, [emp]))[0]!.v as Row;
      const prepared = (await call(U.hr, `select hr_prepare_leave_balance_change($1, $2, null, $3::jsonb, 'Fictional: counted from the old sheet', 'Fictional sheet 4', $4, $5) as v`,
        [emp, f.confirmed_through, JSON.stringify({ figure: 1, acknowledge_unclassified: true }), f.evidence_token, `joined-${emp}`])).v as Row;
      expect(prepared).toBeTruthy();
      // the preparer cannot approve their own change; the second HR Admin approves by confirming the same figure on the same form
      await refused(emp, () => confirmRecovery(U.hr, 1), /./);
      await confirmRecovery(U.hr2, 1);
      expect(await spendable(emp)).toBe(1);
      expect((await admin(`select count(*)::int as n from comp_day_ledger where employee_id = '${emp}' and reference_type = 'balance_confirmation'`))[0]).toMatchObject({ n: 1 });
      await confirmRecovery(U.hr, 3); // an increase by one HR Admin
      expect(await spendable(emp)).toBe(3);
    });

    it("a disputed credit on hold keeps its original dates and cannot be expired by anyone until HR releases it", async () => {
      const emp = await employee("hold");
      const c = await credit(emp, 1.5, "2026-01-10", "2026-07-09"); // already past its expiry: the dispute
      await refused(emp, () => call(U.hr, `select hr_hold_recovery_credit($1, ' ')`, [c]), /A reason is required/);
      await refused(emp, () => call(U.mgr, `select hr_hold_recovery_credit($1, 'x')`, [c]), /Only HR Admin may change a Recovery credit/);
      await refused(emp, () => call(U.hrB, `select hr_hold_recovery_credit($1, 'x')`, [c]), /Only HR Admin may change a Recovery credit/);
      const h = (await call(U.hr, `select hr_hold_recovery_credit($1, 'Fictional: the employee says leave was refused twice') as v`, [c])).v as Row;
      expect(h).toMatchObject({ status: "active", original_expiry_date: "2026-07-09", days_on_hold: 1.5, replayed: false });
      expect(((await call(U.hr2, `select hr_hold_recovery_credit($1, 'again') as v`, [c])).v as Row).replayed).toBe(true);
      expect((await lots(UID.hold!, null))[0]).toMatchObject({ credit_id: c, state: "on_hold", expiry: "2026-07-09", hold_reason: "Fictional: the employee says leave was refused twice" });
      // the expiry job's own posting (trusted session, no signed-in person) is refused while the hold is active
      const sweep = () => admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by, idempotency_key) values ('${emp}', current_date, 'expired', -1.5, 'comp_day_expiry_sweep', '${c}', '00000000-0000-0000-0000-000000000000', 'expiry:${c}')`);
      await refused(emp, sweep, /on hold for HR review and cannot be expired/);
      // the credit's own row never changed
      expect((await admin(`select expiry_date::text as e, txn_date::text as t, days::float8 as d from comp_day_ledger where id = '${c}'`))[0]).toMatchObject({ e: "2026-07-09", t: "2026-01-10", d: 1.5 });
      // HR resolves the dispute with a documented extension: the hold ends, the original dates stay on record
      const x = (await call(U.hr, `select hr_extend_recovery_credit($1, '2099-03-31', 'Fictional: leave was refused twice for operational reasons', $2) as v`, [c, id()])).v as Row;
      expect(x).toMatchObject({ original_expiry_date: "2026-07-09", new_expiry_date: "2099-03-31", days_extended: 1.5 });
      expect((await admin(`select status, original_expiry_date::text as e, released_by from recovery_credit_holds where id = '${h.hold_id}'`))[0]).toMatchObject({ status: "released", e: "2026-07-09", released_by: U.hr });
      expect(await spendable(emp)).toBe(1.5);
    });

    it("releasing a hold needs a resolution; after release the expiry job can post again", async () => {
      const emp = await employee("release");
      const c = await credit(emp, 1, "2026-01-10", "2026-07-09");
      const h = (await call(U.hr, `select hr_hold_recovery_credit($1, 'Fictional dispute') as v`, [c])).v as Row;
      await refused(emp, () => call(U.hr, `select hr_release_recovery_credit_hold($1, '')`, [h.hold_id]), /Say how the review ended/);
      await refused(emp, () => call(U.hrB, `select hr_release_recovery_credit_hold($1, 'x')`, [h.hold_id]), /Only HR Admin may change a Recovery credit/);
      await refused(emp, () => call(U.hr, `update recovery_credit_holds set status = 'released', released_by = '${U.hr}', released_at = now() where id = '${h.hold_id}' returning id`).then((row) => { if (!row) throw new Error("row-level security: no row"); }), /row-level security|permission denied/);
      const first = (await call(U.hr, `select hr_release_recovery_credit_hold($1, 'Fictional: reviewed, the expiry stands') as v`, [h.hold_id])).v as Row;
      expect(first.replayed).toBe(false);
      expect(((await call(U.hr, `select hr_release_recovery_credit_hold($1, 'again') as v`, [h.hold_id])).v as Row).replayed).toBe(true);
      // HR Batch 1 correction: the profile releases by CREDIT (it lists credits, not holds). Same rules, same record; no active hold is said plainly.
      await refused(emp, () => call(U.hr, `select hr_release_recovery_credit_hold_for_credit($1, 'x')`, [c]), /This credit is not on hold any more/);
      // Round 2 (Q07, Q17): the hold took the credit's days out of the balance and the release returned them as ONE credit with the original dates.
      // A second dispute is therefore a hold on the RETURNED credit (the original has no days left), and the expiry run can post against that one.
      const c2 = first.returned_credit_id as string;
      await refused(emp, () => call(U.hr, `select hr_hold_recovery_credit($1, 'Fictional second dispute')`, [c]), /This credit has no days left, so there is nothing to hold/);
      const h2 = (await call(U.hr, `select hr_hold_recovery_credit($1, 'Fictional second dispute') as v`, [c2])).v as Row;
      await refused(emp, () => call(U.hrB, `select hr_release_recovery_credit_hold_for_credit($1, 'x')`, [c2]), /Only HR Admin may change a Recovery credit/);
      await refused(emp, () => call(UID.release!, `select hr_release_recovery_credit_hold_for_credit($1, 'x')`, [c2]), /Only HR Admin may change a Recovery credit/);
      await refused(emp, () => call(U.hr, `select hr_release_recovery_credit_hold_for_credit($1, '')`, [c2]), /Say how the review ended/);
      const second = (await call(U.hr, `select hr_release_recovery_credit_hold_for_credit($1, 'Fictional: reviewed again') as v`, [c2])).v as Row;
      expect(second).toMatchObject({ hold_id: h2.hold_id, status: "released", replayed: false });
      expect((await admin(`select status, released_by, resolution from recovery_credit_holds where id = '${h2.hold_id}'`))[0]).toMatchObject({ status: "released", released_by: U.hr, resolution: "Fictional: reviewed again" });
      const c3 = second.returned_credit_id as string;
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by, idempotency_key) values ('${emp}', current_date, 'expired', -1, 'comp_day_expiry_sweep', '${c3}', '00000000-0000-0000-0000-000000000000', 'expiry:${c3}')`);
      expect(await lots(UID.release!, null)).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------------------------------
  describe("5. Work during booked leave (Q20): the verified half-day, end to end", () => {
    const get = (uid: string, rid: string, d: string) => read(uid, "select hr_get_leave_day_review($1, $2) as v", [rid, d]).then((r) => r[0]!.v as Row);
    const hrDecide = async (uid: string, rid: string, d: string, decision: string) => {
      let token = "unavailable";
      try { token = (await get(uid, rid, d)).evidence_token as string; } catch { /* denied: the decision call reports it */ }
      return (await call(uid, "select hr_decide_leave_day_review($1, $2, $3, 'Fictional: worked the morning at the exhibition', $4) as v", [rid, d, decision, token])).v as Row;
    };
    const confirm = (uid: string | null, rid: string, d: string, days: number, note: string | null = "Fictional: I saw them on the stand until 13:00") =>
      call(uid, "select manager_confirm_leave_day_work($1, $2, $3, $4) as v", [rid, d, days, note]).then((r) => r.v as Row);
    const annual = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days), 0)::float8 as v from leave_ledger where employee_id = '${emp}' and leave_type_code = 'annual'`))[0]!.v);

    /** an approved FUTURE annual leave of three working days with work recorded on its middle day */
    async function booking(key: string) {
      const emp = await employee(key);
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '2026-01-01', 'accrual', 30, '${U.hr}')`);
      await admin(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the days on record
      const r = await call(UID[key]!, `select submit_leave_request('annual', '2099-03-02', '2099-03-04', false, false, 3, 'Fixture') as id`);
      const a = (await admin(`select id, approver_id from approvals where entity_id = '${r.id}' and decision = 'pending'`))[0]!;
      await call(a.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [a.id]);
      return { emp, rid: r.id as string };
    }
    /** recorded work on a leave day (the review only reads completed, past work: the fixture dates the leave in the past for these cases) */
    async function pastBooking(key: string) {
      const emp = await employee(key);
      const rid = id();
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '2026-01-01', 'accrual', 30, '${U.hr}');
        insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${emp}', 'annual', '2026-03-02', '2026-03-04', 3, 'approved', '2026-02-20T00:00:00Z');
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${emp}', 'annual', '2026-03-02', 'deduction', -3, 'leave_request', '${rid}', '${U.hr}')`);
      const s = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '2026-03-03T05:00:00Z', '2026-03-03T09:00:00Z', 'closed');
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', 'office', '2026-03-03T05:00:00Z', '2026-03-03T09:00:00Z')`);
      return { emp, rid };
    }

    it("a clock-in alone restores nothing: HR cannot restore until the manager has confirmed the work", async () => {
      const { emp, rid } = await pastBooking("clockonly");
      const before = await annual(emp);
      expect(await get(U.hr, rid, "2026-03-03")).toMatchObject({ eligibility: "actionable", recorded_minutes: 240, restorable_days: 1 });
      await refused(emp, () => hrDecide(U.hr, rid, "2026-03-03", "restore_half"), /manager has not confirmed the work on this day yet/);
      await refused(emp, () => hrDecide(U.hr, rid, "2026-03-03", "restore_one"), /manager has not confirmed the work on this day yet/);
      expect(await annual(emp)).toBe(before);
      // Keep needs no confirmation (nothing is restored)
      expect(await hrDecide(U.hr, rid, "2026-03-03", "keep")).toMatchObject({ decision: "keep", restored_days: 0, ledger_entry_id: null });
      expect(await annual(emp)).toBe(before);
    });

    it("the manager's list shows recent leave days of their own reports with recorded work, and nobody else's", async () => {
      const emp = await employee("mgrlist");
      const rid = id();
      const s = id();
      const day = (await admin(`select (current_date - 7)::text as d, (current_date - 8)::text as s, (current_date - 6)::text as e`))[0]!;
      await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${emp}', 'annual', '${day.s}', '${day.e}', 3, 'approved', now() - interval '30 days');
        insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '${day.d}T05:00:00Z', '${day.d}T08:30:00Z', 'closed');
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', 'office', '${day.d}T05:00:00Z', '${day.d}T08:30:00Z')`);
      const list = async (uid: string | null) => ((await read(uid, `select manager_leave_day_work_list() as v`))[0]!.v as Row[]).filter((r) => r.request_id === rid);
      expect(await list(U.mgr)).toEqual([expect.objectContaining({ employee_id: emp, local_date: day.d, recorded_minutes: 210, confirmed_days: null })]);
      for (const uid of [UID.mgrlist!, U.hr, U.hrB, UID.othercompany!]) expect(await list(uid)).toEqual([]); // not the employee, not HR, not another company
      await expect(list(null)).rejects.toThrow(/permission denied/);
      await confirm(U.mgr, rid, day.d as string, 0.5);
      expect(await list(U.mgr)).toEqual([expect.objectContaining({ confirmed_days: 0.5, confirmed_by_me: true, note: "Fictional: I saw them on the stand until 13:00" })]);
    });

    it("who may confirm: the employee's manager only; not the employee, HR without the reporting line, another company, or nobody", async () => {
      const { emp, rid } = await pastBooking("whoconfirms");
      await refused(emp, () => confirm(UID.whoconfirms!, rid, "2026-03-03", 0.5), /Only the employee's manager may confirm work on a leave day/);
      await refused(emp, () => confirm(U.hr, rid, "2026-03-03", 0.5), /Only the employee's manager may confirm work on a leave day/);
      await refused(emp, () => confirm(U.hrB, rid, "2026-03-03", 0.5), /Only the employee's manager may confirm work on a leave day/);
      await refused(emp, () => confirm(null, rid, "2026-03-03", 0.5), /permission denied|Only the employee's manager/);
      await refused(emp, () => confirm(U.mgr, rid, "2026-03-03", 0.25), /Choose No work, Half a day or The whole day/);
      await refused(emp, () => confirm(U.mgr, rid, "2026-03-03", 0.5, " "), /Say what you are confirming/);
      await refused(emp, () => confirm(U.mgr, rid, "2026-03-09", 0.5), /Choose a day inside an approved leave request/);
      await refused(emp, () => call(U.mgr, `insert into leave_day_work_confirmations (leave_request_id, local_date, employee_id, company_id, confirmed_days, note, confirmed_by) values ('${rid}', '2026-03-03', '${emp}', '${CO.a}', 1, 'direct', '${U.mgr}')`), /row-level security|permission denied/);
      const c = await confirm(U.mgr, rid, "2026-03-03", 0.5);
      expect(c).toMatchObject({ confirmed_days: 0.5, replayed: false });
      expect((await confirm(U.mgr, rid, "2026-03-03", 0.5)).replayed).toBe(true);
      await refused(emp, () => confirm(U.mgr, rid, "2026-03-03", 1), /already been confirmed \(0\.5 day\)/);
    });

    it("the half-day example: HR restores only the verified half; cancelling the rest can never return the same half-day twice", async () => {
      const { emp, rid } = await booking("halfday");
      const start = await annual(emp); // 30 - 3 = 27
      expect(start).toBe(27);
      // the employee works the morning of the middle day; the fixture records the work and moves nothing else
      const s = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '2026-03-03T05:00:00Z', '2026-03-03T09:00:00Z', 'closed')`);
      // the review reads work on the leave day itself: move the booking's dates into the past the way time would (owner session, no signed-in person)
      await admin(`update leave_requests set start_date = '2026-03-02', end_date = '2026-03-04' where id = '${rid}';
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', 'office', '2026-03-03T05:00:00Z', '2026-03-03T09:00:00Z')`);
      await confirm(U.mgr, rid, "2026-03-03", 0.5);
      // the manager confirmed half a day: HR cannot restore a whole day
      await refused(emp, () => hrDecide(U.hr, rid, "2026-03-03", "restore_one"), /The manager confirmed 0\.5 day of work on this day\. You can restore at most that/);
      const d = await hrDecide(U.hr, rid, "2026-03-03", "restore_half");
      expect(d).toMatchObject({ decision: "restore_half", restored_days: 0.5, replayed: false });
      expect(await annual(emp)).toBe(27.5);
      const ded = (await admin(`select id from leave_ledger where reference_id = '${rid}' and entry_type = 'deduction'`))[0]!.id as string;
      const restore = (await admin(`select amount_days::float8 as amt, reversal_of_id, reference_type, created_by from leave_ledger where id = '${d.ledger_entry_id}'`))[0]!;
      expect(restore).toMatchObject({ amt: 0.5, reversal_of_id: ded, reference_type: "leave_day_review", created_by: U.hr }); // a linked adjustment under HR's own name
      // a repeat of the same decision posts nothing more; a different one is refused
      expect((await hrDecide(U.hr, rid, "2026-03-03", "restore_half")).replayed).toBe(true);
      await refused(emp, () => hrDecide(U.hr, rid, "2026-03-03", "restore_one"), /already been reviewed/);
      expect(await annual(emp)).toBe(27.5);
      // the remaining eligible time is cancelled (the booking is put back in the future first, the way an amended booking would be)
      await admin(`update leave_requests set start_date = '2099-03-02', end_date = '2099-03-04' where id = '${rid}'`);
      // round 2 (Q14): the employee's own call returns nothing; the manager's approval returns the remainder
      await call(UID.halfday!, `select cancel_leave_request($1)`, [rid]);
      expect(await annual(emp)).toBe(27.5);
      await cancelLeaveWithApproval(db, UID.halfday!, rid);
      // the cancellation returns only what is left: 3 charged, 0.5 already returned, 2.5 now. Never 3.
      expect(await annual(emp)).toBe(30);
      const reversals = await admin(`select amount_days::float8 as amt from leave_ledger where reversal_of_id = '${ded}' order by created_at`);
      expect(reversals.map((r) => r.amt)).toEqual([0.5, 2.5]);
      // nothing can return the half-day again: a second cancellation, a second review, or a direct restoration
      await refused(emp, () => call(UID.halfday!, `select cancel_leave_request($1)`, [rid]), /can no longer be cancelled \(status: cancelled\)/);
      await refused(emp, () => admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by) values ('${emp}', 'annual', current_date, 'reversal', 0.5, 'leave_day_review', '${d.review_id}', '${ded}', '${U.hr}')`), /cannot exceed the deduction itself/);
      expect(await annual(emp)).toBe(30);
      // Recovery stayed separate: no Recovery row was written by any of this
      expect((await admin(`select count(*)::int as n from comp_day_ledger where employee_id = '${emp}'`))[0]!.n).toBe(0);
    });

    it("self refused: an HR Admin cannot review work on their own leave, even with the manager's confirmation", async () => {
      const rid = id(), s = id();
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${E.hr2}', 'annual', '2026-01-01', 'accrual', 30, '${U.hr}');
        insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${E.hr2}', 'annual', '2026-04-06', '2026-04-08', 3, 'approved', '2026-03-20T00:00:00Z');
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${E.hr2}', 'annual', '2026-04-06', 'deduction', -3, 'leave_request', '${rid}', '${U.hr}');
        insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${E.hr2}', '2026-04-07T05:00:00Z', '2026-04-07T09:00:00Z', 'closed');
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${E.hr2}', 'office', '2026-04-07T05:00:00Z', '2026-04-07T09:00:00Z')`);
      await confirm(U.mgr, rid, "2026-04-07", 1);
      await refused(E.hr2, () => hrDecide(U.hr2, rid, "2026-04-07", "restore_one"), /cannot review work on your own leave/);
      await refused(E.hr2, () => hrDecide(U.hr2, rid, "2026-04-07", "keep"), /cannot review work on your own leave/);
      await refused(E.hr2, () => hrDecide(U.hrB, rid, "2026-04-07", "restore_one"), /Only HR Admin may review work during approved leave/);
      expect(await hrDecide(U.hr, rid, "2026-04-07", "restore_one")).toMatchObject({ restored_days: 1 });
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------------------------------
  describe("6. Attendance corrections (Q19): originals kept, no self-correction, midnight is one shift", () => {
    async function session(emp: string, inUtc: string, outUtc: string | null) {
      const s = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '${inUtc}', ${outUtc ? `'${outUtc}'` : "null"}, '${outUtc ? "closed" : "open"}');
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', 'office', '${inUtc}', ${outUtc ? `'${outUtc}'` : "null"})`);
      return s;
    }
    const attendance = async (emp: string) =>
      JSON.stringify((await admin(`select
        (select coalesce(json_agg(json_build_array(id, clock_in_at, clock_out_at, status, hr_closed_by) order by id), '[]'::json) from attendance_sessions where employee_id = '${emp}') as s,
        (select coalesce(json_agg(json_build_array(id, segment_start, segment_end) order by id), '[]'::json) from attendance_segments where employee_id = '${emp}') as g,
        (select count(*) from attendance_session_corrections where employee_id = '${emp}') as c`))[0]);

    it("an HR entry is written to the correction history under the HR Admin who made it, with a reason; the history cannot be edited or removed", async () => {
      // (Changing the times of an existing session keeps the original punch: recovery_windows_lifecycle.rls.test.ts "HR closes a missing clock-out" and
      // recovery_windows_operations.rls.test.ts "hr_correct_attendance_session" assert original_clock_out_at. This test covers the history itself.)
      const emp = await employee("corr");
      await expect(call(U.hr, `select hr_add_missing_attendance($1, '2026-11-02T05:00:00Z', '2026-11-02T13:00:00Z', 'office', null, null, ' ')`, [emp])).rejects.toThrow(/A reason is required/);
      const added = await call(U.hr, `select hr_add_missing_attendance($1, '2026-11-02T05:00:00Z', '2026-11-02T13:00:00Z', 'office', null, null, 'Fictional: badge reader was down') as id`, [emp]);
      const h = (await admin(`select kind, original_clock_in_at, corrected_clock_in_at, corrected_clock_out_at, reason, actor_id from attendance_session_corrections where session_id = '${added.id}'`))[0]!;
      expect(h).toMatchObject({ kind: "add_missing", original_clock_in_at: null, reason: "Fictional: badge reader was down", actor_id: U.hr });
      expect(new Date(h.corrected_clock_out_at).toISOString()).toBe("2026-11-02T13:00:00.000Z");
      expect((await admin(`select recorded_by_hr, recorded_by_hr_by from attendance_sessions where id = '${added.id}'`))[0]).toMatchObject({ recorded_by_hr: true, recorded_by_hr_by: U.hr });
      for (const uid of [U.hr, UID.corr!, U.mgr]) {
        await db.asUserCommit(uid, async (q) => { await q(`update attendance_session_corrections set corrected_clock_in_at = now(), reason = 'changed' where session_id = '${added.id}'`); }).catch(() => undefined);
        await db.asUserCommit(uid, async (q) => { await q(`delete from attendance_session_corrections where session_id = '${added.id}'`); }).catch(() => undefined);
      }
      const again = (await admin(`select reason, corrected_clock_in_at from attendance_session_corrections where session_id = '${added.id}'`))[0]!;
      expect(again.reason).toBe("Fictional: badge reader was down");
      expect(new Date(again.corrected_clock_in_at).toISOString()).toBe("2026-11-02T05:00:00.000Z");
    });

    it("a shift that crosses midnight stays ONE session and one segment; it is not split into two shifts", async () => {
      const emp = await employee("midnight");
      // 20:00 to 03:00 Dubai time (16:00 to 23:00 UTC; local midnight is 20:00 UTC)
      await call(U.hr, `select hr_add_missing_attendance($1, '2026-11-03T16:00:00Z', '2026-11-03T23:00:00Z', 'office', null, null, 'Fictional: night shift, reader offline')`, [emp]);
      expect((await admin(`select count(*)::int as n from attendance_sessions where employee_id = '${emp}'`))[0]!.n).toBe(1);
      expect((await admin(`select count(*)::int as n from attendance_segments where employee_id = '${emp}'`))[0]!.n).toBe(1);
      // an open session that crossed midnight is closed as ONE session too
      const open = await session(emp, "2026-11-10T16:00:00Z", null);
      await call(U.hr, `select hr_close_attendance_session($1, '2026-11-10T23:30:00Z', 'Fictional: forgot to clock out')`, [open]);
      expect((await admin(`select count(*)::int as n from attendance_sessions where employee_id = '${emp}'`))[0]!.n).toBe(2);
      expect((await admin(`select count(*)::int as n from attendance_segments where session_id = '${open}'`))[0]!.n).toBe(1);
    });

    it("self refused: an HR Admin cannot add or close their own attendance; another HR Admin can; another company's cannot", async () => {
      const open = await session(E.hr2, "2026-11-05T05:00:00Z", null);
      const before = await attendance(E.hr2);
      await expect(call(U.hr2, `select hr_add_missing_attendance($1, '2026-11-01T05:00:00Z', '2026-11-01T15:00:00Z', 'office', null, null, 'mine')`, [E.hr2])).rejects.toThrow(/cannot correct your own attendance/);
      await expect(call(U.hr2, `select hr_close_attendance_session($1, '2026-11-05T15:00:00Z', 'mine')`, [open])).rejects.toThrow(/cannot correct your own attendance/);
      await expect(call(U.hrB, `select hr_add_missing_attendance($1, '2026-11-01T05:00:00Z', '2026-11-01T15:00:00Z', 'office', null, null, 'not my company')`, [E.hr2])).rejects.toThrow(/Only HR Admin may add missing attendance/);
      await expect(call(U.mgr, `select hr_close_attendance_session($1, '2026-11-05T15:00:00Z', 'manager')`, [open])).rejects.toThrow(/Only HR Admin/);
      // the guard is on the correction history itself, so it also covers hr_correct_attendance_session (which writes the same history row)
      await expect(call(U.hr2, `insert into attendance_session_corrections (session_id, employee_id, kind, corrected_clock_in_at, corrected_clock_out_at, reason, actor_id) values ($1, $2, 'correct_times', now() - interval '2 hours', now() - interval '1 hour', 'mine', $3)`, [open, E.hr2, U.hr2])).rejects.toThrow(/cannot correct your own attendance|row-level security|permission denied/);
      expect(await attendance(E.hr2)).toBe(before); // identical before and after every refusal
      await call(U.hr, `select hr_close_attendance_session($1, '2026-11-05T15:00:00Z', 'Fictional: forgot to clock out')`, [open]);
      expect((await admin(`select status, hr_closed_by from attendance_sessions where id = '${open}'`))[0]).toMatchObject({ status: "closed", hr_closed_by: U.hr });
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------------------------------
  describe("7. Installation: repeatable, and nothing is switched on", () => {
    it("installing the migration again changes nothing and keeps every rule in force", async () => {
      const snapshot = async () => JSON.stringify((await admin(`select
        (select json_agg(json_build_array(key, enabled) order by key) from hr_integrity_switches) as switches,
        (select json_agg(json_build_array(job_key, enabled) order by job_key) from automation_job_settings) as jobs,
        (select count(*) from comp_day_ledger) as ledger, (select count(*) from recovery_limit_exceptions) as ex, (select count(*) from recovery_credit_holds) as holds,
        (select json_agg(json_build_array(tgname, tgrelid::regclass::text, tgenabled) order by tgname) from pg_trigger where tgname in ('comp_day_ledger_integrity_guard', 'leave_requests_recovery_limit_before', 'leave_requests_recovery_limit_after', 'attendance_session_corrections_no_self', 'attendance_sessions_no_self_close')) as triggers`))[0]);
      const before = await snapshot();
      await db.applyMigration("20270126000600_hr_leave_ledger_integrity.sql");
      expect(await snapshot()).toBe(before);
      const jobs = await admin(`select job_key, enabled from automation_job_settings order by job_key`);
      expect(jobs).toEqual([{ job_key: "comp_day_expiry", enabled: false }, { job_key: "leave_accrual", enabled: false }]); // both automation jobs stay OFF
      expect((await admin(`select count(*)::int as n from hr_integrity_switches where enabled`))[0]!.n).toBe(5); // round 2 added 'recovery_review_blocks_use'
    });

    it("the new functions are not callable without signing in, and the internal ones not at all", async () => {
      const rows = await admin(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('recovery_limit_preview', 'recovery_limit_for_request', 'submit_leave_request_with_recovery_exception', 'hr_decide_recovery_limit_exception',
          'hr_hold_recovery_credit', 'hr_release_recovery_credit_hold', 'hr_release_recovery_credit_hold_for_credit', 'hr_extend_recovery_credit', 'recovery_credit_lots', 'manager_confirm_leave_day_work', 'manager_leave_day_work_list', 'hr_decide_leave_day_review',
          'recovery_break_evaluate', 'recovery_break_covered', 'recovery_credit_assert_hr', 'recovery_is_scheduled_workday', 'recovery_request_workdays', 'recovery_ledger_guard', 'recovery_limit_guard', 'attendance_self_correction_guard') order by 1`);
      const internal = new Set(["recovery_break_evaluate", "recovery_break_covered", "recovery_credit_assert_hr", "recovery_is_scheduled_workday", "recovery_request_workdays", "recovery_ledger_guard", "recovery_limit_guard", "attendance_self_correction_guard"]);
      expect(rows).toHaveLength(20);
      for (const r of rows) {
        expect(`${r.proname} anon=${r.anon}`).toBe(`${r.proname} anon=false`);
        expect(`${r.proname} authenticated=${r.auth}`).toBe(`${r.proname} authenticated=${!internal.has(r.proname as string)}`);
      }
    });
  });
});
