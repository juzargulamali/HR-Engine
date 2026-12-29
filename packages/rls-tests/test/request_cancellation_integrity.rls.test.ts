import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";
import { allowUnclassifiedClaims } from "../src/legacyClaims";

// Session C1, audit findings F-01 and F-02: 20270125000100_request_cancellation_integrity.sql.
// BEFORE = every migration before the fix (the released main); AFTER = all migrations. Fictional people and amounts only.
// Calls COMMIT (asUserCommit / own connections) so the stored state is read back afterwards with plain superuser reads.
const FIX = "20270125000100_request_cancellation_integrity.sql";
const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const MANUAL_SQL = path.resolve(import.meta.dirname, "../../../supabase/manual-sql");

const COMPANY = randomUUID();
const U = { emp: randomUUID(), other: randomUUID(), orphan: randomUUID(), mgr: randomUUID(), ceo: randomUUID(), fin: randomUUID(), fin2: randomUUID(), hr: randomUUID(), gone: randomUUID() };
const E = { emp: randomUUID(), other: randomUUID(), orphan: randomUUID(), mgr: randomUUID(), ceo: randomUUID(), fin: randomUUID(), fin2: randomUUID(), gone: randomUUID() };

const ADD_EXPENSE = /Add an expense before submitting\./;
const ALREADY_DECIDED = /This approval has already been decided/;
const WITHDRAWN = /was cancelled by the person who sent it/;
const BEING_DECIDED = /is being decided right now/;

async function build(db: RlsTestDatabase, before: boolean) {
  if (before) await db.setupBefore(FIX);
  else {
    await db.setup();
    await allowUnclassifiedClaims(db);
  }
  if (before) {
    // setupBefore() stops before the harness's blanket grant; the people below need the same table access a real project gives them.
    await db.seed(readFileSync(path.resolve(import.meta.dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8"));
  }
  const users = Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",");
  await db.seed(`
    insert into auth.users (id, email) values ${users};
    update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${COMPANY}', 'Fictional C1 Co LLC', 'AE', 'AED');
    insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
      ('${E.ceo}', '${U.ceo}', 'K01', '${COMPANY}', 'AE', 'Fic', 'Chief', '2024-01-01'),
      ('${E.mgr}', '${U.mgr}', 'K02', '${COMPANY}', 'AE', 'Fic', 'Manager', '2024-01-01'),
      ('${E.fin}', '${U.fin}', 'K03', '${COMPANY}', 'AE', 'Fic', 'Finance', '2024-01-01'),
      ('${E.fin2}', '${U.fin2}', 'K04', '${COMPANY}', 'AE', 'Fic', 'Financetwo', '2024-01-01'),
      ('${E.emp}', '${U.emp}', 'K05', '${COMPANY}', 'AE', 'Fic', 'Employee', '2024-02-01'),
      ('${E.other}', '${U.other}', 'K06', '${COMPANY}', 'AE', 'Fic', 'Other', '2024-02-01'),
      ('${E.orphan}', '${U.orphan}', 'K07', '${COMPANY}', 'AE', 'Fic', 'Nomanager', '2024-02-01'),
      ('${E.gone}', '${U.gone}', 'K08', '${COMPANY}', 'AE', 'Fic', 'Deactivated', '2024-02-01');
    update employees set manager_id = '${E.ceo}' where id in ('${E.mgr}', '${E.fin}', '${E.fin2}');
    update employees set manager_id = '${E.mgr}' where id in ('${E.emp}', '${E.other}', '${E.gone}');
    insert into user_roles (user_id, role, company_id) values
      ('${U.mgr}', 'line_manager', '${COMPANY}'), ('${U.ceo}', 'ceo', '${COMPANY}'), ('${U.fin}', 'finance', '${COMPANY}'), ('${U.hr}', 'hr_admin', '${COMPANY}');
    -- A second step for larger claims (above AED 1,000: Finance), so "between steps" is exercised. Fictional threshold for this test only.
    insert into approval_workflow_steps (workflow_id, step_order, approver_type, condition)
      select id, 2, 'role:finance', '{"amount_gt": 1000}'::jsonb from approval_workflows where company_id = '${COMPANY}' and entity_type = 'reimbursement_claim';
  `);
}

describe.each([
  { label: "BEFORE the fix (released main)", before: true },
  { label: "AFTER the fix", before: false },
])("claim and timesheet cancellation and approval ($label)", ({ before }) => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));

  /** A draft claim with one fictional expense per amount given (none = an empty draft). */
  async function draftClaim(owner: keyof typeof E, amounts: number[] = [2011.99]) {
    const id = randomUUID();
    await as(U[owner], `insert into reimbursement_claims (id, employee_id, currency) values ($1, $2, 'AED')`, [id, E[owner]]);
    let n = 0;
    for (const amount of amounts) {
      await as(U[owner], `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount, description) values ($1, $2, current_date, 'equipment', $3, 'Fictional expense')`, [id, ++n, amount]);
    }
    return id;
  }
  async function draftTimesheet(owner: keyof typeof E, entries = 1) {
    const id = randomUUID();
    const start = new Date(Date.UTC(2026, 0, 5) + Math.floor(Math.random() * 3000) * 7 * 86_400_000).toISOString().slice(0, 10);
    await as(U[owner], `insert into timesheets (id, employee_id, period_start, period_end) values ($1, $2, $3::date, $3::date + 6)`, [id, E[owner], start]);
    for (let i = 0; i < entries; i++) await as(U[owner], `insert into timesheet_entries (timesheet_id, work_date, hours, task_description) values ($1, $2::date + $3::int, 8, 'Fictional work')`, [id, start, i]);
    return id;
  }
  /** The released app's submit: a status update, then the routing call (two requests). */
  const legacySubmit = async (user: string, table: "reimbursement_claims" | "timesheets", type: string, id: string) => {
    await as(user, `update ${table} set status = 'submitted' where id = $1`, [id]);
    await as(user, `select create_initial_approval($1::approvable_entity, $2)`, [type, id]);
  };
  const legacyCancel = (user: string, table: "reimbursement_claims" | "timesheets", id: string) => as(user, `update ${table} set status = 'cancelled' where id = $1`, [id]);
  const decide = (user: string, approvalId: string, decision: "approved" | "rejected", comment: string | null = null) => as(user, `select decide_leave_approval($1, $2::approval_decision, $3)`, [approvalId, decision, comment]);
  const steps = (id: string) => admin<{ id: string; step_order: number; decision: string; approver_id: string | null; decided: boolean; comments: string | null }>(
    `select id, step_order, decision, approver_id, decided_at is not null as decided, comments from approvals where entity_id = '${id}' order by step_order`);
  const claim = async (id: string) => (await admin<{ status: string; total: number; lines: number }>(
    `select status, total_amount::float8 as total, (select count(*)::int from reimbursement_claim_lines l where l.claim_id = c.id) as lines from reimbursement_claims c where id = '${id}'`))[0]!;
  const timesheet = async (id: string) => (await admin<{ status: string; entries: number }>(
    `select status, (select count(*)::int from timesheet_entries e where e.timesheet_id = t.id) as entries from timesheets t where id = '${id}'`))[0]!;
  const pendingFor = async (user: string) => Number((await admin<{ n: string }>(`select count(*) as n from approvals where approver_id = '${user}' and decision = 'pending'`))[0]!.n);

  /** A second connection with its own open transaction as a signed-in person, for real cross-transaction ordering. */
  async function open(user: string) {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
    return client;
  }

  beforeAll(async () => {
    await build(db, before);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  // ------------------------------------------------------------------------------------------------ F-01, the released write path
  it("F-01 claim: cancelled through the released direct write, then the manager decides the step", async () => {
    const id = await draftClaim("emp", [87]);
    await legacySubmit(U.emp, "reimbursement_claims", "reimbursement_claim", id);
    const [step] = await steps(id);
    expect(step).toMatchObject({ step_order: 1, decision: "pending", approver_id: U.mgr });
    await legacyCancel(U.emp, "reimbursement_claims", id);

    if (before) {
      expect((await steps(id))[0]!.decision).toBe("pending"); // the defect: the step stays open
      expect(await pendingFor(U.mgr)).toBeGreaterThan(0);
      await decide(U.mgr, step!.id, "approved");
      expect((await claim(id)).status).toBe("approved"); // the defect: a withdrawn claim is approved
      return;
    }
    expect(await steps(id)).toEqual([expect.objectContaining({ decision: "cancelled", decided: true, comments: "Cancelled by requester" })]);
    await expect(decide(U.mgr, step!.id, "approved")).rejects.toThrow(ALREADY_DECIDED);
    await expect(decide(U.mgr, step!.id, "rejected", "late")).rejects.toThrow(ALREADY_DECIDED);
    expect((await claim(id)).status).toBe("cancelled");
    expect(await steps(id)).toEqual([expect.objectContaining({ decision: "cancelled", comments: "Cancelled by requester" })]);
  });

  it("F-01 timesheet: the same path; an approved timesheet writes no ledger entry", async () => {
    const id = await draftTimesheet("emp", 2);
    await legacySubmit(U.emp, "timesheets", "timesheet", id);
    const [step] = await steps(id);
    await legacyCancel(U.emp, "timesheets", id);
    const ledgers = async () => (await admin<{ n: number }>(`select (select count(*) from comp_day_ledger)::int + (select count(*) from leave_ledger)::int as n`))[0]!.n;
    const ledgerBefore = await ledgers();
    if (before) {
      await decide(U.mgr, step!.id, "approved");
      expect((await timesheet(id)).status).toBe("approved"); // the defect
      expect(await ledgers()).toBe(ledgerBefore);
      return;
    }
    expect((await steps(id))[0]).toMatchObject({ decision: "cancelled", decided: true });
    await expect(decide(U.mgr, step!.id, "approved")).rejects.toThrow(ALREADY_DECIDED);
    expect(await timesheet(id)).toEqual({ status: "cancelled", entries: 2 });

    // A normal timesheet approval still works and still creates no ledger entry.
    const ok = await draftTimesheet("other", 1);
    await as(U.other, `select submit_timesheet($1)`, [ok]);
    await decide(U.mgr, (await steps(ok))[0]!.id, "approved");
    expect((await timesheet(ok)).status).toBe("approved");
    expect(await ledgers()).toBe(ledgerBefore);
  });

  // ------------------------------------------------------------------------------------------------ F-02
  it("F-02: a claim with no expense", async () => {
    const id = await draftClaim("emp", []);
    if (before) {
      await legacySubmit(U.emp, "reimbursement_claims", "reimbursement_claim", id);
      expect(await claim(id)).toEqual({ status: "submitted", total: 0, lines: 0 }); // the defect: AED 0.00 in the manager's queue
      expect((await steps(id))[0]).toMatchObject({ decision: "pending", approver_id: U.mgr });
      return;
    }
    await expect(as(U.emp, `select submit_reimbursement_claim($1)`, [id])).rejects.toThrow(ADD_EXPENSE);
    await expect(as(U.emp, `update reimbursement_claims set status = 'submitted' where id = $1`, [id])).rejects.toThrow(ADD_EXPENSE); // the direct write as well
    expect(await claim(id)).toEqual({ status: "draft", total: 0, lines: 0 });
    expect(await steps(id)).toEqual([]);
    // Still an editable draft: add an expense and it goes through.
    await as(U.emp, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ($1, 1, current_date, 'meals', 45.5)`, [id]);
    expect((await as(U.emp, `select submit_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("submitted");
    expect(await claim(id)).toEqual({ status: "submitted", total: 45.5, lines: 1 });
    // The existing amount rule is unchanged: a zero or negative expense line is refused by the table itself.
    const other = await draftClaim("emp", []);
    await expect(as(U.emp, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ($1, 1, current_date, 'meals', 0)`, [other])).rejects.toThrow(/amount_check/);
  });

  // ------------------------------------------------------------------------------------------------ payroll export (the downstream effect)
  it("payroll export: a cancelled claim contributes no line, a valid approved claim exactly one, a rerun adds nothing", async () => {
    const cancelled = await draftClaim("emp", [2011.99]);
    await legacySubmit(U.emp, "reimbursement_claims", "reimbursement_claim", cancelled);
    const cancelledStep = (await steps(cancelled))[0]!;
    await legacyCancel(U.emp, "reimbursement_claims", cancelled);
    if (before) await decide(U.mgr, cancelledStep.id, "approved"); // on the released main this approves the withdrawn claim (step 2 is skipped below by Finance)
    else await expect(decide(U.mgr, cancelledStep.id, "approved")).rejects.toThrow(ALREADY_DECIDED);
    if (before) {
      const step2 = (await steps(cancelled)).find((s) => s.step_order === 2);
      if (step2) await decide(step2.approver_id!, step2.id, "approved");
    }

    const valid = await draftClaim("other", [87]);
    await legacySubmit(U.other, "reimbursement_claims", "reimbursement_claim", valid);
    await decide(U.mgr, (await steps(valid))[0]!.id, "approved");
    expect((await claim(valid)).status).toBe("approved");

    const run = randomUUID();
    const starter = before ? U.fin : U.hr; // (payroll roles, row 96 B10) on the current schema an HR Admin starts the draft
    await as(starter, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 1, 2031, $3)`, [run, COMPANY, starter]);
    await as(U.fin, `select generate_payroll_export_lines($1)`, [run]);
    await as(U.fin, `select generate_payroll_export_lines($1)`, [run]); // a simulated rerun
    const lines = async (claimId: string) => admin<{ amount: number }>(`select amount::float8 as amount from payroll_export_lines where source_reference_type = 'reimbursement_claim' and source_reference_id = '${claimId}'`);
    expect(await lines(valid)).toEqual([{ amount: 87 }]);
    if (before) expect(await lines(cancelled)).toEqual([{ amount: 2011.99 }]); // the defect reaches the export
    else expect(await lines(cancelled)).toEqual([]);
    await as(starter, `delete from payroll_export_runs where id = $1`, [run]); // a draft run: releases the valid claim for the other tests
  });

  // ------------------------------------------------------------------------------------------------ second QA round, item 3
  // A claim that was ALREADY submitted with no expense before this correction (the new submit rule only protects drafts). Built the way
  // history left it: submitted normally, then its expense removed by a trusted write, so both builds start from the same rows.
  it("QA2-3: a previously submitted claim with no expense cannot be approved, advanced or freshly routed; rejecting and cancelling still work", async () => {
    const legacyEmpty = async (amount = 40) => {
      const id = await draftClaim("emp", [amount]);
      await legacySubmit(U.emp, "reimbursement_claims", "reimbursement_claim", id);
      return id;
    };
    const strip = (id: string) => admin(`delete from reimbursement_claim_lines where claim_id = '${id}'`);
    const NO_EXPENSE_APPROVE = /This claim has no expense, so it cannot be approved\. Reject it, or ask the person who sent it to cancel it\./;
    const NO_EXPENSE_ROUTE = /This claim has no expense, so it cannot be sent for a decision\. Cancel it and start a new claim\./;

    // (a) waiting on its first step
    const a = await legacyEmpty();
    await strip(a);
    expect(await claim(a)).toEqual({ status: "submitted", total: 0, lines: 0 });
    const aStep = (await steps(a))[0]!;
    // (b) waiting on its second step (step one was approved while it still had an expense)
    const b = await legacyEmpty(2011.99);
    await decide(U.mgr, (await steps(b))[0]!.id, "approved");
    await strip(b);
    const bStep = (await steps(b))[1]!;
    expect(bStep).toMatchObject({ step_order: 2, decision: "pending" });
    // (c) submitted with no step at all (an earlier routing failure)
    const c = await draftClaim("emp", [40]);
    await as(U.emp, `update reimbursement_claims set status = 'submitted' where id = $1`, [c]);
    await strip(c);
    // (d), (e) two more like (a), to reject and to cancel
    const d = await legacyEmpty();
    await strip(d);
    const e = await legacyEmpty();
    await strip(e);

    if (before) {
      // The defect: all three paths succeed and the claim is approved at AED 0.00.
      await as(U.emp, `select create_initial_approval('reimbursement_claim', $1)`, [c]);
      expect((await steps(c)).map((x) => x.decision)).toEqual(["pending"]); // fresh routing
      await decide(U.mgr, aStep.id, "approved");
      expect(await claim(a)).toEqual({ status: "approved", total: 0, lines: 0 }); // approval
      await decide(bStep.approver_id!, bStep.id, "approved");
      expect((await claim(b)).status).toBe("approved"); // advancement to the end
      return;
    }

    await expect(decide(U.mgr, aStep.id, "approved")).rejects.toThrow(NO_EXPENSE_APPROVE);
    await expect(decide(bStep.approver_id!, bStep.id, "approved")).rejects.toThrow(NO_EXPENSE_APPROVE);
    await expect(as(U.emp, `select create_initial_approval('reimbursement_claim', $1)`, [c])).rejects.toThrow(NO_EXPENSE_ROUTE);
    await expect(as(U.emp, `select submit_reimbursement_claim($1)`, [c])).rejects.toThrow(NO_EXPENSE_ROUTE); // the repeat-submit path routes a step-less claim: refused too
    expect(await claim(a)).toEqual({ status: "submitted", total: 0, lines: 0 });
    expect((await claim(b)).status).toBe("pending_approval");
    expect(await claim(c)).toEqual({ status: "submitted", total: 0, lines: 0 });
    expect((await steps(a)).map((x) => x.decision)).toEqual(["pending"]);
    expect((await steps(b)).map((x) => x.decision)).toEqual(["approved", "pending"]);
    expect(await steps(c)).toEqual([]);
    // A repeat submit of one that IS waiting still answers "already submitted" and changes nothing.
    expect((await as(U.emp, `select submit_reimbursement_claim($1) as r`, [a])).rows[0].r).toBe("already_submitted");
    expect(await steps(a)).toHaveLength(1);

    // Zero export lines: none of them reaches a payroll run.
    const run = randomUUID();
    const starter = before ? U.fin : U.hr; // (payroll roles, row 96 B10) on the current schema an HR Admin starts the draft
    await as(starter, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 3, 2032, $3)`, [run, COMPANY, starter]);
    await as(U.fin, `select generate_payroll_export_lines($1)`, [run]);
    expect(await admin(`select 1 from payroll_export_lines where source_reference_type = 'reimbursement_claim' and source_reference_id in ('${a}', '${b}', '${c}', '${d}', '${e}')`)).toEqual([]);
    await as(starter, `delete from payroll_export_runs where id = $1`, [run]);

    // The legitimate ways out are untouched: the approver may reject, the owner may cancel (every case, with or without a step).
    await decide(U.mgr, (await steps(d))[0]!.id, "rejected", "No expense on it");
    expect((await claim(d)).status).toBe("rejected");
    for (const id of [a, b, c, e]) expect((await as(U.emp, `select cancel_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("cancelled");
    expect((await steps(a)).concat(await steps(b), await steps(e)).filter((x) => x.decision === "pending")).toEqual([]);
    // Nothing was disposed of automatically, and a valid claim is unaffected.
    const valid = await draftClaim("other", [87]);
    await as(U.other, `select submit_reimbursement_claim($1)`, [valid]);
    await decide(U.mgr, (await steps(valid))[0]!.id, "approved");
    expect(await claim(valid)).toEqual({ status: "approved", total: 87, lines: 1 });
  });

  if (before) return;

  // ================================================================================================ AFTER only
  it("submit and cancel in one call each: honest answers, safe to repeat, history kept", async () => {
    const id = await draftClaim("emp", [87]);
    expect((await as(U.emp, `select submit_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("submitted");
    expect((await as(U.emp, `select submit_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("already_submitted"); // duplicate submit / lost reply
    await as(U.emp, `select create_initial_approval('reimbursement_claim', $1)`, [id]); // the released app's second request, late: returns the same step
    expect(await steps(id)).toHaveLength(1);
    const audit = async () => Number((await admin<{ n: string }>(`select count(*) as n from audit_log where record_id = '${id}' or record_id in (select id from approvals where entity_id = '${id}')`))[0]!.n);
    const auditBefore = await audit();

    expect((await as(U.emp, `select cancel_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("cancelled");
    expect(await claim(id)).toEqual({ status: "cancelled", total: 87, lines: 1 });
    const [closed] = await steps(id);
    expect(closed).toMatchObject({ decision: "cancelled", decided: true, comments: "Cancelled by requester", approver_id: U.mgr });
    expect(await audit()).toBe(auditBefore + 2); // one audit row for the claim, one for the step: history is added to, never rewritten
    expect((await as(U.emp, `select cancel_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("already_cancelled"); // lost reply, retried
    expect(await audit()).toBe(auditBefore + 2);

    // A withdrawn claim is final: no resubmit, no new step, no reopening.
    await expect(as(U.emp, `select submit_reimbursement_claim($1)`, [id])).rejects.toThrow(/no longer a draft \(status: cancelled\)/);
    await expect(as(U.emp, `select create_initial_approval('reimbursement_claim', $1)`, [id])).resolves.toBeTruthy(); // idempotent: answers with the closed step, creates nothing
    expect(await steps(id)).toEqual([expect.objectContaining({ id: closed!.id, decision: "cancelled" })]);
    // No signed-in person can reopen the closed step or open another: not the requester, not the approver, by a decision or by a direct write.
    await expect(as(U.mgr, `select decide_leave_approval($1, 'approved', null)`, [closed!.id])).rejects.toThrow();
    for (const u of [U.emp, U.mgr, U.fin]) {
      const reopened = await as(u, `update approvals set decision = 'pending', decided_at = null where id = $1`, [closed!.id]).then((r) => r.rowCount, () => "refused");
      expect([0, "refused"]).toContain(reopened);
      await expect(as(u, `insert into approvals (entity_type, entity_id, step_order, approver_id) values ('reimbursement_claim', $1, 2, $2)`, [id, U.fin])).rejects.toThrow();
    }
    expect(await steps(id)).toEqual([expect.objectContaining({ id: closed!.id, decision: "cancelled", decided: true })]);
    expect((await claim(id)).status).toBe("cancelled");
  });

  it("normal approval and rejection are unchanged (single step)", async () => {
    const a = await draftClaim("emp", [87]);
    await as(U.emp, `select submit_reimbursement_claim($1)`, [a]);
    await decide(U.mgr, (await steps(a))[0]!.id, "approved", "Fine");
    expect((await claim(a)).status).toBe("approved");
    expect((await steps(a))[0]).toMatchObject({ decision: "approved", comments: "Fine" });

    const b = await draftClaim("emp", [45]);
    await as(U.emp, `select submit_reimbursement_claim($1)`, [b]);
    await decide(U.mgr, (await steps(b))[0]!.id, "rejected", "No receipt");
    expect((await claim(b)).status).toBe("rejected");
    expect((await steps(b))[0]).toMatchObject({ decision: "rejected", comments: "No receipt" });

    // After a final decision: cancel is refused with the status, nothing changes, and a repeated decision is refused.
    await expect(as(U.emp, `select cancel_reimbursement_claim($1)`, [a])).rejects.toThrow(/can no longer be cancelled \(status: approved\)/);
    await expect(as(U.emp, `select cancel_reimbursement_claim($1)`, [b])).rejects.toThrow(/can no longer be cancelled \(status: rejected\)/);
    await expect(decide(U.mgr, (await steps(a))[0]!.id, "rejected")).rejects.toThrow(ALREADY_DECIDED);
    expect((await claim(a)).status).toBe("approved");
    expect((await steps(a))[0]).toMatchObject({ decision: "approved", comments: "Fine" });
  });

  it("multi-step: cancelled between steps keeps step 1 as decided and closes only the open step", async () => {
    const id = await draftClaim("emp", [2011.99]); // above the fictional AED 1,000 threshold: manager, then Finance
    await as(U.emp, `select submit_reimbursement_claim($1)`, [id]);
    const [s1] = await steps(id);
    await decide(U.mgr, s1!.id, "approved", "Step one");
    expect((await claim(id)).status).toBe("pending_approval");
    const s2 = (await steps(id))[1]!;
    expect(s2).toMatchObject({ step_order: 2, decision: "pending", approver_id: U.fin });
    const s1Before = (await admin(`select decided_at, comments, created_at from approvals where id = '${s1!.id}'`))[0];

    expect((await as(U.emp, `select cancel_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("cancelled");
    expect((await admin(`select decided_at, comments, created_at from approvals where id = '${s1!.id}'`))[0]).toEqual(s1Before); // untouched
    expect(await steps(id)).toEqual([expect.objectContaining({ decision: "approved", comments: "Step one" }), expect.objectContaining({ decision: "cancelled", comments: "Cancelled by requester" })]);
    await expect(decide(U.fin, s2.id, "approved")).rejects.toThrow(ALREADY_DECIDED);
    expect((await claim(id)).status).toBe("cancelled");
    expect(await pendingFor(U.fin)).toBe(0);

    // And the full two-step approval still completes.
    const ok = await draftClaim("other", [1500]);
    await as(U.other, `select submit_reimbursement_claim($1)`, [ok]);
    await decide(U.mgr, (await steps(ok))[0]!.id, "approved");
    await decide(U.fin, (await steps(ok))[1]!.id, "approved");
    expect((await claim(ok)).status).toBe("approved");
  });

  it("executive routing and anti-self-approval are unchanged", async () => {
    const id = await draftClaim("ceo", [87]);
    await as(U.ceo, `select submit_reimbursement_claim($1)`, [id]);
    expect((await steps(id))[0]).toMatchObject({ approver_id: U.fin, decision: "pending" }); // a CEO's claim goes straight to Finance
    await expect(decide(U.ceo, (await steps(id))[0]!.id, "approved")).rejects.toThrow(/Only the assigned approver may decide this/);
    await expect(decide(U.mgr, (await steps(id))[0]!.id, "approved")).rejects.toThrow(/Only the assigned approver may decide this/);
    await decide(U.fin, (await steps(id))[0]!.id, "approved");
    expect((await claim(id)).status).toBe("approved");
  });

  it("only the owner with an active account can submit or cancel; a failed routing leaves an editable draft", async () => {
    const id = await draftClaim("emp", [87]);
    for (const stranger of [U.other, U.mgr, U.hr, U.fin]) {
      await expect(as(stranger, `select submit_reimbursement_claim($1)`, [id])).rejects.toThrow(/not found, or it is not yours/);
    }
    await as(U.emp, `select submit_reimbursement_claim($1)`, [id]);
    for (const stranger of [U.other, U.mgr, U.hr, U.fin]) {
      await expect(as(stranger, `select cancel_reimbursement_claim($1)`, [id])).rejects.toThrow(/not found, or it is not yours/);
      await expect(as(stranger, `update reimbursement_claims set status = 'cancelled' where id = $1 returning id`, [id])).resolves.toMatchObject({ rowCount: 0 });
    }
    expect((await claim(id)).status).toBe("submitted");
    await expect(db.asUser(null, (q) => q(`select cancel_reimbursement_claim($1)`, [id]))).rejects.toThrow(/permission denied/);

    // A deactivated account (its session may still exist) can neither cancel nor submit, and its approver cannot be bypassed.
    const theirs = await draftClaim("gone", [87]);
    await as(U.gone, `select submit_reimbursement_claim($1)`, [theirs]);
    await db.seed(`update profiles set is_active = false, account_status = 'deactivated' where id = '${U.gone}'`);
    await expect(as(U.gone, `select cancel_reimbursement_claim($1)`, [theirs])).rejects.toThrow(/account is not active/);
    await expect(as(U.gone, `select submit_reimbursement_claim($1)`, [theirs])).rejects.toThrow(/account is not active/);
    expect((await claim(theirs)).status).toBe("submitted");
    await db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${U.gone}'`);
    // A deactivated approver cannot decide (existing guard), the step stays open for when routing is corrected.
    await db.seed(`update profiles set is_active = false, account_status = 'deactivated' where id = '${U.mgr}'`);
    await expect(decide(U.mgr, (await steps(theirs))[0]!.id, "approved")).rejects.toThrow(/not active/);
    await db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${U.mgr}'`);
    expect((await steps(theirs))[0]!.decision).toBe("pending");

    // Routing failure (nobody can decide it): one transaction, so the claim is still a draft with its expense, and can be submitted once routing exists.
    await db.seed(`update employees set manager_id = null where id = '${E.orphan}'`);
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${U.ceo}' and role = 'ceo'`);
    const stuck = await draftClaim("orphan", [87]);
    await expect(as(U.orphan, `select submit_reimbursement_claim($1)`, [stuck])).rejects.toThrow(/No approver could be resolved/);
    expect(await claim(stuck)).toEqual({ status: "draft", total: 87, lines: 1 });
    expect(await steps(stuck)).toEqual([]);
    await db.seed(`update user_roles set revoked_at = null where user_id = '${U.ceo}' and role = 'ceo'; update employees set manager_id = '${E.mgr}' where id = '${E.orphan}'`);
    expect((await as(U.orphan, `select submit_reimbursement_claim($1) as r`, [stuck])).rows[0].r).toBe("submitted");
  });

  it("a record left 'submitted' with no step by an earlier routing failure is routed by the next submit, not stranded", async () => {
    const id = await draftClaim("emp", [87]);
    await as(U.emp, `update reimbursement_claims set status = 'submitted' where id = $1`, [id]); // the released app's first request; its second never arrived
    expect(await steps(id)).toEqual([]);
    expect((await as(U.emp, `select submit_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("already_submitted");
    expect(await steps(id)).toEqual([expect.objectContaining({ decision: "pending", approver_id: U.mgr })]);
    // The released app's own recovery (cancel after a routing failure) still works and cannot cancel a different, decided claim.
    const decided = await draftClaim("emp", [45]);
    await as(U.emp, `select submit_reimbursement_claim($1)`, [decided]);
    await decide(U.mgr, (await steps(decided))[0]!.id, "approved");
    await expect(as(U.emp, `update reimbursement_claims set status = 'cancelled' where id = $1 returning id`, [decided])).resolves.toMatchObject({ rowCount: 0 });
    expect((await claim(decided)).status).toBe("approved");
  });

  // ------------------------------------------------------------------------------------------------ races
  it("race, decision first: the cancel waits, then is refused because the claim is decided", async () => {
    const id = await draftClaim("emp", [87]);
    await as(U.emp, `select submit_reimbursement_claim($1)`, [id]);
    const step = (await steps(id))[0]!;
    const approver = await open(U.mgr);
    let late: Promise<unknown>;
    try {
      await approver.query(`select decide_leave_approval($1, 'approved', null)`, [step.id]); // in flight, not committed
      late = as(U.emp, `select cancel_reimbursement_claim($1)`, [id]).then(() => "cancelled", (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 300)); // the cancel is now waiting on the claim's row
      await approver.query("commit");
    } finally {
      await approver.end();
    }
    expect(await late).toMatch(/can no longer be cancelled \(status: approved\)/);
    expect((await claim(id)).status).toBe("approved");
    expect((await steps(id))[0]!.decision).toBe("approved");
  });

  it("race, the narrow window where a decision holds only the step: the cancel is refused at once, nothing waits and nothing deadlocks", async () => {
    const id = await draftClaim("emp", [87]);
    await as(U.emp, `select submit_reimbursement_claim($1)`, [id]);
    const step = (await steps(id))[0]!;
    const holder = await open(U.mgr);
    try {
      await holder.query("rollback"); // decide_leave_approval() is a definer function: take its first lock the same way (no user write policy on approvals)
      await holder.query("begin");
      expect((await holder.query(`select 1 from approvals where id = $1 for update`, [step.id])).rowCount).toBe(1);
      await expect(as(U.emp, `select cancel_reimbursement_claim($1)`, [id])).rejects.toThrow(BEING_DECIDED);
      await expect(as(U.emp, `update reimbursement_claims set status = 'cancelled' where id = $1`, [id])).rejects.toThrow(BEING_DECIDED); // the direct write too
      await holder.query("rollback");
    } finally {
      await holder.end();
    }
    expect((await claim(id)).status).toBe("submitted"); // nothing half-done; the person can cancel again
    expect((await as(U.emp, `select cancel_reimbursement_claim($1) as r`, [id])).rows[0].r).toBe("cancelled");
  });

  it("race, cancellation first: the decision waits, then finds the step closed", async () => {
    const id = await draftClaim("emp", [87]);
    await as(U.emp, `select submit_reimbursement_claim($1)`, [id]);
    const step = (await steps(id))[0]!;
    const owner = await open(U.emp);
    let late: Promise<unknown>;
    try {
      await owner.query(`select cancel_reimbursement_claim($1)`, [id]); // in flight, not committed
      late = decide(U.mgr, step.id, "approved").then(() => "approved", (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 300)); // the decision is now waiting on the step's lock
      await owner.query("commit");
    } finally {
      await owner.end();
    }
    expect(await late).toMatch(ALREADY_DECIDED);
    expect((await claim(id)).status).toBe("cancelled");
    expect((await steps(id))[0]!.decision).toBe("cancelled");
  });

  it("race, truly concurrent (20 rounds): exactly one outcome, never a mixed state", async () => {
    const outcomes = { approved: 0, cancelled: 0 };
    for (let i = 0; i < 20; i++) {
      const id = await draftClaim("emp", [87]);
      await as(U.emp, `select submit_reimbursement_claim($1)`, [id]);
      const step = (await steps(id))[0]!;
      const results = await Promise.allSettled([decide(U.mgr, step.id, "approved"), as(U.emp, `select cancel_reimbursement_claim($1)`, [id])]);
      const c = await claim(id);
      const s = (await steps(id))[0]!;
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1); // exactly one of the two calls succeeded
      if (results[0].status === "fulfilled") expect([c.status, s.decision]).toEqual(["approved", "approved"]);
      else expect([c.status, s.decision]).toEqual(["cancelled", "cancelled"]);
      outcomes[c.status as "approved" | "cancelled"]++;
    }
    expect(outcomes.approved + outcomes.cancelled).toBe(20);
  });

  it("race, two concurrent submits and two concurrent decisions: one step, one decision", async () => {
    const id = await draftClaim("emp", [87]);
    const submits = await Promise.allSettled([as(U.emp, `select submit_reimbursement_claim($1) as r`, [id]), as(U.emp, `select submit_reimbursement_claim($1) as r`, [id])]);
    expect(submits.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await steps(id)).toHaveLength(1);
    const step = (await steps(id))[0]!;
    const decisions = await Promise.allSettled([decide(U.mgr, step.id, "approved"), decide(U.mgr, step.id, "rejected", "second tab")]);
    expect(decisions.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const final = (await steps(id))[0]!.decision;
    expect((await claim(id)).status).toBe(final);
  });

  it("the last expense cannot be removed while a submit is in flight, in either order", async () => {
    // Submit first: the removal waits, then is refused because the claim is no longer a draft.
    const a = await draftClaim("emp", [87]);
    const submitting = await open(U.emp);
    let removal: Promise<unknown>;
    try {
      await submitting.query(`select submit_reimbursement_claim($1)`, [a]);
      removal = as(U.emp, `delete from reimbursement_claim_lines where claim_id = $1 returning id`, [a]).then((r) => `deleted ${r.rowCount}`, (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 300));
      await submitting.query("commit");
    } finally {
      await submitting.end();
    }
    // The line's own policy re-checks the claim after the wait (zero rows), or the lock trigger refuses it: either way the line is still there.
    expect(await removal).toMatch(/deleted 0|only be changed while the claim is a draft/);
    expect(await claim(a)).toEqual({ status: "submitted", total: 87, lines: 1 });

    // Removal first: the submit waits, then is refused because there is no expense left; the claim is still a draft.
    const b = await draftClaim("emp", [87]);
    const removing = await open(U.emp);
    let submit: Promise<unknown>;
    try {
      await removing.query(`delete from reimbursement_claim_lines where claim_id = $1`, [b]);
      submit = as(U.emp, `select submit_reimbursement_claim($1)`, [b]).then(() => "submitted", (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 300));
      await removing.query("commit");
    } finally {
      await removing.end();
    }
    expect(await submit).toMatch(ADD_EXPENSE);
    expect(await claim(b)).toEqual({ status: "draft", total: 0, lines: 0 });
    expect(await steps(b)).toEqual([]);
  });

  it("timesheet: submit and cancel in one call each, an empty one is refused, a stranger is refused", async () => {
    const empty = await draftTimesheet("emp", 0);
    await expect(as(U.emp, `select submit_timesheet($1)`, [empty])).rejects.toThrow(/Add at least one entry before submitting/);
    const id = await draftTimesheet("emp", 2);
    await expect(as(U.other, `select submit_timesheet($1)`, [id])).rejects.toThrow(/not found, or it is not yours/);
    expect((await as(U.emp, `select submit_timesheet($1) as r`, [id])).rows[0].r).toBe("submitted");
    expect((await as(U.emp, `select submit_timesheet($1) as r`, [id])).rows[0].r).toBe("already_submitted");
    expect(await steps(id)).toHaveLength(1);
    await expect(as(U.other, `select cancel_timesheet($1)`, [id])).rejects.toThrow(/not found, or it is not yours/);
    expect((await as(U.emp, `select cancel_timesheet($1) as r`, [id])).rows[0].r).toBe("cancelled");
    expect((await as(U.emp, `select cancel_timesheet($1) as r`, [id])).rows[0].r).toBe("already_cancelled");
    expect(await timesheet(id)).toEqual({ status: "cancelled", entries: 2 });
    expect((await steps(id))[0]).toMatchObject({ decision: "cancelled", comments: "Cancelled by requester" });
    await expect(decide(U.mgr, (await steps(id))[0]!.id, "approved")).rejects.toThrow(ALREADY_DECIDED);
    const rejected = await draftTimesheet("emp", 1);
    await as(U.emp, `select submit_timesheet($1)`, [rejected]);
    await decide(U.mgr, (await steps(rejected))[0]!.id, "rejected", "Wrong week");
    expect((await timesheet(rejected)).status).toBe("rejected");
    await expect(as(U.emp, `select cancel_timesheet($1)`, [rejected])).rejects.toThrow(/can no longer be cancelled \(status: rejected\)/);
  });

  it("Leave is untouched: submit, approve, cancel and a pending cancel behave as before", async () => {
    await db.seed(`
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        select gen_random_uuid(), 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.ceo}', now()
        where not exists (select 1 from policy_versions where country_code = 'AE' and policy_type = 'leave_rules');
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
        select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where country_code = 'AE' and policy_type = 'leave_rules'
        on conflict do nothing;
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${E.emp}', 'annual', '2026-01-01', 'accrual', 10, '${U.hr}');
    `);
    const request = async (offset: number) => {
      const id = randomUUID();
      const day = new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
      await db.seed(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${id}', '${E.emp}', 'annual', '${day}', '${day}', 1, 'submitted')`);
      await as(U.emp, `select create_initial_approval('leave_request', $1)`, [id]);
      await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the days on record
      return id;
    };
    const balance = async () => Number((await admin<{ v: string }>(`select coalesce(sum(amount_days), 0) as v from leave_ledger where employee_id = '${E.emp}' and leave_type_code = 'annual'`))[0]!.v);
    const a = await request(40);
    await decide(U.mgr, (await steps(a))[0]!.id, "approved");
    expect(await balance()).toBe(9);
    // HR Batch 1 round 2 (owner answer 14). OLD: the employee's own call returned the day. NEW: the call asks and returns nothing; the manager's approval returns it.
    await as(U.emp, `select cancel_leave_request($1)`, [a]);
    expect(await balance()).toBe(9);
    await cancelLeaveWithApproval(db, U.emp, a);
    expect(await balance()).toBe(10);
    const b = await request(50);
    await as(U.emp, `select cancel_leave_request($1)`, [b]);
    expect((await steps(b))[0]).toMatchObject({ decision: "cancelled" });
    await expect(decide(U.mgr, (await steps(b))[0]!.id, "approved")).rejects.toThrow(ALREADY_DECIDED);
  });

  it("no step is left open by anything above, and my_stale_approval_ids is empty for everyone", async () => {
    const open = await admin<{ n: string }>(`
      select count(*) as n from approvals a where a.decision = 'pending' and (
        (a.entity_type = 'reimbursement_claim' and not exists (select 1 from reimbursement_claims c where c.id = a.entity_id and c.status in ('submitted', 'pending_approval')))
        or (a.entity_type = 'timesheet' and not exists (select 1 from timesheets t where t.id = a.entity_id and t.status in ('submitted', 'pending_approval'))))`);
    expect(Number(open[0]!.n)).toBe(0);
    for (const u of [U.mgr, U.fin, U.ceo]) expect((await db.asUser(u, (q) => q(`select * from my_stale_approval_ids()`))).rows).toEqual([]);
  });
});

// ==================================================================================================== populated history + owner packs
describe("installing on a database that already holds mismatches (no silent repair) and the owner packs", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
  const pack = (file: string) => readFileSync(path.join(MANUAL_SQL, file), "utf8");
  const info = async (file: string) => Object.fromEntries((await admin<{ check_name: string; result: string; kind: string }>(pack(file))).map((r) => [r.check_name, r]));
  let staleClaim = "";
  let staleStep = "";
  let exportedClaim = "";
  let snapshot: unknown;

  const everything = () => admin(`
    select 'claim' as t, id::text, status::text as s, total_amount::text as x, coalesce(decided_at::text, '') as d from reimbursement_claims
    union all select 'timesheet', id::text, status::text, '', coalesce(decided_at::text, '') from timesheets
    union all select 'approval', id::text, decision::text, coalesce(comments, ''), coalesce(decided_at::text, '') from approvals
    union all select 'line', id::text, amount::text, source_reference_id::text, '' from payroll_export_lines
    union all select 'run', id::text, status::text, coalesce(sent_at::text, ''), coalesce(authorized_at::text, '') from payroll_export_runs
    order by 1, 2`);

  beforeAll(async () => {
    await build(db, true);
    const mk = async (owner: keyof typeof E, amount: number) => {
      const id = randomUUID();
      await as(U[owner], `insert into reimbursement_claims (id, employee_id, currency) values ($1, $2, 'AED')`, [id, E[owner]]);
      await as(U[owner], `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ($1, 1, current_date, 'equipment', $2)`, [id, amount]);
      await as(U[owner], `update reimbursement_claims set status = 'submitted' where id = $1`, [id]);
      await as(U[owner], `select create_initial_approval('reimbursement_claim', $1)`, [id]);
      return id;
    };
    const step = async (id: string) => (await admin<{ id: string }>(`select id from approvals where entity_id = '${id}' and decision = 'pending'`))[0]!.id;
    // 1. cancelled with its step left pending (the F-01 residue)
    staleClaim = await mk("emp", 87);
    staleStep = await step(staleClaim);
    await as(U.emp, `update reimbursement_claims set status = 'cancelled' where id = $1`, [staleClaim]);
    // 2. cancelled, then approved from the stale queue, then exported (history can show it: the audit log has the cancel before the approval)
    exportedClaim = await mk("other", 99);
    const s = await step(exportedClaim);
    await as(U.other, `update reimbursement_claims set status = 'cancelled' where id = $1`, [exportedClaim]);
    await as(U.mgr, `select decide_leave_approval($1, 'approved', null)`, [s]);
    const run = randomUUID();
    await as(U.fin, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 2, 2031, $3)`, [run, COMPANY, U.fin]);
    await as(U.fin, `select generate_payroll_export_lines($1)`, [run]);
    // 3. an empty claim submitted at 0.00, 4. a submitted claim with no step, 5. a cancelled timesheet with its step pending, 6. a healthy pending claim
    const empty = randomUUID();
    await as(U.emp, `insert into reimbursement_claims (id, employee_id, currency) values ($1, $2, 'AED')`, [empty, E.emp]);
    await as(U.emp, `update reimbursement_claims set status = 'submitted' where id = $1`, [empty]);
    await as(U.emp, `select create_initial_approval('reimbursement_claim', $1)`, [empty]);
    const noStep = randomUUID();
    await as(U.emp, `insert into reimbursement_claims (id, employee_id, currency) values ($1, $2, 'AED')`, [noStep, E.emp]);
    await as(U.emp, `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ($1, 1, current_date, 'meals', 12)`, [noStep]);
    await as(U.emp, `update reimbursement_claims set status = 'submitted' where id = $1`, [noStep]);
    const ts = randomUUID();
    await as(U.emp, `insert into timesheets (id, employee_id, period_start, period_end) values ($1, $2, '2026-03-02', '2026-03-08')`, [ts, E.emp]);
    await as(U.emp, `update timesheets set status = 'submitted' where id = $1`, [ts]);
    await as(U.emp, `select create_initial_approval('timesheet', $1)`, [ts]);
    await as(U.emp, `update timesheets set status = 'cancelled' where id = $1`, [ts]);
    await mk("other", 45);
    snapshot = await everything();
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("the preflight counts each mismatch before anything is installed and changes nothing", async () => {
    const r = await info("c1appr_00_preflight_readonly.sql");
    expect(r["cancelled expense claims that still have a pending approval step"]!.result).toBe("1");
    expect(r["cancelled timesheets that still have a pending approval step"]!.result).toBe("1");
    expect(r["submitted or pending expense claims with no pending approval step"]!.result).toBe("1");
    expect(r["submitted or pending expense claims with no expense line (total 0.00)"]!.result).toBe("1");
    expect(r["approved expense claims whose history shows a cancellation before the approval"]!.result).toBe("1");
    expect(r["... of which already on a payroll export line"]!.result).toBe("1");
    expect(r["already installed? (the three triggers present)"]!.result).toBe("not yet");
    expect(Object.values(r).every((x) => !/[0-9a-f]{8}-[0-9a-f]{4}/.test(x.result))).toBe(true); // counts only: no ids, names or amounts
    expect(await everything()).toEqual(snapshot);
  });

  it("installing, twice, changes no existing row; the stale step is hidden from its approver's queue and cannot be decided", async () => {
    await db.applyMigration(FIX);
    await db.applyMigration(FIX); // repeatable
    await db.seed(readFileSync(path.resolve(import.meta.dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8"));
    expect(await everything()).toEqual(snapshot); // no silent historical repair

    const stale = (await db.asUser(U.mgr, (q) => q(`select * from my_stale_approval_ids() as id`))).rows.map((x: { id: string }) => x.id);
    expect(stale).toContain(staleStep);
    expect(stale).toHaveLength(2); // the cancelled claim's step and the cancelled timesheet's step; the healthy ones are not listed
    expect((await db.asUser(U.fin, (q) => q(`select * from my_stale_approval_ids()`))).rows).toEqual([]); // only the caller's own steps
    await expect(as(U.mgr, `select decide_leave_approval($1, 'approved', null)`, [staleStep])).rejects.toThrow(WITHDRAWN);
    await expect(as(U.mgr, `select decide_leave_approval($1, 'rejected', 'late')`, [staleStep])).rejects.toThrow(WITHDRAWN);
    expect(await everything()).toEqual(snapshot); // a refused decision leaves the old rows exactly as they were (owner decision, not a repair)

    // The claim that was submitted empty before the install: its step is still there, but it cannot be approved; nothing was disposed of.
    const emptyStep = (await admin<{ id: string }>(`select a.id from approvals a join reimbursement_claims c on c.id = a.entity_id where a.entity_type = 'reimbursement_claim' and a.decision = 'pending' and c.status = 'submitted' and not exists (select 1 from reimbursement_claim_lines l where l.claim_id = c.id)`));
    expect(emptyStep).toHaveLength(1);
    await expect(as(U.mgr, `select decide_leave_approval($1, 'approved', null)`, [emptyStep[0]!.id])).rejects.toThrow(/has no expense, so it cannot be approved/);
    expect(await everything()).toEqual(snapshot);

    const v = await info("c1appr_20_verify_readonly.sql");
    for (const row of Object.values(v).filter((x) => x.kind === "check")) expect(row.result, row.check_name).toBe("OK");
    expect(v["expense claims waiting for a decision with no expense (cannot be approved; reject or cancel: owner or approver decision, nothing automatic)"]!.result).toBe("1");
    const p = await info("c1appr_00_preflight_readonly.sql");
    expect(p["already installed? (the three triggers present)"]!.result).toBe("yes (re-apply is safe)");
    expect(p["cancelled expense claims that still have a pending approval step"]!.result).toBe("1"); // still reported after install
  });

  it("the preservation check proves nothing moved; the rollback restores the released behaviour; re-applying restores the fix", async () => {
    const before = await admin(pack("c1appr_05_preservation_check_readonly.sql"));
    await expect(db.seed(`set c1appr.confirm_old_build_deployed = '';\n` + pack("c1appr_90_rollback.sql"))).rejects.toThrow(/Refused\. This removes functions the corrected web build needs/);
    await db.seed("rollback");
    expect(await admin(pack("c1appr_05_preservation_check_readonly.sql"))).toEqual(before); // a refused rollback changed nothing
    const ack = `set c1appr.confirm_old_build_deployed = 'yes';\n`;
    await db.seed(ack + pack("c1appr_90_rollback.sql"));
    await db.seed(ack + pack("c1appr_90_rollback.sql")); // safe twice
    expect(await admin(pack("c1appr_05_preservation_check_readonly.sql"))).toEqual(before);
    expect(await everything()).toEqual(snapshot);
    const v = await info("c1appr_20_verify_readonly.sql");
    expect(Object.values(v).some((x) => x.kind === "check" && x.result !== "OK")).toBe(true); // verify reports it is not installed
    await expect(db.asUser(U.emp, (q) => q(`select cancel_reimbursement_claim($1)`, [staleClaim]))).rejects.toThrow(/does not exist/);

    await db.applyMigration(FIX);
    await db.seed(readFileSync(path.resolve(import.meta.dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8"));
    expect(await admin(pack("c1appr_05_preservation_check_readonly.sql"))).toEqual(before);
    for (const row of Object.values(await info("c1appr_20_verify_readonly.sql")).filter((x) => x.kind === "check")) expect(row.result, row.check_name).toBe("OK");
    await expect(as(U.mgr, `select decide_leave_approval($1, 'approved', null)`, [staleStep])).rejects.toThrow(WITHDRAWN);
  });
});
