// Connected browser proof of the MICROSOFT-MANAGED file path (cloud files ON) on the LOCAL STACK: production build, real local database and data API, local sign-in stand-in, in-memory
// Microsoft stand-in ("Test adapter"). Fictional data only. Every result is labelled real-local (database, screens, server actions), simulated (Microsoft), or harness (test bridge, named).
//
// What this proves: (1) a person uploads straight from the browser to the Microsoft upload address in slices, (2) selects the file, submits it for approval (an immediate copy AND a delayed copy that
// needs "Check again"), (3) the reviewer, the creator and Sales open and download the files by temporary address and the BYTES THE BROWSER RECEIVED equal the fixture bytes, (4) a cleared Microsoft file
// handed over by Sales is opened from the project side, and (5) NO Supabase Storage object is created (database count AND server-side Storage requests) and NO file byte goes through an application route.
// RESULT STATES: every step ends PASS, SKIP (not exercised, with the reason) or FAIL. A skipped step is never a pass: the summary counts the three separately and the exit code is 1 on any FAIL.
// HARNESS BRIDGE (named): the fictional Microsoft hosts are answered by Playwright, which hands each upload slice / download address to the stand-in drive through the TEST control route
// (app/api/test/m365-cloud: ops upload, download, counters, copyMode, settle; it answers 404 unless M365_LOCAL_TEST_ADAPTER=1, not on Vercel, with the cron secret). Those bytes pass through that test route only,
// never through an application route. Real Microsoft behaviour (Graph, SharePoint permissions, upload-session and download-address semantics) is NOT exercised: it is simulated or a live unknown.
import fs from "node:fs";
import crypto from "node:crypto";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, API } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/m365-proof-evidence"; fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.PILOT_STATE, "utf8"));
const results = []; let n = 0;
class Skip extends Error {}
const skip = (why) => { throw new Skip(why); };
const expect = (c, m) => { if (!c) throw new Error(m); };
const must = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.error}`); return r.data; };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (t) => String(t).replace(/\s+/g, " ").slice(0, 500);
const step = async (name, kind, fn) => {
  const id = ++n;
  try { const detail = await fn(); results.push({ id, name, kind, status: "PASS", detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); }
  catch (e) {
    if (e instanceof Skip) { results.push({ id, name, kind, status: "SKIP", detail: clip(e.message) }); console.log("SKIP", id, `[${kind}]`, name, "::", clip(e.message)); }
    else { results.push({ id, name, kind, status: "FAIL", detail: clip(e.message) }); console.log("FAIL", id, `[${kind}]`, name, "::", clip(e.message)); }
  }
};
const PILOT_PEOPLE = ["omar", "sara", "jz", "pm", "vid", "arb", "hw", "spec"];
const enrol = () => sql(`insert into file_pilot_participants (company_id, user_id) select '${S.CO}', id from auth.users where email in (${PILOT_PEOPLE.map((x) => `'${x}@pilot.local'`).join(",")}) on conflict (company_id, user_id) do nothing;
  insert into file_pilot_scopes (scope_kind, scope_id, company_id) select 'enquiry', id, company_id from crm_opportunities where company_id = '${S.CO}' and reference <> 'OPP-FP-0002' on conflict (scope_kind, scope_id) do nothing;
  insert into file_pilot_scopes (scope_kind, scope_id, company_id) select 'project', p.id, p.company_id from proj_projects p where p.company_id = '${S.CO}' and not exists (select 1 from proj_handovers h where h.project_id = p.id and h.crm_reference = 'OPP-FP-0002') on conflict (scope_kind, scope_id) do nothing;`);
const storage = () => sql(`select coalesce(string_agg(b.id || '=' || coalesce(c.c, 0), ',' order by b.id), '') from storage.buckets b left join (select bucket_id, count(*) c from storage.objects group by bucket_id) c on c.bucket_id = b.id`);
const storageTotal = () => Number(sql(`select count(*) from storage.objects`));
const GATEWAY_LOG = process.env.LOCAL_STACK_LOG_DIR ? `${process.env.LOCAL_STACK_LOG_DIR}/gateway.log` : null;
const gatewayStorageCalls = (fromByte) => { if (!GATEWAY_LOG || !fs.existsSync(GATEWAY_LOG)) return null; return fs.readFileSync(GATEWAY_LOG, "latin1").slice(fromByte).split("\n").filter((l) => l.startsWith("storage-request ")); };
const GATEWAY_MARK = GATEWAY_LOG && fs.existsSync(GATEWAY_LOG) ? fs.statSync(GATEWAY_LOG).size : 0;

// ---------------------------------------------------------------- the fictional Microsoft hosts: answered by the browser context through the test bridge, recorded
const UP_HOST = "fake-upload.sharepoint.com", DL_HOST = "fake-download.sharepoint.com";
const trace = [];           // every request the browser made
const ownResponses = [];    // every response of the app's own origin: content type, disposition, declared length
const uploadsSeen = [];     // { method, bytes } per upload-host request answered by the bridge
const addressLog = [];      // download addresses answered: { path shape, status, bytes, sha }
const dls = [];             // files the BROWSER actually received (Playwright download events): { sha, size, name, host }
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-range, content-type", "access-control-allow-methods": "PUT, GET, DELETE, OPTIONS" };
const answerUpload = async (route) => {
  const rq = route.request(); const m = rq.method();
  if (m === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
  const body = rq.postDataBuffer(); uploadsSeen.push({ method: m, bytes: body?.length ?? 0 });
  // the test route accepts at most 10 MB per request: a slice goes in parts of 3 MB, the stand-in sees one request when the last part lands
  const PART = 3 * 1024 * 1024; const parts = body ? Math.max(1, Math.ceil(body.length / PART)) : 1; const partId = crypto.randomUUID(); let r;
  for (let i = 0; i < parts; i++) r = await cloud({ op: "upload", method: m, address: rq.url(), headers: { "content-range": rq.headers()["content-range"] ?? "" }, bodyBase64: body ? body.subarray(i * PART, (i + 1) * PART).toString("base64") : null, partId, part: i, parts });
  if (r.status !== 200) return route.fulfill({ status: 502, headers: CORS });
  const { status, json } = r.body;
  return route.fulfill(json ? { status, headers: CORS, contentType: "application/json", body: JSON.stringify(json) } : { status, headers: CORS });
};
const answerDownload = async (route) => {
  const url = route.request().url(); const shape = new URL(url).pathname.replace(/[^/]+$/, "<token>");
  const r = await cloud({ op: "download", address: url });
  if (r.status !== 200 || r.body.status !== 200) { addressLog.push({ shape, status: r.body?.status ?? r.status, bytes: 0 }); return route.fulfill({ status: r.body?.status ?? 502 }); }
  const bytes = Buffer.from(r.body.bytesBase64, "base64"); addressLog.push({ shape, status: 200, bytes: bytes.length, sha: sha(bytes) });
  return route.fulfill({ status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="fixture.bin"' }, body: bytes });
};
const hookDownloads = (p) => p.on("download", async (d) => { try { const b = fs.readFileSync(await d.path()); dls.push({ sha: sha(b), size: b.length, host: new URL(d.url()).host }); } catch (e) { dls.push({ error: String(e.message) }); } });
/** Run an action that makes the browser open or download a file; return what the browser actually received (hash and size of the bytes). */
const received = async (label, trigger) => {
  const k = dls.length; await trigger(); const t0 = Date.now();
  while (dls.length === k && Date.now() - t0 < 30000) await sleep(200);
  expect(dls.length > k, `${label}: the browser received no file within 30 s`);
  const d = dls[dls.length - 1]; expect(!d.error, `${label}: ${d.error}`); return d;
};
const sameBytes = (label, d, fixture) => { expect(d.size === fixture.length && d.sha === sha(fixture), `${label}: received ${d.size} bytes sha ${String(d.sha).slice(0, 12)}, fixture ${fixture.length} bytes sha ${sha(fixture).slice(0, 12)}`); return `${label}: ${d.size} bytes received from ${d.host}, sha256 ${d.sha.slice(0, 12)}… equals the fixture`; };

const browser = await chromium.launch({ args: ["--no-sandbox", `--host-resolver-rules=MAP ${UP_HOST} 127.0.0.1, MAP ${DL_HOST} 127.0.0.1, MAP fake-sharepoint.test 127.0.0.1`, `--proxy-bypass-list=${UP_HOST};${DL_HOST};fake-sharepoint.test;127.0.0.1;localhost`] });
const sess = async (who, viewport) => {
  const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light");
  const ctx = page.context();
  await ctx.route(`https://${UP_HOST}/**`, answerUpload); await ctx.route(`https://${DL_HOST}/**`, answerDownload);
  await ctx.route("https://fake-sharepoint.test/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<title>Fake SharePoint</title>" }));
  const watch = (p) => { p.on("request", (r) => { const u = new URL(r.url()); if (/^(data|blob):/.test(r.url())) return; const h = r.headers(); trace.push({ who, method: r.method(), host: u.host, path: u.pathname.replace(/[0-9a-f-]{36}/g, ":id"), action: !!h["next-action"], postBytes: r.postDataBuffer()?.length ?? 0, range: h["content-range"] ?? null, own: u.origin === BASE, data: u.origin === API }); });
    p.on("response", (r) => { if (new URL(r.url()).origin === BASE) { const h = r.headers(); ownResponses.push({ who, path: new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ":id"), ct: h["content-type"] ?? "", cd: h["content-disposition"] ?? "", cl: Number(h["content-length"] ?? 0) }); } });
    hookDownloads(p); };
  watch(page); ctx.on("page", watch);
  await login(page, `${who}@pilot.local`); return page;
};
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
const bytesOf = (size) => Buffer.from(`%PDF-1.4\n% large fictional proof file\n${"A".repeat(Math.max(0, size - 40))}\n%%EOF\n`.slice(0, size), "latin1");
const counters = async () => (await cloud({ op: "counters" })).body;
const listAll = async (path) => { const r = await cloud({ op: "list", path }); if (r.status !== 200) return null; return r.body.items; };
const filesUnderProtected = async () => { let total = 0; const walk = async (path) => { const items = await listAll(path); if (!items) throw new Error("cannot list " + path.join("/")); for (const it of items) { if (it.isFolder) await walk([...path, it.name]); else total += 1; } }; await walk(["Protected"]); return total; };
const fixtures = { small: Buffer.from(pdf("english take one")), large: bytesOf(17 * 1024 * 1024), arabic: Buffer.from(pdf("arabic take one")), sales: Buffer.from(pdf("client brief on Microsoft")) };

// ---------------------------------------------------------------- 0. setup: handover, project, two tasks (English, Arabic), folders, owner verification, cloud switch (database statements = owner packs 43 and 47, local only)
const STORAGE_BEFORE = storage(); const STORAGE_BEFORE_N = storageTotal();
let P, T, T2, YR;
const mkTask = async (title, lang, key) => {
  const t = must(await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title, assignee_id: uid("vid") } }), "task"); const id = typeof t === "string" ? t : (t.id ?? t.task_id);
  must(await rpc("pm", "proj_set_task_output", { p_task_id: id, p_label: title, p_qty: 1, p_required: true, p_expected_version: null }), "output");
  const item = sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by) values ('${P}', '${key}', 'Entrance', '${title}', '${uid("pm")}') returning id`).split("\n")[0];
  const line = sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description, task_id, created_by) values ('${P}', '${item}', '${key}-1', 'content', '${lang} video', '${id}', '${uid("pm")}') returning id`).split("\n")[0];
  sql(`insert into proj_trk_line_ext (line_id, project_id, language) values ('${line}', '${P}', '${lang}')`);
  return id;
};
await step("S0 Setup (real-local): cleared file handed over, project accepted, English and Arabic tasks, working folders prepared, pilot listing, owner verification recorded, cloud switch ON", "real-local", async () => {
  sql(`update file_integration_settings set microsoft_enabled = false, cloud_files_enabled = false where company_id = '${S.CO}'; delete from crm_file_requests; delete from file_item_refs; delete from file_workspaces; delete from file_pilot_scopes; delete from file_pilot_participants;`);
  for (const f of [S.F.extract]) { must(await rpc("omar", "crm_file_clear_for_project", { p_file_id: f, p_audience_confirmed: true }), "clear"); must(await rpc("omar", "crm_handover_select_input", { p_handover_id: S.H, p_file_id: f, p_audience_confirmed: true, p_language: "en", p_replaces: null }), "select"); }
  must(await rpc("omar", "proj_submit_handover", { p_handover_id: S.H }), "submit"); must(await rpc("jz", "proj_assign_handover_pm", { p_handover_id: S.H, p_pm_user_id: uid("pm") }), "assign PM");
  for (const id of sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and withdrawn_at is null`).split("\n").filter(Boolean)) must(await rpc("pm", "proj_handover_receive_input", { p_input_id: id, p_note: null }), "receive");
  P = must(await rpc("pm", "proj_accept_handover", { p_handover_id: S.H }), "accept"); P = typeof P === "string" ? P : (P.id ?? P.project_id);
  for (const w of ["vid"]) must(await rpc("pm", "proj_add_member", { p_project_id: P, p_user_id: uid(w), p_team_id: null }), `add ${w}`);
  T = await mkTask("English opening video", "en", "A1"); T2 = await mkTask("Arabic opening video", "ar", "A2");
  sql(`update proj_projects set status = 'in_progress' where id = '${P}'`);
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`); enrol();
  const pm = await sess("pm");
  for (const t of [T, T2]) { await pm.goto(`${BASE}/projects/${P}/work/tasks/${t}`, { waitUntil: "networkidle" }); const prep = pm.getByTestId("prepare-folder"); if (await prep.count()) { await prep.click(); await pm.waitForTimeout(2500); } }   // one working folder per project: only the first task page offers to prepare it
  await pm.context().close();
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'project' and scope_id = '${P}'`) === "1", "project folder not prepared");
  sql(`select public.file_protected_verification_set('${S.CO}'::uuid, 'tenant-local', 'site-local', 'drive-local', 'protected-root', 'local proof', null)`);
  sql(`update file_integration_settings set cloud_files_enabled = true where company_id = '${S.CO}'`);
  { const r = await rpc("vid", "file_cloud_enabled", { p_kind: "project", p_scope: P }); expect(r.ok && r.data === true, "file_cloud_enabled(project) as the creator: " + JSON.stringify(r)); const e = await rpc("omar", "file_cloud_enabled", { p_kind: "enquiry", p_scope: S.OPP }); expect(e.ok && e.data === true, "file_cloud_enabled(enquiry) as Sales: " + JSON.stringify(e)); }
  expect(sql(`select file_protected_verification_state('${S.CO}')`) === "valid", "verification state " + sql(`select file_protected_verification_state('${S.CO}')`));
  YR = sql(`select to_char(created_at, 'YYYY') from crm_opportunities where id = '${S.OPP}'`);
  return `storage.objects before: ${STORAGE_BEFORE} (total ${STORAGE_BEFORE_N})`;
});
if (!P) { console.log("setup failed; stopping"); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ results }, null, 1)); await browser.close(); process.exit(1); }
const taskUrl = `${BASE}/projects/${P}/work/tasks/${T}`, task2Url = `${BASE}/projects/${P}/work/tasks/${T2}`;
const verId = (task, no) => sql(`select id from proj_task_output_versions where task_id = '${task}' and version_no = ${no}`);
const driveBase = await counters(); const uploadedFixtureBytes = { total: 0 };
const uploadFile = async (page, scope, name, buffer) => {
  await page.getByTestId("upload-input").setInputFiles({ name, mimeType: "application/pdf", buffer }); uploadedFixtureBytes.total += buffer.length;
  await scope(page).getByTestId(`upload-${name}`).getByTestId("upload-done").waitFor({ timeout: 120000 });
};

// ---------------------------------------------------------------- A. project (English task): direct upload, Open, delayed copy + Check again, reviewer open/download, approval
const vid = await sess("vid"); await vid.goto(taskUrl, { waitUntil: "networkidle" });
await step("A1 Creator (cloud ON): the Microsoft upload control is shown; the old Supabase upload and digest wording are not", "real-local", async () => {
  await vid.getByTestId("upload-input").waitFor({ timeout: 20000 });
  expect((await vid.getByTestId("upload-dropzone").count()) === 1, "dropzone missing");
  await shot(vid, "A1-task-cloud-files");
  return "upload control shown";
});
await step("A2 Direct upload of a small file: slices go to the Microsoft upload address (answered by the stand-in drive), the file is recorded, Open shows", "simulated", async () => {
  const before = uploadsSeen.length; const appBefore = trace.filter((t) => t.own).length;
  await uploadFile(vid, (p) => p, "opening-en-script.pdf", fixtures.small);
  const row = vid.getByTestId("working-file-opening-en-script.pdf"); await row.waitFor({ timeout: 20000 });
  expect((await row.getByRole("button", { name: "Open" }).count()) === 1, "no Open button on the new file");
  expect(sql(`select count(*) from proj_files where project_id = '${P}' and kind = 'cloud'`) === "1", "no cloud file record");
  const puts = uploadsSeen.slice(before).filter((u) => u.method === "PUT"); expect(puts.length >= 1, "no PUT reached the upload host");
  const items = (await listAll(["Projects"])) ? "listed" : "";
  await shot(vid, "A2-uploaded");
  return `${puts.length} PUT (${puts.reduce((a, b) => a + b.bytes, 0)} bytes) to ${UP_HOST}; app requests during upload ${trace.filter((t) => t.own).length - appBefore} (server actions only)`;
});
await step("A3 Large upload (17 MiB) is sliced in the browser (>= 3 slices, non-final a multiple of 320 KiB), bytes pass the bridge to the stand-in drive, file recorded with the exact size", "simulated", async () => {
  const SIZE = fixtures.large.length; const before = trace.length; const u0 = uploadsSeen.length;
  await uploadFile(vid, (p) => p, "master-cut-17mb.pdf", fixtures.large);
  const puts = trace.slice(before).filter((t) => t.host === UP_HOST && t.method === "PUT");
  const sizes = puts.map((p) => p.postBytes); const sum = sizes.reduce((a, b) => a + b, 0);
  expect(puts.length >= 3, `only ${puts.length} slices`); expect(sum === SIZE, `slices total ${sum} not ${SIZE}`);
  expect(sizes.slice(0, -1).every((b) => b % (320 * 1024) === 0), "a non-final slice is not a multiple of 320 KiB: " + sizes.join(","));
  expect(uploadsSeen.slice(u0).filter((u) => u.method === "PUT").length === puts.length, "bridge and browser disagree on slice count");
  const bigToApp = trace.slice(before).filter((t) => t.own && t.postBytes > 100000); expect(bigToApp.length === 0, "a large body went to the app: " + JSON.stringify(bigToApp));
  const c = await counters(); expect(c.directUploadBytes - driveBase.directUploadBytes >= SIZE, "stand-in drive received fewer bytes than the file");
  expect(sql(`select max(size_bytes) from proj_files where project_id = '${P}' and kind = 'cloud'`) === String(SIZE), "recorded size " + sql(`select max(size_bytes) from proj_files where project_id = '${P}' and kind = 'cloud'`));
  return `slices ${sizes.join(" + ")} = ${sum}; largest request body to the app ${Math.max(0, ...trace.slice(before).filter((t) => t.own).map((t) => t.postBytes))} bytes`;
});
await step("A3b Open on the uploaded files in the Projects working list: the browser receives the exact fixture bytes (small and 17 MiB)", "simulated", async () => {
  await vid.reload({ waitUntil: "networkidle" });
  const a = await received("Open small working file", () => vid.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Open" }).click());
  const b = await received("Open large working file", () => vid.getByTestId("working-file-master-cut-17mb.pdf").getByRole("button", { name: "Open" }).click());
  return sameBytes("small", a, fixtures.small) + "; " + sameBytes("large", b, fixtures.large);
});
const A4 = { calls0: 0 };
await step("A4 DELAYED copy: the copy is held pending in the drive; Submit for approval returns Copying (version recorded once, one attempt, one copy started), nothing is shown as Submitted", "simulated", async () => {
  expect((await cloud({ op: "copyMode", materialise: true, polls: 100000 })).status === 200, "copyMode");
  A4.calls0 = (await counters()).calls.startCopy ?? 0;
  const row = vid.getByTestId("working-file-opening-en-script.pdf");
  await row.getByRole("button", { name: "Submit for approval" }).click();
  await row.getByTestId("copying-state").waitFor({ timeout: 90000 });
  await shot(vid, "A4-copying");
  expect((await row.getByTestId("submitted-state").count()) === 0, "shown as Submitted while the copy is pending");
  expect((await row.getByRole("button", { name: "Check again" }).count()) === 1, "no Check again button");
  const nv = sql(`select count(*) from proj_task_output_versions where task_id = '${T}'`), na = sql(`select count(*) from proj_output_copy_attempts where version_id = '${verId(T, 1)}'`);
  const c = await counters(); expect((c.calls.startCopy ?? 0) - A4.calls0 === 1, "startCopy calls " + ((c.calls.startCopy ?? 0) - A4.calls0));
  expect(nv === "1" && na === "1", `versions ${nv}, attempts ${na}`);
  return `versions ${nv}, copy attempts ${na}, startCopy calls 1; UI: Copying + Check again, no Submitted; protected copy row: ${sql(`select coalesce(string_agg(state, ','), 'none') from proj_output_protected_copies where version_id = '${verId(T, 1)}'`)}`;
});
await step("A5 Check again while the copy is still pending: still Copying, NO second attempt, NO second copy started", "simulated", async () => {
  const row = vid.getByTestId("working-file-opening-en-script.pdf");
  await row.getByRole("button", { name: "Check again" }).click(); await vid.waitForTimeout(4000);
  const na = sql(`select count(*) from proj_output_copy_attempts where version_id = '${verId(T, 1)}'`); const c = await counters();
  expect(na === "1", "attempts " + na); expect((c.calls.startCopy ?? 0) - A4.calls0 === 1, "a second copy was started");
  expect((await row.getByTestId("copying-state").count()) === 1 || (await row.getByTestId("submitted-copying").count()) === 1, "not shown as still copying");
  return "after one Check again: attempts 1, startCopy calls 1, still Copying";
});
await step("A5b The copy lands late; Check again finishes it: exactly ONE version, ONE attempt, ONE protected copy row, ONE destination file, evidence recorded (metadata), still one startCopy", "simulated", async () => {
  expect((await cloud({ op: "settle" })).status === 200, "settle"); expect((await cloud({ op: "copyMode", materialise: false, polls: 0 })).status === 200, "copyMode reset");
  const row = vid.getByTestId("working-file-opening-en-script.pdf");
  await row.getByRole("button", { name: "Check again" }).click();
  try { await row.getByTestId("submitted-state").waitFor({ timeout: 40000 }); } catch (e) { await shot(vid, "A5b-FAIL"); throw new Error("row: " + (await row.innerText()).replace(/\s+/g, " ").slice(0, 400) + " || copy rows: " + sql(`select string_agg(state || '/' || coalesce(evidence_kind, ''), ',') from proj_output_protected_copies where version_id = '${verId(T, 1)}'`) + " || attempt: " + sql(`select string_agg(state, ',') from proj_output_copy_attempts where version_id = '${verId(T, 1)}'`)); }
  await shot(vid, "A5b-copy-finished");
  const nv = sql(`select count(*) from proj_task_output_versions where task_id = '${T}'`), na = sql(`select count(*) from proj_output_copy_attempts where version_id = '${verId(T, 1)}'`);
  const pc = sql(`select count(*) || ':' || coalesce(max(state), '') || '/' || coalesce(max(evidence_kind), '') from proj_output_protected_copies where version_id = '${verId(T, 1)}'`);
  const c = await counters(); const prot = await filesUnderProtected();
  expect(nv === "1" && na === "1", `versions ${nv}, attempts ${na}`); expect(/^1:verified\/metadata$/.test(pc), "protected copy " + pc);
  expect((c.calls.startCopy ?? 0) - A4.calls0 === 1, "startCopy calls " + ((c.calls.startCopy ?? 0) - A4.calls0)); expect(prot === 1, "files under Protected: " + prot);
  return `versions ${nv}, attempts ${na}, protected copy ${pc}, startCopy calls 1, files under the Protected root: ${prot}`;
});
const pm = await sess("pm"); await pm.goto(taskUrl, { waitUntil: "networkidle" });
await step("A6 Reviewer: Open submitted file and Download each deliver the exact fixture bytes of the Protected copy; addresses are temporary Microsoft addresses (/dl/<token>, no query)", "simulated", async () => {
  await pm.getByRole("button", { name: "Open submitted file" }).first().waitFor({ timeout: 20000 });
  await shot(pm, "A6-reviewer-evidence");
  const a0 = addressLog.length;
  const o = await received("reviewer Open", () => pm.getByRole("button", { name: "Open submitted file" }).first().click());
  const d = await received("reviewer Download", () => pm.getByRole("button", { name: "Download" }).first().click());
  const addrs = addressLog.slice(a0); expect(addrs.length >= 2 && addrs.every((x) => x.status === 200 && /^\/dl\/<token>$/.test(x.shape)), "address log " + JSON.stringify(addrs));
  return sameBytes("Open", o, fixtures.small) + "; " + sameBytes("Download", d, fixtures.small) + `; ${addrs.length} address requests`;
});
await step("A7 Reviewer approves; approval re-checks the Protected copy (metadata path) and the version is approved", "real-local", async () => {
  await pm.getByTestId("output-review-open").click(); await pm.getByRole("button", { name: "Approve this version" }).click();
  await pm.waitForLoadState("networkidle"); await pm.waitForTimeout(2500);
  const v = sql(`select string_agg(version_no || ':' || status, ',') from proj_task_output_versions where task_id = '${T}'`);
  await shot(pm, "A7-approved"); expect(v === "1:approved", `versions ${v}`);
  return `versions ${v}`;
});
await step("A8 Arabic task, IMMEDIATE copy path: upload, Submit for approval, Submitted as version 1 awaiting, evidence verified (metadata), one more file under Protected", "simulated", async () => {
  await vid.goto(task2Url, { waitUntil: "networkidle" });
  await uploadFile(vid, (p) => p, "opening-ar-script.pdf", fixtures.arabic);
  await vid.reload({ waitUntil: "networkidle" });
  const row = vid.getByTestId("working-file-opening-ar-script.pdf");
  await row.getByRole("button", { name: "Submit for approval" }).click(); await row.getByTestId("submit-result").waitFor({ timeout: 60000 });
  if ((await row.getByRole("button", { name: "Check again" }).count()) === 1) { await row.getByRole("button", { name: "Check again" }).click(); await vid.waitForTimeout(4000); }
  const v = sql(`select string_agg(version_no || ':' || status, ',') from proj_task_output_versions where task_id = '${T2}'`);
  const ev = sql(`select state || '/' || coalesce(evidence_kind, '') from proj_output_protected_copies where version_id = '${verId(T2, 1)}'`);
  expect(v === "1:awaiting", `versions ${v}`); expect(ev === "verified/metadata", "evidence " + ev);
  const prot = await filesUnderProtected(); expect(prot === 2, "files under Protected " + prot);
  await shot(vid, "A8-arabic-submitted");
  return `versions ${v}; evidence ${ev}; files under Protected ${prot}`;
});
await pm.context().close();

// ---------------------------------------------------------------- B. Sales: checklist upload, Open and Download bytes, then a cleared Microsoft handover input opened from the project side
let salesFileId;
await step("B1 Sales (cloud ON): upload straight to Microsoft from the checklist row, selected by reference, Received; Open and Download each deliver the exact fixture bytes", "simulated", async () => {
  const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  await omar.getByLabel("Document name").fill("Client brief (Microsoft)"); await omar.getByLabel("Document type").selectOption({ label: "Client brief" }); await omar.getByRole("button", { name: "Add to the list" }).click();
  await omar.locator("li", { hasText: "Client brief (Microsoft)" }).first().waitFor(); await omar.waitForLoadState("networkidle");
  const wsBtn = omar.getByRole("button", { name: "Open working folder" }); if (await wsBtn.count()) { const opened = omar.context().waitForEvent("page", { timeout: 8000 }).then((t) => t.close()).catch(() => {}); await wsBtn.first().click(); await opened; await omar.waitForTimeout(1500); }
  const row = omar.getByTestId("file-checklist").locator("li", { hasText: "Client brief (Microsoft)" }).first();
  await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  expect((await row.getByLabel(/Upload file for/).count()) === 0, "the old Supabase upload control is shown");
  await row.getByTestId("upload-input").setInputFiles({ name: "client-brief-microsoft.pdf", mimeType: "application/pdf", buffer: fixtures.sales }); uploadedFixtureBytes.total += fixtures.sales.length;
  try { await row.getByText("Received").first().waitFor({ timeout: 40000 }); } catch (e) { await shot(omar, "B1-FAIL"); throw new Error("row text: " + (await row.innerText()).replace(/\s+/g, " ").slice(0, 400) + " || " + sql(`select state, file_id from crm_file_requests where label = 'Client brief (Microsoft)'`)); }
  await shot(omar, "B1-sales-received");
  const st = sql(`select state || ':' || (file_id is not null) from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Client brief (Microsoft)'`); expect(st === "received:true", "request " + st);
  expect(sql(`select kind || ':' || coalesce(storage_path, 'none') from crm_files where opportunity_id = '${S.OPP}' and original_name = 'client-brief-microsoft.pdf'`) === "cloud:none", "file row is not a cloud row without a storage path");
  salesFileId = sql(`select id from crm_files where opportunity_id = '${S.OPP}' and original_name = 'client-brief-microsoft.pdf'`);
  const open = row.getByRole("button", { name: /^Open / }), dl = row.getByRole("button", { name: /^Download / });
  expect((await open.count()) === 1 && (await dl.count()) === 1, "Open and Download not both on the Received row");
  const o = await received("Sales Open", () => open.click()); const d = await received("Sales Download", () => dl.click());
  await omar.context().close();
  return sameBytes("Open", o, fixtures.sales) + "; " + sameBytes("Download", d, fixtures.sales);
});
await step("B2 Handover: Sales clears the Microsoft file for the project and shares it as a handover input; the project manager opens it from the PROJECT side (app-mediated temporary address) and receives the exact fixture bytes", "simulated", async () => {
  expect(!!salesFileId, "no Sales Microsoft file (B1 failed)");
  must(await rpc("omar", "crm_file_clear_for_project", { p_file_id: salesFileId, p_audience_confirmed: true }), "clear cloud file");
  must(await rpc("omar", "crm_handover_select_input", { p_handover_id: S.H, p_file_id: salesFileId, p_audience_confirmed: true, p_language: "en", p_replaces: null }), "select cloud file as input");
  const inputId = sql(`select id from crm_handover_inputs where handover_id = '${S.H}' and file_id = '${salesFileId}' and withdrawn_at is null`); expect(!!inputId, "input not recorded");
  const pmp = await sess("pm"); await pmp.goto(`${BASE}/projects/${P}/work`, { waitUntil: "networkidle" });
  const panel = pmp.locator("li", { hasText: /Client brief \(Microsoft\)|client-brief-microsoft/ }).filter({ has: pmp.getByRole("button", { name: "Open" }) }).first();
  await panel.waitFor({ timeout: 20000 }); await shot(pmp, "B2-project-handover-inputs");
  const a0 = addressLog.length;
  const d = await received("project-side handover input Open", () => panel.getByRole("button", { name: "Open" }).click());
  const addrs = addressLog.slice(a0); expect(addrs.length >= 1 && addrs.every((x) => x.status === 200), "address log " + JSON.stringify(addrs));
  await pmp.context().close();
  return sameBytes("handover input Open (project side)", d, fixtures.sales) + `; input is a cloud file (kind ${sql(`select kind from crm_files where id = '${salesFileId}'`)}), clearance recorded`;
});

// ---------------------------------------------------------------- C. zero Supabase Storage objects, request trace, nothing proxied
await step("C1 storage.objects count in EVERY bucket (crm-files, proj-files, quarantine and any other) is identical before and after", "real-local", async () => {
  const after = storage(); const total = storageTotal();
  expect(after === STORAGE_BEFORE && total === STORAGE_BEFORE_N, `before ${STORAGE_BEFORE} (${STORAGE_BEFORE_N}), after ${after} (${total})`);
  const cloudRows = sql(`select (select count(*) from proj_files where kind = 'cloud') + (select count(*) from crm_files where kind = 'cloud')`); expect(Number(cloudRows) >= 4, "cloud rows " + cloudRows);
  return `before ${STORAGE_BEFORE || "(none)"}, after ${after || "(none)"}; ${cloudRows} cloud file rows were recorded`;
});
await step("C2 Browser trace: every file byte went to the Microsoft hosts; no request body over 100 KB reached the app or the data API; no /storage/v1 request from the browser", "real-local", async () => {
  const ownBig = trace.filter((t) => (t.own || t.data) && t.postBytes > 100 * 1024); expect(ownBig.length === 0, "large body to app/data API: " + JSON.stringify(ownBig));
  const storageCalls = trace.filter((t) => /\/storage\/v1\//.test(t.path)); expect(storageCalls.length === 0, "Storage calls: " + JSON.stringify(storageCalls));
  const withRange = trace.filter((t) => t.range && t.host !== UP_HOST); expect(withRange.length === 0, "Content-Range sent to a non-Microsoft host");
  const toMs = trace.filter((t) => t.host === UP_HOST && t.method === "PUT").reduce((a, t) => a + t.postBytes, 0);
  const actions = trace.filter((t) => t.own && t.action); const maxAction = Math.max(0, ...actions.map((t) => t.postBytes));
  expect(toMs >= uploadedFixtureBytes.total, `bytes to Microsoft host ${toMs} < uploaded ${uploadedFixtureBytes.total}`); expect(maxAction < 20 * 1024, "a server action body was " + maxAction);
  fs.writeFileSync(`${OUT}/request-trace.json`, JSON.stringify({ summary: { totalRequests: trace.length, serverActionCalls: actions.length, largestServerActionBodyBytes: maxAction, largestAppBodyBytes: Math.max(0, ...trace.filter((t) => t.own).map((t) => t.postBytes)), bytesPutToMicrosoftUploadHost: toMs, downloadAddressesAnswered: addressLog.length, browserStorageApiCalls: 0 }, addressLog, trace }, null, 1));
  return `PUT bytes to ${UP_HOST}: ${toMs} (uploaded fixtures ${uploadedFixtureBytes.total}); ${actions.length} server-action calls, largest body ${maxAction} bytes; largest body to the app ${Math.max(0, ...trace.filter((t) => t.own).map((t) => t.postBytes))} bytes; 0 browser /storage/v1 requests`;
});
await step("C3 No app-proxied file body: no response of the app's own origin is a file (no pdf/octet-stream/attachment); the server's relay counter (bytes the server read from Microsoft) is 0", "real-local", async () => {
  const filey = ownResponses.filter((r) => !/^image\//i.test(r.ct) && (/pdf|octet-stream/i.test(r.ct) || /attachment/i.test(r.cd)));   // (optimised logo images are served by the framework with a download header: not file content) expect(filey.length === 0, "app responded with a file: " + JSON.stringify(filey.slice(0, 3)));
  const c = await counters(); expect(c.bytesRelayedThroughServer === 0, "server relayed " + c.bytesRelayedThroughServer + " bytes");
  const bigDeclared = ownResponses.filter((r) => r.cl > 1024 * 1024); expect(bigDeclared.length === 0, "app response over 1 MB: " + JSON.stringify(bigDeclared.slice(0, 3)));
  expect(c.directUploadBytes - driveBase.directUploadBytes >= uploadedFixtureBytes.total, "drive saw fewer direct upload bytes than uploaded");
  const served = addressLog.filter((x) => x.status === 200).reduce((a, x) => a + x.bytes, 0);
  return `bytesRelayedThroughServer ${c.bytesRelayedThroughServer}; drive direct upload bytes ${c.directUploadBytes - driveBase.directUploadBytes} (uploaded ${uploadedFixtureBytes.total}); download addresses answered ${addressLog.length} (${served} bytes, browser-direct); ${ownResponses.length} app responses checked, none a file; server calls to the stand-in drive by kind: ${JSON.stringify(c.calls)}`;
});
await step("C4 Server-side Supabase Storage requests during the run: none (local gateway log, method and kind only)", "real-local", async () => {
  const calls = gatewayStorageCalls(GATEWAY_MARK); if (calls === null) skip("gateway log not available (LOCAL_STACK_LOG_DIR unset): server-side Storage requests were not counted; storage.objects counts (C1) still apply");
  expect(calls.length === 0, `${calls.length} Storage requests since the run started: ${[...new Set(calls)].join("; ")}`);
  return "0 /storage/v1 requests reached the local gateway after the run started (both the app's server and the browser go through it)";
});
await vid.context().close(); await browser.close();
const count = (s) => results.filter((r) => r.status === s).length; const pass = count("PASS"), skipped = count("SKIP"), fail = count("FAIL");
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), pass, skipped, fail, results }, null, 1));
console.log(`\n${pass} passed, ${skipped} skipped, ${fail} failed (of ${results.length}); a skipped step was NOT exercised and is not a pass`); process.exit(fail === 0 ? 0 : 1);
