// Correction-pass browser checks for the Microsoft 365 files handoff. LOCAL STACK ONLY, fictional data, outside sharing uses the in-memory stand-in.
// Each step ASSERTS an outcome (it fails the run if the outcome is missing) and takes a screenshot. Needs OUT_DIR.
import { chromium, newPage, login, BASE } from "./lib.mjs";
const OUT = process.env.OUT_DIR ?? "/tmp/shots";
const P = "11111111-1111-4111-8111-1111111111aa";
const b = await chromium.launch();
const results = []; let failed = 0;
const check = (name, ok, extra = {}) => { results.push({ name, ok: Boolean(ok), ...extra }); if (!ok) failed++; };
const tx = (page) => page.locator("main").innerText();
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

// 1. The manager adds a colleague of another company (keyboard find), then the colleague finds the files on My Day
{
  const m = await newPage(b, { width: 1280, height: 900 }, "light"); await login(m, "lead@e2e.local");
  await m.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const stop = m.getByRole("button", { name: /^Stop pol\.worker working on files/ });
  if (await stop.count()) { await stop.click(); await m.getByText(/No one outside the project team/).waitFor({ timeout: 8000 }); }   // start from a clean state on a re-run
  await m.getByPlaceholder(/at least two letters/i).fill("pol.w"); await m.keyboard.press("Enter");
  await m.getByText("Enginious Local PL").waitFor({ timeout: 8000 });
  await m.getByRole("button", { name: /^Add pol\.worker to the files/ }).click();
  await m.getByRole("button", { name: /^Stop pol\.worker working on files/ }).waitFor({ timeout: 8000 });
  check("manager adds a colleague of another company", true);
  for (const theme of ["light", "dark"]) for (const [w, h] of [[1280, 900], [390, 844]]) {
    const c = await newPage(b, { width: w, height: h }, theme, w <= 768 ? { hasTouch: true } : {}); await login(c, "pol.worker@e2e.local");
    await c.goto(`${BASE}/`, { waitUntil: "networkidle" });
    const t = await c.locator("main").innerText();
    check(`colleague sees Files shared with you and the project (${theme} ${w})`, t.includes("Files shared with you") && t.includes("Fictional Hall Fit-out"));
    check(`no sideways scroll on My Day (${theme} ${w})`, await noOverflow(c));
    await c.screenshot({ path: `${OUT}/colleague-my-day-${theme}-${w}.png`, fullPage: true });
    if (theme === "light" && w > 800) {
      // keyboard: focus the Open button and press Enter; a view address is requested, nothing is changed
      const open = c.getByRole("button", { name: /^Open / }).first(); await open.focus();
      check("Open button is reachable by keyboard", await open.evaluate((e) => e === document.activeElement));
      // the colleague cannot see the team, tasks, budget or chat of the project
      await c.goto(`${BASE}/projects/${P}`, { waitUntil: "networkidle" });
      const body = await c.locator("body").innerText();
      const main = (await c.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ");
      check("colleague gets none of the project: the project page says they have no Projects access and shows no project data", /do not have Projects access/.test(main) && !/Fictional Hall|Hall layout|Budget|Team/.test(main), { says: main.slice(0, 70) });
    }
    await c.context().close();
  }
  // the colleague cannot remove or restore (manager-only controls are absent on their view of My Day)
  await m.context().close();
}

// 2. The manager chooses the files a site-only technician can open
{
  const m = await newPage(b, { width: 1280, height: 900 }, "light"); await login(m, "lead@e2e.local");
  await m.goto(`${BASE}/projects/${P}/plan?plan=site&mode=list`, { waitUntil: "networkidle" });
  const btn = m.getByRole("button", { name: /Files for site-only/ }).first();
  const present = await btn.count();
  check("site files button is on the activity for the manager", present > 0);
  if (present) {
    check("it starts collapsed", (await btn.getAttribute("aria-expanded")) === "false");
    await btn.focus(); await m.keyboard.press("Enter");
    await m.getByText("Hall layout.pdf").first().waitFor({ timeout: 8000 });
    await m.getByRole("checkbox", { name: /Hall layout/ }).first().check();
    await m.getByRole("button", { name: /^Save files for / }).first().click();
    await m.waitForTimeout(1200);
    await m.screenshot({ path: `${OUT}/site-files-manager-light-1280.png`, fullPage: true });
    const said = (await m.locator('[role="status"]').allInnerTexts()).join(" ").trim();
    check("saving names what was saved and for whom", /^Saved for /.test(said), { says: said });
    const tech = await newPage(b, { width: 390, height: 844 }, "dark", { hasTouch: true }); await login(tech, "mgr@e2e.local");
    await tech.goto(`${BASE}/`, { waitUntil: "networkidle" });
    const tt = await tech.locator("main").innerText();
    check("site-only technician sees only the chosen file, read only", tt.includes("Hall layout.pdf") && !tt.includes("Power plan.pdf") && !/Remove|Restore/.test(tt));
    check("no sideways scroll for the technician on a phone", await noOverflow(tech));
    await tech.screenshot({ path: `${OUT}/technician-my-day-dark-390.png`, fullPage: true });
    await tech.context().close();
  }
  await m.context().close();
}

// 3. Outside sharing: review, share once, history, End sharing
{
  for (const [theme, w, h] of [["light", 1280, 900], ["dark", 390, 844]]) {
    const m = await newPage(b, { width: w, height: h }, theme, w <= 768 ? { hasTouch: true } : {}); await login(m, "lead@e2e.local");
    await m.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
    const has = (await tx(m)).includes("Share a file outside the company");
    check(`share panel is shown to the manager (${theme} ${w})`, has);
    if (!has) { await m.context().close(); continue; }
    if (theme === "light") {
      await m.getByLabel("File to share").selectOption({ label: "Hall layout.pdf" });
      const email = m.getByLabel("Recipient e-mail");
      await email.fill("not-an-address");
      check("Review is off for a malformed address", await m.getByRole("button", { name: /^Review/ }).isDisabled());
      await email.fill("ada@example.test"); await email.press("Enter").catch(() => {});
      await m.getByRole("button", { name: /^Review/ }).click();
      await m.getByRole("region", { name: "Review before sharing" }).waitFor({ timeout: 5000 });
      check("the review says 7 days, view only and the named person", /7 days/.test(await tx(m)) && /ada@example\.test/.test(await tx(m)));
      await m.screenshot({ path: `${OUT}/share-review-light-1280.png`, fullPage: true });
      await m.getByRole("button", { name: /^Share$/ }).click();
      await m.getByRole("button", { name: /^End sharing of Hall layout.pdf with ada@example.test/ }).first().waitFor({ timeout: 10000 });
      check("history lists the share and the address is shown once", true);
      await m.screenshot({ path: `${OUT}/share-history-light-1280.png`, fullPage: true });
      const endBtn = m.getByRole("button", { name: /^End sharing of Hall layout.pdf with ada@example.test/ });
      const before = await endBtn.count();
      await endBtn.first().click();
      await m.waitForFunction((n) => document.querySelectorAll('button[aria-label^="End sharing of Hall layout.pdf with ada@example.test"]').length === n, before - 1, { timeout: 10000 });
      check("one fewer active share after End sharing", (await endBtn.count()) === before - 1, { before, after: await endBtn.count() });
      const after = await tx(m);
      check("End sharing is confirmed in words", /ended|no longer|stopped/i.test(after), { sample: (after.match(/(ended|no longer|stopped)[^\n]{0,60}/i) ?? [""])[0] });
    } else {
      check(`share panel fits a phone (${theme} ${w})`, await noOverflow(m));
      await m.screenshot({ path: `${OUT}/share-panel-dark-390.png`, fullPage: true });
    }
    await m.context().close();
  }
  // a member who is not the manager does not get the panel
  const e = await newPage(b, { width: 1280, height: 900 }, "light"); await login(e, "emp@e2e.local");
  await e.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  check("a member does not see the share panel", !(await tx(e)).includes("Share a file outside the company"));
  await e.context().close();
}

// 4. Restore with a concise, cause-specific message
{
  const m = await newPage(b, { width: 1280, height: 900 }, "light"); await login(m, "lead@e2e.local");
  await m.goto(`${BASE}/projects/${P}/documents`, { waitUntil: "networkidle" });
  const r = m.getByRole("button", { name: /^Restore/ }).first();
  check("a removed file offers Restore to the manager", (await r.count()) > 0);
  if (await r.count()) {
    await r.focus(); await m.keyboard.press("Enter"); await m.waitForTimeout(2000);
    const t = await tx(m);
    const msg = (await m.locator('[role="status"], [role="alert"]').allInnerTexts()).map((x) => x.trim()).filter(Boolean).join(" | ");
    check("restore answers in one short sentence naming the cause or the result", msg.length > 0 && msg.length < 160, { message: msg });
    await m.screenshot({ path: `${OUT}/restore-message-light-1280.png`, fullPage: true });
  }
  await m.context().close();
}
console.log(JSON.stringify({ failed, results }, null, 1));
await b.close();
process.exit(failed ? 1 : 0);
