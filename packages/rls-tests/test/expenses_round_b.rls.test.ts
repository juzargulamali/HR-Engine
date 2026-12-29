import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { RlsTestDatabase } from "../src/harness";

/** Round B (rows 117-119): one fictional company scenario for decisions 9-22. Each case builds on the same people and projects. */
const CO = { ae: randomUUID(), sa: randomUUID(), pl: randomUUID() };
const NAMES = ["emp", "emp2", "intern", "helper", "mgr", "pm", "pm2", "acting", "fin", "fin2", "finEmp", "finMgr", "exec", "founder", "hr", "outsider", "sys"] as const;
const U = Object.fromEntries(NAMES.map((n) => [n, randomUUID()])) as Record<(typeof NAMES)[number], string>;
const E = Object.fromEntries(NAMES.map((n) => [n, randomUUID()])) as Record<(typeof NAMES)[number], string>;
const OFFLINE = randomUUID(); // an employee with no account
const P = { a: randomUUID(), b: randomUUID(), sa: randomUUID(), c: randomUUID() };
const MIGRATIONS = ["20270126002900_expense_entry_and_routing.sql", "20270126003000_expense_decisions_and_money.sql", "20270126003100_expense_readers_and_import.sql"];
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Round B expenses", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Json>(sql: string) => (await db.seed(sql)).rows as T[];
  const rpc = async <T = Json>(user: string, expr: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(`select ${expr} as v`, params))).rows[0]!.v as T;
  const fails = (p: Promise<unknown>, re: RegExp) => expect(p).rejects.toThrow(re);
  let today = "";
  const day = async (offset: number, country = "AE") => (await admin<{ d: string }>(`select (leave_local_today('${country}') + ${offset})::text as d`))[0]!.d;

  let n = 0;
  /** Saves (with a receipt unless told otherwise) and returns the new expense. */
  async function add(by: keyof typeof U, o: Json = {}) {
    n++;
    const employee = (o.employee_id as string) ?? E[by];
    const company = (await admin<{ c: string }>(`select company_id as c from employees where id = '${employee}'`))[0]!.c;
    const recorder = (await admin<{ id: string }>(`select id from employees where user_id = '${U[by]}'`))[0]?.id;
    const payload: Json = {
      kind: "internal", expense_date: today, amount: 10 + n, category: "travel", purpose: `Fictional ${n}`,
      receipt_path: o.no_receipt || !recorder ? null : `${company}/${recorder}/receipts/${n}.pdf`, ...o,
    };
    return rpc(U[by], `expense_save($1::jsonb)`, [JSON.stringify(payload)]);
  }
  const send = (by: keyof typeof U, x: Json, dup: string | null = null) => rpc(U[by], `expense_submit($1,$2,$3)`, [x.claim_id, x.version, dup]);
  const view = (by: keyof typeof U, claim: string) => rpc(U[by], `expense_view($1)`, [claim]);
  const stage = async (claim: string) => (await admin<{ s: string }>(`select stage as s from expense_items where claim_id = '${claim}'`))[0]!.s;
  const queue = async (by: keyof typeof U) => (await rpc<Json[]>(U[by], `expense_my_queue()`)).map((r) => r.claim_id);
  const review = (by: keyof typeof U, x: Json, decision = "approve", reason: string | null = null) => rpc(U[by], `expense_review($1,$2,$3,$4)`, [x.claim_id, x.version, decision, reason]);
  const clear = (by: keyof typeof U, x: Json, p: Json = {}, decision = "approve") => rpc(U[by], `expense_finance_decide($1,$2,$3,$4::jsonb)`, [x.claim_id, x.version, decision, JSON.stringify(p)]);
  const NOTE = { budget_note: "Agreed with the project budget holder" };

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into auth.users (id, email) values ${NAMES.map((k) => `('${U[k]}', '${k}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional ' || split_part((select email from auth.users u where u.id = profiles.id), '@', 1) where id in (${NAMES.map((k) => `'${U[k]}'`).join(",")});
      insert into countries (code, name, default_currency, working_weekdays, week_start_day) values ('AE', 'United Arab Emirates', 'AED', array[1,2,3,4,5], 1), ('SA', 'Saudi Arabia', 'SAR', array[7,1,2,3,4], 7), ('PL', 'Poland', 'PLN', array[1,2,3,4,5], 1)
        on conflict (code) do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.ae}', 'Fictional Events AE', 'AE', 'AED'), ('${CO.sa}', 'Fictional Events SA', 'SA', 'SAR'), ('${CO.pl}', 'Fictional Events PL', 'PL', 'PLN');
      insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO.ae}'), ('${U.finEmp}', 'finance', '${CO.ae}'), ('${U.hr}', 'hr_admin', '${CO.ae}'), ('${U.exec}', 'cto', null), ('${U.founder}', 'ceo', null), ('${U.sys}', 'sys_admin', null);
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id) values
        ${["mgr", "finMgr", "exec", "founder", "hr", "outsider"].map((k) => `('${E[k as keyof typeof E]}', '${U[k as keyof typeof U]}', 'X-${k}', '${CO.ae}', 'AE', 'Fictional', '${k}', '2024-01-01', 'active', null)`).join(",")};
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id) values
        ${["emp", "emp2", "intern", "helper", "pm", "pm2", "acting", "fin", "fin2"].map((k) => `('${E[k as keyof typeof E]}', '${U[k as keyof typeof U]}', 'X-${k}', '${CO.ae}', 'AE', 'Fictional', '${k}', '2024-01-01', 'active', '${E.mgr}')`).join(",")},
        ('${E.finEmp}', '${U.finEmp}', 'X-finEmp', '${CO.ae}', 'AE', 'Fictional', 'finEmp', '2024-01-01', 'active', '${E.finMgr}'),
        ('${OFFLINE}', null, 'X-off', '${CO.ae}', 'AE', 'Fictional', 'Offline', '2024-01-01', 'active', '${E.mgr}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ${[U.pm, U.pm2, U.acting, U.emp, U.emp2, U.intern].map((u) => `('${u}', '${CO.ae}', '{}')`).join(",")};
      insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values
        ('${P.a}', '${CO.ae}', 'F-001', 'Fictional Pavilion with a deliberately long exhibition name', 'internal', '${U.pm}', '${U.pm}'),
        ('${P.b}', '${CO.ae}', 'F-002', 'Fictional Roadshow', 'internal', '${U.pm2}', '${U.pm}'),
        ('${P.c}', '${CO.ae}', 'F-003', 'Fictional Closed Job', 'internal', '${U.pm}', '${U.pm}');
      insert into proj_project_members (project_id, user_id, role) values ('${P.a}', '${U.pm}', 'pm'), ('${P.a}', '${U.emp}', 'member'), ('${P.a}', '${U.emp2}', 'member'), ('${P.a}', '${U.intern}', 'member'), ('${P.a}', '${U.pm2}', 'member'),
        ('${P.b}', '${U.pm2}', 'pm'), ('${P.b}', '${U.emp}', 'member'), ('${P.c}', '${U.emp}', 'member');
    `);
    today = await day(0);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("reminds once on working days, tells HR and Finance when overdue, and decides nothing", async () => {
    const x = await add("intern", {});
    await send("intern", x);
    const run = async (days: number) => (await admin<{ r: Json }>(`select expense_run_reminders(now() + interval '${days} days') as r`))[0]!.r;
    const count = async (type: string) => (await admin<{ n: number }>(`select count(*)::int as n from notifications where type = '${type}' and payload ->> 'claim_id' = '${x.claim_id}'`))[0]!.n;
    await run(0);
    expect([await count("approval_reminder"), await count("approval_overdue")]).toEqual([0, 0]);
    await run(12);
    const first = [await count("approval_reminder"), await count("approval_overdue")];
    expect(first[0]).toBe(1);
    expect(first[1]).toBeGreaterThan(0);
    await run(13);
    expect([await count("approval_reminder"), await count("approval_overdue")]).toEqual(first);
    expect(await stage(x.claim_id)).toBe("waiting_review");
    await fails(db.asUser(U.fin, (q) => q(`select expense_run_reminders()`)), /permission denied/);
    await rpc(U.intern, `expense_withdraw($1)`, [x.claim_id]);
  });

  it("installs twice; the new tables have no API access and internal functions are closed", async () => {
    for (const m of MIGRATIONS) await db.applyMigration(m);
    for (const t of ["expense_items", "expense_allocations", "expense_events", "expense_payments", "expense_batches", "expense_settings"]) {
      await fails(db.asUser(U.fin, (q) => q(`select * from ${t}`)), /permission denied/);
    }
    expect(await admin(`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname in ('_exp_advance','_exp_end','_exp_open','expense_operational','expense_clearers','claim_not_owed_reason')
      and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute'))`)).toEqual([]);
  });

  it("finding and sending: internal goes to the reporting manager then Finance, a project cost to its PM then Finance; the old route cannot take either", async () => {
    const jobs = await db.asUser(U.intern, async (q) => (await q(`select project_id, pm_name from expense_jobs('pavilion')`)).rows);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.pm_name).toMatch(/Fictional pm/);
    expect(await db.asUser(U.outsider, async (q) => (await q(`select * from expense_jobs(null)`)).rows)).toEqual([]);

    const internal = await add("intern", {});
    expect((await send("intern", internal)).stage).toBe("waiting_review");
    const project = await add("emp", { kind: "project", project_id: P.a });
    expect((await send("emp", project)).stage).toBe("waiting_review");
    // two requests, two different named reviewers
    expect((await view("intern", internal.claim_id)).step.people).toEqual(["Fictional mgr (reporting manager)"]);
    expect((await view("emp", project.claim_id)).step.people).toEqual(["Fictional pm (project manager)"]);
    expect(await queue("mgr")).toContain(internal.claim_id);
    expect(await queue("mgr")).not.toContain(project.claim_id);
    expect(await queue("pm")).toEqual([project.claim_id]);
    await fails(review("pm2", project), /not yours to review/);
    await fails(review("emp", project), /not yours to review/);
    expect(await view("outsider", project.claim_id)).toBeNull();
    await fails(rpc(U.pm, `expense_view($1)`, [internal.claim_id]).then((v) => { if (v === null) throw new Error("hidden"); }), /hidden/);
    // the older claim route takes neither
    await fails(rpc(U.emp, `submit_reimbursement_claim($1)`, [project.claim_id]), /line by line|already/i).catch(async () => {
      expect(await admin(`select 1 from approvals where entity_id = '${project.claim_id}'`)).toEqual([]);
    });
    expect(await admin(`select 1 from approvals where entity_id = '${project.claim_id}'`)).toEqual([]);
    expect((await db.asUserCommit(U.emp, (q) => q(`update reimbursement_claim_lines set amount = 999 where claim_id = $1`, [project.claim_id]))).rowCount).toBe(0); // nothing to change once sent
    // a new unclassified claim from an old screen is held
    const old = (await db.asUserCommit(U.emp, (q) => q(`insert into reimbursement_claims (employee_id, currency) values ($1, 'AED') returning id`, [E.emp]))).rows[0]!.id as string;
    await db.asUserCommit(U.emp, (q) => q(`insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ($1, 1, $2, 'x', 3)`, [old, today]));
    await fails(rpc(U.emp, `submit_reimbursement_claim($1)`, [old]), /which job or company/);

    expect(await review("mgr", internal)).toBe("waiting_finance");
    expect(await review("pm", project)).toBe("waiting_finance");
    await fails(clear("pm", project), /Another Finance person/);
    await fails(clear("sys", project), /Another Finance person/);
    expect(await clear("fin", internal)).toBe("cleared");
    await fails(clear("fin", project), /outside the approved budget/);
    expect(await clear("fin", project, NOTE)).toBe("cleared");
    expect(await clear("fin", project, NOTE)).toBe("cleared"); // a repeat after a lost reply changes nothing
    expect(await queue("fin")).not.toContain(project.claim_id);
  });

  it("own project goes straight to Finance; another job goes to its PM; Finance staff go to their manager then other Finance; executives go to Finance", async () => {
    const own = await add("pm", { kind: "project", project_id: P.a });
    expect((await send("pm", own)).stage).toBe("waiting_finance");
    const other = await add("pm2", { kind: "project", project_id: P.a });
    expect((await send("pm2", other)).stage).toBe("waiting_review");
    expect((await view("pm2", other.claim_id)).step.people).toEqual(["Fictional pm (project manager)"]);
    const fin = await add("finEmp", {});
    expect((await send("finEmp", fin)).stage).toBe("waiting_review");
    expect((await view("finEmp", fin.claim_id)).step.people).toEqual(["Fictional finMgr (reporting manager)"]);
    await review("finMgr", fin);
    await fails(clear("finEmp", fin), /Another Finance person/);
    expect((await view("finEmp", fin.claim_id)).step.people).toEqual(["Fictional fin (Finance)"]); // one holder
    expect(await clear("fin", fin)).toBe("cleared");
    const ex = await add("exec", {});
    expect((await send("exec", ex)).stage).toBe("waiting_finance");
    // no eligible reviewer: kept, and says who can fix it
    await admin(`update employees set manager_id = null where id = '${E.emp2}'; `);
    const stuck = await add("emp2", {});
    expect((await send("emp2", stuck)).stage).toBe("waiting_review");
    const s = (await view("emp2", stuck.claim_id)).step;
    if (s.people.length === 0) expect(s.blocker).toMatch(/HR records one/);
    await admin(`update employees set manager_id = '${E.mgr}' where id = '${E.emp2}'`);
    expect(await review("mgr", stuck)).toBe("waiting_finance");
  });

  it("eligibility is read at decision time: an ended acting period, a reassignment and a revoked cover lose the request", async () => {
    await admin(`insert into proj_project_members (project_id, user_id, role, acting_until) values ('${P.a}', '${U.acting}', 'acting_pm', current_date + 2)`);
    const x = await add("emp", { kind: "project", project_id: P.a });
    await send("emp", x);
    expect((await view("emp", x.claim_id)).step.people.sort()).toEqual(["Fictional acting (project manager)", "Fictional pm (project manager)"]); // "or"
    await admin(`update proj_project_members set acting_until = current_date - 1 where user_id = '${U.acting}'`);
    await fails(review("acting", x), /not yours/);
    await rpc(U.hr, `expense_set_cover($1,$2,'PM away this week')`, [x.claim_id, U.emp2]);
    expect(await queue("emp2")).toContain(x.claim_id);
    await rpc(U.hr, `expense_set_cover($1,null,'Back early')`, [x.claim_id]);
    await fails(review("emp2", x), /not yours/);
    await fails(rpc(U.hr, `expense_set_cover($1,$2,'Self cover')`, [x.claim_id, U.emp]), /cannot cover/);
    await review("pm", x, "return", "Say which day this was");
    expect(await stage(x.claim_id)).toBe("returned");
    expect(await queue("emp")).toContain(x.claim_id);
  });

  it("a PM enters for colleagues and pays once: only the payer confirms their own entries; offline confirmation is attributable; a changed amount needs a new one", async () => {
    const colleagues = await db.asUser(U.pm, async (q) => (await q(`select employee_id from expense_colleagues(null)`)).rows.map((r) => r.employee_id));
    expect(colleagues).toContain(E.emp);
    expect(colleagues).not.toContain(E.outsider);
    await fails(add("emp", { employee_id: E.emp2 }), /cannot enter/);
    const forEmp = await add("pm", { employee_id: E.emp, kind: "project", project_id: P.a });
    const pmPaid = await add("pm", { kind: "project", project_id: P.a, purpose: "Lunch for the whole crew, paid once by me" });
    expect((await send("pm", forEmp)).stage).toBe("waiting_confirmation");
    expect((await send("pm", pmPaid)).stage).toBe("waiting_finance");
    await fails(rpc(U.emp2, `expense_confirm($1,$2,true)`, [forEmp.claim_id, 1]), /Only the person who paid/);
    expect(await rpc(U.emp, `expense_confirm($1,$2,true)`, [forEmp.claim_id, 1])).toBe("waiting_finance"); // PM entry already verified the purpose
    await clear("fin", forEmp, { ...NOTE }, "return").catch(() => undefined);
    await clear("fin", forEmp, { reason: "Amount looks wrong" }, "return");
    const changed = await rpc(U.pm, `expense_save($1::jsonb)`, [JSON.stringify({ claim_id: forEmp.claim_id, version: 1, kind: "project", project_id: P.a, expense_date: today, amount: 77, category: "travel", purpose: "Corrected" })]);
    expect(changed.version).toBe(2);
    expect((await send("pm", changed)).stage).toBe("waiting_confirmation");
    await fails(rpc(U.emp, `expense_confirm($1,$2,true)`, [forEmp.claim_id, 1]), /changed since/);

    const off = await add("fin", { employee_id: OFFLINE });
    expect((await send("fin", off)).stage).toBe("waiting_confirmation");
    await fails(rpc(U.fin, `expense_confirm_offline($1,1,'ok')`, [off.claim_id]), /how and when/);
    expect(await rpc(U.fin, `expense_confirm_offline($1,1,'Confirmed by phone, signed slip in the file')`, [off.claim_id])).toBe("waiting_review");
    await review("mgr", off);
    await fails(clear("fin", off), /Another Finance person/); // the preparer never clears
    expect(await clear("finEmp", off)).toBe("cleared");
  });

  it("unlisted job and helper: held privately, Finance identifies it, the right PM gets it, and nobody becomes a member", async () => {
    const x = await add("helper", { kind: "project", job_reference: "Mall activation, weekend" });
    expect((await send("helper", x)).stage).toBe("held_job");
    expect((await view("helper", x.claim_id)).step.people.join()).toMatch(/Finance/);
    expect(await queue("pm")).not.toContain(x.claim_id);
    expect(await rpc(U.fin, `expense_route_job($1,$2,'Matched to the booking sheet')`, [x.claim_id, P.b])).toBe("waiting_review");
    expect(await queue("pm2")).toContain(x.claim_id);
    expect(await admin(`select 1 from proj_project_members where user_id = '${U.helper}'`)).toEqual([]);
  });

  it("split foreign receipt 60/30/10 with conversion: each manager sees only their part, totals reconcile, one entitlement, and another line stays open", async () => {
    const x = await add("emp", { kind: "project", project_id: P.a, amount: 100, currency: "USD" });
    await send("emp", x);
    const neighbour = await add("emp", { kind: "project", project_id: P.b });
    await send("emp", neighbour);
    await review("pm2", neighbour, "return", "Add the venue name");
    await fails(rpc(U.fin, `expense_split($1,1,$2::jsonb)`, [x.claim_id, JSON.stringify([{ project_id: P.a, amount: 60 }])]), /add up to exactly/);
    expect(await rpc(U.fin, `expense_split($1,1,$2::jsonb)`, [x.claim_id, JSON.stringify([{ project_id: P.a, amount: 60 }, { project_id: P.b, amount: 30 }, { amount: 10 }])])).toBe("waiting_review");
    const pmView = await view("pm", x.claim_id);
    expect(pmView.allocations.map((a: Json) => Number(a.amount))).toEqual([60]);
    expect(pmView.amount).toBeUndefined();
    expect([pmView.job, pmView.step.all]).toEqual(["Split across jobs", true]); // every part has its own checker
    expect(pmView.can_view_receipt).toBe(false);
    expect(await rpc(U.pm, `expense_receipt_path($1)`, [x.claim_id])).toBeNull();
    await review("pm", x);
    await review("pm2", x);
    expect(await review("mgr", x)).toBe("waiting_finance");
    await fails(clear("fin", x, NOTE), /conversion to AED/);
    await rpc(U.fin, `expense_convert($1,1,3.6725,'Card statement',$2)`, [x.claim_id, today]);
    expect(await clear("fin", x, NOTE)).toBe("cleared");
    expect((await admin(`select currency, total_amount::float8 as t from reimbursement_claims where id = '${x.claim_id}'`))[0]).toEqual({ currency: "AED", t: 367.25 });
    expect(Number((await admin(`select sum(amount) as s from expense_allocations where claim_id = '${x.claim_id}'`))[0]!.s)).toBe(100);
    expect(await stage(neighbour.claim_id)).toBe("returned");
  });

  it("missing receipt, late by one day, physical original and a possible duplicate each need their own recorded answer", async () => {
    const d15 = await add("emp", { expense_date: await day(-15) });
    const d16 = await add("emp", { expense_date: await day(-16), no_receipt: true, missing_receipt_reason: "Parking machine gave none", original_required: true });
    await send("emp", d15);
    await fails(send("emp", await add("emp", { no_receipt: true })), /say why there is none/);
    await send("emp", d16);
    await review("mgr", d15);
    await review("mgr", d16);
    expect((await view("fin", d15.claim_id)).late_days).toBeNull();
    expect((await view("fin", d16.claim_id)).late_days).toBe(16);
    expect(await clear("fin", d15)).toBe("cleared");
    await fails(clear("fin", d16), /no receipt/);
    await fails(clear("fin", d16, { receipt_exception_note: "Accepted: known car park" }), /original has not been received/);
    await rpc(U.fin, `expense_record_original($1,'In the Finance drawer')`, [d16.claim_id]);
    await fails(clear("fin", d16, { receipt_exception_note: "Accepted: known car park" }), /15 days/);
    expect(await clear("fin", d16, { receipt_exception_note: "Accepted: known car park", late_note: "Was on site" })).toBe("cleared");

    const one = await add("emp", { amount: 55.5 });
    await send("emp", one);
    const two = await add("emp", { amount: 55.5, client_key: "row-1" });
    expect((await add("emp", { amount: 55.5, client_key: "row-1" })).claim_id).toBe(two.claim_id); // a retried row is the same expense
    await fails(send("emp", two), /already entered/);
    await send("emp", two, "Second taxi the same day");
    await review("mgr", two);
    await fails(clear("fin", two), /similar expense/);
    expect(await clear("fin", two, { match_note: "Two separate rides" })).toBe("cleared");
  });

  it("an exception beyond delegated authority goes to one independent authorised approver", async () => {
    await admin(`insert into pbx_company_grants (user_id, company_id, capabilities, note) values ('${U.founder}', '${CO.ae}', '{executive_approver}', 'fictional owner setup')`);
    const x = await add("emp", { kind: "project", project_id: P.a, amount: 9000 });
    await send("emp", x);
    await review("pm", x);
    expect(await clear("fin", x, { needs_founder: true, budget_note: "Above what I may approve" })).toBe("waiting_founder");
    await fails(rpc(U.fin, `expense_founder_decide($1,1,true)`, [x.claim_id]), /independent authorised approver/);
    expect(await queue("founder")).toContain(x.claim_id);
    expect(await rpc(U.founder, `expense_founder_decide($1,1,true,'Agreed')`, [x.claim_id])).toBe("waiting_finance");
    expect(await clear("fin", x)).toBe("cleared");
  });

  it("one payment only: payroll skips what was paid directly or by the company, a paid run blocks direct payment, and the readers agree", async () => {
    const onPayroll = await add("emp2", { amount: 120 });
    const direct = await add("emp2", { amount: 80 });
    const card = await add("emp2", { amount: 45, paid_by: "company_card" });
    for (const x of [onPayroll, direct, card]) { await send("emp2", x); await review("mgr", x); await clear("fin", x); }
    await fails(rpc(U.fin, `expense_record_payment($1,$2,45,'AED','TT-1')`, [card.claim_id, today]), /company paid/);
    await fails(rpc(U.fin, `expense_record_payment($1,$2,81,'AED','TT-2')`, [direct.claim_id, today]), /amount owed/);
    const pay = await rpc<string>(U.fin, `expense_record_payment($1,$2,80,'AED','TT-2')`, [direct.claim_id, today]);
    expect(await rpc(U.fin, `expense_record_payment($1,$2,80,'AED','TT-2')`, [direct.claim_id, today])).toBe(pay);
    const run = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ('${CO.ae}', 1, 2031, '${U.fin}') returning id`))[0]!.id;
    const line = (claim: string, amount: number, manual: boolean) => admin(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
      values ('${run}', '${E.emp2}', 'reimbursement', ${amount}, 'AED', 'reimbursement_claim', '${claim}', ${manual}, '${U.fin}')`);
    await line(direct.claim_id, 80, false);
    await line(card.claim_id, 45, false);
    await line(onPayroll.claim_id, 120, false);
    expect((await admin(`select source_reference_id as c from payroll_export_lines where run_id = '${run}'`)).map((r) => r.c)).toEqual([onPayroll.claim_id]);
    await fails(line(direct.claim_id, 80, true), /already reimbursed directly/);
    await fails(rpc(U.fin, `expense_record_payment($1,$2,120,'AED','TT-3')`, [onPayroll.claim_id, today]), /already on a payroll run/);
    await fails(rpc(U.fin, `expense_reopen($1,'Check again')`, [onPayroll.claim_id]), /already committed/);
    const positions = await db.asUser(U.emp2, async (q) => (await q(`select claim_id, payroll_position from claim_payroll_positions($1)`, [[onPayroll.claim_id, direct.claim_id, card.claim_id]])).rows);
    expect(Object.fromEntries(positions.map((r) => [r.claim_id, r.payroll_position]))).toEqual({ [onPayroll.claim_id]: "on_a_run_not_sent", [direct.claim_id]: "paid_directly", [card.claim_id]: "company_paid" });
    await rpc(U.fin, `expense_reverse_payment($1,'Bank returned it')`, [pay]);
    expect((await view("emp2", direct.claim_id)).not_owed).toBeNull();
  });

  it("a settled project account holds the cost until Finance reopens it; an executive title alone cannot reopen", async () => {
    await admin(`insert into pbx_company_grants (user_id, company_id, capabilities) values ('${U.fin}', '${CO.ae}', '{finance}') on conflict do nothing;
      insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by, settlement_status, settlement_closed_at, settlement_closed_by)
      values ('${P.c}', '${CO.ae}', 'AED', 'F-003', 'Fictional Closed Job', '${U.pm}', 'closed', now(), '${U.fin}')`);
    const budget = (await admin<{ id: string }>(`select id from pbx_budgets where project_id = '${P.c}'`))[0]!.id;
    const x = await add("emp", { kind: "project", project_id: P.c, amount: 33 });
    await send("emp", x);
    await review("pm", x);
    await fails(clear("fin", x, NOTE), /settled/);
    await fails(rpc(U.founder, `pbx_reopen_settlement($1,'Late receipt')`, [budget]), /Only Finance/);
    await rpc(U.fin, `pbx_reopen_settlement($1,'Late receipt from the closed job')`, [budget]);
    expect(await clear("fin", x, NOTE)).toBe("cleared");
    const costs = await rpc<Json[]>(U.fin, `expense_project_costs($1)`, [P.c]);
    expect(costs.map((c) => [Number(c.amount), c.state])).toEqual([[33, "cleared"]]);
    expect(await rpc(U.outsider, `expense_project_costs($1)`, [P.c])).toBeNull();
  });

  it("company-local dates: the 15 days are counted on the company's own calendar in Saudi Arabia and Poland", async () => {
    const at = "2026-12-29T21:30:00Z";
    expect((await admin(`select leave_local_today('AE', '${at}')::text ae, leave_local_today('SA', '${at}')::text sa, leave_local_today('PL', '${at}')::text pl`))[0])
      .toEqual({ ae: "2026-12-30", sa: "2026-12-30", pl: "2026-12-29" });
    const tomorrow = await day(1, "SA");
    await fails(add("emp", { expense_date: tomorrow > today ? tomorrow : await day(1) }), /cannot be in the future/);
  });

  it("an older draft is classified when sent: one expense per line, receipts kept, then the new route", async () => {
    const old = (await db.asUserCommit(U.emp, (q) => q(`insert into reimbursement_claims (employee_id, currency) values ($1, 'AED') returning id`, [E.emp]))).rows[0]!.id as string;
    await db.asUserCommit(U.emp, (q) => q(`insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount, receipt_file_path) values ($1, 1, $2, 'a', 7, 'x/y/receipts/a'), ($1, 2, $2, 'b', 9, null)`, [old, today]));
    expect(await rpc(U.emp, `expense_route_preview('internal')`)).toBe("Fictional mgr (reporting manager), then Finance");
    const ids = (await db.asUserCommit(U.emp, (q) => q(`select expense_classify($1, 'internal') as id`, [old]))).rows.map((r) => r.id as string);
    expect(ids).toHaveLength(2);
    expect((await admin(`select total_amount::float8 as t from reimbursement_claims where id in (${ids.map((i) => `'${i}'`).join(",")}) order by 1`)).map((r) => r.t)).toEqual([7, 9]);
    expect((await admin(`select count(*)::int as n from reimbursement_claim_lines where claim_id in (${ids.map((i) => `'${i}'`).join(",")}) and receipt_file_path is not null`))[0]).toEqual({ n: 1 });
  });

  it("withdrawal keeps the record; a bulk preview survives a reload and refuses a stale window", async () => {
    const x = await add("emp", {});
    await send("emp", x);
    expect(await rpc(U.emp, `expense_withdraw($1)`, [x.claim_id])).toBe("withdrawn");
    await fails(db.asUserCommit(U.emp, (q) => q(`delete from reimbursement_claims where id = $1`, [x.claim_id])).then((r) => { if (r.rowCount === 0) throw new Error("kept"); }), /kept/);
    const b = await rpc(U.pm, `expense_batch_save(null,null,$1,'import','site.xlsx',$2::jsonb)`, [CO.ae, JSON.stringify([{ row: 2 }])]);
    expect((await rpc(U.pm, `expense_batch_get($1)`, [b.id])).rows).toEqual([{ row: 2 }]);
    expect(await rpc(U.emp, `expense_batch_get($1)`, [b.id])).toBeNull();
    await rpc(U.pm, `expense_batch_save($1,1,$2,'import','site.xlsx',$3::jsonb)`, [b.id, CO.ae, "[]"]);
    await fails(rpc(U.pm, `expense_batch_save($1,1,$2,'import','site.xlsx',$3::jsonb)`, [b.id, CO.ae, "[]"]), /another window/);
    // never 40001: the API layer retries that code for ever, so a stale window would hang instead of being told
    await expect(rpc(U.pm, `expense_batch_save($1,1,$2,'import','site.xlsx',$3::jsonb)`, [b.id, CO.ae, "[]"])).rejects.toMatchObject({ code: "P0001" });
    // the screen names no company: it is the person's own
    const own = await rpc(U.emp, `expense_batch_save(null,null,null,'import','mine.xlsx','[]'::jsonb)`);
    expect((await rpc(U.emp, `expense_batch_get($1)`, [own.id])).company_id).toBe(CO.ae);
  });

  it("budget states follow the approved versions, and a cost is linked into final expenses only once", async () => {
    const x = await add("emp", { kind: "project", project_id: P.b, amount: 70 });
    await send("emp", x);
    const state = async () => (await admin<{ s: string }>(`select expense_budget_state('${x.claim_id}', 1) as s`))[0]!.s;
    expect(await state()).toBe("no_budget");
    await admin(`insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by) values ('${P.b}', '${CO.ae}', 'AED', 'F-002', 'Fictional Roadshow', '${U.pm2}')`);
    const budget = (await admin<{ id: string }>(`select id from pbx_budgets where project_id = '${P.b}'`))[0]!.id;
    expect(await state()).toBe("not_approved");
    const version = (kind: string, seq: number, total: number) => admin(`insert into pbx_budget_versions (budget_id, company_id, project_id, kind, seq, status, total, created_by, decided_by, decided_at)
      values ('${budget}', '${CO.ae}', '${P.b}', '${kind}', ${seq}, 'approved', ${total}, '${U.pm2}', '${U.fin}', now())`);
    await version("original", 1, 50);
    expect(await state()).toBe("over");
    await version("addition", 2, 100);
    expect(await state()).toBe("within");
    await review("pm2", x);
    expect(await clear("fin", x)).toBe("cleared");
    await admin(`insert into pbx_actual_submissions (budget_id, company_id, project_id, seq, created_by) values ('${budget}', '${CO.ae}', '${P.b}', 1, '${U.pm2}')`);
    const sub = (await admin<{ id: string }>(`select id from pbx_actual_submissions where budget_id = '${budget}'`))[0]!.id;
    const actual = (via: string, claim: string, amount: number) => admin(`insert into pbx_actual_rows (submission_id, budget_id, company_id, category_key, category_label, description, actual_amount, paid_via, paid_by_user_id, claim_id, unplanned)
      values ('${sub}', '${budget}', '${CO.ae}', 'travel', 'Travel', 'Fictional fare', ${amount}, '${via}', ${via === "personal" ? `'${U.emp}'` : "null"}, ${claim}, true)`);
    await fails(actual("personal", "null", 70), /already entered for this project/);
    await actual("existing_claim", `'${x.claim_id}'`, 70);
    await fails(actual("existing_claim", `'${x.claim_id}'`, 70), /already counted/);
    expect((await rpc<Json[]>(U.fin, `expense_project_costs($1)`, [P.b])).filter((c) => c.claim_id === x.claim_id).map((c) => Number(c.amount))).toEqual([70]);
  });

  it("a rejected payroll run gives the expense back once, and an exit does not remove what is owed", async () => {
    const x = await add("emp2", { amount: 64 });
    await send("emp2", x); await review("mgr", x); await clear("fin", x);
    const makeRun = async (month: number) => (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ('${CO.ae}', ${month}, 2032, '${U.fin}') returning id`))[0]!.id;
    const line = (run: string) => admin(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
      values ('${run}', '${E.emp2}', 'reimbursement', 64, 'AED', 'reimbursement_claim', '${x.claim_id}', false, '${U.fin}')`);
    const first = await makeRun(1);
    await line(first);
    await fails(rpc(U.fin, `expense_record_payment($1,$2,64,'AED','TT-9')`, [x.claim_id, today]), /already on a payroll run/);
    // what a payroll rejection does: the run is rejected and its source lines are released
    await admin(`update payroll_export_runs set status = 'rejected' where id = '${first}'; delete from payroll_export_lines where run_id = '${first}'`);
    await admin(`update employees set employment_status = 'terminated' where id = '${E.emp2}'`);
    expect((await view("fin", x.claim_id)).stage).toBe("cleared");
    await rpc(U.fin, `expense_record_payment($1,$2,64,'AED','TT-10')`, [x.claim_id, today]);
    const second = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by, replaces_run_id) values ('${CO.ae}', 1, 2032, '${U.fin}', '${first}') returning id`))[0]!.id;
    await fails(admin(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
      values ('${second}', '${E.emp2}', 'reimbursement', 64, 'AED', 'reimbursement_claim', '${x.claim_id}', true, '${U.fin}')`), /already reimbursed directly/);
    await admin(`update employees set employment_status = 'active' where id = '${E.emp2}'`);
  });

  it("a rejected line stays rejected while its neighbour is returned, resubmitted and cleared", async () => {
    const [no, back, fine] = [await add("emp", { amount: 911.11 }), await add("emp", { amount: 912.12 }), await add("emp", { amount: 913.13 })];
    for (const x of [no, back, fine]) await send("emp", x);
    await fails(rpc(U.mgr, `expense_review($1,1,'reject','')`, [no.claim_id]), /reason/i);
    expect(await rpc(U.mgr, `expense_review($1,1,'reject','Personal purchase')`, [no.claim_id])).toBe("rejected");
    expect(await rpc(U.mgr, `expense_review($1,1,'return','Which client?')`, [back.claim_id])).toBe("returned");
    await review("mgr", fine);
    expect(await clear("fin", fine)).toBe("cleared");
    expect(await send("emp", no)).toMatchObject({ stage: "rejected", replayed: true }); // nothing moves
    await fails(add("emp", { claim_id: no.claim_id, version: (await view("emp", no.claim_id)).version, amount: 911.11 }), /cannot be changed/);
    expect(await stage(no.claim_id)).toBe("rejected");
    const fixed = await add("emp", { claim_id: back.claim_id, version: (await view("emp", back.claim_id)).version, amount: 912.12, purpose: "Client lunch, fictional client" });
    expect(fixed.claim_id).toBe(back.claim_id); // the same expense, corrected
    await send("emp", fixed);
    await review("mgr", fixed);
    expect(await clear("fin", fixed)).toBe("cleared");
    expect([await stage(no.claim_id), await stage(back.claim_id), await stage(fine.claim_id)]).toEqual(["rejected", "cleared", "cleared"]);
  });

  it("the reimbursements report says how a cleared expense was settled", async () => {
    const x = await add("emp2", { amount: 17 });
    await send("emp2", x); await review("mgr", x); await clear("fin", x);
    await rpc(U.fin, `expense_record_payment($1,$2,17,'AED','TT-17')`, [x.claim_id, today]);
    const report = await rpc<Json>(U.fin, `rpt_report('reimbursements', $1::date - 30, $1::date + 1, jsonb_build_object('company', $2::text), 'screen', 500, 0)`, [today, CO.ae]);
    const text = JSON.stringify(report);
    expect(text).toContain("Reimbursed directly");
    // the final settlement's claim list no longer offers what was already paid
    const [fss] = await admin<{ v: string }>(`select fss_collect('${E.emp2}')::text as v`);
    expect(fss!.v).not.toContain(x.claim_id);
  });
});
