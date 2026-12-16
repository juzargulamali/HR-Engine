// Nested Escape, unsaved typing and pointer access in the Sales enquiry side panel. READ-ONLY: it types into a field but never saves (every run ends by discarding or leaving the page). LOCAL STACK ONLY.
//   node panel-escape.mjs   (OUT=/tmp/c1/work/r2/out)
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const OUT = process.env.OUT ?? "/tmp/c1/work/r2/out"; mkdirSync(OUT, { recursive: true });
const oppId = psql(`select id from crm_opportunities where title like 'Fictional new enquiry%' limit 1`);
const before = psql(`select (select count(*) from crm_opportunities)||'/'||(select count(*) from crm_opportunity_updates)`.replace("crm_opportunity_updates", "crm_proposals"));
const report = []; let fails = 0;
const rec = (id, info, fail) => { report.push({ id, info, fail }); if (fail) { fails++; console.log(`FAIL ${id}: ${fail}`); } };
const browser = await chromium.launch();
const TYPED = "Fictional unsaved note (panel-escape check)";
const panelState = (page) => page.evaluate(() => ({ panel: !!document.querySelector("aside[role=dialog]"), openParam: new URL(location.href).searchParams.get("open"), menu: !!document.querySelector('[role=menu]:not([inert])'), dialogOpen: !!document.querySelector("dialog[open]"), roleDialogs: document.querySelectorAll("[role=dialog],[role=alertdialog]").length, active: (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || document.activeElement?.tagName || "").trim().slice(0, 40) }));
async function fresh(w, h, touch) {
  const page = await newPage(browser, { width: w, height: h }, "light", touch ? { hasTouch: true, isMobile: true } : {});
  const dialogs = []; page.dialogs = dialogs; page.dialogMode = "accept";
  page.on("dialog", async (d) => { dialogs.push({ type: d.type(), message: d.message() }); if (page.dialogMode === "dismiss") await d.dismiss(); else await d.accept(); });
  await login(page, "ceo@e2e.local");
  await page.goto(`${BASE}/sales/opportunities?status=all&open=${oppId}`, { waitUntil: "networkidle" });
  await page.locator("aside[role=dialog]").first().waitFor({ state: "visible" });
  await page.waitForTimeout(300);
  return page;
}
try {
  for (const [w, h, touch] of [[1366, 900, false], [390, 844, true]]) {
    const tag = `${w}x${h}${touch ? "-touch" : ""}`;
    // ---- 1. Escape with the "More actions" menu open closes only the menu
    let page = await fresh(w, h, touch);
    await page.getByRole("button", { name: "More actions" }).click(); await page.waitForTimeout(150);
    let s = await panelState(page); const menuOpened = s.menu;
    await page.keyboard.press("Escape"); await page.waitForTimeout(250); s = await panelState(page);
    rec(`${tag} 1 Escape closes only the menu`, { menuWasOpen: menuOpened, after: s }, !menuOpened ? "menu did not open" : s.menu ? "menu still open" : !s.panel || !s.openParam ? "panel closed too" : null);
    await page.keyboard.press("Escape"); await page.waitForTimeout(400); s = await panelState(page);
    rec(`${tag} 1b second Escape (no menu, no edits) closes the panel`, s, s.panel || s.openParam ? "panel still open" : null);
    await page.context().close();

    // ---- 2. Escape with a dialog open closes only the dialog
    page = await fresh(w, h, touch);
    await page.getByRole("button", { name: "More actions" }).click(); await page.waitForTimeout(150);
    await page.getByRole("menuitem", { name: /Put on hold/ }).click(); await page.waitForTimeout(400);
    s = await panelState(page);
    const dlg = await page.evaluate(() => { const d = document.querySelector("dialog[open]") ?? [...document.querySelectorAll("[role=dialog]")].find((x) => x.tagName !== "ASIDE"); return d ? { tag: d.tagName.toLowerCase(), native: d.tagName === "DIALOG", label: d.getAttribute("aria-label") || d.querySelector("h1,h2,h3")?.textContent?.trim().slice(0, 40) } : null; });
    await page.screenshot({ path: `${OUT}/panel-escape-dialog-open-${tag}.png` });
    await page.keyboard.press("Escape"); await page.waitForTimeout(400); const s2 = await panelState(page);
    const dlgGone = await page.evaluate(() => !document.querySelector("dialog[open]"));
    rec(`${tag} 2 Escape closes only the dialog`, { dialogFound: dlg, before: s, after: s2, dialogGone: dlgGone }, !dlg ? "no dialog opened (cannot test)" : !dlgGone ? "dialog still open" : !s2.panel || !s2.openParam ? "panel closed too" : null);
    await page.context().close();

    // ---- 3. Unsaved typing: Escape / Close ask to discard; cancel keeps panel and text; confirm closes. Nothing is saved.
    page = await fresh(w, h, touch);
    await page.getByRole("tab", { name: "Proposals & files" }).click(); await page.waitForTimeout(200);
    const ta = page.locator("aside[role=dialog] [role=tabpanel]:not([hidden]) textarea").first();
    await ta.scrollIntoViewIfNeeded(); await ta.fill(TYPED); await page.waitForTimeout(250);
    page.dialogMode = "dismiss"; page.dialogs.length = 0;
    await ta.focus(); await page.keyboard.press("Escape"); await page.waitForTimeout(350);
    s = await panelState(page); let kept = await ta.inputValue().catch(() => null);
    rec(`${tag} 3a Escape with unsaved text asks; Cancel keeps panel + text`, { confirm: [...page.dialogs], state: s, textKept: kept === TYPED }, page.dialogs.length !== 1 ? `${page.dialogs.length} confirm prompts` : !s.panel || !s.openParam ? "panel closed despite cancel" : kept !== TYPED ? `text lost (${JSON.stringify(kept)})` : null);
    page.dialogs.length = 0;
    await page.getByRole("button", { name: "Close details" }).click(); await page.waitForTimeout(350);
    s = await panelState(page); kept = await ta.inputValue().catch(() => null);
    rec(`${tag} 3b Close button with unsaved text asks; Cancel keeps panel + text`, { confirm: [...page.dialogs], state: s, textKept: kept === TYPED }, page.dialogs.length !== 1 ? `${page.dialogs.length} confirm prompts` : !s.panel || !s.openParam ? "panel closed despite cancel" : kept !== TYPED ? "text lost" : null);
    page.dialogs.length = 0;
    // pointer access to a visible list link while the panel is open, with unsaved text: asks, and Cancel keeps it all
    const linkInfo = await page.evaluate((cur) => { const vis = [...document.querySelectorAll("main a[href*='open='], #main-content a[href*='open=']")].filter((a) => !a.closest("aside") && !a.href.includes(cur)); for (const a of vis) { a.scrollIntoView({ block: "center" }); const r = a.getBoundingClientRect(); if (r.width < 2 || r.right > innerWidth || r.left < 0 || r.bottom > innerHeight || r.top < 0) continue; const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (el && (a === el || a.contains(el))) { a.setAttribute("data-pe-link", "1"); return { href: a.getAttribute("href"), text: a.textContent.trim().slice(0, 40), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; } } return null; }, oppId);
    if (!linkInfo) rec(`${tag} 3c visible list link while panel open`, { note: touch ? "not applicable: the panel covers the whole screen on a phone" : "" }, touch ? null : "no visible clickable list link");
    else {
      await page.locator("[data-pe-link]").click(); await page.waitForTimeout(400); s = await panelState(page); kept = await ta.inputValue().catch(() => null);
      rec(`${tag} 3c list link click with unsaved text: asks, Cancel stays`, { link: linkInfo, confirm: [...page.dialogs], state: s, textKept: kept === TYPED }, page.dialogs.length !== 1 ? `${page.dialogs.length} prompts` : s.openParam !== oppId ? `navigated to ${s.openParam} despite cancel` : kept !== TYPED ? "text lost" : null);
    }
    page.dialogs.length = 0; page.dialogMode = "accept";
    await ta.focus(); await page.keyboard.press("Escape"); await page.waitForTimeout(500); s = await panelState(page);
    rec(`${tag} 3d Escape with unsaved text, Confirm discards and closes`, { confirm: [...page.dialogs], state: s }, page.dialogs.length !== 1 ? `${page.dialogs.length} prompts` : s.panel || s.openParam ? "panel still open after confirming" : null);
    await page.context().close();

    // ---- 4. pointer access to the visible list with a clean panel: clicking another row's link switches the panel (desktop) or is covered (phone)
    page = await fresh(w, h, touch); page.dialogMode = "dismiss";
    const li = await page.evaluate((cur) => { for (const a of document.querySelectorAll("#main-content a[href*='open=']")) { if (a.closest("aside") || a.href.includes(cur)) continue; a.scrollIntoView({ block: "center" }); const r = a.getBoundingClientRect(); if (r.width < 2 || r.right > innerWidth || r.left < 0 || r.bottom > innerHeight || r.top < 0) continue; const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (el && (a === el || a.contains(el))) { a.setAttribute("data-pe-link", "1"); return { href: a.getAttribute("href"), text: a.textContent.trim().slice(0, 40), box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] }; } } return null; }, oppId);
    if (!li) rec(`${tag} 4 click a visible list link with the panel open`, { note: "panel covers the list" }, touch ? null : "no visible clickable list link at desktop width");
    else {
      const want = new URL(li.href, BASE).searchParams.get("open");
      await page.locator("[data-pe-link]").click(); await page.waitForTimeout(700); s = await panelState(page);
      rec(`${tag} 4 click a visible list link with the panel open`, { link: li, state: s, prompts: page.dialogs.length }, s.openParam !== want ? `open=${s.openParam}, wanted ${want}` : !s.panel ? "panel gone" : page.dialogs.length ? "unexpected discard prompt" : null);
    }
    await page.context().close();
  }
} finally { await browser.close(); }
const after = psql(`select (select count(*) from crm_opportunities)||'/'||(select count(*) from crm_proposals)`);
rec("db unchanged (opportunities/proposals counts)", { before, after }, before !== after ? "row counts changed" : null);
writeFileSync(`${OUT}/panel-escape.json`, JSON.stringify({ generatedAt: new Date().toISOString(), report }, null, 1));
for (const r of report) console.log(`${r.fail ? "FAIL" : "ok  "} ${r.id} ${JSON.stringify(r.info)}`.slice(0, 500));
console.log(`\n${report.length} checks, ${fails} failed`);
process.exit(fails ? 1 : 0);
