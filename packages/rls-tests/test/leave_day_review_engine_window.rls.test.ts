import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, createRecoveryFixtures } from "../src/recoveryFixtures";

// 20270123000600_leave_day_review_engine_window_fix.sql. The Recovery windows here are created by the REAL engine (recovery_recalculate_employee with the active
// windows policy), not inserted by hand: the engine opens a 24h window for every clock-in, flags it leave_conflict / hr_verification_required on an approved
// leave day and gives it zero entitlement. That flag alone must not make a clean Annual day review-only; an award artefact must.
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
describe("leave day review with engine-created Recovery windows", () => {
  const db = new RlsTestDatabase();
  const { setClock, newPerson, seedSessions, recalc, windows, requests } = createRecoveryFixtures(db);
  let hr: { userId: string; employeeId: string };
  const DAY = "2027-01-12"; // Tuesday, inside the leave 2027-01-11..13

  beforeAll(async () => {
    await db.setup();
    await createRecoveryFixtures(db).setupDatabase();
    hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    await setClock("2027-01-20T00:00:00Z");
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  async function onLeave(startUtc: string, endUtc: string) {
    const p = await newPerson(COMPANY_AE, "AE");
    const rid = randomUUID();
    await db.seed(`begin; set local session_replication_role = replica;
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${p.employeeId}', 'annual', '2027-01-11', '2027-01-13', 3, 'approved', '2027-01-04T00:00:00Z');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${p.employeeId}', 'annual', '2026-01-01', 'accrual', 30, '${hr.userId}');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${p.employeeId}', 'annual', '2027-01-11', 'deduction', -3, 'leave_request', '${rid}', '${hr.userId}');
      commit;`);
    await seedSessions(p, [{ start: startUtc, end: endUtc }]);
    await recalc(p);
    return { p, rid };
  }
  const get = (rid: string) => db.asUser(hr.userId, async (q) => (await q("select hr_get_leave_day_review($1, $2) as v", [rid, DAY])).rows[0].v as Row);
  // HR Batch 1 (20270126000600): a restoration needs the manager's confirmation first. These suites test HR's decision, so the fixture records the confirmation (whole day) as the owner.
  const decide = async (rid: string, dec: string, tok: string) => {
    await db.seed(`insert into leave_day_work_confirmations (leave_request_id, local_date, employee_id, company_id, confirmed_days, note, confirmed_by) select lr.id, '${DAY}', lr.employee_id, e.company_id, 1, 'Fixture: the manager confirmed the work', '00000000-0000-0000-0000-0000000000aa' from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = '${rid}' on conflict do nothing`);
    return db.asUserCommit(hr.userId, async (q) => (await q("select hr_decide_leave_day_review($1, $2, $3, 'Fixture reason', $4) as v", [rid, DAY, dec, tok])).rows[0].v as Row);
  };

  it("engine window with zero entitlement (flagged leave_conflict, spanning the next date) does NOT block a clean Annual day", async () => {
    const { p, rid } = await onLeave("2027-01-12T05:00:00Z", "2027-01-12T09:00:00Z");
    const ws = await windows(p);
    expect(ws).toHaveLength(1); // the engine really created the window
    expect(ws[0]!.review_flags).toContain("leave_conflict");
    expect(ws[0]!.hr_verification_required).toBe(true);
    expect(ws[0]!.days).toBe(0);
    expect(await requests(p)).toHaveLength(0);
    const v = await get(rid);
    expect(v.related_recovery).toHaveLength(1);
    expect(v.related_recovery[0].spans_other_dates).toBe(true);
    expect(v.review_only_reasons).toEqual([]);
    expect(v.eligibility).toBe("actionable");
    expect(await decide(rid, "restore_half", v.evidence_token)).toMatchObject({ decision: "restore_half", restored_days: 0.5, replayed: false });
  });

  it("engine window that EARNS an entitlement (14 h session, half-day band) with a pending request is review-only and refuses a decision", async () => {
    const { p, rid } = await onLeave("2027-01-12T05:00:00Z", "2027-01-12T19:00:00Z");
    const ws = await windows(p);
    expect(ws[0]!.days).toBe(0.5);
    const rs = await requests(p);
    expect(rs).toHaveLength(1);
    const v = await get(rid);
    expect(v.review_only_reasons.some((x: string) => x.startsWith("recovery_credit_"))).toBe(true);
    expect(v.eligibility).toBe("review_only");
    await expect(decide(rid, "restore_one", v.evidence_token)).rejects.toThrow(/can only be reviewed, not changed: .*recovery_credit/);
    const n = (await db.seed(`select count(*)::int as n from leave_ledger where reference_type = 'leave_day_review' and employee_id = '${p.employeeId}'`)).rows[0].n;
    expect(n).toBe(0);
  });

  it("engine window whose credit was APPROVED and posted is review-only (overlap)", async () => {
    const { p, rid } = await onLeave("2027-01-12T05:00:00Z", "2027-01-12T19:00:00Z");
    const [rq] = await requests(p);
    await db.seed(`update recovery_credit_requests set status = 'approved', decided_at = now() where id = '${rq!.id}';
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${p.employeeId}', current_date, 'earned', 0.5, 'recovery_credit_request', '${rq!.id}', '${hr.userId}')`);
    const v = await get(rid);
    expect(v.review_only_reasons).toContain("recovery_credit_overlap");
    expect(v.eligibility).toBe("review_only");
  });

  it("engine window still OPEN (open clock) stays review-only through open_clock", async () => {
    const p = await newPerson(COMPANY_AE, "AE");
    const rid = randomUUID();
    await db.seed(`begin; set local session_replication_role = replica;
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${p.employeeId}', 'annual', '2027-01-11', '2027-01-13', 3, 'approved', '2027-01-04T00:00:00Z');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${p.employeeId}', 'annual', '2027-01-11', 'deduction', -3, 'leave_request', '${rid}', '${hr.userId}');
      commit;`);
    await seedSessions(p, [{ start: "2027-01-12T05:00:00Z", end: null }]);
    await recalc(p);
    expect((await get(rid)).review_only_reasons).toContain("open_clock");
  });
});
