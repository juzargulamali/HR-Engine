// WALKTHROUGH: the "Same requirement" control for an ambiguous hardware plan line, in a real browser (LOCAL STACK ONLY; fictional data; writes to the database it drives).
//   A Won enquiry is handed over with ONE HDMI lead requirement; the Project Manager accepts it (the warehouse request gets the imported six) and adds TWO hardware plan lines for the same item.
//   Releasing the plan is ambiguous, so nothing is linked or discarded; both plan lines are released as their own requirements. The PM opens Delivery, chooses "Same requirement" on the right plan line,
//   reads the result (quantities before and after), confirms; the duplicate request line is CANCELLED (kept as history), never deleted. Desktop and 390 px, both themes.
//   NEEDS: seed/inventory.sh (RESEED=1 reseeds first).   Usage: RESEED=1 SHOTS_DIR=<dir> node os-shell-checks/batch2-same-requirement-flow.mjs
import { execSync } from "node:child_process";
import { makeRunner, maybeReseed, sql, asDb, sleep } from "./inventory-flow-lib.mjs";
const own = (q) => execSync(`psql -h 127.0.0.1 -U postgres -d ${process.env.LOCAL_DB_NAME ?? "hr_local_stack"} -v ON_ERROR_STOP=1 -Atq`, { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD ?? "postgres" }, input: q }).toString().trim();   // owner SQL on the local database, via stdin (no shell quoting)

maybeReseed("inventory.sh");
const R = makeRunner("b2same");
await R.start();
const { step, check, eq } = R;
const s1 = (q) => sql(q).split("\n")[0];
const AE = "00000000-0000-4000-8000-00000000a001";
const U = (n) => `00000000-0000-4000-8000-0000000000a${n}`;
const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
const PHONE = { width: 390, height: 844 }, DESK = { width: 1366, height: 900 };
let project = "", hdmi = "", lineA = "";

await step("set-up through the real functions: a technology with six HDMI leads, a Won handover accepted by the PM, two hardware plan lines of that item", async () => {
  hdmi = asDb(3, `select inv_save_item('${AE}', null, '{"name":"HDMI lead 5 m (same-requirement walk)","tracking":"quantity","status":"active"}'::jsonb)`);
  const tech = asDb(3, `select inv_save_technology('${AE}', null, 'Same walk wall', 'recipe')`);
  asDb(3, `select inv_save_technology_components('${tech}', ${j([{ item_id: hdmi, qty: 6, alt_group: null, is_optional: false, note: null, sort_order: 10 }])})`);
  asDb(3, `select inv_set_technology_status('${tech}', 'complete')`);
  const opp = s1("select id from crm_opportunities where stage = 'won' limit 1");
  own(`update crm_opportunities set technologies = ${j([{ name: "Same walk wall", qty: 1 }])} where id = '${opp}'`);
  const h = asDb(5, `select proj_save_handover('${opp}', '{}'::jsonb)`);
  asDb(5, `select proj_submit_handover('${h}')`);
  asDb(3, `select proj_assign_handover_pm('${h}', '${U(4)}')`);
  project = asDb(4, `select proj_accept_handover('${h}')`);
  asDb(4, `select proj_dp_seed_scope('${project}')`);
  const row = s1(`select id from proj_dp_items where project_id = '${project}' and source_key = 'tech:same walk wall' and removed_at is null`);
  lineA = JSON.parse(asDb(4, `select proj_dp_save_line('${row}', null, ${j({ section: "hardware", description: "HDMI leads (hall)", qty: 6, inv_item_id: hdmi })})`)).id;
  asDb(4, `select proj_dp_save_line('${row}', null, ${j({ section: "hardware", description: "Spare HDMI leads", qty: 8, inv_item_id: hdmi })})`);
  const rel = JSON.parse(asDb(4, `select proj_dp_release('${project}')`));
  check(rel.linked === 0 && rel.ambiguous?.length === 2, "the release is ambiguous and links nothing: " + JSON.stringify(rel));
  eq(s1(`select string_agg(l.qty::int::text, ',' order by l.qty) from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${hdmi}' and l.status <> 'cancelled'`), "6,6,8", "the imported six plus each plan line as its own requirement: nothing discarded");
});

await step("Delivery (PM): the plan says two lines are ambiguous and offers Same requirement on the lines that can be paired; the dialog shows both lines and the result", async () => {
  await R.as("mgr", DESK, "dark"); await R.go(`/projects/${project}/delivery`);
  await R.expectText(/Same requirement/);
  await R.shot("b2same-delivery-desktop-dark");
  await R.page.getByRole("button", { name: /Same requirement/ }).first().click();
  const d = R.dialog(); await d.waitFor();
  const t = (await d.innerText()).replace(/\s+/g, " ");
  check(/HDMI lead/.test(t), "the dialog names the item: " + t.slice(0, 300));
  await sleep(700); await R.shot("b2same-dialog-desktop-dark");
  await R.page.keyboard.press("Escape");
});

await step("Same requirement, stale dialog (PM, desktop): the plan changes after the dialog was opened; confirming changes nothing and asks for a refresh", async () => {
  await R.as("mgr", DESK, "light"); await R.go(`/projects/${project}/delivery`);
  await R.page.getByRole("button", { name: /Same requirement/ }).first().click();
  const d = R.dialog(); await d.waitFor(); await sleep(500);
  const sel = d.locator("select, [role=radio], [role=combobox]").first();
  if (await sel.count()) { const tag = await sel.evaluate((e) => e.tagName); if (tag === "SELECT") await sel.selectOption({ index: 1 }); else await sel.click(); }
  console.log("   seen before the edit:", await d.locator('input[name="seen"]').first().inputValue());
  const seenNow = JSON.parse(await d.locator('input[name="seen"]').first().inputValue());   // the request line this dialog compares is the OTHER open line of 6; a second session edits its quantity
  const other = s1(`select l.id from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${hdmi}' and l.status <> 'cancelled' and l.id <> '${seenNow.link}' and l.qty = 6`);
  asDb(4, `select inv_update_request_line('${other}', 7, 'edited by a second session', null)`);
  const before = s1(`select string_agg(l.qty::int::text || ':' || l.status, ',' order by l.qty, l.status) from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${hdmi}'`);
  console.log("   seen at confirm:", await d.locator('input[name="seen"]').first().inputValue().catch(() => "(gone)"));
  await d.getByRole("button", { name: /Confirm|Declare|Save|Same requirement|Link/i }).last().click();
  await R.page.getByText(/changed after you opened/i).first().waitFor({ timeout: 20000 }).catch(() => undefined);
  const said = (await R.page.locator("body").innerText()).replace(/\s+/g, " ");
  await R.shot("b2same-stale-desktop-light");
  console.log("   dialogs open:", await R.page.locator("[role=dialog]").count(), "| alert text:", (await R.page.locator("[role=alert]").allInnerTexts()).join(" / ").slice(0, 300));
  check(/refresh|changed after you opened/i.test(said), "the page asks for a refresh: " + said.slice(0, 200));
  eq(s1(`select string_agg(l.qty::int::text || ':' || l.status, ',' order by l.qty, l.status) from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${hdmi}'`), before, "both lines unchanged by the refused confirmation");
  asDb(4, `select inv_update_request_line('${other}', 6, null, null)`);   // put the second session's edit back for the next step
});

await step("Same requirement (PM, phone, light): choosing the imported six for the first plan line cancels the duplicate request line (kept as history) and leaves 6 and 8", async () => {
  await R.as("mgr", PHONE, "light"); await R.go(`/projects/${project}/delivery`);
  const buttons = R.page.getByRole("button", { name: /Same requirement/ });
  const n = await buttons.count(); check(n >= 1, "the control is shown on the phone");
  await buttons.first().click(); const d = R.dialog(); await d.waitFor();
  await sleep(700); await R.shot("b2same-dialog-phone-light");
  const sel = d.locator("select, [role=radio], [role=combobox]").first();
  if (await sel.count()) { const tag = await sel.evaluate((e) => e.tagName); if (tag === "SELECT") await sel.selectOption({ index: 1 }); else await sel.click(); }
  await d.getByRole("button", { name: /Confirm|Declare|Save|Same requirement|Link/i }).last().click();
  await R.closedDialog(20000); await sleep(800);
  const after = s1(`select string_agg(l.qty::int::text, ',' order by l.qty) from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${hdmi}' and l.status <> 'cancelled'`);
  eq(after, "6,8", "the imported six and the spare eight stay; the duplicate six is cancelled");
  check(Number(s1(`select count(*) from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.status = 'cancelled'`)) === 1, "exactly one request line cancelled and kept");
  check(Number(s1(`select count(*) from inv_request_lines l join inv_requests r on r.id = l.request_id where r.project_id = '${project}' and l.item_id = '${hdmi}'`)) === 3, "nothing deleted");
  await R.shot("b2same-after-phone-light");
});
await R.stop();
process.exit(R.verdict("Batch 2 same requirement walkthrough"));
