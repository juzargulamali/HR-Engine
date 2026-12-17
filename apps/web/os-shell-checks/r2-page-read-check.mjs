// Lightweight page-read check (LOCAL stack, fictional data): database transactions per warm load of the payroll run page and /assets
// with a small and a large matched data set. A per-row query would make the large count grow with the rows.
import { chromium, newPage, login, psql, BASE } from "./lib.mjs";
const browser = await chromium.launch(); const page = await newPage(browser, { width: 1366, height: 900 }, "light");
await login(page, "fin1@e2e.local");
const xc = () => Number(psql("select xact_commit from pg_stat_database where datname=current_database()"));
async function reads(url) {
  await page.goto(url); await page.waitForLoadState("networkidle"); await page.waitForTimeout(800); // cold, then warm
  const a = xc(); const t0 = Date.now(); await page.goto(url); await page.waitForLoadState("networkidle"); const ms = Date.now() - t0;
  await page.waitForTimeout(1200); const b = xc();
  // idle (polling) check: the two measuring queries themselves commit, so up to 2 is the floor
  const i0 = xc(); await page.waitForTimeout(6000); const i1 = xc();
  return { tx: b - a - 2, ms, idle: i1 - i0 };
}
await page.goto(`${BASE}/payroll`); await page.waitForLoadState("networkidle");
await page.locator("#periodMonth").fill("3"); await page.locator("#periodYear").fill("2042");
await page.getByRole("button", { name: /generate lines/i }).click(); await page.waitForURL(/\/payroll\/[0-9a-f-]{36}/, { timeout: 20000 });
const run = page.url().split("/").pop();
const cnt = () => psql(`select count(*) from payroll_export_lines where run_id='${run}'`);
console.log("run", run ? "found" : "none (create a draft first)");
const small = await reads(`${BASE}/payroll/${run}`); const nSmall = cnt();
const sa = await reads(`${BASE}/assets`);
psql(`insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) select '${run}', employee_id, 'bonus', 'PERF FIXTURE '||g, 1, currency, true from payroll_export_lines, generate_series(1,40) g where run_id='${run}' limit 120`);
const nBig = cnt();
const big = await reads(`${BASE}/payroll/${run}`);
console.log(`payroll run page: ${nSmall} lines -> ${small.tx} transactions (${small.ms} ms); ${nBig} lines -> ${big.tx} transactions (${big.ms} ms); idle 6s: ${small.idle}/${big.idle}`);
console.log(`assets page: ${sa.tx} transactions (${sa.ms} ms); idle 6s: ${sa.idle}`);
console.log(big.tx <= small.tx + 2 ? "PASS read count does not grow with rows" : "FAIL read count grows with rows");
// The idle window can catch the app shell's periodic Chat unread refresh (one burst about every 30 s on EVERY page, /leave included); compare with an untouched page before reading a burst as page polling.
console.log("INFO idle reads in a 6 s window (a shell burst is not page polling):", small.idle, big.idle, sa.idle);
await browser.close();
