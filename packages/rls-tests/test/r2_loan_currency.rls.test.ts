import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round 2, Finance: can an employee paid in AED hold a loan or cash advance in USD through the ordinary supported path?
// Fictional data, throwaway database, current schema (db.setup()). The ordinary path is lib/actions/employees.ts addLoan():
// a plain insert into employee_loans as the signed-in HR Admin or Finance user, currency any 3 letters, upper-cased.
const id = () => randomUUID();
const CO = id();
const U = { emp: id(), hr: id(), fin: id(), peer: id() };
const E = { emp: id(), hr: id(), fin: id(), peer: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("R2 Finance: loan and cash advance currency vs salary currency (current schema)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const commit = <T = Row>(user: string, sql: string) => db.asUserCommit(user, async (q) => (await q(sql)).rows as T[]);
  const as = <T = Row>(user: string | null, sql: string) => db.asUser(user, async (q) => (await q(sql)).rows as T[]);
  const stored = (emp: string) => admin<{ loan_type: string; amount: string; currency: string }>(`select loan_type, amount, currency from employee_loans where employee_id = '${emp}' order by amount`);
  const ins = (emp: string, createdBy: string, type: string, amount: number, cur: string) =>
    `insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${emp}', '${type}', ${amount}, '${cur}', current_date, '${createdBy}')`;

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Enginious UAE', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@r2loan.ae')`).join(", ")};
      update profiles set account_status = 'active';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.emp}', '${U.emp}', 'L-1', '${CO}', 'AE', 'Erin', 'Employee', '2024-01-01'), ('${E.hr}', '${U.hr}', 'L-2', '${CO}', 'AE', 'Hana', 'Hr', '2024-01-01'),
        ('${E.fin}', '${U.fin}', 'L-3', '${CO}', 'AE', 'Fia', 'Finance', '2024-01-01'), ('${E.peer}', '${U.peer}', 'L-4', '${CO}', 'AE', 'Pete', 'Peer', '2024-01-01');
      insert into user_roles (user_id, role, company_id, granted_at) values ('${U.hr}', 'hr_admin', '${CO}', now() - interval '3 days'), ('${U.fin}', 'finance', '${CO}', now() - interval '3 days');
      insert into compensation_details (employee_id, base_salary, currency, effective_from, is_current, created_by) values ('${E.emp}', 6000, 'AED', '2024-01-01', true, '${U.hr}');
    `);
  }, 120_000);
  afterAll(async () => db.teardown());

  it("the employee's salary is AED; there is no currency constraint or trigger on employee_loans beyond NOT NULL", async () => {
    expect(await admin(`select currency from compensation_details where employee_id = '${E.emp}' and is_current`)).toEqual([{ currency: "AED" }]);
    const cons = await admin<{ def: string }>(`select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'employee_loans'::regclass and contype = 'c'`);
    expect(cons.map((c) => c.def).sort()).toEqual(["CHECK ((amount > (0)::numeric))", "CHECK ((loan_type = ANY (ARRAY['loan'::text, 'cash_advance'::text])))"]);
    const trg = await admin<{ tgname: string }>(`select tgname from pg_trigger where tgrelid = 'employee_loans'::regclass and not tgisinternal`);
    expect(trg.map((t) => t.tgname).sort()).toEqual(["audit_employee_loans", "ic_loan_guard", "inactive_session_guard"]); // audit, the intern refusal (row 109) and the active-session guard: none looks at currency
  });

  it("HR Admin can store a USD loan and Finance a USD cash advance for the AED-paid employee (reproduced: nothing prevents it)", async () => {
    await commit(U.hr, ins(E.emp, U.hr, "loan", 500, "USD"));
    await commit(U.fin, ins(E.emp, U.fin, "cash_advance", 200, "USD"));
    await commit(U.hr, ins(E.emp, U.hr, "loan", 1000, "AED"));
    expect(await stored(E.emp)).toEqual([
      { loan_type: "cash_advance", amount: "200.00", currency: "USD" },
      { loan_type: "loan", amount: "500.00", currency: "USD" },
      { loan_type: "loan", amount: "1000.00", currency: "AED" },
    ]);
  });

  it("control: the employee reads their own, a peer reads none, and the employee cannot insert", async () => {
    expect((await as(U.emp, `select currency from employee_loans where employee_id = '${E.emp}'`)).length).toBe(3);
    expect(await as(U.peer, `select 1 from employee_loans where employee_id = '${E.emp}'`)).toEqual([]);
    await expect(commit(U.emp, ins(E.emp, U.emp, "loan", 5, "AED"))).rejects.toThrow();
    expect((await stored(E.emp)).length).toBe(3);
  });

  it("historical rows inserted by a superuser in a foreign currency are equally accepted", async () => {
    await admin(ins(E.peer, U.hr, "loan", 77, "EUR"));
    expect(await stored(E.peer)).toEqual([{ loan_type: "loan", amount: "77.00", currency: "EUR" }]);
  });
});
