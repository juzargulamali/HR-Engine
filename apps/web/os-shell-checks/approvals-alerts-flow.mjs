// LOCAL STACK ONLY (seed/approvals-alerts.sh first; writes to the database it drives). Separate signed-in people complete the
// approvals and alerts journeys on the built app. SHOTS_DIR=<dir> saves screenshots. Every name here is invented.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, newPage, login, psql, BASE } from "./lib.mjs";

const DB = process.env.LOCAL_DB_NAME ?? "hr_local_stack";

const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"} ${what}`); if (!ok) failed += 1; };
const browser = await chromium.launch();
const people = {};
const as = async (who, viewport = { width: 1280, height: 900 }, theme = "dark") => {
  const key = `${who}:${viewport.width}:${theme}`;
  if (!people[key]) { const p = await newPage(browser, viewport, theme); p.on("dialog", (d) => d.accept()); await login(p, `${who}@e2e.local`); people[key] = p; }
  return people[key];
};
const go = async (p, path) => { await p.goto(BASE + path); await p.waitForLoadState("networkidle"); };
const main = async (p) => (await p.locator("main").innerText()).replace(/\s+/g, " ");
// Opening panels animate in, so wait before capturing; a sheet is captured as the screen shows it.
const shot = async (p, name) => { if (!SHOTS) return; await p.waitForTimeout(600); await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: !name.includes("sheet") }); };
const count = async (p) => Number((/(\d+) items? needs? your action/.exec(await main(p)) ?? [0, 0])[1]);
const until = async (what, fn) => { for (let i = 0; i < 40; i += 1) { if (await fn()) return check(true, what); await new Promise((r) => setTimeout(r, 250)); } check(false, what); };
const fits = async (p, name) => check(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name}: no sideways scroll`);
const phone = { width: 390, height: 844 };

// 1. HR's own missed finish time.
const hr = await as("hr");
await go(hr, "/attendance");
await hr.getByText(/Forgot to clock out/).click();
await hr.getByLabel(/When you finished/).fill(psql("select to_char((date_trunc('week', now()) - interval '35 hours') at time zone 'UTC', 'YYYY-MM-DD HH24:MI')").replace(" ", "T"));
await hr.getByLabel("What happened").fill("Left the site and forgot");
await shot(hr, "1a-own-finish-propose-desktop-dark");
await hr.getByRole("button", { name: "Send for checking" }).click();
await until("HR's finish time is recorded as waiting, nothing changed yet", async () => psql("select status from hr_self_clock_proposals") === "waiting_approval" && psql("select status from attendance_sessions where id = '00000000-0000-4000-8000-00000000c001'") === "open");
await go(hr, "/approvals?tab=mine");
check(/Your finish time/.test(await main(hr)), "HR sees the request under My requests");

const ceo = await as("ceo");
await go(ceo, "/approvals");
const ceoBefore = await count(ceo);
check(/Finish times to check|finish time/i.test(await main(ceo)), "the reporting manager sees the finish time under For me");
await shot(ceo, "2a-manager-for-me-desktop-dark");
const ceoPhone = await as("ceo", phone, "light");
await go(ceoPhone, "/approvals"); await shot(ceoPhone, "2b-manager-for-me-phone-light"); await fits(ceoPhone, "manager approvals, phone");
check((await count(ceoPhone)) === ceoBefore, "the same count on phone and desktop");
await go(ceo, "/");
check(new RegExp(`Approvals[^]*${ceoBefore}`).test(await main(ceo)), "My Day shows the same number for the manager");
await go(ceo, "/approvals");
await ceo.locator("#own-finish").getByRole("button", { name: "Approve" }).click();
await until("the approved time is applied exactly once", async () => psql("select status || ':' || (select count(*) from attendance_sessions where id = '00000000-0000-4000-8000-00000000c001' and status = 'closed') from hr_self_clock_proposals") === "applied:1");
await go(ceo, "/approvals");
check((await count(ceo)) === ceoBefore, "the finish time leaves the count and the credit it earned takes its place");
await go(hr, "/approvals");
check(/Request a change/.test(await main(hr)), "HR gets the one private notice with Request a change");
await shot(hr, "2c-own-notice-desktop-dark");

// 1b. The rest-day shift earns credit: the manager verifies and approves it in one action.
await go(ceo, "/approvals");
await shot(ceo, "2d-verify-and-approve-desktop-dark");
await ceo.getByLabel("What you checked").first().fill("Checked the site log");
await ceo.getByRole("button", { name: "Verify & Approve" }).click();
await until("one action records the check and the decision, one credit", async () => psql("select count(*) from comp_day_ledger where employee_id = '00000000-0000-4000-8000-0000000000e2' and entry_type = 'earned'") === "1");
await go(ceo, "/approvals");
check((await count(ceo)) === ceoBefore - 1, "the manager's count then drops by one");

// 1c. HR's own leave is due and the reporting founder hands it to the other founder.
await go(ceo, "/approvals");
const cover = ceo.getByTestId("founder-cover");
check(await cover.count() === 1, "the move to the other founder is offered when due");
await cover.locator("summary").click();
await cover.getByLabel("Why").fill("Away until next week");
await cover.getByRole("button", { name: "Move the decision" }).click();
await until("one active owner, the other founder", async () => psql("select count(*) || ':' || min(approver_id::text) from approvals a join leave_requests r on r.id = a.entity_id where r.employee_id = '00000000-0000-4000-8000-0000000000e2' and a.decision = 'pending'") === "1:00000000-0000-4000-8000-0000000000b3");
const cto = await as("cto");
await go(cto, "/approvals");
check(/Hana Resources/.test(await main(cto)), "the other founder now has it under For me");
await shot(cto, "2e-moved-decision-desktop-dark");

// 2. Delayed leave: HR decides with what they confirmed.
check(/Delayed leave you can decide/.test(await main(hr)), "HR is offered the delayed leave");
await hr.getByLabel(/Team cover or the actual absence/).fill("The team confirmed cover");
await hr.locator("#delayed-leave").getByRole("button", { name: "Approve" }).click();
await until("the leave is approved once, as a direct HR decision", async () => psql("select status from leave_requests where employee_id = '00000000-0000-4000-8000-0000000000e5'") === "approved" && psql("select count(*) from approvals where reviewer_basis = 'hr_direct'") === "1");

// 3. Acknowledged alerts: review in place, then check what can move.
await go(hr, "/alerts");
const alerts = await main(hr);
check(/Acknowledged/.test(alerts), "acknowledged alerts are listed");
const review = hr.getByRole("button", { name: "Review" }).first();
await review.focus(); await hr.keyboard.press("Enter");
const dialog = hr.locator("dialog[open]");
await dialog.waitFor();
const detail = (await dialog.innerText()).replace(/\s+/g, " ");
check(/Eve Employee/.test(detail) && /recorded/.test(detail) && /Open the full record/.test(detail), "the popover shows one person, the hours and the full record link");
await shot(hr, "3a-alert-incident-desktop-dark");
await hr.keyboard.press("Escape");
check(await review.evaluate((el) => el === document.activeElement), "Escape closes it and returns focus to Review");
check(psql("select count(*) from recovery_alerts where status = 'acknowledged'") === "2", "opening it changed nothing");
const hrPhone = await as("hr", phone, "light");
await go(hrPhone, "/alerts");
await hrPhone.getByRole("button", { name: "Review" }).first().click();
await shot(hrPhone, "3b-alert-sheet-phone-light"); await fits(hrPhone, "alert sheet, phone");
const box = await hrPhone.locator("dialog[open]").boundingBox();
check(!!box && Math.abs(box.y + box.height - 844) < 3 && box.width >= 388, "on a phone it is a sheet at the bottom");
await hrPhone.keyboard.press("Escape");
await hr.getByRole("link", { name: "Review in the register" }).first().click();
await hr.waitForURL(/\/attendance\?/);
await hr.getByRole("table").first().waitFor();
await hr.waitForLoadState("networkidle");
check(/Eve Employee/.test(await main(hr)) && !/filter=needs_review/.test(hr.url()), "the full record link lands on the employee, unfiltered");

// Verify the hours from inside the popover, then the resolved alerts can be moved.
await go(hr, "/alerts");
for (let i = 0; i < 2; i += 1) {
  const buttons = hr.getByRole("button", { name: "Review" });
  if (i >= (await buttons.count())) break;
  await buttons.nth(i).click();
  const open = hr.locator("dialog[open]");
  if (await open.getByLabel("Verification note").count()) {
    await open.getByLabel("Verification note").first().fill("Checked with the project lead");
    await open.getByRole("button", { name: "Mark window as verified" }).first().click();
    await new Promise((r) => setTimeout(r, 1500));
  }
  await go(hr, "/alerts");
}
check(Number(psql("select count(*) from recovery_windows where employee_id = '00000000-0000-4000-8000-0000000000e5' and hr_verified_at is not null")) >= 1, "HR verified hours from the alert itself");

// 3b. Move to history: more than 300 alerts whose hours are gone, two whose source cannot be matched. Rows are made directly (no triggers).
const e7 = "00000000-0000-4000-8000-0000000000e7";
psql(`set session_replication_role = replica;
  create temp table src as select * from recovery_periods limit 1;
  insert into recovery_periods select (jsonb_populate_record(s, jsonb_build_object('id', ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, 'employee_id', '${e7}', 'started_at', timestamptz '2025-01-01' + g * interval '1 day', 'last_work_end_at', timestamptz '2025-01-01' + g * interval '1 day' + interval '9 hours', 'status', 'superseded', 'has_open_session', false))).* from src s, generate_series(1, 320) g;
  create temp table al as select * from recovery_alerts limit 1;
  insert into recovery_alerts select (jsonb_populate_record(a, jsonb_build_object('id', ('00000000-0000-4000-a000-' || lpad(g::text, 12, '0'))::uuid, 'employee_id', '${e7}', 'period_id', case when g <= 320 then ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid else ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid end, 'period_started_at', timestamptz '2025-01-01' + g * interval '1 day', 'triggered_at', timestamptz '2025-01-01' + g * interval '1 day', 'dedup_key', 'flow:' || g, 'status', 'acknowledged'))).* from al a, generate_series(1, 322) g`);
const history = () => psql("select count(*) from recovery_alerts where status = 'obsolete'");
const gone = () => psql(`select count(*) from recovery_alerts where employee_id = '${e7}' and status = 'acknowledged'`);
const unchanged = () => psql("select (select count(*) from comp_day_ledger) || ':' || (select count(*) from attendance_sessions)");
const before = unchanged();
const t0 = Date.now();
await go(hr, "/alerts");
console.log(`TIME alerts page with 320+ alerts: ${Date.now() - t0} ms`);
const move = hr.getByRole("button", { name: /^Move \d+ resolved alerts? to history/ }).first();
const offered = Number((/Move (\d+)/.exec(await move.innerText()) ?? [0, 0])[1]);
check(offered >= 320, `the offered number covers the items beyond 300 (${offered})`);
await shot(hr, "3c-move-to-history-desktop-dark");
const h0 = Number(history());
await move.click();
await until("exactly the counted set moved", async () => Number(history()) - h0 === offered);
check(gone() === "2", "the two with no matching source stay listed");
check(unchanged() === before, "no hours or credit changed");
check(psql("select count(*) from recovery_alert_reconciliations") !== "0", "the move is recorded");
await go(hr, "/alerts");
check(!(await hr.getByRole("button", { name: /^Move \d+ resolved/ }).count()), "pressing again is not offered");

// 4. Waiting on others (oversight, no action buttons for someone else's step).
await go(hr, "/approvals?tab=waiting");
const waiting = await main(hr);
check(/Cleo Chief/.test(waiting) && /Leo Lead/.test(waiting), "Waiting on others names who has the pay change");
await shot(hr, "4a-waiting-on-others-desktop-dark");
await go(hrPhone, "/approvals?tab=waiting"); await shot(hrPhone, "4b-waiting-on-others-phone-light"); await fits(hrPhone, "waiting on others, phone");

// 5. Title and salary change: CEO authorises, Finance-only checks. HR cannot.
const fin = await as("fin");
await go(ceo, "/approvals");
await ceo.getByRole("button", { name: "Authorise these terms" }).click();
await until("the CEO's authorisation is recorded", async () => psql("select count(*) from pay_term_authorities") === "1");
await go(hr, "/approvals");
check(!(await hr.locator("#pay-change-approvals").getByRole("button", { name: "Approve", exact: true }).count()), "HR is not offered the Finance step");
await go(fin, "/approvals");
check((await count(fin)) >= 1, "Finance has the step counted");
await shot(fin, "5a-finance-check-desktop-dark");
await go(fin, "/");
check(new RegExp(`Approvals`).test(await main(fin)), "My Day opens for Finance");
await go(fin, "/approvals");
// Cover removed while the page is open: the press is refused and nothing changes. Then the role is given back.
psql("update user_roles set revoked_at = now() where user_id = '00000000-0000-4000-8000-0000000000b1' and role = 'finance'");
await fin.locator("#pay-change-approvals").getByRole("button", { name: "Approve", exact: true }).click();
await new Promise((r) => setTimeout(r, 2000));
check(psql("select status from pay_change_approvals") === "waiting", "a removed Finance role cannot finish the step from an open page");
psql("update user_roles set revoked_at = null where user_id = '00000000-0000-4000-8000-0000000000b1' and role = 'finance'");
await go(fin, "/approvals");
await fin.locator("#pay-change-approvals").getByRole("button", { name: "Approve", exact: true }).click();
await until("the new pay and title are in force", async () => psql("select base_salary from compensation_details where employee_id = '00000000-0000-4000-8000-0000000000e7' and is_current")  .startsWith("1200") && psql("select job_title from employees where id = '00000000-0000-4000-8000-0000000000e7'") === "Fictional Senior Lead");

// 6. A Finance employee's own expense: one approval, direct payment, proof, confirmation.
await go(ceo, "/approvals");
check(((await main(ceo)).match(/Fictional taxi to a supplier/g) ?? []).length === 1, "the expense is listed once for the manager, with one button");
await ceo.getByRole("button", { name: "Confirm purpose and approve" }).first().click();
await until("the manager's one step records both checks", async () => psql("select count(*) from expense_events where action in ('purpose verified', 'cleared by the reporting manager')") === "2");
const claim = psql("select claim_id from expense_items limit 1");
const finemp = await as("finemp");
await go(finemp, `/reimbursements/${claim}`);
// A second tab left open from before: its button must be refused later.
const staleTab = await as("finemp", { width: 1279, height: 900 });
await go(staleTab, `/reimbursements/${claim}`);
await finemp.getByRole("button", { name: "Pay directly instead" }).click();
await until("the claim is held out of payroll", async () => psql(`select claim_not_owed_reason('${claim}')`) === "direct_not_confirmed");
await go(finemp, `/reimbursements/${claim}`);
const form = finemp.getByTestId("direct-payment");
const pdf = (words) => ({ name: "proof.pdf", mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.4\n% ${words}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`) });
const fill = async (f, ref, words) => {
  await f.getByLabel("Date paid").fill(psql("select leave_local_today('AE')"));
  await f.getByLabel("Bank or payment reference").fill(ref);
  await f.getByLabel(/Proof of payment/).setInputFiles(pdf(words));
};
// An upload cut off part way: nothing is recorded, what was typed is still there, and trying again works.
let cut = true;
await finemp.route("**/storage/**", (route) => (cut && ["POST", "PUT"].includes(route.request().method()) ? route.abort() : route.continue()));
await fill(form, "TEST-REF-1", "first proof");
await form.getByRole("button", { name: "Record proof" }).click();
await finemp.waitForTimeout(2500);
check(psql("select count(*) from expense_direct_proofs") === "0", "an interrupted upload records nothing");
check((await form.getByLabel("Bank or payment reference").inputValue()) === "TEST-REF-1" && /not|could|try/i.test(await form.innerText()), "the entry is kept and the failure is said");
cut = false;
await form.getByRole("button", { name: "Record proof" }).click();
await until("the retry records one proof and no payment", async () => psql("select count(*) from expense_direct_proofs") === "1" && psql("select count(*) from expense_payments") === "0");
finemp.errors.length = 0;
await go(finemp, `/reimbursements/${claim}`);
check(/Waiting for Cleo Chief to confirm payment/.test(await main(finemp)), "the claimant sees who must confirm");
check(/Held for direct payment/.test(await main(finemp)) && !/payroll run to pick it up/.test(await main(finemp)), "the claim does not say payroll will pick it up");
await shot(finemp, "6a-waiting-confirmation-desktop-dark");
const finempPhone = await as("finemp", phone, "light");
await go(finempPhone, `/reimbursements/${claim}`); await shot(finempPhone, "6b-waiting-confirmation-phone-light"); await fits(finempPhone, "expense, phone");

await go(ceo, "/approvals");
const facts = await main(ceo);
check(/AED ?42[.0]* to Felix Ledger, paid .+, reference TEST-REF-1/.test(facts), "the approver sees payee, amount, currency, date and reference together");
const opened = ceo.context().waitForEvent("page", { timeout: 8000 }).catch(() => null);
const download = ceo.waitForEvent("download", { timeout: 8000 }).catch(() => null);
await ceo.getByRole("button", { name: "Open the payment proof" }).first().click();
const got = await Promise.race([opened, download]);
check(!!got, "the approver can open the pending proof");
if (got && "close" in got) await got.close();
await shot(ceo, "6c-confirm-on-approvals-desktop-dark");
// The proof is replaced under the same reference while the approver's page stays open.
const first = psql("select proof_id from expense_direct_reservations");
await finemp.getByText("Replace the proof").click();
const again = finemp.getByTestId("direct-payment");
await fill(again, "TEST-REF-1", "corrected proof");
await again.getByRole("button", { name: "Record proof" }).click();
await until("the replacement is a new revision and the old one is kept", async () => psql("select count(*) from expense_direct_proofs") === "2" && psql("select proof_id from expense_direct_reservations") !== first);
await ceo.getByRole("button", { name: "Confirm payment" }).click();
await ceo.waitForTimeout(2000);
check(psql("select count(*) from expense_payments") === "0", "the stale page cannot confirm the replaced proof");
check(/changed|replaced|open|again|reload/i.test(await main(ceo)), "and it says what to do");
await shot(ceo, "6d-stale-confirm-desktop-dark");
await go(ceo, `/reimbursements/${claim}`);
await ceo.getByRole("button", { name: "Confirm payment" }).click();
await until("confirmed once from the claim page", async () => psql("select count(*) from expense_payments where reversed_at is null") === "1" && psql(`select claim_not_owed_reason('${claim}')`) === "paid_directly");
await go(ceo, "/approvals");
check(!/Confirm payment/.test(await main(ceo)), "nothing is left to confirm");

// 7. A bank reversal: reported by one Finance person, checked by another, repaid by one chosen route.
const fin2 = await as("fin2");
await go(fin, `/reimbursements/${claim}`);
await fin.getByText("The bank reversed this payment").click();
await fin.getByLabel(/Amount the bank reversed/).fill("42");
await fin.getByLabel("Date reversed").fill(psql("select leave_local_today('AE')"));
await fin.getByLabel("What the bank reported").fill("Account number rejected by the bank");
await fin.getByLabel("Bank evidence").setInputFiles(pdf("bank notice"));
await fin.getByRole("button", { name: "Report the reversal" }).click();
await until("the reversal is recorded and nothing is payable", async () => psql("select status from expense_payment_reversals") === "reported" && psql(`select claim_not_owed_reason('${claim}')`) === "reversal_held");
await go(fin, `/reimbursements/${claim}`);
check(!(await fin.getByRole("button", { name: "It was reversed" }).count()), "the person who reported it cannot check it");
await go(finemp, `/reimbursements/${claim}`);
check(!(await finemp.getByRole("button", { name: "It was reversed" }).count()), "nor can the claimant");
await go(hr, "/approvals?tab=waiting");
await go(fin, "/approvals?tab=waiting");
check(/Check the bank reversal/.test(await main(fin)) && !/Payroll pays it|Include it in a payroll run/.test(await main(fin)), "the reporter sees the reversal waiting with the next Finance person, not with payroll");
await go(fin2, "/approvals");
check(/Bank reversal/.test(await main(fin2)), "the second Finance person has it under For me");
await shot(fin2, "7a-reversal-check-desktop-dark");
await fin2.getByLabel("What you checked at the bank").fill("Matched the bank statement");
await fin2.getByRole("button", { name: "It was reversed" }).click();
await until("confirmed, and still not payable until a route is chosen", async () => psql("select status from expense_payment_reversals") === "confirmed" && psql(`select claim_not_owed_reason('${claim}')`) === "reversal_held");
await go(fin2, "/approvals");
await shot(fin2, "7b-reversal-route-desktop-dark");
await fin2.getByRole("button", { name: "Pay through payroll" }).click();
await until("one repayment route, the original payment kept", async () => psql(`select coalesce(claim_not_owed_reason('${claim}'), 'owed')`) === "owed" && psql("select count(*) from expense_payments") === "1" && psql("select count(*) from expense_items") === "1");
await go(fin2, "/approvals");
check(!/Pay through payroll/.test(await main(fin2)), "a second route is not offered");

// The claimant cannot take the payroll choice back, on an old tab or a fresh one.
await staleTab.getByRole("button", { name: "Pay directly instead" }).click();
await staleTab.waitForTimeout(2000);
check(psql("select count(*) from expense_direct_reservations where status <> 'confirmed'") === "0", "the old tab cannot start a direct payment after payroll was chosen");
check(/payroll/i.test(await main(staleTab)), "and it says why");
staleTab.errors.length = 0;
await go(finemp, `/reimbursements/${claim}`);
check(!(await finemp.getByRole("button", { name: "Pay directly instead" }).count()) && /Payroll pays it/.test(await main(finemp)), "the fresh claim page offers no direct payment");

// 8. An uncertain transfer with no proof, then the claimant loses Finance access: independent Finance attaches the bank evidence.
execFileSync("psql", ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-v", "ON_ERROR_STOP=1", "-qf", fileURLToPath(new URL("seed/approvals-alerts-second-claim.sql", import.meta.url))], { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD ?? "postgres" } });
const second = psql("select claim_id from expense_items where purpose = 'Fictional courier'");
await go(ceo, `/reimbursements/${second}`);
await ceo.getByRole("button", { name: "Confirm purpose and approve" }).click();
await until("the second claim is cleared", async () => psql(`select stage from expense_items where claim_id = '${second}'`) === "cleared");
await go(finemp, `/reimbursements/${second}`);
await finemp.getByRole("button", { name: "Pay directly instead" }).click();
await finemp.getByText("The transfer failed, was cancelled, or I'm not sure").click();
await finemp.getByLabel("What happened (it stays held)").fill("The bank screen timed out");
await finemp.getByRole("button", { name: "Keep held for Finance" }).click();
await until("reported uncertain before any proof, still held", async () => psql(`select claim_not_owed_reason('${second}')`) === "direct_not_confirmed" && psql(`select count(*) from expense_direct_proofs where claim_id = '${second}'`) === "0");
psql("update user_roles set revoked_at = now() where user_id = '00000000-0000-4000-8000-0000000000b2' and role = 'finance'");
await go(fin, "/approvals");
const payments = fin.getByTestId("direct-expenses");
check(/Reserved for AED ?55[.0]* to Felix Ledger/.test(await payments.innerText()) && /Do not mark it unpaid/.test(await payments.innerText()), "the reviewer sees the payee, the amount and what to do");
await payments.getByText("Attach bank evidence").click();
await payments.getByLabel("Date paid").fill(psql("select leave_local_today('AE')"));
await payments.getByLabel("Bank or payment reference").fill("TEST-BANK-7");
await payments.getByLabel("Bank evidence of the transfer").setInputFiles(pdf("bank statement line"));
await payments.getByRole("button", { name: "Attach evidence" }).click();
await until("the evidence is attached and it is still held", async () => psql(`select count(*) from expense_direct_proofs where claim_id = '${second}'`) === "1" && psql(`select claim_not_owed_reason('${second}')`) === "direct_not_confirmed");
await go(fin, "/approvals");
await shot(fin, "8a-reconcile-with-evidence-desktop-dark");
const finPhone = await as("fin", phone, "light");
await go(finPhone, "/approvals"); await shot(finPhone, "8b-reconcile-with-evidence-phone-light"); await fits(finPhone, "reconcile, phone");
await fin.getByTestId("direct-expenses").getByLabel("What you checked").fill("The bank statement shows the debit");
await fin.getByTestId("direct-expenses").getByRole("button", { name: "It was paid" }).click();
await until("recorded as paid once", async () => psql(`select claim_not_owed_reason('${second}')`) === "paid_directly" && psql(`select count(*) from expense_payments where claim_id = '${second}'`) === "1" && psql(`select count(*) from payroll_export_lines where source_reference_id = '${second}'`) === "0");
await go(fin, "/approvals?tab=reviewed");
check(/TEST-BANK-7/.test(await main(fin)), "the completed payment is in Reviewed");
await go(fin, "/approvals?tab=waiting");
check(!new RegExp("AED ?55").test(await main(fin)), "and not under Waiting on others");
psql("update user_roles set revoked_at = null where user_id = '00000000-0000-4000-8000-0000000000b2' and role = 'finance'");

// 9. A substitute with temporary HR cover may only move the sole HR employee's overdue leave.
await go(cto, "/approvals");
const ctoBefore = await count(cto);
await go(fin, "/approvals");
execFileSync("psql", ["-h", "127.0.0.1", "-U", "postgres", "-d", DB, "-v", "ON_ERROR_STOP=1", "-qf", fileURLToPath(new URL("seed/approvals-alerts-second-hr-leave.sql", import.meta.url))], { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD ?? "postgres" } });
psql("insert into user_roles (user_id, role, company_id) values ('00000000-0000-4000-8000-0000000000b1', 'hr_admin', '00000000-0000-4000-8000-00000000a001')");
await go(fin, "/approvals");
const substitute = fin.getByTestId("founder-cover");
check(await substitute.count() === 1 && /Hana Resources/.test(await substitute.innerText()), "the substitute is offered the move");
check(!/Hana Resources/.test(await fin.locator("#delayed-leave").innerText().catch(() => "")), "and is not offered the decision");
const finWith = await count(fin);
await shot(fin, "9a-substitute-move-desktop-dark");
await substitute.locator("summary").click();
await substitute.getByLabel("Why").fill("Both away this week");
await substitute.getByRole("button", { name: "Move the decision" }).click();
await until("moved to the other founder", async () => psql("select count(*) from approvals a join leave_requests r on r.id = a.entity_id where r.employee_id = '00000000-0000-4000-8000-0000000000e2' and a.decision = 'pending' and a.approver_id = '00000000-0000-4000-8000-0000000000b3'") === "2");
await go(fin, "/approvals");
check((await count(fin)) === finWith - 1, "the substitute's count drops by one");
await go(cto, "/approvals");
check((await count(cto)) === ctoBefore + 1, "the new reviewer has exactly one more item");
psql("delete from user_roles where user_id = '00000000-0000-4000-8000-0000000000b1' and role = 'hr_admin'");

const errors = Object.entries(people).flatMap(([k, p]) => p.errors.map((e) => `${k} ${e}`));
check(errors.length === 0, `no console or page errors${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
await browser.close();
console.log(failed ? `VERDICT: ${failed} FAILED` : "VERDICT: all passed");
process.exit(failed ? 1 : 0);
