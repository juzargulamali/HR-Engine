// The three launcher collisions named in the correction brief, measured with hit tests. LOCAL STACK ONLY, read-only, fictional data.
//   1. /projects at 360x800 and 390x844 (both themes): Board switch vs the floating Chat button; a touch tap on the right edge of Board must open Board, never Chat.
//   2. People & HR > own employee detail at 1363x936 (both themes): the two "Open" links of Next actions vs Chat, at the initial scroll and with the card scrolled to the launcher height.
//   3. Tracker, Excel menu open (no option chosen) at 1363x936: the menu vs the JARVIS launcher.
// Prints one line per case with the overlap numbers from launcher-overlap.mjs and a PASS/FAIL. Exit 1 on any FAIL.
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { launcherOverlaps } from "./launcher-overlap.mjs";
const EMP = "00000000-0000-4000-8000-0000000000e1"; // the fictional employee the HR login opens in the local seed
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage Expo%' limit 1");
const b = await chromium.launch(); let failed = 0; const out = [];
const rec = (name, ok, detail) => { if (!ok) failed++; out.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`); };
for (const theme of ["light", "dark"]) {
  for (const [w, h] of [[360, 800], [390, 844]]) {
    const p = await newPage(b, { width: w, height: h }, theme, { hasTouch: true }); await login(p, "mgr@e2e.local");
    await p.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
    for (const stage of ["top", "after a small scroll", "end of list"]) {
      if (stage === "after a small scroll") await p.evaluate(() => scrollBy(0, 120)); if (stage === "end of list") await p.evaluate(() => scrollTo(0, 1e6));
      const hits = (await launcherOverlaps(p)).filter((o) => /board|table/i.test(o.label));
      if (stage === "top") rec(`/projects ${w}px ${theme} Table/Board switch clear of the launchers (${stage})`, hits.length === 0, hits.length ? JSON.stringify(hits.map((o) => [o.label, o.launcher, o.areaPx])) : "no overlap");
    }
    await p.evaluate(() => scrollTo(0, 0));
    const box = await p.getByRole("link", { name: /^Board$/ }).first().boundingBox();
    const hitEl = await p.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? (e.closest("a,button")?.getAttribute("aria-label") || e.closest("a,button")?.textContent || e.tagName).trim().slice(0, 30) : null; }, [box.x + box.width - 3, box.y + box.height / 2]);
    await p.touchscreen.tap(box.x + box.width - 3, box.y + box.height / 2); await p.waitForTimeout(700);
    rec(`/projects ${w}px ${theme} tap 3px inside Board's right edge opens Board`, /view=board/.test(p.url()) && hitEl === "Board", `element at the point: "${hitEl}", url ${p.url().replace(BASE, "")}`);
    await p.context().close();
  }
  { // employee detail
    const p = await newPage(b, { width: 1363, height: 936 }, theme); await login(p, "hr@e2e.local");
    await p.goto(`${BASE}/employees/${EMP}`, { waitUntil: "networkidle" });
    const initial = (await launcherOverlaps(p)).filter((o) => /^Open/i.test(o.label));
    const links = p.locator("[data-testid=next-actions] a"); const n = await links.count();
    if (n) { await links.first().evaluate((a) => { a.scrollIntoView({ block: "center" }); }); await p.evaluate(() => { const r = document.querySelector("[data-testid=next-actions] a").getBoundingClientRect(); scrollBy(0, r.top - 880); }); }
    await p.waitForTimeout(300);
    const scrolled = (await launcherOverlaps(p)).filter((o) => /^Open/i.test(o.label));
    rec(`employee detail ${theme}: Open links (Next actions: ${n}) clear of Chat, initial scroll and scrolled to the launcher height`, n > 0 && initial.length === 0 && scrolled.length === 0, `initial ${initial.length} overlap(s), scrolled ${scrolled.length}${scrolled.length ? " " + JSON.stringify(scrolled.map((o) => [o.label, o.areaPx])) : ""}`);
    await p.context().close();
  }
  { // Tracker Excel menu
    const p = await newPage(b, { width: 1363, height: 936 }, theme); await login(p, "mgr@e2e.local");
    await p.goto(`${BASE}/projects/${EXPO}/delivery`, { waitUntil: "networkidle" });
    const sum = p.locator("[data-testid=dp-excel-menu] summary").first();
    if (await sum.count()) {
      await sum.click(); await p.waitForTimeout(300);
      const menu = await p.locator("[data-testid=dp-excel-menu] [role=group]").first().boundingBox();
      const jar = await p.evaluate(() => { const x = [...document.querySelectorAll("button")].find((e) => getComputedStyle(e).position === "fixed" && /jarvis/i.test(e.getAttribute("aria-label") || "")); const r = x?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null; });
      const hit = menu && jar ? !(menu.x + menu.width <= jar.x || jar.x + jar.width <= menu.x || menu.y + menu.height <= jar.y || jar.y + jar.height <= menu.y) : false;
      rec(`Tracker ${theme}: open Excel menu clear of the JARVIS launcher (no option chosen)`, !!menu && !!jar && !hit, `menu ${menu ? [menu.x, menu.y, menu.width, menu.height].map(Math.round) : "none"}, JARVIS ${jar ? [jar.x, jar.y, jar.width, jar.height].map(Math.round) : "none"}`);
    } else rec(`Tracker ${theme}: Excel menu`, false, "the Excel menu was not found");
    await p.context().close();
  }
}
await b.close(); console.log(`\n${out.length - failed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
