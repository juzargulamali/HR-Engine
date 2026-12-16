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
import { judge, DENIAL } from "./boundary-judge.mjs";

const LABEL = process.env.LABEL ?? "before";
const TREE = process.env.TREE ?? "243c63d1";
const MODE = process.env.MODE ?? "all";
const OUT = `${process.env.SHOTS_DIR ?? "/tmp/c1/work/D/shots"}/${LABEL}`;
const RESULTS = process.env.RESULTS_DIR ?? "/tmp/c1/work/D";
mkdirSync(OUT, { recursive: true });
const VIEWPORTS = (process.env.VIEWPORTS ?? "390x844,768x1024,1366x900").split(",").map((s) => s.split("x").map(Number));
const THEMES = (process.env.THEMES ?? "light").split(",");
// Phones and the tablet are exercised as TOUCH devices (the coarse-pointer media query must match for the touch minimums to apply); desktop widths are a mouse device. The two are reported separately.
const TOUCH = { hasTouch: true, isMobile: true };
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
  eve: one(`select id from employees where first_name='Eve' and last_name='Employee' limit 1`), eveDob: one(`select date_of_birth::text from employees where first_name='Eve' and last_name='Employee' limit 1`),
  longLeaveStart: one(`select start_date::text from leave_requests where id::text like '%d0007601'`), leoLeaveStart: one(`select start_date::text from leave_requests where id::text like '%d0008004'`),
  noboss: fid(7001), eveLeaveStart: one(`select start_date from leave_requests where id::text like '%d0008001'`), longEmp: fid(6001), pola: one(`select id from employees where first_name='Pola' limit 1`),
  unrel: fid(7002), run: fid(9301), appraisal: fid(9101), cycle: fid(9001),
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
      if (!page) { page = await newPage(browser, { width: w, height: h }, theme, w <= 768 ? TOUCH : {}); await login(page, `${sc.user}@e2e.local`); pages.set(sc.user, page); }
      rec.pointer = await page.evaluate(() => ({ coarse: matchMedia("(pointer: coarse)").matches, hoverNone: matchMedia("(hover: none)").matches })); /* recorded, never assumed: the touch rules only apply when the coarse-pointer query matches */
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
        const tabs = page.locator("aside[role=dialog]").first().locator("[role=tablist]").first().locator("[role=tab]"); const n = await tabs.count(); rec.tabs = [];
        for (let i = 0; i < n; i++) {
          const t = tabs.nth(i); const name = (await t.innerText()).replace(/\s+/g, " ").trim();
          await t.scrollIntoViewIfNeeded(); let clickErr = null; try { await t.click({ timeout: 5000 }); } catch (e) { clickErr = String(e.message).slice(0, 80); rec.fails.push(`tab "${name}": the click failed (${clickErr})`); } await page.waitForTimeout(250);
          // the click must have selected THIS tab, shown exactly one matching tabpanel and left the tab in view
          const sel = await page.evaluate((idx) => { const aside = document.querySelector("aside[role=dialog]"); const all = [...aside.querySelector("[role=tablist]").querySelectorAll("[role=tab]")]; const panels = [...aside.querySelectorAll("[role=tabpanel]")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }); const t = all[idx]; const pid = t?.getAttribute("aria-controls"); return { thisSelected: t?.getAttribute("aria-selected") === "true", othersSelected: all.filter((x, j) => j !== idx && x.getAttribute("aria-selected") === "true").length, visiblePanels: panels.length, panelMatches: !!pid && panels.some((e) => e.id === pid), heading: (panels[0]?.querySelector("h2,h3,h4")?.textContent ?? "").trim().slice(0, 30) }; }, i);
          if (!clickErr && (!sel.thisSelected || sel.othersSelected)) rec.fails.push(`tab "${name}": not the only selected tab after the click`);
          if (!clickErr && (sel.visiblePanels !== 1 || !sel.panelMatches)) rec.fails.push(`tab "${name}": ${sel.visiblePanels} tab panel(s) visible, matching panel ${sel.panelMatches}`);
          const box = await t.boundingBox(); const tm = await measure(page);
          const inWin = !!box && box.x >= -1 && box.x + box.width <= w + 1;
          const tabsRow = await page.evaluate(() => { const e = document.querySelector("aside[role=dialog] [role=tablist]"); return e ? { w: e.clientWidth, sw: e.scrollWidth, rows: new Set([...e.querySelectorAll("[role=tab]")].map((x) => Math.round(x.getBoundingClientRect().top))).size } : null; });
          if (!inWin) rec.fails.push(`tab "${name}" is not fully in the window`); rec.tabs.push({ name, selected: await t.getAttribute("aria-selected"), panel: sel, inWindow: inWin, box: box && { x: Math.round(box.x), w: Math.round(box.width), h: Math.round(box.height) }, tablist: tabsRow, overflowX: tm.overflowX, under12: tm.under12 });
          await page.screenshot({ path: `${file}__tab${i + 1}-${name.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 20)}.png`, fullPage: false });
          if (tm.overflowX > 0) rec.fails.push(`tab "${name}": page overflows by ${tm.overflowX}px`);
        }
        if (n < 5) rec.fails.push(`the enquiry panel shows ${n} tabs, expected five`);
        // keyboard reach by element identity (a role=tab check alone passes when focus never moved): End focuses the LAST tab, Home the FIRST
        if (n > 0) {
          const idOf = (i) => tabs.nth(i).evaluate((e) => (e.id || e.textContent || "").trim());
          await tabs.first().focus(); await page.keyboard.press("End"); const endOk = await tabs.nth(n - 1).evaluate((e) => document.activeElement === e);
          await page.keyboard.press("Home"); const homeOk = await tabs.first().evaluate((e) => document.activeElement === e);
          rec.tabsKeyboard = { endFocusesLast: endOk, homeFocusesFirst: homeOk, last: await idOf(n - 1), first: await idOf(0) };
          if (!endOk) rec.fails.push("keyboard: End did not focus the last tab"); if (!homeOk) rec.fails.push("keyboard: Home did not focus the first tab");
        }
      }
      // the Sales board: lanes and cards actually rendered, the last lane reachable by keyboard
      if (sc.boardLanes) {
        rec.board = await page.evaluate(() => ({ lanes: document.querySelectorAll("[data-board-col]").length, cards: document.querySelectorAll("li[data-clickable]").length, laneNames: [...document.querySelectorAll("[data-board-col]")].map((e) => (e.getAttribute("data-board-col") || "").slice(0, 20)) }));
        if (rec.board.lanes < 5 || rec.board.cards < 5) rec.fails.push(`board shows ${rec.board.lanes} lanes and ${rec.board.cards} cards`);
        rec.board.boardViewConfirmed = (await page.locator("a[aria-current=page]").filter({ hasText: /^\s*Board\s*$/ }).count()) > 0; if (!rec.board.boardViewConfirmed) rec.fails.push("the Board view is not the selected view (Board link is not current)");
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
  // Both the raw response (what the server sent: HTML and the client payload) and the rendered page are read, each with its own error state: a failed fetch or navigation is never turned into an empty string that could satisfy an "absent" check.
  const grab = async (user, path, { fresh } = {}) => {
    const p = fresh ?? (await as(user)); const g = { fetchError: null, navError: null, rawStatus: 0, html: "", rendered: "", main: "", finalPath: "", finalSearch: "", hasShell: false };
    try { const r = await p.request.get(`${BASE}${path}`, { timeout: 45000 }); g.rawStatus = r.status(); g.html = await r.text(); } catch (e) { g.fetchError = String(e.message).slice(0, 80); }
    try {
      const resp = await p.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 45000 });
      if (!resp) throw new Error("no response");
      g.navStatus = resp.status(); g.redirected = !!resp.request().redirectedFrom();
      g.rendered = await p.locator("body").innerText(); const u = new URL(p.url()); g.finalPath = u.pathname; g.finalSearch = u.search.replace(/^\?/, "");
      const nl = p.locator('[data-testid="birthdays-today"]'), ul = p.locator('[data-testid="birthdays-upcoming"]'); g.notice = (await nl.count()) ? await nl.first().innerText() : ""; g.upcoming = (await ul.count()) ? await ul.first().innerText() : ""; g.noticeLinks = (await nl.count()) ? await nl.first().locator("a, button, input, [href]").count() : 0; g.hasShell = (await p.locator("#main-content").count()) > 0; g.main = g.hasShell ? await p.locator("#main-content").innerText() : g.rendered;
    } catch (e) { g.navError = String(e.message).slice(0, 80); }
    return g;
  };
  // check(label, user, path, spec): spec = { see | seeAny: [authorised formatting alternatives], seeAll: [markers all required], absent: [values (or lists of alternatives) that must not appear in the rendered text OR the raw response],
  //   outcome: "allowed" | "denied" | "safe-empty" | "failed-read" (default: allowed when see is given, otherwise denied), denial: RegExp the MAIN region must match for a non-allowed outcome, expectPath, query, expectStatus }
  const check = async (label, user, path, spec = {}) => {
    const full = { ...spec, user, path }; if (full.see && !full.seeAny) full.seeAny = full.see; if (!full.outcome) full.outcome = full.seeAny || full.seeAll || full.seeRaw ? "allowed" : "denied";
    if (/undefined|null/.test(path)) full.blocked = `the record id this path needs is missing from the local database (${path})`;
    const g = full.blocked ? { fetchError: null, navError: null } : await grab(user, path); const j = judge(g, full);
    const out = { label, user, path, kind: full.observation ? "observation" : "acceptance", outcome: full.outcome, status: g.rawStatus, navStatus: g.navStatus, redirected: g.redirected, finalPath: g.finalPath, finalSearch: g.finalSearch, result: j.result, fails: j.fails, expected: { seeAny: full.seeAny, seeAll: full.seeAll, denial: full.denial && String(full.denial), absent: full.absent ? "restricted markers (not stored)" : undefined }, main: (g.main ?? "").replace(/\s+/g, " ").slice(0, 160) };
    bres.push(out); console.log(`${out.kind === "observation" ? "OBSERVE" : out.result.padEnd(7)} [${user}] ${label}${j.fails.length ? "  <- " + j.fails.join(" | ") : ""}${process.env.DISCOVER ? `\n          main: ${out.main}` : ""}`);
    return g;
  };
  // -- Inventory cost: seen by the founder with the cost right, absent for the warehouse operator
  const NF = DENIAL.notFound, NA = DENIAL.noAccess;
  const hidden = { outcome: "denied", denial: /couldn.t find that|does not exist, or you do not have access/i, notSays: undefined };
  const PAGE = (txt) => ({ outcome: "allowed", seeAll: [txt] }); // the allowed page rendered (marker), with the restricted value separately absent
  // -- Inventory cost. Documented: the unit cost is shown in the item panel (founders / Inventory managers); the stock LIST has no cost column (the first round-1 "failure" expected it there).
  // Original failure 1 was a wrong path: "Latest cost" is an opt-in column (lib/inventory/stock-list.ts; stock/page.tsx withCosts only when cols has "cost"). Test the path that can show it, and keep the default list as its own check.
  const COSTCOLS = "/inventory/stock?cols=item,usable,warehouse,out,cost";
  await check("Inventory costs shown to a founder (stock list, cost column chosen)", "ceo", COSTCOLS, { see: SENT.invCost, query: { cols: "item,usable,warehouse,out,cost" } });
  await check("Inventory costs absent for the warehouse operator (stock list, cost column chosen)", "hr1", COSTCOLS, { ...PAGE("Scan a label"), absent: [SENT.invCost, "Latest cost"] });
  await check("Inventory costs: the founder's default stock list has no cost column (cost is opt-in)", "ceo", "/inventory/stock", { outcome: "allowed", seeAll: ["Scan a label"], absent: [SENT.invCost] });
  if (ID.laptopItem) await check("Inventory costs shown to a founder (item panel)", "ceo", `/inventory/stock?open=${ID.laptopItem}`, { see: SENT.invCost, query: { open: ID.laptopItem } });
  await check("Inventory costs absent for the warehouse operator (stock list, rendered and raw)", "hr1", "/inventory/stock", { ...PAGE("Scan a label"), absent: [SENT.invCost] });
  if (ID.laptopItem) await check("Inventory costs absent for the warehouse operator (item panel)", "hr1", `/inventory/stock?open=${ID.laptopItem}`, { ...PAGE("Scan a label"), absent: [SENT.invCost] });
  await check("Inventory costs absent for the warehouse operator (labels)", "hr1", "/inventory/labels", { ...PAGE("Print labels"), absent: [SENT.invCost] });
  await check("Inventory costs absent for a person who only requests equipment (stock)", "lead", "/inventory/stock", { ...PAGE("Scan a label"), absent: [SENT.invCost] });
  await check("Inventory costs absent for an ordinary employee (my equipment)", "emp", "/inventory/mine", { ...PAGE("Equipment assigned to me"), absent: [SENT.invCost] });
  // -- Pay, bank, passport, goals, leave on the long-name record, each marker proved on its own authorised surface (positive) and absent elsewhere (negative)
  const L = `/employees/${ID.longEmp}`;
  const LEAVE_DATE = ID.longLeaveStart ?? "2027-02-04";
  const SURF = [["pay", "compensation", { seeAll: ["77,777.77"], seeRaw: ["77777.77"] }, [SENT.salaryLong]], ["bank", "compensation", { seeAll: ["FICT-IBAN-6001"] }, ["FICT-IBAN-6001"]], ["passport", "documents", { seeAll: ["FICT-PASS-7771"] }, ["FICT-PASS-7771"]], ["goal", "performance", { seeAll: ["LONG-GOAL-6001"] }, ["LONG-GOAL-6001"]], ["leave dates", "leave", { seeAll: [LEAVE_DATE] }, [LEAVE_DATE]]];
  for (const [what, tab, pos, neg] of SURF) await check(`${what} shown to an HR Admin on its own tab (${tab}), formatted and raw where both exist`, "hr1", `${L}?tab=${tab}`, { ...pos, query: { tab } });
  for (const [what, tab, , neg] of SURF.filter((x) => ["goal", "leave dates"].includes(x[0]))) await check(`${what} shown to the real line manager on ${tab}`, "mgr", `${L}?tab=${tab}`, { seeAll: neg, query: { tab } });
  for (const u of ["emp", "lead", "pol.worker", "emp.unrelated"]) await check(`Protected content absent for ${u} (record not found for them)`, u, `${L}?tab=compensation`, { ...hidden, absent: [...SURF.flatMap((x) => x[3]), "Bilingual-Longname"] });
  // Original failure 2 (name conflated with pay): a system administrator may read the documented metadata (name, title) and none of the protected content, on every tab and on the denied-tab fallback.
  for (const u of ["admin", "sysadmin.unlinked", "ceo"]) for (const [what, tab, , neg] of SURF) if (!(u === "ceo" && what === "leave dates")) await check(`${what} absent for ${u} (tab=${tab}: Overview fallback, name allowed)`, u, `${L}?tab=${tab}`, { outcome: "allowed", seeAll: ["Bilingual-Longname"], absent: neg });
  for (const [what, tab, , neg] of SURF.filter((x) => ["pay", "bank", "passport"].includes(x[0]))) await check(`${what} absent for the line manager (tab=${tab})`, "mgr", `${L}?tab=${tab}`, { outcome: "allowed", seeAll: ["Bilingual-Longname"], absent: neg });
  // A CEO of the company is entitled to the Leave tab (canViewEmployeeLeave includes C-level in the company): the leave dates are an authorised positive for them, proved on that tab.
  await check("leave dates shown to the CEO on the Leave tab (C-level in the company is entitled)", "ceo", `${L}?tab=leave`, { seeAll: SURF.find((x) => x[0] === "leave dates")[3], query: { tab: "leave" } });
  const APPR = "/performance/appraisals/00000000-0000-4000-8000-0000d0007101";
  await check("Appraisal text shown to HR on the appraisal page (positive control)", "hr1", APPR, { seeRaw: ["LONG-APPRAISAL-6001"] });
  // A denial must be the specific not-found / no-access page; a generic "could not load" can never prove a denial.
  for (const u of ["sysadmin.unlinked", "admin", "emp.unrelated", "ceo"]) await check(`Appraisal text absent for ${u} (specific denial, not a load failure)`, u, APPR, { outcome: "denied", denial: /couldn.t find that|do not have access|not allowed to (?:see|view|open)|restricted to/i, notSays: DENIAL.couldNotLoad, absent: ["LONG-APPRAISAL-6001"] });
  // -- Private profile fields (personal email, personal phone, full date of birth): the employee and HR Admin within scope ONLY. Each field is proved on its own for each audience.
  const EVE = ID.eve, EVE_DOB = ID.eveDob;
  const PRIV = [["personal email", "eve.private.5001@example.invalid"], ["personal phone", "+971 50 000 5001"], ["date of birth (full date)", EVE_DOB], ["birth year", EVE_DOB ? EVE_DOB.slice(0, 4) : null]];
  const PRIVATE_OK = [["emp", "the employee themself"], ["hr1", "HR Admin in scope"]];
  const PRIVATE_NO = [["fin.only", "a Finance-only login (legitimate employee metadata access)"], ["mgr", "the reporting manager"], ["admin", "a linked System Administrator"], ["sysadmin.unlinked", "an unlinked System Administrator"], ["ceo", "the CEO (a title alone)"], ["pol.exec", "a group CEO of another company"], ["ceo.global", "an unscoped executive with no employee record"], ["cto.sa", "a CTO scoped to another country"]];
  for (const [what, marker] of PRIV) {
    for (const [u, who] of PRIVATE_OK) if (what !== "birth year") await check(`Private ${what} shown to ${who}`, u, `/employees/${EVE}`, marker ? { seeAll: [marker], blocked: undefined } : { blocked: "Eve's birth date fixture is missing (run seed/birthdays.sh)" });
    for (const [u, who] of PRIVATE_NO) await check(`Private ${what} absent for ${who}`, u, `/employees/${EVE}`, marker ? (["pol.exec", "cto.sa"].includes(u) ? { ...hidden, absent: [marker] } : { outcome: "allowed", seeAll: ["Eve"], absent: [marker] }) : { blocked: "Eve's birth date fixture is missing (run seed/birthdays.sh)" });
  }
  for (const u of ["admin", "sysadmin.unlinked", "ceo", "mgr", "fin.only"]) await check(`Private fields absent on the denied-tab fallback for ${u} (tab=compensation falls back to Overview)`, u, `/employees/${EVE}?tab=compensation`, { outcome: "allowed", seeAll: ["Eve"], absent: PRIV.map((x) => x[1]).filter(Boolean) });
  await check("An unrelated employee cannot open the record at all (no private field, no name)", "emp.unrelated", `/employees/${EVE}`, { ...hidden, absent: PRIV.map((x) => x[1]).filter(Boolean) });
  // -- Managerless employee: an unlinked login gains no manager tab, no direct tab request works and no manager-only content (null === null is not a match)
  const NOB = ["NOBOSS-GOAL-7001", "NOBOSS-LEAVE-7001", "NOBOSS-APPRAISAL-7001", "66,666.66", "FICT-IBAN-7001", "FICT-PASS-7001", "noboss.private.7001@example.invalid", "2027-02-04"];
  await check("Managerless employee: the unlinked System Administrator is offered the Overview tab only", "sysadmin.unlinked", `/employees/${ID.noboss}`, { seeAll: ["Noor"], absent: [/\bEmployment\b[\s\S]{0,60}\bLeave\b/, "Start appraisal", "Record an exceptional overnight extension"] });
  for (const tab of ["employment", "leave", "attendance", "assets", "performance", "compensation"]) await check(`Managerless employee: direct request for the ${tab} tab by the unlinked System Administrator shows no protected data and no manager action`, "sysadmin.unlinked", `/employees/${ID.noboss}?tab=${tab}`, { outcome: "allowed", seeAll: ["Noor"], absent: [...NOB, "Start appraisal", "Record an exceptional overnight extension", "No goals yet", "No leave requests yet"] });
  await check("Managerless employee: HR sees pay, bank and the leave tab (positive control)", "hr1", `/employees/${ID.noboss}?tab=compensation`, { seeAll: ["Noor", "FICT-IBAN-7001", "66,666.66"], query: { tab: "compensation" } });
  await check("A real reporting manager keeps the manager tabs (Eve's manager sees Leave and Performance)", "mgr", `/employees/${EVE}`, { seeAll: ["Leave", "Performance"] });
  // -- Birthdays today (My Day): EVERY policy case is an acceptance check (the five Round 3 "observations" were promoted when the notice moved to the database operation birthdays_today()).
  // A required fixture that is missing BLOCKS the run (never a silent pass). The notice and the "Upcoming birthdays" card are asserted separately, each within its own section: a name elsewhere on My Day proves nothing.
  const DOBS = [EVE_DOB, EVE_DOB ? EVE_DOB.replace(/^\d{4}/, "1985") : null].filter(Boolean);
  const NOHR = ["People & HR today"];
  const N = (spec) => ({ scope: "notice", ...spec });
  const CARD = (spec) => ({ scope: "upcoming", ...spec });
  const BD_NEED = [["Sami", "Saudi"], ["Salma", "Saudi"], ["Cyrus", "Cto"], ["Olga", "Other"], ["Otto", "Other"], ["Lena", "Lonely"], ["Rhea", "Revoked"], ["Tom", "Gone"], ["Tia", "Gone"], ["Una", "Unrelated"], ["Pola", "Pracownik"], ["Noor", "Noboss"]];
  const bdMissing = BD_NEED.filter(([f, l]) => one(`select id from employees where first_name='${f}' and last_name='${l}' limit 1`) === null).map((x) => x.join(" "));
  const BD_BLOCK = bdMissing.length ? `required birthday fixtures are missing (${bdMissing.join(", ")}): run seed/birthdays.sh` : undefined;
  const bd = (label, user, path, spec) => check(label, user, path, { ...spec, ...(BD_BLOCK ? { blocked: BD_BLOCK } : {}) });
  const LOCAL = ["Eve Employee", "Una Unrelated", "Leo Lead"]; // today, UAE company A
  const NEVER = ["Tom Gone", "Tia Gone", "Max Manager", "Noor Noboss", "Lea Leap", "Luca Leap", "Lena Lonely"]; // former, yesterday, tomorrow, not today
  const absentFrom = (...keep) => ["Eve Employee", "Una Unrelated", "Leo Lead", "Olga Other", "Sami Saudi", "Pola Pracownik", "Piotr Prezes-Nogrant", ...NEVER].filter((n) => !keep.includes(n));
  // 1. the celebrant: the greeting once, with the verified given name, and not repeated in the team list; the others stay visible
  await bd("My Day: the employee's own birthday greeting appears exactly once, with the verified given name", "emp", "/", { seeAll: ["Happy Birthday, Eve"], count: { "Happy Birthday": 1 }, absent: [...DOBS, ...NOHR] });
  await bd("My Day notice: the celebrant is not repeated in the team list and sees the other local celebrants (outside their normal employee-row scope)", "emp", "/", N({ seeAll: ["Birthdays today", "Una Unrelated", "Leo Lead"], count: { "Una Unrelated": 1, "Leo Lead": 1 }, absent: absentFrom("Una Unrelated", "Leo Lead") }));
  await bd("My Day: a second celebrant (Una Unrelated) is greeted once and Eve and Leo stay in the list", "emp.unrelated", "/", { seeAll: ["Happy Birthday"], count: { "Happy Birthday": 1 } });
  await bd("My Day notice (Una Unrelated): the other local celebrants, not herself", "emp.unrelated", "/", N({ seeAll: ["Eve Employee", "Leo Lead"], absent: absentFrom("Eve Employee", "Leo Lead") }));
  // 2. non-executives: own company AND country; manager, HR, Finance, sysadmin get no title exception
  await bd("My Day notice: a UAE manager sees all local celebrants, outside their reports", "mgr", "/", N({ seeAll: ["Birthdays today", ...LOCAL], absent: absentFrom(...LOCAL) }));
  await bd("My Day notice: HR Admin sees the local celebrants once each (and no executive-style region labels)", "hr1", "/", N({ seeAll: ["Birthdays today", ...LOCAL], count: { "Una Unrelated": 1, "Leo Lead": 1, "Eve Employee": 1 }, absent: [...absentFrom(...LOCAL), "(UAE)", "(Poland)"] }));
  await bd("My Day notice: a linked System Administrator gets the local notice only", "admin", "/", N({ seeAll: ["Birthdays today", ...LOCAL], absent: absentFrom(...LOCAL) }));
  await bd("My Day notice: an unlinked System Administrator has no verified membership, so no notice", "sysadmin.unlinked", "/", { outcome: "allowed", seeAny: ["My Day", "Good "], absent: ["Birthdays today", ...LOCAL.slice(1), "Sami Saudi", "Pola Pracownik", ...DOBS, ...NOHR] });
  await bd("My Day notice: a Saudi colleague of the same company and country is delivered to the Saudi employee, and nobody else", "sa.worker", "/", N({ seeAll: ["Birthdays today", "Sami Saudi"], absent: absentFrom("Sami Saudi") }));
  await bd("My Day notice: same country but a DIFFERENT company: the other company's celebrant (Olga Other) is not shown to Eve's company, and Otto sees only Olga", "other.co", "/", N({ seeAll: ["Birthdays today", "Olga Other"], absent: absentFrom("Olga Other") }));
  await bd("My Day notice: nobody else in that company and country celebrates, so there is no notice (and My Day still loads)", "lonely", "/", { outcome: "allowed", seeAny: ["My Day", "Good "], absent: ["Birthdays today", ...LOCAL, "Olga Other", "Sami Saudi", "Pola Pracownik"] });
  // 3. executives: every region with the right label, by the actual active role, whatever the scope
  const ALL7 = ["Eve Employee (UAE)", "Una Unrelated (UAE)", "Leo Lead (UAE)", "Olga Other (UAE)", "Sami Saudi (Saudi Arabia)", "Pola Pracownik (Poland)", "Piotr Prezes-Nogrant (Poland)"];
  const allBut = (who) => ALL7.filter((n) => !n.startsWith(who));
  const EXEC_NEVER = [...NEVER];
  await bd("My Day notice: the UAE CEO also sees today's Polish and Saudi birthdays with region labels, and no former employee", "ceo", "/", N({ seeAll: ["Birthdays today", ...ALL7], absent: EXEC_NEVER }));
  await bd("My Day notice: a Poland-only CEO sees every region (UAE, Saudi Arabia, Poland) but not themself, and has their own greeting once", "pol.exec.nogrant", "/", N({ seeAll: ["Birthdays today", ...allBut("Piotr")], absent: ["Piotr Prezes-Nogrant", ...EXEC_NEVER] }));
  await bd("My Day: the Poland-only CEO's own birthday greeting appears exactly once, with no private value", "pol.exec.nogrant", "/", { seeAll: ["Happy Birthday"], count: { "Happy Birthday": 1 }, absent: DOBS });
  await bd("My Day notice: a CTO scoped to Saudi Arabia sees every region", "cto.sa", "/", N({ seeAll: ["Birthdays today", ...ALL7], absent: EXEC_NEVER }));
  await bd("My Day notice: an executive with NO employee link is served by the verified active role alone", "ceo.global", "/", N({ seeAll: ["Birthdays today", ...ALL7], absent: EXEC_NEVER }));
  await bd("My Day notice: an executive whose CEO role was revoked is served only as the ordinary employee they are (the worldwide exception is gone)", "ceo.revoked", "/", N({ seeAll: ["Birthdays today", ...LOCAL], absent: [...absentFrom(...LOCAL), "(UAE)"] }));
  // 4. no private value, no profile link and no extra access arrives with the notice
  for (const u of ["emp", "ceo", "pol.exec.nogrant", "cto.sa", "ceo.global", "sa.worker"]) await bd(`My Day: no birth date or year reaches ${u}`, u, "/", { seeAll: ["Birthdays today"], absent: DOBS });
  await bd("My Day notice carries no profile link or contact (a link inside the notice would be a finding)", "ceo", "/", { outcome: "allowed", seeAll: ["Birthdays today"], noLinkIn: '[data-testid="birthdays-today"]' });
  // 5. the older card: Upcoming birthdays is days 1 to 3 only, same authorised audience (HR Admin, CEO, CTO of the company), now without the date of birth
  await bd("Upcoming birthdays card: HR Admin sees tomorrow's birthday (Noor Noboss) once; nobody celebrating today and no former employee is in the card", "hr1", "/", CARD({ seeAll: ["Upcoming birthdays", "Noor Noboss"], count: { "Noor Noboss": 1 }, absent: ["Tom Gone", "Tia Gone", "Eve Employee", "Una Unrelated", "Leo Lead", "Olga Other", "Sami Saudi", "Pola Pracownik", "Today"] }));
  await bd("Upcoming birthdays card: the UAE CEO (company authority) sees the same advance notice", "ceo", "/", CARD({ seeAll: ["Upcoming birthdays", "Noor Noboss"], absent: ["Tom Gone", "Tia Gone", "Eve Employee", "Una Unrelated", "Leo Lead", "Today"] }));
  for (const u of ["pol.exec.nogrant", "cto.sa", "emp", "mgr", "admin", "sa.worker", "ceo.revoked"]) await bd(`Upcoming birthdays card: absent for ${u} (a country-scoped executive or an ordinary role gets no advance view; nothing was broadened)`, u, "/", { outcome: "allowed", seeAny: ["My Day", "Good "], absent: ["Upcoming birthdays", "Noor Noboss"] });
  // 6. unrelated profile access stays denied, whatever the notice shows
  await bd("An ordinary employee still cannot open a celebrating colleague's profile (the notice grants no profile access)", "emp", `/employees/${ID.unrel}`, { ...hidden, absent: ["Una Unrelated", "unrelated.private.7002@example.invalid", "+971 50 000 7002"] });
  await check("Payroll run shown to HR / Finance people", "hr1", `/payroll/${ID.run}`, { see: SENT.salaryLong });
  for (const u of ["emp", "mgr", "lead", "pol.worker"]) await check(`Payroll run absent for ${u}`, u, `/payroll/${ID.run}`, { ...hidden, absent: [SENT.salaryLong, SENT.salaryEve] });
  for (const u of ["emp", "mgr", "pol.worker"]) await check(`Payroll list absent for ${u}`, u, "/payroll", { outcome: "denied", denial: /Payroll export is restricted to HR Admin, Finance, CEO, and CTO/i, absent: [SENT.salaryLong, SENT.salaryEve] });
  await check("Other-company pay absent for the UAE founder (Polish employee)", "ceo", `/employees/${ID.pola}`, { ...hidden, absent: [SENT.salaryPol] });
  await check("Other-company pay absent for an employee's own list (scoped list, no Polish or other people's rows)", "emp", "/employees", { outcome: "safe-empty", denial: /You and the people who report to you/i, absent: [SENT.salaryPol, SENT.salaryLong, "Bilingual-Longname", "Pracownik"] });
  const EMPONLY = { "/employees": ["safe-empty", /You and the people who report to you/i], "/payroll": ["denied", /Payroll export is restricted/i], "/performance/cycles": ["denied", /Performance cycles are managed by HR Admin/i], "/audit-log": ["denied", /audit log is restricted to HR Admin and System Administrator/i], "/people-access": ["denied", /You cannot manage people or access/i], "/admin/companies": ["denied", /need the System Administrator role/i] };
  for (const [p, [outcome, denial]] of Object.entries(EMPONLY)) await check(`Employee-only login: ${p} is ${outcome === "denied" ? "refused" : "scoped to their own team"}`, "emp", p, { outcome, denial, absent: [SENT.salaryLong, SENT.salaryEve, "Bilingual-Longname", "Fictional shader"] });
  // The leave list shows balances, dates and type (not the free-text reason): the round-1 marker "Fictional family trip" was the wrong thing to expect.
  await check("Employee-only login sees own leave requests (dates and status)", "emp", "/leave", { seeAll: ["Your leave balances and requests", ID.eveLeaveStart ?? "2027-01-05", "2026-12-06", "2026-11-06"], seeAny: ["Waiting to enter the approval queue", "Submitted", "submitted"] });
  await check("Employee-only login: another employee's request does not appear in the list (distinct dates, not a reason)", "emp", "/leave", { seeAll: ["Your leave balances and requests"], absent: [ID.leoLeaveStart ?? "2026-12-19"] });
  await check("Approver sees the reason text of the request (positive control)", "mgr", "/approvals", { seeAll: ["Fictional family trip"] });
  await check("Employee-only login: approvals queue holds nobody else's request", "emp", "/approvals", { outcome: "safe-empty", denial: /Nothing waiting on you right now/i, absent: [SENT.title.leoClaim, SENT.title.leoLeave, SENT.title.maxSheet] });
  await check("Manager sees the waiting approvals of the people reporting to them", "mgr", "/approvals", { seeAll: ["Eve", "Leo"] });
  await check("Employee cannot open a colleague's timesheet", "emp", `/timesheets/${ID.tsOther}`, { ...hidden, absent: [SENT.title.maxSheet] });
  await check("Employee cannot open a colleague's claim", "emp", `/reimbursements/${ID.claimLeo}`, { ...hidden, absent: [SENT.title.leoClaim] });
  await check("Employee sees own timesheet hours", "emp", `/timesheets/${ID.ts}`, { see: ["Fictional installation planning"] });
  // -- Finance
  await check("Finance amounts shown to a Finance person (budget detail)", "hr1", `/finance/project-budgets/${ID.expo}`, { see: SENT.budget });
  await check("Finance amounts shown read-only to the view-only founder", "ceo", `/finance/project-budgets/${ID.expo}`, { see: SENT.budget });
  for (const u of ["emp", "lead", "pol.worker"]) {
    await check(`Finance amounts absent for ${u} (list)`, u, "/finance/project-budgets", { outcome: "denied", denial: /do not have access to project budgets/i, absent: [SENT.budget] });
    await check(`Finance amounts absent for ${u} (budget detail)`, u, `/finance/project-budgets/${ID.expo}`, { outcome: "denied", denial: /do not have access to this budget/i, absent: [SENT.budget] });
  }
  await check("Finance amounts absent for a project member without budget access (project budget tab)", "hr", `/projects/${ID.expo}/budget`, { outcome: "allowed", seeAll: ["Fictional Heritage Expo"], absent: [SENT.budget] });
  // -- Other company
  for (const [lbl, path, mk] of [["Sales enquiry", `/sales/opportunities/${ID.oppNew}`, SENT.title.enquiry], ["Sales list", "/sales/opportunities?status=all", SENT.title.enquiry]]) await check(`Other company: ${lbl} hidden`, "pol.worker", path, { outcome: "denied", denial: /do not have Sales access/i, absent: [mk], expectPath: path.split("?")[0] });
  for (const [lbl, path] of [["project", `/projects/${ID.expo}`], ["projects list", "/projects"]]) await check(`Other company: ${lbl} hidden`, "pol.worker", path, { outcome: "denied", denial: /do not have Projects access/i, absent: [SENT.title.expo] });
  await check("Other company: inventory request hidden", "pol.worker", `/inventory/requests/${ID.request}`, { outcome: "denied", denial: /does not exist, or you do not have access to it/i, absent: ["Fictional gallery kit"] });
  await check("Other company: timesheet hidden", "pol.worker", `/timesheets/${ID.ts}`, { ...hidden, absent: [SENT.title.eveSheet, "Fictional installation planning"] });
  await check("Other company: employee detail hidden", "pol.worker", `/employees/${ID.longEmp}`, { ...hidden, absent: [SENT.title.longEmp] });
  // The Polish executive holds a DELIBERATE UAE Budget finance grant (seed/budget.sh). B1 verified the grant rows; the grant-independent denial is proved with the UNGRANTED executive.
  await check("Polish executive WITH a deliberate UAE Finance grant reads the UAE budget (positive control)", "pol.exec", `/finance/project-budgets/${ID.sup}`, { seeAll: ["Fictional truck"] });
  for (const u of ["pol.exec.nogrant", "pol.worker"]) {
    await check(`Same-role Polish executive WITHOUT the grant (${u}): UAE budget detail denied`, u, `/finance/project-budgets/${ID.sup}`, { outcome: "denied", denial: /do not have access to this budget/i, absent: ["Fictional truck", "Fictional specialist crane", "2,750,000"] });
    await check(`${u}: UAE budget list denied`, u, "/finance/project-budgets", { outcome: "denied", denial: /do not have access to project budgets/i, absent: ["Fictional truck", "2,750,000"] });
  }
  // -- No grant
  await check("Sales without a Sales grant is a calm no-access card", "admin", "/sales/opportunities", { outcome: "denied", denial: /do not have Sales access/i, absent: [SENT.title.enquiry] });
  await check("Inventory without a grant is a calm no-access card", "admin", "/inventory/stock", { outcome: "denied", denial: /do not have Inventory access/i, absent: [SENT.invCost, "Laptop 14 inch"] });
  // -- a failed read says it could not load (a malformed record id makes the server read fail): never "empty", never "no access"
  for (const [label, user, path] of [["employee", "hr1", "/employees/not-a-uuid"], ["project", "mgr", "/projects/not-a-uuid"], ["inventory request", "ceo", "/inventory/requests/not-a-uuid"], ["payroll run", "hr1", "/payroll/not-a-uuid"], ["timesheet", "emp", "/timesheets/not-a-uuid"], ["reimbursement", "emp", "/reimbursements/not-a-uuid"], ["sales enquiry", "ceo", "/sales/opportunities/not-a-uuid"], ["finance budget", "hr1", "/finance/project-budgets/not-a-uuid"]]) {
    // a malformed id makes the server read fail: the page must SAY so ("could not load", or "not found" when the route resolves the id itself); never an empty page, never "no access"
    await check(`Malformed ${label} id: the page says what happened`, user, path, { outcome: "failed-read", denial: new RegExp(`${DENIAL.couldNotLoad.source}|${DENIAL.notFound.source}`, "i"), expectPath: path.split("?")[0], notSays: DENIAL.noAccess });
  }
  for (const p of pages.values()) await p.context().close();
}

const browser = await chromium.launch();
if (MODE === "screens" || MODE === "all") await runScreens(browser);
if (MODE === "boundaries" || MODE === "all") await runBoundaries(browser);
await browser.close();
const stamp = `${LABEL}-${TREE}`;
writeFileSync(`${RESULTS}/module-checks-${stamp}.json`, JSON.stringify({ label: LABEL, tree: TREE, viewports: VIEWPORTS, themes: THEMES, ids: ID, screens: results, boundaries: bres }, null, 1));
const nf = results.filter((r) => r.status === "FAIL").length, nn = results.filter((r) => r.status === "NOT-REACHABLE").length, bf = bres.filter((r) => r.kind !== "observation" && r.result === "FAIL").length;
const acc = bres.filter((r) => r.kind !== "observation"), obs = bres.filter((r) => r.kind === "observation");
const cnt = (arr, v) => arr.filter((r) => r.result === v).length;
console.log(`\nscreens: ${results.length} captures, ${results.filter((r) => r.status === "PASS").length} pass, ${nf} fail, ${nn} not reachable`);
console.log(`boundaries (acceptance): ${acc.length} checks = ${cnt(acc, "PASS")} pass, ${cnt(acc, "FAIL")} fail, ${cnt(acc, "BLOCKED")} blocked`);
console.log(`boundaries (observations, NOT counted above): ${obs.length} = ${cnt(obs, "PASS")} as stated, ${obs.length - cnt(obs, "PASS")} differ (open gaps are listed in docs/enginious-os/modules/birthdays-today.md)   (tree ${TREE}; ${RESULTS}/module-checks-${stamp}.json)`);
process.exit(nf + cnt(acc, "FAIL") + cnt(acc, "BLOCKED") > 0 ? 1 : 0);
