// Site-file deadline checks (D5) for the Microsoft 365 files final corrections, on the same local stand-ins as m365-files-correction-connected.mjs. (Header of that script applies.)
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
const HALL = fileId("Hall layout.pdf");


// ---- D5: retained deadlines, and a stale screen, through the real site-files chooser; desktop and 390 px ----
const ACT = psql(`select id from proj_plan_items where project_id='${P}' and plan='site' limit 1`);
const CREW = psql(`select id from proj_site_crew where plan_item_id='${ACT}' and user_id='${TECH}' limit 1`);
const POWER = fileId("Power plan.pdf");
const deadline = (f) => psql(`select to_char(expires_at at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US') from proj_site_file_grants where crew_id='${CREW}' and file_id='${f}' and withdrawn_at is null`);
for (const [w, h, label] of [[1280, 900, "desktop"], [390, 844, "390 px"]]) {
  psql(`update proj_plan_items set start_date=null, end_date=null, starts_at=now()-interval '1 hour', ends_at=now()+interval '5 hours', tz='Asia/Dubai' where id='${ACT}'`);
  await rpcAs("lead@e2e.local", "proj_site_file_select", { p_crew: CREW, p_file_ids: [] });
  await rpcAs("lead@e2e.local", "proj_site_file_select", { p_crew: CREW, p_file_ids: [HALL, POWER] });
  psql(`update proj_site_file_grants set expires_at=now()+interval '2 hours' where crew_id='${CREW}' and withdrawn_at is null`);        // the earlier deadline ("2 pm"); the assignment ends at "8 pm"
  const two = deadline(HALL);
  const m = await session("lead@e2e.local", { width: w, height: h }); await m.goto(`${BASE}/projects/${P}/plan?plan=site&mode=list`, { waitUntil: "networkidle" });
  await m.getByRole("button", { name: /Files for site-only/ }).first().click();
  await m.getByRole("checkbox", { name: /Power plan/ }).first().waitFor({ timeout: 8000 });
  await m.getByRole("checkbox", { name: /Power plan/ }).first().uncheck();
  await m.getByRole("button", { name: /^Save files for / }).first().click(); await m.getByText(/^Saved for /).waitFor({ timeout: 8000 });
  check(`(${label}) removing one file keeps the other's earlier deadline`, deadline(HALL) === two && deadline(POWER) === "", { kept: deadline(HALL) === two });
  await m.screenshot({ path: `${OUT}/site-deadline-kept-${w}.png`, fullPage: true });
  const t = await session("mgr@e2e.local", { width: w, height: h }); await t.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const tt = await t.locator("main").innerText();
  check(`(${label}) the technician still lists the kept file with its earlier end, and not the removed one`, tt.includes("Hall layout.pdf") && !tt.includes("Power plan.pdf"));
  const got = await openAndReceive(t, "Hall layout\\.pdf");
  check(`(${label}) the technician's Open still delivers the kept file`, got && got.sha === sha(Buffer.from(BYTES["Hall layout.pdf"])));
  // stale screen: this screen still shows Hall ticked; the manager withdraws it elsewhere; saving here must not bring it back
  await m.reload({ waitUntil: "networkidle" });
  await m.getByRole("button", { name: /Files for site-only/ }).first().click();
  await m.getByRole("checkbox", { name: /Hall layout/ }).first().waitFor({ timeout: 8000 });
  await rpcAs("lead@e2e.local", "proj_site_file_select", { p_crew: CREW, p_file_ids: [] });                            // withdrawn in another tab
  await m.getByRole("button", { name: /^Save files for / }).first().click(); await m.getByText(/changed since this screen was opened/).first().waitFor({ timeout: 8000 }).catch(() => m.waitForTimeout(1000));
  const err = await say(m);
  check(`(${label}) a stale screen cannot restore withdrawn access: plain refusal, nothing granted`, /changed since this screen was opened/.test(err) && psql(`select count(*) from proj_site_file_grants where crew_id='${CREW}' and withdrawn_at is null`) === "0", { says: err.slice(0, 140) });
  await m.screenshot({ path: `${OUT}/site-stale-refused-${w}.png`, fullPage: true });
  await t.reload({ waitUntil: "networkidle" });
  check(`(${label}) the technician no longer sees the withdrawn file`, !(await t.locator("main").innerText()).includes("Hall layout.pdf"));
  await m.context().close(); await t.context().close();
}
psql(`update proj_plan_items set start_date=current_date, end_date=current_date+2, starts_at=null, ends_at=null, tz=null where id='${ACT}'`);
console.log(JSON.stringify({ failed, results }, null, 1));
await b.close();
process.exit(failed ? 1 : 0);
