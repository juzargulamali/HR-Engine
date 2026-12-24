// FM2 QA3 UI: ONE focused phone check (390px) of the activation context on the LOCAL STACK (production build, real local database, local sign-in stand-in). Fictional data only.
// Eight bilingual activations (two repeat a title in different zones) give 51 requirements; the two English "Final export" rows of two activations sit on either side of the page-50 boundary.
// Checks: every group header names its activation; the Owner and date dialog of a page-2 row names the activation and language; no horizontal overflow at 390px. Retina capture (SHOT_SCALE=2), downscaled to JPEG by the caller.
// Run: FLOW=fm-qa3-activation-flow.mjs with fm-job-folder-run.sh (same variables as fm-qa2-run.sh). HARNESS stand-ins: owner statements as SQL, the fictional project and its activations as SQL.
import fs from "node:fs";
import { chromium, newPage, login, BASE, sql } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/fm-qa3-evidence"; fs.mkdirSync(`${OUT}/screens`, { recursive: true });
const CO = "00000000-0000-4000-8000-0000000fa001";
const expect = (c, m) => { if (!c) throw new Error(m); };
const browser = await chromium.launch({ args: ["--no-sandbox", "--no-proxy-server"] });
const out = [];
try {
  sql(`insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO}', 'UAE', 'AED') on conflict do nothing;
    update file_integration_settings set microsoft_enabled = true where company_id = '${CO}';
    select public.file_protected_verification_set('${CO}'::uuid, 'tenant-local', 'site-local', 'drive-local', 'protected-root', 'local proof', null);
    update file_integration_settings set cloud_files_enabled = true where company_id = '${CO}';
    select fm2_settings_set('${CO}'::uuid, true);
    insert into file_pilot_participants (company_id, user_id) select '${CO}', id from auth.users where email in ('pm@pilot.local') on conflict do nothing;`);
  const pmId = sql(`select id from auth.users where email = 'pm@pilot.local'`);
  const P = sql(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'UAE-QA3-1', 'Fictional expo stand', 'internal', 'in_progress', '${pmId}', '${pmId}') returning id`).split("\n")[0];
  sql(`insert into proj_project_details (project_id, location, site_timezone, scope, technologies) values ('${P}', 'Fictional Hall', 'Asia/Dubai', null, '[]'::jsonb);
    insert into proj_project_members (project_id, user_id, role) values ('${P}', '${pmId}', 'pm');
    insert into file_pilot_scopes (scope_kind, scope_id, company_id) values ('project', '${P}', '${CO}') on conflict do nothing`);
  const defs = [["D001", "Entrance", "Welcome wall"], ["D002", "Atrium", "Welcome wall"], ["D003", "Entrance", "Floor display"], ["D004", "Stage", "Main screen"], ["D005", "Stage", "Side screen"], ["D006", "Hall A", "Ticket kiosk"], ["D007", "Hall B", "Ticket kiosk"], ["D008", "", "Power cabinet"]];
  for (const [key, zone, title] of defs) {
    const id = sql(`insert into proj_dp_items (project_id, item_key, zone, title, released_at, released_by) values ('${P}', '${key}', '${zone}', '${title}', now(), '${pmId}') returning id`).split("\n")[0];
    sql(`insert into proj_dp_lines (project_id, item_id, line_key, section, description) values ('${P}', '${id}', 'L${key}', 'content', 'render'); insert into proj_trk_item_langs (item_id, project_id, language, applicable) values ('${id}', '${P}', 'en', true), ('${id}', '${P}', 'ar', true)`);
  }
  const page = await newPage(browser, { width: 390, height: 844 }, "light"); await login(page, "pm@pilot.local");
  const docs = `${BASE}/projects/${P}/documents`;
  await page.goto(docs, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Add the standard list" }).click(); await page.getByTestId("fm2-seed-msg").waitFor({ timeout: 20000 });
  expect(Number(sql(`select count(*) from fm2_items where scope_id = '${P}'`)) === 51, "51 requirements expected");
  // HARNESS: date every item except the English Final export of D004 and D005, so those two are the last two (rank 50 and 51)
  const t = sql(`select string_agg(i.id::text, ',' order by i.id) from fm2_items i join proj_dp_items a on a.id = i.activation_item_id where i.scope_id = '${P}' and i.category = 'final_export' and i.language = 'en' and a.item_key in ('D004', 'D005')`).split(",");
  sql(`update fm2_items set due_date = crm_today_dubai() + 30 where scope_id = '${P}' and id not in ('${t[0]}', '${t[1]}')`);
  await page.goto(docs, { waitUntil: "networkidle" }); await page.getByTestId("fm2-show-more").click();
  await page.getByTestId(`fm2-item-${t[1]}`).waitFor({ timeout: 20000 });
  const headers = (await page.locator("[data-testid^=fm2-group-]").allInnerTexts()).filter((h) => h.startsWith("Activation:")); expect(headers.length === 8 && new Set(headers).size === 8, "headers: " + headers.join(" | "));
  expect(headers.every((h) => /^Activation: .+\(D00\d\)$/.test(h)), "a header lacks its reference: " + headers.join(" | "));
  const owner = (await page.getByTestId(`fm2-item-${t[1]}`).evaluate((e) => e.parentElement.parentElement.querySelector("[data-testid^=fm2-group-]").textContent));
  const ow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); expect(ow.sw <= ow.cw + 1, `list: horizontal overflow ${ow.sw} > ${ow.cw}`);
  await page.getByTestId(`fm2-item-${t[1]}`).evaluate((e) => { e.parentElement.previousElementSibling.scrollIntoView({ block: "start" }); window.scrollBy(0, -70); });   // the group header of the page-2 row at the top of the view
  await page.screenshot({ path: `${OUT}/screens/QA3-activation-list-phone.png`, fullPage: false });
  await page.getByTestId(`fm2-item-${t[1]}`).getByRole("button", { name: "Owner and date" }).click();
  const dlg = page.getByTestId("fm2-dialog-assign"); await dlg.waitFor(); const text = await dlg.evaluate((e) => e.closest("dialog").innerText);
  expect(/Final export, English, for .+\(D00[45]\)/.test(text), "dialog context: " + text.slice(0, 200));
  const od = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); expect(od.sw <= od.cw + 1, `dialog: horizontal overflow ${od.sw} > ${od.cw}`);
  await page.screenshot({ path: `${OUT}/screens/QA3-activation-dialog-phone.png`, fullPage: false });
  out.push(`PASS 8 headers, all distinct, each with its reference; the page-2 Final export (English) sits under "${owner}"; dialog: "${text.split("\n").slice(0, 3).join(" / ")}"; no horizontal overflow at ${od.cw}px (list and dialog)`);
} catch (e) { out.push(`FAIL ${e.message}`); }
await browser.close();
fs.writeFileSync(`${OUT}/qa3-result.txt`, out.join("\n")); console.log(out.join("\n")); process.exit(out[0]?.startsWith("PASS") ? 0 : 1);
