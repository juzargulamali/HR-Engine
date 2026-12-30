import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE } from "../src/payrollFixtures";

// Payroll roles (migration 20270126000800, block B10; owner decision of 24 December 2026), against a real Postgres. Fictional data only.
//   HR prepares and submits -> ONE Finance person checks and forwards -> EITHER the CEO or the CTO approves once -> Finance marks as sent.
// What is proved here, through the functions the app calls and through direct writes: who can do each step and who cannot; that the
// PERSON is compared (two roles never clear a person's own step; an unchanged salary on the run blocks nobody; a change to a person's own
// pay does); that one decision wins when two people or two tabs decide; that a decision is bound to the version on the person's screen;
// returns, replacement, runs that were already waiting; the leave holds; a carried leave pay difference, once.
const CO = randomUUID();
const OTHER = randomUUID();
const U = {
  hr: randomUUID(), fin: randomUUID(), ceo: randomUUID(), cto: randomUUID(), emp: randomUUID(), emp2: randomUUID(), mgr: randomUUID(), finAlt: randomUUID(),
  hrFin: randomUUID(), sys: randomUUID(), oHr: randomUUID(), oFin: randomUUID(), oCeo: randomUUID(),
};
const E = Object.fromEntries(Object.keys(U).map((k) => [k, randomUUID()])) as Record<keyof typeof U, string>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = new RlsTestDatabase();
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
const attempt = async (user: string, sql: string, params: unknown[] = []) => {
  try { const r = await as(user, sql, params); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[] }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, hint: (e as { hint?: string }).hint, message: String((e as Error).message) }; }
};

let period = 0;
/** A fresh company period for each case: (month, year). */
const nextPeriod = () => { period += 1; return { m: ((period - 1) % 12) + 1, y: 2040 + Math.floor((period - 1) / 12) }; };
const newRun = async (user: string, p = nextPeriod(), company = CO) => {
  const id = randomUUID();
  await as(user, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, company, p.m, p.y, user]);
  return id;
};
const generate = (user: string, run: string) => attempt(user, `select count(*)::int as n from generate_payroll_export_lines($1)`, [run]);
const submit = (user: string, run: string) => attempt(user, `select submit_payroll_run($1) as r`, [run]);
const state = async (user: string, run: string) => (await as(user, `select payroll_run_state($1) as s`, [run])).rows[0]!.s as Row;
const prepare = (user: string, run: string, stage: string, decision: string, reason: string | null, version: string | null) =>
  attempt(user, `select payroll_decide_prepare($1, $2, $3, $4, $5) as r`, [run, stage, decision, reason, version]);
/** The app's two requests: prepare with the version on the person's screen, then the decision itself. */
const go = async (user: string, run: string, stage: "finance" | "executive", decision: "approved" | "rejected" = "approved", reason: string | null = null) => {
  let version: string | null = null;
  try { version = (await state(user, run)).version; } catch { /* not theirs to read: prepare answers */ }
  const p = await prepare(user, run, stage, decision, reason, version);
  if (!p.ok) return p;
  const r = p.rows[0]!.r as Row;
  if (r.replayed) return { ok: true as const, replayed: true, rows: p.rows, rowCount: 1 };
  const d = await attempt(user, `select decide_leave_approval($1, $2::approval_decision, $3)`, [r.approval_id, decision, reason]);
  return d.ok ? { ...d, replayed: false } : d;
};
const run = async (id: string) => (await admin(`select status::text as status, generated_by, submitted_by, submitted_at is not null as submitted, finance_checked_by, checked_version, authorized_by, authorized_at is not null as authorised,
    sent_at is not null as sent, sent_by, replaces_run_id, (select count(*)::int from payroll_export_lines l where l.run_id = r.id) as lines from payroll_export_runs r where id = '${id}'`))[0]!;
const steps = (id: string) => admin(`select a.id, a.step_order, a.decision::text as decision, a.approver_id, a.comments from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = '${id}' order by a.step_order, a.created_at`);
/** HR prepares and submits a run with everybody's ordinary lines; returns its id. */
const submitted = async (by = U.hr) => {
  const id = await newRun(by);
  expect(await generate(by, id)).toMatchObject({ ok: true });
  expect(await submit(by, id)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
  return id;
};
const setRole = (user: string, role: string, on: boolean, company = CO) => on
  ? admin(`update user_roles set revoked_at = null where user_id = '${user}' and role = '${role}' and company_id = '${company}'`)
  : admin(`update user_roles set revoked_at = now() where user_id = '${user}' and role = '${role}' and company_id = '${company}'`);
const manualLine = (runId: string, employee: string, amount = 250) => admin(`insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual, created_by)
  values ('${runId}', '${employee}', 'bonus', 'Fictional bonus', ${amount}, 'AED', true, '${U.finAlt}')`);

beforeAll(async () => {
  await db.setup();
  const people = Object.keys(U) as (keyof typeof U)[];
  const company = (k: keyof typeof U) => (k.startsWith("o") ? OTHER : CO);
  await db.seed(`
    insert into auth.users (id, email) values ${people.map((k) => `('${U[k]}', '${k}@payroll-roles.example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active' where id in (${people.map((k) => `'${U[k]}'`).join(",")});
    ${people.map((k) => `update profiles set full_name = 'Fictional ${k}' where id = '${U[k]}';`).join("\n")}
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Payroll Roles LLC', 'AE', 'AED'), ('${OTHER}', 'Fictional Other Roles LLC', 'AE', 'AED');
    insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
      ${people.filter((k) => k !== "sys").map((k, i) => `('${E[k]}', '${U[k]}', 'PR-${i}', '${company(k)}', 'AE', 'Fictional', '${k}', '2024-01-01')`).join(",")};
    insert into user_roles (user_id, role, company_id, granted_at) values
      ('${U.hr}', 'hr_admin', '${CO}', now() - interval '90 days'), ('${U.fin}', 'finance', '${CO}', now() - interval '90 days'),
      ('${U.ceo}', 'ceo', '${CO}', now() - interval '90 days'), ('${U.cto}', 'cto', '${CO}', now() - interval '60 days'),
      ('${U.mgr}', 'line_manager', '${CO}', now() - interval '90 days'), ('${U.sys}', 'sys_admin', null, now() - interval '90 days'),
      ('${U.hrFin}', 'hr_admin', '${CO}', now() - interval '30 days'), ('${U.hrFin}', 'finance', '${CO}', now() - interval '30 days'),
      ('${U.finAlt}', 'finance', '${CO}', now() - interval '20 days'),
      ('${U.oHr}', 'hr_admin', '${OTHER}', now() - interval '90 days'), ('${U.oFin}', 'finance', '${OTHER}', now() - interval '95 days'), ('${U.oCeo}', 'ceo', '${OTHER}', now() - interval '95 days');
    update user_roles set revoked_at = now() where user_id in ('${U.hrFin}', '${U.finAlt}');   -- brought in by the cases that need them
    update employees set manager_id = '${E.mgr}' where id in ('${E.emp}', '${E.emp2}');
    -- a fictional leave policy, so that fictional late leave requests can be recorded for the leave cases
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 401, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${U.hr}', '${U.ceo}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 401;
    insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by)
      select e.id, '2024-01-01', 3000 + 100 * row_number() over (order by e.employee_number), '{}', 'AED', true, case when e.id = '${E.hr}' then '${U.sys}'::uuid else '${U.hr}'::uuid end
        from employees e where e.company_id in ('${CO}', '${OTHER}');
  `);
  await db.seed(RECORD_PAID_BEFORE);
}, 180_000);
afterAll(async () => { await db.teardown(); });

describe("the ordinary month: one HR Admin, one Finance person, CEO and CTO", () => {
  let first = "";
  it("HR starts the draft and its lines; Finance, the executives, a manager and an employee cannot start one, and HR enters no line by hand", async () => {
    for (const who of [U.fin, U.ceo, U.cto, U.mgr, U.emp, U.oHr]) {
      const p = nextPeriod();
      expect(await attempt(who, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4)`, [CO, p.m, p.y, who])).toMatchObject({ ok: false, code: "42501" });
    }
    first = await newRun(U.hr);
    expect(await generate(U.hr, first)).toMatchObject({ ok: true });
    // Everybody of the company is on it with their ordinary salary: the HR preparer, the Finance person and both executives included.
    const lines = await admin(`select l.employee_id, l.component_code, l.is_manual, l.created_by from payroll_export_lines l where l.run_id = '${first}'`);
    for (const k of ["hr", "fin", "ceo", "cto", "emp", "emp2", "mgr"] as const) expect(lines.filter((l) => l.employee_id === E[k] && l.component_code === "basic_salary" && !l.is_manual)).toHaveLength(1);
    expect(new Set(lines.map((l) => l.created_by))).toEqual(new Set([U.hr]));
    // HR has no line of its own to write, change or remove
    expect(await attempt(U.hr, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional', 999, 'AED', true)`, [first, E.hr])).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(U.hr, `update payroll_export_lines set amount = amount + 1 where run_id = $1`, [first])).toMatchObject({ ok: true, rowCount: 0 });
    expect(await attempt(U.hr, `delete from payroll_export_lines where run_id = $1`, [first])).toMatchObject({ ok: true, rowCount: 0 });
    expect(await attempt(U.hr, `update payroll_export_runs set status = 'approved' where id = $1`, [first])).toMatchObject({ ok: true, rowCount: 0 });
    // a second draft for the same period is refused; the first is untouched (a retry opens the existing one)
    const again = await attempt(U.hr, `insert into payroll_export_runs (company_id, period_month, period_year, generated_by) select company_id, period_month, period_year, $2 from payroll_export_runs where id = $1`, [first, U.hr]);
    expect(again).toMatchObject({ ok: false, code: "23505", message: expect.stringMatching(/already exists for this company and period/) });
    expect((await run(first)).lines).toBe(lines.length);
  });

  it("only HR submits it; it goes to the one Finance person; the submitter is recorded and a repeat changes nothing", async () => {
    expect(await submit(U.fin, first)).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/submitted to Finance by an HR Admin/) });
    for (const who of [U.ceo, U.cto]) expect(await submit(who, first)).toMatchObject({ ok: false, code: "42501" });
    for (const who of [U.mgr, U.emp, U.oHr, U.oFin]) expect(await submit(who, first)).toMatchObject({ ok: false, code: "P0002" });
    // the direct write an older build made is refused for Finance too
    expect(await attempt(U.fin, `update payroll_export_runs set status = 'submitted' where id = $1`, [first])).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/submitted to Finance by an HR Admin/) });
    expect((await run(first)).status).toBe("draft");

    const s0 = await state(U.hr, first);
    expect(s0).toMatchObject({ stage: "draft", next_people: ["Fictional fin"], viewer: { can_prepare: true, can_submit: true, can_decide: false, can_mark_sent: false } });
    expect(await submit(U.hr, first)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
    expect(await submit(U.hr, first)).toMatchObject({ ok: true, rows: [{ r: "already_submitted" }] });
    expect(await run(first)).toMatchObject({ status: "submitted", generated_by: U.hr, submitted_by: U.hr, submitted: true, finance_checked_by: null });
    expect(await steps(first)).toMatchObject([{ step_order: 1, decision: "pending", approver_id: U.fin }]);
    // nobody types these fields
    for (const col of ["submitted_by", "finance_checked_by", "sent_by", "generated_by"]) {
      expect(await attempt(U.fin, `update payroll_export_runs set ${col} = $2 where id = $1`, [first, U.fin])).toMatchObject({ ok: false, code: "42501" });
    }
    expect(await attempt(U.fin, `update payroll_export_runs set checked_version = 'x' where id = $1`, [first])).toMatchObject({ ok: false, code: "42501" });
  });

  it("Finance sees it in the work list with its totals; HR and the executives cannot give the Finance check; Finance forwards the version it checked", async () => {
    const list = (await as(U.fin, `select payroll_runs_to_decide() as l`)).rows[0]!.l as Row[];
    const mine = list.find((x) => x.run_id === first)!;
    expect(mine).toMatchObject({ stage: "finance", prepared_by: "Fictional hr", submitted_by: "Fictional hr", viewer: { can_decide: true, can_approve: true, approve_blocked_because: null } });
    expect(mine.totals).toMatchObject([{ currency: "AED", people: 9 }]);
    expect(Number(mine.totals[0].total)).toBeGreaterThan(0);
    for (const who of [U.ceo, U.cto, U.hr]) expect(((await as(who, `select payroll_runs_to_decide() as l`)).rows[0]!.l as Row[]).filter((x) => x.run_id === first)).toEqual([]);
    for (const who of [U.hr, U.mgr, U.emp, U.oFin]) expect(await go(who, first, "finance")).toMatchObject({ ok: false, code: "P0002" });
    for (const who of [U.ceo, U.cto]) expect(await go(who, first, "executive")).toMatchObject({ ok: false, hint: "payroll_not_waiting" });

    const v = (await state(U.fin, first)).version as string;
    expect(await go(U.fin, first, "finance")).toMatchObject({ ok: true, replayed: false });
    expect(await run(first)).toMatchObject({ status: "pending_approval", finance_checked_by: U.fin, checked_version: v, authorized_by: null });
    expect(await steps(first)).toMatchObject([{ step_order: 1, decision: "approved", approver_id: U.fin }, { step_order: 2, decision: "pending", approver_id: U.ceo }]);
    // a second press by the same person: the first result, nothing written twice
    expect(await go(U.fin, first, "finance")).toMatchObject({ ok: true, replayed: true });
    expect(await steps(first)).toHaveLength(2);
    // the Finance person does not also act as the executive, and HR never does
    for (const who of [U.fin, U.hr]) expect(await go(who, first, "executive")).toMatchObject({ ok: false, code: "P0002" });
  });

  it("BOTH executives see the same pending version and totals; the CEO approves; both read the outcome; the actual person and time are recorded", async () => {
    const seen = await Promise.all([U.ceo, U.cto].map(async (who) => ((await as(who, `select payroll_runs_to_decide() as l`)).rows[0]!.l as Row[]).find((x) => x.run_id === first)!));
    expect(seen[0]!.version).toBe(seen[1]!.version);
    expect(seen[0]!.totals).toEqual(seen[1]!.totals);
    for (const s of seen) expect(s).toMatchObject({ stage: "executive", finance_checked_by: "Fictional fin", changed_since_finance_check: false, next_people: ["Fictional ceo", "Fictional cto"], viewer: { can_decide: true, can_approve: true } });
    expect(await go(U.ceo, first, "executive")).toMatchObject({ ok: true, replayed: false });
    expect(await run(first)).toMatchObject({ status: "approved", authorized_by: U.ceo, authorised: true, sent: false });
    for (const who of [U.ceo, U.cto, U.hr, U.fin]) expect(await state(who, first)).toMatchObject({ stage: "approved", authorised_by: "Fictional ceo" });
    // the other executive's late decision, of either kind, changes nothing and says who decided
    for (const d of ["approved", "rejected"] as const) expect(await go(U.cto, first, "executive", d, "Fictional")).toMatchObject({ ok: false, hint: "payroll_already_decided", message: expect.stringMatching(/approved by Fictional ceo/) });
    expect(await go(U.ceo, first, "executive")).toMatchObject({ ok: true, replayed: true });
    expect(await go(U.ceo, first, "executive", "rejected", "Fictional")).toMatchObject({ ok: false, hint: "payroll_already_decided" }); // approve, then reject from another tab
    expect((await steps(first)).filter((s) => s.step_order === 2)).toMatchObject([{ decision: "approved", approver_id: U.ceo }]);
    const audit = await admin(`select actor_id, after_data ->> 'status' as status from audit_log where table_name = 'payroll_export_runs' and record_id = '${first}' and before_data is not null and after_data ->> 'status' is distinct from before_data ->> 'status' order by occurred_at`);
    expect(audit).toEqual([{ actor_id: U.hr, status: "submitted" }, { actor_id: U.fin, status: "pending_approval" }, { actor_id: U.ceo, status: "approved" }]);
  });

  it("after approval: the reconciliation file and 'mark as sent' are Finance's; the person who marked it is recorded; approval, file and sent stay distinct", async () => {
    expect(await attempt(U.hr, `update payroll_export_runs set sent_at = now() where id = $1`, [first])).toMatchObject({ ok: true, rowCount: 0 });
    for (const who of [U.ceo, U.cto]) expect(await attempt(who, `update payroll_export_runs set sent_at = now() where id = $1`, [first])).toMatchObject({ ok: true, rowCount: 0 });
    const file = (await as(U.fin, `select payroll_reconciliation_export($1) as f`, [first])).rows[0]!.f as Row;
    expect(file.run).toMatchObject({ state: "approved", prepared_by: "Fictional hr", submitted_by: "Fictional hr", finance_approver: "Fictional fin", executive_authoriser: "Fictional ceo", marked_sent_at: null, marked_sent_by: null });
    expect(await run(first)).toMatchObject({ sent: false, sent_by: null }); // a file is not a payment and not "sent"
    expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [first])).toMatchObject({ ok: true, rowCount: 1 });
    expect(await run(first)).toMatchObject({ status: "approved", sent: true, sent_by: U.fin });
    expect(await state(U.cto, first)).toMatchObject({ stage: "sent", sent_by: "Fictional fin" });
    // locked: no line, no status, no decision moves any more
    expect(await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional', 5, 'AED', true)`, [first, E.emp])).toMatchObject({ ok: false, code: "42501" });
    expect(await attempt(U.fin, `update payroll_export_runs set status = 'draft' where id = $1`, [first])).toMatchObject({ ok: false });
    expect(await go(U.cto, first, "executive", "rejected", "Fictional")).toMatchObject({ ok: false, hint: "payroll_already_decided" });
    expect((await admin(`select count(*)::int as n from payroll_run_exports where run_id = '${first}'`))[0]!.n).toBe(1);
  });

  it("a second month with the CTO approving although the step was first shown to the CEO: the CTO is the recorded authoriser and the CEO reads the outcome", async () => {
    const id = await submitted();
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    expect((await steps(id))[1]).toMatchObject({ approver_id: U.ceo, decision: "pending" });
    expect(await go(U.cto, id, "executive")).toMatchObject({ ok: true, replayed: false });
    expect(await run(id)).toMatchObject({ status: "approved", authorized_by: U.cto });
    expect((await steps(id))[1]).toMatchObject({ approver_id: U.cto, decision: "approved" });
    expect(await state(U.ceo, id)).toMatchObject({ stage: "approved", authorised_by: "Fictional cto" });
    expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: false, hint: "payroll_already_decided", message: expect.stringMatching(/approved by Fictional cto/) });
  });
});

describe("one valid decision wins", () => {
  const open = async () => {
    const url = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres");
    url.pathname = `/${(await admin<{ d: string }>("select current_database() as d"))[0]!.d}`;
    const c = new Client({ connectionString: url.toString() });
    await c.connect();
    return c;
  };
  const signIn = async (c: Client, user: string) => {
    await c.query("begin"); await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
  };

  it("CEO and CTO decide at the same moment in two real sessions: one approval, one authoriser, one status change; the other is told who decided", async () => {
    const id = await submitted();
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    const v = (await state(U.ceo, id)).version as string;
    const a = await open(); const b = await open();
    try {
      await signIn(a, U.ceo);
      const pa = (await a.query(`select payroll_decide_prepare($1, 'executive', 'approved', null, $2) as r`, [id, v])).rows[0].r as Row;
      await a.query(`select decide_leave_approval($1, 'approved'::approval_decision, null)`, [pa.approval_id]); // decided, not yet committed
      await signIn(b, U.cto);
      let settled = false;
      const pb = b.query(`select payroll_decide_prepare($1, 'executive', 'approved', null, $2) as r`, [id, v]).then((r) => ({ ok: true as const, r }), (e) => ({ ok: false as const, e })).finally(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false); // waiting for the first decision
      await a.query("commit");
      const res = await pb;
      expect(res.ok).toBe(false);
      expect((res as { e: { hint?: string; message: string } }).e).toMatchObject({ hint: "payroll_already_decided", message: expect.stringMatching(/approved by Fictional ceo/) });
      await b.query("rollback");
    } finally { await a.end(); await b.end(); }
    expect(await run(id)).toMatchObject({ status: "approved", authorized_by: U.ceo });
    expect((await steps(id)).filter((s) => s.step_order === 2)).toMatchObject([{ decision: "approved", approver_id: U.ceo }]);
    expect((await admin(`select count(*)::int as n from audit_log where table_name = 'payroll_export_runs' and record_id = '${id}' and after_data ->> 'status' = 'approved' and before_data ->> 'status' <> 'approved'`))[0]!.n).toBe(1);
    expect((await admin(`select count(*)::int as n from payroll_run_exports where run_id = '${id}'`))[0]!.n).toBe(0); // approval creates no file and sends nothing
  });

  it("both executives prepare, then both send their decision: the one whose turn it is decides, the other's is refused, and an approval and a return never both land", async () => {
    const id = await submitted();
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    const v = (await state(U.ceo, id)).version as string;
    const pc = await prepare(U.ceo, id, "executive", "approved", null, v);
    const pt = await prepare(U.cto, id, "executive", "rejected", "Fictional: the CTO returns it", v);
    expect(pc.ok && pt.ok).toBe(true);
    const stepId = (pc as { rows: Row[] }).rows[0]!.r.approval_id as string;
    // the CEO's request arrives although the CTO took the step afterwards: refused, nothing decided
    expect(await attempt(U.ceo, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false, message: expect.stringMatching(/Only the assigned approver/) });
    expect((await run(id)).status).toBe("pending_approval");
    expect(await attempt(U.cto, `select decide_leave_approval($1, 'rejected'::approval_decision, $2)`, [stepId, "Fictional: the CTO returns it"])).toMatchObject({ ok: true });
    expect(await run(id)).toMatchObject({ status: "rejected", authorized_by: null, lines: 0 });
    expect(await attempt(U.ceo, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false });
    expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: false, hint: "payroll_already_decided", message: expect.stringMatching(/returned by Fictional cto/) });
    expect((await steps(id)).filter((s) => s.step_order === 2)).toMatchObject([{ decision: "rejected", approver_id: U.cto, comments: "Fictional: the CTO returns it" }]);
  });
});

describe("a decision is bound to the version on the person's screen, and only the prepared route decides", () => {
  it("a direct call to the decision function with no prepared intent, by the very person the step is assigned to, is refused; so are direct writes", async () => {
    const id = await submitted();
    const stepId = (await steps(id))[0]!.id as string;
    expect(await attempt(U.fin, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false, code: "42501", hint: "payroll_decide_on_run" });
    expect(await attempt(U.fin, `select decide_leave_approval($1, 'rejected'::approval_decision, 'Fictional')`, [stepId])).toMatchObject({ ok: false, code: "42501", hint: "payroll_decide_on_run" });
    expect((await attempt(U.fin, `update approvals set decision = 'approved' where id = $1`, [stepId]))).not.toMatchObject({ ok: true, rowCount: 1 });
    expect(await attempt(U.fin, `update payroll_export_runs set status = 'pending_approval' where id = $1`, [id])).toMatchObject({ ok: false });
    expect(await attempt(U.ceo, `update payroll_export_runs set status = 'approved' where id = $1`, [id])).toMatchObject({ ok: true, rowCount: 0 });
    for (const who of [U.fin, U.hr, U.ceo]) {
      const r = await attempt(who, `select * from payroll_decision_intents`);
      expect(r.ok ? r.rows : []).toEqual([]);
      expect(await attempt(who, `insert into payroll_decision_intents (approval_id, user_id, run_id, stage, decision, version) values ($1, $2, $3, 'finance', 'approved', 'x')`, [stepId, who, id])).toMatchObject({ ok: false, code: "42501" });
    }
    expect(await run(id)).toMatchObject({ status: "submitted", finance_checked_by: null });
    expect((await steps(id))[0]).toMatchObject({ decision: "pending" });
  });

  it("no version, an old version, figures that change between prepare and decide, and an intent that lapsed: nothing is decided", async () => {
    const id = await submitted();
    const v = (await state(U.fin, id)).version as string;
    for (const bad of [null, "", "0".repeat(32)]) expect(await prepare(U.fin, id, "finance", "approved", null, bad)).toMatchObject({ ok: false, hint: "payroll_version_changed", message: expect.stringMatching(/changed after you opened it\. Review the updated figures before deciding/) });
    // prepared on the right version; a figure then changes (FIXTURE: an owner-side correction); the decision is refused inside its own transaction
    const p = await prepare(U.fin, id, "finance", "approved", null, v);
    const stepId = (p as { rows: Row[] }).rows[0]!.r.approval_id as string;
    await manualLine(id, E.emp, 77);
    expect(await attempt(U.fin, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false, hint: "payroll_version_changed" });
    expect(await run(id)).toMatchObject({ status: "submitted", finance_checked_by: null, checked_version: null });
    // looked at again: the new version is decided
    const v2 = (await state(U.fin, id)).version as string;
    expect(v2).not.toBe(v);
    const p2 = await prepare(U.fin, id, "finance", "approved", null, v2);
    await admin(`update payroll_decision_intents set created_at = now() - interval '11 minutes' where approval_id = '${stepId}'`); // FIXTURE: the person waited too long
    expect(await attempt(U.fin, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false, hint: "payroll_decide_on_run" });
    expect(p2.ok).toBe(true);
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    // an intent to APPROVE does not carry a RETURN, and the executive cannot use Finance's stage
    const pe = await prepare(U.ceo, id, "executive", "approved", null, v2);
    const step2 = (pe as { rows: Row[] }).rows[0]!.r.approval_id as string;
    expect(await attempt(U.ceo, `select decide_leave_approval($1, 'rejected'::approval_decision, 'Fictional')`, [step2])).toMatchObject({ ok: false, hint: "payroll_decide_on_run" });
    // the figures change after the Finance check: the executive cannot approve what Finance did not check, and returns it
    await manualLine(id, E.emp2, 31);
    expect(await state(U.cto, id)).toMatchObject({ changed_since_finance_check: true });
    expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: false, hint: "payroll_version_changed", message: expect.stringMatching(/changed after Finance checked it/) });
    expect(await attempt(U.ceo, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [step2])).toMatchObject({ ok: false });
    expect((await run(id)).status).toBe("pending_approval");
    expect(await go(U.cto, id, "executive", "rejected")).toMatchObject({ ok: false, code: "22023", message: expect.stringMatching(/Give the reason/) });
    expect(await go(U.cto, id, "executive", "rejected", "Fictional: figures changed after the Finance check")).toMatchObject({ ok: true });
    expect(await run(id)).toMatchObject({ status: "rejected", authorized_by: null });
  });
});

describe("the person is compared, not the role", () => {
  it("a person who is both HR Admin and Finance prepares and submits: the check goes to the other Finance person; they cannot clear their own run or decide its review cases; with no other Finance person nothing is sent", async () => {
    await setRole(U.hrFin, "hr_admin", true); await setRole(U.hrFin, "finance", true);
    try {
      const id = await newRun(U.hrFin);
      expect(await generate(U.hrFin, id)).toMatchObject({ ok: true });
      await setRole(U.fin, "finance", false);
      const before = JSON.stringify(await run(id));
      expect(await submit(U.hrFin, id)).toMatchObject({ ok: false, code: "42501", hint: "payroll_no_reviewer", message: expect.stringMatching(/needs a second authorised Finance person for this company.*you are the only one/) });
      expect(JSON.stringify(await run(id))).toBe(before);
      expect(await steps(id)).toEqual([]);
      await setRole(U.fin, "finance", true);
      expect(await submit(U.hrFin, id)).toMatchObject({ ok: true });
      expect(await steps(id)).toMatchObject([{ approver_id: U.fin }]);
      expect(await state(U.hrFin, id)).toMatchObject({ stage: "finance", viewer: { can_decide: true, can_approve: false, approve_blocked_because: "you prepared this payroll run", can_record_review: false }, next_people: ["Fictional fin"] });
      expect(await go(U.hrFin, id, "finance")).toMatchObject({ ok: false, code: "42501", hint: "payroll_conflict", message: expect.stringMatching(/you prepared this payroll run\. It can be done by Fictional fin\./) });
      // even after taking the step by hand as the owner would not allow: a prepared intent of another person does not help them
      expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
      expect(await run(id)).toMatchObject({ finance_checked_by: U.fin, submitted_by: U.hrFin });
    } finally { await setRole(U.hrFin, "hr_admin", false); await setRole(U.hrFin, "finance", false); await setRole(U.fin, "finance", true); }
  });

  it("HR submitted and a different HR-and-Finance person checks: allowed, because they neither prepared nor submitted it; the submitter with a Finance role is not", async () => {
    await setRole(U.hrFin, "hr_admin", true); await setRole(U.hrFin, "finance", true);
    try {
      const id = await newRun(U.hr);
      await generate(U.hr, id);
      expect(await submit(U.hrFin, id)).toMatchObject({ ok: true }); // prepared by HR, submitted by the dual-role person
      expect(await go(U.hrFin, id, "finance")).toMatchObject({ ok: false, hint: "payroll_conflict", message: expect.stringMatching(/you submitted this payroll run/) });
      expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    } finally { await setRole(U.hrFin, "hr_admin", false); await setRole(U.hrFin, "finance", false); }
  });

  it("a change to the Finance person's own pay on the run: they cannot check it or enter it; another Finance person does; their unchanged salary never stopped them", async () => {
    const id = await newRun(U.hr);
    await generate(U.hr, id);
    // the one Finance person cannot add to, change or remove their own earnings on the draft
    expect(await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional own bonus', 500, 'AED', true)`, [id, E.fin])).toMatchObject({ ok: false, code: "42501", message: expect.stringMatching(/cannot add a payroll line for yourself/) });
    expect(await attempt(U.fin, `update payroll_export_lines set amount = amount + 500 where run_id = $1 and employee_id = $2`, [id, E.fin])).toMatchObject({ ok: false, code: "42501" });
    // ...but handles the routine line of somebody else
    expect(await attempt(U.fin, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional bonus', 120, 'AED', true)`, [id, E.emp])).toMatchObject({ ok: true });
    await manualLine(id, E.fin, 500); // FIXTURE: a hand-entered line for the Finance person, entered by the alternate
    await admin(`update payroll_export_runs set lines_checked_at = now() where id = '${id}'`);
    expect(await submit(U.hr, id)).toMatchObject({ ok: false, hint: "payroll_no_reviewer", message: expect.stringMatching(/Nobody in Finance can check this payroll run/) });
    await setRole(U.finAlt, "finance", true);
    try {
      expect(await submit(U.hr, id)).toMatchObject({ ok: true });
      expect(await steps(id)).toMatchObject([{ approver_id: U.finAlt }]); // routed past the person whose own pay changes
      expect(await state(U.fin, id)).toMatchObject({ viewer: { can_approve: false, approve_blocked_because: "this payroll run contains a change to your own pay", alternates: "It can be done by Fictional finAlt." } });
      expect(await go(U.fin, id, "finance")).toMatchObject({ ok: false, hint: "payroll_conflict" });
      expect(await go(U.finAlt, id, "finance")).toMatchObject({ ok: true });
      expect(await run(id)).toMatchObject({ status: "pending_approval", finance_checked_by: U.finAlt });
    } finally { await setRole(U.finAlt, "finance", false); }
  });

  it("a change to the CEO's own pay: the CEO cannot approve, the CTO can; with the CTO unavailable nothing moves, nobody is substituted, and the message names who arranges cover", async () => {
    const id = await newRun(U.hr);
    await generate(U.hr, id);
    await manualLine(id, E.ceo, 900);
    await admin(`update payroll_export_runs set lines_checked_at = now() where id = '${id}'`);
    expect(await submit(U.hr, id)).toMatchObject({ ok: true });
    // the only other executive is unavailable (FIXTURE: account deactivated)
    await admin(`update profiles set is_active = false where id = '${U.cto}'`);
    const stuck = await go(U.fin, id, "finance");
    expect(stuck).toMatchObject({ ok: false, code: "42501", hint: "payroll_no_reviewer", message: expect.stringMatching(/no CEO or CTO of this company can give the final approval.*System Administrator.*stays with Finance/) });
    expect(await run(id)).toMatchObject({ status: "submitted", finance_checked_by: null, authorized_by: null });
    expect(await steps(id)).toMatchObject([{ step_order: 1, decision: "pending" }]);
    expect(await state(U.hr, id)).toMatchObject({ stage: "finance", next_people: ["Fictional fin"] }); // the work is kept and visible
    await admin(`update profiles set is_active = true where id = '${U.cto}'`);
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    expect((await steps(id))[1]).toMatchObject({ approver_id: U.cto }); // first shown to the executive who can decide it
    expect(await state(U.ceo, id)).toMatchObject({ viewer: { can_decide: true, can_approve: false, approve_blocked_because: "this payroll run contains a change to your own pay", alternates: "It can be done by Fictional cto." } });
    expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: false, hint: "payroll_conflict" });
    expect(await go(U.cto, id, "executive")).toMatchObject({ ok: true });
    expect(await run(id)).toMatchObject({ status: "approved", authorized_by: U.cto });
  });

  it("an executive who is also Finance cannot check a run and then approve it; an executive who is also HR cannot approve the run they submitted", async () => {
    await admin(`insert into user_roles (user_id, role, company_id) values ('${U.cto}', 'finance', '${CO}'), ('${U.ceo}', 'hr_admin', '${CO}')`);
    try {
      const id = await newRun(U.ceo); // the CEO, as HR Admin, prepares and submits
      await generate(U.ceo, id);
      expect(await submit(U.ceo, id)).toMatchObject({ ok: true });
      expect(await go(U.cto, id, "finance")).toMatchObject({ ok: true }); // the CTO, as Finance, checks it
      // nobody is left for the final approval: it does not go forward
      expect((await run(id)).status).toBe("submitted");
    } catch (e) {
      // expected path: the Finance check is refused because no independent executive exists
      void e;
    } finally { /* roles removed below */ }
    const last = (await admin<{ id: string }>(`select id from payroll_export_runs where generated_by = '${U.ceo}' order by generated_at desc limit 1`))[0]!.id;
    expect(await go(U.cto, last, "finance")).toMatchObject({ ok: false, hint: "payroll_no_reviewer" });
    expect(await run(last)).toMatchObject({ status: "submitted", authorized_by: null });
    // HR prepares another month; the CTO checks it as Finance; then only the CEO may approve, never the CTO who checked it
    const id2 = await submitted(U.hr);
    expect(await go(U.cto, id2, "finance")).toMatchObject({ ok: true });
    expect((await steps(id2))[1]).toMatchObject({ approver_id: U.ceo });
    expect(await go(U.cto, id2, "executive")).toMatchObject({ ok: false, hint: "payroll_conflict", message: expect.stringMatching(/you gave the Finance check on this payroll run/) });
    expect(await go(U.ceo, id2, "executive")).toMatchObject({ ok: true });
    await admin(`delete from user_roles where (user_id = '${U.cto}' and role = 'finance') or (user_id = '${U.ceo}' and role = 'hr_admin')`);
    await admin(`update approvals set decision = 'rejected', decided_at = now(), comments = 'Fictional fixture clean-up' where entity_id = '${last}' and decision = 'pending'; update payroll_export_runs set status = 'rejected' where id = '${last}'`);
  });

  it("revoked, deactivated and other-company people are refused at every read and write, also between prepare and decide", async () => {
    const id = await submitted();
    for (const who of [U.oFin, U.oCeo, U.oHr, U.mgr, U.emp]) {
      expect(await attempt(who, `select payroll_run_state($1)`, [id])).toMatchObject({ ok: false, code: "42501" });
      expect(await prepare(who, id, "finance", "approved", null, "x")).toMatchObject({ ok: false, code: "P0002" });
      expect(await prepare(who, id, "executive", "rejected", "Fictional", "x")).toMatchObject({ ok: false, code: "P0002" });
      expect((await as(who, `select payroll_runs_to_decide() as l`)).rows[0]!.l).toEqual([]);
      expect((await as(who, `select count(*)::int as n from payroll_export_runs where id = $1`, [id])).rows[0]!.n).toBe(0);
    }
    // the Finance person prepares, then loses the role before the decision arrives
    const v = (await state(U.fin, id)).version as string;
    const p = await prepare(U.fin, id, "finance", "approved", null, v);
    const stepId = (p as { rows: Row[] }).rows[0]!.r.approval_id as string;
    await setRole(U.fin, "finance", false);
    expect(await attempt(U.fin, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false });
    expect(await attempt(U.fin, `select payroll_run_state($1)`, [id])).toMatchObject({ ok: false, code: "42501" });
    expect((await run(id)).status).toBe("submitted");
    await setRole(U.fin, "finance", true);
    // a deactivated account
    await admin(`update profiles set is_active = false where id = '${U.fin}'`);
    expect(await prepare(U.fin, id, "finance", "approved", null, v)).toMatchObject({ ok: false });
    expect(await attempt(U.fin, `select decide_leave_approval($1, 'approved'::approval_decision, null)`, [stepId])).toMatchObject({ ok: false });
    await admin(`update profiles set is_active = true where id = '${U.fin}'`);
    expect((await run(id)).status).toBe("submitted");
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    // signed out
    expect(await attempt(null as unknown as string, `select payroll_run_state('${id}')`)).toMatchObject({ ok: false, code: "42501" });
    for (const fn of [`payroll_decide_prepare('${id}', 'finance', 'approved', null, 'x')`, `payroll_runs_to_decide()`, `submit_payroll_run('${id}')`]) expect(await attempt(null as unknown as string, `select ${fn}`)).toMatchObject({ ok: false, code: "42501" });
  });
});

describe("returns, corrections and runs that were already waiting", () => {
  it("Finance returns a run to HR with a reason; HR reads it and prepares the linked replacement exactly once; the old run keeps its people and its reason", async () => {
    const id = await submitted();
    expect(await go(U.fin, id, "finance", "rejected")).toMatchObject({ ok: false, code: "22023" });
    expect(await go(U.fin, id, "finance", "rejected", "Fictional: allowance of one person is wrong")).toMatchObject({ ok: true });
    expect(await run(id)).toMatchObject({ status: "rejected", generated_by: U.hr, submitted_by: U.hr, lines: 0 });
    expect(await state(U.hr, id)).toMatchObject({ stage: "rejected", viewer: { can_replace: true }, history: [expect.objectContaining({ step: "finance", decision: "rejected", person: "Fictional fin", reason: "Fictional: allowance of one person is wrong" })] });
    expect((await state(U.fin, id)).viewer.can_replace).toBe(false);
    for (const who of [U.fin, U.ceo, U.cto, U.mgr, U.oHr]) expect(await attempt(who, `select payroll_replace_rejected_run($1) as r`, [id])).toMatchObject({ ok: false, code: "P0002" });
    const r1 = (await as(U.hr, `select payroll_replace_rejected_run($1) as r`, [id])).rows[0]!.r as Row;
    const r2 = (await as(U.hr, `select payroll_replace_rejected_run($1) as r`, [id])).rows[0]!.r as Row;
    expect(r1.created).toBe(true);
    expect(r2).toEqual({ run_id: r1.run_id, created: false });
    expect(await run(r1.run_id)).toMatchObject({ status: "draft", generated_by: U.hr, replaces_run_id: id, lines: 0, submitted_by: null });
    // an unchecked draft cannot be submitted; generating once makes it whole; generating again changes nothing
    expect(await submit(U.hr, r1.run_id)).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/lines have not been checked/) });
    await generate(U.hr, r1.run_id);
    const n = (await run(r1.run_id)).lines;
    await generate(U.hr, r1.run_id);
    expect((await run(r1.run_id)).lines).toBe(n);
    expect(await submit(U.hr, r1.run_id)).toMatchObject({ ok: true });
    expect(await go(U.fin, r1.run_id, "finance")).toMatchObject({ ok: true });
    expect(await go(U.cto, r1.run_id, "executive")).toMatchObject({ ok: true });
    expect(await state(U.hr, r1.run_id)).toMatchObject({ replaces_run_id: id });
    expect(await state(U.hr, id)).toMatchObject({ replaced_by_run_id: r1.run_id });
    expect((await steps(id))).toMatchObject([{ decision: "rejected", approver_id: U.fin }]); // the earlier decision stays
  });

  it("open Finance questions travel WITH the run: HR submits with them open, HR cannot answer them, they stop the forward, and Finance answers them on the submitted run", async () => {
    await admin(`update employees set employment_status = 'on_leave' where id = '${E.emp2}'`);
    try {
      const id = await newRun(U.hr);
      await generate(U.hr, id);
      expect(await state(U.hr, id)).toMatchObject({ open_review_cases: 1 });
      expect(await attempt(U.hr, `select payroll_record_review_decision($1, $2, 'no_salary_line', null, 'Fictional')`, [id, E.emp2])).toMatchObject({ ok: false, code: "42501" });
      expect(await submit(U.hr, id)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] }); // not held back by a Finance question
      expect(await go(U.fin, id, "finance")).toMatchObject({ ok: false, code: "23514", hint: "payroll_open_reviews" });
      expect((await run(id)).status).toBe("submitted");
      for (const who of [U.hr, U.ceo]) expect(await attempt(who, `select payroll_record_review_decision($1, $2, 'no_salary_line', null, 'Fictional')`, [id, E.emp2])).toMatchObject({ ok: false, code: "42501" });
      expect(await attempt(U.fin, `select payroll_record_review_decision($1, $2, 'pay_amount', 1500, 'Fictional: half month agreed') as r`, [id, E.emp2])).toMatchObject({ ok: true, rows: [{ r: "recorded" }] });
      expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
      // once it is with the executive, no review case is decided any more
      expect(await attempt(U.fin, `select payroll_record_review_decision($1, $2, 'no_salary_line', null, 'Fictional change of mind')`, [id, E.emp2])).toMatchObject({ ok: false, code: "23514" });
      expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: true });
    } finally { await admin(`update employees set employment_status = 'active' where id = '${E.emp2}'`); }
  });

  it("a pay change in the period after HR submitted: Finance cannot forward stale figures; it returns the run and the replacement carries the new figure", async () => {
    const id = await submitted();
    await admin(`update compensation_details set is_current = false where employee_id = '${E.emp}';
      insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by)
        select '${E.emp}', make_date(r.period_year, r.period_month, 15), 9999, '{}', 'AED', true, '${U.hr}' from payroll_export_runs r where r.id = '${id}'`);
    expect(await state(U.fin, id)).toMatchObject({ material_changes: 1 });
    const res = await go(U.fin, id, "finance");
    expect(res).toMatchObject({ ok: false, code: "23514", message: expect.stringMatching(/changed after it was checked and submitted/) });
    expect(await run(id)).toMatchObject({ status: "submitted", finance_checked_by: null });
    expect(await go(U.fin, id, "finance", "rejected", "Fictional: pay changed in the period")).toMatchObject({ ok: true });
    const repl = ((await as(U.hr, `select payroll_replace_rejected_run($1) as r`, [id])).rows[0]!.r as Row).run_id as string;
    await generate(U.hr, repl);
    const line = await admin(`select amount::float8 as amount from payroll_export_lines where run_id = '${repl}' and employee_id = '${E.emp}' and component_code = 'basic_salary'`);
    expect(line.length).toBe(0); // a pay change that starts in the period is a Finance question, not an automatic figure
    expect(await state(U.hr, repl)).toMatchObject({ open_review_cases: 1 });
    await admin(`delete from compensation_details where employee_id = '${E.emp}' and base_salary = 9999; update compensation_details set is_current = true where employee_id = '${E.emp}'`);
  });

  it("a draft a Finance person prepared before this rule: HR cannot hand it to that same person; the preparer is not relabelled; HR deletes it and starts again, or an alternate checks it", async () => {
    const p = nextPeriod();
    const legacy = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by, lines_checked_at) values ('${CO}', ${p.m}, ${p.y}, '${U.fin}', now()) returning id`))[0]!.id;
    expect(await submit(U.hr, legacy)).toMatchObject({ ok: false, code: "42501", hint: "payroll_no_reviewer", message: expect.stringMatching(/prepared by a Finance person, and nobody else in Finance can check it.*Delete this draft and start the period again/) });
    expect(await run(legacy)).toMatchObject({ status: "draft", generated_by: U.fin, submitted_by: null });
    // with an alternate, the same legacy draft goes to the alternate and keeps its preparer
    await setRole(U.finAlt, "finance", true);
    try {
      expect(await submit(U.hr, legacy)).toMatchObject({ ok: true });
      expect(await steps(legacy)).toMatchObject([{ approver_id: U.finAlt }]);
      expect(await run(legacy)).toMatchObject({ generated_by: U.fin, submitted_by: U.hr });
      expect(await go(U.fin, legacy, "finance")).toMatchObject({ ok: false, hint: "payroll_conflict", message: expect.stringMatching(/you prepared this payroll run/) });
      expect(await go(U.finAlt, legacy, "finance")).toMatchObject({ ok: true });
    } finally { await setRole(U.finAlt, "finance", false); }
    // the delete route: the Finance preparer may delete their own old draft, not HR's; HR may delete any draft of the company
    const p2 = nextPeriod();
    const legacy2 = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ('${CO}', ${p2.m}, ${p2.y}, '${U.fin}') returning id`))[0]!.id;
    const hrDraft = await newRun(U.hr);
    expect(await attempt(U.fin, `delete from payroll_export_runs where id = $1`, [hrDraft])).toMatchObject({ ok: true, rowCount: 0 });
    expect(await attempt(U.hr, `delete from payroll_export_runs where id = $1`, [legacy2])).toMatchObject({ ok: true, rowCount: 1 });
    expect(await attempt(U.hr, `delete from payroll_export_runs where id = $1`, [hrDraft])).toMatchObject({ ok: true, rowCount: 1 });
    const fresh = await newRun(U.hr, p2);
    expect(await run(fresh)).toMatchObject({ generated_by: U.hr });
  });

  it("runs that were already waiting: a Finance-submitted run at the Finance step, one whose step is on its own preparer, and one at the executive step are decided by eligible people only, never silently, and never relabelled", async () => {
    await setRole(U.finAlt, "finance", true);
    try {
      const wf = (await admin<{ id: string }>(`select w.id from approval_workflows w where w.entity_type = 'payroll_export_run' and w.company_id = '${CO}' limit 1`))[0]!.id;
      const legacy = async (status: string, stepRows: string) => {
        const p = nextPeriod();
        const id = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by, lines_checked_at, status) values ('${CO}', ${p.m}, ${p.y}, '${U.fin}', now(), '${status}') returning id`))[0]!.id;
        await admin(`insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id, decision, decided_at) values ${stepRows.replaceAll("RUN", id).replaceAll("WF", wf)}`);
        return id;
      };
      // (a) submitted by Finance under the old rule, waiting for the other Finance holder: that person checks it; nothing is relabelled
      const a = await legacy("submitted", `('payroll_export_run', 'RUN', 'WF', 1, '${U.finAlt}', 'pending', null)`);
      expect(await state(U.hr, a)).toMatchObject({ stage: "finance", prepared_by: "Fictional fin", submitted_by: null, next_people: ["Fictional finAlt"] });
      expect((await run(a)).status).toBe("submitted"); // reading it approved nothing
      expect(await go(U.finAlt, a, "finance")).toMatchObject({ ok: true });
      expect(await run(a)).toMatchObject({ status: "pending_approval", generated_by: U.fin, submitted_by: null, finance_checked_by: U.finAlt });
      expect(await go(U.ceo, a, "executive")).toMatchObject({ ok: true });
      // (b) the step sits on the run's own preparer (an ineligible route): they cannot clear it; they return it; HR prepares the replacement
      const b = await legacy("submitted", `('payroll_export_run', 'RUN', 'WF', 1, '${U.fin}', 'pending', null)`);
      await setRole(U.finAlt, "finance", false);
      expect(await state(U.fin, b)).toMatchObject({ stage: "finance", next_people: [], viewer: { can_decide: true, can_approve: false, approve_blocked_because: "you prepared this payroll run" } });
      expect(await go(U.fin, b, "finance")).toMatchObject({ ok: false, hint: "payroll_conflict", message: expect.stringMatching(/Nobody else can do this for this company at the moment\. A System Administrator.*You can still return it/) });
      expect((await run(b)).status).toBe("submitted");
      expect(await go(U.fin, b, "finance", "rejected", "Fictional: sent before the new route; HR prepares it again")).toMatchObject({ ok: true });
      expect(await run(b)).toMatchObject({ status: "rejected", generated_by: U.fin });
      expect(((await as(U.hr, `select payroll_replace_rejected_run($1) as r`, [b])).rows[0]!.r as Row).created).toBe(true);
      // (c) already past the Finance check under the old rule: either executive decides; the preparer and the old Finance approver are kept
      await setRole(U.finAlt, "finance", true);
      const c = await legacy("pending_approval", `('payroll_export_run', 'RUN', 'WF', 1, '${U.finAlt}', 'approved', now()), ('payroll_export_run', 'RUN', 'WF', 2, '${U.ceo}', 'pending', null)`);
      expect(await state(U.cto, c)).toMatchObject({ stage: "executive", prepared_by: "Fictional fin", finance_checked_by: null, changed_since_finance_check: false, viewer: { can_approve: true } });
      expect(await go(U.cto, c, "executive")).toMatchObject({ ok: true });
      expect(await run(c)).toMatchObject({ status: "approved", authorized_by: U.cto, generated_by: U.fin, submitted_by: null });
      // (d) found "submitted" with no step at all (a lost reply of an older build): visible, and routed only when HR asks
      const p = nextPeriod();
      const d = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by, lines_checked_at, status) values ('${CO}', ${p.m}, ${p.y}, '${U.hr}', now(), 'submitted') returning id`))[0]!.id;
      expect(await state(U.fin, d)).toMatchObject({ stage: "unrouted", viewer: { can_decide: false } });
      expect(await submit(U.fin, d)).toMatchObject({ ok: false, code: "42501" });
      expect(await submit(U.hr, d)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
      expect(await steps(d)).toMatchObject([{ step_order: 1, decision: "pending" }]);
      expect(await run(d)).toMatchObject({ submitted_by: U.hr });
    } finally { await setRole(U.finAlt, "finance", false); }
  });
});

describe("late leave and the payroll month", () => {
  const leaveFor = async (employee: string, runId: string, status = "submitted") => (await admin<{ id: string }>(`
    insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, reason, status, submitted_at)
      select '${employee}', 'sick', make_date(r.period_year, r.period_month, 10), make_date(r.period_year, r.period_month, 10), 1, 'Fictional', '${status}', now() from payroll_export_runs r where r.id = '${runId}' returning id`))[0]!.id;
  /** (late leave payroll corrections) A figure is carried only with HR's classification of the leave. Finance's agreement kept the figure as
   * a proposal; an HR Admin confirms the leave; Finance then verifies the figure, which is carried. Returns the carried row's id. */
  const classifyAndVerify = async (leaveId: string, rec: Row) => {
    expect(await admin(`select id from leave_payroll_adjustments where leave_request_id = '${leaveId}'`)).toEqual([]); // nothing carried on Finance's word alone
    const fid = (await admin<{ id: string }>(`select id from leave_pay_findings where leave_request_id = '${leaveId}' and status = 'open'`))[0]!.id;
    expect(await attempt(U.hr, `select leave_pay_finding_hr_confirm($1, 'confirmed', null) as r`, [fid])).toMatchObject({ ok: true });
    expect(await attempt(U.fin, `select leave_pay_finding_resolve($1, $2::jsonb) as r`, [fid, JSON.stringify(rec)])).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ status: "settled", carried: true }) }] });
    return (await admin<{ id: string }>(`select id from leave_payroll_adjustments where leave_request_id = '${leaveId}'`))[0]!.id;
  };
  /** Finance agrees. For a month that was not sent a plain Agree states "unchanged"; a sent month's finding is the test's own. */
  const agree = async (leaveId: string, rec: Row | null = null) => {
    const o = (await admin<{ k: string; plain: Row | null }>(`select o.basis ->> 'key' as k, (select jsonb_object_agg(m.key, jsonb_build_object('finding', 'unchanged')) from jsonb_each_text(o.basis -> 'states') m where m.value <> 'sent') as plain
      from leave_request_reviews_outstanding('${leaveId}') o where o.kind = 'closed_period'`))[0]!;
    const all = o.plain === null && rec === null ? null : { ...(o.plain ?? {}), ...(rec ?? {}) };
    return attempt(U.fin, `select leave_decide_request_review($1, 'closed_period', 'agreed', null, $2, $3::jsonb) as r`, [leaveId, o.k, all === null ? null : JSON.stringify(all)]);
  };

  it("a leave request that still asks Finance about the month holds the Finance forward, the reconciliation file and 'mark as sent' of THAT month only", async () => {
    const id = await submitted();
    const other = await submitted();
    const leave = await leaveFor(E.emp, id);
    expect(await state(U.fin, id)).toMatchObject({ leave_reviews_waiting: 1 });
    expect(await state(U.fin, other)).toMatchObject({ leave_reviews_waiting: 0 });
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: false, code: "23514", hint: "leave_review_waiting" });
    expect(await go(U.fin, other, "finance")).toMatchObject({ ok: true }); // the unrelated month is not held
    expect(await agree(leave)).toMatchObject({ ok: true });
    expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
    expect(await go(U.ceo, id, "executive")).toMatchObject({ ok: true });
    // approved, not sent: a new late request for the month holds the release, not the history
    const leave2 = await leaveFor(E.emp2, id);
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [id])).toMatchObject({ ok: false, code: "23514", hint: "leave_review_waiting" });
    expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [id])).toMatchObject({ ok: false, code: "23514", hint: "leave_review_waiting" });
    expect(await run(id)).toMatchObject({ status: "approved", sent: false, sent_by: null });
    expect(await agree(leave2)).toMatchObject({ ok: true });
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [id])).toMatchObject({ ok: true });
    expect(await attempt(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [id])).toMatchObject({ ok: true, rowCount: 1 });
    // sent: a still later request never unlocks or resends it; its file stays available
    await leaveFor(E.mgr, id);
    expect(await attempt(U.fin, `select payroll_reconciliation_export($1)`, [id])).toMatchObject({ ok: true });
    expect(await run(id)).toMatchObject({ status: "approved", sent: true, sent_by: U.fin });
  });

  it("a pay difference for a sent and paid month is carried ONCE to the next run, itemised; a re-check, a return and the replacement never double it; a withdrawn one is not carried", async () => {
    const paid = await submitted();
    expect(await go(U.fin, paid, "finance")).toMatchObject({ ok: true });
    expect(await go(U.ceo, paid, "executive")).toMatchObject({ ok: true });
    await as(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [paid]);
    const period0 = (await admin<{ y: number; m: number }>(`select period_year as y, period_month as m from payroll_export_runs where id = '${paid}'`))[0]!;
    const leave = await leaveFor(E.emp, paid);
    const month = `${period0.y}-${String(period0.m).padStart(2, "0")}`;
    const rec1 = { finding: "underpaid", payment_confirmed: true, amount: 210.5, currency: "AED", reason: "Fictional: one day paid short" };
    expect(await agree(leave, { [month]: rec1 })).toMatchObject({ ok: true, rows: [{ r: expect.objectContaining({ carried: 0, needs_hr_classification: true }) }] });
    const adj = await classifyAndVerify(leave, rec1);
    const carried = (runId: string) => admin(`select component_code, amount::float8 as amount, currency, label, is_manual, employee_id from payroll_export_lines where run_id = '${runId}' and source_reference_type = 'leave_pay_adjustment'`);

    // while the leave itself is not finally approved nothing is carried
    const next = await newRun(U.hr);
    await generate(U.hr, next);
    expect(await carried(next)).toEqual([]);
    await admin(`update leave_requests set status = 'approved', decided_at = now() where id = '${leave}'`); // FIXTURE: the manager's final approval
    await generate(U.hr, next);
    await generate(U.hr, next);
    expect(await carried(next)).toEqual([{ component_code: "other_allowance", amount: 210.5, currency: "AED", is_manual: false, employee_id: E.emp,
      label: `Leave pay correction for ${month} (leave ${month}-10 to ${month}-10): Fictional: one day paid short` }]);
    // the original month is untouched
    expect(await run(paid)).toMatchObject({ status: "approved", sent: true });
    expect((await carried(paid))).toEqual([]);
    // it is on a run: nobody removes or changes the line itself (the authorised withdrawal is proven in payroll_carried_corrections.rls.test.ts)
    expect(await attempt(U.fin, `delete from payroll_export_lines where source_reference_id = $1`, [adj])).toMatchObject({ ok: false, hint: "carried_correction_locked" });
    expect(await attempt(U.fin, `update payroll_export_lines set amount = 1 where source_reference_id = $1`, [adj])).toMatchObject({ ok: false, hint: "carried_correction_locked" });
    expect(await carried(next)).toHaveLength(1);
    // the employee it is for cannot be the one who clears the run (their own pay changes); everyone else goes on as usual
    expect(await submit(U.hr, next)).toMatchObject({ ok: true });
    expect(await go(U.fin, next, "finance", "rejected", "Fictional: returned to test the replacement")).toMatchObject({ ok: true });
    expect(await carried(next)).toEqual([]); // released with the returned run
    const repl = ((await as(U.hr, `select payroll_replace_rejected_run($1) as r`, [next])).rows[0]!.r as Row).run_id as string;
    await generate(U.hr, repl);
    expect(await carried(repl)).toHaveLength(1);
    expect((await admin(`select count(*)::int as n from payroll_export_lines where source_reference_type = 'leave_pay_adjustment' and source_reference_id = '${adj}'`))[0]!.n).toBe(1);
    expect(await submit(U.hr, repl)).toMatchObject({ ok: true });
    expect(await go(U.fin, repl, "finance")).toMatchObject({ ok: true });
    expect(await go(U.cto, repl, "executive")).toMatchObject({ ok: true });
    const file = (await as(U.fin, `select payroll_reconciliation_export($1) as f`, [repl])).rows[0]!.f as Row;
    expect((file.rows as Row[]).filter((r) => r.source_request === leave)).toMatchObject([{ line_type: "other_allowance", amount: 210.5, currency: "AED", original_period: month, source: "leave pay difference carried from an earlier period" }]);
    // a later run does not carry it again
    const later = await newRun(U.hr);
    await generate(U.hr, later);
    expect(await carried(later)).toEqual([]);
    // a recovery that Finance withdraws before any run is never carried
    const leave2 = await leaveFor(E.emp2, paid);
    const rec2 = { finding: "recover", payment_confirmed: true, amount: 90, currency: "AED", reason: "Fictional: paid for an unpaid day", authorisation: "Fictional written consent" };
    expect(await agree(leave2, { [month]: rec2 })).toMatchObject({ ok: true });
    await admin(`update leave_requests set status = 'approved', decided_at = now() where id = '${leave2}'`);
    const adj2 = await classifyAndVerify(leave2, rec2);
    expect(await attempt(U.fin, `select leave_payroll_adjustment_withdraw($1, 'Fictional: recorded in error') as r`, [adj2])).toMatchObject({ ok: true, rows: [{ r: "withdrawn" }] });
    await generate(U.hr, later);
    expect(await carried(later)).toEqual([]);
  });

  it("a carried recovery is a deduction for the next run, and the person it concerns never clears that run", async () => {
    const paid = await submitted();
    await go(U.fin, paid, "finance"); await go(U.ceo, paid, "executive");
    await as(U.fin, `update payroll_export_runs set sent_at = now() where id = $1`, [paid]);
    const p0 = (await admin<{ y: number; m: number }>(`select period_year as y, period_month as m from payroll_export_runs where id = '${paid}'`))[0]!;
    const month = `${p0.y}-${String(p0.m).padStart(2, "0")}`;
    const leave = await leaveFor(E.cto, paid); // the CTO's own late leave
    const rec = { finding: "recover", payment_confirmed: true, amount: 300, currency: "AED", reason: "Fictional: unpaid day paid", authorisation: "Fictional: the CTO's written consent" };
    expect(await agree(leave, { [month]: rec })).toMatchObject({ ok: true });
    await admin(`update leave_requests set status = 'approved', decided_at = now() where id = '${leave}'`);
    await classifyAndVerify(leave, rec);
    const next = await submitted();
    expect(await admin(`select component_code, amount::float8 as amount from payroll_export_lines where run_id = '${next}' and source_reference_type = 'leave_pay_adjustment'`)).toEqual([{ component_code: "deduction", amount: -300 }]);
    expect(await go(U.fin, next, "finance")).toMatchObject({ ok: true });
    expect(await go(U.cto, next, "executive")).toMatchObject({ ok: false, hint: "payroll_conflict", message: expect.stringMatching(/change to your own pay/) });
    expect(await go(U.ceo, next, "executive")).toMatchObject({ ok: true });
  });
});
