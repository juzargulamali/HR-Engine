import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// QA2 docs round: owner pack fm1_30 gains AUDIENCE_SET / AUDIENCE_REPLACE (records the owner-approved audience per company and role through the owner-only fm1_boundary_audience_set). It must refuse safely
// (nothing changed), be repeat-safe, never overwrite a different value by accident, stay audited, and leave the function runnable by nobody but the owner. Fictional data; disposable database.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.join(DIR, "../../..");
const SQL = (n: string) => readFileSync(path.join(REPO, "supabase/manual-sql", n), "utf8");
const MINE = "20270126000400_microsoft_folder_lifecycle_and_file_accountability.sql";
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const rowsOf = (out: unknown): Row[] => ((Array.isArray(out) ? out : [out]) as { rows?: Row[] }[]).flatMap((r) => r.rows ?? []);
const CO = randomUUID(), CO2 = randomUUID();
const FPA = "a".repeat(64), FPB = "b".repeat(64);

describe("QA2 pack 30: the approved-audience owner step", () => {
  const db = new RlsTestDatabase();
  const q = async (sql: string) => rowsOf(await db.seed(sql));
  const run = (action: string, o: { company?: string; role?: string; fp?: string; note?: string } = {}) => {
    const company = o.company ?? CO;
    let sql = SQL("fm1_30_settings_and_boundary.sql");
    for (const [k, v] of [["COMPANY_ID", company], ["ACTION", action], ["ATTESTED_BY", "Fictional Owner"], ["NOTE", o.note ?? "reviewed by hand"], ["ROLE", o.role ?? "container"], ["AUDIENCE_FINGERPRINT", o.fp ?? FPA]] as const) sql = sql.replace(`:= '<${k}>';`, `:= '${v}';`);
    return db.seed(sql.replace("where s.company_id::text = '<COMPANY_ID>'", `where s.company_id::text = '${company}'`));
  };
  const recorded = async (company = CO) => Object.fromEntries((await q(`select scope_role, audience_fp from fm1_boundary_audiences where company_id = '${company}'`)).map((r) => [r.scope_role, r.audience_fp]));

  beforeAll(async () => {
    await db.setupBefore(MINE, { supabaseDefaults: "hosted" });
    await db.seed(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Pack30 LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other LLC', 'AE', 'AED');
      insert into file_integration_settings (company_id, microsoft_enabled, cloud_files_enabled, tenant_ref, site_ref, library_ref, working_root_ref, protected_root_ref) values ('${CO}', true, true, 't', 's', 'd', 'wr', 'pr');`);
    await db.applyMigration(MINE);
  }, 180_000);
  afterAll(async () => db.teardown());

  it("A1. refuses safely: not installed text is in the pack, bad company, no settings row, bad role, bad fingerprint, REPLACE with nothing recorded; nothing is written", async () => {
    await expect(run("AUDIENCE_SET", { company: "not-a-uuid" })).rejects.toThrow(/put the company id/);
    await expect(run("AUDIENCE_SET", { company: CO2 })).rejects.toThrow(/no Microsoft file settings/);
    await expect(run("AUDIENCE_SET", { role: "everyone" })).rejects.toThrow(/<ROLE> must be container, sales_root or project_root/);
    await expect(run("AUDIENCE_SET", { fp: "ABC" })).rejects.toThrow(/64 lowercase hexadecimal/);
    await expect(run("AUDIENCE_SET", { fp: "A".repeat(64) })).rejects.toThrow(/64 lowercase hexadecimal/);
    await expect(run("AUDIENCE_SET", { fp: "<AUDIENCE_FINGERPRINT>" })).rejects.toThrow(/64 lowercase hexadecimal/);
    await expect(run("AUDIENCE_REPLACE")).rejects.toThrow(/no approved audience is recorded for this role/);
    await expect(run("BOGUS")).rejects.toThrow(/AUDIENCE_SET, AUDIENCE_REPLACE/);
    expect(await recorded()).toEqual({});
    expect((await q(`select count(*)::int n from fm1_audit where event = 'boundary_audience_set'`))[0]!.n).toBe(0);
    expect(SQL("fm1_30_settings_and_boundary.sql")).toMatch(/is not installed\. Nothing changed/);
  });

  it("A2. records once per role, is repeat-safe, refuses to overwrite a different value with AUDIENCE_SET, and AUDIENCE_REPLACE changes it (audited each time, the fingerprint is not in the audit)", async () => {
    await run("AUDIENCE_SET", { role: "container" });
    await run("AUDIENCE_SET", { role: "sales_root", fp: FPB });
    await run("AUDIENCE_SET", { role: "project_root", fp: "c".repeat(64) });
    expect(await recorded()).toEqual({ container: FPA, sales_root: FPB, project_root: "c".repeat(64) });
    const audits = async () => (await q(`select count(*)::int n from fm1_audit where event = 'boundary_audience_set'`))[0]!.n as number;
    expect(await audits()).toBe(3);
    await run("AUDIENCE_SET", { role: "container" });                                              // the same value again: repeat-safe, no new audit
    expect(await audits()).toBe(3);
    await expect(run("AUDIENCE_SET", { role: "container", fp: FPB })).rejects.toThrow(/already recorded for this role and differs; use AUDIENCE_REPLACE/);
    expect((await recorded()).container).toBe(FPA);
    await run("AUDIENCE_REPLACE", { role: "container", fp: FPB });
    expect((await recorded()).container).toBe(FPB);
    expect(await audits()).toBe(4);
    expect(JSON.stringify(await q(`select to_jsonb(a) j from fm1_audit a where event = 'boundary_audience_set'`))).not.toContain(FPA);
  });

  it("A3. the result row names the recorded roles; it changes no switch, no attestation and no other company; the function stays owner-only", async () => {
    await run("AUDIENCE_SET", { role: "container", fp: FPB });
    await run("FM1_ON");
    expect((await q(`select fm1_enabled, moves_enabled, public.fm1_boundary_valid(company_id) v from fm1_settings where company_id = '${CO}'`))[0]).toMatchObject({ fm1_enabled: true, moves_enabled: false, v: false });
    const shown = rowsOf(await run("AUDIENCE_SET", { role: "container", fp: FPB }));
    expect(JSON.stringify(shown)).toContain("container, project_root, sales_root");
    expect((await q(`select count(*)::int n from fm1_boundary_audiences where company_id = '${CO2}'`))[0]!.n).toBe(0);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect((await q(`select has_function_privilege('${role}', 'public.fm1_boundary_audience_set(uuid,text,text,text)', 'execute') r`))[0]!.r, role).toBe(false);
    }
    await run("BOUNDARY_ATTEST"); await run("MOVES_ON");                                           // the existing order still works with the new step recorded
    await run("BOUNDARY_CLEAR");
    expect(Object.keys(await recorded()).sort()).toEqual(["container", "project_root", "sales_root"]);   // clearing the attestation does not clear the approved audiences
  });

  it("A4. the verify pack stays all ok after the owner step", async () => {
    const bad = (await q(SQL("fm1_20_verify_readonly.sql"))).filter((r) => r.result !== "ok");
    expect(bad).toEqual([]);
  });
});
