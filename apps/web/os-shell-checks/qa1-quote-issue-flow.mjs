// QA1-D: the REAL local quotation issue through the real local data API (PostgREST), in Microsoft-only mode, with a company logo and a line picture. LOCAL STACK ONLY: a throwaway database, fictional
// people, the local sign-in stand-in. Nothing here talks to Microsoft, a hosted database or a real person. Run with qa1-quote-issue-run.sh (it prepares the stack and stops only what it started).
import fs from "node:fs";
import { rpc, sql, uid } from "./file-pilot-lib.mjs";

const CO = "00000000-0000-4000-8000-0000000fa001";
const log = []; let failed = 0;
const step = async (name, fn) => { try { const out = await fn(); log.push({ name, ok: true, out }); console.log(`PASS ${name}${out ? " :: " + out : ""}`); } catch (e) { failed++; log.push({ name, ok: false, out: String(e.message ?? e) }); console.log(`FAIL ${name} :: ${e.message ?? e}`); } };
const expect = (c, m) => { if (!c) throw new Error(m); };
const sha = (c) => c.repeat(64).slice(0, 64);
const md5uuid = (s) => sql(`select md5('${s}')::uuid`);
const reg = (family, record, o) => sql(`select file_private_ref_register('${o.actor}'::uuid, '${CO}'::uuid, '${family}', '${record}'::uuid, 'file', '${o.purpose}', 'tenant-local', '${o.site}', '${o.drive}', '${o.root}', '${o.item}', 'v1', 1000, '${o.sha}', 'image/png', md5('${o.item}') || '.png', null, null, false, '${o.dest}')`);
const proc = (r, what) => { expect(r.ok, `${what}: ${r.error}`); return r.data; };

const jz = uid("jz"), omar = uid("omar");
sql(`insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO}', 'FEX', 'AED') on conflict do nothing`);
const client = proc(await rpc("jz", "crm_create_organisation_profile", { p_name: "Fictional Quote Client", p_roles: ["client"], p_country_code: "AE", p_place: "Fictional Quay 2, Dubai", p_vat_trn: "000124", p_trade_licence_no: "0046" }), "client");
const opp = proc(await rpc("omar", "crm_create_opportunity", { p_company_id: CO, p_title: "Fictional quotation gala", p_source: "direct_client", p_next_title: "Call", p_next_due: new Date(Date.now() + 2 * 864e5).toISOString(), p_client_org_id: client }), "opportunity");
sql(`insert into crm_quote_vat_choices (company_id, label, kind, rate, position) values ('${CO}', '5%', 'rate', 0.05, 1) on conflict do nothing`);
// the logo: a confirmed company_logo reference in the shared library; the company row keeps the logical path (owner SQL here only seeds the company row)
const logoRec = sql("select gen_random_uuid()");
reg("company_logo", logoRec, { actor: jz, purpose: "logo", site: "site-shared", drive: "drive-shared", root: "root-shared", item: "item-logo-1", sha: sha("1"), dest: `company:${CO}` });
sql(`update companies set logo_path = '${CO}/${logoRec}-logo.png' where id = '${CO}'`);
const proposal = proc(await rpc("omar", "crm_quote_create", { p_opportunity: opp }), "quote create");
const vatId = sql(`select id from crm_quote_vat_choices where company_id = '${CO}' limit 1`);
proc(await rpc("omar", "crm_quote_save_header", { p_proposal: proposal, p_patch: { currency: "AED", vat_choice_id: vatId, bill_to_org_id: client, validity_date: "2099-01-01", terms_label: "estimate-format:2", terms: [] } }), "header");
const sec = proc(await rpc("omar", "crm_quote_save_section", { p_proposal: proposal, p_section: null, p_title: "Fabrication" }), "section");
const picture = sql("select gen_random_uuid()");
sql(`insert into crm_files (id, opportunity_id, company_id, kind, original_name, storage_path, mime_type, size_bytes, uploaded_by, purpose) values ('${picture}', '${opp}', '${CO}', 'file', 'stand.png', '${CO}/${opp}/${picture}-stand.png', 'image/png', 1000, '${omar}', 'proposal')`);
const lineId = proc(await rpc("omar", "crm_quote_save_line", { p_proposal: proposal, p_line: null, p_section: sec, p_patch: { description: "Stand with picture", quantity: "1", unit_price: "100", image_file_id: picture } }), "line");
const logoPath = `${proposal}/logo-${sha("a")}.png`, linePath = `${proposal}/line-${lineId}-${sha("b")}.png`;
const assets = { logo: { path: logoPath, sha256: sha("a"), mime_type: "image/png" }, lines: { [lineId]: { path: linePath, sha256: sha("b"), mime_type: "image/png" } } };
const snap = () => sql(`select content::text from crm_quotation_snapshots where proposal_id = '${proposal}'`);
const mode = sql("select microsoft_only::text from file_storage_mode where singleton");

await step("Q0 the mode is Microsoft-only and the quotation is complete (logo set, one line with a picture)", async () => { expect(mode === "true", "mode: " + mode); return `proposal ${proposal.slice(0, 8)}…, mode on`; });
await step("Q1 DENIED through the data API: no pinned copies at all -> refused for the logo; nothing issued", async () => {
  const r = await rpc("omar", "crm_quote_issue", { p_proposal: proposal, p_assets: null }); expect(!r.ok && /logo must be pinned/i.test(String(r.error)), "unexpected: " + JSON.stringify(r)); expect(snap() === "", "a snapshot exists"); return String(r.error).slice(0, 80);
});
await step("Q2 DENIED: the logo pinned but the line picture not -> refused for the picture; another company's Sales person is refused outright", async () => {
  reg("quotation_asset", md5uuid(logoPath), { actor: omar, purpose: "pin", site: "site-commercial", drive: "drive-commercial", root: "root-commercial", item: "item-pin-logo", sha: sha("a"), dest: `opportunity:${opp}|${logoPath}` });
  const a = await rpc("omar", "crm_quote_issue", { p_proposal: proposal, p_assets: assets }); expect(!a.ok && /picture was not found|picture must be pinned/i.test(String(a.error)), "unexpected: " + JSON.stringify(a));
  const f = await rpc("foreign", "crm_quote_issue", { p_proposal: proposal, p_assets: assets }); expect(!f.ok, "another company's person issued it");
  expect(snap() === "", "a snapshot exists"); return "picture refused; foreign person refused";
});
await step("Q3 ISSUE through the data API with BOTH pinned copies recorded: the snapshot records exactly those paths and hashes", async () => {
  reg("quotation_asset", md5uuid(linePath), { actor: omar, purpose: "pin", site: "site-commercial", drive: "drive-commercial", root: "root-commercial", item: "item-pin-line", sha: sha("b"), dest: `opportunity:${opp}|${linePath}` });
  proc(await rpc("omar", "crm_quote_issue", { p_proposal: proposal, p_assets: assets }), "issue"); const c = snap();
  for (const x of [logoPath, sha("a"), linePath, sha("b")]) expect(c.includes(x), "snapshot lacks " + x.slice(0, 16)); return "issued; snapshot holds the pinned logo and line picture";
});
let before, pins;
await step("Q4 SOURCES CHANGED: a new company logo and a changed line-picture source; the issued snapshot is byte-identical and its pinned references are unchanged and cannot be retired", async () => {
  before = snap(); pins = sql(`select string_agg(id || ':' || item_id || ':' || version_id || ':' || sha256 || ':' || state, ',' order by sha256) from file_private_refs where family = 'quotation_asset' and record_id in ('${md5uuid(logoPath)}', '${md5uuid(linePath)}')`);
  const rec2 = sql("select gen_random_uuid()"); reg("company_logo", rec2, { actor: jz, purpose: "logo", site: "site-shared", drive: "drive-shared", root: "root-shared", item: "item-logo-2", sha: sha("9"), dest: `company:${CO}` });
  sql(`update companies set logo_path = '${CO}/${rec2}-logo.png' where id = '${CO}'`);
  let linePic = "the line picture's file row could not be changed (refused by the database)";
  try { sql(`update crm_files set storage_path = '${CO}/${opp}/${picture}-replaced.png', original_name = 'replaced.png' where id = '${picture}'`); linePic = "the line picture's source row was changed"; } catch { /* refused: also fine */ }
  expect(snap() === before, "the snapshot changed");
  const after = sql(`select string_agg(id || ':' || item_id || ':' || version_id || ':' || sha256 || ':' || state, ',' order by sha256) from file_private_refs where family = 'quotation_asset' and record_id in ('${md5uuid(logoPath)}', '${md5uuid(linePath)}')`);
  expect(after === pins && pins.split(",").length === 2, "pinned references changed: " + after);
  for (const id of sql(`select id from file_private_refs where family = 'quotation_asset' and record_id in ('${md5uuid(logoPath)}', '${md5uuid(linePath)}')`).split("\n")) expect(sql(`select file_private_ref_remove('${omar}'::uuid, '${id}'::uuid)`) === "f", "a pinned reference could be retired");
  return `snapshot unchanged; ${linePic}; two pinned references unchanged and not removable`;
});
fs.writeFileSync(`${process.env.EVIDENCE_DIR ?? "/tmp"}/qa1-quote-issue.json`, JSON.stringify({ note: "LOCAL rehearsal only: throwaway database, PostgREST, local sign-in stand-in; fictional data", steps: log }, null, 1));
console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
