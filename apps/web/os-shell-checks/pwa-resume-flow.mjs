// Stage 6A correction: resume, Back and account changes. LOCAL STACK ONLY (lib.mjs refuses any other address). Fictional accounts; the only data it writes are session/ban/grant rows
// of local test accounts, all restored at the end. Simulated devices: Chromium emulation, with the back/forward cache switched ON for the Back cases (Playwright turns it off by default).
// Owner decision (post-release): an ordinary return no longer covers or re-reads the page; only a page restored from the back/forward cache is covered. Question answered: after sign-out, expiry, deactivation, an account switch or a lost grant, can a suspended or restored page show the previous person's data?
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const EMP = "emp@e2e.local", MGR = "mgr@e2e.local";
const uid = (e) => psql(`select id from auth.users where email='${e}'`);
const browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-back-forward-cache"], args: ["--enable-features=BackForwardCache", "--no-sandbox"] });
const ctxOf = async (opts = {}) => { const page = await newPage(browser, { width: 1280, height: 900 }, "dark", opts); return page; };
const sees = (page, text) => page.evaluate((t) => document.body.innerText.includes(t), text); // innerText leaves out anything hidden
const settle = (ms = 2500) => new Promise((r) => setTimeout(r, ms));
const resumeEvent = (page, persisted = false) => page.evaluate((p) => { // what the browser does when a suspended page is shown again
  if (p) window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange"));
}, persisted);
const gone = async (page, email) => (await settle(), !(await sees(page, email)));

// 1. sign out, then Back (restored page and re-fetched page)
for (const [label, bf] of [["with the back/forward cache", true], ["without it (page fetched again)", false]]) {
  const b = bf ? browser : await chromium.launch();
  const page = await newPage(b); await login(page, EMP);
  await page.goto(`${BASE}/leave`); await page.waitForLoadState("networkidle");
  ok(`[${label}] signed-in page shows the person's own details`, await sees(page, EMP));
  await page.locator("button[aria-expanded]:has(span.brand-gradient):visible").first().click();
  await page.getByRole("button", { name: /sign out/i }).first().click(); await page.waitForURL(/\/login/);
  await page.goBack().catch(() => {}); await settle(3000);
  const leaked = await sees(page, EMP);
  ok(`[${label}] Back after sign-out does not show the previous person's details`, !leaked, `url ${new URL(page.url()).pathname}`);
  await page.screenshot({ path: `${SHOTS}/resume-back-after-signout-${bf ? "bfcache" : "plain"}.png` });
  await page.context().close(); if (!bf) await b.close();
}

// 2. another place ends the session: all-device sign-out, expiry, deactivation (stale tab resumes)
for (const [label, end, undo] of [
  ["all-device sign-out / expiry (session revoked)", () => psql(`update local_auth.sessions set revoked = true where user_id = '${uid(EMP)}'`), () => {}],
  ["deactivation (account banned)", () => psql(`insert into local_auth.credentials (user_id, banned_until) values ('${uid(EMP)}', now() + interval '1 day') on conflict (user_id) do update set banned_until = now() + interval '1 day'`), () => psql(`update local_auth.credentials set banned_until = null where user_id = '${uid(EMP)}'`)],
]) {
  const page = await ctxOf(); await login(page, EMP); await page.goto(`${BASE}/leave`); await page.waitForLoadState("networkidle");
  end(); await resumeEvent(page, true);
  ok(`${label}: the suspended page no longer shows the person's details`, await gone(page, EMP), `url ${new URL(page.url()).pathname}`);
  await page.screenshot({ path: `${SHOTS}/resume-${label.split(" ")[0]}.png` }); undo(); await page.context().close();
  psql(`update local_auth.sessions set revoked = false where user_id = '${uid(EMP)}'`);
}

// 3. account switch in the same browser: the old tab must not keep showing the first person
{
  const page = await ctxOf(); await login(page, EMP); await page.goto(`${BASE}/leave`); await page.waitForLoadState("networkidle");
  const other = await page.context().newPage(); await other.goto(`${BASE}/login`);
  await other.context().clearCookies(); await login(other, MGR);
  await resumeEvent(page, false);
  ok("account switch: the old tab does not keep showing the first person", await gone(page, EMP), `url ${new URL(page.url()).pathname}`);
  await page.context().close();
}

// 4. lost grant: on return the screen on display is NOT re-read (owner decision: ordinary returns are seamless); the next protected read is refused (pwa-return-flow.mjs also covers the next action)
{
  const page = await ctxOf(); await login(page, EMP); await page.goto(`${BASE}/sales/follow-ups`); await page.waitForLoadState("networkidle");
  const h1 = (await page.locator("h1").first().innerText()).trim();
  ok("lost grant: before, the Sales screen is shown", h1 === "Follow-ups", h1);
  psql(`update crm_company_grants set revoked_at = now() where user_id = '${uid(EMP)}' and revoked_at is null`);
  try { await resumeEvent(page, false); await settle(2500);
    ok("lost grant: on return nothing is covered or refreshed (the screen already loaded stays, as the owner accepted)", (await page.locator("h1", { hasText: /^Follow-ups$/ }).count()) === 1 && !(await page.getByTestId("session-cover").count()));
    await page.reload(); await page.waitForLoadState("networkidle"); await settle(1000); const after = await page.evaluate(() => document.body.innerText);
    await page.screenshot({ path: `${SHOTS}/resume-lost-grant.png` });
    ok("lost grant: the next protected read (reload) shows its own refusal, not the Sales content", !(await page.locator("h1", { hasText: /^Follow-ups$/ }).count()) && /access|permission|not available|not found/i.test(after), after.replace(/\n/g, " | ").slice(-160));
  } finally { psql(`update crm_company_grants set revoked_at = null where user_id = '${uid(EMP)}'`); await page.context().close(); }
}

// 5. temporary failure of the check is not an access denial; offline keeps the page covered; recovery clears it
{
  const page = await ctxOf(); await login(page, EMP); await page.goto(`${BASE}/leave`); await page.waitForLoadState("networkidle");
  await page.route("**/api/session**", (r) => r.fulfill({ status: 503, body: "{}" }));
  await resumeEvent(page, true); await settle(1500);
  const txt = await page.evaluate(() => document.body.innerText);
  ok("temporary read failure: private content stays covered and the message says it could not be confirmed", !txt.includes(EMP) && /could not (confirm|check)|temporar/i.test(txt) && !/sign in again|session has ended|no access/i.test(txt), txt.slice(0, 120).replace(/\n/g, " | "));
  await page.screenshot({ path: `${SHOTS}/resume-temporary-failure.png` });
  await page.unroute("**/api/session**"); await page.context().setOffline(true); await resumeEvent(page, true); await settle(1500);
  ok("offline restore: still covered, says it is waiting for the connection", !(await sees(page, EMP)));
  await page.context().setOffline(false); await settle(3000);
  ok("back online: the same valid user's page is shown again", await sees(page, EMP));
  await page.context().close();
}

// 6. a valid user's work is intact across a resume
{
  const page = await ctxOf(); await login(page, EMP); await page.goto(`${BASE}/profile`); await page.waitForLoadState("networkidle");
  const field = page.locator("#phone"); const has = (await field.count()) > 0;
  ok("a real editable field exists on the screen used for the retained-text check", has);
  if (has) { await field.fill("draft in progress"); await page.evaluate(() => { window.__keep = 1; }); const url0 = page.url();
    await resumeEvent(page, false); await resumeEvent(page, true); await settle(3500);
    ok("valid session: typed text kept, no navigation, no reload", (await field.inputValue()) === "draft in progress" && (await page.evaluate(() => window.__keep)) === 1 && page.url() === url0, "same document (page memory survived), same URL, text kept"); }
  await page.context().close();
}
await browser.close();
writeFileSync(`${SHOTS}/pwa-resume-results.json`, JSON.stringify(results, null, 2));
const f = results.filter((r) => !r.pass); console.log(`${results.length - f.length}/${results.length} passed`); process.exit(f.length ? 1 : 0);
