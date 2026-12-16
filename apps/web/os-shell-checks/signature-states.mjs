// Evidence captures of the Signature states (details open, expanded activation, Chat, JARVIS, record panel) at 390, 768 and 1366 in both themes. LOCAL STACK ONLY.
// The expanded activation is PROVED before it is photographed (see signature-evidence.mjs). Env: OUT_DIR (default ./states).
import { mkdirSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
import { expandActivation, scrollThrough, collapseActivation } from "./signature-evidence.mjs";
const O = process.env.OUT_DIR ?? "states"; mkdirSync(O, { recursive: true });
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage%' limit 1");
const OPP = psql("select id from crm_opportunities limit 1");
const b = await chromium.launch(); let n = 0;
for (const t of ["light", "dark"]) for (const [w, h] of [[390, 844], [768, 1024], [1366, 900]]) {
  const p = await newPage(b, { width: w, height: h }, t); await login(p, "mgr@e2e.local"); const tag = `${t}-${w}x${h}`;
  await p.goto(`${BASE}/projects/${EXPO}/delivery`, { waitUntil: "networkidle" }); await p.waitForTimeout(500);
  const dt = p.getByTestId("project-details-toggle"); if (await dt.isVisible()) { await dt.click(); await p.waitForTimeout(300); await p.screenshot({ path: `${O}/details-open-${tag}.png` }); await dt.click(); await p.waitForTimeout(200); n++; }
  const a = await expandActivation(p); await p.screenshot({ path: `${O}/activation-expanded-${tag}.png` }); n++;
  const steps = await scrollThrough(p, a.panel); await p.screenshot({ path: `${O}/activation-expanded-scrolled-${tag}.png` }); n++; console.log(`${tag}: ${a.key} expanded and verified, ${steps} scroll steps`);
  await collapseActivation(p, a.key);
  await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(300);
  await p.locator(".os-fab-chat").first().click(); await p.waitForTimeout(700); await p.screenshot({ path: `${O}/chat-open-${tag}.png` }); await p.keyboard.press("Escape"); n++;
  if (await p.getByTestId("jarvis-launcher").count()) { await p.getByTestId("jarvis-launcher").click(); await p.waitForTimeout(700); await p.screenshot({ path: `${O}/jarvis-open-${tag}.png` }); await p.keyboard.press("Escape"); n++; }
  await p.goto(`${BASE}/sales/opportunities?status=all&open=${OPP}`, { waitUntil: "networkidle" }); await p.waitForTimeout(900); await p.screenshot({ path: `${O}/record-panel-${tag}.png` }); n++;
  await p.context().close();
}
await b.close(); console.log(`${n} state captures written to ${O}`);
