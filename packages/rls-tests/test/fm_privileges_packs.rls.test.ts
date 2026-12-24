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
