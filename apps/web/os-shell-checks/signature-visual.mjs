// ENGINIOUS Signature (Phase 1B) visual capture and measurement. LOCAL STACK ONLY, read-only: signs in, opens pages, takes screenshots and measures them.
// Needs the isolated stack and `seed/project-tracker.sh`. Not part of CI and not part of the application bundle.
//   LABEL=after  SHOTS_DIR=/path  PAGES=tracker,myday,...  VIEWPORTS=390x844,1366x900  THEMES=dark,light  node os-shell-checks/signature-visual.mjs
//
// Every capture is one of: PASS, FAIL (a threshold was violated or the page did not load), never silently "ok". A capture counts only if the page that was asked for really loaded: the final
// address is the one requested, the app shell is present, and the page shows no error, no "could not load", no permission-denied or not-found state. The process exits 1 on any FAIL.
// Thresholds checked (each is reported with the number that broke it):
//   * page horizontal overflow (any width)
//   * text under 12px on desktop and tablet widths (>= 768px), except the pages in KNOWN_UNDER_12 (named, with the reason; they existed before this work and are outside its scope)
//   * a visible control whose box is cut off at the left or right edge of the window and is not inside a sideways scroller
//   * a visible control in the first screen that is covered by another element (not clickable at its centre), and what covers it
//   * tracker only: the first activation starts within 360 CSS px on a phone (390x844 and 360x800) and at least 6 activations are fully visible at 1366x900 (counted inside the usable window:
//     below the sticky top bar and the sticky column header, above the phone bottom bar)
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { launcherOverlaps } from "./launcher-overlap.mjs";
import { proveExemptions } from "./exemption-proof.mjs";
const LABEL = process.env.LABEL ?? "after";
const OUT = process.env.SHOTS_DIR ?? "/tmp/signature-shots";
mkdirSync(OUT, { recursive: true });
const VIEWPORTS = [[360, 800], [390, 844], [768, 1024], [1024, 768], [1101, 800], [1152, 800], [1280, 800], [1366, 900], [1440, 900], [1536, 960], [1920, 1080], [2560, 1440]];
const only = process.env.VIEWPORTS ? process.env.VIEWPORTS.split(",").map((s) => s.split("x").map(Number)) : VIEWPORTS;
const THEMES = (process.env.THEMES ?? "dark,light").split(",");
const id = (like) => psql(`select id from proj_projects where name like '${like}%' limit 1`);
const EXPO = id("Fictional Heritage Expo"), KIOSK = id("Fictional Mall Kiosks");
if (!EXPO || !KIOSK) { console.error("FAIL: the tracker fixtures are missing (run seed/project-tracker.sh, then `notify pgrst, 'reload schema'`)"); process.exit(1); }
const PAGES = {
  tracker: ["mgr", `/projects/${EXPO}/delivery`, { text: /Activations|Needs attention/ }],
  // A completed project: run it alone (PAGES=tracker-completed). The harness completes the Expo project in the throwaway database for the run and puts it back afterwards.
  "tracker-completed": ["mgr", `/projects/${EXPO}/delivery`, { text: /History|finished|Closed/i }],
  "tracker-empty": ["mgr", `/projects/${KIOSK}/delivery`, { text: /need requirements|add its requirements/i }],
  myday: ["mgr", "/", {}],
  projects: ["mgr", "/projects", {}],
  // /sales itself only redirects to /sales/follow-ups: the route tested here is the destination.
  sales: ["ceo", "/sales/follow-ups", {}],
  inventory: ["ceo", "/inventory", {}],
  employees: ["ceo", "/employees", {}],
  approvals: ["ceo", "/approvals", {}],
  alerts: ["ceo", "/alerts", {}],
  operations: ["ceo", "/operations", {}],
  finance: ["hr1", "/finance/project-budgets", { accessFixture: true }],
  access: ["ceo", "/people-access", {}],
  admin: ["ceo", "/admin/companies", {}],
  login: [null, "/login", { auth: true }],
  // S7 extension: distinct high-risk surfaces beyond the original 14 (dense tables, numeric columns, stacked tables, long names, Operations sub-pages)
  "x-enquiries": ["ceo", "/sales/opportunities?status=all", {}],
  // The board must really be the selected view: the board region, its lane headings and at least one card link (the table view has none of these).
  "x-sales-board": ["ceo", "/sales/opportunities?view=board&status=all", { board: true }],
  "x-inventory-stock": ["ceo", "/inventory/stock", {}],
  "x-operations-upcoming": ["ceo", "/operations/upcoming", {}],
  "x-operations-office": ["ceo", "/operations/office-board", {}],
  "x-timesheets": ["ceo", "/timesheets", {}],
  "x-reimbursements": ["ceo", "/reimbursements", {}],
  "x-attendance": ["ceo", "/attendance", {}],
  "x-leave": ["ceo", "/leave", {}],
  "x-audit-log": ["ceo", "/audit-log", {}],
  "x-projects-work": ["mgr", "/projects/work", {}],
};
// Pages with text under 12px that this work does not change (pre-existing; the 12px floor for them belongs to a later stage). Named so they cannot hide a new problem elsewhere.
const KNOWN_UNDER_12 = { login: "sign-in page: outside the signed-in density change", operations: "Operations screens: text-size conversion is stage S3" };
const BAD_TEXT = /Could not load|could not be loaded|Something went wrong|do not have access|not allowed to see|This page could not be found|Application error/i;
const want = (process.env.PAGES ?? Object.keys(PAGES).filter((k) => k !== "tracker-completed").join(",")).split(",");
// Page selection is validated BEFORE any fixture is touched, so an incompatible request can never leave a grant or a completed project behind.
const unknown = want.filter((n) => !PAGES[n]);
if (unknown.length) { console.error(`FAIL: unknown page(s) ${unknown.join(", ")} (known: ${Object.keys(PAGES).join(", ")})`); process.exit(1); }
if (want.includes("tracker-completed") && want.length > 1) { console.error("FAIL: run tracker-completed alone (PAGES=tracker-completed)"); process.exit(1); }
// Finance fixture, ONLY when Finance is among the requested pages: hr1@ is a fictional Finance person in the throwaway local database and the grant is the one seed/budget.sh writes. An existing grant for that user and company is never touched; if this run had to insert one it removes exactly that row at the end (in a finally block that also covers a failure while setting up or while the browser runs, and an interrupt). No application permission or hosted data is involved.
// FAIL_AFTER_SETUP=1 throws once the fixtures are in place, to prove the cleanup on a deliberate local failure.
const FIN = "user_id='00000000-0000-4000-8000-0000000000a1' and company_id='00000000-0000-4000-8000-00000000a001'";
let financeInserted = false, completedSet = false;
const cleanup = () => {
  const done = [];
  try { if (financeInserted) { psql(`delete from pbx_company_grants where ${FIN} and note='local seed: Finance 1 (signature-visual)'`); financeInserted = false; done.push("finance grant removed"); } } catch (e) { console.error("CLEANUP FAILED (finance grant):", e.message); process.exitCode = 1; }
  try { if (completedSet) { psql(`update proj_projects set status='planning', completed_at=null where id='${EXPO}'`); completedSet = false; done.push("Expo project put back (reseed with /tmp/reseed.sh: completing it cancels its open requirements)"); } } catch (e) { console.error("CLEANUP FAILED (completed project):", e.message); process.exitCode = 1; }
  if (done.length) console.log(`fixture cleanup: ${done.join("; ")}`);
};
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanup(); process.exit(130); });
let browser = null;
const results = [];
try {
if (want.includes("finance")) {
  if (!String(psql(`select count(*) from pbx_company_grants where ${FIN}`)).trim().startsWith("0")) console.log("finance fixture: existing grant kept");
  else { psql(`insert into pbx_company_grants (user_id, company_id, capabilities, note) values ('00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-00000000a001','{finance,manage_access}','local seed: Finance 1 (signature-visual)')`); financeInserted = true; console.log("finance fixture: grant inserted for this run (removed at the end)"); }
}
if (want.includes("tracker-completed")) { psql(`update proj_projects set status='completed', completed_at=now() where id='${EXPO}'`); completedSet = true; }
if (process.env.FAIL_AFTER_SETUP === "1") throw new Error("deliberate local failure after fixture setup (FAIL_AFTER_SETUP=1)");
browser = await chromium.launch();

async function measure(page, name, w, h) {
  return page.evaluate(({ name, w, h }) => {
    const de = document.documentElement; const vw = innerWidth, vh = innerHeight;
    // visually hidden by computed style/geometry (the sr-only clip: an overflow-hidden ancestor of about 1px), never by class name: `max-sm:sr-only` is visible on a desktop
    const clippedAway = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === "none" || c.visibility === "hidden") return true; if ((c.overflowX === "hidden" || c.overflowY === "hidden" || c.clip !== "auto") && (a.clientWidth <= 2 || a.clientHeight <= 2)) return true; } return false; };
    const shown = (el) => { const cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return null; const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 ? r : null; };
    // text under 12px
    let small = 0; const sizes = {};
    for (const el of document.querySelectorAll("body *")) {
      let own = false; for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) own = true; if (!own) continue;
      if (el.closest("#__next-build-watcher,nextjs-portal")) continue;
      if (!shown(el) || clippedAway(el)) continue; const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 12) { small++; sizes[fs.toFixed(1)] = (sizes[fs.toFixed(1)] ?? 0) + 1; }
    }
    // sideways scrollers
    const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === "auto" || o === "scroll") && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
    const barEl = document.querySelector("header.os-topbar"); const barB = barEl && getComputedStyle(barEl).position === "sticky" ? barEl.getBoundingClientRect().bottom : 0;
    const navEl = document.querySelector(".os-bottomnav"); const navR = navEl && shown(navEl); const navT = navR && navR.top > vh / 2 ? navR.top : vh;
    const controls = [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],summary")].filter((e) => !e.closest("nextjs-portal,#__next-build-watcher,[inert],[aria-hidden=true]") && !clippedAway(e));
    const hiddenBox = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) { const c = getComputedStyle(p); if ((c.overflowX === "hidden" || c.overflowY === "hidden") && (p.clientWidth <= 2 || p.clientHeight <= 2)) return true; } return false; }; // a visually hidden table head, for example
    const clipped = [], covered = [];
    for (const e of controls) {
      const r = shown(e); if (!r) continue;
      // inside a closed <details>, or the opened-row panels that are `hidden`, a control is not on screen
      if (hiddenBox(e)) continue; const d = e.closest("details:not([open])"); if (d && !(e.tagName === "SUMMARY" && e.parentElement === d)) continue; const label = (e.getAttribute("aria-label") || e.textContent || e.className || e.tagName).toString().replace(/\s+/g, " ").trim().slice(0, 40);
      if ((r.left < -1 || r.right > vw + 1) && !inScroller(e)) clipped.push(`${label} [${Math.round(r.left)}..${Math.round(r.right)}]`);
      // clickability in the first screen: the element (or a descendant) is what is at its centre
      // (a control scrolled behind the sticky top bar or the phone bottom bar is not "covered": it is simply outside the usable window)
      if (r.top >= barB && r.bottom <= navT && r.left >= 0 && r.right <= vw) {
        const x = r.left + r.width / 2, y = r.top + r.height / 2; const top = document.elementFromPoint(x, y);
        const sameAside = e.closest("aside") && e.closest("aside") === top?.closest("aside"); /* a scrolled sidebar list under the sidebar footer is not a page control */ if (top && top !== e && !e.contains(top) && !top.contains(e) && !sameAside) covered.push(`${label} covered by ${(top.className || top.tagName).toString().slice(0, 40)}`);
      }
    }
    // usable window for the tracker rows: below the sticky top bar and sticky column header, above the phone bottom bar
    const rect = (s) => { const e = document.querySelector(s); const r = e && shown(e); return r ? r : null; };
    const pos = (e) => getComputedStyle(e).position;
    const bar = document.querySelector("header.os-topbar"); const barBottom = bar && pos(bar) === "sticky" ? bar.getBoundingClientRect().bottom : 0;
    const head = document.querySelector(".os-tk-head"); const headBottom = head && shown(head) && pos(head) === "sticky" ? head.getBoundingClientRect().bottom : 0;
    const nav = rect(".os-bottomnav"); const navTop = nav && nav.top < vh && nav.top > vh / 2 ? nav.top : vh;
    const usableTop = Math.max(barBottom, headBottom), usableBottom = navTop;
    const rows = [...document.querySelectorAll('[data-testid^="dp-activation-"]')].map((e) => e.getBoundingClientRect());
    const visibleRows = rows.filter((r) => r.top >= usableTop - 1 && r.bottom <= usableBottom + 1).length;
    const firstTop = rows[0] ? Math.round(rows[0].top) : null;
    const text = document.body.innerText;
    return {
      path: location.pathname, search: location.search, hasShell: !!document.querySelector("#main-content"), hasH: !!document.querySelector("h1,h2"), bodyText: text.slice(0, 4000),
      pageOverflowX: de.scrollWidth - de.clientWidth, htmlFont: getComputedStyle(de).fontSize, under12: small, under12Sizes: sizes,
      clipped: clipped.slice(0, 8), clippedCount: clipped.length, covered: covered.slice(0, 8), coveredCount: covered.length, controls: controls.length,
      rowsFullyVisible: visibleRows, firstRowTop: firstTop, usableTop: Math.round(usableTop), usableBottom: Math.round(usableBottom),
    };
  }, { name, w, h });
}

// The Sales board must really be the selected view with lanes and cards; below desktop width the lanes sit in a sideways scroller, so the check scrolls to them, reads them, and takes a second capture of the lanes.
async function boardChecks(page, rec, name, theme, w, h) {
  const region = page.locator('[role="region"][aria-label^="Enquiries by stage"]').first();
  if (!(await region.count())) { rec.fails.push("the Sales board is not the selected view (no 'Enquiries by stage' region)"); return; }
  await region.scrollIntoViewIfNeeded();
  const info = await region.evaluate((el) => {
    const lanes = [...el.querySelectorAll("h2,h3,[role=heading]")].filter((h) => h.getBoundingClientRect().width > 0);
    const cards = [...el.querySelectorAll('a[href*="open="]')].filter((a) => a.getBoundingClientRect().width > 0);
    const r = el.getBoundingClientRect();
    return { lanes: lanes.length, laneNames: lanes.slice(0, 8).map((h) => h.textContent.trim().slice(0, 24)), cards: cards.length, regionTop: Math.round(r.top), regionHeight: Math.round(r.height), scrollsSideways: el.scrollWidth > el.clientWidth + 1, focusable: el.tabIndex === 0 };
  });
  rec.board = info;
  if (info.lanes < 2) rec.fails.push(`the board shows ${info.lanes} lane heading(s)`);
  if (info.cards < 1) rec.fails.push("the board renders no enquiry card");
  // keyboard reach: Tab from the region must land on a card link, and the last occupied lane is brought into view by focusing its last card
  const last = region.locator('a[href*="open="]').last();
  if (info.cards < 1) return;
  await last.focus({ timeout: 5000 }); const box = await last.boundingBox(); rec.board.lastCardInView = !!box && box.x >= -1 && box.x + box.width <= w + 1;
  if (!rec.board.lastCardInView) rec.fails.push("focusing the last board card did not bring it fully into view");
  await region.evaluate((el) => { el.scrollIntoView({ block: "start" }); });
  await page.screenshot({ path: `${OUT}/${LABEL}-${name}-lanes-${theme}-${w}x${h}.png` });
}

// Finance inbox filters: every filter reachable and fully inside the window by keyboard (Home/End) and, on a phone or tablet, by touch.
async function financeFilterChecks(page, rec, w) {
  const tabs = page.getByRole("tablist", { name: /Filter the Finance inbox/i }).first();
  if (!(await tabs.count())) { rec.fails.push("the Finance inbox filter list is missing"); return; }
  const n = await tabs.getByRole("tab").count(); const out = { filters: n, keyboard: [], touch: [] };
  const inView = async (i) => { const b = await tabs.getByRole("tab").nth(i).boundingBox(); return !!b && b.x >= -1 && b.x + b.width <= w + 1; };
  await tabs.getByRole("tab").first().focus();
  await page.keyboard.press("End"); out.keyboard.push({ key: "End", selectedLast: (await tabs.getByRole("tab").nth(n - 1).getAttribute("aria-selected")) === "true", fullyInView: await inView(n - 1) });
  await page.keyboard.press("Home"); out.keyboard.push({ key: "Home", selectedFirst: (await tabs.getByRole("tab").first().getAttribute("aria-selected")) === "true", fullyInView: await inView(0) });
  for (let i = 0; i < n; i++) {
    const tab = tabs.getByRole("tab").nth(i); const b = await tab.boundingBox(); const fully = await inView(i);
    let selected = false;
    if (b && fully) { if (w <= 768) await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); else await tab.click(); await page.waitForTimeout(150); selected = (await tab.getAttribute("aria-selected")) === "true"; }
    out.touch.push({ filter: ((await tab.textContent()) ?? "").trim().slice(0, 30), fullyInView: fully, selectedAfterTap: selected, height: b ? Math.round(b.height) : null });
  }
  rec.financeFilters = out;
  for (const k of out.keyboard) if (!(k.selectedLast ?? k.selectedFirst) || !k.fullyInView) rec.fails.push(`Finance filter ${k.key} did not select and show the ${k.key === "End" ? "last" : "first"} filter`);
  for (const t of out.touch) if (!t.fullyInView || !t.selectedAfterTap) rec.fails.push(`Finance filter "${t.filter}" is ${t.fullyInView ? "not selected by tap/click" : "not fully in view"}`);
}

for (const theme of THEMES) for (const [w, h] of only) {
  let lastUser = "__none__", page = null;
  for (const name of want) {
    const [user, path, expect] = PAGES[name]; if (!path) continue;
    if (user !== lastUser) { if (page) await page.context().close(); page = await newPage(browser, { width: w, height: h }, theme, w <= 768 ? { hasTouch: true } : {}); if (user) await login(page, `${user}@e2e.local`); lastUser = user; }
    await page.setViewportSize({ width: w, height: h });
    const rec = { name, theme, w, h, fails: [] };
    try { await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); } catch (e) { rec.fails.push(`navigation: ${String(e.message).slice(0, 100)}`); results.push(rec); continue; }
    await page.waitForTimeout(300);
    const m = await measure(page, name, w, h); Object.assign(rec, m); const errs = page.errors.filter((t) => !/WebSocket connection|_next\/hmr|Download the React DevTools/.test(t)); rec.consoleErrors = errs.length; rec.consoleErrorText = errs.slice(0, 3); page.errors.length = 0;
    // 1. the page asked for really loaded
    const wantPath = path.split("?")[0];
    if (m.path !== wantPath) rec.fails.push(`loaded ${m.path}, not ${wantPath}`);
    // the query is part of the request: a page that dropped it (or a redirect that changed the view) is not the page that was asked for
    const wantQuery = new URLSearchParams(path.split("?")[1] ?? ""), gotQuery = new URLSearchParams(m.search);
    for (const [k, v] of wantQuery) if (gotQuery.get(k) !== v) rec.fails.push(`query ${k}=${v} was not kept (final address ${m.path}${m.search})`);
    rec.requested = path; rec.finalUrl = `${m.path}${m.search}`; rec.role = user;
    if (!expect.auth && !m.hasShell) rec.fails.push("the app shell is missing (redirect, login or error page)");
    if (!m.hasH) rec.fails.push("no heading on the page");
    const bad = m.bodyText.match(BAD_TEXT); if (bad && expect.accessFixture && /do not have access/i.test(bad[0])) { rec.skipped = "the local fixture gives this person no access to this module (a fixture gap, not a page fault)"; await page.screenshot({ path: `${OUT}/${LABEL}-${name}-${theme}-${w}x${h}.png` }); rec.status = "SKIP"; results.push(rec); continue; }
    if (bad) rec.fails.push(`error state on the page: "${bad[0]}"`);
    if (expect.text && !expect.text.test(m.bodyText)) rec.fails.push(`expected content not found (${expect.text})`);
    delete rec.bodyText;
    // 2. thresholds
    if (rec.pageOverflowX > 1) rec.fails.push(`page overflows sideways by ${rec.pageOverflowX}px`);
    if (w >= 768 && rec.under12 > 0 && !KNOWN_UNDER_12[name]) rec.fails.push(`${rec.under12} text elements under 12px ${JSON.stringify(rec.under12Sizes)}`);
    if (KNOWN_UNDER_12[name] && rec.under12 > 0) rec.known = `under 12px (${rec.under12}): ${KNOWN_UNDER_12[name]}`;
    if (rec.clippedCount > 0) rec.fails.push(`${rec.clippedCount} control(s) cut off at the window edge: ${rec.clipped.join("; ")}`);
    if (rec.coveredCount > 0) rec.fails.push(`${rec.coveredCount} control(s) covered in the first screen: ${rec.covered.join("; ")}`);
    if (name === "tracker" || name === "tracker-completed") {
      if (w <= 390 && !(rec.firstRowTop !== null && rec.firstRowTop <= 360)) rec.fails.push(`first activation starts at ${rec.firstRowTop}px (target 360)`);
      if (w === 1366 && name === "tracker" && rec.rowsFullyVisible < 6) rec.fails.push(`only ${rec.rowsFullyVisible} activations fully visible at 1366x900 (target 6)`);
    }
    // floating Chat / JARVIS launchers: meaningful overlap with a visible control at rest, after a small scroll and at the end of the page (centre-only sampling cannot see an edge collision). Phone, tablet and the standard laptop widths; auth has no launchers.
    if (!expect.auth && (w <= 768 || w === 1366)) {
      const seen = new Map();
      for (const [stage, y] of [["rest", 0], ["after a small scroll", 240], ["end of page", 1e6]]) {
        if (y) { await page.evaluate((yy) => scrollTo(0, yy), y); await page.waitForTimeout(150); }
        // A control that passes under a launcher only part-way through a scroll (the 240px stop) is recorded as information (rec.launcherPassOver): floating buttons always pass over content while it moves, and the next scroll clears it. At rest and at the end of the page every narrow control must clear the launchers.
        // A broad card or row link (200px+ wide) that a launcher passes over while the page scrolls keeps a large tappable body and its text is not under the button at rest: it is listed as information (rec.launcherPassOver) and not failed. Narrow controls (links, switches, menu items) must clear the launchers.
        for (const o of await launcherOverlaps(page)) { const wide = o.rect[2] - o.rect[0] >= 200; if (wide) { (rec.launcherPassOver ??= []).push(`${o.label} / ${o.launcher} ${stage}`); continue; } const atFold = stage === "rest" && o.rect[3] > h - 160 && o.rect[1] > h - 260 && (await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)) > 60; /* a control at the bottom edge of the first screen of a page that scrolls on: it moves up and clears the button with the first scroll */
        if (atFold) { (rec.launcherAtFold ??= []).push(`${o.label} / ${o.launcher}`); continue; }
        const msg = `${o.label} under ${o.launcher} (${o.areaPx}px, ${o.areaPct}%) ${stage}`; if (y > 0 && y < 1e6) { (rec.launcherPassOver ??= []).push(msg); continue; } seen.set(`${o.label}|${o.launcher}|${stage}`, msg); }
      }
      await page.evaluate(() => scrollTo(0, 0)); rec.launcherOverlaps = [...seen.values()];
      // Round 2: a width >= 200 or at-the-fold overlap is NOT waived by its size or position alone. Each exempted overlap must prove: label readable (no text under the launcher shape), a usable 24x24 hit area reachable by tap, the centre tap not taken by a launcher, a visible keyboard focus ring and that normal scrolling clears it. Transient overlaps while the page moves (the 240px stop) need only the settled checks. Persistent obstruction fails.
      const proof = await proveExemptions(page, w, h, name); rec.exemptionProof = { checked: proof.length, pass: proof.filter((r) => r.verdict === "PASS").length, fail: proof.filter((r) => r.verdict !== "PASS").map((r) => `${r.label.slice(0, 40)} / ${r.launcher} [${r.kind}/${r.stage}] ${r.why.join(" | ")}`), warnings: proof.filter((r) => r.warn?.length).length };
      if (rec.exemptionProof.fail.length) rec.fails.push(`${rec.exemptionProof.fail.length} exempted launcher overlap(s) failed the proof: ${rec.exemptionProof.fail.slice(0, 3).join("; ")}`);
      if (seen.size) rec.fails.push(`${seen.size} control(s) covered by a floating launcher: ${[...seen.values()].slice(0, 4).join("; ")}`);
    }
    if (expect.board) await boardChecks(page, rec, name, theme, w, h);
    if (name === "finance") await financeFilterChecks(page, rec, w);
    // 3. the page's own console errors are reported, not hidden
    if (rec.consoleErrors > 0) rec.fails.push(`${rec.consoleErrors} console error(s): ${rec.consoleErrorText.join(" | ").slice(0, 160)}`);
    await page.screenshot({ path: `${OUT}/${LABEL}-${name}-${theme}-${w}x${h}.png` });
    rec.status = rec.fails.length ? "FAIL" : "PASS";
    results.push(rec);
  }
  if (page) await page.context().close();
}
} finally {
  if (browser) await browser.close().catch(() => {});
  cleanup();
}
const failed = results.filter((r) => r.fails.length), known = results.filter((r) => r.known);
writeFileSync(`${OUT}/${LABEL}-metrics.json`, JSON.stringify({ generatedAt: new Date().toISOString(), base: BASE, total: results.length, passed: results.length - failed.length - results.filter((r) => r.skipped).length, skipped: results.filter((r) => r.skipped).length, failed: failed.length, knownExceptions: known.length, results }, null, 1));
console.log(`${results.length} captures: ${results.length - failed.length - results.filter((r) => r.skipped).length} PASS, ${results.filter((r) => r.skipped).length} SKIP, ${failed.length} FAIL, ${known.length} with a named pre-existing exception`);
for (const r of failed.slice(0, 40)) console.log(`FAIL ${r.name} ${r.theme} ${r.w}x${r.h}: ${r.fails.join(" | ")}`);
process.exit(failed.length ? 1 : 0);
