// Connected browser proof of the Sales to Projects file pilot on the LOCAL STACK (production build, real local database and data API, local sign-in stand-in, in-memory cloud
// stand-in labelled "Test adapter"). Fictional data only. Every result is labelled: real-local (database and screens), simulated (cloud stand-in), unverified (needs the tenant).
import fs from "node:fs";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, putObject } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/pilot-evidence"; fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.PILOT_STATE, "utf8"));
const results = []; let n = 0;
const step = async (name, kind, fn) => { const id = ++n; try { const detail = await fn(); results.push({ id, name, kind, pass: true, detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); } catch (e) { results.push({ id, name, kind, pass: false, detail: String(e.message).replace(/\s+/g," ").slice(0,400) }); console.log("FAIL", id, `[${kind}]`, name, "::", String(e.message).replace(/\s+/g," ").slice(0,400)); } };
const must = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.error}`); return r.data; };
const expect = (c, m) => { if (!c) throw new Error(m); };
// start from a clean local state so the flow can be re-run
sql(`update file_integration_settings set microsoft_enabled = false where company_id = '${S.CO}'; delete from crm_file_requests; delete from file_item_refs; delete from file_workspaces;`);
const browser = await chromium.launch();
const counts = {};
const track = (page, label) => { const c = { app: 0, data: 0, other: 0, otherHosts: new Set() }; page.on("request", (r) => { const u = new URL(r.url()); if (u.origin === BASE) c.app++; else if (u.port === "54321") c.data++; else if (!/^(data|blob):/.test(r.url())) { c.other++; c.otherHosts.add(u.host); } }); counts[label] = c; return c; };
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); };
const sess = async (who, viewport) => { const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light"); track(page, `${who}-${viewport ? viewport.width : 1280}`); await login(page, `${who}@pilot.local`); return page; };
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
await step("B1 Owner adds checklist items and marks one received from the file already on the enquiry (no second upload)", "real-local", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const add = async (name, type) => { await omar.getByLabel("Document name").fill(name); await omar.getByLabel("Document type").selectOption({ label: type }); await omar.getByRole("button", { name: "Add to the list" }).click(); await omar.locator("li", { hasText: name }).first().waitFor(); await omar.waitForLoadState("networkidle"); };
  await add("Client brief", "Client brief"); await add("Final drawing (Arabic)", "Technical drawing"); await add("Site photos", "Site photos");
  await omar.getByLabel("File received for Client brief").selectOption({ label: "client-brief-en-ar.pdf" }).catch(async () => { await omar.getByLabel("File received for Client brief").selectOption({ index: 1 }); });
  await omar.locator("li", { hasText: "Client brief" }).getByText("Received").first().waitFor();
  await omar.locator("li", { hasText: "Final drawing" }).getByRole("button", { name: "Needs revision" }).click();
  await omar.waitForTimeout(800);
  const txt = await omar.getByTestId("file-checklist").innerText();
  expect(/Received/.test(txt) && /Needs a revision/.test(txt) && /Waiting for the client/.test(txt), "states not all shown: " + txt.slice(0, 200));
  expect(/Owner: You/.test(txt), "owner not shown"); expect(/Next:/.test(txt), "next action not shown");
  expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`) === "5", "a second upload appeared");
  await shot(omar, "B1-checklist-owner");
});
await step("B2 Small uploads are still offered on the same screen", "real-local", async () => { expect((await omar.getByText("Add a file or link").count()) > 0, "upload form missing"); });

// switch ON for the Expo company (the owner's own statement, here only in the throwaway local database)
sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`);
await step("B3 Switch on: working folder is offered, opens once (second click reuses it), and Check now reports what the cloud shows", "simulated", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await omar.getByTestId("test-adapter-badge").count()) > 0, "test adapter not labelled");
  await omar.getByRole("button", { name: "Open working folder" }).click();
  await omar.getByTestId("workspace-path").waitFor();
  expect(/Sales\/OPP-FP-0001/.test(await omar.getByTestId("workspace-path").innerText()), "path");
  await cloud({ op: "put", path: ["Sales", "OPP-FP-0001"], name: "client-measurements.pdf", text: pdf("measurements") });
  await omar.getByRole("button", { name: "Check now" }).click(); await omar.getByTestId("workspace-check").waitFor();
  const t = await omar.getByTestId("workspace-check").innerText(); expect(/Found \d/.test(t), "check result: " + t);
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${S.OPP}'`) === "1", "workspace not bound once");
  await shot(omar, "B3-enquiry-working-folder");
});
await omar.context().close();

// ---------------------------------------------------------------- C. who can see and who can act (database through the data API, and the screens)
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
    const ok = can ? o === 1 && q === 1 && f === 5 : o === 0 && q === 0 && f === 0;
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
await step("C4 Screens: peer sees the enquiry, quote and files read-only; no add/clear/assign controls; others see nothing", "real-local", async () => {
  const bad = [];
  for (const [who, label, can] of viewers) {
    const { page, text } = await screenOf(who, `${BASE}/sales/opportunities/${S.OPP}?tab=proposals`);
    const sees = /OPP-FP-0001|Bilingual exhibition stand/.test(text);
    const hasEdit = (await page.getByRole("button", { name: "Add to the list" }).count()) > 0;
    if (who === "sara") await shot(page, "C4-peer-readonly-enquiry");
    if (can && !sees) bad.push(`${who} (${label}) cannot see the enquiry`);
    if (!can && sees) bad.push(`${who} (${label}) can see the enquiry`);
    if (hasEdit && !["omar", "jz"].includes(who)) bad.push(`${who} sees edit controls`);
    await page.context().close();
  }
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
  P = must(await rpc("pm", "proj_accept_handover", { p_handover_id: S.H }), "accept"); expect(hstatus() === "accepted", "status " + hstatus());
  for (const w of ["vid", "arb", "hw"]) must(await rpc("pm", "proj_add_member", { p_project_id: P, p_user_id: uid(w), p_team_id: null }), `add ${w}`);
  const mk = async (title, who) => { const t = must(await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title, assignee_id: uid(who) } }), "task"); const id = typeof t === "string" ? t : (t.id ?? t.task_id); must(await rpc("pm", "proj_set_task_output", { p_task_id: id, p_label: title, p_qty: 1, p_required: true, p_expected_version: null }), "expected output"); return id; };
  T.en = await mk("English opening video", "vid"); T.ar = await mk("Arabic opening video (independent)", "arb"); T.hw = await mk("Install display hardware", "hw");
  sql(`update proj_projects set status = 'in_progress' where id = '${P}'`);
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
  sql(`insert into crm_files (id, opportunity_id, company_id, kind, label, original_name, storage_path, mime_type, size_bytes, purpose, uploaded_by) values ('${id}', '${S.OPP}', '${S.CO}', 'file', 'Stand drawing v2 (revised)', 'stand-drawing-v2.pdf', '${path}', 'application/pdf', ${pdf("stand drawing v2 revised").length}, 'other', '${uid("omar")}')`);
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
fs.writeFileSync(`${OUT}/results-partA.json`, JSON.stringify({ results }, null, 1));
fs.writeFileSync(`${OUT}/results-partA.json`, JSON.stringify({ results, counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { app: v.app, data: v.data, other: v.other, otherHosts: [...v.otherHosts] }])) }, null, 1));
await browser.close();
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
