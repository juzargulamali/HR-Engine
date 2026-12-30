import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, H, createRecoveryFixtures, plusSeconds, type Person } from "../src/recoveryFixtures";
import { ALSO_HR_ADMIN, decidePayrollStep, MARK_PAYROLL_RUN_CHECKED } from "../src/payrollFixtures";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";
import { allowUnclassifiedClaims } from "../src/legacyClaims";

// R0A approval integrity (audit FOUND-01 and NEW-V3): 20270126000200_approval_decision_identity.sql and the owner pack r0a_*.sql.
// Everything here is fictional. Part 1 runs on a database with every migration applied. Part 2 builds the database as it stood BEFORE
// the migration, with the grants and default privileges a hosted project has, and walks containment -> drift -> late failure -> migration ->
// drift with the helper present -> recovery -> migration again.
const FIX = "20270126000200_approval_decision_identity.sql";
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

/**
 * Cluster roles belong to the database server, not to the disposable test database, so they outlive it. This run therefore uses its own
 * roles only: uniquely named, NOLOGIN, no password, created here and dropped here. It never creates, alters, grants to or drops a role it
 * did not create (in particular not the real API login "authenticator", nor a role somebody else named "r0a_stranger").
 *  - api:   stands in for the API login. Its only membership is service_role, which is what SET ROLE needs. As the session's own
 *           identity it is distinct from the owner of the functions, which is the point of the automation-evidence tests.
 *  - other: an unrelated principal, used to model an unexpected grant, owner or default privilege.
 */
function runRoles(db: RlsTestDatabase) {
  const tag = `${process.pid.toString(36)}_${randomBytes(6).toString("hex")}`;
  const names = { api: `r0a_api_${tag}`, other: `r0a_other_${tag}` } as const;
  const created: string[] = [];
  const OUTSIDE = ["authenticator", "r0a_stranger"];
  let outsideBefore: string | null = null;
  const admin = async <T>(work: (client: Client) => Promise<T>, database?: string) => {
    const url = new URL(ADMIN_URL);
    if (database) url.pathname = `/${database}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  };
  /** Existence, login flag, inheritance, whether a password is set (never its value) and memberships in both directions of the roles this run must not touch. */
  const outside = (client: Client) =>
    client
      .query(
        `select coalesce(json_agg(json_build_array(a.rolname, a.rolcanlogin, a.rolinherit, a.rolpassword is not null, md5(coalesce(a.rolpassword, '')),
                  (select coalesce(json_agg(g.rolname order by g.rolname), '[]'::json) from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = a.oid),
                  (select coalesce(json_agg(g.rolname order by g.rolname), '[]'::json) from pg_auth_members m join pg_roles g on g.oid = m.member where m.roleid = a.oid))
                order by a.rolname), '[]'::json)::text as v
           from pg_authid a where a.rolname = any($1)`,
        [OUTSIDE],
      )
      .then((r) => r.rows[0].v as string);
  /** Creates one of this run's roles. A name that already exists is an error (never adopted); a role counts as ours only once CREATE succeeded. */
  async function create(kind: keyof typeof names) {
    await admin(async (client) => {
      if (outsideBefore === null) outsideBefore = await outside(client);
      await client.query(`create role ${names[kind]} nologin noinherit`);
      created.push(names[kind]);
      if (kind === "api") await client.query(`grant service_role to ${names[kind]}`);
    });
  }
  /** Removes what this run created, and only that: first what the roles hold inside the test database, then the database, then the roles.
   *  Runs after success, after a failed test and after a setup that stopped half way. Every failure is reported, none is swallowed. */
  async function cleanup() {
    const problems: string[] = [];
    const attempt = async (what: string, work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        problems.push(`${what}: ${(error as Error).message}`);
      }
    };
    if (created.length > 0) {
      await attempt("release what this run's roles hold in the test database", () =>
        admin(async (client) => {
          const exists = (await client.query("select 1 from pg_database where datname = $1", [db.dbName])).rowCount;
          if (!exists) return;
          await admin(async (inside) => {
            for (const role of created) {
              await inside.query(`reassign owned by ${role} to current_user`);
              await inside.query(`drop owned by ${role}`);
            }
          }, db.dbName);
        }),
      );
    }
    await attempt("drop the test database", () => db.teardown());
    for (const role of [...created].reverse()) await attempt(`drop role ${role}`, () => admin((client) => client.query(`drop role ${role}`)));
    await attempt("check the result", () =>
      admin(async (client) => {
        const left = (await client.query("select rolname from pg_roles where rolname = any($1)", [Object.values(names)])).rows.map((r) => r.rolname);
        if (left.length > 0) problems.push(`roles of this run still exist: ${left.join(", ")}`);
        if (outsideBefore !== null && (await outside(client)) !== outsideBefore) problems.push("a role this run must not touch (authenticator, r0a_stranger) changed");
      }),
    );
    created.length = 0;
    if (problems.length > 0) throw new Error(`R0A test cleanup failed. ${problems.join("; ")}`);
  }
  return { names, create, cleanup };
}

type Step = { id: string; step_order: number; decision: string; approver_id: string | null; queue_roles: string[] | null; comments: string | null };

function tools(db: RlsTestDatabase) {
  const roles = runRoles(db);
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
  const decide = (user: string, approvalId: string, decision: "approved" | "rejected", comment: string | null = null) =>
    as(user, `select decide_leave_approval($1, $2::approval_decision, $3)`, [approvalId, decision, comment]);
  // (payroll roles, row 96 B10) a payroll step is decided the way the app does it: prepared with the version shown, then decided by the same
  // signed-in person through decide_leave_approval. The refusals in this file keep the bare call, which that function answers first.
  const decidePayroll = (user: string, approvalId: string, decision: "approved" | "rejected", comment: string | null = null) => decidePayrollStep(db, user, approvalId, decision, comment);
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
  async function asRoleNoIdentity(role: string, sql: string, params: unknown[] = [], grantFirst = false) {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await client.query("begin");
      // Only inside this transaction, and rolled back: proves the identity check on its own, with the privilege deliberately present.
      if (grantFirst) await client.query(`grant execute on function ${DECIDE} to ${role}`);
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
  /** A dedicated connection, optionally exactly as the hosted API presents the service key (a session identity that is not the function owner, role service_role, a JWT
   *  whose role is service_role and no person) or as the database owner carrying a person's identity. Committed on success, rolled back on error. */
  async function session(kind: "owner" | "service" | { ownerAs: string }, sql: string, params: unknown[] = [], prepare: string[] = []) {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await client.query("begin");
      for (const statement of prepare) await client.query(statement);
      if (kind === "service") {
        await client.query(`set local session authorization ${roles.names.api}`);
        await client.query("set local role service_role");
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
      } else if (kind !== "owner") {
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: kind.ownerAs, role: "authenticated" })]);
      }
      const result = await client.query(sql, params);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      await client.end();
    }
  }
  /** Runs a whole SQL file (migration or owner file) on its own connection; a file that stops leaves nothing open. */
  async function runFile(sql: string) {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.end();
    }
  }
  /** Definitions and access of every function R0A touches or depends on, plus the default privileges: a refused change must leave this identical. */
  const objects = async () =>
    JSON.stringify(
      await admin(`select
        (select coalesce(json_agg(json_build_array(p.oid::regprocedure::text, md5(p.prosrc), p.proacl::text, p.proowner::regrole::text, p.prosecdef, p.proconfig::text) order by p.oid::regprocedure::text), '[]'::json)
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
             and p.proname in ('decide_leave_approval', 'approval_decide_internal', 'recovery_route_request', 'create_initial_approval', 'decide_recovery_credit_request', 'recovery_sync_window_requests', 'recovery_recalculate_employee', 'recovery_process_due')) as functions`),
    );
  const privilege = async (role: string, fn: string) => (await admin<{ v: boolean }>(`select has_function_privilege('${role}', '${fn}', 'execute') as v`))[0]!.v;
  const audit = (approvalId: string) =>
    admin<{ actor_id: string | null; origin: string; decision: string }>(
      `select actor_id, origin, after_data->>'decision' as decision from audit_log where table_name = 'approvals' and record_id = '${approvalId}' and action = 'update' order by occurred_at`,
    );
  /** Every audit row of one approvals row, in order: what the trigger actually stored. */
  const trail = (approvalId: string) =>
    admin<{ action: string; actor_id: string | null; origin: string; at: string }>(
      `select action, actor_id, origin, occurred_at::text as at from audit_log where table_name = 'approvals' and record_id = '${approvalId}' order by occurred_at, action`,
    );
  return { admin, as, decide, decidePayroll, steps, snapshot, refused, asRoleNoIdentity, open, privilege, audit, session, runFile, objects, trail, roles };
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
    -- A hosted project's default privileges give the service key every function unless a migration takes it away; this harness does not.
    -- The scheduled processor is reached with the service key, so model that here (it is what the Recovery cron route relies on).
    grant execute on function recovery_process_due(text, timestamptz, integer), recovery_recalculate_employee(uuid, timestamptz, text, text, uuid),
      recovery_sync_window_requests(uuid, uuid, text, text), recovery_route_request(uuid) to service_role;
  `);
  await db.seed(`
    update profiles set is_active = true, account_status = 'active' where id in (${Object.values(p).map((x) => `'${x.userId}'`).join(",")});
    update employees set manager_id = '${p.mgr.employeeId}' where id in ('${p.emp.employeeId}', '${p.peer.employeeId}', '${p.lead.employeeId}');
    update employees set manager_id = '${p.ceo.employeeId}' where id in ('${p.mgr.employeeId}', '${p.fin.employeeId}', '${p.gen.employeeId}', '${p.hr.employeeId}');
    -- The first payroll step goes to the longest-standing Finance holder: make that the reviewer, not the person who generates the run.
    update user_roles set granted_at = now() - interval '30 days' where user_id = '${p.fin.userId}' and role = 'finance';
    -- (payroll roles, row 96 B10) starting and submitting a payroll run is an HR Admin's: the person who generates the run here holds both roles
    ${ALSO_HR_ADMIN(p.gen.userId, COMPANY_AE)}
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

/**
 * The two starting states a database can be in before the R0A migration, with the result each must give. Every expected value is written
 * out here per fixture; none is computed from the privileges under test, and the two refusals are never interchangeable.
 *  - "public-only":   service_role never held a direct grant on the decision function (it could execute it through PUBLIC only). After
 *                     R0A it cannot execute it at all, so the service key with no person is stopped by the privilege.
 *  - "direct-grant":  the owner's default privileges gave every new function to anon, authenticated and service_role BEFORE the functions
 *                     were created (what a hosted project does; the owner's preflight of 23 December showed this, CONTAINED, with a direct
 *                     service grant). R0A neither adds nor removes that grant, so the service key with no person reaches the function,
 *                     and the function itself refuses it.
 */
const STARTING_STATES = [
  {
    name: "public-only",
    directServiceGrant: false,
    stages: {
      before: { grantees: ["PUBLIC", "postgres"], state: "OK: ORIGINAL", service: true, anon: true },
      contained: { grantees: ["authenticated", "postgres"], state: "OK: CONTAINED", service: false, anon: false },
      after: { grantees: ["authenticated", "postgres"], state: "OK: CORRECTED", service: false, anon: false },
    },
    granteesAfter: ["authenticated", "postgres"],
    serviceCanExecuteAfter: false,
    serviceRefusal: /permission denied for function decide_leave_approval/,
  },
  {
    name: "direct-grant",
    directServiceGrant: true,
    stages: {
      before: { grantees: ["PUBLIC", "anon", "authenticated", "postgres", "service_role"], state: "OK: ORIGINAL", service: true, anon: true },
      contained: { grantees: ["authenticated", "postgres", "service_role"], state: "OK: CONTAINED", service: true, anon: false },
      after: { grantees: ["authenticated", "postgres", "service_role"], state: "OK: CORRECTED", service: true, anon: false },
    },
    granteesAfter: ["authenticated", "postgres", "service_role"],
    serviceCanExecuteAfter: true,
    serviceRefusal: /Sign in to decide an approval/,
  },
] as const;

describe.each(STARTING_STATES)("R0A: an approval is decided only by an identified, active, authorised person (all migrations applied; service access before R0A: $name)", (start) => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const t = tools(db);
  let p: Awaited<ReturnType<typeof people>>;
  /** Who is named on the decision function's access list (PUBLIC shown as such), sorted. */
  const grantees = async () =>
    (await t.admin<{ g: string }>(
      `select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as g from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = '${DECIDE}'::regprocedure and a.privilege_type = 'EXECUTE' order by 1`,
    )).map((r) => r.g).sort();
  const stateNow = async () =>
    (await t.admin<{ row_no: number; result: string }>(readFileSync(path.join(MANUAL_SQL, "r0a_00_preflight_readonly.sql"), "utf8").replace(/;\s*$/, ""))).find((r) => r.row_no === 1)!.result;
  /** What was on the access list before R0A, after the owner's containment and after the migration, as observed while the database was built. */
  const stages: Record<string, { grantees: string[]; state: string; service: boolean; anon: boolean }> = {};
  /**
   * Builds the database in the order a real one gets there: the owner's default privileges for new functions are settled BEFORE any function
   * is created (given to the three API roles for "direct-grant"; explicitly absent for "public-only", whatever the server's template says),
   * every migration before R0A is applied, the owner's containment is applied (the contained baseline), and only then the actual R0A
   * migration. No privilege on the decision function is granted or revoked by hand afterwards. The tail mirrors RlsTestDatabase.setup() (the harness's table grants for the API
   * roles and the re-applied Stage C file), which is unrelated to function privileges.
   */
  async function build() {
    await db.setupBefore("0"); // the empty database and the auth and storage stubs; no migration yet
    await db.seed(`alter default privileges in schema public ${start.directServiceGrant ? "grant execute on functions to" : "revoke execute on functions from"} anon, authenticated, service_role`);
    const record = async (stage: string) => {
      stages[stage] = { grantees: await grantees(), state: await stateNow(), service: await t.privilege("service_role", DECIDE), anon: await t.privilege("anon", DECIDE) };
    };
    for (const name of readdirSync(path.join(REPO, "supabase/migrations")).filter((n) => n.endsWith(".sql")).sort()) {
      if (name === FIX) {
        await record("before");
        await t.runFile(readFileSync(path.join(MANUAL_SQL, "r0a_10_containment.sql"), "utf8"));
        await record("contained");
      }
      await db.applyMigration(name);
      if (name === FIX) await record("after");
    }
    await db.seed(readFileSync(path.join(REPO, "supabase/tests/grant-authenticated-access.sql"), "utf8"));
    await db.applyMigration("20270119000300_employee_private_columns_restrict.sql");
    await allowUnclassifiedClaims(db);
  }
  const deductions = (requestId: string) =>
    t.admin<{ amount: number; created_by: string }>(`select amount_days::float8 as amount, created_by from leave_ledger where reference_id = '${requestId}' and entry_type = 'deduction'`);
  const leaveStatus = async (id: string) => (await t.admin<{ status: string }>(`select status from leave_requests where id = '${id}'`))[0]!.status;

  beforeAll(async () => {
    await build();
    await t.roles.create("api");
    p = await people(db, fx);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 240_000);
  afterAll(() => t.roles.cleanup());

  describe("effective privileges", () => {
    it("the starting state is what this fixture says: the access list before, after the containment and after the migration, with the direct service grant neither added nor removed", async () => {
      expect(await grantees()).toEqual(start.granteesAfter);
      expect(await stateNow()).toBe("OK: CORRECTED");
      expect(stages).toEqual(start.stages);
      expect(stages.after!.grantees.includes("service_role")).toBe(start.directServiceGrant);
    });

    it("anon cannot execute the decision function; signed-in people can; a service_role grant is neither added nor removed; no API role can execute the internal function", async () => {
      expect(await t.privilege("anon", DECIDE)).toBe(false);
      expect(await t.privilege("authenticated", DECIDE)).toBe(true);
      // Explicit per fixture: without a direct grant it only ever had it through PUBLIC, which is gone; a direct grant is kept, not added.
      expect(await t.privilege("service_role", DECIDE)).toBe(start.serviceCanExecuteAfter);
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
      await t.refused(() => t.asRoleNoIdentity("service_role", call, [step.id], true), SIGN_IN);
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
      // The account check is in the internal function itself: a stated, signed-in, inactive person is refused there too.
      const asPerson = (user: string) => t.session({ ownerAs: user }, `select approval_decide_internal($1, 'approved', null, $2, 'user')`, [step.id, user]);
      await db.seed(`update profiles set account_status = 'deactivated' where id = '${p.mgr.userId}'`);
      try {
        await t.refused(() => asPerson(p.mgr.userId), NOT_ACTIVE);
      } finally {
        await db.seed(`update profiles set account_status = 'active' where id = '${p.mgr.userId}'`);
      }
      await t.refused(() => asPerson(p.peer.userId), ONLY_ASSIGNED);
    });

    it("the automated origin needs positive evidence of the trusted automation: the service key with no processor run is refused even with the privilege present", async () => {
      const id = await leaveRequest(db, p.emp);
      const step = (await t.steps(id))[0]!;
      const call = `select approval_decide_internal($1, 'approved', null, null, 'system:executive_recovery_auto')`;
      const grant = [`grant execute on function ${INTERNAL} to service_role`]; // inside the transaction only; rolled back by the refusal
      await t.refused(() => t.session("service", call, [step.id]), /permission denied for function approval_decide_internal/);
      await t.refused(() => t.session("service", call, [step.id], grant), /can only be made by the background processor/);
      // A processor marker set by hand does not widen what the origin may decide: this is not a CEO or CTO's own Recovery credit step.
      await t.refused(() => t.session("service", call, [step.id], [...grant, `select set_config('app.audit_origin', 'processor', true)`]), ONLY_ASSIGNED);
      expect(await t.privilege("service_role", INTERNAL)).toBe(false);
    });

    it("a payroll run can never be authorised by the automated origin, even on a step assigned to a CEO", async () => {
      const run = await payrollRun();
      await t.decidePayroll(p.fin.userId, (await t.steps(run))[0]!.id, "approved");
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
      await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the days on record
      // HR Batch 1 (owner answer Q13; migration 20270126000700 section 6): only a CEO or CTO for ALL companies is processed at once. The
      // fixture CEO holds the role for one company, so for this one test the CEO is also given it for all companies; where that migration
      // is not applied (the before-R0A build of this file) the extra grant changes nothing. What this test guards is unchanged: the
      // decision is made in the CEO's own session and recorded as the CEO. The grant is removed again so no other test sees it.
      const globalGrant = (await db.seed(`insert into user_roles (user_id, role, company_id) values ('${p.ceo.userId}', 'ceo', null) returning id`)).rows[0].id as string;
      const id = await leaveRequest(db, p.ceo).finally(() => db.seed(`delete from user_roles where id = '${globalGrant}'`));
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
    await db.seed(MARK_PAYROLL_RUN_CHECKED(id)); // set-up only (HR Batch 1 payroll correction): this suite is about who decides, not the check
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
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [one.id], true), SIGN_IN);
      await t.refused(() => t.decide(p.gen.userId, one.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.ceo.userId, one.id, "approved"), ONLY_ASSIGNED);

      await t.decidePayroll(p.fin.userId, one.id, "approved", "Figures reviewed");
      expect(await run(id)).toMatchObject({ authorized_by: null, authorized: false, sent: false });
      expect((await run(id)).status).not.toBe("approved");
      const two = (await t.steps(id))[1]!;
      expect(two).toMatchObject({ step_order: 2, decision: "pending", approver_id: p.ceo.userId });

      // Refused between the steps: Finance on the executive's step, no identity (privilege present), the generator.
      await t.refused(() => t.decide(p.fin.userId, two.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.asRoleNoIdentity("anon", `select decide_leave_approval($1, 'approved', null)`, [two.id], true), SIGN_IN);
      await t.refused(() => t.decide(p.gen.userId, two.id, "approved"), ONLY_ASSIGNED);
      expect(await run(id)).toMatchObject({ authorized_by: null, authorized: false, sent: false });

      await t.decidePayroll(p.ceo.userId, two.id, "approved", "Signed off");
      expect(await run(id)).toEqual({ status: "approved", generated_by: p.gen.userId, authorized_by: p.ceo.userId, authorized: true, sent: false });
      expect(await t.audit(one.id)).toEqual([{ actor_id: p.fin.userId, origin: "user", decision: "approved" }]);
      expect(await t.audit(two.id)).toEqual([{ actor_id: p.ceo.userId, origin: "user", decision: "approved" }]);
      await t.refused(() => t.decide(p.ceo.userId, two.id, "approved"), ALREADY);
    });

    it("a rejection by Finance authorises nothing and opens no second step", async () => {
      const id = await payrollRun();
      const one = (await t.steps(id))[0]!;
      await t.decidePayroll(p.fin.userId, one.id, "rejected", "Numbers look wrong");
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
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [step.id], true), SIGN_IN);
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
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [step.id], true), SIGN_IN);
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
      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [one.id], true), SIGN_IN);
      await t.refused(() => t.asRoleNoIdentity("postgres", `select approval_decide_internal($1, 'approved', null, null, 'system:executive_recovery_auto')`, [one.id]), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.peer.userId, one.id, "approved"), ONLY_ASSIGNED);
      await t.refused(() => t.decide(p.emp.userId, one.id, "approved"), ONLY_ASSIGNED);

      await t.decide(p.lead.userId, one.id, "approved");
      const two = (await t.steps(request.id))[1]!;
      expect(two).toMatchObject({ step_order: 2, decision: "pending", approver_id: null, queue_roles: ["hr_admin"] });
      expect(await credit(p.emp)).toBe(0);

      await t.refused(() => t.asRoleNoIdentity("service_role", `select decide_leave_approval($1, 'approved', null)`, [two.id], true), SIGN_IN);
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

    const execShift = async (roles: string[], viaProcessor = false) => {
      const exec = await fx.newPerson(COMPANY_AE, "AE", roles);
      await db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${exec.userId}'`);
      const end = plusSeconds(SAT, 8 * H);
      await fx.setClock(plusSeconds(end, 1 * H));
      await fx.seedSessions(exec, [{ start: SAT, end, mode: "office" }]);
      if (viaProcessor) {
        // As in real use: the day is recalculated while its window is still open (nothing to credit yet), which leaves an open period
        // for the scheduled processor to pick up once the window has closed.
        await fx.recalc(exec);
        expect(await fx.requests(exec)).toEqual([]);
      }
      await fx.setClock(plusSeconds(end, 9 * H));
      return exec;
    };
    const recalcSql = `select recovery_recalculate_employee($1::uuid, null, 'test')`;

    it("the Recovery route and everything that reaches it is closed to anon and signed-in callers; only the owner and the service key may start it", async () => {
      for (const fn of ["recovery_route_request(uuid)", "recovery_sync_window_requests(uuid,uuid,text,text)", "recovery_recalculate_employee(uuid,timestamp with time zone,text,text,uuid)", "recovery_process_due(text,timestamp with time zone,integer)"]) {
        expect(await t.privilege("anon", `public.${fn}`)).toBe(false);
        expect(await t.privilege("authenticated", `public.${fn}`)).toBe(false);
        expect((await t.admin<{ acl: string }>(`select proacl::text as acl from pg_proc where oid = 'public.${fn}'::regprocedure`))[0]!.acl).toBe("{postgres=X/postgres,service_role=X/postgres}"); // service_role: granted by this test's setup, as hosted defaults do
      }
      const callers = await t.admin<{ f: string }>(`select c.oid::regprocedure::text as f from pg_proc c join pg_namespace n on n.oid = c.pronamespace where n.nspname = 'public' and c.proname <> 'recovery_route_request' and c.prosrc ~* '(perform|select)\\s+(public\\.)?recovery_route_request\\s*\\(' order by 1`);
      expect(callers.map((c) => c.f)).toEqual(["recovery_recalculate_employee(uuid,timestamp with time zone,text,text,uuid)", "recovery_sync_window_requests(uuid,uuid,text,text)"]);
    });

    it("the actual processor path (service key, recovery_process_due): approved automatically; the audit trail stores no person and origin 'processor'", async () => {
      const exec = await execShift(["cto"], true);
      const outcome = await t.session("service", `select recovery_process_due('vercel_cron') as r`);
      expect(outcome.rows[0].r.status).toBe("succeeded");
      const request = (await fx.requests(exec))[0]!;
      expect(request.status).toBe("approved");
      expect(await credit(exec)).toBe(1);
      const step = (await t.steps(request.id))[0]!;
      expect(step).toMatchObject({ decision: "approved", approver_id: exec.userId });
      expect(step.comments).toMatch(/^Approved automatically: /);
      // What is persisted: the processor's own origin (set by recovery_process_due for its whole run), no person, and the step created and
      // decided in one transaction. The internal label 'system:executive_recovery_auto' is an argument, not a stored value.
      const trail = await t.trail(step.id);
      expect(trail.map((r) => [r.action, r.actor_id, r.origin])).toEqual([["insert", null, "processor"], ["update", null, "processor"]]);
      expect(trail[0]!.at).toBe(trail[1]!.at);
      expect(await creditRows(exec)).toEqual([{ created_by: exec.userId }]); // the ledger needs an account; there is no system account (unchanged)
      const runs = await t.admin<{ origin: string; status: string }>(`select origin, status from recovery_processor_runs order by started_at desc limit 1`);
      expect(runs).toEqual([{ origin: "vercel_cron", status: "succeeded" }]);
    });

    it("an unrelated context with no signed-in person (the service key outside a processor run) is NOT automation: the credit waits in the HR queue for a human", async () => {
      const exec = await execShift(["ceo"]);
      await t.session("service", recalcSql, [exec.employeeId]);
      const request = (await fx.requests(exec))[0]!;
      expect(request.status).not.toBe("approved");
      expect(await credit(exec)).toBe(0);
      const step = (await t.steps(request.id))[0]!;
      expect(step).toMatchObject({ decision: "pending", approver_id: null, queue_roles: ["hr_admin"] });
      // The service key with no person, outside a processor run. Which refusal it meets is fixed per fixture (the privilege, or the function's
      // own identity check); either way nothing changes (t.refused compares steps, requests, ledgers and the audit count before and after).
      await t.refused(() => t.session("service", `select decide_leave_approval($1, 'approved', null)`, [step.id]), start.serviceRefusal);
      await t.refused(() => t.session("service", `select decide_leave_approval($1, 'approved', null)`, [step.id], [`grant execute on function ${DECIDE} to service_role`]), SIGN_IN);
      expect((await t.steps(request.id))[0]).toMatchObject({ decision: "pending", approver_id: null });
      expect(await credit(exec)).toBe(0);
      expect(await t.trail(step.id)).toHaveLength(1); // only its creation: no decision was recorded by either refusal
      await t.decide(p.hr.userId, step.id, "approved");
      expect(await credit(exec)).toBe(1); // exactly one credit
      expect(await creditRows(exec)).toHaveLength(1);
      expect(await t.audit(step.id)).toEqual([{ actor_id: p.hr.userId, origin: "user", decision: "approved" }]); // exactly one decision, by the HR Admin
    });

    it("the signed-in executive path is kept and recorded as the executive; a deactivated executive is refused and nothing changes", async () => {
      const exec = await execShift(["ceo"]);
      await db.seed(`update profiles set account_status = 'deactivated' where id = '${exec.userId}'`);
      await t.refused(() => t.session({ ownerAs: exec.userId }, recalcSql, [exec.employeeId]), NOT_ACTIVE);
      await db.seed(`update profiles set account_status = 'active' where id = '${exec.userId}'`);
      await t.session({ ownerAs: exec.userId }, recalcSql, [exec.employeeId]);
      const request = (await fx.requests(exec))[0]!;
      expect(request.status).toBe("approved");
      const step = (await t.steps(request.id))[0]!;
      expect(step).toMatchObject({ decision: "approved", approver_id: exec.userId });
      expect((await t.trail(step.id)).map((r) => [r.action, r.actor_id, r.origin])).toEqual([["insert", exec.userId, "user"], ["update", exec.userId, "user"]]);
      expect(await creditRows(exec)).toEqual([{ created_by: exec.userId }]);
    });

    it("a database-owner session (owner SQL, local rehearsal) is the other trusted automation context; the audit trail stores no person and the generic origin 'system'", async () => {
      const exec = await execShift(["cto"]);
      await fx.recalc(exec);
      const request = (await fx.requests(exec))[0]!;
      expect(request.status).toBe("approved");
      const step = (await t.steps(request.id))[0]!;
      expect((await t.trail(step.id)).map((r) => [r.action, r.actor_id, r.origin])).toEqual([["insert", null, "system"], ["update", null, "system"]]);
    });
  });

  it("the optional history review: comments alone are not automation, corroborated processor approvals are, and nothing is changed", async () => {
    const snap = await t.snapshot();
    const sql = readFileSync(path.join(MANUAL_SQL, "r0a_40_history_review_readonly.sql"), "utf8").replace(/;\s*$/, "");
    const review = async () => Object.fromEntries((await t.admin<{ row_no: number; count: string }>(sql)).map((r) => [r.row_no, r.count]));
    const first = await review();
    expect(await t.snapshot()).toBe(snap);
    expect(Object.keys(first)).toHaveLength(15);
    expect(Number(first[1])).toBeGreaterThan(15);
    // This run: one genuine processor approval (documented); one owner-session approval whose stored origin is the generic 'system'
    // (inconclusive by design: the trail alone cannot tell it from a caller with no identity); everything else names its approver.
    expect([first[3], first[4], first[5], first[6], first[7]]).toEqual(["1", "1", "0", "0", "0"]);
    expect(first[8]).toBe("recovery_credit=1");
    expect(Number(first[2]) + 2).toBe(Number(first[1]));
    expect([first[10], first[11], first[12], first[13]]).toEqual(["0", "0", "0", "0"]);
    expect(Number(first[9])).toBeGreaterThanOrEqual(1);
    expect(Number(first[15])).toBeGreaterThanOrEqual(1); // the leave request its owner withdrew

    // Fictional damage to this test database's own records, to prove each class (the review itself never edits anything):
    await db.seed(`
      -- a misleading comment on an unrelated decision, with the person removed from its trail: must NOT count as documented automation
      update approvals set comments = 'Approved automatically: a CEO or CTO''s Recovery Leave needs no approver.' where id = (select id from approvals where entity_type = 'reimbursement_claim' and decision = 'approved' limit 1);
      update audit_log set actor_id = null, origin = 'system' where table_name = 'approvals' and action = 'update' and record_id = (select id from approvals where entity_type = 'reimbursement_claim' and decision = 'approved' limit 1);
      -- a decision with no person and nothing pointing to automation
      update audit_log set actor_id = null, origin = 'system' where table_name = 'approvals' and action = 'update' and record_id = (select id from approvals where entity_type = 'timesheet' limit 1);
      -- a decision whose trail is gone
      delete from audit_log where table_name = 'approvals' and action = 'update' and record_id = (select id from approvals where entity_type = 'generated_letter' and decision = 'rejected' limit 1);
      -- a payroll run whose recorded authoriser is its generator, not the executive who decided
      update payroll_export_runs set authorized_by = generated_by where status = 'approved';
      -- a decision whose trail names somebody other than the assigned approver
      update audit_log set actor_id = '${p.peer.userId}' where table_name = 'approvals' and action = 'update' and record_id = (select id from approvals where entity_type = 'generated_letter' and decision = 'approved' limit 1);
    `);
    const after = await review();
    expect([after[3], after[4], after[5], after[6], after[7]]).toEqual(["1", "2", "1", "1", "1"]);
    expect(after[8]).toBe("recovery_credit=1, reimbursement_claim=1, timesheet=1");
    expect([after[10], after[11], after[12]]).toEqual(["1", "1", "0"]);
    expect(after[1]).toBe(first[1]);
  });
});

describe("R0A: owner pack on the database as it stood before the migration (containment, migration, drift, late failure, recovery)", () => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const t = tools(db);
  let p: Awaited<ReturnType<typeof people>>;
  const file = (name: string) => readFileSync(path.join(MANUAL_SQL, name), "utf8");
  const MIGRATION = readFileSync(path.join(REPO, "supabase/migrations", FIX), "utf8");
  const rows = (name: string) => t.admin<{ row_no: number; kind: string; check_name: string; result: string }>(file(name).replace(/;\s*$/, ""));
  const state = async () => (await rows("r0a_00_preflight_readonly.sql")).find((r) => r.row_no === 1)!.result;
  const checks = async () => (await rows("r0a_20_verify_readonly.sql")).filter((r) => r.kind === "check").map((r) => `${r.row_no}:${r.result.replace(/ \(.*$/, "")}`);
  const anonDecide = (approvalId: string) => t.asRoleNoIdentity("anon", `select decide_leave_approval($1, 'approved', 'no identity')`, [approvalId]);
  const leaveStatus = async (id: string) => (await t.admin<{ status: string }>(`select status from leave_requests where id = '${id}'`))[0]!.status;
  const functionDef = async (signature: string) => (await t.admin<{ d: string }>(`select pg_get_functiondef('${signature}'::regprocedure) as d`))[0]!.d;
  /** Every writing file must refuse, and definitions, access and business state must be exactly as before. */
  async function everythingRefuses(expectState: RegExp) {
    expect(await state()).toMatch(expectState);
    const [objects, business] = [await t.objects(), await t.snapshot()];
    await expect(t.runFile(file("r0a_10_containment.sql"))).rejects.toThrow(/R0A containment stopped/);
    await expect(t.runFile(MIGRATION)).rejects.toThrow(/R0A migration stopped/);
    await expect(t.runFile(file("r0a_90_forward_recovery.sql"))).rejects.toThrow(/R0A recovery stopped/);
    expect(await t.objects()).toBe(objects);
    expect(await t.snapshot()).toBe(business);
  }
  let kept: string;

  beforeAll(async () => {
    await db.setupBefore(FIX);
    await db.seed(readFileSync(path.join(REPO, "supabase/tests/grant-authenticated-access.sql"), "utf8"));
    await db.seed(`
      -- What the owner's hosted check reported: anon and authenticated hold EXECUTE. service_role is left here with NO direct grant
      -- (it reaches the function through PUBLIC only), to prove that no file adds a service privilege that was not there.
      grant execute on function ${DECIDE} to anon, authenticated;
      revoke execute on function ${DECIDE} from service_role;
      -- A hosted project gives every new function in public to the three API roles: the migration must end with the internal function restricted anyway.
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    `);
    await t.roles.create("api");
    await t.roles.create("other");
    p = await people(db, fx);
    kept = await leaveRequest(db, p.emp); // a pending step that must survive every stage untouched
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 180_000);
  afterAll(() => t.roles.cleanup());

  it("every file carries the same state recognition, byte for byte", () => {
    const block = (text: string) => [...text.matchAll(/-- r0a-state:begin[\s\S]*?-- r0a-state:end/g)].map((m) => m[0]);
    const reference = block(file("r0a_00_preflight_readonly.sql"));
    expect(reference).toHaveLength(1);
    expect(block(file("r0a_20_verify_readonly.sql"))).toEqual(reference);
    for (const text of [file("r0a_10_containment.sql"), file("r0a_90_forward_recovery.sql"), MIGRATION]) expect(block(text)).toEqual([reference[0], reference[0]]); // before the first write and before commit
    for (const text of [file("r0a_10_containment.sql"), file("r0a_90_forward_recovery.sql"), MIGRATION]) {
      expect(text.match(/^begin;$/gm)).toHaveLength(1);
      expect(text.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("ORIGINAL: recognised, the exposure is real (rolled back), and the recovery file refuses to run", async () => {
    expect(await state()).toBe("OK: ORIGINAL");
    expect(await checks()).toEqual(["1:OK: ORIGINAL", "2:NOT YET", "3:NOT YET", "4:OK", "5:NOT YET", "6:NOT YET", "7:OK", "8:OK"]);
    const id = await leaveRequest(db, p.emp);
    const step = (await t.steps(id))[0]!;
    await expect(anonDecide(step.id)).resolves.toBeTruthy(); // reproduction of the finding, inside a transaction that is rolled back
    expect((await t.steps(id))[0]!.decision).toBe("pending");
    const [objects, business] = [await t.objects(), await t.snapshot()];
    await expect(t.runFile(file("r0a_90_forward_recovery.sql"))).rejects.toThrow(/R0A recovery stopped: .* State found: ORIGINAL/);
    expect(await t.objects()).toBe(objects);
    expect(await t.snapshot()).toBe(business);
  });

  it("containment: only the access list of the one function changes; anon and PUBLIC lose it, authenticated keeps it, service_role is not added; repeatable", async () => {
    const before = JSON.parse(await t.objects()) as { functions: unknown[][] }[];
    const business = await t.snapshot();
    expect(await t.privilege("service_role", DECIDE)).toBe(true); // through PUBLIC only
    await t.runFile(file("r0a_10_containment.sql"));
    const once = await t.objects();
    await t.runFile(file("r0a_10_containment.sql"));
    expect(await t.objects()).toBe(once);
    expect(await t.snapshot()).toBe(business);
    expect(await state()).toBe("OK: CONTAINED");
    expect(await checks()).toEqual(["1:OK: CONTAINED", "2:OK", "3:OK", "4:OK", "5:NOT YET", "6:NOT YET", "7:OK", "8:OK"]);
    const after = JSON.parse(once) as { functions: unknown[][] }[];
    const changed = after[0]!.functions.filter((row, n) => JSON.stringify(row) !== JSON.stringify(before[0]!.functions[n]));
    expect(changed.map((row) => row[0])).toEqual(["decide_leave_approval(uuid,approval_decision,text)"]);
    expect(changed[0]![1]).toBe(before[0]!.functions.find((row) => row[0] === changed[0]![0])![1]); // same body
    expect(changed[0]![2]).toBe("{postgres=X/postgres,authenticated=X/postgres}");
    expect(await t.privilege("anon", DECIDE)).toBe(false);
    expect(await t.privilege("authenticated", DECIDE)).toBe(true);
    expect(await t.privilege("service_role", DECIDE)).toBe(false); // it had it only through PUBLIC; none was added

    const id = await leaveRequest(db, p.emp);
    const step = (await t.steps(id))[0]!;
    await t.refused(() => anonDecide(step.id), DENIED);
    await t.refused(() => t.decide(p.peer.userId, step.id, "approved"), ONLY_ASSIGNED);
    await t.decide(p.mgr.userId, step.id, "approved"); // the previous app contract, unchanged
    expect(await leaveStatus(id)).toBe("approved");
    // Callers inside the database do not depend on the caller's privilege: a CEO's leave (own session) and a CTO's Recovery credit (the processor).
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${p.ceo.employeeId}', 'annual', '2026-01-01', 'accrual', 5, '${p.hr.userId}')`);
    expect(await leaveStatus(await leaveRequest(db, p.ceo))).toBe("approved");
    const exec = await fx.newPerson(COMPANY_AE, "AE", ["cto"]);
    const end = plusSeconds(SAT, 8 * H);
    await fx.setClock(plusSeconds(end, 1 * H));
    await fx.seedSessions(exec, [{ start: SAT, end, mode: "office" }]);
    await fx.recalc(exec); // window still open: leaves an open period for the processor
    await fx.setClock(plusSeconds(end, 9 * H));
    await t.session("service", `select recovery_process_due('vercel_cron')`);
    expect((await fx.requests(exec))[0]!.status).toBe("approved");
    // What containment alone does NOT close, stated by test: on the previous body a privileged caller with no identity is still not checked.
    await expect(t.asRoleNoIdentity("postgres", `select decide_leave_approval($1, 'approved', null)`, [(await t.steps(kept))[0]!.id])).resolves.toBeTruthy();
  });

  it("drift before installation: an unexpected grant or an unexpected caller makes the state UNRECOGNISED and every writing file refuses", async () => {
    await db.seed(`grant execute on function ${DECIDE} to ${t.roles.names.other}`);
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(`revoke execute on function ${DECIDE} from ${t.roles.names.other}`);
    expect(await state()).toBe("OK: CONTAINED");

    await db.seed(`create function public.r0a_unexpected_caller(p uuid) returns void language plpgsql as $f$ begin perform decide_leave_approval(p, 'approved', null); end; $f$`);
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(`drop function public.r0a_unexpected_caller(uuid)`);

    await db.seed(`alter function ${DECIDE} security invoker`);
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(`alter function ${DECIDE} security definer`);
    expect(await state()).toBe("OK: CONTAINED");

    await db.seed(`alter function public.recovery_route_request(uuid) owner to ${t.roles.names.other}`);
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(`alter function public.recovery_route_request(uuid) owner to postgres`);
    expect(await state()).toBe("OK: CONTAINED");
  });

  it("a late failure rolls the whole migration back: nothing partial is left", async () => {
    // The last check fails because a role nobody expected is given every new function: the internal function would not be owner-only.
    await db.seed(`alter default privileges in schema public grant execute on functions to ${t.roles.names.other}`);
    const [objects, business] = [await t.objects(), await t.snapshot()];
    await expect(t.runFile(MIGRATION)).rejects.toThrow(/R0A migration stopped: the result is not the corrected state\. State before: CONTAINED, after: UNRECOGNISED/);
    expect(await t.objects()).toBe(objects);
    expect(await t.snapshot()).toBe(business);
    expect((await t.admin<{ v: string | null }>(`select to_regprocedure('${INTERNAL}')::text as v`))[0]!.v).toBeNull();
    expect(await state()).toBe("OK: CONTAINED");
    await db.seed(`alter default privileges in schema public revoke execute on functions from ${t.roles.names.other}`);
  });

  it("the migration installs over existing data without changing a row, restricts the internal function to its owner, and is repeatable", async () => {
    const business = await t.snapshot();
    await t.runFile(MIGRATION);
    const once = await t.objects();
    await t.runFile(MIGRATION);
    await t.runFile(file("r0a_10_containment.sql")); // harmless on the corrected state
    expect(await t.objects()).toBe(once);
    expect(await t.snapshot()).toBe(business);
    expect(await state()).toBe("OK: CORRECTED");
    expect(await checks()).toEqual(["1:OK: CORRECTED", "2:OK", "3:OK", "4:OK", "5:OK", "6:OK", "7:OK", "8:OK"]);
    // The default privileges above gave the new function to all three API roles at creation; the migration took them away again.
    expect((await t.admin<{ acl: string }>(`select proacl::text as acl from pg_proc where oid = '${INTERNAL}'::regprocedure`))[0]!.acl).toBe("{postgres=X/postgres}");
    for (const role of ["anon", "authenticated", "service_role"]) expect(await t.privilege(role, INTERNAL)).toBe(false);
    expect(await t.privilege("service_role", DECIDE)).toBe(false); // still not added
    const step = (await t.steps(kept))[0]!;
    await t.refused(() => anonDecide(step.id), DENIED);
    await t.refused(() => t.asRoleNoIdentity("postgres", `select decide_leave_approval($1, 'approved', null)`, [step.id]), SIGN_IN);
  });

  it("drift after installation, with the helper present: a later edit, a partial installation and an unexpected grant each stop every file", async () => {
    // (1) a later edit of the public function: the helper exists, but that proves nothing
    const decideDef = await functionDef(DECIDE);
    await db.seed(`create or replace function public.decide_leave_approval(p_approval_id uuid, p_decision approval_decision, p_comments text default null)
      returns void language plpgsql security definer set search_path = public as $f$ begin perform approval_decide_internal(p_approval_id, p_decision, p_comments, auth.uid(), 'user'); end; $f$`);
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(decideDef);
    expect(await state()).toBe("OK: CORRECTED");
    // (2) a later edit of the Recovery route
    const routeDef = await functionDef("public.recovery_route_request(uuid)");
    await db.seed(routeDef.replace("v_trusted_automation boolean;", "v_trusted_automation boolean; v_later_edit int;"));
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(routeDef);
    // (3) a partial installation: the helper is missing while the other two are the corrected ones
    const internalDef = await functionDef(INTERNAL);
    await db.seed(`drop function ${INTERNAL}`);
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(internalDef + `; revoke all on function ${INTERNAL} from public, anon, authenticated, service_role`);
    expect(await state()).toBe("OK: CORRECTED");
    // (4) an unexpected grant on the internal function
    await db.seed(`grant execute on function ${INTERNAL} to service_role`);
    await everythingRefuses(/^FAIL: UNRECOGNISED/);
    await db.seed(`revoke execute on function ${INTERNAL} from service_role`);
    expect(await state()).toBe("OK: CORRECTED");
  });

  it("forward recovery: the previous bodies come back, anonymous access does not; a repeat is harmless; the migration installs again", async () => {
    const business = await t.snapshot();
    await t.runFile(file("r0a_90_forward_recovery.sql"));
    const once = await t.objects();
    expect(await state()).toBe("OK: CONTAINED");
    await t.runFile(file("r0a_90_forward_recovery.sql"));
    expect(await t.objects()).toBe(once);
    expect(await t.snapshot()).toBe(business);
    expect(await checks()).toEqual(["1:OK: CONTAINED", "2:OK", "3:OK", "4:OK", "5:NOT YET", "6:NOT YET", "7:OK", "8:OK"]);
    const step = (await t.steps(kept))[0]!;
    await t.refused(() => anonDecide(step.id), DENIED);
    expect(await t.privilege("authenticated", DECIDE)).toBe(true);
    expect(await t.privilege("service_role", DECIDE)).toBe(false);

    await t.runFile(MIGRATION);
    expect(await state()).toBe("OK: CORRECTED");
    await t.refused(() => anonDecide(step.id), DENIED);
    await t.decide(p.mgr.userId, step.id, "approved"); // the step that was pending before any of this is still decidable by its approver
    expect(await leaveStatus(kept)).toBe("approved");
    expect(await t.audit(step.id)).toEqual([{ actor_id: p.mgr.userId, origin: "user", decision: "approved" }]);
  });
});
