// Stage 6A second correction: the private page must stay hidden AND inaccessible from the moment the app is left until the current identity and the access to the displayed screen are
// confirmed (or a safe replacement has rendered), on every kind of return: a short ordinary tab return, a restored page, an account switch, offline, a temporary 503, a same-person lost
// grant, a held or failed page read, a second suspension. Requests are HELD and released by the script, so the "while waiting" state is observed, not assumed.
// LOCAL STACK ONLY. Fictional accounts. Writes only local grant rows, restored at the end. Simulated devices (Chromium emulation).
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const EMP = "emp@e2e.local", MGR = "mgr@e2e.local";
const uid = (e) => psql(`select id from auth.users where email='${e}'`);
const browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-back-forward-cache"], args: ["--enable-features=BackForwardCache", "--no-sandbox"] });
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const isSession = (r) => new URL(r.url()).pathname === "/api/session";
const isRead = (r) => r.method() === "GET" && r.headers().rsc === "1" && !r.headers()["next-router-prefetch"]; // the page re-read (router.refresh)
/** Holds matching requests until release(); counts them. */
function hold(page, test) {
  const held = []; let on = true; let seen = 0;
  page.route("**/*", async (route) => { if (on && test(route.request())) { seen++; held.push(route); return; } await route.fallback(); });
  return { seen: () => seen, waiting: () => held.length, release: async (how = "continue") => { while (held.length) { const r = held.shift(); if (how === "abort") await r.abort("failed").catch(() => {}); else await r.continue().catch(() => {}); } }, off: async () => { on = false; await held.splice(0).reduce((p, r) => p.then(() => r.continue().catch(() => {})), Promise.resolve()); } };
}
const until = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* the page was replaced while asking */ } await settle(100); } return false; };
const away = (page) => page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
const back = (page, persisted = false) => page.evaluate((p) => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); if (p) window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); }, persisted);
/** Is the person's private content hidden AND unusable right now? (visibility:hidden elements cannot be seen, focused, typed into or clicked) */
const why = async (page, sel) => JSON.stringify({ visible: await page.locator(sel).first().isVisible().catch(() => "err"), cover: await page.evaluate(() => document.documentElement.dataset.sessionCover ?? null).catch(() => "err"), state: await page.getByTestId("session-cover").getAttribute("data-state", { timeout: 200 }).catch(() => null), url: new URL(page.url()).pathname });
let lastLock = ""; const locked = async (page, sel) => { const visible = await page.locator(sel).first().isVisible().catch(() => false); const typed = await page.locator(sel).first().fill("x", { timeout: 400 }).then(() => true, () => false); lastLock = `visible=${visible} typed=${typed}`; return !visible && !typed; };
const coverText = async (page) => (await page.getByTestId("session-cover").count()) ? (await page.getByTestId("session-cover").innerText()).replace(/\s+/g, " ") : null;
const open = async (path = "/profile") => { const page = await newPage(browser, { width: 1280, height: 900 }); await login(page, EMP); await page.goto(`${BASE}${path}`); await page.waitForLoadState("networkidle"); await settle(800); return page; };
const FIELD = "#phone";

// A. ordinary hidden -> visible (NOT a restored page), after 10 s, 90 s and 6 min away, with the identity answer held, then the page read held
for (const [label, ms] of [["10 s", 10_000], ["90 s", 90_000], ["6 min", 360_000]]) {
  const page = await open(); await page.clock.install({ time: Date.now() }); await page.reload(); await page.waitForLoadState("networkidle"); await settle(800);
  await page.locator(FIELD).fill("draft kept"); await page.evaluate(() => { window.__keep = 1; });
  const session = hold(page, isSession), read = hold(page, isRead);
  await away(page); await page.clock.fastForward(ms); await back(page);
  ok(`[${label} away, ordinary return] the page is hidden and unusable while the identity answer is held`, await until(async () => (await session.seen()) >= 1) && await locked(page, FIELD), `session requests ${session.seen()}`);
  await session.release();
  ok(`[${label} away, ordinary return] after identity is confirmed the page stays hidden until the page itself has been re-read`, await until(async () => read.seen() >= 1) && await locked(page, FIELD) && (await page.evaluate(() => window.__keep)) === 1, `page reads ${read.seen()}`);
  await page.screenshot({ path: `${SHOTS}/pending-${label.replace(/ /g, "")}-read-held.png` });
  await read.release();
  ok(`[${label} away, ordinary return] after the read is applied the page is back with the typed text kept (same document)`, await until(async () => (await page.locator(FIELD).isVisible()) && (await page.locator(FIELD).inputValue()) === "draft kept") && (await page.evaluate(() => window.__keep)) === 1);
  await session.off(); await read.off(); await page.context().close();
}

// B. short account switch with a delayed answer: the first person's page stays hidden, then the current account opens
{
  const page = await open(); const session = hold(page, isSession);
  const other = await page.context().newPage(); await other.context().clearCookies(); await login(other, MGR);
  await away(page); await back(page); await until(async () => session.seen() >= 1);
  const during = await locked(page, FIELD) && !(await page.evaluate((e) => document.body.innerText.includes(e), EMP));
  ok("[short account switch] while the answer is held the previous person's page is hidden and unusable", during, await why(page, FIELD));
  await session.release();
  ok("[short account switch] afterwards the previous person's page is gone (current account opens)", await until(async () => !(await page.evaluate((e) => document.body.innerText.includes(e), EMP)), 8000), new URL(page.url()).pathname);
  await session.off(); await page.context().close();
}

// C. short offline and 503: covered, distinct, recoverable
{
  const page = await open(); await page.locator(FIELD).fill("kept offline"); 
  await page.context().setOffline(true); await away(page); await back(page);
  ok("[short offline return] hidden and unusable, and says it is offline (not signed out, not no access)", await until(async () => /offline/i.test((await coverText(page)) ?? "")) && await locked(page, FIELD) && !/signed out|session has ended|no access/i.test((await coverText(page)) ?? ""), String(await coverText(page)));
  await page.context().setOffline(false);
  ok("[short offline return] on reconnect it recovers by itself and the typed text is kept", await until(async () => (await page.locator(FIELD).isVisible()) && (await page.locator(FIELD).inputValue()) === "kept offline", 10000));
  await page.route("**/api/session**", (r) => r.fulfill({ status: 503, body: "{}" })); await away(page); await back(page);
  ok("[short 503] hidden and unusable, says it could not be confirmed (temporary), offers Try again", await until(async () => /could not confirm/i.test((await coverText(page)) ?? "")) && await locked(page, FIELD) && (await page.getByRole("button", { name: "Try again" }).count()) === 1 && !/signed out|session has ended|no access/i.test((await coverText(page)) ?? ""), `${await coverText(page)} | try again buttons ${await page.getByRole("button", { name: "Try again" }).count()} | locked ${await locked(page, FIELD)}`);
  await page.unroute("**/api/session**"); await page.getByRole("button", { name: "Try again" }).click({ timeout: 3000 }).catch(() => {});
  ok("[short 503] Try again recovers and keeps the typed text", await until(async () => (await page.locator(FIELD).isVisible()) && (await page.locator(FIELD).inputValue()) === "kept offline", 10000));
  await page.context().close();
}

// D. same person loses Sales access (id unchanged) while away: 10 s... the screen must show its own refusal and never the old Sales content, including while reads are held
for (const [label, ms] of [["90 s", 90_000], ["6 min", 360_000]]) {
  const page = await open("/sales/follow-ups"); await page.clock.install({ time: Date.now() }); await page.reload(); await page.waitForLoadState("networkidle"); await settle(800);
  const sales = (pg) => pg.locator("h1", { hasText: /^Follow-ups$/ });
  ok(`[${label}] before: the Sales screen is shown`, await sales(page).isVisible());
  psql(`update crm_company_grants set revoked_at = now() where user_id = '${uid(EMP)}' and revoked_at is null`);
  try {
    const session = hold(page, isSession), read = hold(page, isRead);
    await away(page); await page.clock.fastForward(ms); await back(page); await until(async () => session.seen() >= 1);
    ok(`[${label}, lost Sales access] while the identity answer is held the Sales content is hidden and unusable`, !(await sales(page).isVisible()) && (await coverText(page)) !== null);
    await session.release(); await until(async () => read.seen() >= 1);
    ok(`[${label}, lost Sales access] identity confirmed but the page read still held: the OLD Sales content is still hidden`, !(await sales(page).isVisible()) && (await coverText(page)) !== null, `cover: ${await coverText(page)}`);
    await page.screenshot({ path: `${SHOTS}/pending-lost-grant-${label.replace(/ /g, "")}-read-held.png` });
    await read.release();
    ok(`[${label}, lost Sales access] after the read the screen shows its own refusal, never the Sales content`, await until(async () => /do not have Sales access|not available|permission/i.test(await page.evaluate(() => document.body.innerText))) && !(await sales(page).isVisible()));
    await session.off(); await read.off();
  } finally { psql(`update crm_company_grants set revoked_at = null where user_id = '${uid(EMP)}'`); await page.context().close(); }
}

// E. the page read FAILS after a long absence / restore (lost grant): the old Sales content must not come back
{
  const page = await open("/sales/follow-ups"); psql(`update crm_company_grants set revoked_at = now() where user_id = '${uid(EMP)}' and revoked_at is null`);
  try {
    const read = hold(page, isRead); await away(page); await back(page, true); await until(async () => read.seen() >= 1);
    await read.release("abort"); await settle(4000);
    const old = await page.locator("h1", { hasText: /^Follow-ups$/ }).isVisible();
    ok("[failed page read after a restore] the old Sales content never comes back (covered, or replaced by the fresh screen)", !old, `h1 visible: ${old}, cover: ${await coverText(page)}`);
    await page.screenshot({ path: `${SHOTS}/pending-failed-read.png` }); await read.off();
  } finally { psql(`update crm_company_grants set revoked_at = null where user_id = '${uid(EMP)}'`); await page.context().close(); }
}

// F. overlapping events: pageshow + visibility, a delayed OLDER answer, and a second suspension must not lift the cover early
{
  const page = await open(); const session = hold(page, isSession);
  await away(page); await back(page, true); await until(async () => session.seen() >= 1);
  ok("[overlapping visibility and pageshow] one return asks once, and the page is hidden", session.seen() === 1 && await locked(page, FIELD), `session requests ${session.seen()} ${await why(page, FIELD)} lock(${lastLock})`);
  await away(page); // second suspension while the first answer is still pending
  await session.release(); await settle(1200);
  ok("[second suspension] the answer to the OLD check does not lift the cover", await locked(page, FIELD) && (await coverText(page)) !== null);
  await back(page); await until(async () => session.seen() >= 2); await session.release();
  ok("[second suspension] the next return is checked afresh and then lifts it", await until(async () => await page.locator(FIELD).isVisible(), 10000), `session requests ${session.seen()}`);
  await session.off(); await page.context().close();
}
await browser.close();
writeFileSync(`${SHOTS}/pwa-resume-pending-results.json`, JSON.stringify(results, null, 2));
const f = results.filter((r) => !r.pass); console.log(`${results.length - f.length}/${results.length} passed`); process.exit(f.length ? 1 : 0);
