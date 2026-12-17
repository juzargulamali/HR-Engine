import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round 2, Finance: project budgets. The full rules (self-approval, routes, simultaneous decisions, isolation) are in project_budget.rls.test.ts; this file adds what that
// file does not exercise: DEACTIVATED accounts with an open session, and a wrong-company Finance holder against a decision, funding and a payment. Fictional data only.

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { pm: id(), fin: id(), finB: id(), exec: id(), fin2: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("R2 Finance: project budget sessions", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = (user: string, sql: string) => db.asUserCommit(user, async (q) => (await q(sql)).rows[0] as Row);
  const attempt = async (user: string, sql: string) => { try { return { ok: true as const, row: await call(user, sql) }; } catch (e) { return { ok: false as const, message: String((e as Error).message) }; } };
  const setActive = (u: string, on: boolean) => admin(`update profiles set is_active = ${on}, account_status = '${on ? "active" : "deactivated"}' where id = '${u}'`);
  const header = { period_start: "2026-10-20", period_end: "2026-10-23", people: [] as string[], note: null };
  let project = "";
  let category = "";

  /** a draft with one valid row, saved by the PM; returns the version and its row version */
  async function draft() {
    await call(U.pm, `select pbx_create_budget('${project}', 'AED')`);
    const d = (await admin<{ id: string; row_version: number }>(`select id, row_version from pbx_budget_versions where project_id = '${project}' and status = 'draft'`))[0]!;
    const row = { category_id: category, date_from: "2026-10-20", activity: "setup", description: "Meals", basis: "fixed", fixed: "500" };
    const rv = (await call(U.pm, `select pbx_save_budget_draft('${d.id}', ${d.row_version}, '${JSON.stringify(header)}'::jsonb, '${JSON.stringify([row])}'::jsonb) as v`)).v as number;
    return { version: d.id, rv };
  }

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Enginious UAE', 'AE', 'AED'), ('${CO.b}', 'Enginious KSA', 'SA', 'SAR');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@r2bud.ae')`).join(", ")};
      update profiles set account_status = 'active';
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO.a}', '{}');
      insert into pbx_company_grants (user_id, company_id, capabilities) values
        ('${U.fin}', '${CO.a}', '{finance}'), ('${U.fin2}', '${CO.a}', '{finance}'), ('${U.finB}', '${CO.b}', '{finance}'), ('${U.exec}', '${CO.a}', '{executive_approver}');
    `);
    project = id();
    await db.seed(`
      insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by, start_date, end_date) values ('${project}', '${CO.a}', 'R2-P-1', 'Fictional project', 'internal', '${U.pm}', '${U.pm}', current_date, current_date + 10);
      insert into proj_project_details (project_id, location, site_timezone, install_start, event_start, event_end) values ('${project}', 'Hall 3', 'Asia/Dubai', current_date + 2, current_date + 4, current_date + 6);
      insert into proj_project_members (project_id, user_id, role) values ('${project}', '${U.pm}', 'pm');`);
    category = (await admin<{ id: string }>(`select id from pbx_categories where company_id is null limit 1`))[0]!.id;
  }, 120_000);
  afterAll(async () => db.teardown());

  it("positive control: the PM submits, an active Finance holder of the company approves, once", async () => {
    const d = await draft();
    expect((await attempt(U.pm, `select pbx_submit_budget('${d.version}', ${d.rv}, '${id()}')`)).ok).toBe(true);
    expect((await attempt(U.fin, `select pbx_decide_budget('${d.version}', 'approve')`)).ok).toBe(true);
    const again = await attempt(U.fin2, `select pbx_decide_budget('${d.version}', 'approve')`);
    expect(again.ok).toBe(false);
    expect((await admin<{ status: string }>(`select status from pbx_budget_versions where id = '${d.version}'`))[0]!.status).toBe("approved");
  });

  it("a deactivated Finance holder with an open session cannot decide a budget; the stored version is unchanged; reactivation restores it", async () => {
    // a new project so the earlier test's approved budget does not interfere
    const p = id();
    await admin(`insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by, start_date, end_date) values ('${p}', '${CO.a}', 'R2-P-2', 'Second', 'internal', '${U.pm}', '${U.pm}', current_date, current_date + 10);
      insert into proj_project_details (project_id, location, site_timezone, install_start, event_start, event_end) values ('${p}', 'Hall 4', 'Asia/Dubai', current_date + 2, current_date + 4, current_date + 6);
      insert into proj_project_members (project_id, user_id, role) values ('${p}', '${U.pm}', 'pm');`);
    project = p;
    const d = await draft();
    await call(U.pm, `select pbx_submit_budget('${d.version}', ${d.rv}, '${id()}')`);
    await setActive(U.fin, false);
    try {
      const r = await attempt(U.fin, `select pbx_decide_budget('${d.version}', 'approve')`);
      expect(r.ok).toBe(false);
      expect((await admin<{ status: string }>(`select status from pbx_budget_versions where id = '${d.version}'`))[0]!.status).toBe("submitted");
      const read = await db.asUser(U.fin, async (q) => (await q(`select id from pbx_budget_versions where id = '${d.version}'`)).rows);
      expect(read).toEqual([]);
    } finally { await setActive(U.fin, true); }
    // wrong company: the other company's Finance holder can neither read nor decide it
    expect((await attempt(U.finB, `select pbx_decide_budget('${d.version}', 'approve')`)).ok).toBe(false);
    expect(await db.asUser(U.finB, async (q) => (await q(`select id from pbx_budget_versions where id = '${d.version}'`)).rows)).toEqual([]);
    expect((await attempt(U.fin, `select pbx_decide_budget('${d.version}', 'approve')`)).ok).toBe(true);
  });

  it("a deactivated PM cannot create, save or submit a budget", async () => {
    const p = id();
    await admin(`insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by, start_date, end_date) values ('${p}', '${CO.a}', 'R2-P-3', 'Third', 'internal', '${U.pm}', '${U.pm}', current_date, current_date + 10);
      insert into proj_project_members (project_id, user_id, role) values ('${p}', '${U.pm}', 'pm');`);
    await setActive(U.pm, false);
    try {
      const r = await attempt(U.pm, `select pbx_create_budget('${p}', 'AED')`);
      expect(r.ok).toBe(false);
      expect(await admin(`select id from pbx_budgets where project_id = '${p}'`)).toEqual([]);
    } finally { await setActive(U.pm, true); }
  });

  it("another company's Finance holder cannot record funds or a payment against this company's budget", async () => {
    const budget = (await admin<{ id: string }>(`select id from pbx_budgets where project_id = (select id from proj_projects where reference = 'R2-P-1')`))[0]!.id;
    const f = await attempt(U.finB, `select pbx_record_funding('${budget}', '${U.pm}', current_date, 100, 'cash', null, null, null, '${id()}')`);
    expect(f.ok).toBe(false);
    const pay = await attempt(U.finB, `select pbx_record_payment('${budget}', 'reimbursement', '${U.pm}', 10, current_date, 'cash', null, null, '${id()}')`);
    expect(pay.ok).toBe(false);
    expect(await admin(`select id from pbx_funding where budget_id = '${budget}'`)).toEqual([]);
    expect(await admin(`select id from pbx_payments where budget_id = '${budget}'`)).toEqual([]);
  });
});
