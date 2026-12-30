import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE, decidePayrollStep } from "../src/payrollFixtures";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";

// HR Batch 1 round 2, QA section 4 ("letters and claim visibility"), re-proved at the database with two companies:
//   * Letters: what the Letters screen reads for the chosen company (its people's letters) is limited by the database to the companies
//     the signed-in person holds HR Admin, CEO or CTO for; an employee reads their own letters only; nobody writes across companies.
//   * A claim's place on payroll (claim_payroll_positions) is answered only for claims the person may already read, and the run is
//     named only to that company's payroll roles.
//   * A claim that went out on a SENT run before the person left appears in the final settlement view under "sent", with its run, and is
//     not added to the payable amount again.
// The run in this file is prepared, reviewed, submitted, approved and marked sent through the real functions. Fictional data only.
const A = randomUUID();
const B = randomUUID();
const U = {
  hrA: randomUUID(), // HR Admin of A, NO employee record
  hrB: randomUUID(),
  hrBoth: randomUUID(), // HR Admin of A and of B, no employee record
  finA: randomUUID(), // prepares A's runs, no employee record
  finA2: randomUUID(), // first approver in A
  finB: randomUUID(),
  finBoth: randomUUID(), // Finance of A and of B
  ceoA: randomUUID(),
  a1: randomUUID(), a2: randomUUID(), b1: randomUUID(), mgrA: randomUUID(),
};
const E = { a1: randomUUID(), a2: randomUUID(), b1: randomUUID(), mgrA: randomUUID() };
const T = { a: randomUUID(), b: randomUUID() };
const L = { a1Issued: randomUUID(), a1Draft: randomUUID(), a2Issued: randomUUID(), b1Issued: randomUUID(), b1Pending: randomUUID() };
const C = { a1Sent: randomUUID(), a1Free: randomUUID(), b1Free: randomUUID() };

const db = new RlsTestDatabase();
type Row = Record<string, any>;
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
const attempt = async (user: string, sql: string, params: unknown[] = []) => {
  try { const r = await as(user, sql, params); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[] }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
};
const ids = async (user: string, sql: string, params: unknown[] = []) => (await as(user, sql, params)).rows.map((r) => r.id as string).sort();
const claimSql = (id: string, employee: string, amount: number, date: string) => `
  insert into reimbursement_claims (id, employee_id, claim_date, currency, status) values ('${id}', '${employee}', '${date}', 'AED', 'draft');
  insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${id}', 1, '${date}', 'travel', ${amount});
  update reimbursement_claims set status = 'approved', submitted_at = now(), decided_at = now() where id = '${id}';`;
let runA = "";

beforeAll(async () => {
  await db.setup();
  await agreedCaseForEveryExit(db); // row 108: these tests are about what follows an exit
  await db.seed(`
    insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active';
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${A}', 'Fictional Elm LLC', 'AE', 'AED'), ('${B}', 'Fictional Fir LLC', 'AE', 'AED');
    insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, user_id) values
      ('${E.mgrA}', 'VA-0', '${A}', 'AE', 'Fictional', 'Lead', '2023-01-01', '${U.mgrA}'),
      ('${E.a1}', 'VA-1', '${A}', 'AE', 'Fictional', 'Aone', '2024-01-01', '${U.a1}'), ('${E.a2}', 'VA-2', '${A}', 'AE', 'Fictional', 'Atwo', '2024-01-01', '${U.a2}'),
      ('${E.b1}', 'VB-1', '${B}', 'AE', 'Fictional', 'Bone', '2024-01-01', '${U.b1}');
    update employees set manager_id = '${E.mgrA}' where id = '${E.a1}';
    insert into user_roles (user_id, role, company_id) values
      ('${U.hrA}', 'hr_admin', '${A}'), ('${U.hrB}', 'hr_admin', '${B}'), ('${U.hrBoth}', 'hr_admin', '${A}'), ('${U.hrBoth}', 'hr_admin', '${B}'),
      ('${U.finA}', 'finance', '${A}'), ('${U.finB}', 'finance', '${B}'), ('${U.finBoth}', 'finance', '${A}'), ('${U.finBoth}', 'finance', '${B}'), ('${U.ceoA}', 'ceo', '${A}');
    insert into user_roles (user_id, role, company_id, granted_at) values ('${U.finA2}', 'finance', '${A}', now() - interval '30 days');
    insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by) values
      ('${E.mgrA}', '2023-01-01', 8000, '{}', 'AED', true, '${U.hrA}'), ('${E.a1}', '2024-01-01', 5000, '{}', 'AED', true, '${U.hrA}'),
      ('${E.a2}', '2024-01-01', 4000, '{}', 'AED', true, '${U.hrA}'), ('${E.b1}', '2024-01-01', 4500, '{}', 'AED', true, '${U.hrB}');
    insert into letter_templates (id, company_id, template_type, name, body_template, requires_approval) values
      ('${T.a}', '${A}', 'salary_certificate', 'Fictional Elm certificate', 'Body A', false), ('${T.b}', '${B}', 'salary_certificate', 'Fictional Fir certificate', 'Body B', true);
    insert into generated_letters (id, employee_id, template_id, generated_by, status, file_path) values
      ('${L.a1Issued}', '${E.a1}', '${T.a}', '${U.hrA}', 'issued', '${A}/${E.a1}/one.html'), ('${L.a1Draft}', '${E.a1}', '${T.a}', '${U.hrA}', 'draft', '${A}/${E.a1}/two.html'),
      ('${L.a2Issued}', '${E.a2}', '${T.a}', '${U.hrA}', 'issued', '${A}/${E.a2}/one.html'),
      ('${L.b1Issued}', '${E.b1}', '${T.b}', '${U.hrB}', 'issued', '${B}/${E.b1}/one.html'), ('${L.b1Pending}', '${E.b1}', '${T.b}', '${U.hrB}', 'pending_approval', '${B}/${E.b1}/two.html');
    ${claimSql(C.a1Sent, E.a1, 150, "2026-02-03")}
    ${claimSql(C.b1Free, E.b1, 90, "2026-02-04")}
  `);
  await db.seed(RECORD_PAID_BEFORE);
}, 180_000);
afterAll(async () => { await db.teardown(); });

describe("letters across two companies", () => {
  const LETTERS = `select id from generated_letters`;
  /** The Letters screen's own read for a chosen company: that company's people, then their letters (apps/web/src/app/(app)/letters/page.tsx). */
  const screen = async (user: string, company: string) => {
    const people = await ids(user, `select id from employees where company_id = $1`, [company]);
    return people.length === 0 ? [] : ids(user, `select id from generated_letters where employee_id = any($1::uuid[])`, [people]);
  };
  const lettersA = [L.a1Issued, L.a1Draft, L.a2Issued].sort();
  const lettersB = [L.b1Issued, L.b1Pending].sort();

  it("an HR Admin of one company reads that company's letters and people only, with or without an employee record, whatever company is asked for", async () => {
    expect(await ids(U.hrA, LETTERS)).toEqual(lettersA);
    expect(await ids(U.hrB, LETTERS)).toEqual(lettersB);
    expect(await screen(U.hrA, A)).toEqual(lettersA);
    expect(await screen(U.hrA, B)).toEqual([]); // the other company chosen through the address: no people, so no letters
    expect(await ids(U.hrA, `select id from employees where company_id = $1`, [B])).toEqual([]);
    expect(await ids(U.hrA, `select id from generated_letters where id = $1`, [L.b1Issued])).toEqual([]); // not even by its id
    expect(await ids(U.ceoA, LETTERS)).toEqual(lettersA); // the executive who signs letters off reads the same company
  });

  it("an HR Admin of both companies reads each company's letters apart: the chosen company's list never holds the other's", async () => {
    expect(await ids(U.hrBoth, LETTERS)).toEqual([...lettersA, ...lettersB].sort());
    expect(await screen(U.hrBoth, A)).toEqual(lettersA);
    expect(await screen(U.hrBoth, B)).toEqual(lettersB);
  });

  it("an employee reads their own letters only; Finance and a line manager read none", async () => {
    expect(await ids(U.a1, LETTERS)).toEqual([L.a1Issued, L.a1Draft].sort());
    expect(await ids(U.a2, LETTERS)).toEqual([L.a2Issued]);
    expect(await ids(U.b1, LETTERS)).toEqual(lettersB);
    expect(await ids(U.mgrA, LETTERS)).toEqual([]); // a1's manager: letters are not a manager's to read
    for (const user of [U.finA, U.finBoth]) expect(await ids(user, LETTERS)).toEqual([]);
    await expect(db.asUser(null, (q) => q(LETTERS))).rejects.toThrow(/permission denied/); // signed out: refused, not an empty list
  });

  it("nobody issues, changes or removes a letter in a company they do not hold HR Admin for, and nothing is written by the attempts", async () => {
    const before = JSON.stringify(await admin(`select * from generated_letters order by id`));
    const insert = `insert into generated_letters (employee_id, template_id, generated_by, status) values ($1, $2, $3, 'draft')`;
    expect(await attempt(U.hrA, insert, [E.b1, T.b, U.hrA])).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(U.hrA, insert, [E.b1, T.a, U.hrA])).toMatchObject({ ok: false, code: "42501" }); // own template, other company's person
    expect(await attempt(U.a1, insert, [E.a1, T.a, U.a1])).toMatchObject({ ok: false, code: "42501" }); // an employee cannot issue their own
    expect(await attempt(U.hrA, `update generated_letters set status = 'void' where id = $1`, [L.b1Issued])).toMatchObject({ ok: true, rowCount: 0 });
    expect(await attempt(U.hrA, `delete from generated_letters where id = $1`, [L.b1Issued])).toMatchObject({ ok: true, rowCount: 0 });
    expect(await attempt(U.a1, `update generated_letters set status = 'issued' where id = $1`, [L.a1Draft])).toMatchObject({ ok: true, rowCount: 0 });
    expect(await attempt(U.hrA, `update letter_templates set name = 'x' where id = $1`, [T.b])).toMatchObject({ ok: true, rowCount: 0 });
    expect(JSON.stringify(await admin(`select * from generated_letters order by id`))).toBe(before);
    expect((await admin(`select name from letter_templates where id = '${T.b}'`))[0]!.name).toBe("Fictional Fir certificate");
  });

  it("KNOWN, unchanged since 20260929000000 (not from this batch): a signed-in person can read another company's letter TEMPLATE rows at the database; the screen lists the chosen company's only", async () => {
    // Recorded so that it is not mistaken for proven isolation. A template holds wording with placeholders, no person's data.
    expect(await ids(U.hrA, `select id from letter_templates`)).toEqual([T.a, T.b].sort());
    expect(await ids(U.hrA, `select id from letter_templates where company_id = $1`, [A])).toEqual([T.a]); // what the screen asks for
  });
});

describe("a claim's place on payroll across two companies, and at exit", () => {
  const position = async (user: string, claims: string[]) =>
    (await as(user, `select claim_id, payroll_position, run_id, period_month, period_year from claim_payroll_positions($1::uuid[]) order by claim_id`, [claims])).rows as Row[];
  const all = [C.a1Sent, C.a1Free, C.b1Free];

  it("the run is prepared, approved and marked sent through the real steps; the claim goes out on it once", async () => {
    runA = randomUUID();
    // (payroll roles, row 96 B10) the HR Admin prepares and submits; Finance checks; the chief approves; Finance marks it as sent
    await as(U.hrA, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 2, 2026, $3)`, [runA, A, U.hrA]);
    await as(U.hrA, `select generate_payroll_export_lines($1)`, [runA]);
    expect(await admin(`select amount::float8 as amount from payroll_export_lines where run_id = '${runA}' and source_reference_id = '${C.a1Sent}'`)).toEqual([{ amount: 150 }]);
    expect((await as(U.hrA, `select submit_payroll_run($1) as r`, [runA])).rows[0].r).toBe("submitted");
    const step = async (n: number) => (await admin<{ id: string }>(`select id from approvals where entity_type = 'payroll_export_run' and entity_id = '${runA}' and step_order = ${n}`))[0]!.id;
    await decidePayrollStep(db, U.finA2, await step(1), "approved", null);
    await decidePayrollStep(db, U.ceoA, await step(2), "approved", null);
    await as(U.finA, `update payroll_export_runs set sent_at = now() where id = $1 and status = 'approved' and sent_at is null`, [runA]);
    expect((await admin(`select status::text as status, sent_at is not null as sent from payroll_export_runs where id = '${runA}'`))[0]).toEqual({ status: "approved", sent: true });
    // A second claim of the same person is approved afterwards and is on no run.
    await db.seed(claimSql(C.a1Free, E.a1, 60, "2026-03-05"));
  });

  it("each person is answered only for claims they may already read; the run is named only to that company's payroll roles", async () => {
    // The claimant: own claims, no run id; asking for other people's claims returns nothing about them.
    expect(await position(U.a1, all)).toEqual([
      { claim_id: C.a1Sent, payroll_position: "on_a_sent_run", run_id: null, period_month: 2, period_year: 2026 },
      { claim_id: C.a1Free, payroll_position: "not_on_a_run", run_id: null, period_month: null, period_year: null },
    ].sort((x, y) => x.claim_id.localeCompare(y.claim_id)));
    expect(await position(U.b1, all)).toEqual([{ claim_id: C.b1Free, payroll_position: "not_on_a_run", run_id: null, period_month: null, period_year: null }]);
    expect(await position(U.a2, all)).toEqual([]); // a colleague in the same company
    // The claimant's line manager reads the claim (existing reimbursement rule) and its position, without the run.
    expect((await position(U.mgrA, all)).map((r) => [r.claim_id, r.run_id]).sort()).toEqual([[C.a1Sent, null], [C.a1Free, null]].sort());

    // Payroll roles: their own company's claims, with the run; nothing of the other company.
    const finA = await position(U.finA, all);
    expect(finA.map((r) => r.claim_id).sort()).toEqual([C.a1Sent, C.a1Free].sort());
    expect(finA.find((r) => r.claim_id === C.a1Sent)).toMatchObject({ payroll_position: "on_a_sent_run", run_id: runA });
    expect(await position(U.finB, all)).toEqual([{ claim_id: C.b1Free, payroll_position: "not_on_a_run", run_id: null, period_month: null, period_year: null }]);
    expect((await position(U.hrA, all)).map((r) => r.claim_id).sort()).toEqual([C.a1Sent, C.a1Free].sort());
    expect((await position(U.hrB, all)).map((r) => r.claim_id)).toEqual([C.b1Free]);
    // Finance of both companies: all three, each from its own company's records.
    expect((await position(U.finBoth, all)).map((r) => [r.claim_id, r.payroll_position]).sort()).toEqual(
      [[C.a1Sent, "on_a_sent_run"], [C.a1Free, "not_on_a_run"], [C.b1Free, "not_on_a_run"]].sort());
    await expect(db.asUser(null, (q) => q(`select * from claim_payroll_positions($1::uuid[])`, [all]))).rejects.toThrow(/permission denied/);

    // The same limits on the tables behind the Finance list on the Reimbursements screen and on the run itself.
    expect(await ids(U.finB, `select id from reimbursement_claims`)).toEqual([C.b1Free]);
    expect(await ids(U.finA, `select id from reimbursement_claims`)).toEqual([C.a1Sent, C.a1Free].sort());
    expect(await ids(U.finB, `select id from payroll_export_runs`)).toEqual([]);
    expect((await as(U.a1, `select 1 from payroll_export_lines`)).rowCount).toBe(0); // the claimant never reads payroll lines
    expect((await as(U.finB, `select 1 from payroll_export_lines where run_id = $1`, [runA])).rowCount).toBe(0);
  });

  it("at exit: the claim that went out on the sent run is in the settlement view under 'sent' with its run and is not counted again; the other claim is the payable one", async () => {
    // What the claimant sees on their own screen while still employed (compared with the settlement view below).
    expect((await position(U.a1, [C.a1Sent]))[0]).toMatchObject({ payroll_position: "on_a_sent_run", period_month: 2, period_year: 2026 });
    // HR ends the person's employment (the real function; a date in the past).
    expect(await attempt(U.hrA, `select terminate_employee($1, '2026-03-31'::date)`, [E.a1])).toMatchObject({ ok: true });
    const view = async (user: string) => (await as(user, `select final_settlement_view($1) as v`, [E.a1])).rows[0].v as Row;
    for (const user of [U.hrA, U.finA, U.ceoA, U.hrBoth, U.finBoth]) {
      const claims = (await view(user)).live.figures.claims as Row;
      expect(claims.sent, user).toEqual([expect.objectContaining({ id: C.a1Sent, run: expect.objectContaining({ id: runA }) })]);
      expect(claims.sent[0].run.sent_at, user).not.toBeNull();
      expect(claims.approved_not_on_run.map((c: Row) => c.id), user).toEqual([C.a1Free]);
      expect(claims.payable_amount, user).toBe(60); // the 150 on the sent run is listed, never added
      expect(claims.included_not_sent, user).toEqual([]);
    }
    const fin = ((await view(U.finA)).live.figures.unresolved as Row[]).filter((i) => i.code === "claims_sent");
    expect(fin).toHaveLength(1);
    expect(fin[0]!.message).toContain("Sent is not proof of payment");
    // CHANGED at integration (HR Batch 1 round 2). OLD expectation (payroll worker, tested alone): after the exit the claimant still read the
    // position of their own claim. NEW: with the exit worker's rule (Q21 to Q23, row 93 block 2b) a leaver's open session is closed in the
    // database at the access cutoff, so the same call returns nothing. What they saw while employed (checked above) agrees with the statement.
    expect(await position(U.a1, [C.a1Sent])).toEqual([]);

    // The other company's HR, Finance and staff, the person concerned and a signed-out caller cannot open the statement.
    for (const user of [U.hrB, U.finB, U.b1, U.a2, U.mgrA]) expect(await attempt(user, `select final_settlement_view($1)`, [E.a1]), user).toMatchObject({ ok: false });
    // The person concerned holds no HR, Finance or executive role here, so they get the same answer as anyone not permitted (a role holder who
    // is the subject is told "your own": hr_final_settlement_statement.rls.test.ts, "who may read").
    expect(await attempt(U.a1, `select final_settlement_view($1)`, [E.a1])).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/not found, or you are not permitted/) });
    await expect(db.asUser(null, (q) => q(`select final_settlement_view($1)`, [E.a1]))).rejects.toThrow(/permission denied/);
    expect(await admin(`select 1 from final_settlement_statements`)).toHaveLength(0); // reading wrote nothing
  });
});
