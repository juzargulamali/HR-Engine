import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
    // HR Batch 1 round 2 (Q24), full migration set only: a pay change or correction is prepared by one authorised person and approved by a
    // second. `call` sends the request; when it now waits for a second person, another active authorised person of the company approves
    // it and the answer is given in the earlier words, so each case below still reads the state after the change is in force or scheduled.
    const TWO_PERSON = /takes effect only after one authorised person prepared it and a second approved it/;
    const call = async (uid: string, active: boolean, expr: string) => {
      const r = await attempt(uid, active, `select ${expr} as v`);
      const v = r.ok ? (r.rows[0]?.v as Row | undefined) : undefined;
      if (!fixed || !r.ok || !v || v.status !== "awaiting_approval") return r;
      const second = uid === U.both ? U.hr : U.both;
      const d = (await db.asUserCommit(second, async (q) => (await q(`select decide_pay_change('${v.approval_id}', 'approved', null) as v`)).rows[0] as { v: Row })).v;
      v.status = v.event_id ? (d.result === "approved_in_force" ? "applied" : "scheduled") : "applied";
      if (!v.event_id) v.correction_id = d.applied_correction_id;
      return r;
    };
    const changePay = (emp: string, basic: number) => `record_employment_change('${emp}', '${TODAY}', null, ${basic}, null, 'Update pay')`;
    const correct = (rec: string, basic: number, k: string) => `correct_pay_record('${rec}', null, ${basic}, null, 'Fixture correction', '${k}')`;
    const denied = (r: Awaited<ReturnType<typeof attempt>>) => { expect(r.ok).toBe(false); if (!r.ok) { expect(r.code).toBe("42501"); expect(r.message).toBe(GUARD); } };

    beforeAll(async () => {
      // Row 115's CEO/CTO authority is proved in hr_pay_authority.rls.test.ts; this suite is about inactive sessions.
      if (fixed) { await db.setup(); await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('pay_founder_authority', false, 'test: earlier rule') on conflict (key) do update set enabled = false`); }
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
    afterEach(async () => { await admin(`delete from employee_career_events`); });   // career events are per-test fixtures; the due job runs over the whole database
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
    it(fixed ? "positive controls: ACTIVE HR and ACTIVE Finance update a pay row's bank details directly (rowCount 1); a direct change of the SALARY by one person is refused (two-person rule)" : "positive controls: ACTIVE HR and ACTIVE Finance update a pay row (rowCount 1, stored value changed)", async () => {
      const a = await fresh(), b = await fresh();
      if (!fixed) {
        expect(await attempt(U.hr, true, upd(a.rec, 5500))).toMatchObject({ ok: true, rowCount: 1 });
        expect(await salary(a.rec)).toBe(5500);
        expect(await attempt(U.fin, true, upd(b.rec, 5600))).toMatchObject({ ok: true, rowCount: 1 });
        expect(await salary(b.rec)).toBe(5600);
        return;
      }
      // CHANGED (HR Batch 1 round 2, Q24). Before: an active HR Admin or Finance holder rewrote a salary directly, alone. Now that write is
      // refused for everyone signed in (a salary moves only through a prepared and separately approved change), and the positive control
      // of "an active session may write this table" is a field one person may still change: the bank details.
      const bank = (rec: string, v: string) => `update compensation_details set bank_name = '${v}' where id = '${rec}'`;
      expect(await attempt(U.hr, true, bank(a.rec, "Fictional Bank One"))).toMatchObject({ ok: true, rowCount: 1 });
      expect(await attempt(U.fin, true, bank(b.rec, "Fictional Bank Two"))).toMatchObject({ ok: true, rowCount: 1 });
      expect((await admin(`select bank_name from compensation_details where id in ('${a.rec}', '${b.rec}') order by bank_name`)).map((r) => r.bank_name)).toEqual(["Fictional Bank One", "Fictional Bank Two"]);
      for (const [u, rec, v] of [[U.hr, a.rec, 5500], [U.fin, b.rec, 5600]] as const) {
        const r = await attempt(u, true, upd(rec, v));
        expect(r).toMatchObject({ ok: false, code: "42501" });
        if (!r.ok) expect(r.message).toMatch(TWO_PERSON);
        expect(await salary(rec)).toBe(5000);
      }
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
    it(fixed ? "positive controls: ACTIVE HR and ACTIVE Finance INSERT the FIRST pay row of an employee who has none; a further pay row by one person is refused (two-person rule); HR of company B and an employee are refused 42501" : "positive controls: ACTIVE HR and ACTIVE Finance INSERT a pay row; HR of company B and an employee are refused 42501", async () => {
      const t = await fresh();
      if (!fixed) {
        expect(await attempt(U.hr, true, ins(t.emp, U.hr))).toMatchObject({ ok: true, rowCount: 1 });
        expect(await attempt(U.fin, true, ins(t.emp, U.fin))).toMatchObject({ ok: true, rowCount: 1 });
        expect(await rowCountOf(t.emp)).toBe(3);
        for (const u of [U.hrB, U.other]) {
          const r = await attempt(u, true, ins(t.emp, u));
          expect(r).toMatchObject({ ok: false, code: "42501" });
          if (!r.ok) expect(r.message).toMatch(/row-level security/);
        }
        expect(await rowCountOf(t.emp)).toBe(3);
        return;
      }
      // CHANGED (HR Batch 1 round 2, Q24). Before: an active HR Admin or Finance holder added a further pay row directly, alone. Now only
      // the FIRST pay row of an employee with none is written by one person (set-up at hiring); a further one is a pay change and is refused
      // on a direct write. The other company's HR Admin and an ordinary employee are refused by row security exactly as before.
      const bare = async () => { const emp = id(); n += 1; await admin(`insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values ('${emp}', null, 'CS-B${n}', '${CO.a}', 'AE', 'Fictional', 'Bare${n}', '2024-01-01', 'Technician')`); return emp; };
      const e1 = await bare(), e2 = await bare();
      expect(await attempt(U.hr, true, ins(e1, U.hr))).toMatchObject({ ok: true, rowCount: 1 });
      expect(await attempt(U.fin, true, ins(e2, U.fin))).toMatchObject({ ok: true, rowCount: 1 });
      for (const u of [U.hr, U.fin]) {
        const r = await attempt(u, true, ins(t.emp, u));
        expect(r).toMatchObject({ ok: false, code: "42501" });
        if (!r.ok) expect(r.message).toMatch(TWO_PERSON);
      }
      expect(await rowCountOf(t.emp)).toBe(1);
      const e3 = await bare();
      for (const u of [U.hrB, U.other]) {
        const r = await attempt(u, true, ins(e3, u));
        expect(r).toMatchObject({ ok: false, code: "42501" });
        if (!r.ok) expect(r.message).toMatch(/row-level security/);
      }
      expect(await rowCountOf(e3)).toBe(0);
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

    // ------------------------------------------------------------------------------------------------ scheduled (future-dated) changes + employee_career_events
    const FUTURE = day(30), DUE_AT = noon(day(31));
    const sched = (emp: string, basic: number | null, other: number | null = null) => `record_employment_change('${emp}', '${FUTURE}', null, ${basic ?? "null"}, ${other ?? "null"}, 'Planned change')`;
    const events = (emp: string) => admin(`select id, event_type, applied_at, dismissed_at, new_base_salary::float8 as sal, new_allowances as allow from employee_career_events where employee_id = '${emp}' order by created_at`);
    const dueJob = async () => (await admin(`select apply_due_employment_changes(${DUE_AT}) as v`))[0]!.v as Row;
    const currentOther = async (emp: string) => (await admin(`select allowances ->> 'other' as v from compensation_details where employee_id = '${emp}' and is_current`)).map((r) => r.v);
    const base = (emp: string) => `(select id from compensation_details where employee_id = '${emp}' and is_current limit 1)`;   // the pay version the event is based on (else the job holds it as a conflict)
    const pending = (emp: string, by: string, v = 9500) => admin(`insert into employee_career_events (employee_id, event_type, effective_date, previous_base_salary, new_base_salary, currency, created_by, applied_at, base_compensation_id)
      values ('${emp}', 'salary_change', '${FUTURE}', 5000, ${v}, 'AED', '${by}', null, ${base(emp)}) returning id`).then((r) => r[0]!.id as string);
    const directIns = (emp: string, by: string, v = 9600) => `insert into employee_career_events (employee_id, event_type, effective_date, previous_base_salary, new_base_salary, currency, created_by, applied_at, base_compensation_id) values ('${emp}', 'salary_change', '${FUTURE}', 5000, ${v}, 'AED', '${by}', null, ${base(emp)})`;
    const readEvents = (uid: string, active: boolean, where = "true") => run(uid, active, (q) => q(`select id, new_base_salary::float8 as sal from employee_career_events where ${where}`), false).then((r) => r.rows);

    it("policy shape: employee_career_events select and insert " + (fixed ? "name pay_session_active; trigger employee_career_events_active_session is enabled" : "do not name pay_session_active yet; no such trigger"), async () => {
      const rows = await admin(`select policyname, coalesce(qual, '') || ' ' || coalesce(with_check, '') as t from pg_policies where schemaname = 'public' and tablename = 'employee_career_events' and policyname in ('career_events_select', 'career_events_insert') order by policyname`);
      expect(rows.map((r) => r.policyname)).toEqual(["career_events_insert", "career_events_select"]);
      expect(rows.map((r) => (r.t as string).includes("pay_session_active"))).toEqual([fixed, fixed]);
      const trg = await admin(`select tgenabled from pg_trigger where tgname = 'employee_career_events_active_session' and not tgisinternal`);
      expect(trg.map((r) => r.tgenabled)).toEqual(fixed ? ["O"] : []);
    });

    it(fixed ? "a HR Admin DEACTIVATED after signing in cannot schedule a FUTURE salary change or a future 'Others' change: 42501 (guard message), no event row, and the due job leaves stored pay unchanged"
             : "DEFECT: a DEACTIVATED HR Admin schedules a FUTURE salary change and a future 'Others' change (event rows stored) and the normal due job then changes the stored pay", async () => {
      for (const u of [U.hrD, U.both]) {
        await setActive(u, false);
        const a = await fresh(), b = await fresh();
        const r1 = await call(u, false, sched(a.emp, 6600));
        const r2 = await call(u, false, sched(b.emp, null, 250));
        if (fixed) {
          denied(r1); denied(r2);
          expect(await events(a.emp)).toEqual([]); expect(await events(b.emp)).toEqual([]);
          expect(await dueJob()).toMatchObject({ applied: 0, failed: 0, conflicts: 0 });
          expect(await currentPay(a.emp)).toEqual([5000]); expect(await rowCountOf(a.emp)).toBe(1);
          expect(await currentPay(b.emp)).toEqual([5000]); expect(await rowCountOf(b.emp)).toBe(1); expect(await currentOther(b.emp)).toEqual([null]);
        } else {
          expect(r1).toMatchObject({ ok: true, rows: [{ v: { status: "scheduled", pay_changed: true } }] });
          expect(r2).toMatchObject({ ok: true, rows: [{ v: { status: "scheduled", pay_changed: true } }] });
          expect(await events(a.emp)).toMatchObject([{ applied_at: null, sal: 6600 }]);
          expect(await events(b.emp)).toMatchObject([{ applied_at: null, allow: { other: 250 } }]);
          expect(await currentPay(a.emp)).toEqual([5000]);   // nothing changes until the job runs
          expect(await dueJob()).toMatchObject({ applied: 2, failed: 0 });
          expect(await currentPay(a.emp)).toEqual([6600]);   // the defect: the deactivated session's pay change is now stored pay
          expect(await currentOther(b.emp)).toEqual(["250"]);
        }
        await admin(`delete from employee_career_events`);
        await setActive(u, true);
      }
    });

    it("positive controls: an ACTIVE HR schedules a future change (event stored, pay unchanged until the due job, applied exactly once, a repeat applies 0); an ACTIVE Finance is still refused scheduling", async () => {
      const t = await fresh();
      expect(await call(U.hr, true, sched(t.emp, 6700))).toMatchObject({ ok: true, rows: [{ v: { status: "scheduled", pay_changed: true } }] });
      expect(await events(t.emp)).toMatchObject([{ applied_at: null, sal: 6700 }]);
      expect(await currentPay(t.emp)).toEqual([5000]);
      expect(await dueJob()).toMatchObject({ applied: 1, failed: 0, conflicts: 0 });
      expect(await currentPay(t.emp)).toEqual([6700]);
      expect((await events(t.emp))[0]!.applied_at).not.toBeNull();
      expect(await dueJob()).toMatchObject({ applied: 0, failed: 0 });
      expect(await currentPay(t.emp)).toEqual([6700]); expect(await rowCountOf(t.emp)).toBe(2);
      const f = await fresh();
      const r = await call(U.fin, true, sched(f.emp, 6800));
      expect(r).toMatchObject({ ok: false, code: "42501" });
      if (!r.ok) expect(r.message).toBe("Only an HR Admin can schedule a pay change for a later date.");
      expect(await events(f.emp)).toEqual([]);
      expect(await currentPay(f.emp)).toEqual([5000]);
    });

    it("a VALID pending event created while HR was active is still applied by the trusted no-JWT due job after that HR is deactivated", async () => {
      const t = await fresh();
      expect(await call(U.hr, true, sched(t.emp, 6900))).toMatchObject({ ok: true, rows: [{ v: { status: "scheduled" } }] });
      await setActive(U.hr, false);
      expect((await admin(`select is_active from profiles where id = '${U.hr}'`))[0]!.is_active).toBe(false);
      expect(await dueJob()).toMatchObject({ applied: 1, failed: 0, conflicts: 0 });
      expect(await currentPay(t.emp)).toEqual([6900]);
      expect((await events(t.emp))[0]!.applied_at).not.toBeNull();
    });

    it(fixed ? "employee_career_events read: a DEACTIVATED HR, Finance, both-role user and employee read 0 rows (rows exist); ACTIVE HR, Finance and the employee read theirs; other-company HR reads none"
             : "DEFECT: a DEACTIVATED HR, Finance, both-role user and employee still read employee_career_events rows including the salary column", async () => {
      await pending(E.self, U.hr, 9500); await pending(E.selfD, U.hr, 9501);
      expect((await admin(`select count(*)::int as n from employee_career_events`))[0]!.n).toBe(2);
      expect(await readEvents(U.hr, true, `employee_id = '${E.self}'`)).toMatchObject([{ sal: 9500 }]);
      expect(await readEvents(U.fin, true, `employee_id = '${E.self}'`)).toMatchObject([{ sal: 9500 }]);
      expect(await readEvents(U.emp, true)).toMatchObject([{ sal: 9500 }]);
      expect(await readEvents(U.hrB, true, `employee_id = '${E.self}'`)).toEqual([]);
      for (const u of [U.hrD, U.finD, U.both]) { await setActive(u, false); const r = await readEvents(u, false, `employee_id = '${E.self}'`); if (fixed) expect(r).toEqual([]); else expect(r).toMatchObject([{ sal: 9500 }]); }
      await setActive(U.empD, false);
      const own = await readEvents(U.empD, false);
      if (fixed) expect(own).toEqual([]); else expect(own).toMatchObject([{ sal: 9501 }]);
    });

    it(fixed ? "direct INSERT into employee_career_events: a DEACTIVATED HR is refused 42501 (guard message) and nothing is stored (the due job changes no pay); ACTIVE HR still inserts; other-company HR and an employee are refused"
             : "DEFECT: a DEACTIVATED HR directly INSERTs a future-dated salary event (stored) and the due job applies it to stored pay", async () => {
      const t = await fresh();
      await setActive(U.hrD, false);
      const r = await attempt(U.hrD, false, directIns(t.emp, U.hrD));
      if (fixed) {
        denied(r);
        expect(await events(t.emp)).toEqual([]);
        expect(await dueJob()).toMatchObject({ applied: 0 });
        expect(await currentPay(t.emp)).toEqual([5000]);
      } else {
        expect(r).toMatchObject({ ok: true, rowCount: 1 });
        expect(await events(t.emp)).toMatchObject([{ applied_at: null, sal: 9600 }]);
        expect(await dueJob()).toMatchObject({ applied: 1 });
        expect(await currentPay(t.emp)).toEqual([9600]);
      }
      await admin(`delete from employee_career_events`);
      const a = await fresh();
      expect(await attempt(U.hr, true, directIns(a.emp, U.hr, 9700))).toMatchObject({ ok: true, rowCount: 1 });
      expect(await events(a.emp)).toMatchObject([{ applied_at: null, sal: 9700 }]);
      for (const u of [U.hrB, U.other]) {
        const x = await attempt(u, true, directIns(a.emp, u, 9800));
        expect(x).toMatchObject({ ok: false, code: "42501" });
        if (!x.ok) expect(x.message).toMatch(/row-level security/);
      }
      expect(await events(a.emp)).toHaveLength(1);
    });

    it(fixed ? "a DEACTIVATED HR calling dismiss_employment_change on a pending event is refused 42501 (guard message) and the event stays pending; an ACTIVE HR can cancel"
             : "DEFECT: a DEACTIVATED HR cancels (dismisses) a pending scheduled change", async () => {
      const t = await fresh();
      const ev = await pending(t.emp, U.hr);
      await setActive(U.hrD, false);
      const r = await call(U.hrD, false, `dismiss_employment_change('${ev}')`);
      const row = (await events(t.emp))[0]!;
      if (fixed) { denied(r); expect(row.dismissed_at).toBeNull(); }
      else { expect(r).toMatchObject({ ok: true, rows: [{ v: { status: "cancelled" } }] }); expect(row.dismissed_at).not.toBeNull(); }
      if (fixed) {
        expect(await call(U.hr, true, `dismiss_employment_change('${ev}')`)).toMatchObject({ ok: true, rows: [{ v: { status: "cancelled" } }] });
        expect((await events(t.emp))[0]!.dismissed_at).not.toBeNull();
      }
    });

    it("anonymous: SELECT on compensation_details and employee_career_events returns 0 rows with NO error (not 'permission denied')", async () => {
      await pending(E.self, U.hr);
      expect((await admin(`select count(*)::int as n from employee_career_events`))[0]!.n).toBe(1);
      // The harness grants only `authenticated`; give anon the table privileges a real Supabase project's default privileges give it (policies still decide), then take them back.
      await admin(`grant select on all tables in schema public to anon`);
      const anon = (sql: string) => db.asUser(null, async (q) => (await q(`select auth.uid() as uid`)).rows[0]!.uid === null ? (await q(sql)).rows : Promise.reject(new Error("anon has a uid")));
      try {
        expect(await anon(`select id from compensation_details`)).toEqual([]);
        expect(await anon(`select id from employee_career_events`)).toEqual([]);
      } finally {
        await admin(`revoke select on all tables in schema public from anon`);
      }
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
