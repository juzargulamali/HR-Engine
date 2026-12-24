import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { PINNED, pinnedSql } from "../src/fixtures";

// Round 5b (LOCAL): forward reconciliation of row 91 (20270126000300) when the history of the earlier follow-up revision is uncertain, and C's independence. Disposable local databases only.
// "Ledger runner" below emulates the Supabase history table (version is the primary key) with one transaction per file. The real Supabase tooling was NOT run (Unverified).
const DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.join(DIR, "../../..");
const MIGRATIONS = path.join(REPO, "supabase/migrations");
const MINE = "20270126000100_microsoft_file_management.sql";
const FOLLOWUP = "20270126000300_microsoft_file_management_followup.sql";
// Pinned, immutable inputs from packages/rls-tests/fixtures (sha256 asserted; a missing or changed fixture THROWS, nothing is skipped, no Git history or remote branch is read):
// OLD_SQL = the follow-up as it stood at 294990e5 under version 20270126000200; C_SQL = Session C's migration at its head 00f9e0f9.
const C_NAME = PINNED.c.name;
const OLD_SQL = pinnedSql("oldB"), C_SQL = pinnedSql("c");
type Row = Record<string, unknown>;
const rowsOf = (out: unknown): Row[] => ((Array.isArray(out) ? out : [out]) as { rows?: Row[] }[]).flatMap((r) => r.rows ?? []);
const PACK50 = readFileSync(path.join(REPO, "supabase/manual-sql/crm_file_pilot_50_followup_identification_readonly.sql"), "utf8");
const PACK96 = readFileSync(path.join(REPO, "supabase/manual-sql/crm_file_pilot_96_cloud_files_followup_rollback.sql"), "utf8");

describe("the pinned fixtures are present and unchanged (these tests must RUN, not skip)", () => {
  it("the old follow-up revision (294990e5) and Session C's migration (00f9e0f9) are committed fixtures whose sha256 matches", () => {
    expect(OLD_SQL).toContain("microsoft_file_management");
    expect(C_SQL).toContain("approval_decide_internal");
  });
  it("each fixture header names the same sha256 the test pins (drift in either place is caught), and a missing fixture file throws instead of skipping", () => {
    for (const k of ["c", "oldB"] as const) expect(readFileSync(path.join(DIR, "../fixtures", PINNED[k].file), "utf8")).toContain(`Body sha256 (everything after the END line below, byte for byte): ${PINNED[k].sha256}`);
    expect(() => readFileSync(path.join(DIR, "../fixtures", "no_such_fixture.sql"), "utf8")).toThrow();
  });
  it("the fixtures are not migrations: neither is under supabase/migrations", () => {
    // QA2 (G): row 90 may be ABSENT (Session B alone) or be EXACTLY Session C's authentic migration (a combined tree); the old Session B follow-up, a stray fixture copy, a changed C body or a second file under C's version are never acceptable
    const hits = readdirSync(MIGRATIONS).filter((f) => f.endsWith(PINNED.c.file) || f.endsWith(PINNED.oldB.file) || f === C_NAME || f.startsWith("20270126000200"));
    expect(hits.filter((f) => f !== C_NAME)).toEqual([]);                                             // old B, a stray fixture copy, a differently named file under C's version
    expect(hits.length).toBeLessThanOrEqual(1);                                                         // no duplicate version
    for (const f of hits) expect(createHash("sha256").update(readFileSync(path.join(MIGRATIONS, f))).digest("hex"), "C's migration must be byte-identical to the pinned authentic file").toBe(PINNED.c.sha256);
  });
});

describe("row 91 forward reconciliation and C independence", () => {
  let db: RlsTestDatabase;
  const q = async (sql: string) => rowsOf(await db.seed(sql));
  const fp = async () => (await q(`select (select md5(string_agg(p.oid::regprocedure::text || md5(regexp_replace(p.prosrc, '\\s+', ' ', 'g')), ',' order by p.oid::regprocedure::text)) from pg_proc p where p.pronamespace = 'public'::regnamespace) as bodies,
      (select md5(string_agg(p.oid::regprocedure::text || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)) from pg_proc p where p.pronamespace = 'public'::regnamespace) as acl`))[0]! as { bodies: string; acl: string };
  const tableCounts = async () => String((await q(`select string_agg(c.relname || '=' || (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.' || quote_ident(c.relname), false, true, '')))[1]::text, ',' order by c.relname) s from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'`))[0]!.s);
  const historyTable = () => db.seed(`create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)`);
  const hist = async () => (await q(`select version || ':' || coalesce(name, '') as h from supabase_migrations.schema_migrations order by version`)).map((r) => String(r.h));
  // ledger runner: one transaction per file, the version is the primary key (a duplicate version fails and rolls that file back)
  const runLedger = async (version: string, name: string, sql: string) => {
    await db.seed(`begin;\n${sql}\n;\ninsert into supabase_migrations.schema_migrations (version, name) values ('${version}', '${name}');\ncommit;`).catch(async (e) => { await db.seed("rollback").catch(() => undefined); throw e; });
  };
  const pack50 = async () => { const m: Record<string, string> = {}; for (const r of rowsOf(await db.seed(`${PACK50}\nrollback;`))) if (r.check_name) m[String(r.check_name)] = String(r.result); return m; };
  const g = (m: Record<string, string>, k: string) => m[Object.keys(m).find((x) => x.startsWith(k)) as string]!;
  const fresh = async () => { if (db) await db.teardown(); db = new RlsTestDatabase(); await db.setupBefore(MINE, { supabaseDefaults: "hosted" }); await db.applyMigration(MINE); await historyTable(); };
  afterAll(async () => { if (db) await db.teardown(); });

  it("a. applying row 91 twice changes nothing (function bodies, grants, every table row count)", async () => {
    await fresh();
    await db.applyMigration(FOLLOWUP);
    const a = await fp(), n = await tableCounts();
    await db.applyMigration(FOLLOWUP);
    expect(await fp()).toEqual(a);
    expect(await tableCounts()).toBe(n);
    expect(g(await pack50(), "VERDICT Microsoft follow-up")).toMatch(/^complete \(7 of 7/);
  });

  it("b. PREVIOUSLY APPLIED AS 20270126000200 (history row with the follow-up's name, the exact old revision from Git): row 91 through the ledger succeeds, bodies are identical, the old row is untouched, only the server-role grants are tightened", async () => {
    await fresh();
    await db.seed(`insert into supabase_migrations.schema_migrations (version, name) values ('20270126000100', 'microsoft_file_management'), ('20270126000200', 'microsoft_file_management_followup')`);
    await db.seed(OLD_SQL);                                              // the old revision, executed as it was
    const before = await fp(), n = await tableCounts(), oldRows = await hist();
    expect(g(await pack50(), "RECONCILIATION")).toMatch(/^FORWARD: already applied under 20270126000200/);
    await runLedger("20270126000300", "microsoft_file_management_followup", readFileSync(path.join(MIGRATIONS, FOLLOWUP), "utf8"));
    const after = await fp();
    expect(after.bodies).toBe(before.bodies);                             // identical function definitions: a no-op for behaviour
    expect(after.acl).not.toBe(before.acl);                               // the only change: service_role's default execute grants removed (hosted defaults)
    expect(await tableCounts()).toBe(n);
    expect((await hist()).slice(0, 2)).toEqual(oldRows);                  // the old rows are never edited or deleted
    expect(await hist()).toEqual([...oldRows, "20270126000300:microsoft_file_management_followup"]);
    const m = await pack50();
    expect(g(m, "history and objects agree")).toBe("consistent");
    expect(g(m, "ACTION")).toMatch(/^No action\./);
    await runLedger("20270126000300", "x", "select 1").then(() => { throw new Error("should not record twice"); }, (e) => expect(String(e)).toMatch(/duplicate key|schema_migrations_pkey/));
  });

  it("c. applied by hand, NO history row: row 91 is safe, the missing history row is reported by pack 50 and never inserted for the owner", async () => {
    await fresh();
    await db.seed(OLD_SQL);
    await db.seed(`insert into supabase_migrations.schema_migrations (version, name) values ('20270126000100', 'microsoft_file_management')`);
    expect(g(await pack50(), "RECONCILIATION")).toMatch(/^FORWARD: already applied with no history row/);
    const before = await fp();
    await db.applyMigration(FOLLOWUP);
    expect((await fp()).bodies).toBe(before.bodies);
    expect(await hist()).toEqual(["20270126000100:microsoft_file_management"]);   // the migration file itself writes no history
  });

  it("d. previously ROLLED BACK (old revision, then pack 96 on a disposable database): row 91 applies cleanly and the result equals a fresh install", async () => {
    await fresh();
    await db.applyMigration(FOLLOWUP);
    const fresh1 = await fp();
    await fresh();
    await db.seed(OLD_SQL);
    await db.seed(PACK96);                                                // disposable-only rollback trial
    expect(g(await pack50(), "VERDICT Microsoft follow-up")).toMatch(/^absent/);
    await db.applyMigration(FOLLOWUP);
    expect(await fp()).toEqual(fresh1);
  });

  it("e. PARTIAL / CONFLICTING: pack 50 sends it to the reviewer first; row 91 afterwards restores a complete state (idempotent)", async () => {
    await fresh();
    await db.applyMigration(FOLLOWUP);
    const complete = await fp();
    await db.seed("drop function proj_plan_file_choices(uuid)");
    expect(g(await pack50(), "RECONCILIATION")).toMatch(/^REVIEWER: .*partial/);
    await db.applyMigration(FOLLOWUP);
    expect(await fp()).toEqual(complete);
  });

  describe("C independence (Session C's migration as a pinned fixture, never part of B)", () => {
    it("f. unique versions: the candidate has no 20270126000200 file; C's pinned file adds it; every version across B and C is unique", () => {
      const mine = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f !== C_NAME);     // when this runs in a combined tree C's own file may be present
      expect(mine.filter((f) => f.startsWith("20270126000200"))).toEqual([]);
      const union = new Map<string, string>();
      for (const f of [...mine, C_NAME]) { const v = f.split("_")[0]!; if (union.has(v)) expect(union.get(v), `version ${v} must name one file`).toBe(f); union.set(v, f); }
      expect(union.get("20270126000100")).toBe(MINE);
      expect(union.get("20270126000200")).toBe(C_NAME);
      expect(union.get("20270126000300")).toBe(FOLLOWUP);
    });

    it("g. C applies ALONE on a database with neither row 89 nor row 91 (the hosted state), B does not need it, and pack 50 then reads C present, B absent, no conflict", async () => {
      if (db) await db.teardown();
      db = new RlsTestDatabase(); await db.setupBefore(MINE, { supabaseDefaults: "hosted" }); await historyTable();
      await runLedger("20270126000200", "approval_decision_identity", C_SQL);
      const m = await pack50();
      expect(g(m, "VERDICT approval decision identity")).toBe("present");
      expect(g(m, "VERDICT summary")).toMatch(/^B base absent, follow-up absent \(0\/7\), C present/);
      expect(g(m, "CLASSIFICATION")).toBe("CLEAN");
      expect(g(m, "ACTION")).toMatch(/^No current follow-up detected .*NOT historical clearance/);
      expect(g(m, "ACTION")).not.toMatch(/safe to install/);
    });

    it("h. fresh replay of BOTH, through the ledger in file order (89 B, 90 C, 91 B follow-up): all apply, all versions record, and the same final state results when C is applied AFTER row 91", async () => {
      await fresh();
      await runLedger("20270126000100", "microsoft_file_management", "select 1");
      await runLedger("20270126000200", "approval_decision_identity", C_SQL);
      await runLedger("20270126000300", "microsoft_file_management_followup", readFileSync(path.join(MIGRATIONS, FOLLOWUP), "utf8"));
      expect((await hist()).sort()).toEqual(["20270126000100:microsoft_file_management", "20270126000200:approval_decision_identity", "20270126000300:microsoft_file_management_followup"]);
      const orderA = await fp();
      const m = await pack50();
      expect(g(m, "ACTION")).toMatch(/^No action\./);
      expect(g(m, "both packages installed")).toMatch(/records both under different versions/);
      await fresh();
      await db.applyMigration(FOLLOWUP);
      await db.seed(C_SQL);                                              // opposite order
      expect((await fp()).bodies).toBe(orderA.bodies);
    });

    it("i. the OLD duplicate version really cannot be recorded twice (why the follow-up moved): the old revision and C under 20270126000200 collide in the ledger", async () => {
      await fresh();
      await runLedger("20270126000200", "approval_decision_identity", C_SQL);
      await expect(runLedger("20270126000200", "microsoft_file_management_followup", OLD_SQL)).rejects.toThrow(/duplicate key|schema_migrations_pkey/);
    });
  });
});
