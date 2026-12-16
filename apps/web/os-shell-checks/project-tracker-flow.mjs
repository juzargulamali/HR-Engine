// Real-browser check of the Tracker (Enginious OS upgrade, Phase 1). LOCAL STACK ONLY (see README.md). Seed first with `seed/project-tracker.sh`, then run against the production build.
//   MODE=after (default)  asserts the behaviour and takes the screenshots of the new interface
//   MODE=before           takes the same screenshots of the OLD build (main) with no assertions, for the before/after pairs
// Fictional data only: a mall with four activations and no requirements (and an empty draft equipment request), and an exhibition of eight activations in three zones.
// Checks: the landing for a manager and a member, the populated Tracker at 390 and 1366 px in both themes, a row opened and its next action followed and returned to, one permitted draft
// edit through the existing form, filters and search, a direct link that a filter would hide, the old addresses, the Files tab, the Work page's single listing of the equipment draft,
// overflow (page and nested wrappers), a member who may not edit, a summary-only viewer, and two pages outside Projects after the shared styling change.
import { chromium, newPage, login, BASE, psql as sql } from "./lib.mjs";
import { mkdirSync } from "node:fs";
const MODE = process.env.MODE === "before" ? "before" : "after";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/tracker-shots";
mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();
let page = null; let fails = 0; let passes = 0;
const DESKTOP = { width: 1366, height: 900 }; const PHONE = { width: 390, height: 844 };
const as = async (email, viewport = DESKTOP, theme = "dark") => { if (page) await page.context().close(); page = await newPage(browser, viewport, theme); await login(page, `${email}@e2e.local`); return page; };
const step = async (name, fn) => {
  if (MODE === "before" && /^assert:/.test(name)) return;
  try { await fn(); passes++; console.log("PASS", name); }
  catch (e) { fails++; console.log("FAIL", name, "::", String(e.message).split("\n")[0]); await page.screenshot({ path: `${SHOTS}/fail-${name.replace(/\W+/g, "_").slice(0, 50)}.png`, fullPage: true }).catch(() => {}); }
};
const idOf = (name) => sql(`select id from proj_projects where name like '${name}%'`);
const EXPO = idOf("Fictional Heritage Expo"); const FOUR = idOf("Fictional Mall Kiosks");
const text = async () => (await page.locator("main").innerText().catch(() => page.locator("body").innerText()));
const go = async (path) => { await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); };
const shot = async (name, full = true) => { await page.screenshot({ path: `${SHOTS}/${MODE}-${name}.png`, fullPage: full }); };
// The page as it is first seen (the real viewport) and the whole page, side by side.
const shotBoth = async (name) => { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: `${SHOTS}/${MODE}-${name}-viewport.png`, fullPage: false }); await page.screenshot({ path: `${SHOTS}/${MODE}-${name}.png`, fullPage: true }); };
const rect = async (sel) => page.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, b: r.y + r.height, r: r.x + r.width }; }).catch(() => null);
const overlaps = (a, b) => !!a && !!b && a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
// Which of the page's interactive elements sit under the floating Chat button at this scroll position (visible ones only). The bottom navigation is checked separately: a row that continues
// below it is simply scrolled, so what matters is that the first row is above it and that the end of the page can be scrolled clear of it.
const coveredByFloating = async () => page.evaluate(() => {
  const fixed = [...document.querySelectorAll('[data-testid="chat-launcher"]')].filter((e) => getComputedStyle(e).display !== "none").map((e) => e.getBoundingClientRect());
  const hit = []; const gone = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === 'none' || c.visibility === 'hidden') return true; if ((c.overflowX === 'hidden' || c.overflowY === 'hidden' || c.clip !== 'auto') && (a.clientWidth <= 2 || a.clientHeight <= 2)) return true; } return false; }; /* computed rendered visibility, not class names: max-sm:sr-only is visible on a desktop */ 
  for (const e of document.querySelectorAll("main a, main button, main summary, main input")) {
    if (gone(e)) continue;
    const d = e.closest("details"); if (d && !d.open && !e.closest("summary")) continue;       // a closed disclosure's contents are not drawn
    const r = e.getBoundingClientRect(); if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight) continue;
    for (const f of fixed) if (r.left < f.right && f.left < r.right && r.top < f.bottom && f.top < r.bottom) hit.push(`${e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 30)}"`);
  }
  return hit.slice(0, 4);
});
// No sideways scroll on the page, and none inside any wrapper (a clipped table or menu hides what it cannot show).
const noOverflow = async (what) => {
  const r = await page.evaluate(() => {
    const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const gone = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === 'none' || c.visibility === 'hidden') return true; if ((c.overflowX === 'hidden' || c.overflowY === 'hidden' || c.clip !== 'auto') && (a.clientWidth <= 2 || a.clientHeight <= 2)) return true; } return false; }; /* computed rendered visibility, not class names: max-sm:sr-only is visible on a desktop */ const bad = [...document.querySelectorAll("main *")].filter((e) => { if (gone(e)) return false; const s = getComputedStyle(e); /* Signature S1: ONLY the two one-line phone strip elements (next step, history) at phone width are deliberately ellipsised; the opened breakdown shows them in full (checked by signature-interaction.mjs). Nothing else is exempt. */ if (innerWidth <= 639 && s.textOverflow === "ellipsis" && e.matches("[data-testid=plan-summary] summary [data-testid=summary-next], [data-testid=plan-summary] summary [data-testid=summary-history]")) return false; return e.scrollWidth > e.clientWidth + 1 && /(auto|scroll|hidden)/.test(s.overflowX) && e.clientWidth > 0; })
      .slice(0, 3).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} ${e.scrollWidth}>${e.clientWidth}`);
    return { page, bad };
  });
  if (r.page > 1) throw new Error(`${what}: the page scrolls sideways by ${r.page}px`);
  if (r.bad.length) throw new Error(`${what}: clipped content in ${r.bad.join("; ")}`);
};
const toggle = async (key) => { const b = page.getByTestId(`tracker-toggle-${key}`); if ((await b.getAttribute("aria-expanded")) !== "true") await b.click(); };

// ------------------------------------------------------------------------------------------------------------------------------ the manager
await as("mgr");
await step("assert: the project home lands a manager on the Tracker, and a member on Work", async () => {
  await page.goto(`${BASE}/projects/${EXPO}`, { waitUntil: "networkidle" });
  if (!page.url().endsWith(`/projects/${EXPO}/delivery`)) throw new Error(`a manager landed on ${page.url()}`);
  const t = await page.locator("nav[aria-label='Project sections'] a").allInnerTexts();
  if (!/^Tracker,Work,Timeline,Equipment,Files(,Budget)?$/.test(t.join(","))) throw new Error(`tabs: ${t.join(",")}`);
  if ((await page.locator("nav[aria-label='Project sections'] [aria-current='page']").innerText()).trim() !== "Tracker") throw new Error("the Tracker tab is not the active one");
});
await go(`/projects/${FOUR}/delivery`);
await step("assert: four activations with no requirement read as four rows needing requirements, never as an empty plan", async () => {
  const t = await text();
  if (/Nothing in the plan yet|Add the first technology or activation/.test(t)) throw new Error("the false empty message is back");
  if (!/4 activations need requirements/.test(t)) throw new Error("the count is missing");
  for (const k of ["D001", "D002", "D003", "D004"]) if (!(await page.getByTestId(`tracker-add-${k}`).isVisible())) throw new Error(`no Add requirements action on ${k}`);
});
await shotBoth("four-1366-dark");
await step("assert: Add requirements opens that row on the existing form and one draft requirement is saved", async () => {
  await page.getByTestId("tracker-add-D002").click();
  await page.waitForTimeout(300);
  if ((await page.getByTestId("dp-activation-D002").getAttribute("data-open")) !== "true") throw new Error("the row did not open");
  await page.getByTestId("dp-activation-D002").getByRole("button", { name: "Add requirement" }).click();
  const d = page.getByRole("dialog"); await d.waitFor();
  const sec = d.getByLabel("Section"); if (await sec.count()) await sec.selectOption({ label: "Content" }).catch(() => {});
  await d.getByLabel(/What is needed|Content name|Deliverable/i).first().fill("Wayfinding map artwork");
  await d.getByRole("button", { name: "Add requirement" }).click();
  for (let i = 0; i < 40 && sql(`select count(*) from proj_dp_lines where project_id='${FOUR}' and description='Wayfinding map artwork'`) !== "1"; i++) await page.waitForTimeout(250);
  if (sql(`select count(*) from proj_dp_lines where project_id='${FOUR}' and description='Wayfinding map artwork'`) !== "1") throw new Error("the requirement was not saved");
  await page.keyboard.press("Escape").catch(() => {});
  await page.reload({ waitUntil: "networkidle" });
  const t = await text();
  if (!/3 activations need requirements/.test(t)) throw new Error("the count did not follow the save");
});

await go(`/projects/${EXPO}/delivery`);
await step("assert: at least three activation rows are fully visible in the first 1366 x 900 screen, with one primary action and a collapsed attention line", async () => {
  const rows = await page.locator('[data-testid^="dp-activation-"]').evaluateAll((els) => els.slice(0, 6).map((e) => { const r = e.getBoundingClientRect(); return { key: e.getAttribute("data-testid"), top: r.top, bottom: r.bottom }; }));
  const fully = rows.filter((r) => r.top >= 0 && r.bottom <= 900).length;
  if (fully < 3) throw new Error(`only ${fully} rows fit: ${rows.map((r) => `${r.key}@${Math.round(r.top)}-${Math.round(r.bottom)}`).join(" ")}`);
  if (await page.locator("[data-testid=plan-summary] details").evaluate((d) => d.open)) throw new Error("the attention summary starts open");
  if (!(await page.getByTestId("summary-headline").isVisible()) || !(await page.getByTestId("summary-next").isVisible())) throw new Error("the attention line or the next action is not visible");
  if (!/overdue|blocker|review/.test(await page.getByTestId("summary-counts").innerText())) throw new Error("the critical items are not named on the line");
  const filled = await page.locator("[data-testid=tracker-actions] button").evaluateAll((bs) => bs.filter((b) => /brand-gradient/.test(b.className)).map((b) => b.textContent.trim()));
  if (filled.length !== 1 || !/Add technology/.test(filled[0])) throw new Error(`the primary action: ${JSON.stringify(filled)}`);
  if ((await page.locator("h2", { hasText: /^Tracker$/ }).count()) !== 0) throw new Error("a repeated Tracker heading is back");
  if ((await coveredByFloating()).length) throw new Error(`controls under the floating Chat button: ${(await coveredByFloating()).join(", ")}`);
});
await shotBoth("expo-1366-dark");
await step("assert: the attention line opens to every item, each linked to its row, and shows the site date", async () => {
  await page.getByTestId("summary-headline").click();
  if (!(await page.getByTestId("summary-list").isVisible())) throw new Error("the list did not open");
  const links = await page.getByTestId("summary-list").locator("a").count();
  const counted = await page.getByTestId("summary-attention").innerText();
  if (links < 3 || !/Overdue tasks?|Open blockers?/.test(counted)) throw new Error(`items: ${links}`);
  if (!(await page.getByTestId("summary-site").isVisible())) throw new Error("no site date block");
  await page.getByTestId("summary-headline").click();
});
await step("assert: an overdue activation with no overdue task line is under Needs attention, in the line and in the filter count", async () => {
  sql(`update proj_dp_items set needed_by = current_date - 2 where project_id='${EXPO}' and item_key='D006'`);
  await go(`/projects/${EXPO}/delivery`);
  const before = await page.getByTestId("tracker-filter-attention").innerText();
  if (!/overdue activation/.test(await page.getByTestId("summary-counts").innerText())) throw new Error("the line does not name the overdue activation");
  if (!/\(overdue\)/.test(await page.getByTestId("tracker-date-D006").innerText())) throw new Error("the row does not say overdue");
  await page.getByTestId("tracker-filter-attention").click();
  if (!(await page.getByTestId("dp-activation-D006").isVisible())) throw new Error("D006 is not under Needs attention");
  const head = Number((await page.getByTestId("summary-counts").innerText()).match(/(\d+) activations? to review/)?.[1] ?? -1);
  const chip = Number(before.match(/(\d+)\s*$/)?.[1] ?? -2);
  if (head !== chip) throw new Error(`the line says ${head} to review, the filter says ${chip}`);
  sql(`update proj_dp_items set needed_by = current_date + 40 where project_id='${EXPO}' and item_key='D006'`);
  await go(`/projects/${EXPO}/delivery`);
});
await step("assert: the populated Tracker draws one row per activation with owner, ready-by, source states and a specific next action", async () => {
  const n = await page.locator('[data-testid^="dp-activation-"]').count();
  if (n !== 8) throw new Error(`${n} rows`);
  const t = await text();
  for (const w of ["entrance", "main hall", "lounge", "needs attention", "no requirements yet", "blocked", "on a draft request"]) if (!t.toLowerCase().includes(w)) throw new Error(`missing "${w}"`);
  if (/\d+%/.test(await page.getByTestId("tracker").innerText())) throw new Error("a percentage is shown");
  if (!(await page.getByTestId("tracker-next-D003").innerText()).trim()) throw new Error("no next action on D003");
});
await step("assert: a row opens to the existing breakdown, its next action opens the exact requirement, and going to the task and back returns to the same row", async () => {
  await page.getByTestId("tracker-next-D003").click();
  await page.waitForTimeout(400);
  if ((await page.getByTestId("dp-activation-D003").getAttribute("data-open")) !== "true") throw new Error("the row did not open");
  if (!/open=D003/.test(page.url())) throw new Error(`the address does not name the opened row: ${page.url()}`);
  await shot("expo-1366-row-open-dark", false);
  await page.getByTestId("dp-activation-D003").getByRole("link", { name: "Open task" }).first().click();
  await page.waitForURL(/\/work\?task=/); await page.waitForLoadState("networkidle");
  await page.goBack({ waitUntil: "networkidle" });
  // The page is drawn first and the opened row is taken from the address as soon as it is on screen: allow it a moment.
  await page.waitForFunction(() => document.querySelector('[data-testid="dp-activation-D003"]')?.getAttribute("data-open") === "true", null, { timeout: 5000 }).catch(() => { throw new Error("Back did not return to the opened row"); });
});
await step("assert: filters and search work on the loaded plan, and a direct link beats a filter", async () => {
  await go(`/projects/${EXPO}/delivery`);
  await page.getByTestId("tracker-filter-attention").click();
  const n = Number((await page.getByTestId("tracker-count").innerText()).match(/Showing (\d+) of 8/)?.[1] ?? 0);
  if (n < 2 || n > 7) throw new Error(`Needs attention shows ${n} of 8`);
  await page.getByTestId("tracker-search").fill("zzzz nothing");
  if (!(await page.getByTestId("tracker-no-match").isVisible())) throw new Error("no no-match message");
  if (!/The plan has 8 activations/.test(await page.getByTestId("tracker-no-match").innerText())) throw new Error("no-match does not say the plan has rows");
  await page.getByTestId("tracker-clear").first().click();
  await go(`/projects/${EXPO}/delivery?show=mine&open=D008`);
  if (!(await page.getByTestId("dp-activation-D008").isVisible())) throw new Error("a linked row was hidden by the filter");
  if ((await page.getByTestId("dp-activation-D008").getAttribute("data-open")) !== "true") throw new Error("a linked row was not opened");
});
await step("assert: a summary link followed on the Tracker opens and scrolls to the exact requirement, and a closed linked row stops being pinned", async () => {
  await go(`/projects/${EXPO}/delivery?q=robot%20greeter`);
  const rowsBefore = await page.locator('[data-testid^="dp-activation-"]').count();
  await page.getByTestId("summary-next").getByRole("link").click();
  await page.waitForFunction(() => /open=D003/.test(location.search) && document.querySelector('[data-testid="dp-activation-D003"]')?.getAttribute("data-open") === "true", null, { timeout: 8000 });
  await page.waitForTimeout(500);
  const line = await rect("#dp-L0008");
  if (!line || line.y < 0 || line.b > DESKTOP.height) throw new Error(`the requirement is not in view: ${JSON.stringify(line)}`);
  if (!/q=robot/.test(page.url())) throw new Error(`the search fell out of the address: ${page.url()}`);
  await page.getByTestId("tracker-toggle-D003").click();
  if (await page.getByTestId("dp-activation-D003").count()) throw new Error("a closed linked row is still pinned under the filter");
  if ((await page.locator('[data-testid^="dp-activation-"]').count()) > rowsBefore) throw new Error("the filtered list grew after closing the linked row");
});
await step("assert: the old addresses still land where they did", async () => {
  await go(`/projects/${EXPO}/delivery?view=timeline`);
  if (!(await page.getByTestId("dp-view-timeline").getAttribute("aria-current"))) throw new Error("Work schedule view lost");
  if (!(await page.getByTestId("dp-back-to-tracker").isVisible())) throw new Error("no way back to the Tracker from another view");
  await go(`/projects/${EXPO}/delivery?view=deliverables`);
  if (!(await page.getByTestId("dp-view-deliverables").getAttribute("aria-current"))) throw new Error("Deliverables view lost");
  await go(`/projects/${EXPO}/documents`);
  if ((await page.locator("nav[aria-label='Project sections'] [aria-current='page']").innerText()).trim() !== "Files") throw new Error("Files is not the active tab on the documents page");
  await go(`/projects/${EXPO}/people`); await go(`/projects/${EXPO}/changes`);
});
await step("assert: the Views menu holds every other schedule, with what each is for, and closes on Escape and on an outside tap", async () => {
  await go(`/projects/${EXPO}/delivery`);
  const menu = page.getByTestId("dp-views-menu");
  await menu.locator("summary").click();
  const t = await menu.innerText();
  for (const w of ["Work schedule", "Deliverables", "Site schedule", "Delivery timeline", "Calendar", "Runs on site"]) if (!t.includes(w)) throw new Error(`the menu lacks "${w}"`);
  await page.keyboard.press("Escape");
  if (await menu.evaluate((d) => d.open)) throw new Error("Escape did not close the menu");
  await menu.locator("summary").click(); await page.mouse.click(5, 450);
  if (await menu.evaluate((d) => d.open)) throw new Error("an outside tap did not close the menu");
  await menu.locator("summary").click(); await menu.getByTestId("dp-site-schedule-link").click(); await page.waitForURL(/\/plan\?plan=site/);
});
await step("assert: the header carries Team and Feedback & changes, and the tabs reach Files", async () => {
  await go(`/projects/${EXPO}/delivery`);
  await page.getByTestId("project-team-link").click(); await page.waitForURL(/\/people$/);
  await page.goBack(); await page.getByTestId("project-feedback-link").click(); await page.waitForURL(/\/changes$/);
  await page.goBack(); await page.locator("nav[aria-label='Project sections']").getByRole("link", { name: "Files" }).click(); await page.waitForURL(/\/documents$/);
});
await go(`/projects/${EXPO}/work`);
await shot("expo-work-1366-dark");
await step("assert: the equipment draft is listed once on Work, and an empty draft is not called ready to submit", async () => {
  const t = await text();
  const drafts = (t.match(/Equipment draft needs submission/g) ?? []).length;
  if (drafts !== 1) throw new Error(`the equipment draft is named ${drafts} times`);
  await go(`/projects/${FOUR}/work`);
  const f = await text();
  if (!/Equipment draft has no lines/.test(f)) throw new Error("an empty draft is not described as empty");
  if (/Equipment draft needs submission/.test(f)) throw new Error("an empty draft is called ready to submit");
  if ((f.match(/Equipment draft has no lines/g) ?? []).length !== 1) throw new Error("the empty draft is listed more than once");
});
await go(`/projects/${EXPO}/delivery`);
await step("assert: no sideways scroll at 1366 px, with a row open", async () => { await toggle("D002"); await noOverflow("expo 1366"); });

// ------------------------------------------------------------------------------------------------------------------------------ light theme and the phone
await as("mgr", DESKTOP, "light");
await go(`/projects/${EXPO}/delivery`); await shotBoth("expo-1366-light");
await as("mgr", PHONE, "dark");
await go(`/projects/${EXPO}/delivery`); await shotBoth("expo-390-dark");
await step("assert: the first activation is fully inside the first 390 x 844 screen, above the bottom navigation, and nothing floats over a control", async () => {
  const nav = await rect('nav[aria-label="Primary"]'); const row = await rect('[data-testid^="dp-activation-"]');
  if (!row || !nav) throw new Error("row or navigation missing");
  if (row.b > nav.y) throw new Error(`the first row ends at ${Math.round(row.b)} but the navigation starts at ${Math.round(nav.y)}`);
  const hit = await coveredByFloating(); if (hit.length) throw new Error(`under the floating Chat button: ${hit.join(", ")}`);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(200);
  const last = await page.evaluate(() => { const gone = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === 'none' || c.visibility === 'hidden') return true; if ((c.overflowX === 'hidden' || c.overflowY === 'hidden' || c.clip !== 'auto') && (a.clientWidth <= 2 || a.clientHeight <= 2)) return true; } return false; }; /* computed rendered visibility, not class names: max-sm:sr-only is visible on a desktop */ const all = [...document.querySelectorAll("main a, main button, main summary")].filter((e) => !gone(e) && e.getBoundingClientRect().height > 0); const e = all[all.length - 1]; const r = e.getBoundingClientRect(); return { b: r.bottom, t: (e.textContent || "").trim().slice(0, 30) }; });
  const nav2 = await rect('nav[aria-label="Primary"]');
  if (last.b > nav2.y) throw new Error(`the last control "${last.t}" is under the bottom navigation when scrolled to the end`);
  await page.evaluate(() => window.scrollTo(0, 0));
});
await step("assert: collapsed phone rows show compact Hardware and Content statuses where those exist, and the first row still clears the navigation", async () => {
  for (const k of ["D001", "D003"]) { const m = page.getByTestId(`tracker-mobile-status-${k}`); if (!(await m.isVisible())) throw new Error(`${k} has no compact statuses`); if (!/./.test(await m.innerText())) throw new Error(`${k} statuses are empty`); }
  if (await page.getByTestId("tracker-mobile-status-D007").count()) throw new Error("a row with no hardware or content shows statuses");
  const fs = await page.getByTestId("tracker-mobile-status-D001").evaluate((e) => parseFloat(getComputedStyle(e.querySelector("span span:last-child") ?? e).fontSize));
  if (fs < 13) throw new Error(`status text is ${fs}px`);
});
await step("assert: the phone shows title, next action, owner and date in each row, and nothing scrolls sideways", async () => {
  await noOverflow("expo 390");
  const row = page.getByTestId("dp-activation-D003");
  for (const id of ["tracker-next-D003", "tracker-date-D003"]) if (!(await page.getByTestId(id).isVisible())) throw new Error(`${id} is hidden on a phone`);
  if (await page.getByTestId("tracker-hardware-D003").isVisible()) throw new Error("the wide columns should wait for the row to open on a phone");
  await toggle("D003"); await noOverflow("expo 390 row open");
  if (!(await page.getByTestId("tracker-summary-D003").isVisible())) throw new Error("the section summary is missing when the row is open");
  await row.scrollIntoViewIfNeeded(); await shot("expo-390-row-open-dark", false);
});
await go(`/projects/${FOUR}/delivery`); await shotBoth("four-390-dark");
await go(`/projects/${EXPO}/work`); await shot("expo-work-390-dark");
await as("mgr", PHONE, "light");
await go(`/projects/${EXPO}/delivery`); await shotBoth("expo-390-light");

// ------------------------------------------------------------------------------------------------------------------------------ other people
await as("hr");
await step("assert: a member lands on Work, reads the Tracker and is offered no editing", async () => {
  await page.goto(`${BASE}/projects/${EXPO}`, { waitUntil: "networkidle" });
  if (!page.url().endsWith(`/projects/${EXPO}/work`)) throw new Error(`a member landed on ${page.url()}`);
  await go(`/projects/${EXPO}/delivery`);
  const addActions = await page.locator('[data-testid^="tracker-add-"]').count();
  if (addActions > 0 && sql(`select count(*) from proj_dp_delegations where project_id='${EXPO}' and user_id=(select id from auth.users where email='hr@e2e.local')`) === "0") throw new Error("a read-only member is offered Add requirements");
  if (await page.getByRole("button", { name: "Release plan" }).count()) throw new Error("a member sees Release plan");
});
await as("hr1");
await step("assert: a summary-only viewer sees the summary and neither tabs nor the Tracker", async () => {
  await page.goto(`${BASE}/projects/${EXPO}`, { waitUntil: "networkidle" });
  const t = await page.locator("body").innerText();
  if (/Tracker/.test(await page.locator("nav[aria-label='Project sections']").innerText().catch(() => ""))) throw new Error("tabs are offered to a summary-only viewer");
  if (!/Summary only|Summary/.test(t)) throw new Error("no summary");
  await page.goto(`${BASE}/projects/${EXPO}/delivery`, { waitUntil: "networkidle" });
  if (/\/delivery$/.test(page.url())) throw new Error("the Tracker opened for a summary-only viewer");
});

// ------------------------------------------------------------------------------------------------------------------------------ a completed project (last: completing a project also cancels its draft equipment requests)
await as("mgr");
await step("assert: a completed project reports history: its recorded blocker, overdue activation and draft request are not current actions", async () => {
  sql(`update proj_projects set status='completed', completed_at=now() where id='${EXPO}'`);
  try {
    await go(`/projects/${EXPO}/delivery`);
    if (!(await page.getByTestId("summary-history").isVisible())) throw new Error("no history line");
    if (await page.getByTestId("summary-counts").count()) throw new Error("the alarm line is drawn on a closed project");
    const head = await page.getByTestId("summary-headline").innerText();
    if (/blocker|overdue|No owner|Warehouse/i.test(head)) throw new Error(`current-action words on the closed line: ${head}`);
    if (/Review and send to Warehouse|Review and release|Add requirements/.test(await text())) throw new Error("a setup or send prompt is offered");     // (completing a project also cancels its draft equipment requests: the row says so)
    if (await page.getByTestId("dp-add-deliverable").count() || await page.getByTestId("dp-release").count()) throw new Error("Add or Release is offered");
    await toggle("D001");
    if (!(await page.getByRole("link", { name: /^Open equipment request/ }).count())) throw new Error("the record link to the equipment request is gone");
    await toggle("D003");
    if ((await page.getByTestId("dp-attention-L0008").innerText()).match(/^Blocked|Overdue:/)) throw new Error("a recorded blocker reads as current");
    if (!/Was blocked/.test(await page.getByTestId("dp-attention-L0008").innerText())) throw new Error("the recorded blocker is not kept as history");
    await shotBoth("closed-1366-dark");
  } finally { sql(`update proj_projects set status='planning', completed_at=null where id='${EXPO}'`); }
});
await as("mgr", PHONE, "light");
await step("assert: a completed project on a phone leads with history and is not wider than the screen", async () => {
  sql(`update proj_projects set status='completed', completed_at=now() where id='${EXPO}'`);
  try { await go(`/projects/${EXPO}/delivery`); if (!(await page.getByTestId("summary-history").isVisible())) throw new Error("no history line"); await noOverflow("closed 390"); await shotBoth("closed-390-light"); }
  finally { sql(`update proj_projects set status='planning', completed_at=null where id='${EXPO}'`); }
});

// ------------------------------------------------------------------------------------------------------------------------------ the shared styling outside Projects
await as("mgr");
for (const [label, path] of [["my-day", "/"], ["sales", "/sales/opportunities"]]) {
  await go(path); await shot(`${label}-1366-dark`);
  await step(`assert: ${label} still fits at 1366 px after the shared styling change`, async () => { await noOverflow(label); });
}
await as("mgr", PHONE, "light");
await go("/"); await shot("my-day-390-light");
await step("assert: My Day still fits on a phone in the light theme", async () => { await noOverflow("my day 390"); });

console.log(`\n${MODE}: ${passes} passed, ${fails} failed`);
await browser.close();
process.exit(fails ? 1 : 0);
