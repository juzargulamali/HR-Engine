import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Row 111 against history: rehire, returns, exits, corrections, overnight and seasonal time, and the summary against its detail. Fixed dates, fictional people.
type Json = Record<string, any>;

describe("row 111: statements reconcile with history", () => {
  const db = new RlsTestDatabase();
  const co = randomUUID();
  const pl = randomUUID();
  const U = { hr: randomUUID(), founder: randomUUID() };
  const E = { back: randomUUID(), zero: randomUUID(), half: randomUUID(), leave: randomUUID(), conv: randomUUID(), night: randomUUID(), waw: randomUUID() };
  const P = { back: randomUUID(), zero: randomUUID(), half: randomUUID() };
  const admin = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const fixture = (sql: string) => db.seed(`set session_replication_role = replica; ${sql}; set session_replication_role = origin;`);
  const rpc = async (user: string, expr: string, params: unknown[] = []) => ((await db.asUserCommit(user, (q) => q(`select ${expr} as v`, params))).rows[0] as Json).v as Json;
  const report = async (key: string, from: string, to: string, filters: Json = {}) => (await rpc(U.founder, `rpt_report($1,$2,$3,$4::jsonb,'screen',200,0)`, [key, from, to, JSON.stringify(filters)])) as Json;
  const rows = async (key: string, e: string, from: string, to: string) => (await report(key, from, to, { employee: e })).rows as Json[];
  const annual = async (e: string, from: string, to: string) => (await rows("leave", e, from, to)).filter((r) => r.leave_type === "annual")
    .map((r) => ({ period: r.period, opening: Number(r.opening), accrued: Number(r.accrued), adjusted: Number(r.adjusted), set_aside: Number(r.set_aside), closing: Number(r.closing) }))
    .sort((a, b) => String(a.period).localeCompare(String(b.period)));

  beforeAll(async () => {
    await db.setup();
    // Round A decision 3 (row 114): a change that takes time away from an existing entry is now held for the employee's review. This suite proves the
    // earlier rules that apply once a change is made, so that hold is switched off here; the hold itself is proved in hr_attendance_hold.rls.test.ts.
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('correction_employee_review', false, 'test: earlier rule') on conflict (key) do update set enabled = false`);
    const person = (id: string, n: string, company: string, country: string, hired: string) => `('${id}', '${n}1', '${company}', '${country}', '${n}', 'Person', '${hired}')`;
    await db.seed(`
      insert into auth.users (id, email) values ('${U.hr}', 'hr@example.test'), ('${U.founder}', 'founder@example.test');
      update profiles set is_active = true, account_status = 'active' where id in ('${U.hr}', '${U.founder}');
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('PL', 'Poland', 'PLN') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional History Co', 'AE', 'AED'), ('${pl}', 'Fictional Warsaw Co', 'PL', 'PLN');
      insert into user_roles (user_id, role) values ('${U.hr}', 'hr_admin'), ('${U.founder}', 'ceo');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ${person(E.back, "Back", co, "AE", "2025-01-01")}, ${person(E.zero, "Zero", co, "AE", "2025-01-01")}, ${person(E.half, "Half", co, "AE", "2025-01-01")},
        ${person(E.leave, "Lee", co, "AE", "2025-01-01")}, ${person(E.conv, "Cory", co, "AE", "2026-01-05")}, ${person(E.night, "Nia", co, "AE", "2025-01-01")}, ${person(E.waw, "Wera", pl, "PL", "2025-01-01")};
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('AE', 'leave_rules', 93, '2020-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}', '${U.hr}');`);
    // rehired on 1 June 2026 after leaving on 31 March; four old days (and two Recovery days) recorded before, the new ones after
    const rehired = (e: string, p: string, newDays: number) => `
      update employees set hire_date = '2026-06-01' where id = '${e}';
      insert into employment_periods (id, employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, rehired_at, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status)
        values ('${p}', '${e}', '${co}', 1, '2025-01-01', '2026-03-31', '2026-06-01', 'Fictional return', '${U.hr}', '2026-06-01 08:00+00', 4, 2, 'payment_not_tracked');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by, created_at) values
        ('${e}', 'annual', '2026-01-10', 'accrual', 4, '${U.hr}', '2026-01-10 08:00+00'), ('${e}', 'annual', '2026-06-15', 'accrual', ${newDays}, '${U.hr}', '2026-06-15 08:00+00');`;
    await fixture(`${rehired(E.back, P.back, 6)} ${rehired(E.zero, P.zero, 6)} ${rehired(E.half, P.half, 6)}
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at) values
        ('${E.back}', '2026-02-01', 'earned', 2, 'manual', '2030-01-01', '${U.hr}', '2026-02-01 08:00+00'), ('${E.back}', '2026-07-01', 'earned', 1, 'manual', '2030-01-01', '${U.hr}', '2026-07-01 08:00+00')`);
    // for the other two a later correction had already taken old days out of the figure: all four for one, three and a half for the other
    const corrected = (e: string, days: number) => `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by, created_at)
      values ('${e}', 'annual', '2026-06-20', 'adjustment', ${days}, 'balance_confirmation', '${U.hr}', '2026-06-20 08:00+00')`;
    await fixture(`${corrected(E.zero, -4)}; ${corrected(E.half, -3.5)}`);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("after a rehire the new period opens at zero and keeps its own days; the old period keeps its history and its set-aside, once", async () => {
    await rpc(U.hr, `lc_state_old_balance($1,'Keep the earlier days with the earlier period',null,null)`, [P.back]);
    expect(await annual(E.back, "2026-01-01", "2026-12-31")).toEqual([
      { period: "Period 1", opening: 0, accrued: 4, adjusted: 0, set_aside: -4, closing: 0 },
      { period: "Period 2", opening: 0, accrued: 6, adjusted: 0, set_aside: 0, closing: 6 }]);
    expect(await annual(E.back, "2026-06-01", "2026-06-30")).toEqual([{ period: "Period 2", opening: 0, accrued: 6, adjusted: 0, set_aside: 0, closing: 6 }]);
    // a month before the exit shows the old period as it stood then
    expect(await annual(E.back, "2026-02-01", "2026-02-28")).toEqual([{ period: "Period 1", opening: 4, accrued: 0, adjusted: 0, set_aside: 0, closing: 4 }]);
    const all = await annual(E.back, "2026-01-01", "2026-12-31");
    expect(all.reduce((n, r) => n + r.closing, 0)).toBe(Number((await admin(`select sum(amount_days) as v from leave_ledger where employee_id = '${E.back}'`))[0]!.v));
    const rec = async (from: string, to: string) => (await rows("recovery", E.back, from, to)).map((r) => [r.period, String(r.entry).toLowerCase(), Number(r.days)]).sort();
    expect(await rec("2026-07-01", "2026-07-31")).toEqual([["Period 2", "earned", 1]]);
    expect(await rec("2026-01-01", "2026-12-31")).toEqual([["Period 1", "earned", 2], ["Period 1", "reversal", -2], ["Period 2", "earned", 1]]);
  });

  it("HR's figure of 0, and of half a day: the new period shows its own six days whole, the old one ends at nothing", async () => {
    await rpc(U.hr, `lc_state_old_balance($1,'Nothing of the earlier period is still counted',0,null)`, [P.zero]);
    await rpc(U.hr, `lc_state_old_balance($1,'Half a day of the earlier period is still counted',0.5,null)`, [P.half]);
    for (const [e, moved, aside] of [[E.zero, 4, 0], [E.half, 3.5, 0.5]] as const) {
      expect(await annual(e, "2026-01-01", "2026-12-31")).toEqual([
        { period: "Period 1", opening: 0, accrued: 4, adjusted: -moved, set_aside: -aside || 0, closing: 0 },
        { period: "Period 2", opening: 0, accrued: 6, adjusted: 0, set_aside: 0, closing: 6 }]);
      expect(await annual(e, "2026-06-01", "2026-06-30")).toEqual([{ period: "Period 2", opening: 0, accrued: 6, adjusted: 0, set_aside: 0, closing: 6 }]);
      expect(Number((await admin(`select sum(amount_days) as v from leave_ledger where employee_id = '${e}'`))[0]!.v)).toBe(6);
    }
  });

  it("uses the dates a booking still counts: half-day early return, exit cut-off, pending and refused returns, cancellation; only verified returns are counted", async () => {
    const booking = async (from: string, to: string, days: number, status = "approved") => {
      const id = randomUUID();
      await fixture(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, reason) values ('${id}', '${E.leave}', 'annual', '${from}', '${to}', ${days}, '${status}', 'Fictional')`);
      return id;
    };
    const ret = (request: string, status: string, firstDay: string) => fixture(`insert into leave_change_requests (leave_request_id, employee_id, company_id, kind, status, original_start_date, original_end_date, original_half_day_start, original_half_day_end, original_days, charged_before, return_first_day, requested_by, reason, unused_days, days_returned, remaining_charge, closed_at)
      select id, employee_id, '${co}', 'return_unused', '${status}', start_date, end_date, false, false, total_days, total_days, '${firstDay}', '${U.hr}', 'Fictional return', 1, ${status === "applied" ? 1 : "null"}, ${status === "applied" ? 1 : "null"}, ${status === "waiting_hr" ? "null" : "now()"} from leave_requests where id = '${request}'`);
    const early = await booking("2026-05-28", "2026-06-05", 9);
    await fixture(`update leave_requests set returned_last_day = '2026-06-02', returned_half = true, employment_ended_on = '2026-06-02' where id = '${early}'`);
    await ret(early, "applied", "2026-06-02");
    const cut = await booking("2026-07-06", "2026-07-10", 5);
    await fixture(`update leave_requests set employment_ended_on = '2026-07-07' where id = '${cut}'`);
    const waiting = await booking("2026-08-03", "2026-08-05", 3);
    await ret(waiting, "waiting_hr", "2026-08-04");
    const refused = await booking("2026-08-10", "2026-08-12", 3);
    await ret(refused, "rejected", "2026-08-11");
    await booking("2026-09-01", "2026-09-02", 2, "cancelled");
    const days = async (from: string, to: string) => (await rows("attendance", E.leave, from, to)).map((r) => `${String(r.date).slice(5)} ${r.leave}`).sort();
    expect(await days("2026-05-01", "2026-09-30")).toEqual(["05-28 Leave", "05-29 Leave", "05-30 Leave", "05-31 Leave", "06-01 Leave", "06-02 ½ day leave", "07-06 Leave", "07-07 Leave",
      "08-03 Leave", "08-04 Leave", "08-05 Leave", "08-10 Leave", "08-11 Leave", "08-12 Leave"]);
    const leave = (await rows("leave", E.leave, "2026-01-01", "2026-12-31")).find((r) => r.leave_type === "annual")!;
    expect(Number(leave.early_returns)).toBe(1);
    const summary = async (from: string, to: string) => ((await report("summary", from, to, { employee: E.leave })).rows as Json[]).filter((r) => r.section === "Leave").map((r) => [r.measure, r.value === null ? null : Number(r.value)]).sort();
    expect(await summary("2026-05-01", "2026-05-31")).toEqual([["Approved bookings whose days in the period are not known", 0], ["Approved leave days falling in the period", 4]]);
    expect(await summary("2026-06-01", "2026-06-30")).toEqual([["Approved bookings whose days in the period are not known", 0], ["Approved leave days falling in the period", 1.5]]);
    expect(await summary("2026-07-01", "2026-07-31")).toEqual([["Approved bookings whose days in the period are not known", 0], ["Approved leave days falling in the period", 2]]);
  });

  it("history: headcount and movements across a service gap, one event per start, an old completed internship does not rename a later exit, the type held then", async () => {
    const measure = async (e: string, from: string, to: string) => Object.fromEntries(((await report("summary", from, to, { employee: e })).rows as Json[]).filter((r) => r.section === "People").map((r) => [r.measure, Number(r.value)]));
    expect((await measure(E.back, "2026-02-01", "2026-02-28"))["Headcount at the end of the period"]).toBe(1);
    expect((await measure(E.back, "2026-05-01", "2026-05-31"))["Headcount at the end of the period"]).toBe(0);
    expect(await measure(E.back, "2026-07-01", "2026-07-31")).toMatchObject({ "Headcount at the end of the period": 1, "Joined or rehired in the period": 0 });
    expect((await measure(E.back, "2026-06-01", "2026-06-30"))["Joined or rehired in the period"]).toBe(1);
    expect((await rows("movements", E.back, "2025-01-01", "2026-12-31")).map((r) => [r.date, r.movement])).toEqual([["2025-01-01", "Joined"], ["2026-06-01", "Rehired"]]);
    await fixture(`insert into internship_terms (employee_id, company_id, version_no, start_date, end_date, paid, schedule, time_zone, access_cutoff_at, status, closed_on, created_by)
        values ('${E.conv}', '${co}', 1, '2026-01-05', '2026-03-31', true, 'full_time', 'Asia/Dubai', '2026-04-01', 'converted', '2026-04-01', '${U.hr}');
      update employees set employment_type = 'full_time', employment_start_date = '2026-04-01', employment_status = 'terminated', termination_date = '2026-09-30' where id = '${E.conv}';
      insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, status, scheduled_by, effect_applied_at) values ('${E.conv}', '${co}', '2026-09-30', '2026-10-01', 'Asia/Dubai', 'Fictional', 'effective', '${U.hr}', '2026-10-01')`);
    const moves = (await rows("movements", E.conv, "2026-01-01", "2026-12-31")).map((r) => [r.date, r.movement]);
    expect(moves).toEqual([["2026-01-05", "Joined"], ["2026-04-01", "Converted from intern"], ["2026-09-30", "Employment ended"]]);
    const ofType = async (type: string, to: string) => ((await report("movements", "2026-01-01", to, { employee: E.conv, type })).rows as Json[]).length;
    expect([await ofType("intern", "2026-03-31"), await ofType("full_time", "2026-03-31"), await ofType("full_time", "2026-12-31")]).toEqual([1, 0, 3]);
  });

  it("attendance: a register correction is counted once and shows the corrected figures; overnight and the Warsaw clock change; a missing calendar is not a zero", async () => {
    const save = (hours: number, mode: string, reason?: string) => db.asUserCommit(U.hr, (q) => q(`select * from record_attendance_register('2026-06-09', $1::jsonb)`,
      [JSON.stringify([{ employee_id: E.night, status: "present", work_mode: mode, hours_worked: hours, ...(reason ? { reason } : {}) }])]));
    await save(8, "office");
    await save(6, "work_from_home", "Fictional correction");
    const day = (await rows("attendance", E.night, "2026-06-09", "2026-06-09"))[0]!;
    expect([Number(day.hours), day.mode, Number(day.corrections)]).toEqual([6, "work from home", 1]);
    expect(JSON.stringify(day)).not.toContain("Fictional correction");
    const session = async (e: string, from: string, to: string | null, date: string) => {
      const id = randomUUID();
      await fixture(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${id}', '${e}', '${from}', ${to ? `'${to}'` : "null"}, '${to ? "closed" : "open"}');
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${id}', '${e}', 'office', '${from}', ${to ? `'${to}'` : "null"})`);
      await admin(`select sync_attendance_presence_for_day('${e}', '${date}')`);
    };
    await session(E.night, "2026-06-10 18:00+00", "2026-06-11 02:00+00", "2026-06-10");
    const night = (await rows("attendance", E.night, "2026-06-10", "2026-06-11"));
    expect(night.map((r) => [r.date, r.clock_in, r.clock_out, Number(r.hours)])).toEqual([["2026-06-10", "22:00", "06:00 (next day)", 8]]);
    // Warsaw leaves summer time on 25 October 2026: 22:00 to 04:00 is seven hours
    await session(E.waw, "2026-10-24 20:00+00", "2026-10-25 03:00+00", "2026-10-24");
    const waw = (await rows("attendance", E.waw, "2026-10-24", "2026-10-25"))[0]!;
    expect([waw.clock_in, waw.clock_out, Number(waw.hours), waw.holiday]).toEqual(["22:00", "04:00 (next day)", 7, null]);
    expect((await admin(`select _ic_cutoff('PL', '2026-03-28') = '2026-03-28 23:00+00' as a, _ic_cutoff('PL', '2026-03-29') = '2026-03-29 22:00+00' as b, _ic_cutoff('PL', '2026-10-25') = '2026-10-25 23:00+00' as c`))[0]).toEqual({ a: true, b: true, c: true });
    // no leave rules are recorded for Poland here: a booking cut by the period is unknown, not zero
    await fixture(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, reason) values ('${E.waw}', 'annual', '2026-11-27', '2026-12-02', 4, 'approved', 'Fictional')`);
    const leave = ((await report("summary", "2026-11-01", "2026-11-30", { employee: E.waw })).rows as Json[]).filter((r) => r.section === "Leave").map((r) => [r.measure, r.value === null ? null : Number(r.value)]).sort();
    expect(leave).toEqual([["Approved bookings whose days in the period are not known", 1], ["Approved leave days falling in the period", null]]);
    // the summary's exceptions are the statement's own: one open session and one conflict
    await session(E.night, "2026-06-12 05:00+00", null, "2026-06-12");
    await fixture(`update attendance_records set presence_conflict = 'Fictional conflict' where employee_id = '${E.night}' and work_date = '2026-06-09'`);
    const marked = (await rows("attendance", E.night, "2026-06-01", "2026-06-30")).filter((r) => r.exceptions).map((r) => r.date);
    const counted = ((await report("summary", "2026-06-01", "2026-06-30", { employee: E.night })).rows as Json[]).find((r) => r.section === "Attendance")!;
    expect([marked, Number(counted.value)]).toEqual([["2026-06-09", "2026-06-12"], 2]);
  });

  it("with the hold on, a downward register correction leaves the statement as it was until it is confirmed and applied, then is counted once", async () => {
    await db.seed(`update hr_integrity_switches set enabled = true where key = 'correction_employee_review'`);
    const who = randomUUID();
    await fixture(`insert into auth.users (id, email) values ('${who}', 'night@example.test'); insert into profiles (id, email, full_name, is_active, account_status) values ('${who}', 'night@example.test', 'Nia Person', true, 'active') on conflict (id) do update set is_active = true, account_status = 'active';
      update employees set user_id = '${who}' where id = '${E.night}'`);
    try {
      const save = (hours: number, reason: string) => db.asUserCommit(U.hr, async (q) => (await q(`select held from hr_record_attendance_register_reviewed('2026-06-16', $1::jsonb)`,
        [JSON.stringify([{ employee_id: E.night, status: "present", work_mode: "office", hours_worked: hours, reason }])])).rows[0] as Json);
      const day = async () => { const r = (await rows("attendance", E.night, "2026-06-16", "2026-06-16"))[0]!; return [Number(r.hours), Number(r.corrections)]; };
      expect((await save(8, "")).held).toBe(false);
      expect((await save(6, "Fictional correction")).held).toBe(true);
      expect(await day()).toEqual([8, 0]);
      const n = ((await rpc(who, "hr_correction_notices_list()")) as unknown as Json[]).find((x) => x.can_respond && x.effect.includes("2026-06-16"))!;
      await rpc(who, "hr_correction_respond($1,$2,'confirm')", [n.id, n.revision]);
      await rpc(U.hr, "hr_attendance_change_apply($1, $2, $3)", [n.subject_id, n.id, n.revision]);
      expect(await day()).toEqual([6, 1]);
    } finally {
      await db.seed(`update hr_integrity_switches set enabled = false where key = 'correction_employee_review'`);
    }
  });

  it("counts attendance exception days as the statement marks them: none is zero, and one per person and date", async () => {
    type Mark = [date: string, kind: "conflict" | "open"];
    const cases: [name: string, people: Mark[][], expected: number][] = [
      ["no exceptions", [[], []], 0],
      ["two days for one person, none for another", [[["2026-06-09", "conflict"], ["2026-06-12", "open"]], []], 2],
      ["two reasons on one date", [[["2026-06-09", "conflict"], ["2026-06-09", "open"]]], 1],
      ["two people on the same date", [[["2026-06-09", "open"]], [["2026-06-09", "conflict"]]], 2],
    ];
    for (const [name, people, expected] of cases) {
      const company = randomUUID();
      await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${company}', 'Fictional ${name}', 'AE', 'AED')`);
      for (const [i, marks] of people.entries()) {
        const e = randomUUID();
        await admin(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${e}', '${e.slice(0, 8)}', '${company}', 'AE', 'Case', 'Person${i}', '2025-01-01')`);
        for (const [date, kind] of marks) {
          await fixture(kind === "conflict"
            ? `insert into attendance_records (employee_id, work_date, presence_conflict) values ('${e}', '${date}', 'Fictional conflict')`
            : `insert into attendance_sessions (employee_id, clock_in_at, status) values ('${e}', '${date} 05:00+00', 'open')`);
        }
      }
      const get = async (key: string) => (await report(key, "2026-06-01", "2026-06-30", { company })).rows as Json[];
      const summary = (await get("summary")).filter((r) => r.section === "Attendance").map((r) => Number(r.value));
      const detail = new Set((await get("attendance")).filter((r) => r.exceptions).map((r) => `${r.number} ${r.date}`)).size;
      expect([name, summary, detail]).toEqual([name, [expected], expected]);
    }
  });

  it("open HR actions in the summary are today's counts, the same as the records", async () => {
    const summary = ((await report("summary", "2026-01-01", "2026-01-31")).rows as Json[]).filter((r) => String(r.section).includes("today"));
    const total = (measure: string) => summary.filter((r) => r.measure === measure).reduce((n, r) => n + Number(r.value), 0);
    const actual = (await admin(`select (select count(*)::int from leave_requests where status in ('submitted','pending_approval') and deleted_at is null) as leave,
      (select count(*)::int from employment_cases where status in ('open','awaiting_approval','approved','communicated')) as cases`))[0]!;
    expect([total("Leave requests waiting for a decision"), total("Open resignation or employment cases")]).toEqual([actual.leave, actual.cases]);
    expect(summary.length).toBeGreaterThan(0);
  });
});
