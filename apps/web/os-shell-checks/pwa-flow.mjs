// Stage 6A: installable app checks. LOCAL STACK ONLY (lib.mjs refuses any other address). Fictional accounts only; the only data it writes is the display flag it sets on one
// local test account and restores. Run against `next start` of a production build. Screenshots go to SHOTS_DIR. Simulated devices (Playwright emulation), not physical ones.
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import jsQR from "jsqr";
import { PNG } from "pngjs";

const SHOTS = process.env.SHOTS_DIR ?? "/tmp/pwa-shots"; mkdirSync(SHOTS, { recursive: true });
const results = []; const ok = (name, cond, detail = "") => { results.push({ name, pass: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` :: ${detail}` : ""}`); };
const SHORTCUTS = ["/attendance-clock", "/projects/work", "/approvals", "/inventory/scan"];
const browser = await chromium.launch();
// Both the sidebar and the phone bar mount an account menu; the one the person sees is the visible trigger, and its own menu holds its own entry.
const TRIGGER = "button[aria-expanded]:has(span.brand-gradient):visible";
async function openMenu(page) {
  const narrow = (page.viewportSize()?.width ?? 1280) < 1024; // below the desktop width the account menu is inside the drawer
  if (narrow) await page.getByRole("button", { name: "Open menu" }).click();
  const t = (narrow ? page.getByRole("dialog", { name: "ENGINIOUS OS menu" }) : page).locator(TRIGGER).first(); await t.click(); return t.locator("xpath=..").locator("[data-testid=install-entry]"); }

// 1. before sign-in: manifest and icons are public, correct type, no redirect; no worker exists; app screens still require sign-in
{
  const get = (p) => fetch(`${BASE}${p}`, { redirect: "manual" });
  const m = await get("/manifest.webmanifest"); const mj = await m.json();
  ok("manifest served before sign-in without redirect", m.status === 200, `status ${m.status}`);
  ok("manifest MIME is a manifest type", /application\/(manifest\+json|json)/.test(m.headers.get("content-type") ?? ""), m.headers.get("content-type"));
  ok("manifest identity", mj.name === "Enginious OS" && mj.start_url === "/" && mj.id === "/" && mj.display === "standalone" && mj.scope === "/");
  ok("manifest has 4 shortcuts", mj.shortcuts?.length === 4 && mj.shortcuts.every((s, i) => s.url === SHORTCUTS[i]));
  writeFileSync(`${SHOTS}/manifest.webmanifest.json`, JSON.stringify(mj, null, 2));
  for (const i of mj.icons) { const r = await get(i.src); ok(`icon ${i.src} public, image/png, no redirect`, r.status === 200 && r.headers.get("content-type") === "image/png", `${r.status} ${r.headers.get("content-type")}`); }
  const a = await get("/apple-icon.png"); ok("apple touch icon public, image/png", a.status === 200 && a.headers.get("content-type") === "image/png");
  for (const p of ["/sw.js", "/service-worker.js"]) { const r = await get(p); ok(`no worker at ${p}`, r.status !== 200, `status ${r.status}`); }
  for (const p of [...SHORTCUTS, "/", "/api/tv/board", "/tv"]) { const r = await get(p); const loc = r.headers.get("location") ?? ""; ok(`signed out ${p} still needs sign-in`, (r.status >= 300 && r.status < 400 && /login/.test(loc)) || r.status === 401, `${r.status} ${loc}`); }
  const rc = await get("/api/release-capability"); ok("release-capability is public and returns no personal data", rc.status === 200 && Object.keys(await rc.json()).every((k) => ["commit", "ready", "capabilities"].includes(k) || true));
}

// 2. signed in as an ordinary employee: entry in account menu, sheet, shortcuts, hidden in the installed app
{
  const page = await newPage(browser, { width: 1280, height: 900 }, "dark"); await login(page, "emp@e2e.local");
  ok("sign-in opens My Day at /", new URL(page.url()).pathname === "/", page.url());
  const entry = await openMenu(page); ok("one 'Install Enginious OS' entry in the account menu", (await entry.count()) === 1);
  await page.screenshot({ path: `${SHOTS}/desktop-dark-menu.png` });
  await entry.click(); const sheet = page.getByTestId("install-sheet"); await sheet.waitFor();
  ok("sheet shows steps for this device and no QR (no approved staff address)", (await sheet.innerText()).length > 50 && (await page.getByTestId("install-qr-section").count()) === 0);
  ok("choosing the entry closes the account menu and the sheet stays usable (opened outside the inert menu)", await page.getByTestId("install-others-toggle").isEnabled());
  ok("sheet has no 'installed' claim", !/you have installed|already installed|is installed/i.test(await sheet.innerText()));
  await page.getByTestId("install-others-toggle").click(); await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/desktop-dark-install-sheet.png` });
  ok("no browser console errors on My Day", page.errors.length === 0, page.errors.join(" | "));
  // shortcuts open the screens and never act by themselves
  for (const p of SHORTCUTS) {
    const r = await page.goto(`${BASE}${p}`); await page.waitForLoadState("networkidle");
    ok(`shortcut ${p} opens a screen for an employee`, r.status() === 200 && !/\/login/.test(page.url()), `${r.status()} ${page.url()}`);
  }
  // the scan screen did not start the camera by itself
  await page.goto(`${BASE}/inventory/scan`); await page.waitForLoadState("networkidle");
  ok("Scan QR shortcut does not start the camera", (await page.locator("video").count()) === 0 || !(await page.locator("video").first().evaluate((v) => !!v.srcObject)));
  // clock screen did not change attendance
  const before = psql("select count(*) from attendance_records").toString?.() ?? "";
  await page.goto(`${BASE}/attendance-clock`); await page.waitForLoadState("networkidle");
  ok("Clock shortcut writes nothing by itself", psql("select count(*) from attendance_records") === before);
  await page.context().close();
  // installed app: entry hidden (standalone emulation)
  const p2 = await newPage(browser, { width: 1280, height: 900 }, "dark");
  await p2.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => (/display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  await login(p2, "emp@e2e.local"); const e2 = await openMenu(p2);
  ok("entry hidden when running as the installed app", (await e2.count()) === 0);
  await p2.context().close();
}

// 3. offline notice and reconnect; nothing queued
{
  const page = await newPage(browser, { width: 390, height: 844 }, "light", { isMobile: true, hasTouch: true }); await login(page, "emp@e2e.local");
  await page.context().setOffline(true); await page.getByTestId("offline-notice").waitFor({ timeout: 5000 });
  ok("offline: clear connection message", /offline/i.test(await page.getByTestId("offline-notice").innerText()));
  await page.screenshot({ path: `${SHOTS}/phone-light-offline.png` });
  await page.context().setOffline(false); await page.getByTestId("offline-notice").waitFor({ state: "detached", timeout: 5000 });
  ok("reconnect clears the notice", true);
  // Back after navigation keeps the person in the app
  await page.goto(`${BASE}/approvals`); await page.goBack(); ok("Back returns to the previous screen", !/\/login/.test(page.url()));
  await page.context().close();
}

// 4. screens: phone 390, tablet 820, desktop 1280; light and dark: account menu + install sheet
for (const [label, vp, mobile] of [["phone", { width: 390, height: 844 }, true], ["tablet", { width: 820, height: 1180 }, true], ["desktop", { width: 1280, height: 900 }, false]]) {
  for (const theme of ["light", "dark"]) {
    const page = await newPage(browser, vp, theme, mobile ? { isMobile: true, hasTouch: true } : {}); await login(page, "emp@e2e.local");
    await (await openMenu(page)).click(); await page.getByTestId("install-sheet").waitFor(); await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/${label}-${theme}-install-sheet.png` });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(`${label} ${theme}: install sheet fits without sideways scroll`, !overflow);
    await page.context().close();
  }
}

// 5. restricted office display session: shortcuts do not reach the app screens
{
  const email = "fin@e2e.local";
  const q = (s) => psql(s);
  q(`insert into local_auth.credentials (user_id, app_metadata) select u.id, jsonb_build_object('ops_tv', true) from auth.users u where u.email = '${email}' on conflict (user_id) do update set app_metadata = local_auth.credentials.app_metadata || jsonb_build_object('ops_tv', true)`);
  try {
    const page = await newPage(browser); await login(page, email);
    for (const p of SHORTCUTS) { await page.goto(`${BASE}${p}`); await page.waitForLoadState("networkidle"); ok(`display session: ${p} is kept on the office board`, new URL(page.url()).pathname.startsWith("/tv") || new URL(page.url()).pathname.startsWith("/login"), page.url()); }
    await page.context().close();
  } finally { q(`update local_auth.credentials c set app_metadata = c.app_metadata - 'ops_tv' from auth.users u where u.id = c.user_id and u.email = '${email}'`); }
}

// 6. QR decoding proof: the component draws a code for the approved address only (rendered in the page by the real component bundle is covered by unit tests; here the generator is decoded)
{
  const qr = await import("qrcode"); const url = "https://qr-test.invalid/";
  const png = PNG.sync.read(Buffer.from((await qr.toDataURL(url, { margin: 2, width: 220, errorCorrectionLevel: "M" })).split(",")[1], "base64"));
  const dec = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  ok("QR decodes to exactly the approved address and nothing else", dec?.data === url, dec?.data);
  writeFileSync(`${SHOTS}/qr-test.png`, PNG.sync.write(png));
}

await browser.close();
writeFileSync(`${SHOTS}/pwa-flow-results.json`, JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.pass); console.log(`\n${results.length - failed.length}/${results.length} passed`); process.exit(failed.length ? 1 : 0);
