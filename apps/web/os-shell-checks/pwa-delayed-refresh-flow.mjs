// Stage 6A third correction (QA-3): a DELAYED page read must never lift the cover or release a save hold that belongs to a newer check.
// Next.js runs router.refresh() calls ONE AT A TIME (an action queue): the second read is not even sent until the first has been applied. This script records that trace (when each
// read was asked for, sent, delivered) and then checks the two orderings QA found, plus Check again during a pending read and a read whose DATA fails after identity and layout succeed.
// A "prepared" read is one the server has already rendered (route.fetch) whose answer the script delivers later, so a stale screen is what arrives late.
// LOCAL STACK ONLY. Fictional accounts. Local grant rows / one local table privilege are changed and restored. Simulated devices (Chromium emulation).
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const trace = []; const T0 = Date.now(); const note = (e) => { trace.push(`${String(Date.now() - T0).padStart(6)} ms  ${e}`); if (process.env.TRACE_LIVE) console.log("  trace: " + e); };
const EMP = "emp@e2e.local"; const EMP_ID = "00000000-0000-4000-8000-0000000000e5";
const uid = (e) => psql(`select id from auth.users where email='${e}'`);
const sh = (q) => execSync("psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq", { env: { ...process.env, PGPASSWORD: "postgres" }, input: q }).toString().trim();
const sessions = () => psql(`select coalesce(string_agg(status||':'||n, ','), 'none') from (select status, count(*) n from attendance_sessions where employee_id='${EMP_ID}' group by status order by 1) t`);
const reset = () => sh(`set session_replication_role = replica; delete from attendance_segments where session_id in (select id from attendance_sessions where employee_id='${EMP_ID}'); delete from attendance_sessions where employee_id='${EMP_ID}';`);
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* page replaced */ } await settle(100); } return false; };
const browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-back-forward-cache"], args: ["--enable-features=BackForwardCache", "--no-sandbox"] });
const isAction = (r) => r.method() === "POST" && !!r.headers()["next-action"];
const isSession = (r) => new URL(r.url()).pathname === "/api/session";
const isRead = (r) => r.method() === "GET" && r.headers().rsc === "1" && !r.headers()["next-router-prefetch"];
const away = (page) => page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
const back = (page) => page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
const body = (page) => page.evaluate(() => document.body.innerText);
const mark = (page) => page.locator("[data-testid=build-marker]").getAttribute("data-read-mark").catch(() => null);
const info = (n, d) => { results.push({ name: n, pass: null, detail: d }); console.log(`INFO ${n} :: ${d}`); note(`INFO ${n} :: ${d}`); };
const cover = (page) => page.evaluate(() => document.documentElement.dataset.sessionCover ?? null);

/** Requests of one kind. mode "hold": not sent until release. mode "prepare": sent to the server AT ONCE (the server renders now), the answer is kept and delivered on release. */
function gate(page, label, test, mode = "hold") {
  const q = []; let on = true; let asked = 0; let delivered = 0;
  page.route("**/*", async (route) => {
    if (!(on && test(route.request()))) return route.fallback();
    asked++; const n = asked; note(`${label} #${n} asked for (${mode})`);
    if (mode === "prepare") { const response = await route.fetch(); note(`${label} #${n} prepared by the server, held back`); q.push({ route, response, n }); } else q.push({ route, n });
  });
  return {
    asked: () => asked, delivered: () => delivered, waiting: () => q.length,
    releaseNext: async (how = "continue") => { const h = q.shift(); if (!h) return false; if (how === "abort") await h.route.abort("failed").catch(() => {}); else if (how === "503") await h.route.fulfill({ status: 503, body: "{}" }).catch(() => {}); else if (h.response) await h.route.fulfill({ response: h.response }).catch(() => {}); else await h.route.continue().catch(() => {}); delivered++; note(`${label} #${h.n} delivered`); return true; },
    releaseAll: async () => { while (await (async () => { const h = q[0]; return h ? true : false; })()) await (async () => { const h = q.shift(); if (h.response) await h.route.fulfill({ response: h.response }).catch(() => {}); else await h.route.continue().catch(() => {}); delivered++; })(); },
    off: async () => { on = false; while (q.length) { const h = q.shift(); if (h.response) await h.route.fulfill({ response: h.response }).catch(() => {}); else await h.route.continue().catch(() => {}); } },
  };
}
/** Private content hidden AND unusable: not visible, and a typing attempt fails. */
const locked = async (page, sel) => { const visible = await page.locator(sel).first().isVisible().catch(() => false); const typed = await page.locator(sel).first().fill("x", { timeout: 300 }).then(() => true, () => false); return !visible && !typed; };
const open = async (path, vp = { width: 1280, height: 900 }, opts = {}) => { const page = await newPage(browser, vp, "light", opts); await login(page, EMP); await page.goto(`${BASE}${path}`); await page.waitForLoadState("networkidle"); await settle(800); return page; };
const lose = (page, path = "**/__lost-save") => page.route(path, (r) => r.abort("connectionreset"));
const inducedLoss = (page) => page.evaluate(() => fetch("/__lost-save", { method: "POST", body: "x" }).catch(() => "lost"));

// ── 1a. a second suspension during the page read: the read asked for BEFORE the second absence arrives while hidden
{
  note("--- 1a"); const page = await open("/profile"); await page.locator("#phone").fill("draft kept");
  const read = gate(page, "page read", isRead, "prepare");
  await away(page); await back(page);
  ok("[1a] return 1: identity confirmed, page read 1 asked for and held; page hidden and unusable", await until(async () => read.asked() >= 1) && await locked(page, "#phone"), `cover=${await cover(page)}`);
  await away(page); await read.releaseNext(); await settle(1200); // read 1 is delivered while the page is hidden again
  ok("[1a] read 1 delivered while hidden: the cover stays on (it must not be treated as the answer to the next return)", (await cover(page)) === "1" && await locked(page, "#phone"), `cover=${await cover(page)}`);
  const id2 = gate(page, "identity 2", isSession, "hold");
  await back(page); await until(async () => id2.asked() >= 1);
  ok("[1a] return 2: hidden and unusable while identity 2 is held", await locked(page, "#phone"));
  await id2.releaseNext(); await until(async () => read.asked() >= 2 || read.waiting() > 0, 6000);
  ok("[1a] identity 2 confirmed but its own page read not applied: still hidden and unusable", (await cover(page)) === "1" && await locked(page, "#phone"), `reads asked ${read.asked()}`);
  await page.screenshot({ path: `${SHOTS}/delayed-1a-cover-held.png` });
  await read.releaseNext();
  ok("[1a] after the read for return 2 is applied the page is back with the typed text kept", await until(async () => (await page.locator("#phone").isVisible()) && (await page.locator("#phone").inputValue()) === "draft kept"), `cover=${await cover(page)}`);
  await id2.off(); await read.off(); await page.context().close();
}

// ── 1b. same person loses Sales access between two returns; the OLD (prepared before the revocation) screen arrives after identity 2
{
  note("--- 1b"); const page = await open("/sales/follow-ups"); const sales = page.locator("h1", { hasText: /^Follow-ups$/ });
  ok("[1b] before: the Sales screen is shown", await sales.isVisible());
  const read = gate(page, "page read", isRead, "prepare");
  try {
    await away(page); await back(page);
    ok("[1b] return 1: read 1 asked for; the server has prepared the OLD (Sales) screen", await until(async () => read.asked() >= 1 && read.waiting() >= 1));
    psql(`update crm_company_grants set revoked_at = now() where user_id = '${uid(EMP)}' and revoked_at is null`);
    note("grant revoked in the database");
    await away(page); const id2 = gate(page, "identity 2", isSession, "hold"); await back(page); await until(async () => id2.asked() >= 1);
    await id2.releaseNext(); await settle(1200);
    info("[1b] TRACE before delivering read 1", `reads asked of the server=${read.asked()}, delivered=${read.delivered()}, layout read mark=${await mark(page)}`);
    await read.releaseNext(); await settle(600); // the OLD Sales screen arrives
    info("[1b] TRACE after delivering the OLD read 1", `layout read mark=${await mark(page)} (unchanged = Next did not apply it as a newer result)`);
    const saleVisible = await sales.isVisible();
    ok("[1b] the OLD Sales screen delivered after identity 2: it is NOT shown and the page stays unusable", !saleVisible && (await cover(page)) === "1", `sales visible=${saleVisible} cover=${await cover(page)}`);
    await page.screenshot({ path: `${SHOTS}/delayed-1b-old-result-held.png` });
    await until(async () => read.asked() >= 2 && read.waiting() >= 1, 6000);
    ok("[1b] the read for return 2 is then sent and, while held, the old content is still hidden", read.asked() >= 2 && !(await sales.isVisible()) && (await cover(page)) === "1", `reads asked=${read.asked()}`);
    await read.releaseNext(); await settle(800);
    info("[1b] TRACE after delivering read 2", `layout read mark=${await mark(page)} (the mark of the read that was applied)`);
    ok("[1b] the result of read 2 shows the screen's own refusal and never the Sales content", await until(async () => /do not have Sales access|not available|permission/i.test(await body(page))) && !(await sales.isVisible()));
    await id2.off();
  } finally { psql(`update crm_company_grants set revoked_at = null where user_id = '${uid(EMP)}'`); await read.off(); await page.context().close(); }
}

// ── 2. a delayed result during a NEWER save check
reset();
{
  note("--- 2"); const page = await open("/attendance-clock", { width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  const clockIn = page.getByRole("button", { name: /^Clock In$/ }); let reached = 0; await lose(page);
  await page.route("**/attendance-clock", async (route) => { const r = route.request(); if (isAction(r)) { reached++; await route.fetch(); await route.abort("connectionreset"); } else await route.fallback(); });
  const read = gate(page, "page read", isRead, "prepare");
  await clockIn.click(); await until(async () => read.asked() >= 1 && read.waiting() >= 1);
  ok("[2] loss 1: committed once on the server, answer lost; read 1 prepared (it already shows the recorded state)", sessions() === "open:1" && reached === 1, `${sessions()} reached=${reached}`);
  await inducedLoss(page); // loss 2: a second save whose answer is lost
  await until(async () => /could not be re-read|Checking what was saved/i.test(await body(page)));
  await settle(1000);
  info("[2] TRACE before delivering read 1", `reads asked of the server=${read.asked()}, delivered=${read.delivered()}, layout read mark=${await mark(page)}`);
  await read.releaseNext(); await settle(1500); // the result of read 1 is applied
  info("[2] TRACE after delivering read 1", `layout read mark=${await mark(page)}`);
  const text = await body(page);
  ok("[2] the result of read 1 does NOT release the newer hold: still locked, no 'now shows what is recorded'", (await page.getByTestId("reconciled-notice").count()) === 0 && !/now shows what is recorded/i.test(text) && /Saving stays off|Do not repeat/i.test(text), text.match(/(Saving stays off[^\n]*)/)?.[0] ?? "");
  await page.screenshot({ path: `${SHOTS}/delayed-2-old-result-held.png` });
  await until(async () => read.asked() >= 2 && read.waiting() >= 1, 6000);
  await read.releaseNext(); await settle(800);
  info("[2] TRACE after delivering read 2", `layout read mark=${await mark(page)}`);
  ok("[2] only the result of the read asked for the newer hold releases it; no second clock-in was possible or sent", await until(async () => (await page.getByTestId("reconciled-notice").count()) === 1) && reached === 1 && sessions() === "open:1", `${sessions()} reached=${reached} reads asked=${read.asked()}`);
  await read.off(); await page.context().close();
}

// ── 3. Check again during a pending read: the handler runs, the requests are recorded, each read is released separately
reset();
{
  note("--- 3"); const page = await open("/attendance-clock", { width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  const clockIn = page.getByRole("button", { name: /^Clock In$/ }); let reached = 0; const sess = []; page.on("request", (r) => { if (isSession(r)) sess.push(Date.now()); });
  await page.route("**/attendance-clock", async (route) => { const r = route.request(); if (isAction(r)) { reached++; await route.fetch(); await route.abort("connectionreset"); } else await route.fallback(); });
  const read = gate(page, "page read", isRead, "prepare");
  await clockIn.click(); await until(async () => read.asked() >= 1 && read.waiting() >= 1);
  const before = sess.length; const again = page.getByRole("button", { name: "Check again" });
  ok("[3] Check again is offered while the read is pending", (await again.count()) === 1);
  await again.click({ timeout: 4000 }); await until(async () => sess.length > before, 6000);
  ok("[3] the click RAN the handler: a new identity request started (no swallowed failure)", sess.length > before, `identity requests ${before} -> ${sess.length}`);
  await settle(1000);
  ok("[3] still locked, no claim of fresh data, no second clock-in, one record", await clockIn.isDisabled() && (await page.getByTestId("reconciled-notice").count()) === 0 && reached === 1 && sessions() === "open:1");
  await read.releaseNext(); await settle(1500);
  ok("[3] releasing the FIRST read (the older check) does not unlock retry", (await page.getByTestId("reconciled-notice").count()) === 0 && !(await clockIn.isEnabled().catch(() => false)), `reads asked=${read.asked()}`);
  await until(async () => read.asked() >= 2 && read.waiting() >= 1, 6000); await read.releaseNext();
  ok("[3] the read asked for by Check again releases it, once", await until(async () => (await page.getByTestId("reconciled-notice").count()) === 1) && reached === 1 && sessions() === "open:1", `reads asked=${read.asked()} actions reached=${reached} records=${sessions()}`);
  await read.off(); await page.context().close();
}

// ── 4. identity and layout succeed but the AFFECTED DATA read fails: no false "now shows what is recorded", no unsafe retry; recovery only after the data loaded.
// Run at 390 x 844 (the phone the employee actually has) and 430 x 932 (comparison). The notice and its Check again button must FIT the visible viewport, receive a touch at the button's centre and
// work with a normal tap: no forced click, no scripted scrolling. Header and viewport measurements are taken in the failure state BEFORE any tap or scroll.
const measure = (page) => page.evaluate(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  const n = document.querySelector("[data-testid=reconcile-notice]"); const b = n?.querySelector("button"); if (!n || !b) return null;
  const br = r(b); const at = document.elementFromPoint(br.x + br.w / 2, br.y + br.h / 2); const vv = window.visualViewport;
  const chip = document.querySelector("a[href='/attendance-clock'][aria-label*='could not be loaded']"); const refreshBtn = document.querySelector("button[aria-label='Try loading the clock status again']");
  return { layoutW: document.documentElement.clientWidth, scrollW: document.documentElement.scrollWidth, layoutH: innerHeight, visualW: Math.round(vv.width), visualH: Math.round(vv.height), scale: vv.scale, notice: r(n), button: br, hitIsButton: at === b, chipLabel: chip?.textContent?.trim() ?? null, chip: chip ? r(chip) : null, refresh: refreshBtn ? r(refreshBtn) : null };
});
const fits = (m) => m && m.scrollW <= m.layoutW && m.layoutW === m.visualW && m.layoutH === m.visualH && m.notice.y >= 0 && m.notice.y + m.notice.h <= m.visualH && m.button.x >= 0 && m.button.x + m.button.w <= m.visualW && m.button.y >= 0 && m.button.y + m.button.h <= m.visualH;
const SIZES = process.env.SIZES ? process.env.SIZES.split(",").map((s) => s.split("x").map(Number)) : [[390, 844], [430, 932]];
const measurements = {};
for (const [W, H] of SIZES) {
  reset(); const tag = `[4 @${W}x${H}]`; note(`--- 4 ${W}x${H}`);
  const page = await open("/attendance-clock", { width: W, height: H }, { isMobile: true, hasTouch: true });
  const clockIn = page.getByRole("button", { name: /^Clock In$/ }); let reached = 0;
  await page.route("**/attendance-clock", async (route) => { const r = route.request(); if (isAction(r)) { reached++; await route.fetch(); await route.abort("connectionreset"); } else await route.fallback(); });
  const read = gate(page, "page read", isRead, "hold");
  await clockIn.click(); await until(async () => read.asked() >= 1);
  sh("revoke select on attendance_sessions from authenticated;"); note("local table privilege revoked: the clock data read will fail");
  try {
    await read.releaseNext(); await until(async () => (await page.getByTestId("reconcile-notice").count()) === 1 && /Could not load your clock status/i.test(await body(page)), 8000); await settle(600);
    const text = await body(page);
    ok(`${tag} the page shows its own 'could not load' for the clock status`, /Could not load your clock status/i.test(text), text.match(/(Could not load[^\n]*)/)?.[0] ?? "");
    ok(`${tag} NO false 'now shows what is recorded' message and no reconciled notice`, (await page.getByTestId("reconciled-notice").count()) === 0 && !/now shows what is recorded/i.test(text));
    ok(`${tag} the outcome stays uncertain with a simple recheck, and no Clock In is available`, /could not be re-read|could not be checked|Saving stays off/i.test(text) && (await page.getByRole("button", { name: "Check again" }).count()) === 1 && (await clockIn.count()) === 0, text.match(/(A save was interrupted[^\n]*)/)?.[0] ?? "");
    await page.screenshot({ path: `${SHOTS}/mobile-4-${W}x${H}-failure-state.png` }); // before any scroll or tap
    const m = await measure(page); measurements[`${W}x${H}`] = m; note(`${tag} measurements before any tap: ${JSON.stringify(m)}`);
    ok(`${tag} the page is not wider than the screen and the notice and its button are inside the visible viewport`, fits(m), JSON.stringify({ layoutW: m?.layoutW, scrollW: m?.scrollW, visual: `${m?.visualW}x${m?.visualH}`, notice: m?.notice, button: m?.button }));
    ok(`${tag} the touch at the button's centre lands on the button`, m?.hitIsButton === true);
    ok(`${tag} the clock label in the header`, !!m?.chipLabel, `label="${m?.chipLabel}" chip=${JSON.stringify(m?.chip)} refresh=${JSON.stringify(m?.refresh)}`);
  } finally { sh("grant select on attendance_sessions to authenticated;"); note("local table privilege restored"); }
  await read.off();
  const asks = []; page.on("request", (r) => { if (isSession(r)) asks.push(Date.now()); });
  const mm = measurements[`${W}x${H}`];
  if (mm) await page.touchscreen.tap(mm.button.x + mm.button.w / 2, mm.button.y + mm.button.h / 2); // a normal touch tap at the button's centre: no locator click, no scrolling, no force
  ok(`${tag} a normal tap RAN Check again (a new identity request started)`, await until(async () => asks.length >= 1, 6000), `identity requests after the tap: ${asks.length}`);
  ok(`${tag} after the data loads and is on screen it is released; Clock Out is shown; exactly one Clock In request and one open attendance record`, await until(async () => (await page.getByTestId("reconciled-notice").count()) === 1 && (await page.getByRole("button", { name: /^Clock Out$/ }).count()) === 1) && (await page.getByRole("button", { name: /^Clock In$/ }).count()) === 0 && reached === 1 && sessions() === "open:1", `${sessions()} clock-in requests that reached the server=${reached}`);
  await page.screenshot({ path: `${SHOTS}/mobile-4-${W}x${H}-recovered.png` });
  await page.context().close();
}
writeFileSync(`${SHOTS}/mobile-recovery-measurements.json`, JSON.stringify(measurements, null, 2));

// ── 4b. the normal header states at 390 px: nothing is wider than the screen (no horizontal scroll), the clock chip and its link are fully on screen
reset();
{
  note("--- 4b"); const page = await open("/attendance-clock", { width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  const head = () => page.evaluate(() => { const c = document.querySelector("a[href='/attendance-clock'][aria-label^='Attendance:']"); const b = c?.getBoundingClientRect(); return { scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, label: c?.textContent?.trim() ?? null, right: b ? Math.round(b.right) : null }; });
  const h1 = await head(); await page.screenshot({ path: `${SHOTS}/mobile-header-not-clocked-in-390.png` });
  ok("[4b @390] 'Not clocked in': not wider than the screen, chip fully visible", h1.scrollW <= h1.clientW && h1.right !== null && h1.right <= h1.clientW, JSON.stringify(h1));
  await page.getByRole("button", { name: /^Clock In$/ }).click(); await until(async () => (await page.getByRole("button", { name: /^Clock Out$/ }).count()) === 1); await settle(800);
  const h2 = await head(); await page.screenshot({ path: `${SHOTS}/mobile-header-clocked-in-390.png` });
  ok("[4b @390] 'Clocked in': not wider than the screen, chip fully visible", /Clocked in/.test(h2.label ?? "") && h2.scrollW <= h2.clientW && h2.right <= h2.clientW, JSON.stringify(h2));
  await page.context().close();
}

// ── 5. a known offline save is still refused locally: zero requests
reset();
{
  note("--- 5"); const page = await open("/attendance-clock", { width: 390, height: 844 }, { isMobile: true, hasTouch: true }); let started = 0; page.on("request", (r) => { if (isAction(r)) started++; });
  await page.context().setOffline(true); await settle(500);
  await page.getByRole("button", { name: /^Clock In$/ }).click({ force: true, timeout: 3000 }).catch(() => {}); await settle(800);
  ok("[5] known offline: the save is refused on the device, zero requests started, zero records", started === 0 && sessions() === "none", `started=${started} ${sessions()}`);
  await page.context().setOffline(false); await page.context().close();
}

const failed = results.filter((r) => r.pass === false); console.log(`\n${results.filter((r) => r.pass).length} passed, ${failed.length} failed`);
writeFileSync(`${SHOTS}/delayed-refresh-results.json`, JSON.stringify({ passed: results.filter((r) => r.pass).length, failed: failed.length, results }, null, 2));
writeFileSync(`${SHOTS}/delayed-refresh-trace.txt`, trace.join("\n") + "\n");
await browser.close(); process.exit(failed.length ? 1 : 0);
