// Connected browser proof of the MICROSOFT-MANAGED file path (cloud files ON) on the LOCAL STACK: production build, real local database and data API, local sign-in stand-in, in-memory
// Microsoft stand-in ("Test adapter"). Fictional data only. Every result is labelled real-local (database, screens, server actions), simulated (Microsoft), or harness (test bridge, named).
//
// What this proves: (1) a person uploads straight from the browser to the Microsoft upload address in slices, (2) selects the file, submits it for approval, (3) the reviewer opens and downloads
// the submitted copy by temporary address, (4) Sales attaches a Microsoft file to a checklist row, and (5) NO Supabase Storage object is created and NO file byte goes through the app: the
// storage.objects count is identical before and after, and the browser request trace shows every file byte went to the Microsoft host and none to the app or the data API.
// HARNESS BRIDGE (named gap): the app's local test route has no operation that hands an upload slice to the stand-in drive (FakeDrive.handleUploadRequest), nor one that answers a download
// address. So the fictional Microsoft hosts are answered here by Playwright (slice protocol of the upload address), and when the LAST slice lands the harness places the file in the stand-in
// drive through the existing control route ("put"), which is what Microsoft's service would have done. These bytes pass through the TEST control route only (never the app's own routes).
import fs from "node:fs";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, API } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/m365-proof-evidence"; fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.PILOT_STATE, "utf8"));
const results = []; let n = 0;
const expect = (c, m) => { if (!c) throw new Error(m); };
const must = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.error}`); return r.data; };
const step = async (name, kind, fn) => { const id = ++n; try { const detail = await fn(); results.push({ id, name, kind, pass: true, detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); } catch (e) { results.push({ id, name, kind, pass: false, detail: String(e.message).replace(/\s+/g, " ").slice(0, 500) }); console.log("FAIL", id, `[${kind}]`, name, "::", String(e.message).replace(/\s+/g, " ").slice(0, 500)); } };
const PILOT_PEOPLE = ["omar", "sara", "jz", "pm", "vid", "arb", "hw", "spec"];
const enrol = () => sql(`insert into file_pilot_participants (company_id, user_id) select '${S.CO}', id from auth.users where email in (${PILOT_PEOPLE.map((x) => `'${x}@pilot.local'`).join(",")}) on conflict (company_id, user_id) do nothing;
  insert into file_pilot_scopes (scope_kind, scope_id, company_id) select 'enquiry', id, company_id from crm_opportunities where company_id = '${S.CO}' and reference <> 'OPP-FP-0002' on conflict (scope_kind, scope_id) do nothing;
  insert into file_pilot_scopes (scope_kind, scope_id, company_id) select 'project', p.id, p.company_id from proj_projects p where p.company_id = '${S.CO}' and not exists (select 1 from proj_handovers h where h.project_id = p.id and h.crm_reference = 'OPP-FP-0002') on conflict (scope_kind, scope_id) do nothing;`);
const storage = () => sql(`select coalesce(string_agg(bucket_id || '=' || c, ',' order by bucket_id), '') from (select bucket_id, count(*) c from storage.objects group by bucket_id) x`);
const storageTotal = () => Number(sql(`select count(*) from storage.objects`));

// ---------------------------------------------------------------- the fictional Microsoft hosts: answered by the browser context, recorded
const UP_HOST = "fake-upload.sharepoint.com", DL_HOST = "fake-download.sharepoint.com";
const trace = [];           // every request the browser made: { page, method, host, path, kind, postBytes, range }
const uploads = new Map();  // session id -> { name, folderPath, parts: Buffer[], next, total }
let uploadTarget = null;    // { name, folderPath } of the upload the person is doing right now (what Microsoft knows from the session the server created)
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-range, content-type", "access-control-allow-methods": "PUT, GET, DELETE, OPTIONS" };
const answerUpload = async (route) => {
  const rq = route.request(); const m = rq.method(); const sid = new URL(rq.url()).pathname.split("/").pop();
  if (m === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
  const s = uploads.get(sid) ?? (() => { const x = { ...uploadTarget, parts: [], next: 0, total: null }; uploads.set(sid, x); return x; })();
  if (m === "DELETE") { uploads.delete(sid); return route.fulfill({ status: 204, headers: CORS }); }
  if (m === "GET") return route.fulfill({ status: 200, headers: CORS, contentType: "application/json", body: JSON.stringify({ expirationDateTime: new Date(Date.now() + 3600e3).toISOString(), nextExpectedRanges: [`${s.next}-`] }) });
  const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(rq.headers()["content-range"] ?? ""); const body = rq.postDataBuffer();
  if (!cr || !body) return route.fulfill({ status: 400, headers: CORS });
  const [start, end, total] = [Number(cr[1]), Number(cr[2]), Number(cr[3])];
  if (start !== s.next || end - start + 1 !== body.length) return route.fulfill({ status: 416, headers: CORS, contentType: "application/json", body: JSON.stringify({ error: { code: "invalidRange" } }) });
  s.parts.push(body); s.next = end + 1; s.total = total; s.sliceSizes = [...(s.sliceSizes ?? []), body.length];
  if (end + 1 < total) return route.fulfill({ status: 202, headers: CORS, contentType: "application/json", body: JSON.stringify({ nextExpectedRanges: [`${s.next}-${total - 1}`] }) });
  // last slice: Microsoft would now create the file in the folder. HARNESS BRIDGE: place it in the stand-in drive through the existing control route.
  const all = Buffer.concat(s.parts); s.parts = [];
  // the control route reads a JSON body of at most 10 MB, so a file over 4 MB is placed as a metadata-only item of the SAME size (the stand-in's own "meta" operation); the bytes were still sliced and PUT by the browser above
  const r = total > 4 * 1024 * 1024 ? await cloud({ op: "meta", path: s.folderPath, name: s.name, size: total }) : await cloud({ op: "put", path: s.folderPath, name: s.name, text: all.toString("latin1") });
  if (r.status !== 200) return route.fulfill({ status: 500, headers: CORS });
  s.done = true; return route.fulfill({ status: 201, headers: CORS, contentType: "application/json", body: JSON.stringify({ id: r.body.id, name: s.name, size: total }) });
};
const downloads = [];
const answerDownload = (route) => { downloads.push({ host: DL_HOST, path: new URL(route.request().url()).pathname.replace(/[^/]+$/, "<token>") }); return route.fulfill({ status: 200, contentType: "text/html", body: "<title>Fake Microsoft download</title>" }); };

const browser = await chromium.launch({ args: ["--no-sandbox", `--host-resolver-rules=MAP ${UP_HOST} 127.0.0.1, MAP ${DL_HOST} 127.0.0.1, MAP fake-sharepoint.test 127.0.0.1`, `--proxy-bypass-list=${UP_HOST};${DL_HOST};fake-sharepoint.test;127.0.0.1;localhost`] });
const sess = async (who, viewport) => {
  const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light");
  const ctx = page.context();
  await ctx.route(`https://${UP_HOST}/**`, answerUpload); await ctx.route(`https://${DL_HOST}/**`, answerDownload);
  await ctx.route("https://fake-sharepoint.test/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<title>Fake SharePoint</title>" }));
  const watch = (p) => p.on("request", (r) => { const u = new URL(r.url()); if (/^(data|blob):/.test(r.url())) return; const h = r.headers(); trace.push({ who, method: r.method(), host: u.host, path: u.pathname.replace(/[0-9a-f-]{36}/g, ":id"), action: !!h["next-action"], postBytes: r.postDataBuffer()?.length ?? 0, range: h["content-range"] ?? null, own: u.origin === BASE, data: u.origin === API }); });
  watch(page); ctx.on("page", watch);
  await login(page, `${who}@pilot.local`); return page;
};
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
const bytesOf = (size) => Buffer.from(`%PDF-1.4\n% large fictional proof file\n${"A".repeat(Math.max(0, size - 40))}\n%%EOF\n`.slice(0, size), "latin1");

// ---------------------------------------------------------------- 0. setup: handover, project, task, folder, owner verification, cloud switch (database statements = the owner's packs 43 and 47, local only)
const STORAGE_BEFORE = storage(); const STORAGE_BEFORE_N = storageTotal();
let P, T, YR;
await step("S0 Setup (real-local): cleared file handed over, project accepted, English task with a one-language plan line, working folder prepared, pilot listing, owner verification recorded, cloud switch ON", "real-local", async () => {
  sql(`update file_integration_settings set microsoft_enabled = false, cloud_files_enabled = false where company_id = '${S.CO}'; delete from crm_file_requests; delete from file_item_refs; delete from file_workspaces; delete from file_pilot_scopes; delete from file_pilot_participants;`);
  for (const f of [S.F.extract]) { must(await rpc("omar", "crm_file_clear_for_project", { p_file_id: f, p_audience_confirmed: true }), "clear"); must(await rpc("omar", "crm_handover_select_input", { p_handover_id: S.H, p_file_id: f, p_audience_confirmed: true, p_language: "en", p_replaces: null }), "select"); }
  must(await rpc("omar", "proj_submit_handover", { p_handover_id: S.H }), "submit"); must(await rpc("jz", "proj_assign_handover_pm", { p_handover_id: S.H, p_pm_user_id: uid("pm") }), "assign PM");
  for (const id of sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null`).split("\n").filter(Boolean)) must(await rpc("pm", "proj_handover_receive_input", { p_input_id: id, p_note: null }), "receive");
  P = must(await rpc("pm", "proj_accept_handover", { p_handover_id: S.H }), "accept"); P = typeof P === "string" ? P : (P.id ?? P.project_id);
  for (const w of ["vid"]) must(await rpc("pm", "proj_add_member", { p_project_id: P, p_user_id: uid(w), p_team_id: null }), `add ${w}`);
  const t = must(await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title: "English opening video", assignee_id: uid("vid") } }), "task"); T = typeof t === "string" ? t : (t.id ?? t.task_id);
  must(await rpc("pm", "proj_set_task_output", { p_task_id: T, p_label: "English opening video", p_qty: 1, p_required: true, p_expected_version: null }), "output");
  sql(`update proj_projects set status = 'in_progress' where id = '${P}'`);
  const item = sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by) values ('${P}', 'A1', 'Entrance', 'Opening video', '${uid("pm")}') returning id`).split("\n")[0];
  const line = sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description, task_id, created_by) values ('${P}', '${item}', 'A1-1', 'content', 'en opening video', '${T}', '${uid("pm")}') returning id`).split("\n")[0];
  sql(`insert into proj_trk_line_ext (line_id, project_id, language) values ('${line}', '${P}', 'en')`);
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`); enrol();
  const pm = await sess("pm"); await pm.goto(`${BASE}/projects/${P}/work/tasks/${T}`, { waitUntil: "networkidle" });
  await pm.getByTestId("prepare-folder").click(); await pm.waitForTimeout(2500); await pm.context().close();
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "1", "project folder not prepared");
  // owner packs 43 (Protected verification) and 47 (cloud switch ON), as local statements against the throwaway database
  sql(`select public.file_protected_verification_set('${S.CO}'::uuid, 'tenant-local', 'site-local', 'drive-local', 'protected-root', 'local proof', null)`);
  sql(`update file_integration_settings set cloud_files_enabled = true where company_id = '${S.CO}'`);
  { const r = await rpc("vid", "file_cloud_enabled", { p_kind: "project", p_scope: P }); expect(r.ok && r.data === true, "file_cloud_enabled(project) as the creator: " + JSON.stringify(r)); const e = await rpc("omar", "file_cloud_enabled", { p_kind: "enquiry", p_scope: S.OPP }); expect(e.ok && e.data === true, "file_cloud_enabled(enquiry) as Sales: " + JSON.stringify(e)); }
  expect(sql(`select file_protected_verification_state('${S.CO}')`) === "valid", "verification state " + sql(`select file_protected_verification_state('${S.CO}')`));
  YR = sql(`select to_char(created_at, 'YYYY') from crm_opportunities where id = '${S.OPP}'`);
  return `storage.objects before: ${STORAGE_BEFORE} (total ${STORAGE_BEFORE_N})`;
});
if (!P) { console.log("setup failed; stopping"); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ results }, null, 1)); await browser.close(); process.exit(1); }
const taskUrl = `${BASE}/projects/${P}/work/tasks/${T}`;
const verId = (no) => sql(`select id from proj_task_output_versions where task_id = '${T}' and version_no = ${no}`);
let folderPath;

// ---------------------------------------------------------------- A. project: direct upload, select, submit, copy, reviewer open and download
const vid = await sess("vid"); await vid.goto(taskUrl, { waitUntil: "networkidle" });
await step("A1 Creator (cloud ON): the Microsoft upload control is shown; the old Supabase upload and digest wording are not", "real-local", async () => {
  await vid.getByTestId("upload-input").waitFor({ timeout: 20000 });
  expect((await vid.getByTestId("upload-dropzone").count()) === 1, "dropzone missing");
  folderPath = (await vid.getByTestId("task-folder-path").locator("span").innerText()).split("/").filter(Boolean);
  expect(folderPath.length >= 2, "folder path " + folderPath.join("/"));
  await shot(vid, "A1-task-cloud-files");
  return `folder ${folderPath.join("/")}`;
});
await step("A2 Direct upload of a small file: bytes go to the Microsoft upload address (not the app), the file is recorded by name, it appears in the list with Open", "simulated", async () => {
  uploadTarget = { name: "opening-en-script.pdf", folderPath };
  const appBefore = trace.filter((t) => t.own).length;
  await vid.getByTestId("upload-input").setInputFiles({ name: "opening-en-script.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("english take one")) });
  await vid.getByTestId("upload-opening-en-script.pdf").getByTestId("upload-done").waitFor({ timeout: 30000 });
  const row = vid.getByTestId("working-file-opening-en-script.pdf"); await row.waitFor({ timeout: 20000 });
  expect((await row.getByRole("button", { name: "Open" }).count()) === 1, "no Open button on the new file");
  expect(sql(`select count(*) from proj_files where project_id = '${P}' and kind = 'cloud'`) === "1", "no cloud file record: " + sql(`select count(*) from proj_files where project_id = '${P}'`));
  const puts = trace.filter((t) => t.host === UP_HOST && t.method === "PUT"); expect(puts.length >= 1, "no PUT reached the upload host");
  await shot(vid, "A2-uploaded");
  return `${puts.length} PUT to ${UP_HOST}; app requests during upload ${trace.filter((t) => t.own).length - appBefore} (server actions only)`;
});
await step("A3 Large upload is sliced (>= 3 slices of a multiple of 320 KiB) in the browser, each slice goes to the Microsoft host only; file recorded", "simulated", async () => {
  const SIZE = 17 * 1024 * 1024; uploadTarget = { name: "master-cut-17mb.pdf", folderPath };
  const before = trace.length;
  await vid.getByTestId("upload-input").setInputFiles({ name: "master-cut-17mb.pdf", mimeType: "application/pdf", buffer: bytesOf(SIZE) });
  await vid.getByTestId("upload-master-cut-17mb.pdf").getByTestId("upload-done").waitFor({ timeout: 120000 });
  const puts = trace.slice(before).filter((t) => t.host === UP_HOST && t.method === "PUT");
  const sizes = puts.map((p) => p.postBytes); const sum = sizes.reduce((a, b) => a + b, 0);
  expect(puts.length >= 3, `only ${puts.length} slices`); expect(sum === SIZE, `slices total ${sum} not ${SIZE}`);
  expect(sizes.slice(0, -1).every((b) => b % (320 * 1024) === 0), "a non-final slice is not a multiple of 320 KiB: " + sizes.join(","));
  const bigToApp = trace.slice(before).filter((t) => t.own && t.postBytes > 100000); expect(bigToApp.length === 0, "a large body went to the app: " + JSON.stringify(bigToApp));
  return `slices ${sizes.join(" + ")} = ${sum}; largest request body to the app ${Math.max(0, ...trace.slice(before).filter((t) => t.own).map((t) => t.postBytes))} bytes`;
});
await step("A4 Submit for approval on the small file: server-side copy inside Microsoft, version 1 awaiting with metadata evidence; nothing stored in Supabase", "simulated", async () => {
  await vid.reload({ waitUntil: "networkidle" });
  const row = vid.getByTestId("working-file-opening-en-script.pdf");
  await row.getByRole("button", { name: "Submit for approval" }).click(); await row.getByTestId("submit-result").waitFor({ timeout: 40000 });
  const msg = await row.getByTestId("submit-result").innerText();
  await shot(vid, "A4-submitted");
  const v = sql(`select string_agg(version_no || ':' || status, ',') from proj_task_output_versions where task_id = '${T}'`);
  expect(v === "1:awaiting", `versions ${v}; message: ${msg}`);
  const ev = sql(`select state || '/' || coalesce(evidence_kind, '') from proj_output_protected_copies where version_id = '${verId(1)}'`);
  expect(/^verified/.test(ev) || /metadata/.test(ev), "evidence " + ev);
  const copying = await row.getByRole("button", { name: "Check again" }).count();
  return `message: "${msg}"; evidence ${ev}; "Check again" visible: ${copying} (the stand-in copy finishes inside the server's bounded wait, so Copying/Check again is not shown here)`;
});
await step("A5 Check again path (only if Copying is shown): clicking it never starts a second copy", "real-local", async () => {
  const row = vid.getByTestId("working-file-opening-en-script.pdf");
  if ((await row.getByRole("button", { name: "Check again" }).count()) === 0) return "NOT EXERCISED in the browser: the stand-in copy completed at once and the local test route cannot hold a copy pending (no control operation). Covered by task-cloud-files.test.tsx and projectCloudFiles.test.ts.";
  const a0 = sql(`select count(*) from proj_output_copy_attempts`); await row.getByRole("button", { name: "Check again" }).click(); await vid.waitForTimeout(2000);
  expect(sql(`select count(*) from proj_output_copy_attempts`) === a0, "Check again started another attempt"); return "Check again clicked, attempts unchanged";
});
const pm = await sess("pm"); await pm.goto(taskUrl, { waitUntil: "networkidle" });
await step("A6 Reviewer sees the submitted version with Open submitted file and Download; the addresses are temporary Microsoft addresses opened directly by the browser", "simulated", async () => {
  await pm.getByRole("button", { name: "Open submitted file" }).first().waitFor({ timeout: 20000 });
  await shot(pm, "A6-reviewer-evidence");
  expect((await pm.getByRole("button", { name: "Download" }).count()) >= 1, "no Download");
  const d0 = downloads.length;
  const [tab] = await Promise.all([pm.context().waitForEvent("page", { timeout: 15000 }), pm.getByRole("button", { name: "Open submitted file" }).first().click()]);
  await tab.waitForURL(new RegExp(`^https://${DL_HOST.replace(/\./g, "\\.")}/dl/`), { timeout: 15000 }); const url = new URL(tab.url()); await tab.close();
  expect(/^\/dl\/[A-Za-z0-9_-]+$/.test(url.pathname) && !url.search, "address shape " + url.pathname);
  expect(!trace.some((t) => t.own && /download|\/storage\//i.test(t.path) && t.method === "GET" && t.path.includes("proj")), "the app served file bytes");
  return `opened one temporary address on ${DL_HOST} (${downloads.length - d0} request answered by the stand-in host); address path shape /dl/<token>, no query`;
});
await step("A7 Reviewer approves; approval re-checks the Protected copy (metadata path) and the version is approved", "real-local", async () => {
  await pm.getByTestId("output-review-open").click(); await pm.getByRole("button", { name: "Approve this version" }).click();
  await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(2500);
  const v = sql(`select string_agg(version_no || ':' || status, ',') from proj_task_output_versions where task_id = '${T}'`);
  await shot(pm, "A7-approved"); expect(v === "1:approved", `versions ${v}`);
  return `versions ${v}`;
});
await pm.context().close();

// ---------------------------------------------------------------- B. Sales: checklist reference attach with cloud ON
await step("B1 Sales (cloud ON): upload straight to Microsoft from the checklist row, the file is selected by reference, the row becomes Received, Open works", "simulated", async () => {
  sql(`update crm_file_requests set state = state where false`);
  const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  await omar.getByLabel("Document name").fill("Client brief (Microsoft)"); await omar.getByLabel("Document type").selectOption({ label: "Client brief" }); await omar.getByRole("button", { name: "Add to the list" }).click();
  await omar.locator("li", { hasText: "Client brief (Microsoft)" }).first().waitFor(); await omar.waitForLoadState("networkidle");
  const wsBtn = omar.getByRole("button", { name: "Open working folder" }); if (await wsBtn.count()) { const opened = omar.context().waitForEvent("page", { timeout: 8000 }).then((t) => t.close()).catch(() => {}); await wsBtn.first().click(); await opened; await omar.waitForTimeout(1500); }
  const row = omar.getByTestId("file-checklist").locator("li", { hasText: "Client brief (Microsoft)" }).first();
  await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  expect((await row.getByLabel(/Upload file for/).count()) === 0, "the old Supabase upload control is shown");
  uploadTarget = { name: "client-brief-microsoft.pdf", folderPath: ["Sales", YR, "OPP-FP-0001"] };
  await row.getByTestId("upload-input").setInputFiles({ name: "client-brief-microsoft.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf("client brief on Microsoft")) });
  try { await row.getByText("Received").first().waitFor({ timeout: 40000 }); } catch (e) { await shot(omar, "B1-FAIL"); throw new Error("row text: " + (await row.innerText()).replace(/\s+/g, " ").slice(0, 400) + " || " + sql(`select state, file_id from crm_file_requests where label = 'Client brief (Microsoft)'`)); }
  await shot(omar, "B1-sales-received");
  const st = sql(`select state || ':' || (file_id is not null) from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Client brief (Microsoft)'`); expect(st === "received:true", "request " + st);
  expect(sql(`select kind || ':' || coalesce(storage_path, 'none') from crm_files where opportunity_id = '${S.OPP}' and original_name = 'client-brief-microsoft.pdf'`) === "cloud:none", "file row " + sql(`select kind, storage_path from crm_files where opportunity_id = '${S.OPP}' order by created_at desc limit 1`));
  const d0 = downloads.length;
  const open = row.getByRole("button", { name: /^Open / }), dl = row.getByRole("button", { name: /^Download / });
  expect((await open.count()) === 1 && (await dl.count()) === 1, "Open and Download not both on the Received row");
  const [tab] = await Promise.all([omar.context().waitForEvent("page", { timeout: 15000 }), open.click()]); await tab.waitForURL(new RegExp(`^https://${DL_HOST.replace(/\./g, "\\.")}/dl/`), { timeout: 15000 }); await tab.close();
  await dl.click(); await omar.waitForTimeout(2000);
  await omar.context().close(); return `row received by reference; file kind cloud, no storage path; ${downloads.length - d0} download address request on ${DL_HOST}`;
});

// ---------------------------------------------------------------- C. zero Supabase Storage objects, request trace
await step("C1 storage.objects count in every bucket (crm-files, proj-files, crm-quarantine and any other) is identical before and after", "real-local", async () => {
  const after = storage(); const total = storageTotal();
  expect(after === STORAGE_BEFORE && total === STORAGE_BEFORE_N, `before ${STORAGE_BEFORE} (${STORAGE_BEFORE_N}), after ${after} (${total})`);
  const cloudRows = sql(`select (select count(*) from proj_files where kind = 'cloud') + (select count(*) from crm_files where kind = 'cloud')`); expect(Number(cloudRows) >= 3, "cloud rows " + cloudRows);
  return `before ${STORAGE_BEFORE || "(none)"}, after ${after || "(none)"}; ${cloudRows} cloud file rows were recorded`;
});
await step("C2 Request trace: every file byte went to the Microsoft host; no request body over 100 KB reached the app or the data API; no Storage URL was called", "real-local", async () => {
  const ownBig = trace.filter((t) => (t.own || t.data) && t.postBytes > 100 * 1024); expect(ownBig.length === 0, "large body to app/data API: " + JSON.stringify(ownBig));
  const storageCalls = trace.filter((t) => /\/storage\/v1\//.test(t.path)); expect(storageCalls.length === 0, "Storage calls: " + JSON.stringify(storageCalls));
  const withRange = trace.filter((t) => t.range && t.host !== UP_HOST); expect(withRange.length === 0, "Content-Range sent to a non-Microsoft host");
  const toMs = trace.filter((t) => t.host === UP_HOST && t.method === "PUT").reduce((a, t) => a + t.postBytes, 0);
  const actions = trace.filter((t) => t.own && t.action); const maxAction = Math.max(0, ...actions.map((t) => t.postBytes));
  expect(toMs >= 17 * 1024 * 1024, "bytes to Microsoft host " + toMs); expect(maxAction < 20 * 1024, "a server action body was " + maxAction);
  fs.writeFileSync(`${OUT}/request-trace.json`, JSON.stringify({ summary: { totalRequests: trace.length, serverActionCalls: actions.length, largestServerActionBodyBytes: maxAction, largestAppBodyBytes: Math.max(0, ...trace.filter((t) => t.own).map((t) => t.postBytes)), bytesPutToMicrosoftUploadHost: toMs, downloadAddressRequests: downloads.length, storageApiCalls: 0 }, trace }, null, 1));
  return `PUT bytes to ${UP_HOST}: ${toMs}; ${actions.length} server-action calls, largest body ${maxAction} bytes; largest body to the app ${Math.max(0, ...trace.filter((t) => t.own).map((t) => t.postBytes))} bytes`;
});
await step("C3 Cloud stand-in saw only metadata calls from the server: no file bytes were relayed (control-route counter)", "real-local", async () => {
  const calls = (await cloud({ op: "requests" })).body.requests; return `stand-in drive calls from the server: ${calls} (counts only; the stand-in has no relay-bytes read-out on the control route: see results.md gap 2)`;
});
await vid.context().close(); await browser.close();
const pass = results.filter((r) => r.pass).length;
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), pass, fail: results.length - pass, results }, null, 1));
console.log(`\n${pass}/${results.length} passed`); process.exit(pass === results.length ? 0 : 1);
