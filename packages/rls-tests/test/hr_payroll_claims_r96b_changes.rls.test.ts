import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE, payrollDecideSql } from "../src/payrollFixtures";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";

// HR Batch 1 round 2, row 96 part B (QA round 2, section 2, R0E Q24/Q25/Q27): a change of the records between generating the draft,
// the Finance review, submission and approval must not carry an out-of-date amount into an approved run or its reconciliation file.
// Before the correction the run in the first test was submitted, approved and exported at the amounts of the day it was generated
// (reproduced on the candidate; see the round 2 handoff note). Fictional company and people only. Periods are in the past so that a
// leaving date can be recorded through the real "end employment" function; the scheduled cases use a period in the future.
const A = randomUUID();
const B = randomUUID();
const U = {
  fin: randomUUID(), // Finance of A, no employee record: prepares the runs
  fin2: randomUUID(), // Finance of A (longest-standing holder): the first approver
  ceo: randomUUID(),
  hr: randomUUID(),
  hr2: randomUUID(), // a second HR Admin of A (the replacement race)
  finB: randomUUID(), // Finance of another company
  staff: randomUUID(), // ordinary employee of A
};
const E = {
  stay: randomUUID(), leaver: randomUUID(), riser: randomUUID(), held: randomUUID(), hand: randomUUID(), fixed: randomUUID(), late: randomUUID(),
  exit: randomUUID(), sched: randomUUID(), staff: randomUUID(),
};

const db = new RlsTestDatabase();
type Row = Record<string, any>;
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
const attempt = async (user: string, sql: string, params: unknown[] = []) => {
  try { const r = await as(user, sql, params); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[] }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
};
const newRun = async (month: number, year: number) => {
  const id = randomUUID();
  // (payroll roles, row 96 B10) the HR Admin starts, re-checks and submits a run; Finance (U.fin) answers its review cases; another Finance person (U.fin2) checks it
  await as(U.hr, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, A, month, year, U.hr]);
  return id;
};
/** The replacement action: the draft's id and whether THIS call created it (the web action generates lines only when it did). */
const REPLACE = `select (r->>'run_id')::uuid as id, (r->>'created')::boolean as created from payroll_replace_rejected_run($1) r`;
const recheck = (run: string, user = U.hr) => attempt(user, `select count(*)::int as n from generate_payroll_export_lines($1)`, [run]);
const submit = (run: string, user = U.hr) => attempt(user, `select submit_payroll_run($1) as r`, [run]);
const decide = async (user: string, approval: string, decision = "approved") => attempt(user, await payrollDecideSql(db, approval, decision, null)); // prepared, then decided, as the app does
const review = (run: string, employee: string, kind: string, amount: number | null, reason: string, user = U.fin) =>
  attempt(user, `select payroll_record_review_decision($1, $2, $3, $4, $5) as r`, [run, employee, kind, amount, reason]);
/** (payroll roles, row 96 B10) Open review cases are Finance's questions. They no longer stop HR handing the run to Finance; they stop the
 *  Finance forward (proved in payroll_roles_workflow and hr_payroll_claims_r96b). This file counts them where it used to try a submit. */
const openCases = async (run: string) => Number((await as(U.hr, `select payroll_run_state($1) -> 'open_review_cases' as n`, [run])).rows[0]!.n);
const changes = (run: string, user = U.fin) => attempt(user, `select employee_name, change_kind, material, recorded_outcome, recorded_reasons, current_outcome, current_reasons from payroll_run_changes_since_check($1)`, [run]);
const lines = (run: string) => admin<{ id: string; employee_id: string; component_code: string; amount: number; is_manual: boolean; label: string | null }>(
  `select id, employee_id, component_code, amount::float8 as amount, is_manual, label from payroll_export_lines where run_id = '${run}' order by employee_id, component_code, amount, id`);
const linesOf = async (run: string, employee: string) => (await lines(run)).filter((l) => l.employee_id === employee).map((l) => [l.component_code, l.amount, l.is_manual]);
const inclusion = async (run: string, employee: string) => (await admin(`select outcome, reason_codes, basis, decision, decision_amount::float8 as decision_amount, decided_by, decided_at::text as decided_at, decision_history, salary_amount::float8 as salary_amount, allowance_other::float8 as allowance_other from payroll_run_inclusions where run_id = '${run}' and employee_id = '${employee}'`))[0]!;
const steps = (run: string) => admin<{ id: string; step_order: number; approver_id: string; decision: string; decided_at: string | null }>(
  `select id, step_order, approver_id, decision::text as decision, decided_at::text as decided_at from approvals where entity_type = 'payroll_export_run' and entity_id = '${run}' order by step_order`);
const runRow = async (run: string) => (await admin(`select status::text as status, authorized_by, authorized_at, sent_at from payroll_export_runs where id = '${run}'`))[0]!;
/** Everything a refused action must leave alone: the run, its lines, its recorded cases, its approval steps and its export history. */
const everything = async (run: string) => JSON.stringify([
  await runRow(run), await lines(run), await admin(`select * from payroll_run_inclusions where run_id = '${run}' order by employee_id`),
  await steps(run), await admin(`select version, exported_by from payroll_run_exports where run_id = '${run}' order by version`)]);
/** A pay record that takes effect on a date: what an applied pay change leaves behind (the change functions belong to row 95). */
const payFrom = (employee: string, from: string, basic: number, other: number | null) => db.seed(`
  update compensation_details set is_current = false where employee_id = '${employee}';
  insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by)
  values ('${employee}', '${from}', ${basic}, '${other === null ? "{}" : `{"other": ${other}}`}', 'AED', true, '${U.hr}');`);

beforeAll(async () => {
  await db.setup();
  await agreedCaseForEveryExit(db); // row 108: these tests are about what follows an exit
  const emp = (id: string, no: string, last: string) => `('${id}', 'CH-${no}', '${A}', 'AE', 'Fictional', '${last}', '2024-01-01')`;
  await db.seed(`
    insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active';
    update profiles set full_name = 'Fictional Finance Preparer' where id = '${U.fin}';
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${A}', 'Fictional Cedar LLC', 'AE', 'AED'), ('${B}', 'Fictional Dogwood LLC', 'AE', 'AED');
    insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
      ${emp(E.stay, "01", "Stay")}, ${emp(E.leaver, "02", "Leaver")}, ${emp(E.riser, "03", "Riser")}, ${emp(E.held, "04", "Held")}, ${emp(E.hand, "05", "Handset")},
      ${emp(E.fixed, "06", "Corrected")}, ${emp(E.late, "07", "Lateleaver")}, ${emp(E.exit, "08", "Exitplanned")}, ${emp(E.sched, "09", "Risesoon")}, ${emp(E.staff, "10", "Staff")};
    update employees set employment_status = 'on_leave' where id = '${E.held}';
    update employees set user_id = '${U.staff}' where id = '${E.staff}';
    insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${A}'), ('${U.ceo}', 'ceo', '${A}'), ('${U.hr}', 'hr_admin', '${A}'), ('${U.hr2}', 'hr_admin', '${A}'), ('${U.finB}', 'finance', '${B}');
    insert into user_roles (user_id, role, company_id, granted_at) values ('${U.fin2}', 'finance', '${A}', now() - interval '30 days');
    insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by) values
      ('${E.stay}', '2024-01-01', 5000, '{}', 'AED', true, '${U.hr}'), ('${E.leaver}', '2024-01-01', 3500, '{}', 'AED', true, '${U.hr}'),
      ('${E.riser}', '2024-01-01', 4000, '{"other": 200}', 'AED', true, '${U.hr}'), ('${E.held}', '2024-01-01', 3200, '{}', 'AED', true, '${U.hr}'),
      ('${E.hand}', '2024-01-01', 5000, '{}', 'AED', true, '${U.hr}'), ('${E.fixed}', '2024-01-01', 3000, '{}', 'AED', true, '${U.hr}'),
      ('${E.late}', '2024-01-01', 2900, '{}', 'AED', true, '${U.hr}'), ('${E.exit}', '2024-01-01', 2700, '{}', 'AED', true, '${U.hr}'),
      ('${E.sched}', '2024-01-01', 2600, '{}', 'AED', true, '${U.hr}'), ('${E.staff}', '2024-01-01', 2500, '{}', 'AED', true, '${U.hr}');`);
  await db.seed(RECORD_PAID_BEFORE);
}, 180_000);
afterAll(async () => { await db.teardown(); });

describe("a change after the draft was generated: a leaver, and a rise with a new allowance dated in the period", () => {
  let run = "";
  let heldDecidedAt = "";

  it("submission is refused until the run is re-checked; nothing moves; the changed people are listed for this company's payroll roles only", async () => {
    run = await newRun(2, 2026);
    expect(await recheck(run)).toMatchObject({ ok: true });
    expect(await linesOf(run, E.leaver)).toEqual([["basic_salary", 3500, false]]);
    expect(await linesOf(run, E.riser)).toEqual([["basic_salary", 4000, false], ["other_allowance", 200, false]]);
    // Finance review of the one case the draft has: the person On leave. This decision must survive what follows.
    expect(await review(run, E.held, "no_salary_line", null, "Fictional: unpaid for this period")).toMatchObject({ ok: true, rows: [{ r: "recorded" }] });
    heldDecidedAt = (await inclusion(run, E.held)).decided_at;
    expect(await changes(run)).toMatchObject({ ok: true, rowCount: 0 });

    // AFTER the draft and the review: HR ends one person's employment on 12 February (the real function), and a rise with a new
    // allowance takes effect on 15 February for another.
    expect(await attempt(U.hr, `select terminate_employee($1, '2026-02-12'::date)`, [E.leaver])).toMatchObject({ ok: true });
    expect((await admin(`select employment_status::text as s, termination_date::text as d from employees where id = '${E.leaver}'`))[0]).toEqual({ s: "terminated", d: "2026-02-12" });
    await payFrom(E.riser, "2026-02-15", 4600, 350);

    const before = await everything(run);
    const refused = await submit(run);
    expect(refused).toMatchObject({ ok: false, code: "23514" });
    expect(refused.ok ? "" : refused.message).toMatch(/^This payroll run cannot be submitted yet: the records for 2 people changed after its lines were last checked.*Re-check for new lines.*Nothing was changed\.$/);
    // A repeat, two at once and a direct write of the status are refused the same way.
    expect(await submit(run)).toMatchObject({ ok: false, code: "23514" });
    expect((await Promise.all([submit(run), submit(run)])).map((r) => r.ok)).toEqual([false, false]);
    expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = $1`, [run])).toMatchObject({ ok: false, code: "23514" });
    expect(await everything(run)).toBe(before);
    expect(await runRow(run)).toMatchObject({ status: "draft", authorized_by: null });
    expect(await steps(run)).toHaveLength(0);

    // What changed, for the roles that read the run. Both changes touch this period's amounts.
    const listed = await changes(run);
    expect(listed.ok && listed.rows).toMatchObject([
      { employee_name: "Fictional Leaver", change_kind: "facts_changed", material: true, recorded_outcome: "included", current_outcome: "needs_review", current_reasons: ["left_during_period"] },
      { employee_name: "Fictional Riser", change_kind: "facts_changed", material: true, recorded_reasons: ["in_force_whole_period"], current_reasons: ["pay_changed_during_period"] },
    ]);
    for (const user of [U.fin2, U.ceo, U.hr]) expect(await changes(run, user)).toMatchObject({ ok: true, rowCount: 2 });
    for (const user of [U.finB, U.staff]) expect(await changes(run, user)).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/Not allowed/) });
    await expect(db.asUser(null, (q) => q(`select * from payroll_run_changes_since_check($1)`, [run]))).rejects.toThrow(/permission denied/);
    // The internal list and the facts behind it are not callable by a signed-in person.
    for (const fn of ["payroll_run_changed_cases", "payroll_run_inclusion_facts"]) await expect(db.asUser(U.fin, (q) => q(`select * from ${fn}($1)`, [run]))).rejects.toThrow(/permission denied/);
    expect(await everything(run)).toBe(before);
  });

  it("the re-check turns both into review cases with no automatic amount, keeps the decision of the unchanged case, and nothing is prorated", async () => {
    expect(await recheck(run)).toMatchObject({ ok: true });
    expect(await inclusion(run, E.leaver)).toMatchObject({ outcome: "needs_review", reason_codes: ["left_during_period"], decision: null, basis: { termination_date: "2026-02-12", pay: { basic_salary: 3500 } } });
    expect(await inclusion(run, E.riser)).toMatchObject({ outcome: "needs_review", reason_codes: ["pay_changed_during_period"], salary_amount: 4600, allowance_other: 350,
      basis: { pay: { basic_salary: 4600, other_allowance: 350, effective_from: "2026-02-15" }, pay_at_period_start: { basic_salary: 4000, other_allowance: 200, effective_from: "2024-01-01" } } });
    // The amounts of the day of generation are gone, and no part-month figure was invented in their place.
    expect(await linesOf(run, E.leaver)).toEqual([]);
    expect(await linesOf(run, E.riser)).toEqual([]);
    // The unchanged case keeps its decision: same person, same time, no history entry.
    expect(await inclusion(run, E.held)).toMatchObject({ outcome: "needs_review", decision: "no_salary_line", decided_by: U.fin, decided_at: heldDecidedAt, decision_history: [] });
    expect(await linesOf(run, E.stay)).toEqual([["basic_salary", 5000, false]]);
    expect(await changes(run)).toMatchObject({ ok: true, rowCount: 0 });

    // Re-checked, but two cases are open: still not submitted.
    const before = await everything(run);
    expect(await openCases(run)).toBe(2);
    expect(await everything(run)).toBe(before);
  });

  it("once each changed case is decided the run is submitted, approved by two other people, and each download is exactly one new version at the decided amounts", async () => {
    expect(await review(run, E.leaver, "pay_amount", 1500, "Fictional: 1 to 12 February, agreed with HR")).toMatchObject({ ok: true, rows: [{ r: "recorded" }] });
    expect(await review(run, E.riser, "pay_amount", 4300, "Fictional: old pay to the 14th, new pay from the 15th, worked by Finance")).toMatchObject({ ok: true, rows: [{ r: "recorded" }] });
    expect(await submit(run)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
    expect(await submit(run)).toMatchObject({ ok: true, rows: [{ r: "already_submitted" }] }); // a repeat changes nothing
    expect(await steps(run)).toMatchObject([{ step_order: 1, approver_id: U.fin2, decision: "pending" }]);
    expect(await decide(U.hr, (await steps(run))[0]!.id)).toMatchObject({ ok: false }); // the HR Admin who prepared and submitted it never decides
    expect(await decide(U.fin2, (await steps(run))[0]!.id)).toMatchObject({ ok: true });
    expect(await decide(U.ceo, (await steps(run))[1]!.id)).toMatchObject({ ok: true });
    expect(await runRow(run)).toMatchObject({ status: "approved", authorized_by: U.ceo });

    const first = await attempt(U.fin, `select payroll_reconciliation_export($1) as f`, [run]);
    expect(first).toMatchObject({ ok: true });
    const f = first.ok ? (first.rows[0]!.f as Row) : { rows: [] };
    expect(f.version).toBe(1);
    expect(await admin(`select version, exported_by, run_state from payroll_run_exports where run_id = '${run}'`)).toEqual([{ version: 1, exported_by: U.fin, run_state: "approved" }]);
    const of = (name: string) => (f.rows as Row[]).filter((r) => r.employee_name === name).map((r) => [r.line_type, r.amount, r.entered_by_hand, r.outcome, r.reason_codes.join(","), r.review_decision]);
    expect(of("Fictional Leaver")).toEqual([["basic_salary", 1500, true, "needs_review", "left_during_period", "pay_amount"]]);
    expect(of("Fictional Riser")).toEqual([["basic_salary", 4300, true, "needs_review", "pay_changed_during_period", "pay_amount"]]);
    expect(of("Fictional Held")).toEqual([[null, null, null, "no_salary_line_after_review", "on_leave", "no_salary_line"]]);
    expect(of("Fictional Stay")).toEqual([["basic_salary", 5000, false, "included", "in_force_whole_period", null]]);
    // Not one line of the file carries an amount of the day of generation for the two people who changed.
    expect((f.rows as Row[]).filter((r) => ["Fictional Leaver", "Fictional Riser"].includes(r.employee_name) && [3500, 4000, 200].includes(Number(r.amount)))).toEqual([]);

    // One download, one version: a second download is version 2, two at once are 3 and 4, and no number is ever used twice.
    const second = await attempt(U.fin2, `select payroll_reconciliation_export($1) as f`, [run]);
    expect(second.ok && (second.rows[0]!.f as Row).version).toBe(2);
    await Promise.all([attempt(U.fin, `select payroll_reconciliation_export($1)`, [run]), attempt(U.fin2, `select payroll_reconciliation_export($1)`, [run])]);
    // Row 97: a CEO of one company only no longer takes the file, and the refusal records nothing.
    expect(await attempt(U.ceo, `select payroll_reconciliation_export($1)`, [run])).toMatchObject({ ok: false, code: "42501" });
    expect((await admin<{ version: number }>(`select version from payroll_run_exports where run_id = '${run}' order by version`)).map((r) => r.version)).toEqual([1, 2, 3, 4]);
    // A refused download records no version.
    expect(await attempt(U.finB, `select payroll_reconciliation_export($1)`, [run])).toMatchObject({ ok: false, code: "42501" });
    expect((await admin(`select 1 from payroll_run_exports where run_id = '${run}'`)).length).toBe(4);
  });

  it("an approved run is not re-checked by anyone, a caller with no signed-in person included", async () => {
    const before = await everything(run);
    expect(await recheck(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/no longer a draft/) });
    await expect(db.seed(`select payroll_refresh_run_inclusions('${run}')`)).rejects.toThrow(/no longer a draft/);
    expect(await everything(run)).toBe(before);
  });
});

describe("a decision that no longer answers the case, and amounts entered by hand", () => {
  let run = "";

  it("a decided case whose pay record is corrected afterwards is decided again; the earlier decision is kept as history; another decided case is untouched", async () => {
    run = await newRun(3, 2026);
    await recheck(run);
    // March 2026: Leaver left before the period (excluded); Riser is on one pay record again (included); Held is On leave.
    expect(await inclusion(run, E.leaver)).toMatchObject({ outcome: "excluded", reason_codes: ["left_before_period"] });
    expect(await linesOf(run, E.riser)).toEqual([["basic_salary", 4600, false], ["other_allowance", 350, false]]);
    await db.seed(`update employees set employment_status = 'suspended' where id = '${E.late}'`);
    await recheck(run);
    expect(await review(run, E.held, "pay_amount", 1000, "Fictional: part pay agreed")).toMatchObject({ ok: true });
    expect(await review(run, E.late, "no_salary_line", null, "Fictional: suspended without pay")).toMatchObject({ ok: true });
    const lateBefore = await inclusion(run, E.late);

    // HR corrects Held's pay record in place (3200 was a typing mistake for 3400).
    await db.seed(`update compensation_details set base_salary = 3400 where employee_id = '${E.held}' and is_current`);
    const before = await everything(run);
    expect(await submit(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/records for 1 person changed/) });
    expect(await everything(run)).toBe(before);

    await recheck(run);
    const held = await inclusion(run, E.held);
    expect(held).toMatchObject({ outcome: "needs_review", reason_codes: ["on_leave"], decision: null, decided_by: null, salary_amount: 3400 });
    expect(held.decision_history).toMatchObject([{ decision: "pay_amount", amount: 1000, decided_by: U.fin, withdrawn_because: "the case changed on a re-check" }]);
    expect(await linesOf(run, E.held)).toEqual([]); // the amount decided on the old record is not left on the run
    expect(await inclusion(run, E.late)).toMatchObject({ decision: "no_salary_line", decided_at: lateBefore.decided_at, decision_history: [] });
    expect(await openCases(run)).toBe(1);
    expect(await review(run, E.held, "pay_amount", 1100, "Fictional: part pay agreed on the corrected record")).toMatchObject({ ok: true });
  });

  it("a corrected pay record replaces the automatic line on the re-check; a line Finance entered by hand is kept and becomes a case to decide", async () => {
    // Finance sets Handset's February... March salary line by hand (5100 instead of the automatic 5000).
    const auto = (await lines(run)).find((l) => l.employee_id === E.hand)!;
    await as(U.fin, `update payroll_export_lines set amount = 5100, is_manual = true where id = $1`, [auto.id]);
    await recheck(run);
    expect(await inclusion(run, E.hand)).toMatchObject({ outcome: "included" }); // nothing changed yet: a hand-entered line alone is not a case
    expect(await linesOf(run, E.hand)).toEqual([["basic_salary", 5100, true]]);

    // HR corrects two pay records in place.
    await db.seed(`update compensation_details set base_salary = 5500 where employee_id = '${E.hand}' and is_current;
                   update compensation_details set base_salary = 3300 where employee_id = '${E.fixed}' and is_current;`);
    expect(await submit(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/records for 2 people changed/) });
    const listed = await changes(run);
    expect(listed.ok && listed.rows.map((r) => [r.employee_name, r.current_outcome, r.current_reasons.join(",")])).toEqual([
      ["Fictional Corrected", "included", "in_force_whole_period"], ["Fictional Handset", "needs_review", "hand_entered_pay_before_pay_change"]]);

    await recheck(run);
    expect(await linesOf(run, E.fixed)).toEqual([["basic_salary", 3300, false]]); // automatic: follows the record
    expect(await inclusion(run, E.hand)).toMatchObject({ outcome: "needs_review", reason_codes: ["hand_entered_pay_before_pay_change"], salary_amount: 5500,
      basis: { pay: { basic_salary: 5500 }, pay_when_entered_by_hand: { basic_salary: 5000 } } });
    expect(await linesOf(run, E.hand)).toEqual([["basic_salary", 5100, true]]); // kept, not trusted
    expect(await openCases(run)).toBe(1);

    // Finance removes the old hand-entered line and records the amount for the corrected record. The case and its decision then stay put on every re-check.
    await as(U.fin, `delete from payroll_export_lines where id = $1`, [auto.id]);
    expect(await review(run, E.hand, "pay_amount", 5600, "Fictional: corrected record plus the agreed 100")).toMatchObject({ ok: true });
    const decided = await inclusion(run, E.hand);
    await recheck(run);
    await recheck(run);
    expect(await inclusion(run, E.hand)).toMatchObject({ reason_codes: ["hand_entered_pay_before_pay_change"], decision: "pay_amount", decided_at: decided.decided_at, decision_history: [] });
    expect(await linesOf(run, E.hand)).toEqual([["basic_salary", 5600, true]]);
    expect(await changes(run)).toMatchObject({ ok: true, rowCount: 0 });
  });

  it("a re-check called on its own (not through the generator) leaves no out-of-date automatic amount either; a re-check and a submit at the same moment never submit an out-of-date amount", async () => {
    await db.seed(`update compensation_details set base_salary = 3350 where employee_id = '${E.fixed}' and is_current`);
    expect(await attempt(U.fin, `select payroll_refresh_run_inclusions($1) as ok`, [run])).toMatchObject({ ok: true, rows: [{ ok: true }] });
    expect(await linesOf(run, E.fixed)).toEqual([]); // the 3300 line is gone; the generator writes 3350 on the next re-check
    expect(await linesOf(run, E.stay)).toEqual([["basic_salary", 5000, false]]); // an automatic line that still agrees is left alone
    await recheck(run);
    expect(await linesOf(run, E.fixed)).toEqual([["basic_salary", 3350, false]]);

    // A new change, then "Re-check" and "Submit" pressed together. Whichever runs first, the out-of-date automatic line is never submitted:
    // a submit that runs first is refused (the records changed since the check) and the run stays a draft; a submit that runs after the
    // re-check hands Finance a run on which the changed person is an OPEN CASE with no automatic amount ((row 96 B10) open cases go to
    // Finance with the run and stop the Finance forward; before that block they stopped the submission).
    await db.seed(`update employees set employment_status = 'terminated', termination_date = '2026-03-20' where id = '${E.fixed}'`);
    const [, s] = await Promise.all([recheck(run), submit(run)]);
    if (s.ok) {
      expect(await runRow(run)).toMatchObject({ status: "submitted" });
      expect(await steps(run)).toMatchObject([{ step_order: 1, approver_id: U.fin2, decision: "pending" }]);
      expect(await decide(U.fin2, (await steps(run))[0]!.id)).toMatchObject({ ok: false, code: "23514" }); // the open case stops the forward
    } else {
      expect(s).toMatchObject({ ok: false, code: "23514" });
      expect(await runRow(run)).toMatchObject({ status: "draft" });
      expect(await steps(run)).toHaveLength(0);
      await recheck(run);
    }
    expect(await inclusion(run, E.fixed)).toMatchObject({ outcome: "needs_review", reason_codes: ["left_during_period"], decision: null });
    expect(await linesOf(run, E.fixed)).toEqual([]);
    expect(await openCases(run)).toBeGreaterThanOrEqual(1);
  });
});

describe("a change after submission: the approval, not only the submission, is held", () => {
  let run = "";
  let replacement = "";
  const CLAIM = randomUUID();

  it("a change that touches the period refuses each approval and leaves the step pending; a change of today's status alone does not; rejecting stays possible", async () => {
    run = await newRun(4, 2026);
    await recheck(run);
    for (const e of [E.held, E.late]) expect(await review(run, e, "no_salary_line", null, "Fictional: handled outside this run")).toMatchObject({ ok: true });
    expect(await submit(run)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
    const step1 = (await steps(run))[0]!.id;

    // After submission a person's April leaving date is recorded (material). The first approver cannot approve.
    await db.seed(`update employees set employment_status = 'terminated', termination_date = '2026-04-10' where id = '${E.stay}'`);
    const before = await everything(run);
    const refused = await decide(U.fin2, step1);
    expect(refused).toMatchObject({ ok: false, code: "23514" });
    expect(refused.ok ? "" : refused.message).toMatch(/^This payroll run cannot be approved as it stands: the records for 1 person changed after it was checked and submitted.*Reject it.*Nothing was changed\.$/);
    expect(await decide(U.fin2, step1)).toMatchObject({ ok: false, code: "23514" }); // a repeat
    expect(await everything(run)).toBe(before);
    expect(await steps(run)).toMatchObject([{ step_order: 1, decision: "pending", decided_at: null }]);
    expect(await runRow(run)).toMatchObject({ status: "submitted", authorized_by: null });
    // The people who read the run see why, and the run cannot be re-checked while it is with an approver.
    expect((await changes(run, U.fin2)).ok && (await changes(run, U.fin2)).rows).toMatchObject([{ employee_name: "Fictional Stay", material: true, current_reasons: ["left_during_period"] }]);
    expect(await recheck(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/no longer a draft/) });

    // The record is put right again (the leaving date was entered for the wrong person): the same step can now be approved.
    await db.seed(`update employees set employment_status = 'active', termination_date = null where id = '${E.stay}'`);
    // A change of today's status alone (Staff goes On leave in a later month) does not touch April's amounts and does not stop the approval.
    await db.seed(`update employees set employment_status = 'on_leave' where id = '${E.staff}'`);
    expect((await changes(run, U.fin2)).ok && (await changes(run, U.fin2)).rows).toMatchObject([{ employee_name: "Fictional Staff", material: false, current_reasons: ["on_leave"] }]);
    expect(await decide(U.fin2, step1)).toMatchObject({ ok: true });
    expect(await runRow(run)).toMatchObject({ status: "pending_approval" });

    // Before the executive decides, a rise dated inside April is recorded for Riser (material): the final authorisation is refused.
    await payFrom(E.riser, "2026-04-20", 5200, 350);
    const step2 = (await steps(run))[1]!.id;
    const mid = await everything(run);
    expect(await decide(U.ceo, step2)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/cannot be approved as it stands/) });
    expect(await everything(run)).toBe(mid);
    expect(await runRow(run)).toMatchObject({ status: "pending_approval", authorized_by: null, authorized_at: null });
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [run])).toMatchObject({ ok: false, code: "23514" }); // no file for a run that is not approved
    expect(await admin(`select 1 from payroll_run_exports where run_id = '${run}'`)).toHaveLength(0);

    // The executive rejects it (unchanged behaviour: the run is rejected and its lines are released). The decision history is complete.
    expect(await decide(U.ceo, step2, "rejected")).toMatchObject({ ok: true });
    expect(await runRow(run)).toMatchObject({ status: "rejected", authorized_by: null });
    expect((await steps(run)).map((s) => [s.step_order, s.approver_id, s.decision])).toEqual([[1, U.fin2, "approved"], [2, U.ceo, "rejected"]]);
    expect(await lines(run)).toHaveLength(0);
  });

  // CHANGED (payroll correction, Q25 / PEOPLE-08/10). The test that stood here read: "KNOWN LIMIT (unchanged, not from this batch): a
  // rejected run still occupies its company and period, so Finance cannot open a second run for it" and expected an ordinary insert to
  // fail with 23505. That was the defect QA named: the screen sends the approver to reject, and the month was then blocked. The ordinary
  // insert is still refused (same code); the way forward is one linked replacement draft.
  it("a rejected run no longer blocks its month: the HR Admin prepares ONE linked replacement; nobody else can; the rejected run is untouched", async () => {
    const rejectedBefore = await everything(run);
    const runsOfApril = () => admin<{ id: string; status: string; replaces_run_id: string | null }>(
      `select id, status::text as status, replaces_run_id from payroll_export_runs where company_id = '${A}' and period_month = 4 and period_year = 2026 order by generated_at, id`);
    expect(await runsOfApril()).toHaveLength(1);

    // Ordinary run creation is still refused, and says where to go. Nothing was created.
    const plain = await attempt(U.hr, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ($1, 4, 2026, $2)`, [A, U.hr]);
    expect(plain).toMatchObject({ ok: false, code: "23505", message: expect.stringMatching(/was rejected\. Open the rejected run and use "Prepare a replacement run".*Nothing was changed\./) });
    // A signed-in person cannot write the link or the check record themselves.
    expect(await attempt(U.hr, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by, replaces_run_id) values ($1, 4, 2026, $2, $3)`, [A, U.hr, run])).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(U.hr, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by, lines_checked_at) values ($1, 11, 2026, $2, now())`, [A, U.hr])).toMatchObject({ ok: false, code: "42501" });
    // (payroll roles, row 96 B10) the replacement is the HR Admin's to prepare. Cross-company Finance, this company's Finance people, the
    // executive and ordinary staff: one answer, nothing learned, nothing created.
    for (const who of [U.finB, U.fin, U.fin2, U.ceo, U.staff]) {
      expect(await attempt(who, REPLACE, [run])).toMatchObject({ ok: false, code: "P0002", message: "Payroll run not found, or it is not yours to replace." });
    }
    expect(await attempt(U.hr, REPLACE, [randomUUID()])).toMatchObject({ ok: false, code: "P0002" });
    expect(await runsOfApril()).toHaveLength(1);

    // Two requests at once and a retry: one draft, the same answer three times.
    const [a, b] = await Promise.all([attempt(U.hr, REPLACE, [run]), attempt(U.hr, REPLACE, [run])]);
    const again = await attempt(U.hr, REPLACE, [run]);
    expect([a.ok, b.ok, again.ok]).toEqual([true, true, true]);
    replacement = (a as { rows: Row[] }).rows[0]!.id;
    expect((b as { rows: Row[] }).rows[0]!.id).toBe(replacement);
    expect((again as { rows: Row[] }).rows[0]!.id).toBe(replacement);
    // Remaining corrections (payroll retry): exactly ONE of the two competing requests is told it created the draft, so at most one of them
    // generates. The loser and the retry are told it already existed.
    expect([(a as { rows: Row[] }).rows[0]!.created, (b as { rows: Row[] }).rows[0]!.created].sort()).toEqual([false, true]);
    expect((again as { rows: Row[] }).rows[0]!.created).toBe(false);
    expect(await runsOfApril()).toEqual([{ id: run, status: "rejected", replaces_run_id: null }, { id: replacement, status: "draft", replaces_run_id: run }]);

    // The replacement starts from nothing: no line, no recorded case, no check, no approval step, no authorisation.
    expect((await admin(`select generated_by, lines_checked_at, authorized_by, authorized_at, sent_at from payroll_export_runs where id = '${replacement}'`))[0]).toEqual({ generated_by: U.hr, lines_checked_at: null, authorized_by: null, authorized_at: null, sent_at: null });
    expect(await lines(replacement)).toHaveLength(0);
    expect(await steps(replacement)).toHaveLength(0);
    expect(await admin(`select 1 from payroll_run_inclusions where run_id = '${replacement}'`)).toHaveLength(0);
    // The rejected run, its two decisions and its (empty) export history are exactly as they were.
    expect(await everything(run)).toBe(rejectedBefore);
    expect((await steps(run)).map((s) => [s.step_order, s.approver_id, s.decision])).toEqual([[1, U.fin2, "approved"], [2, U.ceo, "rejected"]]);
    // Only a rejected run can be replaced: the new draft itself cannot.
    expect(await attempt(U.hr, REPLACE, [replacement])).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/Only a rejected payroll run can be replaced \(this one is draft\)/) });
  });

  it("the replacement is rebuilt from the records as they are now, needs fresh Finance and executive decisions, and a claim is never on two runs", async () => {
    // An approved fictional claim waits for payroll.
    await db.seed(`
      insert into reimbursement_claims (id, employee_id, claim_date, currency, status) values ('${CLAIM}', '${E.stay}', '2026-04-05', 'AED', 'draft');
      insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${CLAIM}', 1, '2026-04-05', 'travel', 120);
      update reimbursement_claims set status = 'approved', submitted_at = now(), decided_at = now() where id = '${CLAIM}';`);
    const claimLines = () => admin<{ run_id: string }>(`select run_id from payroll_export_lines where source_reference_type = 'reimbursement_claim' and source_reference_id = '${CLAIM}'`);
    const decideOpenCases = async (r: string) => {
      for (const c of await admin<{ employee_id: string }>(`select employee_id from payroll_run_inclusions where run_id = '${r}' and outcome = 'needs_review' and decided_at is null`)) {
        expect(await review(r, c.employee_id, "no_salary_line", null, "Fictional: handled outside this run")).toMatchObject({ ok: true });
      }
    };

    // Unchecked, it cannot be submitted (see the next describe for the rule itself). Generated now, it carries the CURRENT records:
    // the rise of 20 April that stopped the first run is a Finance case here, and nothing is copied from the rejected run.
    expect(await submit(replacement)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/have not been checked successfully/) });
    expect(await recheck(replacement)).toMatchObject({ ok: true });
    expect((await inclusion(replacement, E.riser)).outcome).toBe("needs_review");
    expect((await inclusion(replacement, E.riser)).decision).toBeNull();
    expect(await claimLines()).toEqual([{ run_id: replacement }]);

    // Remaining corrections (payroll retry): the draft now has lines, recorded cases and a check. A retry from a stale tab, and two at once,
    // open it and write NOTHING: the same lines (same ids), the same cases and decisions, the same check stamp, no new audit entry anywhere.
    const auditCount = async () => (await admin<{ n: number }>(`select count(*)::int as n from audit_log`))[0]!.n;
    const checkedAt = async () => (await admin<{ t: string }>(`select lines_checked_at::text as t from payroll_export_runs where id = '${replacement}'`))[0]!.t;
    const draftBefore = await everything(replacement); const auditBefore = await auditCount(); const checkedBefore = await checkedAt();
    expect(checkedBefore).not.toBeNull();
    const stale = [await attempt(U.hr, REPLACE, [run]), ...(await Promise.all([attempt(U.hr, REPLACE, [run]), attempt(U.hr2, REPLACE, [run])]))];
    expect(stale.map((x) => (x as { rows: Row[] }).rows?.[0])).toEqual([{ id: replacement, created: false }, { id: replacement, created: false }, { id: replacement, created: false }]);
    expect(await everything(replacement)).toBe(draftBefore);
    expect(await auditCount()).toBe(auditBefore);
    expect(await checkedAt()).toBe(checkedBefore);
    // A deliberate Re-check is still Finance's to press, and it is the thing that records a new check.
    expect(await recheck(replacement)).toMatchObject({ ok: true });
    expect(await checkedAt()).not.toBe(checkedBefore);
    await decideOpenCases(replacement);
    expect(await submit(replacement)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });

    // Fresh decisions: its own two steps, the old run's steps untouched. The executive rejects this one too (the chain case).
    const s1 = (await steps(replacement))[0]!;
    expect(s1).toMatchObject({ step_order: 1, approver_id: U.fin2, decision: "pending" });
    expect(await decide(U.fin2, s1.id)).toMatchObject({ ok: true });
    expect(await decide(U.ceo, (await steps(replacement))[1]!.id, "rejected")).toMatchObject({ ok: true });
    expect(await runRow(replacement)).toMatchObject({ status: "rejected", authorized_by: null });
    expect(await claimLines()).toEqual([]); // released with the rejected run's lines
    expect((await steps(run)).map((s) => s.decision)).toEqual(["approved", "rejected"]);

    // The first rejected run already has its replacement (the same answer, even though that one is now rejected too); the chain moves on from the latest.
    expect(await attempt(U.hr, REPLACE, [run])).toMatchObject({ ok: true, rows: [{ id: replacement, created: false }] });
    const [c, d] = await Promise.all([attempt(U.hr, REPLACE, [replacement]), attempt(U.hr2, REPLACE, [replacement])]);
    expect([c.ok, d.ok]).toEqual([true, true]);
    const second = (c as { rows: Row[] }).rows[0]!.id as string;
    expect((d as { rows: Row[] }).rows[0]!.id).toBe(second);
    expect(await admin(`select count(*)::int as n from payroll_export_runs where company_id = '${A}' and period_month = 4 and period_year = 2026`)).toEqual([{ n: 3 }]);
    expect(await admin(`select count(*)::int as n from payroll_export_runs where company_id = '${A}' and period_month = 4 and period_year = 2026 and status <> 'rejected'`)).toEqual([{ n: 1 }]);

    // Exactly one of the two was told it created the draft, and the draft belongs to that person. Which of them wins the race is not
    // fixed, so the rest follows the winner (TEST CORRECTION, remaining corrections: this used to assume the first-named person won, and
    // failed when the other did, because a run is submitted by the person who prepared it: "You do not own this payroll_export_run").
    expect([(c as { rows: Row[] }).rows[0]!.created, (d as { rows: Row[] }).rows[0]!.created].sort()).toEqual([false, true]);
    const owner = (c as { rows: Row[] }).rows[0]!.created ? U.hr : U.hr2;
    expect((await admin(`select generated_by from payroll_export_runs where id = '${second}'`))[0]).toEqual({ generated_by: owner });

    // Successful replacement: generated and submitted by the HR Admin who prepared it, checked by a Finance person, approved by the executive, exported once.
    expect(await recheck(second, owner)).toMatchObject({ ok: true });
    expect(await claimLines()).toEqual([{ run_id: second }]);
    await decideOpenCases(second);
    for (const finance of [U.fin, U.fin2]) expect(await submit(second, finance)).toMatchObject({ ok: false, code: "42501" }); // (row 96 B10) submitting is the HR Admin's
    expect(await submit(second, owner)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
    expect(await submit(second, owner)).toMatchObject({ ok: true, rows: [{ r: "already_submitted" }] }); // a retry
    expect(await decide(U.fin2, (await steps(second))[0]!.id)).toMatchObject({ ok: true });
    expect(await decide(U.ceo, (await steps(second))[1]!.id)).toMatchObject({ ok: true });
    expect(await runRow(second)).toMatchObject({ status: "approved", authorized_by: U.ceo });
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [second])).toMatchObject({ ok: true });
    expect(await admin(`select run_id, version from payroll_run_exports where run_id in ('${run}', '${replacement}', '${second}')`)).toEqual([{ run_id: second, version: 1 }]);
    for (const r of [run, replacement]) expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [r])).toMatchObject({ ok: false, code: "23514" });

    // One payable run for the month, one line for the claim, and the approved run is locked: no replacement, no second run, no re-check.
    expect(await claimLines()).toEqual([{ run_id: second }]);
    expect(await admin(`select count(*)::int as n from payroll_export_lines l join payroll_export_runs r on r.id = l.run_id where r.id in ('${run}', '${replacement}')`)).toEqual([{ n: 0 }]);
    const locked = await everything(second);
    expect(await attempt(U.hr, REPLACE, [second])).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/this one is approved/) });
    expect(await attempt(U.hr, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ($1, 4, 2026, $2)`, [A, U.hr])).toMatchObject({ ok: false, code: "23505", message: expect.stringMatching(/already exists for this company and period \(status: approved\)/) });
    expect(await recheck(second)).toMatchObject({ ok: false, code: "23514" });
    expect(await attempt(U.fin, `update payroll_export_runs set replaces_run_id = null where id = $1`, [second])).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(U.fin, `update payroll_export_runs set period_month = 5 where id = $1`, [second])).toMatchObject({ ok: false, code: "42501" });
    expect(await everything(second)).toBe(locked);
    // History: every decision of all three runs is still on record.
    expect(await admin(`select count(*)::int as n from approvals where entity_type = 'payroll_export_run' and entity_id in ('${run}', '${replacement}', '${second}')`)).toEqual([{ n: 6 }]);
  });
});

describe("recorded but not yet in force: a scheduled exit and a scheduled pay change in the period", () => {
  it("are Finance review cases with no automatic amount; recording one after the draft asks for a re-check; cancelling it returns the automatic line", async () => {
    const run = await newRun(5, 2031);
    await recheck(run);
    expect(await linesOf(run, E.exit)).toEqual([["basic_salary", 2700, false]]);
    expect(await linesOf(run, E.sched)).toEqual([["basic_salary", 2600, false]]);

    // HR records an exit with a last day of 12 May 2031 (the real function: employment and access continue until then), and a rise
    // dated 20 May 2031 is scheduled (not in force: applied_at is empty).
    const scheduled = await attempt(U.hr, `select hr_schedule_exit($1, '2031-05-12'::date, null, 'Fictional: resignation') as r`, [E.exit]);
    expect(scheduled).toMatchObject({ ok: true });
    expect((await admin(`select employment_status::text as s from employees where id = '${E.exit}'`))[0]).toEqual({ s: "active" });
    await db.seed(`insert into employee_career_events (employee_id, event_type, effective_date, new_base_salary, currency, created_by, applied_at)
                   values ('${E.sched}', 'salary_change', '2031-05-20', 2900, 'AED', '${U.hr}', null)`);

    expect(await submit(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/records for 2 people changed/) });
    expect(await runRow(run)).toMatchObject({ status: "draft" });
    await recheck(run);
    expect(await inclusion(run, E.exit)).toMatchObject({ outcome: "needs_review", reason_codes: ["exit_scheduled_during_period"], basis: { scheduled_last_day: "2031-05-12", pay: { basic_salary: 2700 } } });
    expect(await inclusion(run, E.sched)).toMatchObject({ outcome: "needs_review", reason_codes: ["pay_change_scheduled_not_applied"], basis: { scheduled_pay_change_from: "2031-05-20", pay: { basic_salary: 2600 } } });
    expect(await linesOf(run, E.exit)).toEqual([]);
    expect(await linesOf(run, E.sched)).toEqual([]);

    // A run for the month BEFORE the last day is not affected by either: both are still employed and paid on one record for all of April 2031.
    const april = await newRun(4, 2031);
    await recheck(april);
    expect(await inclusion(april, E.exit)).toMatchObject({ outcome: "included" });
    expect(await inclusion(april, E.sched)).toMatchObject({ outcome: "included" });
    // A run for the month AFTER it: the exit is overdue for that period and the rise is still not in force.
    const june = await newRun(6, 2031);
    await recheck(june);
    expect(await inclusion(june, E.exit)).toMatchObject({ outcome: "needs_review", reason_codes: ["exit_scheduled_before_period"] });
    expect(await inclusion(june, E.sched)).toMatchObject({ outcome: "needs_review", reason_codes: ["pay_change_scheduled_not_applied"] });

    // HR cancels the exit and the scheduled rise: after a re-check the automatic lines are back.
    const exitId = (await admin<{ id: string }>(`select id from employment_exits where employee_id = '${E.exit}' and status = 'scheduled'`))[0]!.id;
    expect(await attempt(U.hr, `select hr_cancel_exit($1, 'Fictional: resignation withdrawn')`, [exitId])).toMatchObject({ ok: true });
    await db.seed(`update employee_career_events set dismissed_at = now(), dismissed_by = '${U.hr}' where employee_id = '${E.sched}' and applied_at is null`);
    expect(await submit(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/records for 2 people changed/) });
    await recheck(run);
    expect(await linesOf(run, E.exit)).toEqual([["basic_salary", 2700, false]]);
    expect(await linesOf(run, E.sched)).toEqual([["basic_salary", 2600, false]]);
  });
});

// CHANGED (payroll correction, Q25). The test that stood here read: "a run with no recorded reasons (prepared before this migration, or
// never generated) is not judged by a check it never had" and expected such a draft to be SUBMITTED. That was the second defect QA named:
// a missing or failed generation counted as a completed check. The draft is now held until a check completes; nothing else about it changes.
describe("a draft that was never successfully checked is not submitted", () => {
  it("never generated: refused by the submit call, by a direct write and by the stranded-run routing; a re-check is the way out", async () => {
    const run = await newRun(7, 2026);
    expect(await changes(run)).toMatchObject({ ok: true, rowCount: 0 });
    expect(await admin(`select 1 from payroll_run_inclusions where run_id = '${run}'`)).toHaveLength(0);
    const before = await everything(run);
    const refused = await submit(run);
    expect(refused).toMatchObject({ ok: false, code: "23514" });
    expect(refused.ok ? "" : refused.message).toMatch(/^This payroll run cannot be submitted yet: its lines have not been checked successfully.*Use "Re-check for new lines" while it is a draft.*Nothing was changed\.$/);
    expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = $1`, [run])).toMatchObject({ ok: false, code: "23514" });
    // A signed-in person cannot record a check by hand.
    expect(await attempt(U.fin, `update payroll_export_runs set lines_checked_at = now(), lines_checked_by = $2 where id = $1`, [run, U.fin])).toMatchObject({ ok: false, code: "42501" });
    expect(await everything(run)).toBe(before);
    expect(await steps(run)).toHaveLength(0);

    // A legacy run found "submitted" with no approval step (the lost-reply case of 20270125000200) and never checked: routing it makes no
    // status move, so the question is asked when the first step is opened. Refused; no step. Returned to draft, it can be re-checked.
    await db.seed(`update payroll_export_runs set status = 'submitted' where id = '${run}'`);
    expect(await submit(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/have not been checked successfully/) });
    expect(await attempt(U.hr, `select create_initial_approval('payroll_export_run', $1)`, [run])).toMatchObject({ ok: false, code: "23514" });
    expect(await steps(run)).toHaveLength(0);
    expect(await attempt(U.fin, `update payroll_export_runs set status = 'draft' where id = $1`, [run])).toMatchObject({ ok: true, rowCount: 1 });

    // A generation that stopped after the check and before the lines (the check alone, called directly): the check is on record, the
    // salary lines it calls for are not, so it still does not count.
    expect(await attempt(U.fin, `select payroll_refresh_run_inclusions($1) as ok`, [run])).toMatchObject({ ok: true, rows: [{ ok: true }] });
    expect((await admin(`select lines_checked_at is not null as checked, lines_checked_by from payroll_export_runs where id = '${run}'`))[0]).toEqual({ checked: true, lines_checked_by: U.fin });
    for (const c of await admin<{ employee_id: string }>(`select employee_id from payroll_run_inclusions where run_id = '${run}' and outcome = 'needs_review'`)) {
      expect(await review(run, c.employee_id, "no_salary_line", null, "Fictional: handled outside this run")).toMatchObject({ ok: true });
    }
    const half = await submit(run);
    expect(half).toMatchObject({ ok: false, code: "23514" });
    expect(half.ok ? "" : half.message).toMatch(/^This payroll run cannot be submitted yet: generating its lines did not finish, so \d+ (person has|people have) no salary or allowance line that the last check calls for\. Use "Re-check for new lines", then submit\. Nothing was changed\.$/);
    expect(await runRow(run)).toMatchObject({ status: "draft" });

    // The recovery: "Re-check for new lines" (the generator) completes, and the same draft is submitted. Decisions already recorded are kept.
    expect(await recheck(run)).toMatchObject({ ok: true });
    expect(await submit(run)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
    expect(await steps(run)).toMatchObject([{ step_order: 1, decision: "pending" }]);
  });

  it("a generation that fails leaves no check on record", async () => {
    const run = await newRun(9, 2026);
    // Forced failure inside the same transaction as the generation (what a database error half way through does): everything rolls back.
    await expect(db.asUserCommit(U.fin, async (q) => { await q(`select count(*) from generate_payroll_export_lines($1)`, [run]); await q(`select 1/0`); })).rejects.toThrow(/division by zero/);
    expect((await admin(`select lines_checked_at from payroll_export_runs where id = '${run}'`))[0]).toEqual({ lines_checked_at: null });
    expect(await lines(run)).toHaveLength(0);
    expect(await submit(run)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/have not been checked successfully/) });
  });
});
