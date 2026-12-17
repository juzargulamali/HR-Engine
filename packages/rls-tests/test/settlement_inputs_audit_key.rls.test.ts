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
const E_SA = E(1), E_PL = E(2), E_AE = E(3), E_MGR = E(4), E_UN = E(5), E_SA2 = E(6), E_PL2 = E(7), E_AE2 = E(8), E_SA3 = E(9), E_PL3 = E(10);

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
    ('${E_AE2}', null, 'ST-07', '${CO}', 'AE', 'Aziz', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_SA3}', null, 'ST-08', '${CO}', 'SA', 'Salma', 'Fictional', '2024-01-01', 'Analyst'),
    ('${E_PL3}', null, 'ST-09', '${CO}', 'PL', 'Pawel', 'Fictional', '2024-01-01', 'Analyst');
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
  const select = async (uid: string | null, sql: string) => {
    try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rows: r.rows as Record<string, any>[] }; }
    catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };
  const rows = (sql: string) => db.seed(sql).then((r) => r.rows as Record<string, any>[]);
  const inputs = (emp?: string) => rows(`select employee_id, leave_encashment_daily_rate::float8 as rate, entered_by, entered_at from termination_settlement_inputs ${emp ? `where employee_id = '${emp}'` : ""} order by employee_id`);
  const audit = (emp?: string) =>
    rows(`select record_id, action, actor_id, company_id, actor_role, actor_roles::text[] as roles, origin, before_data, after_data from audit_log where table_name = 'termination_settlement_inputs' ${emp ? `and record_id = '${emp}'` : ""} order by occurred_at, id`);
  const counts = async () => ({ inputs: (await inputs()).length, audit: (await audit()).length });
  const setActive = (uid: string, active: boolean) => db.seed(`update profiles set is_active = ${active}, account_status = '${active ? "active" : "deactivated"}' where id = '${uid}'`);
  return { attempt, select, rows, inputs, audit, counts, setActive };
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

  it("BEFORE: the old policies (to public, no account-status check) let a DEACTIVATED HR Admin read the row; their save still fails with the audit-key error", async () => {
    await db.seed(`alter table termination_settlement_inputs disable trigger termination_settlement_inputs_stamp;
      alter table termination_settlement_inputs disable trigger audit_termination_settlement_inputs;
      insert into termination_settlement_inputs (employee_id, leave_encashment_daily_rate, entered_by) values ('${E_PL}', 33, '${HR}');
      alter table termination_settlement_inputs enable trigger termination_settlement_inputs_stamp;
      alter table termination_settlement_inputs enable trigger audit_termination_settlement_inputs;`);
    await h.setActive(HR_D, false);
    try {
      expect((await h.rows(`select is_active, account_status from profiles where id = '${HR_D}'`))[0]).toEqual({ is_active: false, account_status: "deactivated" });
      const sel = await h.select(HR_D, `select employee_id from termination_settlement_inputs where employee_id = '${E_PL}'`);
      expect(sel).toEqual({ ok: true, rows: [{ employee_id: E_PL }] });
      const r = await h.attempt(HR_D, upsert(E_PL, 44));
      expect(r.ok).toBe(false);
      expect((r as Err).message).toMatch(/record "new" has no field "id"/);
      expect((await h.inputs(E_PL))[0]).toMatchObject({ rate: 33, entered_by: HR });
    } finally { await h.setActive(HR_D, true); }
  });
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
  });

  describe("a DEACTIVATED HR Admin / Finance of the right company is denied every operation (session_account_active in both policies)", () => {
    const plain = (emp: string, rate: number) => `insert into termination_settlement_inputs (employee_id, leave_encashment_daily_rate) values ('${emp}', ${rate})`;
    const roles = [["HR Admin", HR_D, "hr_admin"], ["Finance", FIN_D, "finance"]] as const;
    // [label, employee, state]; the new-record employees have no row, the existing ones were written above by active HR/Finance
    const targets = [["SA new", E_SA3, "new"], ["PL new", E_PL3, "new"], ["UAE new", E_MGR, "new"], ["SA existing", E_SA, "existing"], ["PL existing", E_PL, "existing"], ["UAE existing", E_AE, "existing"]] as const;
    for (const [who, uid, role] of roles) {
      it(`${who}: active is authorised (positive control); once deactivated every read and write is denied, nothing stored, no audit entry; works again on reactivation`, async () => {
        // positive control while ACTIVE: can read and upsert an existing row and a new row (new one removed afterwards by the superuser)
        expect((await h.select(uid, `select employee_id from termination_settlement_inputs where employee_id = '${E_SA}'`)).ok).toBe(true);
        expect(((await h.select(uid, `select employee_id from termination_settlement_inputs where employee_id = '${E_SA}'`)) as any).rows).toHaveLength(1);
        expect(await h.attempt(uid, upsert(E_SA, 70))).toEqual({ ok: true, rowCount: 1 });
        expect(await h.attempt(uid, upsert(E_MGR, 71))).toEqual({ ok: true, rowCount: 1 });
        await db.seed(`delete from termination_settlement_inputs where employee_id = '${E_MGR}'`);

        await h.setActive(uid, false);
        try {
          expect((await h.rows(`select is_active, account_status from profiles where id = '${uid}'`))[0]).toEqual({ is_active: false, account_status: "deactivated" });
          expect((await h.rows(`select count(*)::int as n from user_roles where user_id = '${uid}' and role = '${role}' and revoked_at is null`))[0]!.n).toBe(1); // role still granted: only the account status differs
          const base = { inputs: await h.inputs(), audit: await h.audit() };
          const unchanged = async () => {
            expect(await h.inputs()).toEqual(base.inputs); // rate, entered_by, entered_at of every row (committed superuser read-back)
            expect(await h.audit()).toEqual(base.audit); // no successful audit entry
          };
          for (const [label, emp, state] of targets) {
            const exists = state === "existing";
            expect((await h.inputs(emp)).length, `${label} fixture`).toBe(exists ? 1 : 0);
            // (a) SELECT: 0 rows, no error, although the row exists
            const sel = await h.select(uid, `select employee_id from termination_settlement_inputs where employee_id = '${emp}'`);
            expect(sel, `${label} select`).toEqual({ ok: true, rows: [] });
            expect((await h.select(uid, "select employee_id from termination_settlement_inputs")), `${label} select all`).toEqual({ ok: true, rows: [] });
            // (b) plain INSERT: refused by RLS (the check runs before any unique-key conflict, so the same for new and existing)
            const ins = await h.attempt(uid, plain(emp, 901));
            expect(ins.ok, `${label} insert`).toBe(false);
            expect((ins as Err).code, `${label} insert`).toBe("42501");
            expect((ins as Err).message, `${label} insert`).toMatch(RLS_MSG);
            // (c) the app's upsert (insert ... on conflict (employee_id) do update): refused at the insert with-check, nothing changed
            const ups = await h.attempt(uid, upsert(emp, 902));
            expect(ups.ok, `${label} upsert`).toBe(false);
            expect((ups as Err).code, `${label} upsert`).toBe("42501");
            expect((ups as Err).message, `${label} upsert`).toMatch(RLS_MSG);
            // (d) UPDATE: the using clause hides the row, 0 rows changed
            expect(await h.attempt(uid, `update termination_settlement_inputs set leave_encashment_daily_rate = 903 where employee_id = '${emp}'`), `${label} update`).toEqual({ ok: true, rowCount: 0 });
            // (e) DELETE: nothing removed
            expect(await h.attempt(uid, `delete from termination_settlement_inputs where employee_id = '${emp}'`), `${label} delete`).toEqual({ ok: true, rowCount: 0 });
            expect((await h.inputs(emp)).length, `${label} row presence`).toBe(exists ? 1 : 0);
            await unchanged();
          }
        } finally { await h.setActive(uid, true); }
        expect((await h.rows(`select is_active, account_status from profiles where id = '${uid}'`))[0]).toEqual({ is_active: true, account_status: "active" });

        // reactivated: the same identity works again, one correctly attributed audit event
        const n0 = (await h.audit(E_SA)).length;
        expect(await h.attempt(uid, upsert(E_SA, 72))).toEqual({ ok: true, rowCount: 1 });
        expect((await h.inputs(E_SA))[0]).toMatchObject({ rate: 72, entered_by: uid });
        const a = await h.audit(E_SA);
        expect(a).toHaveLength(n0 + 1);
        expect(a[a.length - 1]).toMatchObject({ actor_id: uid, record_id: E_SA, action: "update" });
        expect(a[a.length - 1]!.roles).toEqual([role]);
      });
    }
  });

  describe("anonymous behaviour is preserved (no applicable policy)", () => {
    it("anon SELECT returns 0 rows with no error; anon INSERT and upsert are refused by row level security", async () => {
      expect((await h.inputs()).length).toBeGreaterThan(0);
      expect(await h.select(null, "select employee_id from termination_settlement_inputs")).toEqual({ ok: true, rows: [] });
      const before = { inputs: await h.inputs(), audit: await h.audit() };
      for (const sql of [`insert into termination_settlement_inputs (employee_id, leave_encashment_daily_rate) values ('${E_AE2}', 5)`, upsert(E_AE2, 5), upsert(E_SA, 5)]) {
        const r = await h.attempt(null, sql);
        expect(r.ok).toBe(false);
        expect((r as Err).code).toBe("42501");
        expect((r as Err).message).toMatch(RLS_MSG);
      }
      expect(await h.inputs()).toEqual(before.inputs);
      expect(await h.audit()).toEqual(before.audit);
    });
  });

  describe("policy shape", () => {
    it("exactly two policies on termination_settlement_inputs, to authenticated only, both requiring session_account_active()", async () => {
      const p = await h.rows(`select policyname, cmd, roles::text as roles, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'termination_settlement_inputs' order by policyname`);
      expect(p.map((x) => x.policyname)).toEqual(["termination_settlement_inputs_select", "termination_settlement_inputs_write"]);
      expect(p.map((x) => x.cmd)).toEqual(["SELECT", "ALL"]);
      for (const x of p) {
        expect(x.roles).toBe("{authenticated}");
        expect(x.qual).toContain("session_account_active");
      }
      expect(p[1]!.with_check).toContain("session_account_active");
    });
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
