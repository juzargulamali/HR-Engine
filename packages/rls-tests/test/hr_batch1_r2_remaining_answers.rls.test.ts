import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmFixtureCalendar } from "../src/calendarFixtures";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_PL, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// HR Batch 1 round 2, "Remaining approved items" (owner answers Q11, Q12, Q15), against a real Postgres. Fictional data only.
// These tests state what the DATABASE does today for the cases the app has no validated rule for. They add no rule. Where the rule lives in the app
// (the HR work list), the test says so, so nobody reads a pass here as database enforcement. The reason for dates that have already begun
// was app-only in the first round 2 pass; it is enforced by the database since integration (Q12 block below).

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;
let hr: Person;
let ceo: Person;
let manager: Person;
let plManager: Person;

const asCommit = <T = Record<string, unknown>>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Record<string, unknown>>(sql: string) => (await db.seed(sql)).rows as T[];
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string }) => e);
const dubai = async (offset: number) => (await read<{ d: string }>(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`))[0]!.d;
async function staff(managerOf: Person = manager, company = COMPANY_AE, country = "AE") {
  const p = await newPerson(company, country);
  await db.seed(`update employees set manager_id = '${managerOf.employeeId}' where id = '${p.employeeId}'`);
  return p;
}
const submit = async (p: Person, type: string, start: string, end: string, days: number, reason: string | null, halfEnd = false) =>
  (await asCommit<{ id: string }>(p, "select submit_leave_request($1, $2::date, $3::date, false, $6, $4, $5) as id", [type, start, end, days, reason, halfEnd]))[0]!.id;
const request = async (id: string) => (await read<{ status: string; reason: string | null; total_days: number; leave_type_code: string }>(`select status::text, reason, total_days::float8 as total_days, leave_type_code from leave_requests where id = '${id}'`))[0]!;
const waitingWith = async (id: string) => (await read<{ approver_id: string }>(`select approver_id from approvals where entity_type = 'leave_request' and entity_id = '${id}' and decision = 'pending'`)).map((r) => r.approver_id);
const balance = async (p: Person, type: string) => (await read<{ b: number }>(`select coalesce(sum(amount_days), 0)::float8 as b from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = '${type}'`))[0]!.b;
const counts = async () => (await read<{ s: string }>(`select (select count(*) from leave_requests)::text || '/' || (select count(*) from approvals)::text || '/' || (select count(*) from leave_ledger)::text as s`))[0]!.s;

beforeAll(async () => {
  await db.setup();
  await fx.setupDatabase();
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  plManager = await newPerson(COMPANY_PL, "PL", ["line_manager"]);
  await newPerson(COMPANY_PL, "PL", ["ceo"]);
  await db.seed(`update employees set manager_id = '${ceo.employeeId}' where id in ('${manager.employeeId}', '${hr.employeeId}')`);
  await db.seed(`
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 301, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now()),
             ('${randomUUID()}', 'PL', 'leave_rules', 301, '2026-01-01', 'active', '{"deduction_mode":"workingDays"}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 301
      union all select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 301 and country_code = 'AE';
    -- A FIXTURE holiday for the Polish case (never a live date): Wednesday 14 April 2027.
    insert into public_holidays (country_code, holiday_date, name) values ('PL', '2027-04-14', 'Fictional weekday holiday') on conflict do nothing;
  `);
  // Round 2 (Q10, block C2): a calendar counts only once HR has confirmed it; the fictional PL 2027 calendar is confirmed as a fixture
  // (AE 2027 by recoveryFixtures). The confirmation rule itself is tested in hr_leave_advance_recheck.rls.test.ts.
  await confirmFixtureCalendar(db, "PL", 2027);
}, 120_000);
afterAll(async () => { await db.teardown(); });

describe("Q12: requests for today and for dates that have already begun", () => {
  it("a same-day request with no reason is accepted and waits with the manager: nothing about notice blocks an urgent request", async () => {
    const p = await staff();
    const today = await dubai(0);
    const id = await submit(p, "annual", today, today, 1, null);
    expect(await request(id)).toMatchObject({ status: "submitted", reason: null });
    expect(await waitingWith(id)).toEqual([manager.userId]);
  });

  it("a request three days back and one twenty days back are both KEPT with their reason and wait with the manager: the database refuses neither for being late", async () => {
    const p = await staff();
    const recent = await submit(p, "annual", await dubai(-3), await dubai(-3), 1, "Fictional: was unwell and could not ask");
    const old = await submit(p, "annual", await dubai(-20), await dubai(-20), 1, "Fictional: travel delay agreed by phone");
    for (const id of [recent, old]) {
      expect((await request(id)).status).toBe("submitted");
      expect(await waitingWith(id)).toEqual([manager.userId]);
    }
    expect((await request(old)).reason).toBe("Fictional: travel delay agreed by phone");
    // What the HR work list reads to find the older one: the request's own first day and the day it was sent.
    const late = await read<{ id: string }>(`select id from leave_requests where status in ('submitted', 'pending_approval') and ((created_at at time zone 'Asia/Dubai')::date - start_date) > 7 and employee_id = '${p.employeeId}'`);
    expect(late.map((r) => r.id)).toEqual([old]);
    // CHANGED (remaining corrections, Q12): the older one now also carries a review for HR; the one three days back does not. The rule
    // itself (day seven, day eight, manager alone) is proved in hr_leave_second_review.rls.test.ts.
    expect(await read(`select leave_request_id, kind from leave_request_reviews where leave_request_id in ('${recent}', '${old}')`)).toEqual([{ leave_request_id: old, kind: "older_than_seven_days" }]);
  });

  // CHANGED at integration (HR Batch 1 round 2, Q12). OLD expectation, a stated gap: a direct call to submit_leave_request accepted a past
  // first day with no reason (only the app asked for one). NEW: the database refuses it too (leave_requests_integrity_guard, signed-in insert),
  // for the missing reason only. The age of the dates never refuses a request: older than seven days is kept and found by HR's work list.
  it("a past first day with no reason is refused by the database itself, with nothing written; the same dates with a reason are kept, however old", async () => {
    const p = await staff();
    const before = await counts();
    for (const [offset, reason] of [[-1, null], [-2, ""], [-2, "   "], [-20, null]] as const) {
      const day = await dubai(offset);
      const refused = await failure(submit(p, "annual", day, day, 1, reason));
      expect([refused?.code, refused?.message], `${offset}/${JSON.stringify(reason)}`).toEqual(["23514", "These dates have already begun, so the request needs a reason. Add the reason, then send it again. Nothing was sent."]);
    }
    expect(await counts()).toBe(before);
    // with a reason: yesterday and twenty days back are both kept (never refused for age)
    const recent = await submit(p, "annual", await dubai(-1), await dubai(-1), 1, "Fictional: unwell, could not ask");
    const old = await submit(p, "annual", await dubai(-20), await dubai(-20), 1, "Fictional: agreed by phone at the time");
    for (const id of [recent, old]) expect((await request(id)).status).toBe("submitted");
    // today, by the person's own calendar day, is not the past: no reason needed (the urgent request of the first test)
    const q = await staff();
    const today = await dubai(0);
    expect((await request(await submit(q, "annual", today, today, 1, null))).reason).toBeNull();
  });

  it("the rule is for a signed-in person's request only: a write with no signed-in person (migrations, owner SQL, fixtures) is not second-guessed", async () => {
    const p = await staff();
    const yesterday = await dubai(-1);
    const refused = await failure(asCommit(p, "insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days) values ($1, 'annual', $2::date, $2::date, 1)", [p.employeeId, yesterday]));
    expect(refused).not.toBeNull(); // a signed-in person has no direct insert at all, so the functions are the only way in, and they meet the rule
    await db.seed(`insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days) values ('${p.employeeId}', 'annual', '${yesterday}', '${yesterday}', 1)`);
    expect((await read(`select 1 from leave_requests where employee_id = '${p.employeeId}' and start_date = '${yesterday}' and reason is null`)).length).toBe(1);
  });
});

describe("Q15: a kind of leave the policy does not list, and a listed kind with no balance of its own", () => {
  it("a kind that is not in the country's policy cannot be sent: it is refused, nothing is written, and it is never recorded as Annual Leave", async () => {
    const p = await staff();
    const before = await counts();
    const day = await dubai(30);
    const refused = await failure(submit(p, "bereavement", day, day, 1, "Fictional"));
    expect(refused).not.toBeNull();
    expect(await counts()).toBe(before);
    expect((await read(`select 1 from leave_requests where employee_id = '${p.employeeId}'`)).length).toBe(0);
  });

  it("a listed kind with no balance of its own (sick) is not refused for lack of balance, and approving it takes nothing from Annual Leave", async () => {
    const p = await staff();
    await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ('${p.employeeId}', 'annual', '2026-06-01', 'adjustment', 10, 'opening_balance', 'Fictional opening balance', '${hr.userId}')`);
    const day = await dubai(33);
    const preview = await db.asUser(p.userId, async (q) => (await q("select leave_request_preview('sick', $1::date, $1::date, false, false) as j", [day])).rows[0].j);
    expect(preview.position.kind).toBe("none");
    const id = await submit(p, "sick", day, day, 1, "Fictional");
    expect((await request(id)).status).toBe("submitted");
    const step = (await read<{ id: string }>(`select id from approvals where entity_type = 'leave_request' and entity_id = '${id}' and decision = 'pending'`))[0]!.id;
    await asCommit(manager, "select decide_leave_approval($1, 'approved'::approval_decision, null)", [step]);
    expect((await request(id)).status).toBe("approved");
    expect(await balance(p, "annual")).toBe(10);
    const rows = await read<{ leave_type_code: string }>(`select leave_type_code from leave_ledger where reference_type = 'leave_request' and reference_id = '${id}'`);
    expect(rows.every((r) => r.leave_type_code === "sick")).toBe(true);
  });
});

// CHANGED (remaining corrections, Q11). OLD statements: "no probation rule is applied" and "a Polish half-day is charged as half a DAY".
// NEW: a probation request is still accepted and still waits with the manager, and it also needs HR; a Polish half-day is still accepted
// and recorded as asked (0.5), and is kept as a review case that cannot be approved or charged. Proved in hr_leave_second_review.rls.test.ts.
describe("Q11: probation and part-days (no hours method exists)", () => {
  it("a person inside their probation period can send a request; it waits with the manager, and a review for HR is recorded with it", async () => {
    const p = await staff();
    await db.seed(`insert into employment_contracts (employee_id, contract_type, start_date, probation_end_date, is_current, version_no, created_by)
                   select '${p.employeeId}', (enum_range(null::contract_type))[1], '2026-11-01', '${await dubai(90)}', true, 1, '${hr.userId}'`);
    const day = await dubai(36);
    const id = await submit(p, "annual", day, day, 1, null);
    expect((await request(id)).status).toBe("submitted");
    expect(await waitingWith(id)).toEqual([manager.userId]);
    // What the HR work list reads to keep it in front of HR: the current contract's probation end against the request's first day.
    const flagged = await read<{ id: string }>(`select lr.id from leave_requests lr join employment_contracts c on c.employee_id = lr.employee_id and c.is_current where lr.id = '${id}' and lr.start_date <= c.probation_end_date`);
    expect(flagged).toHaveLength(1);
    expect(await read(`select kind, status from leave_request_reviews where leave_request_id = '${id}'`)).toEqual([{ kind: "probation", status: "requested" }]);
  });

  it("Poland: a half-day is recorded as asked (0.5) and kept as a review case; nothing counts scheduled hours", async () => {
    const p = await staff(plManager, COMPANY_PL, "PL");
    const id = await submit(p, "annual", "2027-04-12", "2027-04-12", 0.5, null, true); // a Monday; the fixture holiday is the Wednesday
    expect(await request(id)).toMatchObject({ status: "submitted", total_days: 0.5 });
    expect((await read(`select 1 from information_schema.columns where table_schema = 'public' and table_name = 'leave_requests' and column_name ~ 'hour'`)).length).toBe(0);
    expect(await read(`select kind, status from leave_request_reviews where leave_request_id = '${id}'`)).toEqual([{ kind: "pl_part_day", status: "requested" }]);
  });
});
