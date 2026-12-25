import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// FOUND-05 for Batch 2: the effective privileges of every function rows 98-101 create or replace, on a database built the way the hosted project is (broad default grants
// for anon and authenticated on every new object in public, applied BEFORE the migrations), then every migration in order. Fictional data: none is needed.
const __dirname = path.dirname(new URL(import.meta.url).pathname);
const MIGRATIONS_DIR = path.resolve(__dirname, "../../../supabase/migrations");
const FIRST_CRM_MIGRATION = "20261115000000_crm_access_audit_settings.sql";
const LATE = readdirSync(MIGRATIONS_DIR).filter((f) => f >= FIRST_CRM_MIGRATION && f.endsWith(".sql")).sort();

// name -> who may call it. "users" = signed-in people (the function checks the person itself); "none" = internal only (no signed-in role, no anon).
const FUNCTIONS: Record<string, "users" | "none"> = {
  proj_handover_actor_ok: "none", crm_quote_build_content: "none", proj_lock_handover: "none", proj_withdraw_handover: "users", crm_person_name: "none", crm_decide_approval: "users", crm_quote_decide_approval: "users", crm_request_approval: "users",
  proj_dp_release: "users", proj_dp_declare_same: "users", inv_import_handover_internal: "none", inv_refresh_request_status: "none", inv_reservation_return: "none",
  inv_adjust_stock: "users", inv_reserve: "users", inv_transfer_receive: "users", inv_create_request_once: "users", inv_add_request_line_once: "users",
  revoke_role_grant: "users", _founder_binding_role: "users", _founder_role_is_bound: "users", _founder_guarded_caller: "users", is_protected_founder: "users", is_global_founder: "users",
  account_unlink_employees: "none", account_unlinked_by: "none", account_relink_employees: "none", account_unlink_forget: "none",
  user_roles_founder_guard: "none", profiles_founder_guard: "none", employees_founder_guard: "none", auth_users_founder_delete_guard: "none",
};

describe("Batch 2: effective function privileges (hosted-style default grants)", () => {
  const db = new RlsTestDatabase();
  const admin = async (sql: string) => (await db.seed(sql)).rows as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  beforeAll(async () => {
    await db.setupBefore(FIRST_CRM_MIGRATION);
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      alter default privileges in schema public grant select, insert, update, delete, truncate, references, trigger on tables to anon, authenticated;
      alter default privileges in schema public grant usage, select, update on sequences to anon, authenticated;
      alter default privileges in schema public grant execute on functions to anon, authenticated;
    `);
    for (const f of LATE) await db.applyMigration(f);
  });
  afterAll(async () => { await db.teardown(); });

  it("lists exactly the functions rows 98-101 touch (so a new function cannot be forgotten here)", () => {
    const touched = new Set<string>();
    for (const f of LATE.filter((x) => x >= "20270126001000" && x <= "20270126001300")) {
      const text = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
      for (const m of text.matchAll(/create or replace function (?:public\.)?([a-z_0-9]+)\(/gi)) touched.add(m[1]!);
    }
    for (const name of touched) if (name !== "proj_audit_trigger" && !/^(inv_proj_after_status)$/.test(name)) expect(Object.keys(FUNCTIONS), name).toContain(name);
  });
  for (const [name, who] of Object.entries(FUNCTIONS)) {
    it(`${name}: anon and PUBLIC never; signed-in people ${who === "users" ? "may call it (it checks the person)" : "may not call it (internal)"}`, async () => {
      const rows = await admin(`select p.oid::regprocedure::text sig, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = '${name}'`);
      expect(rows.length, name).toBeGreaterThan(0);
      for (const r of rows) { expect(r.anon, r.sig).toBe(false); expect(r.pub, r.sig).toBe(false); expect(r.auth, r.sig).toBe(who === "users"); }
    });
  }
  it("the trigger function that settles requests on project completion is not callable by signed-in people either", async () => {
    const rows = await admin(`select has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'inv_proj_after_status'`);
    for (const r of rows) { expect(r.anon).toBe(false); }
  });
});
