import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// The owner pack of migration 20270120000400, in the order the owner runs it: preflight, preservation (before), install, verify, preservation (after, identical), recovery
// (stops while rows exist, then works, twice), and installing again. Fictional data. Row 3 of the verify pack is meaningful here because setupBefore applies Supabase's default privileges.
const MIGRATION = "20270120000400_proj_tracker_entry_languages_inputs_media.sql";
const pack = (f: string) => readFileSync(path.join(__dirname, "../../../supabase/manual-sql", f), "utf8");
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Tracker entry owner pack: preflight, install, verify, recovery", () => {
  const db = new RlsTestDatabase();
  const rows = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const CO = id(), PM = id();
  let P = "", ITEM = "";
  beforeAll(async () => {
    await db.setupBefore(MIGRATION, { supabaseDefaults: true });
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional UAE', 'AE', 'AED');
      insert into auth.users (id, email) values ('${PM}', 'pm@owner-pack.ae');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${PM}', '${CO}', '{}');`);
    P = (await rows(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-P-2027-0401', 'Fictional pack project', 'internal', 'in_progress', '${PM}', '${PM}') returning id`))[0]!.id;
    await db.seed(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Hall', 'Asia/Dubai', null, '[{"name":"LED wall","qty":2}]'::jsonb);
      insert into proj_project_members (project_id, user_id, role) values ('${P}', '${PM}', 'pm');`);
    ITEM = (await rows(`insert into proj_dp_items (project_id, item_key, zone, title, created_by) values ('${P}', 'D001', '', 'Existing activation', '${PM}') returning id`))[0]!.id;
  });
  afterAll(async () => db.teardown());

  it("the preflight has no STOP and says not installed yet", async () => {
    const r = await rows(pack("proj_tracker_entry_00_preflight_readonly.sql"));
    expect(r.filter((x) => String(x.result).startsWith("STOP"))).toEqual([]);
    expect(r.find((x) => x.n === 7)!.result).toBe("not installed yet");
  });

  let before: Row[] = [];
  it("install, verify says OK on every row, and the preservation check is identical before and after", async () => {
    before = await rows(pack("proj_tracker_entry_05_preservation_check_readonly.sql"));
    expect(before.find((x) => x.what === "proj_dp_items")!.n).toBe("1");
    await db.applyMigration(MIGRATION);
    await db.applyMigration(MIGRATION);                                     // idempotent: applying twice changes nothing
    const v = await rows(pack("proj_tracker_entry_20_verify_readonly.sql"));
    expect(v.filter((x) => x.result !== "OK" && !String(x.item).startsWith("INFO"))).toEqual([]);
    expect(v.length).toBe(12);
    expect(await rows(pack("proj_tracker_entry_05_preservation_check_readonly.sql"))).toEqual(before);
  });

  it("recovery stops while rows exist, then removes everything it added and nothing else", async () => {
    await db.seed(`insert into proj_trk_scope_links (project_id, source_key, tech_name, item_id) values ('${P}', 'tech:led wall', 'LED wall', '${ITEM}')`);
    await expect(db.seed(pack("proj_tracker_entry_90_rollback.sql"))).rejects.toThrow(/STOP: grouped technologies exist/);
    await db.seed(`delete from proj_trk_scope_links`);
    await db.seed(pack("proj_tracker_entry_90_rollback.sql"));
    await db.seed(pack("proj_tracker_entry_90_rollback.sql"));              // safe to run twice
    expect((await rows(`select count(*)::int n from pg_class where relname like 'proj_trk_%'`))[0]!.n).toBe(0);
    expect((await rows(`select count(*)::int n from pg_proc where proname in ('proj_dp_os_extras', 'proj_dp_link_file', 'proj_dp_confirm_scope_links', 'proj_dp_save_input')`))[0]!.n).toBe(0);
    expect((await rows(`select prosrc from pg_proc where proname = 'proj_dp_seed_scope'`))[0]!.prosrc).not.toContain("proj_trk_scope_links");
    expect(await rows(pack("proj_tracker_entry_05_preservation_check_readonly.sql"))).toEqual(before);
  });

  it("installing again after a recovery works and verifies", async () => {
    await db.applyMigration(MIGRATION);
    const v = await rows(pack("proj_tracker_entry_20_verify_readonly.sql"));
    expect(v.filter((x) => x.result !== "OK" && !String(x.item).startsWith("INFO"))).toEqual([]);
  });
});
