import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// HR Batch 1, row 94 part A (20270126000600_hr_leave_ledger_integrity.sql): a manual change to a leave balance is prepared by one HR Admin
// and approved by another, never by the employee whose balance it is, and it posts once.
// Owner answer Q27; Session A F3; audit LEAVE-13, LEAVE-09 (return of unused days after the leave started).
// Fictional data only. Calls that must leave a stored result COMMIT; results are read back with plain superuser reads.

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;

let hr1: Person;
let hr2: Person;
let hr3: Person;
let otherHr: Person;
let manager: Person;

type Row = Record<string, any>;
const asCommit = <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string }) => e);
const key = () => randomUUID();

const balance = async (p: Person, type = "annual") => Number((await read(`select coalesce(sum(amount_days), 0)::float8 as b from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = '${type}'`))[0]!.b);
const ledger = (p: Person) => read(`select id, entry_type::text as entry_type, amount_days::float8 as amount, reference_type, reference_id, reversal_of_id, created_by, note from leave_ledger where employee_id = '${p.employeeId}' order by created_at, id`);
const reviews = (p: Person) => read(`select id, source, status, prepared_by, decided_by, confirmation_id, ledger_entry_id, difference::float8 as difference, decision_note from leave_balance_change_reviews where employee_id = '${p.employeeId}' order by prepared_at, id`);
const confirmations = (p: Person) => read(`select id, leave_kind, status, posted_delta::float8 as posted_delta, created_by from leave_balance_confirmations where employee_id = '${p.employeeId}' order by created_at, id`);

async function snapshot() {
  return (await read<{ s: string }>(`
    select md5(
      coalesce((select string_agg(md5(l::text), ',' order by l.id) from leave_ledger l), '') || '|' ||
      coalesce((select string_agg(md5(c::text), ',' order by c.id) from comp_day_ledger c), '') || '|' ||
      coalesce((select string_agg(md5(r::text), ',' order by r.id) from leave_balance_change_reviews r), '') || '|' ||
      coalesce((select string_agg(md5(f::text), ',' order by f.id) from leave_balance_confirmations f), '') || '|' ||
      coalesce((select string_agg(md5(q::text), ',' order by q.id) from leave_requests q), '') || '|' ||
      (select count(*) from audit_log)::text
    ) as s`))[0]!.s;
}

async function staff() {
  const p = await newPerson(COMPANY_AE, "AE");
  await db.seed(`update employees set manager_id = '${manager.employeeId}', hire_date = '2024-01-01' where id = '${p.employeeId}'`);
  return p;
}
const facts = async (who: Person, p: Person) => (await db.asUser(who.userId, async (q) => (await q("select hr_leave_balance_facts($1, null) as v", [p.employeeId])).rows[0].v)) as Row;

/** What the web does before a confirmation: the protected function issues the entitlement basis for THIS HR person (service role), then the person confirms. */
async function confirmAnnual(who: Person, p: Person, figure: number, opts: { reason?: string | null; k?: string } = {}) {
  const f = await facts(who, p);
  const basis = (await read(`select (lbc_issue_entitlement_basis('${who.userId}', '${p.employeeId}', '${f.confirmed_through}', 'imported_balance', round(lbc_entitlement_to_date('${p.employeeId}', '${f.confirmed_through}'), 2), 0, '{}'::jsonb, null))->>'basis_id' as id`))[0]!.id as string;
  return (await asCommit(who, "select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v",
    [p.employeeId, f.confirmed_through, JSON.stringify({ figure, mode: "imported_balance", basis_id: basis }), opts.reason ?? "Fictional reason", f.evidence_token, opts.k ?? key()]))[0]!.v as Row;
}
async function prepareConfirmation(who: Person, p: Person, figure: number) {
  const f = await facts(who, p);
  return (await asCommit(who, "select hr_prepare_leave_balance_change($1, $2, $3::jsonb, null, $4, $5, $6, $7) as v",
    [p.employeeId, f.confirmed_through, JSON.stringify({ figure, mode: "imported_balance" }), "Fictional reason: leave card", "Fictional leave card 12", f.evidence_token, key()]))[0]!.v as Row;
}
const prepareAdjustment = async (who: Person, p: Person, amount: number, requestId: string | null = null, type = "annual", k = key()) =>
  (await asCommit(who, "select hr_prepare_leave_adjustment($1, $2, $3, $4, $5, $6, $7) as v", [p.employeeId, type, amount, "Fictional reason: payroll note", "Fictional case 7", requestId, k]))[0]!.v as Row;
const decideReview = async (who: Person, reviewId: string, decision: string, note: string | null = null) =>
  (await asCommit(who, "select hr_decide_leave_balance_change($1, $2, $3) as v", [reviewId, decision, note]))[0]!.v as Row;

beforeAll(async () => {
  await db.setup();
  await fx.setupDatabase();
  hr1 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  hr2 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  hr3 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  otherHr = await newPerson(COMPANY_OTHER, "AE", ["hr_admin"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  const ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
  await db.seed(`update employees set hire_date = '2024-01-01' where id in ('${hr1.employeeId}', '${hr2.employeeId}')`);
  await db.seed(`
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 211, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr1.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 211
      union all select id, 'sick', 'Sick Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 211;`);
}, 120_000);
afterAll(async () => {
  await db.teardown();
});

describe("Q27 / F3: a balance confirmation that changes a figure needs a second reviewer", () => {
  // Row 114 (decision 3). Old rule: any manual change needed a second HR Admin. New rule: an increase is applied by one and reviewed by the employee;
  // a decrease is still refused to one person until the employee confirms or an independent reviewer clears it (hr_correction_review.rls.test.ts).
  it("one HR Admin alone cannot take days away, and nothing is stored", async () => {
    const p = await staff();
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ('${p.employeeId}', 'annual', '2026-06-01', 'accrual', 12, 'monthly_accrual', 'Fictional accrual', '${hr1.userId}')`);
    await facts(hr1, p);
    const before = await snapshot();
    const err = await failure(confirmAnnual(hr1, p, 9));
    expect(err?.message).toMatch(/takes 3 day\(s\) from the Annual balance, so send it for the employee's review first/);
    expect(await ledger(p)).toHaveLength(1);
    expect(await confirmations(p)).toHaveLength(0);
    expect(await reviews(p)).toHaveLength(0);
    // the audit count is the only thing allowed to differ: issuing a basis is not audited, so the whole snapshot is unchanged
    expect(await snapshot()).toBe(before);
  });

  it("prepared by one, confirmed by another: posts once, names both people, and a repeat posts nothing more", async () => {
    const p = await staff();
    const prepared = await prepareConfirmation(hr1, p, 12);
    expect(prepared.reviews).toHaveLength(1);
    expect(prepared.reviews[0]).toMatchObject({ source: "confirmation", status: "waiting", current_figure: 0, proposed_figure: 12, difference: 12, prepared_by: hr1.userId });
    expect(await ledger(p)).toHaveLength(0); // nothing posts when it is only prepared

    const list = (await db.asUser(hr2.userId, async (q) => (await q("select hr_leave_balance_change_reviews($1) as v", [p.employeeId])).rows[0].v)) as Row;
    expect(list.waiting).toHaveLength(1);
    expect(list.waiting[0].viewer_is_preparer).toBe(false);
    expect(list.other_reviewer_exists).toBe(true);

    // Row 114: the preparer may now apply an increase (see hr_correction_review.rls.test.ts); a second HR Admin still may, as here.
    // a reviewer who types a different figure is not approving what was prepared
    const different = await failure(confirmAnnual(hr2, p, 13));
    expect(different?.message).toMatch(/not what was sent for review/);
    expect(await ledger(p)).toHaveLength(0);

    const k = key();
    const done = await confirmAnnual(hr2, p, 12, { k });
    expect(Number(done.annual.posted_delta)).toBe(12);
    const rows = await ledger(p);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 12, reference_type: "balance_confirmation", created_by: hr2.userId });
    const rv = await reviews(p);
    expect(rv).toHaveLength(1);
    expect(rv[0]).toMatchObject({ status: "approved", prepared_by: hr1.userId, decided_by: hr2.userId });
    expect(rv[0]!.confirmation_id).toBe((await confirmations(p))[0]!.id);

    // the same confirmed figure again (no difference) is an ordinary confirmation and posts nothing
    const again = await confirmAnnual(hr2, p, 12);
    expect(Number(again.annual.posted_delta)).toBe(0);
    expect(await balance(p)).toBe(12);
    expect((await ledger(p)).filter((r) => r.amount !== 0)).toHaveLength(1);
  });

  it("a figure that matches the ledger is confirmed by one person (nothing is being changed) and cannot be sent for review", async () => {
    const p = await staff();
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ('${p.employeeId}', 'annual', '2026-06-01', 'accrual', 9, 'monthly_accrual', 'Fictional accrual', '${hr1.userId}')`);
    const none = await failure(prepareConfirmation(hr1, p, 9));
    expect(none?.message).toMatch(/match the ledger, so there is nothing for a second reviewer to check/);
    const done = await confirmAnnual(hr1, p, 9);
    expect(Number(done.annual.posted_delta)).toBe(0);
    expect(await balance(p)).toBe(9);
  });

  it("nobody confirms, prepares or reviews their own balance", async () => {
    const before = await snapshot();
    const prepare = await failure(prepareConfirmation(hr1, hr1, 5));
    expect(prepare?.code).toBe("42501");
    expect(prepare?.message).toMatch(/cannot prepare, approve or post a change to your own leave balance/);
    const adjust = await failure(prepareAdjustment(hr1, hr1, 2));
    expect(adjust?.code).toBe("42501");
    // prepared by a colleague for hr1: hr1 cannot be the one who confirms it
    await prepareConfirmation(hr2, hr1, 5);
    const confirmOwn = await failure(confirmAnnual(hr1, hr1, 5));
    expect(confirmOwn?.code).toBe("42501");
    expect(await ledger(hr1)).toHaveLength(0);
    expect(await confirmations(hr1)).toHaveLength(0);
    // even a figure that matches the ledger (no review needed) is not self-confirmed
    await asCommit(hr2, "select hr_decide_leave_balance_change($1, 'withdraw', null)", [(await reviews(hr1))[0]!.id]);
    const matchOwn = await failure(confirmAnnual(hr1, hr1, 0));
    expect(matchOwn?.code).toBe("42501");
    expect(matchOwn?.message).toMatch(/cannot confirm or change your own leave balance/);
    expect(await confirmations(hr1)).toHaveLength(0);
    expect(before).not.toBe(""); // snapshot taken to keep the fixture order explicit
  });

  it("HR Admin of another company cannot see, prepare, decide or confirm; everything stays as it was", async () => {
    const p = await staff();
    const prepared = await prepareAdjustment(hr1, p, 2);
    const before = await snapshot();
    for (const attempt of [
      () => db.asUser(otherHr.userId, (q) => q("select hr_leave_balance_change_reviews($1)", [p.employeeId])),
      () => prepareAdjustment(otherHr, p, 1, null, "sick"),
      () => decideReview(otherHr, prepared.review.id, "approve"),
      () => decideReview(otherHr, prepared.review.id, "reject", "Fictional refusal"),
      () => decideReview(manager, prepared.review.id, "approve"),
      () => decideReview(p, prepared.review.id, "approve"),
    ]) {
      const err = await failure(attempt());
      expect(err?.code).toBe("42501");
    }
    const seen = await db.asUser(otherHr.userId, async (q) => (await q("select count(*)::int as n from leave_balance_change_reviews")).rows[0].n);
    expect(seen).toBe(0);
    expect(await snapshot()).toBe(before);
  });
});

describe("Q27 / F3 / LEAVE-13: a manual adjustment is prepared, then approved by someone else, and posts once", () => {
  it("the preparer cannot approve; a second HR Admin approves; the entry names the approver and links to the review; a repeat posts nothing", async () => {
    const p = await staff();
    const prepared = await prepareAdjustment(hr1, p, 2.5);
    expect(prepared.review).toMatchObject({ source: "adjustment", status: "waiting", current_figure: 0, proposed_figure: 2.5, difference: 2.5 });
    expect(await balance(p)).toBe(0);
    const done = await decideReview(hr2, prepared.review.id, "approve");
    expect(done.replayed).toBe(false);
    const rows = await ledger(p);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entry_type: "adjustment", amount: 2.5, reference_type: "balance_change_review", reference_id: prepared.review.id, created_by: hr2.userId });
    expect(rows[0]!.note).toContain("Fictional case 7");
    expect((await reviews(p))[0]).toMatchObject({ status: "approved", prepared_by: hr1.userId, decided_by: hr2.userId, ledger_entry_id: rows[0]!.id });

    const repeat = await decideReview(hr2, prepared.review.id, "approve");
    expect(repeat.replayed).toBe(true);
    const third = await failure(decideReview(hr3, prepared.review.id, "approve"));
    expect(third?.code).toBe("23514");
    expect(await ledger(p)).toHaveLength(1);
    expect(await balance(p)).toBe(2.5);
  });

  it("two reviewers approving at the same moment post one entry", async () => {
    const p = await staff();
    const prepared = await prepareAdjustment(hr1, p, 3);
    const results = await Promise.allSettled([decideReview(hr2, prepared.review.id, "approve"), decideReview(hr3, prepared.review.id, "approve")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await ledger(p)).toHaveLength(1);
    expect(await balance(p)).toBe(3);
  });

  it("the same prepare sent twice makes one review; a second change for the same balance waits for the first", async () => {
    const p = await staff();
    const k = key();
    const first = await prepareAdjustment(hr1, p, 1, null, "annual", k);
    const again = await prepareAdjustment(hr1, p, 1, null, "annual", k);
    expect(again.replayed).toBe(true);
    expect(again.review.id).toBe(first.review.id);
    const second = await failure(prepareAdjustment(hr2, p, 4));
    expect(second?.code).toBe("23505");
    expect(await reviews(p)).toHaveLength(1);
  });

  it("reject needs a reason and posts nothing; only the preparer withdraws; a decided change cannot be decided again", async () => {
    const p = await staff();
    const a = await prepareAdjustment(hr1, p, 2);
    expect((await failure(decideReview(hr2, a.review.id, "reject", null)))?.message).toMatch(/Say why this change is rejected/);
    expect((await failure(decideReview(hr2, a.review.id, "withdraw")))?.message).toMatch(/Only the person who prepared this change can withdraw it/);
    await decideReview(hr2, a.review.id, "reject", "Fictional: the payroll note says one day");
    expect((await failure(decideReview(hr3, a.review.id, "approve")))?.code).toBe("23514");
    const b = await prepareAdjustment(hr1, p, 1);
    await decideReview(hr1, b.review.id, "withdraw");
    expect((await failure(decideReview(hr2, b.review.id, "approve")))?.code).toBe("23514");
    expect(await ledger(p)).toHaveLength(0);
    expect((await reviews(p)).map((r) => r.status)).toEqual(["rejected", "withdrawn"]);
  });

  it("a balance that moved after the change was prepared is not approved against the old figure", async () => {
    const p = await staff();
    const a = await prepareAdjustment(hr1, p, 2);
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ('${p.employeeId}', 'annual', '2026-06-01', 'accrual', 1, 'monthly_accrual', 'Fictional accrual', '${hr1.userId}')`);
    const stale = await failure(decideReview(hr2, a.review.id, "approve"));
    expect(stale?.code).toBe("40001");
    expect(stale?.message).toMatch(/balance changed since this was prepared \(it was 0, it is now 1\)/);
    expect(await balance(p)).toBe(1);
    expect((await reviews(p))[0]!.status).toBe("waiting");
  });

  it("refuses what is not a real change: zero, quarter days, more than 60, a leave type the person's policy does not have, Recovery, a missing reason or reference", async () => {
    const p = await staff();
    const before = await snapshot();
    for (const [amount, type] of [[0, "annual"], [0.25, "annual"], [61, "annual"], [1, "made_up"], [1, "recovery"]] as const) {
      expect(await failure(prepareAdjustment(hr1, p, amount, null, type)), `${amount} ${type}`).not.toBeNull();
    }
    expect((await failure(asCommit(hr1, "select hr_prepare_leave_adjustment($1, 'annual', 1, '', 'ref', null, $2)", [p.employeeId, key()])))?.message).toMatch(/A reason is required/);
    expect((await failure(asCommit(hr1, "select hr_prepare_leave_adjustment($1, 'annual', 1, 'Fictional reason', '', null, $2)", [p.employeeId, key()])))?.message).toMatch(/A reference is required/);
    expect(await snapshot()).toBe(before);
  });
});

describe("F3: no path posts a manual ledger entry directly", () => {
  it("HR Admin's direct insert is refused whatever it claims to be, and the review rows cannot be written or edited directly", async () => {
    const p = await staff();
    const waiting = await prepareAdjustment(hr1, p, 2);
    const before = await snapshot();
    const base = "insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ($1, 'annual', current_date, 'adjustment', 5, $2, $3, $4)";
    for (const [refType, refId] of [["manual_adjustment", null], [null, null], ["opening_balance", null], ["balance_change_review", randomUUID()], ["balance_change_review", waiting.review.id], ["balance_confirmation", randomUUID()]] as const) {
      const err = await failure(asCommit(hr2, base, [p.employeeId, refType, refId, hr2.userId]));
      expect(["42501", "23514"], String(refType)).toContain(err?.code);
    }
    // nor for oneself
    expect((await failure(asCommit(hr2, base, [hr2.employeeId, "manual_adjustment", null, hr2.userId])))?.code).toBe("42501");
    // the review table takes no direct writes
    expect(await failure(asCommit(hr2, "insert into leave_balance_change_reviews (employee_id, company_id, source, leave_kind, leave_type_code, effective_date, current_figure, proposed_figure, difference, reason, reference, prepared_by, idempotency_key) values ($1, $2, 'adjustment', 'annual', 'annual', current_date, 0, 5, 5, 'Fictional', 'Fictional', $3, $4)", [p.employeeId, COMPANY_AE, hr1.userId, key()]))).not.toBeNull();
    const upd = await asCommit(hr2, "update leave_balance_change_reviews set status = 'approved', decided_by = $2 where id = $1 returning id", [waiting.review.id, hr2.userId]).catch(() => []);
    expect(upd).toHaveLength(0);
    expect(await snapshot()).toBe(before);
  });

  it("the stored review cannot be rewritten after it is decided, even by the database owner", async () => {
    const p = await staff();
    const a = await prepareAdjustment(hr1, p, 2);
    await decideReview(hr2, a.review.id, "approve");
    expect(await failure(db.seed(`update leave_balance_change_reviews set difference = 9 where id = '${a.review.id}'`))).not.toBeNull();
    expect(await failure(db.seed(`delete from leave_balance_change_reviews where id = '${a.review.id}'`))).not.toBeNull();
  });
});

describe("LEAVE-09 / Q14: unused days of leave that already started are returned once, through the same review", () => {
  /** Approved leave that started yesterday, with its one linked deduction (written as the functions write it, by the database owner). */
  async function startedLeave(p: Person, days: number) {
    const id = randomUUID();
    await db.seed(`
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by)
        values ('${p.employeeId}', 'annual', '2026-06-01', 'accrual', 20, 'monthly_accrual', 'Fictional accrual', '${hr1.userId}');
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at)
        values ('${id}', '${p.employeeId}', 'annual', (now() at time zone 'Asia/Dubai')::date - 1, (now() at time zone 'Asia/Dubai')::date + ${days - 2}, ${days}, 'approved', now());
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
        values ('${p.employeeId}', 'annual', (now() at time zone 'Asia/Dubai')::date - 1, 'deduction', -${days}, 'leave_request', '${id}', '${manager.userId}');`);
    return id;
  }

  /** The employee asks for unused days back and the manager confirms them with a note (request_leave_change, then decide_leave_approval). Nothing is returned by this. */
  async function managerConfirmsUnused(p: Person, requestId: string, days: number) {
    await asCommit(p, "select request_leave_change($1, 'return_unused', 'Fictional: back at work early', null, null, null, null, $2)", [requestId, days]);
    const step = (await read(`select a.id from leave_change_requests c join approvals a on a.id = c.approval_id where c.leave_request_id = '${requestId}' and c.status = 'waiting_manager' and a.decision = 'pending'`))[0]!.id as string;
    await asCommit(manager, "select decide_leave_approval($1, 'approved'::approval_decision, 'Fictional: confirmed against the site log')", [step]);
  }

  it("returns part of the leave as a linked reversal after the manager confirms and a second reviewer approves; never more than is still charged; never twice", async () => {
    const p = await staff();
    const requestId = await startedLeave(p, 5);
    expect(await balance(p)).toBe(15);
    // the employee cannot cancel leave that has started: the days are not returned automatically
    expect(await failure(asCommit(p, "select cancel_leave_request($1)", [requestId]))).not.toBeNull();
    expect(await balance(p)).toBe(15);

    const tooMany = await failure(prepareAdjustment(hr1, p, 6, requestId));
    expect(tooMany?.message).toMatch(/Only 5 day\(s\) of this leave are still charged/);
    // CHANGED in HR Batch 1 round 2 (owner answers 14 and 20). OLD: HR prepared the return on its own word. NEW: the employee asks, the
    // manager confirms the unused days with a note, and only then can HR prepare the return (never more than was confirmed).
    const noEvidence = await failure(prepareAdjustment(hr1, p, 3, requestId));
    expect(noEvidence?.message).toMatch(/manager has not confirmed unused days/);
    expect(await balance(p)).toBe(15);
    await managerConfirmsUnused(p, requestId, 3);
    expect(await balance(p)).toBe(15);
    expect((await failure(prepareAdjustment(hr1, p, 4, requestId)))?.message).toMatch(/manager confirmed 3 unused day\(s\)/);
    const first = await prepareAdjustment(hr1, p, 3, requestId);
    expect(first.review).toMatchObject({ source: "leave_return", leave_request_id: requestId, difference: 3 });
    await decideReview(hr2, first.review.id, "approve");
    await decideReview(hr2, first.review.id, "approve"); // repeat: nothing more
    expect(await balance(p)).toBe(18);
    const rows = (await ledger(p)).filter((r) => r.entry_type === "reversal");
    expect(rows).toHaveLength(1);
    const deduction = (await ledger(p)).find((r) => r.entry_type === "deduction")!;
    expect(rows[0]).toMatchObject({ amount: 3, reversal_of_id: deduction.id, reference_type: "balance_change_review", created_by: hr2.userId });

    // the same time is never returned twice: only 2 days are still charged
    const again = await failure(prepareAdjustment(hr1, p, 3, requestId));
    expect(again?.message).toMatch(/Only 2 day\(s\) of this leave are still charged/);
    await managerConfirmsUnused(p, requestId, 2);
    const rest = await prepareAdjustment(hr2, p, 2, requestId);
    await decideReview(hr1, rest.review.id, "approve");
    expect(await balance(p)).toBe(20);
    expect((await failure(prepareAdjustment(hr1, p, 0.5, requestId)))?.message).toMatch(/still charged|already returned/);
    expect(await balance(p)).toBe(20);
    expect((await read(`select status from leave_requests where id = '${requestId}'`))[0]!.status).toBe("approved"); // the request itself is history and stays
  });

  it("is refused for leave that has not started (the employee cancels it), for leave that is not approved, and for someone else's request", async () => {
    const p = await staff();
    const other = await staff();
    const requestId = await startedLeave(other, 3);
    expect((await failure(prepareAdjustment(hr1, p, 1, requestId)))?.message).toMatch(/does not belong to this person/);
    const future = randomUUID();
    await db.seed(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${future}', '${p.employeeId}', 'annual', (now() at time zone 'Asia/Dubai')::date + 30, (now() at time zone 'Asia/Dubai')::date + 30, 1, 'pending_approval')`);
    expect((await failure(prepareAdjustment(hr1, p, 1, future)))?.message).toMatch(/only be returned for approved leave/);
    expect(await ledger(p)).toHaveLength(0);
  });
});

describe("owner pack hrb1_r94a: read-only files change nothing; forward recovery switches off only the second-reviewer rule for confirmations", () => {
  const pack = (name: string) => readFileSync(path.join(__dirname, "..", "..", "..", "supabase", "manual-sql", name), "utf8");
  const migration = () => readFileSync(path.join(__dirname, "..", "..", "..", "supabase", "migrations", "20270126000600_hr_leave_ledger_integrity.sql"), "utf8");
  const rows = async (name: string) => (await db.seed(pack(name))).rows as { n: number; kind: string; item: string; result: string }[];

  it("preflight and verify report the installed state with every check OK, and write nothing", async () => {
    const before = await snapshot();
    const pre = await rows("hrb1_r94a_00_preflight_readonly.sql");
    expect(pre.filter((r) => r.kind === "check").map((r) => r.result)).toEqual(["OK: INSTALLED", "OK", "OK"]);
    const ver = await rows("hrb1_r94a_20_verify_readonly.sql");
    // Row 3 (table privileges) is not judged here: this harness re-grants every table privilege to the API roles after each migration, so that
    // row says FAIL in the harness by construction. It was checked on a plain disposable database in the owner-pack rehearsal (handoff, section 8).
    // Row 15 was added by the consolidated correction (HR's agreement to advance leave): twelve checks in all.
    // Round 2 added rows 40 to 46 (confirmed calendar; advance worked out again before a deduction): nineteen checks in all. Row 40 also reads table
    // privileges, so like row 3 it is not judged in this harness; it was checked on a database with the real default privileges in the round-2 rehearsal.
    // Payroll and late leave (Q12) added row 54 (the bound review decision and its two closed tables). It reads table privileges too, so like rows
    // 3, 34 and 40 it is not judged in this harness; it says OK on a database with the real default privileges (the rehearsal). What it
    // checks that does NOT depend on table privileges is asserted directly below.
    // Late leave payroll corrections added row 56 (the findings table, HR classification, the signed-in functions). It reads table privileges
    // as well, so it is not judged in this harness either; what does not depend on table privileges is asserted directly below.
    expect(ver.filter((r) => r.kind === "check" && r.n !== 3 && r.n !== 40 && r.n !== 34 && r.n !== 54 && r.n !== 56).map((r) => r.result)).toEqual(["OK: INSTALLED", ...Array(23).fill("OK")]); // closeout: row 58 (HR and Finance independence), judged here
    expect(ver.filter((r) => r.kind === "check")).toHaveLength(29); // remaining corrections: row 51 (second review of a leave request); Q12: row 54; late leave payroll corrections: row 56
    const findings = (await db.seed(`select (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.leave_pay_findings')) as rls,
        (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'leave_pay_findings' and cmd = 'SELECT') as read_policies,
        (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'leave_pay_findings' and cmd <> 'SELECT') as write_policies,
        has_function_privilege('anon', 'public.leave_pay_finding_resolve(uuid, jsonb)', 'execute') as anon_settles,
        has_function_privilege('anon', 'public.leave_pay_finding_hr_confirm(uuid, text, text)', 'execute') as anon_confirms,
        has_function_privilege('anon', 'public.leave_pay_findings_to_act()', 'execute') as anon_lists,
        has_function_privilege('authenticated', 'public.leave_pay_finding_resolve(uuid, jsonb)', 'execute') as signed_in_settles,
        has_function_privilege('authenticated', 'public.leave_request_hr_evidence(uuid)', 'execute') as evidence_open,
        has_function_privilege('authenticated', 'public.leave_pay_findings_holding(uuid, integer, integer)', 'execute') as holding_open,
        has_function_privilege('authenticated', 'public.leave_request_facts_key(uuid)', 'execute') as facts_open,
        has_function_privilege('authenticated', 'public.leave_pay_finding_normalise(jsonb)', 'execute') as normalise_open`)).rows[0];
    expect(findings).toEqual({ rls: true, read_policies: 1, write_policies: 0, anon_settles: false, anon_confirms: false, anon_lists: false, signed_in_settles: true,
      evidence_open: false, holding_open: false, facts_open: false, normalise_open: false });
    const bound = (await db.seed(`select (select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'leave_decide_request_review') as forms,
        to_regprocedure('public.leave_decide_request_review(uuid, text, text, text)') is null as old_form_gone,
        has_function_privilege('anon', 'public.leave_decide_request_review(uuid, text, text, text, text, jsonb)', 'execute') as anon_decides,
        has_function_privilege('authenticated', 'public.leave_request_payroll_coverage(uuid)', 'execute') as coverage_open,
        has_function_privilege('authenticated', 'public.leave_payroll_open_finance_reviews(uuid, integer, integer)', 'execute') as count_open,
        has_function_privilege('anon', 'public.leave_payroll_adjustment_withdraw(uuid, text)', 'execute') as anon_withdraws`)).rows[0];
    expect(bound).toEqual({ forms: 1, old_form_gone: true, anon_decides: false, coverage_open: false, count_open: false, anon_withdraws: false });
    // Integration added rows 49 (Q12: a past first day needs a reason at the database) and 50 (Recovery Leave "available" is the usable figure): twenty-five checks in all.
    // Round 2 (owner answer 14) also added rows 30, 31, 32 and 34 (cancelling approved leave): twenty-three checks in all; row 34 is a table-privilege row like rows 3 and 40.
    expect(await snapshot()).toBe(before);
  });

  it("after forward recovery one HR Admin confirms a changed figure alone, everything else still refuses; re-applying the migration restores the rule", async () => {
    const p = await staff();
    await db.seed(pack("hrb1_r94a_90_forward_recovery.sql"));
    try {
      const ver = await rows("hrb1_r94a_20_verify_readonly.sql");
      expect(ver.find((r) => r.n === 1)!.result).toMatch(/^OK: INSTALLED_REVIEW_OFF/);
      expect(ver.find((r) => r.n === 6)!.result).toMatch(/^OFF BY OWNER DECISION/);
      expect(ver.filter((r) => r.kind === "check" && r.n !== 1 && r.n !== 6 && r.n !== 3 && r.n !== 40 && r.n !== 34 && r.n !== 54 && r.n !== 56).every((r) => r.result === "OK")).toBe(true);
      // the card is told, so it offers the plain Confirm button again
      const read1 = (await db.asUser(hr1.userId, async (q) => (await q("select hr_leave_balance_change_reviews($1) as v", [p.employeeId])).rows[0].v)) as Row;
      expect(read1.second_reviewer_required).toBe(false);
      // one HR Admin alone confirms a figure that differs from the ledger
      const out = await confirmAnnual(hr1, p, 9);
      expect(out.annual.posted_delta).toBe(9);
      expect(await balance(p)).toBe(9);
      // what stays: no direct ledger insert, a manual adjustment still needs a second person, and nobody changes their own balance
      const direct = await failure(asCommit(hr1, "insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ($1, 'annual', current_date, 'adjustment', 1, $2)", [p.employeeId, hr1.userId]));
      expect(direct).not.toBeNull();
      const adj = await prepareAdjustment(hr1, p, -1); // row 114: only a loss still needs someone else (or the employee's confirmation)
      expect((await failure(decideReview(hr1, adj.review.id, "approve")))?.message).toMatch(/takes days away/);
      await decideReview(hr1, adj.review.id, "withdraw");
      expect((await failure(confirmAnnual(hr1, hr1, 5)))?.message).toMatch(/your own/i);
      expect(await balance(p)).toBe(9);
    } finally {
      await db.seed(migration());
    }
    const ver = await rows("hrb1_r94a_20_verify_readonly.sql");
    expect(ver.find((r) => r.n === 1)!.result).toBe("OK: INSTALLED");
    const q = await staff();
    expect((await failure(confirmAnnual(hr1, q, 4)))?.message).toMatch(/second reviewer must approve it first/);
  });

  it("the optional second step switches off only the manager's confirmation of unused days; verify says so; switching it back on restores the refusal", async () => {
    const p = await staff();
    const requestId = randomUUID();
    await db.seed(`
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by)
        values ('${p.employeeId}', 'annual', '2026-06-01', 'accrual', 20, 'monthly_accrual', 'Fictional accrual', '${hr1.userId}');
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at)
        values ('${requestId}', '${p.employeeId}', 'annual', (now() at time zone 'Asia/Dubai')::date - 1, (now() at time zone 'Asia/Dubai')::date, 2, 'approved', now());
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by)
        values ('${p.employeeId}', 'annual', (now() at time zone 'Asia/Dubai')::date - 1, 'deduction', -2, 'leave_request', '${requestId}', '${manager.userId}');`);
    const before = await balance(p);
    expect((await failure(prepareAdjustment(hr1, p, 1, requestId)))?.message).toMatch(/manager has not confirmed unused days/);
    // the statement the owner would run: the commented block at the end of the forward recovery file, uncommented
    const file = pack("hrb1_r94a_90_forward_recovery.sql");
    const second = file.slice(file.indexOf("OPTIONAL SECOND STEP")).split("\n").filter((l) => /^-- (begin;|do \$hrb1\$|begin$|end \$hrb1\$;|commit;| )/.test(l)).map((l) => l.replace(/^-- /, "")).join("\n");
    expect(second).toMatch(/^begin;[\s\S]*leave_return_manager_evidence[\s\S]*commit;$/);
    await db.seed(second);
    try {
      const ver = await rows("hrb1_r94a_20_verify_readonly.sql");
      expect(ver.find((r) => r.n === 32)!.result).toMatch(/^OFF BY OWNER DECISION/);
      expect(ver.filter((r) => r.kind === "check" && r.n !== 32 && r.n !== 3 && r.n !== 34).every((r) => r.result.startsWith("OK"))).toBe(true);
      // HR can prepare the return without the manager; a second HR Admin still approves it, and the employee still cannot cancel started leave
      const review = await prepareAdjustment(hr1, p, 1, requestId);
      expect(await balance(p)).toBe(before);
      expect((await failure(decideReview(hr1, review.review.id, "approve")))?.message).toMatch(/You prepared this change/);
      await decideReview(hr1, review.review.id, "withdraw");
      expect((await failure(asCommit(p, "select cancel_leave_request($1)", [requestId])))?.message).toMatch(/only be cancelled before it starts/);
    } finally {
      await db.seed(`update hr_integrity_switches set enabled = true, updated_at = now() where key = 'leave_return_manager_evidence'`);
    }
    expect((await rows("hrb1_r94a_20_verify_readonly.sql")).find((r) => r.n === 32)!.result).toBe("OK");
    expect((await failure(prepareAdjustment(hr1, p, 1, requestId)))?.message).toMatch(/manager has not confirmed unused days/);
    expect(await balance(p)).toBe(before);
  });
});
