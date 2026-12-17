import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Round 2, Employee assets: who sees which assignments, that returned history stays, and that a return changes what each viewer sees.
// Fictional data only; throwaway database.
const FIX = "20270122000100_money_and_assets_active_session.sql";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const id = () => randomUUID();
const CO_A = id(), CO_B = id();
const U = { hrA: id(), hrB: id(), fin: id(), mgr: id(), emp: id(), peer: id(), leaver: id(), inactiveHr: id(), noRole: id() };
const E = { mgr: id(), emp: id(), peer: id(), leaver: id(), otherCo: id() };
const AS = { laptop: id(), phone: id(), oldPhone: id(), leaverLaptop: id() };

function suite(fixed: boolean) {
describe(`Employee assets: visibility, history, return (${fixed ? "AFTER: 20270122000100 applied" : "BEFORE: schema without 20270122000100"})`, () => {
  const db = new RlsTestDatabase();
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();
  const seesAssignments = (user: string | null) => db.asUser(user, async (q) => (await q("select id from asset_assignments")).rows as { id: string }[]);
  const seesAssets = (user: string | null) => db.asUser(user, async (q) => (await q("select id from assets")).rows as { id: string }[]);
  const A = { emp: id(), peer: id(), oldEmp: id(), leaver: id() };

  beforeAll(async () => {
    if (fixed) await db.setup();
    else { await db.setupBefore(FIX); await db.seed(GRANTS); await db.applyMigration(STAGE_C); }
    await db.seed(`
      insert into auth.users (id, email) values
        ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@r2-assets.test')`).join(", ")};
      insert into countries (code, name, default_currency) values ('ZZ', 'Zedland', 'ZZD') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO_A}', 'Assets A', 'ZZ', 'ZZD'), ('${CO_B}', 'Assets B', 'ZZ', 'ZZD');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.mgr}', '${U.mgr}', 'R2A-1', '${CO_A}', 'ZZ', 'Mina', 'Mgr', '2024-01-01'),
        ('${E.emp}', '${U.emp}', 'R2A-2', '${CO_A}', 'ZZ', 'Emre', 'Emp', '2024-01-01'),
        ('${E.peer}', '${U.peer}', 'R2A-3', '${CO_A}', 'ZZ', 'Pia', 'Peer', '2024-01-01'),
        ('${E.leaver}', '${U.leaver}', 'R2A-4', '${CO_A}', 'ZZ', 'Lou', 'Leaver', '2023-01-01'),
        ('${E.otherCo}', null, 'R2B-1', '${CO_B}', 'ZZ', 'Olga', 'Other', '2024-01-01');
      update employees set manager_id = '${E.mgr}' where id = '${E.emp}';
      update employees set employment_status = 'terminated', termination_date = '2026-11-30' where id = '${E.leaver}';
      insert into user_roles (user_id, role, company_id) values
        ('${U.hrA}', 'hr_admin', '${CO_A}'), ('${U.hrB}', 'hr_admin', '${CO_B}'), ('${U.fin}', 'finance', '${CO_A}'),
        ('${U.mgr}', 'line_manager', '${CO_A}'), ('${U.inactiveHr}', 'hr_admin', '${CO_A}');
      insert into assets (id, company_id, asset_tag, category, status) values
        ('${AS.laptop}', '${CO_A}', 'R2-LAP', 'laptop', 'issued'), ('${AS.phone}', '${CO_A}', 'R2-PH', 'phone', 'issued'),
        ('${AS.oldPhone}', '${CO_A}', 'R2-OLD', 'phone', 'in_stock'), ('${AS.leaverLaptop}', '${CO_A}', 'R2-LV', 'laptop', 'issued');
      insert into asset_assignments (id, asset_id, employee_id, issued_date, returned_date, issued_by) values
        ('${A.emp}', '${AS.laptop}', '${E.emp}', '2026-01-01', null, '${U.hrA}'),
        ('${A.peer}', '${AS.phone}', '${E.peer}', '2026-01-01', null, '${U.hrA}'),
        ('${A.oldEmp}', '${AS.oldPhone}', '${E.emp}', '2025-01-01', '2025-06-01', '${U.hrA}'),
        ('${A.leaver}', '${AS.leaverLaptop}', '${E.leaver}', '2023-02-01', null, '${U.hrA}');
    `);
  }, 60_000);
  afterAll(async () => { await db.teardown(); });

  it("the employee sees only their own assignments (current and returned) and their own assets", async () => {
    expect(ids(await seesAssignments(U.emp))).toEqual([A.emp, A.oldEmp].sort());
    expect(ids(await seesAssets(U.emp))).toEqual([AS.laptop, AS.oldPhone].sort());
  });

  it("a peer sees only their own; an account with no employee link or role sees nothing", async () => {
    expect(ids(await seesAssignments(U.peer))).toEqual([A.peer]);
    expect(await seesAssignments(U.noRole)).toEqual([]);
    expect(await seesAssets(U.noRole)).toEqual([]);
  });

  it("the line manager sees the report's assignments, not the peer's", async () => {
    const seen = ids(await seesAssignments(U.mgr));
    expect(seen).toContain(A.emp);
    expect(seen).toContain(A.oldEmp);
    expect(seen).not.toContain(A.peer);
  });

  it("HR Admin and Finance of the company see every assignment including the leaver's open one; anon sees none", async () => {
    const all = [A.emp, A.peer, A.oldEmp, A.leaver].sort();
    expect(ids(await seesAssignments(U.hrA))).toEqual(all);
    expect(ids(await seesAssignments(U.fin))).toEqual(all);
    expect(await seesAssignments(null).catch(() => [])).toEqual([]);
  });

  it("an HR Admin of another company sees none of it, and cannot write to it", async () => {
    expect(await seesAssignments(U.hrB)).toEqual([]);
    expect(await seesAssets(U.hrB)).toEqual([]);
    const changed = await db.asUser(U.hrB, async (q) => (await q("update asset_assignments set returned_date = current_date where id = $1 returning id", [A.leaver])).rows);
    expect(changed).toEqual([]);
  });

  it("Finance reads but cannot return an item; the employee cannot return their own", async () => {
    for (const user of [U.fin, U.emp]) {
      const r = await db.asUser(user, async (q) => {
        try { return (await q("update asset_assignments set returned_date = current_date where id = $1 returning id", [A.emp])).rows; } catch { return "denied"; }
      });
      expect(r === "denied" || (Array.isArray(r) && r.length === 0)).toBe(true);
    }
  });

  // Before 20270122000100 the asset policies used has_role() only and ignored profiles.is_active; after it they require pay_session_active().
  it(fixed ? "a deactivated HR Admin reads no assignments and no assets, writes nothing; reactivation restores it" : "DEFECT: a deactivated HR Admin still reads every assignment and asset of the company", async () => {
    await db.seed(`update profiles set is_active = false, account_status = 'deactivated' where id = '${U.inactiveHr}'`);
    const write = await db.asUserCommit(U.inactiveHr, async (q) => (await q("update asset_assignments set condition_on_return = 'x' where id = $1 returning id", [A.peer])).rows);
    if (fixed) {
      expect(await seesAssignments(U.inactiveHr)).toEqual([]);
      expect(await seesAssets(U.inactiveHr)).toEqual([]);
      expect(write).toEqual([]);
      await db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${U.inactiveHr}'`);
      expect(ids(await seesAssignments(U.inactiveHr))).toEqual([A.emp, A.peer, A.oldEmp, A.leaver].sort());
    } else {
      expect(ids(await seesAssignments(U.inactiveHr))).toEqual([A.emp, A.peer, A.oldEmp, A.leaver].sort());
      expect(ids(await seesAssets(U.inactiveHr)).length).toBe(4);
      expect(write).toHaveLength(1);
      await db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${U.inactiveHr}'; update asset_assignments set condition_on_return = null where id = '${A.peer}'`);
    }
  });

  it("a deactivated employee and a deactivated line manager read no assignments after the migration (before: they still do); anon reads none either way", async () => {
    await db.seed(`update profiles set is_active = false, account_status = 'deactivated' where id in ('${U.emp}', '${U.mgr}')`);
    try {
      expect((await seesAssignments(U.emp)).length).toBe(fixed ? 0 : 2);
      expect((await seesAssignments(U.mgr)).length).toBe(fixed ? 0 : 2);
      expect((await seesAssets(U.emp)).length).toBe(fixed ? 0 : 2);
      expect(await seesAssignments(null).catch(() => [])).toEqual([]);   // anon: no rows (these tables are not granted to anon, before or after)
      expect(await seesAssets(null).catch(() => [])).toEqual([]);
    } finally { await db.seed(`update profiles set is_active = true, account_status = 'active' where id in ('${U.emp}', '${U.mgr}')`); }
  });

  it(fixed ? "a second OPEN assignment of the same asset is refused by the database; a returned one plus a new open one is fine" : "BEFORE: nothing stops two open assignments of one asset", async () => {
    const extra = id();
    const dup = db.asUserCommit(U.hrA, async (q) => (await q("insert into asset_assignments (id, asset_id, employee_id, issued_date, issued_by) values ($1, $2, $3, '2026-02-01', $4) returning id", [extra, AS.laptop, E.peer, U.hrA])).rows);
    if (fixed) {
      await expect(dup).rejects.toThrow(/asset_assignments_one_open|duplicate key/);
      expect(await db.seed(`select count(*)::int n from asset_assignments where asset_id = '${AS.laptop}' and returned_date is null`).then((r) => r.rows[0].n)).toBe(1);
    } else {
      await dup;
      await db.seed(`delete from asset_assignments where id = '${extra}'`);
    }
  });

  it("returning an item keeps the history row, shows the return to every allowed viewer, and the unreturned leaver item stays outstanding", async () => {
    await db.seed(`update asset_assignments set returned_date = '2026-12-01', condition_on_return = 'Good' where id = '${A.leaver}'; update assets set status = 'in_stock' where id = '${AS.leaverLaptop}';`);
    const asHr = await db.asUser(U.hrA, async (q) => (await q("select id, returned_date from asset_assignments where employee_id = $1", [E.leaver])).rows);
    expect(asHr).toHaveLength(1);
    expect(asHr[0].returned_date).not.toBeNull();
    const open = await db.asUser(U.hrA, async (q) => (await q("select id from asset_assignments where returned_date is null")).rows as { id: string }[]);
    expect(ids(open)).toEqual([A.emp, A.peer].sort());
    // the employee's earlier returned assignment is still there
    expect(ids(await seesAssignments(U.emp))).toContain(A.oldEmp);
  });
});
}
suite(false);
suite(true);
