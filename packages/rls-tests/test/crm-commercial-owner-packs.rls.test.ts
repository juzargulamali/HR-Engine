import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Rehearsal of the owner packs in supabase/manual-sql (crm_commercial_*) on a populated disposable database, in the install order:
// preflight -> M1 -> provision -> M2 -> M3 -> verify -> preservation -> guarded rollback -> access widened as documented -> re-apply keeps working. Fictional data.
const DIR = path.dirname(new URL(import.meta.url).pathname);
const MIG = path.join(DIR, "../../../supabase/migrations");
const PACK = path.join(DIR, "../../../supabase/manual-sql");
const pack = (n: string) => readFileSync(path.join(PACK, n), "utf8");
const id = () => randomUUID();
const CO = id();
const U = { jz: id(), rf: id(), sara: id(), omar: id() };
const M1 = "20270124000100_commercial_authority.sql";

describe("Commercial packs rehearsal (owner order)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  let E = "";
  const peerReads = async () => {
    try { return await db.asUser(U.omar, async (q) => (await q(`select value from crm_opportunity_commercial where id = '${E}'`)).rows.length); } catch { return -1; }
  };

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Packs LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@packs.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M1).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.rf}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}')`);
    const org = (await db.asUserCommit(U.jz, async (q) => (await q(`select crm_create_organisation_profile(p_name => 'Fictional Packs Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    E = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency, evidence_reference) values ('${CO}', 'OPP-PK-0001', 'Fictional packs enquiry', 'qualified', 'other', '${org}', '${U.sara}', '${U.sara}', 5000, 'AED', 'PO-PACK-1') returning id`))[0]!.id;
  });
  afterAll(async () => db.teardown());

  it("preflight reads before the change and shows the enquiry carrying commercial data", async () => {
    const sql = pack("crm_commercial_00_preflight_readonly.sql");
    const c = sql.slice(sql.indexOf("select 'C enquiries"), sql.indexOf("select 'D baseline")).trim().replace(/;\s*$/, "");
    const rows = await admin<Record<string, string>>(c);
    expect(rows[0]).toMatchObject({ with_value: "1", with_po_reference: "1" });
  });

  it("before the change a peer reads the value (the reproduced gap)", async () => {
    await db.applyMigration(M1);
    expect(await db.asUser(U.omar, async (q) => (await q(`select value from crm_opportunities where id = '${E}'`)).rows)).toHaveLength(1);
  });

  it("migration 2 refuses until the owner has provisioned the authorities", async () => {
    await expect(db.applyMigration("20270124000200_commercial_access_enforcement.sql")).rejects.toThrow(/no designated commercial authority/);
  });

  it("the provision pack refuses placeholders, refuses a non-founder, then designates exactly the two people", async () => {
    const raw = pack("crm_commercial_10_provision_authorities.sql");
    await expect(admin(raw)).rejects.toThrow(/Edit the emails/);
    const withEmails = (a: string, b: string) => raw.replace("REPLACE-WITH-FIRST-AUTHORITY-EMAIL", a).replace("REPLACE-WITH-SECOND-AUTHORITY-EMAIL", b);
    await expect(admin(withEmails("sara@packs.test", "rf@packs.test"))).rejects.toThrow(/does not hold an active founder grant/);
    await admin(withEmails("jz@packs.test", "rf@packs.test"));
    await admin(withEmails("jz@packs.test", "rf@packs.test")); // twice is harmless
    expect(await admin(`select user_id from crm_commercial_authorities where revoked_at is null order by 1`)).toHaveLength(2);
  });

  it("then migrations 2 and 3 apply and the verify pack reads PASS on every row", async () => {
    await db.applyMigration("20270124000200_commercial_access_enforcement.sql");
    await db.applyMigration("20270124000300_proj_file_reference_guard.sql");
    await admin(`select crm_apply_commercial_column_privileges()`);
    const rows = await admin<{ check_name: string; result: string }>(pack("crm_commercial_20_verify_readonly.sql").replace(/;\s*$/, ""));
    expect(rows.filter((r) => r.result !== "PASS")).toEqual([]);
    expect(rows.length).toBeGreaterThanOrEqual(10);
  });

  it("preservation: nothing stored changed", async () => {
    const [r] = await admin<Record<string, string>>(pack("crm_commercial_05_preservation_check_readonly.sql").replace(/;\s*$/, ""));
    expect(r).toMatchObject({ enquiries: "1", with_value: "1" });
  });

  it("peer cannot read, owner and authority can (after)", async () => {
    expect(await peerReads()).toBe(0);
    expect(await db.asUser(U.sara, async (q) => (await q(`select value from crm_opportunity_commercial where id = '${E}'`)).rows)).toHaveLength(1);
    expect(await db.asUser(U.jz, async (q) => (await q(`select value from crm_opportunity_commercial where id = '${E}'`)).rows)).toHaveLength(1);
  });

  it("the rollback refuses without the explicit confirmation, widens access only when confirmed, loses no data, and the list function still works", async () => {
    const raw = pack("crm_commercial_90_rollback.sql");
    await expect(admin(raw)).rejects.toThrow(/Rollback not confirmed/);
    expect(await peerReads()).toBe(0);
    await admin(raw.replace("v_confirm text := 'NO';", "v_confirm text := 'YES-WIDEN-ACCESS';"));
    expect(await peerReads()).toBe(1);
    expect(await admin(`select value from crm_opportunities where id = '${E}'`)).toHaveLength(1);
    const list = await db.asUser(U.omar, async (q) => (await q(`select * from crm_enquiry_list()`)).rows).catch((e) => e);
    expect(list).not.toBeInstanceOf(Error);
  });
});
