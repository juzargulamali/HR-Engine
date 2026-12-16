import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// RELEASE ORDER of the employee private fields (Stage A 20270119000100, Stage B 20270119000200, Stage B2 20270119000250, Stage B3 20270119000260, and the GATED Stage C supabase/gated/20270119000300).
//
// Three web builds can exist while the database moves through the stages, and this file proves, per (client x stage), which combinations work and which are DELIBERATELY unsupported:
//   old-main : the employee detail page of main (28a121c6) runs ONE query that selects personal_email, phone and date_of_birth together with the rest of the row.
//   old-121  : draft #121 (1aa5b00b) reads the three columns with a separate direct select, and its HR form can post a blank birth date that the action writes as null (the database refuses that from Stage B2 on, accepts it before).
//   new      : this branch reads the three values only through employee_private_fields() and the birthdays through birthdays_today() / birthdays_upcoming().
// Stages are separate scratch databases built with setupBefore(..., { supabaseDefaults: true }): the real Supabase default privileges, WITHOUT the harness's blanket test grant.
// Every denial is proved by its exact SQLSTATE and paired with a positive control in the same stage (the same client reads first_name of the same row). No value is ever printed:
// values are compared with the fictional markers by equality and only the boolean result reaches an assertion.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "supabase", "migrations");
const GRANT_FILE = path.join(REPO_ROOT, "supabase", "tests", "grant-authenticated-access.sql");
const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";

const FILE_A = "20270119000100_employee_private_fields_and_birthdays.sql";
const FILE_B = "20270119000200_employee_private_audit_and_inactive_guard.sql";
const FILE_B2 = "20270119000250_employee_dob_hr_only.sql";
const FILE_B3 = "20270119000260_hr_active_audit_and_edit.sql";
const FILE_C = "20270119000300_employee_private_columns_restrict.sql";
const GATED_DIR = path.join(REPO_ROOT, "supabase", "gated");
const readMigration = (f: string) => (f === FILE_C ? "set privbd.confirm_stage_c = 'yes';\n" : "") + readFileSync(path.join(f === FILE_C ? GATED_DIR : MIGRATIONS_DIR, f), "utf8");

// ----- fictional fixture (the same in every stage) ----------------------------------------------------------------------------------------------------------------------------------
const CO_A = "00000000-0000-0000-0000-0000000e0a01"; // AE
const CO_B = "00000000-0000-0000-0000-0000000e0b01"; // SA
const U = (n: number) => `00000000-0000-0000-0000-0000000e1${String(n).padStart(3, "0")}`;
const E = (n: number) => `00000000-0000-0000-0000-0000000e2${String(n).padStart(3, "0")}`;
const SELF = U(1), HR_A = U(2), HR_B = U(3), SYSADMIN = U(4), FIN = U(5), CEO = U(6), MGR = U(8);
const E_TARGET = E(1), E_MGR = E(8), E_CELEB = E(20), E_CELEB2 = E(21), E_B = E(30);
const MARK = { personal_email: "stage.marker@example.invalid", phone: "+000 000 0042", date_of_birth: "1990-05-17" } as const;
const FIELDS = ["personal_email", "phone", "date_of_birth"] as const;

async function seedFixture(db: RlsTestDatabase): Promise<void> {
  const users = [SELF, HR_A, HR_B, SYSADMIN, FIN, CEO, MGR];
  await db.seed(`
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO_A}', 'Stage A', 'AE', 'AED'), ('${CO_B}', 'Stage B', 'SA', 'SAR');
    insert into auth.users (id, email) values ${users.map((u, i) => `('${u}', 'stage${i}@example.invalid')`).join(",")};
    insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, manager_id, personal_email, phone, date_of_birth) values
      ('${E_MGR}', '${MGR}', 'ST-08', '${CO_A}', 'AE', 'Manager', 'Fict', '2024-01-01', null, null, null, null),
      ('${E_TARGET}', '${SELF}', 'ST-01', '${CO_A}', 'AE', 'Target', 'Fict', '2024-01-01', '${E_MGR}', '${MARK.personal_email}', '${MARK.phone}', '${MARK.date_of_birth}'),
      ('${E_CELEB}', null, 'ST-20', '${CO_A}', 'AE', 'Celebrant', 'Today', '2024-01-01', null, null, null, (now() at time zone public.country_timezone('AE'))::date - interval '30 years'),
      ('${E_CELEB2}', null, 'ST-21', '${CO_A}', 'AE', 'Celebrant', 'Soon', '2024-01-01', null, null, null, (now() at time zone public.country_timezone('AE'))::date + 2 - interval '30 years'),
      ('${E_B}', null, 'ST-30', '${CO_B}', 'SA', 'Other', 'Company', '2024-01-01', null, 'other.marker@example.invalid', '+000 000 0043', '1985-01-01');
    insert into user_roles (user_id, role, company_id, country_code, revoked_at) values
      ('${HR_A}', 'hr_admin', '${CO_A}', null, null), ('${HR_B}', 'hr_admin', '${CO_B}', null, null), ('${SYSADMIN}', 'sys_admin', null, null, null),
      ('${FIN}', 'finance', '${CO_A}', null, null), ('${CEO}', 'ceo', '${CO_A}', null, null);
  `);
}

// ----- helpers ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
type Row = Record<string, unknown>;
type Out = { ok: true; rows: Row[]; rowCount: number } | { ok: false; code: string | undefined };
const asUserOut = (db: RlsTestDatabase, user: string | null, sql: string): Promise<Out> =>
  db.asUser(user, (q) => q(sql)).then(
    (r): Out => ({ ok: true, rows: r.rows as Row[], rowCount: r.rowCount ?? 0 }),
    (e: { code?: string }): Out => ({ ok: false, code: e.code }),
  );
const markersMatch = (row: Row | undefined) => FIELDS.every((f) => row !== undefined && row[f] === MARK[f]);
const expectOk = (r: Out, rowCount: number, label: string): Row[] => {
  expect(r.ok, `${label}: must be answered (SQLSTATE if refused: ${r.ok ? "none" : String(r.code)})`).toBe(true);
  if (!r.ok) return [];
  expect(r.rowCount, `${label}: row count`).toBe(rowCount);
  return r.rows;
};
const expectCode = (r: Out, code: string, label: string) => {
  expect(r.ok, `${label}: must be refused`).toBe(false);
  if (!r.ok) expect(r.code, `${label}: SQLSTATE`).toBe(code);
};

const SQL_PRIVATE_COLS = `personal_email, phone, date_of_birth::text as date_of_birth`;
// OLD-MAIN: the one initial query of the detail page of main, three private columns inside the select list.
const SQL_OLD_MAIN = `select id, first_name, last_name, job_title, employment_status, manager_id, ${SQL_PRIVATE_COLS} from employees where id = '${E_TARGET}'`;
// OLD-#121: a separate direct select of the three columns.
const SQL_OLD_121 = `select ${SQL_PRIVATE_COLS} from employees where id = '${E_TARGET}'`;
// positive control: the same row, permitted columns only.
const SQL_CONTROL = `select first_name, last_name, job_title from employees where id = '${E_TARGET}'`;
const SQL_NEW_READER = `select ${SQL_PRIVATE_COLS} from employee_private_fields('${E_TARGET}')`;
const SQL_TODAY = `select kind, display_name, country_code from birthdays_today() where display_name = 'Celebrant Today'`;
const SQL_UPCOMING = `select display_name, days_until from birthdays_upcoming() where display_name = 'Celebrant Soon'`;

type StageId = "0" | "A" | "B2" | "B3" | "C";
// staleBlankDateRefused: Stage B2 (employees_dob_hr_only_guard) refuses ANY statement that nulls a stored date of birth outside employee_set_date_of_birth(), even for HR.
const STAGES: { id: StageId; label: string; functionsExist: boolean; privateColumnsReadable: boolean; staleBlankDateRefused: boolean }[] = [
  { id: "0", label: "stage 0 (before Stage A)", functionsExist: false, privateColumnsReadable: true, staleBlankDateRefused: false },
  { id: "A", label: "stage A", functionsExist: true, privateColumnsReadable: true, staleBlankDateRefused: false },
  { id: "B2", label: "through B2 (A+B+B2, before B3)", functionsExist: true, privateColumnsReadable: true, staleBlankDateRefused: true },
  { id: "B3", label: "through B3 (everything in supabase/migrations, before the gated C)", functionsExist: true, privateColumnsReadable: true, staleBlankDateRefused: true },
  { id: "C", label: "through C (A+B+B2+B3+C)", functionsExist: true, privateColumnsReadable: false, staleBlankDateRefused: true },
];

const dbs: Record<StageId, RlsTestDatabase> = { "0": new RlsTestDatabase(), A: new RlsTestDatabase(), B2: new RlsTestDatabase(), B3: new RlsTestDatabase(), C: new RlsTestDatabase() };
const atomicA = new RlsTestDatabase(); // fresh at the stage before Stage A
const atomicC = new RlsTestDatabase(); // fresh at the stage before Stage C (also used for the "real migration behaviour" proof)
const replayDb = new RlsTestDatabase();
const allDbs = [...Object.values(dbs), atomicA, atomicC, replayDb];

beforeAll(async () => {
  await Promise.all([
    dbs["0"].setupBefore(FILE_A, { supabaseDefaults: true }),
    (async () => { await dbs.A.setupBefore(FILE_A, { supabaseDefaults: true }); await dbs.A.applyMigration(FILE_A); })(),
    dbs.B2.setupBefore(FILE_B3, { supabaseDefaults: true }),
    dbs.B3.setupBefore(FILE_C, { supabaseDefaults: true }),
    (async () => { await dbs.C.setupBefore(FILE_C, { supabaseDefaults: true }); await dbs.C.applyMigration(FILE_C); })(),
    atomicA.setupBefore(FILE_A, { supabaseDefaults: true }),
    atomicC.setupBefore(FILE_C, { supabaseDefaults: true }),
    (async () => { await replayDb.setupBefore(FILE_A, { supabaseDefaults: true }); for (const f of [FILE_A, FILE_B, FILE_B2, FILE_B3, FILE_C]) await replayDb.applyMigration(f); })(),
  ]);
  await Promise.all([...Object.values(dbs), replayDb].map(seedFixture));
}, 280_000);
afterAll(async () => {
  await Promise.all(allDbs.map((d) => d.teardown().catch(() => undefined)));
});

// ----- (a)(b)(c) the matrix, stage by stage -----------------------------------------------------------------------------------------------------------------------------------------
describe.each(STAGES)("$label", (stage) => {
  const db = () => dbs[stage.id];

  it("sanity: the stage really is what it says (new functions present or absent, private column privilege present or withdrawn)", async () => {
    const r = await db().seed(`select to_regprocedure('public.employee_private_fields(uuid)') is not null as has_fn,
      has_column_privilege('authenticated', 'public.employees', 'date_of_birth', 'select') as auth_dob,
      has_column_privilege('anon', 'public.employees', 'date_of_birth', 'select') as anon_dob`);
    expect(r.rows[0].has_fn).toBe(stage.functionsExist);
    expect(r.rows[0].auth_dob).toBe(stage.privateColumnsReadable);
    expect(r.rows[0].anon_dob).toBe(stage.privateColumnsReadable);
  });

  describe("(a) OLD-MAIN client: one query selecting the three columns with the rest of the row", () => {
    for (const [who, user] of [["HR Admin", HR_A], ["the employee (self)", SELF], ["the line manager", MGR], ["Finance", FIN]] as const) {
      it(`${who}: ${stage.privateColumnsReadable ? "the whole query works" : "the whole query fails with 42501"}`, async () => {
        // positive control (same stage, same user, same row, permitted columns): the login and the row policy are fine, so a refusal below is the column privilege and nothing else
        const control = expectOk(await asUserOut(db(), user, SQL_CONTROL), 1, `${who} control`);
        expect(control[0]!.first_name).toBe("Target");
        const r = await asUserOut(db(), user, SQL_OLD_MAIN);
        if (stage.privateColumnsReadable) {
          const rows = expectOk(r, 1, `${who} old-main`);
          expect(rows[0]!.first_name).toBe("Target");
          expect(markersMatch(rows[0]), `${who}: the three markers came back`).toBe(true);
        } else {
          expectCode(r, "42501", `${who} old-main`);
        }
      });
    }
  });

  describe("(b) OLD-#121 client: separate direct select of the three columns, and the stale HR form's blank-date write", () => {
    for (const [who, user] of [["HR Admin", HR_A], ["the employee (self)", SELF]] as const) {
      it(`${who}: ${stage.privateColumnsReadable ? "the direct read works" : "the direct read fails with 42501"}`, async () => {
        expectOk(await asUserOut(db(), user, SQL_CONTROL), 1, `${who} control`);
        const r = await asUserOut(db(), user, SQL_OLD_121);
        if (stage.privateColumnsReadable) {
          const rows = expectOk(r, 1, `${who} old-121`);
          expect(markersMatch(rows[0])).toBe(true);
        } else {
          expectCode(r, "42501", `${who} old-121`);
        }
      });
    }
    it(stage.staleBlankDateRefused
      ? "EXPECTED BEHAVIOUR (Stage B2 or later): the whole stale HR save from the old form (job title plus date_of_birth = null) is REFUSED with 42501; the committed read-back shows BOTH the job title and the date unchanged"
      : "EXPECTED BEHAVIOUR (before Stage B2): an unrelated HR save from the old form (job title plus date_of_birth = null) SUCCEEDS at database level and erases the date; only the gate and the new action protect it", async () => {
      // The database cannot tell a deliberate clear from an old build's blank until B2. Committed (not rolled back) so the effect is proved from outside, then restored.
      const w = await db().asUserCommit(HR_A, (q) => q(`update employees set job_title = 'Stale Form Edit', date_of_birth = null where id = '${E_TARGET}'`)).then(
        (r) => ({ ok: true as const, rowCount: r.rowCount }),
        (e: { code?: string; message?: string }) => ({ ok: false as const, code: e.code, message: String(e.message) }),
      );
      try {
        const after = await db().seed(`select date_of_birth is null as dob_erased, coalesce(job_title = 'Stale Form Edit', false) as title_set, job_title is null as title_untouched, date_of_birth::text = '${MARK.date_of_birth}' as dob_kept,
          personal_email = '${MARK.personal_email}' as email_kept from employees where id = '${E_TARGET}'`);
        if (stage.staleBlankDateRefused) {
          expect(w.ok, "the stale write must be refused").toBe(false);
          if (!w.ok) {
            expect(w.code).toBe("42501");
            expect(w.message).toMatch(/removed only through the explicit removal action/);
          }
          // the WHOLE statement failed: neither the title nor the date moved
          expect(after.rows[0]).toEqual({ dob_erased: false, title_set: false, title_untouched: true, dob_kept: true, email_kept: true });
        } else {
          expect(w, "the stale write was accepted for exactly one row").toEqual({ ok: true, rowCount: 1 });
          expect(after.rows[0]).toMatchObject({ dob_erased: true, title_set: true, email_kept: true });
        }
      } finally {
        await db().seed(`update employees set job_title = null, date_of_birth = '${MARK.date_of_birth}' where id = '${E_TARGET}'`);
      }
      const restored = await db().seed(`select date_of_birth::text = '${MARK.date_of_birth}' as ok, job_title is null as title_null from employees where id = '${E_TARGET}'`);
      expect(restored.rows[0]).toEqual({ ok: true, title_null: true });
    });
  });

  describe("(c) NEW client operations", () => {
    if (!stage.functionsExist) {
      it("new web on the old schema fails closed: employee_private_fields, birthdays_today and birthdays_upcoming do not exist (42883)", async () => {
        // positive control: the old schema itself is healthy for this user and row
        expectOk(await asUserOut(db(), HR_A, SQL_CONTROL), 1, "control");
        expectCode(await asUserOut(db(), HR_A, SQL_NEW_READER), "42883", "employee_private_fields as HR Admin");
        expectCode(await asUserOut(db(), SELF, SQL_NEW_READER), "42883", "employee_private_fields as self");
        expectCode(await asUserOut(db(), CEO, SQL_TODAY), "42883", "birthdays_today");
        expectCode(await asUserOut(db(), HR_A, SQL_UPCOMING), "42883", "birthdays_upcoming");
      });
    } else {
      it("employee_private_fields(): HR Admin and the employee get the markers; nobody else gets a row (each denial has the HR positive control and a working login)", async () => {
        const hr = expectOk(await asUserOut(db(), HR_A, SQL_NEW_READER), 1, "HR Admin");
        expect(markersMatch(hr[0])).toBe(true);
        const self = expectOk(await asUserOut(db(), SELF, SQL_NEW_READER), 1, "self");
        expect(markersMatch(self[0])).toBe(true);
        for (const [who, user] of [["the line manager", MGR], ["Finance", FIN], ["a System Administrator", SYSADMIN], ["the CEO", CEO], ["HR Admin of another company", HR_B]] as const) {
          // the function ANSWERS (ok, zero rows): an empty answer, not a server error counted as a denial
          expectOk(await asUserOut(db(), user, SQL_NEW_READER), 0, `${who} reader`);
        }
        for (const user of [MGR, FIN, CEO]) expectOk(await asUserOut(db(), user, SQL_CONTROL), 1, "same user reads the permitted columns of the same row");
      });
      it("birthdays_today(): the CEO sees today's celebrant by name; no date, year or contact column exists in the answer", async () => {
        const r = expectOk(await asUserOut(db(), CEO, SQL_TODAY), 1, "CEO today");
        expect(r[0]!.display_name).toBe("Celebrant Today");
        expect(Object.keys(r[0]!).sort()).toEqual(["country_code", "display_name", "kind"]);
      });
      it("birthdays_upcoming(): the HR Admin sees the celebrant two days ahead; the line manager (not in the audience) sees nobody, with a positive control", async () => {
        const hr = expectOk(await asUserOut(db(), HR_A, SQL_UPCOMING), 1, "HR upcoming");
        expect(hr[0]!.days_until).toBe(2);
        expectOk(await asUserOut(db(), MGR, SQL_UPCOMING), 0, "manager upcoming");
        // the manager's call itself works (it answers for the whole table, filtered to nothing): the unfiltered call is not an error
        expectOk(await asUserOut(db(), MGR, "select display_name from birthdays_upcoming()"), 0, "manager unfiltered upcoming");
      });
    }

    // these three writes never touch the private columns' read privilege: they work at EVERY stage (database level)
    it("personal-contact self update (personal_email and phone only) works at database level", async () => {
      const r = await asUserOut(db(), SELF, `update employees set personal_email = 'edited.marker@example.invalid', phone = '+000 000 0099' where id = '${E_TARGET}'`);
      expect(r.ok, `refused with ${r.ok ? "n/a" : String(r.code)}`).toBe(true);
      if (r.ok) expect(r.rowCount).toBe(1);
    });
    it("an unrelated HR update (job_title only) works at database level", async () => {
      const r = await asUserOut(db(), HR_A, `update employees set job_title = 'Analyst' where id = '${E_TARGET}'`);
      expect(r.ok, `refused with ${r.ok ? "n/a" : String(r.code)}`).toBe(true);
      if (r.ok) expect(r.rowCount).toBe(1);
    });
    it("a termination-style update (employment_status) works at database level", async () => {
      const r = await asUserOut(db(), HR_A, `update employees set employment_status = 'terminated', termination_date = current_date where id = '${E_TARGET}'`);
      expect(r.ok, `refused with ${r.ok ? "n/a" : String(r.code)}`).toBe(true);
      if (r.ok) expect(r.rowCount).toBe(1);
    });
    it("negative control for the writes: someone with no right to the row changes zero rows (an RLS filter, not an error and not a success)", async () => {
      const r = await asUserOut(db(), HR_B, `update employees set job_title = 'Nope' where id = '${E_TARGET}'`);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.rowCount).toBe(0);
    });
  });
});

// ----- (d) mixed versions as an explicit table --------------------------------------------------------------------------------------------------------------------------------------
type Client_ = "old-main (28a121c6)" | "old-#121 (1aa5b00b)" | "new (this branch)";
const probe = async (client: Client_, db: RlsTestDatabase): Promise<Out> => {
  if (client === "old-main (28a121c6)") return asUserOut(db, HR_A, SQL_OLD_MAIN);
  if (client === "old-#121 (1aa5b00b)") return asUserOut(db, HR_A, SQL_OLD_121);
  return asUserOut(db, HR_A, SQL_NEW_READER);
};
const PAIRS: [Client_, StageId, "supported" | "deliberately unsupported", string | null][] = [
  ["old-main (28a121c6)", "0", "supported", null], ["old-main (28a121c6)", "A", "supported", null], ["old-main (28a121c6)", "B2", "supported", null], ["old-main (28a121c6)", "B3", "supported", null], ["old-main (28a121c6)", "C", "deliberately unsupported", "42501"],
  ["old-#121 (1aa5b00b)", "0", "supported", null], ["old-#121 (1aa5b00b)", "A", "supported", null], ["old-#121 (1aa5b00b)", "B2", "supported", null], ["old-#121 (1aa5b00b)", "B3", "supported", null], ["old-#121 (1aa5b00b)", "C", "deliberately unsupported", "42501"],
  ["new (this branch)", "0", "deliberately unsupported", "42883"], ["new (this branch)", "A", "supported", null], ["new (this branch)", "B2", "supported", null], ["new (this branch)", "B3", "supported", null], ["new (this branch)", "C", "supported", null],
];
describe("(d) mixed versions: the release matrix", () => {
  test.each(PAIRS)("%s on %s is %s", async (client, stageId, label, code) => {
    const db = dbs[stageId];
    // positive control in the same stage: the permitted columns of the same row read fine, so the login, the row and the database are healthy
    expectOk(await asUserOut(db, HR_A, SQL_CONTROL), 1, "control");
    const r = await probe(client, db);
    if (label === "supported") {
      expect(code).toBeNull();
      const rows = expectOk(r, 1, `${client} on stage ${stageId}`);
      expect(markersMatch(rows[0]), "the client received the three markers").toBe(true);
    } else {
      expect(code, "an unsupported pair must name its exact expected SQLSTATE").not.toBeNull();
      expectCode(r, code!, `${client} on stage ${stageId}`);
    }
  });
  it("the table covers every (client x stage) pair exactly once", () => {
    const seen = new Set(PAIRS.map(([c, s]) => `${c}|${s}`));
    expect(seen.size).toBe(PAIRS.length);
    expect(PAIRS.length).toBe(3 * STAGES.length);
  });
});

// ----- (e) atomicity of Stage A and Stage C -----------------------------------------------------------------------------------------------------------------------------------------
async function runWithInjectedFailure(db: RlsTestDatabase, file: string): Promise<string | undefined> {
  const sql = readMigration(file);
  const at = sql.lastIndexOf("\ncommit;");
  expect(at, `${file}: has a final commit;`).toBeGreaterThan(0);
  const broken = `${sql.slice(0, at)}\nselect 1/0;${sql.slice(at)}`;
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.dbName}`;
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(broken);
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  } finally {
    await client.end(); // closing the connection rolls back the aborted transaction
  }
}
const INTERNAL_FNS = ["_birthdays_today_for", "_birthdays_upcoming_for", "_birthday_falls_on", "_birthday_viewer_ok"];

describe("(e) atomicity: a failure just before the final commit leaves nothing of the file", () => {
  it("Stage A: no public function, and no internal function with execute for anon or authenticated, survives", async () => {
    const code = await runWithInjectedFailure(atomicA, FILE_A);
    expect(code, "the injected statement must really fail (division_by_zero)").toBe("22012");
    const r = await atomicA.seed(`select
      (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = any (array['employee_private_fields','birthdays_today','birthdays_upcoming', ${INTERNAL_FNS.map((f) => `'${f}'`).join(",")}]))::int as any_left,
      (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = any (array[${INTERNAL_FNS.map((f) => `'${f}'`).join(",")}])
         and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute')))::int as internal_executable,
      to_regprocedure('public.employee_private_fields(uuid)') is null as reader_absent`);
    expect(r.rows[0]).toEqual({ any_left: 0, internal_executable: 0, reader_absent: true });
  });
  it("Stage A positive control: the unmodified file applies cleanly on the same database and then the functions exist with the intended privileges", async () => {
    await atomicA.applyMigration(FILE_A);
    const r = await atomicA.seed(`select
      has_function_privilege('authenticated', 'public.employee_private_fields(uuid)', 'execute') as reader_auth,
      has_function_privilege('anon', 'public.employee_private_fields(uuid)', 'execute') as reader_anon,
      has_function_privilege('authenticated', 'public._birthdays_today_for(uuid, timestamptz)', 'execute') as internal_auth,
      has_function_privilege('anon', 'public._birthdays_today_for(uuid, timestamptz)', 'execute') as internal_anon`);
    expect(r.rows[0]).toEqual({ reader_auth: true, reader_anon: false, internal_auth: false, internal_anon: false });
  });

  const privilegeSnapshot = async (db: RlsTestDatabase) =>
    (await db.seed(`select
      (select coalesce(relacl::text, '') from pg_class where oid = 'public.employees'::regclass) as table_acl,
      (select string_agg(attname || ':' || coalesce(attacl::text, ''), ',' order by attname) from pg_attribute where attrelid = 'public.employees'::regclass and attnum > 0 and not attisdropped) as column_acl,
      has_table_privilege('authenticated', 'public.employees', 'select') as table_select,
      has_column_privilege('authenticated', 'public.employees', 'date_of_birth', 'select') as dob_select,
      has_column_privilege('authenticated', 'public.employees', 'personal_email', 'select') as email_select,
      has_column_privilege('authenticated', 'public.employees', 'phone', 'select') as phone_select`)).rows[0] as Row;

  it("Stage C: a failure before the final commit leaves every employees privilege exactly as it was (the revoke is rolled back too)", async () => {
    const before = await privilegeSnapshot(atomicC);
    expect(before.table_select, "control: before Stage C the table-level select of the Supabase default privileges is present").toBe(true);
    const code = await runWithInjectedFailure(atomicC, FILE_C);
    expect(code, "the injected statement must really fail (division_by_zero)").toBe("22012");
    const after = await privilegeSnapshot(atomicC);
    expect(after).toEqual(before);
    expect(after.dob_select).toBe(true);
  });

  it("Stage C gate: applying the gated file WITHOUT the acknowledgement is rejected with the gate message and every employees table and column privilege is byte-identical afterwards", async () => {
    const before = await privilegeSnapshot(atomicC);
    expect(before.table_select, "control: Stage C is not installed on this database yet").toBe(true);
    const err = await atomicC.applyGatedWithoutAck(FILE_C).then(() => undefined, (e: Error & { code?: string }) => e);
    expect(err, "the unacknowledged file must be rejected").toBeDefined();
    expect(err!.message).toMatch(/Stage C is gated/);
    expect(err!.message).toMatch(/privbd\.confirm_stage_c|set privbd/);
    // HARNESS DEFECT (reported, src/harness.ts not editable here): applyGatedWithoutAck() releases its pooled connection while the failed `begin; ... raise` is still an aborted transaction, so the NEXT
    // query on the pool fails with "current transaction is aborted". Clear it explicitly (the pool hands back the most recently released connection) and assert nothing was committed.
    await atomicC.seed("rollback");
    expect(await privilegeSnapshot(atomicC)).toEqual(before);
    expect((await privilegeSnapshot(atomicC)).dob_select).toBe(true);
  });
});

// ----- (g) real migration behaviour before the harness grant ------------------------------------------------------------------------------------------------------------------------
describe("(g) Stage C on a database built like Supabase (default privileges, no blanket test grant)", () => {
  const ALL_COLS_SQL = `select attname from pg_attribute where attrelid = 'public.employees'::regclass and attnum > 0 and not attisdropped order by 1`;
  it("BEFORE Stage C: authenticated can select the three columns (default privileges); anon can too (the exposure Stage C closes)", async () => {
    const r = await atomicC.seed(`select ${FIELDS.map((f) => `has_column_privilege('authenticated', 'public.employees', '${f}', 'select') as auth_${f}, has_column_privilege('anon', 'public.employees', '${f}', 'select') as anon_${f}`).join(", ")}`);
    expect(Object.values(r.rows[0]).every((v) => v === true)).toBe(true);
  });
  it("AFTER Stage C: authenticated has no select on the three columns and select on every other column; anon has no select on any employees column", async () => {
    await atomicC.applyMigration(FILE_C);
    const cols = (await atomicC.seed(ALL_COLS_SQL)).rows.map((x) => x.attname as string);
    expect(cols.length).toBeGreaterThan(20);
    const priv = async (role: string) => Object.fromEntries(await Promise.all(cols.map(async (c) => [c, (await atomicC.seed(`select has_column_privilege('${role}', 'public.employees', '${c}', 'select') as p`)).rows[0].p as boolean] as const)));
    const auth = await priv("authenticated");
    for (const f of FIELDS) expect(auth[f], `authenticated select on ${f}`).toBe(false);
    expect(Object.entries(auth).filter(([c, v]) => !(FIELDS as readonly string[]).includes(c) && !v).map(([c]) => c), "every other column stays selectable").toEqual([]);
    const anon = await priv("anon");
    expect(Object.entries(anon).filter(([, v]) => v).map(([c]) => c), "anon: no selectable employees column").toEqual([]);
    expect((await atomicC.seed("select has_table_privilege('authenticated', 'public.employees', 'select') as t, has_table_privilege('anon', 'public.employees', 'select') as a")).rows[0]).toEqual({ t: false, a: false });
    // writes are untouched
    expect((await atomicC.seed("select has_table_privilege('authenticated', 'public.employees', 'update') as u, has_table_privilege('authenticated', 'public.employees', 'insert') as i")).rows[0]).toEqual({ u: true, i: true });
  });
});

// ----- (f) replay with a restricted dummy column ------------------------------------------------------------------------------------------------------------------------------------
describe("(f) replay of Stage C and the harness grant file with a new, unreviewed column", () => {
  const REVIEWED = ["id", "user_id", "employee_number", "company_id", "country_code", "department_id", "manager_id", "first_name", "last_name", "nationality", "gender", "hire_date",
    "termination_date", "employment_status", "employment_type", "job_title", "cost_center", "work_location", "created_at", "created_by", "updated_at", "updated_by",
    "deleted_at", "deleted_by", "recognised_prior_service_years", "is_first_ever_employment"];
  const priv = async (col: string) => (await replayDb.seed(`select has_column_privilege('authenticated', 'public.employees', '${col}', 'select') as p`)).rows[0].p as boolean;
  const selectableColumns = async () => (await replayDb.seed(`select attname from pg_attribute where attrelid = 'public.employees'::regclass and attnum > 0 and not attisdropped and has_column_privilege('authenticated', 'public.employees', attname, 'select') order by 1`)).rows.map((x) => x.attname as string);
  const privileges = async () => (await replayDb.seed(`select (select coalesce(relacl::text, '') from pg_class where oid = 'public.employees'::regclass) as table_acl,
      (select string_agg(attname || ':' || coalesce(attacl::text, ''), ',' order by attname) from pg_attribute where attrelid = 'public.employees'::regclass and attnum > 0 and not attisdropped) as column_acl`)).rows[0] as Row;
  const fingerprints = async () => (await replayDb.seed(`select count(*)::int as n,
      md5(coalesce(string_agg((to_jsonb(e) - 'personal_email' - 'phone' - 'date_of_birth')::text, '|' order by e.id), '')) as public_md5,
      md5(coalesce(string_agg(concat_ws('~', e.personal_email, e.phone, e.date_of_birth::text), '|' order by e.id), '')) as private_md5
      from employees e`)).rows[0] as Row;
  const expectProtected = async (label: string) => {
    expect(await priv("zz_restricted_dummy"), `${label}: the dummy column is not selectable`).toBe(false);
    for (const f of FIELDS) expect(await priv(f), `${label}: ${f} not selectable`).toBe(false);
    expect(await selectableColumns(), `${label}: exactly the reviewed columns are selectable`).toEqual([...REVIEWED].sort());
    // the same facts through a real session: permitted column answers, restricted ones are refused with 42501
    expectOk(await asUserOut(replayDb, SELF, `select first_name from employees where id = '${E_TARGET}'`), 1, `${label} permitted column`);
    for (const c of ["zz_restricted_dummy", ...FIELDS]) expectCode(await asUserOut(replayDb, SELF, `select ${c} from employees where id = '${E_TARGET}'`), "42501", `${label} ${c}`);
  };

  it("the reviewed column list in the Stage C file header is the list this test uses", () => {
    const lines = readMigration(FILE_C).split("\n");
    const start = lines.findIndex((l) => l.startsWith("-- Reviewed column list"));
    const end = lines.findIndex((l, i) => i > start && l.startsWith("-- ATOMIC"));
    expect(start).toBeGreaterThanOrEqual(0);
    const header = lines.slice(start, end).join(" ").replace(/--/g, " ");
    const words = header.split(/[\s,:().]+/);
    for (const c of REVIEWED) expect(words.includes(c), c).toBe(true);
  });
  it("after the chain A, B, C and a new unreviewed column: the column stays unselectable; replaying Stage C changes nothing (privileges and data fingerprints identical)", async () => {
    await replayDb.seed("alter table employees add column zz_restricted_dummy text");
    await expectProtected("new column, before replay");
    const privBefore = await privileges();
    const fpBefore = await fingerprints();
    expect(fpBefore.n).toBe(5);
    await replayDb.seed(readMigration(FILE_C));
    await expectProtected("after Stage C replay");
    expect(await privileges()).toEqual(privBefore);
    expect(await fingerprints()).toEqual(fpBefore);
  });
  it("the harness blanket grant re-opens employees (that is why the harness re-applies Stage C right after it); Stage C closes it again and replays idempotently", async () => {
    const privBefore = await privileges();
    const fpBefore = await fingerprints();
    await replayDb.seed(readFileSync(GRANT_FILE, "utf8"));
    // documented observation, not a goal: between the two files the blanket grant has widened the table (the new column included)
    expect(await priv("zz_restricted_dummy"), "blanket grant alone widens access").toBe(true);
    await replayDb.seed(readMigration(FILE_C));
    await expectProtected("after grant file + Stage C");
    expect(await privileges()).toEqual(privBefore);
    expect(await fingerprints()).toEqual(fpBefore);
    // once more: Stage C twice in a row is a no-op
    await replayDb.seed(readMigration(FILE_C));
    await expectProtected("after a second Stage C");
    expect(await privileges()).toEqual(privBefore);
    expect(await fingerprints()).toEqual(fpBefore);
  });
});
