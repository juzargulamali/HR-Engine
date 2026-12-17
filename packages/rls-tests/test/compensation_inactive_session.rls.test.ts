import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Stability fix 1 (20270120000100_compensation_active_session.sql): a deactivated HR Admin / Finance account with an EXISTING session could still read and change pay,
// because has_role() ignores account status. The fix adds pay_session_active() to compensation_select/insert/update and compensation_corrections_select, and a trigger
// (compensation_active_session_guard) that refuses INSERT/UPDATE by a signed-in inactive session, which also covers the SECURITY DEFINER writers (record_employment_change, correct_pay_record).
// The SAME scenarios run on a database built BEFORE the migration (the defect is asserted) and on a full database (the fix is asserted). Fictional data only.

const FIX = "20270120000100_compensation_active_session.sql";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const GUARD = "This account is not active, so it cannot change pay records.";
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TODAY = day(0);
const noon = (d: string) => `'${d} 12:00:00+00'::timestamptz`;
const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { hr: id(), hrD: id(), fin: id(), finD: id(), both: id(), emp: id(), empD: id(), other: id(), hrB: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function suite(mode: "before" | "after") {
  const fixed = mode === "after";
  describe(`compensation needs an active session (${fixed ? "AFTER the fix: full migration set" : "BEFORE the fix: defect"})`, () => {
    const db = new RlsTestDatabase();
    let n = 0;
    const E = { self: id(), selfD: id(), other: id(), b: id() };
    const P = { self: id(), selfD: id(), other: id(), b: id() };
    const setActive = (uid: string, active: boolean) => db.seed(`update profiles set is_active = ${active}, account_status = '${active ? "active" : "deactivated"}' where id = '${uid}'`);
    const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
    /** run as a signed-in session; proves the session itself works (auth.uid() set, profile status as expected) before the action under test */
    const run = async <T>(uid: string, active: boolean, fn: (q: (s: string) => Promise<{ rows: Row[]; rowCount: number | null }>) => Promise<T>, commit = true) => {
      const wrap = async (query: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        const who = (await query(`select auth.uid() as uid, (select is_active from profiles where id = auth.uid()) as is_active, (select account_status from profiles where id = auth.uid()) as status`)).rows[0];
        expect(who).toEqual({ uid, is_active: active, status: active ? "active" : "deactivated" });
        return fn((s) => query(s));
      };
      return commit ? db.asUserCommit(uid, wrap) : db.asUser(uid, wrap);
    };
    const attempt = async (uid: string, active: boolean, sql: string) => {
      try { const r = await run(uid, active, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows }; }
      catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
    };
    /** a fresh company A employee with one current pay row (5000), written by the no-JWT superuser */
    const fresh = async () => {
      const emp = id(), rec = id(); n += 1;
      await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ('${emp}', null, 'CS-F${n}', '${CO.a}', 'AE', 'Fictional', 'Fresh${n}', '2024-01-01', 'Technician');
        insert into compensation_details (id, employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${rec}', '${emp}', '2024-01-01', 5000, '{}', 'AED', '${U.hr}')`);
      return { emp, rec };
    };
    const salary = async (rec: string) => Number((await admin(`select base_salary::float8 as v from compensation_details where id = '${rec}'`))[0]!.v);
    const currentPay = async (emp: string) => (await admin(`select base_salary::float8 as v from compensation_details where employee_id = '${emp}' and is_current`)).map((r) => Number(r.v));
    const rowCountOf = async (emp: string) => Number((await admin(`select count(*)::int as n from compensation_details where employee_id = '${emp}'`))[0]!.n);
    const corrCount = async (emp: string) => Number((await admin(`select count(*)::int as n from compensation_corrections where employee_id = '${emp}'`))[0]!.n);
    const readRows = (uid: string, active: boolean, where: string) => run(uid, active, (q) => q(`select id, base_salary::float8 as v from compensation_details where ${where}`), false).then((r) => r.rows);
    const upd = (rec: string, v: number) => `update compensation_details set base_salary = ${v} where id = '${rec}'`;
    const ins = (emp: string, by: string, v = 9100) => `insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by) values ('${emp}', '2025-02-02', ${v}, '{}', 'AED', false, '${by}')`;
    const call = (uid: string, active: boolean, expr: string) => attempt(uid, active, `select ${expr} as v`);
    const changePay = (emp: string, basic: number) => `record_employment_change('${emp}', '${TODAY}', null, ${basic}, null, 'Update pay')`;
    const correct = (rec: string, basic: number, k: string) => `correct_pay_record('${rec}', null, ${basic}, null, 'Fixture correction', '${k}')`;
    const denied = (r: Awaited<ReturnType<typeof attempt>>) => { expect(r.ok).toBe(false); if (!r.ok) { expect(r.code).toBe("42501"); expect(r.message).toBe(GUARD); } };

    beforeAll(async () => {
      if (fixed) await db.setup();
      else {
        await db.setupBefore(FIX);
        await db.seed(GRANTS);
        await db.applyMigration(STAGE_C);
      }
      const users = Object.values(U);
      await db.seed(`
        insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
        insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
        insert into auth.users (id, email) values ${users.map((u, i) => `('${u}', 'cs${i}@example.invalid')`).join(",")};
        insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hrD}', 'hr_admin', '${CO.a}'), ('${U.fin}', 'finance', '${CO.a}'), ('${U.finD}', 'finance', '${CO.a}'),
          ('${U.both}', 'hr_admin', '${CO.a}'), ('${U.both}', 'finance', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}');
        insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
          ('${E.self}', '${U.emp}', 'CS-001', '${CO.a}', 'AE', 'Fictional', 'Self', '2024-01-01', 'Technician'),
          ('${E.selfD}', '${U.empD}', 'CS-002', '${CO.a}', 'AE', 'Fictional', 'SelfD', '2024-01-01', 'Technician'),
          ('${E.other}', '${U.other}', 'CS-003', '${CO.a}', 'AE', 'Fictional', 'Other', '2024-01-01', 'Technician'),
          ('${E.b}', null, 'CS-004', '${CO.b}', 'AE', 'Fictional', 'Birch', '2024-01-01', 'Technician');
        insert into compensation_details (id, employee_id, effective_from, base_salary, allowances, currency, created_by) values
          ('${P.self}', '${E.self}', '2024-01-01', 5000, '{}', 'AED', '${U.hr}'), ('${P.selfD}', '${E.selfD}', '2024-01-01', 5100, '{}', 'AED', '${U.hr}'),
          ('${P.other}', '${E.other}', '2024-01-01', 5200, '{}', 'AED', '${U.hr}'), ('${P.b}', '${E.b}', '2024-01-01', 3000, '{}', 'AED', '${U.hrB}');
      `);
    }, 180_000);
    afterAll(async () => { await db.teardown(); });
    beforeEach(async () => { for (const u of users()) await setActive(u, true); });
    function users() { return Object.values(U); }

    it("fixture sanity: the populated rows exist and every account starts active", async () => {
      expect((await admin(`select count(*)::int as n from compensation_details`))[0]!.n).toBe(4);
      expect((await admin(`select count(*)::int as n from profiles where id = any('{${users().join(",")}}'::uuid[]) and is_active and account_status = 'active'`))[0]!.n).toBe(users().length);
    });

    it("policy shape: exactly three policies on compensation_details; " + (fixed ? "each names pay_session_active" : "none names pay_session_active yet"), async () => {
      const rows = await admin(`select policyname, cmd, coalesce(qual, '') || ' ' || coalesce(with_check, '') as t from pg_policies where schemaname = 'public' and tablename = 'compensation_details' order by policyname`);
      expect(rows.map((r) => r.policyname)).toEqual(["compensation_insert", "compensation_select", "compensation_update"]);
      expect(rows.map((r) => (r.t as string).includes("pay_session_active"))).toEqual([fixed, fixed, fixed]);
      const c = await admin(`select coalesce(qual, '') as t from pg_policies where schemaname = 'public' and tablename = 'compensation_corrections' and policyname = 'compensation_corrections_select'`);
      expect(c).toHaveLength(1);
      expect((c[0]!.t as string).includes("pay_session_active")).toBe(fixed);
      const trg = await admin(`select count(*)::int as n from pg_trigger where tgname in ('compensation_details_active_session', 'compensation_corrections_active_session') and not tgisinternal`);
      expect(trg[0]!.n).toBe(fixed ? 2 : 0);
    });

    // ------------------------------------------------------------------------------------------------ SELECT
    it("positive controls: ACTIVE HR and ACTIVE Finance of company A read the populated row; the employee reads THEIR OWN row", async () => {
      for (const u of [U.hr, U.fin, U.both]) expect(await readRows(u, true, `id = '${P.self}'`)).toEqual([{ id: P.self, v: 5000 }]);
      expect(await readRows(U.emp, true, `true`)).toEqual([{ id: P.self, v: 5000 }]);
    });
    it(fixed ? "a DEACTIVATED HR, Finance, both-role user and employee read 0 rows (the row still exists)" : "DEFECT: a DEACTIVATED HR, Finance and both-role user still read the populated row; the deactivated employee still reads their own", async () => {
      for (const u of [U.hrD, U.finD, U.both, U.empD]) await setActive(u, false);
      expect(await salary(P.self)).toBe(5000);
      for (const u of [U.hrD, U.finD, U.both]) expect(await readRows(u, false, `id = '${P.self}'`)).toEqual(fixed ? [] : [{ id: P.self, v: 5000 }]);
      expect(await readRows(U.empD, false, `true`)).toEqual(fixed ? [] : [{ id: P.selfD, v: 5100 }]);
    });
    it("unrelated employee, and HR of company B, read 0 rows of company A (and HR B reads its own company's row)", async () => {
      expect(await readRows(U.other, true, `employee_id = '${E.self}'`)).toEqual([]);
      expect(await readRows(U.other, true, `true`)).toEqual([{ id: P.other, v: 5200 }]); // control: their own row only
      expect(await readRows(U.hrB, true, `employee_id = '${E.self}'`)).toEqual([]);
      expect(await readRows(U.hrB, true, `true`)).toEqual([{ id: P.b, v: 3000 }]);
    });

    // ------------------------------------------------------------------------------------------------ UPDATE
    it("positive controls: ACTIVE HR and ACTIVE Finance update a pay row (rowCount 1, stored value changed)", async () => {
      const a = await fresh(), b = await fresh();
      expect(await attempt(U.hr, true, upd(a.rec, 5500))).toMatchObject({ ok: true, rowCount: 1 });
      expect(await salary(a.rec)).toBe(5500);
      expect(await attempt(U.fin, true, upd(b.rec, 5600))).toMatchObject({ ok: true, rowCount: 1 });
      expect(await salary(b.rec)).toBe(5600);
    });
    it(fixed ? "a DEACTIVATED Finance, HR and both-role user: UPDATE changes 0 rows and the stored value is unchanged" : "DEFECT: a DEACTIVATED Finance, HR and both-role user UPDATE 1 row and the committed stored value changes", async () => {
      for (const [u, v] of [[U.finD, 7001], [U.hrD, 7002], [U.both, 7003]] as const) {
        const t = await fresh();
        await setActive(u, false);
        expect(await attempt(u, false, upd(t.rec, v))).toMatchObject({ ok: true, rowCount: fixed ? 0 : 1 });
        expect(await salary(t.rec)).toBe(fixed ? 5000 : v);
      }
    });
    it("HR of company B (active) and the unrelated employee UPDATE 0 rows of company A; the stored value is unchanged", async () => {
      const t = await fresh();
      expect(await attempt(U.hrB, true, upd(t.rec, 7100))).toMatchObject({ ok: true, rowCount: 0 });
      expect(await attempt(U.other, true, upd(t.rec, 7101))).toMatchObject({ ok: true, rowCount: 0 });
      expect(await attempt(U.emp, true, upd(P.self, 7102))).toMatchObject({ ok: true, rowCount: 0 });
      expect(await salary(t.rec)).toBe(5000);
      expect(await salary(P.self)).toBe(5000);
    });

    // ------------------------------------------------------------------------------------------------ INSERT
    it("positive controls: ACTIVE HR and ACTIVE Finance INSERT a pay row; HR of company B and an employee are refused 42501", async () => {
      const t = await fresh();
      expect(await attempt(U.hr, true, ins(t.emp, U.hr))).toMatchObject({ ok: true, rowCount: 1 });
      expect(await attempt(U.fin, true, ins(t.emp, U.fin))).toMatchObject({ ok: true, rowCount: 1 });
      expect(await rowCountOf(t.emp)).toBe(3);
      for (const u of [U.hrB, U.other]) {
        const r = await attempt(u, true, ins(t.emp, u));
        expect(r).toMatchObject({ ok: false, code: "42501" });
        if (!r.ok) expect(r.message).toMatch(/row-level security/);
      }
      expect(await rowCountOf(t.emp)).toBe(3);
    });
    it(fixed ? "a DEACTIVATED HR, Finance and both-role user: INSERT is refused 42501 (guard message) and no row is added" : "DEFECT: a DEACTIVATED HR, Finance and both-role user INSERT a pay row (rowCount 1, row stored)", async () => {
      const t = await fresh();
      let expected = 1;
      for (const u of [U.hrD, U.finD, U.both]) {
        await setActive(u, false);
        const r = await attempt(u, false, ins(t.emp, u));
        if (fixed) denied(r); else { expect(r).toMatchObject({ ok: true, rowCount: 1 }); expected += 1; }
        expect(await rowCountOf(t.emp)).toBe(expected);
      }
    });

    // ------------------------------------------------------------------------------------------------ definer writers
    it("positive controls: ACTIVE HR record_employment_change ('Update pay') and correct_pay_record change the stored pay", async () => {
      const a = await fresh(), b = await fresh();
      const r = await call(U.hr, true, changePay(a.emp, 6100));
      expect(r).toMatchObject({ ok: true, rows: [{ v: { status: "applied", pay_changed: true } }] });
      expect(await currentPay(a.emp)).toEqual([6100]);
      const c = await call(U.fin, true, correct(b.rec, 5900, `key-${id()}`));
      expect(c).toMatchObject({ ok: true, rows: [{ v: { status: "applied" } }] });
      expect(await salary(b.rec)).toBe(5900);
      expect(await corrCount(b.emp)).toBe(1);
    });
    it(fixed ? "a DEACTIVATED HR/Finance/both-role user: record_employment_change and correct_pay_record raise 42501 with the guard message; stored pay and corrections are unchanged" : "DEFECT: a DEACTIVATED HR/Finance user record_employment_change and correct_pay_record SUCCEED and the stored pay changes", async () => {
      for (const u of [U.hrD, U.finD, U.both]) {
        await setActive(u, false);
        const a = await fresh(), b = await fresh();
        const r1 = await call(u, false, changePay(a.emp, 6200));
        const r2 = await call(u, false, correct(b.rec, 5800, `key-${id()}`));
        if (fixed) {
          denied(r1); denied(r2);
          expect(await currentPay(a.emp)).toEqual([5000]);
          expect(await rowCountOf(a.emp)).toBe(1);
          expect(await salary(b.rec)).toBe(5000);
          expect(await corrCount(b.emp)).toBe(0);
        } else {
          expect(r1).toMatchObject({ ok: true, rows: [{ v: { status: "applied", pay_changed: true } }] });
          expect(r2).toMatchObject({ ok: true, rows: [{ v: { status: "applied" } }] });
          expect(await currentPay(a.emp)).toEqual([6200]);
          expect(await salary(b.rec)).toBe(5800);
          expect(await corrCount(b.emp)).toBe(1);
        }
        await setActive(u, true);
      }
    });
    it(fixed ? "correct_pay_record replay (same request key): ACTIVE actor gets 'already_applied'; a DEACTIVATED actor is refused 42501 before any read (no pay figures returned); a NEW key is refused too" : "DEFECT: a DEACTIVATED actor's correct_pay_record replay returns the stored correction with the old and new pay figures", async () => {
      const t = await fresh(), k = `key-${id()}`;
      expect(await call(U.hr, true, correct(t.rec, 5400, k))).toMatchObject({ ok: true, rows: [{ v: { status: "applied" } }] });
      expect(await call(U.hr, true, correct(t.rec, 5400, k))).toMatchObject({ ok: true, rows: [{ v: { status: "already_applied" } }] });
      await setActive(U.hr, false);
      const replay = await call(U.hr, false, correct(t.rec, 5400, k));
      if (fixed) denied(replay);
      else expect(JSON.stringify(replay)).toMatch(/already_applied[\s\S]*(5000|5400)/);   // the stored figures are returned to an inactive session
      expect(await salary(t.rec)).toBe(5400);
      expect(await corrCount(t.emp)).toBe(1);
      const fresh2 = await call(U.hr, false, correct(t.rec, 5401, `key-${id()}`));
      if (fixed) denied(fresh2); else expect(fresh2).toMatchObject({ ok: true, rows: [{ v: { status: "applied" } }] });
      expect(await salary(t.rec)).toBe(fixed ? 5400 : 5401);
    });

    // ------------------------------------------------------------------------------------------------ corrections history
    it(fixed ? "compensation_corrections history: readable by ACTIVE HR/Finance; 0 rows for a deactivated HR/Finance/both-role user (row still exists)" : "DEFECT: compensation_corrections history is still readable by a DEACTIVATED HR/Finance/both-role user", async () => {
      const t = await fresh();
      await call(U.hr, true, correct(t.rec, 5300, `key-${id()}`));
      expect(await corrCount(t.emp)).toBe(1);
      const read = (u: string, a: boolean) => run(u, a, (q) => q(`select id from compensation_corrections where employee_id = '${t.emp}'`), false).then((r) => r.rows.length);
      expect(await read(U.hr, true)).toBe(1);
      expect(await read(U.fin, true)).toBe(1);
      expect(await read(U.hrB, true)).toBe(0);
      expect(await read(U.other, true)).toBe(0);
      for (const u of [U.hrD, U.finD, U.both]) { await setActive(u, false); expect(await read(u, false)).toBe(fixed ? 0 : 1); }
    });

    // ------------------------------------------------------------------------------------------------ trusted no-JWT paths
    it("a no-JWT (superuser) write to compensation_details still works, and apply_due_employment_changes with no JWT still applies a due change", async () => {
      const t = await fresh();
      expect((await db.seed(upd(t.rec, 5050))).rowCount).toBe(1);
      expect(await salary(t.rec)).toBe(5050);
      expect((await db.seed(ins(t.emp, U.hr, 9200))).rowCount).toBe(1);
      const s = await fresh();
      const sched = await call(U.hr, true, `record_employment_change('${s.emp}', '${day(30)}', null, 6400, null, 'Planned raise')`);
      expect(sched).toMatchObject({ ok: true, rows: [{ v: { status: "scheduled", pay_changed: true } }] });
      expect(await currentPay(s.emp)).toEqual([5000]);
      const r = await admin(`select apply_due_employment_changes(${noon(day(31))}) as v`);
      expect(r[0]!.v).toMatchObject({ applied: 1, failed: 0, conflicts: 0 });
      expect(await currentPay(s.emp)).toEqual([6400]);
    });
  });
}

suite("before");
suite("after");
