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
const step = async (name, fn) => { try { await fn(); passes++; console.log("PASS", name); } catch (e) { fails++; console.log("FAIL", name, "::", String(e.message).split("\n").slice(0, 3).join(" ").slice(0, 400)); await page?.screenshot({ path: `${SHOTS}/fail-${name.replace(/\W+/g, "_").slice(0, 44)}.png`, fullPage: true }).catch(() => {}); } };
const one = (q) => sql(q).split("\n")[0];
const go = async (p) => { await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" }); };
const body = async () => (await page.locator("body").innerText()).replace(/\s+/g, " ");
const noHScroll = async (w) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); if (o.sw > o.cw + 1) throw new Error(`${w}: horizontal scroll ${o.sw} > ${o.cw}`); };
const until = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - t > ms) throw new Error(`condition not met: ${String(fn).slice(0, 100)}`); await new Promise((r) => setTimeout(r, 300)); } };
const smallTargets = async (scope) => scope.evaluate((root) => [...root.querySelectorAll("button, a[href], input[type=checkbox], input[type=radio]")].filter((e) => e.offsetParent !== null).map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent || e.getAttribute("aria-label") || e.id || "").trim().slice(0, 30), h: Math.round(r.height), w: Math.round(r.width) }; }).filter((x) => x.h < 40 && x.w < 40));
const TAG = `${Date.now()}`.slice(-6);


// ---------- CORRECTION (combined integration): a changed figure is PREPARED by one HR Admin and APPROVED by a second one (HR Batch 1, row 94). The owner setting stays ON (checked below, never switched). ----------
const SECOND = "hr";          // the second eligible HR Admin of the UAE company (hr@e2e.local); the preparer is hr1@e2e.local
const ledgerRows = (emp) => one(`select count(*) from leave_ledger where employee_id='${emp}' and reference_type='balance_confirmation'`);
const reviewCount = (emp, status) => one(`select count(*) from leave_balance_change_reviews where employee_id='${emp}' and status='${status}'`);
const fillFigures = async (annual, recovery, unclassified) => {
  await page.getByTestId("annual-figure").fill(String(annual));
  if (recovery === true) { const spend = (await page.getByTestId("fact-recovery-spendable").innerText()).match(/-?\d+(\.\d+)?/)?.[0]; await page.getByTestId("recovery-figure").fill(spend); }
  else if (recovery !== false && recovery !== undefined) await page.getByTestId("recovery-figure").fill(String(recovery));
  if (unclassified) await page.getByTestId("recovery-unclassified").check();
};
/** hr1 prepares a changed figure: preview, reason required, a REPEATED send makes ONE waiting review, nothing is posted, the preparer cannot confirm it. */
async function prepareChange(emp, viewport, annual, recoveryFromFacts, reason, unclassified = false) {
  await as("hr1", viewport);
  await go(`/employees/${emp}?tab=leave&step=opening-balances`); await page.getByTestId("opening-balances-card").waitFor();
  await fillFigures(annual, recoveryFromFacts, unclassified);
  await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
  if (!(await page.getByTestId("review-needed").count())) throw new Error("a changed figure did not say it goes to a second reviewer");
  if (await page.getByTestId("confirm-submit").count()) throw new Error("a changed figure offers a direct confirm instead of sending to a second reviewer");
  const before = { ledger: ledgerRows(emp), confs: one(`select count(*) from leave_balance_confirmations where employee_id='${emp}'`), cur: one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and status='current'`) };
  await page.getByTestId("confirm-send-review").click(); await page.waitForTimeout(800);
  if (reviewCount(emp, "waiting") !== "0") throw new Error("sent without the reason and the deliberate tick");
  await page.getByTestId("confirm-reason").fill(reason); { const ref = page.getByTestId("confirm-reference"); if (await ref.count() && await ref.isVisible()) await ref.fill("Paper register page 14, fictional"); } await page.getByTestId("confirm-understood").check();
  await page.getByTestId("confirm-send-review").dblclick();        // a real repeated send
  await page.getByTestId("confirm-sent-for-review").waitFor();
  await until(() => reviewCount(emp, "waiting") === "1"); await page.waitForTimeout(800);
  if (reviewCount(emp, "waiting") !== "1") throw new Error("a repeated send made more than one waiting review");
  if (ledgerRows(emp) !== before.ledger) throw new Error("an entry was posted before the second reviewer");
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${emp}'`) !== before.confs || one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and status='current'`) !== before.cur) throw new Error("a confirmation changed before the second reviewer");
  // the same person cannot confirm it: the preview says so and offers neither button
  await go(`/employees/${emp}?tab=leave&step=opening-balances`); await page.getByTestId("opening-balances-card").waitFor();
  await fillFigures(annual, recoveryFromFacts, unclassified); await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
  if (!(await page.getByTestId("review-own").count())) throw new Error("the preparer is not told that a different HR Admin must confirm");
  if (await page.getByTestId("confirm-submit").count() || await page.getByTestId("confirm-send-review").count()) throw new Error("the preparer is offered a confirm button for their own change");
  if (ledgerRows(emp) !== before.ledger) throw new Error("an entry was posted by the preparer");
  return before;
}
/** The second HR Admin enters the same figure, sees they are approving, confirms (double click): one linked entry. */
async function approveChange(emp, viewport, annual, recoveryFromFacts, expectedDelta, before, unclassified = false) {
  const approved0 = Number(reviewCount(emp, "approved"));
  await as(SECOND, viewport);
  await go(`/employees/${emp}?tab=leave&step=opening-balances`); await page.getByTestId("opening-balances-card").waitFor();
  await fillFigures(annual, recoveryFromFacts, unclassified); await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
  if (!(await page.getByTestId("review-approving").count())) throw new Error("the second reviewer is not told they are approving");
  const r = page.getByTestId("confirm-reason"); if (await r.count() && await r.isVisible()) await r.fill("Checked against the record named in the reference");
  { const ref = page.getByTestId("confirm-reference"); if (await ref.count() && await ref.isVisible() && !(await ref.inputValue())) await ref.fill("Paper register page 14, fictional"); }
  const u = page.getByTestId("confirm-understood"); if (await u.count()) await u.check();
  await page.getByTestId("confirm-submit").dblclick();             // a real repeated confirm
  await until(() => Number(reviewCount(emp, "approved")) === approved0 + 1); await page.waitForTimeout(800);
  if (Number(reviewCount(emp, "approved")) !== approved0 + 1 || reviewCount(emp, "waiting") !== "0") throw new Error("the review is not approved exactly once");
  if (expectedDelta !== null && Number(ledgerRows(emp)) !== Number(before.ledger) + 1) throw new Error(`expected exactly one new linked entry: before ${before.ledger}, now ${ledgerRows(emp)}`);
  const last = expectedDelta === null ? null : sql(`select amount_days::text || ':' || (reference_id = (select id from leave_balance_confirmations where employee_id='${emp}' and leave_kind='annual' and status='current'))::text from leave_ledger where employee_id='${emp}' and reference_type='balance_confirmation' order by created_at desc, id desc limit 1`);
  if (expectedDelta !== null && last !== `${Number(expectedDelta).toFixed(2)}:true`) throw new Error(`last linked ledger row "${last}" vs "${Number(expectedDelta).toFixed(2)}:true"`);
  // approver and preparer are two different people
  if (one(`select count(*) from leave_balance_change_reviews where employee_id='${emp}' and status='approved' and decided_by = prepared_by`) !== "0") throw new Error("the same person prepared and decided the review");
  // a repeat of the same figure now changes nothing
  await go(`/employees/${emp}?tab=leave&step=opening-balances`); await fillFigures(annual, recoveryFromFacts, false); await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
  if (!/\b0\b/.test(await page.getByTestId("preview-annual-difference").innerText())) throw new Error("a repeat of the same figure still shows a difference");
  if (expectedDelta !== null && Number(ledgerRows(emp)) !== Number(before.ledger) + 1) throw new Error("a repeat posted again");
}
await step("A0 the owner setting is in force: the second-reviewer rule for balance confirmations is ON and two eligible HR Admins exist (nothing is switched here)", async () => {
  if (one(`select count(*) from pg_trigger t where t.tgrelid = 'public.leave_balance_confirmations'::regclass and t.tgname = 'lbc_independent_review_guard' and not t.tgisinternal and t.tgenabled <> 'D'`) !== "1") throw new Error("the second-reviewer trigger is not enabled");
  if (Number(one(`select count(distinct ur.user_id) from user_roles ur join auth.users u on u.id = ur.user_id where ur.role = 'hr_admin' and ur.revoked_at is null and u.email in ('hr1@e2e.local','hr@e2e.local')`)) !== 2) throw new Error("hr1@ and hr@ are not both HR Admins");
});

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
await step("A4 reopen the Leave tab after a saved 0/0: no repeat shortcut is offered, the correction UI is, a changed figure goes to a SECOND HR Admin (nothing posted, the preparer cannot confirm, a repeated send makes one review), the second reviewer approves and exactly one linked +2 entry is posted even on a repeated confirm", async () => {
  await go(`/employees/${NEW}?tab=leave&step=opening-balances`);
  await page.getByTestId("opening-balances-card").waitFor();
  if (await page.getByTestId("fresh-start-shortcut").count()) throw new Error("the fresh 0/0 shortcut is offered again after a saved confirmation");
  await page.getByTestId("correct-heading").waitFor();
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}'`) !== "2") throw new Error("more than one confirmation per kind before the correction");
  const before = await prepareChange(NEW, PHONE, 2, false, "Two days carried in from the previous employer, documented");
  await page.screenshot({ path: `${SHOTS}/A-phone-own-change.png`, fullPage: true });
  await approveChange(NEW, PHONE, 2, false, 2, before);
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}' and leave_kind='annual'`) !== "2") throw new Error("a repeated confirm made more than one annual confirmation");
  if (one(`select count(*) from leave_balance_confirmations where employee_id='${NEW}' and leave_kind='recovery' and status='current'`) !== "1") throw new Error("the untouched Recovery confirmation changed");
  if (one(`select count(*) from comp_day_ledger where employee_id='${NEW}'`) !== "0") throw new Error("a Recovery row appeared");
  await page.screenshot({ path: `${SHOTS}/A-phone-approved.png`, fullPage: true });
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
  let REV = null; let NET0 = null;
  await step(`B3 ${label}: a reason is required; HR 1 sends 12 to a second reviewer (nothing posted, same person refused); the second HR Admin approves; ONLY the difference is posted once as one linked entry; old rows untouched; the Leave card shows 12`, async () => {
    const before = one(`select md5(string_agg(id::text||amount_days::text||entry_type::text, '|' order by id)) from leave_ledger where employee_id='${emp}'`);
    const compBefore = one(`select count(*) from comp_day_ledger where employee_id='${emp}'`);
    NET0 = one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`);
    REV = await prepareChange(emp, viewport, 12, true, "HR checked the paper register");
    await approveChange(emp, viewport, 12, true, 12 - Number(NET0), REV);
    const after = one(`select md5(string_agg(id::text||amount_days::text||entry_type::text, '|' order by id)) from leave_ledger where employee_id='${emp}' and reference_type is distinct from 'balance_confirmation'`);
    if (before !== after) throw new Error("existing ledger rows changed");
    if (one(`select count(*) from leave_ledger where employee_id='${emp}' and reference_type='balance_confirmation'`) !== "1") throw new Error("expected exactly one linked posting");
    if (one(`select sum(amount_days)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`) !== "12") throw new Error("annual balance is not 12");
    if (one(`select count(*) from comp_day_ledger where employee_id='${emp}'`) !== compBefore) throw new Error("recovery rows changed on an exact match");
    await go(`/employees/${emp}?tab=leave`);
    const cardText = await page.getByTestId("annual-card-status").evaluate((el) => { let n = el; while (n && !/\d+(\.\d+)? days/.test(n.innerText ?? "")) n = n.parentElement; return n ? (n.innerText.match(/\d+(\.\d+)? days/) ?? [""])[0] : ""; });
    if (cardText !== "12 days") throw new Error(`the Annual card shows "${cardText}", not "12 days"`);
    if (!/Confirmed/i.test(await page.getByTestId("annual-card-status").innerText())) throw new Error("the Annual card badge is not Confirmed");
    if (!/Confirmed/i.test(await page.getByTestId("status-overall").innerText())) throw new Error("status not Confirmed after refresh");
    await page.screenshot({ path: `${SHOTS}/B-${label}-after.png`, fullPage: true });
  });
  await step(`B4 ${label}: a superseding correction (12 -> 11) goes through the same two people, posts -1 once, keeps the earlier confirmation as history, never grants twice`, async () => {
    const b4 = await prepareChange(emp, viewport, 11, true, "Typing mistake in the first figure");
    await approveChange(emp, viewport, 11, true, -1, b4);
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${emp}' and leave_kind='annual' and status='superseded'`) !== "1") throw new Error("the earlier confirmation is not kept as history");
    if (one(`select sum(amount_days)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`) !== "11") throw new Error("annual balance is not 11");
    if (one(`select count(*) from leave_ledger where employee_id='${emp}' and reference_type='balance_confirmation'`) !== "2") throw new Error("expected two linked postings (12 then -1)");
    await as("hr1", viewport); await go(`/employees/${emp}?tab=leave`);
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
    // the fresh preview is a changed figure: it goes to a second HR Admin, who approves exactly the edited figure (11)
    const net0 = one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`);
    await page.getByTestId("confirm-reason").fill("Register says 11"); { const ref = page.getByTestId("confirm-reference"); if (await ref.count() && await ref.isVisible()) await ref.fill("Paper register page 14, fictional"); }
    await page.getByTestId("confirm-understood").check(); await page.getByTestId("confirm-send-review").click();
    await page.getByTestId("confirm-sent-for-review").waitFor();
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${emp}'`) !== "0") throw new Error("a confirmation exists before the second reviewer");
    if (one(`select proposed_figure::float8 from leave_balance_change_reviews where employee_id='${emp}' and status='waiting' and leave_type_code='annual'`) !== "11") throw new Error("the waiting review does not hold exactly 11");
    await approveChange(emp, viewport, 11, true, 11 - Number(net0), { ledger: ledgerRows(emp) });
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
    const annualNow = one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`);
    const b0 = { ledger: ledgerRows(emp) };
    await prepareChange(emp, viewport, annualNow, 30, "Register says 30, dates unknown", true);
    await approveChange(emp, viewport, annualNow, 30, null, b0, true);
    await as("hr1", viewport);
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
