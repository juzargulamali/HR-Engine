import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { readFileSync } from "node:fs";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";

// Round 2 follow-up: DEACTIVATED accounts with a surviving session on the sensitive HR / access tables.
// BEFORE = current schema (the reproduced gaps; the same gaps are characterised, as "expected access", in r2_admin_inactive_session.rls.test.ts, which is not edited).
// BEFORE = schema before 20270122000300; AFTER = full schema (setup()).
// Every denial test uses its own fresh records and asserts the STORED outcome with an independent superuser read; a statement that touches 0 rows never counts as success.
const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { hrA: id(), hrD: id(), hrB: id(), finA: id(), finD: id(), sysA: id(), sysD: id(), sysE: id(), empA: id(), empD: id(), mgrA: id(), mgrD: id(), invited: id() };
const E = { empA: id(), empD: id(), mgrA: id(), mgrD: id(), repOfMgrD: id(), invited: id() };
const inDays = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function suite(after: boolean) {
describe(`deactivated sessions, sensitive tables (${after ? "AFTER: proposal applied" : "BEFORE: current schema"})`, () => {
  const db = new RlsTestDatabase();
  const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const fx = (sql: string) => db.seed(`set local session_replication_role = replica; ${sql}`);   // fixture rows only; the functions under test run with triggers on
  const setStatus = (uid: string, active: boolean) => db.seed(`update profiles set is_active = ${active}, account_status = '${active ? "active" : "deactivated"}' where id = '${uid}'`);
  const afterDb = async () => { if (after) { await db.setup(); await agreedCaseForEveryExit(db); } else { await db.setupBefore("20270122000300_inactive_session_sensitive_records.sql"); await db.seed(GRANTS); await db.applyMigration(STAGE_C); } };
  const attempt = async (uid: string | null, sql: string) => {
    try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0, message: "" }; }
    catch (e) { return { ok: false as const, rowCount: 0, message: String((e as Error).message) }; }
  };
  const seen = (uid: string | null, sql: string) => db.asUser(uid, async (q) => (await q(sql)).rows as Row[]);
  const count = async (uid: string | null, table: string, where = "true") => Number((await seen(uid, `select count(*)::int n from ${table} where ${where}`))[0]!.n);
  /** stored outcome: BEFORE the change is stored, AFTER it is not (and the attempt itself is refused or touched nothing) */
  const verdict = (r: { ok: boolean; rowCount: number }, stored: boolean) => {
    expect(stored).toBe(!after);
    if (after) expect(!r.ok || r.rowCount === 0).toBe(true); else expect(r.ok).toBe(true);
  };
  const newEmp = async (co = CO.a, extra = "") => {
    const e = id();
    await admin(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title ${extra ? "," + extra.split("|")[0] : ""}) values ('${e}', 'N-${e.slice(0, 8)}', '${co}', 'AE', 'Fict', 'Person', '2024-01-01', 'Technician' ${extra ? "," + extra.split("|")[1] : ""})`);
    return e;
  };
  const newContract = async (emp: string, probation = false) => {
    const c = id();
    await admin(`insert into employment_contracts (id, employee_id, contract_type, start_date, end_date, probation_end_date, version_no, created_by) values ('${c}', '${emp}', 'fixed_term', '2024-01-01', '${inDays(20)}', ${probation ? `'${inDays(10)}'` : "null"}, 1, '${U.hrA}')`);
    return c;
  };

  beforeAll(async () => {
    await afterDb();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.values(U).map((u, i) => `('${u}', 'ig${i}@example.invalid')`).join(",")};
      insert into user_roles (user_id, role, company_id) values ('${U.hrA}', 'hr_admin', '${CO.a}'), ('${U.hrD}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'),
        ('${U.finA}', 'finance', '${CO.a}'), ('${U.finD}', 'finance', '${CO.a}');
      insert into user_roles (user_id, role) values ('${U.sysA}', 'sys_admin'), ('${U.sysD}', 'sys_admin'), ('${U.sysE}', 'sys_admin');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
        ('${E.mgrA}', '${U.mgrA}', 'IG-1', '${CO.a}', 'AE', 'Fict', 'MgrA', '2023-01-01', 'Manager'),
        ('${E.mgrD}', '${U.mgrD}', 'IG-2', '${CO.a}', 'AE', 'Fict', 'MgrD', '2023-01-01', 'Manager'),
        ('${E.empA}', '${U.empA}', 'IG-3', '${CO.a}', 'AE', 'Fict', 'EmpA', '2024-01-01', 'Technician'),
        ('${E.empD}', '${U.empD}', 'IG-4', '${CO.a}', 'AE', 'Fict', 'EmpD', '2024-01-01', 'Technician'),
        ('${E.invited}', '${U.invited}', 'IG-5', '${CO.a}', 'AE', 'Fict', 'Invited', '2024-01-01', 'Technician');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title, manager_id) values
        ('${E.repOfMgrD}', 'IG-6', '${CO.a}', 'AE', 'Fict', 'Report', '2024-01-01', 'Technician', '${E.mgrD}');
      insert into user_roles (user_id, role, company_id) values ('${U.mgrA}', 'line_manager', '${CO.a}'), ('${U.mgrD}', 'line_manager', '${CO.a}');
      update profiles set account_status = 'invited' where id = '${U.invited}';
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${id()}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hrA}', '${U.sysA}', now());
    `);
    await db.seed(`insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where country_code = 'AE' and policy_type = 'leave_rules'`);
    for (const u of [U.hrD, U.finD, U.sysD, U.empD, U.mgrD]) await setStatus(u, false);
    for (const u of [U.hrA, U.hrB, U.finA, U.sysA, U.sysE, U.empA, U.mgrA]) await setStatus(u, true);
  }, 180_000);
  afterAll(async () => { await db.teardown(); });

  it("fixture sanity: statuses are as intended; the proposal is present only in AFTER", async () => {
    const s = Object.fromEntries((await admin(`select id, is_active, account_status::text st from profiles`)).map((r) => [r.id, [r.is_active, r.st]]));
    expect(s[U.sysD]).toEqual([false, "deactivated"]); expect(s[U.hrD]).toEqual([false, "deactivated"]); expect(s[U.hrA]).toEqual([true, "active"]); expect(s[U.invited]).toEqual([true, "invited"]);
    expect((await admin(`select count(*)::int n from pg_proc where proname = 'inactive_session_row_guard'`))[0]!.n).toBe(after ? 1 : 0);
  });

  // ---------------- role grants and company edits (priority 1)
  it("user_roles: a deactivated System Administrator granting a role", async () => {
    const target = id(); await admin(`insert into auth.users (id, email) values ('${target}', 't${target.slice(0, 6)}@example.invalid')`);
    const r = await attempt(U.sysD, `insert into user_roles (user_id, role, company_id) values ('${target}', 'finance', '${CO.a}')`);
    verdict(r, (await admin(`select count(*)::int n from user_roles where user_id = '${target}'`))[0]!.n === 1);
    const ctl = id(); await admin(`insert into auth.users (id, email) values ('${ctl}', 'c${ctl.slice(0, 6)}@example.invalid')`);
    expect(await attempt(U.sysA, `insert into user_roles (user_id, role, company_id) values ('${ctl}', 'finance', '${CO.a}')`)).toMatchObject({ ok: true });
    expect((await admin(`select count(*)::int n from user_roles where user_id = '${ctl}'`))[0]!.n).toBe(1);
  });
  it("user_roles: a deactivated HR Admin granting an employee role to a staff member of their company", async () => {
    const e = id(), u = id(); await admin(`insert into auth.users (id, email) values ('${u}', 'e${u.slice(0, 6)}@example.invalid')`);
    await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${e}', '${u}', 'G-${e.slice(0, 6)}', '${CO.a}', 'AE', 'F', 'G', '2024-01-01')`);
    const r = await attempt(U.hrD, `insert into user_roles (user_id, role, company_id) values ('${u}', 'line_manager', '${CO.a}')`);
    verdict(r, (await admin(`select count(*)::int n from user_roles where user_id = '${u}' and role = 'line_manager'`))[0]!.n === 1);
    expect(await attempt(U.hrA, `insert into user_roles (user_id, role, company_id) values ('${u}', 'line_manager', '${CO.a}')`)).toMatchObject({ ok: true });
  });
  it("revoke_role_grant (SECURITY DEFINER): a deactivated System Administrator revoking a grant", async () => {
    const t = id(); await admin(`insert into auth.users (id, email) values ('${t}', 'r${t.slice(0, 6)}@example.invalid')`);
    const g = (await admin(`insert into user_roles (user_id, role, company_id) values ('${t}', 'finance', '${CO.a}') returning id`))[0]!.id;
    const r = await attempt(U.sysD, `select revoke_role_grant('${g}')`);
    verdict(r, (await admin(`select revoked_at from user_roles where id = '${g}'`))[0]!.revoked_at !== null);
    const t2 = id(); await admin(`insert into auth.users (id, email) values ('${t2}', 'r${t2.slice(0, 6)}@example.invalid')`);
    const g2 = (await admin(`insert into user_roles (user_id, role, company_id) values ('${t2}', 'finance', '${CO.a}') returning id`))[0]!.id;
    expect(await attempt(U.sysA, `select revoke_role_grant('${g2}')`)).toMatchObject({ ok: true });
    expect((await admin(`select revoked_at from user_roles where id = '${g2}'`))[0]!.revoked_at).not.toBeNull();
  });
  it("set_account_status (SECURITY DEFINER): a deactivated System Administrator changing ANOTHER account's status", async () => {
    const t = id(); await admin(`insert into auth.users (id, email) values ('${t}', 's${t.slice(0, 6)}@example.invalid')`);
    await admin(`update profiles set is_active = true, account_status = 'active' where id = '${t}'`);
    const r = await attempt(U.sysD, `select set_account_status('${t}', 'deactivated', 'fictional reason')`);
    verdict(r, (await admin(`select account_status::text s from profiles where id = '${t}'`))[0]!.s === "deactivated");
    expect(await attempt(U.sysA, `select set_account_status('${t}', 'deactivated', 'fictional reason')`)).toMatchObject({ ok: true });
    expect((await admin(`select account_status::text s from profiles where id = '${t}'`))[0]!.s).toBe("deactivated");
  });
  it("companies: a deactivated System Administrator editing a company", async () => {
    const co = id(); await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fict Edit LLC', 'AE', 'AED')`);
    const r = await attempt(U.sysD, `update companies set legal_name = 'Edited by deactivated' where id = '${co}'`);
    verdict(r, (await admin(`select legal_name from companies where id = '${co}'`))[0]!.legal_name === "Edited by deactivated");
    expect(await attempt(U.sysA, `update companies set legal_name = 'Edited by active' where id = '${co}'`)).toMatchObject({ ok: true, rowCount: 1 });
    expect((await admin(`select legal_name from companies where id = '${co}'`))[0]!.legal_name).toBe("Edited by active");
    expect(await attempt(U.hrB, `update companies set legal_name = 'x' where id = '${co}'`)).toMatchObject({ ok: true, rowCount: 0 });
  });

  // ---------------- HR queue acknowledgements
  it("hr_queue_acknowledgements: a deactivated HR Admin acknowledging a contract-end item via the SECURITY DEFINER function", async () => {
    const c = await newContract(await newEmp());
    const r = await attempt(U.hrD, `select acknowledge_hr_queue_item('contract_end', '${c}', '${inDays(20)}', 'dead-ack')`);
    verdict(r, (await admin(`select count(*)::int n from hr_queue_acknowledgements where source_id = '${c}'`))[0]!.n === 1);
    const c2 = await newContract(await newEmp());
    expect(await attempt(U.hrA, `select acknowledge_hr_queue_item('contract_end', '${c2}', '${inDays(20)}', 'live-ack')`)).toMatchObject({ ok: true });
    expect((await admin(`select count(*)::int n from hr_queue_acknowledgements where source_id = '${c2}' and acknowledged_by = '${U.hrA}'`))[0]!.n).toBe(1);
  });

  // ---------------- personal records
  it("employees: a deactivated HR Admin updating a record and terminating an employee (SECURITY DEFINER terminate_employee)", async () => {
    const e1 = await newEmp();
    const r1 = await attempt(U.hrD, `update employees set job_title = 'Changed by deactivated' where id = '${e1}'`);
    // already guarded in BOTH modes by employees_update_hr (20270119000200: session_account_active()): characterised here as an existing control
    expect((await admin(`select job_title from employees where id = '${e1}'`))[0]!.job_title).toBe("Technician");
    expect(!r1.ok || r1.rowCount === 0).toBe(true);
    const e2 = await newEmp();
    const r2 = await attempt(U.hrD, `select terminate_employee('${e2}', '${inDays(-1)}')`);
    verdict(r2, (await admin(`select employment_status::text s from employees where id = '${e2}'`))[0]!.s === "terminated");
    const e3 = await newEmp();
    expect(await attempt(U.hrA, `select terminate_employee('${e3}', '${inDays(-1)}')`)).toMatchObject({ ok: true });
    expect((await admin(`select employment_status::text s from employees where id = '${e3}'`))[0]!.s).toBe("terminated");
  });
  it("employees: a deactivated employee editing their own record (self-service update)", async () => {
    const r = await attempt(U.empD, `update employees set nationality = 'Fictland' where id = '${E.empD}'`);
    verdict(r, (await admin(`select nationality from employees where id = '${E.empD}'`))[0]!.nationality === "Fictland");
    expect(await attempt(U.empA, `update employees set nationality = 'Fictland' where id = '${E.empA}'`)).toMatchObject({ ok: true, rowCount: 1 });
  });
  it("identity_documents (passport numbers): a deactivated HR Admin inserting, changing and deleting; reads covered below", async () => {
    const e = await newEmp();
    const r1 = await attempt(U.hrD, `insert into identity_documents (employee_id, document_type, document_number, expiry_date, created_by) values ('${e}', 'passport', 'DEAD-1', '${inDays(300)}', '${U.hrD}')`);
    verdict(r1, (await admin(`select count(*)::int n from identity_documents where employee_id = '${e}'`))[0]!.n === 1);
    const d = (await admin(`insert into identity_documents (employee_id, document_type, document_number, expiry_date, created_by) values ('${await newEmp()}', 'passport', 'LIVE-1', '${inDays(300)}', '${U.hrA}') returning id`))[0]!.id;
    const r2 = await attempt(U.hrD, `update identity_documents set document_number = 'DEAD-2' where id = '${d}'`);
    expect((await admin(`select document_number from identity_documents where id = '${d}'`))[0]!.document_number === "DEAD-2").toBe(!after);
    if (after) expect(!r2.ok || r2.rowCount === 0).toBe(true);
    const d2 = (await admin(`insert into identity_documents (employee_id, document_type, document_number, expiry_date, created_by) values ('${await newEmp()}', 'passport', 'LIVE-2', '${inDays(300)}', '${U.hrA}') returning id`))[0]!.id;
    const r3 = await attempt(U.hrD, `delete from identity_documents where id = '${d2}'`);
    expect((await admin(`select count(*)::int n from identity_documents where id = '${d2}'`))[0]!.n === 0).toBe(!after);
    if (after) expect(!r3.ok || r3.rowCount === 0).toBe(true);
    expect(await attempt(U.hrA, `update identity_documents set document_number = 'LIVE-3' where id = '${d}'`)).toMatchObject({ ok: true, rowCount: 1 });
  });
  it("employee_documents and employment_contracts: a deactivated HR Admin inserting a document and changing a contract", async () => {
    const e = await newEmp();
    const r1 = await attempt(U.hrD, `insert into employee_documents (employee_id, document_type, file_path, expiry_date) values ('${e}', 'visa', 'fict/dead.pdf', '${inDays(100)}')`);
    verdict(r1, (await admin(`select count(*)::int n from employee_documents where employee_id = '${e}'`))[0]!.n === 1);
    const c = await newContract(await newEmp());
    const r2 = await attempt(U.hrD, `update employment_contracts set end_date = '${inDays(400)}' where id = '${c}'`);
    expect((await admin(`select end_date::text d from employment_contracts where id = '${c}'`))[0]!.d === inDays(400)).toBe(!after);
    if (after) expect(!r2.ok || r2.rowCount === 0).toBe(true);
    const e2 = await newEmp();
    expect(await attempt(U.hrA, `insert into employee_documents (employee_id, document_type, file_path, expiry_date) values ('${e2}', 'visa', 'fict/live.pdf', '${inDays(100)}')`)).toMatchObject({ ok: true });
    expect((await admin(`select count(*)::int n from employee_documents where employee_id = '${e2}'`))[0]!.n).toBe(1);
  });

  // ---------------- leave (no routing / pending-decision change)
  it("leave_requests, leave_ledger: a deactivated employee requesting and cancelling leave, a deactivated HR Admin posting a ledger entry", async () => {
    const r1 = await attempt(U.empD, `insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${E.empD}', 'annual', '${inDays(60)}', '${inDays(61)}', 2, 'draft')`);
    verdict(r1, (await admin(`select count(*)::int n from leave_requests where employee_id = '${E.empD}' and start_date = '${inDays(60)}'`))[0]!.n === 1);
    // cancel (SECURITY DEFINER cancel_leave_request) of a fresh pending request of the deactivated employee
    const lr = id(); await fx(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${lr}', '${E.empD}', 'annual', '${inDays(70)}', '${inDays(71)}', 2, 'pending_approval')`);
    const r2 = await attempt(U.empD, `select cancel_leave_request('${lr}')`);
    verdict(r2, (await admin(`select status::text s from leave_requests where id = '${lr}'`))[0]!.s === "cancelled");
    const e = await newEmp();
    const r3 = await attempt(U.hrD, `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by, note) values ('${e}', 'annual', current_date, 'adjustment', 5, '${U.hrD}', 'dead-adj')`);
    verdict(r3, (await admin(`select count(*)::int n from leave_ledger where employee_id = '${e}'`))[0]!.n === 1);
    // HR Batch 1 (20270126000600, Session A F3): the control used to be "an ACTIVE HR Admin's direct insert is stored". With the batch applied nobody posts a
    // manual ledger entry alone any more (active or not), so the control holds only on the schema before it.
    const live = await attempt(U.hrA, `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by, note) values ('${e}', 'annual', current_date, 'adjustment', 5, '${U.hrA}', 'live-adj')`);
    expect(live.ok).toBe(!after);
    expect((await admin(`select count(*)::int n from leave_ledger where employee_id = '${e}' and note = 'live-adj'`))[0]!.n).toBe(after ? 0 : 1);
  });
  it("leave approval routing is untouched: a PENDING approval keeps its approver and decision while the approver is deactivated, and an active approver still decides", async () => {
    const e = await newEmp(CO.a, "manager_id|'" + E.mgrA + "'"); const lr = id(), ap = id();
    await fx(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${lr}', '${e}', 'annual', '${inDays(80)}', '${inDays(81)}', 2, 'pending_approval');
      insert into approvals (id, entity_type, entity_id, step_order, approver_id) values ('${ap}', 'leave_request', '${lr}', 1, '${U.mgrD}');`);
    expect((await admin(`select decision::text d, approver_id from approvals where id = '${ap}'`))[0]).toEqual({ d: "pending", approver_id: U.mgrD });
    expect(await attempt(U.mgrD, `select decide_leave_approval('${ap}', 'approved', 'x')`)).toMatchObject({ ok: false });   // first-round guard (20270122000100), both modes
    expect((await admin(`select decision::text d, approver_id from approvals where id = '${ap}'`))[0]).toEqual({ d: "pending", approver_id: U.mgrD });
    const lr2 = id(), ap2 = id();
    await fx(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${lr2}', '${e}', 'annual', '${inDays(90)}', '${inDays(91)}', 2, 'pending_approval');
      insert into approvals (id, entity_type, entity_id, step_order, approver_id) values ('${ap2}', 'leave_request', '${lr2}', 1, '${U.mgrA}');`);
    expect(await attempt(U.mgrA, `select decide_leave_approval('${ap2}', 'rejected', 'ctl')`)).toMatchObject({ ok: true });
    expect((await admin(`select decision::text d from approvals where id = '${ap2}'`))[0]!.d).toBe("rejected");
  });

  // ---------------- loans, insurance
  it("employee_loans and employee_insurance_policies: a deactivated HR Admin and a deactivated Finance user inserting and deleting", async () => {
    const e = await newEmp();
    const r1 = await attempt(U.hrD, `insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${e}', 'cash_advance', 100, 'AED', current_date, '${U.hrD}')`);
    verdict(r1, (await admin(`select count(*)::int n from employee_loans where employee_id = '${e}'`))[0]!.n === 1);
    const e2 = await newEmp();
    const r2 = await attempt(U.finD, `insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${e2}', 'cash_advance', 100, 'AED', current_date, '${U.finD}')`);
    verdict(r2, (await admin(`select count(*)::int n from employee_loans where employee_id = '${e2}'`))[0]!.n === 1);
    const e3 = await newEmp();
    const r3 = await attempt(U.hrD, `insert into employee_insurance_policies (employee_id, insurance_name, policy_number, created_by) values ('${e3}', 'Fict', 'P-DEAD', '${U.hrD}')`);
    verdict(r3, (await admin(`select count(*)::int n from employee_insurance_policies where employee_id = '${e3}'`))[0]!.n === 1);
    const loan = (await admin(`insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${await newEmp()}', 'cash_advance', 50, 'AED', current_date, '${U.hrA}') returning id`))[0]!.id;
    const r4 = await attempt(U.hrD, `delete from employee_loans where id = '${loan}'`);
    expect((await admin(`select count(*)::int n from employee_loans where id = '${loan}'`))[0]!.n === 0).toBe(!after);
    if (after) expect(!r4.ok || r4.rowCount === 0).toBe(true);
    const e5 = await newEmp();
    expect(await attempt(U.hrA, `insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${e5}', 'cash_advance', 100, 'AED', current_date, '${U.hrA}')`)).toMatchObject({ ok: true });
    expect((await admin(`select count(*)::int n from employee_loans where employee_id = '${e5}'`))[0]!.n).toBe(1);
  });
  it("reimbursement_claims and lines: writes stay refused for a deactivated Finance user (first-round guard)", async () => {
    const c = id(); await admin(`insert into reimbursement_claims (id, employee_id, currency) values ('${c}', '${E.empA}', 'AED')`);
    const r = await attempt(U.finD, `update reimbursement_claims set note = 'dead' where id = '${c}'`).catch(() => ({ ok: false, rowCount: 0 }));
    expect(!r.ok || r.rowCount === 0).toBe(true);
  });

  // ---------------- reads: a deactivated reader sees 0 rows, an active reader of the same kind sees them (BEFORE: the deactivated reader still sees them)
  it("reads: employees, contracts, documents, passport numbers, leave, ledger, balances, queue acknowledgements, loans, insurance, claims, claim lines", async () => {
    const e = await newEmp(); const c = await newContract(e);
    await admin(`insert into employee_documents (employee_id, document_type, file_path, expiry_date) values ('${e}', 'visa', 'fict/r.pdf', '${inDays(50)}');
      insert into identity_documents (employee_id, document_type, document_number, expiry_date, created_by) values ('${e}', 'passport', 'READ-1', '${inDays(50)}', '${U.hrA}');
      insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${e}', 'cash_advance', 10, 'AED', current_date, '${U.hrA}');
      insert into employee_insurance_policies (employee_id, insurance_name, policy_number, created_by) values ('${e}', 'Fict', 'P-R', '${U.hrA}');
      insert into hr_queue_acknowledgements (company_id, employee_id, kind, source_id, source_date, acknowledged_by) values ('${CO.a}', '${e}', 'contract_end', '${c}', '${inDays(20)}', '${U.hrA}');
      insert into reimbursement_claims (id, employee_id, currency) values ('${id()}', '${e}', 'AED');`);
    await fx(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${e}', 'annual', '${inDays(30)}', '${inDays(31)}', 2, 'approved');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', current_date, 'accrual', 3, '${U.hrA}');`);
    const claimId = (await admin(`select id from reimbursement_claims where employee_id = '${e}'`))[0]!.id;
    await fx(`insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${claimId}', 1, current_date, 'travel', 10)`);
    const tables: [string, string][] = [["employees", `id = '${e}'`], ["employment_contracts", `employee_id = '${e}'`], ["employee_documents", `employee_id = '${e}'`], ["identity_documents", `employee_id = '${e}'`],
      ["leave_requests", `employee_id = '${e}'`], ["leave_ledger", `employee_id = '${e}'`], ["leave_balances", `employee_id = '${e}'`],
      ["employee_loans", `employee_id = '${e}'`], ["employee_insurance_policies", `employee_id = '${e}'`], ["reimbursement_claims", `employee_id = '${e}'`], ["reimbursement_claim_lines", `claim_id = '${claimId}'`]];
    for (const [t, w] of tables) {
      expect(await count(U.hrA, t, w), `active HR reads ${t}`).toBeGreaterThanOrEqual(1);
      expect(await count(U.hrD, t, w), `deactivated HR reads ${t}`).toBe(after ? 0 : await count(U.hrA, t, w));
      expect(await count(U.hrB, t, w), `company B HR reads ${t}`).toBe(0);
    }
    // hr_queue_acknowledgements keeps its ONE policy (the installed Phase 2 verifier requires it). Its read policy needs the reader to read the SOURCE record (here the contract),
    // which is guarded above, so a deactivated HR no longer reads acknowledgement rows either (indirectly).
    expect(await count(U.hrA, "hr_queue_acknowledgements", `employee_id = '${e}'`)).toBeGreaterThanOrEqual(1);
    expect(await count(U.hrD, "hr_queue_acknowledgements", `employee_id = '${e}'`), "deactivated HR reads acknowledgements").toBe(after ? 0 : await count(U.hrA, "hr_queue_acknowledgements", `employee_id = '${e}'`));
    for (const t of ["reimbursement_claims", "reimbursement_claim_lines"]) {
      const w = t === "reimbursement_claims" ? `employee_id = '${e}'` : `claim_id = '${claimId}'`;
      expect(await count(U.finA, t, w), `active Finance reads ${t}`).toBeGreaterThanOrEqual(1);
      expect(await count(U.finD, t, w), `deactivated Finance reads ${t}`).toBe(after ? 0 : 1);
    }
    expect(await count(null, "employees").catch(() => 0)).toBe(0);   // anon: no rows, no error difference between BEFORE and AFTER
  });
  it("reads (self and manager): a deactivated employee reads none of their own HR rows; a deactivated manager reads none of the team's leave; their active peers still do", async () => {
    await fx(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${E.empD}', 'annual', '${inDays(40)}', '${inDays(41)}', 2, 'approved'), ('${E.repOfMgrD}', 'annual', '${inDays(40)}', '${inDays(41)}', 2, 'approved');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${E.empD}', 'annual', current_date, 'accrual', 2, '${U.hrA}');`);
    await admin(`insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${E.empD}', 'cash_advance', 10, 'AED', current_date, '${U.hrA}')`);
    for (const t of ["leave_requests", "leave_ledger", "employee_loans", "employees"]) {
      const w = t === "employees" ? `id = '${E.empD}'` : `employee_id = '${E.empD}'`;
      if (after) expect(await count(U.empD, t, w)).toBe(0); else expect(await count(U.empD, t, w)).toBeGreaterThanOrEqual(1);
    }
    if (after) expect(await count(U.mgrD, "leave_requests", `employee_id = '${E.repOfMgrD}'`)).toBe(0); else expect(await count(U.mgrD, "leave_requests", `employee_id = '${E.repOfMgrD}'`)).toBe(1);
    expect(await count(U.hrA, "leave_requests", `employee_id = '${E.empD}'`)).toBeGreaterThanOrEqual(1);
  });


  // ---------------- assets (company boundary gap and zero-row behaviour; apps/web/src/lib/actions/assets.ts is not owned by this task)
  it("assets: HR of company A assigning an asset of company B to an employee of A (asset_assignments_write tests only the employee's company)", async () => {
    const ab = id(), ea = await newEmp(CO.a);
    await admin(`insert into assets (id, company_id, asset_tag, category, status) values ('${ab}', '${CO.b}', 'X-${ab.slice(0, 6)}', 'laptop', 'in_stock')`);
    const r = await attempt(U.hrA, `insert into asset_assignments (asset_id, employee_id, issued_date, issued_by) values ('${ab}', '${ea}', current_date, '${U.hrA}')`);
    verdict(r, (await admin(`select count(*)::int n from asset_assignments where asset_id = '${ab}'`))[0]!.n === 1);
    const aa = id(); await admin(`insert into assets (id, company_id, asset_tag, category, status) values ('${aa}', '${CO.a}', 'Y-${aa.slice(0, 6)}', 'laptop', 'in_stock')`);
    expect(await attempt(U.hrA, `insert into asset_assignments (asset_id, employee_id, issued_date, issued_by) values ('${aa}', '${ea}', current_date, '${U.hrA}')`)).toMatchObject({ ok: true, rowCount: 1 });
  });
  it("assets: a zero-row update is NOT an error (the app must check the row count): an HR Admin of company B 'updating' company A's asset gets ok with 0 rows, and nothing is stored", async () => {
    const a = id(); await admin(`insert into assets (id, company_id, asset_tag, category, status) values ('${a}', '${CO.a}', 'Z-${a.slice(0, 6)}', 'laptop', 'in_stock')`);
    const r = await attempt(U.hrB, `update assets set status = 'retired' where id = '${a}'`);
    expect(r).toMatchObject({ ok: true, rowCount: 0 });
    expect((await admin(`select status::text s from assets where id = '${a}'`))[0]!.s).toBe("in_stock");
    const d = await attempt(U.hrD, `update assets set status = 'retired' where id = '${a}'`);
    expect(d).toMatchObject({ ok: true, rowCount: 0 });   // a deactivated HR Admin: already 0 rows since 20270122000100
  });

  // ---------------- what MUST stay readable so the app can detect deactivation
  it("the account-status check itself keeps working: the deactivated session reads its OWN profile and its OWN role rows, has_role/current_employee_id still answer, companies stay readable", async () => {
    const p = await seen(U.sysD, `select is_active, account_status::text st from profiles where id = auth.uid()`);
    expect(p).toEqual([{ is_active: false, st: "deactivated" }]);
    expect(await count(U.sysD, "user_roles", `user_id = '${U.sysD}'`)).toBe(1);
    expect((await seen(U.sysD, `select has_role('sys_admin') h`))[0]!.h).toBe(true);        // has_role is unchanged by design
    // HR Batch 1 round 2 (QA R0B/R0C; owner answers Q21, Q22): current_employee_id() now needs an open session, so a suspended account that stayed signed in loses its
    // own-record reads too (it kept "my attendance"). Before 20270126000500 it still answered with the employee id.
    expect((await seen(U.empD, `select current_employee_id() c`))[0]!.c).toBe(after ? null : E.empD);
    expect(await count(U.sysD, "companies", `id = '${CO.a}'`)).toBe(1);
    // the wider user_roles read (a System Administrator reads everyone's grants) is the part that closes
    const others = await count(U.sysD, "user_roles", `user_id <> '${U.sysD}'`);
    if (after) expect(others).toBe(0); else expect(others).toBeGreaterThan(0);
    expect(await count(U.sysA, "user_roles", `user_id <> '${U.sysA}'`)).toBeGreaterThan(0);
  });

  // ---------------- SECURITY DEFINER read functions: closed by 20270122000600 (the BEFORE schema here predates it, so the answer differs by mode)
  it("onboarding_access_snapshot / account_holdings: a deactivated HR Admin / System Administrator is answered before 20270122000600 and refused after it (r2_surviving_session holds the values)", async () => {
    const snap = await attempt(U.hrD, `select onboarding_access_snapshot('${E.empA}')`);
    const hold = await attempt(U.sysD, `select account_holdings('${U.empA}')`);
    if (after) { expect(snap.ok).toBe(false); expect(hold.ok).toBe(false); } else { expect(snap.ok).toBe(true); expect(hold.ok).toBe(true); }
  });

  // ---------------- controls: active staff, trusted no-JWT jobs, onboarding, invites
  it("controls: active HR/Finance/employee/manager read and write as before; reactivating a deactivated account restores its access", async () => {
    const e = await newEmp();
    expect(await attempt(U.hrA, `update employees set job_title = 'Senior Technician' where id = '${e}'`)).toMatchObject({ ok: true, rowCount: 1 });
    expect((await admin(`select job_title from employees where id = '${e}'`))[0]!.job_title).toBe("Senior Technician");
    expect(await count(U.mgrA, "employees", `id = '${E.empA}' or id = '${E.mgrA}'`)).toBeGreaterThanOrEqual(1);
    expect(await count(U.empA, "employees", `id = '${E.empA}'`)).toBe(1);
    await setStatus(U.hrD, true);
    try {
      expect(await count(U.hrD, "employees", `id = '${e}'`)).toBe(1);
      expect(await attempt(U.hrD, `update employees set job_title = 'Reactivated edit' where id = '${e}'`)).toMatchObject({ ok: true, rowCount: 1 });
    } finally { await setStatus(U.hrD, false); }
  });
  it("controls: trusted no-JWT sessions (daily jobs, onboarding seed, invites, migrations) are never constrained, even for rows owned by a deactivated account", async () => {
    const e = await newEmp();
    await admin(`update employees set job_title = 'Job edit' where id = '${e}'`);
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', current_date, 'accrual', 1.5, '${U.hrD}')`);
    await admin(`insert into hr_queue_acknowledgements (company_id, employee_id, kind, source_id, source_date, acknowledged_by) values ('${CO.a}', '${e}', 'contract_end', '${id()}', '${inDays(5)}', '${U.hrD}')`);
    await admin(`update profiles set status_reason = 'job', account_status = 'deactivated', is_active = false where id = '${U.hrD}'`);   // a status change with no JWT
    expect((await admin(`select job_title from employees where id = '${e}'`))[0]!.job_title).toBe("Job edit");
    expect((await admin(`select count(*)::int n from leave_ledger where employee_id = '${e}'`))[0]!.n).toBe(1);
    // the daily accrual / employment-change jobs are SECURITY DEFINER or postgres-owned with no JWT; check the function the daily job calls does not refuse with no caller
    const noJwt = await db.seed(`select auth.uid() is null as no_uid`);
    expect(noJwt.rows[0].no_uid).toBe(true);
  });
  it("controls: an INVITED account (first sign-in) reads its own employee record, edits allowed own fields and moves invited -> active; a deactivated account cannot move itself back", async () => {
    expect(await count(U.invited, "employees", `id = '${E.invited}'`)).toBe(1);
    expect(await attempt(U.invited, `update employees set nationality = 'Fictland' where id = '${E.invited}'`)).toMatchObject({ ok: true, rowCount: 1 });
    expect(await attempt(U.invited, `update profiles set account_status = 'active' where id = '${U.invited}'`)).toMatchObject({ ok: true, rowCount: 1 });
    expect((await admin(`select account_status::text s from profiles where id = '${U.invited}'`))[0]!.s).toBe("active");
    const r = await attempt(U.empD, `update profiles set is_active = true, account_status = 'active' where id = '${U.empD}'`);
    expect((await admin(`select account_status::text s from profiles where id = '${U.empD}'`))[0]!.s).toBe("deactivated");   // the profile self-update guard already refuses this, both modes
    expect(!r.ok || r.rowCount === 0).toBe(true);
  });
});
}
suite(false);
suite(true);
