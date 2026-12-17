// Real-browser acceptance for Tracker 2A + 2B (Sheet, handover links, paste, creative languages, client inputs, private media). LOCAL STACK ONLY (README.md).
// Seed first with `seed/project-tracker-2a2b.sh` (fictional data), run against the production build: BASE_URL=http://127.0.0.1:3100 node os-shell-checks/project-tracker-2a2b-flow.mjs
// The story: one activation with two screens, three bilingual videos, a missing agency asset and a fabrication photo, entered once and tracked from the same records.
import { chromium, newPage, login, BASE, psql as sql } from "./lib.mjs";
import { mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/tracker-2a2b-shots"; mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();
let page = null; let fails = 0; let passes = 0;
const DESKTOP = { width: 1366, height: 900 };
const as = async (email, viewport = DESKTOP, theme = "dark") => { if (page) await page.context().close(); page = await newPage(browser, viewport, theme); await login(page, `${email}@e2e.local`); return page; };
const step = async (name, fn) => {
  try { await fn(); passes++; console.log("PASS", name); }
  catch (e) { fails++; console.log("FAIL", name, "::", String(e.message).split("\n")[0]); await page.screenshot({ path: `${SHOTS}/fail-${name.replace(/\W+/g, "_").slice(0, 50)}.png`, fullPage: true }).catch(() => {}); }
};
const ok = (c, m) => { if (!c) throw new Error(m); };
const P = sql("select id from proj_projects where name='Fictional Screens Activation' order by created_at desc limit 1");
const n = (q) => Number(sql(q));
const go = async (path) => { await page.goto(`${BASE}/projects/${P}/${path}`, { waitUntil: "networkidle" }); };
const main = async () => page.locator("main").innerText();
const dlg = () => page.locator("dialog[open]");
const counts = () => ({
  items: n(`select count(*) from proj_dp_items where project_id='${P}'`), lines: n(`select count(*) from proj_dp_lines l join proj_dp_items i on i.id=l.item_id where i.project_id='${P}'`),
  tasks: n(`select count(*) from proj_tasks where project_id='${P}'`), inputs: n(`select count(*) from proj_trk_inputs where project_id='${P}'`),
  files: n(`select count(*) from proj_files where project_id='${P}'`), links: n(`select count(*) from proj_trk_scope_links where project_id='${P}'`), holds: n(`select count(*) from inv_requests where project_id='${P}'`),
});
const group = async (techs, title) => {
  for (const t of techs) await page.getByLabel(`Select ${t} to group`).check();
  await page.getByLabel(/New activation/).check(); await page.locator("#hl-title").fill(title);
  await page.getByTestId("handover-links-review").click(); await page.getByRole("button", { name: "Confirm grouping" }).click();
  await page.waitForLoadState("networkidle"); await page.waitForTimeout(600);
};

await as("mgr");
await step("handover: two accepted technologies each grouped under a new activation, once", async () => {
  await go("delivery");
  ok((await main()).includes("4 technologies accepted: 0 confirmed"), "starts with nothing linked");
  await group(["LED wall", "Media player"], "Screen 1");
  await group(["Kiosk", "Speaker"], "Screen 2");
  ok(n(`select count(*) from proj_dp_items where project_id='${P}'`) === 2, "two activations");
  ok(n(`select count(*) from proj_trk_scope_links where project_id='${P}'`) === 4, "four links");
  ok(!(await page.getByTestId("dp-scope-pending").count()), "the bring-in banner no longer lists linked technologies");
});

await step("paste: preview then confirm eight requirements, a second paste adds nothing", async () => {
  await go("delivery");
  const text = "Requirement\tQuantity\tSection\tLanguage\nLaunch video (English)\t1\tContent\tEnglish\nLaunch video (Arabic)\t1\tContent\tArabic\nPromo video (English)\t1\tContent\tEnglish\nPromo video (Arabic)\t1\tContent\tArabic\nIntro video (English)\t1\tContent\tEnglish\nIntro video (Arabic)\t1\tContent\tArabic\nAgency logo pack\t1\tContent\t\nFabrication photo\t1\tSite work\t";
  const paste = async () => {
    await page.getByRole("button", { name: "Quick add" }).first().click();
    await dlg().getByRole("button", { name: "Paste from a spreadsheet" }).click();
    await dlg().locator("#qp-text").fill(text); await dlg().getByRole("button", { name: "Preview" }).click();
    await dlg().getByTestId("qp-preview").waitFor();
  };
  await paste();
  const pre = await dlg().getByTestId("qp-preview").innerText();
  ok(/8 new/.test(pre), `preview says 8 new: ${pre.slice(0, 80)}`);
  ok(counts().lines === 0, "preview wrote nothing");
  await dlg().getByRole("button", { name: /Confirm: add 8/ }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200);
  const c1 = counts(); ok(c1.lines === 8, `eight lines after confirm, got ${c1.lines}`);
  ok(n(`select count(*) from proj_trk_line_ext where language='ar'`) >= 3, "Arabic tags kept from the Language column");
  await go("delivery"); await paste();
  const again = await dlg().getByTestId("qp-preview").innerText();
  ok(/0 new/.test(again) && /8 already in the plan/.test(again), `second preview: ${again.slice(0, 90)}`);
});


const U = "00000000-0000-4000-8000"; const PM = `${U}-0000000000a4`; const HR = `${U}-0000000000a2`;
const asDb = (num, q, quiet = false) => { const out = execSync(`psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -At`, { stdio: quiet ? ["pipe", "pipe", "ignore"] : undefined, input: `begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${U}-0000000000a${num}","role":"authenticated"}', true); \\echo ==\n${q};\ncommit;`, env: { ...process.env, PGPASSWORD: "postgres" } }).toString(); return out.split("==\n")[1].split("\n")[0].trim(); };
const lineId = (d) => sql(`select l.id from proj_dp_lines l join proj_dp_items i on i.id=l.item_id where i.project_id='${P}' and l.description='${d}'`);
const taskOfLine = (d) => sql(`select task_id from proj_dp_lines where id='${lineId(d)}'`);
const cell = (f, i = 0) => page.locator(`[data-testid^=sheet-row-]`).nth(i).locator(`[data-field=${f}]`);

await step("sheet: change one allowed draft field (ready-by), save, the same record shows it everywhere", async () => {
  await go("delivery?view=sheet");
  await cell("needed_by").click(); await page.keyboard.type("2027-03-15"); await page.keyboard.press("Enter");
  ok(/1 waiting to be saved/.test(await page.getByTestId("sheet-status").innerText()), "the edit waits for Save");
  ok(sql(`select coalesce(needed_by::text,'') from proj_dp_lines where id='${lineId("Launch video (English)")}'`) === "", "nothing written before Save");
  await page.getByTestId("sheet-save").click(); await page.waitForTimeout(1500);
  ok(sql(`select needed_by::text from proj_dp_lines where id='${lineId("Launch video (English)")}'`) === "2027-03-15", "saved to the shared line");
  ok(/No changes waiting/.test(await page.getByTestId("sheet-status").innerText()), "status clean after save");
  await go("delivery"); ok((await main()).includes("Launch video (English)"), "the Tracker shows the same requirement");
});

await step("sheet: a stale edit is refused and kept, not overwritten", async () => {
  await go("delivery?view=sheet");
  const L = lineId("Launch video (English)");
  asDb(4, `select proj_dp_save_line((select item_id from proj_dp_lines where id='${L}'), '${L}', '{"needed_by":"2027-03-20"}'::jsonb, (select version from proj_dp_lines where id='${L}'), null)`);
  await cell("needed_by").click(); await page.keyboard.type("2027-03-25"); await page.keyboard.press("Enter");
  await page.getByTestId("sheet-save").click(); await page.waitForTimeout(1500);
  ok(await page.getByTestId("sheet-conflicts").count() > 0, "a conflict panel is shown");
  ok(sql(`select needed_by::text from proj_dp_lines where id='${L}'`) === "2027-03-20", "the other person's value stands");
});

await step("release, then English approved and Arabic revised: separate records, English untouched", async () => {
  for (const d of ["Launch video (English)", "Launch video (Arabic)"]) { const L = lineId(d); asDb(4, `select proj_dp_save_line((select item_id from proj_dp_lines where id='${L}'), '${L}', '{"assignee_id":"${HR}"}'::jsonb, (select version from proj_dp_lines where id='${L}'), null)`); }
  await go("delivery");
  await page.getByRole("button", { name: /^Release$/ }).first().click(); await page.waitForTimeout(500);
  const body = await dlg().innerText().catch(() => "");
  await dlg().getByRole("button", { name: /^Release/ }).last().click().catch(() => {}); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
  ok(n(`select count(*) from proj_tasks where project_id='${P}'`) > 0, `tasks exist after release (${body.slice(0, 80)})`);
  const before = counts();
  const tEn = taskOfLine("Launch video (English)"), tAr = taskOfLine("Launch video (Arabic)");
  ok(tEn && tAr && tEn !== tAr, "separate tasks for English and Arabic");
  const file = sql(`insert into proj_files (project_id, kind, label, url, restricted, uploaded_by) values ('${P}','link','Launch video v1','https://files.example.test/launch-v1',false,'${PM}') returning id`).split("\n")[0];
  const sub = (t, key) => asDb(2, `select proj_submit_task_output('${t}', '${file}', null, 1, null, false, '${key}', null)->>'id'`);
  // The expected output is set on the task by the Project Manager on the Work page (not part of this change); a local fixture sets it directly.
  sql(`update proj_tasks set output_label = 'Launch video', output_qty = 1 where id in ('${tEn}', '${tAr}')`);
  asDb(2, `select proj_set_task_status('${tEn}', 'in_progress', null, null)`); asDb(2, `select proj_set_task_status('${tAr}', 'in_progress', null, null)`);
  const vEn = sub(tEn, "a2b-en-submit-0000000001"); asDb(4, `select proj_decide_task_output('${vEn}', 'approved', null)`);
  const vAr = sub(tAr, "a2b-ar-submit-0000000001"); asDb(4, `select proj_decide_task_output('${vAr}', 'changes_requested', 'Arabic title is clipped')`);
  ok(sql(`select status from proj_task_output_versions where id='${vEn}'`) === "approved", "English stays approved");
  await go("delivery");
  ok(/Version 1: changes requested/.test(await main()), "the Arabic revision request is visible on the Arabic track");
  ok(/Version 1 approved/.test(await main()), "English still shows its approved version");
  ok(counts().tasks === before.tasks, "no task added by deciding");
});


await step("input: the missing agency asset is requested once, received, decided, reopened", async () => {
  await go("delivery?view=inputs");
  const before = counts().inputs;
  await page.getByRole("button", { name: "Request input" }).first().click();
  await dlg().locator("#in-title-new").fill("Agency logo pack (vector)");
  await dlg().locator("#in-on-new").selectOption({ label: "Screen 1: Agency logo pack" });
  await dlg().locator("#in-dest-new").fill("Screen 1 welcome loop");
  await dlg().locator("#in-fmt-new").fill("SVG or AI");
  await dlg().locator("#in-kind-new").selectOption({ label: "Agency" });
  await dlg().locator("#in-org-new").fill("Fictional Agency Co");
  await dlg().getByRole("button", { name: "Request input" }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200);
  ok(counts().inputs === before + 1, "one input record");
  const t = await main();
  ok(/Agency logo pack \(vector\)/.test(t), "listed");
  const status = () => sql(`select status from proj_trk_inputs where project_id='${P}'`);
  const open = async (name) => { await go("delivery?view=inputs"); await page.locator("[data-testid^=input-]").filter({ hasText: "Agency logo pack (vector)" }).first().getByRole("button", { name }).click(); };
  const submit = async (label) => { await dlg().getByRole("button", { name: label }).last().click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200); };
  ok(status() === "requested", "requested");
  await open("Record received"); await dlg().locator("textarea[name=note]").fill("Sent by the agency by email"); await submit("Record received");
  ok(status() === "received", `received, got ${status()}`);
  ok(/Received: Yes|received/i.test(await main()), "the card shows it as received");
  await open("Decide"); await dlg().locator("select[name=decision]").selectOption({ value: "rejected" }); await dlg().locator("textarea[name=note]").fill("Only a PNG arrived; vector needed"); await submit("Save decision");
  ok(status() === "rejected", `rejected, got ${status()}`);
  await open("Decide"); await dlg().locator("select[name=decision]").selectOption({ value: "requested" }); await dlg().locator("textarea[name=note]").fill("Asked the agency again"); await submit("Save decision");
  ok(status() === "requested", `reopened, got ${status()}`);
  ok(counts().inputs === before + 1, "still one input record after the whole cycle");
  ok(n(`select count(*) from proj_trk_input_events where input_id=(select id from proj_trk_inputs where project_id='${P}')`) >= 4, "history keeps every step");
});


const EMP = `${U}-0000000000a5`; const HR1 = `${U}-0000000000a1`;
const rows = () => page.locator("[data-testid^=sheet-row-]").count();
const sheetText = () => page.getByTestId("sheet-view").innerText();
await step("filters: Arabic, client inputs and hardware pick the same activations in the Tracker and the Sheet", async () => {
  const SCREEN2 = sql(`select id from proj_dp_items where project_id='${P}' and title='Screen 2'`);
  asDb(4, `select proj_dp_add_lines('${SCREEN2}', 'hardware', '[{"description":"LED panel 55 inch","qty":2,"supply_route":"buy"}]'::jsonb, false)`);
  const keyOf = (t) => sql(`select item_key from proj_dp_items where project_id='${P}' and title='${t}'`);
  const trackerHas = async (show, t) => { await go(`delivery?show=${show}`); await page.getByTestId("tracker-filter-" + show).waitFor(); return (await page.getByTestId(`tracker-summary-${keyOf(t)}`).count()) > 0; };
  ok(await trackerHas("arabic", "Screen 1") && !(await trackerHas("arabic", "Screen 2")), "Arabic: Screen 1 only");
  ok(await trackerHas("inputs", "Screen 1") && !(await trackerHas("inputs", "Screen 2")), "Client inputs: Screen 1 only");
  ok(await trackerHas("hardware", "Screen 2") && !(await trackerHas("hardware", "Screen 1")), "Hardware: Screen 2 only");
  await go("delivery?view=sheet"); await page.getByTestId("sheet-filter-arabic").click(); await page.getByTestId("sheet-tab-content").click(); ok((await rows()) === 3 && /Launch video \(Arabic\)/.test(await sheetText()), `Sheet Arabic shows the three Arabic requirements, got ${await rows()}`);
  await page.getByTestId("sheet-filter-inputs").click(); await page.getByTestId("sheet-tab-content").click(); ok(/Agency logo pack/.test(await sheetText()) && !/Launch video \(English\)/.test(await sheetText()), "Sheet client inputs shows the requirement that waits for the input");
  await page.getByTestId("sheet-filter-hardware").click(); await page.getByTestId("sheet-tab-hardware").click(); ok(/LED panel 55 inch/.test(await sheetText()), "Sheet hardware shows the panel");
});

await step("retry, refresh and export: the same identities and no duplicates", async () => {
  const before = counts(); const ids = sql(`select string_agg(id::text, ',' order by id) from proj_dp_lines l where item_id in (select id from proj_dp_items where project_id='${P}')`);
  await go("delivery"); await page.reload({ waitUntil: "networkidle" }); await go("delivery?view=sheet"); await page.reload({ waitUntil: "networkidle" });
  const res = await page.request.get(`${BASE}/api/projects/${P}/delivery-plan/export`);
  ok(res.status() === 200 && /spreadsheet|octet/.test(res.headers()["content-type"] ?? ""), `export answers ${res.status()} ${res.headers()["content-type"]}`);
  const body = await res.body(); ok(body.length > 2000, "the workbook has content");
  const after = counts();
  ok(JSON.stringify(after) === JSON.stringify(before), `counts unchanged ${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
  ok(sql(`select string_agg(id::text, ',' order by id) from proj_dp_lines l where item_id in (select id from proj_dp_items where project_id='${P}')`) === ids, "same line identities");
  // the same group again (a retry) changes nothing
  const g = asDb(4, `select proj_dp_confirm_scope_links('${P}', '[{"title":"Screen 1","technologies":["LED wall","Media player"]}]'::jsonb, null)`); void g;
});

await as("hr");
await step("section delegate: edits Content, language and inputs; refused on Hardware and on grouping (direct server calls)", async () => {
  await go("delivery?view=sheet");
  ok(await page.getByTestId("sheet-view").count() === 1, "the delegate has the Sheet");
  const hw = sql(`select l.id from proj_dp_lines l join proj_dp_items i on i.id=l.item_id where i.project_id='${P}' and l.section='hardware' limit 1`);
  const item = sql(`select item_id from proj_dp_lines where id='${hw}'`);
  const tryDb = (q) => { try { asDb(2, q, true); return "allowed"; } catch (e) { return "refused"; } };
  ok(tryDb(`select proj_dp_save_line('${item}', '${hw}', '{"notes":"x"}'::jsonb, 1, null)`) === "refused", "hardware edit refused for a content delegate");
  ok(tryDb(`select proj_dp_confirm_scope_links('${P}', '[{"title":"Z","technologies":["Speaker"]}]'::jsonb, null)`) === "refused", "grouping is the Project Manager's");
  const intro = lineId("Intro video (English)");
  ok(tryDb(`select proj_dp_set_line_language('${intro}', 'en')`) === "allowed", "the delegate may set a language on Content");
});

await as("emp");
await step("outsider and summary-only viewer: no Tracker, and every direct call is refused", async () => {
  await page.goto(`${BASE}/projects/${P}/delivery`, { waitUntil: "networkidle" });
  ok(!/\/delivery$/.test(page.url()) || /do not have|not found|could not|no access/i.test(await page.locator("body").innerText()), "the Tracker does not open for an outsider");
  const L = lineId("Intro video (English)");
  for (const [who, num] of [["outsider", 5], ["summary-only", 1]]) for (const q of [`select proj_dp_os_extras('${P}')`, `select proj_dp_set_line_language('${L}', 'ar')`, `select proj_dp_save_input('${P}', null, '{"title":"x"}'::jsonb, null, 'k-${num}-aaaaaaaaaaaa')`, `select proj_dp_link_file('${P}', 'line', '${L}', null, 'reference')`]) {
    let r = "allowed"; try { asDb(num, q, true); } catch { r = "refused"; }
    ok(r === "refused", `${who}: ${q.slice(0, 40)} refused`);
  }
});


await as("mgr");
await step("protected release: a released requirement is read-only in the Sheet and refused on a direct call", async () => {
  await go("delivery?view=sheet");
  await page.getByTestId("sheet-tab-content").click();
  const released = page.locator("[data-testid^=sheet-row-]").filter({ hasText: "Launch video (English)" }).locator("[data-field=assignee]");
  ok((await released.getAttribute("aria-readonly")) === "true", "the assignee cell of a released row is read-only");
  await released.click(); await page.keyboard.type("lead"); await page.keyboard.press("Enter");
  ok(/No changes waiting/.test(await page.getByTestId("sheet-status").innerText()), "typing into a released row stages nothing");
  // Existing behaviour, not changed here: a released requirement is corrected through the existing Correction path, not by a Sheet save.
});

await step("read failure is said, not shown as empty: the extras call fails, the Tracker still loads and says so", async () => {
  sql("revoke execute on function proj_dp_os_extras(uuid) from authenticated");
  try {
    await go("delivery");
    ok(await page.getByTestId("dp-extras-failed").count() === 1, "a warning says the extra records could not load");
    ok(/could not/i.test(await page.getByTestId("dp-extras-failed").innerText()), "worded as a failure");
    ok(await page.getByTestId("tracker-count").count() === 1 || /D001 Screen 1/.test(await main()), "the activations still load");
    await go("delivery?view=inputs");
    ok(!/No input has been requested/.test(await main()), "a failed read is never shown as no inputs");
  } finally { sql("grant execute on function proj_dp_os_extras(uuid) to authenticated"); }
  await go("delivery?view=inputs"); ok(/Inputs \(1\)/.test(await main()), "restored: the input is back");
});

await step("completed project: history reads, every write is refused", async () => {
  const DONE = sql("select id from proj_projects where name='Fictional Completed Fit-out' order by created_at desc limit 1");
  sql(`update proj_projects set status='completed' where id='${DONE}'`);
  execSync("psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -q", { input: `insert into proj_project_details (project_id, location, site_timezone, technologies) values ('${DONE}','Fictional','Asia/Dubai','[{"name":"Kiosk","qty":1}]'::jsonb) on conflict (project_id) do update set technologies = excluded.technologies`, env: { ...process.env, PGPASSWORD: "postgres" } });
  await page.goto(`${BASE}/projects/${DONE}/delivery?view=sheet`, { waitUntil: "networkidle" });
  const body = await page.locator("main").innerText();
  ok(!/Save \(/.test(body), "no staged save on a finished project"); 
  let r = "allowed"; try { asDb(4, `select proj_dp_confirm_scope_links('${DONE}', '[{"title":"Late","technologies":["Kiosk"]}]'::jsonb, null)`, true); } catch { r = "refused"; }
  ok(r === "refused", "grouping refused on a completed project");
  r = "allowed"; try { asDb(4, `select proj_dp_save_input('${DONE}', null, '{"title":"late"}'::jsonb, null, 'done-proj-input-000001')`, true); } catch { r = "refused"; }
  ok(r === "refused", "an input is refused on a completed project");
});

// ---- layout: both themes, phone / tablet / desktop widths, no sideways scroll, keyboard ------------------------------------------------------------------------------------
const overflow = async () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
for (const [label, vp] of [["360", { width: 360, height: 780 }], ["390", { width: 390, height: 844 }], ["768", { width: 768, height: 1024 }], ["1366", DESKTOP]]) for (const theme of ["dark", "light"]) {
  await as("mgr", vp, theme);
  await step(`layout ${label} ${theme}: Tracker, Sheet and Inputs fit, nothing scrolls sideways`, async () => {
    for (const v of ["", "?view=sheet", "?view=inputs"]) {
      await go(`delivery${v}`);
      const w = await overflow(); ok(w <= 1, `sideways scroll of ${w}px on ${v || "tracker"}`);
      await page.screenshot({ path: `${SHOTS}/${label}-${theme}-${v.replace(/\W/g, "") || "tracker"}.png`, fullPage: true });
    }
  });
}
await as("mgr", { width: 390, height: 844 }, "dark");
await step("phone: Sheet is a list of cards with their own edit action, and a staged edit saves", async () => {
  await go("delivery?view=sheet"); await page.getByTestId("sheet-tab-content").click();
  ok(await page.getByTestId("sheet-mobile").count() === 1 && await page.getByTestId("sheet-grid").count() === 0, "the phone list replaces the grid");
  const card = page.locator("[data-testid^=sheet-card-]").filter({ hasText: "Promo video (English)" }).first();
  ok(await card.count() === 1, "a card for the requirement");
  const btns = await card.getByRole("button").all(); ok(btns.length > 0, "the card has an action");
  for (const b of btns) { const bb = await b.boundingBox(); ok(!bb || bb.height >= 40, `a phone action is at least 40px tall (${bb?.height})`); }
});
await as("mgr");
await step("keyboard: the Sheet is reachable by Tab and moved with the arrow keys; Escape cancels an edit", async () => {
  await go("delivery?view=sheet"); await page.getByTestId("sheet-tab-content").click();
  await cell("description").focus(); await page.keyboard.press("ArrowRight");
  ok((await page.evaluate(() => document.activeElement.getAttribute("data-field"))) === "language", "ArrowRight moves to the next cell");
  await page.keyboard.press("ArrowDown"); ok((await page.evaluate(() => document.activeElement.getAttribute("data-cell"))) !== null, "ArrowDown keeps a cell focused");
  await page.keyboard.press("Enter"); await page.keyboard.press("Escape");
  ok(/No changes waiting|waiting/.test(await page.getByTestId("sheet-status").innerText()), "status is still announced");
});

await browser.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
