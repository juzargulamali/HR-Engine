import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// FOUND-06 / PEOPLE-11, CHARACTERISATION ONLY. The owner's decision on the global CEO/CTO grant policy is open; this file changes nothing and decides nothing. It records, with fictional
// accounts, what the database does TODAY, so the decision can be taken on facts. If a later change alters any line here, that is a policy change and needs the owner's decision first.
const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { sys1: id(), sys2: id(), hrA: id(), hrB: id(), staffA: id(), execCeo: id(), execCto: id(), outsider: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Executive (CEO/CTO) grant mechanics for an unscoped System Administrator, characterised (the permanent founder posts and scoped appointments of round 2 are proved in batch2_founder_protection.rls.test.ts; this file keeps the ordinary-grant paths)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = async (user: string, sql: string) => db.asUserCommit(user, async (query) => (await query(sql)).rows as Row[]);
  const outcome = async (user: string, sql: string) => { try { await as(user, sql); return "allowed"; } catch (e) { return String((e as Error).message).slice(0, 90); } };
  const grant = (user: string, role: string, company: string | null = null) => `insert into user_roles (user_id, role, company_id) values ('${user}', '${role}', ${company ? `'${company}'` : "null"})`;
  const active = async (user: string, role: string) => Number((await admin<{ n: string }>(`select count(*) n from user_roles where user_id = '${user}' and role = '${role}' and revoked_at is null`))[0]!.n);

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Alpha LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Beta LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@exec-b2.ae')`).join(", ")};
      insert into employees (user_id, employee_number, company_id, country_code, first_name, last_name, hire_date)
        values ('${U.staffA}', 'E-X-1', '${CO.a}', 'AE', 'Fict', 'Staff', '2024-01-01'), ('${U.hrA}', 'E-X-2', '${CO.a}', 'AE', 'Fict', 'HrA', '2024-01-01');
      insert into user_roles (user_id, role) values ('${U.sys1}', 'sys_admin'), ('${U.sys2}', 'sys_admin'), ('${U.execCeo}', 'ceo'), ('${U.execCto}', 'cto');
      insert into user_roles (user_id, role, company_id) values ('${U.hrA}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}');
    `);
  });
  afterAll(async () => { await db.teardown(); });

  it("GRANT PATHS (closeout, owner decision): NO System Administrator role can give ceo or cto, scoped or not; an HR Admin, an executive, an outsider cannot either (country appointments are founder-only: batch2_founder_protection)", async () => {
    expect(await outcome(U.sys1, grant(U.staffA, "cto"))).not.toBe("allowed");                     // the administrator role alone gives no authority over a CEO or CTO post
    expect(await active(U.staffA, "cto")).toBe(0);
    expect(await outcome(U.sys1, grant(U.outsider, "ceo", CO.b))).not.toBe("allowed");              // also scoped to one company
    expect(await active(U.outsider, "ceo")).toBe(0);
    for (const who of [U.hrA, U.hrB, U.execCeo, U.execCto, U.outsider, U.staffA]) {
      const r = await outcome(who, grant(U.outsider, "ceo"));
      expect(r, `a ${Object.entries(U).find(([, v]) => v === who)?.[0]} granting ceo`).not.toBe("allowed");
    }
  });
  it("SELF-PROMOTION: nobody can give themselves a role while the safeguard switch is on (the default); the switch is owner SQL, not reachable by signed-in people", async () => {
    expect(await outcome(U.sys1, grant(U.sys1, "ceo"))).toMatch(/cannot give yourself a role/);
    expect(await as(U.sys1, `with u as (update user_roles set revoked_at = null where user_id = '${U.sys1}' returning 1) select count(*)::text n from u`).catch(() => [{ n: "denied" }])).toSatisfy((r: Row[]) => r[0]!.n === "0" || r[0]!.n === "denied");   // no update path for signed-in people
    await outcome(U.sys1, `update hr_personal_adjustment_settings set enforce = false`);   // the test harness re-grants table privileges, so only the row-level result is asserted: the switch cannot be changed from a signed-in session
    expect(await admin(`select enforce from hr_personal_adjustment_settings`)).toEqual([{ enforce: true }]);
    // closeout: two cooperating administrators can no longer make one of them a CEO either
    expect(await outcome(U.sys2, grant(U.sys1, "ceo"))).not.toBe("allowed");
    expect(await active(U.sys1, "ceo")).toBe(0);
  });
  it("REVOCATION: only a System Administrator, never their own, never the last administrator; revoking an executive has no 'last executive' protection and no second approval", async () => {
    const ceoGrant = (await admin<{ id: string }>(`select id from user_roles where user_id = '${U.execCeo}' and role = 'ceo' and revoked_at is null`))[0]!.id;
    expect(await outcome(U.hrA, `select revoke_role_grant('${ceoGrant}')`)).toMatch(/Only a System Administrator/);
    expect(await outcome(U.execCeo, `select revoke_role_grant('${ceoGrant}')`)).toMatch(/Only a System Administrator/);   // an executive cannot revoke even their own
    expect(await outcome(U.sys1, `select revoke_role_grant('${ceoGrant}')`)).toBe("allowed");
    const ctoGrant = (await admin<{ id: string }>(`select id from user_roles where user_id = '${U.execCto}' and role = 'cto' and revoked_at is null`))[0]!.id;
    expect(await outcome(U.sys2, `select revoke_role_grant('${ctoGrant}')`)).toBe("allowed");                                 // the company can end with no active CEO or CTO
    expect(await admin<{ n: string }>(`select count(*) n from user_roles where role in ('ceo','cto') and revoked_at is null and user_id in ('${U.execCeo}', '${U.execCto}')`)).toEqual([{ n: "0" }]);
    const own = (await admin<{ id: string }>(`select id from user_roles where user_id = '${U.sys1}' and role = 'sys_admin' and revoked_at is null`))[0]!.id;
    expect(await outcome(U.sys1, `select revoke_role_grant('${own}')`)).toMatch(/own role/);
  });
  it("RECOVERY PATH: with no active executive left, the only way back is owner SQL; approvals that need a CEO or CTO resolve to nobody until then", async () => {
    expect(await admin<{ n: string }>(`select count(*) n from user_roles where role in ('ceo','cto') and revoked_at is null and user_id in ('${U.execCeo}', '${U.execCto}')`)).toEqual([{ n: "0" }]);
    expect(await outcome(U.sys2, grant(U.execCeo, "ceo"))).not.toBe("allowed");                                              // a System Administrator can no longer restore a CEO or CTO
    await admin(`insert into user_roles (user_id, role) values ('${U.execCeo}', 'ceo')`);                                    // owner SQL (no signed-in person) is the recovery path
    expect(await active(U.execCeo, "ceo")).toBe(1);
  });
});
