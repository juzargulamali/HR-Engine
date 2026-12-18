// Regression for the project header "Manage project" menu (LOCAL STACK ONLY; fictional data; see README.md).
// The menu used to open inside the clipping .os-band header, so the lower items (History, Closeout report, Complete project) were cut off or unreachable, and opening it scrolled the header
// internally. Every permitted item must be reachable by a REAL pointer: its centre must hit the item itself (elementFromPoint + item.contains), and its box must sit inside every clipping
// ancestor and the viewport. Real clicks only (no force, no dispatchEvent, no injected CSS). Nothing is completed, saved or changed: dialogs are opened and cancelled; History is opened and left.
// Needs `seed/scenario.sh` (project "Floor projection delivery" in planning; mgr@ is its Project Manager and has all five actions). The project NAME is lengthened for the run and restored in a finally block.
//   BASE_URL=http://127.0.0.1:3000 SHOTS_DIR=/tmp/shots node os-shell-checks/project-manage-menu-flow.mjs        (SHOTS_PREFIX=before|after to label screenshots)
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, login, BASE, psql } from "./lib.mjs";

const SHOTS = process.env.SHOTS_DIR ?? "/tmp/manage-menu-shots"; mkdirSync(SHOTS, { recursive: true });
const PREFIX = process.env.SHOTS_PREFIX ?? "run";
const MANAGER = "mgr@e2e.local";
const LONG = "Fictional long-named immersive floor projection and interactive wall activation for the regional product showcase and press preview week";
const ITEMS = ["Edit details", "Change status", "History", "Closeout report", "Complete project"];
let pass = 0, fail = 0; const measures = [];
const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

const projectId = psql("select id from proj_projects where name like 'Floor projection delivery%' or name like 'Fictional long-named immersive%' order by created_at limit 1");
const originalName = psql(`select name from proj_projects where id='${projectId}'`);
const browser = await chromium.launch();

// Everything the page measures about one open menu, from the real layout.
const measure = (page) => page.evaluate(() => {
  const menu = [...document.querySelectorAll('[role="menu"]')].find((m) => !m.hasAttribute("inert") && m.closest('[data-testid="project-header"]'));
  if (!menu) return { open: false };
  const clips = (el) => { const out = []; for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) { const o = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(o.overflowX + o.overflowY)) out.push(p); } return out; };
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const items = [...menu.querySelectorAll('[role="menuitem"]')].map((it) => {
    const r = it.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const inClips = clips(it).map((c) => { const cr = c.getBoundingClientRect(); return { tag: c.className.toString().slice(0, 40) || c.tagName, within: r.top >= cr.top - 0.5 && r.bottom <= cr.bottom + 0.5 && r.left >= cr.left - 0.5 && r.right <= cr.right + 0.5 }; });
    return { label: it.firstChild?.textContent?.trim() ?? it.textContent.trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), hitOk: !!hit && it.contains(hit), inViewport: r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw, clipsOk: inClips.every((c) => c.within), clipsFailing: inClips.filter((c) => !c.within).map((c) => c.tag) };
  });
  const header = document.querySelector('[data-testid="project-header"]'); const hr = header.getBoundingClientRect(); const mr = menu.getBoundingClientRect();
  const title = header.querySelector("h1").getBoundingClientRect();
  return { open: true, items, headerBottom: Math.round(hr.bottom), menuTop: Math.round(mr.top), menuBottom: Math.round(mr.bottom), menuScrolls: menu.scrollHeight > menu.clientHeight + 1, headerScrollTop: header.scrollTop, titleTop: Math.round(title.top), pageOverflowX: document.documentElement.scrollWidth > innerWidth + 1, vh };
});
const state = (page) => page.evaluate(() => { const h = document.querySelector('[data-testid="project-header"]'); const t = h.querySelector("h1").getBoundingClientRect(); return { scrollTop: h.scrollTop, titleTop: Math.round(t.top), titleHeight: Math.round(t.height), tabsTop: Math.round(h.querySelector(".os-band-tabs")?.getBoundingClientRect().top ?? -1), overflowX: document.documentElement.scrollWidth > innerWidth + 1 }; });

async function openMenu(page) {
  const trigger = page.getByRole("button", { name: "Manage project" });
  await trigger.scrollIntoViewIfNeeded(); await trigger.click(); await page.waitForTimeout(350);
  return trigger;
}

async function scenario(name, vp, theme, tab, { phone = false, expectAllInView = true } = {}) {
  const tag = `${name}-${tab}-${theme}`;
  const ctx = await browser.newContext({ viewport: vp, hasTouch: phone, isMobile: phone }); await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme); const page = await ctx.newPage();
  await login(page, MANAGER);
  await page.goto(`${BASE}/projects/${projectId}/${tab}`, { waitUntil: "networkidle" });
  const applied = await page.evaluate(() => document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark"); ok(applied === theme, `${tag}: the ${theme} theme is really applied (page reports ${applied})`);
  if (phone) { const toggle = page.getByTestId("project-details-toggle"); if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click(); await page.waitForTimeout(250); }
  const before = await state(page);
  const trigger = await openMenu(page);
  const m = await measure(page); measures.push({ tag, ...m });
  ok(m.open, `${tag}: the menu opens`);
  if (!m.open) { await ctx.close(); return; }
  const labels = m.items.map((i) => i.label); ok(ITEMS.every((l) => labels.includes(l)), `${tag}: all five items are in the menu (${labels.join(" | ")})`);
  for (const it of m.items) {
    ok(it.hitOk, `${tag}: "${it.label}" centre hits the item itself (y ${it.top}-${it.bottom}; header ends ${m.headerBottom})`);
    if (expectAllInView) { ok(it.inViewport && it.clipsOk, `${tag}: "${it.label}" box is inside the viewport and every clipping ancestor${it.clipsFailing.length ? " (cut by " + it.clipsFailing.join(", ") + ")" : ""}`); }
  }
  ok(m.headerScrollTop === 0, `${tag}: the header did not scroll internally (scrollTop ${m.headerScrollTop})`);
  const during = await state(page); ok(during.titleTop === before.titleTop && during.tabsTop === before.tabsTop, `${tag}: title and tabs stay put while open (title ${before.titleTop}->${during.titleTop}, tabs ${before.tabsTop}->${during.tabsTop})`);
  ok(!m.pageOverflowX, `${tag}: no horizontal page overflow while open`);
  await page.screenshot({ path: `${SHOTS}/${PREFIX}-${tag}-open.png` });
  await page.keyboard.press("Escape"); await page.waitForTimeout(250);
  const after = await state(page); ok(after.scrollTop === 0 && after.titleTop === before.titleTop && after.tabsTop === before.tabsTop, `${tag}: after closing, header scrollTop ${after.scrollTop}, title and tabs unchanged`);
  await ctx.close();
}

async function keyboardAndDialogs(vp, tab) {
  const tag = `kbd-${tab}`;
  const ctx = await browser.newContext({ viewport: vp }); const page = await ctx.newPage(); await login(page, MANAGER);
  await page.goto(`${BASE}/projects/${projectId}/${tab}`, { waitUntil: "networkidle" });
  const before = await state(page); const trigger = await openMenu(page);
  const focusedLabel = () => page.evaluate(() => document.activeElement?.textContent?.trim().split("\n")[0] ?? "");
  const first = await focusedLabel(); ok(/Edit details/.test(first), `${tag}: opening focuses the first item (${first})`);
  await page.keyboard.press("ArrowDown"); ok(/Change status/.test(await focusedLabel()), `${tag}: ArrowDown moves to the next item`);
  await page.keyboard.press("End"); ok(/Complete project/.test(await focusedLabel()), `${tag}: End goes to the last item`);
  let s = await state(page); ok(s.scrollTop === 0 && s.titleTop === before.titleTop, `${tag}: after End the header has not scrolled (scrollTop ${s.scrollTop}, title ${before.titleTop}->${s.titleTop})`);
  await page.keyboard.press("ArrowDown"); ok(/Edit details/.test(await focusedLabel()), `${tag}: ArrowDown wraps to the first`);
  await page.keyboard.press("ArrowUp"); ok(/Complete project/.test(await focusedLabel()), `${tag}: ArrowUp wraps to the last`);
  await page.keyboard.press("Home"); ok(/Edit details/.test(await focusedLabel()), `${tag}: Home goes to the first item`);
  await page.keyboard.press("Escape"); await page.waitForTimeout(250);
  ok(await trigger.evaluate((el) => el === document.activeElement), `${tag}: Escape returns focus to the Manage project button`);
  s = await state(page); ok(s.scrollTop === 0 && s.titleTop === before.titleTop, `${tag}: after Home then Escape the header has not scrolled (scrollTop ${s.scrollTop}, title ${before.titleTop}->${s.titleTop})`);
  // outside click and reopening
  await openMenu(page); await page.mouse.click(5, 600); await page.waitForTimeout(250);
  ok(!(await measure(page)).open, `${tag}: an outside click closes the menu`);
  await openMenu(page); ok((await measure(page)).open, `${tag}: it reopens`); await page.keyboard.press("Escape"); await page.waitForTimeout(200);
  // a normal dialog opens and cancels (nothing is saved)
  await openMenu(page); await page.getByRole("menuitem", { name: /^Edit details/ }).click(); await page.waitForTimeout(500);
  const dialog = page.getByRole("dialog"); ok((await dialog.count()) >= 1 && (await dialog.first().isVisible()), `${tag}: Edit details opens its dialog`);
  await page.screenshot({ path: `${SHOTS}/${PREFIX}-${tag}-dialog.png` });
  await dialog.first().getByRole("button", { name: /cancel/i }).click(); await page.waitForTimeout(400);
  ok((await page.getByRole("dialog").count()) === 0 || !(await page.getByRole("dialog").first().isVisible()), `${tag}: Cancel closes the dialog`);
  ok(psql(`select name from proj_projects where id='${projectId}'`) === LONG, `${tag}: nothing was saved (name unchanged)`);
  // a lower link, by a real click: History (the item the live QA found partly hidden)
  await openMenu(page); await page.getByRole("menuitem", { name: /^History/ }).click();
  await page.waitForURL(/\/history$/, { timeout: 15000 }).catch(() => {});
  ok(/\/history$/.test(new URL(page.url()).pathname), `${tag}: a real click on History opens the History page (${new URL(page.url()).pathname})`);
  await ctx.close();
}

try {
  psql(`update proj_projects set name='${LONG}' where id='${projectId}'`);
  const WRAP = { width: 1363, height: 936 }, WIDE = { width: 1920, height: 1080 };
  for (const tab of ["delivery", "work", "plan"]) {
    await scenario("wrap1363", WRAP, "dark", tab);
    await scenario("wide1920", WIDE, "dark", tab);
  }
  await scenario("wrap1363", WRAP, "light", "plan");
  await scenario("wide1920", WIDE, "light", "delivery");
  for (const theme of ["dark", "light"]) for (const tab of ["delivery", "work", "plan"]) await scenario("phone390", { width: 390, height: 844 }, theme, tab, { phone: true });
  await scenario("tablet768", { width: 768, height: 1024 }, "dark", "delivery");
  await scenario("tablet768", { width: 768, height: 1024 }, "light", "plan");
  // a short viewport: the menu may scroll inside itself, but every item must be reachable by a real click on it
  {
    const tag = "short1363x520-work"; const ctx = await browser.newContext({ viewport: { width: 1363, height: 520 } }); const page = await ctx.newPage(); await login(page, MANAGER);
    await page.goto(`${BASE}/projects/${projectId}/work`, { waitUntil: "networkidle" }); await openMenu(page);
    const m0 = await measure(page); measures.push({ tag, ...m0 });
    ok(m0.open && m0.headerScrollTop === 0, `${tag}: opens; header scrollTop ${m0.headerScrollTop}`);
    for (const label of ITEMS) {
      const item = page.getByRole("menuitem", { name: new RegExp(`^${label}`) }); await item.scrollIntoViewIfNeeded(); await page.waitForTimeout(100);
      const m = await measure(page); const it = m.items.find((i) => i.label === label);
      ok(!!it && it.hitOk && it.inViewport, `${tag}: "${label}" reachable after scrolling the menu (hit ${it?.hitOk}, in viewport ${it?.inViewport}, menu scrolls ${m.menuScrolls})`);
    }
    await page.screenshot({ path: `${SHOTS}/${PREFIX}-${tag}-open.png` }); await ctx.close();
  }
  for (const tab of ["delivery", "work", "plan"]) await keyboardAndDialogs({ width: 1363, height: 936 }, tab);
  // Tracker rows: the Tracker table still renders its rows (no row lost) with the menu closed and open
  {
    const ctx = await browser.newContext({ viewport: { width: 1363, height: 936 } }); const page = await ctx.newPage(); await login(page, MANAGER);
    await page.goto(`${BASE}/projects/${projectId}/delivery`, { waitUntil: "networkidle" });
    const snap = () => page.evaluate(() => { const m = document.querySelector("main"); const header = document.querySelector('[data-testid="project-header"]'); const body = [...m.querySelectorAll("tr, [role=row], li")].filter((e) => !header.contains(e)).length; return { rows: body, text: m.innerText.replace(/\s+/g, " ").length - header.innerText.replace(/\s+/g, " ").length }; });
    const n0 = await snap(); await openMenu(page); const n1 = await snap(); await page.keyboard.press("Escape"); await page.waitForTimeout(200); const n2 = await snap();
    ok(n0.rows > 0, `tracker: the page has rows to lose (${n0.rows})`);
    ok(n0.rows === n1.rows && n1.rows === n2.rows && n0.text === n2.text, `tracker: rows and content unchanged by opening and closing the menu (rows ${n0.rows}/${n1.rows}/${n2.rows})`);
    await ctx.close();
  }
} finally {
  // Cleanup only. An unexpected error from the try block keeps propagating with its own stack; nothing here exits the process or prints a summary.
  try { psql(`update proj_projects set name='${originalName.replace(/'/g, "''")}' where id='${projectId}'`); console.log("RESTORED name:", psql(`select name from proj_projects where id='${projectId}'`)); } catch (e) { process.exitCode = 1; console.log("CLEANUP FAILED (name not restored):", e.message); }
  try { writeFileSync(`${SHOTS}/${PREFIX}-measurements.json`, JSON.stringify(measures, null, 1)); } catch (e) { process.exitCode = 1; console.log("CLEANUP FAILED (measurements not written):", e.message); }
  try { await browser.close(); } catch (e) { process.exitCode = 1; console.log("CLEANUP FAILED (browser not closed):", e.message); }
}
// Reached only after the whole flow completed and cleanup ran.
console.log(`RESULT pass=${pass} fail=${fail}`);
if (fail) process.exitCode = 1;
