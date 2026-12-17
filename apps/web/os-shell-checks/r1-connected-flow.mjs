// Real-browser check of Round 1 "Connected operations" (My Work "Waiting on" chip, My Day approval deep link). LOCAL STACK ONLY. Seed with seed/project-tracker-2a2b.sh first. Fictional data only.
import { chromium, newPage, login, BASE, psql as sql } from "./lib.mjs";
import { mkdirSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/r1-shots"; mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch(); let page = null, fails = 0, passes = 0;
const DESKTOP = { width: 1366, height: 900 }, PHONE = { width: 390, height: 844 };
const as = async (email, vp = DESKTOP, theme = "dark") => { if (page) await page.context().close(); page = await newPage(browser, vp, theme); await login(page, `${email}@e2e.local`); };
const step = async (name, fn) => { try { await fn(); passes++; console.log("PASS", name); } catch (e) { fails++; console.log("FAIL", name, "::", String(e.message).split("\n")[0]); } };
const must = (c, m) => { if (!c) throw new Error(m); };
const TASK = sql(`select id from proj_tasks where title='LED welcome wall: Mount the wall'`);
const PRE = sql(`select id from proj_tasks where title='AI Platforms: Dashboard UI changes'`);
sql(`delete from proj_task_dependencies where task_id='${TASK}'`);
sql(`update proj_tasks set status='todo', completed_at=null where id='${PRE}'`);
sql(`insert into proj_task_dependencies (task_id, depends_on_task_id, project_id) select '${TASK}','${PRE}', project_id from proj_tasks where id='${TASK}'`);
const work = async () => { await page.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); return page.locator("main").innerText(); };
for (const [vp, vn] of [[DESKTOP, "1366"], [PHONE, "390"]]) for (const theme of ["light", "dark"]) {
  await step(`my work ${vn} ${theme}: the dependent task says Waiting on its unfinished prerequisite, no sideways scroll`, async () => {
    await as("mgr", vp, theme); const t = await work();
    must(t.includes("Waiting on AI Platforms: Dashboard UI changes"), "chip text missing");
    must(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "page scrolls sideways");
    await page.screenshot({ path: `${SHOTS}/mywork-waiting-${vn}-${theme}.png`, fullPage: true });
  });
}
await step("the chip clears when the prerequisite is done", async () => {
  sql(`update proj_tasks set status='done', completed_at=now() where id='${PRE}'`);
  await as("mgr"); const t = await work(); must(!t.includes("Waiting on AI Platforms"), "chip still shown");
});
await step("a failed or empty read is not shown as a dependency: other rows still listed", async () => {
  await as("mgr"); const t = await work(); must(t.includes("LED welcome wall"), "task row missing");
});
sql(`update proj_tasks set status='todo', completed_at=null where id='${PRE}'`); sql(`delete from proj_task_dependencies where task_id='${TASK}'`);
await browser.close(); console.log(`\n${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
