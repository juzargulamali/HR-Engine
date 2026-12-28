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
