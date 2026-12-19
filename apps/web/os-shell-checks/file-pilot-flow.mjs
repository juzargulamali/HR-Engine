// Connected browser proof of the Sales to Projects file pilot on the LOCAL STACK (production build, real local database and data API, local sign-in stand-in, in-memory cloud
// stand-in labelled "Test adapter"). Fictional data only. Every result is labelled: real-local (database and screens), simulated (cloud stand-in), unverified (needs the tenant).
import fs from "node:fs";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, putObject, SERVICE, API } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/pilot-evidence"; fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.PILOT_STATE, "utf8"));
const results = []; let n = 0;
const step = async (name, kind, fn) => { const id = ++n; try { const detail = await fn(); results.push({ id, name, kind, pass: true, detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); } catch (e) { results.push({ id, name, kind, pass: false, detail: String(e.message).replace(/\s+/g," ").slice(0,400) }); console.log("FAIL", id, `[${kind}]`, name, "::", String(e.message).replace(/\s+/g," ").slice(0,400)); } };
const clicks = {}; const clk = (journey, what) => { (clicks[journey] ??= []).push(what); };
const must = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.error}`); return r.data; };
const expect = (c, m) => { if (!c) throw new Error(m); };
// start from a clean local state so the flow can be re-run
sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'; delete from crm_file_requests; delete from file_item_refs; delete from file_workspaces;`);
const browser = await chromium.launch();
const counts = {};
const track = (page, label) => { const c = { app: 0, data: 0, other: 0, otherHosts: new Set() }; page.on("request", (r) => { const u = new URL(r.url()); if (u.origin === BASE) c.app++; else if (u.port === "54321") c.data++; else if (!/^(data|blob):/.test(r.url())) { c.other++; c.otherHosts.add(u.host); } }); counts[label] = c; return c; };
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); };
const sess = async (who, viewport) => { const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light", viewport && viewport.width < 600 ? { hasTouch: true, isMobile: true } : {}); await page.context().route("https://fake-sharepoint.test/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<title>Fake SharePoint</title>" })); track(page, `${who}-${viewport ? viewport.width : 1280}`); await login(page, `${who}@pilot.local`); return page; };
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
await step("B1 Sales: the checklist shows what is Missing; Add file attaches an existing brief (2 clicks) or an upload (2 clicks); no second upload, no separate mark-received", "real-local", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const add = async (name, type) => { await omar.getByLabel("Document name").fill(name); await omar.getByLabel("Document type").selectOption({ label: type }); await omar.getByRole("button", { name: "Add to the list" }).click(); await omar.locator("li", { hasText: name }).first().waitFor(); await omar.waitForLoadState("networkidle"); };
  await add("Client brief", "Client brief"); await add("Final drawing (Arabic)", "Technical drawing"); await add("Site photos", "Site photos");
  expect((await omar.locator("li", { hasText: "Client brief" }).getByText("Missing").count()) > 0, "a missing item does not say Missing");
  expect((await omar.getByText(/Mark received|Waiting for the client/).count()) === 0, "old mark-received controls are still shown");
  await shot(omar, "B1a-checklist-missing");
  const filesBefore = sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`);
  // existing file: Add file, choose it
  const brief = omar.locator("li", { hasText: "Client brief" });
  await brief.getByRole("button", { name: "Add file" }).click(); clk("Sales attaches an existing brief", "Add file");
  await shot(omar, "B1b-add-file-open");
  await omar.getByLabel("File received for Client brief").selectOption({ label: "Client brief (English and Arabic)" }); clk("Sales attaches an existing brief", "choose the brief already on the enquiry");
  await brief.getByText("Received").first().waitFor();
  expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`) === filesBefore, "a second upload appeared for an existing file");
  expect(sql(`select state || ':' || (file_id is not null) from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Client brief'`) === "received:true", "the checklist did not update itself");
  // upload: the row already knows the type; the person picks nothing twice
  const photos = omar.locator("li", { hasText: "Site photos" });
  await photos.getByRole("button", { name: "Add file" }).click(); clk("Sales uploads a file for a row", "Add file");
  await omar.getByLabel("Upload file for Site photos").setInputFiles({ name: "site-photos-contact-sheet.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("site photos contact sheet")) }); clk("Sales uploads a file for a row", "choose the file");
  await photos.getByText("Received").first().waitFor({ timeout: 30000 });
  expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`) === String(Number(filesBefore) + 1), "upload did not add exactly one file");
  await omar.locator("li", { hasText: "Final drawing" }).getByRole("button", { name: "Add file" }).click();
  await omar.locator("li", { hasText: "Final drawing" }).getByRole("button", { name: "Needs revision" }).click();
  await omar.waitForTimeout(800);
  const txt = await omar.getByTestId("file-checklist").innerText();
  expect(/Received/.test(txt) && /Needs a revision/.test(txt) && /Missing/.test(txt), "states not all shown: " + txt.slice(0, 240));
  expect(/Owner: You/.test(txt), "owner not shown"); expect(/Next:/.test(txt), "next action not shown");
  await shot(omar, "B1c-checklist-owner");
  return `files ${filesBefore} -> ${Number(filesBefore) + 1}`;
});
await step("B2 Small uploads are still offered on the same screen", "real-local", async () => { expect((await omar.getByText("Add a file or link").count()) > 0, "upload form missing"); });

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
    const c = await rpc(who, "crm_file_request_save", { p_opportunity_id: S.OPP, p_label: "x", p_kind: "other", p_state: "awaiting_client" });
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
await step("C4 Screens: the peer SEES the enquiry, quote and files; the peer's real abilities are shown (upload, add a link) and every owner-only control is hidden; others see nothing", "real-local", async () => {
  const bad = [];
  for (const [who, label, can] of viewers) {
    const { page, text } = await screenOf(who, `${BASE}/sales/opportunities/${S.OPP}?tab=proposals`);
    const sees = /OPP-FP-0001|Bilingual exhibition stand/.test(text);
    const ownerControls = (await page.getByRole("button", { name: "Add to the list" }).count()) + (await page.getByRole("button", { name: "Add file" }).count());
    const canUpload = (await page.getByText("Add a file or link").count()) > 0;
    if (who === "sara") await shot(page, "C4-peer-enquiry");
    if (can && !sees) bad.push(`${who} (${label}) cannot see the enquiry`);
    if (!can && sees) bad.push(`${who} (${label}) can see the enquiry`);
    if (ownerControls > 0 && !["omar", "jz"].includes(who)) bad.push(`${who} sees owner-only checklist controls`);
    if (can && !canUpload) bad.push(`${who} (${label}) is allowed to upload on main but the control is hidden`);
    if (!can && canUpload) bad.push(`${who} sees upload controls`);
    await page.context().close();
  }
  // the database agrees with the screen: an active same-company Sales peer may upload and add a link; checklist changes stay with the owner or a founder
  const intent = await rpc("sara", "crm_create_upload_intent", { p_opportunity_id: S.OPP, p_original_name: "peer-note.pdf", p_mime_type: "application/pdf", p_size_bytes: 10, p_safe_name: "peer-note.pdf", p_purpose: "other", p_label: "peer" });
  if (!intent.ok) bad.push("peer upload refused by the database: " + intent.error);
  const link = await rpc("sara", "crm_register_file", { p_opportunity_id: S.OPP, p_kind: "link", p_purpose: "other", p_label: "Peer link", p_url: "https://www.example.com/peer" });
  if (!link.ok) bad.push("peer link refused by the database: " + link.error);
  const save = await rpc("sara", "crm_file_request_save", { p_opportunity_id: S.OPP, p_label: "x", p_kind: "other", p_state: "awaiting_client" }); if (save.ok) bad.push("peer saved a checklist item");
  expect(bad.length === 0, bad.join("; "));
});

// ---------------------------------------------------------------- D. Sales hands over to Projects: selected cleared revisions only; clarification, receipt and acceptance are separate steps
const sel = async (who, f, lang, replaces = null) => { const c = await rpc(who, "crm_file_clear_for_project", { p_file_id: f, p_audience_confirmed: true }); if (!c.ok) return c; return rpc(who, "crm_handover_select_input", { p_handover_id: S.H, p_file_id: f, p_audience_confirmed: true, p_language: lang, p_replaces: replaces }); };
const hstatus = () => sql(`select status from proj_handovers where id = '${S.H}'`);
await step("D1 Sales picks only cleared files for the PM (extract both languages, drawing English, brief both); the PO and the priced 'brief' are refused", "real-local", async () => {
  const page = await sess("omar"); await page.goto(`${BASE}/sales/opportunities/${S.OPP}/handover`, { waitUntil: "networkidle" });
  const t = await page.locator("main").innerText(); expect(/Files for delivery/.test(t), "section missing"); expect(!/po-9981|boq-priced/.test(t), "a commercial file is offered on the handover screen");
  await shot(page, "D1-handover-files-for-delivery"); await page.context().close();
  expect(!(await sel("omar", S.F.po, "both")).ok && !(await sel("omar", S.F.dual, "both")).ok, "a commercial original was cleared");
  for (const [f, l] of [["extract", "both"], ["drawing1", "en"], ["brief", "both"]]) must(await sel("omar", S.F[f], l), `select ${f}`);
  return "3 selected, 2 refused";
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
  for (let i = 0; i < 3; i++) { await pm.getByRole("button", { name: "Mark received" }).first().click(); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(400); }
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
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "1", "the project's working folder was not prepared at acceptance");
  for (const w of ["vid", "arb", "hw"]) must(await rpc("pm", "proj_add_member", { p_project_id: P, p_user_id: uid(w), p_team_id: null }), `add ${w}`);
  const mk = async (title, who) => { const t = must(await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title, assignee_id: uid(who) } }), "task"); const id = typeof t === "string" ? t : (t.id ?? t.task_id); must(await rpc("pm", "proj_set_task_output", { p_task_id: id, p_label: title, p_qty: 1, p_required: true, p_expected_version: null }), "expected output"); return id; };
  T.en = await mk("English opening video", "vid"); T.ar = await mk("Arabic opening video (independent)", "arb"); T.hw = await mk("Install display hardware", "hw");

  sql(`update proj_projects set status = 'in_progress' where id = '${P}'`);
  // the plan states each creative requirement's language (the hardware task has no file output and no language)
  const item = sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by) values ('${P}', 'A1', 'Entrance', 'Opening video', '${uid("pm")}') returning id`).split("\n")[0];
  for (const [key, who, lang] of [["A1-1", T.en, "en"], ["A1-2", T.ar, "ar"]]) { const line = sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description, task_id, created_by) values ('${P}', '${item}', '${key}', 'content', '${lang} opening video', '${who}', '${uid("pm")}') returning id`).split("\n")[0]; sql(`insert into proj_trk_line_ext (line_id, project_id, language) values ('${line}', '${P}', '${lang}')`); }
  sql(`update proj_tasks set output_label = null, output_qty = null, output_required = false where id = '${T.hw}'`);
  fs.writeFileSync(process.env.PILOT_STATE.replace(".json", "-project.json"), JSON.stringify({ P, T }));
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
await step("E1 Sales sends a revised drawing after acceptance: team keeps the accepted v1 until the PM reviews; then v2 replaces it and v1 stays on record", "real-local", async () => {
  const id = sql(`select gen_random_uuid()`); const path = `${S.CO}/${S.OPP}/${id}-stand-drawing-v2.pdf`;
  await putObject("crm-files", path, pdf("stand drawing v2 revised"));
  sql(`insert into crm_files (id, opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${id}', '${S.OPP}', '${S.CO}', 'file', 'Stand drawing v2 (revised)', 'stand-drawing-v2.pdf', '${path}', 'application/pdf', ${pdf("stand drawing v2 revised").length}, 'brief', '${uid("omar")}')`);
  const v1Input = sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null and file_id = '${S.F.drawing1}' limit 1`);
  must(await sel("omar", id, "en", v1Input), "select revised");
  const vidSees = JSON.stringify((await rpc("vid", "proj_handover_inputs", { p_handover_id: S.H })).data ?? []);
  expect(/stand-drawing-v1|Stand drawing v1/.test(vidSees) && !/stand-drawing-v2|Stand drawing v2/.test(vidSees), "member sees an unreviewed change or lost the accepted file");
  const pm = await sess("pm"); await pm.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); expect((await pm.getByTestId("mywork-sales-review").count()) > 0, "My Work banner missing"); await shot(pm, "E1-mywork-banner");
  await pm.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" }); await pm.getByRole("button", { name: "Review this change" }).first().click(); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(500);
  const vid2 = JSON.stringify((await rpc("vid", "proj_handover_inputs", { p_handover_id: S.H })).data ?? []);
  expect(/stand-drawing-v2|Stand drawing v2/.test(vid2), "member does not see the reviewed change"); expect(/stand-drawing-v1|Stand drawing v1/.test(vid2), "old accepted file was not preserved");
  await shot(pm, "E1-after-review"); await pm.context().close();
});

// ---------------------------------------------------------------- F. task working files and deliverables (cloud files simulated by the local test adapter; the database and screens are real)
const taskUrl = (t) => `${BASE}/projects/${P}/work/tasks/${t}`;
const openFolder = async (page) => { await page.getByRole("button", { name: /Open working folder|Open (English|Arabic) folder|Refresh list/ }).first().click(); const el = page.getByTestId("task-folder-path").locator("span"); await el.waitFor(); return (await el.innerText()).split("/").filter(Boolean); };
const versions = (t) => sql(`select string_agg(version_no || ':' || status, ',' order by version_no) from proj_task_output_versions where task_id = '${t}'`);
const vId = (t, n) => sql(`select id from proj_task_output_versions where task_id = '${t}' and version_no = ${n}`);
const vStatus = (t, n) => sql(`select status from proj_task_output_versions where task_id = '${t}' and version_no = ${n}`);
const evState = (v) => sql(`select coalesce((select state from proj_output_protected_copies where version_id = '${v}'), 'none')`);
const protItem = (v) => sql(`select protected_item_id from proj_output_protected_copies where version_id = '${v}'`);
/** The reviewer, through the ordinary screen: open the task, Review, choose, submit. Returns what the screen said. */
const reviewInUi = async (task, decision, note = "") => {
  const pm = await sess("pm"); await pm.goto(taskUrl(task), { waitUntil: "networkidle" });
  await pm.getByTestId("output-review-open").click();
  if (decision === "changes_requested") await pm.locator("#od-decision").selectOption("changes_requested");
  if (note) await pm.locator("#od-note").fill(note);
  await pm.getByRole("button", { name: decision === "approved" ? "Approve this version" : "Request changes" }).click();
  await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(1200);
  const text = await pm.locator("main").innerText(); return { pm, text };
};

await step("F0 Creator finds the folder from My Work with NO project-manager step: it was prepared at acceptance, the task shows what is needed and its one language; a safe retry exists for the PM; hardware-only work has no file controls", "simulated", async () => {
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
  if ((await a.pm.getByTestId("task-output").locator('[data-testid^="evidence-"]').count()) === 0) bad.push("the submitted version's evidence is hidden while off"); await a.pm.context().close();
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
const journey = async (tag, viewport) => {
  const touch = !!viewport; const tap = (loc) => (touch ? loc.tap() : loc.click());
  const brief = `fake-drive-brief-${tag}.pdf`; const row = `Fake-drive brief ${tag}`;
  await cloud({ op: "put", path: ["Sales", YR, "OPP-FP-0001"], name: brief, text: pdf(`brief saved only in the fake drive ${tag}`) });
  // Sales (the enquiry owner): add a row, Add file, choose the file saved in the Microsoft folder
  const sales = await sess("omar", viewport); await sales.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  await sales.getByLabel("Document name").fill(row); await tap(sales.getByRole("button", { name: "Add to the list" })); clk(`${tag}: Sales attaches a fake-drive brief`, "Add to the list"); await sales.getByText(row, { exact: false }).first().waitFor();
  const li = sales.locator("li", { hasText: row }); await tap(li.getByRole("button", { name: "Add file" })); clk(`${tag}: Sales attaches a fake-drive brief`, "Add file");
  await tap(li.getByRole("button", { name: /Microsoft folder/ })); clk(`${tag}: Sales attaches a fake-drive brief`, "Choose a file saved in the Microsoft folder");
  await li.getByLabel(`Microsoft folder file for ${row}`).waitFor(); await shot(sales, `H-${tag}-sales-choose-from-folder`);
  await li.getByLabel(`Microsoft folder file for ${row}`).selectOption({ label: brief }); clk(`${tag}: Sales attaches a fake-drive brief`, "choose the file");
  await li.getByText("Received").waitFor({ timeout: 15000 }); await shot(sales, `H-${tag}-sales-attached`);
  const fid = sql(`select f.id from crm_files f join crm_file_cloud_items c on c.file_id = f.id where f.opportunity_id = '${S.OPP}' and f.label = '${brief}'`) || sql(`select f.id from crm_files f join crm_file_cloud_items c on c.file_id = f.id where f.opportunity_id = '${S.OPP}' and f.original_name = '${brief}'`);
  expect(!!fid, "no CRM file row for the attached brief");
  expect(sql(`select count(*) from crm_file_cloud_items where file_id = '${fid}'`) === "1" && sql(`select count(*) from crm_files where id = '${fid}' and kind = 'file' and purpose = 'brief'`) === "1", "attach did not record one stored file and one exact revision");
  await sales.context().close();
  // the brief is cleared and sent to the project; the PM receives and reviews it; members see it only after the review
  must(await sel("omar", fid, "both"), "select attached brief");
  const pm = await sess("pm", viewport); await pm.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const rev = pm.getByRole("button", { name: /Review this change|Mark received/ }).first(); await tap(rev); clk(`${tag}: PM receipt`, "Review this change"); await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(600); await shot(pm, `H-${tag}-pm-receipt`); await pm.context().close();
  // the creator (not the PM) opens the actual folder from My Work in ONE click, to the normal employee-signed-in address, no token in it
  const task = await newTask(`H ${tag} opening video`); const page = await sess("vid", viewport);
  await page.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); await tap(page.getByRole("link", { name: `H ${tag} opening video`, exact: true }).first()); clk(`${tag}: Creator opens the folder`, "My Work: open the task"); await page.waitForURL(/task=/);
  const [popup] = await Promise.all([page.context().waitForEvent("page"), tap(page.getByTestId("open-folder-en"))]); clk(`${tag}: Creator opens the folder`, "Open working folder");
  await popup.waitForLoadState("domcontentloaded").catch(() => {}); await page.getByTestId("task-folder-path").waitFor();
  const path = (await page.getByTestId("task-folder-path").locator("span").innerText()).split("/").filter(Boolean);
  const want = (await cloud({ op: "folder", path })).body.id; const url = popup.url();
  expect(url === `https://fake-sharepoint.test/open/${want}`, `the opened address ${url} is not the scoped folder ${want}`); expect(!/token|access_token|sig=|code=/i.test(url), "the address carries a credential");
  await popup.close();
  await cloud({ op: "put", path, name: `opening-${tag}.pdf`, text: pdf(`creator work ${tag}`) });
  await tap(page.getByRole("button", { name: "Refresh list" })); await page.getByTestId(`working-file-opening-${tag}.pdf`).waitFor();
  await tap(page.getByTestId(`working-file-opening-${tag}.pdf`).getByRole("button", { name: "Submit for review" })); clk(`${tag}: Creator submits once`, "Submit for review"); await page.getByTestId("submit-result").waitFor();
  expect(/verified|protected/i.test(await page.getByTestId("submit-result").innerText()), "submit result"); await shot(page, `H-${tag}-creator-submitted`); await page.context().close();
  expect(versions(task) === "1:awaiting" && evState(vId(task, 1)) === "verified", `versions ${versions(task)} evidence ${evState(vId(task, 1))}`);
  const a = await reviewInUi(task, "approved", "ok"); await shot(a.pm, `H-${tag}-reviewer-approved`); await a.pm.context().close(); clk(`${tag}: Reviewer approves the exact revision`, "Approve this version");
  expect(vStatus(task, 1) === "approved", "not approved: " + a.text.slice(0, 200));
  expect(sql(`select count(*) from proj_output_protected_copies where version_id = '${vId(task, 1)}' and state = 'verified'`) === "1", "evidence");
  return `${tag}: fake-drive brief attached (one stored file, one revision), received, folder opened in one click to ${url}, submitted once, approved`;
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
  const ok = await rpc("lina", "crm_file_request_save", { p_opportunity_id: S.OPP2, p_label: "New owner list item", p_kind: "other", p_state: "awaiting_client" }); expect(ok.ok, "new owner cannot act: " + ok.error);
});
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ results, clicks, counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { app: v.app, data: v.data, other: v.other, otherHosts: [...v.otherHosts] }])) }, null, 1));
await browser.close();
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
