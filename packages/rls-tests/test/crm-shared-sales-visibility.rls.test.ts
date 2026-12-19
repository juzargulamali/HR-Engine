import { readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Shared Sales visibility (the rule behind PR #132): every ACTIVE Sales member of a company reads that company's enquiries and commercial material, before and after a
// reassignment; reading never grants an action. Fictional data. Everything below is observed as the signed-in person under the normal app role.
const MIG = path.join(path.dirname(new URL(import.meta.url).pathname), "../../../supabase/migrations");
const id = () => randomUUID();
const CO = id(), OTHER_CO = id();
const U = { jz: id(), owner: id(), peer: id(), basic: id(), former: id(), revoked: id(), inactive: id(), foreign: id(), support: id(), pm: id(), tech: id(), member: id(), finance: id(), audit: id() };

describe("Shared Sales visibility: read for every active Sales member of the company, action only for the owner or a founder", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const count = async (user: string, sql: string) => ((await db.asUser(user, async (q) => (await q(sql)).rows)) as unknown[]).length;
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  let OPP = "", FILE = "", PROP = "";

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Shared LLC', 'AE', 'AED'), ('${OTHER_CO}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@shared-visibility.test')`).join(", ")};`);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`
      insert into crm_company_grants (user_id, company_id, capabilities) values
        ('${U.jz}', '${CO}', '{founder}'), ('${U.owner}', '${CO}', '{}'), ('${U.peer}', '${CO}', '{}'), ('${U.basic}', '${CO}', '{}'), ('${U.former}', '${CO}', '{}'),
        ('${U.support}', '${CO}', '{confirm_availability,manage_access}'), ('${U.audit}', '${CO}', '{view_audit}'), ('${U.foreign}', '${OTHER_CO}', '{}');
      insert into crm_company_grants (user_id, company_id, capabilities, revoked_at) values ('${U.revoked}', '${CO}', '{}', now()), ('${U.inactive}', '${CO}', '{}', null);
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.tech}', '${CO}', '{}'), ('${U.member}', '${CO}', '{}');
      update profiles set is_active = false where id = '${U.inactive}';`);
    const org = (await db.asUserCommit(U.jz, async (q) => (await q(`select crm_create_organisation_profile(p_name => 'Fictional Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    OPP = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency, payment_terms)
      values ('${CO}', 'OPP-SV-0001', 'Fictional enquiry', 'qualified', 'direct_client', '${org}', '${U.owner}', '${U.owner}', 123456, 'AED', '50% advance') returning id`))[0]!.id;
    FILE = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by)
      values ('${OPP}', '${CO}', 'file', 'Priced PO', 'po.pdf', '${CO}/${OPP}/${id()}-po.pdf', 'application/pdf', 1000, 'purchase_order', '${U.owner}') returning id`))[0]!.id;
    PROP = (await admin<{ id: string }>(`insert into crm_proposals (opportunity_id, company_id, version, status, file_id, created_by) values ('${OPP}', '${CO}', 1, 'draft', '${FILE}', '${U.owner}') returning id`))[0]!.id;
  });
  afterAll(async () => db.teardown());

  const READERS = ["jz", "owner", "peer", "basic", "former", "support", "audit"] as const;
  const DENIED = ["revoked", "inactive", "foreign", "pm", "tech", "member", "finance"] as const;
  const surfaces = [
    ["the enquiry with its value and payment terms", `select value, payment_terms from crm_opportunities where id = '${"${OPP}"}'`],
    ["the commercial files", `select id from crm_files where opportunity_id = '${"${OPP}"}'`],
    ["the proposals", `select id from crm_proposals where opportunity_id = '${"${OPP}"}'`],
  ] as const;
  const q = (sql: string) => sql.replaceAll("${OPP}", OPP);

  it("every active Sales member of the company reads value, terms, files and proposals; basic salespeople and support-only grants included", async () => {
    for (const u of READERS) for (const [what, sql] of surfaces) expect(await count(U[u], q(sql)), `${u} reads ${what}`).toBe(1);
  });

  it("nobody outside the company's active Sales membership reads any of it (revoked, inactive, other company, PM, technician, project member, finance, anonymous)", async () => {
    for (const u of DENIED) for (const [what, sql] of surfaces) expect(await count(U[u], q(sql)), `${u} reads ${what}`).toBe(0);
    await expect(count(null as unknown as string, q(surfaces[0][1]))).rejects.toThrow(/permission denied/);
  });

  it("reading grants no action: a peer cannot add a proposal, change a proposal, reassign, or attach evidence; the owner and a founder can", async () => {
    await expect(call(U.peer, `crm_add_proposal('${OPP}', 'x', null)`)).rejects.toThrow(/owner|founder|Only/i);
    await expect(call(U.peer, `crm_set_proposal_status('${PROP}', 'sent', current_date)`)).rejects.toThrow(/owner|founder|Only/i);
    await expect(call(U.peer, `crm_assign_owner('${OPP}', '${U.peer}', 'taking it')`)).rejects.toThrow(/permission|assign|Only|not allowed/i);
    await expect(call(U.support, `crm_assign_owner('${OPP}', '${U.support}', 'taking it')`)).rejects.toThrow(/./);
    expect(await call(U.owner, `crm_add_proposal('${OPP}', 'v2', null)`)).toBeTruthy();
  });

  it("what a peer CAN do on main is stated, not hidden: any active same-company Sales member may add an upload or a link on any enquiry (not read-only); removing another person's file, and every other action, stays with the owner or a founder; outsiders can do none of it", async () => {
    const intent = (u: string, name: string) => call(u, `(select quarantine_path from crm_create_upload_intent('${OPP}', '${name}', 'application/pdf', 10, '${name}', 'other', 'x'))`);
    for (const u of ["peer", "basic", "support"] as const) expect(await intent(U[u], `${u}-brief.pdf`), `${u} may start an upload`).toBeTruthy();
    for (const u of ["peer", "basic"] as const) {
      expect(await call(U[u], `crm_register_file('${OPP}', 'link', 'other', 'Link by ${u}', null, null, null, null, 'https://www.example.com/${u}')`), `${u} may add a link`).toBeTruthy();
    }
    for (const u of ["revoked", "inactive", "foreign", "pm", "tech", "member", "finance"] as const) {
      await expect(intent(U[u], `${u}.pdf`), `${u} may not upload`).rejects.toThrow(/./);
      await expect(call(U[u], `crm_register_file('${OPP}', 'link', 'other', 'x', null, null, null, null, 'https://www.example.com/x')`), `${u} may not add a link`).rejects.toThrow(/./);
    }
    // a peer cannot remove a file someone else added
    await expect(call(U.peer, `crm_remove_file('${FILE}')`)).rejects.toThrow(/./);
  });

  it("after a reassignment the peer, the new owner and the FORMER owner all still read; the former owner gains and keeps no action", async () => {
    await admin(`update crm_opportunities set owner_id = '${U.peer}' where id = '${OPP}'`);
    for (const u of ["owner", "peer", "former", "basic", "jz"] as const) for (const [what, sql] of surfaces) expect(await count(U[u], q(sql)), `${u} after reassignment: ${what}`).toBeGreaterThan(0);
    await expect(call(U.owner, `crm_add_proposal('${OPP}', 'late', null)`)).rejects.toThrow(/owner|founder|Only/i);
    expect(await call(U.peer, `crm_add_proposal('${OPP}', 'by new owner', null)`)).toBeTruthy();
    await admin(`update crm_opportunities set owner_id = '${U.owner}' where id = '${OPP}'`);
  });

  it("a revoked grant or a deactivated account loses reading on the next call", async () => {
    await admin(`update crm_company_grants set revoked_at = now() where user_id = '${U.basic}'`);
    expect(await count(U.basic, q(surfaces[0][1]))).toBe(0);
    await admin(`update crm_company_grants set revoked_at = null where user_id = '${U.basic}'`);
    await admin(`update profiles set is_active = false where id = '${U.former}'`);
    expect(await count(U.former, q(surfaces[1][1]))).toBe(0);
    await admin(`update profiles set is_active = true where id = '${U.former}'`);
  });

  it("the audit log stays under its own permission: only view_audit (or a founder through the same capability) reads it, not other Sales members", async () => {
    await admin(`insert into crm_audit_log (table_name, row_id, company_id, action) values ('crm_opportunities', '${OPP}', '${CO}', 'update')`);
    expect(await count(U.audit, `select 1 from crm_audit_log where company_id = '${CO}'`)).toBeGreaterThan(0);
    for (const u of ["owner", "peer", "basic", "former", "support"] as const) expect(await count(U[u], `select 1 from crm_audit_log where company_id = '${CO}'`), u).toBe(0);
  });

  it("a person who is both a Sales member and a project member keeps Sales reading; a project role alone gives none", async () => {
    await admin(`insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.peer}', '${CO}', '{}') on conflict do nothing`);
    expect(await count(U.peer, q(surfaces[0][1]))).toBe(1);
    expect(await count(U.member, q(surfaces[0][1]))).toBe(0);
  });
});

describe("Enquiry document checklist: read by every Sales member, changed only by the owner or a founder", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async <T = unknown>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const count = async (user: string, sql: string) => ((await db.asUser(user, async (q) => (await q(sql)).rows)) as unknown[]).length;
  const A = id(), B = id(), CO2 = id(), OWN = id(), PEER = id(), OUT = id();
  let OPP = "", FILE = "", WSID = "", UP = "";
  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO2}', 'Fictional Checklist LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${A}', 'a@chk.test'), ('${B}', 'b@chk.test'), ('${OWN}', 'o@chk.test'), ('${PEER}', 'p@chk.test'), ('${OUT}', 'x@chk.test');`);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    await admin(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${A}', '${CO2}', '{founder}'), ('${OWN}', '${CO2}', '{}'), ('${PEER}', '${CO2}', '{}')`);
    const org = (await db.asUserCommit(A, async (q) => (await q(`select crm_create_organisation_profile(p_name => 'Fictional Checklist Client', p_roles => '{client}', p_country_code => 'AE') as id`)).rows[0] as { id: string })).id;
    OPP = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, currency) values ('${CO2}', 'OPP-CK-0001', 'Fictional', 'qualified', 'direct_client', '${org}', '${OWN}', '${OWN}', 'AED') returning id`))[0]!.id;
    FILE = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${OPP}', '${CO2}', 'file', 'f', 'f.pdf', '${CO2}/${OPP}/${id()}-f.pdf', 'application/pdf', 10, 'brief', '${OWN}') returning id`))[0]!.id;
    for (const m of ["20270124000300_proj_file_reference_guard.sql", "20270124000400_handover_inputs.sql", "20270124000500_file_integration_foundation.sql", "20270124000600_enquiry_file_requests.sql"]) await db.applyMigration(m);
  });
  afterAll(async () => db.teardown());
  it("owner saves, a peer reads but cannot change, an outsider reads nothing; a received item must name an existing file; no duplicate upload is needed", async () => {
    await call(OWN, `crm_file_request_save('${OPP}', 'Client brief', 'client_brief', 'awaiting_client', 'Chase on Sunday', null, null)`);
    await expect(call(OWN, `crm_file_request_save('${OPP}', 'Client brief', 'client_brief', 'received', null, null, null)`)).rejects.toThrow(/received_has_file/);
    await call(OWN, `crm_file_request_save('${OPP}', 'Client brief', 'client_brief', 'received', null, '${FILE}', null)`);
    expect(await admin(`select 1 from crm_file_requests where opportunity_id = '${OPP}'`)).toHaveLength(1);        // same label: updated, not duplicated
    expect(await count(PEER, `select * from crm_file_requests`)).toBe(1);
    await expect(call(PEER, `crm_file_request_save('${OPP}', 'Drawing', 'technical_drawing', 'awaiting_client', null, null, null)`)).rejects.toThrow(/Only the owner/);
    await expect(call(OUT, `crm_file_request_remove('${(await admin<{ id: string }>(`select id from crm_file_requests`))[0]!.id}')`)).rejects.toThrow(/Only the owner/);
    expect(await count(OUT, `select * from crm_file_requests`)).toBe(0);
    await expect(call(A, `crm_file_request_save('${OPP}', 'Drawing', 'technical_drawing', 'awaiting_client', null, null, '${OUT}')`)).rejects.toThrow(/Sales team/);
    expect(await call(A, `crm_file_request_save('${OPP}', 'Drawing', 'technical_drawing', 'needs_revision', 'Ask for DWG', null, '${PEER}')`)).toBeTruthy();    // a founder may
  });

  it("a file saved in the Microsoft folder attaches as ONE link row with its exact revision; changed and missing are reported; a peer or an off switch cannot attach", async () => {
    const att = (who: string, ver: string, item = "cloud-1", file = UP) => admin<{ v: string }>(`select crm_file_attach_cloud('${who}', '${OPP}', '${WSID}', '${item}', '${ver}', '${file}', 'brief.pdf', 1234) as v`);
    await admin(`grant select, insert, update, delete on all tables in schema public to authenticated`);
    UP = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${OPP}', '${CO2}', 'file', 'brief.pdf', 'brief.pdf', '${CO2}/${OPP}/${id()}-brief.pdf', 'application/pdf', 1234, 'brief', '${OWN}') returning id`))[0]!.id;
    await expect(att(OWN, "current:v1")).rejects.toThrow();                                    // no workspace yet, switch off
    await admin(`insert into file_integration_settings (company_id, microsoft_enabled, tenant_ref, site_ref, library_ref) values ('${CO2}', true, 't', 's', 'd')`);
    const path = (await admin<{ p: string }>(`select file_canonical_path('enquiry', '${OPP}') as p`))[0]!.p;
    WSID = (await admin<{ v: string }>(`select file_workspace_bind('${OWN}', 'enquiry', '${OPP}', 't', 's', 'd', 'root-1', '${path}') as v`))[0]!.v;
    await expect(att(PEER, "current:v1")).rejects.toThrow(/Not allowed|owner/i);                 // a peer reads, never attaches
    const first = (await att(OWN, "current:v1"))[0]!.v; const again = (await att(OWN, "current:v1"))[0]!.v;
    expect(again).toBe(first);                                                                   // the same revision twice is one file
    expect(await admin(`select 1 from crm_files where id = '${first}' and kind = 'file' and purpose = 'brief'`)).toHaveLength(1);
    expect(await admin(`select 1 from crm_file_cloud_items where file_id = '${first}' and version_id = 'current:v1'`)).toHaveLength(1);
    await call(OWN, `crm_file_request_save('${OPP}', 'Cloud brief', 'client_brief', 'received', null, '${first}', null)`);
    const st = async () => (await call<{ file_id: string; state: string }[] | null>(PEER, `(select json_agg(s) from crm_file_cloud_states('${OPP}') s)`))?.map((x) => x.state);
    await admin(`select file_item_ref_record('${OWN}', '${WSID}', 'cloud-1', 'enquiry_file', null, null, 'brief.pdf', 'e1', 'current:v1', 1234, 'matched')`);
    expect(await st()).toEqual(["current"]);
    await admin(`select file_item_ref_record('${OWN}', '${WSID}', 'cloud-1', 'enquiry_file', null, null, 'brief.pdf', 'e2', 'current:v2', 1234, 'matched')`);
    expect(await st()).toEqual(["changed"]);                                                     // a changed revision is shown, never silently replaced
    await admin(`select file_item_ref_record('${OWN}', '${WSID}', 'cloud-1', 'enquiry_file', null, null, 'brief.pdf', 'e2', 'current:v2', 1234, 'missing')`);
    expect(await st()).toEqual(["missing"]);
    expect(await count(OUT, `select * from crm_file_cloud_items`)).toBe(0);
  });

  it("two simultaneous attaches of one revision are decided before any side effect: one claimed, one busy; then done reuses the file; a definite refusal releases; a stale claim is taken over; a removed copy may be attached again", async () => {
    const claim = async (who: string, item: string, ver: string) => (await admin<{ v: { state: string; file_id?: string } }>(`select crm_file_cloud_claim('${who}', '${OPP}', '${WSID}', '${item}', '${ver}') as v`))[0]!.v;
    const objects = async () => Number((await admin<{ n: string }>(`select count(*) as n from crm_files where opportunity_id = '${OPP}' and kind = 'file'`))[0]!.n);
    const before = await objects();
    const both = await Promise.all([claim(OWN, "cloud-2", "v1"), claim(OWN, "cloud-2", "v1")]);
    expect(both.map((x) => x.state).sort()).toEqual(["busy", "claimed"]);                      // exactly one may store bytes
    await expect(admin(`select crm_file_cloud_claim('${PEER}', '${OPP}', '${WSID}', 'cloud-2', 'v1')`)).rejects.toThrow(/Only the owner/);   // a peer cannot claim
    // a definite refusal (nothing stored) releases the claim, and the next try starts clean
    await admin(`select crm_file_cloud_release('${OWN}', '${WSID}', 'cloud-2', 'v1')`);
    expect((await claim(OWN, "cloud-2", "v1")).state).toBe("claimed");
    // the reply was lost after the file was registered: the retry finds the finished file and reuses it
    const up = (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${OPP}', '${CO2}', 'file', 'two.pdf', 'two.pdf', '${CO2}/${OPP}/${id()}-two.pdf', 'application/pdf', 99, 'brief', '${OWN}') returning id`))[0]!.id;
    const fid = (await admin<{ v: string }>(`select crm_file_attach_cloud('${OWN}', '${OPP}', '${WSID}', 'cloud-2', 'v1', '${up}', 'two.pdf', 99) as v`))[0]!.v;
    expect(fid).toBe(up);
    const retry = await claim(OWN, "cloud-2", "v1");
    expect(retry).toMatchObject({ state: "done", file_id: up });
    expect(await objects()).toBe(before + 1);                                                  // one stored file, never a second
    expect(await admin(`select 1 from crm_file_cloud_items where drive_item_id = 'cloud-2'`)).toHaveLength(1);
    // a claim left behind by a crashed attempt is taken over after five minutes, not before
    await claim(OWN, "cloud-3", "v1");
    expect((await claim(OWN, "cloud-3", "v1")).state).toBe("busy");
    await admin(`update crm_file_cloud_claims set claimed_at = now() - interval '6 minutes' where drive_item_id = 'cloud-3'`);
    expect((await claim(OWN, "cloud-3", "v1")).state).toBe("claimed");
    // the saved copy was removed from the checklist: the same revision may be attached again, with the old binding cleared
    await admin(`update crm_files set deleted_at = now() where id = '${up}'`);
    expect((await claim(OWN, "cloud-2", "v1")).state).toBe("claimed");
    expect(await admin(`select 1 from crm_file_cloud_items where file_id = '${up}'`)).toHaveLength(0);
    expect(await admin(`select 1 from crm_files where id = '${up}'`)).toHaveLength(1);        // history is kept: the row is only marked removed
  });

  it("interrupted attaches recover: after registration before binding, after binding before the checklist save, and a late older attempt can never touch a newer claim", async () => {
    type Cl = { state: string; file_id?: string; token?: string; stale_path?: string };
    const claim = async (item: string) => (await admin<{ v: Cl }>(`select crm_file_cloud_claim('${OWN}', '${OPP}', '${WSID}', '${item}', 'v1') as v`))[0]!.v;
    const note = (item: string, tok: string, path: string) => admin(`select crm_file_cloud_note_path('${OWN}', '${WSID}', '${item}', 'v1', '${tok}', '${path}')`);
    const age = (item: string) => admin(`update crm_file_cloud_claims set claimed_at = now() - interval '6 minutes' where drive_item_id = '${item}'`);
    const files = async () => Number((await admin<{ n: string }>(`select count(*) as n from crm_files where opportunity_id = '${OPP}' and kind = 'file'`))[0]!.n);
    const reg = async (path: string) => (await admin<{ id: string }>(`insert into crm_files (opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${OPP}', '${CO2}', 'file', 'r.pdf', 'r.pdf', '${path}', 'application/pdf', 50, 'brief', '${OWN}') returning id`))[0]!.id;
    // 1. registered, then the connection dropped before the Microsoft binding
    const c1 = await claim("cloud-6"); expect(c1.state).toBe("claimed");
    const path = `${CO2}/${OPP}/${id()}-r.pdf`; await note("cloud-6", c1.token!, path); const reg1 = await reg(path);
    expect((await claim("cloud-6")).state).toBe("busy");                                          // not yet recoverable: no second attempt starts
    const f0 = await files(); await age("cloud-6");
    const c2 = await claim("cloud-6");
    expect(c2).toMatchObject({ state: "done", file_id: reg1 }); expect(c2.token).not.toBe(c1.token);   // recovered: the registered file is reused, nothing is stored again
    expect(await files()).toBe(f0);
    await expect(note("cloud-6", c1.token!, "x/y.pdf")).rejects.toThrow(/replaced by a newer/);   // the older attempt, waking late, is refused
    await expect(admin(`select crm_file_attach_cloud('${OWN}', '${OPP}', '${WSID}', 'cloud-6', 'v1', '${reg1}', 'r.pdf', 50, '${c1.token}')`)).rejects.toThrow(/replaced by a newer/);
    await admin(`select crm_file_cloud_release('${OWN}', '${WSID}', 'cloud-6', 'v1', '${c1.token}')`);   // a stale release changes nothing
    expect(await admin(`select 1 from crm_file_cloud_claims where drive_item_id = 'cloud-6'`)).toHaveLength(1);
    await admin(`select crm_file_attach_cloud('${OWN}', '${OPP}', '${WSID}', 'cloud-6', 'v1', '${reg1}', 'r.pdf', 50, '${c2.token}')`);
    expect(await admin(`select 1 from crm_file_cloud_items where drive_item_id = 'cloud-6'`)).toHaveLength(1);
    // 2. bound, then the checklist save failed: an explicit repeat reuses the file and binds nothing twice
    expect(await claim("cloud-6")).toMatchObject({ state: "done", file_id: reg1 });
    await admin(`select crm_file_attach_cloud('${OWN}', '${OPP}', '${WSID}', 'cloud-6', 'v1', '${reg1}', 'r.pdf', 50)`);
    expect(await admin(`select 1 from crm_file_cloud_items where drive_item_id = 'cloud-6'`)).toHaveLength(1);
    expect(await files()).toBe(f0);
    // 3. the dead attempt never registered anything: the takeover hands back its unreferenced path to clean up and starts clean
    const d1 = await claim("cloud-7"); const lost = `${CO2}/${OPP}/${id()}-lost.pdf`; await note("cloud-7", d1.token!, lost);
    await age("cloud-7"); const d2 = await claim("cloud-7");
    expect(d2).toMatchObject({ state: "claimed", stale_path: lost }); expect(d2.token).not.toBe(d1.token);
    await admin(`select crm_file_cloud_release('${OWN}', '${WSID}', 'cloud-7', 'v1', '${d1.token}')`);   // the old attempt's cleanup does not release the new claim
    expect(await admin(`select 1 from crm_file_cloud_claims where drive_item_id = 'cloud-7'`)).toHaveLength(1);
    await admin(`select crm_file_cloud_release('${OWN}', '${WSID}', 'cloud-7', 'v1', '${d2.token}')`);
    expect(await admin(`select 1 from crm_file_cloud_claims where drive_item_id = 'cloud-7'`)).toHaveLength(0);
    expect((await claim("cloud-7")).state).toBe("claimed");                                       // never indefinitely busy
  });
});
