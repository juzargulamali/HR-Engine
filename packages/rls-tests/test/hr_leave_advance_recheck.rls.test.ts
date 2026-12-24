import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// HR Batch 1 round 2 (20270126000600): QA-ROUND-2 section 1, "R0D · Q01/Q07/Q10/Q30 · F7 · LEAVE-02/07/12/16", first and second points.
//   A. The advance is worked out AGAIN before any deduction or automatic approval takes effect (leave_advance_recheck, called where the
//      days are taken off). Unknown shortfall: nothing is posted, the request is kept for HR. A larger advance than agreed: the employee's
//      explicit consent, then HR, then the reviewer, each for the correct amount. No pay deduction, no conversion to unpaid leave.
//   B. A calendar counts for a day count only once HR has confirmed it (leave_calendar_confirmations, hr_confirm_leave_calendar).
// Every holiday date in this file is FICTIONAL (named so) and none is a statement about a real calendar. Fictional people only.
// Calls that must leave a stored result COMMIT; results are read back with plain owner reads.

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

describe("A. Q01 / Q30 / F7 / LEAVE-12: the advance is worked out again before anything is taken off", () => {
  it("a balance falling from four days to two while a four-day request waits: nothing is posted until the employee, HR and the reviewer have each agreed to two days", async () => {
    const p = await staff();
    const outsider = await staff();
    await confirmedAnnual(p, 4);
    const id = await submit(p, await span(4), 4);                        // four days against four: no advance when it was sent
    expect((await read(`select advance_days from leave_requests where id = '${id}'`))[0]!.advance_days).toBeNull();
    expect(await agreement(id)).toBeUndefined();
    expect(await recheck(manager, id)).toMatchObject({ state: "covered", advance_needed: 0, balance: 4 });

    await reviewedAdjustment(p, -2);                                     // the balance falls to two, by a reviewed change
    expect(await balance(p)).toBe(2);
    expect(await recheck(manager, id)).toMatchObject({ state: "consent_needed", next_actor: "employee", balance: 2, days: 4, advance_needed: 2, consented_days: 0, confirmation_state: "confirmed" });

    const step = await pendingStep(id);
    let before = await snapshot();
    const refused = await failure(decide(manager, step, "approved"));
    expect(refused?.message).toMatch(/now needs 2 day\(s\) of advance Annual Leave: the balance changed while it was waiting, and the employee agreed to 0 day\(s\) when it was sent/);
    expect(refused?.hint).toBe("advance_consent_needed");
    expect(await snapshot()).toBe(before);                               // no deduction, no approval, no audit row
    expect(await status(id)).toBe("submitted");
    expect(await pendingStep(id)).toBe(step);

    // HR cannot agree for the employee, and nobody else can give the employee's consent
    expect((await failure(hrDecide(hr, id, "agreed")))?.message).toMatch(/asks for no advance leave, so there is nothing to decide/);
    for (const who of [manager, hr, otherHr, outsider]) {
      const e = await failure(consent(who, id, 2));
      expect(e?.message).toMatch(/not found, or it is not yours/);
    }
    // the employee must confirm the figure the database works out now, not another one
    expect((await failure(consent(p, id, 1)))?.message).toMatch(/needs 2 day\(s\) of advance Annual Leave now, not 1/);
    expect((await failure(consent(p, id, 4)))?.message).toMatch(/needs 2 day\(s\) of advance Annual Leave now, not 4/);
    expect(await snapshot()).toBe(before);

    expect(await consent(p, id, 2)).toMatchObject({ advance_days: 2, hr_status: "requested", replayed: false });
    expect(await agreement(id)).toMatchObject({ status: "requested", days: 2, consented: true, posted: null });
    before = await snapshot();
    expect(await consent(p, id, 2)).toMatchObject({ advance_days: 2, replayed: true });   // a repeat changes nothing
    expect(await snapshot()).toBe(before);
    expect(await recheck(manager, id)).toMatchObject({ state: "hr_needed", next_actor: "hr", advance_needed: 2, consented_days: 2 });

    // the reviewer still cannot approve alone; another company's HR Admin cannot agree
    expect((await failure(decide(manager, step, "approved")))?.message).toMatch(/must agree to the advance/);
    expect((await failure(hrDecide(otherHr, id, "agreed")))?.message).toMatch(/Only HR Admin may decide an advance/);
    expect(await snapshot()).toBe(before);

    expect(await hrDecide(hr, id, "agreed")).toMatchObject({ status: "agreed", advance_days: 2, replayed: false });
    expect(await hrDecide(hr, id, "agreed")).toMatchObject({ status: "agreed", replayed: true });
    expect(await recheck(manager, id)).toMatchObject({ state: "ready", advance_needed: 2, hr_agreed_days: 2 });
    await decide(manager, step, "approved");
    expect(await status(id)).toBe("approved");
    expect((await ledgerRows(id)).map((r) => [r.entry_type, r.amount, r.created_by])).toEqual([["deduction", -4, manager.userId]]);
    expect(await balance(p)).toBe(-2);
    // the amount in effect when the days were taken off, who agreed and who approved, are on the agreement; the decision history is in the audit log
    expect(await agreement(id)).toMatchObject({ status: "agreed", days: 2, decided_by: hr.userId, posted: 2, posted_by: manager.userId });
    const audit = await read(`select action, actor_id from audit_log where table_name = 'leave_advance_agreements' and record_id = (select id from leave_advance_agreements where leave_request_id = '${id}') order by occurred_at, id`);
    expect(audit.map((a) => a.actor_id)).toEqual([p.userId, hr.userId, manager.userId]);
    // a second decision is refused and posts nothing more
    before = await snapshot();
    expect(await failure(decide(manager, step, "approved"))).not.toBeNull();
    expect(await snapshot()).toBe(before);
  });

  it("an advance that grows after HR agreed goes back to the employee and to HR for the larger amount; the earlier consent and decision are kept", async () => {
    const p = await staff();
    await confirmedAnnual(p, 4);
    const id = await submit(p, await span(6), 6, true);                  // two days of advance, stated on the form
    expect(await agreement(id)).toMatchObject({ status: "requested", days: 2, consented: true });
    await hrDecide(hr, id, "agreed");
    await reviewedAdjustment(p, -1);                                     // the balance falls to three: the advance is now three
    const step = await pendingStep(id);
    const before = await snapshot();
    expect((await failure(decide(manager, step, "approved")))?.message).toMatch(/now needs 3 day\(s\) of advance Annual Leave.*agreed to 2 day\(s\)/);
    expect(await snapshot()).toBe(before);
    await consent(p, id, 3);
    const x = await agreement(id);
    expect(x).toMatchObject({ status: "requested", days: 3, decided_by: null });
    expect(x!.earlier_decisions).toHaveLength(1);
    expect(x!.earlier_decisions[0]).toMatchObject({ advance_days: 2, status: "agreed", decided_by: hr.userId });
    expect((await failure(decide(manager, step, "approved")))?.message).toMatch(/must agree to the advance/);
    await hrDecide(hr2, id, "agreed");
    await decide(manager, step, "approved");
    expect(await balance(p)).toBe(-3);
    expect(await agreement(id)).toMatchObject({ status: "agreed", days: 3, decided_by: hr2.userId, posted: 3 });
  });

  it("an advance that shrinks needs nothing new: what was agreed covers it, and only the smaller amount is recorded as taken", async () => {
    const p = await staff();
    await confirmedAnnual(p, 4);
    const id = await submit(p, await span(6), 6, true);
    await hrDecide(hr, id, "agreed");
    await reviewedAdjustment(p, 1);                                      // the balance rises to five: the advance is now one
    await decide(manager, await pendingStep(id), "approved");
    expect(await balance(p)).toBe(-1);
    expect(await agreement(id)).toMatchObject({ status: "agreed", days: 2, posted: 1 });
  });

  it("an absent confirmation: days on record that cover the request wait for HR's confirmation (row 97); a shortfall that cannot be known is kept for HR, never posted", async () => {
    // CHANGED IN ROW 97 (was: "approved as before"): five days on record with NO confirmation are provisional. Approval of a three-day request is held
    // until HR confirms; the confirmation is then enough, and the request, its step and the approver's earlier work are kept.
    const covered = await staff(5);
    const ok = await submit(covered, await span(3), 3);
    const heldCover = await failure(decide(manager, await pendingStep(ok), "approved"));
    expect(heldCover?.hint).toBe("advance_confirmation_needed");
    expect(await balance(covered)).toBe(5);
    expect(await ledgerRows(ok)).toEqual([]);
    expect(await recheck(covered, ok)).toMatchObject({ state: "confirmation_needed", advance_needed: 0, next_actor: "hr", confirmation_state: "none" });
    await confirmedAnnual(covered, 5);
    await decide(manager, await pendingStep(ok), "approved");
    expect(await balance(covered)).toBe(2);

    const p = await staff(1);                                            // one day on record, nothing confirmed
    const id = await submit(p, await span(3), 3);                        // sending stays possible (provisional), with no advance claimed
    expect((await read(`select advance_days from leave_requests where id = '${id}'`))[0]!.advance_days).toBeNull();
    const step = await pendingStep(id);
    const before = await snapshot();
    const held = await failure(decide(manager, step, "approved"));
    expect(held?.hint).toBe("advance_balance_unknown");
    expect(held?.message).toMatch(/balance on record \(1 day\(s\)\) does not cover this request of 3 day\(s\), and the shortfall cannot be known: HR has not confirmed this Annual Leave balance yet/);
    // neither the employee's consent nor HR's agreement can stand in for the missing confirmation
    expect((await failure(consent(p, id, 2)))?.message).toMatch(/advance cannot be worked out yet: HR has not confirmed/);
    expect(await snapshot()).toBe(before);
    expect(await status(id)).toBe("submitted");
    expect(await recheck(p, id)).toMatchObject({ state: "balance_unknown", next_actor: "hr", confirmation_state: "none" });
    // HR sees it on the HR list (another company's HR Admin does not; an HR Admin never sees their own request there)
    expect((await hrList(hr)).find((x) => x.request_id === id)).toMatchObject({ state: "balance_unknown", employee_id: p.employeeId, total_days: 3, balance: 1 });
    expect((await hrList(otherHr)).find((x) => x.request_id === id)).toBeUndefined();
    // it can still be rejected, or resolved: HR confirms three days and the same step then approves with no advance at all
    await confirmedAnnual(p, 3);
    expect(await recheck(manager, id)).toMatchObject({ state: "covered", advance_needed: 0 });
    expect((await hrList(hr)).find((x) => x.request_id === id)).toBeUndefined();
    await decide(manager, step, "approved");
    expect(await balance(p)).toBe(0);
    expect(await agreement(id)).toBeUndefined();
  });

  it("a stale confirmation: an unreviewed change after HR confirmed makes the shortfall unknown again until HR confirms the balance as it is", async () => {
    const p = await staff();
    await confirmedAnnual(p, 4);
    expect((await read(`select leave_annual_confirmation_state('${p.employeeId}') as j`))[0]!.j).toMatchObject({ state: "confirmed" });
    // approved leave, its cancellation and a reviewed change are ordinary movements: they do not make the confirmation stale
    const routine = await submit(p, await span(1), 1);
    await decide(manager, await pendingStep(routine), "approved");
    await reviewedAdjustment(p, 1);
    expect((await read(`select leave_annual_confirmation_state('${p.employeeId}') as j`))[0]!.j).toMatchObject({ state: "confirmed" });
    expect(await balance(p)).toBe(4);

    // an entry nobody reviewed (written here as the owner; a signed-in person cannot write one), after the confirmation
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by)
      values ('${p.employeeId}', 'annual', current_date, 'adjustment', -3, 'manual_adjustment', 'Fictional unreviewed entry', '${hr.userId}')`);
    expect((await read(`select leave_annual_confirmation_state('${p.employeeId}') as j`))[0]!.j).toMatchObject({ state: "stale", reason: expect.stringMatching(/changed after HR confirmed it, by an entry that was not reviewed/) });
    const s = await span(3);
    const preview = (await asRead(p, "select leave_request_preview('annual', $1::date, $2::date, false, false) as j", [s.start, s.end]))[0]!.j;
    expect(preview.position).toMatchObject({ available: 1, confirmed: false, confirmation_state: "stale", advance_needed: null, existing_advance: null, shortfall: 2 });

    const id = await submit(p, s, 3);                                    // provisional: no advance is claimed from a stale figure
    const step = await pendingStep(id);
    const before = await snapshot();
    const held = await failure(decide(manager, step, "approved"));
    expect(held?.hint).toBe("advance_balance_unknown");
    expect(held?.message).toMatch(/cannot be known: The Annual Leave balance was changed after HR confirmed it, by an entry that was not reviewed/);
    expect((await failure(hrDecide(hr, id, "agreed")))?.message).toMatch(/asks for no advance leave/);
    expect(await snapshot()).toBe(before);

    // a confirmation HR's own record holds for review is not usable either
    await confirmedAnnual(p, 1, "needs_review");
    expect(await recheck(manager, id)).toMatchObject({ state: "balance_unknown", confirmation_state: "stale", confirmation_reason: expect.stringMatching(/held for review/) });
    expect((await failure(decide(manager, step, "approved")))?.hint).toBe("advance_balance_unknown");

    // HR confirms the balance as it is (one day): the shortfall is known (two days) and the ordinary consent, HR and reviewer steps follow
    await confirmedAnnual(p, 1);
    expect(await recheck(manager, id)).toMatchObject({ state: "consent_needed", advance_needed: 2 });
    await consent(p, id, 2);
    await hrDecide(hr, id, "agreed");
    await decide(manager, step, "approved");
    expect(await balance(p)).toBe(-2);
  });

  it("concurrent bookings: two waiting requests that each fit the balance alone are decided at the same instant; one is approved, the other is held, and the balance is never overdrawn without consent", async () => {
    for (let round = 0; round < 3; round += 1) {
      const p = await staff();
      await confirmedAnnual(p, 4);
      const a = await waitingFixture(p, 4);
      const b = await waitingFixture(p, 4);
      const settled = await Promise.allSettled([decide(manager, a.stepId, "approved"), decide(manager, b.stepId, "approved")]);
      const rejected = settled.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
      expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0]!.reason as { code?: string }).code).not.toBe("40P01");
      expect((rejected[0]!.reason as Error).message).toMatch(/now needs 4 day\(s\) of advance Annual Leave/);
      expect(await balance(p)).toBe(0);
      const states = [await status(a.id), await status(b.id)].sort();
      expect(states).toEqual(["approved", "submitted"]);
      const waiting = (await status(a.id)) === "submitted" ? a : b;
      expect(await ledgerRows(waiting.id)).toEqual([]);
      expect(await pendingStep(waiting.id)).toBe(waiting.stepId);
    }
  });

  it("a second booking approved first: the request that was sent without an advance is held for the amount the first one used", async () => {
    const p = await staff();
    await confirmedAnnual(p, 4);
    const first = await submit(p, await span(4), 4);                     // no advance: four against four
    const second = await submit(p, await span(2), 2, true);              // counted after the waiting request: two days stated as an advance
    await hrDecide(hr, second, "agreed");
    await decide(manager, await pendingStep(second), "approved");        // approved first: it uses two of the four, no advance in effect
    expect(await agreement(second)).toMatchObject({ posted: 0 });
    expect(await balance(p)).toBe(2);
    const before = await snapshot();
    expect((await failure(decide(manager, await pendingStep(first), "approved")))?.message).toMatch(/now needs 2 day\(s\) of advance Annual Leave/);
    expect(await snapshot()).toBe(before);
  });

  it("six days outstanding: plus four is allowed, plus five is refused, when it is sent and when it is decided", async () => {
    const p = await staff();
    await confirmedAnnual(p, -6);
    // sending five: refused with the figures, nothing written
    let before = await snapshot();
    const five = await failure(submit(p, await span(5), 5, true));
    expect(five?.message).toMatch(/already have 6 day\(s\) of advance outstanding and the limit is 10 at any one time, so at most 4 more/);
    expect(await snapshot()).toBe(before);
    // a five-day request that was already waiting: refused at the decision, and neither consent nor HR can lift the limit
    const old = await waitingFixture(p, 5);
    before = await snapshot();
    const refused = await failure(decide(manager, old.stepId, "approved"));
    expect(refused?.hint).toBe("advance_over_limit");
    expect(refused?.message).toMatch(/would leave 11 day\(s\) of advance Annual Leave outstanding. The limit is 10/);
    expect((await failure(consent(p, old.id, 5)))?.message).toMatch(/at most 4 more can be asked for/);
    expect(await snapshot()).toBe(before);
    expect(await recheck(manager, old.id)).toMatchObject({ state: "over_limit", advance_after: 11, advance_limit: 10 });
    await decide(manager, old.stepId, "rejected", "Fictional: beyond the advance limit");
    // sending four: allowed with the tick, HR agrees, the reviewer approves, exactly ten outstanding
    const id = await submit(p, await span(4), 4, true);
    expect(await agreement(id)).toMatchObject({ status: "requested", days: 4 });
    await hrDecide(hr, id, "agreed");
    await decide(manager, await pendingStep(id), "approved");
    expect(await balance(p)).toBe(-10);
    expect(await agreement(id)).toMatchObject({ posted: 4, posted_by: manager.userId });
  });

  it("an agreed advance that would pass the limit by the time it is decided is refused then, with nothing posted", async () => {
    const p = await staff();
    await confirmedAnnual(p, -6);
    const id = await submit(p, await span(4), 4, true);
    await hrDecide(hr, id, "agreed");
    await reviewedAdjustment(p, -1);                                     // seven outstanding before the decision
    const before = await snapshot();
    expect((await failure(decide(manager, await pendingStep(id), "approved")))?.message).toMatch(/would leave 11 day\(s\) of advance Annual Leave outstanding/);
    expect(await snapshot()).toBe(before);
    expect(await status(id)).toBe("submitted");
  });

  it("automatic approval: an executive for all companies is processed at once only when the balance covers the days; otherwise the request is kept with a person and nothing is posted", async () => {
    // CHANGED IN ROW 97: the first request is processed at once only when HR has CONFIRMED the balance. Before that, the same covered request waits.
    await record(globalCeo, 3);
    const provisional = await submit(globalCeo, await span(1), 1);
    expect(await status(provisional)).toBe("submitted");
    expect(await ledgerRows(provisional)).toEqual([]);
    await asCommit(globalCeo, "select cancel_leave_request($1)", [provisional]);
    await confirmedAnnual(globalCeo, 3);
    const ok = await submit(globalCeo, await span(2), 2);
    expect(await status(ok)).toBe("approved");                           // covered and confirmed: processed at once, one deduction
    expect((await ledgerRows(ok)).map((r) => r.amount)).toEqual([-2]);
    // an unreviewed entry (two rows that net to nothing) makes the confirmation stale, as before
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, note, created_by, created_at)
      values ('${globalCeo.employeeId}', 'annual', '2026-07-01', 'adjustment', 1, 'Fictional unreviewed entry', '${hr.userId}', clock_timestamp()),
             ('${globalCeo.employeeId}', 'annual', '2026-07-01', 'adjustment', -1, 'Fictional unreviewed entry', '${hr.userId}', clock_timestamp())`);

    const kept = await submit(globalCeo, await span(2), 2);              // one day left on record, the confirmation stale: the shortfall is unknown
    expect(await status(kept)).toBe("submitted");
    expect(await ledgerRows(kept)).toEqual([]);
    const step = (await read(`select approver_id, decision::text as decision from approvals where entity_type = 'leave_request' and entity_id = '${kept}'`))[0]!;
    expect(step).toMatchObject({ approver_id: globalCto.userId, decision: "pending" });
    expect(await balance(globalCeo)).toBe(1);
    expect((await hrList(hr)).find((x) => x.request_id === kept)).toMatchObject({ state: "balance_unknown" });
    // the other executive cannot post it either while the shortfall is unknown
    const before = await snapshot();
    expect((await failure(decide(globalCto, await pendingStep(kept), "approved")))?.hint).toBe("advance_balance_unknown");
    expect(await snapshot()).toBe(before);
    await asCommit(globalCeo, "select cancel_leave_request($1)", [kept]);
  });

  it("no pay is deducted and no day becomes unpaid leave: an approved advance writes the leave deduction and its own records, and nothing else", async () => {
    const p = await staff();
    await confirmedAnnual(p, 1);
    const before = await tableCounts();
    const id = await submit(p, await span(3), 3, true);
    await hrDecide(hr, id, "agreed");
    await decide(manager, await pendingStep(id), "approved");
    const after = await tableCounts();
    const changed = Object.keys(after).filter((t) => after[t] !== before[t]).sort();
    // every table the whole journey wrote to; no payroll, compensation, loan or deduction table is among them
    for (const t of changed) expect(["approvals", "audit_log", "leave_advance_agreements", "leave_ledger", "leave_requests", "notifications"]).toContain(t);
    expect(changed).toEqual(expect.arrayContaining(["approvals", "leave_advance_agreements", "leave_ledger", "leave_requests"]));
    // the request is still the Annual Leave that was asked for, in full; the only ledger entry is its deduction, and the balance is negative for reconciliation
    expect((await read(`select leave_type_code, total_days::float8 as d, status::text as s from leave_requests where id = '${id}'`))[0]).toEqual({ leave_type_code: "annual", d: 3, s: "approved" });
    expect((await read(`select count(*)::int as n from leave_requests where employee_id = '${p.employeeId}'`))[0]!.n).toBe(1);
    expect((await ledgerRows(id)).map((r) => [r.entry_type, r.amount])).toEqual([["deduction", -3]]);
    expect(await balance(p)).toBe(-2);
  });

  it("the owner's switch for HR's agreement leaves the recheck, the consent and the limit in force", async () => {
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_advance_hr_agreement', false, 'fixture: switched off')
                   on conflict (key) do update set enabled = false, updated_at = now()`);
    try {
      const p = await staff();
      await confirmedAnnual(p, 4);
      const w = await waitingFixture(p, 6);
      expect((await failure(decide(manager, w.stepId, "approved")))?.hint).toBe("advance_consent_needed");
      const unknown = await staff(1);
      const u = await waitingFixture(unknown, 3);
      expect((await failure(decide(manager, u.stepId, "approved")))?.hint).toBe("advance_balance_unknown");
    } finally {
      await db.seed(`delete from hr_integrity_switches where key = 'leave_advance_hr_agreement'`);
    }
  });

  // Added at integration (row 93 with row 94; Q01, Q30 and the rehire rule). The real rehire path of hr_employment_exit.rls.test.ts.
  // Row 93 refuses an Annual booking while an earlier period is "payment not tracked" (trigger leave_requests_period_isolation). The recheck
  // is the second line: the balance it works with leaves the isolated days out, so the old days can never cover a booking of the new period.
  it("a rehired person with seven isolated old days and no new days: a one-day Annual booking is not approved against the old days, with the row 93 trigger on and with it off", async () => {
    const p = await staff(7);
    const day = async (offset: number) => (await read<{ d: string }>(`select (hr_business_date('AE', now()) + ${offset})::text as d`))[0]!.d;
    await asCommit(hr, `select hr_schedule_exit($1, $2::date, null, 'Fictional: resignation accepted')`, [p.employeeId, await day(-30)]);
    const rehire = (await asCommit(hr, `select hr_rehire_employee($1, $2::date, 'Fictional: returning') as r`, [p.employeeId, await day(-20)]))[0]!.r as Row;
    expect(rehire).toMatchObject({ status: "rehired", annual_balance_at_rehire: 7, annual_balance_status: "payment_not_tracked" });
    expect(await balance(p)).toBe(7);                                       // nothing is zeroed: the old days stay on the record
    expect((await read<{ d: number }>(`select _hr_annual_isolated_days('${p.employeeId}')::float8 as d`))[0]!.d).toBe(7);
    expect((await read<{ p: Row }>(`select leave_balance_position('${p.employeeId}', 'annual', 1, null) as p`))[0]!.p).toMatchObject({ available: 0, confirmed: false });

    // First line (row 93): the booking itself is refused, even written by the database owner.
    const refusedBooking = await failure(waitingFixture(p, 1));
    expect(refusedBooking?.message).toMatch(/earlier employment period has not been reconciled/);

    // Second line (the recheck), shown alone: with the row 93 trigger out of the way a one-day request waits with the manager...
    await db.seed(`alter table leave_requests disable trigger leave_requests_period_isolation`);
    let w: { id: string; stepId: string };
    try {
      w = await waitingFixture(p, 1);
    } finally {
      await db.seed(`alter table leave_requests enable trigger leave_requests_period_isolation`);
    }
    // ...and the recheck works with 0 days, not 7: the shortfall is not known, HR is next, and the request is on HR's list.
    const chk = (await read<{ j: Row }>(`select leave_advance_recheck('${w.id}', null) as j`))[0]!.j;
    expect(chk).toMatchObject({ state: "balance_unknown", balance: 0, days: 1, advance_needed: 1, next_actor: "hr" });
    expect((await hrList(hr)).some((r) => JSON.stringify(r).includes(w.id))).toBe(true);

    // The manager's approval with both lines in force: refused, nothing written.
    const before = await snapshot();
    const both = await failure(decide(manager, w.stepId, "approved"));
    expect(both?.code).toBe("23514");
    expect(both?.message).toMatch(/balance on record \(0 day\(s\)\) does not cover this request of 1 day\(s\)|earlier employment period has not been reconciled/);
    expect(await snapshot()).toBe(before);

    // And with the row 93 trigger switched off: the recheck alone still refuses, naming a balance of 0 (never the 7 old days).
    await db.seed(`alter table leave_requests disable trigger leave_requests_period_isolation`);
    try {
      const alone = await failure(decide(manager, w.stepId, "approved"));
      expect([alone?.code, alone?.hint]).toEqual(["23514", "advance_balance_unknown"]);
      expect(alone?.message).toMatch(/balance on record \(0 day\(s\)\) does not cover this request of 1 day\(s\)/);
      expect(alone?.message).toMatch(/Nothing was approved and nothing was taken off the balance/);
    } finally {
      await db.seed(`alter table leave_requests enable trigger leave_requests_period_isolation`);
    }
    expect(await snapshot()).toBe(before);
    expect(await status(w.id)).toBe("submitted");
    expect(await ledgerRows(w.id)).toEqual([]);
    expect(await balance(p)).toBe(7);
  });
});

describe("B. Q10 / LEAVE-02 / LEAVE-16: a calendar counts only once HR has confirmed it", () => {
  const state = async (country: string, year: number) => (await read<{ s: string }>(`select leave_calendar_year_state('${country}', ${year}) as s`))[0]!.s;
  const confirmCalendar = (who: Person, country: string, year: number, note: string | null = "Fictional note") =>
    asCommit(who, "select hr_confirm_leave_calendar($1, $2, $3) as v", [country, year, note]).then((r) => r[0]!.v as Row);
  const confirmations = (country: string, year: number) =>
    read(`select status, holiday_count, confirmed_by from leave_calendar_confirmations where country_code = '${country}' and calendar_year = ${year} order by confirmed_at`);

  it("a partially entered calendar (one fictional holiday in the year) is not a validated calendar: the request is refused, the reason and who resolves it are said, and only the holidays' HR Admin can confirm", async () => {
    // FICTIONAL: one row in 2029 for Poland, nowhere near the booking. This is the case the first journey mistook for a complete calendar.
    await db.seed(`insert into public_holidays (country_code, holiday_date, name) values ('PL', '2029-11-20', 'Fictional single holiday') on conflict do nothing`);
    expect(await state("PL", 2029)).toBe("not_confirmed");
    const p = await staff(20, plManager, COMPANY_PL, "PL");
    let before = await snapshot();
    const refused = await failure(submit(p, { start: "2029-03-05", end: "2029-03-09" }, 5));
    expect(refused?.message).toMatch(/The 2029 public holiday calendar for your country has holidays entered but HR has not confirmed that it is complete/);
    expect(refused?.message).toMatch(/An HR Admin who manages public holidays confirms it on the Holidays page/);
    expect(refused?.hint).toBe("calendar_not_confirmed");
    const preview = (await asRead(p, "select leave_request_preview('annual', '2029-03-05', '2029-03-09', false, false) as j"))[0]!.j;
    expect(preview).toMatchObject({ charge_days: null, calendar_missing_year: 2029, calendar_missing_reason: "not_confirmed", position: null });
    expect(preview.calendar_resolver).toMatch(/HR Admin who manages public holidays/);
    expect(await snapshot()).toBe(before);

    // who may confirm: not the employee, not a manager, not an HR Admin of one company (they cannot enter holidays either)
    for (const who of [p, plManager, hr, otherHr]) {
      const e = await failure(confirmCalendar(who, "PL", 2029));
      expect(e?.code).toBe("42501");
      expect(e?.message).toMatch(/Only an HR Admin who manages public holidays for this country may confirm its calendar/);
    }
    // a year with nothing entered cannot be confirmed at all
    expect((await failure(confirmCalendar(calendarHr, "PL", 2031)))?.message).toMatch(/No public holiday is entered for 2031 yet/);
    expect(await snapshot()).toBe(before);

    const done = await confirmCalendar(calendarHr, "PL", 2029);
    expect(done).toMatchObject({ country_code: "PL", year: 2029, holiday_count: 1, replayed: false });
    expect(await state("PL", 2029)).toBe("confirmed");
    expect(await confirmations("PL", 2029)).toEqual([{ status: "current", holiday_count: 1, confirmed_by: calendarHr.userId }]);
    expect((await read(`select count(*)::int as n from audit_log where table_name = 'leave_calendar_confirmations' and actor_id = '${calendarHr.userId}'`))[0]!.n).toBe(1);
    before = await snapshot();
    expect(await confirmCalendar(calendarHr, "PL", 2029)).toMatchObject({ replayed: true });   // a repeat writes nothing
    const pair = await Promise.all([confirmCalendar(calendarHr, "PL", 2029), confirmCalendar(calendarHr, "PL", 2029)]);
    expect(pair.every((r) => r.replayed)).toBe(true);
    expect(await snapshot()).toBe(before);

    const id = await submit(p, { start: "2029-03-05", end: "2029-03-09" }, 5);
    expect(await status(id)).toBe("submitted");
    // everyone signed in can read the state; only the holidays' HR Admin is told they can confirm
    const mine = (await asRead(p, "select leave_calendar_status() as j"))[0]!.j as Row[];
    expect(mine.find((y) => y.country_code === "PL" && y.year === 2029)).toMatchObject({ state: "confirmed", holiday_count: 1, may_confirm: false });
    const theirs = (await asRead(calendarHr, "select leave_calendar_status() as j"))[0]!.j as Row[];
    expect(theirs.find((y) => y.country_code === "PL" && y.year === 2029)).toMatchObject({ state: "confirmed", may_confirm: true });
  });

  it("a calendar changed after it was confirmed (a holiday added, or the working week) is unconfirmed again until HR confirms what it is now; the earlier confirmation is kept", async () => {
    await db.seed(`insert into public_holidays (country_code, holiday_date, name) values ('PL', '2029-06-06', 'Fictional added holiday')`);
    expect(await state("PL", 2029)).toBe("changed");
    const p = await staff(20, plManager, COMPANY_PL, "PL");
    const refused = await failure(submit(p, { start: "2029-06-04", end: "2029-06-08" }, 4));
    expect(refused?.hint).toBe("calendar_changed");
    expect(refused?.message).toMatch(/The 2029 public holiday calendar for your country was changed after HR confirmed it/);
    expect(await confirmCalendar(calendarHr, "PL", 2029)).toMatchObject({ holiday_count: 2, replayed: false });
    expect((await confirmations("PL", 2029)).map((c) => [c.status, c.holiday_count])).toEqual([["superseded", 1], ["current", 2]]);
    const id = await submit(p, { start: "2029-06-04", end: "2029-06-08" }, 4);   // Monday to Friday with the fictional Wednesday holiday: four days
    expect(await status(id)).toBe("submitted");

    await db.seed(`update countries set working_weekdays = array[1,2,3,4] where code = 'PL'`);
    expect(await state("PL", 2029)).toBe("changed");
    await db.seed(`update countries set working_weekdays = array[1,2,3,4,5] where code = 'PL'`);
    expect(await state("PL", 2029)).toBe("confirmed");
  });

  it("a booking that crosses two years with only one confirmed names the other year; once both are confirmed the days are counted across both", async () => {
    // FICTIONAL: Wednesday 2 January 2030.
    await db.seed(`insert into public_holidays (country_code, holiday_date, name) values ('PL', '2030-01-02', 'Fictional new-year holiday')`);
    expect(await state("PL", 2029)).toBe("confirmed");
    expect(await state("PL", 2030)).toBe("not_confirmed");
    const p = await staff(20, plManager, COMPANY_PL, "PL");
    const before = await snapshot();
    const cross = await failure(submit(p, { start: "2029-12-27", end: "2030-01-04" }, 6));
    expect(cross?.message).toMatch(/The 2030 public holiday calendar for your country has holidays entered but HR has not confirmed/);
    expect((await read(`select leave_calendar_gap('PL', '2029-12-27', '2030-01-04', 'annual') as g`))[0]!.g).toEqual({ year: 2030, reason: "not_confirmed" });
    // the other way round: the first year is the one that is missing
    expect((await read(`select leave_calendar_gap('PL', '2028-12-27', '2029-01-04', 'annual') as g`))[0]!.g).toEqual({ year: 2028, reason: "none_entered" });
    expect((await failure(submit(p, { start: "2028-12-27", end: "2029-01-04" }, 7)))?.message).toMatch(/public holidays for 2028 have not been entered/);
    expect(await snapshot()).toBe(before);
    await confirmCalendar(calendarHr, "PL", 2030);
    // Thu 27, Fri 28, Mon 31 December; Tue 1, (Wed 2 fictional holiday), Thu 3, Fri 4 January: six working days
    const id = await submit(p, { start: "2029-12-27", end: "2030-01-04" }, 6);
    expect((await read(`select total_days::float8 as d from leave_requests where id = '${id}'`))[0]!.d).toBe(6);
  });

  it("a Polish holiday on a working day is not charged, for Annual and for Recovery Leave, with the fictional 2027 calendar confirmed", async () => {
    // FICTIONAL: Wednesday 14 April 2027.
    await db.seed(`insert into public_holidays (country_code, holiday_date, name) values ('PL', '2027-04-14', 'Fictional weekday holiday') on conflict do nothing`);
    const p = await staff(20, plManager, COMPANY_PL, "PL");
    expect((await failure(submit(p, { start: "2027-04-12", end: "2027-04-16" }, 4)))?.hint).toBe("calendar_not_confirmed");
    await confirmCalendar(calendarHr, "PL", 2027);
    const rows = await read<{ annual: number; recovery: number }>(`
      select leave_expected_total_days('PL', '2027-04-12', '2027-04-16', false, false, 'annual')::float8 as annual,
             leave_expected_total_days('PL', '2027-04-12', '2027-04-16', false, false, 'recovery')::float8 as recovery`);
    expect(rows[0]).toEqual({ annual: 4, recovery: 4 });
    expect((await failure(submit(p, { start: "2027-04-12", end: "2027-04-16" }, 5)))?.message).toMatch(/does not match these dates/);
    const id = await submit(p, { start: "2027-04-12", end: "2027-04-16" }, 4);
    expect(await status(id)).toBe("submitted");
  });

  it("UAE, Friday 5 to Monday 8 February 2027: Annual Leave 4 days, Recovery Leave 2 days, with the fictional 2027 calendar confirmed; unconfirmed, Recovery is refused and Annual is not", async () => {
    expect(await state("AE", 2027)).toBe("confirmed");                   // the fictional AE 2027 fixture calendar (recoveryFixtures), confirmed as a fixture
    const p = await staff(20);
    const preview = async (type: string) => (await asRead(p, "select leave_request_preview($1, '2027-02-05', '2027-02-08', false, false) as j", [type]))[0]!.j;
    expect(await preview("annual")).toMatchObject({ charge_days: 4, calendar_missing_year: null });
    expect(await preview("recovery")).toMatchObject({ charge_days: 2, calendar_missing_year: null, recovery_workdays_only: true });
    expect((await failure(submit(p, { start: "2027-02-05", end: "2027-02-08" }, 4, false, "recovery")))?.message).toMatch(/does not match these dates/);
    const rec = await submit(p, { start: "2027-02-05", end: "2027-02-08" }, 2, false, "recovery");
    expect((await read(`select total_days::float8 as d from leave_requests where id = '${rec}'`))[0]!.d).toBe(2);
    await asCommit(p, "select cancel_leave_request($1)", [rec]);

    // FICTIONAL: one more row makes the confirmed calendar a changed one
    await db.seed(`insert into public_holidays (country_code, holiday_date, name) values ('AE', '2027-11-11', 'Fictional later holiday')`);
    expect(await state("AE", 2027)).toBe("changed");
    const before = await snapshot();
    expect((await failure(submit(p, { start: "2027-02-05", end: "2027-02-08" }, 2, false, "recovery")))?.hint).toBe("calendar_changed");
    expect(await preview("recovery")).toMatchObject({ charge_days: null, calendar_missing_year: 2027, calendar_missing_reason: "changed" });
    expect(await snapshot()).toBe(before);
    // UAE Annual Leave counts calendar days with no holiday rule: the calendar plays no part, so it is neither blocked nor changed
    expect(await preview("annual")).toMatchObject({ charge_days: 4, calendar_missing_year: null });
    const annual = await submit(p, { start: "2027-02-05", end: "2027-02-08" }, 4);
    expect((await read(`select total_days::float8 as d from leave_requests where id = '${annual}'`))[0]!.d).toBe(4);
    await asCommit(p, "select cancel_leave_request($1)", [annual]);

    await confirmFixtureCalendar(db, "AE", 2027);
    const again = await submit(p, { start: "2027-02-05", end: "2027-02-08" }, 2, false, "recovery");
    expect(await status(again)).toBe("submitted");
  });

  it("the migration can be run a second time: confirmations, agreements and waiting requests are unchanged", async () => {
    const before = await snapshot();
    await db.applyMigration("20270126000600_hr_leave_ledger_integrity.sql");
    expect(await snapshot()).toBe(before);
    expect(await state("PL", 2029)).toBe("confirmed");
  });
});
