import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// 20270122000100_money_and_assets_active_session.sql and its owner packs (r2ses_00 preflight, r2ses_20 verify, r2ses_90 rollback).
// Populated upgrade (existing rows preserved, re-apply idempotent), duplicate-open-assignment stop, verifier check/information kinds, rollback restoring the original
// policies exactly and leaving no function that calls a dropped helper, and recovery by re-applying. Fictional data, throwaway database.
const FIX = "20270122000100_money_and_assets_active_session.sql";
const MANUAL = path.resolve(__dirname, "../../../supabase/manual-sql");
const pack = (f: string) => readFileSync(path.join(MANUAL, f), "utf8");
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const id = () => randomUUID();
const CO = id(), U = { fin: id(), hr: id(), mgr: id() }, E = { a: id(), b: id() };
const AS = { one: id(), two: id() }, RUN = id(), CLAIM = id();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("money and assets migration: populated upgrade, packs, rollback and recovery", () => {
  const db = new RlsTestDatabase();
  const q = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const policies = () => q(`select tablename, policyname, permissive, cmd, roles::text r, qual, with_check from pg_policies where schemaname='public' and tablename in ('assets','asset_assignments','payroll_export_runs','payroll_export_lines') order by 1,2`);
  const counts = async () => (await q(`select (select count(*) from payroll_export_runs)::int runs, (select count(*) from payroll_export_lines)::int lines, (select count(*) from reimbursement_claims)::int claims,
    (select count(*) from reimbursement_claim_lines)::int claim_lines, (select count(*) from approvals)::int approvals, (select count(*) from assets)::int assets, (select count(*) from asset_assignments)::int assigns`))[0]!;
  const verify = async () => { const r = await db.seed(pack("r2ses_20_verify_readonly.sql")); return r.rows as Row[]; };
  const guardObjects = () => q(`select
      (select count(*) from pg_trigger where not tgisinternal and tgname in ('payroll_runs_active_session','payroll_lines_active_session','reimbursement_claims_active_session','reimbursement_claim_lines_active_session','approvals_decision_active_session'))::int triggers,
      (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('payroll_active_session_guard','finance_active_session_guard','approval_decision_active_session_guard'))::int guard_fns,
      (select count(*) from pg_indexes where indexname='asset_assignments_one_open')::int idx,
      (select count(*) from pg_proc p where pronamespace='public'::regnamespace and (prosrc like '%payroll_active_session_guard%' or prosrc like '%finance_active_session_guard%' or prosrc like '%approval_decision_active_session_guard%'))::int callers`).then((r) => r[0]!);
  let beforePolicies: Row[], beforeCounts: Row;

  beforeAll(async () => {
    await db.setupBefore(FIX);
    await db.seed(GRANTS);
    await db.applyMigration(STAGE_C);
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.values(U).map((u, i) => `('${u}', 'pk${i}@example.invalid')`).join(",")};
      insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO}'), ('${U.hr}', 'hr_admin', '${CO}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
        ('${E.a}', null, 'PK-1', '${CO}', 'AE', 'Fictional', 'One', '2024-01-01', 'Technician'), ('${E.b}', null, 'PK-2', '${CO}', 'AE', 'Fictional', 'Two', '2024-01-01', 'Technician');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status) values ('${RUN}', '${CO}', 1, 2031, '${U.fin}', 'draft');
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency) values ('${RUN}', '${E.a}', 'basic_salary', 5000, 'AED');
      insert into reimbursement_claims (id, employee_id, currency) values ('${CLAIM}', '${E.a}', 'AED');
      insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${CLAIM}', 1, current_date, 'travel', 10);
      insert into assets (id, company_id, asset_tag, category, status) values ('${AS.one}', '${CO}', 'PK-A1', 'laptop', 'issued'), ('${AS.two}', '${CO}', 'PK-A2', 'phone', 'issued');
      insert into asset_assignments (asset_id, employee_id, issued_date, issued_by) values ('${AS.one}', '${E.a}', '2026-01-01', '${U.hr}');
      insert into asset_assignments (asset_id, employee_id, issued_date, returned_date, issued_by) values ('${AS.one}', '${E.b}', '2025-01-01', '2025-06-01', '${U.hr}');
    `);
    beforePolicies = await policies();
    beforeCounts = await counts();
  }, 180_000);
  afterAll(async () => { await db.teardown(); });

  it("preflight BEFORE the migration: row 1 OK (row 56 installed), row 2 OK (no duplicate open assignments), kinds are check/information, 'not yet' installed", async () => {
    const rows = await q(pack("r2ses_00_preflight_readonly.sql"));
    expect(rows.map((r) => r.kind)).toEqual(["check", "check", "check", "information", "information", "information"]);
    expect(rows.filter((r) => r.kind === "check").map((r) => r.result)).toEqual(["OK", "OK", "OK"]);
    expect(rows.find((r) => r.row_no === 6)!.result).toBe("not yet");
    expect((await verify()).filter((r) => r.kind === "check" && r.result === "OK").length).toBeLessThan(8);   // the verifier FAILS before the migration (it detects absence)
  });

  it("a duplicate open assignment STOPS the migration with a clear message and changes nothing; preflight row 2 reports it", async () => {
    await q(`insert into asset_assignments (id, asset_id, employee_id, issued_date, issued_by) values ('${id()}', '${AS.one}', '${E.b}', '2026-02-01', '${U.hr}')`);
    expect((await q(pack("r2ses_00_preflight_readonly.sql"))).find((r) => r.row_no === 2)!.result).toBe("FAIL: 1");
    await expect(db.applyMigration(FIX)).rejects.toThrow(/more than one open assignment.*Nothing was changed/);
    expect(await policies()).toEqual(beforePolicies);
    expect((await guardObjects()).triggers).toBe(0);
    await q(`update asset_assignments set returned_date = '2026-02-02' where employee_id = '${E.b}' and returned_date is null`);
  });

  it("populated upgrade: existing runs, lines, claims, approvals and assignments are preserved; the verifier reports every check OK; re-applying is idempotent", async () => {
    await db.applyMigration(FIX);
    expect(await counts()).toEqual({ ...beforeCounts, assigns: Number(beforeCounts.assigns) + 1 });   // +1 = the returned duplicate fixture from the previous test
    const v = await verify();
    expect(v.filter((r) => r.kind === "check").map((r) => r.result)).toEqual(Array(9).fill("OK"));
    expect(v.filter((r) => r.kind === "information")).toHaveLength(1);
    const once = await policies();
    await db.applyMigration(FIX);
    expect(await policies()).toEqual(once);
    expect(await guardObjects()).toMatchObject({ triggers: 5, guard_fns: 3, idx: 1 });
    expect((await verify()).filter((r) => r.kind === "check").every((r) => r.result === "OK")).toBe(true);
    expect((await q(pack("r2ses_00_preflight_readonly.sql"))).find((r) => r.row_no === 6)!.result).toMatch(/^yes/);
  });

  it("the migration refuses to run without row 56 (pay_session_active missing) and says so", async () => {
    const other = new RlsTestDatabase();
    await other.setupBefore("20270120000100_compensation_active_session.sql");
    try {
      const sql = readFileSync(path.resolve(__dirname, "../../../supabase/migrations", FIX), "utf8");
      await expect(other.seed(sql)).rejects.toThrow(/Install 20270120000100.*first/);
    } finally { await other.teardown(); }
  });

  it("rollback: original asset policies restored EXACTLY, payroll restrictive policies gone, no guard trigger/function/index left, no function calls a dropped helper, no row changed; safe twice", async () => {
    await db.seed(pack("r2ses_90_rollback.sql"));
    await db.seed(pack("r2ses_90_rollback.sql"));
    expect(await policies()).toEqual(beforePolicies);
    expect(await guardObjects()).toEqual({ triggers: 0, guard_fns: 0, idx: 0, callers: 0 });
    expect(await counts()).toEqual({ ...beforeCounts, assigns: Number(beforeCounts.assigns) + 1 });
    expect(await q(`select 1 from pg_proc where proname = 'pay_session_active'`)).toHaveLength(1);   // row 56's helper is not touched
    const emergency = await db.asUserCommit(U.hr, async (c) => (await c(`update payroll_export_runs set status = status where id = '${RUN}' returning id`)).rows);   // HR reads but never manages: 0 rows, not an error
    expect(emergency).toEqual([]);
  });

  it("recovery: after the rollback, re-applying the migration restores every protection and the verifier is all OK again", async () => {
    await db.applyMigration(FIX);
    expect((await verify()).filter((r) => r.kind === "check").every((r) => r.result === "OK")).toBe(true);
    expect(await guardObjects()).toMatchObject({ triggers: 5, guard_fns: 3, idx: 1 });
    expect(await counts()).toEqual({ ...beforeCounts, assigns: Number(beforeCounts.assigns) + 1 });
  });

  it("the actual unique index asset_assignments_one_open: unique, valid, ready, ONE key column asset_id, predicate returned_date is null (catalog read, not the migration text)", async () => {
    const d = (await q(`select i.indisunique, i.indisvalid, i.indisready, i.indnkeyatts::int nkey, i.indnatts::int natts,
        (select a.attname from pg_attribute a where a.attrelid = i.indrelid and a.attnum = i.indkey[0]) col0, pg_get_expr(i.indpred, i.indrelid) pred, pg_get_indexdef(i.indexrelid) def, i.indrelid::regclass::text tbl
      from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = 'asset_assignments_one_open'`))[0]!;
    expect(d).toMatchObject({ indisunique: true, indisvalid: true, indisready: true, nkey: 1, natts: 1, col0: "asset_id", tbl: "asset_assignments" });
    expect(String(d.pred).replace(/[()\s]/g, "").toLowerCase()).toBe("returned_dateisnull");
    expect(d.def).toMatch(/CREATE UNIQUE INDEX asset_assignments_one_open ON public\.asset_assignments USING btree \(asset_id\) WHERE \(returned_date IS NULL\)/);
    // behaviour matches the definition: a second OPEN row for an asset is refused, a returned row plus a new open one is fine, another asset is independent
    await expect(db.seed(`insert into asset_assignments (asset_id, employee_id, issued_date, issued_by) values ('${AS.one}', '${E.b}', '2026-03-01', '${U.hr}')`)).rejects.toThrow(/asset_assignments_one_open/);
    await db.seed(`insert into asset_assignments (asset_id, employee_id, issued_date, issued_by) values ('${AS.two}', '${E.b}', '2026-03-01', '${U.hr}')`);
    await db.seed(`delete from asset_assignments where asset_id = '${AS.two}'`);
  });
});
