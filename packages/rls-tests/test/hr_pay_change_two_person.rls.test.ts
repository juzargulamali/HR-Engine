import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// HR Batch 1 round 2 (Q24, Q25, Q27; PEOPLE-07, PEOPLE-11): a salary or allowance change is PREPARED by one authorised person and APPROVED
// by another before it has any effect, on every path (immediate, scheduled, correction, direct table write, service key), and an HR or
// Finance person's own pay case goes to their CURRENT reporting manager, who sees the case and never the pay record.
// Migration: supabase/migrations/20270126000700_hr_personal_adjustments_scoped_approvals.sql, section 1b and section 4.
// The first five cases are the reproduction: on the candidate before this change each of them FAILED (one person moved the pay alone).
// Fictional data only.

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { sys: id(), hrA: id(), hrA2: id(), finA: id(), finD: id(), mgr: id(), mgr2: id(), emp: id(), alt: id(), hrB: id(), empB: id() };
const E = Object.fromEntries(Object.keys(U).filter((k) => k !== "sys").map((k) => [k, id()])) as Record<Exclude<keyof typeof U, "sys">, string>;   // the System Administrator has no employee record here
const IN_B = ["hrB", "empB"];
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TODAY = day(0);
const manual = (f: string) => readFileSync(path.join(__dirname, "../../../supabase/manual-sql", f), "utf8");
const MIGRATION = "20270126000700_hr_personal_adjustments_scoped_approvals.sql";
const TWO_PERSON = /takes effect only after one authorised person prepared it and a second approved it/;

describe("HR Batch 1 round 2: a pay change is prepared by one authorised person and approved by another", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  /** One committed request as this person. */
  const call = async <T = Row>(user: string | null, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const run = (user: string, sql: string) => db.asUserCommit(user, (q) => q(sql));
  const rows = async <T = Row>(user: string | null, sql: string) => db.asUser(user, async (q) => (await q(sql)).rows as T[]);
  const fail = async (p: Promise<unknown>) => { try { await p; return { code: "ok", message: "" }; } catch (e) { return { code: (e as { code?: string }).code ?? "?", message: (e as Error).message }; } };
  const change = (emp: string, date: string, title: string | null, basic: number | null, other: number | null = null, reason: string | null = "Annual review, agreed uplift") =>
    `record_employment_change('${emp}', '${date}', ${title === null ? "null" : `'${title}'`}, ${basic === null ? "null" : basic}, ${other === null ? "null" : other}, ${reason === null ? "null" : `'${reason}'`})`;
  const correct = (rec: string, basic: number, key: string, reason = "Entered wrongly at joining") => `correct_pay_record('${rec}', null, ${basic}, null, '${reason}', '${key}')`;
  const decide = (approval: string, decision = "approved", note: string | null = null) => `decide_pay_change('${approval}', '${decision}', ${note === null ? "null" : `'${note}'`})`;
  const current = async (emp: string) => (await admin(`select id, base_salary::float as base, allowances, effective_from::text, created_by from compensation_details where employee_id = '${emp}' and is_current`))[0]!;
  const pay = async (emp: string) => (await current(emp)).base as number;
  const approval = async (approvalId: string) => (await admin(`select * from pay_change_approvals where id = '${approvalId}'`))[0]!;
  /** Everything a pay change could touch for one employee, as text: identical before and after a refusal. */
  const state = async (emp: string) => JSON.stringify(await admin(`
    select (select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at, c.id), '[]') from compensation_details c where c.employee_id = '${emp}') as pay,
           (select coalesce(jsonb_agg(to_jsonb(v) order by v.created_at, v.id), '[]') from employee_career_events v where v.employee_id = '${emp}') as events,
           (select coalesce(jsonb_agg(to_jsonb(k) order by k.corrected_at, k.id), '[]') from compensation_corrections k where k.employee_id = '${emp}') as corrections,
           (select coalesce(jsonb_agg(to_jsonb(a) order by a.prepared_at, a.id), '[]') from pay_change_approvals a where a.employee_id = '${emp}') as approvals,
           (select count(*) from audit_log l where l.table_name = 'pay_change_approvals' and l.record_id in (select a.id from pay_change_approvals a where a.employee_id = '${emp}')) as history,
           (select to_jsonb(e) - 'updated_at' from employees e where e.id = '${emp}') as employee`));
  const history = async (approvalId: string) => admin(`select action, actor_id, after_data ->> 'status' as status from audit_log where table_name = 'pay_change_approvals' and record_id = '${approvalId}' order by occurred_at, id`);
  let n = 0;
  /** A new fictional employee with no sign-in and one pay record: basic 5000, housing 1000, other 100. */
  const fresh = async (co = CO.a) => {
    const emp = id(); n += 1;
    await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ('${emp}', null, 'PAY-T${n}', '${co}', 'AE', 'Fictional', 'Target${n}', '2024-01-01', 'Technician');
      insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${emp}', '2024-01-01', 5000, '{"housing": 1000, "other": 100}', 'AED', '${U.sys}')`);
    return emp;
  };
  const prepare = async (user: string, emp: string, basic: number, date = TODAY) => {
    const r = await call<Row>(user, change(emp, date, null, basic));
    expect(r.status).toBe("awaiting_approval");
    return r;
  };

  beforeAll(async () => {
    await db.setup();
    await db.applyMigration(MIGRATION);   // the harness grants every table privilege after the migrations; a real project does not, so the migration's own privileges are put back
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Pay Alpha LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Pay Beta LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@pay.example.test')`).join(", ")};
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional ' || split_part(email, '@', 1);
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
        ${(Object.keys(E) as (keyof typeof E)[]).map((k, i) => `('${E[k]}', '${U[k]}', 'PAY-${i}', '${IN_B.includes(k) ? CO.b : CO.a}', 'AE', 'Fictional', '${k}', '2024-01-01', 'Role')`).join(", ")};
      update employees set manager_id = '${E.mgr}' where id in ('${E.hrA}', '${E.emp}', '${E.alt}');
      insert into user_roles (user_id, role, company_id) values ('${U.sys}', 'sys_admin', null),
        ('${U.hrA}', 'hr_admin', '${CO.a}'), ('${U.hrA2}', 'hr_admin', '${CO.a}'), ('${U.finA}', 'finance', '${CO.a}'), ('${U.finD}', 'finance', '${CO.a}'),
        ('${U.mgr}', 'line_manager', '${CO.a}'), ('${U.mgr2}', 'line_manager', '${CO.a}'), ('${U.emp}', 'employee', '${CO.a}'),
        ('${U.alt}', 'employee', '${CO.a}'), ('${U.alt}', 'line_manager', '${CO.a}'),
        ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.empB}', 'employee', '${CO.b}');
      insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) select e.id, '2024-01-01', 5000, '{"housing": 1000, "other": 100}', 'AED', '${U.sys}' from employees e;
      update profiles set is_active = false, account_status = 'deactivated' where id = '${U.finD}';
    `);
  }, 120_000);
  afterAll(async () => { await db.teardown(); });

  // ------------------------------------------------------------------------------------------- the reproduction (each FAILED before the change)
  describe("reproduction: what one person could do alone before this change", () => {
    it("an HR Admin's immediate pay change on a colleague does NOT take effect alone", async () => {
      const t = await fresh();
      const r = await call<Row>(U.hrA, change(t, TODAY, null, 9000));
      expect({ status: r.status, pay: await pay(t) }).toEqual({ status: "awaiting_approval", pay: 5000 });
    });
    it("a Finance holder's immediate pay change on a colleague does NOT take effect alone", async () => {
      const t = await fresh();
      const r = await call<Row>(U.finA, change(t, TODAY, null, 9100));
      expect({ status: r.status, pay: await pay(t) }).toEqual({ status: "awaiting_approval", pay: 5000 });
    });
    it("a pay correction on a colleague does NOT take effect alone", async () => {
      const t = await fresh();
      const r = await call<Row>(U.hrA, correct((await current(t)).id, 7000, id()));
      expect({ status: r.status, pay: await pay(t) }).toEqual({ status: "awaiting_approval", pay: 5000 });
    });
    it("a direct table write of a colleague's salary by an HR Admin is refused", async () => {
      const t = await fresh();
      const r = await fail(run(U.hrA, `update compensation_details set base_salary = 12000 where employee_id = '${t}' and is_current`));
      expect({ code: r.code, pay: await pay(t) }).toEqual({ code: "42501", pay: 5000 });
    });
    it("a scheduled pay change prepared by one HR Admin is NOT applied by the daily job without a second person", async () => {
      const t = await fresh();
      const r = await call<Row>(U.hrA, change(t, day(20), null, 15000));
      await admin(`select apply_due_employment_changes(now() + interval '30 days')`);
      const ev = (await admin(`select applied_at from employee_career_events where id = '${r.event_id}'`))[0]!;
      expect({ applied: ev.applied_at !== null, pay: await pay(t) }).toEqual({ applied: false, pay: 5000 });
      await call(U.hrA, `withdraw_pay_change('${r.approval_id}')`);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------- preparing
  describe("preparing", () => {
    it("the prepared change is bound to the employee, the recorded and the proposed figures, the reason, the date and the preparer; nothing is in force", async () => {
      const t = await fresh();
      const before = await current(t);
      const r = await call<Row>(U.hrA, change(t, TODAY, null, 5600, 250));
      expect(r).toMatchObject({ status: "awaiting_approval", pay_changed: true, title_changed: false, approvers: ["Fictional finA", "Fictional hrA2"], resolvers: ["Fictional sys"] });
      const a = await approval(r.approval_id);
      expect(a).toMatchObject({ company_id: CO.a, employee_id: t, kind: "change", career_event_id: r.event_id, compensation_id: before.id, status: "waiting", prepared_by: U.hrA,
        decided_by: null, reason: "Annual review, agreed uplift", currency: "AED", current_allowances: { housing: 1000, other: 100 }, proposed_allowances: { housing: 1000, other: 250 }, applied_compensation_id: null });
      expect([Number(a.current_base_salary), Number(a.proposed_base_salary)]).toEqual([5000, 5600]);
      expect((await admin(`select proposed_effective_date::text d, current_effective_from::text f from pay_change_approvals where id = '${a.id}'`))[0]).toEqual({ d: TODAY, f: "2024-01-01" });
      expect(await current(t)).toEqual(before);
      const ev = (await admin(`select applied_at, dismissed_at, conflict_reason, created_by from employee_career_events where id = '${r.event_id}'`))[0]!;
      expect(ev).toMatchObject({ applied_at: null, dismissed_at: null, created_by: U.hrA });
      expect(ev.conflict_reason).toMatch(/^Waiting for a second authorised person/);
      expect(await history(a.id)).toEqual([{ action: "insert", actor_id: U.hrA, status: "waiting" }]);
      // What each person is shown: recorded, proposed, the difference, the date, who is responsible and the next step.
      const second = (await rows<{ v: Row[] }>(U.finA, `select list_pay_change_approvals('${t}') as v`))[0]!.v;
      expect(second).toHaveLength(1);
      expect(second[0]).toMatchObject({ id: a.id, my_part: "approve", status: "waiting", stale: false, basic_difference: 600, allowance_difference: 150, proposed_effective_date: TODAY,
        prepared_by_name: "Fictional hrA", reason: "Annual review, agreed uplift", approvers: ["Fictional finA", "Fictional hrA2"], approved_payroll_runs: [],
        next_step: "Waiting for a second authorised person to approve: Fictional finA, Fictional hrA2. Nothing changes until then." });
      expect((await rows<{ v: Row[] }>(U.hrA, `select list_pay_change_approvals('${t}') as v`))[0]!.v[0]).toMatchObject({ my_part: "prepared" });
      expect((await rows<{ v: Row[] }>(U.hrA2, `select list_pay_change_approvals() as v`))[0]!.v.some((x) => x.id === a.id)).toBe(true);   // the Approvals list of open ones
    });

    it("a pay change needs a reason, and only one may wait per employee; the refusals write nothing", async () => {
      const t = await fresh();
      const before = await state(t);
      expect((await fail(call(U.hrA, change(t, TODAY, null, 5600, null, null)))).message).toMatch(/Enter the reason for the pay change/);
      expect((await fail(call(U.hrA, change(t, TODAY, null, 5600, null, "ok")))).code).toBe("22023");
      expect(await state(t)).toBe(before);
      await prepare(U.hrA, t, 5600);
      const waiting = await state(t);
      for (const u of [U.hrA, U.hrA2, U.finA]) expect((await fail(call(u, change(t, TODAY, null, 5700)))).message).toMatch(/already waiting for a second person/);
      expect(await state(t)).toBe(waiting);
    });

    it("a job-title-only change is routine: it is in force at once with no approval, as before", async () => {
      const t = await fresh();
      expect(await call(U.hrA, change(t, TODAY, "Senior Technician", null, null, null))).toMatchObject({ status: "applied", title_changed: true, pay_changed: false });
      expect((await admin(`select job_title from employees where id = '${t}'`))[0]!.job_title).toBe("Senior Technician");
      expect((await admin(`select count(*)::int n from pay_change_approvals where employee_id = '${t}'`))[0]!.n).toBe(0);
      // Bank details are routine too: one person, directly.
      expect((await run(U.finA, `update compensation_details set bank_name = 'Fictional Bank' where employee_id = '${t}' and is_current`)).rowCount).toBe(1);
    });

    it("nobody prepares a change to their own pay, whatever they hold", async () => {
      for (const [u, e] of [[U.hrA, E.hrA], [U.finA, E.finA]] as const) {
        const before = await state(e);
        expect((await fail(call(u, change(e, TODAY, null, 9000)))).code).toBe("42501");
        expect((await fail(call(u, correct((await current(e)).id, 9000, id())))).code).toBe("42501");
        expect(await state(e)).toBe(before);
      }
    });
  });

  // -------------------------------------------------------------------------------------------------------------------- deciding
  describe("deciding", () => {
    it("the preparer, the employee concerned, a manager, an ordinary employee, another company's HR Admin, a deactivated Finance holder and a signed-out caller are refused; nothing is written", async () => {
      // The employee concerned holds HR Admin: prepared by a colleague, it is still not theirs to decide or even to see.
      const r = await prepare(U.hrA, E.hrA2, 6200);
      const t = await fresh();
      const r2 = await prepare(U.hrA, t, 6200);
      const before = [await state(E.hrA2), await state(t)];
      expect((await fail(call(U.hrA, decide(r.approval_id)))).message).toMatch(/You prepared this pay change/);
      expect((await fail(call(U.hrA, decide(r.approval_id, "declined", "Changed my mind")))).message).toMatch(/You prepared this pay change/);
      expect((await fail(call(U.hrA2, decide(r.approval_id)))).message).toMatch(/your own pay/);
      expect((await rows<{ v: Row[] }>(U.hrA2, `select list_pay_change_approvals('${E.hrA2}') as v`))[0]!.v).toEqual([]);
      expect(await rows(U.hrA2, `select id from pay_change_approvals where id = '${r.approval_id}'`)).toEqual([]);
      for (const u of [U.mgr, U.emp, U.hrB, U.sys, U.finD, null]) expect((await fail(call(u, decide(r2.approval_id)))).code, String(u)).toBe("42501");
      expect((await fail(call(U.finA, decide(r2.approval_id, "maybe")))).code).toBe("22023");
      expect((await fail(call(U.finA, decide(r2.approval_id, "declined", null)))).message).toMatch(/reason for declining/);
      expect((await fail(call(U.finA, decide(id())))).code).toBe("42501");
      expect([await state(E.hrA2), await state(t)]).toEqual(before);
      // Who may read the table: HR Admin and Finance of the company, never the employee concerned, nobody else, and nobody writes it.
      for (const u of [U.mgr, U.emp, U.hrB, U.finD, null]) expect(await rows(u, `select id from pay_change_approvals`).catch(() => [])).toEqual([]);
      expect((await rows(U.finA, `select id from pay_change_approvals where id = '${r2.approval_id}'`)).length).toBe(1);
      expect((await fail(run(U.finA, `update pay_change_approvals set status = 'approved', decided_by = '${U.finA}', decided_at = now() where id = '${r2.approval_id}'`))).code).toBe("42501");
      expect((await fail(run(U.hrA, `insert into pay_change_approvals (company_id, employee_id, kind, career_event_id, proposed_effective_date, proposed_base_salary, reason, prepared_by, status, decided_by, decided_at)
        values ('${CO.a}', '${t}', 'change', null, '${TODAY}', 9999, 'Forged approval', '${U.hrA2}', 'approved', '${U.finA}', now())`))).code).toBe("42501");
      expect([await state(E.hrA2), await state(t)]).toEqual(before);
      await call(U.hrA, `withdraw_pay_change('${r.approval_id}')`);
    });

    it("a second authorised person approves: the pay moves, the new pay record is linked to the approval, and both people are on the record", async () => {
      const t = await fresh();
      const old = await current(t);
      const r = await prepare(U.hrA, t, 5600);
      const d = await call<Row>(U.finA, decide(r.approval_id, "approved", "Checked against the signed letter."));
      expect(d).toMatchObject({ result: "approved_in_force", status: "applied", decided_by_name: "Fictional finA", prepared_by_name: "Fictional hrA", my_part: "view" });
      const now = await current(t);
      expect(now).toMatchObject({ base: 5600, effective_from: TODAY, created_by: U.hrA });
      expect(now.id).not.toBe(old.id);
      expect(await approval(r.approval_id)).toMatchObject({ status: "applied", prepared_by: U.hrA, decided_by: U.finA, decision_note: "Checked against the signed letter.", applied_compensation_id: now.id, compensation_id: old.id });
      expect((await admin(`select applied_at is not null as applied, conflict_at, conflict_reason from employee_career_events where id = '${r.event_id}'`))[0]).toEqual({ applied: true, conflict_at: null, conflict_reason: null });
      // The decision history: prepared by one person; approved, then put in force, by the other (the last two share one moment).
      const h = await history(r.approval_id);
      expect(h[0]).toEqual({ action: "insert", actor_id: U.hrA, status: "waiting" });
      expect(h.slice(1).map((x) => `${x.action}:${x.actor_id === U.finA}:${x.status}`).sort()).toEqual(["update:true:applied", "update:true:approved"]);
      // A second press, and a different person afterwards, change nothing.
      const after = await state(t);
      expect(await call<Row>(U.finA, decide(r.approval_id))).toMatchObject({ result: "already_decided" });
      expect((await fail(call(U.hrA2, decide(r.approval_id)))).message).toMatch(/no longer waiting/);
      expect((await fail(call(U.hrA2, decide(r.approval_id, "declined", "Too late to decline")))).code).toBe("22023");
      expect((await fail(call(U.hrA, `withdraw_pay_change('${r.approval_id}')`))).message).toMatch(/already decided/);
      expect(await state(t)).toBe(after);
    });

    it("TWO SESSIONS: several approvals at the same moment put the change in force once", async () => {
      const t = await fresh();
      const r = await prepare(U.hrA, t, 5700);
      const results = await Promise.all([U.finA, U.finA, U.hrA2, U.hrA2].map((u) => call<Row>(u, decide(r.approval_id)).then((v) => v.result as string, (e) => (e as { code?: string }).code ?? "?")));
      expect(results.filter((x) => x === "approved_in_force")).toHaveLength(1);
      expect(results.every((x) => ["approved_in_force", "already_decided", "22023"].includes(x))).toBe(true);
      expect((await admin(`select count(*)::int n from compensation_details where employee_id = '${t}'`))[0]!.n).toBe(2);
      expect(await pay(t)).toBe(5700);
      expect((await history(r.approval_id)).filter((h) => h.status === "applied")).toHaveLength(1);
    });

    it("declining needs a reason, leaves the pay as it was, closes the saved change, and cannot be undone by an approval", async () => {
      const t = await fresh();
      const r = await prepare(U.hrA, t, 5800);
      const d = await call<Row>(U.hrA2, decide(r.approval_id, "declined", "The letter says 5,700."));
      expect(d).toMatchObject({ result: "declined", status: "declined", next_step: "Declined by Fictional hrA2: The letter says 5,700. Nothing was changed." });
      expect(await pay(t)).toBe(5000);
      expect((await admin(`select dismissed_by, applied_at from employee_career_events where id = '${r.event_id}'`))[0]).toEqual({ dismissed_by: U.hrA2, applied_at: null });
      const after = await state(t);
      expect(await call<Row>(U.hrA2, decide(r.approval_id, "declined", "The letter says 5,700."))).toMatchObject({ result: "already_decided" });
      expect((await fail(call(U.finA, decide(r.approval_id)))).code).toBe("22023");
      await admin(`select apply_due_employment_changes(now() + interval '2 days')`);
      expect(await state(t)).toBe(after);
      expect((await prepare(U.hrA, t, 5700)).approval_id).not.toBe(r.approval_id);   // the corrected figure can now be prepared
    });

    it("only the preparer withdraws; a withdrawn or cancelled change can never be approved", async () => {
      const t = await fresh();
      const r = await prepare(U.hrA, t, 5900);
      const before = await state(t);
      for (const u of [U.hrA2, U.finA, U.mgr, U.hrB]) expect((await fail(call(u, `withdraw_pay_change('${r.approval_id}')`))).code).toBe("42501");
      expect(await state(t)).toBe(before);
      expect(await call<Row>(U.hrA, `withdraw_pay_change('${r.approval_id}')`)).toMatchObject({ result: "withdrawn", status: "withdrawn" });
      expect(await call<Row>(U.hrA, `withdraw_pay_change('${r.approval_id}')`)).toMatchObject({ result: "already_withdrawn" });
      expect((await fail(call(U.finA, decide(r.approval_id)))).code).toBe("22023");
      // The existing "Cancel" on the Employment tab (not replaced) closes the approval too.
      const r2 = await prepare(U.hrA, t, 5900, day(10));
      expect(await call<Row>(U.hrA2, `dismiss_employment_change('${r2.event_id}')`)).toMatchObject({ status: "cancelled" });
      expect(await approval(r2.approval_id)).toMatchObject({ status: "withdrawn", withdrawn_by: U.hrA2, decided_by: null });
      expect((await fail(call(U.finA, decide(r2.approval_id)))).code).toBe("22023");
      expect(await pay(t)).toBe(5000);
    });

    it("an approval is refused when the pay it was prepared from has moved since; nothing changes and the screen says why", async () => {
      const t = await fresh();
      const r = await prepare(U.hrA, t, 6000);
      const k = await call<Row>(U.finA, correct((await current(t)).id, 5100, id()));
      expect(await call<Row>(U.hrA2, decide(k.approval_id))).toMatchObject({ result: "approved_in_force" });
      expect(await pay(t)).toBe(5100);
      const before = await state(t);
      const shown = (await rows<{ v: Row[] }>(U.finA, `select list_pay_change_approvals('${t}') as v`))[0]!.v.find((x) => x.id === r.approval_id)!;
      expect(shown).toMatchObject({ stale: true, status: "waiting" });
      expect(shown.next_step).toMatch(/changed after this was prepared.*Fictional hrA withdraws it and prepares it again/);
      expect((await fail(call(U.finA, decide(r.approval_id)))).message).toMatch(/changed after this was prepared, so it was not approved/);
      expect(await state(t)).toBe(before);
      await call(U.hrA, `withdraw_pay_change('${r.approval_id}')`);
    });
  });

  // ------------------------------------------------------------------------------------------------------- scheduled and Finance paths
  describe("scheduled changes, Finance, and a change that also moves the job title", () => {
    it("approved before its date: it stays scheduled, the daily job applies it on the date, and the pay record is linked", async () => {
      const t = await fresh();
      const r = await prepare(U.hrA, t, 6100, day(20));
      expect(await call<Row>(U.finA, decide(r.approval_id))).toMatchObject({ result: "approved_scheduled", status: "approved" });
      expect(await pay(t)).toBe(5000);
      expect((await admin(`select conflict_at, applied_at from employee_career_events where id = '${r.event_id}'`))[0]).toEqual({ conflict_at: null, applied_at: null });
      await admin(`select apply_due_employment_changes(now() + interval '10 days')`);
      expect(await pay(t)).toBe(5000);
      await admin(`select apply_due_employment_changes(now() + interval '30 days')`);
      const now = await current(t);
      expect(now).toMatchObject({ base: 6100, effective_from: day(20) });
      expect(await approval(r.approval_id)).toMatchObject({ status: "applied", applied_compensation_id: now.id, decided_by: U.finA });
    });

    it("not approved by its date: the daily job holds it with the reason and applies nothing, however often it runs; a late approval puts it in force", async () => {
      const t = await fresh();
      const r = await prepare(U.hrA, t, 6200, day(-3));
      for (let i = 0; i < 2; i++) await admin(`select apply_due_employment_changes(now())`);
      expect(await pay(t)).toBe(5000);
      const ev = (await admin(`select applied_at, conflict_reason from employee_career_events where id = '${r.event_id}'`))[0]!;
      expect(ev.applied_at).toBeNull();
      expect(ev.conflict_reason).toMatch(/^Waiting for a second authorised person/);
      expect(await approval(r.approval_id)).toMatchObject({ status: "waiting", decided_by: null });
      expect(await call<Row>(U.hrA2, decide(r.approval_id))).toMatchObject({ result: "approved_in_force" });
      expect(await current(t)).toMatchObject({ base: 6200, effective_from: day(-3) });
    });

    it("Finance prepares a pay change dated today (a saved change now records it) and an HR Admin approves; Finance still cannot schedule or move a title", async () => {
      const t = await fresh();
      const before = await state(t);
      expect((await fail(call(U.finA, change(t, day(5), null, 6300)))).message).toMatch(/Only an HR Admin can schedule/);
      expect((await fail(call(U.finA, change(t, TODAY, "Lead", 6300)))).message).toMatch(/Only an HR Admin can change the job title/);
      expect(await state(t)).toBe(before);
      const r = await prepare(U.finA, t, 6300);
      expect((await admin(`select created_by, event_type from employee_career_events where id = '${r.event_id}'`))[0]).toEqual({ created_by: U.finA, event_type: "salary_change" });
      expect((await fail(call(U.finA, decide(r.approval_id)))).code).toBe("42501");
      expect(await call<Row>(U.hrA, decide(r.approval_id))).toMatchObject({ result: "approved_in_force" });
      expect(await current(t)).toMatchObject({ base: 6300, created_by: U.finA });
    });

    it("a change that also moves the job title needs an HR Admin as the second person; title and pay move together", async () => {
      const t = await fresh();
      const r = await call<Row>(U.hrA, change(t, TODAY, "Supervisor", 6400));
      expect(r).toMatchObject({ status: "awaiting_approval", title_changed: true, approvers: ["Fictional hrA2"] });
      expect((await admin(`select job_title from employees where id = '${t}'`))[0]!.job_title).toBe("Technician");
      const before = await state(t);
      expect((await fail(call(U.finA, decide(r.approval_id)))).message).toMatch(/only an HR Admin can change/);
      expect((await rows<{ v: Row[] }>(U.finA, `select list_pay_change_approvals('${t}') as v`))[0]!.v[0]).toMatchObject({ my_part: "view", new_job_title: "Supervisor" });
      expect(await state(t)).toBe(before);
      expect(await call<Row>(U.hrA2, decide(r.approval_id))).toMatchObject({ result: "approved_in_force" });
      expect((await admin(`select job_title from employees where id = '${t}'`))[0]!.job_title).toBe("Supervisor");
      expect(await pay(t)).toBe(6400);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------ corrections
  describe("correcting a pay record", () => {
    it("the correction is kept as a proposal; a repeat with the same key creates nothing; the second person's approval corrects the record and links the permanent correction", async () => {
      const t = await fresh();
      const rec = (await current(t)).id as string;
      const key = `key-${id()}`;
      const r = await call<Row>(U.finA, correct(rec, 5250, key));
      expect(r).toMatchObject({ status: "awaiting_approval", correction_id: null, compensation_id: rec, approvers: ["Fictional hrA", "Fictional hrA2"] });
      expect(await call<Row>(U.finA, correct(rec, 5250, key))).toMatchObject({ status: "awaiting_approval", approval_id: r.approval_id });
      expect((await fail(call(U.hrA, correct(rec, 5300, `key-${id()}`)))).message).toMatch(/correction to this pay record is already waiting/);
      expect((await admin(`select count(*)::int n from pay_change_approvals where employee_id = '${t}'`))[0]!.n).toBe(1);
      expect((await admin(`select count(*)::int n from compensation_corrections where employee_id = '${t}'`))[0]!.n).toBe(0);
      expect(await pay(t)).toBe(5000);
      expect((await fail(call(U.finA, decide(r.approval_id)))).message).toMatch(/You prepared this pay change/);
      const d = await call<Row>(U.hrA, decide(r.approval_id));
      expect(d).toMatchObject({ result: "approved_in_force", status: "applied", kind: "correction", next_step: "Approved by Fictional hrA. The pay record was corrected." });
      expect(await current(t)).toMatchObject({ id: rec, base: 5250 });
      const k = (await admin(`select id, corrected_by, reason, request_key from compensation_corrections where employee_id = '${t}'`));
      expect(k).toEqual([{ id: d.applied_correction_id, corrected_by: U.finA, reason: "Entered wrongly at joining", request_key: key }]);
      expect(await approval(r.approval_id)).toMatchObject({ status: "applied", applied_compensation_id: rec, applied_correction_id: k[0]!.id, prepared_by: U.finA, decided_by: U.hrA });
      expect(await call<Row>(U.finA, correct(rec, 5250, key))).toMatchObject({ status: "already_applied", correction_id: k[0]!.id });
    });

    it("a declined correction changes nothing, and a repeat of its request says so", async () => {
      const t = await fresh();
      const rec = (await current(t)).id as string;
      const key = `key-${id()}`;
      const r = await call<Row>(U.hrA, correct(rec, 5250, key));
      await call(U.finA, decide(r.approval_id, "declined", "The original figure was right."));
      expect(await pay(t)).toBe(5000);
      expect((await admin(`select count(*)::int n from compensation_corrections where employee_id = '${t}'`))[0]!.n).toBe(0);
      expect(await call<Row>(U.hrA, correct(rec, 5250, key))).toMatchObject({ status: "already_declined", approval_id: r.approval_id });
    });
  });

  // ------------------------------------------------------------------------------------------------- every other way to write a pay record
  describe("no other path moves pay", () => {
    it("a direct write by HR Admin or Finance, an import with the service key, and a write naming somebody else's approval are all refused; nothing is written", async () => {
      const t = await fresh();
      const waiting = await prepare(U.hrA, t, 7000);
      const t2 = await fresh();
      const scheduled = await prepare(U.hrA, t2, 7000, day(15));
      await call(U.finA, decide(scheduled.approval_id));   // approved, not yet in force: the strongest thing a forger could name
      const before = [await state(t), await state(t2)];
      const insert = (emp: string, by: string, basic = 7000, from = TODAY) => `insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${emp}', '${from}', ${basic}, '{"housing": 1000, "other": 100}', 'AED', '${by}')`;
      for (const u of [U.hrA, U.hrA2, U.finA]) {
        for (const sql of [
          `update compensation_details set base_salary = 7000 where employee_id = '${t}' and is_current`,
          `update compensation_details set allowances = '{"housing": 9000}' where employee_id = '${t}' and is_current`,
          `update compensation_details set effective_from = '2023-01-01' where employee_id = '${t}' and is_current`,
          `update compensation_details set is_current = false where employee_id = '${t}' and is_current`,
          insert(t, u),
        ]) {
          const r = await fail(run(u, sql));
          expect(r.code, sql).toBe("42501");
          expect(r.message).toMatch(TWO_PERSON);
        }
        // Naming an approval in the request is worth nothing on a direct write: a waiting one, and an approved one for the same employee and figures.
        for (const [appr, emp, date] of [[waiting.approval_id, t, TODAY], [scheduled.approval_id, t2, day(15)]] as const) {
          const forged = await fail(db.asUserCommit(u, async (q) => { await q(`select set_config('hrb1.pay_change_approval', '${appr}', true)`); await q(insert(emp, u, 7000, date)); }));
          expect(forged.code).toBe("42501");
          const marker = await fail(db.asUserCommit(u, async (q) => { await q(`select set_config('hrb1.pay_change_approval', '${appr}', true)`); await q(`update compensation_details set is_current = false where employee_id = '${emp}' and is_current`); }));
          expect(marker.code).toBe("42501");
        }
      }
      // The service key (an import, a script with the service role): held to the same rule.
      const service = async (sql: string) => fail(db.seed(`do $do$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', true); ${sql}; end $do$`));   // one statement: a refusal undoes all of it
      expect((await service(`update compensation_details set base_salary = 7000 where employee_id = '${t}' and is_current`)).message).toMatch(TWO_PERSON);
      expect((await service(insert(t, U.sys))).message).toMatch(TWO_PERSON);
      expect([await state(t), await state(t2)]).toEqual(before);
      await call(U.hrA, `withdraw_pay_change('${waiting.approval_id}')`);
      await call(U.hrA2, `dismiss_employment_change('${scheduled.event_id}')`);
    });

    it("the internal functions that write pay cannot be called by anyone signed in", async () => {
      const t = await fresh();
      for (const expr of [`_hr_apply_career_event('${id()}')`, `_hr_set_current_pay('${t}', '${TODAY}', 9000, '{}'::jsonb, 'AED', '${U.hrA}')`,
        `_hr_correct_pay('${(await current(t)).id}', null, 9000, null, 'Entered wrongly at joining', 'key-${id()}', '${U.hrA}', true)`, `apply_due_employment_changes(now())`]) {
        for (const u of [U.hrA, U.finA]) expect((await fail(rows(u, `select ${expr}`))).code, expr).toBe("42501");
      }
      expect(await pay(t)).toBe(5000);
    });

    it("the first pay record of a new employee is set-up, not a change: one person records it; the owner's own SQL is not blocked", async () => {
      const emp = id();
      await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ('${emp}', null, 'PAY-NEW', '${CO.a}', 'AE', 'Fictional', 'Joiner', '2026-01-01', 'Technician')`);
      expect((await run(U.hrA, `insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${emp}', '2026-01-01', 4000, '{}', 'AED', '${U.hrA}')`)).rowCount).toBe(1);
      expect((await fail(run(U.hrA, `insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${emp}', '2026-02-01', 4500, '{}', 'AED', '${U.hrA}')`))).code).toBe("42501");
      // The same through the form ("Add salary"): the first salary is in force at once, and the next change to it waits for a second person.
      const joiner = id();
      await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ('${joiner}', null, 'PAY-NEW2', '${CO.a}', 'AE', 'Fictional', 'Joiner Two', '2026-01-01', 'Technician')`);
      expect(await call<Row>(U.hrA, change(joiner, "2026-01-01", null, 4200, null, null))).toMatchObject({ status: "applied", pay_changed: true });
      expect(await pay(joiner)).toBe(4200);
      expect((await admin(`select count(*)::int n from pay_change_approvals where employee_id = '${joiner}'`))[0]!.n).toBe(0);
      expect((await call<Row>(U.hrA, change(joiner, TODAY, null, 4800))).status).toBe("awaiting_approval");
      expect(await pay(joiner)).toBe(4200);
      // The owner's SQL (no sign-in at all) is accepted; rolled back here so the verify pack below still reads a clean database.
      const owner = await db.seed(`begin; update compensation_details set base_salary = 4100 where employee_id = '${emp}' returning id; rollback;`) as unknown as { rowCount: number }[];
      expect(owner[1]!.rowCount).toBe(1);
      expect(await pay(emp)).toBe(4000);
    });
  });

  // ----------------------------------------------------------------------------------------------------------------- payroll kept
  it("an approved payroll run that covers the period is shown to the approver and is not touched by the change", async () => {
    const t = await fresh();
    const runId = id();
    const now = new Date();
    await admin(`insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by, sent_at) values ('${runId}', '${CO.a}', ${now.getUTCMonth() + 1}, ${now.getUTCFullYear()}, 'approved', '${U.finA}', now());
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, created_by) values ('${runId}', '${t}', 'reimbursement', 321.5, 'AED', 'reimbursement_claim', '${id()}', '${U.finA}')`);
    const payroll = async () => JSON.stringify(await admin(`select (select to_jsonb(r) from payroll_export_runs r where r.id = '${runId}') as run, (select jsonb_agg(to_jsonb(l) order by l.id) from payroll_export_lines l where l.run_id = '${runId}') as lines`));
    const before = await payroll();
    const r = await prepare(U.hrA, t, 6500);
    const shown = (await rows<{ v: Row[] }>(U.finA, `select list_pay_change_approvals('${t}') as v`))[0]!.v[0]!;
    expect(shown.approved_payroll_runs).toHaveLength(1);
    expect(shown.approved_payroll_runs[0]).toMatchObject({ run_id: runId, period_month: now.getUTCMonth() + 1, period_year: now.getUTCFullYear() });
    expect(await call<Row>(U.finA, decide(r.approval_id))).toMatchObject({ result: "approved_in_force" });
    expect(await pay(t)).toBe(6500);
    expect(await payroll()).toBe(before);
  });

  // ---------------------------------------------------------------------------------- one holder only: who resolves it, and a named alternate
  describe("a company with one authorised person", () => {
    let waiting: Row;
    let grantId: string;
    const unrelated = `select has_role('line_manager', '${CO.a}') as mgr, (select count(*)::int from employees where id = '${E.alt}') as own`;

    it("the change is saved and waits; the screen says nobody else can approve it and who can resolve that; the lone holder cannot approve it", async () => {
      waiting = await call<Row>(U.hrB, change(E.empB, TODAY, null, 5500));
      expect(waiting).toMatchObject({ status: "awaiting_approval", approvers: [], resolvers: ["Fictional sys"] });
      const shown = (await rows<{ v: Row[] }>(U.hrB, `select list_pay_change_approvals('${E.empB}') as v`))[0]!.v[0]!;
      expect(shown).toMatchObject({ my_part: "prepared", approvers: [], resolvers: ["Fictional sys"] });
      expect(shown.next_step).toBe("Nobody else can approve this for Fictional Pay Beta LLC yet: no second HR Admin or Finance holder exists apart from the person who prepared it and the employee. "
        + "A System Administrator (Fictional sys) can give the HR Admin or Finance role for this company to a named alternate in People & Access, HR roles. Nothing changes until then.");
      expect((await fail(call(U.hrB, decide(waiting.approval_id)))).code).toBe("42501");
      expect((await fail(call(U.sys, decide(waiting.approval_id)))).code).toBe("42501");        // a System Administrator grants access; the role itself decides pay
      expect((await fail(call(U.hrA2, decide(waiting.approval_id)))).code).toBe("42501");       // another company's HR Admin
      expect((await fail(call(U.alt, decide(waiting.approval_id)))).code).toBe("42501");        // the future alternate, before any grant
      expect(await pay(E.empB)).toBe(5500 - 500);
    });

    it("the lone holder cannot make themselves or anyone else the second person", async () => {
      const before = JSON.stringify(await admin(`select user_id, role, company_id, revoked_at from user_roles order by 1, 2, 3`));
      expect((await fail(run(U.hrB, `insert into user_roles (user_id, role, company_id) values ('${U.hrB}', 'finance', '${CO.b}')`))).code).toBe("42501");
      expect((await fail(run(U.hrB, `insert into user_roles (user_id, role, company_id) values ('${U.alt}', 'finance', '${CO.b}')`))).code).toBe("42501");
      expect(JSON.stringify(await admin(`select user_id, role, company_id, revoked_at from user_roles order by 1, 2, 3`))).toBe(before);
    });

    it("a System Administrator names an alternate for that one company; in the session they already have, the alternate approves, and gains nothing else", async () => {
      await run(U.sys, `insert into user_roles (user_id, role, company_id) values ('${U.alt}', 'finance', '${CO.b}')`);
      grantId = (await admin(`select id from user_roles where user_id = '${U.alt}' and role = 'finance' and company_id = '${CO.b}' and revoked_at is null`))[0]!.id;
      expect((await admin(`select granted_by from user_roles where id = '${grantId}'`))[0]!.granted_by).toBe(U.sys);
      const shown = (await rows<{ v: Row[] }>(U.alt, `select list_pay_change_approvals() as v`))[0]!.v;
      expect(shown.map((x) => [x.id, x.my_part])).toEqual([[waiting.approval_id, "approve"]]);                 // company Beta only; nothing of company Alpha
      expect((await rows(U.alt, `select has_role('finance', '${CO.a}') as fin_a, has_role('hr_admin', '${CO.b}') as hr_b`))[0]).toEqual({ fin_a: false, hr_b: false });
      expect((await rows<{ v: Row[] }>(U.hrB, `select list_pay_change_approvals('${E.empB}') as v`))[0]!.v[0]).toMatchObject({ approvers: ["Fictional alt"] });
      expect(await call<Row>(U.alt, decide(waiting.approval_id))).toMatchObject({ result: "approved_in_force", decided_by_name: "Fictional alt" });
      expect(await pay(E.empB)).toBe(5500);
      expect((await rows(U.alt, unrelated))[0]).toEqual({ mgr: true, own: 1 });
    });

    it("the grant is removed while the alternate's session is open: their very next action is refused, nothing is written, and their unrelated access is as it was", async () => {
      const t = await fresh(CO.b);
      const next = await prepare(U.hrB, t, 5600);
      const otherGrants = JSON.stringify(await admin(`select id, role, company_id, revoked_at from user_roles where user_id = '${U.alt}' and id <> '${grantId}' order by id`));
      const before = await state(t);
      // One open session: the alternate reads the waiting change, the grant is revoked by the System Administrator, the alternate presses Approve.
      const outcome = await db.asUserCommit(U.alt, async (q) => {
        const seen = (await q(`select list_pay_change_approvals('${t}') as v`)).rows[0]!.v as Row[];
        await call(U.sys, `revoke_role_grant('${grantId}')`);
        try { await q(`savepoint s`); await q(`select ${decide(next.approval_id)}`); return { seen: seen[0]!.my_part, code: "ok" }; }
        catch (e) { await q(`rollback to savepoint s`); return { seen: seen[0]!.my_part, code: (e as { code?: string }).code }; }
      });
      expect(outcome).toEqual({ seen: "approve", code: "42501" });
      expect(await state(t)).toBe(before);
      expect((await fail(call(U.alt, decide(next.approval_id)))).code).toBe("42501");
      expect((await rows<{ v: Row[] }>(U.alt, `select list_pay_change_approvals() as v`))[0]!.v).toEqual([]);
      expect(await rows(U.alt, `select id from compensation_details where employee_id = '${t}'`)).toEqual([]);
      expect((await rows(U.alt, unrelated))[0]).toEqual({ mgr: true, own: 1 });
      expect(JSON.stringify(await admin(`select id, role, company_id, revoked_at from user_roles where user_id = '${U.alt}' and id <> '${grantId}' order by id`))).toBe(otherGrants);
      expect(await approval(waiting.approval_id)).toMatchObject({ status: "applied", decided_by: U.alt });   // what was approved while the grant stood stays approved
      expect((await rows<{ v: Row[] }>(U.hrB, `select list_pay_change_approvals('${t}') as v`))[0]!.v[0]!.next_step).toMatch(/^Nobody else can approve this for Fictional Pay Beta LLC yet/);
      await call(U.hrB, `withdraw_pay_change('${next.approval_id}')`);
    });
  });

  // ------------------------------------------------------------------------- an HR person's own pay: the case, the manager, and the control
  describe("an HR Admin's own pay case, end to end", () => {
    let caseId: string;
    let paid: Row;
    const ask = (key: string) => call<Row>(U.hrA, `request_personal_correction('pay_input', 'Housing allowance', 'Housing 1,000', 'Housing 1,500', '+500', '${TODAY}', 'The signed letter says 1,500.', '${key}')`);
    const cases = async () => JSON.stringify(await admin(`select * from personal_correction_requests order by created_at, id`));

    it("the case goes to the requester's CURRENT reporting manager, who sees the case and nothing of the pay record", async () => {
      const sent = await ask(`k-${id()}`);
      caseId = sent.id;
      expect(sent).toMatchObject({ result: "sent", status: "waiting", route_state: "with_reviewer", route_source: "manager", handler_name: "Fictional mgr" });
      expect((await rows(U.mgr, `select id from personal_correction_requests`)).map((r) => r.id)).toEqual([caseId]);
      expect(await rows(U.mgr, `select id from compensation_details where employee_id = '${E.hrA}'`)).toEqual([]);
      expect(await rows(U.mgr, `select id from pay_change_approvals`)).toEqual([]);
      expect((await rows<{ v: Row[] }>(U.mgr, `select list_pay_change_approvals('${E.hrA}') as v`))[0]!.v).toEqual([]);
      expect(await rows(U.mgr, `select id from compensation_corrections where employee_id = '${E.hrA}'`)).toEqual([]);
    });

    it("the manager changes while the case waits: the former manager's decision is refused and they lose sight of it; the new manager decides", async () => {
      await run(U.hrA2, `update employees set manager_id = '${E.mgr2}' where id = '${E.hrA}'`);
      const before = await cases();
      const pay0 = await state(E.hrA);
      const stale = await fail(call(U.mgr, `decide_personal_correction('${caseId}', 'approved', 'Decided from a page opened before the change')`));
      expect(stale.code).toBe("42501");
      expect(await rows(U.mgr, `select id from personal_correction_requests where id = '${caseId}'`)).toEqual([]);
      expect(await cases()).toBe(before);
      expect((await rows<{ v: Row[] }>(U.hrA, `select list_personal_corrections() as v`))[0]!.v.find((c) => c.id === caseId)).toMatchObject({ handler_name: "Fictional mgr2" });
      expect(await call<Row>(U.mgr2, `decide_personal_correction('${caseId}', 'approved', 'Agreed against the signed letter.')`)).toMatchObject({ status: "approved" });
      // The manager's decision is about the CASE. It moved no pay and created no pay change.
      expect(await state(E.hrA)).toBe(pay0);
      expect(await rows(U.mgr2, `select id from compensation_details where employee_id = '${E.hrA}'`)).toEqual([]);
    });

    it("the approved case alone changes nothing: a typed note, an unknown record and a pay change still waiting cannot close it", async () => {
      const before = await cases();
      expect((await fail(call(U.hrA2, `mark_personal_correction_applied('${caseId}', 'Housing allowance updated in April')`))).code).toBe("42883");
      expect((await fail(call(U.hrA2, `mark_personal_correction_applied('${caseId}', null, null)`))).message).toMatch(/A note is not enough/);
      expect((await fail(call(U.hrA2, `mark_personal_correction_applied('${caseId}', 'pay_change', '${id()}')`))).code).toBe("22023");
      expect((await rows<{ v: Row[] }>(U.hrA2, `select list_personal_correction_links('${caseId}') as v`))[0]!.v).toEqual([]);
      // The sensitive change itself: the requester cannot make it, a colleague prepares it, and it waits for a second person.
      expect((await fail(call(U.hrA, change(E.hrA, TODAY, null, 5500)))).code).toBe("42501");
      paid = await prepare(U.hrA2, E.hrA, 5500);
      expect(paid.approvers).toEqual(["Fictional finA"]);
      expect((await fail(call(U.hrA, decide(paid.approval_id)))).message).toMatch(/your own pay/);
      expect((await fail(call(U.hrA2, decide(paid.approval_id)))).message).toMatch(/You prepared this pay change/);
      expect((await fail(call(U.mgr2, decide(paid.approval_id)))).code).toBe("42501");            // deciding the case gives no right over the pay
      expect((await rows<{ v: Row[] }>(U.hrA2, `select list_personal_correction_links('${caseId}') as v`))[0]!.v).toEqual([]);
      expect((await fail(call(U.hrA2, `mark_personal_correction_applied('${caseId}', 'pay_change', '${paid.approval_id}')`))).message).toMatch(/only once a second authorised person approved it and it is in force/);
      expect(await cases()).toBe(before);
      expect(await pay(E.hrA)).toBe(5000);
    });

    it("once a second person approved the pay change and it is in force, that record closes the case; one change closes one case", async () => {
      expect(await call<Row>(U.finA, decide(paid.approval_id))).toMatchObject({ result: "approved_in_force" });
      expect(await pay(E.hrA)).toBe(5500);
      const options = (await rows<{ v: Row[] }>(U.hrA2, `select list_personal_correction_links('${caseId}') as v`))[0]!.v;
      expect(options).toHaveLength(1);
      expect(options[0]).toMatchObject({ change_kind: "pay_change", change_id: paid.approval_id });
      expect(options[0]!.label).toMatch(/^Pay change: basic 5000\.00 to 5500\.00 AED.*prepared by Fictional hrA2, approved by Fictional finA$/);
      expect((await fail(call(U.hrA, `mark_personal_correction_applied('${caseId}', 'pay_change', '${paid.approval_id}')`))).code).toBe("42501");
      expect(await call<Row>(U.hrA2, `mark_personal_correction_applied('${caseId}', 'pay_change', '${paid.approval_id}')`)).toMatchObject({ result: "marked", status: "applied", applied_change_kind: "pay_change", applied_change_id: paid.approval_id });
      expect(await call<Row>(U.hrA2, `mark_personal_correction_applied('${caseId}', 'pay_change', '${paid.approval_id}')`)).toMatchObject({ result: "already_marked" });
      // A second case cannot be closed with the same change.
      const second = (await ask(`k-${id()}`)).id as string;
      await call(U.mgr2, `decide_personal_correction('${second}', 'approved', null)`);
      expect((await rows<{ v: Row[] }>(U.finA, `select list_personal_correction_links('${second}') as v`))[0]!.v).toEqual([]);
      expect((await fail(call(U.finA, `mark_personal_correction_applied('${second}', 'pay_change', '${paid.approval_id}')`))).code).toBe("22023");
      expect((await admin(`select status from personal_correction_requests where id = '${second}'`))[0]!.status).toBe("approved");
    });
  });

  // -------------------------------------------------------------------------------------------- owner pack, repeat install, recovery
  describe("owner pack", () => {
    it("the preflight lists the companies with fewer than two authorised people, changes scheduled before the rule, and who can resolve it", async () => {
      const out = await admin<Row>(manual("hrb1_r95_00_preflight_readonly.sql"));
      const row = (no: number) => out.find((r) => Number(r.row_no) === no)!;
      expect(row(30).result).toBe("Fictional Pay Beta LLC (1)");          // one HR Admin, nobody else: named, with the count
      expect(row(30).check_name).toMatch(/System Administrator gives HR Admin or Finance for that company to a named alternate in People/);
      expect(row(31).result).toBe("none");                                // Alpha has three
      expect(Number(row(32).result)).toBeGreaterThanOrEqual(0);
      expect(row(34).result).toBe("1");                                   // the System Administrators who can grant the alternate
    });

    it("the verify file says PASS on every row, including after the migration is run a second time (nothing is duplicated)", async () => {
      const counts = async () => JSON.stringify(await admin(`select (select count(*) from pay_change_approvals) a, (select count(*) from compensation_details) c, (select count(*) from employee_career_events) e, (select count(*) from personal_correction_requests) r`));
      const before = await counts();
      const first = await admin<Row>(manual("hrb1_r95_20_verify_readonly.sql"));
      expect(first.filter((r) => r.result !== "PASS")).toEqual([]);
      expect(first.filter((r) => /^3[0-6] /.test(r.check_name))).toHaveLength(7);
      await db.applyMigration(MIGRATION);
      expect(await counts()).toBe(before);
      expect((await admin<Row>(manual("hrb1_r95_20_verify_readonly.sql"))).filter((r) => r.result !== "PASS")).toEqual([]);
    });

    it("a pay change scheduled BEFORE the rule gets a waiting approval at install and is held until a second person approves it", async () => {
      const t = await fresh();
      // As it was saved by the earlier build: rules off, one HR Admin, scheduled, no approval.
      await admin(`update hr_personal_adjustment_settings set enforce = false`);
      const old = await call<Row>(U.hrA, change(t, day(12), null, 6600));
      await admin(`update hr_personal_adjustment_settings set enforce = true`);
      expect(old.status).toBe("scheduled");
      expect((await admin(`select count(*)::int n from pay_change_approvals where employee_id = '${t}'`))[0]!.n).toBe(0);
      await db.applyMigration(MIGRATION);
      const a = (await admin(`select * from pay_change_approvals where career_event_id = '${old.event_id}'`))[0]!;
      expect(a).toMatchObject({ status: "waiting", prepared_by: U.hrA, kind: "change", reason: "Annual review, agreed uplift" });
      await admin(`select apply_due_employment_changes(now() + interval '20 days')`);
      expect(await pay(t)).toBe(5000);
      expect((await fail(call(U.hrA, decide(a.id)))).code).toBe("42501");
      expect(await call<Row>(U.finA, decide(a.id))).toMatchObject({ result: "approved_scheduled" });
      await admin(`select apply_due_employment_changes(now() + interval '20 days')`);
      expect(await pay(t)).toBe(6600);
    });

    it("forward recovery stops while a pay change is waiting; with none waiting it switches the rules off and the earlier one-person behaviour returns; switching back on restores the rule", async () => {
      const t = await fresh();
      const r = await prepare(U.hrA, t, 6700);
      const stop = await fail(db.seed(manual("hrb1_r95_90_forward_recovery.sql")));
      await Promise.all(Array.from({ length: 12 }, () => db.seed("rollback")));   // the file opened a transaction and stopped inside it: close it on whichever connection ran it
      expect(stop.message).toMatch(/Forward recovery stopped: \d+ pay change\(s\) or correction\(s\) are still waiting for a second person's approval/);
      expect((await admin(`select enforce from hr_personal_adjustment_settings`))[0]!.enforce).toBe(true);
      await call(U.hrA, `withdraw_pay_change('${r.approval_id}')`);
      const open = await admin(`select id, prepared_by from pay_change_approvals where status = 'waiting'`);
      for (const o of open) await call(o.prepared_by, `withdraw_pay_change('${o.id}')`);
      await db.seed(manual("hrb1_r95_90_forward_recovery.sql"));
      await db.seed(manual("hrb1_r95_90_forward_recovery.sql"));   // a repeat changes nothing more
      expect((await admin(`select enforce from hr_personal_adjustment_settings`))[0]!.enforce).toBe(false);
      expect((await admin(`select count(*)::int n from pay_change_approvals`))[0]!.n).toBeGreaterThan(10);   // nothing recorded is removed
      expect(await call<Row>(U.hrA, change(t, TODAY, null, 6700))).toMatchObject({ status: "applied" });
      expect(await pay(t)).toBe(6700);
      expect((await fail(call(U.finA, decide(r.approval_id)))).message).toMatch(/switched off/);
      expect((await run(U.hrA, `update compensation_details set base_salary = 6750 where employee_id = '${t}' and is_current`)).rowCount).toBe(1);   // the direct write is accepted again
      const off = await admin<Row>(manual("hrb1_r95_20_verify_readonly.sql"));
      expect(off.filter((x) => x.result !== "PASS").map((x) => x.check_name.slice(0, 2))).toEqual(["01", "35"]);   // switched off, and pay written without an approval meanwhile: both reported
      await admin(`update hr_personal_adjustment_settings set enforce = true`);
      expect((await fail(run(U.hrA, `update compensation_details set base_salary = 6900 where employee_id = '${t}' and is_current`))).code).toBe("42501");
      expect((await call<Row>(U.hrA, change(t, TODAY, null, 6800))).status).toBe("awaiting_approval");
      expect(await pay(t)).toBe(6750);
    });
  });
});
