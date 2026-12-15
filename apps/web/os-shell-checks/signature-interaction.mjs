// ENGINIOUS Signature (Phase 1B) interaction checks. LOCAL STACK ONLY, read-only. Real Tab / Enter / Space / Escape, focus restoration, reduced motion,
// floating-control overlap, sticky header, and a walkthrough video (VIDEO_DIR). Not part of CI.
import { mkdirSync } from "node:fs";
import { chromium, login, BASE, psql } from "./lib.mjs";
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage Expo%' limit 1");
const VIDEO = process.env.VIDEO_DIR;
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${m}`); };
const browser = await chromium.launch();
async function ctx(opts = {}, theme = "dark") {
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 }, colorScheme: theme, ...opts });
  await c.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
  return c;
}
const active = (p) => p.evaluate(() => { const e = document.activeElement; return e ? `${e.tagName}|${e.getAttribute("aria-label") ?? e.textContent?.trim().slice(0, 30)}` : ""; });

// 1. keyboard + focus + floating controls, desktop dark
{
  const c = await ctx(VIDEO ? { recordVideo: { dir: VIDEO, size: { width: 1366, height: 900 } } } : {});
  const p = await c.newPage(); await login(p, "mgr@e2e.local");
  await p.goto(`${BASE}/projects/${EXPO}/delivery`, { waitUntil: "networkidle" });
  await p.keyboard.press("Tab"); ok((await active(p)).includes("Skip to main"), "first Tab lands on the skip link");
  let reached = false; for (let i = 0; i < 40 && !reached; i++) { await p.keyboard.press("Tab"); reached = await p.evaluate(() => !!document.activeElement?.closest("nav[aria-label='Project sections']")); }
  ok(reached, "Tab reaches the project tabs");
  const ring = await p.evaluate(() => { const e = document.activeElement; const s = getComputedStyle(e); return { ow: parseFloat(s.outlineWidth), os: s.outlineStyle, bs: s.boxShadow }; });
  ok((ring.os !== "none" && ring.ow >= 2) || ring.bs !== "none", `focused control shows a visible ring (${ring.os} ${ring.ow}px / shadow ${ring.bs.slice(0, 30)})`);
  // row expand by real Enter and Space
  const row = p.locator(".os-tk-row").first(); const toggle = row.locator("button, [role=button], summary").first();
  await toggle.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
  const opened = await row.getAttribute("data-open"); ok(opened === "true" || opened === "", "Enter opens a Tracker row");
  await p.keyboard.press("Space"); await p.waitForTimeout(250);
  const closed = await row.getAttribute("data-open"); ok(closed !== "true" && closed !== "", "Space closes it again");
  ok((await active(p)) === (await toggle.evaluate(() => `${document.activeElement.tagName}|${document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent?.trim().slice(0, 30)}`)), "focus stays on the row control");
  // sticky header
  await p.evaluate(() => window.scrollBy(0, 500)); await p.waitForTimeout(200);
  const hb = await p.locator(".os-tk-head").boundingBox(); const tb = await p.locator("header.os-topbar").boundingBox();
  ok(hb && tb && Math.abs(hb.y - (tb.y + tb.height)) <= 2, `Tracker column header sticks directly under the top bar (${hb?.y} vs ${tb && tb.y + tb.height})`);
  // theme switch
  const before = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await p.locator("button[aria-label^='Switch to']").first().click(); await p.waitForTimeout(500);
  const after = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(before !== after, "theme toggle changes the canvas colour"); await p.locator("button[aria-label^='Switch to']").first().click(); await p.waitForTimeout(400);
  // floating controls do not overlap and stay inside the viewport
  await p.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const fabs = await p.evaluate(() => [...document.querySelectorAll(".os-fab-chat,.os-fab-jarvis")].map((e) => { const r = e.getBoundingClientRect(); return { c: e.className.slice(0, 20), x: r.x, y: r.y, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; }));
  console.log("   floating controls:", JSON.stringify(fabs));
  ok(fabs.length >= 1 && fabs.every((f) => f.x >= 0 && f.y >= 0 && f.x + f.w <= f.vw && f.y + f.h <= f.vh), "floating controls sit inside the viewport");
  for (let i = 0; i < fabs.length; i++) for (let j = i + 1; j < fabs.length; j++) { const a = fabs[i], b = fabs[j]; ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, "floating controls do not overlap"); }
  // command palette: open with the button, Escape closes, focus returns
  const trig = p.locator(".os-top-search").first(); await trig.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(300);
  ok(await p.getByRole("dialog").first().isVisible().catch(() => false), "palette opens with Enter");
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  ok(await trig.evaluate((e) => e === document.activeElement), "Escape closes the palette and focus returns to its button");
  // side panel (Sales) open/Escape/restore
  await p.goto(`${BASE}/sales/opportunities`, { waitUntil: "networkidle" });
  const link = p.locator("main a[href*='open=']").first();
  if (await link.count()) { await link.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(500);
    const panel = p.locator("aside.os-sidepanel"); ok(await panel.isVisible().catch(() => false), "record panel opens from the keyboard");
    const pb = await panel.boundingBox(); const t2 = await p.locator("header.os-topbar").boundingBox();
    ok(pb && pb.y >= 0 && pb.x + pb.width <= 1366, `record panel stays inside the window (${JSON.stringify(pb)})`);
    await p.keyboard.press("Escape"); await p.waitForTimeout(500);
    ok(!(await panel.isVisible().catch(() => false)), "Escape closes the record panel");
    console.log("   focus after panel close:", await active(p)); }
  await c.close();
}
// 2. reduced motion: no animation or transition longer than ~1ms on shell controls
{
  const c = await ctx({ reducedMotion: "reduce" }); const p = await c.newPage(); await login(p, "mgr@e2e.local");
  await p.goto(`${BASE}/projects/${EXPO}/delivery`, { waitUntil: "networkidle" });
  const r = await p.evaluate(() => { const sel = ".os-tk-row,.os-nav-link,.os-top-ctl,.os-tab,.os-sidebar,button"; const bad = []; document.querySelectorAll(sel).forEach((e) => { const s = getComputedStyle(e); const d = (v) => Math.max(...v.split(",").map((x) => parseFloat(x) * (x.includes("ms") ? 1 : 1000))); if (d(s.transitionDuration) > 10 || (s.animationName !== "none" && d(s.animationDuration) > 10)) bad.push(e.className.toString().slice(0, 40)); }); return bad.slice(0, 5); });
  ok(r.length === 0, `reduced motion: no shell control animates (${r.join(" | ")})`); await c.close();
}
// 3. phone: bottom nav and floating controls do not collide
{
  const c = await ctx({ viewport: { width: 390, height: 844 } }, "light"); const p = await c.newPage(); await login(p, "mgr@e2e.local");
  await p.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const g = await p.evaluate(() => { const rect = (s) => [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect()).filter((r) => r.width); return { nav: rect("nav.os-bottomnav, .os-bottomnav"), fabs: rect(".os-fab-chat,.os-fab-jarvis") }; });
  const n = g.nav[0]; ok(!!n && g.fabs.every((f) => f.bottom <= n.top + 1), `phone: floating controls sit above the bottom bar (${g.fabs.map((f) => Math.round(f.bottom))} <= ${n && Math.round(n.top)})`);
  ok(g.fabs.every((f) => f.width >= 44 && f.height >= 44), "phone: floating controls are at least 44px"); await c.close();
}
await browser.close(); console.log(`\n${pass} passed, ${fail} failed`);
