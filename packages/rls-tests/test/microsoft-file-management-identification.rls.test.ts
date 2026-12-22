import { Client } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { pinnedSql } from "../src/fixtures";

// Owner pack 50 (read-only identification of the Microsoft follow-up package by its objects and definitions, not by version) on disposable local databases in every state the owner could be in:
// before row 89, row 89 only, row 89 + the follow-up, a history row carrying the OTHER package's name, the approval package (Session C) alone, a partial follow-up, a manual install without a history row,
// an edited definition and wrong privileges. Fictional schema only; no hosted access. The approval package is tested with a stand-in that has Session C's object names (always) and with Session C's migration as a pinned fixture (packages/rls-tests/fixtures, outside supabase/migrations).
const DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.join(DIR, "../../..");
const MINE = "20270126000100_microsoft_file_management.sql";
const FOLLOWUP = "20270126000300_microsoft_file_management_followup.sql";
const PACK = readFileSync(path.join(REPO, "supabase/manual-sql/crm_file_pilot_50_followup_identification_readonly.sql"), "utf8");
const cSql = pinnedSql("c");   // Session C's migration at 00f9e0f9 as a pinned fixture (sha256 asserted; missing or changed = the file fails, nothing is skipped)

// "row 89 base only", built by NAME: every migration before row 89, then row 89, nothing else. (Not "everything that sorts before the follow-up": once the follow-up is row 91 that includes
// Session C's 20270126000200 when it is in the tree, so that fixture would silently be "row 89 + C".)
const row89BaseOnly = async (db: RlsTestDatabase) => { await db.setupBefore(MINE, { supabaseDefaults: true }); await db.applyMigration(MINE); };

type Res = { rows?: Record<string, unknown>[] };
const flat = (out: unknown) => ((Array.isArray(out) ? out : [out]) as Res[]).flatMap((r) => r.rows ?? []);
// the pack runs inside its own READ ONLY transaction; the harness pool needs it closed, and we prove no transaction id was ever assigned
const run = async (db: RlsTestDatabase) => {
  const out = flat(await db.seed(`${PACK}\nselect txid_current_if_assigned() is null as no_xid;\nrollback;`));
  const map: Record<string, string> = {};
  let noXid: unknown;
  for (const r of out) { if ("no_xid" in r) noXid = r.no_xid; else map[String(r.check_name)] = String(r.result); }
  expect(noXid, "the pack must never be assigned a transaction id (it wrote nothing)").toBe(true);
  return map;
};
const get = (m: Record<string, string>, prefix: string) => { const k = Object.keys(m).find((x) => x.startsWith(prefix)); expect(k, prefix).toBeDefined(); return m[k as string]!; };
const verdictB = (m: Record<string, string>) => get(m, "VERDICT Microsoft follow-up").split(" ")[0]!;
const verdictC = (m: Record<string, string>) => get(m, "VERDICT approval decision identity");
const action = (m: Record<string, string>) => get(m, "ACTION");
const history = async (db: RlsTestDatabase, rows: [string, string][]) => {
  await db.seed(`create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text); delete from supabase_migrations.schema_migrations;
    ${rows.map(([v, n]) => `insert into supabase_migrations.schema_migrations (version, name) values ('${v}', '${n}');`).join("\n")}`);
};
// table row counts of every public table, to show the pack changes nothing
const counts = async (db: RlsTestDatabase) => String(flat(await db.seed(`select string_agg(c.relname || '=' || (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.' || quote_ident(c.relname), false, true, '')))[1]::text, ',' order by c.relname) as s
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'`))[0]!.s);
const STOP = /^STOP\./;
// Session C's object names with a minimal body (the pack reads names and call relations only)
const C_STANDIN = `create or replace function approval_decide_internal(p_approval_id uuid, p_decision approval_decision, p_comments text, p_actor uuid, p_origin text) returns void language plpgsql as $$ begin null; end; $$;
  create or replace function decide_leave_approval(p_approval_id uuid, p_decision approval_decision, p_comments text default null) returns void language plpgsql security definer set search_path = public as $$ begin perform approval_decide_internal(p_approval_id, p_decision, p_comments, auth.uid(), 'user'); end; $$;
  create or replace function recovery_route_request(p_request_id uuid) returns uuid language plpgsql security definer set search_path = public as $$ begin perform approval_decide_internal(null, null, null, null, 'automation'); return null; end; $$;`;

describe("pack 50: identification of the Microsoft follow-up by objects (read-only)", () => {
  it("is read-only by construction: its first statement is SET TRANSACTION READ ONLY and contains no write statement outside comments", () => {
    const code = PACK.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n").replace(/'(?:[^']|'')*'/g, "''").toLowerCase();
    expect(code.trimStart().startsWith("set transaction read only;")).toBe(true);
    expect(code).not.toMatch(/\b(begin|start transaction)\b/);   // nothing is opened that would have to be closed
    for (const w of ["insert", "update", "delete", "truncate", "create", "alter", "drop", "grant", "revoke", "execute", "perform", "set_config", "nextval", "copy", "do "]) expect(code, w).not.toMatch(new RegExp(`\\b${w}\\b`));
  });

  describe("state progression on one database", () => {
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await db.setupBefore(MINE, { supabaseDefaults: true }); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("before row 89: absent, row 89 base missing, no history table, nothing blocks", async () => {
      const m = await run(db);
      expect(verdictB(m)).toBe("absent");
      expect(verdictC(m)).toBe("absent");
      expect(get(m, "row 89 base (")).toMatch(/^absent/);
      expect(get(m, "migration history table")).toMatch(/^no/);
      expect(action(m)).not.toMatch(STOP);
    });

    it("row 89 only: absent, 4 restated functions at their old body, 3 new ones absent", async () => {
      await db.applyMigration(MINE);
      const m = await run(db);
      expect(verdictB(m)).toBe("absent");
      expect(get(m, "VERDICT Microsoft follow-up")).toMatch(/0 of 7 objects at the follow-up definition, 4 old body, 3 absent, 0 differing, 0 unrecognised/);
      expect(get(m, "row 89 base (")).toBe("present");
      expect(get(m, "follow-up object public.crm_file_cloud_states")).toBe("old body");
      expect(get(m, "follow-up object public.proj_plan_file_choices")).toBe("absent");
      expect(get(m, "proj_file_usable is NOT relaxed")).toBe("ok");
      expect(action(m)).not.toMatch(STOP);
    });

    it("row 89 only with a history row 20270126000100: still absent and consistent", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"]]);
      const m = await run(db);
      expect(verdictB(m)).toBe("absent");
      expect(get(m, "history and objects agree")).toBe("consistent");
      expect(get(m, "VERDICT history")).toBe("neither present");
      expect(action(m)).not.toMatch(STOP);
    });

    it("the approval package alone (names of Session C's objects) with a history row of its name: C present, Microsoft follow-up absent, consistent, rename not blocked", async () => {
      await db.seed(C_STANDIN);
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "approval_decision_identity"]]);
      const m = await run(db);
      expect(verdictC(m)).toBe("present");
      expect(verdictB(m)).toBe("absent");
      expect(get(m, "history and objects agree")).toBe("consistent");
      expect(action(m)).toMatch(/Session C present/);
      expect(action(m)).not.toMatch(STOP);
    });

    it("the approval package with NO history row (manual install) is reported and a conflicting 20270126000300 history row stops", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"]]);
      let m = await run(db);
      expect(get(m, "history and objects agree")).toMatch(/NO HISTORY ROW for installed approval package/);
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000300", "microsoft_file_management_followup"]]);
      m = await run(db);
      expect(action(m)).toMatch(STOP);
      expect(get(m, "VERDICT history")).toMatch(/20270126000300 PRESENT/);
    });

    it("a 20270126000200 history row with a name that is neither package stops", async () => {
      await history(db, [["20270126000200", "something_else"]]);
      const m = await run(db);
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: a 20270126000200 history row has a name that is neither/);
      expect(action(m)).toMatch(STOP);
    });
  });

  describe("the follow-up installed, and damaged in each way", () => {
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await row89BaseOnly(db); await db.applyMigration(FOLLOWUP); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("complete, no history table (manual install): complete, STOP", async () => {
      const m = await run(db);
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "VERDICT Microsoft follow-up")).toMatch(/7 of 7 objects at the follow-up definition/);
      expect(verdictC(m)).toBe("absent");
      expect(get(m, "history and objects agree")).toMatch(/cannot check/);
      expect(action(m)).toMatch(STOP);
      expect(action(m)).toMatch(/Do NOT install, rename/);
    });

    it("complete with a history table that has no 20270126000200 row: manual install without a history entry is reported, STOP", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"]]);
      const m = await run(db);
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "history and objects agree")).toMatch(/^NO HISTORY ROW for installed Microsoft follow-up/);
      expect(action(m)).toMatch(STOP);
    });

    it("complete with the history row of its own name: consistent, still STOP (applied)", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "microsoft_file_management_followup"]]);
      const m = await run(db);
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "history and objects agree")).toBe("consistent");
      expect(action(m)).toMatch(STOP);
    });

    it("complete but the history row carries the OTHER package's name: mismatch, STOP", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "approval_decision_identity"]]);
      const m = await run(db);
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: history says the approval package is installed, the objects say absent/);
      expect(get(m, "CLASSIFICATION")).toBe("STOP_HISTORY_CONFLICT");
      expect(action(m)).toMatch(STOP);
    });

    it("history written under the renamed version 20270126000300 with its own name is the finished state (consistent, no action); under another name it is a mismatch and STOPs", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000300", "microsoft_file_management_followup"]]);
      let m = await run(db);
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "history and objects agree")).toBe("consistent");
      expect(action(m)).toMatch(/^No action\. The Microsoft follow-up is installed and recorded as row 91/);
      expect(action(m)).not.toMatch(STOP);
      expect(get(m, "RECONCILIATION")).toMatch(/^none needed: row 91 \(20270126000300\) is applied and recorded/);
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000300", "approval_decision_identity"]]);
      m = await run(db);
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: a 20270126000300 history row has a name that is not the Microsoft follow-up/);
      expect(action(m)).toMatch(STOP);
    });

    it("the fingerprints in the pack equal the definitions the migration file installs (the pack and the migration cannot drift apart unnoticed)", async () => {
      const m = await run(db);
      for (const k of Object.keys(m).filter((x) => x.startsWith("follow-up object "))) expect(m[k], k).toBe("follow-up body");
    });

    it("partial: one function removed -> partial; restored by re-applying the migration -> complete", async () => {
      await db.seed("drop function proj_plan_file_choices(uuid)");
      let m = await run(db);
      expect(verdictB(m)).toBe("partial");
      expect(get(m, "follow-up object public.proj_plan_file_choices")).toBe("absent");
      expect(action(m)).toMatch(STOP);
      await db.applyMigration(FOLLOWUP);
      m = await run(db);
      expect(verdictB(m)).toBe("complete");
    });

    it("partial: one restated function back at its KNOWN earlier body (the row 85/89 definition, recognised by its hash) -> partial (old body)", async () => {
      const ref = new RlsTestDatabase(); await row89BaseOnly(ref);
      const old = flat(await ref.seed(`select pg_get_functiondef(to_regprocedure('public.crm_file_cloud_states(uuid)')) as d`))[0]!.d as string;
      await ref.teardown();
      await db.seed(old);
      const m = await run(db);
      expect(verdictB(m)).toBe("partial");
      expect(get(m, "follow-up object public.crm_file_cloud_states")).toBe("old body");
      expect(get(m, "CLASSIFICATION")).toBe("STOP_B_PARTIAL_OR_AMBIGUOUS");
      await db.applyMigration(FOLLOWUP);
    });

    it("an earlier body that is NOT one of the known earlier definitions (hand-edited old body, marker absent) -> UNRECOGNISED, ambiguous, STOP_DEFINITIONS; never counted as an old body", async () => {
      const cur = flat(await db.seed(`select pg_get_functiondef(to_regprocedure('public.crm_file_cloud_states(uuid)')) as d`))[0]!.d as string;
      await db.seed(cur.replace(/v_cloud/g, "v_other"));
      const m = await run(db);
      expect(verdictB(m)).toBe("ambiguous");
      expect(get(m, "follow-up object public.crm_file_cloud_states")).toMatch(/^UNRECOGNISED old body/);
      expect(get(m, "VERDICT Microsoft follow-up")).toMatch(/1 unrecognised\)$/);
      expect(get(m, "CLASSIFICATION")).toBe("STOP_DEFINITIONS");
      expect(action(m)).toMatch(STOP);
      expect(get(m, "RECONCILIATION")).toMatch(/^REVIEWER: /);
      await db.applyMigration(FOLLOWUP);
    });

    it("an edited definition (marker present, different text) -> ambiguous", async () => {
      const def = flat(await db.seed(`select pg_get_functiondef(to_regprocedure('public.proj_file_plan_usable(uuid,uuid)')) as d`))[0]!.d as string;
      await db.seed(def.replace(/AS \$function\$/, "AS $function$ /* edited by hand */"));
      const m = await run(db);
      expect(verdictB(m)).toBe("ambiguous");
      expect(get(m, "follow-up object public.proj_file_plan_usable")).toMatch(/^differing \(marker present/);
      expect(action(m)).toMatch(STOP);
      await db.applyMigration(FOLLOWUP);
      expect(verdictB(await run(db))).toBe("complete");
    });

    it("wrong privileges (internal helper opened to the app role) -> ambiguous; restored -> complete", async () => {
      await db.seed("grant execute on function crm_cloud_observe(uuid, text, text, text, text, bigint, uuid, boolean) to authenticated");
      let m = await run(db);
      expect(get(m, "follow-up object public.crm_cloud_observe")).toBe("differing (follow-up body, privileges differ)");
      expect(verdictB(m)).toBe("ambiguous");
      await db.seed("revoke all on function crm_cloud_observe(uuid, text, text, text, text, bigint, uuid, boolean) from public, anon, authenticated");
      m = await run(db);
      expect(verdictB(m)).toBe("complete");
    });

    it("proj_file_usable relaxed -> reported as CHANGED", async () => {
      const def = flat(await db.seed(`select pg_get_functiondef(to_regprocedure('public.proj_file_usable(uuid,uuid)')) as d`))[0]!.d as string;
      await db.seed(def.replace(/enginious\.cloud_output/g, "enginious.cloudx_output"));
      const m = await run(db);
      expect(get(m, "proj_file_usable is NOT relaxed")).toMatch(/^CHANGED/);
      expect(get(m, "CLASSIFICATION")).toBe("STOP_DEFINITIONS");
    });

    it("writes nothing: table counts identical before and after, a write inside the pack's transaction is refused, and no transaction id is assigned", async () => {
      const before = await counts(db);
      await run(db);
      expect(await counts(db)).toBe(before);
      // the same transaction mode the pack opens refuses a write
      await expect(db.seed(`begin read only; create table pack50_probe (x int); rollback;`)).rejects.toThrow(/read-only transaction/);
      await db.seed("rollback").catch(() => undefined);
      expect(flat(await db.seed(`select to_regclass('public.pack50_probe') is null as gone`))[0]!.gone).toBe(true);
    });
  });

  describe("the real approval package migration (Session C, pinned fixture) and both packages together", () => {
    const real = it;
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await db.setupBefore(MINE, { supabaseDefaults: true }); await db.applyMigration(MINE); await db.seed(cSql); }, 180_000);
    afterAll(async () => { if (db) await db.teardown(); });

    real("Session C's migration applied alone (after row 89): C present, Microsoft follow-up absent, rename not blocked", async () => {
      const m = await run(db);
      expect(verdictC(m)).toBe("present");
      expect(verdictB(m)).toBe("absent");
      expect(action(m)).not.toMatch(STOP);
    });

    real("both installed (the follow-up applied after C): the pack reports both and STOPs", async () => {
      await db.applyMigration(FOLLOWUP);
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "approval_decision_identity"]]);
      const m = await run(db);
      expect(verdictC(m)).toBe("present");
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "both packages installed")).toMatch(/^yes/);
      expect(action(m)).toMatch(STOP);
    });
  });
});

// ===================================================================================================================================================================================================
// ROUND 5b: mirror of the hosted pack-50 result (row 89 base absent, follow-up absent 0/7, Session C absent, migration history table unavailable). What row 89 itself changes (proj_file_usable)
// differs from the follow-up's expectation BEFORE row 89 and must be labelled "expected before row 89 (not a finding)"; it must not push the verdict. An unavailable history table is said plainly.
// ===================================================================================================================================================================================================
describe("pack 50, Round 5b: base absent, 0/7, C absent, history unavailable (the hosted result) and the forward-reconciliation line", () => {
  describe("neither row 89 nor the follow-up, no history table", () => {
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await db.setupBefore(MINE, { supabaseDefaults: true }); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("proj_file_usable differing before row 89 is 'expected before row 89 (not a finding)', never CHANGED", async () => {
      const m = await run(db);
      expect(get(m, "proj_file_usable")).toMatch(/expected before row 89 \(not a finding\)/);
      expect(get(m, "proj_file_usable")).not.toMatch(/CHANGED/);
    });

    it("the summary verdict reads 'B base absent, follow-up absent (0/7), C absent' and says the history is unknown, objects decide", async () => {
      const m = await run(db);
      expect(get(m, "VERDICT summary")).toMatch(/^B base absent, follow-up absent \(0\/7\), C absent; history unknown/);
      expect(get(m, "VERDICT history")).toMatch(/^unknown \(no history table\)/);
      expect(get(m, "migration history table")).toMatch(/objects below decide/);
    });

    it("mirrors the hosted pack 50 output: 0 of 7, THREE old bodies and FOUR absent (crm_file_cloud_states, proj_dp_link_file, proj_dp_os_extras old; the other four absent)", async () => {
      const m = await run(db);
      expect(get(m, "VERDICT Microsoft follow-up")).toBe("absent (0 of 7 objects at the follow-up definition, 3 old body, 4 absent, 0 differing, 0 unrecognised)");
      for (const o of ["crm_file_cloud_states", "proj_dp_link_file", "proj_dp_os_extras"]) expect(get(m, `follow-up object public.${o}`)).toBe("old body");
      for (const o of ["crm_cloud_file_record", "crm_cloud_observe", "proj_file_plan_usable", "proj_plan_file_choices"]) expect(get(m, `follow-up object public.${o}`)).toBe("absent");
    });

    it("proj_file_usable: the recognised pre-89 body is named as such (the enginious.cloud_output marker arrives in row 89); an unexpected body before row 89 is called UNEXPECTED, does not change the follow-up verdict, and STOPs the decision", async () => {
      let m = await run(db);
      expect(get(m, "proj_file_usable")).toMatch(/^recognised pre-row-89 body \(no enginious\.cloud_output marker yet; the marker arrives in row 89\): expected before row 89 \(not a finding\)/);
      const def = flat(await db.seed(`select pg_get_functiondef(to_regprocedure('public.proj_file_usable(uuid,uuid)')) as d`))[0]!.d as string;
      await db.seed(def.replace(/AS \$function\$/, "AS $function$ /* hand edit */"));
      m = await run(db);
      expect(get(m, "proj_file_usable")).toMatch(/^UNEXPECTED: neither the recognised pre-row-89 body nor the row 89 body/);
      expect(get(m, "VERDICT summary")).toMatch(/^B base absent, follow-up absent \(0\/7\), C absent/);
      expect(get(m, "CLASSIFICATION")).toBe("STOP_DEFINITIONS");               // an unrecognised pre-89 guard is a STOP, never "safe to install"
      expect(action(m)).toMatch(STOP);
      expect(action(m)).not.toMatch(/safe to install|No current follow-up/);
      expect(get(m, "RECONCILIATION")).toMatch(/^REVIEWER: /);
      await db.seed(def);
    });

    it("the transaction is closed by the database when the text ends, the last result stays visible, nothing is left open, and a write in the same text is refused", async () => {
      const u = new URL(process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres"); u.pathname = `/${db.dbName}`;
      const c = new Client({ connectionString: u.toString() });
      await c.connect();
      try {
        const res = (await c.query(PACK)) as unknown as { rows: Record<string, unknown>[] }[];
        const last = res[res.length - 1]!;
        expect(last.rows.some((r) => String(r.check_name) === "ACTION")).toBe(true);                       // results retained, nothing after the final select
        const st = (await c.query(`select current_setting('transaction_read_only') as ro, txid_current_if_assigned() is null as no_xid`)).rows[0]!;
        expect(st.ro).toBe("off");                                                                         // no transaction left open, no read-only mode leaked to the connection
        expect(st.no_xid).toBe(true);
        await expect(c.query(`${PACK}\ncreate table pack50_probe2 (x int);`)).rejects.toThrow(/read-only transaction/);
        expect((await c.query(`select to_regclass('public.pack50_probe2') is null as gone`)).rows[0]!.gone).toBe(true);
      } finally { await c.end(); }
    });

    it("the ACTION reports 'no current follow-up detected; history unknown' with the CLEAN-BASELINE order 89 then 91, says it is not historical clearance, and is not a STOP", async () => {
      const m = await run(db);
      expect(get(m, "CLASSIFICATION")).toBe("CLEAN");
      expect(action(m)).not.toMatch(STOP);
      expect(action(m)).toMatch(/^No current follow-up detected \(history table missing, so what was ever run is UNKNOWN\)/);
      expect(action(m)).toMatch(/NOT historical clearance/);
      expect(action(m)).toMatch(/row 89 then row 91, as a CLEAN-BASELINE path/);
      expect(action(m)).not.toMatch(/safe to install/);
      expect(get(m, "RECONCILIATION")).toMatch(/^none needed: install row 89, then \(Session C's row 90 only if that package is also being installed\) row 91.*clean-baseline path.*No current follow-up detected.*not historical clearance/);
      expect(get(m, "VERSION EVIDENCE")).toMatch(/recorded versions UNKNOWN.*neither taken nor free/);
    });

    it("the same result when the history table exists but is unreadable for the caller (unavailable, not 'empty')", async () => {
      await db.seed(`create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
        revoke all on schema supabase_migrations from public, anon; revoke all on supabase_migrations.schema_migrations from public, anon;`);
      const out = flat(await db.seed(`set role anon;\n${PACK}\nreset role;\nrollback;`));
      const m: Record<string, string> = {};
      for (const r of out) if ("check_name" in r) m[String(r.check_name)] = String(r.result);
      expect(get(m, "migration history table")).toMatch(/^exists but is NOT readable for this role \(history is UNKNOWN/);
      expect(get(m, "VERDICT history")).toMatch(/^unknown \(history table not readable/);
      expect(get(m, "VERDICT summary")).toMatch(/history unknown/);
      expect(action(m)).toMatch(/^No current follow-up detected \(history table exists but is not readable for this role, so what was ever run is UNKNOWN\)/);
      expect(get(m, "CLASSIFICATION")).toBe("CLEAN");
      await db.seed("drop schema supabase_migrations cascade");
    });
  });

  describe("after row 89 (row 91 not yet installed)", () => {
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await row89BaseOnly(db); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("B base present, follow-up absent, C absent: ACTION says install row 91 (no rename conflict); proj_file_usable is ok (not relaxed)", async () => {
      const m = await run(db);
      expect(get(m, "VERDICT summary")).toMatch(/^B base present, follow-up absent \(0\/7\), C absent/);
      expect(get(m, "proj_file_usable is NOT relaxed")).toBe("ok");
      expect(action(m)).toMatch(/row 91 after row 89, as a CLEAN-BASELINE path/);
      expect(action(m)).not.toMatch(/safe to install/);
      expect(action(m)).not.toMatch(STOP);
      expect(get(m, "RECONCILIATION")).toMatch(/^none needed: install row 91/);
    });

    it("with row 89 present a changed proj_file_usable is still reported as CHANGED (a real finding)", async () => {
      const def = flat(await db.seed(`select pg_get_functiondef(to_regprocedure('public.proj_file_usable(uuid,uuid)')) as d`))[0]!.d as string;
      await db.seed(def.replace(/enginious\.cloud_output/g, "enginious.cloudx_output"));
      const m = await run(db);
      expect(get(m, "proj_file_usable is NOT relaxed")).toMatch(/^CHANGED/);
      expect(get(m, "CLASSIFICATION")).toBe("STOP_DEFINITIONS");
      expect(action(m)).toMatch(STOP);
      expect(get(m, "RECONCILIATION")).toMatch(/^REVIEWER: /);
      await db.applyMigration(MINE);
    });
  });

  describe("forward reconciliation line for the cases where the objects are already installed (never an edit or a delete of history)", () => {
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await row89BaseOnly(db); await db.applyMigration(FOLLOWUP); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("applied under the OLD version 20270126000200 with its history row, C absent: STOP before a rename; reconcile forward: row 91 is a no-op, the old history row stays", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "microsoft_file_management_followup"]]);
      const m = await run(db);
      expect(action(m)).toMatch(STOP);
      expect(get(m, "VERDICT summary")).toMatch(/^B base present, follow-up complete \(7\/7\), C absent; history: .*20270126000200/);
      expect(get(m, "RECONCILIATION")).toMatch(/^FORWARD: already applied under 20270126000200.*row 91 re-creates identical objects \(no-op for the function bodies; a repeated row 91 may still tighten privileges.*leave the 20270126000200 history row as it is.*Never edit, delete or add a history row/i);
    });

    it("applied by hand (no history row), C absent: forward reconcile; the missing history row is reported, not repaired", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"]]);
      const m = await run(db);
      expect(get(m, "RECONCILIATION")).toMatch(/^FORWARD: already applied with no history row.*row 91 re-creates identical objects \(no-op for the function bodies/i);
    });

    it("no history table at all: objects decide, forward reconcile", async () => {
      await db.seed("drop schema supabase_migrations cascade");
      const m = await run(db);
      expect(get(m, "VERDICT summary")).toMatch(/history unknown/);
      expect(get(m, "RECONCILIATION")).toMatch(/^FORWARD: the follow-up objects are complete \(history table missing.*Recorded versions are unknown, so neither version is described as taken or free/);
    });

    it("forward-reconciled: the old 20270126000200 row kept AND row 91 recorded under 20270126000300: finished, the old row is named as history", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "microsoft_file_management_followup"], ["20270126000300", "microsoft_file_management_followup"]]);
      const m = await run(db);
      expect(get(m, "history and objects agree")).toBe("consistent");
      expect(action(m)).toMatch(/^No action\./);
      expect(get(m, "RECONCILIATION")).toMatch(/the earlier 20270126000200 history row of the same follow-up is kept as history/);
    });

    it("partial follow-up: send to the reviewer; re-applying row 91 is idempotent but may overwrite a hand edit, so it waits for the reviewer", async () => {
      await db.seed("drop function proj_plan_file_choices(uuid)");
      const m = await run(db);
      expect(verdictB(m)).toBe("partial");
      expect(get(m, "RECONCILIATION")).toMatch(/^REVIEWER: .*partial.*row 91 .*idempotent.*only after the reviewer agrees/);
      await db.applyMigration(FOLLOWUP);   // row 91 is idempotent: re-applying restores the complete state
      expect(verdictB(await run(db))).toBe("complete");
    });
    it("both packages installed, C recorded under 20270126000200, the follow-up has no row of its own: different versions, FORWARD (row 91 records under 000300); STOP until the reviewer agrees", async () => {
      await db.seed(C_STANDIN);
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "approval_decision_identity"]]);
      const m = await run(db);
      expect(action(m)).toMatch(STOP);
      expect(get(m, "RECONCILIATION")).toMatch(/^FORWARD: both packages are installed and their versions are different.*approval package's history row stays as it is.*records it under 20270126000300/);
    });

    it("both packages installed and the FOLLOW-UP is the one recorded under 20270126000200 (old version): the single version cannot hold both; a history CONFLICT for the reviewer, nothing is renamed, renumbered or deleted", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "microsoft_file_management_followup"]]);
      const m = await run(db);
      expect(action(m)).toMatch(STOP);
      expect(get(m, "CLASSIFICATION")).toBe("STOP_HISTORY_CONFLICT");
      expect(get(m, "RECONCILIATION")).toMatch(/^REVIEWER: the history and the objects conflict.*Preserve every history row.*does not tell anyone to renumber.*OCCUPIED.*Never edit, delete or add a history row/s);
      expect(get(m, "RECONCILIATION")).not.toMatch(/^OWNER DECISION|take another version|should be renumbered/);
    });

    it("both packages installed and BOTH recorded under their own versions (000200 approval, 000300 follow-up): finished, versions unique, no action", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "approval_decision_identity"], ["20270126000300", "microsoft_file_management_followup"]]);
      const m = await run(db);
      expect(get(m, "history and objects agree")).toBe("consistent");
      expect(get(m, "both packages installed")).toMatch(/records both under different versions/);
      expect(action(m)).toMatch(/^No action\..*approval package \(row 90, 20270126000200\) is present/);
    });

  });
});

// ===================================================================================================================================================================================================
// ROUND 5c: ONE classification. ACTION and RECONCILIATION are two wordings of the 'CLASSIFICATION' code and can never disagree; installation is never inferred from version availability; unrecognised, changed,
// partial, ambiguous or conflicting states STOP (no "safe to install"); a clean result is "no current follow-up detected", with the history stated as unknown/missing/unreadable, and is not historical clearance.
// ===================================================================================================================================================================================================
describe("pack 50, Round 5c: a single classification drives ACTION and RECONCILIATION", () => {
  const code = (m: Record<string, string>) => get(m, "CLASSIFICATION");
  const NO_RENUMBER = /should be renumbered|renumber (Session )?C\b|take another version|move Session C|change Session C's version/i;
  // the invariant checked on EVERY state below
  const agreeing = (m: Record<string, string>) => {
    const stop = code(m).startsWith("STOP");
    expect(action(m).startsWith("STOP.")).toBe(stop);
    expect(/^none needed/.test(get(m, "RECONCILIATION"))).toBe(!stop && /^(CLEAN|COMPLETE_RECORDED)/.test(code(m)));
    if (stop) { expect(get(m, "RECONCILIATION")).toMatch(/^(REVIEWER|FORWARD):/); expect(action(m)).not.toMatch(/safe to install|No current follow-up/); }
    expect(action(m) + get(m, "RECONCILIATION")).not.toMatch(NO_RENUMBER);
    return code(m);
  };

  describe("on a row 89 base", () => {
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await row89BaseOnly(db); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("clean base, follow-up absent, no history table (missing): CLEAN, 'no current follow-up detected', order 'row 91 after row 89 as a CLEAN-BASELINE path', never 'safe to install'", async () => {
      const m = await run(db);
      expect(agreeing(m)).toBe("CLEAN");
      expect(action(m)).toMatch(/^No current follow-up detected \(history table missing, so what was ever run is UNKNOWN\).*not historical clearance|NOT historical clearance/);
      expect(action(m)).toMatch(/There is no need to repeat this identical check/);
    });

    it("C recorded at 20270126000200 and a stale B record at 20270126000300 but B ABSENT: both outputs STOP (history conflict)", async () => {
      await db.seed(C_STANDIN);
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "approval_decision_identity"], ["20270126000300", "microsoft_file_management_followup"]]);
      const m = await run(db);
      expect(agreeing(m)).toBe("STOP_HISTORY_CONFLICT");
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: history says the Microsoft follow-up is installed, the objects say absent/);
      expect(get(m, "RECONCILIATION")).toMatch(/Preserve every history row/);
    });

    it("complete names only: a history name that merely CONTAINS the follow-up's name is not the follow-up (200 and 300), and a name containing C's name is not C", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000300", "microsoft_file_management_followup_copy"]]);
      let m = await run(db);
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: a 20270126000300 history row has a name that is not the Microsoft follow-up/);
      expect(agreeing(m)).toBe("STOP_HISTORY_CONFLICT");
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "x_approval_decision_identity_x"]]);
      m = await run(db);
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: a 20270126000200 history row has a name that is neither package/);
      expect(agreeing(m)).toBe("STOP_HISTORY_CONFLICT");
      await history(db, [["20270126000100", "microsoft_file_management_old"]]);
      m = await run(db);
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: a 20270126000100 history row has a name that is not row 89's/);
      expect(agreeing(m)).toBe("STOP_HISTORY_CONFLICT");
    });

    it("an unrecognised or changed definition never reaches 'safe to install' even when every history row is fine: changed post-89 guard (marker kept, body edited)", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"]]);
      const def = flat(await db.seed(`select pg_get_functiondef(to_regprocedure('public.proj_file_usable(uuid,uuid)')) as d`))[0]!.d as string;
      await db.seed(def.replace(/AS \$function\$/, "AS $function$ /* edited */"));
      const m = await run(db);
      expect(agreeing(m)).toBe("STOP_DEFINITIONS");
      expect(get(m, "proj_file_usable is NOT relaxed")).toMatch(/^CHANGED: the row 89 marker is there but the definition is not the recognised row 89 body/);
      await db.applyMigration(MINE);
      expect(agreeing(await run(db))).toBe("CLEAN");
    });

    it("incomplete base (row 89 partly present): STOP_BASE_INCOMPLETE, never a clean baseline", async () => {
      await db.seed("alter table file_integration_settings drop column cloud_files_enabled cascade");
      const m = await run(db);
      expect(get(m, "row 89 base (")).toMatch(/^incomplete/);
      expect(agreeing(m)).toBe("STOP_BASE_INCOMPLETE");
      expect(get(m, "RECONCILIATION")).toMatch(/only partly present/);
    });
  });

  describe("on a complete follow-up", () => {
    let db: RlsTestDatabase;
    beforeAll(async () => { db = new RlsTestDatabase(); await row89BaseOnly(db); await db.applyMigration(FOLLOWUP); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("OLD B occupies 20270126000200 AND B is recorded at 20270126000300, C absent: complete, but Session C's version is flagged OCCUPIED (outputs, evidence), with no instruction to renumber and every history row kept", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000200", "microsoft_file_management_followup"], ["20270126000300", "microsoft_file_management_followup"]]);
      const m = await run(db);
      expect(agreeing(m)).toBe("COMPLETE_RECORDED_OLD200");
      for (const t of [action(m), get(m, "RECONCILIATION"), get(m, "VERSION EVIDENCE")]) expect(t).toMatch(/OCCUPIED/);
      expect(get(m, "VERSION EVIDENCE")).toMatch(/Session C cannot be recorded under it here/);
      expect(get(m, "RECONCILIATION")).toMatch(/Never edit, delete or add a history row/);
    });

    it("both packages have objects but the history is UNREADABLE (or missing): the recorded versions of both are UNKNOWN, STOP, no renumbering suggested", async () => {
      await db.seed("drop schema if exists supabase_migrations cascade");
      await db.seed(C_STANDIN);
      let m = await run(db);
      expect(agreeing(m)).toBe("STOP_BOTH_INSTALLED");
      expect(get(m, "VERSION EVIDENCE")).toMatch(/^recorded versions UNKNOWN \(history table missing/);
      expect(get(m, "RECONCILIATION")).toMatch(/recorded versions of both are UNKNOWN/);
      expect(get(m, "both packages installed")).toMatch(/recorded versions of both are UNKNOWN/);
      await db.seed(`create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text); revoke all on schema supabase_migrations from public, anon; revoke all on supabase_migrations.schema_migrations from public, anon;`);
      const out = flat(await db.seed(`set role anon;\n${PACK}\nreset role;\nrollback;`));
      m = {};
      for (const r of out) if ("check_name" in r) m[String(r.check_name)] = String(r.result);
      expect(agreeing(m)).toBe("STOP_BOTH_INSTALLED");
      expect(get(m, "VERSION EVIDENCE")).toMatch(/^recorded versions UNKNOWN \(history table exists but is not readable/);
      await db.seed("drop schema supabase_migrations cascade");
    });

    it("the repeated-row-91 wording: every forward case says a repeated row 91 may tighten privileges even when the function bodies are unchanged", async () => {
      const fresh = new RlsTestDatabase(); await row89BaseOnly(fresh); await fresh.applyMigration(FOLLOWUP);
      try {
        await fresh.seed("create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text)");
        for (const rows of [[["20270126000100", "microsoft_file_management"], ["20270126000200", "microsoft_file_management_followup"]], [["20270126000100", "microsoft_file_management"]]] as [string, string][][]) {
          await history(fresh, rows);
          const m = await run(fresh);
          expect(code(m)).toMatch(/^STOP_B_COMPLETE_/);
          expect(get(m, "RECONCILIATION")).toMatch(/a repeated row 91 may still tighten privileges/);
          agreeing(m);
        }
      } finally { await fresh.teardown(); }
    });
  });
});
