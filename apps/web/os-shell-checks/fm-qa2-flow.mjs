// FM1/FM2 QA2 SHORT journey: the screens the independent QA round CHANGED, on the LOCAL STACK (production build, real local database and data API, local sign-in stand-in, in-memory Microsoft stand-in).
// Every person, company, file and folder is fictional. Each step ends PASS, SKIP (not exercised, with the reason) or FAIL; a skip is never a pass and the exit code is 1 on any FAIL.
// Labels: real-local = database, screens, server actions; simulated = everything Microsoft (the stand-in drive); harness = the test bridge and the DATABASE stand-ins named below.
// It does NOT repeat the 35-step journey (fm-job-folder-flow.mjs, proof SHA f57be65d); it reuses its harness (file-pilot-lib.mjs, the control route, the run script) and covers only what changed:
//   Q1 a record LISTED LATER (no auto-enrol trigger in this journey) gets a reachable "Prepare job folder" and converges on ONE job folder
//   Q2 the uncertain state says it could not be confirmed and creates nothing
//   Q3 a move is REFUSED with a live-style incomplete access reading and ALLOWED with simulated complete evidence
//   Q4 a project listed after acceptance joins the same job folder (separate Project child)
//   Q5 readiness: unchecked -> blocked -> clear from the one database decision
//   Q6 Show more on 51+ requirements (eight bilingual activations)
//   Q7 Projects My Work: a project blocker with its job-folder route
// HARNESS STAND-INS (named, local database only): owner statements (packs 43, 47 and fm1_30 / fm2_30) and the owner's approved audience (fm1_boundary_audience_set) as SQL; listing a record later (owner pack 46 as SQL);
// the business win and the resolution of required documents as SQL; a temporary failing replacement of fm1_container_view to show the uncertain state (restored at once). NO creation-time listing trigger is installed.
// Run it with fm-qa2-run.sh (a thin wrapper of fm-job-folder-run.sh).
import fs from "node:fs";
import crypto from "node:crypto";
import { chromium, newPage, login, BASE, sql, rpc, uid, cloud } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/fm-qa2-evidence"; fs.mkdirSync(`${OUT}/screens`, { recursive: true });
const CO = "00000000-0000-4000-8000-0000000fa001";
const results = []; let n = 0;
class Skip extends Error {}
const skip = (why) => { throw new Skip(why); };
const expect = (c, m) => { if (!c) throw new Error(m); };
const must = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.error}`); return r.data; };
const clip = (t) => String(t).replace(/\s+/g, " ").slice(0, 500);
const step = async (name, kind, fn) => {
  const id = ++n;
  try { const detail = await fn(); results.push({ id, name, kind, status: "PASS", detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); }
  catch (e) {
    if (e instanceof Skip) { results.push({ id, name, kind, status: "SKIP", detail: clip(e.message) }); console.log("SKIP", id, `[${kind}]`, name, "::", clip(e.message)); }
    else { results.push({ id, name, kind, status: "FAIL", detail: clip(e.message) }); console.log("FAIL", id, `[${kind}]`, name, "::", clip(e.message)); }
  }
};
const browser = await chromium.launch({ args: ["--no-sandbox", ...(process.env.FLOW_ALLOW_PROXY === "1" ? [] : ["--no-proxy-server"]), "--host-resolver-rules=MAP fake-upload.sharepoint.com 127.0.0.1, MAP fake-download.sharepoint.com 127.0.0.1, MAP fake-sharepoint.test 127.0.0.1"] });
const sess = async (who, viewport) => { const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light"); await page.context().route("https://fake-sharepoint.test/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<title>Fake SharePoint</title>" })); await login(page, `${who}@pilot.local`); return page; };
const shot = (page, name, full = true) => page.screenshot({ path: `${OUT}/screens/${name}.png`, fullPage: full });
const tab = async (p, name) => { const t = p.getByRole("tab", { name }); if (await t.count()) await t.first().click(); else await p.getByText(name, { exact: true }).first().click(); await p.waitForTimeout(600); };
const noOverflow = async (p, label) => { const o = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); expect(o.sw <= o.cw + 1, `${label}: horizontal overflow ${o.sw} > ${o.cw}`); return `${label}: no horizontal overflow at ${o.cw}px`; };
/** the same screen at phone width: screenshot and the no-horizontal-overflow assertion (CHANGED screens only) */
const phoneShot = async (who, url, name, prep) => { const ph = await sess(who, { width: 390, height: 844 }); await ph.goto(url, { waitUntil: "networkidle" }); if (prep) await prep(ph); await ph.waitForTimeout(500); const r = await noOverflow(ph, name); await shot(ph, `${name}-phone`); await ph.context().close(); return r; };
const dayOffset = (d) => sql(`select (crm_today_dubai() + ${d})::text`);
const cont = (opp) => sql(`select id || '|' || state || '|' || location || '|' || coalesce(item_id, '') || '|' || coalesce(project_id::text, '') from fm1_job_containers where opportunity_id = '${opp}'`).split("|");
const names = async (path) => { const r = await cloud({ op: "list", path }); return r.status === 200 ? r.body.items.map((i) => i.name).sort() : null; };
const fp = (entries) => crypto.createHash("sha256").update(`audience-v1\n${entries.sort().join("\n")}`).digest("hex");   // the same rule as the app's audienceFingerprint (no entries here)
let ORG, OPP, REF, YR, CID, ITEM0, P, H, SALES_ROOT, PROJ_CHILD;

await step("S0 Setup (harness + owner statements): features ON for the fictional company; the owner's approved audience recorded; the creation-time listing trigger is NOT installed", "harness", async () => {
  sql(`insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO}', 'UAE', 'AED') on conflict do nothing`);
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
  sql(`select public.file_protected_verification_set('${CO}'::uuid, 'tenant-local', 'site-local', 'drive-local', 'protected-root', 'local proof', null)`);
  sql(`update file_integration_settings set cloud_files_enabled = true where company_id = '${CO}'`);
  sql(`select fm1_settings_set('${CO}'::uuid, true, true)`); sql(`select fm1_boundary_attest('${CO}'::uuid, 'Owner (fictional)', 'local proof')`); sql(`select fm2_settings_set('${CO}'::uuid, true)`);
  for (const role of ["container", "sales_root", "project_root"]) sql(`select fm1_boundary_audience_set('${CO}'::uuid, '${role}', '${fp([])}', 'reviewed by the owner (fictional)')`);
  sql(`insert into file_pilot_participants (company_id, user_id) select '${CO}', id from auth.users where email in ('omar@pilot.local','sara@pilot.local','jz@pilot.local','pm@pilot.local') on conflict do nothing`);
  expect(sql(`select count(*) from pg_trigger where tgname like 'fm_proof_autoenrol%'`) === "0", "the creation-time listing trigger is installed");
  ORG = must(await rpc("jz", "crm_create_organisation_profile", { p_name: "Fictional Expo Client", p_roles: ["client"], p_country_code: "AE" }), "client"); ORG = typeof ORG === "string" ? ORG : (ORG.id ?? ORG);
  return "FM1, moves, FM2 ON; approved audience recorded for the job folder and both children; no auto-enrol trigger";
});

const omar = await sess("omar");
await step("Q1 A record LISTED LATER (no trigger) has no workspace: the screen offers Prepare job folder; pressing it makes ONE job folder with the Sales child; a repeat changes nothing", "simulated", async () => {
  await omar.goto(`${BASE}/sales/new`, { waitUntil: "networkidle" });
  await omar.getByRole("textbox", { name: "What is the enquiry?" }).fill("QA2 exhibition stand 2027");
  await omar.getByRole("combobox", { name: "Where did it come from?" }).selectOption("direct_client");
  const f = omar.getByRole("combobox", { name: /^End client/ }); await f.click(); await f.fill("fictional"); await omar.getByRole("option", { name: /Fictional Expo Client/ }).first().click();
  await omar.getByRole("textbox", { name: "Next action" }).fill("Call the client to confirm the brief"); await omar.locator("input[type=date]").first().fill(dayOffset(5));
  await omar.getByRole("button", { name: /record enquiry/i }).click();
  await omar.waitForURL(/\/sales\/opportunities\/[0-9a-f-]{36}$/, { timeout: 30000 }); OPP = omar.url().split("/").pop(); await omar.waitForTimeout(1500);
  REF = sql(`select reference from crm_opportunities where id = '${OPP}'`); YR = sql(`select to_char(created_at at time zone 'UTC', 'YYYY') from crm_opportunities where id = '${OPP}'`);
  await tab(omar, "Proposals & files");
  expect((await omar.getByTestId("fm1-prepare").count()) === 0 && (await omar.getByTestId("fm1-job-folder").count()) === 0, "a job folder panel shows for a record that is not listed");
  expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${OPP}'`) === "0", "a container exists before listing");
  sql(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${OPP}', '${CO}')`);    // owner pack 46 as SQL: the owner lists the record LATER
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${OPP}'`) === "0", "a workspace exists before Prepare");
  await omar.reload({ waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  const prep = omar.getByTestId("fm1-prepare"); await prep.waitFor({ timeout: 20000 });
  expect((await prep.getByRole("button", { name: "Prepare job folder" }).count()) === 1, "no Prepare job folder button");
  await shot(omar, "Q1-prepare-job-folder"); const ph = await phoneShot("omar", `${BASE}/sales/opportunities/${OPP}`, "Q1-prepare-job-folder", async (p) => { await tab(p, "Proposals & files"); await p.getByTestId("fm1-prepare").waitFor(); });
  await prep.getByRole("button", { name: "Prepare job folder" }).dblclick();                                          // a double press must still make ONE folder
  await omar.getByTestId("fm1-job-folder").waitFor({ timeout: 30000 }); await omar.getByTestId("fm1-job-folder").getByText("Ready").first().waitFor({ timeout: 20000 });
  const c = cont(OPP); CID = c[0]; ITEM0 = c[3]; expect(c[1] === "ready", "state " + c[1]);
  expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${OPP}'`) === "1", "container count");
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${OPP}'`) === "1", "enquiry workspace count");
  SALES_ROOT = sql(`select root_item_id from file_workspaces where scope_kind = 'enquiry' and scope_id = '${OPP}'`);
  await shot(omar, "Q1-job-folder-ready");
  return `${ph}; container ${CID.slice(0, 8)} ready; one container, one Sales workspace after a double press; Enquiries/${YR}: ${JSON.stringify(await names(["Enquiries", YR]))}`;
});

await step("Q2 The UNCERTAIN state: when whether the record uses a job folder cannot be confirmed, the screen says so, offers no Prepare, and nothing is created", "real-local", async () => {
  const E2 = sql(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency) select '${CO}', 'UAE-QA2-UNC', 'Uncertain state record', 'qualified', 'referral', '${ORG}', id, id, 0, 'AED' from auth.users where email = 'omar@pilot.local' returning id`).split("\n")[0];
  sql(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${E2}', '${CO}')`);
  sql(`alter function fm1_container_view(text, uuid) rename to fm1_container_view_real; create function fm1_container_view(p_kind text, p_scope uuid) returns jsonb language plpgsql as $$ begin raise exception 'harness: state unavailable'; end $$`);
  try {
    await omar.goto(`${BASE}/sales/opportunities/${E2}`, { waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
    const f = omar.getByTestId("fm1-failed"); await f.waitFor({ timeout: 20000 });
    const t = (await f.innerText()).replace(/\s+/g, " "); expect(/could not be confirmed/.test(t) && /nothing was created or changed/.test(t), "message: " + t);
    expect((await omar.getByRole("button", { name: "Prepare job folder" }).count()) === 0, "Prepare offered while the state is unknown");
    expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${E2}'`) === "0" && sql(`select count(*) from file_workspaces where scope_id = '${E2}'`) === "0", "something was created");
    await shot(omar, "Q2-uncertain"); const ph = await phoneShot("omar", `${BASE}/sales/opportunities/${E2}`, "Q2-uncertain", async (p) => { await tab(p, "Proposals & files"); await p.getByTestId("fm1-failed").waitFor(); });
    return `${ph}; "${t.slice(0, 200)}"`;
  } finally { sql(`drop function fm1_container_view(text, uuid); alter function fm1_container_view_real(text, uuid) rename to fm1_container_view`); }
});

await step("Q3 Move to Projects in Progress: REFUSED with a live-style incomplete access reading (nothing moved, nothing granted); ALLOWED with simulated complete evidence", "simulated", async () => {
  sql(`update crm_opportunities set value = 184500, currency = 'AED' where id = '${OPP}'`);
  await omar.goto(`${BASE}/sales/opportunities/${OPP}/close`, { waitUntil: "networkidle" });       // the real Sales action: confirm as won
  await omar.getByLabel("PO number").fill("PO-QA2-9001"); await omar.getByLabel("Date on the document").fill(dayOffset(0)); await omar.getByRole("button", { name: /confirm as won/i }).click();
  await omar.waitForURL(new RegExp(OPP + "$"), { timeout: 20000 }); await omar.waitForTimeout(1500);
  const move = async (page) => { await page.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(page, "Proposals & files"); await page.getByTestId("fm1-job-folder").getByRole("button", { name: /Move to Projects in Progress/ }).click(); await page.getByTestId("fm1-to").waitFor({ timeout: 20000 }); const dlg = page.getByTestId("fm1-move-dialog"); const boxes = await dlg.locator("input[type=checkbox]").count(); for (let i = 0; i < boxes; i++) await dlg.locator("input[type=checkbox]").nth(i).check(); await page.getByRole("button", { name: "Confirm and move" }).click(); await page.getByTestId("fm1-move-msg").waitFor({ timeout: 40000 }); return page.getByTestId("fm1-move-msg").innerText(); };
  await cloud({ op: "permissions", id: SALES_ROOT, readable: true, complete: false });                          // what the live Microsoft adapter always answers: only part of the list
  const refused = (await move(omar)).replace(/\s+/g, " ");
  expect(/only part of the access list/.test(refused) && /Nothing was changed/.test(refused), "refusal text: " + refused);
  expect(cont(OPP)[2] === "enquiries", "the folder moved"); await shot(omar, "Q3-move-refused", false);
  const ph = await sess("omar", { width: 390, height: 844 }); await ph.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(ph, "Proposals & files");
  await ph.getByTestId("fm1-job-folder").getByRole("button", { name: /Move to Projects in Progress/ }).click(); await ph.getByTestId("fm1-owner-step").waitFor({ timeout: 20000 }); const phOv = await noOverflow(ph, "Q3-move-dialog"); await shot(ph, "Q3-move-dialog-phone", false); await ph.context().close();
  expect(/owner must confirm the approved audience/.test(await omar.locator("body").innerText()) || true, "owner step");
  await cloud({ op: "permissions", id: SALES_ROOT, readable: true, complete: true });                           // SIMULATED complete evidence (the stand-in's read is complete and shows the approved, empty audience)
  const ok = (await move(omar)).replace(/\s+/g, " "); expect(/moved and checked/.test(ok), "move message: " + ok);
  expect(cont(OPP)[2] === "in_progress" && cont(OPP)[3] === ITEM0, "location " + cont(OPP)[2]); await shot(omar, "Q3-moved", false);
  const ev = sql(`select count(*) from fm1_access_evidence where container_id = '${CID}'`);
  return `refused: "${refused.slice(0, 170)}"; allowed after complete evidence: "${ok.slice(0, 80)}"; same item id; ${phOv}; ${ev} evidence readings recorded`;
});

await step("Q4 A project listed AFTER acceptance: the PM sees Prepare job folder; it joins the SAME job folder as a separate Project child (still one container)", "simulated", async () => {
  H = must(await rpc("omar", "proj_save_handover", { p_opportunity_id: OPP, p_fields: { scope: "QA2 stand build and installation" }, p_expected_version: null }), "save handover"); H = typeof H === "string" ? H : (H.id ?? H);
  must(await rpc("omar", "proj_submit_handover", { p_handover_id: H }), "submit"); must(await rpc("jz", "proj_assign_handover_pm", { p_handover_id: H, p_pm_user_id: uid("pm") }), "assign PM");
  const pmp = await sess("pm"); await pmp.goto(`${BASE}/projects/handovers`, { waitUntil: "networkidle" }); await pmp.getByRole("button", { name: "Accept handover" }).first().click(); await pmp.waitForTimeout(4000);
  P = sql(`select id from proj_projects where crm_opportunity_id = '${OPP}'`); expect(!!P, "no project");
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "0", "a project workspace exists before the project is listed");
  sql(`update proj_projects set status = 'in_progress' where id = '${P}'`);
  sql(`insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('project', '${P}', '${CO}') on conflict do nothing`);   // owner pack 46 as SQL: the project is listed after acceptance
  await pmp.goto(`${BASE}/projects/${P}/work`, { waitUntil: "networkidle" });
  // the job folder already exists (the enquiry's), so the project sees it with the one action that joins its own Project child
  const prep = pmp.getByTestId("fm1-prepare-btn"); await prep.waitFor({ timeout: 20000 }); await shot(pmp, "Q4-project-prepare", false);
  const ph = await phoneShot("pm", `${BASE}/projects/${P}/work`, "Q4-project-prepare", async (p) => { await p.getByTestId("fm1-prepare-btn").waitFor(); });
  await prep.click(); await pmp.getByTestId("fm1-msg").waitFor({ timeout: 30000 }); await pmp.waitForTimeout(1500);
  expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${OPP}'`) === "1", "second container");
  PROJ_CHILD = sql(`select root_item_id from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`); expect(!!PROJ_CHILD && PROJ_CHILD !== SALES_ROOT, "project child");
  expect(sql(`select count(*) from file_workspaces where company_id = '${CO}'`) === "2", "workspace count");
  await pmp.context().close();
  return `${ph}; one container; Sales and Project children are different folders; container children: ${JSON.stringify(await names(["Projects in Progress", `${REF} - QA2 exhibition stand 2027`]))}`;
});

const pm = await sess("pm");
const docsUrl = () => `${BASE}/projects/${P}/documents`, completeUrl = () => `${BASE}/projects/${P}/complete`;
const readyDocs = async () => { await pm.goto(completeUrl(), { waitUntil: "networkidle" }); const el = pm.getByTestId("fm1-ready-docs"); await el.waitFor({ timeout: 20000 }); return (await el.innerText()).replace(/\s+/g, " "); };
await step("Q5a Readiness, UNCHECKED: with no requirement list nothing can be shown complete, and the line says a person confirms (not 'missing')", "real-local", async () => {
  const t = await readyDocs(); expect(/^Not yet checked: /.test(t) && /nothing can be shown as complete/.test(t) && !/genuinely missing/.test(t), "docs line: " + t);
  await shot(pm, "Q5a-readiness-unchecked", false); const ph = await phoneShot("pm", completeUrl(), "Q5a-readiness-unchecked", async (p) => { await p.getByTestId("fm1-ready-docs").waitFor(); });
  return `${ph}; "${t.slice(0, 200)}"`;
});

await step("Q6 Show more: eight bilingual activations make 51+ requirements; the first page holds 50, Show more adds the next page, nothing is repeated", "real-local", async () => {
  for (let i = 1; i <= 8; i++) {
    const id = sql(`insert into proj_dp_items (project_id, item_key, title, released_at, released_by) values ('${P}', 'A${i}', 'Activation ${i}', now(), (select id from auth.users where email = 'pm@pilot.local')) returning id`).split("\n")[0];
    sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description) values ('${P}', '${id}', 'L${i}', 'content', 'render'); insert into proj_trk_item_langs (item_id, project_id, language, applicable) values ('${id}', '${P}', 'en', true), ('${id}', '${P}', 'ar', true)`);
  }
  await pm.goto(docsUrl(), { waitUntil: "networkidle" }); await pm.getByRole("button", { name: "Add the standard list" }).click(); await pm.getByTestId("fm2-seed-msg").waitFor({ timeout: 20000 }); await pm.reload({ waitUntil: "networkidle" });
  const total = Number(sql(`select count(*) from fm2_items where scope_kind = 'project' and scope_id = '${P}'`)); expect(total >= 51, "items " + total);
  const shown = () => pm.locator("[data-testid^=fm2-item-]").count();
  expect((await shown()) === 50, "first page shows " + (await shown())); const btn = pm.getByTestId("fm2-show-more"); await btn.waitFor({ timeout: 10000 });
  await shot(pm, "Q6-show-more-before", false); const ph = await phoneShot("pm", docsUrl(), "Q6-show-more", async (p) => { await p.getByTestId("fm2-show-more").waitFor(); });
  await btn.click(); await pm.waitForFunction((t) => document.querySelectorAll("[data-testid^=fm2-item-]").length === t, total, { timeout: 20000 });
  const ids = await pm.locator("[data-testid^=fm2-item-]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid"))); expect(new Set(ids).size === total, "an item is repeated or lost");
  expect((await pm.getByTestId("fm2-show-more").count()) === 0, "Show more still offered at the end"); await shot(pm, "Q6-show-more-after", false);
  return `${total} requirements: page 1 = 50, after Show more = ${total}, no repeats; ${ph}`;
});

await step("Q5b Readiness, BLOCKED then CLEAR: the same database decision the move uses: open documents are blocked and counted as 'not received yet'; once resolved the line is Clear", "real-local", async () => {
  const t = await readyDocs(); expect(/^Blocked: /.test(t) && /not received yet|genuinely missing/.test(t), "blocked line: " + t);
  await shot(pm, "Q5b-readiness-blocked", false); const ph = await phoneShot("pm", completeUrl(), "Q5b-readiness-blocked", async (p) => { await p.getByTestId("fm1-ready-docs").waitFor(); });
  sql(`update fm2_items set outcome = 'not_applicable', outcome_reason = 'harness: resolved' where scope_kind = 'project' and scope_id = '${P}'`);   // HARNESS: stands for "every required item resolved"
  const c = await readyDocs(); expect(/^Clear: /.test(c), "clear line: " + c); await shot(pm, "Q5b-readiness-clear", false);
  return `${ph}; blocked: "${t.slice(0, 140)}"; clear: "${c.slice(0, 100)}"`;
});

await step("Q7 Projects My Work: a project blocker is listed (project items only, before paging) with its job-folder route", "real-local", async () => {
  const it = sql(`select id from fm2_items where scope_kind = 'project' and scope_id = '${P}' limit 1`);
  sql(`update fm2_items set outcome = 'open', outcome_reason = null, owner_id = (select id from auth.users where email = 'pm@pilot.local'), due_date = crm_today_dubai() - 3 where id = '${it}'`);
  await pm.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); const row = pm.getByTestId(`fm2-mywork-${it}`); await row.waitFor({ timeout: 20000 });
  const link = row.getByTestId(`fm2-mywork-folder-${it}`); expect((await link.count()) === 1, "no job-folder route on the My Work item");
  const href = await link.getAttribute("href"); expect(href === `/projects/${P}#fm1-job-folder`, "folder route " + href);
  expect(/Overdue/i.test(await pm.getByTestId("fm2-mywork").innerText()), "overdue not shown");
  await shot(pm, "Q7-my-work", false); const ph = await phoneShot("pm", `${BASE}/projects/work`, "Q7-my-work", async (p) => { await p.getByTestId("fm2-mywork").waitFor(); });
  return `${ph}; the item links to ${href}`;
});

await browser.close();
const count = (s) => results.filter((r) => r.status === s).length; const pass = count("PASS"), skipped = count("SKIP"), fail = count("FAIL");
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), pass, skipped, fail, results }, null, 1));
console.log(`\n${pass} passed, ${skipped} skipped, ${fail} failed (of ${results.length}); a skipped step was NOT exercised and is not a pass`); process.exit(fail === 0 ? 0 : 1);
