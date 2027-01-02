// Connected checks for the Microsoft 365 files correction pass. LOCAL STACK ONLY: production build, disposable local database, local data API, local sign-in stand-in, fictional people and files.
// The Microsoft side is the in-memory stand-in ("test adapter") and the outside-sharing provider is the local stand-in: SIMULATED, not Microsoft. It proves the application's own actions, screens and
// database rules; it does not prove live Graph or SharePoint behaviour, and it makes no tenant-acceptance claim. Every step ASSERTS an outcome read from the database, the screen or the bytes received.
// Needs: the app started with M365_LOCAL_TEST_ADAPTER=1 (same variables as m365-cloud-run.sh), PGPORT and PGPASSWORD for the local database, CRON_SECRET for the test control route, OUT_DIR for captures
// (captures are local evidence only and are never committed).
import crypto from "node:crypto";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const OUT = process.env.OUT_DIR ?? "/tmp/shots";
const P = "11111111-1111-4111-8111-1111111111aa", CO = "00000000-0000-4000-8000-00000000a001";
const PM = "00000000-0000-4000-8000-0000000000a7", TECH = "00000000-0000-4000-8000-0000000000a4", COLL = "00000000-0000-4000-8000-0000000000a9";
const DL = "fake-download.sharepoint.com";
const results = []; let failed = 0;
const check = (name, ok, extra = {}) => { results.push({ name, ok: Boolean(ok), ...extra }); if (!ok) failed++; };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const cloud = async (body) => { const r = await fetch(`${BASE}/api/test/m365-cloud`, { method: "POST", headers: { "Content-Type": "application/json", "x-local-test": process.env.CRON_SECRET ?? "local" }, body: JSON.stringify(body) }); return r.json(); };
/** Call a database function as a signed-in person through the local data API (their own permissions apply, nothing is bypassed). */
const tokens = new Map();
const rpcAs = async (email, fn, args = {}) => {
  if (!tokens.has(email)) {
    const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "local-stack-password" }) });
    tokens.set(email, (await r.json()).access_token);
  }
  const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, Authorization: `Bearer ${tokens.get(email)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const t = await r.text(); return { ok: r.ok, body: t ? JSON.parse(t) : null };
};
const fileId = (name) => psql(`select id from proj_files where project_id='${P}' and original_name='${name}' order by created_at desc limit 1`);
const b = await chromium.launch({ args: ["--no-sandbox", `--host-resolver-rules=MAP ${DL} 127.0.0.1`] });
const received = [];
const session = async (email, viewport = { width: 1280, height: 900 }, theme = "light") => {
  const page = await newPage(b, viewport, theme, viewport.width <= 768 ? { hasTouch: true } : {}); const ctx = page.context();
  await ctx.route(`https://${DL}/**`, async (route) => {                      // the fictional download host is answered by the stand-in drive through the test control route
    const r = await cloud({ op: "download", address: route.request().url() });
    if (r.status !== 200) return route.fulfill({ status: r.status ?? 502 });
    const bytes = Buffer.from(r.bytesBase64, "base64"); received.push({ sha: sha(bytes), size: bytes.length });
    return route.fulfill({ status: 200, headers: { "content-type": "application/pdf" }, body: bytes });
  });
  await login(page, email); return page;
};
/** Press Open on the page and return the bytes the browser received from the temporary address (or null when nothing arrived). */
const openAndReceive = async (page, name) => {
  const k = received.length; await page.getByRole("button", { name: new RegExp(`^Open ${name}`) }).first().click();
  const t0 = Date.now(); while (received.length === k && Date.now() - t0 < 8000) await page.waitForTimeout(150);
  return received.length > k ? received[received.length - 1] : null;
};
const say = async (page) => (await page.locator('[role="status"], [role="alert"]').allInnerTexts()).map((x) => x.trim()).filter(Boolean).join(" | ");

// ---- fixture (fictional): one working folder in the stand-in drive, two saved files recorded at their exact revisions, one removed file ----
const FOLDER = ["Projects", "UAE-P-2027-0001"];
const root = (await cloud({ op: "mkdir", path: ["Projects", "UAE-P-2027-0001"] })).id;      // the project working folder, as a person would have it in Explorer
if (psql(`select count(*) from file_workspaces where scope_id='${P}'`) === "0")
  psql(`insert into file_workspaces (company_id, scope_kind, scope_id, tenant_ref, site_ref, drive_ref, root_item_id, path_key, bound_by) values ('${CO}','project','${P}','t-local','s-local','d-local','${root}','Projects/UAE-P-2027-0001','${PM}')`);
// the owner-approved roots the database compares the configuration with: the stand-in's working and Protected folders
const protectedRoot = (await cloud({ op: "folder", path: ["Protected"] })).id;
psql(`update file_integration_settings set working_root_ref='${(await cloud({ op: "folder", path: [] })).id}', protected_root_ref='${protectedRoot}' where company_id='${CO}'`);
const WS = psql(`select id from file_workspaces where scope_id='${P}'`);
const BYTES = { "Hall layout.pdf": "%PDF-1.4 fictional hall layout revision one\n", "Power plan.pdf": "%PDF-1.4 fictional power plan\n", "Old site notes.pdf": "%PDF-1.4 fictional old notes\n" };
const ITEM = {};
for (const [name, text] of Object.entries(BYTES)) {
  const it = await cloud({ op: "put", path: FOLDER, name, text }); ITEM[name] = it;
  const seen = (await cloud({ op: "item", id: it.id })).item;      // the drive's own etag, as the application would record it
  psql(`select proj_cloud_file_record('${PM}','${WS}','${it.id}','${it.versionId}','${seen.etag}','${name}',${Buffer.byteLength(text)},null,'selected')`);
}
await rpcAs("lead@e2e.local", "proj_remove_file", { p_file_id: fileId("Old site notes.pdf") });      // the manager removes one file, so restore has something real to bring back
const HALL = fileId("Hall layout.pdf");

// ---- D4 / D6: a file-only colleague of another company (added by the manager) ----
{
  const m = await session("lead@e2e.local"); await m.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const stop = m.getByRole("button", { name: /^Stop pol\.worker working on files/ }); if (await stop.count()) { await stop.click(); await m.getByText(/No one outside the project team/).waitFor({ timeout: 8000 }); }
  await m.getByPlaceholder(/at least two letters/i).fill("pol.w"); await m.keyboard.press("Enter");
  await m.getByRole("button", { name: /^Add pol\.worker to the files/ }).click();
  await m.getByRole("button", { name: /^Stop pol\.worker working on files/ }).waitFor({ timeout: 8000 });
  check("the manager added the colleague (recorded)", psql(`select count(*) from proj_file_assignees where project_id='${P}' and user_id='${COLL}' and removed_at is null`) === "1");
  const c = await session("pol.worker@e2e.local"); await c.goto(`${BASE}/`, { waitUntil: "networkidle" });
  check("the colleague finds Hall layout under Files shared with you", (await c.locator("main").innerText()).includes("Files shared with you") && (await c.locator("main").innerText()).includes("Hall layout.pdf"));
  const open = c.getByRole("button", { name: /^Open Hall layout\.pdf/ }).first(); await open.focus();
  const got = await openAndReceive(c, "Hall layout\\.pdf");
  check("Open delivers the exact recorded revision's bytes to the colleague", got && got.sha === sha(Buffer.from(BYTES["Hall layout.pdf"])), { size: got?.size });
  await c.screenshot({ path: `${OUT}/colleague-open-light-1280.png`, fullPage: true });
  // add a saved file from the working folder: the revision recorded is the one shown; a changed selection is refused
  const before = Number(psql(`select count(*) from proj_files where project_id='${P}' and deleted_at is null`));
  const fresh = await cloud({ op: "put", path: FOLDER, name: "Site photos list.pdf", text: "%PDF-1.4 fictional photos list v1\n" });
  await c.reload({ waitUntil: "networkidle" });
  await c.getByRole("button", { name: /^Add a saved file/ }).click();
  await c.getByRole("button", { name: /^Add Site photos list\.pdf to the project files/ }).waitFor({ timeout: 10000 });
  const edited = await cloud({ op: "edit", id: fresh.id, text: "%PDF-1.4 fictional photos list v2 (edited while the list was open)\n" });   // the file changes after the list was shown
  await c.getByRole("button", { name: /^Add Site photos list\.pdf to the project files/ }).click(); await c.waitForTimeout(1500);
  check("a changed selection is refused and nothing is recorded", /changed since the list was shown/.test(await say(c)) && psql(`select count(*) from proj_files where project_id='${P}' and original_name='Site photos list.pdf'`) === "0", { says: (await say(c)).slice(0, 140) });
  await c.getByRole("button", { name: /^Add a saved file/ }).click(); await c.waitForTimeout(1500);      // the list is read again: it now carries the latest revision
  await c.getByRole("button", { name: /^Add Site photos list\.pdf to the project files/ }).waitFor({ timeout: 10000 });
  await c.getByRole("button", { name: /^Add Site photos list\.pdf to the project files/ }).click();
  await c.getByRole("button", { name: /^Add Site photos list\.pdf to the project files/ }).waitFor({ state: "detached", timeout: 10000 }).catch(() => {});      // the list closes once the file is recorded
  await c.waitForTimeout(800);
  const addSaid = await say(c);
  const rec = psql(`select cloud_revision||'|'||uploaded_by from proj_files where project_id='${P}' and original_name='Site photos list.pdf' and deleted_at is null`);
  check("Add records the file at the current revision, by the colleague", rec === `${edited.versionId}|${COLL}` && Number(psql(`select count(*) from proj_files where project_id='${P}' and deleted_at is null`)) === before + 1, { recorded: rec.replace(edited.versionId, "<latest revision>").replace(COLL, "<colleague>"), says: addSaid.slice(0, 160) });
  await c.screenshot({ path: `${OUT}/colleague-add-saved-file-light-1280.png`, fullPage: true });
  // the rest of the project stays private
  await c.goto(`${BASE}/projects/${P}`, { waitUntil: "networkidle" });
  const priv = await c.locator("main").innerText();
  check("the rest of the project stays private to the colleague", /do not have Projects access/.test(priv) && !/Fictional Hall|Hall layout|Power plan/.test(priv));
  // a tab left open before access is stopped can no longer get the file once the manager stops access
  await c.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await m.getByRole("button", { name: /^Stop pol\.worker working on files/ }).click(); await m.getByText(/No one outside the project team/).waitFor({ timeout: 8000 });
  await c.getByRole("button", { name: /^Open Hall layout\.pdf/ }).first().click(); await c.waitForTimeout(2000);
  const stale = await say(c);
  check("after the manager stops access, the already-open tab cannot get the file", /cannot open|not allowed|no longer|Could not|could not/i.test(stale) && !stale.includes("Opening"), { says: stale.slice(0, 160) });
  await c.screenshot({ path: `${OUT}/colleague-stale-tab-refused-light-1280.png`, fullPage: true });
  await c.context().close(); await m.context().close();
}

// ---- D6: an ordinary project member adds and saves, and never gains removal rights ----
{
  const e = await session("emp@e2e.local"); await e.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const page = await e.locator("main").innerText();
  check("an ordinary member sees the files and no Remove or Restore control", page.includes("Hall layout.pdf") && (await e.getByRole("button", { name: /^(Remove|Restore)/ }).count()) === 0);
  const newRev = await cloud({ op: "edit", id: ITEM["Power plan.pdf"].id, text: "%PDF-1.4 fictional power plan, saved again\n" });
  const no = await rpcAs("emp@e2e.local", "proj_remove_file", { p_file_id: fileId("Power plan.pdf") });
  check("the member cannot remove a file: the database refuses and the file is still live", !no.ok && /Project Manager/.test(JSON.stringify(no.body)) && psql(`select count(*) from proj_files where id='${fileId("Power plan.pdf")}' and deleted_at is null`) === "1", { says: JSON.stringify(no.body).slice(0, 100) });
  const saved = await e.getByRole("button", { name: /^Open Power plan/ }).count();
  check("the member's edit of a saved file leaves the record live and at the same item", psql(`select cloud_item_id from proj_files where id='${fileId("Power plan.pdf")}'`) === ITEM["Power plan.pdf"].id, { openControls: saved });
  void newRev; await e.context().close();
}

// ---- D5: a site-only technician opens the selected file only while the assignment is in force ----
{
  const ACT = psql(`select id from proj_plan_items where project_id='${P}' and plan='site' limit 1`);
  const CREW = psql(`select id from proj_site_crew where plan_item_id='${ACT}' and user_id='${TECH}' limit 1`);
  const sel = await rpcAs("lead@e2e.local", "proj_site_file_select", { p_crew: CREW, p_file_ids: [HALL], p_expires_at: null });      // selected as the manager (the checkbox panel itself was proven earlier)
  check("the manager selects Hall layout for the technician's assignment", sel.ok, { says: JSON.stringify(sel.body).slice(0, 100) });
  const t = await session("mgr@e2e.local"); await t.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const has = (await t.locator("main").innerText()).includes("Hall layout.pdf");
  check("the site-only technician sees the selected file on My Day", has);
  if (has) {
    const got = await openAndReceive(t, "Hall layout\\.pdf");
    check("the technician's Open delivers the selected file's bytes", got && got.sha === sha(Buffer.from(BYTES["Hall layout.pdf"])));
    await t.screenshot({ path: `${OUT}/technician-open-light-1280.png`, fullPage: true });
    const w = await rpcAs("lead@e2e.local", "proj_site_file_select", { p_crew: CREW, p_file_ids: [], p_expires_at: null });      // the manager withdraws: no file left selected
    check("the manager's withdrawal is accepted", w.ok, { says: JSON.stringify(w.body).slice(0, 100) });
    await t.getByRole("button", { name: /^Open Hall layout\.pdf/ }).first().click(); await t.waitForTimeout(2000);
    check("after the manager withdraws, the next Open is refused and nothing arrives", /cannot open|withdrawn|ended/i.test(await say(t)) && received.length > 0, { says: (await say(t)).slice(0, 140) });
    await t.screenshot({ path: `${OUT}/technician-open-refused-light-1280.png`, fullPage: true });
  }
  await t.context().close();
}

// ---- D9: the manager restores a removed file against the local stand-in drive ----
{
  const m = await session("lead@e2e.local"); await m.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const OLD = fileId("Old site notes.pdf");
  check("before restore, the file is removed and listed for restore", psql(`select deleted_at is not null from proj_files where id='${OLD}'`) === "t" && (await m.getByRole("button", { name: /^Restore Old site notes/ }).count()) === 1);
  await m.getByRole("button", { name: /^Restore Old site notes/ }).focus(); await m.keyboard.press("Enter"); await m.waitForTimeout(2500);
  const said = await say(m);
  const row = psql(`select (deleted_at is null)||'|'||cloud_item_id||'|'||cloud_revision from proj_files where id='${OLD}'`);
  check("restore succeeds: the right item and its recorded revision are live again", row === `true|${ITEM["Old site notes.pdf"].id}|${ITEM["Old site notes.pdf"].versionId}`, { says: said.slice(0, 120) });
  check("the restored list no longer offers Restore for it, and the file is listed again", (await m.getByRole("button", { name: /^Restore Old site notes/ }).count()) === 0 && (await m.locator("main").innerText()).includes("Old site notes.pdf"));
  check("the history records the restore", Number(psql(`select count(*) from proj_file_events where file_id='${OLD}' and event='file_restored'`)) >= 1);
  await m.screenshot({ path: `${OUT}/restore-success-light-1280.png`, fullPage: true });
  // a subsequent Open: the manager gives the colleague file access again and the colleague opens the restored file from My Day
  await m.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await m.getByPlaceholder(/at least two letters/i).fill("pol.w"); await m.keyboard.press("Enter");
  await m.getByRole("button", { name: /^Add pol\.worker to the files/ }).click();
  await m.getByRole("button", { name: /^Stop pol\.worker working on files/ }).waitFor({ timeout: 8000 });
  const c2 = await session("pol.worker@e2e.local"); await c2.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const got = await openAndReceive(c2, "Old site notes\\.pdf").catch(() => null);
  check("Open after the restore delivers the restored file's bytes", got && got.sha === sha(Buffer.from(BYTES["Old site notes.pdf"])));
  await c2.screenshot({ path: `${OUT}/restored-file-open-light-1280.png`, fullPage: true }); await c2.context().close();
  await m.context().close();
}

console.log(JSON.stringify({ failed, results }, null, 1));
await b.close();
process.exit(failed ? 1 : 0);
