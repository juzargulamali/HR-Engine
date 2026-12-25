import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round 2, FOUND-06 / PEOPLE-11 (owner decision of 26 Dec 2026): the global CEO and CTO posts are fixed and bound to two verified accounts.
// Fictional accounts only; the bindings are seeded the way the install reads them (the active unscoped holder of each post).
const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { ceo: id(), cto: id(), sys1: id(), sys2: id(), hrA: id(), staffA: id(), staffB: id(), scopedCeo: id(), head: id(), team: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Founder protection: fixed global CEO/CTO, scoped appointments, one effective grant", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = async (user: string, sql: string) => db.asUserCommit(user, async (query) => (await query(sql)).rows as Row[]);
  const outcome = async (user: string, sql: string) => { try { await as(user, sql); return "allowed"; } catch (e) { return String((e as Error).message).slice(0, 110); } };
  const service = async (sql: string) => { try { await admin(`do $x$ begin set local role service_role; ${sql}; end $x$`); return "allowed"; } catch (e) { return String((e as Error).message).slice(0, 110); } };
  const grant = (user: string, role: string, company: string | null = null, country: string | null = null) =>
    `insert into user_roles (user_id, role, company_id, country_code) values ('${user}', '${role}', ${company ? `'${company}'` : "null"}, ${country ? `'${country}'` : "null"})`;
  const active = async (user: string, role: string, company: string | null = null) =>
    Number((await admin<{ n: string }>(`select count(*) n from user_roles where user_id = '${user}' and role = '${role}' and revoked_at is null and company_id ${company ? `= '${company}'` : "is null"}`))[0]!.n);
  const grantId = async (user: string, role: string, company: string | null) =>
    (await admin<{ id: string }>(`select id from user_roles where user_id = '${user}' and role = '${role}' and revoked_at is null and company_id ${company ? `= '${company}'` : "is null"} limit 1`))[0]!.id;

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Alpha LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Beta LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@founder-b2.ae')`).join(", ")};
      insert into employees (user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${U.ceo}', 'F-1', '${CO.a}', 'AE', 'Fict', 'Ceo', '2024-01-01'), ('${U.staffA}', 'F-2', '${CO.a}', 'AE', 'Fict', 'StaffA', '2024-01-01'),
        ('${U.head}', 'F-3', '${CO.a}', 'AE', 'Fict', 'Head', '2024-01-01'), ('${U.team}', 'F-4', '${CO.a}', 'AE', 'Fict', 'Team', '2024-01-01'),
        ('${U.staffB}', 'F-5', '${CO.b}', 'AE', 'Fict', 'StaffB', '2024-01-01');
      update employees set manager_id = (select id from employees where user_id = '${U.head}') where user_id = '${U.team}';
      update employees set manager_id = (select id from employees where user_id = '${U.ceo}') where user_id = '${U.head}';
      insert into user_roles (user_id, role) values ('${U.sys1}', 'sys_admin'), ('${U.sys2}', 'sys_admin'), ('${U.ceo}', 'ceo'), ('${U.cto}', 'cto');
      insert into user_roles (user_id, role, company_id) values ('${U.hrA}', 'hr_admin', '${CO.a}');
      insert into executive_founder_bindings (role, user_id) values ('ceo', '${U.ceo}'), ('cto', '${U.cto}');
      update profiles set account_status = 'active', is_active = true; grant all on all tables in schema public to service_role; grant execute on all functions in schema public to service_role;
    `);
  });
  afterAll(async () => { await db.teardown(); });

  it("no administrator, executive or service key can grant, widen, replace, revoke or change either global post; owner SQL can (the documented recovery)", async () => {
    expect(await outcome(U.sys1, grant(U.staffA, "ceo"))).toMatch(/posts are fixed/);
    expect(await outcome(U.sys1, grant(U.staffA, "cto"))).toMatch(/posts are fixed/);
    expect(await outcome(U.ceo, grant(U.staffA, "cto"))).toMatch(/posts are fixed|row-level security/);       // a founder cannot hand the global post to someone else either
    expect(await service(grant(U.staffA, "ceo"))).toMatch(/posts are fixed/);
    for (const [who, role] of [[U.ceo, "ceo"], [U.cto, "cto"]] as const) {
      const g = await grantId(who, role, null);
      expect(await outcome(U.sys1, `select revoke_role_grant('${g}')`)).toMatch(/posts are fixed/);
      expect(await outcome(U.ceo, `select revoke_role_grant('${g}')`)).toMatch(/posts are fixed|Only a System/);
      expect(await service(`update user_roles set revoked_at = now() where id = '${g}'`)).toMatch(/posts are fixed/);
      expect(await service(`update user_roles set company_id = '${CO.a}' where id = '${g}'`)).toMatch(/posts are fixed/);
      expect(await service(`delete from user_roles where id = '${g}'`)).toMatch(/posts are fixed/);
      expect(await active(who, role)).toBe(1);
    }
    // owner SQL (no signed-in identity) is the controlled recovery: it works, and is put back
    await admin(`update user_roles set revoked_at = now() where user_id = '${U.cto}' and role = 'cto' and company_id is null`);
    expect(await active(U.cto, "cto")).toBe(0);
    await admin(`update user_roles set revoked_at = null where user_id = '${U.cto}' and role = 'cto' and company_id is null`);
    expect(await active(U.cto, "cto")).toBe(1);
  });

  it("no indirect path disables a founder: deactivation, unlinking the employee record, removing it, ending it, deleting the login", async () => {
    expect(await outcome(U.sys1, `select set_account_status('${U.ceo}', 'deactivated', 'test')`)).toMatch(/cannot be deactivated here/);
    expect(await service(`update profiles set account_status = 'deactivated' where id = '${U.cto}'`)).toMatch(/cannot be deactivated here/);
    expect(await service(`update profiles set is_active = false where id = '${U.cto}'`)).toMatch(/cannot be deactivated here/);
    expect(await service(`update employees set user_id = null where user_id = '${U.ceo}'`)).toMatch(/keep their employee link/);
    expect(await service(`update employees set deleted_at = now() where user_id = '${U.ceo}'`)).toMatch(/keep their employee link/);
    expect(await service(`update employees set employment_status = 'terminated' where user_id = '${U.ceo}'`)).toMatch(/keep their employee link/);
    expect(await service(`delete from employees where user_id = '${U.ceo}'`)).toMatch(/keep their employee link/);
    expect(await outcome(U.hrA, `select permanently_delete_employee((select id from employees where user_id = '${U.ceo}'))`)).not.toBe("allowed");
    expect(await admin(`select id from employees where user_id = '${U.ceo}' and deleted_at is null and user_id is not null`)).toHaveLength(1);
    const del = await admin(`do $x$ begin delete from auth.users where id = '${U.cto}'; end $x$`).then(() => "allowed", (e) => String(e.message).slice(0, 90));
    expect(del).toMatch(/cannot be deleted|NOT installed|violates/);                                      // the login-delete guard (or, where the platform refused to install it, the foreign key on the post)
    expect(await admin(`select 1 from auth.users where id = '${U.cto}'`)).toHaveLength(1);
    // an ordinary account is untouched by all of this
    expect(await outcome(U.sys1, `select set_account_status('${U.staffA}', 'deactivated', 'test')`)).toBe("allowed");
    expect(await outcome(U.sys1, `select set_account_status('${U.staffA}', 'active', 'back')`)).toBe("allowed");
  });

  it("FOUND-07: the login-delete guard runs for the Auth service role with NO broad grant: an ordinary disposable login is deleted, a founder login is refused, nothing else is readable by that role", async () => {
    await admin(`do $r$ begin
      if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then create role supabase_auth_admin nologin; end if;
      grant usage on schema auth, public to supabase_auth_admin;
      grant select, delete on auth.users to supabase_auth_admin;
    end $r$`);
    const spare = id();
    await admin(`insert into auth.users (id, email) values ('${spare}', 'disposable@founder-b2.ae')`);
    const asAuth = (sql: string) => admin(`do $x$ begin set local role supabase_auth_admin; ${sql}; end $x$`).then(() => "allowed", (e) => String(e.message).slice(0, 110));
    expect(await asAuth(`delete from auth.users where id = '${spare}'`)).toBe("allowed");
    expect(await admin(`select 1 from auth.users where id = '${spare}'`)).toHaveLength(0);
    expect(await asAuth(`delete from auth.users where id = '${U.cto}'`)).toMatch(/cannot be deleted/);
    expect(await admin(`select 1 from auth.users where id = '${U.cto}'`)).toHaveLength(1);
    // the role was given nothing on the founder tables
    expect(await asAuth(`perform 1 from public.executive_founder_bindings limit 1`)).toMatch(/permission denied/);
    expect(await asAuth(`perform 1 from public.user_roles limit 1`)).toMatch(/permission denied/);
    expect(await asAuth(`update public.user_roles set revoked_at = now() where user_id = '${U.cto}'`)).toMatch(/permission denied/);
  });

  it("FOUND-07 (targeted QA): the unlink records exactly the rows THIS attempt changed; a restore touches only those, never a link another administrator emptied or re-pointed; founders and signed-in people are refused", async () => {
    const emp = (await admin<{ id: string }>(`select id from employees where user_id = '${U.staffB}'`))[0]!.id;
    const tok = () => randomUUID();
    const linked = async () => (await admin<{ user_id: string | null }>(`select user_id from employees where id = '${emp}'`))[0]!.user_id;
    const ledger = async (t: string) => Number((await admin<{ n: string }>(`select count(*) n from account_unlink_ledger where token = '${t}'`))[0]!.n);
    // 1. this attempt really unlinks: recorded, and the restore puts back exactly that row
    const t1 = tok();
    expect(await service(`perform account_unlinked_by('${t1}')`)).toBe("allowed");   // the service role may call them
    await admin(`select account_unlink_employees('${U.staffB}', array['${emp}']::uuid[], '${t1}')`);
    expect(await linked()).toBeNull(); expect(await ledger(t1)).toBe(1);
    await admin(`select account_relink_employees('${U.staffB}', '${t1}')`);
    expect(await linked()).toBe(U.staffB); expect(await ledger(t1)).toBe(0);
    // 2. another administrator emptied the link first: this attempt changes and records nothing, so its restore cannot re-attach the login
    await admin(`update employees set user_id = null where id = '${emp}'`);
    const t2 = tok();
    await admin(`select account_unlink_employees('${U.staffB}', array['${emp}']::uuid[], '${t2}')`);
    expect(await ledger(t2)).toBe(0);
    await admin(`select account_relink_employees('${U.staffB}', '${t2}')`);
    expect(await linked(), "the other administrator's empty link stands").toBeNull();
    // 3. this attempt unlinked, then someone linked the record to a different login: the restore leaves their decision alone
    await admin(`update employees set user_id = '${U.staffB}' where id = '${emp}'`);
    const t3 = tok();
    await admin(`select account_unlink_employees('${U.staffB}', array['${emp}']::uuid[], '${t3}')`);
    const other = randomUUID(); await admin(`insert into auth.users (id, email) values ('${other}', 'other-login@founder-b2.ae')`);
    await admin(`update employees set user_id = '${other}' where id = '${emp}'`);                    // another administrator linked the record to a different login
    const after = await linked(); expect(after).toBe(other);
    await admin(`select account_relink_employees('${U.staffB}', '${t3}')`);
    expect(await linked()).toBe(after); expect(await ledger(t3)).toBe(0);
    await admin(`update employees set user_id = '${U.staffB}' where id = '${emp}'`);
    // 4. a fixed founder's link is never changed through it, and nobody signed in can call any of these
    const empCeo = (await admin<{ id: string }>(`select id from employees where user_id = '${U.ceo}'`))[0]!.id;
    await expect(admin(`select account_unlink_employees('${U.ceo}', array['${empCeo}']::uuid[], '${tok()}')`)).rejects.toThrow(/fixed CEO or CTO account/);
    for (const fn of [`account_unlink_employees('${U.staffB}', array['${emp}']::uuid[], '${tok()}')`, `account_unlinked_by('${tok()}')`, `account_relink_employees('${U.staffB}', '${tok()}')`, `account_unlink_forget('${tok()}')`]) {
      for (const who of [U.sys1, U.hrA, U.staffA]) expect(await outcome(who, `select ${fn}`), `${fn} as ${who}`).toMatch(/permission denied/);
    }
    await admin(`insert into account_unlink_ledger (token, employee_id, user_id) values ('${tok()}', '${emp}', '${U.staffB}')`);
    for (const who of [U.sys1, U.hrA, U.staffA]) {
      const seen = await as(who, `select count(*)::int n from account_unlink_ledger`).then((r) => r[0]!.n, () => 0);   // denied, or row security shows nothing
      expect(seen, `the ledger is invisible to ${who}`).toBe(0);
    }
    expect(await linked()).toBe(U.staffB);
  });
  it("scoped country appointments: either founder appoints and ends one company's CEO or CTO; no all-companies row, no other role, no country-only row, no widening", async () => {
    expect(await outcome(U.ceo, grant(U.scopedCeo, "ceo", CO.a))).toBe("allowed");
    expect(await outcome(U.cto, grant(U.staffB, "cto", CO.b))).toBe("allowed");
    expect(await active(U.scopedCeo, "ceo", CO.a)).toBe(1);
    expect(await outcome(U.ceo, grant(U.staffA, "ceo"))).toMatch(/posts are fixed|row-level security/);                 // "all companies" is a global post
    expect(await outcome(U.ceo, grant(U.staffA, "ceo", null, "AE"))).toMatch(/row-level security/);                    // no country-only row
    for (const role of ["sys_admin", "hr_admin", "finance"]) expect(await outcome(U.ceo, grant(U.staffA, role, CO.a)), role).toMatch(/row-level security/);
    expect(await outcome(U.ceo, grant(U.ceo, "cto", CO.b))).toMatch(/cannot give yourself/);                           // the self-grant rule stays
    for (const who of [U.scopedCeo, U.hrA, U.staffA]) expect(await outcome(who, grant(U.team, "cto", CO.a)), "non-founder").toMatch(/row-level security|Only the CEO or CTO can appoint/);
    // a System Administrator who is not a founder has NO authority over any country CEO or CTO post (owner decision, closeout)
    expect(await outcome(U.sys1, grant(U.staffA, "cto", CO.b))).toMatch(/row-level security|Only the CEO or CTO can appoint/);
    // a scoped title never answers a global check or another company's check
    expect(await as(U.scopedCeo, `select has_role('ceo') a, has_role('ceo', '${CO.b}') b, has_role('ceo', '${CO.a}') c`)).toEqual([{ a: false, b: false, c: true }]);
    expect(await as(U.scopedCeo, `select is_global_founder() f`)).toEqual([{ f: false }]);
    // ending: a founder ends a scoped appointment (one effective revocation, repeat is quiet); cannot end an ordinary role or the other founder
    const g = await grantId(U.scopedCeo, "ceo", CO.a);
    const both = await Promise.all([U.cto, U.ceo].map((u) => outcome(u, `select revoke_role_grant('${g}')`)));
    expect(both.filter((r) => r === "allowed")).toHaveLength(1);                                                  // one effective revocation; the other changes nothing
    expect(both.filter((r) => /no longer exists/.test(r))).toHaveLength(1);
    expect((await admin<{ n: string }>(`select count(*) n from user_roles where id = '${g}' and revoked_at is not null`))[0]!.n).toBe("1");
    const hr = await grantId(U.hrA, "hr_admin", CO.a);
    expect(await outcome(U.ceo, `select revoke_role_grant('${hr}')`)).toMatch(/Only a System/);
    expect(await outcome(U.ceo, `select revoke_role_grant('${await grantId(U.cto, "cto", null)}')`)).toMatch(/posts are fixed|Only a System/);
    // an appointed scoped CEO cannot appoint anyone, and a founder whose account is deactivated by the owner no longer counts as verified
    await admin(`update profiles set account_status = 'deactivated' where id = '${U.cto}'`);
    expect(await outcome(U.cto, grant(U.team, "cto", CO.a))).toMatch(/row-level security|not active/);
    await admin(`update profiles set account_status = 'active' where id = '${U.cto}'`);
  });

  it("closeout: only a verified global founder appoints, changes or ends a country CEO or CTO; an administrator, a country executive, an inactive founder and a service key cannot, on any path, and nothing changes", async () => {
    // fixtures: a clean slate (owner SQL), then a scoped CEO of company A (appointed by the CEO) and a scoped CTO of company B (appointed by the CTO)
    await admin(`update user_roles set revoked_at = now() where role in ('ceo','cto') and company_id is not null and revoked_at is null`);
    expect(await outcome(U.ceo, grant(U.staffA, "ceo", CO.a))).toBe("allowed");
    expect(await outcome(U.cto, grant(U.staffB, "cto", CO.b))).toBe("allowed");
    const gA = await grantId(U.staffA, "ceo", CO.a), gB = await grantId(U.staffB, "cto", CO.b);
    const snapshot = async () => admin(`select id, user_id, role, company_id, country_code, revoked_at, granted_by from user_roles where role in ('ceo','cto') and (company_id is not null or country_code is not null) order by id`);
    const before = await snapshot();
    // a System Administrator (not a founder): insert, revoke, direct writes, stale requests
    expect(await outcome(U.sys1, grant(U.team, "cto", CO.a))).toMatch(/row-level security|Only the CEO or CTO can appoint/);
    expect(await outcome(U.sys1, grant(U.team, "ceo", null, "AE"))).toMatch(/row-level security|Only the CEO or CTO can appoint/);
    expect(await outcome(U.sys1, `select revoke_role_grant('${gA}')`)).toMatch(/Only the CEO or CTO can end a country/);
    expect(await outcome(U.sys1, `update user_roles set company_id = '${CO.b}' where id = '${gA}'`)).toMatch(/permission denied|row-level|no rows|allowed/);
    // a country executive and an HR Admin
    for (const who of [U.staffA, U.staffB, U.hrA]) {
      expect(await outcome(who, `select revoke_role_grant('${gA}')`)).toMatch(/Only a System Administrator|Only the CEO or CTO/);
      expect(await outcome(who, grant(U.team, "ceo", CO.a))).toMatch(/row-level security|Only the CEO or CTO can appoint/);
    }
    // the service key (no signed-in identity) cannot write or end an appointment, change its scope, or delete it
    expect(await service(`update user_roles set revoked_at = now() where id = '${gA}'`)).toMatch(/Only the CEO or CTO can change or end/);
    expect(await service(`update user_roles set company_id = '${CO.b}' where id = '${gA}'`)).toMatch(/Only the CEO or CTO can change or end/);
    expect(await service(`update user_roles set user_id = '${U.team}' where id = '${gA}'`)).toMatch(/Only the CEO or CTO can change or end/);
    expect(await service(`delete from user_roles where id = '${gA}'`)).toMatch(/ended, never deleted|Only the CEO or CTO/);
    expect(await service(`insert into user_roles (user_id, role, company_id) values ('${U.team}', 'cto', '${CO.a}')`)).toMatch(/Only the CEO or CTO can appoint/);
    // an inactive founder is not verified
    await admin(`update profiles set account_status = 'deactivated' where id = '${U.cto}'`);
    expect(await outcome(U.cto, `select revoke_role_grant('${gB}')`)).toMatch(/Only the CEO or CTO can end|Only a System Administrator/);
    expect(await outcome(U.cto, grant(U.team, "cto", CO.b))).toMatch(/row-level security|Only the CEO or CTO can appoint|not active/);
    await admin(`update profiles set account_status = 'active' where id = '${U.cto}'`);
    expect(await snapshot()).toEqual(before);                                                                     // every denied attempt left every appointment exactly as it was
    // suspension of the appointed person keeps the appointment (and does not reassign it)
    expect(await outcome(U.sys1, `select set_account_status('${U.staffA}', 'deactivated', 'suspended')`)).toBe("allowed");
    expect(await snapshot()).toEqual(before);
    expect(await outcome(U.sys1, `select set_account_status('${U.staffA}', 'active', 'back')`)).toBe("allowed");
    // each founder alone ends the other company's appointment; the other company is unaffected; the ended one stays as history
    expect(await outcome(U.ceo, `select revoke_role_grant('${gB}')`)).toBe("allowed");
    expect(await active(U.staffB, "cto", CO.b)).toBe(0);
    expect(await active(U.staffA, "ceo", CO.a)).toBe(1);                                                          // company A unaffected
    expect(await outcome(U.cto, `select revoke_role_grant('${gA}')`)).toBe("allowed");
    expect(await active(U.staffA, "ceo", CO.a)).toBe(0);
    expect((await admin(`select count(*)::int n from user_roles where id in ('${gA}', '${gB}')`))[0]!.n).toBe(2);   // history kept
    // the audit trail says who acted, on whom, where and when (existing trigger on user_roles)
    const aud = await admin<{ action: string; actor_id: string; company_id: string | null; who: string; at: string }>(`select action, actor_id, company_id, coalesce(after_data->>'user_id', before_data->>'user_id') who, occurred_at::text at from audit_log where table_name = 'user_roles' and record_id in ('${gA}', '${gB}') order by occurred_at`);
    expect(aud.some((r) => r.action === "insert" && r.actor_id === U.ceo && r.company_id === CO.a && r.who === U.staffA && !!r.at)).toBe(true);
    expect(aud.some((r) => r.action === "update" && r.actor_id === U.cto && r.company_id === CO.a && r.who === U.staffA)).toBe(true);
    expect(aud.some((r) => r.action === "update" && r.actor_id === U.ceo && r.company_id === CO.b && r.who === U.staffB)).toBe(true);
    // stale request: the same revocation again changes nothing
    expect(await outcome(U.ceo, `select revoke_role_grant('${gA}')`)).toMatch(/no longer exists/);
    // a founder who also holds System Administrator qualifies through the founder binding only: the administrator role alone never did
    await admin(`insert into user_roles (user_id, role) values ('${U.ceo}', 'sys_admin')`);
    expect(await outcome(U.ceo, grant(U.staffA, "ceo", CO.a))).toBe("allowed");
    await admin(`update user_roles set revoked_at = now() where user_id = '${U.ceo}' and role = 'sys_admin'`);
  });

  it("two identical grants at the same moment leave one active grant; historical duplicates are left exactly as they are", async () => {
    const results = await Promise.all([1, 2, 3].map(() => outcome(U.sys1, grant(U.team, "finance", CO.a))));
    expect(results.filter((r) => r === "allowed")).toHaveLength(1);
    expect(results.filter((r) => /already has that role/.test(r))).toHaveLength(2);
    expect(await active(U.team, "finance", CO.a)).toBe(1);
    // two historical duplicates written by the owner stay as they are; each can be ended once
    await admin(`insert into user_roles (user_id, role, company_id) values ('${U.head}', 'finance', '${CO.b}'), ('${U.head}', 'finance', '${CO.b}')`);
    expect(await active(U.head, "finance", CO.b)).toBe(2);
    const ids = (await admin<{ id: string }>(`select id from user_roles where user_id = '${U.head}' and role = 'finance' and revoked_at is null`)).map((r) => r.id);
    expect((await Promise.all(ids.map(() => outcome(U.sys1, `select revoke_role_grant('${ids[0]}')`)))).filter((r) => r === "allowed")).toHaveLength(1);
    expect(await active(U.head, "finance", CO.b)).toBe(1);
  });

  it("team → head → executive reporting chain across companies stays bounded and correct (existing cycle protection preserved)", async () => {
    const head = (await admin<{ id: string }>(`select id from employees where user_id = '${U.head}'`))[0]!.id;
    const team = (await admin<{ id: string }>(`select id from employees where user_id = '${U.team}'`))[0]!.id;
    expect(await as(U.head, `select is_manager_of('${team}') v`)).toEqual([{ v: true }]);
    expect(await as(U.ceo, `select is_manager_of('${team}') v, is_manager_of('${head}') h`)).toEqual([{ v: true, h: true }]);
    expect(await as(U.staffB, `select is_manager_of('${team}') v`)).toEqual([{ v: false }]);                      // a separate company's person is nobody's manager here
    const circle = await admin(`update employees set manager_id = '${team}' where id = '${head}'`).then(() => "allowed", (e) => String(e.message).slice(0, 80));
    expect(circle).not.toBe("allowed");                                                                            // a circle is refused (guard rows 93 to 97)
  });
});
