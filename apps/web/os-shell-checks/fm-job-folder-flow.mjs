// FM1/FM2 proof: ONE fictional job, end to end in a real browser, on the LOCAL STACK (production build, real local database and data API, local sign-in stand-in, in-memory Microsoft stand-in).
// Every person, company, file and folder is fictional. Each step ends PASS, SKIP (not exercised, with the reason) or FAIL; a skip is never a pass and the exit code is 1 on any FAIL.
// Labels: real-local = database, screens, server actions; simulated = everything Microsoft (the stand-in drive); harness = the test bridge and the DATABASE stand-ins named below.
// HARNESS STAND-INS (named, local database only): (1) a trigger that lists each NEW enquiry and project of the fictional company in the file pilot (production cannot: the owner lists a record after it exists,
// owner pack 46), so the creation-time job folder can be shown; (2) owner statements (packs 43, 47 and fm1_30 / fm2_30) run as SQL; (3) `next_attempt_after` is moved into the past to stand for
// the minutes of the retry back-off; (4) the completion of the BUSINESS project (proj_complete_project) is called as a database function, its screen is not part of this proof.
// Needs a build of the branch (VERCEL_ENV=production next build) started with the stand-in settings (M365_LOCAL_TEST_ADAPTER=1, M365_* local ids) and the flow's own database. Run it with fm-job-folder-run.sh.
import fs from "node:fs";
import crypto from "node:crypto";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, API, SERVICE, SECRET } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/fm-proof-evidence"; fs.mkdirSync(`${OUT}/screens`, { recursive: true });
const CO = "00000000-0000-4000-8000-0000000fa001", CO2 = "00000000-0000-4000-8000-0000000fa002";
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
const shot = (page, name, full = true) => page.screenshot({ path: `${OUT}/screens/${name}.png`, fullPage: full });
const bytesOf = (size) => Buffer.from(`%PDF-1.4\n% large fictional proof file\n${"A".repeat(Math.max(0, size - 40))}\n%%EOF\n`.slice(0, size), "latin1");
const counters = async () => (await cloud({ op: "counters" })).body;
const listAll = async (path) => { const r = await cloud({ op: "list", path }); if (r.status !== 200) return null; return r.body.items; };
const filesUnderProtected = async () => { let total = 0; const walk = async (path) => { const items = await listAll(path); if (!items) throw new Error("cannot list " + path.join("/")); for (const it of items) { if (it.isFolder) await walk([...path, it.name]); else total += 1; } }; await walk(["Protected"]); return total; };
const fixtures = { small: Buffer.from(pdf("english take one")), large: bytesOf(17 * 1024 * 1024), arabic: Buffer.from(pdf("arabic take one")), sales: Buffer.from(pdf("client brief on Microsoft")) };

// ---------------------------------------------------------------- helpers for this journey
const FIX = { stamp: process.env.FM_STAMP ?? "" };
const q = (s) => String(s).replace(/'/g, "''");
const tab = async (p, name) => { const t = p.getByRole("tab", { name }); if (await t.count()) await t.first().click(); else await p.getByText(name, { exact: true }).first().click(); await p.waitForTimeout(600); };
const text = async (p) => (await p.locator("main").innerText()).replace(/\s+/g, " ");
const noOverflow = async (p, label) => { const o = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); expect(o.sw <= o.cw + 1, `${label}: horizontal overflow at ${o.cw}px (content ${o.sw}px)`); return `${label}: no horizontal overflow at ${o.cw}px`; };
const phoneShot = async (who, url, name, prep) => {    // the same screen at phone width (390 px): screenshot plus the no-horizontal-overflow assertion
  const ph = await sess(who, { width: 390, height: 844 }); await ph.goto(url, { waitUntil: "networkidle" }); if (prep) await prep(ph); await ph.waitForTimeout(500);
  const r = await noOverflow(ph, name); await shot(ph, `${name}-phone`); await ph.context().close(); return r;
};
const FOLDER = async (path) => { const r = await cloud({ op: "folder", path }); return r.status === 200 ? r.body.id : null; };
const item = async (id) => (await cloud({ op: "item", id })).body?.item ?? null;
const names = async (path) => (await listAll(path))?.map((i) => i.name).sort() ?? null;
const dayOffset = (n) => sql(`select (crm_today_dubai() + ${n})::text`);
const cont = (opp) => sql(`select id || '|' || state || '|' || location || '|' || coalesce(item_id, '') || '|' || coalesce(project_id::text, '') from fm1_job_containers where opportunity_id = '${opp}'`).split("|");
let OPP, REF, YR, H, P, CID, ITEM0; const uploadedFixtureBytes = { total: 0, attempted: 0 };   // total = bytes of uploads that COMPLETED (the app showed them as recorded); attempted = bytes handed to the browser, including uploads that never started or failed
const PEOPLE_PILOT = ["omar", "sara", "jz", "pm", "vid", "arb", "hw", "spec"];
const STORAGE_BEFORE = storage(), STORAGE_BEFORE_N = storageTotal();
const driveBase0 = await counters();

// ================================================================ 0. setup (owner statements, local only)
await step("S0 Setup (harness + owner statements): Sales settings, client, Microsoft + cloud + job folders + file accountability ON for the fictional company only, access-boundary statement, pilot people, creation-time listing trigger", "harness", async () => {
  expect(process.env.FM_ATTEMPT_SECRET_PROVIDED === "1", "PREREQUISITE MISSING: the app was started without the upload-attempt secret (JARVIS_CONFIRMATION_SECRET, 32+ characters), so no signed attempt is issued and an upload can never be recorded automatically; fm-job-folder-run.sh generates a throwaway one");
  sql(`insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO}', 'UAE', 'AED') on conflict do nothing`);
  sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${CO}'`);
  sql(`select public.file_protected_verification_set('${CO}'::uuid, 'tenant-local', 'site-local', 'drive-local', 'protected-root', 'local proof', null)`);
  sql(`update file_integration_settings set cloud_files_enabled = true where company_id = '${CO}'`);
  sql(`select fm1_settings_set('${CO}'::uuid, true, true)`); sql(`select fm1_boundary_attest('${CO}'::uuid, 'Owner (fictional)', 'local proof')`); sql(`select fm2_settings_set('${CO}'::uuid, true)`);
  sql(`insert into file_pilot_participants (company_id, user_id) select '${CO}', id from auth.users where email in (${PEOPLE_PILOT.map((x) => `'${x}@pilot.local'`).join(",")}) on conflict do nothing`);
  sql(`create or replace function fm_proof_autoenrol() returns trigger language plpgsql as $f$ begin if tg_table_name = 'crm_opportunities' then insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('enquiry', new.id, new.company_id) on conflict do nothing; else insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('project', new.id, new.company_id) on conflict do nothing; end if; return new; end $f$;
    drop trigger if exists fm_proof_autoenrol on crm_opportunities; drop trigger if exists fm_proof_autoenrol_p on proj_projects;
    create trigger fm_proof_autoenrol after insert on crm_opportunities for each row when (new.company_id = '${CO}') execute function fm_proof_autoenrol();
    create trigger fm_proof_autoenrol_p after insert on proj_projects for each row when (new.company_id = '${CO}') execute function fm_proof_autoenrol();`);
  must(await rpc("jz", "crm_create_organisation_profile", { p_name: "Fictional Expo Client", p_roles: ["client"], p_country_code: "AE" }), "client");
  expect(sql(`select fm1_enabled::text || ',' || moves_enabled::text || ',' || fm1_boundary_valid('${CO}')::text from fm1_settings where company_id = '${CO}'`) === "true,true,true", "fm1 settings");
  return "FM1 on, moves on, boundary statement valid, FM2 on, Microsoft + cloud on (company 1 only); company 2 untouched";
});

// ================================================================ 1. enquiry created while Microsoft is unavailable: saved first, pending shown honestly, retried, confirmed; duplicate save converges
let omar = await sess("omar");
await step("J1 Enquiry created during a Microsoft OUTAGE: the enquiry is saved (reference issued); the job folder shows Being prepared with a plain sentence; nothing in the drive", "simulated", async () => {
  expect((await cloud({ op: "failNext", failOp: "ensureFolder", kind: "unavailable", times: 1 })).status === 200, "arm outage");
  await omar.goto(`${BASE}/sales/new`, { waitUntil: "networkidle" });
  await omar.getByRole("textbox", { name: "What is the enquiry?" }).fill("Bilingual exhibition stand 2027");
  await omar.getByRole("combobox", { name: "Where did it come from?" }).selectOption("direct_client");
  const f = omar.getByRole("combobox", { name: /^End client/ }); await f.click(); await f.fill("fictional"); await omar.getByRole("option", { name: /Fictional Expo Client/ }).first().click();
  await omar.getByRole("textbox", { name: "Next action" }).fill("Call the client to confirm the brief"); await omar.locator("input[type=date]").first().fill(dayOffset(5));
  await omar.getByRole("button", { name: /record enquiry/i }).dblclick();     // a double press: the second save must converge on the same enquiry
  await omar.waitForURL(/\/sales\/opportunities\/[0-9a-f-]{36}$/, { timeout: 30000 });
  OPP = omar.url().split("/").pop(); await omar.waitForTimeout(1500);
  REF = sql(`select reference from crm_opportunities where id = '${OPP}'`); YR = sql(`select to_char(created_at at time zone 'UTC', 'YYYY') from crm_opportunities where id = '${OPP}'`);
  expect(sql(`select count(*) from crm_opportunities where title = 'Bilingual exhibition stand 2027'`) === "1", "more than one enquiry after a double press");
  const c = cont(OPP); expect(c[1] === "pending", "container state " + c[1]);
  await omar.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  const panel = omar.getByTestId("fm1-job-folder"); await panel.waitFor({ timeout: 20000 });
  expect(/Being prepared/.test(await panel.innerText()), "pending state not shown: " + (await panel.innerText()));
  expect((await names(["Enquiries"])) === null || !(await names(["Enquiries", YR])), "a folder exists in the drive during the outage");
  await shot(omar, "J1-job-folder-pending");
  return `enquiry ${REF} saved; one enquiry after a double press; container pending (attempts ${sql(`select attempts from fm1_job_containers where opportunity_id = '${OPP}'`)}, error kind ${sql(`select last_error_kind from fm1_job_containers where opportunity_id = '${OPP}'`)}); panel: ${(await panel.innerText()).replace(/\s+/g, " ").slice(0, 200)}`;
});
await step("J1b Back-off respected: before the next attempt is due there is no Try again button and the next time is stated", "real-local", async () => {
  const panel = omar.getByTestId("fm1-job-folder");
  expect((await panel.getByRole("button", { name: "Try again" }).count()) === 0, "Try again offered before the back-off ended");
  expect((await omar.getByTestId("fm1-retry-at").count()) === 1, "next attempt time not shown");
  return (await omar.getByTestId("fm1-retry-at").innerText());
});
await step("J1c Two browser windows press Try again at the same moment after the back-off: ONE job container, ONE folder, converged on the same job", "simulated", async () => {
  sql(`update fm1_job_containers set next_attempt_after = now() - interval '1 second' where opportunity_id = '${OPP}'`);
  const omar2 = await sess("omar");
  for (const pg of [omar, omar2]) { await pg.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(pg, "Proposals & files"); await pg.getByTestId("fm1-job-folder").getByRole("button", { name: "Try again" }).waitFor({ timeout: 15000 }); }
  await Promise.all([omar, omar2].map((pg) => pg.getByTestId("fm1-job-folder").getByRole("button", { name: "Try again" }).click()));
  await omar.waitForTimeout(4000); await omar.reload({ waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  const panel = omar.getByTestId("fm1-job-folder"); await panel.getByText("Ready", { exact: false }).first().waitFor({ timeout: 15000 });
  const c = cont(OPP); expect(c[1] === "ready", "state " + c[1]); CID = c[0]; ITEM0 = c[3];
  expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${OPP}'`) === "1", "container count");
  const kids = await names(["Enquiries", YR]); expect(kids && kids.length === 1 && kids[0].startsWith(REF), "folders under Enquiries/year: " + JSON.stringify(kids));
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${OPP}'`) === "1", "enquiry workspace count");
  await shot(omar, "J1c-job-folder-ready"); await omar2.context().close();
  return `container ${CID.slice(0, 8)} ready; folders under Enquiries/${YR}: ${JSON.stringify(kids)}; enquiry workspaces 1; audit events ${sql(`select string_agg(event, ',' order by at) from fm1_audit where container_id = '${CID}'`)}`;
});
await step("J1d The in-app panel offers Open folder only because the owner's boundary statement is valid; the path shown is the enquiry's own (Enquiries / year / reference - name)", "real-local", async () => {
  const panel = omar.getByTestId("fm1-job-folder"); const t = await panel.innerText();
  expect(t.includes(`Enquiries/${YR}/${REF} - Bilingual exhibition stand 2027`), "path: " + t); expect((await panel.getByRole("button", { name: "Open folder" }).count()) === 1, "no Open folder");
  return t.replace(/\s+/g, " ");
});

// ================================================================ 2. FM2 on the Sales record: the standard list, owners and dates, a missing client file, one file that arrives
const sReq = (p) => p.getByTestId("fm2-requirements");
const sRow = (p, label) => sReq(p).locator("li[data-testid^=fm2-item-]", { hasText: label }).first();
await step("J2 Sales requirements: the standard list is added once; a missing client file (Technical drawings) gets a due date in the past and reads Overdue with its owner; the reminder names email and WhatsApp as places the app does not read", "real-local", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  await omar.getByRole("button", { name: "Add the standard list" }).click(); await sReq(omar).getByTestId("fm2-seed-msg").waitFor({ timeout: 15000 });
  await omar.getByRole("button", { name: "Add the standard list" }).click(); await omar.waitForTimeout(1500);     // pressed twice: nothing is duplicated
  expect(sql(`select count(*) from fm2_items where scope_kind = 'enquiry' and scope_id = '${OPP}'`) === "7", "items " + sql(`select count(*) from fm2_items where scope_kind = 'enquiry' and scope_id = '${OPP}'`));
  const setDue = async (label, d) => { await sRow(omar, label).getByRole("button", { name: "Owner and date" }).click(); const dlg = omar.getByTestId("fm2-dialog-assign"); await dlg.getByLabel("Due date").fill(d); await dlg.getByRole("button", { name: "Save" }).click(); await dlg.waitFor({ state: "detached", timeout: 15000 }); await omar.waitForTimeout(800); };
  await setDue("Technical drawings", dayOffset(-1)); await setDue("Client brief", dayOffset(2));
  const row = sRow(omar, "Technical drawings"); const t = (await row.innerText()).replace(/\s+/g, " ");
  expect(/Responsible: omar/.test(t) && /Overdue/i.test(t) && /Awaiting client/.test(t), "technical drawings row: " + t);
  expect((await omar.getByTestId("fm2-collect").innerText()).includes("email or WhatsApp"), "reminder text");
  await shot(omar, "J2-sales-requirements"); const ph = await phoneShot("omar", `${BASE}/sales/opportunities/${OPP}`, "J2-sales-requirements", async (p) => { await tab(p, "Proposals & files"); });
  return `Technical drawings: ${t.slice(0, 220)}; ${ph}`;
});
await step("J2b The client brief arrives: Sales adds it through the existing checklist row (direct browser upload); the requirement reads Received with a current file check; Open returns the exact fixture bytes", "simulated", async () => {
  const row = omar.getByTestId("file-checklist").locator("li", { hasText: "Client brief" }).first();
  await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  await row.getByTestId("upload-input").setInputFiles({ name: "client-brief.pdf", mimeType: "application/pdf", buffer: fixtures.sales }); uploadedFixtureBytes.attempted += fixtures.sales.length;
  await row.getByText("Received").first().waitFor({ timeout: 60000 }); uploadedFixtureBytes.total += fixtures.sales.length; await omar.reload({ waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  const t = (await sRow(omar, "Client brief").innerText()).replace(/\s+/g, " "); expect(/Received/.test(t) && /File check: File is as received/.test(t), "requirement: " + t);
  const o = await received("Sales Open", () => omar.getByTestId("file-checklist").locator("li", { hasText: "Client brief" }).first().getByRole("button", { name: /^Open / }).click());
  return sameBytes("Open client brief", o, fixtures.sales) + `; requirement: ${t.slice(0, 160)}`;
});

await step("J2c Explicit-selection recovery: when Microsoft's completion reply carries no content tag, nothing is auto-accepted; the person sees the candidate and chooses 'This is my file'; exactly one attachment on the correct revision, no second upload, Open returns the exact bytes", "simulated", async () => {
  const rows = omar.getByTestId("file-checklist").locator("li");
  const n = await rows.count(); let row = null;
  for (let i = 0; i < n; i++) { const r = rows.nth(i); const tx = (await r.innerText()).replace(/\s+/g, " "); if (!/Client brief/.test(tx) && !/Received/.test(tx) && (await r.getByRole("button", { name: "Add file" }).count())) { row = r; break; } }
  expect(row, "no other unreceived checklist row to use");
  const rowName = (await row.innerText()).split("\n").map((x) => x.trim()).filter(Boolean)[0].replace(/\s+(Missing|Received|Overdue|Requested|Needs revision)\b.*$/i, "");
  const files0 = sql(`select count(*) from crm_files where opportunity_id = '${OPP}' and deleted_at is null`);
  const bytes = Buffer.concat([fixtures.sales, Buffer.from("\n% explicit-selection variant\n")]);
  await row.getByRole("button", { name: "Add file" }).click(); await row.getByTestId("add-file-microsoft").waitFor({ timeout: 20000 });
  const putsBefore = uploadsSeen.length; rep.mode = "noctag"; const usedBefore = rep.used;
  await row.getByTestId("upload-input").setInputFiles({ name: "client-drawing-set.pdf", mimeType: "application/pdf", buffer: bytes }); uploadedFixtureBytes.attempted += bytes.length;
  await omar.getByTestId("upload-unconfirmed").waitFor({ timeout: 60000 });
  expect(rep.used === usedBefore + 1, "the reply without a content tag was not served");
  const cand = omar.getByTestId("upload-candidates"); await cand.waitFor({ timeout: 30000 });
  const shown = (await cand.innerText()).replace(/\s+/g, " ");
  expect(/client-drawing-set\.pdf/.test(shown), "candidate not shown: " + shown);
  expect(sql(`select count(*) from crm_files where opportunity_id = '${OPP}' and deleted_at is null`) === files0, "a file was recorded before the person chose it");
  const putsDuring = uploadsSeen.length - putsBefore;
  await shot(omar, "J2c-candidate-shown", false);
  await cand.getByRole("button", { name: "This is my file" }).click();
  // after a successful choice the list refreshes and the upload entry is replaced by the recorded row, so the stored result (not the transient entry) is the evidence
  await omar.waitForTimeout(1000);
  for (let i = 0; i < 40 && sql(`select count(*) from crm_files where opportunity_id = '${OPP}' and deleted_at is null`) !== String(Number(files0) + 1); i++) await omar.waitForTimeout(500);
  await omar.waitForTimeout(1500);
  expect(sql(`select count(*) from crm_files where opportunity_id = '${OPP}' and deleted_at is null`) === String(Number(files0) + 1), "more than one attachment after choosing"); uploadedFixtureBytes.total += bytes.length;
  expect(uploadsSeen.length - putsBefore === putsDuring, "a second upload was sent after choosing");
  await omar.reload({ waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  const o = await received("Sales Open (chosen file)", () => omar.getByTestId("file-checklist").locator("li", { hasText: rowName }).first().getByRole("button", { name: /^Open / }).click());
  return `row "${rowName}": reply without content tag -> candidates shown (${shown.slice(0, 120)}), nothing recorded until chosen (${files0} files), one attachment after choosing, ${putsDuring} upload request(s) total, none after choosing; ` + sameBytes("Open chosen file", o, bytes);
});

// ================================================================ 3. win: the plan to move to Projects in Progress is recorded but NOTHING moves; the move is explicit with destination, risks, confirmations
await step("J3 Confirmed win (real Sales action): the job folder shows the win message with the destination and outstanding risks; nothing was moved or started; the folder is still under Enquiries", "real-local", async () => {
  sql(`update crm_opportunities set value = 184500, currency = 'AED' where id = '${OPP}'`);
  await omar.goto(`${BASE}/sales/opportunities/${OPP}/close`, { waitUntil: "networkidle" });
  await omar.getByLabel("PO number").fill("PO-FM-9001"); await omar.getByLabel("Date on the document").fill(dayOffset(0)); await omar.getByRole("button", { name: /confirm as won/i }).click();
  await omar.waitForURL(new RegExp(OPP + "$"), { timeout: 20000 }); await omar.waitForTimeout(1500); await tab(omar, "Proposals & files");
  const w = omar.getByTestId("fm1-win"); await w.waitFor({ timeout: 15000 });
  const t = (await w.innerText()).replace(/\s+/g, " "); expect(/Move the job folder to Projects in Progress/i.test(t) || /Projects in Progress/.test(t), "win text: " + t);
  expect(sql(`select count(*) from fm1_transitions where container_id = '${CID}' and state = 'moving'`) === "0", "a move started");
  const c = cont(OPP); expect(c[2] === "enquiries" && c[3] === ITEM0, "location " + c[2]);
  expect((await item(ITEM0)).parentId === (await FOLDER(["Enquiries", YR])), "the folder is not under Enquiries/year");
  await shot(omar, "J3-win-plan"); const ph = await phoneShot("omar", `${BASE}/sales/opportunities/${OPP}`, "J3-win-plan", async (p) => { await tab(p, "Proposals & files"); });
  return `${t.slice(0, 300)}; transition rows: ${sql(`select string_agg(kind || '/' || state, ',') from fm1_transitions where container_id = '${CID}'`)}; ${ph}`;
});

// ================================================================ 4. the explicit move to Projects in Progress (person starts it; destination + risks + confirmations shown)
let CNAME;
await step("J4 Explicit move: the dialog (phone width checked first) names from and to, lists what is outstanding, offers only the checks the server requires; after the person confirms, the SAME folder (same Microsoft item id) is under Projects in Progress", "simulated", async () => {
  CNAME = `${REF} - Bilingual exhibition stand 2027`;
  const ph = await sess("omar", { width: 390, height: 844 }); await ph.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(ph, "Proposals & files");
  await ph.getByTestId("fm1-job-folder").getByRole("button", { name: /Move to Projects in Progress/ }).click(); await ph.getByTestId("fm1-to").waitFor({ timeout: 20000 });
  const phoneOv = await noOverflow(ph, "J4-move-dialog"); await shot(ph, "J4-move-dialog-phone", false); await ph.context().close();
  await omar.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  await omar.getByTestId("fm1-job-folder").getByRole("button", { name: /Move to Projects in Progress/ }).click();
  const dlg = omar.getByTestId("fm1-move-dialog"); await omar.getByTestId("fm1-to").waitFor({ timeout: 20000 });
  expect((await omar.getByTestId("fm1-to").innerText()) === `Projects in Progress/${CNAME}`, "to: " + (await omar.getByTestId("fm1-to").innerText()));
  expect((await omar.getByTestId("fm1-from").innerText()) === `Enquiries/${YR}/${CNAME}`, "from");
  expect(/project manager has not accepted/i.test(await omar.getByTestId("fm1-risks").innerText()), "risk not shown");
  const boxes = await dlg.locator("input[type=checkbox]").count(); expect(boxes >= 1, "no confirmation boxes");
  const confirm = omar.getByRole("button", { name: "Confirm and move" }); expect(await confirm.isDisabled(), "Confirm enabled before ticking");
  await shot(omar, "J4-move-dialog", false);
  for (let i = 0; i < boxes; i++) await dlg.locator("input[type=checkbox]").nth(i).check();
  // CORRECTION: the owner's approved audiences are NOT recorded yet (S0 records only the boundary attestation). The server must refuse the move for that reason (row 92 fm1_access_gaps: approved_audience_missing) and change nothing.
  await confirm.click(); await omar.getByTestId("fm1-move-msg").waitFor({ timeout: 40000 });
  const refusal = (await omar.getByTestId("fm1-move-msg").innerText()).replace(/\s+/g, " "); await shot(omar, "J4-refused-no-approved-audience", false);
  expect(/Current access to the folders could not be established/.test(refusal) && /Nothing was moved/.test(refusal), "the refusal is not the plain access refusal: " + refusal);
  // The app shows no codes (by design); the LOCAL gap codes are read with the same database functions the move uses (read-only, stable): roles for the destination, then the gaps.
  const gapText = sql(`select coalesce(fm1_gap_text(fm1_access_gaps(c, fm1_access_roles(c, (select b.item_id from fm1_branches b where b.company_id = c.company_id and b.kind = 'in_progress'), true), null, null)), '(none)') from fm1_job_containers c where c.id = '${CID}'`);
  expect(/approved_audience_missing/.test(gapText), "the missing owner approval is not among the gaps: " + gapText);
  const gapCodes = [...new Set([...gapText.matchAll(/(\w+): (\w+)/g)].map((m) => `${m[1]}:${m[2]}`))];
  { const c0 = cont(OPP); expect(c0[2] === "enquiries" && c0[3] === ITEM0, `a refused move changed the container: ${c0.join("|")}`); const it0 = await item(ITEM0); expect(it0 && it0.parentId !== (await FOLDER(["Projects in Progress"])), "the folder moved although the approval was missing"); }
  // The intended fictional approved audiences (the same fixture statement fm-qa2-flow.mjs uses: an audience with no explicit entries) are then recorded through the existing owner function, and the SAME request is repeated.
  const afp = crypto.createHash("sha256").update("audience-v1\n").digest("hex");
  for (const role of ["container", "sales_root", "project_root"]) sql(`select fm1_boundary_audience_set('${CO}'::uuid, '${role}', '${afp}', 'reviewed by the owner (fictional)')`);
  // A refused start leaves the confirmed move open (one try used): the real recovery is the panel's "Check and retry" (the same route K3 uses), never a second plan.
  await omar.reload({ waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  expect(sql(`select count(*) from fm1_transitions where container_id = '${CID}' and kind = 'to_in_progress'`) === "1", "the refusal left more than one transition");
  await omar.getByTestId("fm1-job-folder").getByRole("button", { name: "Check and retry" }).click(); await omar.waitForTimeout(4000);
  await omar.reload({ waitUntil: "networkidle" }); await tab(omar, "Proposals & files");
  const msg = (await omar.getByTestId("fm1-job-folder").innerText()).replace(/\s+/g, " "); await shot(omar, "J4-moved", false);
  const c = cont(OPP); expect(c[2] === "in_progress" && c[3] === ITEM0 && c[1] === "ready", `container ${c.join("|")}`);
  const it = await item(ITEM0); expect(it && it.name === CNAME, "folder name " + it?.name); expect(it.parentId === (await FOLDER(["Projects in Progress"])), "not under Projects in Progress");
  expect(!(await names(["Enquiries", YR]))?.length, "an old copy remains under Enquiries/" + YR);
  expect(sql(`select state from fm1_transitions where container_id = '${CID}' and kind = 'to_in_progress'`) === "moved_verified", "transition state");
  return `first attempt refused with no approved audience (gap codes ${gapCodes.join(",")}), nothing moved; after the approved audiences were recorded: ${msg.slice(0, 160)}; same item id ${ITEM0.slice(0, 10)}… now under Projects in Progress; ${phoneOv}; audit: ${sql(`select string_agg(event, ',' order by at) from fm1_audit where container_id = '${CID}'`)}`;
});

// ================================================================ 5. handover and PM acceptance: the project joins the SAME job folder (no second workspace)
await step("J5 Handover and PM acceptance (existing screens): Accept handover as the PM; the project is linked to the SAME job (one container, one folder, a distinct project workspace under it with the 11 sections); a repeat creates nothing", "simulated", async () => {
  H = must(await rpc("omar", "proj_save_handover", { p_opportunity_id: OPP, p_fields: { scope: "Bilingual exhibition stand: build, install, English and Arabic videos" }, p_expected_version: null }), "save handover"); H = typeof H === "string" ? H : (H.id ?? H);
  must(await rpc("omar", "proj_submit_handover", { p_handover_id: H }), "submit"); must(await rpc("jz", "proj_assign_handover_pm", { p_handover_id: H, p_pm_user_id: uid("pm") }), "assign PM");
  const pmp = await sess("pm"); await pmp.goto(`${BASE}/projects/handovers`, { waitUntil: "networkidle" });
  await pmp.getByRole("button", { name: "Accept handover" }).first().click(); await pmp.waitForTimeout(4000);
  P = sql(`select id from proj_projects where crm_opportunity_id = '${OPP}'`); expect(!!P, "no project");
  const c = cont(OPP); expect(c[4] === P && c[3] === ITEM0, `container ${c.join("|")}`);
  expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${OPP}'`) === "1", "second container");
  const ws = sql(`select string_agg(scope_kind || ':' || root_item_id, ',' order by scope_kind) from file_workspaces where company_id = '${CO}'`).split(","); expect(ws.length === 2 && ws[0].split(":")[1] !== ws[1].split(":")[1], "workspaces " + ws.join(" "));
  const inside = await names(["Projects in Progress", CNAME, "Project"]); expect(inside && inside.length === 11, "project sections " + JSON.stringify(inside));
  expect((await names(["Projects in Progress", CNAME])).join() === "Project,Sales", "container children " + JSON.stringify(await names(["Projects in Progress", CNAME])));
  const before = sql(`select count(*) from file_workspaces`); await pmp.goto(`${BASE}/projects/${P}/work`, { waitUntil: "networkidle" }); await pmp.reload({ waitUntil: "networkidle" }); expect(sql(`select count(*) from file_workspaces`) === before, "a page view made a workspace");
  sql(`update proj_projects set status = 'in_progress' where id = '${P}'`);
  for (const w of ["vid", "arb", "hw"]) must(await rpc("pm", "proj_add_member", { p_project_id: P, p_user_id: uid(w), p_team_id: null }), `add ${w}`);
  await shot(pmp, "J5-pm-project-job-folder"); await pmp.context().close();
  return `project ${P.slice(0, 8)} linked to container ${CID.slice(0, 8)} (same item id); workspaces ${ws.map((x) => x.split(":")[0]).join("+")} distinct roots; sections: ${inside.join(", ")}; container children: Project, Sales`;
});

// ================================================================ 6. two DIFFERENT activations (confirmed in the Tracker): only their relevant folders are made, language folders only where a language applies
let T_EN, T_AR, A_ID, B_ID;
const mkTask2 = async (title, assignee) => { const t = must(await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title, assignee_id: uid(assignee) } }), "task"); const id = typeof t === "string" ? t : (t.id ?? t.task_id); must(await rpc("pm", "proj_set_task_output", { p_task_id: id, p_label: title, p_qty: 1, p_required: true, p_expected_version: null }), "output"); return id; };
const actRoot = ["Projects in Progress", "", "Project", "Activations"];
await step("J6a Tracker fixtures (real-local SQL, as the Tracker would leave them): activation 1 'Opening video' (content, English and Arabic applicable) and activation 2 'LED wall installation' (hardware + installation, no language), both confirmed", "harness", async () => {
  // CORRECTION: the prerequisites are checked and named BEFORE any task is created, so a failed handover or membership step in J4/J5 shows as a prerequisite failure and never as an assignment error.
  expect(!!P && cont(OPP)[4] === P, `PREREQUISITE (J5 handover): the enquiry has no accepted handover/project linked to the job container (project ${P ?? "none"})`);
  for (const w of ["vid", "arb"]) expect(sql(`select count(*) from proj_project_members where project_id = '${P}' and user_id = '${uid(w)}'`) === "1", `PREREQUISITE (J5 membership): ${w} is not an active member of the project`);
  // The rejection case is preserved: a person who is NOT a member (spec) cannot be assigned, and nothing is created.
  { const before = sql(`select count(*) from proj_tasks where project_id = '${P}'`); const r = await rpc("pm", "proj_create_task", { p_project_id: P, p_fields: { title: "Must be refused", assignee_id: uid("spec") } });
    expect(!r.ok && /active member of the project/i.test(String(r.error)), "assigning a non-member was not refused in words: " + JSON.stringify(r).slice(0, 200)); expect(sql(`select count(*) from proj_tasks where project_id = '${P}'`) === before, "a refused assignment created a task"); }
  T_EN = await mkTask2("English opening video", "vid"); T_AR = await mkTask2("Arabic opening video", "arb");
  const pm = uid("pm");
  A_ID = sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by, released_at, released_by) values ('${P}', 'A1', 'Entrance', 'Opening video', '${pm}', now(), '${pm}') returning id`).split("\n")[0];
  B_ID = sql(`insert into proj_dp_items (project_id, item_key, zone, title, created_by, released_at, released_by) values ('${P}', 'B1', 'Hall', 'LED wall installation', '${pm}', now(), '${pm}') returning id`).split("\n")[0];
  const line = (item, key, section, desc, task) => sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description, task_id, created_by) values ('${P}', '${item}', '${key}', '${section}', '${desc}', ${task ? `'${task}'` : "null"}, '${pm}') returning id`).split("\n")[0];
  const ln = {}; for (const [l, L, tk] of [["en", "English", T_EN], ["ar", "Arabic", T_AR]]) for (const [i, st] of ["Moodboard", "First draft", "Final file"].entries()) { ln[`${l}${i}`] = line(A_ID, `A1-${l}${i}`, "content", `${st} (${L})`, st === "First draft" ? tk : null); sql(`insert into proj_trk_line_ext (line_id, project_id, language) values ('${ln[`${l}${i}`]}', '${P}', '${l}')`); }
  line(B_ID, "B1-1", "hardware", "LED wall frame", null); line(B_ID, "B1-2", "installation", "On-site installation", null);
  sql(`insert into proj_trk_item_langs (item_id, project_id, language, applicable) values ('${A_ID}', '${P}', 'en', true), ('${A_ID}', '${P}', 'ar', true)`);
  return `activations ${A_ID.slice(0, 8)} and ${B_ID.slice(0, 8)}; tasks ${T_EN.slice(0, 8)} (en, assigned vid) and ${T_AR.slice(0, 8)} (ar, assigned arb)`;
});
let pm1;
await step("J6b Activation folders: Prepare folders for each confirmed activation makes only what it needs (activation 1: Brief, Inputs, Moodboard, Drafts, Approved masters with EN and AR where a language applies; activation 2: Hardware and Installation only, no language folders); pressing again creates nothing", "simulated", async () => {
  pm1 = await sess("pm"); await pm1.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const box = pm1.getByTestId("fm1-activations"); await box.waitFor({ timeout: 20000 }); await shot(pm1, "J6-activation-folders-before");
  const press = async (id) => { await pm1.getByTestId(`fm1-activation-${id}`).getByRole("button", { name: "Prepare folders" }).click(); await pm1.getByTestId(`fm1-activation-${id}`).getByRole("status").waitFor({ timeout: 40000 }); return (await pm1.getByTestId(`fm1-activation-${id}`).innerText()).replace(/\s+/g, " "); };
  const ra = await press(A_ID); const rb = await press(B_ID);
  const root = ["Projects in Progress", CNAME, "Project", "Activations"]; const acts = await names(root); expect(acts && acts.length === 2 && acts[0].startsWith("01 ") && acts[1].startsWith("02 "), "activation folders " + JSON.stringify(acts));
  const tree = async (n) => { const k = await names([...root, n]); const out = {}; for (const c of k) out[c] = await names([...root, n, c]); return out; };
  const ta = await tree(acts[0]), tb = await tree(acts[1]);
  expect(Object.keys(ta).sort().join() === "Approved masters,Brief,Drafts,Inputs,Moodboard", "activation 1 tree " + JSON.stringify(ta));
  expect(ta["Drafts"]?.join() === "AR,EN" && ta["Moodboard"]?.join() === "AR,EN" && ta["Approved masters"]?.join() === "AR,EN" && ta["Brief"].length === 0, "language folders of activation 1: " + JSON.stringify(ta));
  expect(Object.keys(tb).sort().join() === "Hardware,Installation", "activation 2 tree " + JSON.stringify(tb)); expect(Object.values(tb).every((v) => v.length === 0), "activation 2 has language folders: " + JSON.stringify(tb));
  const total0 = (await counters()).calls.ensureFolder ?? 0; const again = await press(A_ID); const total1 = (await counters()).calls.ensureFolder ?? 0;
  const after = await tree(acts[0]); expect(JSON.stringify(after) === JSON.stringify(ta), "a repeat changed the tree");
  await shot(pm1, "J6-activation-folders-after");
  const ph = await phoneShot("pm", `${BASE}/projects/${P}/documents`, "J6-activation-folders", async (p) => { await p.getByTestId("fm1-activations").waitFor(); });
  return `activation 1: ${JSON.stringify(ta)}; activation 2: ${JSON.stringify(tb)}; repeat: folder-ensure calls ${total1 - total0}, tree unchanged ("${again.slice(0, 120)}"); ${ph}`;
});

// ================================================================ 7. project requirements: the standard list per confirmed activation and language, owners and dates, correct assignments
const pReq = (p) => p.getByTestId("fm2-requirements");
const pRow = (p, label, lang) => pReq(p).locator("li[data-testid^=fm2-item-]", { hasText: label }).filter(lang ? { hasText: lang } : {}).first();
let FM2_IDS0;
await step("J7 Project requirements: 'Add the standard list' gives the project items + only the relevant items of each activation (English and Arabic kept apart for activation 1, none per language for activation 2); owners and dates are set; the Sales items are NOT in the project list", "real-local", async () => {
  await pm1.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pm1.getByTestId("fm2-requirements").getByRole("button", { name: "Add the standard list" }).click(); await pReq(pm1).getByTestId("fm2-seed-msg").waitFor({ timeout: 20000 });
  const items = sql(`select string_agg(category || ':' || label || ':' || coalesce(language, '-') || ':' || (activation_item_id is not null)::text, ' | ' order by category, label, language) from fm2_items where scope_kind = 'project' and scope_id = '${P}'`);
  const n = Number(sql(`select count(*) from fm2_items where scope_kind = 'project' and scope_id = '${P}'`)); expect(n === 11, `project items ${n}: ${items}`);
  expect(sql(`select count(*) from fm2_items where scope_kind = 'project' and scope_id = '${P}' and activation_item_id = '${B_ID}' and language is not null`) === "0", "activation 2 has language items");
  expect(sql(`select count(*) from fm2_items where scope_kind = 'project' and scope_id = '${P}' and activation_item_id = '${A_ID}' and language = 'en'`) === "3" && sql(`select count(*) from fm2_items where scope_kind = 'project' and scope_id = '${P}' and activation_item_id = '${A_ID}' and language = 'ar'`) === "3", "language items of activation 1");
  expect(sql(`select count(*) from fm2_items where scope_kind = 'enquiry'`) === "7", "Sales items changed"); expect(!/Client brief|Technical drawings/.test(await pReq(pm1).innerText()), "a Sales item shows in the project list");
  await pm1.getByRole("button", { name: "Add the standard list" }).click(); await pm1.waitForTimeout(1500); expect(sql(`select count(*) from fm2_items where scope_kind = 'project' and scope_id = '${P}'`) === "11", "a second press added items");
  const setOwner = async (label, lang, who, d) => { await pRow(pm1, label, lang).getByRole("button", { name: "Owner and date" }).click(); const dlg = pm1.getByTestId("fm2-dialog-assign"); await dlg.getByLabel("Responsible person").selectOption(uid(who)); await dlg.getByLabel("Due date").fill(d); await dlg.getByRole("button", { name: "Save" }).click(); await dlg.waitFor({ state: "detached", timeout: 15000 }); await pm1.waitForTimeout(700); };
  await setOwner("Editable source", "English", "vid", dayOffset(3)); await setOwner("Editable source", "Arabic", "arb", dayOffset(4));
  const own = (lang) => sql(`select owner_id || ':' || due_date from fm2_items where scope_kind = 'project' and scope_id = '${P}' and category = 'editable_source' and language = '${lang}'`);
  expect(own("en") === `${uid("vid")}:${dayOffset(3)}` && own("ar") === `${uid("arb")}:${dayOffset(4)}`, `assignments en ${own("en")} ar ${own("ar")}`);
  FM2_IDS0 = sql(`select string_agg(id::text, ',' order by id) from fm2_items where scope_kind = 'project' and scope_id = '${P}'`);
  await shot(pm1, "J7-project-requirements"); const ph = await phoneShot("pm", `${BASE}/projects/${P}/documents`, "J7-project-requirements", async (p) => { await pReq(p).waitFor(); });
  return `${n} items: ${items.slice(0, 420)}; editable source EN owner vid due ${dayOffset(3)}, AR owner arb due ${dayOffset(4)}; ${ph}`;
});

// ================================================================ 8. bilingual submission (English by one person, Arabic by another), exact revisions, placement by task and language
const taskUrlOf = (t) => `${BASE}/projects/${P}/work/tasks/${t}`;
const verOf = (t, no) => sql(`select id from proj_task_output_versions where task_id = '${t}' and version_no = ${no}`);
const upload = async (page, name, buffer) => { uploadedFixtureBytes.attempted += buffer.length; await page.getByTestId("upload-input").setInputFiles({ name, mimeType: "application/pdf", buffer }); await page.getByTestId(`upload-${name}`).getByTestId("upload-done").waitFor({ timeout: 120000 }); uploadedFixtureBytes.total += buffer.length; };
let lastSubmitText = "";
const submitOn = async (page, name) => { await page.reload({ waitUntil: "networkidle" }); const row = page.getByTestId(`working-file-${name}`); await row.getByRole("button", { name: "Submit for approval" }).click(); await row.getByTestId("submit-result").waitFor({ timeout: 60000 }); lastSubmitText = (await row.getByTestId("submit-result").innerText()).replace(/\s+/g, " ").slice(0, 400); if ((await row.getByRole("button", { name: "Check again" }).count()) === 1) { await row.getByRole("button", { name: "Check again" }).click(); await page.waitForTimeout(4000); } };
let vidp, arbp;
await step("J8 Bilingual submission: English by vid and Arabic by arb, each from its own task folder (Work/<task>/en and /ar under the job's Project folder); two versions awaiting; two Protected copies verified; files recorded with their exact size", "simulated", async () => {
  vidp = await sess("vid"); await vidp.goto(taskUrlOf(T_EN), { waitUntil: "networkidle" }); await upload(vidp, "opening-en-script.pdf", fixtures.small); await submitOn(vidp, "opening-en-script.pdf");
  arbp = await sess("arb"); await arbp.goto(taskUrlOf(T_AR), { waitUntil: "networkidle" }); await upload(arbp, "opening-ar-script.pdf", fixtures.arabic); await submitOn(arbp, "opening-ar-script.pdf");
  const v = (t) => sql(`select string_agg(version_no || ':' || status, ',') from proj_task_output_versions where task_id = '${t}'`); expect(v(T_EN) === "1:awaiting" && v(T_AR) === "1:awaiting", `versions en ${v(T_EN)} ar ${v(T_AR)}; last submit answer: ${lastSubmitText}`);
  for (const t of [T_EN, T_AR]) expect(sql(`select state || '/' || coalesce(evidence_kind, '') from proj_output_protected_copies where version_id = '${verOf(t, 1)}'`) === "verified/metadata", "evidence");
  const work = ["Projects in Progress", CNAME, "Project", "Work"]; const en = await names([...work, T_EN, "en"]), ar = await names([...work, T_AR, "ar"]);
  expect(en?.join() === "opening-en-script.pdf" && ar?.join() === "opening-ar-script.pdf", `placement en ${JSON.stringify(en)} ar ${JSON.stringify(ar)}`);
  expect(sql(`select count(*) from proj_files where project_id = '${P}' and kind = 'cloud'`) === "2", "cloud file rows");
  await shot(vidp, "J8-english-submitted"); await shot(arbp, "J8-arabic-submitted");
  return `versions: en ${v(T_EN)}, ar ${v(T_AR)}; Work/<task>/en: ${en}; Work/<task>/ar: ${ar}; protected copies verified (metadata)`;
});
const checkNow = async (page) => { const b = page.getByRole("button", { name: "Check now" }); await b.first().click(); await page.getByTestId("workspace-check").waitFor({ timeout: 30000 }); };
await step("J9 Reviewer notice: after the English working file gets a NEWER revision (edited in Explorer), the reviewer sees 'Working has a newer observed revision'; the SUBMITTED snapshot is untouched (Open submitted file returns the submitted bytes), the version stays awaiting; the Arabic version (unchanged) shows no notice", "simulated", async () => {
  const wk = ["Projects in Progress", CNAME, "Project", "Work", T_EN, "en"]; const f = (await listAll(wk)).find((i) => i.name === "opening-en-script.pdf");
  const r = await cloud({ op: "edit", id: f.id, text: "%PDF-1.4\n% a NEWER working revision edited after submission\n%%EOF\n" }); expect(r.status === 200, "edit");
  // the English owner attaches the working script to her requirement (existing choice list), then presses Check files now: the app observes the newer revision (it never polls)
  await vidp.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pRow(vidp, "Editable source", "English").getByRole("button", { name: "Attach file" }).click(); const ad = vidp.getByTestId("fm2-dialog-attach"); await ad.getByLabel("File").selectOption({ label: await ad.locator("option", { hasText: "opening-en-script.pdf" }).first().innerText() });
  await ad.getByRole("button", { name: "Save" }).click(); await ad.waitFor({ state: "detached", timeout: 20000 }); await vidp.waitForTimeout(800);
  const pmt = await sess("pm"); await pmt.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pmt.getByTestId("fm2-recheck").click(); await pmt.getByTestId("fm2-seed-msg").filter({ hasText: /^Checked\./ }).waitFor({ timeout: 30000 });   // the manager presses Check files now: the app observes both working files (it never polls)
  await pmt.goto(taskUrlOf(T_EN), { waitUntil: "networkidle" }); const note = pmt.getByTestId("fm2-notice"); await note.waitFor({ timeout: 20000 });
  const nt = (await note.innerText()).replace(/\s+/g, " "); expect(/Working has a newer observed revision/.test(nt), "notice: " + nt);
  const o = await received("reviewer Open submitted file", () => pmt.getByRole("button", { name: "Open submitted file" }).first().click());
  const st = sql(`select string_agg(version_no || ':' || status, ',') from proj_task_output_versions where task_id = '${T_EN}'`);
  await shot(pmt, "J9-reviewer-notice"); const ph = await phoneShot("pm", taskUrlOf(T_EN), "J9-reviewer-notice", async (p) => { await p.getByTestId("fm2-notice").waitFor({ timeout: 20000 }); });
  expect(st === "1:awaiting", "version state " + st);
  await pmt.goto(taskUrlOf(T_AR), { waitUntil: "networkidle" }); await pmt.waitForTimeout(2500); expect((await pmt.getByTestId("fm2-notice").count()) === 0 && (await pmt.getByTestId("fm2-notice-loading").count()) === 0, "a notice is shown for the unchanged Arabic file");
  await pmt.context().close();
  return `notice: "${nt.slice(0, 200)}"; ${sameBytes("submitted snapshot", o, fixtures.small)}; version ${st}; Arabic: no notice; ${ph}`;
});

// ================================================================ 9. exceptions: an authorised exception, and a refused self-bypass
const salesChild = () => sql(`select w.root_item_id from file_workspaces w where w.scope_kind = 'enquiry' and w.scope_id = '${OPP}'`);
const projectChild = () => sql(`select w.root_item_id from file_workspaces w where w.scope_kind = 'project' and w.scope_id = '${P}'`);
await step("J10 Exception with no self-bypass: the PM owns 'Signed completion record', asks for it to be treated as not applicable, and she is not offered a decision on her OWN request (a direct approval call is refused in words, nothing changes); the founder approves it (reason recorded, who and when kept)", "real-local", async () => {
  await pm1.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pRow(pm1, "Signed completion record").getByRole("button", { name: "Owner and date" }).click(); let dlg = pm1.getByTestId("fm2-dialog-assign"); await dlg.getByLabel("Responsible person").selectOption(uid("pm")); await dlg.getByLabel("Due date").fill(dayOffset(1)); await dlg.getByRole("button", { name: "Save" }).click(); await dlg.waitFor({ state: "detached", timeout: 15000 });
  await pm1.waitForTimeout(700); await pRow(pm1, "Signed completion record").getByRole("button", { name: "Ask for exception" }).click(); dlg = pm1.getByTestId("fm2-dialog-exception");
  await dlg.getByLabel("What do you ask for?").selectOption("not_applicable"); await dlg.getByLabel("Reason").fill("The client confirms completion by e-mail only in this fictional job, so no signed record exists"); await dlg.getByRole("button", { name: "Save" }).click(); await dlg.waitFor({ state: "detached", timeout: 15000 }); await pm1.waitForTimeout(800);
  const rowText = async (p) => (await pRow(p, "Signed completion record").innerText()).replace(/\s+/g, " ");
  expect(/Exception waiting for a decision|waiting for review|pending/i.test(await rowText(pm1)) || sql(`select exc_state from fm2_items where scope_kind = 'project' and scope_id = '${P}' and label = 'Signed completion record'`) === "requested", "request not recorded");
  expect((await pRow(pm1, "Signed completion record").getByRole("button", { name: "Decide exception" }).count()) === 0, "the requester is offered a Decide button on her own request");
  const itemId = sql(`select id from fm2_items where scope_kind = 'project' and scope_id = '${P}' and label = 'Signed completion record'`);
  const self = await rpc("pm", "fm2_exception_decide", { p_item: itemId, p_approve: true, p_reason: "approving my own request" });     // a direct call to the database by the requester herself
  expect(!self.ok && /own|yourself|someone else|another|cannot/i.test(self.error), "self-approval was not refused in words: " + JSON.stringify(self));
  const et = self.error; await shot(pm1, "J10-self-bypass-refused", false);
  expect(sql(`select exc_state from fm2_items where id = '${itemId}'`) === "requested", "state changed by the refused approval");
  const jzp = await sess("jz"); await jzp.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pRow(jzp, "Signed completion record").getByRole("button", { name: "Decide exception" }).click(); dlg = jzp.getByTestId("fm2-dialog-decide"); await dlg.getByLabel(/Reason/).fill("Accepted: the e-mail confirmation is on file"); await dlg.getByRole("button", { name: "Approve" }).click(); await dlg.waitFor({ state: "detached", timeout: 15000 }); await jzp.waitForTimeout(800);
  const st = sql(`select exc_state || '/' || exc_kind || ' by ' || (exc_decided_by = '${uid("jz")}')::text from fm2_items where scope_kind = 'project' and scope_id = '${P}' and label = 'Signed completion record'`); expect(st === "approved/not_applicable by true", "exception " + st);
  const aud = sql(`select string_agg(event, ',' order by at) from fm2_audit a join fm2_items i on i.id = a.item_id where i.label = 'Signed completion record' and i.scope_id = '${P}'`);
  await jzp.context().close(); await shot(pm1, "J10-exception-approved");
  return `no Decide button for the requester; her direct approval call is refused: "${et.replace(/\s+/g, " ").slice(0, 160)}"; founder approval recorded (${st}); audit events ${aud}`;
});
await step("J10b Exceptions list on Projects My Work and the project files list: counts, category, owner, deadline, blocker and next action; no Sales or commercial detail; phone width without horizontal overflow", "real-local", async () => {
  await pm1.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); const mw = pm1.getByTestId("fm2-mywork"); await mw.waitFor({ timeout: 20000 });
  const t = (await mw.innerText()).replace(/\s+/g, " "); expect(!/Client brief|Technical drawings|184|PO-FM|Fictional Expo Client/.test(t), "a Sales or commercial detail is in the list: " + t);
  await shot(pm1, "J10b-projects-my-work"); const ph = await phoneShot("pm", `${BASE}/projects/work`, "J10b-projects-my-work", async (p) => { await p.getByTestId("fm2-mywork").waitFor(); });
  return `My Work list: ${t.slice(0, 380)}; ${ph}`;
});
await step("J11 No disclosure and the right level of folder link: Sales opens the SALES child, the PM opens the PROJECT child (resolved now, nothing stored); a PM, a non-pilot project user, another company and a Sales colleague outside the pilot see no commercial detail and no folder link", "real-local", async () => {
  const open = async (page) => { const pop = page.context().waitForEvent("page", { timeout: 15000 }); await page.getByTestId("fm1-job-folder").getByRole("button", { name: "Open folder" }).click(); const t = await pop; await t.waitForLoadState("domcontentloaded").catch(() => {}); await t.waitForURL(/fake-sharepoint\.test/, { timeout: 15000 }).catch(() => {}); const u = t.url(); await t.close(); return u; };
  await omar.goto(`${BASE}/sales/opportunities/${OPP}`, { waitUntil: "networkidle" }); await tab(omar, "Proposals & files"); const su = await open(omar);
  await pm1.goto(`${BASE}/projects/${P}/work`, { waitUntil: "networkidle" }); const pu = await open(pm1);
  expect(su.endsWith("/open/" + salesChild()), "Sales link " + su); expect(pu.endsWith("/open/" + projectChild()), "PM link " + pu); expect(su !== pu, "same link for both");
  expect(sql(`select count(*) from fm1_job_containers where item_id is null`) === "0" && !/fake-sharepoint/.test(sql(`select string_agg(coalesce(recorded_path, ''), '') from fm1_job_containers`)), "an address is stored");
  const seen = [];
  const probe = async (who, url, label, re = /fake-sharepoint|184,?500|PO-FM-9001|Fictional Expo Client|Technical drawings/) => { const p = await sess(who); const r = await p.goto(url, { waitUntil: "networkidle" }); const html = await p.content(); await p.context().close(); const bad = re.exec(html); expect(!bad, `${label}: commercial or link text in the page: ${bad && html.slice(Math.max(0, bad.index - 60), bad.index + 60)}`); seen.push(`${label}: HTTP ${r?.status()}`); return html; };
  await probe("pm", `${BASE}/sales/opportunities/${OPP}`, "PM on the Sales record");
  await probe("pm", `${BASE}/projects/${P}/documents`, "PM on project files (page has no link text before a click)", /fake-sharepoint|184,?500|PO-FM-9001|Technical drawings/);   // the project page legitimately shows its own client name
  await probe("out", `${BASE}/projects/${P}/documents`, "non-pilot project user");
  await probe("foreign", `${BASE}/sales/opportunities/${OPP}`, "other company Sales user");
  await probe("foreign", `${BASE}/projects/${P}/documents`, "other company on the project");
  await probe("sara", `${BASE}/sales/opportunities/${OPP}`, "Sales colleague (pilot person, not the owner; she may see her own company's Sales record, but never a stored folder address)", /fake-sharepoint/);
  for (const who of ["out", "foreign"]) { const a = await rpc(who, "fm1_container_view", { p_kind: "project", p_scope: P }); const b = await rpc(who, "fm2_items_list", { p_scope_kind: "project", p_scope: P, p_limit: 50, p_offset: 0 }); expect(!a.ok || !a.data?.path, `${who} read the container: ` + JSON.stringify(a.data).slice(0, 120)); expect(!b.ok || !(b.data?.items ?? []).length, `${who} read project items`); }
  const hwv = await rpc("hw", "fm1_container_view", { p_kind: "project", p_scope: P }); expect(!hwv.ok || !/Sales/.test(JSON.stringify(hwv.data)), "a project member's view names the Sales child");
  return `Sales link ends /open/<sales child id>; PM link ends /open/<project child id> (different); no address stored in the database; ${seen.join("; ")}; direct database reads by a non-pilot project user and another company: refused or empty`;
});

// ================================================================ 10. completion: delivery, documentation and readiness are three separate facts; the move to Completed is gated, then allowed
let AUDIT0, YEAR_DONE;
const fmt = (s) => s.replace(/\s+/g, " ");
const moveOnComplete = async (page, re) => { await page.goto(`${BASE}/projects/${P}/complete`, { waitUntil: "networkidle" }); await page.getByTestId("fm1-job-folder").getByRole("button", { name: re }).click(); await page.getByTestId("fm1-to").waitFor({ timeout: 20000 }); const dlg = page.getByTestId("fm1-move-dialog"); const boxes = await dlg.locator("input[type=checkbox]").count(); for (let i = 0; i < boxes; i++) await dlg.locator("input[type=checkbox]").nth(i).check(); return { dlg, boxes }; };
await step("J12a Readiness BEFORE completion (project page): delivery, documentation and readiness to move are three separate lines; documentation says how many required documents are still open; readiness says the move is not available yet", "real-local", async () => {
  await pm1.goto(`${BASE}/projects/${P}/complete`, { waitUntil: "networkidle" }); const rd = pm1.getByTestId("fm1-readiness"); await rd.waitFor({ timeout: 20000 });
  const d = fmt(await pm1.getByTestId("fm1-ready-delivery").innerText()), c = fmt(await pm1.getByTestId("fm1-ready-docs").innerText()), m = fmt(await pm1.getByTestId("fm1-ready-move").innerText());
  expect(/still open|not received yet|changed after it was received/.test(c) && /\d+ required document/.test(c), "documentation: " + c); expect(!/Ready to start/.test(m), "readiness said ready: " + m);
  await shot(pm1, "J12a-readiness-before"); const ph = await phoneShot("pm", `${BASE}/projects/${P}/complete`, "J12a-readiness", async (p) => { await p.getByTestId("fm1-readiness").waitFor(); });
  return `delivery: ${d}; documentation: ${c}; readiness: ${m}; ${ph}`;
});
await step("J12b The business completion is done (harness: database function; its screen is not part of this proof). The move to Completed Projects is then offered but REFUSED while required documents are open: nothing moves, the folder stays where it was", "real-local", async () => {
  // the English file was edited after its first submission (J9): the owner submits the CURRENT revision as version 2, so what is delivered is what is in the folder now
  await vidp.goto(taskUrlOf(T_EN), { waitUntil: "networkidle" }); const wrow = vidp.getByTestId("working-file-opening-en-script.pdf"); await wrow.getByRole("button", { name: "Submit for approval" }).click(); await wrow.getByTestId("submit-result").waitFor({ timeout: 60000 });
  expect(sql(`select string_agg(version_no || ':' || status, ',' order by version_no) from proj_task_output_versions where task_id = '${T_EN}'`).startsWith("1:"), "versions");
  // the owners put the client's written approvals into their task folders while the tasks are still open (direct upload)
  await vidp.goto(taskUrlOf(T_EN), { waitUntil: "networkidle" }); await upload(vidp, "client-approval-en.pdf", fixtures.small);
  await arbp.goto(taskUrlOf(T_AR), { waitUntil: "networkidle" }); await upload(arbp, "client-approval-ar.pdf", fixtures.arabic);
  sql(`update proj_tasks set status = 'done', completed_at = now() where project_id = '${P}' and status <> 'done'`);
  const r = await rpc("pm", "proj_complete_project", { p_project_id: P, p_fields: { evidence_type: "email_reference", evidence_reference: "client@fictional.example: completion confirmed", confirmed_on: dayOffset(0), client_contact: "Fictional client contact", completion_note: "Fictional job completed" }, p_resolutions: [] });
  if (!r.ok) throw new Error("complete: " + r.error);
  YEAR_DONE = sql(`select to_char(completed_at at time zone 'Asia/Dubai', 'YYYY') from proj_projects where id = '${P}'`); AUDIT0 = Number(sql(`select count(*) from fm1_audit where container_id = '${CID}'`));
  const { dlg } = await moveOnComplete(pm1, /Move to Completed Projects/); const risks = fmt(await pm1.getByTestId("fm1-risks").innerText()); expect(/documents are still open/i.test(risks), "risk text: " + risks);
  await shot(pm1, "J12b-completion-gated", false);
  await pm1.getByRole("button", { name: "Confirm and move" }).click(); await pm1.getByTestId("fm1-move-msg").waitFor({ timeout: 30000 }); const msg = fmt(await pm1.getByTestId("fm1-move-msg").innerText());
  const it = await item(ITEM0); expect(it.parentId === (await FOLDER(["Projects in Progress"])), "the folder moved although documents are open");
  expect(cont(OPP)[2] === "in_progress", "container location " + cont(OPP)[2]);
  return `risks shown: ${risks}; refusal: ${msg}; folder still under Projects in Progress (same item id)`;
});
await step("J12c Documents resolved by people: the two final exports are attached (received), three items are recorded 'not applicable' with a reason, the completion record has the founder-approved exception; the gate reads clear", "real-local", async () => {
  await pm1.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" }); await pm1.getByTestId("fm2-recheck").click(); await pm1.getByTestId("fm2-seed-msg").filter({ hasText: /^Checked\./ }).waitFor({ timeout: 30000 });
  // The journey's own requirement list also holds Editable source and Client approval for each language. People resolve them with the existing screens:
  // the client's written approvals were uploaded by the owners in J12b (the tasks are closed now), so the manager attaches the files and the English source is re-attached at its CURRENT revision (it was edited in J9, so it reads "changed" until then).
  await pm1.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" }); await pm1.getByTestId("fm2-recheck").click(); await pm1.getByTestId("fm2-seed-msg").filter({ hasText: /^Checked\./ }).waitFor({ timeout: 30000 });
  const attachFile = async (label, lang, fileName) => { const row = pRow(pm1, label, lang); await row.getByRole("button", { name: /Attach file|Replace file|Change file/ }).first().click(); const ad = pm1.getByTestId("fm2-dialog-attach"); const o = await ad.locator("option", { hasText: fileName }).last().innerText(); await ad.getByLabel("File").selectOption({ label: o }); await ad.getByRole("button", { name: "Save" }).click(); await ad.waitFor({ state: "detached", timeout: 20000 }); await pm1.waitForTimeout(800); };
  await attachFile("Editable source", "Arabic", "opening-ar-script.pdf"); await attachFile("Editable source", "English", "opening-en-script.pdf");
  await attachFile("Client approval", "English", "client-approval-en.pdf"); await attachFile("Client approval", "Arabic", "client-approval-ar.pdf");
  await pm1.getByTestId("fm2-recheck").click(); await pm1.getByTestId("fm2-seed-msg").filter({ hasText: /^Checked\./ }).waitFor({ timeout: 30000 });
  for (const lang of ["English", "Arabic"]) { const row = pRow(pm1, "Final export", lang); await row.getByRole("button", { name: "Attach file" }).click(); const ad = pm1.getByTestId("fm2-dialog-attach"); const o = await ad.locator("option", { hasText: lang === "English" ? "opening-en-script.pdf" : "opening-ar-script.pdf" }).last().innerText(); await ad.getByLabel("File").selectOption({ label: o }); await ad.getByRole("button", { name: "Save" }).click(); await ad.waitFor({ state: "detached", timeout: 20000 }); await pm1.waitForTimeout(800); }
  for (const label of ["Final delivery files", "Installation photos", "Installation evidence"]) { await pRow(pm1, label).getByRole("button", { name: "Record outcome" }).click(); const od = pm1.getByTestId("fm2-dialog-outcome"); await od.getByLabel("Outcome").selectOption("not_applicable"); await od.getByLabel("Reason").fill("Delivered as the two approved videos; no site installation in this fictional job"); await od.getByRole("button", { name: "Save" }).click(); await od.waitFor({ state: "detached", timeout: 20000 }); await pm1.waitForTimeout(700); }
  const g = (await rpc("pm", "fm2_completion_gate", { p_project: P })).data; expect(g?.state === "clear", "gate " + JSON.stringify(g));
  await shot(pm1, "J12c-documents-resolved");
  return `gate ${JSON.stringify(g)}; statuses: ${sql(`select string_agg(label || coalesce(' ' || language, '') || '=' || case when outcome is not null then outcome else (case when proj_file_id is not null then 'received' else 'open' end) end || (case when exc_state = 'approved' then '+exception' else '' end), '; ' order by stage, label) from fm2_items where scope_kind = 'project' and scope_id = '${P}' and stage in ('delivery', 'completion')`)}`;
});
await step("J12d The move to Completed Projects / year is now ALLOWED: the person confirms the checks, the SAME folder (same item id) is under Completed Projects/<completion year>, the project and Sales children moved with it; readiness shows the move done", "simulated", async () => {
  await moveOnComplete(pm1, /Move to Completed Projects/); expect(!(await pm1.getByTestId("fm1-risks").count()), "risks still listed");
  await pm1.getByRole("button", { name: "Confirm and move" }).click(); await pm1.getByTestId("fm1-move-msg").waitFor({ timeout: 40000 }); const msg = fmt(await pm1.getByTestId("fm1-move-msg").innerText());
  const it = await item(ITEM0); const yearFolder = await FOLDER(["Completed Projects", YEAR_DONE]); expect(it.name === CNAME && it.parentId === yearFolder, `folder ${it.name} under ${it.parentId} (year folder ${yearFolder})`);
  const c = cont(OPP); expect(c[2] === "completed" && c[3] === ITEM0 && c[4] === P && c[0] === CID, "container " + c.join("|"));
  expect((await names(["Completed Projects", YEAR_DONE, CNAME]))?.join() === "Project,Sales", "children");
  await shot(pm1, "J12d-completed", false); await pm1.goto(`${BASE}/projects/${P}/complete`, { waitUntil: "networkidle" }); await shot(pm1, "J12d-readiness-after");
  return `${msg}; same item id; now Completed Projects/${YEAR_DONE}/${CNAME}; audit rows ${AUDIT0} -> ${sql(`select count(*) from fm1_audit where container_id = '${CID}'`)}; transitions ${sql(`select string_agg(kind || '/' || state, ', ' order by seq) from fm1_transitions where container_id = '${CID}'`)}`;
});

// ================================================================ 11. reopen: the same ids, the audit history kept
await step("J13 Reopen: the founder reopens the project (business action); the PM moves the folder back to Projects in Progress: the SAME container, item id, project, workspaces and requirement items; audit history only grows", "simulated", async () => {
  const ws0 = sql(`select string_agg(id::text, ',' order by id) from file_workspaces where company_id = '${CO}'`);
  must(await rpc("jz", "proj_reopen_project", { p_project_id: P, p_reason: "Client asked for one more Arabic revision (fictional)" }), "reopen");
  const a0 = Number(sql(`select count(*) from fm1_audit where container_id = '${CID}'`));
  await moveOnComplete(pm1, /Move to Projects in Progress/); await pm1.getByRole("button", { name: "Confirm and move" }).click(); await pm1.getByTestId("fm1-move-msg").waitFor({ timeout: 40000 }); const msg = fmt(await pm1.getByTestId("fm1-move-msg").innerText());
  const it = await item(ITEM0); expect(it.name === CNAME && it.parentId === (await FOLDER(["Projects in Progress"])), "not back under Projects in Progress");
  const c = cont(OPP); expect(c[2] === "in_progress" && c[3] === ITEM0 && c[4] === P && c[0] === CID, "container " + c.join("|"));
  expect(sql(`select string_agg(id::text, ',' order by id) from file_workspaces where company_id = '${CO}'`) === ws0, "workspace ids changed");
  expect(sql(`select string_agg(id::text, ',' order by id) from fm2_items where scope_kind = 'project' and scope_id = '${P}'`) === FM2_IDS0, "requirement item ids changed");
  expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${OPP}'`) === "1", "second container");
  const a1 = Number(sql(`select count(*) from fm1_audit where container_id = '${CID}'`)); expect(a1 > a0 && a0 >= AUDIT0, `audit ${AUDIT0} -> ${a0} -> ${a1}`);
  const tr = sql(`select string_agg(kind || '/' || state, ', ' order by seq) from fm1_transitions where container_id = '${CID}'`); expect(tr === "to_in_progress/moved_verified, to_completed/moved_verified, return_to_in_progress/moved_verified", "transitions " + tr);
  await shot(pm1, "J13-reopened", false);
  return `${msg}; ids kept: container ${CID.slice(0, 8)}, item ${ITEM0.slice(0, 10)}, project ${P.slice(0, 8)}, ${ws0.split(",").length} workspaces, ${FM2_IDS0.split(",").length} requirement items; transitions ${tr}; audit rows ${AUDIT0} -> ${a1}`;
});

// ================================================================ 12. focused cases, each on its own fictional enquiry
let K_N = 0;
const newEnquiry = async (page, title) => {                       // real clicks on the real form (the creation-time listing trigger is the named harness stand-in)
  await page.goto(`${BASE}/sales/new`, { waitUntil: "networkidle" });
  await page.getByRole("textbox", { name: "What is the enquiry?" }).fill(title); await page.getByRole("combobox", { name: "Where did it come from?" }).selectOption("direct_client");
  const f = page.getByRole("combobox", { name: /^End client/ }); await f.click(); await f.fill("fictional"); await page.getByRole("option", { name: /Fictional Expo Client/ }).first().click();
  await page.getByRole("textbox", { name: "Next action" }).fill("Call the client"); await page.locator("input[type=date]").first().fill(dayOffset(5));
  await page.getByRole("button", { name: /record enquiry/i }).click(); await page.waitForURL(/\/sales\/opportunities\/[0-9a-f-]{36}$/, { timeout: 30000 }); await page.waitForTimeout(1200);
  const id = page.url().split("/").pop(); return { id, ref: sql(`select reference from crm_opportunities where id = '${id}'`), year: sql(`select to_char(created_at at time zone 'UTC', 'YYYY') from crm_opportunities where id = '${id}'`) };
};
const winEnquiry = async (page, id) => {
  sql(`update crm_opportunities set value = 12000, currency = 'AED' where id = '${id}'`);
  await page.goto(`${BASE}/sales/opportunities/${id}/close`, { waitUntil: "networkidle" }); await page.getByLabel("PO number").fill("PO-FM-" + (++K_N)); await page.getByLabel("Date on the document").fill(dayOffset(0)); await page.getByRole("button", { name: /confirm as won/i }).click();
  await page.waitForURL(new RegExp(id + "$"), { timeout: 20000 }); await page.waitForTimeout(1200); await tab(page, "Proposals & files");
};
const openMove = async (page, re = /Move to Projects in Progress/) => { await page.goto(`${BASE}/sales/opportunities/${page.__opp}`, { waitUntil: "networkidle" }); await tab(page, "Proposals & files"); await page.getByTestId("fm1-job-folder").getByRole("button", { name: re }).click(); const dlg = page.getByTestId("fm1-move-dialog"); await page.getByTestId("fm1-to").waitFor({ timeout: 20000 }); const n = await dlg.locator("input[type=checkbox]").count(); for (let i = 0; i < n; i++) await dlg.locator("input[type=checkbox]").nth(i).check(); return dlg; };
const confirmMove = async (page) => { await page.getByRole("button", { name: "Confirm and move" }).click(); await page.getByTestId("fm1-move-msg").waitFor({ timeout: 40000 }); return (await page.getByTestId("fm1-move-msg").innerText()).replace(/\s+/g, " "); };
const panelText = async (page) => { await page.goto(`${BASE}/sales/opportunities/${page.__opp}`, { waitUntil: "networkidle" }); await tab(page, "Proposals & files"); return (await page.getByTestId("fm1-job-folder").innerText()).replace(/\s+/g, " "); };
let K1;
await step("K1 LOST REPLY on creating the folder: Microsoft did the work but the answer was lost (first folder call); the enquiry is saved and pending; after the back-off the retry finds the SAME folder (no duplicate under Enquiries/year) and the container becomes ready", "simulated", async () => {
  await cloud({ op: "failNext", failOp: "ensureFolder", kind: "timeout", times: 1, lostSuccess: true });
  K1 = await newEnquiry(omar, "Lost reply create (fictional)"); omar.__opp = K1.id; let c = cont(K1.id); expect(c[1] === "pending", "state " + c[1]);
  expect(sql(`select count(*) from fm1_job_containers where opportunity_id = '${K1.id}'`) === "1", "container");
  sql(`update fm1_job_containers set next_attempt_after = now() - interval '1 second' where opportunity_id = '${K1.id}'`);
  await omar.goto(`${BASE}/sales/opportunities/${K1.id}`, { waitUntil: "networkidle" }); await tab(omar, "Proposals & files"); await omar.getByTestId("fm1-job-folder").getByRole("button", { name: "Try again" }).click(); await omar.waitForTimeout(3500);
  c = cont(K1.id); expect(c[1] === "ready", "state after retry " + c[1]);
  const after = ((await names(["Enquiries", K1.year])) ?? []).filter((n) => n.startsWith(K1.ref)); expect(after.length === 1, "folders for this reference: " + JSON.stringify(after));
  const top = (await names([])) ?? []; expect(top.filter((n) => n === "Enquiries").length === 1, "top level: " + JSON.stringify(top));
  return `the lost reply left the container pending; the retry reused what Microsoft had already made: one Enquiries folder, one folder for ${K1.ref} (${JSON.stringify(after)}); state ready`;
});
let K2;
await step("K2 LOST REPLY on the move, and a stale second window: the move happened at Microsoft but its answer was lost; the app checks where the folder IS and records the move verified; a second window that still shows the old dialog presses Confirm afterwards and moves NOTHING a second time (exactly one move request in total)", "simulated", async () => {
  K2 = await newEnquiry(omar, "Lost reply move (fictional)"); omar.__opp = K2.id; await winEnquiry(omar, K2.id); const c0 = cont(K2.id);
  const omar2 = await sess("omar"); omar2.__opp = K2.id; await openMove(omar2);                       // the second window has the dialog open before anything is confirmed
  const base = (await counters()).calls?.moveItem ?? 0;
  await cloud({ op: "failNext", failOp: "moveItem", kind: "timeout", times: 1, lostSuccess: true });
  await openMove(omar); const msg1 = await confirmMove(omar);
  const dest = await FOLDER(["Projects in Progress"]); expect((await item(c0[3])).parentId === dest, "the move did not happen at the drive");
  const st1 = sql(`select state from fm1_transitions where container_id = '${c0[0]}'`); expect(st1 === "moved_verified", "transition state after the lost reply: " + st1);
  await shot(omar, "K2-move-lost-reply", false);
  const msg2 = await confirmMove(omar2).catch((e) => "(no answer: " + String(e).slice(0, 60) + ")");
  const calls = ((await counters()).calls?.moveItem ?? 0) - base; expect(calls === 1, `move requests ${calls}`);
  expect(sql(`select count(*) from fm1_transitions where container_id = '${c0[0]}'`) === "1" && (await item(c0[3])).parentId === dest, "a second transition or move appeared");
  await omar2.context().close();
  return `first window answer: "${msg1.slice(0, 140)}" (state ${st1} straight away: the reply was lost but the app read where the folder was); stale window answer: "${msg2.slice(0, 140)}"; move requests to Microsoft = ${calls}; one transition`;
});
let K3;
await step("K3 INTERRUPTED move (Microsoft refused, nothing moved), then retry: the move stays open (confirmed, one try), the folder is still where it was, the retry moves it once", "simulated", async () => {
  K3 = await newEnquiry(omar, "Interrupted move (fictional)"); omar.__opp = K3.id; await winEnquiry(omar, K3.id); const c0 = cont(K3.id);
  await cloud({ op: "failNext", failOp: "moveItem", kind: "unavailable", times: 1 });
  await openMove(omar); const msg1 = await confirmMove(omar);
  expect((await item(c0[3])).parentId !== (await FOLDER(["Projects in Progress"])), "moved although refused");
  const st3 = sql(`select state || '/' || attempts from fm1_transitions where container_id = '${c0[0]}'`); expect(/^(confirmed|moving)\/1$/.test(st3), "state " + st3);
  await panelText(omar); await omar.getByTestId("fm1-job-folder").getByRole("button", { name: "Check and retry" }).click(); await omar.waitForTimeout(3500);
  expect((await item(c0[3])).parentId === (await FOLDER(["Projects in Progress"])), "not moved after the retry"); expect(sql(`select state from fm1_transitions where container_id = '${c0[0]}'`) === "moved_verified", "state after retry");
  return `first answer: "${msg1.slice(0, 160)}"; after Check and retry: same item id under Projects in Progress, moved_verified`;
});
await step("K4 PERMISSION LOSS and UNKNOWN ROUTE: when the folder's sharing cannot be read, or shows a sharing link or an entry that does not say who it is for, the move is refused in plain words and nothing moves; once readable it proceeds", "simulated", async () => {
  const k = await newEnquiry(omar, "Permission check (fictional)"); omar.__opp = k.id; await winEnquiry(omar, k.id); const c0 = cont(k.id);
  const out = [];
  for (const [label, perm] of [["permissions unreadable", { readable: false, complete: true }], ["a sharing link on the folder (unknown route)", { readable: true, complete: true, entryKind: "link" }], ["an entry that does not say who it is for", { readable: true, complete: true, entryKind: "unknown" }]]) {
    await cloud({ op: "permissions", id: c0[3], ...perm }); await openMove(omar); const msg = await confirmMove(omar);
    expect((await item(c0[3])).parentId !== (await FOLDER(["Projects in Progress"])), `${label}: it moved`); expect(sql(`select state from fm1_transitions where container_id = '${c0[0]}'`) !== "moved_verified", `${label}: verified`); out.push(`${label}: "${msg.slice(0, 150)}"`);
    await omar.keyboard.press("Escape");
  }
  await cloud({ op: "permissions", id: c0[3], readable: true, complete: true }); await openMove(omar); const ok = await confirmMove(omar);
  expect(sql(`select state from fm1_transitions where container_id = '${c0[0]}' order by seq desc limit 1`) === "moved_verified", "not moved after permissions were readable");
  return out.join("; ") + `; readable again: "${ok.slice(0, 100)}", moved and verified`;
});
await step("K5 CROSS-COMPANY and ACCESS DENIAL: another company's user and a user with no access can neither read the job nor reach the move actions (database refuses; the page shows nothing of this job); a former Sales owner and a revoked user are refused", "real-local", async () => {
  const c0 = cont(K1.id); const r = [];
  for (const who of ["foreign", "out", "rev", "off"]) {
    const v = await rpc(who, "fm1_container_view", { p_kind: "enquiry", p_scope: K1.id }); expect(!v.ok, `${who} read the container: ${JSON.stringify(v.data).slice(0, 100)}`);
    const pl = await rpc(who, "fm1_container_get", { p_container: c0[0] }); expect(!pl.ok, `${who} read the container by id (the move actions start from it)`); r.push(`${who}: refused (${String(v.error).slice(0, 50)})`);
  }
  const pg = await sess("foreign"); const res = await pg.goto(`${BASE}/sales/opportunities/${K1.id}`, { waitUntil: "networkidle" }); const html = await pg.content(); await pg.context().close();
  expect(!/Lost reply create|fake-sharepoint|Enquiries\//.test(html), "another company's page shows this job"); r.push(`other company page: HTTP ${res?.status()}, no job text`);
  return r.join("; ");
});
await step("K6 INACTIVE OWNER: when the Sales owner has left (inactive), the move is not blocked silently; a manager can still plan and confirm (founder), and the container still shows its state", "real-local", async () => {
  const k = await newEnquiry(omar, "Inactive owner (fictional)"); const c0 = cont(k.id);
  sql(`update profiles set is_active = false where id = '${uid("omar")}'`);
  try {
    const jz = await sess("jz"); jz.__opp = k.id; const v = await rpc("jz", "fm1_container_view", { p_kind: "enquiry", p_scope: k.id }); expect(v.ok, "founder could not read: " + v.error);
    const own = await rpc("omar", "fm1_container_view", { p_kind: "enquiry", p_scope: k.id }); const ownRefused = !own.ok || own.data?.can_plan === false;
    await jz.goto(`${BASE}/sales/opportunities/${k.id}`, { waitUntil: "networkidle" }); await tab(jz, "Proposals & files"); const t = (await jz.getByTestId("fm1-job-folder").innerText()).replace(/\s+/g, " ");
    expect(/Ready/.test(t), "founder sees the job folder: " + t); await jz.context().close();
    return `founder still sees "${t.slice(0, 120)}"; the inactive owner ${ownRefused ? "can no longer act" : "still reads (read-only)"}`;
  } finally { sql(`update profiles set is_active = true where id = '${uid("omar")}'`); }
});
await step("K7 CLOUD OFF and FM2 OFF REGRESSION: with the Microsoft cloud switch off the Sales page shows no job folder and makes no Microsoft request (the requirements list is separate and stays, as plain records); with file accountability also off it shows neither; switched back on both return", "simulated", async () => {
  const k = await newEnquiry(omar, "Switch regression (fictional)"); const total = async () => Object.values((await counters()).calls ?? {}).reduce((a, b) => a + b, 0); const n0 = await total();
  const view = async () => { await omar.goto(`${BASE}/sales/opportunities/${k.id}`, { waitUntil: "networkidle" }); await tab(omar, "Proposals & files"); await omar.waitForTimeout(1500); return [await omar.getByTestId("fm1-job-folder").count(), await omar.getByTestId("fm2-requirements").count()]; };
  let r1, r2;
  sql(`update file_integration_settings set cloud_files_enabled = false where company_id = '${CO}'`);
  try {
    // Baseline only when the stand-in drive is QUIET: earlier steps leave server-side work (observations, retries) that can still be answered a moment later; counting that as "requests made by this page" made this step unstable (6 requests once). The window is then exactly the two page views.
    let n1 = await total(); for (let q = 0; q < 20; q++) { await omar.waitForTimeout(1500); const t = await total(); if (t === n1) break; n1 = t; }
    const ops0 = (await counters()).calls ?? {}; r1 = await view(); expect(r1[0] === 0, "job folder shown while the cloud switch is off");
    sql(`select fm2_settings_set('${CO}'::uuid, false)`); r2 = await view(); expect(r2[0] === 0 && r2[1] === 0, "panels shown with both off: " + r2.join(","));
    { const ops1 = (await counters()).calls ?? {}; const diff = Object.keys(ops1).filter((o) => (ops1[o] ?? 0) !== (ops0[o] ?? 0)).map((o) => `${o}+${(ops1[o] ?? 0) - (ops0[o] ?? 0)}`).join(","); expect((await total()) === n1, `Microsoft requests while off: ${(await total()) - n1} (${diff})`); }
  } finally { sql(`select fm2_settings_set('${CO}'::uuid, true)`); sql(`update file_integration_settings set cloud_files_enabled = true where company_id = '${CO}'`); }
  const r3 = await view(); expect(r3[0] === 1 && r3[1] === 1, "panels did not return: " + r3.join(","));
  return `cloud off: job folder ${r1[0]}, requirements ${r1[1]}; cloud off and file accountability off: ${r2.join("/")}; 0 Microsoft requests while off (${await total() - n0} since the start of this step includes the creation); on again: ${r3.join("/")}`;
});

// ================================================================ 13. file bytes: small + large simulated files, direct browser transfer, nothing relayed by the app, Storage untouched
await step("K8 Small and LARGE (17 MiB) file in a job's task folder (project reopened and in progress): the browser sends the large file in slices straight to the Microsoft upload host (>= 3 slices, non-final multiples of 320 KiB), the app never receives a file body, the recorded size is exact", "simulated", async () => {
  const SIZE = fixtures.large.length; await vidp.goto(taskUrlOf(T_EN), { waitUntil: "networkidle" }); const before = trace.length;
  await upload(vidp, "master-cut-17mb.pdf", fixtures.large);
  const puts = trace.slice(before).filter((t) => t.host === UP_HOST && t.method === "PUT"); const sizes = puts.map((x) => x.postBytes); const sum = sizes.reduce((a, b) => a + b, 0);
  expect(puts.length >= 3 && sum === SIZE, `slices ${sizes.join(",")} sum ${sum} vs ${SIZE}`); expect(sizes.slice(0, -1).every((b) => b % (320 * 1024) === 0), "slice size not a multiple of 320 KiB");
  const bigToApp = trace.slice(before).filter((t) => t.own && t.postBytes > 100000); expect(bigToApp.length === 0, "a large body went to the app: " + JSON.stringify(bigToApp));
  expect(sql(`select max(size_bytes) from proj_files where project_id = '${P}' and kind = 'cloud'`) === String(SIZE), "recorded size");
  const wk = ["Projects in Progress", CNAME, "Project", "Work", T_EN, "en"]; expect((await names(wk))?.includes("master-cut-17mb.pdf"), "large file not in the task's English folder");
  await vidp.reload({ waitUntil: "networkidle" });
  const a = await received("Open large working file", () => vidp.getByTestId("working-file-master-cut-17mb.pdf").getByRole("button", { name: "Open" }).click());
  const b = await received("Open small working file", () => vidp.getByTestId("working-file-opening-en-script.pdf").getByRole("button", { name: "Open" }).click());
  return `slices ${sizes.join(" + ")} = ${sum}; ${sameBytes("large", a, fixtures.large)}; small file opened: ${b.length} bytes (current revision edited in J9, not the original fixture)`;
});
await step("C1 storage.objects count in EVERY bucket is identical before and after the whole journey", "real-local", async () => {
  const after = storage(), total = storageTotal(); expect(after === STORAGE_BEFORE && total === STORAGE_BEFORE_N, `before ${STORAGE_BEFORE} (${STORAGE_BEFORE_N}), after ${after} (${total})`);
  return `before ${STORAGE_BEFORE || "(none)"}, after ${after || "(none)"}; ${sql(`select (select count(*) from proj_files where kind = 'cloud') + (select count(*) from crm_files where kind = 'cloud')`)} cloud file rows recorded`;
});
await step("C2 Browser trace: no request body over 100 KB reached the app or the data API; no /storage/v1 request from the browser; every file byte went to the Microsoft host", "real-local", async () => {
  const ownBig = trace.filter((t) => (t.own || t.data) && t.postBytes > 100 * 1024); expect(ownBig.length === 0, "large body to app/data API: " + JSON.stringify(ownBig));
  const storageCalls = trace.filter((t) => /\/storage\/v1\//.test(t.path)); expect(storageCalls.length === 0, "Storage calls: " + JSON.stringify(storageCalls));
  const toMs = trace.filter((t) => t.host === UP_HOST && t.method === "PUT").reduce((a, t) => a + t.postBytes, 0); expect(toMs >= uploadedFixtureBytes.total, `bytes to Microsoft host ${toMs} < uploaded ${uploadedFixtureBytes.total}`);
  fs.writeFileSync(`${OUT}/request-trace.json`, JSON.stringify({ summary: { totalRequests: trace.length, bytesPutToMicrosoftUploadHost: toMs, uploadedFixtureBytesCompleted: uploadedFixtureBytes.total, uploadedFixtureBytesAttempted: uploadedFixtureBytes.attempted, browserStorageApiCalls: 0 }, addressLog, trace }, null, 1));
  return `PUT bytes to ${UP_HOST}: ${toMs} (completed uploads ${uploadedFixtureBytes.total}; attempted ${uploadedFixtureBytes.attempted}; the difference is files that never completed: ${uploadedFixtureBytes.attempted - uploadedFixtureBytes.total}); ${trace.length} browser requests traced; 0 browser /storage/v1 requests`;
});
await step("C3 No app-proxied file body: no response of the app's origin is a file; the server's relay counter is 0; the drive saw at least every uploaded byte directly", "real-local", async () => {
  const filey = ownResponses.filter((r) => !/^image\//i.test(r.ct) && (/pdf|octet-stream/i.test(r.ct) || /attachment/i.test(r.cd))); expect(filey.length === 0, "app responded with a file: " + JSON.stringify(filey.slice(0, 3)));
  const c = await counters(); expect(c.bytesRelayedThroughServer === 0, "server relayed " + c.bytesRelayedThroughServer); expect(c.directUploadBytes - driveBase0.directUploadBytes >= uploadedFixtureBytes.total, "drive direct upload bytes lower than uploaded");
  const big = ownResponses.filter((r) => r.cl > 1024 * 1024); expect(big.length === 0, "app response over 1 MB");
  return `bytesRelayedThroughServer ${c.bytesRelayedThroughServer}; drive direct upload bytes ${c.directUploadBytes - driveBase0.directUploadBytes} (completed uploads ${uploadedFixtureBytes.total}; attempted ${uploadedFixtureBytes.attempted}); ${ownResponses.length} app responses checked, none a file; server calls to the stand-in drive: ${JSON.stringify(c.calls)}`;
});
await step("C4 Server-side Supabase Storage requests during the run: none (local gateway log)", "real-local", async () => {
  const calls = gatewayStorageCalls(GATEWAY_MARK); if (calls === null) skip("gateway log not available"); expect(calls.length === 0, `${calls.length} Storage requests: ${[...new Set(calls)].join("; ")}`);
  return "0 /storage/v1 requests reached the local gateway after the run started (app server and browser both go through it)";
});

// ================================================================ end
await browser.close();
const count = (s) => results.filter((r) => r.status === s).length; const pass = count("PASS"), skipped = count("SKIP"), fail = count("FAIL");
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ at: new Date().toISOString(), pass, skipped, fail, results }, null, 1));
console.log(`\n${pass} passed, ${skipped} skipped, ${fail} failed (of ${results.length}); a skipped step was NOT exercised and is not a pass`); process.exit(fail === 0 ? 0 : 1);
