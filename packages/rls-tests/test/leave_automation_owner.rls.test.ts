import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { stageSecondReview } from "../src/leaveReviewFixtures";
import { computeConfirmationBasis } from "../../domain/src/leaveBalanceConfirmation";

// Rows 80 and 81 (20270124000100 / 20270124000200) against real PostgreSQL. FICTIONAL data only. The story, in order:
// eight pending accounts in two companies and three countries -> the owner cannot enable early -> HR completes the eight and nothing switches on -> the owner reviews, enables and pauses each job independently
// -> stale and replayed requests -> a pause racing a posting batch (two real connections) -> a ninth hire after activation (held per kind, 0/0, imported, late confirmation without a missed or a double credit)
// -> Recovery expiry once -> people outside the reviewed population -> direct calls by everyone else are denied -> unrelated tables are untouched.
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id() };
const U = { owner: id(), hrA: id(), hrB: id(), mgr: id(), emp: id(), sysUnbound: id(), sysCompany: id(), sysRevoked: id(), sysDeactivated: id(), sysInactiveFlag: id(), hrDeactivated: id() };
const POL = { AE: id(), SA: id(), PL: id() };
const SYSTEM = "00000000-0000-0000-0000-000000000000";
const DENIED = /Only the system owner may do this/;

describe("leave automation: owner binding, readiness, switch protocol and the future-hire hold", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  const admin = async (text: string) => (await db.seed(text)).rows as Row[];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const addDays = (iso: string, d: number) => new Date(Date.parse(iso + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10);
  const localToday = async (emp: string) => (await admin(`select (now() at time zone country_timezone(country_code))::date::text as d from employees where id = '${emp}'`))[0]!.d as string;
  const hrFor = (company: string) => (company === CO.a ? U.hrA : U.hrB);

  async function employee(o: { company?: string; country?: string; hire?: string; status?: string; annual?: number; opening?: boolean; comp?: number; fte?: boolean } = {}) {
    n += 1;
    const user = id();
    const emp = id();
    await admin(`insert into auth.users (id, email) values ('${user}', 'own${n}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status) values ('${emp}', '${user}', 'OWN${n}', '${o.company ?? CO.a}', '${o.country ?? "AE"}', 'Fictional', 'Person${n}', '${o.hire ?? "2024-01-01"}', '${o.status ?? "active"}')`);
    if (o.annual !== undefined)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${emp}', 'annual', '${o.hire ?? "2024-01-01"}', '${o.opening ? "adjustment" : "accrual"}', ${o.annual}, '${o.opening ? "opening_balance" : "policy_run"}', '${SYSTEM}')`);
    if (o.comp !== undefined)
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${emp}', '2024-01-01', 'earned', ${o.comp}, 'holiday_worked', null, '${SYSTEM}')`);
    if (o.fte) await admin(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, is_current, fte_fraction, created_by) values ('${emp}', 'permanent', '${o.hire ?? "2024-01-01"}', ${n + 100}, true, 1, '${U.hrA}')`);
    return emp;
  }
  const facts = (uid: string, emp: string) => db.asUser(uid, async (q) => (await q("select hr_leave_balance_facts($1, null) as v", [emp])).rows[0].v as Row);
  /** HR confirms the Annual figure as an imported balance (the entitlement basis is the real calculator's, issued the way the web server issues it). */
  async function confirmAnnual(emp: string, figure = 12, mode: "imported_balance" | "fresh_start" = "imported_balance", reason: string | null = null) {
    const company = (await admin(`select company_id as c from employees where id = '${emp}'`))[0]!.c as string;
    const uid = hrFor(company);
    const f = await facts(uid, emp);
    const e = (await admin(`select hire_date::text as h, country_code as c from employees where id = '${emp}'`))[0]!;
    const cs = await admin(`select start_date::text as s, fte_fraction::float8 as f from employment_contracts where employee_id = '${emp}'`);
    const through = mode === "fresh_start" ? e.h : f.confirmed_through;
    const calc = computeConfirmationBasis({ countryCode: e.c, hireDate: e.h, confirmedThrough: through, mode, fteFractionHistory: cs.map((c) => ({ effectiveFrom: c.s, fteFraction: c.f })) });
    const cov = calc.ok ? calc.entitlementCovered : null;
    const grant = calc.ok ? calc.grantDue : 0;
    const miss = calc.ok ? null : String(calc.reason).replace(/'/g, "''");
    const basis = (await admin(`select lbc_issue_entitlement_basis('${uid}', '${emp}', '${through}', '${mode}', ${cov === null ? "null" : cov}, ${grant}, '{}'::jsonb, ${miss ? `'${miss}'` : "null"}) as v`))[0]!.v as Row;
    const ft = mode === "fresh_start" ? (await facts(uid, emp)) : f;
    await stageSecondReview(db, emp, through, { figure, mode }, null); // HR Batch 1: a changed figure needs a second reviewer (fixture stands in for the preparer)
    return db.asUserCommit(uid, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $6, $4, $5) as v",
      [emp, through, JSON.stringify({ figure, mode, basis_id: basis.basis_id }), ft.evidence_token, id(), reason])).rows[0].v as Row);
  }
  /** HR confirms the Recovery balance as the shared spendable figure (posts nothing; records the baseline). */
  async function confirmRecovery(emp: string) {
    const company = (await admin(`select company_id as c from employees where id = '${emp}'`))[0]!.c as string;
    const uid = hrFor(company);
    const f = await facts(uid, emp);
    const sp = Number((await admin(`select comp_day_spendable('${emp}') as v`))[0]!.v);
    return db.asUserCommit(uid, async (q) => (await q("select hr_confirm_leave_balances($1, $2, null, $3::jsonb, null, $4, $5) as v", [emp, f.confirmed_through, JSON.stringify({ figure: sp }), f.evidence_token, id()])).rows[0].v as Row);
  }
  const confirmBoth = async (emp: string) => ({ annual: (await confirmAnnual(emp)).annual, recovery: await confirmRecovery(emp) });

  // ---- the owner's side (the USER client: auth.uid() is the real actor) -------------------------------------------------------------------------------------------------------------------
  const readiness = (uid: string = U.owner) => db.asUser(uid, async (q) => (await q("select leave_automation_readiness() as v")).rows[0].v as Row);
  const ownerState = (uid: string = U.owner) => db.asUser(uid, async (q) => (await q("select owner_leave_automation_state() as v")).rows[0].v as Row);
  const setJob = (job: string, enable: boolean, o: { version?: number | null; fp?: string | null; hash?: string | null; request?: string; uid?: string } = {}) =>
    db.asUserCommit(o.uid ?? U.owner, async (q) => (await q("select owner_leave_automation_set($1, $2, $3, $4, $5, $6) as v", [job, enable, o.version === undefined ? 0 : o.version, o.fp === undefined ? "x" : o.fp, o.hash === undefined ? "hash" : o.hash, o.request ?? id()])).rows[0].v as Row);
  // The server records the review it showed the owner (service role only); enabling needs exactly that row (row 81, PR #133 corrections). A typed review reference no longer enables anything.
  async function asService<T = Row[]>(sql: string, params: unknown[] = []): Promise<T> {
    const url = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres");
    url.pathname = `/${db.dbName}`;
    const c = new Client({ connectionString: url.toString() });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("set local role service_role");
      const r = await c.query(sql, params);
      await c.query("commit");
      return r.rows as unknown as T;
    } catch (e) {
      await c.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      await c.end();
    }
  }
  const recordReview = async (job: string, hash: string, o: { actor?: string } = {}) => {
    const r = await readiness();
    return ((await asService("select leave_automation_record_review($1, $2, $3, $4, $5) as v", [o.actor ?? U.owner, job, r.jobs[job].state_version, r.fingerprint, hash]))[0] as Row).v as Row;
  };
  /** the final decision the app takes at the moment of the click, after recomputing the effect (service role only) */
  const authorise = async (job: string, hash: string, o: { actor?: string } = {}) => {
    const r = await readiness();
    return ((await asService("select leave_automation_authorise_review($1, $2, $3, $4, $5) as v", [o.actor ?? U.owner, job, r.jobs[job].state_version, r.fingerprint, hash]))[0] as Row).v as Row;
  };
  /** record a genuine review, then enable with the CURRENT version and fingerprint, exactly what the app does after a fresh review */
  async function enableFresh(job: string, request = id()) {
    expect((await recordReview(job, "reviewed-effect")).status).toBe("recorded");
    expect((await authorise(job, "reviewed-effect")).status).toBe("authorised");
    const r = await readiness();
    return setJob(job, true, { version: r.jobs[job].state_version, fp: r.fingerprint, hash: "reviewed-effect", request });
  }
  const sw = async (job: string) => (await admin(`select enabled, state_version from automation_job_settings where job_key = '${job}'`))[0]!;
  const changes = () => admin(`select job_key, action, actor_user_id, actor_label, request_id, resulting_state from automation_job_changes order by at, id`);

  // ---- the service side (posting batches) -----------------------------------------------------------------------------------------------------------------------------------------------
  async function evidenceFor(emp: string) {
    const r = (await admin(`select hire_date::text as h, country_code as c, lbc_fte_signature(id) as sig, lbc_active_leave_policy_id(country_code, (now() at time zone country_timezone(country_code))::date) as pol from employees where id = '${emp}'`))[0]!;
    return { expected_hire_date: r.h, expected_country: r.c, expected_fte_signature: r.sig, expected_policy_version_id: r.pol };
  }
  const net = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`))[0]!.v);
  const covered = async (emp: string) => Number((await admin(`select entitlement_covered::float8 as v from leave_balance_confirmations where employee_id='${emp}' and leave_kind='annual' and status='current'`))[0]!.v);
  async function accrualRow(emp: string, amount: number, key: string, o: Row = {}) {
    const conf = (await admin(`select id, entitlement_covered::float8 as cov from leave_balance_confirmations where employee_id='${emp}' and leave_kind='annual' and status='current'`))[0];
    const grants = Number((await admin(`select lbc_annual_grants_after('${emp}', boundary_at) as v from leave_balance_confirmations where id = '${conf?.id ?? id()}'`))[0]?.v ?? 0);
    return { employee_id: emp, leave_type_code: "annual", amount_days: amount, txn_date: await localToday(emp), idempotency_key: key, max_balance_days: null, expected_confirmation_id: conf?.id ?? null,
      expected_grants: grants, entitlement_to_date: (conf?.cov ?? 0) + grants + amount, expected_ledger_count: Number((await admin(`select count(*)::int as c from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`))[0]!.c), ...(await evidenceFor(emp)), ...o };
  }
  const accrue = async (rows: Row[], run = id()) => (await admin(`select leave_accrual_post_batch('${run}', '${JSON.stringify(rows)}'::jsonb) as v`))[0]!.v as Row;
  async function expiryRow(emp: string, credit: string, days: number, key: string, o: Row = {}) {
    const c = (await admin(`select country_code as c from employees where id = '${emp}'`))[0]!.c;
    return { employee_id: emp, credit_id: credit, days, txn_date: await localToday(emp), idempotency_key: key, expected_country: c, ...o };
  }
  const expire = async (rows: Row[], run = id()) => (await admin(`select comp_expiry_post_batch('${run}', '${JSON.stringify(rows)}'::jsonb) as v`))[0]!.v as Row;
  const lapsedCredit = async (emp: string, days: number) =>
    (await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${emp}', '${addDays(new Date().toISOString().slice(0, 10), -200)}', 'earned', ${days}, 'holiday_worked', '${addDays(new Date().toISOString().slice(0, 10), -2)}', '${SYSTEM}') returning id`))[0]!.id as string;
  const unrelatedFingerprint = async () =>
    (await admin(`select md5(coalesce(string_agg(x, '|' order by x), '')) as v from (
      select 'R:' || id || status || total_days as x from leave_requests
      union all select 'A:' || id || ':' || decision::text from approvals
      union all select 'P:' || id::text || ':' || status::text from payroll_export_runs
      union all select 'E:' || id::text || ':' || start_date::text || ':' || fte_fraction::text from employment_contracts) t`))[0]!.v as string;

  const EIGHT: string[] = [];
  let unrelatedBefore = "";

  beforeAll(async () => {
    await db.setup();
    const users = ["owner", "hrA", "hrB", "mgr", "emp", "sysUnbound", "sysCompany", "sysRevoked", "sysDeactivated", "sysInactiveFlag", "hrDeactivated"] as const;
    await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${users.map((u) => `('${U[u]}', '${u}@example.invalid')`).join(", ")};
      update profiles set account_status = 'active', is_active = true where id in (${users.map((u) => `'${U[u]}'`).join(", ")});
      insert into user_roles (user_id, role, company_id) values ('${U.hrA}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.hrDeactivated}', 'hr_admin', '${CO.a}'), ('${U.mgr}', 'line_manager', '${CO.a}'), ('${U.emp}', 'employee', '${CO.a}');
      insert into user_roles (user_id, role) values ('${U.owner}', 'sys_admin'), ('${U.sysUnbound}', 'sys_admin'), ('${U.sysDeactivated}', 'sys_admin'), ('${U.sysInactiveFlag}', 'sys_admin');
      insert into user_roles (user_id, role, company_id) values ('${U.sysCompany}', 'sys_admin', '${CO.a}');
      insert into user_roles (user_id, role, revoked_at) values ('${U.sysRevoked}', 'sys_admin', now());
      insert into leave_automation_operators (user_id) values ('${U.owner}'), ('${U.sysCompany}'), ('${U.sysRevoked}'), ('${U.sysDeactivated}'), ('${U.sysInactiveFlag}');
      update profiles set account_status = 'deactivated', is_active = false where id = '${U.sysDeactivated}';
      update profiles set is_active = false where id = '${U.sysInactiveFlag}';
      ${(["AE", "SA", "PL"] as const).map((c) => `insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at) values ('${POL[c]}', '${c}', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hrA}', '${U.hrA}', now());
        insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POL[c]}', 'annual', 'Annual Leave', 'monthly_accrual');`).join("\n")}`);
    // the eight pending: company A (three AE, one SA), company B (two AE, one PL with a contract, one SA)
    EIGHT.push(await employee({ company: CO.a }), await employee({ company: CO.a }), await employee({ company: CO.a }), await employee({ company: CO.a, country: "SA" }));
    EIGHT.push(await employee({ company: CO.b }), await employee({ company: CO.b }), await employee({ company: CO.b, country: "PL", fte: true }), await employee({ company: CO.b, country: "SA" }));
    // explained exclusions: a future hire (own calendar) and a person who is not active
    await employee({ company: CO.a, hire: "2099-01-01" });
    await employee({ company: CO.b, status: "terminated" });
    unrelatedBefore = await unrelatedFingerprint();
  }, 180_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("the owner binding starts EMPTY on a fresh install, is not readable by any API role, and the only owner is the explicitly provisioned global System Administrator", async () => {
    expect((await admin(`select count(*)::int as c from automation_job_changes`))[0]!.c).toBe(0);
    const who = async (u: string) => db.asUser(u, async (q) => (await q("select leave_automation_is_operator() as v")).rows[0].v as boolean);
    expect(await who(U.owner)).toBe(true);
    // not provisioned (global sys_admin but never bound), HR, manager, employee: no
    for (const u of [U.sysUnbound, U.hrA, U.hrB, U.mgr, U.emp]) expect(await who(u)).toBe(false);
    // provisioned, but company-scoped System Administrator / revoked role / deactivated / inactive flag: no (every condition is checked under the call)
    for (const u of [U.sysCompany, U.sysRevoked, U.sysDeactivated, U.sysInactiveFlag]) expect(await who(u)).toBe(false);
    await expect(db.asUser(null, async (q) => q("select leave_automation_is_operator()"))).rejects.toThrow(/permission denied/i);
  });

  it("every protected function denies everyone but the owner (anon, HR, manager, unbound or company-scoped administrators, deactivated owner) with the same plain message; a client-provided actor does not exist", async () => {
    const calls: [string, unknown[]][] = [["select leave_automation_readiness()", []], ["select owner_leave_automation_state()", []], ["select owner_leave_automation_set('leave_accrual', false, 0, 'x', 'h', $1)", [id()]]];
    for (const u of [U.hrA, U.hrB, U.mgr, U.emp, U.sysUnbound, U.sysCompany, U.sysRevoked, U.sysDeactivated, U.sysInactiveFlag, U.hrDeactivated]) {
      for (const [sql, args] of calls) await expect(db.asUser(u, async (q) => q(sql, args))).rejects.toThrow(DENIED);
    }
    for (const [sql, args] of calls) await expect(db.asUser(null, async (q) => q(sql, args))).rejects.toThrow(/permission denied/i);
    // the internal helpers are not callable by any API role
    for (const fn of ["lbc_assert_owner()", "lbc_owner_actor()", "lbc_readiness_compute()", "lbc_leave_review_rows()"])
      await expect(db.asUser(U.owner, async (q) => q(`select ${fn}`))).rejects.toThrow(/permission denied/i);
    // the signature has no actor argument: whatever a client sends as a sixth/seventh value cannot name another actor
    await expect(db.asUser(U.hrA, async (q) => q("select owner_leave_automation_set('leave_accrual', true, 0, 'x', 'h', $1, $2)", [id(), U.owner]))).rejects.toThrow(/does not exist/);
    expect((await changes()).length).toBe(0);
    // an inactive SESSION (deactivated account) cannot act even with the binding and the role
    await expect(db.asUser(U.sysDeactivated, async (q) => q("select owner_leave_automation_state()"))).rejects.toThrow(DENIED);
  });

  it("service-only posting rights are unchanged: no API role can execute the batches; the service role can; readiness is open to the service role and the database owner only besides the owner", async () => {
    for (const fn of ["leave_accrual_post_batch(uuid, jsonb)", "comp_expiry_post_batch(uuid, jsonb)", "automation_job_enabled(text)", "automation_record_run(text, text, text, jsonb)"]) {
      for (const role of ["anon", "authenticated"]) expect((await admin(`select has_function_privilege('${role}', 'public.${fn}', 'execute') as p`))[0]!.p).toBe(false);
      expect((await admin(`select has_function_privilege('service_role', 'public.${fn}', 'execute') as p`))[0]!.p).toBe(true);
    }
    expect((await admin(`select has_function_privilege('anon', 'public.leave_automation_readiness()', 'execute') as p`))[0]!.p).toBe(false);
    expect((await admin(`select has_function_privilege('service_role', 'public.leave_automation_readiness()', 'execute') as p`))[0]!.p).toBe(true);
    const asService = (await db.seed(`begin; set local role service_role; select leave_automation_readiness() as v; commit;`)) as unknown as { rows?: Row[] }[];
    const last = (Array.isArray(asService) ? asService : [asService]).find((r) => r.rows && r.rows.length && r.rows[0]!.v);
    expect(last!.rows![0]!.v.eligible).toBe(8);
    // the service role cannot change a switch through the owner function (no uid, not the owner)
    await expect(db.seed(`begin; set local role service_role; select owner_leave_automation_set('leave_accrual', false, 0, 'x', 'h', '${id()}'); commit;`)).rejects.toThrow(/permission denied|Only the system owner/);
    await db.seed("rollback").catch(() => undefined);
  });

  it("eight pending accounts: the readiness is dynamic, aggregate and explains its exclusions; the owner cannot enable early", async () => {
    const r = await readiness();
    expect(r).toMatchObject({ eligible: 8, confirmed_both: 0, left: 8, pending_annual: 8, pending_recovery: 8, needs_review: 0, companies: 2, anomalies: 0, first_activation: true, intentionally_undated_days_excluded: 0 });
    expect(r.excluded).toEqual([{ reason: "future_hire", count: 1 }, { reason: "not_active", count: 1 }]);
    expect(r.posting_outside_reviewed).toMatchObject({ annual: 0, recovery: 0 });
    for (const job of ["leave_accrual", "comp_day_expiry"]) {
      expect(r.jobs[job]).toMatchObject({ enabled: false, ready: false, state_version: 0 });
      expect(r.jobs[job].reasons).toContain("0 of 8 people have both balances confirmed; 8 left.");
    }
    expect(JSON.stringify(r)).not.toMatch(/Fictional|@example|own\d/); // no names, no addresses, no ids
    // the owner tries each job with fresh values: nothing turns on, nothing is logged
    for (const job of ["leave_accrual", "comp_day_expiry"]) {
      const res = await setJob(job, true, { version: 0, fp: r.fingerprint, hash: "x" });
      expect(res).toMatchObject({ status: "not_ready", enabled: false });
      expect(res.reasons.length).toBeGreaterThan(0);
      expect((await sw(job)).enabled).toBe(false);
    }
    // a stale fingerprint or version is a request to review again, with fresh values and nothing changed
    expect(await setJob("leave_accrual", true, { version: 0, fp: "stale" })).toMatchObject({ status: "review_again", readiness: { eligible: 8 } });
    expect(await setJob("leave_accrual", true, { version: 5, fp: r.fingerprint })).toMatchObject({ status: "review_again" });
    expect((await changes()).length).toBe(0);
    expect((await admin(`select count(*)::int as c from automation_job_runs`))[0]!.c).toBe(0);
  });

  it("the state the owner sees is truthful: both off, never run, no invented times", async () => {
    const s = await ownerState();
    expect(s.operator).toBe(true);
    expect(s.jobs.map((j: Row) => [j.job, j.enabled, j.state, j.last_run, j.last_change])).toEqual([["comp_day_expiry", false, "disabled", null, null], ["leave_accrual", false, "disabled", null, null]]);
  });

  it("HR completes the eight one by one: readiness counts them, and completing the LAST one switches nothing on", async () => {
    for (let i = 0; i < 7; i++) await confirmBoth(EIGHT[i]!);
    const mid = await readiness();
    expect(mid).toMatchObject({ eligible: 8, confirmed_both: 7, left: 1, pending_annual: 1, pending_recovery: 1 });
    expect(mid.jobs.leave_accrual.ready).toBe(false);
    expect(mid.jobs.leave_accrual.reasons).toContain("7 of 8 people have both balances confirmed; 1 left.");
    // one Recovery-only completion is not enough: both kinds are needed per person
    await confirmAnnual(EIGHT[7]!);
    expect(await readiness()).toMatchObject({ confirmed_both: 7, pending_annual: 0, pending_recovery: 1 });
    await confirmRecovery(EIGHT[7]!);
    const done = await readiness();
    expect(done).toMatchObject({ eligible: 8, confirmed_both: 8, left: 0, pending_annual: 0, pending_recovery: 0, needs_review: 0, anomalies: 0, first_activation: true });
    expect(done.jobs.leave_accrual).toMatchObject({ ready: true, reasons: [], enabled: false });
    expect(done.jobs.comp_day_expiry).toMatchObject({ ready: true, reasons: [], enabled: false });
    for (const job of ["leave_accrual", "comp_day_expiry"]) expect(await sw(job)).toMatchObject({ enabled: false, state_version: 0 });
    expect((await changes()).length).toBe(0);
    expect((await admin(`select count(*)::int as c from automation_job_runs`))[0]!.c).toBe(0);
  });

  it("the Polish person confirmed without contract history needs review, which blocks until resolved (policy difference); UAE and Saudi confirm normally", async () => {
    const pl = await employee({ company: CO.b, country: "PL" }); // no contract: the calculator, and the database, cannot decide the entitlement
    await confirmAnnual(pl);
    await confirmRecovery(pl);
    expect((await admin(`select outcome from leave_balance_confirmations where employee_id = '${pl}' and leave_kind = 'annual' and status = 'current'`))[0]!.outcome).toBe("needs_review");
    const r = await readiness();
    expect(r).toMatchObject({ eligible: 9, needs_review: 1, anomalies: 1, first_activation: true });
    expect(r.jobs.leave_accrual.ready).toBe(false);
    expect(r.jobs.leave_accrual.reasons).toContain("1 item needs HR review first.");
    expect((await setJob("leave_accrual", true, { version: 0, fp: r.fingerprint })).status).toBe("not_ready");
    // HR sorts it out outside this test's concern (here: the person is no longer active), the review clears
    await admin(`update employees set employment_status = 'terminated' where id = '${pl}'`);
    expect(await readiness()).toMatchObject({ eligible: 8, needs_review: 0, anomalies: 0 });
    // Saudi and UAE people in the eight are confirmed with exact figures
    const sa = (await admin(`select count(*)::int as c from leave_balance_confirmations c join employees e on e.id = c.employee_id where e.country_code = 'SA' and c.status = 'current' and c.outcome = 'confirmed'`))[0]!.c;
    expect(sa).toBe(4); // two Saudi people, both kinds
  });

  it("the owner enables Annual accrual: review values are checked at the moment of enabling; a double click and a replay do not repeat; the other job is untouched", async () => {
    const r = await readiness();
    const req = id();
    expect((await recordReview("leave_accrual", "effect-1")).status).toBe("recorded");
    expect((await authorise("leave_accrual", "effect-1")).status).toBe("authorised");
    const first = await setJob("leave_accrual", true, { version: r.jobs.leave_accrual.state_version, fp: r.fingerprint, hash: "effect-1", request: req });
    expect(first).toMatchObject({ status: "enabled", job: "leave_accrual", enabled: true, state_version: 1, request_id: req });
    // the double click: same request id, original result, no second change
    expect(await setJob("leave_accrual", true, { version: 0, fp: r.fingerprint, hash: "effect-1", request: req })).toMatchObject({ status: "enabled", state_version: 1, replayed: true });
    expect(await sw("leave_accrual")).toMatchObject({ enabled: true, state_version: 1 });
    expect(await sw("comp_day_expiry")).toMatchObject({ enabled: false, state_version: 0 });
    const log = await changes();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ job_key: "leave_accrual", action: "enable", actor_user_id: U.owner, actor_label: "owner@example.invalid", request_id: req });
    // the same request id for a different job or direction is refused, not replayed
    await expect(setJob("comp_day_expiry", true, { request: req })).rejects.toThrow(/already used for a different change/);
    await expect(setJob("leave_accrual", false, { request: req })).rejects.toThrow(/already used for a different change/);
    // a second enable with a NEW id while on: already_on, nothing changes
    expect(await enableFresh("leave_accrual")).toMatchObject({ status: "already_on", state_version: 1 });
    // an enable without a (recorded) review reference changes nothing: a blank one, or any typed string, is simply no review
    const r2 = await readiness();
    expect(await setJob("comp_day_expiry", true, { version: 0, fp: r2.fingerprint, hash: "  " })).toMatchObject({ status: "review_again" });
    expect(await setJob("comp_day_expiry", true, { version: 0, fp: r2.fingerprint, hash: "typed-by-hand" })).toMatchObject({ status: "review_again" });
    expect((await sw("comp_day_expiry")).enabled).toBe(false);
    // the owner's state: enabled, waiting for its first run, and who/when
    const s = await ownerState();
    const acc = s.jobs.find((j: Row) => j.job === "leave_accrual");
    expect(acc).toMatchObject({ enabled: true, state: "enabled_awaiting_first_run", state_version: 1, last_run: null, last_change: { action: "enable", actor_label: "owner@example.invalid" } });
    expect(s.jobs.find((j: Row) => j.job === "comp_day_expiry")).toMatchObject({ enabled: false, state: "disabled" });
    // the job is no longer a "first activation" for the readiness
    expect((await readiness()).first_activation).toBe(false);
  });

  it("last-run truth: success, partial and failed are shown as such; a run before the switch-on does not count; counts carry no per-company breakdown", async () => {
    await admin(`select automation_record_run('leave_accrual', 'success', null, '{"posted": 3, "by_company": {"${CO.a}": {"posted": 3}}}'::jsonb)`);
    const j = async () => (await ownerState()).jobs.find((x: Row) => x.job === "leave_accrual") as Row;
    expect(await j()).toMatchObject({ state: "last_ok", last_run: { status: "success", counts: { posted: 3 } } });
    expect(JSON.stringify((await j()).last_run)).not.toContain(CO.a);
    await admin(`select pg_sleep(0.01); select automation_record_run('leave_accrual', 'partial', 'Two held', '{"posted": 1}'::jsonb)`);
    expect(await j()).toMatchObject({ state: "last_partial", last_run: { reason_code: "Two held" } });
    await admin(`select pg_sleep(0.01); select automation_record_run('leave_accrual', 'failed', 'Could not read', '{}'::jsonb)`);
    expect(await j()).toMatchObject({ state: "last_failed" });
    // a recorded run of the OTHER job never changes this one
    expect((await ownerState()).jobs.find((x: Row) => x.job === "comp_day_expiry")).toMatchObject({ state: "disabled", last_run: null });
  });

  it("Annual accrual pause: always allowed, even when the readiness and previews cannot be computed; a replay of the OLD enable afterwards returns the original result and applies nothing", async () => {
    const enableReq = (await changes())[0]!.request_id as string;
    await admin(`alter function public.lbc_leave_review_rows() rename to lbc_leave_review_rows_hidden`); // the review is broken on purpose
    try {
      await expect(readiness()).rejects.toThrow();
      const pause = await setJob("leave_accrual", false, { version: null, fp: null, hash: null });
      expect(pause).toMatchObject({ status: "paused", enabled: false, state_version: 2 });
      // pausing again is idempotent (a new request id): already_off, no new version
      expect(await setJob("leave_accrual", false, { version: null, fp: null, hash: null })).toMatchObject({ status: "already_off", state_version: 2 });
      // the lost-response retry of the very first enable: the ORIGINAL result, the switch stays off
      const replay = await setJob("leave_accrual", true, { version: 0, fp: "whatever", hash: "effect-1", request: enableReq });
      expect(replay).toMatchObject({ status: "enabled", state_version: 1, replayed: true });
      expect(await sw("leave_accrual")).toMatchObject({ enabled: false, state_version: 2 });
      // a replay of the pause also returns the original
      expect(await setJob("leave_accrual", false, { request: pause.request_id, version: null, fp: null, hash: null })).toMatchObject({ status: "paused", replayed: true });
    } finally {
      await admin(`alter function public.lbc_leave_review_rows_hidden() rename to lbc_leave_review_rows`);
    }
    expect((await changes()).map((c) => c.action)).toEqual(["enable", "enable", "pause", "pause"]); // the second enable is the "already on" answer to a double click with a new request id
    expect((await ownerState()).jobs.find((x: Row) => x.job === "leave_accrual")).toMatchObject({ enabled: false, state: "disabled", last_change: { action: "pause" } });
  });

  it("Resume needs a FRESH review (current version and fingerprint) but not the all-confirmed rule; an unresolved item still blocks it", async () => {
    const stale = await setJob("leave_accrual", true, { version: 1, fp: (await readiness()).fingerprint }); // the version before the pause
    expect(stale.status).toBe("review_again");
    expect(stale.state_version).toBe(2);
    // a newcomer without confirmations does not block a resume (the per-person hold covers them) ...
    const newcomer = await employee({ company: CO.a });
    const r = await readiness();
    expect(r).toMatchObject({ eligible: 9, confirmed_both: 8, left: 1, first_activation: false });
    expect(r.jobs.leave_accrual).toMatchObject({ ready: true, reasons: [] });
    // ... but an item in review does
    await confirmAnnual(newcomer);
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${newcomer}', 'annual', current_date, 'reversal', -1, 'manual_adjustment', '${SYSTEM}')`); // a reversal without its original
    const r2 = await readiness();
    expect(r2.anomalies).toBe(1);
    expect(r2.jobs.leave_accrual).toMatchObject({ ready: false, reasons: ["1 item needs HR review first."] });
    expect((await setJob("leave_accrual", true, { version: 2, fp: r2.fingerprint })).status).toBe("not_ready");
    await admin(`delete from leave_ledger where employee_id = '${newcomer}' and entry_type = 'reversal'`);
    const resumed = await enableFresh("leave_accrual");
    expect(resumed).toMatchObject({ status: "enabled", state_version: 3 });
  });

  it("Recovery expiry is enabled and paused on its own switch, independently of Annual", async () => {
    expect(await enableFresh("comp_day_expiry")).toMatchObject({ status: "enabled", state_version: 1 });
    expect(await sw("leave_accrual")).toMatchObject({ enabled: true, state_version: 3 });
    expect(await setJob("comp_day_expiry", false, { version: null, fp: null, hash: null })).toMatchObject({ status: "paused" });
    expect(await sw("leave_accrual")).toMatchObject({ enabled: true });
    expect(await enableFresh("comp_day_expiry")).toMatchObject({ status: "enabled", state_version: 3 });
  });

  it("a pause racing a posting batch (two real connections): the batch that already checked ON finishes, the next batch is refused, nothing posted is reversed", async () => {
    const emp = (await admin(`select '${EIGHT[0]}'::uuid as id`))[0]!.id as string;
    const before = await net(emp);
    const row = await accrualRow(emp, 1.5, `race-1:${emp}`);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    // connection 1: sits on the employee's ledger lock, so the batch has to wait AFTER it has read ON
    const blocker = db.asUserCommit(U.hrA, async (q) => {
      await q("select pg_advisory_xact_lock(hashtext('comp_day_ledger:' || $1::text))", [emp]);
      held();
      await gate;
    });
    await holding;
    // connection 2: the batch (shared job lock, switch read ON, now waiting for the employee lock)
    const batch = accrue([row]);
    for (let i = 0; i < 100; i++) {
      if ((await admin(`select count(*)::int as c from pg_locks where locktype = 'advisory' and not granted`))[0]!.c > 0) break;
      await sleep(30);
    }
    // connection 3: the owner pauses; it must wait for the in-flight batch (exclusive job lock) rather than interleave
    let pauseDone = false;
    const pause = setJob("leave_accrual", false, { version: null, fp: null, hash: null }).then((r) => ((pauseDone = true), r));
    await sleep(400);
    expect(pauseDone).toBe(false);
    release();
    await blocker;
    const result = await batch;
    expect(result.enabled).toBe(true);
    expect(result.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 1.5 });
    expect(await pause).toMatchObject({ status: "paused" });
    expect(await net(emp)).toBe(before + 1.5); // the posted row stays: a pause never reverses
    // the NEXT batch reads OFF at write time and refuses every row
    const next = await accrue([await accrualRow(emp, 1, `race-2:${emp}`)]);
    expect(next).toMatchObject({ enabled: false });
    expect(next.rows[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/switched off/) });
    expect(await net(emp)).toBe(before + 1.5);
    // and the other order: a pause committed first, the batch arriving after it
    expect((await enableFresh("leave_accrual")).status).toBe("enabled");
  });

  it("a ninth hire after activation is held per kind: Annual and Recovery are independent, confirmed people keep running", async () => {
    const hire = await employee({ company: CO.a, hire: await (async () => (await admin(`select (now() at time zone 'Asia/Dubai')::date::text as d`))[0]!.d)() });
    const hold = async () => (await accrue([await accrualRow(hire, 1, `h9:${hire}:${id()}`, { expected_ledger_count: 0, entitlement_to_date: 1 })])).rows[0] as Row;
    expect(await hold()).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
    // Recovery confirmed does not release Annual
    await confirmRecovery(hire);
    expect(await hold()).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
    expect(await net(hire)).toBe(0);
    // a person the owner never touched keeps running the whole time
    const confirmed = (await admin(`select '${EIGHT[1]}'::uuid as id`))[0]!.id as string;
    const ok = await accrue([await accrualRow(confirmed, 1, `keep:${confirmed}`)]);
    expect(ok.rows[0]).toMatchObject({ outcome: "posted" });
  });

  it("a genuine zero starter (0/0, fresh start) is held until HR confirms, then accrues exactly once", async () => {
    const starter = await employee({ company: CO.a, hire: (await admin(`select (now() at time zone 'Asia/Dubai')::date::text as d`))[0]!.d });
    const r0 = await accrue([await accrualRow(starter, 0.5, `zero:${starter}:a`, { expected_ledger_count: 0 })]);
    expect(r0.rows[0]).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
    const c = await confirmAnnual(starter, 0, "fresh_start");
    expect((await admin(`select outcome from leave_balance_confirmations where employee_id = '${starter}' and leave_kind = 'annual' and status = 'current'`))[0]!.outcome).toBe("confirmed");
    const row = await accrualRow(starter, 0.5, `zero:${starter}:b`);
    expect((await accrue([row])).rows[0]).toMatchObject({ outcome: "posted", amount_posted: 0.5 });
    expect((await accrue([row])).rows[0]).toMatchObject({ outcome: "duplicate" });
    expect(await net(starter)).toBe(0.5);
  });

  it("late confirmation: entitlement up to the confirmed date is in the confirmed figure, accrual resumes after the boundary; no missed and no double credit", async () => {
    const late = await employee({ company: CO.a });
    const held = await accrue([await accrualRow(late, 2.5, `late:${late}:m1`, { expected_ledger_count: 0 })]);
    expect(held.rows[0]).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
    expect(await net(late)).toBe(0);
    await confirmAnnual(late, 12);
    expect(await net(late)).toBe(12);
    const cov = await covered(late);
    // a catch-up of the MISSED months is refused: the confirmed figure already contains them (nothing is owed up to the boundary)
    const dbl = await accrue([await accrualRow(late, 2.5, `late:${late}:m1`, { entitlement_to_date: cov })]);
    expect(dbl.rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/nothing is owed/i) });
    expect(await net(late)).toBe(12);
    // the next period's entitlement is paid once
    const next = await accrualRow(late, 2.5, `late:${late}:m2`);
    expect((await accrue([next])).rows[0]).toMatchObject({ outcome: "posted", amount_posted: 2.5 });
    expect((await accrue([next])).rows[0]).toMatchObject({ outcome: "duplicate" });
    expect(await net(late)).toBe(14.5);
    // more than was earned is refused
    expect((await accrue([await accrualRow(late, 2.5, `late:${late}:m3`, { entitlement_to_date: cov + 2.5 + 1 })])).rows[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/more than the entitlement earned/) });
  });

  it("a correction supersedes the confirmation: the old plan is stale, the new one posts; nothing is double counted", async () => {
    const e = await employee({ company: CO.b });
    const c1 = (await confirmAnnual(e, 10)).annual.confirmation_id as string;
    const staleRow = await accrualRow(e, 1, `corr:${e}:1`);
    await confirmAnnual(e, 11, "imported_balance", "Corrected after the paper check");
    expect((await accrue([staleRow])).rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/confirmation changed/) });
    expect(c1).toBeTruthy();
    expect((await accrue([await accrualRow(e, 1, `corr:${e}:2`)])).rows[0]).toMatchObject({ outcome: "posted" });
  });

  it("Recovery expiry: posted once for a confirmed person, replay is a duplicate, no second row; an unconfirmed person's lapsed credit is held; undated credits never expire", async () => {
    const e = await employee({ company: CO.a, comp: 2 });
    const credit = await lapsedCredit(e, 3);
    // before HR confirms Recovery: held
    expect((await expire([await expiryRow(e, credit, 3, `exp:${credit}`)])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
    expect((await admin(`select count(*)::int as c from comp_day_ledger where reference_type = 'comp_day_expiry_sweep' and employee_id = '${e}'`))[0]!.c).toBe(0);
    // Annual confirmation does not release Recovery
    await confirmAnnual(e);
    expect((await expire([await expiryRow(e, credit, 3, `exp:${credit}`)])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
    await confirmRecovery(e);
    const row = await expiryRow(e, credit, 3, `exp:${credit}`);
    const batch = await expire([row]);
    expect(batch.counts).toMatchObject({ posted: 1 });
    expect(batch.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 3 });
    expect((await expire([row])).rows[0]).toMatchObject({ outcome: "duplicate" });
    expect((await admin(`select count(*)::int as c from comp_day_ledger where reference_type = 'comp_day_expiry_sweep' and employee_id = '${e}'`))[0]!.c).toBe(1);
    // the undated opening credit of 2 is never expired
    const undated = (await admin(`select id from comp_day_ledger where employee_id = '${e}' and expiry_date is null`))[0]!.id as string;
    expect((await expire([await expiryRow(e, undated, 2, `exp:${undated}`)])).rows[0]).toMatchObject({ outcome: "stale" });
  });

  it("people outside the reviewed population: counted and shown in the review, and the database holds their postings (leaver, deleted, never confirmed)", async () => {
    const before = await readiness();
    const leaver = await employee({ company: CO.b, status: "terminated" });
    const credit = await lapsedCredit(leaver, 4);
    const after = await readiness();
    expect(after.posting_outside_reviewed.recovery).toBe(before.posting_outside_reviewed.recovery + 1);
    expect(after.posting_outside_reviewed.recovery_days).toBe(before.posting_outside_reviewed.recovery_days + 4);
    // the clean active count is unchanged: it does not conceal them
    expect(after.eligible).toBe(before.eligible);
    // out of the reviewed population (a leaver): held as not_in_scope, whether or not anyone ever confirmed them
    expect((await expire([await expiryRow(leaver, credit, 4, `exp:${credit}`)])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect((await admin(`select count(*)::int as c from comp_day_ledger where employee_id = '${leaver}' and entry_type = 'expired'`))[0]!.c).toBe(0);
  });

  it("intentionally undated Recovery days (acknowledged by HR) are NOT pending: they are excluded from expiry, shown in the review, and never block", async () => {
    const anomaliesBefore = (await readiness()).anomalies; // earlier tests left a leaver with expiring days: that is an anomaly of its own and stays counted
    const e = await employee({ company: CO.a, comp: 2 });
    await confirmAnnual(e);
    const f = await facts(U.hrA, e);
    await stageSecondReview(db, e, f.confirmed_through, null, { figure: 7 }); // HR Batch 1: a changed figure needs a second reviewer
    await db.asUserCommit(U.hrA, async (q) => (await q("select hr_confirm_leave_balances($1, $2, null, $3::jsonb, $4, $5, $6) as v", [e, f.confirmed_through, JSON.stringify({ figure: 7, acknowledge_unclassified: true }), "Five days carried from before the system; dates unknown", f.evidence_token, id()])).rows[0].v);
    const r = await readiness();
    expect(r.intentionally_undated_days_excluded).toBe(5);
    expect(r.anomalies).toBe(anomaliesBefore); // the undated days add nothing to what blocks
    // an undated credit is never expired by the job even with a current confirmation
    const undated = (await admin(`select id from comp_day_ledger where employee_id = '${e}' and source = 'unclassified_confirmation'`))[0]!.id as string;
    expect((await expire([await expiryRow(e, undated, 5, `exp:${undated}`)])).rows[0]).toMatchObject({ outcome: "stale" });
  });

  it("the owner SQL files: the enable wrapper is retired (it only aborts); a hand-typed switch-on is logged; the emergency disable logs itself; installing never resets a switch", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dir = path.resolve(__dirname, "../../../supabase/manual-sql");
    const run = (f: string, pre = "") => db.seed(pre + fs.readFileSync(path.join(dir, f), "utf8"));
    // lvauto_70 is RETIRED: it only stops with a message, with or without a job named, ready or not. Nothing changes and nothing is logged.
    await admin(`update automation_job_settings set enabled = false`); // both off (logged by the trigger as sql_disable where one was on)
    const before = (await changes()).length;
    for (const pre of ["", `set lvauto.enable = 'comp_day_expiry';\n`, `set lvauto.enable = 'both';\n`]) {
      await expect(run("lvauto_70_enable_jobs.sql", pre)).rejects.toThrow(/RETIRED: lvauto_70_enable_jobs\.sql no longer enables anything/);
      await db.seed("rollback").catch(() => undefined);
    }
    expect((await sw("comp_day_expiry")).enabled).toBe(false);
    expect((await sw("leave_accrual")).enabled).toBe(false);
    expect((await changes()).length).toBe(before);
    // a hand-typed update by the database owner is still only LOGGED (a superuser is not constrained): 'sql_enable'
    await admin(`update automation_job_settings set enabled = true, enabled_at = now() where job_key = 'comp_day_expiry'`);
    expect((await sw("comp_day_expiry")).enabled).toBe(true);
    const log = await changes();
    expect(log.slice(before).map((c) => c.action)).toEqual(["sql_enable"]);
    // the emergency disable pauses both and logs 'emergency_disable_sql' for the one that was on
    await run("lvauto_71_disable_jobs.sql");
    expect((await sw("comp_day_expiry")).enabled).toBe(false);
    expect((await changes()).slice(before).map((c) => c.action)).toEqual(["sql_enable", "emergency_disable_sql"]);
    // reinstalling rows 80 and 81 never resets a switch or touches the log
    await admin(`update automation_job_settings set enabled = true, enabled_at = now() where job_key = 'leave_accrual'`);
    const v = await sw("leave_accrual");
    const logCount = (await changes()).length;
    for (const f of ["20270124000100_leave_automation_owner_binding_and_change_log.sql", "20270124000200_leave_automation_readiness_owner_switch_and_hold.sql"]) await db.applyMigration(f);
    expect(await sw("leave_accrual")).toEqual(v);
    expect((await changes()).length).toBe(logCount);
    expect((await admin(`select count(*)::int as c from leave_automation_operators`))[0]!.c).toBe(5);
  });

  it("the change log is append-only and not visible to any API role; unrelated tables (leave requests, approvals, payroll, employment changes) were never touched", async () => {
    await expect(admin(`update automation_job_changes set actor_label = 'x'`)).rejects.toThrow(/append-only/);
    await expect(admin(`delete from automation_job_changes`)).rejects.toThrow(/append-only/);
    await expect(admin(`truncate automation_job_changes`)).rejects.toThrow(/append-only/);
    // the test database grants every table to the API roles (a harness convenience); row level security with no policy still shows them nothing and refuses every write
    for (const t of ["automation_job_changes", "leave_automation_operators", "automation_job_settings"]) {
      const rows = await db.asUser(U.owner, async (q) => (await q(`select * from ${t}`)).rows).catch((e: Error) => (/permission denied/.test(e.message) ? [] : Promise.reject(e)));
      expect(rows.length).toBe(0);
    }
    await expect(db.asUser(U.owner, async (q) => q("insert into automation_job_changes (job_key, action, actor_label) values ('leave_accrual', 'enable', 'forged')"))).rejects.toThrow(/row-level security|permission denied/i);
    await expect(db.asUser(U.owner, async (q) => q("insert into leave_automation_operators (user_id) values ($1)", [U.hrA]))).rejects.toThrow(/row-level security|permission denied/i);
    expect((await admin(`select count(*)::int as c from leave_automation_operators where user_id = '${U.hrA}'`))[0]!.c).toBe(0);
    expect(await unrelatedFingerprint()).toBe(unrelatedBefore);
  });

  it("the final decision needs the CURRENT effect: a recorded review that was never authorised, or authorised more than 2 minutes ago, or authorised for a different effect, does not enable or resume; a fresh authorisation enables exactly once", async () => {
    expect(await setJob("leave_accrual", false, { version: null, fp: null, hash: null })).toMatchObject({ status: "paused" });
    const go = (hash: string, request = id()) => {
      return readiness().then((r) => setJob("leave_accrual", true, { version: r.jobs.leave_accrual.state_version, fp: r.fingerprint, hash, request }));
    };
    // an earlier test left a leaver's Recovery credit that blocks readiness: remove lapsed dated credits that were never expired, so the owner's gate is open here
    await admin(`delete from comp_day_ledger where entry_type = 'earned' and expiry_date < current_date and not exists (select 1 from comp_day_ledger x where x.employee_id = comp_day_ledger.employee_id and x.entry_type = 'expired')`);
    // 1. recorded but never authorised (the planner effect was not re-checked at the click): the old reviewed effect cannot switch it on directly
    expect((await recordReview("leave_accrual", "effect-A")).status).toBe("recorded");
    expect(await go("effect-A")).toMatchObject({ status: "review_again" });
    expect((await sw("leave_accrual")).enabled).toBe(false);
    // 2. the effect changed (the same totals and statuses, so the fingerprint is unchanged, but another dated credit is due): the app finds effect-B at the click and cannot authorise effect-A
    expect((await authorise("leave_accrual", "effect-B")).status).toBe("review_again");
    expect(await go("effect-B")).toMatchObject({ status: "review_again" });
    expect((await sw("leave_accrual")).enabled).toBe(false);
    // 3. an authorisation older than 2 minutes does not count
    expect((await authorise("leave_accrual", "effect-A")).status).toBe("authorised");
    await admin(`update automation_job_reviews set authorised_at = now() - interval '3 minutes' where effect_hash = 'effect-A' and consumed_at is null`);
    expect(await go("effect-A")).toMatchObject({ status: "review_again" });
    expect((await sw("leave_accrual")).enabled).toBe(false);
    // 4. a stale switch version cannot be authorised
    const r = await readiness();
    const staleVersion = ((await asService("select leave_automation_authorise_review($1, $2, $3, $4, $5) as v", [U.owner, "leave_accrual", r.jobs.leave_accrual.state_version - 1, r.fingerprint, "effect-A"]))[0] as Row).v as Row;
    expect(staleVersion.status).toBe("review_again");
    // 5. a fresh review, authorised now: resumes exactly once; a replay returns the original result and a later pause is untouched
    expect((await recordReview("leave_accrual", "effect-A")).status).toBe("recorded");
    expect((await authorise("leave_accrual", "effect-A")).status).toBe("authorised");
    const req = id();
    const resumed = await go("effect-A", req);
    expect(resumed).toMatchObject({ status: "enabled", enabled: true });
    expect(await go("effect-A", req)).toMatchObject({ status: "enabled", replayed: true });
    expect((await changes()).filter((c) => c.request_id === req)).toHaveLength(1);
    expect(await setJob("leave_accrual", false, { version: null, fp: null, hash: null })).toMatchObject({ status: "paused" });
    expect(await go("effect-A", req)).toMatchObject({ status: "enabled", replayed: true });
    expect((await sw("leave_accrual")).enabled).toBe(false);
    // the consumed review cannot be used again
    expect(await go("effect-A")).toMatchObject({ status: "review_again" });
  });
});
