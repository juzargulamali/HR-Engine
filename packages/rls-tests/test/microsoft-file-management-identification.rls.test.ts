import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Owner pack 50 (read-only identification of the Microsoft follow-up package by its objects and definitions, not by version) on disposable local databases in every state the owner could be in:
// before row 89, row 89 only, row 89 + the follow-up, a history row carrying the OTHER package's name, the approval package (Session C) alone, a partial follow-up, a manual install without a history row,
// an edited definition and wrong privileges. Fictional schema only; no hosted access. The approval package is tested with a stand-in that has Session C's object names (always) and with Session C's real
// migration file when the draft PR #145 branch is available locally (read with `git show`, never committed or edited here).
const DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.join(DIR, "../../..");
const MINE = "20270126000100_microsoft_file_management.sql";
const FOLLOWUP = "20270126000200_microsoft_file_management_followup.sql";
const PACK = readFileSync(path.join(REPO, "supabase/manual-sql/crm_file_pilot_50_followup_identification_readonly.sql"), "utf8");
const C_REF = "origin/claude/r0a-approval-integrity";
const C_FILE = "supabase/migrations/20270126000200_approval_decision_identity.sql";
let cSql: string | null = null;
try { cSql = execFileSync("git", ["show", `${C_REF}:${C_FILE}`], { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { cSql = null; }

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
  it("is read-only by construction: begins a READ ONLY transaction and contains no write statement outside comments", () => {
    const code = PACK.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n").replace(/'(?:[^']|'')*'/g, "''").toLowerCase();
    expect(code.trimStart().startsWith("begin read only;")).toBe(true);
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
      expect(get(m, "row 89 base present")).toMatch(/^no/);
      expect(get(m, "migration history table")).toMatch(/^no/);
      expect(action(m)).not.toMatch(STOP);
    });

    it("row 89 only: absent, 4 restated functions at their old body, 3 new ones absent", async () => {
      await db.applyMigration(MINE);
      const m = await run(db);
      expect(verdictB(m)).toBe("absent");
      expect(get(m, "VERDICT Microsoft follow-up")).toMatch(/0 of 7 objects at the follow-up definition, 4 old body, 3 absent, 0 differing/);
      expect(get(m, "row 89 base present")).toBe("yes");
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
      expect(action(m)).toMatch(/approval package is present/);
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
    beforeAll(async () => { db = new RlsTestDatabase(); await db.setupBefore(FOLLOWUP, { supabaseDefaults: true }); await db.applyMigration(FOLLOWUP); }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("complete, no history table (manual install): complete, STOP", async () => {
      const m = await run(db);
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "VERDICT Microsoft follow-up")).toMatch(/7 of 7 objects at the follow-up definition/);
      expect(verdictC(m)).toBe("absent");
      expect(get(m, "history and objects agree")).toMatch(/cannot check/);
      expect(action(m)).toMatch(STOP);
      expect(action(m)).toMatch(/Do NOT rename/);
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
      expect(get(m, "history and objects agree")).toMatch(/^MISMATCH: history names the approval package but Microsoft follow-up objects are installed/);
      expect(action(m)).toMatch(STOP);
    });

    it("history written under a renamed version 20270126000300 with its own name is recognised too (consistent, still STOP); under another name it is a mismatch", async () => {
      await history(db, [["20270126000100", "microsoft_file_management"], ["20270126000300", "microsoft_file_management_followup"]]);
      let m = await run(db);
      expect(verdictB(m)).toBe("complete");
      expect(get(m, "history and objects agree")).toBe("consistent");
      expect(action(m)).toMatch(STOP);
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

    it("partial: one restated function back at its row 59 / 85 / 89 body -> partial (old body)", async () => {
      const old = flat(await db.seed(`select pg_get_functiondef(to_regprocedure('public.crm_file_cloud_states(uuid)')) as d`))[0]!.d as string;
      await db.seed(old.replace(/v_cloud/g, "v_other"));
      const m = await run(db);
      expect(verdictB(m)).toBe("partial");
      expect(get(m, "follow-up object public.crm_file_cloud_states")).toBe("old body");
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
      expect(get(await run(db), "proj_file_usable is NOT relaxed")).toBe("CHANGED");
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

  describe("the real approval package migration (Session C, read with git show) and both packages together", () => {
    const real = cSql ? it : it.skip;
    let db: RlsTestDatabase;
    beforeAll(async () => { if (!cSql) return; db = new RlsTestDatabase(); await db.setupBefore(MINE, { supabaseDefaults: true }); await db.applyMigration(MINE); await db.seed(cSql); }, 180_000);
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
