import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Owner packs for 20270122000200 (r2hr), 20270122000300 (r2inact) and 20270122000400 (r2sent): verifier before/after, populated upgrade with row counts and
// md5 fingerprints, idempotent re-apply, emergency rollback (twice), verifier showing the protection absent, and recovery by re-applying. Fictional data only.
const MIGS = ["20270122000200_hr_suggestions_scope.sql", "20270122000300_inactive_session_sensitive_records.sql", "20270122000400_payroll_sent_requires_approved.sql"];
const SETS = [{ n: "r2hr", mig: MIGS[0]! }, { n: "r2inact", mig: MIGS[1]! }, { n: "r2sent", mig: MIGS[2]! }];
const MANUAL = path.resolve(__dirname, "../../../supabase/manual-sql");
const pack = (f: string) => readFileSync(path.join(MANUAL, f), "utf8");
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const id = () => randomUUID();
const CO = id(), U = { hr: id(), fin: id() }, E = { a: id(), b: id() }, RUN = id(), RUN2 = id(), DRAFT = id();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("People follow-up migrations: owner packs on populated fictional data", () => {
  const db = new RlsTestDatabase();
  const q = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const finger = async () => (await q(`select
    (select count(*)::int from employees) emp, (select md5(string_agg(id::text||first_name, ',' order by id)) from employees) emp_fp,
    (select count(*)::int from ai_drafts) drafts, (select md5(string_agg(id::text||status||coalesce(rationale,''), ',' order by id)) from ai_drafts) drafts_fp,
    (select count(*)::int from payroll_export_runs) runs, (select md5(string_agg(id::text||status||coalesce(sent_at::text,''), ',' order by id)) from payroll_export_runs) runs_fp,
    (select count(*)::int from user_roles) roles, (select md5(string_agg(id::text||role::text, ',' order by id)) from user_roles) roles_fp,
    (select count(*)::int from leave_requests) leave`))[0]!;
  const verify = async (n: string) => (await q(pack(`${n}_20_verify_readonly.sql`)));
  const checks = (rows: Row[]) => rows.filter((r) => r.kind === "check");
  const state = async () => (await q(`select
    (select count(*)::int from pg_policies where tablename='ai_drafts') ai_policies,
    (select count(*)::int from pg_policies where policyname='inactive_session_read') read_policies,
    (select count(*)::int from pg_trigger where not tgisinternal and tgname in ('ai_drafts_guard_update','inactive_session_guard','asset_assignment_same_company','payroll_runs_sent_requires_approved')) triggers`))[0]!;
  let base: Row;

  beforeAll(async () => {
    await db.setupBefore(MIGS[0]!);
    await db.seed(GRANTS);
    await db.applyMigration(STAGE_C);
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'pk-hr@example.invalid'), ('${U.fin}', 'pk-fin@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO}'), ('${U.fin}', 'finance', '${CO}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
        ('${E.a}', null, 'FU-1', '${CO}', 'AE', 'Fictional', 'One', '2024-01-01', 'Technician'), ('${E.b}', null, 'FU-2', '${CO}', 'AE', 'Fictional', 'Two', '2024-01-01', 'Technician');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status) values ('${RUN}', '${CO}', 1, 2031, '${U.fin}', 'draft');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status, sent_at) values ('${RUN2}', '${CO}', 2, 2031, '${U.fin}', 'draft', '2031-02-01T00:00:00Z');
      insert into ai_drafts (id, entity_type, entity_id, proposed_action, proposed_payload, rationale, created_by_agent, status)
        values ('${DRAFT}', 'leave_ledger', null, 'adjust_balance', '{"employee_id":"${E.a}"}'::jsonb, 'Fictional rationale', 'fictional-agent', 'draft');
    `);
    base = await finger();
  }, 180_000);
  afterAll(async () => { await db.teardown(); });

  it("BEFORE: each verifier fails its check rows and preflights answer 'not yet installed' with kind check/information", async () => {
    for (const s of SETS) {
      const pre = await q(pack(`${s.n}_00_preflight_readonly.sql`));
      expect(new Set(pre.map((r) => r.kind))).toEqual(new Set(["check", "information"]));
      expect(checks(pre).every((r) => r.result === "OK")).toBe(true);
      expect(pre.find((r) => String(r.result).startsWith("not yet"))).toBeTruthy();
      const v = await verify(s.n);
      expect(checks(v).some((r) => r.result !== "OK")).toBe(true);
    }
    expect(base.runs).toBe(2);
  });

  it("the sent-date preflight lists the existing run already marked sent while not approved, and leaves it alone", async () => {
    const pre = await q(pack("r2sent_00_preflight_readonly.sql"));
    expect(pre.find((r) => String(r.check_name).includes("already marked sent"))!.result).toBe("1");
  });

  it("apply all three: every check row OK, rows and fingerprints identical (nothing is rewritten), existing sent date untouched", async () => {
    for (const s of SETS) await db.applyMigration(s.mig);
    for (const s of SETS) { const v = await verify(s.n); expect(checks(v).map((r) => r.result)).not.toContain("FAIL"); expect(checks(v).every((r) => r.result === "OK")).toBe(true); }
    expect(await finger()).toEqual(base);
  });

  it("idempotent re-apply: same state and fingerprints", async () => {
    const before = await state();
    for (const s of SETS) await db.applyMigration(s.mig);
    expect(await state()).toEqual(before);
    expect(await finger()).toEqual(base);
  });

  it("emergency rollback (run twice): protection absent per verifier, original ai_drafts policies only, data identical", async () => {
    for (const s of [...SETS].reverse()) { await db.seed(pack(`${s.n}_90_rollback.sql`)); await db.seed(pack(`${s.n}_90_rollback.sql`)); }
    for (const s of SETS) { const v = await verify(s.n); expect(checks(v).some((r) => r.result !== "OK")).toBe(true); }
    expect(await state()).toEqual({ ai_policies: 2, read_policies: 0, triggers: 0 });
    expect(await finger()).toEqual(base);
    // no function left calling a dropped helper
    const orphans = await q(`select proname from pg_proc where pronamespace='public'::regnamespace and (prosrc like '%inactive_session_row_guard%' or prosrc like '%ai_draft_hr_in_scope%' or prosrc like '%payroll_sent_requires_approved_guard%') and proname not in ('inactive_session_row_guard','ai_draft_hr_in_scope','payroll_sent_requires_approved_guard')`);
    expect(orphans).toEqual([]);
  });

  it("recovery by re-applying restores every check row and the guards; data still identical", async () => {
    for (const s of SETS) await db.applyMigration(s.mig);
    for (const s of SETS) expect(checks(await verify(s.n)).every((r) => r.result === "OK")).toBe(true);
    expect(await state()).toEqual({ ai_policies: 4, read_policies: 12, triggers: 16 });
    expect(await finger()).toEqual(base);
  });
});
