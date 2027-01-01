// LOCAL STACK ONLY. Run after approvals-alerts-flow.mjs (reads the state it leaves). Both appearances, desktop and 390px: no sideways scroll,
// measured text contrast on the affected screens, reduced motion, keyboard focus, and the time a view switch takes without reloading the page.
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"} ${what}`); if (!ok) failed += 1; };
const browser = await chromium.launch();
const claim = psql("select claim_id from expense_items limit 1");
const SCREENS = [["hr", "/approvals?tab=waiting"], ["hr", "/alerts"], ["ceo", "/approvals"], ["ceo", "/approvals?tab=reviewed"], ["finemp", `/reimbursements/${claim}`], ["fin2", "/approvals"]];

/** Text in <main> against the solid colour behind it (translucent layers are composited down to the page colour). */
const contrast = () => {
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (v) => { c.clearRect(0, 0, 1, 1); c.fillStyle = "#000"; c.fillStyle = v; c.fillRect(0, 0, 1, 1); const d = c.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const lum = (x) => x.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const behind = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) { const b = rgba(getComputedStyle(e).backgroundColor); if (b[3] > 0) layers.push(b); if (b[3] >= 0.99) break; }
    let base = document.documentElement.classList.contains("dark") ? [12, 14, 20] : [255, 255, 255];
    for (const l of layers.reverse()) base = over(l, base);
    return base;
  };
  const stops = (el) => {
    for (let e = el; e && e.tagName !== "MAIN"; e = e.parentElement) {
      const s = getComputedStyle(e);
      const found = s.backgroundImage.includes("gradient") ? s.backgroundImage.match(/(?:rgba?|oklab|oklch|color)\([^()]*\)|#[0-9a-f]{3,8}/gi) : null;
      const solid = found?.map(rgba).filter((x) => x[3] >= 0.9);
      if (solid?.length) return solid;
      if (rgba(s.backgroundColor)[3] >= 0.99) return null;
    }
    return null;
  };
  let min = 99; const low = [];
  const walk = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest("[disabled], .sr-only, [aria-hidden=true]")) continue;
    const s = getComputedStyle(el);
    // Against a gradient (the primary button), the worst of its colour stops.
    let ratio = 99;
    for (const bg of stops(el) ?? [behind(el)]) {
      const [a, b] = [lum(over(rgba(s.color), bg)), lum(bg)].sort((x, y) => y - x);
      ratio = Math.min(ratio, (a + 0.05) / (b + 0.05));
    }
    const large = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && Number(s.fontWeight) >= 700);
    min = Math.min(min, ratio);
    if (ratio < (large ? 3 : 4.5)) low.push(`${ratio.toFixed(2)} "${n.textContent.trim().slice(0, 40)}"`);
  }
  return { min: Number(min.toFixed(2)), low: [...new Set(low)].slice(0, 8) };
};

for (const theme of ["dark", "light"]) {
  const name = theme === "dark" ? "Obsidian" : "Crystal";
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const pages = {};
    for (const [who, path] of SCREENS) {
      if (!pages[who]) { pages[who] = await newPage(browser, viewport, theme); await login(pages[who], `${who}@e2e.local`); }
      const p = pages[who];
      await p.goto(BASE + path); await p.waitForLoadState("networkidle"); await p.waitForTimeout(500);
      const wide = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      const r = await p.evaluate(contrast);
      const label = path.replace(claim, "claim");
      check(!wide && r.low.length === 0, `${name} ${viewport.width} ${who} ${label}: fits, lowest contrast ${r.min}${r.low.length ? ` LOW ${r.low.join(" | ")}` : ""}`);
      if (process.env.SHOTS_DIR) await p.screenshot({ path: `${process.env.SHOTS_DIR}/ap-${theme}-${viewport.width}-${who}-${label.replace(/[^a-z]+/gi, "_")}.png`, fullPage: true });
    }
    for (const p of Object.values(pages)) await p.context().close();
  }
}

// Keyboard: the view switches are reachable by Tab and show focus; switching does not reload the document and shows its content quickly.
const p = await newPage(browser, { width: 390, height: 844 }, "light", { reducedMotion: "reduce" });
await login(p, "hr@e2e.local");
await p.goto(`${BASE}/approvals`); await p.waitForLoadState("networkidle");
await p.evaluate(() => { window.__same = true; });
const tabs = p.getByRole("navigation", { name: "View" }).getByRole("link");
const boxes = await tabs.evaluateAll((a) => a.map((x) => { const r = x.getBoundingClientRect(); return { right: r.right, left: r.left }; }));
check(boxes.length === 4 && boxes.every((b) => b.left >= 0 && b.right <= 390), "all four views are on screen at 390px");
await tabs.first().focus(); await p.keyboard.press("Tab");
const ring = await p.evaluate(() => { const s = getComputedStyle(document.activeElement); return { text: document.activeElement.textContent, shown: s.outlineStyle !== "none" || s.boxShadow !== "none" }; });
check(/Waiting on others/.test(ring.text) && ring.shown, "Tab reaches the next view and focus is visible");
for (const [label, ready] of [["Waiting on others", "[data-testid=approvals-summary]:has-text('with someone else')"], ["My requests", "[data-testid=approvals-summary]:has-text('you sent')"], ["Reviewed", "[data-testid=approvals-summary]:has-text('Decisions you made')"]]) {
  const link = tabs.filter({ hasText: label });
  const t0 = Date.now();
  await link.click();
  const pressed = await p.waitForFunction((l) => [...document.querySelectorAll("nav[aria-label=View] a")].some((a) => a.textContent.includes(l) && (a.dataset.active === "true" || a.querySelector("[role=status], svg"))), label, { timeout: 5000 }).then(() => Date.now() - t0);
  await p.locator(ready).waitFor();
  console.log(`TIME ${label}: first response ${pressed} ms, usable ${Date.now() - t0} ms`);
}
check(await p.evaluate(() => window.__same === true), "switching views never reloads the document");
const moving = await p.evaluate(() => [...document.querySelectorAll("main *")].filter((e) => { const s = getComputedStyle(e); return (s.animationName !== "none" && parseFloat(s.animationDuration) > 0.05) || parseFloat(s.transitionDuration) > 0.2; }).length);
check(moving === 0, `reduced motion: nothing on the page animates (${moving})`);
await browser.close();
console.log(failed ? `VERDICT: ${failed} FAILED` : "VERDICT: all passed");
process.exit(failed ? 1 : 0);
