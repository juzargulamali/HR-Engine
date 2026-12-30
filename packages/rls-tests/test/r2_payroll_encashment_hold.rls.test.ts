import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE, ALSO_HR_ADMIN, payrollDecideSql } from "../src/payrollFixtures";
import path from "node:path";
import { readFileSync } from "node:fs";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
// The lead replaces this with the real migration number; afterDb() then becomes db.setup().
const FUTURE_MIGRATION = "20270122000500_payroll_encashment_hold.sql";

// Round 2: a payroll run with an AUTOMATIC leave-encashment line (days stored as "amount") is on hold: no submission, no positive approval at either step, no mark-sent.
// BEFORE = current schema (defect reproduced; r2_payroll_sent_currency D-test keeps its own BEFORE evidence); AFTER = current schema + proposal. Fictional data only.
const id = () => randomUUID();
const CO = id(), CO_B = id();
const U = { fin: id(), finB: id(), ceo: id(), hr: id() };
const EMP = id(), EMP_USD = id();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let period = 0;
const HOLD = /on hold/i;

async function afterDb(db: RlsTestDatabase) { await db.setup(); }

function suite(patched: boolean) {
  describe(`payroll encashment hold (${patched ? "AFTER: proposal applied" : "BEFORE: current schema"})`, () => {
    const db = new RlsTestDatabase();
    const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
    const attempt = async (uid: string | null, sql: string) => {
      try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0 }; }
      catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
    };
    const newRun = async (status = "draft", withEncashment = false) => {
      const r = id(); period += 1;
      const month = 1 + (period % 12), year = 2040 + Math.floor(period / 12);
      await admin(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status) values ('${r}', '${CO}', ${month}, ${year}, '${U.hr}', 'draft')`);   // (payroll roles, row 96 B10) HR prepares the run; Finance checks it
      if (withEncashment) await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${EMP}', 'annual', '${year}-${String(month).padStart(2, "0")}-10', 'encashment', 3, '${U.fin}')`);
      expect(await attempt(U.fin, `select count(*) from generate_payroll_export_lines('${r}')`)).toMatchObject({ ok: true });
      if (status !== "draft") await admin(`update payroll_export_runs set status = '${status}' where id = '${r}'`);   // trusted path
      return r;
    };
    const stored = async (run: string) => (await admin(`select status, sent_at::text from payroll_export_runs where id = '${run}'`))[0]!;
    const approvalsOf = async (run: string) => await admin(`select step_order, decision, decided_at::text from approvals where entity_id = '${run}' order by step_order`);
    const encLines = async (run: string) => await admin(`select amount::float8 a, currency, component_code, source_reference_type, is_manual from payroll_export_lines where run_id = '${run}' and component_code = 'leave_encashment'`);
    const startApproval = async (run: string) => {
      const wf = (await admin(`select id from approval_workflows where company_id = '${CO}' and entity_type = 'payroll_export_run'`))[0]!.id;
      await admin(`insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id) values ('payroll_export_run', '${run}', '${wf}', 1, '${U.fin}')`);
      return (await admin(`select id from approvals where entity_id = '${run}' and step_order = 1`))[0]!.id as string;
    };
    const decide = async (uid: string, approval: string, d: string) => attempt(uid, await payrollDecideSql(db, approval, d, "checked"));

    beforeAll(async () => {
      if (patched) await afterDb(db); else { await db.setupBefore(FUTURE_MIGRATION); await db.seed(GRANTS); await db.applyMigration(STAGE_C); }
      await db.seed(`
        insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
        insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO_B}', 'Fictional Birch LLC', 'AE', 'AED');
        insert into auth.users (id, email) values ${Object.values(U).map((u, i) => `('${u}', 'eh${i}@example.invalid')`).join(",")};
        insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO}'), ('${U.finB}', 'finance', '${CO_B}'), ('${U.ceo}', 'ceo', '${CO}'), ('${U.hr}', 'hr_admin', '${CO}');
        ${ALSO_HR_ADMIN(U.fin, CO)}   -- (payroll roles, row 96 B10) submitting is HR's; this Finance person holds both roles so the direct status writes below reach the hold this file proves
        insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
          ('${EMP}', 'EH-001', '${CO}', 'AE', 'Fictional', 'Enc', '2024-01-01', 'Technician');
        insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${EMP}', '2024-01-01', 6000, '{}', 'AED', '${U.fin}');
      `);
      await db.seed(RECORD_PAID_BEFORE);
    }, 180_000);
    afterAll(async () => { await db.teardown(); });
    beforeEach(async () => { await admin(`update profiles set is_active = true, account_status = 'active'`); });

    it("3 encashed days are stored as amount 3 with the automatic marker (reproduced); a manual bonus of 3 has no marker", async () => {
      const r = await newRun("draft", true);
      expect(await encLines(r)).toEqual([{ a: 3, currency: "AED", component_code: "leave_encashment", source_reference_type: "leave_ledger", is_manual: false }]);
      if (patched) expect((await admin(`select payroll_run_has_auto_encashment('${r}') affected`))[0]!.affected).toBe(true);
      const clean = await newRun();
      expect(await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values ('${clean}', '${EMP}', 'bonus', 3, 'AED', 'Genuine bonus', true, '${U.fin}')`)).toMatchObject({ ok: true, rowCount: 1 });
      if (patched) expect((await admin(`select payroll_run_has_auto_encashment('${clean}') affected`))[0]!.affected).toBe(false);
    });

    it(patched ? "an affected draft cannot be submitted; stored status stays draft; refusal names the hold" : "DEFECT: an affected draft (3 days as AED 3) is submitted", async () => {
      const r = await newRun("draft", true);
      const res = await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`);
      if (patched) {
        expect(res).toMatchObject({ ok: false, code: "23514" });
        expect((res as { message: string }).message).toMatch(HOLD);
        expect((await stored(r)).status).toBe("draft");
      } else {
        expect(res).toMatchObject({ ok: true, rowCount: 1 });
        expect((await stored(r)).status).toBe("submitted");
      }
    });

    it("controls: unaffected payroll, genuine monetary 3, and a mixed-currency run without encashment all submit", async () => {
      const plain = await newRun();
      const bonus = await newRun();
      await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values ('${bonus}', '${EMP}', 'bonus', 3, 'AED', 'Genuine bonus', true, '${U.fin}')`);
      const mixed = await newRun();
      await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values ('${mixed}', '${EMP}', 'bonus', 250, 'USD', 'USD bonus', true, '${U.fin}')`);
      for (const r of [plain, bonus, mixed]) {
        expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`)).toMatchObject({ ok: true, rowCount: 1 });
        expect((await stored(r)).status).toBe("submitted");
      }
      expect(Number((await admin(`select count(distinct currency) n from payroll_export_lines where run_id = '${mixed}'`))[0]!.n)).toBe(2);
    });

    it("re-generation does not duplicate the encashment line and keeps the marker, also after an amount edit", async () => {
      const r = await newRun("draft", true);
      await attempt(U.fin, `select count(*) from generate_payroll_export_lines('${r}')`);
      expect(await encLines(r)).toHaveLength(1);
      const edit = await attempt(U.fin, `update payroll_export_lines set amount = 250, is_manual = true where run_id = '${r}' and component_code = 'leave_encashment'`);
      // BEFORE: the legacy edit persists (250, manual) with the marker; AFTER: the edit is refused and the stored 3 days stay
      if (patched) expect(edit).toMatchObject({ ok: false, code: "23514" }); else expect(edit).toMatchObject({ ok: true, rowCount: 1 });
      await attempt(U.fin, `select count(*) from generate_payroll_export_lines('${r}')`);
      const after = await encLines(r);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ source_reference_type: "leave_ledger", a: patched ? 3 : 250, is_manual: !patched ? true : false });   // an edit never clears the marker
      if (patched) {
        expect((await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`))).toMatchObject({ ok: false, code: "23514" });
        expect((await stored(r)).status).toBe("draft");
      }
    });

    it(patched ? "the marker cannot be re-labelled or moved by Finance, and the automatic line cannot be deleted: the run stays held" : "DEFECT: Finance can re-label the automatic line (component) and the stored source stays", async () => {
      const r = await newRun("draft", true);
      const other = await newRun("draft");
      const relabel = await attempt(U.fin, `update payroll_export_lines set component_code = 'bonus', source_reference_type = null, source_reference_id = null where run_id = '${r}' and component_code = 'leave_encashment'`);
      if (patched) {
        expect(relabel).toMatchObject({ ok: false, code: "23514" });
        expect(await encLines(r)).toHaveLength(1);
        expect(await attempt(U.fin, `update payroll_export_lines set run_id = '${other}' where run_id = '${r}' and component_code = 'leave_encashment'`)).toMatchObject({ ok: false, code: "23514" });
        expect(await attempt(U.fin, `delete from payroll_export_lines where run_id = '${r}' and component_code = 'leave_encashment'`)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/cannot be removed/i) });
        expect(await encLines(r)).toHaveLength(1);
        expect(await encLines(other)).toHaveLength(0);
        expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`)).toMatchObject({ ok: false, code: "23514" });
        expect((await stored(r)).status).toBe("draft");
      } else {
        expect(relabel).toMatchObject({ ok: true, rowCount: 1 });
        expect(await encLines(r)).toHaveLength(0);
      }
    });

    if (patched) {
      it("re-checking a draft keeps the automatic line in place exactly once, with the salary line regenerated; ledger unchanged", async () => {
        const r = await newRun("draft", true);
        const ids1 = (await admin(`select id from payroll_export_lines where run_id = '${r}' and component_code = 'leave_encashment'`)).map((x) => x.id);
        const ledger1 = await admin(`select count(*)::int n, sum(amount_days)::float8 d from leave_ledger where employee_id = '${EMP}'`);
        for (let i = 0; i < 3; i++) expect(await attempt(U.fin, `select count(*) from generate_payroll_export_lines('${r}')`)).toMatchObject({ ok: true });
        expect((await admin(`select id from payroll_export_lines where run_id = '${r}' and component_code = 'leave_encashment'`)).map((x) => x.id)).toEqual(ids1);
        expect(await admin(`select count(*)::int n from payroll_export_lines where run_id = '${r}' and component_code = 'basic_salary'`)).toEqual([{ n: 1 }]);
        expect(await admin(`select count(*)::int n, sum(amount_days)::float8 d from leave_ledger where employee_id = '${EMP}'`)).toEqual(ledger1);
      });
      it("whole-draft deletion cascades normally; generating a new run for the period brings the eligible source back exactly once", async () => {
        const r = await newRun("draft", true);
        const meta = (await admin(`select period_month m, period_year y from payroll_export_runs where id = '${r}'`))[0]!;
        expect(await attempt(U.fin, `delete from payroll_export_runs where id = '${r}'`)).toMatchObject({ ok: true, rowCount: 1 });
        expect(await admin(`select count(*)::int n from payroll_export_lines where run_id = '${r}'`)).toEqual([{ n: 0 }]);
        const r2 = id();
        await admin(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by, status) values ('${r2}', '${CO}', ${meta.m}, ${meta.y}, '${U.fin}', 'draft')`);
        expect(await attempt(U.fin, `select count(*) from generate_payroll_export_lines('${r2}')`)).toMatchObject({ ok: true });
        expect(await attempt(U.fin, `select count(*) from generate_payroll_export_lines('${r2}')`)).toMatchObject({ ok: true });
        expect(await encLines(r2)).toHaveLength(1);
        expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r2}'`)).toMatchObject({ ok: false, code: "23514" });
      });
      it("other lines on an affected draft stay editable and deletable (manual monetary line), the encashment line is untouched", async () => {
        const r = await newRun("draft", true);
        expect(await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values ('${r}', '${EMP}', 'bonus', 3, 'AED', 'Genuine bonus', true, '${U.fin}')`)).toMatchObject({ ok: true, rowCount: 1 });
        expect(await attempt(U.fin, `update payroll_export_lines set amount = 4 where run_id = '${r}' and component_code = 'bonus'`)).toMatchObject({ ok: true, rowCount: 1 });
        expect(await attempt(U.fin, `delete from payroll_export_lines where run_id = '${r}' and component_code = 'bonus'`)).toMatchObject({ ok: true, rowCount: 1 });
        expect(await encLines(r)).toHaveLength(1);
      });
      it("the exact gap scenario (salary + 3 days; delete the line; submit): delete refused, submit refused, approval state unchanged, leave entry unchanged", async () => {
        const r = await newRun("draft", true);
        expect(await attempt(U.fin, `delete from payroll_export_lines where run_id = '${r}' and component_code = 'leave_encashment'`)).toMatchObject({ ok: false, code: "23514" });
        expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = '${r}'`)).toMatchObject({ ok: false, code: "23514" });
        expect(await stored(r)).toMatchObject({ status: "draft", sent_at: null });
        expect(await approvalsOf(r)).toEqual([]);
        expect(await admin(`select entry_type, amount_days::float8 d from leave_ledger where employee_id = '${EMP}' and txn_date between (select make_date(period_year, period_month, 1) from payroll_export_runs where id = '${r}') and (select (make_date(period_year, period_month, 1) + interval '1 month - 1 day')::date from payroll_export_runs where id = '${r}')`)).toEqual([{ entry_type: "encashment", d: 3 }]);
      });
    }

    it(patched ? "approval step 1 on an affected run is refused through the real decide path: no partial approval record, run unchanged" : "DEFECT: step 1 approves an affected run (step 2 created, run pending_approval)", async () => {
      const r = await newRun("submitted", true);   // submitted via the trusted path to simulate a run submitted before the hold
      const s1 = await startApproval(r);
      const res = await decide(U.fin, s1, "approved");
      const rows = await approvalsOf(r);
      if (patched) {
        expect(res).toMatchObject({ ok: false, code: "23514" });
        expect((res as { message: string }).message).toMatch(HOLD);
        expect(rows).toEqual([{ step_order: 1, decision: "pending", decided_at: null }]);
        expect((await stored(r)).status).toBe("submitted");
      } else {
        expect(res).toMatchObject({ ok: true });
        expect(rows.map((x) => x.decision)).toEqual(["approved", "pending"]);
        expect((await stored(r)).status).toBe("pending_approval");
      }
    });

    it(patched ? "approval step 2 (CEO) on an affected run is refused; step 1 record stays, status stays pending_approval, rejection still works" : "DEFECT: step 2 approves an affected run", async () => {
      const r = await newRun("submitted");   // clean at step 1
      const s1 = await startApproval(r);
      expect(await decide(U.fin, s1, "approved")).toMatchObject({ ok: true });
      const led = (await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) select '${EMP}', 'annual', make_date(period_year, period_month, 10), 'encashment', 3, '${U.fin}' from payroll_export_runs where id = '${r}' returning id`))[0]!.id;
      await admin(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by) values ('${r}', '${EMP}', 'leave_encashment', 3, 'AED', 'leave_ledger', '${led}', false, '${U.fin}')`);   // the days arrive after step 1 (trusted insert, same shape generate_payroll_export_lines stores)
      const s2 = (await admin(`select id from approvals where entity_id = '${r}' and step_order = 2`))[0]!.id;
      const res = await decide(U.ceo, s2, "approved");
      const rows = await approvalsOf(r);
      if (patched) {
        expect(res).toMatchObject({ ok: false, code: "23514" });
        expect(rows.map((x) => x.decision)).toEqual(["approved", "pending"]);
        expect(rows[1]!.decided_at).toBeNull();
        const s = await stored(r);
        expect(s.status).toBe("pending_approval");
        // rejection stays available and releases the lines as before
        expect(await decide(U.ceo, s2, "rejected")).toMatchObject({ ok: true });
        expect((await stored(r)).status).toBe("rejected");
        expect(await encLines(r)).toHaveLength(0);
      } else {
        expect(res).toMatchObject({ ok: true });
        expect((await stored(r)).status).toBe("approved");
      }
    });

    it("control: an unaffected run goes through both approval steps and can be marked sent", async () => {
      const r = await newRun("submitted");
      const s1 = await startApproval(r);
      expect(await decide(U.fin, s1, "approved")).toMatchObject({ ok: true });
      const s2 = (await admin(`select id from approvals where entity_id = '${r}' and step_order = 2`))[0]!.id;
      expect(await decide(U.ceo, s2, "approved")).toMatchObject({ ok: true });
      expect((await stored(r)).status).toBe("approved");
      expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = '${r}' and sent_at is null`)).toMatchObject({ ok: true, rowCount: 1 });
    });

    it(patched ? "an already approved, unsent affected run cannot be marked sent (stays unsent)" : "DEFECT: an approved affected run is marked sent", async () => {
      const r = await newRun("draft", true);
      await admin(`update payroll_export_runs set status = 'approved' where id = '${r}'`);
      const res = await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = '${r}' and sent_at is null`);
      if (patched) {
        expect(res).toMatchObject({ ok: false, code: "23514" });
        expect((await stored(r)).sent_at).toBeNull();
      } else {
        expect(res).toMatchObject({ ok: true, rowCount: 1 });
        expect((await stored(r)).sent_at).not.toBeNull();
      }
    });

    it("prior sent history is untouched: a sent run with encashment stays approved/sent with its stored line", async () => {
      const r = await newRun("draft", true);
      await admin(`update payroll_export_runs set status = 'approved', sent_at = '2027-01-05 09:00:00+00' where id = '${r}'`);
      expect(await stored(r)).toEqual({ status: "approved", sent_at: "2027-01-05 09:00:00+00" });
      expect(await encLines(r)).toHaveLength(1);
      // read still allowed for Finance
      expect(await attempt(U.fin, `select * from payroll_export_lines where run_id = '${r}'`)).toMatchObject({ ok: true });
    });

    it("direct attempts: Finance/HR/CEO/wrong-company/anon cannot advance or approve an affected run; stored state unchanged", async () => {
      const r = await newRun("draft", true);
      const s1 = await startApproval(r);
      for (const [u, status] of [[U.fin, "pending_approval"], [U.fin, "approved"], [U.hr, "submitted"], [U.ceo, "approved"], [U.finB, "submitted"], [null, "submitted"]] as const) {
        const res = await attempt(u, `update payroll_export_runs set status = '${status}' where id = '${r}'`);
        if (res.ok) expect(res.rowCount).toBe(0); else expect(["42501", "23514", "P0001"]).toContain(res.code);
      }
      for (const u of [U.fin, U.ceo, U.hr, U.finB, null]) {
        const res = await attempt(u, `update approvals set decision = 'approved', decided_at = now() where id = '${s1}'`);
        if (res.ok) expect(res.rowCount).toBe(0); else expect(["42501", "23514"]).toContain(res.code);
      }
      expect((await stored(r)).status).toBe("draft");
      expect(await approvalsOf(r)).toEqual([{ step_order: 1, decision: "pending", decided_at: null }]);
    });

    it("trusted no-JWT contexts stay unconstrained (superuser can move an affected run)", async () => {
      const r = await newRun("draft", true);
      await admin(`update payroll_export_runs set status = 'submitted' where id = '${r}'`);
      expect((await stored(r)).status).toBe("submitted");
    });

    if (patched) {
      it("fail closed: when the lines cannot be read (lock timeout) the positive decision fails as a whole", async () => {
        const r = await newRun("submitted");
        const s1 = await startApproval(r);
        const decideSql = await payrollDecideSql(db, s1, "approved", "checked");   // read before the lock is taken
        const pool = (db as unknown as { requirePool(): { connect(): Promise<{ query(s: string): Promise<unknown>; release(): void }> } }).requirePool();
        const locker = await pool.connect();
        try {
          await locker.query("begin");
          await locker.query("lock table payroll_export_lines in access exclusive mode");
          const res = await attempt(U.fin, `set local lock_timeout = '300ms'; ${decideSql}`);
          expect(res.ok).toBe(false);
        } finally { await locker.query("rollback"); locker.release(); }
        expect(await approvalsOf(r)).toEqual([{ step_order: 1, decision: "pending", decided_at: null }]);
        expect((await stored(r)).status).toBe("submitted");
        // positive control once readable again
        expect(await decide(U.fin, s1, "approved")).toMatchObject({ ok: true });
      });
    }
  });
}
suite(false);
suite(true);
