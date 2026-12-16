// Touch-target audit with REAL touch emulation (hasTouch + isMobile => (pointer:coarse) matches). READ-ONLY, LOCAL STACK ONLY.
//   WIDTHS=360x800,390x844,768x1024  THEME=light  MODE=touch|desktop  ONLY=name,name  OUT=/tmp/c1/work/r2/out  node touch-audit.mjs
// MODE=desktop runs 1366x900 with hasTouch:false (separate result file) to prove desktop density is unchanged.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, newPage, login, BASE } from "./lib.mjs";
import { SCREENS } from "./touch-audit-screens.mjs";
const OUT = process.env.OUT ?? "/tmp/c1/work/r2/out"; mkdirSync(OUT, { recursive: true });
const MODE = process.env.MODE ?? "touch";
const THEME = process.env.THEME ?? "light";
const WIDTHS = (process.env.WIDTHS ?? (MODE === "desktop" ? "1366x900" : "360x800,390x844,768x1024")).split(",").map((s) => s.split("x").map(Number));
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const ctxOpts = MODE === "desktop" ? { hasTouch: false, isMobile: false } : { hasTouch: true, isMobile: true };

// runs in the page: returns { media, total, under, scopedProbe }
export const auditInPage = () => {
  const vw = innerWidth;
  const media = { coarse: matchMedia("(pointer: coarse)").matches, hoverNone: matchMedia("(hover: none)").matches, anyCoarse: matchMedia("(any-pointer: coarse)").matches, anyHoverNone: matchMedia("(any-hover: none)").matches };
  const shown = (el) => { const cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return null; const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 ? r : null; };
  const clippedAway = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === "none" || c.visibility === "hidden") return true; if ((c.overflowX === "hidden" || c.overflowY === "hidden" || c.clip !== "auto") && (a.clientWidth <= 2 || a.clientHeight <= 2)) return true; } return false; };
  const closedDetails = (el) => { const d = el.closest("details:not([open])"); return d && !(el.tagName === "SUMMARY" && el.parentElement === d); };
  // coarse-pointer rules in the compiled CSS
  const coarse = [];
  const walk = (rules, parentSel, inCoarse) => { for (const r of rules) {
    try {
      if (r.type === CSSRule.STYLE_RULE) { if (inCoarse) coarse.push({ sel: r.selectorText, min: r.style.minHeight, h: r.style.height }); if (r.cssRules?.length) walk(r.cssRules, r.selectorText, inCoarse); }
      else if (r.cssRules) walk(r.cssRules, parentSel, inCoarse || (r.type === CSSRule.MEDIA_RULE && /pointer:\s*coarse/.test(r.conditionText))); // media, supports, layer blocks
    } catch {}
  } };
  for (const ss of document.styleSheets) { try { walk(ss.cssRules, "", false); } catch {} }
  const coarseMatch = (el) => { const hits = []; for (const c of coarse) { if (!c.min && !c.h) continue; try { if (el.matches(c.sel)) hits.push(`${c.sel.slice(0, 70)} {min-height:${c.min || "-"}}`); } catch {} } return hits.slice(0, 3); };
  const cls = (e) => (typeof e.className === "string" ? e.className : "");
  const ctl = [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,summary,[role=tab],[role=button],[role=menuitem],[role=switch]")]
    .filter((e) => !e.closest("nextjs-portal,#__next-build-watcher,[inert],[hidden]") && !clippedAway(e) && !closedDetails(e) && !e.disabled);
  const interactiveSel = "a[href],button,summary,label,[role=button],[role=tab],[role=menuitem]";
  const sig = (e) => `${e.tagName.toLowerCase()}${cls(e) ? "." + cls(e).trim().split(/\s+/).filter((c) => !/^(in-|hover:|focus|dark:|transition|duration)/.test(c)).slice(0, 3).join(".") : ""}`;
  const out = []; let total = 0;
  for (const e of ctl) {
    const r = shown(e); if (!r) continue; total++;
    const cs = getComputedStyle(e);
    const own = Math.min(r.width, r.height);
    const text = (e.getAttribute("aria-label") || e.textContent || e.value || "").replace(/\s+/g, " ").trim().slice(0, 40);
    const rec = { sel: sig(e), text, w: Math.round(r.width), h: Math.round(r.height), side: Math.round(own * 10) / 10, minH: cs.minHeight, display: cs.display, tag: e.tagName.toLowerCase(), href: e.getAttribute("href") };
    rec.scopedClass = /pointer-coarse:min-h-10/.test(cls(e));
    rec.underSignature = !!e.closest(".os-signature");
    rec.coarseRules = coarseMatch(e);
    // adequate via a wrapper? a checkbox/radio whose label is >=40; an element inside a larger interactive ancestor
    let adequateBy = null;
    if (e.type === "checkbox" || e.type === "radio") { const lab = e.closest("label"); const lr = lab && shown(lab); if (lr) { rec.labelSide = Math.round(Math.min(lr.width, lr.height)); if (Math.min(lr.width, lr.height) >= 40) adequateBy = "label>=40"; } else if (e.id) { const l2 = document.querySelector(`label[for="${CSS.escape(e.id)}"]`); const lr2 = l2 && shown(l2); if (lr2) { rec.labelSide = Math.round(Math.min(lr2.width, lr2.height)); if (rec.labelSide >= 40) adequateBy = "label[for]>=40"; } } }
    if (!adequateBy) { for (const ps of ["::before", "::after"]) { const pc = getComputedStyle(e, ps); if (pc.content !== "none" && pc.position === "absolute" && parseFloat(pc.width) >= 40 && parseFloat(pc.height) >= 40) { adequateBy = `pseudo ${ps} ${Math.round(parseFloat(pc.width))}x${Math.round(parseFloat(pc.height))}`; rec.pseudoHit = adequateBy; } } }
    if (!adequateBy) { const anc = e.parentElement?.closest(interactiveSel); if (anc && anc !== e) { const ar = shown(anc); if (ar && Math.min(ar.width, ar.height) >= 40) adequateBy = `inside ${anc.tagName.toLowerCase()}>=40`; } }
    // inline link in a sentence (exempt) vs standing alone
    rec.inline = cs.display === "inline" && e.tagName === "A";
    if (rec.inline) {
      let blk = e.parentElement; while (blk && getComputedStyle(blk).display.startsWith("inline")) blk = blk.parentElement;
      let rest = (blk?.textContent ?? "").replace(/\s+/g, " "); for (const o of blk?.querySelectorAll("a[href],button,summary") ?? []) rest = rest.replace((o.textContent ?? "").replace(/\s+/g, " "), "");
      rec.inSentence = rest.trim().length >= 12; rec.rowText = rest.trim().slice(0, 30);
    }
    rec.cat = e.closest(".os-topbar") && /os-top-ctl/.test(cls(e)) ? "topbar-ctl" : /os-tk-chip/.test(cls(e)) ? "tracker-chip" : e.tagName === "SUMMARY" ? "summary" : (e.type === "checkbox" || e.type === "radio") ? "checkbox" : e.tagName === "A" && /^(open|view|review|details?)(\s|$|→|›)/i.test(text) ? "open-link" : e.tagName === "A" && /back|←|‹|^breadcrumb/i.test(text) ? "back-link" : e.closest("nav[aria-label*=readcrumb i]") ? "breadcrumb" : e.tagName === "A" && /^(table|board)$/i.test(text) ? "view-switch" : e.tagName === "A" && /^[A-Z]{0,3}\s?[\d.,]+(\s?[A-Z]{3})?$/.test(text) ? "amount-link" : e.tagName === "A" ? "link" : e.tagName.toLowerCase();
    rec.adequateBy = adequateBy;
    rec.exempt = rec.inline && rec.inSentence ? "inline-in-sentence" : adequateBy;
    rec.under40 = own < 40;
    if (rec.under40 && !rec.exempt) out.push(rec);
  }
  return { media, total, under: out, coarseRuleCount: coarse.length };
};

const results = []; const byKey = new Map();
const browser = await chromium.launch();
try {
  for (const [w, h] of WIDTHS) {
    const pages = new Map();
    for (const sc of SCREENS) {
      if (ONLY && !ONLY.includes(sc.name)) continue;
      let page = pages.get(sc.user);
      if (!page) { page = await newPage(browser, { width: w, height: h }, THEME, ctxOpts); await login(page, `${sc.user}@e2e.local`); pages.set(sc.user, page); }
      const rec = { name: sc.name, user: sc.user, w, h, mode: MODE };
      try { await page.goto(`${BASE}${sc.path}`, { waitUntil: "networkidle", timeout: 45000 }); } catch (e) { rec.error = `navigation: ${String(e.message).slice(0, 80)}`; results.push(rec); continue; }
      await page.waitForTimeout(300);
      const loaded = new URL(page.url()); rec.finalPath = loaded.pathname;
      if (loaded.pathname !== sc.path.split("?")[0] && !sc.landsOn) rec.error = `redirected to ${loaded.pathname}`;
      const a = await page.evaluate(auditInPage); Object.assign(rec, a);
      // a few screens carry extra controls only after an interaction (read-only: opening menus/details); open the first <details> summary groups is not done here, to keep it a no-write pass
      results.push(rec);
      for (const u of a.under) { const key = `${u.cat}|${u.sel}|${u.text.slice(0, 20)}`; const g = byKey.get(`${w}|${key}`) ?? { w, key, cat: u.cat, sel: u.sel, example: u.text, minSide: 999, scoped: u.scopedClass, signature: u.underSignature, coarseRules: u.coarseRules, display: u.display, minH: u.minH, screens: new Set(), n: 0 }; g.n++; g.minSide = Math.min(g.minSide, u.side); g.screens.add(sc.name); byKey.set(`${w}|${key}`, g); }
    }
    for (const p of pages.values()) await p.context().close();
  }
} finally { await browser.close(); }

const groups = [...byKey.values()].map((g) => ({ ...g, screens: [...g.screens] }));
const mediaSeen = [...new Set(results.filter((r) => r.media).map((r) => `${r.w}:${JSON.stringify(r.media)}`))];
writeFileSync(`${OUT}/touch-audit-${MODE}.json`, JSON.stringify({ mode: MODE, theme: THEME, generatedAt: new Date().toISOString(), mediaSeen, results: results.map((r) => ({ ...r })), groups }, null, 1));
for (const [w] of WIDTHS) {
  const gs = groups.filter((g) => g.w === w).sort((a, b) => b.screens.length - a.screens.length || b.n - a.n);
  console.log(`\n== ${MODE} ${w}px: ${gs.length} distinct undersized selectors, ${gs.reduce((s, g) => s + g.n, 0)} instances; media ${mediaSeen.find((m) => m.startsWith(w + ":"))}`);
  for (const g of gs.slice(0, 40)) console.log(`${String(g.n).padStart(4)}x ${String(g.screens.length).padStart(2)}scr min${String(g.minSide).padStart(5)} [${g.cat}] ${g.sel.slice(0, 70)} "${g.example}" scoped=${g.scoped} sig=${g.signature} coarse=${g.coarseRules.length}`);
}
console.log("errors:", results.filter((r) => r.error).map((r) => `${r.w} ${r.name}: ${r.error}`));
