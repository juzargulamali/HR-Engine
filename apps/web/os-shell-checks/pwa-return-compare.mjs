// Before/after evidence for the post-release usability correction: the same twenty tab switches (hidden, then visible), counted on whichever build BASE_URL points at. LOCAL STACK ONLY.
// Prints what the person SAW (did the full-screen cover or its words appear at any moment, was the page left unusable) and what the page ASKED the server for (page reads, session checks, all requests).
// Usage: BASE_URL=http://127.0.0.1:3000 LABEL=after node os-shell-checks/pwa-return-compare.mjs  (run it against the old build with the same command on its address)
import { chromium, newPage, login, BASE } from "./lib.mjs";
const LABEL = process.env.LABEL ?? "build"; const RETURNS = Number(process.env.RETURNS ?? 20);
const browser = await chromium.launch();
const page = await newPage(browser); await login(page, "emp@e2e.local"); await page.goto(`${BASE}/profile`); await page.waitForLoadState("networkidle"); await new Promise((r) => setTimeout(r, 1500));
await page.locator("#phone").fill("draft"); const c = { session: 0, reads: 0, all: 0 };
page.on("request", (r) => { const u = new URL(r.url()); if (!["document", "fetch", "xhr"].includes(r.resourceType())) return; c.all++; if (u.pathname === "/api/session") c.session++; if (r.method() === "GET" && r.headers().rsc === "1" && !r.headers()["next-router-prefetch"]) c.reads++; });
const vis = (s) => page.evaluate((s) => { Object.defineProperty(document, "visibilityState", { value: s, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, s);
const seen = () => page.evaluate(() => ({ cover: document.documentElement.dataset.sessionCover === "1", words: /Checking your session|Updating this page/.test(document.body.innerText), usable: !!document.querySelector("#phone") && getComputedStyle(document.querySelector("#phone")).visibility !== "hidden" }));
let coverSeen = 0, wordsSeen = 0, unusable = 0, coverMs = 0;
for (let i = 0; i < RETURNS; i++) {
  await vis("hidden"); await vis("visible"); const t0 = Date.now(); let s = await seen();
  while ((s.cover || s.words) && Date.now() - t0 < 8000) { await new Promise((r) => setTimeout(r, 50)); s = await seen(); } // wait for the old build's cover to lift (if it ever appears)
  coverMs += Date.now() - t0;
  if (Date.now() - t0 > 120) coverSeen++; // the page was held beyond a normal frame
  if (!s.usable) unusable++; // still unusable after the wait (the old build can be left covered, waiting for Try again)
}
console.log(JSON.stringify({ label: LABEL, returns: RETURNS, returnsThatHeldThePageMoreThan120ms: coverSeen, returnsLeftUnusable: unusable, totalWaitMs: coverMs, pageReads: c.reads, sessionChecks: c.session, allRequests: c.all }));
await browser.close();
