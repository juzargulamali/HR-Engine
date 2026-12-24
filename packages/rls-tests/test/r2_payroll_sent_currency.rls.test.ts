import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { decidePayrollStep } from "../src/payrollFixtures";
import path from "node:path";
import { readFileSync } from "node:fs";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";

// Round 2 (payroll): can a payroll run be marked SENT before it is approved? Policy payroll_runs_update_finance (20260929000000:758) lets an active Finance user update any column,
// including sent_at, on a draft/submitted run; markPayrollSent in the web action did the same. BEFORE = current schema (the defect is reproduced); AFTER = current schema + the proposal.
// Fictional data only.
const id = () => randomUUID();
const CO = id();
const U = { fin: id(), finB: id(), ceo: id(), hr: id() };
const CO_B = id();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let period = 0;

function suite(patched: boolean) {
  describe(`payroll sent_at (${patched ? "AFTER: proposal applied" : "BEFORE: current schema"})`, () => {
    const db = new RlsTestDatabase();
    const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
    const attempt = async (uid: string | null, sql: string) => {
      try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0 }; }
      catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
    };
    const newRun = async (status: string, sentAt: string | null = null) => {
      const r = id(); period += 1;
      await admin(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status, sent_at) values ('${r}', '${CO}', ${1 + (period % 12)}, ${2030 + Math.floor(period / 12)}, '${U.hr}', '${status}', ${sentAt ? `'${sentAt}'` : "null"})`);
      return r;
    };
    // (payroll roles, row 96 B10) HR prepares the run (generated_by above); a payroll decision is prepared and then made, as the app does.
    const decide = async (uid: string, step: string, comment: string) => {
      try { await decidePayrollStep(db, uid, step, "approved", comment); return { ok: true as const }; }
      catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
    };
    const stored = async (run: string) => (await admin(`select status, sent_at::text from payroll_export_runs where id = '${run}'`))[0]!;

    beforeAll(async () => {
      if (patched) await db.setup(); else { await db.setupBefore("20270122000400_payroll_sent_requires_approved.sql"); await db.seed(GRANTS); await db.applyMigration(STAGE_C); }
      await db.seed(`
        insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
        insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO_B}', 'Fictional Birch LLC', 'AE', 'AED');
        insert into auth.users (id, email) values ${Object.values(U).map((u, i) => `('${u}', 'ps${i}@example.invalid')`).join(",")};
        insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO}'), ('${U.finB}', 'finance', '${CO_B}'), ('${U.ceo}', 'ceo', '${CO}'), ('${U.hr}', 'hr_admin', '${CO}');
      `);
    }, 180_000);
    afterAll(async () => { await db.teardown(); });
    beforeEach(async () => { await admin(`update profiles set is_active = true, account_status = 'active'`); });

    it(patched ? "an ACTIVE Finance cannot set sent_at on a draft, submitted or pending run (stored state unchanged)" : "DEFECT: an ACTIVE Finance sets sent_at on a draft and a submitted run directly", async () => {
      for (const status of ["draft", "submitted", "pending_approval", "rejected"]) {
        const r = await newRun(status);
        const res = await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = '${r}'`);
        if (patched) {
          expect(res).toMatchObject({ ok: false, code: "23514" });
          expect((await stored(r)).sent_at).toBeNull();
        } else {
          expect(res).toMatchObject({ ok: true, rowCount: 1 });
          expect((await stored(r)).sent_at).not.toBeNull();   // the run was never approved, yet it is "sent"
        }
        expect((await stored(r)).status).toBe(status);
      }
    });

    it(patched ? "the original sent date is preserved: a second mark-sent or a clearing update is refused" : "DEFECT: the original sent date can be overwritten or cleared", async () => {
      const r = await newRun("approved", "2027-01-05 09:00:00+00");
      const again = await attempt(U.fin, `update payroll_export_runs set sent_at = '2027-02-01 00:00:00+00' where id = '${r}'`);
      const clear = await attempt(U.fin, `update payroll_export_runs set sent_at = null where id = '${r}'`);
      if (patched) {
        expect(again).toMatchObject({ ok: false, code: "23514" });
        expect(clear).toMatchObject({ ok: false, code: "23514" });
        expect((await stored(r)).sent_at).toBe("2027-01-05 09:00:00+00");
      } else {
        expect(again).toMatchObject({ ok: true, rowCount: 1 });
        expect((await stored(r)).sent_at).toBeNull();   // overwritten, then cleared
      }
    });

    it("positive control: an approved run (through the real approval flow) can be marked sent by an ACTIVE Finance, once", async () => {
      const r = await newRun("submitted");
      const wf = (await admin(`select id from approval_workflows where company_id = '${CO}' and entity_type = 'payroll_export_run'`))[0]!.id;
      await admin(`insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id) values ('payroll_export_run', '${r}', '${wf}', 1, '${U.fin}')`);
      const s1 = (await admin(`select id from approvals where entity_id = '${r}' and step_order = 1`))[0]!.id;
      expect(await decide(U.fin, s1, "figures reviewed")).toMatchObject({ ok: true });
      const s2 = (await admin(`select id from approvals where entity_id = '${r}' and step_order = 2`))[0]!.id;
      expect(await decide(U.ceo, s2, "signed off")).toMatchObject({ ok: true });
      expect((await stored(r)).status).toBe("approved");
      expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = '${r}' and sent_at is null`)).toMatchObject({ ok: true, rowCount: 1 });
      const first = (await stored(r)).sent_at;
      expect(first).not.toBeNull();
      const second = await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = '${r}'`);
      if (patched) expect(second).toMatchObject({ ok: false, code: "23514" });
      expect((await stored(r)).sent_at).toBe(patched ? first : (await stored(r)).sent_at);
    });

    it("controls: wrong-company Finance, HR and anon cannot mark sent (0 rows or refused), approved run stays unsent", async () => {
      const r = await newRun("approved");
      for (const u of [U.finB, U.hr, null]) {
        const res = await attempt(u, `update payroll_export_runs set sent_at = now() where id = '${r}'`);
        if (res.ok) expect(res.rowCount).toBe(0); else expect(res.code).toBe("42501");
      }
      expect((await stored(r)).sent_at).toBeNull();
    });

    it("trusted no-JWT path (superuser/cron/SQL editor) is unconstrained: it can set sent_at on any run", async () => {
      const r = await newRun("draft");
      await admin(`update payroll_export_runs set sent_at = now() where id = '${r}'`);
      expect((await stored(r)).sent_at).not.toBeNull();
    });
  });
}
suite(false);
suite(true);

// (D) Report only, no formula change: a leave-encashment ledger entry of N DAYS becomes a payroll line whose amount is N, labelled with the pay currency (20261022000000:167).
describe("leave encashment reaches payroll as days labelled in money (current schema; documents the stored line)", () => {
  const db = new RlsTestDatabase();
  const run = id(), emp = id();
  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.fin}', 'fin@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ('${emp}', 'EN-001', '${CO}', 'AE', 'Fictional', 'Enc', '2024-01-01', 'Technician');
      insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${emp}', '2024-01-01', 6000, '{}', 'AED', '${U.fin}');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '2031-03-10', 'encashment', 3, '${U.fin}');
      insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ('${run}', '${CO}', 3, 2031, '${U.fin}');
    `);
  }, 180_000);
  afterAll(async () => { await db.teardown(); });
  it("3 encashed DAYS are stored as amount 3 in AED (not days x daily rate); salary line is 6000 AED", async () => {
    await db.asUserCommit(U.fin, (q) => q(`select count(*) from generate_payroll_export_lines('${run}')`));
    const rows = (await db.seed(`select component_code, amount::float8 a, currency, source_reference_type from payroll_export_lines where run_id = '${run}' order by 1`)).rows;
    expect(rows).toEqual([
      { component_code: "basic_salary", a: 6000, currency: "AED", source_reference_type: null },
      { component_code: "leave_encashment", a: 3, currency: "AED", source_reference_type: "leave_ledger" }]);
  });
});
