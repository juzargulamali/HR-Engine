import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Follow-up to A17 (letters_pending_storage). Found in the Session A pilot: a deactivated HR Admin / CEO / CTO / employee with an EXISTING session still passed the
// storage policies of the `letters` bucket, because those policies call has_role() / current_employee_id() only, and neither looks at account status. The letter ROW
// (generated_letters) was already hidden from such a session, but only by accident (its policy subqueries employees, which an inactive session cannot read); the stored
// FILE (storage.objects) had no such protection.
// Expected behaviour (migration 20270122000800_letters_storage_active_session): every letters-bucket policy also needs an ACTIVE signed-in session (pay_session_active()).
// Role, company scope, folder and issue-state rules are unchanged. Other buckets are NOT touched by this change.
// Each assertion is labelled with caller, state, object and operation. The SAME caller (same user id, same grants, same employee link) is read before and after
// deactivating only their profile. Fixtures use the privileged connection; every protected read or write goes through the normal `authenticated` role with row security enforced.

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { emp: id(), peer: id(), hr: id(), ceo: id(), cto: id(), hrB: id(), empB: id() };
const E = { emp: id(), peer: id(), hr: id(), ceo: id(), cto: id(), empB: id() };
const TPL = id();

describe("Letters bucket: an INACTIVE signed-in session gets nothing, an active one keeps exactly its designed access", () => {
  const db = new RlsTestDatabase();
  const log: string[] = [];
  const nm = (co: string, emp: string, tag: string) => `${co}/${emp}/letters/${id()}-${tag}.pdf`;
  let issued = "", pending = "", other = "";
  const count = (user: string, name: string) => db.asUser(user, async (q) => (await q("select name from storage.objects where bucket_id = 'letters' and name = $1", [name])).rows.length);
  const rowCount = (name: string) => db.seed(`select count(*)::int as n from storage.objects where bucket_id = 'letters' and name = '${name}'`).then((r) => r.rows[0].n as number);
  const status = (u: string) => db.seed(`select account_status || '/' || is_active as s from profiles where id = '${u}'`).then((r) => r.rows[0].s as string);
  const grants = (u: string) => db.seed(`select (select count(*) from user_roles where user_id = '${u}' and revoked_at is null)::int as r, (select count(*) from employees where user_id = '${u}')::int as e`).then((r) => `${r.rows[0].r}roles/${r.rows[0].e}employee`);
  const deactivate = (u: string) => db.seed(`update profiles set is_active = false, account_status = 'deactivated' where id = '${u}'`);
  const activate = (u: string) => db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${u}'`);
  const note = (s: string) => log.push(s);

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into storage.buckets (id, name, public) values ('letters', 'letters', false), ('employee-documents', 'employee-documents', false) on conflict (id) do nothing;
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Enginious UAE', 'AE', 'AED'), ('${CO.b}', 'Other Co', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@letters.ae')`).join(", ")};
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.emp}', '${U.emp}', 'L-1', '${CO.a}', 'AE', 'Erin', 'Employee', '2024-01-01'),
        ('${E.peer}', '${U.peer}', 'L-2', '${CO.a}', 'AE', 'Pia', 'Peer', '2024-01-01'),
        ('${E.hr}', '${U.hr}', 'L-3', '${CO.a}', 'AE', 'Hana', 'Hr', '2024-01-01'),
        ('${E.ceo}', '${U.ceo}', 'L-4', '${CO.a}', 'AE', 'Cara', 'Ceo', '2024-01-01'),
        ('${E.cto}', '${U.cto}', 'L-5', '${CO.a}', 'AE', 'Tom', 'Cto', '2024-01-01'),
        ('${E.empB}', '${U.empB}', 'L-6', '${CO.b}', 'AE', 'Bea', 'Other', '2024-01-01');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.ceo}', 'ceo', '${CO.a}'), ('${U.cto}', 'cto', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}');
      insert into letter_templates (id, company_id, template_type, name, body_template) values ('${TPL}', '${CO.a}', 'salary_certificate', 'Salary certificate', 'To whom it may concern: {{employee.full_name}}');
      update profiles set is_active = true, account_status = 'active';
    `);
    issued = nm(CO.a, E.emp, "issued"); pending = nm(CO.a, E.emp, "pending"); other = nm(CO.b, E.empB, "other-issued");
    await db.seed(`
      insert into storage.objects (bucket_id, name) values ('letters', '${issued}'), ('letters', '${pending}'), ('letters', '${other}'), ('employee-documents', '${CO.a}/${E.emp}/contract.pdf');
      insert into generated_letters (employee_id, template_id, generated_by, file_path, status) values
        ('${E.emp}', '${TPL}', '${U.hr}', '${issued}', 'issued'), ('${E.emp}', '${TPL}', '${U.hr}', '${pending}', 'pending_approval'), ('${E.empB}', '${TPL}', '${U.hr}', '${other}', 'issued');`);
  }, 90_000);
  afterAll(async () => { console.info(["LETTERS STORAGE MATRIX", ...log].join("\n")); await db.teardown(); });

  // [caller, role label, objects they must read while ACTIVE (expected count per object [issued, pending, other-company])]
  const READ: Array<[string, string, [number, number, number]]> = [
    ["emp", "employee (own letters)", [1, 0, 0]], ["hr", "HR Admin (company A)", [1, 1, 0]], ["ceo", "CEO (company A)", [1, 1, 0]], ["cto", "CTO (company A)", [1, 1, 0]],
    ["hrB", "HR Admin (company B, wrong company)", [0, 0, 1]], ["peer", "employee peer (other person's letters)", [0, 0, 0]],
  ];

  it.each(READ)("SELECT %s: active access exactly as designed, and NOTHING once only their profile is deactivated (same user id and grants)", async (who, label, expected) => {
    const u = U[who as keyof typeof U];
    const names = [issued, pending, other];
    const g0 = await grants(u); const s0 = await status(u);
    const before = [await count(u, issued), await count(u, pending), await count(u, other)];
    note(`SELECT ${label} | state ${s0} ${g0} | issued/pending/other-company = ${before.join("/")}`);
    expect(before, `${label} active`).toEqual(expected);
    await deactivate(u);
    try {
      const g1 = await grants(u); const s1 = await status(u);
      const after = [await count(u, names[0]!), await count(u, names[1]!), await count(u, names[2]!)];
      note(`SELECT ${label} | state ${s1} ${g1} | issued/pending/other-company = ${after.join("/")}`);
      expect(g1, "same grants and employee link").toBe(g0);
      expect(after, `${label} inactive`).toEqual([0, 0, 0]);
    } finally { await activate(u); }
  });

  it("INSERT: active HR stores a letter file (positive control, stored state read back); the same HR, inactive, is refused and nothing is stored", async () => {
    const good = nm(CO.a, E.emp, "hr-active-insert"), bad = nm(CO.a, E.emp, "hr-inactive-insert");
    await db.asUserCommit(U.hr, async (q) => q("insert into storage.objects (bucket_id, name) values ('letters', $1)", [good]));
    expect(await rowCount(good)).toBe(1);
    note("INSERT HR Admin active | stored rows = 1");
    await deactivate(U.hr);
    try {
      let outcome = "no error";
      try { await db.asUserCommit(U.hr, async (q) => q("insert into storage.objects (bucket_id, name) values ('letters', $1)", [bad])); } catch (e) { outcome = String((e as Error).message); }
      note(`INSERT HR Admin inactive | outcome "${outcome}" | stored rows = ${await rowCount(bad)}`);
      expect(outcome).toMatch(/row-level security/);
      expect(await rowCount(bad)).toBe(0);
    } finally { await activate(U.hr); }
  });

  it("INSERT: the wrong company's active HR and an active employee are refused (unchanged)", async () => {
    for (const who of [U.hrB, U.emp]) {
      const bad = nm(CO.a, E.emp, "wrong-insert");
      await expect(db.asUserCommit(who, async (q) => q("insert into storage.objects (bucket_id, name) values ('letters', $1)", [bad]))).rejects.toThrow(/row-level security/);
      expect(await rowCount(bad)).toBe(0);
    }
  });

  it("DELETE: active HR deletes a file (positive control); inactive HR deletes nothing; wrong-company HR deletes nothing; stored state read back", async () => {
    const mk = async (tag: string) => { const n = nm(CO.a, E.emp, tag); await db.seed(`insert into storage.objects (bucket_id, name) values ('letters', '${n}')`); return n; };
    const del = (who: string, n: string) => db.asUserCommit(who, async (q) => (await q("delete from storage.objects where bucket_id = 'letters' and name = $1", [n])).rowCount);
    const a = await mk("del-active"); expect(await del(U.hr, a)).toBe(1); expect(await rowCount(a)).toBe(0); note("DELETE HR Admin active | rows deleted 1, remaining 0");
    const b = await mk("del-inactive"); await deactivate(U.hr);
    try { const n = await del(U.hr, b); note(`DELETE HR Admin inactive | rows deleted ${n}, remaining ${await rowCount(b)}`); expect(n).toBe(0); expect(await rowCount(b)).toBe(1); } finally { await activate(U.hr); }
    const c = await mk("del-wrong-company"); expect(await del(U.hrB, c)).toBe(0); expect(await rowCount(c)).toBe(1);
  });

  it("UPDATE: no letters-bucket policy allows an update for anyone (unchanged): active HR, active CEO and inactive HR all change 0 rows", async () => {
    const n = nm(CO.a, E.emp, "upd"); await db.seed(`insert into storage.objects (bucket_id, name) values ('letters', '${n}')`);
    for (const who of [U.hr, U.ceo]) expect(await db.asUserCommit(who, async (q) => (await q("update storage.objects set name = name || 'x' where bucket_id = 'letters' and name = $1", [n])).rowCount)).toBe(0);
    await deactivate(U.hr);
    try { expect(await db.asUserCommit(U.hr, async (q) => (await q("update storage.objects set name = name || 'x' where bucket_id = 'letters' and name = $1", [n])).rowCount)).toBe(0); } finally { await activate(U.hr); }
    expect(await rowCount(n)).toBe(1);
    note("UPDATE letters bucket | 0 rows for active HR, active CEO and inactive HR (no policy)");
  });

  it("an anonymous caller reads nothing", async () => {
    let outcome = "";
    try { outcome = `${await db.asUser(null, async (q) => (await q("select name from storage.objects where bucket_id = 'letters'")).rows.length)} rows`; } catch (e) { outcome = String((e as Error).message); }
    note(`SELECT anonymous | outcome "${outcome}"`);
    expect(outcome).toMatch(/^0 rows$|permission denied/);
  });

  it("the letter ROW stays as before: employee sees own row (pending shown), HR sees the company's; an inactive HR sees none", async () => {
    const rows = (u: string) => db.asUser(u, async (q) => (await q("select status from generated_letters where file_path = any($1) order by status::text desc", [[issued, pending, other]])).rows.map((r) => r.status));
    expect(await rows(U.emp)).toEqual(["pending_approval", "issued"]);
    expect(await rows(U.hr)).toEqual(["pending_approval", "issued"]);
    await deactivate(U.hr);
    try { expect(await rows(U.hr)).toEqual([]); note("ROW generated_letters HR inactive | 0 rows (already contained via employees)"); } finally { await activate(U.hr); }
  });

  it("an UNRELATED bucket is untouched by this change: HR reads an employee-documents object whether active or not (reported separately, not changed here)", async () => {
    const n = `${CO.a}/${E.emp}/contract.pdf`;
    const read = () => db.asUser(U.hr, async (q) => (await q("select name from storage.objects where bucket_id = 'employee-documents' and name = $1", [n])).rows.length);
    expect(await read()).toBe(1);
    await deactivate(U.hr);
    try { const r = await read(); note(`SELECT employee-documents HR Admin inactive | rows = ${r} (unrelated bucket, out of scope)`); expect(r).toBe(1); } finally { await activate(U.hr); }
  });
});
