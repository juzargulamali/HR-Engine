// Round 2 People/Finance acceptance, part 2 (LOCAL stack only; fictional data; writes to the database it drives). Run after seed/r2-people-finance.sh.
// Settlement with mixed currencies, employee assets (assign, outstanding for a leaver, return), deactivated caller, Audit Log profiles filter, HR Suggestions.
import { chromium, newPage, login, psql, BASE, PASSWORD } from "./lib.mjs";
import { mkdirSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/r2-shots"; mkdirSync(SHOTS, { recursive: true });
const U = "00000000-0000-4000-8000", POLA = "00000000-0000-4000-8000-0000000000f9", CO = `${U}-00000000a001`, LEO = `${U}-0000000000e7`, EVE = `${U}-0000000000e5`, HRU = `${U}-0000000000a2`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };
const fixture = (what, sql) => { console.log("FIXTURE", what); return psql(sql); };
const q = (sql) => psql(sql);
const body = (p) => p.locator("body").innerText();
const browser = await chromium.launch();
// Trace helper (correction round): a login attempt that reports where it ended instead of throwing, so the state of the account at each step is visible.
const profileState = () => q(`select is_active || '/' || account_status from profiles where id='${HRU}'`);
const attemptLogin = async (email) => {
  const pg = await newPage(browser, { width: 1366, height: 900 }, "light");
  await pg.goto(`${BASE}/login`); await pg.getByLabel(/email/i).fill(email); await pg.getByLabel(/password/i).first().fill(PASSWORD);
  await pg.getByRole("button", { name: /sign in|log in/i }).click();
  const left = await pg.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).then(() => true, () => false);
  const out = { left, url: new URL(pg.url()).pathname, text: (await pg.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 160) };
  return { pg, ...out };
};

const shot = (p, n) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });
const alerts = (p) => p.locator("[role=alert], .text-destructive").allInnerTexts().then((a) => a.join(" | "));

fixture("Leo is a leaver (terminated 2041-08-31) with an approved AED claim and an approved USD claim", `
  update employees set employment_status='terminated', termination_date='2041-08-31' where id='${LEO}';
  insert into reimbursement_claims (id, employee_id, claim_date, currency, status) values ('${U}-0000000000c1','${LEO}','2041-08-01','AED','approved'), ('${U}-0000000000c2','${LEO}','2041-08-02','USD','approved');
  insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${U}-0000000000c1',1,'2041-08-01','travel',200), ('${U}-0000000000c2',1,'2041-08-02','travel',50);`);

console.log("== A. Mixed-currency settlement (HR, 1366x900) ==");
const hr = await newPage(browser, { width: 1366, height: 900 }, "light"); hr.on("dialog", (d) => d.accept()); await login(hr, "hr@e2e.local");
await hr.goto(`${BASE}/employees/${LEO}?tab=insurance-loans`); await hr.waitForLoadState("networkidle");
const addLoan = async (type, amount, cur) => {
  await hr.locator("#loanType").selectOption(type); await hr.locator("#issuedDate").fill("2041-06-01"); await hr.locator("#amount").fill(String(amount)); await hr.locator("#currency").fill(cur);
  await hr.getByRole("button", { name: /add record/i }).click(); await hr.waitForTimeout(1800);
};
await addLoan("loan", 1000, "AED");
await addLoan("cash_advance", 500, "USD");
ok(q(`select string_agg(loan_type||':'||currency||':'||amount, ',' order by loan_type) from employee_loans where employee_id='${LEO}'`) === "cash_advance:USD:500.00,loan:AED:1000.00", "an AED-salary employee holds an AED loan and a USD cash advance (kept as entered)");
await hr.goto(`${BASE}/employees/${LEO}?tab=compensation`); await hr.waitForLoadState("networkidle");
let t = await body(hr);
ok(/USD 500/.test(t) && /Cash advance/i.test(t), "the USD cash advance is listed with its own currency");
ok(/−\s?USD 500|-\s?USD 500|Deduct/i.test(t), "its deduction sign is kept");
ok(/Total withheld/i.test(t), "the combined total is withheld while unlike currencies are present"); // HR Batch 1 (row 96): the card now says "Total withheld"
ok(!/Total for the components above\s*:?\s*AED/i.test(t), "no misleading combined AED total");
await shot(hr, "20-settlement-mixed-1366-light");
fixture("a Saudi leaver with current SAR compensation: the statutory rate form applies to Saudi Arabia", `insert into companies (id, legal_name, country_code, default_currency) values ('${U}-00000000a003','Enginious Local SA','SA','SAR'); insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, termination_date) values ('${POLA}','S-1','${U}-00000000a003','SA','Sara','Saudi','2024-01-01','terminated','2041-08-31'); insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, created_by) values ('${POLA}','2024-01-01',8000,'{}','SAR','${HRU}')`);
await hr.goto(`${BASE}/employees/${POLA}?tab=compensation`); await hr.waitForLoadState("networkidle");
await hr.locator("#leaveEncashmentDailyRate").fill("200"); await hr.getByRole("button", { name: /save rate|save new rate/i }).click(); await hr.waitForTimeout(2000);
ok(q(`select leave_encashment_daily_rate::text from termination_settlement_inputs where employee_id='${POLA}'`).startsWith("200"), "authorised daily rate saved");
await hr.reload(); await hr.waitForLoadState("networkidle"); t = await body(hr);
ok(/Saved by/i.test(t), "the saved rate shows who saved it and when");
ok(Number(q(`select count(*) from audit_log where table_name='termination_settlement_inputs'`)) >= 1, "the save is in the audit history");
for (const [vp, th, n] of [[{ width: 390, height: 844 }, "dark", "21-settlement-390-dark"], [{ width: 390, height: 844 }, "light", "22-settlement-390-light"]]) {
  const m = await newPage(browser, vp, th); await login(m, "hr@e2e.local"); await m.goto(`${BASE}/employees/${LEO}?tab=compensation`); await m.waitForLoadState("networkidle");
  ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${n}: no horizontal overflow`); await shot(m, n);
}

console.log("== B. Employee assets: assign, leaver outstanding, return (HR) ==");
await hr.goto(`${BASE}/assets`); await hr.waitForLoadState("networkidle");
if (await hr.locator("#assetTag").count()) {
  await hr.locator("#assetTag").fill("R2-LAP-1"); await hr.locator("#category").fill("Laptop"); await hr.getByRole("button", { name: /add asset|create|save/i }).first().click(); await hr.waitForTimeout(1800);
}
ok(q("select count(*) from assets where asset_tag='R2-LAP-1'") === "1", "asset registered");
await hr.goto(`${BASE}/employees/${LEO}?tab=assets`); await hr.waitForLoadState("networkidle");
await hr.locator("#assetId").selectOption({ index: 1 }); await hr.getByRole("button", { name: /assign|issue/i }).first().click(); await hr.waitForTimeout(1800);
ok(q(`select count(*) from asset_assignments where employee_id='${LEO}' and returned_date is null`) === "1", "asset assigned to the leaver (one open assignment)");
t = await body(hr);
ok(/R2-LAP-1/.test(t) && /left|leaving|still out|outstanding/i.test(t), "the leaver's profile shows the item still out");
await shot(hr, "23-assets-leaver-profile-1366-light");
await hr.goto(`${BASE}/assets`); await hr.waitForLoadState("networkidle"); t = await body(hr);
ok(/Outstanding returns/.test(t) && /R2-LAP-1/.test(t) && /left or is leaving while still holding|left or are leaving while still holding/.test(t), "the Assets page lists the leaver and the item under Outstanding returns");
ok(/Inventory, with people/.test(t), "employee assets are kept distinct from operational Inventory (pointer only)");
await shot(hr, "24-assets-outstanding-1366-light");
{ const m = await newPage(browser, { width: 390, height: 844 }, "dark"); await login(m, "hr@e2e.local"); await m.goto(`${BASE}/assets`); await m.waitForLoadState("networkidle");
  ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "390px dark: Assets page has no horizontal overflow"); await shot(m, "25-assets-outstanding-390-dark"); }
await hr.goto(`${BASE}/employees/${LEO}?tab=assets`); await hr.waitForLoadState("networkidle");
await hr.getByRole("button", { name: /^return$/i }).first().click(); await hr.getByRole("button", { name: /confirm return/i }).click(); await hr.waitForTimeout(2000);
ok(q(`select count(*) from asset_assignments where employee_id='${LEO}' and returned_date is null`) === "0", "return recorded; no open assignment");
await hr.goto(`${BASE}/assets`); await hr.waitForLoadState("networkidle");
ok(/Nothing from this register is out with anyone/.test(await body(hr)), "Outstanding returns is clear after the return");

console.log("== C. Deactivated caller on the same protected records ==");
const sess = await newPage(browser, { width: 1366, height: 900 }, "light"); await login(sess, "hr@e2e.local");
await sess.goto(`${BASE}/employees/${LEO}?tab=compensation`); await sess.waitForLoadState("networkidle");
ok(/Final settlement/.test(await body(sess)), "active HR sees the final settlement");
fixture("deactivate the HR account while its session survives", `update profiles set is_active=false, account_status='deactivated' where id='${HRU}'`);
await sess.reload(); await sess.waitForLoadState("networkidle"); t = await body(sess);
ok(!/USD 500/.test(t) && !/Daily rate entered for exit leave/.test(t), "deactivated session no longer sees settlement figures");
await shot(sess, "26-deactivated-settlement-1366-light");
await sess.goto(`${BASE}/employees/${LEO}?tab=insurance-loans`); await sess.waitForLoadState("networkidle");
ok(!/cash_advance|Cash advance/i.test(await body(sess)) || /could not|not active|no access|sign/i.test(await body(sess)), "deactivated session sees no loan records (or is told it cannot)");
ok(q(`select count(*) from employee_loans where employee_id='${LEO}'`) === "2", "the stored loan records are untouched");
{ const d = await attemptLogin("hr@e2e.local"); console.log(`TRACE deactivated profile ${profileState()}: a NEW sign-in as hr@ ends at ${d.url} (left login page: ${d.left}); page: ${d.text}`); await d.pg.context().close();
  ok(!d.left || /sign in|not active|deactivated|no access|disabled/i.test(d.text) === true, "a deactivated account cannot start a NEW session (the revoked access stays denied)"); }
// The product's own reactivation (System Administrator, People & Access) sets the profile AND lifts the sign-in ban in Auth. The first deactivation above made the app ban the sign-in (local_auth.credentials), so a profile-only SQL update left the account refused at sign-in: this fixture now does both halves, in that order.
fixture("reactivate the HR account (profile and the sign-in ban, as the product's reactivation does)", `update profiles set is_active=true, account_status='active' where id='${HRU}'; update local_auth.credentials set banned_until=null where user_id='${HRU}';`);

console.log("== D. Audit Log profiles filter (System Administrator) ==");
fixture("a profile status change to leave an audit row", `update profiles set full_name = full_name where id='${EVE}'`);
const adm = await newPage(browser, { width: 1366, height: 900 }, "light"); await login(adm, "admin@e2e.local");
await adm.goto(`${BASE}/audit-log?table=profiles`); await adm.waitForLoadState("networkidle"); t = await body(adm);
ok(!/could not load/i.test(t) && /Audit/i.test(t), "Audit Log opens with the profiles filter and does not claim it could not load");
await shot(adm, "27-audit-profiles-1366-light");

console.log("== E. HR Suggestions: employee-linked draft, truthful decision ==");
fixture("an employee-linked suggestion", `insert into ai_drafts (id, entity_type, entity_id, proposed_action, proposed_payload, rationale, created_by_agent, status) values ('${U}-0000000000d9','leave_ledger',null,'adjust_balance',jsonb_build_object('employee_id','${EVE}','leave_type_code','annual','amount_days',1),'Fictional correction','fictional-agent','draft')`);
console.log(`TRACE before the HR Suggestions sign-in: profile ${profileState()}`);
const la = await attemptLogin("hr@e2e.local"); console.log(`TRACE sign-in as hr@ after reactivation ends at ${la.url} (left login page: ${la.left}); page: ${la.text}`);
const sug = la.pg; sug.on("dialog", (d) => d.accept());
if (!la.left) { ok(false, "an eligible, reactivated HR session could not sign in: " + la.text); console.log(`RESULT pass=${pass} fail=${fail}`); await browser.close(); process.exit(1); }
await sug.goto(`${BASE}/ai-suggestions`); await sug.waitForLoadState("networkidle"); t = await body(sug);
ok(/Fictional correction/.test(t), "HR sees the employee-linked suggestion");
await shot(sug, "28-hr-suggestions-1366-light");
const rejectBtn = sug.getByRole("button", { name: /reject|dismiss/i }).first();
if (await rejectBtn.count()) { await rejectBtn.click(); await sug.waitForTimeout(2000); }
ok(q(`select status from ai_drafts where id='${U}-0000000000d9'`) === "rejected", "rejecting is recorded as rejected (stored state matches the screen)");
ok(q(`select count(*) from leave_ledger where employee_id='${EVE}'`) === "0", "no ledger change from rejecting a suggestion");

console.log(`RESULT pass=${pass} fail=${fail}`);
await browser.close();
process.exit(fail ? 1 : 0);
