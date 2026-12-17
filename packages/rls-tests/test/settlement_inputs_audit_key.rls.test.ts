import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Stability fix 3 (20270120000300_settlement_inputs_audit_key.sql): write_audit_log() read new.id, but termination_settlement_inputs is keyed by employee_id (no id column), so every
// save of the statutory leave-encashment rate by HR/Finance failed with 'record "new" has no field "id"'. The audit trigger stays ENABLED in every test here (the older seed in
// people-hr-pay-correction disabled user triggers, which hid the defect) and every write is made as the signed-in role. All data is fictional.

const MIG = "20270120000300_settlement_inputs_audit_key.sql";
const CO = "00000000-0000-0000-0000-0000000f0a01";
const CO2 = "00000000-0000-0000-0000-0000000f0b01";
const U = (n: number) => `00000000-0000-0000-0000-0000000f1${String(n).padStart(3, "0")}`;
const HR = U(1), FIN = U(2), EMP = U(3), MGR = U(4), HR2 = U(5), FIN2 = U(6), HR_D = U(7), FIN_D = U(8);
const E = (n: number) => `00000000-0000-0000-0000-0000000f2${String(n).padStart(3, "0")}`;
const E_SA = E(1), E_PL = E(2), E_AE = E(3), E_MGR = E(4), E_UN = E(5), E_SA2 = E(6), E_PL2 = E(7), E_AE2 = E(8);

const seedSql = `
  insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Settle A', 'AE', 'AED'), ('${CO2}', 'Settle B', 'AE', 'AED');
  insert into auth.users (id, email) values ${[HR, FIN, EMP, MGR, HR2, FIN2, HR_D, FIN_D].map((u, i) => `('${u}', 'settle${i}@example.invalid')`).join(",")};
  insert into user_roles (user_id, role, company_id) values
    ('${HR}', 'hr_admin', '${CO}'), ('${FIN}', 'finance', '${CO}'), ('${MGR}', 'line_manager', '${CO}'),
    ('${HR2}', 'hr_admin', '${CO2}'), ('${FIN2}', 'finance', '${CO2}'), ('${HR_D}', 'hr_admin', '${CO}'), ('${FIN_D}', 'finance', '${CO}');
  insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
    ('${E_MGR}', '${MGR}', 'ST-00', '${CO}', 'AE', 'Mina', 'Manager', '2023-01-01', 'Manager'),
    ('${E_SA}', null, 'ST-01', '${CO}', 'SA', 'Sami', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_PL}', null, 'ST-02', '${CO}', 'PL', 'Pola', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_AE}', '${EMP}', 'ST-03', '${CO}', 'AE', 'Amal', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_UN}', null, 'ST-04', '${CO}', 'SA', 'Uma', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_SA2}', null, 'ST-05', '${CO}', 'SA', 'Sana', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_PL2}', null, 'ST-06', '${CO}', 'PL', 'Piotr', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_AE2}', null, 'ST-07', '${CO}', 'AE', 'Aziz', 'Fictional', '2024-01-01', 'Analyst');
  update employees set manager_id = '${E_MGR}' where id in ('${E_SA}', '${E_UN}');`;

type Err = { ok: false; code?: string; message: string };
type Ok = { ok: true; rowCount: number };
const upsert = (emp: string, rate: number) =>
  `insert into termination_settlement_inputs (employee_id, leave_encashment_daily_rate) values ('${emp}', ${rate}) on conflict (employee_id) do update set leave_encashment_daily_rate = excluded.leave_encashment_daily_rate`;
const RLS_MSG = /^new row violates row-level security policy.*termination_settlement_inputs/;

function helpers(db: RlsTestDatabase) {
  const attempt = async (uid: string | null, sql: string): Promise<Ok | Err> => {
    try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true, rowCount: r.rowCount ?? 0 }; }
    catch (e) { return { ok: false, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };
  const rows = (sql: string) => db.seed(sql).then((r) => r.rows as Record<string, any>[]);
  const inputs = (emp?: string) => rows(`select employee_id, leave_encashment_daily_rate::float8 as rate, entered_by, entered_at from termination_settlement_inputs ${emp ? `where employee_id = '${emp}'` : ""} order by employee_id`);
  const audit = (emp?: string) =>
    rows(`select record_id, action, actor_id, company_id, actor_role, actor_roles::text[] as roles, origin, before_data, after_data from audit_log where table_name = 'termination_settlement_inputs' ${emp ? `and record_id = '${emp}'` : ""} order by occurred_at, id`);
  const counts = async () => ({ inputs: (await inputs()).length, audit: (await audit()).length });
  const setActive = (uid: string, active: boolean) => db.seed(`update profiles set is_active = ${active}, account_status = '${active ? "active" : "deactivated"}' where id = '${uid}'`);
  return { attempt, rows, inputs, audit, counts, setActive };
}

describe("BEFORE the fix: the rate save fails for the permitted roles (audit trigger reads a missing id)", () => {
  const db = new RlsTestDatabase();
  const h = helpers(db);
  beforeAll(async () => { await db.setupBefore(MIG, { supabaseDefaults: true }); await db.seed(seedSql); }, 180_000);
  afterAll(async () => { await db.teardown(); });

  for (const [who, uid] of [["HR Admin", HR], ["Finance", FIN]] as const) {
    it(`${who} saving the Saudi rate fails with the audit-key error; no row, no audit row`, async () => {
      const r = await h.attempt(uid, upsert(E_SA, 120));
      expect(r.ok).toBe(false);
      expect((r as Err).message).toMatch(/record "new" has no field "id"/);
      expect(await h.counts()).toEqual({ inputs: 0, audit: 0 });
    });
  }
});

describe("AFTER the fix: save works, is attributed and audited with record_id = employee_id", () => {
  const db = new RlsTestDatabase();
  const h = helpers(db);
  beforeAll(async () => { await db.setup(); await db.seed(seedSql); }, 180_000);
  afterAll(async () => { await db.teardown(); });

  const cases = [["HR Admin", HR, "hr_admin", E_SA, "SA"], ["Finance", FIN, "finance", E_PL, "PL"], ["HR Admin", HR, "hr_admin", E_PL2, "PL"], ["Finance", FIN, "finance", E_SA2, "SA"]] as const;
  for (const [who, uid, role, emp, cc] of cases) {
    it(`${who} saves then changes the ${cc} rate: persisted, stamped, exactly one audit row per write`, async () => {
      const t0 = (await h.rows("select now() as t"))[0]!.t as Date;
      const i = await h.attempt(uid, upsert(emp, 100));
      expect(i).toEqual({ ok: true, rowCount: 1 });
      let stored = await h.inputs(emp);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ employee_id: emp, rate: 100, entered_by: uid });
      expect((stored[0]!.entered_at as Date).getTime()).toBeGreaterThanOrEqual(t0.getTime());
      let a = await h.audit(emp);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ record_id: emp, action: "insert", actor_id: uid, company_id: CO, origin: "user", before_data: null });
      expect(a[0]!.actor_role).toBe(role);
      expect(a[0]!.roles).toEqual([role]);
      expect(a[0]!.after_data).toMatchObject({ employee_id: emp, entered_by: uid });
      expect(Number(a[0]!.after_data.leave_encashment_daily_rate)).toBe(100);

      const u = await h.attempt(uid, upsert(emp, 175.5));
      expect(u).toEqual({ ok: true, rowCount: 1 });
      stored = await h.inputs(emp);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ rate: 175.5, entered_by: uid });
      a = await h.audit(emp);
      expect(a.map((x) => x.action)).toEqual(["insert", "update"]);
      expect(a[1]).toMatchObject({ record_id: emp, actor_id: uid, company_id: CO, origin: "user" });
      expect(a[1]!.roles).toEqual([role]);
      expect(Number(a[1]!.before_data.leave_encashment_daily_rate)).toBe(100);
      expect(Number(a[1]!.after_data.leave_encashment_daily_rate)).toBe(175.5);
    });
  }

  it("the second role over the same employee takes over attribution: Finance updates the HR-entered row", async () => {
    const r = await h.attempt(FIN, upsert(E_SA, 190));
    expect(r).toEqual({ ok: true, rowCount: 1 });
    expect((await h.inputs(E_SA))[0]).toMatchObject({ rate: 190, entered_by: FIN });
    const a = await h.audit(E_SA);
    expect(a.map((x) => x.action)).toEqual(["insert", "update", "update"]);
    expect(a[2]).toMatchObject({ actor_id: FIN, record_id: E_SA });
    expect(a[2]!.roles).toEqual(["finance"]);
  });

  it("UAE: an AE employee with no settlement input row is unaffected by the other saves; saving for AE has the identical audit shape", async () => {
    expect(await h.inputs(E_AE)).toEqual([]);
    expect(await h.audit(E_AE)).toEqual([]);
    const r = await h.attempt(HR, upsert(E_AE, 80));
    expect(r).toEqual({ ok: true, rowCount: 1 });
    const a = await h.audit(E_AE);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ record_id: E_AE, action: "insert", actor_id: HR, company_id: CO, origin: "user" });
    expect(a[0]!.roles).toEqual(["hr_admin"]);
    expect(Number(a[0]!.after_data.leave_encashment_daily_rate)).toBe(80);
  });

  describe("unauthorised writers are still refused; table and audit counts do not move", () => {
    const refusedUpsert = async (uid: string, emp: string) => {
      const before = { inputs: await h.inputs(), audit: await h.audit(), c: await h.counts() };
      const r = await h.attempt(uid, upsert(emp, 999));
      expect(r.ok).toBe(false);
      expect((r as Err).code).toBe("42501");
      expect((r as Err).message).toMatch(RLS_MSG);
      expect(await h.inputs()).toEqual(before.inputs);
      expect(await h.audit()).toEqual(before.audit);
      expect(await h.counts()).toEqual(before.c);
    };
    beforeAll(async () => { await h.attempt(HR, upsert(E_UN, 50)); }); // an existing row, so both the insert path (E_SA2-like fresh) and the update path are tried
    const who: [string, string][] = [["an ordinary employee", EMP], ["a line manager of the employee", MGR], ["HR Admin of another company", HR2], ["Finance of another company", FIN2]];
    for (const [label, uid] of who) {
      it(`${label}: refused on a new row (insert path)`, async () => { await refusedUpsert(uid, E_AE2); });
      it(`${label}: refused on an existing row (update path), rate unchanged`, async () => {
        await refusedUpsert(uid, E_UN);
        expect((await h.inputs(E_UN))[0]).toMatchObject({ rate: 50, entered_by: HR });
      });
    }
    for (const [label, uid, role] of [["HR Admin", HR_D, "hr_admin"], ["Finance", FIN_D, "finance"]] as const) {
      it(`KNOWN LIMIT (not in this fix): a deactivated ${label} of the right company - pinned CURRENT behaviour`, async () => {
        await h.setActive(uid, false);
        expect((await h.rows(`select is_active, account_status from profiles where id = '${uid}'`))[0]).toEqual({ is_active: false, account_status: "deactivated" });
        const before = await h.counts();
        const r = await h.attempt(uid, upsert(E_MGR, 60));
        // OBSERVED, unchanged by this fix: the policy uses has_role(), which ignores account status
        expect(r).toEqual({ ok: true, rowCount: 1 });
        expect(await h.counts()).toEqual({ inputs: before.inputs + 1, audit: before.audit + 1 });
        const a = await h.audit(E_MGR);
        expect(a[a.length - 1]).toMatchObject({ actor_id: uid, record_id: E_MGR, action: "insert" });
        expect(a[a.length - 1]!.roles).toEqual([role]);
        await db.seed(`delete from termination_settlement_inputs where employee_id = '${E_MGR}'`);
        await h.setActive(uid, true);
      });
    }
  });

  describe("controls", () => {
    const COMP_ID = "00000000-0000-0000-0000-0000000f3001";
    it("an id-keyed table still audits with record_id = the row id (employees.job_title by HR)", async () => {
      expect(await h.attempt(HR, `update employees set job_title = 'Senior Analyst' where id = '${E_SA}'`)).toEqual({ ok: true, rowCount: 1 });
      const a = await h.rows(`select record_id, action, actor_id, company_id, origin, actor_roles::text[] as roles from audit_log where table_name = 'employees' and record_id = '${E_SA}' order by occurred_at desc, id desc limit 1`);
      expect(a[0]).toMatchObject({ record_id: E_SA, action: "update", actor_id: HR, company_id: CO, origin: "user" });
      expect(a[0]!.roles).toEqual(["hr_admin"]);
    });
    it("sensitive keys stay redacted: a compensation bank_iban is '[redacted]' in the audit row, record_id is the row id", async () => {
      const r = await h.attempt(HR, `insert into compensation_details (id, employee_id, effective_from, base_salary, currency, created_by, bank_iban) values ('${COMP_ID}', '${E_SA}', '2024-01-01', 4000, 'SAR', '${HR}', 'SA0380000000608010167519')`);
      expect(r).toEqual({ ok: true, rowCount: 1 });
      const a = await h.rows(`select record_id, actor_id, origin, after_data from audit_log where table_name = 'compensation_details' and record_id = '${COMP_ID}'`);
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ actor_id: HR, origin: "user" });
      expect(a[0]!.after_data.bank_iban).toBe("[redacted]");
      expect(JSON.stringify(a[0]!.after_data)).not.toContain("SA0380000000608010167519");
    });
    it("a no-JWT superuser write to termination_settlement_inputs audits with origin 'system', actor null, record_id = employee_id", async () => {
      // OBSERVED: with no JWT the stamp trigger sets entered_by := auth.uid() = null, so a plain superuser write violates NOT NULL and cannot land at all. Only the STAMP trigger is
      // switched off for this control; the AUDIT trigger stays enabled and is what is under test.
      await db.seed(`alter table termination_settlement_inputs disable trigger termination_settlement_inputs_stamp;
        update termination_settlement_inputs set leave_encashment_daily_rate = 6 where employee_id = '${E_PL2}';
        alter table termination_settlement_inputs enable trigger termination_settlement_inputs_stamp;`);
      const a = await h.audit(E_PL2);
      const last = a[a.length - 1]!;
      expect(last).toMatchObject({ record_id: E_PL2, actor_id: null, origin: "system", company_id: CO });
      expect(last.action).toBe("update"); // E_PL2 already had an HR row from the cases above
    });
  });
});
