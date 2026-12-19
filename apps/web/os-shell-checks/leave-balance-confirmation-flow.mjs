// Confirm leave balances (LOCAL STACK ONLY; see README.md). Fictional data only. Drives the real UI against the production build:
//   A. onboarding at 390px touch: add an employee, open the Leave tab step, confirm 0 and 0 in one action, refresh, status persists, nothing posted to a ledger
//   B. profile correction at desktop AND 390px: an existing employee with an old opening balance and a manual adjustment confirms a figure (signed difference shown,
//      reason required, reload keeps it), then a superseding correction; the Leave card and the directory filter show it; Approvals still loads
import { chromium, newPage, login, BASE, psql as sql } from "./lib.mjs";
import { mkdirSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/lvshots";
mkdirSync(SHOTS, { recursive: true });
const AE = "00000000-0000-4000-8000-00000000a001";
const PHONE = { width: 390, height: 844 }; const DESK = { width: 1280, height: 900 };
const browser = await chromium.launch();
let page = null; let fails = 0; let passes = 0;
const as = async (email, viewport) => { if (page) await page.context().close(); page = await newPage(browser, viewport, "dark", viewport.width < 600 ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}); await login(page, `${email}@e2e.local`); };
const step = async (name, fn) => { try { await fn(); passes++; console.log("PASS", name); } catch (e) { fails++; console.log("FAIL", name, "::", String(e.message).split("\n")[0]); await page?.screenshot({ path: `${SHOTS}/fail-${name.replace(/\W+/g, "_").slice(0, 44)}.png`, fullPage: true }).catch(() => {}); } };
const one = (q) => sql(q).split("\n")[0];
const go = async (p) => { await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" }); };
const body = async () => (await page.locator("body").innerText()).replace(/\s+/g, " ");
const noHScroll = async (w) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); if (o.sw > o.cw + 1) throw new Error(`${w}: horizontal scroll ${o.sw} > ${o.cw}`); };
const until = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - t > ms) throw new Error(`condition not met: ${String(fn).slice(0, 100)}`); await new Promise((r) => setTimeout(r, 300)); } };
const smallTargets = async (scope) => scope.evaluate((root) => [...root.querySelectorAll("button, a[href], input[type=checkbox], input[type=radio]")].filter((e) => e.offsetParent !== null).map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent || e.getAttribute("aria-label") || e.id || "").trim().slice(0, 30), h: Math.round(r.height), w: Math.round(r.width) }; }).filter((x) => x.h < 40 && x.w < 40));
const TAG = `${Date.now()}`.slice(-6);

// ---------- A. onboarding at 390px touch ----------
await as("hr1", PHONE);
let NEW = "";
await step("A1 onboarding: Add employee (identity and job only) creates the record without any balance field and balances are pending", async () => {
  await go("/employees/new");
  await page.locator("#companyId").selectOption(AE); await page.getByTestId("onboarding-summary").waitFor();
  await page.locator("#firstName").fill(`Lbc${TAG}`); await page.locator("#lastName").fill("Starter"); await page.locator("#jobTitle").fill("Technician");
  await page.locator("#hireDate").fill(one("select current_date::text"));
  if (await page.locator("#openingAnnualLeaveDays").count()) throw new Error("the creation form still takes opening balances");
  await page.getByRole("button", { name: /^Create employee/ }).click();
  await page.waitForURL(/\/employees\/[0-9a-f-]{36}/, { timeout: 20000 });
  NEW = page.url().match(/employees\/([0-9a-f-]{36})/)[1];
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}'`) !== "0") throw new Error("creation wrote a confirmation");
  if (one(`select count(*) from leave_ledger where employee_id='${NEW}'`) !== "0" || one(`select count(*) from comp_day_ledger where employee_id='${NEW}'`) !== "0") throw new Error("creation wrote a ledger row");
});
await step("A2 onboarding: the Leave tab shows the card with hire date, country, balances, pending requests, and a one-tap Confirm 0 and 0 for a fresh starter", async () => {
  await go(`/employees/${NEW}?tab=leave&step=opening-balances`);
  await page.getByTestId("opening-balances-card").waitFor();
  const t = await body();
  for (const re of [/Hire date/i, /Pending/, /Recovery/i]) if (!re.test(t)) throw new Error(`missing ${re}: ${t.slice(0, 300)}`);
  await page.screenshot({ path: `${SHOTS}/A-phone-card.png`, fullPage: true });
  await noHScroll("the confirm card");
  const small = await smallTargets(page.getByTestId("opening-balances-card"));
  if (small.length) throw new Error(`touch targets under 40px: ${JSON.stringify(small)}`);
});
await step("A3 onboarding: Confirm 0 and 0 -> preview (difference 0, nothing to post) -> deliberate confirmation -> saved; refresh shows Confirmed", async () => {
  await page.getByTestId("fresh-start-shortcut").click();
  await page.getByTestId("preview-submit").click();
  await page.getByTestId("confirm-preview").waitFor();
  const t = await body();
  if (!/not subtracted again|already deducted/i.test(t)) throw new Error("the already-deducted statement is missing");
  if (/approve a real request/i.test(t) === false && /test/i.test(t) && /approv/i.test(t) === false) throw new Error("no safe-testing wording");
  await page.screenshot({ path: `${SHOTS}/A-phone-preview.png`, fullPage: true });
  await noHScroll("the preview");
  const u = page.getByTestId("confirm-understood"); if (await u.count()) await u.check();
  const reason = page.getByTestId("confirm-reason"); if (await reason.count() && await reason.isVisible()) await reason.fill("New starter, nothing carried in");
  await page.getByTestId("confirm-submit").click();
  await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}' and status='current'`) === "2");
  await page.getByTestId("confirm-saved").waitFor();
  await go(`/employees/${NEW}?tab=leave`);
  const s = await page.getByTestId("status-overall").innerText(); if (!/Confirmed/i.test(s)) throw new Error(`status after refresh: ${s}`);
  if (one(`select count(*) from leave_ledger where employee_id='${NEW}' and reference_type='balance_confirmation'`) !== "0" && one(`select coalesce(sum(amount_days),0)::text from leave_ledger where employee_id='${NEW}'`) !== "0.00") throw new Error("unexpected annual posting for a UAE starter");
  if (one(`select count(*) from comp_day_ledger where employee_id='${NEW}'`) !== "0") throw new Error("a Recovery row was posted for 0/0");
  await page.screenshot({ path: `${SHOTS}/A-phone-confirmed.png`, fullPage: true });
});
await step("A4 reopen the Leave tab after a saved 0/0: no repeat shortcut is offered, the correction UI is, one real correction posts exactly one linked entry, and a real double submit makes one", async () => {
  await go(`/employees/${NEW}?tab=leave&step=opening-balances`);
  await page.getByTestId("opening-balances-card").waitFor();
  if (await page.getByTestId("fresh-start-shortcut").count()) throw new Error("the fresh 0/0 shortcut is offered again after a saved confirmation");
  await page.getByTestId("correct-heading").waitFor();
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}'`) !== "2") throw new Error("more than one confirmation per kind before the correction");
  await page.getByTestId("annual-figure").fill("2");
  await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
  if (!/\+2/.test(await page.getByTestId("preview-annual-difference").innerText())) throw new Error("difference not +2");
  await page.getByTestId("confirm-reason").fill("Two days carried in from the previous employer, documented");
  await page.getByTestId("confirm-understood").check();
  await page.getByTestId("confirm-submit").dblclick();   // a real repeated submit
  await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}' and leave_kind='annual' and status='superseded'`) === "1");
  await page.waitForTimeout(800);
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}' and leave_kind='annual'`) !== "2") throw new Error("a repeated submit made more than one correction");
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}' and leave_kind='recovery' and status='current'`) !== "1") throw new Error("the untouched Recovery confirmation changed");
  const rows = sql(`select amount_days::text || ':' || (reference_id = (select id from leave_balance_confirmations where employee_id='${NEW}' and leave_kind='annual' and status='current'))::text from leave_ledger where employee_id='${NEW}'`).split("\n");
  if (rows.length !== 1 || rows[0] !== "2.00:true") throw new Error(`expected exactly one linked +2 row: ${rows.join("|")}`);
  if (one(`select count(*) from comp_day_ledger where employee_id='${NEW}'`) !== "0") throw new Error("a Recovery row appeared");
});

// ---------- B. profile correction (existing employee with history) ----------
async function profileCorrection(label, viewport, who) {
  await as("hr1", viewport);
  const emp = one(`select id from employees where employee_number='${who}'`);
  await step(`B1 ${label}: facts show the old opening balance and adjustment as evidence; status is Pending`, async () => {
    await go(`/employees/${emp}?tab=leave&step=opening-balances`);
    await page.getByTestId("opening-balances-card").waitFor();
    const s = await page.getByTestId("status-overall").innerText(); if (!/Pending/i.test(s)) throw new Error(`expected Pending: ${s}`);
    await page.screenshot({ path: `${SHOTS}/B-${label}-before.png`, fullPage: true });
  });
  await step(`B2 ${label}: Annual 12 and Recovery equal to the shared figure: preview shows the exact signed difference and what automation does next`, async () => {
    const net = one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`);
    await page.getByTestId("annual-figure").fill("12");
    const spend = (await page.getByTestId("fact-recovery-spendable").innerText()).match(/-?\d+(\.\d+)?/)?.[0];
    await page.getByTestId("recovery-figure").fill(spend);
    await page.getByTestId("preview-submit").click();
    await page.getByTestId("confirm-preview").waitFor();
    const diff = await page.getByTestId("preview-annual-difference").innerText();
    const expected = 12 - Number(net);
    if (!diff.includes(String(Math.abs(expected))) ) throw new Error(`difference "${diff}" vs ${expected}`);
    if (!/^\s*[+−-]/.test(diff.trim()) && expected !== 0) throw new Error(`difference not signed: ${diff}`);
    const recDiff = await page.getByTestId("preview-recovery-difference").innerText(); if (!/0/.test(recDiff)) throw new Error(`recovery difference: ${recDiff}`);
    if (!(await page.getByTestId("preview-annual-next").innerText()).trim()) throw new Error("what happens next is missing");
    await page.screenshot({ path: `${SHOTS}/B-${label}-preview.png`, fullPage: true });
    if (viewport.width < 600) await noHScroll("the preview");
  });
  await step(`B3 ${label}: a reason is required; saving posts ONLY the difference as one linked entry; old rows untouched; the Leave card shows 12`, async () => {
    const before = one(`select md5(string_agg(id::text||amount_days::text||entry_type::text, '|' order by id)) from leave_ledger where employee_id='${emp}'`);
    const compBefore = one(`select count(*) from comp_day_ledger where employee_id='${emp}'`);
    const netBefore = one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`);
    await page.getByTestId("confirm-submit").click(); await page.waitForTimeout(800);
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${emp}'`) !== "0") throw new Error("saved without the deliberate confirmation / reason");
    await page.getByTestId("confirm-reason").fill("HR checked the paper register");
    await page.getByTestId("confirm-understood").check();
    await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and status='current'`) === "2");
    const after = one(`select md5(string_agg(id::text||amount_days::text||entry_type::text, '|' order by id)) from leave_ledger where employee_id='${emp}' and reference_type is distinct from 'balance_confirmation'`);
    if (before !== after) throw new Error("existing ledger rows changed");
    if (one(`select count(*) from leave_ledger where employee_id='${emp}' and reference_type='balance_confirmation'`) !== "1") throw new Error("expected exactly one linked posting");
    if (one(`select sum(amount_days)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`) !== "12") throw new Error("annual balance is not 12");
    if (one(`select count(*) from comp_day_ledger where employee_id='${emp}'`) !== compBefore) throw new Error("recovery rows changed on an exact match");
    const linked = sql(`select amount_days::text || ':' || (reference_id = (select id from leave_balance_confirmations where employee_id='${emp}' and leave_kind='annual' and status='current'))::text from leave_ledger where employee_id='${emp}' and reference_type='balance_confirmation'`);
    const expectedDelta = (12 - Number(netBefore)).toFixed(2);
    if (linked !== `${expectedDelta}:true`) throw new Error(`linked ledger row "${linked}" vs "${expectedDelta}:true"`);
    await go(`/employees/${emp}?tab=leave`);
    const cardText = await page.getByTestId("annual-card-status").evaluate((el) => { let n = el; while (n && !/\d+(\.\d+)? days/.test(n.innerText ?? "")) n = n.parentElement; return n ? (n.innerText.match(/\d+(\.\d+)? days/) ?? [""])[0] : ""; });
    if (cardText !== "12 days") throw new Error(`the Annual card shows "${cardText}", not "12 days"`);
    if (!/Confirmed/i.test(await page.getByTestId("annual-card-status").innerText())) throw new Error("the Annual card badge is not Confirmed");
    if (!/Confirmed/i.test(await page.getByTestId("status-overall").innerText())) throw new Error("status not Confirmed after refresh");
    await page.screenshot({ path: `${SHOTS}/B-${label}-after.png`, fullPage: true });
  });
  await step(`B4 ${label}: a superseding correction (12 -> 11) posts -1 once, keeps the earlier confirmation as history, never grants twice`, async () => {
    await go(`/employees/${emp}?tab=leave&step=opening-balances`);
    await page.getByTestId("annual-figure").fill("11");
    const spend = (await page.getByTestId("fact-recovery-spendable").innerText()).match(/-?\d+(\.\d+)?/)?.[0];
    await page.getByTestId("recovery-figure").fill(spend);
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    await page.getByTestId("confirm-reason").fill("Typing mistake in the first figure");
    await page.getByTestId("confirm-understood").check(); await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and leave_kind='annual' and status='superseded'`) === "1");
    if (one(`select sum(amount_days)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`) !== "11") throw new Error("annual balance is not 11");
    if (one(`select count(*) from leave_ledger where employee_id='${emp}' and reference_type='balance_confirmation'`) !== "2") throw new Error("expected two linked postings (12 then -1)");
    await go(`/employees/${emp}?tab=leave`);
    if (!(await page.getByTestId("confirmation-history").count())) throw new Error("history is not shown");
    await page.screenshot({ path: `${SHOTS}/B-${label}-correction.png`, fullPage: true });
  });
  await step(`B5 ${label}: directory filter and Approvals still load (no could-not-load)`, async () => {
    await go("/employees?balances=confirmed");
    if (!(await body()).includes(who)) throw new Error("the confirmed filter does not list the employee");
    if (/could not load/i.test(await body())) throw new Error("directory says could not load");
    await go("/employees?balances=pending"); if (/could not load/i.test(await body())) throw new Error("pending filter says could not load");
    await go("/approvals"); if (/could not load/i.test(await body())) throw new Error("approvals says could not load");
    await page.screenshot({ path: `${SHOTS}/B-${label}-directory.png`, fullPage: true });
  });
}
// two existing employees with an old opening balance and a manual adjustment (fictional, written straight into the throwaway DB as the owner's import would have)
const mk = (n) => {
  const id = one(`insert into employees (company_id, first_name, last_name, employee_number, job_title, hire_date, country_code, employment_status, created_at) values ('${AE}','Old${n}${TAG}','History','LB${n}${TAG}','Tech',(current_date - 800),'AE','active', now() - interval '800 days') returning id`);
  sql(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ('${id}','annual',(current_date-700),'adjustment',10,'opening_balance','old opening','00000000-0000-0000-0000-000000000000'),('${id}','annual',(current_date-300),'adjustment',-1,null,'old manual adjustment','00000000-0000-0000-0000-000000000000')`);
  sql(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, created_by) values ('${id}',(current_date-700),'earned',25,'opening_balance','manual_adjustment','00000000-0000-0000-0000-000000000000')`);
  return `LB${n}${TAG}`;
};
const D = mk(1); const P = mk(2);
await profileCorrection("desktop", DESK, D);
await profileCorrection("phone390", PHONE, P);

// ---------- C. delayed preview: an edit made while the preview is loading discards that reply ----------
async function delayedPreview(label, viewport, who) {
  await as("hr1", viewport);
  const emp = one(`select id from employees where employee_number='${who}'`);
  await step(`C ${label}: a preview reply that arrives after an edit is discarded and nothing is saved; a fresh preview then saves exactly the edited figure`, async () => {
    await go(`/employees/${emp}?tab=leave&step=opening-balances`);
    await page.getByTestId("opening-balances-card").waitFor();
    const spend = (await page.getByTestId("fact-recovery-spendable").innerText()).match(/-?\d+(\.\d+)?/)?.[0];
    await page.getByTestId("annual-figure").fill("12");
    await page.getByTestId("recovery-figure").fill(spend);
    let held = 0;
    await page.route("**/*", async (route) => {
      const r = route.request();
      if (r.method() === "POST" && r.headers()["next-action"]) { held++; await new Promise((x) => setTimeout(x, 3000)); }
      await route.continue();
    });
    await page.getByTestId("preview-submit").click();
    await page.waitForTimeout(500);
    await page.getByTestId("annual-figure").fill("11");
    await page.waitForTimeout(4000);
    if (held < 1) throw new Error("the preview request was never delayed, the test proved nothing");
    if (await page.getByTestId("confirm-preview").count()) throw new Error("the stale preview (12) was shown after the figure changed to 11");
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${emp}'`) !== "0") throw new Error("something was saved from a discarded preview");
    await page.unroute("**/*");
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    if (!/11/.test(await page.getByTestId("confirm-preview").innerText())) throw new Error("fresh preview does not show 11");
    await page.getByTestId("confirm-reason").fill("Register says 11");
    await page.getByTestId("confirm-understood").check(); await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and status='current'`) === "2");
    if (one(`select sum(amount_days)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`) !== "11") throw new Error("annual balance is not 11");
  });
}

// ---------- D. lapsed Recovery classification ----------
async function lapsedClassification(label, viewport, who) {
  await as("hr1", viewport);
  const emp = one(`select id from employees where employee_number='${who}'`);
  const spendable = () => one(`select comp_day_spendable('${emp}')::float8`);
  await step(`D1 ${label}: Recovery 30 on 25 undated keeps the shortfall as +5 undated, with its explicit acknowledgement`, async () => {
    await go(`/employees/${emp}?tab=leave&step=opening-balances`);
    await page.getByTestId("opening-balances-card").waitFor();
    await page.getByTestId("annual-figure").fill(String(one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`)));
    await page.getByTestId("recovery-figure").fill("30");
    await page.getByTestId("recovery-unclassified").check();
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    await page.getByTestId("confirm-reason").fill("Register says 30, dates unknown");
    await page.getByTestId("confirm-understood").check(); await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and leave_kind='recovery' and status='current'`) === "1");
    if (spendable() !== "30") throw new Error(`spendable is ${spendable()}, expected 30`);
  });
  await step(`D2 ${label}: classify the 5 imported days as 3 valid + 2 lapsed: the preview shows 30 -> 28, the lapsed part needs its own tick, and the result stays 28`, async () => {
    await go(`/employees/${emp}?tab=leave`);
    if (!(await page.getByTestId("unclassified-credits").isVisible().catch(() => false))) await page.locator("summary", { hasText: "Confirm leave balances" }).first().click();
    const box = page.getByTestId("unclassified-credits"); await box.waitFor();
    const five = box.locator("form", { hasText: /^\s*5 days? Recovery Leave without dates/ }).first();
    const fid = await five.getAttribute("data-testid");
    const T = (x) => page.getByTestId(`${fid}-${x}`);
    const d = (n) => one(`select (current_date + (${n}))::text`);
    await T("days-0").fill("3"); await T("earned-0").fill(d(-30)); await T("expiry-0").fill(d(300));
    await page.getByRole("button", { name: "Add a row" }).last().click();
    await T("days-1").fill("2"); await T("earned-1").fill(d(-400)); await T("expiry-1").fill(d(-10));
    await T("preview-btn").click(); await T("review").waitFor();
    if ((await T("part-0").getAttribute("data-lapsed")) !== "false") throw new Error("part 1 marked lapsed");
    if ((await T("part-1").getAttribute("data-lapsed")) !== "true") throw new Error("part 2 not marked lapsed");
    const b = (await T("spendable-before").innerText()).match(/\d+(\.\d+)?/)?.[0]; const a = (await T("spendable-after").innerText()).match(/\d+(\.\d+)?/)?.[0];
    if (b !== "30" || a !== "28") throw new Error(`spendable ${b} -> ${a}, expected 30 -> 28`);
    await T("reason").fill("Dates found in the paper file");
    await T("save").click(); await page.waitForTimeout(800);
    if (!(await T("error").count())) throw new Error("saved without ticking the lapsed part");
    await T("ack-1").check();
    await T("save").click();
    await until(async () => (await page.getByTestId("unclassified-credits").count()) === 0 || !(await body()).includes("5 days Recovery Leave without dates"));
    await page.screenshot({ path: `${SHOTS}/D-${label}-classified.png`, fullPage: true });
  });
  await step(`D3 ${label}: spendable is 28 after the save, after a second visit and after the expiry sweep in preview mode; no duplicate rows; the 25 undated rights remain; Annual confirmation is untouched`, async () => {
    const s1 = Number(spendable());
    await go(`/employees/${emp}?tab=leave`);
    const res = await fetch(`${BASE}/api/cron/comp-day-expiry?mode=preview`, { headers: { authorization: "Bearer local" } });
    if (res.status !== 200) throw new Error(`preview route ${res.status}`);
    await go(`/employees/${emp}?tab=leave`);
    const s2 = Number(spendable());
    if (s1 !== 28 || s2 !== 28) throw new Error(`spendable ${s1} / ${s2}, expected 28 / 28`);
    if (one(`select count(*) from comp_day_ledger where employee_id='${emp}' and entry_type='earned' and expiry_date is null`) < "1") throw new Error("the 25 undated rights are gone");
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and leave_kind='annual' and status='current'`) !== "1") throw new Error("annual confirmation changed");
    if (one(`select count(*) - count(distinct (id)) from comp_day_ledger where employee_id='${emp}'`) !== "0") throw new Error("duplicate rows");
  });
}
const Q = mk(3); const R = mk(4);
await delayedPreview("desktop", DESK, R);
await lapsedClassification("desktop", DESK, Q);
await browser.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
