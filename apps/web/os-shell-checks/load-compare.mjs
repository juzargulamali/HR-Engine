// Before/after load comparison for My Day, the Project Tracker and a dense list (Sales enquiries table). LOCAL STACK ONLY, read-only, fictional data.
// Each page is loaded cold (new context, empty cache) RUNS times; reports request count, JS and CSS transfer (encoded bytes), document bytes, and median DOMContentLoaded and load.
//   LABEL=before RUNS=3 OUT=/path/load-before.json node os-shell-checks/load-compare.mjs
import { writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const LABEL = process.env.LABEL ?? "run", RUNS = +(process.env.RUNS ?? 3), OUT = process.env.OUT;
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage Expo%' limit 1");
const PAGES = [["my-day", "mgr", "/"], ["tracker", "mgr", `/projects/${EXPO}/delivery`], ["dense-list (enquiries table)", "ceo", "/sales/opportunities?status=all"]];
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const browser = await chromium.launch(); const out = { label: LABEL, base: BASE, runs: RUNS, viewport: "1366x900", pages: [] };
for (const [name, user, path] of PAGES) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    const page = await newPage(browser, { width: 1366, height: 900 }, "light"); await login(page, `${user}@e2e.local`);
    const reqs = []; page.on("response", async (r) => { try { const h = r.headers(); const len = +(h["content-length"] ?? 0) || (await r.body().then((b) => b.length).catch(() => 0)); reqs.push({ type: r.request().resourceType(), url: r.url(), bytes: len, status: r.status() }); } catch {} });
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
    const t = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) }; });
    const sum = (ty) => reqs.filter((r) => r.type === ty).reduce((a, r) => a + r.bytes, 0);
    runs.push({ requests: reqs.length, api: reqs.filter((r) => /\/rest\/v1\//.test(r.url)).length, js: sum("script"), css: sum("stylesheet"), doc: sum("document"), ...t });
    await page.context().close();
  }
  out.pages.push({ name, path, medianRequests: median(runs.map((r) => r.requests)), medianApiCalls: median(runs.map((r) => r.api)), medianJsBytes: median(runs.map((r) => r.js)), medianCssBytes: median(runs.map((r) => r.css)), medianDocBytes: median(runs.map((r) => r.doc)), medianDomContentLoadedMs: median(runs.map((r) => r.dcl)), medianLoadMs: median(runs.map((r) => r.load)), runs });
}
await browser.close();
if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 1));
for (const p of out.pages) console.log(`${LABEL} ${p.name}: requests ${p.medianRequests} (api ${p.medianApiCalls}), JS ${p.medianJsBytes}B, CSS ${p.medianCssBytes}B, doc ${p.medianDocBytes}B, DCL ${p.medianDomContentLoadedMs}ms, load ${p.medianLoadMs}ms`);
