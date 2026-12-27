import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { createHash } from "node:crypto";
import { PINNED, pinnedSql } from "../src/fixtures";

// Row 92 (20270126000400): effective rights under the HOSTED DEFAULT PRIVILEGES, owner packs fm1_/fm2_ (preflight, preservation, verify, settings, switch-off, rollback refusal), idempotence,
// "row 92 restates nothing" (every function of rows 1 to 91 is byte-identical before and after), and B alone versus B + the pinned Session C migration. Fictional data; disposable database.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.join(DIR, "../../..");
const SQL = (n: string) => readFileSync(path.join(REPO, "supabase/manual-sql", n), "utf8");
const MINE = "20270126000400_microsoft_folder_lifecycle_and_file_accountability.sql";
const ROW91 = "20270126000300_microsoft_file_management_followup.sql";
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const rowsOf = (out: unknown): Row[] => ((Array.isArray(out) ? out : [out]) as { rows?: Row[] }[]).flatMap((r) => r.rows ?? []);
const intentOf = (sql: string) => [...sql.matchAll(/^\s*\('(public\.[^']+)', '([a-z0-9_]+)', (true|false), (true|false)\)/gm)].map((m) => ({ sig: m[1]!, name: m[2]!, app: m[3] === "true", server: m[4] === "true" }));
const INTENT1 = intentOf(SQL("fm1_20_verify_readonly.sql")), INTENT2 = intentOf(SQL("fm2_20_verify_readonly.sql"));
const ALL_INTENT = [...INTENT1, ...INTENT2];
const CO = randomUUID();
const fns = `select md5(string_agg(p.oid::regprocedure::text || pg_get_functiondef(p.oid), E'\\n' order by p.oid::regprocedure::text)) h, count(*)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.proname not like 'fm1\\_%' and p.proname not like 'fm2\\_%' and p.proname <> 'fm_audit_frozen'`;

describe("row 92: privileges, owner packs, idempotence, nothing restated", () => {
  const db = new RlsTestDatabase();
  const q = async (sql: string) => rowsOf(await db.seed(sql));
  const can = async (role: string, sig: string) => (await q(`select has_function_privilege('${role}', '${sig}', 'execute') as r`))[0]!.r as boolean;
  let before: Row, preflightBefore: Row[], preserveBefore: Row[];

  beforeAll(async () => {
    await db.setupBefore(MINE, { supabaseDefaults: "hosted" });
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Grants LLC', 'AE', 'AED');
      insert into file_integration_settings (company_id, microsoft_enabled, cloud_files_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, true, 't', 's', 'd', 'wr', 'pr')`);
    before = (await q(fns))[0]!;
    preflightBefore = await q(SQL("fm1_00_preflight_readonly.sql"));
    preserveBefore = await q(SQL("fm1_05_preservation_check_readonly.sql"));
    await db.applyMigration(MINE);
  }, 180_000);
  afterAll(async () => db.teardown());

  it("P0. before installation the preflight says ok (not installed) and names no stop; the migration then applies (twice: idempotent) and the intent lists are complete", async () => {
    const pf = Object.fromEntries(preflightBefore.map((r) => [r.check_name, r.result]));
    expect(pf["earlier migrations present (rows 82 to 86, 89 and 91)"]).toBe("ok");
    expect(pf["this migration is not installed yet"]).toBe("ok (not installed)");
    expect(pf["no foreign object already uses the fm1_ name prefix"]).toBe("ok");
    await db.applyMigration(MINE);                                                                // twice
    const names = (await q(`select p.oid::regprocedure::text sig from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\\_%' or p.proname like 'fm2\\_%' or p.proname = 'fm_audit_frozen')`)).map((r) => r.sig.replace(/"/g, ""));
    expect(names.sort()).toEqual(ALL_INTENT.map((f) => f.sig.replace("public.", "")).sort());
    expect(INTENT1.length).toBeGreaterThan(30); expect(INTENT2.length).toBeGreaterThan(20);
  });

  it("P1. effective function rights equal the intent for anon, authenticated and service_role; no PUBLIC grant; owner-only and internal functions are runnable by nobody but their owner", async () => {
    const wrong: string[] = [];
    for (const f of ALL_INTENT) for (const [role, want] of [["anon", false], ["authenticated", f.app], ["service_role", f.server]] as const) if ((await can(role, f.sig)) !== want) wrong.push(`${f.name}:${role}`);
    expect(wrong).toEqual([]);
    expect((await q(`select count(*)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\\_%' or p.proname like 'fm2\\_%') and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)`))[0]!.n).toBe(0);
    for (const n of ["fm1_settings_set", "fm1_boundary_attest", "fm1_boundary_clear", "fm2_settings_set", "fm1_audit_write", "fm2_audit_write"]) {
      const f = ALL_INTENT.find((x) => x.name === n)!;
      expect(f.app || f.server, n).toBe(false);
    }
    expect(ALL_INTENT.filter((f) => f.server).every((f) => !f.app)).toBe(true);                    // a function is either the server's or the app's, never both
  });

  it("P2. no table or sequence privilege for any application or server role under the hosted defaults (every read and write is a function)", async () => {
    const tables = ["fm1_settings", "fm2_settings", "fm1_branches", "fm1_job_containers", "fm1_transitions", "fm1_activation_folders", "fm1_audit", "fm2_items", "fm2_audit"];
    for (const t of tables) for (const role of ["anon", "authenticated", "service_role"]) for (const priv of ["select", "insert", "update", "delete", "truncate", "references", "trigger"]) {
      expect((await q(`select has_table_privilege('${role}', 'public.${t}', '${priv}') r`))[0]!.r, `${t} ${role} ${priv}`).toBe(false);
    }
    for (const role of ["anon", "authenticated", "service_role"]) for (const s of ["fm1_audit_id_seq", "fm2_audit_id_seq"]) expect((await q(`select has_sequence_privilege('${role}', 'public.${s}', 'usage') r`))[0]!.r).toBe(false);
    expect((await q(`select count(*)::int n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like 'fm_\\_%' escape '\\' and c.relkind = 'r' and not c.relrowsecurity`))[0]!.n).toBe(0);
    expect((await q(`select count(*)::int n from pg_class c where c.relnamespace = 'public'::regnamespace and (c.relname like 'fm1\\_%' or c.relname like 'fm2\\_%') and c.relkind = 'r' and not c.relrowsecurity`))[0]!.n).toBe(0);
    expect((await q(`select count(*)::int n from pg_policies where tablename like 'fm1\\_%' or tablename like 'fm2\\_%'`))[0]!.n).toBe(0);
  });

  it("P3. row 92 restates NO earlier function: every other function of the database is byte-identical before and after it", async () => {
    const after = (await q(fns))[0]!;
    expect(after.n).toBe(before.n);
    expect(after.h).toBe(before.h);
  });

  it("P4. the verify packs (fm1_20, fm2_20) say ok on every row; the preservation pack is identical before and after installation", async () => {
    for (const p of ["fm1_20_verify_readonly.sql", "fm2_20_verify_readonly.sql"]) {
      const out = await q(SQL(p));
      expect(out.length, p).toBeGreaterThan(10);
      expect(out.filter((r) => r.result !== "ok"), p).toEqual([]);
    }
    expect(await q(SQL("fm1_05_preservation_check_readonly.sql"))).toEqual(preserveBefore);
    const pf = Object.fromEntries((await q(SQL("fm2_00_preflight_readonly.sql"))).map((r) => [r.check_name, r.result]));
    expect(String(pf["this migration is not installed yet"])).toMatch(/already installed/);        // run after installation it says so
  });

  it("P5. the verify pack catches a wrong grant, a missing audit freeze and a foreign object", async () => {
    await db.seed(`grant execute on function fm1_settings_set(uuid, boolean, boolean) to service_role`);
    expect((await q(SQL("fm1_20_verify_readonly.sql"))).filter((r) => r.result !== "ok").map((r) => r.check_name)).toEqual(["service_role can run exactly the server functions (never an owner-only, internal or user function)"]);
    await db.seed(`revoke execute on function fm1_settings_set(uuid, boolean, boolean) from service_role; grant select on table fm1_audit to authenticated; create function fm1_foreign() returns int language sql as 'select 1'`);
    const bad = (await q(SQL("fm1_20_verify_readonly.sql"))).filter((r) => r.result !== "ok").map((r) => r.check_name);
    expect(bad).toEqual(expect.arrayContaining(["no table privilege for anon, authenticated or service_role (every read and write goes through a function)", "no function named fm1_ exists that is not on the list (a foreign or renamed object)"]));
    await db.seed(`revoke select on table fm1_audit from authenticated; drop function fm1_foreign()`);
    expect((await q(SQL("fm1_20_verify_readonly.sql"))).filter((r) => r.result !== "ok")).toEqual([]);
  });

  it("P6. the owner settings pack: refuses on a bad company, a missing prerequisite and an unattested move switch; switches only what it names; boundary attestation records the approved site", async () => {
    const edit = (sql: string, key: string, val: string) => sql.replace(`:= '<${key}>';`, `:= '${val}';`);   // the owner edits only the value lines
    const run = (action: string, extra: Record<string, string> = {}) => {
      let sql = SQL("fm1_30_settings_and_boundary.sql");
      for (const [k, v] of [["COMPANY_ID", extra.company ?? CO], ["ACTION", action], ["ATTESTED_BY", extra.by ?? "Fictional Owner"], ["NOTE", "checked by hand"]] as const) sql = edit(sql, k, v);
      return db.seed(sql.replace("where s.company_id::text = '<COMPANY_ID>'", `where s.company_id::text = '${extra.company ?? CO}'`));
    };
    await expect(run("FM1_ON", { company: "not-a-uuid" })).rejects.toThrow(/put the company id/);
    await expect(run("BOGUS")).rejects.toThrow(/must be one of/);
    await db.seed(`update file_integration_settings set cloud_files_enabled = false where company_id = '${CO}'`);
    await expect(run("FM1_ON")).rejects.toThrow(/Microsoft and cloud files must be ON/);
    await db.seed(`update file_integration_settings set cloud_files_enabled = true where company_id = '${CO}'`);
    await expect(run("MOVES_ON")).rejects.toThrow(/not ON for this company/);
    await run("FM1_ON");
    await expect(run("MOVES_ON")).rejects.toThrow(/no valid access-boundary attestation/);
    await run("BOUNDARY_ATTEST");
    await run("MOVES_ON");
    expect((await q(`select fm1_enabled, moves_enabled, public.fm1_boundary_valid(company_id) v from fm1_settings`))[0]).toMatchObject({ fm1_enabled: true, moves_enabled: true, v: true });
    await db.seed(`update file_integration_settings set site_ref = 'other-site' where company_id = '${CO}'`);
    expect((await q(`select public.fm1_boundary_valid('${CO}') v`))[0]!.v).toBe(false);          // the attestation dies when the approved site changes
    await db.seed(`update file_integration_settings set site_ref = 's' where company_id = '${CO}'`);
    await run("BOUNDARY_CLEAR"); await run("MOVES_OFF");
    expect((await q(`select moves_enabled, fm1_enabled from fm1_settings`))[0]).toMatchObject({ moves_enabled: false, fm1_enabled: true });
    const f2 = (on: string) => db.seed(edit(edit(SQL("fm2_30_settings.sql"), "COMPANY_ID", CO), "ON_or_OFF", on).replace("where company_id::text = '<COMPANY_ID>'", `where company_id::text = '${CO}'`));
    await expect(f2("MAYBE")).rejects.toThrow(/must be ON or OFF/);
    await f2("ON");
    expect((await q(`select fm2_enabled from fm2_settings`))[0]!.fm2_enabled).toBe(true);
    expect((await q(`select count(*)::int n from fm1_audit where event in ('settings_changed', 'boundary_attested', 'boundary_cleared')`))[0]!.n).toBeGreaterThanOrEqual(6);
  });

  it("P7. switch-off packs turn everything off and keep every row; the rollback pack REFUSES (it names the rows), forward recovery text is in both; the FM2 rollback pack always refuses and changes nothing", async () => {
    await db.seed(SQL("fm1_48_switch_off.sql")); await db.seed(SQL("fm2_48_switch_off.sql")); await db.seed(SQL("fm1_48_switch_off.sql"));     // repeat-safe
    expect((await q(`select count(*) filter (where fm1_enabled or moves_enabled)::int a, count(*)::int n from fm1_settings`))[0]).toEqual({ a: 0, n: 1 });
    expect((await q(`select count(*) filter (where fm2_enabled)::int a from fm2_settings`))[0]!.a).toBe(0);
    await expect(db.seed(SQL("fm1_90_rollback.sql"))).rejects.toThrow(/REFUSED: rolling back would destroy records or evidence:.*fm1_audit holds/s);
    expect((await q(`select count(*)::int n from fm1_settings`))[0]!.n).toBe(1);                    // nothing deleted
    const refusal = await q(SQL("fm2_90_rollback_refusal.sql"));
    expect(refusal[0]!.result).toMatch(/^REFUSED/);
    expect(SQL("fm1_90_rollback.sql")).toMatch(/FORWARD RECOVERY/); expect(SQL("fm1_48_switch_off.sql")).toMatch(/Recovery is FORWARD/);
  });

  it("P8. on a CLEAN second database the rollback pack removes exactly the row 92 objects and nothing of rows 89 and 91; reinstalling gives the same function set and the verify pack is all ok", async () => {
    const db2 = new RlsTestDatabase();
    try {
      await db2.setupBefore(MINE, { supabaseDefaults: "hosted" });
      await db2.applyMigration(MINE);
      const q2 = async (sql: string) => rowsOf(await db2.seed(sql));
      const sigs = async () => (await q2(`select string_agg(p.oid::regprocedure::text, ',' order by p.oid::regprocedure::text) s from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not like 'fm1\\_%' and p.proname not like 'fm2\\_%' and p.proname <> 'fm_audit_frozen'`))[0]!.s as string;
      const others = await sigs();
      const mine = async () => (await q2(`select count(*)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\\_%' or p.proname like 'fm2\\_%')`))[0]!.n as number;
      const n = await mine();
      expect(n).toBeGreaterThan(50);
      await db2.seed(SQL("fm1_90_rollback.sql"));
      expect(await mine()).toBe(0);
      expect((await q2(`select count(*)::int n from pg_class where relnamespace = 'public'::regnamespace and (relname like 'fm1\\_%' or relname like 'fm2\\_%')`))[0]!.n).toBe(0);
      expect(await sigs()).toBe(others);
      await db2.applyMigration(MINE);
      expect(await mine()).toBe(n);
      expect((await q2(SQL("fm1_20_verify_readonly.sql"))).filter((r) => r.result !== "ok")).toEqual([]);
    } finally { await db2.teardown(); }
  });
});

describe("row 92 with Session C's pinned migration (row 90) and without it", () => {
  it("C1. versions are unique across the tree, B 89/91/92 and C 90 are distinct, and B alone and B + C both apply with the same verify result and identical effective rights", async () => {
    const versions = readdirSync(path.join(REPO, "supabase/migrations")).map((f) => f.split("_")[0]!);
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual(expect.arrayContaining(["20270126000100", "20270126000300", "20270126000400"]));
    // QA2 (G): C's slot is either empty (Session B alone) or holds exactly Session C's authentic migration (a combined tree); anything else under that version is wrong
    const slot = readdirSync(path.join(REPO, "supabase/migrations")).filter((f) => f.startsWith("20270126000200"));
    expect(slot.length).toBeLessThanOrEqual(1);
    for (const f of slot) {
      expect(f).toBe(PINNED.c.name);
      expect(createHash("sha256").update(readFileSync(path.join(REPO, "supabase/migrations", f))).digest("hex")).toBe(PINNED.c.sha256);
    }
    const rights: Record<string, string[]> = {};
    for (const withC of [false, true]) {
      const d = new RlsTestDatabase();
      try {
        await d.setupBefore(withC ? ROW91 : MINE, { supabaseDefaults: "hosted" });
        // in a combined tree (C's authentic file sits in the migration directory) setupBefore has ALREADY applied it, so it is never applied twice
        if (withC) { if (slot.length === 0) await d.seed(pinnedSql("c")); await d.applyMigration(ROW91); await d.applyMigration(MINE); } else await d.applyMigration(MINE);
        const r = async (sql: string) => rowsOf(await d.seed(sql));
        expect((await r(SQL("fm1_20_verify_readonly.sql"))).filter((x) => x.result !== "ok"), `fm1 verify withC=${withC}`).toEqual([]);
        expect((await r(SQL("fm2_20_verify_readonly.sql"))).filter((x) => x.result !== "ok"), `fm2 verify withC=${withC}`).toEqual([]);
        rights[String(withC)] = (await r(`select p.proname || ':' || has_function_privilege('anon', p.oid, 'execute') || has_function_privilege('authenticated', p.oid, 'execute') || has_function_privilege('service_role', p.oid, 'execute') x from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\\_%' or p.proname like 'fm2\\_%') order by 1`)).map((x) => x.x);
        // C's functions and row 92's functions are disjoint, and row 92 restates none of C's or B's
        if (withC) {
          const cNames = [...pinnedSql("c").matchAll(/create or replace function\s+(?:public\.)?([a-z0-9_]+)/gi)].map((m) => m[1]!.toLowerCase());
          expect(cNames.filter((n) => n.startsWith("fm1_") || n.startsWith("fm2_"))).toEqual([]);
          const mine = [...readFileSync(path.join(REPO, "supabase/migrations", MINE), "utf8").matchAll(/create or replace function\s+([a-z0-9_]+)/gi)].map((m) => m[1]!.toLowerCase());
          expect(mine.filter((n) => cNames.includes(n))).toEqual([]);
        }
      } finally { await d.teardown(); }
    }
    expect(rights["true"]).toEqual(rights["false"]);
  });
});

// ===== Row 103 (LOCAL PROPOSAL, 20270126001500): the FM1 verify pack and the FM1 rollback pack must know the one added function. Disposable database, hosted default privileges, fictional data.
const R103 = "20270126001500_job_folder_review_flag_guard.sql";
const R102 = "20270126001400_microsoft_only_file_storage.sql";
const R103_FN = "fm1_container_flag_observed(uuid,uuid,text,integer,text,text,text)";
const R103_NAME = "row 103 (local proposal, optional): ";
const R103_PARTLY = R103_NAME + "partly installed or altered";
const UNLISTED = "no function named fm1_ exists that is not on the list (a foreign or renamed object)";
const MIG = (n: string) => readFileSync(path.join(REPO, "supabase/migrations", n), "utf8");
const nonOk = (rows: Row[]) => rows.filter((r) => r.result !== "ok").map((r) => ({ name: String(r.check_name), result: String(r.result) }));
const checkNames = (rows: Row[]) => rows.map((r) => String(r.check_name));
// the exact text of one row 92 function (used to put a row 92 body back, which is what an incomplete row 103 looks like)
const r92Fn = (fn: string) => { const src = MIG(MINE); const i = src.indexOf(`create or replace function ${fn}(`); if (i < 0) throw new Error(`row 92 text for ${fn} not found`); const open = src.indexOf("$$", i) + 2; return src.slice(i, src.indexOf("$$;", open) + 3); };

describe("row 103 (local proposal): verify pack and rollback pack", () => {
  const db = new RlsTestDatabase();
  const q = async (sql: string) => rowsOf(await db.seed(sql));
  const verify = () => q(SQL("fm1_20_verify_readonly.sql"));
  const fm1Funcs = async () => (await q(`select p.oid::regprocedure::text || md5(p.prosrc) || coalesce(p.proacl::text, '') s from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'fm1\\_%' order by 1`)).map((r) => String(r.s));
  let v0: Row[], funcsBefore: string[], preserve0: Row[];

  beforeAll(async () => {
    await db.setupBefore(MINE, { supabaseDefaults: "hosted" });   // the valid predecessor: every row before 92, then row 92 only (rows 93 to 102 are NOT present)
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Row103 LLC', 'AE', 'AED');
      insert into file_integration_settings (company_id, microsoft_enabled, cloud_files_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, true, 't', 's', 'd', 'wr', 'pr')`);
    await db.applyMigration(MINE);
    v0 = await verify(); funcsBefore = await fm1Funcs(); preserve0 = await q(SQL("fm1_05_preservation_check_readonly.sql"));
  }, 240_000);
  afterAll(async () => db.teardown());

  it("V1. same valid predecessor before and after: the unchanged verifier is all ok on row 92 alone (row 103 named 'not installed'), and after row 103 it is all ok, names the addition 'installed and complete' and the addition has exactly the intended rights", async () => {
    expect(nonOk(v0)).toEqual([]);
    expect(checkNames(v0)).toContain(R103_NAME + "not installed");
    expect(nonOk(await q(SQL("fm2_20_verify_readonly.sql")))).toEqual([]);
    await db.applyMigration(R103);
    const v1 = await verify();
    expect(nonOk(v1)).toEqual([]);
    expect(checkNames(v1)).toContain(R103_NAME + "installed and complete");
    expect(checkNames(v1)).not.toContain(R103_NAME + "not installed");
    expect(v1.length, "same number of check rows in both states").toBe(v0.length);
    expect(nonOk(await q(SQL("fm2_20_verify_readonly.sql")))).toEqual([]);
    // independent of the pack: the added function and nothing else is new; its rights are read directly
    const after = await fm1Funcs();
    const added = after.filter((s) => !funcsBefore.includes(s)).map((s) => "public." + s.split(")")[0] + ")");
    expect(added.sort(), "functions that are new or changed by row 103").toEqual(["public.fm1_container_begin(uuid,uuid,integer,text)", "public.fm1_container_flag_observed(uuid,uuid,text,integer,text,text,text)", "public.fm1_link_json(fm1_job_containers)", "public.fm1_transition_get(uuid)"]);
    const r = (await q(`select p.prosecdef sd, p.proconfig::text cfg, p.prorettype::regtype::text ret,
        has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') s,
        exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x where x.grantee = 0) pub from pg_proc p where p.oid = 'public.${R103_FN}'::regprocedure`))[0]!;
    expect(r).toMatchObject({ sd: true, ret: "jsonb", a: false, u: false, s: true, pub: false });
    expect(String(r.cfg)).toMatch(/search_path=public, pg_temp/);
    expect(await q(SQL("fm1_05_preservation_check_readonly.sql")), "the preservation pack reads the same before and after").toEqual(preserve0);
  });

  it("V2. the row 103 check tells installed, absent and incomplete or unexpected apart: each altered state fails exactly the right check and nothing else; restoring clears it; unrelated objects are still caught", async () => {
    const SIG = `public.${R103_FN}`;
    const cases: { name: string; sql: string; undo?: string; expectCheck: string; expectRow103: RegExp | null }[] = [
      { name: "not security definer", sql: `alter function ${SIG} security invoker`, expectCheck: R103_PARTLY, expectRow103: /not security definer/ },
      { name: "no pinned search_path", sql: `alter function ${SIG} reset search_path`, expectCheck: R103_PARTLY, expectRow103: /no pinned search_path/ },
      { name: "authenticated can run it", sql: `grant execute on function ${SIG} to authenticated`, expectCheck: R103_PARTLY, expectRow103: /authenticated can run/ },
      { name: "anon can run it", sql: `grant execute on function ${SIG} to anon`, expectCheck: R103_PARTLY, expectRow103: /anon can run/ },
      { name: "PUBLIC can run it", sql: `grant execute on function ${SIG} to public`, expectCheck: R103_PARTLY, expectRow103: /PUBLIC can run/ },
      { name: "service_role cannot run it", sql: `revoke execute on function ${SIG} from service_role`, expectCheck: R103_PARTLY, expectRow103: /service_role cannot run/ },
      { name: "function dropped, three fields remain", sql: `drop function ${SIG}`, expectCheck: R103_PARTLY, expectRow103: /flag function is missing/ },
      { name: "function present, begin lost its field", sql: r92Fn("fm1_container_begin"), expectCheck: R103_PARTLY, expectRow103: /fm1_container_begin does not carry/ },
      { name: "function present, link answer lost its field", sql: r92Fn("fm1_link_json"), expectCheck: R103_PARTLY, expectRow103: /fm1_link_json does not carry/ },
      { name: "function present, transition read lost its field", sql: r92Fn("fm1_transition_get"), expectCheck: R103_PARTLY, expectRow103: /fm1_transition_get does not carry/ },
      { name: "same name, different signature (unexpected object)", sql: `create function fm1_container_flag_observed(uuid) returns int language sql as 'select 1'`, undo: `drop function fm1_container_flag_observed(uuid)`, expectCheck: UNLISTED, expectRow103: null },
      { name: "unrelated foreign fm1_ object", sql: `create function fm1_foreign() returns int language sql as 'select 1'`, undo: `drop function fm1_foreign()`, expectCheck: UNLISTED, expectRow103: null },
    ];
    for (const c of cases) {
      await db.seed(c.sql);
      const bad = nonOk(await verify());
      expect(bad.map((b) => b.name), `${c.name}: exactly one check fails`).toEqual([c.expectCheck]);
      if (c.expectRow103) expect(bad[0]!.result, c.name).toMatch(c.expectRow103);
      if (c.undo) await db.seed(c.undo); else await db.applyMigration(R103);   // the file is repeat-safe: it puts every definition and right back
      expect(nonOk(await verify()), `${c.name}: clean again after the restore`).toEqual([]);
    }
    // the other direction: rights are also read when the function is the ONLY thing missing from an otherwise absent state
    expect(checkNames(await verify())).toContain(R103_NAME + "installed and complete");
  });

  it("V3. dependency: row 103 needs row 92 (and the rows row 92 needs) but NOT row 102, in either order; row 102 changes no fm1_ object", async () => {
    // the function body calls only objects that exist at row 92 or earlier
    const src = MIG(R103); const start = src.indexOf("create or replace function fm1_container_flag_observed("); const body = src.slice(start, src.indexOf("$$;", src.indexOf("$$", start) + 2));
    const called = [...new Set([...body.matchAll(/\b((?:fm1|fm2|file)_[a-z0-9_]+)\s*\(/g)].map((m) => m[1]!))].filter((n) => n !== "fm1_container_flag_observed");
    expect(called.length).toBeGreaterThan(2);
    const dbA = new RlsTestDatabase();
    try {
      await dbA.setupBefore(R102, { supabaseDefaults: "hosted" });                 // rows up to 101, including row 92; row 102 NOT installed
      const qa = async (sql: string) => rowsOf(await dbA.seed(sql));
      for (const n of called) expect((await qa(`select count(*)::int n from pg_proc where proname = '${n}' and pronamespace = 'public'::regnamespace`))[0]!.n, `${n} exists without row 102`).toBeGreaterThan(0);
      expect((await qa(`select count(*)::int n from pg_proc where proname = 'file_storage_microsoft_only'`))[0]!.n, "row 102 really is absent here").toBe(0);
      expect(nonOk(await qa(SQL("fm1_20_verify_readonly.sql")))).toEqual([]);
      await dbA.applyMigration(R103);
      const v = await qa(SQL("fm1_20_verify_readonly.sql")); expect(nonOk(v)).toEqual([]); expect(checkNames(v)).toContain(R103_NAME + "installed and complete");
      const fm1State = async () => (await qa(`select md5(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || coalesce(p.proacl::text, ''), '|' order by p.oid::regprocedure::text)) h from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'fm1\\_%'`))[0]!.h;
      const h0 = await fm1State();
      await dbA.applyMigration(R102);                                              // the other order: 103 first, then 102
      expect(await fm1State(), "row 102 changes no fm1_ definition or right").toBe(h0);
      expect(nonOk(await qa(SQL("fm1_20_verify_readonly.sql")))).toEqual([]);
      expect(nonOk(await qa(SQL("fm2_20_verify_readonly.sql")))).toEqual([]);
    } finally { await dbA.teardown(); }
    const dbB = new RlsTestDatabase();
    try {                                                                          // file-name order: 102 first, then 103
      await dbB.setupBefore(R103, { supabaseDefaults: "hosted" });
      await dbB.applyMigration(R103);
      const v = rowsOf(await dbB.seed(SQL("fm1_20_verify_readonly.sql"))); expect(nonOk(v)).toEqual([]); expect(checkNames(v)).toContain(R103_NAME + "installed and complete");
    } finally { await dbB.teardown(); }
  }, 300_000);

  it("V4. populated system: the rollback pack REFUSES, changes nothing (functions, grants, settings, audit history) and the verifier stays clean; forward recovery (switch off) keeps every record", async () => {
    await q(`select fm1_settings_set('${CO}', true, false)`);
    const fp = async () => JSON.stringify((await q(`select (select md5(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || coalesce(p.proacl::text, ''), '|' order by p.oid::regprocedure::text)) from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'fm1\\_%' or p.proname like 'fm2\\_%')) f,
        (select count(*)::int from fm1_audit) audit_n, (select md5(string_agg(id::text || event, '|' order by id)) from fm1_audit) audit_h, (select count(*)::int from fm1_settings) settings_n,
        (select count(*)::int from fm1_settings where fm1_enabled) on_n`))[0]);
    const before = await fp(); expect(JSON.parse(before).audit_n).toBeGreaterThan(0);
    await expect(db.seed(SQL("fm1_90_rollback.sql"))).rejects.toThrow(/REFUSED: rolling back would destroy records or evidence:.*fm1_audit holds/s);
    expect(await fp(), "nothing changed by the refusal").toBe(before);
    expect((await q(`select to_regprocedure('public.${R103_FN}') is not null as present`))[0]!.present).toBe(true);
    expect(nonOk(await verify())).toEqual([]);
    await db.seed(SQL("fm1_48_switch_off.sql"));
    const after = JSON.parse(await fp()), b = JSON.parse(before);
    expect({ f: after.f, audit_n: after.audit_n >= b.audit_n, settings_n: after.settings_n, on_n: after.on_n }).toEqual({ f: b.f, audit_n: true, settings_n: 1, on_n: 0 });
    expect(nonOk(await verify())).toEqual([]);
  });

  it("V5. clean rehearsal: on an unused database with row 103 installed the rollback pack removes exactly the fm1_/fm2_ objects including the row 103 function; reinstalling row 92 alone reads 'not installed'; row 103 again reads 'installed and complete'", async () => {
    const dbC = new RlsTestDatabase();
    try {
      await dbC.setupBefore(R103, { supabaseDefaults: "hosted" }); await dbC.applyMigration(R103);
      const qc = async (sql: string) => rowsOf(await dbC.seed(sql));
      const others = async () => (await qc(`select md5(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || coalesce(p.proacl::text, ''), '|' order by p.oid::regprocedure::text)) h from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not like 'fm1\\_%' and p.proname not like 'fm2\\_%' and p.proname <> 'fm_audit_frozen'`))[0]!.h;
      const o0 = await others();
      expect(nonOk(await qc(SQL("fm1_20_verify_readonly.sql")))).toEqual([]);
      await dbC.seed(SQL("fm1_90_rollback.sql"));
      expect((await qc(`select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'fm1\\_%' or proname like 'fm2\\_%')`))[0]!.n, "no fm1_/fm2_ function is left, the row 103 function included").toBe(0);
      expect((await qc(`select count(*)::int n from pg_class where relnamespace = 'public'::regnamespace and (relname like 'fm1\\_%' or relname like 'fm2\\_%')`))[0]!.n).toBe(0);
      expect(await others(), "no function of any other row was touched").toBe(o0);
      await dbC.applyMigration(MINE);
      const v = await qc(SQL("fm1_20_verify_readonly.sql")); expect(nonOk(v)).toEqual([]); expect(checkNames(v)).toContain(R103_NAME + "not installed");
      await dbC.applyMigration(R103);
      const v2 = await qc(SQL("fm1_20_verify_readonly.sql")); expect(nonOk(v2)).toEqual([]); expect(checkNames(v2)).toContain(R103_NAME + "installed and complete");
    } finally { await dbC.teardown(); }
  }, 300_000);
});
