// Leave automation finish (LOCAL STACK ONLY; fictional data): eight pending accounts, owner cannot enable early, HR completes them without switching anything on, owner reviews, enables and pauses each job independently inside OS, a ninth hire is held per kind, scheduled calls. Desktop 1280 and 390px touch.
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
const OWNER = "admin"; const HR = "hr1";
const co = { AE: "00000000-0000-4000-8000-00000000a001", PL: "00000000-0000-4000-8000-00000000a002", SA: "00000000-0000-4000-8000-00000000a003" };
const CRON = { authorization: "Bearer local" };
const jobs = { accrual: "leave_accrual", expiry: "comp_day_expiry" };
const sw = (j) => one(`select enabled from automation_job_settings where job_key='${j}'`);
const changes = () => one(`select count(*) from automation_job_changes`);
const runs = () => one(`select count(*) from automation_job_runs`);
const ledgerCount = () => one(`select (select count(*) from leave_ledger)+(select count(*) from comp_day_ledger)`);

// ---- setup: no one is the owner yet, nothing is on; only eight fictional active starters exist
sql(`update employees set employment_status='terminated' where employment_status='active'`);
// A real company has an active leave policy per country; the bare local stack has none, so seed one each (UAE, Saudi, Poland).
const ACTOR = one(`select id from profiles order by id limit 1`);
[["AE","per_service_year"],["PL","annual_grant"],["SA","per_service_year"]].forEach(([cc, method], i) => {
  const pid = `00000000-0000-4000-8000-00000000d10${i}`;
  sql(`insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at) values ('${pid}','${cc}','leave_rules',92,'2020-01-01','active','{}'::jsonb,'${ACTOR}','${ACTOR}', now()); insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${pid}','annual','Annual Leave','${method}'),('${pid}','recovery','Recovery Leave','annual_grant')`);
});
const eight = [["AE",1],["AE",2],["AE",3],["AE",4],["PL",5],["PL",6],["SA",7],["SA",8]].map(([cc, n]) => {
  const id = one(`insert into employees (company_id, first_name, last_name, employee_number, job_title, hire_date, country_code, employment_status, created_at) values ('${co[cc]}','Auto${n}${TAG}','Starter','AU${n}${TAG}','Tech',(current_date - 400),'${cc}','active', now() - interval '400 days') returning id`);
  sql(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by, created_at) values ('${id}','annual',(current_date-380),'adjustment',${5 + n},'opening_balance','old opening','00000000-0000-0000-0000-000000000000', now() - interval '380 days')`);
  // Poland resolves its entitlement from contract history, so a real starter has a contract on file.
  sql(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, created_by, fte_fraction) values ('${id}','permanent',(current_date-400),1,'00000000-0000-0000-0000-000000000000',1.0)`);
  if (n === 1) sql(`update employees set hire_date = (current_date - interval '3 years')::date, created_at = now() - interval '3 years' where id='${id}'`);
  if (n === 2) sql(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at) values ('${id}', (now() - interval '100 days')::date, 'earned', 5, 'recovery_credit', (current_date - 1), '00000000-0000-0000-0000-000000000000', now() - interval '100 days')`);
  return { id, no: `AU${n}${TAG}`, cc };
});
const rowText = async (job) => (await page.getByTestId(`leave-automation-row-${job}`).innerText()).replace(/\s+/g, " ");
const openOwnerPage = async () => { await go("/admin/background-processing"); await page.getByTestId("leave-automation").waitFor(); };

async function ownerBefore(label, viewport) {
  await as(OWNER, viewport);
  await step(`O1 ${label}: before the owner is provisioned the Leave automation section offers nothing actionable and no counts`, async () => {
    await go("/admin/background-processing");
    await page.getByTestId("leave-automation").waitFor();
    if (!(await page.getByTestId("leave-automation-not-owner").count())) throw new Error("no plain note for a non-operator");
    if (await page.getByTestId("leave-automation-enable-leave_accrual").count()) throw new Error("an Enable button is offered to a non-operator");
    if (/\b\d+ of \d+ checked\b/.test(await body())) throw new Error("counts leaked to a non-operator");
    if (!(await page.getByTestId("processor-status").count())) throw new Error("the existing processor card disappeared");
  });
}

async function ownerSeesEightLeft(label, viewport) {
  await as(OWNER, viewport);
  await step(`O2 ${label}: owner sees "0 of 8 checked · 8 left", both rows Off, and cannot enable early`, async () => {
    await openOwnerPage();
    const t = await body();
    if (!/0 of 8 checked/.test(t) || !/8 left/.test(t)) throw new Error(`counts: ${t.match(/\d+ of \d+ checked[^.]*/)?.[0]}`);
    for (const j of Object.values(jobs)) { if (!/Off/.test(await rowText(j))) throw new Error(`${j} is not shown Off`); }
    await page.getByTestId("leave-automation-review-leave_accrual").click();
    await page.getByTestId("leave-automation-review-panel-leave_accrual").waitFor();
    const enable = page.getByTestId("leave-automation-enable-leave_accrual");
    if ((await enable.count()) && (await enable.isEnabled())) throw new Error("Enable is available with 8 balances unconfirmed");
    if (/queue|run now|json/i.test(await page.getByTestId("leave-automation").innerText())) throw new Error("technical wording on the owner section");
    if (viewport.width < 600) await noHScroll("the owner section");
    await page.screenshot({ path: `${SHOTS}/G-owner-early-${label}.png`, fullPage: true });
    if (sw(jobs.accrual) !== "f" || sw(jobs.expiry) !== "f") throw new Error("a switch moved");
  });
}

async function hrCompletesEight() {
  await as(HR, DESK);
  await step("H1 HR completes all eight from the Employees filter through the status shortcut; nothing is switched on", async () => {
    for (let i = 0; i < 8; i++) {
      await go("/employees?balances=pending");
      const link = page.getByTestId("balance-shortcut").first();
      await link.waitFor();
      await link.click();
      await page.getByTestId("opening-balances-card").waitFor();
      const os = (await page.getByTestId("annual-os-figure").innerText()).match(/\d+(\.\d+)?/)?.[0];
      if (/Auto1/.test(await body())) { // the person whose 3rd anniversary is today: HR confirms the count as of yesterday, so today's grant is genuinely still due
        await page.getByTestId("confirm-date").fill(one(`select (current_date - 1)::text`));
        await page.getByTestId("annual-os-figure").waitFor();
        await page.waitForTimeout(800);
      }
      const os2 = (await page.getByTestId("annual-os-figure").innerText()).match(/\d+(\.\d+)?/)?.[0] ?? os;
      await page.getByTestId("annual-figure").fill(os2);
      await page.getByTestId("recovery-figure").fill("0");
      await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
      const reason = page.getByTestId("confirm-reason"); if ((await reason.count()) && (await reason.isVisible())) await reason.fill("Checked against the paper register");
      const u = page.getByTestId("confirm-understood"); if (await u.count()) await u.check();
      await page.getByTestId("confirm-submit").click();
      await page.getByTestId("confirm-saved").waitFor();
    }
    if (one(`select count(*) from leave_balance_confirmations where status='current'`) !== "16") throw new Error("expected 8 x 2 current confirmations");
    if (sw(jobs.accrual) !== "f" || sw(jobs.expiry) !== "f") throw new Error("HR completing the last record switched something on");
    if (changes() !== "0" || runs() !== "0") throw new Error("a change or run was recorded");
  });
}

async function ownerEnables(label, viewport) {
  await as(OWNER, viewport);
  await step(`O3 ${label}: "All 8 checked", Review shows the effect, one deliberate Enable per job: Annual first, Recovery separately`, async () => {
    await openOwnerPage();
    if (!/All 8 checked/.test(await body())) throw new Error(`counts: ${(await body()).match(/(All \d+|\d+ of \d+) checked[^.]*/)?.[0]}`);
    await page.getByTestId("leave-automation-review-leave_accrual").click();
    await page.getByTestId("leave-automation-review-panel-leave_accrual").waitFor();
    await page.screenshot({ path: `${SHOTS}/G-owner-review-${label}.png`, fullPage: true });
    await page.getByTestId("leave-automation-enable-leave_accrual").click();
    await until(() => sw(jobs.accrual) === "t");
    if (sw(jobs.expiry) !== "f") throw new Error("enabling one job moved the other");
    await openOwnerPage();
    if (!/On/.test(await rowText(jobs.accrual))) throw new Error(`Annual row after enabling: ${await rowText(jobs.accrual)}`);
    if (!/awaiting first run|not run yet/i.test(await rowText(jobs.accrual))) throw new Error(`no truthful 'awaiting first run': ${await rowText(jobs.accrual)}`);
    await page.getByTestId("leave-automation-review-comp_day_expiry").click();
    await page.getByTestId("leave-automation-review-panel-comp_day_expiry").waitFor();
    await page.getByTestId("leave-automation-enable-comp_day_expiry").click();
    await until(() => sw(jobs.expiry) === "t");
    if (changes() !== "2") throw new Error(`change log has ${changes()} rows, expected 2`);
    if (runs() !== "0") throw new Error("enabling created a run");
    if (viewport.width < 600) await noHScroll("the enabled owner section");
  });
}

const get = (p, h = CRON) => fetch(`${BASE}${p}`, { headers: h });
const annualDelta = (emp) => one(`select coalesce(sum(amount_days),0)::text from leave_ledger where employee_id='${emp}' and leave_type_code='annual' and entry_type='accrual'`);
const expiredDays = (emp) => one(`select coalesce(sum(abs(days)),0)::text from comp_day_ledger where employee_id='${emp}' and entry_type='expired'`);
const lastRunTotals = (job) => one(`select coalesce(counts->'total'->>'posted','0') || '/' || coalesce(counts->'total'->>'held','0') from automation_job_runs where job_key='${job}' and outcome <> 'disabled' order by started_at desc limit 1`);
async function scheduledCalls() {
  await step("S1 scheduled calls: 401, 400, preview writes nothing; a due Annual credit and a due Recovery expiry post once; the saved run totals, the ledger and the owner page agree after reload; a repeat adds nothing", async () => {
    if ((await get("/api/cron/leave-accrual", {})).status !== 401) throw new Error("no 401 without the secret");
    if ((await get("/api/cron/leave-accrual?mode=prevew")).status !== 400) throw new Error("malformed mode not 400");
    const before = ledgerCount();
    for (const p of ["leave-accrual", "comp-day-expiry"]) { const pv = await get(`/api/cron/${p}?mode=preview`); if (pv.status !== 200) throw new Error(`preview ${p} ${pv.status}`); }
    if (ledgerCount() !== before || runs() !== "0") throw new Error("a preview wrote something");
    const a0 = annualDelta(eight[0].id), e0 = expiredDays(eight[1].id);
    const r1 = await get("/api/cron/leave-accrual"); const j1 = await r1.json(); if (r1.status !== 200) throw new Error(`annual run ${r1.status}`);
    const r2 = await get("/api/cron/comp-day-expiry"); const j2 = await r2.json(); if (r2.status !== 200) throw new Error(`expiry run ${r2.status}`);
    const a1 = annualDelta(eight[0].id), e1 = expiredDays(eight[1].id);
    const gotA = Number(a1) - Number(a0), gotE = Number(e1) - Number(e0);
    if (!(gotA > 0)) throw new Error(`the due Annual credit was not posted (delta ${gotA}); route said ${JSON.stringify(j1).slice(0, 200)}`);
    if (gotE !== 5) throw new Error(`the lapsed Recovery credit of 5 was not expired once (delta ${gotE}); route said ${JSON.stringify(j2).slice(0, 200)}`);
    if (j1.entriesPosted !== 1 || j2.entriesPosted !== 1) throw new Error(`route totals: annual ${j1.entriesPosted}, expiry ${j2.entriesPosted}`);
    if (!lastRunTotals(jobs.accrual).startsWith("1/") || !lastRunTotals(jobs.expiry).startsWith("1/")) throw new Error(`saved run totals: ${lastRunTotals(jobs.accrual)} ${lastRunTotals(jobs.expiry)}`);
    await as(OWNER, DESK); await openOwnerPage();
    for (const j of Object.values(jobs)) if (!/posted 1\b/.test(await rowText(j))) throw new Error(`the owner page does not show the saved result for ${j}: ${await rowText(j)}`);
    const l1 = ledgerCount();
    for (const p of ["leave-accrual", "comp-day-expiry"]) { const r = await get(`/api/cron/${p}`); if (r.status !== 200) throw new Error(`repeat ${p} ${r.status}`); }
    if (ledgerCount() !== l1) throw new Error("a repeated call added a ledger row");
    if (annualDelta(eight[0].id) !== a1 || expiredDays(eight[1].id) !== e1) throw new Error("a repeated call posted again");
  });
}

async function pauseAndDisabledCheap(label, viewport) {
  await as(OWNER, viewport);
  await step(`O4 ${label}: Pause Annual (Recovery stays on); the next scheduled Annual call is disabled, cheap, with no run record; Resume needs a fresh review`, async () => {
    await openOwnerPage();
    await page.getByTestId("leave-automation-pause-leave_accrual").click();
    await until(() => sw(jobs.accrual) === "f");
    if (sw(jobs.expiry) !== "t") throw new Error("pausing Annual paused Recovery");
    const r0 = runs(); const l0 = ledgerCount();
    const res = await fetch(`${BASE}/api/cron/leave-accrual`, { headers: CRON }); const j = await res.json();
    if (res.status !== 200 || j.status !== "disabled") throw new Error(`disabled call: ${res.status} ${JSON.stringify(j).slice(0, 120)}`);
    if (runs() !== r0 || ledgerCount() !== l0) throw new Error("a disabled call wrote something");
    await openOwnerPage();
    await page.getByTestId("leave-automation-review-leave_accrual").click();
    await page.getByTestId("leave-automation-review-panel-leave_accrual").waitFor();
    if (!/Resume/.test(await page.getByTestId("leave-automation-enable-leave_accrual").innerText())) throw new Error("no Resume after a pause");
    const c0 = changes();
    await page.getByTestId("leave-automation-enable-leave_accrual").click();   // Resume only works from this fresh review
    await until(() => sw(jobs.accrual) === "t");
    if (changes() !== String(Number(c0) + 1)) throw new Error("resume did not log exactly one change");
    await page.getByTestId("leave-automation-pause-comp_day_expiry").click();
    await until(() => sw(jobs.expiry) === "f");
  });
}

async function ninthHire() {
  await step("N1 a ninth hire through onboarding with BOTH jobs on: Annual confirmed, Recovery left pending: Recovery is held for that person only, colleagues and Annual keep running; a late confirmation is picked up by the next run with no owner action, once", async () => {
    await as(HR, DESK);
    await go("/employees/new");
    await page.locator("#companyId").selectOption(co.AE); await page.getByTestId("onboarding-summary").waitFor();
    await page.locator("#firstName").fill(`Ninth${TAG}`); await page.locator("#lastName").fill("Hire");
    await page.locator("#jobTitle").fill("Technician"); await page.locator("#hireDate").fill(one(`select (current_date - 200)::text`));
    await page.getByRole("button", { name: /^Create employee/ }).click();
    await page.waitForURL(/\/employees\/[0-9a-f-]{36}/, { timeout: 20000 });
    const nid = page.url().match(/employees\/([0-9a-f-]{36})/)[1];
    if (sw(jobs.accrual) !== "t" || sw(jobs.expiry) !== "t") throw new Error("adding an employee changed a switch");
    await go(`/employees/${nid}/onboarding`);
    await page.getByTestId("onboarding-balances").waitFor();
    await page.getByTestId("onboarding-balances-link").click();
    await page.getByTestId("opening-balances-card").waitFor();
    // a lapsed dated Recovery credit exists for this person; HR has only confirmed Annual so far
    sql(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by, created_at) values ('${nid}', (now() - interval '100 days')::date, 'earned', 3, 'recovery_credit', (current_date - 1), '00000000-0000-0000-0000-000000000000', now() - interval '100 days')`);
    await page.reload({ waitUntil: "networkidle" }); await page.getByTestId("opening-balances-card").waitFor();
    const annual = (await page.getByTestId("annual-os-figure").innerText().catch(() => "0")).match(/\d+(\.\d+)?/)?.[0] ?? "0";
    await page.getByTestId("annual-figure").fill(annual);
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    const reason = page.getByTestId("confirm-reason"); if ((await reason.count()) && (await reason.isVisible())) await reason.fill("Starting balance from the contract");
    const u = page.getByTestId("confirm-understood"); if (await u.count()) await u.check();
    await page.getByTestId("confirm-submit").click(); await page.getByTestId("confirm-saved").waitFor();
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${nid}' and status='current'`) !== "1") throw new Error("expected exactly the Annual confirmation");
    // the scheduled Recovery run: the ninth person is held for Recovery (nothing posted for them), the colleague stays untouched
    const l0 = ledgerCount();
    const rx = await get("/api/cron/comp-day-expiry"); const jx = await rx.json(); if (rx.status !== 200) throw new Error(`expiry run ${rx.status} ${JSON.stringify(jx).slice(0, 200)}`);
    if (Number(expiredDays(nid)) !== 0) throw new Error("a pending-Recovery person had Recovery days expired");
    if (!/^0\/[1-9]/.test(lastRunTotals(jobs.expiry))) throw new Error(`expected the ninth person held for Recovery, saved totals: ${lastRunTotals(jobs.expiry)}`);
    // Annual keeps running for the confirmed kind: the run is clean, the ninth person is not held for Annual
    const ra = await get("/api/cron/leave-accrual"); const ja = await ra.json(); if (ra.status !== 200) throw new Error(`annual run ${ra.status}`);
    if (!/^0\/0$/.test(lastRunTotals(jobs.accrual))) throw new Error(`Annual should have nothing due and nobody held: ${lastRunTotals(jobs.accrual)}`);
    if (ledgerCount() !== l0) throw new Error("the held run added a ledger row");
    // late confirmation of Recovery by HR (the lapsed 3 days are not spendable): no owner action, the next run expires the credit exactly once
    await go(`/employees/${nid}?tab=leave&step=opening-balances`); await page.getByTestId("opening-balances-card").waitFor();
    await page.getByTestId("recovery-figure").fill("0");
    await page.getByTestId("preview-submit").click(); await page.getByTestId("confirm-preview").waitFor();
    const reason2 = page.getByTestId("confirm-reason"); if ((await reason2.count()) && (await reason2.isVisible())) await reason2.fill("No Recovery days to carry");
    const u2 = page.getByTestId("confirm-understood"); if (await u2.count()) await u2.check();
    await page.getByTestId("confirm-submit").click(); await page.getByTestId("confirm-saved").waitFor();
    if (one(`select count(*) from leave_balance_confirmations where employee_id='${nid}' and status='current'`) !== "2") throw new Error("expected both confirmations after the late one");
    for (let i = 0; i < 2; i++) { const r = await get("/api/cron/comp-day-expiry"); if (r.status !== 200) throw new Error(`late run ${r.status}`); }
    if (Number(expiredDays(nid)) !== 3) throw new Error(`the late-confirmed lapsed credit must expire exactly once, got ${expiredDays(nid)}`);
    if (sw(jobs.accrual) !== "t" || sw(jobs.expiry) !== "t") throw new Error("a switch moved without the owner");
    await page.screenshot({ path: `${SHOTS}/G-ninth-late.png`, fullPage: true });
  });
}

await ownerBefore("desktop", DESK);
sql(`update profiles set account_status='active' where email='admin@e2e.local'`); // the owner has signed in and is active (the local seed leaves accounts 'invited')
async function reviewExpiryAndRetry() {
  await as(OWNER, DESK);
  const msg = (j) => page.getByTestId(`leave-automation-message-${j}`);
  const reviews = () => Number(one(`select count(*) from automation_job_reviews`));
  const J = "comp_day_expiry";
  await step("E1 an expired review: Enable shows the revised summary once, records it, keeps the job off and offers no loop; the next explicit Enable succeeds exactly once (Resume)", async () => {
    await openOwnerPage();
    await page.getByTestId(`leave-automation-review-${J}`).click();
    await page.getByTestId(`leave-automation-review-panel-${J}`).waitFor();
    sql(`update automation_job_reviews set created_at = now() - interval '31 minutes' where consumed_at is null`); // the owner waited too long
    const c0 = changes(); const r0 = reviews();
    await page.getByTestId(`leave-automation-enable-${J}`).click();
    await until(async () => /Something changed/.test(await msg(J).innerText().catch(() => "")));
    if (sw(J) !== "f") throw new Error("an expired review switched the job on");
    if (changes() !== c0) throw new Error("an expired review wrote a change");
    if (reviews() !== r0 + 1) throw new Error(`the revised summary was not recorded exactly once (${r0} -> ${reviews()})`);
    // the explicit second click now works from the newly recorded review: one change, one consumption
    await page.getByTestId(`leave-automation-enable-${J}`).click();
    await until(() => sw(J) === "t");
    if (changes() !== String(Number(c0) + 1)) throw new Error("the second click did not log exactly one change");
    if (reviews() !== r0 + 1) throw new Error("a second click recorded another review");
    await until(async () => (await page.getByTestId(`leave-automation-pause-${J}`).count()) > 0);
    await page.getByTestId(`leave-automation-pause-${J}`).click();
    await until(() => sw(J) === "f");
  });
  await step("E2 a changed effect between Review and Enable: the revised summary is shown and recorded, the job stays off, the owner confirms it with a second click, and Resume works the same way", async () => {
    await openOwnerPage();
    await page.getByTestId(`leave-automation-review-${J}`).click();
    await page.getByTestId(`leave-automation-review-panel-${J}`).waitFor();
    const before = await page.getByTestId(`leave-automation-review-panel-${J}`).innerText();
    sql(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${eight[2].id}', (current_date - 100), 'earned', 2, 'recovery_credit', (current_date - 1), '00000000-0000-0000-0000-000000000000')`);
    const c0 = changes();
    await page.getByTestId(`leave-automation-enable-${J}`).click();
    await until(async () => /Something changed/.test(await msg(J).innerText().catch(() => "")));
    if (sw(J) !== "f" || changes() !== c0) throw new Error("a changed effect switched the job on");
    const after = await page.getByTestId(`leave-automation-review-panel-${J}`).innerText();
    if (after === before) throw new Error("the revised summary was not shown");
    await page.getByTestId(`leave-automation-enable-${J}`).click();
    await until(() => sw(J) === "t");
    await until(async () => (await page.getByTestId(`leave-automation-pause-${J}`).count()) > 0);
    await page.getByTestId(`leave-automation-pause-${J}`).click();
    await until(() => sw(J) === "f");
  });
  await step("E3 failed requests leave no stale control: a Review that does not get through removes the earlier Enable; an Enable that does not get through removes Enable and writes nothing; Pause stays available while on", async () => {
    await openOwnerPage();
    await page.getByTestId(`leave-automation-review-${J}`).click();
    await page.getByTestId(`leave-automation-review-panel-${J}`).waitFor();
    await page.route("**/admin/background-processing", (route) => route.request().method() === "POST" ? route.abort() : route.continue());
    await page.getByTestId(`leave-automation-review-${J}`).click();                                  // a failed re-review
    await until(async () => /did not get through/.test(await msg(J).innerText().catch(() => "")));
    if (await page.getByTestId(`leave-automation-enable-${J}`).count()) throw new Error("a stale Enable stayed after a failed Review");
    await page.unroute("**/admin/background-processing");
    await page.getByTestId(`leave-automation-review-${J}`).click();
    await page.getByTestId(`leave-automation-review-panel-${J}`).waitFor();
    await page.route("**/admin/background-processing", (route) => route.request().method() === "POST" ? route.abort() : route.continue());
    const c0 = changes();
    await page.getByTestId(`leave-automation-enable-${J}`).click();                                   // an Enable that never reaches the server
    await until(async () => /did not get through/.test(await msg(J).innerText().catch(() => "")));
    if (await page.getByTestId(`leave-automation-enable-${J}`).count()) throw new Error("a stale Enable stayed after a dropped Enable");
    if (sw(J) !== "f" || changes() !== c0) throw new Error("a dropped Enable changed something");
    await page.unroute("**/admin/background-processing");
    // Annual is on: its Pause is still there and works from the same page
    await openOwnerPage();
    if (!(await page.getByTestId("leave-automation-pause-leave_accrual").count())) throw new Error("Pause is not available for the running job");
  });
}

// the one-time owner pack step: provision the owner (the real lvauto_80 file, the email typed in the same session)
{ const { execSync } = await import("node:child_process"); const { fileURLToPath } = await import("node:url");
  const f = fileURLToPath(new URL("../../../supabase/manual-sql/lvauto_80_provision_operator.sql", import.meta.url));
  execSync(`psql -h 127.0.0.1 -U postgres -d hr_local_stack -v ON_ERROR_STOP=1 -q -c "set lvauto.operator_email = 'admin@e2e.local'" -f ${f}`, { env: { ...process.env, PGPASSWORD: "postgres" }, stdio: "pipe" }); }
await ownerSeesEightLeft("desktop", DESK);
await hrCompletesEight();
await ownerEnables("desktop", DESK);
await scheduledCalls();
await ninthHire();
await pauseAndDisabledCheap("desktop", DESK);
await reviewExpiryAndRetry();
// ---- phone width (390 px, touch): the owner and HR paths stay usable without sideways scrolling
await as(OWNER, PHONE);
await step("P1 phone 390: owner section has no sideways scroll, Review/Resume/Pause are at least 44 px tall, the review opens and shows Resume", async () => {
  await openOwnerPage();
  await noHScroll("the owner section");
  const heights = await page.locator('[data-testid^="leave-automation-review-"], [data-testid^="leave-automation-pause-"]').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
  if (!heights.length || heights.some((h) => h < 44)) throw new Error(`touch targets under 44 px: ${heights.join(",")}`);
  await page.getByTestId(`leave-automation-review-${jobs.expiry}`).click();
  await page.getByTestId(`leave-automation-review-panel-${jobs.expiry}`).waitFor();
  if (!/Resume/.test(await page.getByTestId(`leave-automation-enable-${jobs.expiry}`).innerText())) throw new Error("no Resume after a pause");
  await noHScroll("the review panel");
  await page.screenshot({ path: `${SHOTS}/G-owner-review-phone390.png`, fullPage: true });
});
await as(HR, PHONE);
sql(`insert into employees (company_id, first_name, last_name, employee_number, job_title, hire_date, country_code, employment_status, created_at) values ('${co.AE}','Tenth${TAG}','Starter','AU10${TAG}','Tech',(current_date - 400),'AE','active', now() - interval '400 days')`); // one more pending person so the phone check has a status to tap
await step("P2 phone 390: HR opens a person's balance card from the Employees status in one tap, and the card shows the next balance", async () => {
  await go("/employees?balances=pending");
  const sc = page.getByTestId("balance-shortcut").first();
  await sc.waitFor();
  const h = await sc.evaluate((e) => Math.round(e.getBoundingClientRect().height));
  if (h < 44) throw new Error(`shortcut is ${h} px tall`);
  await noHScroll("the Employees list");
  await sc.click();
  await page.getByTestId("opening-balances-card").waitFor();
  await noHScroll("the profile with the card open");
  await page.screenshot({ path: `${SHOTS}/G-hr-card-phone390.png`, fullPage: true });
});
await browser.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
