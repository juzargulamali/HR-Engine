import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// The row 93 read-only owner check, before and after row 108. Row 108 replaces the second-HR carry-forward with "separate first, carry nothing", so check 24
// recognises that complete implementation by what the database holds. A half-installed or contradictory state must still fail. Disposable databases only.
const FILES = ["20270126002000_hr_employment_lifecycle.sql", "20270126002100_hr_internship_terms_and_transitions.sql",
  "20270126002200_hr_internship_payroll_leave_and_balance_figure.sql", "20270126002300_hr_reports_and_payroll_statement_release.sql"];
const R93 = "20270126000500_hr_employment_exit_access_rehire.sql";
const sqlFile = (name: string) => readFileSync(path.resolve(__dirname, "../../../supabase/manual-sql", name), "utf8");
type Json = Record<string, any>;

describe("row 93 verification pack across rows 108 to 111", () => {
  const db = new RlsTestDatabase();
  const run = async (sql: string) => (await db.seed(sql)).rows as Json[];
  /** The pack's one result set: every 'check' row, and check 24 on its own. */
  const verify = async () => {
    const result = (await db.seed(sqlFile("hrb1_r93_20_verify_readonly.sql"))) as unknown as { rows: Json[] } | { rows: Json[] }[];
    const rows = (Array.isArray(result) ? result.find((r) => r.rows.some((x) => x.row_no !== undefined))! : result).rows;
    return { failed: rows.filter((r) => r.kind === "check" && !String(r.status ?? r.result).startsWith("PASS") && !String(r.status ?? r.result).startsWith("SWITCHED")).map((r) => Number(r.row_no)),
      c24: String(rows.find((r) => Number(r.row_no) === 24)!.status ?? rows.find((r) => Number(r.row_no) === 24)!.result) };
  };
  const counts = () => run(`select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and proname = 'lc_separate_old_balance'`);

  beforeAll(async () => { await db.setupBefore(FILES[0]!, { supabaseDefaults: true }); }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("passes on the schema through row 107, and fails there if the second-HR rule is missing", async () => {
    expect(await verify()).toEqual({ failed: [], c24: "PASS" });
    const original = (await run(`select pg_get_functiondef('public.hr_reconcile_period_balance(uuid,text)'::regprocedure) as d`))[0]!.d as string;
    await db.seed(original.replace("A different HR Admin from the one who confirmed the balance must record this reconciliation", "Anyone may record this"));
    expect((await verify()).failed).toEqual([24]);
    await db.seed(original);
    await db.seed(`alter table employment_periods add column balance_separated_at timestamptz`);   // half of row 108: contradictory
    expect((await verify()).c24).toBe("FAIL");
    await db.seed(`alter table employment_periods drop column balance_separated_at`);
    expect((await verify()).failed).toEqual([]);
  }, 240_000);

  it("passes on row 108 and after rows 109 to 111", async () => {
    await db.applyMigration(FILES[0]!);
    expect(await verify()).toEqual({ failed: [], c24: "PASS" });
    for (const f of FILES.slice(1)) await db.applyMigration(f);
    expect(await verify()).toEqual({ failed: [], c24: "PASS" });
    expect((await counts())[0]!.n).toBe(1);
  }, 240_000);

  it("refuses an incomplete or contradictory state, and recovers", async () => {
    const def = (await run(`select pg_get_functiondef('public.hr_reconcile_period_balance(uuid,text)'::regprocedure) as d`))[0]!.d as string;
    // carries days again
    await db.seed(def.replace("annual_carried_days = 0 where id = p.id", "annual_carried_days = 1 where id = p.id"));
    expect((await verify()).failed).toEqual([24]);
    // no longer needs the earlier separation
    await db.seed(def.replace("if p.balance_separated_at is not null then", "if true then"));
    expect((await verify()).failed).toEqual([24]);
    await db.seed(def);
    // a second version of the separation function
    await db.seed(`create function public.lc_separate_old_balance(p uuid) returns jsonb language sql as 'select null::jsonb'`);
    expect((await verify()).failed).toEqual([24]);
    await db.seed(`drop function public.lc_separate_old_balance(uuid)`);
    // the earlier file run again over row 108 puts the old function body back: contradictory until row 108 is run again
    await db.applyMigration(R93);
    expect((await verify()).c24).toBe("FAIL");
    for (const f of FILES) await db.applyMigration(f);
    expect(await verify()).toEqual({ failed: [], c24: "PASS" });
  }, 240_000);

  it("running row 108 again over row 111 leaves one separation function, and the later rows run again after it", async () => {
    await db.applyMigration(FILES[0]!);
    expect((await counts())[0]!.n).toBe(1);
    expect((await verify()).failed).toEqual([]);
    for (const f of FILES.slice(1)) await db.applyMigration(f);
    expect((await counts())[0]!.n).toBe(1);
    expect((await verify()).failed).toEqual([]);
    expect((await run(`select prosrc like '%annual_balance_before%' as kept from pg_proc where oid = 'public.lc_separate_old_balance(uuid,text,numeric)'::regprocedure`))[0]!.kept).toBe(true);
  }, 240_000);
});

// Replaying row 93 over a later schema, and switching row 93 off there. Built with the migrations' own privileges (no blanket test grant).
describe("row 93 on schemas after row 105: replaying it is not safe, switching it off keeps the later rules", () => {
  const run = async (db: RlsTestDatabase, sql: string) => (await db.seed(sql)).rows as Json[];
  const verify = async (db: RlsTestDatabase) => {
    const result = (await db.seed(sqlFile("hrb1_r93_20_verify_readonly.sql"))) as unknown as { rows: Json[] } | { rows: Json[] }[];
    const rows = (Array.isArray(result) ? result.find((r) => r.rows.some((x) => x.row_no !== undefined))! : result).rows;
    return rows.filter((r) => r.kind === "check" && r.result !== "PASS").map((r) => `${r.row_no} ${r.result}`);
  };
  const HR = "00000000-0000-4000-9000-0000000000a1"; const CO = "00000000-0000-4000-9000-0000000000c1"; const EMP = "00000000-0000-4000-9000-0000000000e1";
  /** A rehired person with a booking that the earlier exit cut short (typed directly, fictional). */
  const endedBooking = async (db: RlsTestDatabase) => {
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Replay Test Trading', 'AE', 'AED');
      insert into auth.users (id, email) values ('${HR}', 'replay-hr@example.test'); update profiles set account_status = 'active';
      insert into user_roles (user_id, role, company_id) values ('${HR}', 'hr_admin', '${CO}');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${EMP}', 'RP-1', '${CO}', 'AE', 'Replay', 'Person', '2024-01-01');
      set session_replication_role = replica;
      insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, employment_ended_on) values ('${EMP}', 'annual', current_date - 45, current_date + 20, 3, 'approved', current_date - 40);
      set session_replication_role = origin;`);
  };
  /** How many bookings the exit preview lists after a last day that lies after the booking's effective end. */
  const previewed = async (db: RlsTestDatabase) => db.asUserCommit(HR, async (q) =>
    Number(((await q(`select jsonb_array_length(hr_exit_impact('${EMP}', current_date - 10)->'leave_after_last_day') as n`)).rows as Json[])[0]!.n));
  const definition = async (db: RlsTestDatabase, fn: string) => String((await run(db, `select pg_get_functiondef('${fn}'::regprocedure) as d`))[0]!.d);
  const LATER = ["public.hr_exit_impact(uuid,date)", "public._hr_annual_closing_entry_ids(uuid)", "public.hr_reconcile_period_balance(uuid,text)", "public.leave_requests_period_isolation()"];

  it("through row 107, a replay passes every row 93 check and still puts the older exit preview back", async () => {
    const db = new RlsTestDatabase();
    try {
      await db.setupBefore(FILES[0]!, { supabaseDefaults: true });
      await endedBooking(db);
      expect(await verify(db)).toEqual([]);
      expect(await previewed(db)).toBe(0);
      await db.applyMigration(R93);
      expect(await verify(db)).toEqual([]); // the pack cannot see this
      expect(await previewed(db)).toBe(1);
    } finally { await db.teardown(); }
  }, 300_000);

  it("on the full schema, switching off flags only check 1 and leaves the later rehire and exit rules; running rows 108 to 111 after a replay does not restore row 105", async () => {
    const db = new RlsTestDatabase();
    try {
      await db.setupBefore("99999999", { supabaseDefaults: true });
      await endedBooking(db);
      const before = await Promise.all(LATER.map((f) => definition(db, f)));
      expect(await verify(db)).toEqual([]);
      await db.seed(sqlFile("hrb1_r93_90_forward_recovery.sql"));
      await db.seed(sqlFile("hrb1_r93_90_forward_recovery.sql"));
      expect(await verify(db)).toEqual(["1 SWITCHED OFF (forward recovery is in force; this is not an installed reading)"]);
      expect(await Promise.all(LATER.map((f) => definition(db, f)))).toEqual(before);
      expect(await previewed(db)).toBe(0);
      await expect(db.asUserCommit(HR, async (q) => { await q(`select hr_rehire_employee('${EMP}', current_date, 'Back')`); })).rejects.toThrow(/permission denied for function hr_rehire_employee/);
      // The replay, which the guidance forbids here: check 24 turns green again after rows 108 to 111, and the row 105 preview is still the old one.
      await db.applyMigration(R93);
      expect((await verify(db)).map((r) => r.split(" ")[0])).toEqual(["24"]);
      for (const f of FILES) await db.applyMigration(f);
      expect(await verify(db)).toEqual([]);
      expect(await previewed(db)).toBe(1);
    } finally { await db.teardown(); }
  }, 600_000);
});
