import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { RlsTestDatabase } from "../src/harness";
import { stageSecondReview } from "../src/leaveReviewFixtures";
import { computeConfirmationBasis } from "../../domain/src/leaveBalanceConfirmation";

// PR #133 corrections (rows 80 and 81, edited in place before publication) against real PostgreSQL. FICTIONAL data only.
//   A. ONE scope rule (lbc_employee_in_scope: active, not deleted, hire date reached on the country's local date) used by the review, the readiness and BOTH posting batches (re-read under the employee locks).
//   B. Proof of a genuine server review: enabling needs an unconsumed review row recorded by the service-only record function for the same owner, job, state version, readiness and effect hash.
//   C. HR status and the card agree with the owner population: Recovery with only deliberately undated, reviewed credits is confirmed.
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id() };
const U = { owner: id(), hrA: id(), hrB: id(), ops2: id() };
const POL = { AE: id() };
const SYSTEM = "00000000-0000-0000-0000-000000000000";
const DENIED = /Only the system owner may do this/;

describe("leave automation: one scope rule, proof of a genuine review, and one Recovery status", () => {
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
  /** enable with the CURRENT version and fingerprint, exactly what the app does after a fresh review */
  async function enableFresh(job: string, request = id()) {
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

  // ---- service side helpers for this file ------------------------------------------------------------------------------------------------------------------------------------------------
  const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
  /** One committed call as the given database role (the service role is what the web server uses; its executes are granted explicitly). */
  async function asRole<T = Row[]>(role: string, sql: string, params: unknown[] = []): Promise<T> {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const c = new Client({ connectionString: url.toString() });
    await c.connect();
    try {
      await c.query("begin");
      await c.query(`set local role ${role}`);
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
  /** What the server does after it has verified the owner on the user client and computed the effect: records the review (service role only). */
  const recordRaw = (actor: string, job: string, version: number, fp: string, hash: string) =>
    asRole("service_role", "select leave_automation_record_review($1, $2, $3, $4, $5) as v", [actor, job, version, fp, hash]).then((x) => (x as Row[])[0]!.v as Row);
  const authoriseRaw = (actor: string, job: string, version: number, fp: string, hash: string) =>
    asRole("service_role", "select leave_automation_authorise_review($1, $2, $3, $4, $5) as v", [actor, job, version, fp, hash]).then((x) => (x as Row[])[0]!.v as Row);
  const record = async (job: string, o: { actor?: string; version?: number; fp?: string; hash?: string } = {}) => {
    const r = await readiness();
    return recordRaw(o.actor ?? U.owner, job, o.version ?? r.jobs[job].state_version, o.fp ?? r.fingerprint, o.hash ?? `effect-${job}`);
  };
  const reviewRows = () => admin(`select job_key, actor_user_id, state_version, readiness_fingerprint, effect_hash, review_day::text as day, created_at, consumed_at from automation_job_reviews order by created_at, id`);
  /** Record a genuine review and enable with exactly it (what the app does). */
  async function enableReviewed(job: string, hash = `effect-${job}`, request = id()) {
    const rec = await record(job, { hash });
    expect(rec.status).toBe("recorded");
    expect(((await authoriseRaw(U.owner, job, (await readiness()).jobs[job].state_version, (await readiness()).fingerprint, hash)).status)).toBe("authorised");
    const r = await readiness();
    return setJob(job, true, { version: r.jobs[job].state_version, fp: r.fingerprint, hash, request });
  }
  const pause = async (job: string) => (await setJob(job, false, { version: null, fp: null, hash: null, request: id() })).status;
  const totals = (batch: Row) => batch.counts as Row;
  const switchOnBySql = (job: string) => admin(`update automation_job_settings set enabled = true, enabled_at = now() where job_key = '${job}'`);

  const POP: string[] = [];
  let unrelatedBefore = "";

  beforeAll(async () => {
    await db.setup();
    const users = ["owner", "hrA", "hrB", "ops2"] as const;
    await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${users.map((u) => `('${U[u]}', '${u}@example.invalid')`).join(", ")};
      update profiles set account_status = 'active', is_active = true where id in (${users.map((u) => `'${U[u]}'`).join(", ")});
      insert into user_roles (user_id, role, company_id) values ('${U.hrA}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}');
      insert into user_roles (user_id, role) values ('${U.owner}', 'sys_admin'), ('${U.ops2}', 'sys_admin');
      insert into leave_automation_operators (user_id) values ('${U.owner}'), ('${U.ops2}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at) values ('${POL.AE}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hrA}', '${U.hrA}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POL.AE}', 'annual', 'Annual Leave', 'monthly_accrual');`);
    // the reviewed population: three active AE people (two companies) with BOTH balances confirmed, and nobody else eligible
    POP.push(await employee({ company: CO.a, comp: 2 }), await employee({ company: CO.a }), await employee({ company: CO.b }));
    for (const e of POP) await confirmBoth(e);
    unrelatedBefore = await unrelatedFingerprint();
  }, 180_000);
  afterAll(async () => {
    await db.teardown();
  });

  // =====================================================================================================================================================================================
  // B. Proof of a genuine server review (runs first, on the clean reviewed population; ends with both jobs OFF)
  // =====================================================================================================================================================================================
  it("B0 record_review is callable by the service role ONLY (not anon, not any signed-in user including the owner); the review table is closed to every API role", async () => {
    for (const role of ["anon", "authenticated"])
      expect((await admin(`select has_function_privilege('${role}', 'public.leave_automation_record_review(uuid, text, integer, text, text)', 'execute') as p`))[0]!.p).toBe(false);
    expect((await admin(`select has_function_privilege('service_role', 'public.leave_automation_record_review(uuid, text, integer, text, text)', 'execute') as p`))[0]!.p).toBe(true);
    const r = await readiness();
    await expect(db.asUser(U.owner, async (q) => q("select leave_automation_record_review($1, 'leave_accrual', 0, $2, 'h')", [U.owner, r.fingerprint]))).rejects.toThrow(/permission denied/i);
    await expect(db.asUser(null, async (q) => q("select leave_automation_record_review($1, 'leave_accrual', 0, $2, 'h')", [U.owner, r.fingerprint]))).rejects.toThrow(/permission denied/i);
    expect((await admin(`select count(*)::int as c from pg_class where relname = 'automation_job_reviews' and relrowsecurity`))[0]!.c).toBe(1);
    expect(await db.asUser(U.owner, async (q) => (await q("select * from automation_job_reviews")).rows.length)).toBe(0);
    await expect(db.asUser(U.owner, async (q) => q("insert into automation_job_reviews (job_key, actor_user_id, state_version, readiness_fingerprint, effect_hash, review_day) values ('leave_accrual', $1, 0, 'x', 'h', current_date)", [U.owner]))).rejects.toThrow();
  });

  it("B1 record_review: a non-owner actor, an unknown job and a blank hash raise; a stale state version or fingerprint answers review_again and records nothing; a valid call records one row for the real actor", async () => {
    const r = await readiness();
    await expect(recordRaw(U.hrA, "leave_accrual", 0, r.fingerprint, "h")).rejects.toThrow(DENIED);
    await expect(recordRaw(randomUUID(), "leave_accrual", 0, r.fingerprint, "h")).rejects.toThrow(DENIED);
    await expect(recordRaw(U.owner, "nope", 0, r.fingerprint, "h")).rejects.toThrow(/Unknown automation job/);
    await expect(recordRaw(U.owner, "leave_accrual", 0, r.fingerprint, "  ")).rejects.toThrow(/review reference/i);
    expect(await recordRaw(U.owner, "leave_accrual", 7, r.fingerprint, "h")).toMatchObject({ status: "review_again" });
    expect(await recordRaw(U.owner, "leave_accrual", 0, "stale-fingerprint", "h")).toMatchObject({ status: "review_again" });
    expect((await reviewRows()).length).toBe(0);
    const ok = await recordRaw(U.owner, "leave_accrual", 0, r.fingerprint, "h");
    expect(ok.status).toBe("recorded");
    expect(ok.review_id).toBeTruthy();
    const rows = await reviewRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ job_key: "leave_accrual", actor_user_id: U.owner, state_version: 0, readiness_fingerprint: r.fingerprint, effect_hash: "h", day: new Date().toISOString().slice(0, 10), consumed_at: null });
    // an operator who is deactivated cannot record a review either
    await admin(`update leave_automation_operators set active = false where user_id = '${U.ops2}'`);
    await expect(recordRaw(U.ops2, "leave_accrual", 0, r.fingerprint, "h")).rejects.toThrow(DENIED);
    await admin(`update leave_automation_operators set active = true where user_id = '${U.ops2}'; delete from automation_job_reviews`);
  });

  it("B2 a valid operator with the CORRECT readiness but NO recorded review cannot enable: review_again, nothing changes (before: any nonblank string enabled)", async () => {
    const r = await readiness();
    expect(r.jobs.leave_accrual.ready).toBe(true);
    const res = await setJob("leave_accrual", true, { version: r.jobs.leave_accrual.state_version, fp: r.fingerprint, hash: "anything-nonblank" });
    expect(res.status).toBe("review_again");
    expect(res.readiness.fingerprint).toBe(r.fingerprint);
    expect((await sw("leave_accrual")).enabled).toBe(false);
    expect((await changes()).length).toBe(0);
    // a blank reference is not an exception any more either: it is simply no review
    expect((await setJob("leave_accrual", true, { version: 0, fp: r.fingerprint, hash: "   " })).status).toBe("review_again");
    expect((await setJob("leave_accrual", true, { version: 0, fp: r.fingerprint, hash: null })).status).toBe("review_again");
    expect((await sw("leave_accrual")).enabled).toBe(false);
  });

  it("B3 a fabricated hash, a hash recorded for ANOTHER job, a review for a stale state version, and a review for a different effect all fail; none of them is consumed", async () => {
    const r = await readiness();
    const v = (j: string) => r.jobs[j].state_version;
    await record("leave_accrual", { hash: "real-effect" });
    // fabricated
    expect((await setJob("leave_accrual", true, { version: v("leave_accrual"), fp: r.fingerprint, hash: "fabricated" })).status).toBe("review_again");
    // the review is for leave_accrual: using its hash for the OTHER job fails
    expect((await setJob("comp_day_expiry", true, { version: v("comp_day_expiry"), fp: r.fingerprint, hash: "real-effect" })).status).toBe("review_again");
    // changed data with IDENTICAL totals: the server recorded the review for effect E1, the screen the owner confirmed now shows E2 (same counts, different people/amounts)
    expect((await setJob("leave_accrual", true, { version: v("leave_accrual"), fp: r.fingerprint, hash: "real-effect-but-different-rows" })).status).toBe("review_again");
    // stale state version: a review recorded for version 0, the switch has since moved to version 2 (on, then off by hand)
    await admin(`update automation_job_settings set enabled = true, enabled_at = now() where job_key = 'comp_day_expiry'`);
    await admin(`update automation_job_settings set enabled = false, enabled_at = null where job_key = 'comp_day_expiry'`);
    expect((await sw("comp_day_expiry")).state_version).toBe(2);
    await record("comp_day_expiry", { version: 0, hash: "old-version-effect" }).then((x) => expect(x.status).toBe("review_again"));
    const r2 = await readiness();
    // a review row at an OLD version can only come from the database owner (the record function refuses it), which is what this line does
    await admin(`insert into automation_job_reviews (job_key, actor_user_id, state_version, readiness_fingerprint, effect_hash, review_day) values ('comp_day_expiry', '${U.owner}', 0, '${r2.fingerprint}', 'old-version-effect', (now() at time zone 'utc')::date)`);
    expect((await setJob("comp_day_expiry", true, { version: 2, fp: r2.fingerprint, hash: "old-version-effect" })).status).toBe("review_again");
    expect((await sw("comp_day_expiry")).enabled).toBe(false);
    expect((await sw("leave_accrual")).enabled).toBe(false);
    expect((await reviewRows()).every((x) => x.consumed_at === null)).toBe(true);
    // the data moved after the review (a person's status changed: the fingerprint is new): the old review is useless
    await admin(`delete from automation_job_reviews`);
    await record("leave_accrual", { hash: "effect-before-change" });
    const spare = await employee({ company: CO.a });
    const r3 = await readiness();
    expect(r3.fingerprint).not.toBe(r.fingerprint);
    expect((await setJob("leave_accrual", true, { version: v("leave_accrual"), fp: r.fingerprint, hash: "effect-before-change" })).status).toBe("review_again");
    await admin(`update employees set employment_status = 'terminated' where id = '${spare}'; delete from automation_job_reviews`);
    expect((await changes()).filter((c) => c.action === "enable").length).toBe(0);
  });

  it("B4 a genuine review enables exactly once: the review is consumed, the real actor is in the log, a double click and a lost-reply retry after a later pause apply nothing", async () => {
    const req = id();
    const res = await enableReviewed("leave_accrual", "effect-1", req);
    expect(res).toMatchObject({ status: "enabled", enabled: true });
    const [rev] = await reviewRows();
    expect(rev).toMatchObject({ actor_user_id: U.owner, effect_hash: "effect-1" });
    expect(rev!.consumed_at).not.toBeNull();
    const log = (await changes()).filter((c) => c.job_key === "leave_accrual");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ job_key: "leave_accrual", action: "enable", actor_user_id: U.owner, request_id: req });
    // double click (same request): the original answer, replayed, nothing new
    const again = await setJob("leave_accrual", true, { version: 0, fp: (await readiness()).fingerprint, hash: "effect-1", request: req });
    expect(again).toMatchObject({ status: "enabled", replayed: true });
    expect((await changes()).filter((c) => c.job_key === "leave_accrual").length).toBe(1);
    // a second click with a NEW request while it is on: already_on, and it never needed (or used) a review
    expect((await setJob("leave_accrual", true, { version: 1, fp: (await readiness()).fingerprint, hash: "whatever", request: id() })).status).toBe("already_on");
    // pause is always allowed and needs no review
    expect(await pause("leave_accrual")).toBe("paused");
    expect((await sw("leave_accrual")).enabled).toBe(false);
    // lost reply: the old enable request is retried AFTER the pause: the original result comes back and the switch stays off
    const retry = await setJob("leave_accrual", true, { version: 0, fp: (await readiness()).fingerprint, hash: "effect-1", request: req });
    expect(retry).toMatchObject({ status: "enabled", replayed: true });
    expect((await sw("leave_accrual")).enabled).toBe(false);
    expect((await changes()).filter((c) => c.job_key === "leave_accrual").map((c) => c.action)).toEqual(["enable", "enable", "pause"]); // enable, the already_on click (logged, replayable), pause: the replays logged nothing
    // the consumed review cannot be used again: enabling anew (fresh request, current version and fingerprint, same hash) needs a NEW review
    const r = await readiness();
    expect((await setJob("leave_accrual", true, { version: r.jobs.leave_accrual.state_version, fp: r.fingerprint, hash: "effect-1", request: id() })).status).toBe("review_again");
    expect((await sw("leave_accrual")).enabled).toBe(false);
    // and a new genuine review works
    expect((await enableReviewed("leave_accrual", "effect-2")).status).toBe("enabled");
    expect(await pause("leave_accrual")).toBe("paused");
  });

  it("B5 a review older than 30 minutes, or recorded on another UTC day, does not enable; a review for another actor does not enable", async () => {
    await record("comp_day_expiry", { hash: "aging" });
    const r = await readiness();
    const go = () => setJob("comp_day_expiry", true, { version: r.jobs.comp_day_expiry.state_version, fp: r.fingerprint, hash: "aging", request: id() });
    await admin(`update automation_job_reviews set created_at = now() - interval '31 minutes' where effect_hash = 'aging'`);
    expect((await go()).status).toBe("review_again");
    await admin(`update automation_job_reviews set created_at = now() - interval '29 minutes', review_day = review_day - 1 where effect_hash = 'aging'`);
    expect((await go()).status).toBe("review_again");
    await admin(`update automation_job_reviews set review_day = (now() at time zone 'utc')::date, actor_user_id = '${U.ops2}' where effect_hash = 'aging'`);
    expect((await go()).status).toBe("review_again"); // recorded for ANOTHER owner
    await admin(`update automation_job_reviews set actor_user_id = '${U.owner}' where effect_hash = 'aging'`);
    expect((await authoriseRaw(U.owner, "comp_day_expiry", r.jobs.comp_day_expiry.state_version, r.fingerprint, "aging")).status).toBe("authorised");
    expect((await go()).status).toBe("enabled"); // 29 minutes old, same day, same owner: valid
    expect(await pause("comp_day_expiry")).toBe("paused");
    await admin(`delete from automation_job_reviews`);
  });

  it("B6 access that expires between the review and the click: a deactivated operator, a revoked role and an unbound account all get the plain denial; nothing changes and the review stays unused", async () => {
    await record("leave_accrual", { hash: "access" });
    const r = await readiness();
    const args = { version: r.jobs.leave_accrual.state_version, fp: r.fingerprint, hash: "access" };
    await admin(`update leave_automation_operators set active = false where user_id = '${U.owner}'`);
    await expect(setJob("leave_accrual", true, { ...args, request: id() })).rejects.toThrow(DENIED);
    await admin(`update leave_automation_operators set active = true where user_id = '${U.owner}'; update profiles set is_active = false where id = '${U.owner}'`);
    await expect(setJob("leave_accrual", true, { ...args, request: id() })).rejects.toThrow(DENIED);
    await admin(`update profiles set is_active = true where id = '${U.owner}'; update user_roles set revoked_at = now() where user_id = '${U.owner}' and role = 'sys_admin'`);
    await expect(setJob("leave_accrual", true, { ...args, request: id() })).rejects.toThrow(DENIED);
    await admin(`update user_roles set revoked_at = null where user_id = '${U.owner}' and role = 'sys_admin'`);
    expect((await sw("leave_accrual")).enabled).toBe(false);
    expect((await reviewRows()).every((x) => x.consumed_at === null)).toBe(true);
    // access restored: the same unused review still enables (it is the owner's own, current, unconsumed)
    expect((await authoriseRaw(U.owner, "leave_accrual", args.version, args.fp, "access")).status).toBe("authorised");
    expect((await setJob("leave_accrual", true, { ...args, request: id() })).status).toBe("enabled");
    expect(await pause("leave_accrual")).toBe("paused");
    await admin(`delete from automation_job_reviews`);
  });

  it("B7 nothing else changed: pause stays open without any review or readiness, and the unrelated tables are untouched", async () => {
    await switchOnBySql("leave_accrual");
    expect(await pause("leave_accrual")).toBe("paused");
    expect((await setJob("leave_accrual", false, { version: null, fp: null, hash: null })).status).toBe("already_off");
    expect(await unrelatedFingerprint()).toBe(unrelatedBefore);
  });

  // =====================================================================================================================================================================================
  // A. ONE scope rule (both jobs are switched ON by hand here: the batches refuse every row while a job is off)
  // =====================================================================================================================================================================================
  it("A0 setup: both jobs on", async () => {
    await switchOnBySql("leave_accrual");
    await switchOnBySql("comp_day_expiry");
    expect((await sw("leave_accrual")).enabled && (await sw("comp_day_expiry")).enabled).toBe(true);
  });

  it("A1 a CONFIRMED leaver with an expiring Recovery credit is counted in the readiness (people, lots, days), blocks enabling in plain words, and both batches refuse the row as not_in_scope", async () => {
    const before = await readiness();
    expect(before.posting_outside_reviewed).toMatchObject({ annual: 0, recovery: 0, recovery_lots: 0, recovery_days: 0, held_for_review: 0 });
    expect(before.jobs.comp_day_expiry.ready).toBe(true);
    const leaver = await employee({ company: CO.a, comp: 1 });
    const c1 = await lapsedCredit(leaver, 3);
    const c2 = await lapsedCredit(leaver, 2);
    await confirmBoth(leaver); // HR confirmed BOTH balances while the person was still active
    const accRow = await accrualRow(leaver, 1, `acc:${leaver}`);
    const netBefore = await net(leaver);
    await admin(`update employees set employment_status = 'terminated' where id = '${leaver}'`);
    const after = await readiness();
    expect(after.eligible).toBe(before.eligible); // the clean count never hides them
    expect(after.posting_outside_reviewed).toMatchObject({ annual: 0, recovery: 1, recovery_lots: 2, recovery_days: 5, held_for_review: 0 });
    expect(after.anomalies).toBe(before.anomalies + 1);
    for (const job of ["leave_accrual", "comp_day_expiry"]) {
      expect(after.jobs[job].ready).toBe(false);
      expect(after.jobs[job].reasons.join(" ")).toMatch(/1 person who is no longer active \(or has not started\) has 5 Recovery days that would expire; they will not be posted/);
    }
    // the database holds the postings itself (the planner is only the first line)
    const batch = await expire([await expiryRow(leaver, c1, 3, `exp:${c1}`), await expiryRow(leaver, c2, 2, `exp:${c2}`)]);
    expect(batch.rows.map((r: Row) => [r.outcome, r.reason_code])).toEqual([["refused", "not_in_scope"], ["refused", "not_in_scope"]]);
    expect(batch.rows[0].reason).toMatch(/^Held: .*\(not_in_scope\)\.$/);
    expect(totals(batch)).toMatchObject({ posted: 0, refused: 2, not_in_scope: 2, confirmation_pending: 0 });
    // an out-of-scope ANNUAL row sent straight to the batch is refused too: the Annual outside count is a proven invariant 0
    const ab = await accrue([accRow]);
    expect(ab.rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect(totals(ab)).toMatchObject({ posted: 0, refused: 1, not_in_scope: 1 });
    expect((await admin(`select count(*)::int as c from comp_day_ledger where employee_id = '${leaver}' and entry_type = 'expired'`))[0]!.c).toBe(0);
    expect(await net(leaver)).toBe(netBefore);
    // the ACTIVE control posts (both jobs)
    const e = POP[0]!;
    const ctl = await accrue([await accrualRow(e, 1, `ctl:${e}`)]);
    expect(ctl.rows[0]).toMatchObject({ outcome: "posted" });
    expect(totals(ctl)).toMatchObject({ posted: 1, not_in_scope: 0 });
    const lc = await lapsedCredit(POP[1]!, 1);
    const cx = await expire([await expiryRow(POP[1]!, lc, 1, `ctl:${lc}`)]);
    expect(cx.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 1 });
  });

  it("A2 a DELETED employee with confirmations is refused as not_in_scope by both batches (and the readiness counts the lots)", async () => {
    const before = await readiness();
    const gone = await employee({ company: CO.b, comp: 1 });
    const credit = await lapsedCredit(gone, 4);
    await confirmBoth(gone);
    const acc = await accrualRow(gone, 1, `acc:${gone}`);
    await admin(`update employees set deleted_at = now() where id = '${gone}'`);
    const after = await readiness();
    expect(after.posting_outside_reviewed.recovery).toBe(before.posting_outside_reviewed.recovery + 1);
    expect(after.posting_outside_reviewed.recovery_days).toBe(before.posting_outside_reviewed.recovery_days + 4);
    expect(after.eligible).toBe(before.eligible);
    expect((await expire([await expiryRow(gone, credit, 4, `exp:${credit}`)])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect((await accrue([acc])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect((await admin(`select count(*)::int as c from comp_day_ledger where employee_id = '${gone}' and entry_type = 'expired'`))[0]!.c).toBe(0);
  });

  it("A3 a FUTURE starter (hire date not reached on the country's local date) is refused as not_in_scope even when both balances are confirmed", async () => {
    const e = await employee({ company: CO.a, hire: "2024-01-01" });
    await confirmBoth(e);
    const row = await accrualRow(e, 1, `acc:${e}`);
    const credit = await lapsedCredit(e, 1);
    const exp = await expiryRow(e, credit, 1, `exp:${credit}`);
    await admin(`update employees set hire_date = (now() at time zone country_timezone(country_code))::date + 30 where id = '${e}'`);
    expect((await accrue([row])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect((await expire([exp])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect((await admin(`select lbc_employee_in_scope('${e}') as v`))[0]!.v).toBe(false);
    // the same person is excluded WITH a count (future_hire), not hidden
    expect((await readiness()).excluded.find((x: Row) => x.reason === "future_hire").count).toBeGreaterThanOrEqual(1);
    // the hire date arriving today puts them in scope (the boundary is the country's local date, inclusive)
    await admin(`update employees set hire_date = (now() at time zone country_timezone(country_code))::date where id = '${e}'`);
    expect((await admin(`select lbc_employee_in_scope('${e}') as v`))[0]!.v).toBe(true);
  });

  it("A4 eligibility changing BETWEEN planning and posting: the row was valid when planned, the person left (or was deleted) before it was posted: held, nothing written; back in scope it posts", async () => {
    const e = await employee({ company: CO.a, comp: 1 });
    await confirmBoth(e);
    const credit = await lapsedCredit(e, 2);
    const acc = await accrualRow(e, 1, `acc:${e}`);
    const exp = await expiryRow(e, credit, 2, `exp:${credit}`);
    const netBefore = await net(e);
    expect((await admin(`select lbc_employee_in_scope('${e}') as v`))[0]!.v).toBe(true);
    await admin(`update employees set employment_status = 'terminated' where id = '${e}'`);
    expect((await accrue([acc])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect((await expire([exp])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    await admin(`update employees set employment_status = 'active', deleted_at = now() where id = '${e}'`);
    expect((await accrue([acc])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect((await expire([exp])).rows[0]).toMatchObject({ outcome: "refused", reason_code: "not_in_scope" });
    expect(await net(e)).toBe(netBefore);
    await admin(`update employees set deleted_at = null where id = '${e}'`);
    expect((await accrue([acc])).rows[0]).toMatchObject({ outcome: "posted" });
    expect((await expire([exp])).rows[0]).toMatchObject({ outcome: "posted", amount_posted: 2 });
    // a key that was really posted answers duplicate even after the person left (nothing new is written)
    await admin(`update employees set employment_status = 'terminated' where id = '${e}'`);
    expect((await expire([exp])).rows[0]).toMatchObject({ outcome: "duplicate" });
    expect((await admin(`select count(*)::int as c from comp_day_ledger where employee_id = '${e}' and entry_type = 'expired'`))[0]!.c).toBe(1);
  });

  it("A5 a confirmed in-scope person and a leaver in ONE batch: the control posts, the leaver is held; counts keep the two hold kinds apart and none of it is a failure", async () => {
    const live = await employee({ company: CO.a, comp: 1 });
    const gone = await employee({ company: CO.a, comp: 1 });
    const lc = await lapsedCredit(live, 1);
    const gc = await lapsedCredit(gone, 1);
    await confirmBoth(live);
    await confirmBoth(gone);
    await admin(`update employees set employment_status = 'terminated' where id = '${gone}'`);
    const b = await expire([await expiryRow(live, lc, 1, `exp:${lc}`), await expiryRow(gone, gc, 1, `exp:${gc}`)]);
    expect(b.rows.map((r: Row) => r.outcome)).toEqual(["posted", "refused"]);
    expect(totals(b)).toMatchObject({ posted: 1, refused: 1, not_in_scope: 1, confirmation_pending: 0 });
    const pend = await employee({ company: CO.a, comp: 1 });
    const pc = await lapsedCredit(pend, 1);
    const b2 = await expire([await expiryRow(pend, pc, 1, `exp:${pc}`), await expiryRow(gone, gc, 1, `exp2:${gc}`)]);
    expect(totals(b2)).toMatchObject({ refused: 2, confirmation_pending: 1, not_in_scope: 1 });
  });

  it("A6 the review rows and the readiness use the SAME rule: a person is in the reviewed population exactly when lbc_employee_in_scope says so; the helper is not callable by an API role", async () => {
    const rows = await admin(`select e.id, lbc_employee_in_scope(e.id) as s, exists (select 1 from lbc_leave_review_rows() r where r.employee_id = e.id) as r from employees e`);
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) expect(r.r).toBe(r.s);
    expect(rows.some((r) => r.s) && rows.some((r) => !r.s)).toBe(true);
    await expect(db.asUser(U.owner, async (q) => q("select lbc_employee_in_scope($1)", [POP[0]]))).rejects.toThrow(/permission denied/i);
  });

  // =====================================================================================================================================================================================
  // C. ONE Recovery status: a reviewed undated credit alone is confirmed (HR list, card facts and the owner population agree); genuine unresolved history stays needs_review
  // =====================================================================================================================================================================================
  const hrStatus = (uid: string, emp: string) => db.asUser(uid, async (q) => (await q("select * from hr_leave_balance_status(null) where employee_id = $1", [emp])).rows[0] as Row);
  const reviewRow = async (emp: string) => (await admin(`select annual_status, recovery_status, undated_days::float8 as undated from lbc_leave_review_rows() where employee_id = '${emp}'`))[0] as Row | undefined;
  async function confirmUndated(emp: string, figure: number) {
    const f = await facts(U.hrA, emp);
    await stageSecondReview(db, emp, f.confirmed_through, null, { figure }); // HR Batch 1: a changed figure needs a second reviewer
    return db.asUserCommit(U.hrA, async (q) => (await q("select hr_confirm_leave_balances($1, $2, null, $3::jsonb, $4, $5, $6) as v", [emp, f.confirmed_through, JSON.stringify({ figure, acknowledge_unclassified: true }), "Five days carried from before the system; dates unknown", f.evidence_token, id()])).rows[0].v);
  }

  it("C1 Recovery with ONLY deliberately undated, reviewed credits is confirmed in the HR list, on the card and in the owner population (and stays so after reopening)", async () => {
    const e = await employee({ company: CO.a, comp: 2 });
    await confirmAnnual(e);
    const res = await confirmUndated(e, 7);
    expect(Number(res.recovery.unclassified_days)).toBe(5);
    for (let reopen = 0; reopen < 2; reopen++) {
      const st = await hrStatus(U.hrA, e);
      expect([st.annual_status, st.recovery_status, st.recovery_reason]).toEqual(["confirmed", "confirmed", null]);
      const f = await facts(U.hrA, e);
      expect(f.recovery.status).toBe("confirmed");
      expect(f.recovery.reasons).toEqual([]);
      expect(Number(f.recovery.unclassified_days)).toBe(5); // the days are still shown on the card; they are simply not an open item
      expect(f.annual.status).toBe("confirmed");
      const rr = await reviewRow(e);
      expect(rr).toMatchObject({ annual_status: "confirmed", recovery_status: "confirmed", undated: 5 });
    }
    // the shared readiness counts the person as confirmed on both
    const r = await readiness();
    expect(r.intentionally_undated_days_excluded).toBeGreaterThanOrEqual(5);
    // still spendable, never expired
    expect((await admin(`select comp_day_spendable('${e}')::float8 as v`))[0]!.v).toBe(7);
  });

  it("C2 genuine unresolved Recovery history stays needs_review in the HR list, on the card and in the owner population, with or without undated credits beside it", async () => {
    const e = await employee({ company: CO.a, comp: 2 });
    await confirmAnnual(e);
    await confirmRecovery(e);
    expect((await hrStatus(U.hrA, e)).recovery_status).toBe("confirmed");
    // a redemption that exceeded what was spendable on its date: placed conservatively and counted as review_needed (never invented)
    await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, created_by) values ('${e}', current_date, 'redeemed', -9, '${SYSTEM}')`);
    expect(Number((await admin(`select review_needed::int as v from comp_day_replay('${e}')`))[0]!.v)).toBeGreaterThan(0);
    for (let reopen = 0; reopen < 2; reopen++) {
      const st = await hrStatus(U.hrA, e);
      expect([st.recovery_status, st.recovery_reason]).toEqual(["needs_review", "The Recovery Leave history has items that need HR review."]);
      expect((await facts(U.hrA, e)).recovery.status).toBe("needs_review");
      expect((await reviewRow(e))!.recovery_status).toBe("needs_review");
    }
    // the same person with an undated reviewed credit AND a genuine problem: the problem decides
    const e2 = await employee({ company: CO.a, comp: 2 });
    await confirmAnnual(e2);
    await confirmUndated(e2, 7);
    await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, created_by) values ('${e2}', current_date, 'redeemed', -90, '${SYSTEM}')`);
    expect((await hrStatus(U.hrA, e2)).recovery_status).toBe("needs_review");
    expect((await facts(U.hrA, e2)).recovery.status).toBe("needs_review");
    expect((await reviewRow(e2))!.recovery_status).toBe("needs_review");
  });

  it("C3 pending stays pending (no confirmation, undated or not); the HR list, the card and the owner population agree on a person with no Recovery confirmation", async () => {
    const e = await employee({ company: CO.a, comp: 2 });
    await confirmAnnual(e);
    expect((await hrStatus(U.hrA, e)).recovery_status).toBe("pending");
    expect((await facts(U.hrA, e)).recovery.status).toBe("pending");
    expect((await reviewRow(e))!.recovery_status).toBe("pending");
  });

  it("C4 company scope and access of hr_leave_balance_status are unchanged: HR sees only their company, employees and anon are refused", async () => {
    const a = await db.asUser(U.hrA, async (q) => (await q("select company_id from hr_leave_balance_status(null)")).rows as Row[]);
    const b = await db.asUser(U.hrB, async (q) => (await q("select company_id from hr_leave_balance_status(null)")).rows as Row[]);
    expect(a.length).toBeGreaterThan(0);
    expect(new Set(a.map((r) => r.company_id))).toEqual(new Set([CO.a]));
    expect(new Set(b.map((r) => r.company_id))).toEqual(new Set([CO.b]));
    await expect(db.asUser(U.owner, async (q) => q("select * from hr_leave_balance_status(null)"))).rejects.toThrow(/Only HR Admin/);
    await expect(db.asUser(null, async (q) => q("select * from hr_leave_balance_status(null)"))).rejects.toThrow(/permission denied/i);
  });
});
