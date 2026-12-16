// Sales five-tab enquiry side panel and Board checks. READ-ONLY (GET navigations, tab clicks, focus and keys only; nothing saved). LOCAL STACK ONLY.
//   node sales-checks.mjs      (OUT=/tmp/c1/work/r2/out)   exit 1 on any failure; nothing is swallowed.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const OUT = process.env.OUT ?? "/tmp/c1/work/r2/out"; mkdirSync(OUT, { recursive: true });
const oppId = psql(`select id from crm_opportunities where title like 'Fictional new enquiry%' limit 1`);
if (!oppId) { console.error("FAIL: no 'Fictional new enquiry%' row in crm_opportunities (fixture missing)"); process.exit(1); }
const VIEWS = [{ w: 390, h: 844, touch: true }, { w: 1366, h: 900, touch: false }];
const report = []; let fails = 0;
const rec = (o) => { report.push(o); if (o.fail) { fails++; console.log(`FAIL ${o.id}: ${o.fail}`); } };
const inViewport = (b, w, h) => !!b && b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= w + 0.5 && b.y + b.height <= h + 0.5;

const browser = await chromium.launch();
try {
  for (const v of VIEWS) {
    const tag = `${v.w}x${v.h}${v.touch ? "-touch" : ""}`;
    const page = await newPage(browser, { width: v.w, height: v.h }, "light", v.touch ? { hasTouch: true, isMobile: true } : {});
    await login(page, "ceo@e2e.local");
    // ---------------- Part A: the five-tab enquiry panel
    await page.goto(`${BASE}/sales/opportunities?status=all&open=${oppId}`, { waitUntil: "networkidle" });
    const panel = page.locator("aside[role=dialog]").first();
    await panel.waitFor({ state: "visible", timeout: 10000 });
    const list = panel.locator("[role=tablist]").first();
    const tabs = list.locator("[role=tab]"); const n = await tabs.count();
    const names = (await tabs.allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
    rec({ id: `${tag} panel tabs`, info: { n, names, url: page.url() }, fail: n !== 5 ? `expected 5 tabs, found ${n}` : null });
    for (let i = 0; i < n; i++) {
      const t = tabs.nth(i); const name = names[i];
      await t.click({ timeout: 5000 }); // a failed click throws and fails the run (no .catch)
      await page.waitForTimeout(150);
      const sel = await t.getAttribute("aria-selected"); const others = [];
      for (let j = 0; j < n; j++) if (j !== i) others.push(await tabs.nth(j).getAttribute("aria-selected"));
      const ctl = await t.getAttribute("aria-controls");
      const pnl = page.locator(`[id="${ctl}"]`);
      const pvis = await pnl.isVisible();
      const ph = pvis ? await pnl.evaluate((el) => ({ heading: (el.querySelector("h1,h2,h3,h4,[role=heading]")?.textContent ?? "").trim().slice(0, 60), text: el.innerText.replace(/\s+/g, " ").trim().slice(0, 90), len: el.innerText.length })) : null;
      // exactly one panel visible
      const visPanels = await panel.locator("[role=tabpanel]:not([hidden])").count();
      const box = await t.boundingBox(); const inV = inViewport(box, v.w, v.h);
      // inside the panel's own visible rectangle as well
      const pb = await panel.boundingBox(); const inPanel = !!box && !!pb && box.x >= pb.x - 0.5 && box.x + box.width <= pb.x + pb.width + 0.5;
      const f = [];
      if (sel !== "true") f.push(`aria-selected=${sel}`);
      if (others.some((o) => o !== "false")) f.push(`other tabs selected: ${others}`);
      if (!pvis) f.push("matching tabpanel not visible"); else if (ph.len < 5) f.push("tabpanel visible but empty");
      if (visPanels !== 1) f.push(`${visPanels} tabpanels visible`);
      if (!inV) f.push(`tab not fully in view box=${JSON.stringify(box)}`);
      if (!inPanel) f.push("tab outside the panel's width");
      rec({ id: `${tag} click tab ${i + 1} "${name}"`, info: { selected: sel, panelHeading: ph?.heading, panelText: ph?.text, box: box && { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }, inViewport: inV, rows: undefined }, fail: f.length ? f.join("; ") : null });
    }
    // keyboard: identity comparison with the real first/last tab element
    const same = async (i) => page.evaluate(([i]) => { const ts = [...document.querySelector("aside[role=dialog] [role=tablist]").querySelectorAll("[role=tab]")]; return document.activeElement === ts[i]; }, [i]);
    const activeText = () => page.evaluate(() => (document.activeElement?.textContent ?? document.activeElement?.tagName ?? "").trim().slice(0, 30));
    const selIdx = async () => { for (let j = 0; j < n; j++) if ((await tabs.nth(j).getAttribute("aria-selected")) === "true") return j; return -1; };
    await tabs.first().click(); await tabs.first().focus();
    const keys = [["End", n - 1], ["Home", 0], ["ArrowRight", 1], ["ArrowRight", 2], ["ArrowLeft", 1], ["ArrowLeft", 0], ["ArrowLeft", n - 1], ["ArrowRight", 0]];
    for (const [k, want] of keys) {
      await page.keyboard.press(k); await page.waitForTimeout(100);
      const isFocus = await same(want); const s = await selIdx(); const b = await tabs.nth(want).boundingBox();
      const f = []; if (!isFocus) f.push(`focus is on "${await activeText()}", not tab ${want + 1} "${names[want]}"`);
      if (s !== want) f.push(`selected tab index ${s}, wanted ${want}`);
      if (!inViewport(b, v.w, v.h)) f.push("focused tab not fully in view");
      rec({ id: `${tag} key ${k} -> tab ${want + 1} "${names[want]}"`, info: { focusOnIt: isFocus, selectedIndex: s }, fail: f.length ? f.join("; ") : null });
    }
    await page.screenshot({ path: `${OUT}/sales-panel-${tag}.png` });
    // ---------------- Part B: the Board
    await page.goto(`${BASE}/sales/opportunities?view=board&status=all`, { waitUntil: "networkidle" });
    const url = new URL(page.url());
    const boardLink = page.locator("a[aria-current=page]", { hasText: /^\s*Board\s*$/ });
    const tableLink = page.locator("a", { hasText: /^\s*Table\s*$/ }).first();
    const selected = await boardLink.count(); const tableCurrent = await tableLink.getAttribute("aria-current");
    const region = page.locator('[role=region][aria-label^="Enquiries by stage"]').first();
    const hasRegion = (await region.count()) > 0;
    let f = []; if (url.searchParams.get("view") !== "board") f.push(`URL view=${url.searchParams.get("view")}`); if (!selected) f.push("Board link not aria-current=page"); if (tableCurrent) f.push("Table link also current"); if (!hasRegion) f.push("no 'Enquiries by stage' region");
    rec({ id: `${tag} board selected`, info: { url: url.pathname + url.search, boardCurrent: !!selected, tableCurrent }, fail: f.length ? f.join("; ") : null });
    if (hasRegion) {
      const info = await region.evaluate((el) => {
        const secs = [...el.querySelectorAll("section[data-board-col]")];
        const lanes = secs.map((s) => ({ name: (s.querySelector("h3")?.childNodes[0]?.textContent ?? "").trim(), cards: s.querySelectorAll("ul > li").length, w: Math.round(s.getBoundingClientRect().width) }));
        return { lanes, cards: lanes.reduce((a, l) => a + l.cards, 0), clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, scrollLeft: el.scrollLeft, tabIndex: el.tabIndex };
      });
      const occ = info.lanes.map((l, i) => ({ ...l, i })).filter((l) => l.cards > 0); const lastOcc = occ[occ.length - 1];
      f = []; if (info.lanes.length < 2) f.push(`${info.lanes.length} lanes`); if (info.cards < 1) f.push("no cards"); if (!lastOcc) f.push("no occupied lane");
      rec({ id: `${tag} board lanes/cards`, info: { lanes: info.lanes.length, laneSummary: info.lanes.map((l) => `${l.name}:${l.cards}`).join(" | "), cards: info.cards, lastOccupied: lastOcc?.name, scrollsSideways: info.scrollWidth > info.clientWidth + 1, clientWidth: info.clientWidth, scrollWidth: info.scrollWidth }, fail: f.length ? f.join("; ") : null });
      if (lastOcc) {
        // Tab from the board region (focus it, then press Tab) until the focus reaches a link in the last occupied lane's last card
        await region.scrollIntoViewIfNeeded(); await region.focus();
        const target = await region.evaluateHandle((el, idx) => { const sec = el.querySelectorAll("section[data-board-col]")[idx]; const lis = sec.querySelectorAll("ul > li"); const li = lis[lis.length - 1]; return li.querySelector("a[href]") ?? li; }, lastOcc.i);
        const targetText = await target.evaluate((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50));
        let presses = 0, reached = false;
        for (; presses < 400; presses++) { await page.keyboard.press("Tab"); presses++; if (await page.evaluate((t) => document.activeElement === t, target)) { reached = true; break; } presses--; }
        await page.waitForTimeout(150);
        const box = await target.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
        const after = await region.evaluate((el) => ({ scrollLeft: Math.round(el.scrollLeft), max: el.scrollWidth - el.clientWidth }));
        const topbarB = await page.evaluate(() => { const b = document.querySelector("header.os-topbar"); return b && getComputedStyle(b).position === "sticky" ? b.getBoundingClientRect().bottom : 0; });
        const navT = await page.evaluate(() => { const n = document.querySelector(".os-bottomnav"); const r = n && n.getBoundingClientRect(); return r && r.top > innerHeight / 2 && getComputedStyle(n).display !== "none" ? r.top : innerHeight; });
        const fullX = box.x >= -0.5 && box.x + box.width <= v.w + 0.5; const fullY = box.y >= topbarB - 0.5 && box.y + box.height <= navT + 0.5;
        f = []; if (!reached) f.push(`focus never reached the last occupied lane's card in ${presses} Tab presses`); if (!fullX) f.push(`card not fully in view horizontally x=${Math.round(box.x)}..${Math.round(box.x + box.width)} of ${v.w}`); if (!fullY) f.push(`card not fully in view vertically (${Math.round(box.y)}..${Math.round(box.y + box.height)}; usable ${Math.round(topbarB)}..${Math.round(navT)})`);
        if (info.scrollWidth > info.clientWidth + 1 && lastOcc.i > 0 && after.scrollLeft < 1) f.push("region did not scroll sideways");
        rec({ id: `${tag} board keyboard to last occupied lane "${lastOcc.name}"`, info: { reached, tabPresses: presses, targetText, scrollLeft: after.scrollLeft, maxScroll: after.max, box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }, usable: [Math.round(topbarB), Math.round(navT)], fullX, fullY }, fail: f.length ? f.join("; ") : null });
        await page.screenshot({ path: `${OUT}/sales-board-lastlane-${tag}.png` });
      }
    }
    const errs = page.errors.filter((t) => !/WebSocket|_next\/hmr|DevTools/.test(t));
    rec({ id: `${tag} console errors`, info: errs.slice(0, 3), fail: errs.length ? `${errs.length} console/page errors` : null });
    await page.context().close();
  }
} finally { await browser.close(); }
writeFileSync(`${OUT}/sales-checks.json`, JSON.stringify({ generatedAt: new Date().toISOString(), oppId, report }, null, 1));
for (const r of report) console.log(`${r.fail ? "FAIL" : "ok  "} ${r.id} ${JSON.stringify(r.info)}`.slice(0, 420));
console.log(`\n${report.length} checks, ${fails} failed`);
process.exit(fails ? 1 : 0);
