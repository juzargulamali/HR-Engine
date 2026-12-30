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
  /** The separate proof a direct reimbursement needs, in the recording person's own folder. */
  const proof = (by: keyof typeof U, name: string) => `${CO.ae}/${E[by]}/receipts/proof-${name}.pdf`;
  const pay = (by: keyof typeof U, claim: string, amount: number, ref: string, path: string | null = proof(by, ref)) =>
    rpc<string>(U[by], `expense_record_payment($1,$2,$3,'AED',$4,null,$5)`, [claim, today, amount, ref, path]);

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
      update proj_project_members set added_at = now() - interval '400 days';
      insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by) values ('${P.a}', '${CO.ae}', 'AED', 'F-001', 'Fictional Pavilion', '${U.pm}');
      insert into pbx_budget_versions (budget_id, company_id, project_id, kind, seq, status, total, created_by, decided_by, decided_at)
        select id, company_id, project_id, 'original', 1, 'approved', 5000, '${U.pm}', '${U.fin}', now() from pbx_budgets where project_id = '${P.a}';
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
    for (const t of ["expense_items", "expense_allocations", "expense_events", "expense_payments", "expense_batches", "expense_settings", "expense_discarded_uploads"]) {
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
    expect(await clear("fin", project)).toBe("cleared");
    expect(await clear("fin", project)).toBe("cleared"); // a repeat after a lost reply changes nothing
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
    expect((await view("emp", x.claim_id)).step.people).toEqual(["Fictional acting (project manager) or Fictional pm (project manager)"]); // either one is enough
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
    await clear("fin", forEmp, { reason: "Amount looks wrong" }, "return");
    const changed = await rpc(U.pm, `expense_save($1::jsonb)`, [JSON.stringify({ claim_id: forEmp.claim_id, version: (await view("pm", forEmp.claim_id)).version, kind: "project", project_id: P.a, expense_date: today, amount: 77, category: "travel", purpose: "Corrected" })]);
    expect(changed.version).toBe(3); // returned (2), then changed (3)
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
    const parts = [{ project_id: P.a, amount: 60, covers: "Stand build lines" }, { project_id: P.b, amount: 30, covers: "Roadshow lines" }, { amount: 10, covers: "Office supplies" }];
    await fails(rpc(U.fin, `expense_split($1,1,$2::jsonb)`, [x.claim_id, JSON.stringify(parts.map(({ covers: _c, ...p }) => p))]), /what each part covers/);
    expect(await rpc(U.fin, `expense_split($1,1,$2::jsonb)`, [x.claim_id, JSON.stringify(parts)])).toBe("waiting_review");
    expect(await rpc(U.fin, `expense_split($1,1,$2::jsonb)`, [x.claim_id, JSON.stringify(parts)])).toBe("waiting_review"); // the same split again changes nothing
    const pmView = await view("pm", x.claim_id);
    expect(pmView.allocations.map((a: Json) => Number(a.amount))).toEqual([60]);
    expect([Number(pmView.amount), pmView.share, pmView.payable_amount]).toEqual([60, true, undefined]); // their part, not the receipt's total
    expect([pmView.job, pmView.step.all]).toEqual(["F-001 · Fictional Pavilion with a deliberately long exhibition name", true]); // every part has its own checker
    expect(pmView.allocations[0].covers).toBe("Stand build lines");
    expect((await rpc<Json[]>(U.pm, `expense_my_queue()`)).filter((r) => r.claim_id === x.claim_id).map((r) => Number(r.amount))).toEqual([60]);
    expect((await rpc<Json[]>(U.pm2, `expense_my_queue()`)).filter((r) => r.claim_id === x.claim_id).map((r) => Number(r.amount))).toEqual([30]);
    expect((await rpc<Json[]>(U.mgr, `expense_my_queue()`)).filter((r) => r.claim_id === x.claim_id).map((r) => Number(r.amount))).toEqual([10]);
    expect(pmView.can_view_receipt).toBe(false);
    expect(await rpc(U.pm, `expense_receipt_path($1)`, [x.claim_id])).toBeNull();
    const after = { claim_id: x.claim_id, version: 2 };
    await review("pm", after);
    await review("pm2", after);
    expect(await review("mgr", after)).toBe("waiting_finance");
    await fails(clear("fin", after), /Another Finance person/); // fin divided it, so fin does not clear it
    await fails(clear("finEmp", after), /conversion to AED/);
    await rpc(U.finEmp, `expense_convert($1,2,3.6725,'Card statement',$2)`, [x.claim_id, today]);
    await fails(clear("finEmp", { claim_id: x.claim_id, version: 4 }), /Another Finance person/); // and whoever converts does not clear either
    await admin(`insert into user_roles (user_id, role, company_id) values ('${U.fin2}', 'finance', '${CO.ae}')`);
    // project A's budget is in AED, so its part also needs the amount in that currency
    await fails(clear("fin2", { claim_id: x.claim_id, version: 3 }), /rate into the project/);
    await rpc(U.finEmp, `expense_convert($1,3,3.6725,'Card statement',$2,1)`, [x.claim_id, today]);
    // part B has no budget yet: beyond anything Finance may approve, so it waits for the authorised approver
    await admin(`insert into pbx_company_grants (user_id, company_id, capabilities, note) values ('${U.founder}', '${CO.ae}', '{executive_approver}', 'fictional owner setup') on conflict do nothing`);
    expect(await clear("fin2", { claim_id: x.claim_id, version: 4 })).toBe("waiting_founder");
    expect(await rpc(U.founder, `expense_founder_decide($1,4,true,'Agreed')`, [x.claim_id])).toBe("waiting_finance");
    await fails(clear("founder", { claim_id: x.claim_id, version: 4 }), /Another Finance person/);
    expect(await clear("fin2", { claim_id: x.claim_id, version: 4 })).toBe("cleared");
    await admin(`delete from user_roles where user_id = '${U.fin2}' and role = 'finance'`);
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
    await admin(`insert into pbx_company_grants (user_id, company_id, capabilities, note) values ('${U.founder}', '${CO.ae}', '{executive_approver}', 'fictional owner setup') on conflict do nothing`);
    const x = await add("emp", { kind: "project", project_id: P.a, amount: 9000 });
    await send("emp", x);
    await review("pm", x);
    expect(await clear("fin", x, { budget_note: "Above the approved budget" })).toBe("waiting_founder");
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
    await fails(pay("fin", card.claim_id, 45, "TT-1"), /not paid with the employee's own money/);
    await fails(pay("fin", direct.claim_id, 81, "TT-2"), /amount owed/);
    await fails(pay("fin", direct.claim_id, 80, "TT-2", null), /proof of payment/);
    await fails(pay("fin", direct.claim_id, 80, "TT-2", proof("emp2", "x")), /not one you uploaded/);
    const paid = await pay("fin", direct.claim_id, 80, "TT-2");
    expect(await pay("fin", direct.claim_id, 80, "TT-2")).toBe(paid);
    const run = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ('${CO.ae}', 1, 2031, '${U.fin}') returning id`))[0]!.id;
    const line = (claim: string, amount: number, manual: boolean) => admin(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
      values ('${run}', '${E.emp2}', 'reimbursement', ${amount}, 'AED', 'reimbursement_claim', '${claim}', ${manual}, '${U.fin}')`);
    await line(direct.claim_id, 80, false);
    await line(card.claim_id, 45, false);
    await line(onPayroll.claim_id, 120, false);
    expect((await admin(`select source_reference_id as c from payroll_export_lines where run_id = '${run}'`)).map((r) => r.c)).toEqual([onPayroll.claim_id]);
    await fails(line(direct.claim_id, 80, true), /already reimbursed directly/);
    await fails(pay("fin", onPayroll.claim_id, 120, "TT-3"), /already on a payroll run/);
    await fails(rpc(U.fin, `expense_reopen($1,'Check again')`, [onPayroll.claim_id]), /already committed/);
    const positions = await db.asUser(U.emp2, async (q) => (await q(`select claim_id, payroll_position from claim_payroll_positions($1)`, [[onPayroll.claim_id, direct.claim_id, card.claim_id]])).rows);
    expect(Object.fromEntries(positions.map((r) => [r.claim_id, r.payroll_position]))).toEqual({ [onPayroll.claim_id]: "on_a_run_not_sent", [direct.claim_id]: "paid_directly", [card.claim_id]: "company_card" });
    await rpc(U.fin, `expense_reverse_payment($1,'Bank returned it')`, [paid]);
    expect((await view("emp2", direct.claim_id)).not_owed).toBeNull();
  });

  it("a settled project account holds the cost until Finance reopens it; an executive title alone cannot reopen", async () => {
    await admin(`insert into pbx_company_grants (user_id, company_id, capabilities) values ('${U.fin}', '${CO.ae}', '{finance}') on conflict do nothing;
      insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by, settlement_status, settlement_closed_at, settlement_closed_by)
      values ('${P.c}', '${CO.ae}', 'AED', 'F-003', 'Fictional Closed Job', '${U.pm}', 'closed', now(), '${U.fin}')`);
    const budget = (await admin<{ id: string }>(`select id from pbx_budgets where project_id = '${P.c}'`))[0]!.id;
    await admin(`insert into pbx_budget_versions (budget_id, company_id, project_id, kind, seq, status, total, created_by, decided_by, decided_at)
      values ('${budget}', '${CO.ae}', '${P.c}', 'original', 1, 'approved', 500, '${U.pm}', '${U.fin}', now())`);
    const x = await add("emp", { kind: "project", project_id: P.c, amount: 33 });
    await send("emp", x);
    await review("pm", x);
    await fails(clear("fin", x), /settled/);
    await fails(rpc(U.founder, `pbx_reopen_settlement($1,'Late receipt')`, [budget]), /Only Finance/);
    await rpc(U.fin, `pbx_reopen_settlement($1,'Late receipt from the closed job')`, [budget]);
    expect(await clear("fin", x)).toBe("cleared");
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
    await fails(pay("fin", x.claim_id, 64, "TT-9"), /already on a payroll run/);
    // what a payroll rejection does: the run is rejected and its source lines are released
    await admin(`update payroll_export_runs set status = 'rejected' where id = '${first}'; delete from payroll_export_lines where run_id = '${first}'`);
    await admin(`update employees set employment_status = 'terminated' where id = '${E.emp2}'`);
    expect((await view("fin", x.claim_id)).stage).toBe("cleared");
    await pay("fin", x.claim_id, 64, "TT-10");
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
    await pay("fin", x.claim_id, 17, "TT-17");
    const report = await rpc<Json>(U.fin, `rpt_report('reimbursements', $1::date - 30, $1::date + 1, jsonb_build_object('company', $2::text), 'screen', 500, 0)`, [today, CO.ae]);
    const text = JSON.stringify(report);
    expect(text).toContain("Reimbursed directly");
    // the final settlement's claim list no longer offers what was already paid
    const [fss] = await admin<{ v: string }>(`select fss_collect('${E.emp2}')::text as v`);
    expect(fss!.v).not.toContain(x.claim_id);
  });

  // ---------------------------------------------------------------- corrections after independent review
  const FIN_ONLY = async () => admin(`update user_roles set revoked_at = now() where user_id = '${U.finEmp}' and role = 'finance' and revoked_at is null`);
  const restoreFin = async () => admin(`insert into user_roles (user_id, role, company_id) values ('${U.finEmp}', 'finance', '${CO.ae}')`);
  const version = async (claim: string) => (await admin<{ v: number }>(`select version as v from expense_items where claim_id = '${claim}'`))[0]!.v;
  const at = async (claim: string) => ({ claim_id: claim, version: await version(claim) });
  const split = async (by: keyof typeof U, claim: string, parts: Json[]) => rpc(U[by], `expense_split($1,$2,$3::jsonb)`, [claim, await version(claim), JSON.stringify(parts)]);
  const approvedBudget = async (project: string, total: number, ref: string) => {
    await admin(`insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${project}', '${CO.ae}', '${ref}', 'Fictional ${ref}', 'internal', '${U.pm}', '${U.pm}') on conflict do nothing;
      insert into proj_project_members (project_id, user_id, role, added_at) values ('${project}', '${U.emp}', 'member', now() - interval '400 days'), ('${project}', '${U.emp2}', 'member', now() - interval '400 days') on conflict do nothing;
      insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by) values ('${project}', '${CO.ae}', 'AED', '${ref}', 'Fictional ${ref}', '${U.pm}') on conflict do nothing;
      insert into pbx_budget_versions (budget_id, company_id, project_id, kind, seq, status, total, created_by, decided_by, decided_at)
        select id, company_id, project_id, 'original', 1, 'approved', ${total}, '${U.pm}', '${U.fin}', now() from pbx_budgets where project_id = '${project}'`);
  };
  /** Runs `first`, keeps its transaction open until `second` is seen waiting for it, then commits: two real transactions, not two calls in a row. */
  async function overlapping(first: (q: any) => Promise<unknown>, firstUser: string | null, second: () => Promise<unknown>) { // eslint-disable-line @typescript-eslint/no-explicit-any
    let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
    let held!: () => void; const isHeld = new Promise<void>((r) => { held = r; });
    const body = async (q: any) => { const v = await first(q); held(); await gate; return v; }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const owner = async () => { // no signed-in user: the database owner's own transaction
      const c = await (db as any).pool.connect(); // eslint-disable-line @typescript-eslint/no-explicit-any
      try { await c.query("begin"); const v = await body(c.query.bind(c)); await c.query("commit"); return v; } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    };
    const a = firstUser ? db.asUserCommit(firstUser, body) : owner();
    await Promise.race([isHeld, a]);
    const b = second().then((v) => ({ ok: v }), (e: Error) => ({ error: e.message }));
    let waited = false;
    for (let i = 0; i < 100 && !waited; i++) {
      waited = (await admin<{ n: number }>(`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`))[0]!.n > 0;
      if (!waited) await new Promise((r) => setTimeout(r, 50));
    }
    go();
    return { first: await a, second: (await b) as { ok?: unknown; error?: string }, waited };
  }

  it("decisions are bound to what was shown: a re-split, a new conversion, a new job, a reopening and a replaced receipt stop older screens only", async () => {
    const A = randomUUID();
    await approvedBudget(A, 1000, "F-010");
    const x = await add("emp", { kind: "project", project_id: A, amount: 90 });
    await send("emp", x);
    await split("fin", x.claim_id, [{ project_id: A, amount: 60, covers: "Build" }, { amount: 30, covers: "Office" }]);
    const shown = await at(x.claim_id); // both checkers now see this
    await review("pm", shown);
    await split("fin", x.claim_id, [{ project_id: A, amount: 60, covers: "Build" }, { amount: 20, covers: "Office" }, { amount: 10, covers: "Parking" }]);
    const kept = await view("pm", x.claim_id);
    expect(kept.allocations.map((a: Json) => [Number(a.amount), a.verified_by])).toEqual([[60, "Fictional pm"]]); // unchanged part stays verified
    await fails(review("mgr", shown), /changed since/); // the other checker saw 30
    await split("fin", x.claim_id, [{ project_id: A, amount: 80, covers: "Build" }, { amount: 10, covers: "Parking" }]);
    await fails(review("pm", shown), /changed since/); // 60 on screen, 80 now
    expect((await view("pm", x.claim_id)).allocations.map((a: Json) => [Number(a.amount), a.verified_by])).toEqual([[80, null]]);
    await review("pm", await at(x.claim_id));
    await review("mgr", await at(x.claim_id));
    expect(await stage(x.claim_id)).toBe("waiting_finance");

    const beforeClear = await at(x.claim_id);
    expect(await clear("finEmp", beforeClear)).toBe("cleared");
    await rpc(U.finEmp, `expense_reopen($1,'Wrong cost centre suspected')`, [x.claim_id]);
    await fails(clear("finEmp", beforeClear, {}, "reject"), /changed since/);
    expect((await view("finEmp", x.claim_id)).events.find((e: Json) => e.action === "reopened by Finance").note).toMatch(/was cleared AED 90/);
    expect(await clear("finEmp", await at(x.claim_id))).toBe("cleared");

    // simultaneous approvals of the two parts: two overlapping transactions, one result each
    const y = await add("emp", { kind: "project", project_id: A, amount: 40 });
    await send("emp", y);
    await split("fin", y.claim_id, [{ project_id: A, amount: 30, covers: "Build" }, { amount: 10, covers: "Office" }]);
    const v = await at(y.claim_id);
    const both = await overlapping((q) => q(`select expense_review($1,$2,'approve')`, [y.claim_id, v.version]), U.pm, () => review("mgr", v));
    expect([both.waited, both.second]).toEqual([true, { ok: "waiting_finance" }]);
    expect((await admin(`select count(*)::int n from expense_events where claim_id = '${y.claim_id}' and action = 'purpose verified'`))[0]).toEqual({ n: 2 });
    expect(await review("pm", v)).toBe("waiting_finance"); // the exact retry: same answer, nothing added
    expect((await admin(`select count(*)::int n from expense_events where claim_id = '${y.claim_id}' and action = 'purpose verified'`))[0]).toEqual({ n: 2 });

    // a corrected date is counted from the first submission; adding a missing receipt keeps the payer's confirmation, replacing one does not keep the original check
    const late = await add("pm", { employee_id: E.emp, kind: "project", project_id: A, amount: 21, expense_date: await day(-16), no_receipt: true, missing_receipt_reason: "Lost for now" });
    await send("pm", late);
    await rpc(U.emp, `expense_confirm($1,$2,true)`, [late.claim_id, late.version]);
    expect((await view("fin", late.claim_id)).late_days).toBe(16);
    await clear("fin", await at(late.claim_id), { reason: "Check the date" }, "return");
    const edit = async (o: Json) => rpc(U.pm, `expense_save($1::jsonb)`, [JSON.stringify({ claim_id: late.claim_id, version: await version(late.claim_id), kind: "project", project_id: A, amount: 21, category: "travel", purpose: (await view("pm", late.claim_id)).purpose, ...o })]);
    const receipt = `${CO.ae}/${E.pm}/receipts/found.pdf`;
    const supplied = await edit({ expense_date: await day(-16), receipt_path: receipt });
    expect((await send("pm", supplied)).stage).toBe("waiting_finance"); // nothing to confirm again
    await rpc(U.fin, `expense_record_original($1,'Seen')`, [late.claim_id]);
    await clear("fin", await at(late.claim_id), { reason: "Wrong day" }, "return");
    const moved = await edit({ expense_date: await day(-15) });
    expect((await send("pm", moved)).stage).toBe("waiting_confirmation"); // a different day is a material change
    expect((await view("fin", late.claim_id)).late_days).toBeNull();
    expect((await view("fin", late.claim_id)).original_received_at).toBeNull();

    // a changed conversion on the same job
    const fx = await add("emp", { kind: "project", project_id: A, amount: 6, currency: "USD" });
    await send("emp", fx);
    await review("pm", await at(fx.claim_id));
    const convert = async (rate: number, version: number) => rpc(U.fin, `expense_convert($1,$2,$3,'Fictional card statement',$4,1)`, [fx.claim_id, version, rate, today]);
    await convert(3.6725, (await at(fx.claim_id)).version as number);
    const seenRate = await at(fx.claim_id);
    await convert(3.7, seenRate.version as number);
    await fails(clear("finEmp", seenRate), /changed since/);
    await fails(convert(3.75, seenRate.version as number), /changed since/);

    // a new job under the same project manager
    const B = randomUUID();
    await approvedBudget(B, 1000, "F-013");
    const unlisted = await add("helper", { kind: "project", job_reference: "Fictional unlisted job", amount: 12 });
    await send("helper", unlisted);
    await rpc(U.fin, `expense_route_job($1,$2,'Matched to the order')`, [unlisted.claim_id, A]);
    const onA = await at(unlisted.claim_id);
    await split("fin", unlisted.claim_id, [{ project_id: B, amount: 12, covers: "All of it" }]);
    await fails(review("pm", onA), /changed since/);
    expect((await view("fin", unlisted.claim_id)).allocations.map((a: Json) => a.verified_by)).toEqual([null]);

    // a replaced receipt after it was returned
    const receipts = (name: string) => `${CO.ae}/${E.emp}/receipts/${name}`;
    const re = await add("emp", { amount: 12.5, receipt_path: receipts("one.pdf") });
    await send("emp", re);
    await review("mgr", re);
    const old = await at(re.claim_id);
    await clear("fin", old, { reason: "Unreadable" }, "return");
    const fixed = await rpc(U.emp, `expense_save($1::jsonb)`, [JSON.stringify({ claim_id: re.claim_id, version: await version(re.claim_id), kind: "internal", amount: 12.5, category: "travel",
      purpose: (await view("emp", re.claim_id)).purpose, expense_date: today, receipt_path: receipts("two.pdf") })]);
    expect((await send("emp", fixed)).stage).toBe("waiting_review");
    await fails(review("mgr", old), /changed since/);
  });

  it("Finance cover: one explicitly authorised global CEO or CTO can clear; nobody with a hand in the case can, and a title alone gives nothing", async () => {
    await FIN_ONLY();
    await admin(`insert into pbx_company_grants (user_id, company_id, capabilities, note) values ('${U.founder}', '${CO.ae}', '{executive_approver}', 'fictional owner setup') on conflict do nothing`);
    const own = await add("fin", { amount: 31 });
    await send("fin", own);
    await review("mgr", own);
    let step = (await view("fin", own.claim_id)).step;
    expect([step.people, step.blocker]).toEqual([[], expect.stringMatching(/CEO or CTO as Finance cover/)]);
    await fails(clear("exec", own), /Another Finance person/); // the title alone
    const cover = (by: keyof typeof U, claim: string, who: string | null, until: string | null = today) => rpc(U[by], `expense_set_cover($1,$2,'Finance holder cannot decide this',$3)`, [claim, who, until]);
    await fails(cover("fin", own.claim_id, U.exec), /your own expense/);
    await fails(cover("hr", own.claim_id, U.mgr), /global CEO or CTO/);
    await fails(cover("hr", own.claim_id, U.exec, await day(-1)), /until which date/);
    await fails(cover("outsider", own.claim_id, U.exec), /HR or Finance/);
    await admin(`update user_roles set company_id = '${CO.sa}' where user_id = '${U.exec}' and role = 'cto'`);
    await fails(cover("hr", own.claim_id, U.exec), /global CEO or CTO/); // another company's CTO
    await admin(`update user_roles set company_id = null where user_id = '${U.exec}' and role = 'cto'`);
    expect((await rpc<Json[]>(U.hr, `(select jsonb_agg(to_jsonb(c)) from expense_cover_candidates($1) c)`, [own.claim_id])).map((c) => c.user_id).sort()).toEqual([U.exec, U.founder].sort());
    await cover("hr", own.claim_id, U.exec);
    expect(await queue("exec")).toContain(own.claim_id);
    // reminders reach whoever can act now, once each, also after the cover is changed
    const reminded = async (u: string) => (await admin<{ n: number }>(`select count(*)::int n from notifications where type = 'approval_reminder' and user_id = '${u}' and payload ->> 'claim_id' = '${own.claim_id}'`))[0]!.n;
    const run = () => admin(`select expense_run_reminders(now() + interval '6 days')`);
    await run(); await run();
    expect([await reminded(U.exec), await reminded(U.founder), await reminded(U.fin)]).toEqual([1, 0, 0]);
    await cover("hr", own.claim_id, U.founder);
    await run(); await run();
    expect([await reminded(U.exec), await reminded(U.founder)]).toEqual([1, 1]);
    await fails(clear("exec", own), /Another Finance person/); // withdrawn by the replacement
    await admin(`update expense_items set finance_cover_until = finance_cover_until - 2 where claim_id = '${own.claim_id}'`);
    await fails(clear("founder", own), /Another Finance person/); // expired
    await cover("hr", own.claim_id, U.founder);
    expect(await clear("founder", own)).toBe("cleared"); // the CEO alone is enough

    const second = await add("fin", { amount: 32 });
    await send("fin", second);
    await review("mgr", second);
    await cover("hr", second.claim_id, U.exec);
    expect(await clear("exec", second)).toBe("cleared"); // and so is the CTO alone

    // whoever gives an exception cannot also be the Finance cover, and a checker cannot give the exception
    const A = randomUUID();
    await approvedBudget(A, 10, "F-011");
    const big = await add("emp", { kind: "project", project_id: A, amount: 41.37 });
    await send("emp", big);
    await review("pm", big);
    expect(await clear("fin", big)).toBe("waiting_founder");
    await fails(rpc(U.pm, `expense_founder_decide($1,$2,true)`, [big.claim_id, big.version]), /independent authorised approver/);
    await rpc(U.founder, `expense_founder_decide($1,$2,true,'Agreed')`, [big.claim_id, big.version]);
    await fails(cover("hr", big.claim_id, U.founder), /already had a hand/);
    await fails(clear("founder", big), /Another Finance person/);
    expect(await clear("fin", big)).toBe("cleared");

    // a sole Finance person who divides a cost prepared it: the cover clears it
    const s = await add("emp", { amount: 50 });
    await send("emp", s);
    await split("fin", s.claim_id, [{ amount: 20, covers: "One" }, { amount: 30, covers: "Two" }]);
    await review("mgr", await at(s.claim_id));
    await fails(clear("fin", await at(s.claim_id)), /Another Finance person/);
    await admin(`insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'hr_admin', '${CO.ae}')`); // a later role does not erase what was done
    await fails(clear("fin", await at(s.claim_id)), /Another Finance person/);
    await admin(`delete from user_roles where user_id = '${U.fin}' and role = 'hr_admin'`);
    await cover("hr", s.claim_id, U.exec);
    expect(await clear("exec", await at(s.claim_id))).toBe("cleared");
    await restoreFin();
  });

  it("budget: the parts of one expense count together, two clearances take turns, and a partly linked cost keeps its remainder", async () => {
    const A = randomUUID();
    await approvedBudget(A, 100, "F-012");
    const two = await add("emp", { kind: "project", project_id: A, amount: 120 });
    await send("emp", two);
    await split("fin", two.claim_id, [{ project_id: A, amount: 60, covers: "Day one" }, { project_id: A, amount: 60, covers: "Day two" }]);
    await review("pm", await at(two.claim_id));
    expect((await view("finEmp", two.claim_id)).allocations.map((a: Json) => a.budget)).toEqual(["over", "over"]); // 120 against 100, not 60 twice
    expect(await clear("finEmp", await at(two.claim_id))).toBe("waiting_founder");
    await rpc(U.emp, `expense_withdraw($1)`, [two.claim_id]);

    const first = await add("emp", { kind: "project", project_id: A, amount: 60.01 });
    const rival = await add("emp2", { kind: "project", project_id: A, amount: 60.02 });
    for (const [by, x] of [["emp", first], ["emp2", rival]] as const) { await send(by, x); await review("pm", x); }
    const race = await overlapping((q) => q(`select expense_finance_decide($1,$2,'approve','{}'::jsonb) v`, [first.claim_id, first.version]), U.fin, () => clear("finEmp", rival));
    expect([race.waited, race.second]).toEqual([true, { ok: "waiting_founder" }]);
    expect([await stage(first.claim_id), await stage(rival.claim_id)]).toEqual(["cleared", "waiting_founder"]);
    await rpc(U.emp2, `expense_withdraw($1)`, [rival.claim_id]);

    // 40.01 of the 60.01 is linked into approved final expenses: 40.01 counts there and 20 stays counted here
    const budget = (await admin<{ id: string }>(`select id from pbx_budgets where project_id = '${A}'`))[0]!.id;
    const sub = (await admin<{ id: string }>(`insert into pbx_actual_submissions (budget_id, company_id, project_id, seq, created_by) values ('${budget}', '${CO.ae}', '${A}', 1, '${U.pm}') returning id`))[0]!.id;
    await admin(`insert into pbx_actual_rows (submission_id, budget_id, company_id, category_key, category_label, description, actual_amount, paid_via, claim_id, unplanned)
      values ('${sub}', '${budget}', '${CO.ae}', 'travel', 'Travel', 'Part of it', 40.01, 'existing_claim', '${first.claim_id}', true)`);
    await admin(`update pbx_actual_submissions set status = 'submitted' where id = '${sub}'`);
    await admin(`update pbx_actual_submissions set status = 'approved', decided_by = '${U.fin}', decided_at = now() where id = '${sub}'`);
    const costs = (await rpc<Json[]>(U.fin, `expense_project_costs($1)`, [A])).filter((c) => c.claim_id === first.claim_id);
    expect(costs.map((c) => [Number(c.amount), Number(c.counted), c.state])).toEqual([[60.01, 40.01, "cleared"]]);
    const next = await add("emp", { kind: "project", project_id: A, amount: 39.99 }); // 100 - 40.01 - 20.00
    await send("emp", next);
    expect((await admin<{ s: string }>(`select expense_budget_state('${next.claim_id}', 1) s`))[0]!.s).toBe("within");
    const over = await add("emp", { kind: "project", project_id: A, amount: 39.98 });
    await send("emp", over);
    expect((await admin<{ s: string }>(`select expense_budget_state('${over.claim_id}', 1) s`))[0]!.s).toBe("within"); // next is not cleared yet
    await review("pm", next);
    expect(await clear("fin", next)).toBe("cleared");
    expect((await admin<{ s: string }>(`select expense_budget_state('${over.claim_id}', 1) s`))[0]!.s).toBe("over");
  });

  it("owed and paid: proof for a payment, one effect when payment and payroll race, advances and company costs are never employee money", async () => {
    const x = await add("emp2", { amount: 71 });
    await send("emp2", x); await review("mgr", x); await clear("fin", x);
    const run = (await admin<{ id: string }>(`insert into payroll_export_runs (company_id, period_month, period_year, generated_by) values ('${CO.ae}', 3, 2033, '${U.fin}') returning id`))[0]!.id;
    const line = `insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
      values ('${run}', '${E.emp2}', 'reimbursement', 71, 'AED', 'reimbursement_claim', '${x.claim_id}', false, '${U.fin}')`;
    const race = await overlapping((q) => q(`select expense_record_payment($1,$2,71,'AED','TT-71',null,$3) v`, [x.claim_id, today, proof("fin", "TT-71")]), U.fin, () => admin(line));
    expect(race.waited).toBe(true);
    expect((await admin(`select (select count(*)::int from expense_payments where claim_id = '${x.claim_id}' and reversed_at is null) paid, (select count(*)::int from payroll_export_lines where source_reference_id = '${x.claim_id}') lines`))[0]).toEqual({ paid: 1, lines: 0 });
    expect(await pay("fin", x.claim_id, 71, "TT-71")).toBeTruthy();
    expect((await rpc<Json>(U.emp2, `expense_view($1)`, [x.claim_id])).payments.map((p: Json) => [p.payee, Number(p.amount), p.currency, p.reference])).toEqual([["Fictional emp2", 71, "AED", "TT-71"]]);
    const reviewer = await view("mgr", x.claim_id);
    expect([reviewer.payments, JSON.stringify(reviewer.events).includes("TT-71")]).toEqual([[], false]); // no payment reference for a checker

    // the other order: a payroll line that is written first stops the direct payment
    const y = await add("emp2", { amount: 72 });
    await send("emp2", y); await review("mgr", y); await clear("fin", y);
    const other = line.replace(x.claim_id, y.claim_id).replace(", 71,", ", 72,");
    const race2 = await overlapping(async (q) => q(`select 1 from reimbursement_claims where id = $1`, [y.claim_id]).then(() => admin(other)), null, () => pay("fin", y.claim_id, 72, "TT-72"));
    expect(race2.second.error).toMatch(/already on a payroll run/);

    // 100 advanced: 80 spent from it and 20 handed back creates nothing owed; 120 spent leaves only the 20 paid from the person's own pocket
    const fromAdvance = await add("emp2", { amount: 100.5, paid_by: "advance" });
    const excess = await add("emp2", { amount: 20.5 });
    const invoice = await add("emp2", { amount: 33.5, paid_by: "company_bill" });
    for (const c of [fromAdvance, excess, invoice]) { await send("emp2", c); await review("mgr", c); await clear("fin", c); }
    const positions = await db.asUser(U.emp2, async (q) => (await q(`select claim_id, payroll_position from claim_payroll_positions($1)`, [[fromAdvance.claim_id, excess.claim_id, invoice.claim_id]])).rows);
    expect(Object.fromEntries(positions.map((r) => [r.claim_id, r.payroll_position]))).toEqual({ [fromAdvance.claim_id]: "advance", [excess.claim_id]: "not_on_a_run", [invoice.claim_id]: "company_bill" });
    expect((await view("emp2", invoice.claim_id)).step.next).toMatch(/Billed to the company.*not tracked/);
    expect((await view("emp2", excess.claim_id)).step.next).toBe("Waiting for a payroll run to pick it up.");
    await fails(pay("fin", fromAdvance.claim_id, 100.5, "TT-100"), /own money/);

    // later evidence opens a review and changes nothing; a rejected expense can only start a new, linked one
    const added = `${CO.ae}/${E.emp2}/receipts/later.pdf`;
    const ev = await rpc<string>(U.emp2, `expense_add_evidence($1,$2,null,'The hotel sent a corrected folio')`, [x.claim_id, added]);
    expect(await rpc(U.emp2, `expense_add_evidence($1,$2,null,'The hotel sent a corrected folio')`, [x.claim_id, added])).toBe(ev);
    expect((await rpc<Json[]>(U.fin, `expense_my_queue()`)).find((r) => r.claim_id === x.claim_id)?.action).toBe("Review new evidence");
    expect([await stage(x.claim_id), (await admin(`select count(*)::int n from expense_payments where claim_id = '${x.claim_id}'`))[0]!.n]).toEqual(["cleared", 1]);
    await fails(rpc(U.emp2, `expense_resolve_evidence($1,'fine')`, [ev]), /independent Finance/);
    await rpc(U.fin, `expense_resolve_evidence($1,'Same total: no correction needed')`, [ev]);
    expect((await rpc<Json[]>(U.fin, `expense_my_queue()`)).map((r) => r.claim_id)).not.toContain(x.claim_id);
    expect((await admin(`select expense_object_kept('${added}') k, expense_object_kept('${proof("fin", "TT-71")}') p`))[0]).toEqual({ k: true, p: true });

    const no = await add("emp2", { amount: 44.4 });
    await send("emp2", no);
    await review("mgr", no, "reject", "No proof of the purchase");
    const again = await add("emp2", { amount: 44.4, linked_claim_id: no.claim_id, receipt_path: `${CO.ae}/${E.emp2}/receipts/proof-found.pdf` });
    await expect(add("emp2", { amount: 44.4, linked_claim_id: no.claim_id })).rejects.toThrow(/uq_expense_items_linked|duplicate key/);
    expect((await send("emp2", again)).stage).toBe("waiting_review");
    expect([await stage(no.claim_id), (await view("emp2", no.claim_id)).events.some((e: Json) => e.note === "No proof of the purchase")]).toEqual(["rejected", true]);
  });

  it("eligibility follows the date of the cost on the job's calendar; working for a company gives no other company's job", async () => {
    const [J, K] = [randomUUID(), randomUUID()];
    await admin(`insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${J}', '${CO.ae}', 'F-020', 'Fictional Ended Assignment', 'internal', '${U.pm}', '${U.pm}'), ('${K}', '${CO.sa}', 'F-021', 'Fictional Other Company Job', 'internal', '${U.pm2}', '${U.pm}');
      insert into proj_project_members (project_id, user_id, role, added_at, removed_at) values ('${J}', '${U.intern}', 'member', '2026-03-01T00:00:00Z', '2026-03-10T21:30:00Z');
      insert into proj_site_bookings (project_id, user_id, location, starts_at, ends_at, tz, state) values ('${J}', '${U.helper}', 'Fictional hall', '2026-04-04T20:30:00Z', '2026-04-04T21:30:00Z', 'Asia/Dubai', 'tentative')`);
    const may = async (u: string, d: string, p = J) => (await admin<{ m: boolean }>(`select expense_may_use_job('${u}', '${p}', '${d}') m`))[0]!.m;
    expect([await may(U.intern, "2026-02-28"), await may(U.intern, "2026-03-01"), await may(U.intern, "2026-03-11"), await may(U.intern, "2026-03-12")]).toEqual([false, true, true, false]); // removed 21:30 UTC is the 11th in Dubai
    expect([await may(U.helper, "2026-04-04"), await may(U.helper, "2026-04-05"), await may(U.helper, "2026-04-06")]).toEqual([false, true, false]); // 00:30 to 01:30 on the 5th
    expect(await may(U.fin, "2026-03-05", K)).toBe(false); // Finance of their own employer only
    const jobs = async (d: string) => db.asUser(U.intern, async (q) => (await q(`select reference from expense_jobs(null, $1)`, [d])).rows.map((r) => r.reference));
    expect(await jobs("2026-03-05")).toContain("F-020");
    expect(await jobs("2026-03-20")).not.toContain("F-020");
    const problem = (d: string) => rpc<string | null>(U.intern, `expense_row_problem(null,$1,$2)`, [J, d]);
    expect([await problem("2026-03-05"), await problem("2026-03-20")]).toEqual([null, expect.stringMatching(/not one that can be used for this date/)]);
    await fails(add("intern", { kind: "project", project_id: J, expense_date: "2026-03-20" }), /for this date/);
    const earlier = await add("intern", { kind: "project", project_id: J, expense_date: "2026-03-05" }); // sent today for a day they were on it
    expect((await send("intern", earlier)).stage).toBe("waiting_review");
    expect(await queue("pm")).toContain(earlier.claim_id);
    expect(await db.asUser(U.pm, async (q) => (await q(`select 1 from proj_project_members where project_id = $1 and user_id = $2 and removed_at is null`, [J, U.intern])).rows)).toEqual([]);
  });

  // What the older files prove for claims on the old route (they switch classification off), asserted here for the new route.
  it("new route: a deactivated person can neither act nor be acted for, direct writes are refused, and another company's Finance sees nothing", async () => {
    const x = await add("emp2", { kind: "project", project_id: P.a, amount: 61.19 });
    await send("emp2", x);
    const active = (u: string, on: boolean) => admin(`update profiles set is_active = ${on}, account_status = '${on ? "active" : "deactivated"}' where id = '${u}'`);
    await active(U.pm, false);
    await fails(review("pm", x), /active account/i);
    expect(await stage(x.claim_id)).toBe("waiting_review");                 // held where it is, nothing decided for anyone
    await active(U.pm, true);
    await active(U.emp2, false);
    await fails(rpc(U.emp2, `expense_withdraw($1)`, [x.claim_id]), /not|active/i);
    await fails(add("emp2", {}), /not|active/i);
    await active(U.emp2, true);
    // the claimant cannot write the claim, its line or its record directly
    for (const sql of [
      `update reimbursement_claims set status = 'approved' where id = '${x.claim_id}'`,
      `update reimbursement_claims set total_amount = 1 where id = '${x.claim_id}'`,
      `update reimbursement_claim_lines set amount = 1 where claim_id = '${x.claim_id}'`,
      `insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${x.claim_id}', 2, current_date, 'travel', 5)`,
      `delete from reimbursement_claims where id = '${x.claim_id}'`,
    ]) await db.asUserCommit(U.emp2, (q) => q(sql)).catch(() => undefined);
    expect((await admin(`select c.status, c.total_amount::float8 as t, count(l.*)::int as n, sum(l.amount)::float8 as s from reimbursement_claims c join reimbursement_claim_lines l on l.claim_id = c.id where c.id = '${x.claim_id}' group by c.id`))[0])
      .toMatchObject({ status: "submitted", n: 1, s: 61.19 });
    // Finance of another company
    await admin(`insert into user_roles (user_id, role, company_id) values ('${U.outsider}', 'finance', '${CO.sa}') on conflict do nothing`);
    await review("pm", x);
    expect(await view("outsider", x.claim_id)).toBeNull();
    await fails(clear("outsider", x), /not yours|cannot|not available|Another Finance person/i);
    expect(await stage(x.claim_id)).toBe("waiting_finance");
  });

  it("one set of records: released statement, exports, history, project costs and final settlement agree with an independent sum", async () => {
    const who = "stmt" as keyof typeof U;
    const S = randomUUID(); // its own job and budget, so earlier cases' spending cannot change the outcome
    U[who] = randomUUID(); E[who] = randomUUID();
    await admin(`insert into auth.users (id, email) values ('${U[who]}', 'stmt@example.test');
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional stmt' where id = '${U[who]}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id)
        values ('${E[who]}', '${U[who]}', 'X-stmt', '${CO.ae}', 'AE', 'Fictional', 'stmt', '2024-01-01', 'active', '${E.mgr}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U[who]}', '${CO.ae}', '{}')`);
    await approvedBudget(S, 1000, "F-090");
    await admin(`insert into proj_project_members (project_id, user_id, role, added_at) values ('${S}', '${U[who]}', 'member', now() - interval '400 days')`);
    const amounts = { payroll1: 40.1, direct: 25.2, card: 33.3, waiting: 11.4, payroll2: 50.5 };
    const made: Record<string, Json> = {};
    for (const [k, amount] of Object.entries(amounts)) {
      made[k] = await add(who, { kind: "project", project_id: S, amount, ...(k === "card" ? { paid_by: "company_card" } : {}) });
      await send(who, made[k]!);
      if (k === "waiting") continue;
      await review("pm", made[k]!);
      expect(await clear("fin", made[k]!)).toBe("cleared");
    }
    await pay("fin", made.direct!.claim_id, 25.2, "TT-ST");
    const sum = (keys: (keyof typeof amounts)[]) => Math.round(keys.reduce((t, k) => t + amounts[k], 0) * 100) / 100;
    const owedOnPayroll = sum(["payroll1", "payroll2"]); // 90.60

    const settlement = async () => (await admin<{ v: string }>(`select fss_collect('${E[who]}')::text as v`))[0]!.v;
    let fss = await settlement();
    expect(Object.fromEntries(Object.keys(amounts).map((k) => [k, fss.includes(made[k]!.claim_id)]))).toMatchObject({ payroll1: true, payroll2: true, direct: false, card: false });

    const run = randomUUID();
    await db.asUserCommit(U.hr, (q) => q(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 6, 2033, $3)`, [run, CO.ae, U.hr]));
    await db.asUserCommit(U.hr, (q) => q(`select count(*) from generate_payroll_export_lines($1)`, [run]));
    await admin(`update payroll_export_runs set status = 'approved', sent_at = now() where id = '${run}'`);
    const lines = await admin<{ a: string }>(`select amount::text as a from payroll_export_lines where run_id = '${run}' and employee_id = '${E[who]}' order by amount`);
    expect(lines.map((l) => Number(l.a))).toEqual([40.1, 50.5]);

    const report = async (by: keyof typeof U, name: string, from: string, to: string, format = "excel") =>
      rpc<Json>(U[by], `rpt_report($1, $2, $3, jsonb_build_object('employee', $4::text), $5)`, [name, from, to, E[who], format]);
    const paid = (r: Json) => (r.rows as Json[] ?? []).reduce((t, row) => t + Number(row.reimbursements ?? 0), 0);
    // not released yet: the employee's own export holds nothing of the run; Finance already sees it, marked as such
    expect((await report(who, "payroll", "2033-06-01", "2033-06-30")).rows ?? []).toEqual([]);
    const before = await report("fin", "payroll", "2033-06-01", "2033-06-30");
    expect([paid(before), (before.rows as Json[])[0]!.release]).toEqual([owedOnPayroll, "Not released"]);

    const state = await rpc<Json>(U.fin, `payroll_statement_state($1)`, [run]);
    expect(await rpc<Json>(U.fin, `payroll_release_statements($1,$2,$3::uuid[])`, [run, state.version, [E[who]]])).toMatchObject({ released: 1 });
    for (const format of ["excel", "pdf"]) expect(paid(await report(who, "payroll", "2033-06-01", "2033-06-30", format))).toBeCloseTo(owedOnPayroll, 2);
    expect(paid(await report("fin", "payroll", "2033-06-01", "2033-06-30"))).toBeCloseTo(owedOnPayroll, 2);

    // the reimbursements export: every record once, the same amounts as the person's own history
    const exported = (await report("fin", "reimbursements", await day(-30), await day(1))).rows as Json[];
    expect(exported.map((r) => Number(r.amount)).sort((a, b) => a - b)).toEqual(Object.values(amounts).sort((a, b) => a - b));
    const history = await rpc<Json[]>(U[who], `expense_list()`);
    expect(history.filter((r) => r.mine !== false).map((r) => Number(r.amount)).sort((a, b) => a - b)).toEqual(Object.values(amounts).sort((a, b) => a - b));
    // project actuals: every cost on the project in one state each, whoever paid it
    const costs = (await rpc<Json[]>(U.fin, `expense_project_costs($1)`, [S])).filter((c) => c.claimant === "Fictional stmt");
    expect(costs.reduce((t, c) => t + Number(c.amount), 0)).toBeCloseTo(sum(["payroll1", "payroll2", "direct", "card", "waiting"]), 2);
    expect(costs.filter((c) => c.state === "pending").map((c) => Number(c.amount))).toEqual([11.4]);
    // the final settlement names the sent run beside what is on it, so it is not paid again, and never lists what was settled another way
    const claims = (JSON.parse(await settlement()) as { claims: Json[] }).claims;
    const byId = new Map(claims.map((c) => [c.id, c]));
    for (const k of ["payroll1", "payroll2"]) expect(byId.get(made[k]!.claim_id)!.run).toMatchObject({ id: run, period_month: 6, period_year: 2033, status: "approved" });
    for (const k of ["direct", "card"]) expect(byId.has(made[k]!.claim_id)).toBe(false);
    expect((await admin(`select count(*)::int as n from report_download_log where actor = '${U[who]}' and report = 'payroll'`))[0]!.n).toBeGreaterThanOrEqual(3);
  });

  it("Finance cover: a CEO or CTO limited to one country is not a global one", async () => {
    const x = await add("emp", { amount: 71.27 });
    await send("emp", x); await review("mgr", x);
    await admin(`insert into user_roles (user_id, role, country_code) values ('${U.outsider}', 'cto', 'AE')`);
    const offered = async () => db.asUser(U.hr, async (q) => (await q(`select user_id from expense_cover_candidates($1)`, [x.claim_id])).rows.map((r) => r.user_id));
    expect(await offered()).toContain(U.exec);
    expect(await offered()).not.toContain(U.outsider);
    await fails(rpc(U.hr, `expense_set_cover($1,$2,'Country role only', $3::date)`, [x.claim_id, U.outsider, await day(2)]), /global CEO or CTO/);
    await fails(clear("outsider", x), /not yours|cannot|not available|Another Finance person/i);
  });

  /** A person with their own account, reporting to whoever is given, so their totals hold nothing from other cases. */
  async function person(name: string, manager: string | null) {
    const user = randomUUID(), employee = randomUUID();
    const key = name as keyof typeof U;
    U[key] = user; E[key] = employee;
    await admin(`insert into auth.users (id, email) values ('${user}', '${name}@example.test');
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional ${name}' where id = '${user}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id)
        values ('${employee}', '${user}', 'X-${name}', '${CO.ae}', 'AE', 'Fictional', '${name}', '2024-01-01', 'active', ${manager ? `'${manager}'` : "null"});
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${user}', '${CO.ae}', '{}')`);
    return key;
  }
  async function project(pm: keyof typeof U, members: (keyof typeof U)[], ref: string, total = 1000, currency = "AED") {
    const id = randomUUID();
    await admin(`insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${id}', '${CO.ae}', '${ref}', 'Fictional ${ref}', 'internal', '${U[pm]}', '${U[pm]}');
      ${[pm, ...members].map((m, i) => `insert into proj_project_members (project_id, user_id, role, added_at) values ('${id}', '${U[m]}', '${i === 0 ? "pm" : "member"}', now() - interval '400 days');`).join("")}
      insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by) values ('${id}', '${CO.ae}', '${currency}', '${ref}', 'Fictional ${ref}', '${U[pm]}');
      insert into pbx_budget_versions (budget_id, company_id, project_id, kind, seq, status, total, created_by, decided_by, decided_at)
        select b.id, b.company_id, b.project_id, 'original', 1, 'approved', ${total}, '${U[pm]}', '${U.fin}', now() from pbx_budgets b where b.project_id = '${id}'`);
    return id;
  }

  it("a reporting manager sees only the parts they check, once, and nothing where they check none (decision 19)", async () => {
    const boss = await person("boss", null), solo = await person("solo", E.mgr), both = await person("both", null), none = await person("none", null);
    await admin(`update employees set manager_id = '${E[boss]}' where id in ('${E[solo]}', '${E[both]}', '${E[none]}')`);
    const sixty = await project(boss, [solo, both], "F-S60"), thirty = await project("pm2", [solo, both, none], "F-S30"), other = await project("pm", [none], "F-S00");
    const make = async (who: keyof typeof U, parts: Json[]) => {
      const x = await add(who, { kind: "project", project_id: thirty, amount: 100 });
      await send(who, x);
      await split("fin", x.claim_id, parts);
      return x;
    };
    // one part only: 60 is the manager's job, the other 40 is someone else's
    const one = await make(solo, [{ project_id: sixty, amount: 60, covers: "Stand" }, { project_id: thirty, amount: 40, covers: "Transport" }]);
    // two parts: the job and, as the reporting manager, the overhead
    const two = await make(both, [{ project_id: sixty, amount: 60, covers: "Stand" }, { project_id: thirty, amount: 30, covers: "Transport" }, { amount: 10, covers: "Office" }]);
    // no part: two other managers' jobs
    const zero = await make(none, [{ project_id: other, amount: 60, covers: "Stand" }, { project_id: thirty, amount: 40, covers: "Transport" }]);

    const report = async (by: keyof typeof U, who: keyof typeof U, format = "screen", limit = 200, offset = 0) =>
      rpc<Json>(U[by], `rpt_report('reimbursements', $1, $2, jsonb_build_object('employee', $3::text), $4, $5, $6)`, [await day(-30), await day(1), E[who], format, limit, offset]);
    const shown = async (by: keyof typeof U, who: keyof typeof U) => {
      const r = await report(by, who);
      return { rows: (r.rows as Json[] ?? []).map((x) => [Number(x.amount), x.currency, x.status]), totals: (r.totals as Json[] ?? []).map((t) => [t.group, Number(t.values.amount)]) };
    };
    expect(await shown(boss, solo)).toEqual({ rows: [[60, "AED", "Submitted (your part)"]], totals: [["waiting for a decision (your part only)", 60]] });
    expect(await shown(boss, both)).toEqual({ rows: [[70, "AED", "Submitted (your part)"]], totals: [["waiting for a decision (your part only)", 70]] });
    expect(await shown(boss, none)).toEqual({ rows: [], totals: [] });
    expect((await report(boss, none)).total_rows ?? 0).toBe(0);
    expect(await shown("fin", both)).toEqual({ rows: [[100, "AED", "Submitted"]], totals: [["waiting for a decision", 100]] });
    expect(await shown(both, both)).toEqual({ rows: [[100, "AED", "Submitted"]], totals: [["waiting for a decision", 100]] });
    // team filter and paging count the scoped rows only; downloads are no wider than before
    const team = await rpc<Json>(U[boss], `rpt_report('reimbursements', $1, $2, jsonb_build_object('manager', $3::text), 'screen', 1, 1)`, [await day(-30), await day(1), E[boss]]);
    expect([team.total_rows, team.rows.length, (team.totals as Json[]).map((t) => Number(t.values.amount))]).toEqual([2, 1, [130]]);
    for (const format of ["excel", "pdf"]) expect((await report(boss, both, format)).refused).toBe(true);
    // the claim tables give away no split total to the team relationship; unsplit claims and company rights are as before
    const direct = async (by: keyof typeof U) => (await db.asUser(U[by], async (q) => (await q(
      `select c.id, (select count(*)::int from reimbursement_claim_lines l where l.claim_id = c.id) as lines from reimbursement_claims c where c.id = any($1::uuid[])`, [[one.claim_id, two.claim_id, zero.claim_id]])).rows));
    expect(await direct(boss)).toEqual([]);
    for (const by of ["fin", "hr"] as const) expect((await direct(by)).length).toBe(3);
    expect((await direct(both)).map((r) => r.id)).toEqual([two.claim_id]);
    const whole = await add(solo, { amount: 17 });
    await send(solo, whole);
    expect((await db.asUser(U[boss], async (q) => (await q(`select total_amount from reimbursement_claims where id = $1`, [whole.claim_id])).rows)).length).toBe(1);
    // a part in another currency stays in that currency: no conversion is made up
    const usd = await add(both, { kind: "project", project_id: sixty, amount: 9, currency: "USD" });
    await send(both, usd);
    await split("fin", usd.claim_id, [{ project_id: sixty, amount: 5, covers: "Stand" }, { project_id: thirty, amount: 4, covers: "Transport" }]);
    expect((await report(boss, both)).rows.map((x: Json) => [Number(x.amount), x.currency])).toContainEqual([5, "USD"]);
  });

  it("the Finance preparer keeps the preparation controls and can never clear; one eligible cover clears once", async () => {
    await FIN_ONLY();
    const claimant = await person("fx", E.mgr);
    const eur = await project("pm", [claimant], "F-EUR", 1000, "EUR"), aed = await project("pm2", [claimant], "F-AED");
    const x = await add(claimant, { kind: "project", project_id: eur, amount: 100, currency: "USD" });
    await send(claimant, x);
    await split("fin", x.claim_id, [{ project_id: eur, amount: 60, covers: "Stand" }, { project_id: aed, amount: 40, covers: "Transport" }]);
    let v = await view("fin", x.claim_id);
    expect([v.can.convert, v.can.split, v.can.clear]).toEqual([true, true, false]); // still waiting for the project managers
    await review("pm", await at(x.claim_id));
    await review("pm2", await at(x.claim_id));
    v = await view("fin", x.claim_id);
    expect([v.stage, v.can.convert, v.can.clear]).toEqual(["waiting_finance", true, false]);
    expect(v.step.next).toMatch(/rate is recorded first/);
    expect((await rpc<Json[]>(U.fin, `expense_my_queue()`)).find((r) => r.claim_id === x.claim_id)?.action).toBe("Record the rate");
    const seq = (i: number) => v.allocations[i].seq as number;
    const rate = async (r: number, s: number | null) => rpc(U.fin, `expense_convert($1,$2,$3,'Fictional card statement',$4,$5)`, [x.claim_id, await version(x.claim_id), r, today, s]);
    await rate(3.6725, null);
    await rate(0.91, seq(0));
    await rate(3.6725, seq(1));
    v = await view("fin", x.claim_id); // the refresh
    expect([v.can.convert, v.can.clear, v.allocations.map((a: Json) => Number(a.project_amount))]).toEqual([true, false, [54.6, 146.9]]);
    await rate(0.92, seq(0)); // a correction, still by the same preparer
    await fails(clear("fin", await at(x.claim_id)), /did not split|Another Finance person|prepared|not the person/i);
    await rpc(U.fin, `expense_set_cover($1,$2,'The preparer cannot clear',$3)`, [x.claim_id, U.exec, today]);
    for (const m of ["pm", "pm2"] as const) await review(m, await at(x.claim_id)).catch(() => undefined);
    expect(await queue("exec")).toContain(x.claim_id);
    v = await view("exec", x.claim_id);
    expect([v.can.clear, v.can.convert]).toEqual([true, true]);
    const seen = await at(x.claim_id);
    expect(await clear("exec", seen)).toBe("cleared");
    expect(await clear("exec", seen)).toBe("cleared");
    expect((await admin<{ n: number }>(`select count(*)::int n from expense_events where claim_id = '${x.claim_id}' and action like 'cleared%'`))[0]!.n).toBe(1);
  });

  it("unused uploads: an interrupted save is offered after an hour, a shared or linked file never, and repeating the cleanup changes nothing", async () => {
    const who = await person("files", E.mgr);
    const path = (n: string) => `${CO.ae}/${E[who]}/receipts/${n}`;
    const put = (n: string, age = "2 hours") => admin(`insert into storage.objects (bucket_id, name, created_at) values ('receipts', '${path(n)}', now() - interval '${age}')`);
    const unused = async (by: keyof typeof U = who) => (await rpc<Json[]>(U[by], `expense_unused_uploads()`)).map((u) => u.path);
    const discard = (n: string, recovery = true, by: keyof typeof U = who) => rpc<boolean>(U[by], `expense_discard_upload($1,$2)`, [path(n), recovery]);
    for (const n of ["interrupted.pdf", "linked.pdf", "shared.pdf"]) await put(n);
    await put("in-flight.pdf", "1 minute");
    await add(who, { receipt_path: path("linked.pdf") }); // a saved draft
    const batch = await rpc<Json>(U[who], `expense_batch_save(null, null, null, 'import', 'fictional.csv', $1::jsonb)`, [JSON.stringify([
      { key: "a", uploadedPath: path("shared.pdf") }, { key: "b", uploadedPath: path("shared.pdf") }, { key: "c", uploadedPath: path("in-flight.pdf") }])]);
    expect(await unused()).toEqual([path("interrupted.pdf")]);
    expect(await unused("emp")).not.toContain(path("interrupted.pdf"));
    expect(await discard("interrupted.pdf", true, "emp")).toBe(false); // not theirs
    expect([await discard("linked.pdf"), await discard("shared.pdf"), await discard("in-flight.pdf", false)]).toEqual([false, false, false]);
    // one row gives the shared file up: the other still holds it
    await rpc(U[who], `expense_batch_save($1, $2, null, 'import', 'fictional.csv', $3::jsonb)`, [batch.id, batch.version, JSON.stringify([{ key: "b", uploadedPath: path("shared.pdf") }, { key: "c", uploadedPath: path("in-flight.pdf") }])]);
    expect(await discard("shared.pdf")).toBe(false);
    expect([await discard("interrupted.pdf"), await discard("interrupted.pdf")]).toEqual([true, true]);
    // the interrupted save retried late cannot link a file that is being removed; choosing the file again can
    await fails(add(who, { receipt_path: path("interrupted.pdf") }), /removed as unused/);
    await admin(`delete from storage.objects where name = '${path("interrupted.pdf")}'`);
    expect(await unused()).toEqual([]);
    await put("interrupted.pdf", "0 seconds");
    await add(who, { receipt_path: path("interrupted.pdf") });
    // giving up the import frees its files, once
    const seen = (await rpc<Json[]>(U[who], `expense_batch_list()`))[0]!.version as number;
    const freed = await rpc<string[]>(U[who], `expense_batch_discard($1,$2)`, [batch.id, seen]);
    expect(freed.sort()).toEqual([path("in-flight.pdf"), path("shared.pdf")]);
    await fails(rpc(U[who], `expense_batch_discard($1,$2)`, [batch.id, seen]), /changed in another tab/);
    expect([await discard("shared.pdf", false), await discard("in-flight.pdf", false)]).toEqual([true, true]);
    expect(await rpc<Json[]>(U[who], `expense_batch_list()`)).toEqual([]);
    await fails(db.asUser(U[who], (q) => q(`select * from expense_discarded_uploads`)), /permission denied/);
  });

  it("an import is discarded only in the version its owner saw: newer rows and receipts stay", async () => {
    const who = await person("tabs", E.mgr);
    const path = (n: string) => `${CO.ae}/${E[who]}/receipts/${n}`;
    for (const n of ["tab-a.pdf", "tab-b.pdf"]) await admin(`insert into storage.objects (bucket_id, name, created_at) values ('receipts', '${path(n)}', now() - interval '2 hours')`);
    const save = (id: string | null, version: number | null, rows: Json[]) => rpc<Json>(U[who], `expense_batch_save($1, $2, null, 'import', 'fictional.csv', $3::jsonb)`, [id, version, JSON.stringify(rows)]);
    const list = () => rpc<Json[]>(U[who], `expense_batch_list()`);
    const first = await save(null, null, [{ key: "a", uploadedPath: path("tab-a.pdf") }]);
    const seenByA = (await list())[0]!.version as number;
    await save(first.id as string, first.version as number, [{ key: "a", uploadedPath: path("tab-a.pdf") }, { key: "b", uploadedPath: path("tab-b.pdf") }]); // tab B
    const discard = (version: number, by: keyof typeof U = who) => rpc<string[]>(U[by], `expense_batch_discard($1,$2)`, [first.id, version]);
    await fails(discard(seenByA), /changed in another tab/);
    const latest = (await list())[0]!;
    expect(latest.rows).toBe(2);
    expect((await rpc<Json>(U[who], `expense_batch_get($1)`, [first.id])).rows.map((r: Json) => r.key)).toEqual(["a", "b"]);
    expect(await rpc<boolean>(U[who], `expense_discard_upload($1,false)`, [path("tab-b.pdf")])).toBe(false);
    await fails(discard(latest.version as number, "emp"), /not found/);
    await fails(rpc(U[who], `expense_batch_discard($1)`, [first.id]), /does not exist/);
    expect((await discard(latest.version as number)).sort()).toEqual([path("tab-a.pdf"), path("tab-b.pdf")]);
    // a repeat of either request leaves a newer import alone
    const next = await save(null, null, [{ key: "c", note: "newer" }]);
    await fails(discard(latest.version as number), /changed in another tab/);
    expect((await list()).map((b) => b.id)).toEqual([next.id]);
  });

  const actualsFor = async (pm: keyof typeof U, budget: string, lines: Json[], submission?: string) => {
    const sub = submission ?? (await rpc<string>(U[pm], `pbx_start_actuals($1)`, [budget]));
    const [category] = await admin<{ id: string }>(`select id from pbx_categories where is_active and company_id is null order by id limit 1`);
    const [{ v }] = await admin<{ v: number }>(`select row_version as v from pbx_actual_submissions where id = '${sub}'`) as [{ v: number }];
    const next = await rpc<number>(U[pm], `pbx_save_actuals_draft($1,$2,$3::jsonb,$4::jsonb)`, [sub, v, JSON.stringify({ complete_confirmed: true, variance_note: "Fictional difference" }),
      JSON.stringify(lines.map((l) => ({ category_id: category!.id, description: "Fictional spend", ...l })))]);
    await rpc(U[pm], `pbx_submit_actuals($1,$2,$3)`, [sub, next, randomUUID()]);
    await rpc(U.fin, `pbx_decide_actuals($1,'approve')`, [sub]);
    return sub;
  };
  const budgetOf = async (projectId: string) => (await admin<{ id: string }>(`select id from pbx_budgets where project_id = '${projectId}'`))[0]!.id;
  const settled = async (budget: string) => (await admin<{ f: Json }>(`select pbx_settlement_figures('${budget}') as f`))[0]!.f;
  const fund = (budget: string, who: keyof typeof U, amount: number) => rpc(U.fin, `pbx_record_funding($1,$2,$3,$4,'cash',null,null,null,$5)`, [budget, U[who], today, amount, randomUUID()]);
  const close = async (budget: string) => { await rpc(U.fin, `pbx_record_receipts($1,'received')`, [budget]); await rpc(U.fin, `pbx_close_settlement($1)`, [budget]); };

  it("advance 100, spent 80, returned 20: nothing outstanding and nothing for payroll; a late cost reopens, clears and closes again", async () => {
    const holder = await person("adv", E.mgr);
    const job = await project(holder, [], "F-ADV", 100);
    const budget = await budgetOf(job);
    await fund(budget, holder, 100);
    const receipt = await add(holder, { kind: "project", project_id: job, amount: 80, paid_by: "advance" });
    await send(holder, receipt);
    expect(await clear("fin", await at(receipt.claim_id))).toBe("cleared");
    const actuals = await actualsFor(holder, budget, [{ actual_amount: "80", paid_via: "advance", paid_by_user_id: U[holder], claim_id: receipt.claim_id }]);
    await rpc(U.fin, `pbx_record_payment($1,'return',$2,20,$3,'cash','RET-1',null,$4)`, [budget, U[holder], today, randomUUID()]);
    let f = await settled(budget);
    expect([f.advance_spent, f.returned, f.advance_to_return, f.reimbursement_owed, f.reimbursement_outstanding].map(Number)).toEqual([80, 20, 0, 0, 0]);
    await fails(rpc(U.fin, `pbx_record_payment($1,'reimbursement',$2,1,$3,'cash','X-1',null,$4)`, [budget, U[holder], today, randomUUID()]), /more than the reimbursement still owed/);
    const costs = async () => (await rpc<Json[]>(U.fin, `expense_project_costs($1)`, [job])).map((c) => [Number(c.amount), Number(c.counted), c.state]);
    expect(await costs()).toEqual([[80, 80, "in_final_expenses"]]); // the receipt and the advance line are one spend
    expect((await admin(`select 1 from reimbursement_claims c where c.id = '${receipt.claim_id}' and claim_not_owed_reason(c.id) = 'advance'`)).length).toBe(1);
    await close(budget);

    const late = await add(holder, { kind: "project", project_id: job, amount: 7 });
    await send(holder, late);
    await fails(clear("fin", await at(late.claim_id)), /settled/);
    await rpc(U.fin, `pbx_reopen_settlement($1,'A late fictional receipt')`, [budget]);
    expect(await clear("fin", await at(late.claim_id))).toBe("cleared");
    await rpc(U.fin, `pbx_return_approved_actuals($1,'Add the late cost')`, [actuals]);
    const revised = await rpc<string>(U[holder], `pbx_revise_actuals($1)`, [actuals]);
    await actualsFor(holder, budget, [{ actual_amount: "80", paid_via: "advance", paid_by_user_id: U[holder], claim_id: receipt.claim_id }, { actual_amount: "7", paid_via: "existing_claim", claim_id: late.claim_id }], revised);
    f = await settled(budget);
    expect([f.advance_to_return, f.reimbursement_outstanding].map(Number)).toEqual([0, 0]);
    await close(budget);
    expect((await admin<{ s: string }>(`select settlement_status as s from pbx_budgets where id = '${budget}'`))[0]!.s).toBe("closed");
  });

  /** An advance holder on their own job with an approved budget, and receipts paid from that advance. */
  const advanceJob = async (tag: string, budgetTotal: number) => {
    const holder = await person(tag, E.mgr);
    const job = await project(holder, [], `F-${tag.toUpperCase()}`, budgetTotal);
    const budget = await budgetOf(job);
    await fund(budget, holder, 500);
    const receipt = async (amount: number, o: Json = {}) => {
      const x = await add(holder, { kind: "project", project_id: job, amount, paid_by: "advance", ...o });
      await send(holder, x, "Two separate fictional purchases");
      return x;
    };
    const line = (amount: number, claim_id: string | null = null) => ({ actual_amount: String(amount), paid_via: "advance", paid_by_user_id: U[holder], claim_id });
    const linked = async () => (await admin<{ c: string | null; a: string }>(`select r.claim_id as c, r.actual_amount::text as a from pbx_actual_rows r
      join pbx_actual_submissions s on s.id = r.submission_id where s.budget_id = '${budget}' and s.status <> 'returned' and r.actual_amount > 0 order by r.actual_amount, r.claim_id`)).map((r) => [r.c, Number(r.a)]);
    const costs = async (claim: string) => (await rpc<Json[]>(U.fin, `expense_project_costs($1)`, [job])).filter((c) => c.claim_id === claim)
      .map((c) => [c.currency, Number(c.amount), Number(c.counted), c.state, c.budget]);
    return { holder, job, budget, receipt, line, linked, costs };
  };

  it("one advance purchase is one demand on the budget, whether the final expenses are approved before or after clearance", async () => {
    const t = await advanceJob("once", 100);
    const x = await t.receipt(80);
    await actualsFor(t.holder, t.budget, [t.line(80, x.claim_id)]); // approved before the receipt is cleared
    expect(await t.linked()).toEqual([[x.claim_id, 80]]);
    expect((await view("fin", x.claim_id)).allocations[0].budget).toBe("within");
    expect(await clear("fin", await at(x.claim_id))).toBe("cleared");
    expect(await t.costs(x.claim_id)).toEqual([["AED", 80, 80, "in_final_expenses", "within"]]);
    await rpc(U.fin, `pbx_record_payment($1,'return',$2,420,$3,'cash','RET-2',null,$4)`, [t.budget, U[t.holder], today, randomUUID()]);
    const f = await settled(t.budget);
    expect([f.advance_spent, f.advance_to_return, f.reimbursement_owed].map(Number)).toEqual([80, 0, 0]);
    const run = randomUUID();
    await db.asUserCommit(U.hr, (q) => q(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 10, 2033, $3)`, [run, CO.ae, U.hr]));
    await db.asUserCommit(U.hr, (q) => q(`select count(*) from generate_payroll_export_lines($1)`, [run]));
    expect(await admin(`select 1 from payroll_export_lines where source_reference_id = '${x.claim_id}'`)).toEqual([]);
  });

  it("an advance line never takes a receipt nobody chose: two purchases of one amount are two demands", async () => {
    const t = await advanceJob("two", 100);
    const x = await t.receipt(80);
    await actualsFor(t.holder, t.budget, [t.line(80)]); // recorded as a separate purchase
    expect(await t.linked()).toEqual([[null, 80]]);
    await fails(clear("fin", await at(x.claim_id)), /already show a payment of this amount/);
    expect((await view("fin", x.claim_id)).actual_match).toBe(true);
    expect(await clear("fin", await at(x.claim_id), { match_note: "Two different fictional purchases" })).toBe("waiting_founder");
    expect(await t.costs(x.claim_id)).toEqual([["AED", 80, 0, "pending", "over"]]);
  });

  it("of two receipts that tie, the one chosen is the one linked, and a partial link leaves only the rest to count", async () => {
    const t = await advanceJob("tie", 200);
    const first = await t.receipt(80), later = await t.receipt(80, { expense_date: await day(0) });
    const sub = await actualsFor(t.holder, t.budget, [t.line(80, later.claim_id), t.line(50, first.claim_id)]);
    expect(await t.linked()).toEqual([[first.claim_id, 50], [later.claim_id, 80]]);
    const separate = { match_note: "Two separate fictional purchases" };
    expect(await clear("fin", await at(first.claim_id), separate)).toBe("cleared"); // 130 approved + the 30 left of this one = 160 of 200
    expect(await clear("fin", await at(later.claim_id), separate)).toBe("cleared");
    expect(await t.costs(first.claim_id)).toEqual([["AED", 80, 50, "cleared", "within"]]);
    await rpc(U.fin, `pbx_return_approved_actuals($1,'Correct the fictional lines')`, [sub]);
    await rpc(U[t.holder], `pbx_revise_actuals($1)`, [sub]); // the links are carried into the correction
    expect((await t.linked()).sort()).toEqual([[first.claim_id, 50], [later.claim_id, 80]].sort());
  });

  it("a link must be the right receipt: not a grouped amount, another person's, an own-money one, or one without its rate", async () => {
    const t = await advanceJob("bad", 1000);
    const x = await t.receipt(80);
    const usd = await t.receipt(20, { currency: "USD" });
    const own = await add(t.holder, { kind: "project", project_id: t.job, amount: 33 });
    await send(t.holder, own);
    const other = await advanceJob("oth", 1000);
    const theirs = await other.receipt(80);
    const save = (l: Json) => actualsFor(t.holder, t.budget, [l]);
    await fails(save(t.line(160, x.claim_id)), /more than that receipt/);
    await fails(save(t.line(80, theirs.claim_id)), /not one of this project|not charged to this project/);
    await fails(save(t.line(33, own.claim_id)), /paid from the advance/);
    await fails(save(t.line(20, usd.claim_id)), /rate/i);
    await fails(save({ actual_amount: "80", paid_via: "existing_claim", claim_id: x.claim_id }), /advance line/);
    const offered = await rpc<Json[]>(U[t.holder], `expense_advance_receipts($1)`, [t.job]);
    expect(offered.map((r) => [r.claim_id, r.amount === null ? null : Number(r.amount)]).sort()).toEqual([[x.claim_id, 80], [usd.claim_id, null]].sort());
    expect(await rpc(U.outsider, `expense_advance_receipts($1)`, [t.job])).toBeNull();
  });

  it("advance 100, spent 120: the personal 20 is one claim, settled once", async () => {
    const holder = await person("over", E.mgr);
    const job = await project(holder, [], "F-OVR", 200);
    const budget = await budgetOf(job);
    await fund(budget, holder, 100);
    const excess = await add(holder, { kind: "project", project_id: job, amount: 20 });
    await send(holder, excess);
    expect(await clear("fin", await at(excess.claim_id))).toBe("cleared");
    await actualsFor(holder, budget, [{ actual_amount: "100", paid_via: "advance", paid_by_user_id: U[holder] }, { actual_amount: "20", paid_via: "existing_claim", claim_id: excess.claim_id }]);
    const f = await settled(budget);
    expect([f.approved_actual_total, f.advance_spent, f.existing_claim_spent, f.advance_to_return, f.reimbursement_owed].map(Number)).toEqual([120, 100, 20, 0, 0]);
    await fails(rpc(U.fin, `pbx_record_payment($1,'reimbursement',$2,20,$3,'cash','X-2',null,$4)`, [budget, U[holder], today, randomUUID()]), /more than the reimbursement still owed/);
    const run = randomUUID();
    await db.asUserCommit(U.hr, (q) => q(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, 7, 2033, $3)`, [run, CO.ae, U.hr]));
    await db.asUserCommit(U.hr, (q) => q(`select count(*) from generate_payroll_export_lines($1)`, [run]));
    expect((await admin<{ a: string }>(`select amount::text a from payroll_export_lines where run_id = '${run}' and employee_id = '${E[holder]}'`)).map((l) => Number(l.a))).toEqual([20]);
    await fails(pay("fin", excess.claim_id, 20, "TT-OVR"), /payroll/i);
    await close(budget);
  });

  it("the payroll generator and a direct reimbursement of the same claim take turns: it is paid one way only", async () => {
    for (const [first, month] of [["direct", 8], ["payroll", 9]] as const) {
      const holder = await person(`race${month}`, E.mgr);
      const x = await add(holder, { amount: 55 + month });
      await send(holder, x);
      await review("mgr", x);
      expect(await clear("fin", await at(x.claim_id))).toBe("cleared");
      const run = randomUUID();
      await db.asUserCommit(U.hr, (q) => q(`insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, 2033, $4)`, [run, CO.ae, month, U.hr]));
      const generate = () => db.asUserCommit(U.hr, (q) => q(`select count(*) from generate_payroll_export_lines($1)`, [run]));
      const direct = () => pay("fin", x.claim_id, 55 + month, `TT-R${month}`);
      const result = first === "direct"
        ? await overlapping((q) => q(`select expense_record_payment($1,$2,$3,'AED',$4,null,$5)`, [x.claim_id, today, 55 + month, "TT-R8", proof("fin", "TT-R8")]), U.fin, generate)
        : await overlapping((q) => q(`select count(*) from generate_payroll_export_lines($1)`, [run]), U.hr, direct);
      expect(result.waited).toBe(true);
      const lines = (await admin<{ n: number }>(`select count(*)::int n from payroll_export_lines where source_reference_id = '${x.claim_id}'`))[0]!.n;
      const payments = (await admin<{ n: number }>(`select count(*)::int n from expense_payments where claim_id = '${x.claim_id}'`))[0]!.n;
      expect([lines, payments]).toEqual(first === "direct" ? [0, 1] : [1, 0]);
    }
  });

  it("a new project manager takes over the review and its reminder; a job of another company the claimant works on is reviewed there and cleared once here", async () => {
    const holder = await person("moved", E.mgr);
    const job = await project("pm", [holder], "F-MOV");
    await admin(`insert into proj_project_members (project_id, user_id, role, added_at) values ('${job}', '${U.pm2}', 'member', now() - interval '400 days')`);
    const x = await add(holder, { kind: "project", project_id: job, amount: 13 });
    await send(holder, x);
    const reminded = async (u: string) => (await admin<{ n: number }>(`select count(*)::int n from notifications where type = 'approval_reminder' and user_id = '${u}' and payload ->> 'claim_id' = '${x.claim_id}'`))[0]!.n;
    await admin(`update proj_project_members set role = 'member' where project_id = '${job}' and user_id = '${U.pm}';
      update proj_project_members set role = 'pm' where project_id = '${job}' and user_id = '${U.pm2}';
      update proj_projects set pm_user_id = '${U.pm2}' where id = '${job}'`);
    await admin(`select expense_run_reminders(now() + interval '6 days')`);
    expect([await reminded(U.pm), await reminded(U.pm2)]).toEqual([0, 1]);
    await fails(review("pm", await at(x.claim_id)), /not yours to review/);
    expect(await review("pm2", await at(x.claim_id))).toBe("waiting_finance");

    const abroad = randomUUID();
    const lead = await person("lead", null);
    await admin(`update employees set company_id = '${CO.sa}', country_code = 'SA' where id = '${E[lead]}';
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U[lead]}', '${CO.sa}', '{}'), ('${U[holder]}', '${CO.sa}', '{}') on conflict do nothing;
      insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${abroad}', '${CO.sa}', 'F-SAX', 'Fictional abroad', 'internal', '${U[lead]}', '${U[lead]}');
      insert into proj_project_members (project_id, user_id, role, added_at) values ('${abroad}', '${U[lead]}', 'pm', now() - interval '400 days'), ('${abroad}', '${U[holder]}', 'member', now() - interval '400 days');
      insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by) values ('${abroad}', '${CO.sa}', 'AED', 'F-SAX', 'Fictional abroad', '${U[lead]}');
      insert into pbx_budget_versions (budget_id, company_id, project_id, kind, seq, status, total, created_by, decided_by, decided_at)
        select id, company_id, project_id, 'original', 1, 'approved', 500, '${U[lead]}', '${U.fin}', now() from pbx_budgets where project_id = '${abroad}'`);
    const y = await add(holder, { kind: "project", project_id: abroad, amount: 14 });
    await send(holder, y);
    expect(await review(lead, await at(y.claim_id))).toBe("waiting_finance");
    expect(await clear("fin", await at(y.claim_id))).toBe("cleared");
    expect((await admin<{ n: number }>(`select count(*)::int n from expense_events where claim_id = '${y.claim_id}' and action like 'cleared%'`))[0]!.n).toBe(1);
  });

  // A former employee who paid with their own money is reimbursed without being rehired and without getting access back.
  describe("former payer", () => {
    const GONE = { user: randomUUID(), emp: randomUUID(), job: randomUUID(), checker: randomUUID() };
    const offline = (by: keyof typeof U, x: Json, how = "Confirmed by phone today, signed slip kept in the file", version = x.version) =>
      rpc<string>(U[by], `expense_confirm_offline($1,$2,$3)`, [x.claim_id, version, how]);
    const lookup = async (by: keyof typeof U, q: string | null) => (await db.asUserCommit(U[by], (c) => c(`select employee_id, name from expense_colleagues($1)`, [q]))).rows as Json[];
    const account = (status: "active" | "deactivated") => db.seed(`update profiles set account_status = '${status}', is_active = ${status === "active"} where id = '${GONE.user}'`);
    const employment = (ended: number | null) => db.seed(ended === null
      ? `update employees set employment_status = 'active', termination_date = null where id = '${GONE.emp}'`
      : `update employees set employment_status = 'terminated', termination_date = leave_local_today('AE') + ${ended} where id = '${GONE.emp}'`);
    const leave = async () => { await employment(-10); await account("deactivated"); };
    const comeBack = async () => { await employment(null); await account("active"); };
    const enter = async (by: keyof typeof U, o: Json = {}) => add(by, { kind: "project", project_id: GONE.job, employee_id: GONE.emp, expense_date: await day(-15), ...o });

    beforeAll(async () => {
      await db.seed(`
        insert into auth.users (id, email) values ('${GONE.user}', 'gone@example.test');
        update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Gone' where id = '${GONE.user}';
        insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id)
          values ('${GONE.emp}', '${GONE.user}', 'X-gone', '${CO.ae}', 'AE', 'Fictional', 'Gone', '2024-01-01', 'active', '${E.mgr}');
        insert into auth.users (id, email) values ('${GONE.checker}', 'checker@example.test');
        update profiles set is_active = true, account_status = 'active', full_name = 'Fictional checker' where id = '${GONE.checker}';
        insert into user_roles (user_id, role, company_id) values ('${GONE.checker}', 'finance', '${CO.ae}');
        insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${GONE.job}', '${CO.ae}', 'F-009', 'Fictional Farewell', 'internal', '${U.pm}', '${U.pm}');
        insert into proj_project_members (project_id, user_id, role) values ('${GONE.job}', '${U.pm}', 'pm'), ('${GONE.job}', '${GONE.user}', 'member');
        insert into pbx_budgets (project_id, company_id, currency, project_reference, project_name, created_by) values ('${GONE.job}', '${CO.ae}', 'AED', 'F-009', 'Fictional Farewell', '${U.pm}');
        insert into pbx_budget_versions (budget_id, company_id, project_id, kind, seq, status, total, created_by, decided_by, decided_at)
          select id, company_id, project_id, 'original', 1, 'approved', 5000, '${U.pm}', '${U.fin}', now() from pbx_budgets where project_id = '${GONE.job}';
      `);
    });

    it("lets a claim that was already waiting be confirmed by its recorder, who is then barred from clearing it", async () => {
      await comeBack();
      const x = await enter("pm");
      expect((await send("pm", x)).stage).toBe("waiting_confirmation");
      await fails(offline("pm", x), /confirm it themselves/); // an active payer confirms personally
      await leave();
      expect(await queue("pm")).toContain(x.claim_id);
      const v = await view("pm", x.claim_id);
      expect(v.can.confirm_offline).toBe(true);
      expect(v.step.people.join()).toContain("Fictional pm");
      await db.seed(`select expense_run_reminders(now() + interval '6 days')`);
      expect((await admin<{ u: string }>(`select user_id as u from notifications where type = 'approval_reminder' and payload ->> 'claim_id' = '${x.claim_id}'`)).map((r) => r.u)).toEqual([U.pm]);
      await fails(offline("emp", x), /Not yours/);
      await fails(offline("pm2", x), /Not yours/);
      await fails(offline("pm", x, "ok"), /how and when/);
      await fails(offline("pm", x, "Confirmed by phone today, signed slip kept", x.version + 1), /changed since you opened/);
      expect(await offline("pm", x)).toBe("waiting_finance"); // the PM's purpose check is kept
      expect(await offline("pm", x)).toBe("waiting_finance"); // a repeat records nothing
      expect((await admin<{ n: number }>(`select count(*)::int as n from expense_events where claim_id = '${x.claim_id}' and action = 'payer confirmation recorded offline'`))[0]!.n).toBe(1);
      expect(await clear("fin", x)).toBe("cleared");
      expect((await admin<{ a: boolean }>(`select is_active as a from profiles where id = '${GONE.user}'`))[0]!.a).toBe(false);
    });

    it("never lets the person who recorded the confirmation give the clearance or the exception", async () => {
      await comeBack();
      const x = await enter("pm");
      await send("pm", x);
      await leave();
      expect(await offline("fin", x)).toBe("waiting_finance");
      await fails(clear("fin", x), /Another Finance person/);
      expect((await admin<{ u: string }>(`select u from expense_participants('${x.claim_id}') u`)).map((r) => r.u)).toContain(U.fin);
      expect(await rpc(GONE.checker, `expense_finance_decide($1,$2,'approve','{}')`, [x.claim_id, x.version])).toBe("cleared");
    });

    it("refuses while the person can sign in again, is only suspended, or has no completed exit", async () => {
      await comeBack();
      const x = await enter("pm");
      await send("pm", x);
      await account("deactivated"); // suspended, still employed
      await fails(offline("pm", x), /confirm it themselves/);
      await account("active");
      await employment(-10); // ended, account not yet closed
      await fails(offline("pm", x), /confirm it themselves/);
      await account("deactivated");
      expect((await view("pm", x.claim_id)).can.confirm_offline).toBe(true);
      await comeBack(); // access restored before the save
      await fails(offline("pm", x), /confirm it themselves/);
      expect((await view("pm", x.claim_id)).can.confirm_offline).toBe(false);
      expect(await stage(x.claim_id)).toBe("waiting_confirmation");
    });

    it("accepts a new cost after the exit only by exact lookup, on their own job, dated within the employment", async () => {
      await leave();
      for (const q of [null, "Gon", "X-go"]) expect((await lookup("pm", q)).map((r) => r.employee_id)).not.toContain(GONE.emp);
      for (const by of ["pm", "fin"] as const) for (const q of ["x-gone", "fictional gone"]) expect((await lookup(by, q)).map((r) => r.employee_id)).toContain(GONE.emp);
      expect((await lookup("pm", "X-gone"))[0]!.name).toContain("left");
      for (const by of ["emp", "mgr", "outsider"] as const) expect(await lookup(by, "X-gone")).toEqual([]);
      await fails(enter("pm", { expense_date: await day(-5) }), /within their employment/);
      await fails(enter("pm", { expense_date: "2023-12-31" }), /within their employment/);
      await fails(enter("pm", { kind: "internal", project_id: null }), /cannot enter an expense for that person/);
      await fails(enter("pm2"), /cannot enter|not one that can be used/);
      await fails(enter("emp"), /cannot enter|not one that can be used/);
      const onLastDay = await enter("pm", { expense_date: await day(-10) });
      expect((await send("pm", onLastDay)).stage).toBe("waiting_confirmation");
      expect((await view("pm", onLastDay.claim_id)).can.confirm_offline).toBe(true);
      expect(await offline("pm", onLastDay)).toBe("waiting_finance");
    });

    it("asks for a fresh confirmation after a material change", async () => {
      await leave();
      const x = await enter("pm");
      await send("pm", x);
      await offline("pm", x);
      await clear("fin", x, { reason: "Fictional: check the amount" }, "return");
      const now = await view("pm", x.claim_id);
      const y = await enter("pm", { claim_id: x.claim_id, version: now.version, amount: 77 });
      expect((await send("pm", y)).stage).toBe("waiting_confirmation");
      await fails(offline("pm", y, "Confirmed by phone today, second call", x.version), /changed since you opened/);
      expect(await offline("pm", y)).toBe("waiting_finance");
    });
  });

  // ---- late exit processing. Seeded setup (not a journey): a person, and an approved, still-current exit that processing has not reached.
  async function leaver(lastDay: string) {
    const user = randomUUID(), emp = randomUUID(), tag = emp.slice(0, 8);
    await db.seed(`insert into auth.users (id, email) values ('${user}', 'l${tag}@example.test');
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Leaver' where id = '${user}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status, manager_id)
        values ('${emp}', '${user}', 'L-${tag}', '${CO.ae}', 'AE', 'Fictional', 'Leaver', '2024-01-01', 'active', '${E.mgr}');
      set session_replication_role = replica;
      insert into employment_exits (employee_id, company_id, last_day, access_cutoff_at, time_zone, reason, scheduled_by)
        values ('${emp}', '${CO.ae}', '${lastDay}', now() + interval '1 day', 'Asia/Dubai', 'Fictional: leaving', '${U.hr}');
      set session_replication_role = origin;`);
    (U as Record<string, string>)[tag] = user;
    (E as Record<string, string>)[tag] = emp;
    return { key: tag as keyof typeof U, emp, user };
  }

  it("late exit: a cost dated after the approved last day does not proceed while processing is overdue", async () => {
    const who = await leaver(await day(-15));
    await fails(add(who.key, { expense_date: await day(-13) }), /last day/);
  });

  const processExit = async (emp: string, lastDay: string) => {
    await db.seed(`set session_replication_role = replica;
      update employees set employment_status = 'terminated', termination_date = '${lastDay}' where id = '${emp}';
      update employment_exits set status = 'effective', effect_applied_at = now() where employee_id = '${emp}';
      set session_replication_role = origin;`);
  };
  const payable = async (claim: string) => (await admin<{ n: number }>(`select ((select count(*) from expense_payments where claim_id = '${claim}') + (select count(*) from payroll_export_lines where source_reference_id = '${claim}'))::int as n`))[0]!.n;

  it("late exit: the same answer before and after processing, and a late report of an earlier cost still goes through", async () => {
    const last = await day(-15);
    const who = await leaver(last);
    for (const offset of [-16, -15]) {
      const x = await add(who.key, { expense_date: await day(offset) });
      expect((await send(who.key, x)).stage).toBe("waiting_review");
    }
    await fails(add(who.key, { expense_date: await day(-13) }), /last day was/);
    await processExit(who.emp, last);
    expect((await admin<{ v: string }>(`select expense_date_problem('${who.emp}', '${await day(-13)}') as v`))[0]!.v).toMatch(/has left/);
    expect((await admin<{ v: string | null }>(`select expense_date_problem('${who.emp}', '${await day(-16)}') as v`))[0]!.v).toBeNull();
  });

  it("late exit: a proposal, a cancelled exit and an exit closed by a rehire do not restrict a date", async () => {
    const problem = async (emp: string, offset: number) => (await admin<{ v: string | null }>(`select expense_date_problem('${emp}', '${await day(offset)}') as v`))[0]!.v;
    const who = await leaver(await day(-15));
    expect(await problem(who.emp, -13)).toMatch(/last day/);
    await db.seed(`set session_replication_role = replica; update employment_exits set status = 'cancelled', cancelled_at = now() where employee_id = '${who.emp}'; set session_replication_role = origin;`);
    expect(await problem(who.emp, -13)).toBeNull();
    // only a proposed correction: the approved last day still stands, the proposed one is ignored
    const other = await leaver(await day(-15));
    await db.seed(`set session_replication_role = replica;
      insert into employment_exit_corrections (employee_id, company_id, exit_id, original_last_day, proposed_last_day, reason, prepared_by)
        select employee_id, company_id, id, last_day, last_day + 5, 'Fictional: proposed only', '${U.hr}' from employment_exits where employee_id = '${other.emp}';
      set session_replication_role = origin;`);
    expect(await problem(other.emp, -13)).toMatch(/last day/);
    // rehired: the exit is closed, the earlier period and the new one are valid, the days between are not
    await db.seed(`set session_replication_role = replica;
      update employment_exits set status = 'effective', effect_applied_at = now(), closed_by_rehire_at = now() where employee_id = '${other.emp}';
      insert into employment_periods (employee_id, company_id, period_no, start_date, end_date, rehire_start_date, rehire_reason, rehired_by, annual_balance_at_rehire, recovery_balance_at_rehire, annual_balance_status)
        values ('${other.emp}', '${CO.ae}', 1, '2024-01-01', '${await day(-15)}', '${await day(-2)}', 'Fictional return', '${U.hr}', 0, 0, 'none');
      update employees set hire_date = '${await day(-2)}', termination_date = null, employment_status = 'active' where id = '${other.emp}';
      set session_replication_role = origin;`);
    expect(await problem(other.emp, -15)).toBeNull();
    expect(await problem(other.emp, -13)).toMatch(/between two employments/);
    expect(await problem(other.emp, -1)).toBeNull();
    await fails(add(other.key, { expense_date: await day(-13) }), /between two employments/);
  });

  it("late exit: a corrected last day stops a pending expense at review, clearance, payment and payroll, and keeps it correctable", async () => {
    const who = await leaver(await day(-10));
    const pending = await add(who.key, { expense_date: await day(-13), amount: 31 });
    await send(who.key, pending);
    const toPay = await add(who.key, { expense_date: await day(-13), amount: 32 });
    await send(who.key, toPay);
    await review("mgr", toPay);
    await clear("fin", toPay, { late_note: "Fictional: checked" });
    expect(await stage(toPay.claim_id)).toBe("cleared");
    const run = randomUUID();
    await db.seed(`insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by) values ('${run}', '${CO.ae}', 6, 2031, 'draft', '${U.hr}');
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id) values ('${run}', '${who.emp}', 'reimbursement', 32, 'AED', 'reimbursement_claim', '${toPay.claim_id}')`);
    // the approved last day is corrected to before both costs
    await db.seed(`set session_replication_role = replica; update employment_exits set last_day = '${await day(-15)}' where employee_id = '${who.emp}'; set session_replication_role = origin;`);

    await fails(review("mgr", pending), /last day was.*Return or withdraw/);
    expect(await stage(pending.claim_id)).toBe("waiting_review");
    await fails(db.seed(`update payroll_export_runs set status = 'approved' where id = '${run}'`), /dated outside/);
    await fails(db.seed(`insert into payroll_run_exports (run_id) values ('${run}')`), /dated outside/);
    await db.seed(`delete from payroll_export_lines where run_id = '${run}'`);
    await fails(pay("fin", toPay.claim_id, 32, "LATE-1"), /outside the person's employment/);
    await fails(db.seed(`insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, is_manual, source_reference_type, source_reference_id) values ('${run}', '${who.emp}', 'reimbursement', 32, 'AED', true, 'reimbursement_claim', '${toPay.claim_id}')`), /outside the person's employment/);
    expect(await payable(toPay.claim_id)).toBe(0);
    expect((await queue("fin")).includes(toPay.claim_id)).toBe(true);
    expect((await view("fin", toPay.claim_id)).date_problem).toMatch(/last day/);

    // return keeps everything; correcting the date lets it go again
    await review("mgr", pending, "return", "Fictional: date is after the last day");
    const back = await view(who.key, pending.claim_id);
    expect(back).toMatchObject({ stage: "returned", has_receipt: true });
    await rpc(U.fin, `expense_reopen($1,$2)`, [toPay.claim_id, "Fictional: last day corrected"]);
    expect(await stage(toPay.claim_id)).toBe("waiting_finance");
    const again = await rpc(U[who.key], `expense_save($1::jsonb)`, [JSON.stringify({ claim_id: pending.claim_id, version: back.version, kind: "internal", expense_date: await day(-16), amount: 31, category: "travel", purpose: back.purpose })]);
    expect((await send(who.key, again)).stage).toBe("waiting_review");
    expect((await admin<{ n: number }>(`select count(*)::int as n from reimbursement_claims where employee_id = '${who.emp}'`))[0]!.n).toBe(2);
  });

  // ---- a retry after a lost answer: the same key, and only an unchanged expense counts as the same attempt
  const payload = (key: string, o: Json = {}) => ({ client_key: key, kind: "internal", expense_date: today, amount: 40, category: "travel", purpose: "Fictional retry", ...o });
  const save = (p: Json) => rpc(U.emp, `expense_save($1::jsonb)`, [JSON.stringify(p)]);
  const count = async (claim: string) => (await admin<{ n: number }>(`select count(*)::int as n from expense_events where claim_id = '${claim}'`))[0]!.n;

  it("retry: a draft changed elsewhere is reported as different and left exactly as it is", async () => {
    const first = payload(randomUUID());
    const x = await save(first);
    expect(await save(first)).toMatchObject({ claim_id: x.claim_id, replayed: true, same: true, stage: "draft" });
    await save({ ...first, claim_id: x.claim_id, version: x.version, amount: 55, purpose: "Fictional retry changed" });
    const before = await count(x.claim_id);
    expect(await save(first)).toMatchObject({ replayed: true, same: false, saved: { amount: 55, purpose: "Fictional retry changed" } });
    // a receipt added elsewhere is a difference too
    const second = payload(randomUUID(), { amount: 41 });
    const y = await save(second);
    await save({ ...second, claim_id: y.claim_id, version: y.version, receipt_path: `${CO.ae}/${E.emp}/receipts/retry.pdf` });
    expect(await save(second)).toMatchObject({ same: false });
    expect(await count(x.claim_id)).toBe(before);
    await fails(save({ ...first, claim_id: x.claim_id, version: x.version }), /changed since you opened it/);
  });

  it("retry: a sent expense answers the same screen once, and a returned one is never sent by the old screen", async () => {
    const first = payload(randomUUID(), { amount: 42, purpose: "Fictional retry sent", receipt_path: `${CO.ae}/${E.emp}/receipts/sent.pdf` });
    const x = await save(first);
    await rpc(U.emp, `expense_submit($1,$2,null)`, [x.claim_id, x.version]);
    const before = await count(x.claim_id);
    expect(await save(first)).toMatchObject({ replayed: true, same: true, stage: "waiting_review" });
    expect(await save({ ...first, claim_id: x.claim_id, version: x.version })).toMatchObject({ replayed: true, stage: "waiting_review" });
    await fails(save({ ...first, claim_id: x.claim_id, version: x.version, amount: 43 }), /being reviewed/);
    expect(await count(x.claim_id)).toBe(before);
    await review("mgr", x, "return", "Fictional: which meeting");
    expect(await save(first)).toMatchObject({ replayed: true, stage: "returned" });
    await fails(save({ ...first, claim_id: x.claim_id, version: x.version }), /returned after you opened it/);
    expect(await stage(x.claim_id)).toBe("returned");
  });

  // A delegated expense that nobody can confirm, correct or withdraw. Seeded setup: the people, the Finance roles and the completed exit. Under test through
  // the application's own functions: entry, sending, HR's last-day correction and its approval, the queue, the screen, reminders and the decision.
  describe("stranded delegated expense", () => {
    const R = { user: randomUUID(), emp: randomUUID(), saFin: randomUUID() };
    const resolve = (by: keyof typeof U, x: Json, reason = "Fictional: dated after the corrected last day", version = x.version) =>
      rpc<string>(U[by], `expense_resolve_stranded($1,$2,$3)`, [x.claim_id, version, reason]);
    const can = async (by: keyof typeof U, x: Json) => (await view(by, x.claim_id)).can as Record<string, boolean>;
    const item = async (by: keyof typeof U, x: Json) => (await rpc<Json[]>(U[by], `expense_my_queue()`)).find((r) => r.claim_id === x.claim_id);
    const account = (user: string, status: "active" | "deactivated") => db.seed(`update profiles set account_status = '${status}', is_active = ${status === "active"} where id = '${user}'`);
    const rejections = async (claim: string) => (await admin<{ n: number }>(`select count(*)::int as n from expense_events where claim_id = '${claim}' and action = 'rejected'`))[0]!.n;
    const rKey = "stranded_recorder" as keyof typeof U;
    const saKey = "stranded_sa_finance" as keyof typeof U;
    let x: Json, who: Awaited<ReturnType<typeof leaver>>;

    beforeAll(async () => {
      (U as Record<string, string>)[rKey] = R.user;
      (E as Record<string, string>)[rKey] = R.emp;
      (U as Record<string, string>)[saKey] = R.saFin;
      await db.seed(`
        insert into auth.users (id, email) values ('${R.user}', 'recorder@example.test'), ('${R.saFin}', 'safin@example.test');
        update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Recorder' where id = '${R.user}';
        update profiles set is_active = true, account_status = 'active', full_name = 'Fictional Other Company' where id = '${R.saFin}';
        insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, employment_status)
          values ('${R.emp}', '${R.user}', 'X-rec', '${CO.ae}', 'AE', 'Fictional', 'Recorder', '2024-01-01', 'active');
        insert into user_roles (user_id, role, company_id) values ('${R.user}', 'finance', '${CO.ae}'), ('${R.saFin}', 'finance', '${CO.sa}');
      `);
      who = await leaver(await day(-10));
      await processExit(who.emp, await day(-10));
      await account(who.user, "deactivated");
      x = await add(rKey, { employee_id: who.emp, amount: 48, expense_date: await day(-15) });
      expect((await send(rKey, x)).stage).toBe("waiting_confirmation");
    });

    it("is not resolvable while the date is valid or only a correction is proposed, or while whoever entered it can act", async () => {
      await account(R.user, "deactivated");
      // the date is inside the recorded employment: Finance records the confirmation as before
      expect(await item("fin", x)).toMatchObject({ action: "Record confirmation" });
      expect(await can("fin", x)).toMatchObject({ resolve: false, confirm_offline: true });
      await fails(resolve("fin", x), /no longer needs resolving/);
      // HR proposes an earlier last day: nothing changes until it is approved
      const req = await rpc(U.hr, `hr_request_exit_correction($1,$2,$3)`, [who.emp, await day(-19), "Fictional: last day was entered wrongly"]);
      expect(await can("fin", x)).toMatchObject({ resolve: false, confirm_offline: true });
      await fails(resolve("fin", x), /no longer needs resolving/);
      await account(R.user, "active");
      expect(await rpc(U.founder, `hr_decide_exit_correction($1,true,$2)`, [req.correction_id, "Checked"])).toMatchObject({ status: "approved" });
      // the date is now outside employment, but whoever entered it can still return or withdraw it
      expect(await can("fin", x)).toMatchObject({ resolve: false });
      expect(await can(rKey, x)).toMatchObject({ withdraw: true, resolve: false });
      await fails(resolve("fin", x), /no longer needs resolving/);
      await account(R.user, "deactivated");
    });

    it("offers it to independent Finance of the company only, and to nobody by title, another company or a part in the expense", async () => {
      expect(await item("fin", x)).toMatchObject({ action: "Resolve expense" });
      expect(await can("fin", x)).toMatchObject({ resolve: true, confirm_offline: false });
      const v = await view("fin", x.claim_id);
      expect(v.date_problem).toMatch(/has left/);
      expect(v.step.next).toMatch(/Finance resolves it/);
      expect(v.step.people.join()).toContain("Fictional fin (Finance)");
      expect(v.step.people.join()).not.toContain("Recorder");
      for (const by of ["founder", "exec", "hr", "mgr", "emp", saKey] as const) {
        await fails(resolve(by, x), /Only Finance of this company/);
        expect(await queue(by)).not.toContain(x.claim_id);
      }
      await account(R.user, "active");
      await fails(resolve(rKey, x), /Only Finance of this company/); // it was entered by them
      await account(R.user, "deactivated");
      await fails(resolve("fin", x, ""), /Give the reason/);
      await fails(resolve("fin", x, "Fictional: opened before a change", x.version + 1), /changed since you opened/);
      await fails(db.asUser(U.fin, (q) => q(`select expense_stranded('${x.claim_id}')`)), /permission denied/);
      await db.seed(`select expense_run_reminders(now() + interval '6 days')`);
      const reminded = (await admin<{ u: string }>(`select user_id as u from notifications where type = 'approval_reminder' and payload ->> 'claim_id' = '${x.claim_id}'`)).map((r) => r.u);
      expect(reminded).toContain(U.fin);
      for (const u of [R.user, who.user, U.founder]) expect(reminded).not.toContain(u);
      expect(await stage(x.claim_id)).toBe("waiting_confirmation");
    });

    it("says so when nobody independent is available, without widening who may do it", async () => {
      await db.seed(`update user_roles set revoked_at = now() where role = 'finance' and revoked_at is null and user_id <> '${R.user}' and (company_id is null or company_id = '${CO.ae}')`);
      try {
        const step = (await admin<{ s: Json }>(`select expense_step('${x.claim_id}') as s`))[0]!.s;
        expect(step.people).toEqual([]);
        expect(step.blocker).toMatch(/No Finance person independent of this expense/);
      } finally {
        await db.seed(`update user_roles set revoked_at = null where role = 'finance' and user_id <> '${R.user}'`);
      }
    });

    it("rechecks at the moment of deciding when access or the dates are restored after the screen was opened", async () => {
      expect((await can("fin", x)).resolve).toBe(true);
      await account(R.user, "active");
      await fails(resolve("fin", x), /no longer needs resolving/);
      await account(R.user, "deactivated");
      await account(who.user, "active"); // the payer can sign in again and confirms or sends it back personally
      await fails(resolve("fin", x), /no longer needs resolving/);
      await account(who.user, "deactivated");
      await db.seed(`set session_replication_role = replica; update employees set termination_date = '${await day(-10)}' where id = '${who.emp}'; set session_replication_role = origin;`);
      await fails(resolve("fin", x), /no longer needs resolving/);
      await db.seed(`set session_replication_role = replica; update employees set termination_date = null where id = '${who.emp}'; set session_replication_role = origin;`);
      await fails(resolve("fin", x), /no longer needs resolving/); // no last day recorded: uncertain, not proven
      await db.seed(`set session_replication_role = replica; update employees set termination_date = '${await day(-19)}' where id = '${who.emp}'; set session_replication_role = origin;`);
      expect(await stage(x.claim_id)).toBe("waiting_confirmation");
      expect(await rejections(x.claim_id)).toBe(0);
    });

    it("records one reasoned rejection, keeps the facts and the receipt, pays nothing and leaves the queue", async () => {
      expect(await resolve("fin", x)).toBe("rejected");
      expect(await resolve("fin", x, "Fictional: pressed twice")).toBe("rejected");
      expect(await rejections(x.claim_id)).toBe(1);
      const kept = (await admin<Json>(`select i.stage, i.orig_amount::text as amount, i.expense_date::text as dated, i.employee_id, i.recorded_by, c.status,
          (select count(*)::int from reimbursement_claim_lines l where l.claim_id = i.claim_id and l.receipt_file_path is not null) as receipts
          from expense_items i join reimbursement_claims c on c.id = i.claim_id where i.claim_id = '${x.claim_id}'`))[0]!;
      expect(kept).toEqual({ stage: "rejected", amount: "48.000", dated: await day(-15), employee_id: who.emp, recorded_by: R.user, status: "rejected", receipts: 1 });
      const event = (await view("fin", x.claim_id)).events.at(-1);
      expect(event).toMatchObject({ action: "rejected", note: "Fictional: dated after the corrected last day" });
      expect(event.who).toContain("fin");
      expect(await item("fin", x)).toBeUndefined();
      expect(await can("fin", x)).toMatchObject({ resolve: false, confirm_offline: false, pay: false, clear: false });
      expect(await payable(x.claim_id)).toBe(0);
      await fails(pay("fin", x.claim_id, 48, "STRANDED-1"), /./);
      expect(await payable(x.claim_id)).toBe(0);
      expect((await admin<{ n: number }>(`select count(*)::int as n from expense_allocations a join expense_items i on i.claim_id = a.claim_id where i.claim_id = '${x.claim_id}' and i.stage <> 'rejected'`))[0]!.n).toBe(0);
      // the route for new evidence stays with the claimant once they can sign in
      await account(who.user, "active");
      expect((await can(who.key, x)).send_again).toBe(true);
    });
  });
});
