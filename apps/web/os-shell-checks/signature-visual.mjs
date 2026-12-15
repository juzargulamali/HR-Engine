// ENGINIOUS Signature (Phase 1B) visual capture and measurement. LOCAL STACK ONLY, read-only: signs in, opens pages, takes screenshots and measurements.
// Needs the isolated stack and `seed/project-tracker.sh`. Not part of CI and not part of the application bundle.
//   LABEL=baseline|after  SHOTS_DIR=/path  PAGES=tracker,myday,...  node os-shell-checks/signature-visual.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const LABEL = process.env.LABEL ?? "after";
const OUT = process.env.SHOTS_DIR ?? "/tmp/signature-shots";
mkdirSync(OUT, { recursive: true });
const VIEWPORTS = [[360, 800], [390, 844], [768, 1024], [1024, 768], [1101, 800], [1152, 800], [1280, 800], [1366, 900], [1440, 900], [1536, 960], [1920, 1080], [2560, 1440]];
const only = process.env.VIEWPORTS ? process.env.VIEWPORTS.split(",").map((s) => s.split("x").map(Number)) : VIEWPORTS;
const THEMES = (process.env.THEMES ?? "dark,light").split(",");
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage Expo%' limit 1");
const KIOSK = psql("select id from proj_projects where name like 'Fictional Mall Kiosks%' limit 1");
const PAGES = {
  tracker: ["mgr", `/projects/${EXPO}/delivery`],
  "tracker-empty": ["mgr", `/projects/${KIOSK}/delivery`],
  myday: ["mgr", "/"],
  projects: ["mgr", "/projects"],
  sales: ["ceo", "/sales"],
  inventory: ["ceo", "/inventory"],
  employees: ["ceo", "/employees"],
  approvals: ["ceo", "/approvals"],
  alerts: ["ceo", "/alerts"],
  operations: ["ceo", "/operations"],
  finance: ["ceo", "/finance/project-budgets"],
  access: ["ceo", "/people-access"],
  admin: ["ceo", "/admin/companies"],
  login: [null, "/login"],
};
const want = (process.env.PAGES ?? "tracker,tracker-empty,myday,projects,sales,inventory,employees,approvals,alerts,operations,finance,access,admin,login").split(",");
const browser = await chromium.launch();
const results = [];
for (const theme of THEMES) for (const [w, h] of only) {
  let lastUser = "__none__", page = null;
  for (const name of want) {
    const [user, path] = PAGES[name]; if (!path) continue;
    if (user !== lastUser) { if (page) await page.context().close(); page = await newPage(browser, { width: w, height: h }, theme); if (user) await login(page, `${user}@e2e.local`); lastUser = user; }
    await page.setViewportSize({ width: w, height: h });
    try { await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); } catch (e) { results.push({ name, theme, w, h, error: String(e.message).slice(0, 120) }); continue; }
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const de = document.documentElement;
      let small = 0; const smalls = new Map();
      for (const el of document.querySelectorAll("body *")) {
        if (!el.childNodes.length) continue; let own = false; for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) own = true; if (!own) continue;
        const cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden") continue; const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
        if (el.closest(".sr-only,[class*='sr-only']")) continue;
        const fs = parseFloat(cs.fontSize); if (fs < 12) { small++; const k = fs.toFixed(1); smalls.set(k, (smalls.get(k) ?? 0) + 1); }
      }
      const rows = [...document.querySelectorAll('[data-testid^="dp-activation-"]')].slice(0, 12).map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.bottom]; });
      return { pageOverflowX: de.scrollWidth - de.clientWidth, htmlFont: getComputedStyle(de).fontSize, under12: small, under12Sizes: Object.fromEntries(smalls), rowsFullyVisible: rows.filter(([t, b]) => t >= 0 && b <= innerHeight).length, firstRowBottom: rows[0] ? Math.round(rows[0][1]) : null, firstRowTop: rows[0] ? Math.round(rows[0][0]) : null };
    });
    const file = `${OUT}/${LABEL}-${name}-${theme}-${w}x${h}.png`;
    await page.screenshot({ path: file });
    results.push({ name, theme, w, h, ...m, consoleErrors: page.errors.length });
    page.errors.length = 0;
  }
  if (page) await page.context().close();
}
await browser.close();
writeFileSync(`${OUT}/${LABEL}-metrics.json`, JSON.stringify(results, null, 1));
const bad = results.filter((r) => r.error || r.pageOverflowX > 1);
console.log(`${results.length} captures, ${bad.length} with page overflow or error`);
for (const r of bad.slice(0, 20)) console.log(" ", r.name, r.theme, `${r.w}x${r.h}`, r.error ?? `overflowX ${r.pageOverflowX}`);
