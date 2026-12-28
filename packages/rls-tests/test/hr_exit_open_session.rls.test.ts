import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";

// HR Batch 1 round 2, row 93 (migration 20270126000500): what an ALREADY OPEN session can still do after HR's explicit access cutoff and after an emergency suspension,
// WITHOUT any navigation. Every probe below is a direct API call with the person's still-valid token (the harness runs it as `authenticated` with that person's JWT
// claims, exactly as PostgREST does). The app's server actions, route handlers and signed document links use the same token and the same policies, so what is refused here
// is refused there. Nothing in this file calls session_employment_check() (the page check) unless a test says so: that is the "failed page check" case.
// Fictional people and companies only.

const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id() };
const U = { sys1: id(), sys2: id(), hr: id(), ceo2: id(), target: id() };
const E = { hr: id(), target: id() };
const CYCLE = id(); const TEMPLATE = id(); const POLICY = id(); const RUN = id();

type Outcome = "allowed" | "nothing" | "refused";
interface Probe { key: string; kind: "read" | "write" | "document" | "export"; sql: (who: { user: string; emp: string }) => string }

/** Protected HR reads, writes, documents and exports an HR Admin + Finance person of the company (and any employee, for their own record) can reach while active. */
const PROBES: Probe[] = [
  // reads of another person's protected HR records
  { key: "read employees (another person)", kind: "read", sql: () => `select id from employees where id = '${E.target}'` },
  { key: "read private fields (rpc)", kind: "read", sql: () => `select * from employee_private_fields('${E.target}')` },
  { key: "read pay", kind: "read", sql: () => `select id from compensation_details where employee_id = '${E.target}'` },
  { key: "read leave requests", kind: "read", sql: () => `select id from leave_requests where employee_id = '${E.target}'` },
  { key: "read leave ledger", kind: "read", sql: () => `select id from leave_ledger where employee_id = '${E.target}'` },
  { key: "read Recovery ledger", kind: "read", sql: () => `select id from comp_day_ledger where employee_id = '${E.target}'` },
  { key: "read appraisals", kind: "read", sql: () => `select id from appraisals where employee_id = '${E.target}'` },
  { key: "read goals", kind: "read", sql: () => `select id from goals where employee_id = '${E.target}'` },
  { key: "read attendance", kind: "read", sql: () => `select id from attendance_records where employee_id = '${E.target}'` },
  { key: "read timesheets", kind: "read", sql: () => `select id from timesheets where employee_id = '${E.target}'` },
  { key: "read claims", kind: "read", sql: () => `select id from reimbursement_claims where employee_id = '${E.target}'` },
  { key: "read letters issued", kind: "read", sql: () => `select id from generated_letters where employee_id = '${E.target}'` },
  { key: "read audit trail (employees)", kind: "read", sql: () => `select id from audit_log where table_name = 'employees' and record_id = '${E.target}'` },
  { key: "read exit records", kind: "read", sql: () => `select id from employment_exits where company_id = '${CO.a}'` },
  { key: "read role grants of others", kind: "read", sql: () => `select id from user_roles where user_id = '${U.sys1}'` },
  // the person's own record
  { key: "read own employee record", kind: "read", sql: (w) => `select id from employees where id = '${w.emp}'` },
  { key: "read own leave ledger", kind: "read", sql: (w) => `select id from leave_ledger where employee_id = '${w.emp}'` },
  { key: "read own attendance", kind: "read", sql: (w) => `select id from attendance_records where employee_id = '${w.emp}'` },
  // documents: a signed link is issued only for an object the session can read in storage
  { key: "document: employee file object (signed link)", kind: "document", sql: () => `select id from storage.objects where bucket_id = 'employee-documents' and name like '${CO.a}/${E.target}/%'` },
  { key: "document: letter object (signed link)", kind: "document", sql: () => `select id from storage.objects where bucket_id = 'letters' and name like '${CO.a}/${E.target}/%'` },
  { key: "document: employee file record", kind: "document", sql: () => `select id from employee_documents where employee_id = '${E.target}'` },
  { key: "document: upload a new object", kind: "document", sql: () => `insert into storage.objects (bucket_id, name) values ('employee-documents', '${CO.a}/${E.target}/contract/${id()}.pdf') returning id` },
  // exports
  { key: "export: payroll run", kind: "export", sql: () => `select id from payroll_export_runs where id = '${RUN}'` },
  { key: "export: payroll reconciliation file (rpc)", kind: "export", sql: () => `select payroll_reconciliation_export('${RUN}')` },
  { key: "export: headcount list (employees of the company)", kind: "export", sql: () => `select id, first_name, last_name, job_title from employees where company_id = '${CO.a}' and id <> '${E.hr}'` },
  // writes
  { key: "write: edit another person's job title", kind: "write", sql: () => `update employees set job_title = 'Changed' where id = '${E.target}' returning id` },
  { key: "write: schedule another person's exit (rpc)", kind: "write", sql: () => `select hr_schedule_exit('${E.target}', current_date + 40, null, 'Probe')` },
  { key: "write: end another person's employment (older rpc)", kind: "write", sql: () => `select terminate_employee('${E.target}', current_date - 1)` },
  { key: "write: add an appraisal", kind: "write", sql: (w) => `insert into appraisals (employee_id, cycle_id, appraiser_id) values ('${E.target}', '${CYCLE}', '${w.user}') returning id` },
  { key: "write: add an attendance record", kind: "write", sql: () => `insert into attendance_records (employee_id, work_date) values ('${E.target}', current_date - 3) returning id` },
  { key: "write: add a document record", kind: "write", sql: () => `insert into employee_documents (employee_id, document_type, file_path) values ('${E.target}', 'contract', '${CO.a}/${E.target}/contract/${id()}.pdf') returning id` },
  { key: "write: add a pay record", kind: "write", sql: (w) => `insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${E.target}', current_date, 2000, 'AED', '${w.user}') returning id` },
  { key: "write: grant a role (employee)", kind: "write", sql: (w) => `insert into user_roles (user_id, role, company_id, granted_by) values ('${U.target}', 'line_manager', '${CO.a}', '${w.user}') returning id` },
  { key: "write: ask for own leave (rpc)", kind: "write", sql: () => `select submit_leave_request('sick', current_date + 20, current_date + 20, false, false, 1, 'Probe')` },
];

describe("An already open session after the access cutoff and after an emergency suspension (HR Batch 1 round 2, row 93)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const one = async <T = Row>(sql: string) => (await admin<T>(sql))[0]!;
  const commit = <T = Row>(user: string, sql: string) => db.asUserCommit(user, async (q) => (await q(sql)).rows as T[]);
  const call = async (user: string, sql: string) => (await commit<{ r: Row }>(user, `select ${sql} as r`))[0]!.r;
  let n = 0;

  /** One probe as the person, in a transaction that is always rolled back: nothing a probe writes is kept. */
  async function probe(who: { user: string; emp: string }, p: Probe): Promise<Outcome> {
    try {
      const rows = await db.asUser(who.user, async (q) => (await q(p.sql(who))).rows);
      return rows.length > 0 ? "allowed" : "nothing";
    } catch {
      return "refused";
    }
  }
  async function matrix(who: { user: string; emp: string }): Promise<Record<string, Outcome>> {
    const out: Record<string, Outcome> = {};
    for (const p of PROBES) out[p.key] = await probe(who, p);
    return out;
  }
  const allowed = (m: Record<string, Outcome>) => Object.entries(m).filter(([, v]) => v === "allowed").map(([k]) => k);

  /** A fictional person with a linked active account, an employee record with data of their own, and the given roles in company A. */
  async function leaver(roles: string[] = ["hr_admin", "finance"], company = CO.a) {
    const user = id(); const emp = id(); n += 1;
    await admin(`
      insert into auth.users (id, email) values ('${user}', 'open-session-${n}@example.test');
      update profiles set account_status = 'active' where id = '${user}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${emp}', '${user}', 'OS-${n}', '${company}', 'AE', 'Open', 'Session ${n}', '2024-01-01');
      ${roles.map((r) => `insert into user_roles (user_id, role, company_id) values ('${user}', '${r}', ${r === "sys_admin" ? "null" : `'${company}'`});`).join("\n")}
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${emp}', 'annual', current_date - 30, 'accrual', 3, 'policy_run', '${U.hr}');
      insert into attendance_records (employee_id, work_date) values ('${emp}', current_date - 1);
    `);
    return { user, emp };
  }
  const account = (user: string) => one<{ status: string; active: boolean }>(`select account_status::text as status, is_active as active from profiles where id = '${user}'`);
  const exitOf = (emp: string) => one(`select id, status, access_applied_at, access_outcome, access_blocker, access_checked_at from employment_exits where employee_id = '${emp}' order by scheduled_at desc limit 1`);
  const scheduleDue = async (emp: string, lastDayOffset = 30) => {
    // HR records a future last day with a separate, earlier access cutoff; then the cutoff instant passes (the row is moved into the past, as time would).
    const r = await call(U.hr, `hr_schedule_exit('${emp}', (hr_business_date('AE', now()) + ${lastDayOffset}), now() + interval '2 hours', 'Resignation accepted')`);
    await admin(`update employment_exits set access_cutoff_at = now() - interval '1 minute' where id = '${r.exit.id}'`);
    return r.exit.id as string;
  };
  const targetState = () => one(`select job_title, employment_status::text as status, (select count(*)::int from appraisals where employee_id = e.id) as appraisals,
      (select count(*)::int from attendance_records where employee_id = e.id) as attendance, (select count(*)::int from employee_documents where employee_id = e.id) as documents,
      (select count(*)::int from compensation_details where employee_id = e.id) as pay, (select count(*)::int from employment_exits where employee_id = e.id) as exits,
      (select count(*)::int from user_roles where user_id = e.user_id) as roles, (select count(*)::int from storage.objects where name like '${CO.a}/' || e.id || '/%') as objects
      from employees e where e.id = '${E.target}'`);

  beforeAll(async () => {
    await db.setup();
    await agreedCaseForEveryExit(db); // row 108: these tests are about what follows an exit
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Aurora Test Trading', 'AE', 'AED'), ('${CO.b}', 'Borealis Test Works', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', 'os-${k}@example.test')`).join(", ")};
      update profiles set account_status = 'active';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.hr}', '${U.hr}', 'OS-HR', '${CO.a}', 'AE', 'Hana', 'Tester', '2023-01-01'), ('${E.target}', '${U.target}', 'OS-T', '${CO.a}', 'AE', 'Tom', 'Target', '2024-01-01');
      insert into user_roles (user_id, role, company_id) values ('${U.sys1}', 'sys_admin', null), ('${U.sys2}', 'sys_admin', null), ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.ceo2}', 'ceo', '${CO.a}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 401, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${U.hr}', '${U.ceo2}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${POLICY}', 'sick', 'Sick Leave', 'monthly_accrual');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${E.target}', '2024-01-01', 1000, 'AED', '${U.hr}');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${E.target}', 'annual', current_date - 30, 'accrual', 5, 'policy_run', '${U.hr}');
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, created_by) values ('${E.target}', current_date - 30, 'earned', 1, 'manager_grant', '${U.hr}');
      insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days) values ('${E.target}', 'sick', current_date + 5, current_date + 6, 2);
      insert into storage.buckets (id, name) values ('employee-documents', 'employee-documents'), ('letters', 'letters') on conflict do nothing;
      insert into employee_documents (employee_id, document_type, file_path) values ('${E.target}', 'contract', '${CO.a}/${E.target}/contract/c.pdf');
      insert into storage.objects (bucket_id, name) values ('employee-documents', '${CO.a}/${E.target}/contract/c.pdf'), ('letters', '${CO.a}/${E.target}/l.pdf');
      insert into performance_cycles (id, company_id, name, period_start, period_end) values ('${CYCLE}', '${CO.a}', '2026', '2026-01-01', '2026-12-31');
      insert into appraisals (employee_id, cycle_id, appraiser_id) values ('${E.target}', '${CYCLE}', '${U.hr}');
      insert into goals (employee_id, cycle_id, title) values ('${E.target}', '${CYCLE}', 'A fictional goal');
      insert into attendance_records (employee_id, work_date) values ('${E.target}', current_date - 1);
      insert into timesheets (employee_id, period_start, period_end) values ('${E.target}', current_date - 14, current_date - 8);
      insert into letter_templates (id, company_id, template_type, name, body_template) values ('${TEMPLATE}', '${CO.a}', 'salary_certificate', 'Salary certificate', 'Body');
      insert into generated_letters (employee_id, template_id, generated_by, file_path) values ('${E.target}', '${TEMPLATE}', '${U.hr}', '${CO.a}/${E.target}/l.pdf');
      insert into reimbursement_claims (employee_id, currency) values ('${E.target}', 'AED');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ('${RUN}', '${CO.a}', 11, 2026, '${U.hr}');
      update employees set job_title = 'Technician' where id = '${E.target}';
    `);
  }, 120_000);
  afterAll(async () => db.teardown());

  // The probes that an ACTIVE HR Admin + Finance person passes. Everything else in PROBES is something this role never had (kept in the list so a later widening shows up).
  let baseline: string[] = [];

  it("baseline: an active HR Admin and Finance person reaches the protected reads, writes, documents and exports probed here", async () => {
    const p = await leaver();
    // an exit record of somebody else exists in the company, so "read exit records" has something to read
    const other = await leaver([]);
    await call(U.hr, `hr_schedule_exit('${other.emp}', (hr_business_date('AE', now()) + 60), null, 'Fixed-term contract ends')`);
    const m = await matrix(p);
    baseline = allowed(m);
    if (process.env.EXIT_PROBE_OUT) writeFileSync(process.env.EXIT_PROBE_OUT + ".baseline.json", JSON.stringify(m, null, 2));
    // every kind is represented, so the later "nothing is reachable" assertions are not empty
    for (const kind of ["read", "write", "document", "export"] as const) {
      expect(PROBES.filter((x) => x.kind === kind && baseline.includes(x.key)).length, kind).toBeGreaterThanOrEqual(2);
    }
    expect(baseline.length).toBeGreaterThanOrEqual(25);
  });

  it("before the cutoff nothing is taken away: a scheduled exit with a future cutoff leaves the open session exactly as it was", async () => {
    const p = await leaver();
    await call(U.hr, `hr_schedule_exit('${p.emp}', (hr_business_date('AE', now()) + 30), now() + interval '2 hours', 'Resignation accepted')`);
    expect(allowed(await matrix(p))).toEqual(baseline);
  });

  it("DELAYED PROCESSING: the cutoff instant has passed, the daily run has not run and the person has not navigated: the open session reaches nothing protected", async () => {
    const p = await leaver();
    await scheduleDue(p.emp);
    const before = await targetState();
    // nothing has processed the exit: the account row still says active, and the exit still says access not applied
    expect(await account(p.user)).toEqual({ status: "active", active: true });
    expect(await exitOf(p.emp)).toMatchObject({ status: "scheduled", access_applied_at: null });
    const m = await matrix(p);
    if (process.env.EXIT_PROBE_OUT) writeFileSync(process.env.EXIT_PROBE_OUT + ".due-unprocessed.json", JSON.stringify(m, null, 2));
    expect(allowed(m)).toEqual([]);
    expect(await targetState()).toEqual(before); // and nothing was written
    // the probes did not process anything either (still waiting for the run, HR's Apply now or a page load)
    expect(await account(p.user)).toEqual({ status: "active", active: true });
    // employment itself has not ended early
    expect((await one(`select employment_status::text as s from employees where id = '${p.emp}'`)).s).toBe("active");
  });

  it("BLOCKED DEACTIVATION: the only CEO of a company cannot be deactivated, the blocker is recorded, the account stays active, and the open session still reaches nothing protected", async () => {
    const p = await leaver();
    // also the only CEO of company B (which has no other CEO or CTO): the existing continuity rule refuses to deactivate such an account
    await admin(`insert into user_roles (user_id, role, company_id) values ('${p.user}', 'ceo', '${CO.b}')`);
    const exit = await scheduleDue(p.emp);
    const run = await one<{ r: Row }>(`select hr_process_due_exits() as r`);
    expect(run.r.access_blocked.map((b: Row) => b.exit_id)).toContain(exit);
    expect(await account(p.user)).toEqual({ status: "active", active: true }); // the continuity rule held: not deactivated
    expect((await exitOf(p.emp)).access_blocker).toMatch(/only CEO or CTO of Borealis Test Works/);
    const m = await matrix(p);
    if (process.env.EXIT_PROBE_OUT) writeFileSync(process.env.EXIT_PROBE_OUT + ".blocked.json", JSON.stringify(m, null, 2));
    expect(allowed(m)).toEqual([]);
    // their own company's records too (the CEO role of company B)
    expect(await db.asUser(p.user, async (q) => (await q(`select id from employment_exits where company_id = '${CO.b}'`)).rows)).toHaveLength(0);
  });

  it("EMERGENCY SUSPENSION: a System Administrator deactivates the account; the open session reaches nothing protected from that moment", async () => {
    const p = await leaver();
    expect(allowed(await matrix(p))).toEqual(baseline);
    await commit(U.sys1, `select set_account_status('${p.user}', 'deactivated', 'Emergency suspension')`);
    const before = await targetState();
    const m = await matrix(p);
    if (process.env.EXIT_PROBE_OUT) writeFileSync(process.env.EXIT_PROBE_OUT + ".suspended.json", JSON.stringify(m, null, 2));
    expect(allowed(m)).toEqual([]);
    expect(await targetState()).toEqual(before);
    // suspension is not an exit: employment and balances are untouched
    expect((await one(`select employment_status::text as s from employees where id = '${p.emp}'`)).s).toBe("active");
  });

  it("FAILED PAGE CHECK: the page check is never called (or fails); once the daily run has applied the cutoff the open session reaches nothing protected", async () => {
    const p = await leaver();
    await scheduleDue(p.emp);
    const run = await one<{ r: Row }>(`select hr_process_due_exits() as r`);
    expect(run.r.deactivated_user_ids).toContain(p.user);
    expect(await account(p.user)).toEqual({ status: "deactivated", active: false });
    const m = await matrix(p);
    if (process.env.EXIT_PROBE_OUT) writeFileSync(process.env.EXIT_PROBE_OUT + ".processed.json", JSON.stringify(m, null, 2));
    expect(allowed(m)).toEqual([]);
  });
  it("BLOCKER SHOWN BEFORE THE CUTOFF: a deactivation that will be refused is recorded on the exit while the cutoff is still ahead, is listed by the daily run, and clears once resolved", async () => {
    const p = await leaver();
    // fixture: this person is the ONLY CEO of company B (the earlier test's person is taken off it)
    await admin(`delete from user_roles where role = 'ceo' and company_id = '${CO.b}'; insert into user_roles (user_id, role, company_id) values ('${p.user}', 'ceo', '${CO.b}')`);
    const r = await call(U.hr, `hr_schedule_exit('${p.emp}', (hr_business_date('AE', now()) + 30), now() + interval '3 days', 'Resignation accepted')`);
    // recorded at scheduling, while nothing is due and nothing has been taken away
    expect(r.exit.access_blocker).toMatch(/only CEO or CTO of Borealis Test Works/);
    expect(r.exit.access_applied_at).toBeNull();
    expect(allowed(await matrix(p))).toEqual(baseline);
    const run = (await one<{ r: Row }>(`select hr_process_due_exits() as r`)).r;
    expect(run.access_blocked_ahead.map((b: Row) => b.exit_id)).toContain(r.exit.id);
    expect(run.access_blocked.map((b: Row) => b.exit_id)).not.toContain(r.exit.id);
    expect(await account(p.user)).toEqual({ status: "active", active: true });
    // HR reads it on the exit record (the Alerts queue and the profile read this row)
    expect((await db.asUser(U.hr, async (q) => (await q(`select access_blocker from employment_exits where id = '${r.exit.id}'`)).rows))[0]!.access_blocker).toMatch(/only CEO or CTO/);
    // resolved by a System Administrator (another CEO for company B): the next run clears the note, still before the cutoff
    const second = id();
    await admin(`insert into auth.users (id, email) values ('${second}', 'open-session-second-ceo@example.test'); update profiles set account_status = 'active' where id = '${second}';
      insert into user_roles (user_id, role, company_id) values ('${second}', 'ceo', '${CO.b}')`);
    const run2 = (await one<{ r: Row }>(`select hr_process_due_exits() as r`)).r;
    expect(run2.access_blocked_ahead.map((b: Row) => b.exit_id)).not.toContain(r.exit.id);
    expect((await exitOf(p.emp)).access_blocker).toBeNull();
    expect(await account(p.user)).toEqual({ status: "active", active: true }); // nothing is applied early
    await admin(`delete from user_roles where user_id = '${second}'`);
  });

  it("LAST ADMINISTRATOR: continuity is kept (the account is not deactivated and can still appoint a successor) but every other access closes at the cutoff", async () => {
    // the leaver is a System Administrator and HR Admin; the other administrators are suspended for this test, so the leaver is the last active one
    const p = await leaver(["hr_admin", "finance", "sys_admin"]);
    await admin(`update profiles set is_active = false, account_status = 'deactivated' where id in ('${U.sys1}', '${U.sys2}')`);
    try {
      const exit = await scheduleDue(p.emp);
      const run = (await one<{ r: Row }>(`select hr_process_due_exits() as r`)).r;
      expect(run.access_blocked.map((b: Row) => b.exit_id)).toContain(exit);
      expect((await exitOf(p.emp)).access_blocker).toMatch(/last active System Administrator/);
      expect(await account(p.user)).toEqual({ status: "active", active: true });
      const answers = (await db.asUser(p.user, async (q) => (await q(`select has_role('sys_admin') as sys, has_role('hr_admin', '${CO.a}') as hr, has_role('finance', '${CO.a}') as fin,
        current_employee_id() as me, pay_session_active() as active, (select count(*)::int from compensation_details) as pay, (select count(*)::int from employees) as staff`)).rows))[0]!;
      // The session stays usable ONLY as a System Administrator: no HR Admin or Finance role, no own-record access.
      expect(answers).toMatchObject({ sys: true, hr: false, fin: false, me: null, active: true });
      const check = (await db.asUserCommit(p.user, async (q) => (await q("select session_employment_check() as r")).rows))[0]!.r as Row;
      expect(check).toMatchObject({ active: true, account_active: true, access_held: true, continuity_admin: true });
      // the one thing continuity is for: appointing a successor (the People & Access role grant is a plain insert under the sys_admin policy)
      const successor = id();
      await admin(`insert into auth.users (id, email) values ('${successor}', 'open-session-successor@example.test'); update profiles set account_status = 'active' where id = '${successor}';`);
      await db.asUserCommit(p.user, async (q) => q(`insert into user_roles (user_id, role, company_id) values ('${successor}', 'sys_admin', null)`));
      // with a successor in place the exception ends by itself, and the next run deactivates the account
      expect((await db.asUser(p.user, async (q) => (await q(`select has_role('sys_admin') as sys`)).rows))[0]!.sys).toBe(false);
      const run2 = (await one<{ r: Row }>(`select hr_process_due_exits() as r`)).r;
      expect(run2.deactivated_user_ids).toContain(p.user);
      expect(await account(p.user)).toEqual({ status: "deactivated", active: false });
      await admin(`delete from user_roles where user_id = '${successor}'; update profiles set is_active = false, account_status = 'deactivated' where id = '${successor}';`);
    } finally {
      await admin(`update profiles set is_active = true, account_status = 'active' where id in ('${U.sys1}', '${U.sys2}')`);
    }
  });

  it("a passed cutoff cannot be undone by reactivating the account: HR cancels the scheduled exit first, and then nothing of the cutoff remains", async () => {
    const p = await leaver();
    const exit = await scheduleDue(p.emp);
    await one(`select hr_process_due_exits() as r`);
    expect(await account(p.user)).toEqual({ status: "deactivated", active: false });
    await expect(commit(U.sys1, `select set_account_status('${p.user}', 'active', 'Asked by their manager')`)).rejects.toThrow(/access cutoff for this person and it has passed/);
    expect(await account(p.user)).toEqual({ status: "deactivated", active: false });
    await call(U.hr, `hr_cancel_exit('${exit}', 'Staying after all')`);
    await commit(U.sys1, `select set_account_status('${p.user}', 'active', 'Exit cancelled by HR')`);
    expect(allowed(await matrix(p))).toEqual(baseline);
  });
});
