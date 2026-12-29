import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE, ALSO_HR_ADMIN, decidePayrollStep } from "../src/payrollFixtures";

// HR Batch 1, row 96 part B: 20270126000800_hr_settlement_payroll_claims.sql (payroll inclusion, review cases, own line, reconciliation
// export, claims position). Fictional companies and people only. The tests run in order and share one database: a February 2030 run for
// company A is generated, reviewed, submitted, approved, exported and marked sent.
const A = randomUUID();
const B = randomUUID();
const U = {
  finBoth: randomUUID(), // Finance for A and B, NO employee record
  finA2: randomUUID(), // Finance for A only, on A's payroll (the longest-standing holder: the first approver)
  finA3: randomUUID(), // Finance for A only, on A's payroll and On leave (a review case of their own)
  finB: randomUUID(), // Finance for B only
  ceoA: randomUUID(),
  hrA: randomUUID(),
  emp: randomUUID(), // ordinary employee of A (the claimant)
  other: randomUUID(), // another ordinary employee of A
};
const E = {
  full: randomUUID(), change: randomUUID(), join: randomUUID(), left: randomUUID(), gone: randomUUID(), leave: randomUUID(), susp: randomUUID(),
  nopay: randomUUID(), future: randomUUID(), usd: randomUUID(), removed: randomUUID(), noacct: randomUUID(),
  finA2: randomUUID(), finA3: randomUUID(), ceo: randomUUID(), other: randomUUID(), b1: randomUUID(),
};
const CLAIM = randomUUID();
const PRIVATE = { email: "private-marker@example.test", phone: "+000-555-PRIVATE", dob: "1990-04-05" };

const db = new RlsTestDatabase();
type Row = Record<string, unknown>;
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
const attempt = async (user: string, sql: string, params: unknown[] = []) => {
  try { const r = await as(user, sql, params); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[] }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
};
const newRun = async (user: string, company: string, month: number, year = 2030) => {
  const id = randomUUID();
  await as(user, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, company, month, year, user]);
  return id;
};
const generate = (user: string, run: string) => attempt(user, `select count(*)::int as n from generate_payroll_export_lines($1)`, [run]);
const lines = (run: string) => admin<{ id: string; employee_id: string; component_code: string; amount: number; currency: string; is_manual: boolean; label: string | null; created_by: string }>(
  `select id, employee_id, component_code, amount::float8 as amount, currency, is_manual, label, created_by from payroll_export_lines where run_id = '${run}' order by employee_id, component_code, id`);
const inclusion = async (run: string, employee: string) => (await admin<{ outcome: string; reason_codes: string[]; notes: string[]; basis: Record<string, unknown>; decision: string | null; decision_line_id: string | null; decided_by: string | null; decision_history: unknown[] }>(
  `select outcome, reason_codes, notes, basis, decision, decision_line_id, decided_by, decision_history from payroll_run_inclusions where run_id = '${run}' and employee_id = '${employee}'`))[0];
const runState = async (run: string) => (await admin<{ status: string; sent_at: string | null; steps: number }>(
  `select status, sent_at::text, (select count(*)::int from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id) as steps from payroll_export_runs r where id = '${run}'`))[0]!;
const steps = (run: string) => admin<{ id: string; step_order: number; approver_id: string }>(`select id, step_order, approver_id from approvals where entity_type = 'payroll_export_run' and entity_id = '${run}' order by step_order`);
const decide = (user: string, approval: string) => decidePayrollStep(db, user, approval, "approved", null); // (row 96 B10) prepared, then decided, as the app does
const decision = (user: string, run: string, employee: string, kind: string, amount: number | null, reason: string) =>
  attempt(user, `select payroll_record_review_decision($1, $2, $3, $4, $5) as r`, [run, employee, kind, amount, reason]);
const exportRun = (user: string, run: string) => attempt(user, `select payroll_reconciliation_export($1) as f`, [run]);

/** An approved fictional claim of "Full": the total comes from its line (a trigger keeps it so). */
const claimSql = (id: string, amount: number, date: string) => `
  insert into reimbursement_claims (id, employee_id, claim_date, currency, status) values ('${id}', '${E.full}', '${date}', 'AED', 'draft');
  insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${id}', 1, '${date}', 'travel', ${amount});
  update reimbursement_claims set status = 'approved', submitted_at = now(), decided_at = now() where id = '${id}';`;

let runA = "";
let runB = "";

beforeAll(async () => {
  await db.setup();
  const emp = (id: string, no: string, last: string, hire: string, extra = "") => `('${id}', 'R96-${no}', '${A}', 'AE', 'Fictional', '${last}', '${hire}'${extra})`;
  await db.seed(`
    insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active';
    update profiles set full_name = 'Fictional Finance Both' where id = '${U.finBoth}';
    update profiles set full_name = 'Fictional Finance Second' where id = '${U.finA2}';
    update profiles set full_name = 'Fictional Chief' where id = '${U.ceoA}';
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${A}', 'Fictional Alder LLC', 'AE', 'AED'), ('${B}', 'Fictional Beech LLC', 'AE', 'AED');
    insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
      ${emp(E.full, "01", "Full", "2024-01-01")}, ${emp(E.change, "02", "Change", "2024-01-01")}, ${emp(E.join, "03", "Joiner", "2030-02-10")},
      ${emp(E.left, "04", "Leaver", "2024-01-01")}, ${emp(E.gone, "05", "Gone", "2024-01-01")}, ${emp(E.leave, "06", "Onleave", "2024-01-01")},
      ${emp(E.susp, "07", "Suspended", "2024-01-01")}, ${emp(E.nopay, "08", "Nopay", "2024-01-01")}, ${emp(E.future, "09", "Future", "2030-06-01")},
      ${emp(E.usd, "10", "Dollar", "2024-01-01")}, ${emp(E.removed, "11", "Removed", "2024-01-01")}, ${emp(E.noacct, "12", "Noaccount", "2024-01-01")},
      ${emp(E.finA2, "13", "Financesecond", "2024-01-01")}, ${emp(E.finA3, "14", "Financethird", "2024-01-01")}, ${emp(E.ceo, "15", "Chief", "2024-01-01")},
      ${emp(E.other, "16", "Other", "2024-01-01")};
    insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${E.b1}', 'R96-B1', '${B}', 'AE', 'Fictional', 'Beechworker', '2024-01-01');
    update employees set user_id = '${U.emp}', personal_email = '${PRIVATE.email}', phone = '${PRIVATE.phone}', date_of_birth = '${PRIVATE.dob}' where id = '${E.full}';
    update employees set user_id = '${U.finA2}' where id = '${E.finA2}';
    update employees set user_id = '${U.finA3}', employment_status = 'on_leave' where id = '${E.finA3}';
    update employees set user_id = '${U.ceoA}' where id = '${E.ceo}';
    update employees set user_id = '${U.other}' where id = '${E.other}';
    update employees set employment_status = 'terminated', termination_date = '2030-02-20' where id = '${E.left}';
    update employees set employment_status = 'terminated', termination_date = '2029-12-31' where id = '${E.gone}';
    update employees set employment_status = 'on_leave' where id = '${E.leave}';
    update employees set employment_status = 'suspended' where id = '${E.susp}';
    update employees set deleted_at = now() where id = '${E.removed}';
    insert into user_roles (user_id, role, company_id) values
      ('${U.finBoth}', 'finance', '${A}'), ('${U.finBoth}', 'finance', '${B}'), ('${U.finA3}', 'finance', '${A}'),
      ('${U.ceoA}', 'ceo', '${A}'), ('${U.hrA}', 'hr_admin', '${A}');
    insert into user_roles (user_id, role, company_id, granted_at) values ('${U.finA2}', 'finance', '${A}', now() - interval '30 days'), ('${U.finB}', 'finance', '${B}', now() - interval '30 days');
    -- (payroll roles, row 96 B10) starting and submitting a run is an HR Admin's. In company A the HR Admin prepares and submits and Finance
    -- decides the review cases and enters corrections; in company B the two-company Finance holder is also the HR Admin, so a different
    -- Finance person checks that run. The one-HR, one-Finance route itself is proved in payroll_roles_workflow.rls.test.ts.
    ${ALSO_HR_ADMIN(U.finBoth, B)}
    update profiles set full_name = 'Fictional HR Alder' where id = '${U.hrA}';
    -- Pay history. "Full": 5000 until a rise to 6000 from 1 March 2030 (the CURRENT pay). "Change": a rise in the middle of February 2030.
    insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by) values
      ('${E.full}', '2024-01-01', 5000, '{"other": 300}', 'AED', false, '${U.hrA}'), ('${E.full}', '2030-03-01', 6000, '{"other": 400}', 'AED', true, '${U.hrA}'),
      ('${E.change}', '2024-01-01', 4000, '{}', 'AED', false, '${U.hrA}'), ('${E.change}', '2030-02-15', 4500, '{}', 'AED', true, '${U.hrA}'),
      ('${E.join}', '2030-02-10', 3000, '{}', 'AED', true, '${U.hrA}'), ('${E.left}', '2024-01-01', 3500, '{}', 'AED', true, '${U.hrA}'),
      ('${E.gone}', '2024-01-01', 3500, '{}', 'AED', true, '${U.hrA}'), ('${E.leave}', '2024-01-01', 3200, '{}', 'AED', true, '${U.hrA}'),
      ('${E.susp}', '2024-01-01', 3100, '{}', 'AED', true, '${U.hrA}'), ('${E.future}', '2030-06-01', 2000, '{}', 'AED', true, '${U.hrA}'),
      ('${E.usd}', '2024-01-01', 1000, '{}', 'USD', true, '${U.hrA}'), ('${E.removed}', '2024-01-01', 2500, '{}', 'AED', true, '${U.hrA}'),
      ('${E.noacct}', '2024-01-01', 2600, '{}', 'AED', true, '${U.hrA}'), ('${E.finA2}', '2024-01-01', 7000, '{}', 'AED', true, '${U.hrA}'),
      ('${E.finA3}', '2024-01-01', 7100, '{}', 'AED', true, '${U.hrA}'), ('${E.ceo}', '2024-01-01', 9000, '{}', 'AED', true, '${U.hrA}'),
      ('${E.other}', '2024-01-01', 2800, '{}', 'AED', true, '${U.hrA}'), ('${E.b1}', '2024-01-01', 4100, '{}', 'AED', true, '${U.hrA}');
    ${claimSql(CLAIM, 150, "2030-02-03")}
  `);
  await db.seed(RECORD_PAID_BEFORE);
  await db.seed(`delete from payroll_prior_pay_evidence where employee_id = '${E.join}'`); // the February joiner has not been paid before
}, 180_000);
afterAll(async () => { await db.teardown(); });

describe("PEOPLE-09: one person, several companies; never mixed", () => {
  it("a run in each of two companies (A's by its HR Admin; B's by the two-company holder, who is HR Admin there): the two-company Finance holder lists both; the one-company holder sees nothing of the other", async () => {
    runA = await newRun(U.hrA, A, 2);
    runB = await newRun(U.finBoth, B, 2);
    expect(await generate(U.hrA, runA)).toMatchObject({ ok: true });
    expect(await generate(U.finBoth, runB)).toMatchObject({ ok: true });
    const listed = (await as(U.finBoth, `select company_id from payroll_export_runs order by company_id`)).rows.map((r) => r.company_id).sort();
    expect(listed).toEqual([A, B].sort());

    // Every line of a run belongs to an employee of that run's company.
    expect(await admin(`select 1 from payroll_export_lines l join payroll_export_runs r on r.id = l.run_id join employees e on e.id = l.employee_id where e.company_id <> r.company_id`)).toHaveLength(0);
    expect((await lines(runB)).map((l) => l.employee_id)).toEqual([E.b1]);

    // Company B needs no review: the two-company holder submits it and it reaches B's own Finance approver.
    expect((await as(U.finBoth, `select submit_payroll_run($1) as r`, [runB])).rows[0].r).toBe("submitted");
    expect(await steps(runB)).toMatchObject([{ step_order: 1, approver_id: U.finB }]);

    // The B-only holder: no run, line, inclusion reason or export history of A, and cannot write there.
    for (const table of ["payroll_export_runs where id", "payroll_export_lines where run_id", "payroll_run_inclusions where run_id", "payroll_run_exports where run_id"]) {
      expect((await as(U.finB, `select 1 from ${table} = $1`, [runA])).rowCount).toBe(0);
    }
    const before = JSON.stringify([await lines(runA), await admin(`select * from payroll_run_inclusions where run_id = '${runA}' order by employee_id`)]);
    expect(await generate(U.finB, runA)).toMatchObject({ ok: true, rows: [{ n: 0 }] });
    expect(await decision(U.finB, runA, E.leave, "no_salary_line", null, "Fictional reason")).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(U.finB, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional', 10, 'AED', true)`, [runA, E.full])).toMatchObject({ ok: false });
    expect(await exportRun(U.finB, runA)).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/Not allowed/) });
    expect(JSON.stringify([await lines(runA), await admin(`select * from payroll_run_inclusions where run_id = '${runA}' order by employee_id`)])).toBe(before);
    // The A-only holder reads A's run and nothing of B.
    expect((await as(U.finA2, `select 1 from payroll_export_runs where id = $1`, [runB])).rowCount).toBe(0);
    expect((await as(U.finA2, `select 1 from payroll_export_runs where id = $1`, [runA])).rowCount).toBe(1);
  });
});

describe("PEOPLE-10 / Q25: who is on the run, at which pay, and why", () => {
  it("uses the pay and allowance in force for the run's period, not the pay current today", async () => {
    const full = (await lines(runA)).filter((l) => l.employee_id === E.full);
    expect(full.filter((l) => l.component_code === "basic_salary")).toMatchObject([{ amount: 5000, currency: "AED", is_manual: false, created_by: U.hrA }]);
    expect(full.filter((l) => l.component_code === "other_allowance")).toMatchObject([{ amount: 300, currency: "AED" }]);
    expect(await inclusion(runA, E.full)).toMatchObject({ outcome: "included", reason_codes: ["in_force_whole_period"], basis: { period_start: "2030-02-01", period_end: "2030-02-28", pay: { basic_salary: 5000, effective_from: "2024-01-01" } } });
    // A March run takes the pay that starts on 1 March.
    const march = await newRun(U.hrA, A, 3);
    await generate(U.hrA, march);
    expect((await lines(march)).filter((l) => l.employee_id === E.full && l.component_code === "basic_salary")).toMatchObject([{ amount: 6000 }]);
    expect((await inclusion(march, E.join))!.outcome).toBe("included"); // joined in February: a full March
    expect((await as(U.finBoth, `delete from payroll_export_runs where id = $1`, [march])).rowCount).toBe(0); // (row 96 B10) HR's draft is not Finance's to delete
    await as(U.hrA, `delete from payroll_export_runs where id = $1`, [march]);
    expect(await admin(`select 1 from payroll_run_inclusions where run_id = '${march}'`)).toHaveLength(0);
  });

  it("gives every employee of the company a line or an explicit reason; nobody vanishes", async () => {
    const all = await admin<{ employee_id: string }>(`select employee_id from payroll_run_inclusions where run_id = '${runA}'`);
    const company = await admin<{ id: string }>(`select id from employees where company_id = '${A}'`);
    expect(all.map((r) => r.employee_id).sort()).toEqual(company.map((r) => r.id).sort());

    expect(await inclusion(runA, E.gone)).toMatchObject({ outcome: "excluded", reason_codes: ["left_before_period"] });
    expect(await inclusion(runA, E.future)).toMatchObject({ outcome: "excluded", reason_codes: ["not_yet_joined", "no_pay_record_for_period"] });
    expect(await inclusion(runA, E.nopay)).toMatchObject({ outcome: "excluded", reason_codes: ["no_pay_record"], notes: ["no_linked_account"] });
    expect(await inclusion(runA, E.removed)).toMatchObject({ outcome: "excluded", reason_codes: ["record_removed"] });
    expect(await inclusion(runA, E.join)).toMatchObject({ outcome: "needs_review", reason_codes: ["joined_during_period", "pay_changed_during_period"], basis: { hire_date: "2030-02-10", pay: { basic_salary: 3000 } } });
    expect(await inclusion(runA, E.left)).toMatchObject({ outcome: "needs_review", reason_codes: ["left_during_period"], basis: { termination_date: "2030-02-20", pay: { basic_salary: 3500 } } });
    expect(await inclusion(runA, E.leave)).toMatchObject({ outcome: "needs_review", reason_codes: ["on_leave"] });
    expect(await inclusion(runA, E.susp)).toMatchObject({ outcome: "needs_review", reason_codes: ["suspended"] });
    expect(await inclusion(runA, E.change)).toMatchObject({ outcome: "needs_review", reason_codes: ["pay_changed_during_period"],
      basis: { pay: { basic_salary: 4500, effective_from: "2030-02-15" }, pay_at_period_start: { basic_salary: 4000, effective_from: "2024-01-01" } } });
    // No linked sign-in account is not a reason to withhold pay: the line is there and the fact is noted.
    expect(await inclusion(runA, E.noacct)).toMatchObject({ outcome: "included", notes: ["no_linked_account"] });

    // No automatic salary line, and so no invented prorated amount, for anyone excluded or awaiting review.
    const withoutSalary: string[] = [E.gone, E.future, E.nopay, E.removed, E.join, E.left, E.leave, E.susp, E.change, E.finA3];
    expect((await lines(runA)).filter((l) => withoutSalary.includes(l.employee_id) && l.component_code !== "reimbursement")).toHaveLength(0);
  });

  it("carries the currency on every line and never holds one figure for two currencies", async () => {
    const l = await lines(runA);
    expect(l.find((x) => x.employee_id === E.usd)).toMatchObject({ amount: 1000, currency: "USD" });
    expect(new Set(l.map((x) => x.currency))).toEqual(new Set(["AED", "USD"]));
    expect(await admin(`select 1 from payroll_export_lines where run_id = '${runA}' and (currency is null or currency = '')`)).toHaveLength(0);
  });

  it("is retry-safe: re-checking twice changes nothing, and the leave-encashment hold functions are untouched", async () => {
    const before = (await lines(runA)).map((l) => [l.employee_id, l.component_code, l.amount, l.currency]);
    await generate(U.hrA, runA);
    await generate(U.finA2, runA); // a Finance person who is on this payroll can still re-check it: their own automatic line is the stored pay
    expect((await lines(runA)).map((l) => [l.employee_id, l.component_code, l.amount, l.currency])).toEqual(before);
    expect((await lines(runA)).filter((l) => l.employee_id === E.finA2)).toMatchObject([{ component_code: "basic_salary", amount: 7000, is_manual: false }]);
    const hold = await admin<{ n: number }>(`select count(*)::int as n from pg_trigger where not tgisinternal and tgname in ('payroll_runs_encashment_hold', 'approvals_payroll_encashment_hold', 'payroll_lines_encashment_marker', 'payroll_lines_encashment_protect')`);
    expect(hold[0]!.n).toBe(4);
  });
});

describe("Q25 / Q24: review cases, own lines and the real actor", () => {
  it("open review cases are Finance's questions: they do not stop HR handing the run to Finance, and they stop the Finance forward; Finance itself never submits", async () => {
    // (payroll roles, row 96 B10) Before that block a run with open cases could not be submitted at all, which left HR waiting for Finance
    // and Finance waiting for a submitted run. A separate month, so that the February run of this file stays a draft for the cases below.
    const august = await newRun(U.hrA, A, 8);
    await generate(U.hrA, august);
    for (const user of [U.finBoth, U.finA2]) expect(await attempt(user, `select submit_payroll_run($1)`, [august])).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(U.finBoth, `update payroll_export_runs set status = 'submitted' where id = $1`, [august])).toMatchObject({ ok: false, code: "42501" });
    expect(await runState(august)).toMatchObject({ status: "draft", steps: 0 });
    expect((await as(U.hrA, `select submit_payroll_run($1) as r`, [august])).rows[0].r).toBe("submitted");
    const step = (await steps(august))[0]!;
    await expect(decide(step.approver_id, step.id)).rejects.toThrow(/cases? that still needs? a Finance decision/);
    expect(await runState(august)).toMatchObject({ status: "submitted", steps: 1 });
    await decidePayrollStep(db, step.approver_id, step.id, "rejected", "Fictional: returned so that the month stays free for the cases below");
    expect(await runState(august)).toMatchObject({ status: "rejected" });
    expect(await runState(runA)).toMatchObject({ status: "draft", steps: 0 });
  });

  it("only this company's Finance decides a case, with a reason; a repeat changes nothing; the actor is the signed-in person", async () => {
    for (const user of [U.emp, U.hrA, U.ceoA, U.finB]) expect(await decision(user, runA, E.join, "pay_amount", 1900, "Fictional reason")).toMatchObject({ ok: false, code: "42501" });
    expect(await decision(U.finBoth, runA, E.join, "pay_amount", 1900, " ")).toMatchObject({ ok: false, code: "22023" });
    expect(await decision(U.finBoth, runA, E.join, "pay_amount", 0, "Fictional reason")).toMatchObject({ ok: false, code: "22023" });
    expect(await decision(U.finBoth, runA, E.join, "pay_amount", null, "Fictional reason")).toMatchObject({ ok: false, code: "22023" });
    expect(await decision(U.finBoth, runA, E.full, "no_salary_line", null, "Fictional reason")).toMatchObject({ ok: false, code: "23514" }); // not a review case
    expect((await lines(runA)).filter((l) => l.employee_id === E.join)).toHaveLength(0);

    expect(await decision(U.finBoth, runA, E.join, "pay_amount", 1900, "Fictional: agreed part month")).toMatchObject({ ok: true, rows: [{ r: "recorded" }] });
    expect(await decision(U.finBoth, runA, E.join, "pay_amount", 1900, "Fictional: agreed part month")).toMatchObject({ ok: true, rows: [{ r: "already" }] });
    const [a, b] = await Promise.all([decision(U.finBoth, runA, E.left, "pay_amount", 2500, "Fictional: final month"), decision(U.finBoth, runA, E.left, "pay_amount", 2500, "Fictional: final month")]);
    expect([a, b].map((r) => (r.ok ? r.rows[0]!.r : "refused")).sort()).toEqual(["already", "recorded"]);
    expect((await lines(runA)).filter((l) => l.employee_id === E.join)).toMatchObject([{ component_code: "basic_salary", amount: 1900, is_manual: true, label: "Finance review: Fictional: agreed part month", created_by: U.finBoth }]);
    expect((await lines(runA)).filter((l) => l.employee_id === E.left)).toHaveLength(1);
    expect(await inclusion(runA, E.join)).toMatchObject({ decision: "pay_amount", decided_by: U.finBoth });

    // A different decision replaces the earlier one and keeps it in the history.
    expect(await decision(U.finA2, runA, E.left, "no_salary_line", null, "Fictional: paid in the settlement")).toMatchObject({ ok: true, rows: [{ r: "recorded" }] });
    expect((await lines(runA)).filter((l) => l.employee_id === E.left)).toHaveLength(0);
    expect(await inclusion(runA, E.left)).toMatchObject({ decision: "no_salary_line", decided_by: U.finA2, decision_history: [{ decision: "pay_amount", amount: 2500, decided_by: U.finBoth }] });
  });

  it("a person cannot decide their own case or add, change or remove a hand-entered line for themselves", async () => {
    // finA3 is On leave: their own case.
    expect(await decision(U.finA3, runA, E.finA3, "pay_amount", 7100, "Fictional: pay me")).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/cannot decide your own pay/) });
    const manual = `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual, created_by) values ($1, $2, 'bonus', 'Fictional bonus', 999, 'AED', $3, $4)`;
    expect(await attempt(U.finA3, manual, [runA, E.finA3, true, U.finA3])).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/cannot add a payroll line for yourself/) });
    expect(await attempt(U.finA3, manual, [runA, E.finA3, false, U.finA3])).toMatchObject({ ok: false, code: "42501" }); // not labelled manual: still not the generator's line
    expect(await attempt(U.finA2, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, is_manual) values ($1, $2, 'basic_salary', 9999, 'AED', false)`, [runA, E.finA2])).toMatchObject({ ok: false, code: "42501" });
    const own = (await lines(runA)).find((l) => l.employee_id === E.finA2)!;
    expect(await attempt(U.finA2, `update payroll_export_lines set amount = 9999, is_manual = true where id = $1`, [own.id])).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/cannot change a payroll line for yourself/) });
    expect((await lines(runA)).filter((l) => l.employee_id === E.finA2 || l.employee_id === E.finA3)).toMatchObject([{ id: own.id, amount: 7000, is_manual: false }]);

    // For someone else: allowed, needs a reason, and the recorded actor is the signed-in person whatever the request says.
    expect(await attempt(U.finA2, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, is_manual) values ($1, $2, 'bonus', 50, 'AED', true)`, [runA, E.other])).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/needs a reason/) });
    expect(await attempt(U.finA2, manual, [runA, E.other, true, U.ceoA])).toMatchObject({ ok: true, rowCount: 1 });
    const bonus = (await lines(runA)).find((l) => l.employee_id === E.other && l.component_code === "bonus")!;
    expect(bonus).toMatchObject({ amount: 999, created_by: U.finA2 });
    await as(U.finBoth, `update payroll_export_lines set amount = 120, is_manual = true where id = $1`, [bonus.id]);
    expect((await lines(runA)).find((l) => l.id === bonus.id)).toMatchObject({ amount: 120, created_by: U.finBoth });
    // A hand-entered line for the signed-in person, added by a colleague, cannot be removed by that person.
    await as(U.finBoth, manual, [runA, E.finA2, true, U.finBoth]);
    const mine = (await lines(runA)).find((l) => l.employee_id === E.finA2 && l.component_code === "bonus")!;
    expect(await attempt(U.finA2, `delete from payroll_export_lines where id = $1`, [mine.id])).toMatchObject({ ok: false, code: "42501" });
    await as(U.finBoth, `delete from payroll_export_lines where id = $1`, [mine.id]);
    await as(U.finBoth, `delete from payroll_export_lines where id = $1`, [bonus.id]);
  });

  it("removing a decision's line reopens the case; once every case is decided the run is submitted, and re-checking kept the decisions", async () => {
    for (const e of [E.leave, E.susp, E.change, E.finA3]) expect(await decision(U.finBoth, runA, e, "no_salary_line", null, "Fictional: handled outside this run")).toMatchObject({ ok: true });
    const joinLine = (await inclusion(runA, E.join))!.decision_line_id!;
    await as(U.finBoth, `delete from payroll_export_lines where id = $1`, [joinLine]);
    // open again: the decision's line is gone, so the case counts as undecided
    expect((await as(U.hrA, `select payroll_run_state($1) as s`, [runA])).rows[0].s).toMatchObject({ open_review_cases: 1 });
    expect(await decision(U.finBoth, runA, E.join, "pay_amount", 1900, "Fictional: agreed part month")).toMatchObject({ ok: true, rows: [{ r: "recorded" }] });

    const before = (await lines(runA)).map((l) => [l.employee_id, l.component_code, l.amount, l.is_manual]);
    await generate(U.hrA, runA);
    expect((await lines(runA)).map((l) => [l.employee_id, l.component_code, l.amount, l.is_manual])).toEqual(before);
    expect(await inclusion(runA, E.join)).toMatchObject({ decision: "pay_amount" });

    // The case changes after the decision (the person is back at work): the decision and its line are withdrawn and the automatic line applies.
    await db.seed(`update employees set employment_status = 'active' where id = '${E.susp}'`);
    await generate(U.hrA, runA);
    expect(await inclusion(runA, E.susp)).toMatchObject({ outcome: "included", decision: null, decision_history: [{ decision: "no_salary_line", withdrawn_because: "the case changed on a re-check" }] });
    expect((await lines(runA)).filter((l) => l.employee_id === E.susp)).toMatchObject([{ component_code: "basic_salary", amount: 3100, is_manual: false }]);

    expect((await as(U.hrA, `select submit_payroll_run($1) as r`, [runA])).rows[0].r).toBe("submitted");
    expect(await steps(runA)).toMatchObject([{ step_order: 1, approver_id: U.finA2 }]); // a Finance person, never the HR Admin who prepared and submitted it
  });
});

describe("PEOPLE-08 / Q25: locked runs and the reconciliation file", () => {
  it("a draft, submitted or pending run gives no file", async () => {
    const draft = await newRun(U.hrA, A, 5);
    expect(await exportRun(U.finBoth, draft)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/only for an approved or sent payroll run/) });
    await as(U.finBoth, `delete from payroll_export_runs where id = $1`, [draft]);
    expect(await exportRun(U.finBoth, runA)).toMatchObject({ ok: false, code: "23514" }); // submitted
    expect(await admin(`select 1 from payroll_run_exports`)).toHaveLength(0);
  });

  it("the HR Admin who prepared the run does not decide it; a Finance person and then the chief do; the approved run is locked", async () => {
    const s1 = await steps(runA);
    await expect(decide(U.hrA, s1[0]!.id)).rejects.toThrow();
    // (Round A decision 6) The February joiner is a new starter, so Finance compares their first salary with the terms before the run goes on.
    await expect(decide(U.finA2, s1[0]!.id)).rejects.toThrow(/first salary of 1 person/);
    const [first] = (await as(U.finA2, `select payroll_first_salary_list($1) as l`, [runA])).rows[0]!.l as Array<{ employee_id: string; terms_key: string }>;
    expect(first!.employee_id).toBe(E.join);
    await as(U.finA2, `select payroll_first_salary_check($1, $2, $3, 3000, 'AED', '2030-02-10', 'Fictional offer letter', 'Fictional: part month')`, [runA, E.join, first!.terms_key]);
    await decide(U.finA2, s1[0]!.id);
    expect(await exportRun(U.finBoth, runA)).toMatchObject({ ok: false, code: "23514" }); // pending the executive
    const s2 = await steps(runA);
    await decide(U.ceoA, s2[1]!.id);
    expect(await runState(runA)).toMatchObject({ status: "approved" });
    expect((await admin<{ authorized_by: string }>(`select authorized_by from payroll_export_runs where id = '${runA}'`))[0]!.authorized_by).toBe(U.ceoA);

    const before = JSON.stringify([await lines(runA), await admin(`select * from payroll_run_inclusions where run_id = '${runA}' order by employee_id`)]);
    const any = (await lines(runA)).find((l) => l.employee_id === E.full)!;
    expect((await as(U.finBoth, `update payroll_export_lines set amount = 1 where id = $1`, [any.id])).rowCount).toBe(0);
    expect((await as(U.finBoth, `delete from payroll_export_lines where id = $1`, [any.id])).rowCount).toBe(0);
    expect(await attempt(U.finBoth, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional late bonus', 10, 'AED', true)`, [runA, E.full])).toMatchObject({ ok: false });
    expect(await generate(U.hrA, runA)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/no longer a draft/) });
    expect(await decision(U.finBoth, runA, E.join, "no_salary_line", null, "Fictional: changed my mind")).toMatchObject({ ok: false, code: "23514" });
    expect((await as(U.finBoth, `delete from payroll_export_runs where id = $1`, [runA])).rowCount).toBe(0);
    expect((await as(U.finBoth, `update payroll_run_inclusions set outcome = 'included' where run_id = $1`, [runA])).rowCount).toBe(0);
    expect(JSON.stringify([await lines(runA), await admin(`select * from payroll_run_inclusions where run_id = '${runA}' order by employee_id`)])).toBe(before);
  });

  it("a correction after the lock is a hand-entered line with a reason on a later run, which HR submits and Finance then the chief decide; the original is kept", async () => {
    const original = JSON.stringify(await lines(runA));
    const april = await newRun(U.hrA, A, 4);
    await generate(U.hrA, april);
    await as(U.finBoth, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional: correction to February 2030', 75, 'AED', true)`, [april, E.full]);
    expect((await lines(april)).find((l) => l.label === "Fictional: correction to February 2030")).toMatchObject({ created_by: U.finBoth, is_manual: true });
    for (const e of [E.leave, E.finA3, E.left]) await decision(U.finBoth, april, e, "no_salary_line", null, "Fictional: handled outside this run");
    expect((await as(U.hrA, `select submit_payroll_run($1) as r`, [april])).rows[0].r).toBe("submitted");
    const s = await steps(april);
    expect(s[0]!.approver_id).toBe(U.finA2); // a Finance person of the company
    await expect(decide(U.hrA, s[0]!.id)).rejects.toThrow(); // never the HR Admin who prepared and submitted it
    expect(JSON.stringify(await lines(runA))).toBe(original);
  });

  it("an approved run: each download is a new version recorded against the person; same roles as the screen; another company is refused", async () => {
    const first = await exportRun(U.finBoth, runA);
    expect(first).toMatchObject({ ok: true });
    const f1 = first.ok ? (first.rows[0]!.f as Record<string, any>) : {};
    expect(f1).toMatchObject({ version: 1, file_format: "reconciliation-csv-1", company: "Fictional Alder LLC", exported_by: "Fictional Finance Both",
      run: { period_month: 2, period_year: 2030, state: "approved", prepared_by: "Fictional HR Alder", submitted_by: "Fictional HR Alder", finance_approver: "Fictional Finance Second", executive_authoriser: "Fictional Chief" } });
    const second = await exportRun(U.finA2, runA);
    expect(second.ok && (second.rows[0]!.f as Record<string, any>).version).toBe(2);
    // Row 97 (20270126000900, closeout of 24 December 2026) narrowed the file: active Finance of the run's company and the founders (the CEO or CTO
    // grants held for all companies). HR alone and a company-scoped CEO may read the lines on screen but cannot take the file (see hr_policy_closeout).
    expect(await exportRun(U.hrA, runA)).toMatchObject({ ok: false, code: "42501" });
    expect(await exportRun(U.ceoA, runA)).toMatchObject({ ok: false, code: "42501" });
    for (const user of [U.finB, U.emp, U.other]) expect(await exportRun(user, runA)).toMatchObject({ ok: false, code: "42501" });
    await expect(db.asUser(null, (q) => q(`select payroll_reconciliation_export($1)`, [runA]))).rejects.toThrow(/permission denied/);
    // Two at once: two different versions, never the same number twice.
    const both = await Promise.all([exportRun(U.finBoth, runA), exportRun(U.finA2, runA)]);
    expect(both.map((r) => (r.ok ? (r.rows[0]!.f as Record<string, any>).version : -1)).sort()).toEqual([3, 4]);
    expect(await admin(`select version, exported_by, run_state from payroll_run_exports where run_id = '${runA}' order by version`)).toMatchObject([
      { version: 1, exported_by: U.finBoth, run_state: "approved" }, { version: 2, exported_by: U.finA2 }, { version: 3 }, { version: 4 }]);
    // The history is readable by the same roles of the same company only, and nobody edits it.
    expect((await as(U.finA2, `select 1 from payroll_run_exports where run_id = $1`, [runA])).rowCount).toBe(4);
    expect((await as(U.finB, `select 1 from payroll_run_exports`)).rowCount).toBe(0);
    expect((await as(U.emp, `select 1 from payroll_run_exports`)).rowCount).toBe(0);
    expect((await as(U.finBoth, `delete from payroll_run_exports where run_id = $1`, [runA])).rowCount).toBe(0);
    expect((await as(U.finBoth, `update payroll_run_exports set version = 99 where run_id = $1`, [runA])).rowCount).toBe(0);
    expect(await attempt(U.finBoth, `insert into payroll_run_exports (run_id, company_id, version, run_state, line_count, exclusion_count, exported_by) values ($1, $2, 50, 'approved', 0, 0, $3)`, [runA, A, U.finBoth])).toMatchObject({ ok: false });
  });

  it("the file rows: number, name, line type, amount, currency, reason and basis; excluded people are listed; no private field", async () => {
    const res = await exportRun(U.finBoth, runA);
    const f = res.ok ? (res.rows[0]!.f as Record<string, any>) : { rows: [] };
    const rows = f.rows as Record<string, any>[];
    expect(rows.find((r) => r.employee_name === "Fictional Full" && r.line_type === "basic_salary")).toMatchObject({ employee_number: expect.stringMatching(/^R96-/), amount: 5000, currency: "AED", outcome: "included", reason_codes: ["in_force_whole_period"], entered_by_hand: false });
    expect(rows.find((r) => r.employee_name === "Fictional Dollar")).toMatchObject({ amount: 1000, currency: "USD" });
    expect(rows.find((r) => r.employee_name === "Fictional Joiner")).toMatchObject({ line_type: "basic_salary", amount: 1900, entered_by_hand: true, outcome: "needs_review", reason_codes: ["joined_during_period", "pay_changed_during_period"],
      review_decision: "pay_amount", review_reason: "Fictional: agreed part month", review_decided_by: "Fictional Finance Both", basis: { hire_date: "2030-02-10" } });
    expect(rows.find((r) => r.employee_name === "Fictional Gone")).toMatchObject({ line_type: null, amount: null, outcome: "excluded", reason_codes: ["left_before_period"] });
    expect(rows.find((r) => r.employee_name === "Fictional Nopay")).toMatchObject({ line_type: null, outcome: "excluded", reason_codes: ["no_pay_record"] });
    expect(rows.find((r) => r.employee_name === "Fictional Onleave")).toMatchObject({ line_type: null, outcome: "no_salary_line_after_review", review_decision: "no_salary_line" });
    expect(rows.find((r) => r.line_type === "reimbursement")).toMatchObject({ employee_name: "Fictional Full", amount: 150, currency: "AED" });
    // Every employee of the company appears at least once.
    const numbers = (await admin<{ employee_number: string }>(`select employee_number from employees where company_id = '${A}'`)).map((r) => r.employee_number).sort();
    expect([...new Set(rows.map((r) => r.employee_number))].sort()).toEqual(numbers);
    // Private fields (personal e-mail, phone, date of birth) and bank details are not in the file, by value or by name.
    const text = JSON.stringify(f);
    for (const forbidden of [PRIVATE.email, PRIVATE.phone, PRIVATE.dob, "personal_email", "phone", "date_of_birth", "bank_iban", "bank_name", "bank_swift"]) expect(text).not.toContain(forbidden);
  });

  it("a sent run still gives the file, marked sent; lines stay locked", async () => {
    await as(U.finBoth, `update payroll_export_runs set sent_at = now() where id = $1 and status = 'approved' and sent_at is null`, [runA]);
    const res = await exportRun(U.finBoth, runA);
    expect(res.ok && (res.rows[0]!.f as Record<string, any>).run.state).toBe("sent");
    expect((await admin<{ run_state: string }>(`select run_state from payroll_run_exports where run_id = '${runA}' order by version desc limit 1`))[0]!.run_state).toBe("sent");
    const any = (await lines(runA))[0]!;
    expect((await as(U.finBoth, `update payroll_export_lines set amount = 1 where id = $1`, [any.id])).rowCount).toBe(0);
  });
});

describe("PEOPLE-14 / Q26: a claim's place on payroll", () => {
  const position = async (user: string, ids: string[] = [CLAIM]) => (await as(user, `select * from claim_payroll_positions($1::uuid[])`, [ids])).rows as Row[];

  it("shows not on a run, on a run not yet sent and on a sent run, to the claimant and to Finance; never to others", async () => {
    // The February run is sent by now.
    expect(await position(U.emp)).toMatchObject([{ claim_id: CLAIM, payroll_position: "on_a_sent_run", period_month: 2, period_year: 2030, run_id: null }]); // the claimant gets no run id
    expect(await position(U.finBoth)).toMatchObject([{ payroll_position: "on_a_sent_run", run_id: runA }]);
    expect(await position(U.other)).toHaveLength(0);
    expect(await position(U.finB)).toHaveLength(0);
    await expect(db.asUser(null, (q) => q(`select * from claim_payroll_positions($1::uuid[])`, [[CLAIM]]))).rejects.toThrow(/permission denied/);

    const fresh = randomUUID();
    await db.seed(claimSql(fresh, 80, "2030-06-03"));
    expect(await position(U.emp, [fresh])).toMatchObject([{ payroll_position: "not_on_a_run", period_month: null }]);
    const june = await newRun(U.hrA, A, 6);
    await generate(U.hrA, june);
    expect(await position(U.emp, [fresh])).toMatchObject([{ payroll_position: "on_a_run_not_sent", period_month: 6, period_year: 2030, run_status: "draft" }]);
    // Finance already reads approved claims of its own companies (reimbursement_select), and only those.
    expect((await as(U.finBoth, `select 1 from reimbursement_claims where status = 'approved'`)).rowCount).toBe(2);
    expect((await as(U.finB, `select 1 from reimbursement_claims`)).rowCount).toBe(0);
  });

  it("a claim is never on two runs and never payable twice", async () => {
    const july = await newRun(U.hrA, A, 7);
    await generate(U.hrA, july);
    expect(await admin(`select run_id from payroll_export_lines where source_reference_type = 'reimbursement_claim' and source_reference_id = '${CLAIM}'`)).toMatchObject([{ run_id: runA }]);
    expect((await lines(july)).filter((l) => l.component_code === "reimbursement")).toHaveLength(0);
    const dup = await attempt(U.finBoth, `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, label) values ($1, $2, 'reimbursement', 150, 'AED', 'reimbursement_claim', $3, true, 'Fictional duplicate')`, [july, E.full, CLAIM]);
    expect(dup).toMatchObject({ ok: false, code: "23505" });
    await expect(db.seed(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, created_by) values ('${july}', '${E.full}', 'reimbursement', 150, 'AED', 'reimbursement_claim', '${CLAIM}', '${U.finBoth}')`)).rejects.toMatchObject({ code: "23505" });
  });
});

describe("FOUND-05 on the touched path, and Stage C", () => {
  it("the new and replaced functions are not executable by a signed-out caller; the definer ones pin their search path", async () => {
    const fns = await admin<{ name: string; anon: boolean; definer: boolean; cfg: string }>(`
      select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon, p.prosecdef as definer, coalesce(p.proconfig::text, '') as cfg
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('generate_payroll_export_lines', 'payroll_refresh_run_inclusions', 'payroll_record_review_decision', 'payroll_reconciliation_export',
        'claim_payroll_positions', 'payroll_run_open_review_count', 'payroll_run_review_guard', 'payroll_line_actor_and_own_guard') order by 1`);
    expect(fns).toHaveLength(8);
    for (const f of fns) {
      expect([f.name, f.anon]).toEqual([f.name, false]);
      if (f.definer) expect(f.cfg).toContain("search_path=public");
    }
    await expect(db.asUser(null, (q) => q(`select generate_payroll_export_lines($1)`, [runA]))).rejects.toThrow(/permission denied/);
  });

  it("the three private fields stay unreadable to Finance directly (Stage C intact) and are in none of the new tables", async () => {
    await expect(db.asUser(U.finBoth, (q) => q(`select personal_email from employees where id = $1`, [E.full]))).rejects.toThrow(/permission denied/);
    await expect(db.asUser(U.finBoth, (q) => q(`select phone, date_of_birth from employees where id = $1`, [E.full]))).rejects.toThrow(/permission denied/);
    const cols = (await admin<{ column_name: string }>(`select column_name from information_schema.columns where table_schema = 'public' and table_name in ('payroll_run_inclusions', 'payroll_run_exports')`)).map((c) => c.column_name);
    for (const c of ["personal_email", "phone", "date_of_birth"]) expect(cols).not.toContain(c);
    const stored = JSON.stringify(await admin(`select * from payroll_run_inclusions`));
    for (const forbidden of [PRIVATE.email, PRIVATE.phone, PRIVATE.dob]) expect(stored).not.toContain(forbidden);
  });
});
