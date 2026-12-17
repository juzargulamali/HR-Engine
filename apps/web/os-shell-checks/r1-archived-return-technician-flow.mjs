// FOCUSED CHECK (LOCAL STACK ONLY): can the ORIGINAL warehouse technician (hr1@, Projects access, NO capability, cannot read an ARCHIVED project) receive equipment back
// from an archived project through an authorised INVENTORY route while the project's private information (its NAME) stays hidden? Visibility (a) and return ability (b)
// are asserted SEPARATELY. Part 2 keeps the readable-project Return picker test with a SEPARATE existing authorised user (ceo@, Inventory + Projects founder): NO grant is
// created, changed or restored anywhere in this script; hr1's grants are recorded first and asserted equal at the end.
// NEEDS: seed/inventory.sh (RESEED=1 reseeds first; the script WRITES to the database it drives). Fictional data only.
//   Usage: RESEED=1 BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/claude-0/ev/shots-tech node os-shell-checks/r1-archived-return-technician-flow.mjs
import { maybeReseed, makeRunner, sql, asDb, asDbTry, until, sleep, requestAs } from "./inventory-flow-lib.mjs";

maybeReseed("inventory.sh");
const R = makeRunner("r1tech");
await R.start();
const { step, check, eq } = R;
const s1 = (q) => sql(q).split("\n")[0];
const count = (q) => Number(s1(q));
const DESK = { width: 1366, height: 900 }, HD = { deviceScaleFactor: 1 };
const AE = "00000000-0000-4000-8000-00000000a001";
const A = (n) => `00000000-0000-4000-8000-0000000000a${n}`;
const DXB = s1("select id from inv_locations where code = 'DXB'");
const LAP = s1("select id from inv_items where name = 'Laptop 14 inch'"), HDMI = s1("select id from inv_items where name = 'HDMI cable'"), PWR = s1("select id from inv_items where name = 'Power cable'"), VR = s1("select id from inv_items where name = 'VR headset'");
const laptops = sql(`select code from inv_units where item_id = '${LAP}' order by code`).split("\n").filter(Boolean);
const vrs = sql(`select code from inv_units where item_id = '${VR}' order by code`).split("\n").filter(Boolean);
const unitId = (code) => s1(`select id from inv_units where code = '${code}'`);
const mkProject = (name) => asDb(3, `select proj_create_internal_project('${AE}', '${name}', '${A(4)}', false, 'normal', current_date + 10, current_date + 20)`);
const archive = (p) => { asDb(4, `select proj_complete_project('${p}', '{"completion_note":"Fictional wrap-up"}'::jsonb, '[]'::jsonb)`); asDb(4, `select proj_set_status('${p}', 'archived')`); };
const moves = (kind) => count(`select count(*) from inv_movements where kind = '${kind}'`);
const allMoves = () => count("select count(*) from inv_movements");
const heldBy = (pid) => ({
  units: count(`select count(*) from inv_units where custody_kind = 'project' and project_id = '${pid}'`),
  cables: count(`select coalesce(sum(qty), 0) from inv_balances where holder_kind = 'project' and project_id = '${pid}'`),
  retMoves: count(`select count(*) from inv_movements where kind = 'return_project' and project_id = '${pid}'`),
});
const reqStatus = (id) => s1(`select status from inv_requests where id = '${id}'`);
const grantsOf = (n) => s1(`select coalesce(string_agg(capabilities::text, ';' order by company_id), '-') from proj_company_grants where user_id = '${A(n)}' and revoked_at is null`) + "|" + s1(`select coalesce(string_agg(capabilities::text, ';' order by company_id), '-') from inv_company_grants where user_id = '${A(n)}' and revoked_at is null`);
const panel = () => R.page.locator("aside[role=dialog]");
const N = { A: "Fictional Secret Archived Kit Job", C: "Fictional Secret Archived Counted Job", U: "Fictional Secret Archived Unit Job", N: "Fictional Secret Archived NoRequest Job", U2: "Fictional Secret Archived Scan Job", L: "Fictional Secret Archived Lead Job", L2: "Fictional Secret Archived Lead Empty Job" };
const ALL_NAMES = Object.values(N);
const P = {}, REQ = {}, RC = {};
const GRANTS0 = grantsOf(1);
/** Collects every response body and page text the technician receives, for the "project name never appears" assertion. */
const seenBodies = [];
const watch = (page) => page.on("response", async (r) => { try { const ct = r.headers()["content-type"] ?? ""; if (/json|text|html|javascript/.test(ct) && !/\.js(\?|$)/.test(r.url())) seenBodies.push(r.url().replace(/^https?:\/\/[^/]+/, "") + " " + (await r.text())); } catch {} });
const leaks = async () => { const body = (await R.page.locator("body").innerText()).replace(/\s+/g, " "); return ALL_NAMES.filter((n) => body.includes(n) || seenBodies.some((b) => b.includes(n))); };
const asTech = async () => { await R.as("hr1", DESK, "light", HD); watch(R.page); };
const confirmAndWait = async (scope, dbl = false) => {
  await scope.getByRole("button", { name: /^Review$|^Receive return/ }).first().click();
  const confirm = scope.getByRole("button", { name: /^Confirm/ });
  await confirm.waitFor();
  if (dbl) await confirm.dblclick(); else await confirm.click();
  await scope.getByText(/Recorded|returned/i).first().waitFor();
};

await step("set-up: 5 fictional archived projects (kit with request, counted-only with request, one unit no request, counted-only no request, two for the readable-picker part)", async () => {
  check(laptops.length === 3 && vrs.length === 2, "the Inventory seed is not loaded (run with RESEED=1)");
  for (const k of ["A", "C", "U", "U2", "N", "L", "L2"]) P[k] = mkProject(N[k]);
  const mkReq = (pid, lines, title) => {
    const rq = requestAs(4, pid, lines[0][0], lines[0][1], 0, 3, { title, submit: false });
    for (const [it, q] of lines.slice(1)) asDb(4, `select inv_add_request_line('${rq.request}', '${it}', ${q}, null, null)`);
    asDb(4, `select inv_submit_request('${rq.request}', null)`);
    for (const l of sql(`select id from inv_request_lines where request_id = '${rq.request}'`).split("\n").filter(Boolean)) asDb(1, `select inv_reserve('${l}', '${DXB}', null, null, null, null)`);
    return rq.request;
  };
  REQ.A = mkReq(P.A, [[LAP, 2], [HDMI, 5]], "Fictional kit request");
  REQ.C = mkReq(P.C, [[HDMI, 4]], "Fictional counted request");
  REQ.L = mkReq(P.L, [[VR, 1], [HDMI, 2]], "Fictional lead request");
  for (const k of ["A", "C", "L"]) RC[k] = s1(`select code from inv_requests where id = '${REQ[k]}'`);
  const disp = (pid, key, lines, req) => asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${pid}', '${key}', '${lines}'::jsonb, ${req ? `'${req}'` : "null"}, now() + interval '2 days', null)`);
  disp(P.A, "tech-d-a", `[{"unit_id":"${unitId(laptops[0])}"},{"unit_id":"${unitId(laptops[1])}"},{"item_id":"${HDMI}","qty":5}]`, REQ.A);
  disp(P.C, "tech-d-c", `[{"item_id":"${HDMI}","qty":4}]`, REQ.C);
  disp(P.U, "tech-d-u", `[{"unit_id":"${unitId(laptops[2])}"}]`, null);
  disp(P.U2, "tech-d-u2", `[{"unit_id":"${unitId(vrs[1])}"}]`, null);
  disp(P.N, "tech-d-n", `[{"item_id":"${PWR}","qty":3}]`, null);
  disp(P.L, "tech-d-l", `[{"unit_id":"${unitId(vrs[0])}"},{"item_id":"${HDMI}","qty":2}]`, REQ.L);
  // L2: had equipment, all back, then archived (must never be listed)
  disp(P.L2, "tech-d-l2", `[{"item_id":"${PWR}","qty":1}]`, null);
  asDb(1, `select inv_return_from_project('${AE}', '${DXB}', '${P.L2}', 'tech-r-l2', '[{"item_id":"${PWR}","qty":1,"condition":"good"}]'::jsonb, null)`);
  for (const k of ["A", "C", "U", "U2", "N", "L", "L2"]) archive(P[k]);
  for (const k of ["A", "C", "U", "U2", "N", "L", "L2"]) eq(s1(`select status from proj_projects where id = '${P[k]}'`), "archived", "status " + k);
  console.log(`   IDs: A(kit) ${P.A} req ${RC.A} | C(counted+req) ${P.C} req ${RC.C} | U(unit,no req) ${P.U} | N(counted,no req) ${P.N} | L ${P.L} req ${RC.L} | L2(empty) ${P.L2}`);
  console.log(`   request statuses: A ${reqStatus(REQ.A)}, C ${reqStatus(REQ.C)}, L ${reqStatus(REQ.L)}; hr1 grants (project|inventory): ${GRANTS0}`);
});

// ======================================================================================================================================================
// PART 1: hr1@ with UNCHANGED grants
// ======================================================================================================================================================
await asTech();
await step("(a) VISIBILITY hr1@: cannot read any archived project row or its page; the Equipment page and project page show no project name", async () => {
  eq(asDb(1, `select count(*) from proj_projects where id in ('${Object.values(P).join("','")}')`), 0, "archived project rows readable by hr1");
  for (const k of ["A", "C"]) for (const path of [`/projects/${P[k]}`, `/projects/${P[k]}/equipment`]) {
    await R.go(path);
    const t = (await R.page.locator("body").innerText()).replace(/\s+/g, " ");
    check(!ALL_NAMES.some((n) => t.includes(n)), `project name shown at ${path}`);
    console.log(`   ${path.replace(P[k], k)} says: ${t.slice(0, 120)}`);
  }
});
await step("(a) VISIBILITY hr1@: Today shows the request/unit codes and NOT the project name", async () => {
  await R.go("/inventory");
  const t = (await R.page.locator("body").innerText()).replace(/\s+/g, " ");
  const rows = await R.page.locator("li", { has: R.page.getByRole("link", { name: /Receive return/ }) }).allInnerTexts();
  console.log("   Today return rows:", JSON.stringify(rows.map((r) => r.replace(/\s+/g, " ").slice(0, 160))));
  check(!ALL_NAMES.some((n) => t.includes(n)), "a project name is on Today");
  check(t.includes(RC.A), `request ${RC.A} is not on Today for hr1`);
});

// ---- Route 1: Today -> request -> Receive step (kit: 2 laptops + 5 cables, with a request) ----
await step("(b) RETURN route 1 (Today -> request -> Receive): the request opens at its Receive step for hr1 and lists the held units and cables", async () => {
  await R.go("/inventory");
  const link = R.page.locator("li", { hasText: RC.A }).getByRole("link", { name: /Receive return/ }).first();
  check(await link.count() === 1, "no 'Receive return' link for " + RC.A + " on Today");
  await link.click();
  await R.page.waitForURL(/inventory\/requests\//, { timeout: 20000 });
  await R.page.waitForLoadState("networkidle");
  await R.page.locator("[data-step='back']").waitFor({ timeout: 30000 }).catch(() => {});
  const st = await R.page.locator("[data-step='back']").count();
  const t = (await R.page.locator("main").innerText()).replace(/\s+/g, " ");
  console.log("   landed:", R.page.url().replace(/^https?:\/\/[^/]+/, ""), "| step=back:", st, "| says:", t.slice(0, 260));
  check(st === 1, "the Receive step is not shown");
  check(t.includes(laptops[0]) && t.includes(laptops[1]) && /HDMI cable/.test(t), "held units/cables not listed: " + t.slice(0, 400));
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});
const receiveOnPage = async (tick, cables, dbl = false) => {
  const main = R.page.locator("main");
  for (const code of tick) { await main.getByLabel(new RegExp(`${code}$`)).check(); await main.getByLabel(new RegExp(`Condition of .*${code}`)).selectOption("good"); }
  if (cables) { await main.getByLabel(/How many HDMI cable came back/).fill(String(cables)); await main.getByLabel(/Condition of HDMI cable/).selectOption("good"); }
  const before = allMoves();
  await main.getByRole("button", { name: /^Receive return/ }).click();
  const confirm = main.getByRole("button", { name: /^Confirm/ });
  await confirm.waitFor();
  if (dbl) await confirm.dblclick(); else await confirm.click();
  await main.getByTestId("return-result").waitFor({ timeout: 20000 });
  return before;
};
await step("(b) RETURN route 1: PARTIAL return (laptop 1 + 2 cables) through the Receive step: stored custody, balances, movements, request status", async () => {
  const before = allMoves(); const b = await receiveOnPage([laptops[0]], 2);
  await sleep(800);
  eq(allMoves(), b + 1, "movements added");
  eq(s1(`select custody_kind from inv_units where code = '${laptops[0]}'`), "warehouse", "laptop 1 custody");
  eq(s1(`select custody_kind from inv_units where code = '${laptops[1]}'`), "project", "laptop 2 custody");
  eq(count(`select qty from inv_balances where holder_kind = 'project' and project_id = '${P.A}' and item_id = '${HDMI}'`), 3, "cables still out (balance row)");
  eq(heldBy(P.A).retMoves, 1, "return_project movements for A");
  console.log(`   after partial: request ${RC.A} = ${reqStatus(REQ.A)}; units out ${heldBy(P.A).units}, cables out ${heldBy(P.A).cables}; movements ${before} -> ${allMoves()}`);
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});
await step("(b) RETURN route 1: refresh then FINAL return (laptop 2 + 3 cables) with a double click on Confirm: one movement, project holds nothing, request status read back", async () => {
  await R.page.reload({ waitUntil: "networkidle" });
  const t0 = (await R.page.locator("main").innerText()).replace(/\s+/g, " ");
  check(!t0.includes(`· ${laptops[0]}`) || /Still out/.test(t0), "refresh page looks wrong");
  const b = await receiveOnPage([laptops[1]], 3, true);
  await sleep(1200);
  eq(allMoves(), b + 1, "movements added after a double-click Confirm");
  const h = heldBy(P.A); eq(h.units, 0, "units out"); eq(h.cables, 0, "cables out"); eq(h.retMoves, 2, "return_project movements for A");
  eq(count(`select coalesce(sum(qty),0) from inv_balances where holder_kind = 'project' and project_id = '${P.A}'`), 0, "balances left");
  console.log(`   FINAL: request ${RC.A} = ${reqStatus(REQ.A)}; return_project movements for A: ${h.retMoves}`);
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});
await step("(b) RETURN route 1 replay: reload shows nothing left; the same idempotency key replays the original result, a fresh key is refused; no extra movement", async () => {
  await R.page.reload({ waitUntil: "networkidle" });
  const t = (await R.page.locator("main").innerText()).replace(/\s+/g, " ");
  check(/holds nothing|Everything that was sent is back/.test(t), "page after the final return: " + t.slice(0, 300));
  const before = allMoves();
  const key = s1(`select idempotency_key from inv_movements where kind = 'return_project' and project_id = '${P.A}' order by recorded_at desc limit 1`);
  const same = asDbTry(1, `select inv_return_from_project('${AE}', '${DXB}', '${P.A}', '${key}', '[{"unit_id":"${unitId(laptops[1])}","condition":"good"},{"item_id":"${HDMI}","qty":3,"condition":"good"}]'::jsonb, null)`);
  console.log(`   same key: ok=${same.ok} ${same.ok ? "" : same.out.split("\n")[0].slice(0, 160)}`);
  const fresh = asDbTry(1, `select inv_return_from_project('${AE}', '${DXB}', '${P.A}', 'tech-fresh-1', '[{"item_id":"${HDMI}","qty":3,"condition":"good"}]'::jsonb, null)`);
  console.log(`   fresh key: ok=${fresh.ok} ${fresh.ok ? "" : fresh.out.split("\n")[0].slice(0, 160)}`);
  check(!fresh.ok, "a fresh return of what is no longer held was accepted");
  eq(allMoves(), before, "movements after replays");
});

// ---- Route 1b: counted-ONLY archived project WITH a request ----
await step("(b) RETURN route 1b (counted-ONLY archived project, with a request): partial (1 of 4) then final (3), through Today -> request -> Receive", async () => {
  await R.go(`/inventory/requests/${REQ.C}?step=back`);
  check(await R.page.locator("[data-step='back']").count() === 1, "no Receive step for the counted-only request");
  let b = await receiveOnPage([], 1);
  await sleep(800);
  eq(allMoves(), b + 1, "movements after partial"); eq(heldBy(P.C).cables, 3, "cables out after partial");
  console.log(`   counted-only partial: request ${RC.C} = ${reqStatus(REQ.C)}`);
  await R.page.reload({ waitUntil: "networkidle" });
  b = await receiveOnPage([], 3, true);
  await sleep(1200);
  eq(allMoves(), b + 1, "movements after final (double click)"); eq(heldBy(P.C).cables, 0, "cables out after final"); eq(heldBy(P.C).retMoves, 2, "return movements");
  eq(count(`select coalesce(sum(qty),0) from inv_balances where holder_kind='project' and project_id='${P.C}'`), 0, "project balance rows");
  console.log(`   counted-only FINAL: request ${RC.C} = ${reqStatus(REQ.C)}`);
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});

// ---- Route 2: unit page 'Receive return' (unit held by archived project U, NO request) ----
let unitHref = "";
await step("(a)+(b) route 2: unit page of a unit held by an archived project (no request): shows the unit and its project reference, not the project name; 'Receive return' link", async () => {
  await R.go(`/inventory/stock?unit=${unitId(laptops[2])}`);
  await panel().waitFor();
  const t = (await panel().innerText()).replace(/\s+/g, " ");
  console.log("   unit panel:", t.slice(0, 260));
  const link = panel().getByRole("link", { name: "Receive return" });
  check(await link.count() === 1, "no 'Receive return' link on the unit page");
  unitHref = await link.getAttribute("href");
  console.log("   Receive return link:", unitHref);
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});
await step("(a)+(b) route 2: the link opens the Return form with the unit on the list and a plain note for the project (no name, no id shown, no empty picker); the project picker lists only visible projects", async () => {
  await R.go(unitHref);
  await panel().waitFor();
  await panel().getByTestId("hidden-project").waitFor({ timeout: 15000 });
  const t = (await panel().innerText()).replace(/\s+/g, " ");
  console.log("   Return form says:", t.slice(0, 420));
  check(t.includes(laptops[2]), "the unit is not on the list");
  check(!t.includes(P.U), "the project id is shown");
  await panel().getByRole("button", { name: "Choose another project" }).click();
  const opts = await panel().getByLabel("Which project?").locator("option").allTextContents();
  console.log("   project picker (visible projects only):", JSON.stringify(opts));
  check(!opts.some((o) => ALL_NAMES.some((n) => o.includes(n))), "a hidden project is in the picker");
  check(/If the project is archived and you cannot see it here, open the request from Today and use Receive, or scan the unit\./.test(t + " " + (await panel().innerText()).replace(/\s+/g, " ")), "the guidance sentence is missing");
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});
await step("(a) an address with ?project=<archived id> that hr1 cannot read does NOT preselect or reveal it (arbitrary ids are not trusted)", async () => {
  await R.go(`/inventory/stock?action=return&project=${P.N}`);
  await panel().waitFor();
  check(await panel().getByTestId("hidden-project").count() === 0, "an unreadable project id from the address was preselected");
  check(await panel().getByLabel("A project").isChecked() === false, "'A project' was preselected from the address");
  check(!(await panel().innerText()).includes(P.N), "the unreadable project id is shown in the form");
  check((await panel().getByLabel("Which project?").count()) === 0 || (await panel().getByLabel("Which project?").inputValue()) === "", "a project is preselected");
});
await step("(b) route 2 ACTUAL return of the unit (no request) as hr1 from the unit link: double click on Confirm; stored custody, movement, balances", async () => {
  await R.go(unitHref);
  await panel().getByTestId("hidden-project").waitFor();
  await panel().getByLabel("Condition", { exact: true }).first().selectOption("good");
  const before = allMoves(), beforeRet = moves("return_project");
  await panel().getByRole("button", { name: "Review", exact: true }).click();
  await panel().getByText("Check before you confirm").waitFor();
  await panel().getByRole("button", { name: /^Confirm/ }).dblclick();
  await panel().getByText(/Recorded|returned/i).first().waitFor({ timeout: 15000 });
  await sleep(1200);
  eq(allMoves(), before + 1, "movements after a double click"); eq(moves("return_project"), beforeRet + 1, "return_project movements");
  eq(s1(`select custody_kind from inv_units where code = '${laptops[2]}'`), "warehouse", "custody");
  eq(heldBy(P.U).units, 0, "units out on U");
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});
await step("(b) route 2 replay: reload and the unit link again add nothing (the unit is no longer on a project); the same key replays, a fresh key is refused", async () => {
  const before = allMoves();
  await R.page.reload({ waitUntil: "networkidle" });
  await R.go(unitHref); await panel().waitFor(); await sleep(800);
  eq(allMoves(), before, "movements after reload");
  const key = s1(`select idempotency_key from inv_movements where kind = 'return_project' and project_id = '${P.U}' order by recorded_at desc limit 1`);
  const same = asDbTry(1, `select inv_return_from_project('${AE}', '${DXB}', '${P.U}', '${key}', '[{"unit_id":"${unitId(laptops[2])}","condition":"good"}]'::jsonb, null)`);
  const fresh = asDbTry(1, `select inv_return_from_project('${AE}', '${DXB}', '${P.U}', 'tech-fresh-u', '[{"unit_id":"${unitId(laptops[2])}","condition":"good"}]'::jsonb, null)`);
  console.log(`   same key ok=${same.ok}; fresh key ok=${fresh.ok} ${fresh.ok ? "" : fresh.out.split("\n")[0].slice(0, 140)}`);
  check(!fresh.ok, "a fresh return of a unit that is no longer on the project was accepted");
  eq(allMoves(), before, "movements after replays");
});

// ---- Route 2b: the scan route with NO request (Scan a label -> type the code -> unit page -> Receive return) ----
await step("(b) route 2b scan route, no request: Scan a label -> typed code opens the unit page of the unit still held (the second archived-unit case), whose link opens the same working Return form", async () => {
  await R.go("/inventory/stock?action=scan");
  await panel().waitFor();
  const box = panel().getByLabel(/type the code/i);
  await box.waitFor({ timeout: 15000 }).catch(() => {});
  if (!(await box.count())) await panel().getByRole("button", { name: /Scan|camera|type/i }).first().click().catch(() => {});
  await panel().getByLabel(/type the code/i).fill(vrs[1]);
  await panel().getByRole("button", { name: /^Look up/ }).first().click();
  await R.page.waitForURL(/unit=/, { timeout: 15000 });
  await panel().waitFor();
  const link = panel().getByRole("link", { name: "Receive return" });
  await link.waitFor();
  await link.click();
  await panel().getByTestId("hidden-project").waitFor({ timeout: 15000 });
  await panel().getByLabel("Condition", { exact: true }).first().selectOption("good");
  const before = allMoves();
  await panel().getByRole("button", { name: "Review", exact: true }).click();
  await panel().getByText("Check before you confirm").waitFor();
  await panel().getByRole("button", { name: /^Confirm/ }).click();
  await panel().getByText(/Recorded|returned/i).first().waitFor({ timeout: 15000 });
  await sleep(800);
  eq(allMoves(), before + 1, "movements"); eq(s1(`select custody_kind from inv_units where code = '${vrs[1]}'`), "warehouse", "custody");
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});

// ---- Route 3: counted-only, NO request ----
await step("OBSERVATION route 3 (counted-ONLY archived project, NO request, hr1@): which routes exist? (this is recorded, it is NOT a pass: see BLOCKED below)", async () => {
  await R.go("/inventory/stock?action=return");
  await panel().waitFor();
  await panel().getByLabel("A project").check();
  const opts = await panel().getByLabel("Which project?").locator("option").allTextContents();
  console.log("   Return picker options:", JSON.stringify(opts));
  await R.go("/inventory");
  const t = (await R.page.locator("body").innerText()).replace(/\s+/g, " ");
  const todayHasN = new RegExp(P.N).test(await R.page.content()) || /Power cable/.test(t);
  console.log(`   Today mentions the equipment out on it: ${todayHasN ? "yes" : "no"}`);
  console.log(`   stored: ${heldBy(P.N).cables} cables still out on the no-request project; hr1 reads its inv_balances row: ${asDb(1, `select count(*) from inv_balances where holder_kind = 'project' and project_id = '${P.N}'`)}`);
  check(!opts.some((o) => ALL_NAMES.some((n) => o.includes(n))), "a hidden project is in the picker");
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});
console.log("   BLOCKED (not passed): counted-ONLY stock out on an ARCHIVED project with NO request, for the unchanged technician: no Today job (Today lists jobs from requests, and from units only), the Return picker cannot list the project (proj_projects RLS), a bin label opens the item, not a holder. The Inventory data that exists is inv_balances (holder_kind='project', project_id, item, qty) which hr1 can read, but no screen starts a return from it.");

await step("(a) VISIBILITY hr1@: across every page above, no project name (any 'Fictional Secret Archived') in page text or network responses", async () => {
  const l = await leaks(); check(l.length === 0, "leaked: " + l.join(","));
  console.log(`   checked ${seenBodies.length} responses`);
});

// ======================================================================================================================================================
// PART 2: a SEPARATE existing authorised user (ceo@, Inventory founder + Projects founder: reads archived projects). NO grant is created, changed or restored.
// ======================================================================================================================================================
await R.as("ceo", DESK, "light", HD);
const ARCH = (n) => `${n} (archived, equipment still out)`;
const picker = async () => { await R.go("/inventory/stock?action=return"); await panel().waitFor(); await panel().getByLabel("A project").check(); await panel().getByLabel("Which project?").waitFor(); return await panel().getByLabel("Which project?").locator("option").allTextContents(); };
await step("(a) VISIBILITY ceo@ (readable project): the Return picker lists ONLY archived projects with equipment still out (N, L); not the returned ones (A, C, U), not the empty one (L2); no archived project in Dispatch, transfer or rental pickers", async () => {
  const opts = await picker();
  console.log("   Return picker:", JSON.stringify(opts));
  check(opts.some((o) => o.endsWith(ARCH(N.N))), "N missing"); check(opts.some((o) => o.endsWith(ARCH(N.L))), "L missing");
  for (const k of ["A", "C", "U", "L2"]) check(!opts.some((o) => o.includes(N[k])), `${k} is listed although nothing is out on it`);
  eq(opts.filter((o) => /archived/.test(o)).length, 2, "archived options");
  await R.go("/inventory/stock?action=dispatch"); await panel().waitFor();
  const d = await panel().getByLabel("Which project?").locator("option").allTextContents();
  check(!d.some((o) => /archived|Fictional Secret/.test(o)), "Dispatch lists an archived project: " + d.join(" | "));
  await R.go("/inventory/stock?action=receive"); await panel().waitFor();
  const rent = await panel().locator("select option").allTextContents();
  check(!rent.some((o) => /Fictional Secret/.test(o)), "the rental picker lists an archived project");
  console.log("   Dispatch picker:", JSON.stringify(d));
});
await step("(b) RETURN ceo@, counted-only archived N (no request): partial 1 of 3, then final 2, through the Return picker; stored balances and movements; refresh and replay", async () => {
  const doReturn = async (qty, dbl) => {
    const opts = await picker();
    await panel().getByLabel("Which project?").selectOption({ label: opts.find((o) => o.includes(N.N)) });
    await panel().getByRole("button", { name: /^Add all/ }).click();
    await panel().getByLabel(/^Quantity of Power cable/).waitFor();
    await panel().getByLabel(/^Quantity of Power cable/).fill(String(qty));
    await panel().getByLabel("Condition", { exact: true }).first().selectOption("good");
    const before = allMoves();
    await panel().getByRole("button", { name: "Review", exact: true }).click();
    await panel().getByText("Check before you confirm").waitFor();
    const c = panel().getByRole("button", { name: /^Confirm/ }); if (dbl) await c.dblclick(); else await c.click();
    await panel().getByText(/Recorded|returned/i).first().waitFor({ timeout: 15000 });
    await sleep(1200);
    eq(allMoves(), before + 1, "movements");
  };
  const wh = () => count(`select coalesce(sum(qty),0) from inv_balances where holder_kind = 'warehouse' and item_id = '${PWR}'`);
  const w0 = wh();
  await doReturn(1, false);
  eq(heldBy(P.N).cables, 2, "still out after partial"); eq(wh(), w0 + 1, "warehouse balance after partial");
  const o1 = await picker(); check(o1.some((o) => o.endsWith(ARCH(N.N))), "N vanished while 2 cables are out");
  await doReturn(2, true);
  eq(heldBy(P.N).cables, 0, "still out after final"); eq(wh(), w0 + 3, "warehouse balance after final"); eq(heldBy(P.N).retMoves, 2, "return movements for N");
  const o2 = await picker(); check(!o2.some((o) => o.includes(N.N)), "N still listed after the final return");
  await R.page.reload({ waitUntil: "networkidle" });
  const key = s1(`select idempotency_key from inv_movements where kind='return_project' and project_id='${P.N}' order by recorded_at desc limit 1`);
  const before = allMoves();
  const same = asDbTry(3, `select inv_return_from_project('${AE}', '${DXB}', '${P.N}', '${key}', '[{"item_id":"${PWR}","qty":2,"condition":"good"}]'::jsonb, null)`);
  const fresh = asDbTry(3, `select inv_return_from_project('${AE}', '${DXB}', '${P.N}', 'tech-fresh-n', '[{"item_id":"${PWR}","qty":2,"condition":"good"}]'::jsonb, null)`);
  console.log(`   replay same key ok=${same.ok}; fresh key ok=${fresh.ok} ${fresh.ok ? "" : fresh.out.split("\n")[0].slice(0, 120)}`);
  check(!fresh.ok, "fresh return accepted"); eq(allMoves(), before, "movements after replay");
});
await step("(b) RETURN ceo@, archived L with a request (1 unit + 2 cables): partial (the unit), then final (the cables); request status read back; project leaves the picker", async () => {
  const rows = async () => {
    const opts = await picker();
    await panel().getByLabel("Which project?").selectOption({ label: opts.find((o) => o.includes(N.L)) });
    await panel().getByRole("button", { name: /^Add all/ }).waitFor();
  };
  console.log(`   request ${RC.L} before: ${reqStatus(REQ.L)}`);
  await rows();
  await panel().getByRole("button", { name: new RegExp(`Add VR headset ${vrs[0]}`) }).click();
  await panel().getByLabel("Condition", { exact: true }).first().selectOption("good");
  let before = allMoves();
  await panel().getByRole("button", { name: "Review", exact: true }).click();
  await panel().getByText("Check before you confirm").waitFor();
  await panel().getByRole("button", { name: /^Confirm/ }).click();
  await panel().getByText(/Recorded|returned/i).first().waitFor({ timeout: 15000 }); await sleep(1000);
  eq(allMoves(), before + 1, "movements (unit)"); eq(heldBy(P.L).units, 0, "units out"); eq(heldBy(P.L).cables, 2, "cables out");
  console.log(`   request ${RC.L} after partial: ${reqStatus(REQ.L)}`);
  await rows();
  await panel().getByRole("button", { name: /^Add all/ }).click();
  await panel().getByLabel(/^Quantity of HDMI cable/).fill("2");
  await panel().getByLabel("Condition", { exact: true }).first().selectOption("good");
  before = allMoves();
  await panel().getByRole("button", { name: "Review", exact: true }).click();
  await panel().getByText("Check before you confirm").waitFor();
  await panel().getByRole("button", { name: /^Confirm/ }).dblclick();
  await panel().getByText(/Recorded|returned/i).first().waitFor({ timeout: 15000 }); await sleep(1200);
  eq(allMoves(), before + 1, "movements (cables, double click)"); eq(heldBy(P.L).cables, 0, "cables out"); eq(heldBy(P.L).retMoves, 2, "return movements for L");
  console.log(`   request ${RC.L} final: ${reqStatus(REQ.L)}`);
  const o = await picker(); check(!o.some((x) => x.includes(N.L)), "L still listed");
});
// controls: other company, wrong location, no grant
const Q = {};
await step("set-up for the controls: another archived project with 1 cable out", async () => {
  Q.p = mkProject("Fictional Secret Archived Control Job");
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${Q.p}', 'tech-d-q', '[{"item_id":"${PWR}","qty":1}]'::jsonb, null, now() + interval '30 days', null)`);
  archive(Q.p); ALL_NAMES.push("Fictional Secret Archived Control Job");
});
for (const [key, n, label] of [["emp", 5, "emp@ (no Inventory grant)"], ["polw", 9, "pol.worker@ (other company, no grant)"], ["pol", 8, "pol.exec@ (founder of the OTHER company)"]]) {
  await R.as(key, DESK, "light", HD); watch(R.page);
  await step(`control ${label}: cannot see the archived project in Return; the database refuses a direct return`, async () => {
    await R.go("/inventory/stock?action=return");
    const body = await R.page.locator("body").innerText();
    check(!/Fictional Secret/.test(body), "name visible");
    const before = allMoves(), out = heldBy(Q.p).cables;
    const r = asDbTry(n, `select inv_return_from_project('${AE}', '${DXB}', '${Q.p}', 'tech-refuse-${key}', '[{"item_id":"${PWR}","qty":1,"condition":"good"}]'::jsonb, null)`);
    console.log(`   direct call: ok=${r.ok} :: ${r.ok ? "" : r.out.split("\n")[0].slice(0, 140)}`);
    check(!r.ok, "the database accepted it"); eq(allMoves(), before, "movements"); eq(heldBy(Q.p).cables, out, "still out");
  });
}
await step("control: wrong location (hr1@ is a Dubai technician; the call names the RUH warehouse) is refused; hr1@ access did not expand (grants identical, no archived project row readable, none in its picker)", async () => {
  const RUH = s1("select id from inv_locations where code = 'RUH'");
  const before = allMoves();
  const r = asDbTry(1, `select inv_return_from_project('${AE}', '${RUH}', '${Q.p}', 'tech-wrongloc', '[{"item_id":"${PWR}","qty":1,"condition":"good"}]'::jsonb, null)`);
  console.log(`   wrong location: ok=${r.ok} :: ${r.ok ? "" : r.out.split("\n")[0].slice(0, 140)}`);
  check(!r.ok, "a return into a warehouse the technician is not assigned to was accepted"); eq(allMoves(), before, "movements");
  eq(grantsOf(1), GRANTS0, "hr1 grants");
  eq(asDb(1, `select count(*) from proj_projects where status = 'archived'`), 0, "archived project rows readable by hr1 at the end");
  await asTech();
  const opts = await picker();
  check(!opts.some((o) => /archived|Fictional Secret/.test(o)), "hr1 picker lists an archived project: " + opts.join(" | "));
  const l = await leaks(); check(l.length === 0, "project name leaked: " + l.join(","));
});

process.exitCode = R.verdict("R1 archived-project return, original technician");
await R.stop();
