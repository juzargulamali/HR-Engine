import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";

// Batch 4 / R3 correction O1 and P2: 20270126001700_hr_exit_leave_reconciliation.sql. Fictional companies and people only.
// UAE policy counts calendar days; Poland counts working days against a confirmed calendar. Expected days are worked out by hand.
const FIX = "20270126001700_hr_exit_leave_reconciliation.sql";
const CO = { ae: randomUUID(), pl: randomUUID(), other: randomUUID() };
const U = { hr: randomUUID(), hr2: randomUUID(), fin: randomUUID(), hrFin: randomUUID(), ceo: randomUUID(), staff: randomUUID(), mgr: randomUUID(), finOther: randomUUID(), back: randomUUID(), rel: randomUUID() };
type Json = Record<string, any>;

describe("leave booked across or after a last day (row 105)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Json>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async (user: string, sql: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(sql, params))).rows[0] as Json;
  const settlement = async (e: string) => (await call(U.hr, `select final_settlement_view($1) as v`, [e])).v as Json;
  const view = async (e: string, user = U.hr) => (await call(user, `select exit_leave_view($1) as v`, [e])).v as Json;
  const rowOf = async (e: string, r: string) => ((await view(e)).rows as Json[]).find((x) => x.request_id === r);
  const record = async (user: string, e: string, r: string, taken: number, reason = "Timesheet and manager email", over: Json = {}) => {
    const row = (await rowOf(e, r)) ?? {};
    // what a freshly opened page would send; `over` stands for what an older page or a repeated request still holds
    return (await call(user, `select exit_leave_record($1, $2, $3, $4, $5, $6, $7, $8) as v`, [e, r, taken, reason, over.last ?? row.last_day, over.charged ?? row.charged_days,
      "record" in over ? over.record : row.record_id, over.state ?? row.state])).v as Json;
  };
  const check = async (user: string, id: string) => (await call(user, `select exit_leave_finance_check($1, 'Compared with the leave record') as v`, [id])).v as Json;
  const balance = async (e: string) => Number((await admin(`select coalesce(sum(amount_days),0) as n from leave_ledger where employee_id = '${e}' and leave_type_code = 'annual'`))[0]!.n);
  const fssBalance = async (e: string) => Number((await settlement(e)).live.inputs.leave.balance_days);

  let n = 0;
  async function person(o: { company?: string; country?: string; userId?: string | null; hire?: string; exit?: string | null; credit?: number }) {
    const id = randomUUID();
    n++;
    const country = o.country ?? "AE";
    const company = o.company ?? (country === "PL" ? CO.pl : CO.ae);
    const exit = o.exit === undefined ? "2026-09-30" : o.exit;
    await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, termination_date, employment_status)
      values ('${id}', ${o.userId ? `'${o.userId}'` : "null"}, 'EL${n}', '${company}', '${country}', 'Fic', 'Person${n}', '${o.hire ?? "2025-01-01"}', ${exit ? `'${exit}'` : "null"}, '${exit ? "terminated" : "active"}');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${id}', '2025-01-01', 9000, '${country === "PL" ? "PLN" : "AED"}', '${U.hr}');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${id}', 'annual', '${o.hire ?? "2025-01-01"}', 'accrual', ${o.credit ?? 20}, '${U.hr}');`);
    return id;
  }
  /** An approved booking with its deduction, as the decision step posts it (dated with the first day of the leave). */
  async function booking(e: string, start: string, end: string, days: number, o: { halfStart?: boolean; halfEnd?: boolean; status?: string } = {}) {
    const id = randomUUID();
    const status = o.status ?? "approved";
    await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, half_day_start, half_day_end, total_days, status)
      values ('${id}', '${e}', 'annual', '${start}', '${end}', ${!!o.halfStart}, ${!!o.halfEnd}, ${days}, '${status}');
      ${status === "approved" ? `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${e}', 'annual', '${start}', 'deduction', ${-days}, 'leave_request', '${id}', '${U.hr}');` : ""}`);
    return id;
  }
  /** HR's confirmation of the Annual balance, as the existing function writes it (the screen journey uses the function itself). */
  const confirm = (e: string, through = "2026-10-02") => db.asUserCommit(U.hr, async (q) => {
    await q(`reset role`);
    return q(`insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, entitlement_covered, hr_figure, ledger_figure, posted_delta, resulting_balance, evidence_token, request_hash, boundary_at, created_by, idempotency_key)
      values ($1, $2, 'annual', 'confirmation', 'current', 'confirmed', $5, 0, 4, 4, 0, 4, 'fixture', 'fixture', now(), $3, $4)`, [e, CO.ae, U.hr, randomUUID(), through]);
  });
  async function reconcile(e: string, r: string, taken: number) {
    const rec = await record(U.hr, e, r, taken);
    await check(U.fin, rec.id);
  }

  beforeAll(async () => {
    await db.setup();
    await agreedCaseForEveryExit(db); // row 108: these tests are about what follows an exit
    await db.seed(`
      insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional ' || left(id::text, 4) where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency, working_weekdays, week_start_day) values ('AE', 'United Arab Emirates', 'AED', array[1,2,3,4,5], 1), ('PL', 'Poland', 'PLN', array[1,2,3,4,5], 1)
        on conflict (code) do update set working_weekdays = excluded.working_weekdays, week_start_day = excluded.week_start_day;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.ae}', 'Fictional Exit Co', 'AE', 'AED'), ('${CO.pl}', 'Fictional Exit sp. z o.o.', 'PL', 'PLN'), ('${CO.other}', 'Fictional Other Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values
        ('${U.hr}', 'hr_admin', '${CO.ae}'), ('${U.hr}', 'hr_admin', '${CO.pl}'), ('${U.hr2}', 'hr_admin', '${CO.ae}'), ('${U.fin}', 'finance', '${CO.ae}'), ('${U.fin}', 'finance', '${CO.pl}'),
        ('${U.hrFin}', 'hr_admin', '${CO.ae}'), ('${U.hrFin}', 'finance', '${CO.ae}'), ('${U.ceo}', 'ceo', '${CO.ae}'), ('${U.staff}', 'employee', '${CO.ae}'), ('${U.mgr}', 'line_manager', '${CO.ae}'), ('${U.finOther}', 'finance', '${CO.other}');
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values
        ('AE', 'leave_rules', 91, '2020-01-01', 'active', '{"deduction_mode":"calendarDays"}', '${U.hr}'),
        ('PL', 'leave_rules', 91, '2020-01-01', 'active', '{"deduction_mode":"workingDays"}', '${U.hr}');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'annual', 'Annual Leave', 'annual_grant' from policy_versions where policy_type = 'leave_rules' and version_no = 91;
      insert into public_holidays (country_code, holiday_date, name) values ('PL', '2026-10-01', 'Fictional holiday');
      insert into leave_calendar_confirmations (country_code, calendar_year, holiday_count, calendar_fingerprint, confirmed_by) values ('PL', 2026, 1, leave_calendar_fingerprint('PL', 2026), '${U.hr}');
    `);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("installs twice; the new table has no API access and the internal helpers are not callable", async () => {
    await db.applyMigration(FIX);
    await db.applyMigration("20270126002000_hr_employment_lifecycle.sql"); // row 105 alone after row 108 would bring back the older signature: apply 108 again
    expect(await admin(`select 1 from information_schema.role_table_grants where table_name = 'exit_leave_records' and grantee in ('anon','authenticated','PUBLIC')`)).toEqual([]);
    const fns = await admin<{ n: string }>(`select p.proname as n from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '%exit_leave%' or p.proname like 'fss\\_%' or p.proname = 'my_annual_leave_hold')
      and has_function_privilege('authenticated', p.oid, 'execute') and p.prorettype <> 'trigger'::regtype order by 1`);
    expect(fns.map((f) => f.n)).toEqual(["exit_leave_finance_check", "exit_leave_record", "exit_leave_view", "my_annual_leave_hold"]);
  });

  it("surfaces only what crosses or follows the last day, holds the leave figure with a validated method, and releases it after HR records and Finance checks", async () => {
    const e = await person({ credit: 30 });
    const future = await booking(e, "2026-10-05", "2026-10-09", 5);
    const crossing = await booking(e, "2026-09-29", "2026-10-02", 3.5, { halfStart: true }); // calendar days: 29 (half), 30 | 1, 2
    const ordinary = await booking(e, "2026-03-02", "2026-03-06", 5);
    const cancelled = await booking(e, "2026-11-02", "2026-11-03", 2);
    await admin(`update leave_requests set status = 'cancelled' where id = '${cancelled}'`); // the reversal is posted by the existing guard
    expect(await balance(e)).toBe(16.5);
    const rows = (await view(e)).rows as Json[];
    expect(rows.map((r) => r.request_id).sort()).toEqual([future, crossing].sort());
    expect(rows.find((r) => r.request_id === future)).toMatchObject({ state: "to_record", charged_days: 5, max_taken: 0 });
    expect(rows.find((r) => r.request_id === crossing)).toMatchObject({ state: "to_record", charged_days: 3.5, max_taken: 1.5 });
    expect(rows.some((r) => r.request_id === ordinary)).toBe(false);

    await call(U.hr, `select settlement_method_validation_record($1, 'AE', 'exit_leave', true, 'rule v1', 'Fictional regime', 'Basic pay only', 30, '2020-01-01', 'WE-1', 'Fictional Reviewer', '2026-01-05')`, [CO.ae]);
    await call(U.hr, `select settlement_method_validation_record($1, 'AE', 'end_of_service_benefit', false, 'rule v1', 'Fictional regime', 'Basic pay only', null, '2020-01-01', 'WE-2', 'Fictional Reviewer', '2026-01-05')`, [CO.ae]);
    let s = await settlement(e);
    expect(s.live.figures.leave).toMatchObject({ status: "withheld", amount: null });
    expect(s.live.figures.total).toBeNull();
    expect(s.live.figures.can_be_final).toBe(false);
    expect((s.live.figures.unresolved as Json[])[0]).toMatchObject({ code: "exit_leave_unreconciled", kind: "blocking" });

    // a version saved while held cannot be approved
    const v1 = (await call(U.hr, `select final_settlement_save($1, $2, 'Saved while held') as v`, [e, s.live.fingerprint])).v as Json;
    await call(U.fin, `select final_settlement_finance_check($1, 'Checked') as v`, [v1.id]);
    await expect(call(U.ceo, `select final_settlement_approve($1)`, [v1.id])).rejects.toThrow(/withheld or unresolved/);
    await expect(call(U.hr, `insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, status) values ($1, $2, 'annual', 'confirmation', 'current')`, [e, CO.ae])).rejects.toThrow();

    // who may not
    for (const u of [U.fin, U.ceo, U.staff, U.mgr]) await expect(record(u, e, future, 0)).rejects.toThrow(/Only an HR Admin/);
    for (const u of [U.staff, U.mgr, U.finOther]) await expect(view(e, u)).rejects.toThrow(/not permitted/);
    await expect(record(U.hr, e, crossing, 2)).rejects.toThrow(/from 0 to 1.5/);
    await expect(record(U.hr, e, crossing, 1.25)).rejects.toThrow(/half days/);
    await expect(record(U.hr, e, crossing, 1.5, "  ")).rejects.toThrow(/based on/);
    await expect(record(U.hr, e, crossing, 1.5, "Timesheet", { charged: 4 })).rejects.toThrow(/changed while this page was open/);

    const a = await record(U.hr, e, crossing, 1.5);
    expect(await record(U.hr, e, crossing, 1.5)).toMatchObject({ id: a.id, replayed: true });
    expect(await balance(e)).toBe(16.5); // recording releases nothing
    await expect(check(U.hr, a.id)).rejects.toThrow(/Only Finance|different person/);
    const own = await record(U.hrFin, e, crossing, 1.5, "Same person holds both roles");
    await expect(check(U.hrFin, own.id)).rejects.toThrow(/different person/);
    // HR changed the figures: the earlier record cannot be cleared any more
    await expect(check(U.fin, a.id)).rejects.toThrow(/changed after it was opened/);
    const b = await record(U.hr, e, crossing, 1.5, "Timesheet and manager email, corrected");
    await expect(check(U.fin, own.id)).rejects.toThrow(/changed after it was opened/);
    expect(await check(U.fin, b.id)).toMatchObject({ status: "finance_checked", balance_after: 18.5 });
    expect(await check(U.fin, b.id)).toMatchObject({ replayed: true });
    expect(await balance(e)).toBe(18.5); // 2 days after the last day came back once

    // A was corrected to B and B is checked: a late retry of A, or a correction from a page opened before now, changes nothing
    const ledger = () => admin(`select id, amount_days, entry_type from leave_ledger where employee_id = '${e}' order by id`);
    const stored = () => admin(`select id, status, superseded_at from exit_leave_records where employee_id = '${e}' order by id`);
    const settled = [await ledger(), await stored(), (await rowOf(e, crossing))!.state];
    const stale = /recorded or checked again after this page was opened/;
    await expect(record(U.hr, e, crossing, 1.5, "Timesheet and manager email", { record: null, state: "to_record" })).rejects.toThrow(stale); // retry of A
    await expect(record(U.hr, e, crossing, 1, "From an older tab", { record: a.id, state: "waiting_finance" })).rejects.toThrow(stale);
    await expect(record(U.hr, e, crossing, 1, "Opened on B before the check", { record: b.id, state: "waiting_finance" })).rejects.toThrow(stale);
    expect(await record(U.hr, e, crossing, 1.5, "Timesheet and manager email, corrected", { record: a.id, state: "changed" })).toMatchObject({ id: b.id, replayed: true }); // identical retry of B
    expect([await ledger(), await stored(), (await rowOf(e, crossing))!.state]).toEqual(settled);
    expect((await settlement(e)).live.figures.leave.amount).toBeNull(); // the other booking is still open
    await reconcile(e, future, 0);
    s = await settlement(e);
    expect(await balance(e)).toBe(23.5);
    expect(s.live.inputs.leave.balance_days).toBe(23.5);
    expect(s.live.figures.leave.status).toBe("figure");
    expect(s.live.figures.leave.amount).toBe(7050); // 23.5 x 9000/30
    expect(s.latest_out_of_date).toBe(true);
    const h = (await view(e, U.fin)).records as Json[];
    expect(h.filter((x) => x.status === "finance_checked")).toHaveLength(2);
    expect(h.find((x) => x.id === b.id)).toMatchObject({ charged_days: 3.5, days_taken: 1.5, restore_days: 2, balance_before: 16.5, balance_proposed: 18.5, balance_after: 18.5 });
    expect(JSON.stringify(h)).not.toMatch(/salary|amount|AED/);
    // the booking itself is untouched and cannot be changed or returned again
    expect((await admin(`select status, total_days from leave_requests where id = '${crossing}'`))[0]).toMatchObject({ status: "approved" });
    await expect(admin(`set request.jwt.claims = '{"sub":"${U.hr}"}'; delete from exit_leave_records where id = '${b.id}'`)).rejects.toThrow();
    await admin(`reset request.jwt.claims`);

    // the last day is changed: the checked record no longer matches, the figure is held again, and recording again re-deducts
    await admin(`update employees set termination_date = '2026-10-01' where id = '${e}'`);
    expect((await rowOf(e, crossing))).toMatchObject({ state: "changed", max_taken: 2.5 });
    expect((await settlement(e)).live.figures.total).toBeNull();
    await expect(check(U.fin, b.id)).rejects.toThrow(/something it depends on has changed/); // a Finance retry is not told it is still settled
    expect(await balance(e)).toBe(23.5);
    // a correction from a refreshed page is accepted, and two sent from the same view give one record
    const fresh = (await rowOf(e, crossing))!;
    const view1 = { record: fresh.record_id, state: fresh.state };
    const race = await Promise.allSettled([record(U.hr, e, crossing, 2.5, "First of two at once", view1), record(U.hr, e, crossing, 2, "Second of two at once", view1)]);
    expect(race.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    await reconcile(e, crossing, 2.5);
    expect(await balance(e)).toBe(22.5);
    await admin(`update employees set termination_date = '2026-10-02' where id = '${e}'`);
    await reconcile(e, crossing, 3.5);
    expect(await balance(e)).toBe(21.5); // the whole booking is taken again, nothing doubled
    await admin(`update employees set termination_date = '2026-09-30' where id = '${e}'`);
    await reconcile(e, crossing, 1.5);
    await reconcile(e, future, 0);
    expect(await balance(e)).toBe(23.5);
  });

  it("counts working days, holidays and half days under the regional rule; a missing calendar stays blocked", async () => {
    const e = await person({ country: "PL" });
    const r = await booking(e, "2026-09-29", "2026-10-06", 4.5, { halfEnd: true }); // Tue 29, Wed 30 | Thu 1 is a holiday, Fri 2, Mon 5, Tue 6 half
    expect(await rowOf(e, r)).toMatchObject({ charged_days: 4.5, max_taken: 2 });
    await admin(`update employees set termination_date = '2027-01-04' where id = '${e}'`);
    const gap = await booking(e, "2027-01-04", "2027-01-08", 5);
    expect((await rowOf(e, gap))!.blocked_reason).toMatch(/calendar is missing/);
    await expect(record(U.hr, e, gap, 0)).rejects.toThrow(/calendar is missing/);
  });

  it("an undecided request holds the figure and cannot be recorded", async () => {
    const e = await person({});
    const r = await booking(e, "2026-10-05", "2026-10-06", 2, { status: "submitted" });
    expect(await rowOf(e, r)).toMatchObject({ state: "waiting_decision" });
    expect((await settlement(e)).live.figures.total).toBeNull();
    await expect(record(U.hr, e, r, 0)).rejects.toThrow(/waiting for a decision/);
  });

  it("CHANGED (row 108): a rehire starts the new period clear of the old one; the old cases stay open for HR and Finance and move nothing when settled later", async () => {
    const e = await person({ userId: U.back, credit: 4, exit: "2026-09-30" });
    const r = await booking(e, "2027-03-01", "2027-03-04", 4); // dated after the new start date
    const pending = await booking(e, "2027-04-05", "2027-04-05", 1, { status: "submitted" });
    expect(await balance(e)).toBe(0);
    const re = (await call(U.hr, `select hr_rehire_employee($1, '2026-10-01', 'Back to the team') as v`, [e])).v as Json;
    expect((await admin(`select annual_balance_status as s from employment_periods where id = '${re.period_id}'`))[0]!.s).toBe("payment_not_tracked");
    await admin(`update employment_periods set access_reviewed_at = now(), access_reviewed_by = '${U.hr}' where id = '${re.period_id}'`); // the System Administrator's review, without which the account stays off
    expect((await call(U.back, `select my_annual_leave_hold() as h`)).h).toBe(false);
    expect((await call(U.staff, `select my_annual_leave_hold() as h`)).h).toBe(false);
    expect(await rowOf(e, r)).toMatchObject({ state: "to_record", max_taken: 0 });

    await reconcile(e, r, 0);
    expect(await balance(e)).toBe(0); // the 4 returned days belong to the earlier period
    expect(Number((await admin(`select separated_annual_days as d from employment_periods where id = '${re.period_id}'`))[0]!.d)).toBe(4);
    expect(await fssBalance(e)).toBe(0);
    expect(Number((await admin(`select lbc_annual_future_deducted('${e}', '2026-10-02') as d`))[0]!.d)).toBe(0); // nothing reserved
    expect((await admin(`select leave_balance_position('${e}', 'annual', 0, null) as p`))[0]!.p).toMatchObject({ available: 0, booked: 0, pending: 0 });
    await expect(admin(`update leave_requests set status = 'approved' where id = '${pending}'`)).rejects.toThrow(/earlier period|earlier employment period/);
    await expect(call(U.back, `select request_leave_change($1, 'cancel', 'No longer needed')`, [r])).rejects.toThrow(/reconciled at the end of employment|earlier period of employment/);
    await admin(`update leave_requests set status = 'rejected' where id = '${pending}'`);
    expect((await call(U.hr2, `select hr_reconcile_period_balance($1, 'Reconciled with Finance') as v`, [re.period_id])).v).toMatchObject({ status: "reconciled", carried_days: 0 });
    expect(await balance(e)).toBe(0); // nothing carried, nothing counted twice
  });

  it("released dates: the rehired person can book and attend them, real overlaps are still refused, earlier days and history stay", async () => {
    // The manager's list reaches back 93 days from the database date, so the exit is placed from that date, read once: a Wednesday 35 to 41 days ago,
    // rehired the next day. Every other date keeps its weekday and its distance from the exit.
    const today = (await admin<{ d: string }>("select current_date::text as d"))[0]!.d;
    const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const base = shift(today, -35);
    const lastDay = shift(base, -((new Date(`${base}T00:00:00Z`).getUTCDay() + 4) % 7));
    const at = (days: number) => shift(lastDay, days);
    const released = at(1); // the rehire date
    const mgr = await person({ userId: U.mgr, exit: null });
    const e = await person({ userId: U.rel, credit: 13, exit: lastDay });
    await admin(`update employees set manager_id = '${mgr}' where id = '${e}'; insert into user_roles (user_id, role, company_id) values ('${U.rel}', 'employee', '${CO.ae}')`);
    const earlier = await booking(e, at(-212), at(-208), 5);
    const spanning = await booking(e, at(-1), at(2), 4);
    const later = await booking(e, at(152), at(155), 4);
    const originals = () => admin(`select id, start_date::text, end_date::text, total_days, status from leave_requests where id in ('${earlier}','${spanning}','${later}') order by start_date`);
    const before = await originals();
    const re = (await call(U.hr, `select hr_rehire_employee($1, $2, 'Back to the team') as v`, [e, released])).v as Json;
    await admin(`update employment_periods set access_reviewed_at = now(), access_reviewed_by = '${U.hr}' where id = '${re.period_id}'`);
    const send = (start: string, end = start, days = 1) => call(U.rel, `select submit_leave_request('annual', $1, $2, false, false, $3, 'Fictional reason') as id`, [start, end, days]).then((x) => x.id as string);
    const onLeave = async (d: string) => ((await db.asUserCommit(U.hr, (qq) => qq(`select on_leave from attendance_register_for_date($1, $2) where employee_id = $3`, [CO.ae, d, e]))).rows[0] as Json).on_leave as boolean;
    const workDays = async () => ((await db.asUserCommit(U.mgr, (qq) => qq(`select manager_leave_day_work_list() as v`))).rows[0] as Json).v;
    for (const day of [lastDay, released]) { // recorded work on the last day of the old employment and on the first of the new one
      const session = randomUUID();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${session}', '${e}', '${day} 06:00:00+00', '${day} 10:00:00+00', 'closed');
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${session}', '${e}', 'office', '${day} 06:00:00+00', '${day} 10:00:00+00')`);
    }
    await reconcile(e, spanning, 2);
    await reconcile(e, later, 0);
    await call(U.hr2, `select hr_reconcile_period_balance($1, 'Reconciled with Finance')`, [re.period_id]);
    expect(await balance(e)).toBe(0); // the 6 returned days stay on the earlier period; the new one starts at zero
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', '${released}', 'accrual', 6, '${U.hr}')`); // the new period's own days
    await confirm(e, at(2)); // HR confirms the new period's own figure, as before any approval

    expect(await onLeave(at(153))).toBe(false);
    expect(await onLeave(released)).toBe(false);
    expect(await onLeave(lastDay)).toBe(true); // the last working day is still the old booking's
    const listed = JSON.stringify(await workDays());
    expect(listed).toContain(lastDay);
    expect(listed).not.toContain(released);
    await expect(call(U.mgr, `select manager_confirm_leave_day_work($1, $2, 1, 'Fictional')`, [spanning, released])).rejects.toThrow();

    await expect(send(lastDay)).rejects.toThrow(/no_overlap/); // an effective day of the old booking
    await expect(send(at(-210))).rejects.toThrow(/no_overlap/); // an unrelated earlier booking
    const dayAfter = await send(released);
    const fresh = await send(at(153));
    expect((await admin(`select status, employment_ended_on from leave_requests where id = '${fresh}'`))[0]).toMatchObject({ status: "submitted", employment_ended_on: null });
    expect(await onLeave(at(153))).toBe(false); // not approved yet
    const approval = (await admin<{ id: string }>(`select id from approvals where entity_id = '${fresh}' and decision = 'pending'`))[0]!.id;
    await call(U.mgr, `select decide_leave_approval($1, 'approved', 'Enjoy')`, [approval]);
    expect(await onLeave(at(153))).toBe(true);
    expect(await balance(e)).toBe(5);
    await expect(send(at(153))).rejects.toThrow(/no_overlap/); // a genuine conflict with a current request
    const race = await Promise.allSettled([send(at(154), at(154)), send(at(154), at(155), 2)]);
    expect(race.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((race.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/no_overlap/);

    // the old booking cannot be moved onto new dates (which nothing would count)
    await expect(call(U.rel, `select request_leave_change($1, 'cancel', 'Not needed')`, [later])).rejects.toThrow(/reconciled at the end of employment|earlier period of employment/);
    expect((await admin(`select count(*)::int as n from leave_change_requests`))[0]!.n).toBe(0);
    expect(await originals()).toEqual(before); // the approved record of the closed period is untouched
    expect((await admin(`select count(*)::int as n from leave_requests where employee_id = '${e}' and employment_ended_on = '${lastDay}'`))[0]!.n).toBe(3);
    expect((await admin(`select count(*)::int as n from exit_leave_records where employee_id = '${e}' and status = 'finance_checked'`))[0]!.n).toBe(2);
    expect((await admin(`select count(*)::int as n from leave_ledger where reference_id in ('${earlier}','${spanning}','${later}')`))[0]!.n).toBe(5); // 3 deductions, 2 checked returns
    expect(dayAfter).toBeTruthy();
  });

  it("CHANGED (row 108): a booking partly or wholly paid from Recovery Leave is reconciled from its sources; Recovery not taken is not returned", async () => {
    const e = await person({ credit: 20 });
    const crossing = await booking(e, "2026-09-29", "2026-10-02", 3);
    const later = await booking(e, "2026-11-02", "2026-11-04", 2);
    const allRecovery = await booking(e, "2026-12-07", "2026-12-07", 1, { status: "submitted" });
    await admin(`update leave_requests set status = 'approved' where id = '${allRecovery}';
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${e}', '2026-08-01', 'earned', 3, 'holiday_worked', '2099-01-01', '${U.hr}');
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${e}', '2026-09-29', 'redeemed', -1, 'leave_request', '${crossing}', '${U.hr}'),
        ('${e}', '2026-11-02', 'redeemed', -1, 'leave_request', '${later}', '${U.hr}'), ('${e}', '2026-12-07', 'redeemed', -1, 'leave_request', '${allRecovery}', '${U.hr}');`);
    expect(await rowOf(e, crossing)).toMatchObject({ state: "to_record", charged_annual: 3, charged_recovery: 1 });
    expect(await rowOf(e, later)).toMatchObject({ state: "to_record", charged_annual: 2, charged_recovery: 1, max_taken: 0 });
    expect((await settlement(e)).live.figures.total).toBeNull(); // held until each one is recorded and checked
    await reconcile(e, crossing, 2);
    await reconcile(e, later, 0);
    await reconcile(e, allRecovery, 0);
    expect(await balance(e)).toBe(19); // only the Annual part moves: 2 from the first booking, 2 from the second
    expect(Number((await admin(`select sum(days) as n from comp_day_ledger where employee_id = '${e}'`))[0]!.n)).toBe(0); // Recovery Leave not taken is recorded, never handed back
    for (const r of [crossing, later, allRecovery]) expect(await rowOf(e, r)).toMatchObject({ state: "verified" });
  });

  it("a second deduction on one booking cannot be approved, and a record already checked is held again if it can no longer be counted", async () => {
    const mgr = (await admin<{ id: string }>(`select id from employees where user_id = '${U.mgr}'`))[0]!.id;
    const u = randomUUID();
    await admin(`insert into auth.users (id, email) values ('${u}', '${u}@example.test'); update profiles set is_active = true, account_status = 'active' where id = '${u}';
      insert into user_roles (user_id, role, company_id) values ('${u}', 'employee', '${CO.ae}')`);
    const s = await person({ userId: u, exit: null });
    await admin(`update employees set manager_id = '${mgr}' where id = '${s}'`);
    const id = (await call(u, `select submit_leave_request('annual', '2027-05-03', '2027-05-04', false, false, 2, 'Fictional reason') as id`)).id as string;
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${s}', 'annual', '2027-05-03', 'deduction', -1, 'leave_request', '${id}', '${U.hr}')`);
    const approval = (await admin<{ id: string }>(`select id from approvals where entity_id = '${id}' and decision = 'pending'`))[0]!.id;
    await expect(call(U.mgr, `select decide_leave_approval($1, 'approved', 'Ok')`, [approval])).rejects.toThrow(/days of this leave request were a/);

    const e = await person({ country: "PL" });
    const crossing = await booking(e, "2026-09-29", "2026-10-02", 3);
    await reconcile(e, crossing, 2);
    expect(await rowOf(e, crossing)).toMatchObject({ state: "verified" });
    await admin(`delete from leave_calendar_confirmations where country_code = 'PL' and calendar_year = 2026`);
    expect(await rowOf(e, crossing)).toMatchObject({ state: "blocked" });
    expect((await settlement(e)).live.figures.total).toBeNull();
    await admin(`insert into leave_calendar_confirmations (country_code, calendar_year, holiday_count, calendar_fingerprint, confirmed_by) values ('PL', 2026, 1, leave_calendar_fingerprint('PL', 2026), '${U.hr}')`);
    expect(await rowOf(e, crossing)).toMatchObject({ state: "verified" });
  });
});

describe("row 105 over populated data: upgrade, preflight, verify, re-run and recovery", () => {
  const db = new RlsTestDatabase();
  const pack = (f: string) => readFileSync(new URL(`../../../supabase/manual-sql/${f}`, import.meta.url), "utf8");
  const run = async (f: string) => (await db.seed(pack(f))).rows as Json[];
  const q = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const hr = randomUUID(), co = randomUUID(), emp = randomUUID(), req = randomUUID();
  const snapshot = () => q(`select (select jsonb_agg(to_jsonb(l) order by l.id) from leave_ledger l) as ledger, (select jsonb_agg(to_jsonb(r) - 'employment_ended_on' order by r.id) from leave_requests r) as requests`);
  const body = () => q(`select p.proname as n, md5(p.prosrc) as h, p.proacl::text as acl from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('fss_collect','fss_evaluate','_hr_annual_closing_entry_ids','leave_balance_position','lbc_annual_future_detail','recovery_derive_period','attendance_register_for_date',
      'hr_list_leave_work_overlaps','ldr_facts','manager_confirm_leave_day_work','manager_leave_day_work_list','recovery_break_evaluate','request_leave_change','hr_exit_impact')
    union all select conname, md5(pg_get_constraintdef(oid)), null from pg_constraint where conname = 'leave_requests_no_overlap' order by 1`);
  let before: Json[] = [];

  beforeAll(async () => {
    await db.setupBefore(FIX);
    await db.seed(`
      insert into auth.users (id, email) values ('${hr}', '${hr}@example.test');
      update profiles set is_active = true, account_status = 'active' where id = '${hr}';
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional Upgrade Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${hr}', 'hr_admin', '${co}');
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('AE', 'leave_rules', 91, '2020-01-01', 'active', '{"deduction_mode":"calendarDays"}', '${hr}');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'annual', 'Annual Leave', 'annual_grant' from policy_versions where version_no = 91;
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, termination_date, employment_status)
        values ('${emp}', 'UP1', '${co}', 'AE', 'Fic', 'Upgrade', '2025-01-01', '2026-09-30', 'terminated');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '2025-01-01', 'accrual', 10, '${hr}');
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${req}', '${emp}', 'annual', '2026-10-05', '2026-10-07', 3, 'approved');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${emp}', 'annual', '2026-10-05', 'deduction', -3, 'leave_request', '${req}', '${hr}');`);
    before = await body();
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("preflight names the affected data; installing changes no stored row; verify passes; a second run is harmless", async () => {
    const pre = await run("hrb4_105_00_preflight_readonly.sql");
    expect(pre.slice(0, 3).map((r) => r.result)).toEqual(["OK", "OK", "OK: not yet"]);
    expect(pre[3]!.result).toBe("1");
    const data = await snapshot();
    await db.applyMigration(FIX);
    await db.applyMigration(FIX);
    expect(await snapshot()).toEqual(data);
    expect(await q(`select 1 from leave_requests where employment_ended_on is not null`)).toEqual([]); // nobody rehired: no date moved
    expect((await run("hrb4_105_20_verify_readonly.sql")).map((r) => r.result)).toEqual(Array(10).fill("OK"));
    expect((await q(`select _hr_exit_leave_unresolved('${emp}') as n`))[0]!.n).toBe(1);
  });

  it("the reversal restores the previous functions while nothing is recorded, then refuses once something is", async () => {
    await db.seed(pack("hrb4_105_90_rollback.sql"));
    expect(await body()).toEqual(before);
    expect((await q(`select to_regclass('public.exit_leave_records') as t`))[0]!.t).toBeNull();
    await db.applyMigration(FIX);
    await db.asUserCommit(hr, (query) => query(`select exit_leave_record($1, $2, 0, 'Manager confirmed none', '2026-09-30', 3, null, 'to_record')`, [emp, req]));
    await expect(db.seed(pack("hrb4_105_90_rollback.sql"))).rejects.toThrow(/fix forward/);
    await db.seed("rollback");
    expect((await q(`select count(*)::int as n from exit_leave_records`))[0]!.n).toBe(1);
    expect((await run("hrb4_105_20_verify_readonly.sql")).every((r) => r.result === "OK")).toBe(true);
  });
});

describe("row 105 installed over people already rehired with a zero earlier balance", () => {
  const db = new RlsTestDatabase();
  const pack = (f: string) => readFileSync(new URL(`../../../supabase/manual-sql/${f}`, import.meta.url), "utf8");
  const run = async (f: string) => (await db.seed(pack(f))).rows as Json[];
  const q = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const hr = randomUUID(), hr2 = randomUUID(), fin = randomUUID(), co = randomUUID();
  const open = randomUUID(), clear = randomUUID(), done = randomUUID(), openReq = randomUUID(), newReq = randomUUID(), doneReq = randomUUID();
  const call = async (user: string, sql: string, params: unknown[] = []) => (await db.asUserCommit(user, (x) => x(sql, params))).rows[0] as Json;
  const status = async (e: string) => (await q(`select annual_balance_status as s from employment_periods where employee_id = '${e}'`))[0]!.s;
  const balance = async () => Number((await q(`select sum(amount_days) as n from leave_ledger where employee_id = '${open}'`))[0]!.n);
  const movements = async () => (await q(`select count(*)::int as n from leave_ledger where employee_id = '${open}'`))[0]!.n;

  beforeAll(async () => {
    await db.setupBefore(FIX);
    await db.seed(`
      insert into auth.users (id, email) values ('${hr}', '${hr}@example.test'), ('${hr2}', '${hr2}@example.test'), ('${fin}', '${fin}@example.test');
      update profiles set is_active = true, account_status = 'active' where id in ('${hr}', '${hr2}', '${fin}');
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional Upgrade Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${hr}', 'hr_admin', '${co}'), ('${hr2}', 'hr_admin', '${co}'), ('${fin}', 'finance', '${co}');
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('AE', 'leave_rules', 91, '2020-01-01', 'active', '{"deduction_mode":"calendarDays"}', '${hr}');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'annual', 'Annual Leave', 'annual_grant' from policy_versions where version_no = 91;`);
    let n = 0;
    for (const [e, req, days] of [[open, openReq, 4], [clear, null, 0], [done, doneReq, 2]] as const) {
      n++;
      await db.seed(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, termination_date, employment_status)
        values ('${e}', 'ZB${n}', '${co}', 'AE', 'Fic', 'Zero${n}', '2025-01-01', '2026-09-30', 'terminated');`);
      if (req) await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', '2025-01-01', 'accrual', ${days}, '${hr}');
        insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${req}', '${e}', 'annual', '2027-03-01', '2027-03-0${days}', ${days}, 'approved');
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${e}', 'annual', '2027-03-01', 'deduction', ${-days}, 'leave_request', '${req}', '${hr}');`);
      await call(hr, `select hr_rehire_employee($1, '2026-10-01', 'Back to the team')`, [e]);
    }
    // one person's earlier period was already reconciled before the upgrade: closed history
    await db.seed(`update employment_periods set annual_balance_status = 'reconciled', annual_reconciled_at = now(), annual_reconciled_by = '${hr}' where employee_id = '${done}';
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${newReq}', '${open}', 'annual', '2027-04-05', '2027-04-05', 1, 'submitted');`);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("holds the open one at install, leaves the others, and releases it only after HR, Finance and a second HR Admin, once", async () => {
    expect([await status(open), await status(clear), await status(done)]).toEqual(["none", "none", "reconciled"]);
    const pre = await run("hrb4_105_00_preflight_readonly.sql");
    expect([pre[6]!.result, pre[7]!.result]).toEqual(["1", "1"]);
    const rows = await movements();
    await db.applyMigration(FIX);
    expect([await status(open), await status(clear), await status(done)]).toEqual(["payment_not_tracked", "none", "reconciled"]);
    expect(await movements()).toBe(rows);
    expect((await run("hrb4_105_20_verify_readonly.sql")).map((r) => r.result)).toEqual(Array(10).fill("OK"));
    const hold = async () => db.seed(`update leave_requests set status = 'approved' where id = '${newReq}'`);
    await expect(hold()).rejects.toThrow(/not been reconciled/);
    const period = (await q(`select id from employment_periods where employee_id = '${open}'`))[0]!.id as string;
    await expect(call(hr2, `select hr_reconcile_period_balance($1, 'Too early')`, [period])).rejects.toThrow();

    const rec = (await call(hr, `select exit_leave_record($1, $2, 0, 'Manager confirmed none', '2026-09-30', 4, null, 'to_record') as v`, [open, openReq])).v as Json;
    await call(fin, `select exit_leave_finance_check($1, 'Compared')`, [rec.id]);
    await db.applyMigration(FIX); // a repeat install between the check and the reconciliation keeps the hold
    expect(await status(open)).toBe("payment_not_tracked");
    await expect(hold()).rejects.toThrow(/not been reconciled/);
    expect(await balance()).toBe(4);
    expect(Number((await q(`select _hr_annual_isolated_days('${open}') as d`))[0]!.d)).toBe(4); // none of it is spendable yet

    await db.asUserCommit(hr, async (x) => {
      await x(`reset role`);
      await x(`insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, entitlement_covered, hr_figure, ledger_figure, posted_delta, resulting_balance, evidence_token, request_hash, boundary_at, created_by, idempotency_key)
        values ($1, $2, 'annual', 'confirmation', 'current', 'confirmed', '2026-10-02', 0, 4, 4, 0, 4, 'fixture', 'fixture', now(), $3, $4)`, [open, co, hr, randomUUID()]);
    });
    const after = await movements();
    expect((await call(hr2, `select hr_reconcile_period_balance($1, 'Reconciled with Finance') as v`, [period])).v).toMatchObject({ status: "reconciled", carried_days: 4 });
    expect((await call(hr2, `select hr_reconcile_period_balance($1, 'Again') as v`, [period])).v).toMatchObject({ replayed: true });
    expect((await call(fin, `select exit_leave_finance_check($1, 'Again') as v`, [rec.id])).v).toMatchObject({ replayed: true });
    expect(await movements()).toBe(after);
    await db.applyMigration(FIX);
    expect([await status(open), await balance()]).toEqual(["reconciled", 4]);
    await hold();
    await expect(db.seed(pack("hrb4_105_90_rollback.sql"))).rejects.toThrow(/fix forward/);
    await db.seed("rollback");
  });
});
