import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Batch 4 / R3 corrections O2 and leave rejection: 20270126001800. Fictional company and people only.
const FIX = "20270126001800_attendance_register_history_and_leave_rejection_reason.sql";
const CO = randomUUID(), OTHER = randomUUID();
const U = { hr: randomUUID(), hrOther: randomUUID(), mgr: randomUUID(), staff: randomUUID() };
const E = { a: randomUUID(), b: randomUUID(), mgr: randomUUID() };
const DAY = "2026-06-03"; // a Wednesday

describe("register correction history and the rejection reason (row 106)", () => {
  const db = new RlsTestDatabase();
  const admin = async (sql: string) => (await db.seed(sql)).rows as Record<string, any>[];
  const as = async (user: string, sql: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(sql, params))).rows as Record<string, any>[];
  const save = (user: string, rows: object[]) => as(user, `select * from record_attendance_register($1, $2)`, [DAY, JSON.stringify(rows)]);
  const row = (employee_id: string, status: string, hours_worked: number | null, reason?: string) => ({ employee_id, status, work_mode: "office", hours_worked, ...(reason === undefined ? {} : { reason }) });
  const history = (user: string) => as(user, `select actor_id, occurred_at, before_data, after_data from audit_log where table_name = 'attendance_register_correction' order by occurred_at`);
  const stored = async (e: string) => (await admin(`select status, hours_worked::float as h from attendance_records where employee_id = '${e}' and work_date = '${DAY}'`))[0];

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Register Co', 'AE', 'AED'), ('${OTHER}', 'Fictional Other Register Co', 'AE', 'AED');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.mgr}', '${U.mgr}', 'RG0', '${CO}', 'AE', 'Fic', 'Manager', '2024-01-01');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id) values
        ('${E.a}', '${U.staff}', 'RG1', '${CO}', 'AE', 'Fic', 'One', '2024-01-01', '${E.mgr}'), ('${E.b}', null, 'RG2', '${CO}', 'AE', 'Fic', 'Two', '2024-01-01', '${E.mgr}');
      insert into policy_versions (country_code, policy_type, version_no, effective_from, status, payload, created_by) values ('AE', 'leave_rules', 91, '2020-01-01', 'active', '{}', '${U.hr}');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'annual', 'Annual Leave', 'annual_grant' from policy_versions where version_no = 91;
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO}'), ('${U.hrOther}', 'hr_admin', '${OTHER}'), ('${U.mgr}', 'line_manager', '${CO}');
    `);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  // Round A decision 3 (row 114): a reduction is now held for the employee's review (hr_attendance_hold.rls.test.ts). The history rules below are the ones
  // underneath, so they run with that switch off.
  beforeAll(async () => { await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('correction_employee_review', false, 'test: earlier rule') on conflict (key) do update set enabled = false`); });

  it("installs twice; a first entry needs no reason and leaves no correction history", async () => {
    await db.applyMigration(FIX);
    await save(U.hr, [row(E.a, "present", 8), row(E.b, "present", 8)]);
    expect(await history(U.hr)).toEqual([]);
  });

  it("an existing entry is not changed without a reason, and the change and its history are saved together", async () => {
    await expect(save(U.hr, [row(E.a, "absent", null)])).rejects.toThrow(/Give the reason/);
    await expect(as(U.hr, `select * from record_attendance_and_recovery($1, $2)`, [DAY, JSON.stringify([row(E.a, "absent", null)])])).rejects.toThrow(/Give the reason/);
    await expect(as(U.hr, `update attendance_records set hours_worked = 3 where employee_id = $1`, [E.a])).rejects.toThrow(/Give the reason/);
    expect(await stored(E.a)).toMatchObject({ status: "present", h: 8 });
    // one row of a two-row save lacks the reason: nothing at all is saved
    await expect(save(U.hr, [row(E.a, "absent", null, "Manager confirmed"), row(E.b, "absent", null)])).rejects.toThrow(/Give the reason/);
    expect(await stored(E.a)).toMatchObject({ status: "present" });
    expect(await history(U.hr)).toEqual([]);

    const out = await save(U.hr, [row(E.a, "absent", null, "Manager confirmed the absence"), row(E.b, "present", 8, "Manager confirmed the absence")]);
    expect(out.map((r) => r.unchanged)).toEqual([false, true]);
    // a retry of the same save adds nothing
    expect((await save(U.hr, [row(E.a, "absent", null, "Manager confirmed the absence")]))[0]!.unchanged).toBe(true);
    const h = await history(U.hr);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ actor_id: U.hr, before_data: { status: "present", hours_worked: 8 }, after_data: { status: "absent", hours_worked: null, reason: "Manager confirmed the absence", recovery_credit_reversed: false } });
    expect(h[0]!.occurred_at).toBeTruthy();
  });

  it("only HR Admin of the company reads or writes it", async () => {
    for (const u of [U.hrOther, U.mgr, U.staff]) {
      expect(await history(u)).toEqual([]);
      await expect(save(u, [row(E.a, "present", 8, "Not mine to change")])).rejects.toThrow(/Only HR Admin/);
    }
  });

  it("a new leave rejection needs a reason the employee can read; approval and earlier decisions are as before", async () => {
    const request = randomUUID(), step = randomUUID(), old = randomUUID();
    await admin(`
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${request}', '${E.a}', 'annual', '2027-02-01', '2027-02-02', 2, 'pending_approval');
      insert into approvals (id, entity_type, entity_id, step_order, approver_id, decision) values ('${step}', 'leave_request', '${request}', 1, '${U.mgr}', 'pending');
      insert into approvals (id, entity_type, entity_id, step_order, approver_id, decision, comments) values ('${old}', 'leave_request', '${randomUUID()}', 1, '${U.mgr}', 'rejected', null);`);
    for (const reason of [null, "   ", "no"]) await expect(as(U.mgr, `select decide_leave_approval($1, 'rejected', $2)`, [step, reason])).rejects.toThrow(/Give a short reason/);
    expect((await admin(`select status from leave_requests where id = '${request}'`))[0]!.status).toBe("pending_approval");
    await as(U.mgr, `select decide_leave_approval($1, 'rejected', $2)`, [step, "Two others are away that week"]);
    expect((await as(U.staff, `select decision, comments from approvals where entity_id = $1`, [request]))[0]).toMatchObject({ decision: "rejected", comments: "Two others are away that week" });
    await admin(`update approvals set decided_at = now() where id = '${old}'`);
  });
});

describe("row 106 over populated data: upgrade, preflight, verify, re-run and recovery", () => {
  const db = new RlsTestDatabase();
  const pack = (f: string) => readFileSync(new URL(`../../../supabase/manual-sql/${f}`, import.meta.url), "utf8");
  const q = async (sql: string) => (await db.seed(sql)).rows as Record<string, any>[];
  const emp = randomUUID(), co = randomUUID(), old = randomUUID(), user = randomUUID();
  const snapshot = () => q(`select (select jsonb_agg(to_jsonb(a) order by a.id) from attendance_records a) as att, (select jsonb_agg(to_jsonb(p) order by p.id) from approvals p) as appr`);

  beforeAll(async () => {
    await db.setupBefore(FIX);
    await db.seed(`
      insert into auth.users (id, email) values ('${user}', '${user}@example.test');
      update profiles set is_active = true, account_status = 'active' where id = '${user}';
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${co}', 'Fictional Upgrade Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${user}', 'hr_admin', '${co}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${emp}', 'UP2', '${co}', 'AE', 'Fic', 'Upgrade', '2025-01-01');
      insert into attendance_records (employee_id, work_date, status, hours_worked, source) values ('${emp}', '${DAY}', 'present', 8, 'manual');
      insert into approvals (id, entity_type, entity_id, step_order, approver_id, decision) values ('${old}', 'leave_request', '${randomUUID()}', 1, '${user}', 'rejected');`);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("installs without touching stored rows, verifies, re-runs, and reverses without deleting history", async () => {
    expect((await q(pack("hrb4_106_00_preflight_readonly.sql"))).map((r) => r.result)).toEqual(["OK", "OK: not yet", "1", "1"]);
    const before = await snapshot();
    await db.applyMigration(FIX);
    await db.applyMigration(FIX);
    expect(await snapshot()).toEqual(before);
    expect((await q(pack("hrb4_106_20_verify_readonly.sql"))).map((r) => r.result)).toEqual(["OK", "OK", "OK", "OK"]);
    await db.asUserCommit(user, (query) => query(`select * from record_attendance_register($1, $2)`, [DAY, JSON.stringify([{ employee_id: emp, status: "absent", reason: "Manager confirmed" }])]));
    await db.seed(pack("hrb4_106_90_rollback.sql"));
    expect((await q(`select count(*)::int as n from audit_log where table_name = 'attendance_register_correction'`))[0]!.n).toBe(1);
    await db.applyMigration(FIX);
    expect((await q(pack("hrb4_106_20_verify_readonly.sql"))).every((r) => r.result === "OK")).toBe(true);
  });
});
