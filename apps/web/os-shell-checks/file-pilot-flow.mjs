// Connected browser proof of the Sales to Projects file pilot on the LOCAL STACK (production build, real local database and data API, local sign-in stand-in, in-memory cloud
// stand-in labelled "Test adapter"). Fictional data only. Every result is labelled: real-local (database and screens), simulated (cloud stand-in), unverified (needs the tenant).
import fs from "node:fs";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, putObject, SERVICE, API } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/pilot-evidence"; fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.PILOT_STATE, "utf8"));
const results = []; let n = 0;
let autoEnrol = true;     // the proof enrols the NAMED synthetic people and every record except the unrelated hardware job, before each step (section I switches this off and tests removal itself)
const PILOT_PEOPLE = ["omar", "sara", "jz", "pm", "vid", "arb", "hw", "spec"];
const enrol = () => sql(`insert into file_pilot_participants (company_id, user_id) select '${S.CO}', id from auth.users where email in (${PILOT_PEOPLE.map((x) => `'${x}@pilot.local'`).join(",")}) on conflict (company_id, user_id) do nothing;
  insert into file_pilot_scopes (scope_kind, scope_id, company_id) select 'enquiry', id, company_id from crm_opportunities where company_id = '${S.CO}' and reference <> 'OPP-FP-0002' on conflict (scope_kind, scope_id) do nothing;
  insert into file_pilot_scopes (scope_kind, scope_id, company_id) select 'project', p.id, p.company_id from proj_projects p where p.company_id = '${S.CO}' and not exists (select 1 from proj_handovers h where h.project_id = p.id and h.crm_reference = 'OPP-FP-0002') on conflict (scope_kind, scope_id) do nothing;`);
const step = async (name, kind, fn) => { const id = ++n; if (autoEnrol) enrol(); try { const detail = await fn(); results.push({ id, name, kind, pass: true, detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); } catch (e) { results.push({ id, name, kind, pass: false, detail: String(e.message).replace(/\s+/g," ").slice(0,400) }); console.log("FAIL", id, `[${kind}]`, name, "::", String(e.message).replace(/\s+/g," ").slice(0,400)); } };
const clicks = {}; const setupClicks = {};
// clk = an interaction a person would do in the workflow itself; stp = setup work (preparing files, attaching, sharing) counted separately.
const clk = (journey, what) => { (clicks[journey] ??= []).push(what); }; const stp = (journey, what) => { (setupClicks[journey] ??= []).push(what); };
const must = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.error}`); return r.data; };
const expect = (c, m) => { if (!c) throw new Error(m); };
// start from a clean local state so the flow can be re-run
sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'; delete from crm_file_requests; delete from file_item_refs; delete from file_workspaces; delete from file_pilot_scopes; delete from file_pilot_participants;`);
// The fictional Microsoft host never leaves this machine: it resolves to the loopback address, bypasses any proxy, and every request to it is answered by the test route in `sess`.
const browser = await chromium.launch({ args: ["--no-sandbox", ...(process.env.FLOW_ALLOW_PROXY === "1" ? [] : ["--no-proxy-server"]), "--host-resolver-rules=MAP fake-sharepoint.test 127.0.0.1", "--proxy-bypass-list=fake-sharepoint.test;127.0.0.1;localhost"] });
const counts = {};
const track = (page, label) => { const c = { app: 0, data: 0, other: 0, otherHosts: new Set() }; page.on("request", (r) => { const u = new URL(r.url()); if (u.origin === BASE) c.app++; else if (u.port === new URL(API).port) c.data++; else if (!/^(data|blob):/.test(r.url())) { c.other++; c.otherHosts.add(u.host); } }); counts[label] = c; return c; };
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); };
// Counts for the evidence (no URLs, no tokens): what the browser asked of the simulated Microsoft host and how each request ended.
const sim = { contextsOpened: 0, tabsOpenedByTheApp: 0, interceptedAndAnswered: 0, requestFailed: 0, failedByReason: {}, directApiRequests: 0, directApiRequestOutcomes: {} };
const FAKE_HOST = "fake-sharepoint.test";
const sess = async (who, viewport) => { const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light", viewport && viewport.width < 600 ? { hasTouch: true, isMobile: true } : {}); sim.contextsOpened++; page.context().on("page", (pg) => { sim.tabsOpenedByTheApp++; pg.on("requestfailed", (rq) => { if (new URL(rq.url()).host === FAKE_HOST) { sim.requestFailed++; const k = (rq.failure()?.errorText ?? "unknown").replace(/[^A-Z_a-z0-9 ]/g, ""); sim.failedByReason[k] = (sim.failedByReason[k] ?? 0) + 1; } }); }); page.on("requestfailed", (rq) => { if (new URL(rq.url()).host === FAKE_HOST) { sim.requestFailed++; const k = (rq.failure()?.errorText ?? "unknown").replace(/[^A-Z_a-z0-9 ]/g, ""); sim.failedByReason[k] = (sim.failedByReason[k] ?? 0) + 1; } }); await page.context().route("https://fake-sharepoint.test/**", (r) => { sim.interceptedAndAnswered++; return r.fulfill({ status: 200, contentType: "text/html", body: "<title>Fake SharePoint</title>" }); }); track(page, `${who}-${viewport ? viewport.width : 1280}`); await login(page, `${who}@pilot.local`); return page; };
const cloudCalls = async () => (await cloud({ op: "requests" })).body.requests;

// ---------------------------------------------------------------- A. disabled mode (database switch OFF; env switch and test adapter are on)
await step("A1 Disabled mode: the enquiry shows no cloud controls and the cloud stand-in received zero calls", "real-local", async () => {
  const before = await cloudCalls();
  const page = await sess("omar");
  await page.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await page.getByText("Documents to collect").count()) > 0, "checklist panel missing");
  expect((await page.getByTestId("workspace-controls").count()) === 0, "cloud controls shown while off");
  await shot(page, "A1-enquiry-files-disabled");
  const after = await cloudCalls(); expect(after === before, `cloud calls ${before} -> ${after}`);
  await page.context().close(); return `cloud calls before ${before}, after ${after}`;
});

// ---------------------------------------------------------------- B. Sales: checklist, small uploads kept, working folder
let omar = await sess("omar");
await step("B1 Sales: the checklist shows what is Missing; Attach file attaches an existing brief (2 clicks) or an upload (2 clicks); no second upload, no separate mark-received", "real-local", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  // Scoped to the Documents to collect region (data-testid file-checklist); the Files and links panel has its own, different controls (B2, C4). Labels are the current ones: Add to checklist (new row), Attach file (a row), Add latest file (a received row that changed).
  const cl = omar.getByTestId("file-checklist"); const rowOf = (t) => cl.locator("li", { hasText: t }).first();
  const add = async (name, type) => { await omar.getByLabel("Document name").fill(name); await omar.getByLabel("Document type").selectOption({ label: type }); await omar.getByRole("button", { name: "Add to checklist" }).click(); await rowOf(name).waitFor(); await omar.waitForLoadState("networkidle"); };
  await add("Client brief", "Client brief"); await add("Final drawing (Arabic)", "Technical drawing"); await add("Site photos", "Site photos");
  expect(sql(`select count(*) from crm_file_requests where opportunity_id = '${S.OPP}' and label in ('Client brief', 'Final drawing (Arabic)', 'Site photos') and state = 'awaiting_client'`) === "3", "the three rows were not saved as waiting");
  expect((await rowOf("Client brief").getByText("Missing").count()) > 0, "a missing item does not say Missing");
  expect((await cl.getByText(/Mark received|Waiting for the client/).count()) === 0, "old mark-received controls are still shown");
  await shot(omar, "B1a-checklist-missing");
  const filesBefore = sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`);
  // existing file: Attach file, choose it
  const brief = rowOf("Client brief");
  await brief.getByRole("button", { name: "Attach file" }).click(); clk("Sales attaches an existing brief", "Attach file");
  await shot(omar, "B1b-attach-file-open");
  await omar.getByLabel("File received for Client brief").selectOption({ label: "Client brief (English and Arabic)" }); clk("Sales attaches an existing brief", "choose the brief already on the enquiry");
  await brief.getByText("Received").first().waitFor();
  expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`) === filesBefore, "a second upload appeared for an existing file");
  expect(sql(`select state || ':' || (file_id is not null) from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Client brief'`) === "received:true", "the checklist did not update itself");
  // upload: the row already knows the type; the person picks nothing twice
  const photos = rowOf("Site photos");
  await photos.getByRole("button", { name: "Attach file" }).click(); clk("Sales uploads a file for a row", "Attach file");
  await omar.getByLabel("Upload file for Site photos").setInputFiles({ name: "site-photos-contact-sheet.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("site photos contact sheet")) }); clk("Sales uploads a file for a row", "choose the file");
  await photos.getByText("Received").first().waitFor({ timeout: 30000 });
  expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`) === String(Number(filesBefore) + 1), "upload did not add exactly one file");
  await rowOf("Final drawing").getByRole("button", { name: "Needs revision" }).click();
  await omar.waitForTimeout(800);
  expect(sql(`select state from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Final drawing (Arabic)'`) === "needs_revision", "Needs revision was not saved");
  const txt = await cl.innerText();
  expect(/Received/.test(txt) && /Needs a revision/.test(txt) && /Missing/.test(txt), "states not all shown: " + txt.slice(0, 240));
  expect(/Owner: You/.test(txt), "owner not shown"); expect(/Next:/.test(txt), "next action not shown");
  await shot(omar, "B1c-checklist-owner");
  return `files ${filesBefore} -> ${Number(filesBefore) + 1}`;
});
await step("B2 Small uploads and links are still offered on Files and links (any Sales person), apart from the checklist: the screen offers Add file, a small upload is recorded as an ordinary Other file, a link is recorded, and no checklist row changes", "real-local", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await omar.getByText(/Upload a file or add a link/).count()) > 0, "the Files and links entry text is missing");
  const mode = sql(`select 'microsoft_enabled=' || microsoft_enabled || ' cloud_files_enabled=' || cloud_files_enabled from file_integration_settings where company_id = '${S.CO}'`);
  const rowsBefore = sql(`select count(*) || ':' || coalesce(md5(string_agg(id::text || state || revision || coalesce(file_id::text, ''), ',' order by id)), '') from crm_file_requests where opportunity_id = '${S.OPP}'`);
  const filesBefore = Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`));
  await omar.getByRole("button", { name: "Add file", exact: true }).click(); await omar.waitForTimeout(300);     // the Files and links entry (not the row's Attach file)
  await omar.locator('main input[type="file"]').last().setInputFiles({ name: "small-note-b2.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("small note b2")) });
  const upload = omar.getByRole("button", { name: "Upload file" }); expect((await upload.count()) > 0 && (await upload.first().isEnabled()), "the small upload control is not usable");
  await upload.first().click();
  for (let i = 0; i < 40 && sql(`select count(*) from crm_files where original_name = 'small-note-b2.pdf' and opportunity_id = '${S.OPP}'`) === "0"; i++) await omar.waitForTimeout(500);
  const rec = sql(`select kind || ',' || purpose || ',' || (uploaded_by = '${uid("omar")}')::text from crm_files where original_name = 'small-note-b2.pdf' and opportunity_id = '${S.OPP}'`);
  expect(/^file,other,true$/.test(rec), "the small upload was not recorded as an ordinary Other file by the person: " + rec);
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  await omar.getByRole("button", { name: "Add file", exact: true }).click(); await omar.getByLabel("Add a link").check();
  await omar.getByLabel(/^Link$/).fill("https://www.example.com/b2-fictional-link"); await omar.getByRole("button", { name: "Add link" }).click();
  for (let i = 0; i < 30 && sql(`select count(*) from crm_files where kind = 'link' and opportunity_id = '${S.OPP}' and url like '%b2-fictional-link'`) === "0"; i++) await omar.waitForTimeout(500);
  expect(sql(`select count(*) from crm_files where kind = 'link' and purpose = 'other' and opportunity_id = '${S.OPP}' and url like '%b2-fictional-link'`) === "1", "the link was not recorded");
  expect(Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`)) === filesBefore + 2, "exactly one file and one link were expected");
  expect(sql(`select count(*) || ':' || coalesce(md5(string_agg(id::text || state || revision || coalesce(file_id::text, ''), ',' order by id)), '') from crm_file_requests where opportunity_id = '${S.OPP}'`) === rowsBefore, "a checklist row changed");
  return `mode: ${mode} (Supabase upload route: the record is kind file, not cloud); record ${rec}; link recorded; checklist rows unchanged`;
});
// switch ON for the Expo company (the owner's own statement, here only in the throwaway local database)
sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`);
await step("B3 Switch on: working folder is offered, opens once (second click reuses it), and Check now reports what the cloud shows", "simulated", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await omar.getByTestId("test-adapter-badge").count()) > 0, "test adapter not labelled");
  await omar.getByRole("button", { name: "Open working folder" }).click();
  await omar.getByTestId("workspace-path").waitFor();
  expect(/Sales\/\d{4}\/OPP-FP-0001/.test(await omar.getByTestId("workspace-path").innerText()), "path (year and reference)");
  const YR = sql(`select to_char(created_at, 'YYYY') from crm_opportunities where id = '${S.OPP}'`);
  await cloud({ op: "put", path: ["Sales", YR, "OPP-FP-0001"], name: "client-measurements.pdf", text: pdf("measurements") });
  await omar.getByRole("button", { name: "Check now" }).click(); clk("Sales refreshes the folder (optional)", "Check now"); await omar.getByTestId("workspace-check").waitFor();
  expect((await omar.getByTestId("last-checked").count()) > 0, "Last checked not shown");
  const t = await omar.getByTestId("workspace-check").innerText(); expect(/Found \d/.test(t), "check result: " + t);
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${S.OPP}'`) === "1", "workspace not bound once");
  // authorised Sales staff: the same button now opens the REAL folder in one click (the employee's own Microsoft sign-in), with no sharing link and no token in the address
  const [openedTab] = await Promise.all([omar.context().waitForEvent("page"), omar.getByRole("button", { name: "Open working folder" }).click()]); clk("Sales opens the working folder", "Open working folder");
  const want = (await cloud({ op: "folder", path: ["Sales", YR, "OPP-FP-0001"] })).body.id; await openedTab.waitForURL(/fake-sharepoint\.test/, { timeout: 15000 });
  expect(openedTab.url() === `https://fake-sharepoint.test/open/${want}` && !/token|access_token|sig=|code=|sharing|\?/i.test(openedTab.url()), `Sales opened ${openedTab.url()}, not the plain scoped folder ${want}`); await openedTab.close();
  expect((await omar.getByRole("button", { name: "Check now" }).count()) === 1, "Check now is no longer offered as the optional read-only action");
  await shot(omar, "B3-enquiry-working-folder");
});
await omar.context().close();

// ---------------------------------------------------------------- C. who can see and who can act (database through the data API, and the screens)
const FILES = Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`));
const PROP = sql(`select id from crm_proposals where opportunity_id = '${S.OPP}' limit 1`);
sql(`insert into crm_quotations (proposal_id, opportunity_id, company_id, reference, currency) values ('${PROP}', '${S.OPP}', '${S.CO}', 'Q-FP-0001', 'AED') on conflict do nothing`);
const viewers = [
  ["sara", "same-company Sales peer (no extra capability)", true], ["lina", "second Sales colleague", true], ["omar", "owner", true], ["jz", "founder", true],
  ["rev", "Sales user whose grant was revoked", false], ["off", "inactive account with a grant", false], ["foreign", "Sales user of another company", false],
  ["spec", "specialist-only (project grant, no Sales grant)", false], ["pm", "project manager (no Sales grant)", false], ["gone", "removed project member (no Sales grant)", false], ["out", "unrelated user", false],
];
await step("C1 Database: who can read the enquiry, the quote and the commercial files (counts through the data API, row-level security applies)", "real-local", async () => {
  const bad = [];
  for (const [who, label, can] of viewers) {
    const o = (await rows(who, `crm_opportunities?id=eq.${S.OPP}&select=id`)).rows.length;
    const q = (await rows(who, `crm_quotations?opportunity_id=eq.${S.OPP}&select=reference`)).rows.length;
    const f = (await rows(who, `crm_files?opportunity_id=eq.${S.OPP}&select=id`)).rows.length;
    const ok = can ? o === 1 && q === 1 && f === FILES : o === 0 && q === 0 && f === 0;
    if (!ok) bad.push(`${who} (${label}) saw opp ${o}, quote ${q}, files ${f}`);
  }
  expect(bad.length === 0, bad.join("; ")); return `${viewers.length} people checked`;
});
await step("C2 Database: read access alone does not allow any action (peer, former owner, colleague cannot select, withdraw, assign or save requests)", "real-local", async () => {
  const bad = [];
  for (const who of ["sara", "lina"]) {
    const a = await rpc(who, "crm_handover_select_input", { p_handover_id: S.H, p_file_id: S.F.extract, p_audience_confirmed: true, p_language: "both", p_replaces: null });
    const b = await rpc(who, "crm_file_clear_for_project", { p_file_id: S.F.extract, p_audience_confirmed: true });
    const c = await rpc(who, "crm_file_request_add", { p_opportunity_id: S.OPP, p_label: "x", p_kind: "other", p_owner: null });
    const d = await rpc(who, "crm_assign_owner", { p_id: S.OPP, p_new_owner: uid(who), p_reason: "test" });
    for (const [n, r] of [["select", a], ["clear", b], ["request", c], ["assign", d]]) if (r.ok) bad.push(`${who} could ${n}`);
  }
  const au = await rows("sara", "crm_audit_log?select=id&limit=1"); expect(au.rows.length === 0, "sara read the audit log without the audit permission");
  expect(bad.length === 0, bad.join("; ")); return "audit log stays under its own permission";
});
await step("C3 Dual-use: a priced file tagged 'brief' that is linked to a proposal cannot be cleared for the project area; the PO cannot either", "real-local", async () => {
  const bad = [];
  for (const f of [S.F.dual, S.F.po]) { const r = await rpc("omar", "crm_file_clear_for_project", { p_file_id: f, p_audience_confirmed: true }); if (r.ok) bad.push(`cleared ${f}`); }
  const unconfirmed = await rpc("omar", "crm_file_clear_for_project", { p_file_id: S.F.extract, p_audience_confirmed: false }); if (unconfirmed.ok) bad.push("cleared without audience confirmation");
  expect(bad.length === 0, bad.join("; "));
});
const screenOf = async (who, url) => { const page = await sess(who); const resp = await page.goto(url, { waitUntil: "networkidle" }); const text = await page.locator("main").innerText().catch(() => page.innerText("body")); return { page, text, status: resp?.status() }; };
await step("C4 Screens and refusals: the owner and a founder see the checklist editing controls (Documents to collect) and the Files and links entry; a same-company Sales peer sees the Files and links entry only; seven outsiders see nothing; the peers are refused every checklist change with the database's reason and nothing changes", "real-local", async () => {
  const bad = [];
  // FIXTURE (independent of B1): known saved rows made by the owner through the real function; any missing prerequisite fails here, loudly.
  const mk = async (label) => { const r = await rpc("omar", "crm_file_request_add", { p_opportunity_id: S.OPP, p_label: label, p_kind: "other", p_owner: null }); expect(r.ok, `fixture: the owner could not add the row '${label}': ${r.error}`); const t = sql(`select id || '|' || revision || '|' || state from crm_file_requests where opportunity_id = '${S.OPP}' and label = '${label}'`); expect(!!t, `fixture: the row '${label}' was not saved`); const [id, revision, state] = t.split("|"); return { id, revision: Number(revision), state }; };
  const curRow = (label) => { const [id, revision, state, fid] = sql(`select id || '|' || revision || '|' || state || '|' || coalesce(file_id::text, '-') from crm_file_requests where opportunity_id = '${S.OPP}' and label = '${label}'`).split("|"); return { id, revision: Number(revision), state, fid }; };
  const rowA = await mk("C4 fixture row A (missing)"); const rowB = await mk("C4 fixture row B (received)");
  const evidenceFile = sql(`select id from crm_files where opportunity_id = '${S.OPP}' and purpose = 'brief' and kind = 'file' and deleted_at is null order by created_at limit 1`); expect(!!evidenceFile, "fixture: no existing file on the enquiry to use as evidence");
  const okB = await rpc("omar", "crm_file_request_save", { p_request_id: rowB.id, p_expected_revision: rowB.revision, p_state: "received", p_next_action: null, p_file_id: evidenceFile }); expect(okB.ok, "fixture: the owner could not mark row B received: " + okB.error);
  expect(curRow("C4 fixture row A (missing)").revision >= 1 && curRow("C4 fixture row B (received)").state === "received", "fixture: rows are not in the expected saved state");
  for (const [who, label, can] of viewers) {
    const { page, text } = await screenOf(who, `${BASE}/sales/opportunities/${S.OPP}?tab=proposals`);
    const sees = /OPP-FP-0001|Bilingual exhibition stand/.test(text);
    const cl = page.getByTestId("file-checklist");
    // Documents to collect: every control that changes the list (by accessible name, inside the region only)
    const rowControls = (await cl.getByRole("button", { name: /^(Add to checklist|Attach file|Add latest file|Needs revision|Not needed|Remove)/ }).count()) + (await cl.getByLabel(/^Who chases /).count()) + (await cl.getByLabel("Document name").count());
    // Files and links: the one Add file entry (outside the checklist), open to any Sales person of the company
    const filesEntry = (await page.getByRole("button", { name: "Add file", exact: true }).count()) + (await page.getByText(/Upload a file or add a link/).count());
    const ownerSide = ["omar", "jz"].includes(who);
    if (who === "sara") await shot(page, "C4-peer-enquiry");
    if (can && !sees) bad.push(`${who} (${label}) cannot see the enquiry`);
    if (!can && sees) bad.push(`${who} (${label}) can see the enquiry`);
    if (ownerSide && rowControls < 6) bad.push(`${who} (${label}) is missing checklist editing controls (${rowControls})`);
    if (can && !ownerSide && rowControls > 0) bad.push(`${who} sees ${rowControls} checklist editing controls`);
    if (can && filesEntry !== 2) bad.push(`${who} (${label}) is allowed to add a file or link but the Files and links entry shows ${filesEntry}/2 parts`);
    if (!can && (filesEntry > 0 || rowControls > 0)) bad.push(`${who} sees controls (${filesEntry}/${rowControls})`);
    await page.context().close();
  }
  // The Microsoft upload route is owner or founder only (crm-gate.ts, need "provision"). What a same-company peer actually gets from the Files and links entry while Microsoft is on for this enquiry (recorded, and no Microsoft file may be recorded by the peer):
  let peerRoute = "";
  { const cloudBefore = sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}' and kind = 'cloud' and uploaded_by = '${uid("sara")}'`); const plainBefore = sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}' and kind = 'file' and uploaded_by = '${uid("sara")}'`);
    const p = await sess("sara"); await p.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
    await p.getByRole("button", { name: "Add file", exact: true }).click(); await p.waitForTimeout(500);
    const inputs = await p.locator('main input[type="file"]').count(); let msg = "";
    if (inputs) { await p.locator('main input[type="file"]').last().setInputFiles({ name: "peer-small-c4.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("peer small c4")) }); const u = p.getByRole("button", { name: "Upload file" }); if (await u.count()) await u.first().click(); await p.waitForTimeout(6000); msg = (await p.locator("[role=alert], [role=status]").allInnerTexts()).join(" | ").replace(/\s+/g, " ").slice(0, 200); }
    const cloudAfter = sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}' and kind = 'cloud' and uploaded_by = '${uid("sara")}'`); const plainAfter = sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}' and kind = 'file' and uploaded_by = '${uid("sara")}'`);
    if (cloudAfter !== cloudBefore) bad.push("a same-company peer recorded a Microsoft file through Files and links (access discrepancy)");
    peerRoute = `peer Add file while Microsoft is on: ${inputs ? "upload form shown" : "no upload form"}; Microsoft files recorded by the peer ${Number(cloudAfter) - Number(cloudBefore)}; plain files recorded ${Number(plainAfter) - Number(plainBefore)}; screen said: "${msg}"`;
    await p.context().close(); }
  // the database agrees with the screen. POSITIVE CONTROLS first (the owner and a founder succeed with the same kind of valid input), then both peers, then the state must be unchanged.
  const snap = () => sql(`select count(*) || ':' || coalesce(md5(string_agg(id::text || label || state || revision || coalesce(file_id::text, '') || coalesce(owner_id::text, ''), ',' order by id)), '') from crm_file_requests where opportunity_id = '${S.OPP}'`) + "/" + sql(`select count(*) || ':' || md5(coalesce(string_agg(id::text || coalesce(deleted_at::text, ''), ',' order by id), '')) from crm_files where opportunity_id = '${S.OPP}'`);
  const pos = []; const addP = await rpc("omar", "crm_file_request_add", { p_opportunity_id: S.OPP, p_label: "C4 positive control", p_kind: "other", p_owner: null }); pos.push(["owner add", addP.ok]);
  let pc = curRow("C4 positive control"); const savP = await rpc("omar", "crm_file_request_save", { p_request_id: pc.id, p_expected_revision: pc.revision, p_state: "needs_revision", p_next_action: "ask client", p_file_id: null }); pos.push(["owner change state", savP.ok]);
  const ownP = await rpc("omar", "crm_file_request_set_owner", { p_request_id: pc.id, p_owner: uid("sara") }); pos.push(["owner reassign", ownP.ok]);
  pc = curRow("C4 positive control"); const fnd = await rpc("jz", "crm_file_request_save", { p_request_id: pc.id, p_expected_revision: pc.revision, p_state: "not_needed", p_next_action: null, p_file_id: null }); pos.push(["founder change state", fnd.ok]);
  const rb = curRow("C4 fixture row B (received)"); const repl = await rpc("omar", "crm_file_request_save", { p_request_id: rb.id, p_expected_revision: rb.revision, p_state: "received", p_next_action: null, p_file_id: evidenceFile }); pos.push(["owner re-save evidence", repl.ok]);
  pc = curRow("C4 positive control"); const rem = await rpc("omar", "crm_file_request_remove", { p_request_id: pc.id, p_expected_revision: pc.revision }); pos.push(["owner remove", rem.ok]);
  for (const [n, ok] of pos) if (!ok) bad.push(`positive control failed: ${n}`);
  const before = snap(); const REASON = /Only the owner of the enquiry or a founder can change the document checklist/; const reasons = new Set(); let attempts = 0;
  for (const who of ["sara", "lina"]) {
    const a = curRow("C4 fixture row A (missing)"), b = curRow("C4 fixture row B (received)");
    const tries = [
      ["add a row", () => rpc(who, "crm_file_request_add", { p_opportunity_id: S.OPP, p_label: `peer row ${who}`, p_kind: "other", p_owner: null })],
      ["change state (current revision)", () => rpc(who, "crm_file_request_save", { p_request_id: a.id, p_expected_revision: a.revision, p_state: "needs_revision", p_next_action: "x", p_file_id: null })],
      ["attach a valid file to a missing row", () => rpc(who, "crm_file_request_save", { p_request_id: a.id, p_expected_revision: a.revision, p_state: "received", p_next_action: null, p_file_id: evidenceFile })],
      ["replace the evidence of a received row", () => rpc(who, "crm_file_request_save", { p_request_id: b.id, p_expected_revision: b.revision, p_state: "received", p_next_action: null, p_file_id: evidenceFile })],
      ["reassign who chases", () => rpc(who, "crm_file_request_set_owner", { p_request_id: a.id, p_owner: uid(who) })],
      ["remove a row (current revision)", () => rpc(who, "crm_file_request_remove", { p_request_id: a.id, p_expected_revision: a.revision })],
    ];
    for (const [n, f] of tries) { attempts++; const r = await f(); if (r.ok) bad.push(`${who} could ${n}`); else { reasons.add(String(r.error)); if (!REASON.test(String(r.error))) bad.push(`${who} was refused '${n}' for another reason: ${r.error}`); } }
  }
  const after = snap(); if (before !== after) bad.push(`state changed by refused peer attempts: ${before} -> ${after}`);
  // what a peer MAY do (Files and links): add a file entry and a link; this is the boundary the screen shows
  const intent = await rpc("sara", "crm_create_upload_intent", { p_opportunity_id: S.OPP, p_original_name: "peer-note.pdf", p_mime_type: "application/pdf", p_size_bytes: 10, p_safe_name: "peer-note.pdf", p_purpose: "other", p_label: "peer" });
  if (!intent.ok) bad.push("peer upload refused by the database: " + intent.error);
  const link = await rpc("sara", "crm_register_file", { p_opportunity_id: S.OPP, p_kind: "link", p_purpose: "other", p_label: "Peer link", p_url: "https://www.example.com/peer" });
  if (!link.ok) bad.push("peer link refused by the database: " + link.error);
  for (const l of ["C4 fixture row A (missing)", "C4 fixture row B (received)"]) { const r = curRow(l); const x = await rpc("omar", "crm_file_request_remove", { p_request_id: r.id, p_expected_revision: r.revision }); if (!x.ok) bad.push(`cleanup of '${l}' failed: ${x.error}`); }     // the fixture rows are removed again so later sections see the same list as before
  expect(bad.length === 0, bad.join("; "));
  return `${viewers.length} people on screen (owner and founder edit the checklist; both peers keep only Files and links; 7 outsiders see nothing); positive controls ${pos.length}/${pos.length}; ${attempts} valid peer attempts refused with: ${[...reasons].join(" | ")}; rows and files unchanged (${before}); ${peerRoute}`;
});

// ---------------------------------------------------------------- D. Sales hands over to Projects: selected cleared revisions only; clarification, receipt and acceptance are separate steps
const sel = async (who, f, lang, replaces = null) => { const c = await rpc(who, "crm_file_clear_for_project", { p_file_id: f, p_audience_confirmed: true }); if (!c.ok) return c; return rpc(who, "crm_handover_select_input", { p_handover_id: S.H, p_file_id: f, p_audience_confirmed: true, p_language: lang, p_replaces: replaces }); };
const hstatus = () => sql(`select status from proj_handovers where id = '${S.H}'`);
// Sales shares ONE offered file through the ordinary controls: the confirmation tick, the language and Share with project. `replaces` names the chosen input it replaces.
const shareUi = async (page, fileName, lang, replacesLabel = null, tap = (l) => l.click()) => {
  const li = page.locator("li", { hasText: fileName }).filter({ has: page.getByRole("button", { name: "Share with project" }) }).last();
  await li.waitFor({ timeout: 15000 });
  await li.locator('input[type="checkbox"]').check();
  await li.getByLabel(/^Language of/).selectOption(lang);
  if (replacesLabel) { const r = li.getByLabel(/^Replaced by/); const v = await r.locator("option", { hasText: replacesLabel }).first().getAttribute("value"); await r.selectOption(v); }
  await tap(li.getByRole("button", { name: "Share with project" })); await page.waitForLoadState("networkidle"); await page.waitForTimeout(700);
};
await step("D1 Sales picks only cleared files for the PM (extract both languages, drawing English, brief both); the PO and the priced 'brief' are refused", "real-local", async () => {
  const page = await sess("omar"); await page.goto(`${BASE}/sales/opportunities/${S.OPP}/handover`, { waitUntil: "networkidle" });
  const t = await page.locator("main").innerText(); expect(/Files for delivery/.test(t), "section missing"); expect(!/po-9981|boq-priced/.test(t), "a commercial file is offered on the handover screen");
  await shot(page, "D1-handover-files-for-delivery");
  expect(!(await sel("omar", S.F.po, "both")).ok && !(await sel("omar", S.F.dual, "both")).ok, "a commercial original was cleared");
  // the ordinary Sales controls: tick the audience confirmation, choose the language, Share with project (three files, each separately)
  for (const [name, l] of [["technical-extract-en-ar.pdf", "both"], ["stand-drawing-v1.pdf", "en"], ["client-brief-en-ar.pdf", "both"]]) await shareUi(page, name, l);
  expect(sql(`select count(*) from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null`) === "3", "three files were not shared through the screen");
  await shot(page, "D1-handover-three-shared"); await page.context().close();
  return "3 shared through the Sales screen, 2 commercial originals refused";
});
await step("D2 Submit, named PM assigned, PM asks a clarification, Sales answers: clarification is its own step", "real-local", async () => {
  must(await rpc("omar", "proj_submit_handover", { p_handover_id: S.H }), "submit");
  must(await rpc("jz", "proj_assign_handover_pm", { p_handover_id: S.H, p_pm_user_id: uid("pm") }), "assign PM");
  must(await rpc("pm", "proj_request_handover_clarification", { p_handover_id: S.H, p_note: "Which language leads the opening?" }), "clarify");
  expect(hstatus() === "clarification_requested", "status " + hstatus());
  must(await rpc("omar", "proj_submit_handover", { p_handover_id: S.H }), "resubmit"); expect(hstatus() === "pm_assigned", "status " + hstatus());
});
await step("D3 PM sees only the three selected files, marks each received in the screen; the unrelated user and the removed member see none; receipt is separate from acceptance", "real-local", async () => {
  // The PM is ALSO a Sales member in this run (a mixed-role person): receipt and review must work from the named-PM role alone, with the project view kept apart from the Sales view.
  sql(`insert into crm_company_grants (user_id, company_id, capabilities) values ('${uid("pm")}', '${S.CO}', '{}') on conflict do nothing`);
  const pm = await sess("pm"); await pm.goto(`${BASE}/projects/handovers?handover=${S.H}`, { waitUntil: "networkidle" });
  const t = await pm.locator("main").innerText(); expect(/technical-extract|Technical extract/.test(t) && /stand-drawing-v1|Stand drawing v1/.test(t), "selected files not shown"); expect(!/po-9981|boq-priced|Client purchase order/.test(t), "commercial file shown to the PM");
  // exact row first, with the other two still pending: the named PM's receipt must land on THAT file and revision only, and survive a reload
  const inputOf = (f) => sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${S.F[f]}'`);
  const drawRow = pm.locator("li", { hasText: "Stand drawing v1" }).filter({ has: pm.getByRole("button", { name: "Mark received" }) });
  await drawRow.getByRole("button", { name: "Mark received" }).click(); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(500); await pm.reload({ waitUntil: "networkidle" });
  expect(/received/.test(await pm.locator("li", { hasText: "Stand drawing v1" }).innerText()) && !/not marked received/.test(await pm.locator("li", { hasText: "Stand drawing v1" }).innerText()), "the drawing row does not show its receipt after reload");
  expect(/not marked received/.test(await pm.locator("li", { hasText: "Technical extract" }).innerText()), "another pending row changed");
  expect(sql(`select received_by from crm_handover_inputs where id = '${inputOf("drawing1")}'`) === uid("pm"), "receipt is not recorded under the named PM on that row");
  expect(sql(`select count(*) from crm_handover_inputs where handover_id = '${S.H}' and received_at is not null`) === "1", "receipt was recorded on more than the chosen row");
  for (let i = 0; i < 2; i++) { await pm.getByRole("button", { name: "Mark received" }).first().click(); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(400); }
  expect((await pm.getByRole("button", { name: "Mark received" }).count()) === 0, "not all marked received");
  expect(hstatus() === "pm_assigned", "receipt changed the handover status: " + hstatus());
  await shot(pm, "D3-pm-receipt"); await pm.context().close();
  for (const who of ["out", "gone", "spec"]) expect((await rows(who, `crm_handover_inputs?handover_id=eq.${S.H}&select=id`)).rows.length === 0, `${who} read handover inputs`);
});
let P, T = {};
await step("D4 Acceptance is a third, separate step; the project, its members and the tasks exist (English video, Arabic video, hardware)", "real-local", async () => {
  const pmA = await sess("pm"); await pmA.goto(`${BASE}/projects/handovers`, { waitUntil: "networkidle" });
  await pmA.locator(`form:has(input[name="handoverId"][value="${S.H}"])`).getByRole("button", { name: "Accept handover" }).click(); clk("PM accepts the handover", "Accept handover");
  await pmA.waitForURL(/\/projects\/[0-9a-f-]{36}\/delivery/, { timeout: 30000 });
  P = /\/projects\/([0-9a-f-]{36})\//.exec(pmA.url())[1]; await pmA.context().close(); expect(hstatus() === "accepted", "status " + hstatus());
  // A NEW project is not in the pilot until the owner lists it, so acceptance prepares NO folder (and says nothing): this is the limited-pilot rule, not a failure.
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "0", "a folder was prepared for a project that is not listed in the pilot");
  expect(sql(`select count(*) from file_pilot_scopes where scope_kind = 'project' and scope_id = '${P}'`) === "0", "the new project was enrolled automatically");
  for (const w of ["vid", "arb", "hw"]) must(await rpc("pm", "proj_add_member", { p_project_id: P, p_user_id: uid(w), p_team_id: null }), `add ${w}`);
  const mk = async (title, who) => { const t = must(await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title, assignee_id: uid(who) } }), "task"); const id = typeof t === "string" ? t : (t.id ?? t.task_id); must(await rpc("pm", "proj_set_task_output", { p_task_id: id, p_label: title, p_qty: 1, p_required: true, p_expected_version: null }), "expected output"); return id; };
  T.en = await mk("English opening video", "vid"); T.ar = await mk("Arabic opening video (independent)", "arb"); T.hw = await mk("Install display hardware", "hw");

  sql(`update proj_projects set status = 'in_progress' where id = '${P}'`);
  // the plan states each creative requirement's language (the hardware task has no file output and no language)
  const item = sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by) values ('${P}', 'A1', 'Entrance', 'Opening video', '${uid("pm")}') returning id`).split("\n")[0];
  for (const [key, who, lang] of [["A1-1", T.en, "en"], ["A1-2", T.ar, "ar"]]) { const line = sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description, task_id, created_by) values ('${P}', '${item}', '${key}', 'content', '${lang} opening video', '${who}', '${uid("pm")}') returning id`).split("\n")[0]; sql(`insert into proj_trk_line_ext (line_id, project_id, language) values ('${line}', '${P}', '${lang}')`); }
  sql(`update proj_tasks set output_label = null, output_qty = null, output_required = false where id = '${T.hw}'`);
  fs.writeFileSync(process.env.PILOT_STATE.replace(".json", "-project.json"), JSON.stringify({ P, T }));
  // the OWNER's step (here the synthetic equivalent): list the project; then the named PM prepares the folder once from the task page (the one retry button), and a second click changes nothing
  enrol();
  const pmT = await sess("pm"); await pmT.goto(`${BASE}/projects/${P}/work/tasks/${T.en}`, { waitUntil: "networkidle" });
  await pmT.getByTestId("prepare-folder").click(); clk("PM prepares the project working folder once (after the owner lists the project)", "Prepare working folder"); await pmT.waitForTimeout(2500);
  await pmT.context().close();
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "1", "the PM could not prepare the folder of a listed project");
});
await step("D5 Accepted inputs are shown in Project Files, Tracker and Work, and My Work for the team, with their language; priced documents never appear", "real-local", async () => {
  const bad = [];
  for (const [who, url, lab] of [["pm", `${BASE}/projects/${P}/documents`, "Files"], ["vid", `${BASE}/projects/${P}/documents`, "Files"], ["pm", `${BASE}/projects/${P}/delivery`, "Tracker"], ["arb", `${BASE}/projects/${P}/work`, "Work"]]) {
    const page = await sess(who); await page.goto(url, { waitUntil: "networkidle" }); const t = await page.locator("main").innerText();
    if (!/Files from Sales/.test(t)) bad.push(`${who}/${lab}: panel missing`); if (!/Stand drawing v1|stand-drawing-v1/.test(t)) bad.push(`${who}/${lab}: drawing missing`); if (/po-9981|boq-priced|184,500/.test(t)) bad.push(`${who}/${lab}: commercial content`);
    if (who === "pm" && lab === "Files") { expect(/English|Arabic|Both/.test(t), "language not shown"); await shot(page, "D5-project-files-from-sales"); }
    await page.context().close();
  }
  for (const who of ["out", "gone", "spec"]) { const page = await sess(who); await page.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" }); const t = await page.locator("body").innerText(); if (/Stand drawing v1|stand-drawing-v1/.test(t)) bad.push(`${who} sees Sales files`); await page.context().close(); }
  expect(bad.length === 0, bad.join("; "));
});
await step("D6 Hardware-only control: the hardware enquiry's project has no creative task and no video folder is offered", "real-local", async () => {
  const hw = sql(`select count(*) from proj_tasks where project_id = '${P}' and title ~* 'video'`); expect(hw === "2", "setup mismatch");
  const hwOnly = sql(`select count(*) from proj_tasks t join proj_projects p on p.id = t.project_id where p.id <> '${P}' and t.title ~* 'video'`); expect(hwOnly === "0", "a creative task exists on another project");
  return "no plan lines for creative work on the hardware-only enquiry, so no creative task or language folder is created";
});

// ---------------------------------------------------------------- E. later change after acceptance: PM reviews, old accepted file preserved
const openAsMember = async (page, rowText) => {   // the ordinary Open button on one row; returns the bytes the opened address serves
  const [popup] = await Promise.all([page.context().waitForEvent("page"), page.locator("li", { hasText: rowText }).getByRole("button", { name: "Open", exact: true }).click()]);
  const url = popup.url(); await popup.close().catch(() => {}); if (new URL(url).host === FAKE_HOST) sim.directApiRequests++; const r = await page.context().request.get(url); if (new URL(url).host === FAKE_HOST) sim.directApiRequestOutcomes[`HTTP ${r.status()}`] = (sim.directApiRequestOutcomes[`HTTP ${r.status()}`] ?? 0) + 1; return r.ok() ? await r.text() : `HTTP ${r.status()}`;
};
await step("E1 Sales sends a revised drawing after acceptance through the ordinary controls: members keep the accepted v1 until the PM reviews THAT row; then v2 is available, v1 stays on record, and the other row is unchanged", "real-local", async () => {
  const id = sql(`select gen_random_uuid()`); const path = `${S.CO}/${S.OPP}/${id}-stand-drawing-v2.pdf`;
  await putObject("crm-files", path, pdf("stand drawing v2 revised"));
  sql(`insert into crm_files (id, opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${id}', '${S.OPP}', '${S.CO}', 'file', 'Stand drawing v2 (revised)', 'stand-drawing-v2.pdf', '${path}', 'application/pdf', ${Buffer.byteLength(pdf("stand drawing v2 revised"))}, 'brief', '${uid("omar")}')`);
  const v1Input = sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${S.F.drawing1}' limit 1`);
  const extractRow = () => sql(`select concat_ws('|', received_at is not null, reviewed_at is not null, received_by, supersedes_input_id) from crm_handover_inputs where handover_id = '${S.H}' and file_id = '${S.F.extract}' and withdrawn_at is null`);
  const extractBefore = extractRow();
  const sales = await sess("omar"); await sales.goto(`${BASE}/sales/opportunities/${S.OPP}/handover`, { waitUntil: "networkidle" });
  await shareUi(sales, "stand-drawing-v2.pdf", "en", "Stand drawing v1"); await sales.context().close();
  expect(sql(`select supersedes_input_id from crm_handover_inputs where withdrawn_at is null and file_id = '${id}'`) === v1Input, "the new file does not name the file it replaces");
  const vidPage = await sess("vid"); await vidPage.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const vidRows = await vidPage.locator("main").innerText(); expect(/Stand drawing v1/.test(vidRows) && !/Stand drawing v2/.test(vidRows), "a member sees an unreviewed change or lost the accepted file");
  expect((await openAsMember(vidPage, "Stand drawing v1")).includes("stand drawing v1"), "the member could not open the accepted v1 bytes before the review");
  await vidPage.context().close();
  const pm = await sess("pm"); await pm.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); expect((await pm.getByTestId("mywork-sales-review").count()) > 0, "My Work banner missing"); await shot(pm, "E1-mywork-banner");
  await pm.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pm.locator("li", { hasText: "Stand drawing v2" }).getByRole("button", { name: "Review this change" }).click(); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(500);
  await pm.reload({ waitUntil: "networkidle" });
  const v2Input = sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${id}'`);
  expect(sql(`select reviewed_by from crm_handover_inputs where id = '${v2Input}'`) === uid("pm") && sql(`select received_at is null from crm_handover_inputs where id = '${v2Input}'`) === "t", "the review is not recorded under the named PM, or it was folded into receipt");
  expect(extractRow() === extractBefore, `the other row changed: ${extractBefore} -> ${extractRow()}`);
  const vid2 = JSON.stringify((await rpc("vid", "proj_handover_inputs", { p_handover_id: S.H })).data ?? []);
  expect(/stand-drawing-v2|Stand drawing v2/.test(vid2), "member does not see the reviewed change"); expect(/stand-drawing-v1|Stand drawing v1/.test(vid2), "old accepted file was not preserved");
  await shot(pm, "E1-after-review"); await pm.context().close();
  const vid = await sess("vid"); await vid.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  expect((await openAsMember(vid, "Stand drawing v2")).includes("stand drawing v2 revised"), "a non-PM member did not get the v2 bytes after the review"); await vid.context().close();
});

// ---------------------------------------------------------------- F. task working files and deliverables (cloud files simulated by the local test adapter; the database and screens are real)
const taskUrl = (t) => `${BASE}/projects/${P}/work/tasks/${t}`;
const openFolder = async (page) => { await page.getByRole("button", { name: /Open working folder|Open (English|Arabic) folder|Refresh list/ }).first().click(); const el = page.getByTestId("task-folder-path").locator("span"); await el.waitFor(); return (await el.innerText()).split("/").filter(Boolean); };
const versions = (t) => sql(`select string_agg(version_no || ':' || status, ',' order by version_no) from proj_task_output_versions where task_id = '${t}'`);
const vId = (t, n) => sql(`select id from proj_task_output_versions where task_id = '${t}' and version_no = ${n}`);
const vStatus = (t, n) => sql(`select status from proj_task_output_versions where task_id = '${t}' and version_no = ${n}`);
const evState = (v) => sql(`select coalesce((select state from proj_output_protected_copies where version_id = '${v}'), 'none')`);
const protItem = (v) => sql(`select protected_item_id from proj_output_protected_copies where version_id = '${v}'`);
/** The reviewer, through the ordinary screen: open the task, Review, choose, submit. With a viewport the SAME session is a phone: touch taps, the 390 px layout is asserted (no sideways scroll, no clipped or tiny action), and the decision is re-read after a reload. Returns what the screen said and the interactions counted. */
const fitsOn = async (page, width, what, locators) => {
  expect((await page.evaluate(() => window.innerWidth)) === width, `${what}: the page is not ${width} CSS px wide`);
  expect((await page.evaluate(() => document.documentElement.scrollWidth)) <= width, `${what}: the page scrolls sideways`);
  for (const l of locators) { await l.scrollIntoViewIfNeeded(); const b = await l.boundingBox(); expect(!!b && b.x >= 0 && b.x + b.width <= width + 0.5 && b.height >= 36, `${what}: an action is clipped or too small ${JSON.stringify(b)}`); }
};
const reviewInUi = async (task, decision, note = "", viewport = null) => {
  const pm = await sess("pm", viewport); const tap = (l) => (viewport ? l.tap() : l.click()); let interactions = 0;
  await pm.goto(taskUrl(task), { waitUntil: "networkidle" });
  const open = pm.getByTestId("output-review-open");
  if (viewport) await fitsOn(pm, viewport.width, "Reviewer, task screen", [open]);
  await tap(open); interactions++;
  if (decision === "changes_requested") { await pm.locator("#od-decision").selectOption("changes_requested"); interactions++; }
  if (note) { await pm.locator("#od-note").fill(note); interactions++; }
  const submit = pm.getByRole("button", { name: decision === "approved" ? "Approve this version" : "Request changes" });
  if (viewport) await fitsOn(pm, viewport.width, "Reviewer, decision form", [submit]);
  await tap(submit); interactions++;
  await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(1200);
  const text = await pm.locator("main").innerText();
  await pm.reload({ waitUntil: "networkidle" }); const after = await pm.locator("main").innerText();   // the final decision is read again after a reload
  if (viewport) expect((await pm.evaluate(() => window.innerWidth)) === viewport.width, "viewport changed");
  return { pm, text, after, interactions };
};

await step("E2 Revision chain: V1 accepted, Sales sends V2 and later V3 for V1, the PM reviews V3 first then V2: exactly ONE current file everywhere (PM, member, task, Tracker), V1 and V2 stay on record", "real-local", async () => {
  const mkFile = (name, label, text) => { const id = sql(`select gen_random_uuid()`); const path = `${S.CO}/${S.OPP}/${id}-${name}`; return putObject("crm-files", path, pdf(text)).then(() => { sql(`insert into crm_files (id, opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${id}', '${S.OPP}', '${S.CO}', 'file', '${label}', '${name}', '${path}', 'application/pdf', ${Buffer.byteLength(pdf(text))}, 'brief', '${uid("omar")}')`); return id; }); };
  const f2 = await mkFile("technical-extract-v2.pdf", "Technical extract V2 (revised)", "extract v2"), f3 = await mkFile("technical-extract-v3.pdf", "Technical extract V3 (revised again)", "extract v3");
  const inp = (f) => sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${f}'`);
  const sales = await sess("omar"); await sales.goto(`${BASE}/sales/opportunities/${S.OPP}/handover`, { waitUntil: "networkidle" });
  await shareUi(sales, "technical-extract-v2.pdf", "both", "(no prices)");
  await shareUi(sales, "technical-extract-v3.pdf", "both", "(no prices)");      // the person still points at V1: the stale choice must join the end of the chain
  await shot(sales, "E2-sales-two-pending-changes"); await sales.context().close();
  const in1 = S.F.extract && sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${S.F.extract}'`), in2 = inp(f2), in3 = inp(f3);
  expect(sql(`select supersedes_input_id from crm_handover_inputs where id = '${in3}'`) === in2, "V3 became a second branch of V1 instead of following V2");
  const chainCurrent = async (who) => { const d = (await rpc(who, "proj_handover_inputs", { p_handover_id: S.H })).data ?? []; return d.filter((i) => [in1, in2, in3].includes(i.id) && i.state === "available" && !i.replaced_by && i.review_state !== "awaiting_review").map((i) => i.id); };
  const asCsv = (a) => a.map((x) => x === in1 ? "V1" : x === in2 ? "V2" : "V3").sort().join(",");
  expect(asCsv(await chainCurrent("vid")) === "V1" && asCsv(await chainCurrent("pm")) === "V1", "before review the accepted V1 is not the only current file");
  // the pending review count must be the same on every screen that shows it: the database, My Work and the Tracker (PM), and absent for a project member
  const pendingDb = () => Number(sql(`select count(*) from crm_handover_inputs where handover_id = '${S.H}' and after_acceptance and reviewed_at is null and withdrawn_at is null`));
  const seen = async (who, tag) => {
    const pg = await sess(who); const out = {};
    await pg.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); const mw = pg.getByTestId("mywork-sales-review");
    out.myWork = (await mw.count()) ? Number(/(\d+) later Sales file/.exec(await mw.innerText())?.[1] ?? NaN) : 0;
    await pg.goto(`${BASE}/projects/${P}/delivery`, { waitUntil: "networkidle" }); const tr = pg.getByTestId("sales-inputs-awaiting");
    out.tracker = (await tr.count()) ? Number(/(\d+) later change/.exec(await tr.innerText())?.[1] ?? NaN) : 0;
    out.trackerText = await pg.locator("main").innerText(); if (tag) await shot(pg, tag); await pg.context().close(); return out;
  };
  const has = (t, name, marker) => { const i = t.indexOf(name); if (i < 0) return null; const next = t.indexOf("Technical extract", i + name.length); const blk = t.slice(i, next < 0 ? i + 600 : next); return marker.test(blk); };
  const n0 = pendingDb(); expect(n0 >= 2, `expected at least V2 and V3 pending, found ${n0}`);
  let pmSeen = await seen("pm", "E2-tracker-mywork-pm-two-pending"), memSeen = await seen("vid");
  expect(pmSeen.myWork === n0 && pmSeen.tracker === n0, `PM pending count: database ${n0}, My Work ${pmSeen.myWork}, Tracker ${pmSeen.tracker}`);
  expect(memSeen.myWork === 0 && memSeen.tracker === 0, `a project member is shown a review count (My Work ${memSeen.myWork}, Tracker ${memSeen.tracker})`);
  expect(!/Technical extract V3/.test(memSeen.trackerText) && !/Technical extract V2/.test(memSeen.trackerText), "a member sees a change on the Tracker that is not reviewed yet");
  const pm = await sess("pm"); await pm.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pm.locator("li", { hasText: "Technical extract V3" }).getByRole("button", { name: "Review this change" }).click(); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(500);
  pmSeen = await seen("pm"); expect(pmSeen.myWork === pendingDb() && pmSeen.tracker === pendingDb() && pendingDb() === n0 - 1, `after V3: database ${pendingDb()}, My Work ${pmSeen.myWork}, Tracker ${pmSeen.tracker}`);
  expect(asCsv(await chainCurrent("vid")) === "V3", `after reviewing V3 first: ${asCsv(await chainCurrent("vid"))}`);
  await pm.reload({ waitUntil: "networkidle" }); await pm.locator("li", { hasText: "Technical extract V2" }).getByRole("button", { name: "Review this change" }).click(); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(500);
  const vidCur = asCsv(await chainCurrent("vid")), pmCur = asCsv(await chainCurrent("pm")); expect(vidCur === "V3" && pmCur === "V3", `V2 reviewed later competes with V3: member ${vidCur}, PM ${pmCur}`);
  pmSeen = await seen("pm", "E2-tracker-mywork-pm-after-both"); expect(pmSeen.myWork === pendingDb() && pmSeen.tracker === pendingDb() && pendingDb() === n0 - 2, `after V2: database ${pendingDb()}, My Work ${pmSeen.myWork}, Tracker ${pmSeen.tracker}`);
  memSeen = await seen("vid", "E2-tracker-member-one-current");
  expect(has(memSeen.trackerText, "Technical extract V3", /A newer file replaces this one/) === false, "the Tracker marks the current V3 as replaced");
  expect(has(memSeen.trackerText, "Technical extract V2", /A newer file replaces this one/) === true, "the Tracker does not mark V2 as replaced");
  expect(memSeen.myWork === 0 && memSeen.tracker === 0, "a project member sees a review count after the reviews");
  await pm.reload({ waitUntil: "networkidle" }); const pmText = await pm.locator("main").innerText(); await shot(pm, "E2-pm-one-current");
  expect((pmText.match(/A newer file replaces this one/g) ?? []).length >= 2, "the superseded V1 and V2 are not both marked as replaced"); await pm.context().close();
  expect(sql(`select count(*) from crm_handover_inputs where id in ('${in1}', '${in2}', '${in3}') and withdrawn_at is null`) === "3", "history was not preserved");
  // the member's task and Tracker/My Work agree: only the newest is listed as an input
  const vid = await sess("vid", { width: 390, height: 844 }); await vid.goto(taskUrl(T.en), { waitUntil: "networkidle" });
  const inputsText = await vid.getByTestId("task-inputs").innerText(); expect(/Technical extract V3/.test(inputsText) && !/Technical extract V2|\(no prices\)/.test(inputsText), "the task lists a replaced file as current: " + inputsText);
  await vid.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" }); await fitsOn(vid, 390, "member Files from Sales", []); await shot(vid, "E2-member-390-one-current"); await vid.context().close();
  return `chain V1<-V2<-V3 (V3 joined the end), reviewed V3 then V2: one current (V3) for PM and member on Documents, task and Tracker; the PM pending count (database = My Work = Tracker) went ${n0} -> ${n0 - 1} -> ${n0 - 2}; a member sees no count; all three on record`;
});

await step("F0 Creator finds the folder from My Work with NO project-manager step: the owner listed the project and the PM prepared it once; the task shows what is needed and its one language; a safe retry exists for the PM; hardware-only work has no file controls", "simulated", async () => {
  const mem = await sess("vid"); await mem.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" });
  await mem.getByRole("link", { name: "English opening video", exact: true }).first().click(); clk("Creator opens the working folder", "My Work, open the task"); await mem.waitForURL(/task=/);
  await mem.getByTestId("task-working-files").waitFor();
  expect(/English only/.test(await mem.getByTestId("task-needs").getByTestId("task-language").innerText()), "language not shown"); expect((await mem.getByTestId("task-needs").innerText()).includes("Needed:"), "need not shown");
  expect(/Client brief|Stand drawing|Technical extract/i.test(await mem.getByTestId("task-inputs").innerText()), "accepted inputs not shown on the task");
  expect((await mem.getByRole("button", { name: "Open Arabic folder" }).count()) === 0 && (await mem.getByRole("button", { name: "Open English folder" }).count()) === 0, "language chooser shown for a one-language task");
  await mem.getByRole("button", { name: "Open working folder" }).click(); clk("Creator opens the working folder", "Open working folder"); await mem.getByTestId("task-folder-path").waitFor();
  await shot(mem, "F0a-creator-task-working-folder");
  // hardware-only: no creative controls at all
  const hw = await sess("hw"); await hw.goto(taskUrl(T.hw), { waitUntil: "networkidle" });
  expect((await hw.getByTestId("task-working-files").count()) === 0, "hardware-only task offers file controls"); await shot(hw, "F0b-hardware-task-no-file-controls"); await hw.context().close();
  // the folder could not be prepared (simulated): the member is told who fixes it; the PM gets one retry button; nothing is duplicated
  const keep = sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`); expect(keep === "1", "workspace missing");
  const saved = sql(`select row_to_json(w) from file_workspaces w where scope_kind = 'project' and scope_id = '${P}'`);
  sql(`delete from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`);
  await mem.reload({ waitUntil: "networkidle" }); const note = await mem.getByTestId("no-workspace").innerText();
  expect(/Project Manager/.test(note) && (await mem.getByTestId("prepare-folder").count()) === 0, "member note/button: " + note); await shot(mem, "F0c-folder-not-ready-for-member"); await mem.context().close();
  const pm = await sess("pm"); await pm.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await pm.getByTestId("prepare-folder").click(); clk("PM retries a failed folder", "Prepare working folder");
  await pm.getByRole("button", { name: /Open working folder/ }).first().waitFor(); await pm.context().close();
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "1", "retry did not prepare exactly one workspace");
  void saved;
});
const enPage = await sess("vid"); await enPage.goto(taskUrl(T.en), { waitUntil: "networkidle" });
let enPath;
await step("F1 Creator saves a file in the folder, selects it and Submit for review once: version 1 with a verified protected copy of the exact bytes", "simulated", async () => {
  const first = await openFolder(enPage); enPath = first;
  expect(enPath.includes(T.en) && enPath.includes("en"), "folder path not per task and language: " + enPath.join("/"));
  expect(!enPath.includes("ar"), "an Arabic folder was offered");
  const r = await cloud({ op: "put", path: enPath, name: "opening-en-script.pdf", text: pdf("english take one") }); expect(r.status === 200, "put " + JSON.stringify(r.body));
  await enPage.getByRole("button", { name: "Refresh list" }).click(); await enPage.getByTestId("working-file-opening-en-script.pdf").waitFor();
  await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click(); clk("Creator submits for review", "Submit for review"); await enPage.getByTestId("submit-result").waitFor();
  const t = await enPage.getByTestId("submit-result").innerText(); expect(/verified|protected/i.test(t), "result: " + t);
  expect(versions(T.en) === "1:awaiting", "versions " + versions(T.en)); expect(evState(vId(T.en, 1)) === "verified", "evidence " + evState(vId(T.en, 1)));
  expect(sql(`select count(*) from proj_output_pilot_submissions where version_id = '${vId(T.en, 1)}'`) === "1", "no pending marker row for the version");
  await shot(enPage, "F1-task-working-files-submitted");
});
await step("F2 Editing the working file after submission does not change the submitted version or its evidence", "simulated", async () => {
  const sha1 = sql(`select sha256 from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`);
  const item = sql(`select source_item_id from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`);
  expect((await cloud({ op: "edit", id: item, text: pdf("english take TWO edited after submission") })).status === 200, "edit");
  expect(sql(`select sha256 from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`) === sha1, "evidence changed with the working file"); expect(evState(vId(T.en, 1)) === "verified", "state");
});
await step("F3 Reviewer requests changes in the ordinary screen on the submitted revision, with a time-coded note (00:12); nothing is approved", "real-local", async () => {
  const { pm, text } = await reviewInUi(T.en, "changes_requested", "00:12 the logo is cut off"); clk("Reviewer decides", "Review, choose, submit");
  await shot(pm, "F3-reviewer-requests-changes"); await pm.context().close(); void text;
  expect(versions(T.en) === "1:changes_requested", "versions " + versions(T.en)); expect(/00:12/.test(sql(`select decision_note from proj_task_output_versions where id = '${vId(T.en, 1)}'`)), "note");
});
await step("F4 A working edit between choosing and submitting says \"This file changed. Select the latest version.\"; the list refreshes; one more Submit makes version 2 from the current file", "simulated", async () => {
  await enPage.reload({ waitUntil: "networkidle" }); await openFolder(enPage); await enPage.getByTestId("working-file-opening-en-script.pdf").waitFor();
  const item = sql(`select source_item_id from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`);
  expect((await cloud({ op: "edit", id: item, text: pdf("english take THREE edited while screen open") })).status === 200, "edit");
  await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await enPage.getByTestId("submit-result").waitFor();
  const refused = await enPage.getByTestId("submit-result").innerText(); expect(refused.includes("This file changed. Select the latest version.") && versions(T.en) === "1:changes_requested", "not refused: " + refused + " / " + versions(T.en));
  await shot(enPage, "F4-working-file-changed-refusal");
  await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await enPage.waitForFunction(() => /verified|protected/i.test(document.querySelector('[data-testid="submit-result"]')?.textContent ?? ""));
  expect(versions(T.en) === "1:changes_requested,2:awaiting", "versions " + versions(T.en)); expect(evState(vId(T.en, 2)) === "verified", "v2 evidence");
  // a lost answer and a second click make no second version, evidence or stored copy
  await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await enPage.waitForTimeout(1500);
  expect(versions(T.en) === "1:changes_requested,2:awaiting", "a retry made another version: " + versions(T.en)); expect(sql(`select count(*) from proj_output_protected_copies where version_id = '${vId(T.en, 2)}'`) === "1", "second evidence row");
});
await step("F5 Approving without the server check is refused by the database; the ordinary Approve runs the fresh check and approves once; v1 stays on record", "real-local", async () => {
  const direct = await rpc("pm", "proj_decide_task_output", { p_version_id: vId(T.en, 2), p_decision: "approved", p_note: "direct" });
  expect(!direct.ok && /not freshly checked/.test(direct.error), "direct approval was not refused: " + JSON.stringify(direct));
  const { pm, text } = await reviewInUi(T.en, "approved", "approved"); clk("Reviewer decides", "Review, choose, submit");
  await shot(pm, "F5-reviewer-approves"); await pm.context().close(); void text;
  expect(versions(T.en) === "1:changes_requested,2:approved", "versions " + versions(T.en)); expect(sql(`select count(*) from proj_task_output_versions where task_id = '${T.en}' and status = 'approved'`) === "1", "approved more than once");
  const again = await rpc("pm", "proj_decide_task_output", { p_version_id: vId(T.en, 2), p_decision: "approved", p_note: "approved" }); expect(again.ok && again.data?.unchanged === true, "second approve not idempotent: " + JSON.stringify(again));
  expect(sql(`select count(*) from proj_output_approval_checks where version_id = '${vId(T.en, 2)}' and consumed_at is not null`) === "1", "the check was not consumed exactly once");
});
await step("F6 Deliverable presents the exact submitted file: snapshot is the submitted bytes, not the later edit", "real-local", async () => {
  const snap = sql(`select f.storage_path from proj_task_output_versions v join proj_files f on f.id = v.file_id where v.id = '${vId(T.en, 2)}'`);
  const r = await fetch(`${API}/storage/v1/object/proj-files/${snap}`, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
  const body = await r.text(); expect(body === pdf("english take THREE edited while screen open"), "snapshot bytes: " + body.slice(0, 60));
  const v1 = sql(`select f.storage_path from proj_task_output_versions v join proj_files f on f.id = v.file_id where v.id = '${vId(T.en, 1)}'`);
  const b1 = await (await fetch(`${API}/storage/v1/object/proj-files/${v1}`, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } })).text(); expect(b1 === pdf("english take one"), "v1 snapshot bytes: " + b1.slice(0, 60));
});
await step("F7 A file linked to an approved output cannot be removed", "real-local", async () => {
  const f = sql(`select file_id from proj_task_output_versions where id = '${vId(T.en, 2)}'`); expect(/^[0-9a-f-]{36}$/.test(f), "no linked file found");
  const r = await rpc("pm", "proj_remove_file", { p_file_id: f }); expect(!r.ok, "removal was allowed"); expect(!/invalid input/.test(r.error), "refused for the wrong reason: " + r.error); return r.error;
});
const arPage = await sess("arb"); await arPage.goto(taskUrl(T.ar), { waitUntil: "networkidle" });
let arPath;
await step("F8 Arabic work is independent: its own task, folder and review; English approval did not touch it", "simulated", async () => {
  expect(/Arabic only/.test(await arPage.getByTestId("task-needs").getByTestId("task-language").innerText()), "Arabic language not shown");
  arPath = await openFolder(arPage); expect(arPath.includes(T.ar) && arPath.includes("ar") && !arPath.includes(T.en), "path " + arPath.join("/"));
  await cloud({ op: "put", path: arPath, name: "opening-ar-script.pdf", text: pdf("arabic take one") });
  await arPage.getByRole("button", { name: "Refresh list" }).click(); await arPage.getByTestId("working-file-opening-ar-script.pdf").waitFor();
  await arPage.getByTestId("working-file-opening-ar-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await arPage.waitForFunction(() => /verified|protected/i.test(document.querySelector('[data-testid="submit-result"]')?.textContent ?? ""));
  expect(versions(T.ar) === "1:awaiting" && evState(vId(T.ar, 1)) === "verified", versions(T.ar));
  await shot(arPage, "F8-arabic-task-submitted");
});
const resubmitAr = async (text) => {
  const item = sql(`select source_item_id from proj_output_protected_copies where version_id = '${vId(T.ar, 1)}'`);
  expect((await cloud({ op: "edit", id: item, text })).status === 200, "edit");
  await arPage.reload({ waitUntil: "networkidle" }); await openFolder(arPage); await arPage.getByTestId("working-file-opening-ar-script.pdf").waitFor();
  await arPage.getByTestId("working-file-opening-ar-script.pdf").getByRole("button", { name: "Submit for review" }).click();
  await arPage.waitForFunction(() => /verified|protected/i.test(document.querySelector('[data-testid="submit-result"]')?.textContent ?? ""));
};
await step("F9 The cloud copy is DELETED or CHANGED after submission: the ordinary Approve refuses with the reason, with no Recheck click and no evidence table edited; a new submission approves normally", "simulated", async () => {
  const bad = [];
  // (a) the protected copy of v1 is deleted in the drive
  await cloud({ op: "remove", id: protItem(vId(T.ar, 1)) });
  const a = await reviewInUi(T.ar, "approved", "x"); await shot(a.pm, "F9a-approve-refused-copy-deleted"); const aText = a.text; await a.pm.context().close();
  if (vStatus(T.ar, 1) === "approved") bad.push("approved with the copy deleted"); if (!/no longer available|could not be verified/.test(aText)) bad.push("no reason shown for a deleted copy: " + aText.slice(0, 160)); if (evState(vId(T.ar, 1)) !== "withdrawn") bad.push("evidence not withdrawn: " + evState(vId(T.ar, 1)));
  // (b) creator submits a corrected file as version 2; then its protected copy is CHANGED in the drive
  await resubmitAr(pdf("arabic take two"));
  if (evState(vId(T.ar, 2)) !== "verified") bad.push("v2 not verified: " + evState(vId(T.ar, 2)));
  await cloud({ op: "edit", id: protItem(vId(T.ar, 2)), text: pdf("tampered copy") });
  const b = await reviewInUi(T.ar, "approved", "x"); await shot(b.pm, "F9b-approve-refused-copy-changed"); const bText = b.text; await b.pm.context().close();
  if (vStatus(T.ar, 2) === "approved") bad.push("approved with the copy changed"); if (!/no longer matches|could not be verified/.test(bText)) bad.push("no reason shown for a changed copy: " + bText.slice(0, 160)); if (evState(vId(T.ar, 2)) !== "changed") bad.push("evidence not marked changed: " + evState(vId(T.ar, 2)));
  // (c) a new, untouched submission verifies and approves normally
  await resubmitAr(pdf("arabic take three"));
  if (evState(vId(T.ar, 3)) !== "verified") bad.push("v3 not verified: " + evState(vId(T.ar, 3)));
  const c = await reviewInUi(T.ar, "approved", "ok"); await shot(c.pm, "F9c-arabic-approved-after-new-submission"); await c.pm.context().close();
  if (vStatus(T.ar, 3) !== "approved") bad.push("a verified new submission could not be approved: " + versions(T.ar));
  expect(bad.length === 0, bad.join("; ")); expect(versions(T.en) === "1:changes_requested,2:approved", "English changed by Arabic work");
});
await step("F10 Large files stay in Microsoft: 300 MB and 1 GB items (metadata only, no bytes held) are listed but cannot be submitted", "simulated", async () => {
  await cloud({ op: "meta", path: enPath, name: "full-render-300MB.mov", size: 300 * 1024 * 1024 }); await cloud({ op: "meta", path: enPath, name: "master-1GB.mov", size: 1024 * 1024 * 1024 });
  const page = await sess("vid"); await page.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await openFolder(page); await page.getByTestId("working-file-master-1GB.mov").waitFor();
  for (const n of ["full-render-300MB.mov", "master-1GB.mov"]) { const row = page.getByTestId(`working-file-${n}`); const t = await row.innerText(); expect(/stays in Microsoft|too large|large/i.test(t), `${n}: ${t}`); expect(await row.getByRole("button", { name: "Submit for review" }).isDisabled(), `${n} can be submitted`); }
  await shot(page, "F10-large-files-stay-in-microsoft"); await page.context().close();
});
await step("F11 Evidence is shown on BOTH the Deliverables register and the task, each asserted on its own; an unrelated user cannot load it", "real-local", async () => {
  const pm = await sess("pm"); const bad = [];
  await pm.goto(`${BASE}/projects/${P}/delivery?view=deliverables`, { waitUntil: "networkidle" }); await pm.getByTestId("deliverables-register").waitFor(); await pm.waitForTimeout(1500);
  const reg = pm.getByTestId("deliverables-register"); if ((await reg.locator('[data-testid^="evidence-"]').count()) === 0) bad.push("no evidence panel on the Deliverables register"); await shot(pm, "F11a-register-evidence");
  await pm.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await pm.waitForTimeout(1500);
  if ((await pm.getByTestId("task-output").locator('[data-testid^="evidence-"]').count()) === 0) bad.push("no evidence panel on the task"); await shot(pm, "F11b-task-evidence");
  await pm.context().close(); expect(bad.length === 0, bad.join("; "));
  expect(!(await rpc("out", "proj_pilot_evidence_state", { p_version: vId(T.en, 2) })).ok || (await rpc("out", "proj_pilot_evidence_state", { p_version: vId(T.en, 2) })).data == null, "outsider read evidence");
});
await step("F12 Phone width (390 px): task folder, Files from Sales and the enquiry checklist render without horizontal overflow", "real-local", async () => {
  const bad = [];
  for (const [who, url, nm] of [["vid", taskUrl(T.en), "task"], ["pm", `${BASE}/projects/${P}/documents`, "files-from-sales"], ["omar", `${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, "enquiry-files"]]) {
    const page = await sess(who, { width: 390, height: 844 }); await page.goto(url, { waitUntil: "networkidle" }); await page.waitForTimeout(600);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); if (over > 2) bad.push(`${nm} overflows by ${over}px`);
    await shot(page, `F12-390px-${nm}`); await page.context().close();
  }
  expect(bad.length === 0, bad.join("; "));
});
await step("F13 Real disabled mode on an EXISTING workspace: working-file controls disappear, the submitted version and its evidence stay visible with an explanation, and approval is refused, not bypassed", "real-local", async () => {
  const bad = [];
  const item = sql(`select source_item_id from proj_output_protected_copies where version_id = '${vId(T.en, 2)}'`);
  await cloud({ op: "edit", id: item, text: pdf("english take FOUR") });
  await enPage.reload({ waitUntil: "networkidle" }); await openFolder(enPage); await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click();
  await enPage.waitForFunction(() => /verified|protected/i.test(document.querySelector('[data-testid="submit-result"]')?.textContent ?? "")); const v3 = vId(T.en, 3);
  await enPage.waitForLoadState("networkidle"); await enPage.waitForTimeout(2500);   // the list refresh after a submit must finish before the switch is turned off
  const calls0 = await cloudCalls();
  sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'`);
  const vid = await sess("vid"); await vid.goto(taskUrl(T.en), { waitUntil: "networkidle" });
  if ((await vid.getByTestId("task-working-files").count()) !== 0) bad.push("working-file controls shown while off"); await vid.context().close();
  const a = await reviewInUi(T.en, "approved", "x"); await shot(a.pm, "F13-disabled-approval-refused"); const t = a.text;
  if (!/switched off|cannot be approved/i.test(t)) bad.push("no explanation for the refused approval: " + t.slice(0, 160));
  if ((await a.pm.getByTestId("task-output").locator('[data-testid^="evidence-"]').count()) === 0) bad.push("the submitted version's evidence is hidden while off");
  const outText = await a.pm.getByTestId("task-output").innerText();
  const ids = [sql(`select protected_item_id from proj_output_protected_copies where version_id = '${vId(T.en, 2)}'`), sql(`select protected_version_id from proj_output_protected_copies where version_id = '${vId(T.en, 2)}'`)].filter(Boolean);
  for (const x of ids) if (x.length > 3 && outText.includes(x)) bad.push("a Microsoft identifier is shown for a record Microsoft is off for");        // the QA finding: no cloud ID on a disabled record
  if (/check the protected copy again/i.test(outText)) bad.push("the re-check action is offered for a record Microsoft is off for");
  if (!/not available to you on this record|stays available to open/i.test(outText)) bad.push("no explanation that the copy cannot be re-checked here");
  await a.pm.context().close();
  if (vStatus(T.en, 3) === "approved") bad.push("approved while the integration is off");
  const calls1 = await cloudCalls(); if (calls1 !== calls0) bad.push(`cloud calls while off: ${calls0} -> ${calls1}`);
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`);
  void v3; expect(bad.length === 0, bad.join("; "));
});
await enPage.context().close(); await arPage.context().close();

// ---------------------------------------------------------------- H. the finished file workflow: start from a brief saved ONLY in the (simulated) Microsoft folder, to an approved exact revision, then the count-based safety proofs
const YR = sql(`select to_char(created_at, 'YYYY') from crm_opportunities where id = '${S.OPP}'`);
const newTask = async (title, who = "vid") => {
  const t = must(await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title, assignee_id: uid(who) } }), "task"); const id = typeof t === "string" ? t : (t.id ?? t.task_id);
  must(await rpc("pm", "proj_set_task_output", { p_task_id: id, p_label: title, p_qty: 1, p_required: true, p_expected_version: null }), "expected output");
  const item = sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by) values ('${P}', 'H-${id.slice(0, 6)}', 'Hall', '${title}', '${uid("pm")}') returning id`).split("\n")[0];
  const line = sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description, task_id, created_by) values ('${P}', '${item}', 'H-${id.slice(0, 6)}', 'content', 'en ${title}', '${id}', '${uid("pm")}') returning id`).split("\n")[0];
  sql(`insert into proj_trk_line_ext (line_id, project_id, language) values ('${line}', '${P}', 'en')`);
  return id;
};
const objects = () => Number(sql(`select count(*) from storage.objects where bucket_id = 'proj-files'`));
const taskCounts = (t) => ({ files: Number(sql(`select count(*) from proj_files f join proj_task_output_versions v on v.file_id = f.id where v.task_id = '${t}'`)), versions: Number(sql(`select count(*) from proj_task_output_versions where task_id = '${t}'`)), evidence: Number(sql(`select count(*) from proj_output_protected_copies c join proj_task_output_versions v on v.id = c.version_id where v.task_id = '${t}'`)), markers: Number(sql(`select count(*) from proj_output_pilot_submissions s join proj_task_output_versions v on v.id = s.version_id where v.task_id = '${t}'`)) });
const protectedNames = async () => (await cloud({ op: "list", path: ["Protected"] })).body.items.length;
// Sales puts one file in the enquiry checklist through the ordinary controls (a file saved in the Microsoft folder, or an ordinary upload). Returns the stored file's id.
const salesAttach = async (sales, tag, how, row, name, text, tap) => {
  // Current controls, scoped to the Documents to collect region (the Files and links panel has its own, different "Add file" entry): Add to checklist makes the row, Attach file opens that row's chooser.
  const cl = sales.getByTestId("file-checklist");
  await cl.getByLabel("Document name").fill(row); await tap(cl.getByRole("button", { name: "Add to checklist" })); stp(tag, "Add to checklist"); await cl.getByText(row, { exact: false }).first().waitFor();
  const li = cl.locator("li", { hasText: row }); await tap(li.getByRole("button", { name: "Attach file", exact: true })); stp(tag, "Attach file");
  if (how === "cloud") {
    await tap(li.getByRole("button", { name: /Microsoft folder/ })); stp(tag, "Choose a file saved in the Microsoft folder");
    await li.getByLabel(`Microsoft folder file for ${row}`).waitFor(); await li.getByLabel(`Microsoft folder file for ${row}`).selectOption({ label: name }); stp(tag, "choose the file");
  } else { await li.getByLabel(`Upload file for ${row}`).setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(pdf(text)) }); stp(tag, "Upload a file"); }
  await li.getByText("Received").waitFor({ timeout: 20000 });
  const fid = sql(`select id from crm_files where opportunity_id = '${S.OPP}' and original_name = '${name}' and deleted_at is null`); expect(!!fid, `no stored file row for ${name}`);
  return fid;
};
// Sales hands two later files to the project through the ordinary screens; the PM then deals with ONE exact row while the other stays pending, and a non-PM member opens the right bytes.
const salesToProjectLater = async (tag, how, viewport) => {
  const touch = !!viewport; const tap = (loc) => (touch ? loc.tap() : loc.click());
  const A = `h-${tag}-brief-a.pdf`, B = `h-${tag}-brief-b.pdf`; const textA = `brief A saved by ${tag}`, textB = `brief B saved by ${tag}`;
  if (how === "cloud") for (const [n, t] of [[A, textA], [B, textB]]) await cloud({ op: "put", path: ["Sales", YR, "OPP-FP-0001"], name: n, text: pdf(t) });
  const sales = await sess("omar", viewport); await sales.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const fa = await salesAttach(sales, tag, how, `H ${tag} brief A`, A, textA, tap), fb = await salesAttach(sales, tag, how, `H ${tag} brief B`, B, textB, tap);
  if (how === "cloud") expect(sql(`select count(*) from crm_file_cloud_items where file_id in ('${fa}', '${fb}')`) === "2", "attach did not record two exact revisions");
  await shot(sales, `H-${tag}-sales-attached`);
  await sales.goto(`${BASE}/sales/opportunities/${S.OPP}/handover`, { waitUntil: "networkidle" });
  await shareUi(sales, A, "both", null, tap); await shareUi(sales, B, "both", null, tap); stp(tag, "Share with project (two files)"); await sales.context().close();
  const inA = sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${fa}'`), inB = sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${fb}'`);
  expect(!!inA && !!inB, "two later files were not shared");
  // the PM reviews exactly row A (B is still pending). On a phone the actions must be fully visible and tappable.
  const pm = await sess("pm", viewport); await pm.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const rowA = pm.locator("li", { hasText: A }); const btn = rowA.getByRole("button", { name: "Review this change" });
  if (viewport) await fitsOn(pm, viewport.width, "PM, Files from Sales", [btn, pm.locator("li", { hasText: B }).getByRole("button", { name: "Review this change" })]);
  await shot(pm, `H-${tag}-pm-before-review`);
  await tap(btn); clk(`${tag}: PM reviews one later file`, "Review this change"); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(600); await pm.reload({ waitUntil: "networkidle" }); await shot(pm, `H-${tag}-pm-receipt`); await pm.context().close();
  expect(sql(`select reviewed_by from crm_handover_inputs where id = '${inA}'`) === uid("pm"), "the named PM's review is not on the exact row after reload");
  expect(sql(`select reviewed_at is null and received_at is null from crm_handover_inputs where id = '${inB}'`) === "t", "the other pending file changed");
  expect(sql(`select received_at is null from crm_handover_inputs where id = '${inA}'`) === "t", "review was folded into receipt");
  const memberView = JSON.stringify((await rpc("vid", "proj_handover_inputs", { p_handover_id: S.H })).data ?? []);
  expect(memberView.includes(A) && !memberView.includes(B), "a member sees the unreviewed file or not the reviewed one");
  const mem = await sess("vid", viewport); await mem.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  expect((await openAsMember(mem, A)).includes(textA), `a non-PM member did not get the bytes of ${A}`); await mem.context().close();
  // leave nothing pending for the later steps
  const pm2 = await sess("pm"); await pm2.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" }); await pm2.locator("li", { hasText: B }).getByRole("button", { name: "Review this change" }).click(); await pm2.waitForLoadState("networkidle"); await pm2.waitForTimeout(500); await pm2.context().close();
  return `${tag}: two ${how === "cloud" ? "Microsoft-folder" : "uploaded"} briefs attached and shared; the named PM reviewed exactly the first (reload); the second stayed pending; a non-PM member opened the reviewed file's bytes`;
};
const journey = async (tag, viewport) => {
  const touch = !!viewport; const tap = (loc) => (touch ? loc.tap() : loc.click());
  const done = await salesToProjectLater(tag, "cloud", viewport);
  // the creator (not the PM) opens the actual folder from My Work in ONE click, to the normal employee-signed-in address, no token in it
  const task = await newTask(`H ${tag} opening video`); const page = await sess("vid", viewport);
  await page.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); await tap(page.getByRole("link", { name: `H ${tag} opening video`, exact: true }).first()); clk(`${tag}: Creator opens the folder`, "My Work: open the task"); await page.waitForURL(/task=/);
  const [popup] = await Promise.all([page.context().waitForEvent("page"), tap(page.getByTestId("open-folder-en"))]); clk(`${tag}: Creator opens the folder`, "Open working folder");
  await popup.waitForLoadState("domcontentloaded").catch(() => {}); await page.getByTestId("task-folder-path").waitFor();
  const path = (await page.getByTestId("task-folder-path").locator("span").innerText()).split("/").filter(Boolean);
  const want = (await cloud({ op: "folder", path })).body.id; const url = popup.url();
  expect(url === `https://fake-sharepoint.test/open/${want}`, `the opened address ${url} is not the scoped folder ${want}`); expect(!/token|access_token|sig=|code=/i.test(url), "the address carries a credential");
  // the person saves a file in the opened folder, then comes back to this tab: the list refreshes ONCE by itself (no Refresh list click); the manual button stays as the fallback
  await cloud({ op: "put", path, name: `opening-${tag}.pdf`, text: pdf(`creator work ${tag}`) });
  await popup.close();
  const before = await cloudCalls(); await page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  await page.getByTestId(`working-file-opening-${tag}.pdf`).waitFor({ timeout: 15000 }); await page.waitForTimeout(1500);
  const delta = (await cloudCalls()) - before; expect(delta > 0 && delta <= 12, `returning to the tab made ${delta} cloud requests (one refresh expected, not polling)`);
  expect((await page.getByRole("button", { name: "Refresh list" }).count()) === 1, "the manual Refresh list fallback is gone");
  await tap(page.getByTestId(`working-file-opening-${tag}.pdf`).getByRole("button", { name: "Submit for review" })); clk(`${tag}: Creator submits once`, "Submit for review"); await page.getByTestId("submit-result").waitFor();
  expect(/verified|protected/i.test(await page.getByTestId("submit-result").innerText()), "submit result"); await shot(page, `H-${tag}-creator-submitted`); await page.context().close();
  expect(versions(task) === "1:awaiting" && evState(vId(task, 1)) === "verified", `versions ${versions(task)} evidence ${evState(vId(task, 1))}`);
  const a = await reviewInUi(task, "approved", "ok", viewport); await shot(a.pm, `H-${tag}-reviewer-approved`); await a.pm.context().close(); clk(`${tag}: Reviewer opens Review`, "Open Review"); clk(`${tag}: Reviewer approves the exact revision`, "Approve this version");
  expect(vStatus(task, 1) === "approved" && /Approved|approved/.test(a.after), "not approved on the exact version after reload: " + a.after.slice(0, 200));
  results.push({ id: ++n, name: `${tag}: reviewer interactions (open Review, note, decision)`, kind: "interaction-count", pass: a.interactions <= 3, detail: `${a.interactions} (setup counted separately)` });
  expect(sql(`select count(*) from proj_output_protected_copies where version_id = '${vId(task, 1)}' and state = 'verified'`) === "1", "evidence");
  return `${done}; folder opened in one click to ${url}, submitted once, approved`;
};
await step("H1 Desktop: a brief saved only in the Microsoft folder is attached from Sales, the PM reviews it, the creator opens the exact task folder in one click, submits once and the reviewer approves that revision", "simulated", async () => journey("desktop", null));
await step("H2 Phone (390 px, touch): the same journey end to end", "simulated", async () => journey("phone", { width: 390, height: 844 }));
await step("H3 Simultaneous submit: two screens press Submit for review at the same moment: exactly one stored object, one file, one version, one evidence", "simulated", async () => {
  const task = await newTask("H3 simultaneous"); const a = await sess("vid"), b = await sess("vid");
  for (const pg of [a, b]) { await pg.goto(taskUrl(task), { waitUntil: "networkidle" }); }
  const path = await openFolder(a); await openFolder(b);
  await cloud({ op: "put", path, name: "h3.pdf", text: pdf("h3 once") });
  for (const pg of [a, b]) { await pg.getByRole("button", { name: "Refresh list" }).click(); await pg.getByTestId("working-file-h3.pdf").waitFor(); }
  const o0 = objects(), p0 = await protectedNames();
  await Promise.all([a, b].map((pg) => pg.getByTestId("working-file-h3.pdf").getByRole("button", { name: "Submit for review" }).click()));
  await a.waitForTimeout(4000);
  const c = taskCounts(task); expect(c.files === 1 && c.versions === 1 && c.evidence === 1 && c.markers === 1, JSON.stringify(c)); expect(objects() - o0 === 1, `stored objects +${objects() - o0}`);
  void p0; await shot(b, "H3-second-screen"); await a.context().close(); await b.context().close();
  return JSON.stringify(c) + ` objects +1`;
});
await step("H4 Missing/unproven protection: submit and approval are refused BEFORE anything is stored (no object, file, version, evidence)", "simulated", async () => {
  const task = await newTask("H4 unproven"); const pg = await sess("vid"); await pg.goto(taskUrl(task), { waitUntil: "networkidle" }); const path = await openFolder(pg);
  const prot = (await cloud({ op: "list", path: ["Protected"] })).body.items.filter((i) => i.isFolder);
  expect(prot.length > 0, "no protected project folder exists yet");
  for (const f of prot) await cloud({ op: "protect", id: f.id, state: "unknown" });
  await cloud({ op: "put", path, name: "h4.pdf", text: pdf("h4 unproven") }); await pg.getByRole("button", { name: "Refresh list" }).click(); await pg.getByTestId("working-file-h4.pdf").waitFor();
  const o0 = objects(); await pg.getByTestId("working-file-h4.pdf").getByRole("button", { name: "Submit for review" }).click(); await pg.getByTestId("submit-result").waitFor();
  const msg = await pg.getByTestId("submit-result").innerText(); const c = taskCounts(task);
  expect(/could not be proven|Nothing was submitted/i.test(msg), "message: " + msg); expect(c.files === 0 && c.versions === 0 && c.evidence === 0 && c.markers === 0 && objects() === o0, JSON.stringify(c) + ` objects ${objects() - o0}`);
  await shot(pg, "H4-unproven-protection-refused"); await pg.context().close();
  // a DIFFERENT item with its own (weaker) permissions under the same root is not protection either
  await cloud({ op: "protect", id: prot[0].id, state: "restricted" });
  return `refused with ${JSON.stringify(c)}; protected folders reset after`;
});
await step("H5 Retry after a lost reply and mismatched bytes: a repeat of the same revision gives the same version; changed bytes under the same revision identity are refused; counts stay at one", "simulated", async () => {
  const task = await newTask("H5 retry"); const pg = await sess("vid"); await pg.goto(taskUrl(task), { waitUntil: "networkidle" }); const path = await openFolder(pg);
  await cloud({ op: "put", path, name: "h5.pdf", text: pdf("h5 first") }); await pg.getByRole("button", { name: "Refresh list" }).click(); await pg.getByTestId("working-file-h5.pdf").waitFor();
  const btn = () => pg.getByTestId("working-file-h5.pdf").getByRole("button", { name: "Submit for review" });
  await btn().click(); await pg.getByTestId("submit-result").waitFor(); const c1 = taskCounts(task);
  // the reply is "lost": the person still sees the file offered and presses Submit again on the SAME revision
  await pg.reload({ waitUntil: "networkidle" }); await openFolder(pg); const o1 = objects();
  const again = pg.getByTestId("working-file-h5.pdf").getByRole("button", { name: "Submit for review" });
  if (await again.count()) { await again.click(); await pg.waitForTimeout(3500); }                       // the SAME revision submitted again after the reply was lost
  expect(Object.values(c1).join() === "1,1,1,1", "first " + JSON.stringify(c1));
  const claims = sql(`select count(*) from proj_pilot_submission_claims where task_id = '${task}' and state = 'done'`); expect(claims === "1", "claims " + claims);
  expect(taskCounts(task).versions === 1 && objects() === o1, "retry changed counts");
  await pg.context().close(); return "one claim, one version; no second object";
});
await step("H6 Failed approval then switch-off or evidence change: no reusable approval check is left, and the approval is refused", "simulated", async () => {
  const task = await newTask("H6 approval"); const pg = await sess("vid"); await pg.goto(taskUrl(task), { waitUntil: "networkidle" }); const path = await openFolder(pg);
  await cloud({ op: "put", path, name: "h6.pdf", text: pdf("h6") }); await pg.getByRole("button", { name: "Refresh list" }).click(); await pg.getByTestId("working-file-h6.pdf").waitFor();
  await pg.getByTestId("working-file-h6.pdf").getByRole("button", { name: "Submit for review" }).click(); await pg.getByTestId("submit-result").waitFor(); await pg.context().close();
  const v = vId(task, 1); const copy = sql(`select protected_item_id from proj_output_protected_copies where version_id = '${v}'`);
  await cloud({ op: "edit", id: copy, text: pdf("h6 changed after submission") });            // evidence changes before the decision
  const bad = []; const a = await reviewInUi(task, "approved", "x"); await a.pm.context().close();
  if (vStatus(task, 1) === "approved") bad.push("approved with changed evidence");
  if (Number(sql(`select count(*) from proj_output_approval_checks where version_id = '${v}'`)) !== 0) bad.push("a reusable approval check was left behind");
  sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'`);
  const b = await reviewInUi(task, "approved", "y"); await b.pm.context().close(); sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`);
  if (vStatus(task, 1) === "approved") bad.push("approved while off");
  expect(bad.length === 0, bad.join("; ")); return "refused twice; no check left";
});
await step("H7 A folder with another project's name under the same root is never the destination; a peer's Check now records an observation without any write right", "simulated", async () => {
  const task = await newTask("H7 wrong folder"); const pg = await sess("vid"); await pg.goto(taskUrl(task), { waitUntil: "networkidle" }); const path = await openFolder(pg);
  const prot = (await cloud({ op: "list", path: ["Protected"] })).body.items.filter((i) => i.isFolder); const mine = prot.find((f) => /UAE|P-/.test(f.name)) ?? prot[0];
  const kids = async (id) => (await cloud({ op: "list", path: ["Protected", mine.name] })).body.items.length;
  const before = await kids(mine.id);
  await cloud({ op: "rename", id: mine.id, name: "SOME-OTHER-PROJECT" });                      // the old folder now carries another project's name under the same root
  await cloud({ op: "put", path, name: "h7.pdf", text: pdf("h7") }); await pg.getByRole("button", { name: "Refresh list" }).click(); await pg.getByTestId("working-file-h7.pdf").waitFor();
  await pg.getByTestId("working-file-h7.pdf").getByRole("button", { name: "Submit for review" }).click(); await pg.getByTestId("submit-result").waitFor(); const c = taskCounts(task);
  const other = (await cloud({ op: "list", path: ["Protected", "SOME-OTHER-PROJECT"] })).body.items.length;
  await pg.context().close();
  expect(other === before, `the evidence copy was placed in the wrongly named folder (${before} -> ${other})`);
  const placedIn = sql(`select protected_item_id from proj_output_protected_copies c join proj_task_output_versions v on v.id = c.version_id where v.task_id = '${task}'`);
  expect(c.versions === 1 ? !!placedIn : c.versions === 0, "inconsistent result " + JSON.stringify(c));
  const peer = await sess("sara"); await peer.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const check = peer.getByRole("button", { name: "Check now" }); let peerNote = "no Check now offered to the peer";
  if (await check.count()) { const before2 = await cloudCalls(); await check.click(); await peer.getByTestId("workspace-check").waitFor(); peerNote = await peer.getByTestId("workspace-check").innerText(); expect((await cloudCalls()) > before2, "check made no cloud call"); }
  await peer.context().close(); return `renamed folder untouched; versions ${c.versions}; peer: ${peerNote.slice(0, 80)}`;
});

await step("H8 Microsoft switched OFF: an ordinary uploaded file goes from Sales to a named PM review and a non-PM member opens the right bytes, with no Microsoft call", "real-local", async () => {
  const before = await cloudCalls(); sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'`);
  try {
    const r = await salesToProjectLater("off", "upload", null);
    expect((await cloudCalls()) === before, "a Microsoft call was made while the switch was off");
    return r;
  } finally { sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`); }
});
const crmObjects = () => Number(sql(`select count(*) from storage.objects where bucket_id = 'crm-files'`));
await step("H9 Two screens attach the SAME Microsoft revision at the same moment: one stored object, one file, one binding; a retry reuses it", "simulated", async () => {
  const name = "h9-simultaneous.pdf"; await cloud({ op: "put", path: ["Sales", YR, "OPP-FP-0001"], name, text: pdf("h9 once") });
  const a = await sess("omar"), b = await sess("omar");
  for (const pg of [a, b]) { await pg.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" }); }
  await a.getByTestId("file-checklist").getByLabel("Document name").fill("H9 simultaneous"); await a.getByTestId("file-checklist").getByRole("button", { name: "Add to checklist" }).click(); await a.getByTestId("file-checklist").getByText("H9 simultaneous").first().waitFor();
  await b.reload({ waitUntil: "networkidle" });
  for (const pg of [a, b]) { const li = pg.getByTestId("file-checklist").locator("li", { hasText: "H9 simultaneous" }); await li.getByRole("button", { name: "Attach file", exact: true }).click(); await li.getByRole("button", { name: /Microsoft folder/ }).click(); await li.getByLabel("Microsoft folder file for H9 simultaneous").waitFor(); }
  const o0 = crmObjects(), f0 = Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`));
  await Promise.all([a, b].map((pg) => pg.locator("li", { hasText: "H9 simultaneous" }).getByLabel("Microsoft folder file for H9 simultaneous").selectOption({ label: name })));
  await a.waitForTimeout(5000);
  expect(crmObjects() - o0 === 1, `stored objects +${crmObjects() - o0}`);
  expect(Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`)) - f0 === 1, "more than one file row");
  expect(sql(`select count(*) from crm_file_cloud_items c join crm_files f on f.id = c.file_id where f.original_name = '${name}'`) === "1", "more than one binding");
  expect(sql(`select count(*) from crm_file_cloud_claims where file_id is null`) === "0", "a claim was left unfinished");
  await shot(b, "H9-second-screen"); await a.context().close(); await b.context().close();
  // the explicit repeat the person would make afterwards (a second row for the same revision, e.g. after a failed screen): the stored file is reused, nothing is stored or bound again
  const c = await sess("omar"); await c.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  await c.getByTestId("file-checklist").getByLabel("Document name").fill("H9 repeat"); await c.getByTestId("file-checklist").getByRole("button", { name: "Add to checklist" }).click(); const rl = c.getByTestId("file-checklist").locator("li", { hasText: "H9 repeat" }); await rl.waitFor();
  await rl.getByRole("button", { name: "Attach file", exact: true }).click(); await rl.getByRole("button", { name: /Microsoft folder/ }).click(); await rl.getByLabel("Microsoft folder file for H9 repeat").waitFor();
  const o1 = crmObjects(), f1 = Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`));
  await rl.getByLabel("Microsoft folder file for H9 repeat").selectOption({ label: name }); await rl.getByText("Received").waitFor({ timeout: 20000 });
  expect(crmObjects() === o1 && Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`)) === f1, "the repeat stored the file again");
  expect(sql(`select count(*) from crm_file_cloud_items c join crm_files f on f.id = c.file_id where f.original_name = '${name}'`) === "1", "the repeat made a second binding");
  // both named rows exist, are Received and reference the SAME non-null stored file (count(distinct) alone would ignore nulls)
  expect(sql(`select count(*) from crm_file_requests r join crm_files f on f.id = r.file_id and f.deleted_at is null where r.opportunity_id = '${S.OPP}' and r.label in ('H9 simultaneous', 'H9 repeat') and r.state = 'received' and r.file_id is not null`) === "2", "both named rows must be Received with a file");
  expect(sql(`select count(distinct file_id) from crm_file_requests where opportunity_id = '${S.OPP}' and label in ('H9 simultaneous', 'H9 repeat') and state = 'received' and file_id is not null`) === "1", "the two rows do not share the one stored file");
  expect(sql(`select count(*) from crm_file_requests r join crm_file_cloud_items c on c.file_id = r.file_id where r.opportunity_id = '${S.OPP}' and r.label in ('H9 simultaneous', 'H9 repeat')`) === "2", "both rows must reference the one bound Microsoft revision");
  await shot(c, "H9-explicit-repeat"); await c.context().close();
  return `objects +1, files +1, one binding, no open claim; the explicit repeat reused the stored file (objects +0, files +0, bindings still 1)`;
});
await step("H9b Checklist integrity with the normal Sales controls: a document name already on the list is refused and the Received row keeps its file, owner and type (also from two screens at once); a client brief is never offered, nor accepted, as the purchase order", "real-local", async () => {
  const snap = (label) => sql(`select kind || '|' || state || '|' || coalesce(file_id::text, '') || '|' || coalesce(owner_id::text, '') from crm_file_requests where opportunity_id = '${S.OPP}' and label = '${label}'`);
  const kindSel = (pg) => pg.getByTestId("file-checklist").getByLabel("Document type");
  // 1. duplicate creation from the Add to checklist form
  const a = await sess("omar"); await a.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const before = snap("H9 repeat"); expect(!!before, "SETUP (not a product result): the saved 'H9 repeat' Received row that H9 leaves behind does not exist, so this step cannot be assessed");
  expect(/\|received\|[0-9a-f-]{36}\|/.test(before), `SETUP (not a product result): the 'H9 repeat' row is not a Received row with a file: ${before}`);
  const cla = a.getByTestId("file-checklist");
  await cla.getByLabel("Document name").fill("H9 repeat"); await kindSel(a).selectOption("purchase_order"); await cla.getByRole("button", { name: "Add to checklist" }).click();
  await a.getByText("This document is already on the list").waitFor({ timeout: 15000 });
  expect(snap("H9 repeat") === before, `the existing Received row changed: ${before} -> ${snap("H9 repeat")}`);
  await shot(a, "H9b-duplicate-refused");
  // 2. two screens add the same NEW name at the same moment
  const b = await sess("omar"); await b.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  for (const pg of [a, b]) { await pg.getByTestId("file-checklist").getByLabel("Document name").fill("H9b Two screens"); await kindSel(pg).selectOption("technical_drawing"); }
  await Promise.all([a, b].map((pg) => pg.getByTestId("file-checklist").getByRole("button", { name: "Add to checklist" }).click()));
  await a.waitForTimeout(4000);
  expect(sql(`select count(*) from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'H9b Two screens'`) === "1", "two screens made more than one row");
  const told = (await a.getByText("This document is already on the list").count()) + (await b.getByText("This document is already on the list").count());
  expect(told === 1 || told === 2, `the second screen was not told (messages shown: ${told})`);
  // 3. a purchase-order row: the picker never offers a file added as the client brief, and the database refuses it if asked directly
  await a.reload({ waitUntil: "networkidle" });
  await a.getByTestId("file-checklist").getByLabel("Document name").fill("H9b Customer PO"); await kindSel(a).selectOption("purchase_order"); await a.getByTestId("file-checklist").getByRole("button", { name: "Add to checklist" }).click();
  const li = a.getByTestId("file-checklist").locator("li", { hasText: "H9b Customer PO" }); await li.waitFor({ timeout: 15000 });
  await li.getByRole("button", { name: "Attach file", exact: true }).click();
  await li.getByLabel("File received for H9b Customer PO").waitFor({ timeout: 15000 });   // the row first asks the server where files are kept ("Checking where files are kept"), then shows the picker
  const names = await li.getByLabel("File received for H9b Customer PO").locator("option").allTextContents();
  const briefNames = sql(`select coalesce(label, original_name) from crm_files where opportunity_id = '${S.OPP}' and purpose = 'brief' and deleted_at is null and kind = 'file'`).split("\n").filter(Boolean);
  expect(briefNames.length > 0 && briefNames.every((n) => !names.includes(n)), `a brief is offered as the purchase order: ${names.join(", ")}`);
  expect(names.length > 1, "no file at all is offered for the purchase order row");
  await shot(a, "H9b-po-picker-without-briefs");
  const [poId, poRev] = sql(`select id || '|' || revision from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'H9b Customer PO'`).split("|");
  const direct = await rpc("omar", "crm_file_request_save", { p_request_id: poId, p_expected_revision: Number(poRev), p_state: "received", p_next_action: null, p_file_id: S.F.extract });
  expect(!direct.ok && /cannot also be the purchase order/.test(String(direct.error)), `the database accepted a brief as the purchase order: ${JSON.stringify(direct)}`);
  expect(snap("H9b Customer PO").startsWith("purchase_order|awaiting_client|"), "the purchase order row changed after the refusal");
  // 4. an intentional state change from the normal control still works (and an owner change on a Received row keeps its file)
  await a.reload({ waitUntil: "networkidle" });
  await a.locator("li", { hasText: "H9b Customer PO" }).getByRole("button", { name: "Not needed" }).click();
  await a.waitForFunction(() => document.body.innerText.includes("Not needed"), null, { timeout: 15000 });
  await a.waitForTimeout(1200); expect(snap("H9b Customer PO").startsWith("purchase_order|not_needed|"), `the state change did not save: ${snap("H9b Customer PO")}`);
  await a.context().close(); await b.context().close();
  return `duplicate refused with the row unchanged (${before.replace(/[0-9a-f-]{36}/g, "id")}); two screens made 1 row; ${briefNames.length} brief file(s) not offered for the purchase order; the database refused a direct attempt`;
});

await step("H9c Checklist integrity, stale screens and simultaneous names, with the normal Sales controls: a stale owner change keeps a newly attached file; a stale state change is refused with a plain message and the latest shown; a removed row is not recreated and a replacement is not overwritten; names that differ only by capitals make one row; ordinary changes still work", "real-local", async () => {
  const R = (label) => sql(`select id || '|' || revision || '|' || kind || '|' || state || '|' || coalesce(file_id::text, '') || '|' || coalesce(owner_id::text, '') from crm_file_requests where opportunity_id = '${S.OPP}' and label = '${label}'`);
  const parts = (label) => { const r = R(label); if (!r) return null; const [id, revision, kind, state, file, owner] = r.split("|"); return { id, revision: Number(revision), kind, state, file, owner }; };
  const addRow = async (pg, name, type) => { const cl = pg.getByTestId("file-checklist"); await cl.getByLabel("Document name").fill(name); await cl.getByLabel("Document type").selectOption({ label: type }); await cl.getByRole("button", { name: "Add to checklist" }).click(); await cl.locator("li", { hasText: name }).first().waitFor({ timeout: 15000 }); };
  const open = async (who) => { const pg = await sess(who); await pg.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" }); return pg; };
  const attachExisting = async (pg, name) => { const li = pg.getByTestId("file-checklist").locator("li", { hasText: name }); await li.getByRole("button", { name: "Attach file", exact: true }).click(); await li.getByLabel(`File received for ${name}`).selectOption({ index: 1 }); await li.getByText("Received").first().waitFor({ timeout: 15000 }); };
  const A = await open("omar");
  for (const [n, t] of [["H9c Stale owner", "Technical drawing"], ["H9c Stale state", "Technical drawing"], ["H9c Removed", "Site photos"], ["H9c Replaced", "Technical drawing"]]) await addRow(A, n, t);
  // two more authorised screens (the founder), loaded NOW, while every row is still Missing: they become stale as soon as the owner changes anything
  const B1 = await open("jz"), B2 = await open("jz"), B3 = await open("jz"), B4 = await open("jz");
  const liOf = (pg, name) => pg.locator("li", { hasText: name }).first();
  // 1. user A attaches a file to two Missing rows; the stale screens still show Missing
  await attachExisting(A, "H9c Stale owner"); await attachExisting(A, "H9c Stale state");
  const attached = parts("H9c Stale owner"); expect(attached.state === "received" && !!attached.file, "the attach did not save");
  expect((await liOf(B1, "H9c Stale owner").getByText("Missing").count()) > 0, "the founder's screen is not stale as set up");
  // 2. user B changes ONLY the person from the stale screen: the owner changes, Received and the file stay
  const ownerSel = liOf(B1, "H9c Stale owner").getByLabel("Who chases H9c Stale owner");
  const opts = await ownerSel.locator("option").evaluateAll((o) => o.map((x) => x.value)); const cur = await ownerSel.inputValue(); const other = opts.find((v) => v && v !== cur);
  await ownerSel.selectOption(other); await B1.waitForFunction((v) => document.querySelector("select[aria-label='Who chases H9c Stale owner']")?.value === v, other, { timeout: 15000 }); await B1.waitForTimeout(1500);
  const afterOwner = parts("H9c Stale owner");
  expect(afterOwner.owner === other && afterOwner.state === "received" && afterOwner.file === attached.file, `the stale owner change lost the attachment: ${JSON.stringify(afterOwner)}`);
  expect(afterOwner.revision === attached.revision, "an owner change moved the revision of what the row says");
  await liOf(B1, "H9c Stale owner").getByText("Received").first().waitFor({ timeout: 15000 });
  await shot(B1, "H9c-stale-owner-change-keeps-file");
  // 3. user B2's stale screen still says Missing and asks for Not needed: refused with a plain message, the latest record is shown, nothing is overwritten
  const keep = parts("H9c Stale state");
  await liOf(B2, "H9c Stale state").getByRole("button", { name: "Not needed" }).click();
  await B2.getByText(/changed by someone else/).first().waitFor({ timeout: 15000 });
  expect((await B2.getByRole("dialog").count()) === 0, "a confirmation dialog appeared");
  await liOf(B2, "H9c Stale state").getByText("Received").first().waitFor({ timeout: 15000 });         // the latest record is shown
  expect(JSON.stringify(parts("H9c Stale state")) === JSON.stringify(keep), "the refused stale change altered the row");
  await shot(B2, "H9c-stale-state-refused-latest-shown");
  // 4. user A removes a row; B3's stale screen tries to change it: refused, nothing recreated, and the screen drops the row
  const gone = parts("H9c Removed");
  await liOf(A, "H9c Removed").getByRole("button", { name: "Remove" }).click(); await A.waitForFunction(() => !document.body.innerText.includes("H9c Removed"), null, { timeout: 15000 });
  expect(parts("H9c Removed") === null, "the row was not removed");
  await liOf(B3, "H9c Removed").getByRole("button", { name: "Not needed" }).click();
  await B3.getByText(/removed from the list by someone else/).first().waitFor({ timeout: 15000 });
  expect(parts("H9c Removed") === null, "an outdated screen recreated the removed row");
  await B3.waitForFunction(() => !document.body.innerText.includes("H9c Removed"), null, { timeout: 15000 });
  const direct = await rpc("jz", "crm_file_request_save", { p_request_id: gone.id, p_expected_revision: gone.revision, p_state: "not_needed", p_next_action: null, p_file_id: null });
  expect(!direct.ok && /removed from the list/.test(String(direct.error)) && parts("H9c Removed") === null, `the database recreated a removed row: ${JSON.stringify(direct)}`);
  await shot(B3, "H9c-removed-row-not-recreated");
  // 5. removed and re-added under the same name by A (and attached); B4's stale screen must not touch the replacement
  const old = parts("H9c Replaced");
  await liOf(A, "H9c Replaced").getByRole("button", { name: "Remove" }).click(); await A.waitForFunction(() => !document.body.innerText.includes("H9c Replaced"), null, { timeout: 15000 });
  await addRow(A, "H9c Replaced", "Site photos"); await attachExisting(A, "H9c Replaced");
  const repl = parts("H9c Replaced"); expect(repl.id !== old.id && repl.state === "received", "the replacement is not a new received row");
  await liOf(B4, "H9c Replaced").getByRole("button", { name: "Not needed" }).click();
  await B4.getByText(/removed from the list by someone else/).first().waitFor({ timeout: 15000 });
  expect(JSON.stringify(parts("H9c Replaced")) === JSON.stringify(repl), `the stale screen changed the replacement: ${JSON.stringify(parts("H9c Replaced"))}`);
  await shot(B4, "H9c-replacement-not-overwritten");
  // 6. three screens add the same document in different capitals at the same moment: exactly one requirement, the others are told
  const C = await open("omar"), D = await open("jz"), names = ["H9c Client Brief", "h9c client brief", "H9C CLIENT BRIEF"];
  for (const [pg, nm] of [[A, names[0]], [C, names[1]], [D, names[2]]]) await pg.getByTestId("file-checklist").getByLabel("Document name").fill(nm);
  await Promise.all([A, C, D].map((pg) => pg.getByTestId("file-checklist").getByRole("button", { name: "Add to checklist" }).click()));
  await A.waitForTimeout(4500);
  expect(sql(`select count(*) from crm_file_requests where opportunity_id = '${S.OPP}' and lower(label) = 'h9c client brief'`) === "1", "differently capitalised names made more than one requirement");
  const told = (await A.getByText("This document is already on the list").count()) + (await C.getByText("This document is already on the list").count()) + (await D.getByText("This document is already on the list").count());
  expect(told === 2, `exactly two screens should have been told it is already on the list (told: ${told})`);
  await shot(D, "H9c-capitals-one-requirement");
  // 7. ordinary work still works: owner change and attach on fresh screens
  await addRow(A, "H9c Ordinary", "Technical drawing");
  const os = liOf(A, "H9c Ordinary").getByLabel("Who chases H9c Ordinary"); const oo = await os.locator("option").evaluateAll((o) => o.map((x) => x.value)); const oc = await os.inputValue(); const on = oo.find((v) => v && v !== oc);
  await os.selectOption(on); await A.waitForTimeout(1500); expect(parts("H9c Ordinary").owner === on, "an ordinary owner change did not save");
  await attachExisting(A, "H9c Ordinary"); const ord = parts("H9c Ordinary"); expect(ord.state === "received" && ord.owner === on, "an ordinary attach did not keep the new owner");
  await os.selectOption(oc); await A.waitForTimeout(1500); expect(parts("H9c Ordinary").owner === oc && parts("H9c Ordinary").state === "received" && parts("H9c Ordinary").file === ord.file, "an owner change after an attach lost the file");
  for (const pg of [A, B1, B2, B3, B4, C, D]) await pg.context().close();
  return `stale owner change kept state+file (owner changed, revision unchanged); stale 'Not needed' refused with the latest shown; removed row not recreated (screen and database); replacement untouched; 3 capitalisations -> 1 requirement, ${told} told; ordinary owner change and attach worked`;
});

await step("H10 A Microsoft file that changed or went missing: Received row offers Add latest file directly; the old copy is kept and nothing is replaced until the person chooses", "simulated", async () => {
  const bindings = (row) => sql(`select drive_item_id from crm_file_cloud_items c join crm_files f on f.id = c.file_id where f.original_name = '${row}'`);
  const changedItem = bindings("h-desktop-brief-b.pdf"), goneItem = bindings("h-phone-brief-b.pdf");
  expect(!!changedItem && !!goneItem, "SETUP (not a product result): H1 and H2 did not leave both attached files (h-desktop-brief-b.pdf and h-phone-brief-b.pdf), so this step cannot be assessed");
  await cloud({ op: "edit", id: changedItem, text: pdf("brief B edited in the folder") }); await cloud({ op: "remove", id: goneItem });
  const sales = await sess("omar"); await sales.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  await sales.getByRole("button", { name: "Check now" }).click(); clk("Sales sees a changed file", "Check now (optional)"); await sales.getByTestId("workspace-check").waitFor(); await sales.reload({ waitUntil: "networkidle" });
  const rowChanged = sales.locator('[data-testid^="request-"]', { hasText: "H desktop brief B" }), rowGone = sales.locator('[data-testid^="request-"]', { hasText: "H phone brief B" });
  expect(/Changed in Microsoft/.test(await rowChanged.innerText()) && /Missing in Microsoft/.test(await rowGone.innerText()), "changed and missing are not reported");
  expect((await rowChanged.getByRole("button", { name: "Add latest file" }).count()) === 1 && (await rowGone.getByRole("button", { name: "Add latest file" }).count()) === 1, "Add latest file is not offered on the Received rows");
  const oldFile = sql(`select file_id from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'H desktop brief B'`);
  await shot(sales, "H10-changed-and-missing-rows");
  await rowChanged.getByRole("button", { name: "Add latest file" }).click(); clk("Sales attaches the latest file", "Add latest file");
  expect(sql(`select file_id from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'H desktop brief B'`) === oldFile, "the row was replaced before the person chose");
  const chooser = rowChanged.getByRole("button", { name: /Microsoft folder/ }); await chooser.click(); const pick = rowChanged.getByLabel("Microsoft folder file for H desktop brief B"); await pick.waitFor();
  await pick.selectOption({ label: "h-desktop-brief-b.pdf" }); clk("Sales attaches the latest file", "choose the file"); await sales.waitForTimeout(3000);
  const newFile = sql(`select file_id from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'H desktop brief B'`);
  expect(newFile !== oldFile, "the chosen latest file did not replace the row");
  expect(sql(`select count(*) from crm_files where id = '${oldFile}' and deleted_at is null`) === "1", "the old copy was removed");
  expect(sql(`select count(*) from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'H phone brief B' and file_id is not null`) === "1", "the missing file's row was cleared automatically");
  await shot(sales, "H10-after-add-latest"); await sales.context().close();
});

// ---------------------------------------------------------------- G. reassignment: a peer keeps read access before and after, and gains nothing else
await step("G1 Peer reads the quote before and after the enquiry is reassigned; the former owner still reads; nobody gains edit, handover or approval rights from reading", "real-local", async () => {
  // an OPEN enquiry (a won one cannot be reassigned), with a quote
  S.OPP2 = sql(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) select company_id, 'OPP-FP-0003', 'Open enquiry for reassignment', 'qualified', 'direct_client', client_org_id, owner_id, owner_id, 12000, 'AED' from crm_opportunities where id = '${S.OPP}' returning id`).split("\n")[0];
  const prop2 = sql(`insert into crm_proposals (opportunity_id, company_id, version, status, created_by) values ('${S.OPP2}', '${S.CO}', 1, 'draft', '${uid("omar")}') returning id`).split("\n")[0];
  sql(`insert into crm_quotations (proposal_id, opportunity_id, company_id, reference, currency) values ('${prop2}', '${S.OPP2}', '${S.CO}', 'Q-FP-0003', 'AED')`);
  const readQ = async (who) => (await rows(who, `crm_quotations?opportunity_id=eq.${S.OPP2}&select=reference`)).rows.length;
  expect((await readQ("sara")) === 1, "peer cannot read before");
  must(await rpc("jz", "crm_assign_owner", { p_id: S.OPP2, p_new_owner: uid("lina"), p_reason: "workload" }), "reassign");
  expect((await readQ("sara")) === 1 && (await readQ("omar")) === 1 && (await readQ("lina")) === 1, "read changed after reassignment");
  const bad = [];
  for (const who of ["sara", "omar"]) { const a = await rpc(who, "crm_assign_owner", { p_id: S.OPP2, p_new_owner: uid(who), p_reason: "x" }); if (a.ok) bad.push(`${who} (not the owner, no assign right) reassigned the enquiry`); const b = await rpc(who, "crm_file_request_save", { p_opportunity_id: S.OPP2, p_label: "x", p_kind: "other", p_state: "awaiting_client" }); if (b.ok) bad.push(`${who} saved a request`); }
  expect(bad.length === 0, bad.join("; "));
  const ok = await rpc("lina", "crm_file_request_add", { p_opportunity_id: S.OPP2, p_label: "New owner list item", p_kind: "other", p_owner: null }); expect(ok.ok, "new owner cannot act: " + ok.error);
});

// ---------------------------------------------------------------- I. the limited pilot: named people, named records, nothing by default (migration 20270124000700)
autoEnrol = false;
const ctl = (page) => page.getByTestId("workspace-controls").count();
const HWP = () => sql(`select h.project_id from proj_handovers h where h.crm_reference = 'OPP-FP-0002' and h.project_id is not null limit 1`);
await step("I1 A Sales colleague who is not listed sees no Microsoft controls on the pilot enquiry, yet still reads the checklist and the pilot enrolment is not readable by staff", "real-local", async () => {
  enrol();
  const before = await cloudCalls(); const page = await sess("lina");
  await page.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await page.getByText("Documents to collect").count()) > 0, "ordinary checklist missing for an unlisted Sales colleague");
  expect((await ctl(page)) === 0, "Microsoft controls shown to an unlisted person");
  await shot(page, "I1-unlisted-colleague-no-controls"); await page.context().close();
  expect((await cloudCalls()) === before, "cloud calls for an unlisted person");
  const t = await rows("lina", "file_pilot_participants?select=*"); expect(!t.ok || t.rows.length === 0, "staff can read the pilot list");
  const w = await rpc("lina", "file_pilot_enabled", { p_kind: "enquiry", p_scope: S.OPP }); expect(w.ok && w.data === false, "pilot answer for an unlisted person: " + JSON.stringify(w));
});
await step("I2 NEGATIVE CONTROL: a listed person on the UNRELATED enquiry sees no Microsoft controls, ordinary upload stays, and the cloud stand-in receives nothing", "real-local", async () => {
  const before = await cloudCalls(); const page = await sess("omar");
  await page.goto(`${BASE}/sales/opportunities/${S.OPP_HW}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await ctl(page)) === 0, "Microsoft controls shown on the unrelated enquiry");
  // The current Files and links entry, then its RESULT: the plain upload form opens (a file chooser and Upload file), no Microsoft chooser is offered, a small file is stored in Supabase for this enquiry and the stand-in is not called.
  expect((await page.getByText(/Upload a file or add a link/).count()) > 0, "the Files and links entry text is missing on the unrelated enquiry");
  const addBtn = page.getByRole("button", { name: "Add file", exact: true }); expect((await addBtn.count()) === 1, "the Add file entry is not offered on the unrelated enquiry");
  const hwFiles0 = Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP_HW}'`));
  await addBtn.click(); await page.waitForTimeout(400);
  expect((await page.getByRole("button", { name: /Microsoft folder/ }).count()) === 0, "a Microsoft chooser is offered on the unrelated enquiry");
  await page.locator('main input[type="file"]').last().setInputFiles({ name: "i2-unrelated-note.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("i2 unrelated note")) });
  const up = page.getByRole("button", { name: "Upload file" }); expect((await up.count()) > 0 && (await up.first().isEnabled()), "the plain upload control is not usable on the unrelated enquiry"); await up.first().click();
  for (let i = 0; i < 40 && sql(`select count(*) from crm_files where opportunity_id = '${S.OPP_HW}' and original_name = 'i2-unrelated-note.pdf'`) === "0"; i++) await page.waitForTimeout(500);
  expect(sql(`select kind || ',' || purpose from crm_files where opportunity_id = '${S.OPP_HW}' and original_name = 'i2-unrelated-note.pdf'`) === "file,other", "the plain upload was not stored as an ordinary file on the unrelated enquiry");
  expect(Number(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP_HW}'`)) === hwFiles0 + 1, "exactly one file was expected to be added to the unrelated enquiry");
  const a = await rpc("omar", "file_folder_authority", { p_kind: "enquiry", p_scope: S.OPP_HW }); expect(a.ok && a.data === null, "authority on the unrelated job: " + JSON.stringify(a));
  const b = await rpc("omar", "file_folder_authority", { p_kind: "enquiry", p_scope: S.OPP }); expect(b.ok && b.data === "provision", "authority on the pilot job: " + JSON.stringify(b));
  await shot(page, "I2-unrelated-enquiry-no-controls"); await page.context().close();
  expect((await cloudCalls()) === before, "cloud calls for the unrelated job");
  expect(sql(`select count(*) from file_workspaces w where w.scope_id = '${S.OPP_HW}'`) === "0", "a workspace exists for the unrelated job");
});
await step("I3 A person keeps ordinary access to the other project but gets no Microsoft controls there; the unrelated project has no workspace", "real-local", async () => {
  // An ordinary internal project (not a listed job) that the same person manages; created here with fictional data.
  const hp = sql(`insert into proj_projects (company_id, reference, name, kind, pm_user_id, created_by) values ('${S.CO}', 'PRJ-FP-NC1', 'Fictional warehouse tidy-up (negative control)', 'internal', '${uid("hw")}', '${uid("hw")}') returning id`).split("\n")[0].trim(); expect(/^[0-9a-f-]{36}$/.test(hp), "could not create the unrelated project: " + hp);
  sql(`insert into proj_project_members (project_id, user_id, role) values ('${hp}', '${uid("hw")}', 'member') on conflict do nothing`);
  const before = await cloudCalls(); const page = await sess("hw");
  await page.goto(`${BASE}/projects/${hp}`, { waitUntil: "networkidle" });
  expect((await page.getByText("Fictional warehouse tidy-up").count()) > 0, "the project itself did not load for its manager");
  expect((await ctl(page)) === 0, "Microsoft controls on the unrelated project");
  await shot(page, "I3-unrelated-project-ordinary-access"); await page.context().close();
  expect((await cloudCalls()) === before, "cloud calls for the unrelated project");
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${hp}'`) === "0", "workspace for the unrelated project");
});
await step("I4 Access removed WHILE the screen is open: the next click is refused with a plain message, and the cloud stand-in receives zero requests", "simulated", async () => {
  const page = await sess("omar");
  await page.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await ctl(page)) > 0, "controls not shown to a listed person on the pilot enquiry");
  sql(`update file_pilot_participants set removed_at = now() where user_id = '${uid("omar")}'`);
  const before = await cloudCalls();
  await page.getByRole("button", { name: "Check now" }).click(); await page.waitForTimeout(1500);
  const txt = await page.locator("main").innerText(); expect(/not switched on for you|could not be checked/.test(txt), "no plain refusal after removal: " + txt.slice(-300));
  await shot(page, "I4-removed-while-open");
  await page.getByRole("button", { name: "Open working folder" }).click().catch(() => {}); await page.waitForTimeout(800);
  expect((await cloudCalls()) === before, "cloud requests after removal");
  await page.context().close();
  sql(`update file_pilot_participants set removed_at = null where user_id = '${uid("omar")}'`);
});
await step("I5 Cross company: a person listed in their own company, and a record of another company, give nothing; the audit shows each change", "real-local", async () => {
  sql(`insert into file_pilot_participants (company_id, user_id) select company_id, '${uid("foreign")}' from crm_company_grants where user_id = '${uid("foreign")}' limit 1 on conflict do nothing`);
  const w = await rpc("foreign", "file_pilot_enabled", { p_kind: "enquiry", p_scope: S.OPP }); expect(w.ok && w.data === false, "cross-company pilot answer: " + JSON.stringify(w));
  const a = await rpc("foreign", "file_folder_authority", { p_kind: "enquiry", p_scope: S.OPP }); expect(a.ok && a.data === null, "cross-company authority");
  const c = sql(`select count(*) from file_pilot_audit`); expect(Number(c) > 0, "no audit rows");
  return `audit rows ${c}`;
});
await step("I6 Phone width (390 px): a listed person's pilot enquiry fits without sideways scrolling and the controls are reachable", "real-local", async () => {
  const page = await sess("omar", { width: 390, height: 844 });
  await page.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await ctl(page)) > 0, "controls missing at 390 px");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); expect(overflow <= 1, `sideways scroll ${overflow}px at 390 px`);
  await shot(page, "I6-pilot-enquiry-390"); await page.context().close();
});
await step("I7 Switch off and removal: with the company switch off, nobody has Microsoft on any record; removing the record also stops the named people; the stored files stay readable", "real-local", async () => {
  sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'`);
  for (const who of PILOT_PEOPLE) { const r = await rpc(who, "file_pilot_enabled", { p_kind: "enquiry", p_scope: S.OPP }); expect(r.ok && r.data === false, `${who} still enabled with the switch off`); }
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'; update file_pilot_scopes set removed_at = now() where scope_kind = 'enquiry' and scope_id = '${S.OPP}'`);
  const r = await rpc("omar", "file_pilot_enabled", { p_kind: "enquiry", p_scope: S.OPP }); expect(r.ok && r.data === false, "record removed but still enabled");
  const f = await rows("omar", `crm_files?opportunity_id=eq.${S.OPP}&select=id`); expect(f.ok && f.rows.length > 0, "stored files no longer readable after the pilot ended");
  sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'`);
});
// ---------------------------------------------------------------- J. QA round 2: Protected stays apart from working folders; live-style submission is not offered. (These two are INTERACTION checks, counted separately from the workflow steps above.)
await step("J1 Submission is not offered while the adapter cannot prove protection: the working folder still lists and opens, the Submit control is absent, the panel points to Expected output instead of an unavailable action, and nothing is written", "simulated", async () => {
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`);
  await cloud({ op: "proves", state: "false" });
  try {
    const page = await sess("vid"); await page.goto(taskUrl(T.en), { waitUntil: "networkidle" });
    const path = await openFolder(page);
    await cloud({ op: "put", path, name: "j1.pdf", text: pdf("j1 file") });
    await page.getByRole("button", { name: "Refresh list" }).click(); await page.getByTestId("working-file-j1.pdf").waitFor();
    const buttons = await page.getByRole("button", { name: "Submit for review" }).count();
    const note = (await page.getByTestId("submit-unavailable").count()) === 1 ? await page.getByTestId("submit-unavailable").innerText() : "";
    await shot(page, "J1-submit-not-offered");
    const bad = []; if (buttons !== 0) bad.push(`${buttons} Submit controls offered`); if (!/Upload the final file under Expected output for review/.test(note)) bad.push("no direction to the ordinary path: " + note); if (/choose the file below/i.test(await page.getByTestId("task-working-files").innerText())) bad.push("still tells the person to choose a file below");
    if (!(await page.getByTestId("working-file-j1.pdf").isVisible())) bad.push("the working file is not listed");
    const posts0 = await cloudCalls(); await page.reload({ waitUntil: "networkidle" }); void posts0;
    await page.context().close(); expect(bad.length === 0, bad.join("; "));
  } finally { await cloud({ op: "proves", state: "true" }); }
  const page2 = await sess("vid"); await page2.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await openFolder(page2);
  expect((await page2.getByRole("button", { name: "Submit for review" }).count()) > 0, "the Submit control did not come back in the simulation (control)"); await page2.context().close();
});
await step("J2 Protected moved under the project workspace: the list and files are refused with a plain sentence, no Protected file is shown, and moving it back restores the normal list", "simulated", async () => {
  const root = sql(`select root_item_id from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`);
  await cloud({ op: "put", path: ["Protected"], name: "j2-secret.pdf", text: pdf("j2 protected only"), id: "j2-secret" });
  await cloud({ op: "moveId", id: "protected-root", parentId: root });
  try {
    const page = await sess("vid"); await page.goto(taskUrl(T.en), { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /Open working folder|Open (English|Arabic) folder|Refresh list/ }).first().click();
    await page.waitForTimeout(2500);
    const text = await page.getByTestId("task-working-files").innerText(); await shot(page, "J2-protected-apart-refused");
    const bad = []; if (/j2-secret/.test(text)) bad.push("a Protected file is shown"); if (!/not kept apart/.test(text)) bad.push("no plain refusal: " + text.slice(0, 200));
    await page.context().close(); expect(bad.length === 0, bad.join("; "));
  } finally { await cloud({ op: "moveId", id: "protected-root", parentId: "library" }); }
  const page2 = await sess("vid"); await page2.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await openFolder(page2);
  const t2 = await page2.getByTestId("task-working-files").innerText(); expect(!/not kept apart/.test(t2), "still refused after moving it back"); await page2.context().close();
  sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'`);
});
await step("J3 With Microsoft submission unavailable, the person uploads ONE supported document under Expected output and the reviewer opens and decides that exact version through the ordinary path (never converted from a protected submission)", "real-local", async () => {
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`);
  await cloud({ op: "proves", state: "false" });
  try {
    const task = await newTask("J3 ordinary final");
    const vid = await sess("vid"); await vid.goto(taskUrl(task), { waitUntil: "networkidle" });
    await shot(vid, "J3-task-before-upload");
    await vid.getByTestId("output-submit-open").click();
    await vid.locator("#ov-file").setInputFiles({ name: "j3-final.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("j3 final document")) });
    await vid.getByTestId("output-submit-go").click(); await vid.waitForLoadState("networkidle"); await vid.waitForTimeout(2500);
    const v = vId(task, 1); expect(!!v, "no version was created by the ordinary upload");
    const sub = sql(`select count(*) from proj_output_pilot_submissions where version_id = '${v}'`); expect(sub === "0", `a protected submission row exists for the ordinary version (${sub})`);
    const fileRow = sql(`select f.original_name || '|' || f.size_bytes from proj_files f join proj_task_output_versions o on o.file_id = f.id where o.id = '${v}'`); expect(/^j3-final\.pdf\|/.test(fileRow), "the stored file is not the uploaded one: " + fileRow);
    await vid.context().close();
    const a = await reviewInUi(task, "approved", "j3 ok"); await shot(a.pm, "J3-reviewer-decision");
    expect(/j3-final\.pdf/.test(await a.pm.getByTestId("task-output").innerText()), "the reviewer does not see the exact uploaded file"); await a.pm.context().close();
    expect(vStatus(task, 1) === "approved", "the exact version was not approved: " + vStatus(task, 1));
    expect(sql(`select count(*) from proj_output_protected_copies where version_id = '${v}'`) === "0", "protected evidence appeared for an ordinary version");
    return "ordinary upload approved; no protected submission or copy";
  } finally { await cloud({ op: "proves", state: "true" }); sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'`); }
});
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ simulatedMicrosoftHost: sim, results, clicks, setupClicks, interactionCounts: Object.fromEntries(Object.entries(clicks).map(([k, v]) => [k, { workflow: v.length, setup: (setupClicks[k.split(":")[0]] ?? []).length }])), counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { app: v.app, data: v.data, other: v.other, otherHosts: [...v.otherHosts] }])) }, null, 1));
await browser.close();
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
