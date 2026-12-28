import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Rows 109-111 and their owner packs: upgrade from row 108, rerun safety, back-out unused and refused once used, and the three countries. Fictional data only.
const FILES = ["20270126002100_hr_internship_terms_and_transitions.sql", "20270126002200_hr_internship_payroll_leave_and_balance_figure.sql", "20270126002300_hr_reports_and_payroll_statement_release.sql"];
const pack = (name: string) => readFileSync(path.resolve(__dirname, "../../../supabase/manual-sql", `${name}.sql`), "utf8");
type Json = Record<string, any>;

describe("rows 109-111: upgrade, rerun, back-out and countries", () => {
  const db = new RlsTestDatabase();
  const HR = randomUUID();
  const countries = [["AE", "AED"], ["SA", "SAR"], ["PL", "PLN"]] as const;
  const co: Record<string, string> = { AE: randomUUID(), SA: randomUUID(), PL: randomUUID() };
  const sup: Record<string, string> = { AE: randomUUID(), SA: randomUUID(), PL: randomUUID() };
  const run = async (sql: string) => (await db.seed(sql)).rows as Json[];
  const rpc = async (expr: string, params: unknown[] = []) => ((await db.asUserCommit(HR, (q) => q(`select ${expr} as v`, params))).rows[0] as Json).v as Json;
  const preservation = async () => run(pack("batch4_i_and_r_05_preservation_readonly").replace(/^begin read only;|commit;\s*$/gm, ""));
  let before: Json[] = [];

  beforeAll(async () => {
    await db.setupBefore(FILES[0]!, { supabaseDefaults: true });
    await db.seed(`
      insert into auth.users (id, email) values ('${HR}', 'hr@example.test');
      update profiles set is_active = true, account_status = 'active' where id = '${HR}';
      insert into countries (code, name, default_currency) values ${countries.map(([c, cur]) => `('${c}', '${c}', '${cur}')`).join(",")} on conflict do nothing;
      insert into user_roles (user_id, role) values ('${HR}', 'hr_admin');
      ${countries.map(([c, cur]) => `insert into companies (id, legal_name, country_code, default_currency) values ('${co[c]}', 'Fictional ${c} Co', '${c}', '${cur}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${sup[c]}', 'S-${c}', '${co[c]}', '${c}', 'Super', '${c}', '2022-01-01');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${sup[c]}', 'annual', '2026-01-01', 'accrual', 6, '${HR}');`).join("\n")}`);
    // records as row 108 leaves them: a rehired person with the earlier period kept and its balance not yet separated, leave cut short, and pay lines
    await db.seed(`set session_replication_role = replica;
      insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, rehired_at, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status)
        values ('${sup.AE}', '${co.AE}', 1, '2022-01-01', '2025-12-31', '2026-02-01', 'Fictional return', '${HR}', '2026-02-01 08:00+00', 6, 0, 'payment_not_tracked');
      insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, reason, returned_last_day, returned_half) values ('${sup.AE}', 'annual', '2026-03-02', '2026-03-06', 5, 'approved', 'Fictional', '2026-03-04', true);
      set session_replication_role = origin;`);
    // the private-column restriction goes on where the install ledger puts it (row 55c, before these rows), never re-applied afterwards
    await db.applyMigration("20270119000300_employee_private_columns_restrict.sql");
    before = await preservation();
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("installs on row 108, moves no figure, verifies, and can be run twice", async () => {
    for (const f of FILES) await db.applyMigration(f);
    expect(await preservation()).toEqual(before);
    for (const f of FILES) await db.applyMigration(f);
    expect(await preservation()).toEqual(before);
    const verify = pack("batch4_i_and_r_20_verify_readonly").replace(/^--.*$|^begin read only;|commit;\s*$/gm, "").split(";")[0]!;
    expect(Object.values((await run(verify))[0]!).every((v) => v === true)).toBe(true);
  }, 240_000);

  it("row 55c stays complete with the new column restricted, and only HR gets the entitlement start", async () => {
    const verdict = async () => ((await run(pack("privbd_20_verify_readonly")))[0] as Json).result as string;
    expect(await verdict()).toMatch(/^COMPLETE/);
    await expect(db.asUserCommit(HR, (q) => q("select employment_start_date from employees limit 1"))).rejects.toThrow(/permission denied/);
    await expect(db.asUserCommit(HR, (q) => q("select * from ic_entitlement_exceptions()"))).resolves.toBeDefined();
    await db.seed("grant select (employment_start_date) on employees to authenticated");
    expect(await verdict()).toMatch(/^BROKEN/); // a grant on the new column is a failure, not an excused extra
    await db.seed("revoke select (employment_start_date) on employees from authenticated");
  });

  it("row 108's back-out refuses, changing nothing, while 109, 109 to 110, or 109 to 111 are installed", async () => {
    const definitions = async () => run("select p.oid::regprocedure::text as f, md5(p.prosrc) as h from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1");
    const refuses = async (rows: string) => {
      const was = [await definitions(), await preservation()];
      await expect(db.seed(pack("hrb4_108_90_rollback"))).rejects.toThrow(new RegExp(`cannot be backed out while row ${rows} is installed`));
      await db.seed("rollback");
      expect([await definitions(), await preservation()]).toEqual(was);
    };
    await refuses("109, 110, 111");
    await db.seed(pack("batch4_reports_90_rollback"));
    await refuses("109, 110");
    await db.seed(pack("batch4_internship_pay_90_rollback"));
    await refuses("109");
    await db.seed(pack("batch4_internship_90_rollback"));
    await expect(db.seed(pack("hrb4_108_90_rollback"))).rejects.toThrow(/has records that depend on it/); // the used-record protection is unchanged
    await db.seed("rollback");
    for (const f of FILES) await db.applyMigration(f);
  }, 240_000);

  it("backs out while unused, leaving earlier figures, and installs again", async () => {
    for (const name of ["batch4_reports_90_rollback", "batch4_internship_pay_90_rollback", "batch4_internship_90_rollback"]) await db.seed(pack(name));
    expect(await preservation()).toEqual(before);
    expect((await run(`select to_regprocedure('public.rpt_options()') is null as a, to_regprocedure('public.lc_state_old_balance(uuid,text,numeric,numeric)') is null as b, to_regprocedure('public.ic_view(uuid)') is null as c`))[0]).toEqual({ a: true, b: true, c: true });
    for (const f of FILES) await db.applyMigration(f);
  }, 240_000);

  it("an unpaid and a paid intern work in the UAE, Saudi Arabia and Poland, in their own currency", async () => {
    for (const [c, cur] of countries) {
      const e = randomUUID();
      await db.asUserCommit(HR, (q) => q(`insert into employees (id, company_id, country_code, first_name, last_name, hire_date, employment_type, manager_id) values ($1,$2,$3,'Intern',$3,current_date - 40,'intern',$4)`, [e, co[c], c, sup[c]]));
      await rpc(`ic_register($1, current_date - 40, current_date + 40, true, 'full_time')`, [e]);
      await db.asUserCommit(HR, (q) => q(`insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ($1, current_date - 40, 1000, $2, $3)`, [e, cur, HR]));
      expect(Number((await run(`select lbc_entitlement_to_date('${e}', current_date) as n`))[0]!.n)).toBe(0);
      const r = (await db.asUserCommit(HR, (q) => q(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ($1, extract(month from current_date)::int, extract(year from current_date)::int, $2) returning id`, [co[c], HR]))).rows[0] as Json;
      await db.asUserCommit(HR, (q) => q(`select count(*) from generate_payroll_export_lines($1)`, [r.id]));
      expect(await run(`select pay_category, currency, amount::int as a from payroll_export_lines where run_id = '${r.id}' and employee_id = '${e}'`)).toEqual([{ pay_category: "stipend", currency: cur, a: 1000 }]);
    }
  });

  it("refuses every back-out once used, changing nothing", async () => {
    await rpc(`rpt_log_download('leave', null, current_date, current_date, 'csv', 1)`);
    for (const name of ["batch4_reports_90_rollback", "batch4_internship_pay_90_rollback", "batch4_internship_90_rollback"]) {
      await expect(db.seed(pack(name))).rejects.toThrow(/cannot be backed out/);
      await db.seed("rollback").catch(() => undefined);
    }
    expect((await run(`select count(*)::int as n from internship_terms`))[0]!.n).toBe(3);
    expect((await run(`select to_regprocedure('public.rpt_options()') is not null as a`))[0]!.a).toBe(true);
  });
});
