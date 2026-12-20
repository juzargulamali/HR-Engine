// Builds the fictional starting point for the Sales to Projects file pilot proof (LOCAL STACK ONLY): one bilingual exhibition enquiry with a protected PO, a proposal-linked
// priced file labelled "brief", a safe extract, a revised drawing and a client brief; a hardware-only control enquiry; the people matrix is in the seed.
import { sql, rpc, uid, putObject, pdf } from "./file-pilot-lib.mjs";
import fs from "node:fs";
const CO = "00000000-0000-4000-8000-0000000fa001";
const U = (n) => uid(n);
const must = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.error}`); return r.data; };
const org = must(await rpc("jz", "crm_create_organisation_profile", { p_name: "Fictional Expo Client", p_roles: ["client"], p_country_code: "AE" }), "organisation");
const mkOpp = (ref, title, owner, value) => sql(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency, payment_terms, evidence_type, evidence_reference, evidence_date, closed_at)
  values ('${CO}', '${ref}', '${title}', 'won', 'direct_client', '${org}', '${U(owner)}', '${U(owner)}', ${value}, 'AED', '50% advance, 50% on handover', 'purchase_order', 'PO-9981', current_date, now()) returning id`).split("\n")[0];
const OPP = mkOpp("OPP-FP-0001", 'Bilingual exhibition stand 2027', "omar", 184500);
const OPP_HW = mkOpp("OPP-FP-0002", 'Hardware supply only', "omar", 61200);
const file = async (opp, purpose, name, text, label) => {
  const id = sql(`select gen_random_uuid()`); const path = `${CO}/${opp}/${id}-${name}`;
  await putObject("crm-files", path, text);
  sql(`insert into crm_files (id, opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${id}', '${opp}', '${CO}', 'file', '${label}', '${name}', '${path}', 'application/pdf', ${Buffer.byteLength(text)}, '${purpose}', '${U("omar")}')`);
  return id;
};
const F = {
  po: await file(OPP, "purchase_order", "po-9981-priced.pdf", pdf("priced PO AED 184,500"), "Client purchase order (priced)"),
  dual: await file(OPP, "brief", "boq-priced-brief.pdf", pdf("priced BOQ tagged brief"), "BOQ with prices (tagged brief)"),
  extract: await file(OPP, "brief", "technical-extract-en-ar.pdf", pdf("technical extract, no prices"), "Technical extract (no prices)"),
  drawing1: await file(OPP, "brief", "stand-drawing-v1.pdf", pdf("stand drawing v1"), "Stand drawing v1"),
  brief: await file(OPP, "brief", "client-brief-en-ar.pdf", pdf("client brief"), "Client brief (English and Arabic)"),
  hwSpec: await file(OPP_HW, "brief", "hardware-spec.pdf", pdf("hardware spec"), "Hardware specification"),
};
sql(`insert into crm_proposals (opportunity_id, company_id, version, status, file_id, created_by) values ('${OPP}', '${CO}', 1, 'draft', '${F.dual}', '${U("omar")}')`);
// handovers (real functions, as the people who do this work)
const handover = async (opp, scope) => { const h = must(await rpc("omar", "proj_save_handover", { p_opportunity_id: opp, p_fields: { scope }, p_expected_version: null }), "save handover"); return h; };
const H = await handover(OPP, "Bilingual exhibition stand: build, install, two language videos");
const H_HW = await handover(OPP_HW, "Hardware supply and installation");
fs.writeFileSync(process.env.PILOT_STATE ?? "/tmp/pilot-state.json", JSON.stringify({ CO, OPP, OPP_HW, F, H, H_HW }, null, 1));
console.log(JSON.stringify({ OPP, OPP_HW, H, H_HW, files: Object.keys(F) }));
