// Stage 6A correction: update (build A -> build B on one address), relaunch, stale-asset recovery and the branded loading state. LOCAL STACK ONLY, fictional account.
// The wrapper restarts `next start` between builds with a different VERCEL_GIT_COMMIT_SHA (RESTART_CMD). Every required field and marker is asserted: a missing field FAILS the run.
import { chromium, newPage, login, BASE } from "./lib.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const A = process.env.BUILD_A ?? "aaaaaaa1", B = process.env.BUILD_B ?? "bbbbbbb2";
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const rc = async () => (await (await fetch(`${BASE}/api/release-capability`)).json()).commit;
const buildOf = (page) => page.locator("[data-testid=build-marker]").first().getAttribute("data-build", { timeout: 15000 });
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch(); const page = await newPage(browser, { width: 1280, height: 900 }); await login(page, "emp@e2e.local");

// 1. A -> B with a real editable field
ok("server reports build A", (await rc()) === A, await rc());
await page.goto(`${BASE}/profile`); await page.waitForLoadState("networkidle");
ok("the loaded page identifies itself as build A", (await buildOf(page)) === A, await buildOf(page));
const field = page.locator("#phone");
ok("the editable field exists (a missing field fails the check)", (await field.count()) === 1);
await field.fill("0501234567-draft");
await page.evaluate(() => { window.__keep = 1; }); const url0 = page.url(); const path0 = new URL(url0).pathname; /* the profile route resolves to the person's own employee page */ let navs = 0; page.on("framenavigated", (f) => { if (f === page.mainFrame() && f.url() !== url0) navs++; });
execSync(process.env.RESTART_CMD, { stdio: "ignore" });
for (let i = 0; i < 40; i++) { try { if ((await rc()) === B) break; } catch {} await settle(500); }
ok("server now reports build B", (await rc()) === B, await rc());
await settle(3000);
ok("no notice and no navigation while the person keeps working", (await page.getByTestId("new-version-notice").count()) === 0 && navs === 0 && (await page.evaluate(() => window.__keep)) === 1);
await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); }); // the person returns to the app
await page.getByTestId("new-version-notice").waitFor({ timeout: 8000 });
ok("notice appears on return and offers a user-controlled refresh", /Refresh when you are ready/.test(await page.getByTestId("new-version-notice").innerText()));
ok("typed text kept, same document, same URL: nothing navigated by itself", (await field.inputValue()) === "0501234567-draft" && (await page.evaluate(() => window.__keep)) === 1 && page.url() === url0 && navs === 0, `navs=${navs}`);
await page.screenshot({ path: `${SHOTS}/update-notice-desktop.png` });
await page.getByRole("button", { name: /Refresh when you are ready/ }).click(); await page.waitForLoadState("networkidle");
ok("after Refresh the page identifies itself as build B (not merely 'not on /login')", (await buildOf(page)) === B, await buildOf(page));
ok("still signed in on the same screen after the refresh", new URL(page.url()).pathname === path0 && (await page.locator("#phone").count()) === 1, path0);

// 2. a normal relaunch is build B
const relaunch = await page.context().newPage(); await relaunch.goto(`${BASE}/`); await relaunch.waitForLoadState("networkidle");
ok("a normal relaunch opens My Day on build B with the session reused", new URL(relaunch.url()).pathname === "/" && (await buildOf(relaunch)) === B);
await relaunch.close();

// 3. stale asset: the old build's scripts are gone; a navigation that needs one recovers (notice, then a user-controlled refresh), it is never a dead screen
{
  const p = await page.context().newPage(); await p.goto(`${BASE}/`); await p.waitForLoadState("networkidle");
  await p.route("**/_next/static/chunks/**", (r) => r.fulfill({ status: 404, body: "gone" }));
  await p.getByText("Me", { exact: true }).first().click(); await settle(800); if ((await p.getByTestId("outdated-page").count()) === 0) await p.getByRole("link", { name: /^My Leave$/ }).first().click({ timeout: 5000 }).catch(() => {}); /* with the removed scripts the screen may already say a new version is ready before the link is pressed */ await settle(4000);
  const sawNotice = (await p.getByTestId("new-version-notice").count()) + (await p.getByTestId("outdated-page").count()) >= 1; const url = new URL(p.url()).pathname;
  await p.screenshot({ path: `${SHOTS}/update-stale-asset.png` });
  await p.unroute("**/_next/static/chunks/**");
  if ((await p.getByTestId("outdated-page").count()) === 1) await p.getByRole("button", { name: "Refresh" }).click(); else if ((await p.getByTestId("new-version-notice").count()) === 1) await p.getByRole("button", { name: /Refresh when you are ready/ }).click();
  await p.waitForLoadState("networkidle"); await settle(1500);
  ok("stale asset: the screen says a new version is ready (no dead click, no generic fault), and after the person refreshes the screen they were heading to is really shown", new URL(p.url()).pathname === url && !/\/login/.test(url) && (await p.getByTestId("outdated-page").count()) === 0 && (await p.locator("main h1, main h2").count()) >= 1, `said so=${sawNotice} at=${url}`); ok("stale asset: the person was told, not left on a blank or broken screen", sawNotice);
  await p.close();
}

// 4. branded loading state on a slow first start: the data service is paused for a few seconds (no code delay anywhere)
{
  const ctx = page.context(); const slow = await ctx.newPage();
  const pause = () => execSync("pkill -STOP -f \"[p]grst/postgrest\" || true"); const resume = () => execSync("pkill -CONT -f \"[p]grst/postgrest\" || true");
  pause(); let seen = false; const t0 = Date.now(); let tShown = 0;
  try {
    const nav = slow.goto(`${BASE}/approvals`, { waitUntil: "commit", timeout: 30000 }).catch(() => {});
    await nav;
    try { await slow.getByTestId("boot-loading").waitFor({ timeout: 4000 }); seen = true; tShown = Date.now() - t0; } catch {}
    await slow.screenshot({ path: `${SHOTS}/loading-slow-start.png` });
  } finally { resume(); }
  await slow.waitForURL(/\/approvals/, { timeout: 30000 }); await slow.waitForLoadState("networkidle");
  ok("slow first start shows the branded loading state before the data arrives", seen, `shown after ${tShown} ms`);
  ok("then it goes away and the requested deep link /approvals is what opens", (await slow.getByTestId("boot-loading").count()) === 0 && new URL(slow.url()).pathname === "/approvals");
  // not replayed on navigation: count appearances while moving between screens inside the app
  await slow.evaluate(() => { window.__boots = 0; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n instanceof Element && (n.matches?.("[data-testid=boot-loading]") || n.querySelector?.("[data-testid=boot-loading]"))) window.__boots++; }).observe(document.body, { childList: true, subtree: true }); });
  for (const name of [/^My Day$/, /^My Leave$/, /^My Attendance Clock$/]) { await slow.getByRole("link", { name }).first().click().catch(() => {}); await slow.waitForLoadState("networkidle"); await settle(500); }
  ok("the loading state does not replay when moving between screens", (await slow.evaluate(() => window.__boots)) === 0);
  // a fast start: nothing artificial; the page is usable as soon as the server answers
  const t1 = Date.now(); await slow.goto(`${BASE}/`); await slow.getByRole("heading", { level: 1 }).first().waitFor(); const fast = Date.now() - t1;
  ok("a fast start is not delayed on purpose", fast < 3000, `${fast} ms to the My Day heading`);
  await slow.close();
}
await browser.close();
writeFileSync(`${SHOTS}/pwa-update-results.json`, JSON.stringify(results, null, 2));
const f = results.filter((r) => !r.pass); console.log(`${results.length - f.length}/${results.length} passed`); process.exit(f.length ? 1 : 0);
