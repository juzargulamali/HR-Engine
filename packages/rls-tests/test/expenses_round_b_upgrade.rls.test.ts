import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

/** Round B upgrade: a populated database at row 116 receives only rows 117-119. Records, totals, routes, receipts and sent payroll are compared. */
const MIGRATIONS = ["20270126002900_expense_entry_and_routing.sql", "20270126003000_expense_decisions_and_money.sql", "20270126003100_expense_readers_and_import.sql"];
const CO = randomUUID();
const U = { emp: randomUUID(), mgr: randomUUID(), fin: randomUUID(), hr: randomUUID() };
const E = { emp: randomUUID(), mgr: randomUUID(), fin: randomUUID(), hr: randomUUID() };
const C = { draft: randomUUID(), submitted: randomUUID(), approved: randomUUID(), sentRun: randomUUID() };
const RUN = { sent: randomUUID(), next: randomUUID() };
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Round B upgrade from row 116", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Json>(sql: string) => (await db.seed(sql)).rows as T[];
  const rpc = async <T = Json>(user: string, expr: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(`select ${expr} as v`, params))).rows[0]!.v as T;
  const snapshot = async () => ({
    claims: await admin(`select id, employee_id, status, currency, total_amount::text, claim_date::text, submitted_at::text from reimbursement_claims order by id`),
    lines: await admin(`select id, claim_id, line_no, amount::text, expense_date::text, receipt_file_path, description from reimbursement_claim_lines order by id`),
    approvals: await admin(`select id, entity_type, entity_id, step_order, approver_id, decision from approvals order by id`),
    payroll: await admin(`select run_id, employee_id, component_code, amount::text, source_reference_id from payroll_export_lines order by run_id, source_reference_id`),
    runs: await admin(`select id, status, sent_at::text from payroll_export_runs order by id`),
    accounts: await admin(`select project_id, settlement_status, settlement_closed_at::text, row_version from pbx_budgets order by project_id`),
    actuals: await admin(`select claim_id, actual_amount::text, paid_via from pbx_actual_rows order by claim_id, actual_amount`),
  });
  let before: Awaited<ReturnType<typeof snapshot>>;

  async function claim(id: string, lines: [number, string | null][], submit: boolean) {
    await db.seed(`insert into reimbursement_claims (id, employee_id, currency, claim_date) values ('${id}', '${E.emp}', 'AED', current_date - 40)`);
    let n = 0;
    for (const [amount, receipt] of lines) await db.seed(`insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount, description, receipt_file_path)
      values ('${id}', ${++n}, current_date - 40, 'travel', ${amount}, 'Old ${amount}', ${receipt ? `'${CO}/${E.emp}/receipts/${receipt}'` : "null"})`);
    if (submit) await rpc(U.emp, `submit_reimbursement_claim($1)`, [id]);
  }
  const approve = async (id: string) => {
    const step = (await admin<{ id: string }>(`select id from approvals where entity_id = '${id}' and decision = 'pending'`))[0]!.id;
    await rpc(U.mgr, `decide_leave_approval($1, 'approved'::approval_decision, null)`, [step]);
  };
  const generate = async (run: string, month: number) => {
    await db.asUserCommit(U.hr, (q) => q(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, 2030, $4)`, [run, CO, month, U.hr]));
    await db.asUserCommit(U.hr, (q) => q(`select count(*) from generate_payroll_export_lines($1)`, [run]));
  };

  beforeAll(async () => {
    // Grants as on the hosted project: every new table and function is open to the API roles at creation, so each migration's own revoke is what closes it.
    await db.setupBefore(MIGRATIONS[0]!, { supabaseDefaults: "hosted" });
    await db.seed(readFileSync(path.resolve(import.meta.dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8"));
    await db.seed(`
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((v) => `'${v}'`).join(",")});
      insert into countries (code, name, default_currency, working_weekdays, week_start_day) values ('AE', 'United Arab Emirates', 'AED', array[1,2,3,4,5], 1) on conflict (code) do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Upgrade Co', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO}'), ('${U.hr}', 'hr_admin', '${CO}');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id) values
        ('${E.mgr}', '${U.mgr}', 'U-1', '${CO}', 'AE', 'Fictional', 'Manager', '2024-01-01', 'active', null),
        ('${E.emp}', '${U.emp}', 'U-2', '${CO}', 'AE', 'Fictional', 'Employee', '2024-01-01', 'active', '${E.mgr}'),
        ('${E.fin}', '${U.fin}', 'U-3', '${CO}', 'AE', 'Fictional', 'Finance', '2024-01-01', 'active', '${E.mgr}'),
        ('${E.hr}', '${U.hr}', 'U-4', '${CO}', 'AE', 'Fictional', 'Hr', '2024-01-01', 'active', '${E.mgr}');
    `);
    await claim(C.sentRun, [[70, "sent.pdf"]], true);
    await approve(C.sentRun);
    await generate(RUN.sent, 1);
    await db.seed(`update payroll_export_runs set status = 'approved', sent_at = now() where id = '${RUN.sent}'`);
    await claim(C.approved, [[55, "approved.pdf"]], true);
    await approve(C.approved);
    await claim(C.submitted, [[33, "submitted.pdf"]], true);
    await claim(C.draft, [[20, "d1.pdf"], [30, null]], false);
    // project accounts at row 116: one open with an approved claim already linked into its final expenses, one settled and closed
    for (const [ref, status] of [["U-OPEN", "open"], ["U-CLOSED", "closed"]] as const) {
      const project = (await admin<{ id: string }>(`insert into proj_projects (company_id, reference, name, kind, pm_user_id, created_by) values ('${CO}', '${ref}', 'Fictional ${ref}', 'internal', '${U.mgr}', '${U.mgr}') returning id`))[0]!.id;
      await db.seed(`insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by, settlement_status, settlement_closed_at, settlement_closed_by)
        values ('${project}', '${CO}', 'AED', '${ref}', 'Fictional ${ref}', '${U.mgr}', '${status}', ${status === "closed" ? "now()" : "null"}, ${status === "closed" ? `'${U.fin}'` : "null"})`);
    }
    await db.seed(`insert into pbx_actual_submissions (budget_id, company_id, project_id, seq, created_by) select id, company_id, project_id, 1, '${U.mgr}' from pbx_budgets where project_reference = 'U-OPEN';
      insert into pbx_actual_rows (submission_id, budget_id, company_id, category_key, category_label, description, actual_amount, paid_via, claim_id, unplanned)
      select s.id, s.budget_id, s.company_id, 'travel', 'Travel', 'Fictional linked claim', 55, 'existing_claim', '${C.approved}', true from pbx_actual_submissions s`);
    before = await snapshot();
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  const pack = (name: string) => readFileSync(path.resolve(import.meta.dirname, `../../../supabase/manual-sql/round_b_${name}.sql`), "utf8");
  const results = async (name: string) => {
    const out = (await db.seed(pack(name))) as unknown as { rows: Json[] } | { rows: Json[] }[];
    return (Array.isArray(out) ? out.filter((r) => r.rows.length > 0).at(-1)!.rows : out.rows) as Json[];
  };
  const stops = async () => (await results("20_verify_readonly")).filter((r) => r.result !== "OK").map((r) => r.check_name);
  let preserved: Json[];

  it("applies twice (an interrupted run can simply be run again) and changes no existing record", async () => {
    expect((await results("00_preflight_readonly")).map((r) => r.result)).toEqual(["OK", "OK", "OK", "OK"]);
    preserved = await results("05_preservation_readonly");
    await db.applyMigration(MIGRATIONS[0]!);
    await db.applyMigration(MIGRATIONS[0]!);
    for (const m of MIGRATIONS) await db.applyMigration(m);
    for (const m of MIGRATIONS) await db.applyMigration(m);
    expect(await snapshot()).toEqual(before);
    expect(await admin(`select * from expense_items`)).toEqual([]);
    expect(await results("05_preservation_readonly")).toEqual(preserved);
    expect(await stops()).toEqual([]); // every verify row is OK in this install order
  });

  it("a claim already submitted finishes on its original route; the sent run keeps its line; approved money is picked up once", async () => {
    await approve(C.submitted);
    expect((await admin(`select status from reimbursement_claims where id = '${C.submitted}'`))[0]!.status).toBe("approved");
    await generate(RUN.next, 2);
    const next = await admin<{ amount: string }>(`select source_reference_id, amount::text from payroll_export_lines where run_id = '${RUN.next}' order by amount::numeric`);
    expect(next.map((l) => Number(l.amount))).toEqual([33, 55]);
    expect((await admin(`select count(*)::int as n from payroll_export_lines where run_id = '${RUN.sent}'`))[0]!.n).toBe(1);
  });

  it("an old draft is held by the old Submit and is classified line by line with its receipts, without becoming two amounts", async () => {
    await expect(rpc(U.emp, `submit_reimbursement_claim($1)`, [C.draft])).rejects.toThrow(/which job or company/);
    expect((await admin(`select status from reimbursement_claims where id = '${C.draft}'`))[0]!.status).toBe("draft");
    await db.asUserCommit(U.emp, (q) => q(`select * from expense_classify($1, 'internal', null, null)`, [C.draft]));
    const items = await admin<{ amount: string; receipt: string | null; stage: string }>(`select l.amount::text, l.receipt_file_path as receipt, i.stage from expense_items i join reimbursement_claim_lines l using (claim_id) order by l.amount`);
    expect(items.map((i) => [Number(i.amount), Boolean(i.receipt), i.stage])).toEqual([[20, true, "draft"], [30, false, "draft"]]);
    expect((await admin(`select sum(amount)::float8 as s from reimbursement_claim_lines l join reimbursement_claims c on c.id = l.claim_id where c.deleted_at is null and c.status <> 'cancelled'`))[0]!.s).toBe(70 + 55 + 33 + 20 + 30);
    // a second classify (a repeated press or an old tab) changes nothing more
    await db.asUserCommit(U.emp, (q) => q(`select * from expense_classify($1, 'internal', null, null)`, [C.draft])).catch(() => undefined);
    expect(await admin(`select count(*)::int as n from expense_items`)).toEqual([{ n: 2 }]);
  });

  it("the documented withdrawal path changes nothing until confirmed, keeps every record, and can be reversed", async () => {
    // a pending expense on the new route, with its proof
    const item = (await admin<{ claim_id: string; version: number }>(`select i.claim_id, i.version from expense_items i join reimbursement_claim_lines l using (claim_id) where l.receipt_file_path is not null`))[0]!;
    await rpc(U.emp, `expense_submit($1,$2,null)`, [item.claim_id, item.version]);
    const kept = async () => ({ ...(await snapshot()), items: await admin(`select claim_id, stage, version, kind from expense_items order by claim_id`) });
    const before90 = await kept();
    const plain = randomUUID();
    const oldDraft = async (id: string) => claim(id, [[12, null]], false);
    await oldDraft(plain);
    await expect(rpc(U.emp, `submit_reimbursement_claim($1)`, [plain])).rejects.toThrow(/which job or company/);
    const withDraft = await kept();

    // run exactly as shipped: it stops and changes nothing
    await expect(db.seed(pack("90_forward_recovery"))).rejects.toThrow(/Nothing was changed/);
    expect(await stops()).toEqual([]);
    expect(await kept()).toEqual(withDraft);

    const confirmed = pack("90_forward_recovery").replace("constant text := 'NOT CONFIRMED'", "constant text := 'WITHDRAW NEW EXPENSE SCREENS'");
    await db.seed(confirmed);
    expect(await stops()).toEqual(["a new claim must be classified (switch on)"]);
    expect(await kept()).toEqual(withDraft);                                     // the switch is the only change
    await rpc(U.emp, `submit_reimbursement_claim($1)`, [plain]);                 // the older Submit works again
    expect((await admin(`select status from reimbursement_claims where id = '${plain}'`))[0]!.status).toBe("submitted");
    await expect(rpc(U.emp, `submit_reimbursement_claim($1)`, [item.claim_id])).rejects.toThrow(); // an expense cannot be sent down the old route
    await expect(db.seed(confirmed)).rejects.toThrow(/already off/);

    await db.seed(pack("91_restore_classification"));
    expect(await stops()).toEqual([]);
    const after = await kept();
    for (const k of ["items", "payroll", "runs", "accounts", "actuals"] as const) expect(after[k]).toEqual(before90[k]);
    for (const c of before90.claims as Json[]) expect(after.claims).toContainEqual(c);
    for (const l of before90.lines as Json[]) expect(after.lines).toContainEqual(l);
  });
});
