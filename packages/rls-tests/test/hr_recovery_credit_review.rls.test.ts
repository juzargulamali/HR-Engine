import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";

// 20270126000600_hr_leave_ledger_integrity.sql, part B section 3 and 3b (HR Batch 1 round 2; QA section 1, R0D third bullet; Q07, Q17):
// a Recovery credit that is waiting for HR (on hold, or with no date) is not used by a booking and not expired until HR documents a resolution.
// It stays visible to the employee, their manager line and HR. Fictional data only. Country AE: Asia/Dubai, working week Monday to Friday.
//
// REPRODUCTION, on the first candidate (34371c58), before this correction: with ONE credit of 2 days on hold, a 1-day Recovery booking was sent,
// approved and charged to the held credit ({"status":"approved","redeemed":-1,"held_left":1,"hold":"active"}). The first test below is that case.
const id = () => randomUUID();
const POLICY = id();
const CO = { a: id(), b: id() };
const U = { hr: id(), hr2: id(), hrB: id(), mgr: id() };
const E = { hr2: id(), mgr: id() };
const UID: Record<string, string> = {};
const EMP: Record<string, string> = {};
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("HR Batch 1 round 2: Recovery credits waiting for HR are not used and not expired", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const call = <T = Row>(uid: string | null, sql: string, params: unknown[] = []) => db.asUserCommit(uid, async (q) => (await q(sql, params)).rows[0] as T);
  const read = <T = Row>(uid: string | null, sql: string, params: unknown[] = []) => db.asUser(uid, async (q) => (await q(sql, params)).rows as T[]);

  async function employee(key: string, company = CO.a) {
    n += 1;
    UID[key] = id();
    EMP[key] = id();
    await admin(`insert into auth.users (id, email) values ('${UID[key]}', 'rcr${n}@example.invalid');
      insert into profiles (id, email, full_name) values ('${UID[key]}', 'rcr${n}@example.invalid', 'Fictional Person${n}') on conflict (id) do nothing;
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id)
      values ('${EMP[key]}', '${UID[key]}', 'RCR${n}', '${company}', 'AE', 'Fictional', 'Person${n}', '2024-01-01', ${company === CO.a ? `'${E.mgr}'` : "null"})`);
    return EMP[key]!;
  }
  /** everything that must be identical before and after a refused action, including the decision history */
  const state = async (emp: string) =>
    JSON.stringify(
      (
        await admin(`select
          (select coalesce(json_agg(json_build_array(id, entry_type, days, expiry_date, txn_date, reference_type, reference_id, reversal_of_id, created_by, note) order by id), '[]'::json) from comp_day_ledger where employee_id = '${emp}') as comp,
          (select coalesce(json_agg(json_build_array(id, status, start_date, end_date, total_days) order by id), '[]'::json) from leave_requests where employee_id = '${emp}') as requests,
          (select coalesce(json_agg(json_build_array(id, status, days_on_hold, released_by, resolution, returned_credit_id) order by id), '[]'::json) from recovery_credit_holds where employee_id = '${emp}') as holds,
          (select coalesce(json_agg(json_build_array(id, new_expiry_date) order by id), '[]'::json) from recovery_credit_extensions where employee_id = '${emp}') as extensions,
          (select coalesce(json_agg(json_build_array(id, status, decided_by) order by id), '[]'::json) from recovery_limit_exceptions where employee_id = '${emp}') as exceptions,
          (select coalesce(json_agg(json_build_array(id, entity_id, step_order, decision, decided_at, approver_id, comments) order by id), '[]'::json) from approvals where entity_id in (select id from leave_requests where employee_id = '${emp}')) as approvals`)
      )[0],
    );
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
  const summary = async (uid: string, emp: string | null) => {
    const v = (await read(uid, `select recovery_credit_summary($1) as v`, [emp]))[0]!.v as Row;
    return { usable: Number(v.usable), on_hold: Number(v.on_hold), undated: Number(v.undated), waiting_for_hr: Number(v.waiting_for_hr), spendable: Number(v.spendable) };
  };
  const lots = (uid: string, emp: string | null) =>
    read(uid, `select credit_id, earned_date::text as earned, days_remaining::float8 as days, expiry_date::text as expiry, final_usable_date::text as final, state, hold_reason from recovery_credit_lots($1)`, [emp]);
  const hold = async (uid: string, c: string, reason = "Fictional: the employee disputes how this day was counted") => (await call(uid, `select hr_hold_recovery_credit($1, $2) as v`, [c, reason])).v as Row;
  const release = async (uid: string, c: string, resolution = "Fictional: reviewed with the site log, the credit stands") => (await call(uid, `select hr_release_recovery_credit_hold_for_credit($1, $2) as v`, [c, resolution])).v as Row;
  const submit = (uid: string, start: string, end: string, days: number) => call(uid, `select submit_leave_request('recovery', $1, $2, false, false, $3, 'Fixture') as id`, [start, end, days]);
  const pendingStep = async (rid: string) => (await admin(`select id, approver_id from approvals where entity_id = '${rid}' and decision = 'pending' order by step_order limit 1`))[0] as { id: string; approver_id: string } | undefined;
  const approve = async (rid: string) => {
    const a = await pendingStep(rid);
    if (!a) throw new Error("no pending approval step");
    return call(a.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [a.id]);
  };
  const status = async (rid: string) => (await admin(`select status from leave_requests where id = '${rid}'`))[0]!.status as string;
  const charges = async (rid: string) => (await admin(`select days::float8 as days from comp_day_ledger where reference_type = 'leave_request' and reference_id = '${rid}' and entry_type = 'redeemed'`)).map((r) => r.days as number);
  const NAMES_HR_SUBMIT = /you can use (\S+) day\(s\) now\. (\S+) more day\(s\) are waiting for HR to review \(on hold, or with no date recorded\) and cannot be used until HR has reviewed them\. Ask HR to review those credits.* Nothing was sent\./;
  const NAMES_HR_APPROVE = /cannot be approved yet: it needs (\S+) day\(s\) of Recovery Leave and only (\S+) day\(s\) can be used now\. (\S+) more day\(s\) are waiting for HR to review.*An HR Admin must review those credits first.*Nothing was changed\./;

  beforeAll(async () => {
    await db.setup();
    // Row 113 changed the order (manager confirms, then one HR decision), proved in hr_leave_manager_then_hr.rls.test.ts. This suite proves the rules underneath,
    // and HR agreements recorded before row 113, so it runs with the owner's forward-recovery switch off.
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_manager_then_hr', false, 'test: earlier order') on conflict (key) do update set enabled = false`);
    await admin(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'hr@example.invalid'), ('${U.hr2}', 'hr2@example.invalid'), ('${U.hrB}', 'hrb@example.invalid'), ('${U.mgr}', 'mgr@example.invalid');
      insert into profiles (id, email, full_name) values ('${U.hr}', 'hr@example.invalid', 'Fictional HR One'), ('${U.hr2}', 'hr2@example.invalid', 'Fictional HR Two'), ('${U.hrB}', 'hrb@example.invalid', 'Fictional HR B'),
        ('${U.mgr}', 'mgr@example.invalid', 'Fictional Manager') on conflict (id) do nothing;
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hr2}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.mgr}', 'line_manager', '${CO.a}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.mgr}', '${U.mgr}', 'RCR-M', '${CO.a}', 'AE', 'Fictional', 'Manager', '2023-01-01'),
        ('${E.hr2}', '${U.hr2}', 'RCR-H', '${CO.a}', 'AE', 'Fictional', 'HrTwo', '2023-01-01');
      update employees set manager_id = '${E.mgr}' where id = '${E.hr2}';
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${POLICY}', 'recovery', 'Recovery Leave', 'annual_grant');
      insert into public_holidays (country_code, holiday_date, name) values ('AE', '2027-03-10', 'Fictional midweek holiday') on conflict do nothing`);
    // Round 2 (Q10, block C2): a calendar counts for a leave day count only once HR has confirmed it. That rule is tested in
    // hr_leave_advance_recheck.rls.test.ts; here the fictional AE 2027 calendar is confirmed as a fixture so the Recovery rules are reached.
    await confirmFixtureCalendar(db, "AE", 2027);
  }, 180_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("the reproduced case: the only credit is on hold, so a booking is refused with a sentence naming HR and the held days are untouched", async () => {
    const emp = await employee("repro");
    const c = await credit(emp, 2, "2026-12-01", "2098-01-01");
    const original = (await admin(`select row_to_json(l)::text as j from comp_day_ledger l where id = '${c}'`))[0]!.j;
    const h = await hold(U.hr, c);
    expect(h).toMatchObject({ status: "active", days_on_hold: 2, original_expiry_date: "2098-01-01", replayed: false });
    await refused(emp, () => submit(UID.repro!, "2027-03-01", "2027-03-01", 1), /needs 1 day\(s\) of Recovery Leave and you can use 0 day\(s\) now\. 2 more day\(s\) are waiting for HR to review.*Ask HR to review those credits, then send the request again\. Nothing was sent\./);
    expect(await summary(UID.repro!, null)).toEqual({ usable: 0, on_hold: 2, undated: 0, waiting_for_hr: 2, spendable: 0 });
    expect((await lots(UID.repro!, null))[0]).toMatchObject({ credit_id: c, days: 2, expiry: "2098-01-01", final: "2097-12-31", state: "on_hold" });
    // the credit's own row never changed; the hold took its days out with ONE linked entry under the HR Admin's own name
    expect((await admin(`select row_to_json(l)::text as j from comp_day_ledger l where id = '${c}'`))[0]!.j).toBe(original);
    const rows = await admin(`select entry_type, days::float8 as days, reversal_of_id, created_by, note from comp_day_ledger where reference_type = 'recovery_credit_hold' and reference_id = '${h.hold_id}'`);
    expect(rows).toEqual([{ entry_type: "reversal", days: -2, reversal_of_id: c, created_by: U.hr, note: "Fictional: the employee disputes how this day was counted" }]);
  });

  it("HOW DAYS ARE ALLOCATED: a booking is one unlinked charge, placed on the valid credit with the earliest expiry; a credit with no date comes last", async () => {
    const emp = await employee("alloc");
    const late = await credit(emp, 1, "2026-12-02", "2099-01-01");
    const soon = await credit(emp, 1, "2026-12-01", "2098-01-01");
    const r = await submit(UID.alloc!, "2027-03-01", "2027-03-01", 1);
    await approve(r.id);
    const row = (await admin(`select entry_type, days::float8 as days, reference_type, reversal_of_id from comp_day_ledger where reference_id = '${r.id}'`))[0]!;
    expect(row).toEqual({ entry_type: "redeemed", days: -1, reference_type: "leave_request", reversal_of_id: null }); // not linked to a credit: the replay places it
    const mine = await lots(UID.alloc!, null);
    expect(mine.map((l) => l.credit_id)).toEqual([late]); // the earlier-expiring credit was used
    expect(soon).toBeTruthy();
  });

  it("THE MIXED BALANCE: one eligible credit, one on hold (with the EARLIEST date), one with no date. A booking uses only the eligible credit; a larger one is refused naming HR; after HR releases the hold with a resolution the same booking, retried once, goes through and posts once", async () => {
    const emp = await employee("mixed");
    const eligible = await credit(emp, 1, "2026-12-02", "2099-01-01");
    const disputed = await credit(emp, 2, "2026-12-01", "2098-01-01"); // would be consumed FIRST by the allocation above
    const undated = await credit(emp, 1.5, "2026-01-01", null, "unclassified_confirmation");
    expect(await summary(UID.mixed!, null)).toEqual({ usable: 3, on_hold: 0, undated: 1.5, waiting_for_hr: 1.5, spendable: 4.5 });
    const h = await hold(U.hr, disputed);

    // visible to the employee, the manager line and HR, each credit with what it is; not to another company or a colleague
    const view = await lots(UID.mixed!, null);
    expect(view).toEqual([
      { credit_id: disputed, earned: "2026-12-01", days: 2, expiry: "2098-01-01", final: "2097-12-31", state: "on_hold", hold_reason: "Fictional: the employee disputes how this day was counted" },
      { credit_id: eligible, earned: "2026-12-02", days: 1, expiry: "2099-01-01", final: "2098-12-31", state: "usable", hold_reason: null },
      { credit_id: undated, earned: "2026-01-01", days: 1.5, expiry: null, final: null, state: "no_date", hold_reason: null },
    ]);
    expect(await lots(U.mgr, emp)).toEqual(view);
    expect(await lots(U.hr, emp)).toEqual(view);
    await expect(lots(U.hrB, emp)).rejects.toThrow(/Recovery credits not found/);
    await expect(read(U.hrB, `select recovery_credit_summary($1)`, [emp])).rejects.toThrow(/Recovery credits not found/);
    const want = { usable: 1, on_hold: 2, undated: 1.5, waiting_for_hr: 3.5, spendable: 2.5 };
    expect(await summary(UID.mixed!, null)).toEqual(want);
    expect(await summary(U.mgr, emp)).toEqual(want);
    expect(await summary(U.hr, emp)).toEqual(want);

    // a larger booking is refused before anything is sent, and says what can be used now
    await refused(emp, () => submit(UID.mixed!, "2027-03-15", "2027-03-16", 2), NAMES_HR_SUBMIT);
    await refused(emp, () => submit(UID.mixed!, "2027-03-15", "2027-03-16", 2), /needs 2 day\(s\) of Recovery Leave and you can use 1 day\(s\) now\. 3\.5 more day\(s\).*shorten the request to 1 day\(s\) or fewer/);

    // a booking within the eligible credit is sent, approved and charged ONCE, to the eligible credit only
    const one = await submit(UID.mixed!, "2027-03-01", "2027-03-01", 1);
    await approve(one.id);
    expect(await status(one.id)).toBe("approved");
    expect(await charges(one.id)).toEqual([-1]);
    let now = await lots(UID.mixed!, null);
    expect(now.find((l) => l.credit_id === eligible)).toBeUndefined(); // used
    expect(now.find((l) => l.credit_id === disputed)).toMatchObject({ days: 2, state: "on_hold" }); // not touched
    expect(now.find((l) => l.credit_id === undated)).toMatchObject({ days: 1.5, state: "no_date" }); // not touched
    expect(await summary(UID.mixed!, null)).toEqual({ usable: 0, on_hold: 2, undated: 1.5, waiting_for_hr: 3.5, spendable: 1.5 });

    // the larger booking again: still refused, nothing written
    await refused(emp, () => submit(UID.mixed!, "2027-03-15", "2027-03-16", 2), /you can use 0 day\(s\) now\. 3\.5 more day\(s\) are waiting for HR/);

    // HR's list names the person; HR reviews on the profile. An employee, a manager and another company's HR get nothing from it.
    const waiting = await read(U.hr, `select employee_id, on_hold_days::float8 as on_hold, undated_days::float8 as undated, hold_reasons from hr_recovery_credits_waiting()`);
    expect(waiting.find((w) => w.employee_id === emp)).toEqual({ employee_id: emp, on_hold: 2, undated: 1.5, hold_reasons: "Fictional: the employee disputes how this day was counted" });
    expect(await read(U.hrB, `select employee_id from hr_recovery_credits_waiting()`)).toEqual([]);
    expect(await read(UID.mixed!, `select employee_id from hr_recovery_credits_waiting()`)).toEqual([]);
    expect(await read(U.mgr, `select employee_id from hr_recovery_credits_waiting()`)).toEqual([]);

    // only HR of the company releases, with a written resolution; never the employee, the manager or another company
    await refused(emp, () => release(UID.mixed!, disputed), /Only HR Admin may change a Recovery credit/);
    await refused(emp, () => release(U.mgr, disputed), /Only HR Admin may change a Recovery credit/);
    await refused(emp, () => release(U.hrB, disputed), /Only HR Admin may change a Recovery credit/);
    await refused(emp, () => release(U.hr, disputed, "  "), /Say how the review ended/);
    const out = await release(U.hr2, disputed);
    expect(out).toMatchObject({ hold_id: h.hold_id, status: "released", replayed: false, days_returned: 2, final_usable_date: "2097-12-31", final_usable_date_passed: false, not_returned_reason: null });
    const back = (await admin(`select entry_type, days::float8 as days, txn_date::text as earned, expiry_date::text as expiry, created_by, note from comp_day_ledger where id = '${out.returned_credit_id}'`))[0]!;
    expect(back).toEqual({ entry_type: "earned", days: 2, earned: "2026-12-01", expiry: "2098-01-01", created_by: U.hr2, note: "Fictional: reviewed with the site log, the credit stands" }); // the ORIGINAL dates
    expect((await admin(`select status, released_by, resolution, days_returned::float8 as d from recovery_credit_holds where id = '${h.hold_id}'`))[0]).toEqual({ status: "released", released_by: U.hr2, resolution: "Fictional: reviewed with the site log, the credit stands", d: 2 });
    // a repeated release returns nothing more
    await refused(emp, () => release(U.hr, disputed), /This credit is not on hold any more/);
    expect(((await call(U.hr, `select hr_release_recovery_credit_hold($1, 'again') as v`, [h.hold_id])).v as Row)).toMatchObject({ replayed: true, returned_credit_id: out.returned_credit_id, days_returned: 2 });
    expect((await admin(`select count(*)::int as n from comp_day_ledger where reference_type = 'recovery_credit_hold' and reference_id = '${h.hold_id}' and entry_type = 'earned'`))[0]!.n).toBe(1);
    expect(await summary(UID.mixed!, null)).toEqual({ usable: 2, on_hold: 0, undated: 1.5, waiting_for_hr: 1.5, spendable: 3.5 });

    // the SAME booking, retried once: sent, approved, charged once; a second decision posts nothing more
    const two = await submit(UID.mixed!, "2027-03-15", "2027-03-16", 2);
    const step = (await pendingStep(two.id))!;
    await approve(two.id);
    expect(await status(two.id)).toBe("approved");
    expect(await charges(two.id)).toEqual([-2]);
    await refused(emp, () => call(step.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [step.id]), /./);
    expect(await charges(two.id)).toEqual([-2]);
    now = await lots(UID.mixed!, null);
    expect(now).toEqual([{ credit_id: undated, earned: "2026-01-01", days: 1.5, expiry: null, final: null, state: "no_date", hold_reason: null }]); // the undated credit was never used
    expect(await summary(UID.mixed!, null)).toEqual({ usable: 0, on_hold: 0, undated: 1.5, waiting_for_hr: 1.5, spendable: 1.5 });
    expect((await admin(`select review_needed from comp_day_replay('${emp}')`))[0]!.review_needed).toBe(0);
  });

  it("a hold placed AFTER the request was sent: the approval is refused naming HR, the request and its decision history are unchanged; after the release two simultaneous decisions post one charge", async () => {
    const emp = await employee("late");
    const c = await credit(emp, 2, "2026-12-01", "2098-01-01");
    const r = await submit(UID.late!, "2027-03-01", "2027-03-02", 2);
    await hold(U.hr, c);
    const step = (await pendingStep(r.id))!;
    await refused(emp, () => call(step.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [step.id]), NAMES_HR_APPROVE);
    await refused(emp, () => call(step.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [step.id]), /it needs 2 day\(s\) of Recovery Leave and only 0 day\(s\) can be used now\. 2 more day\(s\)/);
    expect(await status(r.id)).toMatch(/submitted|pending_approval/);
    expect(await charges(r.id)).toEqual([]);
    // the ledger itself is the last wall: with nobody signed in (an automated decision) the charge of this waiting request is refused too
    await refused(emp, () => admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${emp}', '2027-03-01', 'redeemed', -2, 'leave_request', '${r.id}', '${U.mgr}')`), NAMES_HR_APPROVE);
    await release(U.hr, c);
    const results = await Promise.allSettled([
      call(step.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [step.id]),
      call(step.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [step.id]),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await status(r.id)).toBe("approved");
    expect(await charges(r.id)).toEqual([-2]);
    expect(await spendable(emp)).toBe(0);
    expect((await admin(`select count(*)::int as n from approvals where entity_id = '${r.id}' and decision = 'approved'`))[0]!.n).toBe(1);
  });

  it("a credit with no date is not used by a booking; it never expires and is never given a date; a hold on it is refused because it is already kept apart", async () => {
    const emp = await employee("nodate");
    const undated = await credit(emp, 2, "2026-01-01", null, "unclassified_confirmation");
    expect(await summary(UID.nodate!, null)).toEqual({ usable: 0, on_hold: 0, undated: 2, waiting_for_hr: 2, spendable: 2 });
    await refused(emp, () => submit(UID.nodate!, "2027-03-01", "2027-03-01", 1), /you can use 0 day\(s\) now\. 2 more day\(s\) are waiting for HR to review \(on hold, or with no date recorded\)/);
    await refused(emp, () => hold(U.hr, undated), /no date recorded, so it is already kept out of use until HR records its verified dates/);
    expect((await admin(`select lapsed_unswept::float8 as l from comp_day_replay('${emp}', '2199-01-01')`))[0]!.l).toBe(0); // nothing for an expiry run to find, ever
    expect((await admin(`select expiry_date from comp_day_ledger where id = '${undated}'`))[0]!.expiry_date).toBeNull();
    // HR's documented resolution for an undated credit is the existing classification (its verified dates): the days then become usable
    const pv = (await read(U.hr, `select hr_preview_recovery_classification($1, $2, $3::jsonb) as v`, [emp, undated, JSON.stringify([{ days: 2, earned_date: "2026-12-01", expiry_date: "2098-06-01", note: "Fictional register p4" }])]))[0]!.v as Row;
    const sent = (pv.pieces as Row[]).map((p) => ({ days: p.days, earned_date: p.earned_date, expiry_date: p.expiry_date, note: p.note, reviewed: { days: p.days, earned_date: p.earned_date, expiry_date: p.expiry_date, lapsed: p.lapsed } }));
    await call(U.hr, `select hr_classify_recovery_credit($1, $2, $3::jsonb, 'Fictional: found in the paper register', $4, $5) as v`, [emp, undated, JSON.stringify(sent), pv.evidence_token, id()]);
    expect(await summary(UID.nodate!, null)).toEqual({ usable: 2, on_hold: 0, undated: 0, waiting_for_hr: 0, spendable: 2 });
    const r = await submit(UID.nodate!, "2027-03-01", "2027-03-01", 1);
    await approve(r.id);
    expect(await charges(r.id)).toEqual([-1]);
  });

  it("not expired while on hold: no expiry run can find or post against the held days; a release after the date has passed says so, removes nothing, and HR can still record a documented extension", async () => {
    const emp = await employee("expiry");
    const c = await credit(emp, 1.5, "2026-01-10", "2026-07-09"); // its date has passed: the dispute is whether it should have
    expect((await admin(`select lapsed_unswept::float8 as l from comp_day_replay('${emp}')`))[0]!.l).toBe(1.5); // before the hold an expiry run would take it
    const h = await hold(U.hr, c, "Fictional: leave was refused twice before the date");
    expect((await admin(`select lapsed_unswept::float8 as l from comp_day_replay('${emp}')`))[0]!.l).toBe(0);
    await refused(emp, () => admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by, idempotency_key) values ('${emp}', current_date, 'expired', -1.5, 'comp_day_expiry_sweep', '${c}', '00000000-0000-0000-0000-000000000000', 'expiry:${c}')`), /on hold for HR review and cannot be expired/);
    expect((await lots(UID.expiry!, null))[0]).toMatchObject({ credit_id: c, days: 1.5, expiry: "2026-07-09", state: "on_hold" });
    const out = await release(U.hr, c, "Fictional: reviewed; the original date stands for now");
    expect(out).toMatchObject({ days_returned: 1.5, final_usable_date: "2026-07-08", final_usable_date_passed: true });
    expect((await lots(UID.expiry!, null))[0]).toMatchObject({ credit_id: out.returned_credit_id, days: 1.5, expiry: "2026-07-09", state: "lapsed" }); // still there, with its ORIGINAL date
    expect(await spendable(emp)).toBe(0);
    expect((await admin(`select count(*)::int as n from comp_day_ledger where employee_id = '${emp}' and entry_type = 'expired'`))[0]!.n).toBe(0); // nothing was expired by the release
    // the separate, documented extension (unchanged) makes it usable
    const x = (await call(U.hr, `select hr_extend_recovery_credit($1, '2099-03-31', 'Fictional: leave was refused twice for operational reasons', $2) as v`, [out.returned_credit_id, id()])).v as Row;
    expect(x).toMatchObject({ original_expiry_date: "2026-07-09", new_expiry_date: "2099-03-31", days_extended: 1.5 });
    expect(await summary(UID.expiry!, null)).toEqual({ usable: 1.5, on_hold: 0, undated: 0, waiting_for_hr: 0, spendable: 1.5 });
    expect(h.hold_id).toBeTruthy();
  });

  it("extending a credit that is on hold is HR's resolution in one action: the hold ends and the days come back once with the new date; a retry posts nothing more", async () => {
    const emp = await employee("holdext");
    const c = await credit(emp, 1, "2026-01-10", "2026-07-09");
    const h = await hold(U.hr, c);
    const key = id();
    await refused(emp, () => call(U.hr, `select hr_extend_recovery_credit($1, '2026-07-09', 'Fictional', $2) as v`, [c, id()]), /must be after the current one \(2026-07-09\) and after today/);
    const x = (await call(U.hr2, `select hr_extend_recovery_credit($1, '2099-03-31', 'Fictional: the dispute was upheld, see note 12', $2) as v`, [c, key])).v as Row;
    expect(x).toMatchObject({ credit_id: c, days_extended: 1, original_expiry_date: "2026-07-09", new_expiry_date: "2099-03-31", final_usable_date: "2099-03-30", replayed: false, hold_released: true });
    expect(((await call(U.hr2, `select hr_extend_recovery_credit($1, '2099-03-31', 'Fictional: the dispute was upheld, see note 12', $2) as v`, [c, key])).v as Row).replayed).toBe(true);
    expect((await admin(`select status, released_by, returned_credit_id, days_returned::float8 as d from recovery_credit_holds where id = '${h.hold_id}'`))[0]).toEqual({ status: "released", released_by: U.hr2, returned_credit_id: x.new_credit_id, d: 1 });
    expect((await admin(`select count(*)::int as n from comp_day_ledger where employee_id = '${emp}' and entry_type = 'earned'`))[0]!.n).toBe(2); // the original and ONE returned credit
    expect(await summary(UID.holdext!, null)).toEqual({ usable: 1, on_hold: 0, undated: 0, waiting_for_hr: 0, spendable: 1 });
    expect((await lots(UID.holdext!, null))[0]).toMatchObject({ credit_id: x.new_credit_id, days: 1, expiry: "2099-03-31", state: "usable" });
  });

  it("days refunded to a credit that is on hold join the hold in the same transaction, and the release returns them once", async () => {
    const emp = await employee("refund");
    const c = await credit(emp, 2, "2026-12-01", "2098-01-01");
    const r = await submit(UID.refund!, "2027-03-01", "2027-03-01", 1);
    await approve(r.id); // one of the two days is used before the dispute
    const h = await hold(U.hr, c);
    expect(h.days_on_hold).toBe(1);
    // the booking is cancelled during the hold: its day goes back to the credit it came from, which is on hold (posted here as the owner so the test does not depend on the cancellation route)
    const charge = (await admin(`select id from comp_day_ledger where reference_id = '${r.id}' and entry_type = 'redeemed'`))[0]!.id as string;
    await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, reversal_of_id, created_by) values ('${emp}', '2027-03-01', 'reversal', 1, 'leave_request', '${r.id}', '${charge}', '${U.mgr}')`);
    expect((await admin(`select days_on_hold::float8 as d from recovery_credit_holds where id = '${h.hold_id}'`))[0]!.d).toBe(2);
    expect(await summary(UID.refund!, null)).toEqual({ usable: 0, on_hold: 2, undated: 0, waiting_for_hr: 2, spendable: 0 });
    expect(await lots(UID.refund!, null)).toHaveLength(1);
    expect((await release(U.hr, c)).days_returned).toBe(2);
    expect(await summary(UID.refund!, null)).toEqual({ usable: 2, on_hold: 0, undated: 0, waiting_for_hr: 0, spendable: 2 });
    expect((await admin(`select sum(days)::float8 as s from comp_day_ledger where employee_id = '${emp}'`))[0]!.s).toBe(2); // the days exist once
    expect((await admin(`select review_needed from comp_day_replay('${emp}')`))[0]!.review_needed).toBe(0);
  });

  it("termination forfeiture (row 93): the held days are outside the balance, so they are not forfeited twice and are not handed back after the employment ended", async () => {
    const emp = await employee("leaver");
    await credit(emp, 1, "2026-12-02", "2099-01-01");
    const disputed = await credit(emp, 2, "2026-12-01", "2098-01-01");
    const h = await hold(U.hr, disputed);
    const forfeited = (await admin(`select _hr_forfeit_recovery('${emp}', '${U.hr}', current_date)::float8 as v`))[0]!.v;
    expect(forfeited).toBe(1); // the usable day only
    expect((await admin(`select sum(days)::float8 as s from comp_day_ledger where employee_id = '${emp}'`))[0]!.s).toBe(0);
    await refused(emp, () => call(U.hr, `select hr_extend_recovery_credit($1, '2099-03-31', 'Fictional', $2) as v`, [disputed, id()]), /employment ended while this credit was on hold, so there is nothing to extend/);
    const out = await release(U.hr, disputed, "Fictional: closed with the leaver file");
    expect(out).toMatchObject({ status: "released", days_returned: 0, returned_credit_id: null, not_returned_reason: "The employment ended while this credit was on hold, so its days were not returned." });
    expect((await admin(`select sum(days)::float8 as s from comp_day_ledger where employee_id = '${emp}'`))[0]!.s).toBe(0); // nothing came back, nothing was taken twice
    expect(await spendable(emp)).toBe(0);
    expect((await admin(`select status, not_returned_reason from recovery_credit_holds where id = '${h.hold_id}'`))[0]).toMatchObject({ status: "released" });
    expect((await admin(`select _hr_forfeit_recovery('${emp}', '${U.hr}', current_date)::float8 as v`))[0]!.v).toBe(0); // and a second forfeiture posts nothing
  });

  it("the Recovery limit exception and the hold do not count twice: an approved exception does not make held days usable, and after the release the request is charged once", async () => {
    const emp = await employee("exception");
    const c = await credit(emp, 4, "2026-12-01", "2098-01-01");
    const r = await call(UID.exception!, `select submit_leave_request_with_recovery_exception('recovery', '2027-03-01', '2027-03-04', false, false, 4, 'Fixture', 'Fictional: four build days in a row abroad') as id`);
    await call(U.hr, `select hr_decide_recovery_limit_exception($1, 'approved', 'Fictional: agreed with operations')`, [r.id]);
    await hold(U.hr, c);
    const step = (await pendingStep(r.id))!;
    await refused(emp, () => call(step.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [step.id]), /it needs 4 day\(s\) of Recovery Leave and only 0 day\(s\) can be used now\. 4 more day\(s\) are waiting for HR/);
    expect((await admin(`select status from recovery_limit_exceptions where leave_request_id = '${r.id}'`))[0]!.status).toBe("approved"); // the exception stands
    await release(U.hr, c);
    await approve(r.id);
    expect(await status(r.id)).toBe("approved");
    expect(await charges(r.id)).toEqual([-4]);
    expect(await spendable(emp)).toBe(0);
    expect((await admin(`select count(*)::int as n from recovery_limit_exceptions where leave_request_id = '${r.id}'`))[0]!.n).toBe(1);
  });

  it("who may: an HR Admin cannot hold or release their own credit; two releases at the same instant return the days once", async () => {
    const own = await credit(E.hr2, 1, "2026-12-01", "2098-01-01");
    await refused(E.hr2, () => hold(U.hr2, own), /cannot change your own Recovery credit/);
    await hold(U.hr, own);
    await refused(E.hr2, () => release(U.hr2, own), /cannot change your own Recovery credit/);
    expect(await read(U.hr2, `select employee_id from hr_recovery_credits_waiting() where employee_id = '${E.hr2}'`)).toEqual([]); // never their own record
    expect((await read(U.hr, `select employee_id from hr_recovery_credits_waiting() where employee_id = '${E.hr2}'`))).toHaveLength(1);
    const hid = (await admin(`select id from recovery_credit_holds where credit_id = '${own}' and status = 'active'`))[0]!.id as string;
    const both = await Promise.allSettled([
      call(U.hr, `select hr_release_recovery_credit_hold($1, 'Fictional: reviewed') as v`, [hid]),
      call(U.hr, `select hr_release_recovery_credit_hold($1, 'Fictional: reviewed') as v`, [hid]),
    ]);
    expect(both.every((x) => x.status === "fulfilled")).toBe(true);
    expect((await admin(`select count(*)::int as n from comp_day_ledger where reference_type = 'recovery_credit_hold' and reference_id = '${hid}' and entry_type = 'earned'`))[0]!.n).toBe(1);
    expect(await spendable(E.hr2)).toBe(1);
  });

  it("a person with nothing waiting for HR is untouched: the request goes to the approver and the existing balance refusal still applies at approval", async () => {
    const emp = await employee("plain");
    await credit(emp, 1, "2026-12-01", "2098-01-01");
    const r = await submit(UID.plain!, "2027-03-01", "2027-03-02", 2); // more than the balance: sent as before
    const step = (await pendingStep(r.id))!;
    await refused(emp, () => call(step.approver_id, `select decide_leave_approval($1, 'approved', 'Fixture')`, [step.id]), /Insufficient balance to approve this recovery: 2\.00 day\(s\) requested, only 1\.00 day\(s\) available/);
  });

  it("forward recovery: with the rule switched off by the owner an undated credit can be booked as before; switched on again it is refused again; nobody signed in can read or change the switch", async () => {
    const emp = await employee("switch");
    await credit(emp, 2, "2026-01-01", null, "unclassified_confirmation");
    await refused(emp, () => submit(UID.switch!, "2027-03-01", "2027-03-01", 1), NAMES_HR_SUBMIT);
    // a signed-in person, HR included, can neither read nor change the switch
    expect(await read(U.hr, `select key from hr_integrity_switches`).catch(() => [])).toEqual([]);
    await call(U.hr, `update hr_integrity_switches set enabled = false where key = 'recovery_review_blocks_use' returning key`).catch(() => undefined);
    expect((await admin(`select enabled from hr_integrity_switches where key = 'recovery_review_blocks_use'`))[0]!.enabled).toBe(true);
    await admin(`update hr_integrity_switches set enabled = false where key = 'recovery_review_blocks_use'`);
    try {
      const r = await submit(UID.switch!, "2027-03-01", "2027-03-01", 1);
      await approve(r.id);
      expect(await charges(r.id)).toEqual([-1]);
    } finally {
      await admin(`update hr_integrity_switches set enabled = true where key = 'recovery_review_blocks_use'`);
    }
    await refused(emp, () => submit(UID.switch!, "2027-03-08", "2027-03-08", 1), NAMES_HR_SUBMIT);
  });

  // Added at integration (Q07, Q17). Before: leave_balance_position (part A) gave comp_day_spendable as "available" for Recovery Leave, so the
  // form showed 4.5 for the person below while the refusal said 1 could be used. Now the form's figure is the usable one.
  it("the form's 'available' figure for Recovery Leave is the usable one: days on hold or with no date are left out, and come back when HR releases them; with the owner's switch off it is as before", async () => {
    const emp = await employee("formfig");
    await credit(emp, 1, "2026-12-01", "2098-06-01");
    const held = await credit(emp, 2, "2026-11-01", "2098-03-01");
    await credit(emp, 1.5, "2026-01-01", null, "unclassified_confirmation");
    const position = async (days = 1) => {
      const v = (await read(UID.formfig!, `select leave_request_preview('recovery', '2027-03-01', $1::date, false, false) as v`, [days === 1 ? "2027-03-01" : "2027-03-02"]))[0]!.v as Row;
      return { kind: v.position.kind as string, available: Number(v.position.available), projected: Number(v.position.projected), shortfall: Number(v.position.shortfall) };
    };
    // before any hold: the dated credits can be used (3), the undated 1.5 cannot
    expect(await summary(UID.formfig!, null)).toMatchObject({ usable: 3, undated: 1.5, spendable: 4.5 });
    expect(await position()).toEqual({ kind: "recovery", available: 3, projected: 2, shortfall: 0 });
    await hold(U.hr, held);
    const s = await summary(UID.formfig!, null);
    expect(s).toMatchObject({ usable: 1, on_hold: 2, undated: 1.5, waiting_for_hr: 3.5 });
    expect((await position()).available).toBe(s.usable);                       // the same figure the refusal quotes
    expect(await position(2)).toEqual({ kind: "recovery", available: 1, projected: -1, shortfall: 1 }); // and a 2-day request shows the shortfall the database will refuse
    await refused(emp, () => submit(UID.formfig!, "2027-03-01", "2027-03-02", 2), /you can use 1 day\(s\) now/);
    // the approver's view reads the same function
    const one = await submit(UID.formfig!, "2027-03-01", "2027-03-01", 1);
    const step = await pendingStep(one.id);
    const impact = (await read(step!.approver_id, `select leave_request_impact($1) as v`, [one.id]))[0]!.v as Row;
    expect(Number(impact.position.available)).toBe(1);
    // the owner's switch off: the figure is the earlier one (everything not yet used), as the booking rule is
    await admin(`update hr_integrity_switches set enabled = false where key = 'recovery_review_blocks_use'`);
    try {
      expect((await position()).available).toBe(await spendable(emp));
    } finally {
      await admin(`update hr_integrity_switches set enabled = true where key = 'recovery_review_blocks_use'`);
    }
    await release(U.hr, held);
    expect((await position()).available).toBe(3);
  });

  it("installation: the new functions are closed to people who are not signed in, the internal ones to everyone, and installing again changes nothing", async () => {
    const rows = await admin(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
      where ns.nspname = 'public' and p.proname in ('recovery_credit_position', 'recovery_waiting_message', 'recovery_credit_summary', 'recovery_usable_guard', 'recovery_hold_absorb_refund', 'hr_recovery_credits_waiting') order by p.proname`);
    expect(rows).toEqual([
      { proname: "hr_recovery_credits_waiting", anon: false, auth: true },
      { proname: "recovery_credit_position", anon: false, auth: false },
      { proname: "recovery_credit_summary", anon: false, auth: true },
      { proname: "recovery_hold_absorb_refund", anon: false, auth: false },
      { proname: "recovery_usable_guard", anon: false, auth: false },
      { proname: "recovery_waiting_message", anon: false, auth: false },
    ]);
    await expect(read(null, `select recovery_credit_summary(null)`)).rejects.toThrow(/permission denied|Sign in/);
    const snapshot = async () => JSON.stringify((await admin(`select
      (select json_agg(json_build_array(key, enabled) order by key) from hr_integrity_switches) as switches,
      (select count(*) from comp_day_ledger) as ledger, (select json_agg(json_build_array(id, status, days_on_hold, returned_credit_id) order by id) from recovery_credit_holds) as holds,
      (select json_agg(json_build_array(tgname, tgrelid::regclass::text, tgenabled) order by tgname) from pg_trigger where tgname in ('leave_requests_recovery_usable_before', 'approvals_recovery_usable_guard', 'comp_day_ledger_hold_absorb_refund', 'comp_day_ledger_integrity_guard')) as triggers`))[0]);
    const before = await snapshot();
    expect(JSON.parse(before).triggers).toHaveLength(4);
    await db.applyMigration("20270126000600_hr_leave_ledger_integrity.sql");
    expect(await snapshot()).toBe(before);
    expect((await admin(`select job_key, enabled from automation_job_settings order by job_key`))).toEqual([{ job_key: "comp_day_expiry", enabled: false }, { job_key: "leave_accrual", enabled: false }]);
  });

  it("the owner's verify file passes on the data these tests left behind (active, released and extended holds, a forfeiture, refunds), and its hold rows catch a broken hold", async () => {
    const sql = readFileSync(path.resolve(__dirname, "../../../supabase/manual-sql/hrb1_r94b_20_verify_readonly.sql"), "utf8");
    const run = async () => { const r = (await db.seed(sql)) as unknown; return ((Array.isArray(r) ? r[r.length - 1] : r) as { rows: { row_no: number; result: string; detail: string }[] }).rows; };
    const rows = await run();
    expect(rows).toHaveLength(18);
    expect(rows.filter((r) => r.result !== "PASS")).toEqual([]);
    expect(Number((await db.seed("select count(*)::int as n from recovery_credit_holds")).rows[0].n)).toBeGreaterThan(5);
    // a hold whose recorded days do not match its ledger entry is reported, not passed (changed and put back by the test's own superuser connection)
    const h = (await db.seed("select id, days_on_hold::float8 as d from recovery_credit_holds where status = 'active' limit 1")).rows[0];
    expect(h).toBeTruthy();
    await db.seed(`update recovery_credit_holds set days_on_hold = days_on_hold + 1 where id = '${h.id}'`);
    expect((await run()).filter((r) => r.result !== "PASS").map((r) => r.row_no)).toEqual([15]);
    await db.seed(`update recovery_credit_holds set days_on_hold = ${h.d} where id = '${h.id}'`);
    expect((await run()).filter((r) => r.result !== "PASS")).toEqual([]);
  });
});
