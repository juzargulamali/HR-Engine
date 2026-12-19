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
const U = { jz: id(), rf: id(), sara: id(), omar: id(), pm: id(), eng: id(), crew: id(), outsider: id() };
const M3 = "20270124000300_proj_file_reference_guard.sql";

describe("Handover inputs: chosen, cleared, received", () => {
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
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.rf}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.omar}', '${CO}', '{}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.jz}', '${CO}', '{founder}'), ('${U.pm}', '${CO}', '{}'), ('${U.eng}', '${CO}', '{}'), ('${U.crew}', '${CO}', '{}'), ('${U.sara}', '${CO}', '{}');`);
    for (const f of [M3, "20270124000400_handover_inputs.sql", "20270124000500_file_integration_foundation.sql", "20270124000600_enquiry_file_requests.sql"]) await db.applyMigration(f);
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

  const clear = (user: string, f: string, confirm = true) => call<string>(user, `crm_file_clear_for_project('${f}', ${confirm})`);

  it("nothing is selected by default; a same-company Sales peer can READ the list but cannot clear or choose", async () => {
    expect(await admin(`select 1 from crm_handover_inputs`)).toHaveLength(0);
    await expect(call(U.omar, `crm_file_clear_for_project('${F_BRIEF}', true)`)).rejects.toThrow(/Only the owner of the enquiry or a founder/);
    await expect(call(U.omar, `crm_handover_select_input('${H}', '${F_BRIEF}', true)`)).rejects.toThrow(/Only the owner of the enquiry or a founder/);
    expect(await call<unknown[]>(U.omar, `proj_handover_inputs('${H}')`)).toEqual([]);   // reading is allowed (empty, not an error)
  });

  it("a file must be separately CLEARED first; a PO, a spreadsheet, and a proposal-linked file labelled brief are refused", async () => {
    await expect(call(U.sara, `crm_handover_select_input('${H}', '${F_BRIEF}', true)`)).rejects.toThrow(/has not been cleared/);
    await expect(clear(U.sara, F_BRIEF, false)).rejects.toThrow(/Confirm that everyone/);
    await expect(clear(U.sara, F_PO)).rejects.toThrow(/priced, proposal-linked or authorising/);
    await expect(clear(U.sara, F_SHEET)).rejects.toThrow(/Only a file classified as the client brief/);
    await admin(`insert into crm_proposals (opportunity_id, company_id, version, status, file_id, created_by) values ('${OPP}', '${CO}', 1, 'draft', '${F_DUAL}', '${U.sara}')`);
    await expect(clear(U.sara, F_DUAL)).rejects.toThrow(/priced, proposal-linked or authorising/);        // tagged brief, but it is the proposal
    await expect(call(U.sara, `crm_handover_select_input('${H}', '${F_DUAL}', true)`)).rejects.toThrow(/has not been cleared/);
    expect(await admin(`select 1 from crm_handover_inputs where handover_id = '${H}'`)).toHaveLength(0);
  });

  it("the owner clears and chooses a brief and a drawing (retry is the same choice); clearing by a peer is refused", async () => {
    await clear(U.sara, F_BRIEF); await clear(U.sara, F_DRAWING);
    IN_BRIEF = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F_BRIEF}', true)`);
    IN_DRAWING = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F_DRAWING}', true)`);
    expect(await call<string>(U.sara, `crm_handover_select_input('${H}', '${F_BRIEF}', true)`)).toBe(IN_BRIEF);
    expect(await admin(`select 1 from crm_handover_inputs where handover_id = '${H}'`)).toHaveLength(2);
    expect(await rows(U.omar, `select * from crm_handover_inputs`)).toHaveLength(2);        // the peer reads the same selection
    await expect(call(U.omar, `crm_handover_withdraw_input('${IN_BRIEF}')`)).rejects.toThrow(/Only the owner of the enquiry or a founder/);
  });

  it("a founder may act too; a PM, a project member and a peer may not", async () => {
    await expect(call(U.pm, `crm_file_clear_for_project('${F_CLEAN}', true)`)).rejects.toThrow(/Not found|Only the owner|permission|Not allowed/);
    await expect(call(U.omar, `crm_file_clear_for_project('${F_CLEAN}', true)`)).rejects.toThrow(/Only the owner/);
    await clear(U.rf, F_CLEAN);
    const id2 = await call<string>(U.rf, `crm_handover_select_input('${H}', '${F_CLEAN}', true)`);
    await call(U.rf, `crm_handover_withdraw_input('${id2}')`);
  });

  it("before the PM is assigned nobody on the project side can preview", async () => {
    await expect(call(U.pm, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
    await call(U.sara, `proj_submit_handover('${H}')`);
    await call(U.jz, `proj_assign_handover_pm('${H}', '${U.pm}')`);
  });

  it("the PM previews exactly the chosen files (no PO, no sheet, no path), and can open them; others cannot", async () => {
    const list = await call<{ file_id: string; state: string; storage_path?: string }[]>(U.pm, `proj_handover_inputs('${H}')`);
    expect(list.map((i) => i.file_id).sort()).toEqual([F_BRIEF, F_DRAWING].sort());
    expect(JSON.stringify(list)).not.toMatch(/storage_path|priced-po|priced-boq|90000|PO-9981/);
    expect(await call(U.pm, `proj_handover_input_access('${IN_DRAWING}')`)).toMatchObject({ name: "stand-drawing-v1.pdf" });
    expect(await call(U.omar, `proj_handover_input_access('${IN_DRAWING}')`)).toMatchObject({ name: "stand-drawing-v1.pdf" });   // a Sales peer reads the same chosen file
    await expect(call(U.eng, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
    expect(await rows(U.pm, `select * from crm_files`)).toHaveLength(0);                       // the PM still has no browsing of the enquiry's files
    expect(await rows(U.pm, `select * from crm_handover_inputs`)).toHaveLength(0);
  });

  it("the PM records receipt (idempotent) separately from accepting; clarification lets Sales change the choice", async () => {
    await call(U.pm, `proj_handover_receive_input('${IN_BRIEF}', 'Got it')`);
    await call(U.pm, `proj_handover_receive_input('${IN_BRIEF}', 'again')`);
    const r = (await admin<{ received_at: string | null; received_note: string | null }>(`select received_at, received_note from crm_handover_inputs where id = '${IN_BRIEF}'`))[0]!;
    expect(r.received_at).not.toBeNull(); expect(r.received_note).toBe("Got it");
    expect(await admin(`select 1 from proj_handovers where id = '${H}' and status = 'accepted'`)).toHaveLength(0);
    await expect(call(U.omar, `proj_handover_receive_input('${IN_DRAWING}')`)).rejects.toThrow(/Only the project manager/);
    await call(U.pm, `proj_request_handover_clarification('${H}', 'Drawing is old, please send the new one')`);
    await expect(call(U.sara, `crm_handover_select_input('${H}', '${F_DRAWING}', true)`)).resolves.toBe(IN_DRAWING);
  });

  it("a changed drawing is a NEW file and needs a NEW decision; the old one can be withdrawn and then cannot be opened", async () => {
    F_DRAWING2 = await file("brief", "stand-drawing-v2.pdf");
    await clear(U.sara, F_DRAWING2);
    const before = await call<{ file_id: string }[]>(U.pm, `proj_handover_inputs('${H}')`);
    expect(before.map((i) => i.file_id)).not.toContain(F_DRAWING2);
    await call(U.sara, `crm_handover_withdraw_input('${IN_DRAWING}')`);
    const in2 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F_DRAWING2}', true)`);
    await expect(call(U.pm, `proj_handover_input_access('${IN_DRAWING}')`)).rejects.toThrow(/withdrawn/);
    expect(await call(U.pm, `proj_handover_input_access('${in2}')`)).toMatchObject({ name: "stand-drawing-v2.pdf" });
    const list = await call<{ file_id: string }[]>(U.pm, `proj_handover_inputs('${H}')`);
    expect(list.map((i) => i.file_id).sort()).toEqual([F_BRIEF, F_DRAWING2].sort());
  });

  it("after acceptance every active project member reads the chosen inputs (any department); a crew-only person and an outsider do not", async () => {
    await call(U.sara, `proj_submit_handover('${H}')`).catch(() => undefined);
    await call(U.jz, `proj_assign_handover_pm('${H}', '${U.pm}')`);
    PROJECT = await call<string>(U.pm, `proj_accept_handover('${H}')`);
    await admin(`insert into proj_project_members (project_id, user_id, role) values ('${PROJECT}', '${U.eng}', 'member') on conflict do nothing`);
    expect((await call<unknown[]>(U.eng, `proj_handover_inputs('${H}')`)).length).toBe(2);
    await expect(call(U.crew, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
    await expect(call(U.outsider, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
    await expect(call(U.eng, `crm_handover_select_input('${H}', '${F_SHEET}', true)`)).rejects.toThrow(/Only the owner|Not allowed/);
  });

  it("a later file after acceptance is a CHANGE: members do not see it until the PM reviews it; the file it replaces stays available; language is recorded", async () => {
    const F3 = await file("brief", "stand-drawing-v3.pdf");
    await clear(U.sara, F3);
    await expect(call(U.sara, `crm_handover_select_input('${H}', '${F3}', true, 'fr', null)`)).rejects.toThrow(/Language must be/);
    const cur = (await admin<{ id: string }>(`select id from crm_handover_inputs where file_id = '${F_DRAWING2}' and withdrawn_at is null`))[0]!.id;
    await admin(`update crm_handover_inputs set language = 'ar' where id = '${cur}'`);       // the file it replaces is the Arabic one; a replacement keeps that language
    const in3 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${F3}', true, 'ar', '${cur}')`);
    const asMember = await call<{ id: string; state: string }[]>(U.eng, `proj_handover_inputs('${H}')`);
    expect(asMember.find((i) => i.id === in3)).toBeUndefined();                                  // not yet reviewed
    expect(asMember.find((i) => i.id === cur)).toBeTruthy();                                     // the old one is preserved
    await expect(call(U.eng, `proj_handover_input_access('${in3}')`)).rejects.toThrow(/waiting for the project manager/);
    const asPm = await call<{ id: string; review_state: string; language: string; replaces: string | null }[]>(U.pm, `proj_handover_inputs('${H}')`);
    expect(asPm.find((i) => i.id === in3)).toMatchObject({ review_state: "awaiting_review", language: "ar", replaces: cur });
    expect(asPm.find((i) => i.id === cur)).toMatchObject({ review_state: "with_handover" });
    await expect(call(U.eng, `proj_handover_review_input('${in3}')`)).rejects.toThrow(/Only the project manager/);
    await expect(call(U.omar, `proj_handover_review_input('${in3}')`)).rejects.toThrow(/Only the project manager/);
    await expect(call(U.pm, `proj_handover_review_input('${cur}')`)).rejects.toThrow(/needs no review/);
    await call(U.pm, `proj_handover_review_input('${in3}', 'Checked against site')`);
    const after = await call<{ id: string; review_state: string; replaced_by: string | null }[]>(U.eng, `proj_handover_inputs('${H}')`);
    expect(after.find((i) => i.id === in3)).toMatchObject({ review_state: "reviewed" });
    expect(after.find((i) => i.id === cur)).toMatchObject({ replaced_by: in3 });
    expect(await call(U.eng, `proj_handover_input_access('${in3}')`)).toMatchObject({ name: "stand-drawing-v3.pdf" });
    await expect(call(U.sara, `crm_handover_select_input('${H}', '${F3}', true, 'en', '${randomUUID()}')`)).rejects.toThrow(/not on this handover|Not allowed|cleared/);
  });

  it("removing a project member ends their reading on the next call; a removed file shows as unavailable, not empty", async () => {
    await admin(`update proj_project_members set removed_at = now() where project_id = '${PROJECT}' and user_id = '${U.eng}'`);
    await expect(call(U.eng, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
    await admin(`update crm_files set deleted_at = now() where id = '${F_BRIEF}'`);
    const list = await call<{ file_id: string; state: string }[]>(U.pm, `proj_handover_inputs('${H}')`);
    expect(list.find((i) => i.file_id === F_BRIEF)?.state).toBe("unavailable");
    await expect(call(U.pm, `proj_handover_input_access('${IN_BRIEF}')`)).rejects.toThrow(/no longer available/);
  });

  it("re-tagging or linking a chosen file to a proposal later stops access at once (recheck on open), and so does revoking the clearance", async () => {
    const in2 = (await admin<{ id: string }>(`select id from crm_handover_inputs where file_id = '${F_DRAWING2}' and withdrawn_at is null`))[0]!.id;
    expect(await call(U.pm, `proj_handover_input_access('${in2}')`)).toBeTruthy();
    await admin(`update crm_files set purpose = 'proposal' where id = '${F_DRAWING2}'`);
    await expect(call(U.pm, `proj_handover_input_access('${in2}')`)).rejects.toThrow(/no longer available/);
    expect((await call<{ state: string; file_id: string }[]>(U.pm, `proj_handover_inputs('${H}')`)).find((i) => i.file_id === F_DRAWING2)?.state).toBe("unavailable");
    await admin(`update crm_files set purpose = 'brief' where id = '${F_DRAWING2}'`);
    expect(await call(U.pm, `proj_handover_input_access('${in2}')`)).toBeTruthy();
    await call(U.sara, `crm_file_clearance_revoke('${F_DRAWING2}')`);
    await expect(call(U.pm, `proj_handover_input_access('${in2}')`)).rejects.toThrow(/no longer available/);
  });

  it("one eligibility rule: an unclassified Other file, an unlinked BOQ left as Other, a quotation image, linked originals are refused to clear AND are not offered; the safe export (brief, exact file, audience confirmed) works", async () => {
    const other = await file("other", "unclassified-notes.pdf"); const boq = await file("other", "boq-unclear-pricing.pdf"); const qimg = await file("brief", "quote-line-image.png", "image/png");
    const authorised = await file("authorised_email", "client-ok-email.pdf");
    const q = (await admin<{ id: string }>(`insert into crm_proposals (opportunity_id, company_id, version, status, created_by) values ('${OPP}', '${CO}', 9, 'draft', '${U.sara}') returning id`))[0]!.id;
    await admin(`insert into crm_quotations (proposal_id, opportunity_id, company_id, reference, currency) values ('${q}', '${OPP}', '${CO}', 'Q-HI-0009', 'AED')`);
    const sec = (await admin<{ id: string }>(`insert into crm_quotation_sections (proposal_id, company_id, title) values ('${q}', '${CO}', 'Fictional') returning id`))[0]!.id;
    await admin(`insert into crm_quotation_lines (proposal_id, section_id, company_id, description, quantity, unit_price, image_file_id) values ('${q}', '${sec}', '${CO}', 'Fictional line', 1, 10, '${qimg}')`);
    for (const f of [other, boq, authorised, qimg]) { await expect(clear(U.sara, f)).rejects.toThrow(/Only a file classified|priced, proposal-linked/); await expect(call(U.sara, `crm_handover_select_input('${H}', '${f}', true)`)).rejects.toThrow(/has not been cleared/); }
    // the ACTUAL picker (what the owner is shown): a quotation image tagged as a brief, a direct proposal attachment tagged as a brief and a clean brief are all present together
    const propAtt = await file("brief", "proposal-attachment.pdf");
    const q2 = (await admin<{ id: string }>(`insert into crm_proposals (opportunity_id, company_id, version, status, file_id, created_by) values ('${OPP}', '${CO}', 10, 'draft', '${propAtt}', '${U.sara}') returning id`))[0]!.id;
    void q2;
    const safe = await file("brief", "technical-export-clean.pdf");
    const offered = (await call<{ id: string }[]>(U.sara, `(select json_agg(o) from crm_handover_offerable_files('${OPP}') o)`)).map((o) => o.id);
    expect(offered).toContain(safe); expect(offered).not.toContain(qimg); expect(offered).not.toContain(propAtt); expect(offered).not.toContain(other); expect(offered).not.toContain(boq); expect(offered).not.toContain(authorised);
    for (const f of offered.filter((x) => x !== safe)) expect(await clear(U.sara, f)).toBeTruthy();                                         // everything offered can actually be cleared: nothing fails after the owner confirms
    await expect(call(U.outsider, `crm_handover_offerable_files('${OPP}')`)).rejects.toThrow(/Not allowed/);
    const c = await clear(U.sara, safe); expect(c).toBeTruthy();
    const ok = await call<string>(U.sara, `crm_handover_select_input('${H}', '${safe}', true, 'en')`); expect(ok).toBeTruthy();
    await call(U.sara, `crm_handover_withdraw_input('${ok}')`);
  });

  it("an English replacement cannot silently supersede a separate Arabic (or both-language) input", async () => {
    const ar = await file("brief", "arabic-brief.pdf"); const en = await file("brief", "english-brief-v2.pdf");
    await clear(U.sara, ar); await clear(U.sara, en);
    const arIn = await call<string>(U.sara, `crm_handover_select_input('${H}', '${ar}', true, 'ar')`);
    await expect(call(U.sara, `crm_handover_select_input('${H}', '${en}', true, 'en', '${arIn}')`)).rejects.toThrow(/same language/);
    const enIn = await call<string>(U.sara, `crm_handover_select_input('${H}', '${en}', true, 'en')`);   // a separate input, replaces nothing
    expect(enIn).toBeTruthy();
    const ins = await admin<{ supersedes_input_id: string | null }>(`select supersedes_input_id from crm_handover_inputs where id = '${enIn}'`);
    expect(ins[0]!.supersedes_input_id).toBeNull();
    await call(U.sara, `crm_handover_withdraw_input('${arIn}')`); await call(U.sara, `crm_handover_withdraw_input('${enIn}')`);
  });

  it("one current version per replacement chain: V1 accepted, V2 and V3 both sent for V1, reviewed in reverse order, a stale selection, withdrawals, other languages and files untouched", async () => {
    await admin(`update proj_project_members set removed_at = null where project_id = '${PROJECT}' and user_id = '${U.eng}'`);   // a project member again
    const mk = async (name: string) => { const f = await file("brief", name); await clear(U.sara, f); return f; };
    const pick = (f: string, lang: string, repl: string | null) => call<string>(U.sara, `crm_handover_select_input('${H}', '${f}', true, '${lang}', ${repl ? `'${repl}'` : "null"})`);
    const view = (u: string) => call<{ id: string; state: string; replaced_by: string | null; replaces: string | null; review_state: string }[]>(u, `proj_handover_inputs('${H}')`);
    // the files that are CURRENT for members among a set of inputs: visible, available and replaced by nothing
    const current = async (ids: string[]) => (await view(U.eng)).filter((i) => ids.includes(i.id) && i.state === "available" && !i.replaced_by).map((i) => i.id).sort();
    const v1f = await mk("chain-v1.pdf"), v2f = await mk("chain-v2.pdf"), v3f = await mk("chain-v3.pdf"), v4f = await mk("chain-v4.pdf");
    const v1 = await pick(v1f, "en", null); await call(U.pm, `proj_handover_review_input('${v1}')`);       // V1 accepted
    const ar = await pick(await mk("chain-ar.pdf"), "ar", null); await call(U.pm, `proj_handover_review_input('${ar}')`);   // another language, own chain
    const other = (await admin<{ id: string }>(`select id from crm_handover_inputs where file_id = '${F_BRIEF}' and withdrawn_at is null`))[0]?.id;
    expect(await current([v1])).toEqual([v1]);
    const v2 = await pick(v2f, "en", v1);
    expect(await current([v1, v2])).toEqual([v1]);                                                          // pending: the accepted V1 stays current for members
    const v3 = await pick(v3f, "en", v1);                                                                    // V3 also targets V1 while V2 is pending
    expect((await admin<{ s: string }>(`select supersedes_input_id as s from crm_handover_inputs where id = '${v3}'`))[0]!.s).toBe(v2);   // the stale target is moved to the end of the chain
    expect(await current([v1, v2, v3])).toEqual([v1]);
    await call(U.pm, `proj_handover_review_input('${v3}')`);                                                // reviewed in reverse order: V3 first
    expect(await current([v1, v2, v3])).toEqual([v3]);
    await call(U.pm, `proj_handover_review_input('${v2}')`);
    expect(await current([v1, v2, v3])).toEqual([v3]);                                                      // V2 reviewed later never competes with V3
    const asPm = await view(U.pm);
    for (const id of [v1, v2, v3]) expect(await admin(`select 1 from crm_handover_inputs where id = '${id}'`)).toHaveLength(1);   // history kept
    expect(asPm.filter((i) => [v1, v2, v3].includes(i.id) && !i.replaced_by).map((i) => i.id)).toEqual([v3]);   // the PM sees the same single current file
    // a stale selection (still pointing at V1 after V3 is current) joins the end of the chain and, once reviewed, is the only current one
    const v4 = await pick(v4f, "en", v1);
    expect((await admin<{ s: string }>(`select supersedes_input_id as s from crm_handover_inputs where id = '${v4}'`))[0]!.s).toBe(v3);
    expect(await current([v1, v2, v3, v4])).toEqual([v3]);
    await call(U.pm, `proj_handover_review_input('${v4}')`);
    expect(await current([v1, v2, v3, v4])).toEqual([v4]);
    // withdrawn replacements: the last good version becomes current again, through a withdrawn middle link too
    await call(U.sara, `crm_handover_withdraw_input('${v4}')`);
    expect(await current([v1, v2, v3, v4])).toEqual([v3]);
    await call(U.sara, `crm_handover_withdraw_input('${v3}')`);
    expect(await current([v1, v2, v3, v4])).toEqual([v2]);
    await call(U.sara, `crm_handover_withdraw_input('${v2}')`);
    expect(await current([v1, v2, v3, v4])).toEqual([v1]);
    // an unavailable replacement (clearance revoked) leaves the accepted file current
    const v5f = await mk("chain-v5.pdf"); const v5 = await pick(v5f, "en", v1); await call(U.pm, `proj_handover_review_input('${v5}')`);
    expect(await current([v1, v5])).toEqual([v5]);
    await admin(`update crm_file_clearances set revoked_at = now() where file_id = '${v5f}' and revoked_at is null`);
    expect(await current([v1, v5])).toEqual([v1]);
    // other language and unrelated files are untouched
    expect(await current([ar])).toEqual([ar]);
    if (other) expect((await view(U.eng)).find((i) => i.id === other)).toMatchObject({ replaced_by: null });
    // the Arabic chain is independent: an English file cannot be moved onto it by a stale target
    await expect(pick(await mk("chain-wrong.pdf"), "en", ar)).rejects.toThrow(/same language/);
  });

  it("a withdrawn stale target is refused with a refresh message; the chain keeps ONE current version in either review order, with equal, reversed and concurrent choices", async () => {
    const mk = async (name: string) => { const f = await file("brief", name); await clear(U.sara, f); return f; };
    const pick = (f: string, repl: string | null, lang = "en") => call<string>(U.sara, `crm_handover_select_input('${H}', '${f}', true, '${lang}', ${repl ? `'${repl}'` : "null"})`);
    const view = (u: string) => call<{ id: string; state: string; replaced_by: string | null; review_state: string }[]>(u, `proj_handover_inputs('${H}')`);
    const current = async (ids: string[], u = U.eng) => (await view(u)).filter((i) => ids.includes(i.id) && i.state === "available" && !i.replaced_by && i.review_state !== "awaiting_review").map((i) => i.id).sort();
    const review = (id: string) => call(U.pm, `proj_handover_review_input('${id}')`);
    for (const order of ["V3 then V4", "V4 then V3"] as const) {
      const tag = order.replace(/ /g, "-");
      const v1 = await pick(await mk(`wd-${tag}-v1.pdf`), null); await review(v1);
      const v2 = await pick(await mk(`wd-${tag}-v2.pdf`), v1);
      await call(U.sara, `crm_handover_withdraw_input('${v2}')`);
      const v3 = await pick(await mk(`wd-${tag}-v3.pdf`), v1);
      // reproduced before the fix: a stale screen still pointing at the withdrawn V2 made a second branch (two current files)
      await expect(pick(await mk(`wd-${tag}-v4x.pdf`), v2)).rejects.toThrow(/withdrawn.*Refresh/);
      expect(await admin(`select 1 from crm_handover_inputs where supersedes_input_id = '${v2}'`)).toHaveLength(0);
      // the same stale screen pointing at V1 (not withdrawn) joins the end of the chain
      const v4 = await pick(await mk(`wd-${tag}-v4.pdf`), v1);
      expect((await admin<{ s: string }>(`select supersedes_input_id as s from crm_handover_inputs where id = '${v4}'`))[0]!.s).toBe(v3);
      expect(await current([v1, v2, v3, v4])).toEqual([v1]);                       // accepted file stays until a valid review
      for (const id of order === "V3 then V4" ? [v3, v4] : [v4, v3]) {
        await review(id);
        expect((await current([v1, v2, v3, v4])).length).toBe(1);
        expect(await current([v1, v2, v3, v4], U.pm)).toEqual(await current([v1, v2, v3, v4]));   // PM and member agree
      }
      expect(await current([v1, v2, v3, v4])).toEqual([v4]);
      // equal and reversed timestamps never change the order the choices were made in
      await admin(`update crm_handover_inputs set selected_at = '2030-01-01T00:00:00Z' where id in ('${v1}', '${v2}', '${v3}', '${v4}')`);
      expect(await current([v1, v2, v3, v4])).toEqual([v4]);
      await admin(`update crm_handover_inputs set selected_at = '2030-01-01T00:00:00Z'::timestamptz - (seq || ' seconds')::interval where id in ('${v1}', '${v2}', '${v3}', '${v4}')`);
      expect(await current([v1, v2, v3, v4])).toEqual([v4]);
      // withdrawal restores the previous valid file; history stays
      await call(U.sara, `crm_handover_withdraw_input('${v4}')`);
      expect(await current([v1, v2, v3, v4])).toEqual([v3]);
      await call(U.sara, `crm_handover_withdraw_input('${v3}')`);
      expect(await current([v1, v2, v3, v4])).toEqual([v1]);
      expect(await admin(`select 1 from crm_handover_inputs where id in ('${v1}', '${v2}', '${v3}', '${v4}')`)).toHaveLength(4);
    }
    // two simultaneous choices from the same stale screen: serialised, one chain, one current file once both are reviewed
    const c1 = await pick(await mk("wd-conc-v1.pdf"), null); await review(c1);
    const [fa, fb] = [await mk("wd-conc-a.pdf"), await mk("wd-conc-b.pdf")];
    const [a, b] = await Promise.all([pick(fa, c1), pick(fb, c1)]);
    const links = await admin<{ id: string; s: string }>(`select id, supersedes_input_id as s from crm_handover_inputs where id in ('${a}', '${b}')`);
    expect(links.filter((l) => l.s === c1)).toHaveLength(1);                                                   // one links to V1, the other to that one
    expect(new Set(links.map((l) => l.s)).size).toBe(2);
    await review(a); await review(b);
    expect((await current([c1, a, b])).length).toBe(1);
  });

  it("My Work counts only reviews the named PM can act on: active Projects access in THIS company, a live file and an unwithdrawn input", async () => {
    const mk = async (name: string) => { const f = await file("brief", name); await clear(U.sara, f); return f; };
    const awaiting = (u: string) => call<{ project_id: string; project_name: string; awaiting: number }[]>(u, `coalesce((select jsonb_agg(to_jsonb(a)) from proj_sales_inputs_awaiting_review() a), '[]'::jsonb)`);
    const base = (await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting ?? 0;
    const v0 = await call<string>(U.sara, `crm_handover_select_input('${H}', '${await mk("mw-base.pdf")}', true, 'ar')`);
    await call(U.pm, `proj_handover_review_input('${v0}')`);
    const pending = await call<string>(U.sara, `crm_handover_select_input('${H}', '${await mk("mw-pending-a.pdf")}', true, 'ar', '${v0}')`);
    const gone = await mk("mw-pending-b.pdf");
    const pendingB = await call<string>(U.sara, `crm_handover_select_input('${H}', '${gone}', true, 'ar', '${v0}')`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting).toBe(base + 2);
    // an ordinary member, the Sales owner, a Sales peer and an unrelated person get no project, name or count
    for (const who of [U.eng, U.crew, U.sara, U.omar, U.outsider, U.jz]) expect(await awaiting(who)).toEqual([]);
    // a withdrawn input, a deleted file and a revoked clearance are not actionable
    await call(U.sara, `crm_handover_withdraw_input('${pendingB}')`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting).toBe(base + 1);
    await admin(`update crm_file_clearances set revoked_at = now() where file_id = (select file_id from crm_handover_inputs where id = '${pending}') and revoked_at is null`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting ?? 0).toBe(base);
    const delFile = await mk("mw-pending-c.pdf");
    await call<string>(U.sara, `crm_handover_select_input('${H}', '${delFile}', true, 'ar', '${v0}')`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting).toBe(base + 1);
    await admin(`update crm_files set deleted_at = now() where id = '${delFile}'`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting ?? 0).toBe(base);
    const live = await call<string>(U.sara, `crm_handover_select_input('${H}', '${await mk("mw-pending-d.pdf")}', true, 'ar', '${v0}')`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting).toBe(base + 1);
    // PM whose Projects grant is revoked here (access kept in another company), and an inactive account: nothing, not even the project name
    const CO2 = id();
    await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${CO2}', 'Other Fictional LLC', 'AE', 'AED');
                 insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO2}', '{}')`);
    await admin(`update proj_company_grants set revoked_at = now() where user_id = '${U.pm}' and company_id = '${CO}'`);
    expect(await awaiting(U.pm)).toEqual([]);
    await admin(`update proj_company_grants set revoked_at = null where user_id = '${U.pm}' and company_id = '${CO}'`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting).toBe(base + 1);
    await admin(`update profiles set is_active = false where id = '${U.pm}'`);
    expect(await awaiting(U.pm)).toEqual([]);
    await admin(`update profiles set is_active = true where id = '${U.pm}'`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting).toBe(base + 1);
    await call(U.pm, `proj_handover_review_input('${live}')`);
    expect((await awaiting(U.pm)).find((r) => r.project_id === PROJECT)?.awaiting ?? 0).toBe(base);
  });

  it("a client brief can never also be held as the purchase order: refused for an existing file, a kind change and after the file was cleared and chosen; ordinary use is unchanged", async () => {
    const save = (u: string, label: string, kind: string, state: string, f: string | null, owner: string | null = null) =>
      call<string>(u, `crm_file_request_save('${OPP}', '${label}', '${kind}', '${state}', null, ${f ? `'${f}'` : "null"}, ${owner ? `'${owner}'` : "null"})`);
    const row = async (label: string) => (await admin<{ kind: string; state: string; file_id: string | null }>(`select kind, state, file_id from crm_file_requests where opportunity_id = '${OPP}' and label = '${label}'`))[0];
    const eligible = async (f: string) => (await admin<{ e: boolean }>(`select crm_file_is_handover_eligible('${f}') as e`))[0]!.e;
    const CONFLICT = /cannot also be the purchase order/;
    const bf = await file("brief", "po-conflict-brief.pdf"); await clear(U.sara, bf);
    const inB = await call<string>(U.sara, `crm_handover_select_input('${H}', '${bf}', true, 'en')`);     // cleared AND chosen for the project first
    expect(await eligible(bf)).toBe(true);
    // 1. the conflicting association is refused at the database, and nothing about the file, its clearance or its choice changes
    await expect(save(U.sara, "Customer PO", "purchase_order", "received", bf)).rejects.toThrow(CONFLICT);
    await expect(save(U.rf, "Customer PO", "purchase_order", "received", bf)).rejects.toThrow(CONFLICT);   // a founder too
    expect(await row("Customer PO")).toBeUndefined();
    expect(await eligible(bf)).toBe(true);
    expect((await call<{ id: string; state: string }[]>(U.sara, `proj_handover_inputs('${H}')`)).find((i) => i.id === inB)).toMatchObject({ state: "available" });
    // 2. an existing purchase-order row cannot take it either, and a row cannot change KIND to purchase order while it holds it
    await save(U.sara, "Customer PO", "purchase_order", "awaiting_client", null);
    await expect(save(U.sara, "Customer PO", "purchase_order", "received", bf)).rejects.toThrow(CONFLICT);
    expect(await row("Customer PO")).toMatchObject({ kind: "purchase_order", state: "awaiting_client", file_id: null });
    await save(U.sara, "Brief row", "client_brief", "received", bf);
    await expect(save(U.sara, "Brief row", "purchase_order", "received", bf)).rejects.toThrow(CONFLICT);
    expect(await row("Brief row")).toMatchObject({ kind: "client_brief", state: "received", file_id: bf });
    // 3. ordinary use still works: edits and state changes of the brief row, the same file on drawing rows, a file that really is the purchase order, an unclassified file
    await save(U.sara, "Brief row", "client_brief", "needs_revision", bf);
    await save(U.sara, "Brief row", "client_brief", "received", bf, U.omar);
    await save(U.sara, "Drawing row", "technical_drawing", "received", bf);
    const po = await file("purchase_order", "real-po.pdf"); const other = await file("other", "misc.pdf");
    await save(U.sara, "Customer PO", "purchase_order", "received", po);
    await save(U.sara, "Misc PO copy", "purchase_order", "received", other);
    expect(await row("Customer PO")).toMatchObject({ state: "received", file_id: po });
    expect(await eligible(po)).toBe(false);                                                             // a purchase order is never handover-eligible
    // 4. the existing commercial protections are unchanged: a brief linked to a proposal or a quotation image is still not eligible
    const linked = await file("brief", "brief-linked-to-proposal.pdf");
    await admin(`insert into crm_proposals (opportunity_id, company_id, version, status, file_id, created_by) values ('${OPP}', '${CO}', 77, 'draft', '${linked}', '${U.sara}')`);
    expect(await eligible(linked)).toBe(false);
    await expect(clear(U.sara, linked)).rejects.toThrow(/never a priced, proposal-linked/);
  });

  it("adding a document that is already on the list keeps the existing row (state, file, owner, kind); two screens adding at once add one; edits and state changes still work", async () => {
    const add = (u: string, label: string, kind: string, owner: string | null = null) => call<string>(u, `crm_file_request_add('${OPP}', '${label}', '${kind}', ${owner ? `'${owner}'` : "null"})`);
    const row = async (label: string) => (await admin<{ id: string; kind: string; state: string; file_id: string | null; owner_id: string | null }>(`select id, kind, state, file_id, owner_id from crm_file_requests where opportunity_id = '${OPP}' and label = '${label}'`))[0]!;
    const f = await file("brief", "dup-drawing.pdf");
    await call(U.sara, `crm_file_request_add('${OPP}', 'Site drawings', 'technical_drawing', '${U.omar}')`);
    await call<string>(U.sara, `crm_file_request_save('${OPP}', 'Site drawings', 'technical_drawing', 'received', 'next', '${f}', '${U.omar}')`);
    const before = await row("Site drawings");
    expect(before).toMatchObject({ kind: "technical_drawing", state: "received", file_id: f, owner_id: U.omar });
    // REPRODUCTION of the finding: the old Add form called the EDIT function with the same name. The edit function is an intentional upsert, so on a Received row it resets the state,
    // clears the file and replaces owner and kind. That is right for an edit and wrong for Add, which is why Add now has its own insert-only function.
    await call<string>(U.sara, `crm_file_request_save('${OPP}', 'Overwrite demo', 'technical_drawing', 'received', null, '${f}', '${U.omar}')`);
    await call<string>(U.sara, `crm_file_request_save('${OPP}', 'Overwrite demo', 'purchase_order', 'awaiting_client', null, null, null)`);
    expect(await row("Overwrite demo")).toMatchObject({ kind: "purchase_order", state: "awaiting_client", file_id: null, owner_id: U.sara });
    for (const [who, label, kind] of [[U.sara, "Site drawings", "purchase_order"], [U.sara, "site drawings", "other"], [U.rf, "  Site drawings  ", "client_brief"]] as const) {
      await expect(add(who, label, kind)).rejects.toThrow(/This document is already on the list/);
      expect(await row("Site drawings")).toEqual(before);                                                  // nothing changed
    }
    // two screens add the same new name at once: one adds, the other is told, one row
    const [a, b] = await Promise.allSettled([add(U.sara, "Two screens", "other"), add(U.rf, "Two screens", "other")]);
    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((a.status === "rejected" ? a : (b as PromiseRejectedResult)).reason)).toMatch(/already on the list/);
    expect(await admin(`select 1 from crm_file_requests where opportunity_id = '${OPP}' and lower(label) = 'two screens'`)).toHaveLength(1);
    // a peer still cannot add, and intentional edits and state changes still succeed
    await expect(add(U.omar, "Peer attempt", "other")).rejects.toThrow(/Only the owner of the enquiry or a founder/);
    await call(U.sara, `crm_file_request_save('${OPP}', 'Site drawings', 'technical_drawing', 'needs_revision', 'Ask for DWG', '${f}', '${U.sara}')`);
    expect(await row("Site drawings")).toMatchObject({ state: "needs_revision", file_id: f, owner_id: U.sara, kind: "technical_drawing" });
    await call(U.rf, `crm_file_request_save('${OPP}', 'Site drawings', 'technical_drawing', 'received', null, '${f}', '${U.sara}')`);
    expect(await row("Site drawings")).toMatchObject({ state: "received", file_id: f });
  });

  it("when Sales ownership changes, the previous owner keeps READING (as a peer) but can no longer choose, clear or withdraw", async () => {
    await admin(`update crm_opportunities set owner_id = '${U.omar}' where id = '${OPP}'`);
    await expect(call(U.sara, `crm_handover_withdraw_input('${IN_BRIEF}')`)).rejects.toThrow(/Only the owner of the enquiry or a founder/);
    await expect(call(U.sara, `crm_file_clear_for_project('${F_CLEAN}', true)`)).rejects.toThrow(/Only the owner/);
    expect(await call<unknown[]>(U.sara, `proj_handover_inputs('${H}')`)).toBeTruthy();
    expect(await call(U.omar, `proj_handover_inputs('${H}')`)).toBeTruthy();
  });
  it("a Sales member whose grant is revoked, an inactive user and another company read nothing", async () => {
    await admin(`update crm_company_grants set revoked_at = now() where user_id = '${U.omar}'`);
    await expect(call(U.omar, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
    expect(await rows(U.omar, `select * from crm_handover_inputs`)).toHaveLength(0);
    await admin(`update profiles set is_active = false where id = '${U.sara}'`);
    await expect(call(U.sara, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
    await expect(call(U.outsider, `proj_handover_inputs('${H}')`)).rejects.toThrow(/Not allowed/);
  });

});
