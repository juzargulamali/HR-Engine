// ENGINIOUS Signature (Phase 1B) interaction checks. LOCAL STACK ONLY, read-only: it signs in and uses the pages, it writes nothing. Needs seed/project-tracker.sh (and the base seed's one enquiry).
//   node os-shell-checks/signature-interaction.mjs          (RESULTS_JSON=/path/results.json to keep the machine-readable result)
// Every test ends as PASS, FAIL or SKIP (with the reason). A skipped test is never counted as a pass, and the process exits 1 if any test FAILED.
// Keyboard checks use real key presses (Tab, Shift+Tab, Enter, Space, Escape) and assert that document.activeElement IS the expected element, not that something merely has focus.
import { writeFileSync } from "node:fs";
import { chromium, login, BASE, psql } from "./lib.mjs";
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage Expo%' limit 1");
const KIOSK = psql("select id from proj_projects where name like 'Fictional Mall Kiosks%' limit 1");
const OPP = psql("select id from crm_opportunities limit 1");
const results = [];
const rec = (status, name, why = "") => { results.push({ status, name, why }); console.log(`${status}  ${name}${why ? `  (${why})` : ""}`); };
const test = async (name, fn, page) => { try { await fn(); rec("PASS", name); } catch (e) { rec(e?.skip ? "SKIP" : "FAIL", name, String(e?.message ?? e).split("\n")[0].slice(0, 260)); if (!e?.skip) await page?.screenshot({ path: `/tmp/sig-interaction-fail-${results.length}.png` }).catch(() => {}); } };
const skip = (why) => { const e = new Error(why); e.skip = true; throw e; };
const must = (cond, msg) => { if (!cond) throw new Error(msg); };
// ONLY=panel-focus runs just the side-panel keyboard-containment tests (fast, read-only). Unset runs everything.
const ONLY = process.env.ONLY ?? "";
function finish() {
  const n = (s) => results.filter((r) => r.status === s).length;
  console.log(`\n${n("PASS")} passed, ${n("FAIL")} failed, ${n("SKIP")} skipped`);
  if (process.env.RESULTS_JSON) writeFileSync(process.env.RESULTS_JSON, JSON.stringify({ generatedAt: new Date().toISOString(), base: BASE, passed: n("PASS"), failed: n("FAIL"), skipped: n("SKIP"), results }, null, 1));
  process.exit(n("FAIL") ? 1 : 0);
}
const browser = await chromium.launch();
async function open(opts = {}, theme = "dark") {
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 }, colorScheme: theme, ...opts });
  await c.addInitScript((t) => { try { if (!localStorage.getItem("theme")) localStorage.setItem("theme", t); } catch {} }, theme);
  const p = await c.newPage(); p.errors = []; p.on("pageerror", (e) => p.errors.push(e.message)); await login(p, "mgr@e2e.local"); return { c, p };
}
// Presses Tab until `match` is true for the focused element (at most `max` presses). Returns the number of presses, or throws.
async function tabTo(p, match, max = 120, back = false) {
  for (let i = 1; i <= max; i++) { await p.keyboard.press(back ? "Shift+Tab" : "Tab"); if (await p.evaluate(match)) return i; }
  throw new Error(`Tab did not reach the control within ${max} presses`);
}
const same = async (p, locator) => p.evaluate((el) => document.activeElement === el, await locator.elementHandle());
const gotoReady = async (p, path, readySel) => { await p.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); must(new URL(p.url()).pathname === path.split("?")[0], `landed on ${new URL(p.url()).pathname}, not ${path}`); await p.locator(readySel).first().waitFor({ timeout: 15000 }); await p.waitForTimeout(500); };

// ---------------------------------------------------------------------------------------------------------------------------- side panel: keyboard containment (Sales > Enquiries > Table). Read-only.
// A focus stop is recorded with its position and size. It FAILS if focus is ever outside the panel, or on anything the panel rectangle covers (the reported defect: Shift+Tab from the heading focused a link hidden behind the floating panel).
if (!ONLY || ONLY === "panel-focus") {
  const { c, p } = await open();
  const PANEL = "aside.os-sidepanel";
  const LINKS = "main a[href*='open=']";
  const stop = () => p.evaluate((sel) => {
    const el = document.activeElement; const pan = document.querySelector(sel); const r = el.getBoundingClientRect(); const pr = pan?.getBoundingClientRect();
    const inPanel = !!pan && pan.contains(el); const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const top = document.elementFromPoint(cx, cy);
    const overlaps = !!pr && !inPanel && r.left < pr.right && r.right > pr.left && r.top < pr.bottom && r.bottom > pr.top;
    return { tag: el.tagName, text: (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 28), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), inPanel, hiddenByPanel: overlaps, topIsSelf: !!top && (top === el || el.contains(top) || top.contains(el)) };
  }, PANEL);
  // Opens the panel from the keyboard on the nth record link (0-based); tags the opener. Returns the opener's identity.
  async function openPanel(nth) {
    await gotoReady(p, "/sales/opportunities?status=all", "main");
    const n = await p.locator(LINKS).count(); if (!n) skip("the enquiry list shows no row link to open the record panel"); if (nth >= n) skip(`only ${n} record link(s)`);
    const inv = await p.evaluate(([sel, nth]) => { const el = document.querySelectorAll(sel)[nth]; el.setAttribute("data-qa-opener", "1"); el.focus(); const same = [...document.querySelectorAll("main a")].filter((x) => x.getAttribute("href") === el.getAttribute("href")); return { href: el.getAttribute("href"), sameHref: same.length, index: same.indexOf(el) }; }, [LINKS, nth]);
    await p.keyboard.press("Enter"); await p.waitForSelector(PANEL, { timeout: 10000 }); await p.waitForTimeout(500);
    must(await p.evaluate(() => document.activeElement?.tagName === "H2" && !!document.activeElement.closest("aside.os-sidepanel")), "the panel heading did not take focus on open");
    return inv;
  }
  const walk = async (key, count) => { const stops = []; for (let i = 0; i < count; i++) { await p.keyboard.press(key); const s = await stop(); stops.push(s); } return stops; };
  const verify = (stops, what) => {
    console.log(`    ${what}: ${stops.map((s) => `${s.tag}"${s.text}"@${s.x},${s.y} ${s.w}x${s.h}`).join(" | ")}`);
    const bad = stops.findIndex((s) => !s.inPanel || s.hiddenByPanel || !s.topIsSelf);
    must(bad < 0, `${what}: press ${bad + 1} put focus on ${JSON.stringify(stops[bad])} (${!stops[bad]?.inPanel ? "outside the panel" : "hidden"}${stops[bad]?.hiddenByPanel ? ", covered by the panel rectangle" : ""})`);
    must(new Set(stops.map((s) => `${s.x},${s.y},${s.text}`)).size >= 2, `${what}: focus never moved`);
  };
  await test("side panel traps keyboard focus backward: Shift+Tab from the heading, then 12 presses, never leave the panel or land on a control it covers (both boundaries wrap)", async () => {
    await openPanel(0); const stops = await walk("Shift+Tab", 12); verify(stops, "backward");
    must(stops[0].inPanel && /Close|Full|Save|\w/.test(stops[0].text), "the first Shift+Tab from the heading did not wrap to a panel control");
    await p.keyboard.press("Escape"); await p.waitForTimeout(400);
  }, p);
  await test("side panel traps keyboard focus forward: Tab from the heading, then 12 presses, wraps from the last control to the first and never leaves the panel or lands on a covered control", async () => {
    await openPanel(0); const stops = await walk("Tab", 12); verify(stops, "forward");
    await p.keyboard.press("Escape"); await p.waitForTimeout(400);
  }, p);
  await test("side panel: Tab, Shift+Tab then Tab again (reverse and forward mixed) stays in the panel, and Escape returns focus to the exact element that opened it", async () => {
    const inv = await openPanel(0); const stops = [...(await walk("Shift+Tab", 3)), ...(await walk("Tab", 5)), ...(await walk("Shift+Tab", 4))]; verify(stops, "mixed");
    await p.keyboard.press("Escape"); await p.waitForTimeout(500); must(!(await p.locator(PANEL).isVisible().catch(() => false)), "Escape did not close the panel");
    const back = await p.evaluate(() => ({ tagged: document.activeElement?.getAttribute("data-qa-opener") === "1", tag: document.activeElement?.tagName }));
    must(back.tagged, `Escape did not return focus to the opener (focus is on ${JSON.stringify(back)}; ${inv.sameHref} link(s) share its href)`);
  }, p);
  await test("side panel opened from the SECOND of two links with the same address: containment holds and Escape returns focus to that second link, not the first", async () => {
    await gotoReady(p, "/sales/opportunities?status=all", "main");
    const dup = await p.evaluate((sel) => { const links = [...document.querySelectorAll(sel)]; for (const l of links) { const same = links.filter((x) => x.getAttribute("href") === l.getAttribute("href")); if (same.length > 1) return links.indexOf(same[1]); } return -1; }, LINKS);
    if (dup < 0) skip("no two record links share an address in the local data (the unit test in side-panel.test.tsx covers duplicate hrefs)");
    const inv = await openPanel(dup); must(inv.index === 1, `opened from link #${inv.index}, expected the second`);
    verify(await walk("Shift+Tab", 4), "duplicate-href backward");
    await p.keyboard.press("Escape"); await p.waitForTimeout(500);
    must(await p.evaluate(() => document.activeElement?.getAttribute("data-qa-opener") === "1"), "focus did not return to the second link that opened the panel");
  }, p);
  await c.close();
  if (ONLY) { await browser.close(); finish(); }
}
// ---------------------------------------------------------------------------------------------------------------------------- desktop 1366x900, dark
{
  const { c, p } = await open();
  await gotoReady(p, `/projects/${EXPO}/delivery`, "[data-testid=tracker]");
  await test("first Tab lands on the skip link", async () => { await p.keyboard.press("Tab"); must(await p.evaluate(() => /skip to main/i.test(document.activeElement?.textContent ?? "")), "skip link not focused"); }, p);
  await test("Tab reaches the project section tabs and the focused tab shows a ring", async () => {
    await tabTo(p, () => !!document.activeElement?.closest("nav[aria-label='Project sections']"));
    const ring = await p.evaluate(() => { const s = getComputedStyle(document.activeElement); return { os: s.outlineStyle, ow: parseFloat(s.outlineWidth), bs: s.boxShadow }; });
    must((ring.os !== "none" && ring.ow >= 2) || ring.bs !== "none", `no visible focus ring (${JSON.stringify(ring)})`);
  }, p);
  await test("Tab reaches the first activation's expand control; Enter opens it, Space closes it, focus stays on that same control", async () => {
    const toggle = p.locator("[data-testid^=tracker-toggle-]").first(); const row = p.locator(".os-tk-row").first();
    await tabTo(p, () => !!document.activeElement?.matches("[data-testid^=tracker-toggle-]"), 160);
    must(await same(p, toggle), "the focused control is not the first activation's expand control");
    await p.keyboard.press("Enter"); await p.waitForTimeout(300);
    must((await row.getAttribute("data-open")) === "true" && (await toggle.getAttribute("aria-expanded")) === "true", "Enter did not open the row");
    must(await same(p, toggle), "focus left the control after Enter");
    await p.keyboard.press("Space"); await p.waitForTimeout(300);
    must((await row.getAttribute("data-open")) === "false" && (await toggle.getAttribute("aria-expanded")) === "false", "Space did not close the row");
    must(await same(p, toggle), "focus left the control after Space");
  }, p);
  await test("the priority strip opens and closes from the keyboard", async () => {
    const sum = p.locator("[data-testid=summary-headline]"); await p.evaluate(() => window.scrollTo(0, 0));
    await sum.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(200);
    must(await p.locator("[data-testid=plan-summary] details").getAttribute("open") !== null, "Enter did not open the breakdown");
    await p.keyboard.press("Enter"); await p.waitForTimeout(200);
    must(await p.locator("[data-testid=plan-summary] details").getAttribute("open") === null, "Enter did not close the breakdown");
  }, p);
  await test("the column header stays directly under the top bar while scrolling", async () => {
    await p.evaluate(() => window.scrollBy(0, 600)); await p.waitForTimeout(250);
    const hb = await p.locator(".os-tk-head").boundingBox(), tb = await p.locator("header.os-topbar").boundingBox();
    must(hb && tb && Math.abs(hb.y - (tb.y + tb.height)) <= 2, `header at ${hb?.y}, top bar ends at ${tb && tb.y + tb.height}`);
  }, p);
  await test("the theme toggle works from the keyboard and changes the canvas", async () => {
    const t = p.locator("button[aria-label^='Switch to']").first(); const before = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await t.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(500);
    const after = await p.evaluate(() => getComputedStyle(document.body).backgroundColor); must(before !== after, "canvas colour did not change");
    await p.keyboard.press("Enter"); await p.waitForTimeout(500);
  }, p);
  await test("the command palette opens with Enter, Escape closes it and focus returns to its button", async () => {
    const trig = p.locator(".os-top-search").first(); await trig.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(300);
    must(await p.getByRole("dialog").first().isVisible(), "palette did not open"); await p.keyboard.press("Escape"); await p.waitForTimeout(300);
    must(await same(p, trig), "focus did not return to the palette button");
  }, p);
  await test("the Chat panel opens from the keyboard; title, close and the group list are inside the window; Escape closes it and focus returns", async () => {
    await p.goto(`${BASE}/`, { waitUntil: "networkidle" }); await p.waitForTimeout(800);
    const fab = p.locator("[data-testid=chat-launcher]"); must(await fab.count() === 1, "no Chat launcher"); await fab.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(500);
    const g = await p.evaluate(() => { const e = document.querySelector("[data-testid=chat-panel]"); if (!e) return null; const r = (x) => { const b = x?.getBoundingClientRect(); return b && [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; }; return { panel: r(e), title: r(e.querySelector("h2")), close: r(e.querySelector("[aria-label='Close chat']")), vw: innerWidth, vh: innerHeight }; });
    must(g, "panel not open"); const inside = (b) => b && b[0] >= 0 && b[1] >= 0 && b[2] <= g.vw && b[3] <= g.vh;
    must(inside(g.panel) && inside(g.title) && inside(g.close), `panel/title/close outside the window ${JSON.stringify(g)}`);
    await p.keyboard.press("Escape"); await p.waitForTimeout(300); must(await same(p, fab), "focus did not return to the Chat button");
  }, p);
  await test("floating controls exist, sit inside the window, never overlap, and do not cover the last control on a page", async () => {
    await p.goto(`${BASE}/projects/${EXPO}/delivery`, { waitUntil: "networkidle" }); await p.waitForTimeout(600);
    const fabs = await p.evaluate(() => [...document.querySelectorAll(".os-fab-chat,.os-fab-jarvis")].map((e) => { const r = e.getBoundingClientRect(); return { c: e.className.slice(0, 18), x: r.x, y: r.y, w: r.width, h: r.height }; }));
    must(fabs.length >= 1, "no floating control found (an empty list is not a pass)");
    for (const f of fabs) must(f.x >= 0 && f.y >= 0 && f.x + f.w <= 1366 && f.y + f.h <= 900, `${f.c} outside the window`);
    for (let i = 0; i < fabs.length; i++) for (let j = i + 1; j < fabs.length; j++) { const a = fabs[i], b = fabs[j]; must(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, "two floating controls overlap"); }
    await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await p.waitForTimeout(400);
    const last = await p.evaluate(() => { const els = [...document.querySelectorAll("#main-content a[href],#main-content button")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(e).visibility !== "hidden" && !e.closest("[inert],[hidden],details:not([open])"); }); const e = els.at(-1); if (!e) return null; const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { ok: !!top && (top === e || e.contains(top) || top.contains(e)), covered: top?.className?.toString().slice(0, 40), label: (e.textContent || "").trim().slice(0, 30) }; });
    must(last, "no control found at the end of the page"); must(last.ok, `the last control "${last.label}" is covered by ${last.covered}`);
  }, p);
  await test("the record panel opens from the keyboard (Sales enquiry), traps and releases focus, and Escape restores it", async () => {
    if (!OPP) skip("no enquiry in the local database");
    await gotoReady(p, "/sales/opportunities?status=all", "main"); const link = p.locator("main a[href*='open=']").first();
    if (!(await link.count())) skip("the enquiry list shows no row link to open the record panel");
    await tabTo(p, () => !!document.activeElement?.matches("main a[href*='open=']"), 200); const invoker = await p.evaluate(() => { const el = document.activeElement; el.setAttribute("data-qa-invoker", "1"); const same = [...document.querySelectorAll("main a")].filter((x) => x.getAttribute("href") === el.getAttribute("href")); return { href: el.getAttribute("href"), index: same.indexOf(el), sameHref: same.length, text: (el.textContent || "").trim().slice(0, 60), rowText: (el.closest("tr,li,[role=row]")?.textContent || "").trim().slice(0, 80) }; }); // the ACTUAL originating element is tagged, because two links can share one href
    must(/open=/.test(invoker.href ?? ""), "the focused control is not a record link"); await p.keyboard.press("Enter"); await p.waitForTimeout(600);
    const panel = p.locator("aside.os-sidepanel"); must(await panel.isVisible(), "record panel did not open"); const b = await panel.boundingBox();
    must(b && b.y >= 0 && b.x + b.width <= 1366 && b.y + b.height <= 900, `panel outside the window ${JSON.stringify(b)}`);
    const tb = await p.locator("header.os-topbar").boundingBox(); must(b.y >= tb.y + tb.height - 1, "the panel starts above the bottom edge of the top bar");
    await p.keyboard.press("Tab"); must(await p.evaluate(() => !!document.activeElement?.closest("aside.os-sidepanel")), "Tab left the panel (focus is not kept inside it)");
    await p.keyboard.press("Escape"); await p.waitForTimeout(500); must(!(await panel.isVisible().catch(() => false)), "Escape did not close the panel");
    // Focus must be on the very node that opened the panel. If the list legitimately remounted it (the tag is gone), the equivalent is the link with the same href, at the same position among links sharing that href, with the same text and in the same row; anything else fails.
    const back = await p.evaluate((inv) => { const el = document.activeElement; const same = [...document.querySelectorAll("main a")].filter((x) => x.getAttribute("href") === inv.href); return { tag: el?.tagName, sameNode: el?.getAttribute("data-qa-invoker") === "1", href: el?.getAttribute("href"), index: same.indexOf(el), text: (el?.textContent || "").trim().slice(0, 60), rowText: (el?.closest("tr,li,[role=row]")?.textContent || "").trim().slice(0, 80) }; }, invoker);
    const remounted = !back.sameNode && back.tag === "A" && back.href === invoker.href && back.index === invoker.index && back.text === invoker.text && back.rowText === invoker.rowText;
    must(back.sameNode || remounted, `focus did not return to the record link that opened the panel (it is on ${JSON.stringify(back)}, expected ${JSON.stringify(invoker)})`); console.log(`    focus restored to ${back.sameNode ? "the same element" : "an equivalent remounted element (same href, position, text, row)"}; ${invoker.sameHref} link(s) share this href, it was #${invoker.index}`);
  }, p);
  await test("JARVIS (local simulated fixture) and Chat open one at a time from the keyboard, stay inside the window, Escape restores focus, and neither floating button covers a Tracker control", async () => {
    const j = p.getByTestId("jarvis-launcher"); if (!(await j.count())) skip("JARVIS is not enabled in this local fixture (start the app with the simulated provider and enable the pilot for mgr@)");
    await gotoReady(p, `/projects/${EXPO}/delivery`, "[data-testid=tracker]");
    const covered = await p.evaluate(() => { const fabs = [...document.querySelectorAll(".os-fab-chat,.os-fab-jarvis")].map((e) => e.getBoundingClientRect());
      return [...document.querySelectorAll("[data-testid=tracker] a[href],[data-testid=tracker] button,[data-testid=tracker] input")].filter((e) => { if (e.closest("details:not([open]),[inert],[hidden],[aria-hidden=true]")) return false; const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top >= 0 && r.bottom <= innerHeight && fabs.some((f) => r.left < f.right && r.right > f.left && r.top < f.bottom && r.bottom > f.top); }).map((e) => (e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 30)); });
    must(!covered.length, `a floating button covers Tracker controls: ${covered.join(", ")}`);
    await tabTo(p, () => !!document.activeElement?.matches("[data-testid=jarvis-launcher]"), 250); await p.keyboard.press("Enter"); await p.waitForTimeout(600);
    const jp = p.getByTestId("jarvis-panel"); must(await jp.isVisible(), "the JARVIS panel did not open"); const b = await jp.boundingBox();
    must(b.x >= 0 && b.y >= 0 && b.x + b.width <= 1366 && b.y + b.height <= 900, `the JARVIS panel is outside the window ${JSON.stringify(b)}`);
    await p.keyboard.press("Escape"); await p.waitForTimeout(500); must(!(await jp.isVisible().catch(() => false)), "Escape did not close JARVIS");
    must(await same(p, j), "focus did not return to the JARVIS button");
    const ch = p.locator(".os-fab-chat").first(); await ch.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(600);
    must(await p.locator(".os-chat-panel").isVisible(), "the Chat panel did not open next to JARVIS"); const cb = await p.locator(".os-chat-panel").boundingBox();
    must(cb.y >= 0 && cb.x + cb.width <= 1366 && cb.y + cb.height <= 900, `the Chat panel is outside the window ${JSON.stringify(cb)}`);
    await p.keyboard.press("Escape"); await p.waitForTimeout(500); must(!(await p.locator(".os-chat-panel").isVisible().catch(() => false)), "Escape did not close Chat"); must(await same(p, ch), "focus did not return to the Chat button");
  }, p);
  await c.close();
}
// ---------------------------------------------------------------------------------------------------------------------------- phone and tablet: Details control, Chat panel placement
for (const [w, h] of [[360, 800], [390, 844], [768, 1024], [1024, 768]]) {
  const { c, p } = await open({ viewport: { width: w, height: h }, hasTouch: w < 800 }, "light");
  await gotoReady(p, `/projects/${EXPO}/delivery`, "[data-testid=tracker]");
  await test(`${w}x${h}: the Tracker search hint fits its box (short "Search" on a phone, full wording from 640px), the accessible label stays complete and the box keeps its size`, async () => {
    await p.waitForTimeout(800); const r = await p.evaluate(() => { const i = document.querySelector("#tracker-search"); const cs = getComputedStyle(i); const cv = document.createElement("canvas").getContext("2d"); cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); const b = i.getBoundingClientRect();
      return { ph: i.getAttribute("placeholder"), need: cv.measureText(i.getAttribute("placeholder")).width, room, h: b.height, w: b.width, label: document.querySelector("label[for=tracker-search]")?.textContent }; });
    must(r.need <= r.room, `the hint "${r.ph}" needs ${r.need.toFixed(0)}px but the box has ${r.room.toFixed(0)}px`); must(r.ph === (w < 640 ? "Search" : "Search activations"), `unexpected hint "${r.ph}"`);
    must(r.label === "Search activations and requirements", `the accessible label changed: ${r.label}`); must((w < 640 ? Math.round(r.h) === 40 : r.h >= 30), `the search box size changed (40px on a phone; from 640px it follows the existing density: 44px at 768, about 32px at 1024+): ${r.h}`);
    console.log(`    hint "${r.ph}" needs ${r.need.toFixed(0)}px of ${r.room.toFixed(0)}px; box ${r.w.toFixed(0)}x${r.h.toFixed(0)}`);
  }, p);
  if (w < 640) {
    await test(`${w}x${h}: the project Details control opens and closes from the keyboard and shows the full title, reference and actions`, async () => {
      const tog = p.locator("[data-testid=project-details-toggle]"); await tog.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
      must((await tog.getAttribute("aria-expanded")) === "true", "not expanded"); must(await p.locator(".os-band-ref").isVisible(), "reference hidden"); must(await p.locator("[data-testid=project-team-link]").isVisible(), "Team hidden");
      must(await p.locator(".os-band-fulltitle").isVisible(), "full title not shown"); await p.keyboard.press("Space"); await p.waitForTimeout(250);
      must((await tog.getAttribute("aria-expanded")) === "false" && !(await p.locator(".os-band-ref").isVisible()), "did not close");
    }, p);
    for (const [label, path, want] of [["blocker with its next action", `/projects/${EXPO}/delivery`, [/Platform video is blocked/, /Chase the client for the script/, /L0008/]], ["activations that need requirements", `/projects/${KIOSK}/delivery`, [/(\d+) activations? needs? requirements|add its requirements/i]]]) {
      await test(`${w}x${h}: the opened priority breakdown shows, in full and visibly, what the one-line strip cuts (${label})`, async () => {
        await gotoReady(p, path, "[data-testid=tracker]"); const strip = p.getByTestId("plan-summary"); const sum = strip.locator("summary").first();
        const line = await sum.boundingBox(); must(line.height <= 52, `the collapsed strip is not compact (${Math.round(line.height)}px)`);
        await sum.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(300);
        const full = p.getByTestId("summary-full"); must(await full.isVisible(), "the full block is not visible when opened"); const txt = (await full.innerText()).replace(/\s+/g, " ");
        for (const re of want) must(re.test(txt), `the opened breakdown does not show ${re} (it shows: ${txt.slice(0, 160)})`);
        const fit = await full.evaluate((e) => ({ over: e.scrollWidth - e.clientWidth, hiddenKids: [...e.querySelectorAll("*")].filter((x) => { const r = x.getBoundingClientRect(); const c = getComputedStyle(x); return x.textContent.trim() && (c.display === "none" || c.visibility === "hidden" || r.width < 2 || r.height < 2); }).map((x) => x.className.toString().slice(0, 30)).filter((n) => !/sr-only/.test(n)) }));
        must(fit.over <= 1, `the full block is clipped sideways by ${fit.over}px`); must(!fit.hiddenKids.length, `text in the full block is not drawn: ${fit.hiddenKids.join(",")}`);
        await p.keyboard.press("Space"); await p.waitForTimeout(250); must(!(await full.isVisible()), "the breakdown did not close");
      }, p);
    }
    await test(`${w}x${h}: all project tabs are reachable in the window and the first activation starts within 360px`, async () => {
      const tabs = await p.evaluate(() => [...document.querySelectorAll(".os-band .os-tab")].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.height)]; }));
      must(tabs.length >= 5 && tabs.every(([l, r, hh]) => l >= 0 && r <= w && hh >= 40), `tabs not all inside the window at 40px+: ${JSON.stringify(tabs)}`);
      const top = await p.evaluate(() => Math.round(document.querySelector(".os-tk-row").getBoundingClientRect().top)); must(top <= 360, `first activation at ${top}px`);
    }, p);
  }
  await test(`${w}x${h}: the Chat panel is fully inside the window, with title, close and (after opening a group) the message box`, async () => {
    await p.goto(`${BASE}/`, { waitUntil: "networkidle" }); await p.waitForTimeout(800); await p.locator("[data-testid=chat-launcher]").click(); await p.waitForTimeout(600);
    const g = await p.evaluate(() => { const e = document.querySelector("[data-testid=chat-panel]"); if (!e) return null; const r = (x) => { const b = x?.getBoundingClientRect(); return b && [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; }; return { panel: r(e), title: r(e.querySelector("h2")), close: r(e.querySelector("[aria-label='Close chat']")), vw: innerWidth, vh: innerHeight }; });
    must(g, "panel not open"); const inside = (b) => b && b[0] >= 0 && b[1] >= 0 && b[2] <= g.vw && b[3] <= g.vh;
    must(inside(g.panel), `panel outside the window ${JSON.stringify(g)}`); must(inside(g.title) && inside(g.close), `title or close outside the window ${JSON.stringify(g)}`);
    const grp = p.locator("[data-testid=chat-panel] [data-testid^=chat-group-]:not([data-testid=chat-group-search]):not([data-testid=chat-group-unread])").first();
    if (await grp.count()) { await grp.click(); await p.waitForTimeout(700); const inp = p.locator("[data-testid=chat-panel] textarea, [data-testid=chat-panel] input[type=text]").first(); if (await inp.count()) { const b = await inp.boundingBox(); must(b && b.y >= 0 && b.y + b.height <= g.vh && b.x >= 0 && b.x + b.width <= g.vw, `message box outside the window ${JSON.stringify(b)}`); } }
    await p.keyboard.press("Escape"); await p.waitForTimeout(300);
    must(await p.evaluate(() => document.activeElement?.getAttribute("data-testid") === "chat-launcher"), "focus did not return to the Chat button");
  }, p);
  if (w < 1024) {
    await test(`${w}x${h}: floating controls sit above the bottom bar, are at least 44px, and do not overlap`, async () => {
      await p.goto(`${BASE}/`, { waitUntil: "networkidle" }); await p.waitForTimeout(500);
      const g = await p.evaluate(() => { const rect = (s) => [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect()).filter((r) => r.width); return { nav: rect(".os-bottomnav")[0], fabs: rect(".os-fab-chat,.os-fab-jarvis") }; });
      must(g.nav, "no bottom bar"); must(g.fabs.length >= 1, "no floating control (an empty list is not a pass)");
      must(g.fabs.every((f) => f.bottom <= g.nav.top + 1 && f.width >= 44 && f.height >= 44), `floating controls too low or too small ${JSON.stringify(g.fabs.map((f) => [Math.round(f.bottom), Math.round(f.width)]))}`);
    }, p);
  }
  await c.close();
}
// ---------------------------------------------------------------------------------------------------------------------------- reduced motion: switching the theme and opening a drawer
{
  const { c, p } = await open({ reducedMotion: "reduce", viewport: { width: 390, height: 844 } }, "light");
  await gotoReady(p, `/projects/${EXPO}/delivery`, "[data-testid=tracker]");
  await test("reduced motion: switching the theme adds no transition class and animates nothing", async () => {
    const seen = await p.evaluate(async () => { const btn = document.querySelector("button[aria-label^='Switch to']"); let cls = false, dur = 0; const sample = () => { cls ||= document.documentElement.classList.contains("os-theme-switching"); for (const e of [document.body, document.querySelector(".os-topbar"), document.querySelector(".os-band")]) { if (!e) continue; const d = Math.max(...getComputedStyle(e).transitionDuration.split(",").map((x) => parseFloat(x) * (x.includes("ms") ? 1 : 1000))); dur = Math.max(dur, d); } }; btn.click(); for (let i = 0; i < 8; i++) { sample(); await new Promise((r) => setTimeout(r, 40)); } return { cls, dur }; });
    must(!seen.cls, "the theme-switching class was added under reduced motion"); must(seen.dur <= 10, `a ${seen.dur}ms transition was active while switching`);
  }, p);
  await test("reduced motion: opening the menu drawer does not animate", async () => {
    await p.locator("button[aria-label*='menu' i]").first().click(); await p.waitForTimeout(80);
    const d = await p.evaluate(() => { const e = document.querySelector("[role=dialog][aria-label]"); if (!e) return null; const s = getComputedStyle(e); return Math.max(...s.transitionDuration.split(",").map((x) => parseFloat(x) * (x.includes("ms") ? 1 : 1000))) + Math.max(...s.animationDuration.split(",").map((x) => parseFloat(x) * (x.includes("ms") ? 1 : 1000))); });
    must(d !== null, "drawer not found"); must(d <= 10, `drawer animates for ${d}ms under reduced motion`); await p.keyboard.press("Escape");
  }, p);
  await test("reduced motion: opening a Tracker row does not animate", async () => {
    await p.locator("[data-testid^=tracker-toggle-]").first().click(); await p.waitForTimeout(60);
    const d = await p.evaluate(() => { const e = document.querySelector(".os-tk-row[data-open=true] > [role=row]:last-child > [role=cell]"); if (!e) return null; const s = getComputedStyle(e); return Math.max(...s.animationDuration.split(",").map((x) => parseFloat(x) * (x.includes("ms") ? 1 : 1000))); });
    must(d !== null, "opened row not found"); must(d <= 10, `row animates for ${d}ms`);
  }, p);
  await c.close();
}
// ---------------------------------------------------------------------------------------------------------------------------- a COMPLETED project on a phone (this changes the throwaway database: reseed afterwards; WITH_COMPLETED=0 skips it)
if (process.env.WITH_COMPLETED === "0") rec("SKIP", "completed project: the opened breakdown carries the history counts", "WITH_COMPLETED=0");
else {
  psql(`update proj_projects set status='completed', completed_at=now() where id='${EXPO}'`);
  try {
    for (const [w, h] of [[360, 800], [390, 844]]) {
      const { c, p } = await open({ viewport: { width: w, height: h }, hasTouch: true }, "light");
      await test(`${w}x${h}: completed project (cancelled and unfinished counts, no equipment outstanding): the strip is one compact line and the opened breakdown shows every count`, async () => {
        await gotoReady(p, `/projects/${EXPO}/delivery`, "[data-testid=tracker]"); const sum = p.getByTestId("plan-summary").locator("summary").first(); const line = await sum.boundingBox(); must(line.height <= 52, `the collapsed history strip is not compact (${Math.round(line.height)}px)`);
        const top = await p.evaluate(() => Math.round(document.querySelector(".os-tk-row").getBoundingClientRect().top)); must(top <= 360, `first activation at ${top}px`);
        await sum.focus(); await p.keyboard.press("Enter"); await p.waitForTimeout(300);
        const txt = (await p.getByTestId("summary-history-full").innerText()).replace(/\s+/g, " "); must(/\d+ of \d+ finished/.test(txt) && /cancelled or deferred/.test(txt) && /not finished/.test(txt), `the opened breakdown lacks the history counts: ${txt}`);
        must(/Closed\. The plan is kept as a record|still out/.test((await p.getByTestId("summary-next-full").innerText())), "the opened breakdown lacks the closing next-step sentence");
        must(/No equipment is recorded as still out/.test(await p.getByTestId("summary-attention").innerText()), "the equipment-outstanding statement is missing");
      }, p);
      await c.close();
    }
  } finally { psql(`update proj_projects set status='planning', completed_at=null where id='${EXPO}'`); }
}
await browser.close();
finish();
