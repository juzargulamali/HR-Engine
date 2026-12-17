// R1: My Day. (A) the approval rows of a pending Leave request and a pending Recovery Leave request open /approvals#request-<id> with that exact row in view (1366x900 and 390x844);
// no decision is ever submitted. (B) one company's Operations overview fails while the other works: My Day names the failed company, keeps the working company's items, and a healthy empty result shows no warning.
// LOCAL STACK ONLY (README.md). Needs the base local stack (any seed with mgr@ = Max, emp@ = Eve of the same company; the Tracker or My Day seed both do). Writes fixtures as the database owner and REMOVES them in a finally block:
//   leave request + approval, attendance record + recovery request + approval, a flagged enquiry with a Sales answer, the Operations capability of mgr@ in both companies, and the ops_overview() wrapper used to induce a failure for ONE company.
// BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/shots node os-shell-checks/r1-myday-flow.mjs
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium, newPage, login, BASE, psql } from "./lib.mjs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/r1-myday-shots"; mkdirSync(SHOTS, { recursive: true });
const DB = process.env.LOCAL_DB_NAME ?? "hr_local_stack";
const run = (sql) => execSync(`psql -h 127.0.0.1 -U postgres -d ${DB} -v ON_ERROR_STOP=1 -Atq`, { env: { ...process.env, PGPASSWORD: "postgres" }, input: sql }).toString().trim().split("\n").pop();
const U = (n) => `00000000-0000-4000-8000-0000000000a${n}`; const E = (n) => `00000000-0000-4000-8000-0000000000e${n}`;
const AE = "00000000-0000-4000-8000-00000000a001", PL = "00000000-0000-4000-8000-00000000a002";
const nameOf = (id) => psql(`select legal_name from companies where id='${id}'`);
const browser = await chromium.launch(); let fails = 0, passes = 0, page;
const ok = (c, m) => { if (!c) throw new Error(m); };
const step = async (name, fn) => { try { await fn(); passes++; console.log("PASS", name); } catch (e) { fails++; console.log("FAIL", name, "::", String(e.message).split("\n")[0]); await page?.screenshot({ path: `${SHOTS}/r1-myday-fail-${name.replace(/\W+/g, "_").slice(0, 40)}.png`, fullPage: true }).catch(() => {}); } };
const info = (s) => console.log("INFO", s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const as = async (email, vp, theme = "dark") => { if (page) await page.context().close(); page = await newPage(browser, vp, theme); await login(page, email); };
const DESK = { width: 1366, height: 900 }, PHONE = { width: 390, height: 844 };

const saved = {
  grants: psql(`select string_agg(id||'|'||company_id||'|'||array_to_string(capabilities,','), ';') from proj_company_grants where user_id='${U(4)}'`),
};
let fx = { leave: null, rec: null, att: null, opp: null, grantPL: null };
const opsFnFull = psql(`select pg_get_functiondef('ops_overview(uuid)'::regprocedure)`);
const q1 = (s) => run(`begin; set local session_replication_role = replica; ${s}; commit;`);
try {
  // ---- fixtures (owner role; triggers off only for the two inserts the real functions refuse on this policy-less local database, as my-day-coordination.mjs does) ----
  fx.leave = q1(`with r as (insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, reason, status, submitted_at) values ('${E(5)}', 'annual', current_date + 40, current_date + 41, 2, 'Fictional R1 leave', 'pending_approval', now()) returning id) select id from r`);
  psql(`insert into approvals (entity_type, entity_id, step_order, approver_id) values ('leave_request', '${fx.leave}', 1, '${U(4)}')`);
  fx.att = q1(`insert into attendance_records (employee_id, work_date, status, source) values ('${E(5)}', current_date - 25, 'present', 'manual') returning id`);
  fx.rec = q1(`insert into recovery_credit_requests (employee_id, attendance_record_id, work_date, event_type, proposed_days, status, created_by, applicant_route) values ('${E(5)}', '${fx.att}', current_date - 25, 'standard', 1, 'pending_approval', '${U(5)}', 'employee_lead_then_hr') returning id`);
  psql(`insert into approvals (entity_type, entity_id, step_order, approver_id) values ('recovery_credit', '${fx.rec}', 1, '${U(4)}')`);
  info(`fixtures: leave=${fx.leave} recovery_request=${fx.rec} attendance=${fx.att}; decider mgr@ (${U(4)})`);

  // ============================ A. approval deep links ============================
  const inView = async (loc, vp) => { const b = await loc.boundingBox(); if (!b) return { visible: false }; const hit = await loc.evaluate((el) => { const r = el.getBoundingClientRect(); const pts = [[r.left + r.width / 2, Math.max(r.top, 0) + 3], [r.left + r.width / 2, Math.min(r.bottom, innerHeight) - 3]]; const hdr = [...document.querySelectorAll("header")].map((h) => h.getBoundingClientRect()).filter((x) => x.height > 0).map((x) => Math.round(x.bottom)); return { topTargetInRow: el.contains(document.elementFromPoint(pts[0][0], pts[0][1])), bottomTargetInRow: el.contains(document.elementFromPoint(pts[1][0], pts[1][1])), rawTop: Math.round(r.top * 10) / 10, headerBottoms: hdr }; }); b.hit = hit; return { visible: b.width > 0 && b.height > 0, full: b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= vp.width + 0.5 && b.y + b.height <= vp.height + 0.5 && hit.topTargetInRow && hit.bottomTargetInRow, hit, partial: b.y < vp.height && b.y + b.height > 0, box: `x=${Math.round(b.x)} y=${Math.round(b.y)} w=${Math.round(b.width)} h=${Math.round(b.height)}` }; };
  for (const [vpName, vp] of [["1366x900", DESK], ["390x844", PHONE]]) for (const theme of ["dark", "light"]) {
    await step(`(A) ${vpName} ${theme}: My Day approval rows open #request-<id> with the exact row in the viewport`, async () => {
      await as("mgr@e2e.local", vp, theme); const problems = [];
      for (const [kind, id, title] of [["leave", fx.leave, /Leave request/], ["recovery", fx.rec, /Recovery Leave request/]]) {
        await page.goto(`${BASE}/`, { waitUntil: "networkidle" }); await sleep(400);
        const list = page.getByRole("list", { name: "Items that need your attention" });
        const row = list.locator(`a[href="/approvals#request-${id}"]`);
        ok((await row.count()) === 1, `${kind}: exactly one My Day row links to /approvals#request-${id} (found ${await row.count()}); rows: ${(await list.innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
        await row.scrollIntoViewIfNeeded(); await row.click();
        await page.waitForURL((u) => u.pathname === "/approvals" && u.hash === `#request-${id}`, { timeout: 15000 });
        await page.waitForLoadState("networkidle"); await sleep(900);
        const target = page.locator(`#request-${id}`); ok((await target.count()) === 1, `${kind}: the request row exists on /approvals`);
        const v = await inView(target, vp); info(`${vpName} ${theme} ${kind}: ${JSON.stringify(v)}; scrollY=${await page.evaluate(() => Math.round(scrollY))}`);
        await page.screenshot({ path: `${SHOTS}/r1-approval-landing-${kind}-${vpName}-${theme}.png` });
        if (!v.visible || !v.full) problems.push(`${kind}: row ${v.visible ? "not fully visible" : "has no box"} (${v.box}; top point inside row: ${v.hit?.topTargetInRow}; sticky header bottom=${v.hit?.headerBottoms}; rawTop=${v.hit?.rawTop})`);
        const text = (await target.innerText()).replace(/\s+/g, " "); info(`${kind} row text: ${text.slice(0, 120)}`);
      }
      ok(problems.length === 0, problems.join(" || "));
    });
  }

  // ============================ B. one failed Operations company ============================
  // mgr@ becomes Operations Manager of BOTH companies (capability 'operations'), the way an owner grants it. Restored in finally.
  psql(`update proj_company_grants set capabilities = array(select distinct unnest(capabilities || '{operations}'::text[])) where user_id='${U(4)}' and company_id='${AE}' and revoked_at is null`);
  fx.grantPL = q1(`insert into proj_company_grants (user_id, company_id, capabilities, note) values ('${U(4)}', '${PL}', '{operations}', 'R1 local fixture') returning id`);
  const warnings = async () => (await page.locator("main").innerText()).replace(/\s+/g, " ");
  const loadDay = async (vp = DESK, theme = "dark") => { await as("mgr@e2e.local", vp, theme); await page.goto(`${BASE}/`, { waitUntil: "networkidle" }); await sleep(600); return warnings(); };
  const bad = (t) => t.match(/[^.]*could not be loaded[^.]*\./gi) ?? [];

  await step("(B) healthy, two companies, nothing waiting: no warning anywhere on My Day", async () => {
    const t = await loadDay(); const w = bad(t); info(`healthy-empty warnings: ${JSON.stringify(w)}`);
    ok(/Operations/.test(t), "the Operations card shows for a two-company manager");
    ok(!w.some((x) => /Operations/i.test(x)), `no Operations warning: ${w.join(" | ")}`);
    ok(w.length === 0, `no 'could not be loaded' text at all: ${w.join(" | ")}`);
    await page.screenshot({ path: `${SHOTS}/r1-myday-healthy-empty-1366x900-dark.png` });
  });

  fx.opp = q1(`insert into crm_opportunities (company_id, reference, title, source, owner_id, created_by, stage, currency, ops_flagged_at, ops_flagged_by, client_org_id) values ('${AE}', 'OPP-R1-0001', 'Fictional R1 enquiry (Sales answered)', (select source from crm_opportunities limit 1), '${U(5)}', '${U(5)}', 'new', 'AED', now(), '${U(5)}', (select client_org_id from crm_opportunities where client_org_id is not null limit 1)) returning id`);
  psql(`insert into ops_enquiry_planning (opportunity_id, company_id, question, question_by, question_at, answer, answered_by, answered_at, updated_by) values ('${fx.opp}', '${AE}', 'Fictional: is the hall free?', '${U(4)}', now() - interval '2 days', 'Fictional: yes, free', '${U(5)}', now() - interval '1 day', '${U(5)}')`);
  const failFn = opsFnFull.replace("declare v jsonb;\nbegin\n", `declare v jsonb;\nbegin\n  if p_company_id = '${PL}' then raise exception 'induced local failure (R1 check)' using errcode = 'XX000'; end if;\n`);
  ok(failFn !== opsFnFull, "failure wrapper built");

  await step("(B) healthy, two companies, one Sales answer waiting: item shown, no warning", async () => {
    const t = await loadDay(); const w = bad(t); info(`healthy+item warnings: ${JSON.stringify(w)}`);
    ok(/Fictional R1 enquiry/.test(t) && /Sales answered the Operations question/.test(t), "the Operations item is on Needs me");
    ok(!w.some((x) => /Operations/i.test(x)), `no Operations warning: ${w.join(" | ")}`);
  });

  run(failFn); // INDUCE: ops_overview(uuid) raises XX000 for the second company only (the first company still calls ops_overview_base as before)
  info(`induced: ops_overview('${PL}') now raises XX000 'induced local failure'; ops_overview('${AE}') unchanged; ops_upcoming_work unchanged. Failed company = "${nameOf(PL)}", working = "${nameOf(AE)}"`);
  for (const [vpName, vp] of [["1366x900", DESK], ["390x844", PHONE]]) for (const theme of ["dark", "light"]) {
    await step(`(B) failure ${vpName} ${theme}: the failed company is named, the working company's item stays`, async () => {
      const t = await loadDay(vp, theme); const w = bad(t); info(`${vpName} ${theme} warnings: ${JSON.stringify(w)}`);
      ok(w.some((x) => x.includes(nameOf(PL))), `the failed company "${nameOf(PL)}" is named in a notice`);
      ok(!w.some((x) => x.includes(nameOf(AE))), "the working company is not named as failed");
      ok(/Fictional R1 enquiry/.test(t), "the working company's Sales-answer item is still listed");
      ok(!/Operations could not be loaded right now/.test(t), "not the whole-Operations failure text");
      await page.screenshot({ path: `${SHOTS}/r1-myday-failure-notice-${vpName}-${theme}.png`, fullPage: false });
      const n = page.getByText(new RegExp(`Operations for .*${nameOf(PL)}.*could not be loaded`)).first();
      if (await n.count()) { await n.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${SHOTS}/r1-myday-failure-notice-card-${vpName}-${theme}.png` }); }
    });
  }
} finally {
  try { run(opsFnFull); } catch (e) { console.log("RESTORE ops_overview FAILED", e.message); }
  const tryq = (s) => { try { psql(s); } catch (e) { console.log("RESTORE step failed:", s.slice(0, 60), e.message.split("\n")[0]); } };
  if (fx.opp) { tryq(`delete from ops_enquiry_planning where opportunity_id='${fx.opp}'`); tryq(`delete from crm_opportunities where id='${fx.opp}'`); }
  if (fx.grantPL) tryq(`delete from proj_company_grants where id='${fx.grantPL}'`);
  tryq(`update proj_company_grants set capabilities = array_remove(capabilities, 'operations') where user_id='${U(4)}' and company_id='${AE}' and 'operations' <> all('{}'::text[]) and not (capabilities @> '{founder}')`);
  if (fx.rec) { tryq(`delete from approvals where entity_id='${fx.rec}'`); tryq(`delete from recovery_credit_requests where id='${fx.rec}'`); }
  if (fx.att) tryq(`delete from attendance_records where id='${fx.att}'`);
  if (fx.leave) { tryq(`delete from approvals where entity_id='${fx.leave}'`); tryq(`delete from leave_requests where id='${fx.leave}'`); }
  console.log(`RESTORED: grants now ${psql(`select string_agg(company_id||'|'||array_to_string(capabilities,','), ';') from proj_company_grants where user_id='${U(4)}'`)} (was ${saved.grants}); ops_overview restored: ${psql("select pg_get_functiondef('ops_overview(uuid)'::regprocedure) like '%induced%'") === 'f'}; leftover fixtures: ${psql(`select (select count(*) from leave_requests where reason='Fictional R1 leave') + (select count(*) from crm_opportunities where reference='OPP-R1-0001') + (select count(*) from recovery_credit_requests where created_by='${U(5)}' and work_date = current_date - 25)`)}`);
  await browser.close();
}
console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
