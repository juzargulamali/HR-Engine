import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Row 111: the ten reports, their scope, downloads and the payroll statement release. Fictional companies and people only.
type Json = Record<string, any>;
const REPORTS = ["directory", "leave", "recovery", "attendance", "payroll", "reimbursements", "loans", "internship", "movements", "summary"] as const;

describe("row 111: reports and statements", () => {
  const db = new RlsTestDatabase();
  const co = randomUUID();
  const co2 = randomUUID();
  const U = Object.fromEntries(["hr", "hrOther", "fin", "fin2", "founder", "countryCto", "admin", "mgr", "emp", "peer", "other"].map((k) => [k, randomUUID()])) as Record<string, string>;
  const E = { mgr: randomUUID(), emp: randomUUID(), peer: randomUUID(), other: randomUUID(), fin: randomUUID() };
  const admin = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
  const rpc = async (user: string, expr: string, params: unknown[] = []) => ((await as(user, `select ${expr} as v`, params)).rows[0] as Json).v as Json;
  const report = (user: string, key: string, filters: Json = {}, format = "screen", limit = 200, offset = 0, from = "2026-01-01", to = "2027-12-31") =>
    rpc(user, `rpt_report($1,$6,$7,$2::jsonb,$3,$4,$5)`, [key, JSON.stringify(filters), format, limit, offset, from, to]);
  const names = (r: Json) => [...new Set((r.rows as Json[]).map((x) => x.name as string))].sort();
  let run = "";

  beforeAll(async () => {
    await db.setup();
    const person = (id: string, n: string, company: string, user: string | null, manager: string | null) =>
      `('${id}', '${n.toUpperCase()}1', '${company}', 'AE', '${n}', 'Person', '2025-01-01', ${user ? `'${user}'` : "null"}, ${manager ? `'${manager}'` : "null"})`;
    await db.seed(`
      insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional North Co', 'AE', 'AED'), ('${co2}', 'Fictional South Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${co}'), ('${U.hrOther}', 'hr_admin', '${co2}'), ('${U.fin}', 'finance', '${co}'), ('${U.fin2}', 'finance', '${co}'), ('${U.countryCto}', 'cto', '${co}');
      insert into user_roles (user_id, role) values ('${U.founder}', 'ceo'), ('${U.admin}', 'sys_admin');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, user_id, manager_id) values
        ${person(E.mgr, "Mira", co, U.mgr!, null)}, ${person(E.emp, "Eli", co, U.emp!, E.mgr)}, ${person(E.peer, "Pia", co, U.peer!, null)}, ${person(E.other, "Otto", co2, U.other!, null)}, ${person(E.fin, "Fay", co, U.fin!, null)};
      insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${E.emp}', '2025-01-01', 5000, 'AED', '${U.hr}'), ('${E.fin}', '2025-01-01', 9000, 'AED', '${U.hr}'), ('${E.other}', '2025-01-01', 700, 'USD', '${U.hrOther}');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values
        ('${E.emp}', 'annual', '2025-12-31', 'accrual', 10, '${U.hr}'), ('${E.emp}', 'annual', '2026-02-01', 'accrual', 2, '${U.hr}'), ('${E.emp}', 'annual', '2026-03-01', 'deduction', -1.5, '${U.hr}'), ('${E.emp}', 'annual', '2026-04-01', 'reversal', 0.5, '${U.hr}');
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${E.emp}', '2026-03-01', 'earned', 2, 'manual', '2030-01-01', '${U.hr}'), ('${E.emp}', '2026-04-01', 'redeemed', -0.5, 'manual', null, '${U.hr}');
      insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${E.emp}', 'loan', 300, 'AED', '2026-05-01', '${U.hr}');
      insert into attendance_records (employee_id, work_date, clock_in, clock_out, hours_worked, status, source, work_mode) values ('${E.emp}', '2026-06-01', '2026-06-01 05:00+00', '2026-06-01 13:00+00', 8, 'present', 'manual', 'work_from_home');`);
    for (let i = 1; i <= 34; i++) {
      const claim = randomUUID();
      await db.seed(`insert into reimbursement_claims (id, employee_id, claim_date, currency) values ('${claim}', '${E.emp}', date '2026-01-01' + ${i}, 'AED');
        insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${claim}', 1, date '2026-01-01' + ${i}, 'travel', ${i});
        update reimbursement_claims set status = '${i === 1 ? "rejected" : i === 2 ? "submitted" : "approved"}' where id = '${claim}'`);
    }
    run = (await as(U.hr!, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ($1,6,2026,$2) returning id`, [co, U.hr])).rows[0]!.id as string;
    await as(U.hr!, `select count(*) from generate_payroll_export_lines($1)`, [run]);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("shows each role only what the matrix gives it; a system administrator, a peer and another company get nothing", async () => {
    for (const r of REPORTS) expect((await report(U.admin!, r)).rows, `admin ${r}`).toEqual([]);
    expect(names(await report(U.emp!, "directory"))).toEqual(["Eli Person"]);
    expect(names(await report(U.mgr!, "directory"))).toEqual(["Eli Person", "Mira Person"]);
    expect(names(await report(U.hr!, "directory"))).toEqual(["Eli Person", "Fay Person", "Mira Person", "Pia Person"]);
    expect(names(await report(U.hrOther!, "directory"))).toEqual(["Otto Person"]);
    expect(names(await report(U.countryCto!, "directory"))).not.toContain("Otto Person");
    expect(names(await report(U.founder!, "directory"))).toContain("Otto Person");
    expect(names(await report(U.peer!, "leave"))).toEqual([]);
    // team access has no pay, loans or summary
    for (const r of ["payroll", "loans", "summary"]) expect(names(await report(U.mgr!, r)), r).not.toContain("Eli Person");
    expect((await report(U.emp!, "movements")).rows).toEqual([]);
    expect(names(await report(U.mgr!, "reimbursements"))).toEqual(["Eli Person"]);
    expect(((await rpc(U.admin!, `rpt_options()`)) as Json).reports).toBeNull();
    expect((((await rpc(U.mgr!, `rpt_options()`)) as Json).reports as Json[]).map((x) => x.key)).not.toContain("summary");
    // where the screen can hold more than the file, the options say so
    const limited = async (user: string) => (((await rpc(user, `rpt_options()`)) as Json).reports as Json[]).filter((x) => x.download && x.limited).map((x) => x.key);
    expect(await limited(U.mgr!)).toContain("recovery");
    expect(await limited(U.founder!)).toEqual([]);
  });

  it("adds up: leave opening and movements to closing, recovery remaining, all pages against the totals, unknown loan balances left unknown", async () => {
    const leave = (await report(U.hr!, "leave", { employee: E.emp })).rows[0];
    expect([leave.opening, leave.accrued, leave.taken, leave.returned, leave.closing].map(Number)).toEqual([10, 2, 1.5, 0.5, 11]);
    const rec = (await report(U.emp!, "recovery")).rows as Json[];
    expect(rec.map((r) => [r.entry, Number(r.days), r.remaining === null ? null : Number(r.remaining)])).toEqual([["Earned", 2, 1.5], ["Redeemed", -0.5, null]]);
    const first = await report(U.hr!, "reimbursements", {}, "screen", 30, 0);
    const second = await report(U.hr!, "reimbursements", {}, "screen", 30, 30);
    expect([first.total_rows, first.rows.length, second.rows.length]).toEqual([34, 30, 4]);
    expect(new Set([...first.rows, ...second.rows].map((r: Json) => r.date)).size).toBe(34);
    // 34 claims of 1..34 (595): number 1 was rejected, number 2 is waiting, the other 32 are approved (592) and none is on a payroll run yet
    const byGroup = (r: Json) => Object.fromEntries((r.totals as Json[]).map((t) => [`${t.currency} ${t.group}`, Number(t.values.amount)]));
    const expected = { "AED approved, not yet on an approved payroll run": 592, "AED waiting for a decision": 2, "AED rejected, not payable": 1 };
    expect([byGroup(first), byGroup(second)]).toEqual([expected, expected]); // every page carries the totals of all rows
    expect([592 + 2 + 1, (first.totals as Json[]).filter((t) => !t.pending).length]).toEqual([595, 2]);
    const loans = (await report(U.fin!, "loans")).rows[0];
    expect([Number(loans.new), loans.repaid, loans.outstanding]).toEqual([300, null, null]);
    const att = (await report(U.mgr!, "attendance")).rows[0];
    expect([att.clock_in, att.clock_out, Number(att.hours), att.mode]).toEqual(["09:00", "17:00", 8, "work from home"]);
    const empty = await rpc(U.hr!, `rpt_report('leave','2020-01-01','2020-02-01')`);
    expect([empty.total_rows, empty.rows]).toEqual([0, []]);
    expect((await report(U.hr!, "summary")).rows.filter((r: Json) => r.section === "Payroll")).toEqual([]);
    expect((await report(U.founder!, "summary")).rows.filter((r: Json) => r.section === "Payroll").length).toBeGreaterThan(0);
  });

  it("keeps each claim status, currency and payroll run state in its own total", async () => {
    await db.seed(`begin; set local session_replication_role = replica;
      insert into reimbursement_claims (id, employee_id, claim_date, currency, status) values
        ('10000000-0000-4000-8000-000000000001', '${E.emp}', '2028-01-05', 'USD', 'approved'), ('10000000-0000-4000-8000-000000000002', '${E.emp}', '2028-01-06', 'USD', 'approved'),
        ('10000000-0000-4000-8000-000000000003', '${E.emp}', '2028-01-07', 'USD', 'cancelled'), ('10000000-0000-4000-8000-000000000004', '${E.emp}', '2028-01-08', 'AED', 'draft');
      insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) select id, 1, claim_date, 'travel', case right(id::text, 1) when '1' then 40 when '2' then 25 when '3' then 9 else 3 end
        from reimbursement_claims where claim_date >= '2028-01-01';
      update reimbursement_claims c set total_amount = (select sum(l.amount) from reimbursement_claim_lines l where l.claim_id = c.id) where c.claim_date >= '2028-01-01';
      update payroll_export_runs set status = 'approved' where id = '${run}';
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id)
        values ('${run}', '${E.emp}', 'reimbursement', 40, 'USD', 'reimbursement_claim', '10000000-0000-4000-8000-000000000001');
      set local session_replication_role = origin; commit;`);
    const r = (await report(U.hr!, "reimbursements", {}, "screen", 200, 0, "2028-01-01", "2028-01-31")) as Json;
    const rows = Object.fromEntries((r.totals as Json[]).map((t) => [`${t.currency} ${t.group}`, Number(t.values.amount)]));
    expect(rows).toMatchObject({ "USD approved, on an approved payroll run": 40, "USD approved, not yet on an approved payroll run": 25, "USD cancelled, not payable": 9 });
    expect(Object.keys(rows).some((k) => k.startsWith("AED approved"))).toBe(false);


    await db.seed(`set session_replication_role = replica; delete from payroll_export_lines where currency = 'USD' and employee_id = '${E.emp}'; set session_replication_role = origin;`);
    const pay = async (status: string) => {
      await db.seed(`set session_replication_role = replica; update payroll_export_runs set status = '${status}' where id = '${run}'; set session_replication_role = origin;`);
      return ((await report(U.founder!, "payroll", {}, "screen", 200, 0, "2026-06-01", "2026-06-30")) as Json).totals.map((t: Json) => `${t.company} ${t.currency} ${t.group}`).sort();
    };
    expect(await pay("rejected")).toEqual(["Fictional North Co AED rejected run, not payable"]);
    expect(await pay("cancelled")).toEqual(["Fictional North Co AED cancelled run, not payable"]);
    expect(await pay("pending_approval")).toEqual(["Fictional North Co AED not yet approved"]);
    expect(await pay("approved")).toEqual(["Fictional North Co AED approved"]);
    await pay("draft");
  });

  it("limits downloads more tightly than the screen and logs every attempt", async () => {
    const allowed: Record<string, string[]> = { emp: ["leave", "recovery", "attendance", "payroll"], mgr: ["leave", "attendance"], hr: ["directory", "leave", "recovery", "attendance", "internship", "movements", "summary"], fin2: ["payroll", "reimbursements", "loans", "summary"], countryCto: [], admin: [] };
    for (const [who, keys] of Object.entries(allowed)) {
      const got: string[] = [];
      for (const r of REPORTS) {
        const out = await report(U[who]!, r, {}, "excel");
        // a refusal or an empty scope gives nothing
        if (!out.refused && (keys.includes(r) || (out.rows as Json[]).length > 0)) got.push(r);
      }
      expect(got.sort(), who).toEqual([...keys].sort());
    }
    expect(names(await report(U.mgr!, "leave", {}, "excel"))).toEqual(["Eli Person"]);
    expect((await report(U.hr!, "payroll", {}, "print")).refused).toBe(true);
    const log = await admin(`select count(*)::int as n, count(*) filter (where result = 'refused')::int as refused from report_download_log`);
    expect(log[0]!.n).toBeGreaterThan(20);
    expect(log[0]!.refused).toBeGreaterThan(0);
    expect((await as(U.hr!, `select * from report_download_log`)).rows).toEqual([]);
  });

  it("releases an approved statement only explicitly, never one's own, once per version; the employee sees only that", async () => {
    const mine = async (u: string) => (await report(u, "payroll")).rows as Json[];
    expect(await mine(U.emp!)).toEqual([]);
    const state = () => rpc(U.fin!, `payroll_statement_state($1)`, [run]);
    const release = (u: string, v: string, ids: string[] | null = null) => rpc(u, `payroll_release_statements($1,$2,$3::uuid[])`, [run, v, ids]);
    await expect(release(U.fin!, (await state()).version)).rejects.toThrow(/approved/);
    await admin(`alter table payroll_export_runs disable trigger user; update payroll_export_runs set status = 'approved' where id = '${run}'; alter table payroll_export_runs enable trigger user`);
    expect(await mine(U.emp!)).toEqual([]);
    // These fictional staff are long established; without that on record row 115 would hold their statements (covered in payroll_release_hold_and_rehire).
    await admin(`insert into payroll_prior_pay_evidence (employee_id, company_id, period_start, evidence_ref, confirmed_by)
      select f.employee_id, e.company_id, f.period_start, 'Fictional: paid before', '${U.hr}' from _payroll_first_salaries('${run}') f join employees e on e.id = f.employee_id`);
    const version = (await state()).version as string;
    for (const u of [U.hr!, U.countryCto!, U.admin!, U.mgr!, U.hrOther!]) await expect(release(u, version)).rejects.toThrow(/Only Finance/);
    await expect(release(U.fin!, "stale")).rejects.toThrow(/changed since/);
    const [a, b] = await Promise.all([release(U.fin!, version), release(U.fin2!, version)]);
    expect(a.released + b.released).toBe(2);
    expect([a.own_excluded, b.own_excluded]).toEqual([["Fay Person"], []]);
    expect(await release(U.founder!, version)).toMatchObject({ released: 0, already: 2 });
    const seen = await mine(U.emp!);
    expect(seen.map((r) => [r.month, Number(r.total), r.release])).toEqual([["2026-06", 5000 + 592, "Released to you"]]);
    expect(names(await report(U.emp!, "payroll", {}, "pdf"))).toEqual(["Eli Person"]);
    await expect(admin(`update payroll_statement_releases set lines = '[]'`)).rejects.toThrow(/kept as it was/);
    // a later change to the run does not reach the employee until it is released again
    await admin(`alter table payroll_export_lines disable trigger user; update payroll_export_lines set amount = 5100 where run_id = '${run}' and employee_id = '${E.emp}' and component_code = 'basic_salary'; alter table payroll_export_lines enable trigger user`);
    expect(Number((await mine(U.emp!))[0]!.total)).toBe(5592);
    expect((await state()).people.find((p: Json) => p.employee_id === E.emp).state).toBe("changed");
    const full = (await report(U.fin2!, "payroll", { employee: E.emp })).rows[0];
    expect([Number(full.total), full.release]).toEqual([5692, "Changed since release"]);
    expect(await release(U.fin2!, (await state()).version, [E.emp])).toMatchObject({ released: 1 });
    expect(Number((await mine(U.emp!))[0]!.total)).toBe(5692);
    expect((await admin(`select count(*)::int as n from payroll_statement_releases where employee_id = '${E.emp}'`))[0]!.n).toBe(2);
  });

  it("gives the same headcount and payroll totals in the monthly summary as the individual reports", async () => {
    const period = { from: "2026-06-01", to: "2026-06-30" };
    const all = async (key: string) => (await rpc(U.founder!, `rpt_report($1, $2, $3, '{}'::jsonb, 'screen', 200, 0)`, [key, period.from, period.to])) as Json;
    const sums = (rows: Json[], key: (r: Json) => string, value: (r: Json) => number) => rows.reduce((m: Json, r) => ({ ...m, [key(r)]: (m[key(r)] ?? 0) + value(r) }), {});
    const summary = (await all("summary")).rows as Json[];
    const directory = ((await all("directory")).rows as Json[]).filter((r) => r.joined <= period.to);
    const headcount = summary.filter((r) => r.measure === "Headcount at the end of the period" && Number(r.value) > 0);
    expect(sums(headcount, (r) => r.company, (r) => Number(r.value))).toEqual(sums(directory, (r) => r.company, () => 1));
    const payroll = (await all("payroll")).rows as Json[];
    expect(payroll.length).toBeGreaterThan(0);
    const totals = summary.filter((r) => r.section === "Payroll");
    expect(sums(totals, (r) => `${r.company} ${r.currency}`, (r) => Number(r.value))).toEqual(sums(payroll, (r) => `${r.company} ${r.currency}`, (r) => Number(r.total)));
  });
});
