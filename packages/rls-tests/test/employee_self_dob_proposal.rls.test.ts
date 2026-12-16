import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Employee self-service date of birth: the CURRENT behaviour, and the owner-decision proposal proved in an ISOLATED scratch database.
//
// CURRENT behaviour (default database, migrations only): guard_employee_self_update does not list date_of_birth, so an employee CAN change their own date of birth through the data API.
// PROPOSAL (supabase/proposals/employees_self_dob_guard_PROPOSAL.sql): NOT a migration, NOT installed anywhere. It is applied ONLY to a second, separate throwaway database below, so this file
// can show what the guard would do without making any claim that it is in force. Pending owner decision.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROPOSAL = path.resolve(__dirname, "../../../supabase/proposals/employees_self_dob_guard_PROPOSAL.sql");

const CO = "00000000-0000-0000-0000-0000000d0a01";
const SELF = "00000000-0000-0000-0000-0000000d1001", HR = "00000000-0000-0000-0000-0000000d1002", SYSADMIN = "00000000-0000-0000-0000-0000000d1003";
const E_TARGET = "00000000-0000-0000-0000-0000000d2001";
const ORIGINAL = { personal_email: "dob.proposal@example.invalid", phone: "+000 222 0001", date_of_birth: "1990-05-17" };
const NEW_DOB = "2001-01-01";

async function seedFixture(db: RlsTestDatabase) {
  await db.seed(`
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Dob A', 'AE', 'AED');
    insert into auth.users (id, email) values ('${SELF}', 'dob0@example.invalid'), ('${HR}', 'dob1@example.invalid'), ('${SYSADMIN}', 'dob2@example.invalid');
    insert into user_roles (user_id, role, company_id) values ('${HR}', 'hr_admin', '${CO}'), ('${SYSADMIN}', 'sys_admin', null);
    insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, personal_email, phone, date_of_birth)
      values ('${E_TARGET}', '${SELF}', 'DB-01', '${CO}', 'AE', 'Dob', 'Fict', '2024-01-01', '${ORIGINAL.personal_email}', '${ORIGINAL.phone}', '${ORIGINAL.date_of_birth}');
  `);
}

function helpers(db: RlsTestDatabase) {
  const stored = () => db.seed(`select personal_email, phone, date_of_birth::text as date_of_birth from employees where id = '${E_TARGET}'`).then((r) => r.rows[0] as Record<string, string>);
  const restore = () => db.seed(`update employees set personal_email = '${ORIGINAL.personal_email}', phone = '${ORIGINAL.phone}', date_of_birth = '${ORIGINAL.date_of_birth}' where id = '${E_TARGET}'`);
  const attempt = async (uid: string, set: string) => {
    try { const r = await db.asUserCommit(uid, (q) => q(`update employees set ${set} where id = '${E_TARGET}'`)); return { ok: true as const, rowCount: r.rowCount ?? 0 }; }
    catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
  };
  const hasProposalTrigger = () => db.seed(`select count(*)::int as n from pg_trigger where tgname = 'employees_guard_self_dob' and not tgisinternal`).then((r) => r.rows[0].n as number);
  return { stored, restore, attempt, hasProposalTrigger };
}

describe("CURRENT behaviour pending owner decision (proposal: supabase/proposals/employees_self_dob_guard_PROPOSAL.sql): default database, no proposal installed", () => {
  const db = new RlsTestDatabase();
  const h = helpers(db);
  beforeAll(async () => { await db.setup(); await seedFixture(db); }, 120_000);
  afterAll(async () => { await db.teardown(); });

  it("the proposal guard is not installed by the migrations", async () => { expect(await h.hasProposalTrigger()).toBe(0); });
  it("the employee CAN change their own date of birth (committed read-back, then restored)", async () => {
    try {
      expect(await h.attempt(SELF, `date_of_birth = '${NEW_DOB}'`)).toEqual({ ok: true, rowCount: 1 });
      expect((await h.stored()).date_of_birth).toBe(NEW_DOB);
    } finally { await h.restore(); }
    expect((await h.stored()).date_of_birth).toBe(ORIGINAL.date_of_birth);
  });
});

describe("PROPOSAL applied to a separate scratch database only", () => {
  const scratch = new RlsTestDatabase();
  const h = helpers(scratch);
  beforeAll(async () => {
    await scratch.setup();
    await seedFixture(scratch);
    await scratch.seed(readFileSync(PROPOSAL, "utf8"));
  }, 120_000);
  afterAll(async () => { await scratch.teardown(); });

  it("the scratch database is a different database from the default one and has the guard trigger", async () => { expect(await h.hasProposalTrigger()).toBe(1); });
  it("the employee is refused changing their own date of birth: 42501 'Only HR can change a date of birth.'; the committed value is unchanged", async () => {
    try {
      const out = await h.attempt(SELF, `date_of_birth = '${NEW_DOB}'`);
      if (out.ok) throw new Error(`UNEXPECTED SUCCESS (rowCount ${out.rowCount})`);
      expect(out.code).toBe("42501");
      expect(out.message).toBe("Only HR can change a date of birth.");
      expect((await h.stored()).date_of_birth).toBe(ORIGINAL.date_of_birth);
    } finally { await h.restore(); }
  });
  it("a combined self edit that includes the date of birth is refused as a whole (nothing partially applied)", async () => {
    try {
      const out = await h.attempt(SELF, `phone = '+000 222 9999', date_of_birth = '${NEW_DOB}'`);
      expect(out.ok).toBe(false);
      expect(await h.stored()).toEqual(ORIGINAL);
    } finally { await h.restore(); }
  });
  for (const [field, value] of [["personal_email", "self.changed@example.invalid"], ["phone", "+000 222 9999"]] as const) {
    it(`the employee can still change their own ${field}`, async () => {
      try {
        expect(await h.attempt(SELF, `${field} = '${value}'`)).toEqual({ ok: true, rowCount: 1 });
        expect((await h.stored())[field]).toBe(value);
      } finally { await h.restore(); }
    });
  }
  it("HR Admin of the company can still edit the date of birth", async () => {
    try {
      expect(await h.attempt(HR, `date_of_birth = '${NEW_DOB}'`)).toEqual({ ok: true, rowCount: 1 });
      expect((await h.stored()).date_of_birth).toBe(NEW_DOB);
    } finally { await h.restore(); }
  });
  it("a System Administrator without an HR grant still cannot edit it (rowCount 0, as before the proposal)", async () => {
    expect(await h.attempt(SYSADMIN, `date_of_birth = '${NEW_DOB}'`)).toEqual({ ok: true, rowCount: 0 });
    expect((await h.stored()).date_of_birth).toBe(ORIGINAL.date_of_birth);
  });
});
