// Slow, captioned walkthrough recording for the Signature S1 review. LOCAL STACK ONLY (fictional data). Writes WEBM files to OUT_DIR (default ./walkthrough).
// Every step waits long enough to read; the captions are drawn into the page only while recording (they are not part of the application).
import { chromium, BASE, psql, login } from "./lib.mjs";
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { expandActivation, scrollThrough, collapseActivation } from "./signature-evidence.mjs";
const OUT = process.env.OUT_DIR ?? "walkthrough"; mkdirSync(OUT, { recursive: true });
const EXPO = psql("select id from proj_projects where name like 'Fictional Heritage Expo%' limit 1");
const browser = await chromium.launch();
async function session(name, viewport, theme, script) {
  const dir = `${OUT}/.raw-${name}`;
  const ctx = await browser.newContext({ viewport, colorScheme: theme, recordVideo: { dir, size: viewport } });
  await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
  const p = await ctx.newPage();
  const cap = async (text, ms = 4200) => { await p.evaluate((t) => { let d = document.getElementById("__cap"); if (!d) { d = document.createElement("div"); d.id = "__cap"; d.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:14px;z-index:2147483647;max-width:88vw;background:rgba(10,20,24,.92);color:#fff;font:600 15px/1.35 system-ui,sans-serif;padding:9px 16px;border-radius:10px;text-align:center;pointer-events:none;box-shadow:0 4px 18px rgba(0,0,0,.4)"; document.body.append(d); } d.textContent = t; }, text); await p.waitForTimeout(ms); };
  await login(p, "mgr@e2e.local"); await p.goto(`${BASE}/projects/${EXPO}/delivery`, { waitUntil: "networkidle" }); await p.waitForTimeout(1200);
  await script(p, cap);
  await ctx.close();
  const f = readdirSync(dir).find((x) => x.endsWith(".webm")); renameSync(`${dir}/${f}`, `${OUT}/${name}.webm`);
}
await session("desktop-1366x900", { width: 1366, height: 900 }, "dark", async (p, cap) => {
  await cap("Desktop 1366x900, dark theme: the Projects Tracker for a fictional project");
  await cap("Floating sidebar, top bar, project header, working surface, toolbar and table are separate layers");
  await cap("The priority strip leads with the top blocker and its next action");
  await p.locator(".os-tk-allitems, summary").first().hover().catch(() => {}); await cap("Hover: the strip's breakdown control (All items)", 3000);
  await p.mouse.wheel(0, 380); await cap("Scrolling: the column header stays under the top bar", 4000);
  const a = await expandActivation(p); await cap(`Activation ${a.key} opened (verified: toggle expanded, row open, requirements visible, help popover closed): its requirements are shown in place`, 5000);
  await scrollThrough(p, a.panel); await cap("Scrolling through the opened activation's requirements", 4500);
  await collapseActivation(p, a.key); await cap("Activation closed again", 3000);
  await p.mouse.wheel(0, -600); await p.waitForTimeout(800);
  await cap("Keyboard: Tab moves a visible focus ring through the tabs and controls", 3500);
  for (let i = 0; i < 7; i++) { await p.keyboard.press("Tab"); await p.waitForTimeout(450); } await cap("Focus ring on the current control", 3500);
  await p.locator("button[aria-label^='Switch to']").first().click(); await cap("Theme switched to light: the header becomes luminous, text stays dark", 5500);
  await p.locator(".os-fab-chat").first().click(); await cap("Chat panel open: title and close visible, anchored above the Chat button", 5000);
  await p.keyboard.press("Escape"); await cap("Escape closes Chat and focus returns to the Chat button", 3500);
  if (await p.getByTestId("jarvis-launcher").count()) { await p.getByTestId("jarvis-launcher").click(); await cap("JARVIS (local simulated fixture): panel inside the window", 4500); await p.keyboard.press("Escape"); await cap("Escape closes JARVIS", 3000); }
  await p.setViewportSize({ width: 1024, height: 768 }); await p.waitForTimeout(1200); await cap("Tablet 1024x768 (light): rows stack so the next action reads as a sentence", 6000);
});
await session("phone-390x844", { width: 390, height: 844 }, "light", async (p, cap) => {
  await cap("Phone 390x844, light theme: the first activation starts above 360px", 5000);
  await p.getByTestId("project-details-toggle").click(); await cap("Details control: reference, full title, Team, Feedback, Chat and Manage appear", 5500);
  await p.getByTestId("project-details-toggle").click(); await cap("Collapsed again", 2500);
  const a = await expandActivation(p); await cap(`First activation (${a.key}) expanded: requirements visible below it`, 5000);
  await scrollThrough(p, a.panel); await cap("Scrolling through the requirements", 4000);
  await collapseActivation(p, a.key); await cap("Activation closed", 2500); await p.mouse.wheel(0, -2000); await p.waitForTimeout(600);
  await p.mouse.wheel(0, 500); await cap("Scrolling the list", 3500); await p.mouse.wheel(0, -700); await p.waitForTimeout(700);
  await p.locator(".os-fab-chat").first().click(); await cap("Chat sheet: title and close are inside the window, below the top edge", 5500);
  await p.keyboard.press("Escape"); await cap("Escape closes the sheet", 3000);
});
await browser.close();
console.log("wrote", readdirSync(OUT).filter((f) => f.endsWith(".webm")).join(", "));
