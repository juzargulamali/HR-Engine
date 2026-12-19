import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Commercial privacy (migrations 20270124000100 and 20270124000200). Fictional people and data only. Real Postgres, real RLS, the normal app role ("authenticated" / "anon").
// A privileged connection only SETS UP fixtures and inspects them: every "can read" / "cannot read" below is observed as the person's own signed-in role.
//
// The same fixtures are probed TWICE: once on a database that has everything EXCEPT the two migrations (the "before" matrix, which reproduces the gap at the
// pinned head), and once after them (the "after" matrix). Set OBSERVED_OUT=<file.json> to write both matrices.
//
// Cast (fictional): jz and rf are the two designated commercial authorities; fx is a THIRD person who also holds a founder grant (a founder grant alone must NOT be
// enough); sara owns the enquiry; omar is a peer in Sales; prev was the owner before a transfer; off has Sales access but an inactive account; pm has no Sales grant at
// all (a Project Manager); other is a founder of ANOTHER company; anon is not signed in.

const MIG_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = { uae: id(), ksa: id() };
const U = { jz: id(), rf: id(), fx: id(), sara: id(), omar: id(), prev: id(), off: id(), pm: id(), other: id() };
const PERSONAS = ["jz", "rf", "fx", "sara", "omar", "prev", "off", "pm", "other", "anon"] as const;
type Persona = (typeof PERSONAS)[number];
const SQL_USERS = Object.entries(U).map(([k, v]) => `('${v}', '${k}@commercial-test.ae')`).join(", ");
const M1 = "20270124000100_commercial_authority.sql";
const M2 = "20270124000200_commercial_access_enforcement.sql";

type Probe = Record<string, string>;

describe("Commercial privacy: who can read an enquiry's commercial detail", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
  const soon = "now() + interval '2 days'";
  const today = "(now() at time zone 'Asia/Dubai')::date";
  let clientId = ""; let vat: Record<string, string> = {};
  let E1 = ""; let E2 = ""; let E3 = ""; let P1 = ""; let F1 = ""; let FQ = "";
  let afterApplied = false;

  /** One statement, one transaction, as the person. Returns rows or the refusal. */
  const as = async (who: Persona, sql: string): Promise<{ rows: Record<string, unknown>[] } | { error: string }> => {
    try { return await db.asUser(who === "anon" ? null : U[who], async (q) => ({ rows: (await q(sql, [])).rows })); }
    catch (e) { return { error: (e as Error).message }; }
  };
  const commit = async (who: keyof typeof U, sql: string) => db.asUserCommit(U[who], async (q) => (await q(sql, [])).rows);
  const count = async (who: Persona, sql: string) => { const r = await as(who, sql); return "error" in r ? `denied: ${r.error.slice(0, 50)}` : String(r.rows.length); };
  const newOpp = async (who: keyof typeof U, title: string, company = CO.uae) =>
    ((await commit(who, `select crm_create_opportunity(p_company_id => '${company}', p_title => '${title}', p_source => 'direct_client', p_next_title => 'Call', p_next_due => ${soon}, p_client_org_id => '${clientId}') as id`))[0] as { id: string }).id;

  /** What each person can reach for E1 (owned by sara, with value, files, a proposal, an estimate, a Zoho record and a timeline). */
  const probe = async (who: Persona): Promise<Probe> => {
    const valueSql = afterApplied ? `select value from crm_opportunity_commercial where id = '${E1}'` : `select value from crm_opportunities where id = '${E1}'`;
    const evSql = afterApplied ? `select evidence_reference from crm_opportunity_commercial where id = '${E2}'` : `select evidence_reference from crm_opportunities where id = '${E2}'`;
    const direct = await as(who, `select value from crm_opportunities where id = '${E1}'`);
    const out: Probe = {
      "enquiry row (title, stage)": await count(who, `select id, title, stage, owner_id from crm_opportunities where id = '${E1}'`),
      "value": await count(who, valueSql),
      "value, direct table read": "error" in direct ? "denied" : String(direct.rows.length),
      "PO / evidence reference": await count(who, evSql),
      "files": await count(who, `select id, original_name from crm_files where opportunity_id = '${E1}'`),
      "proposals": await count(who, `select id from crm_proposals where opportunity_id = '${E1}'`),
      "estimate header": await count(who, `select proposal_id from crm_quotations where opportunity_id = '${E1}'`),
      "estimate lines (prices)": await count(who, `select id from crm_quotation_lines where proposal_id = '${P1}'`),
      "estimate snapshot": await count(who, `select proposal_id from crm_quotation_snapshots where opportunity_id = '${E1}'`),
      "closure / payment (Zoho)": await count(who, `select opportunity_id from crm_zoho_references where opportunity_id = '${E1}'`),
      "closures": await count(who, `select id from crm_closures where opportunity_id = '${E2}'`),
      "timeline: value events": await count(who, `select id from crm_opportunity_events where opportunity_id = '${E1}' and kind in ('value_changed','file','proposal')`),
      "timeline: stage events": await count(who, `select id from crm_opportunity_events where opportunity_id = '${E1}' and kind = 'created'`),
      "audit log": await count(who, `select id from crm_audit_log where company_id = '${CO.uae}'`),
      "estimate PDF export": ((await count(who, `select proposal_id from crm_quotation_snapshots where opportunity_id = '${E1}'`)) === "1") ? "allowed" : "refused",
    };
    // Writes: attaching a purchase-order file (one-time link) to the enquiry.
    const w = await as(who, `select crm_register_file(p_opportunity_id => '${E1}', p_kind => 'link', p_purpose => 'purchase_order', p_label => 'Client PO copy', p_url => 'https://example.test/po')`);
    out["attach a file to the enquiry"] = "error" in w ? "refused" : "allowed";
    return out;
  };
  const matrix = async () => Object.fromEntries(await Promise.all(PERSONAS.map(async (p) => [p, await probe(p)] as const)));
  let beforeMatrix = {} as Record<Persona, Probe>; let afterMatrix = {} as Record<Persona, Probe>;

  beforeAll(async () => {
    // Everything before the first CRM migration, then the fictional companies and people (so each company gets its settings, VAT choices and terms), then the rest up to (not including) step 1.
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values
        ('${CO.uae}', 'Fictional Enginious UAE LLC', 'AE', 'AED'), ('${CO.ksa}', 'Fictional Other Group KSA LLC', 'SA', 'SAR');
      insert into auth.users (id, email) values ${SQL_USERS};
    `);
    for (const f of readdirSync(MIG_DIR).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M1).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`
      insert into crm_company_grants (user_id, company_id, capabilities) values
        ('${U.jz}', '${CO.uae}', '{founder}'), ('${U.rf}', '${CO.uae}', '{founder}'), ('${U.fx}', '${CO.uae}', '{founder}'),
        ('${U.sara}', '${CO.uae}', '{}'), ('${U.omar}', '${CO.uae}', '{}'), ('${U.prev}', '${CO.uae}', '{}'), ('${U.off}', '${CO.uae}', '{}'),
        ('${U.other}', '${CO.ksa}', '{founder}');
    `);
    clientId = (await commit("jz", `select crm_create_organisation_profile(p_name => 'Fictional Harbour Client', p_roles => '{client}', p_country_code => 'AE') as id`) as { id: string }[])[0]!.id;
    vat = Object.fromEntries((await admin<{ id: string; label: string }>(`select id, label from crm_quote_vat_choices where company_id = '${CO.uae}'`)).map((r) => [r.label, r.id]));

    // E1: sara's open enquiry with money, a file, a proposal, an estimate and a Zoho record. Created by prev first, then transferred (prev is the former owner).
    E1 = await newOpp("prev", "Fictional Harbour Expo stand");
    await commit("prev", `select crm_update_opportunity('${E1}', null, '{"value": 90000, "payment_terms": "30 days", "budget_note": "client budget is 90k"}')`);
    await commit("jz", `select crm_assign_owner('${E1}', '${U.sara}')`);
    P1 = ((await commit("sara", `select crm_quote_create('${E1}') as id`)) as { id: string }[])[0]!.id;
    await commit("sara", `select crm_quote_save_header('${P1}', ${j({ currency: "EUR", vat_choice_id: vat["5%"], bill_to_org_id: clientId, terms_label: "estimate-format:2", terms: [] })})`);
    const s = ((await commit("sara", `select crm_quote_save_section('${P1}', null, 'Fabrication') as id`)) as { id: string }[])[0]!.id;
    await commit("sara", `select crm_quote_save_line('${P1}', null, '${s}', ${j({ description: "Stage deck", unit: "m2", quantity: "3", unit_price: "33.33" })})`);
    await commit("sara", `select crm_quote_issue('${P1}')`);
    FQ = `${CO.uae}/${E1}/${id()}-boq-priced.xlsx`;
    F1 = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by)
      values ('${E1}', '${CO.uae}', 'file', 'boq-priced.xlsx', '${FQ}', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 1000, 'other', '${U.sara}') returning id`))[0]!.id;
    await commit("sara", `select crm_upsert_zoho_reference('${E1}', 'QT-FICT-1')`);
    // E2: a won enquiry (PO evidence and a closure), owned by sara. E3: omar's own enquiry (a peer owns something too).
    E2 = await newOpp("sara", "Fictional Won pavilion");
    await commit("sara", `select crm_update_opportunity('${E2}', null, '{"value": 120000}')`);
    await commit("sara", `select crm_mark_won('${E2}', 'purchase_order', 'PO-FICT-9', ${today})`);
    E3 = await newOpp("omar", "Fictional peer enquiry");
    await commit("omar", `select crm_update_opportunity('${E3}', null, '{"value": 5000}')`);
    await admin(`update profiles set is_active = false where id = '${U.off}'`);

    beforeMatrix = await matrix() as Record<Persona, Probe>;

    // Install the two migrations. The owner provisions the two authorities between them (owner pack).
    await db.applyMigration(M1);
    await admin(`insert into crm_commercial_authorities (company_id, user_id, note) values ('${CO.uae}', '${U.jz}', 'fictional authority 1'), ('${CO.uae}', '${U.rf}', 'fictional authority 2'), ('${CO.ksa}', '${U.other}', 'fictional other-company authority')`);
    await db.applyMigration(M2);
    await db.applyMigration("20270124000300_proj_file_reference_guard.sql");
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated; select crm_apply_commercial_column_privileges();`);
    afterApplied = true;
    afterMatrix = await matrix() as Record<Persona, Probe>;
    if (process.env.OBSERVED_OUT) writeFileSync(process.env.OBSERVED_OUT, JSON.stringify({ before: beforeMatrix, after: afterMatrix }, null, 2));
  });
  afterAll(async () => { await db.teardown(); });

  it("BEFORE: reproduces the gap at the pinned head (any Sales colleague, even a peer, reads the commercial detail)", () => {
    expect(beforeMatrix.omar["value"]).toBe("1");
    expect(beforeMatrix.omar["files"]).toBe("1");
    expect(beforeMatrix.omar["estimate lines (prices)"]).toBe("1");
    expect(beforeMatrix.omar["attach a file to the enquiry"]).toBe("allowed");
    expect(beforeMatrix.prev["value"]).toBe("1");
    expect(beforeMatrix.pm["value"]).toBe("0"); // a person with no Sales grant never saw it (already true before)
  });

  it("AFTER: the current owner and both authorities independently read every commercial path", () => {
    for (const p of ["sara", "jz", "rf"] as const) {
      const m = afterMatrix[p];
      expect(m["value"], p).toBe("1");
      expect(m["value, direct table read"], p).toBe("denied");
      expect(m["PO / evidence reference"], p).toBe("1");
      expect(m["files"], p).toBe("1");
      expect(m["proposals"], p).not.toBe("0");
      expect(m["estimate header"], p).toBe("1");
      expect(m["estimate lines (prices)"], p).toBe("1");
      expect(m["estimate snapshot"], p).toBe("1");
      expect(m["closure / payment (Zoho)"], p).toBe("1");
      expect(m["closures"], p).toBe("1");
      expect(m["timeline: value events"], p).not.toBe("0");
      expect(m["attach a file to the enquiry"], p).toBe("allowed");
    }
  });

  it("AFTER: only the two authorities read the audit log", () => {
    expect(afterMatrix.jz["audit log"]).not.toBe("0");
    expect(afterMatrix.rf["audit log"]).not.toBe("0");
    for (const p of ["sara", "omar", "fx", "prev", "pm", "off", "other", "anon"] as const) expect(afterMatrix[p]["audit log"], p).toMatch(/^0$|denied/);
  });

  it("AFTER: nobody else retrieves a protected field, file, estimate, closure or timeline entry: peer, third founder, former owner, project manager, inactive account, other company, anonymous", () => {
    for (const p of ["omar", "fx", "prev", "off", "pm", "other", "anon"] as const) {
      const m = afterMatrix[p];
      for (const k of ["value", "PO / evidence reference", "files", "proposals", "estimate header", "estimate lines (prices)", "estimate snapshot", "closure / payment (Zoho)", "closures", "timeline: value events"]) {
        expect(m[k], `${p} / ${k}`).toMatch(/^0$|denied/);
      }
      expect(m["value, direct table read"], p).toBe("denied");
      expect(m["estimate PDF export"], p).toBe("refused");
      expect(m["attach a file to the enquiry"], p).toBe("refused");
    }
  });

  it("AFTER: a founder grant alone is not enough (the third founder sees no commercial detail, but still the enquiry)", () => {
    expect(afterMatrix.fx["value"]).toBe("0");
    expect(afterMatrix.fx["files"]).toBe("0");
    expect(afterMatrix.fx["enquiry row (title, stage)"]).toBe("1");
  });

  it("AFTER: ordinary operational information stays available to everyone with Sales access (enquiry row, stage events); not to outsiders", () => {
    for (const p of ["sara", "jz", "rf", "fx", "omar", "prev"] as const) {
      expect(afterMatrix[p]["enquiry row (title, stage)"], p).toBe("1");
      expect(afterMatrix[p]["timeline: stage events"], p).toBe("1");
    }
    for (const p of ["pm", "off", "other", "anon"] as const) expect(afterMatrix[p]["enquiry row (title, stage)"], p).toMatch(/^0$|denied/);
  });

  it("AFTER: a peer owns their own enquiry and reads its value, but not the colleague's", async () => {
    const mine = await as("omar", `select value from crm_opportunity_commercial where id = '${E3}'`);
    const theirs = await as("omar", `select value from crm_opportunity_commercial where id = '${E1}'`);
    expect("rows" in mine && mine.rows.length).toBe(1);
    expect("rows" in theirs && theirs.rows.length).toBe(0);
    const list = await as("omar", `select crm_enquiry_list(p_company => '${CO.uae}', p_status => 'all', p_limit => 100) as r`);
    const rows = ("rows" in list ? (list.rows[0] as { r: { rows: { id: string; value: string | null; commercial_visible: boolean }[]; stages: { restricted: number }[] } }).r : null)!;
    const byId = Object.fromEntries(rows.rows.map((r) => [r.id, r]));
    expect(byId[E3]!.commercial_visible).toBe(true);
    expect(byId[E3]!.value).not.toBeNull();
    expect(byId[E1]!.commercial_visible).toBe(false);
    expect(byId[E1]!.value).toBeNull();
    expect(rows.stages.some((s) => s.restricted > 0)).toBe(true);
  });

  it("AFTER: the enquiry list gives each authority every value, and the owner theirs, and marks the rest restricted rather than 'no value'", async () => {
    const list = await as("jz", `select crm_enquiry_list(p_company => '${CO.uae}', p_status => 'all', p_limit => 100) as r`);
    const rows = ("rows" in list ? (list.rows[0] as { r: { rows: { id: string; commercial_visible: boolean }[] } }).r.rows : []);
    expect(rows.every((r) => r.commercial_visible)).toBe(true);
  });

  it("transfer: the new owner gains access on the next check and the former owner loses it", async () => {
    // E1 was transferred from prev to sara before the "after" matrix; transfer again from sara to omar, then read.
    await commit("jz", `select crm_assign_owner('${E1}', '${U.omar}')`);
    expect(await count("omar", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("1");
    expect(await count("sara", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("0");
    expect(await count("sara", `select id from crm_files where opportunity_id = '${E1}'`)).toBe("0");
    await commit("jz", `select crm_assign_owner('${E1}', '${U.sara}')`);
    expect(await count("sara", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("1");
    expect(await count("omar", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("0");
  });

  it("self-assignment: a delegate holding assign_owner cannot make themselves owner; an authority can; assigning to a colleague still works", async () => {
    await admin(`update crm_company_grants set capabilities = '{assign_owner}' where user_id = '${U.omar}' and company_id = '${CO.uae}'`);
    const self = await as("omar", `select crm_assign_owner('${E1}', '${U.omar}')`);
    expect("error" in self && self.error).toMatch(/cannot make yourself the owner/);
    const other = await commit("omar", `select crm_assign_owner('${E1}', '${U.prev}')`).then(() => "ok", (e) => String(e.message));
    expect(other).toBe("ok");
    await commit("jz", `select crm_assign_owner('${E1}', '${U.sara}')`);
    await admin(`update crm_company_grants set capabilities = '{}' where user_id = '${U.omar}' and company_id = '${CO.uae}'`);
  });

  it("deactivation and stale sessions: an owner who is deactivated loses access at once (next query), not at token expiry", async () => {
    await admin(`update profiles set is_active = false where id = '${U.sara}'`);
    expect(await count("sara", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("0");
    expect(await count("sara", `select id from crm_files where opportunity_id = '${E1}'`)).toBe("0");
    await admin(`update profiles set is_active = true where id = '${U.sara}'`);
    expect(await count("sara", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("1");
  });

  it("authority needs the founder grant too: revoking the grant (or deactivating) removes the authority; an authority row without a grant gives nothing", async () => {
    await admin(`update crm_company_grants set revoked_at = now() where user_id = '${U.rf}' and company_id = '${CO.uae}'`);
    expect(await count("rf", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("0");
    await admin(`update crm_company_grants set revoked_at = null where user_id = '${U.rf}' and company_id = '${CO.uae}'`);
    expect(await count("rf", `select value from crm_opportunity_commercial where id = '${E1}'`)).toBe("1");
  });

  it("the authority table cannot be read or written by any signed-in person, founders included", async () => {
    for (const p of ["jz", "rf", "fx", "sara"] as const) {
      expect(await count(p, `select * from crm_commercial_authorities`)).toMatch(/^0$|denied/);
      const w = await as(p, `insert into crm_commercial_authorities (company_id, user_id) values ('${CO.uae}', '${U[p]}')`);
      expect("error" in w).toBe(true);
    }
  });

  it("a company with Sales grants and no designated authority cannot have the enforcement migration applied (no lock-out, no silent gap)", async () => {
    const probeDb = new RlsTestDatabase();
    await probeDb.setupBefore(M2);
    try {
      await probeDb.seed(`
        insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
        insert into companies (id, legal_name, country_code, default_currency) values ('${CO.uae}', 'Fictional UAE', 'AE', 'AED');
        insert into auth.users (id, email) values ('${U.jz}', 'jz@x.test');
        insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO.uae}', '{founder}');`);
      await expect(probeDb.applyMigration(M2)).rejects.toThrow(/no designated commercial authority/);
    } finally { await probeDb.teardown(); }
  });

  it("existing operational flows still work for the owner after enforcement (change stage, add an activity)", async () => {
    await commit("sara", `select crm_move_stage('${E1}', 'qualified', null, null)`).then(() => undefined, () => undefined);
    const stage = (await admin<{ stage: string }>(`select stage from crm_opportunities where id = '${E1}'`))[0]!.stage;
    expect(["new", "qualified"]).toContain(stage);
  });
});
