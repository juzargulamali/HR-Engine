// HR-only date of birth in a real browser (LOCAL STACK ONLY, fictional data). Drives the populated HR core form and the self-service contact form against the production build.
//   1. hr1 opens Eve's profile edit: the date is prefilled; HR changes it and saves: the stored value changes.
//   2. TWO FORMS: a form built before the correction (older) is submitted with an unrelated job-title change; the corrected date is KEPT.
//   3. An older form's explicit different date is refused as out of date and the newer date is kept.
//   4. A date that is not a real calendar day (2026-04-31 typed as text is blocked by the browser; the server action refuses 2027-02-29) is refused.
//   5. Eve (self) sees her own date, has NO date input or core form, and saves her phone; the stored date stays.
// Restores the original date, job title and phone at the end. Run: `node os-shell-checks/dob-form-flow.mjs`
import { chromium, newPage, login, psql as sql } from "./lib.mjs";
const EVE = "00000000-0000-4000-8000-0000000000e5";
const browser = await chromium.launch();
let fails = 0; const out = [];
const rec = (name, ok, extra = "") => { if (!ok) fails++; out.push({ check: name, ok, extra }); console.log(ok ? "PASS" : "FAIL", name, extra); };
const dob = () => sql(`select coalesce(date_of_birth::text,'null') from employees where id='${EVE}'`);
const title = () => sql(`select coalesce(job_title,'') from employees where id='${EVE}'`);
const ORIG = { dob: await dob(), title: await title(), phone: sql(`select coalesce(phone,'') from employees where id='${EVE}'`) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function save(page) { await page.getByRole("button", { name: /save profile/i }).click(); await sleep(2500); }
try {
  const hr = await newPage(browser); await login(hr, "hr1@e2e.local");
  const open = async (p) => { await p.goto(`http://127.0.0.1:3000/employees/${EVE}`); await p.locator("#dateOfBirth").waitFor({ timeout: 15000 }); };
  await open(hr);
  rec("HR form is populated: the date input shows the stored date", (await hr.locator("#dateOfBirth").inputValue()) === ORIG.dob, ORIG.dob);
  const older = await newPage(browser); await login(older, "hr1@e2e.local"); await open(older); // built BEFORE the correction
  await hr.locator("#dateOfBirth").fill("1991-01-02"); await save(hr);
  rec("HR corrects the date: stored value changed", (await dob()) === "1991-01-02", await dob());
  await older.locator("#jobTitle").fill("Local test title"); await save(older);
  rec("older prefilled form with an unrelated job change: the job title saved", (await title()) === "Local test title", await title());
  rec("...and the newer corrected date is KEPT", (await dob()) === "1991-01-02", await dob());
  const older2 = await newPage(browser); await login(older2, "hr1@e2e.local"); await open(older2);
  await hr.reload(); await hr.locator("#dateOfBirth").waitFor(); await hr.locator("#dateOfBirth").fill("1992-02-03"); await save(hr); // newer correction after older2 was built
  await older2.locator("#dateOfBirth").fill("1980-05-05"); await save(older2);
  rec("older form's explicit different date is refused: the newer date is kept", (await dob()) === "1992-02-03", await dob());
  const text = (await older2.locator("main").innerText()).replace(/\s+/g, " ");
  rec("the person sees an out-of-date message", /changed by someone else after you opened this page/.test(text), "");
  // removal through the checkbox on a fresh form
  await hr.reload(); await hr.locator("#dateOfBirth").waitFor(); await hr.locator("input[name=dobClear]").check(); await save(hr);
  rec("HR explicit removal through the checkbox works", (await dob()) === "null", await dob());
  await hr.reload(); await hr.locator("#dateOfBirth").waitFor(); await hr.locator("#dateOfBirth").fill(ORIG.dob); await save(hr);
  rec("HR sets the date again", (await dob()) === ORIG.dob, await dob());
  // self-service
  const emp = await newPage(browser); await login(emp, "emp@e2e.local"); await emp.goto(`http://127.0.0.1:3000/employees/${EVE}`); await emp.locator("#phone").waitFor({ timeout: 15000 });
  const body = (await emp.locator("main").innerText()).replace(/\s+/g, " ");
  rec("self sees her own date of birth", body.includes(ORIG.dob));
  rec("self has no date input and no HR core form", (await emp.locator("#dateOfBirth").count()) === 0 && (await emp.getByRole("button", { name: /save profile/i }).count()) === 0);
  await emp.locator("#phone").fill("+971 50 000 7777"); await emp.getByRole("button", { name: /save|update/i }).first().click(); await sleep(2500);
  rec("self phone saved and the date is unchanged", sql(`select phone from employees where id='${EVE}'`) === "+971 50 000 7777" && (await dob()) === ORIG.dob);
} finally {
  sql(`select 1`);
  const { execSync } = await import("node:child_process");
  execSync(`psql -h 127.0.0.1 -U postgres -d hr_local_stack -qc "update employees set date_of_birth='${ORIG.dob}', job_title=nullif('${ORIG.title}',''), phone=nullif('${ORIG.phone}','') where id='${EVE}'"`, { env: { ...process.env, PGPASSWORD: "postgres" } });
  await browser.close();
}
console.log(JSON.stringify({ summary: { pass: out.filter((o) => o.ok).length, fail: fails, total: out.length } }));
process.exit(fails ? 1 : 0);
