// R1: the released Tracker line edit form prefills the linked task's CURRENT owner and dates (set from Work), a notes-only save leaves them alone and raises no proposal,
// a deliberate owner change raises exactly one proposal, and picking the stale plan owner back is refused in words. Real clicks, stored-state read-backs, reload. LOCAL STACK ONLY (README.md).
// Needs a released activation: reseed, run seed/project-tracker-2a2b.sh, then `node os-shell-checks/project-tracker-2a2b-flow.mjs` (it releases the Promo / Launch video lines and their tasks).
// BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/shots node os-shell-checks/r1-tracker-prefill-flow.mjs   Every fixture change is restored in a finally block.
import { chromium, newPage, login, BASE, psql as sql, choose, optionTexts } from "./lib.mjs";
import { mkdirSync } from "node:fs";
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/r1-tracker-prefill-shots"; mkdirSync(SHOTS, { recursive: true });
const U = (n) => `00000000-0000-4000-8000-0000000000a${n}`;
const P = sql("select id from proj_projects where name='Fictional Screens Activation' order by created_at desc limit 1");
const LINE = "Promo video (English)";
const L = sql(`select l.id from proj_dp_lines l join proj_dp_items i on i.id=l.item_id where i.project_id='${P}' and l.description='${LINE}' and l.task_id is not null`);
if (!P || !L) throw new Error("no released 'Promo video (English)' line with a task: run seed/project-tracker-2a2b.sh and project-tracker-2a2b-flow.mjs first");
const T = sql(`select task_id from proj_dp_lines where id='${L}'`);
const row = (q) => sql(q);
const tk = () => row(`select assignee_id||'|'||coalesce(due_date::text,'')||'|'||coalesce(start_date::text,'')||'|'||version from proj_tasks where id='${T}'`);
const proposed = () => Number(row(`select count(*) from proj_dp_changes where project_id='${P}' and status='proposed'`));
const allChanges = () => Number(row(`select count(*) from proj_dp_changes where project_id='${P}'`));
const tasksOfLine = () => Number(row(`select count(*) from proj_tasks where project_id='${P}' and title like '%${LINE}%'`));
const tasksAll = () => Number(row(`select count(*) from proj_tasks where project_id='${P}'`));
const planOf = () => row(`select assignee_id||'|'||coalesce(needed_by::text,'')||'|'||coalesce(start_date::text,'')||'|'||coalesce(notes,'') from proj_dp_lines where id='${L}'`);
const orig = { task: row(`select assignee_id||'|'||coalesce(due_date::text,'')||'|'||coalesce(start_date::text,'') from proj_tasks where id='${T}'`).split("|"), notes: row(`select coalesce(notes,'') from proj_dp_lines where id='${L}'`) };
const origPlan = planOf();
const changesBefore = new Set(row(`select id from proj_dp_changes where project_id='${P}'`).split("\n").filter(Boolean));
const browser = await chromium.launch();
let page; let fails = 0, passes = 0; const notes = [];
const ok = (c, m) => { if (!c) throw new Error(m); };
const step = async (name, fn) => { try { await fn(); passes++; console.log("PASS", name); } catch (e) { fails++; console.log("FAIL", name, "::", String(e.message).split("\n")[0]); await page?.screenshot({ path: `${SHOTS}/r1-tracker-fail-${name.replace(/\W+/g, "_").slice(0, 40)}.png`, fullPage: true }).catch(() => {}); } };
const as = async (email, vp = { width: 1366, height: 900 }, theme = "dark") => { if (page) await page.context().close(); page = await newPage(browser, vp, theme); await login(page, email); };
const dlg = () => page.locator("dialog[open]");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const info = (s) => { notes.push(s); console.log("INFO", s); };
const openEdit = async () => { await page.goto(`${BASE}/projects/${P}/delivery`, { waitUntil: "networkidle" }); await page.getByText(new RegExp(`L\\d+ ${LINE.replace(/[()]/g, "\\$&")}`)).first().locator("xpath=ancestor::*[.//button[normalize-space()='Edit']][1]").getByRole("button", { name: "Edit", exact: true }).first().click(); await dlg().waitFor(); };
const formVals = () => dlg().evaluate((d) => { const f = d.querySelector("form"); const g = (n) => f.querySelector(`[name=${n}]`)?.value ?? null; return { assigneeId: g("assigneeId"), neededBy: g("neededBy"), startDate: g("startDate"), notes: g("notes"), initialAssigneeId: g("initialAssigneeId"), planAssigneeId: g("planAssigneeId") }; });
const saveForm = async () => { await dlg().getByRole("button", { name: /^(save|propose change)/i }).last().click(); await page.waitForLoadState("networkidle"); await sleep(1200); };

try {
  info(`project=${P} line=${L} task=${T}; before: task(assignee|due|start|version)=${tk()}; plan(assignee|needed_by|start|notes)=${planOf()}; proposals proposed=${proposed()} total=${allChanges()}; tasks(line)=${tasksOfLine()} tasks(project)=${tasksAll()}`);
  const NEW_OWNER = U(7), NEW_DUE = "2027-04-12";
  await step("(a) Work: the PM reassigns the linked task to another member and changes its due date through the real screen", async () => {
    await as("mgr@e2e.local");
    await page.goto(`${BASE}/projects/${P}/work?tasks=all`, { waitUntil: "networkidle" });
    const r = page.locator("main tbody tr", { hasText: `Screen 1: ${LINE}` }).first();
    const sel = r.getByLabel(/^Assignee of/); const opts = await optionTexts(sel); info(`assignee choices: ${opts.join(" | ")}`);
    await choose(sel, /^lead/); await sleep(1500);
    ok(tk().startsWith(NEW_OWNER), `task owner is lead@ in the database, got ${tk()}`);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("main tbody tr", { hasText: `Screen 1: ${LINE}` }).first().getByRole("button", { name: /Change due date of/ }).click(); await dlg().waitFor();
    await dlg().locator("input[type=date]").first().fill(NEW_DUE);
    const why = dlg().getByRole("textbox"); if (await why.count()) await why.last().fill("Fictional: venue moved the date");
    await dlg().getByRole("button", { name: /save due date/i }).click(); await dlg().waitFor({ state: "detached", timeout: 12000 });
    await sleep(800);
    const [a, d] = tk().split("|"); ok(a === NEW_OWNER && d === NEW_DUE, `task owner/due stored: ${tk()}`);
    ok(planOf().split("|")[0] === U(2), `the plan line still holds the OLD owner (hr@): ${planOf()}`);
    info(`after Work edits: task=${tk()} plan=${planOf()}`);
  });

  const base = { prop: proposed(), total: allChanges(), tl: tasksOfLine(), ta: tasksAll() };
  await step("(b) the released line's edit form prefills the NEW owner and due date; a notes-only save keeps them, raises no proposal and no second task", async () => {
    await as("mgr@e2e.local"); await openEdit();
    const v = await formVals(); info(`form values: ${JSON.stringify(v)}`);
    ok(v.assigneeId === NEW_OWNER && v.neededBy === NEW_DUE, `prefilled with the new owner and date, got ${v.assigneeId} / ${v.neededBy}`);
    ok(v.planAssigneeId === U(2), "the hidden plan value is still the old owner");
    await page.screenshot({ path: `${SHOTS}/r1-tracker-edit-form-prefilled.png` });
    await dlg().locator("textarea[name=notes]").fill("Notes-only edit from the R1 flow"); await saveForm();
    ok(proposed() === base.prop && allChanges() === base.total, `no new proposal: proposed ${proposed()} (was ${base.prop}), total ${allChanges()} (was ${base.total})`);
    ok(row(`select notes from proj_dp_lines where id='${L}'`) === "Notes-only edit from the R1 flow", "notes saved");
    ok(tk().startsWith(`${NEW_OWNER}|${NEW_DUE}`), `task still holds the new owner and date: ${tk()}`);
    await page.reload({ waitUntil: "networkidle" });
    ok(tk().startsWith(`${NEW_OWNER}|${NEW_DUE}`), "after reload, new owner and date remain on the task");
    ok(tasksOfLine() === base.tl && tasksAll() === base.ta, `task counts unchanged: line ${tasksOfLine()}/${base.tl}, project ${tasksAll()}/${base.ta}`);
    await openEdit(); const v2 = await formVals(); ok(v2.assigneeId === NEW_OWNER && v2.neededBy === NEW_DUE, "form still prefills new values after reload"); await page.keyboard.press("Escape");
    info(`after notes-only save: proposals proposed=${proposed()} total=${allChanges()}; tasks line=${tasksOfLine()} project=${tasksAll()}; task=${tk()}`);
  });

  let proposalId = "";
  await step("(c) a deliberate owner change through the form raises exactly one proposal (the task is not silently changed)", async () => {
    await as("mgr@e2e.local"); await openEdit();
    const own = dlg().locator("[name=assigneeId]").first(); await choose(own, /^pm|^mgr/i).catch(async () => { await choose(own, /pm/i); });
    const before = tk(); await saveForm();
    ok(proposed() === base.prop + 1, `exactly one new proposal: proposed ${proposed()} (was ${base.prop})`);
    proposalId = row(`select id from proj_dp_changes where project_id='${P}' and status='proposed' order by proposed_at desc limit 1`);
    info(`proposal ${proposalId} changes=${row(`select changes::text from proj_dp_changes where id='${proposalId}'`)}`);
    ok(tk() === before, "the task itself is unchanged until the proposal is decided");
    ok(tasksOfLine() === base.tl && tasksAll() === base.ta, "still no duplicate task");
  });

  await step("(d) picking the OLD plan owner back is refused in words: no proposal, no change", async () => {
    await as("mgr@e2e.local"); await openEdit();
    const own = dlg().locator("[name=assigneeId]").first();
    await choose(own, /^hr/i);
    const pb = proposed(), tb = tk(), pl = planOf(), cb = allChanges(); await saveForm();
    const text = await dlg().innerText().catch(() => ""); const shown = /plan's old value|plan.s old value/.test(text);
    await page.screenshot({ path: `${SHOTS}/r1-tracker-old-owner-refusal.png` });
    ok(shown, `the refusal message appears; dialog says: ${text.slice(-220).replace(/\s+/g, " ")}`);
    ok(proposed() === pb && allChanges() === cb && tk() === tb && planOf() === pl, "no proposal, no change to task or plan");
  });
} finally {
  // Restore: the task's owner/dates, the line notes, remove proposals this run created. Fixtures only; local database.
  try {
    sql(`update proj_tasks set assignee_id='${orig.task[0]}', due_date=${orig.task[1] ? `'${orig.task[1]}'` : "null"}, start_date=${orig.task[2] ? `'${orig.task[2]}'` : "null"} where id='${T}'`);
    sql(`update proj_dp_lines set notes=${orig.notes ? `'${orig.notes.replace(/'/g, "''")}'` : "null"} where id='${L}'`);
    for (const id of row(`select id from proj_dp_changes where project_id='${P}'`).split("\n").filter(Boolean)) if (!changesBefore.has(id)) sql(`delete from proj_dp_changes where id='${id}'`);
    console.log(`RESTORED task=${tk()} (was ${orig.task.join("|")}) notes restored, proposals total=${allChanges()}`);
  } catch (e) { console.log("RESTORE FAILED", e.message); }
  await browser.close();
}
console.log(`${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
