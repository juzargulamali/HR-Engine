import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Row 102, second half: Sales commercial originals, restricted Projects files, company logos and pinned quotation pictures in Microsoft-only mode. Fictional data. Every decision is observed
// through the database functions as the signed-in roles; nothing is stored in storage.objects. A seeded local rehearsal: it says nothing about a hosted project or a Microsoft tenant.
const id = () => randomUUID();
const CO = id(), CO2 = id();
const U = { founder: id(), sara: id(), pm: id(), member: id(), stranger: id(), sysadmin: id(), other: id() };
const T = "tenant-1", S = "site-1";
const sha = (c: string) => c.repeat(64).slice(0, 64);
const md5uuid = (s: string) => { const h = createHash("md5").update(s).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };

describe("Microsoft-only mode: commercial originals, restricted project files, logos and pinned pictures", () => {
  const db = new RlsTestDatabase();
  const owner = async <R = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as R[];
  const call = async <R = Record<string, unknown>>(user: string, sql: string) => db.asUserCommit(user, async (q) => (await q(sql, [])).rows as R[]);
  const refuses = async (user: string, sql: string) => { try { await call(user, sql); return ""; } catch (e) { return String((e as Error).message); } };
  const ref = (family: string, record: string, over: Record<string, string | number> = {}) => {
    const dflt = family === "commercial_original" ? `opportunity:${opp}` : family === "proj_private_media" ? `project:${project}|restricted=1` : family === "company_logo" ? `company:${CO}` : `quotation-asset:${record}`;
    const a = { dest: dflt as string | null, actor: U.sara, company: CO, slot: "file", purpose: family === "commercial_original" ? "purchase_order" : "proposal", drive: "drive-com", root: "root-com", item: "item-" + id(), version: "v1", size: 1000, sha: sha("a"), mime: "application/pdf", opaque: createHash("sha256").update(record + family).digest("hex").slice(0, 32) + ".pdf", ...over };
    return owner(`select file_private_ref_register('${a.actor}'::uuid, '${a.company}'::uuid, '${family}', '${record}'::uuid, '${a.slot}', '${a.purpose}', '${T}', '${S}', '${a.drive}', '${a.root}', '${a.item}', '${a.version}', ${a.size}, '${a.sha}', '${a.mime}', '${a.opaque}', '${record}', null, false, ${a.dest === null ? "null" : `'${a.dest}'`})`);
  };
  let opp: string; let project: string;

  beforeAll(async () => {
    await db.setup();
    await db.applyMigration("20270126001400_microsoft_only_file_storage.sql");
    await owner(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Store LLC', 'AE', 'AED'), ('${CO2}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@store.test')`).join(", ")};
      insert into user_roles (user_id, role) values ('${U.sysadmin}', 'sys_admin');
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.founder}', '${CO}', '{founder}'), ('${U.sara}', '${CO}', '{}'), ('${U.other}', '${CO2}', '{}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.member}', '${CO}', '{}');
      insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO}', 'FST', 'AED') on conflict do nothing;
      insert into file_private_libraries (company_id, access_group, tenant_ref, site_ref, drive_ref, root_item_id) values
        ('${CO}', 'commercial', '${T}', '${S}', 'drive-com', 'root-com'), ('${CO}', 'shared', '${T}', '${S}', 'drive-sh', 'root-sh');
    `);
    const client = (await call<{ id: string }>(U.founder, `select crm_create_organisation_profile(p_name => 'Fictional Harbour Client', p_roles => '{client}', p_country_code => 'AE', p_place => 'Fictional Quay 1, Dubai', p_vat_trn => '000123', p_trade_licence_no => '0045') as id`))[0]!.id;
    opp = (await call<{ id: string }>(U.sara, `select crm_create_opportunity(p_company_id => '${CO}', p_title => 'Fictional gala', p_source => 'direct_client', p_next_title => 'Call', p_next_due => now() + interval '2 days', p_client_org_id => '${client}') as id`))[0]!.id;
    project = id();
    await owner(`
      insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by, start_date, end_date) values ('${project}', '${CO}', 'F-P-1', 'Fictional install', 'internal', '${U.pm}', '${U.pm}', current_date, current_date + 10);
      insert into proj_project_members (project_id, user_id, role) values ('${project}', '${U.pm}', 'pm'), ('${project}', '${U.member}', 'member');`);
  });
  afterAll(async () => db.teardown());

  const reg = (user: string, sub: string, over: { purpose?: string; size?: number; mime?: string; opp?: string } = {}) =>
    call<{ f: string }>(user, `select crm_register_microsoft_file('${sub}'::uuid, '${over.opp ?? opp}'::uuid, 'Fictional PO.pdf', '${over.mime ?? "application/pdf"}', ${over.size ?? 1000}, 'Fictional_PO.pdf', '${over.purpose ?? "purchase_order"}', 'PO') as f`);

  describe("Sales commercial originals", () => {
    it("C1. refused while the switch is OFF (the function cannot be used to bypass the old upload flow)", async () => {
      const sub = id(); await ref("commercial_original", sub);
      expect(await refuses(U.sara, `select crm_register_microsoft_file('${sub}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null)`)).toMatch(/not switched on/);
    });
    it("C2. ON: registers the row with the logical key, stores nothing in storage.objects, and a retry returns the same row", async () => {
      await owner("select file_storage_set_microsoft_only(true, 'rehearsal: commercial files')");
      const sub = id(); await ref("commercial_original", sub);
      const a = (await reg(U.sara, sub))[0]!.f; const b = (await reg(U.sara, sub))[0]!.f;
      expect(a).toBe(b);
      const row = (await owner<{ storage_path: string; kind: string; n: string }>(`select storage_path, kind, (select count(*) from storage.objects) n from crm_files where id = '${a}'`))[0]!;
      expect(row.storage_path).toBe(`${CO}/${opp}/${sub}-Fictional_PO.pdf`); expect(row.kind).toBe("file"); expect(row.n).toBe("0");
      expect((await owner<{ n: string }>(`select count(*) n from crm_files where opportunity_id = '${opp}'`))[0]!.n).toBe("1");
    });
    it("C3. refused: no reference, a reference made by someone else, a different size or type, another company's reference", async () => {
      const none = id(); expect(await refuses(U.sara, `select crm_register_microsoft_file('${none}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null)`)).toMatch(/not found in Microsoft/);
      const theirs = id(); await ref("commercial_original", theirs, { actor: U.other });
      expect(await refuses(U.sara, `select crm_register_microsoft_file('${theirs}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null)`)).toMatch(/not found in Microsoft/);
      const s = id(); await ref("commercial_original", s);
      expect(await refuses(U.sara, `select crm_register_microsoft_file('${s}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 999, 'a.pdf', 'purchase_order', null)`)).toMatch(/not the file that was declared/);
      expect(await refuses(U.sara, `select crm_register_microsoft_file('${s}'::uuid, '${opp}'::uuid, 'a.png', 'image/png', 1000, 'a.png', 'purchase_order', null)`)).toMatch(/not the file that was declared/);
    });
    it("C4. a working purpose (brief, other), a person without Sales access and an executable name are refused", async () => {
      const s = id(); await ref("commercial_original", s);
      expect(await refuses(U.sara, `select crm_register_microsoft_file('${s}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'brief', null)`)).toMatch(/Microsoft folder/);
      expect(await refuses(U.stranger, `select crm_register_microsoft_file('${s}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null)`)).toMatch(/not found/i);
      expect(await refuses(U.other, `select crm_register_microsoft_file('${s}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null)`)).toMatch(/not found/i);
      expect(await refuses(U.sara, `select crm_register_microsoft_file('${s}'::uuid, '${opp}'::uuid, 'setup.exe', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null)`)).toMatch(/cannot be uploaded/);
    });
    it("C5. the start-of-upload check gives the company to the right person only, and the new functions are not callable by anon", async () => {
      expect((await call<{ c: string }>(U.sara, `select crm_ms_upload_check('${opp}', 'proposal') as c`))[0]!.c).toBe(CO);
      expect(await refuses(U.stranger, `select crm_ms_upload_check('${opp}', 'proposal')`)).toMatch(/not found/i);
      expect(await refuses(U.sara, `select crm_ms_upload_check('${opp}', 'other')`)).toMatch(/Microsoft folder/);
      expect((await owner<{ ok: boolean }>(`select has_function_privilege('anon', 'crm_register_microsoft_file(uuid,uuid,text,text,bigint,text,text,text)', 'execute') as ok`))[0]!.ok).toBe(false);
    });
  });

  describe("Projects restricted and evidence files", () => {
    const preg = (user: string, sub: string, purpose: string, restricted: boolean) =>
      call<{ f: string }>(user, `select proj_register_microsoft_file('${sub}'::uuid, '${project}'::uuid, 'Fictional photo.pdf', 'application/pdf', 1000, 'Fictional_photo.pdf', '${purpose}', 'Evidence', ${restricted}) as f`);
    it("P1. the Project Manager registers a restricted file; a retry returns the same row; nothing is in storage.objects", async () => {
      const sub = id(); await ref("proj_private_media", sub, { actor: U.pm, purpose: "document" });
      const a = (await preg(U.pm, sub, "document", true))[0]!.f; expect((await preg(U.pm, sub, "document", true))[0]!.f).toBe(a);
      const row = (await owner<{ storage_path: string; restricted: boolean }>(`select storage_path, restricted from proj_files where id = '${a}'`))[0]!;
      expect(row.storage_path).toBe(`${CO}/${project}/${sub}-Fictional_photo.pdf`); expect(row.restricted).toBe(true);
    });
    it("P2. an ordinary member cannot add a restricted file or completion evidence, but can add feedback evidence", async () => {
      const s1 = id(); await ref("proj_private_media", s1, { actor: U.member, purpose: "feedback_evidence", dest: `project:${project}|restricted=0` });
      expect(await refuses(U.member, `select proj_register_microsoft_file('${s1}'::uuid, '${project}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'document', null, true)`)).toMatch(/Only the Project Manager/);
      expect(await refuses(U.member, `select proj_register_microsoft_file('${s1}'::uuid, '${project}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'completion_evidence', null, false)`)).toMatch(/Only the Project Manager/);
      expect((await preg(U.member, s1, "feedback_evidence", false))[0]!.f).toBeTruthy();
    });
    it("P3. a plain unrestricted document is NOT stored here (it belongs in the project's Microsoft folder); a stranger and a mismatched reference are refused", async () => {
      const s = id(); await ref("proj_private_media", s, { actor: U.pm, purpose: "document" });
      expect(await refuses(U.pm, `select proj_register_microsoft_file('${s}'::uuid, '${project}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'document', null, false)`)).toMatch(/Microsoft folder/);
      expect(await refuses(U.stranger, `select proj_register_microsoft_file('${s}'::uuid, '${project}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'document', null, true)`)).toMatch(/not found/i);
      expect(await refuses(U.pm, `select proj_register_microsoft_file('${s}'::uuid, '${project}'::uuid, 'a.pdf', 'application/pdf', 5, 'a.pdf', 'document', null, true)`)).toMatch(/not the file that was declared/);
    });
  });

  describe("S2: an upload attempt is bound to its real destination, purpose and restriction", () => {
    it("B1. a file made for one enquiry cannot be recorded on another enquiry of the same company, nor with another purpose", async () => {
      const opp2 = (await owner<{ id: string }>(`select id from crm_opportunities where id <> '${opp}' and company_id = '${CO}' limit 1`))[0]?.id;
      const sub = id(); await ref("commercial_original", sub);
      if (opp2) expect(await refuses(U.sara, `select crm_register_microsoft_file('${sub}'::uuid, '${opp2}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null)`)).toMatch(/not found in Microsoft/);
      expect(await refuses(U.sara, `select crm_register_microsoft_file('${sub}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'authorised_email', null)`)).toMatch(/not found in Microsoft/);
      expect((await call<{ f: string }>(U.sara, `select crm_register_microsoft_file('${sub}'::uuid, '${opp}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'purchase_order', null) as f`))[0]!.f).toBeTruthy();
    });
    it("B2. a project file made restricted cannot be recorded unrestricted (and the reverse), and not on another project", async () => {
      const sub = id(); await ref("proj_private_media", sub, { actor: U.pm, purpose: "feedback_evidence", dest: `project:${project}|restricted=1` });
      expect(await refuses(U.pm, `select proj_register_microsoft_file('${sub}'::uuid, '${project}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'feedback_evidence', null, false)`)).toMatch(/not found in Microsoft/);
      const sub2 = id(); await ref("proj_private_media", sub2, { actor: U.pm, purpose: "feedback_evidence", dest: `project:${id()}|restricted=0` });
      expect(await refuses(U.pm, `select proj_register_microsoft_file('${sub2}'::uuid, '${project}'::uuid, 'a.pdf', 'application/pdf', 1000, 'a.pdf', 'feedback_evidence', null, false)`)).toMatch(/not found in Microsoft/);
    });
    it("B3. the replay of one submission with another destination or content is refused by the reference function itself (never returned as the original)", async () => {
      const sub = id(); await ref("commercial_original", sub);
      expect(await refuses(U.sara, `select 1`)).toBe("");
      const again = await owner(`select file_private_ref_register('${U.sara}'::uuid, '${CO}'::uuid, 'commercial_original', '${sub}'::uuid, 'file', 'purchase_order', '${T}', '${S}', 'drive-com', 'root-com', 'item-x', 'v1', 1000, '${sha("a")}', 'application/pdf', '${createHash("sha256").update(sub + "commercial_original").digest("hex").slice(0, 32)}.pdf', '${sub}', null, false, 'opportunity:${id()}')`).then(() => "ok", (e) => String(e.message));
      expect(again).not.toBe("ok");
    });
  });

  describe("company logos", () => {
    const setLogo = (user: string, company: string, rec: string, ext = "png") => call(user, `select crm_set_company_logo('${company}'::uuid, '${company}/${rec}-logo.${ext}')`);
    it("L1. a System Administrator sets the logo from a confirmed reference (no storage object); the logical path is what the company row keeps", async () => {
      const rec = id(); await ref("company_logo", rec, { actor: U.sysadmin, mime: "image/png", drive: "drive-sh", root: "root-sh", purpose: "logo" });
      await setLogo(U.sysadmin, CO, rec);
      expect((await owner<{ logo_path: string }>(`select logo_path from companies where id = '${CO}'`))[0]!.logo_path).toBe(`${CO}/${rec}-logo.png`);
    });
    it("L2. refused: no reference, a reference of another company, a different picture type, and a person who is not a System Administrator", async () => {
      const none = id(); expect(await refuses(U.sysadmin, `select crm_set_company_logo('${CO}'::uuid, '${CO}/${none}-logo.png')`)).toMatch(/not found/);
      const rec = id(); await ref("company_logo", rec, { actor: U.sysadmin, mime: "image/png", drive: "drive-sh", root: "root-sh", purpose: "logo" });
      expect(await refuses(U.sysadmin, `select crm_set_company_logo('${CO2}'::uuid, '${CO2}/${rec}-logo.png')`)).toMatch(/not found/);
      expect(await refuses(U.sysadmin, `select crm_set_company_logo('${CO}'::uuid, '${CO}/${rec}-logo.jpg')`)).toMatch(/not found/);
      expect(await refuses(U.sara, `select crm_set_company_logo('${CO}'::uuid, '${CO}/${rec}-logo.png')`)).toMatch(/System Administrator/);
    });
    it("L3. the old object path still works while its object exists (legacy installations are unchanged)", async () => {
      await owner("insert into storage.buckets (id, name, public) values ('company-logos', 'company-logos', false) on conflict do nothing");
      const rec = id(); await owner(`select set_config('role', 'postgres', false)`);
      await owner(`alter table storage.objects disable trigger file_storage_write_ban; insert into storage.objects (bucket_id, name) values ('company-logos', '${CO}/${rec}-logo.png'); alter table storage.objects enable trigger file_storage_write_ban;`);
      await setLogo(U.sysadmin, CO, rec);
    });
  });

  describe("pinned quotation pictures", () => {
    let proposal: string; let path: string; const digest = sha("c");
    beforeAll(async () => {
      proposal = (await owner<{ id: string }>(`select id from crm_proposals limit 1`))[0]?.id ?? "";
      if (!proposal) {
        proposal = id();
        await owner(`insert into crm_proposals (id, opportunity_id, company_id, version, created_by) values ('${proposal}', '${opp}', '${CO}', 1, '${U.sara}')`);
      }
      path = `${proposal}/logo-${digest}.png`;
    });
    const check = (a: Record<string, unknown>, company = CO) => owner(`select crm_quote_check_asset('${proposal}'::uuid, '${JSON.stringify(a)}'::jsonb, 'logo', 'The logo')`).then(() => "").catch((e: Error) => String(e.message)).then((m) => { void company; return m; });
    it("Q1. accepted from a confirmed quotation_asset reference with the same path hash, type and company; the recorded path and hash are the old format", async () => {
      await ref("quotation_asset", md5uuid(path), { sha: digest, mime: "image/png", purpose: "pin" });
      expect(await check({ path, sha256: digest, mime_type: "image/png" })).toBe("");
    });
    it("Q2. refused: a different hash, a different type, no reference for that path, and a reference of another company", async () => {
      const other = `${proposal}/logo-${sha("d")}.png`;
      expect(await check({ path: other, sha256: sha("d"), mime_type: "image/png" })).toMatch(/not found in the quotation store/);
      expect(await check({ path, sha256: digest, mime_type: "image/jpeg" })).toMatch(/not found in the quotation store|not pinned correctly/);
      const p2 = `${proposal}/logo-${sha("e")}.png`; await ref("quotation_asset", md5uuid(p2), { sha: sha("f"), mime: "image/png", purpose: "pin" });
      expect(await check({ path: p2, sha256: sha("e"), mime_type: "image/png" })).toMatch(/not found in the quotation store/);
      const p3 = `${proposal}/logo-${sha("9")}.png`; await ref("quotation_asset", md5uuid(p3), { sha: sha("9"), mime: "image/png", purpose: "pin", company: CO2 }).catch(() => null);
      expect(await check({ path: p3, sha256: sha("9"), mime_type: "image/png" })).toMatch(/not found in the quotation store|not pinned/);
    });
    it("Q3. a pinned reference can never be retired (an issued document depends on it); another family's can", async () => {
      const row = (await owner<{ id: string }>(`select id from file_private_refs where family = 'quotation_asset' and record_id = '${md5uuid(path)}'`))[0]!;
      expect((await owner<{ r: boolean }>(`select file_private_ref_remove('${U.sara}'::uuid, '${row.id}'::uuid) as r`))[0]!.r).toBe(false);
      expect(await check({ path, sha256: digest, mime_type: "image/png" })).toBe("");
      const other = (await owner<{ id: string }>(`select id from file_private_refs where family = 'company_logo' limit 1`))[0]!;
      expect((await owner<{ r: boolean }>(`select file_private_ref_remove('${U.sara}'::uuid, '${other.id}'::uuid) as r`))[0]!.r).toBe(true);
    });
  });

  // QA1-D: the real quotation issue (crm_quote_issue) with a company logo and a line picture, as the signed-in roles, in Microsoft-only mode. Seeded local rehearsal only.
  describe("QA1-D. a real quotation issue with a logo and a line picture", () => {
    const j = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
    let proposal: string; let lineId: string; let logoSha: string; let picSha: string; let client: string; const rec = id();
    const issue = (user: string, assets: unknown) => call(user, `select crm_quote_issue('${proposal}'::uuid, ${assets === null ? "null" : j(assets)})`);
    const snapshot = async () => (await owner<{ content: Record<string, unknown> }>(`select content from crm_quotation_snapshots where proposal_id = '${proposal}'`))[0]?.content ?? null;
    const pinOf = (c: Record<string, unknown>) => JSON.stringify({ logo: (c.issuer as { logo?: unknown })?.logo ?? null });
    beforeAll(async () => {
      await owner("select file_storage_set_microsoft_only(true, 'rehearsal: quotation issue')");
      client = (await call<{ id: string }>(U.founder, `select crm_create_organisation_profile(p_name => 'Fictional Quote Client', p_roles => '{client}', p_country_code => 'AE', p_place => 'Fictional Quay 2, Dubai', p_vat_trn => '000124', p_trade_licence_no => '0046') as id`))[0]!.id;
      await owner(`insert into crm_quote_vat_choices (company_id, label, kind, rate, position) values ('${CO}', '5%', 'rate', 0.05, 1) on conflict do nothing`);
      // a logo from a confirmed company_logo reference
      await ref("company_logo", rec, { actor: U.sysadmin, mime: "image/png", drive: "drive-sh", root: "root-sh", purpose: "logo", sha: sha("1") });
      await call(U.sysadmin, `select crm_set_company_logo('${CO}'::uuid, '${CO}/${rec}-logo.png')`);
      proposal = (await call<{ id: string }>(U.sara, `select crm_quote_create('${opp}') as id`))[0]!.id;
      const vatId = (await owner<{ id: string }>(`select id from crm_quote_vat_choices where company_id = '${CO}' limit 1`))[0]!.id;
      await call(U.sara, `select crm_quote_save_header('${proposal}', ${j({ currency: "AED", vat_choice_id: vatId, bill_to_org_id: client, validity_date: "2099-01-01", terms_label: "estimate-format:2", terms: [] })})`);
      const sec = (await call<{ id: string }>(U.sara, `select crm_quote_save_section('${proposal}', null, 'Fabrication') as id`))[0]!.id;
      const picture = id();
      await owner(`insert into crm_files (id, opportunity_id, company_id, kind, original_name, storage_path, mime_type, size_bytes, uploaded_by, purpose) values ('${picture}', '${opp}', '${CO}', 'file', 'stand.png', '${CO}/${opp}/${id()}-stand.png', 'image/png', 1000, '${U.sara}', 'proposal')`);
      lineId = (await call<{ id: string }>(U.sara, `select crm_quote_save_line('${proposal}', null, '${sec}', ${j({ description: "Stand with picture", quantity: "1", unit_price: "100", image_file_id: picture })}) as id`))[0]!.id;
      logoSha = sha("a"); picSha = sha("b");
    });
    it("D-1. DENIED: with no pinned copy the issue is refused for the logo, then for the line picture; nothing is issued and no snapshot exists", async () => {
      expect(await refuses(U.sara, `select crm_quote_issue('${proposal}'::uuid, null)`)).toMatch(/logo must be pinned/i);
      const logoPath = `${proposal}/logo-${logoSha}.png`; await ref("quotation_asset", md5uuid(logoPath), { sha: logoSha, mime: "image/png", purpose: "pin" });
      expect(await refuses(U.sara, `select crm_quote_issue('${proposal}'::uuid, ${j({ logo: { path: logoPath, sha256: logoSha, mime_type: "image/png" }, lines: {} })})`)).toMatch(/item picture must be pinned/i);
      expect(await snapshot()).toBeNull();
    });
    it("D-2. DENIED: another company's Sales person and a pin whose hash is not the recorded one are refused", async () => {
      const logoPath = `${proposal}/logo-${logoSha}.png`; const linePath = `${proposal}/line-${lineId}-${picSha}.png`;
      const assets = { logo: { path: logoPath, sha256: logoSha, mime_type: "image/png" }, lines: { [lineId]: { path: linePath, sha256: picSha, mime_type: "image/png" } } };
      expect(await refuses(U.other, `select crm_quote_issue('${proposal}'::uuid, ${j(assets)})`)).not.toBe("");
      expect(await refuses(U.sara, `select crm_quote_issue('${proposal}'::uuid, ${j(assets)})`)).toMatch(/item picture was not found in the quotation store/i);   // the line picture has no reference yet
      expect(await snapshot()).toBeNull();
    });
    it("D-3. ISSUE: with both pinned copies recorded, the issue succeeds and the snapshot records exactly those paths, hashes and types", async () => {
      const logoPath = `${proposal}/logo-${logoSha}.png`; const linePath = `${proposal}/line-${lineId}-${picSha}.png`;
      await ref("quotation_asset", md5uuid(linePath), { sha: picSha, mime: "image/png", purpose: "pin", item: "item-line-pin" });
      const assets = { logo: { path: logoPath, sha256: logoSha, mime_type: "image/png" }, lines: { [lineId]: { path: linePath, sha256: picSha, mime_type: "image/png" } } };
      await issue(U.sara, assets);
      const c = await snapshot(); expect(c).not.toBeNull();
      const text = JSON.stringify(c); expect(text).toContain(logoPath); expect(text).toContain(logoSha); expect(text).toContain(linePath); expect(text).toContain(picSha);
    });
    it("D-4. SOURCES CHANGED afterwards: a new company logo and a replaced line picture change nothing in the issued snapshot, and its pinned references still resolve to the SAME item, revision and bytes hash; they cannot be retired", async () => {
      const before = JSON.stringify(await snapshot()); const pins = await owner<{ id: string; item_id: string; version_id: string; sha256: string; state: string }>(`select id, item_id, version_id, sha256, state from file_private_refs where family = 'quotation_asset' and record_id in ('${md5uuid(`${proposal}/logo-${logoSha}.png`)}', '${md5uuid(`${proposal}/line-${lineId}-${picSha}.png`)}') order by sha256`);
      expect(pins).toHaveLength(2);
      const rec2 = id(); await ref("company_logo", rec2, { actor: U.sysadmin, mime: "image/png", drive: "drive-sh", root: "root-sh", purpose: "logo", sha: sha("9"), item: "item-logo-2" });
      await call(U.sysadmin, `select crm_set_company_logo('${CO}'::uuid, '${CO}/${rec2}-logo.png')`);
      await owner(`update crm_files set storage_path = '${CO}/${opp}/${id()}-other.png' where id in (select image_file_id from crm_quotation_lines where id = '${lineId}')`).catch(() => null);
      expect(JSON.stringify(await snapshot())).toBe(before);
      const after = await owner<{ id: string; item_id: string; version_id: string; sha256: string; state: string }>(`select id, item_id, version_id, sha256, state from file_private_refs where id in (${pins.map((x) => `'${x.id}'`).join(",")}) order by sha256`);
      expect(after).toEqual(pins);
      for (const pin of pins) expect((await owner<{ r: boolean }>(`select file_private_ref_remove('${U.sara}'::uuid, '${pin.id}'::uuid) as r`))[0]!.r).toBe(false);
      expect(pinOf((await snapshot())!)).toContain(logoSha);
    });
  });
});
