import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import path from "node:path";
import { readFileSync } from "node:fs";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";

// Round 2, Administration and access: what a DEACTIVATED account's EXISTING session can still read or do on the current main schema (everything through #124; row 59 / #125 is not in this base).
// has_role() ignores account status by design (not changed here). The earlier stability fixes guard pay (pay_session_active), the audit log for HR (audit_log_select_hr) and employee edits;
// this file records, table by table, what is NOT yet guarded. It is a CHARACTERISATION of the current schema ("BEFORE" evidence for a proposed fix), not a statement of the intended rule:
// when a guard is added later, the `exposed` expectations below flip to 0 and this file is the test that must change with it. Fictional data only.

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { hr: id(), hrD: id(), finD: id(), empD: id(), emp: id(), mgrD: id(), sysD: id(), sys: id(), hrB: id() };
const E = { emp: id(), mgr: id(), b: id() };
const row = { contract: id(), doc: id(), ident: id(), leave: id(), approval: id(), ledger: id(), ack: id(), claim: id(), letter: id(), tpl: id(), loan: id(), ins: id(), draft: id() };
const inDays = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

describe("deactivated sessions on has_role-only tables (current main schema)", () => {
  const db = new RlsTestDatabase();
  const admin = async (sql: string) => (await db.seed(sql)).rows as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  const setActive = (uid: string, active: boolean) => db.seed(`update profiles set is_active = ${active}, account_status = '${active ? "active" : "deactivated"}' where id = '${uid}'`);
  /** rows of `table` a signed-in session can see (RLS applies); the session is proven to be signed in and to have the expected status first */
  const visible = (uid: string, active: boolean, table: string) =>
    db.asUser(uid, async (q) => {
      const who = (await q(`select auth.uid() as uid, (select is_active from profiles where id = auth.uid()) as a`)).rows[0];
      expect(who).toEqual({ uid, a: active });
      return Number((await q(`select count(*)::int as n from ${table}`)).rows[0].n);
    });
  const attempt = async (uid: string, sql: string) => {
    try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0 }; }
    catch (e) { return { ok: false as const, message: String((e as Error).message) }; }
  };

  beforeAll(async () => {
    await db.setupBefore("20270122000200_hr_suggestions_scope.sql"); await db.seed(GRANTS); await db.applyMigration(STAGE_C); // BEFORE evidence only: later migrations (200 to 400) close several of the gaps this file records
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.values(U).map((u, i) => `('${u}', 'adm${i}@example.invalid')`).join(",")};
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hrD}', 'hr_admin', '${CO.a}'), ('${U.finD}', 'finance', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}');
      insert into user_roles (user_id, role) values ('${U.sys}', 'sys_admin'), ('${U.sysD}', 'sys_admin');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
        ('${E.mgr}', '${U.mgrD}', 'AD-001', '${CO.a}', 'AE', 'Fictional', 'Manager', '2023-01-01', 'Manager');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title, manager_id) values
        ('${E.emp}', '${U.emp}', 'AD-002', '${CO.a}', 'AE', 'Fictional', 'Staff', '2024-01-01', 'Technician', '${E.mgr}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
        ('${E.b}', null, 'AD-003', '${CO.b}', 'AE', 'Fictional', 'Birch', '2024-01-01', 'Technician');
      -- the deactivated employee is a second person with their own record and rows
      insert into employment_contracts (id, employee_id, contract_type, start_date, end_date, version_no, created_by) values ('${row.contract}', '${E.emp}', 'fixed_term', '2024-01-01', '${inDays(20)}', 1, '${U.hr}');
      insert into employee_documents (id, employee_id, document_type, file_path, expiry_date) values ('${row.doc}', '${E.emp}', 'visa', 'fict/visa.pdf', '${inDays(15)}');
      insert into identity_documents (id, employee_id, document_type, document_number, expiry_date, created_by) values ('${row.ident}', '${E.emp}', 'passport', 'FICT-0001', '${inDays(25)}', '${U.hr}');
    `);
    await db.seed(`
      set local session_replication_role = replica;   -- fixture rows only: no leave policy / balance triggers needed to PLACE the rows (the functions under test run later, with triggers on)
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${row.leave}', '${E.emp}', 'annual', '${inDays(30)}', '${inDays(31)}', 2, 'pending_approval');
      insert into leave_ledger (id, employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${row.ledger}', '${E.emp}', 'annual', '${inDays(-5)}', 'accrual', 2.5, '${U.hr}');
      insert into approvals (id, entity_type, entity_id, step_order, approver_id) values ('${row.approval}', 'leave_request', '${row.leave}', 1, '${U.mgrD}');
      insert into employee_loans (id, employee_id, loan_type, amount, currency, issued_date, created_by) values ('${row.loan}', '${E.emp}', 'cash_advance', 500, 'AED', '${inDays(-10)}', '${U.hr}');
      insert into employee_insurance_policies (id, employee_id, insurance_name, policy_number, created_by) values ('${row.ins}', '${E.emp}', 'Fictional Cover', 'FICT-POL-1', '${U.hr}');
      insert into letter_templates (id, company_id, template_type, name, body_template) values ('${row.tpl}', '${CO.a}', 'noc', 'Fictional NOC', 'body');
      insert into generated_letters (id, employee_id, template_id, generated_by) values ('${row.letter}', '${E.emp}', '${row.tpl}', '${U.hr}');
      insert into reimbursement_claims (id, employee_id, currency) values ('${row.claim}', '${E.emp}', 'AED');
      insert into ai_drafts (id, entity_type, proposed_action, proposed_payload, created_by_agent) values ('${row.draft}', 'leave_ledger', 'adjust_balance', '{"employee_id":"${E.emp}","leave_type_code":"annual","amount_days":1}'::jsonb, 'fictional-agent');
    `);
    // the queue acknowledgement is written by the real function (by the ACTIVE HR Admin) so the row is exactly what production writes
    await db.asUserCommit(U.hr, (q) => q(`select acknowledge_hr_queue_item('contract_end', '${row.contract}', '${inDays(20)}')`));
    for (const u of [U.hrD, U.finD, U.empD, U.mgrD, U.sysD]) await setActive(u, false);
    // the deactivated EMPLOYEE is the employee itself: re-point the record at the deactivated login (so "reads their own data" is a deactivated session)
    await db.seed(`update employees set user_id = '${U.empD}' where id = '${E.emp}'`);
  }, 180_000);
  afterAll(async () => { await db.teardown(); });

  it("fixture sanity: sessions have the expected status and the rows exist", async () => {
    const s = await admin(`select id, is_active from profiles where id = any('{${Object.values(U).join(",")}}'::uuid[])`);
    expect(Object.fromEntries(s.map((r) => [r.id, r.is_active]))).toMatchObject({ [U.hr]: true, [U.hrD]: false, [U.finD]: false, [U.empD]: false, [U.mgrD]: false, [U.sysD]: false, [U.hrB]: true });
    expect((await admin(`select count(*)::int as n from hr_queue_acknowledgements`))[0]!.n).toBe(1);
  });

  // Each entry: table, who is a deactivated reader (reader id), the number of rows an ACTIVE reader of the same kind sees (positive control).
  const TABLES: { table: string; reader: keyof typeof U; active: keyof typeof U; exposed: boolean; control: number }[] = [
    // has_role-only HR tables: a deactivated HR Admin keeps reading
    { table: "employees", reader: "hrD", active: "hr", exposed: true, control: 2 },
    { table: "employment_contracts", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "employee_documents", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "identity_documents", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "leave_requests", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "leave_ledger", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "hr_queue_acknowledgements", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "employee_loans", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "employee_insurance_policies", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "generated_letters", reader: "hrD", active: "hr", exposed: true, control: 1 },
    { table: "reimbursement_claims", reader: "finD", active: "hr", exposed: true, control: 1 },
    // the employee themself (deactivated) keeps reading their own rows; the manager keeps reading the team's leave
    { table: "leave_requests", reader: "empD", active: "hr", exposed: true, control: 1 },
    { table: "leave_ledger", reader: "empD", active: "hr", exposed: true, control: 1 },
    { table: "employee_loans", reader: "empD", active: "hr", exposed: true, control: 1 },
    { table: "leave_requests", reader: "mgrD", active: "hr", exposed: true, control: 1 },
    { table: "approvals", reader: "mgrD", active: "hr", exposed: true, control: 0 },
    // the sys-admin read side (audit rows of companies / user_roles are the only audit rows a System Administrator reads)
    { table: "user_roles", reader: "sysD", active: "sys", exposed: true, control: 6 },
    { table: "ai_drafts", reader: "sysD", active: "sys", exposed: true, control: 1 },
    // ALREADY guarded by the stability fixes / Stage B3 (controls: the guard works for these)
    { table: "compensation_details", reader: "hrD", active: "hr", exposed: false, control: 0 },
    { table: "audit_log", reader: "hrD", active: "hr", exposed: false, control: 0 },
    { table: "termination_settlement_inputs", reader: "hrD", active: "hr", exposed: false, control: 0 },
  ];
  for (const t of TABLES) {
    it(`${t.table}: a deactivated ${t.reader} session ${t.exposed ? "STILL READS" : "reads 0 of"} the rows (current schema); company B HR reads 0 of company A`, async () => {
      const seen = await visible(U[t.reader], false, t.table);
      if (t.exposed) expect(seen).toBeGreaterThan(0); else expect(seen).toBe(0);
      if (t.control > 0 && t.table !== "user_roles") expect(await visible(U[t.active], true, t.table)).toBeGreaterThanOrEqual(1);
      if (!["user_roles", "ai_drafts", "employees", "audit_log"].includes(t.table)) expect(await visible(U.hrB, true, t.table)).toBe(0);
    });
  }

  // ----- writes through the user-facing functions and policies
  it("HR queue: a DEACTIVATED HR Admin can still acknowledge a queue item (the function checks has_role only); a company B HR Admin cannot", async () => {
    const ok = await attempt(U.hrD, `select acknowledge_hr_queue_item('probation', '${row.contract}', '${inDays(20)}')`);
    // the contract has no probation_end_date, so the function refuses on the SOURCE check; prove the role path with the real date instead
    expect(ok.ok).toBe(false);
    await admin(`update employment_contracts set probation_end_date = '${inDays(10)}' where id = '${row.contract}'`);
    const dead = await attempt(U.hrD, `select acknowledge_hr_queue_item('probation', '${row.contract}', '${inDays(10)}', 'inactive-attempt')`);
    expect(dead).toMatchObject({ ok: true });                                                           // DEFECT: accepted
    expect((await admin(`select count(*)::int as n from hr_queue_acknowledgements where note = 'inactive-attempt' and acknowledged_by = '${U.hrD}'`))[0]!.n).toBe(1);
    const other = await attempt(U.hrB, `select acknowledge_hr_queue_item('probation', '${row.contract}', '${inDays(10)}')`);
    expect(other).toMatchObject({ ok: false, message: "Only HR Admin may acknowledge this item." });
  });
  it("leave decision: the approver of a pending leave step, DEACTIVATED, can no longer decide it (20270122000100 approvals guard; before it, decide_leave_approval accepted it)", async () => {
    const r = await attempt(U.mgrD, `select decide_leave_approval('${row.approval}', 'rejected', 'inactive-approver-comment')`);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("This account is not active, so it cannot decide approvals.") });
    expect((await admin(`select decision::text as d from approvals where id = '${row.approval}'`))[0]!.d).toBe("pending");
  });
  it("companies: a DEACTIVATED System Administrator can still change and deactivate a company, and an ACTIVE company B HR Admin cannot (control)", async () => {
    expect(await attempt(U.hrB, `update companies set legal_name = 'Hacked' where id = '${CO.a}'`)).toMatchObject({ ok: true, rowCount: 0 });
    expect(await attempt(U.sysD, `update companies set legal_name = 'Fictional Aurora LLC (edited by deactivated)' where id = '${CO.a}'`)).toMatchObject({ ok: true, rowCount: 1 });   // DEFECT
    expect((await admin(`select legal_name from companies where id = '${CO.a}'`))[0]!.legal_name).toContain("edited by deactivated");
  });
  it("user_roles: a DEACTIVATED System Administrator can still grant a role", async () => {
    const r = await attempt(U.sysD, `insert into user_roles (user_id, role, company_id) values ('${U.emp}', 'finance', '${CO.a}')`);
    expect(r).toMatchObject({ ok: true });                                                              // DEFECT: accepted
  });
  it("ai_drafts: a DEACTIVATED System Administrator can still reject a draft (status update by has_role policy)", async () => {
    const r = await attempt(U.sysD, `update ai_drafts set status = 'rejected' where id = '${row.draft}'`);
    expect(r).toMatchObject({ ok: true });
  });

  // ----- scope (ACTIVE users): the Administration screens
  it("ai_drafts has no company column and its policies use has_role_any_scope: an ACTIVE HR Admin of company B reads AND rejects company A's draft (cross-company gap, current schema)", async () => {
    expect(await visible(U.hrB, true, "ai_drafts")).toBe(1);
    const r = await attempt(U.hrB, `update ai_drafts set status = 'rejected' where id = '${row.draft}'`);
    expect(r).toMatchObject({ ok: true, rowCount: 1 });
  });
  it("ordinary staff (an employee with no HR role) read no ai_drafts, no audit rows, no hr queue acknowledgements and cannot change a company", async () => {
    await admin(`update employees set user_id = '${U.emp}' where id = '${E.emp}'`);
    for (const t of ["ai_drafts", "audit_log", "hr_queue_acknowledgements"]) expect(await visible(U.emp, true, t)).toBe(0);
    expect(await attempt(U.emp, `update companies set legal_name = 'x' where id = '${CO.a}'`)).toMatchObject({ ok: true, rowCount: 0 });
  });
  it("audit rows of hr_queue_acknowledgements (and loans, insurance, career events, settlement inputs) are written but NO role can read them: the audit log screen cannot show them", async () => {
    const written = await admin(`select table_name, count(*)::int as n from audit_log where table_name in ('hr_queue_acknowledgements') group by 1`);
    expect(written).toEqual([{ table_name: "hr_queue_acknowledgements", n: expect.any(Number) }]);
    expect(await visible(U.hr, true, "audit_log")).toBeGreaterThan(0);                                   // HR reads its 11 listed tables
    const seenByHr = await db.asUser(U.hr, async (q) => (await q(`select count(*)::int as n from audit_log where table_name = 'hr_queue_acknowledgements'`)).rows[0].n);
    const seenBySys = await db.asUser(U.sys, async (q) => (await q(`select count(*)::int as n from audit_log where table_name = 'hr_queue_acknowledgements'`)).rows[0].n);
    expect([seenByHr, seenBySys]).toEqual([0, 0]);
  });
  it("account-status changes (profiles) are audited and a System Administrator reads them (the screen's table filter now offers them)", async () => {
    const n = await db.asUser(U.sys, async (q) => (await q(`select count(*)::int as n from audit_log where table_name = 'profiles'`)).rows[0].n);
    expect(n).toBeGreaterThan(0);
  });
});
