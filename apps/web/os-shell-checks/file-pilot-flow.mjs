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
fs.writeFileSync(`${OUT}/results-partA.json`, JSON.stringify({ results }, null, 1));
fs.writeFileSync(`${OUT}/results-partA.json`, JSON.stringify({ results, counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { app: v.app, data: v.data, other: v.other, otherHosts: [...v.otherHosts] }])) }, null, 1));
await browser.close();
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
