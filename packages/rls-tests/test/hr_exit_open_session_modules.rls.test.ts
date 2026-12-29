import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { agreedCaseForEveryExit } from "../src/exit-case-fixture";

// HR Batch 1 remaining corrections, area 1 (Q21/Q23, PEOPLE-06), row 93. The earlier open-session proof (hr_exit_open_session.rls.test.ts)
// covers the HR records. This file asks the same question of the OTHER modules, whose own helpers read the account row themselves:
// Sales, Inventory, Budget, Projects / Operations, Chat and JARVIS. An existing session, a still-valid token, no navigation, the profile
// row still active because processing is late or blocked. One read and one write per module, each a direct call as the person.
// Fictional people and companies only. A probe runs in a transaction that is always rolled back.
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = id();
const U = { sys1: id(), sys2: id(), hr: id(), pm: id() };
const E = { hr: id() };
const PROJECT = id();

interface Probe { key: string; module: string; kind: "read" | "write"; sql: (w: { user: string }) => string }
const PROBES: Probe[] = [
  { module: "Sales", kind: "read", key: "Sales read: contacts", sql: () => `select id from crm_contacts limit 1` },
  { module: "Sales", kind: "write", key: "Sales write: add an organisation (rpc)", sql: () => `select crm_create_organisation('Fictional Probe Org', 'client', null, null) as id` },
  { module: "Inventory", kind: "read", key: "Inventory read: items", sql: () => `select id from inv_items where company_id = '${CO}' limit 1` },
  { module: "Inventory", kind: "write", key: "Inventory write: save an item (rpc)", sql: () => `select inv_save_item('${CO}', null, '{"name":"Fictional probe item","tracking":"quantity","unit":"pcs"}'::jsonb) as id` },
  { module: "Budget", kind: "read", key: "Budget read: is Finance for the company (the gate every Budget read asks)", sql: () => `select 1 where pbx_is_finance('${CO}')` },
  { module: "Budget", kind: "write", key: "Budget write: add an expense category (rpc)", sql: () => `select pbx_add_category('${CO}', 'Fictional probe ${id().slice(0, 6)}') as id` },
  { module: "Projects", kind: "read", key: "Projects read: project", sql: () => `select id from proj_projects where id = '${PROJECT}'` },
  { module: "Projects", kind: "write", key: "Projects write: create a task (rpc)", sql: (w) => `select proj_create_task('${PROJECT}', jsonb_build_object('title', 'Fictional probe task', 'assignee_id', '${w.user}')) as id` },
  { module: "Chat", kind: "read", key: "Chat read: my groups (rpc)", sql: () => `select gid from chat_my_groups()` },
  { module: "Chat", kind: "write", key: "Chat write: post to the project group (rpc)", sql: () => `select chat_post(chat_project_group('${PROJECT}'), 'Fictional probe message', null, null, null, '${id()}') as id` },
  { module: "JARVIS", kind: "read", key: "JARVIS read: available to me", sql: () => `select 1 from jarvis_my_access(null) a where a.is_available` },
  { module: "JARVIS", kind: "write", key: "JARVIS write: suggest a correction (rpc)", sql: () => `select jarvis_suggest_correction('leave', 'Fictional probe text') as id` },
];
const MODULES = ["Sales", "Inventory", "Budget", "Projects", "Chat", "JARVIS"];

describe("An already open session and the other modules after the access cutoff (HR Batch 1, row 93, area 1)", () => {
  let db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const one = async <T = Row>(sql: string) => (await admin<T>(sql))[0]!;
  const call = async (user: string, sql: string) => (await db.asUserCommit(user, async (q) => (await q(`select ${sql} as r`)).rows as { r: Row }[]))[0]!.r;
  let n = 0;
  const errors: Record<string, string> = {};

  async function probe(who: { user: string }, p: Probe): Promise<"allowed" | "nothing" | "refused"> {
    try {
      const rows = await db.asUser(who.user, async (q) => (await q(p.sql(who))).rows);
      return rows.length > 0 ? "allowed" : "nothing";
    } catch (e) { errors[p.key] = String((e as Error).message).slice(0, 160); return "refused"; }
  }
  const allowed = async (who: { user: string }) => { const out: string[] = []; for (const p of PROBES) if ((await probe(who, p)) === "allowed") out.push(p.key); return out; };
  const everything = () => one(`select (select count(*)::int from crm_organisations) as orgs, (select count(*)::int from inv_items) as items, (select count(*)::int from pbx_categories) as categories,
      (select count(*)::int from proj_tasks) as tasks, (select count(*)::int from chat_messages) as messages, (select count(*)::int from jarvis_knowledge_suggestions) as corrections`);

  /** A fictional person with an active account, an employee record, and every module's access for the company. */
  async function person(roles: string[] = []) {
    const user = id(); const emp = id(); n += 1;
    await admin(`
      insert into auth.users (id, email) values ('${user}', 'modules-${n}@example.test');
      update profiles set account_status = 'active', is_active = true where id = '${user}';
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${emp}', '${user}', 'MOD-${n}', '${CO}', 'AE', 'Module', 'Person ${n}', '2024-01-01');
      ${roles.map((r) => `insert into user_roles (user_id, role, company_id) values ('${user}', '${r}', ${r === "sys_admin" ? "null" : `'${CO}'`});`).join("\n")}
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${user}', '${CO}', '{founder}');
      insert into inv_company_grants (user_id, company_id, capabilities) values ('${user}', '${CO}', '{founder}');
      insert into pbx_company_grants (user_id, company_id, capabilities) values ('${user}', '${CO}', '{finance}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${user}', '${CO}', '{founder,operations}');
      insert into jarvis_pilot_users (user_id) values ('${user}');
      insert into proj_project_members (project_id, user_id, role) values ('${PROJECT}', '${user}', 'member');
    `);
    return { user, emp };
  }
  const account = (user: string) => one<{ status: string; active: boolean }>(`select account_status::text as status, is_active as active from profiles where id = '${user}'`);
  const scheduleDue = async (emp: string) => {
    const r = await call(U.hr, `hr_schedule_exit('${emp}', (hr_business_date('AE', now()) + 30), now() + interval '2 hours', 'Resignation accepted')`);
    await admin(`update employment_exits set access_cutoff_at = now() - interval '1 minute' where id = '${r.exit.id}'`);
    return r.exit.id as string;
  };

  beforeAll(async () => {
    await db.setup();
    await agreedCaseForEveryExit(db); // row 108: these tests are about what follows an exit
    await seedWorld();
  }, 120_000);
  afterAll(async () => db.teardown());

  async function seedWorld() {
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Aurora Test Trading', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', 'mod-${k}@example.test')`).join(", ")};
      update profiles set account_status = 'active', is_active = true;
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${E.hr}', '${U.hr}', 'MOD-HR', '${CO}', 'AE', 'Hana', 'Tester', '2023-01-01');
      insert into user_roles (user_id, role, company_id) values ('${U.sys1}', 'sys_admin', null), ('${U.sys2}', 'sys_admin', null), ('${U.hr}', 'hr_admin', '${CO}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{founder}');
      insert into crm_contacts (name) values ('Fictional Contact');
      insert into inv_company_settings (company_id, reference_code) values ('${CO}', 'AUR');
      insert into inv_items (company_id, name, tracking) values ('${CO}', 'Fictional item', 'quantity');
      insert into proj_projects (id, company_id, reference, name, kind, pm_user_id, created_by) values ('${PROJECT}', '${CO}', 'FIC-001', 'Fictional project', 'internal', '${U.pm}', '${U.pm}');
      insert into jarvis_settings (id, enabled, writes_enabled) values (true, true, true) on conflict (id) do update set enabled = true, writes_enabled = true;
    `);
  }

  /** Runs `fn` on its own database with the migrations' own privileges (the owner files refuse the harness's blanket test grant), then returns to the shared one. */
  async function onSchema(cutoff: string, fn: (baseline: string[]) => Promise<void>) {
    const shared = db;
    db = new RlsTestDatabase();
    try {
      await db.setupBefore(cutoff, { supabaseDefaults: true });
      if (cutoff > "20270126002000") await agreedCaseForEveryExit(db);
      await seedWorld();
      const base = await allowed(await person());
      expect(base).toHaveLength(PROBES.length);
      await fn(base);
    } finally {
      await db.teardown();
      db = shared;
    }
  }
  const ownerFile = async (name: string) => {
    const { readFileSync } = await import("node:fs"); const path = await import("node:path");
    await db.seed(readFileSync(path.join(path.resolve(import.meta.dirname, "../../.."), "supabase/manual-sql", name), "utf8"));
  };

  let baseline: string[] = [];

  it("baseline: an active person with every module's access passes a read and a write in each of the six modules", async () => {
    const p = await person();
    baseline = await allowed(p);
    console.log("BASELINE allowed:", JSON.stringify(baseline), "refused:", JSON.stringify(errors));
    for (const m of MODULES) for (const kind of ["read", "write"] as const) {
      expect(PROBES.filter((x) => x.module === m && x.kind === kind && baseline.includes(x.key)).length, `${m} ${kind}`).toBe(1);
    }
  });

  it("before the cutoff nothing is taken away", async () => {
    const p = await person();
    await call(U.hr, `hr_schedule_exit('${p.emp}', (hr_business_date('AE', now()) + 30), now() + interval '2 hours', 'Resignation accepted')`);
    expect(await allowed(p)).toEqual(baseline);
  });

  it("DELAYED PROCESSING: cutoff passed, nothing processed, profile still active: no module read or write is reachable, and nothing was written", async () => {
    const p = await person();
    await scheduleDue(p.emp);
    expect(await account(p.user)).toEqual({ status: "active", active: true });
    const before = await everything();
    const got = await allowed(p);
    console.log("DELAYED still allowed:", JSON.stringify(got));
    expect(got).toEqual([]);
    expect(await everything()).toEqual(before);
  });

  it("BLOCKED DEACTIVATION (last System Administrator): module access is closed; the administrator powers that continuity needs stay", async () => {
    await admin(`update user_roles set revoked_at = now() where role = 'sys_admin'`);
    const p = await person(["sys_admin"]);
    await scheduleDue(p.emp);
    await call(U.hr, `hr_process_exit_now((select id from employment_exits where employee_id = '${p.emp}'))`).catch(() => null);
    expect(await account(p.user)).toEqual({ status: "active", active: true }); // deactivation is blocked: they are the last administrator
    expect(await allowed(p)).toEqual([]);
    // continuity: they can still appoint a successor
    expect((await db.asUser(p.user, async (q) => (await q(`insert into user_roles (user_id, role, company_id, granted_by) values ('${U.sys2}', 'sys_admin', null, '${p.user}') returning id`)).rows)).length).toBe(1);
    await admin(`update user_roles set revoked_at = null where role = 'sys_admin' and user_id in ('${U.sys1}', '${U.sys2}')`);
  });

  it("EMERGENCY SUSPENSION is immediate, as before: nothing is reachable", async () => {
    const p = await person();
    await db.asUserCommit(U.sys1, async (q) => (await q(`select set_account_status('${p.user}', 'deactivated', 'Emergency suspension')`)).rows);
    expect(await allowed(p)).toEqual([]);
  });

  it("a held person is not counted as an eligible colleague by the module helpers that pick people (Finance for a budget, a project's operations manager)", async () => {
    const p = await person();
    expect(await one(`select pbx_user_is_finance('${p.user}', '${CO}') as fin, proj_is_ops_manager('${CO}', '${p.user}') as ops`)).toEqual({ fin: true, ops: true });
    await scheduleDue(p.emp);
    expect(await one(`select pbx_user_is_finance('${p.user}', '${CO}') as fin, proj_is_ops_manager('${CO}', '${p.user}') as ops`)).toEqual({ fin: false, ops: false });
  });

  it("the Batch 4 pause (rows through 111) keeps every module closed to a held person, before, during and after", async () => {
    await onSchema("20270126002500", async (base) => {
      const p = await person();
      await scheduleDue(p.emp);
      expect(await allowed(p)).toEqual([]);
      await ownerFile("hrb1_r93_91_batch4_pause.sql");
      expect(await allowed(p)).toEqual([]);
      expect(await allowed(await person())).toEqual(base);
      await ownerFile("hrb1_r93_92_batch4_resume.sql");
      expect(await allowed(p)).toEqual([]);
    });
    // Round A replaced a function the pause checks, so on the newer schema it stops before changing anything.
    await onSchema("99999999", async () => {
      await expect(ownerFile("hrb1_r93_91_batch4_pause.sql")).rejects.toThrow(/stopped before any change/);
    });
  }, 480_000);

  it("before row 105, forward recovery switches the hold off for the modules too, and re-applying the migration switches it back on", async () => {
    await onSchema("20270126001700_hr_exit_leave_reconciliation.sql", async (base) => {
      const p = await person();
      await scheduleDue(p.emp);
      expect(await allowed(p)).toEqual([]);
      await ownerFile("hrb1_r93_90_forward_recovery.sql");
      expect(await allowed(p)).toEqual(base);
      await db.applyMigration("20270126000500_hr_employment_exit_access_rehire.sql");
      expect(await allowed(p)).toEqual([]);
    });
  }, 240_000);
});
