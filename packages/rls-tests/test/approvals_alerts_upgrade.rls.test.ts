/** Rows 128-131 applied to a populated database at row 119, with the owner files, a second apply, pause and resume. All data fictional. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const REPO = path.resolve(__dirname, "../../..");
const ROWS = [
  "20270126004000_own_clock_out_approval_and_verification.sql",
  "20270126004100_alert_source_reconciliation.sql",
  "20270126004200_leave_intervention_and_pay_decision.sql",
  "20270126004300_founder_expense_clearance_and_direct_payment.sql",
];
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const pack = (name: string) => readFileSync(path.join(REPO, "supabase/manual-sql", `approvals_alerts_${name}.sql`), "utf8");
const apply = async () => { for (const f of ROWS) await db.seed(readFileSync(path.join(REPO, "supabase/migrations", f), "utf8")); };
const results = async (name: string) => (await admin<{ row_no: number; check_name: string; result: string }>(pack(name))).filter((r) => r.result !== "OK");
const preserved = async () => (await admin<{ row_no: number; item: string; fingerprint: string }>(pack("05_preservation_readonly"))).map((r) => `${r.row_no} ${r.item} ${r.fingerprint}`);
const run = async (p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as Row[]);

let hr: Person, ceo: Person, manager: Person, finEmp: Person, emp: Person;
let before: string[] = [];
let leave = "";
let claim = "";
// a claim a settlement approved before this upgrade and later reopened, and one it approved that is also on an unsent run
let leaverVersion = "";
let held = "";
let overlapped = "";
let overlapRun = "";
let leaver: Person;

beforeAll(async () => {
  await db.setupBefore(ROWS[0]!);
  await fx.setupDatabase();
  await confirmFixtureCalendar(db, "AE", 2026);
  ceo = await fx.newPerson(COMPANY_AE, "AE");
  await db.seed(`insert into user_roles (user_id, role) values ('${ceo.userId}', 'ceo')`);
  manager = await fx.newPerson(COMPANY_AE, "AE", ["line_manager"]);
  hr = await fx.newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  finEmp = await fx.newPerson(COMPANY_AE, "AE", ["finance"]);
  emp = await fx.newPerson(COMPANY_AE, "AE");
  await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${emp.employeeId}';
    update employees set manager_id = '${ceo.employeeId}' where id in ('${hr.employeeId}', '${finEmp.employeeId}', '${manager.employeeId}')`);
  await db.seed(`
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 301, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 301;`);
  // a pending leave decision
  leave = (await run(emp, "select submit_leave_request('sick', (current_date + 10), (current_date + 10), false, false, 1, 'Fictional') as id"))[0]!.id;
  // two acknowledged alerts: one whose hours are checked and decided, one still waiting for a check
  await fx.setClock("2027-01-23T06:00:00Z");
  for (const day of ["18", "20"]) {
    await fx.seedSessions(emp, [{ start: `2027-01-${day}T04:00:00Z`, end: `2027-01-${Number(day) + 1}T01:30:00Z`, lead: manager.employeeId }]);
  }
  await fx.recalc(emp);
  const alerts = await fx.alerts(emp, "long_work");
  expect(alerts.length).toBeGreaterThanOrEqual(2);
  for (const a of alerts) await run(hr, "select acknowledge_recovery_alert($1, 'Seen')", [a.id]);
  const [first] = await fx.windows(emp);
  await run(hr, "select hr_verify_recovery_window($1, 'Checked')", [first!.id]);
  await db.seed(`update recovery_credit_requests set status = 'cancelled' where recovery_window_id = '${first!.id}'`);
  // an existing draft run and a sent run with its line
  const sentRun = randomUUID();
  await db.seed(`set session_replication_role = replica;
    insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${randomUUID()}', '${COMPANY_AE}', 11, 2026, 'draft', '${hr.userId}');
    insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by, authorized_by, authorized_at, sent_at) values ('${sentRun}', '${COMPANY_AE}', 10, 2026, 'approved', '${hr.userId}', '${ceo.userId}', '2026-11-01', '2026-11-02');
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id) values ('${sentRun}', '${emp.employeeId}', 'reimbursement', 10, 'AED', 'reimbursement_claim', '${randomUUID()}');
    set session_replication_role = origin`);
  // an outstanding Finance employee's claim
  const today = (await admin<{ d: string }>("select leave_local_today('AE')::text as d"))[0]!.d;
  const saved = (await run(finEmp, "select expense_save($1::jsonb) as v", [JSON.stringify({ kind: "internal", employee_id: finEmp.employeeId, expense_date: today, amount: 55, category: "travel", purpose: "Fictional", receipt_path: `${COMPANY_AE}/${finEmp.employeeId}/receipts/u.pdf` })]))[0]!.v;
  await run(finEmp, "select expense_submit($1, $2, null)", [saved.claim_id, saved.version]);
  claim = saved.claim_id;
  // settlements that already exist at upgrade time, shaped as the installed rows store them
  leaver = await fx.newPerson(COMPANY_AE, "AE");
  leaverVersion = randomUUID();
  [held, overlapped, overlapRun] = [randomUUID(), randomUUID(), randomUUID()];
  await db.seed(`set session_replication_role = replica;
    update employees set employment_status = 'terminated', termination_date = '${today}' where id = '${leaver.employeeId}';
    insert into reimbursement_claims (id, employee_id, currency, status, total_amount, claim_date) values ('${held}', '${leaver.employeeId}', 'AED', 'approved', 70, '${today}'), ('${overlapped}', '${leaver.employeeId}', 'AED', 'approved', 70, '${today}');
    insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${overlapRun}', '${COMPANY_AE}', 12, 2026, 'draft', '${hr.userId}');
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id) values ('${overlapRun}', '${leaver.employeeId}', 'reimbursement', 70, 'AED', 'reimbursement_claim', '${overlapped}');
    insert into final_settlement_statements (id, employee_id, company_id, country_code, version_no, period_start, period_end, status, inputs, figures, unresolved, inputs_fingerprint, currency, total_amount, prepared_by, finance_checked_by, finance_checked_at, approved_by, approved_at, reopened_by, reopened_at, reopen_reason)
      values ('${leaverVersion}', '${leaver.employeeId}', '${COMPANY_AE}', 'AE', 1, '2026-01-01', '${today}', 'reopened', '{}'::jsonb,
        '{"claims":{"payable_amount":140,"approved_not_on_run":[{"id":"${held}","amount":70,"currency":"AED"},{"id":"${overlapped}","amount":70,"currency":"AED"}]}}'::jsonb, '[]'::jsonb, 'x', 'AED', 140,
        '${hr.userId}', '${finEmp.userId}', now(), '${ceo.userId}', now(), '${hr.userId}', now(), 'Fictional correction');
    set session_replication_role = origin`);
}, 300_000);
afterAll(async () => { await db.teardown(); });

describe("upgrade from row 119", () => {
  it("the preflight recognises the database, and installing changes no existing record", async () => {
    expect(await results("00_preflight_readonly")).toEqual([]);
    before = await preserved();
    await apply();
    expect(await preserved()).toEqual(before);
    expect(await results("20_verify_readonly")).toEqual([]);
    expect((await admin<{ n: number }>("select count(*)::int as n from recovery_alerts where status = 'obsolete' and resolved_at is not null"))[0]!.n).toBe(0); // nothing settles by itself on install
  });

  it("a second apply is safe", async () => {
    await apply();
    expect(await preserved()).toEqual(before);
    expect(await results("20_verify_readonly")).toEqual([]);
    expect(await results("00_preflight_readonly")).toEqual([]);
  });

  it("claims of settlements approved before the upgrade are reported, held or refused a second route, and their history is untouched", async () => {
    const findings = async () => (await admin<{ finding: string; claim_id: string }>(pack("25_settlement_overlap_readonly"))).map((r) => [r.finding, r.claim_id]).sort();
    expect(await findings()).toEqual([["also on payroll", overlapped], ["reopened, not on another route", held]].sort());
    const state = async (id: string) => (await admin<{ s: string | null }>(`select _claim_settlement_state('${id}') as s`))[0]!.s;
    expect([await state(held), await state(overlapped)]).toEqual(["settlement_unconfirmed", "settlement_unconfirmed"]);
    await expect(db.seed(`update payroll_export_runs set status = 'submitted' where id = '${overlapRun}'`)).rejects.toThrow(/final settlement covers/);
    const other = await fx.newPerson(COMPANY_AE, "AE", ["finance"]);
    const history = async () => (await preserved()).filter((l) => /settlement versions|payroll|reimbursement claims|expense payments/.test(l));
    const kept = await history();
    await expect(run(other, "select final_settlement_payment_answer($1, $2, 'unpaid', 'Nothing was transferred')", [leaverVersion, held])).resolves.toBeDefined();
    expect(await state(held)).toBeNull();
    expect(await history()).toEqual(kept); // the answer rewrites no version, claim, line or payment
    // a wrong answer already on record is corrected by a second person; applying row 131 again keeps both, and an unfinished correction stays held
    const answers = async () => admin(`select answer, correction_id is not null as corrected from final_settlement_claim_answers where claim_id = '${held}' order by seq`);
    const [first] = await admin<{ id: string }>(`select id from final_settlement_claim_answers where claim_id = '${held}' order by seq`);
    const raised = (await run(other, "select final_settlement_correction_raise($1, 'Recorded against the wrong claim', 'Statement FIC-55 reread') as id", [first!.id]))[0]!.id;
    await apply();
    expect([await state(held), await answers()]).toEqual(["settlement_unconfirmed", [{ answer: "unpaid", corrected: false }]]);
    const third = await fx.newPerson(COMPANY_AE, "AE", ["finance"]);
    await run(third, "select final_settlement_correction_review($1, 'verified', 'Compared with the bank statement', null)", [raised]);
    await apply();
    expect([await state(held), await answers()]).toEqual(["settlement_paid", [{ answer: "unpaid", corrected: false }, { answer: "paid", corrected: true }]]);
    expect(await history()).toEqual(kept);
    expect(await results("20_verify_readonly")).toEqual([]);
    before = await preserved();
  });

  it("the preview writes nothing; the reconciliation moves only the proven one and a second pass moves nothing", async () => {
    const lines = await admin<{ line: string; outcome: string; alerts: string }>(pack("30_reconcile_preview_readonly"));
    const counts = Object.fromEntries(lines.filter((l) => l.line === "count").map((l) => [l.outcome, Number(l.alerts)]));
    expect(counts.handled).toBe(1);
    expect(counts.verification).toBeGreaterThanOrEqual(1);
    expect(await preserved()).toEqual(before);
    await db.seed(pack("40_reconcile_apply"));
    await db.seed(pack("40_reconcile_apply"));
    expect((await admin<{ n: number }>("select count(*)::int as n from recovery_alert_reconciliations"))[0]!.n).toBe(1);
    const after = await preserved();
    const status = (list: string[]) => list.filter((l) => !l.includes("status counts"));
    expect(status(after)).toEqual(status(before));
    before = after;
  });

  it("a historical pending decision and claim use the new rules; pausing keeps new decisions and resuming restores the actions", async () => {
    const version = (await admin<{ version: number }>(`select version from expense_items where claim_id = '${claim}'`))[0]!.version;
    await run(ceo, "select expense_founder_clear($1, $2)", [claim, version]);
    await db.seed(pack("90_pause"));
    await expect(run(finEmp, "select expense_direct_reserve($1)", [claim])).rejects.toThrow(/permission denied/);
    expect((await admin<{ s: string }>(`select stage as s from expense_items where claim_id = '${claim}'`))[0]!.s).toBe("cleared");
    const [step] = await admin<{ id: string }>(`select id from approvals where entity_id = '${leave}' and decision = 'pending'`);
    await run(manager, "select decide_leave_approval($1, 'approved', null)", [step!.id]);
    await db.seed(pack("91_resume"));
    expect(await results("20_verify_readonly")).toEqual([]);
    await run(finEmp, "select expense_direct_reserve($1)", [claim]);
    expect((await admin<{ s: string }>(`select status::text as s from leave_requests where id = '${leave}'`))[0]!.s).toBe("approved");
  });
});
