// Focused closeout checks for PR 131 (LOCAL STACK ONLY; fictional data). Desktop 1280 and 390px touch: HR wording and figures (30 credited, 8 used, 5 approved for later), zero reopening, failed date reload, lost-response retries (Annual correction 10 to 12, Recovery classification).
//   A. onboarding at 390px touch: add an employee, open the Leave tab step, confirm 0 and 0 in one action, refresh, status persists, nothing posted to a ledger
//   B. profile correction at desktop AND 390px: an existing employee with an old opening balance and a manual adjustment confirms a figure (signed difference shown,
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
// the local seed has no active AE leave policy, and approved leave needs one: add one for this script and remove it at the end
const POL = "00000000-0000-4000-8000-00000000c101";
const ACTOR = one(`select id from profiles order by id limit 1`);
sql(`insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at) values ('${POL}','AE','leave_rules',91,'2020-01-01','active','{}'::jsonb,'${ACTOR}','${ACTOR}', now()); insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POL}','annual','Annual Leave','monthly_accrual'),('${POL}','recovery','Recovery Leave','annual_grant')`);
const dropPolicy = () => { try { sql(`delete from policy_leave_types where policy_version_id='${POL}'; delete from policy_versions where id='${POL}'`); } catch (e) { console.log("policy cleanup:", String(e.message).split("\n")[0]); } };
const mkEmp = (n, { ledger = true, hire = 800 } = {}) => {
  const id = one(`insert into employees (company_id, first_name, last_name, employee_number, job_title, hire_date, country_code, employment_status, created_at) values ('${AE}','Clo${n}${TAG}','Test','CL${n}${TAG}','Tech',(current_date - ${hire}),'AE','active', now() - interval '${hire} days') returning id`);
  if (ledger) sql(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ('${id}','annual',(current_date-700),'adjustment',30,'opening_balance','old opening','00000000-0000-0000-0000-000000000000'),('${id}','annual',(current_date-200),'deduction',-8,null,'leave taken','00000000-0000-0000-0000-000000000000')`);
  return { id, no: `CL${n}${TAG}` };
};
const approveFuture = (emp, from, to, days) => { const rid = one(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${emp}','annual',(current_date+${from}),(current_date+${to}),${days},'approved', now()) returning id`); sql(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${emp}','annual',(current_date+${from}),'deduction',-${days},'leave_request','${rid}','00000000-0000-0000-0000-000000000000')`); };
const openCard = async (emp) => { await go(`/employees/${emp}?tab=leave&step=opening-balances`); await page.getByTestId("opening-balances-card").waitFor(); };
const num = (t) => t.match(/-?\d+(\.\d+)?/)?.[0];

async function wording(label, viewport) {
  await as("hr1", viewport);
  const E = mkEmp(`w${label[0]}`); approveFuture(E.id, 20, 24, 5);
  await step(`E1 ${label}: 30 credited, 8 used, 5 approved for later: OS figure 22, available 17; typing 22 shows nothing to post, typing 25 shows +3; confirming 22 posts zero`, async () => {
    await openCard(E.id);
    const expl = (await page.getByTestId("annual-explainer").innerText()).toLowerCase();
    if (!/left after leave already taken/.test(expl) || !/before approved future leave/.test(expl)) throw new Error(`explainer wording: ${expl}`);
    if (/total earned|figure to type/i.test(await page.getByTestId("annual-basis").innerText())) throw new Error("old misleading wording still shown");
    if (num(await page.getByTestId("annual-os-figure").innerText()) !== "22") throw new Error(`OS figure: ${await page.getByTestId("annual-os-figure").innerText()}`);
    if (num(await page.getByTestId("basis-annual-available").innerText()) !== "17") throw new Error("available is not 17");
    if (!(await page.getByTestId("basis-annual-pending").count())) throw new Error("pending is not shown separately");
    await page.getByTestId("annual-figure").fill("25");
    if (!/3/.test(await page.getByTestId("annual-difference").innerText())) throw new Error(`difference for 25: ${await page.getByTestId("annual-difference").innerText()}`);
    await page.getByTestId("annual-figure").fill("22");
    if (!/nothing|0 days/i.test(await page.getByTestId("annual-difference").innerText())) throw new Error(`difference for 22: ${await page.getByTestId("annual-difference").innerText()}`);
    if (viewport.width < 600) await noHScroll("the explainer");
    await page.screenshot({ path: `${SHOTS}/E1-${label}.png`, fullPage: true });
    const before = one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${E.id}' and leave_type_code='annual'`);
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    await page.getByTestId("confirm-reason").fill("Paper register shows 22");
    await page.getByTestId("confirm-understood").check(); await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${E.id}' and leave_kind='annual' and status='current'`) === "1");
    if (one(`select count(*) from leave_ledger where employee_id='${E.id}' and reference_type='balance_confirmation'`) !== "0") throw new Error("a posting was made for an exact match");
    if (one(`select coalesce(sum(amount_days),0)::float8 from leave_ledger where employee_id='${E.id}' and leave_type_code='annual'`) !== before) throw new Error("balance changed");
  });
}

async function zeroReopen(label, viewport) {
  await as("hr1", viewport);
  const E = mkEmp(`z${label[0]}`, { ledger: false, hire: 400 });
  await step(`E2 ${label}: reopening months after a confirmed 0/0 defaults to local today (not the joining date), offers the correction, not the shortcut`, async () => {
    await openCard(E.id);
    await page.getByTestId("fresh-start-shortcut").click();
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    await page.getByTestId("confirm-reason").fill("New starter, nothing carried in");
    const u = page.getByTestId("confirm-understood"); if (await u.count()) await u.check();
    await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${E.id}' and status='current'`) === "2");
    const through = one(`select confirmed_through::text from leave_balance_confirmations where employee_id='${E.id}' and leave_kind='annual' and status='current'`);
    const today = one(`select (now() at time zone 'Asia/Dubai')::date::text`);
    if (through === today) throw new Error("fixture did not confirm in the past");
    await openCard(E.id);
    if (await page.getByTestId("fresh-start-shortcut").count()) throw new Error("shortcut offered again");
    await page.getByTestId("correct-heading").waitFor();
    const d = await page.getByTestId("confirm-date").inputValue();
    if (d !== today) throw new Error(`reopened date ${d}, expected local today ${today} (joining date ${one(`select hire_date::text from employees where id='${E.id}'`)})`);
  });
}

async function failedReload(label, viewport) {
  await as("hr1", viewport);
  const E = mkEmp(`f${label[0]}`);
  await step(`E3 ${label}: a failed date refresh never shows old figures under the new date and cannot proceed; retry restores`, async () => {
    await openCard(E.id);
    const hire = one(`select hire_date::text from employees where id='${E.id}'`);
    const newDate = one(`select (current_date - 30)::text`);
    await page.getByTestId("annual-figure").fill("22");
    await page.route("**/*", async (route) => { const r = route.request(); if (r.method() === "POST" && r.headers()["next-action"]) return route.abort("failed"); return route.continue(); });
    await page.getByTestId("confirm-date").fill(newDate);
    await page.getByTestId("date-load-failed").waitFor();
    if (await page.getByTestId("annual-figure").count() && await page.getByTestId("annual-figure").isVisible()) throw new Error("the entry box is still usable after a failed reload");
    if (await page.getByTestId("preview-submit").count() && await page.getByTestId("preview-submit").isEnabled()) throw new Error("preview is still enabled after a failed reload");
    if (await page.getByTestId("annual-os-figure").count()) throw new Error("old OS figure still shown under the new date");
    await page.screenshot({ path: `${SHOTS}/E3-${label}.png`, fullPage: true });
    await page.unroute("**/*");
    await page.getByTestId("date-load-retry").click();
    await page.getByTestId("date-load-failed").waitFor({ state: "detached" });
    await page.getByTestId("annual-basis").waitFor();
    if (!(await page.getByTestId("annual-basis").innerText()).trim()) throw new Error("no balances after the retry");
    await page.screenshot({ path: `${SHOTS}/E3-${label}-retried.png`, fullPage: true });
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${E.id}'`) !== "0") throw new Error("something was saved");
  });
}

async function lostResponse(label, viewport) {
  await as("hr1", viewport);
  const E = mkEmp(`r${label[0]}`);
  const dropReply = async (match) => { let dropped = 0; await page.route("**/*", async (route) => { const r = route.request(); if (!dropped && r.method() === "POST" && r.headers()["next-action"]) { const body = r.postData() ?? ""; if (match.test(body)) { await route.fetch(); dropped++; return route.abort("failed"); } } return route.continue(); }); return () => dropped; };
  await step(`E4 ${label}: Annual correction 10 -> 12 with a lost reply: pressing Confirm again returns the original receipt; one correction, one linked row`, async () => {
    await openCard(E.id);
    await page.getByTestId("annual-figure").fill("10");
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    await page.getByTestId("confirm-reason").fill("First count"); await page.getByTestId("confirm-understood").check(); await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${E.id}' and leave_kind='annual' and status='current'`) === "1");
    await openCard(E.id);
    await page.getByTestId("annual-figure").fill("12");
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    await page.getByTestId("confirm-reason").fill("Second count"); await page.getByTestId("confirm-understood").check();
    const dropped = await dropReply(/./);
    await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${E.id}' and leave_kind='annual' and status='superseded'`) === "1");
    await until(() => dropped() === 1).catch(() => {}); if (dropped() !== 1) throw new Error("the reply was not dropped, the test proved nothing");
    await page.getByTestId("confirm-error").waitFor();
    if (/nothing (was )?saved/i.test(await page.getByTestId("confirm-error").innerText())) throw new Error("the screen claims nothing saved after a commit");
    await page.unroute("**/*");
    await page.getByTestId("confirm-submit").click();
    await page.getByTestId("confirm-saved").waitFor();
    if (!/Already saved/i.test(await page.getByTestId("confirm-saved").innerText())) throw new Error(`receipt: ${await page.getByTestId("confirm-saved").innerText()}`);
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${E.id}' and leave_kind='annual'`) !== "2") throw new Error("duplicate confirmation");
    if (one(`select count(*) from leave_ledger where employee_id='${E.id}' and reference_type='balance_confirmation'`) !== "2") throw new Error("expected exactly two linked rows (10 then +2)");
    if (one(`select sum(amount_days)::float8 from leave_ledger where employee_id='${E.id}' and leave_type_code='annual'`) !== "12") throw new Error("annual is not 12");
  });
  const Q = mkEmp(`q${label[0]}`);
  sql(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, created_by) values ('${Q.id}',(current_date-700),'earned',25,'opening_balance','manual_adjustment','00000000-0000-0000-0000-000000000000')`);
  await step(`E5 ${label}: Recovery classification with a lost reply: pressing Classify again returns the original receipt; no duplicate rows`, async () => {
    await openCard(Q.id);
    await page.getByTestId("annual-figure").fill("22"); await page.getByTestId("recovery-figure").fill("30"); await page.getByTestId("recovery-unclassified").check();
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    await page.getByTestId("confirm-reason").fill("Register says 30, dates unknown"); await page.getByTestId("confirm-understood").check(); await page.getByTestId("confirm-submit").click();
    await until(() => one(`select count(*) from leave_balance_confirmations where employee_id='${Q.id}' and leave_kind='recovery' and status='current'`) === "1");
    await go(`/employees/${Q.id}?tab=leave`);
    if (!(await page.getByTestId("unclassified-credits").isVisible().catch(() => false))) await page.locator("summary", { hasText: "Confirm leave balances" }).first().click();
    const box = page.getByTestId("unclassified-credits"); await box.waitFor();
    const five = box.locator("form", { hasText: /^\s*5 days? Recovery Leave without dates/ }).first();
    const fid = await five.getAttribute("data-testid"); const T = (x) => page.getByTestId(`${fid}-${x}`);
    const d = (n) => one(`select (current_date + (${n}))::text`);
    await T("days-0").fill("5"); await T("earned-0").fill(d(-30)); await T("expiry-0").fill(d(300));
    await T("preview-btn").click(); await T("review").waitFor();
    await T("reason").fill("Dates found in the paper file");
    const rowsBefore = one(`select count(*) from comp_day_ledger where employee_id='${Q.id}'`);
    const dropped = await dropReply(/./);
    await T("save").click();
    await until(() => one(`select count(*) from recovery_credit_classifications where employee_id='${Q.id}'`) === "1");
    await until(() => dropped() === 1).catch(() => {}); if (dropped() !== 1) throw new Error("the reply was not dropped");
    await page.unroute("**/*");
    const spend = one(`select comp_day_spendable('${Q.id}')::float8`);
    const rowsAfter = one(`select count(*) from comp_day_ledger where employee_id='${Q.id}'`);
    await T("save").click();
    await page.waitForTimeout(1500);
    if (!/Already saved/i.test(await body())) throw new Error(`no original receipt shown: ${(await body()).slice(0, 300)}`);
    if (one(`select count(*) from recovery_credit_classifications where employee_id='${Q.id}'`) !== "1") throw new Error("duplicate classification");
    if (one(`select count(*) from comp_day_ledger where employee_id='${Q.id}'`) !== rowsAfter || rowsAfter === rowsBefore) throw new Error("ledger row count is wrong after the retry");
    if (one(`select comp_day_spendable('${Q.id}')::float8`) !== spend) throw new Error("spendable changed on retry");
  });
}

await wording("desktop", DESK);
await zeroReopen("desktop", DESK);
await failedReload("desktop", DESK);
await lostResponse("desktop", DESK);
await wording("phone390", PHONE);
await zeroReopen("phone390", PHONE);
await failedReload("phone390", PHONE);
await lostResponse("phone390", PHONE);
await browser.close();
dropPolicy();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
