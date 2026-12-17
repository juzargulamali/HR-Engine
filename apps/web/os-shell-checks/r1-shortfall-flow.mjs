// FOCUSED CHECK (LOCAL STACK ONLY): a request line that is only PARTLY dispatched and returned (a "shortfall" that will never be sent).
//   (A) one line, 10 counted cables, reserved, 4 sent through the warehouse Send step, 4 received through the Receive step: the shortfall stays visible while the request is open;
//       then the line quantity is REDUCED to 4 through the request lines editor (after releasing the unused reservation, which the editor itself demands): what status results?
//   (B) a second request with ONE line, partly sent and returned, then the Project Manager CANCELS that line through the UI: what status results, what does the UI offer to finish it
//       ("Cancel this request"), what status that gives, and whether the sent-and-returned history stays visible.
//   Also: does completing the project (proj_complete_project) change any of it, and does it ever mark equipment returned or lost (movement counts before / after).
//   Observations are printed as "OBSERVED"; only facts the code or database guarantee are asserted. No app code, SQL or migration is changed by this script.
// NEEDS: seed/inventory.sh (RESEED=1 reseeds first; the script WRITES to the database it drives). Fictional data only.
//   Usage: RESEED=1 BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/claude-0/ev/shots-shortfall node os-shell-checks/r1-shortfall-flow.mjs
import { makeRunner, maybeReseed, sql, asDb, asDbTry, until, sleep, requestAs } from "./inventory-flow-lib.mjs";

maybeReseed("inventory.sh");
const R = makeRunner("r1short");
await R.start();
const { step, check, eq } = R;
const s1 = (q) => sql(q).split("\n")[0];
const count = (q) => Number(s1(q));
const text = async (loc) => (await loc.innerText()).replace(/\s+/g, " ");
const DESK = { width: 1366, height: 900 }, HD = { deviceScaleFactor: 1 };
const AE = "00000000-0000-4000-8000-00000000a001";
const A = (n) => `00000000-0000-4000-8000-0000000000a${n}`;
const DXB = s1("select id from inv_locations where code = 'DXB'");
const HDMI = s1("select id from inv_items where name = 'HDMI cable'"), CARD = s1("select id from inv_items where name = 'Sending card'");
const mkProject = (name) => asDb(3, `select proj_create_internal_project('${AE}', '${name}', '${A(4)}', false, 'normal', current_date + 10, current_date + 20)`);
const allMoves = () => count("select count(*) from inv_movements");
const moves = (kind) => count(`select count(*) from inv_movements where kind = '${kind}'`);
const reqStatus = (id) => s1(`select status from inv_requests where id = '${id}'`);
const lineRow = (id) => s1(`select status || ' qty=' || trim_scale(qty) from inv_request_lines where request_id = '${id}' order by sort_order limit 1`);
const resRows = (id) => sql(`select x.status || ' qty=' || trim_scale(x.qty) || ' disp=' || trim_scale(x.dispatched_qty) || ' ret=' || trim_scale(x.returned_qty) from inv_reservations x join inv_request_lines l on l.id = x.request_line_id where l.request_id = '${id}' order by x.made_at, x.id`).split("\n").filter(Boolean).join(" ; ");
const stored = (id, pid, item, label) => console.log(`   STORED ${label}: request ${reqStatus(id)} | line ${lineRow(id)} | reservations [${resRows(id)}] | inv_request_state ${s1(`select inv_request_state('${id}') ->> 'state'`)} | out with project ${count(`select coalesce(sum(qty),0) from inv_balances where holder_kind='project' and project_id='${pid}' and item_id='${item}'`)} | movements dispatch ${count(`select count(*) from inv_movements where kind='dispatch_project' and request_id='${id}'`)} return ${count(`select count(*) from inv_movements where kind='return_project' and project_id='${pid}'`)}`);
const panel = () => R.page.locator("aside[role=dialog]");
const said = (re, t) => { const m = t.match(re); return m ? m[0] : "(not said)"; };
const snips = (t) => [/Equipment[^.]*still out[^.]*\./i, /[^.]*short[^.]*\./i, /Outstanding[^A-Z]{0,40}/, /\d+ of \d+ fully dispatched/, /[^.]*Cancelled[^.]*\./].map((re) => said(re, t)).join(" || ").slice(0, 700);

/** Reserve the whole line through the Reserve button on the request's Prepare step (as the warehouse technician). */
async function reserveUI(req, itemName) {
  await R.go(`/inventory/requests/${req}?step=prepare`);
  await R.page.getByRole("row", { name: new RegExp(itemName) }).first().getByRole("button", { name: "Reserve" }).click();
  await R.dialog().waitFor();
  await R.dialog().getByRole("button", { name: "Reserve", exact: true }).click();
  await R.dialog().getByText(/Reserved \d/).first().waitFor();
  await R.page.keyboard.press("Escape"); await R.closedDialog();
}
/** Send step: a counted quantity, review, confirm. */
async function sendUI(req, qty) {
  await R.go(`/inventory/requests/${req}?step=send`);
  await R.page.locator("[data-step='send']").waitFor();
  await R.page.getByLabel(/counted quantity/i).fill(String(qty));
  await R.page.getByRole("button", { name: /^Send equipment/ }).click();
  await R.page.getByText("Check before you confirm").waitFor();
  await R.page.getByRole("button", { name: /^Confirm: send/ }).click();
  await R.page.getByText("Recorded", { exact: true }).waitFor();
}
/** Receive step: how many came back, good condition, review, confirm. */
async function receiveUI(req, itemName, qty) {
  await R.go(`/inventory/requests/${req}?step=back`);
  await R.page.locator("[data-step='back']").waitFor();
  await R.page.getByLabel(new RegExp(`How many ${itemName} came back`)).fill(String(qty));
  await R.page.getByLabel(new RegExp(`Condition of ${itemName}`)).selectOption("good");
  await R.page.getByTestId("receive-action").getByRole("button", { name: /^Receive return/ }).click();
  await R.page.getByText("Check before you confirm").waitFor();
  await R.page.getByRole("button", { name: /Confirm: receive return/ }).click();
  await R.page.getByTestId("return-result").waitFor();
}
/** The request's own panel (progress columns: Dispatched / Returned / Outstanding) and the project's Equipment page. */
async function view(label, req, pid) {
  const out = {};
  await R.go(`/inventory/requests?open=${req}`);
  await sleep(1200);
  out.panel = (await R.page.locator("aside[role=dialog]").first().innerText()).replace(/\s+/g, " ");
  await R.go(`/projects/${pid}/equipment`);
  out.project = await R.mainText();
  console.log(`   UI ${label} :: request panel: ${snips(out.panel)}`);
  console.log(`   UI ${label} :: project Equipment page: ${snips(out.project)}`);
  return out;
}

let P1 = "", Q1 = "", C1 = "", P2 = "", Q2 = "", C2 = "";

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Fixture A
// ---------------------------------------------------------------------------------------------------------------------------------------------------
await step("A set-up: project + submitted request, ONE line of 10 HDMI cables (counted), made by the Project Manager mgr@", async () => {
  P1 = mkProject("Fictional Shortfall Job A");
  const rq = requestAs(4, P1, HDMI, 10, 0, 3, { title: "Fictional shortfall kit A" });
  Q1 = rq.request; C1 = s1(`select code from inv_requests where id = '${Q1}'`);
  eq(reqStatus(Q1), "submitted", "request status");
  console.log(`   IDs: project ${P1} | request ${C1} ${Q1}`);
});
await R.as("hr1", DESK, "light", HD);
await step("A: warehouse reserves all 10 through the Reserve button; Send step sends 4 (counted quantity), Receive step takes 4 back", async () => {
  await reserveUI(Q1, "HDMI cable");
  eq(count(`select coalesce(sum(x.qty),0) from inv_reservations x join inv_request_lines l on l.id = x.request_line_id where l.request_id='${Q1}' and x.status='active'`), 10, "reserved");
  const m0 = allMoves();
  await sendUI(Q1, 4);
  await until(() => moves("dispatch_project") === 1, 15000, "one dispatch");
  eq(reqStatus(Q1), "in_progress", "after the partial dispatch"); eq(count(`select coalesce(sum(qty),0) from inv_balances where holder_kind='project' and project_id='${P1}'`), 4, "out with project");
  await receiveUI(Q1, "HDMI cable", 4);
  await until(() => moves("return_project") === 1, 15000, "one return");
  eq(allMoves(), m0 + 2, "movements: one dispatch + one return");
  eq(count(`select coalesce(sum(qty),0) from inv_balances where holder_kind='project' and project_id='${P1}'`), 0, "out with project after the return");
  stored(Q1, P1, HDMI, "A after send 4 + receive 4");
});
await step("A: the shortfall of 6 stays visible while the request is open (warehouse view, Receive step, project page); status recorded", async () => {
  const v = await view("A as warehouse hr1@", Q1, P1);
  await R.go(`/inventory/requests/${Q1}?step=back`);
  const back = await R.mainText();
  console.log(`   UI A Receive step: ${back.slice(0, 500)}`);
  await R.go(`/inventory/requests/${Q1}?step=send`);
  const send = await R.mainText();
  console.log(`   UI A Send step: ${send.slice(0, 700)}`);
  eq(reqStatus(Q1), "in_progress", "request status with a shortfall of 6");
  const lineTxt = (await R.page.goto(`${process.env.BASE_URL}/inventory/requests?open=${Q1}`, { waitUntil: "networkidle" }), await sleep(1200), await text(R.page.locator("aside[role=dialog] tbody tr").first()));
  const sendLeft = said(/To send [\d.]+[^·]*/, send), stillOut = said(/HDMI cable\S*\s*Project level[^A-Z]{0,60}/, back);
  console.log(`   UI A line row (Needed Reserved Dispatched Returned Outstanding): ${lineTxt}`);
  console.log(`   UI A Send step wording: "${sendLeft}" ; Receive step table: "${stillOut}" ; header: "${said(/\d+ of \d+ fully dispatched/, v.panel)}"`);
  check(/To send 6/.test(send), "the Send step does not say 6 are still to send: " + sendLeft);
  check(/0 of 1 fully dispatched/.test(v.panel), "the panel does not say the line is not fully dispatched");
  await R.shot("A1-send-step-after-4-sent-4-back");
});

await R.as("mgr", DESK, "light", HD);
await step("A: as the Project Manager (made the request): editing the line to 4 is refused while 10 are reserved; the editor says so", async () => {
  await R.go(`/inventory/requests?open=${Q1}`);
  await sleep(1200);
  await R.page.locator("aside[role=dialog]").getByRole("row", { name: /HDMI cable/ }).first().locator("button[aria-haspopup]").first().click();
  await R.page.getByText("Change quantity or note").first().click();
  await R.dialog().waitFor();
  console.log(`   edit dialog says: ${(await text(R.dialog())).slice(0, 260)}`);
  await R.dialog().getByLabel("Quantity needed").fill("4");
  await R.dialog().getByRole("button", { name: "Save", exact: true }).click();
  await sleep(1500);
  const t = await text(R.dialog());
  console.log(`   after Save with 4 (10 still reserved): ${t.slice(0, 300)}`);
  eq(lineRow(Q1), "open qty=10", "line unchanged after the refusal");
  await R.shot("A2-edit-refused-while-reserved");
  await R.page.keyboard.press("Escape").catch(() => {});
});
await step("A: PM releases the unused reservation through the UI (Reservations > Release), then reduces the line to 4 through 'Change quantity or note'; stored state read back", async () => {
  await R.go(`/inventory/requests?open=${Q1}`);
  await sleep(1200);
  const det = R.page.locator("details", { hasText: /Reservations \(/ }).first();
  await det.locator("summary").click();
  await det.getByRole("button", { name: "Release" }).click();
  await R.dialog().waitFor();
  await R.dialog().getByRole("button", { name: "Release", exact: true }).click();
  await until(() => /released/.test(resRows(Q1)), 15000, "released");
  console.log(`   release dialog says: ${(await text(R.dialog())).slice(0, 200)}`);
  await R.dialog().getByRole("button", { name: "Close" }).first().click(); await R.closedDialog();
  console.log(`   reservations after Release: [${resRows(Q1)}] ; request ${reqStatus(Q1)}`);
  await R.go(`/inventory/requests?open=${Q1}`); await sleep(1200);
  await R.page.locator("aside[role=dialog]").getByRole("row", { name: /HDMI cable/ }).first().locator("button[aria-haspopup]").first().click();
  await R.page.getByText("Change quantity or note").first().click();
  await R.dialog().waitFor();
  await R.dialog().getByLabel("Quantity needed").fill("4");
  await R.dialog().getByRole("button", { name: "Save", exact: true }).click();
  await until(() => lineRow(Q1) === "open qty=4", 15000, "line qty 4");
  await sleep(1000);
  stored(Q1, P1, HDMI, "A after releasing the unused reservation and reducing the line to 4");
  console.log(`   OBSERVED A: request status after reducing 10 -> 4 (all 4 sent and back): ${reqStatus(Q1)}`);
});
await step("A: does the request close without any other action? wait, reload, look at what the UI offers", async () => {
  await sleep(3000);
  const v = await view("A after reduce, PM", Q1, P1);
  console.log(`   OBSERVED A: status after waiting + reload: ${reqStatus(Q1)}; UI offers (panel): ${said(/Cancel this request|Cancel the request|Close/i, v.panel)}`);
  await R.page.goto(`${process.env.BASE_URL}/inventory/requests?open=${Q1}`, { waitUntil: "networkidle" });
  await R.page.locator("aside[role=dialog]").getByRole("button", { name: "More", exact: true }).click().catch(() => {});
  console.log(`   More menu items for A (after reduce): ${(await R.page.locator("[role=menu]").allInnerTexts()).join(" / ").replace(/\s+/g, " ").slice(0, 200)}`);
  await R.shot("A3-after-reduce");
  await R.page.keyboard.press("Escape").catch(() => {});
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Fixture B
// ---------------------------------------------------------------------------------------------------------------------------------------------------
await step("B set-up: project + submitted request, ONE line of 10 Sending cards (counted)", async () => {
  P2 = mkProject("Fictional Shortfall Job B");
  const rq = requestAs(4, P2, CARD, 10, 0, 3, { title: "Fictional shortfall kit B" });
  Q2 = rq.request; C2 = s1(`select code from inv_requests where id = '${Q2}'`);
  console.log(`   IDs: project ${P2} | request ${C2} ${Q2}`);
});
await R.as("hr1", DESK, "light", HD);
await step("B: warehouse reserves 10, sends 4, receives 4 through the UI", async () => {
  await reserveUI(Q2, "Sending card");
  await sendUI(Q2, 4);
  await until(() => count(`select count(*) from inv_movements where kind='dispatch_project' and request_id='${Q2}'`) === 1, 15000, "dispatch");
  await receiveUI(Q2, "Sending card", 4);
  await until(() => count(`select count(*) from inv_movements where kind='return_project' and project_id='${P2}'`) === 1, 15000, "return");
  stored(Q2, P2, CARD, "B after send 4 + receive 4");
  eq(reqStatus(Q2), "in_progress", "B status");
});
await R.as("mgr", DESK, "light", HD);
await step("B: the Project Manager CANCELS the only remaining line through the UI: request status, history, what the UI offers", async () => {
  await R.go(`/inventory/requests?open=${Q2}`); await sleep(1200);
  const before = await text(R.page.locator("aside[role=dialog]").first());
  console.log(`   B before cancel line: ${snips(before)}`);
  await R.page.locator("aside[role=dialog]").getByRole("row", { name: /Sending card/ }).first().locator("button[aria-haspopup]").first().click();
  await R.page.getByText("Cancel this line").first().click();
  await R.dialog().waitFor();
  console.log(`   cancel-line dialog says: ${(await text(R.dialog())).slice(0, 320)}`);
  await R.dialog().getByRole("button", { name: "Cancel this line", exact: true }).click();
  await until(() => /cancelled/.test(lineRow(Q2)), 15000, "line cancelled");
  await sleep(1500);
  stored(Q2, P2, CARD, "B after cancelling the only line");
  console.log(`   OBSERVED B: request status after cancelling the only remaining line: ${reqStatus(Q2)}`);
  const v = await view("B after cancel-line, PM", Q2, P2);
  const t = v.panel;
  console.log(`   B history visible: line says (cancelled): ${/\(cancelled\)/.test(t)}; dispatched/returned wording: ${said(/Dispatched[^A-Z]{0,30}|dispatched \d+[^.;]{0,40}/, t)}; panel excerpt: ${t.slice(0, 600)}`);
  await R.shot("B1-after-cancel-line");
});
await step("B: the UI offers 'Cancel this request'; using it with a reason: resulting status (cancelled, not closed), history still visible", async () => {
  await R.go(`/inventory/requests?open=${Q2}`); await sleep(1200);
  await R.page.locator("aside[role=dialog]").getByRole("button", { name: "More", exact: true }).click();
  console.log(`   menu: ${(await R.page.locator("[role=menu]").allInnerTexts()).join(" / ").replace(/\s+/g, " ").slice(0, 200)}`);
  await R.page.getByText("Cancel this request").first().click();
  await R.dialog().waitFor();
  await R.dialog().getByLabel(/Why is it cancelled/).fill("Fictional: the rest is never needed");
  await R.dialog().getByRole("button", { name: "Cancel the request", exact: true }).click();
  await until(() => reqStatus(Q2) === "cancelled", 15000, "cancelled");
  stored(Q2, P2, CARD, "B after Cancel the request");
  const v = await view("B after cancel request, PM", Q2, P2);
  console.log(`   B history after request cancel: ${v.panel.slice(0, 600)}`);
  eq(reqStatus(Q2), "cancelled", "B final status");
  check(reqStatus(Q2) !== "closed", "closed");
  await R.shot("B2-after-cancel-request");
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Project completion: does it change any of it, does it mark equipment returned or lost?
// ---------------------------------------------------------------------------------------------------------------------------------------------------
await step("project completion (proj_complete_project, internal project): requests stay as they were; no movement is created, nothing marked returned or lost", async () => {
  const sa = reqStatus(Q1), sb = reqStatus(Q2), m = allMoves(), lost = moves("write_off") + moves("lost");
  const kinds = sql("select k || '=' || n from (select kind k, count(*) n from inv_movements group by kind order by kind) q").split("\n").join(", ");
  const unitCust = sql("select k || '=' || n from (select custody_kind k, count(*) n from inv_units group by 1 order by 1) q").split("\n").join(", ");
  for (const p of [P1, P2]) { const r = asDbTry(4, `select proj_complete_project('${p}', '{"completion_note":"Fictional wrap-up"}'::jsonb, '[]'::jsonb)`); console.log(`   complete ${p === P1 ? "A" : "B"}: ok=${r.ok} ${r.ok ? "" : r.out.split("\n")[0].slice(0, 200)}`); }
  console.log(`   project status A ${s1(`select status from proj_projects where id='${P1}'`)} B ${s1(`select status from proj_projects where id='${P2}'`)}`);
  console.log(`   OBSERVED request A ${sa} -> ${reqStatus(Q1)}; B ${sb} -> ${reqStatus(Q2)}`);
  console.log(`   movements before ${m} after ${allMoves()}; kinds before: ${kinds}; after: ${sql("select k || '=' || n from (select kind k, count(*) n from inv_movements group by kind order by kind) q").split("\n").join(", ")}`);
  console.log(`   unit custody before: ${unitCust}; after: ${sql("select k || '=' || n from (select custody_kind k, count(*) n from inv_units group by 1 order by 1) q").split("\n").join(", ")}`);
  eq(allMoves(), m, "movements after project completion");
  eq(moves("write_off") + moves("lost"), lost, "lost / write-off movements");
});

process.exitCode = R.verdict("R1 shortfall (partly dispatched and returned line)");
await R.stop();
