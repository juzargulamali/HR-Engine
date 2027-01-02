import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// D2 / D3: one HR operator and one accountant across three companies, each company a separate, removable assignment (the existing user_roles model; nothing new is built for it, this proves it
// for the files question). Row 134: the retention ledger and its single report. Fictional data; every read is as the signed-in person under the normal app role.
const id = () => randomUUID();
const CO = { uae: id(), ksa: id(), eu: id(), other: id() };
const U = { hr: id(), acct: id(), emp_uae: id(), emp_ksa: id(), emp_eu: id(), emp_other: id(), owner: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("Microsoft 365 files: company assignments and the retention ledger", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const docsSeen = async (user: string) => (await db.asUserCommit(user, async (q) => (await q(`select count(*)::int n from identity_documents`)).rows[0] as { n: number })).n;
  const peopleSeen = async (user: string) => (await db.asUserCommit(user, async (q) => (await q(`select count(*)::int n from employees where id in (select id from employees)`)).rows[0] as { n: number })).n;
  const roleFor = async (user: string, role: string, co: string) => (await db.asUserCommit(user, async (q) => (await q(`select has_role('${role}'::app_role, '${co}') as v`)).rows[0] as { v: boolean })).v;

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into countries (code, name, default_currency) values ('AE','United Arab Emirates','AED'), ('SA','Saudi Arabia','SAR'), ('PL','Poland','PLN') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.uae}','Fictional UAE','AE','AED'), ('${CO.ksa}','Fictional KSA','SA','SAR'), ('${CO.eu}','Fictional Poland','PL','PLN'), ('${CO.other}','Fictional Other','AE','AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@m365roles.ae')`).join(", ")};
      insert into employees (user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${U.emp_uae}','E-1','${CO.uae}','AE','Fic','Uae','2024-01-01'), ('${U.emp_ksa}','E-2','${CO.ksa}','SA','Fic','Ksa','2024-01-01'),
        ('${U.emp_eu}','E-3','${CO.eu}','PL','Fic','Eu','2024-01-01'), ('${U.emp_other}','E-4','${CO.other}','AE','Fic','Other','2024-01-01');
      insert into identity_documents (employee_id, document_type, document_number, created_by)
        select id, 'passport', 'FICTIONAL-' || employee_number, '${U.owner}' from employees;
      insert into user_roles (user_id, role, company_id) values
        ('${U.hr}','hr_admin','${CO.uae}'), ('${U.hr}','hr_admin','${CO.ksa}'), ('${U.hr}','hr_admin','${CO.eu}'),
        ('${U.acct}','finance','${CO.uae}'), ('${U.acct}','finance','${CO.ksa}'), ('${U.acct}','finance','${CO.eu}');
    `);
  }, 240_000);
  afterAll(async () => { await db.teardown?.(); });

  it("D2: one HR operator works in all three companies and in no other", async () => {
    for (const c of [CO.uae, CO.ksa, CO.eu]) expect(await roleFor(U.hr, "hr_admin", c)).toBe(true);
    expect(await roleFor(U.hr, "hr_admin", CO.other)).toBe(false);
    expect(await docsSeen(U.hr)).toBe(3);                                   // the three companies' private identity records, never the fourth
  });
  it("D2: removing one company assignment removes that company only, at the next request", async () => {
    await admin(`update user_roles set revoked_at = now() where user_id = '${U.hr}' and role = 'hr_admin' and company_id = '${CO.ksa}'`);
    expect(await roleFor(U.hr, "hr_admin", CO.ksa)).toBe(false);
    expect(await roleFor(U.hr, "hr_admin", CO.uae)).toBe(true);
    expect(await roleFor(U.hr, "hr_admin", CO.eu)).toBe(true);
    expect(await docsSeen(U.hr)).toBe(2);
    await admin(`update user_roles set revoked_at = null where user_id = '${U.hr}' and role = 'hr_admin' and company_id = '${CO.ksa}'`);       // restore for the later checks
  });
  it("D3: one accountant has Finance in three companies, separately removable, and never the private HR documents", async () => {
    for (const c of [CO.uae, CO.ksa, CO.eu]) expect(await roleFor(U.acct, "finance", c)).toBe(true);
    expect(await roleFor(U.acct, "finance", CO.other)).toBe(false);
    expect(await docsSeen(U.acct)).toBe(0);                                  // Finance is not HR: identity documents stay closed
    await admin(`update user_roles set revoked_at = now() where user_id = '${U.acct}' and role = 'finance' and company_id = '${CO.eu}'`);
    expect(await roleFor(U.acct, "finance", CO.eu)).toBe(false);
    expect(await roleFor(U.acct, "finance", CO.uae)).toBe(true);
    expect(await roleFor(U.acct, "finance", CO.ksa)).toBe(true);
  });
  it("D2/D3: an HR assignment does not give Finance and a Finance assignment does not give HR", async () => {
    expect(await roleFor(U.hr, "finance", CO.uae)).toBe(false);
    expect(await roleFor(U.acct, "hr_admin", CO.uae)).toBe(false);
    expect(await peopleSeen(U.emp_uae)).toBeGreaterThanOrEqual(1);
  });

  const report = async (manifest: string, findings = {}) => (await admin<{ v: Row }>(`select file_legacy_retention_report('${U.owner}', '${manifest}', '${JSON.stringify(findings)}'::jsonb) as v`))[0]!.v;
  const record = async (manifest: string, what: string, at: string) => (await admin<{ v: Row }>(`select file_legacy_retention_record('${U.owner}', '${manifest}', '${what}', '${at}'::timestamptz) as v`))[0]!.v;
  const M = "0123456789abcdef0123";
  it("row 134: no dates, no eligibility; both dates are needed and the clock starts at the later one", async () => {
    expect((await report(M)).reasons).toEqual(["reference_transition_not_verified", "write_cutover_not_accepted"]);
    const dates = (r: Row) => (r.reasons as string[]).filter((x) => x !== "findings_incomplete");
    const t = new Date(Date.now() - 40 * 86400_000).toISOString(), c = new Date(Date.now() - 10 * 86400_000).toISOString();
    await record(M, "transition_verified", t);
    expect(dates(await report(M))).toEqual(["write_cutover_not_accepted"]);
    const r = await record(M, "cutover_accepted", c);
    expect(dates(r)).toEqual(["thirty_days_not_complete"]);                 // 40 days since transition but only 10 since cutover: the later date rules
    expect(new Date(r.retention_start).toISOString().slice(0, 10)).toBe(c.slice(0, 10));
    expect(r.eligible_for_owner_review).toBe(false);
  });
  const GOOD = (o: Row = {}) => ({ changed: 0, unresolved: 0, failed: 0, recovery: 0, holds: 0, copiedNotTransitioned: 0, verifiedRows: 12, manifestRows: 12, evidenceLive: true, evidenceAt: new Date().toISOString(), evidencePhase: "verify", evidenceManifest: "fedcba9876543210fedc", identitiesExact: true, ...o });
  it("row 134: thirty full days with complete, live, current findings and none open is eligible for an OWNER REVIEW only; recording a fact never reports eligibility; the report changes and deletes nothing", async () => {
    const M2 = "fedcba9876543210fedc";
    await record(M2, "transition_verified", new Date(Date.now() - 31 * 86400_000).toISOString());
    const r = await record(M2, "cutover_accepted", new Date(Date.now() - 30.5 * 86400_000).toISOString());
    expect(r).toMatchObject({ eligible_for_owner_review: false, reasons: ["findings_incomplete"] });      // the dates alone are never enough
    expect(await report(M2, GOOD())).toMatchObject({ eligible_for_owner_review: true, action: "none", deletes: 0 });
    for (const k of ["changed", "unresolved", "failed", "recovery", "holds", "copiedNotTransitioned"]) expect((await report(M2, GOOD({ [k]: 1 }))).eligible_for_owner_review, k).toBe(false);
    const before = await admin<{ n: number }>(`select count(*)::int n from file_legacy_retention`);
    await report(M2, GOOD());
    expect((await admin<{ n: number }>(`select count(*)::int n from file_legacy_retention`))[0]!.n).toBe(before[0]!.n);
  });
  it("row 134: missing totals, rows not all accounted for, simulated evidence, stale or malformed evidence and a recovery count of 1 each refuse review", async () => {
    const M2 = "fedcba9876543210fedc";
    const reasons = async (f: Row) => (await report(M2, f)).reasons as string[];
    const drop = (k: string) => { const g = GOOD() as Row; delete g[k]; return g; };
    for (const k of ["changed", "recovery", "verifiedRows", "manifestRows", "holds"]) expect(await reasons(drop(k)), k).toEqual(["findings_incomplete"]);      // a missing count is never zero
    expect(await reasons(GOOD({ changed: "x" }))).toEqual(["findings_incomplete"]);
    expect(await reasons(GOOD({ verifiedRows: 11 }))).toEqual(["totals_incomplete"]);
    expect(await reasons(GOOD({ recovery: 1 }))).toEqual(["recovery_in_progress"]);
    // the evidence must be a verification of THIS manifest with every reviewed item bound to its own result; a summary that does not say so is never positive
    expect(await reasons(GOOD({ evidencePhase: "transition" }))).toEqual(["evidence_not_verification"]);
    expect(await reasons(GOOD({ evidencePhase: undefined }))).toEqual(["evidence_not_verification"]);
    expect(await reasons(GOOD({ identitiesExact: false }))).toEqual(["evidence_not_verification"]);
    expect(await reasons(GOOD({ identitiesExact: undefined }))).toEqual(["evidence_not_verification"]);
    expect(await reasons(GOOD({ evidenceManifest: "0123456789abcdef0123" }))).toEqual(["evidence_wrong_manifest"]);
    expect(await reasons(GOOD({ evidenceManifest: undefined }))).toEqual(["evidence_wrong_manifest"]);
    expect(await reasons(GOOD({ evidenceLive: false }))).toEqual(["evidence_not_live"]);
    expect(await reasons(GOOD({ evidenceLive: undefined }))).toEqual(["evidence_not_live"]);
    expect(await reasons(GOOD({ evidenceAt: new Date(Date.now() - 45 * 86400_000).toISOString() }))).toEqual(["evidence_stale"]);      // older than the start of the clock
    expect(await reasons(GOOD({ evidenceAt: "not a date" }))).toEqual(["evidence_date_invalid"]);
    expect(await reasons(GOOD({ evidenceAt: new Date(Date.now() + 3 * 86400_000).toISOString() }))).toEqual(["evidence_date_invalid"]);
  });
  it("row 134: a later transition, hold or recovery restarts the 30 days from that moment and can only move forward", async () => {
    const M3 = "1234567890abcdef1234";
    await record(M3, "transition_verified", new Date(Date.now() - 60 * 86400_000).toISOString());
    await record(M3, "cutover_accepted", new Date(Date.now() - 50 * 86400_000).toISOString());
    expect(await report(M3, GOOD({ evidenceManifest: M3 }))).toMatchObject({ eligible_for_owner_review: true });
    const later = new Date(Date.now() - 5 * 86400_000).toISOString();
    const r = await record(M3, "later_change", later);
    expect(new Date(r.retention_start).toISOString().slice(0, 10)).toBe(later.slice(0, 10));
    expect(await report(M3, GOOD())).toMatchObject({ eligible_for_owner_review: false, reasons: expect.arrayContaining(["thirty_days_not_complete"]) });
    await record(M3, "later_change", new Date(Date.now() - 20 * 86400_000).toISOString());                           // an older change never moves the start back
    expect(new Date((await report(M3, GOOD())).retention_start).toISOString().slice(0, 10)).toBe(later.slice(0, 10));
    await expect(admin(`update file_legacy_retention set last_change_at = now() - interval '90 days' where manifest_hash = '${M3}'`)).rejects.toThrow(/only move forward/);
    expect((await report(M3, GOOD({ evidenceAt: new Date(Date.now() - 6 * 86400_000).toISOString() }))).reasons).toContain("evidence_stale");      // evidence from before the change does not count
  });
  it("row 134: a recorded date cannot be moved or shortened, a record cannot be deleted, and signed-in people reach nothing", async () => {
    await expect(admin(`update file_legacy_retention set cutover_accepted_at = now() - interval '90 days' where manifest_hash = '${M}'`)).rejects.toThrow(/already recorded/);
    await expect(admin(`delete from file_legacy_retention where manifest_hash = '${M}'`)).rejects.toThrow(/cannot be deleted/);
    const again = await record(M, "cutover_accepted", new Date().toISOString());                       // a second record of the same fact changes nothing
    expect(new Date(again.retention_start).getTime()).toBeLessThan(Date.now() - 9 * 86400_000);
    const seen = await db.asUserCommit(U.hr, async (q) => (await q(`select count(*)::int n from file_legacy_retention`)).rows[0] as { n: number });
    expect(seen.n).toBe(0);
    await expect(db.asUserCommit(U.hr, async (q) => q(`select file_legacy_retention_report('${U.hr}', '${M}', '{}'::jsonb)`))).rejects.toThrow();
  });
});
