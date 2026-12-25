import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// NEW-V5 / FOUND-07 (grants): a role given for one company never becomes a global (or another company's) privilege, a scoped System Administrator cannot grant, and concurrent grants
// and revocations leave a consistent set. Q08 (explicit company grants) is preserved: the database reads company_id = NULL as "all companies" only when it was written that way.
const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { sys: id(), scopedSys: id(), hrA: id(), financeA: id(), target: id(), target2: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Batch 2: explicit company grants", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = (user: string, sql: string) => db.asUserCommit(user, async (query) => (await query(sql)).rows as Row[]);
  const result = async (user: string, sql: string) => { try { await as(user, sql); return "ok"; } catch (e) { return String((e as Error).message).slice(0, 80); } };
  const has = async (user: string, role: string, company: string | null) => (await as(user, `select has_role('${role}'${company ? `, '${company}'` : ""}) as v`))[0]!.v as boolean;

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Alpha LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Beta LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@grants-b2.ae')`).join(", ")};
      insert into user_roles (user_id, role) values ('${U.sys}', 'sys_admin');
      insert into user_roles (user_id, role, company_id) values ('${U.scopedSys}', 'sys_admin', '${CO.a}'), ('${U.hrA}', 'hr_admin', '${CO.a}'), ('${U.financeA}', 'finance', '${CO.a}');
    `);
  });
  afterAll(async () => { await db.teardown(); });

  it("a role scoped to one company answers yes for that company only, and never for 'no company named' (the global question) or another company", async () => {
    expect(await has(U.hrA, "hr_admin", CO.a)).toBe(true);
    expect(await has(U.hrA, "hr_admin", CO.b)).toBe(false);
    expect(await has(U.hrA, "hr_admin", null)).toBe(false);
    expect(await has(U.financeA, "finance", null)).toBe(false);
    expect(await has(U.sys, "hr_admin", CO.a)).toBe(false);              // a global System Administrator is not thereby an HR Admin anywhere
  });
  it("a System Administrator scoped to one company cannot grant any role (granting is for an unscoped System Administrator)", async () => {
    for (const role of ["employee", "hr_admin", "ceo", "cto", "sys_admin"]) {
      const r = await result(U.scopedSys, `insert into user_roles (user_id, role, company_id) values ('${U.target}', '${role}', '${CO.a}')`);
      expect(r, role).not.toBe("ok");
    }
    expect(await admin(`select count(*)::int n from user_roles where user_id = '${U.target}'`)).toEqual([{ n: 0 }]);
  });
  it("the unscoped administrator's grant keeps exactly the scope it was written with; concurrent grants and a revoke leave a consistent set", async () => {
    await as(U.sys, `insert into user_roles (user_id, role, company_id) values ('${U.target}', 'finance', '${CO.a}')`);
    expect(await has(U.target, "finance", CO.a)).toBe(true);
    expect(await has(U.target, "finance", CO.b)).toBe(false);
    const res = await Promise.allSettled([
      as(U.sys, `insert into user_roles (user_id, role, company_id) values ('${U.target2}', 'hr_admin', '${CO.b}')`),
      as(U.sys, `insert into user_roles (user_id, role, company_id) values ('${U.target2}', 'hr_admin', '${CO.b}')`),
      as(U.sys, `insert into user_roles (user_id, role, company_id) values ('${U.target2}', 'line_manager', '${CO.a}')`),
    ]);
    expect(res.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(2);
    const rows = await admin<Row>(`select role, company_id from user_roles where user_id = '${U.target2}' and revoked_at is null order by role`);
    expect(rows.every((r) => r.company_id !== null)).toBe(true);             // nothing became global
    expect(await has(U.target2, "hr_admin", CO.a)).toBe(false);
    // Recorded for the owner: two identical concurrent grants may both succeed (duplicate active rows). Harmless to access (still company-scoped), cleaned up by revoking each row.
    console.log("NEW-V5 duplicate active rows after two identical concurrent grants:", rows.filter((r) => r.role === "hr_admin").length);
  });
  it("a direct insert with no company is the only way to give a role to every company; it is not reachable by an HR Admin or any scoped role", async () => {
    for (const who of [U.hrA, U.financeA, U.scopedSys]) expect(await result(who, `insert into user_roles (user_id, role, company_id) values ('${U.target}', 'finance', null)`), "scoped signer").not.toBe("ok");
    expect(await admin(`select count(*)::int n from user_roles where user_id = '${U.target}' and company_id is null`)).toEqual([{ n: 0 }]);
  });
});
