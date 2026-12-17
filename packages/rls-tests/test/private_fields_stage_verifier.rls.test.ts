import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// THE OWNER VERIFIER AGAINST REAL STAGE STATES. supabase/manual-sql/privbd_20_verify_readonly.sql is run UNCHANGED (through seed()) on isolated scratch databases built in each stage state, and the
// assertion is always the VERDICT STRING (the grp 0 / chk 'VERDICT' row's `result`), never an exit code and never a re-implementation of the has_* checks. The emergency / rollback owner packs
// (privbd_90 to privbd_94) are run unchanged too. Every scratch database is created and dropped by this file; the hosted database is never involved. All data is fictional.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "supabase", "migrations");
const GATED_DIR = path.join(REPO_ROOT, "supabase", "gated");
const PACK_DIR = path.join(REPO_ROOT, "supabase", "manual-sql");
const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";

const FILE_A = "20270119000100_employee_private_fields_and_birthdays.sql";
const FILE_B = "20270119000200_employee_private_audit_and_inactive_guard.sql";
const FILE_B2 = "20270119000250_employee_dob_hr_only.sql";
const FILE_B3 = "20270119000260_hr_active_audit_and_edit.sql";
const FILE_C = "20270119000300_employee_private_columns_restrict.sql";
const ACK = "set privbd.confirm_stage_c = 'yes';\n";
const BEYOND_ALL = "99999999999999_after_everything.sql";

const pack = (name: string) => readFileSync(path.join(PACK_DIR, name), "utf8");
const VERIFY = pack("privbd_20_verify_readonly.sql");
const PRESERVE = pack("privbd_05_preservation_check_readonly.sql");
const PREFLIGHT = pack("privbd_00_preflight_readonly.sql");
const fileSql = (f: string) => (f === FILE_C ? ACK + readFileSync(path.join(GATED_DIR, f), "utf8") : readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));

type Row = Record<string, unknown>;
type Verdict = { text: string; kind: string; rows: Row[] };
async function verdict(db: RlsTestDatabase): Promise<Verdict> {
  const r = await db.seed(VERIFY);
  const rows = r.rows as Row[];
  const first = rows[0]!;
  expect(first.grp, "the first row is the verdict row").toBe(0);
  expect(first.chk).toBe("VERDICT");
  const text = String(first.result);
  if (process.env.VERIFIER_LOG) console.log(`VERDICT[${db.dbName.slice(-6)}] ${text}`);
  return { text, kind: text.split(":")[0]!, rows: rows.slice(1) };
}
const expectKind = (v: Verdict, kind: "COMPLETE" | "INTERMEDIATE" | "BROKEN" | "OLD SCHEMA") => expect(v.kind, `verdict was: ${v.text}`).toBe(kind);
const expectInstalled = (v: Verdict, installed: string, next: string) => {
  expectKind(v, "INTERMEDIATE");
  expect(v.text).toContain(`valid stages installed: ${installed}.`);
  expect(v.text).toContain("Privacy is NOT complete");
  expect(v.text).toContain(`next stage: ${next}`);
};
const expectBrokenStage = (v: Verdict, stage: string) => {
  expectKind(v, "BROKEN");
  const m = /stage\(s\) ([A-Z0-9, ]+) only partly installed/.exec(v.text);
  expect(m, `names the partly installed stage(s): ${v.text}`).not.toBeNull();
  expect(m![1]!.split(", "), v.text).toContain(stage);
};

/** Runs SQL on its OWN connection and closes it (the harness pool would be handed back inside an aborted `begin`). Returns the error, or undefined when it succeeded. */
async function runOnFreshClient(db: RlsTestDatabase, sql: string): Promise<(Error & { code?: string }) | undefined> {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.dbName}`;
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(sql);
    return undefined;
  } catch (e) {
    return e as Error & { code?: string };
  } finally {
    await client.end(); // closing the connection rolls an aborted transaction back
  }
}
/** the file with `select 1/0;` injected just before its final commit: an interrupted installation */
const withFailureBeforeCommit = (file: string) => {
  const sql = fileSql(file);
  const at = sql.lastIndexOf("\ncommit;");
  expect(at, `${file}: final commit`).toBeGreaterThan(0);
  return `${sql.slice(0, at)}\nselect 1/0;${sql.slice(at)}`;
};

const mk = () => new RlsTestDatabase();
const old = mk(), chain = mk(), plain = mk(), interrupted = mk(), reversal = mk(), fixtures = mk(), gap = mk();
const all = [old, chain, plain, interrupted, reversal, fixtures, gap];

beforeAll(async () => {
  await Promise.all([
    old.setupBefore(FILE_A, { supabaseDefaults: true }),
    chain.setupBefore(FILE_A, { supabaseDefaults: true }),
    plain.setupBefore(BEYOND_ALL, { supabaseDefaults: true }), // a plain, unrestricted run of EVERY file in supabase/migrations
    interrupted.setupBefore(FILE_B3, { supabaseDefaults: true }), // through B2
    reversal.setupBefore(BEYOND_ALL, { supabaseDefaults: true }),
    (async () => { await fixtures.setupBefore(FILE_C, { supabaseDefaults: true }); await fixtures.applyMigration(FILE_C); })(),
    (async () => { await gap.setupBefore(FILE_A, { supabaseDefaults: true }); await gap.applyMigration(FILE_A); })(),
  ]);
}, 280_000);
afterAll(async () => {
  await Promise.all(all.map((d) => d.teardown().catch(() => undefined)));
});

describe("pack hygiene", () => {
  it("the owner pack privbd_30_stage_c_apply.sql is byte-identical to the gated Stage C file", () => {
    const a = readFileSync(path.join(PACK_DIR, "privbd_30_stage_c_apply.sql"));
    const b = readFileSync(path.join(GATED_DIR, FILE_C));
    expect(a.equals(b)).toBe(true);
  });
  it("the gated Stage C file is NOT inside supabase/migrations, and every other stage file is", () => {
    const names = readdirSync(MIGRATIONS_DIR);
    expect(names).not.toContain(FILE_C);
    expect(names.some((n) => n.includes("employee_private_columns_restrict"))).toBe(false);
    for (const f of [FILE_A, FILE_B, FILE_B2, FILE_B3]) expect(names).toContain(f);
  });
});

describe("(1) old schema and the stage chain A, B, B2, B3, C on one scratch database", () => {
  it("before Stage A: OLD SCHEMA", async () => {
    const v = await verdict(old);
    expectKind(v, "OLD SCHEMA");
    expect(v.text).toContain("none of stages A, B, B2, B3, C is installed");
  });

  it("through A: INTERMEDIATE, naming A, next stage B; the other stages report NOT INSTALLED, never FAIL", async () => {
    await chain.applyMigration(FILE_A);
    const v = await verdict(chain);
    expectInstalled(v, "A", "B");
    expect(v.rows.filter((r) => r.result === "FAIL").map((r) => r.chk)).toEqual([]);
    expect(v.rows.some((r) => String(r.chk).startsWith("stage B:") && r.result === "NOT INSTALLED (B)")).toBe(true);
  });

  it("privbd_90 (safe Stage A rollback) on a database with only A: the verdict goes back to OLD SCHEMA; re-applying A restores INTERMEDIATE A", async () => {
    await chain.seed(pack("privbd_90_rollback.sql"));
    expectKind(await verdict(chain), "OLD SCHEMA");
    await chain.applyMigration(FILE_A);
    expectInstalled(await verdict(chain), "A", "B");
  });

  it("through A+B: INTERMEDIATE, next stage B2", async () => {
    await chain.applyMigration(FILE_B);
    expectInstalled(await verdict(chain), "A + B", "B2");
  });
  it("through A+B+B2: INTERMEDIATE, next stage B3", async () => {
    await chain.applyMigration(FILE_B2);
    expectInstalled(await verdict(chain), "A + B + B2", "B3");
  });
  it("through A+B+B2+B3 (everything in supabase/migrations): INTERMEDIATE, 'Privacy is NOT complete', next stage C", async () => {
    await chain.applyMigration(FILE_B3);
    const v = await verdict(chain);
    expectInstalled(v, "A + B + B2 + B3", "C");
    expect(v.text).not.toContain("emergency reopen");
    expect(v.rows.filter((r) => r.result === "FAIL").map((r) => r.chk)).toEqual([]);
    expect(v.rows.filter((r) => String(r.chk).startsWith("stage C:") && r.result !== "NOT INSTALLED (C)").map((r) => r.chk), "Stage C rows must all say NOT INSTALLED").toEqual([]);
  });
  it("full install: the gated Stage C applied through the gate (applyMigration) gives COMPLETE and every per-check row is OK", async () => {
    await chain.applyMigration(FILE_C);
    const v = await verdict(chain);
    expectKind(v, "COMPLETE");
    expect(v.text).toContain("all stages A, B, B2, B3, C are installed and every check is OK");
    expect(v.rows.length).toBeGreaterThan(20);
    expect(v.rows.filter((r) => r.result !== "OK").map((r) => `${r.chk}=${r.result}`)).toEqual([]);
  });
  it("privbd_90 on a COMPLETE database is REFUSED (Stage C installed) and the verdict stays COMPLETE", async () => {
    const err = await runOnFreshClient(chain, pack("privbd_90_rollback.sql"));
    expect(err, "must be refused").toBeDefined();
    expect(err!.message).toMatch(/Stage C is installed/);
    expectKind(await verdict(chain), "COMPLETE");
  });
  it("the preflight (privbd_00) row 'columns NOT in the Stage C reviewed list' says none on the full schema", async () => {
    const r = await chain.seed(PREFLIGHT);
    const row = (r.rows as Row[]).find((x) => String(x.chk).startsWith("employees columns NOT in the Stage C reviewed list"));
    expect(row, "row present").toBeDefined();
    expect(row!.result).toBe("none");
  });
});

describe("(2) a plain, unrestricted run of every file in supabase/migrations stops before C", () => {
  it("verdict INTERMEDIATE (never COMPLETE) with next stage C: the operational hold works by construction", async () => {
    const v = await verdict(plain);
    expectInstalled(v, "A + B + B2 + B3", "C");
    expect(v.text).not.toMatch(/^COMPLETE/);
    expect(v.rows.filter((r) => r.result === "FAIL").map((r) => r.chk)).toEqual([]);
  });
  it("applyGatedWithoutAck(Stage C) raises the gate error and nothing changes (verdict still INTERMEDIATE through B3)", async () => {
    const err = await plain.applyGatedWithoutAck(FILE_C).then(() => undefined, (e: Error) => e);
    expect(err, "must be rejected").toBeDefined();
    expect(err!.message).toMatch(/Stage C is gated/);
    await plain.seed("rollback"); // harness defect: the pooled connection is handed back inside the aborted transaction (reported)
    expectInstalled(await verdict(plain), "A + B + B2 + B3", "C");
  });
  it("the same unacknowledged file on a fresh connection raises the same gate error with SQLSTATE P0001", async () => {
    const err = await runOnFreshClient(plain, readFileSync(path.join(GATED_DIR, FILE_C), "utf8"));
    expect(err!.code).toBe("P0001");
    expect(err!.message).toMatch(/Stage C is gated/);
    expectInstalled(await verdict(plain), "A + B + B2 + B3", "C");
  });
});

describe("(3) interrupted installations leave nothing partial; recovery; emergency reopen", () => {
  it("through B2 (control): INTERMEDIATE A + B + B2", async () => {
    expectInstalled(await verdict(interrupted), "A + B + B2", "B3");
  });
  it("B3 interrupted (select 1/0 before its commit): division_by_zero, the verdict is still INTERMEDIATE through B2", async () => {
    const err = await runOnFreshClient(interrupted, withFailureBeforeCommit(FILE_B3));
    expect(err?.code).toBe("22012");
    expectInstalled(await verdict(interrupted), "A + B + B2", "B3");
  });
  it("B3 applied normally afterwards: INTERMEDIATE through B3", async () => {
    await interrupted.applyMigration(FILE_B3);
    expectInstalled(await verdict(interrupted), "A + B + B2 + B3", "C");
  });
  it("C interrupted (select 1/0 before its commit): the verdict is still INTERMEDIATE through B3, next stage C (nothing partial)", async () => {
    const err = await runOnFreshClient(interrupted, withFailureBeforeCommit(FILE_C));
    expect(err?.code).toBe("22012");
    expectInstalled(await verdict(interrupted), "A + B + B2 + B3", "C");
  });
  it("recovery re-apply of C from the OWNER PACK privbd_30 (after the acknowledgement): COMPLETE", async () => {
    await interrupted.seed(ACK + pack("privbd_30_stage_c_apply.sql"));
    expectKind(await verdict(interrupted), "COMPLETE");
  });
  it("privbd_92 on a COMPLETE database (B2 and B3 installed) is REFUSED with the dependency message; the verdict is unchanged", async () => {
    const err = await runOnFreshClient(interrupted, pack("privbd_92_stage_b_rollback.sql"));
    expect(err, "must be refused").toBeDefined();
    expect(err!.message).toMatch(/Stage B2, B3 or the settlement-input policies \(20270120000300\) are installed and depend on Stage B/);
    expectKind(await verdict(interrupted), "COMPLETE");
  });
  it("EMERGENCY REOPEN privbd_91 on a COMPLETE database: INTERMEDIATE through B3 with the 'emergency reopen' note; the preservation snapshot is identical", async () => {
    const before = (await interrupted.seed(PRESERVE)).rows;
    await interrupted.seed(pack("privbd_91_emergency_reopen_stage_c.sql"));
    const v = await verdict(interrupted);
    expectInstalled(v, "A + B + B2 + B3", "C");
    expect(v.text).toContain("emergency reopen");
    expect((await interrupted.seed(PRESERVE)).rows).toEqual(before);
  });
  it("default recovery after the reopen (re-apply C through the gate): COMPLETE again, and no 'emergency reopen' note", async () => {
    await interrupted.applyMigration(FILE_C);
    const v = await verdict(interrupted);
    expectKind(v, "COMPLETE");
    expect(v.text).not.toContain("emergency reopen");
  });
});

describe("(4) emergency reversals in reverse order: 94, then 93, then 92", () => {
  const snap = async () => (await reversal.seed(PRESERVE)).rows as Row[];
  beforeAll(async () => {
    await reversal.seed(`
      insert into companies (id, legal_name, country_code, default_currency) values ('00000000-0000-0000-0000-0000000e0a01', 'Reversal Co', 'AE', 'AED');
      insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, personal_email, phone, date_of_birth) values
        ('00000000-0000-0000-0000-0000000e2001', 'RV-01', '00000000-0000-0000-0000-0000000e0a01', 'AE', 'Rev', 'One', '2024-01-01', 'rev.marker@example.invalid', '+000 222 0001', '1991-01-01'),
        ('00000000-0000-0000-0000-0000000e2002', 'RV-02', '00000000-0000-0000-0000-0000000e0a01', 'AE', 'Rev', 'Two', '2024-01-01', null, null, null);
    `);
  }, 60_000);

  it("start: INTERMEDIATE through B3; the preservation snapshot counts two employees", async () => {
    expectInstalled(await verdict(reversal), "A + B + B2 + B3", "C");
    const s = await snap();
    expect(s.find((r) => r.item === "employees rows")!.value).toBe("2");
  });
  it("privbd_92 first (B2 and B3 still installed) is REFUSED; verdict unchanged", async () => {
    const err = await runOnFreshClient(reversal, pack("privbd_92_stage_b_rollback.sql"));
    expect(err!.message).toMatch(/Stage B2, B3 or the settlement-input policies \(20270120000300\) are installed and depend on Stage B/);
    expectInstalled(await verdict(reversal), "A + B + B2 + B3", "C");
  });
  it("privbd_94 (reverse B3): INTERMEDIATE through B2; preservation snapshot identical", async () => {
    const before = await snap();
    await reversal.seed(pack("privbd_94_stage_b3_emergency_rollback.sql"));
    expectInstalled(await verdict(reversal), "A + B + B2", "B3");
    expect(await snap()).toEqual(before);
  });
  it("privbd_92 with only B2 left is still REFUSED (the B2 function exists)", async () => {
    const err = await runOnFreshClient(reversal, pack("privbd_92_stage_b_rollback.sql"));
    expect(err!.message).toMatch(/Stage B2, B3 or the settlement-input policies \(20270120000300\) are installed and depend on Stage B/);
    expectInstalled(await verdict(reversal), "A + B + B2", "B3");
  });
  it("privbd_93 (reverse B2): INTERMEDIATE through B; preservation snapshot identical", async () => {
    const before = await snap();
    await reversal.seed(pack("privbd_93_stage_b2_emergency_rollback.sql"));
    expectInstalled(await verdict(reversal), "A + B", "B2");
    expect(await snap()).toEqual(before);
  });
  it("privbd_92 (reverse B): INTERMEDIATE through A; preservation snapshot identical", async () => {
    const before = await snap();
    // 20270120000300 (settlement policies) depends on Stage B: its own rollback runs first, as the privbd_92 refusal message says.
    await reversal.seed(pack("stab_settleaudit_90_rollback.sql"));
    await reversal.seed(pack("privbd_92_stage_b_rollback.sql"));
    expectInstalled(await verdict(reversal), "A", "B");
    expect(await snap()).toEqual(before);
  });
  it("forward again from A: B, B2, B3 re-applied in order give INTERMEDIATE through B3 (the reversals are recoverable by the default re-apply)", async () => {
    for (const f of [FILE_B, FILE_B2, FILE_B3]) await reversal.applyMigration(f);
    expectInstalled(await verdict(reversal), "A + B + B2 + B3", "C");
  });
});

describe("(5) BROKEN fixtures on a COMPLETE database (each is undone and the verdict returns to COMPLETE)", () => {
  const ALLCOLS_EXCEPT = (col: string, privilege: "insert" | "update") => `
    do $$ declare c text; begin
      select string_agg(quote_ident(column_name), ',') into c from information_schema.columns where table_schema = 'public' and table_name = 'employees' and column_name <> '${col}';
      execute 'grant ${privilege} (' || c || ') on public.employees to authenticated';
    end $$;`;
  const AUDIT_POLICY_WITHOUT_CLAUSE = `
    drop policy if exists audit_log_select_hr on public.audit_log;
    create policy audit_log_select_hr on public.audit_log for select using (
      table_name = any (array['employees', 'compensation_details', 'employment_contracts', 'leave_requests', 'leave_ledger', 'comp_day_ledger', 'approvals',
                              'reimbursement_claims', 'timesheets', 'payroll_export_runs', 'generated_letters'])
      and company_id is not null and public.has_role('hr_admin', company_id));`;

  type Fixture = { name: string; mutate: string; undo: string; check: (v: Verdict) => void };
  const FIXTURES: Fixture[] = [
    { name: "execute on employee_private_fields revoked from authenticated", mutate: "revoke execute on function public.employee_private_fields(uuid) from authenticated",
      undo: "grant execute on function public.employee_private_fields(uuid) to authenticated", check: (v) => expectBrokenStage(v, "A") },
    { name: "execute on the internal function _birthdays_today_for granted to anon", mutate: "grant execute on function public._birthdays_today_for(uuid, timestamptz) to anon",
      undo: "revoke execute on function public._birthdays_today_for(uuid, timestamptz) from anon", check: (v) => expectBrokenStage(v, "A") },
    { name: "Stage C installed, column select on first_name revoked from authenticated", mutate: "revoke select (first_name) on public.employees from authenticated",
      undo: "grant select (first_name) on public.employees to authenticated", check: (v) => expectBrokenStage(v, "C") },
    { name: "Stage C installed, select on the private column phone granted to anon", mutate: "grant select (phone) on public.employees to anon",
      undo: "revoke select (phone) on public.employees from anon", check: (v) => expectBrokenStage(v, "C") },
    { name: "INSERT privilege of the private column date_of_birth removed", mutate: `revoke insert on table public.employees from authenticated; ${ALLCOLS_EXCEPT("date_of_birth", "insert")}`,
      undo: "revoke insert on table public.employees from authenticated; grant insert on table public.employees to authenticated",
      check: (v) => { expectKind(v, "BROKEN"); expect(v.text).toContain("INSERT or UPDATE privilege"); } },
    { name: "UPDATE privilege of the private column phone removed", mutate: `revoke update on table public.employees from authenticated; ${ALLCOLS_EXCEPT("phone", "update")}`,
      undo: "revoke update on table public.employees from authenticated; grant update on table public.employees to authenticated",
      check: (v) => { expectKind(v, "BROKEN"); expect(v.text).toContain("INSERT or UPDATE privilege"); } },
    { name: "trigger employees_dob_hr_only_guard DISABLED", mutate: "alter table public.employees disable trigger employees_dob_hr_only_guard",
      undo: "alter table public.employees enable trigger employees_dob_hr_only_guard", check: (v) => expectBrokenStage(v, "B2") },
    { name: "trigger employees_private_fields_active_guard DISABLED", mutate: "alter table public.employees disable trigger employees_private_fields_active_guard",
      undo: "alter table public.employees enable trigger employees_private_fields_active_guard", check: (v) => expectBrokenStage(v, "B") },
    { name: "policy employees_update_hr recreated WITHOUT the active-account clause", mutate: `drop policy employees_update_hr on public.employees;
      create policy employees_update_hr on public.employees for update using (public.has_role('hr_admin', company_id)) with check (public.has_role('hr_admin', company_id))`,
      undo: fileSql(FILE_B3), check: (v) => expectBrokenStage(v, "B3") },
    { name: "policy employees_insert_hr recreated WITHOUT the active-account clause", mutate: `drop policy employees_insert_hr on public.employees;
      create policy employees_insert_hr on public.employees for insert with check (public.has_role('hr_admin', company_id))`,
      undo: fileSql(FILE_B3), check: (v) => expectBrokenStage(v, "B3") },
    { name: "audit_log_select_hr recreated without the active-account clause", mutate: AUDIT_POLICY_WITHOUT_CLAUSE,
      undo: fileSql(FILE_B3), check: (v) => { expectKind(v, "BROKEN"); expect(v.text).toMatch(/stage\(s\) B, B3 only partly/); } },
    { name: "REGRESSION OF THE SUPPLIED BAD CASE: Stage C installed but B's guard trigger and the audit policy clause removed (the old verifier said YES here)",
      mutate: `drop trigger employees_private_fields_active_guard on public.employees; ${AUDIT_POLICY_WITHOUT_CLAUSE}`,
      undo: `${fileSql(FILE_B)}\n${fileSql(FILE_B3)}`, check: (v) => { expectKind(v, "BROKEN"); expect(v.text).not.toMatch(/COMPLETE|YES/); expect(v.text).toMatch(/stage\(s\) .*B/); } },
    { name: "Stage B removed completely (guard trigger, its function and the audit policy clause) while C, B2 and B3 stay", mutate: `drop trigger employees_private_fields_active_guard on public.employees; drop function public.employees_private_fields_active_guard(); ${AUDIT_POLICY_WITHOUT_CLAUSE}`,
      undo: `${fileSql(FILE_B)}\n${fileSql(FILE_B3)}`, check: (v) => { expectKind(v, "BROKEN"); expect(v.text).not.toMatch(/COMPLETE|YES/); } },
  ];

  it("baseline: the fixtures database is COMPLETE before any mutation", async () => {
    expectKind(await verdict(fixtures), "COMPLETE");
  });

  for (const f of FIXTURES) {
    it(`BROKEN: ${f.name}; undone, COMPLETE again`, async () => {
      await fixtures.seed(f.mutate);
      let v: Verdict;
      try {
        v = await verdict(fixtures);
        f.check(v);
        expect(v.text, "a broken state can never read COMPLETE or INTERMEDIATE").not.toMatch(/^(COMPLETE|INTERMEDIATE)/);
      } finally {
        await fixtures.seed(f.undo);
      }
      expectKind(await verdict(fixtures), "COMPLETE");
    });
  }

  it("the preflight row 'columns NOT in the Stage C reviewed list' says none on this full schema (and names a new column when one is added)", async () => {
    const find = async () => ((await fixtures.seed(PREFLIGHT)).rows as Row[]).find((x) => String(x.chk).startsWith("employees columns NOT in the Stage C reviewed list"))!.result;
    expect(await find()).toBe("none");
    await fixtures.seed("alter table public.employees add column zz_unreviewed text");
    try { expect(await find()).toBe("zz_unreviewed"); } finally { await fixtures.seed("alter table public.employees drop column zz_unreviewed"); }
    expect(await find()).toBe("none");
    expectKind(await verdict(fixtures), "COMPLETE");
  });
});

describe("(6) missing guard on a database that has not got C (through B3), and a later stage without an earlier one", () => {
  it("'missing or rolled-back B': B's guard trigger and the audit policy clause dropped on a copy at through B3 -> BROKEN, not COMPLETE", async () => {
    expectInstalled(await verdict(plain), "A + B + B2 + B3", "C");
    await plain.seed(`drop trigger employees_private_fields_active_guard on public.employees;
      drop policy audit_log_select_hr on public.audit_log;
      create policy audit_log_select_hr on public.audit_log for select using (
        table_name = any (array['employees', 'compensation_details', 'employment_contracts', 'leave_requests', 'leave_ledger', 'comp_day_ledger', 'approvals', 'reimbursement_claims', 'timesheets', 'payroll_export_runs', 'generated_letters'])
        and company_id is not null and public.has_role('hr_admin', company_id));`);
    try {
      const v = await verdict(plain);
      expectKind(v, "BROKEN");
      expect(v.text).not.toMatch(/COMPLETE|YES/);
      expect(v.rows.some((r) => String(r.chk).startsWith("stage B: employees_private_fields_active_guard trigger") && r.result === "NOT INSTALLED (B)")).toBe(true);
    } finally {
      await plain.seed(`${fileSql(FILE_B)}\n${fileSql(FILE_B3)}`);
    }
    expectInstalled(await verdict(plain), "A + B + B2 + B3", "C");
  });
  it("a later stage present without an earlier one: C applied on a database that has only A -> BROKEN 'without'", async () => {
    expectInstalled(await verdict(gap), "A", "B");
    await gap.applyMigration(FILE_C);
    const v = await verdict(gap);
    expectKind(v, "BROKEN");
    expect(v.text).toContain("a later stage is present without an earlier one");
    expect(v.text).toMatch(/C without B/);
  });
});
