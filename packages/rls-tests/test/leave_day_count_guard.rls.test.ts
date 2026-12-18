import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// QA item 3 (day-count guard): a REAL submit_leave_request() call with no covering leave_rules policy and a mismatched total. Result on the pinned code: it does NOT
// get through. The BEFORE INSERT trigger leave_requests_guard_type (20261028000000) raises when no active policy covers the start date, so leave_expected_total_days()
// returning NULL can never coincide with a stored request. No new migration is needed; this test pins that behaviour so the guard cannot silently regress.
describe("leave day-count guard: no covering policy cannot produce a stored request or approval", () => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  let emp: Person;
  let hr: Person;
  let ceo: Person;

  beforeAll(async () => {
    await db.setup();
    await fx.setupDatabase();
    hr = await fx.newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    ceo = await fx.newPerson(COMPANY_AE, "AE", ["ceo"]);
    emp = await fx.newPerson(COMPANY_AE, "AE");
    await db.seed(`
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${randomUUID()}', 'AE', 'leave_rules', 301, '2031-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
        select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 301;
    `);
  }, 90_000);
  afterAll(async () => {
    await db.teardown();
  });
  const submit = (days: number, start = "2029-05-10", end = "2029-05-10") =>
    db.asUserCommit(emp.userId, async (q) => (await q("select submit_leave_request('annual', $1, $2, false, false, $3, null) as id", [start, end, days])).rows);
  const countRequests = async () => (await db.seed(`select count(*)::int as n from leave_requests where employee_id = '${emp.employeeId}'`)).rows[0].n as number;

  it("no covering policy: refused (by the type guard) for a mismatched AND a matching total, before any request or approval exists", async () => {
    const approvalsBefore = (await db.seed(`select count(*)::int as n from approvals`)).rows[0].n;
    // The case really ran: nothing covers 2029-05-10, so the date calculation has no answer.
    expect((await db.seed(`select public.leave_expected_total_days('AE', '2029-05-10', '2029-05-10', false, false) is null as n`)).rows[0].n).toBe(true);
    await expect(submit(7)).rejects.toThrow(/No active leave policy for this employee/);
    await expect(submit(1)).rejects.toThrow(/No active leave policy for this employee/);
    expect(await countRequests()).toBe(0);
    expect((await db.seed(`select count(*)::int as n from approvals`)).rows[0].n).toBe(approvalsBefore);
  });

  it("a covered date still submits with the right total and refuses a wrong one", async () => {
    await expect(submit(5, "2031-02-10", "2031-02-10")).rejects.toThrow(/does not match these dates/);
    expect((await submit(1, "2031-02-10", "2031-02-10")).length).toBe(1);
    expect(await countRequests()).toBe(1);
  });
});
