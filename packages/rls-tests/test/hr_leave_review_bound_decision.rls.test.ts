import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// Payroll and late leave (Q12), row 94, against a real Postgres. Fictional data only.
// A FINANCE DECISION IS BOUND TO THE MONTHS AND FACTS THE REVIEWER WAS SHOWN. The defect this file was written against (reproduced at the
// reviewed tree d468fc9f before the change, 2 of 2 failing): the decision carried only the request, the kind and the answer, so a click
// that landed after another month's payroll was submitted also decided that month. The fixtures below are those of
// hr_leave_review_at_final_effect.rls.test.ts.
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


let finance2: Person;
const shown = async (who: Person, id: string, kind = "closed_period") => (await queue(who, id)).find((x) => x.kind === kind) as Row | undefined;
/** The decision as the screen sends it: the key shown, and a finding for every month it covers. A finding the test gives for a month wins;
 * every other unsent month is stated as "unchanged" (what a plain Agree says). */
const decide = async (by: Person, id: string, kind: string, decision: string, note: string | null, key: string | null | undefined, rec: Row | null = null) => {
  const plain = kind === "closed_period" && decision === "agreed" ? await unchangedFor(id, key) : null;
  const all = plain === null && rec === null ? null : { ...(plain ?? {}), ...(rec ?? {}) };
  return attempt(by, `select leave_decide_request_review($1, $2, $3, $4, $5, $6::jsonb) as r`, [id, kind, decision, note, key ?? null, all === null ? null : JSON.stringify(all)]);
};
const stored = (id: string) => read(`select kind, status, basis -> 'months' as months, decided_by from leave_request_reviews where leave_request_id = '${id}' order by decided_at nulls first, kind`);
const CHANGED = /^Payroll changed\. Review the updated months before deciding\./;
const adjustments = (id: string) => read(`select direction, amount::float8 as amount, currency, original_period_year as y, original_period_month as m, status, reason, authorisation from leave_payroll_adjustments where leave_request_id = '${id}' order by original_period_month`);

describe("Q12: Agree and Decline decide exactly what was shown", () => {
  beforeAll(async () => { finance2 = await newPerson(COMPANY_AE, "AE", ["finance"]); });

  for (const decision of ["agreed", "declined"] as const) {
    it(`March shown, April submitted before the click: "${decision}" writes nothing; after a refresh the two months are decided together`, async () => {
      const p = await staff();
      const y = freshYear(); const start = `${y}-03-30`; const end = `${y}-04-02`;
      await run(start, "submitted");
      const aprRun = await run(end, "draft");
      const id = await submit(p, "sick", start, end, 4, null);
      const march = (await shown(finance, id))!;
      expect(march.basis.months).toEqual([`${y}-03`]);
      expect(typeof march.basis.key).toBe("string");
      await setRun(aprRun, "submitted");

      const before = await stored(id);
      const late = await decide(finance, id, "closed_period", decision, decision === "declined" ? "Fictional: not this month" : null, march.basis.key);
      expect(late).toMatchObject({ ok: false, hint: "review_basis_changed", message: expect.stringMatching(CHANGED) });
      expect(await stored(id)).toEqual(before); // no decision of either kind was recorded
      expect(await status(id)).toBe("submitted");
      // still in the existing queue, now with both months and a new key
      const both = (await shown(finance, id))!;
      expect(both.basis.months).toEqual([`${y}-03`, `${y}-04`]);
      expect(both.basis.key).not.toBe(march.basis.key);
      expect(await decide(finance, id, "closed_period", decision, decision === "declined" ? "Fictional: not this month" : null, both.basis.key))
        .toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: decision, replayed: false, months: [`${y}-03`, `${y}-04`] }) }] });
      expect((await stored(id)).filter((r) => r.status === decision)).toMatchObject([{ months: [`${y}-03`, `${y}-04`], decided_by: finance.userId }]);
    });
  }

  it("agreed to March; April becomes relevant; a delayed repeat of the March click returns the March result and leaves April waiting", async () => {
    const p = await staff();
    const y = freshYear(); const start = `${y}-03-30`; const end = `${y}-04-02`;
    await run(start, "submitted");
    const aprRun = await run(end, "draft");
    const id = await submit(p, "sick", start, end, 4, null);
    const march = (await shown(finance, id))!;
    expect(await decide(finance, id, "closed_period", "agreed", null, march.basis.key)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: false }) }] });
    const first = await read(`select id, status, basis, decided_at, decided_by from leave_request_reviews where leave_request_id = '${id}'`);
    await setRun(aprRun, "submitted");

    const repeat = await decide(finance, id, "closed_period", "agreed", null, march.basis.key);
    expect(repeat).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true, months: [`${y}-03`] }) }] });
    expect(await read(`select id, status, basis, decided_at, decided_by from leave_request_reviews where leave_request_id = '${id}'`)).toEqual(first); // nothing new, nothing touched
    const april = (await shown(finance, id))!;
    expect(april.basis.months).toEqual([`${y}-04`]);
    expect(april.basis.agreed_months).toEqual([`${y}-03`]);
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
    // a Decline sent with the old March key after the agreement is not a retry and changes nothing
    expect(await decide(finance, id, "closed_period", "declined", "Fictional", march.basis.key)).toMatchObject({ ok: false, hint: "review_already_decided" });
    expect(await decide(finance, id, "closed_period", "agreed", null, april.basis.key)).toMatchObject({ ok: true });
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });

  it("the facts of an agreed month change (its run is returned and replaced; the person's figures change; it is sent): the old agreement no longer covers it and only that month is asked again", async () => {
    const p = await staff();
    const y = freshYear(); const start = `${y}-03-30`; const end = `${y}-04-02`;
    const marRun = await run(start, "submitted");
    await run(end, "submitted");
    const id = await submit(p, "sick", start, end, 4, null);
    const k1 = (await shown(finance, id))!.basis.key;
    expect(await decide(finance, id, "closed_period", "agreed", null, k1)).toMatchObject({ ok: true });
    expect(await shown(finance, id)).toBeUndefined();
    // March is returned to HR and a replacement run is submitted: a different run, so different figures may be in front of the approvers
    await setRun(marRun, "rejected");
    expect(await shown(finance, id)).toBeUndefined(); // a returned month asks nothing
    const replacement = (await read<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by, status, replaces_run_id) values ('${COMPANY_AE}', 3, ${y}, '${hr.userId}', 'draft', '${marRun}') returning id`))[0]!.id;
    await setRun(replacement, "submitted");
    const again = (await shown(finance, id))!;
    expect(again.basis.months).toEqual([`${y}-03`]);
    expect(again.basis.agreed_months).toEqual([`${y}-04`]);
    expect(await decide(finance, id, "closed_period", "agreed", null, k1)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] }); // the old click: its own old result, nothing more
    expect((await shown(finance, id))!.basis.months).toEqual([`${y}-03`]);
    expect(await decide(finance, id, "closed_period", "agreed", null, again.basis.key)).toMatchObject({ ok: true });
    // the same run going on to "approved" with the same figures asks nothing new; the person's figures on it changing does; so does its being sent
    await db.seed(`update payroll_export_runs set status = 'approved', authorized_by = '${ceo.userId}', authorized_at = now() where id = '${replacement}'`);
    expect(await shown(finance, id)).toBeUndefined();
    await db.seed(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, is_manual, label) values ('${replacement}', '${p.employeeId}', 'basic_salary', 4000, 'AED', false, null)`); // FIXTURE: an owner-side correction
    const changed = (await shown(finance, id))!;
    expect(changed.basis).toMatchObject({ months: [`${y}-03`], states: { [`${y}-03`]: "approved_unsent" } });
    expect(await decide(finance, id, "closed_period", "agreed", null, changed.basis.key)).toMatchObject({ ok: true });
    await db.seed(`update payroll_export_runs set sent_at = now() where id = '${replacement}'`);
    expect((await shown(finance, id))!.basis).toMatchObject({ months: [`${y}-03`], states: { [`${y}-03`]: "sent" } });
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
  });

  it("the request itself changes inside the same month after the reviewer opened it: the old key decides nothing", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-06-10`;
    await run(day, "submitted");
    const id = await submit(p, "sick", day, day, 1, null);
    const k1 = (await shown(finance, id))!.basis.key;
    await db.seed(`update leave_requests set end_date = '${y}-06-12', total_days = 3 where id = '${id}'`); // FIXTURE: the dates were corrected
    expect(await decide(finance, id, "closed_period", "agreed", null, k1)).toMatchObject({ ok: false, hint: "review_basis_changed", message: expect.stringMatching(CHANGED) });
    expect(await stored(id)).toMatchObject([{ kind: "closed_period", status: "requested" }]);
    expect(await decide(finance, id, "closed_period", "agreed", null, (await shown(finance, id))!.basis.key)).toMatchObject({ ok: true });
  });

  it("another Finance person decides first: the second click with the same screen is told so and records nothing; a missing or made-up key records nothing", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-07-10`;
    await run(day, "submitted");
    const id = await submit(p, "sick", day, day, 1, null);
    const k = (await shown(finance, id))!.basis.key;
    for (const bad of [null, "", "not-a-key", "0".repeat(32)]) {
      expect(await decide(finance, id, "closed_period", "agreed", null, bad)).toMatchObject({ ok: false, hint: "review_basis_changed" });
    }
    expect(await stored(id)).toMatchObject([{ kind: "closed_period", status: "requested", decided_by: null }]);
    expect(await shown(finance, id)).toBeDefined(); // refused attempts left it in the queue
    expect(await decide(finance2, id, "closed_period", "agreed", null, k)).toMatchObject({ ok: true });
    for (const d of ["agreed", "declined"]) {
      expect(await decide(finance, id, "closed_period", d, "Fictional", k)).toMatchObject({ ok: false, hint: "review_already_decided", message: expect.stringMatching(/already been decided \(agreed\)/) });
    }
    expect(await stored(id)).toMatchObject([{ status: "agreed", decided_by: finance2.userId }]);
    // the old four-argument call no longer exists, so an old build cannot decide anything
    expect(await attempt(finance, `select leave_decide_request_review($1, $2, $3, $4) as r`, [id, "closed_period", "agreed", null])).toMatchObject({ ok: false, code: "42883" });
    // malformed payroll details for a month that is not "sent" are refused too
    const q = await staff(); const day2 = `${y}-08-10`;
    await run(day2, "submitted");
    const id2 = await submit(q, "sick", day2, day2, 1, null);
    expect(await decide(finance, id2, "closed_period", "agreed", null, (await shown(finance, id2))!.basis.key, { [`${y}-08`]: { finding: "underpaid", amount: 10, currency: "AED", reason: "Fictional", payment_confirmed: true } }))
      .toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/has not been sent\. Say what this leave means for that run/) });
    expect(await adjustments(id2)).toEqual([]);
  });

  it("both orders with a payroll submission, in two real sessions: the decision that waits behind the submission is refused; the one that commits first stays a March-only agreement", async () => {
    const { Client } = await import("pg");
    const url = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
    const dbName = (await read<{ d: string }>("select current_database() as d"))[0]!.d;
    const open = async () => { const u = new URL(url); u.pathname = `/${dbName}`; const c = new Client({ connectionString: u.toString() }); await c.connect(); return c; };
    const p = await staff();
    const y = freshYear(); const start = `${y}-03-30`; const end = `${y}-04-02`;
    await run(start, "submitted");
    const aprRun = await run(end, "draft");
    const id = await submit(p, "sick", start, end, 4, null);
    const march = (await shown(finance, id))!.basis.key;

    // ORDER 1: the payroll submission holds the period; the decision arrives, waits, and is then judged on the facts after it.
    const a = await open(); const b = await open();
    try {
      await a.query("begin");
      await a.query(`update payroll_export_runs set status = 'submitted' where id = '${aprRun}'`); // takes the April period lock
      await b.query("begin"); await b.query("set local role authenticated");
      await b.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: finance.userId, role: "authenticated" })]);
      let settled = false;
      const pending = b.query(`select leave_decide_request_review($1, 'closed_period', 'agreed', null, $2, $3::jsonb) as r`, [id, march, JSON.stringify(await unchangedFor(id, march))]).then((r) => ({ ok: true as const, r }), (e) => ({ ok: false as const, e })).finally(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false); // it is waiting for the payroll transaction
      await a.query("commit");
      const res = await pending;
      expect(res.ok).toBe(false);
      expect((res as { e: { hint?: string } }).e.hint).toBe("review_basis_changed");
      await b.query("rollback");
    } finally { await a.end(); await b.end(); }
    expect(await stored(id)).toMatchObject([{ status: "requested" }]);

    // ORDER 2 (a fresh request and year): the decision commits first; the month submitted afterwards is not covered by it.
    const q = await staff();
    const y2 = freshYear(); const s2 = `${y2}-03-30`; const e2 = `${y2}-04-02`;
    await run(s2, "submitted");
    const apr2 = await run(e2, "draft");
    const id2 = await submit(q, "sick", s2, e2, 4, null);
    expect(await decide(finance, id2, "closed_period", "agreed", null, (await shown(finance, id2))!.basis.key)).toMatchObject({ ok: true });
    await setRun(apr2, "submitted");
    expect((await shown(finance, id2))!.basis.months).toEqual([`${y2}-04`]);
    expect(await approve(id2)).toMatchObject({ ok: false, hint: "second_review_pending" });
  });

  it("a request with no stored review row (waiting since before the rule): the queue shows it with a key and the bound decision writes the row", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-09-10`;
    await run(day, "submitted");
    const id = (await read<{ id: string }>(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, reason, status, submitted_at)
      values ('${p.employeeId}', 'sick', '${day}', '${day}', 1, 'Fictional', 'submitted', now()) returning id`))[0]!.id;
    await db.seed(`insert into approvals (entity_type, entity_id, step_order, approver_id, decision) values ('leave_request', '${id}', 1, '${manager.userId}', 'pending')`);
    expect(await stored(id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
    const k = (await shown(finance, id))!.basis.key;
    expect(await decide(finance, id, "closed_period", "agreed", null, null)).toMatchObject({ ok: false, hint: "review_basis_changed" });
    expect(await stored(id)).toEqual([]);
    expect(await decide(finance, id, "closed_period", "agreed", null, k)).toMatchObject({ ok: true });
    expect(await approve(id)).toMatchObject({ ok: true });
  });

  it("the HR kinds are bound the same way: a request changed after HR opened it is not agreed on the old screen", async () => {
    const p = await staff();
    await probation(p, await dubai(200));
    const day = await dubai(20);
    const id = await submit(p, "sick", day, day, 1, null);
    const k = (await shown(hr, id, "probation"))!.basis.key;
    await db.seed(`update leave_requests set end_date = end_date + 1, total_days = 2 where id = '${id}'`);
    expect(await decide(hr, id, "probation", "agreed", null, k)).toMatchObject({ ok: false, hint: "review_basis_changed", message: expect.stringMatching(/^This request changed after you opened it/) });
    expect(await decide(hr, id, "probation", "agreed", null, (await shown(hr, id, "probation"))!.basis.key)).toMatchObject({ ok: true });
    expect(await decide(hr, id, "probation", "agreed", null, (await read<{ k: string }>(`select basis ->> 'key' as k from leave_request_reviews where leave_request_id = '${id}'`))[0]!.k)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] });
  });
});

describe("Q12: what the payroll month asks of a leave request", () => {
  it("ordinary advance leave over two months whose payrolls are drafts or do not exist yet: no Finance step and one manager click", async () => {
    const p = await staff();
    const y = freshYear(); const start = `${y}-03-30`; const end = `${y}-04-02`;
    await run(start, "draft");
    const id = await submit(p, "sick", start, end, 4, null);
    expect(await stored(id)).toEqual([]);
    expect(await queue(finance, id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await status(id)).toBe("approved");
  });

  it("a rejected or cancelled run asks nothing; a manager's slow decision alone asks nothing", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-05-10`;
    await run(day, "rejected");
    const id = await submit(p, "sick", day, day, 1, null);
    await db.seed(`update leave_requests set submitted_at = submitted_at - interval '30 days', created_at = created_at - interval '30 days' where id = '${id}'`); // it waited a month for the manager
    expect(await queue(finance, id)).toEqual([]);
    expect(await queue(hr, id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: true });
  });

  it("demonstrably no pay effect: only an owner-validated rule removes the Finance step, for exactly its country, leave kind and dates; every other review stays", async () => {
    const p = await staff();
    await probation(p, `${nextYear + 2}-12-31`);
    const y = freshYear(); const day = `${y}-03-10`;
    await run(day, "submitted");
    expect((await read<{ n: number }>(`select count(*)::int as n from leave_pay_effect_rules`))[0]!.n).toBe(0); // ships empty: no rule is invented
    const id = await submit(p, "sick", day, day, 1, null);
    expect((await queue(finance, id)).map((x) => x.kind)).toEqual(["closed_period"]); // unknown impact: Finance is asked
    // FIXTURE (owner SQL): a validated rule for another kind, another country, or other dates changes nothing
    await db.seed(`insert into leave_pay_effect_rules (country_code, leave_type_code, effect, effective_from, effective_to, validated_by, validated_on, source_note) values
      ('AE', 'annual', 'none', '2020-01-01', null, 'Fictional validator', current_date, 'Fictional rule'),
      ('PL', 'sick', 'none', '2020-01-01', null, 'Fictional validator', current_date, 'Fictional rule'),
      ('AE', 'sick', 'none', '2020-01-01', '${y}-03-09', 'Fictional validator', current_date, 'Fictional rule')`);
    expect((await queue(finance, id)).map((x) => x.kind)).toEqual(["closed_period"]);
    await db.seed(`insert into leave_pay_effect_rules (country_code, leave_type_code, effect, effective_from, validated_by, validated_on, source_note) values ('AE', 'sick', 'none', '${y}-01-01', 'Fictional validator', current_date, 'Fictional rule')`);
    expect(await queue(finance, id)).toEqual([]);
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending", message: expect.stringMatching(/HR Admin/) }); // probation is still HR's
    expect(await review(hr, id, "probation")).toMatchObject({ ok: true });
    expect(await approve(id)).toMatchObject({ ok: true });
    // a withdrawn rule proves nothing again
    const q = await staff();
    const id2 = await submit(q, "sick", day, day, 1, null);
    expect(await queue(finance, id2)).toEqual([]);
    await db.seed(`update leave_pay_effect_rules set withdrawn_at = now()`);
    expect((await queue(finance, id2)).map((x) => x.kind)).toEqual(["closed_period"]);
    for (const who of [finance, hr, ceo, p]) {
      expect(await attempt(who, `insert into leave_pay_effect_rules (country_code, leave_type_code, effect, effective_from, validated_by, validated_on, source_note) values ('AE', 'sick', 'none', '2020-01-01', 'x', current_date, 'x')`)).toMatchObject({ ok: false, code: "42501" });
      // no row policy exists: a signed-in person reads no rule (refused outright where the table privilege is also withdrawn, as the migration sets it)
      const seen = await attempt(who, `select * from leave_pay_effect_rules`);
      expect(seen.ok ? seen.rows : []).toEqual([]);
    }
    expect((await read<{ n: number }>(`select count(*)::int as n from leave_pay_effect_rules`))[0]!.n).toBe(4);
  });

  it("a month already SENT: Finance must say what it found; payment is never assumed; a figure is carried only after payment is confirmed, once, even on a retry", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-03-10`;
    const runId = await run(day, "draft");
    await db.seed(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, is_manual, label) values ('${runId}', '${p.employeeId}', 'basic_salary', 9000, 'AED', false, null);
      update payroll_export_runs set status = 'approved', authorized_by = '${ceo.userId}', authorized_at = now(), sent_at = now() where id = '${runId}'`);
    const id = await submit(p, "sick", day, day, 1, null);
    const s = (await shown(finance, id))!;
    expect(s.basis).toMatchObject({ months: [`${y}-03`], states: { [`${y}-03`]: "sent" } });
    const m = `${y}-03`;
    // nothing said about the sent month: no decision
    expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key)).toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/already sent\. Say what you found/) });
    // a difference without confirmed payment is not carried (neither payment nor non-payment is assumed)
    expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key, { [m]: { finding: "underpaid", amount: 300, currency: "AED", reason: "Fictional difference" } }))
      .toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/only after you have confirmed/) });
    // bad figures
    for (const rec of [{ finding: "underpaid", payment_confirmed: true, amount: -5, currency: "AED", reason: "Fictional" }, { finding: "underpaid", payment_confirmed: true, amount: 300, currency: "USD", reason: "Fictional" },
                       { finding: "underpaid", payment_confirmed: true, amount: "abc", currency: "AED", reason: "Fictional" }, { finding: "recover", payment_confirmed: true, amount: 300, currency: "AED", reason: "Fictional" },
                       { finding: "to_reconcile" }, { finding: "paid" }]) {
      expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key, { [m]: rec })).toMatchObject({ ok: false, code: "22023" });
    }
    expect(await stored(id)).toMatchObject([{ status: "requested" }]);
    expect(await adjustments(id)).toEqual([]);
    // a decline needs no payroll finding and carries nothing
    // confirmed payment, an amount Finance states: one carried row
    const rec = { [m]: { finding: "underpaid", payment_confirmed: true, amount: 300, currency: "aed", reason: "Fictional: one day paid short" } };
    // (late leave payroll corrections) this person applied in time and is outside probation: HR never reviewed the leave. Finance's agreement
    // keeps the figure as a PROPOSAL and carries nothing; an HR Admin classifies the leave; Finance then verifies the figure, once.
    expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key, rec)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: false, carried: 0, needs_hr_classification: true }) }] });
    expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key, rec)).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ replayed: true }) }] });
    // the same key with another figure is NOT a repeat of the first decision
    expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key, { [m]: { ...rec[m]!, amount: 900 } }))
      .toMatchObject({ ok: false, hint: "review_already_decided", message: expect.stringMatching(/different payroll details.*first decision stands/) });
    expect(await adjustments(id)).toEqual([]);
    const fid = (await read<{ id: string }>(`select id from leave_pay_findings where leave_request_id = '${id}'`))[0]!.id;
    expect(await attempt(finance, `select leave_pay_finding_hr_confirm($1, 'confirmed', null)`, [fid])).toMatchObject({ ok: false, code: "42501" }); // Finance is not HR
    expect(await attempt(hr, `select leave_pay_finding_hr_confirm($1, 'confirmed', null) as r`, [fid])).toMatchObject({ ok: true });
    expect(await adjustments(id)).toEqual([]); // HR's confirmation alone carries nothing
    const verify = { finding: "underpaid", payment_confirmed: true, amount: 300, currency: "aed", reason: "Fictional: one day paid short" };
    expect(await attempt(finance, `select leave_pay_finding_resolve($1, $2::jsonb) as r`, [fid, JSON.stringify(verify)])).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true, replayed: false }) }] });
    expect(await attempt(finance, `select leave_pay_finding_resolve($1, $2::jsonb) as r`, [fid, JSON.stringify(verify)])).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: true, replayed: true }) }] });
    expect(await adjustments(id)).toEqual([{ direction: "pay_employee", amount: 300, currency: "AED", y, m: 3, status: "open", reason: "Fictional: one day paid short", authorisation: null }]);
    // the original run is untouched
    expect(await read(`select status::text as s, sent_at is not null as sent, (select count(*)::int from payroll_export_lines l where l.run_id = r.id) as n from payroll_export_runs r where r.id = '${runId}'`)).toEqual([{ s: "approved", sent: true, n: 1 }]);
    // the roles that read payroll read the carried row; the employee, the manager and another company do not; nobody writes it
    expect((await asCommit(hr, `select count(*)::int as n from leave_payroll_adjustments where leave_request_id = '${id}'`))[0]!.n).toBe(1);
    for (const who of [p, manager, plHr]) expect((await asCommit(who, `select count(*)::int as n from leave_payroll_adjustments where leave_request_id = '${id}'`))[0]!.n).toBe(0);
    for (const who of [finance, hr, ceo]) {
      const w = await attempt(who, `update leave_payroll_adjustments set amount = 1 where leave_request_id = '${id}' returning id`);
      expect(w.ok ? w.rows : []).toEqual([]); // refused, or no row is theirs to write
    }
    expect((await adjustments(id))[0]!.amount).toBe(300);
  });

  it("sent, payment not confirmed: 'to reconcile outside the app' is recorded with its reason, nothing is carried and nothing is resent", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-03-10`;
    const runId = await run(day, "draft");
    await db.seed(`update payroll_export_runs set status = 'approved', authorized_by = '${ceo.userId}', authorized_at = now(), sent_at = '${y}-04-01T08:00:00Z' where id = '${runId}'`);
    const id = await submit(p, "sick", day, day, 1, null);
    const s = (await shown(finance, id))!;
    expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key, { [`${y}-03`]: { finding: "to_reconcile", reason: "Fictional: bank confirmation not received" } })).toMatchObject({ ok: true });
    expect(await adjustments(id)).toEqual([]);
    // the finding is kept where Finance works (leave_pay_findings), open until reconciled; the review row the employee can read carries none of it
    expect(await read(`select finding, status, reason, period_month as m from leave_pay_findings where leave_request_id = '${id}'`)).toEqual([{ finding: "to_reconcile", status: "open", reason: "Fictional: bank confirmation not received", m: 3 }]);
    expect((await read(`select basis ? 'reconciliation' as has from leave_request_reviews where leave_request_id = '${id}'`))[0]!.has).toBe(false);
    expect((await read<{ t: string }>(`select sent_at::text as t from payroll_export_runs where id = '${runId}'`))[0]!.t).toMatch(new RegExp(`^${y}-04-01`)); // the sent date is the first one; nothing was sent again
    expect(await approve(id)).toMatchObject({ ok: true });
  });

  it("a recovery from pay needs who authorised it; Finance cannot decide or withdraw a figure for their own leave; a withdrawn figure is never carried", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-03-10`; const m = `${y}-03`;
    const runId = await run(day, "draft");
    await db.seed(`update payroll_export_runs set status = 'approved', authorized_by = '${ceo.userId}', authorized_at = now(), sent_at = now() where id = '${runId}'`);
    const id = await submit(p, "sick", day, day, 1, null);
    const s = (await shown(finance, id))!;
    const recover = { finding: "recover", payment_confirmed: true, amount: 120.456, currency: "AED", reason: "Fictional: paid for an unpaid day", authorisation: "Fictional: employee's written consent of 2 March" };
    expect(await decide(finance, id, "closed_period", "agreed", null, s.basis.key, { [m]: recover })).toMatchObject({ ok: true });
    expect(await adjustments(id)).toEqual([]); // no HR classification yet: nothing is carried
    const fid = (await read<{ id: string }>(`select id from leave_pay_findings where leave_request_id = '${id}'`))[0]!.id;
    expect(await attempt(hr, `select leave_pay_finding_hr_confirm($1, 'confirmed', null) as r`, [fid])).toMatchObject({ ok: true });
    expect(await attempt(finance, `select leave_pay_finding_resolve($1, $2::jsonb) as r`, [fid, JSON.stringify({ ...recover, authorisation: "" })])).toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/needs who authorised it/) });
    expect(await attempt(finance, `select leave_pay_finding_resolve($1, $2::jsonb) as r`, [fid, JSON.stringify(recover)])).toMatchObject({ ok: true });
    expect(await adjustments(id)).toMatchObject([{ direction: "recover", amount: 120.46, authorisation: "Fictional: employee's written consent of 2 March" }]);
    const adj = (await read<{ id: string }>(`select id from leave_payroll_adjustments where leave_request_id = '${id}'`))[0]!.id;
    for (const who of [hr, ceo, manager, p]) expect(await attempt(who, `select leave_payroll_adjustment_withdraw($1, 'Fictional reason')`, [adj])).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(finance, `select leave_payroll_adjustment_withdraw($1, '')`, [adj])).toMatchObject({ ok: false, code: "22023" });
    expect(await attempt(finance, `select leave_payroll_adjustment_withdraw($1, 'Fictional: recorded in error') as r`, [adj])).toMatchObject({ ok: true, rows: [{ r: "withdrawn" }] });
    expect(await attempt(finance, `select leave_payroll_adjustment_withdraw($1, 'Fictional: recorded in error') as r`, [adj])).toMatchObject({ ok: true, rows: [{ r: "already" }] });
    // Finance's own leave: the review is not theirs to decide
    const own = await submit(finance, "sick", day, day, 1, null);
    expect(await shown(finance, own)).toBeUndefined();
    const k = (await shown(finance2, own))!.basis.key;
    expect(await decide(finance, own, "closed_period", "agreed", null, k, { [m]: { finding: "no_difference" } })).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/your own leave request/) });
  });

  it("balance-bearing leave: nothing is deducted while Finance has not agreed, and exactly one deduction is posted at final approval despite a repeated approval", async () => {
    const p = await staff();
    await confirmedAnnual(p, 20);
    const y = freshYear(); const day = `${y}-03-10`;
    await run(day, "submitted");
    const id = await submit(p, "annual", day, `${y}-03-11`, 2, null);
    expect(await annualTaken(p)).toBe(0);
    expect(await approve(id)).toMatchObject({ ok: false, hint: "second_review_pending" });
    expect(await annualTaken(p)).toBe(0);
    const k = (await shown(finance, id))!.basis.key;
    expect(await decide(finance, id, "closed_period", "agreed", null, k)).toMatchObject({ ok: true });
    expect(await annualTaken(p)).toBe(0); // Finance's agreement alone deducts nothing
    const stepId = (await step(id)).id;
    expect(await approve(id)).toMatchObject({ ok: true });
    expect(await attempt(manager, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false }); // the repeat
    expect(await annualTaken(p)).toBe(-2);
    expect((await read<{ n: number }>(`select count(*)::int as n from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = 'annual' and amount_days < 0`))[0]!.n).toBe(1);
  });

  it("the payroll month is held only where the leave touches it: the count of waiting Finance reviews is per company and month", async () => {
    const p = await staff();
    const y = freshYear(); const day = `${y}-03-10`;
    await run(day, "submitted");
    const id = await submit(p, "sick", day, day, 1, null);
    const n = async (c: string, mm: number) => (await read<{ n: number }>(`select leave_payroll_open_finance_reviews('${c}', ${y}, ${mm}) as n`))[0]!.n;
    expect(await n(COMPANY_AE, 3)).toBe(1);
    expect(await n(COMPANY_AE, 4)).toBe(0);
    expect(await n(COMPANY_PL, 3)).toBe(0);
    expect(await decide(finance, id, "closed_period", "agreed", null, (await shown(finance, id))!.basis.key)).toMatchObject({ ok: true });
    expect(await n(COMPANY_AE, 3)).toBe(0);
    for (const who of [finance, hr, p]) expect(await attempt(who, `select leave_payroll_open_finance_reviews('${COMPANY_AE}', ${y}, 3)`)).toMatchObject({ ok: false, code: "42501" });
    for (const who of [finance, hr, p]) expect(await attempt(who, `select * from leave_request_payroll_coverage('${id}')`)).toMatchObject({ ok: false, code: "42501" });
  });
});
