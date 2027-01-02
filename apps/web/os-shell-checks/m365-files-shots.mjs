// Fictional-data screenshots of the Documents tab for the Microsoft 365 files handoff (local stack only; refuses anything but 127.0.0.1).
import { chromium, newPage, login, BASE } from "./lib.mjs";
const OUT = process.env.OUT_DIR ?? "/tmp/shots";
const P = "11111111-1111-4111-8111-1111111111aa";
const b = await chromium.launch();
const results = [];
for (const theme of ["light", "dark"]) for (const [w, h] of [[1280, 900], [390, 844]]) {
  const page = await newPage(b, { width: w, height: h }, theme, w <= 768 ? { hasTouch: true } : {});
  await login(page, "lead@e2e.local");
  await page.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const text = await page.locator("main").innerText();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const has = (s) => text.includes(s);
  results.push({ theme, w, panels: has("Colleagues working on files") && has("Removed files"), removedListed: has("Old site notes.pdf"), restore: has("Restore"), overflow });
  await page.screenshot({ path: `${OUT}/documents-manager-${theme}-${w}.png`, fullPage: true });
  if (w > 800 && theme === "light") {
    // keyboard: Tab to the first Remove button, Enter shows the impact text
    await page.getByRole("button", { name: /^Remove Hall layout/ }).focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    results.push({ step: "impact text after keyboard Enter", shown: (await page.locator("main").innerText()).includes("You can restore it later") });
    await page.screenshot({ path: `${OUT}/documents-remove-impact-${theme}-${w}.png`, fullPage: true });
  }
  await page.context().close();
}
// add and stop a colleague of another company, as the manager, with the keyboard and the mouse
{
  const pg = await newPage(b, { width: 1280, height: 900 }, "light");
  await login(pg, "lead@e2e.local");
  await pg.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  await pg.getByPlaceholder(/at least two letters/i).fill("pol.w");
  await pg.keyboard.press("Enter");                                                     // Find by keyboard
  await pg.getByText("Enginious Local PL").waitFor({ timeout: 8000 });
  const listed = (await pg.locator("main").innerText()).includes("Enginious Local PL");
  await pg.screenshot({ path: `${OUT}/documents-find-colleague-light-1280.png`, fullPage: true });
  await pg.getByRole("button", { name: /^Add pol\.worker to the files/ }).click();
  await pg.getByRole("button", { name: /^Stop pol\.worker working on files/ }).waitFor({ timeout: 8000 });
  results.push({ step: "find (keyboard) and add a colleague of another company", foundWithCompany: listed, addedShown: true });
  await pg.screenshot({ path: `${OUT}/documents-colleague-added-light-1280.png`, fullPage: true });
  // that colleague now sees the project's files and nothing else
  const pw = await newPage(b, { width: 1280, height: 900 }, "light");
  await login(pw, "pol.worker@e2e.local");
  const viaProject = await pw.goto(`${BASE}/projects/${P}`, { waitUntil: "networkidle" });
  results.push({ step: "colleague opens the project page itself", bodyHasName: (await pw.locator("body").innerText()).includes("Fictional Hall Fit-out") });
  await pw.context().close();
  await pg.getByRole("button", { name: /^Stop pol\.worker working on files/ }).click();
  await pg.getByText(/No one outside the project team/).waitFor({ timeout: 8000 });
  results.push({ step: "stop", stopped: true });
  await pg.context().close();
}
// a member (not the manager) sees neither panel nor Remove
const page = await newPage(b, { width: 1280, height: 900 }, "light");
await login(page, "emp@e2e.local");
await page.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
const t = await page.locator("main").innerText();
results.push({ user: "member", panelsHidden: !t.includes("Colleagues working on files") && !t.includes("Removed files"), noRemove: !/\bRemove\b/.test(t), filesShown: t.includes("Hall layout.pdf") });
await page.screenshot({ path: `${OUT}/documents-member-light-1280.png`, fullPage: true });
console.log(JSON.stringify(results, null, 1));
await b.close();
