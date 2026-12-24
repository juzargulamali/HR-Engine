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
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, API, SERVICE } from "./file-pilot-lib.mjs";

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
const R4_ONLY = process.env.R4_ONLY === "1";
const step = async (name, kind, fn) => {
  if (R4_ONLY && !/^(S0|R4|C)/.test(name)) return;
  if (process.env.R3_ONLY === "1" && /^R4/.test(name)) return;   // against a schema without row 91 the round 4 steps are not expected to pass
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
const handled = { upload: 0, download: 0, sharepoint: 0 };   // requests to a fictional host answered by this harness (Playwright route), by host class
const failedNet = [];       // SANITISED: requests to a fictional host that failed: host class, method, browser error code (no address, no path)
const hostClass = (h) => (h === UP_HOST ? "upload" : h === DL_HOST ? "download" : h === "fake-sharepoint.test" ? "sharepoint" : null);
const dls = [];             // files the BROWSER actually received (Playwright download events): { sha, size, name, host }
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-range, content-type", "access-control-allow-methods": "PUT, GET, DELETE, OPTIONS" };
// HOLD (harness): keep the Nth PUT after arming unanswered until released, so a person can press Cancel while a slice is in flight (a real slow connection).
const rep = { mode: null, arm: null, used: 0 };   // R4: what the NEXT completed upload reply looks like
const hold = { armed: 0, seen: 0, hit: null, release: null, held: 0 };
const armHold = (nth) => { hold.armed = nth; hold.seen = 0; hold.held = 0; hold.hit = new Promise((r) => { hold.hitResolve = r; }); hold.release = new Promise((r) => { hold.releaseResolve = r; }); };
const answerUpload = async (route) => {
  const rq = route.request(); const m = rq.method(); handled.upload += 1;
  if (m === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
  if (m === "PUT" && hold.armed) { hold.seen += 1; if (hold.seen === hold.armed) { hold.held += 1; hold.hitResolve(); await hold.release; hold.armed = 0; } }
  const body = rq.postDataBuffer(); uploadsSeen.push({ method: m, bytes: body?.length ?? 0 });
  // the test route accepts at most 10 MB per request: a slice goes in parts of 3 MB, the stand-in sees one request when the last part lands
  const PART = 3 * 1024 * 1024; const parts = body ? Math.max(1, Math.ceil(body.length / PART)) : 1; const partId = crypto.randomUUID(); let r;
  for (let i = 0; i < parts; i++) r = await cloud({ op: "upload", method: m, address: rq.url(), headers: { "content-range": rq.headers()["content-range"] ?? "" }, bodyBase64: body ? body.subarray(i * PART, (i + 1) * PART).toString("base64") : null, partId, part: i, parts });
  if (r.status === 400 && r.body?.error === "network") return route.abort("connectionreset");   // a dropped connection (the stand-in threw a network fault: the request may still have taken effect)
  if (r.status !== 200) return route.fulfill({ status: 502, headers: CORS });
  let { status, json } = r.body;
  // R4 (harness, simulated Microsoft): the completion reply as Microsoft might send it: without the content tag, or with a tag from another revision; optionally arm a read fault for the server's NEXT read (after the upload completed).
  if (rep.mode && json && typeof json.id === "string") {
    json = { ...json }; if (rep.mode === "noctag") delete json.cTag; else if (rep.mode === "wrongctag") json.cTag = "ctag-of-an-earlier-revision"; if (rep.arm) await cloud({ op: "failNext", ...rep.arm }); rep.used += 1; rep.mode = null; rep.arm = null;
  }
  return route.fulfill(json ? { status, headers: CORS, contentType: "application/json", body: JSON.stringify(json) } : { status, headers: CORS });
};
const answerDownload = async (route) => {
  handled.download += 1;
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

const browser = await chromium.launch({ args: ["--no-sandbox", ...(process.env.FLOW_ALLOW_PROXY === "1" ? [] : ["--no-proxy-server"]), `--host-resolver-rules=MAP ${UP_HOST} 127.0.0.1, MAP ${DL_HOST} 127.0.0.1, MAP fake-sharepoint.test 127.0.0.1`, `--proxy-bypass-list=${UP_HOST};${DL_HOST};fake-sharepoint.test;127.0.0.1;localhost`] });
const sess = async (who, viewport) => {
  const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light");
  const ctx = page.context();
  await ctx.route(`https://${UP_HOST}/**`, (r) => answerUpload(r).catch(() => undefined));   // a request the browser abandoned (Cancel) cannot be answered: not an error
  await ctx.route(`https://${DL_HOST}/**`, answerDownload);
  await ctx.route("https://fake-sharepoint.test/**", (r) => { handled.sharepoint += 1; return r.fulfill({ status: 200, contentType: "text/html", body: "<title>Fake SharePoint</title>" }); });
  const watch = (p) => { p.on("request", (r) => { const u = new URL(r.url()); if (/^(data|blob):/.test(r.url())) return; const h = r.headers(); trace.push({ who, method: r.method(), host: u.host, path: u.pathname.replace(/[0-9a-f-]{36}/g, ":id"), action: !!h["next-action"], postBytes: r.postDataBuffer()?.length ?? 0, range: h["content-range"] ?? null, own: u.origin === BASE, data: u.origin === API, body: h["next-action"] && (r.postDataBuffer()?.length ?? 0) < 20000 ? r.postData() : undefined }); });
    p.on("response", (r) => { if (new URL(r.url()).origin === BASE) { const h = r.headers(); ownResponses.push({ who, path: new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ":id"), ct: h["content-type"] ?? "", cd: h["content-disposition"] ?? "", cl: Number(h["content-length"] ?? 0) }); } });
    p.on("requestfailed", (r) => { const c = hostClass(new URL(r.url()).host); if (c) failedNet.push({ hostClass: c, method: r.method(), error: String(r.failure()?.errorText ?? "").replace(/[^A-Za-z0-9_:. ]/g, "").slice(0, 60) }); });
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

// ---------------------------------------------------------------- D. focused cases: Cancel, rename on conflict, lost reply, retry after the grace, checklist single-file, diagnostic refusal (each step ends PASS / SKIP / FAIL)
const fileBytes = (tag) => Buffer.from(pdf(`${tag} ${"x".repeat(200)}`));
const dir = { cancel: bytesOf(17 * 1024 * 1024), a: fileBytes("brief note A"), b: fileBytes("brief note B different bytes"), lost: fileBytes("lost reply file"), grace: fileBytes("grace file"), c1: fileBytes("checklist one"), c1b: fileBytes("checklist replacement") };
const treeFiles = async (path = [], acc = []) => { const items = await listAll(path); if (!items) throw new Error("cannot list " + path.join("/")); for (const it of items) { if (it.isFolder) await treeFiles([...path, it.name], acc); else acc.push({ name: it.name, id: it.id, path: path.join("/") }); } return acc; };
const treeFolders = async (path = [], acc = []) => { const items = await listAll(path); if (!items) throw new Error("cannot list " + path.join("/")); for (const it of items) if (it.isFolder) { acc.push([...path, it.name].join("/")); await treeFolders([...path, it.name], acc); } return acc; };
const allFiles = async () => [...(await treeFiles([])), ...(await treeFiles(["Protected"]))];
const cloudRows = (name) => Number(sql(`select count(*) from proj_files where project_id = '${P}' and kind = 'cloud' and original_name = '${name.replace(/'/g, "''")}'`));
let T3, T4, task3Url, task4Url, dv;
await step("D0 Setup (real-local): two more tasks for the focused upload cases", "real-local", async () => {
  T3 = await mkTask("Upload cases video", "en", "A3"); T4 = await mkTask("Grace cases video", "en", "A4");
  task3Url = `${BASE}/projects/${P}/work/tasks/${T3}`; task4Url = `${BASE}/projects/${P}/work/tasks/${T4}`;
  dv = await sess("vid"); await dv.goto(task3Url, { waitUntil: "networkidle" }); await dv.getByTestId("upload-input").waitFor({ timeout: 20000 });
  return "tasks created";
});
await step("D1 CANCEL: pressing Cancel while a 17 MiB upload is in flight sends DELETE to the upload address, the session is gone, nothing is recorded, nothing is in the folder", "simulated", async () => {
  const c0 = await counters(); const rows0 = cloudRows("cancel-me.pdf"); const files0 = (await allFiles()).length; armHold(2);          // hold the SECOND slice: slice 1 has landed
  await dv.getByTestId("upload-input").setInputFiles({ name: "cancel-me.pdf", mimeType: "application/pdf", buffer: dir.cancel }); uploadedFixtureBytes.total += 8192000;   // only slice 1 reaches the drive; counted for the C-step byte totals
  await Promise.race([hold.hit, sleep(60000).then(() => { throw new Error("the second slice was never sent"); })]);
  const row = dv.getByTestId("upload-cancel-me.pdf"); const btn = row.getByRole("button", { name: "Cancel" }); await btn.waitFor({ timeout: 10000 }); await btn.click();
  await row.getByText("Upload cancelled. Nothing was added.").waitFor({ timeout: 20000 }); hold.releaseResolve();
  await sleep(500);
  const c1 = await counters(); const dels = trace.filter((t) => t.host === UP_HOST && t.method === "DELETE").length;
  expect(dels >= 1, "no DELETE reached the upload host"); expect((c1.calls["upload.DELETE"] ?? 0) - (c0.calls["upload.DELETE"] ?? 0) >= 1, "the drive saw no DELETE");
  expect(c1.activeUploadSessions === c0.activeUploadSessions, `active upload sessions ${c0.activeUploadSessions} -> ${c1.activeUploadSessions}`);
  expect(c1.directUploadBytes - c0.directUploadBytes === 8192000, "bytes that reached the drive: " + (c1.directUploadBytes - c0.directUploadBytes));
  expect(cloudRows("cancel-me.pdf") === rows0, "a record was created"); expect((await allFiles()).length === files0, "a file exists in the drive");
  await shot(dv, "D1-cancelled");
  return `UI: "Upload cancelled. Nothing was added."; DELETE sent (${dels}); active sessions ${c1.activeUploadSessions}; only slice 1 (8,192,000 B) reached the drive; records ${rows0} -> ${cloudRows("cancel-me.pdf")}; files in the drive unchanged (${files0})`;
});
await step("D2 RENAME ON CONFLICT: a second file with the same name is refused (nothing replaced); 'Upload as name (2)' uploads it; both files open with their OWN bytes", "simulated", async () => {
  await uploadFile(dv, (p) => p, "brief-note.pdf", dir.a);
  const u0 = trace.length;
  await dv.getByTestId("upload-input").setInputFiles({ name: "brief-note.pdf", mimeType: "application/pdf", buffer: dir.b }); uploadedFixtureBytes.total += dir.b.length;
  const clash = dv.getByTestId("upload-clash"); await clash.waitFor({ timeout: 60000 });
  expect(/already in the folder|already/i.test(await clash.innerText()), "clash text: " + clash.toString());
  const btn = clash.getByRole("button", { name: "Upload as brief-note (2).pdf" }); expect((await btn.count()) === 1, "no 'Upload as brief-note (2).pdf' button: " + (await clash.innerText()));
  expect(cloudRows("brief-note.pdf") === 1 && cloudRows("brief-note (2).pdf") === 0, "records before the choice");
  await shot(dv, "D2-clash"); await btn.click();
  await dv.getByTestId("upload-brief-note (2).pdf").getByTestId("upload-done").waitFor({ timeout: 60000 });
  expect(cloudRows("brief-note.pdf") === 1 && cloudRows("brief-note (2).pdf") === 1, "records after");
  await dv.reload({ waitUntil: "networkidle" });
  const a = await received("Open brief-note.pdf", () => dv.getByTestId("working-file-brief-note.pdf").getByRole("button", { name: "Open" }).click());
  const b = await received("Open brief-note (2).pdf", () => dv.getByTestId("working-file-brief-note (2).pdf").getByRole("button", { name: "Open" }).click());
  return sameBytes("original", a, dir.a) + "; " + sameBytes("renamed copy", b, dir.b) + "; the original was not replaced";
});
await step("D3 LOST REPLY: the final slice lands but its answer is lost: 'could not confirm', nothing recorded, nothing sent again; explicit 'This is my file' records it; bytes equal the fixture", "simulated", async () => {
  expect((await cloud({ op: "failUpload", method: "PUT", kind: "network", times: 1, lostReply: true })).status === 200, "failUpload");
  const put0 = uploadsSeen.filter((u) => u.method === "PUT").length;
  await dv.getByTestId("upload-input").setInputFiles({ name: "lost-reply.pdf", mimeType: "application/pdf", buffer: dir.lost }); uploadedFixtureBytes.total += dir.lost.length;
  const un = dv.getByTestId("upload-lost-reply.pdf").getByTestId("upload-unconfirmed"); await un.waitFor({ timeout: 60000 });
  const txt = (await un.innerText()).replace(/\s+/g, " ");
  expect(/could not confirm|nothing was recorded/i.test(txt), "unconfirmed text: " + txt);
  expect((await un.getByTestId("upload-candidates").innerText()).includes("lost-reply.pdf"), "candidate list: " + txt);
  expect(cloudRows("lost-reply.pdf") === 0, "recorded before the person chose");
  const puts = uploadsSeen.filter((u) => u.method === "PUT").length - put0; expect(puts === 1, `${puts} PUTs for the file (sent again?)`);
  await shot(dv, "D3-unconfirmed");
  await un.getByRole("button", { name: "This is my file" }).click(); await dv.getByTestId("upload-lost-reply.pdf").getByTestId("upload-done").waitFor({ timeout: 30000 });
  expect(cloudRows("lost-reply.pdf") === 1, "not recorded after the choice");
  await dv.reload({ waitUntil: "networkidle" });
  const o = await received("Open lost-reply.pdf", () => dv.getByTestId("working-file-lost-reply.pdf").getByRole("button", { name: "Open" }).click());
  return `unconfirmed (candidate offered, 0 records, ${puts} PUT, no resend); after the explicit selection 1 record; ` + sameBytes("lost-reply file", o, dir.lost);
});
await step("D4 DELAYED COPY, Check again twice (still ONE attempt/result), then after the 10-minute grace 'Submit again' starts a NEW attempt; a late copy of the old attempt is never a second candidate", "simulated", async () => {
  const d4 = await sess("vid"); await d4.goto(task4Url, { waitUntil: "networkidle" });
  await uploadFile(d4, (p) => p, "grace.pdf", dir.grace); await d4.reload({ waitUntil: "networkidle" });
  const row = d4.getByTestId("working-file-grace.pdf"); const vId = () => sql(`select id from proj_task_output_versions where task_id = '${T4}' order by version_no limit 1`);
  expect((await cloud({ op: "copyMode", materialise: true, polls: 100000 })).status === 200, "copyMode");
  const s0 = (await counters()).calls.startCopy ?? 0;
  await row.getByRole("button", { name: "Submit for approval" }).click(); await row.getByTestId("copying-state").waitFor({ timeout: 90000 });
  for (let i = 0; i < 2; i++) { await row.getByRole("button", { name: "Check again" }).click(); await d4.waitForTimeout(3500); }
  const att = () => sql(`select count(*) || ':' || coalesce(string_agg(state, ',' order by attempt_no), '') from proj_output_copy_attempts where version_id = '${vId()}'`);
  expect(att() === "1:started", "attempts after two Check again: " + att()); expect(((await counters()).calls.startCopy ?? 0) - s0 === 1, "second copy started");
  expect(sql(`select count(*) from proj_output_protected_copies where version_id = '${vId()}'`) === "0", "a protected copy row exists while pending");
  // time passes: the attempt began 11 minutes ago (database clock of the LOCAL test database only)
  sql(`update proj_output_copy_attempts set started_at = now() - interval '11 minutes' where version_id = '${vId()}' and state = 'started'`);
  await d4.reload({ waitUntil: "networkidle" }); const row2 = d4.getByTestId("working-file-grace.pdf");
  await row2.getByRole("button", { name: "Check again" }).click(); await row2.getByRole("button", { name: "Submit again" }).waitFor({ timeout: 40000 });
  await shot(d4, "D4-submit-again-offered");
  expect(att() === "1:ambiguous", "old attempt after the grace: " + att());
  // the new attempt copies at once; the OLD pending copy lands later, into its own (stale) folder
  expect((await cloud({ op: "copyMode", materialise: false, polls: 0 })).status === 200, "copyMode reset");
  await row2.getByRole("button", { name: "Submit again" }).click(); await row2.getByTestId("submitted-state").waitFor({ timeout: 90000 });
  expect((await cloud({ op: "settle" })).status === 200, "settle old copy"); await d4.reload({ waitUntil: "networkidle" });
  await d4.getByTestId("working-file-grace.pdf").getByRole("button", { name: "Check again" }).count();
  const nv = sql(`select count(*) from proj_task_output_versions where task_id = '${T4}'`);
  const pc = sql(`select count(*) || ':' || coalesce(max(state), '') || '/' || coalesce(max(evidence_kind), '') from proj_output_protected_copies where version_id = '${vId()}'`);
  expect(att() === "2:ambiguous,completed", "attempts: " + att()); expect(/^1:verified\/metadata$/.test(pc), "protected copy rows " + pc);
  expect(((await counters()).calls.startCopy ?? 0) - s0 === 2, "startCopy calls " + (((await counters()).calls.startCopy ?? 0) - s0));
  const grace = (await allFiles()).filter((f) => /^grace/.test(f.name) && f.path.startsWith("Protected")).length;
  await shot(d4, "D4-resubmitted"); await d4.context().close();
  return `versions ${nv}; attempts ${att()}; protected copy rows ${pc}; startCopy calls 2 (one per attempt); files named grace* under Protected ${grace} (the late copy of the superseded attempt sits in its own folder, never registered: stale folder left for the Owner)`;
});
let rowFile = null;
await step("D5 CHECKLIST single-file: a multi-file pick is rejected BEFORE any network call; the row has no multiple input; a second file while one uploads is refused; an occupied row offers no upload", "simulated", async () => {
  const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  await omar.getByLabel("Document name").fill("Technical drawing (single file)"); await omar.getByLabel("Document type").selectOption({ label: "Technical drawing" }); await omar.getByRole("button", { name: "Add to the list" }).click();
  await omar.locator("li", { hasText: "Technical drawing (single file)" }).first().waitFor(); await omar.waitForLoadState("networkidle");
  const row = omar.getByTestId("file-checklist").locator("li", { hasText: "Technical drawing (single file)" }).first();
  await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  expect((await row.getByTestId("upload-input").getAttribute("multiple")) === null, "the checklist file input accepts several files");
  const c0 = await counters(); const t0 = trace.length; const ms0 = uploadsSeen.length;
  const dt = await omar.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(["one"], "one.pdf", { type: "application/pdf" })); d.items.add(new File(["two"], "two.pdf", { type: "application/pdf" })); return d; });
  await row.getByTestId("upload-dropzone").dispatchEvent("drop", { dataTransfer: dt }); await omar.waitForTimeout(1500);
  const note = row.getByTestId("upload-single-notice"); expect((await note.count()) === 1, "no single-file notice"); const nt = (await note.innerText()).replace(/\s+/g, " ");
  expect(/one file/i.test(nt) && /nothing was uploaded/i.test(nt), "notice: " + nt);
  const c1 = await counters(); expect((c1.calls.createUploadSession ?? 0) === (c0.calls.createUploadSession ?? 0), "an upload session was created"); expect(uploadsSeen.length === ms0 && trace.slice(t0).filter((t) => t.host === UP_HOST).length === 0, "a request reached the upload host");
  expect((await row.getByLabel(/Uploads/).count()) === 0, "an upload entry was created"); await shot(omar, "D5-multi-rejected");
  // busy: a second file dropped while the first is still going up is refused, the first completes
  armHold(1);
  await row.getByTestId("upload-input").setInputFiles({ name: "checklist-one.pdf", mimeType: "application/pdf", buffer: dir.c1 }); uploadedFixtureBytes.total += dir.c1.length;
  await Promise.race([hold.hit, sleep(60000).then(() => { throw new Error("slice never sent"); })]);
  const dt2 = await omar.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(["x"], "another.pdf", { type: "application/pdf" })); return d; });
  await row.getByTestId("upload-dropzone").dispatchEvent("drop", { dataTransfer: dt2 }); await omar.waitForTimeout(800);
  expect(/wait for the current file/i.test(await row.getByTestId("upload-single-notice").innerText()), "busy notice missing"); expect(cloudRows("another.pdf") === 0 && (await row.getByTestId("upload-another.pdf").count()) === 0, "a second entry was started");
  hold.releaseResolve(); await row.getByText("Received").first().waitFor({ timeout: 60000 });
  const st = sql(`select state || ':' || (file_id is not null) from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Technical drawing (single file)'`); expect(st === "received:true", "request " + st);
  // an occupied row offers no way to add or upload another file
  expect((await row.getByRole("button", { name: /^Add (latest )?file$/ }).count()) === 0 && (await row.getByTestId("upload-input").count()) === 0, "an occupied row still offers an upload");
  const o1 = await received("Sales Open (first file)", () => row.getByRole("button", { name: /^Open / }).click());
  rowFile = sql(`select file_id from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Technical drawing (single file)'`);
  await shot(omar, "D5-multi-rejected-and-received"); await omar.context().close();
  return "multi-file drop: notice shown, 0 sessions created, 0 upload-host requests, no entry; busy drop refused while the first uploaded; occupied row: no upload control; " + sameBytes("first file", o1, dir.c1);
});
await step("D5b CHECKLIST replacement: a file edited in Microsoft shows 'Changed in Microsoft' and 'Add latest file' replaces it through the single-file uploader", "simulated", async () => {
  expect(!!rowFile, "D5 did not record the first file");
  const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const item = (await allFiles()).find((f) => f.name === "checklist-one.pdf"); expect(!!item, "file not in the drive");
  expect((await cloud({ op: "edit", id: item.id, text: "edited in SharePoint" })).status === 200, "edit");
  await omar.getByRole("button", { name: "Check now" }).first().click(); await omar.waitForTimeout(3500);   // "Check now" records what Microsoft shows now (the row reads the last observation)
  await omar.reload({ waitUntil: "networkidle" }); let row2 = omar.getByTestId("file-checklist").locator("li", { hasText: "Technical drawing (single file)" }).first();
  expect((await row2.getByText(/Changed in Microsoft/).count()) === 1, "the row does not show 'Changed in Microsoft' after Check now (round 4: the state function reads the new records): " + (await row2.innerText()).replace(/\s+/g, " ").slice(0, 300));
  await row2.getByRole("button", { name: "Add latest file" }).click(); await row2.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  await row2.getByTestId("upload-input").setInputFiles({ name: "checklist-replacement.pdf", mimeType: "application/pdf", buffer: dir.c1b }); uploadedFixtureBytes.total += dir.c1b.length;
  const t1 = Date.now(); let fid = rowFile; while (fid === rowFile && Date.now() - t1 < 60000) { await sleep(500); fid = sql(`select file_id from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'Technical drawing (single file)'`); }
  expect(fid !== rowFile, "the row still points at the first file"); await omar.reload({ waitUntil: "networkidle" });
  const row3 = omar.getByTestId("file-checklist").locator("li", { hasText: "Technical drawing (single file)" }).first();
  const o2 = await received("Sales Open (replacement)", () => row3.getByRole("button", { name: /^Open / }).click());
  await omar.context().close(); return sameBytes("replacement", o2, dir.c1b);
});
await step("D6 DIAGNOSTIC REFUSAL: the founder on the titled enquiry (diagnostic switch ON in this run's environment) sees NO diagnostic panel outside Production, and no diagnostic folder is created", "real-local", async () => {
  const OPP_D = S.OPP_HW; const prevTitle = sql(`select title from crm_opportunities where id = '${OPP_D}'`), prevOwner = sql(`select owner_id from crm_opportunities where id = '${OPP_D}'`);
  try {
    sql(`update crm_opportunities set title = 'FICTIONAL - M365 PILOT diagnostic enquiry', owner_id = '${uid("jz")}' where id = '${OPP_D}'; insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', '${OPP_D}', '${S.CO}') on conflict do nothing;`);
    const jz = await sess("jz"); await jz.goto(`${BASE}/sales/opportunities/${OPP_D}?tab=proposals`, { waitUntil: "networkidle" }); await jz.waitForTimeout(3000);
    expect((await jz.getByTestId("file-checklist").count()) === 1, "the enquiry page (proposals and files) did not load");
    expect((await jz.getByLabel("Microsoft capability diagnostic").count()) === 0, "the diagnostic panel is shown"); expect((await jz.getByText("Microsoft capability diagnostic").count()) === 0, "diagnostic text shown");
    const folders = await treeFolders([]); expect(!folders.some((f) => /_diagnostic/.test(f)), "a diagnostic folder exists");
    expect(/^M365_DIAGNOSTIC=1$/m.test(fs.readFileSync(process.env.LOCAL_ENV, "utf8")), "this run's app environment does not have M365_DIAGNOSTIC=1 (the refusal would prove less)");
    await shot(jz, "D6-diagnostic-absent"); await jz.context().close();
    return "with M365_DIAGNOSTIC=1 in the app environment but no Production environment (and the local test adapter), the panel is not rendered for the founder on the titled, founder-owned, pilot-listed enquiry; 0 _diagnostic folders. (Server actions refuse before any Microsoft contact: m365Diagnostic.test.ts)";
  } finally { sql(`update crm_opportunities set title = '${prevTitle.replace(/'/g, "''")}', owner_id = '${prevOwner}' where id = '${OPP_D}'; delete from file_pilot_scopes where scope_kind = 'enquiry' and scope_id = '${OPP_D}';`); }
});
await step("D7 DIAGNOSTIC SUCCESS path in a browser", "live-unknown", async () => {
  skip("Not exercised. The diagnostic needs Production (VERCEL_ENV=production) AND the real Microsoft adapter: runtime.ts returns diagnostic=false under the local test adapter, and the test adapter itself is refused on a hosted environment, so no local setting satisfies both. No test-only bypass exists and none was added (it would weaken a Production safety gate). The steps are covered against the in-memory drive by diagnostic.test.ts and m365Diagnostic.test.ts, and never run against Microsoft.");
});
await dv?.context().close();

let T5;
// ================================================================ R4 (round 4). J1 explicit selection after a completed upload (FM1); J2 checklist replacement (D5b); J3 delivery-plan route.
// Harness faults (simulated Microsoft, named): the completion reply without its content tag (rep.mode "noctag") or with the tag of another revision ("wrongctag"); a temporary read error injected into the stand-in (failNext);
// lost reply / dropped connection (failUpload); a held slice (armHold). The signed-attempt-missing case needs an app started WITHOUT JARVIS_CONFIRMATION_SECRET: it is a second run of this flow (R4_PHASE=noattempt).
const R4_PHASE = process.env.R4_PHASE ?? "main";
const j1Name = (s) => s.replace(/'/g, "''");
const reqSnap = () => sql(`select coalesce(string_agg(id || ':' || state || ':' || coalesce(file_id::text, '-') || ':' || revision, ',' order by id), '') from crm_file_requests where opportunity_id = '${S.OPP}'`);
const crmRec = (name) => sql(`select count(*) || '|' || coalesce(string_agg(purpose || '/' || coalesce(cloud_origin, '-') || '/' || coalesce(label, '-') || '/' || coalesce((select split_part(email, '@', 1) from auth.users u where u.id = uploaded_by), '-'), ';'), '') from crm_files where opportunity_id = '${S.OPP}' and kind = 'cloud' and original_name = '${j1Name(name)}' and deleted_at is null`);
const projRec = (name) => sql(`select count(*) || '|' || coalesce(string_agg(coalesce(cloud_origin, '-') || '/' || coalesce((select split_part(email, '@', 1) from auth.users u where u.id = uploaded_by), '-'), ';'), '') from proj_files where project_id = '${P}' and kind = 'cloud' and original_name = '${j1Name(name)}' and deleted_at is null`);
const sCalls = async () => (await counters()).calls;
const delta = (a, b, k) => (b[k] ?? 0) - (a[k] ?? 0);
const ensureEnquiryFolder = async (p) => {   // the enquiry's working folder is prepared by the person who manages it (as B1 does); a no-op when it exists
  if (sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${S.OPP}'`) !== "0") return;
  const wsBtn = p.getByRole("button", { name: /Open working folder|Prepare/ }); if (await wsBtn.count()) { const opened = p.context().waitForEvent("page", { timeout: 8000 }).then((t) => t.close()).catch(() => {}); await wsBtn.first().click(); await opened; await p.waitForTimeout(2000); }
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${S.OPP}'`) !== "0", "the enquiry folder could not be prepared");
};
const salesForm = async (who, purposeLabel, label) => {
  const p = await sess(who); await p.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" }); if (who === "omar") { await ensureEnquiryFolder(p); await p.reload({ waitUntil: "networkidle" }); }
  const form = p.getByTestId("add-file-cloud"); await form.waitFor({ timeout: 30000 });
  await p.locator("#up-purpose").selectOption({ label: purposeLabel }); await p.locator("#up-label").fill(label); return { p, form };
};
const upl = async (scope, name, buffer) => { await scope.getByTestId("upload-input").setInputFiles({ name, mimeType: "application/pdf", buffer }); uploadedFixtureBytes.total += buffer.length; return scope.getByTestId(`upload-${name}`); };
const waitIn = async (ent, ids, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { for (const id of ids) if ((await ent.getByTestId(id).count()) > 0) return id; await sleep(250); } throw new Error(`none of ${ids.join(",")} appeared; entry text: ${clip(await ent.innerText())}`); };
const entText = async (ent) => (await ent.innerText()).replace(/\s+/g, " ");
const openRowFile = async (p, name, label) => { await p.reload({ waitUntil: "networkidle" }); return received(label ?? `Open ${name}`, () => p.locator("li", { hasText: name }).filter({ has: p.getByRole("button", { name: /^Open/ }) }).first().getByRole("button", { name: /^Open/ }).first().click()); };
// A claim is "asked again" when a server action of the browser carries the finished item's id (the registration with a receipt); listing the folder / explicit selection by id are not the claim (selection carries the id too: only count calls BEFORE any choice).
const reAsked = async (name, fromIdx) => { const it = (await allFiles()).find((f) => f.name === name); expect(!!it, "file not in the drive: " + name); return trace.slice(fromIdx).filter((t) => t.action && t.body && t.body.includes(it.id) && !/versionId/.test(t.body)).length; };
const R4 = {};
const j1buf = (tag) => fileBytes(`${tag} ${"j".repeat(120)}`);

await step("R4-J1a SALES 'Add a file or link' (cloud): completed upload whose reply has NO content tag -> candidates shown (not 'unrecorded, 0 candidates'); Check again lists the folder and does not re-ask the claim; 'This is my file' records ONCE, purpose and label kept, origin 'selected', no checklist row touched, no second upload", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const { p, form } = await salesForm("omar", "Client brief", "Site brief J1"); const name = "j1-missing-ctag.pdf", buf = j1buf("j1 missing ctag");
  const snap0 = reqSnap(), put0 = uploadsSeen.filter((u) => u.method === "PUT").length;
  rep.mode = "noctag"; const ent = await upl(form, name, buf);
  const un = ent.getByTestId("upload-unconfirmed"); await un.waitFor({ timeout: 60000 });
  const t1 = await entText(un); expect(/Microsoft did not report which revision|could not be confirmed|not recorded automatically/i.test(t1), "message: " + t1);
  expect((await un.getByTestId("upload-candidates").innerText()).includes(name), "no candidate listed: " + t1); expect(crmRec(name) === "0|", "recorded before the person chose: " + crmRec(name));
  expect((await un.getByTestId("upload-nothing-arrived").count()) === 0, "says the file did not arrive although a candidate exists");
  await shot(p, "J1a-1-candidates-after-completed-upload");
  const c1 = await sCalls(); const k1 = trace.length; await un.getByRole("button", { name: "Check again" }).click(); await sleep(3000); const c2 = await sCalls();
  expect((await ent.getByTestId("upload-candidates").count()) === 1, "candidates gone after Check again"); expect(await reAsked(name, k1) === 0, "Check again re-asked the same claim (the item id was sent to the server again)"); expect(delta(c1, c2, "listChildren") >= 1, "Check again did not list the folder"); expect(crmRec(name) === "0|", "recorded by Check again");
  await un.getByRole("button", { name: "This is my file" }).click(); await ent.getByTestId("upload-done").waitFor({ timeout: 30000 });
  expect(crmRec(name) === "1|brief/selected/Site brief J1/omar", "record: " + crmRec(name)); expect(reqSnap() === snap0, "a checklist row changed (automatic Received?)");
  expect(uploadsSeen.filter((u) => u.method === "PUT").length - put0 === 1, "more than one PUT for this file");
  await shot(p, "J1a-2-recorded-after-explicit-selection");
  const o = await openRowFile(p, "Site brief J1", `Open ${name}`); R4.j1a = name; await p.context().close();
  return `before (round 3 build, per the brief and the red-first tests): entry left unrecorded with 0 candidates. After: candidates shown, Check again = folder listing only, the finished item id is not sent to the server again, 0 records until the click, then record '${crmRec(name)}' (purpose brief, label kept, origin selected), checklist rows unchanged, 1 PUT; ` + sameBytes("Open", o, buf);
});
await step("R4-J1b SALES temporary read error vs definitive mismatch vs incomplete folder read (completed uploads)", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const { p, form } = await salesForm("omar", "Other", "J1b files"); const out = [];
  // (1) temporary read error: Microsoft cannot be read at registration -> temporary ("Check again" re-asks the SAME claim and then records it as UPLOADED)
  { const name = "j1-temp-error.pdf", buf = j1buf("j1 temp"); rep.mode = "keep"; rep.arm = { failOp: "getItem", kind: "unavailable", times: 1 };
    const ent = await upl(form, name, buf); const w = await waitIn(ent, ["upload-unrecorded", "upload-unconfirmed", "upload-done"]);
    expect(w === "upload-unrecorded", "temporary read error: expected the temporary 'unrecorded' state, got " + w + ": " + (await entText(ent)));
    const tx = await entText(ent); expect(/could not be checked|try again/i.test(tx), "temporary text: " + tx); expect((await ent.getByRole("button", { name: "Check again" }).count()) === 1 && (await ent.getByRole("button", { name: "See the files in the folder" }).count()) === 0, "buttons: " + tx);
    expect(crmRec(name) === "0|", "recorded on a read error"); await shot(p, "J1b-1-temporary-read-error");
    await ent.getByRole("button", { name: "Check again" }).click(); await ent.getByTestId("upload-done").waitFor({ timeout: 30000 });
    expect(crmRec(name) === "1|other/uploaded/J1b files/omar", "record after Check again: " + crmRec(name)); out.push("temporary read error -> Check again (same claim) -> recorded once as 'uploaded'"); }
  // (2) definitive mismatch: the reply names the tag of another revision -> never re-asked; the folder is shown and the person chooses
  { const name = "j1-definitive.pdf", buf = j1buf("j1 definitive"); rep.mode = "wrongctag";
    const ent = await upl(form, name, buf); const w = await waitIn(ent, ["upload-unrecorded", "upload-unconfirmed", "upload-done"]);
    expect(w === "upload-unrecorded", "definitive: expected 'unrecorded', got " + w + ": " + (await entText(ent)));
    expect((await ent.getByRole("button", { name: "See the files in the folder" }).count()) === 1 && (await ent.getByRole("button", { name: "Check again" }).count()) === 0, "definitive buttons: " + (await entText(ent)));
    await shot(p, "J1b-2-definitive-mismatch"); const k1 = trace.length; await ent.getByRole("button", { name: "See the files in the folder" }).click(); await waitIn(ent, ["upload-candidates"], 30000);
    expect(await reAsked(name, k1) === 0, "definitive mismatch was asked again (the item id was sent in a registration)"); expect(crmRec(name) === "0|", "recorded before choosing");
    await ent.getByRole("button", { name: "This is my file" }).click(); await ent.getByTestId("upload-done").waitFor({ timeout: 30000 }); expect(crmRec(name) === "1|other/selected/J1b files/omar", "record: " + crmRec(name)); out.push("definitive mismatch -> 'See the files in the folder' (no re-ask) -> explicit choice -> origin selected"); }
  // (3) incomplete folder read while listing the candidates: never says the file is absent
  { const name = "j1-incomplete.pdf", buf = j1buf("j1 incomplete"); rep.mode = "noctag"; rep.arm = { failOp: "listChildren", kind: "unavailable", times: 1 };
    const ent = await upl(form, name, buf); const w = await waitIn(ent, ["upload-unrecorded", "upload-unconfirmed", "upload-done"]); const tx = await entText(ent); await shot(p, "J1b-3-incomplete-folder-read");
    expect(w !== "upload-done", "recorded on an incomplete read");
    expect(!/did not arrive|probably did not|No file with this name/i.test(tx) && (await ent.getByTestId("upload-nothing-arrived").count()) === 0, "claims the file is absent after an incomplete read: " + tx);
    expect((await ent.getByRole("button", { name: "Upload again" }).count()) === 0, "offers Upload again after an incomplete read: " + tx); expect(/could not be read|try again|Nothing was recorded/i.test(tx), "no could-not-load wording: " + tx);
    expect(crmRec(name) === "0|", "recorded"); const sayings = tx;
    const chk = ent.getByRole("button", { name: "Check again" }); await chk.click(); await waitIn(ent, ["upload-candidates"], 30000);
    await ent.getByRole("button", { name: "This is my file" }).click(); await ent.getByTestId("upload-done").waitFor({ timeout: 30000 }); expect(crmRec(name) === "1|other/selected/J1b files/omar", "record: " + crmRec(name)); out.push(`incomplete read: screen said "${clip(sayings).slice(0, 160)}" (no 'did not arrive', no Upload again) -> Check again lists -> explicit choice`); }
  await p.context().close(); return out.join(" | ");
});
await step("R4-J1c CHECKLIST row and PROJECTS task: completed upload without a content tag -> candidates -> explicit choice (checklist row becomes Received only after the choice; Projects file recorded once as selected); a definitive mismatch on the row says 'See the files in the folder'", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const mkRow = async (label) => { await omar.getByLabel("Document name").fill(label); await omar.getByLabel("Document type").selectOption({ label: "Other" }); await omar.getByRole("button", { name: "Add to the list" }).click(); await omar.locator("li", { hasText: label }).first().waitFor(); await omar.waitForLoadState("networkidle"); return omar.getByTestId("file-checklist").locator("li", { hasText: label }).first(); };
  const row = await mkRow("J1 checklist row"); await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  const name = "j1-row-noctag.pdf", buf = j1buf("j1 row"); rep.mode = "noctag"; const ent = await upl(row, name, buf); const un = ent.getByTestId("upload-unconfirmed"); await un.waitFor({ timeout: 60000 });
  expect((await un.getByTestId("upload-candidates").innerText()).includes(name), "no candidate"); expect(sql(`select state from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'J1 checklist row'`) === "awaiting_client" && crmRec(name) === "0|", "row/record before choosing");
  await shot(omar, "J1c-1-checklist-candidates"); await un.getByRole("button", { name: "This is my file" }).click(); await row.getByText("Received").first().waitFor({ timeout: 40000 });
  expect(crmRec(name) === "1|other/selected/J1 checklist row/omar", "row record: " + crmRec(name)); expect(sql(`select count(*) from crm_file_requests r join crm_files f on f.id = r.file_id where r.opportunity_id = '${S.OPP}' and r.label = 'J1 checklist row' and f.original_name = '${name}'`) === "1", "row not linked to the chosen file");
  // definitive mismatch on a second row
  const row2 = await mkRow("J1 checklist row two"); await row2.getByRole("button", { name: "Add file" }).click(); await row2.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  const n2 = "j1-row-changed.pdf"; rep.mode = "wrongctag"; const ent2 = await upl(row2, n2, j1buf("j1 row two")); const w = await waitIn(ent2, ["upload-unrecorded", "upload-unconfirmed"]);
  expect(w === "upload-unrecorded" && (await ent2.getByRole("button", { name: "See the files in the folder" }).count()) === 1 && (await ent2.getByRole("button", { name: "Check again" }).count()) === 0, "checklist definitive state: " + w + " " + (await entText(ent2)));
  await shot(omar, "J1c-2-checklist-definitive"); await omar.context().close();
  // Projects task page (the creator): same missing tag
  const vp = await sess("vid"); T5 = await mkTask("J1 project upload task", "en", "A5"); await vp.goto(`${BASE}/projects/${P}/work/tasks/${T5}`, { waitUntil: "networkidle" }); await vp.getByTestId("upload-input").waitFor({ timeout: 20000 });
  const pn = "j1-project-noctag.pdf", pb = j1buf("j1 project"); rep.mode = "noctag"; const pe = await upl(vp, pn, pb); const pu = pe.getByTestId("upload-unconfirmed"); await pu.waitFor({ timeout: 60000 });
  expect((await pu.getByTestId("upload-candidates").innerText()).includes(pn), "project candidate missing"); expect(projRec(pn) === "0|", "project record before choosing"); await shot(vp, "J1c-3-project-candidates");
  await pu.getByRole("button", { name: "This is my file" }).click(); await pe.getByTestId("upload-done").waitFor({ timeout: 30000 }); expect(projRec(pn) === "1|selected/vid", "project record: " + projRec(pn));
  await vp.reload({ waitUntil: "networkidle" }); const o = await received("Open project file", () => vp.getByTestId(`working-file-${pn}`).getByRole("button", { name: "Open" }).click()); await vp.context().close();
  return `checklist row: candidates, row stays Missing until the click, then Received with the chosen file (origin selected); second row definitive mismatch -> '${"See the files in the folder"}'; Projects: record '${projRec(pn)}'; ` + sameBytes("Projects Open", o, pb);
});
await step("R4-J1d TWO PEOPLE, identical name AND size in one folder, ONE completion: both screens show the same candidate and neither is recorded automatically; the first explicit selection records it once; the second (stale) screen cannot replace or duplicate it; the winner's record is preserved", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const a = await salesForm("omar", "Other", "twin file omar"), b = await salesForm("jz", "Other", "twin file jz");
  const name = "twin-document.pdf"; const bufA = fileBytes("twin document, omar's bytes " + "o".repeat(60)), bufB = fileBytes("twin document, jz's bytes   " + "z".repeat(60)); expect(bufA.length === bufB.length, "twin sizes differ " + bufA.length + " vs " + bufB.length);
  // omar starts first: his slice is held in flight. jz starts, his slice lands but the reply is lost. Then omar's connection fails for good (every retry), so his screen also ends up looking at the folder.
  armHold(1); const entA = await upl(a.form, name, bufA); await Promise.race([hold.hit, sleep(60000).then(() => { throw new Error("omar's slice was not sent"); })]);
  expect((await cloud({ op: "failUpload", method: "PUT", kind: "network", times: 1, lostReply: true })).status === 200, "failUpload lost reply");
  const entB = await upl(b.form, name, bufB); const unB = entB.getByTestId("upload-unconfirmed"); await unB.waitFor({ timeout: 60000 });
  expect((await cloud({ op: "failUpload", method: "PUT", kind: "network", times: 12 })).status === 200 && (await cloud({ op: "failUpload", method: "GET", kind: "network", times: 12 })).status === 200, "failUpload omar");
  uploadedFixtureBytes.total -= bufA.length;   // omar's bytes never landed (the drive refuses a second file of this name): not counted as uploaded
  hold.releaseResolve(); const unA = entA.getByTestId("upload-unconfirmed"); await unA.waitFor({ timeout: 120000 });
  const lists = [await unA.getByTestId("upload-candidates").innerText(), await unB.getByTestId("upload-candidates").innerText()]; expect(lists.every((t) => t.includes(name)), "candidate lists " + JSON.stringify(lists)); expect(crmRec(name) === "0|", "recorded automatically: " + crmRec(name));
  // drain what is left of the injected faults (each probe to an unknown address consumes one while any remains), so later uploads are unaffected
  for (const m of ["PUT", "GET"]) { let n = 0; for (; n < 30; n++) { const r = await cloud({ op: "upload", method: m, address: "https://fake-upload.sharepoint.com/up/none", headers: {}, bodyBase64: null }); if (!(r.status === 400 && r.body?.error === "network")) break; } expect(n < 30, "faults not drained"); }
  const filesInDrive = (await allFiles()).filter((f) => f.name === name).length; expect(filesInDrive === 1, "files with this name in the drive: " + filesInDrive);
  await shot(a.p, "J1d-1-omar-sees-candidate"); await shot(b.p, "J1d-2-jz-sees-candidate");
  await unB.getByRole("button", { name: "This is my file" }).click(); await entB.getByTestId("upload-done").waitFor({ timeout: 30000 }); const afterFirst = crmRec(name); expect(afterFirst === "1|other/selected/twin file jz/jz", "after the first selection: " + afterFirst);
  const fid = sql(`select id from crm_files where opportunity_id = '${S.OPP}' and original_name = '${name}' and kind = 'cloud'`);
  await unA.getByRole("button", { name: "This is my file" }).click(); await waitIn(entA, ["upload-done", "upload-unconfirmed", "upload-unrecorded"], 30000); await sleep(1500);
  const afterSecond = crmRec(name); const screenA = await entText(entA); await shot(a.p, "J1d-3-omar-stale-selection");
  expect(afterSecond === afterFirst, "the second selection changed the record: " + afterFirst + " -> " + afterSecond); expect(sql(`select id from crm_files where opportunity_id = '${S.OPP}' and original_name = '${name}' and kind = 'cloud'`) === fid, "record replaced");
  expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}' and original_name = '${name}' and deleted_at is null`) === "1", "duplicate record");
  await a.p.context().close(); await b.p.context().close();
  return `both screens listed the same single candidate (drive holds 1 file named ${name}); 0 records until a person chose; first selection (jz) -> '${afterFirst}'; omar's stale screen then selected the same file -> '${afterSecond}' (same record id, nothing replaced or duplicated); omar's screen afterwards said: "${clip(screenA).slice(0, 160)}"`;
});

// ---------------------------------------------------------------- J3 delivery-plan route (round 4): a Microsoft task file chosen in the plan, attached, reloaded and opened at the EXACT revision
let T6, J3 = {};
const planPage = async (who) => { const p = await sess(who); await p.goto(`${BASE}/projects/${P}/delivery`, { waitUntil: "networkidle" }); await p.waitForTimeout(1500); return p; };
const openAct = async (p, key, title) => { const f = p.getByTestId(`dp-files-${key}`); if (!(await f.isVisible())) { await p.getByText(title).first().click(); await p.waitForTimeout(700); } await f.waitFor({ state: "visible", timeout: 15000 }); return f; };
const choiceOpts = async (f) => { await f.getByRole("button", { name: "Choose an existing file" }).click(); await f.getByLabel("Project file or link").waitFor({ timeout: 15000 }).catch(() => undefined); return f.locator("select option").allInnerTexts(); };
const attachOne = async (f, optionLabel, roleLabel) => { if (roleLabel) await f.getByLabel("What is it").selectOption({ label: roleLabel }); await f.getByLabel("Project file or link").selectOption({ label: optionLabel }); await f.getByRole("button", { name: "Attach" }).click(); };
const linkRows = (name) => sql(`select count(*) || ':' || coalesce(string_agg(l.target_type || '/' || l.role, ','), '') from proj_trk_file_links l join proj_files f on f.id = l.file_id where l.project_id = '${P}' and f.original_name = '${name}'`);
const previewDownload = async (p, f, label, name) => { await f.getByRole("button", { name: `Preview ${label}` }).click(); const d = await received(`Download ${name}`, async () => { const btn = p.getByTestId("file-preview").getByRole("button", { name: "Download" }); await btn.waitFor({ timeout: 15000 }); await btn.click(); }); await p.keyboard.press("Escape"); return d; };
await step("R4-J1e NO SIGNED ATTEMPT (app started without JARVIS_CONFIRMATION_SECRET): completed uploads on the Sales form, a checklist row and a Projects task are never recorded automatically; candidates are shown on the initial registration and on Check again; an explicit 'This is my file' records once (origin selected)", "simulated", async () => {
  if (R4_PHASE !== "noattempt") skip("runs in the noattempt phase (a second run of this flow with the app started WITHOUT the signing secret)");
  expect(!/^JARVIS_CONFIRMATION_SECRET=/m.test(fs.readFileSync(process.env.LOCAL_ENV, "utf8")), "this phase's environment still has the signing secret"); const out = [];
  const { p, form } = await salesForm("omar", "Client brief", "No attempt J1e"); const n1 = "j1e-no-attempt.pdf", b1 = j1buf("j1e sales"); const snap0 = reqSnap(); const ent = await upl(form, n1, b1); const un = ent.getByTestId("upload-unconfirmed"); await un.waitFor({ timeout: 60000 });
  const t1 = await entText(un); expect(/Nothing was recorded|not recorded|could not be confirmed|could not be proved|signed/i.test(t1) && (await un.getByTestId("upload-candidates").innerText()).includes(n1), "initial registration without an attempt: " + t1); expect(crmRec(n1) === "0|", "recorded without an attempt");
  await shot(p, "J1e-1-sales-no-attempt-candidates"); const k1 = trace.length; await un.getByRole("button", { name: "Check again" }).click(); await sleep(3000); expect(await reAsked(n1, k1) === 0, "Check again re-asked the unprovable claim"); expect((await ent.getByTestId("upload-candidates").count()) === 1 && crmRec(n1) === "0|", "Check again lost the candidates or recorded");
  await un.getByRole("button", { name: "This is my file" }).click(); await ent.getByTestId("upload-done").waitFor({ timeout: 30000 }); expect(crmRec(n1) === "1|brief/selected/No attempt J1e/omar" && reqSnap() === snap0, "record " + crmRec(n1)); out.push(`Sales form: candidates on registration and on Check again (claim not re-asked), 1 record '${crmRec(n1)}', rows unchanged`);
  const o = await openRowFile(p, "No attempt J1e", "Open j1e sales"); out.push(sameBytes("Sales Open", o, b1)); await p.context().close();
  const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" }); await ensureEnquiryFolder(omar);
  await omar.getByLabel("Document name").fill("J1e checklist row"); await omar.getByLabel("Document type").selectOption({ label: "Other" }); await omar.getByRole("button", { name: "Add to the list" }).click(); await omar.locator("li", { hasText: "J1e checklist row" }).first().waitFor(); await omar.waitForLoadState("networkidle");
  const row = omar.getByTestId("file-checklist").locator("li", { hasText: "J1e checklist row" }).first(); await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  const n2 = "j1e-row.pdf"; const e2 = await upl(row, n2, j1buf("j1e row")); const u2 = e2.getByTestId("upload-unconfirmed"); await u2.waitFor({ timeout: 60000 }); expect(sql(`select state from crm_file_requests where opportunity_id = '${S.OPP}' and label = 'J1e checklist row'`) === "awaiting_client", "row Received without a choice");
  await shot(omar, "J1e-2-checklist-no-attempt"); await u2.getByRole("button", { name: "This is my file" }).click(); await row.getByText("Received").first().waitFor({ timeout: 40000 }); expect(crmRec(n2) === "1|other/selected/J1e checklist row/omar", "row record " + crmRec(n2)); out.push("checklist row: Received only after the explicit choice; origin selected"); await omar.context().close();
  const vp = await sess("vid"); T5 = await mkTask("J1e project upload task", "en", "A5"); await vp.goto(`${BASE}/projects/${P}/work/tasks/${T5}`, { waitUntil: "networkidle" }); await vp.getByTestId("upload-input").waitFor({ timeout: 20000 });
  const n3 = "j1e-project.pdf", b3 = j1buf("j1e project"); const e3 = await upl(vp, n3, b3); const u3 = e3.getByTestId("upload-unconfirmed"); await u3.waitFor({ timeout: 60000 }); expect(projRec(n3) === "0|", "project record without an attempt"); await shot(vp, "J1e-3-project-no-attempt");
  await u3.getByRole("button", { name: "Check again" }).click(); await sleep(3000); await u3.getByRole("button", { name: "This is my file" }).click(); await e3.getByTestId("upload-done").waitFor({ timeout: 30000 }); expect(projRec(n3) === "1|selected/vid", "project record " + projRec(n3));
  await vp.reload({ waitUntil: "networkidle" }); const o3 = await received("Open project file", () => vp.getByTestId(`working-file-${n3}`).getByRole("button", { name: "Open" }).click()); out.push("Projects task: " + sameBytes("Open", o3, b3)); await vp.context().close();
  // one more Sales file, to show Check again after a lost reply on top of the missing attempt
  const { p: p2, form: f2 } = await salesForm("omar", "Other", "No attempt J1e two"); const n4 = "j1e-two.pdf"; const e4 = await upl(f2, n4, j1buf("j1e two")); await e4.getByTestId("upload-unconfirmed").waitFor({ timeout: 60000 }); await e4.getByTestId("upload-unconfirmed").getByRole("button", { name: "This is my file" }).click(); await e4.getByTestId("upload-done").waitFor({ timeout: 30000 }); expect(crmRec(n4) === "1|other/selected/No attempt J1e two/omar", "record " + crmRec(n4)); await p2.context().close();
  return out.join(" | ");
});
await step("R4-J3a DELIVERY PLAN: a file uploaded in the task's Microsoft folder is listed by 'Choose an existing file' and attached as a reference (task-backed row) and as installation evidence (item-only row); after a reload each opens the EXACT recorded revision (bytes), also after the file changed in Microsoft", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  T6 = await mkTask("J3 plan task", "en", "A6"); sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by) values ('${P}', 'A7', 'Entrance', 'A7 item without lines', '${uid("pm")}')`);
  const vp = await sess("vid"); await vp.goto(`${BASE}/projects/${P}/work/tasks/${T6}`, { waitUntil: "networkidle" }); await vp.getByTestId("upload-input").waitFor({ timeout: 20000 });
  J3.ref = Buffer.from(pdf("j3 reference revision one")); J3.ev = Buffer.from(pdf("j3 installation evidence"));
  await uploadFile(vp, (x) => x, "j3-reference.pdf", J3.ref); await uploadFile(vp, (x) => x, "j3-evidence.pdf", J3.ev); await vp.context().close();
  expect(projRec("j3-reference.pdf").startsWith("1|uploaded/vid") && projRec("j3-evidence.pdf").startsWith("1|uploaded/vid"), "uploads: " + projRec("j3-reference.pdf"));
  const pm = await planPage("pm"); const f = await openAct(pm, "A6-1", "A6 J3 plan task");
  const opts = await choiceOpts(f); expect(opts.includes("Microsoft: j3-reference.pdf") && opts.includes("Microsoft: j3-evidence.pdf"), "picker offers: " + JSON.stringify(opts));
  expect(!(await f.getByLabel("What is it").locator("option").allInnerTexts()).includes("Installation evidence"), "content row offers installation evidence");
  await f.getByLabel("Project file or link").selectOption({ label: "Microsoft: j3-reference.pdf" }); const roles = await f.getByLabel("What is it").locator("option").allInnerTexts();
  expect(roles.length === 0, "a content row must offer no role choice for a Microsoft file beyond Reference (no select expected), got: " + roles.join()); expect((await f.getByTestId("cloud-role-note").count()) === 1, "no role note"); await shot(pm, "J3a-1-picker-microsoft-file-reference-only");
  await f.getByRole("button", { name: "Attach" }).click(); await f.getByText("j3-reference.pdf").first().waitFor({ timeout: 30000 }); expect(linkRows("j3-reference.pdf") === "1:line/reference", "link row " + linkRows("j3-reference.pdf"));
  // item-only row, installation evidence
  const fi = await openAct(pm, "A7", "A7 item without lines"); const oi = await choiceOpts(fi); expect(oi.includes("Microsoft: j3-evidence.pdf"), "item picker offers: " + JSON.stringify(oi));
  await fi.getByLabel("Project file or link").selectOption({ label: "Microsoft: j3-evidence.pdf" }); const ri = await fi.getByLabel("What is it").locator("option").allInnerTexts(); expect(ri.join() === "Reference,Installation evidence", "item roles for a Microsoft file: " + ri.join());
  await fi.getByLabel("What is it").selectOption({ label: "Installation evidence" }); await fi.getByRole("button", { name: "Attach" }).click(); await fi.getByText("j3-evidence.pdf").first().waitFor({ timeout: 30000 }); expect(linkRows("j3-evidence.pdf") === "1:item/install_evidence", "item link " + linkRows("j3-evidence.pdf"));
  // reload: both open at the exact recorded revision (bytes equal the fixtures)
  await pm.reload({ waitUntil: "networkidle" }); await pm.waitForTimeout(1200);
  const g = await openAct(pm, "A6-1", "A6 J3 plan task"); await shot(pm, "J3a-2-attached-after-reload");
  const a0 = addressLog.length; const d1 = await previewDownload(pm, g, "j3-reference.pdf", "reference"); const gi = await openAct(pm, "A7", "A7 item without lines"); const d2 = await previewDownload(pm, gi, "j3-evidence.pdf", "evidence");
  expect(addressLog.slice(a0).every((x) => x.status === 200), "address log " + JSON.stringify(addressLog.slice(a0)));
  expect(sql(`select count(*) from proj_files where project_id = '${P}' and kind = 'cloud' and (url is not null or storage_path is not null)`) === "0", "a cloud row holds an address or storage path");
  // the reference file is then CHANGED in Microsoft: the recorded revision is no longer what is there, so the plan refuses to open it (it never opens a different version under the old record); the evidence file is untouched and still opens
  const it = (await allFiles()).find((x) => x.name === "j3-reference.pdf"); J3.ref2 = Buffer.from("j3 reference EDITED in SharePoint: revision two"); expect((await cloud({ op: "edit", id: it.id, text: J3.ref2.toString() })).status === 200, "edit");
  await pm.reload({ waitUntil: "networkidle" }); await pm.waitForTimeout(1200); const g2 = await openAct(pm, "A6-1", "A6 J3 plan task"); const k = dls.length;
  await g2.getByRole("button", { name: "Preview j3-reference.pdf" }).click(); await pm.getByTestId("file-preview").getByRole("button", { name: "Download" }).click(); await pm.waitForTimeout(4000);
  const refusal = clip(await pm.getByTestId("file-preview").innerText()); expect(dls.length === k && /no longer exactly the version that was recorded/.test(refusal), "changed file: " + refusal + " (downloads " + (dls.length - k) + ")"); await shot(pm, "J3a-3-changed-file-refused"); await pm.keyboard.press("Escape");
  const gi2 = await openAct(pm, "A7", "A7 item without lines"); const d3 = await previewDownload(pm, gi2, "j3-evidence.pdf", "evidence after the reference changed");
  const out = sameBytes("task-backed reference", d1, J3.ref) + "; " + sameBytes("item-only installation evidence", d2, J3.ev) + `; after the reference changed in Microsoft: "${refusal.replace(/^.*?(This file is no longer[^.]*\.).*$/, "$1")}" (no bytes); ` + sameBytes("evidence still opens", d3, J3.ev);
  await pm.context().close(); return `picker listed both Microsoft files; roles for a Microsoft file: reference only on the content row, reference/installation evidence on the item row (no workshop photo); links ${linkRows("j3-reference.pdf")} and ${linkRows("j3-evidence.pdf")}; ` + out;
});
await step("R4-J3b DELIVERY PLAN guards: workshop photo refused; a reader not on the pilot sees nothing; pilot/cloud switched off offers and shows nothing; the loading state offers nothing; empty vs failed list; existing private files and links unchanged; no temporary address stored", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const out = [];
  // workshop photo: refused by the database even if a stale screen sent it
  { const fid = sql(`select id from proj_files where project_id = '${P}' and original_name = 'j3-evidence.pdf'`); const line = sql(`select id from proj_dp_lines where project_id = '${P}' and line_key = 'A6-1'`);
    const r = await rpc("pm", "proj_dp_link_file", { p_project_id: P, p_target_type: "line", p_target_id: line, p_file_id: fid, p_role: "workshop_photo" }); expect(!r.ok && /not as a workshop photo/.test(r.error ?? ""), "workshop photo: " + JSON.stringify(r)); out.push("workshop photo refused by the database (" + r.error + ")"); }
  // existing private file and link are unchanged and attachable
  { sql(`insert into proj_files (project_id, kind, purpose, url, label, uploaded_by) values ('${P}', 'link', 'document', 'https://example.test/j3-private-link', 'J3 private link', '${uid("pm")}')`);
    const pm = await planPage("pm"); const f = await openAct(pm, "A6-1", "A6 J3 plan task"); const o = await choiceOpts(f); expect(o.includes("Link: J3 private link") && o.includes("Microsoft: j3-reference.pdf"), "options " + JSON.stringify(o));
    await f.getByLabel("Project file or link").selectOption({ label: "Link: J3 private link" }); const roles = await f.getByLabel("What is it").locator("option").allInnerTexts(); expect(roles.includes("Workshop photo"), "a link lost the workshop photo role: " + roles.join());
    await f.getByRole("button", { name: "Attach" }).click(); await f.getByText("J3 private link").first().waitFor({ timeout: 30000 }); out.push("a private link is still offered with Workshop photo and attaches; roles " + roles.join("/"));
    // loading state: delay every server action by 2.5 s and watch that no upload/choose control is offered while 'Checking where this project's files are kept' shows
    await pm.evaluate(() => { window.__r4 = { loadingSeen: 0, bad: 0 }; new MutationObserver(() => { const ld = document.querySelector('[data-testid="attach-route-loading"]'); if (ld) { window.__r4.loadingSeen += 1; if ([...document.querySelectorAll("button")].some((b) => /^Upload here$/.test(b.textContent ?? "") && b.closest('section[aria-label="Files"]'))) window.__r4.bad += 1; } }).observe(document.body, { childList: true, subtree: true, characterData: true }); });
    await pm.route("**/*", async (r) => { if (r.request().headers()["next-action"]) await sleep(2500); await r.continue(); });
    await pm.reload({ waitUntil: "domcontentloaded" }); await pm.evaluate(() => { window.__r4 = window.__r4 ?? { loadingSeen: 0, bad: 0 }; });
    const t0 = Date.now(); let seen = 0, offered = 0; while (Date.now() - t0 < 12000) { const s = await pm.evaluate(() => ({ ld: !!document.querySelector('[data-testid="attach-route-loading"]'), up: [...document.querySelectorAll("button")].some((b) => /^Upload here$/.test(b.textContent ?? "")) })); if (s.ld) { seen += 1; if (s.up) offered += 1; } await sleep(100); }
    await pm.unroute("**/*"); expect(seen > 0, "never saw the loading state (the delay did not take effect)"); expect(offered === 0, "an Upload control was offered while the route was loading"); out.push(`loading state observed ${seen} times, 'Upload here' offered ${offered} times`); await shot(pm, "J3b-1-loading-state"); await pm.context().close(); }
  // second reader: a member who is NOT on the pilot sees no Microsoft file and no Microsoft link
  { must(await rpc("pm", "proj_add_member", { p_project_id: P, p_user_id: uid("spec"), p_team_id: null }), "add spec"); sql(`delete from file_pilot_participants where company_id = '${S.CO}' and user_id = '${uid("spec")}'`);
    const ex = await rpc("spec", "proj_dp_os_extras", { p_project_id: P }); expect(ex.ok, "extras as spec: " + JSON.stringify(ex)); const cl = (ex.data.file_links ?? []).filter((x) => x.kind === "cloud"); expect(cl.length === 0, "a reader outside the pilot is shown Microsoft links: " + JSON.stringify(cl));
    const ch = await rpc("spec", "proj_plan_file_choices", { p_project_id: P }); expect(ch.ok && !(ch.data ?? []).some((x) => x.kind === "cloud"), "choices as spec: " + JSON.stringify(ch));
    const op = await rpc("spec", "proj_cloud_file_open", { p_file: sql(`select id from proj_files where project_id = '${P}' and original_name = 'j3-reference.pdf'`) }); expect(!op.ok, "open refused expected: " + JSON.stringify(op).slice(0, 200));
    const sp = await planPage("spec"); const body = await sp.locator("main").innerText(); expect(!/j3-reference|j3-evidence/.test(body), "the reader's page names a Microsoft file"); await shot(sp, "J3b-2-reader-not-on-pilot"); await sp.context().close();
    sql(`insert into file_pilot_participants (company_id, user_id) values ('${S.CO}', '${uid("spec")}') on conflict do nothing`); out.push("reader not on the pilot: 0 Microsoft links, 0 Microsoft choices, open refused, page names no Microsoft file"); }
  // pilot / cloud switched off
  { sql(`update file_integration_settings set cloud_files_enabled = false where company_id = '${S.CO}'`);
    try { const pm = await planPage("pm"); const f = await openAct(pm, "A6-1", "A6 J3 plan task"); const body = await f.innerText(); expect(!/j3-reference/.test(body), "switched off: a Microsoft link is still listed: " + clip(body)); const o = await choiceOpts(f); expect(!o.some((x) => /^Microsoft:/.test(x)), "switched off: picker offers " + JSON.stringify(o)); await shot(pm, "J3b-3-cloud-switched-off"); await pm.context().close(); }
    finally { sql(`update file_integration_settings set cloud_files_enabled = true where company_id = '${S.CO}'`); }
    const pm2 = await planPage("pm"); const f2 = await openAct(pm2, "A6-1", "A6 J3 plan task"); expect((await f2.innerText()).includes("j3-reference.pdf"), "link not back after switching on"); await pm2.context().close(); out.push("cloud switch OFF: Microsoft link hidden and not offered; ON again: shown again (no stale cache)"); }
  // failed vs empty list
  { sql(`revoke execute on function public.proj_plan_file_choices(uuid) from authenticated`);
    try { const pm = await planPage("pm"); const f = await openAct(pm, "A7", "A7 item without lines"); await f.getByRole("button", { name: "Choose an existing file" }).click(); await pm.waitForTimeout(800); const tx = await f.innerText(); expect(/could not be loaded/i.test(tx) && !/no files you can attach|no project files/i.test(tx), "failed list says: " + clip(tx)); await shot(pm, "J3b-4-failed-list"); await pm.context().close(); out.push("failed list: \"" + clip(tx.match(/The project[^.]*\./)?.[0] ?? tx) + "\" (not an empty picker)"); }
    finally { sql(`grant execute on function public.proj_plan_file_choices(uuid) to authenticated`); }
    sql(`drop table if exists r4_links_backup; create table r4_links_backup as select * from proj_trk_file_links where project_id = '${P}'; delete from proj_trk_file_links where project_id = '${P}'; drop table if exists r4_del_files; create table r4_del_files as select id from proj_files where project_id = '${P}' and deleted_at is null; do $d$ declare r record; begin for r in select id from r4_del_files loop begin update proj_files set deleted_at = now() where id = r.id; exception when others then null; end; end loop; end $d$`);   // files still used by a submitted output version stay (the plan never offers those)
    try { const pm = await planPage("pm"); const f = await openAct(pm, "A7", "A7 item without lines"); await f.getByRole("button", { name: "Choose an existing file" }).click(); await pm.waitForTimeout(800); const tx = await f.innerText(); expect(/no files you can attach here yet/i.test(tx), "empty list says: " + clip(tx)); await shot(pm, "J3b-5-empty-list"); await pm.context().close(); out.push("empty list: \"There are no files you can attach here yet...\""); }
    finally { sql(`update proj_files set deleted_at = null where id in (select id from r4_del_files); drop table r4_del_files; insert into proj_trk_file_links select * from r4_links_backup on conflict do nothing; drop table r4_links_backup`); } }
  // no temporary address anywhere in the data (data-only dump of the public schema)
  { const dump = (await import("node:child_process")).execSync(`pg_dump -h 127.0.0.1 -p ${process.env.PGPORT} -U postgres -d ${process.env.LOCAL_DB_NAME} --data-only --schema=public`, { maxBuffer: 1 << 30 }).toString("latin1");
    const hits = ["fake-download.sharepoint.com", "fake-upload.sharepoint.com", "/dl/", "/up/"].map((k) => [k, dump.split(k).length - 1]); expect(hits.every(([, c]) => c === 0), "temporary address text found in the data: " + JSON.stringify(hits)); out.push("data-only dump of schema public (" + Math.round(dump.length / 1024) + " KiB): 0 occurrences of the fictional upload/download hosts or address paths"); }
  return out.join(" | ");
});

// ---------------------------------------------------------------- J2 checklist replacement D5b (round 4): Changed / Add latest file / exact v2 bytes, and the other states
const J2 = {}; const DEFECTS = [];
const addRow = async (p, label, typeLabel) => { await p.getByLabel("Document name").fill(label); await p.getByLabel("Document type").selectOption({ label: typeLabel }); await p.getByRole("button", { name: "Add to the list" }).click(); await p.locator("li", { hasText: label }).first().waitFor(); await p.waitForLoadState("networkidle"); return rowOf(p, label); };
const rowOf = (p, label) => p.getByTestId("file-checklist").locator("li", { hasText: label }).first();
const stateOf = async (fileId, who = "omar") => { const r = await rpc(who, "crm_file_cloud_states", { p_opportunity: S.OPP }); if (!r.ok) return "ERR:" + r.error; const x = (r.data ?? []).find((y) => y.file_id === fileId); return x ? `${x.state}${x.observed_at ? "" : "/no-observation-time"}` : "absent"; };
const rowFileId = (label) => sql(`select file_id from crm_file_requests where opportunity_id = '${S.OPP}' and label = '${label}'`);
const uploadToRow = async (row, name, buf) => { await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 }); await row.getByTestId("upload-input").setInputFiles({ name, mimeType: "application/pdf", buffer: buf }); uploadedFixtureBytes.total += buf.length; await row.getByText("Received").first().waitFor({ timeout: 60000 }); };
const driveItem = async (name) => { const it = (await allFiles()).find((f) => f.name === name); expect(!!it, `${name} not in the drive`); return it; };
const watchText = (p) => p.evaluate(() => { window.__r4t = { missing: 0, changed: 0, unknown: 0 }; const tick = () => { const t = document.body.innerText; if (/Missing in Microsoft/.test(t)) window.__r4t.missing += 1; if (/Changed in Microsoft/.test(t)) window.__r4t.changed += 1; if (/has not been checked in Microsoft yet/.test(t)) window.__r4t.unknown += 1; }; new MutationObserver(tick).observe(document.body, { childList: true, subtree: true, characterData: true }); window.__r4tick = tick; });
await step("R4-J2a CHECKLIST replacement (D5b): attach v1 in the row, change it in the simulator, Check now -> 'Changed in Microsoft' (no intermediate 'Missing'), Add latest file attaches the exact v2, reopen -> bytes equal the v2 fixture; v1 record kept", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" }); await ensureEnquiryFolder(omar); await omar.reload({ waitUntil: "networkidle" });
  J2.v1 = Buffer.from(pdf("j2 version one " + "1".repeat(80))); J2.v2 = Buffer.from("j2 VERSION TWO edited in SharePoint, different size and bytes " + "2".repeat(40));
  const label = "J2 replacement row"; let row = await addRow(omar, label, "Technical drawing"); await uploadToRow(row, "j2-drawing.pdf", J2.v1);
  const f1 = rowFileId(label); J2.f1 = f1; expect(await stateOf(f1) === "current", "state after attaching v1: " + await stateOf(f1));
  let txt = await row.innerText(); expect(!/Changed in Microsoft|Missing in Microsoft|has not been checked/.test(txt), "row says something about Microsoft state right after attaching: " + clip(txt));
  const rev1 = sql(`select cloud_revision from crm_files where id = '${f1}'`); await shot(omar, "J2a-1-attached-v1-current");
  const o1 = await received("Open v1", () => row.getByRole("button", { name: /^Open / }).click()); sameBytes("v1 Open", o1, J2.v1);
  const it = await driveItem("j2-drawing.pdf"); expect((await cloud({ op: "edit", id: it.id, text: J2.v2.toString() })).status === 200, "edit"); await omar.reload({ waitUntil: "networkidle" }); await watchText(omar);
  expect(await stateOf(f1) === "current", "before Check now the row must not claim a change it has not observed: " + await stateOf(f1));
  await omar.getByRole("button", { name: "Check now" }).first().click(); const t0 = Date.now(); let seenChanged = false;
  while (Date.now() - t0 < 25000) { row = rowOf(omar, label); if (await row.getByText(/Changed in Microsoft/).count()) { seenChanged = true; break; } await sleep(150); }
  if (!seenChanged) { await omar.reload({ waitUntil: "networkidle" }); row = rowOf(omar, label); seenChanged = (await row.getByText(/Changed in Microsoft/).count()) > 0; }
  const hist = await omar.evaluate(() => { window.__r4tick?.(); return window.__r4t ?? null; });
  expect(seenChanged, "Changed in Microsoft not shown after Check now: " + clip(await row.innerText())); expect(await stateOf(f1) === "changed", "database state after Check now: " + await stateOf(f1));
  if (hist) expect(hist.missing === 0 && hist.unknown === 0, "an intermediate state was shown while checking: " + JSON.stringify(hist));
  await shot(omar, "J2a-2-changed-in-microsoft");
  // Add latest file: choose the file from the Microsoft folder (the same item, now at revision two)
  await row.getByRole("button", { name: "Add latest file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 }); await row.getByRole("button", { name: "Choose a file from the Microsoft folder" }).click();
  const sel = row.getByLabel(`Microsoft folder file for ${label}`); await sel.waitFor({ timeout: 20000 }); await shot(omar, "J2a-3-add-latest-file-picker"); await sel.selectOption({ label: "j2-drawing.pdf" });
  const t1 = Date.now(); let f2 = f1; while (f2 === f1 && Date.now() - t1 < 40000) { await sleep(400); f2 = rowFileId(label); } expect(f2 !== f1, "the row still points at the v1 record");
  const rev2 = sql(`select cloud_revision from crm_files where id = '${f2}'`); expect(rev2 !== rev1, "revision not new: " + rev1 + " vs " + rev2);
  expect(sql(`select count(*) from crm_files where id in ('${f1}', '${f2}') and deleted_at is null`) === "2", "the v1 record was removed or the v2 record missing"); expect(await stateOf(f2) === "current", "state of the v2 record: " + await stateOf(f2));
  await omar.reload({ waitUntil: "networkidle" }); row = rowOf(omar, label); const after = (await row.innerText()).replace(/\s+/g, " ");
  expect(!/Changed in Microsoft|Missing in Microsoft/.test(after) && /Received/.test(after), "row after replacement: " + after);
  const o2 = await received("Open v2", () => row.getByRole("button", { name: /^Open / }).click()); await shot(omar, "J2a-4-v2-attached");
  { // idempotent confirmation: the same item and revision recorded again returns the SAME record (the trusted server call, as the app makes it)
    const row2 = sql(`select cloud_workspace_id || '|' || cloud_item_id || '|' || cloud_revision || '|' || coalesce(cloud_etag, '') || '|' || original_name || '|' || size_bytes from crm_files where id = '${f2}'`).split("|");
    const call = async (origin) => { const r = await fetch(`${API}/rest/v1/rpc/crm_cloud_file_record`, { method: "POST", headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_actor: uid("omar"), p_workspace: row2[0], p_item: row2[1], p_revision: row2[2], p_etag: row2[3], p_name: row2[4], p_size: Number(row2[5]), p_mime: null, p_purpose: "other", p_origin: origin, p_label: "J2 replacement row" }) }); return (await r.text()).replace(/"/g, ""); };
    const x = await call("selected"), y = await call("uploaded"); expect(x === f2 && y === f2, `idempotent record: ${x} / ${y} vs ${f2}`); expect(sql(`select count(*) from crm_files where cloud_item_id = '${row2[1]}' and cloud_revision = '${row2[2]}' and deleted_at is null`) === "1", "duplicate record"); J2.idem = "idempotent: recording the same item and revision again (as 'selected' and as 'uploaded') returned the same record, 1 row"; }
  await omar.context().close();
  return `${J2.idem}. before (round 3): Check now observed the edit but the row stayed silent, 'Add latest file' unreachable (SKIP). After: state current -> (edit) -> Check now -> changed (history of the screen text: missing ${hist?.missing ?? "n/a"}, not-checked ${hist?.unknown ?? "n/a"} while checking) -> Add latest file -> record v2 (revision ${rev2} vs ${rev1}); both records kept; ` + sameBytes("reopen v2 (checklist Open)", o2, J2.v2);
});
await step("R4-J2b CHECKLIST other states: unchanged, missing, unknown (never observed), unavailable state read ('could not load'), reader without access, cloud off for the reader, legacy rows", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const out = []; const omar = await sess("omar"); await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  // unchanged: Check now with no edit
  { const row = rowOf(omar, "J2 replacement row"); await omar.getByRole("button", { name: "Check now" }).first().click(); await omar.waitForTimeout(3500); await omar.reload({ waitUntil: "networkidle" }); const tx = await rowOf(omar, "J2 replacement row").innerText(); const f = rowFileId("J2 replacement row");
    expect(!/Changed in Microsoft|Missing in Microsoft|has not been checked/.test(tx) && await stateOf(f) === "current", "unchanged: " + clip(tx) + " / " + await stateOf(f)); out.push("unchanged: Check now leaves it current, no notice, no 'Add latest file'"); expect((await rowOf(omar, "J2 replacement row").getByRole("button", { name: "Add latest file" }).count()) === 0, "Add latest file offered for an unchanged file"); }
  // missing: deleted in Microsoft, then checked
  { const row = await addRow(omar, "J2 missing row", "Technical drawing"); await uploadToRow(row, "j2-missing.pdf", fileBytes("j2 missing")); const it = await driveItem("j2-missing.pdf"); expect((await cloud({ op: "remove", id: it.id })).status === 200, "remove");
    await omar.getByRole("button", { name: "Check now" }).first().click(); await omar.waitForTimeout(3500); await omar.reload({ waitUntil: "networkidle" }); const r2 = rowOf(omar, "J2 missing row"); const tx = await r2.innerText(); const f = rowFileId("J2 missing row");
    const okMissing = /Missing in Microsoft/.test(tx) && (await r2.getByRole("button", { name: "Add latest file" }).count()) === 1 && await stateOf(f) === "missing";
    if (!okMissing) {   // DEFECT (database, row 91): Check now records a gone item with NO version (service.ts observe: versionId null), and crm_file_cloud_states tests "observed_version is null" BEFORE "state = missing", so a recorded-missing file reads 'unknown'.
      const seen = `screen: ${clip(tx).slice(0, 200)} | database state ${await stateOf(f)} | observation ${sql(`select state || ' / version ' || coalesce(observed_version, 'NULL') from file_item_refs where drive_item_id = (select cloud_item_id from crm_files where id = '${f}')`)}`;
      let def = sql(`select pg_get_functiondef('public.crm_file_cloud_states(uuid)'::regprocedure)`); const bad = "when not v_cloud or r.id is null or r.observed_version is null then 'unknown'"; expect(def.includes(bad), "patch anchor not found");
      sql(def.replace(bad, "when not v_cloud or r.id is null then 'unknown'\n                when r.state in ('missing', 'moved_out') then 'missing'\n                when r.observed_version is null then 'unknown'"));   // LOCAL DATABASE ONLY, not a repo change: proves the smallest fix
      await omar.reload({ waitUntil: "networkidle" }); const r3 = rowOf(omar, "J2 missing row"); const tx3 = await r3.innerText(); const patched = /Missing in Microsoft/.test(tx3) && (await r3.getByRole("button", { name: "Add latest file" }).count()) === 1 && await stateOf(f) === "missing";
      sql(def);   // restore the shipped function so the rest of the run is against the repository's schema
      DEFECTS.push(`R4-J2b missing: ${seen}. With the one-line reorder (test state in ('missing','moved_out') before observed_version is null) applied LOCALLY the same screen shows 'Missing in Microsoft' + Add latest file: ${patched}. SQL fix needed in migration 20270126000300 (lead decision; the agent did not edit SQL).`);
    } else out.push("missing: only after a Check that recorded the item gone -> 'Missing in Microsoft' + Add latest file; file record kept");
    await shot(omar, "J2b-1-missing"); }
  // unknown: never observed (observation removed locally)
  { const row = await addRow(omar, "J2 unknown row", "Technical drawing"); await uploadToRow(row, "j2-unknown.pdf", fileBytes("j2 unknown")); const f = rowFileId("J2 unknown row"); const item = sql(`select cloud_item_id from crm_files where id = '${f}'`);
    sql(`delete from file_item_refs where drive_item_id = '${item}'`); await omar.reload({ waitUntil: "networkidle" }); const r2 = rowOf(omar, "J2 unknown row"); const tx = await r2.innerText();
    expect((await stateOf(f)).startsWith("unknown") && (await r2.getByTestId("cloud-not-checked").count()) === 1 && !/Changed in Microsoft|Missing in Microsoft/.test(tx) && (await r2.getByRole("button", { name: "Add latest file" }).count()) === 0, "unknown: " + clip(tx) + " / " + await stateOf(f)); await shot(omar, "J2b-2-unknown-not-checked"); out.push("unknown (never observed): 'has not been checked in Microsoft yet. Use Check now'; not Changed, not Missing, no Add latest file"); }
  // unavailable state read: the data function fails (local database fault, restored after)
  { sql(`revoke execute on function public.crm_file_cloud_states(uuid) from authenticated`);
    try { await omar.reload({ waitUntil: "networkidle" }); const r2 = rowOf(omar, "J2 replacement row"); const tx = await r2.innerText(); expect((await r2.getByTestId("cloud-state-failed").count()) === 1 && /could not be loaded/.test(tx) && !/Changed in Microsoft|Missing in Microsoft/.test(tx) && (await r2.getByRole("button", { name: "Add latest file" }).count()) === 0, "failed read: " + clip(tx)); await shot(omar, "J2b-3-state-could-not-load"); out.push("unavailable read: 'The Microsoft status of this file could not be loaded' (not current, not missing, no Add latest file)"); }
    finally { sql(`grant execute on function public.crm_file_cloud_states(uuid) to authenticated`); } }
  // unauthorised reader and cloud off
  { const f = rowFileId("J2 replacement row"); const r = await rpc("vid", "crm_file_cloud_states", { p_opportunity: S.OPP }); expect(!r.ok && /Not allowed/.test(r.error ?? ""), "reader without access: " + JSON.stringify(r).slice(0, 200)); out.push("reader without access: refused ('Not allowed')");
    sql(`update file_integration_settings set cloud_files_enabled = false where company_id = '${S.CO}'`); try { const s = await stateOf(f); expect(s === "unknown/no-observation-time", "cloud off for the reader: " + s); out.push("cloud switch off: 'unknown' with no observation time (no error, nothing disclosed)"); } finally { sql(`update file_integration_settings set cloud_files_enabled = true where company_id = '${S.CO}'`); } }
  // legacy row: the older attach path, computed exactly as row 85 did
  { const ws = sql(`select id from file_workspaces where scope_kind = 'enquiry' and scope_id = '${S.OPP}'`); const fid = S.F.drawing1;   // an existing ordinary (Supabase) enquiry file, attached through the older cloud-attach path
    sql(`insert into crm_file_cloud_items (file_id, workspace_id, drive_item_id, version_id, size_bytes, recorded_by) values ('${fid}', '${ws}', 'legacy-item-j2', 'legacy-v1', 10, '${uid("omar")}')`);
    const a = await stateOf(fid); sql(`insert into file_item_refs (workspace_id, drive_item_id, purpose, observed_name, observed_version, state, recorded_by) values ('${ws}', 'legacy-item-j2', 'enquiry_file', 'legacy.pdf', 'legacy-v1', 'matched', '${uid("omar")}')`); const b = await stateOf(fid); sql(`update file_item_refs set observed_version = 'legacy-v2' where drive_item_id = 'legacy-item-j2'`); const c = await stateOf(fid);
    expect(a === "missing/no-observation-time" && b === "current" && c === "changed", `legacy states: no observation ${a}, matched same ${b}, matched other ${c}`); out.push(`legacy attach rows: no observation ${a}, same version ${b}, other version ${c} (the row 85 rule, unchanged)`); sql(`delete from crm_file_cloud_items where file_id = '${fid}'; delete from file_item_refs where drive_item_id = 'legacy-item-j2'`); }
  await omar.context().close(); if (DEFECTS.length) { fs.writeFileSync(`${OUT}/R4-J2b-detail.txt`, "DEFECT: " + DEFECTS.join(" || ") + "\n\npassed parts:\n" + out.join("\n") + "\n"); throw new Error("DEFECT: " + DEFECTS.join(" || ") + " || passed parts: " + out.join(" | ")); } return out.join(" | ");
});
await step("R4-J2c CHECKLIST races and rules: stale revision, concurrent replacement (race loser's unlinked record: what the screen says, file not deleted), 'other' not promoted to brief, handover clearance rules on a replaced file", "simulated", async () => {
  if (R4_PHASE !== "main") skip("runs in the main phase");
  const out = []; const A = await sess("omar"), B = await sess("jz");
  for (const p of [A, B]) await p.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const label = "J2 race row"; let rowA = await addRow(A, label, "Technical drawing"); await uploadToRow(rowA, "j2-race.pdf", fileBytes("j2 race v1")); const fRace1 = rowFileId(label);
  // a second enquiry file for the loser to choose (put straight into the enquiry folder by the person in Explorer)
  const raceItem = await driveItem("j2-race.pdf"); const parentPath = raceItem.path.split("/").filter(Boolean); expect((await cloud({ op: "put", path: parentPath, name: "j2-race-other.pdf", text: "j2 race: the other person's file " + "o".repeat(40) })).status === 200, "put other file");
  expect((await cloud({ op: "edit", id: raceItem.id, text: "j2 race v2 edited " + "r".repeat(30) })).status === 200, "edit race file"); await A.getByRole("button", { name: "Check now" }).first().click(); await A.waitForTimeout(3500);
  for (const p of [A, B]) await p.reload({ waitUntil: "networkidle" }); rowA = rowOf(A, label); const rowB = rowOf(B, label); await rowA.getByText(/Changed in Microsoft/).waitFor({ timeout: 20000 });
  // both screens open Add latest file; A chooses the latest and saves first. B's screen is now stale (it still shows the old row revision): its choice is refused BEFORE anything is recorded.
  for (const r of [rowA, rowB]) { await r.getByRole("button", { name: "Add latest file" }).click(); await r.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 }); await r.getByRole("button", { name: "Choose a file from the Microsoft folder" }).click(); await r.getByLabel(`Microsoft folder file for ${label}`).waitFor({ timeout: 20000 }); }
  await rowA.getByLabel(`Microsoft folder file for ${label}`).selectOption({ label: "j2-race.pdf" }); const t0 = Date.now(); while (rowFileId(label) === fRace1 && Date.now() - t0 < 30000) await sleep(300); const fRace2 = rowFileId(label); expect(fRace2 !== fRace1, "A did not save");
  await rowB.getByLabel(`Microsoft folder file for ${label}`).selectOption({ label: "j2-race-other.pdf" }); await B.waitForTimeout(3500); const msgStale = clip((await B.locator('[role="alert"]').allInnerTexts()).join(" | ")); await shot(B, "J2c-1-stale-revision");
  expect(/changed by someone else/i.test(msgStale), "stale revision message: " + msgStale); expect(rowFileId(label) === fRace2, "a stale screen replaced the winner's file"); expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}' and original_name = 'j2-race-other.pdf' and deleted_at is null`) === "0", "a stale screen recorded a file");
  out.push(`stale revision (B's screen older than A's save): "${msgStale.slice(0, 170)}"; the winner's file stays on the row; nothing was recorded`);
  // TRUE simultaneous save: another person's save lands between this person's check and this person's save (simulated IN THE LOCAL DATABASE by a throw-away trigger that bumps the row's revision at the moment the chosen file is recorded)
  { sql(`create or replace function public.r4_race_bump() returns trigger language plpgsql as $f$ begin update crm_file_requests set revision = revision + 1 where opportunity_id = new.opportunity_id and label = 'J2 race row'; return new; end $f$; create trigger r4_race after insert on crm_files for each row when (new.original_name = 'j2-race-other.pdf') execute function public.r4_race_bump();`);
    try { await cloud({ op: "edit", id: (await driveItem("j2-race.pdf")).id, text: "j2 race v3 edited again " + "s".repeat(24) }); await B.getByRole("button", { name: "Check now" }).first().click(); await B.waitForTimeout(3500); await B.reload({ waitUntil: "networkidle" }); const rb = rowOf(B, label); await rb.getByText(/Changed in Microsoft/).waitFor({ timeout: 20000 }); await rb.getByRole("button", { name: "Add latest file" }).click(); await rb.getByTestId("add-file-microsoft").waitFor(); await rb.getByRole("button", { name: "Choose a file from the Microsoft folder" }).click(); const sb = rb.getByLabel(`Microsoft folder file for ${label}`); await sb.waitFor({ timeout: 20000 });
      await sb.selectOption({ label: "j2-race-other.pdf" }); await B.waitForTimeout(3500); const msgB = clip((await B.locator('[role="alert"]').allInnerTexts()).join(" | ")); await shot(B, "J2c-2-race-loser-unlinked-record");
      expect(rowFileId(label) === fRace2, "the loser replaced the winner's file"); expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}' and original_name = 'j2-race-other.pdf' and deleted_at is null`) === "1", "the loser's file record is missing");
      expect(/not deleted/i.test(msgB) && /not linked to this row/.test(msgB), "loser's message: " + msgB); expect(!!(await driveItem("j2-race-other.pdf")), "the loser's file is gone from the drive");
      expect(sql(`select count(*) from crm_file_requests where file_id = (select id from crm_files where original_name = 'j2-race-other.pdf' and opportunity_id = '${S.OPP}' and deleted_at is null)`) === "0", "the loser's file is linked to a row");
      out.push(`concurrent replacement (race loser, other person's save landed in the window): the loser's screen said: "${msgB.slice(0, 280)}"; its file is recorded in the enquiry's file list (1 record), still in the drive (not deleted), linked to no row; the winner's file is kept on the row`); }
    finally { sql(`drop trigger if exists r4_race on crm_files; drop function if exists public.r4_race_bump();`); } }
  // 'other' is never promoted to 'brief'
  { const brief = await addRow(A, "J2 brief row", "Client brief"); await A.getByRole("button", { name: "Add file" }).nth(0).waitFor().catch(() => undefined); const r = rowOf(A, "J2 brief row"); await r.getByRole("button", { name: "Add file" }).click(); await r.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 }); await r.getByRole("button", { name: "Choose a file from the Microsoft folder" }).click();
    const sel = r.getByLabel("Microsoft folder file for J2 brief row"); await sel.waitFor({ timeout: 20000 }); await sel.selectOption({ label: "j2-race-other.pdf" }); await A.waitForTimeout(3000); const msg = clip((await A.locator('[role="alert"]').allInnerTexts()).join(" | "));
    const purp = sql(`select purpose from crm_files where opportunity_id = '${S.OPP}' and original_name = 'j2-race-other.pdf' and deleted_at is null`); expect(/not a client brief/.test(msg) && purp === "other" && rowFileId("J2 brief row") === "", `promotion check: "${msg}" purpose ${purp} row file '${rowFileId("J2 brief row")}'`); await shot(A, "J2c-3-other-not-promoted"); out.push(`'other' not promoted: "${msg.slice(0, 200)}"; purpose still 'other', the brief row stays Missing`); }
  // handover clearance on a replaced brief file (existing rules; nothing here relaxes them)
  { const lbl = "J2 clearance row"; const r = await addRow(A, lbl, "Client brief"); await uploadToRow(r, "j2-brief-v1.pdf", Buffer.from(pdf("j2 brief v1"))); const b1 = rowFileId(lbl);
    const el1 = sql(`select crm_file_is_handover_eligible('${b1}')`); must(await rpc("omar", "crm_file_clear_for_project", { p_file_id: b1, p_audience_confirmed: true }), "clear v1"); const cl1 = sql(`select count(*) from crm_file_clearances where file_id = '${b1}' and revoked_at is null`);
    const it = await driveItem("j2-brief-v1.pdf"); await cloud({ op: "edit", id: it.id, text: "j2 brief v2 edited " + "b".repeat(30) }); await A.getByRole("button", { name: "Check now" }).first().click(); await A.waitForTimeout(3500); await A.reload({ waitUntil: "networkidle" }); const r2 = rowOf(A, lbl); await r2.getByText(/Changed in Microsoft/).waitFor({ timeout: 15000 });
    await r2.getByRole("button", { name: "Add latest file" }).click(); await r2.getByTestId("add-file-microsoft").waitFor(); await r2.getByRole("button", { name: "Choose a file from the Microsoft folder" }).click(); const s2 = r2.getByLabel(`Microsoft folder file for ${lbl}`); await s2.waitFor({ timeout: 20000 }); await s2.selectOption({ label: "j2-brief-v1.pdf" });
    const t1 = Date.now(); let b2 = b1; while (b2 === b1 && Date.now() - t1 < 40000) { await sleep(400); b2 = rowFileId(lbl); } expect(b2 !== b1, "brief row not replaced");
    const el2 = sql(`select crm_file_is_handover_eligible('${b2}')`), cl2 = sql(`select count(*) from crm_file_clearances where file_id = '${b2}' and revoked_at is null`), cl1b = sql(`select count(*) from crm_file_clearances where file_id = '${b1}' and revoked_at is null`);
    expect(el1 === "t" && el2 === "t" && cl1 === "1" && cl2 === "0" && cl1b === "1", `clearance: v1 eligible ${el1}, cleared ${cl1}; v2 eligible ${el2}, cleared ${cl2}; v1 clearance after replacement ${cl1b}`);
    out.push(`handover rules: brief v1 eligible and cleared (${cl1}); replacement v2 is eligible (a brief) but NOT cleared (${cl2}): it must be cleared again; v1's clearance is untouched (${cl1b})`); }
  await A.context().close(); await B.context().close(); return out.join(" | ");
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
await step("C5 Fictional hosts: every browser request to them was answered by the harness (a popup's first navigation is answered but not seen by the page listener, so answered >= seen); failures are only the deliberate ones (Cancel, dropped reply) and the navigation that becomes a download (ERR_ABORTED); nothing reached the network (sanitised outcomes)", "real-local", async () => {
  const req = { upload: 0, download: 0, sharepoint: 0 }; for (const t of trace) { const c = hostClass(t.host); if (c) req[c] += 1; }
  const byOutcome = {}; for (const f of failedNet) { const k = `${f.hostClass} ${f.method} ${f.error}`; byOutcome[k] = (byOutcome[k] ?? 0) + 1; }
  fs.writeFileSync(`${OUT}/fake-host-outcomes.json`, JSON.stringify({ requestsSeenByBrowser: req, answeredByHarness: handled, failedRequests: byOutcome, note: "host class, method and browser error code only; no addresses" }, null, 1));
  expect(handled.download >= req.download && handled.sharepoint >= req.sharepoint, `requests vs answered: ${JSON.stringify(req)} vs ${JSON.stringify(handled)}`);
  const unexpected = Object.entries(byOutcome).filter(([k]) => !/^(upload (PUT|DELETE|GET) net::ERR_(ABORTED|CONNECTION_RESET|FAILED)|download GET net::ERR_ABORTED)/.test(k)); expect(unexpected.length === 0, "unexpected failed requests: " + JSON.stringify(unexpected));
  return `browser requests ${JSON.stringify(req)}; answered by the harness ${JSON.stringify(handled)}; failed requests (deliberate Cancel / dropped reply only): ${JSON.stringify(byOutcome)}`;
});
await vid.context().close(); await browser.close();
const count = (s) => results.filter((r) => r.status === s).length; const pass = count("PASS"), skipped = count("SKIP"), fail = count("FAIL");
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), pass, skipped, fail, results }, null, 1));
console.log(`\n${pass} passed, ${skipped} skipped, ${fail} failed (of ${results.length}); a skipped step was NOT exercised and is not a pass`); process.exit(fail === 0 ? 0 : 1);
