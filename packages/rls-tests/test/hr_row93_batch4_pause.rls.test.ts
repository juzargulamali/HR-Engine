import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";

// The Batch 4 pause and resume of exit processing (supabase/manual-sql/hrb1_r93_91 and _92). Fictional people only; privileges are the migrations' own (no blanket test grant).
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const SQL = (name: string) => readFileSync(path.resolve(__dirname, "../../../supabase/manual-sql", name), "utf8");
const PAUSE = SQL("hrb1_r93_91_batch4_pause.sql");
const RESUME = SQL("hrb1_r93_92_batch4_resume.sql");
const LEGACY = SQL("hrb1_r93_90_forward_recovery.sql");
const VERIFY = SQL("hrb1_r93_20_verify_readonly.sql");
const PREFLIGHTS = ["hrb4_105_00_preflight_readonly.sql", "hrb4_108_00_preflight_readonly.sql", "batch4_i_and_r_00_preflight_readonly.sql"];
const R93 = "20270126000500_hr_employment_exit_access_rehire.sql";
const R105 = "20270126001700_hr_exit_leave_reconciliation.sql";
const R108_TO_111 = ["20270126002000_hr_employment_lifecycle.sql", "20270126002100_hr_internship_terms_and_transitions.sql", "20270126002200_hr_internship_payroll_leave_and_balance_figure.sql", "20270126002300_hr_reports_and_payroll_statement_release.sql"];
const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const CO = id(1);
const U = { hr: id(11), sys: id(12), control: id(13), due: id(14), intern: id(15), back: id(16), later: id(17) };
const E = { control: id(23), due: id(24), intern: id(25), back: id(26), later: id(27) };

/** Runs an owner file on its own connection, as an SQL editor would: an error rolls the whole file back. */
async function pack(db: RlsTestDatabase, sql: string): Promise<Row[]> {
  const client = await (db as any).pool.connect(); // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    const result = await client.query(sql);
    return (Array.isArray(result) ? result : [result]).flatMap((r: { rows: Row[] }) => r.rows);
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.query("reset search_path").catch(() => undefined);
    client.release();
  }
}
const q = async (db: RlsTestDatabase, sql: string) => (await db.seed(sql)).rows as Row[];
const failed = async (db: RlsTestDatabase) => (await pack(db, VERIFY)).filter((r) => r.kind === "check" && r.result !== "PASS").map((r) => `${r.row_no} ${r.result}`);
/** Every function, permission, trigger and policy of the public schema, one line each. */
const definitions = async (db: RlsTestDatabase) => (await q(db, `
  select format('function %s %s %s %s %s', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.proconfig,
    (select string_agg(x.grantee::regrole::text || ':' || x.privilege_type, ',' order by 1) from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x)) as d
    from pg_proc p where p.pronamespace = 'public'::regnamespace
  union all select format('trigger %s %s %s', pg_get_triggerdef(t.oid), t.tgenabled, t.tgrelid::regclass) from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
  union all select format('policy %s %s %s %s %s', tablename, policyname, cmd, qual, with_check) from pg_policies where schemaname = 'public'
  union all select format('table %s %s %s', relname, relrowsecurity, relacl) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
  order by 1`)).map((r) => r.d as string);
/** A digest of the rows of every public table. */
async function records(db: RlsTestDatabase) {
  const tables = await q(db, `select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1`);
  return (await q(db, tables.map((t) => `select '${t.relname}' as t, count(*)::int as n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from public."${t.relname}" x`).join(" union all ") + " order by 1"));
}
const snapshot = async (db: RlsTestDatabase) => ({ definitions: await definitions(db), records: await records(db) });
async function refuses(db: RlsTestDatabase, sql: string, message: RegExp) {
  const before = await snapshot(db);
  await expect(pack(db, sql)).rejects.toThrow(message);
  expect(await snapshot(db)).toEqual(before);
}
const preflightAnswers = async (db: RlsTestDatabase, file: string) => (await pack(db, SQL(file))).flatMap((r) => [r.result, r.exit_processing]).filter((v): v is string => typeof v === "string");
const stopped = (answers: string[]) => answers.filter((a) => a.startsWith("STOP: exit processing"));

describe("Batch 4 pause and resume on a populated row 111 database (hosted-style default privileges)", () => {
  const db = new RlsTestDatabase();
  const as = async (user: string, sql: string) => db.asUserCommit(user, async (query) => (await query(sql)).rows as Row[]);
  const access = async (user: string) => {
    const r = (await as(user, "select session_employment_check() as s, current_employee_id() as me"))[0]!;
    return { me: r.me as string | null, active: r.s.active as boolean, held: r.s.access_held as boolean, applied: r.s.cutoff_applied as boolean };
  };
  const exits = async () => q(db, `select e.employee_id, e.status, e.access_outcome, (select p.employment_status::text from employees p where p.id = e.employee_id) as employment from employment_exits e order by 1, 2`);
  const due = async () => (await exits()).find((x) => x.employee_id === E.due)!;
  const preview = async () => (await as(U.hr, `select jsonb_array_length(hr_exit_impact('${E.back}', current_date - 10)->'leave_after_last_day') as n`))[0]!.n as number;
  const run = async () => (await q(db, "select hr_process_due_exits() as r"))[0]!.r as Row;
  let active: Awaited<ReturnType<typeof snapshot>>;

  /** What must hold in every phase: who is in, who is held, and the shortened booking stays out of the preview. */
  async function protections() {
    expect(await access(U.control)).toEqual({ me: E.control, active: true, held: false, applied: false });
    for (const user of [U.intern, U.back]) expect(await access(user)).toEqual({ me: null, active: false, held: true, applied: false });
    expect((await q(db, `select _hr_account_held('${U.due}') as due, _hr_account_held('${U.back}') as back, _hr_account_held('${U.control}') as control`))[0]).toEqual({ due: true, back: true, control: false });
    expect(await preview()).toBe(0);
    expect((await as(U.control, `select first_name from employees where id = '${E.control}'`)).length).toBe(1);
    await q(db, "select apply_due_employment_changes(); select ic_process_due()"); // the other daily work keeps running
  }

  beforeAll(async () => {
    await db.setupBefore("20270126002500" /* the owner pack is for rows through 111; on newer schemas it stops (hr_exit_open_session_modules) */, { supabaseDefaults: "hosted" });
    await db.applyMigration("20270119000300_employee_private_columns_restrict.sql");
    await agreedCaseForEveryExit(db); // row 108: an exit is recorded from an agreed case; the cases themselves are not under test
    const people: [keyof typeof E, string][] = [["control", "Control"], ["due", "Due"], ["intern", "Intern"], ["back", "Returner"], ["later", "Later"]];
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Pause Test Trading', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@example.test')`).join(", ")};
      update profiles set account_status = 'active';
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO}'), ('${U.sys}', 'sys_admin', null);
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ${people.map(([k, name], i) => `('${E[k]}', '${U[k]}', 'P-${i}', '${CO}', 'AE', '${name}', 'Test', '2024-01-01')`).join(", ")};
      update employees set employment_status = 'terminated', termination_date = current_date - 30 where id = '${E.back}';`);
    await as(U.hr, `select hr_rehire_employee('${E.back}', current_date, 'Back')`); // real rehire: the account was never deactivated, so its review is pending
    // Typed directly (fictional): an exit that has come due and is not applied, an expired undecided internship, and a booking an earlier exit cut short.
    await db.seed(`
      set session_replication_role = replica;
      insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, status, scheduled_by) values ('${E.due}', '${CO}', current_date - 3, now() - interval '2 days', 'Asia/Dubai', 'Resignation', 'scheduled', '${U.hr}');
      update employees set employment_type = 'intern' where id = '${E.intern}';
      insert into internship_terms (employee_id, company_id, version_no, start_date, end_date, paid, schedule, time_zone, access_cutoff_at, status, created_by) values ('${E.intern}', '${CO}', 1, current_date - 90, current_date - 3, false, 'full_time', 'Asia/Dubai', now() - interval '2 days', 'active', '${U.hr}');
      insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, employment_ended_on) values ('${E.back}', 'annual', current_date - 45, current_date + 20, 3, 'approved', current_date - 40);
      set session_replication_role = origin;`);
  }, 400_000);
  afterAll(async () => { await db.teardown(); }, 60_000);

  it("is active at the start: the verifier passes, the preflights do not stop, and resume has nothing to do", async () => {
    expect(await failed(db)).toEqual([]);
    for (const file of PREFLIGHTS) expect(stopped(await preflightAnswers(db, file))).toEqual([]);
    await protections();
    active = await snapshot(db);
    await pack(db, RESUME);
    expect(await snapshot(db)).toEqual(active);
  });

  it("pauses (twice) with every access hold in force, applies nothing and changes no row", async () => {
    await pack(db, PAUSE);
    const paused = await snapshot(db);
    expect(paused.records).toEqual(active.records);
    const names = (lines: string[]) => [...new Set(lines.map((l) => l.match(/employment_exits_recovery_guard|hr_process_due_exits|session_employment_check|hr_request_exit_correction|hr_decide_exit_correction|hr_rehire_employee/)?.[0] ?? l))].sort();
    expect(names([...paused.definitions.filter((l) => !active.definitions.includes(l)), ...active.definitions.filter((l) => !paused.definitions.includes(l))]))
      .toEqual(["employment_exits_recovery_guard", "hr_decide_exit_correction", "hr_process_due_exits", "hr_rehire_employee", "hr_request_exit_correction", "session_employment_check"]);
    const versions = async () => q(db, "select oid::regprocedure::text as f, xmin::text as x from pg_proc where pronamespace = 'public'::regnamespace order by 1");
    const written = await versions();
    await pack(db, PAUSE);
    expect(await versions()).toEqual(written); // not even rewritten
    expect(await snapshot(db)).toEqual(paused);
    expect(await failed(db)).toEqual(["1 PAUSED (Batch 4 exit processing is paused, the access holds are in force; this is not an installed reading)"]);
    for (const file of PREFLIGHTS) expect(stopped(await preflightAnswers(db, file))).toHaveLength(1);

    await protections();
    expect(await access(U.due)).toEqual({ me: null, active: false, held: true, applied: false });
    expect(await run()).toMatchObject({ switched_off: true, effects_applied: 0, access_removed: 0 });
    expect(await due()).toMatchObject({ status: "scheduled", access_outcome: null, employment: "active" });
    await expect(as(U.hr, `select hr_schedule_exit('${E.later}', current_date + 5, null, 'Planned')`)).rejects.toThrow(/switched off at the moment/);
    await expect(as(U.hr, `select hr_rehire_employee('${E.later}', current_date, 'x')`)).rejects.toThrow(/permission denied for function hr_rehire_employee/);
  });

  it("resumes (twice) to exactly the active definitions, permissions, triggers and rows; a further cycle does the same", async () => {
    const reset = await records(db);
    await pack(db, RESUME);
    const after = await snapshot(db);
    expect(after.definitions).toEqual(active.definitions);
    expect(after.records).toEqual(reset);
    await pack(db, RESUME);
    expect(await snapshot(db)).toEqual(after);
    expect(await failed(db)).toEqual([]);
    await pack(db, "set search_path = pg_catalog;\n" + PAUSE); // whatever path the editor's session has
    await pack(db, "set search_path = pg_catalog;\n" + RESUME);
    expect(await snapshot(db)).toEqual(after);
    await protections();
  });

  it("after resume the pending exit is applied once, and a new exit and rehire separate the earlier balance with nothing carried", async () => {
    expect(await run()).toMatchObject({ effects_applied: 1, access_removed: 1 });
    expect(await due()).toMatchObject({ status: "effective", access_outcome: "deactivated", employment: "terminated" });
    const once = await records(db);
    expect(await run()).toMatchObject({ effects_applied: 0, access_removed: 0 });
    expect(await records(db)).toEqual(once);
    await q(db, `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${E.later}', 'annual', current_date - 30, 'accrual', 7, 'manual', '${U.hr}')`);
    await as(U.hr, `select hr_schedule_exit('${E.later}', current_date - 2, null, 'Resignation')`);
    await as(U.hr, `select hr_rehire_employee('${E.later}', current_date, 'Back')`);
    const period = (await q(db, `select balance_separated_at is not null as separated, coalesce(annual_carried_days, 0)::float as carried from employment_periods where employee_id = '${E.later}'`))[0];
    expect(period).toEqual({ separated: true, carried: 0 });
    expect((await q(db, `select coalesce(sum(amount_days), 0)::float as d from leave_ledger where employee_id = '${E.later}'`))[0]!.d).toBe(0);
  });

  it("refuses the older switch-off, a partial pause, drift, a switch-off that removed the holds, and a replayed database, changing nothing", async () => {
    await refuses(db, LEGACY, /only for a database without update 105/);
    const bodyOf = (file: string, name: string) => file.slice(file.indexOf(`create or replace function public.${name}(`), file.indexOf("\n$$;\n", file.indexOf(`create or replace function public.${name}(`)) + 4);
    await db.seed(bodyOf(PAUSE, "hr_process_due_exits"));
    await refuses(db, PAUSE, /differs from the supported state in: public\.hr_process_due_exits/);
    await refuses(db, RESUME, /State found: NOT SUPPORTED/);
    await db.seed(bodyOf(RESUME, "hr_process_due_exits"));
    await db.seed("revoke execute on function public.hr_rehire_employee(uuid, date, text) from authenticated");
    await refuses(db, PAUSE, /differs from the supported state in: public\.hr_rehire_employee/);
    await db.seed("grant execute on function public.hr_rehire_employee(uuid, date, text) to authenticated");
    await db.seed("alter table employees disable trigger employees_exit_guard");
    await refuses(db, PAUSE, /trigger employees_exit_guard/);
    await db.seed("alter table employees enable trigger employees_exit_guard");
    await pack(db, PAUSE);
    await db.seed("alter table employment_exits disable trigger employment_exits_recovery_guard"); // an incomplete pause
    await refuses(db, PAUSE, /differs from the supported state in: the pause insert guard/);
    await refuses(db, RESUME, /differs from the supported state in: the pause insert guard/);
    await db.seed("alter table employment_exits enable trigger employment_exits_recovery_guard");
    await pack(db, RESUME);
    // What an OLD copy of the switch-off file (without today's guard) would do on this schema.
    const a = LEGACY.indexOf("-- Newer schemas:"); const b = LEGACY.indexOf("do $hrb1$", LEGACY.indexOf("end $hrb1$;", a));
    await pack(db, LEGACY.slice(0, a) + LEGACY.slice(b));
    expect((await failed(db))[0]).toBe("1 FAIL: switched off in a way that is not supported on this schema. Stop and escalate");
    await refuses(db, PAUSE, /State found: NOT SUPPORTED/);
    await refuses(db, RESUME, /State found: NOT SUPPORTED/);
    for (const file of PREFLIGHTS) expect(stopped(await preflightAnswers(db, file))).toHaveLength(1);
    await db.applyMigration(R93); // a replay on row 111: a mixed state
    expect((await failed(db)).map((r) => r.split(" ")[0])).toEqual(["1", "24"]);
    await refuses(db, PAUSE, /public\.hr_exit_impact/);
    await refuses(db, RESUME, /State found: NOT SUPPORTED/);
  });
});

describe("Batch 4 pause and resume on schemas that are not through row 111", () => {
  const both = async (db: RlsTestDatabase) => {
    await refuses(db, PAUSE, /every update through 20270126002300/);
    await refuses(db, RESUME, /every update through 20270126002300/);
  };

  it("stops before anything on rows 105 to 107, and at the 108, 109 and 110 boundaries", async () => {
    const db = new RlsTestDatabase();
    try {
      await db.setupBefore(R105, { supabaseDefaults: true });
      await both(db); // before row 105: the older switch-off is the supported one (hr_employment_exit.rls.test.ts)
      await db.applyMigration(R105);
      await both(db);
      await refuses(db, LEGACY, /only for a database without update 105/);
      for (const file of ["20270126001800_attendance_register_history_and_leave_rejection_reason.sql", "20270126001900_sales_file_and_approval_history.sql"]) await db.applyMigration(file);
      await both(db);
      for (const file of R108_TO_111.slice(0, 3)) {
        await db.applyMigration(file);
        await both(db);
        await refuses(db, LEGACY, /only for a database without update 105/);
        expect(await failed(db)).toEqual([]);
      }
      await db.applyMigration(R108_TO_111[3]!);
      await pack(db, PAUSE);
      await pack(db, RESUME);
      expect(await failed(db)).toEqual([]);
    } finally { await db.teardown(); }
  }, 600_000);

  it("a database switched off the older way before row 105 is stopped by the upgrade preflights", async () => {
    const db = new RlsTestDatabase();
    try {
      await db.setupBefore(R105, { supabaseDefaults: true });
      expect(stopped(await preflightAnswers(db, PREFLIGHTS[0]!))).toEqual([]);
      await pack(db, LEGACY);
      expect(stopped(await preflightAnswers(db, PREFLIGHTS[0]!))).toHaveLength(1);
      await both(db);
    } finally { await db.teardown(); }
  }, 300_000);
});
