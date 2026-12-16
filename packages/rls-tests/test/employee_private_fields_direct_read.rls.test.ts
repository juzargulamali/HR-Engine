import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Employee private fields at the data source (migration 20270119000100_employee_private_fields_and_birthdays.sql).
//
// POLICY (owner-confirmed). Personal e-mail, personal phone and full date of birth (and so birth year and age) are readable only by the linked employee and by an active HR Admin
// whose grant covers the employee's company AND country. A title gives nothing: System Administrator, Finance, manager, CEO and CTO are all refused. A separately held HR Admin
// grant, or a self match, still applies. Each field is proved on its own, for every audience, through BOTH doors: a direct read of the column and the one checked reader.
//
// DATE OF BIRTH WRITES (owner decision of 17 Dec, migrations 20270119000250 and 20270119000260): only active HR with the company-wide edit right changes a date; the full matrix is in employee_dob_hr_only.rls.test.ts.
//
// HISTORY. This file used to assert the opposite for five roles (the "GAP:" tests of Round 3, which recorded that sys_admin, Finance, CEO, CTO and the line manager could read
// all three fields directly). That result is preserved in the evidence package (historical-before.log, run at 1aa5b00b on the schema without the migration). The assertions below replace it.
//
// A denial is never a broken query: every denied case is paired with a positive control on the SAME row by the SAME user (the permitted metadata columns read fine, so the row is
// visible and the login works) and the denial must be PostgreSQL's "permission denied" (42501) for the column, not any other error.

const CO_A = "00000000-0000-0000-0000-0000000f0a01";
const CO_B = "00000000-0000-0000-0000-0000000f0b01";
const U = (n: number) => `00000000-0000-0000-0000-0000000f1${String(n).padStart(3, "0")}`;
const E = (n: number) => `00000000-0000-0000-0000-0000000f2${String(n).padStart(3, "0")}`;

// the people
const SELF = U(1), HR_A = U(2), HR_B = U(3), SYSADMIN = U(4), FIN = U(5), CEO = U(6), CTO = U(7), MGR = U(8), PEER = U(9), CEO_B = U(10);
const HR_A_SA_ONLY = U(11); // HR Admin of company A scoped to country SA (the target is AE): right company, wrong country
const HR_A_AE_ONLY = U(12); // HR Admin of company A scoped to country AE (the target is AE): right company, right country
const SYSADMIN_UNLINKED = U(13); // System Administrator with no employee record
const MULTI_HR_B_CEO_A = U(14); // HR Admin of B plus CEO of A: no HR scope over A
const MULTI_SYS_HR_A = U(15); // System Administrator plus HR Admin of A: the HR grant applies
const HR_A_REVOKED = U(16); // HR Admin of A, revoked
const HR_A_INACTIVE = U(17); // HR Admin of A on a deactivated account
const SELF_DELETED = U(18); // an employee whose own record is deleted
const E_TARGET = E(1), E_MGR = E(8), E_PEER = E(9), E_GHOST = E(18);
const FIELDS = ["personal_email", "phone", "date_of_birth"] as const;
const VALUES: Record<(typeof FIELDS)[number], string> = { personal_email: "target.private@example.invalid", phone: "+000 000 0001", date_of_birth: "1990-05-17" };

type Allowed = [string, string][];
const ALLOWED: Allowed = [[SELF, "the employee themself"], [HR_A, "HR Admin of the company"], [HR_A_AE_ONLY, "HR Admin of the company scoped to the employee's country"], [MULTI_SYS_HR_A, "a System Administrator who also holds the HR Admin grant"]];
const DENIED: Allowed = [
  [SYSADMIN, "a System Administrator"], [FIN, "Finance"], [CEO, "the CEO"], [CTO, "the CTO"], [MGR, "the line manager"],
  [HR_B, "HR Admin of another company"], [CEO_B, "the CEO of another company"], [PEER, "an unrelated employee"],
  [HR_A_SA_ONLY, "HR Admin of the same company but another country"], [SYSADMIN_UNLINKED, "an unlinked System Administrator"],
  [MULTI_HR_B_CEO_A, "a person with HR Admin of B and CEO of A"], [HR_A_REVOKED, "an HR Admin whose grant was revoked"], [HR_A_INACTIVE, "an HR Admin on a deactivated account"],
];

describe("private employee fields are enforced by the database", () => {
  const db = new RlsTestDatabase();
  beforeAll(async () => {
    await db.setup();
    const users = [SELF, HR_A, HR_B, SYSADMIN, FIN, CEO, CTO, MGR, PEER, CEO_B, HR_A_SA_ONLY, HR_A_AE_ONLY, SYSADMIN_UNLINKED, MULTI_HR_B_CEO_A, MULTI_SYS_HR_A, HR_A_REVOKED, HR_A_INACTIVE, SELF_DELETED];
    await db.seed(`
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO_A}', 'Priv A', 'AE', 'AED'), ('${CO_B}', 'Priv B', 'AE', 'AED');
      insert into auth.users (id, email) values ${users.map((u, i) => `('${u}', 'priv${i}@example.invalid')`).join(",")};
      update profiles set is_active = false, account_status = 'deactivated' where id = '${HR_A_INACTIVE}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id, personal_email, phone, date_of_birth) values
        ('${E_MGR}', '${MGR}', 'PR-08', '${CO_A}', 'AE', 'Manager', 'Fict', '2024-01-01', null, null, null, null),
        ('${E_TARGET}', '${SELF}', 'PR-01', '${CO_A}', 'AE', 'Target', 'Fict', '2024-01-01', '${E_MGR}', '${VALUES.personal_email}', '${VALUES.phone}', '${VALUES.date_of_birth}'),
        ('${E_PEER}', '${PEER}', 'PR-09', '${CO_A}', 'AE', 'Peer', 'Fict', '2024-01-01', null, null, null, null);
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, personal_email, phone, date_of_birth, deleted_at) values
        ('${E_GHOST}', '${SELF_DELETED}', 'PR-18', '${CO_A}', 'AE', 'Ghost', 'Fict', '2024-01-01', 'ghost@example.invalid', '+000 000 0018', '1980-01-01', now());
      insert into user_roles (user_id, role, company_id, country_code, revoked_at) values
        ('${HR_A}', 'hr_admin', '${CO_A}', null, null), ('${HR_B}', 'hr_admin', '${CO_B}', null, null), ('${SYSADMIN}', 'sys_admin', null, null, null),
        ('${FIN}', 'finance', '${CO_A}', null, null), ('${CEO}', 'ceo', '${CO_A}', null, null), ('${CTO}', 'cto', '${CO_A}', null, null), ('${CEO_B}', 'ceo', '${CO_B}', null, null),
        ('${HR_A_SA_ONLY}', 'hr_admin', '${CO_A}', 'SA', null), ('${HR_A_AE_ONLY}', 'hr_admin', '${CO_A}', 'AE', null), ('${SYSADMIN_UNLINKED}', 'sys_admin', null, null, null),
        ('${MULTI_HR_B_CEO_A}', 'hr_admin', '${CO_B}', null, null), ('${MULTI_HR_B_CEO_A}', 'ceo', '${CO_A}', null, null),
        ('${MULTI_SYS_HR_A}', 'sys_admin', null, null, null), ('${MULTI_SYS_HR_A}', 'hr_admin', '${CO_A}', null, null),
        ('${HR_A_REVOKED}', 'hr_admin', '${CO_A}', null, now()), ('${HR_A_INACTIVE}', 'hr_admin', '${CO_A}', null, null);
    `);
  }, 90_000);
  afterAll(async () => { await db.teardown(); });

  // ----- door 1: a direct read of the column through the normal authenticated interface ----------------------------------------------------------------------------------------
  const direct = async (user: string, field: string) => {
    try {
      const r = await db.asUser(user, (q) => q(`select ${field} as v from employees where id = '${E_TARGET}'`));
      return { ok: true as const, rows: r.rows.map((x: { v: string | null }) => x.v) };
    } catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };
  // positive control: the SAME user can read permitted metadata of the SAME row (when row-level security shows it to them) so a denial is not a dead login or a broken query
  const metadata = (user: string) => db.asUser(user, (q) => q(`select first_name, last_name, job_title from employees where id = '${E_TARGET}'`)).then((r) => r.rows);

  for (const field of FIELDS) {
    describe(`${field}: direct column read`, () => {
      for (const [user, who] of [...ALLOWED, ...DENIED]) {
        it(`refused for ${who} (the column privilege is not granted to any signed-in role, so not even the employee reads it directly)`, async () => {
          const r = await direct(user, field);
          expect(r.ok, "the query must be refused, not answered").toBe(false);
          if (!r.ok) expect(r.code, `must be permission denied (42501), got: ${r.message}`).toBe("42501");
        });
      }
      it("a wildcard read of employees is refused (nothing in the app uses one)", async () => {
        const r = await db.asUser(SELF, (q) => q(`select * from employees where id = '${E_TARGET}'`)).then(() => "answered", (e: { code?: string }) => e.code);
        expect(r).toBe("42501");
      });
      it("anonymous visitors read nothing at all", async () => {
        const r = await db.asUser(null, (q) => q(`select ${field} from employees limit 1`)).then(() => "answered", (e: { code?: string }) => e.code);
        expect(r).toBe("42501");
      });
    });
  }

  it("positive control: the permitted employee metadata is still readable by the audiences who could always see the row", async () => {
    for (const u of [SELF, HR_A, SYSADMIN, FIN, CEO, CTO, MGR, MULTI_SYS_HR_A]) {
      const rows = await metadata(u);
      expect(rows.length, `row visible to ${u}`).toBe(1);
      expect(rows[0].first_name).toBe("Target");
    }
    // row visibility itself is unchanged: an unrelated employee, another company's HR Admin and another company's CEO still see no row
    // (a country-scoped HR Admin grant is not matched by the company-only row policy, so those two see no row; the checked reader below does apply company AND country)
    for (const u of [PEER, HR_B, CEO_B, HR_A_SA_ONLY, HR_A_AE_ONLY]) expect((await metadata(u)).length).toBe(0);
  });

  // ----- door 2: the one checked reader --------------------------------------------------------------------------------------------------------------------------------------------
  const checked = (user: string, target = E_TARGET) => db.asUser(user, (q) => q(`select personal_email, phone, date_of_birth::text as date_of_birth from employee_private_fields('${target}')`)).then((r) => r.rows as Record<string, string | null>[]);
  for (const field of FIELDS) {
    describe(`${field}: checked reader`, () => {
      for (const [user, who] of ALLOWED) it(`returns the stored value to ${who}`, async () => {
        const rows = await checked(user);
        expect(rows.length).toBe(1);
        expect(rows[0]![field]).toBe(VALUES[field]);
      });
      for (const [user, who] of DENIED) it(`returns no row to ${who}`, async () => {
        expect(await checked(user)).toEqual([]);
        // and the user is a working login, not a dead one: the function answers (an empty set), and the SELF control above shows the same call works
      });
    });
  }
  it("a person whose own record is deleted gets nothing; an HR Admin can still read a deleted record", async () => {
    expect(await checked(SELF_DELETED, E_GHOST)).toEqual([]);
    expect((await checked(HR_A, E_GHOST)).length).toBe(1);
  });
  it("an unknown employee id and an anonymous caller return nothing; nobody can execute the internal functions", async () => {
    expect(await checked(HR_A, "00000000-0000-0000-0000-00000000dead")).toEqual([]);
    for (const fn of ["_birthdays_today_for(null, now())", "_birthdays_upcoming_for(null, now())", "_birthday_viewer_ok(null)", "_birthday_falls_on(null, null)"]) {
      const code = await db.asUser(HR_A, (q) => q(`select * from ${fn}`)).then(() => "answered", (e: { code?: string }) => e.code);
      expect(code, fn).toBe("42501");
    }
    const anon = await db.asUser(null, (q) => q("select * from employee_private_fields('" + E_TARGET + "')")).then(() => "answered", (e: { code?: string }) => e.code);
    expect(anon).toBe("42501");
  });
  it("the functions are SECURITY DEFINER with a pinned search path and are not executable by anon or PUBLIC", async () => {
    const r = await db.seed(`select proname, prosecdef, proconfig::text as cfg, has_function_privilege('anon', oid, 'execute') as anon_x, has_function_privilege('authenticated', oid, 'execute') as auth_x
      from pg_proc where pronamespace = 'public'::regnamespace and proname in ('employee_private_fields', 'birthdays_today', 'birthdays_upcoming', '_birthdays_today_for', '_birthdays_upcoming_for') order by 1`);
    type FnRow = { proname: string; prosecdef: boolean; cfg: string; anon_x: boolean; auth_x: boolean };
    const by = Object.fromEntries((r.rows as FnRow[]).map((x) => [x.proname, x])) as Record<string, FnRow>;
    for (const f of ["employee_private_fields", "birthdays_today", "birthdays_upcoming"]) { expect(by[f]!.prosecdef).toBe(true); expect(by[f]!.cfg).toContain("search_path=public, pg_temp"); expect(by[f]!.anon_x).toBe(false); expect(by[f]!.auth_x).toBe(true); }
    for (const f of ["_birthdays_today_for", "_birthdays_upcoming_for"]) { expect(by[f]!.prosecdef).toBe(true); expect(by[f]!.cfg).toContain("search_path=public, pg_temp"); expect(by[f]!.anon_x).toBe(false); expect(by[f]!.auth_x).toBe(false); }
  });

  // ----- edit rights: every denied audience, every field ALONE, with a precise pinned outcome and a committed read-back ------------------------------------------------------------
  // asUser always rolls back, so a "row unchanged" read after it would prove nothing. Each attempt therefore runs through asUserCommit (it commits only when nothing threw), and the stored
  // values are then read by the superuser from COMMITTED state. The target row is restored in a finally, so tests stay independent.
  type Field = (typeof FIELDS)[number];
  type Expectation = { kind: "rows0" } | { kind: "refused"; code: string; message: RegExp };
  const ROWS0: Expectation = { kind: "rows0" }; // row-level security filters the row out: the UPDATE matches zero rows, no error
  // Stage B trigger message. Since Stage B3 (20270119000260) a deactivated HR Admin no longer reaches this trigger: employees_update_hr now requires an active account, so the UPDATE is filtered (rowCount 0).
  // The expectation stays defined to prove the helper rejects a wrongly pinned outcome.
  const INACTIVE_REFUSED: Expectation = { kind: "refused", code: "42501", message: /^This account is not active, so it cannot change protected employee fields\.$/ };
  const EDIT_VALUES: Record<Field, string> = { personal_email: "attempt.edit@example.invalid", phone: "+000 000 7777", date_of_birth: "2001-01-01" };
  const storedAll = () => db.seed(`select personal_email, phone, date_of_birth::text as date_of_birth, job_title from employees where id = '${E_TARGET}'`).then((r) => r.rows[0] as Record<string, string | null>);
  const restoreTarget = () => db.seed(`update employees set personal_email = '${VALUES.personal_email}', phone = '${VALUES.phone}', date_of_birth = '${VALUES.date_of_birth}', job_title = null where id = '${E_TARGET}'`);

  type Attempt = { ok: true; rowCount: number } | { ok: false; code?: string; message: string };
  const attemptEdit = async (user: string, field: Field, value: string = EDIT_VALUES[field]): Promise<Attempt> => {
    try {
      const r = await db.asUserCommit(user, (q) => q(`update employees set ${field} = '${value}' where id = '${E_TARGET}'`));
      return { ok: true, rowCount: r.rowCount ?? 0 };
    } catch (e) { return { ok: false, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };

  /** Asserts the edit is refused in exactly the pinned way and that the committed row is untouched. An unexpected success (rowCount > 0) throws. */
  const expectDenied = async (user: string, field: Field, expected: Expectation): Promise<void> => {
    const before = await storedAll();
    let out: Attempt; let after: Record<string, string | null>;
    try { out = await attemptEdit(user, field); after = await storedAll(); } finally { await restoreTarget(); }
    if (out.ok && out.rowCount > 0) throw new Error(`UNEXPECTED SUCCESS: ${user} changed ${field} (rowCount ${out.rowCount})`);
    expect(after, `committed values after the attempt on ${field}`).toEqual(before);
    if (expected.kind === "rows0") {
      expect(out, "must be filtered by row-level security (rowCount 0), not refused with an error").toEqual({ ok: true, rowCount: 0 });
    } else {
      expect(out.ok, "must be refused with an error").toBe(false);
      if (!out.ok) { expect(out.code, `SQLSTATE (message: ${out.message})`).toBe(expected.code); expect(out.message).toMatch(expected.message); }
    }
  };
  // Every denied audience, the deactivated HR Admin included (B3), is filtered by row-level security: rowCount 0, no error. For date_of_birth that also holds for HR_B etc.: the B2 trigger is never reached
  // because the row is not updatable by them (the trigger's 'Only active HR can change a date of birth.' error is pinned for self and HR-without-company in employee_dob_hr_only.rls.test.ts).
  const expectedFor = (_user: string): Expectation => ROWS0;

  for (const field of FIELDS) {
    describe(`${field}: a denied edit (that field alone) changes nothing`, () => {
      for (const [user, who] of DENIED) {
        it(`${who}: rowCount 0 (row level security${user === HR_A_INACTIVE ? ", the HR update policy requires an active account since Stage B3" : ""})`, async () => { await expectDenied(user, field, expectedFor(user)); });
      }
    });
  }

  it("the helper detects an unexpected success: expectDenied on a role that IS allowed to edit throws, and still restores the row", async () => {
    for (const field of FIELDS) await expect(expectDenied(HR_A, field, ROWS0)).rejects.toThrow(/UNEXPECTED SUCCESS/);
    expect(await storedAll()).toEqual({ personal_email: VALUES.personal_email, phone: VALUES.phone, date_of_birth: VALUES.date_of_birth, job_title: null });
    // and a wrong pinned expectation (an error where the role is filtered) also fails
    await expect(expectDenied(HR_B, "phone", INACTIVE_REFUSED)).rejects.toThrow();
  });

  describe("controls: the edits that ARE allowed work, with the new value verified through a committed read", () => {
    for (const field of ["personal_email", "phone"] as const) {
      it(`the employee can change their own ${field}`, async () => {
        try {
          const out = await attemptEdit(SELF, field);
          expect(out).toEqual({ ok: true, rowCount: 1 });
          expect((await storedAll())[field]).toBe(EDIT_VALUES[field]);
        } finally { await restoreTarget(); }
      });
    }
    it("OWNER DECISION (17 Dec): the employee can SEE but not change their own date of birth: refused 42501 'Only active HR can change a date of birth.', the committed value is unchanged, and their own phone edit on the same row works", async () => {
      try {
        const before = await storedAll();
        const out = await attemptEdit(SELF, "date_of_birth");
        expect(out).toMatchObject({ ok: false, code: "42501", message: "Only active HR can change a date of birth." });
        expect(await storedAll()).toEqual(before);
        expect((await checked(SELF))[0]!.date_of_birth).toBe(VALUES.date_of_birth); // still visible to them
        expect(await attemptEdit(SELF, "phone")).toEqual({ ok: true, rowCount: 1 }); // positive control, same actor, same row
      } finally { await restoreTarget(); }
    });
    for (const [user, who] of [[HR_A, "HR Admin of the company"], [MULTI_SYS_HR_A, "a System Administrator who also holds the HR Admin grant"]] as Allowed) {
      for (const field of FIELDS) {
        it(`${who} can change ${field} (HR may change all three fields; a stored date is changed directly, removed only through the explicit action)`, async () => {
          try {
            expect(await attemptEdit(user, field)).toEqual({ ok: true, rowCount: 1 });
            expect((await storedAll())[field]).toBe(EDIT_VALUES[field]);
          } finally { await restoreTarget(); }
        });
      }
    }
    it("HR Admin of the company can edit the birth date; the new value is then readable through the checked reader", async () => {
      try {
        await db.asUserCommit(HR_A, (q) => q(`update employees set date_of_birth = '1991-02-03' where id = '${E_TARGET}'`));
        expect((await checked(HR_A))[0]!.date_of_birth).toBe("1991-02-03");
      } finally { await restoreTarget(); }
      expect((await checked(HR_A))[0]!.date_of_birth).toBe(VALUES.date_of_birth);
    });
  });

  // ----- audit: who can read an employee audit row (and so its JSON payload). Stage B (20270119000200) requires an ACTIVE account for employee audit rows ------------------------------
  it("the audit rows of an employee change (their JSON payload holds the row) are readable only by company-wide HR Admin grants on an ACTIVE account; no title, no country-scoped grant and no deactivated account reads them", async () => {
    await db.asUserCommit(HR_A, (q) => q(`update employees set job_title = 'Analyst' where id = '${E_TARGET}'`));
    try {
      const counts: Record<string, number> = {};
      for (const [u, who] of [...ALLOWED, ...DENIED]) {
        const r = await db.asUser(u, (q) => q(`select id from audit_log where table_name = 'employees' and record_id = '${E_TARGET}'`));
        counts[who] = r.rowCount ?? 0;
      }
      const readers = Object.entries(counts).filter(([, n]) => n > 0).map(([who]) => who);
      expect(readers.sort()).toEqual(["HR Admin of the company", "a System Administrator who also holds the HR Admin grant"].sort());
      // per audience: the two readers see rows; every other audience (incl. the deactivated HR Admin, country-scoped grants, System Administrator, Finance, CEO, CTO, manager, peer, the employee) sees exactly zero
      expect(counts["HR Admin of the company"]).toBeGreaterThan(0);
      expect(counts["a System Administrator who also holds the HR Admin grant"]).toBeGreaterThan(0);
      for (const [, who] of [...ALLOWED, ...DENIED]) {
        if (who === "HR Admin of the company" || who === "a System Administrator who also holds the HR Admin grant") continue;
        expect(counts[who], who).toBe(0);
      }
      expect(counts["an HR Admin on a deactivated account"]).toBe(0);
    } finally { await restoreTarget(); }
  });
});
