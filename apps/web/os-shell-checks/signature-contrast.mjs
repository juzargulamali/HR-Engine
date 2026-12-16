// Targeted RENDERED contrast audit for the Signature project header, tabs, priority strip, toolbar and sidebar. LOCAL STACK ONLY (fictional data).
// For every visible text run it reads the computed colour, hides all text, screenshots the page and samples the real pixels behind the text box (so gradients and artwork count),
// then reports the worst WCAG ratio per COMPONENT. Each required component must receive samples: a component with zero samples FAILS (it is never a silent pass).
// States: critical (blocker), warning (activations need requirements), history (completed project: run last, it completes the Expo project and cancels its open requirements: reseed after).
// Env: WIDTHS="360,390,639,640,768,1024,1366"  THEMES="light,dark"  WITH_COMPLETED=0 to skip the history state  RESULTS_JSON=path
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const { PNG } = createRequire(import.meta.url)("pngjs");
const id = (like) => psql(`select id from proj_projects where name like '${like}%' limit 1`);
const EXPO = id("Fictional Heritage"), KIOSK = id("Fictional Mall Kiosks");
if (!EXPO || !KIOSK) { console.error("FAIL: tracker fixtures missing (seed/project-tracker.sh)"); process.exit(1); }
const WIDTHS = (process.env.WIDTHS ?? "360,390,639,640,768,1024,1366").split(",").map(Number);
const THEMES = (process.env.THEMES ?? "light,dark").split(",");
// component -> selector, and when it must have samples (phone = under 640, side = the sidebar is on screen from 1024)
const COMPONENTS = [
  ["details-control", "[data-testid=project-details-toggle]", (w) => w < 640],
  ["header-tabs", ".os-band .os-tabs", () => true],
  ["header", ".os-band .os-band-inner", () => true],
  ["strip", "[data-testid=plan-summary] summary", () => true],
  ["strip-breakdown", "[data-testid=plan-summary] details > div", (w, s) => s.opensStrip && !s.scrollTo],
  ["toolbar", ".os-tk-toolbar", (w, s) => !s.opensStrip || !!s.scrollTo], // with the breakdown open the toolbar may be below the fold: it is then audited in a second pass scrolled into view, where it is required
  ["sidebar-parent-active", "aside a[data-active=true]", (w) => w >= 1024],
  ["sidebar-child-active", "aside a[aria-current=page]:not([data-active=true])", (w) => w >= 1024],
];
const SCOPE = COMPONENTS.map((c) => c[1]).join(", ");
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const blend = (fg, a, bg) => fg.map((c, i) => Math.round(c * a + bg[i] * (1 - a)));
const results = []; let failed = 0;
const browser = await chromium.launch();

async function audit(p, tag, name, st) {
  if (st.scrollTo) await p.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: "center" }), st.scrollTo);
  // wait until the page has stopped moving (focus can scroll the page), so the text positions measured now are where the pixels are when the screenshot is taken
  for (let i = 0, last = -1, same = 0; i < 40 && same < 3; i++) { const y = await p.evaluate(() => Math.round(scrollY * 10) + ":" + Math.round(document.documentElement.scrollHeight)); same = y === last ? same + 1 : 0; last = y; await p.waitForTimeout(100); }
  const items = await p.evaluate(({ components }) => {
    const out = []; const seen = new Set();
    const which = (el) => { for (const [n, sel] of components) if (el.closest(sel)) return n; return null; };
    const SCOPE = components.map((c) => c[1]).join(", ");
    for (const root of document.querySelectorAll(SCOPE)) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) {
        const t = n.textContent.trim(); const el = n.parentElement; if (!t || !el || seen.has(n)) continue; seen.add(n);
        // rendered visibility from computed style and geometry, never from class names: `max-sm:sr-only` text IS visible on a desktop; visible aria-hidden text is painted, so it is measured too
        if (el.closest("[inert],[hidden]")) continue;
        let clippedAway = false; for (let a = el; a && a !== document.body; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === "none" || c.visibility === "hidden") { clippedAway = true; break; } if ((c.overflowX === "hidden" || c.overflowY === "hidden" || c.clip !== "auto") && (a.clientWidth <= 2 || a.clientHeight <= 2 || /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(c.clip))) { clippedAway = true; break; } }
        if (clippedAway) continue;
        // content inside a CLOSED <details> is hidden, but its visible <summary> and everything inside the summary is on screen
        let hiddenByDetails = false; for (let a = el; a; a = a.parentElement) if (a.tagName === "DETAILS" && !a.open && !el.closest("summary")) { hiddenByDetails = true; break; }
        if (hiddenByDetails) continue;
        const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none") continue;
        const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue; // only what is on screen
        const m = cs.color.match(/[\d.]+/g).map(Number); let op = 1; for (let e = el; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity);
        // occlusion: something that is not part of this text (a sticky bar scrolled over it) is painted at its centre
        const cx = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), cy = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)); const topEl = document.elementFromPoint(cx, cy);
        const occluded = !!topEl && !el.contains(topEl) && !topEl.contains(el);
        out.push({ occluded, comp: which(el), cls: (el.className?.toString?.() || el.tagName).slice(0, 60), text: t.slice(0, 40), x: r.left, y: r.top, w: r.width, h: r.height, rgb: m.slice(0, 3), a: (m[3] ?? 1) * op, size: parseFloat(cs.fontSize), weight: +cs.fontWeight });
      }
    }
    return out;
  }, { components: COMPONENTS.map((c) => [c[0], c[1]]) });
  const style = await p.addStyleTag({ content: "*,*::before,*::after{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important} svg{visibility:hidden!important} .os-fab-chat,.os-fab-jarvis{visibility:hidden!important}" }); /* the floating buttons are overlays that move over the page as it scrolls: the audit measures the page itself */
  const png = PNG.sync.read(await p.screenshot({ fullPage: false })); await style.evaluate((e) => e.remove());
  const per = Object.fromEntries(COMPONENTS.map((c) => [c[0], { samples: 0, lowest: 99, fails: [], excluded: 0, excludedReason: null, occludedMeasured: 0 }]));
  for (const it of items) {
    // The toolbar-only (scrolled) pass measures the toolbar and nothing else: other components are excluded and said to be (they are judged in the unscrolled passes, where the sticky bar is not over them). A toolbar sample under another element is excluded as occluded; if that leaves none, the required-component rule fails the pass.
    if (st.scrollTo && it.comp !== "toolbar") { const c0 = per[it.comp]; if (c0) { c0.excluded++; c0.excludedReason = "toolbar-only pass: sticky top bar overlays this component after scrolling; judged in the unscrolled passes"; } continue; }
    if (st.scrollTo && it.occluded) { per.toolbar.excluded++; per.toolbar.excludedReason = "occluded by another element at the sample centre"; continue; }
    if (it.occluded && per[it.comp]) per[it.comp].occludedMeasured++;
    let min = 99, bgAt = null, fgAt = null;
    for (let gx = 0; gx <= 4; gx++) for (let gy = 0; gy <= 2; gy++) {
      const x = Math.min(png.width - 1, Math.max(0, Math.round(it.x + it.w * (0.06 + 0.88 * gx / 4)))), y = Math.min(png.height - 1, Math.max(0, Math.round(it.y + (it.h * (gy + 0.5)) / 3)));
      const i = (png.width * y + x) * 4; const bg = [png.data[i], png.data[i + 1], png.data[i + 2]]; const fg = blend(it.rgb, it.a, bg); const r = ratio(fg, bg); if (r < min) { min = r; bgAt = bg; fgAt = fg; }
    }
    const large = it.size >= 24 || (it.size >= 18.66 && it.weight >= 700); const need = large ? 3 : 4.5; const c = per[it.comp]; if (!c) continue;
    c.samples++; c.lowest = Math.min(c.lowest, +min.toFixed(2)); if (min < need) c.fails.push(`"${it.text}" ${min.toFixed(2)}:1 (needs ${need}) [${it.cls}] at ${Math.round(it.x)},${Math.round(it.y)} ${Math.round(it.w)}x${Math.round(it.h)} fg=${fgAt} bg=${bgAt}`);
  }
  const w = p.viewportSize().width; const problems = [];
  for (const [cname, , req] of COMPONENTS) { const c = per[cname]; if (req(w, st) && c.samples === 0 && (!st.scrollTo || cname === "toolbar")) problems.push(`required component "${cname}" received 0 samples`); if (!st.scrollTo || cname === "toolbar") for (const f of c.fails) problems.push(`${cname}: ${f}`); } // the scrolled pass judges the toolbar only: after scrolling, the sticky top bar sits over the other components and their pixels are not theirs (they are all judged in the unscrolled passes)
  // Proof that responsive-sr-only text is measured when it is visible: the strip's heading, line ID and next action are `max-sm:sr-only` (hidden on a phone, painted from 640px up). From 640px each MUST be sampled; under 640px
  // none of the three may be (they are visually clipped there), so a wrong visibility rule fails in either direction.
  const probeResults = [];
  if (/^critical/.test(name) && /strip closed/.test(name)) {
    const inStrip = items.filter((it) => it.comp === "strip");
    for (const [label, re] of [["priority heading", /^Needs attention/], ["line ID", /^L0008\b/], ["next action", /Chase the client/]]) {
      const hits = inStrip.filter((it) => re.test(it.text)); const want = w >= 640; probeResults.push({ label, sampled: hits.length, lowest: hits.length ? undefined : null, expected: want ? "sampled" : "not sampled" });
      if (want && hits.length === 0) problems.push(`probe: the ${label} is visible at ${w}px but was not sampled`);
      if (!want && hits.length > 0) problems.push(`probe: the ${label} is clipped at ${w}px but was sampled`);
    }
  }
  const status = problems.length ? "FAIL" : "PASS"; if (status === "FAIL") failed++;
  const counts = COMPONENTS.map(([n]) => `${n}=${per[n].samples}${per[n].samples ? `@${per[n].lowest}` : ""}`).join(" ");
  results.push({ tag, name, status, scope: st.scrollTo ? "toolbar-only scrolled pass" : "all required components, unscrolled", components: per, probes: probeResults, problems }); console.log(`${status}  ${tag} ${name}: ${counts}${probeResults.length ? ` probes[${probeResults.map((r) => `${r.label}:${r.sampled}`).join(",")}]` : ""}${problems.length ? "\n      " + problems.slice(0, 8).join("\n      ") : ""}`);
}

async function pass(stateLabel, path, extra) {
  for (const theme of THEMES) for (const w of WIDTHS) {
    const p = await newPage(browser, { width: w, height: w >= 1024 ? 900 : 844 }, theme, { reducedMotion: "reduce" }); await login(p, "mgr@e2e.local"); const tag = `${theme} ${w}px`;
    await p.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); await p.waitForTimeout(500);
    if (!(await p.locator("header.os-band").count()) || !(await p.getByTestId("plan-summary").count())) { failed++; results.push({ tag, name: stateLabel, status: "FAIL", problems: ["the project page did not render its header and strip"] }); console.log(`FAIL  ${tag} ${stateLabel}: the project page did not render its header and strip`); await p.context().close(); continue; }
    await audit(p, tag, `${stateLabel}, strip closed`, { opensStrip: false });
    const sum = p.getByTestId("plan-summary").locator("summary").first(); await sum.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(400); await audit(p, tag, `${stateLabel}, strip open`, { opensStrip: true }); await audit(p, tag, `${stateLabel}, strip open, toolbar scrolled into view`, { opensStrip: true, scrollTo: ".os-tk-toolbar" });
    await sum.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(300);
    const dt = p.getByTestId("project-details-toggle");
    if (await dt.isVisible()) { await dt.click(); await p.waitForTimeout(300); await audit(p, tag, `${stateLabel}, details open`, { opensStrip: false }); }
    if (extra) await extra(p, tag);
    await p.context().close();
  }
}
await pass("critical (blocker)", `/projects/${EXPO}/delivery`);
await pass("warning (needs requirements)", `/projects/${KIOSK}/delivery`);
if (process.env.WITH_COMPLETED !== "0") {
  psql(`update proj_projects set status='completed', completed_at=now() where id='${EXPO}'`);
  try { await pass("history (completed project)", `/projects/${EXPO}/delivery`); }
  finally { psql(`update proj_projects set status='planning', completed_at=null where id='${EXPO}'`); }
}
await browser.close();
if (process.env.RESULTS_JSON) writeFileSync(process.env.RESULTS_JSON, JSON.stringify({ scope: "Project Tracker delivery page only (Expo critical, Kiosks warning, Expo completed): header, tabs, strip, toolbar, sidebar. Not a whole-app contrast audit.", total: results.length, unscrolledComponentPasses: results.filter((r) => !/toolbar-only/.test(r.scope ?? "")).length, toolbarOnlyPasses: results.filter((r) => /toolbar-only/.test(r.scope ?? "")).length, failed, results }, null, 1));
console.log(`\n${results.length - failed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
