// Stage 6A correction: interrupted work. LOCAL STACK ONLY. Fictional accounts. Server-action requests are held, dropped or answered-then-lost with Playwright routing (a focused local double of a flaky
// connection); the server and database are the real local ones. Proves for Clock In/Out and one approval: offline before an action sends nothing; a COMMITTED save whose answer is lost is reported
// as uncertain, the page is compared with the server before anything can be repeated, no request is ever re-sent by the app, nothing is queued, and there is no false success or duplicate row.
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const EMP = "emp@e2e.local", MGR = "mgr@e2e.local";
const EMP_ID = "00000000-0000-4000-8000-0000000000e5";
const sessions = () => psql(`select status||':'||count(*) from attendance_sessions where employee_id='${EMP_ID}' group by status order by 1`).replace(/\n/g, ",");
const segs = () => psql(`select count(*) from attendance_segments where session_id in (select id from attendance_sessions where employee_id='${EMP_ID}')`);
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch();
const text = (page) => page.evaluate(() => document.body.innerText);

// posts = server-action requests that actually REACHED the server: answered normally (requestfinished) or forwarded by a test route before the answer was dropped (c.posts++ there).
// attempts = every request the page started, including ones that failed on the device.
async function counted(page) { const c = { posts: 0, attempts: 0 }; const act = (r) => r.method() === "POST" && !!r.headers()["next-action"]; page.on("request", (r) => { if (act(r)) c.attempts++; }); page.on("requestfinished", (r) => { if (act(r)) c.posts++; }); return c; }

// ---- Clock In / Out
execSync("psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq", { env: { ...process.env, PGPASSWORD: "postgres" }, input: `set session_replication_role = replica; delete from attendance_segments where session_id in (select id from attendance_sessions where employee_id='${EMP_ID}'); delete from attendance_sessions where employee_id='${EMP_ID}';` }); // local fixture reset of the test employee's own clock rows
const page = await newPage(browser, { width: 390, height: 844 }, "light", { isMobile: true, hasTouch: true }); await login(page, EMP);
await page.goto(`${BASE}/attendance-clock`); await page.waitForLoadState("networkidle");
const base = { sessions: sessions(), segs: segs() }; const c = await counted(page);
const clockIn = page.getByRole("button", { name: /^Clock In$/ });

// A. offline before the action
await page.context().setOffline(true); await page.getByTestId("offline-notice").waitFor();
await clockIn.click(); await settle(1500);
let t = await text(page);
ok("offline before clock-in: says nothing was sent and nothing was saved", /nothing was sent/i.test(t) && !/clocked in|you are clocked/i.test(t.replace(/not clocked in/gi, "")), t.match(/(You are offline[^\n]*|nothing was sent[^\n]*)/i)?.[0]);
ok("offline before clock-in: nothing reached the server, no attendance change", c.posts === 0 && sessions() === base.sessions && segs() === base.segs, `posts=${c.posts} ${sessions()}`);
await page.screenshot({ path: `${SHOTS}/interrupt-offline-before-action.png` });
await page.context().setOffline(false); await settle(3000);
ok("reconnect: nothing was queued or re-sent by the app", c.posts === 0 && sessions() === base.sessions, `posts=${c.posts}`);
ok("reconnect after a request that never left: nothing is held, the button works again", await clockIn.isEnabled());

// B. committed save, answer lost
await page.route("**/attendance-clock", async (route) => {
  const req = route.request();
  if (req.method() === "POST" && req.headers()["next-action"]) { c.posts++; await route.fetch(); await route.abort("connectionreset"); } else await route.continue();
});
await clockIn.click(); await settle(3500);
t = await text(page);
ok("committed clock-in with a lost answer: the server really recorded it once", sessions() === "open:1", sessions());
ok("lost answer: the page does NOT claim success and says the result is uncertain", /may or may not have been recorded|interrupted/i.test(t) && !/clock-in (was )?(saved|successful|recorded successfully)/i.test(t), t.match(/(may or may not[^\n]*)/i)?.[0]);
ok("lost answer: the app sent exactly one request (no automatic resubmission)", c.posts === 1, `posts=${c.posts}`);
ok("after the comparison with the server the page shows the recorded state (Clock Out, no second Clock In)", (await page.getByRole("button", { name: /^Clock Out$/ }).count()) === 1 && (await page.getByRole("button", { name: /^Clock In$/ }).count()) === 0);
ok("a notice stays until dismissed: check what is recorded before trying again", await page.getByTestId("reconciled-notice").isVisible());
await page.screenshot({ path: `${SHOTS}/interrupt-lost-answer-after-commit.png` });
await page.getByTestId("reconciled-notice").getByRole("button", { name: /dismiss/i }).click();
await page.unroute("**/attendance-clock");
await page.getByRole("button", { name: /^Clock Out$/ }).click(); await settle(2500);
ok("normal clock-out afterwards works once; one session, no duplicate rows", sessions() === "closed:1" && c.posts === 2, `${sessions()} posts=${c.posts}`);

// C. lost BEFORE the server committed: the retry is allowed only after the comparison, then works once
await page.goto(`${BASE}/attendance-clock`); await page.waitForLoadState("networkidle");
await page.route("**/attendance-clock", (route) => { const r = route.request(); return r.method() === "POST" && r.headers()["next-action"] ? route.abort("connectionreset") : route.continue(); });
const before = c.posts, attemptsBefore = c.attempts; await clockIn.click(); await settle(3500);
ok("answer lost before commit: server has no new session; page compared with the server and Clock In is still offered", sessions() === "closed:1" && (await clockIn.count()) === 1 && c.attempts === attemptsBefore + 1 && c.posts === before, `${sessions()} attempts=${c.attempts - attemptsBefore} reached=${c.posts - before}`);
await page.getByTestId("reconciled-notice").getByRole("button", { name: /dismiss/i }).click().catch(() => {});
await page.unroute("**/attendance-clock"); await clockIn.click(); await settle(2500);
ok("the person's own retry then succeeds exactly once", sessions() === "closed:1,open:1" && c.posts === before + 1 && c.attempts === attemptsBefore + 2, `${sessions()} attempts=${c.attempts - attemptsBefore} reached=${c.posts - before}`);
await page.getByRole("button", { name: /^Clock Out$/ }).click(); await settle(2000);
await page.context().close();

// ---- One approval (emp requests leave; mgr decides), answer lost after commit
{
  // No leave policy is active in this local seed (the staff form says so), so the request is a fixture, as in r2-deactivated-approver-flow.mjs.
  const asUser = (uid, sql) => execSync("psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq", { env: { ...process.env, PGPASSWORD: "postgres" }, input: `begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true); ${sql}; commit;` });
  psql(`delete from approvals`); psql(`delete from leave_requests`);
  execSync("psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -Atq", { env: { ...process.env, PGPASSWORD: "postgres" }, input: `set session_replication_role = replica; insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${EMP_ID}','annual','2041-03-08','2041-03-09',2,'submitted');` });
  const leaveId = psql(`select id from leave_requests limit 1`); asUser(psql(`select id from auth.users where email='${EMP}'`), `select create_initial_approval('leave_request','${leaveId}')`);
  const pend = psql(`select count(*) from approvals where decision='pending'`); ok("setup: one pending approval for the manager", pend === "1", pend);
  const mgr = await newPage(browser, { width: 1280, height: 900 }); await login(mgr, MGR); const cm = await counted(mgr);
  await mgr.goto(`${BASE}/approvals`); await mgr.waitForLoadState("networkidle"); mgr.on("dialog", (dl) => dl.accept());
  ok("the approver sees the request with its decision buttons", (await mgr.getByRole("button", { name: /^Approve$/ }).count()) === 1);
  await mgr.route("**/approvals", async (route) => { const r = route.request(); if (r.method() === "POST" && r.headers()["next-action"]) { cm.posts++; await route.fetch(); await route.abort("connectionreset"); } else await route.continue(); });
  await mgr.getByRole("button", { name: /^Approve$/ }).click(); await settle(3500); const tt = await text(mgr);
  ok("approval committed, answer lost: decided once on the server", psql(`select decision||':'||count(*) from approvals group by decision`) === "approved:1", psql(`select decision||':'||count(*) from approvals group by decision`));
  ok("approval: no false success, says uncertain, one request only", /may or may not have been recorded|interrupted/i.test(tt) && cm.posts === 1, `posts=${cm.posts}`);
  ok("approval: after the comparison the request is no longer offered for a second decision", (await mgr.getByRole("button", { name: /^Approve$/ }).count()) === 0);
  await mgr.screenshot({ path: `${SHOTS}/interrupt-approval-lost-answer.png` }); await mgr.context().close();
}
await browser.close();
writeFileSync(`${SHOTS}/pwa-interrupt-results.json`, JSON.stringify(results, null, 2));
const f = results.filter((r) => !r.pass); console.log(`${results.length - f.length}/${results.length} passed`); process.exit(f.length ? 1 : 0);
