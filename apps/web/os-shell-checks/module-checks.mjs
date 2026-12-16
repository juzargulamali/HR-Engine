// Module role / boundary checks and populated-screen captures. LOCAL STACK ONLY, READ-ONLY (only GET navigations and client-side tab clicks; nothing is saved).
// Needs `seed/populated-modules.sh` on top of `/tmp/reseed.sh` (project-tracker seed). Fictional records only. Not part of CI or the application bundle.
//   MODE=screens|boundaries|all (default all)  LABEL=before  TREE=243c63d1  SHOTS_DIR=/tmp/c1/work/D/shots  VIEWPORTS=390x844,768x1024,1366x900  THEMES=light  ONLY=name,name  node os-shell-checks/module-checks.mjs
// screens:    every distinct high-risk screen is opened as a person who may use it and captured at three widths. For each capture it measures: the right page loaded (not a redirect, no error or
//             no-access state), horizontal overflow, text under 12px, visible controls smaller than 40px (their shortest side), text spilling its own box (long bilingual text), controls cut off
//             at a window edge, and sticky or fixed bars (their top before and after a scroll). A screen that cannot be reached says why. Each file name starts with the git tree it was taken on.
// boundaries: allowed and denied outcomes per role and company. A restricted value (SENTINELS below, fictional) is searched for in the page's RENDERED text AND its raw HTML (which carries
//             the server data behind previews, hidden controls and the client payload), and a failed read must say it could not load rather than show empty or "no access".
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";

const LABEL = process.env.LABEL ?? "before";
const TREE = process.env.TREE ?? "243c63d1";
const MODE = process.env.MODE ?? "all";
const OUT = `${process.env.SHOTS_DIR ?? "/tmp/c1/work/D/shots"}/${LABEL}`;
const RESULTS = process.env.RESULTS_DIR ?? "/tmp/c1/work/D";
mkdirSync(OUT, { recursive: true });
const VIEWPORTS = (process.env.VIEWPORTS ?? "390x844,768x1024,1366x900").split(",").map((s) => s.split("x").map(Number));
const THEMES = (process.env.THEMES ?? "light").split(",");
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;

// ---- the fictional records the seeds built (looked up, never guessed; a missing one makes its screens "not reachable" with the reason)
const one = (q) => { try { return psql(q) || null; } catch { return null; } };
const fid = (n) => `00000000-0000-4000-8000-0000d${String(n).padStart(7, "0")}`;
const ID = {
  expo: one(`select id from proj_projects where name like 'Fictional Heritage Expo%' limit 1`),
  kiosk: one(`select id from proj_projects where name like 'Fictional Mall Kiosks%' limit 1`),
  sup: one(`select id from proj_projects where name like 'Supply and install%' limit 1`),
  oppNew: one(`select id from crm_opportunities where title like 'Fictional new enquiry%' limit 1`),
  oppEst: one(`select id from crm_opportunities where title like 'Fictional estimate sent hotel%' limit 1`),
  oppWon: one(`select id from crm_opportunities where stage='won' limit 1`),
  oppLost: one(`select id from crm_opportunities where stage='lost' limit 1`),
  proposal: one(`select p.id from crm_proposals p join crm_opportunities o on o.id=p.opportunity_id where o.title like 'Fictional estimate sent hotel%' limit 1`),
  task: one(`select t.id from proj_tasks t join proj_projects p on p.id=t.project_id where p.name like 'Fictional Heritage Expo%' limit 1`),
  ts: fid(101), tsOther: fid(105), claim: fid(201), claimLeo: fid(206),
  longEmp: fid(6001), pola: one(`select id from employees where first_name='Pola' limit 1`),
  run: fid(9301), appraisal: fid(9101), cycle: fid(9001),
  policy: one(`select id from policy_versions where country_code='AE' and policy_type='overtime_rules' and status='active' limit 1`),
  request: one(`select id from inv_requests where title like 'Fictional gallery kit%' limit 1`),
  transfer: one(`select id from inv_transfers limit 1`),
  laptopItem: one(`select id from inv_items where name='Laptop 14 inch' limit 1`),
};
// Fictional restricted values and every way the app might format them. They exist only in the seeds, so finding one on a page that may not show it is a leak.
const fmt = (n, d = 2) => { const f = Number(n).toFixed(d); const [a, b] = f.split("."); return [`${a.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${b}`, f, `${a.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`]; };
const SENT = {
  invCost: [...fmt(98765.43), ...fmt(4321.55)].filter((s) => /\./.test(s)),
  salaryLong: fmt(77777.77).filter((s) => /\./.test(s)),
  salaryEve: fmt(12345.67).filter((s) => /\./.test(s)),
  salaryPol: fmt(55555.55).filter((s) => /\./.test(s)),
  budget: ["2,750,000", "2750000", "2 750 000", "185,000", "1,250,000"],
  title: { enquiry: "Fictional new enquiry for an immersive heritage gallery", leoClaim: "Fictional team dinner", leoLeave: "Fictional errand", maxSheet: "Fictional site walk", longEmp: "Bilingual-Longname", expo: "Fictional Heritage Expo", eveSheet: "Fictional Arabic content review" },
};

// ---- screens: [name, group, user, path|null, options]. `needs` lists IDs that must exist; `act` runs inside the page after load (read-only); `why` is the stated reason when a screen is not reachable.
const S = (name, group, user, path, o = {}) => ({ name, group, user, path, ...o });
const q = (p, ...ids) => ({ p, ids });
const SCREENS = [
  S("finance-budget-detail", "Finance", "hr1", ID.expo && `/finance/project-budgets/${ID.expo}`, { expect: /budget|Budget/ }),
  S("finance-budget-list", "Finance", "hr1", "/finance/project-budgets", { expect: /Heritage|budget/i }),
  S("finance-budget-readonly-viewer", "Finance", "ceo", ID.expo && `/finance/project-budgets/${ID.expo}`, { expect: /budget|Budget/, note: "ceo@ holds an explicit view-only grant" }),
  S("project-budget-editable-pm", "Finance", "mgr", ID.kiosk && `/projects/${ID.kiosk}/budget`, { expect: /udget/, note: "draft budget of the Kiosks project: editable by its Project Manager" }),
  S("my-timesheets", "Timesheets", "emp", "/timesheets", { expect: /My timesheets/ }),
  S("timesheet-detail-hours", "Timesheets", "emp", `/timesheets/${ID.ts}`, { expect: /Hours|hours/ }),
  S("approvals-timesheets-claims", "Timesheets", "mgr", "/approvals", { expect: /Approvals|approval/i }),
  S("reimbursements", "Reimbursements", "emp", "/reimbursements", { expect: /My Reimbursements/ }),
  S("reimbursement-detail-footer", "Reimbursements", "emp", `/reimbursements/${ID.claim}`, { expect: /Fictional taxi/ }),
  S("inventory-stock", "Inventory", "ceo", "/inventory/stock", { expect: /Stock/ }),
  S("inventory-stock-operator-no-cost", "Inventory", "hr1", "/inventory/stock", { expect: /Stock/, note: "warehouse operator without the cost right" }),
  S("inventory-stock-item-panel", "Inventory", "ceo", ID.laptopItem && `/inventory/stock?open=${ID.laptopItem}`, { expect: /Laptop/ }),
  S("inventory-request-detail", "Inventory", "ceo", ID.request && `/inventory/requests/${ID.request}`, { expect: /Fictional gallery kit/ }),
  S("inventory-request-panel", "Inventory", "ceo", ID.request && `/inventory/requests?open=${ID.request}`, { expect: /Fictional gallery kit/ }),
  S("inventory-today", "Inventory", "hr1", "/inventory", { expect: /Today|Dubai/ }),
  S("inventory-scan", "Inventory", "hr1", "/inventory/scan", { expect: /Scan|scan/ }),
  S("inventory-labels", "Inventory", "hr1", "/inventory/labels", { expect: /abel/ }),
  S("inventory-history", "Inventory", "hr1", "/inventory/history", { expect: /istory|ovement/, note: "/inventory/movements redirects here" }),
  S("inventory-transfer-detail", "Inventory", "hr1", ID.transfer && `/inventory/transfers/${ID.transfer}`, { expect: /ransfer/ }),
  S("inventory-my-equipment", "Inventory", "emp", "/inventory/mine", { expect: /Equipment assigned to me/ }),
  S("inventory-people-held", "Inventory", "hr", "/inventory/stock?view=people", { expect: /./, note: "hr@ holds view_employee_custody" }),
  S("employee-detail", "HR", "hr1", `/employees/${ID.longEmp}`, { expect: /Bilingual-Longname/ }),
  S("employee-detail-compensation", "HR", "hr1", `/employees/${ID.longEmp}?tab=compensation`, { expect: /Bilingual-Longname/ }),
  S("employee-onboarding", "HR", "hr1", `/employees/${ID.longEmp}/onboarding`, { expect: /nboard/ }),
  S("employees-list", "HR", "hr1", "/employees", { expect: /Employees/ }),
  S("leave", "HR", "emp", "/leave", { expect: /Leave|leave/ }),
  S("leave-new", "HR", "emp", "/leave/new", { expect: /leave/i }),
  S("policies", "HR", "hr1", "/policies", { expect: /olic/ }),
  S("policy-detail", "HR", "hr1", ID.policy && `/policies/${ID.policy}`, { expect: /olic/ }),
  S("performance", "HR", "hr1", "/performance", { expect: /erformance/ }),
  S("performance-cycles", "HR", "hr1", "/performance/cycles", { expect: /ycle/ }),
  S("performance-appraisal", "HR", "mgr", `/performance/appraisals/${ID.appraisal}`, { expect: /ppraisal/ }),
  S("payroll", "HR", "hr1", "/payroll", { expect: /ayroll/ }),
  S("payroll-run", "HR", "hr1", `/payroll/${ID.run}`, { expect: /ayroll/ }),
  S("profile", "HR", "emp", "/profile", { expect: /Eve/, landsOn: /^\/employees\/[0-9a-f-]{36}$/, note: "/profile redirects to the person's own employee record" }),
  S("security", "HR", "emp", "/account/security", { expect: /ecurity/ }),
  S("people-access", "HR", "ceo", "/people-access", { expect: /ccess/ }),
  S("sales-enquiry-panel-tabs", "Sales", "ceo", ID.oppNew && `/sales/opportunities?status=all&open=${ID.oppNew}`, { expect: /Fictional new enquiry/, tabs: true }),
  S("sales-board", "Sales", "ceo", "/sales/opportunities?view=board&status=all", { expect: /Fictional/, boardLanes: true }),
  S("sales-enquiry-table", "Sales", "ceo", "/sales/opportunities?status=all", { expect: /Fictional new enquiry/ }),
  S("sales-boq-quotation-editor", "Sales", "emp", ID.oppEst && ID.proposal && `/sales/opportunities/${ID.oppEst}/quotations/${ID.proposal}`, { expect: /Fabrication|Estimate/ }),
  S("sales-imports-accounts", "Sales", "ceo", "/sales/accounts/import", { expect: /mport/ }),
  S("sales-imports-events", "Sales", "ceo", "/sales/events/import", { expect: /mport/ }),
  S("sales-handover", "Sales", "emp", ID.oppWon && `/sales/opportunities/${ID.oppWon}/handover`, { expect: /andover/ }),
  S("sales-closing", "Sales", "emp", ID.oppEst && `/sales/opportunities/${ID.oppEst}/close`, { expect: /lose|losing|Close/ }),
  S("projects-directory", "Projects", "mgr", "/projects", { expect: /Projects/ }),
  S("projects-tracker", "Projects", "mgr", ID.expo && `/projects/${ID.expo}/delivery`, { expect: /Activations|Needs attention/ }),
  S("projects-record-detail", "Projects", "mgr", ID.expo && `/projects/${ID.expo}/work`, { expect: /Fictional Heritage Expo/, note: "/projects/<id> itself redirects to the Tracker" }),
  S("projects-plan-timeline", "Projects", "mgr", ID.expo && `/projects/${ID.expo}/plan`, { expect: /lan/, note: "/timeline and /calendar of a project redirect to the Plan" }),
  S("projects-plan-calendar", "Projects", "mgr", ID.expo && `/projects/${ID.expo}/plan?view=calendar`, { expect: /alendar/ }),
  S("projects-calendar-all", "Projects", "mgr", "/projects/calendar", { expect: /alendar/ }),
  S("projects-task-drawer", "Projects", "mgr", ID.expo && ID.task && `/projects/${ID.expo}/work?task=${ID.task}`, { expect: /./, drawer: true }),
  S("projects-equipment", "Projects", "mgr", ID.expo && `/projects/${ID.expo}/equipment`, { expect: /quipment/ }),
  S("projects-delivery-import", "Projects", "mgr", ID.expo && `/projects/${ID.expo}/delivery/import`, { expect: /mport/ }),
  S("projects-closeout", "Projects", "mgr", ID.expo && `/projects/${ID.expo}/closeout`, { expect: /lose/ }),
].map((s) => (s.path ? s : { ...s, why: s.why ?? "a fixture id it needs is missing from the local database (seed gap)" }));

const BAD = /Could not load|could not be loaded|Something went wrong|do not have access|not allowed to see|This page could not be found|Application error|couldn.t find that/i;

// ---------------------------------------------------------------- measurement (runs in the page)
async function measure(page) {
  return page.evaluate(() => {
    const de = document.documentElement; const vw = innerWidth, vh = innerHeight;
    const shown = (el) => { const cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return null; const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 ? r : null; };
    const clippedAway = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === "none" || c.visibility === "hidden") return true; if ((c.overflowX === "hidden" || c.overflowY === "hidden" || c.clip !== "auto") && (a.clientWidth <= 2 || a.clientHeight <= 2)) return true; if (a.closest && a.hasAttribute && (a.hasAttribute("inert") || a.getAttribute("aria-hidden") === "true")) return true; } return false; };
    const closedDetails = (el) => { const d = el.closest("details:not([open])"); return d && !(el.tagName === "SUMMARY" && el.parentElement === d); };
    const label = (e) => `${e.tagName.toLowerCase()}${e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\s+/).slice(0, 2).join(".") : ""} "${(e.getAttribute("aria-label") || e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30)}"`;
    const skip = (e) => e.closest("nextjs-portal,#__next-build-watcher,script,style") || clippedAway(e) || closedDetails(e);
    // text under 12px
    const small = []; for (const el of document.querySelectorAll("body *")) { let own = false; for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) own = true; if (!own || skip(el) || !shown(el)) continue; const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 12) small.push(`${label(el)} ${fs.toFixed(1)}px`); }
    // sideways scrollers
    const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === "auto" || o === "scroll") && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
    // controls: too small, cut off at a window edge
    const ctl = [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=menuitem],summary")].filter((e) => !skip(e));
    const tiny = [], cut = [];
    for (const e of ctl) {
      const r = shown(e); if (!r) continue;
      const cs = getComputedStyle(e); const inline = cs.display === "inline" && e.tagName === "A"; // a link inside a sentence is exempt from the target size
      if (e.type === "checkbox" || e.type === "radio") { const lab = e.closest("label"); const lr = lab && shown(lab); if (lr && Math.min(lr.width, lr.height) >= 40) continue; }
      if (!inline && Math.min(r.width, r.height) < 40) tiny.push({ l: label(e), w: Math.round(r.width), h: Math.round(r.height) });
      if ((r.left < -1 || r.right > vw + 1) && !inScroller(e)) cut.push(`${label(e)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
    }
    // text that spills its own box (long bilingual text that does not wrap), and truncated long text
    const spill = [], ellipsis = [];
    for (const el of document.querySelectorAll("main *, aside *")) {
      if (skip(el) || !shown(el) || !(el.textContent || "").trim()) continue; const cs = getComputedStyle(el);
      if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && (el.textContent || "").trim().length > 25) ellipsis.push(`${label(el)} full=${(el.textContent || "").trim().length} chars`);
      else if (cs.overflowX === "visible" && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && !inScroller(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 20)) spill.push(`${label(el)} scroll ${el.scrollWidth} > box ${el.clientWidth}`);
    }
    // sticky / fixed bars now
    const stickies = () => [...document.querySelectorAll("body *")].filter((e) => { if (e.closest("nextjs-portal,#__next-build-watcher")) return false; const p = getComputedStyle(e).position; return (p === "sticky" || p === "fixed") && shown(e); }).map((e) => { const r = e.getBoundingClientRect(); return { l: label(e), pos: getComputedStyle(e).position, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; });
    return {
      path: location.pathname + location.search, hasShell: !!document.querySelector("#main-content"), hasH: !!document.querySelector("h1,h2"), h1: (document.querySelector("h1")?.textContent || "").trim().slice(0, 80),
      bodyText: document.body.innerText.slice(0, 6000), scrollH: de.scrollHeight, vw, vh,
      overflowX: de.scrollWidth - de.clientWidth, htmlFont: getComputedStyle(de).fontSize,
      under12: small.length, under12Sample: small.slice(0, 5), tinyControls: tiny.length, tinyGroups: Object.entries(tiny.reduce((a, t) => { const k = t.l.replace(/ ".*$/, ""); a[k] = (a[k] ?? 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 5), tinySample: tiny.sort((a, b) => Math.min(a.w, a.h) - Math.min(b.w, b.h)).slice(0, 6), controls: ctl.length,
      cut: cut.slice(0, 5), cutCount: cut.length, spill: spill.slice(0, 5), spillCount: spill.length, ellipsis: ellipsis.slice(0, 4), ellipsisCount: ellipsis.length, sticky: stickies(),
    };
  });
}

async function stickyAfterScroll(page, before) {
  if (!before.length) return { held: [], lost: [], note: "no sticky or fixed element on this screen" };
  const y = await page.evaluate(() => { const m = Math.max(0, document.documentElement.scrollHeight - innerHeight); const to = Math.min(700, m); scrollTo(0, to); return to; });
  if (!y) return { held: [], lost: [], note: "page does not scroll at this size" };
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => { if (e.closest("nextjs-portal,#__next-build-watcher")) return false; const p = getComputedStyle(e).position; if (p !== "sticky" && p !== "fixed") return false; const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; }).map((e) => { const r = e.getBoundingClientRect(); return { l: `${e.tagName.toLowerCase()}${e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\s+/).slice(0, 2).join(".") : ""} "${(e.getAttribute("aria-label") || e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30)}"`, top: Math.round(r.top), bottom: Math.round(r.bottom) }; }));
  const vh = await page.evaluate(() => innerHeight);
  const held = [], lost = [];
  for (const b of before) { const a = after.find((x) => x.l === b.l); const inView = a && a.bottom > 0 && a.top < vh; (inView ? held : lost).push(`${b.l} ${b.top}->${a ? a.top : "gone"}`); }
  await page.evaluate(() => scrollTo(0, 0));
  return { held: held.slice(0, 6), lost: lost.slice(0, 6), scrolledTo: y };
}

// ---------------------------------------------------------------- run screens
const results = [];
async function runScreens(browser) {
  for (const theme of THEMES) for (const [w, h] of VIEWPORTS) {
    const pages = new Map();
    for (const sc of SCREENS) {
      if (ONLY && !ONLY.includes(sc.name)) continue;
      const rec = { name: sc.name, group: sc.group, user: sc.user, w, h, theme, tree: TREE, fails: [], notes: [] };
      if (sc.note) rec.notes.push(sc.note);
      if (!sc.path) { rec.status = "NOT-REACHABLE"; rec.why = sc.why; results.push(rec); continue; }
      let page = pages.get(sc.user);
      if (!page) { page = await newPage(browser, { width: w, height: h }, theme); await login(page, `${sc.user}@e2e.local`); pages.set(sc.user, page); }
      rec.path = sc.path;
      try { await page.goto(`${BASE}${sc.path}`, { waitUntil: "networkidle", timeout: 45000 }); } catch (e) { rec.fails.push(`navigation: ${String(e.message).slice(0, 100)}`); rec.status = "FAIL"; results.push(rec); continue; }
      await page.waitForTimeout(350);
      let m = await measure(page);
      const want = sc.path.split("?")[0];
      const gotPath = m.path.split("?")[0];
      if (sc.landsOn ? !sc.landsOn.test(gotPath) : gotPath !== want) rec.fails.push(`loaded ${gotPath}, not ${want} (redirect)`);
      if (!m.hasShell) rec.fails.push("the app shell is missing (login or error page)");
      const bad = m.bodyText.match(BAD); if (bad) rec.fails.push(`state on the page: "${bad[0]}"`);
      if (sc.expect && !sc.expect.test(m.bodyText)) rec.fails.push(`expected content not found (${sc.expect})`);
      rec.measure = { ...m, bodyText: undefined, sticky: undefined };
      rec.stickyBefore = m.sticky; rec.stickyScroll = await stickyAfterScroll(page, m.sticky);
      if (m.overflowX > 0) rec.fails.push(`page overflows sideways by ${m.overflowX}px`);
      if (m.under12 > 0) rec.fails.push(`${m.under12} text nodes under 12px (${m.under12Sample[0]})`);
      if (m.cutCount > 0) rec.fails.push(`${m.cutCount} controls cut off at a window edge (${m.cut[0]})`);
      if (m.spillCount > 0) rec.fails.push(`${m.spillCount} text blocks spill their box (${m.spill[0]})`);
      if (m.tinyControls > 0) rec.notes.push(`${m.tinyControls} controls with a side under 40px (smallest ${m.tinySample[0]?.l} ${m.tinySample[0]?.w}x${m.tinySample[0]?.h}); groups ${m.tinyGroups.map(([k, n]) => `${k} x${n}`).join(", ")}`);
      if (rec.stickyScroll.lost?.length) rec.notes.push(`sticky/fixed that left the window on scroll: ${rec.stickyScroll.lost.join("; ")}`);
      const file = `${OUT}/${TREE}__${sc.name}__${theme}-${w}x${h}`;
      await page.screenshot({ path: `${file}.png`, fullPage: true }).catch(async () => page.screenshot({ path: `${file}.png` }));
      rec.shot = `${file}.png`;
      // the enquiry panel: each of its tabs, in the window, checked for fit and keyboard reach
      if (sc.tabs) {
        const tabs = page.locator("aside[role=dialog] [role=tab]"); const n = await tabs.count(); rec.tabs = [];
        for (let i = 0; i < n; i++) {
          const t = tabs.nth(i); const name = (await t.innerText()).replace(/\s+/g, " ").trim();
          await t.scrollIntoViewIfNeeded().catch(() => {}); await t.click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(250);
          const box = await t.boundingBox(); const tm = await measure(page);
          const inWin = !!box && box.x >= -1 && box.x + box.width <= w + 1;
          const tabsRow = await page.evaluate(() => { const e = document.querySelector("aside[role=dialog] [role=tablist]"); return e ? { w: e.clientWidth, sw: e.scrollWidth, rows: new Set([...e.querySelectorAll("[role=tab]")].map((x) => Math.round(x.getBoundingClientRect().top))).size } : null; });
          rec.tabs.push({ name, selected: await t.getAttribute("aria-selected"), inWindow: inWin, box: box && { x: Math.round(box.x), w: Math.round(box.width), h: Math.round(box.height) }, tablist: tabsRow, overflowX: tm.overflowX, under12: tm.under12 });
          await page.screenshot({ path: `${file}__tab${i + 1}-${name.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 20)}.png`, fullPage: false });
          if (tm.overflowX > 0) rec.fails.push(`tab "${name}": page overflows by ${tm.overflowX}px`);
        }
        if (n < 5) rec.fails.push(`the enquiry panel shows ${n} tabs, expected five`);
        // keyboard reach: ArrowRight / End reaches the last tab
        if (n > 0) { await tabs.first().focus(); await page.keyboard.press("End"); const last = await page.evaluate(() => document.activeElement?.getAttribute("role")); rec.tabsKeyboard = last === "tab" ? "End reaches the last tab" : `End left focus on ${last}`; if (last !== "tab") rec.fails.push("keyboard: End does not reach the last tab"); }
      }
      // the Sales board: lanes and cards actually rendered, the last lane reachable by keyboard
      if (sc.boardLanes) {
        rec.board = await page.evaluate(() => ({ lanes: document.querySelectorAll("[data-board-col]").length, cards: document.querySelectorAll("li[data-clickable]").length, laneNames: [...document.querySelectorAll("[data-board-col]")].map((e) => (e.getAttribute("data-board-col") || "").slice(0, 20)) }));
        if (rec.board.lanes < 5 || rec.board.cards < 5) rec.fails.push(`board shows ${rec.board.lanes} lanes and ${rec.board.cards} cards`);
        const lastLane = page.locator("[data-board-col]").last(); const lb = await lastLane.boundingBox().catch(() => null);
        rec.board.lastLaneReachable = lb ? `last lane x=${Math.round(lb.x)}..${Math.round(lb.x + lb.width)} of window ${w}` : "no box";
      }
      rec.status = rec.fails.length ? "FAIL" : "PASS";
      results.push(rec);
      console.log(`${rec.status.padEnd(5)} ${sc.name} ${theme} ${w}x${h}${rec.fails.length ? "  <- " + rec.fails.join(" | ") : ""}`);
    }
    for (const p of pages.values()) await p.context().close();
  }
}

// ---------------------------------------------------------------- boundaries
const bres = [];
async function runBoundaries(browser) {
  const pages = new Map();
  const as = async (user) => { let p = pages.get(user); if (!p) { p = await newPage(browser, { width: 1280, height: 900 }, "light"); await login(p, `${user}@e2e.local`); pages.set(user, p); } return p; };
  const grab = async (user, path) => {
    const p = await as(user); let html = "", status = 0, rendered = "", finalPath = "";
    try { const r = await p.request.get(`${BASE}${path}`, { timeout: 45000 }); status = r.status(); html = await r.text(); } catch (e) { html = `FETCH-ERROR ${e.message}`; }
    try { await p.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 45000 }); rendered = await p.locator("body").innerText(); finalPath = new URL(p.url()).pathname; } catch (e) { rendered = `NAV-ERROR ${e.message}`; }
    return { html, status, rendered, finalPath };
  };
  const has = (txt, list) => list.filter((s) => txt.includes(s));
  // check(label, user, path, { allow: {see: [..] | any-of lists}, deny: [values that must be absent everywhere], says: regex the rendered page must match })
  const check = async (label, user, path, { see, absent = [], says, notSays }) => {
    const g = await grab(user, path); const fails = []; const out = { label, user, path, status: g.status, finalPath: g.finalPath };
    if (see) { const hit = see.some((s) => g.rendered.includes(s)); if (!hit) fails.push(`allowed value not rendered (${see[0]}...)`); }
    for (const a of absent) { const lst = Array.isArray(a) ? a : [a]; const r = has(g.rendered, lst), h = has(g.html, lst); if (r.length) fails.push(`LEAK in rendered text: ${r[0]}`); if (h.length) fails.push(`LEAK in raw HTML/payload: ${h[0]}`); }
    if (says && !says.test(g.rendered)) fails.push(`page does not say ${says}`);
    if (notSays && notSays.test(g.rendered)) fails.push(`page says ${notSays}`);
    out.result = fails.length ? "FAIL" : "PASS"; out.fails = fails; out.heading = (g.rendered.match(/^.*$/m) ?? [""])[0].slice(0, 50); out.excerpt = g.rendered.replace(/\s+/g, " ").slice(0, 160);
    bres.push(out); console.log(`${out.result.padEnd(4)} [${user}] ${label}${fails.length ? "  <- " + fails.join(" | ") : ""}`);
    return g;
  };
  const NOACC = /do not have access|not allowed|restricted to|don.t have access|No .* access|can.t see|not available to you|couldn.t find|not found|could not be found/i;
  // -- Inventory cost: seen by the founder with the cost right, absent for the warehouse operator
  await check("Inventory costs shown to a founder (stock list)", "ceo", "/inventory/stock", { see: SENT.invCost });
  if (ID.laptopItem) await check("Inventory costs shown to a founder (item panel)", "ceo", `/inventory/stock?open=${ID.laptopItem}`, { see: SENT.invCost });
  await check("Inventory costs absent for the warehouse operator (stock list, rendered and raw)", "hr1", "/inventory/stock", { absent: [SENT.invCost], says: /Stock/ });
  if (ID.laptopItem) await check("Inventory costs absent for the warehouse operator (item panel)", "hr1", `/inventory/stock?open=${ID.laptopItem}`, { absent: [SENT.invCost] });
  await check("Inventory costs absent for the warehouse operator (labels)", "hr1", "/inventory/labels", { absent: [SENT.invCost] });
  await check("Inventory costs absent for a person who only requests equipment (stock)", "lead", "/inventory/stock", { absent: [SENT.invCost] });
  await check("Inventory costs absent for an ordinary employee (my equipment)", "emp", "/inventory/mine", { absent: [SENT.invCost], says: /Equipment assigned to me/ });
  // -- Pay: HR Admin sees it, employee-only, line manager, project lead, other company, sys admin do not
  await check("Pay shown to an HR Admin (employee detail, compensation)", "hr1", `/employees/${ID.longEmp}?tab=compensation`, { see: SENT.salaryLong });
  for (const u of ["emp", "lead", "pol.worker", "admin"]) await check(`Pay absent for ${u} (employee detail)`, u, `/employees/${ID.longEmp}?tab=compensation`, { absent: [SENT.salaryLong, "Bilingual-Longname"] });
  await check("Pay absent for the line manager of that employee (detail)", "mgr", `/employees/${ID.longEmp}?tab=compensation`, { absent: [SENT.salaryLong] });
  await check("Payroll run shown to HR / Finance people", "hr1", `/payroll/${ID.run}`, { see: SENT.salaryLong });
  for (const u of ["emp", "mgr", "lead", "pol.worker"]) await check(`Payroll run absent for ${u}`, u, `/payroll/${ID.run}`, { absent: [SENT.salaryLong, SENT.salaryEve] });
  for (const u of ["emp", "mgr", "pol.worker"]) await check(`Payroll list absent for ${u}`, u, "/payroll", { absent: [SENT.salaryLong, SENT.salaryEve] });
  await check("Other-company pay absent for the UAE founder (Polish employee)", "ceo", `/employees/${ID.pola}`, { absent: [SENT.salaryPol] });
  await check("Other-company pay absent for a UAE HR-only login's employee list", "emp", "/employees", { absent: [SENT.salaryPol, SENT.salaryLong, "Bilingual-Longname", "Pracownik"] });
  // -- HR data for an employee-only login
  for (const p of ["/employees", "/payroll", "/performance/cycles", "/audit-log", "/people-access", "/admin/companies"]) await check(`Employee-only login: ${p} is refused or empty of other people's data`, "emp", p, { absent: [SENT.salaryLong, SENT.salaryEve, "Bilingual-Longname", "Fictional shader"] });
  await check("Employee-only login sees own leave only", "emp", "/leave", { see: ["Fictional family trip"], absent: [SENT.title.leoLeave] });
  await check("Employee-only login: approvals queue holds nobody else's request", "emp", "/approvals", { absent: [SENT.title.leoClaim, SENT.title.leoLeave, SENT.title.maxSheet] });
  await check("Manager sees the waiting approvals of the people reporting to them", "mgr", "/approvals", { see: ["Eve", "Leo"] });
  await check("Employee cannot open a colleague's timesheet", "emp", `/timesheets/${ID.tsOther}`, { absent: [SENT.title.maxSheet] });
  await check("Employee cannot open a colleague's claim", "emp", `/reimbursements/${ID.claimLeo}`, { absent: [SENT.title.leoClaim] });
  await check("Employee sees own timesheet hours", "emp", `/timesheets/${ID.ts}`, { see: ["Fictional installation planning"] });
  // -- Finance amounts
  await check("Finance amounts shown to a Finance person (budget detail)", "hr1", `/finance/project-budgets/${ID.expo}`, { see: SENT.budget });
  await check("Finance amounts shown read-only to the view-only founder", "ceo", `/finance/project-budgets/${ID.expo}`, { see: SENT.budget });
  for (const u of ["emp", "lead", "pol.worker"]) {
    await check(`Finance amounts absent for ${u} (list)`, u, "/finance/project-budgets", { absent: [SENT.budget] });
    await check(`Finance amounts absent for ${u} (budget detail)`, u, `/finance/project-budgets/${ID.expo}`, { absent: [SENT.budget] });
  }
  await check("Finance amounts absent for a project member without budget access (project budget tab)", "hr", `/projects/${ID.expo}/budget`, { absent: [SENT.budget] });
  // -- other company: a Polish employee reaches nothing of the UAE company
  await check("Other company: Sales enquiry hidden", "pol.worker", `/sales/opportunities/${ID.oppNew}`, { absent: [SENT.title.enquiry] });
  await check("Other company: Sales list hidden", "pol.worker", "/sales/opportunities?status=all", { absent: [SENT.title.enquiry] });
  await check("Other company: project hidden", "pol.worker", `/projects/${ID.expo}`, { absent: [SENT.title.expo] });
  await check("Other company: projects list hidden", "pol.worker", "/projects", { absent: [SENT.title.expo] });
  await check("Other company: inventory request hidden", "pol.worker", `/inventory/requests/${ID.request}`, { absent: ["Fictional gallery kit"] });
  await check("Other company: timesheet hidden", "pol.worker", `/timesheets/${ID.ts}`, { absent: [SENT.title.eveSheet, "Fictional installation planning"] });
  await check("Other company: employee detail hidden", "pol.worker", `/employees/${ID.longEmp}`, { absent: [SENT.title.longEmp] });
  await check("Other company: Polish founder cannot open UAE budget", "pol.exec", `/finance/project-budgets/${ID.sup}`, { absent: ["Fictional truck"] });
  // -- Sales and Projects: a person without the grant
  await check("Sales without a Sales grant is a calm no-access card", "admin", "/sales/opportunities", { absent: [SENT.title.enquiry], says: /do not have Sales access|not.*access/i });
  await check("Inventory without a grant is a calm no-access card", "admin", "/inventory/stock", { absent: [SENT.invCost, "Laptop 14 inch"] });
  // -- a failed read says it could not load (a malformed record id makes the server read fail): never "empty", never "no access"
  for (const [label, user, path] of [["employee", "hr1", "/employees/not-a-uuid"], ["project", "mgr", "/projects/not-a-uuid"], ["inventory request", "ceo", "/inventory/requests/not-a-uuid"], ["payroll run", "hr1", "/payroll/not-a-uuid"], ["timesheet", "emp", "/timesheets/not-a-uuid"], ["reimbursement", "emp", "/reimbursements/not-a-uuid"], ["sales enquiry", "ceo", "/sales/opportunities/not-a-uuid"], ["finance budget", "hr1", "/finance/project-budgets/not-a-uuid"]]) {
    const g = await grab(user, path); const t = g.rendered.replace(/\s+/g, " ");
    const out = { label: `Malformed ${label} id: the page says what happened`, user, path, status: g.status, excerpt: t.slice(0, 200) };
    const saysCould = /could not load|couldn.t load|could not be loaded/i.test(t); const saysNotFound = /not found|couldn.t find|could not be found|doesn.t exist/i.test(t); const saysNoAccess = /do not have access|not allowed/i.test(t);
    out.result = saysCould || saysNotFound ? "PASS" : "FAIL"; out.fails = out.result === "FAIL" ? [`neither "could not load" nor "not found": ${saysNoAccess ? "says no access" : "silent or empty"}`] : [];
    out.kind = saysCould ? "could-not-load" : saysNotFound ? "not-found" : saysNoAccess ? "no-access" : "unlabelled"; bres.push(out); console.log(`${out.result.padEnd(4)} [${user}] ${out.label} -> ${out.kind}`);
  }
  for (const p of pages.values()) await p.context().close();
}

const browser = await chromium.launch();
if (MODE === "screens" || MODE === "all") await runScreens(browser);
if (MODE === "boundaries" || MODE === "all") await runBoundaries(browser);
await browser.close();
const stamp = `${LABEL}-${TREE}`;
writeFileSync(`${RESULTS}/module-checks-${stamp}.json`, JSON.stringify({ label: LABEL, tree: TREE, viewports: VIEWPORTS, themes: THEMES, ids: ID, screens: results, boundaries: bres }, null, 1));
const nf = results.filter((r) => r.status === "FAIL").length, nn = results.filter((r) => r.status === "NOT-REACHABLE").length, bf = bres.filter((r) => r.result === "FAIL").length;
console.log(`\nscreens: ${results.length} captures, ${results.filter((r) => r.status === "PASS").length} pass, ${nf} fail, ${nn} not reachable;  boundaries: ${bres.length} checks, ${bf} fail   (tree ${TREE}; ${RESULTS}/module-checks-${stamp}.json)`);
process.exit(nf + bf > 0 ? 1 : 0);
