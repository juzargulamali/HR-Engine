import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// HR Batch 1, R0E (migration 20270126000700_hr_personal_adjustments_scoped_approvals.sql), against a real Postgres. Fictional data throughout.
//   1. Own job and pay: nobody creates, schedules, corrects or cancels a change on their own record, by the function, a direct table write,
//      the scheduled applier or a row that names them as preparer; one role or several, the answer is the same. Others in scope still can.
//   2. Roles: nobody grants themselves a role; the real grantor is recorded.
//   3. Manual absence cover: a substitute granted one role for one company gains only that; revoking only that grant removes it on the very
//      next request while earlier unrelated rights and the absent person's grants are untouched.
//   4. Reporting lines: a self or circular line is refused on every path; nobody changes their own manager; is_manager_of cannot loop.
//   5. An HR or Finance person's own correction request: decided by the CURRENT manager, re-routed by a manager change, kept when nobody
//      eligible can decide, never decided, arranged or marked by the requester, invisible to another company and to uninvolved people.

const id = () => randomUUID();
const MIG = "20270126000700_hr_personal_adjustments_scoped_approvals.sql";
const CO = { a: id(), b: id() };
const U = { sys1: id(), sys2: id(), hrA: id(), hrA2: id(), finA: id(), multi: id(), mgr: id(), mgr2: id(), emp: id(), sub: id(), hrB: id(), mgrB: id(), empB: id(), ceo: id() };
const E = { hrA: id(), hrA2: id(), finA: id(), multi: id(), mgr: id(), mgr2: id(), emp: id(), sub: id(), hrB: id(), mgrB: id(), empB: id(), ceo: id(), x: id(), y: id(), z: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TODAY = day(0);
const SELF = /your own|own record|prepared by the employee|cannot prepare their own/i;
const manual = (f: string) => readFileSync(path.join(__dirname, "../../../supabase/manual-sql", f), "utf8");

describe("HR Batch 1 R0E: personal adjustments, roles, cover, reporting lines and own correction requests", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  /** One committed request as this person, exactly as sent. */
  const once = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  /**
   * One committed request as this person. Round 2 (Q24): when the request prepared a pay change or correction that now waits for a second
   * person, the first other authorised person of company Alpha who may approve it does so, and the answer is given in the earlier words
   * (applied or scheduled). The two-person rule itself is tested in hr_pay_change_two_person.rls.test.ts.
   */
  const call = async <T = Row>(user: string, expr: string): Promise<T> => {
    const r = await once<Row>(user, expr);
    if (!r || typeof r !== "object" || r.status !== "awaiting_approval") return r as T;
    for (const second of [U.hrA2, U.hrA, U.finA, U.multi].filter((u) => u !== user)) {
      try {
        const d = await once<Row>(second, `decide_pay_change('${r.approval_id}', 'approved', null)`);
        return { ...r, status: r.event_id ? (d.result === "approved_in_force" ? "applied" : "scheduled") : "applied", correction_id: d.applied_correction_id } as T;
      } catch (e) { if ((e as { code?: string }).code !== "42501") throw e; }
    }
    throw new Error("no second authorised person could approve the pay change in this fixture");
  };
  const run = (user: string, sql: string) => db.asUserCommit(user, (q) => q(sql));
  /** A request that is always rolled back: a probe of what this person may do right now. */
  const probe = async (user: string, sql: string) => { try { await db.asUser(user, (q) => q(sql)); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const rows = async <T = Row>(user: string, sql: string) => db.asUser(user, async (q) => (await q(sql)).rows as T[]);
  const fail = async (p: Promise<unknown>) => { try { await p; return { code: "ok", message: "" }; } catch (e) { return { code: (e as { code?: string }).code ?? "?", message: (e as Error).message }; } };
  /** Everything a pay or job change could touch for one employee, as text: identical before and after a refusal. */
  const payState = async (emp: string) => JSON.stringify(await admin(`
    select (select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at, c.id), '[]') from compensation_details c where c.employee_id = '${emp}') as pay,
           (select coalesce(jsonb_agg(to_jsonb(v) order by v.created_at, v.id), '[]') from employee_career_events v where v.employee_id = '${emp}') as events,
           (select coalesce(jsonb_agg(to_jsonb(k) order by k.corrected_at, k.id), '[]') from compensation_corrections k where k.employee_id = '${emp}') as corrections,
           (select to_jsonb(e) - 'updated_at' from employees e where e.id = '${emp}') as employee`));
  const roleState = async () => JSON.stringify(await admin(`select user_id, role, company_id, country_code, granted_by, revoked_at from user_roles order by user_id, role, company_id nulls first, granted_at`));
  const lineState = async () => JSON.stringify(await admin(`select id, manager_id from employees order by id`));
  const caseState = async () => JSON.stringify(await admin(`select * from personal_correction_requests order by created_at, id`));
  const change = (emp: string, date: string, title: string | null, basic: number | null) => `record_employment_change('${emp}', '${date}', ${title === null ? "null" : `'${title}'`}, ${basic === null ? "null" : basic}, null, 'Fixture change, agreed')`;
  const payId = async (emp: string) => (await admin<{ id: string }>(`select id from compensation_details where employee_id = '${emp}' and is_current`))[0]!.id;
  const rulesOff = (sql: string) => admin(`update hr_personal_adjustment_settings set enforce = false; ${sql}; update hr_personal_adjustment_settings set enforce = true;`);
  const request = (user: string, category: string, key: string, subject = "March attendance, 14 March") =>
    call(user, `request_personal_correction('${category}', '${subject}', 'Clock-out 14:00', 'Clock-out 18:00', '+4 hours', '${TODAY}', 'Left at 18:00; the punch was missed.', '${key}')`);

  beforeAll(async () => {
    await db.setup();
    const users = Object.entries(U).map(([k, v]) => `('${v}', '${k}@r0e.example.test')`).join(", ");
    const emps = (Object.keys(E) as (keyof typeof E)[]).map((k, i) => {
      const co = ["hrB", "mgrB", "empB"].includes(k) ? CO.b : CO.a;
      const user = (U as Record<string, string>)[k];
      return `('${E[k]}', ${user ? `'${user}'` : "null"}, 'R0E-${String(i + 1).padStart(3, "0")}', '${co}', 'AE', 'Fictional', '${k.toUpperCase()}', '2024-01-01', 'Role ${k}')`;
    }).join(", ");
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional R0E Alpha LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional R0E Beta LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${users};
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional ' || split_part(email, '@', 1) where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ${emps};
      update employees set manager_id = '${E.mgr}' where id in ('${E.hrA}', '${E.emp}', '${E.multi}', '${E.sub}');
      update employees set manager_id = '${E.ceo}' where id in ('${E.mgr}', '${E.mgr2}', '${E.hrA2}');
      update employees set manager_id = '${E.mgrB}' where id in ('${E.hrB}', '${E.empB}');
      insert into user_roles (user_id, role, company_id) values
        ('${U.sys1}', 'sys_admin', null), ('${U.sys2}', 'sys_admin', null),
        ('${U.hrA}', 'hr_admin', '${CO.a}'), ('${U.hrA2}', 'hr_admin', '${CO.a}'), ('${U.finA}', 'finance', '${CO.a}'),
        ('${U.multi}', 'hr_admin', '${CO.a}'), ('${U.multi}', 'finance', '${CO.a}'), ('${U.multi}', 'line_manager', '${CO.a}'), ('${U.multi}', 'sys_admin', null),
        ('${U.mgr}', 'line_manager', '${CO.a}'), ('${U.mgr2}', 'line_manager', '${CO.a}'), ('${U.emp}', 'employee', '${CO.a}'),
        ('${U.sub}', 'employee', '${CO.a}'), ('${U.sub}', 'finance', '${CO.b}'),
        ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.mgrB}', 'line_manager', '${CO.b}'), ('${U.empB}', 'employee', '${CO.b}'), ('${U.ceo}', 'ceo', null);
      insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, bank_iban, created_by)
        select e.id, '2024-01-01', 5000, '{"other": 100}', 'AED', 'AE070331234567890123456', '${U.sys1}' from employees e;
    `);
  }, 120_000);

  afterAll(async () => { await db.teardown(); });

  // ------------------------------------------------------------------------------------------------------------------ 1. own job and pay
  describe("own job and pay", () => {
    it("the migration is safe to run a second time", async () => {
      await db.applyMigration(MIG);
      await db.applyMigration(MIG);
      expect((await admin(`select count(*)::int n from pg_trigger where tgname in ('compensation_details_no_self_change', 'employee_career_events_no_self_change', 'employees_no_self_employment_change', 'user_roles_no_self_grant', 'employees_reporting_line_guard') and not tgisinternal`))[0]!.n).toBe(5);
    });

    it("an HR Admin cannot record a pay change, a job title change or a scheduled change on their own record through the function; nothing moves", async () => {
      const before = await payState(E.hrA);
      for (const expr of [change(E.hrA, TODAY, null, 9000), change(E.hrA, TODAY, "Director", null), change(E.hrA, day(30), "Director", 9000), change(E.hrA, day(30), null, 9000)]) {
        const r = await fail(call(U.hrA, expr));
        expect(r.code, expr).toBe("42501");
        expect(r.message).toMatch(SELF);
      }
      expect(await payState(E.hrA)).toBe(before);
    });

    it("Finance cannot change their own pay, and a person holding HR Admin, Finance, line manager and System Administrator together gets the same answer", async () => {
      for (const [user, emp] of [[U.finA, E.finA], [U.multi, E.multi]] as const) {
        const before = await payState(emp);
        expect((await fail(call(user, change(emp, TODAY, null, 9000)))).code).toBe("42501");
        expect((await fail(call(user, change(emp, day(20), null, 9000)))).code).toBe("42501");
        expect((await fail(call(user, `correct_pay_record('${await payId(emp)}', null, 9000, null, 'Entered wrongly at joining', '${id()}')`))).code).toBe("42501");
        expect(await payState(emp)).toBe(before);
      }
    });

    it("the pay correction function refuses the person's own pay record and writes no correction", async () => {
      const before = await payState(E.hrA);
      const r = await fail(call(U.hrA, `correct_pay_record('${await payId(E.hrA)}', null, 8000, null, 'Entered wrongly at joining', '${id()}')`));
      expect(r.code).toBe("42501");
      expect(r.message).toMatch(SELF);
      expect(await payState(E.hrA)).toBe(before);
    });

    it("direct table writes on the person's own record are refused: a new pay row, a change of salary, allowance or bank details, a pay row removal and a job event", async () => {
      const before = await payState(E.hrA);
      const own = await payId(E.hrA);
      for (const sql of [
        `insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${E.hrA}', '${TODAY}', 9000, '{}', 'AED', '${U.hrA}')`,
        `insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${E.hrA}', '${TODAY}', 9000, '{}', 'AED', '${U.hrA2}')`,
        `update compensation_details set base_salary = 9000 where id = '${own}'`,
        `update compensation_details set allowances = '{"other": 900}' where id = '${own}'`,
        `update compensation_details set bank_iban = 'AE000000000000000000001' where id = '${own}'`,
        `insert into employee_career_events (employee_id, event_type, effective_date, new_job_title, created_by) values ('${E.hrA}', 'title_change', '${TODAY}', 'Director', '${U.hrA}')`,
      ]) {
        const r = await fail(run(U.hrA, sql));
        expect(r.code, sql).toBe("42501");
      }
      // A removal has no policy at all (nobody deletes a pay row through the app), and the guard refuses it for the owner connection acting as that person too.
      expect((await db.asUser(U.hrA, (q) => q(`delete from compensation_details where id = '${own}'`))).rowCount).toBe(0);
      expect(await payState(E.hrA)).toBe(before);
    });

    it("an HR Admin cannot change their own job title, hire date or employment type on the employee row, and still edits their own contact details", async () => {
      const before = await payState(E.hrA);
      for (const set of [`job_title = 'Director'`, `hire_date = '2020-01-01'`, `employment_type = 'contractor'`]) {
        const r = await fail(run(U.hrA, `update employees set ${set} where id = '${E.hrA}'`));
        expect(["42501", "22P02"], set).toContain(r.code);
      }
      expect(await payState(E.hrA)).toBe(before);
      expect(await probe(U.hrA, `update employees set phone = '+971500000001' where id = '${E.hrA}'`)).toBe("ok");
      expect(await probe(U.hrA, `update employees set job_title = 'Senior Technician' where id = '${E.emp}'`)).toBe("ok");   // someone else, in scope
    });

    it("HR and Finance still correct OTHER people in their company, and not another company's", async () => {
      expect(await call(U.hrA, change(E.emp, TODAY, "Senior Technician", 5600))).toMatchObject({ status: "applied", pay_changed: true });
      expect(await call(U.finA, change(E.emp, TODAY, null, 5700))).toMatchObject({ status: "applied" });
      expect(await call(U.hrA2, change(E.hrA, TODAY, null, 5200))).toMatchObject({ status: "applied" });   // a colleague changes the HR Admin's pay
      expect(await call(U.finA, `correct_pay_record('${await payId(E.hrA2)}', null, 5100, null, 'Entered wrongly at joining', '${id()}')`)).toMatchObject({ status: "applied" });
      expect((await fail(call(U.hrB, change(E.emp, TODAY, null, 9999)))).code).toBe("42501");
    });

    it("a person cannot cancel a scheduled change on their own record; a colleague can", async () => {
      const ev = (await call<Row>(U.hrA2, change(E.hrA, day(40), null, 4000))).event_id as string;   // a scheduled pay cut, prepared by a colleague
      const before = await payState(E.hrA);
      const r = await fail(call(U.hrA, `dismiss_employment_change('${ev}')`));
      expect(r.code).toBe("42501");
      expect(await payState(E.hrA)).toBe(before);
      expect(await call(U.hrA2, `dismiss_employment_change('${ev}')`)).toMatchObject({ status: "cancelled" });
    });

    it("a scheduled change a person prepared for themselves earlier is never applied by the daily job: it is held with a reason, and their pay and title do not move", async () => {
      // Rows as they could exist from before this rule (the rule is switched off only to plant them): one prepared while HR Admin, one prepared by a person who gained the role later.
      const evHr = id(), evEmp = id();
      await rulesOff(`
        insert into employee_career_events (id, employee_id, event_type, effective_date, new_job_title, previous_base_salary, new_base_salary, new_allowances, currency, created_by, applied_at, base_compensation_id)
          values ('${evHr}', '${E.multi}', 'promotion', '${day(-1)}', 'Chief of Everything', 5000, 20000, '{}', 'AED', '${U.multi}', null, '${await payId(E.multi)}');
        insert into employee_career_events (id, employee_id, event_type, effective_date, new_job_title, created_by, applied_at)
          values ('${evEmp}', '${E.sub}', 'title_change', '${day(-1)}', 'Self Promoted', '${U.sub}', null)`);
      const colleague = (await call<Row>(U.hrA2, change(E.mgr, day(5), "Operations Manager", null))).event_id as string;
      const before = JSON.stringify(await admin(`select id, job_title from employees where id in ('${E.multi}', '${E.sub}') order by id`)) + JSON.stringify(await admin(`select id, base_salary, is_current from compensation_details where employee_id in ('${E.multi}', '${E.sub}') order by id`));
      const out = (await admin<{ v: Row }>(`select apply_due_employment_changes('${day(10)} 12:00:00+00'::timestamptz) as v`))[0]!.v;
      expect(out).toMatchObject({ applied: 1, conflicts: 2, failed: 0 });
      const held = await admin(`select id, applied_at, conflict_reason from employee_career_events where id in ('${evHr}', '${evEmp}')`);
      for (const h of held) { expect(h.applied_at).toBeNull(); expect(h.conflict_reason).toMatch(/prepared by the employee it concerns/); }
      expect(JSON.stringify(await admin(`select id, job_title from employees where id in ('${E.multi}', '${E.sub}') order by id`)) + JSON.stringify(await admin(`select id, base_salary, is_current from compensation_details where employee_id in ('${E.multi}', '${E.sub}') order by id`))).toBe(before);
      expect((await admin(`select applied_at from employee_career_events where id = '${colleague}'`))[0]!.applied_at).not.toBeNull();   // the colleague-prepared change applied
      // A second run changes nothing more, and the person cannot cancel-and-keep or apply their own held change.
      expect((await admin<{ v: Row }>(`select apply_due_employment_changes('${day(11)} 12:00:00+00'::timestamptz) as v`))[0]!.v).toMatchObject({ applied: 0, conflicts: 2 });
      expect((await fail(call(U.multi, `dismiss_employment_change('${evHr}')`))).code).toBe("42501");
      expect(await call(U.hrA2, `dismiss_employment_change('${evHr}')`)).toMatchObject({ status: "cancelled" });
      expect(await call(U.hrA2, `dismiss_employment_change('${evEmp}')`)).toMatchObject({ status: "cancelled" });
    });

    it("an import or back-office write that names the employee as the preparer of their own change is refused, with or without a signed-in person; one prepared by someone else is accepted", async () => {
      const before = await payState(E.emp);
      const asOwner = await fail(admin(`insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by, is_current) values ('${E.emp}', '${TODAY}', 9000, '{}', 'AED', '${U.emp}', false)`));
      expect(asOwner.code).toBe("42501");
      expect(asOwner.message).toMatch(SELF);
      expect((await fail(admin(`insert into employee_career_events (employee_id, event_type, effective_date, new_job_title, created_by, applied_at) values ('${E.emp}', 'title_change', '${day(3)}', 'Self Made', '${U.emp}', null)`))).code).toBe("42501");
      expect(await payState(E.emp)).toBe(before);
      await admin(`begin; insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by, is_current) values ('${E.emp}', '2023-01-01', 4000, '{}', 'AED', '${U.hrA}', false); rollback;`);
    });
  });

  // ------------------------------------------------------------------------------------------------------------------------- 2. roles
  describe("roles", () => {
    it("a System Administrator cannot grant themselves any role at any scope; the grant list is unchanged", async () => {
      const before = await roleState();
      for (const sql of [
        `insert into user_roles (user_id, role, company_id) values ('${U.sys1}', 'hr_admin', '${CO.a}')`,
        `insert into user_roles (user_id, role, company_id) values ('${U.sys1}', 'finance', null)`,
        `insert into user_roles (user_id, role, company_id) values ('${U.sys1}', 'ceo', null)`,
        `insert into user_roles (user_id, role, company_id, granted_by) values ('${U.sys1}', 'finance', '${CO.b}', '${U.sys2}')`,
      ]) {
        const r = await fail(run(U.sys1, sql));
        expect(r.code, sql).toBe("42501");
        expect(r.message).toMatch(/cannot give yourself a role/);
      }
      expect(await roleState()).toBe(before);
    });

    it("an HR Admin cannot give themselves the roles they may give to others, and a multi-role administrator cannot widen their own scope", async () => {
      const before = await roleState();
      expect((await fail(run(U.hrA, `insert into user_roles (user_id, role, company_id) values ('${U.hrA}', 'line_manager', '${CO.a}')`))).code).toBe("42501");
      expect((await fail(run(U.multi, `insert into user_roles (user_id, role, company_id) values ('${U.multi}', 'hr_admin', null)`))).code).toBe("42501");
      expect((await fail(run(U.multi, `insert into user_roles (user_id, role, company_id) values ('${U.multi}', 'finance', '${CO.b}')`))).code).toBe("42501");
      expect(await roleState()).toBe(before);
    });

    it("a System Administrator still grants a role to someone else; the grantor recorded is the real signer, and naming another grantor is refused", async () => {
      await run(U.sys1, `insert into user_roles (user_id, role, company_id) values ('${U.empB}', 'line_manager', '${CO.b}')`);
      expect((await admin(`select granted_by from user_roles where user_id = '${U.empB}' and role = 'line_manager'`))[0]!.granted_by).toBe(U.sys1);
      const r = await fail(run(U.sys1, `insert into user_roles (user_id, role, company_id, granted_by) values ('${U.empB}', 'finance', '${CO.b}', '${U.sys2}')`));
      expect(r.code).toBe("42501");
      expect(r.message).toMatch(/recorded automatically/);
      // Two administrators can still grant each other: that is two people, and both grants are recorded against their real grantor.
      expect(await probe(U.sys2, `insert into user_roles (user_id, role, company_id) values ('${U.sys1}', 'finance', '${CO.b}')`)).toBe("ok");
    });

    it("the owner query lists every active grant that has no company, and only those", async () => {
      const listed = await admin<Row>(manual("hrb1_r95_30_global_role_grants_readonly.sql"));
      const expected = await admin<Row>(`select count(*)::int n from user_roles where revoked_at is null and company_id is null`);
      expect(listed.length).toBe(expected[0]!.n);
      expect(listed.some((r) => r.role === "ceo" && r.scope === "ALL COMPANIES")).toBe(true);
      expect(listed.every((r) => r.company_id == null)).toBe(true);
    });

    it("a country-only grant gives no company access (unchanged, and not widened)", async () => {
      const u = id();
      await admin(`insert into auth.users (id, email) values ('${u}', 'country@r0e.example.test'); update profiles set is_active = true, account_status = 'active' where id = '${u}';
                   insert into user_roles (user_id, role, company_id, country_code) values ('${u}', 'hr_admin', null, 'AE'), ('${u}', 'finance', null, 'AE');`);
      expect((await rows(u, `select has_role('hr_admin', '${CO.a}') as hr, has_role('finance', '${CO.a}') as fin`))[0]).toEqual({ hr: false, fin: false });
      expect((await fail(call(u, change(E.emp, TODAY, null, 9100)))).code).toBe("42501");
      expect((await rows(u, `select count(*)::int n from compensation_details`))[0]!.n).toBe(0);
    });
  });

  // ------------------------------------------------------------------------------------------------------------- 3. manual absence cover
  describe("manual absence cover (grant and revoke by hand)", () => {
    const hrAct = `select ${change(E.emp, TODAY, "Covered Title", null)}`;                 // needs HR Admin of Alpha
    const hrActB = `update employees set job_title = 'Beta Title' where id = '${E.empB}'`;      // needs HR Admin of Beta: the substitute must NOT gain this
    const earlier = `select ${change(E.empB, TODAY, null, 5050)}`;                           // the substitute's earlier, unrelated right: Finance of Beta
    let grantId = "";

    it("before cover the substitute has their earlier rights only", async () => {
      expect(await probe(U.sub, hrAct)).toBe("42501");
      expect(await probe(U.sub, earlier)).toBe("ok");
    });

    it("a System Administrator grants one role for one company to the substitute's own account: the substitute gains exactly that, in the session they already have", async () => {
      await run(U.sys1, `insert into user_roles (user_id, role, company_id) values ('${U.sub}', 'hr_admin', '${CO.a}')`);
      grantId = (await admin(`select id from user_roles where user_id = '${U.sub}' and role = 'hr_admin' and revoked_at is null`))[0]!.id;
      expect(await probe(U.sub, hrAct)).toBe("ok");                                          // the next request with the same sign-in works
      expect((await rows(U.sub, hrActB.replace("update", "update") + " returning id")).length).toBe(0);   // nothing in the other company
      expect((await rows(U.sub, `select has_role('hr_admin', '${CO.b}') as b, has_role('finance', '${CO.a}') as fin_a, has_role('sys_admin') as sys`))[0]).toEqual({ b: false, fin_a: false, sys: false });
      expect(await probe(U.sub, earlier)).toBe("ok");
    });

    it("cover never lets the substitute post their own adjustment or grant themselves more", async () => {
      const before = await payState(E.sub);
      expect((await fail(call(U.sub, change(E.sub, TODAY, "Head of HR", 9000)))).code).toBe("42501");
      expect((await fail(call(U.sub, `correct_pay_record('${await payId(E.sub)}', null, 9000, null, 'Entered wrongly at joining', '${id()}')`))).code).toBe("42501");
      expect((await fail(run(U.sub, `update employees set job_title = 'Head of HR' where id = '${E.sub}'`))).code).toBe("42501");
      expect((await fail(run(U.sub, `insert into user_roles (user_id, role, company_id) values ('${U.sub}', 'line_manager', '${CO.a}')`))).code).toBe("42501");
      expect(await payState(E.sub)).toBe(before);
      // Their own correction request goes to their manager; holding cover, they still cannot decide, arrange or mark it.
      const mine = await request(U.sub, "leave_balance", `cover-${id()}`, "Annual leave balance");
      expect(mine).toMatchObject({ route_state: "with_reviewer", handler_name: "Fictional MGR" });
      for (const expr of [`decide_personal_correction('${mine.id}', 'approved', null)`, `reassign_personal_correction('${mine.id}', '${E.mgr2}', 'Arranging my own reviewer')`, `mark_personal_correction_applied('${mine.id}', 'balance_review', '${id()}')`]) {
        expect((await fail(call(U.sub, expr))).code, expr).toBe("42501");
      }
      await call(U.sub, `withdraw_personal_correction('${mine.id}')`);
    });

    it("revoking only the added grant removes that access on the very next request; the earlier rights and the absent person's grants are untouched", async () => {
      const absentBefore = JSON.stringify(await admin(`select id, role, company_id, revoked_at from user_roles where user_id = '${U.hrA}' order by id`));
      const subOther = JSON.stringify(await admin(`select id, role, company_id, revoked_at from user_roles where user_id = '${U.sub}' and id <> '${grantId}' order by id`));
      expect((await fail(call(U.sub, `revoke_role_grant('${grantId}')`))).code).not.toBe("ok");   // the substitute cannot manage grants
      await call(U.sys1, `revoke_role_grant('${grantId}')`);
      expect(await probe(U.sub, hrAct)).toBe("42501");                                       // same sign-in, next request: refused
      expect((await rows(U.sub, `select has_role('hr_admin', '${CO.a}') as a`))[0]).toEqual({ a: false });
      expect((await rows(U.sub, `select count(*)::int n from compensation_details c join employees e on e.id = c.employee_id where e.company_id = '${CO.a}' and e.id <> '${E.sub}'`))[0]!.n).toBe(0);
      expect(await probe(U.sub, earlier)).toBe("ok");                                        // the unrelated right still works
      expect(JSON.stringify(await admin(`select id, role, company_id, revoked_at from user_roles where user_id = '${U.sub}' and id <> '${grantId}' order by id`))).toBe(subOther);
      expect(JSON.stringify(await admin(`select id, role, company_id, revoked_at from user_roles where user_id = '${U.hrA}' order by id`))).toBe(absentBefore);
      expect(await probe(U.hrA, hrAct)).toBe("ok");                                          // the absent person's own access is as it was
    });

    it("cover can be granted again after a revocation, and a second revocation of the same grant is refused without changing anything", async () => {
      await run(U.sys2, `insert into user_roles (user_id, role, company_id) values ('${U.sub}', 'hr_admin', '${CO.a}')`);
      expect(await probe(U.sub, hrAct)).toBe("ok");
      const again = (await admin(`select id from user_roles where user_id = '${U.sub}' and role = 'hr_admin' and revoked_at is null`))[0]!.id;
      await call(U.sys2, `revoke_role_grant('${again}')`);
      const before = await roleState();
      expect((await fail(call(U.sys2, `revoke_role_grant('${again}')`))).code).not.toBe("ok");
      expect(await roleState()).toBe(before);
      expect(await probe(U.sub, hrAct)).toBe("42501");
    });
  });

  // ------------------------------------------------------------------------------------------------------------------ 4. reporting lines
  describe("reporting lines", () => {
    it("a self or circular reporting line is refused by direct SQL, for an HR Admin and for a back-office write alike; nothing moves", async () => {
      const before = await lineState();
      // emp -> mgr -> ceo. Refused: emp reports to emp; ceo reports to emp (a circle of three); mgr reports to emp (a circle of two).
      for (const sql of [
        `update employees set manager_id = '${E.emp}' where id = '${E.emp}'`,
        `update employees set manager_id = '${E.emp}' where id = '${E.ceo}'`,
        `update employees set manager_id = '${E.emp}' where id = '${E.mgr}'`,
      ]) {
        expect((await fail(run(U.hrA2, sql))).code, sql).toBe("23514");
        expect((await fail(admin(sql))).code, sql).toBe("23514");
      }
      expect((await fail(admin(`insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id) values ('${E.z}', 'R0E-Z', '${CO.a}', 'AE', 'Fictional', 'Loop', '2024-01-01', '${E.z}')`))).code).toBe("23514");
      expect(await lineState()).toBe(before);
    });

    it("two changes that would close a circle between them cannot both succeed", async () => {
      // x and y report to nobody. One request sets x -> y while another sets y -> x.
      const a = db.asUserCommit(U.hrA2, async (q) => { await q(`update employees set manager_id = '${E.y}' where id = '${E.x}'`); await q(`select pg_sleep(0.4)`); });
      await new Promise((r) => setTimeout(r, 120));
      const b = fail(run(U.hrA, `update employees set manager_id = '${E.x}' where id = '${E.y}'`));
      await a;
      expect((await b).code).toBe("23514");
      expect(await admin(`select id from employees where id in ('${E.x}', '${E.y}') and manager_id is not null`)).toHaveLength(1);
      await admin(`update employees set manager_id = null where id in ('${E.x}', '${E.y}')`);
    });

    it("a person cannot change their own manager, HR Admin included; another HR Admin can, and the change is kept in the history", async () => {
      const before = await lineState();
      for (const to of [E.mgr2, E.hrA2, null]) {
        const r = await fail(run(U.hrA, `update employees set manager_id = ${to ? `'${to}'` : "null"} where id = '${E.hrA}'`));
        expect(r.code).toBe("42501");
        expect(r.message).toMatch(/your own reporting manager/);
      }
      expect(await lineState()).toBe(before);
      await run(U.hrA2, `update employees set manager_id = '${E.mgr2}' where id = '${E.hrA}'`);
      const log = await admin(`select actor_id, before_data ->> 'manager_id' as was, after_data ->> 'manager_id' as now from audit_log where table_name = 'employees' and record_id = '${E.hrA}' and action = 'update' order by occurred_at desc limit 1`);
      expect(log[0]).toMatchObject({ actor_id: U.hrA2, was: E.mgr, now: E.mgr2 });
      await run(U.hrA2, `update employees set manager_id = '${E.mgr}' where id = '${E.hrA}'`);
    });

    it("is_manager_of answers and ends even when older data already holds a circle, and is unchanged on a normal line", async () => {
      expect((await rows(U.ceo, `select is_manager_of('${E.emp}') as up, is_manager_of('${E.empB}') as other`))[0]).toEqual({ up: true, other: false });
      expect((await rows(U.mgr, `select is_manager_of('${E.emp}') as direct, is_manager_of('${E.mgr2}') as peer`))[0]).toEqual({ direct: true, peer: false });
      await rulesOff(`update employees set manager_id = '${E.y}' where id = '${E.x}'; update employees set manager_id = '${E.x}' where id = '${E.y}'`);   // a circle from before the rule
      const r = await db.asUser(U.mgr, async (q) => { await q(`set local statement_timeout = '3s'`); return (await q(`select is_manager_of('${E.x}') as v`)).rows[0] as { v: boolean }; });
      expect(r.v).toBe(false);
      // Attaching someone under a line that already circles is refused with its own message, rather than hanging.
      const bad = await fail(run(U.hrA2, `update employees set manager_id = '${E.x}' where id = '${E.emp}'`));
      expect(bad.code).toBe("23514");
      expect(bad.message).toMatch(/already contains a circle/);
      await rulesOff(`update employees set manager_id = null where id in ('${E.x}', '${E.y}')`);
    });
  });

  // ---------------------------------------------------------------------------------------------- 5. own correction request (HR / Finance)
  describe("an HR or Finance person's own correction request", () => {
    let caseHr = "";

    it("the request goes to the requester's current manager, shows what is recorded, what is proposed, the difference, the date, who is responsible and the next step; a repeat creates nothing", async () => {
      const key = `k-${id()}`;
      const sent = await request(U.hrA, "attendance", key);
      caseHr = sent.id;
      expect(sent).toMatchObject({ result: "sent", status: "waiting", route_state: "with_reviewer", route_source: "manager", handler_name: "Fictional MGR", responsible: "Fictional MGR",
        current_value: "Clock-out 14:00", proposed_value: "Clock-out 18:00", difference: "+4 hours", effective_date: TODAY, requester_name: "Fictional HRA" });
      expect(sent.next_step).toMatch(/Waiting for Fictional MGR to decide/);
      const again = await request(U.hrA, "attendance", key);
      expect(again).toMatchObject({ result: "already_sent", id: caseHr });
      expect((await admin(`select count(*)::int n from personal_correction_requests where employee_id = '${E.hrA}'`))[0]!.n).toBe(1);
      expect((await admin(`select requested_by, company_id from personal_correction_requests where id = '${caseHr}'`))[0]).toEqual({ requested_by: U.hrA, company_id: CO.a });
    });

    // Round 2 (owner answer Q19): the attendance category is now open to every current employee (proved in the Q19 block below), so this test asks for the
    // three kinds that stay with HR Admin and Finance holders. Before round 2 it asked for 'attendance' and expected the same refusal.
    it("an ordinary employee and a manager with no HR or Finance role cannot start a leave-balance, employment or pay request; a signed-out caller and a deactivated account cannot start any; there is no direct table write", async () => {
      const before = await caseState();
      for (const u of [U.emp, U.mgr]) for (const category of ["leave_balance", "employment_detail", "pay_input"]) {
        const refused = await fail(request(u, category, `k-${id()}`));
        expect([refused.code, refused.message], `${u} ${category}`).toEqual(["42501", expect.stringMatching(/Only an attendance correction can be asked for here/)]);
      }
      expect((await fail(db.asUser(null, (q) => q(`select request_personal_correction('attendance', 'Subject', 'a', 'b', null, '${TODAY}', 'A reason here', 'key-12345678')`)))).code).toBe("42501");
      await admin(`update profiles set is_active = false where id = '${U.finA}'`);
      expect((await fail(request(U.finA, "pay_input", `k-${id()}`))).code).toBe("42501");
      await admin(`update profiles set is_active = true where id = '${U.finA}'`);
      for (const sql of [
        `insert into personal_correction_requests (company_id, employee_id, requested_by, request_key, category, subject, current_value, proposed_value, effective_date, reason) values ('${CO.a}', '${E.hrA}', '${U.hrA}', 'direct-000001', 'attendance', 'Subject', 'a', 'b', '${TODAY}', 'A reason here')`,
        `update personal_correction_requests set status = 'approved', decided_by = '${U.hrA2}' where id = '${caseHr}'`,
        `delete from personal_correction_requests where id = '${caseHr}'`,
      ]) {
        const r = await db.asUser(U.hrA, async (q) => { try { return (await q(sql)).rowCount; } catch (e) { return (e as { code?: string }).code; } });
        expect([0, "42501"], sql).toContain(r);
      }
      expect(await caseState()).toBe(before);
    });

    it("the manager sees that one case and nothing wider; another manager, an ordinary employee, another company's HR and manager, and Finance (for a non-pay case) see nothing", async () => {
      const visible = (u: string) => rows<{ id: string }>(u, `select id from personal_correction_requests`);
      expect((await visible(U.mgr)).map((r) => r.id)).toEqual([caseHr]);
      const list = await rows<{ v: Row[] }>(U.mgr, `select list_personal_corrections() as v`);
      expect(list[0]!.v).toHaveLength(1);
      expect(list[0]!.v[0]).toMatchObject({ id: caseHr, my_part: "decide" });
      // The case gives the manager no access to the underlying records.
      expect((await rows(U.mgr, `select count(*)::int n from compensation_details`))[0]!.n).toBe((await rows(U.mgr, `select count(*)::int n from compensation_details where employee_id = '${E.mgr}'`))[0]!.n);
      expect((await rows(U.mgr, `select count(*)::int n from audit_log`))[0]!.n).toBe(0);
      for (const u of [U.mgr2, U.emp, U.hrB, U.mgrB, U.empB, U.finA, U.sub, U.ceo, U.sys1]) {
        expect((await visible(u)).filter((r) => r.id === caseHr), u).toEqual([]);
        expect((await rows<{ v: Row[] }>(u, `select list_personal_corrections() as v`))[0]!.v.filter((r) => r.id === caseHr), u).toEqual([]);
      }
      for (const u of [U.mgr2, U.emp, U.hrB, U.mgrB, U.empB, U.finA]) expect(await visible(u), u).toEqual([]);   // these people have no request of their own either
      // The requester sees their own; another HR Admin of the company sees it so that a reviewer can be arranged.
      expect((await rows<{ v: Row[] }>(U.hrA, `select list_personal_corrections() as v`))[0]!.v[0]).toMatchObject({ id: caseHr, my_part: "requester" });
      expect((await rows<{ v: Row[] }>(U.hrA2, `select list_personal_corrections() as v`))[0]!.v[0]).toMatchObject({ id: caseHr, my_part: "arrange" });
      expect((await fail(db.asUser(null, (q) => q(`select list_personal_corrections()`)))).code).toBe("42501");
    });

    it("the requester cannot decide, arrange or mark their own request, and neither can anyone who is not the current manager; the request is unchanged", async () => {
      const before = await caseState();
      for (const expr of [`decide_personal_correction('${caseHr}', 'approved', null)`, `reassign_personal_correction('${caseHr}', '${E.mgr2}', 'Choosing my own reviewer')`, `mark_personal_correction_applied('${caseHr}', 'attendance_correction', '${id()}')`]) {
        expect((await fail(call(U.hrA, expr))).code, expr).toBe("42501");
      }
      for (const u of [U.mgr2, U.hrA2, U.finA, U.emp, U.hrB, U.mgrB, U.ceo, U.sys1]) {
        expect((await fail(call(u, `decide_personal_correction('${caseHr}', 'approved', null)`))).code, u).toBe("42501");
      }
      expect((await fail(call(U.mgr, `mark_personal_correction_applied('${caseHr}', 'attendance_correction', '${id()}')`))).code).toBe("42501");   // deciding gives no right to post
      expect(await caseState()).toBe(before);
    });

    it("a change of manager in People & Access changes who decides a waiting request: the earlier manager is refused and loses sight of it, the new one decides", async () => {
      await run(U.hrA2, `update employees set manager_id = '${E.mgr2}' where id = '${E.hrA}'`);
      const before = await caseState();
      expect((await fail(call(U.mgr, `decide_personal_correction('${caseHr}', 'approved', null)`))).code).toBe("42501");
      expect(await rows(U.mgr, `select id from personal_correction_requests`)).toEqual([]);
      expect(await caseState()).toBe(before);
      expect((await rows<{ v: Row[] }>(U.hrA, `select list_personal_corrections() as v`))[0]!.v[0]).toMatchObject({ handler_name: "Fictional MGR2" });
      expect((await fail(call(U.mgr2, `decide_personal_correction('${caseHr}', 'declined', null)`))).code).toBe("22023");   // declining needs a reason
      const done = await call(U.mgr2, `decide_personal_correction('${caseHr}', 'approved', 'Confirmed with the site log.')`);
      expect(done).toMatchObject({ result: "decided", status: "approved", decided_by_name: "Fictional mgr2" });
      expect(await call(U.mgr2, `decide_personal_correction('${caseHr}', 'approved', 'Confirmed with the site log.')`)).toMatchObject({ result: "already_decided" });
      expect((await fail(call(U.mgr2, `decide_personal_correction('${caseHr}', 'declined', 'Changed my mind')`))).code).toBe("22023");
      expect((await admin(`select decided_by, status from personal_correction_requests where id = '${caseHr}'`))[0]).toEqual({ decided_by: U.mgr2, status: "approved" });
      await run(U.hrA2, `update employees set manager_id = '${E.mgr}' where id = '${E.hrA}'`);
    });

    // CHANGED (HR Batch 1 round 2; Q24, Q27). Before: the person linking typed a reference ('Attendance record 14 March') and that text closed
    // the request. Now the link must be a REAL recorded change to the requester's record, of the kind the request is about, made after the
    // request was approved, by someone other than the requester: a typed note, an unknown id and an older correction are refused.
    it("after approval a different authorised person links the REAL correction; a typed note, an unknown record, a correction made before the approval, the requester and the deciding manager are refused; a repeat changes nothing", async () => {
      const session = id(), older = id(), real = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${session}', '${E.hrA}', '2026-03-14T05:00:00Z', '2026-03-14T10:00:00Z', 'closed');
        insert into attendance_session_corrections (id, session_id, employee_id, kind, original_clock_in_at, original_clock_out_at, corrected_clock_in_at, corrected_clock_out_at, reason, actor_id, created_at)
          values ('${older}', '${session}', '${E.hrA}', 'correct_times', '2026-03-14T05:00:00Z', '2026-03-14T10:00:00Z', '2026-03-14T05:00:00Z', '2026-03-14T11:00:00Z', 'An earlier, unrelated correction', '${U.hrA2}', '2026-03-20T08:00:00Z')`);
      const before = await caseState();
      const link = (kind: string | null, change: string | null) => `mark_personal_correction_applied('${caseHr}', ${kind ? `'${kind}'` : "null"}, ${change ? `'${change}'` : "null"})`;
      expect((await fail(call(U.hrA, link("attendance_correction", older)))).code).toBe("42501");
      expect((await fail(call(U.mgr2, link("attendance_correction", older)))).code).toBe("42501");
      expect((await fail(call(U.finA, link("attendance_correction", older)))).code).toBe("42501");   // Finance: pay inputs only
      expect((await fail(call(U.hrB, link("attendance_correction", older)))).code).toBe("42501");
      expect((await fail(call(U.hrA2, link(null, null)))).message).toMatch(/A note is not enough/);
      expect((await fail(call(U.hrA2, link("attendance_correction", id())))).code).toBe("22023");      // no such record
      expect((await fail(call(U.hrA2, link("attendance_correction", older)))).message).toMatch(/made after the request was approved/);
      expect((await fail(call(U.hrA2, `mark_personal_correction_applied('${caseHr}', 'Attendance record 14 March')`))).code).toBe("42883");   // the typed-reference form no longer exists
      expect((await rows<{ v: Row[] }>(U.hrA2, `select list_personal_correction_links('${caseHr}') as v`))[0]!.v).toEqual([]);   // nothing has been corrected yet
      expect(await caseState()).toBe(before);
      expect((await rows<{ v: Row[] }>(U.hrA2, `select list_personal_corrections() as v`))[0]!.v.find((c) => c.id === caseHr)).toMatchObject({ my_part: "apply" });
      // The correction is made with the usual tool by someone else (planted here as that tool's own record), then linked.
      await admin(`insert into attendance_session_corrections (id, session_id, employee_id, kind, original_clock_in_at, original_clock_out_at, corrected_clock_in_at, corrected_clock_out_at, reason, actor_id)
          values ('${real}', '${session}', '${E.hrA}', 'correct_times', '2026-03-14T05:00:00Z', '2026-03-14T10:00:00Z', '2026-03-14T05:00:00Z', '2026-03-14T14:00:00Z', 'Missed punch, approved correction request', '${U.hrA2}')`);
      const options = (await rows<{ v: Row[] }>(U.hrA2, `select list_personal_correction_links('${caseHr}') as v`))[0]!.v;
      expect(options.map((o) => o.change_id)).toEqual([real]);
      expect((await fail(db.asUser(U.hrA, (q) => q(`select list_personal_correction_links('${caseHr}')`)))).code).toBe("42501");   // the requester does not pick the evidence
      const marked = await call<Row>(U.hrA2, link("attendance_correction", real));
      expect(marked).toMatchObject({ result: "marked", status: "applied", applied_change_kind: "attendance_correction", applied_change_id: real });
      expect(marked.applied_reference).toMatch(/^Attendance correction: 14 Mar 2026 05:00 to 14:00/);
      expect(await call(U.hrA2, link("attendance_correction", real))).toMatchObject({ result: "already_marked" });
      expect((await admin(`select applied_by from personal_correction_requests where id = '${caseHr}'`))[0]!.applied_by).toBe(U.hrA2);
      expect((await admin(`select count(*)::int n from audit_log where table_name = 'personal_correction_requests' and record_id = '${caseHr}'`))[0]!.n).toBeGreaterThanOrEqual(3);
    });

    it("with no manager, a manager who has left, an inactive manager or a manager who is the requester, the request is kept and says who can arrange a reviewer", async () => {
      // Finance person with no manager set.
      const noMgr = await request(U.finA, "pay_input", `k-${id()}`, "Transport allowance, April");
      expect(noMgr).toMatchObject({ status: "waiting", route_state: "needs_reviewer" });
      expect(noMgr.next_step).toMatch(/Kept, and needs a reviewer: no reporting manager is set/);
      expect(noMgr.next_step).toMatch(/Fictional hrA/);            // the HR Admins who can arrange it are named
      expect(noMgr.arrangers).toEqual(expect.arrayContaining(["Fictional hrA", "Fictional hrA2"]));
      // Nobody can decide it while it has no eligible reviewer, the requester included.
      for (const u of [U.finA, U.mgr, U.hrA, U.ceo]) expect((await fail(call(u, `decide_personal_correction('${noMgr.id}', 'approved', null)`))).code).toBe("42501");
      // Finance colleagues with pay rights see a pay case; here another HR Admin sees it to arrange a reviewer.
      expect((await rows<{ v: Row[] }>(U.hrA, `select list_personal_corrections() as v`))[0]!.v.find((c) => c.id === noMgr.id)).toMatchObject({ my_part: "arrange" });

      // Inactive manager: the multi-role person's manager is deactivated.
      const m = await request(U.multi, "leave_balance", `k-${id()}`, "Annual leave balance");
      expect(m).toMatchObject({ route_state: "with_reviewer", handler_name: "Fictional MGR" });
      await admin(`update profiles set is_active = false where id = '${U.mgr}'`);
      const view = async (u: string, c: string) => (await rows<{ v: Row[] }>(u, `select list_personal_corrections() as v`))[0]!.v.find((x) => x.id === c);
      expect(await view(U.multi, m.id)).toMatchObject({ route_state: "needs_reviewer", route_why: "Fictional MGR's account is not active" });
      expect((await fail(call(U.mgr, `decide_personal_correction('${m.id}', 'approved', null)`))).code).toBe("42501");
      await admin(`update profiles set is_active = true where id = '${U.mgr}'`);
      // Manager who has left.
      await admin(`update employees set employment_status = 'terminated', termination_date = '${TODAY}' where id = '${E.mgr}'`);
      expect(await view(U.multi, m.id)).toMatchObject({ route_state: "needs_reviewer", route_why: "the reviewer has left or was removed" });
      expect((await fail(call(U.mgr, `decide_personal_correction('${m.id}', 'approved', null)`))).code).toBe("42501");
      await admin(`update employees set employment_status = 'active', termination_date = null where id = '${E.mgr}'`);
      // Manager who is the requester (possible only in data from before the reporting-line rule).
      await rulesOff(`update employees set manager_id = '${E.multi}' where id = '${E.multi}'`);
      expect(await view(U.multi, m.id)).toMatchObject({ route_state: "needs_reviewer", route_why: "the reviewer is the requester" });
      expect((await fail(call(U.multi, `decide_personal_correction('${m.id}', 'approved', null)`))).code).toBe("42501");
      await rulesOff(`update employees set manager_id = '${E.mgr}' where id = '${E.multi}'`);
      expect(await view(U.multi, m.id)).toMatchObject({ route_state: "with_reviewer", handler_name: "Fictional MGR" });
      expect((await admin(`select status from personal_correction_requests where id in ('${m.id}', '${noMgr.id}')`)).every((r) => r.status === "waiting")).toBe(true);   // kept throughout
      await call(U.multi, `withdraw_personal_correction('${m.id}')`);
      expect((await fail(call(U.mgr, `decide_personal_correction('${m.id}', 'approved', null)`))).code).not.toBe("ok");   // withdrawn: nothing to decide
    });

    it("another HR Admin names an eligible reviewer; naming gives no right to decide, and the requester, another company and an ineligible reviewer are refused", async () => {
      const c = (await admin<{ id: string }>(`select id from personal_correction_requests where employee_id = '${E.finA}' and status = 'waiting'`))[0]!.id;
      const before = await caseState();
      expect((await fail(call(U.finA, `reassign_personal_correction('${c}', '${E.mgr2}', 'Choosing my own reviewer')`))).code).toBe("42501");
      expect((await fail(call(U.hrB, `reassign_personal_correction('${c}', '${E.mgr2}', 'From another company')`))).code).toBe("42501");
      expect((await fail(call(U.mgr2, `reassign_personal_correction('${c}', '${E.mgr2}', 'Naming myself as a manager')`))).code).toBe("42501");
      expect((await fail(call(U.hrA, `reassign_personal_correction('${c}', '${E.hrA}', 'Naming myself as reviewer')`))).message).toMatch(/cannot name yourself/);
      expect((await fail(call(U.hrA, `reassign_personal_correction('${c}', '${E.finA}', 'Naming the requester')`))).message).toMatch(/requester cannot review/);
      expect((await fail(call(U.hrA, `reassign_personal_correction('${c}', '${E.emp}', 'Naming an ordinary employee')`))).message).toMatch(/manager or executive role/);
      expect((await fail(call(U.hrA, `reassign_personal_correction('${c}', '${E.mgrB}', 'Naming another company manager')`))).message).toMatch(/manager or executive role/);
      expect((await fail(call(U.hrA, `reassign_personal_correction('${c}', '${E.mgr2}', '')`))).code).toBe("22023");
      expect(await caseState()).toBe(before);
      expect(await call(U.hrA, `reassign_personal_correction('${c}', '${E.mgr2}', 'No reporting manager is set for this person.')`)).toMatchObject({ result: "reviewer_named", route_state: "with_reviewer", route_source: "named", handler_name: "Fictional MGR2" });
      expect((await admin(`select reassigned_by, assigned_reviewer_employee_id from personal_correction_requests where id = '${c}'`))[0]).toEqual({ reassigned_by: U.hrA, assigned_reviewer_employee_id: E.mgr2 });
      expect((await fail(call(U.hrA, `decide_personal_correction('${c}', 'approved', null)`))).code).toBe("42501");      // arranging is not deciding
      expect((await rows(U.mgr2, `select id from personal_correction_requests where id = '${c}'`))).toHaveLength(1);
      expect(await call(U.mgr2, `decide_personal_correction('${c}', 'approved', null)`)).toMatchObject({ status: "approved" });
      // A pay input: Finance may link it, but never the Finance person it concerns; HR Admin may too.
      // CHANGED (HR Batch 1 round 2). Before: typed words ('Pay record April') closed it. Now the pay change itself is made by another person,
      // approved by a second, in force, and THAT record is linked. (`call` has the second person approve; the rule is tested in the two-person file.)
      expect((await rows<{ v: Row[] }>(U.multi, `select list_personal_correction_links('${c}') as v`))[0]!.v).toEqual([]);
      const paid = await call<Row>(U.multi, change(E.finA, TODAY, null, 5300));
      expect(paid.status).toBe("applied");
      const options = (await rows<{ v: Row[] }>(U.multi, `select list_personal_correction_links('${c}') as v`))[0]!.v;
      expect(options).toHaveLength(1);
      expect(options[0]).toMatchObject({ change_kind: "pay_change", change_id: paid.approval_id });
      expect((await fail(call(U.finA, `mark_personal_correction_applied('${c}', 'pay_change', '${paid.approval_id}')`))).code).toBe("42501");
      expect(await call(U.multi, `mark_personal_correction_applied('${c}', 'pay_change', '${paid.approval_id}')`)).toMatchObject({ status: "applied", applied_change_kind: "pay_change" });
    });

    it("two presses of the decision at the same moment decide once", async () => {
      const c = (await request(U.hrA, "employment_detail", `k-${id()}`, "Hire date")).id as string;
      const results = await Promise.all([1, 2, 3].map(() => fail(call(U.mgr, `decide_personal_correction('${c}', 'approved', 'Checked against the contract.')`))));
      expect(results.every((r) => r.code === "ok")).toBe(true);
      expect((await admin(`select count(*)::int n from audit_log where table_name = 'personal_correction_requests' and record_id = '${c}' and action = 'update'`))[0]!.n).toBe(1);
    });

    it("the requester can withdraw a waiting request, once, and nobody else can", async () => {
      const c = (await request(U.hrA, "leave_balance", `k-${id()}`, "Annual leave balance")).id as string;
      expect((await fail(call(U.hrA2, `withdraw_personal_correction('${c}')`))).code).toBe("42501");
      expect(await call(U.hrA, `withdraw_personal_correction('${c}')`)).toMatchObject({ result: "withdrawn", status: "withdrawn" });
      expect(await call(U.hrA, `withdraw_personal_correction('${c}')`)).toMatchObject({ result: "already_withdrawn" });
    });
  });

  // ------------------------------------------------------------------------------------------- an employee's attendance correction (Q19)
  // Round 2, owner answer Q19: "Allow an employee correction with a reason and manager verification. Preserve original punches and the correction history."
  // The employee PROPOSES; the current manager decides; an HR Admin other than the employee makes the correction with the usual tool. The request posts nothing.
  describe("an employee's own attendance correction is a proposal: the manager decides, HR applies, the employee applies nothing (Q19)", () => {
    let sessionId: string;
    let proposal: string;
    const attendanceState = async () => JSON.stringify(await admin(`
      select (select coalesce(jsonb_agg(to_jsonb(s) order by s.id), '[]') from attendance_sessions s where s.employee_id = '${E.emp}') as sessions,
             (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]') from attendance_session_corrections c join attendance_sessions s on s.id = c.session_id where s.employee_id = '${E.emp}') as corrections,
             (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]') from attendance_records r where r.employee_id = '${E.emp}') as records`));
    const mine = async (u: string) => (await rows<{ v: Row[] }>(u, `select list_personal_corrections() as v`))[0]!.v;

    beforeAll(async () => {
      sessionId = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${sessionId}', '${E.emp}', '${day(-2)}T05:00:00Z', '${day(-2)}T10:00:00Z', 'closed')`);
    });

    it("an ordinary employee proposes a correction to their own attendance: it is recorded as a waiting request with their manager, and their attendance is untouched", async () => {
      const before = await attendanceState();
      const sent = await request(U.emp, "attendance", "q19-emp-0001", `Attendance on ${day(-2)}`);
      proposal = sent.id as string;
      expect(sent).toMatchObject({ result: "sent", status: "waiting", category: "attendance", route_state: "with_reviewer", handler_name: "Fictional MGR", current_value: "Clock-out 14:00", proposed_value: "Clock-out 18:00" });
      expect(sent.next_step).toBe("Waiting for Fictional MGR to decide.");
      expect((await admin(`select requested_by, employee_id, company_id, status, reason from personal_correction_requests where id = '${proposal}'`))[0])
        .toEqual({ requested_by: U.emp, employee_id: E.emp, company_id: CO.a, status: "waiting", reason: "Left at 18:00; the punch was missed." });
      expect(await attendanceState()).toBe(before);
      expect((await mine(U.emp)).map((c) => [c.id, c.my_part])).toEqual([[proposal, "requester"]]);
    });

    it("pressing Send twice, or twice at the same moment, keeps one request", async () => {
      expect(await request(U.emp, "attendance", "q19-emp-0001", `Attendance on ${day(-2)}`)).toMatchObject({ result: "already_sent", id: proposal });
      const key = `q19-race-${id()}`;
      const both = await Promise.all([request(U.sub, "attendance", key), request(U.sub, "attendance", key)]);
      expect(new Set(both.map((r) => r.id)).size).toBe(1);
      expect((await admin(`select count(*)::int n from personal_correction_requests where employee_id = '${E.sub}' and request_key = '${key}'`))[0]!.n).toBe(1);
      expect((await admin(`select count(*)::int n from personal_correction_requests where employee_id = '${E.emp}'`))[0]!.n).toBe(1);
    });

    it("a reason is required, and a manager with no HR role can propose their own too (it goes to THEIR manager)", async () => {
      const noReason = await fail(call(U.emp, `request_personal_correction('attendance', 'Attendance yesterday', 'Clock-out 14:00', 'Clock-out 18:00', null, '${TODAY}', '   ', 'q19-noreason-1')`));
      expect([noReason.code, noReason.message]).toEqual(["22023", expect.stringMatching(/Enter the reason/)]);
      const own = await request(U.mgr, "attendance", `q19-mgr-${id()}`);
      expect(own).toMatchObject({ result: "sent", handler_name: "Fictional CEO" });
      expect(await call(U.mgr, `withdraw_personal_correction('${own.id}')`)).toMatchObject({ result: "withdrawn" });
    });

    it("who sees the proposal: the employee, their manager and the company's HR Admins; not a colleague, another manager, Finance or another company", async () => {
      for (const [u, part] of [[U.mgr, "decide"], [U.hrA, "arrange"], [U.hrA2, "arrange"]] as const) expect((await mine(u)).find((c) => c.id === proposal)?.my_part, u).toBe(part);
      for (const u of [U.sub, U.mgr2, U.finA, U.hrB, U.mgrB, U.empB]) {
        expect((await mine(u)).filter((c) => c.id === proposal), u).toEqual([]);
        expect(await rows(u, `select id from personal_correction_requests where id = '${proposal}'`), u).toEqual([]);
      }
    });

    it("denied without side effects: the employee cannot decide or apply their own proposal or write the attendance themselves; HR cannot decide in the manager's place; nobody outside can", async () => {
      const before = await caseState();
      const beforeAttendance = await attendanceState();
      // CHANGED at integration (HR Batch 1 round 2; Q27, the pay worker's rule): the link is a recorded change (kind, id); the typed-reference form is gone.
      const noSuch = id();
      expect((await fail(call(U.emp, `mark_personal_correction_applied('${proposal}', 'Attendance register')`))).code).toBe("42883");   // typed words cannot close a request
      for (const expr of [`decide_personal_correction('${proposal}', 'approved', null)`, `mark_personal_correction_applied('${proposal}', 'attendance_correction', '${noSuch}')`, `reassign_personal_correction('${proposal}', '${E.mgr2}', 'Choosing my own reviewer')`]) {
        expect((await fail(call(U.emp, expr))).code, expr).toBe("42501");
      }
      for (const u of [U.hrA, U.hrA2, U.mgr2, U.sub, U.finA, U.hrB, U.mgrB, U.ceo]) expect((await fail(call(u, `decide_personal_correction('${proposal}', 'approved', null)`))).code, u).toBe("42501");
      expect((await fail(call(U.hrA, `mark_personal_correction_applied('${proposal}', 'attendance_correction', '${noSuch}')`))).code).toBe("22023");   // not approved yet: nothing to apply
      // The employee has no way to change the times themselves: the correction tool is HR's, and a direct write is refused or changes no row.
      expect((await fail(call(U.emp, `hr_correct_attendance_session('${sessionId}', '${day(-2)}T05:00:00Z', '${day(-2)}T14:00:00Z', 'My own correction')`))).code).not.toBe("ok");
      const direct = await db.asUser(U.emp, async (q) => { try { return (await q(`update attendance_sessions set clock_out_at = '${day(-2)}T14:00:00Z' where id = '${sessionId}'`)).rowCount; } catch (e) { return (e as { code?: string }).code; } });
      expect([0, "42501"]).toContain(direct);
      expect(await caseState()).toBe(before);
      expect(await attendanceState()).toBe(beforeAttendance);
    });

    it("the manager verifies it (declining needs a reason; two presses decide once); approval still changes no attendance", async () => {
      const beforeAttendance = await attendanceState();
      expect((await fail(call(U.mgr, `decide_personal_correction('${proposal}', 'declined', null)`))).code).toBe("22023");
      const pressed = await Promise.allSettled([call(U.mgr, `decide_personal_correction('${proposal}', 'approved', 'Confirmed: on site until 18:00')`), call(U.mgr, `decide_personal_correction('${proposal}', 'approved', 'Confirmed: on site until 18:00')`)]);
      expect(pressed.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(pressed.map((r) => (r as PromiseFulfilledResult<Row>).value.result).sort()).toEqual(["already_decided", "decided"]);
      expect((await admin(`select status, decided_by, decision_note from personal_correction_requests where id = '${proposal}'`))[0]).toEqual({ status: "approved", decided_by: U.mgr, decision_note: "Confirmed: on site until 18:00" });
      expect((await fail(call(U.mgr, `decide_personal_correction('${proposal}', 'declined', 'Changed my mind')`))).code).toBe("22023");   // a decided request is not decided again
      expect(await attendanceState()).toBe(beforeAttendance);
      expect((await mine(U.emp))[0]).toMatchObject({ status: "approved", responsible: "HR Admin (not the requester)" });
    });

    // The correction itself is HR's existing attendance tool, which this request never calls. That the tool keeps the original times in the correction history, and that an
    // HR Admin cannot use it on their own attendance, is proved where the tool is tested: recovery_windows_lifecycle.rls.test.ts (original clock times kept) and hr_recovery_integrity.rls.test.ts ("self refused").
    it("after approval only an HR Admin of the company, not the employee, links the correction; marking it writes no attendance either, and a repeat changes nothing", async () => {
      // CHANGED at integration (HR Batch 1 round 2; Q19 with Q27). Before: HR closed the request with typed words ('Attendance register, <date>').
      // Now (the pay worker's rule, Q27) HR links the REAL attendance correction, made after the manager's approval by someone other than the
      // employee. It is planted here as the attendance tool's own record; the tool itself is tested in the files named above.
      const real = id();
      await admin(`insert into attendance_session_corrections (id, session_id, employee_id, kind, original_clock_in_at, original_clock_out_at, corrected_clock_in_at, corrected_clock_out_at, reason, actor_id)
          values ('${real}', '${sessionId}', '${E.emp}', 'correct_times', '${day(-2)}T05:00:00Z', '${day(-2)}T10:00:00Z', '${day(-2)}T05:00:00Z', '${day(-2)}T14:00:00Z', 'Fictional: missed punch, approved correction request', '${U.hrA}')`);
      const link = `mark_personal_correction_applied('${proposal}', 'attendance_correction', '${real}')`;
      const beforeAttendance = await attendanceState();
      for (const u of [U.emp, U.mgr, U.finA, U.hrB]) expect((await fail(call(u, link))).code, u).toBe("42501");
      expect((await fail(call(U.hrA, `mark_personal_correction_applied('${proposal}', 'Attendance register, ${day(-2)}')`))).code).toBe("42883");   // typed words: that form no longer exists
      expect((await fail(call(U.hrA, `mark_personal_correction_applied('${proposal}', null, null)`))).message).toMatch(/A note is not enough/);
      expect(await call(U.hrA, link)).toMatchObject({ result: "marked", status: "applied", applied_change_kind: "attendance_correction", applied_change_id: real });
      expect(await call(U.hrA, link)).toMatchObject({ result: "already_marked" });
      expect((await admin(`select applied_by from personal_correction_requests where id = '${proposal}'`))[0]!.applied_by).toBe(U.hrA);
      expect(await attendanceState()).toBe(beforeAttendance);
      expect((await admin(`select count(*)::int n from audit_log where table_name = 'personal_correction_requests' and record_id = '${proposal}'`))[0]!.n).toBeGreaterThanOrEqual(3);
    });

    it("a declined proposal tells the employee why and changes nothing; an employee with no manager is kept for HR to name a reviewer", async () => {
      const beforeAttendance = await attendanceState();
      const second = (await request(U.emp, "attendance", `q19-emp-${id()}`, `Attendance on ${day(-1)}`)).id as string;
      expect(await call(U.mgr, `decide_personal_correction('${second}', 'declined', 'The door log shows you left at 14:00')`)).toMatchObject({ result: "decided", status: "declined" });
      expect((await mine(U.emp)).find((c) => c.id === second)?.next_step).toBe("Declined by Fictional mgr: The door log shows you left at 14:00");
      expect(await attendanceState()).toBe(beforeAttendance);
      await admin(`update employees set manager_id = null where id = '${E.sub}'`);
      const kept = await request(U.sub, "attendance", `q19-sub-${id()}`);
      expect(kept).toMatchObject({ result: "sent", status: "waiting", route_state: "needs_reviewer" });
      expect(kept.next_step).toMatch(/Kept, and needs a reviewer: no reporting manager is set for the requester/);
      await admin(`update employees set manager_id = '${E.mgr}' where id = '${E.sub}'`);
    });

    it("a person who has left, a deactivated account and a signed-out caller cannot propose one; nothing is written", async () => {
      const before = await caseState();
      await admin(`update profiles set is_active = false where id = '${U.empB}'`);
      expect((await fail(request(U.empB, "attendance", `q19-off-${id()}`))).code).toBe("42501");
      await admin(`update profiles set is_active = true where id = '${U.empB}'`);
      expect((await fail(db.asUser(null, (q) => q(`select request_personal_correction('attendance', 'Subject', 'a', 'b', null, '${TODAY}', 'A reason here', 'q19-anon-0001')`)))).code).toBe("42501");
      expect(await caseState()).toBe(before);
    });
  });

  // --------------------------------------------------------------------------------------------------------------------- owner pack
  describe("owner pack", () => {
    it("the preflight and the verification read only, and the verification passes every check", async () => {
      const pre = await admin<Row>(manual("hrb1_r95_00_preflight_readonly.sql"));
      expect(pre.length).toBeGreaterThan(5);
      const ver = await admin<Row>(manual("hrb1_r95_20_verify_readonly.sql"));
      expect(ver.length).toBeGreaterThanOrEqual(12);
      expect(ver.filter((r) => r.result !== "PASS")).toEqual([]);
    });

    it("forward recovery switches the new refusals off without removing anything, the verification then reports it, and switching on again restores them", async () => {
      const cases = (await admin(`select count(*)::int n from personal_correction_requests`))[0]!.n;
      // It stops while a self-prepared scheduled change is waiting (with the rules off the daily job would apply it).
      const planted = id();
      await rulesOff(`insert into employee_career_events (id, employee_id, event_type, effective_date, new_job_title, created_by, applied_at) values ('${planted}', '${E.emp}', 'title_change', '${day(9)}', 'Self Made', '${U.emp}', null)`);
      const stopped = await fail(admin(manual("hrb1_r95_90_forward_recovery.sql")));
      expect(stopped.message).toMatch(/Forward recovery stopped: 1 scheduled job or pay change/);
      expect((await admin(`select enforce from hr_personal_adjustment_settings`))[0]!.enforce).toBe(true);
      await call(U.hrA2, `dismiss_employment_change('${planted}')`);
      await admin(manual("hrb1_r95_90_forward_recovery.sql"));
      await admin(manual("hrb1_r95_90_forward_recovery.sql"));   // a repeat changes nothing more
      expect(await probe(U.hrA, `select ${change(E.hrA, TODAY, null, 7777)}`)).toBe("ok");            // as before the migration
      expect(await probe(U.sys1, `insert into user_roles (user_id, role, company_id) values ('${U.sys1}', 'finance', '${CO.a}')`)).toBe("ok");
      expect((await admin(`select count(*)::int n from personal_correction_requests`))[0]!.n).toBe(cases);
      const ver = await admin<Row>(manual("hrb1_r95_20_verify_readonly.sql"));
      expect(ver.filter((r) => r.result !== "PASS").map((r) => r.check_name)).toEqual(["01 the personal-adjustment rules are switched on"]);
      await admin(`update hr_personal_adjustment_settings set enforce = true, note = 'test: switched back on'`);
      expect(await probe(U.hrA, `select ${change(E.hrA, TODAY, null, 7777)}`)).toBe("42501");
    });
  });
});
