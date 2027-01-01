// My Day keyboard order check (WCAG 2.4.3 Focus Order, 2.4.11 Focus Not Obscured). LOCAL STACK ONLY, read-only: signs in, presses Tab and Shift+Tab through "/", records every stop, writes nothing to the database.
//   BASE=http://localhost:3000 OUT=/tmp/my-day-focus USERS=mgr,emp,ceo VIEWPORTS=390x844,768x1024,1363x936 node os-shell-checks/my-day-focus-order.mjs
// For each user and viewport it records each stop (label, card, region, rect in the window and in the page, visible, covered by a fixed element at its centre, and again after scrollIntoView) and asserts:
//   1. every card's stops are contiguous (the order never leaves a card and comes back);
//   2. inside a card the page position never goes back up (6px tolerance; a step left to right on the same row is fine);
//   3. below xl (one column) the cards follow each other top to bottom; a card beside another (the pipeline and health pair at tablet width) is read left to right;
//   4. at xl (two columns) each block between full-width cards (hero, counts, People & HR) is read down one column and then the other, each top to bottom;
//   5. Shift+Tab walks the same stops in exact reverse;
//   6. no stop inside the page content is hidden under a fixed element (top bar, bottom bar, launchers) when it takes focus (the browser's own scroll) -- STRICT_FOCUS=0 downgrades this to a warning -- and none after scrollIntoView({block:"center"}).
// Exit code 1 on any failed assertion. A user that cannot sign in or a page that fails to load is a failure, never a pass.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(new URL("../../../packages/e2e-tests/package.json", import.meta.url));
const playwright = require("@playwright/test");
const SYSTEM_CHROMIUM = process.env.CHROMIUM_PATH ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const BASE = (process.env.BASE ?? process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error(`refusing to run against ${BASE}: local stack only`);
const OUT = process.env.OUT ?? "/tmp/my-day-focus";
const PASSWORD = "local-stack-password";
const USERS = (process.env.USERS ?? "mgr,emp,ceo").split(",");
const VIEWPORTS = (process.env.VIEWPORTS ?? "390x844,768x1024,1363x936").split(",").map((s) => s.split("x").map(Number));
const STRICT_FOCUS = process.env.STRICT_FOCUS !== "0";
const XL = 1280;
mkdirSync(OUT, { recursive: true });

async function login(page, email) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).first().fill(PASSWORD);
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
}

// Runs in the page: describes the focused element and what is on top of it.
const describeFocus = () => {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const label = (el.getAttribute("aria-label") || el.innerText || el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("name") || el.tagName).replace(/\s+/g, " ").trim().slice(0, 48);
  const root = document.querySelector(".os-myday");
  const inContent = !!root && root.contains(el);
  // a link that wraps over several lines is tested at the middle of its first line box, not at the middle of its bounding box
  const r = el.getBoundingClientRect(), fr = el.getClientRects()[0] ?? r;
  const cx = Math.min(Math.max(fr.left + fr.width / 2, 0), innerWidth - 1), cy = Math.min(Math.max(fr.top + fr.height / 2, 0), innerHeight - 1);
  const onScreen = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  const hit = (x, y) => { const h = document.elementFromPoint(x, y); return !!h && (h === el || el.contains(h)); };
  const free = onScreen && hit(cx, cy);
  const cls = (n) => String(n.getAttribute("class") || "").split(/\s+/)[0] || "";
  let coveredBy = null, coveredByFixed = false;
  if (onScreen && !free) {
    const h = document.elementFromPoint(cx, cy);
    coveredBy = h ? `${h.tagName.toLowerCase()}${h.getAttribute("aria-label") ? `[${h.getAttribute("aria-label")}]` : ""}.${cls(h)}` : "nothing";
    for (let n = h; n && n !== document.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === "fixed" || p === "sticky") { coveredByFixed = true; coveredBy += ` (inside ${p} ${n.tagName.toLowerCase()}.${cls(n)})`; break; } }
  }
  // the card: the nearest section / labelled list inside My Day; the region: where the cards are placed
  let card = null, cardEl = null;
  if (inContent) {
    for (let n = el; n && n !== root; n = n.parentElement) if (n.matches('.os-card, .os-hero, section, ul[aria-label], [class*="rounded-lg"][class*="border"]')) cardEl = n;
    card = cardEl ? (cardEl.getAttribute("aria-label") || cardEl.querySelector("h1,h2,h3")?.textContent || cardEl.innerText || cardEl.tagName).replace(/\s+/g, " ").trim().slice(0, 40) : "(page)";
  }
  let region = null;
  if (cardEl && root) {
    const cr = cardEl.getBoundingClientRect(), rr = root.getBoundingClientRect();
    const attr = cardEl.closest("[data-myday-region]")?.getAttribute("data-myday-region");
    region = cr.width >= rr.width * 0.9 ? "F" : cr.left >= rr.left + rr.width * 0.45 ? "R" : "L";
    if (innerWidth < 1280) region = "C";
    if (attr && region !== "C" && region !== "F") region = attr === "work" ? "R" : attr === "now" ? "L" : region;
  }
  const sy = scrollY;
  return { label, tag: el.tagName.toLowerCase(), inContent, card, region, rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, pageY: Math.round(r.top + sy), pageX: Math.round(r.left + scrollX), onScreen, covered: onScreen && !free, coveredByFixed, coveredBy };
};

async function walk(page, key) {
  const stops = [];
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  let prev = null;
  for (let i = 0; i < 300; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(120); // longer than the 60ms an info popover takes to close after focus leaves its button
    const d = await page.evaluate(describeFocus);
    if (!d) break; // focus left the document (wrapped round to the browser)
    const sig = `${d.label}|${d.rect.x}|${d.pageY}`;
    if (sig === prev) break;
    prev = sig;
    // the same stop after scrollIntoView, for the "hidden under a fixed element" assertion
    const after = await page.evaluate(async () => { const el = document.activeElement; el.scrollIntoView({ block: "center", inline: "nearest" }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // an open popover follows its button on the next frame
      const fr = el.getClientRects()[0] ?? el.getBoundingClientRect(); const cx = Math.min(Math.max(fr.left + fr.width / 2, 0), innerWidth - 1), cy = Math.min(Math.max(fr.top + fr.height / 2, 0), innerHeight - 1); const h = document.elementFromPoint(cx, cy); const ok = !!h && (h === el || el.contains(h)); return { covered: !ok, by: ok || !h ? null : `${h.tagName.toLowerCase()}.${String(h.getAttribute("class") || "").split(/\s+/)[0]}` }; });
    stops.push({ i, ...d, coveredAfterScroll: after.covered, coveredAfterBy: after.by });
    // put the scroll back to where the browser had it, so the next Tab starts from natural behaviour
    await page.evaluate((y) => window.scrollTo(0, y), d.pageY - d.rect.y);
  }
  const forward = stops.map((s) => s.label);
  // Shift+Tab from the end: the same stops in reverse
  const back = [];
  await page.keyboard.press("Shift+Tab");
  for (let i = 0; i < stops.length; i++) {
    const d = await page.evaluate(describeFocus);
    if (!d) break;
    back.push(d.label);
    await page.keyboard.press("Shift+Tab");
    await page.waitForTimeout(25);
  }
  return { stops, forward, back };
}

function assertOrder(stops, width) {
  const fails = [], notes = [];
  const content = stops.filter((s) => s.inContent);
  const xl = width >= XL;
  // 1. cards are contiguous
  const seen = new Set(); let cur = null;
  for (const s of content) { if (s.card !== cur) { if (seen.has(s.card)) fails.push(`card "${s.card}" is left and re-entered at stop ${s.i} "${s.label}"`); seen.add(s.card); cur = s.card; } }
  // 2. inside a card, never back up the page (unless it steps right on the same row)
  for (let k = 1; k < content.length; k++) {
    const a = content[k - 1], b = content[k];
    if (a.card !== b.card) continue;
    const sameRow = b.pageX > a.pageX + 4 && b.pageY < a.pageY + a.rect.h && b.pageY + b.rect.h > a.pageY;
    if (b.pageY < a.pageY - 6 && !sameRow) fails.push(`inside "${a.card}": "${b.label}" (y ${b.pageY}) comes after "${a.label}" (y ${a.pageY}) but is higher up`);
  }
  // 3 and 4. between cards
  const cards = []; for (const s of content) { const last = cards[cards.length - 1]; if (!last || last.card !== s.card) cards.push({ card: s.card, region: s.region, pageY: s.pageY, pageX: s.pageX, first: s }); }
  if (!xl) {
    for (let k = 1; k < cards.length; k++) {
      const a = cards[k - 1], b = cards[k];
      const sideBySide = Math.abs(b.pageY - a.pageY) <= 8 && b.pageX > a.pageX;
      if (b.pageY < a.pageY - 8 && !sideBySide) fails.push(`card "${b.card}" (y ${b.pageY}) is read after "${a.card}" (y ${a.pageY}) but sits above it`);
    }
  } else {
    // My Day has two two-column blocks with full-width rows between them; each block is read down its left column, then its right.
    const blocks = [[]]; for (const c of cards) if (c.region === "F") blocks.push([]); else blocks[blocks.length - 1].push(c);
    for (const block of blocks) {
      const cols = []; for (const c of block) if ((c.region === "R" || c.region === "L") && cols[cols.length - 1] !== c.region) cols.push(c.region);
      if (cols.length > 2) fails.push(`the two columns are interleaved at xl: ${cols.join(" ")}`);
      for (const reg of ["R", "L"]) {
        const list = block.filter((c) => c.region === reg);
        for (let k = 1; k < list.length; k++) if (list[k].pageY < list[k - 1].pageY - 8) fails.push(`${reg} column: "${list[k].card}" (y ${list[k].pageY}) is read after "${list[k - 1].card}" (y ${list[k - 1].pageY}) but sits above it`);
      }
    }
    notes.push(`xl column sequence: ${cards.map((c) => c.region).join(" ")}`);
  }
  // 6. hidden under a fixed element
  for (const s of content) {
    if (s.covered && s.coveredByFixed) (STRICT_FOCUS ? fails : notes).push(`"${s.label}" is under ${s.coveredBy} when it takes focus (browser scroll)`);
    else if (s.covered) notes.push(`"${s.label}" is overlapped by ${s.coveredBy} at its centre (not a fixed element)`);
    if (s.coveredAfterScroll) fails.push(`"${s.label}" is under ${s.coveredAfterBy} even after scrollIntoView`);
    if (!s.onScreen) fails.push(`"${s.label}" has focus but is not on screen`);
  }
  return { fails, notes, cardOrder: cards.map((c) => `${c.region}:${c.card}`) };
}

const browser = await playwright.chromium.launch({ ...(SYSTEM_CHROMIUM ? { executablePath: SYSTEM_CHROMIUM, args: ["--no-sandbox"] } : {}) });
let failed = 0; const summary = [];
for (const user of USERS) {
  for (const [w, h] of VIEWPORTS) {
    const key = `${user}-${w}x${h}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, ...(w <= 768 ? { hasTouch: true } : {}) });
    await ctx.addInitScript(() => { try { localStorage.setItem("theme", "light"); } catch {} });
    const page = await ctx.newPage();
    try {
      await login(page, `${user}@e2e.local`);
      await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
      await page.locator(".os-myday").waitFor({ timeout: 15000 });
      const text = await page.locator(".os-myday").innerText();
      if (/Could not load|Something went wrong|Application error/i.test(text)) throw new Error("My Day shows an error state");
      const { stops, forward, back } = await walk(page, key);
      const res = assertOrder(stops, w);
      const reverseOk = JSON.stringify([...forward].reverse()) === JSON.stringify(back);
      if (!reverseOk) res.fails.push(`Shift+Tab is not the exact reverse of Tab (${forward.length} forward, ${back.length} back)`);
      if (stops.filter((s) => s.inContent).length === 0) res.fails.push("no focus stop inside My Day");
      writeFileSync(`${OUT}/${key}.json`, JSON.stringify({ key, stops, back, ...res }, null, 1));
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${OUT}/${key}.png`, fullPage: true });
      const status = res.fails.length ? "FAIL" : "PASS"; if (res.fails.length) failed++;
      summary.push(`${status} ${key}: ${stops.length} stops (${stops.filter((s) => s.inContent).length} in My Day); card order: ${res.cardOrder.join(" > ")}`);
      for (const f of res.fails) summary.push(`   - ${f}`); for (const n of res.notes) summary.push(`   . ${n}`);
    } catch (e) { failed++; summary.push(`FAIL ${key}: ${e.message}`); }
    await ctx.close();
  }
}
await browser.close();
writeFileSync(`${OUT}/summary.txt`, summary.join("\n") + "\n");
console.log(summary.join("\n"));
console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
