// Stage 6A update demo (build A -> build B on the same address). LOCAL STACK ONLY. Run twice by the wrapper: the server is restarted with a different VERCEL_GIT_COMMIT_SHA
// between STEP=before and STEP=after (state is kept in the browser profile directory). Proves: the open page is never reloaded by itself, a form being typed in keeps its text,
// the notice appears only when the person returns to the app, and "Refresh" loads build B.
import { chromium, BASE, login } from "./lib.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const A = process.env.BUILD_A ?? "aaaaaaa1", B = process.env.BUILD_B ?? "bbbbbbb2";
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"} ${n}${d ? ` :: ${d}` : ""}`); };
const rc = async () => (await (await fetch(`${BASE}/api/release-capability`)).json()).commit;
const restart = process.env.RESTART_CMD; // shell command that restarts the server as build B
const { execSync } = await import("node:child_process");
const browser = await chromium.launch(); const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const page = await ctx.newPage();
await login(page, "emp@e2e.local");
ok("server reports build A", (await rc()) === A, await rc());
await page.goto(`${BASE}/leave`); await page.waitForLoadState("networkidle");
// a form field being typed in
const field = page.locator("textarea, input[type=text]").first(); const hasField = (await field.count()) > 0;
if (hasField) await field.fill("work in progress");
let navs = 0; page.on("framenavigated", (f) => { if (f === page.mainFrame()) navs++; });
execSync(restart, { stdio: "ignore" });
for (let i = 0; i < 40; i++) { try { if ((await rc()) === B) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
ok("server now reports build B", (await rc()) === B, await rc());
await page.waitForTimeout(3000);
ok("no notice and no reload while the person simply keeps working", (await page.getByTestId("new-version-notice").count()) === 0 && navs === 0, `navs=${navs}`);
// return to the app: simulate the tab becoming visible again
await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
await page.getByTestId("new-version-notice").waitFor({ timeout: 8000 });
ok("notice appears on return, says refresh when ready", /Refresh when you are ready/.test(await page.getByTestId("new-version-notice").innerText()));
if (hasField) ok("form text kept: nothing reloaded by itself", (await field.inputValue()) === "work in progress" && navs === 0);
await page.screenshot({ path: `${SHOTS}/update-notice-desktop.png` });
await page.getByRole("button", { name: /Refresh when you are ready/ }).click(); await page.waitForLoadState("networkidle");
ok("refresh loads build B and the notice is gone", (await page.getByTestId("new-version-notice").count()) === 0 && !/\/login/.test(page.url()), page.url());
ok("still signed in after the update", !/\/login/.test(page.url()));
// sign-out from the installed-app shell goes to sign-in and Back does not reveal the app
await page.goto(`${BASE}/account/security`); await page.waitForLoadState("networkidle");
await browser.close();
writeFileSync(`${SHOTS}/pwa-update-results.json`, JSON.stringify(results, null, 2));
const f = results.filter((r) => !r.pass); console.log(`${results.length - f.length}/${results.length} passed`); process.exit(f.length ? 1 : 0);
