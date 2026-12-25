// WALKTHROUGH: Batch 2 round 2 corrections in a real browser, as the real people (LOCAL STACK ONLY; fictional data; writes to the database it drives).
//   1. Country CEO / CTO appointments: the two global founders appoint and end a country CEO for ONE company; a non-founder is told only the CEO and CTO can; nothing signed-in can touch the global posts.
//   2. Equipment out with no return date shows under "No return date" on Today (technician, phone).
//   3. A project return received at ANOTHER warehouse: counted once there, the Dubai home is kept until a deliberate transfer.
//   4. A transfer is received in two steps (send 5, receive 2, "Everything still in transit arrived" takes the reviewed remainder of 3), never from a blank list.
//   Desktop and 390 px, both themes. NEEDS: seed/inventory.sh (RESEED=1 reseeds first).   Usage: RESEED=1 SHOTS_DIR=<dir> node os-shell-checks/batch2-round2-flow.mjs
import { makeRunner, maybeReseed, sql, asDb, asDbTry, sleep, movementHelpers } from "./inventory-flow-lib.mjs";

maybeReseed("inventory.sh");
const R = makeRunner("b2r2");
await R.start();
const { step, check, eq } = R;
const s1 = (q) => sql(q).split("\n")[0];
const AE = "00000000-0000-4000-8000-00000000a001";
const U = (n) => `00000000-0000-4000-8000-0000000000a${n}`;
const DXB = s1("select id from inv_locations where code = 'DXB'"), RUH = s1("select id from inv_locations where code = 'RUH'");
const PRJ = s1("select id from proj_projects where name = 'Showroom refresh'");
const LAP = s1("select id from inv_items where name = 'Laptop 14 inch'"), HDMI = s1("select id from inv_items where name = 'HDMI cable'");
const key = (p) => `${p}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const PHONE = { width: 390, height: 844 }, DESK = { width: 1366, height: 900 };
const H = movementHelpers(R);

// set-up through owner SQL and the real functions: the two verified global founders (the install binds them on a populated database; this local database was seeded empty)
sql(`update profiles set account_status = 'active'`);
sql(`insert into user_roles (user_id, role) select '${U(3)}', 'ceo' where not exists (select 1 from user_roles where user_id = '${U(3)}' and role = 'ceo' and company_id is null and country_code is null)`);
sql(`insert into user_roles (user_id, role) select '${U(8)}', 'cto' where not exists (select 1 from user_roles where user_id = '${U(8)}' and role = 'cto' and company_id is null and country_code is null)`);
sql(`insert into executive_founder_bindings (role, user_id) values ('ceo', '${U(3)}'), ('cto', '${U(8)}') on conflict do nothing`);
sql(`insert into inv_company_grants (user_id, company_id, capabilities, note) values ('${U(6)}', '${AE}', '{warehouse}', 'local seed: Riyadh operator') on conflict do nothing`);
asDb(3, `select inv_set_operator_locations('${AE}', '${U(6)}', array['${RUH}']::uuid[])`);

await step("Appointments: the CEO appoints a country CEO for ONE company through the page; it is listed; the appointee gains no global right", async () => {
  await R.as("ceo", DESK, "dark"); await R.go("/people-access/appointments");
  await R.expectText(/Country CEO and CTO appointments/); await R.expectText(/Current appointments/);
  const f = R.page.getByRole("form", { name: "Appoint a country CEO or CTO" });
  await f.getByLabel("Person").selectOption({ label: (await f.getByLabel("Person").locator("option").allInnerTexts()).find((t) => /worker/i.test(t)) });
  await f.getByLabel("Post").selectOption("ceo");
  await f.getByLabel("Company").selectOption({ label: (await f.getByLabel("Company").locator("option").allInnerTexts()).find((t) => /Local AE/.test(t)) });
  await f.getByRole("button", { name: "Appoint" }).click();
  await R.seen(/Appointed\. It is listed below/); await R.seen(/pol\.worker@e2e\.local, CEO of Enginious Local AE/);
  eq(s1(`select count(*) from user_roles where user_id = '${U(9)}' and role = 'ceo' and company_id = '${AE}' and revoked_at is null`), 1, "one scoped appointment");
  eq(asDb(9, "select is_global_founder()"), "f", "the appointee is not a global founder");
  await R.shot("b2r2-appointments-desktop-dark");
  await R.as("ceo", PHONE, "light"); await R.go("/people-access/appointments"); await R.expectText(/pol\.worker@e2e\.local, CEO of Enginious Local AE/);
  await R.shot("b2r2-appointments-phone-light");
});
await step("Appointments: a person who is not a global founder is told who can; the global CTO post cannot be revoked or replaced by any signed-in person", async () => {
  await R.as("admin", DESK, "light"); await R.go("/people-access/appointments");
  await R.expectText(/Only the CEO and CTO can appoint or end a country CEO or CTO/); await R.expectNoText(/Select a company/);
  await R.shot("b2r2-appointments-denied");
  const before = s1("select count(*) from user_roles where role = 'cto' and company_id is null and revoked_at is null"), ceoBefore = s1("select count(*) from user_roles where role = 'ceo' and company_id is null and revoked_at is null");
  for (const who of [3, 6]) {
    asDbTry(who, `update user_roles set revoked_at = now() where role = 'cto' and company_id is null`);
    asDbTry(who, `insert into user_roles (user_id, role) values ('${U(5)}', 'cto')`);
    asDbTry(who, `delete from user_roles where role = 'ceo' and company_id is null`);
  }
  eq(s1("select count(*) from user_roles where role = 'cto' and company_id is null and revoked_at is null"), before, "the global CTO grant is unchanged");
  eq(s1("select count(*) from user_roles where role = 'ceo' and company_id is null and revoked_at is null"), ceoBefore, "the global CEO grants are unchanged");
  eq(s1("select count(*) from executive_founder_bindings"), 2, "both posts stay bound");
});
await step("Appointments (closeout): a System Administrator who is not a founder cannot give, change, end or delete a country CEO; the role form does not offer CEO or CTO and the appointment shows no revoke button", async () => {
  const grant = s1(`select id from user_roles where user_id = '${U(9)}' and role = 'ceo' and company_id = '${AE}' and revoked_at is null`);
  check(!!grant, "the appointment made in the previous step exists");
  const before = s1(`select count(*) from user_roles where role in ('ceo','cto') and revoked_at is null`);
  const tries = [
    asDbTry(6, `select revoke_role_grant('${grant}')`),
    asDbTry(6, `update user_roles set revoked_at = now() where id = '${grant}'`),
    asDbTry(6, `update user_roles set company_id = null where id = '${grant}'`),
    asDbTry(6, `delete from user_roles where id = '${grant}'`),
    asDbTry(6, `insert into user_roles (user_id, role, company_id) values ('${U(5)}', 'cto', '${AE}')`),
  ];
  console.log("   administrator attempts:", tries.map((x) => (x.ok ? "no error (nothing changed, proved below)" : "refused: " + x.out.replace(/\s+/g, " ").slice(0, 90))).join(" | "));
  eq(s1(`select count(*) from user_roles where role in ('ceo','cto') and revoked_at is null`), before, "no CEO or CTO grant changed");
  eq(s1(`select count(*) from user_roles where id = '${grant}' and revoked_at is null and company_id = '${AE}'`), 1, "the appointment is untouched");
  await R.as("admin", DESK, "light"); await R.go(`/people-access?person=u:${U(9)}&tab=roles`);
  const body = (await R.page.locator("body").innerText()).replace(/\s+/g, " ");
  check(!/Revoke/.test(body.slice(body.indexOf("CEO"), body.indexOf("CEO") + 300)) || /Set by the CEO or CTO/.test(body), "the appointment shows 'Set by the CEO or CTO', not a revoke button");
  const opts = await R.page.locator("form select option").allInnerTexts();
  check(!opts.some((o) => /^(CEO|CTO)$/i.test(o.trim())), "the role form offers neither CEO nor CTO: " + opts.slice(0, 12).join(", "));
  await R.shot("b2r2-admin-roles-no-ceo");
});
await step("Appointments: the CEO ends the appointment (confirmation first); the list is empty again; history is kept", async () => {
  await R.as("ceo", DESK, "dark"); await R.go("/people-access/appointments");
  R.page.once("dialog", (d) => d.accept());
  await R.page.getByRole("button", { name: /End appointment: pol\.worker@e2e\.local/ }).click();
  await R.gone(/pol\.worker@e2e\.local, CEO of/);
  eq(s1(`select count(*) from user_roles where user_id = '${U(9)}' and role = 'ceo' and company_id = '${AE}' and revoked_at is null`), 0, "ended");
  eq(s1(`select count(*) from user_roles where user_id = '${U(9)}' and role = 'ceo' and company_id = '${AE}'`), 1, "the row stays as history");
});

let UNIT = "", UCODE = "";
await step("Today: equipment out with NO return date is listed under No return date for the technician (phone), not hidden", async () => {
  const L2 = s1(`select id from inv_units where item_id = '${LAP}' and location_id = '${DXB}' order by code desc limit 1`);
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${PRJ}', '${key("nodate")}', '[{"item_id": "${LAP}", "unit_id": "${L2}"}]'::jsonb, null, now() + interval '5 days')`);
  sql(`update inv_units set expected_return_at = null where id = '${L2}'`);   // a legacy row recorded before dates were required
  await R.as("hr1", PHONE, "dark"); await R.go("/inventory");
  await R.seen(/No return date/); await R.expectText(/Showroom refresh/);
  const t = await R.mainText(); check(!/late|overdue/i.test(t.split("No return date")[1]?.slice(0, 200) ?? ""), "an undated line is not shown as late");
  await R.shot("b2r2-today-no-return-date-phone-dark");
  await R.as("hr1", DESK, "light"); await R.go("/inventory"); await R.seen(/No return date/); await R.shot("b2r2-today-no-return-date-desktop-light");
  asDb(1, `select inv_return_from_project('${AE}', '${DXB}', '${PRJ}', '${key("undated-back")}', '[{"unit_id": "${L2}", "condition": "good"}]'::jsonb)`);
});

await step("Cross-warehouse return: a Riyadh operator receives a Dubai project return; it is counted once at Riyadh; its Dubai home is kept", async () => {
  UNIT = s1(`select id from inv_units where item_id = '${LAP}' and location_id = '${DXB}' order by code limit 1`);
  UCODE = s1(`select code from inv_units where id = '${UNIT}'`);
  asDb(1, `select inv_dispatch_to_project('${AE}', '${DXB}', '${PRJ}', '${key("send")}', '[{"item_id": "${LAP}", "unit_id": "${UNIT}"}]'::jsonb, null, now() + interval '5 days')`);
  eq(s1(`select custody_kind from inv_units where id = '${UNIT}'`), "project", "out on the project");
  asDb(6, `select inv_return_from_project('${AE}', '${RUH}', '${PRJ}', '${key("back")}', '[{"unit_id": "${UNIT}", "condition": "good"}]'::jsonb)`);
  eq(s1(`select custody_kind || '/' || (location_id = '${RUH}') || '/' || (home_location_id = '${DXB}') from inv_units where id = '${UNIT}'`), "warehouse/true/true", "at Riyadh, Dubai home recorded");
  eq(s1(`select count(*) from inv_units where id = '${UNIT}' and location_id is not null`), 1, "one unit, one place");
  await R.as("admin", DESK, "dark"); await R.go(`/inventory/stock?location=${RUH}&q=Laptop`);
  await R.expectText(/Laptop 14 inch/); await R.shot("b2r2-cross-warehouse-riyadh-desktop-dark");
  await R.go(`/inventory/stock?location=${DXB}&q=Laptop`); await R.shot("b2r2-cross-warehouse-dubai-desktop-dark");
  const home = asDbTry(1, `select inv_adjust_stock('${AE}', '${DXB}', '${key("steal")}', 'missing', '[{"unit_id": "${UNIT}"}]'::jsonb, 'x')`);
  check(!home.ok, "Dubai's operator cannot write off a unit that sits at Riyadh");
});

await step("Transfer: send 5, receive 2, then Everything still in transit arrived takes the reviewed remainder of 3 (once); a blank list moves nothing", async () => {
  const recvBefore = Number(s1("select count(*) from inv_movements where kind = 'transfer_receive'"));
  const tr = asDb(1, `select (inv_transfer_dispatch('${AE}', '${DXB}', '${RUH}', '${key("tsend")}', '[{"item_id": "${HDMI}", "qty": 5}]'::jsonb))->>'transfer_id'`);
  check(tr.length > 10, "a transfer id");
  const blank = asDbTry(6, `select inv_transfer_receive('${AE}', '${tr}', '${key("blank")}', null)`); check(!blank.ok && /Say what arrived/.test(blank.out), "a blank receipt is refused: " + blank.out.slice(0, 120));
  const blank2 = asDbTry(6, `select inv_transfer_receive('${AE}', '${tr}', '${key("blank2")}', '[]'::jsonb)`); check(!blank2.ok, "an empty list is refused");
  eq(s1(`select status from inv_transfers where id = '${tr}'`), "in_transit", "nothing moved");
  asDb(6, `select inv_transfer_receive('${AE}', '${tr}', '${key("two")}', '[{"item_id": "${HDMI}", "qty": 2}]'::jsonb)`);
  eq(s1(`select coalesce(sum(qty), 0) from inv_balances where transfer_id = '${tr}' and holder_kind = 'transit'`), 3, "three still on the way");
  await R.as("admin", DESK, "dark"); await R.go("/inventory/stock?action=transfer&mode=receive");
  const mv = H.mv(); await mv.getByLabel("Which transfer arrived?").selectOption({ index: 1 });
  await mv.getByRole("radio", { name: /Everything still in transit arrived/ }).check();
  await R.shot("b2r2-transfer-remainder-desktop-dark");
  await H.review();
  const t = await H.text(); check(/HDMI cable/.test(t) && /3/.test(t), "the review lists the remaining 3 cables: " + t.slice(0, 300));
  await mv.getByRole("button", { name: /^Confirm/ }).click(); await mv.getByText("Recorded").first().waitFor({ timeout: 20000 });
  await sleep(500);
  eq(s1(`select status from inv_transfers where id = '${tr}'`), "received", "received");
  eq(s1(`select coalesce(sum(qty), 0) from inv_balances where item_id = '${HDMI}' and location_id = '${RUH}' and holder_kind = 'warehouse'`), 5, "all five at Riyadh, counted once");
  eq(s1("select count(*) from inv_movements where kind = 'transfer_receive'"), recvBefore + 2, "exactly two receive movements (2, then the remainder 3)");
});
await R.stop();
process.exit(R.verdict("Batch 2 round 2 walkthrough"));
