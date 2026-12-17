// Round 2 People/Finance acceptance (LOCAL stack only; fictional data; writes to the database it drives). Needs `seed/r2-people-finance.sh`, then the built app.
// Fixture operations (psql) are kept apart from browser actions (page.*): every fixture line is tagged FIXTURE in the log.
import { chromium, newPage, login, psql, BASE } from "./lib.mjs";
import { mkdirSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/r2-shots"; mkdirSync(SHOTS, { recursive: true });
const U = "00000000-0000-4000-8000", CO = `${U}-00000000a001`, EVE = `${U}-0000000000e5`, HR = `${U}-0000000000a2`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };
const fixture = (what, sql) => { console.log("FIXTURE", what); return psql(sql); };
const q = (sql) => psql(sql);
const entry = (y, m, days = 3) => fixture(`leave encashment ${days}d ${y}-${m}`, `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${EVE}','annual','${y}-${String(m).padStart(2, "0")}-10','encashment',${days},'${HR}')`);
const runId = (m, y = 2041) => q(`select id from payroll_export_runs where period_month=${m} and period_year=${y}`);
const ledgerFp = () => q("select count(*)||'/'||coalesce(sum(amount_days),0) from leave_ledger where entry_type='encashment'");
const accept = (page) => page.on("dialog", (d) => d.accept());
const body = (page) => page.locator("body").innerText();

const browser = await chromium.launch();
const mobile = (theme) => newPage(browser, { width: 390, height: 844 }, theme);
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

async function createRun(page, month, year = 2041) {
  await page.goto(`${BASE}/payroll`); await page.waitForLoadState("networkidle");
  await page.locator("#periodMonth").fill(String(month)); await page.locator("#periodYear").fill(String(year));
  await page.getByRole("button", { name: /generate lines/i }).click();
  await page.waitForURL(/\/payroll\/[0-9a-f-]{36}/, { timeout: 20000 });
  return page.url().split("/").pop();
}
async function decideInApprovals(email, run, decision, reason) {
  const p = await newPage(browser, { width: 1366, height: 900 }, "light"); accept(p); await login(p, email);
  await p.goto(`${BASE}/approvals`); await p.waitForLoadState("networkidle");
  const card = p.locator("tr", { hasText: new RegExp(`^\\s*${run.m}/${run.y}`) }).first();
  if (decision === "approved") await card.getByRole("button", { name: /^approve$/i }).click();
  else { await card.getByRole("button", { name: /^reject$/i }).click(); await p.getByPlaceholder(/reason/i).fill(reason ?? "Not now"); await p.getByRole("button", { name: /confirm reject/i }).click(); }
  await p.waitForTimeout(1500);
  const text = await body(p);
  return { p, text };
}


const SUBMITTER = "fin2@e2e.local", APPROVER1 = "fin1@e2e.local";
const status = (id) => q(`select status from payroll_export_runs where id='${id}'`);
const encLines = (id) => q(`select count(*) from payroll_export_lines where run_id='${id}' and component_code='leave_encashment'`);
const fin = await newPage(browser, { width: 1366, height: 900 }, "light"); accept(fin); await login(fin, SUBMITTER);
const submit = async (p) => { await p.getByRole("button", { name: /submit for approval/i }).click(); await p.waitForTimeout(2500); };
const alerts = (p) => p.locator("[role=alert], .text-destructive").allInnerTexts().then((a) => a.join(" | "));

console.log("== 1. Normal run: salary + genuine monetary 3, two approval steps, mark sent once ==");
const ledger0 = await ledgerFp();
const rid1 = await createRun(fin, 1);
await fin.locator("#employeeId").selectOption({ label: "Eve Employee" }); await fin.locator("#componentCode").selectOption("bonus");
await fin.locator("#label").fill("Genuine bonus"); await fin.locator("#amount").fill("3");
await fin.getByRole("button", { name: /add manual line/i }).click(); await fin.waitForTimeout(1800);
ok(q(`select count(*) from payroll_export_lines where run_id='${rid1}' and component_code='bonus' and amount=3`) === "1", "genuine monetary 3 stored as a bonus line");
await fin.reload(); await fin.waitForLoadState("networkidle");
ok(!/On hold/i.test(await body(fin)) && /AED 6003/.test(await body(fin)), "clean run: no hold; the monetary 3 is in the employee total (AED 6003)");
await shot(fin, "01-clean-run-1366-light");
await submit(fin);
ok(["submitted", "pending_approval"].includes(status(rid1)), "clean run submitted: " + status(rid1));
await decideInApprovals(APPROVER1, { m: 1, y: 2041 }, "approved");
ok(q(`select decision from approvals where entity_id='${rid1}' and step_order=1`) === "approved", "step 1 approved");
await decideInApprovals("ceo@e2e.local", { m: 1, y: 2041 }, "approved");
ok(status(rid1) === "approved", "step 2 (CEO) approved: run approved");
await fin.goto(`${BASE}/payroll/${rid1}`); await fin.waitForLoadState("networkidle");
await fin.getByRole("button", { name: /mark as sent/i }).click(); await fin.waitForTimeout(2000);
ok(q(`select sent_at is not null from payroll_export_runs where id='${rid1}'`) === "t", "marked sent once");
const sentAt1 = q(`select sent_at from payroll_export_runs where id='${rid1}'`);
await fin.reload(); await fin.waitForLoadState("networkidle");
ok((await fin.getByRole("button", { name: /mark as sent/i }).count()) === 0, "no second Mark as sent offered; sent date kept " + sentAt1);
ok((await ledgerFp()) === ledger0, "leave ledger unchanged by a normal run: " + ledger0);
await shot(fin, "02-sent-clean-1366-light");

console.log("== 2. Automatic 3-day line: held, days not money, re-check twice without duplication ==");
entry(2041, 2);
const rid2 = await createRun(fin, 2);
let t = await body(fin);
ok(/On hold/i.test(t) && /3 days - amount pending/.test(t), "affected run on hold; the line reads '3 days - amount pending'");
ok(!/AED 3\b/.test(t) && /partial, leave encashment pending/.test(t), "days are not shown as money; totals say partial");
ok(await fin.getByRole("button", { name: /submit for approval/i }).isDisabled(), "Submit for approval is disabled");
ok((await fin.getByRole("button", { name: /^delete$/i }).count()) === 3, "no Delete control on the automatic line (3 salary lines only)");
ok(!/delete (the|that) line|delete (the|this) run to/i.test(t), "no advice to delete a line or run to clear the hold");
await shot(fin, "03-affected-draft-1366-light");
for (let i = 0; i < 2; i++) { await fin.getByRole("button", { name: /re-check for new lines/i }).click(); await fin.waitForTimeout(1800); }
ok(encLines(rid2) === "1", "re-check twice: still exactly one encashment line");
ok(status(rid2) === "draft", "run still draft");
{ const m = await mobile("dark"); await login(m, SUBMITTER); await m.goto(`${BASE}/payroll/${rid2}`); await m.waitForLoadState("networkidle"); await shot(m, "04-affected-draft-390-dark"); ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "390px dark: no horizontal overflow (affected draft)"); }
{ const m = await mobile("light"); await login(m, SUBMITTER); await m.goto(`${BASE}/payroll/${rid2}`); await m.waitForLoadState("networkidle"); await shot(m, "05-affected-draft-390-light"); ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "390px light: no horizontal overflow (affected draft)"); }

console.log("== 3. Late entry on an unsent draft: first refusal, then re-check ==");
const rid3 = await createRun(fin, 3);
ok(encLines(rid3) === "0", "draft generated without encashment");
entry(2041, 3);
await fin.goto(`${BASE}/payroll/${rid3}`); await fin.waitForLoadState("networkidle");
await submit(fin);
const late = await alerts(fin);
console.log("MESSAGE (late entry, draft):", late);
ok(/recorded after the run was generated/i.test(late) && /Re-check for new lines/i.test(late), "late entry: refusal names the cause and offers Re-check (draft)");
ok(!/delete/i.test(late) && !/converted|into money/i.test(late), "late entry: no delete advice, no claim that re-check converts days to money");
ok(status(rid3) === "draft" && q(`select count(*) from approvals where entity_id='${rid3}'`) === "0", "run still draft; no approval record");
await shot(fin, "06-late-entry-refusal-1366-light");
await fin.getByRole("button", { name: /re-check for new lines/i }).click(); await fin.waitForTimeout(1800);
await fin.reload(); await fin.waitForLoadState("networkidle");
ok(encLines(rid3) === "1" && /3 days - amount pending/.test(await body(fin)) && /On hold/i.test(await body(fin)), "after re-check: one line, 3 days, run held");

console.log("== 4. Entry added between the two approval steps ==");
const rid4 = await createRun(fin, 4);
await submit(fin);
await decideInApprovals(APPROVER1, { m: 4, y: 2041 }, "approved");
ok(q(`select decision from approvals where entity_id='${rid4}' and step_order=1`) === "approved", "step 1 approved");
entry(2041, 4);
const ledgerMid = await ledgerFp();
const refused = await decideInApprovals("ceo@e2e.local", { m: 4, y: 2041 }, "approved");
console.log("MESSAGE (approvals screen):", (await alerts(refused.p)));
const am = await alerts(refused.p);
ok(/cannot be approved/i.test(am) && /reject/i.test(am) && !/re-check for new lines/i.test(am) && !/delete/i.test(am), "Approvals screen: accurate message, rejection offered, no re-check offered on a submitted run, no delete advice");
ok(q(`select decision from approvals where entity_id='${rid4}' and step_order=2`) === "pending" && status(rid4) === "pending_approval", "step 2 stays pending; run unchanged");
await shot(refused.p, "07-approvals-refusal-1366-light");
{ const m = await mobile("dark"); await login(m, "ceo@e2e.local"); await m.goto(`${BASE}/approvals`); await m.waitForLoadState("networkidle"); m.on("dialog", (d) => d.accept());
  await m.locator("tr", { hasText: /4\/2041/ }).first().getByRole("button", { name: /^approve$/i }).click(); await m.waitForTimeout(1800);
  await shot(m, "08-approvals-refusal-390-dark"); ok(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "390px dark: Approvals refusal has no horizontal overflow"); }
const rej = await decideInApprovals("ceo@e2e.local", { m: 4, y: 2041 }, "rejected", "Entry added after generation");
ok(status(rid4) === "rejected", "rejection works: run rejected");
ok((await ledgerFp()) === ledgerMid, "no ledger change from the refusal or the rejection");

console.log("== 5. Approved but unsent run with automatic encashment ==");
entry(2041, 5);
const rid5 = await createRun(fin, 5);
fixture("approve run 5 on a trusted path (no staff route reaches approved without a decision)", `update payroll_export_runs set status='approved' where id='${rid5}'`);
await fin.goto(`${BASE}/payroll/${rid5}`); await fin.waitForLoadState("networkidle");
t = await body(fin);
ok(/On hold/i.test(t) && await fin.getByRole("button", { name: /mark as sent/i }).isDisabled(), "approved-unsent affected run: held; Mark as sent disabled");
ok(/cannot be marked as sent/i.test(t), "message says it cannot be marked as sent yet");
await shot(fin, "09-approved-unsent-held-1366-light");

console.log("== 6. Sent history with a legacy edited quantity, and mixed currency ==");
entry(2041, 6);
const rid6 = await createRun(fin, 6);
fixture("legacy edit of the day quantity, run approved and sent 2041-07-01 (trusted path)", `update payroll_export_lines set amount=250, is_manual=true where run_id='${rid6}' and component_code='leave_encashment'; update payroll_export_runs set status='approved', sent_at='2041-07-01T09:00:00Z' where id='${rid6}'`);
fixture("a USD manual line on the sent run, for mixed-currency totals", `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, label, is_manual, created_by) values ('${rid6}','${EVE}','bonus',100,'USD','USD bonus',true,'${U}-0000000000b2')`);
for (const [vp, theme, nm] of [[{ width: 1366, height: 900 }, "light", "10-sent-history-1366-light"], [{ width: 390, height: 844 }, "dark", "11-sent-history-390-dark"], [{ width: 390, height: 844 }, "light", "12-sent-history-390-light"]]) {
  const p = await newPage(browser, vp, theme); await login(p, SUBMITTER); await p.goto(`${BASE}/payroll/${rid6}`); await p.waitForLoadState("networkidle"); const tx = await body(p);
  if (nm.startsWith("10")) {
    ok(/Sent on/.test(tx) && !/On hold/i.test(tx) && !/Submit for approval/i.test(tx), "sent history: original sent date, no hold warning, no request to submit");
    ok(/quantity unverified/.test(tx) && !/250 days/.test(tx) && !/AED 250/.test(tx), "edited historical quantity: unverified, not shown as days or money");
    ok(/USD 100/.test(tx) && /AED 6000/.test(tx), "mixed currencies shown separately with their own currency labels");
    ok(!/paid|payment (was|has been) (made|verified)/i.test(tx.replace(/does not show or verify what, if anything, was paid[^.]*\./i, "")), "no false payment claim");
  } else ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${nm}: no horizontal overflow`);
  await shot(p, nm);
}
ok(q(`select sent_at::date from payroll_export_runs where id='${rid6}'`) === "2041-07-01", "first sent date preserved");

console.log("== 7. Self-approval refusal on payroll routing ==");
{ const own = await newPage(browser, { width: 1366, height: 900 }, "light"); accept(own); await login(own, APPROVER1);
  const rid7 = await createRun(own, 7); await own.getByRole("button", { name: /submit for approval/i }).click(); await own.waitForTimeout(2500);
  const m7 = await alerts(own); console.log("MESSAGE (self-approval):", m7);
  ok(/can.t approve your own request/i.test(m7) && status(rid7) === "draft", "the submitter who is also the resolved approver is refused in words; run stays draft"); }
console.log(`RESULT pass=${pass} fail=${fail}`);
await browser.close();
process.exit(fail ? 1 : 0);
