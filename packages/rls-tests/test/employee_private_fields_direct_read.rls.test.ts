import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round 3, "Protect employee details". The application (apps/web employees/[id]/page.tsx) now reads personal email, personal phone and date of birth in a separate
// query made only for the employee and in-scope HR Admin. This file characterises what the DATABASE itself returns to a direct read (the supported local data-access test):
// each of the three fields is tested separately, for each audience.
//
// KNOWN OPEN DATA-LAYER GAP (docs/enginious-os/modules/birthdays-today.md, section "Open data-layer gap"): employees_select lets a System Administrator, Finance, CEO, CTO and the
// line manager read the WHOLE row, so these three columns are readable by a direct API call even though the application no longer sends them. The `GAP:` tests assert today's
// behaviour so that a later column-level change must update them deliberately; they are not a statement that the behaviour is desired. No policy, grant or schema is changed here.

const CO_A = "00000000-0000-0000-0000-0000000f0a01";
const CO_B = "00000000-0000-0000-0000-0000000f0b01";
const U = (n: number) => `00000000-0000-0000-0000-0000000f1${String(n).padStart(3, "0")}`;
const E = (n: number) => `00000000-0000-0000-0000-0000000f2${String(n).padStart(3, "0")}`;
const [U_SELF, U_HR_A, U_HR_B, U_SYSADMIN, U_FIN, U_CEO, U_CTO, U_MGR, U_PEER, U_CEO_OTHER] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(U) as [string, string, string, string, string, string, string, string, string, string];
const [E_TARGET, E_MGR, E_PEER] = [1, 8, 9].map(E) as [string, string, string];
const FIELDS = ["personal_email", "phone", "date_of_birth"] as const;

describe("private employee fields: what a direct database read returns", () => {
  const db = new RlsTestDatabase();
  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('ZZ', 'Zedland', 'ZZD') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO_A}', 'Priv A', 'ZZ', 'ZZD'), ('${CO_B}', 'Priv B', 'ZZ', 'ZZD');
      insert into auth.users (id, email) values ${[U_SELF, U_HR_A, U_HR_B, U_SYSADMIN, U_FIN, U_CEO, U_CTO, U_MGR, U_PEER, U_CEO_OTHER].map((u, i) => `('${u}', 'priv${i}@example.invalid')`).join(",")};
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id, personal_email, phone, date_of_birth) values
        ('${E_MGR}', '${U_MGR}', 'PR-08', '${CO_A}', 'ZZ', 'Manager', 'Fict', '2024-01-01', null, null, null, null),
        ('${E_TARGET}', '${U_SELF}', 'PR-01', '${CO_A}', 'ZZ', 'Target', 'Fict', '2024-01-01', '${E_MGR}', 'target.private@example.invalid', '+000 000 0001', '1990-05-17'),
        ('${E_PEER}', '${U_PEER}', 'PR-09', '${CO_A}', 'ZZ', 'Peer', 'Fict', '2024-01-01', null, null, null, null);
      insert into user_roles (user_id, role, company_id) values
        ('${U_HR_A}', 'hr_admin', '${CO_A}'), ('${U_HR_B}', 'hr_admin', '${CO_B}'), ('${U_SYSADMIN}', 'sys_admin', null),
        ('${U_FIN}', 'finance', '${CO_A}'), ('${U_CEO}', 'ceo', '${CO_A}'), ('${U_CTO}', 'cto', '${CO_A}'), ('${U_CEO_OTHER}', 'ceo', '${CO_B}');
    `);
  }, 60_000);
  afterAll(async () => { await db.teardown(); });

  const read = (user: string, field: (typeof FIELDS)[number]) =>
    db.asUser(user, (query) => query(`select ${field} as v from employees where id = '${E_TARGET}'`)).then((r) => r.rows.map((x: { v: string | null }) => x.v));

  for (const field of FIELDS) {
    describe(field, () => {
      it("the employee and HR Admin of the company can read it", async () => {
        for (const u of [U_SELF, U_HR_A]) expect((await read(u, field)).length).toBe(1);
        for (const u of [U_SELF, U_HR_A]) expect((await read(u, field))[0]).not.toBeNull();
      });
      it("an unrelated employee, another company's HR Admin and another company's CEO get no row at all", async () => {
        for (const u of [U_PEER, U_HR_B, U_CEO_OTHER]) expect(await read(u, field)).toEqual([]);
      });
      it("GAP: System Administrator, Finance, CEO, CTO and the line manager can still read it directly (open data-layer gap, not changed here)", async () => {
        for (const u of [U_SYSADMIN, U_FIN, U_CEO, U_CTO, U_MGR]) { const v = await read(u, field); expect(v.length).toBe(1); expect(v[0]).not.toBeNull(); }
      });
    });
  }

  it("GAP (birthday notice): a plain employee cannot read a colleague's row, so the 'everyone in my company and country' birthday audience needs the separate database function proposed in docs", async () => {
    const rows = await db.asUser(U_PEER, (query) => query(`select id from employees where id = '${E_TARGET}'`));
    expect(rows.rowCount).toBe(0);
  });
});
