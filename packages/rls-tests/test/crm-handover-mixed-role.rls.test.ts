import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Sales to Projects hand-over of chosen inputs (migration 20270124000400). Fictional data. Every refusal and success below is observed as the signed-in person under the
// normal app role; a privileged connection only builds the fixtures. The case: a salesperson (sara) holds a client brief, a drawing, and a priced PO on one enquiry.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = id();
const U = { jz: id(), sara: id(), mix: id(), mem: id(), pm2: id(), eng: id() };
const M3 = "20270124000300_proj_file_reference_guard.sql";

describe("Handover inputs: a PM or member who is ALSO in Sales", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const rows = async (user: string, sql: string) => (await db.asUser(user, async (q) => (await q(sql)).rows)) as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  let F_DUAL = "", OPP = "", H = "", PROJECT = "", F_BRIEF = "", F_DRAWING = "", F_DRAWING2 = "", F_PO = "", F_SHEET = "", F_CLEAN = "", IN_BRIEF = "", IN_DRAWING = "";

  const file = async (purpose: string, name: string, mime = "application/pdf", by = U.sara) => (await admin<{ id: string }>(
    `insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by)
     values ('${OPP}', '${CO}', 'file', '${name}', '${name}', '${CO}/${OPP}/${id()}-${name}', '${mime}', 2048, '${purpose}', '${by}') returning id`))[0]!.id;

  beforeAll(async () => {
    await db.setupBefore("20261115000000_crm_access_audit_settings.sql");
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Handover LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@handover-inputs.test')`).join(", ")};`);
    for (const f of readdirSync(MIG).filter((n) => n.endsWith(".sql") && n >= "20261115000000" && n < M3).sort()) await db.applyMigration(f);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.mix}', '${CO}', '{}'), ('${U.mem}', '${CO}', '{}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.mix}', '${CO}', '{}'), ('${U.mem}', '${CO}', '{}'), ('${U.pm2}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.sara}', '${CO}', '{}');`);
    for (const f of [M3, "20270124000400_handover_inputs.sql"]) await db.applyMigration(f);
    const org = (await db.asUserCommit(U.jz, async (q) => (await q(`select crm_create_organisation_profile(p_name => 'Fictional Expo Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    OPP = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency, evidence_type, evidence_reference, evidence_date, closed_at)
      values ('${CO}', 'OPP-HI-0001', 'Fictional bilingual exhibition', 'won', 'direct_client', '${org}', '${U.sara}', '${U.sara}', 90000, 'AED', 'purchase_order', 'PO-9981', current_date, now()) returning id`))[0]!.id;
    F_BRIEF = await file("brief", "client-brief.pdf");
    F_DRAWING = await file("brief", "stand-drawing-v1.pdf");
    F_PO = await file("purchase_order", "priced-po.pdf");
    F_SHEET = await file("other", "priced-boq.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    F_CLEAN = await file("brief", "technical-boq.pdf");
    F_DUAL = await file("brief", "proposal-as-brief.pdf");
    H = await call<string>(U.sara, `proj_save_handover('${OPP}', '{"scope": "Bilingual exhibition stand: build, install, two language videos"}'::jsonb, null)`);
  });
  afterAll(async () => db.teardown());


  let IN1 = "", IN2 = "", F1 = "", F2 = "";
  const clear = (user: string, f: string) => call<string>(user, `crm_file_clear_for_project('${f}', true)`);

  it("a PM who also holds Sales still records receipt and reviews a change (receipt is decided by being the named PM, not by Sales reading)", async () => {
    F1 = await file("brief", "stand-drawing-v1.pdf"); await clear(U.sara, F1);
    IN1 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F1}', true)`);
    await call(U.sara, `proj_submit_handover('${H}')`).catch(() => undefined);
    await call(U.jz, `proj_assign_handover_pm('${H}', '${U.mix}')`);
    await call(U.mix, `proj_handover_receive_input('${IN1}')`);
    expect((await admin(`select received_at from crm_handover_inputs where id = '${IN1}'`))[0]).toMatchObject({ received_at: expect.anything() });
    await expect(call(U.sara, `proj_handover_receive_input('${IN1}')`)).rejects.toThrow(/Only the project manager/);           // Sales owner is not the PM
    PROJECT = await call<string>(U.mix, `proj_accept_handover('${H}')`);
    await admin(`insert into proj_project_members (project_id, user_id, role) values ('${PROJECT}', '${U.mem}', 'member'), ('${PROJECT}', '${U.eng}', 'member') on conflict do nothing`);
    F2 = await file("brief", "stand-drawing-v2.pdf"); await clear(U.sara, F2);
    IN2 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F2}', true, 'both', '${IN1}')`);
    await call(U.mix, `proj_handover_review_input('${IN2}', 'checked')`);
    expect((await admin(`select reviewed_at from crm_handover_inputs where id = '${IN2}'`))[0]).toMatchObject({ reviewed_at: expect.anything() });
  });

  it("the project audience is separate from the Sales screen: a member who is also in Sales sees only approved inputs when asking as the project", async () => {
    const F3 = await file("brief", "stand-drawing-v3.pdf"); await clear(U.sara, F3);
    const IN3 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F3}', true, 'both', '${IN2}')`);       // a later change, not yet reviewed
    const asSales = await call<{ id: string }[]>(U.mem, `proj_handover_inputs('${H}')`);                               // the Sales screen: reads everything
    expect(asSales.map((i) => i.id)).toContain(IN3);
    const asProject = await call<{ id: string }[]>(U.mem, `proj_handover_inputs('${H}', true)`);                      // the project screen
    expect(asProject.map((i) => i.id)).not.toContain(IN3);
    expect(asProject.map((i) => i.id)).toContain(IN2);
    await expect(call(U.mem, `proj_handover_input_access('${IN3}', true)`)).rejects.toThrow(/waiting for the project manager/);
    const pmProject = await call<{ id: string }[]>(U.mix, `proj_handover_inputs('${H}', true)`);                       // the PM sees the change to review it
    expect(pmProject.map((i) => i.id)).toContain(IN3);
    await expect(call(U.eng, `proj_handover_inputs('${H}', true)`).then((r: any) => r.map((i: any) => i.id))).resolves.not.toContain(IN3); // eslint-disable-line @typescript-eslint/no-explicit-any
  });

  it("an accepted file is NOT shown as replaced while its replacement awaits review or is unavailable; it is once the replacement is reviewed and valid", async () => {
    const list = async (u: string) => call<{ id: string; replaced_by: string | null }[]>(u, `proj_handover_inputs('${H}', true)`);
    const IN3 = (await admin<{ id: string }>(`select id from crm_handover_inputs where supersedes_input_id = '${IN2}' and withdrawn_at is null`))[0]!.id;
    expect((await list(U.mix)).find((i) => i.id === IN2)?.replaced_by ?? null).toBeNull();                              // awaiting review
    await call(U.mix, `proj_handover_review_input('${IN3}')`);
    expect((await list(U.mix)).find((i) => i.id === IN2)?.replaced_by).toBe(IN3);
    await admin(`update crm_files set deleted_at = now() where id = (select file_id from crm_handover_inputs where id = '${IN3}')`);   // the replacement becomes unavailable
    expect((await list(U.mix)).find((i) => i.id === IN2)?.replaced_by ?? null).toBeNull();                              // the accepted file stays current
    await admin(`update crm_files set deleted_at = null where id = (select file_id from crm_handover_inputs where id = '${IN3}')`);
  });

  it("receipt and review are blocked for a withdrawn, reclassified or unavailable input; the project audience does not see its name or label", async () => {
    const F4 = await file("brief", "secret-priced-name.pdf"); await clear(U.sara, F4);
    const IN4 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F4}', true, 'en', null)`);
    await admin(`update crm_files set purpose = 'purchase_order' where id = '${F4}'`);                                      // reclassified after it was chosen
    await expect(call(U.mix, `proj_handover_receive_input('${IN4}')`)).rejects.toThrow(/no longer available|withdrawn/);
    await expect(call(U.mix, `proj_handover_review_input('${IN4}')`)).rejects.toThrow(/no longer available|withdrawn/);
    const row = (await call<{ id: string; name: string | null; label: string | null; state: string }[]>(U.mix, `proj_handover_inputs('${H}', true)`)).find((i) => i.id === IN4);
    expect(row?.state).toBe("unavailable"); expect(JSON.stringify(row)).not.toMatch(/secret-priced-name/);
    const salesRow = (await call<{ id: string; name: string }[]>(U.sara, `proj_handover_inputs('${H}')`)).find((i) => i.id === IN4);
    expect(salesRow?.name).toBe("secret-priced-name.pdf");                                                                 // Sales still sees what it chose
  });

  it("a PM who lost Projects access (or someone who was never the named PM) can no longer record receipt or review", async () => {
    const F5 = await file("brief", "stand-drawing-v5.pdf"); await clear(U.sara, F5);
    const IN5 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F5}', true, 'en', null)`);
    await admin(`update proj_company_grants set revoked_at = now() where user_id = '${U.mix}' and company_id = '${CO}'`);   // the PM loses Projects access (the handover record cannot be edited once accepted)
    await expect(call(U.mix, `proj_handover_review_input('${IN5}')`)).rejects.toThrow(/Only the project manager/);
    await expect(call(U.mix, `proj_handover_receive_input('${IN5}')`)).rejects.toThrow(/Only the project manager/);
    await expect(call(U.pm2, `proj_handover_review_input('${IN5}')`)).rejects.toThrow(/Only the project manager/);        // and nobody else is the named PM
  });
});
