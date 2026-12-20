// Stage 6A second correction: a save of UNCERTAIN outcome stays locked until the affected data has been read again from the server and the fresh result is on screen. The public build
// route proves reachability only. Requests are HELD, failed and released by the script so the waiting states are observed, and counted (requests that reached the server, records).
// LOCAL STACK ONLY. Fictional accounts. Server-action and page-read requests are held or dropped with Playwright routing (a focused local double of a flaky connection); the server and database are real.
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const EMP = "emp@e2e.local", MGR = "mgr@e2e.local"; const EMP_ID = "00000000-0000-4000-8000-0000000000e5";
const sh = (q) => execSync("psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq", { env: { ...process.env, PGPASSWORD: "postgres" }, input: q }).toString().trim();
const sessions = () => psql(`select coalesce(string_agg(status||':'||n, ','), 'none') from (select status, count(*) n from attendance_sessions where employee_id='${EMP_ID}' group by status order by 1) t`);
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* page replaced */ } await settle(100); } return false; };
const browser = await chromium.launch();
const isAction = (r) => r.method() === "POST" && !!r.headers()["next-action"];
const isSession = (r) => new URL(r.url()).pathname === "/api/session";
function sessionAsks(page) { const c = { n: 0 }; page.on("request", (r) => { if (isSession(r)) c.n++; }); return c; }
const isRead = (r) => r.method() === "GET" && r.headers().rsc === "1" && !r.headers()["next-router-prefetch"];
function hold(page, test) {
  const held = []; let on = true; let seen = 0;
  page.route("**/*", async (route) => { if (on && test(route.request())) { seen++; held.push(route); return; } await route.fallback(); });
  return { seen: () => seen, release: async (how = "continue") => { while (held.length) { const r = held.shift(); if (how === "abort") await r.abort("failed").catch(() => {}); else if (how === "503") await r.fulfill({ status: 503, body: "{}" }).catch(() => {}); else await r.continue().catch(() => {}); } }, off: async () => { on = false; while (held.length) await held.shift().continue().catch(() => {}); } };
}
/** Server-action requests: counts the ones that REACHED the server (a lost answer is still a request that arrived), and the ones the page merely started. */
function actions(page) { const c = { started: 0, reached: 0 }; page.on("request", (r) => { if (isAction(r)) c.started++; }); page.on("requestfinished", (r) => { if (isAction(r)) c.reached++; }); return c; }
const body = (page) => page.evaluate(() => document.body.innerText);
const reset = () => sh(`set session_replication_role = replica; delete from attendance_segments where session_id in (select id from attendance_sessions where employee_id='${EMP_ID}'); delete from attendance_sessions where employee_id='${EMP_ID}';`);
const openClock = async (viewport = { width: 390, height: 844 }) => { const page = await newPage(browser, viewport, "light", { isMobile: true, hasTouch: true }); await login(page, EMP); await page.goto(`${BASE}/attendance-clock`); await page.waitForLoadState("networkidle"); await settle(800); return page; };

// 1. committed clock-in, answer lost; the public route works but the page read is HELD
reset();
{
  const page = await openClock(); const c = actions(page); const read = hold(page, isRead);
  const clockIn = page.getByRole("button", { name: /^Clock In$/ });
  let reached = 0; await page.route("**/attendance-clock", async (route) => { const r = route.request(); if (isAction(r)) { reached++; await route.fetch(); await route.abort("connectionreset"); } else await route.fallback(); });
  await clockIn.click(); await until(async () => read.seen() >= 1);
  ok("[clock, committed, answer lost] the server recorded it exactly once and the app sent one request", sessions() === "open:1" && reached === 1 && c.started === 1, `${sessions()} reached=${reached} started=${c.started}`);
  const during = await body(page);
  ok("[while the page read is held] retry is blocked: Clock In is disabled", await clockIn.isDisabled());
  ok("[while the page read is held] no claim of fresh data, no 'checked' notice", (await page.getByTestId("reconciled-notice").count()) === 0 && !/now shows what is recorded|has been re-read from the server and now/i.test(during) && /may or may not have been recorded/i.test(during), during.match(/(may or may not[^\n]*)/i)?.[0]);
  await page.screenshot({ path: `${SHOTS}/pending-clock-read-held.png` });
  const again = page.getByRole("button", { name: "Check again" });
  ok("[while the page read is held] Check again is offered", (await again.count()) === 1);
  const asks = sessionAsks(page); await again.click({ timeout: 3000 }); // a failed click is a failed check (no swallowed error)
  ok("[Check again while the read is held] the click RAN its handler: a new identity request started", await until(async () => asks.n >= 1), `identity requests after the click: ${asks.n}`); await settle(1500);
  ok("[Check again while the read is still held] still blocked, still no claim of fresh data", await clockIn.isDisabled() && (await page.getByTestId("reconciled-notice").count()) === 0 && reached === 1, `reads asked=${read.seen()}`);
  await read.release();
  ok("[read applied] now the page shows the recorded state (Clock Out), the notice says it was re-read, and no second clock-in was offered or sent", await until(async () => (await page.getByRole("button", { name: /^Clock Out$/ }).count()) === 1 && (await page.getByTestId("reconciled-notice").count()) === 1) && (await page.getByRole("button", { name: /^Clock In$/ }).count()) === 0 && reached === 1 && sessions() === "open:1", `${sessions()} reached=${reached}`);
  ok("[read applied] the inline message agrees with the banner (re-read from the server)", /re-read from the server/i.test(await body(page)) && !/Do not repeat it yet/i.test(await body(page)));
  await page.screenshot({ path: `${SHOTS}/pending-clock-after-read.png` });
  await read.off(); await page.context().close();
}

// 2. the identity/data read FAILS first (503), saving stays blocked and the wording says so; Check again then succeeds
reset();
{
  const page = await openClock(); const session = hold(page, isSession); let reached = 0;
  const clockIn = page.getByRole("button", { name: /^Clock In$/ });
  await page.route("**/attendance-clock", async (route) => { const r = route.request(); if (isAction(r)) { reached++; await route.fetch(); await route.abort("connectionreset"); } else await route.fallback(); });
  await clockIn.click(); await until(async () => session.seen() >= 1);
  await session.release("503");
  ok("[authenticated read fails (503)] retry stays blocked and the banner says the page could not be re-read", await until(async () => /could not be re-read/i.test(await body(page))) && await clockIn.isDisabled() && (await page.getByTestId("reconciled-notice").count()) === 0);
  await page.screenshot({ path: `${SHOTS}/pending-clock-read-failed.png` });
  await session.off(); await page.getByRole("button", { name: "Check again" }).click({ timeout: 3000 });
  ok("[Check again after the failure] a successful read applied releases it, and only then", await until(async () => (await page.getByRole("button", { name: /^Clock Out$/ }).count()) === 1 && (await page.getByTestId("reconciled-notice").count()) === 1) && reached === 1 && sessions() === "open:1", `${sessions()} reached=${reached}`);
  await page.context().close();
}

// 3. the page read is DROPPED mid-flight: the app falls back to a full fresh page load; the server's state is what is shown, nothing was repeated
reset();
{
  const page = await openClock(); const read = hold(page, isRead); let reached = 0;
  const clockIn = page.getByRole("button", { name: /^Clock In$/ });
  await page.route("**/attendance-clock", async (route) => { const r = route.request(); if (isAction(r)) { reached++; await route.fetch(); await route.abort("connectionreset"); } else await route.fallback(); });
  await clockIn.click(); await until(async () => read.seen() >= 1);
  ok("[read held] still blocked", await clockIn.isDisabled());
  await read.release("abort");
  ok("[read dropped] the screen ends on the server's state with no second clock-in possible", await until(async () => (await page.getByRole("button", { name: /^Clock Out$/ }).count()) === 1, 12000) && (await page.getByRole("button", { name: /^Clock In$/ }).count()) === 0 && reached === 1 && sessions() === "open:1", `${sessions()} reached=${reached}`);
  await read.off(); await page.context().close();
}

// 4. lost BEFORE the server committed, then the person's own explicit retry: one record
reset();
{
  const page = await openClock(); const c = actions(page); const clockIn = page.getByRole("button", { name: /^Clock In$/ });
  await page.route("**/attendance-clock", (route) => (isAction(route.request()) ? route.abort("connectionreset") : route.fallback()));
  await clockIn.click(); await until(async () => /re-read from the server/i.test(await body(page)) || (await page.getByTestId("reconciled-notice").count()) === 1, 10000);
  ok("[lost before commit] nothing recorded; after the read is applied Clock In is offered again", sessions() === "none" && await until(async () => await clockIn.isEnabled()), `${sessions()} started=${c.started}`);
  await page.getByTestId("reconciled-notice").getByRole("button", { name: /dismiss/i }).click();
  await page.unroute("**/attendance-clock"); await clockIn.click(); await settle(2500);
  ok("[explicit retry] exactly one session and one more request", sessions() === "open:1" && c.started === 2, `${sessions()} started=${c.started}`);
  await page.getByRole("button", { name: /^Clock Out$/ }).click(); await settle(1500); await page.context().close();
}

// 5. a KNOWN offline action: refused on the device, zero requests started, zero writes
reset();
{
  const page = await openClock(); const c = actions(page); const clockIn = page.getByRole("button", { name: /^Clock In$/ });
  await page.context().setOffline(true); await page.getByTestId("offline-notice").waitFor(); await clockIn.click(); await settle(1500);
  const t = await body(page);
  ok("[known offline action] zero requests were started, nothing recorded, and only now does it say nothing was sent", c.started === 0 && c.reached === 0 && sessions() === "none" && /nothing was sent/i.test(t), `started=${c.started} ${sessions()}`);
  await page.context().setOffline(false); await settle(2000);
  ok("[known offline action] after reconnect nothing was queued or sent by the app", c.started === 0 && sessions() === "none");
  await page.context().close();
}

// 6. one approval: committed, answer lost, page read held
{
  const asUser = (uid, q) => sh(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true); ${q}; commit;`);
  sh("delete from approvals; delete from leave_requests;");
  sh(`set session_replication_role = replica; insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${EMP_ID}','annual','2041-04-08','2041-04-09',2,'submitted');`);
  asUser(psql(`select id from auth.users where email='${EMP}'`), `select create_initial_approval('leave_request','${psql("select id from leave_requests limit 1")}')`);
  const mgr = await newPage(browser, { width: 1280, height: 900 }); await login(mgr, MGR); mgr.on("dialog", (d) => d.accept());
  await mgr.goto(`${BASE}/approvals`); await mgr.waitForLoadState("networkidle"); await settle(800);
  const read = hold(mgr, isRead); let reached = 0;
  await mgr.route("**/approvals", async (route) => { const r = route.request(); if (isAction(r)) { reached++; await route.fetch(); await route.abort("connectionreset"); } else await route.fallback(); });
  const approve = mgr.getByRole("button", { name: /^Approve$/ }); await approve.click(); await until(async () => read.seen() >= 1);
  ok("[approval, committed, answer lost, read held] decided once on the server, request count 1", psql("select decision||':'||count(*) from approvals group by decision") === "approved:1" && reached === 1);
  ok("[approval, read held] the decision buttons are disabled and no fresh-data claim", (await approve.isDisabled()) && (await mgr.getByTestId("reconciled-notice").count()) === 0 && /may or may not have been recorded/i.test(await body(mgr)));
  await mgr.getByRole("button", { name: "Check again" }).click({ timeout: 3000 }); await settle(1200);
  ok("[approval, Check again during the wait] still disabled", await approve.isDisabled() && reached === 1);
  await read.release();
  ok("[approval, read applied] the request is gone, no second decision was possible or sent", await until(async () => (await approve.count()) === 0 && (await mgr.getByTestId("reconciled-notice").count()) === 1) && reached === 1 && psql("select count(*) from approvals where decision='approved'") === "1");
  await read.off(); await mgr.context().close();
}
await browser.close();
writeFileSync(`${SHOTS}/pwa-interrupt-pending-results.json`, JSON.stringify(results, null, 2));
const f = results.filter((r) => !r.pass); console.log(`${results.length - f.length}/${results.length} passed`); process.exit(f.length ? 1 : 0);
