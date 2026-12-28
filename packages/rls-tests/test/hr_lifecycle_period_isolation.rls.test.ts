import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Which employment period an earlier booking or balance belongs to (row 108). The histories are built with the actions of the releases that
// existed at the time, then upgraded. Fictional company and people only.
const ROW_105 = "20270126001700_hr_exit_leave_reconciliation.sql";
const LATER = [ROW_105, "20270126001800_attendance_register_history_and_leave_rejection_reason.sql", "20270126001900_sales_file_and_approval_history.sql", "20270126002000_hr_employment_lifecycle.sql",
  "20270126002100_hr_internship_terms_and_transitions.sql", "20270126002200_hr_internship_payroll_leave_and_balance_figure.sql"];
type Json = Record<string, any>;

describe("row 108: each earlier employment period keeps its own leave", () => {
  const db = new RlsTestDatabase();
  const co = randomUUID();
  const U = { hr: randomUUID(), hr2: randomUUID(), fin: randomUUID() };
  const admin = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const rpc = async (user: string, expr: string, params: unknown[] = []) => ((await db.asUserCommit(user, (q) => q(`select ${expr} as v`, params))).rows[0] as Json).v as Json;
  const day = async (offset: number) => (await admin(`select (leave_local_today('AE') + ${offset})::text as d`))[0]!.d as string;
  const annual = async (e: string) => Number((await admin(`select coalesce(sum(amount_days), 0) as n from leave_ledger where employee_id = '${e}' and leave_type_code = 'annual'`))[0]!.n);
  const periods = async (e: string) => admin(`select id, annual_balance_status as status, balance_separated_at is not null as separated, separated_annual_days::float8 as kept from employment_periods where employee_id = '${e}' order by period_no`);
  const accrue = (e: string, d: number) => admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', current_date, 'accrual', ${d}, '${U.hr}')`);
  const held = async (e: string) => Number((await admin(`select count(*)::int as n from employment_periods where employee_id = '${e}' and annual_balance_status = 'payment_not_tracked' and balance_separated_at is null`))[0]!.n) > 0;
  // the row a balance confirmation leaves behind, written as the signed-in HR person so the confirmation guard applies
  const confirm = (e: string) => db.asUserCommit(U.hr, async (q) => {
    await q(`reset role`);
    await q(`update leave_balance_confirmations set status = 'superseded' where employee_id = $1 and leave_kind = 'annual' and status = 'current'`, [e]);
    return q(`insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, entitlement_covered, hr_figure, ledger_figure, posted_delta, resulting_balance, evidence_token, request_hash, boundary_at, created_by, idempotency_key)
      values ($1, $2, 'annual', 'confirmation', 'current', 'confirmed', leave_local_today('AE'), 0, 0, 0, 0, 0, 'fixture', 'fixture', now(), $3, $4)`, [e, co, U.hr, randomUUID()]);
  });

  let n = 0;
  async function person(credit: number) {
    const id = randomUUID();
    n++;
    await admin(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${id}', 'PI${n}', '${co}', 'AE', 'Period', 'Case${n}', '2024-01-01')`);
    if (credit) await accrue(id, credit);
    return id;
  }
  const leaveAndReturn = async (e: string, lastDay: number, restart: number) => {
    await rpc(U.hr, `hr_schedule_exit($1, $2, null, 'Fictional end')`, [e, await day(lastDay)]);
    await rpc(U.hr, `hr_rehire_employee($1, $2, 'Fictional return')`, [e, await day(restart)]);
  };
  /** An approved five-day booking, two of whose days fall after the first period's last day. */
  async function crossing(e: string) {
    const id = randomUUID();
    await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, reason) values ('${id}', '${e}', 'annual', '${await day(-62)}', '${await day(-58)}', 5, 'approved', 'Fictional');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${e}', 'annual', current_date, 'deduction', -5, 'leave_request', '${id}', '${U.hr}')`);
    return id;
  }
  const rows = async (e: string) => (await rpc(U.hr, `exit_leave_view($1)`, [e])).rows as Json[];
  const recordAndCheck = async (e: string, r: string) => {
    const row = (await rows(e)).find((x) => x.request_id === r)!;
    const rec = await rpc(U.hr, `exit_leave_record($1,$2,3,'Three days were taken',$3,$4,$5,$6)`, [e, r, row.last_day, row.charged_days, row.record_id, row.state]);
    const check = () => rpc(U.fin, `exit_leave_finance_check($1,'Agreed')`, [rec.id]);
    return { id: rec.id as string, check, first: await check() };
  };

  const one = { e: "" };
  const two = { none: "", noneBooking: "", carried: "", carriedBooking: "" };
  const late = { e: "", booking: "" };
  const half = { e: "" };

  beforeAll(async () => {
    await db.setupBefore(ROW_105);
    await db.seed(`
      insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional Period Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${co}'), ('${U.hr2}', 'hr_admin', '${co}'), ('${U.fin}', 'finance', '${co}');
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('AE', 'leave_rules', 91, '2020-01-01', 'active', '{"deduction_mode":"calendarDays"}', '${U.hr}');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'annual', 'annual', 'annual_grant' from policy_versions where version_no = 91;`);

    // Case 1: the first period ended with exactly nothing, the second left four days; six earned since
    one.e = await person(0);
    await leaveAndReturn(one.e, -60, -50);
    await accrue(one.e, 4);
    await leaveAndReturn(one.e, -30, -20);
    await accrue(one.e, 6);

    // Case 2: a booking across the FIRST last day, and a second period already reconciled (the earlier release allowed that)
    for (const [key, credit] of [["none", 5], ["carried", 8]] as const) {
      const e = await person(credit);
      const r = await crossing(e);
      await leaveAndReturn(e, -60, -50);
      await accrue(e, 4);
      await leaveAndReturn(e, -30, -20);
      // everything earlier was paid outside the app and removed by HR's correction, then the second period reconciled
      await confirm(e);
      const gone = await annual(e);
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${e}', 'annual', current_date, 'adjustment', ${-gone}, 'balance_confirmation', '${U.hr}')`);
      const second = (await admin(`select id from employment_periods where employee_id = '${e}' order by period_no`))[1]!.id as string;
      await rpc(U.hr2, `hr_reconcile_period_balance($1, 'Paid and agreed with Finance')`, [second]);
      await accrue(e, 6);
      two[key] = e;
      two[key === "none" ? "noneBooking" : "carriedBooking"] = r;
    }
    // a third history, its second period not yet reconciled when upgraded
    late.e = await person(8);
    late.booking = await crossing(late.e);
    await leaveAndReturn(late.e, -60, -50);
    await accrue(late.e, 4);
    await leaveAndReturn(late.e, -30, -20);
    // half a day really left over from the first period; the second period's four days were paid outside the app and reconciled
    half.e = await person(0.5);
    await leaveAndReturn(half.e, -60, -50);
    await accrue(half.e, 4);
    await leaveAndReturn(half.e, -30, -20);
    await confirm(half.e);
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${half.e}', 'annual', current_date, 'adjustment', -4, 'balance_confirmation', '${U.hr}')`);
    const halfSecond = (await admin(`select id from employment_periods where employee_id = '${half.e}' order by period_no`))[1]!.id as string;
    await rpc(U.hr2, `hr_reconcile_period_balance($1, 'Paid and agreed')`, [halfSecond]);
    await accrue(half.e, 6);
    for (const f of LATER) await db.applyMigration(f);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("case 1: an empty earlier period is dealt with first and does not trap the one that holds days", async () => {
    const [p1, p2] = await periods(one.e);
    expect([p1!.status, p2!.status, p1!.separated, p2!.separated]).toEqual(["none", "payment_not_tracked", false, false]);
    expect([await annual(one.e), await held(one.e)]).toEqual([10, true]);
    await expect(rpc(U.hr, `lc_separate_old_balance($1,'Agreed with Finance')`, [p2!.id])).rejects.toThrow(/Separate the earlier period/);
    await rpc(U.hr, `lc_separate_old_balance($1,'Nothing was left on it')`, [p1!.id]);
    expect([await annual(one.e), await held(one.e)]).toEqual([10, true]);
    await rpc(U.hr, `lc_separate_old_balance($1,'Agreed with Finance')`, [p2!.id]);
    expect(await rpc(U.hr, `lc_separate_old_balance($1,'Agreed with Finance')`, [p2!.id])).toMatchObject({ replayed: true });
    expect([await annual(one.e), await held(one.e), (await periods(one.e)).map((p) => p.kept)]).toEqual([6, false, [0, 4]]);
  });

  it("case 2: a later reconciliation neither hides the earlier booking nor settles it; Finance's check leaves the fresh six days alone", async () => {
    const e = two.none;
    expect((await periods(e)).map((p) => p.status)).toEqual(["none", "reconciled"]);
    expect([await annual(e), await held(e)]).toEqual([6, false]);
    expect((await rows(e)).map((x) => [x.request_id, x.state])).toEqual([[two.noneBooking, "to_record"]]);
    // the fresh period is not held by the old booking
    await confirm(e).catch((x: Error) => { throw new Error(`fresh confirmation blocked: ${x.message}`); });
    const done = await recordAndCheck(e, two.noneBooking);
    expect(done.first).toMatchObject({ status: "finance_checked", replayed: false });
    expect([await annual(e), await held(e)]).toEqual([6, false]);
    expect(await done.check()).toMatchObject({ replayed: true });
    expect(await annual(e)).toBe(6);
    const p1 = (await periods(e))[0]!.id;
    expect(await admin(`select reference_type, amount_days::float8 as d, reference_id = '${p1}' as own_period from leave_ledger where employee_id = '${e}' and reference_type in ('exit_leave_split', 'period_closing') order by d desc`))
      .toEqual([{ reference_type: "exit_leave_split", d: 2, own_period: false }, { reference_type: "period_closing", d: -2, own_period: true }]);
    // something the check depends on changes afterwards: the retry is not answered "already checked" because a later period is reconciled
    await admin(`update leave_requests set end_date = end_date + 1, total_days = 6 where id = '${two.noneBooking}'`);
    await expect(done.check()).rejects.toThrow(/has changed since/);
    expect(await annual(e)).toBe(6);
  });

  it("case 2, old days still marked unpaid: HR states the figure after review, and the fresh six days are not taken", async () => {
    const e = two.carried;
    const [p1] = await periods(e);
    expect([p1!.status, await annual(e), await held(e)]).toEqual(["payment_not_tracked", 6, true]);
    const done = await recordAndCheck(e, two.carriedBooking);
    expect(await annual(e)).toBe(6);
    await expect(rpc(U.hr, `lc_separate_old_balance($1,'Agreed with Finance')`, [p1!.id])).rejects.toThrow(/cannot be worked out/); // row 110: HR decides this figure, no Finance agreement
    expect(await annual(e)).toBe(6);
    await rpc(U.hr, `lc_separate_old_balance($1,'The old days were settled with the later period', 0)`, [p1!.id]);
    expect([await annual(e), await held(e)]).toEqual([6, false]);
    expect((await periods(e))[0]!.kept).toBe(2); // the two returned days stay recorded on the period they belong to
    expect(await done.check()).toMatchObject({ replayed: true });
    expect(await annual(e)).toBe(6);
  });

  it("a Finance retry is answered from the booking's own period, not from a later period reconciled since", async () => {
    const done = await recordAndCheck(late.e, late.booking);
    const [p1, p2] = await periods(late.e);
    await rpc(U.hr, `lc_separate_old_balance($1,'Agreed with Finance')`, [p1!.id]);
    await rpc(U.hr, `lc_separate_old_balance($1,'Agreed with Finance')`, [p2!.id]);
    await rpc(U.hr2, `hr_reconcile_period_balance($1, 'Paid and agreed with Finance')`, [p2!.id]);
    const balance = await annual(late.e);
    expect(await done.check()).toMatchObject({ replayed: true }); // unchanged: still verified
    await admin(`update leave_requests set end_date = end_date + 1, total_days = 6 where id = '${late.booking}'`); // stands for a later change to the booking
    await expect(done.check()).rejects.toThrow(/has changed since/);
    expect(await annual(late.e)).toBe(balance);
  });

  it("row 110: HR alone states the older figure; blank, excessive, odd or stale values are refused and a repeat deducts nothing", async () => {
    const [p1] = await periods(half.e);
    expect(await annual(half.e)).toBe(6.5);
    const sep = (user: string, days: number | null, expected: number | null = 6.5) => rpc(user, `lc_state_old_balance($1,'Half a day was left over',$2,$3)`, [p1!.id, days, expected]);
    await expect(sep(U.fin, 0.5)).rejects.toThrow(/not allowed/i);
    await expect(sep(U.hr, null)).rejects.toThrow(/cannot be worked out/);
    for (const bad of [7, 0.25, -1]) await expect(sep(U.hr, bad)).rejects.toThrow(/whole or half days/);
    await expect(sep(U.hr, 0.5, 6)).rejects.toThrow(/changed after you opened/);
    expect(await sep(U.hr, 0.5)).toMatchObject({ before: 6.5, after: 6 });
    expect(await sep(U.hr, 0.5)).toMatchObject({ replayed: true });
    expect(await annual(half.e)).toBe(6);
    expect((await admin(`select separated_annual_days::float8 as kept, annual_balance_before::float8 as b, annual_balance_after::float8 as a, balance_separated_by = '${U.hr}' as by_hr, separation_note from employment_periods where id = '${p1!.id}'`))[0])
      .toMatchObject({ kept: 0.5, b: 6.5, a: 6, by_hr: true, separation_note: expect.stringContaining("Half a day") });
  });
});
