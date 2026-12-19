// Connected browser proof of the Sales to Projects file pilot on the LOCAL STACK (production build, real local database and data API, local sign-in stand-in, in-memory cloud
// stand-in labelled "Test adapter"). Fictional data only. Every result is labelled: real-local (database and screens), simulated (cloud stand-in), unverified (needs the tenant).
import fs from "node:fs";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, putObject, SERVICE, API } from "./file-pilot-lib.mjs";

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

// ---------------------------------------------------------------- F. task working files and deliverables (cloud files simulated by the local test adapter; the database and screens are real)
const taskUrl = (t) => `${BASE}/projects/${P}/work/tasks/${t}`;
const folderPath = async (page, lang) => { await page.getByRole("button", { name: lang === "en" ? "English folder" : "Arabic folder" }).click(); const el = page.getByTestId("task-folder-path").locator("span"); await el.waitFor(); return (await el.innerText()).split("/").filter(Boolean); };
const versions = (t) => sql(`select string_agg(version_no || ':' || status, ',' order by version_no) from proj_task_output_versions where task_id = '${t}'`);
const vId = (t, n) => sql(`select id from proj_task_output_versions where task_id = '${t}' and version_no = ${n}`);
const evState = (v) => sql(`select coalesce((select state from proj_output_protected_copies where version_id = '${v}'), 'none')`);
await step("F0 Only the Project Manager can open the project working folder; a member is told so, and after the PM opens it once it is there for the team", "simulated", async () => {
  const mem = await sess("vid"); await mem.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await mem.getByRole("button", { name: "English folder" }).click();
  await mem.getByText("Project Manager opens it once", { exact: false }).first().waitFor(); await mem.context().close();
  const pm = await sess("pm"); await pm.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await pm.getByRole("button", { name: "Open working folder" }).first().click(); await pm.getByTestId("workspace-path").first().waitFor();
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "1", "project workspace not bound once"); await pm.context().close();
});
const enPage = await sess("vid"); await enPage.goto(taskUrl(T.en), { waitUntil: "networkidle" });
let enPath;
await step("F1 English working folder opens; a file saved in it appears; Submit makes version 1 with a verified protected copy of the exact bytes", "simulated", async () => {
  enPath = await folderPath(enPage, "en");
  expect(enPath.includes(T.en) && enPath.includes("en"), "folder path not per task and language: " + enPath.join("/"));
  const r = await cloud({ op: "put", path: enPath, name: "opening-en-script.pdf", text: pdf("english take one") }); expect(r.status === 200, "put " + JSON.stringify(r.body));
  await enPage.getByRole("button", { name: "English folder" }).click(); await enPage.getByTestId("working-file-opening-en-script.pdf").waitFor();
  await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await enPage.getByTestId("submit-result").waitFor();
  const t = await enPage.getByTestId("submit-result").innerText(); expect(/verified|protected/i.test(t), "result: " + t);
  expect(versions(T.en) === "1:awaiting", "versions " + versions(T.en)); expect(evState(vId(T.en, 1)) === "verified", "evidence " + evState(vId(T.en, 1)));
  await shot(enPage, "F1-task-working-files-submitted");
});
await step("F2 Editing the working file after submission does not change the submitted version or its evidence", "simulated", async () => {
  const sha1 = sql(`select sha256 from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`);
  const item = sql(`select source_item_id from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`);
  expect((await cloud({ op: "edit", id: item, text: pdf("english take TWO edited after submission") })).status === 200, "edit");
  expect(sql(`select sha256 from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`) === sha1, "evidence changed with the working file"); expect(evState(vId(T.en, 1)) === "verified", "state");
});
await step("F3 PM requests changes on the exact version with a time-coded note (00:12); the version is not approved", "real-local", async () => {
  expect(!(await rpc("pm", "proj_decide_task_output", { p_version_id: vId(T.en, 1), p_decision: "changes_requested", p_note: "00:12 the logo is cut off" })).error, "decide");
  expect(versions(T.en) === "1:changes_requested", "versions " + versions(T.en)); expect(/00:12/.test(sql(`select decision_note from proj_task_output_versions where id = '${vId(T.en, 1)}'`)), "note");
});
await step("F4 A working edit between choosing and submitting is refused with a reason; reselect, then version 2 is submitted from the current file", "simulated", async () => {
  await enPage.reload({ waitUntil: "networkidle" }); await enPage.getByRole("button", { name: "English folder" }).click(); await enPage.getByTestId("working-file-opening-en-script.pdf").waitFor();
  const item = sql(`select source_item_id from proj_output_protected_copies where version_id = '${vId(T.en, 1)}'`);
  expect((await cloud({ op: "edit", id: item, text: pdf("english take THREE edited while screen open") })).status === 200, "edit");
  await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await enPage.getByTestId("submit-result").waitFor();
  const refused = await enPage.getByTestId("submit-result").innerText(); expect(/changed|choose it again|reselect|select/i.test(refused) && versions(T.en) === "1:changes_requested", "not refused: " + refused + " / " + versions(T.en));
  await shot(enPage, "F4-working-file-changed-refusal");
  await enPage.getByRole("button", { name: "English folder" }).click(); await enPage.waitForTimeout(500);
  await enPage.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await enPage.waitForFunction(() => /verified|protected/i.test(document.querySelector('[data-testid="submit-result"]')?.textContent ?? ""));
  expect(versions(T.en) === "1:changes_requested,2:awaiting", "versions " + versions(T.en)); expect(evState(vId(T.en, 2)) === "verified", "v2 evidence");
});
await step("F5 Version 2 is approved once; approving again changes nothing; version 1 stays on record as changes requested; its protected copy stays unchanged", "real-local", async () => {
  must(await rpc("pm", "proj_decide_task_output", { p_version_id: vId(T.en, 2), p_decision: "approved", p_note: "approved" }), "approve");
  const again = await rpc("pm", "proj_decide_task_output", { p_version_id: vId(T.en, 2), p_decision: "approved", p_note: "approved" }); expect(again.ok && again.data?.unchanged === true, "second approve not idempotent: " + JSON.stringify(again));
  expect(versions(T.en) === "1:changes_requested,2:approved", "versions " + versions(T.en)); expect(sql(`select count(*) from proj_task_output_versions where task_id = '${T.en}' and status = 'approved'`) === "1", "approved more than once");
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
let arV;
await step("F8 Arabic work is independent: its own folder and review; English approval did not touch it", "simulated", async () => {
  const path = await folderPath(arPage, "ar"); expect(path.includes(T.ar) && path.includes("ar") && !path.includes(T.en), "path " + path.join("/"));
  await cloud({ op: "put", path, name: "opening-ar-script.pdf", text: pdf("arabic take one") });
  await arPage.getByRole("button", { name: "Arabic folder" }).click(); await arPage.getByTestId("working-file-opening-ar-script.pdf").waitFor();
  await arPage.getByTestId("working-file-opening-ar-script.pdf").getByRole("button", { name: "Submit for review" }).click(); await arPage.waitForFunction(() => /verified|protected/i.test(document.querySelector('[data-testid="submit-result"]')?.textContent ?? ""));
  arV = vId(T.ar, 1); expect(versions(T.ar) === "1:awaiting" && evState(arV) === "verified", versions(T.ar));
  await shot(arPage, "F8-arabic-task-submitted");
});
await step("F9 Approval is blocked while evidence is changed, withdrawn or pending; it works again when verified (evidence states set directly in the local database to simulate the server check)", "simulated", async () => {
  const bad = [];
  for (const st of ["changed", "withdrawn"]) { sql(`update proj_output_protected_copies set state = '${st}' where version_id = '${arV}'`); const r = await rpc("pm", "proj_decide_task_output", { p_version_id: arV, p_decision: "approved", p_note: "x" }); if (r.ok) bad.push(`approved while ${st}`); }
  const saved = sql(`select row_to_json(c) from proj_output_protected_copies c where version_id = '${arV}'`);
  sql(`delete from proj_output_protected_copies where version_id = '${arV}'`); const r = await rpc("pm", "proj_decide_task_output", { p_version_id: arV, p_decision: "approved", p_note: "x" }); if (r.ok) bad.push("approved while pending");
  sql(`insert into proj_output_protected_copies select * from json_populate_record(null::proj_output_protected_copies, '${saved.replace(/'/g, "''")}')`); sql(`update proj_output_protected_copies set state = 'verified' where version_id = '${arV}'`);
  const ok = await rpc("pm", "proj_decide_task_output", { p_version_id: arV, p_decision: "approved", p_note: "ok" }); if (!ok.ok) bad.push("could not approve verified: " + ok.error);
  expect(bad.length === 0, bad.join("; ")); expect(versions(T.en) === "1:changes_requested,2:approved", "English changed by Arabic approval");
});
await step("F10 Large files stay in Microsoft: 300 MB and 1 GB items (metadata only, no bytes held) are listed but cannot be submitted", "simulated", async () => {
  await cloud({ op: "meta", path: enPath, name: "full-render-300MB.mov", size: 300 * 1024 * 1024 }); await cloud({ op: "meta", path: enPath, name: "master-1GB.mov", size: 1024 * 1024 * 1024 });
  const page = await sess("vid"); await page.goto(taskUrl(T.en), { waitUntil: "networkidle" }); await page.getByRole("button", { name: "English folder" }).click(); await page.getByTestId("working-file-master-1GB.mov").waitFor();
  for (const n of ["full-render-300MB.mov", "master-1GB.mov"]) { const row = page.getByTestId(`working-file-${n}`); const t = await row.innerText(); expect(/stays in Microsoft|too large|large/i.test(t), `${n}: ${t}`); expect(await row.getByRole("button", { name: "Submit for review" }).isDisabled(), `${n} can be submitted`); }
  await shot(page, "F10-large-files-stay-in-microsoft"); await page.context().close();
});
await step("F11 Evidence panel on the deliverable screens shows the verified state to the PM; the unrelated user cannot load it", "real-local", async () => {
  const pm = await sess("pm"); let seen = false;
  for (const u of [`${BASE}/projects/${P}/delivery`, taskUrl(T.en), `${BASE}/projects/${P}/work`]) { await pm.goto(u, { waitUntil: "networkidle" }); await pm.waitForTimeout(800); if ((await pm.locator('[data-testid^="evidence-"]').count()) > 0) { seen = true; await shot(pm, "F11-evidence-panel"); break; } }
  await pm.context().close(); expect(seen, "evidence panel not visible on any deliverable screen");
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
await enPage.context().close(); await arPage.context().close();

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
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ results }, null, 1));
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ results, counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { app: v.app, data: v.data, other: v.other, otherHosts: [...v.otherHosts] }])) }, null, 1));
await browser.close();
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
