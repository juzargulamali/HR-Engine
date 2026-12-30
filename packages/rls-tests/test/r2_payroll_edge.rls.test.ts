import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE, ALSO_HR_ADMIN, payrollDecideSql } from "../src/payrollFixtures";

// Payroll edge checks (fictional data): (1) a leave entry recorded AFTER a draft was generated; (2) a legacy edited quantity on an automatic encashment line.
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const HOLD = "20270122000500_payroll_encashment_hold.sql";
const id = () => randomUUID();
const CO = id(), CO_B = id();
const U = { fin: id(), finB: id(), hr: id(), hrB: id(), ceo: id() };
const E = { a: id(), nocomp: id(), b: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let n = 0;

describe("payroll edge checks", () => {
  let db = new RlsTestDatabase();
  const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const attempt = async (uid: string, sql: string) => {
    try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0 }; }
    catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };
  const run = async (company = CO, month?: number) => { const r = id(); n += 1; const m = month ?? 1 + (n % 12); const y = month === undefined ? 2050 + Math.floor(n / 12) : 2100 + n; await admin(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status) values ('${r}', '${company}', ${m}, ${y}, '${U.fin}', 'draft')`); return { r, m, y }; };
  const gen = (uid: string, r: string) => attempt(uid, `select count(*) from generate_payroll_export_lines('${r}')`);
  // HR Batch 1 (20270126000600, Session A F3): a signed-in HR Admin can no longer insert a leave ledger entry directly, so the encashment entry these payroll
  // checks need is written the way a trusted writer writes it (table owner, created_by naming the HR person). What is tested here (payroll holds) is unchanged.
  const hrEntry = async (emp: string, y: number, m: number, days = 3, uid = U.hr) => { await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '${y}-${String(m).padStart(2, "0")}-12', 'encashment', ${days}, '${uid}')`); return { ok: true as const, rowCount: 1 }; };
  const enc = (r: string) => admin(`select amount::float8 a, is_manual m, source_reference_type s from payroll_export_lines where run_id = '${r}' and component_code = 'leave_encashment'`);
  const status = async (r: string) => (await admin(`select status, sent_at::text from payroll_export_runs where id = '${r}'`))[0]!;
  const seedBase = `
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO_B}', 'Fictional Birch LLC', 'AE', 'AED');
    insert into auth.users (id, email) values ${Object.values(U).map((u, i) => `('${u}', 'pe${i}@example.invalid')`).join(",")};
    insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO}'), ('${U.finB}', 'finance', '${CO_B}'), ('${U.hr}', 'hr_admin', '${CO}'), ('${U.hrB}', 'hr_admin', '${CO_B}'), ('${U.ceo}', 'ceo', '${CO}');
    ${ALSO_HR_ADMIN(U.fin, CO)}   -- (payroll roles, row 96 B10) the person who submits is an HR Admin; this Finance person holds both roles so the direct status writes below reach the holds this file proves
    insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
      ('${E.a}', 'PE-1', '${CO}', 'AE', 'Fictional', 'One', '2024-01-01', 'Technician'), ('${E.nocomp}', 'PE-2', '${CO}', 'AE', 'Fictional', 'Two', '2024-01-01', 'Technician'), ('${E.b}', 'PE-3', '${CO_B}', 'AE', 'Fictional', 'Three', '2024-01-01', 'Technician');
    insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${E.a}', '2024-01-01', 6000, '{}', 'AED', '${U.fin}'), ('${E.b}', '2024-01-01', 5000, '{}', 'AED', '${U.finB}');`;

  describe("AFTER (current schema)", () => {
    beforeAll(async () => { db = new RlsTestDatabase(); await db.setup(); await admin(seedBase); await db.seed(RECORD_PAID_BEFORE); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("a leave entry recorded after generation: submission is refused, nothing advances; re-check adds the line exactly once and the run stays held; no duplicate on repeat", async () => {
      const { r, y, m } = await run();
      expect(await gen(U.fin, r)).toMatchObject({ ok: true });
      expect(await enc(r)).toHaveLength(0);
      expect(await hrEntry(E.a, y, m)).toMatchObject({ ok: true, rowCount: 1 });
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/recorded after the run was generated/i) });
      expect(await status(r)).toMatchObject({ status: "draft" });
      expect(await admin(`select count(*)::int c from approvals where entity_id = '${r}'`)).toEqual([{ c: 0 }]);
      expect(await gen(U.fin, r)).toMatchObject({ ok: true });
      expect(await gen(U.fin, r)).toMatchObject({ ok: true });
      expect(await enc(r)).toEqual([{ a: 3, m: false, s: "leave_ledger" }]);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/leave encashment recorded in days/i) });
      expect(await admin(`select count(*)::int c from leave_ledger where employee_id = '${E.a}' and entry_type = 'encashment' and txn_date between '${y}-${String(m).padStart(2, "0")}-01' and '${y}-${String(m).padStart(2, "0")}-28'`)).toEqual([{ c: 1 }]);
    });

    it("positive approval and mark-sent are also refused for a run missing an eligible source (in-flight rows are not rewritten)", async () => {
      const { r, y, m } = await run();
      await gen(U.fin, r);
      const wf = (await admin(`select id from approval_workflows where company_id = '${CO}' and entity_type = 'payroll_export_run'`))[0]!.id;
      await admin(`update payroll_export_runs set status = 'pending_approval' where id = '${r}'`);
      await admin(`insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id) values ('payroll_export_run', '${r}', '${wf}', 2, '${U.ceo}')`);   // the executive step (step 2 of the payroll route)
      await hrEntry(E.a, y, m);
      const ap = (await admin(`select id from approvals where entity_id = '${r}'`))[0]!.id;
      expect(await attempt(U.ceo, await payrollDecideSql(db, ap, "approved", "ok"))).toMatchObject({ ok: false, code: "23514" });
      expect(await admin(`select decision from approvals where id = '${ap}'`)).toEqual([{ decision: "pending" }]);
      expect(await status(r)).toMatchObject({ status: "pending_approval" });
      const r2 = (await run()); await gen(U.fin, r2.r); await hrEntry(E.a, r2.y, r2.m);
      await admin(`update payroll_export_runs set status = 'approved' where id = '${r2.r}'`);
      expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = '${r2.r}'`)).toMatchObject({ ok: false, code: "23514" });
      expect((await status(r2.r)).sent_at).toBeNull();
      // rejection still works
      expect(await attempt(U.ceo, await payrollDecideSql(db, ap, "rejected", "Fictional: the source is missing"))).toMatchObject({ ok: true });
    });

    it("normal runs are not blocked: other company, other month, source already represented, employee without current compensation, rejected run alone, no encashment at all", async () => {
      // different company: Birch entry does not block Aurora's run and vice versa
      const a = await run(CO); await gen(U.fin, a.r);
      const b = await run(CO_B); await gen(U.finB, b.r); await hrEntry(E.b, b.y, b.m, 2, U.hrB);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${a.r}'`)).toMatchObject({ ok: true, rowCount: 1 });
      // other month: an entry in a different month does not matter
      const c = await run(CO, 1); await gen(U.fin, c.r);
      await hrEntry(E.a, c.y, 3);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${c.r}'`)).toMatchObject({ ok: true, rowCount: 1 });
      // employee with no current compensation: the generator would not produce a line, so it does not block
      const d = await run(CO); await gen(U.fin, d.r);
      await hrEntry(E.nocomp, d.y, d.m);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${d.r}'`)).toMatchObject({ ok: true, rowCount: 1 });
      // source already represented on another run's line: not missing here
      const e = await run(CO); await gen(U.fin, e.r); await hrEntry(E.a, e.y, e.m);
      const src = (await admin(`select id from leave_ledger where employee_id = '${E.a}' and txn_date = '${e.y}-${String(e.m).padStart(2, "0")}-12'`))[0]!.id;
      const other = await run(CO, e.m === 12 ? 11 : e.m + 1);
      await admin(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, is_manual, source_reference_type, source_reference_id, created_by) values ('${other.r}', '${E.a}', 'leave_encashment', 3, 'AED', false, 'leave_ledger', '${src}', '${U.fin}')`);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${e.r}'`)).toMatchObject({ ok: true, rowCount: 1 });
      // a rejected run that released its source does not block a different valid run of another month
      const rej = await run(CO, 2); await hrEntry(E.a, rej.y, 2); await gen(U.fin, rej.r);
      await admin(`delete from payroll_export_lines where run_id = '${rej.r}'`); await admin(`update payroll_export_runs set status = 'rejected' where id = '${rej.r}'`);
      const ok = await run(CO, 4); await gen(U.fin, ok.r);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${ok.r}'`)).toMatchObject({ ok: true, rowCount: 1 });
      // a rejected run is itself not advanced by anyone (no transition from rejected is attempted here); no privileged detail is returned by the guard message
      const probe = await run(CO); await gen(U.fin, probe.r); await hrEntry(E.a, probe.y, probe.m);
      const refused = await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${probe.r}'`);
      expect(refused.ok).toBe(false);
      expect(JSON.stringify(refused)).not.toMatch(/Fictional|PE-1|example\.invalid|\b3\b days/);
    });

    it("the helper is not callable by signed-in users", async () => {
      const { r } = await run();
      expect(await attempt(U.fin, `select payroll_run_has_missing_encashment('${r}')`)).toMatchObject({ ok: false, code: "42501" });
    });

    it("legacy edit: signed-in sessions cannot change the amount or manual flag of an automatic encashment line (draft); unrelated manual lines still edit", async () => {
      const { r, y, m } = await run(); await hrEntry(E.a, y, m); await gen(U.fin, r);
      expect(await attempt(U.fin, `update payroll_export_lines set amount = 250, is_manual = true where run_id = '${r}' and component_code = 'leave_encashment'`)).toMatchObject({ ok: false, code: "23514" });
      expect(await enc(r)).toEqual([{ a: 3, m: false, s: "leave_ledger" }]);
      expect(await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values ('${r}', '${E.a}', 'bonus', 3, 'AED', 'Genuine bonus', true, '${U.fin}')`)).toMatchObject({ ok: true });
      expect(await attempt(U.fin, `update payroll_export_lines set amount = 4, is_manual = true where run_id = '${r}' and component_code = 'bonus'`)).toMatchObject({ ok: true, rowCount: 1 });
      expect(await admin(`select amount_days::float8 d from leave_ledger where employee_id = '${E.a}' and txn_date = '${y}-${String(m).padStart(2, "0")}-12'`)).toEqual([{ d: 3 }]);
    });

    it("a legacy edited line (created before this change) keeps its marker, manual flag and stored value; the hold still applies and nothing rewrites it", async () => {
      const { r, y, m } = await run(); await hrEntry(E.a, y, m); await gen(U.fin, r);
      await admin(`update payroll_export_lines set amount = 250, is_manual = true where run_id = '${r}' and component_code = 'leave_encashment'`);   // trusted path = how a legacy row looks
      expect(await gen(U.fin, r)).toMatchObject({ ok: true });
      expect(await enc(r)).toEqual([{ a: 250, m: true, s: "leave_ledger" }]);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`)).toMatchObject({ ok: false, code: "23514" });
      expect(await admin(`select amount_days::float8 d from leave_ledger where employee_id = '${E.a}' and txn_date = '${y}-${String(m).padStart(2, "0")}-12'`)).toEqual([{ d: 3 }]);
    });
  });

  describe("UPGRADE from the previous schema (source present, line missing; legacy edited line)", () => {
    beforeAll(async () => { db = new RlsTestDatabase(); await db.setupBefore(HOLD); await db.seed(GRANTS); await db.applyMigration(STAGE_C); await admin(seedBase); await db.seed(RECORD_PAID_BEFORE); }, 180_000);
    afterAll(async () => { await db.teardown(); });
    it("in-flight rows are not rewritten by the migration; afterwards the late source blocks advancing, re-check adds it exactly once, and the legacy edited value stays as stored", async () => {
      const miss = await run(); await gen(U.fin, miss.r); await hrEntry(E.a, miss.y, miss.m);
      const legacy = await run(); await hrEntry(E.a, legacy.y, legacy.m); await gen(U.fin, legacy.r);
      await admin(`update payroll_export_lines set amount = 250, is_manual = true where run_id = '${legacy.r}' and component_code = 'leave_encashment'`);
      const fp = async () => (await admin(`select (select md5(string_agg(id::text||status||coalesce(sent_at::text,''), ',' order by id)) from payroll_export_runs) runs, (select md5(string_agg(id::text||component_code||amount::text||is_manual::text, ',' order by id)) from payroll_export_lines) lines, (select md5(string_agg(id::text||amount_days::text, ',' order by id)) from leave_ledger) ledger`))[0]!;
      const before = await fp();
      await db.applyMigration(HOLD);
      expect(await fp()).toEqual(before);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${miss.r}'`)).toMatchObject({ ok: false, code: "23514" });
      expect(await gen(U.fin, miss.r)).toMatchObject({ ok: true });
      expect(await gen(U.fin, miss.r)).toMatchObject({ ok: true });
      expect(await enc(miss.r)).toEqual([{ a: 3, m: false, s: "leave_ledger" }]);
      expect(await enc(legacy.r)).toEqual([{ a: 250, m: true, s: "leave_ledger" }]);
      expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${legacy.r}'`)).toMatchObject({ ok: false, code: "23514" });
    });
  });
});
