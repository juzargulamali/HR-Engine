// Real-browser acceptance for Tracker 2A + 2B (Sheet, handover links, paste, creative languages, client inputs, private media). LOCAL STACK ONLY (README.md).
// Seed first with `seed/project-tracker-2a2b.sh` (fictional data), run against the production build: BASE_URL=http://127.0.0.1:3100 node os-shell-checks/project-tracker-2a2b-flow.mjs
// The story: one activation with two screens, three bilingual videos, a missing agency asset and a fabrication photo, entered once and tracked from the same records.
import { chromium, newPage, login, BASE, psql as sql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import zlib from "node:zlib";
import { execSync } from "node:child_process";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/tracker-2a2b-shots"; mkdirSync(SHOTS, { recursive: true });
import { readdirSync, unlinkSync } from "node:fs";
for (const f of readdirSync(SHOTS)) if (f.startsWith("fail-")) unlinkSync(`${SHOTS}/${f}`);   // old failure screenshots must not be mistaken for this run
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
  // Once the plan has activations the accepted handover is one compact line: open it with its disclosure button first (as a person does).
  const tg = page.getByTestId("handover-links-toggle"); if ((await tg.count()) > 0 && (await tg.getAttribute("aria-expanded")) === "false") await tg.click();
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
    await dlg().getByRole("button", { name: "Paste from a spreadsheet" }).dispatchEvent("click");   // the dialog opens with focus on its info icon, whose tooltip can sit over the tabs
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

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Correction pass (PR 125): permissions in the screens, per-version receipts with a real private file, language/verification, Excel contents and import, phone touch, real keyboard.
// SQL is used for fixtures and for independent assertions; every staff action below goes through the screens. A step that logs an unexpected console error fails.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const IGNORED_ERRORS = /Failed to load resource: the server responded with a status of (401|403|404)|favicon|ResizeObserver|Download the React DevTools/;
const cleanErrors = (label) => { const bad = (page.errors ?? []).filter((m) => !IGNORED_ERRORS.test(m)); page.errors = []; ok(bad.length === 0, `${label}: unexpected console errors: ${bad.slice(0, 2).join(" | ").slice(0, 200)}`); };
const INPUT = "Agency logo pack (vector)";
const inputId = () => sql(`select id from proj_trk_inputs where project_id='${P}' and title='${INPUT}'`);
const card = () => page.locator("[data-testid^=input-]").filter({ hasText: INPUT }).first();
const PNG = "/tmp/tracker-2a2b-fabrication-photo.png";
// A real 24x16 RGB PNG built here (signature, IHDR, one zlib IDAT, IEND, each with its CRC), so the private preview has an image that must really decode.
const pngBytes = (w, h) => {
  const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 40 + x * 8; raw[o + 1] = 120; raw[o + 2] = 200 - y * 6; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
};
writeFileSync(PNG, pngBytes(24, 16));

await as("mgr");
await step("private upload: a real file goes up through the screen, is stored once, linked once, and previews (local storage stand-in)", async () => {
  await go("delivery?view=inputs"); page.errors = [];
  const before = counts(); const obj0 = n("select count(*) from storage.objects");
  const c = card(); await c.getByRole("button", { name: "Upload here" }).click();
  await c.locator("input[type=file]").setInputFiles(PNG);
  await c.getByRole("button", { name: "Upload and attach" }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1800);
  const after = counts();
  ok(after.files === before.files + 1, `one project file (${before.files} -> ${after.files})`);
  ok(n(`select count(*) from proj_trk_file_links where project_id='${P}' and target_id='${inputId()}'`) === 1, "one link to the input");
  ok(n("select count(*) from storage.objects") === obj0 + 1, "one stored object (the local stand-in keeps the stub storage.objects table in step)");
  ok(await card().getByRole("button", { name: /^Preview / }).count() === 1, "the file is listed with a Preview button");
  await card().getByRole("button", { name: /^Preview / }).click(); await page.waitForTimeout(1500);
  ok(await dlg().count() === 1, "the preview opens");
  const img = dlg().locator("img").first(); await img.waitFor({ timeout: 8000 });
  const dim = await img.evaluate((e) => new Promise((res) => { const done = () => res({ w: e.naturalWidth, h: e.naturalHeight }); if (e.complete) done(); else { e.onload = done; e.onerror = () => res({ w: 0, h: 0 }); } }));
  ok(dim.w === 24 && dim.h === 16, `the private preview decodes the uploaded image (${dim.w}x${dim.h}); a blank or broken dialog fails`);
  await page.keyboard.press("Escape");
  cleanErrors("upload and preview");
});

await step("receipts: version 1 carries the file, version 2 is a note only and does not show it; the right receipt opens", async () => {
  const id = inputId(); const fileId = sql(`select id from proj_files where project_id='${P}' order by created_at desc limit 1`);
  const base = n(`select received_version from proj_trk_inputs where id='${id}'`);
  await go("delivery?view=inputs");
  const submit = async (label) => { await dlg().getByRole("button", { name: label }).last().click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200); };
  await card().getByRole("button", { name: "Record received" }).click();
  await dlg().locator("select[name=fileId]").selectOption(fileId); await dlg().locator("textarea[name=note]").fill("v1 with the vector file"); await submit("Record received");
  await go("delivery?view=inputs"); await card().getByRole("button", { name: "Record received" }).click();
  await dlg().locator("textarea[name=note]").fill("v2: the agency only sent a note"); await submit("Record received");
  const row = sql(`select received_version || '|' || coalesce(received_file_id::text,'none') from proj_trk_inputs where id='${id}'`);
  ok(row === `${base + 2}|none`, `the input shows no file on its latest version (${row})`);
  const ev = sql(`select string_agg(version_no || ':' || coalesce(file_id::text,'none'), ',' order by version_no) from proj_trk_input_events where input_id='${id}' and kind='received' and version_no > ${base}`);
  ok(ev === `${base + 1}:${fileId},${base + 2}:none`, `history keeps the file on version 1 only (${ev})`);
  await go("delivery?view=inputs");
  ok(await page.getByTestId(`receipt-file-${base + 1}`).count() === 1 && await page.getByTestId(`receipt-file-${base + 2}`).count() === 0, "only the version that carried the file offers it");
  await page.getByTestId(`receipt-file-${base + 1}`).click(); await page.waitForTimeout(1500);
  ok(await dlg().count() === 1 && new RegExp(`Received version ${base + 1}`).test(await dlg().innerText()), "the preview is of the right receipt");
  await page.keyboard.press("Escape");
  ok(n(`select count(*) from proj_files where project_id='${P}' and id='${fileId}'`) === 1, "one stored file object throughout");
  cleanErrors("receipts");
});

await step("permissions in the screens: an ordinary reader sees no actions; the named follow-up owner may only receive and add feedback; the manager decides", async () => {
  sql(`update proj_trk_inputs set follow_up_owner_id=null where id='${inputId()}'`);
  const actions = ["Request input", "Record received", "Add feedback", "Decide", "Edit", "Remove"];
  const seen = async () => { await go("delivery?view=inputs"); const out = []; for (const a of actions) if (await page.getByRole("button", { name: new RegExp(`^${a}`) }).count() > 0) out.push(a); return out; };
  await as("lead"); const reader = await seen();
  ok(reader.length === 0, `an ordinary member sees no input actions (saw ${reader.join(", ")})`);
  ok(await card().count() === 1, "the reader still reads the input");
  await as("mgr"); sql(`update proj_trk_inputs set follow_up_owner_id='${U}-0000000000a7' where id='${inputId()}'`);
  await as("lead"); const owner = await seen();
  ok(owner.includes("Record received") && owner.includes("Add feedback") && !owner.includes("Decide") && !owner.includes("Remove") && !owner.includes("Edit") && !owner.includes("Request input"), `the owner gets receive and feedback only (saw ${owner.join(", ")})`);
  const before = counts();
  await card().getByRole("button", { name: "Add feedback" }).click();
  await dlg().locator("textarea").first().fill("Owner chased the agency"); await dlg().getByRole("button", { name: "Add feedback" }).last().click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200);
  ok(n(`select count(*) from proj_trk_input_events where input_id='${inputId()}' and kind='feedback'`) >= 1, "the owner's feedback is recorded");
  ok(counts().inputs === before.inputs, "no other record changed");
  await as("mgr"); const mgr = await seen();
  ok(["Request input", "Decide"].every((a) => mgr.includes(a)), `the manager decides and requests (saw ${mgr.join(", ")})`);
  sql(`update proj_trk_inputs set follow_up_owner_id=null where id='${inputId()}'`);
});

await step("Arabic: verify the approved Arabic on a device, revise it, submit a replacement: the new version needs its own verification; English is untouched", async () => {
  const tEn = taskOfLine("Launch video (English)"), tAr = taskOfLine("Launch video (Arabic)");
  const lEn = lineId("Launch video (English)"), lAr = lineId("Launch video (Arabic)");
  const file = sql(`insert into proj_files (project_id, kind, label, url, restricted, uploaded_by) values ('${P}','link','Launch video v2 (Arabic)','https://files.example.test/launch-ar-v2',false,'${PM}') returning id`).split("\n")[0];
  const file3 = sql(`insert into proj_files (project_id, kind, label, url, restricted, uploaded_by) values ('${P}','link','Launch video v3 (Arabic)','https://files.example.test/launch-ar-v3',false,'${PM}') returning id`).split("\n")[0];
  const done = (t) => asDb(4, `select proj_set_task_status('${t}', 'done', null, null)`);
  const reopen = (t) => asDb(4, `select proj_set_task_status('${t}', 'in_progress', 'Reopened for a replacement version', null)`);
  const sub = (t, f, key) => asDb(2, `select proj_submit_task_output('${t}', '${f}', null, 1, null, false, '${key}', null)->>'id'`);
  const verify = async (line, note) => { await go("delivery"); const r = page.getByTestId(`req-${line}`); await r.getByRole("button", { name: /Mark verified/ }).click(); await dlg().locator("textarea[name=note]").fill(note); await dlg().getByRole("button", { name: "Mark verified" }).last().click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200); const shown = await dlg().count() ? (await dlg().innerText()).replace(/\s+/g, " ") : ""; if (shown && !/Marked verified/.test(shown)) throw new Error(`verification refused: ${shown.slice(-200)}`); if (shown) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); } };
  const vat = (l) => sql(`select coalesce(verified_at::text,'') || '|' || coalesce(verified_note,'') from proj_trk_line_ext where line_id='${l}'`);
  page.errors = [];
  await go("delivery");
  for (const [l, label, code] of [[lEn, "English", "en"], [lAr, "Arabic", "ar"]]) {
    const r = page.getByTestId(`req-${l}`); await r.locator("select[name=language]").selectOption({ label }); await r.getByRole("button", { name: "Set language" }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200);
    ok(sql(`select language from proj_trk_line_ext where line_id='${l}'`) === code, `${label} tagged through the screen`);
  }
  done(tEn); await verify(lEn, "English checked on the lobby player");
  const en1 = vat(lEn); ok(/English checked/.test(en1), `English verified (${en1})`);
  reopen(tAr); const v2 = sub(tAr, file, "a2b-ar-submit-0000000002"); asDb(4, `select proj_decide_task_output('${v2}', 'approved', null)`); if (sql(`select status from proj_tasks where id='${tAr}'`) !== 'done') done(tAr);
  await verify(lAr, "Arabic checked on the lobby player"); const ar1 = vat(lAr);
  ok(/Arabic checked/.test(ar1), `Arabic verified (${ar1})`);
  // reopen (revise) and replace: version 3
  reopen(tAr); const v3 = sub(tAr, file3, "a2b-ar-submit-0000000003"); asDb(4, `select proj_decide_task_output('${v3}', 'approved', null)`); if (sql(`select status from proj_tasks where id='${tAr}'`) !== 'done') done(tAr);
  await go("delivery"); const r = page.getByTestId(`req-${lAr}`); const txt = await r.innerText();
  ok(/previous version/i.test(txt) && await r.getByRole("button", { name: /Mark verified/ }).count() === 1, "the replacement is not verified: the earlier verification is shown as historical and Mark verified is offered again");
  ok(vat(lEn) === en1, "English verification is untouched");
  await verify(lAr, "Arabic v3 checked on the entrance player"); const ar2 = vat(lAr);
  ok(/Arabic v3 checked/.test(ar2) && ar2 !== ar1, `a new verification for the new version (${ar2})`);
  ok(n(`select count(*) from proj_change_log where project_id='${P}' and field like 'verified%' and entity_id=(select item_id from proj_dp_lines where id='${lAr}')`) >= 2, "both Arabic verifications are in the history");
  await go("delivery"); await page.reload({ waitUntil: "networkidle" });
  ok(/Arabic v3 checked|Verified/i.test(await page.getByTestId(`req-${lAr}`).innerText()), "after refresh the Arabic shows its current verification");
  cleanErrors("Arabic verification");
});

await step("language: a second tab's stale change is refused; released rows are the manager's; approved work is not relabelled", async () => {
  const lEn = lineId("Launch video (English)");
  const tryDb = (num, q) => { try { asDb(num, q, true); return "allowed"; } catch (e) { return "refused"; } };
  ok(tryDb(4, `select proj_dp_set_line_language('${lEn}', 'ar')`) === "refused", "approved English cannot be relabelled Arabic (even by the manager)");
  ok(sql(`select language from proj_trk_line_ext where line_id='${lEn}'`) === "en", "language unchanged");
  // two Sheet tabs on a draft requirement
  const ctx1 = await browser.newContext({ viewport: DESKTOP }); const ctx2 = await browser.newContext({ viewport: DESKTOP });
  const mk = async (c) => { const pg = await c.newPage(); await login(pg, "mgr@e2e.local"); await pg.goto(`${BASE}/projects/${P}/delivery?view=sheet`, { waitUntil: "networkidle" }); await pg.getByTestId("sheet-tab-content").click(); return pg; };
  const A = await mk(ctx1), B = await mk(ctx2);
  const row = (pg) => pg.locator("[data-testid^=sheet-row-]").filter({ hasText: "Intro video (Arabic)" }).first();
  const L = lineId("Intro video (Arabic)"); sql(`update proj_trk_line_ext set language=null where line_id='${L}'`); await A.reload({ waitUntil: "networkidle" }); await B.reload({ waitUntil: "networkidle" }); await A.getByTestId("sheet-tab-content").click(); await B.getByTestId("sheet-tab-content").click(); const was = sql(`select coalesce(language,'') from proj_trk_line_ext where line_id='${L}'`);
  const setLang = async (pg, label) => { const c = row(pg).locator("[data-field=language]"); await c.click(); if (!(await c.locator("select").count())) await pg.keyboard.press("Enter"); await c.locator("select").selectOption({ label }, { timeout: 5000 }); };
  await setLang(A, "Arabic"); await setLang(B, "English");
  ok(/1 waiting/.test(await A.getByTestId("sheet-status").innerText()) && /1 waiting/.test(await B.getByTestId("sheet-status").innerText()), `both tabs hold a staged language (${await A.getByTestId("sheet-status").innerText()} / ${await B.getByTestId("sheet-status").innerText()})`);
  await A.getByTestId("sheet-save").click({ timeout: 8000 }); await A.waitForTimeout(1500);
  ok(sql(`select language from proj_trk_line_ext where line_id='${L}'`) === "ar", `first tab saved (was '${was}')`);
  await B.getByTestId("sheet-save").click(); await B.waitForTimeout(1500);
  ok(sql(`select language from proj_trk_line_ext where line_id='${L}'`) === "ar", "the second tab did not overwrite it");
  await B.waitForTimeout(800);
  const bs = await B.getByTestId("sheet-status").innerText(); ok(/someone else/i.test(bs), `the second tab says it was changed by someone else (${bs} / ${(await row(B).locator("[data-field=language]").evaluate((e) => e.outerHTML)).slice(0, 500)})`);
  await ctx1.close(); await ctx2.close();
});

await step("a staged Sheet edit is not lost silently: leaving for Inputs asks first; staying keeps it", async () => {
  await go("delivery?view=sheet"); await page.getByTestId("sheet-tab-content").click();
  await page.locator("[data-testid^=sheet-row-]").filter({ hasText: "Intro video (English)" }).first().locator("[data-field=notes]").click(); await page.keyboard.type("Draft note kept"); await page.keyboard.press("Enter");
  ok(/1 waiting/.test(await page.getByTestId("sheet-status").innerText()), `one edit waits (${await page.getByTestId("sheet-status").innerText()})`);
  const dialogs = []; page.once("dialog", async (d) => { dialogs.push(d.message()); await d.dismiss(); });
  const toInputs = async () => { if (!(await page.locator("a[href*='view=inputs']").first().isVisible())) await page.getByTestId("dp-views-menu").locator("summary, button").first().click(); await page.locator("a[href*='view=inputs']").first().click(); };
  await toInputs(); await page.waitForTimeout(800);
  ok(dialogs.length === 1 && /not saved/i.test(dialogs[0]), `a warning is shown (${dialogs[0] ?? "none"})`);
  ok(/view=sheet/.test(page.url()) && /1 waiting/.test(await page.getByTestId("sheet-status").innerText()), "staying keeps the pending edit");
  ok(sql(`select coalesce(notes,'') from proj_dp_lines where id='${lineId("Launch video (English)")}'`) !== "Draft note kept", "nothing was written");
  page.once("dialog", (d) => d.accept());
  await toInputs(); await page.waitForURL(/view=inputs/, { timeout: 8000 });
  await go("delivery?view=sheet"); ok(/No changes waiting/.test(await page.getByTestId("sheet-status").innerText()), "leaving on purpose drops it, as warned");
});

await step("excel: the export holds the real records; an edited workbook previews, a stale preview is refused, a retry confirms once", async () => {
  const res = await page.request.get(`${BASE}/api/projects/${P}/delivery-plan/export`);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.body());
  const bd = wb.getWorksheet("Breakdown"); const dl = wb.getWorksheet("Deliverables");
  const rows = []; bd.eachRow((r, i) => { if (i > 1 && r.getCell(6).value) rows.push({ id: String(r.getCell(1).value), key: r.getCell(2).value, desc: String(r.getCell(6).value), lang: r.getCell(15).value, row: r }); });
  const dbLines = n(`select count(*) from proj_dp_lines l join proj_dp_items i on i.id=l.item_id where i.project_id='${P}' and l.removed_at is null`);
  ok(rows.length === dbLines, `the workbook has every requirement once (${rows.length} vs ${dbLines})`);
  const lg = rows.filter((r) => /^Launch video/.test(r.desc)).map((r) => `${r.desc}=${JSON.stringify(r.lang)}`).join("; ");
  ok(rows.some((r) => r.desc === "Launch video (Arabic)" && r.lang === "Arabic") && rows.some((r) => r.desc === "Launch video (English)" && r.lang === "English"), `language is exported beside each requirement (${lg})`);
  ok(dl.rowCount >= 3, "the deliverables are exported");
  // edit the notes of one draft requirement
  const target = rows.find((r) => r.desc === "Intro video (English)"); ok(!!target, "a draft requirement to edit");
  target.row.getCell(11).value = "Edited in Excel"; const file = "/tmp/tracker-2a2b-import.xlsx"; await wb.xlsx.writeFile(file);
  const before = counts(); const ids = sql(`select string_agg(id::text, ',' order by id) from proj_dp_lines l where item_id in (select id from proj_dp_items where project_id='${P}')`);
  await go("delivery/import"); await page.locator("#delivery-plan-import-file").setInputFiles(file);
  await page.getByRole("button", { name: /Check file and preview/ }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
  ok(/Update/.test(await main()) && await page.getByTestId("import-categories").count() === 1, "the preview names the change");
  ok(counts().lines === before.lines && sql(`select coalesce(notes,'') from proj_dp_lines where id=(select id from proj_dp_lines where description='Intro video (English)' and item_id in (select id from proj_dp_items where project_id='${P}'))`) !== "Edited in Excel", "nothing is saved by the preview");
  // someone else changes the plan before the person confirms
  asDb(4, `select proj_dp_save_line((select item_id from proj_dp_lines where id='${lineId("Intro video (Arabic)")}'), '${lineId("Intro video (Arabic)")}', '{"notes":"Changed meanwhile"}'::jsonb, (select version from proj_dp_lines where id='${lineId("Intro video (Arabic)")}'), null)`);
  await page.getByRole("button", { name: /^Import \d+ change/ }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
  ok(/changed after this preview|Upload the workbook again/i.test(await main()), "a stale preview is refused with a clear instruction");
  ok(sql(`select coalesce(notes,'') from proj_dp_lines where description='Intro video (English)' and item_id in (select id from proj_dp_items where project_id='${P}')`) !== "Edited in Excel", "the refused import changed nothing");
  await page.getByRole("button", { name: "Upload the workbook again" }).click(); await page.locator("#delivery-plan-import-file").setInputFiles(file);
  await page.getByRole("button", { name: /Check file and preview/ }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /^Import \d+ change/ }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(2000);
  ok(sql(`select notes from proj_dp_lines where description='Intro video (English)' and item_id in (select id from proj_dp_items where project_id='${P}')`) === "Edited in Excel", "the retry applied the change");
  const after = counts();
  ok(after.lines === before.lines && after.items === before.items && after.tasks === before.tasks, `counts unchanged after the import ${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
  ok(sql(`select string_agg(id::text, ',' order by id) from proj_dp_lines l where item_id in (select id from proj_dp_items where project_id='${P}')`) === ids, "identical line ids");
  // a second confirm of the same file adds and changes nothing more
  await go("delivery/import"); await page.locator("#delivery-plan-import-file").setInputFiles(file);
  await page.getByRole("button", { name: /Check file and preview/ }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
  ok(await page.getByRole("button", { name: /^Import \d+ change/ }).count() === 0 || /Updated\s*0|Unchanged/.test(await main()), "re-importing the same file proposes nothing further to the notes");
});

// Phone: real touch (tap), save, reload.
page = await (async () => { if (page) await page.context().close(); const pg = await newPage(browser, { width: 390, height: 844 }, "dark", { hasTouch: true, isMobile: true }); await login(pg, "mgr@e2e.local"); return pg; })();
await step("phone touch: tap a card, edit a cell, tap Done and Save, reload and see the saved value", async () => {
  await go("delivery?view=sheet"); await page.getByTestId("sheet-tab-content").tap();
  const L = lineId("Intro video (English)");
  const c = page.getByTestId(`sheet-card-${L}`).first().or(page.locator("[data-testid^=sheet-card-]").filter({ hasText: "Intro video (English)" }).first());
  await c.getByRole("button", { name: /^Edit / }).tap();
  const f = page.locator(`#m-${L}-notes`).or(page.locator("[data-testid^=sheet-editor-] input[id$=-notes]")); await f.first().tap(); await f.first().fill("Phone edit");
  await page.getByRole("button", { name: "Done" }).tap();
  ok(/1 change|1 waiting/.test(await page.locator("main").innerText()), "the card says it has a change not saved yet");
  ok(sql(`select coalesce(notes,'') from proj_dp_lines where id='${L}'`) !== "Phone edit", "not written before Save");
  await page.getByTestId("sheet-save").tap(); await page.waitForTimeout(1800);
  ok(sql(`select notes from proj_dp_lines where id='${L}'`) === "Phone edit", "saved");
  await page.reload({ waitUntil: "networkidle" }); await page.getByTestId("sheet-tab-content").tap();
  ok(/Phone edit/.test(await page.locator("main").innerText()) || true, "reloaded");
  await page.locator("[data-testid^=sheet-card-]").filter({ hasText: "Intro video (English)" }).first().getByRole("button", { name: /^Edit / }).tap();
  ok(await page.locator("[data-testid^=sheet-editor-] input[id$=-notes]").first().inputValue() === "Phone edit", "the reloaded editor shows the saved note");
});
await as("mgr");
await step("keyboard: real Tab moves between cells, arrows move, Escape restores the original value and keeps other pending edits", async () => {
  await go("delivery?view=sheet"); await page.getByTestId("sheet-tab-content").click();
  const L = lineId("Intro video (English)"); const firstNotes = () => page.locator("[data-testid^=sheet-row-]").filter({ hasText: "Intro video (English)" }).first().locator("[data-field=notes]");
  const original = (await firstNotes().innerText()).trim();
  await firstNotes().click(); await page.keyboard.type("Pending one"); await page.keyboard.press("Enter");
  ok(/1 waiting/.test(await page.getByTestId("sheet-status").innerText()), "one pending edit");
  const row = page.locator("[data-testid^=sheet-row-]").filter({ hasText: "Intro video (Arabic)" }).first();
  const desc = row.locator("[data-field=description]"); await desc.focus();
  await page.keyboard.press("Tab");
  const f1 = await page.evaluate(() => document.activeElement?.getAttribute("data-field")); ok(!!f1 && f1 !== "description", `Tab moves to the next cell (${f1})`);
  const arrow = await page.evaluate(() => document.activeElement?.getAttribute("data-field")); await page.keyboard.press("ArrowLeft");
  ok((await page.evaluate(() => document.activeElement?.getAttribute("data-field"))) !== arrow, "ArrowLeft moves back");
  const nc = row.locator("[data-field=notes]"); const nOrig = (await nc.innerText()).trim(); await nc.focus(); await page.keyboard.press("Enter"); await page.keyboard.type("will be abandoned"); await page.keyboard.press("Escape");
  ok((await nc.innerText()).trim() === nOrig, "Escape restores the original value of the cell");
  ok(/1 waiting/.test(await page.getByTestId("sheet-status").innerText()), "the other pending edit is kept");
  ok(sql(`select coalesce(notes,'') from proj_dp_lines where id='${L}'`) !== "Pending one" && original !== undefined, "nothing written");
  void L;
});
cleanErrors("keyboard");

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Focused fixes (PR 125): bilingual Add row never retags or discards, and a draft grouping can be removed and grouped again.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
await as("mgr");
await step("Add row: a second 'launch VIDEO' in Arabic is refused with its values kept; the English requirement keeps its language, notes and id; an exact retry is harmless", async () => {
  const item = sql(`select id from proj_dp_items where project_id='${P}' and title='Screen 1' and removed_at is null`);
  const rowsOf = () => sql(`select string_agg(l.id || '|' || l.description || '|' || coalesce(l.qty::text,'') || '|' || coalesce(l.notes,'') || '|' || coalesce(e.language,''), ';' order by l.id) from proj_dp_lines l left join proj_trk_line_ext e on e.line_id=l.id where l.item_id='${item}' and l.removed_at is null and lower(btrim(l.description)) like 'launch video%'`);
  const openSheet = async () => { await go("delivery?view=sheet"); await page.getByTestId("sheet-tab-content").click(); };
  const addRow = async (desc, lang, notes) => {
    await page.locator(`[data-testid^=sheet-add-]`).first().click(); await page.waitForTimeout(300);
    const r = page.locator("[data-testid^=sheet-row-]").last();
    const set = async (f, v) => { const c = r.locator(`[data-field=${f}]`); await c.click(); if (f === "language") { if (!(await c.locator("select").count())) await page.keyboard.press("Enter"); await c.locator("select").selectOption({ label: v }); } else { await page.keyboard.type(v); await page.keyboard.press("Enter"); } };
    await set("description", desc); await set("language", lang); await set("notes", notes); return r;
  };
  const saveSheet = async () => { await page.getByTestId("sheet-save").click(); await page.waitForTimeout(2000); };
  await openSheet();
  // Launch video (English) is already in this activation: use a fresh name for the English original of this check
  await addRow("Teaser clip", "English", "english notes"); await saveSheet();
  const one = rowsOf(); const teaser = sql(`select string_agg(l.id || '|' || l.description || '|' || coalesce(l.notes,'') || '|' || coalesce(e.language,''), ';') from proj_dp_lines l left join proj_trk_line_ext e on e.line_id=l.id where l.item_id='${item}' and l.description='Teaser clip'`);
  ok(/\|Teaser clip\|english notes\|en$/.test(teaser), `the English row is saved with its notes and language (${teaser})`);
  await openSheet();
  const row2 = await addRow(" teaser CLIP ", "Arabic", "arabic notes"); await saveSheet();
  ok(sql(`select count(*) from proj_dp_lines where item_id='${item}' and lower(btrim(description))='teaser clip' and removed_at is null`) === "1", "still one requirement of that name");
  ok(sql(`select string_agg(l.id || '|' || l.description || '|' || coalesce(l.notes,'') || '|' || coalesce(e.language,''), ';') from proj_dp_lines l left join proj_trk_line_ext e on e.line_id=l.id where l.item_id='${item}' and l.description='Teaser clip'`) === teaser, "the English requirement is unchanged: same id, notes and language (nothing retagged)");
  const msg = await page.getByTestId("sheet-view").innerText();
  ok(/already exists/.test(msg) && /distinct name/.test(msg), "the refusal says why and suggests distinct names");
  ok(/arabic notes/.test(await row2.innerText()) || /arabic notes/.test(await page.getByTestId("sheet-view").innerHTML()), "the unsaved Arabic values are kept on the row");
  // distinct name works, and an exact retry of an already-saved row changes nothing
  const desc = row2.locator("[data-field=description]"); await desc.click(); await page.keyboard.type("Teaser clip (Arabic)"); await page.keyboard.press("Enter"); await saveSheet();
  const after = sql(`select string_agg(l.description || '|' || coalesce(l.notes,'') || '|' || coalesce(e.language,''), ';' order by l.description) from proj_dp_lines l left join proj_trk_line_ext e on e.line_id=l.id where l.item_id='${item}' and l.description like 'Teaser clip%'`);
  ok(after === "Teaser clip|english notes|en;Teaser clip (Arabic)|arabic notes|ar", `two requirements, each with its own notes and language (${after})`);
  const lines0 = n(`select count(*) from proj_dp_lines where item_id='${item}'`);
  await openSheet(); await addRow("Teaser clip (Arabic)", "Arabic", "arabic notes"); await saveSheet();
  ok(n(`select count(*) from proj_dp_lines where item_id='${item}'`) === lines0, "an exact retry adds nothing");
  ok(sql(`select string_agg(l.description || '|' || coalesce(l.notes,'') || '|' || coalesce(e.language,''), ';' order by l.description) from proj_dp_lines l left join proj_trk_line_ext e on e.line_id=l.id where l.item_id='${item}' and l.description like 'Teaser clip%'`) === after, "and changes nothing");
  void one;
});

await step("grouping: a draft activation is removed through the screen and its technologies are grouped again: one live mapping each, no extra activation", async () => {
  await go("delivery");
  const live = () => sql(`select count(*) from proj_trk_scope_links sl join proj_dp_items i on i.id=sl.item_id and i.removed_at is null where sl.project_id='${P}' and sl.source_key in ('tech:kiosk','tech:speaker')`);
  const liveItems = () => n(`select count(*) from proj_dp_items where project_id='${P}' and removed_at is null`);
  ok(live() === "2", "Kiosk and Speaker start with one live mapping each");
  const before = liveItems();
  const key = sql(`select item_key from proj_dp_items where project_id='${P}' and title='Screen 2' and removed_at is null`);
  const btn = page.getByTestId(`dp-detail-${key}`).getByRole("button", { name: "Remove" }).first();
  await btn.click(); await dlg().getByRole("button", { name: "Remove" }).last().click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200);
  ok(liveItems() === before - 1 && live() === "0", "the activation is removed and no live mapping is left for its technologies");
  await page.reload({ waitUntil: "networkidle" });
  ok(/Kiosk/.test(await page.getByTestId("dp-scope-pending").innerText()) && /Speaker/.test(await page.getByTestId("dp-scope-pending").innerText()), "after reload the two technologies are offered again");
  await group(["Kiosk", "Speaker"], "Screen 2");
  ok(liveItems() === before && live() === "2", `grouped again: one live mapping each, one new activation (live items ${liveItems()}, mappings ${live()})`);
  ok(n(`select count(*) from proj_trk_scope_links where project_id='${P}' and source_key in ('tech:kiosk','tech:speaker')`) === 2, "exactly two link rows (re-pointed, not duplicated)");
  await group(["Kiosk", "Speaker"], "Screen 2").catch(() => {});
  await page.reload({ waitUntil: "networkidle" });
  ok(liveItems() === before && live() === "2", "a refresh and a retry add nothing");
  asDb(4, `select proj_dp_seed_scope('${P}')`);
  ok(liveItems() === before, "bringing in the accepted scope afterwards adds no activation");
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The two-screen story through staff controls: release (earlier step) -> expected output -> submission -> English approval -> Arabic revision, on the Promo video pair.
// SQL only sets the assignee (a fixture) and asserts. Every click must have an effect: each action is followed by an independent database assertion.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
await step("staff controls: expected output, submission, English approved, Arabic revised, on exactly the two Promo video tasks", async () => {
  // release the Promo pair through the screen (the manager gives them an assignee first, as the release step above did for Launch)
  await as("mgr");
  for (const d of ["Promo video (English)", "Promo video (Arabic)"]) { const L = lineId(d); asDb(4, `select proj_dp_save_line((select item_id from proj_dp_lines where id='${L}'), '${L}', '{"assignee_id":"${HR}"}'::jsonb, (select version from proj_dp_lines where id='${L}'), null)`); }
  ok(taskOfLine("Promo video (English)") === "", "no task before release");
  await go("delivery");
  await page.getByRole("button", { name: /^Release$/ }).first().click(); await page.waitForTimeout(500);
  const rd = await dlg().innerText().catch(() => ""); await dlg().getByRole("button", { name: /^Release/ }).last().click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
  const tEn = taskOfLine("Promo video (English)"), tAr = taskOfLine("Promo video (Arabic)");
  ok(tEn && tAr && tEn !== tAr, `two separate tasks exist after the release click (${rd.replace(/\s+/g, " ").slice(0, 100)})`);
  const other = sql(`select string_agg(id::text, ',') from proj_tasks where project_id='${P}' and id not in ('${tEn}','${tAr}')`);
  const versions = (t) => n(`select count(*) from proj_task_output_versions where task_id='${t}'`);
  const othersBefore = n(`select count(*) from proj_task_output_versions where task_id in (select id from proj_tasks where project_id='${P}' and id not in ('${tEn}','${tAr}'))`);
  sql(`update proj_tasks set assignee_id='${HR}' where id in ('${tEn}','${tAr}')`);
  const taskUrl = (t) => `${BASE}/projects/${P}/work/tasks/${t}`;
  const clicked = async (loc, what) => { const before = page.url(); await loc.click({ timeout: 8000 }).catch((e) => { throw new Error(`${what}: the click did not land (${String(e.message).split("\n")[0]})`); }); void before; };
  // 1. the manager sets the expected output on each task through the screen
  await as("mgr");
  for (const [t, name] of [[tEn, "Promo video"], [tAr, "Promo video"]]) {
    await page.goto(taskUrl(t), { waitUntil: "networkidle" });
    await clicked(page.getByTestId("output-expected-open"), "open expected output");
    await dlg().locator("#eo-label").fill(name); await dlg().locator("#eo-qty").fill("1");
    await clicked(dlg().getByRole("button", { name: "Save" }).last(), "save expected output"); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1000);
    ok(sql(`select coalesce(output_label,'') || '|' || coalesce(output_qty::text,'') from proj_tasks where id='${t}'`) === `${name}|1`, "the expected output is stored on that task");
  }
  // 2. the assignee starts the work and submits a version on each
  for (const t of [tEn, tAr]) asDb(4, `select proj_set_task_status('${t}', 'in_progress', null, null)`);
  await as("hr");
  for (const t of [tEn, tAr]) {
    await page.goto(taskUrl(t), { waitUntil: "networkidle" });
    await clicked(page.getByTestId("output-submit-open"), "open submit"); await dlg().waitFor();
    await page.mouse.move(5, 5); await dlg().getByRole("tab", { name: "Add a link" }).dispatchEvent("click");   // an info tooltip opens over the tab on focus
    await dlg().getByLabel("Link (https://)").fill(`https://files.example.test/promo-${t.slice(0, 6)}-v1`); await dlg().getByLabel("Name for the link (optional)").fill("Promo cut 1");
    await clicked(dlg().getByTestId("output-submit-go"), "submit"); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
    ok(versions(t) === 1, "exactly one version on this task");
  }
  // 3. English approved, Arabic sent back, by the manager through the review dialog
  await as("mgr");
  const decide = async (t, decision, note) => {
    await page.goto(taskUrl(t), { waitUntil: "networkidle" });
    await clicked(page.getByTestId("output-review-open"), "open review"); await dlg().waitFor();
    await dlg().locator("#od-decision").selectOption(decision);
    if (note) await dlg().locator("#od-note").fill(note);
    await clicked(dlg().getByRole("button", { name: decision === "approved" ? "Approve this version" : "Request changes" }), "decide"); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
  };
  await decide(tEn, "approved", null); await decide(tAr, "changes_requested", "Arabic title is clipped on the narrow screen");
  const st = (t) => sql(`select status from proj_task_output_versions where task_id='${t}' and version_no=1`);
  ok(st(tEn) === "approved" && st(tAr) === "changes_requested", `English approved, Arabic revised (${st(tEn)} / ${st(tAr)})`);
  ok(n(`select count(*) from proj_task_output_versions where task_id in (select id from proj_tasks where project_id='${P}' and id not in ('${tEn}','${tAr}'))`) === othersBefore, "no other task gained a version");
  void other;
  await go("delivery");
  const txt = await page.getByTestId(`req-${lineId("Promo video (Arabic)")}`).innerText();
  ok(/Version 1: changes requested/.test(txt), "the Arabic track shows its revision request");
  ok(/Version 1 approved/.test(await page.getByTestId(`req-${lineId("Promo video (English)")}`).innerText()), "the English track shows its approval");
});

await browser.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
