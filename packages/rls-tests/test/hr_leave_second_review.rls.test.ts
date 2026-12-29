import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// HR Batch 1 remaining corrections, area 2 (owner answers Q11 and Q12), rows 94 and 95, against a real Postgres. Fictional data only.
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

describe("Q12: an ordinary request, an urgent one, and a correction up to seven days back need nobody but the reviewer", () => {
  it("a same-day (urgent) request and a future one get no second review; the manager alone approves", async () => {
    const p = await staff();
    for (const day of [await dubai(0), await dubai(20)]) {
      const id = await submit(p, "sick", day, day, 1, null);
      expect(await reviews(id)).toEqual([]);
      expect(await approve(id)).toMatchObject({ ok: true });
      expect(await status(id)).toBe("approved");
    }
  });

  it("DAY SEVEN: a reasoned request whose first day was seven calendar days ago gets no HR review; the manager alone approves it", async () => {
    const p = await staff();
    const day = await dubai(-7);
    const id = await submit(p, "sick", day, day, 1, "Fictional: unwell, reported by phone that morning");
    expect(await reviews(id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });

  it("DAY EIGHT: one day older, the request is still accepted and kept, but the MANAGER ALONE cannot approve it; HR's agreement alone approves nothing; both together do", async () => {
    const p = await staff();
    const day = await dubai(-8);
    const id = await submit(p, "sick", day, day, 1, "Fictional: unwell, could not report earlier");
    expect(await status(id)).toBe("submitted"); // not refused for being late
    expect(await reviews(id)).toEqual([{ kind: "older_than_seven_days", status: "requested", reviewer_role: "hr_admin" }]);
    expect((await read(`select basis from leave_request_reviews where leave_request_id = '${id}'`))[0]!.basis).toMatchObject({ days_back: 8 });

    const alone = await approve(id);
    expect(alone).toMatchObject({ ok: false, hint: "second_review_pending", message: expect.stringMatching(/also needs an HR Admin's agreement \(the leave started more than seven days before it was requested\).*kept and nothing was saved/) });
    expect(await status(id)).toBe("submitted");
    expect((await step(id)).approver_id).toBe(manager.userId); // the step is still the manager's, undecided

    // Who may agree: an HR Admin of the company. Not the manager, not Finance, not the employee, not another company's HR.
    for (const who of [manager, finance, p, plHr]) expect(await review(who, id, "older_than_seven_days")).toMatchObject({ ok: false, code: "42501", message: "This review could not be found, or it is not yours to decide." });
    expect(await review(hr, id, "older_than_seven_days")).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "agreed", replayed: false }) }] });
    expect(await review(hr, id, "older_than_seven_days")).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] }); // a retry
    expect(await review(hr2, id, "older_than_seven_days", "declined", "Fictional")).toMatchObject({ ok: false, message: expect.stringMatching(/already been decided/) });
    expect(await status(id)).toBe("submitted"); // HR alone approves nothing
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });

  it("an old request with no reason is still refused for the missing reason only (the earlier rule), and nothing is written", async () => {
    const p = await staff();
    const day = await dubai(-9);
    const before = (await read(`select count(*)::int as n from leave_request_reviews`))[0]!.n;
    await expect(submit(p, "sick", day, day, 1, null)).rejects.toMatchObject({ hint: "past_date_reason_needed" });
    expect((await read(`select count(*)::int as n from leave_request_reviews`))[0]!.n).toBe(before);
  });
});

describe("Q11: a request inside the probation period goes to the manager AND HR", () => {
  it("it is accepted (urgent included) and waits with the manager; the manager alone cannot approve; HR agrees; then the manager approves", async () => {
    const p = await staff();
    await probation(p, await dubai(90));
    const day = await dubai(0); // today: an urgent request is not held back by probation
    const id = await submit(p, "sick", day, day, 1, null);
    expect(await status(id)).toBe("submitted");
    expect((await step(id)).approver_id).toBe(manager.userId);
    expect(await reviews(id)).toEqual([{ kind: "probation", status: "requested", reviewer_role: "hr_admin" }]);
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending", message: expect.stringMatching(/the leave starts inside the probation period/) });
    expect(await review(hr, id, "probation")).toMatchObject({ ok: true });
    expect(await status(id)).toBe("submitted");
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });

  it("leave that starts after the probation period ends is an ordinary request", async () => {
    const p = await staff();
    await probation(p, await dubai(10));
    const day = await dubai(11);
    const id = await submit(p, "sick", day, day, 1, null);
    expect(await reviews(id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
  });

  it("HR declining is not an automatic denial: the request stays waiting and cannot be approved; the manager rejects it or the employee cancels; the manager does not read HR's note", async () => {
    const p = await staff();
    await probation(p, await dubai(90));
    const day = await dubai(15);
    const id = await submit(p, "sick", day, day, 1, null);
    expect(await review(hr, id, "probation", "declined")).toMatchObject({ ok: false, message: expect.stringMatching(/Give a reason for declining/) });
    expect(await review(hr, id, "probation", "declined", "Fictional private note for the employee")).toMatchObject({ ok: true });
    expect(await status(id)).toBe("submitted"); // nothing was denied automatically
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_declined", message: expect.stringMatching(/HR did not agree to this request/) });
    // The manager's view: kind and status through the waiting state, no note; the table itself shows the manager nothing.
    const state = (await asCommit(manager, `select leave_request_waiting_state($1) as s`, [id]))[0]!.s as Row;
    expect(state.reviews).toEqual([{ kind: "probation", label: "the leave starts inside the probation period", reviewer_role: "hr_admin", status: "declined" }]);
    expect(JSON.stringify(state)).not.toContain("Fictional private note");
    expect(await asCommit(manager, `select * from leave_request_reviews where leave_request_id = $1`, [id])).toEqual([]);
    expect((await asCommit(p, `select decision_note from leave_request_reviews where leave_request_id = $1`, [id]))[0]).toEqual({ decision_note: "Fictional private note for the employee" });
    // The manager can still reject it.
    expect(await attempt(manager, `select decide_leave_approval($1, 'rejected'::approval_decision, 'Fictional: please resend')`, [(await step(id)).id])).toMatchObject({ ok: true });
    expect(await status(id)).toBe("rejected");
  });

  it("an HR Admin cannot agree to a review of their own request; another HR Admin does", async () => {
    await probation(hr2, await dubai(90));
    const day = await dubai(12);
    const id = await submit(hr2, "sick", day, day, 1, null);
    expect(await review(hr2, id, "probation")).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/cannot decide a review of your own leave request/) });
    expect(await review(hr, id, "probation")).toMatchObject({ ok: true });
    await db.seed(`update employment_contracts set is_current = false where employee_id = '${hr2.employeeId}'`);
  });
});

describe("OVERLAPPING RULES: probation, older than seven days and a closed period on one request each need their own agreement", () => {
  it("three reviews are asked for; no single agreement and no two of them are enough; Finance decides only the closed period and HR only the others", async () => {
    const p = await staff();
    await probation(p, await dubai(90));
    const day = await dubai(-10);
    const [y, m] = day.split("-").map(Number) as [number, number];
    // The month's payroll has been submitted (a fixture written with no signed-in person).
    await db.seed(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by, status) values ('${COMPANY_AE}', ${m}, ${y}, '${finance.userId}', 'approved')`);
    const id = await submit(p, "sick", day, day, 1, "Fictional: hospital stay, reported on return");
    expect(await reviews(id)).toEqual([
      { kind: "closed_period", status: "requested", reviewer_role: "finance" },
      { kind: "older_than_seven_days", status: "requested", reviewer_role: "hr_admin" },
      { kind: "probation", status: "requested", reviewer_role: "hr_admin" },
    ]);
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
    // Each role decides only its own kind.
    expect(await review(hr, id, "closed_period")).toMatchObject({ ok: false, code: "42501" });
    expect(await review(finance, id, "probation")).toMatchObject({ ok: false, code: "42501" });
    expect(await review(hr, id, "probation")).toMatchObject({ ok: true });
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
    expect(await review(hr, id, "older_than_seven_days")).toMatchObject({ ok: true });
    const stillFinance = await approve(id);
    expect(stillFinance).toMatchObject({ ok: false, hint: "second_review_pending", message: expect.stringMatching(/also needs a Finance review \(the leave falls in a month whose payroll has already been submitted\)/) });
    expect(await status(id)).toBe("submitted");
    expect(await review(finance, id, "closed_period")).toMatchObject({ ok: true });
    expect(await status(id)).toBe("submitted"); // three agreements approve nothing
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
    // The lists each role works from: empty again, and they never showed the reason text.
    expect((await asCommit(hr, `select leave_request_reviews_to_decide() as l`))[0]!.l).toEqual([]);
  });

  it("the work lists: HR sees its kinds, Finance sees only closed periods, the employee's reason is not in either, and nobody sees their own request", async () => {
    const p = await staff();
    const day = await dubai(-12);
    const id = await submit(p, "sick", day, day, 1, "Fictional PRIVATE reason text");
    const hrList = (await asCommit(hr, `select leave_request_reviews_to_decide() as l`))[0]!.l as Row[];
    const finList = (await asCommit(finance, `select leave_request_reviews_to_decide() as l`))[0]!.l as Row[];
    expect(hrList.filter((x) => x.request_id === id).map((x) => x.kind).sort()).toEqual(["older_than_seven_days"]);
    expect(finList.filter((x) => x.request_id === id).map((x) => x.kind)).toEqual(["closed_period"]); // the month is closed (previous test), or this is empty in a new month
    expect(JSON.stringify([hrList, finList])).not.toContain("PRIVATE");
    expect(((await asCommit(manager, `select leave_request_reviews_to_decide() as l`))[0]!.l as Row[])).toEqual([]);
    expect(((await asCommit(p, `select leave_request_reviews_to_decide() as l`))[0]!.l as Row[])).toEqual([]);
  });

  it("a rejected or cancelled payroll run does not close its month; a draft does not either", async () => {
    const p = await staff();
    const kinds = async (status: string) => (await read<{ kind: string }>(`
      with r as (insert into payroll_export_runs (company_id, period_month, period_year, generated_by, status) values ('${COMPANY_AE}', 3, 2031, '${finance.userId}', '${status}') returning id),
           k as (select kind from leave_request_review_kinds('${p.employeeId}', '2031-03-10', '2031-03-11', false, '2031-03-01T08:00:00Z'))
      select kind from k`)).map((x) => x.kind);
    // (each statement sees the run only after it commits, so ask again after the insert)
    for (const s of ["draft", "rejected", "cancelled"]) {
      await db.seed(`delete from payroll_export_runs where company_id = '${COMPANY_AE}' and period_year = 2031`);
      await kinds(s);
      expect((await read(`select kind from leave_request_review_kinds('${p.employeeId}', '2031-03-10', '2031-03-11', false, '2031-03-01T08:00:00Z')`))).toEqual([]);
    }
    await db.seed(`delete from payroll_export_runs where company_id = '${COMPANY_AE}' and period_year = 2031`);
    await kinds("submitted");
    expect((await read(`select kind from leave_request_review_kinds('${p.employeeId}', '2031-03-10', '2031-04-02', false, '2031-03-01T08:00:00Z')`))).toEqual([{ kind: "closed_period" }]);
    await db.seed(`delete from payroll_export_runs where company_id = '${COMPANY_AE}' and period_year = 2031`);
  });
});

describe("Q11 Poland: a half-day is kept as a review case and is never charged (no validated scheduled hours exist)", () => {
  it("the request is accepted and kept; nobody can approve it or agree to it; no half-day is taken from the balance; HR declines with a reason or the employee cancels", async () => {
    const p = await staff(plManager, COMPANY_PL, "PL");
    await confirmedAnnual(p, 10); // the balance covers the half-day: only the hours rule holds it
    const before = await annualTaken(p);
    const id = await submit(p, "annual", "2027-04-12", "2027-04-12", 0.5, null, true);
    expect(await status(id)).toBe("submitted"); // not refused
    expect(await reviews(id)).toEqual([{ kind: "pl_part_day", status: "requested", reviewer_role: "hr_admin" }]);
    expect(await approve(id, plManager)).toMatchObject({ ok: false, hint: "second_review_on_hold", message: expect.stringMatching(/counted by scheduled hours.*cannot be approved or charged.*kept for HR/) });
    expect(await review(plHr, id, "pl_part_day")).toMatchObject({ ok: false, hint: "second_review_on_hold", message: expect.stringMatching(/cannot be agreed yet/) });
    expect(await status(id)).toBe("submitted");
    expect(await annualTaken(p)).toBe(before); // no automatic half-day charge
    expect(((await asCommit(plHr, `select leave_request_reviews_to_decide() as l`))[0]!.l as Row[]).find((x) => x.request_id === id)).toMatchObject({ kind: "pl_part_day", can_agree: false });
    // Even the database owner's table rule refuses an agreed Polish half-day review.
    await expect(db.seed(`update leave_request_reviews set status = 'agreed', decided_by = '${plHr.userId}', decided_at = now() where leave_request_id = '${id}'`)).rejects.toThrow(/check constraint/);
    expect(await review(plHr, id, "pl_part_day", "declined", "Fictional: please send whole days")).toMatchObject({ ok: true });
    expect(await status(id)).toBe("submitted"); // still no automatic denial
    expect(await annualTaken(p)).toBe(before);
  });

  it("a whole day in Poland is an ordinary request and is charged as before", async () => {
    const p = await staff(plManager, COMPANY_PL, "PL");
    await confirmedAnnual(p, 10);
    const id = await submit(p, "annual", "2027-04-13", "2027-04-13", 1, null);
    expect(await reviews(id)).toEqual([]);
    expect(await approve(id, plManager)).toMatchObject({ ok: true });
    expect(await annualTaken(p)).toBe(-1);
  });

  it("a half-day in the UAE is unchanged: no review, the manager approves", async () => {
    const p = await staff();
    const day = await dubai(25);
    const id = await submit(p, "sick", day, day, 0.5, null, true);
    expect(await reviews(id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
  });
});

describe("forward recovery: the owner's switch", () => {
  it("with the switch off no review is asked for and a waiting one no longer holds the approval; switched on again, the rule is back", async () => {
    const p = await staff();
    const held = await submit(p, "sick", await dubai(-9), await dubai(-9), 1, "Fictional: late report");
    expect(await approve(held)).toMatchObject({ ok: false, hint: "second_review_pending" });
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_request_second_review', false, 'switched off by the owner') on conflict (key) do update set enabled = false, updated_at = now()`);
    const fresh = await submit(p, "sick", await dubai(-10), await dubai(-10), 1, "Fictional: late report");
    expect(await reviews(fresh)).toEqual([]);
    expect(await approve(held)).toMatchObject({ ok: true });
    expect((await reviews(held))[0]).toMatchObject({ status: "requested" }); // the record stays
    await db.seed(`update hr_integrity_switches set enabled = true where key = 'leave_request_second_review'`);
    const again = await submit(p, "sick", await dubai(-11), await dubai(-11), 1, "Fictional: late report");
    expect(await approve(again)).toMatchObject({ ok: false, hint: "second_review_pending" });
  });
});

describe("Q15: a kind of leave the form does not list: the safe HR contact", () => {
  it("an employee reads the NAMES of the active HR Admins of their own company and country; nothing else, nobody else's, never themselves", async () => {
    const p = await staff();
    await db.seed(`update profiles set full_name = 'Fictional Hana' where id = '${hr.userId}'; update profiles set full_name = 'Fictional Omar' where id = '${hr2.userId}'; update profiles set full_name = 'Fictional Pola' where id = '${plHr.userId}';`);
    const names = (await asCommit(p, `select leave_my_hr_contacts() as c`))[0]!.c as string[];
    const expected = (await read<{ n: string }>(`select full_name as n from profiles where id in ('${hr.userId}', '${hr2.userId}') order by full_name`)).map((r) => r.n);
    expect(names).toEqual(expected);
    expect(JSON.stringify(names)).not.toMatch(/@/); // no e-mail address
    // an HR Admin does not get their own name back; a Polish employee gets the Polish HR Admin only
    expect(((await asCommit(hr, `select leave_my_hr_contacts() as c`))[0]!.c as string[]).length).toBe(expected.length - 1);
    const pl = await staff(plManager, COMPANY_PL, "PL");
    expect((await asCommit(pl, `select leave_my_hr_contacts() as c`))[0]!.c).toEqual((await read<{ n: string }>(`select full_name as n from profiles where id = '${plHr.userId}'`)).map((r) => r.n));
  });

  it("an HR Admin whose account is no longer active is not offered as a contact; a signed-out caller is refused", async () => {
    const p = await staff();
    await db.seed(`update profiles set is_active = false, account_status = 'deactivated' where id = '${hr2.userId}'`);
    const names = (await asCommit(p, `select leave_my_hr_contacts() as c`))[0]!.c as string[];
    expect(names).toEqual((await read<{ n: string }>(`select full_name as n from profiles where id = '${hr.userId}'`)).map((r) => r.n));
    await db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${hr2.userId}'`);
    await expect(db.seed(`select leave_my_hr_contacts()`)).rejects.toThrow(/Sign in to continue/);
  });

  it("the kind itself is still not sendable and is never recorded as Annual Leave (unchanged)", async () => {
    const p = await staff();
    const day = await dubai(30);
    const before = (await read(`select count(*)::int as n from leave_requests`))[0]!.n;
    await expect(submit(p, "bereavement", day, day, 1, null)).rejects.toBeTruthy();
    expect((await read(`select count(*)::int as n from leave_requests`))[0]!.n).toBe(before);
  });
});
