import path from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, H, createRecoveryFixtures, plusSeconds, type Person } from "../src/recoveryFixtures";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";

// PR #127 close-out, finding 1: an approver deactivated while their session survives. Fictional local data only.
// The SAME fixtures run BEFORE (schema without 20270122000700) and AFTER (full schema). Fresh reads and each decision are observed; the BEFORE suite records the defect.
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const FIX = "20270122000700_deactivated_approver_reads.sql";
const SAT = "2027-01-09T05:00:00Z";
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const OBSERVED: Record<string, unknown> = {};

function suite(after: boolean) {
  describe(`deactivated approver (${after ? "AFTER: 20270122000700 applied" : "BEFORE: current head schema"})`, () => {
    const db = new RlsTestDatabase();
    const fx = createRecoveryFixtures(db);
    const { setClock, newPerson, seedSessions, recalc, requests } = fx;
    let mgr: Person, hr: Person, rep: Person, repL: Person, applicant: Person;
    let ts = { id: "", approval: "" }, leave = { id: "", approval: "" }, rec = { id: "", approval: "" };
    const key = after ? "after" : "before";
    const as = (p: Person, sql: string, params: unknown[] = []) => db.asUser(p.userId, async (q) => (await q(sql, params)).rows as Row[]);
    const tryAs = async (p: Person, sql: string, params: unknown[] = []) => {
      try { await db.asUserCommit(p.userId, async (q) => q(sql, params)); return "ok"; } catch (e) { return `refused: ${String((e as Error).message).slice(0, 100)}`; }
    };
    const seed = async (sql: string) => { const r = (await db.seed(sql)) as any; return (Array.isArray(r) ? r[r.length - 1].rows : r.rows) as Row[]; }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const setActive = (on: boolean) => seed(`update profiles set is_active=${on}, account_status='${on ? "active" : "deactivated"}' where id='${mgr.userId}'`);
    const reads = async () => ({
      approvals: await as(mgr, "select entity_type::text t, count(*)::int n from approvals where decision='pending' and (approver_id = auth.uid() or approver_id is null) group by 1 order by 1"),
      timesheets: (await as(mgr, "select count(*)::int n from timesheets"))[0]!.n as number,
      recoveryRequests: (await as(mgr, "select count(*)::int n from recovery_credit_requests"))[0]!.n as number,
      inboxNames: (await as(mgr, "select employee_name from recovery_decider_inbox()")).map((r) => r.employee_name as string),
      inboxByIds: (await as(mgr, "select employee_name from recovery_decider_inbox($1::uuid[])", [[rec.id]])).length,
    });
    const snapshot = async () => (await seed(`select
      (select string_agg(id::text||':'||decision::text, ',' order by id) from approvals) approvals,
      (select string_agg(id::text||':'||status::text, ',' order by id) from timesheets) timesheets,
      (select string_agg(id::text||':'||status::text, ',' order by id) from recovery_credit_requests) recovery,
      (select string_agg(id::text||':'||status::text, ',' order by id) from leave_requests) leave,
      (select count(*)::int from leave_ledger) leave_ledger, (select count(*)::int from comp_day_ledger) comp_ledger`))[0]!;

    beforeAll(async () => {
      if (after) await db.setup(); else { await db.setupBefore(FIX); await db.seed(GRANTS); await db.applyMigration(STAGE_C); }
      await fx.setupDatabase();
      mgr = await newPerson(COMPANY_AE, "AE");
      hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
      rep = await newPerson(COMPANY_AE, "AE"); repL = await newPerson(COMPANY_AE, "AE");
      await seed(`update employees set manager_id = '${mgr.employeeId}' where id in ('${rep.employeeId}','${repL.employeeId}')`);
      ts.id = (await seed(`insert into timesheets (employee_id, period_start, period_end, status, submitted_at) values ('${rep.employeeId}','2027-01-04','2027-01-10','submitted', now()) returning id`))[0]!.id;
      await db.asUserCommit(rep.userId, async (q) => q("select create_initial_approval('timesheet', $1)", [ts.id]));
      // HR Batch 1 round 2 (Q01): an approval is held when the balance on record does not cover the days and HR has not confirmed it, so the person has fictional days on record.
      await seed(`set local session_replication_role = replica; insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, note, created_by, created_at) values ('${repL.employeeId}','annual','2026-01-01','accrual',20,'Fictional days on record','${mgr.userId}','2026-01-01T00:00:00Z')`);
      leave.id = (await seed(`set local session_replication_role = replica; insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${repL.employeeId}','annual','2027-03-08','2027-03-09',2,'submitted') returning id`))[0]!.id;
      await db.asUserCommit(repL.userId, async (q) => q("select create_initial_approval('leave_request', $1)", [leave.id]));
      applicant = await newPerson(COMPANY_AE, "AE");
      const end = plusSeconds(SAT, 8 * H); await setClock(plusSeconds(end, 9 * H));
      await seedSessions(applicant, [{ start: SAT, end, lead: mgr.employeeId, project: "Project X", mode: "site_work" }]);
      await recalc(applicant);
      rec.id = (await requests(applicant))[0]!.id;
      const pick = async (type: string, id: string) => (await seed(`select id from approvals where entity_type='${type}' and entity_id='${id}' and decision='pending' and approver_id='${mgr.userId}'`))[0]!.id as string;
      ts.approval = await pick("timesheet", ts.id); leave.approval = await pick("leave_request", leave.id); rec.approval = await pick("recovery_credit", rec.id);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 120_000);
    afterAll(async () => { OBSERVED[`${key}_ledgerCheck`] = true; await db.teardown(); });

    it("active baseline: the manager sees all three decisions and the applicant card", async () => {
      const r = await reads(); OBSERVED[`${key}_active`] = r;
      expect(r.approvals.map((a) => a.t)).toEqual(["leave_request", "recovery_credit", "timesheet"]);
      expect(r.timesheets).toBe(1); expect(r.recoveryRequests).toBe(1); expect(r.inboxNames).toHaveLength(1); expect(r.inboxByIds).toBe(1);
    });

    it(`deactivated, session still valid: fresh reads ${after ? "return nothing" : "STILL RETURN the decision queue (the defect)"}`, async () => {
      await setActive(false);
      const r = await reads(); OBSERVED[`${key}_deactivated_reads`] = r;
      if (after) {
        expect(r.approvals).toEqual([]); expect(r.timesheets).toBe(0); expect(r.recoveryRequests).toBe(0); expect(r.inboxNames).toEqual([]); expect(r.inboxByIds).toBe(0);
      } else {
        expect(r.approvals.map((a) => a.t)).toEqual(["leave_request", "recovery_credit", "timesheet"]); expect(r.timesheets).toBe(1);
        expect(r.recoveryRequests).toBe(1); expect(r.inboxNames).toHaveLength(1);   // the applicant's name came from the SECURITY DEFINER inbox
      }
    });

    it("deactivated: Approve and Reject on each pending decision are refused and nothing changes (both suites)", async () => {
      const before = await snapshot();
      const out: Record<string, string> = {};
      for (const d of ["approved", "rejected"]) {
        out[`timesheet_${d}`] = await tryAs(mgr, "select decide_leave_approval($1,$2,'x')", [ts.approval, d]);
        out[`leave_${d}`] = await tryAs(mgr, "select decide_leave_approval($1,$2,'x')", [leave.approval, d]);
        out[`recovery_${d}`] = await tryAs(mgr, "select decide_leave_approval($1,$2,'x')", [rec.approval, d]);
        out[`recovery_rpc_${d}`] = await tryAs(mgr, "select decide_recovery_credit_request($1,$2,'checked',null)", [rec.id, d]);
      }
      OBSERVED[`${key}_deactivated_decisions`] = out;
      for (const v of Object.values(out)) expect(v).toMatch(/^refused:/);
      expect(await snapshot()).toEqual(before);
    });

    it("reactivated, the same manager decides normally: timesheet, ordinary leave (exact request-linked ledger delta) and the Recovery lead step", async () => {
      await setActive(true);
      const l0 = (await seed(`select count(*)::int n, coalesce(sum(amount_days),0)::float s from leave_ledger`))[0]!;
      expect(await tryAs(mgr, "select decide_leave_approval($1,'approved','ok')", [ts.approval])).toBe("ok");
      expect(await tryAs(mgr, "select decide_leave_approval($1,'approved','ok')", [leave.approval])).toBe("ok");
      expect(await tryAs(mgr, "select decide_leave_approval($1,'approved','ok')", [rec.approval])).toBe("ok");
      const st = (await seed(`select (select status::text from timesheets where id='${ts.id}') ts, (select status::text from leave_requests where id='${leave.id}') lv`))[0]!;
      expect(st).toEqual({ ts: "approved", lv: "approved" });
      const linked = await seed(`select entry_type::text t, amount_days::float a from leave_ledger where reference_id='${leave.id}'`);
      const l1 = (await seed(`select count(*)::int n, coalesce(sum(amount_days),0)::float s from leave_ledger`))[0]!;
      OBSERVED[`${key}_active_leave_ledger`] = { linked, delta: { n: l1.n - l0.n, s: l1.s - l0.s } };
      expect(linked).toEqual([{ t: "deduction", a: -2 }]);
      expect(l1.n - l0.n).toBe(1); expect(l1.s - l0.s).toBe(-2);
    });

    it("active HR posts the final Recovery decision once; a retry adds no second credit (lead-then-HR route: the lead step is the evidence)", async () => {
      const c0 = (await seed(`select count(*)::int n from comp_day_ledger where employee_id='${applicant.employeeId}'`))[0]!.n as number;
      expect(await tryAs(hr, "select decide_recovery_credit_request($1,'approved',null,null)", [rec.id])).toBe("ok");
      const retry = await tryAs(hr, "select decide_recovery_credit_request($1,'approved',null,null)", [rec.id]);
      const credits = await seed(`select c.id from comp_day_ledger c join recovery_credit_requests r on r.comp_day_ledger_id = c.id where r.id='${rec.id}'`);
      const all = (await seed(`select count(*)::int n from comp_day_ledger where employee_id='${applicant.employeeId}'`))[0]!.n as number;
      OBSERVED[`${key}_hr_final_lead_route`] = { retry, linkedCredits: credits.length, newRows: all - c0 };
      expect(retry).toMatch(/^refused:/); expect(credits).toHaveLength(1); expect(all - c0).toBe(1);
    });

    it("active HR final posting where HR is the direct decider needs the evidence note; with it, one linked credit, and a retry adds none", async () => {
      const mgrApplicant = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
      const end = plusSeconds(SAT, 8 * H); await setClock(plusSeconds(end, 9 * H));
      await seedSessions(mgrApplicant, [{ start: SAT, end, lead: mgr.employeeId, project: "Project Y", mode: "site_work" }]);
      await recalc(mgrApplicant);
      const r = (await requests(mgrApplicant))[0]!;
      expect(r.applicant_route).toBe("manager_hr_direct");
      const c0 = (await seed(`select count(*)::int n from comp_day_ledger where employee_id='${mgrApplicant.employeeId}'`))[0]!.n as number;
      const noEvidence = await tryAs(hr, "select decide_recovery_credit_request($1,'approved',null,null)", [r.id]);
      expect(noEvidence).toMatch(/Record whom you checked/);
      expect((await seed(`select count(*)::int n from comp_day_ledger where employee_id='${mgrApplicant.employeeId}'`))[0]!.n).toBe(c0);
      expect(await tryAs(hr, "select decide_recovery_credit_request($1,'approved','Checked with the manager directly',null)", [r.id])).toBe("ok");
      const retry = await tryAs(hr, "select decide_recovery_credit_request($1,'approved','Checked with the manager directly',null)", [r.id]);
      const linked = await seed(`select count(*)::int n from comp_day_ledger c join recovery_credit_requests q on q.comp_day_ledger_id = c.id where q.id='${r.id}'`);
      const all = (await seed(`select count(*)::int n from comp_day_ledger where employee_id='${mgrApplicant.employeeId}'`))[0]!.n as number;
      OBSERVED[`${key}_hr_final_direct_route`] = { noEvidence, retry, linkedCredits: linked[0]!.n, newRows: all - c0 };
      expect(retry).toMatch(/^refused:/); expect(linked[0]!.n).toBe(1); expect(all - c0).toBe(1);
    });
  });
}
suite(false);
suite(true);
// Observations are written only when asked for (OBSERVED_OUT=<file>), so CI needs no local directory.
afterAll(() => { if (process.env.OBSERVED_OUT) writeFileSync(process.env.OBSERVED_OUT, JSON.stringify(OBSERVED, null, 1)); });
