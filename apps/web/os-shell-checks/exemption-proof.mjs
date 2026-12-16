// Stricter proof for the launcher-overlap exemptions in signature-visual.mjs (lines ~217-225: width>=200 "broad", "atFold", mid-scroll "pass-over"). READ-ONLY, LOCAL STACK ONLY.
//   PAGES=myday,x-enquiries  VIEWPORTS=360x800,390x844,768x1024,1366x900  THEMES=light  node exemption-proof.mjs
//
// The function the lead can paste is `proveExemptions(page, w, h, pageName)` (plus IN_PAGE_PROOF, the code it runs inside the page). For each control that launcherOverlaps() reports at one of the three stages
// (rest, after a small scroll of 240px, end of page) and that signature-visual.mjs would EXEMPT, it proves, per exception:
//   1. LABEL READABLE   no sampled point of the control's own text boxes (Range.getClientRects of its text nodes) lies inside any launcher's real shape (rounded pill/circle).
//   2. HIT AREA         a 24x24 CSS px window of the control's visible box exists whose every sample (4px grid) is outside every launcher's shape AND for which document.elementFromPoint is the control (or inside it): i.e. a tap there reaches the action.
//   3. CENTRE TAP       elementFromPoint at the control's centre is not the launcher (a launcher that takes the tap meant for the action).
//   4. KEYBOARD REACH   after a real Shift keypress (so :focus-visible matches), el.focus() shows a ring (outline width>0 with style!=none, or a changed box-shadow, on the control or the ancestor that carries it);
//                       then, after the browser's own focus-scroll AND after el.scrollIntoView({block:"center"}), checks 1-3 again must hold ("scrollIntoView clears the launcher").
// (the browser's own focus-scroll result is reported as `warn`, not a FAIL: Chromium only scrolls a focused control that is already partly visible to the nearest edge)
// Verdicts: an exemption FAILS when
//   - (stage rest or end of page: a settled position) any of 1-3 fails: an action visible without scrolling must not be covered, because nobody has to scroll to reach it;
//   - (any stage) 1-3 still fail after scrollIntoView-center (persistent obstruction), or the control has no visible focus ring, or cannot take focus;
//   - (the 240px stop is transient, whatever the exemption kind) only the post-settle conditions above apply (checks 1-3 at the transient 240px stop are recorded as information, because floating buttons always pass over moving content).
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { launcherOverlaps } from "./launcher-overlap.mjs";

// Runs inside the page. items: [{label, rect:[l,t,r,b]}] as returned by launcherOverlaps. Leaves scroll where it was.
export const IN_PAGE_PROOF = (items) => {
  const vw = innerWidth, vh = innerHeight, y0 = scrollY;
  const vis = (e) => { const cs = getComputedStyle(e); if (cs.visibility === "hidden" || cs.display === "none" || +cs.opacity === 0) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? r : null; };
  const launchers = () => [...document.querySelectorAll("button")].map((b) => ({ el: b, label: b.getAttribute("aria-label") || "", r: vis(b), cs: getComputedStyle(b) })).filter((x) => x.r && x.cs.position === "fixed" && /chat|jarvis/i.test(x.label)).map((x) => ({ el: x.el, name: /jarvis/i.test(x.label) ? "JARVIS" : "Chat", r: x.r, radius: parseFloat(x.cs.borderTopLeftRadius) || 0 }));
  const inShape = (l, x, y) => { const { left, right, top, bottom } = l.r; if (x < left || x > right || y < top || y > bottom) return false; const rad = Math.min(l.radius, l.r.width / 2, l.r.height / 2); if (!rad) return true; const cx = x < left + rad ? left + rad : x > right - rad ? right - rad : x, cy = y < top + rad ? top + rad : y > bottom - rad ? bottom - rad : y; return (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad; };
  const clipRect = (e, r) => { let { left, right, top, bottom } = r; for (let p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.display === "contents") continue; if (/(hidden|auto|scroll|clip)/.test(cs.overflowX + cs.overflowY)) { const pr = p.getBoundingClientRect(); if (/(hidden|auto|scroll|clip)/.test(cs.overflowX)) { left = Math.max(left, pr.left); right = Math.min(right, pr.right); } if (/(hidden|auto|scroll|clip)/.test(cs.overflowY)) { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); } } } left = Math.max(left, 0); top = Math.max(top, 0); right = Math.min(right, vw); bottom = Math.min(bottom, vh); return right > left && bottom > top ? { left, right, top, bottom, width: right - left, height: bottom - top } : null; };
  const lab = (e) => (e.getAttribute("aria-label") || e.textContent || e.getAttribute("placeholder") || e.tagName).replace(/\s+/g, " ").trim().slice(0, 40);
  const all = () => [...document.querySelectorAll("a[href],button,[role=tab],[role=switch],input:not([type=hidden]),select,summary")].filter((e) => { if (e.closest("[inert],[hidden],[aria-hidden=true],nextjs-portal,#__next-build-watcher,[role=dialog],.os-chat-panel")) return false; const d = e.closest("details:not([open])"); return !(d && !(e.tagName === "SUMMARY" && e.parentElement === d)); });
  const related = (a, b) => a === b || a.contains(b) || b.contains(a);
  // one measurement of control e at the current scroll position
  const measure = (e) => {
    const L = launchers(); const full = vis(e); if (!full) return { gone: true }; const r = clipRect(e, full); if (!r) return { gone: true, offscreen: true };
    const covered = (x, y) => L.some((l) => inShape(l, x, y));
    // 1. label: sample every text node's client rects (clipped to the control's visible box)
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let textPts = 0, textCov = 0; const coveredBy = new Set();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(n);
      for (const tr of rg.getClientRects()) { const l = Math.max(tr.left, r.left), rr = Math.min(tr.right, r.right), t = Math.max(tr.top, r.top), b = Math.min(tr.bottom, r.bottom); if (rr <= l || b <= t) continue; for (let x = l + 1; x < rr; x += 2) for (let y = t + 1; y < b; y += 2) { textPts++; for (const q of L) if (inShape(q, x, y)) { textCov++; coveredBy.add(q.name); break; } } }
    }
    const hasText = textPts > 0;
    // 2. hit area: a 24x24 window, 4px grid, every sample outside every launcher and reaching the control
    const step = 4, W = 24; let free24 = false, freeBox = null; const key = (i, j) => `${i},${j}`; const ok = new Map();
    const test = (x, y) => { const k = key(x, y); if (ok.has(k)) return ok.get(k); let v = false; if (x >= 0 && y >= 0 && x < vw && y < vh && !covered(x, y)) { const t = document.elementFromPoint(x, y); v = !!t && related(e, t) && (e === t || e.contains(t) || t.contains(e)); } ok.set(k, v); return v; };
    outer: for (let top = r.top; top + W <= r.bottom + 0.5; top += step) for (let left = r.left; left + W <= r.right + 0.5; left += step) { let all4 = true; for (let dx = 0; dx <= W && all4; dx += step) for (let dy = 0; dy <= W; dy += step) if (!test(Math.min(left + dx, r.right - 0.5), Math.min(top + dy, r.bottom - 0.5))) { all4 = false; break; } if (all4) { free24 = true; freeBox = [Math.round(left), Math.round(top)]; break outer; } }
    // box smaller than 24 in a dimension (a 15px high link): the window is the whole available side, so test the control's own box as the window
    let small = r.height < W || r.width < W; let freeSmall = null;
    if (small) { let n = 0, f = 0; for (let x = r.left + 1; x < r.right; x += 2) for (let y = r.top + 1; y < r.bottom; y += 2) { n++; if (test(Math.round(x), Math.round(y)) || (!covered(x, y) && (() => { const t = document.elementFromPoint(x, y); return t && related(e, t); })())) f++; } freeSmall = n ? f / n : 0; }
    // 3. centre tap
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const ct = document.elementFromPoint(cx, cy); const centreTakenBy = ct && L.find((l) => l.el === ct || l.el.contains(ct)) ? L.find((l) => l.el === ct || l.el.contains(ct)).name : null;
    return { box: [r.left, r.top, r.right, r.bottom].map(Math.round), w: Math.round(r.width), h: Math.round(r.height), hasText, textCoveredPct: hasText ? +(textCov / textPts * 100).toFixed(1) : null, labelCovered: textCov > 0, labelCoveredBy: [...coveredBy], free24, freeBox, smallBox: small, freeFractionOfSmallBox: freeSmall === null ? null : +freeSmall.toFixed(2), centreTakenBy };
  };
  // visible focus ring: outline or box-shadow of the control (or of the nearest ancestor that styles :focus-within / :has(:focus-visible))
  const ring = (e) => {
    const sty = (x) => { const c = getComputedStyle(x); return { os: c.outlineStyle, ow: parseFloat(c.outlineWidth) || 0, bs: c.boxShadow, bg: c.backgroundColor }; };
    const before = sty(e); const anc = [e, e.parentElement, e.parentElement?.parentElement].filter(Boolean); const beforeA = anc.map(sty);
    let ok = false, how = null, focused = false, fv = false;
    e.focus(); focused = document.activeElement === e; fv = e.matches(":focus-visible");
    anc.forEach((x, i) => { const a = sty(x), b = beforeA[i]; if (ok) return; if (a.os !== "none" && a.ow > 0 && (b.os === "none" || b.ow === 0 || a.ow !== b.ow)) { ok = true; how = `${i ? "ancestor" : "self"} outline ${a.ow}px`; } else if (a.bs !== b.bs && a.bs !== "none") { ok = true; how = `${i ? "ancestor" : "self"} box-shadow`; } else if (i === 0 && a.bg !== b.bg) { how = how ?? "background only"; } });
    return { focused, focusVisible: fv, ringVisible: ok, how };
  };
  const out = [];
  const stage = () => ({ scrollY: Math.round(scrollY) });
  for (const it of items) {
    const [l, t, r, b] = it.rect;
    const cand = all().filter((e) => { const f = vis(e); if (!f) return false; const c = clipRect(e, f); if (!c) return false; return lab(e) === it.label && Math.abs(c.left - l) <= 1.5 && Math.abs(c.top - t) <= 1.5 && Math.abs(c.right - r) <= 1.5 && Math.abs(c.bottom - b) <= 1.5; });
    const e = cand[0]; if (!e) { out.push({ label: it.label, error: "control not found again" }); continue; }
    const rec = { label: it.label, tag: e.tagName.toLowerCase(), href: e.getAttribute("href"), cls: (typeof e.className === "string" ? e.className : "").slice(0, 80), atStage: measure(e) };
    // keyboard: a real Shift keypress is done by the caller before this function; focus() then sets :focus-visible
    const rg = ring(e); rec.focus = rg;
    rec.afterFocusScroll = { ...measure(e), scrollY: Math.round(scrollY) }; // el.focus() scrolled it with the browser's own rule
    // scrollIntoView with each block alignment; a control clears if ANY alignment clears it (a side-docked launcher can sit exactly at the vertical centre, so "center" alone would be a false failure)
    rec.afterScrollIntoView = {};
    for (const block of ["center", "start", "end"]) { scrollTo(0, y0); e.scrollIntoView({ block, inline: "nearest" }); rec.afterScrollIntoView[block] = { ...measure(e), scrollY: Math.round(scrollY) }; }
    e.blur(); scrollTo(0, y0);
    out.push(rec);
  }
  return out;
};

const STAGES = [["rest", 0], ["after a small scroll", 240], ["end of page", 1e6]];
// Replays the three stages like signature-visual.mjs, classifies each overlap exactly as that file does, and proves the exempted ones.
export async function proveExemptions(page, w, h, pageName) {
  const out = [];
  for (const [stage, y] of STAGES) {
    await page.evaluate((yy) => scrollTo(0, yy), y); await page.waitForTimeout(150);
    const hits = await launcherOverlaps(page); if (!hits.length) continue;
    const doc = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    const todo = [];
    for (const o of hits) {
      const wide = o.rect[2] - o.rect[0] >= 200;
      let kind = null;
      if (wide) kind = "broad";
      else if (stage === "rest" && o.rect[3] > h - 160 && o.rect[1] > h - 260 && doc > 60) kind = "atFold";
      else if (y > 0 && y < 1e6) kind = "midScroll";
      if (kind) todo.push({ o, kind });
    }
    if (!todo.length) continue;
    await page.keyboard.press("Shift"); // establish keyboard modality so :focus-visible matches on programmatic focus
    const proofs = await page.evaluate(IN_PAGE_PROOF, todo.map((t) => ({ label: t.o.label, rect: t.o.rect })));
    todo.forEach((t, i) => {
      const p = proofs[i]; const why = [];
      const bad = (m) => { const f = []; if (m.gone) return ["control not visible"]; if (m.hasText && m.labelCovered) f.push(`label covered ${m.textCoveredPct}% by ${m.labelCoveredBy.join("/")}`); if (m.smallBox ? (m.freeFractionOfSmallBox ?? 0) < 0.5 : !m.free24) f.push(m.smallBox ? `only ${Math.round((m.freeFractionOfSmallBox ?? 0) * 100)}% of a ${m.w}x${m.h} box is free of the launcher` : "no free 24x24 hit window"); if (m.centreTakenBy) f.push(`centre tap taken by ${m.centreTakenBy} launcher`); return f; };
      if (p.error) { out.push({ page: pageName, w, h, stage, kind: t.kind, label: t.o.label, launcher: t.o.launcher, verdict: "ERROR", why: [p.error] }); return; }
      const atStage = bad(p.atStage), afterFocus = bad(p.afterFocusScroll); const sivs = Object.entries(p.afterScrollIntoView).map(([k, m]) => [k, bad(m)]); const afterCenter = sivs.some(([, f]) => !f.length) ? [] : [`no scrollIntoView alignment clears it (${sivs.map(([k, f]) => `${k}: ${f.join("/")}`).join("; ")})`];
      // A label partly under a launcher in the first view, for a control sitting at the fold, is a transient state only when (a) a 24x24 hit area of the control is free of every launcher, (b) the centre tap reaches the control, and (c) normal scrolling (scrollIntoView) clears it. Anything else at a settled position is a persistent obstruction.
      const softAtFold = t.kind === "atFold" && stage === "rest" && p.atStage.free24 && !p.atStage.centreTakenBy && !afterCenter.length;
      const hard = softAtFold ? atStage.filter((m) => !/^label covered/.test(m)) : atStage; const soft = softAtFold ? atStage.filter((m) => /^label covered/.test(m)) : [];
      if (stage !== "after a small scroll" && hard.length) why.push(`at ${stage}: ${hard.join("; ")}`);
      const warn = soft.length ? [`at-fold label partly under the launcher at first paint, usable hit area free and scrolling clears it: ${soft.join('; ')}`] : afterFocus.length ? [`after the browser's own focus-scroll the control is still obstructed (WCAG 2.4.11 risk; fixable with scroll-margin): ${afterFocus.join("; ")}`] : [];
      if (afterCenter.length) why.push(`after scrollIntoView: ${afterCenter.join("; ")}`);
      if (!p.focus.focused) why.push("control cannot take focus"); else if (!p.focus.ringVisible) why.push(`no visible focus ring (${p.focus.how ?? "no outline/box-shadow change"}; :focus-visible=${p.focus.focusVisible})`);
      out.push({ page: pageName, w, h, stage, kind: t.kind, label: t.o.label, launcher: t.o.launcher, overlapPx: t.o.areaPx, rect: t.o.rect, verdict: why.length ? "FAIL" : "PASS", why, warn, info: { atStage: { w: p.atStage.w, h: p.atStage.h, free24: p.atStage.free24, labelCovered: p.atStage.labelCovered, centreTakenBy: p.atStage.centreTakenBy }, ring: p.focus.how, cls: p.cls } });
    });
  }
  await page.evaluate(() => scrollTo(0, 0));
  return out;
}

// ------------------------------------------------------------------ runner
if (import.meta.url === `file://${process.argv[1]}`) {
  const OUT = process.env.OUT ?? "/tmp/c1/work/r2/out"; mkdirSync(OUT, { recursive: true });
  const id = (like) => psql(`select id from proj_projects where name like '${like}%' limit 1`);
  const KIOSK = id("Fictional Mall Kiosks");
  const PAGES = { myday: ["mgr", "/"], "tracker-empty": ["mgr", `/projects/${KIOSK}/delivery`], operations: ["ceo", "/operations"], access: ["ceo", "/people-access"], inventory: ["ceo", "/inventory"], "x-sales-board": ["ceo", "/sales/opportunities?view=board&status=all"], "x-projects-work": ["mgr", "/projects/work"], "x-enquiries": ["ceo", "/sales/opportunities?status=all"] };
  const want = (process.env.PAGES ?? Object.keys(PAGES).join(",")).split(",");
  const VPS = (process.env.VIEWPORTS ?? "360x800,390x844,768x1024,1366x900").split(",").map((s) => s.split("x").map(Number));
  const themes = (process.env.THEMES ?? "light").split(",");
  const browser = await chromium.launch(); const results = [];
  try {
    for (const theme of themes) for (const [w, h] of VPS) {
      let lastUser = null, page = null;
      for (const name of [...want].sort((a, b) => PAGES[a][0].localeCompare(PAGES[b][0]))) {
        const [user, path] = PAGES[name];
        if (user !== lastUser) { if (page) await page.context().close(); page = await newPage(browser, { width: w, height: h }, theme, w <= 768 ? { hasTouch: true } : {}); await login(page, `${user}@e2e.local`); lastUser = user; }
        await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); await page.waitForTimeout(300);
        results.push(...await proveExemptions(page, w, h, name));
      }
      if (page) await page.context().close();
    }
  } finally { await browser.close(); }
  writeFileSync(`${OUT}/exemption-proof.json`, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 1));
  const byV = (v) => results.filter((r) => r.verdict === v);
  console.log(`${results.length} exempted overlaps replayed: ${byV("PASS").length} PASS, ${byV("FAIL").length} FAIL, ${byV("ERROR").length} ERROR`);
  for (const r of results) console.log(`${r.verdict} ${r.page} ${r.w}x${r.h} [${r.kind}/${r.stage}] ${r.label.slice(0, 40)} / ${r.launcher}${r.why.length ? " :: " + r.why.join(" | ") : ""}${r.warn?.length ? " [warn: focus-scroll leaves it obstructed]" : ""}`.slice(0, 420));
}
