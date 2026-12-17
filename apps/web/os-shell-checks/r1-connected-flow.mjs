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
const SAVED = sql(`select status from proj_tasks where id='${PRE}'`);
const restore = () => { try { sql(`grant select on proj_task_dependencies to authenticated`); } catch {} sql(`delete from proj_task_dependencies where task_id='${TASK}'`); sql(`update proj_tasks set status='${SAVED}', completed_at=null where id='${PRE}'`); };
process.on("exit", () => { try { restore(); } catch {} });
restore();
sql(`insert into proj_task_dependencies (task_id, depends_on_task_id, project_id) select '${TASK}','${PRE}', project_id from proj_tasks where id='${TASK}'`);
const work = async () => { await page.goto(`${BASE}/projects/work`, { waitUntil: "networkidle" }); return page.locator("main").innerText(); };
const rowOf = (title) => page.locator("main").locator(`text=${title}`).first().locator("xpath=ancestor::*[self::tr or self::li or self::article][1]");
try {
for (const [vp, vn] of [[DESKTOP, "1366"], [PHONE, "390"]]) for (const theme of ["light", "dark"]) {
  await step(`my work ${vn} ${theme}: Waiting on appears on the dependent task only, no sideways scroll`, async () => {
    await as("mgr", vp, theme); const t = await work();
    must(t.includes("Waiting on AI Platforms: Dashboard UI changes"), "chip text missing");
    const row = await rowOf("LED welcome wall: Mount the wall").innerText();
    must(row.includes("Waiting on AI Platforms"), "chip is not on the dependent task's row");
    must(!(await rowOf("Wall displays").innerText().catch(() => "")).includes("Waiting on"), "chip on an unrelated task");
    must(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "page scrolls sideways");
    await page.screenshot({ path: `${SHOTS}/mywork-waiting-${vn}-${theme}.png`, fullPage: true });
  });
}
await step("EN/AR tags sit on the right tasks (hr, 1366)", async () => {
  await as("hr"); await work();
  const en = await rowOf("Promo video (English)").innerText(), ar = await rowOf("Promo video (Arabic)").innerText();
  must(/\bEN\b/.test(en) && !/\bAR\b/.test(en), `English row tags wrong: ${en.replace(/\n/g, " | ")}`);
  must(/\bAR\b/.test(ar) && !/\bEN\b/.test(ar), `Arabic row tags wrong: ${ar.replace(/\n/g, " | ")}`);
  await page.screenshot({ path: `${SHOTS}/mywork-language-1366-dark.png`, fullPage: true });
});
await step("the chip clears when the prerequisite is cancelled", async () => {
  sql(`update proj_tasks set status='cancelled' where id='${PRE}'`);
  await as("mgr"); const t = await work(); must(!t.includes("Waiting on AI Platforms"), "chip still shown after cancel"); must(t.includes("LED welcome wall"), "task row missing");
});
await step("the chip clears when the prerequisite is done", async () => {
  sql(`update proj_tasks set status='done', completed_at=now() where id='${PRE}'`);
  await as("mgr"); const t = await work(); must(!t.includes("Waiting on AI Platforms"), "chip still shown after done");
  sql(`update proj_tasks set status='todo', completed_at=null where id='${PRE}'`);
});
await step("EMPTY SUCCESS is not a failure: a task with no dependencies shows no chip and no warning", async () => {
  sql(`delete from proj_task_dependencies where task_id='${TASK}'`);
  await as("mgr"); const t = await work(); must(!t.includes("Waiting on"), "chip with no dependency"); must(!/dependencies could not be loaded/i.test(t), "warning on a healthy empty read"); must(t.includes("LED welcome wall"), "task row missing");
  sql(`insert into proj_task_dependencies (task_id, depends_on_task_id, project_id) select '${TASK}','${PRE}', project_id from proj_tasks where id='${TASK}'`);
});
await step("a FAILED dependency read shows the warning, no chip, and the task rows survive", async () => {
  sql(`revoke select on proj_task_dependencies from authenticated`);
  try { await as("mgr"); const t = await work(); must(/dependencies could not be loaded/i.test(t), "no warning shown"); must(!t.includes("Waiting on AI Platforms"), "chip shown from a failed read"); must(t.includes("LED welcome wall"), "task row lost"); await page.screenshot({ path: `${SHOTS}/mywork-dependency-failed-1366-dark.png`, fullPage: true }); }
  finally { sql(`grant select on proj_task_dependencies to authenticated`); }
});
} finally { restore(); await browser.close(); }
console.log(`\n${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
