import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// HR Batch 1, row 96 part A: the owner pack rehearsed on disposable databases, in the order the owner runs it:
// preflight, install, install again, verify, a failure case, forward recovery (twice), restore. Fictional data only.
const FIX = "20270126000800_hr_settlement_payroll_claims.sql";
const MANUAL_SQL = path.resolve(import.meta.dirname, "../../../supabase/manual-sql");
const pack = (name: string) => readFileSync(path.join(MANUAL_SQL, name), "utf8");
const GRANTS = readFileSync(path.resolve(import.meta.dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");

type Row = { row: number; check?: string; item?: string; result: string; detail: string };

describe("row 96 part A owner pack", () => {
  const db = new RlsTestDatabase();
  const early = new RlsTestDatabase();
  const run = async (name: string) => (await db.seed(pack(name))).rows as Row[];
  afterAll(async () => { await db.teardown(); await early.teardown(); });

  const CO = randomUUID();
  const U = { hr: randomUUID(), fin: randomUUID(), ceo: randomUUID() };
  const EMP = randomUUID();
  const as = async (user: string, sql: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(sql, params))).rows[0] as Record<string, any>;

  it("preflight before the migration: NOT INSTALLED, and it changes nothing", async () => {
    await db.setupBefore(FIX, { supabaseDefaults: true });
    const before = (await db.seed(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'`)).rows[0];
    const rows = await run("hrb1_r96a_00_preflight_readonly.sql");
    expect(rows[0]).toMatchObject({ row: 1, result: "OK: NOT INSTALLED" });
    expect(rows).toHaveLength(4);
    expect((await db.seed(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'`)).rows[0]).toEqual(before);
    await expect(run("hrb1_r96a_90_forward_recovery.sql")).rejects.toThrow(/not fully installed/);
    await db.seed("rollback").catch(() => undefined);
  }, 240_000);

  it("install, install again, preflight says INSTALLED, every verify row passes (with the default API privileges a real project has)", async () => {
    await db.applyMigration(FIX);
    await db.applyMigration(FIX);
    expect((await run("hrb1_r96a_00_preflight_readonly.sql"))[0]).toMatchObject({ result: "OK: INSTALLED", detail: "2 of 2 tables, 18 of 18 functions" });
    const rows = await run("hrb1_r96a_20_verify_readonly.sql");
    expect(rows).toHaveLength(11);
    expect(rows.filter((r) => r.result !== "PASS")).toEqual([]);
  });

  it("verify still passes with real statements saved by three people", async () => {
    await db.seed(GRANTS);
    await db.applyMigration(FIX);
    await db.seed(`
      insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Pack Co LLC', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO}'), ('${U.fin}', 'finance', '${CO}'), ('${U.ceo}', 'ceo', '${CO}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, termination_date, employment_status) values ('${EMP}', 'PK1', '${CO}', 'AE', 'Fic', 'Leaver', '2018-01-01', '2026-01-01', 'terminated');
      insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${EMP}', '2018-01-01', 9000, 'AED', '${U.hr}');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${EMP}', 'annual', '2026-01-01', 'accrual', 240, '${U.hr}');
    `);
    const rec = (component: string, applies: boolean) => as(U.hr, `select settlement_method_validation_record($1, 'AE', $2, $3, 'rule v1', 'Fictional regime', 'Basic pay only', 30, '2020-01-01', 'Worked example FIC-01', 'Fictional Local Reviewer', '2026-01-05')`, [CO, component, applies]);
    await rec("exit_leave", true);
    await rec("end_of_service_benefit", false);
    const fp = (await as(U.hr, `select final_settlement_view($1) as v`, [EMP])).v.live.fingerprint;
    const s = (await as(U.hr, `select final_settlement_save($1, $2, 'Reconciled against the leave record.') as v`, [EMP, fp])).v;
    await as(U.fin, `select final_settlement_finance_check($1, null)`, [s.id]);
    expect((await as(U.ceo, `select final_settlement_approve($1) as v`, [s.id])).v).toMatchObject({ status: "approved", total_amount: 72000 }); // 240 days x 9000 / 30
    expect((await run("hrb1_r96a_20_verify_readonly.sql")).filter((r) => r.result !== "PASS")).toEqual([]);
  });

  it("failure cases: a direct table grant and an open helper are reported as FAIL with the detail", async () => {
    await db.seed(`grant select on public.final_settlement_statements to authenticated; grant execute on function public.fss_collect(uuid) to authenticated;`);
    const rows = await run("hrb1_r96a_20_verify_readonly.sql");
    expect(rows.filter((r) => r.result !== "PASS").map((r) => r.row)).toEqual([2, 6]);
    expect(rows[1]!.detail).toContain("authenticated SELECT on final_settlement_statements");
    expect(rows[5]!.detail).toBe("fss_collect");
    // Installing the migration again puts both right.
    await db.applyMigration(FIX);
    expect((await run("hrb1_r96a_20_verify_readonly.sql")).filter((r) => r.result !== "PASS")).toEqual([]);
  });

  it("forward recovery closes the seven functions, keeps every saved row, is safe to run twice, and the migration restores access", async () => {
    const saved = (await db.seed(`select (select count(*)::int from final_settlement_statements) as s, (select count(*)::int from settlement_method_validations) as v`)).rows[0];
    expect(saved).toEqual({ s: 1, v: 2 });
    await run("hrb1_r96a_90_forward_recovery.sql");
    await run("hrb1_r96a_90_forward_recovery.sql");
    await expect(as(U.hr, `select final_settlement_view($1)`, [EMP])).rejects.toThrow(/permission denied for function final_settlement_view/);
    await expect(as(U.ceo, `select final_settlement_reopen($1, 'x')`, [randomUUID()])).rejects.toThrow(/permission denied/);
    const rows = await run("hrb1_r96a_20_verify_readonly.sql");
    expect(rows.filter((r) => r.result !== "PASS").map((r) => r.row)).toEqual([5]);
    expect(rows[4]!.detail).toBe("0 of 7 open to signed-in people");
    expect((await db.seed(`select (select count(*)::int from final_settlement_statements) as s, (select count(*)::int from settlement_method_validations) as v`)).rows[0]).toEqual(saved);
    expect((await run("hrb1_r96a_00_preflight_readonly.sql"))[0]).toMatchObject({ result: "OK: INSTALLED" });
    await db.applyMigration(FIX);
    expect((await run("hrb1_r96a_20_verify_readonly.sql")).filter((r) => r.result !== "PASS")).toEqual([]);
    expect((await as(U.hr, `select final_settlement_view($1) as v`, [EMP])).v.versions).toHaveLength(1);
  });

  it("a database without the prerequisites: preflight says STOP, and the migration refuses and creates nothing", async () => {
    await early.setupBefore("20270123000900_leave_balance_confirmation.sql");
    const rows = (await early.seed(pack("hrb1_r96a_00_preflight_readonly.sql"))).rows as Row[];
    expect(rows[0]!.result).toBe("STOP: PREREQUISITE MISSING");
    expect(rows[0]!.detail).toContain("leave_balance_confirmations");
    await expect(early.applyMigration(FIX)).rejects.toThrow(/needs the migrations up to 20270126000200/);
    await early.seed("rollback").catch(() => undefined);
    expect((await early.seed(`select to_regclass('public.final_settlement_statements') as t, to_regprocedure('public.final_settlement_view(uuid)') as f`)).rows[0]).toEqual({ t: null, f: null });
  }, 240_000);
});
