import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, H, createRecoveryFixtures, plusSeconds, type Person } from "../src/recoveryFixtures";

// R0A approval integrity (audit FOUND-01 and NEW-V3): 20270126000100_approval_decision_identity.sql and the owner pack r0a_*.sql.
// Everything here is fictional. Part 1 runs on a database with every migration applied. Part 2 builds the database as it stood BEFORE
// the migration, with the explicit grants a hosted project has, and walks containment -> migration -> recovery -> migration again.
const FIX = "20270126000100_approval_decision_identity.sql";
const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const REPO = path.resolve(import.meta.dirname, "../../..");
const MANUAL_SQL = path.join(REPO, "supabase/manual-sql");
const DECIDE = "public.decide_leave_approval(uuid, approval_decision, text)";
const INTERNAL = "public.approval_decide_internal(uuid, approval_decision, text, uuid, text)";

const SIGN_IN = /Sign in to decide an approval/;
const ONLY_ASSIGNED = /Only the assigned approver may decide this/;
const NOT_ACTIVE = /This account is not active, so it cannot decide approvals/;
const ALREADY = /already been decided/;
const DENIED = /permission denied for function decide_leave_approval/;
const SAT = "2027-01-09T05:00:00Z"; // a Saturday (weekly rest day) in AE

type Step = { id: string; step_order: number; decision: string; approver_id: string | null; queue_roles: string[] | null; comments: string | null };

function tools(db: RlsTestDatabase) {
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
  const decide = (user: string, approvalId: string, decision: "approved" | "rejected", comment: string | null = null) =>
    as(user, `select decide_leave_approval($1, $2::approval_decision, $3)`, [approvalId, decision, comment]);
  const steps = (entityId: string) =>
    admin<Step>(`select id, step_order, decision, approver_id, queue_roles::text[] as queue_roles, comments from approvals where entity_id = '${entityId}' order by step_order`);
  /** Everything a decision can touch, as one value: any refused call must leave it exactly as it was. */
  const snapshot = async () =>
    JSON.stringify(
      await admin(`select
        (select coalesce(json_agg(json_build_array(id, decision, decided_at, comments) order by id), '[]'::json) from approvals) as approvals,
        (select count(*) from leave_ledger) as leave_ledger,
        (select count(*) from comp_day_ledger) as comp_ledger,
        (select count(*) from audit_log where table_name = 'approvals') as approval_audit,
        (select coalesce(json_agg(json_build_array(id, status, authorized_by, authorized_at, sent_at) order by id), '[]'::json) from payroll_export_runs) as runs,
        (select coalesce(json_agg(json_build_array(id, status) order by id), '[]'::json) from leave_requests) as leave,
        (select coalesce(json_agg(json_build_array(id, status) order by id), '[]'::json) from reimbursement_claims) as claims,
        (select coalesce(json_agg(json_build_array(id, status) order by id), '[]'::json) from timesheets) as timesheets,
        (select coalesce(json_agg(json_build_array(id, status) order by id), '[]'::json) from generated_letters) as letters,
        (select coalesce(json_agg(json_build_array(id, status) order by id), '[]'::json) from recovery_credit_requests) as recovery`),
    );
  /** Expects the call to be refused with `pattern` and to have changed nothing. */
  async function refused(call: () => Promise<unknown>, pattern: RegExp) {
    const before = await snapshot();
    await expect(call()).rejects.toThrow(pattern);
    expect(await snapshot()).toBe(before);
  }
  /** One call as a database role with NO signed-in identity (what a caller holding only a privilege looks like). Rolled back or committed as asked. */
  async function asRoleNoIdentity(role: string, sql: string, params: unknown[] = [], grantAnonFirst = false) {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await client.query("begin");
      // Only inside this transaction, and rolled back: proves the identity check on its own, with the privilege deliberately present.
      if (grantAnonFirst) await client.query(`grant execute on function ${DECIDE} to anon`);
      await client.query(`set local role ${role}`);
      return await client.query(sql, params);
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.end();
    }
  }
  async function open(user: string) {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
    return client;
  }
  const privilege = async (role: string, fn: string) => (await admin<{ v: boolean }>(`select has_function_privilege('${role}', '${fn}', 'execute') as v`))[0]!.v;
  const audit = (approvalId: string) =>
    admin<{ actor_id: string | null; origin: string; decision: string }>(
      `select actor_id, origin, after_data->>'decision' as decision from audit_log where table_name = 'approvals' and record_id = '${approvalId}' and action = 'update' order by occurred_at`,
    );
  return { admin, as, decide, steps, snapshot, refused, asRoleNoIdentity, open, privilege, audit };
}

async function people(db: RlsTestDatabase, fx: ReturnType<typeof createRecoveryFixtures>) {
  await fx.setupDatabase();
  const p = {
    hr: await fx.newPerson(COMPANY_AE, "AE", ["hr_admin"]),
    ceo: await fx.newPerson(COMPANY_AE, "AE", ["ceo"]),
    fin: await fx.newPerson(COMPANY_AE, "AE", ["finance"]),
    gen: await fx.newPerson(COMPANY_AE, "AE", ["finance"]),
    mgr: await fx.newPerson(COMPANY_AE, "AE", ["line_manager"]),
    emp: await fx.newPerson(COMPANY_AE, "AE"),
    peer: await fx.newPerson(COMPANY_AE, "AE"),
    lead: await fx.newPerson(COMPANY_AE, "AE"),
    otherHr: await fx.newPerson(COMPANY_OTHER, "AE", ["hr_admin"]),
    otherMgr: await fx.newPerson(COMPANY_OTHER, "AE", ["line_manager"]),
  };
  await db.seed(`
    update profiles set is_active = true, account_status = 'active' where id in (${Object.values(p).map((x) => `'${x.userId}'`).join(",")});
    update employees set manager_id = '${p.mgr.employeeId}' where id in ('${p.emp.employeeId}', '${p.peer.employeeId}', '${p.lead.employeeId}');
    update employees set manager_id = '${p.ceo.employeeId}' where id in ('${p.mgr.employeeId}', '${p.fin.employeeId}', '${p.gen.employeeId}', '${p.hr.employeeId}');
    -- The first payroll step goes to the longest-standing Finance holder: make that the reviewer, not the person who generates the run.
    update user_roles set granted_at = now() - interval '30 days' where user_id = '${p.fin.userId}' and role = 'finance';
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values (gen_random_uuid(), 'AE', 'leave_rules', 96, '2020-01-01', 'active', '{}'::jsonb, '${p.hr.userId}', '${p.ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where country_code = 'AE' and policy_type = 'leave_rules' and version_no = 96;
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by)
      values ('${p.emp.employeeId}', 'annual', '2026-01-01', 'accrual', 20, '${p.hr.userId}');
  `);
  return p;
}

let dayOffset = 30;
/** A fictional one-day annual leave request from `who`, submitted and routed the way the app does it. */
async function leaveRequest(db: RlsTestDatabase, who: Person) {
  const id = randomUUID();
  dayOffset += 3;
  const day = new Date(Date.now() + dayOffset * 86_400_000).toISOString().slice(0, 10);
  await db.seed(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${id}', '${who.employeeId}', 'annual', '${day}', '${day}', 1, 'submitted')`);
  await db.asUserCommit(who.userId, (q) => q(`select create_initial_approval('leave_request', $1)`, [id]));
  return id;
}

describe("R0A: an approval is decided only by an identified, active, authorised person (all migrations applied)", () => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const t = tools(db);
  let p: Awaited<ReturnType<typeof people>>;
  const deductions = (requestId: string) =>
    t.admin<{ amount: number; created_by: string }>(`select amount_days::float8 as amount, created_by from leave_ledger where reference_id = '${requestId}' and entry_type = 'deduction'`);
  const leaveStatus = async (id: string) => (await t.admin<{ status: string }>(`select status from leave_requests where id = '${id}'`))[0]!.status;

  beforeAll(async () => {
    await db.setup();
    p = await people(db, fx);
  }, 180_000);
  afterAll(async () => {
    await db.teardown();
  });

  describe("effective privileges", () => {
    it("anon cannot execute the decision function; signed-in people and service_role can; no API role can execute the internal function", async () => {
      expect(await t.privilege("anon", DECIDE)).toBe(false);
      expect(await t.privilege("authenticated", DECIDE)).toBe(true);
      expect(await t.privilege("service_role", DECIDE)).toBe(true);
      for (const role of ["anon", "authenticated", "service_role"]) expect(await t.privilege(role, INTERNAL)).toBe(false);
      const acl = (await t.admin<{ public_execute: boolean }>(
        `select exists (select 1 from aclexplode(proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute from pg_proc where oid = '${DECIDE}'::regprocedure`,
      ))[0]!;
      expect(acl.public_execute).toBe(false);
    });

    it("a signed-out caller is refused by the privilege, and a signed-in caller cannot reach the internal function or the automated origin", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      await t.refused(() => t.asRoleNoIdentity("anon", `select decide_leave_approval($1, 'approved', null)`, [step.id]), DENIED);
      await t.refused(
        () => t.as(p.mgr.userId, `select approval_decide_internal($1, 'approved', null, null, 'system:executive_recovery_auto')`, [step.id]),
        /permission denied for function approval_decide_internal/,
      );
      await t.refused(() => t.as(p.mgr.userId, `select recovery_route_request($1)`, [randomUUID()]), /permission denied for function recovery_route_request/);
    });
  });

  describe("identity is enforced independently of the grants", () => {
    it("with EXECUTE deliberately present, a caller with no identity is still refused (anon, service_role, and the owner)", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      const call = `select decide_leave_approval($1, 'approved', 'no identity')`;
      await t.refused(() => t.asRoleNoIdentity("anon", call, [step.id], true), SIGN_IN);
      await t.refused(() => t.asRoleNoIdentity("service_role", call, [step.id]), SIGN_IN);
      await t.refused(() => t.asRoleNoIdentity("postgres", call, [step.id]), SIGN_IN);
      expect(await leaveStatus(id)).not.toBe("approved");
      expect(await deductions(id)).toEqual([]);
    });

    it("the internal function refuses on its own: no automated decision outside a CEO or CTO's own Recovery credit, no borrowed or unknown origin", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      const internal = (actor: string | null, origin: string, decision = "approved") =>
        t.asRoleNoIdentity("postgres", `select approval_decide_internal($1, $2::approval_decision, null, $3, $4)`, [step.id, decision, actor, origin]);
      await t.refused(() => internal(null, "system:executive_recovery_auto"), ONLY_ASSIGNED);
      await t.refused(() => internal(null, "user"), SIGN_IN);
      await t.refused(() => internal(p.mgr.userId, "user"), SIGN_IN); // a stated person who is not the session's own identity
      await t.refused(() => internal(p.mgr.userId, "system:executive_recovery_auto"), /cannot carry a person/);
      await t.refused(() => internal(null, "system"), /Unknown decision origin/);
    });

    it("a payroll run can never be authorised by the automated origin, even on a step assigned to a CEO", async () => {
      const run = await payrollRun();
      await t.decide(p.fin.userId, (await t.steps(run))[0]!.id, "approved");
      const ceoStep = (await t.steps(run))[1]!;
      expect(ceoStep.approver_id).toBe(p.ceo.userId);
      await t.refused(
        () => t.asRoleNoIdentity("postgres", `select approval_decide_internal($1, 'approved', null, null, 'system:executive_recovery_auto')`, [ceoStep.id]),
        ONLY_ASSIGNED,
      );
    });
  });

  describe("leave", () => {
    it("refuses the wrong approver, an approver from another company and an inactive assigned approver; nothing changes", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      expect(step.approver_id).toBe(p.mgr.userId);
      await t.refused(() => t.decide(p.peer.userId, step.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.emp.userId, step.id, "approved"), ONLY_ASSIGNED); // the requester
      await t.refused(() => t.decide(p.otherMgr.userId, step.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.hr.userId, step.id, "rejected"), ONLY_ASSIGNED);
      for (const state of [`is_active = false`, `account_status = 'deactivated'`]) {
        await db.seed(`update profiles set ${state} where id = '${p.mgr.userId}'`);
        try {
          await t.refused(() => t.decide(p.mgr.userId, step.id, "approved"), NOT_ACTIVE);
        } finally {
          await db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${p.mgr.userId}'`);
        }
      }
      expect((await t.steps(id))[0]!.decision).toBe("pending");
    });

    it("the assigned approver approves: final state, one deduction, the real actor on the ledger and in the audit trail", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      await t.decide(p.mgr.userId, step.id, "approved", "Enjoy");
      expect(await leaveStatus(id)).toBe("approved");
      expect(await deductions(id)).toEqual([{ amount: -1, created_by: p.mgr.userId }]);
      expect(await t.steps(id)).toHaveLength(1);
      expect(await t.audit(step.id)).toEqual([{ actor_id: p.mgr.userId, origin: "user", decision: "approved" }]);
      // A repeated decision is refused and adds nothing.
      await t.refused(() => t.decide(p.mgr.userId, step.id, "approved"), ALREADY);
      await t.refused(() => t.decide(p.mgr.userId, step.id, "rejected"), ALREADY);
      expect(await deductions(id)).toHaveLength(1);
    });

    it("a legitimate refusal: rejected, the comment kept, no deduction", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      await t.decide(p.mgr.userId, step.id, "rejected", "Project deadline that week");
      expect(await leaveStatus(id)).toBe("rejected");
      expect(await deductions(id)).toEqual([]);
      expect((await t.steps(id))[0]).toMatchObject({ decision: "rejected", comments: "Project deadline that week" });
      expect(await t.audit(step.id)).toEqual([{ actor_id: p.mgr.userId, origin: "user", decision: "rejected" }]);
    });

    it("a CEO's own leave is still approved on submission, in the CEO's own session and recorded as the CEO", async () => {
      await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${p.ceo.employeeId}', 'annual', '2026-01-01', 'accrual', 5, '${p.hr.userId}')`);
      const id = await leaveRequest(db, p.ceo);
      const step = (await t.steps(id))[0]!;
      expect(step).toMatchObject({ decision: "approved", approver_id: p.ceo.userId });
      expect(await leaveStatus(id)).toBe("approved");
      expect(await deductions(id)).toEqual([{ amount: -1, created_by: p.ceo.userId }]);
      expect(await t.audit(step.id)).toEqual([{ actor_id: p.ceo.userId, origin: "user", decision: "approved" }]);
    });

    it("a cancelled request cannot be decided, and a failed transaction leaves a decision that can be made again", async () => {
      const cancelled = await leaveRequest(db, p.emp);
      const cancelledStep = (await t.steps(cancelled))[0]!;
      await t.as(p.emp.userId, `select cancel_leave_request($1)`, [cancelled]);
      const before = await t.snapshot();
      await expect(t.decide(p.mgr.userId, cancelledStep.id, "approved")).rejects.toThrow();
      expect(await t.snapshot()).toBe(before);
      expect(await deductions(cancelled)).toEqual([]);

      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      const snap = await t.snapshot();
      const client = await t.open(p.mgr.userId);
      await client.query(`select decide_leave_approval($1, 'approved', null)`, [step.id]);
      await client.query("rollback"); // the request failed after the decision was made
      await client.end();
      expect(await t.snapshot()).toBe(snap);
      await t.decide(p.mgr.userId, step.id, "approved");
      expect(await deductions(id)).toHaveLength(1);
    });

    it("two decisions at the same moment: one takes effect, the other is told it was already decided", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      const first = await t.open(p.mgr.userId);
      const second = await t.open(p.mgr.userId);
      await first.query(`select decide_leave_approval($1, 'approved', 'first')`, [step.id]);
      const waiting = second.query(`select decide_leave_approval($1, 'rejected', 'second')`, [step.id]).then(
        () => "decided",
        (e: Error) => e.message,
      );
      await new Promise((r) => setTimeout(r, 300));
      await first.query("commit");
      expect(await waiting).toMatch(ALREADY);
      await second.query("rollback");
      await first.end();
      await second.end();
      expect(await leaveStatus(id)).toBe("approved");
      expect(await deductions(id)).toHaveLength(1);
      expect((await t.steps(id))[0]).toMatchObject({ decision: "approved", comments: "first" });
    });
  });

  let period = 0;
  /** A fictional run with one manual line, generated and submitted by the second Finance person. */
  async function payrollRun() {
    const id = randomUUID();
    period++;
    await t.as(p.gen.userId, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, COMPANY_AE, (period % 12) + 1, 2031 + Math.floor(period / 12), p.gen.userId]);
    await t.as(p.gen.userId, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency) values ($1, $2, 'bonus', 'Fictional bonus', 500, 'AED')`, [id, p.emp.employeeId]);
    await t.as(p.gen.userId, `update payroll_export_runs set status = 'submitted' where id = $1`, [id]);
    await t.as(p.gen.userId, `select create_initial_approval('payroll_export_run', $1)`, [id]);
    return id;
  }
  const run = async (id: string) =>
    (await t.admin<{ status: string; generated_by: string; authorized_by: string | null; authorized: boolean; sent: boolean }>(
      `select status, generated_by, authorized_by, authorized_at is not null as authorized, sent_at is not null as sent from payroll_export_runs where id = '${id}'`,
    ))[0]!;

  describe("two-step payroll", () => {
    it("Finance and the executive decide separately; nothing is authorised early; the authoriser is the executive who decided, not the requester", async () => {
      const id = await payrollRun();
      const one = (await t.steps(id))[0]!;
      expect(one.approver_id).toBe(p.fin.userId);
      // Refused before the first step: no identity, the generator, the executive on Finance's step.
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [one.id]), SIGN_IN);
      await t.refused(() => t.decide(p.gen.userId, one.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.ceo.userId, one.id, "approved"), ONLY_ASSIGNED);

      await t.decide(p.fin.userId, one.id, "approved", "Figures reviewed");
      expect(await run(id)).toMatchObject({ authorized_by: null, authorized: false, sent: false });
      expect((await run(id)).status).not.toBe("approved");
      const two = (await t.steps(id))[1]!;
      expect(two).toMatchObject({ step_order: 2, decision: "pending", approver_id: p.ceo.userId });

      // Refused between the steps: Finance on the executive's step, no identity (privilege present), the generator.
      await t.refused(() => t.decide(p.fin.userId, two.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.asRoleNoIdentity("anon", `select decide_leave_approval($1, 'approved', null)`, [two.id], true), SIGN_IN);
      await t.refused(() => t.decide(p.gen.userId, two.id, "approved"), ONLY_ASSIGNED);
      expect(await run(id)).toMatchObject({ authorized_by: null, authorized: false, sent: false });

      await t.decide(p.ceo.userId, two.id, "approved", "Signed off");
      expect(await run(id)).toEqual({ status: "approved", generated_by: p.gen.userId, authorized_by: p.ceo.userId, authorized: true, sent: false });
      expect(await t.audit(one.id)).toEqual([{ actor_id: p.fin.userId, origin: "user", decision: "approved" }]);
      expect(await t.audit(two.id)).toEqual([{ actor_id: p.ceo.userId, origin: "user", decision: "approved" }]);
      await t.refused(() => t.decide(p.ceo.userId, two.id, "approved"), ALREADY);
    });

    it("a rejection by Finance authorises nothing and opens no second step", async () => {
      const id = await payrollRun();
      const one = (await t.steps(id))[0]!;
      await t.decide(p.fin.userId, one.id, "rejected", "Numbers look wrong");
      expect(await run(id)).toMatchObject({ status: "rejected", authorized_by: null, authorized: false, sent: false, generated_by: p.gen.userId });
      expect(await t.steps(id)).toHaveLength(1);
    });
  });

  describe("claims, timesheets and letters: one valid and one refused each", () => {
    it("expense claim", async () => {
      const id = randomUUID();
      await t.as(p.emp.userId, `insert into reimbursement_claims (id, employee_id, currency) values ($1, $2, 'AED')`, [id, p.emp.employeeId]);
      await t.as(p.emp.userId, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount, description) values ($1, 1, current_date, 'equipment', 120, 'Fictional expense')`, [id]);
      await t.as(p.emp.userId, `select submit_reimbursement_claim($1)`, [id]);
      const step = (await t.steps(id))[0]!;
      expect(step.approver_id).toBe(p.mgr.userId);
      await t.refused(() => t.decide(p.peer.userId, step.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [step.id]), SIGN_IN);
      await t.decide(p.mgr.userId, step.id, "approved");
      expect((await t.steps(id)).at(-1)!.decision).toBe("approved");
      expect((await t.admin<{ status: string }>(`select status from reimbursement_claims where id = '${id}'`))[0]!.status).toBe("approved");
      expect(await t.audit(step.id)).toEqual([{ actor_id: p.mgr.userId, origin: "user", decision: "approved" }]);
    });

    it("timesheet", async () => {
      const id = randomUUID();
      await t.as(p.emp.userId, `insert into timesheets (id, employee_id, period_start, period_end) values ($1, $2, '2027-03-01'::date, '2027-03-07'::date)`, [id, p.emp.employeeId]);
      await t.as(p.emp.userId, `insert into timesheet_entries (timesheet_id, work_date, hours, task_description) values ($1, '2027-03-01', 8, 'Fictional work')`, [id]);
      await t.as(p.emp.userId, `select submit_timesheet($1)`, [id]);
      const step = (await t.steps(id))[0]!;
      expect(step.approver_id).toBe(p.mgr.userId);
      await t.refused(() => t.decide(p.lead.userId, step.id, "rejected"), ONLY_ASSIGNED);
      await t.refused(() => t.asRoleNoIdentity("postgres", `select decide_leave_approval($1, 'rejected', null)`, [step.id]), SIGN_IN);
      await t.decide(p.mgr.userId, step.id, "rejected", "Wrong project code");
      expect((await t.admin<{ status: string }>(`select status from timesheets where id = '${id}'`))[0]!.status).toBe("rejected");
      expect(await t.audit(step.id)).toEqual([{ actor_id: p.mgr.userId, origin: "user", decision: "rejected" }]);
    });

    it("letter", async () => {
      const template = randomUUID();
      const letter = async () => {
        const id = randomUUID();
        await db.seed(`insert into generated_letters (id, employee_id, template_id, generated_by, status) values ('${id}', '${p.emp.employeeId}', '${template}', '${p.hr.userId}', 'pending_approval')`);
        await t.as(p.hr.userId, `select create_initial_approval('generated_letter', $1)`, [id]);
        return id;
      };
      await db.seed(`insert into letter_templates (id, company_id, template_type, name, body_template) values ('${template}', '${COMPANY_AE}', 'salary_certificate', 'Salary certificate', 'To whom it may concern: {{employee.full_name}}')`);
      const a = await letter();
      const step = (await t.steps(a))[0]!;
      expect(step.approver_id).toBe(p.ceo.userId);
      await t.refused(() => t.decide(p.hr.userId, step.id, "approved"), ONLY_ASSIGNED); // the issuer
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [step.id]), SIGN_IN);
      await t.decide(p.ceo.userId, step.id, "approved");
      expect((await t.admin<{ status: string }>(`select status from generated_letters where id = '${a}'`))[0]!.status).not.toBe("pending_approval");
      expect(await t.audit(step.id)).toEqual([{ actor_id: p.ceo.userId, origin: "user", decision: "approved" }]);
      const b = await letter();
      await t.decide(p.ceo.userId, (await t.steps(b))[0]!.id, "rejected", "Wrong template");
      expect((await t.admin<{ status: string }>(`select status from generated_letters where id = '${b}'`))[0]!.status).toBe("void");
    });
  });

  describe("Recovery credit (its own route: a named lead, then the HR queue; the executive exception)", () => {
    const credit = async (who: Person) =>
      (await t.admin<{ b: number }>(`select coalesce(sum(days), 0)::float8 as b from comp_day_ledger where employee_id = '${who.employeeId}'`))[0]!.b;
    const creditRows = (who: Person) => t.admin<{ created_by: string }>(`select created_by from comp_day_ledger where employee_id = '${who.employeeId}'`);

    it("lead step then HR queue: no identity, the wrong person, an HR Admin of another company and the beneficiary are refused; the real deciders are recorded", async () => {
      const end = plusSeconds(SAT, 8 * H);
      await fx.setClock(plusSeconds(end, 9 * H));
      await fx.seedSessions(p.emp, [{ start: SAT, end, lead: p.lead.employeeId, project: "Project X", mode: "site_work" }]);
      await fx.recalc(p.emp);
      const request = (await fx.requests(p.emp))[0]!;
      expect(request.applicant_route).toBe("employee_lead_then_hr");
      const one = (await t.steps(request.id))[0]!;
      expect(one.approver_id).toBe(p.lead.userId);

      // The lead step has an assigned approver: this is the branch a missing identity used to pass.
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [one.id]), SIGN_IN);
      await t.refused(() => t.asRoleNoIdentity("postgres", `select approval_decide_internal($1, 'approved', null, null, 'system:executive_recovery_auto')`, [one.id]), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.peer.userId, one.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.emp.userId, one.id, "approved"), ONLY_ASSIGNED);

      await t.decide(p.lead.userId, one.id, "approved");
      const two = (await t.steps(request.id))[1]!;
      expect(two).toMatchObject({ step_order: 2, decision: "pending", approver_id: null, queue_roles: ["hr_admin"] });
      expect(await credit(p.emp)).toBe(0);

      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [two.id]), SIGN_IN);
      await t.refused(() => t.decide(p.otherHr.userId, two.id, "approved"), /./); // HR Admin of another company: not in this queue
      await t.refused(() => t.decide(p.lead.userId, two.id, "approved"), /./); // not an HR Admin
      await t.refused(() => t.decide(p.emp.userId, two.id, "approved"), /./); // the beneficiary

      await t.decide(p.hr.userId, two.id, "approved");
      expect((await fx.requests(p.emp))[0]!.status).toBe("approved");
      expect(await credit(p.emp)).toBe(1);
      expect(await creditRows(p.emp)).toEqual([{ created_by: p.hr.userId }]);
      expect(await t.audit(one.id)).toEqual([{ actor_id: p.lead.userId, origin: "user", decision: "approved" }]);
      expect(await t.audit(two.id)).toEqual([{ actor_id: p.hr.userId, origin: "user", decision: "approved" }]);
      await t.refused(() => t.decide(p.hr.userId, two.id, "approved"), ALREADY);
      expect(await credit(p.emp)).toBe(1);
    });

    it("the one automated decision still works and is recorded as automation, not as a person: a CEO's own credit approved by the background processor", async () => {
      const exec = await fx.newPerson(COMPANY_AE, "AE", ["cto"]);
      const end = plusSeconds(SAT, 8 * H);
      await fx.setClock(plusSeconds(end, 9 * H));
      await fx.seedSessions(exec, [{ start: SAT, end, mode: "office" }]);
      await fx.recalc(exec); // no signed-in user: the processor's path
      const request = (await fx.requests(exec))[0]!;
      expect(request.status).toBe("approved");
      expect(await credit(exec)).toBe(1);
      const step = (await t.steps(request.id))[0]!;
      expect(step).toMatchObject({ decision: "approved", approver_id: exec.userId });
      expect(step.comments).toMatch(/Approved automatically/);
      const trail = await t.audit(step.id);
      expect(trail).toHaveLength(1);
      expect(trail[0]!.actor_id).toBeNull();
      expect(trail[0]!.origin).not.toBe("user");
    });
  });

  it("the optional history review reads this run's decisions as consistent or documented automation, and changes nothing", async () => {
    const snap = await t.snapshot();
    const sql = readFileSync(path.join(MANUAL_SQL, "r0a_40_history_review_readonly.sql"), "utf8").replace(/;\s*$/, "");
    const review = Object.fromEntries((await t.admin<{ row_no: number; count: string }>(sql)).map((r) => [r.row_no, r.count]));
    expect(await t.snapshot()).toBe(snap);
    expect(Number(review[1])).toBeGreaterThan(10);
    expect(Number(review[2]) + Number(review[3])).toBe(Number(review[1]));
    expect(Number(review[3])).toBeGreaterThanOrEqual(1); // the CTO's credit approved by the processor
    for (const row of [4, 5, 6, 9, 10, 11, 12]) expect(review[row]).toBe("0");
    expect(review[7]).toBe("none");
    expect(Number(review[8])).toBeGreaterThanOrEqual(1);
    expect(Number(review[14])).toBeGreaterThanOrEqual(1); // the leave request its owner withdrew
    // Fictional damage to this test database's own trail: a decision with no person and no automatic-approval note is counted for a closer
    // look; one whose trail row is gone is counted as missing history, not as a finding.
    await db.seed(`
      update audit_log set actor_id = null where id = (select l.id from audit_log l join approvals a on a.id = l.record_id where l.table_name = 'approvals' and l.action = 'update' and a.entity_type = 'timesheet' limit 1);
      delete from audit_log where id = (select l.id from audit_log l join approvals a on a.id = l.record_id where l.table_name = 'approvals' and l.action = 'update' and a.entity_type = 'reimbursement_claim' limit 1);
    `);
    const again = Object.fromEntries((await t.admin<{ row_no: number; count: string }>(sql)).map((r) => [r.row_no, r.count]));
    expect([again[4], again[5], again[6], again[7]]).toEqual(["1", "1", "0", "timesheet=1"]);
  });
});

describe("R0A: owner pack on the database as it stood before the migration (containment, migration, recovery)", () => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const t = tools(db);
  let p: Awaited<ReturnType<typeof people>>;
  const file = (name: string) => readFileSync(path.join(MANUAL_SQL, name), "utf8");
  const rows = (name: string) => t.admin<{ row_no: number; kind: string; check_name: string; result: string }>(file(name).replace(/;\s*$/, ""));
  const anonDecide = (approvalId: string) => t.asRoleNoIdentity("anon", `select decide_leave_approval($1, 'approved', 'no identity')`, [approvalId]);
  const leaveStatus = async (id: string) => (await t.admin<{ status: string }>(`select status from leave_requests where id = '${id}'`))[0]!.status;
  let kept: string;

  beforeAll(async () => {
    await db.setupBefore(FIX);
    await db.seed(readFileSync(path.join(REPO, "supabase/tests/grant-authenticated-access.sql"), "utf8"));
    // What the owner's hosted check reported: anon, authenticated and service_role all hold EXECUTE.
    await db.seed(`grant execute on function ${DECIDE} to anon, authenticated, service_role`);
    p = await people(db, fx);
    kept = await leaveRequest(db, p.emp); // a pending step that must survive every stage untouched
  }, 180_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("before anything: the preflight passes and reports the exposure; a caller with no identity really can decide (rolled back)", async () => {
    const pre = await rows("r0a_00_preflight_readonly.sql");
    expect(pre.filter((r) => r.kind === "check").every((r) => r.result.startsWith("OK"))).toBe(true);
    expect(pre.find((r) => r.row_no === 6)!.result).toBe("true");
    const id = await leaveRequest(db, p.emp);
    const step = (await t.steps(id))[0]!;
    // Reproduction of the finding, inside a transaction that is rolled back.
    await expect(anonDecide(step.id)).resolves.toBeTruthy();
    expect((await t.steps(id))[0]!.decision).toBe("pending");
  });

  it("containment on the previous function: anon is refused, signed-in approval and the executive paths still work, repeatable", async () => {
    const snap = await t.snapshot();
    await db.seed(file("r0a_10_containment.sql"));
    await db.seed(file("r0a_10_containment.sql"));
    expect(await t.snapshot()).toBe(snap);
    const verify = await rows("r0a_20_verify_readonly.sql");
    expect(verify.filter((r) => r.row_no <= 4 || r.row_no === 9).every((r) => r.result === "OK")).toBe(true);
    expect(verify.filter((r) => r.row_no >= 5 && r.row_no <= 8).every((r) => r.result.startsWith("NOT YET"))).toBe(true);

    const id = await leaveRequest(db, p.emp);
    const step = (await t.steps(id))[0]!;
    await t.refused(() => anonDecide(step.id), DENIED);
    await t.refused(() => t.decide(p.peer.userId, step.id, "approved"), ONLY_ASSIGNED);
    await t.decide(p.mgr.userId, step.id, "approved"); // the previous app contract, unchanged
    expect(await leaveStatus(id)).toBe("approved");

    // Definer callers do not depend on the caller's privilege: a CEO's leave (their own session) and a CTO's Recovery credit (the processor).
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${p.ceo.employeeId}', 'annual', '2026-01-01', 'accrual', 5, '${p.hr.userId}')`);
    expect(await leaveStatus(await leaveRequest(db, p.ceo))).toBe("approved");
    const exec = await fx.newPerson(COMPANY_AE, "AE", ["cto"]);
    const end = plusSeconds(SAT, 8 * H);
    await fx.setClock(plusSeconds(end, 9 * H));
    await fx.seedSessions(exec, [{ start: SAT, end, mode: "office" }]);
    await fx.recalc(exec);
    expect((await fx.requests(exec))[0]!.status).toBe("approved");

    // What containment alone does NOT close, stated by test: a privileged caller with no identity is still not checked on the previous body.
    await expect(t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [(await t.steps(kept))[0]!.id])).resolves.toBeTruthy();
  });

  it("the migration installs over existing data without changing a row, and is repeatable", async () => {
    const snap = await t.snapshot();
    await db.applyMigration(FIX);
    await db.applyMigration(FIX);
    expect(await t.snapshot()).toBe(snap);
    const verify = await rows("r0a_20_verify_readonly.sql");
    expect(verify.filter((r) => r.kind === "check").map((r) => `${r.row_no}:${r.result}`)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}:OK`));
    const step = (await t.steps(kept))[0]!;
    await t.refused(() => anonDecide(step.id), DENIED);
    await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [step.id]), SIGN_IN);
  });

  it("forward recovery puts the previous bodies back and keeps the anonymous denial; the migration then installs again", async () => {
    const snap = await t.snapshot();
    await db.seed(file("r0a_90_forward_recovery.sql"));
    await db.seed(file("r0a_90_forward_recovery.sql"));
    expect(await t.snapshot()).toBe(snap);
    const pre = await rows("r0a_00_preflight_readonly.sql");
    expect(pre.find((r) => r.row_no === 2)!.result).toBe("OK (previous definition)");
    expect(pre.find((r) => r.row_no === 3)!.result).toBe("OK (previous definition)");
    expect(pre.find((r) => r.row_no === 6)!.result).toBe("false");
    const step = (await t.steps(kept))[0]!;
    await t.refused(() => anonDecide(step.id), DENIED);
    expect(await t.privilege("authenticated", DECIDE)).toBe(true);

    await db.applyMigration(FIX);
    await t.refused(() => anonDecide(step.id), DENIED);
    await t.decide(p.mgr.userId, step.id, "approved"); // the step that was pending before any of this is still decidable by its approver
    expect(await leaveStatus(kept)).toBe("approved");
    expect(await t.audit(step.id)).toEqual([{ actor_id: p.mgr.userId, origin: "user", decision: "approved" }]);
  });

  it("drift: an unexpected definition stops the containment and the migration, changing nothing", async () => {
    await db.seed(file("r0a_90_forward_recovery.sql"));
    await db.seed(`create or replace function public.decide_leave_approval(p_approval_id uuid, p_decision approval_decision, p_comments text default null)
      returns void language plpgsql security definer set search_path = public as $f$ begin raise exception 'a different function'; end; $f$`);
    const acl = async () => (await t.admin<{ acl: string }>(`select proacl::text as acl from pg_proc where oid = '${DECIDE}'::regprocedure`))[0]!.acl;
    const before = await acl();
    await expect(db.seed(file("r0a_10_containment.sql"))).rejects.toThrow(/R0A containment stopped: unexpected definition/);
    await db.seed("rollback");
    await expect(db.applyMigration(FIX)).rejects.toThrow(/R0A stopped: decide_leave_approval is not the expected definition/);
    expect(await acl()).toBe(before);
    expect((await t.admin<{ v: string | null }>(`select to_regprocedure('${INTERNAL}')::text as v`))[0]!.v).toBeNull();
    const pre = await rows("r0a_00_preflight_readonly.sql");
    expect(pre.find((r) => r.row_no === 2)!.result).toMatch(/^FAIL/);
  });
});
