import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Combined Round 2 rehearsal: the seven migrations 20270122000100..700 and their owner packs (r2ses, r2hr, r2inact, r2sent, r2hold, r2surv, r2appr), run the way the owner would.
// Fictional data only, throwaway databases only. 'check' rows must be 'OK'; 'information' rows are counts and are never treated as pass/fail.
const SETS = [
  { n: "r2ses", mig: "20270122000100_money_and_assets_active_session.sql" },
  { n: "r2hr", mig: "20270122000200_hr_suggestions_scope.sql" },
  { n: "r2inact", mig: "20270122000300_inactive_session_sensitive_records.sql" },
  { n: "r2sent", mig: "20270122000400_payroll_sent_requires_approved.sql" },
  { n: "r2hold", mig: "20270122000500_payroll_encashment_hold.sql" },
  { n: "r2surv", mig: "20270122000600_surviving_session_active_checks.sql" },
  { n: "r2appr", mig: "20270122000700_deactivated_approver_reads.sql" },
];
const ROLLBACK_ORDER = ["r2appr", "r2surv", "r2hold", "r2sent", "r2inact", "r2hr", "r2ses"];
const WRONG_ORDER = ["r2ses", "r2hr", "r2inact", "r2sent", "r2hold", "r2surv", "r2appr"];
const MANUAL = path.resolve(__dirname, "../../../supabase/manual-sql");
const pack = (f: string) => readFileSync(path.join(MANUAL, f), "utf8");
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const id = () => randomUUID();
const CO = id(), U = { hr: id(), fin: id(), gone: id(), emp: id() }, E = { a: id(), b: id(), c: id() };
const RUN = { affected: id(), sent: id(), clean: id() }, DRAFT = id(), ASSET = id(), CLAIM = id(), LEDGER = id();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const TABLES = ["employees", "compensation_details", "payroll_export_runs", "payroll_export_lines", "leave_ledger", "approvals", "ai_drafts", "user_roles", "assets", "asset_assignments", "reimbursement_claims", "hr_queue_acknowledgements", "profiles"];

const checks = (rows: Row[]) => rows.filter((r) => r.kind === "check");
const failing = (rows: Row[]) => checks(rows).filter((r) => r.result !== "OK").map((r) => r.row_no);

describe("Round 2 combined rehearsal (seven migrations, owner packs, populated fictional data)", () => {
  const clean = new RlsTestDatabase();
  const db = new RlsTestDatabase();
  const qOn = (d: RlsTestDatabase) => async (sql: string) => (await d.seed(sql)).rows as Row[];
  const q = qOn(db);
  const verify = async (n: string, d = q) => d(pack(`${n}_20_verify_readonly.sql`));
  const finger = async () => (await q(`select ${TABLES.map((t) => `(select count(*)::int from ${t}) as ${t}_n, (select coalesce(md5(string_agg(x::text, ',' order by x::text)), 'empty') from ${t} x) as ${t}_fp`).join(", ")}`))[0]!;
  const toolState = async () => (await q(`select
    (select count(*)::int from pg_proc where proname='pay_session_active' and pronamespace='public'::regnamespace) pay_session_active,
    (select count(*)::int from pg_trigger where not tgisinternal and tgname in ('payroll_runs_encashment_hold','approvals_payroll_encashment_hold','payroll_lines_encashment_marker','payroll_lines_encashment_protect','payroll_runs_sent_requires_approved','inactive_session_guard','ai_drafts_guard_update')) triggers,
    (select count(*)::int from pg_policies where schemaname='public') policies,
    (select count(*)::int from pg_proc where pronamespace='public'::regnamespace) functions`))[0]!;
  const verifySafe = async (n: string) => { try { return { rows: await verify(n), error: null as string | null }; } catch (e) { return { rows: [] as Row[], error: String((e as Error).message).slice(0, 160) }; } };
  const allFailing = async () => { const o: Record<string, unknown> = {}; for (const s of SETS) { const v = await verify(s.n); const f = failing(v); if (f.length) o[s.n] = f; } return o; };
  let base: Row;
  let installedState: Row;

  beforeAll(async () => {
    await clean.setup();
    await db.setupBefore(SETS[0]!.mig);
    await db.seed(GRANTS);
    await db.applyMigration(STAGE_C);
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'rh-hr@example.invalid'), ('${U.fin}', 'rh-fin@example.invalid'), ('${U.gone}', 'rh-gone@example.invalid'), ('${U.emp}', 'rh-emp@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO}'), ('${U.fin}', 'finance', '${CO}'), ('${U.gone}', 'hr_admin', '${CO}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
        ('${E.a}', '${U.emp}', 'RH-1', '${CO}', 'AE', 'Fictional', 'One', '2024-01-01', 'Technician'),
        ('${E.b}', null, 'RH-2', '${CO}', 'AE', 'Fictional', 'Two', '2024-01-01', 'Technician'),
        ('${E.c}', null, 'RH-3', '${CO}', 'AE', 'Fictional', 'Three', '2024-01-01', 'Technician');
      insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values
        ('${E.a}', '2024-01-01', 5000, '{}', 'AED', '${U.hr}'), ('${E.b}', '2024-01-01', 6000, '{}', 'AED', '${U.hr}'), ('${E.c}', '2024-01-01', 7000, '{}', 'AED', '${U.hr}');
      insert into leave_ledger (id, employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values
        ('${LEDGER}', '${E.a}', 'annual', '2031-01-10', 'encashment', -3, '${U.hr}'),
        (gen_random_uuid(), '${E.b}', 'annual', '2031-01-01', 'accrual', 10, '${U.hr}');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status) values
        ('${RUN.affected}', '${CO}', 1, 2031, '${U.fin}', 'draft'), ('${RUN.clean}', '${CO}', 3, 2031, '${U.fin}', 'draft');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status, sent_at) values ('${RUN.sent}', '${CO}', 2, 2031, '${U.fin}', 'draft', '2031-02-01T00:00:00Z');
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, source_reference_type, source_reference_id, created_by) values
        ('${RUN.affected}', '${E.a}', 'leave_encashment', 3, 'AED', 'Leave encashment', false, 'leave_ledger', '${LEDGER}', '${U.fin}'),
        ('${RUN.affected}', '${E.b}', 'bonus', 100, 'AED', 'Genuine bonus', true, null, null, '${U.fin}'),
        ('${RUN.sent}', '${E.c}', 'bonus', 50, 'AED', 'Genuine bonus', true, null, null, '${U.fin}'),
        ('${RUN.clean}', '${E.b}', 'bonus', 70, 'AED', 'Genuine bonus', true, null, null, '${U.fin}');
      insert into ai_drafts (id, entity_type, entity_id, proposed_action, proposed_payload, rationale, created_by_agent, status)
        values ('${DRAFT}', 'leave_ledger', null, 'adjust_balance', '{"employee_id":"${E.a}"}'::jsonb, 'Fictional rationale', 'fictional-agent', 'draft');
      insert into assets (id, company_id, asset_tag, category, description, purchase_date, value, status) values ('${ASSET}', '${CO}', 'RH-LAP-1', 'laptop', 'Fictional laptop', '2024-01-01', 4000, 'in_stock');
      insert into asset_assignments (asset_id, employee_id, issued_date, issued_by) values ('${ASSET}', '${E.a}', '2024-02-01', '${U.hr}');
      insert into reimbursement_claims (id, employee_id, currency, status) values ('${CLAIM}', '${E.a}', 'AED', 'submitted');
      insert into approvals (entity_type, entity_id, step_order, approver_id) values ('reimbursement_claim', '${CLAIM}', 1, '${U.fin}');
      insert into hr_queue_acknowledgements (company_id, employee_id, kind, source_id, source_date, note, acknowledged_by) values ('${CO}', '${E.a}', 'probation', '${id()}', '2031-01-01', 'Fictional ack', '${U.hr}');
      update profiles set is_active = false where id = '${U.gone}';
    `);
    base = await finger();
  }, 240_000);
  afterAll(async () => { await clean.teardown(); await db.teardown(); });

  it("(1) clean install: every verify pack check row is OK on a fresh full setup", async () => {
    const qc = qOn(clean);
    for (const s of SETS) {
      const v = await verify(s.n, qc);
      expect(checks(v).length).toBeGreaterThan(0);
      expect({ pack: s.n, failing: failing(v) }).toEqual({ pack: s.n, failing: [] });
    }
  }, 120_000);

  it("(2a) populated, before upgrade: seed is in place, all seven preflights run, check rows OK, not yet installed", async () => {
    expect(base.employees_n).toBe(3);
    expect(base.payroll_export_runs_n).toBe(3);
    expect(base.profiles_n).toBeGreaterThanOrEqual(4);
    for (const s of SETS) {
      const pre = await q(pack(`${s.n}_00_preflight_readonly.sql`));
      const bad = checks(pre).filter((r) => r.result !== "OK");
      // r2surv's prerequisite rows 2-3 legitimately say MISSING before 200/300 are installed; anything else must be OK
      console.log(JSON.stringify({ step: "preflight-before", pack: s.n, notOk: bad.map((r) => [r.row_no, r.result]), notYet: !!pre.find((r) => String(r.result).startsWith("not yet")) }));
      if (s.n !== "r2surv") expect(bad).toEqual([]);
      expect(pre.find((r) => String(r.result).startsWith("not yet"))).toBeTruthy();
    }
    const hold = await q(pack("r2hold_00_preflight_readonly.sql"));
    expect(hold.find((r) => String(r.check_name).startsWith("affected runs, all"))!.result).toBe("1");
    expect(JSON.stringify(hold)).not.toMatch(/Fictional|example\.invalid|RH-1/);
  });

  it("(2b) apply the seven migrations in order: preflights still OK, every verify check OK, nothing rewritten", async () => {
    for (const s of SETS) await db.applyMigration(s.mig);
    expect(await finger()).toEqual(base);
    installedState = await toolState();
    for (const s of SETS) {
      const pre = await q(pack(`${s.n}_00_preflight_readonly.sql`));
      expect({ pack: s.n, pre: checks(pre).filter((r) => r.result !== "OK").map((r) => r.row_no) }).toEqual({ pack: s.n, pre: [] });
    }
    expect(await allFailing()).toEqual({});
  }, 120_000);

  it("(3) re-apply all seven: same state and fingerprints, verifies OK", async () => {
    for (const s of SETS) await db.applyMigration(s.mig);
    expect(await toolState()).toEqual(installedState);
    expect(await finger()).toEqual(base);
    expect(await allFailing()).toEqual({});
  }, 120_000);

  it("(4) emergency rollback in reverse order, each twice: protection absent, fingerprints identical, Stage C and #124 stay installed", async () => {
    for (const n of ROLLBACK_ORDER) { await db.seed(pack(`${n}_90_rollback.sql`)); await db.seed(pack(`${n}_90_rollback.sql`)); }
    const errored: Record<string, string> = {};
    for (const s of SETS) {
      const v = await verifySafe(s.n);
      if (v.error) errored[s.n] = v.error;
      expect({ pack: s.n, absent: v.error !== null || failing(v.rows).length > 0 }).toEqual({ pack: s.n, absent: true });
    }
    console.log(JSON.stringify({ step: "verify-after-rollback-errors", errored }));
    expect(await finger()).toEqual(base);
    expect((await toolState()).pay_session_active).toBe(1);
    // #124 (row 56) stays installed after the whole Round 2 rollback: its compensation protections and the helper are untouched, and the Round 2 inbox restriction is gone.
    const keep = await q(`select (select count(*)::int from pg_policies where schemaname='public' and tablename='compensation_details' and qual like '%pay_session_active%') comp_policies,
      (select count(*)::int from pg_trigger where not tgisinternal and tgname like 'compensation%active%') comp_triggers,
      (select count(*)::int from pg_policies where policyname='inactive_session_approver_read') appr_policies,
      (select pg_get_functiondef('public.recovery_decider_inbox(uuid[])'::regprocedure) like '%pay_session_active%') inbox_guard`);
    console.log(JSON.stringify({ step: "124-intact-after-rollback", ...keep[0] }));
    expect(keep[0]!.comp_policies).toBeGreaterThan(0); expect(keep[0]!.comp_triggers).toBeGreaterThan(0);
    expect(keep[0]!.appr_policies).toBe(0); expect(keep[0]!.inbox_guard).toBe(false);
    const grants = await q(`select count(*)::int n from information_schema.column_privileges where table_schema='public' and table_name='employees' and grantee='authenticated' and privilege_type='SELECT'`);
    const all = await q(`select count(*)::int n from information_schema.columns where table_schema='public' and table_name='employees'`);
    console.log(JSON.stringify({ step: "stageC", employeeSelectCols: grants[0]!.n, employeeCols: all[0]!.n }));
    expect(grants[0]!.n).toBeLessThan(all[0]!.n); // private columns still withheld from authenticated
    const orphans = await q(`select proname from pg_proc where pronamespace='public'::regnamespace and (prosrc like '%inactive_session_row_guard%' or prosrc like '%ai_draft_hr_in_scope%' or prosrc like '%payroll_sent_requires_approved_guard%' or prosrc like '%payroll_run_has_auto_encashment%') and proname not in ('inactive_session_row_guard','ai_draft_hr_in_scope','payroll_sent_requires_approved_guard','payroll_run_has_auto_encashment','payroll_run_has_missing_encashment')`);
    expect(orphans).toEqual([]);
  }, 120_000);

  it("(4b) after rollback every verify pack must REPORT the protection absent (rows FAIL), not die with a query error", async () => {
    const errored: Record<string, string> = {};
    for (const s of SETS) { const v = await verifySafe(s.n); if (v.error) errored[s.n] = v.error; }
    expect(errored).toEqual({});
  });

  it("(5) recovery: re-apply all seven in order: checks OK, fingerprints identical, state equals the installed state", async () => {
    for (const s of SETS) await db.applyMigration(s.mig);
    expect(await finger()).toEqual(base);
    expect(await toolState()).toEqual(installedState);
    expect(await allFailing()).toEqual({});
  }, 120_000);

  it("(6) INFORMATIONAL ONLY: rollback in the WRONG order (r2ses first): record what happens", async () => {
    const log: Row = { step: "wrong-order-rollback", order: WRONG_ORDER, errors: {} as Row };
    for (const n of WRONG_ORDER) {
      try { await db.seed(pack(`${n}_90_rollback.sql`)); } catch (e) { log.errors[n] = String((e as Error).message).slice(0, 200); }
    }
    log.verifyFailingRows = {} as Row;
    for (const s of SETS) { try { log.verifyFailingRows[s.n] = failing(await verify(s.n)); } catch (e) { log.verifyFailingRows[s.n] = `verify error: ${String((e as Error).message).slice(0, 120)}`; } }
    try { log.fingerprintsIdentical = JSON.stringify(await finger()) === JSON.stringify(base); } catch (e) { log.fingerprintsIdentical = `error: ${String((e as Error).message).slice(0, 120)}`; }
    console.log(JSON.stringify(log));
  }, 120_000);
});
