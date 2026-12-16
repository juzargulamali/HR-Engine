// JARVIS and Chat panels against the top bar. LOCAL STACK ONLY, read-only, fictional data (JARVIS answers nothing here: the panel is only opened, no message is sent).
// For My Day and Projects, both themes, at a laptop (1363x936), a short laptop (1363x600) and a phone (390x844, 360x800):
//   * open the panel from its launcher; on desktop its top must be at least the bottom of the top bar plus a gap, and its bottom inside the window
//   * hit test the top-bar controls (clock, alerts, theme) at their centres: each must be the element at that point (nothing from the panel over it)
//   * on desktop toggle the theme with the panel open and check the theme really changed; Escape closes the panel and focus returns to the launcher
//   * on a phone the sheet must end below the top safe area (max-height rule) and keep its composer clear of the bottom inset (padding-bottom rule uses env(safe-area-inset-bottom)): the computed values are reported
import { chromium, newPage, login, BASE } from "./lib.mjs";
const b = await chromium.launch(); let failed = 0; const rows = [];
const rec = (name, ok, detail) => { if (!ok) failed++; rows.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`); };
const GAP = 4;
for (const theme of ["light", "dark"]) for (const path of ["/", "/projects"]) for (const [w, h] of [[1363, 936], [1363, 600], [390, 844], [360, 800]]) for (const kind of ["jarvis", "chat"]) {
  const p = await newPage(b, { width: w, height: h }, theme); await login(p, "mgr@e2e.local");
  await p.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  const launcher = kind === "jarvis" ? p.getByRole("button", { name: "Open JARVIS" }) : p.getByTestId("chat-launcher");
  const tag = `${kind} on ${path === "/" ? "My Day" : "Projects"} ${w}x${h} ${theme}`;
  if (!(await launcher.count())) { rec(tag, false, "launcher not present for this login"); await p.context().close(); continue; }
  await launcher.click(); const panel = p.getByTestId(kind === "jarvis" ? "jarvis-panel" : "chat-panel"); await panel.waitFor({ timeout: 8000 }); await p.waitForTimeout(400);
  const m = await p.evaluate(({ kind }) => {
    const pr = document.querySelector(`[data-testid="${kind}-panel"]`).getBoundingClientRect(); const bar = document.querySelector("header.os-topbar")?.getBoundingClientRect();
    const cs = getComputedStyle(document.querySelector(`[data-testid="${kind}-panel"]`));
    const ctl = [...document.querySelectorAll("header.os-topbar .os-top-ctl, header.os-topbar a[aria-label=Alerts]")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && getComputedStyle(e).visibility !== "hidden"; }).map((e) => { const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { label: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 28), ok: !!top && (top === e || e.contains(top) || top.contains(e)) }; });
    return { panelTop: pr.top, panelBottom: pr.bottom, panelLeft: pr.left, barBottom: bar ? bar.bottom : 0, vh: innerHeight, ctl, maxHeight: cs.maxHeight, paddingBottom: cs.paddingBottom, html: document.documentElement.className };
  }, { kind });
  if (w >= 1024) {
    const clear = m.panelTop >= m.barBottom + GAP - 0.5 && m.panelBottom <= m.vh + 0.5; const blocked = m.ctl.filter((c) => !c.ok).map((c) => c.label);
    rec(`${tag}: panel below the top bar, top controls unobstructed`, clear && blocked.length === 0, `panel top ${m.panelTop.toFixed(1)}, bar bottom ${m.barBottom.toFixed(1)}, panel bottom ${m.panelBottom.toFixed(1)} of ${m.vh}${blocked.length ? `, covered: ${blocked.join(", ")}` : `, ${m.ctl.length} top-bar controls hit-tested`}`);
    if (kind === "jarvis" || kind === "chat") {
      const tgl = p.locator('header.os-topbar button[aria-label^="Switch to"]').first();
      if (await tgl.count()) { const before = await p.evaluate(() => (document.documentElement.className + "|" + (document.documentElement.getAttribute("data-theme") ?? "") + "|" + document.documentElement.style.colorScheme)); await tgl.click(); await p.waitForTimeout(400); const after = await p.evaluate(() => (document.documentElement.className + "|" + (document.documentElement.getAttribute("data-theme") ?? "") + "|" + document.documentElement.style.colorScheme)); rec(`${tag}: theme toggled with the panel open`, before !== after, `html state ${before} -> ${after}`); await tgl.click(); await p.waitForTimeout(200); } else rec(`${tag}: theme control`, false, "not found in the top bar");
    }
  } else {
    rec(`${tag}: phone sheet`, m.panelTop >= 0 && m.panelBottom <= m.vh + 0.5, `sheet ${m.panelTop.toFixed(0)}..${m.panelBottom.toFixed(0)} of ${m.vh}; max-height ${m.maxHeight}; padding-bottom ${m.paddingBottom} (env(safe-area-inset-*) resolves to 0 in this emulation: the rule is reported, a real device inset is Unverified)`);
  }
  await p.keyboard.press("Escape"); await p.waitForTimeout(400);
  const back = await p.evaluate((k) => { const a = document.activeElement; return a ? (a.getAttribute("aria-label") || "") : ""; }, kind);
  rec(`${tag}: Escape returns focus to the launcher`, kind === "jarvis" ? /Open JARVIS/.test(back) : /chat/i.test(back), `focus on "${back}"`);
  await p.context().close();
}
await b.close(); console.log(`\n${rows.length - failed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
