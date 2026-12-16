// Launcher overlap probe (used by signature-visual.mjs). Usage: import { launcherOverlaps } from "./launcher-overlap.mjs"; const hits = await launcherOverlaps(page);
// Returns [{ label, tag, href, rect, launcher, areaPx, areaPct, axes:{x,y}, covered:[{point,x,y,by}], reasons:[...] }] for visible controls the
// visible Chat / JARVIS launchers meaningfully cover. Read-only: does not click or scroll.
export async function launcherOverlaps(page) {
  return page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const vis = (e) => { const cs = getComputedStyle(e); if (cs.visibility === "hidden" || cs.display === "none" || +cs.opacity === 0) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? r : null; };
    // launchers: position:fixed buttons whose aria-label mentions Chat or JARVIS (not panels, not the topbar buttons)
    const launchers = [...document.querySelectorAll("button")].map((b) => ({ b, label: b.getAttribute("aria-label") || "", r: vis(b), cs: getComputedStyle(b) }))
      .filter((x) => x.r && x.cs.position === "fixed" && /chat|jarvis/i.test(x.label)).map((x) => ({ el: x.b, name: /jarvis/i.test(x.label) ? "JARVIS" : "Chat", label: x.label, r: x.r, radius: parseFloat(x.cs.borderTopLeftRadius) || 0 }));
    if (!launchers.length) return [];
    const inLauncher = (el) => launchers.some((l) => l.el === el || l.el.contains(el));
    // is the point inside the launcher's actual shape (pill/circle), so rounded corners are not counted
    const inShape = (l, x, y) => {
      const { left, right, top, bottom } = l.r; if (x < left || x > right || y < top || y > bottom) return false;
      const rad = Math.min(l.radius, l.r.width / 2, l.r.height / 2); if (!rad) return true;
      const cx = x < left + rad ? left + rad : x > right - rad ? right - rad : x, cy = y < top + rad ? top + rad : y > bottom - rad ? bottom - rad : y;
      return (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad;
    };
    const controls = [...document.querySelectorAll("a[href],button,[role=tab],[role=switch],input:not([type=hidden]),select,summary")].filter((e) => {
      if (inLauncher(e)) return false;
      if (e.closest("[inert],[hidden],[aria-hidden=true],nextjs-portal,#__next-build-watcher")) return false;
      const d = e.closest("details:not([open])"); if (d && !(e.tagName === "SUMMARY" && e.parentElement === d)) return false;
      if (e.closest("[role=dialog],.os-chat-panel")) return false; // open panels sit above everything by design
      return true;
    });
    // visible after ancestor clipping (overflow hidden/auto) and the viewport
    const clipRect = (e, r) => {
      let { left, right, top, bottom } = r;
      for (let p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p); if (cs.display === "contents") continue;
        if (/(hidden|auto|scroll|clip)/.test(cs.overflowX + cs.overflowY)) { const pr = p.getBoundingClientRect(); if (/(hidden|auto|scroll|clip)/.test(cs.overflowX)) { left = Math.max(left, pr.left); right = Math.min(right, pr.right); } if (/(hidden|auto|scroll|clip)/.test(cs.overflowY)) { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); } }
      }
      left = Math.max(left, 0); top = Math.max(top, 0); right = Math.min(right, vw); bottom = Math.min(bottom, vh);
      return right > left && bottom > top ? { left, right, top, bottom, width: right - left, height: bottom - top } : null;
    };
    const related = (a, b) => a === b || a.contains(b) || b.contains(a);
    const out = [];
    for (const e of controls) {
      const full = vis(e); if (!full) continue; const r = clipRect(e, full); if (!r) continue;
      const label = (e.getAttribute("aria-label") || e.textContent || e.getAttribute("placeholder") || e.tagName).replace(/\s+/g, " ").trim().slice(0, 40);
      for (const l of launchers) {
        const ix = Math.min(r.right, l.r.right) - Math.max(r.left, l.r.left), iy = Math.min(r.bottom, l.r.bottom) - Math.max(r.top, l.r.top);
        const reasons = []; let areaPx = 0, areaPct = 0;
        if (ix > 0 && iy > 0) {
          // sample the intersection on a 1px grid to discount the launcher's rounded corners
          let n = 0; for (let x = Math.max(r.left, l.r.left) + 0.5; x < Math.min(r.right, l.r.right); x += 1) for (let y = Math.max(r.top, l.r.top) + 0.5; y < Math.min(r.bottom, l.r.bottom); y += 1) if (inShape(l, x, y)) n++;
          areaPx = n; areaPct = n / (r.width * r.height) * 100;
          if ((ix > 4 && iy > 4 && n >= 16) || areaPct > 8) reasons.push("area");
        }
        // inset points: label centre-left/right, 4px inset corners; hit-tested for real
        const pts = { "mid-left": [r.left + 4, r.top + r.height / 2], "mid-right": [r.right - 4, r.top + r.height / 2], "top-left": [r.left + 4, r.top + 4], "top-right": [r.right - 4, r.top + 4], "bottom-left": [r.left + 4, r.bottom - 4], "bottom-right": [r.right - 4, r.bottom - 4], "centre": [r.left + r.width / 2, r.top + r.height / 2] };
        const covered = [];
        for (const [name, [x, y]] of Object.entries(pts)) {
          if (x < 0 || y < 0 || x >= vw || y >= vh || !inShape(l, x, y)) continue;
          const top = document.elementFromPoint(x, y);
          if (top && l.el.contains(top) && !related(e, top)) covered.push({ point: name, x: Math.round(x), y: Math.round(y) });
        }
        if (covered.length) reasons.push("hit-test");
        if (reasons.length) out.push({ label, tag: e.tagName.toLowerCase(), href: e.getAttribute("href"), launcher: l.name, rect: [r.left, r.top, r.right, r.bottom].map(Math.round), overlap: { x: +ix.toFixed(1), y: +iy.toFixed(1) }, areaPx, areaPct: +areaPct.toFixed(1), covered, reasons });
      }
    }
    return out;
  });
}
