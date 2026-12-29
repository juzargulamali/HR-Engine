import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_PL, COMPANY_SA, H, createRecoveryFixtures, plusSeconds, type Person } from "../src/recoveryFixtures";

// Fix: 20270123000100_leave_ledger_correctness.sql (Part B F7, F8, F9). BEFORE = every migration before the fix (shows the defect); AFTER = all migrations (shows the
// fix and the guards that must keep holding). Fictional data only. Every call COMMITS so the stored state is read back with plain superuser reads.
const FIX = "20270123000100_leave_ledger_correctness.sql";
const SAT = "2027-01-09T05:00:00Z"; // a Saturday (weekly rest day) in AE, 09:00 Dubai: 5 h earns 0.5 day, 7 h earns 1 day

describe.each([
  { label: "BEFORE the fix", before: true },
  { label: "AFTER the fix", before: false },
])("leave ledger correctness ($label)", ({ before }) => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const { setClock, newPerson, seedSessions, recalc, requests } = fx;
  let hr: Person;
  let ceo: Person;
  let workflowId = "";

  beforeAll(async () => {
    if (before) await db.setupBefore(FIX);
    else await db.setup();
    await fx.setupDatabase();
    // Round A decision 3 (row 114): a change that takes time away from an existing entry is now held for the employee's review. This suite proves the
    // ledger arithmetic once a change is made, so that hold is switched off here; the hold itself is proved in hr_attendance_hold.rls.test.ts.
    if (!before) await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('correction_employee_review', false, 'test: earlier rule') on conflict (key) do update set enabled = false`);
    hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
    await db.seed(`
      insert into public_holidays (country_code, holiday_date, name) values ('AE', '2027-04-14', 'Fictional weekday holiday'), ('PL', '2027-04-14', 'Fictional weekday holiday') on conflict do nothing;
    `);
    // HR Batch 1 round 2: a calendar counts for a day count only once HR has confirmed it (a no-op on the schema from before that rule).
    await confirmFixtureCalendar(db, "AE", 2027);
    await confirmFixtureCalendar(db, "PL", 2027);
    await newPerson(COMPANY_PL, "PL", ["ceo"]);
      await db.seed(`
        insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
          values ('${randomUUID()}', 'AE', 'leave_rules', 201, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now()),
                 ('${randomUUID()}', 'PL', 'leave_rules', 201, '2026-06-01', 'active', '{"deduction_mode":"workingDays"}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
        insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
          select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 201 union all select id, 'recovery', 'Recovery Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 201;
      `);
    const { rows } = await db.seed(`select id from approval_workflows where company_id = '${COMPANY_AE}' and entity_type = 'leave_request'`);
    workflowId = rows[0]?.id;
  }, 90_000);
  afterAll(async () => {
    await db.teardown();
  });

  const asCommit = <T>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
  const dubaiToday = async (offset: number) => (await db.seed(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`)).rows[0].d as string;

  // ---------------------------------------------------------------- F7
  describe("F7: an expired Recovery credit cannot be spent even when the expiry job has not run", () => {
    let offset = 20;
    async function recoveryRequest(p: Person, days: number) {
      const requestId = randomUUID();
      const approvalId = randomUUID();
      offset += 3;
      const start = await dubaiToday(offset);
      await db.seed(`
        insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${requestId}', '${p.employeeId}', 'recovery', '${start}', '${start}', ${days});
        insert into approvals (id, entity_type, entity_id, workflow_id, step_order, approver_id) values ('${approvalId}', 'leave_request', '${requestId}', '${workflowId}', 1, '${hr.userId}');
      `);
      return { requestId, approvalId };
    }
    const earned = (p: Person, days: number, expiry: string | null) =>
      db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${p.employeeId}', '2026-06-01', 'earned', ${days}, 'recovery_credit', ${expiry ? `'${expiry}'` : "null"}, '${hr.userId}')`);
    const decide = (approvalId: string) => asCommit(hr, "select decide_leave_approval($1, 'approved', null)", [approvalId]);
    async function status(requestId: string) {
      return (await db.seed(`select status from leave_requests where id = '${requestId}'`)).rows[0].status as string;
    }
    async function balance(p: Person) {
      return (await db.seed(`select coalesce(sum(days),0)::float8 as b from comp_day_ledger where employee_id = '${p.employeeId}'`)).rows[0].b as number;
    }

    it("a credit that lapsed 8 days ago (no expiry row posted yet) is refused after the fix; before the fix it was approved", async () => {
      const p = await newPerson(COMPANY_AE, "AE");
      await earned(p, 1, await dubaiToday(-8));
      const { requestId, approvalId } = await recoveryRequest(p, 1);
      if (before) {
        await decide(approvalId);
        expect(await status(requestId)).toBe("approved");
        return;
      }
      await expect(decide(approvalId)).rejects.toThrow(/Insufficient balance to approve this recovery: 1\.00 day\(s\) requested, only 0\.00 day\(s\) available/);
      expect(await status(requestId)).not.toBe("approved");
      expect(await balance(p)).toBe(1); // nothing consumed, nothing posted
    });

    it.skipIf(before)("a credit expiring today is expired (same boundary as the sweep); one expiring tomorrow is still spendable", async () => {
      const today = await newPerson(COMPANY_AE, "AE");
      await earned(today, 1, await dubaiToday(0));
      const r1 = await recoveryRequest(today, 1);
      await expect(decide(r1.approvalId)).rejects.toThrow(/Insufficient balance/);

      const tomorrow = await newPerson(COMPANY_AE, "AE");
      await earned(tomorrow, 1, await dubaiToday(1));
      const r2 = await recoveryRequest(tomorrow, 1);
      await decide(r2.approvalId);
      expect(await status(r2.requestId)).toBe("approved");
      expect(await balance(tomorrow)).toBe(0);
    });

    it.skipIf(before)("lapsed + valid credits: only the valid one can be spent; an opening without a date is kept, but a booking cannot use it until HR records its dates", async () => {
      const p = await newPerson(COMPANY_AE, "AE");
      await earned(p, 1, await dubaiToday(-3));
      await earned(p, 1, await dubaiToday(90));
      const big = await recoveryRequest(p, 2);
      await expect(decide(big.approvalId)).rejects.toThrow(/only 1\.00 day\(s\) available/);
      const one = await recoveryRequest(p, 1);
      await decide(one.approvalId);
      expect(await status(one.requestId)).toBe("approved");

      const noDate = await newPerson(COMPANY_AE, "AE");
      await earned(noDate, 1, null);
      // HR Batch 1 round 2 (Q07; QA R0D third bullet). OLD expectation: the booking was sent and approved against the undated credit. NEW: an undated credit is a
      // separate visible balance that HR verifies before any automatic use, so the booking is refused with a sentence naming HR and the credit is untouched.
      await expect(recoveryRequest(noDate, 1)).rejects.toThrow(/you can use 0 day\(s\) now\. 1 more day\(s\) are waiting for HR to review \(on hold, or with no date recorded\)/);
      expect(await balance(noDate)).toBe(1);
      expect(Number((await db.seed(`select comp_day_spendable('${noDate.employeeId}')::float8 as v`)).rows[0].v)).toBe(1); // still there, never expired, never dated by assumption
    });

    it.skipIf(before)("a credit the expiry job already swept is not subtracted twice", async () => {
      const p = await newPerson(COMPANY_AE, "AE");
      await earned(p, 1, await dubaiToday(-8));
      await db.seed(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by) values ('${p.employeeId}', current_date, 'expired', -1, 'expiry', '${hr.userId}')`);
      await earned(p, 1, await dubaiToday(60));
      const r = await recoveryRequest(p, 1);
      await decide(r.approvalId);
      expect(await status(r.requestId)).toBe("approved");
      expect(await balance(p)).toBe(0); // 1 earned - 1 expired + 1 earned - 1 redeemed
    });
  });

  // ---------------------------------------------------------------- F8
  describe.skipIf(before)("F8: the database verifies the stored day count against the dates", () => {
    let emp: Person;
    let pl: Person;
    beforeAll(async () => {
      emp = await newPerson(COMPANY_AE, "AE");
      pl = await newPerson(COMPANY_PL, "PL");
    }, 30_000);
    const submit = (p: Person, s: string, e: string, hs: boolean, he: boolean, days: number) =>
      asCommit<{ id: string }>(p, "select submit_leave_request('annual', $1, $2, $3, $4, $5, null) as id", [s, e, hs, he, days]);

    it("the Part B defect: a one-day request cannot be stored as 5 days, nor 12-14 Jan 2027 as anything but 3 (calendar-day mode)", async () => {
      await expect(submit(emp, "2027-01-12", "2027-01-12", false, false, 5)).rejects.toThrow(/does not match these dates/);
      await expect(submit(emp, "2027-01-12", "2027-01-14", false, false, 2)).rejects.toThrow(/does not match these dates/);
      expect((await db.seed(`select count(*)::int as n from leave_requests where employee_id = '${emp.employeeId}'`)).rows[0].n).toBe(0);
    });

    it("correct totals still submit and are stored as sent: calendar days (a weekend counts), half days, holiday ignored in UAE mode", async () => {
      expect((await submit(emp, "2027-01-12", "2027-01-14", false, false, 3)).length).toBe(1);
      expect((await submit(emp, "2027-02-05", "2027-02-08", false, false, 4)).length).toBe(1); // Fri-Mon spans a weekend, all counted
      expect((await submit(emp, "2027-03-01", "2027-03-01", true, false, 0.5)).length).toBe(1);
      expect((await submit(emp, "2027-03-09", "2027-03-11", true, true, 2)).length).toBe(1); // 3 - 0.5 - 0.5
      expect((await submit(emp, "2027-04-13", "2027-04-15", false, false, 3)).length).toBe(1); // the 14th is a holiday but UAE mode does not extend for it
      const { rows } = await db.seed(`select total_days::float8 as d from leave_requests where employee_id = '${emp.employeeId}' order by start_date`);
      expect(rows.map((r) => r.d)).toEqual([3, 4, 0.5, 2, 3]);
    });

    it("working-day mode (Poland): weekends and the holiday are excluded, so a Friday to Tuesday request is 3 days and 4 is refused", async () => {
      await expect(submit(pl, "2027-04-09", "2027-04-13", false, false, 5)).rejects.toThrow(/does not match/);
      expect((await submit(pl, "2027-04-09", "2027-04-13", false, false, 3)).length).toBe(1);
      expect((await submit(pl, "2027-04-14", "2027-04-16", false, false, 2)).length).toBe(1); // Wed holiday excluded, Thu + Fri
    });

    it("the helper mirrors the app calculator and reports NULL where it cannot (no covering policy)", async () => {
      const { rows } = await db.seed(`
        select leave_expected_total_days('AE', '2027-01-12', '2027-01-14', false, false)::float8 as a,
               leave_expected_total_days('AE', '2019-01-12', '2019-01-14', false, false) as b`);
      expect(rows[0].a).toBe(3);
      expect(rows[0].b).toBeNull();
    });

    it("the approval route and atomicity are unchanged: a mismatch leaves no leave request and no approval behind", async () => {
      const x = await newPerson(COMPANY_AE, "AE");
      await expect(submit(x, "2027-05-04", "2027-05-04", false, false, 9)).rejects.toThrow();
      expect((await db.seed(`select count(*)::int as n from approvals a join leave_requests l on l.id = a.entity_id where l.employee_id = '${x.employeeId}'`)).rows[0].n).toBe(0);
    });
  });

  it.skipIf(!before)("F8 BEFORE the fix: a one-day request is stored as 5 days (the defect)", async () => {
    const e = await newPerson(COMPANY_AE, "AE");
    await asCommit(e, "select submit_leave_request('annual', '2027-01-12', '2027-01-12', false, false, 5, null)");
    expect((await db.seed(`select total_days::float8 as d from leave_requests where employee_id = '${e.employeeId}'`)).rows[0].d).toBe(5);
  });

  // ---------------------------------------------------------------- F9
  describe("F9: successive approved corrections 0.5 -> 1 -> 0.5 -> 1", () => {
    async function approve(requestId: string) {
      for (let guard = 0; guard < 4; guard += 1) {
        const { rows } = await db.seed(`select id, approver_id, queue_roles::text[] as qr from approvals where entity_type = 'recovery_credit' and entity_id = '${requestId}' and decision = 'pending' order by step_order limit 1`);
        const pending = rows[0];
        if (!pending) return;
        if (pending.approver_id) await db.asUserCommit(pending.approver_id, async (q) => q("select decide_leave_approval($1, 'approved', 'ok')", [pending.id]));
        else if (pending.qr?.includes("ceo")) await db.asUserCommit(ceo.userId, async (q) => q("select decide_leave_approval($1, 'approved', 'ok')", [pending.id]));
        else await db.asUserCommit(hr.userId, async (q) => q("select decide_recovery_credit_request($1, 'approved', 'checked', 'ok')", [requestId]));
      }
    }
    const correct = async (sessionId: string, hours: number) => {
      await setClock(plusSeconds(SAT, 30 * H));
      await asCommit(hr, "select hr_correct_attendance_session($1, $2, $3, 'Fictional correction')", [sessionId, SAT, plusSeconds(SAT, hours * H)]);
    };
    const balance = async (p: Person) => (await db.seed(`select coalesce(sum(days),0)::float8 as b from comp_day_ledger where employee_id = '${p.employeeId}'`)).rows[0].b as number;

    async function start(hours: number) {
      const person = await newPerson(COMPANY_AE, "AE");
      await setClock(plusSeconds(SAT, (hours + 9) * H));
      await seedSessions(person, [{ start: SAT, end: plusSeconds(SAT, hours * H), lead: person.employeeId, project: "Project X", mode: "site_work" }]);
      await recalc(person);
      const rs = await requests(person);
      await approve(rs[0]!.id);
      const { rows } = await db.seed(`select id from attendance_sessions where employee_id = '${person.employeeId}'`);
      return { person, sessionId: rows[0].id as string };
    }

    it("0.5 -> 1 -> 0.5: the reduction request exists after the fix (before: none, credit stays 1); expiry is unchanged", async () => {
      const { person, sessionId } = await start(5);
      const original = (await db.seed(`select expiry_date::text as e from comp_day_ledger where employee_id = '${person.employeeId}' and entry_type = 'earned'`)).rows[0].e as string;
      await correct(sessionId, 7);
      const topUp = (await requests(person)).find((r) => r.event_type === "window_top_up")!;
      await approve(topUp.id);
      expect(await balance(person)).toBe(1);

      await correct(sessionId, 5);
      const reduction = (await requests(person)).find((r) => r.event_type === "window_reduction");
      if (before) {
        expect(reduction).toBeUndefined();
        await recalc(person);
        expect(await balance(person)).toBe(1); // the defect
        return;
      }
      expect(reduction).toMatchObject({ days: 0.5, status: "submitted" });
      await approve(reduction!.id);
      expect(await balance(person)).toBe(0.5);
      const surviving = await db.seed(`select expiry_date::text as e from comp_day_ledger where employee_id = '${person.employeeId}' and entry_type = 'earned' and days > 0`);
      expect(surviving.rows.every((r) => r.e === original)).toBe(true);
    });

    it.skipIf(before)("with the hold on, 0.5 -> 1 -> 0.5 -> 1: the reduction waits for the employee and the later increase posts at once", async () => {
      await db.seed(`update hr_integrity_switches set enabled = true where key = 'correction_employee_review'`);
      try {
        const { person, sessionId } = await start(5);
        const reviewed = async (hours: number) => {
          await setClock(plusSeconds(SAT, 30 * H));
          return (await asCommit<{ r: string }>(hr, "select hr_correct_attendance_reviewed($1, $2, $3, 'Fictional correction') as r", [sessionId, SAT, plusSeconds(SAT, hours * H)]))[0]!.r;
        };
        expect(await reviewed(7)).toBe("applied");
        await approve((await requests(person)).find((r) => r.event_type === "window_top_up")!.id);
        expect(await reviewed(5)).toBe("held");
        expect((await requests(person)).some((r) => r.event_type === "window_reduction")).toBe(false);
        expect(await balance(person)).toBe(1);
        const { rows } = await db.seed(`select n.id, n.revision, c.id as change_id from hr_correction_notices n join hr_attendance_changes c on c.id = n.subject_id where c.employee_id = '${person.employeeId}'`);
        await asCommit(person, "select hr_correction_respond($1, $2, 'confirm')", [rows[0].id, rows[0].revision]);
        await asCommit(hr, "select hr_attendance_change_apply($1, $2, $3)", [rows[0].change_id, rows[0].id, rows[0].revision]);
        await approve((await requests(person)).find((r) => r.event_type === "window_reduction")!.id);
        expect(await balance(person)).toBe(0.5);
        expect(await reviewed(7)).toBe("applied");
        expect((await requests(person)).filter((r) => r.event_type === "window_top_up")).toHaveLength(2);
      } finally {
        await db.seed(`update hr_integrity_switches set enabled = false where key = 'correction_employee_review'`);
      }
    });

    it.skipIf(before)("a third change (back to 7 h) raises a new top-up instead of failing; a repeat recalculation creates nothing more", async () => {
      const { person, sessionId } = await start(5);
      await correct(sessionId, 7);
      await approve((await requests(person)).find((r) => r.event_type === "window_top_up")!.id);
      await correct(sessionId, 5);
      await approve((await requests(person)).find((r) => r.event_type === "window_reduction")!.id);
      expect(await balance(person)).toBe(0.5);
      await correct(sessionId, 7);
      const reqs = await requests(person);
      const second = reqs.filter((r) => r.event_type === "window_top_up");
      expect(second).toHaveLength(2);
      expect(second[1]).toMatchObject({ days: 0.5, status: "submitted" });
      expect(reqs.filter((r) => r.event_type === "window")).toHaveLength(1);
      const n = reqs.length;
      await recalc(person);
      await recalc(person);
      expect(await requests(person)).toHaveLength(n);
      await approve(second[1]!.id);
      expect(await balance(person)).toBe(1);
    });

    it.skipIf(before)("guard: at most ONE pending adjustment per window (the index still protects pending rows)", async () => {
      const { rows } = await db.seed(`select indexdef from pg_indexes where indexname = 'recovery_credit_requests_active_adjustment_per_window'`);
      expect(rows[0].indexdef).toMatch(/UNIQUE/);
      expect(rows[0].indexdef).toMatch(/submitted/);
      expect(rows[0].indexdef).not.toMatch(/'approved'|<> ALL|NOT IN/i);
    });

    it.skipIf(before)("guard: a 0.5 -> 1 correction without a reduction still behaves as before (one top-up, repeats change nothing)", async () => {
      const { person, sessionId } = await start(5);
      await correct(sessionId, 7);
      for (let i = 0; i < 3; i += 1) await recalc(person);
      expect((await requests(person)).map((r) => [r.event_type, r.status, r.days])).toEqual([["window", "approved", 0.5], ["window_top_up", "submitted", 0.5]]);
      expect(await balance(person)).toBe(0.5);
    });
  });
});
void COMPANY_SA;
