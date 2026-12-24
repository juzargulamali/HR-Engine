import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round 5b: effective function rights under the HOSTED DEFAULT PRIVILEGES (a hosted Supabase project grants EXECUTE on every new function directly to anon, authenticated and service_role, plus PUBLIC),
// compared with the intended class of each function. The intent is read from owner pack 41's own lists (signature, app role may run it, server role may run it), so the pack, pack 47 and the migration
// cannot drift apart. Fictional data; disposable local database; nothing hosted. Whether a real hosted project grants exactly these defaults is Unverified (reasoned from Supabase's project template).
const DIR = path.dirname(new URL(import.meta.url).pathname);
const SQL = (n: string) => readFileSync(path.join(DIR, "../../../supabase/manual-sql", n), "utf8");
const MINE = "20270126000100_microsoft_file_management.sql";
const FOLLOWUP = "20270126000300_microsoft_file_management_followup.sql";
const P41 = SQL("crm_file_pilot_41_cloud_files_verify_readonly.sql"), P47 = SQL("crm_file_pilot_47_cloud_files_switch.sql");
type Row = Record<string, unknown>;
const rowsOf = (out: unknown): Row[] => ((Array.isArray(out) ? out : [out]) as { rows?: Row[] }[]).flatMap((r) => r.rows ?? []);
const INTENT = [...P41.matchAll(/^\s*\('(public\.[^']+)',\s*'(?:[^']|'')*',\s*(true|false),\s*(true|false)\)/gm)].map((m) => ({ sig: m[1]!, app: m[2] === "true", server: m[3] === "true" }));

describe("function privileges under the hosted default privileges: effective rights equal the intent, packs 41 and 47 agree and reject wrong grants", () => {
  let db: RlsTestDatabase;
  const q = async (sql: string) => rowsOf(await db.seed(sql));
  const can = async (role: string, sig: string) => (await q(`select has_function_privilege('${role}', '${sig}', 'execute') as r`))[0]!.r as boolean;
  const mismatches = async () => {
    const out: { sig: string; role: string; want: boolean; got: boolean }[] = [];
    for (const f of INTENT) {
      if (!(await q(`select to_regprocedure('${f.sig}') is not null as e`))[0]!.e) continue;
      for (const [role, want] of [["anon", false], ["authenticated", f.app], ["service_role", f.server]] as const) {
        const got = await can(role, f.sig);
        if (got !== want) out.push({ sig: f.sig, role, want, got });
      }
    }
    return out;
  };
  const noPublicAcl = async () => (await q(`select count(*)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.oid::regprocedure::text = any($$${"{"}${INTENT.map((f) => f.sig.replace("public.", "")).join(",")}}$$::text[]) and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))`))[0]!.n;
  const v41 = async () => (await q(P41)).filter((r) => r.check_name);
  const CO = randomUUID();
  const ON = () => P47.split("'<COMPANY_ID>'").join(`'${CO}'`).split("'<ON_or_OFF>'").join("'ON'");

  beforeAll(async () => {
    db = new RlsTestDatabase();
    await db.setupBefore(MINE, { supabaseDefaults: "hosted" });
    await db.applyMigration(MINE);
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Grants LLC', 'AE', 'AED');
      insert into file_integration_settings (company_id, microsoft_enabled) values ('${CO}', false) on conflict (company_id) do update set microsoft_enabled = false`);
  }, 180_000);
  afterAll(async () => { await db.teardown(); });

  it("the intent list is read from pack 41 (51 functions: row 89 and row 91 lists) and the hosted defaults are really in effect", async () => {
    expect(INTENT.length).toBe(51);
    expect(await can("service_role", "public.cloud_file_extension(text)")).toBe(true);      // default privilege, set before the migration created it
  });

  it("row 89 ALONE: anon and authenticated already match the intent (the revokes hold); service_role can run owner-only and app-only functions it should not (the hosted default)", async () => {
    const m = await mismatches();
    expect(m.filter((x) => x.role !== "service_role")).toEqual([]);
    expect(m.length).toBeGreaterThan(20);
    for (const x of m) { expect(x.role).toBe("service_role"); expect(x.want).toBe(false); expect(x.got).toBe(true); }   // never a missing server grant
    expect(await noPublicAcl()).toBe(0);
  });

  it("pack 41 on row 89 alone reports exactly those server-role rows (and nothing about anon or the app role)", async () => {
    const exposed = (await v41()).filter((r) => /^EXPOSED/.test(String(r.result)));
    expect(exposed.length).toBeGreaterThan(20);
    for (const r of exposed) expect(String(r.result)).toMatch(/^EXPOSED to the server role \(a hosted project grants it by default; row 91 revokes it/);
  });

  it("row 91: effective rights equal the intent for anon, authenticated AND service_role on every listed function; no PUBLIC grant; the server's required grants are kept", async () => {
    await db.applyMigration(FOLLOWUP);
    expect(await mismatches()).toEqual([]);
    expect(await noPublicAcl()).toBe(0);
    for (const f of INTENT.filter((x) => x.server)) expect(await can("service_role", f.sig), f.sig).toBe(true);
    const before = JSON.stringify(await q(`select md5(string_agg(p.oid::regprocedure::text || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)) a from pg_proc p where p.pronamespace = 'public'::regnamespace`));
    await db.applyMigration(FOLLOWUP);                                                                       // idempotent
    expect(JSON.stringify(await q(`select md5(string_agg(p.oid::regprocedure::text || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)) a from pg_proc p where p.pronamespace = 'public'::regnamespace`))).toBe(before);
  });

  it("pack 41 is then all ok, and pack 47 ON passes its follow-up check (it is refused only by the next, separate gate: the company switch)", async () => {
    for (const r of await v41()) expect(String(r.result), String(r.check_name)).toMatch(/^ok/);
    await expect(db.seed(ON())).rejects.toThrow(/REFUSED: the Microsoft company switch is OFF/);
  });

  describe("packs 41 and 47 reject each wrong grant (disposable database only)", () => {
    const cases: [string, string, string, RegExp][] = [
      ["anon can run an app function", "grant execute on function crm_file_cloud_states(uuid) to anon", "crm_file_cloud_states(uuid)", /EXPOSED to anon/],
      ["authenticated can run an internal function", "grant execute on function crm_cloud_observe(uuid, text, text, text, text, bigint, uuid, boolean) to authenticated", "crm_cloud_observe", /EXPOSED to the app role/],
      ["service_role can run an internal function (the hosted default)", "grant execute on function crm_cloud_observe(uuid, text, text, text, text, bigint, uuid, boolean) to service_role", "crm_cloud_observe", /EXPOSED to the server role/],
      ["service_role can run an app function", "grant execute on function proj_plan_file_choices(uuid) to service_role", "proj_plan_file_choices", /EXPOSED to the server role/],
      ["authenticated lost an app function", "revoke execute on function proj_dp_os_extras(uuid) from authenticated", "proj_dp_os_extras", /app role cannot run it/],
      ["the server role lost a recorder it needs", "revoke execute on function crm_cloud_file_record(uuid, uuid, text, text, text, text, bigint, text, text, text, text) from service_role", "crm_cloud_file_record", /server role cannot run it/],
    ];
    for (const [name, sql, frag, re] of cases) {
      it(name, async () => {
        await db.seed(sql);
        const bad = (await v41()).filter((r) => String(r.check_name).includes(frag) && !/^ok/.test(String(r.result)));
        expect(bad.length, name).toBeGreaterThan(0);
        expect(String(bad[0]!.result)).toMatch(re);
        await expect(db.seed(ON())).rejects.toThrow(/REFUSED: the follow-up migration 20270126000300 .*wrong privilege/);
        await db.applyMigration(FOLLOWUP);                                                                   // the migration restores the intended grants
        if (/recorder it needs/.test(name)) await db.seed("grant execute on function crm_cloud_file_record(uuid, uuid, text, text, text, text, bigint, text, text, text, text) to service_role");
        for (const r of await v41()) expect(String(r.result), String(r.check_name)).toMatch(/^ok/);
      });
    }
  });
});
