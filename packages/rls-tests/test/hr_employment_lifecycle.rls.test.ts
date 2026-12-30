import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Batch 4 lifecycle: 20270126002000_hr_employment_lifecycle.sql. Fictional companies and people only. Dates sit in the past or far future of any run date.
const FIX = "20270126002000_hr_employment_lifecycle.sql";
const CO = { ae: randomUUID(), sa: randomUUID(), other: randomUUID() };
const U = {
  hr: randomUUID(), hr2: randomUUID(), fin: randomUUID(), mgr: randomUUID(), ceo1: randomUUID(), ceo2: randomUUID(), countryCeo: randomUUID(), companyCto: randomUUID(),
  otherHr: randomUUID(), sys: randomUUID(), emp: randomUUID(), emp2: randomUUID(), emp3: randomUUID(), emp4: randomUUID(), emp5: randomUUID(), emp6: randomUUID(), lead: randomUUID(),
};
type Json = Record<string, any>;

describe("employment lifecycle (row 108)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Json>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async (user: string, sql: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(sql, params))).rows[0] as Json;
  const rpc = async (user: string, expr: string, params: unknown[] = []) => (await call(user, `select ${expr} as v`, params)).v as Json;
  const cases = async (user: string, employee: string | null = null) => (await rpc(user, `lc_cases($1)`, [employee])) as unknown as Json[];
  const one = async (user: string, id: string) => (await cases(user)).find((c) => c.id === id)!;
  const today = async () => (await admin<{ d: string }>(`select leave_local_today('AE')::text as d`))[0]!.d;
  const day = async (offset: number) => (await admin<{ d: string }>(`select (leave_local_today('AE') + ${offset})::text as d`))[0]!.d;

  let n = 0;
  async function person(o: { userId?: string | null; company?: string; country?: string; hire?: string; credit?: number; manager?: string | null } = {}) {
    const id = randomUUID();
    n++;
    const company = o.company ?? CO.ae;
    const country = o.country ?? "AE";
    await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id)
      values ('${id}', ${o.userId ? `'${o.userId}'` : "null"}, 'LC${n}', '${company}', '${country}', 'Fic', 'Life${n}', '${o.hire ?? "2025-01-01"}', 'active', ${o.manager === null ? "null" : `'${o.manager ?? MGR}'`});
      insert into employment_contracts (employee_id, contract_type, start_date, notice_period_days, notice_confirmed, version_no, created_by) values ('${id}', 'permanent', '${o.hire ?? "2025-01-01"}', 45, true, 1, '${U.hr}');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${id}', '2025-01-01', 9000, 'AED', '${U.hr}');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${id}', 'annual', '2025-01-01', 'accrual', ${o.credit ?? 20}, '${U.hr}');`);
    return id;
  }
  const MGR = randomUUID();

  async function booking(e: string, start: string, end: string, days: number, o: { type?: string; annual?: number; recovery?: number } = {}) {
    const id = randomUUID();
    const type = o.type ?? "annual";
    const recovery = o.recovery ?? 0;
    const annual = o.annual ?? (type === "recovery" ? 0 : days - recovery);
    await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, reason) values ('${id}', '${e}', '${type}', '${start}', '${end}', ${days}, 'approved', 'Fictional');
      ${recovery ? `insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${e}', '2025-02-01', 'earned', ${recovery}, 'holiday_worked', '2099-01-01', '${U.hr}');
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${e}', '${start}', 'redeemed', ${-recovery}, 'leave_request', '${id}', '${U.hr}');` : ""}
      ${annual ? `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${e}', 'annual', '${start}', 'deduction', ${-annual}, 'leave_request', '${id}', '${U.hr}');` : ""}`);
    return id;
  }
  const annual = async (e: string) => Number((await admin(`select coalesce(sum(amount_days),0) as n from leave_ledger where employee_id = '${e}' and leave_type_code = 'annual'`))[0]!.n);
  const recoveryBal = async (e: string) => Number((await admin(`select coalesce(sum(days),0) as n from comp_day_ledger where employee_id = '${e}'`))[0]!.n);

  const terms = (user: string, c: Json, last: string, o: Json = {}) =>
    rpc(user, `lc_save_terms($1,$2,$3,$4,$5,null,$6,$7,$8,$9::jsonb)`, [c.id, c.rev, o.noticeStart ?? last, o.worked ?? last, last, o.days ?? 45, "Checked the contract and the country rule", "Hand over the keys",
      JSON.stringify(o.handover ?? [{ item: "Client files", owner: "Manager", due: last }])]);

  // someone with no account agrees in writing, and HR records where it is kept
  const agreed = async (id: string) => {
    const c = await one(U.hr, id);
    await rpc(U.hr, `lc_employee_answer($1,$2,'accepted_externally','Signed copy in the HR file')`, [c.id, c.rev]);
    return one(U.hr, id);
  };

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into auth.users (id, email) values ${[...Object.values(U)].map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional ' || left(id::text, 4) where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency, working_weekdays, week_start_day) values ('AE', 'United Arab Emirates', 'AED', array[1,2,3,4,5], 1), ('SA', 'Saudi Arabia', 'SAR', array[7,1,2,3,4], 7)
        on conflict (code) do update set working_weekdays = excluded.working_weekdays, week_start_day = excluded.week_start_day;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.ae}', 'Fictional Lifecycle Co', 'AE', 'AED'), ('${CO.sa}', 'Fictional Lifecycle KSA', 'SA', 'SAR'), ('${CO.other}', 'Fictional Elsewhere', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.ae}'), ('${U.hr2}', 'hr_admin', '${CO.ae}'), ('${U.fin}', 'finance', '${CO.ae}'), ('${U.mgr}', 'line_manager', '${CO.ae}'),
        ('${U.companyCto}', 'cto', '${CO.ae}'), ('${U.otherHr}', 'hr_admin', '${CO.other}'), ('${U.ceo1}', 'ceo', null), ('${U.ceo2}', 'cto', null), ('${U.sys}', 'sys_admin', null);
      insert into user_roles (user_id, role, country_code) values ('${U.countryCeo}', 'ceo', 'AE');
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('AE', 'leave_rules', 91, '2020-01-01', 'active', '{"deduction_mode":"calendarDays"}', '${U.hr}');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, t, t, 'annual_grant' from policy_versions, unnest(array['annual','recovery']) t where policy_type = 'leave_rules' and version_no = 91;
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status) values ('${MGR}', '${U.mgr}', 'LCM', '${CO.ae}', 'AE', 'Fic', 'Manager', '2024-01-01', 'active');
    `);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("installs twice; case tables have no API access; only the intended functions are callable", async () => {
    await db.applyMigration(FIX);
    expect(await admin(`select 1 from information_schema.role_table_grants where table_name like 'employment_case%' and grantee in ('anon','authenticated','PUBLIC')`)).toEqual([]);
    const open = await admin<{ n: string }>(`select p.proname as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '\\_lc\\_%' and has_function_privilege('authenticated', p.oid, 'execute')`);
    expect(open).toEqual([]);
    for (const t of ["employment_cases", "employment_case_events"]) await expect(call(U.hr, `select * from ${t}`)).rejects.toThrow(/permission denied/);
  });

  it("contract terms: probation months end the day before the same date (month end and leap year), unknown stays unknown, a rehire has none", async () => {
    const end = async (s: string, m: number) => (await admin<{ d: string }>(`select probation_end('${s}', ${m})::text as d`))[0]!.d;
    expect(await end("2027-01-15", 4)).toBe("2027-05-14");
    expect(await end("2027-10-31", 4)).toBe("2028-02-28"); // 29 Feb 2028 is the clamped month end; the day before it
    expect(await end("2027-11-30", 3)).toBe("2028-02-28");
    const e = await person();
    const c = () => admin(`select probation_choice, probation_end_date::text from employment_contracts where employee_id = '${e}' and is_current`);
    expect((await c())[0]).toEqual({ probation_choice: null, probation_end_date: null });
    await admin(`update employment_contracts set probation_choice = '4' where employee_id = '${e}'`);
    expect((await c())[0]).toEqual({ probation_choice: "4", probation_end_date: "2025-04-30" });
    await admin(`update employment_contracts set probation_choice = 'none' where employee_id = '${e}'`);
    expect((await c())[0]).toEqual({ probation_choice: "none", probation_end_date: null });
    await expect(admin(`update employment_contracts set probation_choice = 'custom' where employee_id = '${e}'`)).rejects.toThrow(/last day of the probation/);
  });

  it("closes every older way of ending employment: the old action and a direct call need a ready case", async () => {
    const e = await person();
    const last = await day(30);
    await expect(call(U.hr, `select hr_schedule_exit($1, $2, null, 'Old web build')`, [e, last])).rejects.toThrow(/ended from an exit case/);
    await expect(call(U.hr, `select terminate_employee($1, $2)`, [e, await day(-1)])).rejects.toThrow(/ended from an exit case/);
    await expect(call(U.hr, `update employees set employment_status = 'terminated', termination_date = $2 where id = $1 returning 1`, [e, last])).rejects.toThrow();
    await expect(call(U.hr, `insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, scheduled_by) values ($1, $2, $3, now(), 'Asia/Dubai', 'x', $4) returning 1`, [e, CO.ae, last, U.hr])).rejects.toThrow(/exit case|permission denied|row-level/);
    expect(await admin(`select 1 from employment_exits where employee_id = '${e}'`)).toEqual([]);
  });

  it("resignation: the notice stays on record, changed terms need the employee's agreement to that exact version, and the schedule happens once", async () => {
    const e = await person({ userId: U.emp });
    const proposed = await day(20);
    const later = await day(45);
    const sub = await rpc(U.emp, `lc_submit_resignation($1, null, null)`, [proposed]);
    expect(await rpc(U.emp, `lc_submit_resignation($1, null, null)`, [proposed])).toMatchObject({ id: sub.id }); // double submit
    await expect(rpc(U.emp, `lc_submit_resignation($1, 'another', null)`, [later])).rejects.toThrow(/already an open resignation/);
    expect((await admin(`select user_id from notifications where type = 'exit_case' and payload ->> 'case_id' = '${sub.id}' order by user_id`)).map((r) => r.user_id).sort()).toEqual([U.hr, U.hr2, U.mgr].sort());
    for (const u of [U.otherHr, U.sys, U.fin, U.countryCeo]) expect(await cases(u, e)).toEqual([]);
    let c = await one(U.mgr, sub.id);
    expect(c.viewer).toMatchObject({ manager: true, hr: false, full: false });
    expect(c).not.toHaveProperty("events");

    await expect(rpc(U.mgr, `lc_respond($1,$2,'decline', null, null)`, [c.id, c.rev])).rejects.toThrow(/Give a reason/);
    await rpc(U.mgr, `lc_respond($1,$2,'decline','Handover needs longer', null)`, [c.id, c.rev]);
    await expect(rpc(U.mgr, `lc_respond($1,$2,'accept')`, [c.id, c.rev])).rejects.toThrow(/changed while the page was open/);
    c = await one(U.mgr, sub.id);
    await rpc(U.mgr, `lc_respond($1,$2,'propose','Two more weeks', $3)`, [c.id, c.rev, later]);
    c = await one(U.hr, sub.id);
    expect(c.proposed_last_day).toBe(proposed); // a proposal never replaces the notice
    await expect(terms(U.mgr, c, later)).rejects.toThrow(/Only HR/);
    await terms(U.hr, c, later);
    c = await one(U.hr, sub.id);
    expect(c.not_ready).toMatch(/employee has to accept/);
    expect(c.terms).toMatchObject({ last_day_employed: later, contract_notice_days: 45, contract_notice_confirmed: true, applied_notice_days: 45 });
    await expect(rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev])).rejects.toThrow(/employee has to accept/);
    await expect(call(U.hr, `select hr_schedule_exit($1, $2, null, 'Skipping the employee')`, [e, later])).rejects.toThrow(/employee has to accept/);

    let mine = await one(U.emp, sub.id);
    expect(mine.terms).not.toHaveProperty("rationale");
    await rpc(U.emp, `lc_employee_answer($1,$2,'clarification','Which files?')`, [mine.id, mine.rev]);
    c = await one(U.hr, sub.id);
    await terms(U.hr, c, later, { handover: [{ item: "Client files for the two open jobs", owner: "Manager", due: later }] });
    mine = await one(U.emp, sub.id);
    expect(mine.response_current).toBe(false); // the clarification belonged to the earlier version
    await expect(rpc(U.hr, `lc_employee_answer($1,$2,'accepted')`, [mine.id, mine.rev])).rejects.toThrow(/Only the employee accepts/);
    await rpc(U.emp, `lc_employee_answer($1,$2,'accepted')`, [mine.id, mine.rev]);
    c = await one(U.hr, sub.id);
    expect(c.not_ready).toBeNull();
    const done = await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev]);
    expect(done.replayed).toBe(false);
    expect(await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev])).toMatchObject({ replayed: true });
    expect(await admin(`select status, last_day::text from employment_exits where employee_id = '${e}'`)).toEqual([{ status: "scheduled", last_day: later }]);
    c = await one(U.hr, sub.id);
    expect(c.status).toBe("scheduled");
    expect(c.events.map((x: Json) => x.kind)).toEqual(["opened", "response_decline", "response_propose", "terms_saved", "answer_clarification", "terms_saved", "answer_accepted", "scheduled"]);
    expect(c.reason).toBeNull();

    // withdrawal is a request; accepting it cancels the schedule once
    mine = await one(U.emp, sub.id);
    await rpc(U.emp, `lc_request_withdrawal($1,$2,'Staying after all')`, [mine.id, mine.rev]);
    c = await one(U.hr, sub.id);
    expect(c.withdrawal_requested).toBe(true);
    expect((await admin(`select status from employment_exits where employee_id = '${e}'`))[0]!.status).toBe("scheduled");
    await rpc(U.hr, `lc_decide_withdrawal($1,$2,true,'Agreed by HR and the manager')`, [c.id, c.rev]);
    await expect(rpc(U.hr, `lc_decide_withdrawal($1,$2,true,'again')`, [c.id, c.rev])).rejects.toThrow();
    expect(await admin(`select status from employment_exits where employee_id = '${e}'`)).toEqual([{ status: "cancelled" }]);
    expect((await one(U.emp, sub.id)).status).toBe("withdrawn");
  });

  it("external notice and the unchanged proposed day: the arrangements still need an answer, here recorded from writing; a stale manager loses access", async () => {
    const other = await person({ manager: null });
    const e = await person();
    const last = await day(15);
    await expect(rpc(U.mgr, `lc_record_external_resignation($1,$2,'email','Mail archive ref 7',$3,null)`, [e, await today(), last])).rejects.toThrow(/Only HR/);
    const rec = await rpc(U.hr, `lc_record_external_resignation($1,$2,'email','Mail archive ref 7',$3,null)`, [e, await today(), last]);
    await admin(`update employees set manager_id = '${other}' where id = '${e}'`);
    expect(await cases(U.mgr, e)).toEqual([]);
    let c = await one(U.hr, rec.id);
    expect(c).toMatchObject({ on_behalf: true, channel: "email", evidence_ref: "Mail archive ref 7" });
    await terms(U.hr, c, last);
    expect((await one(U.hr, rec.id)).not_ready).toMatch(/has to accept these arrangements/);
    c = await agreed(rec.id);
    await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev]);
    expect((await one(U.hr, rec.id)).status).toBe("scheduled");
  });

  it("termination: confidential, one independent global founder, and no effect before formal communication", async () => {
    const e = await person({ userId: U.emp2 });
    const last = await day(25);
    for (const u of [U.mgr, U.sys, U.otherHr, U.fin, U.emp2]) await expect(rpc(u, `lc_initiate_termination($1,$2,'Fictional restructure')`, [e, last])).rejects.toThrow(/Only HR, a CEO or a CTO|not allowed/);
    const t = await rpc(U.countryCeo, `lc_initiate_termination($1,$2,'Fictional restructure')`, [e, last]);
    let c = await one(U.hr, t.id);
    for (const u of [U.emp2, U.mgr, U.fin, U.sys, U.otherHr, U.ceo1]) expect([u === U.emp2 ? "subject" : Object.entries(U).find(([, v]) => v === u)![0], await cases(u, e)]).toEqual([expect.any(String), []]);
    expect(await admin(`select 1 from notifications where user_id in ('${U.emp2}', '${U.mgr}') and payload ->> 'case_id' = '${t.id}'`)).toEqual([]);
    expect(await admin(`select 1 from audit_log where new_data::text ilike '%restructure%' or old_data::text ilike '%restructure%'`).catch(() => [])).toEqual([]);

    await terms(U.hr, c, last);
    c = await one(U.hr, t.id);
    await expect(rpc(U.ceo1, `lc_decide_termination($1,$2,true)`, [c.id, c.rev])).rejects.toThrow(/not waiting/);
    await rpc(U.hr, `lc_submit_for_approval($1,$2)`, [c.id, c.rev]);
    c = await one(U.hr, t.id);
    for (const u of [U.countryCeo, U.companyCto, U.hr, U.mgr, U.emp2, U.sys]) await expect(rpc(u, `lc_decide_termination($1,$2,true)`, [c.id, c.rev])).rejects.toThrow(/CEO or CTO for all companies/);
    await admin(`update user_roles set revoked_at = now() where user_id = '${U.ceo2}'`);
    await expect(rpc(U.ceo2, `lc_decide_termination($1,$2,true)`, [c.id, c.rev])).rejects.toThrow(/CEO or CTO for all companies/);
    await admin(`update user_roles set revoked_at = null where user_id = '${U.ceo2}'`);
    await expect(call(U.hr, `select hr_schedule_exit($1,$2,null,'Before approval')`, [e, last])).rejects.toThrow(/not been confirmed/);
    expect((await one(U.ceo1, t.id)).viewer.can_decide).toBe(true);
    await rpc(U.ceo1, `lc_decide_termination($1,$2,true)`, [c.id, c.rev]);
    await expect(rpc(U.ceo2, `lc_decide_termination($1,$2,false,'Second decision')`, [c.id, c.rev])).rejects.toThrow(/changed while the page was open/);

    // a material change invalidates the decision
    c = await one(U.hr, t.id);
    await terms(U.hr, c, await day(28));
    c = await one(U.hr, t.id);
    expect(c.status).toBe("open");
    await expect(rpc(U.hr, `lc_record_communication($1,$2,'in_app','Your employment ends.')`, [c.id, c.rev])).rejects.toThrow(/not been confirmed/);
    await rpc(U.hr, `lc_submit_for_approval($1,$2)`, [c.id, c.rev]);
    c = await one(U.hr, t.id);
    await rpc(U.ceo2, `lc_decide_termination($1,$2,true)`, [c.id, c.rev]);
    c = await one(U.hr, t.id);
    await expect(rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev])).rejects.toThrow(/communicated/);
    expect(await cases(U.emp2, e)).toEqual([]);
    await rpc(U.hr, `lc_record_communication($1,$2,'in_app','Your employment ends. HR will take you through the steps.')`, [c.id, c.rev]);
    const mine = await one(U.emp2, t.id);
    expect(mine.message).toMatch(/HR will take you/);
    expect(JSON.stringify(mine)).not.toMatch(/restructure|rationale|events|reviewed/);
    // A receipt is its own answer: recorded as received, not as agreement, and the employee can still refuse.
    await rpc(U.emp2, `lc_employee_answer($1,$2,'acknowledged')`, [mine.id, mine.rev]);
    expect((await admin(`select employee_response as r from employment_cases where id = '${mine.id}'`))[0]!.r).toBe("acknowledged");
    const received = await one(U.emp2, t.id);
    await rpc(U.emp2, `lc_employee_answer($1,$2,'refused','I do not agree with the terms')`, [received.id, received.rev]);
    c = await one(U.hr, t.id);
    expect(c.not_ready).toBeNull(); // refusal does not block an authorised exit
    await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev]);
    expect((await admin(`select status, reason from employment_exits where employee_id = '${e}'`))[0]).toMatchObject({ status: "scheduled", reason: "Employment case" });
  });

  it("a founder who opens the case needs the other founder, and with no other the case waits", async () => {
    const e = await person();
    const last = await day(25);
    const t = await rpc(U.ceo1, `lc_initiate_termination($1,$2,'Fictional reason')`, [e, last]);
    let c = await one(U.hr, t.id);
    await terms(U.hr, c, last);
    c = await one(U.hr, t.id);
    await admin(`update user_roles set revoked_at = now() where user_id = '${U.ceo2}'`);
    const sent = await rpc(U.hr, `lc_submit_for_approval($1,$2)`, [c.id, c.rev]);
    expect(sent.approver_available).toBe(false);
    c = await one(U.hr, t.id);
    expect(c).toMatchObject({ status: "awaiting_approval", approver_available: false });
    await expect(rpc(U.ceo1, `lc_decide_termination($1,$2,true)`, [c.id, c.rev])).rejects.toThrow(/initiator/);
    await admin(`update user_roles set revoked_at = null where user_id = '${U.ceo2}'`);
    await rpc(U.ceo2, `lc_decide_termination($1,$2,true)`, [c.id, c.rev]);
  });

  it("a resignation beside a confidential termination is accepted without disclosure, and neither is scheduled until HR closes one", async () => {
    const e = await person({ userId: U.emp3 });
    const last = await day(25);
    const t = await rpc(U.hr, `lc_initiate_termination($1,$2,'Fictional reason')`, [e, last]);
    const r = await rpc(U.emp3, `lc_submit_resignation($1)`, [last]);
    expect((await cases(U.emp3, e)).map((x) => x.id)).toEqual([r.id]);
    let c = await one(U.hr, r.id);
    expect(c.competing).toBe(true);
    await terms(U.hr, c, last);
    c = await one(U.hr, r.id);
    await expect(rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev])).rejects.toThrow(/Another open exit case/);
    const tc = await one(U.hr, t.id);
    await rpc(U.hr, `lc_close($1,$2,'The person resigned; not pursued')`, [tc.id, tc.rev]);
    const mine = await one(U.emp3, r.id);
    await rpc(U.emp3, `lc_employee_answer($1,$2,'accepted')`, [mine.id, mine.rev]);
    c = await one(U.hr, r.id);
    await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev]);
  });

  it("early return: manager confirms, one HR verification returns the unused tail to its sources once, and released days can be booked again", async () => {
    const e = await person({ userId: U.emp4 });
    const start = await day(-10);
    const end = await day(5);
    const back = await day(-2);
    const r = await booking(e, start, end, 16, { recovery: 4 }); // 4 Recovery days used first, then 12 Annual
    expect([await annual(e), await recoveryBal(e)]).toEqual([8, 0]);
    await expect(rpc(U.otherHr, `lc_report_return($1,$2,false,'Seen at work')`, [r, back])).rejects.toThrow(/not found/);
    await expect(rpc(U.emp4, `lc_report_return($1,$2,false,'Back at work')`, [r, await day(1)])).rejects.toThrow(/not in the future/);
    const rep = await rpc(U.emp4, `lc_report_return($1,$2,false,'Back at work')`, [r, back]);
    expect(rep.unused_days).toBe(8); // back..end, calendar days
    expect(await rpc(U.emp4, `lc_report_return($1,$2,false,'Back at work')`, [r, back])).toMatchObject({ replayed: true });
    expect(await annual(e)).toBe(8);
    const step = (await admin(`select a.id from approvals a join leave_change_requests c on c.approval_id = a.id where c.id = '${rep.change_id}'`))[0]!.id;
    await expect(rpc(U.hr, `lc_verify_return($1,true,8)`, [rep.change_id])).rejects.toThrow(/not waiting for HR/);
    await call(U.mgr, `select decide_leave_approval($1, 'approved', 'Confirmed: at work since that day')`, [step]);
    await expect(rpc(U.mgr, `lc_verify_return($1,true,8)`, [rep.change_id])).rejects.toThrow(/Only HR/);
    await expect(rpc(U.hr, `lc_verify_return($1,true,7)`, [rep.change_id])).rejects.toThrow(/figures changed/);
    expect((await rpc(U.hr, `lc_return_queue()`)).to_verify).toHaveLength(1);
    const v = await rpc(U.hr, `lc_verify_return($1,true,8)`, [rep.change_id]);
    expect(v).toMatchObject({ status: "applied", annual_days: 8, recovery_days: 0 });
    expect(await rpc(U.hr, `lc_verify_return($1,true,8)`, [rep.change_id])).toMatchObject({ replayed: true });
    await expect(rpc(U.hr2, `lc_verify_return($1,true,8)`, [rep.change_id])).rejects.toThrow(/not waiting/);
    expect([await annual(e), await recoveryBal(e)]).toEqual([16, 0]);
    const row = (await admin(`select start_date::text, end_date::text, total_days, employment_ended_on::text, returned_last_day::text from leave_requests where id = '${r}'`))[0]!;
    expect(row).toMatchObject({ start_date: start, end_date: end, employment_ended_on: await day(-3) }); // original dates kept
    expect(Number(row.total_days)).toBe(16);

    // released dates are free; a day still on leave is not
    const ins = (s: string, f: string) => admin(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${e}', 'annual', '${s}', '${f}', 1, 'submitted')`);
    await ins(back, back);
    await expect(ins(await day(-3), await day(-3))).rejects.toThrow(/no_overlap/);
    // a second, earlier return of the same booking takes only the further days, Annual first then Recovery
    const earlier = await day(-9);
    const rep2 = await rpc(U.hr, `lc_report_return($1,$2,false,'Attendance shows work from that day')`, [r, earlier]);
    expect(rep2.unused_days).toBe(7); // earlier..(last day still on leave)
    const step2 = (await admin(`select a.id from approvals a join leave_change_requests c on c.approval_id = a.id where c.id = '${rep2.change_id}'`))[0]!.id;
    await call(U.mgr, `select decide_leave_approval($1, 'approved', 'Confirmed from the site log')`, [step2]);
    await expect(rpc(U.hr, `lc_verify_return($1,false,7,null)`, [rep2.change_id])).rejects.toThrow(/why it is declined/);
    const v2 = await rpc(U.hr2, `lc_verify_return($1,true,7)`, [rep2.change_id]);
    expect(v2).toMatchObject({ annual_days: 4, recovery_days: 3 });
    expect([await annual(e), await recoveryBal(e)]).toEqual([20, 3]);
  });

  it("half-day return, declined verification keeps everything, and an open payroll review holds that month", async () => {
    const e = await person({ userId: U.emp5 });
    const start = await day(-6);
    const r = await booking(e, start, await day(-1), 6);
    const back = await day(-3);
    await admin(`insert into payroll_export_runs (company_id, period_year, period_month, status, generated_by) values ('${CO.ae}', extract(year from date '${back}')::int, extract(month from date '${back}')::int, 'pending_approval', '${U.fin}')`);
    const rep = await rpc(U.mgr, `lc_report_return($1,$2,true,'Back in the afternoon')`, [r, back]);
    expect(rep.unused_days).toBe(2.5);
    const step = (await admin(`select a.id from approvals a join leave_change_requests c on c.approval_id = a.id where c.id = '${rep.change_id}'`))[0]!.id;
    await call(U.mgr, `select decide_leave_approval($1, 'approved', 'Confirmed the afternoon')`, [step]);
    await rpc(U.hr, `lc_verify_return($1,false,2.5,'The site log shows the next morning; report that day')`, [rep.change_id]);
    expect(await annual(e)).toBe(14);
    const rep2 = await rpc(U.emp5, `lc_report_return($1,$2,true,'Back in the afternoon, with the log')`, [r, back]);
    const step2 = (await admin(`select a.id from approvals a join leave_change_requests c on c.approval_id = a.id where c.id = '${rep2.change_id}'`))[0]!.id;
    await call(U.mgr, `select decide_leave_approval($1, 'approved', 'Confirmed the afternoon')`, [step2]);
    await rpc(U.hr, `lc_verify_return($1,true,2.5)`, [rep2.change_id]);
    expect(await annual(e)).toBe(16.5);
    expect((await admin(`select returned_last_day::text as d from leave_requests where id = '${r}'`))[0]!.d).toBe(back);

    const reviews = await admin(`select id, run_status, status from leave_late_pay_reviews where employee_id = '${e}'`);
    expect(reviews.length).toBeGreaterThan(0);
    const approveRun = () => admin(`set request.jwt.claims = '{"sub":"${U.ceo1}"}'; update payroll_export_runs set status = 'approved' where company_id = '${CO.ae}'; reset request.jwt.claims`);
    await expect(approveRun()).rejects.toThrow(/Finance has not recorded its review/);
    await admin(`reset request.jwt.claims`);
    await expect(admin(`set request.jwt.claims = '{"sub":"${U.fin}"}'; update payroll_export_runs set sent_at = now(), sent_by = '${U.fin}' where company_id = '${CO.ae}'`)).rejects.toThrow(/Finance has not recorded its review/);
    await admin(`reset request.jwt.claims`);
    await expect(rpc(U.hr, `lc_record_pay_review($1,'no_impact','Paid leave either way')`, [reviews[0]!.id])).rejects.toThrow(/Only Finance/);
    for (const x of reviews) await rpc(U.fin, `lc_record_pay_review($1,'no_impact','Paid leave either way; net pay unchanged')`, [x.id]);
    expect(await rpc(U.fin, `lc_record_pay_review($1,'no_impact','Paid leave either way; net pay unchanged')`, [reviews[0]!.id])).toMatchObject({ replayed: true });
  });

  it("exit leave from every source: allocation recorded, Recovery not returned, a different Finance person checks the exact version", async () => {
    const e = await person({ credit: 20 });
    const last = await day(-20);
    const mixed = await booking(e, await day(-22), await day(-18), 5, { recovery: 2 });
    const comp = await booking(e, await day(-10), await day(-9), 2, { type: "recovery", recovery: 2 });
    await admin(`update employees set employment_status = 'terminated', termination_date = '${last}' where id = '${e}'`);
    const rows = async () => ((await rpc(U.hr, `exit_leave_view($1)`, [e])).rows as Json[]);
    const row = async (id: string) => (await rows()).find((x) => x.request_id === id)!;
    expect(await row(mixed)).toMatchObject({ state: "to_record", charged_annual: 3, charged_recovery: 2, max_taken: 3, blocked_reason: null });
    expect(await row(comp)).toMatchObject({ state: "to_record", charged_recovery: 2, max_taken: 0 });
    const rec = async (id: string, taken: number, back: number | null) => {
      const x = await row(id);
      return rpc(U.hr, `exit_leave_record($1,$2,$3,'Timesheet and manager email',$4,$5,$6,$7,$8)`, [e, id, taken, x.last_day, x.charged_days, x.record_id, x.state, back]);
    };
    await expect(rec(mixed, 3, 3)).rejects.toThrow(/cannot be split that way/);
    const a = await rec(mixed, 3, null); // 2 not taken: default takes them back from Annual first
    await expect(rpc(U.hr, `exit_leave_finance_check($1)`, [a.id])).rejects.toThrow(/Only Finance/);
    const b = await rec(mixed, 3, 1); // HR allocates 1 to Recovery, 1 to Annual
    await expect(rpc(U.fin, `exit_leave_finance_check($1)`, [a.id])).rejects.toThrow(/changed/);
    const before = [await annual(e), await recoveryBal(e)];
    await rpc(U.fin, `exit_leave_finance_check($1)`, [b.id]);
    expect([await annual(e), await recoveryBal(e)]).toEqual([before[0]! + 1, before[1]!]);
    expect(await row(mixed)).toMatchObject({ state: "verified" });
    const c = await rec(comp, 0, null);
    await rpc(U.fin, `exit_leave_finance_check($1)`, [c.id]);
    expect((await row(comp)).state).toBe("verified");
    expect(await recoveryBal(e)).toBe(before[1]!);
  });

  it("rehire: zero balances whatever the old position, the old figure survives, new leave works, and a later old reconciliation moves nothing", async () => {
    for (const [credit, expected] of [[12, 12], [0, 0], [-3, -3]] as const) {
      const e = await person({ credit });
      const last = await day(-40);
      await admin(`update employees set employment_status = 'terminated', termination_date = '${last}' where id = '${e}'`);
      await rpc(U.hr, `hr_rehire_employee($1,$2,'Returning')`, [e, await day(-30)]);
      expect([await annual(e), await recoveryBal(e)]).toEqual([0, 0]);
      const p = (await admin(`select id, annual_balance_at_rehire, separated_annual_days, balance_separated_at from employment_periods where employee_id = '${e}'`))[0]!;
      expect(Number(p.annual_balance_at_rehire)).toBe(expected);
      expect(Number(p.separated_annual_days)).toBe(expected);
    }
    const e = await person({ userId: U.emp6, credit: 12 });
    const last = await day(-40);
    const old = await booking(e, await day(-42), await day(-38), 5);
    await admin(`update employees set employment_status = 'terminated', termination_date = '${last}' where id = '${e}'`);
    await rpc(U.hr, `hr_rehire_employee($1,$2,'Returning')`, [e, await day(-30)]);
    expect(await annual(e)).toBe(0);
    // the account stays closed until the existing independent access review and reactivation
    await expect(rpc(U.emp6, `submit_leave_request('annual', $1, $1, false, false, 1, 'Too early')`, [await day(20)])).rejects.toThrow(/not active|not linked/);
    await rpc(U.sys, `record_rehire_access_review($1, 'Roles checked for the new period')`, [U.emp6]);
    await call(U.sys, `select set_account_status($1, 'active', 'Rehired; access reviewed')`, [U.emp6]);
    expect(await rpc(U.emp6, `my_annual_leave_hold()`)).toBe(false as unknown as Json);
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', '${await day(-20)}', 'accrual', 4, '${U.hr}')`);
    await call(U.emp6, `select submit_leave_request('annual', $1, $1, false, false, 1, 'New period')`, [await day(20)]);
    // reconcile the old booking afterwards
    const x = ((await rpc(U.hr, `exit_leave_view($1)`, [e])).rows as Json[]).find((z) => z.request_id === old)!;
    const rec = await rpc(U.hr, `exit_leave_record($1,$2,3,'Site log',$3,$4,$5,$6,null)`, [e, old, x.last_day, x.charged_days, x.record_id, x.state]);
    await rpc(U.fin, `exit_leave_finance_check($1)`, [rec.id]);
    expect(await annual(e)).toBe(4);
    const p = (await admin(`select id, separated_annual_days from employment_periods where employee_id = '${e}'`))[0]!;
    expect(Number(p.separated_annual_days)).toBe(Number(12 - 5 + 2)); // 12 accrued, 5 booked, 2 not taken
    expect(await rpc(U.hr, `hr_reconcile_period_balance($1,'Agreed with Finance')`, [p.id])).toMatchObject({ carried_days: 0 });
    expect(await annual(e)).toBe(4);
  });

  // The company's own "today" for Saudi Arabia and Poland at one instant: the UAE date `day` uses is already tomorrow for them late in the evening.
  const localToday = async (at: string) => (await admin<{ ae: string; sa: string; pl: string }>(
    `select leave_local_today('AE', '${at}')::text as ae, leave_local_today('SA', '${at}')::text as sa, leave_local_today('PL', '${at}')::text as pl`))[0]!;
  const addDays = (date: string, offset: number) => new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

  it("Saudi Arabia and Poland: the company's own weekend and half-day rules apply to a return, a missing calendar holds it, and cutoffs follow local midnight", async () => {
    // the dates below are chosen per country: just after Dubai's midnight the other two are still on the day before; by day all three agree
    expect(await localToday("2026-12-29T20:40:00Z")).toEqual({ ae: "2026-12-30", sa: "2026-12-29", pl: "2026-12-29" });
    expect(await localToday("2026-12-29T09:00:00Z")).toEqual({ ae: "2026-12-29", sa: "2026-12-29", pl: "2026-12-29" });
    const now = await localToday((await admin<{ at: string }>(`select now()::text as at`))[0]!.at);
    const saDay = (offset: number) => addDays(now.sa, offset);
    const plDay = (offset: number) => addDays(now.pl, offset);
    await admin(`insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('SA', 'leave_rules', 92, '2020-01-01', 'active', '{"deduction_mode":"workingDays"}', '${U.hr}'), ('PL', 'leave_rules', 93, '2020-01-01', 'active', '{"deduction_mode":"workingDays"}', '${U.hr}') on conflict do nothing;
      insert into countries (code, name, default_currency, working_weekdays, week_start_day) values ('PL', 'Poland', 'PLN', array[1,2,3,4,5], 1) on conflict (code) do nothing;`);
    await admin(`insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, c, c, 'annual_grant' from policy_versions, unnest(array['annual','recovery']) c where version_no in (92, 93) on conflict do nothing`);
    const poland = randomUUID();
    await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${poland}', 'Fictional Lifecycle PL', 'PL', 'PLN');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${poland}'), ('${U.hr}', 'hr_admin', '${CO.sa}') on conflict do nothing;`);
    const pl = await person({ company: poland, country: "PL", manager: null });
    const r = await booking(pl, plDay(-6), plDay(4), 6);
    expect(await rpc(U.hr, `lc_report_return($1,$2,true,'Back for half a day')`, [r, plDay(-1)])).toMatchObject({ routed_to_hr: true });
    await rpc(U.hr, `lc_report_return($1,$2,true,'Back for half a day')`, [r, plDay(-1)]);
    const hours = (await rpc(U.hr, `lc_return_queue()`)).hours_for_hr as Json[];
    expect(hours).toHaveLength(1);
    expect(await admin(`select returned_last_day, returned_half from leave_requests where id = '${r}'`)).toEqual([{ returned_last_day: null, returned_half: false }]);
    await expect(rpc(U.fin, `lc_record_return_hours($1,'Handled in the timesheet')`, [hours[0]!.id])).rejects.toThrow(/Only HR/);
    await rpc(U.hr, `lc_record_return_hours($1,'Handled in the timesheet')`, [hours[0]!.id]);
    expect((await rpc(U.hr, `lc_return_queue()`)).hours_for_hr).toEqual([]);
    const sa = await person({ company: CO.sa, country: "SA", manager: null });
    const rs = await booking(sa, saDay(-6), saDay(8), 9);
    const back = saDay(0);
    const expected = Number((await admin(`select count(*) as n from generate_series('${back}'::date, '${saDay(8)}'::date, interval '1 day') d where extract(dow from d) not in (5, 6)`))[0]!.n);
    const rep = await rpc(U.hr, `lc_report_return($1,$2,false,'Seen at the site')`, [rs, back]).catch((e: Error) => ({ error: e.message }));
    // either the SA calendar is confirmed for these dates and only Sunday to Thursday count, or the return is held with the next step named
    if ("error" in rep) expect(rep.error).toMatch(/holiday calendar for these dates is not confirmed/);
    else expect(rep.unused_days).toBe(Math.min(expected, 9));

    // the access cutoff is the end of the last day in the company's own zone, not the server's
    const e = await person({ company: CO.sa, country: "SA", manager: null });
    const last = saDay(12);
    const t = await rpc(U.hr, `lc_record_external_resignation($1, $2, 'Letter', 'HR file', $3, null)`, [e, saDay(-1), last]);
    const c = (await cases(U.hr, e))[0]!;
    await terms(U.hr, c, last);
    const c2 = await agreed((await cases(U.hr, e))[0]!.id);
    await rpc(U.hr, `lc_schedule($1,$2)`, [c2.id, c2.rev]);
    expect((await admin(`select to_char(access_cutoff_at at time zone 'Asia/Riyadh', 'YYYY-MM-DD HH24:MI') as at, time_zone from employment_exits where employee_id = '${e}'`))[0]).toEqual({ at: `${saDay(13)} 00:00`, time_zone: "Asia/Riyadh" });
    expect(t.id).toBeTruthy();

    // one person in HR for several companies sees each case once; another company's HR sees none of them
    const all = await cases(U.hr);
    expect(all.filter((x) => x.employee_id === e)).toHaveLength(1);
    expect((await cases(U.otherHr)).filter((x) => [e, sa, pl].includes(x.employee_id))).toEqual([]);
  });

  // ---------------- round 2 corrections
  const fixedTerm = async (end: string, o: { userId?: string } = {}) => {
    const e = await person(o);
    await admin(`update employment_contracts set contract_type = 'fixed_term', end_date = '${end}', probation_choice = '6' where employee_id = '${e}'`);
    const k = (await admin(`select id from employment_contracts where employee_id = '${e}'`))[0]!.id as string;
    return { e, k };
  };
  const renew = async (e: string, end: string, o: { probation?: string | null; type?: string } = {}) => {
    const no = Number((await admin(`select max(version_no) + 1 as n from employment_contracts where employee_id = '${e}'`))[0]!.n);
    await call(U.hr, `insert into employment_contracts (employee_id, contract_type, start_date, end_date, notice_period_days, notice_confirmed, version_no, created_by, probation_choice)
      values ($1, $2, $3, $4, 45, true, $5, $6, $7) returning id`, [e, o.type ?? "fixed_term", await day(1), end, no, U.hr, o.probation ?? null]);
  };

  it("renewal keeps probation and access; time alone ends nothing; only an explicit non-renewal does, and a later contract stops it", async () => {
    const end = await day(-2);
    const { e, k } = await fixedTerm(end);
    // the end date passing changed nothing by itself
    expect(await admin(`select employment_status from employees where id = '${e}'`)).toEqual([{ employment_status: "active" }]);
    expect(await cases(U.hr, e)).toEqual([]);
    for (const u of [U.mgr, U.fin, U.ceo1, U.otherHr]) await expect(rpc(u, `lc_open_non_renewal($1,$2,'Role is ending')`, [e, k])).rejects.toThrow(/Only HR/);

    await expect(renew(e, await day(400), { probation: "3" })).rejects.toThrow(/does not start a new probation/);
    await renew(e, await day(400));
    const versions = await admin(`select version_no, probation_choice, probation_end_date::text as p, end_date::text as e from employment_contracts where employee_id = '${e}' order by version_no`);
    expect(versions).toEqual([{ version_no: 1, probation_choice: "6", p: "2025-06-30", e: end }, { version_no: 2, probation_choice: "6", p: "2025-06-30", e: await day(400) }]);
    await expect(rpc(U.hr, `lc_open_non_renewal($1,$2,'Role is ending')`, [e, k])).rejects.toThrow(/contract changed/);

    // explicit non-renewal at the recorded end: no founder, no resignation, HR records it and communicates, then schedules
    const soon = await day(12);
    const n = await fixedTerm(soon, { userId: undefined });
    const opened = await rpc(U.hr, `lc_open_non_renewal($1,$2,'Project ends with the contract')`, [n.e, n.k]);
    let c = await one(U.hr, opened.id);
    expect(c).toMatchObject({ kind: "non_renewal", contract_end_date: soon, proposed_last_day: soon, contract_changed: false });
    expect(await admin(`select 1 from notifications where type = 'resignation_notice' and payload ->> 'key' = '${opened.id}'`)).toEqual([]);
    await expect(terms(U.hr, c, await day(5))).rejects.toThrow(/recorded contract end date/);
    await terms(U.hr, c, soon);
    c = await one(U.hr, opened.id);
    await expect(rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev])).rejects.toThrow(/communicated/);
    await rpc(U.hr, `lc_record_communication($1,$2,'external','Your contract will not be renewed and ends on the recorded date.','Signed letter in the HR file')`, [c.id, c.rev]);
    c = await one(U.hr, opened.id);
    await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev]);
    expect((await admin(`select status, last_day::text, reason from employment_exits where employee_id = '${n.e}'`))[0]).toEqual({ status: "scheduled", last_day: soon, reason: "Contract expired (see the employment case)" });

    // a renewal recorded afterwards stops the not-yet-effective end and hands it back to HR
    await renew(n.e, await day(400));
    expect((await admin(`select status from employment_exits where employee_id = '${n.e}'`))[0]!.status).toBe("cancelled");
    c = await one(U.hr, opened.id);
    expect(c).toMatchObject({ status: "open", contract_changed: true });
    expect(c.not_ready).toMatch(/contract changed/);
    await expect(rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev])).rejects.toThrow(/contract changed/);
    expect(await admin(`select count(*)::int as n from employment_exits where employee_id = '${n.e}' and status = 'scheduled'`)).toEqual([{ n: 0 }]);
    await rpc(U.hr, `lc_close($1,$2,'Renewed instead')`, [c.id, c.rev]);
  });

  it("a renewal cannot reverse an exit that has taken effect", async () => {
    const end = await day(-3);
    const { e, k } = await fixedTerm(end);
    const opened = await rpc(U.hr, `lc_open_non_renewal($1,$2,'Confirmed late, after the end date')`, [e, k]);
    let c = await one(U.hr, opened.id);
    await terms(U.hr, c, end);
    c = await one(U.hr, opened.id);
    await rpc(U.hr, `lc_record_communication($1,$2,'external','Your contract was not renewed.','Signed letter in the HR file')`, [c.id, c.rev]);
    c = await one(U.hr, opened.id);
    await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev]);
    expect((await admin(`select employment_status from employees where id = '${e}'`))[0]!.employment_status).toBe("terminated");
    await expect(renew(e, await day(400))).rejects.toThrow(/Use Rehire/);
    expect((await admin(`select status from employment_exits where employee_id = '${e}'`))[0]!.status).toBe("effective");
  });

  it("resignation recipients: the direct manager or a current cover only; both all-companies executives are told once, with no case access", async () => {
    const skip = await person({ manager: null });
    const direct = await person({ manager: skip });
    await admin(`update employees set user_id = '${U.lead}' where id = '${direct}'`);
    const e = await person({ manager: direct });
    const cover = await person({ manager: null });
    await admin(`update employees set user_id = '${U.hr2}' where id = '${skip}'`);
    await admin(`update employees set user_id = '${U.companyCto}' where id = '${cover}'`);
    await admin(`update user_roles set revoked_at = now() where user_id = '${U.hr2}' and role = 'hr_admin'`);
    const rec = await rpc(U.hr, `lc_record_external_resignation($1,$2,'email','Private mail ref',$3,'A private reason')`, [e, await today(), await day(30)]);
    const told = await admin(`select user_id, payload from notifications where type = 'resignation_notice' and payload ->> 'key' = '${rec.id}' order by user_id`);
    expect(told.map((x) => x.user_id).sort()).toEqual([U.ceo1, U.ceo2].sort());
    expect(JSON.stringify(told.map((x) => x.payload))).not.toMatch(/private|case_id|href/i);
    for (const u of [U.ceo1, U.ceo2, U.hr2, U.companyCto]) expect(await cases(u, e)).toEqual([]); // told, or higher up, or not yet cover
    expect((await one(U.lead, rec.id)).viewer.manager).toBe(true);

    let c = await one(U.hr, rec.id);
    await expect(rpc(U.lead, `lc_set_cover($1,$2,$3,$4,'Cover for leave')`, [c.id, c.rev, cover, await day(5)])).rejects.toThrow(/Only HR/);
    await rpc(U.hr, `lc_set_cover($1,$2,$3,$4,'Manager is away')`, [c.id, c.rev, cover, await day(5)]);
    c = await one(U.companyCto, rec.id);
    await rpc(U.companyCto, `lc_respond($1,$2,'accept', null, null)`, [c.id, c.rev]);
    await admin(`update employment_cases set cover_until = leave_local_today('AE') - 1 where id = '${rec.id}'`);
    expect(await cases(U.companyCto, e)).toEqual([]);
    c = await one(U.hr, rec.id);
    expect(c.cover).toMatchObject({ expired: true });
    expect(c.no_manager).toBe(false);
    await admin(`update employees set manager_id = null where id = '${e}'`);
    expect(await cases(U.lead, e)).toEqual([]);
    expect((await one(U.hr, rec.id)).no_manager).toBe(true);
    await admin(`update user_roles set revoked_at = null where user_id = '${U.hr2}' and role = 'hr_admin'; update employees set user_id = null where id in ('${direct}', '${skip}', '${cover}')`);
  });

  it("agreement is bound to the terms shown, internal edits keep it, and the access time is kept and matched", async () => {
    const e = await person({ manager: null });
    const last = await day(20);
    const rec = await rpc(U.hr, `lc_record_external_resignation($1,$2,'letter','HR file 3',$3,null)`, [e, await today(), last]);
    const save = async (o: { rationale?: string; handover?: Json[]; cutoff?: string | null; last?: string; useDefault?: boolean }) => {
      const c = await one(U.hr, rec.id);
      const l = o.last ?? last;
      return rpc(U.hr, `lc_save_terms($1,$2,$3,$4,$5,$6,45,$7,'Return the laptop',$8::jsonb,$9)`, [c.id, c.rev, l, l, l, o.cutoff ?? null, o.rationale ?? "Checked the contract",
        JSON.stringify(o.handover ?? [{ item: "Keys", owner: "Office", due: l }]), o.useDefault ?? false]);
    };
    const cutoff = `${last}T08:00:00Z`;
    await save({ cutoff });
    let c = await agreed(rec.id);
    expect(c.not_ready).toBeNull();
    await save({ rationale: "A clearer internal note" });
    c = await one(U.hr, rec.id);
    expect(c).toMatchObject({ response_current: true, not_ready: null });
    expect(new Date(c.terms.access_cutoff_at).toISOString()).toBe(new Date(cutoff).toISOString()); // not dropped by an unrelated revision
    await rpc(U.hr, `lc_mark_handover($1,$2,0,true)`, [c.id, c.rev]);
    expect((await one(U.hr, rec.id)).response_current).toBe(true);
    await save({ handover: [{ item: "Keys and the site pass", owner: "Office", due: last }] });
    c = await one(U.hr, rec.id);
    expect(c.response_current).toBe(false);
    expect(c.not_ready).toMatch(/has to accept these arrangements/);
    c = await agreed(rec.id);
    // the older End employment action (end of day by default) cannot bypass the approved access time
    await expect(call(U.hr, `select hr_schedule_exit($1,$2,null,'Old screen')`, [e, last])).rejects.toThrow(/sets access to end at/);
    await expect(save({ last: await day(22) })).rejects.toThrow(/Set the time access ends/);
    await rpc(U.hr, `lc_schedule($1,$2)`, [c.id, c.rev]);
    expect(new Date((await admin(`select access_cutoff_at from employment_exits where employee_id = '${e}'`))[0]!.access_cutoff_at).toISOString()).toBe(new Date(cutoff).toISOString());
  });

  it("Recovery is used first and Annual comes back first: both worked examples", async () => {
    // seven days booked from 2 Recovery and 5 Annual
    for (const [taken, back] of [[3, { annual_days: 4, recovery_days: 0 }], [1, { annual_days: 5, recovery_days: 1 }]] as const) {
      const e = await person({ manager: null });
      const start = await day(-12);
      const r = await booking(e, start, await day(-6), 7, { recovery: 2 });
      expect([await annual(e), await recoveryBal(e)]).toEqual([15, 0]);
      const rep = await rpc(U.hr, `lc_report_return($1,$2,false,'Attendance shows work')`, [r, await day(-12 + taken)]);
      expect(rep.unused_days).toBe(7 - taken);
      await admin(`update leave_change_requests set status = 'waiting_hr', manager_decided_by = '${U.mgr}' where id = '${rep.change_id}'`);
      expect(await rpc(U.hr, `lc_verify_return($1,true,${7 - taken})`, [rep.change_id])).toMatchObject(back);
      expect([await annual(e), await recoveryBal(e)]).toEqual([15 + back.annual_days, back.recovery_days]);
      expect(Number((await admin(`select total_days from leave_requests where id = '${r}'`))[0]!.total_days)).toBe(7); // the booking stays as it was
    }
  });

  it("a verified half day is half everywhere and cannot be credited twice", async () => {
    const e = await person({ manager: null });
    const r = await booking(e, await day(-6), await day(-1), 6);
    const back = await day(-3);
    const confirm = async (half: boolean) => {
      const rep = await rpc(U.hr, `lc_report_return($1,$2,$3,'Seen on site')`, [r, back, half]);
      await admin(`update leave_change_requests set status = 'waiting_hr', manager_decided_by = '${U.mgr}' where id = '${rep.change_id}'`);
      return rpc(U.hr, `lc_verify_return($1,true,${rep.unused_days})`, [rep.change_id]);
    };
    await confirm(true);
    expect(await annual(e)).toBe(16.5);
    expect((await admin(`select leave_effective_half_end(q) as h from leave_requests q where id = '${r}'`))[0]!.h).toBe(true);
    await expect(rpc(U.hr, `lc_report_return($1,$2,true,'Again')`, [r, back])).rejects.toThrow(/nothing|no unused|already/i);
    expect(await annual(e)).toBe(16.5);
    await confirm(false); // corrected: they worked the whole day, so only the other half comes back
    expect(await annual(e)).toBe(17);
    expect((await admin(`select returned_half from leave_requests where id = '${r}'`))[0]!.returned_half).toBe(false);
  });

  it("two earlier periods keep their own amounts, a later confirmation is never absorbed, and fresh activity stays", async () => {
    for (const [first, second] of [[9, 4], [0, -2], [-3, 0]] as const) {
      const e = await person({ manager: null, credit: 0 });
      const add = (d: number, at: string, ref: string | null = null) => admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by, created_at)
        values ('${e}', 'annual', '${at}', 'adjustment', ${d}, ${ref ? `'${ref}'` : "null"}, '${U.hr}', '${at}')`);
      if (first) await add(first, "2019-06-01");
      await admin(`insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, rehired_at, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status)
        values ('${e}', '${CO.ae}', 1, '2019-01-01', '2020-01-31', '2020-03-01', 'x', '${U.hr}', '2020-03-01', ${first}, 0, 'payment_not_tracked')`);
      if (second) await add(second, "2021-06-01");
      await admin(`insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, rehired_at, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status)
        values ('${e}', '${CO.ae}', 2, '2020-03-01', '2022-01-31', '2022-03-01', 'x', '${U.hr}', '2022-03-01', ${first + second}, 0, 'payment_not_tracked')`);
      await add(6, "2023-01-10"); // the current period's own accrual
      const ids = (await admin(`select id from employment_periods where employee_id = '${e}' order by period_no`)).map((x) => x.id as string);
      await expect(call(U.hr, `select lc_separate_old_balance($1,'Agreed with Finance')`, [ids[1]])).rejects.toThrow(/Separate the earlier period/);
      for (const id of ids) await call(U.hr, `select lc_separate_old_balance($1,'Agreed with Finance')`, [id]);
      const kept = await admin(`select separated_annual_days::float8 as d from employment_periods where employee_id = '${e}' order by period_no`);
      expect(kept.map((x) => x.d)).toEqual([first, second]);
      expect(await annual(e)).toBe(6);
    }
    // a balance confirmation entered after the rehire makes the old figure uncertain: HR states it, nothing is guessed
    const e = await person({ manager: null, credit: 0 });
    await admin(`insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, rehired_at, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status)
      values ('${e}', '${CO.ae}', 1, '2019-01-01', '2020-01-31', '2020-03-01', 'x', '${U.hr}', '2020-03-01', 5, 0, 'payment_not_tracked');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${e}', 'annual', '2023-01-01', 'adjustment', 11, 'balance_confirmation', '${U.hr}')`);
    const id = (await admin(`select id from employment_periods where employee_id = '${e}'`))[0]!.id as string;
    await expect(call(U.hr, `select lc_separate_old_balance($1,'Agreed with Finance')`, [id])).rejects.toThrow(/not certain/);
    expect(await annual(e)).toBe(11);
    await call(U.hr, `select lc_separate_old_balance($1,'Finance confirms 5 old days inside the confirmed figure', 5)`, [id]);
    expect(await annual(e)).toBe(6);
  });

  it("a late change on a submitted, approved or sent month goes through the pay-difference flow; a note alone clears nothing that may affect pay", async () => {
    const run = async (month: string, status: string, sent = false) => {
      await admin(`insert into payroll_export_runs (company_id, period_year, period_month, status, generated_by, sent_at, sent_by)
        values ('${CO.ae}', ${month.slice(0, 4)}, ${Number(month.slice(5, 7))}, '${status}', '${U.fin}', ${sent ? "now()" : "null"}, ${sent ? `'${U.fin}'` : "null"})`);
    };
    const flagged = async (month: string, status: string, sent: boolean, type: string) => {
      const e = await person({ manager: null });
      if (type !== "annual") await admin(`insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, '${type}', '${type}', 'annual_grant' from policy_versions where version_no = 91 on conflict do nothing`);
      const r = await booking(e, `${month}-03`, `${month}-07`, 5, { type });
      await run(month, status, sent);
      const rep = await rpc(U.hr, `lc_report_return($1,$2,false,'Seen on site')`, [r, `${month}-05`]);
      await admin(`update leave_change_requests set status = 'waiting_hr', manager_decided_by = '${U.mgr}' where id = '${rep.change_id}'`);
      await rpc(U.hr, `lc_verify_return($1,true,${rep.unused_days})`, [rep.change_id]);
      return ((await rpc(U.fin, `lc_pay_review_list($1)`, [CO.ae])) as unknown as Json[]).find((x) => x.month === month)!;
    };
    const submitted = await flagged("2025-03", "pending_approval", false, "unpaid");
    expect(submitted).toMatchObject({ run_state: "with_approvers", choices: ["difference", "unresolved"] });
    expect(submitted.employee_name).toMatch(/Fic/);
    expect(submitted.change).toMatch(/Back early from leave/);
    await expect(rpc(U.fin, `lc_record_pay_review($1,'no_impact','Looks fine to me')`, [submitted.id])).rejects.toThrow(/affects what is paid/);
    const done = await rpc(U.fin, `lc_record_pay_review($1,'difference','Two unpaid days were actually worked')`, [submitted.id]);
    expect(await admin(`select finding, status, run_state from leave_pay_findings where id = '${done.finding_id}'`)).toEqual([{ finding: "difference", status: "open", run_state: "with_approvers" }]);
    expect(Number((await admin(`select count(*) as n from leave_pay_findings_holding('${CO.ae}', 2025, 3)`))[0]!.n)).toBe(1);

    const sent = await flagged("2025-04", "approved", true, "annual");
    expect(sent).toMatchObject({ run_state: "sent", choices: ["no_impact", "to_reconcile"] });
    await expect(rpc(U.fin, `lc_record_pay_review($1,'difference','Not sent yet')`, [sent.id])).rejects.toThrow(/already sent/);
    await rpc(U.fin, `lc_record_pay_review($1,'no_impact','Paid leave either way; net pay unchanged')`, [sent.id]);
    expect(await admin(`select 1 from payroll_export_runs where company_id = '${CO.ae}' and period_month = 4 and period_year = 2025 and sent_at is null`)).toEqual([]);
  });

  it("an approved, unsent month raised by a late change is held: no send without a founder exception, and the later adjustment is made once", async () => {
    const e = await person({ manager: null });
    await admin(`insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'unpaid', 'unpaid', 'annual_grant' from policy_versions where version_no = 91 on conflict do nothing`);
    const r = await booking(e, "2025-06-03", "2025-06-07", 5, { type: "unpaid" });
    await admin(`insert into payroll_export_runs (company_id, period_year, period_month, status, generated_by) values ('${CO.ae}', 2025, 6, 'approved', '${U.hr2}')`);
    const run = (await admin(`select id from payroll_export_runs where company_id = '${CO.ae}' and period_year = 2025 and period_month = 6`))[0]!.id as string;
    const rep = await rpc(U.hr, `lc_report_return($1,$2,false,'Seen on site')`, [r, "2025-06-05"]);
    await admin(`update leave_change_requests set status = 'waiting_hr', manager_decided_by = '${U.mgr}' where id = '${rep.change_id}'`);
    await rpc(U.hr, `lc_verify_return($1,true,${rep.unused_days})`, [rep.change_id]);
    const review = ((await rpc(U.fin, `lc_pay_review_list($1)`, [CO.ae])) as unknown as Json[]).find((x) => x.month === "2025-06")!;
    const fid = (await rpc(U.fin, `lc_record_pay_review($1,'difference','Unpaid days were actually worked')`, [review.id])).finding_id as string;
    const send = () => call(U.fin, `update payroll_export_runs set sent_at = now() where id = $1 returning 1`, [run]);
    await expect(send()).rejects.toThrow();
    await expect(rpc(U.fin, `leave_pay_finding_resolve($1, $2::jsonb)`, [fid, JSON.stringify({ finding: "release_as_approved", reason: "Pay as approved" })])).rejects.toThrow(/exception/i);
    const asked = await rpc(U.fin, `payroll_release_exception_request($1, 'Send as approved; adjust next month')`, [run]);
    await rpc(U.ceo1, `payroll_release_exception_decide($1, 'approved', null, $2)`, [asked.exception_id, asked.basis_key]);
    expect((await admin(`select status, released_at is not null as released from leave_pay_findings where id = '${fid}'`))[0]).toEqual({ status: "open", released: true });
    await send();
    const before = (await admin(`select status, sent_at from payroll_export_runs where id = '${run}'`))[0];
    const owed = { finding: "underpaid", payment_confirmed: true, amount: 120, currency: "AED", reason: "Two days were worked, not unpaid" };
    const resolve = () => rpc(U.fin, `leave_pay_finding_resolve($1, $2::jsonb)`, [fid, JSON.stringify(owed)]);
    const count = async () => (await admin(`select count(*)::int as n from leave_pay_findings where leave_request_id = '${r}' and adjustment_id is not null`))[0]!.n;
    // Finance's figure waits for HR's classification; nothing is carried until both have acted
    expect((await resolve()).needs).toBe("hr_classification");
    expect(await count()).toBe(0);
    await rpc(U.hr2, `leave_pay_finding_hr_confirm($1, 'confirmed', null)`, [fid]);
    expect((await resolve()).carried).toBe(true);
    expect((await resolve()).replayed).toBe(true);
    expect(await count()).toBe(1);
    expect((await admin(`select status, sent_at from payroll_export_runs where id = '${run}'`))[0]).toEqual(before);
    expect(await admin(`select count(*)::int as n from payroll_export_lines`)).toEqual([{ n: 0 }]);
  });

  it("the row 105 screen counts each request once, against the period it was sent in, for a person rehired twice", async () => {
    const e = await person({ manager: null });
    await admin(`insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, rehired_at, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status)
      values ('${e}', '${CO.ae}', 1, '2019-01-01', '2020-01-31', '2020-03-01', 'x', '${U.hr}', '2020-03-01', 0, 0, 'none'), ('${e}', '${CO.ae}', 2, '2020-03-01', '2022-01-31', '2022-03-01', 'x', '${U.hr}', '2022-03-01', 0, 0, 'none')`);
    const count = async () => {
      const out = (await db.seed(readFileSync(new URL("../../../supabase/manual-sql/hrb4_105_00_preflight_readonly.sql", import.meta.url), "utf8"))).rows as Json[];
      return Object.fromEntries(out.filter((x) => [5, 7, 9].includes(x.row_no)).map((x) => [x.row_no, Number(x.result)]));
    };
    const before = await count();
    // sent in period 1 and reaching past its last day: one request, although both later rehires are after it
    await admin(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, created_at) values ('${e}', 'annual', '2020-01-30', '2020-02-03', 5, 'approved', '2020-01-02')`);
    const after = await count();
    expect([after[5]! - before[5]!, after[7]! - before[7]!, after[9]! - before[9]!]).toEqual([1, 1, 1]);
  });
});

describe("row 108 over populated data: upgrade, verify, re-run and recovery", () => {
  let db = new RlsTestDatabase();
  const pack = (f: string) => readFileSync(new URL(`../../../supabase/manual-sql/${f}`, import.meta.url), "utf8");
  const admin = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const many = async (sql: string) => (await db.seed(sql)) as unknown as { rows: Json[] } | { rows: Json[] }[];
  const lastRows = async (sql: string) => { const r = await many(sql); return (Array.isArray(r) ? r[r.length - 1]! : r).rows; };
  const call = async (user: string, sql: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(sql, params))).rows[0] as Json;
  const co = randomUUID();
  const hr = randomUUID();
  let n = 0;
  async function person(credit = 9) {
    const id = randomUUID();
    n++;
    await admin(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${id}', 'UP${n}', '${co}', 'AE', 'Up', 'Grade${n}', '2024-01-01');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${id}', 'annual', '2025-01-01', 'accrual', ${credit}, '${hr}');`);
    return id;
  }
  const bal = async (e: string) => Number((await admin(`select coalesce(sum(amount_days), 0) as n from leave_ledger where employee_id = '${e}'`))[0]!.n);
  const seed = async () => {
    await db.seed(`insert into auth.users (id, email) values ('${hr}', 'up-hr@example.test');
      update profiles set is_active = true, account_status = 'active' where id = '${hr}';
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional Upgrade Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${hr}', 'hr_admin', '${co}');`);
  };

  afterAll(async () => { await db.teardown(); });

  it("installing changes no balance and no scheduled exit; an already rehired person is separated only by HR; recovery then refuses", async () => {
    await db.setupBefore(FIX);
    await seed();
    const old = await person(7);
    await call(hr, `select hr_schedule_exit($1, (hr_business_date('AE', now()) - 30), null, 'Before the upgrade')`, [old]);
    await call(hr, `select hr_rehire_employee($1, hr_business_date('AE', now()) - 20, 'Returning before the upgrade')`, [old]);
    const leaving = await person(5);
    await call(hr, `select hr_schedule_exit($1, (hr_business_date('AE', now()) + 10), null, 'Scheduled before the upgrade')`, [leaving]);
    const before = [await admin(`select * from leave_ledger order by id`), await admin(`select id, status, last_day::text from employment_exits order by id`)];
    const pre = await lastRows(pack("hrb4_108_00_preflight_readonly.sql"));
    expect(pre.slice(0, 2).map((r) => r.result)).toEqual(["OK", "OK: not yet"]);
    expect(pre.find((r) => r.row_no === 5)!.result).toBe("1");

    await db.applyMigration(FIX);
    await db.applyMigration(FIX);
    expect([await admin(`select * from leave_ledger order by id`), await admin(`select id, status, last_day::text from employment_exits order by id`)]).toEqual(before);
    expect((await lastRows(pack("hrb4_108_20_verify_readonly.sql"))).filter((r) => r.result !== "OK")).toEqual([]);

    // an old build: recording the earlier period now refuses with what to do; a scheduled exit can still be cancelled
    const period = (await admin(`select id from employment_periods where employee_id = '${old}'`))[0]!.id as string;
    await expect(call(hr, `select hr_reconcile_period_balance($1, 'Old screen')`, [period])).rejects.toThrow(/Separate the earlier balance first/);
    expect(await bal(old)).toBe(7);
    await call(hr, `select lc_separate_old_balance($1, 'Kept on the earlier period, agreed with Finance')`, [period]);
    await call(hr, `select lc_separate_old_balance($1, 'Kept on the earlier period, agreed with Finance')`, [period]);
    expect(await bal(old)).toBe(0);
    expect(Number((await admin(`select separated_annual_days as d from employment_periods where id = '${period}'`))[0]!.d)).toBe(7);
    const exit = (await admin(`select id from employment_exits where employee_id = '${leaving}'`))[0]!.id as string;
    await call(hr, `select hr_cancel_exit($1, 'Staying')`, [exit]);

    await expect(db.seed(pack("hrb4_108_90_rollback.sql"))).rejects.toThrow(/has records that depend on it/);
    await db.seed("rollback");
    // the earlier file's own checks still pass, and its back-out refuses while this one builds on it
    expect((await lastRows(pack("hrb4_105_20_verify_readonly.sql"))).filter((r) => r.result !== "OK")).toEqual([]);
    await expect(db.seed(pack("hrb4_105_90_rollback.sql"))).rejects.toThrow(/Row 108 is installed/);
    await db.seed("rollback");
    expect(await admin(`select 1 from pg_trigger where tgname = 'employment_exit_case_gate'`)).toHaveLength(1);
  }, 240_000);

  it("backed out before use, the earlier behaviour returns; the file can be installed again", async () => {
    await db.teardown();
    db = new RlsTestDatabase();
    await db.setup();
    await seed();
    // the supported order: the later rows come out first (row 108 refuses while any of them is installed)
    for (const name of ["batch4_reports_90_rollback.sql", "batch4_internship_pay_90_rollback.sql", "batch4_internship_90_rollback.sql", "hrb4_108_90_rollback.sql"]) await db.seed(pack(name));
    const e = await person(7);
    await call(hr, `select hr_schedule_exit($1, hr_business_date('AE', now()) - 30, null, 'Old action')`, [e]);
    await call(hr, `select hr_rehire_employee($1, hr_business_date('AE', now()) - 20, 'Returning')`, [e]);
    expect(await bal(e)).toBe(7);
    expect(await admin(`select pronargs from pg_proc where proname = 'exit_leave_record'`)).toEqual([{ pronargs: 8 }]);
    await db.applyMigration(FIX);
    expect((await lastRows(pack("hrb4_108_20_verify_readonly.sql"))).filter((r) => r.result !== "OK")).toEqual([]);
  }, 240_000);

  it("the preflight names what is missing on a partial install instead of passing it", async () => {
    const partial = new RlsTestDatabase();
    try {
      await partial.setupBefore("20270126001700_hr_exit_leave_reconciliation.sql");
      const out = (await partial.seed(pack("hrb4_108_00_preflight_readonly.sql"))) as unknown as { rows: Json[] } | { rows: Json[] }[];
      const first = (Array.isArray(out) ? out[out.length - 1]! : out).rows[0]!;
      expect(first.result).toBe("MISSING: stop. Not installed or only partly installed: row 105, 106, 107");
    } finally {
      await partial.teardown();
    }
  }, 240_000);
});
