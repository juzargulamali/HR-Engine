import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Stage B (20270119000200) and Stage B3 (20270119000260_hr_active_audit_and_edit.sql, audit_log_select_hr + employees_update_hr + employees_insert_hr require session_account_active())
// of the employee private fields, proved at the PAYLOAD boundary. Stage B2 (20270119000250) also runs here (employees_dob_hr_only_guard), so a date-of-birth write is judged by ITS message first.
//
// audit_log.before_data / after_data hold the WHOLE employee row as JSON, so the proof is not "which ids come back" but "does the JSON text of the columns the caller can actually select contain the
// distinctive private values". Nothing prints a value: every assertion is on a boolean or a count. All data is fictional.

const CO = "00000000-0000-0000-0000-0000000e0a01";
const CO_OTHER = "00000000-0000-0000-0000-0000000e0b01";
const U = (n: number) => `00000000-0000-0000-0000-0000000e1${String(n).padStart(3, "0")}`;
const HR = U(1), HR_DEACT = U(2), HR_REVOKED = U(3), HR_OTHER = U(4), HR_COUNTRY = U(5), SYSADMIN = U(6), EMP_SELF = U(7), HR_DEACT_WRITE = U(8);
const E_TARGET = "00000000-0000-0000-0000-0000000e2001";
const E_NEW = "00000000-0000-0000-0000-0000000e2002";
const COMP_ID = "00000000-0000-0000-0000-0000000e3001";
const CONTRACT_ID = "00000000-0000-0000-0000-0000000e3002";
// real audited writes by the ACTIVE HR Admin: compensation (insert + update, marker in the allowances JSON: bank_* values are masked by the audit trigger) and a contract (insert); distinctive fictional markers
const COMP = { before: "CompAllowanceMarkerOne", after: "CompAllowanceMarkerTwo" };
const CONTRACT_MARK = "contracts/audit-marker-one.pdf";
const LISTED = ["employees", "compensation_details", "employment_contracts", "leave_requests", "leave_ledger", "comp_day_ledger", "approvals", "reimbursement_claims", "timesheets", "payroll_export_runs", "generated_letters"] as const;
const catMarker = (t: string) => `cat-marker-${t}`;

const OLD = { personal_email: "audit.old.marker@example.invalid", phone: "+000 111 0001", date_of_birth: "1977-07-07" };
const NEW = { personal_email: "audit.new.marker@example.invalid", phone: "+000 111 0002", date_of_birth: "1988-08-08" };
const FIELDS = ["personal_email", "phone", "date_of_birth"] as const;
type Field = (typeof FIELDS)[number];
const GUARD_MESSAGE = /^This account is not active, so it cannot change protected employee fields\.$/;
const DOB_UPDATE_MESSAGE = /^Only active HR can change a date of birth\.$/; // Stage B2 guard: employees_dob_hr_only_guard sorts before employees_private_fields_active_guard, so it answers first
const DOB_INSERT_MESSAGE = /^Only active HR can set a date of birth\.$/;
const RLS_INSERT_MESSAGE = /^new row violates row-level security policy for table "employees"$/;
const ATTEMPT: Record<Field, string> = { personal_email: "attempt.edit@example.invalid", phone: "+000 111 7777", date_of_birth: "2002-02-02" };

describe("Stages B and B3: audit rows (every listed category), HR employee edits and private-field writes need an active account", () => {
  const db = new RlsTestDatabase();

  const setActive = (uid: string, active: boolean) =>
    db.seed(`update profiles set is_active = ${active}, account_status = '${active ? "active" : "deactivated"}' where id = '${uid}'`);

  beforeAll(async () => {
    await db.setup();
    const users = [HR, HR_DEACT, HR_REVOKED, HR_OTHER, HR_COUNTRY, SYSADMIN, EMP_SELF, HR_DEACT_WRITE];
    await db.seed(`
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Audit A', 'AE', 'AED'), ('${CO_OTHER}', 'Audit B', 'AE', 'AED');
      insert into auth.users (id, email) values ${users.map((u, i) => `('${u}', 'audit${i}@example.invalid')`).join(",")};
      insert into user_roles (user_id, role, company_id, country_code, revoked_at) values
        ('${HR}', 'hr_admin', '${CO}', null, null), ('${HR_DEACT}', 'hr_admin', '${CO}', null, null), ('${HR_DEACT_WRITE}', 'hr_admin', '${CO}', null, null),
        ('${HR_REVOKED}', 'hr_admin', '${CO}', null, now()), ('${HR_OTHER}', 'hr_admin', '${CO_OTHER}', null, null), ('${HR_COUNTRY}', 'hr_admin', '${CO}', 'AE', null),
        ('${SYSADMIN}', 'sys_admin', null, null, null);
      -- seed runs as the superuser (no JWT), so the audit trigger records the creation row with the OLD markers
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, personal_email, phone, date_of_birth) values
        ('${E_TARGET}', '${EMP_SELF}', 'AU-01', '${CO}', 'AE', 'Audit', 'Fict', '2024-01-01', '${OLD.personal_email}', '${OLD.phone}', '${OLD.date_of_birth}');
    `);
    // edit 1, by the active company-wide HR Admin: OLD -> NEW (audit row: before_data holds OLD, after_data holds NEW); edit 2: an unrelated field (both snapshots hold NEW)
    await db.asUserCommit(HR, (q) => q(`update employees set personal_email = '${NEW.personal_email}', phone = '${NEW.phone}', date_of_birth = '${NEW.date_of_birth}' where id = '${E_TARGET}'`));
    await db.asUserCommit(HR, (q) => q(`update employees set job_title = 'Fixture Analyst' where id = '${E_TARGET}'`));
    // an audit row of ANOTHER audited table (not employees): written directly as a fixture so the "unaffected by Stage B" control does not depend on that table's own schema
    await db.seed(`insert into audit_log (table_name, record_id, action, company_id, before_data, after_data) values ('compensation_details', gen_random_uuid(), 'update', '${CO}', '{"ctrl":"before-ctrl-marker"}', '{"ctrl":"after-ctrl-marker"}')`);
    // REAL audited writes through the audit triggers, by the active HR Admin (not fixtures): a compensation row (insert, then update) and an employment contract
    await db.asUserCommit(HR, (q) => q(`insert into compensation_details (id, employee_id, effective_from, base_salary, currency, created_by, allowances) values ('${COMP_ID}', '${E_TARGET}', '2024-01-01', 4321.00, 'AED', '${HR}', '{"housing":"${COMP.before}"}'::jsonb)`));
    // CHANGED (HR Batch 1 round 2, Q24). Before: the second audited write was the HR Admin rewriting the allowances directly, alone. Now an
    // allowance moves only through a prepared and separately approved change, so the one-person audited update here is a payment detail
    // (not redacted by the audit trigger). Both markers still reach the audit trail through real writes by the active HR Admin.
    await db.asUserCommit(HR, (q) => q(`update compensation_details set payment_method = '${COMP.after}' where id = '${COMP_ID}'`));
    await db.asUserCommit(HR, (q) => q(`insert into employment_contracts (id, employee_id, contract_type, start_date, version_no, created_by, document_file_path) values ('${CONTRACT_ID}', '${E_TARGET}', 'permanent', '2024-01-01', 1, '${HR}', '${CONTRACT_MARK}')`));
    // the other listed categories have no cheap audited writer here: one fixture audit row per category (the policy text test below proves the clause is the same single expression for all eleven)
    for (const t of LISTED.filter((x) => !["employees", "compensation_details", "employment_contracts"].includes(x))) {
      await db.seed(`insert into audit_log (table_name, record_id, action, company_id, before_data, after_data) values ('${t}', gen_random_uuid(), 'update', '${CO}', '{"m":"${catMarker(t)}"}', '{"m":"${catMarker(t)}-after"}')`);
    }
  }, 120_000);
  afterAll(async () => { await db.teardown(); });
  beforeEach(async () => {
    for (const u of [HR, HR_DEACT, HR_DEACT_WRITE, EMP_SELF]) await setActive(u, true);
  });

  type AuditRow = { action: string; before_text: string | null; after_text: string | null };
  /** the real payload columns, as text, of every employee audit row the caller can select (no record filter: a leak of ANY employee row would show) */
  const readEmployeeAudit = (uid: string) =>
    db.asUser(uid, (q) => q(`select action, before_data::text as before_text, after_data::text as after_text from audit_log where table_name = 'employees' order by occurred_at, id`)).then((r) => r.rows as AuditRow[]);
  /** every audit row, whatever the table, joined into one text: used to prove the markers appear nowhere in anything the caller can select */
  const readAllAuditText = (uid: string) =>
    db.asUser(uid, (q) => q(`select coalesce(before_data::text, '') || ' ' || coalesce(after_data::text, '') as t from audit_log`)).then((r) => (r.rows as { t: string }[]).map((x) => x.t).join(" | "));
  const has = (text: string | null, marker: string) => (text ?? "").includes(marker);
  const markerFlags = (rows: AuditRow[]) => {
    const all = rows.map((r) => `${r.before_text ?? ""} ${r.after_text ?? ""}`).join(" ");
    return { oldAny: Object.values(OLD).map((m) => has(all, m)), newAny: Object.values(NEW).map((m) => has(all, m)) };
  };
  const auditCount = () => db.seed(`select count(*)::int as n from audit_log where table_name = 'employees' and record_id = '${E_TARGET}'`).then((r) => r.rows[0].n as number);
  const stored = () => db.seed(`select personal_email, phone, date_of_birth::text as date_of_birth, job_title from employees where id = '${E_TARGET}'`).then((r) => r.rows[0] as Record<string, string | null>);
  const attempt = async (uid: string, sql: string) => {
    try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0 }; }
    catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };
  const restoreTarget = () => db.seed(`update employees set personal_email = '${NEW.personal_email}', phone = '${NEW.phone}', date_of_birth = '${NEW.date_of_birth}', job_title = 'Fixture Analyst' where id = '${E_TARGET}'`);

  it("fixture sanity: the audit trail holds the creation row (OLD markers), the OLD->NEW edit and the unrelated edit", async () => {
    const rows = await db.seed(`select action, before_data::text as before_text, after_data::text as after_text from audit_log where table_name = 'employees' and record_id = '${E_TARGET}' order by occurred_at, id`).then((r) => r.rows as AuditRow[]);
    expect(rows.map((r) => r.action)).toEqual(["insert", "update", "update"]);
  });

  it("an ACTIVE company-wide HR Admin reads the payload: the creation row and the edit rows carry the old and the new markers (booleans only)", async () => {
    const rows = await readEmployeeAudit(HR);
    expect(rows.map((r) => r.action)).toEqual(["insert", "update", "update"]);
    const [created, edit, unrelated] = rows as [AuditRow, AuditRow, AuditRow];
    // historical row, written before any deactivation: after_data holds the OLD markers
    expect(Object.values(OLD).map((m) => has(created.after_text, m))).toEqual([true, true, true]);
    expect(created.before_text).toBeNull();
    // the OLD->NEW edit: before_data OLD, after_data NEW, and not the other way round
    expect(Object.values(OLD).map((m) => has(edit.before_text, m))).toEqual([true, true, true]);
    expect(Object.values(NEW).map((m) => has(edit.after_text, m))).toEqual([true, true, true]);
    expect(Object.values(NEW).map((m) => has(edit.before_text, m))).toEqual([false, false, false]);
    expect(Object.values(OLD).map((m) => has(edit.after_text, m))).toEqual([false, false, false]);
    // the unrelated edit snapshots NEW on both sides
    expect(Object.values(NEW).map((m) => has(unrelated.before_text, m) && has(unrelated.after_text, m))).toEqual([true, true, true]);
    expect(markerFlags(rows)).toEqual({ oldAny: [true, true, true], newAny: [true, true, true] });
  });

  it("the SAME session scenario (same uid) reads the payload while active and nothing after deactivation; the old rows still exist", async () => {
    const before = await readEmployeeAudit(HR_DEACT);
    expect(before.length).toBe(3);
    expect(markerFlags(before)).toEqual({ oldAny: [true, true, true], newAny: [true, true, true] });
    const stillThere = await auditCount();
    await setActive(HR_DEACT, false);
    expect((await db.seed(`select is_active, account_status from profiles where id = '${HR_DEACT}'`)).rows[0]).toEqual({ is_active: false, account_status: "deactivated" });
    const after = await readEmployeeAudit(HR_DEACT);
    expect(after).toEqual([]);
    expect(markerFlags(after)).toEqual({ oldAny: [false, false, false], newAny: [false, false, false] });
    const everything = await readAllAuditText(HR_DEACT);
    for (const m of [...Object.values(OLD), ...Object.values(NEW)]) expect(has(everything, m), "a marker is visible somewhere in audit_log").toBe(false);
    // old audit rows keep existing (counted by the superuser): deactivation hides them, it does not delete them
    expect(await auditCount()).toBe(stillThere);
    expect(stillThere).toBeGreaterThanOrEqual(3);
    // reactivation brings the same rows back (the toggle is the only difference)
    await setActive(HR_DEACT, true);
    expect((await readEmployeeAudit(HR_DEACT)).length).toBe(3);
  });

  const DENIED_READERS: [string, string][] = [
    [HR_REVOKED, "an HR Admin whose grant is revoked"],
    [HR_OTHER, "an HR Admin of another company"],
    [HR_COUNTRY, "an HR Admin whose grant is scoped to one country (company_id and country_code set)"],
    [SYSADMIN, "a System Administrator without an HR Admin grant"],
    [EMP_SELF, "the employee the rows are about"],
  ];
  for (const [uid, who] of DENIED_READERS) {
    it(`${who}: zero employee audit rows and no marker anywhere in the audit rows they can select`, async () => {
      const rows = await readEmployeeAudit(uid);
      expect(rows.length).toBe(0);
      expect(markerFlags(rows)).toEqual({ oldAny: [false, false, false], newAny: [false, false, false] });
      const everything = await readAllAuditText(uid);
      for (const m of [...Object.values(OLD), ...Object.values(NEW)]) expect(has(everything, m)).toBe(false);
    });
  }

  /** audit rows of every listed category except employees, as text, for the caller */
  const readOtherCategories = (uid: string) =>
    db.asUser(uid, (q) => q(`select table_name, coalesce(before_data::text, '') || ' ' || coalesce(after_data::text, '') as t from audit_log where table_name <> 'employees' order by table_name, occurred_at, id`)).then((r) => r.rows as { table_name: string; t: string }[]);
  const allCategoryMarkers = [COMP.before, COMP.after, CONTRACT_MARK, "before-ctrl-marker", "after-ctrl-marker", ...LISTED.filter((t) => !["employees", "compensation_details", "employment_contracts"].includes(t)).map(catMarker)];

  it("Stage B3: the SAME session (same uid) reads compensation, contract and every other listed category's audit rows while active, and ZERO rows and no marker after deactivation; history is kept; reactivation restores it", async () => {
    const listedSql = `select count(*)::int as n from audit_log where table_name = any (array[${LISTED.map((t) => `'${t}'`).join(',')}])`; // profiles is audited too, so count the listed categories only
    const totalBefore = (await db.seed(listedSql)).rows[0].n as number;
    const active = await readOtherCategories(HR_DEACT);
    const allActive = active.map((r) => r.t).join(" | ");
    // the real audited compensation write: insert snapshot (after = first marker) and update (before = first marker, after = second marker)
    const comp = active.filter((r) => r.table_name === "compensation_details");
    expect(comp.length, "two real rows (insert, update) plus the fixture row").toBe(3);
    expect(has(allActive, COMP.before)).toBe(true);
    expect(has(allActive, COMP.after)).toBe(true);
    expect(has(allActive, CONTRACT_MARK)).toBe(true);
    for (const t of LISTED.filter((x) => x !== "employees")) expect(active.some((r) => r.table_name === t), `active HR reads category ${t}`).toBe(true);
    expect((await readEmployeeAudit(HR_DEACT)).length).toBe(3);

    await setActive(HR_DEACT, false);
    const after = await readOtherCategories(HR_DEACT);
    expect(after, "zero audit rows of the other categories after deactivation").toEqual([]);
    expect(await readEmployeeAudit(HR_DEACT)).toEqual([]);
    const everything = await readAllAuditText(HR_DEACT);
    for (const m of allCategoryMarkers) expect(has(everything, m), `marker visible: ${m}`).toBe(false);
    const countAll = await db.asUser(HR_DEACT, (q) => q(`select count(*)::int as n from audit_log`)).then((r) => r.rows[0].n as number);
    expect(countAll, "no audit row of any table is visible to the deactivated HR").toBe(0);
    // existing history preserved: the superuser count is unchanged by the toggle
    expect((await db.seed(listedSql)).rows[0].n).toBe(totalBefore);

    await setActive(HR_DEACT, true);
    const back = await readOtherCategories(HR_DEACT);
    expect(back.length).toBe(active.length);
    expect(has(back.map((r) => r.t).join(" "), COMP.after)).toBe(true);
  });

  it("an ACTIVE HR Admin of another company and a revoked grant still read nothing of this company's other categories (B3 added a clause, it widened nothing)", async () => {
    for (const uid of [HR_OTHER, HR_REVOKED]) {
      expect(await readOtherCategories(uid)).toEqual([]);
    }
  });

  it("policy definitions (Stage B3): audit_log_select_hr requires session_account_active() for EVERY listed category (no table_name <> 'employees' exception) and keeps the table list; employees_update_hr and employees_insert_hr require it; audit_log_select_sysadmin is not touched", async () => {
    const r = await db.seed(`select tablename, policyname, cmd, coalesce(qual, '') || ' ' || coalesce(with_check, '') as txt from pg_policies where schemaname = 'public' and tablename in ('audit_log', 'employees') order by tablename, policyname`);
    const by = Object.fromEntries((r.rows as { policyname: string; txt: string }[]).map((x) => [x.policyname, x.txt]));
    const hr = by["audit_log_select_hr"]!;
    expect(hr).toContain("session_account_active()");
    expect(hr).not.toContain("<> 'employees'");
    expect(hr).not.toMatch(/table_name\s*<>/);
    for (const t of LISTED) expect(hr, t).toContain(`'${t}'`);
    expect(hr).toContain("has_role('hr_admin'");
    expect(by["employees_update_hr"]).toContain("session_account_active()");
    expect(by["employees_update_hr"]).toContain("has_role('hr_admin'");
    expect(by["employees_insert_hr"]).toContain("session_account_active()");
    expect(by["employees_insert_hr"]).toContain("has_role('hr_admin'");
    const sys = by["audit_log_select_sysadmin"]!;
    expect(sys).not.toContain("session_account_active");
    expect(sys).toContain("has_role('sys_admin'");
    for (const t of ["companies", "user_roles", "profiles"]) expect(sys, t).toContain(`'${t}'`);
    expect(sys).not.toContain("employees");
  });

  // ----- audit WRITING and the three-field guard -------------------------------------------------------------------------------------------------------------------------------------
  it("control: audit writing still works: an employee edit by the active HR Admin appends one audit row (readable by that HR Admin)", async () => {
    const n = await auditCount();
    try {
      expect(await attempt(HR, `update employees set job_title = 'Second Title' where id = '${E_TARGET}'`)).toEqual({ ok: true, rowCount: 1 });
      expect(await auditCount()).toBe(n + 1);
      expect((await readEmployeeAudit(HR)).length).toBe(n + 1);
    } finally { await restoreTarget(); }
  });

  it("Stage B3: a deactivated HR Admin changing a field OUTSIDE the three private ones (job title) affects ROWCOUNT 0 (row level security, no error); the committed read-back is unchanged and no audit row is appended", async () => {
    await setActive(HR_DEACT_WRITE, false);
    const n = await auditCount();
    const before = await stored();
    try {
      expect(await attempt(HR_DEACT_WRITE, `update employees set job_title = 'Inactive Edit' where id = '${E_TARGET}'`)).toEqual({ ok: true, rowCount: 0 });
      expect(await stored()).toEqual(before);
      expect((await stored()).job_title).toBe("Fixture Analyst");
      expect(await auditCount()).toBe(n);
    } finally { await restoreTarget(); }
  });

  it("Stage B3 controls: the ACTIVE HR Admin still edits job_title (rowCount 1, one audit row appended); a trusted background write with no JWT session (superuser) still writes an audit row and is not blocked", async () => {
    const n = await auditCount();
    try {
      expect(await attempt(HR, `update employees set job_title = 'Active Edit' where id = '${E_TARGET}'`)).toEqual({ ok: true, rowCount: 1 });
      expect((await stored()).job_title).toBe("Active Edit");
      expect(await auditCount()).toBe(n + 1);
      // background job: no request.jwt.claims, so auth.uid() is null and neither policy nor guard constrains it
      const bg = await db.seed(`update employees set job_title = 'Background Edit', phone = '+000 111 5555' where id = '${E_TARGET}'`);
      expect(bg.rowCount).toBe(1);
      expect(await auditCount()).toBe(n + 2);
      expect((await stored()).job_title).toBe("Background Edit");
      // the background row is real history for the active HR Admin
      expect((await readEmployeeAudit(HR)).length).toBe(n + 2);
    } finally { await restoreTarget(); }
  });

  for (const field of FIELDS) {
    it(`Stage B3: a deactivated HR Admin changing ${field} alone affects rowCount 0 (the row is filtered by employees_update_hr before any trigger runs); the committed row and the audit trail are unchanged`, async () => {
      await setActive(HR_DEACT, false);
      const before = await stored(); const n = await auditCount();
      let out; let after; let auditAfter = 0;
      try { out = await attempt(HR_DEACT, `update employees set ${field} = '${ATTEMPT[field]}' where id = '${E_TARGET}'`); after = await stored(); auditAfter = await auditCount(); } finally { await restoreTarget(); }
      expect(out).toEqual({ ok: true, rowCount: 0 });
      expect(after).toEqual(before);
      expect(auditAfter).toBe(n);
    });
  }

  for (const field of FIELDS) {
    it(`a deactivated employee (the row's own user) is refused (42501, ${field === "date_of_birth" ? "the Stage B2 HR-only message, which fires first" : "the Stage B guard message"}) changing own ${field}; the committed row is unchanged`, async () => {
      await setActive(EMP_SELF, false);
      const before = await stored();
      let out; let after;
      try { out = await attempt(EMP_SELF, `update employees set ${field} = '${ATTEMPT[field]}' where id = '${E_TARGET}'`); after = await stored(); } finally { await restoreTarget(); }
      // Since 20270122000300 a deactivated employee cannot even SEE their own row, so the update matches nothing (rowCount 0); the stored row is unchanged either way.
      if (out.ok) expect(out).toEqual({ ok: true, rowCount: 0 });
      else { expect(out.code).toBe("42501"); expect(out.message).toMatch(field === "date_of_birth" ? DOB_UPDATE_MESSAGE : GUARD_MESSAGE); }
      expect(after).toEqual(before);
    });
  }
  it("control: the same employee while ACTIVE can change own e-mail and phone (and the change is committed)", async () => {
    try {
      expect(await attempt(EMP_SELF, `update employees set personal_email = '${ATTEMPT.personal_email}', phone = '${ATTEMPT.phone}' where id = '${E_TARGET}'`)).toEqual({ ok: true, rowCount: 1 });
      const s = await stored();
      expect(s.personal_email).toBe(ATTEMPT.personal_email); expect(s.phone).toBe(ATTEMPT.phone);
    } finally { await restoreTarget(); }
  });

  for (const field of FIELDS) {
    it(`a revoked HR Admin grant cannot change ${field}: rowCount 0 (row level security), nothing changes`, async () => {
      const before = await stored();
      const out = await attempt(HR_REVOKED, `update employees set ${field} = '${ATTEMPT[field]}' where id = '${E_TARGET}'`);
      expect(out).toEqual({ ok: true, rowCount: 0 });
      expect(await stored()).toEqual(before);
    });
  }

  it("INSERT: a deactivated HR Admin cannot create an employee carrying a private value (42501: Stage B guard message, or the Stage B2 message for a date of birth); an active HR Admin can (control)", async () => {
    const insertSql = (n: string, extra: string) => `insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date, ${extra.split("=")[0]}) values ('${E_NEW}', '${n}', '${CO}', 'AE', 'New', 'Fict', '2024-02-01', ${extra.split("=")[1]})`;
    await setActive(HR_DEACT, false);
    for (const [col, val] of [["personal_email", "'insert.attempt@example.invalid'"], ["phone", "'+000 111 8888'"], ["date_of_birth", "'1999-09-09'"]]) {
      const out = await attempt(HR_DEACT, insertSql("AU-02", `${col}=${val}`));
      if (out.ok) throw new Error(`UNEXPECTED SUCCESS inserting ${col}`);
      expect(out.code, col).toBe("42501");
      expect(out.message, col).toMatch(col === "date_of_birth" ? DOB_INSERT_MESSAGE : GUARD_MESSAGE);
    }
    expect((await db.seed(`select count(*)::int as n from employees where id = '${E_NEW}'`)).rows[0].n).toBe(0);
    try {
      const ok = await attempt(HR, insertSql("AU-02", "personal_email='insert.ok@example.invalid'"));
      expect(ok).toEqual({ ok: true, rowCount: 1 });
      expect((await db.seed(`select personal_email from employees where id = '${E_NEW}'`)).rows[0].personal_email).toBe("insert.ok@example.invalid");
    } finally { await db.seed(`delete from employees where id = '${E_NEW}'`); }
  });

  it("Stage B3 INSERT: a deactivated HR Admin cannot create an employee even with NO private value: 42501 'new row violates row-level security policy for table \"employees\"' (employees_insert_hr); the active HR Admin can (control); nothing is committed", async () => {
    const plain = `insert into employees (id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${E_NEW}', 'AU-03', '${CO}', 'AE', 'Plain', 'Fict', '2024-02-01')`;
    await setActive(HR_DEACT, false);
    const out = await attempt(HR_DEACT, plain);
    if (out.ok) throw new Error(`UNEXPECTED SUCCESS (rowCount ${out.rowCount})`);
    expect(out.code).toBe("42501");
    // Since 20270122000300 the active-session row guard fires before the insert policy's check.
    expect(out.message).toMatch(/^(new row violates row-level security policy for table "employees"|This account is not active, so it cannot change this record\.)$/);
    expect((await db.seed(`select count(*)::int as n from employees where id = '${E_NEW}'`)).rows[0].n).toBe(0);
    try {
      expect(await attempt(HR, plain)).toEqual({ ok: true, rowCount: 1 });
      expect((await db.seed(`select count(*)::int as n from employees where id = '${E_NEW}'`)).rows[0].n).toBe(1);
    } finally { await db.seed(`delete from employees where id = '${E_NEW}'`); }
  });

  it("reactivation restores everything: the same HR Admin edits job_title (rowCount 1) and reads the audit rows again", async () => {
    await setActive(HR_DEACT, false);
    expect(await attempt(HR_DEACT, `update employees set job_title = 'While Inactive' where id = '${E_TARGET}'`)).toEqual({ ok: true, rowCount: 0 });
    await setActive(HR_DEACT, true);
    try {
      expect(await attempt(HR_DEACT, `update employees set job_title = 'After Reactivation' where id = '${E_TARGET}'`)).toEqual({ ok: true, rowCount: 1 });
      expect((await readEmployeeAudit(HR_DEACT)).length).toBeGreaterThanOrEqual(3);
    } finally { await restoreTarget(); }
  });

  it("self-service by an ACTIVE employee still works (own phone and e-mail); by a deactivated employee it is refused (see the per-field tests above) and the committed row is unchanged", async () => {
    try {
      expect(await attempt(EMP_SELF, `update employees set phone = '+000 111 4444' where id = '${E_TARGET}'`)).toEqual({ ok: true, rowCount: 1 });
      await setActive(EMP_SELF, false);
      const before = await stored();
      const out = await attempt(EMP_SELF, `update employees set phone = '+000 111 3333' where id = '${E_TARGET}'`);
      if (out.ok) expect(out).toEqual({ ok: true, rowCount: 0 });   // the deactivated employee no longer sees their own row (20270122000300)
      else { expect(out.code).toBe("42501"); expect(out.message).toMatch(GUARD_MESSAGE); }
      expect(await stored()).toEqual(before);
    } finally { await restoreTarget(); }
  });
});
