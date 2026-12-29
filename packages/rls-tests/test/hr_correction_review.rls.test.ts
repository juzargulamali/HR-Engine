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

describe("Round A decision 3 (row 114): one HR Admin prepares, the employee reviews; only a loss is held", () => {
  const notices = (who: Person) => asCommit<{ l: Row[] }>(who, "select hr_correction_notices_list() as l").then((r) => r[0]!.l);
  const noticeFor = async (p: Person) => (await notices(p)).find((n) => n.mine)!;
  const stranger = () => otherHr;
  const respond = (who: Person, n: Row, response: string, note: string | null = null) => asCommit(who, "select hr_correction_respond($1, $2, $3, $4) as v", [n.id, n.revision, response, note]);
  const resolve = (who: Person, n: Row, action: string, note = "Fictional facts checked") => asCommit(who, "select hr_correction_resolve($1, $2, $3, $4) as v", [n.id, n.revision, action, note]);
  const remind = async (at: string) => (await read<{ v: Row }>(`select hr_run_reminders(${at}) as v`))[0]!.v;
  const events = async (p: Person, type: string) => (await read<{ n: number }>(`select count(*)::int as n from notifications where user_id = '${p.userId}' and type = '${type}'`))[0]!.n;

  it("an increase is applied by one HR Admin, the employee is told once and may raise one concern; no reply creates no hold", async () => {
    const p = await staff();
    await confirmAnnual(hr1, p, 12);
    expect(await balance(p)).toBe(12);
    const n = await noticeFor(p);
    expect(n).toMatchObject({ adverse: false, effective: true, status: "awaiting_employee", can_respond: true, can_resolve: false });
    expect(await events(p, "correction_notice")).toBe(1);
    await remind("now() + interval '30 days'");
    expect((await noticeFor(p)).status).toBe("awaiting_employee");
    await respond(p, n, "concern", "Fictional: it should be 14");
    await respond(p, n, "concern", "Fictional: it should be 14"); // a repeated click
    expect((await noticeFor(p)).status).toBe("disputed");
    expect(await balance(p)).toBe(12);
    await expect(resolve(hr1, await noticeFor(p), "uphold")).rejects.toThrow(/Someone other than the person who prepared/);
    await resolve(hr2, await noticeFor(p), "uphold");
    await expect(respond(p, await noticeFor(p), "concern", "again")).rejects.toThrow(/already been answered or resolved/);
    expect(await balance(p)).toBe(12);
  });

  it("a held reduction is listed to the employee with the balance before and after, and nothing has moved", async () => {
    const p = await staff();
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${p.employeeId}', 'annual', '2026-01-01', 'accrual', 10, '${hr1.userId}')`);
    await prepareAdjustment(hr1, p, -3);
    const mine = ((await asCommit(p, "select hr_correction_notices_list() as l"))[0]!.l as Row[]).find((n) => n.kind === "leave_balance")!;
    expect(mine).toMatchObject({ mine: true, can_respond: true, adverse: true, effective: false, superseded: false, old: { days: 10, balance: "annual" }, new: { days: 7, balance: "annual" } });
    expect(await balance(p)).toBe(10);
  });

  it("a reduction is held: nothing posts until the employee confirms; then the preparer applies it once", async () => {
    const p = await staff();
    await confirmAnnual(hr1, p, 12);
    const prepared = await prepareAdjustment(hr1, p, -2);
    const review = prepared.review ?? prepared;
    const n = (await notices(p)).find((x) => x.subject_id === review.id)!;
    expect(n).toMatchObject({ adverse: true, effective: false, status: "awaiting_employee" });
    expect(await balance(p)).toBe(12);
    expect((await failure(decideReview(hr1, review.id, "approve")))?.message).toMatch(/takes days away/);
    await expect(respond(stranger(), n, "confirm")).rejects.toThrow(/not yours/);
    await expect(respond(hr1, n, "confirm")).rejects.toThrow(/not yours/); // the person has a sign-in
    await expect(respond(p, { ...n, revision: n.revision + 1 }, "confirm")).rejects.toThrow(/changed after you opened/);
    await respond(p, n, "confirm");
    expect(await balance(p)).toBe(12); // confirming posts nothing by itself
    await decideReview(hr1, review.id, "approve");
    expect(await balance(p)).toBe(10);
    await decideReview(hr1, review.id, "approve"); // lost reply
    expect(await balance(p)).toBe(10);
  });

  it("no answer: one reminder at 48 hours, routed after three working days, never treated as agreement; an independent HR Admin clears it", async () => {
    const p = await staff();
    await confirmAnnual(hr1, p, 12);
    const prepared = await prepareAdjustment(hr1, p, -1);
    const review = prepared.review ?? prepared;
    const id = (await notices(p)).find((x) => x.subject_id === review.id)!.id;
    await remind(`(select created_at from hr_correction_notices where id = '${id}') + interval '47 hours 59 minutes'`);
    expect(await events(p, "correction_reminder")).toBe(0);
    await remind(`(select created_at from hr_correction_notices where id = '${id}') + interval '48 hours'`);
    await remind(`(select created_at from hr_correction_notices where id = '${id}') + interval '49 hours'`);
    expect(await events(p, "correction_reminder")).toBe(1);
    await remind(`(select created_at from hr_correction_notices where id = '${id}') + interval '10 days'`);
    const n = (await notices(p)).find((x) => x.id === id)!;
    expect(n.status).toBe("needs_review");
    expect(await balance(p)).toBe(12);
    expect((await failure(decideReview(hr1, review.id, "approve")))?.message).toMatch(/takes days away/);
    await decideReview(hr2, review.id, "approve", "Fictional: checked against the leave card");
    expect(await balance(p)).toBe(11);
    expect((await notices(p)).find((x) => x.id === id)).toMatchObject({ status: "cleared", effective: true });
  });

  it("one HR Admin only: a disputed reduction is referred to a global CEO, who upholds it; nothing is posted", async () => {
    const p = await staff();
    await confirmAnnual(hr1, p, 12);
    const prepared = await prepareAdjustment(hr1, p, -3);
    const review = prepared.review ?? prepared;
    const founder = await newPerson(COMPANY_AE, "AE");
    await db.seed(`insert into user_roles (user_id, role) values ('${founder.userId}', 'ceo')`);
    let n = (await notices(p)).find((x) => x.subject_id === review.id)!;
    await respond(p, n, "concern", "Fictional: those days were not taken");
    await expect(resolve(founder, n, "uphold")).rejects.toThrow(/Someone other than/); // not referred yet
    await resolve(hr1, n, "refer");
    n = (await notices(founder)).find((x) => x.subject_id === review.id)!;
    expect(n).toMatchObject({ status: "referred", can_resolve: true });
    await resolve(founder, n, "uphold");
    expect(await balance(p)).toBe(12);
    expect((await reviews(p)).find((r) => r.id === review.id)).toMatchObject({ status: "rejected" });
  });
});

describe("Round A decision 8: approval steps are reminded after two working days and flagged after four; nothing is decided", () => {
  it("reminds and flags once each, on the company's working days", async () => {
    const p = await staff();
    const request = randomUUID();
    await db.seed(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, submitted_at)
      values ('${request}', '${p.employeeId}', 'sick', '2027-09-06', '2027-09-06', 1, 'pending_approval', '2027-06-07')`);
    await db.seed(`insert into approvals (entity_type, entity_id, step_order, approver_id, reviewer_basis, decision, created_at)
      values ('leave_request', '${request}', 1, '${manager.userId}', 'route:direct_manager', 'pending', '2027-06-07 08:00+04')`);
    const count = async (type: string) => (await read<{ n: number }>(`select count(*)::int as n from notifications where type = '${type}' and payload->>'request_id' = '${request}'`))[0]!.n;
    const run = (at: string) => db.seed(`select hr_run_reminders('${at}')`);
    const days = (await read<{ d1: number; d2: number }>(`select hr_working_days_between('AE', '2027-06-07 08:00+04', '2027-06-08 12:00+04') as d1, hr_working_days_between('AE', '2027-06-07 08:00+04', '2027-06-09 12:00+04') as d2`))[0]!;
    expect(days).toEqual({ d1: 1, d2: 2 });
    await run("2027-06-08 12:00+04");
    expect(await count("approval_reminder")).toBe(0);
    await run("2027-06-09 12:00+04");
    await run("2027-06-09 13:00+04");
    expect(await count("approval_reminder")).toBe(1);
    expect(await count("approval_overdue")).toBe(0);
    await run("2027-06-18 12:00+04");
    await run("2027-06-19 12:00+04");
    expect(await count("approval_overdue")).toBeGreaterThan(0);
    const first = await count("approval_overdue");
    await run("2027-06-20 12:00+04");
    expect(await count("approval_overdue")).toBe(first);
    expect((await read(`select decision from approvals where entity_id = '${request}'`))[0]).toMatchObject({ decision: "pending" });
  });
});
