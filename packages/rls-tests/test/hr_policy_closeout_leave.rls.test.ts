import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// HR Batch 1 policy closeout (row 97, 20270126000900), item 6: provisional Annual Leave. The days on record covering a request is not enough for
// the final approval or the deduction: HR must have confirmed the Annual balance (leave_annual_confirmation_state) first. Fictional people only.

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;

type Row = Record<string, any>;
let hr: Person;
let hr2: Person;
let ceo: Person;
let manager: Person;
let otherHr: Person;
let plManager: Person;
let calendarHr: Person;      // HR Admin for all companies: the people who may enter public holidays (policy public_holidays_write)
let globalCeo: Person;
let globalCto: Person;

const asCommit = <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const asRead = <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUser(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string; hint?: string }) => e);
const dubai = async (offset: number) => (await read<{ d: string }>(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`))[0]!.d;

let dayCursor = 40;
/** A fresh future start day; AE counts calendar days for Annual Leave, so `days` in a row charge `days`. */
async function span(days: number) {
  dayCursor += 2;
  const start = await dubai(dayCursor);
  const end = await dubai(dayCursor + days - 1);
  dayCursor += days;
  return { start, end };
}

/** A fictional employee with `recorded` Annual days on record (a past accrual row; NOT an HR confirmation). */
async function staff(recorded = 0, managerOf: Person = manager, company = COMPANY_AE, country = "AE") {
  const p = await newPerson(company, country);
  await db.seed(`update employees set manager_id = '${managerOf.employeeId}' where id = '${p.employeeId}'`);
  if (recorded !== 0) await record(p, recorded);
  return p;
}
const record = (p: Person, days: number) =>
  db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, note, created_by, created_at)
    values ('${p.employeeId}', 'annual', '2026-01-01', 'accrual', ${days}, 'Fictional days on record', '${hr.userId}', '2026-01-01T00:00:00Z')`);

/**
 * HR has confirmed this person's Annual balance at `figure`: the ledger is brought to the figure and a current confirmation is stored, as
 * fixtures written by the database owner. The boundary is taken after the ledger row (clock time), as the real function takes it. An
 * earlier current confirmation is superseded, as a real correction does.
 */
async function confirmedAnnual(p: Person, figure: number, outcome: "confirmed" | "needs_review" = "confirmed") {
  const id = randomUUID();
  await db.seed(`
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by)
      select '${p.employeeId}', 'annual', '2026-06-01', 'adjustment', ${figure} - b.b, 'balance_confirmation', 'Fictional confirmed balance', '${hr.userId}'
      from (select coalesce(sum(amount_days), 0) as b from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = 'annual') b
      where ${figure} - b.b <> 0;
    update leave_balance_confirmations set status = 'superseded' where employee_id = '${p.employeeId}' and leave_kind = 'annual' and status = 'current';
    insert into leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance,
        mode, entitlement_covered, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
      values ('${id}', '${p.employeeId}', (select company_id from employees where id = '${p.employeeId}'), 'annual', 'confirmation', 'current', '${outcome}', '2026-06-01',
        ${Math.max(figure, 0)}, ${Math.max(figure, 0)}, 0, ${Math.max(figure, 0)}, 'imported_balance', ${outcome === "confirmed" ? 0 : "null"}, clock_timestamp(), 'fixture', 'fixture', 'fixture-${id}', '${hr.userId}');
  `);
}

const submit = async (p: Person, s: { start: string; end: string }, days: number, confirmAdvance = false, type = "annual") =>
  (await asCommit<{ id: string }>(p, "select submit_leave_request($1, $2::date, $3::date, false, false, $4, 'Fictional reason', $5) as id", [type, s.start, s.end, days, confirmAdvance]))[0]!.id;
/** A request that was already waiting (written as a fixture by the owner, with its step), for cases the submit function would stop for consent. */
async function waitingFixture(p: Person, days: number, approver: Person = manager) {
  const s = await span(days);
  const id = randomUUID();
  const stepId = randomUUID();
  await db.seed(`
    insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${id}', '${p.employeeId}', 'annual', '${s.start}', '${s.end}', ${days});
    insert into approvals (id, entity_type, entity_id, step_order, approver_id) values ('${stepId}', 'leave_request', '${id}', 1, '${approver.userId}');`);
  return { id, stepId };
}
const pendingStep = async (requestId: string) => (await read<{ id: string }>(`select id from approvals where entity_type = 'leave_request' and entity_id = '${requestId}' and decision = 'pending'`))[0]?.id ?? "";
const decide = (p: Person, approvalId: string, decision: "approved" | "rejected", comments: string | null = null) =>
  asCommit(p, "select decide_leave_approval($1, $2::approval_decision, $3)", [approvalId, decision, comments]);
const consent = (p: Person, requestId: string, days: number) => asCommit(p, "select confirm_leave_advance($1, $2) as v", [requestId, days]).then((r) => r[0]!.v as Row);
const hrDecide = (who: Person, requestId: string, decision: string, note: string | null = "Fictional note") =>
  asCommit(who, "select hr_decide_leave_advance($1, $2, $3) as v", [requestId, decision, note]).then((r) => r[0]!.v as Row);
const status = async (requestId: string) => (await read<{ status: string }>(`select status from leave_requests where id = '${requestId}'`))[0]!.status;
const ledgerRows = (requestId: string) =>
  read<{ entry_type: string; amount: number; created_by: string }>(
    `select entry_type::text, amount_days::float8 as amount, created_by from leave_ledger where reference_type = 'leave_request' and reference_id = '${requestId}' order by created_at, entry_type`);
const balance = async (p: Person) => (await read<{ b: number }>(`select coalesce(sum(amount_days), 0)::float8 as b from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = 'annual'`))[0]!.b;
const agreement = async (requestId: string) =>
  (await read(`select status, advance_days::float8 as days, decided_by, consented_at is not null as consented, posted_days::float8 as posted, posted_by, earlier_decisions
               from leave_advance_agreements where leave_request_id = '${requestId}'`))[0];
const recheck = async (who: Person, requestId: string) => (await asRead(who, "select leave_request_impact($1) as j", [requestId]))[0]!.j.recheck as Row;
const hrList = async (who: Person) => (await asRead(who, "select hr_leave_advance_rechecks() as j"))[0]!.j as Row[];
/** A balance change prepared by one HR Admin and approved by another (the real functions): the ordinary reviewed way a balance moves. */
async function reviewedAdjustment(p: Person, amount: number) {
  const v = (await asCommit(hr, "select hr_prepare_leave_adjustment($1, 'annual', $2, 'Fictional reason: payroll note', 'Fictional case 7', null, $3) as v", [p.employeeId, amount, `k-${randomUUID()}`]))[0]!.v as Row;
  const reviewId = (v.review?.id ?? v.id ?? v.review_id) as string;
  await asCommit(hr2, "select hr_decide_leave_balance_change($1, 'approve', 'Fictional review note')", [reviewId]);
}

/** Everything a refused action must leave untouched, as one comparable value. */
async function snapshot() {
  const rows = await read<{ s: string }>(`
    select md5(
      coalesce((select string_agg(md5(r::text), ',' order by r.id) from leave_requests r), '') || '|' ||
      coalesce((select string_agg(md5(a::text), ',' order by a.id) from approvals a), '') || '|' ||
      coalesce((select string_agg(md5(l::text), ',' order by l.id) from leave_ledger l), '') || '|' ||
      coalesce((select string_agg(md5(c::text), ',' order by c.id) from comp_day_ledger c), '') || '|' ||
      coalesce((select string_agg(md5(x::text), ',' order by x.id) from leave_advance_agreements x), '') || '|' ||
      coalesce((select string_agg(md5(k::text), ',' order by k.id) from leave_calendar_confirmations k), '') || '|' ||
      (select count(*) from audit_log)::text
    ) as s`);
  return rows[0]!.s;
}
/** Row counts of every table in the public schema, to show which tables an approved advance touches (and that no pay table is among them). */
async function tableCounts() {
  const names = (await read<{ t: string }>(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).map((r) => r.t);
  const out: Record<string, number> = {};
  for (const t of names) out[t] = (await read<{ n: number }>(`select count(*)::int as n from public."${t}"`))[0]!.n;
  return out;
}

beforeAll(async () => {
  await db.setup();
  // Row 113 changed the order (manager confirms, then one HR decision), proved in hr_leave_manager_then_hr.rls.test.ts. This suite proves the rules underneath,
  // and HR agreements recorded before row 113, so it runs with the owner's forward-recovery switch off.
  await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_manager_then_hr', false, 'test: earlier order') on conflict (key) do update set enabled = false`);
  await fx.setupDatabase();
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  hr2 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  otherHr = await newPerson(COMPANY_OTHER, "AE", ["hr_admin"]);
  plManager = await newPerson(COMPANY_PL, "PL", ["line_manager"]);
  await newPerson(COMPANY_PL, "PL", ["ceo"]);
  calendarHr = await newPerson(COMPANY_AE, "AE");
  globalCeo = await newPerson(COMPANY_AE, "AE");
  globalCto = await newPerson(COMPANY_AE, "AE");
  await db.seed(`
    insert into user_roles (user_id, role, company_id) values ('${calendarHr.userId}', 'hr_admin', null), ('${globalCeo.userId}', 'ceo', null), ('${globalCto.userId}', 'cto', null);
    update profiles set account_status = 'active';
    update employees set manager_id = null where id in ('${globalCeo.employeeId}', '${globalCto.employeeId}');
    update employees set manager_id = '${ceo.employeeId}' where id in ('${manager.employeeId}', '${hr.employeeId}', '${hr2.employeeId}', '${calendarHr.employeeId}');
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 231, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now()),
             ('${randomUUID()}', 'PL', 'leave_rules', 231, '2026-06-01', 'active', '{"deduction_mode":"workingDays"}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 231
      union all select id, 'recovery', 'Recovery Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 231;
  `);
}, 120_000);
afterAll(async () => {
  await db.teardown();
});


/** What the web does before a confirmation: the protected function issues the entitlement basis for THIS HR person, then the person confirms. */
const facts = async (who: Person, p: Person) => (await asRead(who, "select hr_leave_balance_facts($1, null) as v", [p.employeeId]))[0]!.v as Row;
async function confirmAnnual(who: Person, p: Person, figure: number) {
  const f = await facts(who, p);
  const basis = (await read(`select (lbc_issue_entitlement_basis('${who.userId}', '${p.employeeId}', '${f.confirmed_through}', 'imported_balance', round(lbc_entitlement_to_date('${p.employeeId}', '${f.confirmed_through}'), 2), 0, '{}'::jsonb, null))->>'basis_id' as id`))[0]!.id as string;
  return (await asCommit(who, "select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v",
    [p.employeeId, f.confirmed_through, JSON.stringify({ figure, mode: "imported_balance", basis_id: basis }), "Fictional reason", f.evidence_token, `k-${randomUUID()}`]))[0]!.v as Row;
}
const deductionCount = async (requestId: string) => Number((await read<{ n: string }>(`select count(*) as n from leave_ledger where reference_type = 'leave_request' and reference_id = '${requestId}' and entry_type = 'deduction'`))[0]!.n);

describe("6. provisional Annual Leave: HR's confirmation comes before the final deduction", () => {
  it("19 provisional days and a 5-day request: it is sent and reviewed, but not finally approved or deducted; after HR confirms 19 it becomes 14 exactly once", async () => {
    const p = await staff(19);                                     // 19 days on record, nothing confirmed
    const id = await submit(p, await span(5), 5);
    expect(await status(id)).toBe("submitted");
    const step = await pendingStep(id);
    expect(step).not.toBe("");
    const before = await snapshot();
    const held = await failure(decide(manager, step, "approved"));
    expect(held?.hint).toBe("advance_confirmation_needed");
    expect(held?.message).toMatch(/\(19 day\(s\)\) covers this request of 5 day\(s\), but HR has not confirmed it yet/);
    expect(held?.message).not.toMatch(/does not cover|shortfall cannot be known|advance leave/i);
    expect(await snapshot()).toBe(before);                         // nothing saved: the request, its step and the ledger are as they were
    expect(await status(id)).toBe("submitted");
    expect(await ledgerRows(id)).toEqual([]);
    expect(await balance(p)).toBe(19);
    expect(await agreement(id)).toBeUndefined();                    // no advance forced
    expect(await recheck(manager, id)).toMatchObject({ state: "confirmation_needed", advance_needed: 0, next_actor: "hr", balance: 19, days: 5, confirmation_state: "none" });
    expect((await recheck(p, id)).state).toBe("confirmation_needed");
    expect((await hrList(hr)).find((x) => x.request_id === id)).toMatchObject({ state: "confirmation_needed", employee_id: p.employeeId, total_days: 5, balance: 19 });
    expect((await hrList(otherHr)).find((x) => x.request_id === id)).toBeUndefined();
    // the employee's own consent has nothing to agree to: no advance exists, and nothing is created
    const c = await failure(consent(p, id, 0));
    expect(await agreement(id)).toBeUndefined();
    expect(c === null || /advance/i.test(c.message)).toBe(true);
    // HR confirms 19 through the existing confirmation, then the SAME step approves: 14, one deduction
    await confirmAnnual(hr, p, 19);
    expect(await recheck(manager, id)).toMatchObject({ state: "covered", confirmation_state: "confirmed" });
    expect((await hrList(hr)).find((x) => x.request_id === id)).toBeUndefined();
    await decide(manager, step, "approved");
    expect(await status(id)).toBe("approved");
    expect(await balance(p)).toBe(14);
    expect((await ledgerRows(id)).map((r) => r.amount)).toEqual([-5]);
    // a retry changes nothing and posts nothing more
    const again = await failure(decide(manager, step, "approved"));
    expect(again).not.toBeNull();
    expect(await balance(p)).toBe(14);
    expect(await deductionCount(id)).toBe(1);
    expect(await agreement(id)).toBeUndefined();
  });

  it("a confirmed balance that covers the request needs nothing new for the next booking; a second request is not asked to confirm again", async () => {
    const p = await staff(10);
    await confirmedAnnual(p, 10);
    const a = await submit(p, await span(3), 3);
    await decide(manager, await pendingStep(a), "approved");
    const b = await submit(p, await span(2), 2);
    expect(await recheck(manager, b)).toMatchObject({ state: "covered", confirmation_state: "confirmed" });
    await decide(manager, await pendingStep(b), "approved");
    expect(await balance(p)).toBe(5);
    expect(await deductionCount(a)).toBe(1);
    expect(await deductionCount(b)).toBe(1);
  });

  it("a stale confirmation (an unreviewed entry after it) holds the request again; HR confirming the balance as it is releases it", async () => {
    const p = await staff(8);
    await confirmedAnnual(p, 8);
    const id = await submit(p, await span(2), 2);
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, note, created_by, created_at)
      values ('${p.employeeId}', 'annual', '2026-07-01', 'adjustment', 1, 'Fictional unreviewed entry', '${hr.userId}', clock_timestamp())`);
    const step = await pendingStep(id);
    const held = await failure(decide(manager, step, "approved"));
    expect(held?.hint).toBe("advance_confirmation_needed");
    expect(held?.message).toMatch(/changed after HR confirmed it/);
    expect(await recheck(manager, id)).toMatchObject({ state: "confirmation_needed", confirmation_state: "stale" });
    expect(await status(id)).toBe("submitted");
    await confirmedAnnual(p, 9);
    await decide(manager, step, "approved");
    expect(await balance(p)).toBe(7);
  });

  it("a genuine shortfall keeps every earlier rule: unconfirmed is balance_unknown, confirmed needs the employee's consent, HR's agreement and the limit", async () => {
    const short = await staff(2);
    const id = await submit(short, await span(5), 5);
    expect((await failure(decide(manager, await pendingStep(id), "approved")))?.hint).toBe("advance_balance_unknown");
    expect(await recheck(manager, id)).toMatchObject({ state: "balance_unknown" });
    await confirmedAnnual(short, 2);
    expect(await recheck(manager, id)).toMatchObject({ state: "consent_needed", advance_needed: 3 });
    expect((await failure(decide(manager, await pendingStep(id), "approved")))?.hint).toBe("advance_consent_needed");
    await consent(short, id, 3);
    expect((await hrList(hr)).find((x) => x.request_id === id)).toBeUndefined();   // HR's own agreement is the next step, listed elsewhere
    expect(await balance(short)).toBe(2);
  });

  it("other leave types are not touched: a Recovery request is not an Annual recheck at all, with or without an Annual confirmation", async () => {
    const p = await staff(0);
    const id = randomUUID();
    const s = await span(1);
    await db.seed(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${id}', '${p.employeeId}', 'recovery', '${s.start}', '${s.end}', 1)`);
    expect((await read(`select leave_advance_recheck('${id}', null) as j`))[0]!.j).toEqual({ state: "not_applicable" });
    expect((await read(`select leave_request_needs_hr_first('${id}') as h`))[0]!.h).toBe(false);
  });

  it("an executive for all companies: automatic approval waits for HR's confirmation too, then posts once", async () => {
    await record(globalCto, 4);
    const id = await submit(globalCto, await span(1), 1);
    expect(await status(id)).toBe("submitted");                    // provisional: not processed at once
    expect(await ledgerRows(id)).toEqual([]);
    expect((await hrList(hr)).find((x) => x.request_id === id)).toMatchObject({ state: "confirmation_needed" });
    await confirmAnnual(hr, globalCto, 4);
    const step = await pendingStep(id);
    await decide(globalCeo, step, "approved");
    expect(await status(id)).toBe("approved");
    expect(await deductionCount(id)).toBe(1);
    expect(await balance(globalCto)).toBe(3);
  });

  it("the recheck never answers covered while the confirmation is missing or held, so the ledger guard has no way to post", async () => {
    const p = await staff(3);
    const id = await submit(p, await span(1), 1);
    expect((await recheck(manager, id)).state).toBe("confirmation_needed");
    await db.seed(`update leave_requests set status = 'cancelled' where id = '${id}'`);
    expect((await read(`select leave_advance_recheck('${id}', null) as j`))[0]!.j).toEqual({ state: "not_applicable" });
  });
});
