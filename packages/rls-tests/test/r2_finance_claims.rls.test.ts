import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { allowUnclassifiedClaims } from "../src/legacyClaims";

// Round 2, Finance: employee reimbursement claims. Fictional data only, throwaway database.
// What is checked, as stored outcome AND as the refusal the person would see:
//   * nobody decides a claim they are not assigned, and a claimant (including a Finance holder) never decides their own;
//   * a replayed approve / reject / second click produces exactly one outcome;
//   * a claim's amount cannot be set by the claimant, other employees' claims cannot be created, another company sees nothing;
//   * a deactivated account with an open session cannot create, submit or decide a claim (the same rule stability fix 1 applied to pay);
//   * an approved claim reaches a payroll export once, whichever run asks.

const FIX = "20270122000100_money_and_assets_active_session.sql";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { emp: id(), mgr: id(), fin: id(), finB: id(), ceo: id(), peer: id(), mgrB: id(), empB: id(), hr: id() };
const E = { emp: id(), mgr: id(), fin: id(), finB: id(), ceo: id(), peer: id(), mgrB: id(), empB: id(), hr: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function suite(fixed: boolean) {
describe(`R2 Finance: reimbursement claims (${fixed ? "AFTER: 20270122000100 applied" : "BEFORE: schema without 20270122000100"})`, () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const commit = <T = Row>(user: string, sql: string) => db.asUserCommit(user, async (q) => (await q(sql)).rows as T[]);
  const as = <T = Row>(user: string | null, sql: string) => db.asUser(user, async (q) => (await q(sql)).rows as T[]);
  const attempt = async (user: string, sql: string) => { try { return { ok: true as const, rows: await commit(user, sql) }; } catch (e) { return { ok: false as const, message: String((e as Error).message) }; } };
  const setActive = (u: string, on: boolean) => admin(`update profiles set is_active = ${on}, account_status = '${on ? "active" : "deactivated"}' where id = '${u}'`);

  /** a submitted claim of `owner`, with its approval routed by the real functions (as submitClaim does), amount 100 */
  async function submitted(owner: string, ownerEmp: string, amount = 100) {
    return db.asUserCommit(owner, async (q) => {
      const claim = (await q(`insert into reimbursement_claims (employee_id, currency) values ('${ownerEmp}', 'AED') returning id`)).rows[0].id as string;
      await q(`insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${claim}', 1, current_date, 'travel', ${amount})`);
      await q(`update reimbursement_claims set status = 'submitted' where id = '${claim}'`);
      const approval = (await q(`select create_initial_approval('reimbursement_claim', '${claim}') as id`)).rows[0].id as string;
      return { claim, approval };
    });
  }
  const claimRow = async (claim: string) => (await admin<{ status: string; total_amount: string }>(`select status, total_amount from reimbursement_claims where id = '${claim}'`))[0]!;
  const approvalsOf = (claim: string) => admin<{ approver_id: string; decision: string }>(`select approver_id, decision from approvals where entity_id = '${claim}' order by step_order, id`);
  const decide = (user: string, approval: string, d: "approved" | "rejected") => attempt(user, `select decide_leave_approval('${approval}', '${d}')`);

  beforeAll(async () => {
    if (fixed) {
      await db.setup();
      await allowUnclassifiedClaims(db);
    }
    else { await db.setupBefore(FIX); await db.seed(GRANTS); await db.applyMigration(STAGE_C); }
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Enginious UAE', 'AE', 'AED'), ('${CO.b}', 'Enginious KSA', 'SA', 'SAR');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@r2fin.ae')`).join(", ")};
      update profiles set account_status = 'active';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.emp}', '${U.emp}', 'F-1', '${CO.a}', 'AE', 'Erin', 'Employee', '2024-01-01'), ('${E.mgr}', '${U.mgr}', 'F-2', '${CO.a}', 'AE', 'Mona', 'Manager', '2024-01-01'),
        ('${E.fin}', '${U.fin}', 'F-3', '${CO.a}', 'AE', 'Fia', 'Finance', '2024-01-01'), ('${E.finB}', '${U.finB}', 'F-4', '${CO.b}', 'SA', 'Fob', 'FinanceB', '2024-01-01'),
        ('${E.ceo}', '${U.ceo}', 'F-5', '${CO.a}', 'AE', 'Cara', 'Ceo', '2024-01-01'), ('${E.peer}', '${U.peer}', 'F-6', '${CO.a}', 'AE', 'Pete', 'Peer', '2024-01-01'),
        ('${E.mgrB}', '${U.mgrB}', 'F-7', '${CO.b}', 'SA', 'Mo', 'ManagerB', '2024-01-01'), ('${E.empB}', '${U.empB}', 'F-8', '${CO.b}', 'SA', 'Eb', 'EmployeeB', '2024-01-01'),
        ('${E.hr}', '${U.hr}', 'F-9', '${CO.a}', 'AE', 'Hana', 'Hr', '2024-01-01');
      update employees set manager_id = '${E.mgr}' where id in ('${E.emp}', '${E.peer}');
      update employees set manager_id = '${E.ceo}' where id = '${E.fin}';
      update employees set manager_id = '${E.mgrB}' where id = '${E.empB}';
      insert into user_roles (user_id, role, company_id, granted_at) values
        ('${U.mgr}', 'line_manager', '${CO.a}', now() - interval '5 days'), ('${U.fin}', 'finance', '${CO.a}', now() - interval '4 days'), ('${U.finB}', 'finance', '${CO.b}', now() - interval '4 days'),
        ('${U.ceo}', 'ceo', '${CO.a}', now() - interval '6 days'), ('${U.mgrB}', 'line_manager', '${CO.b}', now() - interval '5 days'), ('${U.hr}', 'hr_admin', '${CO.a}', now() - interval '3 days');
    `);
  }, 120_000);
  afterAll(async () => db.teardown());

  describe("who may decide, and never the claimant", () => {
    it("only the assigned approver decides; the claimant, a peer, Finance and another company's people are refused; the stored claim is unchanged", async () => {
      const { claim, approval } = await submitted(U.emp, E.emp);
      expect(await approvalsOf(claim)).toEqual([{ approver_id: U.mgr, decision: "pending" }]);
      for (const who of [U.emp, U.peer, U.fin, U.ceo, U.hr, U.finB, U.mgrB]) {
        const r = await decide(who, approval, "approved");
        expect(r.ok, who).toBe(false);
        expect((r as { message: string }).message).toMatch(/Only the assigned approver/);
      }
      expect(await claimRow(claim)).toMatchObject({ status: "submitted", total_amount: "100.00" });
      expect(await approvalsOf(claim)).toEqual([{ approver_id: U.mgr, decision: "pending" }]);
    });

    it("a Finance holder's OWN claim is routed to someone else and the Finance holder cannot decide it, even by calling the function directly", async () => {
      const { claim, approval } = await submitted(U.fin, E.fin, 4000);
      const [row] = await approvalsOf(claim);
      expect(row!.approver_id).not.toBe(U.fin);
      expect(row!.approver_id).toBe(U.ceo);
      const own = await decide(U.fin, approval, "approved");
      expect(own.ok).toBe(false);
      expect(await claimRow(claim)).toMatchObject({ status: "submitted" });
      // and a Finance holder cannot flip the claim status by writing the row
      const direct = await attempt(U.fin, `update reimbursement_claims set status = 'approved' where id = '${claim}' returning id`);
      expect(direct.ok && direct.rows.length === 0 || !direct.ok).toBe(true);
      expect(await claimRow(claim)).toMatchObject({ status: "submitted" });
    });

    it("a claimant who is their own routed approver is skipped: a person with no manager and no other executive cannot approve themselves", async () => {
      // the only CEO claims: nobody else exists to approve, so the routing must refuse rather than assign the claimant
      const r = await attempt(U.ceo, `with c as (insert into reimbursement_claims (employee_id, currency) values ('${E.ceo}', 'AED') returning id),
        s as (update reimbursement_claims set status = 'submitted' where id in (select id from c) returning id) select create_initial_approval('reimbursement_claim', s.id) from s`);
      if (r.ok) {
        const rows = await admin<{ approver_id: string }>(`select a.approver_id from approvals a join reimbursement_claims c on c.id = a.entity_id where c.employee_id = '${E.ceo}'`);
        for (const x of rows) expect(x.approver_id).not.toBe(U.ceo);
      } else expect(r.message).toMatch(/approver|no one/i);
    });
  });

  describe("one outcome for a replay", () => {
    it("approve twice, reject after approve, approve after reject: the first decision stands and the later ones are refused", async () => {
      const first = await submitted(U.emp, E.emp);
      expect((await decide(U.mgr, first.approval, "approved")).ok).toBe(true);
      for (const d of ["approved", "rejected"] as const) {
        const again = await decide(U.mgr, first.approval, d);
        expect(again.ok).toBe(false);
        expect((again as { message: string }).message).toMatch(/already been decided/);
      }
      expect(await claimRow(first.claim)).toMatchObject({ status: "approved" });
      expect(await approvalsOf(first.claim)).toEqual([{ approver_id: U.mgr, decision: "approved" }]);

      const second = await submitted(U.emp, E.emp);
      expect((await decide(U.mgr, second.approval, "rejected")).ok).toBe(true);
      expect((await decide(U.mgr, second.approval, "approved")).ok).toBe(false);
      expect(await claimRow(second.claim)).toMatchObject({ status: "rejected" });
    });

    it("two simultaneous approvals produce one decision", async () => {
      const { claim, approval } = await submitted(U.emp, E.emp);
      const results = await Promise.all([decide(U.mgr, approval, "approved"), decide(U.mgr, approval, "approved")]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(await approvalsOf(claim)).toEqual([{ approver_id: U.mgr, decision: "approved" }]);
      expect(await claimRow(claim)).toMatchObject({ status: "approved" });
    });

    it("a second submit of the same claim returns the same approval and creates no second one", async () => {
      const { claim, approval } = await submitted(U.emp, E.emp);
      const again = await attempt(U.emp, `select create_initial_approval('reimbursement_claim', '${claim}') as id`);
      expect(again.ok && again.rows[0]!.id).toBe(approval);
      expect(await approvalsOf(claim)).toHaveLength(1);
    });

    it("an approved claim is not editable: lines, status and total cannot be changed afterwards", async () => {
      const { claim, approval } = await submitted(U.emp, E.emp);
      await decide(U.mgr, approval, "approved");
      const line = await attempt(U.emp, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${claim}', 2, current_date, 'late', 900)`);
      expect(line.ok).toBe(false);
      for (const sql of [`update reimbursement_claims set status = 'draft' where id = '${claim}'`, `update reimbursement_claims set total_amount = 9999 where id = '${claim}'`, `delete from reimbursement_claims where id = '${claim}'`]) {
        const r = await attempt(U.emp, `${sql} returning id`);
        expect(!r.ok || r.rows.length === 0, sql).toBe(true);
      }
      expect(await claimRow(claim)).toMatchObject({ status: "approved", total_amount: "100.00" });
    });
  });

  describe("amounts and ownership", () => {
    it("the claimant cannot set the total, add a zero or negative line, or create a claim for someone else", async () => {
      const { claim } = await submitted(U.emp, E.emp, 100);
      expect(Number((await claimRow(claim)).total_amount)).toBe(100);
      const draft = (await commit<{ id: string }>(U.emp, `insert into reimbursement_claims (employee_id, currency, total_amount) values ('${E.emp}', 'AED', 99999) returning id`))[0]!.id;
      expect(Number((await claimRow(draft)).total_amount)).toBe(0); // the client figure is replaced by the sum of the lines
      for (const amount of [0, -5]) expect((await attempt(U.emp, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${draft}', 1, current_date, 'x', ${amount})`)).ok).toBe(false);
      expect((await attempt(U.emp, `insert into reimbursement_claims (employee_id, currency) values ('${E.peer}', 'AED')`)).ok).toBe(false);
      expect((await attempt(U.emp, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${claim}', 3, current_date, 'x', 5)`)).ok).toBe(false); // already submitted
    });

    it("another company's Finance, manager and employees cannot read the claim; the same company's Finance can", async () => {
      const { claim } = await submitted(U.emp, E.emp);
      for (const who of [U.finB, U.mgrB, U.empB]) expect(await as(who, `select id from reimbursement_claims where id = '${claim}'`), who).toEqual([]);
      for (const who of [U.fin, U.mgr, U.emp]) expect((await as(who, `select id from reimbursement_claims where id = '${claim}'`)).length, who).toBe(1);
      expect(await as(U.peer, `select id from reimbursement_claims where id = '${claim}'`)).toEqual([]);
      await expect(as(null, `select id from reimbursement_claims where id = '${claim}'`)).rejects.toThrow(/permission denied|row-level/i); // anon has no access at all
    });

    it("another company's Finance cannot change the claim", async () => {
      const { claim } = await submitted(U.emp, E.emp);
      const r = await attempt(U.finB, `update reimbursement_claims set status = 'approved' where id = '${claim}' returning id`);
      expect(!r.ok || r.rows.length === 0).toBe(true);
      expect(await claimRow(claim)).toMatchObject({ status: "submitted" });
    });
  });

  describe("a deactivated account with an open session", () => {
    it("cannot decide a claim assigned to them; reactivation restores it (positive control: active approver decides)", async () => {
      const { claim, approval } = await submitted(U.emp, E.emp);
      await setActive(U.mgr, false);
      try {
        const r = await decide(U.mgr, approval, "approved");
        if (!fixed) {   // DEFECT before the migration: the deactivated approver's decision is accepted
          expect(r.ok).toBe(true);
          expect(await claimRow(claim)).toMatchObject({ status: "approved" });
          return;
        }
        expect(r.ok).toBe(false);
        expect((r as { message: string }).message).toBe("This account is not active, so it cannot decide approvals.");
        expect(await claimRow(claim)).toMatchObject({ status: "submitted" });
        expect(await approvalsOf(claim)).toEqual([{ approver_id: U.mgr, decision: "pending" }]);
      } finally { await setActive(U.mgr, true); }
      expect((await decide(U.mgr, approval, "approved")).ok).toBe(true);
    });

    it("cannot create, add to, submit or cancel a claim of their own", async () => {
      const draft = (await commit<{ id: string }>(U.peer, `insert into reimbursement_claims (employee_id, currency) values ('${E.peer}', 'AED') returning id`))[0]!.id;
      await setActive(U.peer, false);
      try {
        const create = await attempt(U.peer, `insert into reimbursement_claims (employee_id, currency) values ('${E.peer}', 'AED')`);
        const line = await attempt(U.peer, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${draft}', 1, current_date, 'x', 10)`);
        const submit = await attempt(U.peer, `update reimbursement_claims set status = 'submitted' where id = '${draft}' returning id`);
        if (!fixed) {   // DEFECT before the migration
          expect(create.ok, "create").toBe(true);
          expect(line.ok, "line").toBe(true);
          expect(submit.ok && submit.rows.length === 1, "submit").toBe(true);
          return;
        }
        expect(create.ok, "create").toBe(false);
        expect(line.ok, "line").toBe(false);
        expect(!submit.ok || submit.rows.length === 0, "submit").toBe(true);
        expect((create as { message: string }).message).toBe("This account is not active, so it cannot change reimbursement claims.");
        expect(await claimRow(draft)).toMatchObject({ status: "draft" });
      } finally { await setActive(U.peer, true); }
    });
  });

  describe("payroll hand-off: an approved claim is exported once", () => {
    it("two runs asking for approved claims of the same company include a claim once; another company's run does not include it", async () => {
      const { claim, approval } = await submitted(U.emp, E.emp, 250);
      await decide(U.mgr, approval, "approved");
      const run = async (company: string, month: number) => (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_year, period_month, status, generated_by) values ('${company}', 2031, ${month}, 'draft', '${U.fin}') returning id`))[0]!.id;
      const r1 = await run(CO.a, 1), r2 = await run(CO.a, 2), rb = await run(CO.b, 1);
      const gen = async (r: string) => (await commit(U.fin, `select * from generate_payroll_export_lines('${r}')`)).filter((x) => x.source_reference_id === claim);
      expect(await gen(rb)).toHaveLength(0);
      expect(await gen(r1)).toHaveLength(1);
      expect(await gen(r2)).toHaveLength(0);
      expect(Number((await admin<{ n: string }>(`select count(*) n from payroll_export_lines where source_reference_id = '${claim}'`))[0]!.n)).toBe(1);
      const dup = await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id) values ('${r2}', '${E.emp}', 'reimbursement', 250, 'AED', 'reimbursement_claim', '${claim}')`);
      expect(dup.ok).toBe(false);
    });
  });
});
}
suite(false);
suite(true);
