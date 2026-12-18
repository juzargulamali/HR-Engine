import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Owner packs for 20270122000500 (r2hold) and 20270122000600 (r2surv): preflight/verify before and after, populated upgrade with row counts and md5
// fingerprints, idempotent re-apply, emergency rollback (twice), verifier showing the protection absent, recovery. Fictional data only.
const SETS = [{ n: "r2hold", mig: "20270122000500_payroll_encashment_hold.sql" }, { n: "r2surv", mig: "20270122000600_surviving_session_active_checks.sql" }];
const MANUAL = path.resolve(__dirname, "../../../supabase/manual-sql");
const pack = (f: string) => readFileSync(path.join(MANUAL, f), "utf8");
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const id = () => randomUUID();
const CO = id(), U = { fin: id() }, E = id(), RUNS = { draft: id(), sent: id(), clean: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Targeted follow-up migrations: owner packs on populated fictional data", () => {
  const db = new RlsTestDatabase();
  const q = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const finger = async () => (await q(`select
    (select count(*)::int from payroll_export_runs) runs, (select md5(string_agg(id::text||status||coalesce(sent_at::text,''), ',' order by id)) from payroll_export_runs) runs_fp,
    (select count(*)::int from payroll_export_lines) lines, (select md5(string_agg(id::text||component_code||amount::text||currency, ',' order by id)) from payroll_export_lines) lines_fp,
    (select count(*)::int from hr_queue_acknowledgements) acks, (select count(*)::int from employees) emp`))[0]!;
  const verify = async (n: string) => await q(pack(`${n}_20_verify_readonly.sql`));
  const checks = (rows: Row[]) => rows.filter((r) => r.kind === "check");
  const state = async () => (await q(`select
    (select count(*)::int from pg_trigger where not tgisinternal and tgname in ('payroll_runs_encashment_hold','approvals_payroll_encashment_hold','payroll_lines_encashment_marker','payroll_lines_encashment_protect')) hold_triggers,
    (select count(*)::int from pg_policies where tablename='hr_queue_acknowledgements') queue_policies,
    (select (prosrc like '%is distinct from ''leave_ledger''%') from pg_proc where oid='public.generate_payroll_export_lines(uuid)'::regprocedure) generator_keeps_encashment,
    (select count(*)::int from pg_policies where tablename='employee_onboarding_plans' and policyname='inactive_session_read') plan_policy`))[0]!;
  let base: Row;

  beforeAll(async () => {
    await db.setupBefore(SETS[0]!.mig);
    await db.seed(GRANTS);
    await db.applyMigration(STAGE_C);
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.fin}', 'tg-fin@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ('${E}', null, 'TG-1', '${CO}', 'AE', 'Fictional', 'One', '2024-01-01', 'Technician');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status) values ('${RUNS.draft}', '${CO}', 1, 2031, '${U.fin}', 'draft'), ('${RUNS.clean}', '${CO}', 3, 2031, '${U.fin}', 'draft');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status, sent_at) values ('${RUNS.sent}', '${CO}', 2, 2031, '${U.fin}', 'approved', '2031-02-01T00:00:00Z');
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, source_reference_type, created_by) values
        ('${RUNS.draft}', '${E}', 'leave_encashment', 3, 'AED', 'Leave encashment', false, 'leave_ledger', '${U.fin}'),
        ('${RUNS.sent}', '${E}', 'leave_encashment', 2, 'AED', 'Leave encashment', false, 'leave_ledger', '${U.fin}'),
        ('${RUNS.clean}', '${E}', 'bonus', 3, 'AED', 'Genuine bonus', true, null, '${U.fin}');
    `);
    base = await finger();
  }, 180_000);
  afterAll(async () => { await db.teardown(); });

  it("BEFORE: preflights answer 'not yet', verifiers fail; the hold preflight counts affected runs by status with no names or amounts", async () => {
    for (const s of SETS) {
      const pre = await q(pack(`${s.n}_00_preflight_readonly.sql`));
      expect(new Set(pre.map((r) => r.kind))).toEqual(new Set(["check", "information"]));
      expect(checks(pre).every((r) => r.result === "OK")).toBe(true);
      expect(pre.find((r) => String(r.result).startsWith("not yet"))).toBeTruthy();
      expect(checks(await verify(s.n)).some((r) => r.result !== "OK")).toBe(true);
    }
    const pre = await q(pack("r2hold_00_preflight_readonly.sql"));
    expect(pre.find((r) => String(r.check_name).startsWith("affected runs, all"))!.result).toBe("2");
    const byStatus = pre.filter((r) => String(r.check_name).startsWith("affected runs with status"));
    expect(byStatus.map((r) => [r.check_name, r.result])).toEqual([["affected runs with status approved (sent date set: 1)", "1"], ["affected runs with status draft (sent date set: 0)", "1"]]);
    expect(JSON.stringify(pre)).not.toMatch(/Fictional|example\.invalid|TG-1/);
  });

  it("apply both: every check row OK, rows and fingerprints identical (nothing rewritten), prior sent history untouched", async () => {
    for (const s of SETS) await db.applyMigration(s.mig);
    for (const s of SETS) expect(checks(await verify(s.n)).every((r) => r.result === "OK")).toBe(true);
    expect(await finger()).toEqual(base);
    expect(await state()).toEqual({ hold_triggers: 4, queue_policies: 1, generator_keeps_encashment: true, plan_policy: 1 });
  });

  it("idempotent re-apply: same state and fingerprints", async () => {
    const before = await state();
    for (const s of SETS) await db.applyMigration(s.mig);
    expect(await state()).toEqual(before);
    expect(await finger()).toEqual(base);
  });

  it("emergency rollback (run twice, reverse order): protection absent per verifier, data identical, no function left calling a dropped one", async () => {
    for (const s of [...SETS].reverse()) { await db.seed(pack(`${s.n}_90_rollback.sql`)); await db.seed(pack(`${s.n}_90_rollback.sql`)); }
    for (const s of SETS) expect(checks(await verify(s.n)).some((r) => r.result !== "OK")).toBe(true);
    expect(await state()).toEqual({ hold_triggers: 0, queue_policies: 1, generator_keeps_encashment: false, plan_policy: 0 });
    expect(await finger()).toEqual(base);
    const orphans = await q(`select proname from pg_proc where pronamespace='public'::regnamespace and (prosrc like '%payroll_run_has_auto_encashment%') and proname not in ('payroll_run_has_auto_encashment')`);
    expect(orphans).toEqual([]);
  });

  it("recovery by re-applying restores every check row; data still identical", async () => {
    for (const s of SETS) await db.applyMigration(s.mig);
    for (const s of SETS) expect(checks(await verify(s.n)).every((r) => r.result === "OK")).toBe(true);
    expect(await state()).toEqual({ hold_triggers: 4, queue_policies: 1, generator_keeps_encashment: true, plan_policy: 1 });
    expect(await finger()).toEqual(base);
  });
});
