// FOCUSED CHECK (LOCAL STACK ONLY): equipment still out on an ARCHIVED project can be received back through the Return form, and nowhere else.
//   A fictional project has equipment OUT (two serialised laptops and counted HDMI cables, sent against a request) and is then completed and ARCHIVED through the real
//   project functions (proj_complete_project, then proj_set_status 'archived': the only way, the UI offers no archive button for a project with a request in this build).
//   The warehouse technician (hr1@) opens the Return form (the Equipment page link, the unit page "Receive return" link and the form's own address), sees the project listed
//   as "archived, equipment still out", receives the unit and then the rest through the form, with stored-state read-backs (unit custody, inv_balances, movements, request).
//   After the FINAL return the project is no longer offered; a double submit and a replay add no second movement. An archived project with nothing out is never listed.
//   Dispatch and the other project pickers never list an archived project. People without the right (emp@, the other company's founder) cannot see or receive it.
//   Also counts the Postgres statements one page load costs (warm) for Return vs Dispatch from the Postgres statement log.
// NEEDS: seed/inventory.sh (RESEED=1 reseeds first; the script WRITES to the database it drives). Fictional data only.
//   Usage: RESEED=1 BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/claude-0/ev/shots-archived node os-shell-checks/r1-archived-return-flow.mjs
import { statSync, openSync, readSync, closeSync } from "node:fs";
import { makeRunner, maybeReseed, sql, asDb, asDbTry, until, sleep, requestAs } from "./inventory-flow-lib.mjs";

maybeReseed("inventory.sh");
const R = makeRunner("r1arch");
await R.start();
const { step, check, eq } = R;
const s1 = (q) => sql(q).split("\n")[0];
const count = (q) => Number(s1(q));
const text = async (loc) => (await loc.innerText()).replace(/\s+/g, " ");
const DESK = { width: 1366, height: 900 }, PHONE = { width: 390, height: 844 }, HD = { deviceScaleFactor: 1 };
const AE = "00000000-0000-4000-8000-00000000a001";
const A = (n) => `00000000-0000-4000-8000-0000000000a${n}`;
const DXB = s1("select id from inv_locations where code = 'DXB'");
const LAP = s1("select id from inv_items where name = 'Laptop 14 inch'"), HDMI = s1("select id from inv_items where name = 'HDMI cable'");
const laptops = sql(`select code from inv_units where item_id = '${LAP}' order by code`).split("\n").filter(Boolean);
const mkProject = (name) => asDb(3, `select proj_create_internal_project('${AE}', '${name}', '${A(4)}', false, 'normal', current_date + 10, current_date + 20)`);
const NAME_A = "Fictional Archived Return Job", NAME_E = "Fictional Archived Empty Job", NAME_L = "Fictional Live Equipment Job";
const moves = (kind) => count(`select count(*) from inv_movements where kind = '${kind}'`);
const allMoves = () => count("select count(*) from inv_movements");
const LOG = "/var/log/postgresql/postgresql-16-main.log";
const logSize = () => statSync(LOG).size;
const logSince = (from) => { const to = logSize(); const buf = Buffer.alloc(to - from); const fd = openSync(LOG, "r"); readSync(fd, buf, 0, to - from, from); closeSync(fd); return buf.toString("utf8"); };
const holdersOf = (pid) => ({
  units: count(`select count(*) from inv_units where custody_kind = 'project' and project_id = '${pid}'`),
  cables: count(`select coalesce(sum(qty), 0) from inv_balances where holder_kind = 'project' and project_id = '${pid}'`),
});
let PA = "", PE = "", PL = "", PA2 = "", PA3 = "", REQ = "", RCODE = "", units = [];
const panel = () => R.page.locator("aside[role=dialog]");
const optionsOf = async () => await panel().locator("select").first().locator("option").allTextContents();
/** Opens the Return form with "A project" chosen and returns the project options. */
async function openReturnPicker(url = "/inventory/stock?action=return") {
  await R.go(url);
  await panel().waitFor();
  await panel().getByLabel("A project").check();
  await panel().getByLabel("Which project?").waitFor();
  return await panel().getByLabel("Which project?").locator("option").allTextContents();
}
const ARCH = (n) => `${n} (archived, equipment still out)`;
const hasName = (opts, name) => opts.some((o) => o.includes(name));

// -------------------------------------------------------------------------------------------------------------------------------------------------------
// 1. The fictional project, its equipment OUT (unit + counted), then ARCHIVED through the real project functions
// -------------------------------------------------------------------------------------------------------------------------------------------------------
await step("set-up: a project with 2 laptops and 5 cables OUT (sent against a request), then completed and ARCHIVED by its Project Manager; a second archived project with nothing out; a live project", async () => {
  check(laptops.length === 3, "the Inventory seed is not loaded (run with RESEED=1)");
  PA = mkProject(NAME_A); PE = mkProject(NAME_E); PL = mkProject(NAME_L);
  const rq = requestAs(4, PA, LAP, 2, 0, 3, { title: "Fictional archived-return kit", submit: false });
  asDb(4, `select inv_add_request_line('${rq.request}', '${HDMI}', 5, null, null)`); asDb(4, `select inv_submit_request('${rq.request}', null)`);
  REQ = rq.request; RCODE = s1(`select code from inv_requests where id = '${REQ}'`);
  for (const l of sql(`select id from inv_request_lines where request_id = '${REQ}'`).split("\n").filter(Boolean)) asDb(1, `select inv_reserve('${l}', '${DXB}', null, null, null, null)`);
  units = sql(`select id from inv_units where item_id = '${LAP}' order by code`).split("\n").filter(Boolean);
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${PA}', 'arch-ret-dispatch-a1', '[{"unit_id":"${units[0]}"},{"unit_id":"${units[1]}"},{"item_id":"${HDMI}","qty":5}]'::jsonb, '${REQ}', now() + interval '2 days', null)`);
  // the live project holds the third laptop (a control: it must stay in the Return picker with no "archived" wording)
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${PL}', 'arch-ret-dispatch-l1', '[{"unit_id":"${units[2]}"}]'::jsonb, null, now() + interval '30 days', null)`);
  // the empty one: two cables go out and come all the way back, so it HAD equipment but holds none
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${PE}', 'arch-ret-dispatch-e1', '[{"item_id":"${HDMI}","qty":2}]'::jsonb, null, now() + interval '30 days', null)`);
  asDb(1, `select inv_return_from_project('${AE}', '${DXB}', '${PE}', 'arch-ret-return-e1', '[{"item_id":"${HDMI}","qty":2,"condition":"good"}]'::jsonb, null)`);
  for (const p of [PA, PE]) {
    asDb(4, `select proj_complete_project('${p}', '{"completion_note":"Fictional wrap-up"}'::jsonb, '[]'::jsonb)`);   // internal project: a note is the evidence
    asDb(4, `select proj_set_status('${p}', 'archived')`);                                                            // completed -> archived (proj_set_status)
  }
  // a third archived project with ONE cable out: lets the as-seeded technician's direct database call be tried without touching the project the walkthrough returns
  PA3 = mkProject("Fictional Archived Direct Call Job");
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${PA3}', 'arch-ret-dispatch-p3', '[{"item_id":"${HDMI}","qty":1}]'::jsonb, null, now() + interval '30 days', null)`);
  asDb(4, `select proj_complete_project('${PA3}', '{"completion_note":"Fictional wrap-up"}'::jsonb, '[]'::jsonb)`); asDb(4, `select proj_set_status('${PA3}', 'archived')`);
  eq(s1(`select status from proj_projects where id = '${PA}'`), "archived", "project A status");
  eq(s1(`select status from proj_projects where id = '${PE}'`), "archived", "project E status");
  eq(s1(`select status from proj_projects where id = '${PL}'`), "planning", "project L status");
  const h = holdersOf(PA);
  eq(h.units, 2, "laptops out on A"); eq(h.cables, 5, "cables out on A");
  eq(count(`select count(*) from inv_units where custody_kind = 'project' and project_id = '${PA}' and item_id = '${LAP}'`), 2, "laptops in project custody");
  eq(holdersOf(PE).units + holdersOf(PE).cables, 0, "nothing out on E");
  console.log(`   IDs: archived-out ${PA} | archived-empty ${PE} | live ${PL} | request ${RCODE} ${REQ} | laptops ${units.map((u) => s1(`select code from inv_units where id='${u}'`)).join(",")}`);
  console.log(`   request status after dispatch + archive: ${s1(`select status from inv_requests where id = '${REQ}'`)}`);
});

// -------------------------------------------------------------------------------------------------------------------------------------------------------
// 2. The technician AS SEEDED (Projects access, no further capability): can they see the archived project at all?
// -------------------------------------------------------------------------------------------------------------------------------------------------------
await R.as("hr1", DESK, "light", HD);
await step("technician hr1@ as seeded: the Return form lists the archived project that still holds equipment (goal 2)", async () => {
  const visible = asDb(1, `select count(*) from proj_projects where id = '${PA}'`);
  console.log(`   hr1 can read the archived project row: ${visible === "1" ? "yes" : "NO (count " + visible + ")"}; live project rows readable: ${asDb(1, "select count(*) from proj_projects")}`);
  const opts = await openReturnPicker();
  console.log("   Return picker as seeded:", JSON.stringify(opts));
  check(hasName(opts, NAME_A), `DEFECT: the archived project that holds equipment is not offered to the warehouse technician as seeded (proj_projects RLS proj_can_view_summary hides archived projects from a person with only Projects access). Options: ${opts.join(" | ")}`);
});
await step("technician hr1@ as seeded: the 'Receive return' link on the project Equipment page for the archived project (goal 2/7 route)", async () => {
  await R.go(`/projects/${PA}/equipment`);
  const t = await R.mainText();
  check(!/not found|no access|could not load/i.test(t), "page: " + t.slice(0, 200));
  check(await R.page.getByRole("link", { name: "Record a return" }).count() === 1, "no 'Record a return' link on the archived project's Equipment page for hr1: " + t.slice(0, 300));
});

await step("technician hr1@ as seeded: does the DATABASE accept a return from the archived project they cannot read? (informational: records what the function does)", async () => {
  const before = allMoves();
  const r = asDbTry(1, `select inv_return_from_project('${AE}', '${DXB}', '${PA3}', 'arch-ret-seeded-direct-1', '[{"item_id":"${HDMI}","qty":1,"condition":"good"}]'::jsonb, null)`);
  console.log(`   direct call as seeded hr1: ok=${r.ok} :: ${r.ok ? "accepted (the database does not need the project to be readable)" : r.out.split("\n")[0].slice(0, 200)}; movements +${allMoves() - before}`);
});

// Owner-side set-up (local fixture only): give the technician the Projects 'operations' capability, as lead@ has, so that the archived project is READABLE to them.
sql(`update proj_company_grants set capabilities = '{operations}' where user_id = '${A(1)}' and company_id = '${AE}'`);
console.log("   (local fixture) hr1@ now holds Projects capability 'operations' (as lead@ does in the seed); everything below is as that technician");
await R.as("hr1", DESK, "light", HD);

await step("technician (with the project readable): Return picker lists the archived project as 'archived, equipment still out', the live project plainly, the archived EMPTY project never", async () => {
  const opts = await openReturnPicker();
  console.log("   Return picker:", JSON.stringify(opts));
  check(opts.some((o) => o.endsWith(ARCH(NAME_A))), "archived project with equipment not offered as 'archived, equipment still out'");
  check(opts.some((o) => o.endsWith(` · ${NAME_L}`)), "live project missing");
  check(!hasName(opts, NAME_E), "an archived project with NOTHING out is listed");
  eq(opts.filter((o) => /archived/.test(o)).length, 1, "number of archived options");
});
await step("project Equipment page of the archived project: says equipment is still out; records whether it offers 'Record a return' (it is hidden for a finished project in the code: warehouse = !finished && ...)", async () => {
  await R.go(`/projects/${PA}/equipment`);
  const t = await R.mainText();
  check(/The project is archived but equipment is still out/.test(t), "the page does not say equipment is still out: " + t.slice(0, 300));
  const n = await R.page.getByRole("link", { name: "Record a return" }).count();
  console.log(`   GAP: the archived project's Equipment page says "equipment is still out" and offers ${n ? "" : "NO "}'Record a return' link (apps/web/src/app/(app)/projects/[id]/equipment/page.tsx: warehouse = !finished && ...)`);
});
await step("Today: the archived project's equipment due back shows as a 'Receive return' job; its link goes to the request's Receive back step", async () => {
  await R.go("/inventory");
  const row = R.page.locator("li", { hasText: NAME_A }).filter({ has: R.page.getByRole("link", { name: /Receive return/ }) });
  const n = await row.count();
  console.log(`   Today rows for the archived project: ${n}${n ? " :: " + (await text(row.first())).slice(0, 200) : ""}`);
  check(n >= 1, "Today lists no Receive return job for the archived project that still holds equipment due within 7 days");
  const href = await row.first().getByRole("link", { name: /Receive return/ }).getAttribute("href");
  console.log("   Today link:", href);
  await Promise.all([R.page.waitForURL(/inventory\/requests\//, { timeout: 20000 }).catch(() => {}), row.first().getByRole("link", { name: /Receive return/ }).click()]);
  await R.page.waitForLoadState("networkidle");
  await R.page.locator("[data-step='back'], main:has-text('request')").first().waitFor({ timeout: 20000 }).catch(() => {});
  await sleep(1000);
  const t = (await R.mainText()) || (await R.page.locator("body").innerText()).replace(/\s+/g, " ");
  console.log("   landed on:", R.page.url().replace(/^https?:\/\/[^/]+/, ""), "| step=back panel present:", await R.page.locator("[data-step='back']").count(), "| says:", t.slice(0, 200));
  check(/\/inventory\/requests\//.test(R.page.url()) && (await R.page.locator("[data-step='back']").count()) === 1, "the Today link does not land on the request's Receive back step (landed on " + R.page.url() + ")");
});
await step("Dispatch picker never lists an archived project (with or without equipment out)", async () => {
  await R.go("/inventory/stock?action=dispatch");
  await panel().waitFor();
  const opts = await panel().getByLabel("Which project?").locator("option").allTextContents();
  console.log("   Dispatch picker:", JSON.stringify(opts));
  check(!hasName(opts, NAME_A) && !hasName(opts, NAME_E) && !opts.some((o) => /archived/.test(o)), "an archived project is offered for dispatch: " + opts.join(" | "));
  check(opts.some((o) => o.includes(NAME_L)), "live project missing from Dispatch");
});
await step("project transfer ('Move to another project' on a unit held by the live project) and the rental picker list no archived project", async () => {
  await R.go(`/inventory/stock?unit=${units[2]}`);
  await panel().waitFor();
  await panel().getByRole("button", { name: /More|Actions/i }).first().click().catch(() => {});
  await panel().getByText("Move to another project").first().click();
  await R.dialog().waitFor();
  const sels = await R.dialog().locator("select").evaluateAll((els) => els.map((e) => [...e.options].map((o) => o.text)));
  console.log("   Move-to-project selects:", JSON.stringify(sels));
  check(sels.flat().some((o) => o.includes(NAME_L) || o.includes("Showroom")), "no project options at all in the move form (cannot judge)");
  check(!sels.flat().some((o) => o.includes(NAME_A) || o.includes(NAME_E) || /archived/.test(o)), "an archived project is offered in the project transfer form");
  await R.page.keyboard.press("Escape");
  await R.go("/inventory/stock?action=receive");
  await panel().waitFor();
  const rentalOpts = await panel().locator("select option").allTextContents();
  check(!rentalOpts.some((o) => o.includes(NAME_A) || o.includes(NAME_E)), "an archived project is offered in the receive form");
});

// -------------------------------------------------------------------------------------------------------------------------------------------------------
// 3. Statement counts per page load (warm), Return vs Dispatch
// -------------------------------------------------------------------------------------------------------------------------------------------------------
await step("statements one page load costs (second, warm load): Return vs Dispatch, counted from the Postgres statement log", async () => {
  const measure = async (url) => {
    await R.go(url); await panel().waitFor(); await sleep(800);          // load 1 (warm up)
    const from = logSize();
    await R.go(url); await panel().waitFor(); await sleep(1500);          // load 2 (counted)
    const log = logSince(from).split("\n");
    const rest = log.filter((l) => /execute|statement:/.test(l) && /pgrst_source|"public"\."(inv|proj)_/.test(l));
    const c = (t) => rest.filter((l) => l.includes(`"public"."${t}"`)).length;
    return { total: rest.length, inv_units: c("inv_units"), inv_balances: c("inv_balances"), proj_projects: c("proj_projects") };
  };
  const ret = await measure("/inventory/stock?action=return"), dis = await measure("/inventory/stock?action=dispatch");
  console.log("   RETURN   page load, warm:", JSON.stringify(ret));
  console.log("   DISPATCH page load, warm:", JSON.stringify(dis));
  check(ret.total > 0 && dis.total > 0, "the statement log showed no PostgREST statements for the load (cannot count)");
});

// -------------------------------------------------------------------------------------------------------------------------------------------------------
// 4. Receive the first laptop from the UNIT PAGE link (the project is preselected), then the rest through the picker
// -------------------------------------------------------------------------------------------------------------------------------------------------------
const confirmAndWait = async (dbl = false) => {
  await panel().getByRole("button", { name: "Review", exact: true }).click();
  await panel().getByText("Check before you confirm").waitFor();
  const confirm = panel().getByRole("button", { name: /^Confirm/ });
  if (dbl) await confirm.dblclick(); else await confirm.click();
  await panel().getByText(/Recorded|returned/i).first().waitFor();
};
await step("unit page 'Receive return' link opens the Return form with the ARCHIVED project preselected and the unit on the list (goal 7)", async () => {
  await R.go(`/inventory/stock?unit=${units[0]}`);
  await panel().waitFor();
  const link = panel().getByRole("link", { name: "Receive return" });
  await link.waitFor();
  const href = await link.getAttribute("href");
  console.log("   link:", href);
  check(href.includes("action=return") && href.includes(`project=${PA}`), "link does not point at Return with the project: " + href);
  await link.click();
  await R.page.waitForURL(/action=return/);
  await panel().getByLabel("Which project?").waitFor();
  eq(await panel().getByLabel("Which project?").inputValue(), PA, "preselected project");
  check((await panel().getByLabel("Which project?").locator("option:checked").innerText()).includes("archived, equipment still out"), "the preselected option is not marked archived");
  const t = await text(panel());
  check(t.includes(laptops[0]) && !/Nothing on the list yet/.test(t), "the unit is not on the list: " + t.slice(0, 500));
});

await step("receive the FIRST laptop (partial return): unit custody, movement count, inv_balances and request status read back; the project stays listed", async () => {
  // the unit link prefilled the code: make sure it is on the list, add it when not
  if (!(await panel().getByLabel(`Condition`).count())) await panel().getByRole("button", { name: new RegExp(`Add Laptop 14 inch ${laptops[0]}`) }).click();
  await panel().getByLabel("Condition", { exact: true }).first().selectOption("good");
  const before = { all: allMoves(), ret: moves("return_project") };
  await confirmAndWait();
  await until(() => moves("return_project") === before.ret + 1, 15000, "one return");
  eq(allMoves(), before.all + 1, "movements");
  eq(s1(`select custody_kind from inv_units where id = '${units[0]}'`), "warehouse", "first laptop custody");
  eq(s1(`select custody_kind from inv_units where id = '${units[1]}'`), "project", "second laptop custody");
  eq(holdersOf(PA).cables, 5, "cables still out");
  eq(count(`select qty from inv_balances where holder_kind = 'project' and project_id = '${PA}' and item_id = '${HDMI}'`), 5, "inv_balances project row");
  console.log(`   after return 1: request ${RCODE} status = ${s1(`select status from inv_requests where id = '${REQ}'`)}; units out ${holdersOf(PA).units}, cables out ${holdersOf(PA).cables}; return_project movements ${moves("return_project")}`);
  const opts = await openReturnPicker();
  check(opts.some((o) => o.endsWith(ARCH(NAME_A))), "the project vanished from Return while equipment is still out");
});

await step("receive the REST (second laptop + 5 cables) through the Return picker: stored custody, balances, movements, request status", async () => {
  const opts = await openReturnPicker();
  await panel().getByLabel("Which project?").selectOption({ label: opts.find((o) => o.includes(NAME_A)) });
  await panel().getByRole("button", { name: /^Add all/ }).waitFor();
  await panel().getByRole("button", { name: /^Add all/ }).click();
  eq(await panel().locator("li[aria-label]").count(), 2, "lines on the list (second laptop + cables)");
  await panel().getByLabel(/^Quantity of HDMI cable/).fill("5");
  for (const sel of await panel().getByLabel("Condition", { exact: true }).all()) await sel.selectOption("good");
  await R.shot("00-before-final-submit").catch(() => {});
  const before = { all: allMoves(), ret: moves("return_project") };
  await confirmAndWait(true);                                              // a double click on Confirm: one request
  await until(() => moves("return_project") === before.ret + 1, 15000, "one return");
  await sleep(1000);
  eq(moves("return_project"), before.ret + 1, "return movements after a double submit");
  eq(allMoves(), before.all + 1, "all movements after a double submit");
  eq(s1(`select custody_kind from inv_units where id = '${units[1]}'`), "warehouse", "second laptop custody");
  const h = holdersOf(PA); eq(h.units, 0, "units out"); eq(h.cables, 0, "cables out");
  eq(count(`select coalesce(sum(qty), 0) from inv_balances where holder_kind = 'project' and project_id = '${PA}'`), 0, "inv_balances project rows");
  eq(count(`select count(*) from inv_movement_lines l join inv_movements m on m.id = l.movement_id where m.kind = 'return_project' and m.project_id = '${PA}'`), 3, "return lines in total (laptop, laptop, cables)");
  console.log(`   FINAL: request ${RCODE} status = ${s1(`select status from inv_requests where id = '${REQ}'`)} ; return_project movements for A: ${count(`select count(*) from inv_movements where kind='return_project' and project_id='${PA}'`)}; project A status: ${s1(`select status from proj_projects where id='${PA}'`)}`);
});

await step("after the FINAL return the project is gone from Return; reload + replay add NO second movement (a fresh submission and the SAME idempotency key)", async () => {
  const opts = await openReturnPicker();
  check(!hasName(opts, NAME_A) && !hasName(opts, NAME_E), "archived project still offered: " + opts.join(" | "));
  check(opts.some((o) => o.includes(NAME_L)), "live project missing");
  await R.page.reload({ waitUntil: "networkidle" });
  await panel().getByLabel("A project").check();
  check(!hasName(await panel().getByLabel("Which project?").locator("option").allTextContents(), NAME_A), "still offered after reload");
  await R.go(`/inventory/stock?action=return&project=${PA}`);                // an old link: nothing preselected, nothing to return
  await panel().waitFor();
  check(!hasName(await panel().getByLabel("Which project?").locator("option").allTextContents(), NAME_A), "old link still offers the project");
  const before = allMoves();
  const key = s1(`select idempotency_key from inv_movements where kind = 'return_project' and project_id = '${PA}' order by recorded_at desc limit 1`);
  const same = asDbTry(1, `select inv_return_from_project('${AE}', '${DXB}', '${PA}', '${key}', '[{"unit_id":"${units[1]}","condition":"good"},{"item_id":"${HDMI}","qty":5,"condition":"good"}]'::jsonb, null)`);
  console.log(`   replay, same key: ok=${same.ok} ${same.ok ? "(returned the original result)" : same.out.split("\n")[0].slice(0, 160)}`);
  eq(allMoves(), before, "movements after replaying the same key");
  const fresh = asDbTry(1, `select inv_return_from_project('${AE}', '${DXB}', '${PA}', 'arch-ret-replay-fresh-1', '[{"item_id":"${HDMI}","qty":5,"condition":"good"}]'::jsonb, null)`);
  console.log(`   replay, fresh key: ok=${fresh.ok} ${fresh.ok ? "" : fresh.out.split("\n")[0].slice(0, 160)}`);
  check(!fresh.ok, "a fresh return of equipment that is no longer held was accepted");
  eq(allMoves(), before, "movements after a fresh-key replay");
});

// -------------------------------------------------------------------------------------------------------------------------------------------------------
// 5. People without the right
// -------------------------------------------------------------------------------------------------------------------------------------------------------
await step("set-up for the refusals: a second archived project with equipment out (so there is something to refuse)", async () => {
  const P2 = mkProject("Fictional Archived Return Job Two");
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${P2}', 'arch-ret-dispatch-p2', '[{"item_id":"${HDMI}","qty":3}]'::jsonb, null, now() + interval '30 days', null)`);
  asDb(4, `select proj_complete_project('${P2}', '{"completion_note":"Fictional wrap-up"}'::jsonb, '[]'::jsonb)`);
  asDb(4, `select proj_set_status('${P2}', 'archived')`);
  PA2 = P2;
  eq(holdersOf(P2).cables, 3, "cables out on the second archived project");
});
for (const [key, n, label] of [["emp", 5, "emp@ (ordinary employee, no Inventory grant)"], ["polw", 9, "pol.worker@ (other company, no Inventory grant)"], ["pol", 8, "pol.exec@ (founder of the OTHER company)"]]) {
  await R.as(key, DESK, "light", HD);
  await step(`${label}: cannot see the archived project in the Return form, and the database refuses a direct return`, async () => {
    await R.go("/inventory/stock?action=return");
    await R.page.waitForLoadState("networkidle");
    const body = await R.page.locator("body").innerText();
    const opts = await panel().getByLabel("A project").count() ? (await (async () => { await panel().getByLabel("A project").check(); return await panel().getByLabel("Which project?").locator("option").allTextContents(); })()) : [];
    console.log(`   ${key}: options ${JSON.stringify(opts)}; page says: ${body.replace(/\s+/g, " ").slice(0, 160)}`);
    check(!hasName(opts, "Fictional Archived") && !/Fictional Archived/.test(body), "the archived project is visible to them");
    const before = allMoves(); const out = holdersOf(PA2);
    const r = asDbTry(n, `select inv_return_from_project('${AE}', '${DXB}', '${PA2}', 'arch-ret-refuse-${key}-1', '[{"item_id":"${HDMI}","qty":3,"condition":"good"}]'::jsonb, null)`);
    console.log(`   direct call: ok=${r.ok} :: ${r.ok ? r.out : r.out.split("\n")[0].slice(0, 200)}`);
    check(!r.ok, "the database accepted a return from a person without the right");
    eq(allMoves(), before, "movements after the refused call"); eq(holdersOf(PA2).cables, out.cables, "still out");
  });
}

// -------------------------------------------------------------------------------------------------------------------------------------------------------
// 6. Screenshots of the Return form with the archived option: 1366x900 and 390x844, light and dark (a THIRD archived project holds equipment, as PA2 does)
// -------------------------------------------------------------------------------------------------------------------------------------------------------
for (const [vp, vname] of [[DESK, "1366x900"], [PHONE, "390x844"]]) for (const theme of ["light", "dark"]) {
  await R.as("hr1", vp, theme, HD);
  await step(`screenshot: Return form with the archived option, ${vname}, ${theme}`, async () => {
    await R.go(`/inventory/stock?action=return&project=${PA2}`);
    await panel().waitFor();
    await panel().getByLabel("A project").check();
    await panel().getByLabel("Which project?").selectOption(PA2);
    await panel().getByRole("button", { name: /^Add all/ }).waitFor();
    const sel = await panel().getByLabel("Which project?").locator("option:checked").innerText();
    check(/archived, equipment still out/.test(sel), "selected option: " + sel);
    await R.shot(`return-archived-${vname}-${theme}`);
  });
}

process.exitCode = R.verdict("R1 archived-project return");
await R.stop();
