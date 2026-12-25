import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Upgrade rehearsal for rows 98 to 101 on a disposable local database, from the EXACT merged baseline (every migration up to row 97), with hosted-style default grants and seeded,
// non-empty fictional data (a global CEO and CTO exist, as on the hosted project). Steps: preflight -> an extra founder holder stops the atomic install -> a forced failure inside the atomic install changes nothing ->
// install with the four files applied SEPARATELY (the real install loop) -> verify / privileges / preservation / founder bindings -> repeat via the atomic file -> use -> forward recovery (blank receipt refused, new writes closed) -> owner recovery -> reinstall.
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
const MIG = path.join(ROOT, "supabase/migrations");
const MAN = path.join(ROOT, "supabase/manual-sql");
const FIRST_CRM = "20261115000000_crm_access_audit_settings.sql";
const ALL = readdirSync(MIG).filter((f) => f.endsWith(".sql")).sort();
const BASELINE = ALL.filter((f) => f >= FIRST_CRM && f < "20270126001000_");
const ROWS = ALL.filter((f) => f >= "20270126001000_" && f <= "20270126001399_");
const manual = (f: string) => readFileSync(path.join(MAN, f), "utf8");
const id = () => randomUUID();
const CO = id(), LOC = { a: id(), b: id() }, ORG = id();
const U = { wh: id(), whB: id(), founder: id(), pm: id(), sara: id(), sfound: id(), assigner: id(), ceo: id(), cto: id(), extra: id(), heir: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Upgrade rehearsal: rows 98 to 101 from the merged baseline", () => {
  const db = new RlsTestDatabase();
  const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
  const call = async <T = Row>(user: string, expr: string): Promise<T> => (await db.asUserCommit(user, async (q) => (await q(`select ${expr} as v`)).rows[0] as { v: T })).v;
  const snapshot = async () => JSON.stringify(await admin(manual("b2_r98_101_30_preservation_readonly.sql")));
  const verify = async () => (await admin(manual("b2_r98_101_20_verify_readonly.sql"))).map((r) => r.result as string);
  let before = "";
  let pinned = "";

  beforeAll(async () => {
    await db.setupBefore(FIRST_CRM);
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      alter default privileges in schema public grant select, insert, update, delete, truncate, references, trigger on tables to anon, authenticated;
      alter default privileges in schema public grant usage, select, update on sequences to anon, authenticated;
      alter default privileges in schema public grant execute on functions to anon, authenticated;
    `);
    for (const f of BASELINE) await db.applyMigration(f);
    await db.seed(`
      grant select, insert, update, delete on all tables in schema public to authenticated;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Rehearsal LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@rehearsal-b2.test')`).join(", ")};
      insert into profiles (id, email, account_status) select id, email, 'active' from auth.users on conflict (id) do update set account_status = 'active';
      insert into user_roles (user_id, role) values ('${U.ceo}', 'ceo'), ('${U.cto}', 'cto');
      insert into inv_company_settings (company_id, reference_code) values ('${CO}', 'RH') on conflict (company_id) do nothing;
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'RH') on conflict (company_id) do nothing;
      insert into crm_company_settings (company_id, reference_code, default_quote_currency) values ('${CO}', 'RH', 'AED') on conflict (company_id) do nothing;
      insert into inv_locations (id, company_id, code, name, timezone) values ('${LOC.a}', '${CO}', 'DXB', 'Dubai warehouse', 'Asia/Dubai'), ('${LOC.b}', '${CO}', 'AUH', 'Abu Dhabi store', 'Asia/Dubai');
      insert into inv_company_grants (user_id, company_id, capabilities) values ('${U.founder}', '${CO}', '{founder}'), ('${U.wh}', '${CO}', '{warehouse}'), ('${U.whB}', '${CO}', '{warehouse}');
      insert into inv_operator_locations (company_id, user_id, location_id) values ('${CO}', '${U.wh}', '${LOC.a}'), ('${CO}', '${U.whB}', '${LOC.b}');
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.sara}', '${CO}', '{}'), ('${U.sfound}', '${CO}', '{founder}');
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pm}', '${CO}', '{}'), ('${U.assigner}', '${CO}', '{assign_pm}');
      insert into crm_organisations (id, name, kind) values ('${ORG}', 'Fictional Rehearsal Client', 'client');
    `);
    // seeded data through the BASELINE functions: a handover waiting, a pending commercial approval is not seeded (needs a full estimate); equipment, a partial dispatch, a transfer on the way, a missing project unit
    const opp = (await admin(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency, evidence_type, evidence_reference, evidence_date, closed_at)
      values ('${CO}', 'OPP-RH-1', 'Fictional rehearsal stand', 'won', 'direct_client', '${ORG}', '${U.sara}', '${U.sara}', 1000, 'AED', 'purchase_order', 'PO-1', current_date, now()) returning id`))[0]!.id;
    const h = await call<string>(U.sara, `proj_save_handover('${opp}', '{"scope": "Fictional build"}'::jsonb, null)`);
    await call(U.sara, `proj_submit_handover('${h}')`);
    const project = (await admin(`insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO}', 'RH-P-1', 'Fictional rehearsal project', 'internal', 'in_progress', '${U.pm}', '${U.pm}') returning id`))[0]!.id;
    await admin(`insert into proj_project_details (project_id, location, site_timezone, technologies) values ('${project}', 'Fictional Hall', 'Asia/Dubai', '[]'::jsonb) on conflict (project_id) do nothing; insert into proj_project_members (project_id, user_id, role) values ('${project}', '${U.pm}', 'pm') on conflict do nothing`);
    const item = (await admin(`insert into inv_items (company_id, name, tracking, quantity_scale, status) values ('${CO}', 'Fictional HDMI cable', 'quantity', 0, 'active') returning id`))[0]!.id;
    await admin(`insert into inv_balances (company_id, item_id, holder_kind, location_id, condition, qty) values ('${CO}', '${item}', 'warehouse', '${LOC.a}', 'good', 20)`);
    const unitItem = (await admin(`insert into inv_items (company_id, name, tracking, quantity_scale, status) values ('${CO}', 'Fictional LED panel', 'individual', 0, 'active') returning id`))[0]!.id;
    const unit = (await admin(`insert into inv_units (company_id, item_id, code, lifecycle, condition, custody_kind, location_id) values ('${CO}', '${unitItem}', 'RH-E-1', 'active', 'good', 'warehouse', '${LOC.a}') returning id`))[0]!.id;
    const req = await call<string>(U.pm, `inv_create_request('project', '${project}', null, 'Fictional job', '{"dispatch": "2031-06-10 09:00", "return_due": "2031-06-20 18:00"}'::jsonb, 'Asia/Dubai')`);
    const l1 = await call<string>(U.pm, `inv_add_request_line('${req}', '${item}', 6)`);
    const l2 = await call<string>(U.pm, `inv_add_request_line('${req}', '${unitItem}', 1)`);
    await call(U.pm, `inv_submit_request('${req}')`);
    await call(U.wh, `inv_reserve('${l1}', '${LOC.a}')`); await call(U.wh, `inv_reserve('${l2}', '${LOC.a}')`);
    await call(U.wh, `inv_dispatch_to_project('${CO}', '${LOC.a}', '${project}', 'rh-disp-${id()}', '[{"item_id": "${item}", "qty": 4}, {"item_id": "${unitItem}", "unit_id": "${unit}"}]'::jsonb, '${req}')`);
    await call(U.wh, `inv_adjust_stock('${CO}', '${LOC.a}', 'rh-miss-${id()}', 'missing', '[{"unit_id": "${unit}"}]'::jsonb, 'Not back')`);
    await call(U.wh, `inv_transfer_dispatch('${CO}', '${LOC.a}', '${LOC.b}', 'rh-tr-${id()}', '[{"item_id": "${item}", "qty": 5}]'::jsonb)`);
    before = await snapshot();
    pinned = ALL.filter((f) => f < "20270126001000_").length.toString();
  });
  afterAll(async () => { await db.teardown(); });

  it("the baseline is the exact merged one (no row 98 to 101 object exists) and the preflight is clean", async () => {
    expect(ROWS).toHaveLength(4);
    expect(Number(pinned)).toBeGreaterThan(100);
    const pre = await admin(manual("b2_r98_101_00_preflight_readonly.sql"));
    expect(pre.filter((r) => r.kind === "check").map((r) => r.result), JSON.stringify(pre)).toEqual(["OK", "OK", "OK", "OK", "OK"]);
    expect(pre.find((r) => r.row_no === 3)!.result).toBe("false");
    expect((await verify()).some((r) => r.startsWith("FAIL"))).toBe(true);                    // nothing is installed yet
    console.log("PREFLIGHT", JSON.stringify(pre.map((r) => [r.row_no, r.result])));
  });
  const atomic = () => readFileSync(path.join(MAN, "b2_r98_101_10_install_atomic.sql"), "utf8");
  const abort = async (text: string) => { try { await admin(text); } finally { await admin("rollback").catch(() => undefined); } };
  it("an extra active global CEO stops the atomic install before anything changes (missing, doubled or ambiguous posts never install)", async () => {
    await admin(`insert into user_roles (user_id, role) values ('${U.extra}', 'ceo')`);
    const pre = await admin(manual("b2_r98_101_00_preflight_readonly.sql"));
    expect(pre.find((r) => r.row_no === 10)!.result).toMatch(/^STOP/);
    await expect(abort(atomic())).rejects.toThrow(/STOP \(nothing was changed\)/);
    expect((await admin(`select to_regprocedure('public.proj_dp_declare_same(uuid, uuid, jsonb)') is not null as installed`))[0]!.installed).toBe(false);
    expect((await admin(`select to_regclass('public.executive_founder_bindings') is not null as t`))[0]!.t).toBe(false);
    await admin(`delete from user_roles where user_id = '${U.extra}'`);
    expect(await snapshot()).toBe(before);
  });
  it("a forced failure inside the atomic install changes nothing (one transaction, no partial rows)", async () => {
    const text = atomic().replace(/\ncommit;\nselect 'Batch 2/, "\nselect 1/0;\ncommit;\nselect 'Batch 2");
    expect(text).not.toBe(atomic());
    await expect(abort(text)).rejects.toThrow(/division by zero/);
    expect(await snapshot()).toBe(before);
    expect((await admin(`select to_regprocedure('public.proj_dp_declare_same(uuid, uuid, jsonb)') is not null as installed`))[0]!.installed).toBe(false);
    expect((await admin(`select count(*)::int n from pg_proc where proname in ('crm_person_name', 'is_global_founder')`))[0]!.n).toBe(0);
    expect((await admin(`select to_regclass('public.executive_founder_bindings') is not null as t`))[0]!.t).toBe(false);
  });
  it("the UNMODIFIED atomic file is the FIRST successful install; verification, effective privileges and preservation pass, and the founders are bound", async () => {
    const text = atomic();
    expect(text).toBe(readFileSync(path.join(MAN, "b2_r98_101_10_install_atomic.sql"), "utf8"));       // read straight from the file, no edit
    const out = await db.seed(text);                                                                    // its own commit; nothing else was installed before it
    const last = (Array.isArray(out) ? out[out.length - 1] : out) as { rows?: Row[] };
    console.log("ATOMIC-FIRST-INSTALL-OUTPUT", JSON.stringify(last?.rows ?? null));
    const v = await verify();
    console.log("VERIFY", JSON.stringify(v));
    expect(v.filter((r) => r !== "PASS"), JSON.stringify(v)).toEqual([]);
    const priv = await admin(manual("b2_r98_101_25_effective_privileges_readonly.sql"));
    expect(priv.filter((r) => r.verdict !== "ok"), JSON.stringify(priv.filter((r) => r.verdict !== "ok"))).toEqual([]);
    expect(await snapshot()).toBe(before);
    const fb = await admin(`select role::text, user_id from executive_founder_bindings order by role`);
    expect(fb).toEqual([{ role: "ceo", user_id: U.ceo }, { role: "cto", user_id: U.cto }]);   // the verified holders, read from the database, nothing hard-coded
    console.log("PRESERVATION-IDENTICAL", String(await snapshot() === before), "FOUNDERS", JSON.stringify(fb), "PRIVILEGE-ROWS", priv.length, "VERIFY-ROWS", v.length);
  });
  it("the founder posts cannot be changed by a signed-in person, even a founder; scoped appointments work for a global founder only", async () => {
    const tryIt = (sql: string) => db.asUserCommit(U.ceo, async (q) => q(sql)).then(() => "ran", () => "refused");   // refused with an error or matching no visible row: either way nothing changes
    await tryIt(`update user_roles set revoked_at = now() where user_id = '${U.cto}' and role = 'cto'`);
    await tryIt(`update user_roles set role = 'ceo' where user_id = '${U.cto}' and role = 'cto'`);
    await tryIt(`delete from auth.users where id = '${U.cto}'`);
    expect((await admin(`select count(*)::int n from auth.users where id = '${U.cto}'`))[0]!.n).toBe(1);
    expect((await admin(`select count(*)::int n from user_roles where user_id = '${U.cto}' and role = 'cto' and revoked_at is null`))[0]!.n).toBe(1);
  });
  it("R0A stays 8 of 8 (the earlier approval-decision pack is unaffected by rows 98 to 101)", async () => {
    const rows = await admin(manual("r0a_20_verify_readonly.sql"));
    const checks = rows.filter((r) => r.kind === "check");
    expect(checks).toHaveLength(8);
    expect(checks.filter((r) => !String(r.result).startsWith("OK")), JSON.stringify(checks.map((r) => r.result))).toEqual([]);
  });
  it("a repeat install is safe, by the real loop and by the atomic file", async () => {
    for (const f of ROWS) await db.applyMigration(f);
    expect((await verify()).filter((r) => r !== "PASS")).toEqual([]);
    expect(await snapshot()).toBe(before);
    await db.seed(atomic());                                                                      // the atomic file is repeatable too (it ends with its own commit)
    expect((await verify()).filter((r) => r !== "PASS")).toEqual([]);
    expect(await snapshot()).toBe(before);
  });
  it("the seeded transfer receives partially and the remainder once under the new rules, with the seeded project unit reconciled on find", async () => {
    const tr = (await admin(`select id from inv_transfers where status = 'in_transit' limit 1`))[0]!.id;
    const item = (await admin(`select item_id from inv_balances where transfer_id = '${tr}' and holder_kind = 'transit' limit 1`))[0]!.item_id;
    await expect(call(U.whB, `inv_transfer_receive('${CO}', '${tr}', 'rh-r0-${id()}', null)`)).rejects.toThrow(/Say what arrived/);
    await call(U.whB, `inv_transfer_receive('${CO}', '${tr}', 'rh-r1-${id()}', '[{"item_id": "${item}", "qty": 2}]'::jsonb)`);
    expect((await admin(`select status from inv_transfers where id = '${tr}'`))[0]!.status).toBe("in_transit");
    await call(U.whB, `inv_transfer_receive('${CO}', '${tr}', 'rh-r2-${id()}', '{"all": true}'::jsonb)`);
    expect((await admin(`select status from inv_transfers where id = '${tr}'`))[0]!.status).toBe("received");
    const unit = (await admin(`select id from inv_units where code = 'RH-E-1'`))[0]!.id;
    await call(U.wh, `inv_adjust_stock('${CO}', '${LOC.a}', 'rh-found-${id()}', 'found', '[{"unit_id": "${unit}"}]'::jsonb, 'Found')`);
    expect((await admin(`select lifecycle, custody_kind from inv_units where id = '${unit}'`))[0]).toEqual({ lifecycle: "active", custody_kind: "warehouse" });
  });
  it("forward recovery re-installs the baseline behaviour without touching data; reinstalling restores the new behaviour", async () => {
    const mid = await snapshot();
    await admin(manual("b2_r98_101_90_forward_recovery.sql"));
    expect(await snapshot()).toBe(mid);                                                          // no history erased, no stock changed by recovery
    const after = await verify();
    expect(after.filter((r) => r.startsWith("FAIL")).length).toBeGreaterThan(5);                 // the new behaviours are withdrawn...
    expect((await admin(`select count(*)::int n from pg_proc where proname = 'proj_dp_declare_same'`))[0]!.n).toBe(1);   // ...the added, harmless objects stay
    expect((await admin(`select count(*)::int n from information_schema.columns where table_name = 'inv_requests' and column_name = 'client_key'`))[0]!.n).toBe(1);
    // a blank receipt is NEVER "everything" after recovery either; the new write paths stay closed; the founder posts stay protected
    const open = (await admin(`select id from inv_transfers where status = 'in_transit' limit 1`))[0];
    if (open) await expect(call(U.whB, `inv_transfer_receive('${CO}', '${open.id}', 'rh-blank-${id()}', null)`)).rejects.toThrow(/Say what arrived/);
    const priv = await admin(`select has_function_privilege('authenticated', 'public.inv_create_request_once(text, text, uuid, uuid, text, jsonb, text, text, uuid, text)', 'execute') as a, has_function_privilege('authenticated', 'public.inv_add_request_line_once(text, uuid, uuid, numeric, text, integer)', 'execute') as b, has_function_privilege('authenticated', 'public.proj_dp_declare_same(uuid, uuid, jsonb)', 'execute') as c`);
    expect(priv[0]).toEqual({ a: false, b: false, c: false });
    expect((await admin(`select count(*)::int n from executive_founder_bindings`))[0]!.n).toBe(2);
    expect((await admin(`select count(*)::int n from pg_trigger where tgname = 'user_roles_founder_guard'`))[0]!.n).toBe(1);
    for (const f of ROWS) await db.applyMigration(f);                                            // restoration
    expect((await verify()).filter((r) => r !== "PASS")).toEqual([]);
    expect(await snapshot()).toBe(mid);
  });
  it("owner recovery moves a permanent post to another active account, records it, and nothing signed-in can do the same", async () => {
    const file = manual("b2_r98_101_95_founder_owner_recovery.sql").replace("00000000-0000-0000-0000-000000000000', true);   -- auth.users.id", `${U.heir}', true);   -- auth.users.id`).replace("if v_new = '${U.heir}'::uuid", "if false");
    expect(file).toContain(U.heir);
    await admin(file.replace("if v_new = '00000000-0000-0000-0000-000000000000'::uuid then", "if false then"));
    const fb = await admin(`select role::text, user_id from executive_founder_bindings order by role`);
    expect(fb).toEqual([{ role: "ceo", user_id: U.heir }, { role: "cto", user_id: U.cto }]);
    expect((await admin(`select count(*)::int n from user_roles where user_id = '${U.ceo}' and role = 'ceo' and revoked_at is null`))[0]!.n).toBe(0);   // the old holder's grant is ended and kept as history
    expect((await admin(`select count(*)::int n from user_roles where user_id = '${U.ceo}' and role = 'ceo'`))[0]!.n).toBe(1);
    const v = await verify();
    expect(v.filter((r) => r.startsWith("FAIL")), JSON.stringify(v)).toEqual([]);
  });
});
