import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// OWNER DECISION (17 Dec): HR-only corrections to a stored date of birth (migrations 20270119000250_employee_dob_hr_only.sql and 20270119000260_hr_active_audit_and_edit.sql).
// Employees can SEE their own date and keep editing their own private e-mail and phone. Only an ACTIVE HR Admin whose grant matches has_role('hr_admin', employee.company_id) (a company-wide or
// company-scoped grant; a COUNTRY-scoped grant does not match that test and is not widened) may change or remove a date. A self match, a title, a manager relationship, Finance, CEO, CTO,
// System Administrator or a client flag grants no write right.
//
// Every attempt runs through asUserCommit (it commits only when nothing threw) and the stored values are read back by the superuser from COMMITTED state, then restored in a finally.
// A denial is pinned to its exact outcome: either PostgreSQL's 42501 with the exact message (the trigger), or rowCount 0 (row level security filters the row: the whole statement matched nothing).
// Every denial row is paired with a positive control for the SAME actor (a working session; the same actor's permitted operation, or a read of the same row). No value is ever logged.

const CO_A = "00000000-0000-0000-0000-0000000e0a01";
const CO_B = "00000000-0000-0000-0000-0000000e0b01";
const U = (n: number) => `00000000-0000-0000-0000-0000000e1${String(n).padStart(3, "0")}`;
const E = (n: number) => `00000000-0000-0000-0000-0000000e2${String(n).padStart(3, "0")}`;

const SELF = U(1), HR_A = U(2), HR_B = U(3), HR_A_SA = U(4), HR_A_AE = U(5), HR_REVOKED = U(6), HR_INACTIVE = U(7), SYS_HR = U(8), SELF_HR = U(9), MGR = U(10), CEO = U(11), CTO = U(12), FIN = U(13), SYSADMIN = U(14), PEER = U(15);
const E_TARGET = E(1), E_MGR = E(10), E_SELF_HR = E(9), E_B = E(20), E_PEER = E(15);
const ORIGINAL = { personal_email: "dob.target@example.invalid", phone: "+000 000 0001", date_of_birth: "1990-05-17", job_title: null as string | null };
const V1 = "2001-01-01";

type Stored = { personal_email: string | null; phone: string | null; date_of_birth: string | null; job_title: string | null };
type Attempt = { ok: true; rowCount: number; rows: unknown[] } | { ok: false; code?: string; message: string };
const SELF_MSG = "Only active HR can change a date of birth.";
const REMOVAL_MSG = "A stored date of birth is removed only through the explicit removal action.";

type Actor = { id: string; who: string; target: string; allowed: boolean; denial?: "refused" | "rows0"; sessionActive: boolean; readsRow: boolean };
const ACTORS: Actor[] = [
  { id: SELF, who: "the employee themself", target: E_TARGET, allowed: false, denial: "refused", sessionActive: true, readsRow: true },
  { id: HR_A, who: "authorised HR (company-wide hr_admin)", target: E_TARGET, allowed: true, sessionActive: true, readsRow: true },
  { id: SYS_HR, who: "a sysadmin who also holds hr_admin of the company", target: E_TARGET, allowed: true, sessionActive: true, readsRow: true },
  { id: SELF_HR, who: "an employee who is also HR of their own company, editing their own record", target: E_SELF_HR, allowed: true, sessionActive: true, readsRow: true },
  { id: HR_B, who: "hr_admin of ANOTHER company", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: false },
  { id: HR_A_SA, who: "hr_admin of the company scoped to country SA (the employee is AE)", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: false },
  { id: HR_A_AE, who: "hr_admin of the company scoped to country AE (the employee's own country: still not the company-wide test)", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: false },
  { id: HR_REVOKED, who: "an HR Admin whose grant was revoked", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: false },
  { id: HR_INACTIVE, who: "an HR Admin on a deactivated account", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: false, readsRow: false },
  { id: MGR, who: "the line manager", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: true },
  { id: CEO, who: "the CEO", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: true },
  { id: CTO, who: "the CTO", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: true },
  { id: FIN, who: "Finance", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: true },
  { id: SYSADMIN, who: "a System Administrator without HR", target: E_TARGET, allowed: false, denial: "rows0", sessionActive: true, readsRow: true },
];

describe("a stored date of birth is changed or removed only by active HR (owner decision of 17 December)", () => {
  const db = new RlsTestDatabase();
  beforeAll(async () => {
    await db.setup();
    const users = [SELF, HR_A, HR_B, HR_A_SA, HR_A_AE, HR_REVOKED, HR_INACTIVE, SYS_HR, SELF_HR, MGR, CEO, CTO, FIN, SYSADMIN, PEER];
    await db.seed(`
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO_A}', 'Dob A', 'AE', 'AED'), ('${CO_B}', 'Dob B', 'AE', 'AED');
      insert into auth.users (id, email) values ${users.map((u, i) => `('${u}', 'dobhr${i}@example.invalid')`).join(",")};
      update profiles set is_active = false, account_status = 'deactivated' where id = '${HR_INACTIVE}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id, personal_email, phone, date_of_birth) values
        ('${E_MGR}', '${MGR}', 'DH-10', '${CO_A}', 'AE', 'Manager', 'Fict', '2024-01-01', null, null, null, null),
        ('${E_TARGET}', '${SELF}', 'DH-01', '${CO_A}', 'AE', 'Target', 'Fict', '2024-01-01', '${E_MGR}', '${ORIGINAL.personal_email}', '${ORIGINAL.phone}', '${ORIGINAL.date_of_birth}'),
        ('${E_SELF_HR}', '${SELF_HR}', 'DH-09', '${CO_A}', 'AE', 'Selfhr', 'Fict', '2024-01-01', null, '${ORIGINAL.personal_email}', '${ORIGINAL.phone}', '${ORIGINAL.date_of_birth}'),
        ('${E_PEER}', '${PEER}', 'DH-15', '${CO_A}', 'AE', 'Peer', 'Fict', '2024-01-01', null, null, null, null),
        ('${E_B}', null, 'DH-20', '${CO_B}', 'AE', 'Other', 'Fict', '2024-01-01', null, null, '${ORIGINAL.phone}', null);
      insert into user_roles (user_id, role, company_id, country_code, revoked_at) values
        ('${HR_A}', 'hr_admin', '${CO_A}', null, null), ('${HR_B}', 'hr_admin', '${CO_B}', null, null),
        ('${HR_A_SA}', 'hr_admin', '${CO_A}', 'SA', null), ('${HR_A_AE}', 'hr_admin', '${CO_A}', 'AE', null),
        ('${HR_REVOKED}', 'hr_admin', '${CO_A}', null, now()), ('${HR_INACTIVE}', 'hr_admin', '${CO_A}', null, null),
        ('${SYS_HR}', 'sys_admin', null, null, null), ('${SYS_HR}', 'hr_admin', '${CO_A}', null, null),
        ('${SELF_HR}', 'hr_admin', '${CO_A}', null, null),
        ('${CEO}', 'ceo', '${CO_A}', null, null), ('${CTO}', 'cto', '${CO_A}', null, null), ('${FIN}', 'finance', '${CO_A}', null, null), ('${SYSADMIN}', 'sys_admin', null, null, null);
    `);
  }, 90_000);
  afterAll(async () => { await db.teardown(); });

  // ----- helpers ----------------------------------------------------------------------------------------------------------------------------------------------------------------
  const stored = (target: string) => db.seed(`select personal_email, phone, date_of_birth::text as date_of_birth, job_title from employees where id = '${target}'`).then((r) => r.rows[0] as Stored);
  const restore = (target: string) => db.seed(`update employees set personal_email = '${ORIGINAL.personal_email}', phone = '${ORIGINAL.phone}', date_of_birth = '${ORIGINAL.date_of_birth}', job_title = null where id = '${target}'`);
  const sql = (target: string) => ({
    change: `update employees set date_of_birth = '${V1}' where id = '${target}'`,
    remove: `update employees set date_of_birth = null where id = '${target}'`,
    combined: `update employees set personal_email = 'combined.edit@example.invalid', phone = '+000 000 7777', date_of_birth = '${V1}' where id = '${target}'`,
    staleForm: `update employees set job_title = 'X', date_of_birth = null where id = '${target}'`,
    phoneOnly: `update employees set phone = '+000 000 5555' where id = '${target}'`,
    emailOnly: `update employees set personal_email = 'own.edit@example.invalid' where id = '${target}'`,
  });
  const run = async (user: string, statement: string, params: unknown[] = []): Promise<Attempt> => {
    try {
      const r = await db.asUserCommit(user, (q) => q(statement, params));
      return { ok: true, rowCount: r.rowCount ?? 0, rows: r.rows };
    } catch (e) { return { ok: false, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };
  const fn = async (user: string, target: string, expected: string | null, next: string | null): Promise<string> => {
    const a = await run(user, "select employee_set_date_of_birth($1, $2, $3) as r", [target, expected, next]);
    if (!a.ok) throw new Error(`function call failed: ${a.code} ${a.message}`);
    return (a.rows[0] as { r: string }).r;
  };

  /** One denied attempt: pinned outcome, committed read-back unchanged (so no partial contact change either). Unexpected success throws. */
  const expectDenied = async (actor: Actor, statement: string, kind: "refused" | "rows0", message = SELF_MSG) => {
    const before = await stored(actor.target);
    let out: Attempt; let after: Stored;
    try { out = await run(actor.id, statement); after = await stored(actor.target); } finally { await restore(actor.target); }
    if (out.ok && out.rowCount > 0) throw new Error(`UNEXPECTED SUCCESS: ${actor.who} changed the record (rowCount ${out.rowCount})`);
    expect(after, "committed values after the attempt").toEqual(before);
    if (kind === "rows0") expect(out, "row-level security filters the row: rowCount 0, no error").toEqual({ ok: true, rowCount: 0, rows: [] });
    else {
      expect(out.ok, "must be refused with an error").toBe(false);
      if (!out.ok) { expect(out.code, `SQLSTATE (message: ${out.message})`).toBe("42501"); expect(out.message).toBe(message); }
    }
  };

  /** Positive control for the SAME actor: the session works, and where the actor may see the row it reads it. */
  const control = async (actor: Actor) => {
    const who = await db.asUser(actor.id, (q) => q("select auth.uid()::text as uid, public.session_account_active() as active"));
    expect(who.rows[0]).toEqual({ uid: actor.id, active: actor.sessionActive });
    const row = await db.asUser(actor.id, (q) => q(`select first_name from employees where id = '${actor.target}'`));
    expect(row.rows.length, "row visibility of this actor").toBe(actor.readsRow ? 1 : 0);
    if (actor.readsRow) expect((row.rows[0] as { first_name: string }).first_name).toMatch(/^(Target|Selfhr)$/);
  };

  // ----- the effective-rule facts -----------------------------------------------------------------------------------------------------------------------------------------
  it("the trigger exists and is enabled; the function is SECURITY DEFINER with a pinned search path, executable by authenticated and not by anon", async () => {
    const t = await db.seed(`select tgenabled, tgtype from pg_trigger where tgname = 'employees_dob_hr_only_guard' and tgrelid = 'public.employees'::regclass and not tgisinternal`);
    expect(t.rows.length).toBe(1);
    expect(t.rows[0].tgenabled).toBe("O");
    expect(Number(t.rows[0].tgtype) & 1, "row trigger").toBe(1);
    expect(Number(t.rows[0].tgtype) & 2, "BEFORE").toBe(2);
    const f = await db.seed(`select prosecdef, proconfig::text as cfg, has_function_privilege('anon', oid, 'execute') as anon_x, has_function_privilege('authenticated', oid, 'execute') as auth_x
      from pg_proc where pronamespace = 'public'::regnamespace and proname = 'employee_set_date_of_birth'`);
    expect(f.rows.length).toBe(1);
    expect(f.rows[0]).toMatchObject({ prosecdef: true, anon_x: false, auth_x: true });
    expect(f.rows[0].cfg).toContain("search_path=public, pg_temp");
    const g = await db.asUser(null, (q) => q(`select employee_set_date_of_birth('${E_TARGET}', null, null)`)).then(() => "answered", (e: { code?: string }) => e.code);
    expect(g, "anon cannot execute the function").toBe("42501");
  });

  // ----- the denial matrix: every non-authorised actor x every operation --------------------------------------------------------------------------------------------------------
  for (const actor of ACTORS.filter((a) => !a.allowed)) {
    describe(`${actor.who}`, () => {
      const s = sql(actor.target);
      const kind = actor.denial!;
      const label = kind === "refused" ? `refused 42501 '${SELF_MSG}'` : "rowCount 0 (row level security)";
      it("positive control: a working session for the same actor", async () => { await control(actor); });
      it(`(a) direct UPDATE changing date_of_birth: ${label}; committed value unchanged`, async () => { await expectDenied(actor, s.change, kind); });
      it(`(b) direct UPDATE removing date_of_birth: ${label}; committed value unchanged`, async () => { await expectDenied(actor, s.remove, kind); });
      it(`(c) COMBINED edit (e-mail + phone + date): the WHOLE statement fails (${label}); the committed read-back shows NO partial contact change`, async () => { await expectDenied(actor, s.combined, kind); });
      it(`(c2) the older web build's save (job_title + date_of_birth = null) changes nothing: ${label}`, async () => { await expectDenied(actor, s.staleForm, kind); });
      it("(d) employee_set_date_of_birth: 'denied' for a change and for a removal, nothing changes", async () => {
        const before = await stored(actor.target);
        let r1: string, r2: string, r3: string, after: Stored;
        try {
          r1 = await fn(actor.id, actor.target, ORIGINAL.date_of_birth, V1);
          r2 = await fn(actor.id, actor.target, ORIGINAL.date_of_birth, null);
          r3 = await fn(actor.id, actor.target, V1, V1); // even the "already that value" answer must not leak: denied, not unchanged
          after = await stored(actor.target);
        } finally { await restore(actor.target); }
        expect([r1, r2, r3]).toEqual(["denied", "denied", "denied"]);
        expect(after).toEqual(before);
      });
    });
  }

  it("positive control for the row-level denials: hr_admin of the OTHER company edits its own company's employee (the same session works)", async () => {
    expect(await run(HR_B, `update employees set phone = '+000 000 6666' where id = '${E_B}'`)).toMatchObject({ ok: true, rowCount: 1 });
    await db.seed(`update employees set phone = '${ORIGINAL.phone}' where id = '${E_B}'`);
  });

  it("the employee themself: their own phone and e-mail edits on the SAME row work (committed read-back), and they still read their own date through the checked reader", async () => {
    try {
      expect(await run(SELF, sql(E_TARGET).phoneOnly)).toMatchObject({ ok: true, rowCount: 1 });
      expect((await stored(E_TARGET)).phone).toBe("+000 000 5555");
      expect(await run(SELF, sql(E_TARGET).emailOnly)).toMatchObject({ ok: true, rowCount: 1 });
      expect(await stored(E_TARGET)).toEqual({ ...ORIGINAL, personal_email: "own.edit@example.invalid", phone: "+000 000 5555" });
      const seen = await db.asUser(SELF, (q) => q(`select date_of_birth::text as d from employee_private_fields('${E_TARGET}')`));
      expect(seen.rows).toEqual([{ d: ORIGINAL.date_of_birth }]);
    } finally { await restore(E_TARGET); }
  });

  // ----- authorised HR: company-wide HR, the combined sysadmin+HR, and an employee who is also HR of their own company ---------------------------------------------------------------
  for (const actor of ACTORS.filter((a) => a.allowed)) {
    describe(`${actor.who}`, () => {
      const s = sql(actor.target);
      const T = actor.target;
      it("direct change of date_of_birth succeeds (rowCount 1, committed)", async () => {
        try {
          expect(await run(actor.id, s.change)).toMatchObject({ ok: true, rowCount: 1 });
          expect(await stored(T)).toEqual({ ...ORIGINAL, date_of_birth: V1 });
        } finally { await restore(T); }
      });
      it(`direct removal is REFUSED 42501 '${REMOVAL_MSG}'; the value is unchanged`, async () => {
        await expectDenied(actor, s.remove, "refused", REMOVAL_MSG);
      });
      it("the older web build's save (job_title = 'X', date_of_birth = null) is refused WHOLE: the job title AND the date are unchanged", async () => {
        await expectDenied(actor, s.staleForm, "refused", REMOVAL_MSG);
      });
      it("a combined edit (e-mail + phone + date) succeeds as one statement", async () => {
        try {
          expect(await run(actor.id, s.combined)).toMatchObject({ ok: true, rowCount: 1 });
          expect(await stored(T)).toEqual({ personal_email: "combined.edit@example.invalid", phone: "+000 000 7777", date_of_birth: V1, job_title: null });
        } finally { await restore(T); }
      });
      it("employee_set_date_of_birth: change 'updated', repeat 'unchanged', outdated expected 'conflict' (newer value kept), removal 'updated', then a date can be set again", async () => {
        try {
          expect(await fn(actor.id, T, ORIGINAL.date_of_birth, V1)).toBe("updated");
          expect((await stored(T)).date_of_birth).toBe(V1);
          expect(await fn(actor.id, T, ORIGINAL.date_of_birth, V1)).toBe("unchanged");
          expect(await fn(actor.id, T, ORIGINAL.date_of_birth, "2002-02-02")).toBe("conflict");
          expect((await stored(T)).date_of_birth).toBe(V1);
          expect(await fn(actor.id, T, V1, null)).toBe("updated");
          expect((await stored(T)).date_of_birth).toBeNull();
          expect(await fn(actor.id, T, null, null)).toBe("unchanged");
          expect(await fn(actor.id, T, null, "2003-03-03")).toBe("updated");
          expect((await stored(T)).date_of_birth).toBe("2003-03-03");
          expect(await stored(T)).toMatchObject({ personal_email: ORIGINAL.personal_email, phone: ORIGINAL.phone });
        } finally { await restore(T); }
      });
      it("the removal flag does not leak: after a function removal a direct removal of a re-set date is refused again", async () => {
        try {
          expect(await fn(actor.id, T, ORIGINAL.date_of_birth, null)).toBe("updated");
          expect(await run(actor.id, `update employees set date_of_birth = '${V1}' where id = '${T}'`)).toMatchObject({ ok: true, rowCount: 1 });
          const again = await run(actor.id, s.remove);
          expect(again).toMatchObject({ ok: false, code: "42501", message: REMOVAL_MSG });
          expect((await stored(T)).date_of_birth).toBe(V1);
        } finally { await restore(T); }
      });
      it("control: an UPDATE that does not touch date_of_birth (job title only) is never affected by the guard", async () => {
        try {
          if (/their own record/.test(actor.who)) {
            // HR Batch 1 (20270126000700): nobody changes their OWN job title, HR included. The date-of-birth guard still plays no part: the refusal is the own-record rule's.
            const before = (await stored(T)).job_title;
            const own = await run(actor.id, `update employees set job_title = 'Analyst' where id = '${T}'`);
            expect(own).toMatchObject({ ok: false, code: "42501" });
            expect((own as { message?: string }).message).toMatch(/your own job title/);
            expect((await stored(T)).job_title).toBe(before);
            return;
          }
          expect(await run(actor.id, `update employees set job_title = 'Analyst' where id = '${T}'`)).toMatchObject({ ok: true, rowCount: 1 });
          expect((await stored(T)).job_title).toBe("Analyst");
        } finally { await restore(T); }
      });
    });
  }

  it("two stale forms: form 1 and form 2 are both built from V0; HR saves V1 with expected V0 ('updated'); the older form's explicit edit with expected V0 gives 'conflict' and V1 is kept", async () => {
    const V0 = ORIGINAL.date_of_birth;
    try {
      const form1Expected = (await stored(E_TARGET)).date_of_birth, form2Expected = (await stored(E_TARGET)).date_of_birth;
      expect([form1Expected, form2Expected]).toEqual([V0, V0]);
      expect(await fn(HR_A, E_TARGET, form1Expected, V1)).toBe("updated");
      expect(await fn(HR_A, E_TARGET, form2Expected, "2002-02-02")).toBe("conflict");
      expect((await stored(E_TARGET)).date_of_birth).toBe(V1);
      // an explicit removal from the older form is a conflict too, and V1 is kept
      expect(await fn(HR_A, E_TARGET, form2Expected, null)).toBe("conflict");
      expect((await stored(E_TARGET)).date_of_birth).toBe(V1);
      // (an older form posting its PREFILLED, unchanged V0 is not applied at all by the application: see apps/web/src/lib/actions/employees.dob.test.ts)
    } finally { await restore(E_TARGET); }
  });

  it("the function answers 'denied' (not 'conflict' or an error) for an employee that does not exist, and for an anonymous-looking empty id", async () => {
    expect(await fn(HR_A, "00000000-0000-0000-0000-00000000dead", null, V1)).toBe("denied");
    // HR of company A against an employee of company B: denied, nothing changes
    expect(await fn(HR_A, E_B, null, V1)).toBe("denied");
    expect((await db.seed(`select date_of_birth from employees where id = '${E_B}'`)).rows[0].date_of_birth).toBeNull();
  });

  // ----- preserved flows --------------------------------------------------------------------------------------------------------------------------------------------------------
  it("HR may still edit another employee's personal_email and phone (current behaviour, unchanged)", async () => {
    try {
      expect(await run(HR_A, `update employees set personal_email = 'hr.edit@example.invalid', phone = '+000 000 4444' where id = '${E_TARGET}'`)).toMatchObject({ ok: true, rowCount: 1 });
      expect(await stored(E_TARGET)).toEqual({ ...ORIGINAL, personal_email: "hr.edit@example.invalid", phone: "+000 000 4444" });
    } finally { await restore(E_TARGET); }
  });

  describe("employee insert", () => {
    const insert = (num: string, dob: string | null) => `insert into employees (employee_number, company_id, country_code, first_name, last_name, hire_date, date_of_birth) values ('${num}', '${CO_A}', 'AE', 'New', 'Hire', '2025-01-01', ${dob ? `'${dob}'` : "null"})`;
    const cleanup = () => db.seed(`delete from employees where first_name = 'New' and last_name = 'Hire'`);
    it("control: HR inserts an employee carrying a date of birth (onboarding keeps working); the date is stored", async () => {
      try {
        expect(await run(HR_A, insert("DH-N1", "1995-04-05"))).toMatchObject({ ok: true, rowCount: 1 });
        expect((await db.seed(`select date_of_birth::text as d from employees where first_name = 'New' and last_name = 'Hire'`)).rows).toEqual([{ d: "1995-04-05" }]);
      } finally { await cleanup(); }
    });
    for (const [user, who] of [[SELF, "the employee themself"], [MGR, "the line manager"], [HR_A_SA, "country-scoped HR"], [HR_B, "HR of another company"], [HR_INACTIVE, "deactivated HR"], [FIN, "Finance"], [SYSADMIN, "a System Administrator"]] as [string, string][]) {
      it(`a non-HR insert carrying a date of birth fails (${who}); no row is created`, async () => {
        try {
          const out = await run(user, insert("DH-N2", "1995-04-05"));
          expect(out.ok, "must be refused").toBe(false);
          if (!out.ok) {
            expect(out.code).toBe("42501");
            expect(out.message).toBe("Only active HR can set a date of birth.");
          }
          expect((await db.seed(`select count(*)::int as n from employees where first_name = 'New' and last_name = 'Hire'`)).rows[0].n).toBe(0);
        } finally { await cleanup(); }
      });
    }
  });

  it("the helper detects an unexpected success: expectDenied for an authorised actor throws and still restores the row", async () => {
    const hr = ACTORS.find((a) => a.id === HR_A)!;
    await expect(expectDenied(hr, sql(hr.target).change, "rows0")).rejects.toThrow(/UNEXPECTED SUCCESS/);
    expect(await stored(E_TARGET)).toEqual(ORIGINAL);
    // a wrongly pinned expectation fails too: self is refused with an error, not filtered
    await expect(expectDenied(ACTORS[0]!, sql(E_TARGET).change, "rows0")).rejects.toThrow();
  });
});
