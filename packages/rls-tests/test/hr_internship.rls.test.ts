import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Row 109: internship terms and transitions. Fictional company and people only.
type Json = Record<string, any>;

describe("row 109: internships", () => {
  const db = new RlsTestDatabase();
  const co = randomUUID();
  const U = { hr: randomUUID(), hr2: randomUUID(), fin: randomUUID(), ceo: randomUUID(), sup: randomUUID(), intern: randomUUID(), other: randomUUID() };
  const supervisor = randomUUID();
  const plain = randomUUID();
  const admin = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
  const rpc = async (user: string, expr: string, params: unknown[] = []) => ((await as(user, `select ${expr} as v`, params)).rows[0] as Json).v as Json;
  const day = async (offset: number) => (await admin(`select (leave_local_today('AE') + ${offset})::text as d`))[0]!.d as string;

  let n = 0;
  async function intern(o: { paid?: boolean; end?: number; account?: string } = {}) {
    const id = randomUUID();
    n++;
    await as(U.hr, `insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_type, manager_id) values ($1,$2,'AE','Intern',$3,$4,'intern',$5)`,
      [id, co, `Case${n}`, await day(-60), supervisor]);
    await rpc(U.hr, `ic_register($1,$2,$3,$4,'full_time')`, [id, await day(-60), await day(o.end ?? 10), o.paid ?? true]);
    if (o.paid ?? true) await as(U.hr, `insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ($1,$2,3000,'AED',$3)`, [id, await day(-60), U.hr]);
    if (o.account) await admin(`update employees set user_id = '${o.account}' where id = '${id}'`);
    return id;
  }

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional Intern Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${co}'), ('${U.hr2}', 'hr_admin', '${co}'), ('${U.fin}', 'finance', '${co}');
      insert into user_roles (user_id, role) values ('${U.ceo}', 'ceo');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, user_id) values ('${supervisor}', 'SUP1', '${co}', 'AE', 'Sam', 'Supervisor', '2022-01-01', '${U.sup}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${plain}', 'PLN1', '${co}', 'AE', 'Pat', 'Plain', '2022-01-01');
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('AE', 'leave_rules', 92, '2020-01-01', 'active', '{"deduction_mode":"calendarDays"}', '${U.hr}');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, c.code, c.code, 'annual_grant' from policy_versions, (values ('annual'), ('unpaid')) c(code) where version_no = 92;`);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("registers with a supervisor and an end date; nothing is inferred and existing staff are not reclassified", async () => {
    await expect(as(U.hr, `insert into employees (company_id, country_code, first_name, last_name, hire_date, employment_type) values ($1,'AE','No','Supervisor','2026-01-01','intern')`, [co])).rejects.toThrow(/supervisor/);
    await expect(as(U.hr, `update employees set employment_type = 'intern' where id = $1`, [supervisor])).rejects.toThrow(/not reclassified/);
    const e = await intern();
    await expect(rpc(U.hr, `ic_register($1,$2,null,true,'full_time')`, [e, await day(-60)])).rejects.toThrow(/end date/);
    await expect(rpc(U.hr, `ic_register($1,$2,$3,false,'part_time')`, [e, await day(-60), await day(40)])).rejects.toThrow(/already active/);
    await expect(as(U.hr, `update employees set manager_id = $1 where id = $2`, [e, plain])).rejects.toThrow(/intern cannot be/);
    await expect(as(U.hr, `update employees set employment_type = 'full_time' where id = $1`, [e])).rejects.toThrow(/conversion/);
    await expect(rpc(U.fin, `ic_register($1,$2,$3,true,'full_time')`, [e, await day(-60), await day(10)])).rejects.toThrow(/not permitted/);
    const view = await rpc(U.sup, `ic_view($1)`, [e]);
    expect([view.intern, view.viewer.supervisor, view.stipend, view.terms[0].paid]).toEqual([true, true, null, true]);
  });

  it("refuses salary advances and loans on every path, discretionary leave and business roles; earlier records stay", async () => {
    const e = await intern({ account: U.intern });
    for (const type of ["loan", "cash_advance"]) {
      await expect(as(U.hr, `insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ($1,$2,100,'AED',current_date,$3)`, [e, type, U.hr])).rejects.toThrow(/Interns cannot have/);
      await expect(admin(`insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${e}','${type}',100,'AED',current_date,'${U.hr}')`)).rejects.toThrow(/Interns cannot have/);
    }
    await expect(admin(`insert into user_roles (user_id, role, company_id) values ('${U.intern}', 'finance', '${co}')`)).rejects.toThrow(/business role/);
    await expect(rpc(U.intern, `submit_leave_request('annual',$1::date,$1::date,false,false,1,'Fictional')`, [await day(3)])).rejects.toThrow(/no paid Annual Leave/);
    await expect(admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}','annual',current_date,'accrual',2,'${U.hr}')`)).rejects.toThrow(/No Annual Leave/);
    await rpc(U.intern, `submit_leave_request('unpaid',$1::date,$1::date,false,false,1,'Fictional')`, [await day(3)]);
    expect((await admin(`select count(*)::int as n from employee_loans where employee_id = '${e}'`))[0]!.n).toBe(0);
  });

  it("an unpaid internship takes no pay record; a paid one without a stipend is named, not shown as zero", async () => {
    const e = await intern({ paid: false });
    await expect(as(U.hr, `insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ($1,$2,1000,'AED',$3)`, [e, await day(-1), U.hr])).rejects.toThrow(/unpaid internship/);
    const id = randomUUID();
    await as(U.hr, `insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_type, manager_id) values ($1,$2,'AE','Paid','NoStipend',$3,'intern',$4)`, [id, co, await day(-5), supervisor]);
    expect((await rpc(U.hr, `ic_view($1)`, [id])).issues).toEqual(["terms_missing"]);
    await rpc(U.hr, `ic_register($1,$2,$3,true,'flexible')`, [id, await day(-5), await day(60)]);
    expect((await rpc(U.hr, `ic_view($1)`, [id])).issues).toEqual(["stipend_missing"]);
  });

  it("expiry ends the intern's own access without ending employment; an extension restores it only on request", async () => {
    const account = U.other;
    const e = await intern({ end: -1, account });
    const self = async () => (await rpc(account, `current_employee_id()::text`)) as unknown as string | null;
    expect(await self()).toBeNull();
    expect((await admin(`select employment_status from employees where id = '${e}'`))[0]!.employment_status).toBe("active");
    const queue = (await rpc(U.hr, `ic_queue()`)) as unknown as Json[];
    expect(queue.filter((q) => q.employee_id === e).map((q) => q.kind)).toEqual(["expired"]);
    expect(((await rpc(U.fin, `ic_queue()`)) as unknown as Json[]).filter((q) => q.employee_id === e)).toEqual([]);
    const first = (await admin(`select ic_process_due() as v`))[0]!.v;
    const again = (await admin(`select ic_process_due() as v`))[0]!.v;
    expect([first.expired_notified, again.expired_notified]).toEqual([1, 0]);
    await expect(rpc(U.hr, `ic_amend($1,1,$2,true,'full_time','Extended by agreement')`, [e, await day(20)])).rejects.toThrow(/Restore access/);
    await rpc(U.hr, `ic_amend($1,1,$2,true,'full_time','Extended by agreement',p_restore_access => true)`, [e, await day(20)]);
    expect(await self()).toBe(e);
    await expect(rpc(U.hr2, `ic_amend($1,1,$2,true,'full_time','A stale second change')`, [e, await day(30)])).rejects.toThrow(/changed since/);
    const stages = async () => ((await rpc(U.hr, `ic_queue()`)) as unknown as Json[]).filter((q) => q.employee_id === e).map((q) => [q.kind, q.stage]);
    expect(await stages()).toEqual([["expiring", 30]]);
    await rpc(U.hr, `ic_amend($1,2,$2,true,'full_time','Shorter after all')`, [e, await day(3)]);
    expect(await stages()).toEqual([["expiring", 3]]);
    // an unrelated suspension is not lifted by an extension
    await admin(`update profiles set account_status = 'deactivated', is_active = false where id = '${account}'`);
    await rpc(U.hr, `ic_amend($1,3,$2,true,'full_time','Longer again')`, [e, await day(14)]);
    expect(await self()).toBeNull();
    await admin(`update profiles set account_status = 'active', is_active = true where id = '${account}'`);
    await admin(`update employees set user_id = null where id = '${e}'`);
  });

  it("keeps ordinary attendance and its correction, and Recovery earned and used, like any employee", async () => {
    const e = await intern({ account: U.other });
    const at = await day(-1);
    await as(U.hr, `insert into attendance_records (employee_id, work_date, clock_in, clock_out, hours_worked, status, source) values ($1,$2,$2::date + time '05:00',$2::date + time '12:00',7,'present','manual')`, [e, at]);
    const correct = `update attendance_records set clock_out = $2::date + time '13:00', hours_worked = 8 where employee_id = $1 and work_date = $2`;
    await expect(as(U.hr, correct, [e, at])).rejects.toThrow(/Give the reason/);
    await db.asUserCommit(U.hr, async (q) => { await q(`select set_config('enginious.attendance_reason', 'Left an hour later', true)`); await q(correct, [e, at]); });
    await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${e}', '${at}', 'earned', 1, 'manual', '${await day(90)}', '${U.hr}'), ('${e}', '${at}', 'redeemed', -0.5, 'manual', null, '${U.hr}')`);
    const report = async (key: string) => (await rpc(U.other, `rpt_report($1,$2,$3)`, [key, await day(-30), await day(1)])) as Json;
    expect(((await report("attendance")).rows as Json[]).map((x) => Number(x.hours))).toEqual([8]);
    expect(((await report("recovery")).rows as Json[]).map((x) => Number(x.days)).sort()).toEqual([-0.5, 1]);
  });

  it("converts continuously: one identity, approved by an independent executive, once, with Recovery and number kept", async () => {
    const e = await intern();
    const number = (await admin(`select employee_number from employees where id = '${e}'`))[0]!.employee_number;
    await expect(rpc(U.hr, `ic_recommend($1,'convert','Strong work')`, [e])).rejects.toThrow(/supervisor/);
    await rpc(U.sup, `ic_recommend($1,'convert','Strong work all term')`, [e]);
    const prepare = (rev: number, eff: string) => rpc(U.hr, `ic_prepare_conversion($1,$2,$3,'full_time','permanent',null,'Analyst',8000,500,'aed','3')`, [e, rev, eff]);
    await expect(prepare(1, await day(40))).rejects.toThrow(/extend the internship first/);
    const c = await prepare(1, await day(0));
    await expect(rpc(U.hr, `ic_decide_conversion($1,$2,'approve')`, [c.case_id, c.rev])).rejects.toThrow(/eligible CEO or CTO/);
    await rpc(U.ceo, `ic_decide_conversion($1,$2,'return','Check the salary')`, [c.case_id, c.rev]);
    const c2 = await prepare(c.rev + 1, await day(0));
    expect(await rpc(U.ceo, `ic_decide_conversion($1,$2,'approve')`, [c2.case_id, c2.rev])).toMatchObject({ status: "applied" });
    expect(await rpc(U.ceo, `ic_decide_conversion($1,$2,'approve')`, [c2.case_id, c2.rev])).toMatchObject({ replayed: true });
    const row = (await admin(`select employee_number, employment_type, job_title, hire_date = leave_local_today('AE') - 60 as kept_hire, employment_start_date = leave_local_today('AE') as starts_today from employees where id = '${e}'`))[0]!;
    expect(row).toEqual({ employee_number: number, employment_type: "full_time", job_title: "Analyst", kept_hire: true, starts_today: true });
    expect(await admin(`select base_salary::int as s, is_current from compensation_details where employee_id = '${e}' order by effective_from`)).toEqual([{ s: 3000, is_current: false }, { s: 8000, is_current: true }]);
    expect((await admin(`select probation_choice, contract_type from employment_contracts where employee_id = '${e}' and is_current`))).toEqual([{ probation_choice: "3", contract_type: "permanent" }]);
    expect((await admin(`select status from internship_terms where employee_id = '${e}'`)).map((t) => t.status)).toEqual(["converted"]);
    // Annual Leave now works, and a loan is allowed again, but not one dated inside the internship
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}','annual',leave_local_today('AE'),'accrual',1,'${U.hr}')`);
    await expect(as(U.hr, `insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ($1,'loan',100,'AED',$2,$3)`, [e, await day(-10), U.hr])).rejects.toThrow(/Interns cannot have/);
    await as(U.hr, `insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ($1,'loan',100,'AED',$2,$3)`, [e, await day(0), U.hr]);
  });

  it("completion uses the existing end of employment; the certificate facts are verified and nothing is paid out", async () => {
    const e = await intern({ end: -2 });
    await expect(rpc(U.hr, `ic_certificate_facts($1)`, [e])).rejects.toThrow(/completed or converted/);
    const contract = (await admin(`select id from employment_contracts where employee_id = '${e}' and is_current`))[0]!.id;
    await rpc(U.hr, `lc_open_non_renewal($1,$2,'Internship completed, not extended')`, [e, contract]);
    const step = async (sql: string, extra: unknown[] = []) => {
      const c = ((await rpc(U.hr, `lc_cases($1)`, [e])) as unknown as Json[])[0]!;
      await rpc(U.hr, sql, [c.id, c.rev, ...extra]);
    };
    const last = await day(-2);
    await step(`lc_save_terms($1,$2,$3,$3,$3,null,0,'Internship ends on its agreed date',null,'[]'::jsonb)`, [last]);
    await step(`lc_record_communication($1,$2,'external','The internship ends on its agreed date','Email of the agreed date')`);
    await step(`lc_schedule($1,$2)`);
    expect((await admin(`select status from internship_terms where employee_id = '${e}'`))[0]!.status).toBe("completed");
    const moved = (await rpc(U.hr, `rpt_report('movements',$1,$2,$3::jsonb)`, [await day(-90), await day(30), JSON.stringify({ employee: e })])) as Json;
    expect((moved.rows as Json[]).map((x) => x.movement)).toEqual(["Joined", "Internship completed"]);
    expect(await rpc(U.hr, `ic_certificate_facts($1)`, [e])).toMatchObject({ start_date: await day(-60), end_date: await day(-2) });
    const x = await rpc(U.hr, `ic_recovery_exception($1,1.5,'Event weekend agreed with the supervisor')`, [e]);
    await expect(rpc(U.hr, `ic_recovery_exception_verify($1,'ok')`, [x.id])).rejects.toThrow(/Finance/);
    await rpc(U.fin, `ic_recovery_exception_verify($1,'Agreed')`, [x.id]);
    expect((await admin(`select count(*)::int as n from payroll_export_lines where employee_id = '${e}'`))[0]!.n).toBe(0);
  });

  it("payroll: unpaid is named, a paid intern is a stipend line, unpaid leave and a mid-month conversion go to Finance, never a double charge", async () => {
    const unpaid = await intern({ paid: false, end: 40 });
    const paid = await intern({ end: 40 });
    const today = (await admin(`select extract(year from leave_local_today('AE'))::int as y, extract(month from leave_local_today('AE'))::int as m`))[0]!;
    const run = (await as(U.hr, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ($1,$2,$3,$4) returning id`, [co, today.m, today.y, U.hr])).rows[0]!.id as string;
    await as(U.hr, `select count(*) from generate_payroll_export_lines($1)`, [run]);
    const row = async (e: string) => (await admin(`select outcome, reason_codes from payroll_run_inclusions where run_id = '${run}' and employee_id = '${e}'`))[0]!;
    expect(await row(unpaid)).toEqual({ outcome: "excluded", reason_codes: ["unpaid_internship"] });
    expect(await row(paid)).toEqual({ outcome: "included", reason_codes: ["in_force_whole_period"] });
    expect(await admin(`select pay_category, amount::int as a from payroll_export_lines where run_id = '${run}' and employee_id = '${paid}'`)).toEqual([{ pay_category: "stipend", a: 3000 }]);
    await expect(as(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values ($1,$2,'other_allowance',500,'AED','Salary advance',true,$3)`, [run, paid, U.fin])).rejects.toThrow(/advance or a loan/);
    await rpc(U.intern, `current_employee_id()`).catch(() => null);
    await admin(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, reason) values ('${paid}','unpaid',leave_local_today('AE'),leave_local_today('AE'),1,'approved','Fictional')`);
    await rpc(U.hr, `payroll_refresh_run_inclusions($1)`, [run]);
    expect((await row(paid)).reason_codes).toEqual(["unpaid_leave_for_stipend"]);
  });

  /** A conversion recorded through the real steps, then moved to fixed June 2026 dates so that the month split never depends on today. */
  async function converted(paid: boolean, on: string) {
    const id = await intern({ paid, end: 40 });
    await rpc(U.sup, `ic_recommend($1,'convert','Strong work all term')`, [id]);
    const c = await rpc(U.hr, `ic_prepare_conversion($1,1,$2,'full_time','permanent',null,null,8000,0,'AED','none')`, [id, await day(0)]);
    await rpc(U.ceo, `ic_decide_conversion($1,$2,'approve')`, [c.case_id, c.rev]);
    await admin(`set session_replication_role = replica;
      update internship_terms set start_date = '2026-01-01', closed_on = '${on}', end_date = '2026-07-31' where employee_id = '${id}';
      update employees set hire_date = '2026-01-01', employment_start_date = '${on}' where id = '${id}';
      update compensation_details set effective_from = case when base_salary = 8000 then date '${on}' else date '2026-01-01' end, effective_to = case when base_salary = 8000 then null else date '${on}' - 1 end where employee_id = '${id}';
      set session_replication_role = origin;`);
    return id;
  }

  it("payroll: a mid-month conversion pays each portion only as agreed: stipend and salary for a paid intern, salary only for an unpaid one, nothing to split on the 1st", async () => {
    const paid = await converted(true, "2026-06-15");
    const unpaid = await converted(false, "2026-06-15");
    const firstDay = await converted(true, "2026-06-01");
    const run = (await as(U.hr, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ($1,6,2026,$2) returning id`, [co, U.hr])).rows[0]!.id as string;
    await as(U.hr, `select count(*) from generate_payroll_export_lines($1)`, [run]);
    const row = async (e: string) => (await admin(`select outcome, reason_codes from payroll_run_inclusions where run_id = '${run}' and employee_id = '${e}'`))[0]!;
    const lines = (e: string) => admin(`select pay_category, amount::int as a from payroll_export_lines where run_id = '${run}' and employee_id = '${e}' order by a`);
    expect(await row(paid)).toMatchObject({ outcome: "needs_review", reason_codes: expect.arrayContaining(["converted_during_period"]) });
    expect((await row(unpaid)).reason_codes).toContain("converted_from_unpaid_internship");
    expect((await row(unpaid)).reason_codes).not.toContain("converted_during_period");
    expect((await row(firstDay)).reason_codes.filter((c: string) => c.startsWith("converted"))).toEqual([]);
    expect((await lines(firstDay)).map((l) => l.pay_category)).toEqual(["salary"]);

    const split = (e: string) => rpc(U.fin, `payroll_decide_conversion_split($1,$2,1500,4000,'Half a month each')`, [run, e]);
    await split(paid);
    expect(await split(paid)).toBe("already");
    expect(await lines(paid)).toEqual([{ pay_category: "stipend", a: 1500 }, { pay_category: "salary", a: 4000 }]);
    await rpc(U.fin, `payroll_record_review_decision($1,$2,'no_salary_line',null,'Paid outside this run')`, [run, paid]);
    expect(await lines(paid)).toEqual([]);

    await expect(split(unpaid)).rejects.toThrow(/no conversion from a paid internship/);
    await expect(split(firstDay)).rejects.toThrow(/no conversion from a paid internship|not waiting/);
    await expect(admin(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, pay_category, created_by) values ('${run}','${unpaid}','basic_salary',100,'AED','Stipend',true,'stipend','${U.fin}')`)).rejects.toThrow(/unpaid/);
    await rpc(U.fin, `payroll_record_review_decision($1,$2,'pay_amount',4000,'Salary from the 15th')`, [run, unpaid]);
    await rpc(U.fin, `payroll_record_review_decision($1,$2,'pay_amount',4000,'Salary from the 15th')`, [run, unpaid]);
    expect(await lines(unpaid)).toEqual([{ pay_category: "salary", a: 4000 }]);
  });

  it("the daily run reports one success and one failure as they are, keeps the failed one visible, and a retry applies it once", async () => {
    const ready = async () => {
      const id = await intern({ end: 40 });
      await rpc(U.sup, `ic_recommend($1,'convert','Strong work all term')`, [id]);
      const c = await rpc(U.hr, `ic_prepare_conversion($1,1,$2,'full_time','permanent',null,null,8000,0,'AED','none')`, [id, await day(1)]);
      await rpc(U.ceo, `ic_decide_conversion($1,$2,'approve')`, [c.case_id, c.rev]);
      await admin(`update internship_cases set effective_date = leave_local_today('AE') where id = '${c.case_id}'`);
      return { id, caseId: c.case_id as string };
    };
    const ok = await ready();
    const bad = await ready();
    const worse = await ready();
    await admin(`create function test_block() returns trigger language plpgsql as $f$ begin if new.employee_id in ('${bad.id}','${worse.id}') then raise exception 'fictional blocker' using errcode = '23514'; end if; return new; end $f$;
      create trigger test_block before insert on employee_career_events for each row execute function test_block();`);
    const facts = async (e: string) => (await admin(`select e.employment_type as t, (select count(*)::int from employment_contracts k where k.employee_id = e.id) as contracts,
      (select count(*)::int from employee_career_events v where v.employee_id = e.id) as pay, (select count(*)::int from internship_events v where v.employee_id = e.id and v.kind = 'conversion_failed') as noted,
      (select count(*)::int from notifications n where n.type = 'internship_conversion_failed' and n.payload ->> 'employee_id' = e.id::text and n.user_id = '${U.hr}') as told from employees e where e.id = '${e}'`))[0]!;
    const before = await facts(bad.id);
    const job = async () => (await admin(`select ic_process_due() as v`))[0]!.v as Json;
    const first = await job();
    expect(first.conversions_applied).toBe(1);
    expect(first.failures.map((f: Json) => [f.case_id, f.sqlstate]).sort()).toEqual([[bad.caseId, "23514"], [worse.caseId, "23514"]].sort());
    expect(JSON.stringify(first)).not.toContain("fictional blocker");
    const second = await job();
    expect([second.conversions_applied, second.failures.length]).toEqual([0, 2]);
    expect(await facts(bad.id)).toEqual({ ...before, noted: 1, told: 1 });
    const queue = (await rpc(U.hr, `ic_queue()`)) as unknown as Json[];
    expect(queue.filter((q) => q.kind === "conversion_failed").map((q) => q.employee_id).sort()).toEqual([bad.id, worse.id].sort());
    expect((await rpc(U.hr, `ic_view($1)`, [bad.id])).apply_failed).toBe(true);
    expect(await rpc(U.hr, `ic_retry_conversion($1)`, [bad.caseId])).toMatchObject({ status: "failed" });
    await expect(rpc(U.fin, `ic_retry_conversion($1)`, [bad.caseId])).rejects.toThrow(/not permitted/);
    const rev = (await rpc(U.hr, `ic_view($1)`, [worse.id])).case.rev;
    await rpc(U.hr, `ic_return_conversion($1,$2,'The salary record needs correcting')`, [worse.caseId, rev]);
    expect((await rpc(U.hr, `ic_view($1)`, [worse.id])).case.status).toBe("returned");
    await admin(`drop trigger test_block on employee_career_events; drop function test_block();`);
    expect(await rpc(U.hr, `ic_retry_conversion($1)`, [bad.caseId])).toMatchObject({ status: "applied", replayed: false });
    expect(await rpc(U.hr, `ic_retry_conversion($1)`, [bad.caseId])).toMatchObject({ status: "applied", replayed: true });
    expect((await job()).conversions_applied).toBe(0);
    expect(await facts(bad.id)).toEqual({ t: "full_time", contracts: before.contracts + 1, pay: before.pay + 1, noted: 1, told: 1 });
    expect((await facts(ok.id)).t).toBe("full_time");
  });

  it("a change of terms is compared in full, and paid or unpaid is refused once it could reprice a month; the next save still works", async () => {
    const e = await intern({ paid: true, end: 40 });
    const amend = (version: number, paid: boolean, o: { note?: string; exceptional?: boolean; mandatory?: boolean } = {}) =>
      rpc(U.hr, `ic_amend($1,$2,$3,$4,'full_time','Fictional reason',$5,$6,$7)`, [e, version, day40, paid, o.note ?? null, o.exceptional ?? false, o.mandatory ?? false]);
    const day40 = await day(40);
    const snapshot = () => admin(`select (select count(*)::int from internship_terms where employee_id = '${e}') as versions, (select count(*)::int from employment_contracts where employee_id = '${e}') as contracts`);
    const before = await snapshot();
    await expect(amend(1, false)).rejects.toThrow(/cannot be changed once the internship has started/);
    expect(await snapshot()).toEqual(before);
    expect(await amend(1, true, { note: "Three days a week" })).toMatchObject({ replayed: false, version: 2 });
    expect(await amend(1, true, { note: "Three days a week" })).toMatchObject({ replayed: true });
    for (const other of [{ note: "Two days a week" }, { note: "Three days a week", exceptional: true }, { note: "Three days a week", mandatory: true }]) await expect(amend(1, true, other)).rejects.toThrow(/changed since/);
    const register = (note: string | null, exceptional: boolean) => rpc(U.hr, `ic_register($1,$2,$3,true,'full_time',$4,$5)`, [e, start, day40, note, exceptional]);
    const start = await day(-60);
    expect(await register("Three days a week", false)).toMatchObject({ replayed: true });
    await expect(register("Three days a week", true)).rejects.toThrow(/already active/);
    await expect(register(null, false)).rejects.toThrow(/already active/);
    // before it starts, and with nothing priced yet, the choice can still be corrected
    const later = randomUUID();
    await as(U.hr, `insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_type, manager_id) values ($1,$2,'AE','Intern','Later',$3,'intern',$4)`, [later, co, await day(5), supervisor]);
    await rpc(U.hr, `ic_register($1,$2,$3,true,'full_time')`, [later, await day(5), await day(60)]);
    expect(await rpc(U.hr, `ic_amend($1,1,$2,false,'full_time','Agreed before the start')`, [later, await day(60)])).toMatchObject({ version: 2 });
  });
});
