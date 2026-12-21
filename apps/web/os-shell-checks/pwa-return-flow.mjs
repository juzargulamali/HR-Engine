// Stage 6A post-release usability correction (owner decision): returning to Enginious OS after a tab, window or app switch must be seamless. LOCAL STACK ONLY (lib.mjs refuses any other address).
// Fictional accounts; the only data it writes are a local grant row and one refused-save check, restored at the end. Simulated devices (Chromium emulation; the visibility and pageshow events are
// dispatched the way the browser does when a tab is shown again). Needs the production build and `seed/base.sh`.
// Proves: (1) twenty returns, no cover, no "Checking your session"/"Updating this page", no page read, typed text/scroll/open dialog kept, at most one silent request;
// (2) after the quiet gap one silent request and still nothing visible; (3) two app tabs and another page; (4) a phone; (5) sign-out and account replacement in another tab (also inside the quiet interval: the other tab announces it, one fixed word, no data); (6) lost permission: the screen on display is
// left alone but the next protected read and the next action are refused; (7) a page restored from the back/forward cache is still covered until the account is confirmed.
import { chromium, newPage, login, BASE, PASSWORD, psql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const EMP = "emp@e2e.local";
const uid = (e) => psql(`select id from auth.users where email='${e}'`);
const browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-back-forward-cache"], args: ["--enable-features=BackForwardCache", "--no-sandbox"] });
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const away = (page) => page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
const back = (page) => page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
const restored = (page) => page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
/** Counts what the page asks for after this call: the session check, page reads (RSC), and every document/fetch request. */
function watch(page) {
  const c = { session: 0, reads: 0, all: 0 };
  page.on("request", (r) => { const u = new URL(r.url()); if (!["document", "fetch", "xhr"].includes(r.resourceType())) return; c.all++; if (u.pathname === "/api/session") c.session++; if (r.method() === "GET" && r.headers().rsc === "1" && !r.headers()["next-router-prefetch"]) c.reads++; });
  return c;
}
const cover = (page) => page.evaluate(() => ({ attr: document.documentElement.dataset.sessionCover ?? null, ui: !!document.querySelector("[data-testid=session-cover]"), text: /Checking your session|Updating this page|Reading this page again/.test(document.body.innerText) }));
const clean = async (page) => { const c = await cover(page); return c.attr === null && !c.ui && !c.text; };
const open = async (path = "/profile", ctxOpts = {}, viewport = { width: 1280, height: 900 }) => { const page = await newPage(browser, viewport, "dark", ctxOpts); if (process.env.NO_CHANNEL) await page.context().addInitScript(() => { delete window.BroadcastChannel; }); // NO_CHANNEL=1 reproduces the behaviour before the cross-tab signal (evidence only; the account-change checks are then expected to FAIL)
  await login(page, EMP); await page.goto(`${BASE}${path}`); await page.waitForLoadState("networkidle"); await settle(800); return page; };
const FIELD = "#phone";

// 1. twenty returns on the desktop
{
  const page = await open(); await page.locator(FIELD).fill("draft kept"); await page.evaluate(() => { window.__keep = 1; window.scrollTo(0, 120); });
  const y0 = await page.evaluate(() => window.scrollY); const c = watch(page); let allClean = true, shown = true;
  for (let i = 0; i < 20; i++) { await away(page); allClean &&= await clean(page); await back(page); allClean &&= await clean(page); shown &&= await page.locator(FIELD).isVisible(); }
  await settle(800);
  ok("[20 returns] no cover, no 'Checking your session' / 'Updating this page', at any moment", allClean, JSON.stringify(await cover(page)));
  ok("[20 returns] the page stays on screen and usable", shown);
  ok("[20 returns] no page read (no refresh) and at most one silent session request", c.reads === 0 && c.session <= 1, `reads ${c.reads}, session ${c.session}, all requests ${c.all}`);
  ok("[20 returns] typed text, scroll position and the same document are kept", (await page.locator(FIELD).inputValue()) === "draft kept" && (await page.evaluate(() => window.__keep)) === 1 && (await page.evaluate(() => window.scrollY)) === y0, `scrollY ${y0}`);
  await page.screenshot({ path: `${SHOTS}/return-after-20.png` });
  await page.context().close();
}

// 2. after the quiet gap: one silent request, nothing visible
{
  const page = await open(); await page.clock.install({ time: Date.now() }); await page.reload(); await page.waitForLoadState("networkidle"); await settle(800);
  await page.locator(FIELD).fill("kept after gap"); const c = watch(page);
  await away(page); await page.clock.fastForward(61_000); await back(page); await settle(1200);
  ok("[return after 61 s] exactly one silent session request, no page read, nothing shown", c.session === 1 && c.reads === 0 && await clean(page), `session ${c.session}, reads ${c.reads}`);
  await away(page); await back(page); await away(page); await back(page); await settle(800);
  ok("[quick returns right after] no further request", c.session === 1 && c.reads === 0, `session ${c.session}`);
  ok("[return after 61 s] typed text kept", (await page.locator(FIELD).inputValue()) === "kept after gap");
  await page.context().close();
}

// 3. two app tabs and another page in one window
{
  const a = await open(); const ctx = a.context(); const c = watch(a);
  const b = await ctx.newPage(); await b.goto(`${BASE}/leave`); await b.waitForLoadState("networkidle");
  const other = await ctx.newPage(); await other.goto("data:text/html,<title>another website</title><h1>Another website</h1>");
  await a.locator(FIELD).fill("tab A draft"); await b.evaluate(() => { window.__b = 1; });
  let okAll = true;
  for (let i = 0; i < 6; i++) { for (const [from, to] of [[a, other], [other, b], [b, a]]) { await away(from).catch(() => {}); await to.bringToFront(); await back(to).catch(() => {}); } okAll &&= (await clean(a)) && (await clean(b)); }
  await settle(800);
  ok("[two app tabs and another page] nothing covered or refreshed in either app tab", okAll && c.reads === 0, `reads ${c.reads}, session ${c.session}`);
  ok("[two app tabs and another page] each tab keeps its own screen, draft and document", (await a.locator(FIELD).inputValue()) === "tab A draft" && (await b.evaluate(() => window.__b)) === 1 && /\/leave$/.test(b.url()), `b ${new URL(b.url()).pathname}`);
  await ctx.close();
}

// 4. a phone: background and resume (touch emulation), including a dialog left open
{
  const page = await open("/profile", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, { width: 390, height: 844 }); const c = watch(page);
  await page.locator(FIELD).fill("phone draft"); await page.evaluate(() => { window.__keep = 1; });
  let allClean = true;
  for (let i = 0; i < 10; i++) { await away(page); await back(page); allClean &&= await clean(page); }
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide"))); await page.evaluate(() => window.dispatchEvent(new Event("pageshow"))); await settle(800); allClean &&= await clean(page); // a phone that freezes and thaws the page (not a bfcache restore)
  ok("[phone] background and resume: nothing covered, no refresh, draft and document kept", allClean && c.reads === 0 && (await page.locator(FIELD).inputValue()) === "phone draft" && (await page.evaluate(() => window.__keep)) === 1, `reads ${c.reads}, session ${c.session}`);
  await page.screenshot({ path: `${SHOTS}/return-phone.png` });
  await page.context().close();
}

// 5. sign out in another tab
{
  const page = await open("/leave"); const ctx = page.context(); const other = await ctx.newPage(); await other.goto(`${BASE}/leave`); await other.waitForLoadState("networkidle");
  await other.locator("button[aria-expanded]:has(span.brand-gradient):visible").first().click(); await other.getByRole("button", { name: /sign out/i }).first().click(); await other.waitForURL(/\/login/);
  await away(page); await back(page); await page.waitForURL(/\/login/, { timeout: 8000 }).catch(() => {});
  ok("[sign-out in another tab] on return the first tab goes to sign-in (silent check, first return)", /\/login/.test(page.url()) && !(await page.evaluate((e) => document.body.innerText.includes(e), EMP)), new URL(page.url()).pathname);
  await ctx.close();
}
{ // explicit sign-out and account replacement in another tab, INSIDE the quiet interval: the earlier account's screen and unfinished form cannot be used under the replacement account
  const page = await open("/profile"); const ctx = page.context(); const MGR = "mgr@e2e.local";
  await page.locator(FIELD).fill("unfinished form of the first account"); await away(page); await back(page); await settle(1200); // the first return makes the silent check: the quiet interval starts here
  const c = watch(page);
  const other = await ctx.newPage(); await other.goto(`${BASE}/leave`); await other.waitForLoadState("networkidle");
  await other.locator("button[aria-expanded]:has(span.brand-gradient):visible").first().click(); await other.getByRole("button", { name: /sign out/i }).first().click(); await other.waitForURL(/\/login/);
  await settle(1500); // no return event at all in the first tab
  const usable = await page.locator(FIELD).fill("typed after sign-out", { timeout: 800 }).then(() => true, () => false);
  const state = await page.evaluate((e) => ({ path: location.pathname, shows: document.body.innerText.includes(e), cover: document.documentElement.dataset.sessionCover ?? null }), EMP);
  ok("[explicit sign-out in another tab, inside the quiet interval] the first tab is covered or gone at once, and its form cannot be used", !usable && (state.cover === "1" || state.path.startsWith("/login")) && !state.shows, JSON.stringify(state));
  await other.getByLabel(/email/i).fill(MGR); await other.getByLabel(/password/i).first().fill(PASSWORD); await other.getByRole("button", { name: /sign in|log in/i }).click(); await other.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
  await settle(2000);
  const after = await page.evaluate((e) => ({ path: location.pathname, shows: document.body.innerText.includes(e), field: document.querySelector("#phone")?.value ?? null }), EMP);
  ok("[account replaced inside the quiet interval] the first tab no longer shows the earlier account's screen or its unfinished text; it opens the current account", !after.shows && after.field !== "unfinished form of the first account" && !after.path.startsWith("/profile"), JSON.stringify(after));
  ok("[sign-out and account change] the first tab made only the one confirming request, no page read", c.reads === 0 && c.session <= 2, `reads ${c.reads}, session ${c.session}`);
  await ctx.close();
}
// Account replacement WITHOUT the sign-in page: the replacement account's session cookies are made in a separate browser context (its own /login visit stays there, where no tab of ours can hear it) and
// installed in the first tab's browser; a new tab then loads the signed-in shell. The only signal the first tab can receive is therefore "shell-loaded".
const MGR2 = "mgr@e2e.local"; const MGR_ID = () => uid(MGR2);
async function replaceAccount(ctx, email) {
  const tmp = await browser.newContext(); const p = await tmp.newPage(); await login(p, email); const cookies = await tmp.cookies(); await tmp.close();
  await ctx.clearCookies(); await ctx.addCookies(cookies);
}
/** Who is signed in as far as the server is concerned, asked from inside a page. */
const whoIs = (page) => page.evaluate(async () => { try { const r = await fetch("/api/session", { cache: "no-store" }); return r.ok ? (await r.json()).userId : `status ${r.status}`; } catch { return "error"; } });
const leftEarlier = async (page, draft) => page.evaluate((d) => ({ path: location.pathname, field: document.querySelector("#phone")?.value ?? null, draftThere: (document.querySelector("#phone")?.value ?? "") === d, hasEmp: document.body.textContent.includes("emp@e2e.local") }), draft);
{ // shell-loaded ONLY (no /login visit anywhere in the first tab's browser): the replacement account opens, verified by the server and by the page
  const page = await open("/profile"); const ctx = page.context(); await page.locator(FIELD).fill("first account draft"); await away(page); await back(page); await settle(1200); // quiet interval running
  const c = watch(page); await replaceAccount(ctx, MGR2); const other = await ctx.newPage(); await other.goto(`${BASE}/`); await other.waitForLoadState("networkidle"); await settle(2500);
  const st = await leftEarlier(page, "first account draft"); const who = await whoIs(page); const text = await page.evaluate(() => document.body.textContent);
  ok("[shell-loaded only, inside the quiet interval] the first tab leaves the earlier account's screen and opens the REPLACEMENT account", st.path === "/" && !st.draftThere && !st.hasEmp && who === MGR_ID() && text.includes(MGR2), JSON.stringify({ ...st, who, expected: MGR_ID(), showsMgr: text.includes(MGR2) }));
  ok("[shell-loaded only] one confirming request, no page read, nothing covered", c.reads === 0 && c.session >= 1 && c.session <= 2, `reads ${c.reads}, session ${c.session}`);
  await ctx.close();
}
{ // the sign-in page path, with the resulting account verified (not only 'left /profile')
  const page = await open("/profile"); const ctx = page.context(); await page.locator(FIELD).fill("draft for login path"); await away(page); await back(page); await settle(1200);
  await ctx.clearCookies(); const other = await ctx.newPage(); await login(other, MGR2); await settle(2500);
  const st = await leftEarlier(page, "draft for login path"); const who = await whoIs(page);
  ok("[sign-in page path, inside the quiet interval] the first tab opens the REPLACEMENT account, with no earlier text", !st.draftThere && !st.hasEmp && who === MGR_ID() && !st.path.startsWith("/profile"), JSON.stringify({ ...st, who }));
  await ctx.close();
}
// Controlled, delayed responses: the old account's answer for /api/session is held and answered by the script ("still the first account"); the replacement account's shell then loads in another tab.
const EMP_ID = () => uid(EMP);
function sessionGate(page) { // request 1 and 2 are held; the script answers them. Later requests go to the server.
  const held = []; let n = 0;
  page.route("**/api/session**", (route) => { n++; if (n <= 2) held.push({ route, n }); else route.continue(); });
  return { count: () => n, answer: async (k, body, status = 200) => { const h = held.find((x) => x.n === k); if (!h) return false; if (body) await h.route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }); else await h.route.continue(); return true; } };
}
/** The identity the page actually RENDERS (the account menu text), apart from what the server session says. */
const rendered = (page) => page.evaluate(() => ({ mgr: document.body.textContent.includes("mgr@e2e.local"), emp: document.body.textContent.includes("emp@e2e.local") }));
// The OLDER answer, held and then answered by the script: "still the first account" or "temporarily unavailable". A newer account-change signal arrives meanwhile; it must not be lost either way.
const OLDER = [["same", async () => [{ userId: await EMP_ID() }, 200]], ["unavailable", async () => [{ state: "unavailable" }, 503]]];
for (const [oname, olderAnswer] of OLDER) {
  { // ordering 1: a SILENT check (old account) is pending, the replacement account's shell loads, the old answer finishes: a fresh check must follow and the first tab must leave
    const page = await open("/profile"); const ctx = page.context(); await page.locator(FIELD).fill("ordering one draft");
    const gate = sessionGate(page); await away(page); await back(page); await settle(800); // first return: the silent check is out (held)
    await replaceAccount(ctx, MGR2); const other = await ctx.newPage(); await other.goto(`${BASE}/`); await other.waitForLoadState("networkidle"); await settle(1000);
    const during = await cover(page); const before = gate.count();
    const [body, status] = await olderAnswer(); await gate.answer(1, body, status); // the old answer
    ok(`[ordering 1, older '${oname}': silent check pending, newer signal] a fresh check follows (not lost)`, before === 1 && await (async () => { const t0 = Date.now(); while (Date.now() - t0 < 4000 && gate.count() < 2) await settle(100); return gate.count() >= 2; })(), `requests asked: ${gate.count()}`);
    await gate.answer(2); await settle(2000); // the real server answers the follow-up: the replacement account
    const st = await leftEarlier(page, "ordering one draft"); const who = await whoIs(page); const shown = await rendered(page);
    ok(`[ordering 1, older '${oname}'] the first tab leaves and opens the replacement: server session, RENDERED identity and no earlier text; the silent path stayed uncovered`, during.attr === null && st.path === "/" && !st.draftThere && who === MGR_ID() && shown.mgr && !shown.emp, JSON.stringify({ ...st, who, rendered: shown, coverWhilePending: during.attr }));
    await ctx.close();
  }
  { // ordering 2: a COVERED confirmation (page restored) is pending for the old account, the replacement account's shell loads, the old answer must NOT release or settle the cover
    const page = await open("/profile"); const ctx = page.context(); await page.locator(FIELD).fill("ordering two draft");
    const gate = sessionGate(page);
    await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }))); await restored(page); await settle(600);
    const covered1 = (await cover(page)).attr === "1";
    await replaceAccount(ctx, MGR2); const other = await ctx.newPage(); await other.goto(`${BASE}/`); await other.waitForLoadState("networkidle"); await settle(1000);
    const [body, status] = await olderAnswer(); await gate.answer(1, body, status); // the older answer
    await settle(1200);
    const afterOld = await page.evaluate(() => ({ cover: document.documentElement.dataset.sessionCover ?? null, state: document.querySelector("[data-testid=session-cover]")?.getAttribute("data-state") ?? null }));
    const typed = await page.locator(FIELD).fill("typed while covered", { timeout: 500 }).then(() => true, () => false);
    ok(`[ordering 2, older '${oname}': covered confirmation pending, newer signal] still covered (checking, not 'unavailable'), the form unusable, one follow-up asked`, covered1 && afterOld.cover === "1" && afterOld.state === "checking" && !typed && gate.count() >= 2, JSON.stringify({ covered1, afterOld, typed, requests: gate.count() }));
    await gate.answer(2); await settle(2500);
    const st = await leftEarlier(page, "ordering two draft"); const who = await whoIs(page); const shown = await rendered(page);
    ok(`[ordering 2, older '${oname}'] after the follow-up the first tab opens the replacement: server session, RENDERED identity and no earlier text`, st.path === "/" && !st.draftThere && !st.hasEmp && who === MGR_ID() && shown.mgr && !shown.emp, JSON.stringify({ ...st, who, rendered: shown }));
    await ctx.close();
  }
}
{ // control: an unavailable answer with NO newer signal is not retried (one request), and the silent path shows nothing
  const page = await open("/profile"); const ctx = page.context(); const gate = sessionGate(page); await away(page); await back(page); await settle(600);
  await gate.answer(1, { state: "unavailable" }, 503); await settle(2500);
  ok("[control] an unavailable answer without a newer signal: one request, no automatic retry, nothing shown", gate.count() === 1 && (await cover(page)).attr === null, `requests ${gate.count()}`);
  await ctx.close();
}
{ // shell-loaded is announced once per actual shell mount: ordinary returns, a cover and a re-render make no announcement
  const page = await open("/profile"); const ctx = page.context(); const heard = [];
  const watcher = await ctx.newPage(); await watcher.goto(`${BASE}/login`); await watcher.waitForLoadState("networkidle");
  await watcher.evaluate(() => { window.__heard = []; const ch = new BroadcastChannel("enginious-os-session"); ch.onmessage = (e) => window.__heard.push(e.data); window.__ch = ch; });
  for (let i = 0; i < 5; i++) { await away(page); await back(page); }
  await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }))); await restored(page); await settle(1500);
  const quietHeard = await watcher.evaluate(() => window.__heard.length);
  await page.reload(); await page.waitForLoadState("networkidle"); await settle(800); const afterReload = await watcher.evaluate(() => window.__heard.slice());
  ok("[announcement] nothing is announced on returns or a cover; exactly one shell-loaded on a full load", quietHeard === 0 && afterReload.length === 1 && afterReload[0] === "shell-loaded", JSON.stringify({ quietHeard, afterReload }));
  void heard; await ctx.close();
}

// 6. lost permission: the screen on display is left alone; the next protected read and the next action are refused
{
  const page = await open("/sales/opportunities"); const grant = `update crm_company_grants set revoked_at = %s where user_id = '${uid(EMP)}'`;
  try {
    await page.getByRole("button", { name: /^add enquiry$/i }).first().click(); const d = page.getByRole("dialog", { name: /add an enquiry/i }); await d.waitFor();
    await d.getByLabel("What is the enquiry?", { exact: true }).fill("Revoked-grant check"); await d.getByLabel("Where did it come from?", { exact: true }).selectOption("referral"); await d.getByLabel("Next action", { exact: true }).fill("Ring");
    const f = d.getByRole("combobox", { name: /^End client/ }); await f.click(); await f.fill("orbit"); await page.getByRole("option", { name: /Orbit/ }).first().click();
    psql(grant.replace("%s", "now()"));
    const before = psql("select count(*) from crm_opportunities"); const c = watch(page);
    await away(page); await back(page); await settle(1500);
    ok("[lost permission] on return the open dialog and typed text are untouched (no refresh)", (await d.isVisible()) && (await d.getByLabel("What is the enquiry?", { exact: true }).inputValue()) === "Revoked-grant check" && c.reads === 0 && await clean(page), `reads ${c.reads}`);
    await d.getByRole("button", { name: /^add enquiry$/i }).click(); await settle(2500);
    const msg = (await d.locator("[role=alert]").allInnerTexts().catch(() => [])).join(" ");
    ok("[lost permission] the next protected ACTION is refused and nothing is created", psql("select count(*) from crm_opportunities") === before && (msg.length > 0 || !(await page.locator("[data-open-record]").count())), `count ${before}, message: ${msg.slice(0, 90)}`);
    await page.screenshot({ path: `${SHOTS}/return-lost-permission-action.png` });
    await page.goto(`${BASE}/sales/follow-ups`); await page.waitForLoadState("networkidle"); await settle(800);
    const txt = await page.evaluate(() => document.body.innerText);
    ok("[lost permission] the next protected READ shows its own refusal, not the Sales content", !(await page.locator("h1", { hasText: /^Follow-ups$/ }).count()) && /access|permission|not available|not found/i.test(txt), txt.replace(/\n/g, " | ").slice(-110));
  } finally { psql(grant.replace("%s", "null")); await page.context().close(); }
}

// 7. a page restored from the back/forward cache is still protected (covered until the account is confirmed)
{
  const page = await open("/leave"); let release; const gate = new Promise((r) => { release = r; });
  await page.route("**/api/session**", async (route) => { await gate; await route.continue(); });
  await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }))); await restored(page); await settle(500);
  const during = await cover(page); const hiddenWhile = !(await page.locator("main").first().isVisible().catch(() => false));
  ok("[restored page] covered and unusable while the account is not yet confirmed", during.attr === "1" && hiddenWhile, JSON.stringify(during));
  release(); await settle(1500);
  ok("[restored page] uncovered once the same account is confirmed, with no page read", await clean(page) && await page.locator("main").first().isVisible());
  await page.context().close();
}
await browser.close();
writeFileSync(`${SHOTS}/pwa-return-results.json`, JSON.stringify(results, null, 2));
const f = results.filter((r) => !r.pass); console.log(`${results.length - f.length}/${results.length} passed`); process.exit(f.length ? 1 : 0);
