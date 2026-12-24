import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";

// Fix: 20270120000200_cancel_leave_comp_reversal_note.sql. cancel_leave_request() wrote a 'note' into comp_day_ledger, which has no such column, so an employee could not
// cancel their own APPROVED future leave that had consumed comp days. BEFORE = every migration before the fix; AFTER = all migrations. Every call here COMMITS
// (asUserCommit) so the stored state is read back afterwards with plain superuser reads, never inside the failing transaction.
const FIX = "20270120000200_cancel_leave_comp_reversal_note.sql";
const REFERENCE_DAY = Date.now();
const daysAfterReference = (n: number) => new Date(REFERENCE_DAY + n * 86_400_000).toISOString().slice(0, 10);

const COMPANY = randomUUID();
const POLICY = randomUUID();
const USER_HR = randomUUID();
const USER_CEO = randomUUID();
const USER_MGR = randomUUID();
const USER_OTHER = randomUUID();
const EMP_MGR = randomUUID();
const EMP_OTHER = randomUUID();
const WHO = ["comp", "annual", "started", "pending"] as const;
type Who = (typeof WHO)[number];
const users = Object.fromEntries(WHO.map((w) => [w, randomUUID()])) as Record<Who, string>;
const emps = Object.fromEntries(WHO.map((w) => [w, randomUUID()])) as Record<Who, string>;

const NOT_FOUND = /Leave request not found, or it is not yours to cancel/;
const NOT_CANCELLABLE = /This request can no longer be cancelled \(status: cancelled\)/;
const STARTED = /An approved request can only be cancelled before it starts/;
const NO_NOTE = /column "note" of relation "comp_day_ledger" does not exist/;

async function build(db: RlsTestDatabase, before: boolean) {
  if (before) await db.setupBefore(FIX);
  else await db.setup();
  const empRows = [
    ...WHO.map((w, i) => `('${emps[w]}', '${users[w]}', 'C${i + 1}0', '${COMPANY}', 'AE', 'Fic${i}', 'Employee', '2024-02-01')`),
    `('${EMP_MGR}', '${USER_MGR}', 'C90', '${COMPANY}', 'AE', 'Fic', 'Manager', '2024-01-01')`,
    `('${EMP_OTHER}', '${USER_OTHER}', 'C91', '${COMPANY}', 'AE', 'Fic', 'Other', '2024-02-01')`,
  ].join(",");
  const userRows = [USER_HR, USER_CEO, USER_MGR, USER_OTHER, ...Object.values(users)].map((u) => `('${u}', '${u}@example.test')`).join(",");
  await db.seed(`
    insert into auth.users (id, email) values ${userRows};
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${COMPANY}', 'Fictional Co LLC', 'AE', 'AED');
    insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ${empRows};
    insert into user_roles (user_id, role, company_id) values ('${USER_MGR}', 'line_manager', '${COMPANY}'), ('${USER_HR}', 'hr_admin', '${COMPANY}'), ('${USER_CEO}', 'ceo', '${COMPANY}');
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${USER_HR}', '${USER_CEO}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual');
    insert into deduction_priority_rules (company_id, leave_type_code, source_ledger, priority_order, effective_from)
      values ('${COMPANY}', 'annual', 'comp_day', 1, '2026-01-01'), ('${COMPANY}', 'annual', 'leave_ledger', 2, '2026-01-01');
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by)
      select id, 'annual', '2026-01-01', 'accrual', 10, '${USER_HR}' from employees where id in (${WHO.map((w) => `'${emps[w]}'`).join(",")});
    insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${emps.comp}', '2026-01-01', 'earned', 2, 'holiday_worked', '2099-01-01', '${USER_HR}'); -- dated: a credit with no date is not used by a booking (HR Batch 1 round 2, Q07)
  `);
}

describe.each([
  { label: "BEFORE the fix", before: true },
  { label: "AFTER the fix", before: false },
])("cancel_leave_request, comp-day reversal ($label)", ({ before }) => {
  const db = new RlsTestDatabase();
  let workflowId = "";

  async function seedRequest(who: Who, days: number, opts: { start?: string; status?: string } = {}) {
    const requestId = randomUUID();
    const approvalId = randomUUID();
    const start = opts.start ?? daysAfterReference(30);
    const end = opts.start ? start : daysAfterReference(29 + days);
    await db.seed(`
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days)
        values ('${requestId}', '${emps[who]}', 'annual', '${start}', '${end}', ${days});
      insert into approvals (id, entity_type, entity_id, workflow_id, step_order, approver_id)
        values ('${approvalId}', 'leave_request', '${requestId}', '${workflowId}', 1, '${USER_HR}');
    `);
    return { requestId, approvalId };
  }
  const approve = (approvalId: string) => db.asUserCommit(USER_HR, (q) => q("select decide_leave_approval($1, 'approved', null)", [approvalId]));
  const cancel = (userId: string, requestId: string) => db.asUserCommit(userId, (q) => q("select cancel_leave_request($1)", [requestId]));

  async function state(who: Who, requestId: string) {
    const r = await db.seed(`select status from leave_requests where id = '${requestId}'`);
    const a = await db.seed(`select decision from approvals where entity_id = '${requestId}' order by step_order`);
    const comp = await db.seed(`select id, entry_type, days::float8 as days, reversal_of_id from comp_day_ledger where reference_id = '${requestId}' order by created_at, id`);
    const leave = await db.seed(`select id, entry_type, amount_days::float8 as amount, reversal_of_id, note from leave_ledger where reference_id = '${requestId}' order by created_at, id`);
    const cb = await db.seed(`select coalesce(sum(days),0)::float8 as v from comp_day_ledger where employee_id = '${emps[who]}'`);
    const lb = await db.seed(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id = '${emps[who]}' and leave_type_code = 'annual'`);
    return { status: r.rows[0]?.status, decisions: a.rows.map((x) => x.decision), comp: comp.rows, leave: leave.rows, compBalance: cb.rows[0].v, annualBalance: lb.rows[0].v };
  }

  beforeAll(async () => {
    await build(db, before);
    const { rows } = await db.seed(`select id from approval_workflows where company_id = '${COMPANY}' and entity_type = 'leave_request'`);
    workflowId = rows[0]?.id;
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 60_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("comp-backed approved future leave (2 comp days + 1 annual day): deductions are real, then cancel", async () => {
    const { requestId, approvalId } = await seedRequest("comp", 3);
    await approve(approvalId);
    const approved = await state("comp", requestId);
    expect(approved.status).toBe("approved");
    expect(approved.decisions).toEqual(["approved"]);
    expect(approved.comp).toHaveLength(1);
    expect(approved.comp[0]).toMatchObject({ entry_type: "redeemed", days: -2, reversal_of_id: null });
    expect(approved.leave).toHaveLength(1);
    expect(approved.leave[0]).toMatchObject({ entry_type: "deduction", amount: -1, reversal_of_id: null });
    expect(approved.compBalance).toBe(0);
    expect(approved.annualBalance).toBe(9);

    if (before) {
      await expect(cancel(users.comp, requestId)).rejects.toThrow(NO_NOTE);
      expect(await state("comp", requestId)).toEqual(approved); // atomic: nothing changed, no reversal rows
      return;
    }

    // HR Batch 1 round 2 (owner answer 14): approved leave is cancelled when the manager approves the employee's ask (cancelLeaveWithApproval).
    // OLD: the requester's own call cancelled it. NEW: the call asks, nothing moves, and the manager's approval cancels it. Same ledger result.
    await cancel(users.comp, requestId);
    expect(await state("comp", requestId)).toEqual(approved);
    await cancelLeaveWithApproval(db, users.comp, requestId);
    const after = await state("comp", requestId);
    expect(after.status).toBe("cancelled");
    expect(after.decisions).toEqual(["approved"]); // the decided approval stays as decided; nothing was pending
    expect(after.comp).toHaveLength(2);
    expect(after.comp[1]).toMatchObject({ entry_type: "reversal", days: 2, reversal_of_id: approved.comp[0].id });
    expect(after.leave).toHaveLength(2);
    expect(after.leave[1]).toMatchObject({ entry_type: "reversal", amount: 1, reversal_of_id: approved.leave[0].id, note: "Reversed: leave request cancelled before it started" });
    expect(after.compBalance).toBe(2);
    expect(after.annualBalance).toBe(10);

    // RETRY: refused, no further credit.
    await expect(cancel(users.comp, requestId)).rejects.toThrow(NOT_CANCELLABLE);
    expect(await state("comp", requestId)).toEqual(after);
  });

  it.skipIf(before)("control: ordinary annual-only approved leave still cancels and restores the balance", async () => {
    const { requestId, approvalId } = await seedRequest("annual", 2);
    await approve(approvalId);
    const approved = await state("annual", requestId);
    expect(approved.comp).toHaveLength(0);
    expect(approved.leave[0]).toMatchObject({ entry_type: "deduction", amount: -2 });
    expect(approved.annualBalance).toBe(8);
    await cancelLeaveWithApproval(db, users.annual, requestId); // round 2: the employee asks, the manager approves
    const after = await state("annual", requestId);
    expect(after.status).toBe("cancelled");
    expect(after.leave[1]).toMatchObject({ entry_type: "reversal", amount: 2, reversal_of_id: approved.leave[0].id });
    expect(after.comp).toHaveLength(0);
    expect(after.annualBalance).toBe(10);
  });

  it.skipIf(before)("control: another employee, the line manager and HR cannot cancel it; nothing changes", async () => {
    const { requestId, approvalId } = await seedRequest("annual", 1);
    await approve(approvalId);
    const approved = await state("annual", requestId);
    for (const other of [USER_OTHER, USER_MGR, USER_HR]) {
      await expect(cancel(other, requestId)).rejects.toThrow(NOT_FOUND);
      expect(await state("annual", requestId)).toEqual(approved);
    }
    expect(approved.status).toBe("approved");
  });

  it.skipIf(before)("control: an approved request that has already started is refused; nothing changes", async () => {
    const { requestId } = await seedRequest("started", 1, { start: daysAfterReference(0) });
    const today = (await db.seed("select current_date::text as d")).rows[0].d;
    await db.seed(`update leave_requests set status = 'approved', start_date = '${today}', end_date = '${today}' where id = '${requestId}'`);
    const approved = await state("started", requestId);
    await expect(cancel(users.started, requestId)).rejects.toThrow(STARTED);
    expect(await state("started", requestId)).toEqual(approved);
    expect(approved.status).toBe("approved");
  });

  it.skipIf(before)("control: a still-pending request cancels as before (approval pending -> cancelled, no ledger rows)", async () => {
    const { requestId } = await seedRequest("pending", 1);
    const pre = await state("pending", requestId);
    expect(pre.decisions).toEqual(["pending"]);
    await cancel(users.pending, requestId);
    const after = await state("pending", requestId);
    expect(after.status).toBe("cancelled");
    expect(after.decisions).toEqual(["cancelled"]);
    expect(after.comp).toHaveLength(0);
    expect(after.leave).toHaveLength(0);
    expect(after.annualBalance).toBe(10);
    await expect(cancel(users.pending, requestId)).rejects.toThrow(NOT_CANCELLABLE);
  });
});
