// Connected browser proof of MICROSOFT-ONLY file storage (migration row 102 switch ON) on the LOCAL STACK: production build, real local database and data API, local sign-in stand-in,
// in-memory Microsoft stand-in ("Test adapter", one stand-in drive per owner-approved library). Fictional data only. Run it with m365-only-run.sh.
//
// FAMILIES: People & HR (an employee document, a generated letter) and Sales (a purchase order, the private commercial group). For each family the flow shows, in the real browser:
//   (1) the authorised person uploads, then opens the file: the bytes the BROWSER received equal the fixture bytes (sha256 and size) and the verified reference the server recorded;
//   (2) people who are not authorised (another employee, the line manager, a Sales person of another company or without access) are denied: no Open control and no bytes, and the data API returns no row;
//   (3) CHANGED VERSION: the item is edited in the stand-in drive (the test control route, `drive` selects the library) and the next Open is refused with a plain sentence and no bytes;
//   (4) RETRY (HR: a failed send is retried by the same form) and REPLACEMENT (Sales: a corrected purchase order replaces the refused one).
// TRIPWIRE: no Supabase Storage request is made after the mode is ON (gateway log) and storage.objects does not change.
// RESULT STATES: every step ends PASS, SKIP (not exercised, with the reason) or FAIL. A skipped step is never a pass. The exit code is 1 on any FAIL.
// HARNESS BRIDGE (named): the fictional Microsoft hosts are answered by Playwright, which hands each upload slice and download address to the stand-in drives through the TEST control route
// (app/api/test/m365-cloud). That route needs the `drive` / `drives` support described in the run notes (it must reach globalThis.__localPrivateDrives); step P0 fails fast, with that message, if it lacks it.
// Real Microsoft behaviour (Graph, SharePoint permissions, upload-session and download-address semantics) is NOT exercised: it is simulated or a live unknown.
import fs from "node:fs";
import crypto from "node:crypto";
import { chromium, newPage, login, BASE, sql, rows, rpc, uid, cloud, pdf } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/m365-only-evidence"; fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.PILOT_STATE, "utf8"));   // written by file-pilot-setup.mjs: { CO, OPP, ... }
const results = []; let n = 0;
class Skip extends Error {}
const skip = (why) => { throw new Skip(why); };
const expect = (c, m) => { if (!c) throw new Error(m); };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (t) => String(t).replace(/\s+/g, " ").slice(0, 400);
const step = async (name, kind, fn) => {
  const id = ++n;
  try { const detail = await fn(); results.push({ id, name, kind, status: "PASS", detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); }
  catch (e) {
    if (e instanceof Skip) { results.push({ id, name, kind, status: "SKIP", detail: clip(e.message) }); console.log("SKIP", id, `[${kind}]`, name, "::", clip(e.message)); }
    else { results.push({ id, name, kind, status: "FAIL", detail: clip(e.message) }); console.log("FAIL", id, `[${kind}]`, name, "::", clip(e.message)); }
  }
};
const finish = async (browser) => {
  const c = (s) => results.filter((r) => r.status === s).length;
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ results }, null, 1));
  console.log(`\nSUMMARY: ${c("PASS")} PASS, ${c("SKIP")} SKIP, ${c("FAIL")} FAIL (evidence in ${OUT})`);
  await browser?.close(); process.exit(c("FAIL") ? 1 : 0);
};

// ---------------------------------------------------------------- ids
const CO = S.CO;
const E = { hr: uid("hr"), mgr: uid("mgr"), emp: uid("emp"), emp2: uid("emp2") };
const EMP = sql(`select id from employees where user_id = '${E.emp}'`);
const LIBS = sql(`select string_agg(drive_ref, ',') from file_private_libraries where company_id = '${CO}' and retired_at is null`).split(",");
const GATEWAY_LOG = process.env.LOCAL_STACK_LOG_DIR ? `${process.env.LOCAL_STACK_LOG_DIR}/gateway.log` : null;
const GATEWAY_MARK = GATEWAY_LOG && fs.existsSync(GATEWAY_LOG) ? fs.statSync(GATEWAY_LOG).size : 0;   // taken AFTER the mode switch: nothing before it counts
const storageCalls = () => (GATEWAY_LOG && fs.existsSync(GATEWAY_LOG) ? fs.readFileSync(GATEWAY_LOG, "latin1").slice(GATEWAY_MARK).split("\n").filter((l) => l.startsWith("storage-request ")) : null);
const storageObjects = () => Number(sql(`select count(*) from storage.objects`));
const OBJECTS_BEFORE = storageObjects();

// ---------------------------------------------------------------- the fictional Microsoft hosts, answered by the browser context through the test bridge
const UP_HOST = "fake-upload.sharepoint.com", DL_HOST = "fake-download.sharepoint.com";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-range, content-type", "access-control-allow-methods": "PUT, GET, DELETE, OPTIONS" };
const dls = [];                 // files the BROWSER actually received: { sha, size, host }
const seen = { upload: 0, download: 0, putBytes: 0 };
const bridge = async (body) => { for (const drive of LIBS) { const r = await cloud({ ...body, drive }); if (r.status === 200 && r.body && r.body.status !== 404) return r; } return { status: 404, body: { status: 404 } }; };
const answerUpload = async (route) => {
  const rq = route.request(); const m = rq.method(); seen.upload += 1;
  if (m === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
  const body = rq.postDataBuffer(); if (m === "PUT") seen.putBytes += body?.length ?? 0;
  const r = await bridge({ op: "upload", method: m, address: rq.url(), headers: { "content-range": rq.headers()["content-range"] ?? "" }, bodyBase64: body ? body.toString("base64") : null, partId: crypto.randomUUID(), part: 0, parts: 1 });
  if (r.status === 400 && r.body?.error === "network") return route.abort("connectionreset");
  if (r.status !== 200) return route.fulfill({ status: 502, headers: CORS });
  const { status, json } = r.body;
  return route.fulfill(json ? { status, headers: CORS, contentType: "application/json", body: JSON.stringify(json) } : { status, headers: CORS });
};
const answerDownload = async (route) => {
  seen.download += 1; const r = await bridge({ op: "download", address: route.request().url() });
  if (r.status !== 200 || r.body.status !== 200) return route.fulfill({ status: r.body?.status ?? 502 });
  return route.fulfill({ status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="fixture.bin"' }, body: Buffer.from(r.body.bytesBase64, "base64") });
};
const hookDownloads = (p) => p.on("download", async (d) => { try { const b = fs.readFileSync(await d.path()); dls.push({ sha: sha(b), size: b.length, host: new URL(d.url()).host, at: Date.now(), page: p.url().slice(-40) }); } catch (e) { dls.push({ error: String(e.message) }); } });
const browser = await chromium.launch({ args: ["--no-sandbox", ...(process.env.FLOW_ALLOW_PROXY === "1" ? [] : ["--no-proxy-server"]), `--host-resolver-rules=MAP ${UP_HOST} 127.0.0.1, MAP ${DL_HOST} 127.0.0.1`, `--proxy-bypass-list=${UP_HOST};${DL_HOST};127.0.0.1;localhost`] });
const sess = async (who, viewport) => {
  const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light"); const ctx = page.context();
  await ctx.route(`https://${UP_HOST}/**`, (r) => answerUpload(r).catch(() => undefined));
  await ctx.route(`https://${DL_HOST}/**`, answerDownload);
  const watch = (p) => hookDownloads(p); watch(page); ctx.on("page", watch);
  await login(page, `${who}@pilot.local`); return page;
};
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }).catch(() => undefined);
/** Run an action that makes the browser open or download a file; return what the browser actually received, or null if nothing arrived within `wait` ms. */
const received = async (trigger, wait = 20000) => {
  const k = dls.length; await trigger(); const t0 = Date.now();
  while (dls.length === k && Date.now() - t0 < wait) await sleep(200);
  if (dls.length === k) return null;
  const d = dls[dls.length - 1]; expect(!d.error, `download error: ${d.error}`); return d;
};
const sameBytes = (label, d, fixture, ref) => {
  expect(d, `${label}: the browser received no file`);
  expect(d.size === fixture.length && d.sha === sha(fixture), `${label}: received ${d.size} bytes sha ${String(d.sha).slice(0, 12)} (download on ${d.page} at +${Date.now() - d.at}ms), fixture ${fixture.length} bytes sha ${sha(fixture).slice(0, 12)}`);
  if (ref) expect(ref.sha256 === d.sha && Number(ref.size_bytes) === d.size, `${label}: the recorded reference (sha ${String(ref.sha256).slice(0, 12)}, ${ref.size_bytes} bytes) does not match what the browser received`);
  return `${label}: ${d.size} bytes from ${d.host}, sha256 ${d.sha.slice(0, 12)} = fixture${ref ? " = recorded reference" : ""}`;
};
const latestRef = (family) => { const t = sql(`select drive_ref || '|' || item_id || '|' || version_id || '|' || sha256 || '|' || size_bytes || '|' || record_id from file_private_refs where company_id = '${CO}' and family = '${family}' and state = 'confirmed' order by created_at desc limit 1`); if (!t) return null; const [drive_ref, item_id, version_id, sha256, size_bytes, record_id] = t.split("|"); return { drive_ref, item_id, version_id, sha256, size_bytes, record_id }; };
const refCount = (family) => Number(sql(`select count(*) from file_private_refs where company_id = '${CO}' and family = '${family}' and state = 'confirmed'`));
const alertText = async (page, within) => clip(await (within ?? page).locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).allInnerTexts().then((a) => a.join(" | ")).catch(() => ""));

const F = {
  hrDoc: Buffer.from(pdf("fictional certificate, take one")), hrDocRetry: Buffer.from(pdf("fictional certificate, retried after a failed send")),
  po1: Buffer.from(pdf("fictional purchase order 9981 take one")), po2: Buffer.from(pdf("fictional purchase order 9981 corrected")),
};
const documentsUrl = `${BASE}/employees/${EMP}?tab=documents&add=employee:certificate`;
const addDocument = async (page, fixture, name) => {
  await page.goto(documentsUrl, { waitUntil: "networkidle" });
  await page.locator("#docFile").setInputFiles({ name, mimeType: "application/pdf", buffer: fixture });
  await page.getByTestId("add-document-submit").click();
};
const docRowId = () => sql(`select id from employee_documents where employee_id = '${EMP}' order by created_at desc limit 1`);

// ---------------------------------------------------------------- P0: the harness itself
await step("P0 Preconditions (real-local): Microsoft-only mode is ON, three libraries approved, and the test route can reach the private stand-in drives", "harness", async () => {
  expect(sql(`select file_storage_microsoft_only()`) === "t", "the Microsoft-only switch is not on (run the owner statement of m365-only-run.sh)");
  expect(LIBS.length === 3, `expected 3 approved libraries, found ${LIBS.length}`);
  const r = await cloud({ op: "drives" });
  expect(r.status === 200 && Array.isArray(r.body?.drives), `the test route does not answer {op:"drives"} (status ${r.status}): it lacks private-drive support. Apply the route patch from the S2 report, rebuild, run again.`);
  return `libraries ${LIBS.join(", ")}; storage.objects ${OBJECTS_BEFORE}; gateway log mark ${GATEWAY_MARK}`;
});
if (results[0].status !== "PASS") { console.log("setup failed; stopping"); await finish(browser); }

// ---------------------------------------------------------------- HR family: employee document
const hr = await sess("hr"); const emp = await sess("emp"); const emp2 = await sess("emp2"); const mgr = await sess("mgr");
let HR_DOC = null, HR_REF = null;
await step("H1 HR adds an employee document in Microsoft-only mode: the send fails ONCE (a refused slice), the form shows a plain sentence and the SAME form retried saves it, once", "simulated", async () => {
  // the HR stand-in drive is created when the server first prepares an upload: arm the fault as soon as it exists (polling right after Submit; if it is late the upload simply succeeds and H1b says so)
  const arming = (async () => { for (let i = 0; i < 150; i++) { const r = await cloud({ op: "failUpload", drive: "drive-hr", method: "PUT", kind: "status", status: 503, times: 1 }); if (r.status === 200) return true; await sleep(20); } return false; })();
  await addDocument(hr, F.hrDoc, "certificate-fictional.pdf");
  const armed = await arming;
  const saved = hr.getByTestId("add-document-saved"); const bad = hr.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).first();
  const t0 = Date.now(); let failedFirst = false;
  while (Date.now() - t0 < 60000) { if (await saved.count()) break; if (await bad.count()) { failedFirst = true; break; } await sleep(300); }
  let first = "";
  if (failedFirst) {
    first = await alertText(hr); await shot(hr, "H1-failed-send");
    expect(refCount("hr_employee_document") === 0, "a reference was recorded for a failed send");
    expect(/upload|try again|connection|did not|nothing/i.test(first), "the failure sentence is not plain: " + first);
    await hr.getByTestId("add-document-submit").click();                       // retry: the same form, the same submission id
    await saved.waitFor({ timeout: 60000 });
  }
  await cloud({ op: "clearUploadFaults", drive: "drive-hr" });   // clear any fault the upload did not consume, so it cannot hit a later step
  HR_DOC = docRowId(); HR_REF = latestRef("hr_employee_document");
  expect(HR_DOC && HR_REF, "no document row or no verified reference after saving");
  expect(refCount("hr_employee_document") === 1, `references: ${refCount("hr_employee_document")} (a retry must not add a second)`);
  expect(sql(`select count(*) from employee_documents where employee_id = '${EMP}'`) === "1", "more than one document row");
  await shot(hr, "H1-saved");
  if (!failedFirst) return (armed ? "the client absorbed the refused slice itself (internal retry)" : "the fault was armed too late") + ": no user-visible failure, so the manual retry was NOT exercised (see H1b)";
  return `first attempt refused: "${first}"; retried through the same form; one row, one reference on ${HR_REF.drive_ref}`;
});
await step("H1b A send that keeps failing: the person sees the recovery at the file, nothing is saved, and pressing the SAME visible button after the fault is cleared saves one row and one reference (controlled local failure)", "simulated", async () => {
  const page = await sess("hr"); const fixture = Buffer.from(pdf("fictional certificate, persistent send failure"));
  const rows0 = Number(sql(`select count(*) from employee_documents where employee_id = '${EMP}'`)), refs0 = refCount("hr_employee_document");
  const arm = async () => { for (let i = 0; i < 200; i++) { const r = await cloud({ op: "failUpload", drive: "drive-hr", method: "PUT", kind: "status", status: 503, times: 500 }); if (r.status === 200) return true; await sleep(20); } return false; };
  const arming = arm();
  await addDocument(page, fixture, "persistent-failure-fictional.pdf");
  expect(await arming, "the fault could not be armed (the HR stand-in drive did not exist)");
  const bad = page.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).first();
  await bad.waitFor({ timeout: 90000 });
  const text = await alertText(page); await shot(page, "H1b-persistent-failure");
  expect(/could not be uploaded|try again/i.test(text) && !/sharepoint|fake-|https?:/i.test(text), "the failure sentence is not plain: " + text);
  expect(Number(sql(`select count(*) from employee_documents where employee_id = '${EMP}'`)) === rows0 && refCount("hr_employee_document") === refs0, "a row or a reference was recorded for a failed send");
  const name = (await page.getByTestId("add-document-submit").innerText()).trim();
  expect(name === "Add document", `the visible button reads "${name}"`);
  await cloud({ op: "clearUploadFaults", drive: "drive-hr" });                       // the fault is cleared; the person presses the same visible button again
  await page.getByRole("button", { name }).click();
  await page.getByTestId("add-document-saved").waitFor({ timeout: 60000 });
  expect(Number(sql(`select count(*) from employee_documents where employee_id = '${EMP}'`)) === rows0 + 1, "the retry did not record exactly one document");
  expect(refCount("hr_employee_document") === refs0 + 1, "the retry did not record exactly one reference");
  const r = latestRef("hr_employee_document"); expect(r && r.sha256 === sha(fixture), "the recorded reference is not the chosen file's digest");
  await shot(page, "H1b-saved"); await page.context().close();
  return `persistent refusal shown ("${text.slice(0, 100)}"), nothing saved; after the fault was cleared, "${name}" saved one row and one reference (digest = chosen file)`;
});
await step("H2 HR opens it: the browser receives the fixture bytes exactly (= the recorded sha256 and size)", "simulated", async () => {
  await hr.goto(`${BASE}/employees/${EMP}?tab=documents`, { waitUntil: "networkidle" });
  const d = await received(() => hr.getByTestId(`open-document-${HR_DOC}`).click());
  return sameBytes("HR view", d, F.hrDoc, HR_REF);
});
await step("H3 The employee opens their own document: identical bytes", "simulated", async () => {
  await emp.goto(`${BASE}/employees/${EMP}?tab=documents`, { waitUntil: "networkidle" });
  const d = await received(() => emp.getByTestId(`open-document-${HR_DOC}`).click());
  return sameBytes("employee view", d, F.hrDoc, HR_REF);
});
await step("H4 Denied: another employee and the line manager have no Open control, receive nothing, and the data API returns no row", "real-local", async () => {
  const out = [];
  for (const [who, page] of [["emp2", emp2], ["mgr", mgr]]) {
    await page.goto(`${BASE}/employees/${EMP}?tab=documents`, { waitUntil: "networkidle" });
    const k = dls.length; const btn = await page.getByTestId(`open-document-${HR_DOC}`).count();
    expect(btn === 0, `${who} is shown an Open control for another person's document`);
    expect(dls.length === k, `${who} received a file`);
    const api = await rows(who, `employee_documents?id=eq.${HR_DOC}&select=id`); expect(api.ok && api.rows.length === 0, `${who} reads the document row through the data API: ${JSON.stringify(api).slice(0, 120)}`);
    await shot(page, `H4-denied-${who}`); out.push(`${who}: no control, no bytes, no row`);
  }
  return out.join("; ");
});
await step("H5 CHANGED VERSION: the item is edited in the library; the next Open by HR and by the employee is refused with a plain sentence and no bytes", "simulated", async () => {
  const e = await cloud({ op: "edit", drive: HR_REF.drive_ref, id: HR_REF.item_id, text: "%PDF-1.4\n% edited in the library after upload\n%%EOF\n" });
  expect(e.status === 200 && e.body?.versionId && e.body.versionId !== HR_REF.version_id, "the stand-in did not create a new version: " + JSON.stringify(e).slice(0, 150));
  const out = [];
  for (const [who, page] of [["hr", hr], ["emp", emp]]) {
    await page.goto(`${BASE}/employees/${EMP}?tab=documents`, { waitUntil: "networkidle" });
    const d = await received(() => page.getByTestId(`open-document-${HR_DOC}`).click(), 8000);
    expect(d === null, `${who}: a file was delivered although the item is another revision (${d?.size} bytes)`);
    await page.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).first().waitFor({ timeout: 15000 });
    const t = await alertText(page); expect(t.length > 10 && !/certificate-fictional|fake-|https?:|sharepoint|item|drive-hr/i.test(t), `${who}: the refusal is not a plain sentence: ${t}`);
    await shot(page, `H5-refused-${who}`); out.push(`${who}: "${t}"`);
  }
  return out.join("; ") + "; the original reference is unchanged: " + (latestRef("hr_employee_document").version_id === HR_REF.version_id);
});

// ---------------------------------------------------------------- HR family: generated letter
let LETTER = null, LETTER_REF = null;
await step("L1 HR issues a letter: the server renders the PDF and stores it in the HR library (no Storage object); HR opens it and the browser bytes equal the recorded sha256", "simulated", async () => {
  await hr.goto(`${BASE}/letters`, { waitUntil: "networkidle" });
  await hr.locator("#employeeId").selectOption(EMP); await hr.locator("#templateId").selectOption("00000000-0000-4000-8000-0000000fc101");
  await hr.getByRole("button", { name: "Issue letter" }).click();
  const t0 = Date.now(); while (!refCount("hr_letter") && Date.now() - t0 < 60000) await sleep(300);
  LETTER_REF = latestRef("hr_letter"); expect(LETTER_REF, "no verified reference for the letter: " + await alertText(hr));
  LETTER = sql(`select id from generated_letters where employee_id = '${EMP}' order by generated_at desc limit 1`);
  await hr.reload({ waitUntil: "networkidle" });
  const d = await received(() => hr.getByTestId(`open-document-${LETTER}`).click());
  expect(d && d.sha === LETTER_REF.sha256 && String(d.size) === LETTER_REF.size_bytes, `letter bytes ${d?.size}/${String(d?.sha).slice(0, 12)} differ from the reference ${LETTER_REF.size_bytes}/${LETTER_REF.sha256.slice(0, 12)}`);
  return `HR view: ${d.size} bytes, sha256 ${d.sha.slice(0, 12)} = recorded reference (the PDF is server-rendered, so the reference is the fixture); status ${sql(`select status from generated_letters where id = '${LETTER}'`)}`;
});
await step("L2 The employee opens their issued letter (identical bytes) and another employee cannot", "simulated", async () => {
  if (sql(`select status from generated_letters where id = '${LETTER}'`) !== "issued") skip("the template did not issue at once; the employee path needs an approved letter");
  await emp.goto(`${BASE}/letters`, { waitUntil: "networkidle" });
  const d = await received(() => emp.getByTestId(`open-document-${LETTER}`).click());
  expect(d && d.sha === LETTER_REF.sha256, "the employee's bytes differ from the recorded reference");
  await emp2.goto(`${BASE}/letters`, { waitUntil: "networkidle" });
  expect((await emp2.getByTestId(`open-document-${LETTER}`).count()) === 0, "another employee is shown the letter's Open control");
  const api = await rows("emp2", `generated_letters?id=eq.${LETTER}&select=id`); expect(api.ok && api.rows.length === 0, "another employee reads the letter row");
  return `employee: ${d.size} bytes = recorded reference; peer: no control, no row`;
});
await step("L3 CHANGED VERSION of the letter: refused for HR and the employee, no bytes", "simulated", async () => {
  const e = await cloud({ op: "edit", drive: LETTER_REF.drive_ref, id: LETTER_REF.item_id, text: "%PDF-1.4\n% letter edited in the library\n%%EOF\n" });
  expect(e.status === 200 && e.body?.versionId !== LETTER_REF.version_id, "no new version");
  const out = [];
  for (const [who, page] of [["hr", hr], ["emp", emp]]) {
    await page.reload({ waitUntil: "networkidle" });
    const d = await received(() => page.getByTestId(`open-document-${LETTER}`).click(), 8000); expect(d === null, `${who}: a file was delivered for a changed letter`);
    await page.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).first().waitFor({ timeout: 15000 }); out.push(`${who}: "${await alertText(page)}"`);
  }
  return out.join("; ");
});

// ---------------------------------------------------------------- Sales family: purchase order (private commercial group)
const omar = await sess("omar"); const foreign = await sess("foreign"); const outsider = await sess("out");
const oppUrl = `${BASE}/sales/opportunities/${S.OPP}?tab=proposals`;
const addPO = async (page, fixture, name, label) => {
  await page.goto(oppUrl, { waitUntil: "networkidle" });
  const open = page.getByRole("button", { name: "Add file" }); if (await open.count()) await open.first().click();
  await page.locator("#up-purpose").selectOption("purchase_order"); await page.locator("#up-label").fill(label);
  await page.locator("#up-file").setInputFiles({ name, mimeType: "application/pdf", buffer: fixture });
  await page.getByRole("button", { name: "Upload file" }).click();
};
let PO_REF = null;
await step("S1 The enquiry owner uploads a purchase order: the file goes to the commercial library (one verified reference), nothing to Supabase Storage", "simulated", async () => {
  const before = refCount("commercial_original");
  await addPO(omar, F.po1, "po-9981-fictional.pdf", "Fictional PO 9981");
  const t0 = Date.now(); while (refCount("commercial_original") === before && Date.now() - t0 < 60000) await sleep(300);
  PO_REF = latestRef("commercial_original"); expect(PO_REF && refCount("commercial_original") === before + 1, "no new verified reference: " + await alertText(omar));
  expect(PO_REF.drive_ref === "drive-commercial", "the file is in " + PO_REF.drive_ref);
  await shot(omar, "S1-uploaded");
  return `reference on ${PO_REF.drive_ref}, ${PO_REF.size_bytes} bytes`;
});
await step("S2 The owner opens the purchase order: the browser receives the fixture bytes exactly", "simulated", async () => {
  await omar.goto(oppUrl, { waitUntil: "networkidle" });
  const d = await received(() => omar.getByRole("button", { name: "Open Fictional PO 9981" }).first().click());
  return sameBytes("owner view", d, F.po1, PO_REF);
});
await step("S3 Denied: a Sales person of another company and a Projects-only colleague get no Open control, no bytes and no row", "real-local", async () => {
  const fileId = sql(`select id from crm_files where opportunity_id = '${S.OPP}' and label = 'Fictional PO 9981'`);
  const out = [];
  for (const [who, page] of [["foreign", foreign], ["out", outsider]]) {
    await page.goto(oppUrl, { waitUntil: "networkidle" });
    const k = dls.length; expect((await page.getByRole("button", { name: /Open Fictional PO 9981/ }).count()) === 0, `${who} is shown the purchase order's Open control`);
    expect(dls.length === k, `${who} received a file`);
    const api = await rows(who, `crm_files?id=eq.${fileId}&select=id`); expect(!api.ok || api.rows.length === 0, `${who} reads the file row through the data API`);
    out.push(`${who}: no control, no bytes, no row`);
  }
  return out.join("; ");
});
await step("S4 CHANGED VERSION: the item is edited in the commercial library; the owner's next Open is refused with a plain sentence and no bytes", "simulated", async () => {
  const e = await cloud({ op: "edit", drive: PO_REF.drive_ref, id: PO_REF.item_id, text: "%PDF-1.4\n% purchase order edited in the library\n%%EOF\n" });
  expect(e.status === 200 && e.body?.versionId !== PO_REF.version_id, "no new version");
  await omar.goto(oppUrl, { waitUntil: "networkidle" });
  const d = await received(() => omar.getByRole("button", { name: "Open Fictional PO 9981" }).first().click(), 8000); expect(d === null, "a file was delivered for a changed purchase order");
  await omar.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).first().waitFor({ timeout: 15000 });
  const t = await alertText(omar); expect(t.length > 10 && !/po-9981-fictional|fake-|https?:|sharepoint|drive-commercial/i.test(t), "the refusal is not a plain sentence: " + t);
  await shot(omar, "S4-refused");
  return `refused: "${t}"`;
});
await step("S5 REPLACEMENT: the owner uploads the corrected purchase order as a new file; it opens with the corrected bytes exactly (the refused one stays refused)", "simulated", async () => {
  const before = refCount("commercial_original");
  await addPO(omar, F.po2, "po-9981-corrected-fictional.pdf", "Fictional PO 9981 corrected");
  const t0 = Date.now(); while (refCount("commercial_original") === before && Date.now() - t0 < 60000) await sleep(300);
  const ref2 = latestRef("commercial_original"); expect(ref2 && refCount("commercial_original") === before + 1 && ref2.item_id !== PO_REF.item_id, "no new reference for the replacement: " + await alertText(omar));
  await omar.goto(oppUrl, { waitUntil: "networkidle" });
  const d = await received(() => omar.getByRole("button", { name: "Open Fictional PO 9981 corrected" }).first().click());
  const out = sameBytes("replacement", d, F.po2, ref2);
  const old = await received(() => omar.getByRole("button", { name: "Open Fictional PO 9981", exact: true }).first().click(), 8000); expect(old === null, "the changed original opens again");
  return out;
});

// ---------------------------------------------------------------- Package 6 (D): the quotation-pin contract against the REAL local data API (PostgREST)
await step("D1 Quotation pins: crm_ms_upload_check, called through the real data API with the NAMED arguments the app now sends (p_opportunity, p_purpose), answers the company for the owner and refuses a Sales person of another company and a Projects-only colleague; the old argument name `purpose` does not find the function", "real-local", async () => {
  const good = await rpc("omar", "crm_ms_upload_check", { p_opportunity: S.OPP, p_purpose: "proposal" });
  expect(good.ok && good.data === CO, "the owner was not answered with the company: " + JSON.stringify(good).slice(0, 200));
  const old = await rpc("omar", "crm_ms_upload_check", { p_opportunity: S.OPP, purpose: "proposal" });
  expect(!old.ok && /could not find the function|schema cache/i.test(String(old.error)), "the old argument name still resolved: " + JSON.stringify(old).slice(0, 200));
  for (const who of ["foreign", "out"]) { const r = await rpc(who, "crm_ms_upload_check", { p_opportunity: S.OPP, p_purpose: "proposal" }); expect(!r.ok, `${who} was allowed to pin for this enquiry`); }
  return "owner: company id; old name: function not found; another company and a Projects-only colleague: refused";
});
// ---------------------------------------------------------------- tripwire and projects note
// QA2-A. A final form that carries a selection id the server did not prepare for THIS file (a stale or replayed form). The real server action and the real database answer; the browser's final request is rewritten
// ONCE to carry another selection's id (the part that is simulated), exactly what a delayed form from an earlier selection would carry.
for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
  await step(`H6 (${label}) a stale final form (the rewritten request is SIMULATED) is refused AT THE FILE with a message naming the actual visible button; the other fields stay; pressing that button records the chosen file once`, "real-local+simulated-request", async () => {
    const page = await sess("hr", viewport); const fixture = Buffer.from(pdf(`fictional certificate for the stale-form check, ${label}`));
    const before = Number(sql(`select count(*) from employee_documents where employee_id = '${EMP}'`)), refsBefore = refCount("hr_employee_document");
    await page.goto(documentsUrl, { waitUntil: "networkidle" });
    await page.locator("#docFile").setInputFiles({ name: `stale-${label}.pdf`, mimeType: "application/pdf", buffer: fixture });
    const exp = page.locator("#docExpiry"); const hasExp = await exp.count(); if (hasExp) await exp.fill("2031-05-05");
    let rewritten = 0;
    await page.route(/\/employees\//, async (route) => {
      const rq = route.request(); const body = rq.method() === "POST" ? rq.postDataBuffer() : null;
      if (!rewritten && body) { const t = body.toString("latin1"); const m = /(name="[^"]*attemptId"\r\n\r\n)[0-9a-f]{32}/.exec(t); if (m) { rewritten++; return route.continue({ postData: Buffer.from(t.replace(m[0], m[1] + "a".repeat(32)), "latin1") }); } }
      return route.continue();
    });
    await page.getByTestId("add-document-submit").click();
    const bad = page.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /to try again/ }).first();
    await bad.waitFor({ timeout: 60000 });
    await page.getByRole("button", { name: /^Add document$|^Save renewed document$/ }).first().waitFor({ timeout: 30000 });   // the button is back to its resting label
    const buttonName = (await page.getByTestId("add-document-submit").innerText()).trim();                       // the ACTUAL visible button
    expect(rewritten === 1, "the final request was not rewritten (the form did not carry a selection id)");
    const text = await alertText(page); await shot(page, `H6-${label}-refused`);
    expect(text.includes(`Press ${buttonName} to try again.`), `the message does not name the visible button "${buttonName}": ${text}`);
    expect(buttonName === "Add document" && /This form is out of date, so this file wasn't saved\. Your other details are still here\./.test(text), "the specific reason or the retained-state sentence is missing: " + text);
    expect((await page.getByRole("button", { name: buttonName }).count()) === 1, "the named button is not exactly one control (accessible name)");
    const [a, f] = await Promise.all([bad.boundingBox(), page.locator("#docFile").boundingBox()]);
    expect(a && f && Math.abs(a.y - f.y) < 220, `the message is not at the file (alert y ${a?.y}, file y ${f?.y})`);
    expect(Number(sql(`select count(*) from employee_documents where employee_id = '${EMP}'`)) === before && refCount("hr_employee_document") === refsBefore, "a refused stale form recorded a row or a reference");
    expect(await page.locator("#docFile").evaluate((e) => e.files.length) === 1, "the chosen file was cleared");
    if (hasExp) expect(await exp.inputValue() === "2031-05-05", "the other field was not kept");
    expect(!(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), "horizontal overflow");
    await page.getByRole("button", { name: buttonName }).click();                              // press the button the message names: a NEW submission, the real selection id
    await page.getByTestId("add-document-saved").waitFor({ timeout: 60000 });
    expect(Number(sql(`select count(*) from employee_documents where employee_id = '${EMP}'`)) === before + 1, "Save again did not record exactly one document");
    expect(refCount("hr_employee_document") === refsBefore + 1, "Save again did not record exactly one reference");
    const r = latestRef("hr_employee_document"); expect(r && r.sha256 === sha(fixture), "the recorded reference is not the chosen file's digest");
    await shot(page, `H6-${label}-saved`); await page.context().close();
    return `refused once (${text.slice(0, 120)}), saved once after pressing "${buttonName}"; reference digest = chosen file`;
  });
}
await step("P1 Projects: a PM uploads a RESTRICTED project original; it is stored in the project library (one verified reference), opens with identical bytes, a Sales-only colleague cannot resolve it, and a changed version is refused", "simulated", async () => {
  const PM = uid("jz"); const PRJ = sql(`insert into proj_projects (company_id, reference, name, kind, pm_user_id, created_by) values ('${CO}', 'PRJ-MO-0001', 'Fictional Microsoft-only project', 'internal', '${PM}', '${PM}') returning id`).split("\n")[0].trim();
  expect(/^[0-9a-f-]{36}$/.test(PRJ), "no project was created");
  const pm = await sess("jz"); const fixture = Buffer.from(pdf("fictional restricted project original, take one"));
  const fam = "proj_private_media"; const before = refCount(fam);
  await pm.goto(`${BASE}/projects/${PRJ}/documents`, { waitUntil: "networkidle" });
  await pm.locator("#pu-file").setInputFiles({ name: "site-risk-fictional.pdf", mimeType: "application/pdf", buffer: fixture });
  await pm.locator("input[name=restricted]").check();
  await pm.getByRole("button", { name: "Upload file", exact: true }).click();
  const t0 = Date.now(); while (refCount(fam) === before && Date.now() - t0 < 60000) { await sleep(300); }
  await shot(pm, "P1-uploaded");
  const ref = latestRef(fam); expect(ref && refCount(fam) === before + 1, "no verified project reference: alert=[" + await alertText(pm) + "] status=[" + clip(await pm.locator("[role=status]:not(#__next-route-announcer__)").allInnerTexts().then((a) => a.join(" | ")).catch(() => "")) + "] url=" + pm.url().replace(BASE, ""));
  await pm.goto(`${BASE}/projects/${PRJ}/documents`, { waitUntil: "networkidle" });
  const d = await received(() => pm.getByRole("button", { name: "Open", exact: true }).first().click());
  const ok = sameBytes("project manager", d, fixture, ref);
  const other = await rpc("omar", "proj_cloud_file_open", { p_file: sql(`select id from proj_files where project_id = '${PRJ}' order by created_at desc limit 1`) });
  expect(!other.ok || !other.data, "a Sales-only person could resolve the project file");
  const e = await cloud({ op: "edit", drive: ref.drive_ref, id: ref.item_id, text: "%PDF-1.4\n% project original edited in the library\n%%EOF\n" });
  expect(e.status === 200 && e.body?.versionId !== ref.version_id, "no new version");
  await pm.goto(`${BASE}/projects/${PRJ}/documents`, { waitUntil: "networkidle" });
  const d2 = await received(() => pm.getByRole("button", { name: "Open", exact: true }).first().click(), 8000); expect(d2 === null, "a file was delivered for a changed project original");
  await pm.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).first().waitFor({ timeout: 15000 });
  const t = await alertText(pm); expect(t.length > 10 && !/site-risk-fictional|fake-|https?:|sharepoint|drive-/i.test(t), "the refusal is not a plain sentence: " + t);
  await shot(pm, "P1-refused"); await pm.context().close();
  return `${ok}; Sales-only person cannot resolve it; changed version refused: "${t.slice(0, 90)}"`;
});
await step("T1 TRIPWIRE: after the switch no Supabase Storage request was made and storage.objects is unchanged; the harness answered Microsoft hosts only", "real-local", async () => {
  const calls = storageCalls(); const objs = storageObjects();
  expect(objs === OBJECTS_BEFORE, `storage.objects changed: ${OBJECTS_BEFORE} -> ${objs}`);
  if (calls === null) skip("no gateway log (set LOCAL_STACK_LOG_DIR); storage.objects is unchanged: " + objs);
  expect(calls.length === 0, `${calls.length} Supabase Storage request(s): ${[...new Set(calls)].join(", ")}`);
  expect(seen.upload > 0 && seen.download > 0, "the bridge saw no Microsoft traffic");
  return `0 Storage requests, storage.objects ${objs}; bridge answered ${seen.upload} upload and ${seen.download} download requests (${seen.putBytes} bytes PUT)`;
});
await finish(browser);
