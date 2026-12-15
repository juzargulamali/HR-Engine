// Targeted RENDERED contrast audit for the Signature project header, tabs, strip, toolbar and sidebar. LOCAL STACK ONLY.
// For every visible text node it reads the computed text colour, hides all text, screenshots the page and samples the real
// pixels behind the text box (so gradients and artwork count), then reports the worst WCAG ratio. Exits 1 on any failure.
// Env: WIDTHS="360,390,639,640,768,1366"  THEMES="light,dark"  RESULTS_JSON=path
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const { PNG } = createRequire(import.meta.url)("pngjs");
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage%' limit 1");
if (!EXPO) { console.error("FAIL: tracker fixtures missing (seed/project-tracker.sh)"); process.exit(1); }
const WIDTHS = (process.env.WIDTHS ?? "360,390,639,640,768,1024,1366").split(",").map(Number);
const THEMES = (process.env.THEMES ?? "light,dark").split(",");
const SCOPES = "header.os-band, .os-band, .os-tk-strip, [data-testid='plan-summary'], .os-tk-toolbar, .os-nav-link[aria-current], nav.os-tabs";
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const blend = (fg, a, bg) => fg.map((c, i) => Math.round(c * a + bg[i] * (1 - a)));
const results = []; let failed = 0;
const browser = await chromium.launch();
for (const theme of THEMES) for (const w of WIDTHS) {
  const p = await newPage(browser, { width: w, height: 900 }, theme); await login(p, "mgr@e2e.local");
  const tag = `${theme} ${w}px`;
  for (const [name, path, open] of [["tracker", `/projects/${EXPO}/delivery`, false], ["tracker, details open", `/projects/${EXPO}/delivery`, true], ["work tab", `/projects/${EXPO}/work`, false]]) {
    await p.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); await p.waitForTimeout(500);
    if (!(await p.locator("header.os-band").count())) { results.push({ tag, name, status: "FAIL", why: "project header did not render" }); failed++; console.log(`FAIL  ${tag} ${name}: project header did not render`); continue; }
    if (open) { const t = p.getByTestId("project-details-toggle"); if (!(await t.isVisible())) continue; await t.click(); await p.waitForTimeout(300); }
    const items = await p.evaluate((scopes) => {
      const out = []; const seen = new Set();
      for (const root of document.querySelectorAll(scopes)) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n; (n = walker.nextNode());) {
          const t = n.textContent.trim(); const el = n.parentElement; if (!t || !el || seen.has(n)) continue; seen.add(n);
          if (el.closest("[inert],[hidden],.sr-only,details:not([open])") || el.closest("[aria-hidden='true']")) continue;
          const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none") continue;
          const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
          if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue; // only what is on screen
          const m = cs.color.match(/[\d.]+/g).map(Number); let op = 1; for (let e = el; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity);
          out.push({ cls: (el.className?.toString?.() || el.tagName).slice(0, 80) + " < " + (el.parentElement?.className?.toString?.() || "").slice(0, 60), text: t.slice(0, 40), x: r.left, y: r.top, w: r.width, h: r.height, rgb: m.slice(0, 3), a: (m[3] ?? 1) * op, size: parseFloat(cs.fontSize), weight: +cs.fontWeight });
        }
      }
      return out;
    }, SCOPES);
    await p.addStyleTag({ content: "*,*::before,*::after{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important} svg{visibility:hidden!important}" });
    const png = PNG.sync.read(await p.screenshot({ fullPage: false })); const worst = [];
    for (const it of items) {
      let min = 99; let bgAt = null; let fgAt = null;
      for (let gx = 0; gx <= 4; gx++) for (let gy = 0; gy <= 2; gy++) {
        const x = Math.min(png.width - 1, Math.max(0, Math.round(it.x + (it.w * gx) / 4))), y = Math.min(png.height - 1, Math.max(0, Math.round(it.y + (it.h * (gy + 0.5)) / 3)));
        const i = (png.width * y + x) * 4; const bg = [png.data[i], png.data[i + 1], png.data[i + 2]];
        const fg = blend(it.rgb, it.a, bg); const r = ratio(fg, bg); if (r < min) { min = r; bgAt = bg; fgAt = fg; }
      }
      const large = it.size >= 24 || (it.size >= 18.66 && it.weight >= 700); const need = large ? 3 : 4.5;
      worst.push({ bg: bgAt, fg: fgAt, cls: it.cls, text: it.text, ratio: +min.toFixed(2), need, size: +it.size.toFixed(1), pass: min >= need });
    }
    const bad = worst.filter((x) => !x.pass); const lowest = worst.reduce((m, x) => Math.min(m, x.ratio), 99);
    const status = !items.length ? "FAIL" : bad.length ? "FAIL" : "PASS"; if (status === "FAIL") failed++;
    results.push({ tag, name, status, samples: items.length, lowest, failures: bad });
    console.log(`${status}  ${tag} ${name}: ${items.length} text runs, lowest ${lowest}:1${!items.length ? " (no text found: the page did not load as expected)" : ""}${bad.length ? "\n      " + bad.slice(0, 8).map((x) => `"${x.text}" ${x.ratio}:1 (needs ${x.need}) [${x.cls}] fg=${x.fg} bg=${x.bg}`).join("\n      ") : ""}`);
  }
  await p.context().close();
}
await browser.close();
if (process.env.RESULTS_JSON) writeFileSync(process.env.RESULTS_JSON, JSON.stringify({ total: results.length, failed, results }, null, 1));
console.log(`\n${results.length - failed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
