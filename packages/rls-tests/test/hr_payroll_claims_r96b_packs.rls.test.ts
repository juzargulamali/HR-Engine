import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { RlsTestDatabase } from "../src/harness";

// HR Batch 1, row 96 part B: the owner pack rehearsed on a disposable database (fictional data only).
// Order: preflight, a forced late failure, install, install again, verify, privileges, failure cases, forward recovery, recovery again, re-install.
// Round 2: the database is given the owner-reported hosted defaults BEFORE row 96 is installed (every new function executable by anon,
// authenticated and service_role; every privilege on a new table for the same three roles), and the test harness's blanket grant is not
// applied afterwards, so what is tested is what the migration itself leaves.
const REPO = path.resolve(__dirname, "../../..");
const MANUAL_SQL = path.join(REPO, "supabase/manual-sql");
const FIX = "20270126000800_hr_settlement_payroll_claims.sql";
const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "";
const file = (name: string) => readFileSync(path.join(MANUAL_SQL, name), "utf8");
type Row = { row_no: number; kind: string; check_name: string; result: string };

const CO = "96b00000-0000-4000-8000-0000000000c1";
const FIN_USER = "96b00000-0000-4000-8000-0000000000a1";
const FIN_EMP = "96b00000-0000-4000-8000-0000000000e1";
const HR_USER = "96b00000-0000-4000-8000-0000000000a2";
const HR_EMP = "96b00000-0000-4000-8000-0000000000e3";
const CEO_USER = "96b00000-0000-4000-8000-0000000000a3";
const JOINER = "96b00000-0000-4000-8000-0000000000e2";
const RUN = "96b00000-0000-4000-8000-0000000000f1";

describe.skipIf(!ADMIN_URL)("row 96 part B owner pack", () => {
  const db = new RlsTestDatabase();
  const rowsOf = async (name: string) => (await db.seed(file(name).replace(/;\s*$/, ""))).rows as Row[];
  const preflight = async () => (await rowsOf("hrb1_r96b_00_preflight_readonly.sql")).find((r) => r.row_no === 1)!.result;
  const verify = async () => (await rowsOf("hrb1_r96b_20_verify_readonly.sql")).filter((r) => r.kind === "check");
  /** A whole file on its own connection, so a file that stops leaves nothing open. */
  const runFile = async (sql: string) => {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try { await client.query(sql); } finally { await client.query("rollback").catch(() => undefined); await client.end(); }
  };
  const objects = async () => JSON.stringify((await db.seed(`
    select 'f' k, p.oid::regprocedure::text n, md5(p.prosrc) d, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'payroll%' or p.proname in ('generate_payroll_export_lines', 'claim_payroll_positions')
    union all select 't', t.tgname, t.tgrelid::regclass::text, t.tgenabled::text from pg_trigger t where not t.tgisinternal and t.tgname like 'payroll%'
    order by 1, 2`)).rows);

  /** Everything in the public schema that an installation could leave behind: functions with their access lists, tables, columns, triggers, policies, indexes. */
  const catalogue = async () => (await db.seed(`
    select 'function' k, p.oid::regprocedure::text n, md5(p.prosrc) || ' ' || coalesce(p.proacl::text, 'default') d from pg_proc p where p.pronamespace = 'public'::regnamespace
    union all select 'table', c.relname, c.relkind::text || ' ' || c.relrowsecurity || ' ' || coalesce(c.relacl::text, 'default') from pg_class c where c.relnamespace = 'public'::regnamespace
    union all select 'column', table_name || '.' || column_name, data_type from information_schema.columns where table_schema = 'public'
    union all select 'trigger', t.tgrelid::regclass::text || '.' || t.tgname, t.tgenabled::text from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
    union all select 'policy', tablename || '.' || policyname, cmd from pg_policies where schemaname = 'public'
    order by 1, 2`)).rows as { k: string; n: string; d: string }[];

  beforeAll(async () => {
    await db.setupBefore(FIX, { supabaseDefaults: true });
    // The rest of the owner-reported defaults: ALL (so TRUNCATE, REFERENCES and TRIGGER too) on new tables, and the service role on both.
    await db.seed(`alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
                   alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
                   grant all on all tables in schema public to service_role;`); // the service role holds every table of a hosted project; the stub only gives it the schema
  }, 180_000);
  afterAll(async () => { await db.teardown(); });

  it("preflight before installation: NOT INSTALLED, every check OK; the recovery file refuses and changes nothing", async () => {
    expect(await preflight()).toBe("OK: NOT INSTALLED");
    const checks = (await rowsOf("hrb1_r96b_00_preflight_readonly.sql")).filter((r) => r.kind === "check");
    expect(checks.map((r) => `${r.row_no}:${r.result.slice(0, 2)}`)).toEqual(["1:OK", "2:OK", "3:OK", "4:OK", "5:OK", "15:OK"]); // CHANGED (payroll roles): row 15, row 94 is installed in its current form
    const before = await objects();
    await expect(runFile(file("hrb1_r96b_90_forward_recovery.sql"))).rejects.toThrow(/not installed in the form this file knows.*Nothing was changed/);
    expect(await objects()).toBe(before);
  });

  it("a failure forced at the very end of the migration leaves nothing behind: both parts are one transaction", async () => {
    const migration = readFileSync(path.join(REPO, "supabase/migrations", FIX), "utf8");
    const at = migration.lastIndexOf("\ncommit;");
    expect(at).toBeGreaterThan(0);
    expect(migration.slice(at).trim()).toBe("commit;"); // nothing follows the one commit
    const forced = `${migration.slice(0, at)}\ndo $late$ begin raise exception 'forced late failure (rehearsal only)'; end $late$;\ncommit;\n`;
    const before = await catalogue();
    await expect(runFile(forced)).rejects.toThrow(/forced late failure \(rehearsal only\)/);
    const after = await catalogue();
    console.log(`LATE FAILURE: forced an error after the last statement of ${FIX}. Objects in schema public before: ${before.length}; after: ${after.length}; identical: ${JSON.stringify(after) === JSON.stringify(before)}.`);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    // None of the objects of either part exists, and both preflights still say NOT INSTALLED.
    const left = (await db.seed(`select
      (select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relname in ('payroll_run_inclusions', 'payroll_run_exports', 'final_settlement_statements', 'settlement_method_validations')) as tables,
      (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'fss\\_%' or proname like 'final\\_settlement\\_%' or proname like 'settlement\\_method\\_%' or proname like 'payroll\\_run\\_%' and proname <> 'payroll_run_has_approval_step'
         and proname not like 'payroll\\_run\\_has\\_%' and proname not like 'payroll\\_run\\_status%' or proname in ('payroll_refresh_run_inclusions', 'payroll_record_review_decision', 'payroll_reconciliation_export', 'claim_payroll_positions', 'payroll_line_actor_and_own_guard'))) as functions,
      (select md5(regexp_replace(prosrc, '\\s+', ' ', 'g')) from pg_proc where oid = 'public.generate_payroll_export_lines(uuid)'::regprocedure) as generator`)).rows[0];
    console.log(`LATE FAILURE: row 96 tables present: ${left.tables}; row 96 functions present: ${left.functions}; generator fingerprint: ${left.generator} (the one from 20270122000500).`);
    expect(left).toEqual({ tables: 0, functions: 0, generator: "699ef507c9facb3e26614a590b9080d7" });
    expect(await preflight()).toBe("OK: NOT INSTALLED");
    expect(((await db.seed(file("hrb1_r96a_00_preflight_readonly.sql").replace(/;\s*$/, ""))).rows[0] as { result: string }).result).toBe("OK: NOT INSTALLED");
  });

  it("install, then install again: the second run changes nothing, and every verification row is PASS", async () => {
    await db.applyMigration(FIX);
    expect(await preflight()).toBe("OK: INSTALLED");
    const once = await objects();
    await db.applyMigration(FIX);
    expect(await objects()).toBe(once);
    expect(await preflight()).toBe("OK: INSTALLED");
    const checks = await verify();
    expect(checks).toHaveLength(33); // CHANGED (late leave payroll corrections): rows 43 and 44 added; CHANGED (payroll roles): rows 31 to 37 and 39 added; CHANGED (payroll correction): rows 24 to 28 added to the seventeen of round 2; (payroll retry) row 30
    expect(checks.filter((r) => r.result !== "PASS")).toEqual([]);
    // Part A's verification on the same database, under the same defaults.
    const partA = (await db.seed(file("hrb1_r96a_20_verify_readonly.sql").replace(/;\s*$/, ""))).rows as { row: number; result: string; detail: string }[];
    expect(partA).toHaveLength(11);
    expect(partA.filter((r) => r.result !== "PASS")).toEqual([]);
  });

  it("under the hosted defaults every row 96 function and table has exactly the intended access, read from the catalogue and tried for real", async () => {
    const OWNER_ONLY = ["fss_period_start", "fss_viewer", "fss_person", "fss_collect", "fss_fingerprint", "fss_changed_keys", "fss_evaluate", "fss_version_json", "fss_open_step",
      "final_settlement_statements_guard", "settlement_method_validations_guard", "payroll_run_open_review_count", "payroll_run_inclusion_facts", "payroll_run_changed_cases", "payroll_run_review_guard", "payroll_line_actor_and_own_guard",
      "payroll_run_assert_checked", "payroll_run_protected_columns_guard", "payroll_run_period_guard", "approval_payroll_run_checked_guard",
      // (payroll roles)
      "payroll_review_cases_enforced", "payroll_run_version", "payroll_role_holders", "payroll_run_personal_change", "payroll_run_actor_block", "payroll_run_eligible", "payroll_run_alternates_text",
      "payroll_run_roles_guard", "approval_payroll_run_route_guard"];
    const SIGNED_IN = ["final_settlement_view", "final_settlement_save", "final_settlement_finance_check", "final_settlement_approve", "final_settlement_reopen", "settlement_method_validation_record",
      "settlement_method_validation_withdraw", "payroll_record_review_decision", "payroll_reconciliation_export", "claim_payroll_positions", "payroll_run_changes_since_check", "payroll_replace_rejected_run",
      "submit_payroll_run", "payroll_decide_prepare", "payroll_run_state", "payroll_runs_to_decide"]; // (payroll roles) the last four
    const WITH_SERVICE = ["generate_payroll_export_lines", "payroll_refresh_run_inclusions"];
    const all = [...OWNER_ONLY, ...SIGNED_IN, ...WITH_SERVICE];
    const access = (await db.seed(`select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
        has_function_privilege('service_role', p.oid, 'execute') as service, exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as public
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any('{${all.join(",")}}') order by 1`)).rows as { name: string; anon: boolean; authenticated: boolean; service: boolean; public: boolean }[];
    expect(access.map((a) => a.name).sort()).toEqual([...all].sort()); // each exists exactly once
    const expected = (name: string) => OWNER_ONLY.includes(name) ? { anon: false, authenticated: false, service: false, public: false }
      : SIGNED_IN.includes(name) ? { anon: false, authenticated: true, service: false, public: false } : { anon: false, authenticated: true, service: true, public: false };
    for (const a of access) expect(a).toEqual({ name: a.name, ...expected(a.name) });

    const tables = (await db.seed(`select c.relname as t, r.rolname as role, string_agg(x.priv, ',' order by x.priv) as privs
      from pg_class c cross join (select oid, rolname from pg_roles where rolname in ('anon', 'authenticated')) r cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) x(priv)
      where c.relnamespace = 'public'::regnamespace and c.relname in ('payroll_run_inclusions', 'payroll_run_exports', 'final_settlement_statements', 'settlement_method_validations', 'payroll_decision_intents') and has_table_privilege(r.oid, c.oid, x.priv)
      group by 1, 2 order by 1, 2`)).rows;
    expect(tables).toEqual([{ t: "payroll_run_exports", role: "authenticated", privs: "SELECT" }, { t: "payroll_run_inclusions", role: "authenticated", privs: "SELECT" }]);

    // Tried for real. The table privilege itself refuses a signed-in write (not only row security), and nobody but the owner reaches a helper.
    const someone = "96b00000-0000-4000-8000-0000000000aa";
    await db.seed(`insert into auth.users (id, email) values ('${someone}', 'someone.pack@example.test') on conflict do nothing`);
    for (const sql of [`insert into payroll_run_exports (run_id, company_id, version, run_state, line_count, exclusion_count, exported_by) values (gen_random_uuid(), gen_random_uuid(), 1, 'approved', 0, 0, gen_random_uuid())`,
      `update payroll_run_exports set version = 2`, `delete from payroll_run_exports`, `truncate payroll_run_exports`,
      `insert into payroll_run_inclusions (run_id, employee_id, outcome) values (gen_random_uuid(), gen_random_uuid(), 'included')`, `update payroll_run_inclusions set outcome = 'included'`, `delete from payroll_run_inclusions`, `truncate payroll_run_inclusions`,
      `select 1 from final_settlement_statements`, `select 1 from settlement_method_validations`,
      // (payroll roles) the prepared decisions are written only by payroll_decide_prepare and read only by the decision guard
      `select 1 from payroll_decision_intents`, `insert into payroll_decision_intents (approval_id, run_id, user_id, stage, decision, version) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'finance', 'approved', 'x')`,
      `delete from payroll_decision_intents`]) {
      await expect(db.asUser(someone, (q) => q(sql))).rejects.toThrow(/permission denied for table/);
    }
    expect((await db.asUser(someone, (q) => q(`select 1 from payroll_run_inclusions`))).rowCount).toBe(0); // readable; row security gives no row
    const asService = async (sql: string) => {
      const url = new URL(ADMIN_URL); url.pathname = `/${db.dbName}`;
      const client = new Client({ connectionString: url.toString() });
      await client.connect();
      try { await client.query("begin"); await client.query("set local role service_role"); return await client.query(sql); } finally { await client.query("rollback").catch(() => undefined); await client.end(); }
    };
    for (const [role, sql] of [
      ["authenticated", `select * from payroll_run_changed_cases(gen_random_uuid())`], ["authenticated", `select * from payroll_run_inclusion_facts(gen_random_uuid())`],
      ["authenticated", `select payroll_run_open_review_count(gen_random_uuid())`], ["authenticated", `select fss_collect(gen_random_uuid())`],
      ["service", `select * from payroll_run_changed_cases(gen_random_uuid())`], ["service", `select payroll_run_open_review_count(gen_random_uuid())`], ["service", `select fss_collect(gen_random_uuid())`],
      ["service", `select payroll_reconciliation_export(gen_random_uuid())`], ["service", `select final_settlement_view(gen_random_uuid())`], ["service", `select * from claim_payroll_positions(array[gen_random_uuid()])`],
      ["anon", `select generate_payroll_export_lines(gen_random_uuid())`], ["anon", `select payroll_refresh_run_inclusions(gen_random_uuid())`], ["anon", `select * from payroll_run_changes_since_check(gen_random_uuid())`],
      // (payroll roles) the four actions are for the signed-in person; the helpers are for nobody
      ["anon", `select payroll_run_state(gen_random_uuid())`], ["anon", `select * from payroll_runs_to_decide()`], ["anon", `select submit_payroll_run(gen_random_uuid())`],
      ["anon", `select payroll_decide_prepare(gen_random_uuid(), 'finance', 'approved', null, 'x')`], ["service", `select payroll_decide_prepare(gen_random_uuid(), 'finance', 'approved', null, 'x')`],
      ["service", `select payroll_run_state(gen_random_uuid())`], ["service", `select submit_payroll_run(gen_random_uuid())`],
      ["authenticated", `select payroll_run_version(gen_random_uuid())`], ["authenticated", `select * from payroll_run_eligible(gen_random_uuid(), 'finance')`],
      ["authenticated", `select payroll_run_actor_block(gen_random_uuid(), 'finance', gen_random_uuid())`], ["authenticated", `select payroll_review_cases_enforced()`],
      ["service", `select * from payroll_role_holders(gen_random_uuid(), array['finance']::app_role[])`],
    ] as const) {
      const call = role === "service" ? asService(sql) : db.asUser(role === "anon" ? null : someone, (q) => q(sql));
      await expect(call, `${role}: ${sql}`).rejects.toThrow(/permission denied for function/);
    }
    // The documented exception: the service role reaches the generator and the re-check (an unknown run: nothing to do, nothing written).
    expect((await asService(`select count(*)::int as n from generate_payroll_export_lines(gen_random_uuid())`)).rows[0].n).toBe(0);
    expect((await asService(`select payroll_refresh_run_inclusions(gen_random_uuid()) as ok`)).rows[0].ok).toBe(false);
  });

  it("a privilege left open is reported by name as FAIL, and installing again closes it", async () => {
    await db.seed(`grant insert, truncate on public.payroll_run_exports to authenticated; grant select on public.payroll_run_inclusions to anon;
                   grant execute on function public.payroll_run_changed_cases(uuid) to service_role; grant execute on function public.payroll_run_inclusion_facts(uuid) to authenticated;
                   grant execute on function public.payroll_reconciliation_export(uuid) to anon; grant execute on function public.payroll_refresh_run_inclusions(uuid) to public;`);
    const failed = (await verify()).filter((r) => r.result !== "PASS");
    expect(failed.map((r) => [r.row_no, r.result])).toEqual([
      [3, "FAIL: anon SELECT on payroll_run_inclusions; authenticated INSERT on payroll_run_exports; authenticated TRUNCATE on payroll_run_exports"],
      [5, "FAIL: payroll_run_changed_cases [service_role], payroll_run_inclusion_facts [authenticated]"],
      [6, "FAIL: payroll_reconciliation_export [anon]"],
      [7, "FAIL: payroll_refresh_run_inclusions [anon] [PUBLIC]"],
    ]);
    await db.applyMigration(FIX);
    expect((await verify()).filter((r) => r.result !== "PASS")).toEqual([]);
  });

  it("failure cases are reported: a disabled guard fails verification row 8; an edited generator makes preflight say STOP and recovery refuse", async () => {
    await db.seed("alter table payroll_export_runs disable trigger payroll_runs_review_guard");
    expect((await verify()).filter((r) => r.result !== "PASS").map((r) => r.row_no)).toEqual([8]);
    await db.seed("alter table payroll_export_runs enable trigger payroll_runs_review_guard");
    expect((await verify()).filter((r) => r.result !== "PASS")).toEqual([]);

    const body = (await db.seed("select pg_get_functiondef('public.generate_payroll_export_lines(uuid)'::regprocedure) as def")).rows[0].def as string;
    await db.seed(body.replace(/begin/i, "begin\n  -- fictional later edit"));
    expect(await preflight()).toMatch(/^STOP: unrecognised/);
    expect((await verify()).filter((r) => r.result !== "PASS").map((r) => r.row_no)).toEqual([9]);
    const before = await objects();
    await expect(runFile(file("hrb1_r96b_90_forward_recovery.sql"))).rejects.toThrow(/Nothing was changed/);
    expect(await objects()).toBe(before);
    await db.applyMigration(FIX); // forward: the migration puts its own generator back
    expect(await preflight()).toBe("OK: INSTALLED");
  });

  it("forward recovery keeps every row, removes the two guards, the review decision and the export, is repeatable, and re-installing restores everything", async () => {
    // Fictional data made while installed: a draft run with one open review case (a mid-month joiner).
    await db.seed(`
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Pack Co', 'AE', 'AED');
      insert into auth.users (id, email) values ('${FIN_USER}', 'fin.pack@example.test'), ('${HR_USER}', 'hr.pack@example.test'), ('${CEO_USER}', 'ceo.pack@example.test');
      update profiles set is_active = true, account_status = 'active' where id in ('${FIN_USER}', '${HR_USER}', '${CEO_USER}');
      with w as (insert into approval_workflows (company_id, entity_type, name) values ('${CO}', 'payroll_export_run', 'Fictional payroll route') returning id)
      insert into approval_workflow_steps (workflow_id, step_order, approver_type) select w.id, x.n, x.t from w cross join (values (1, 'role:finance'), (2, 'role:ceo')) x(n, t);
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${FIN_EMP}', 'PK-1', '${CO}', 'AE', 'Fictional', 'Packfin', '2020-01-01'), ('${HR_EMP}', 'PK-3', '${CO}', 'AE', 'Fictional', 'Packhr', '2020-01-01'), ('${JOINER}', 'PK-2', '${CO}', 'AE', 'Fictional', 'Packjoiner', '2031-03-10');
      update employees set user_id = '${FIN_USER}' where id = '${FIN_EMP}';
      update employees set user_id = '${HR_USER}' where id = '${HR_EMP}';
      insert into user_roles (user_id, role, company_id) values ('${FIN_USER}', 'finance', '${CO}'), ('${HR_USER}', 'hr_admin', '${CO}'), ('${CEO_USER}', 'ceo', '${CO}');
      insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by) values ('${JOINER}', '2031-03-10', 4000, '{}', 'AED', true, '${FIN_USER}');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ('${RUN}', '${CO}', 3, 2031, '${HR_USER}');`);
    // CHANGED (payroll roles): HR prepares and submits; the open case goes to Finance with the run and stops Finance's forward.
    await db.asUserCommit(HR_USER, async (q) => { await q("select generate_payroll_export_lines($1)", [RUN]); await q("select submit_payroll_run($1)", [RUN]); });
    const forward = () => db.asUser(FIN_USER, async (q) =>
      (await q("select payroll_decide_prepare($1, 'finance', 'approved', null, payroll_run_state($1)->>'version') as r", [RUN])).rows[0].r as { stage: string; replayed: boolean });
    const stored = async () => JSON.stringify((await db.seed(`select employee_id, outcome, reason_codes, decision from payroll_run_inclusions where run_id = '${RUN}' order by employee_id`)).rows);
    const before = await stored();
    expect(before).toContain("joined_during_period");
    await expect(forward()).rejects.toThrow(/need a Finance decision/);

    await runFile(file("hrb1_r96b_90_forward_recovery.sql"));
    expect(await preflight()).toBe("OK: WITHDRAWN");
    expect(await stored()).toBe(before);
    const checks = await verify();
    expect(checks.filter((r) => r.result !== "PASS").map((r) => `${r.row_no}:${r.result}`)).toEqual(["6:WITHDRAWN (forward recovery was run: the review decision and the reconciliation export are closed to signed-in people)", "8:WITHDRAWN (forward recovery was run)",
      // CHANGED (payroll correction): the three correction rows that forward recovery withdraws say so too.
      "25:WITHDRAWN (forward recovery was run: a run found submitted with no approval step is routed without the completed-check question)",
      "26:WITHDRAWN (forward recovery was run: no replacement run can be prepared; a rejected run blocks its period again)",
      "28:WITHDRAWN (forward recovery was run)"]);
    await expect(db.asUser(HR_USER, (q) => q("select payroll_replace_rejected_run($1)", [RUN]))).rejects.toThrow(/permission denied/);
    // (payroll roles) the roles stay in force after recovery; with the review guard gone the Finance forward no longer asks for decisions nobody can record
    expect(await forward()).toMatchObject({ stage: "finance", decision: "approved", replayed: false });
    await expect(db.asUser(HR_USER, (q) => q("select payroll_decide_prepare($1, 'finance', 'approved', null, 'x')", [RUN]))).rejects.toThrow(/not found, or it is not yours to decide/);
    await expect(db.asUser(FIN_USER, (q) => q("select payroll_reconciliation_export($1)", [RUN]))).rejects.toThrow(/permission denied/);
    await expect(db.asUser(FIN_USER, (q) => q("select payroll_record_review_decision($1, $2, 'no_salary_line', null, 'Fictional reason')", [RUN, JOINER]))).rejects.toThrow(/permission denied/);
    await db.asUser(FIN_USER, (q) => q("select * from claim_payroll_positions($1::uuid[])", [[RUN]])); // the read-only position stays available
    // The stated limitation: the generator still gives a review case no automatic line.
    expect((await db.seed(`select count(*)::int n from payroll_export_lines where run_id = '${RUN}' and employee_id = '${JOINER}'`)).rows[0].n).toBe(0);

    const withdrawn = await objects();
    await runFile(file("hrb1_r96b_90_forward_recovery.sql")); // repeat: same result
    expect(await objects()).toBe(withdrawn);

    await db.applyMigration(FIX);
    expect(await preflight()).toBe("OK: INSTALLED");
    expect((await verify()).filter((r) => r.result !== "PASS")).toEqual([]);
    expect(await stored()).toBe(before);
    await expect(forward()).rejects.toThrow(/need a Finance decision/);
  });
});
