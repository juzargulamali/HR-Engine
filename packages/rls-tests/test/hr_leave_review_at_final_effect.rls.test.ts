import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";

// HR Batch 1 leave QA (Q12), row 94, against a real Postgres. Fictional data only.
// THE REQUIRED REVIEW IS ENFORCED AT FINAL EFFECT, from the payroll coverage and facts as they are THEN, not only from the reviews that
// were written when the request was created. (The file hr_leave_second_review.rls.test.ts proves the rules themselves.)
// Header of the earlier file, kept for the fixtures it describes:
//   Q11 "Allow eligible probation requests through manager and HR."
//   Q12 "Allow a reasoned correction up to seven calendar days back. HR handles older requests and Finance reviews closed periods."
//   Q11 "For Poland, calculate scheduled hours and allow statutory exceptions only."
// What is proved: nothing is refused at sending; the manager alone is never enough for these cases and neither is HR or Finance alone;
// day seven needs no HR review and day eight does; rules that overlap each need their own agreement; a Polish half-day is kept as a
// review case and is never charged; the manager reads no decision note.
const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;
let hr: Person; let hr2: Person; let finance: Person; let ceo: Person; let manager: Person; let plManager: Person; let plHr: Person;

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const asCommit = <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const attempt = async (p: Person, sql: string, params: unknown[] = []) => {
  try { return { ok: true as const, rows: await asCommit(p, sql, params) }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, hint: (e as { hint?: string }).hint, message: String((e as Error).message) }; }
};
const dubai = async (offset: number) => (await read<{ d: string }>(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`))[0]!.d;
async function staff(managerOf: Person = manager, company = COMPANY_AE, country = "AE") {
  const p = await newPerson(company, country);
  await db.seed(`update employees set manager_id = '${managerOf.employeeId}' where id = '${p.employeeId}'`);
  return p;
}
const submit = async (p: Person, type: string, start: string, end: string, days: number, reason: string | null, halfEnd = false) =>
  (await asCommit<{ id: string }>(p, "select submit_leave_request($1, $2::date, $3::date, false, $6, $4, $5) as id", [type, start, end, days, reason, halfEnd]))[0]!.id;
const status = async (id: string) => (await read<{ s: string }>(`select status::text as s from leave_requests where id = '${id}'`))[0]!.s;
const reviews = async (id: string) => read<{ kind: string; status: string; reviewer_role: string }>(`select kind, status, reviewer_role from leave_request_reviews where leave_request_id = '${id}' order by kind`);
const step = async (id: string) => (await read<{ id: string; approver_id: string }>(`select id, approver_id from approvals where entity_type = 'leave_request' and entity_id = '${id}' and decision = 'pending'`))[0]!;
const approve = async (id: string, by: Person = manager) => attempt(by, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [(await step(id)).id]);
/** (Q12, bound decision) What the reviewer's screen shows NOW for this kind: the key of what is outstanding, or, when nothing is, the key of
 * the last decision (a repeated click). The decision is bound to it; hr_leave_review_bound_decision.rls.test.ts proves the binding itself. */
const shownKey = async (id: string, kind: string) => (await read<{ k: string | null }>(`select coalesce(
    (select o.basis ->> 'key' from leave_request_reviews_outstanding('${id}') o where o.kind = '${kind}' limit 1),
    (select v.basis ->> 'key' from leave_request_reviews v where v.leave_request_id = '${id}' and v.kind = '${kind}' and v.status <> 'requested' order by v.decided_at desc limit 1)) as k`))[0]!.k;
/** (late leave payroll corrections) What a plain Agree states for the months the KEY covers that were not sent: the run's figures are
 * unchanged for this leave. A month already sent is left out on purpose: its finding is the test's own to give. */
const unchangedFor = async (id: string, key: string | null | undefined) => key == null ? null : (await read<{ rec: Record<string, unknown> | null }>(`
  select (select jsonb_object_agg(m.key, jsonb_build_object('finding', 'unchanged')) from jsonb_each_text(b.basis -> 'states') m where m.value <> 'sent') as rec
    from (select coalesce((select o.basis from leave_request_reviews_outstanding('${id}') o where o.kind = 'closed_period' and o.basis ->> 'key' = '${key}' limit 1),
                          (select v.basis from leave_request_reviews v where v.leave_request_id = '${id}' and v.kind = 'closed_period' and v.basis ->> 'key' = '${key}' limit 1)) as basis) b`))[0]!.rec;
const review = async (by: Person, id: string, kind: string, decision = "agreed", note: string | null = null) => {
  const key = await shownKey(id, kind);
  const rec = kind === "closed_period" && decision === "agreed" ? await unchangedFor(id, key) : null;
  return attempt(by, `select leave_decide_request_review($1, $2, $3, $4, $5, $6::jsonb) as r`, [id, kind, decision, note, key, rec === null ? null : JSON.stringify(rec)]);
};
const annualTaken = async (p: Person) => (await read<{ n: number }>(`select coalesce(sum(amount_days), 0)::float8 as n from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = 'annual' and amount_days < 0`))[0]!.n;
const probation = (p: Person, end: string) => db.seed(`insert into employment_contracts (employee_id, contract_type, start_date, probation_end_date, is_current, version_no, created_by)
  select '${p.employeeId}', (enum_range(null::contract_type))[1], '2026-11-01', '${end}', true, 1, '${hr.userId}'`);

/** FIXTURE: a confirmed Annual Leave balance, so that the balance rules play no part and only the rule under test can hold the request. */
async function confirmedAnnual(p: Person, figure: number) {
  const id = randomUUID();
  await db.seed(`
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by)
      values ('${p.employeeId}', 'annual', '2026-06-01', 'adjustment', ${figure}, 'balance_confirmation', 'Fictional confirmed balance', '${hr.userId}');
    insert into leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance,
        mode, entitlement_covered, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
      values ('${id}', '${p.employeeId}', (select company_id from employees where id = '${p.employeeId}'), 'annual', 'confirmation', 'current', 'confirmed', '2026-06-01',
        ${figure}, ${figure}, 0, ${figure}, 'imported_balance', 0, clock_timestamp(), 'fixture', 'fixture', 'fixture-${id}', '${hr.userId}');
  `);
}

beforeAll(async () => {
  await db.setup();
  // Row 113 changed the order (manager confirms, then one HR decision), proved in hr_leave_manager_then_hr.rls.test.ts. This suite proves the rules underneath,
  // and HR agreements recorded before row 113, so it runs with the owner's forward-recovery switch off.
  await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_manager_then_hr', false, 'test: earlier order') on conflict (key) do update set enabled = false`);
  await fx.setupDatabase();
  await agreedCaseForEveryExit(db); // row 108: these tests are about what follows an exit
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  hr2 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  finance = await newPerson(COMPANY_AE, "AE", ["finance"]);
  ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  plManager = await newPerson(COMPANY_PL, "PL", ["line_manager"]);
  plHr = await newPerson(COMPANY_PL, "PL", ["hr_admin"]);
  await newPerson(COMPANY_PL, "PL", ["ceo"]);
  await db.seed(`update employees set manager_id = '${ceo.employeeId}' where id in ('${manager.employeeId}', '${hr.employeeId}', '${hr2.employeeId}', '${finance.employeeId}')`);
  await db.seed(`
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 301, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now()),
             ('${randomUUID()}', 'PL', 'leave_rules', 301, '2026-01-01', 'active', '{"deduction_mode":"workingDays"}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 301
      union all select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 301 and country_code = 'AE';
    -- A FIXTURE holiday for the Polish cases (never a live date): Wednesday 14 April 2027.
    insert into public_holidays (country_code, holiday_date, name) values ('PL', '2027-04-14', 'Fictional weekday holiday') on conflict do nothing;
  `);
  await confirmFixtureCalendar(db, "PL", 2027);
}, 120_000);
afterAll(async () => { await db.teardown(); });


const month = (day: string) => day.slice(0, 7);
const run = async (day: string, status: string) => {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return (await read<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by, status) values ('${COMPANY_AE}', ${m}, ${y}, '${finance.userId}', '${status}') returning id`))[0]!.id;
};
const setRun = (id: string, status: string) => db.seed(`update payroll_export_runs set status = '${status}' where id = '${id}'`);
const queue = async (who: Person, id: string) => ((await asCommit(who, `select leave_request_reviews_to_decide() as l`))[0]!.l as Row[]).filter((x) => x.request_id === id);
const waiting = async (id: string) => (await read<{ r: Row[] }>(`select leave_request_review_states('${id}') as r`))[0]!.r;
const ledgerRows = async (p: Person) => (await read<{ n: number }>(`select count(*)::int as n from leave_ledger where employee_id = '${p.employeeId}'`))[0]!.n;
/** A future whole month nobody else in this file uses, so each case has its own payroll period. */
let nextYear = 2032;
const freshYear = () => (nextYear += 1);

describe("Q12: the Finance review is required from the payroll coverage AT FINAL APPROVAL", () => {
  it("leave sent while the payroll is a draft, payroll then submitted: the manager alone can no longer finalise it; Finance finds it, agrees, and it completes exactly once", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-03-10`;
    const runId = await run(day, "draft");
    const id = await submit(p, "sick", day, day, 1, null);
    expect(await reviews(id)).toEqual([]); // nothing was needed when it was sent
    expect(await queue(finance, id)).toEqual([]);
    await setRun(runId, "submitted");

    // The early attempt: no approval, no deduction, the step still the manager's.
    const rowsBefore = await ledgerRows(p);
    const early = await approve(id);
    expect(early).toMatchObject({ ok: false, hint: "second_review_pending", message: expect.stringMatching(/also needs a Finance review/) });
    expect(await status(id)).toBe("submitted");
    expect(await ledgerRows(p)).toBe(rowsBefore);
    expect((await step(id)).approver_id).toBe(manager.userId);

    // The refusal left a usable route: Finance finds the review in the existing queue although no row was ever stored, and the employee
    // and manager see who acts next.
    expect(await reviews(id)).toEqual([]);
    expect(await queue(finance, id)).toMatchObject([{ kind: "closed_period", reviewer_role: "finance", basis: { months: [month(day)] }, can_agree: true }]);
    expect(await queue(hr, id)).toEqual([]);
    expect(await waiting(id)).toEqual([{ kind: "closed_period", label: "the leave falls in a month whose payroll has already been submitted", reviewer_role: "finance", status: "requested" }]);
    for (const who of [hr, manager, p]) expect(await review(who, id, "closed_period")).toMatchObject({ ok: false, code: "42501" });
    expect(await review(finance, id, "closed_period")).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "agreed", replayed: false }) }] });
    expect(await review(finance, id, "closed_period")).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] });
    expect(await reviews(id)).toEqual([{ kind: "closed_period", status: "agreed", reviewer_role: "finance" }]);
    expect(await status(id)).toBe("submitted"); // Finance alone approves nothing

    // Completion, once.
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
    const audit = (await read(`select count(*)::int as n from audit_log where table_name = 'leave_requests' and record_id = '${id}' and after_data ->> 'status' = 'approved' and before_data ->> 'status' <> 'approved'`))[0]!.n;
    expect(audit).toBe(1);
    expect(await queue(finance, id)).toEqual([]);
  });

  it("a request that was already waiting when the rule took effect (no review rows at all) is held and routed the same way", async () => {
    const p = await staff();
    await probation(p, await dubai(120));
    const y = freshYear();
    // FIXTURES written with no signed-in person, as rows that existed before the rule: one older than seven days, one in a closed month.
    const old = await dubai(-20);
    const ids = (await read<{ id: string }>(`
      insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, reason, status, submitted_at)
        values ('${p.employeeId}', 'sick', '${old}', '${old}', 1, 'Fictional: reported late', 'submitted', now()) returning id`)).map((r) => r.id);
    const id = ids[0]!;
    await db.seed(`insert into approvals (entity_type, entity_id, step_order, approver_id, decision) values ('leave_request', '${id}', 1, '${manager.userId}', 'pending')`);
    expect(await reviews(id)).toEqual([]);
    const early = await approve(id);
    expect(early).toMatchObject({ ok: false, hint: "second_review_pending" });
    expect(await status(id)).toBe("submitted");
    expect((await queue(hr, id)).map((x) => x.kind).sort()).toEqual(["older_than_seven_days", "probation"]);
    expect(await review(hr, id, "probation")).toMatchObject({ ok: true });
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
    expect(await review(hr, id, "older_than_seven_days")).toMatchObject({ ok: true });
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
    void y;
  });

  it("a timely request does not become a late correction by waiting for its manager: the seven-day test reads the day it was SENT", async () => {
    const p = await staff();
    const day = await dubai(-3);
    const id = await submit(p, "sick", day, day, 1, "Fictional: unwell");
    // FIXTURE: it has now been waiting twelve days.
    await db.seed(`update leave_requests set submitted_at = submitted_at - interval '12 days', created_at = created_at - interval '12 days', start_date = start_date - 12, end_date = end_date - 12 where id = '${id}'`);
    expect(await queue(hr, id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });

  it("two months: Finance agreed to the first; the second closes afterwards; the earlier agreement is kept and a fresh one is needed for the new month only", async () => {
    const p = await staff();
    const y = freshYear(); const start = `${y}-03-30`; const end = `${y}-04-02`;
    await run(start, "submitted");
    const aprRun = await run(end, "draft");
    const id = await submit(p, "sick", start, end, 4, null);
    expect(await queue(finance, id)).toMatchObject([{ kind: "closed_period", basis: { months: [`${y}-03`] } }]);
    expect(await review(finance, id, "closed_period")).toMatchObject({ ok: true });
    const first = await read(`select id, status, basis, decided_at, decided_by from leave_request_reviews where leave_request_id = '${id}'`);
    expect(first).toMatchObject([{ status: "agreed", basis: { months: [`${y}-03`] } }]);

    await setRun(aprRun, "submitted"); // April closes after the agreement
    const early = await approve(id);
    expect(early).toMatchObject({ ok: false, hint: "second_review_pending", message: expect.stringMatching(/also needs a Finance review/) });
    expect(await status(id)).toBe("submitted");
    // Only the newly closed month is asked for; the first decision is untouched.
    expect(await queue(finance, id)).toMatchObject([{ kind: "closed_period", basis: { months: [`${y}-04`] } }]);
    expect(await read(`select id, status, basis, decided_at, decided_by from leave_request_reviews where leave_request_id = '${id}'`)).toEqual(first);
    expect(await review(finance, id, "closed_period")).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: false }) }] });
    const both = await read(`select status, basis -> 'months' as months from leave_request_reviews where leave_request_id = '${id}' order by decided_at`);
    expect(both).toEqual([{ status: "agreed", months: [`${y}-03`] }, { status: "agreed", months: [`${y}-04`] }]);
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });

  it("completed leave is not reopened when its month closes later, and nothing is asked of Finance for it", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-05-12`;
    const runId = await run(day, "draft");
    const id = await submit(p, "sick", day, day, 1, null);
    expect(await approve(id)).toMatchObject({ ok: true });
    const before = await read(`select status, decided_at from leave_requests where id = '${id}'`);
    await setRun(runId, "submitted");
    expect(await read(`select status, decided_at from leave_requests where id = '${id}'`)).toEqual(before);
    expect(await queue(finance, id)).toEqual([]);
    expect(await reviews(id)).toEqual([]);
  });

  it("a month whose run was sent back (rejected) no longer needs Finance: current coverage decides, in both directions", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-06-12`;
    const runId = await run(day, "submitted");
    const id = await submit(p, "sick", day, day, 1, null);
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
    await setRun(runId, "rejected");
    expect(await queue(finance, id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
  });

  it("an ordinary urgent request is untouched: same day, no review, one approval", async () => {
    const p = await staff();
    const day = await dubai(0);
    const id = await submit(p, "sick", day, day, 1, null);
    expect(await waiting(id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });
});

describe("Q12: a payroll submission and a leave decision at the same moment are ordered, never interleaved", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it("payroll first: the leave decision waits for the submission and is then refused for the Finance review", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-07-08`;
    const runId = await run(day, "draft");
    const id = await submit(p, "sick", day, day, 1, null);
    const stepId = (await step(id)).id;
    const payroll = db.seed(`update payroll_export_runs set status = 'submitted' where id = '${runId}'; select pg_sleep(1.5);`); // one transaction, held open
    await sleep(400);
    const t0 = Date.now();
    const leave = await attempt(manager, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId]);
    await payroll;
    expect(Date.now() - t0).toBeGreaterThan(600); // it waited for the payroll transaction
    expect(leave).toMatchObject({ ok: false, hint: "second_review_pending" });
    expect(await status(id)).toBe("submitted");
    expect(await queue(finance, id)).toHaveLength(1);
  });

  it("leave first: the approval completes before the month closes, the submission waits for it, and the approved leave is not reopened", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-08-08`;
    const runId = await run(day, "draft");
    const id = await submit(p, "sick", day, day, 1, null);
    const stepId = (await step(id)).id;
    const leave = asCommit(manager, `select decide_leave_approval($1, 'approved'::approval_decision, null), pg_sleep(1.5)`, [stepId]);
    await sleep(400);
    const t0 = Date.now();
    await setRun(runId, "submitted");
    expect(Date.now() - t0).toBeGreaterThan(600); // the submission waited for the leave transaction
    await leave;
    expect(await status(id)).toBe("approved");
    expect((await read(`select status::text as s from payroll_export_runs where id = '${runId}'`))[0]!.s).toBe("submitted");
    expect(await queue(finance, id)).toEqual([]);
  });
});

describe("Q11 Poland: a half-day that was already waiting stays uncharged", () => {
  it("a Polish half-day request with no review row (it existed before the rule) cannot be approved, agreed or charged", async () => {
    const p = await staff(plManager, COMPANY_PL, "PL");
    await confirmedAnnual(p, 20);
    const id = (await read<{ id: string }>(`
      insert into leave_requests (employee_id, leave_type_code, start_date, end_date, half_day_end, total_days, status, submitted_at)
        values ('${p.employeeId}', 'annual', '2027-04-15', '2027-04-15', true, 0.5, 'submitted', now()) returning id`))[0]!.id;
    await db.seed(`insert into approvals (entity_type, entity_id, step_order, approver_id, decision) values ('leave_request', '${id}', 1, '${plManager.userId}', 'pending')`);
    expect(await reviews(id)).toEqual([]);
    expect(await approve(id, plManager)).toMatchObject({ ok: false, hint: "second_review_on_hold" });
    expect(await status(id)).toBe("submitted");
    expect(await annualTaken(p)).toBe(0);
    expect(await queue(plHr, id)).toMatchObject([{ kind: "pl_part_day", can_agree: false }]);
    expect(await review(plHr, id, "pl_part_day")).toMatchObject({ ok: false, hint: "second_review_on_hold" });
    expect(await review(plHr, id, "pl_part_day", "declined", "Fictional: please send whole days")).toMatchObject({ ok: true });
    expect(await approve(id, plManager)).toMatchObject({ ok: false, hint: "second_review_declined" });
    expect(await annualTaken(p)).toBe(0);
  });
});

// Leave QA, Q15: the person NAMED as an HR contact must still have access (the row 93 test for a named account), not only an active profile.
describe("Q15: an HR Admin whose access has ended, or is held, is not named as a contact", () => {
  const contacts = async (p: Person) => (await asCommit(p, `select leave_my_hr_contacts() as c`))[0]!.c as string[];
  const name = (p: Person, n: string) => db.seed(`update profiles set full_name = '${n}' where id = '${p.userId}'`);

  it("before the cutoff they are named; after it they are not, although the exit has NOT been processed and the profile is still active", async () => {
    const p = await staff();
    await name(hr, "Fictional Hana"); await name(hr2, "Fictional Omar");
    // hr2 is leaving: last day in a month, access cutoff two hours from now.
    const exit = (await asCommit<{ r: Row }>(hr, `select hr_schedule_exit('${hr2.employeeId}', (hr_business_date('AE', now()) + 30), now() + interval '2 hours', 'Resignation accepted') as r`))[0]!.r;
    expect(await contacts(p)).toEqual(["Fictional Hana", "Fictional Omar"]); // before the cutoff
    await db.seed(`update employment_exits set access_cutoff_at = now() - interval '1 minute' where id = '${exit.exit.id}'`); // the cutoff passes; nothing processes it
    expect((await read(`select is_active, account_status::text as s from profiles where id = '${hr2.userId}'`))[0]).toEqual({ is_active: true, s: expect.not.stringMatching(/deactivated/) });
    expect((await read(`select employment_status::text as s from employees where id = '${hr2.employeeId}'`))[0]).toEqual({ s: "active" }); // last day is still ahead
    expect(await contacts(p)).toEqual(["Fictional Hana"]);
    // names only, own company and country, never the caller
    expect(await contacts(hr)).toEqual([]);
    const pl = await staff(plManager, COMPANY_PL, "PL");
    expect(JSON.stringify(await contacts(pl))).not.toMatch(/Hana|Omar|@/);
    await db.seed(`update employment_exits set status = 'cancelled', cancelled_at = now(), cancelled_by = '${hr.userId}', cancel_reason = 'Fixture reset' where id = '${exit.exit.id}'`);
    expect(await contacts(p)).toEqual(["Fictional Hana", "Fictional Omar"]);
  });

  it("a rehired HR Admin waiting for the access review is not named; once the review is recorded they are", async () => {
    const p = await staff();
    await name(hr, "Fictional Hana"); await name(hr2, "Fictional Omar");
    // FIXTURE: hr2 came back; the access review of their old account is still required.
    const period = (await read<{ id: string }>(`
      insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status, linked_user_id, access_review_required)
        values ('${hr2.employeeId}', '${COMPANY_AE}', 1, '2024-01-01', '2026-06-30', (now() at time zone 'Asia/Dubai')::date - 5, 'Fictional: returning', '${hr.userId}', 0, 0, 'none', '${hr2.userId}', true) returning id`))[0]!.id;
    expect(await contacts(p)).toEqual(["Fictional Hana"]);
    await db.seed(`update employment_periods set access_reviewed_at = now(), access_reviewed_by = '${ceo.userId}', access_review_note = 'Fictional: roles kept' where id = '${period}'`);
    expect(await contacts(p)).toEqual(["Fictional Hana", "Fictional Omar"]);
    await db.seed(`delete from employment_periods where id = '${period}'`);
  });

  it("when no eligible HR Admin is left the answer is an empty list (the form then gives the no-contact wording), never a held person", async () => {
    const p = await staff();
    const exits = await read<{ id: string }>(`
      insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, scheduled_by)
        select e.id, e.company_id, current_date + 20, now() - interval '1 minute', 'Asia/Dubai', 'Fictional', '${ceo.userId}' from employees e where e.id in ('${hr.employeeId}', '${hr2.employeeId}') returning id`);
    expect(await contacts(p)).toEqual([]);
    await db.seed(`update employment_exits set status = 'cancelled', cancelled_at = now(), cancelled_by = '${ceo.userId}', cancel_reason = 'Fixture reset' where id in (${exits.map((x) => `'${x.id}'`).join(", ")})`);
  });
});
