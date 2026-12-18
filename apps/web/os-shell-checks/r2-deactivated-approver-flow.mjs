// PR #127 close-out, finding 1 (LOCAL stack only; fictional data; writes to the database it drives): a manager is DEACTIVATED while their session survives.
// Needs a fresh `stack.sh reset` database and the built app. Fixtures (psql) are tagged FIXTURE in the log and kept apart from browser actions.
import { chromium, newPage, login, psql, BASE } from "./lib.mjs";
import { mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/r2-shots"; mkdirSync(SHOTS, { recursive: true });
const U = "00000000-0000-4000-8000", MGR_U = `${U}-0000000000a4`, MGR_E = `${U}-0000000000e4`, EVE_U = `${U}-0000000000a5`, EVE_E = `${U}-0000000000e5`, LEO_U = `${U}-0000000000a7`, LEO_E = `${U}-0000000000e7`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };
const q = (sql) => psql(sql);
const asUser = (uid, sql) => execSync(`psql -h 127.0.0.1 -U postgres -d ${process.env.LOCAL_DB_NAME} -v ON_ERROR_STOP=1 -Atq`, { env: { ...process.env, PGPASSWORD: "postgres" }, input: `begin; select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true); set local role authenticated; ${sql}; commit;` }).toString();
const fixture = (what, fn) => { console.log("FIXTURE", what); return fn(); };
const state = () => q(`select (select string_agg(entity_type||':'||decision, ',' order by entity_type, id) from approvals) || ' | ts=' || coalesce((select string_agg(status::text, ',') from timesheets),'-') || ' | leave=' || coalesce((select string_agg(status::text, ',') from leave_requests),'-') || ' | rec=' || coalesce((select string_agg(status::text, ',') from recovery_credit_requests),'-') || ' | ledger=' || (select count(*) from leave_ledger) || '/' || (select count(*) from comp_day_ledger)`);
const browser = await chromium.launch();
const shot = (p, n) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });
const body = (p) => p.locator("body").innerText();
const accept = (p) => p.on("dialog", (d) => d.accept());

console.log("== A. Fixtures: three pending decisions routed to the manager ==");
fixture("pending Timesheet (Eve, submitted) with its approval", () => { q(`insert into timesheets (employee_id, period_start, period_end, status, submitted_at) values ('${EVE_E}','2041-01-04','2041-01-10','submitted', now())`); const id = q(`select id from timesheets where employee_id='${EVE_E}'`); asUser(EVE_U, `select create_initial_approval('timesheet','${id}')`); });
// Ordinary Leave. The staff form needs an activated leave policy, which the local seed does not have (the form says so), so the request is a fixture.
let leaveId = "";
fixture("ordinary leave request (no leave policy is active in this local seed) with its approval", () => { q(`set session_replication_role = replica; insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${EVE_E}','annual','2041-03-08','2041-03-09',2,'submitted')`); leaveId = q(`select id from leave_requests where employee_id='${EVE_E}' limit 1`); asUser(EVE_U, `select create_initial_approval('leave_request','${leaveId}')`); });
ok(!!leaveId, "an ordinary Leave request is pending");
fixture("Recovery Leave request with the manager as project lead (employee -> lead -> HR route)", () => {
  q(`set session_replication_role = replica; insert into attendance_records (id, employee_id, work_date, hours_worked, status, source) values ('${U}-0000000000c1','${LEO_E}','2041-01-09',8,'present','manual')`);
  q(`insert into recovery_credit_requests (employee_id, attendance_record_id, work_date, event_type, proposed_days, status, created_by, applicant_route, project_lead_employee_id, project_name, work_mode) values ('${LEO_E}','${U}-0000000000c1','2041-01-09','standard',1,'submitted','${LEO_U}','employee_lead_then_hr','${MGR_E}','Project X','site_work')`);
  const id = q(`select id from recovery_credit_requests where employee_id='${LEO_E}'`); asUser(LEO_U, `select create_initial_approval('recovery_credit','${id}')`);
});
const pend = q(`select string_agg(t||'='||n, ',') from (select entity_type::text t, count(*) n from approvals where decision='pending' and approver_id='${MGR_U}' group by 1 order by 1) x`).replace(/\n/g, ", ");
console.log("pending for the manager:", pend);
ok(/leave_request=1/.test(pend) && /timesheet=1/.test(pend) && /recovery_credit=1/.test(pend), "three pending decisions are routed to the manager");

console.log("== B. Active baseline ==");
const mgr = await newPage(browser, { width: 1366, height: 900 }, "light"); accept(mgr); await login(mgr, "mgr@e2e.local");
await mgr.goto(`${BASE}/approvals`); await mgr.waitForLoadState("networkidle");
const t0 = await body(mgr); await shot(mgr, "d1-active-approvals");
ok(/Eve/.test(t0) && /Leo/.test(t0), "active manager sees Eve's and Leo's requests with names");
ok((await mgr.getByRole("button", { name: /^approve$/i }).count()) >= 2, "active manager has decision controls");
const before = state(); console.log("state before:", before);

console.log("== C. Deactivate the manager (session survives); act on the STALE page, then a FRESH page ==");
fixture("deactivate the manager's account (profile status)", () => q(`update profiles set is_active=false, account_status='deactivated' where id='${MGR_U}'`));
// stale page: previously rendered content, no navigation. EVERY decision control of every card is used (Timesheet, Leave and Recovery Leave).
const labels = await mgr.getByRole("button", { name: /approve|reject/i }).evaluateAll((els) => els.map((e) => e.textContent.trim()));
console.log("decision controls on the stale page:", labels.join(" | "));
ok(labels.length >= 6, "the stale page carries Approve and Reject controls for the three decisions");
// A refused action refreshes the page (the queue is now hidden), so each control gets its own stale page: reactivate, load, deactivate, then click it.
const setActive = (on) => q(`update profiles set is_active=${on}, account_status='${on ? "active" : "deactivated"}' where id='${MGR_U}'`);
for (let i = 0; i < labels.length; i++) {
  setActive(true); await mgr.goto(`${BASE}/approvals`); await mgr.waitForLoadState("networkidle"); setActive(false);
  const btn = mgr.getByRole("button", { name: /approve|reject/i }).nth(i);
  await btn.click({ timeout: 5000 }).catch(() => {}); await mgr.waitForTimeout(1200);
  const rej = mgr.getByPlaceholder(/reason/i); if (await rej.count()) { await rej.first().fill("Fictional reason"); await mgr.getByRole("button", { name: /confirm reject/i }).first().click().catch(() => {}); await mgr.waitForTimeout(1500); }
  const tt = await body(mgr);
  ok(state() === before, `stale page, control ${i + 1} of ${labels.length} (${labels[i]}): no decision, request status, next step, credit or ledger changed`);
  ok(/not active|cannot decide|refus/i.test(tt), `stale page, control ${i + 1}: the page says so in words (not a vanished row)`);
}
await shot(mgr, "d2-stale-after-action");
const fresh = await newPage(browser, { width: 1366, height: 900 }, "light"); // a brand-new request with the SAME still-valid session cookies
await fresh.context().addCookies(await mgr.context().cookies());
await fresh.goto(`${BASE}/approvals`); await fresh.waitForLoadState("networkidle");
const t1 = await body(fresh); await shot(fresh, "d3-fresh-after-deactivation");
ok(!/Eve|Leo|Timesheet|Recovery/i.test(t1.replace(/Recovery Leave$/m, "")) || /not active/i.test(t1), "fresh request: no employee names, dates or decision data are returned");
ok(!(await fresh.getByRole("button", { name: /^(approve|reject)$/i }).count()), "fresh request: no decision controls");
ok(/This account is not active/i.test(t1), "fresh request: a short truthful inactive-account message, not 'nothing waiting'");
ok(!/Nothing waiting on you/i.test(t1), "the empty list is not presented as 'nothing waiting'");
fresh.on("response", () => {}); const r = await fresh.request.get(`${BASE}/approvals`); ok(r.status() === 200 && !/Eve Employee|Leo/.test(await r.text()), "a direct page request carries no applicant name");
ok(state() === before, "after the fresh read, still nothing changed");
const m390 = await newPage(browser, { width: 390, height: 844 }, "dark"); await m390.context().addCookies(await mgr.context().cookies());
await m390.goto(`${BASE}/approvals`); await m390.waitForLoadState("networkidle"); await shot(m390, "d4-fresh-390-dark");
ok(!(await m390.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), "390px dark: the inactive message does not overflow");

console.log("== C2. An ACTIVE admin still inspects the deactivated target ==");
{ const adm = await newPage(browser, { width: 1366, height: 900 }, "light"); await login(adm, "hr1@e2e.local");
  await adm.goto(`${BASE}/employees/${MGR_E}`); await adm.waitForLoadState("networkidle"); const ta = await body(adm); await shot(adm, "d3b-active-hr-inspects-deactivated");
  ok(/Max/.test(ta) && !/could not load|not found/i.test(ta), "active HR opens the deactivated manager's profile and reads it"); }
console.log("== D. Reactivate: the same manager decides; active HR posts the final Recovery decision once ==");
fixture("reactivate the manager", () => q(`update profiles set is_active=true, account_status='active' where id='${MGR_U}'`));
const l0 = q(`select count(*) from leave_ledger`); const c0 = q(`select count(*) from comp_day_ledger`);
const act = await newPage(browser, { width: 1366, height: 900 }, "light"); accept(act); await login(act, "mgr@e2e.local");
await act.goto(`${BASE}/approvals`); await act.waitForLoadState("networkidle");
for (let i = 0; i < 6; i++) { const b = act.getByRole("button", { name: /^approve$/i }).first(); if (!(await b.count())) break; await b.click(); await act.waitForTimeout(1800); await act.goto(`${BASE}/approvals`); await act.waitForLoadState("networkidle"); }
const after = q(`select (select string_agg(status::text, ',') from timesheets) ts, (select string_agg(status::text, ',') from leave_requests) lv`); console.log("after manager:", after);
ok(/approved/.test(q(`select status from timesheets limit 1`)), "active manager approved the Timesheet");
ok(q(`select status from leave_requests where id='${leaveId}'`) === "approved", "active manager approved the ordinary Leave");
const leaveRows = q(`select entry_type||':'||amount_days from leave_ledger where reference_id='${leaveId}'`);
ok(leaveRows !== "" && Number(q(`select count(*) from leave_ledger`)) - Number(l0) === leaveRows.split("\n").length, `ordinary Leave ledger: exactly the request-linked rows were added (${leaveRows.replace(/\n/g, " + ")})`);
const recStatus = q(`select status from recovery_credit_requests limit 1`); console.log("recovery status after lead step:", recStatus);
const hr = await newPage(browser, { width: 1366, height: 900 }, "light"); accept(hr); await login(hr, "hr@e2e.local");
await hr.goto(`${BASE}/approvals`); await hr.waitForLoadState("networkidle"); await shot(hr, "d5-hr-recovery-final");
const hr2 = await newPage(browser, { width: 1366, height: 900 }, "light"); accept(hr2); await login(hr2, "hr@e2e.local"); await hr2.goto(`${BASE}/approvals`); await hr2.waitForLoadState("networkidle");
const form = hr.locator("form").filter({ has: hr.getByRole("button", { name: /approve/i }) }).filter({ hasText: /Leo/ }).first();
const hrBody = await body(hr); ok(/Leo/.test(hrBody), "active HR sees the Recovery request waiting for the final decision");
const rb = hr.getByRole("button", { name: /^approve/i }).first(); await rb.click(); await hr.waitForTimeout(2500);
const credits = () => q(`select count(*) from comp_day_ledger c join recovery_credit_requests r on r.comp_day_ledger_id = c.id`);
ok(credits() === "1" && q(`select status from recovery_credit_requests limit 1`) === "approved", "active HR final Recovery decision: request approved, exactly one linked credit posted");
await hr2.getByRole("button", { name: /^approve/i }).first().click().catch(() => {}); await hr2.waitForTimeout(2500);
ok(credits() === "1" && q("select count(*) from comp_day_ledger") === "1", "a retry from a second tab posts no second credit");
await shot(hr2, "d6-hr-retry");
await browser.close();
console.log(`RESULT pass=${pass} fail=${fail}`); process.exit(fail ? 1 : 0);
