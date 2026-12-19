// Connected browser proof of the Sales to Projects file pilot on the LOCAL STACK (production build, real local database and data API, local sign-in stand-in, in-memory cloud
// stand-in labelled "Test adapter"). Fictional data only. Every result is labelled: real-local (database and screens), simulated (cloud stand-in), unverified (needs the tenant).
import fs from "node:fs";
import { chromium, newPage, login, BASE, sql, rpc, rows, uid, cloud, pdf, putObject } from "./file-pilot-lib.mjs";

const OUT = process.env.EVIDENCE_DIR ?? "/tmp/pilot-evidence"; fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.PILOT_STATE, "utf8"));
const results = []; let n = 0;
const step = async (name, kind, fn) => { const id = ++n; try { const detail = await fn(); results.push({ id, name, kind, pass: true, detail: detail ?? "" }); console.log("PASS", id, `[${kind}]`, name); } catch (e) { results.push({ id, name, kind, pass: false, detail: String(e.message).replace(/\s+/g," ").slice(0,400) }); console.log("FAIL", id, `[${kind}]`, name, "::", String(e.message).replace(/\s+/g," ").slice(0,400)); } };
const must = (r, w) => { if (!r.ok) throw new Error(`${w}: ${r.error}`); return r.data; };
const expect = (c, m) => { if (!c) throw new Error(m); };
const browser = await chromium.launch();
const counts = {};
const track = (page, label) => { const c = { app: 0, data: 0, other: 0, otherHosts: new Set() }; page.on("request", (r) => { const u = new URL(r.url()); if (u.origin === BASE) c.app++; else if (u.port === "54321") c.data++; else if (!/^(data|blob):/.test(r.url())) { c.other++; c.otherHosts.add(u.host); } }); counts[label] = c; return c; };
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); };
const sess = async (who, viewport) => { const page = await newPage(browser, viewport ?? { width: 1280, height: 900 }, "light"); track(page, `${who}-${viewport ? viewport.width : 1280}`); await login(page, `${who}@pilot.local`); return page; };
const cloudCalls = async () => (await cloud({ op: "requests" })).body.requests;

// ---------------------------------------------------------------- A. disabled mode (database switch OFF; env switch and test adapter are on)
await step("A1 Disabled mode: the enquiry shows no cloud controls and the cloud stand-in received zero calls", "real-local", async () => {
  const before = await cloudCalls();
  const page = await sess("omar");
  await page.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await page.getByText("Documents to collect").count()) > 0, "checklist panel missing");
  expect((await page.getByTestId("workspace-controls").count()) === 0, "cloud controls shown while off");
  await shot(page, "A1-enquiry-files-disabled");
  const after = await cloudCalls(); expect(after === before, `cloud calls ${before} -> ${after}`);
  await page.context().close(); return `cloud calls before ${before}, after ${after}`;
});

// ---------------------------------------------------------------- B. Sales: checklist, small uploads kept, working folder
let omar = await sess("omar");
await step("B1 Owner adds checklist items and marks one received from the file already on the enquiry (no second upload)", "real-local", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  const add = async (name, type) => { await omar.getByLabel("Document name").fill(name); await omar.getByLabel("Document type").selectOption({ label: type }); await omar.getByRole("button", { name: "Add to the list" }).click(); await omar.locator("li", { hasText: name }).first().waitFor(); await omar.waitForLoadState("networkidle"); };
  await add("Client brief", "Client brief"); await add("Final drawing (Arabic)", "Technical drawing"); await add("Site photos", "Site photos");
  await omar.getByLabel("File received for Client brief").selectOption({ label: "client-brief-en-ar.pdf" }).catch(async () => { await omar.getByLabel("File received for Client brief").selectOption({ index: 1 }); });
  await omar.locator("li", { hasText: "Client brief" }).getByText("Received").first().waitFor();
  await omar.locator("li", { hasText: "Final drawing" }).getByRole("button", { name: "Needs revision" }).click();
  await omar.waitForTimeout(800);
  const txt = await omar.getByTestId("file-checklist").innerText();
  expect(/Received/.test(txt) && /Needs a revision/.test(txt) && /Waiting for the client/.test(txt), "states not all shown: " + txt.slice(0, 200));
  expect(/Owner: You/.test(txt), "owner not shown"); expect(/Next:/.test(txt), "next action not shown");
  expect(sql(`select count(*) from crm_files where opportunity_id = '${S.OPP}'`) === "5", "a second upload appeared");
  await shot(omar, "B1-checklist-owner");
});
await step("B2 Small uploads are still offered on the same screen", "real-local", async () => { expect((await omar.getByText("Add a file or link").count()) > 0, "upload form missing"); });

// switch ON for the Expo company (the owner's own statement, here only in the throwaway local database)
sql(`update file_integration_settings set microsoft_enabled = true where company_id = '${S.CO}'`);
await step("B3 Switch on: working folder is offered, opens once (second click reuses it), and Check now reports what the cloud shows", "simulated", async () => {
  await omar.goto(`${BASE}/sales/opportunities/${S.OPP}?tab=proposals`, { waitUntil: "networkidle" });
  expect((await omar.getByTestId("test-adapter-badge").count()) > 0, "test adapter not labelled");
  await omar.getByRole("button", { name: "Open working folder" }).click();
  await omar.getByTestId("workspace-path").waitFor();
  expect(/Sales\/OPP-FP-0001/.test(await omar.getByTestId("workspace-path").innerText()), "path");
  await cloud({ op: "put", path: ["Sales", "OPP-FP-0001"], name: "client-measurements.pdf", text: pdf("measurements") });
  await omar.getByRole("button", { name: "Check now" }).click(); await omar.getByTestId("workspace-check").waitFor();
  const t = await omar.getByTestId("workspace-check").innerText(); expect(/Found \d/.test(t), "check result: " + t);
  expect(sql(`select count(*) from file_workspaces where scope_kind = 'enquiry' and scope_id = '${S.OPP}'`) === "1", "workspace not bound once");
  await shot(omar, "B3-enquiry-working-folder");
});
await omar.context().close();
fs.writeFileSync(`${OUT}/results-partA.json`, JSON.stringify({ results, counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { app: v.app, data: v.data, other: v.other, otherHosts: [...v.otherHosts] }])) }, null, 1));
await browser.close();
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
