import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";

// Round A, decision 1 (row 113), against a real Postgres. Fictional data only.
// Leave that needs HR goes to the manager, who confirms cover or the absence, and then to HR for one decision. The manager's step approves and deducts nothing.
const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;
let hr: Person; let hr2: Person; let finance: Person; let ceo: Person; let manager: Person; let stranger: Person;

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const commit = <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const dubai = async (offset: number) => (await read<{ d: string }>(`select ((now() at time zone 'Asia/Dubai')::date + ${offset})::text as d`))[0]!.d;
const staff = async () => { const p = await newPerson(COMPANY_AE, "AE"); await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${p.employeeId}'`); return p; };
const probation = (p: Person, end: string) => db.seed(`insert into employment_contracts (employee_id, contract_type, start_date, probation_end_date, is_current, version_no, created_by)
  select '${p.employeeId}', (enum_range(null::contract_type))[1], '2026-01-01', '${end}', true, 1, '${hr.userId}'`);
const submit = async (p: Person, type: string, start: string, days = 1, reason: string | null = "Fictional reason") =>
  (await commit<{ id: string }>(p, "select submit_leave_request($1, $2::date, $2::date, false, false, $3, $4) as id", [type, start, days, reason]))[0]!.id;
const status = async (id: string) => (await read<{ s: string }>(`select status::text as s from leave_requests where id = '${id}'`))[0]!.s;
const step = async (id: string) => (await read<{ id: string; approver_id: string | null; reviewer_basis: string | null }>(`select id, approver_id, reviewer_basis from approvals where entity_type = 'leave_request' and entity_id = '${id}' and decision = 'pending'`))[0];
const decide = async (by: Person, approvalId: string, decision: "approved" | "rejected" = "approved", note: string | null = null) => commit(by, `select decide_leave_approval($1, $2::approval_decision, $3)`, [approvalId, decision, note]);
const state = async (p: Person, id: string) => (await commit<{ s: Row }>(p, `select leave_request_waiting_state($1) as s`, [id]))[0]!.s;
const waiting = async (p: Person) => (await commit<{ w: Row[] }>(p, `select leave_hr_final_waiting() as w`))[0]!.w;
const taken = async (p: Person) => (await read<{ n: number }>(`select coalesce(sum(amount_days), 0)::float8 as n from leave_ledger where employee_id = '${p.employeeId}' and amount_days < 0`))[0]!.n;
const reviews = async (id: string) => read<{ kind: string; status: string; decided_by: string | null }>(`select kind, status, decided_by from leave_request_reviews where leave_request_id = '${id}' order by kind`);

beforeAll(async () => {
  await db.setup();
  await fx.setupDatabase();
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  finance = await newPerson(COMPANY_AE, "AE", ["finance"]);
  ceo = await newPerson(COMPANY_AE, "AE", ["ceo"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  stranger = await newPerson(COMPANY_AE, "AE");
  await db.seed(`update employees set manager_id = '${ceo.employeeId}' where id in ('${manager.employeeId}', '${hr.employeeId}', '${finance.employeeId}')`);
  await db.seed(`
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 301, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${ceo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 301;
  `);
}, 120_000);
afterAll(async () => { await db.teardown(); });

describe("manager confirms, then HR decides once", () => {
  it("an ordinary request and one sent exactly seven days late need the manager only; eight days late goes on to HR", async () => {
    for (const [offset, needsHr] of [[10, false], [-7, false], [-8, true]] as const) {
      const p = await staff();
      const id = await submit(p, "sick", await dubai(offset));
      await decide(manager, (await step(id))!.id);
      expect([offset, await status(id)]).toEqual([offset, needsHr ? "pending_approval" : "approved"]);
    }
  });

  it("probation and late together: HR cannot go first; the manager's confirmation deducts nothing; one HR decision records both and applies the leave", async () => {
    const p = await staff();
    await probation(p, await dubai(60));
    const id = await submit(p, "sick", await dubai(-10));
    const first = (await step(id))!;
    expect(first.approver_id).toBe(manager.userId);
    const before = await state(p, id);
    expect(before.step).toMatchObject({ role: "Manager", hr_names: expect.any(String) });
    expect((before.step.hr_reasons as Row[]).map((r) => r.kind).sort()).toEqual(["older_than_seven_days", "probation"]);
    const key = (await read<{ k: string }>(`select basis ->> 'key' as k from leave_request_reviews_outstanding('${id}') where kind = 'probation'`))[0]!.k;
    await expect(commit(hr, `select leave_decide_request_review($1, 'probation', 'agreed', null, $2)`, [id, key])).rejects.toThrow(/manager first confirms/);
    expect((await waiting(hr)).map((w) => w.request_id)).not.toContain(id);

    await decide(manager, first.id);
    const second = (await step(id))!;
    expect(second).toMatchObject({ approver_id: null, reviewer_basis: "hr_final" });
    expect(await status(id)).toBe("pending_approval");
    expect(await taken(p)).toBe(0);
    expect((await state(p, id)).step).toMatchObject({ role: "HR", state: "with_reviewer", reviewer_name: expect.any(String) });
    expect((await waiting(hr)).map((w) => w.request_id)).toContain(id);
    await expect(decide(manager, second.id)).rejects.toThrow(/Only an HR Admin/);
    await expect(decide(stranger, second.id)).rejects.toThrow(/Only an HR Admin/);
    await expect(commit(hr, `select leave_decide_request_review($1, 'probation', 'agreed', null, $2)`, [id, key])).rejects.toThrow(/one decision/);

    await decide(hr, second.id);
    expect(await status(id)).toBe("approved");
    expect(await reviews(id)).toEqual([{ kind: "older_than_seven_days", status: "agreed", decided_by: hr.userId }, { kind: "probation", status: "agreed", decided_by: hr.userId }]);
    await expect(decide(hr, second.id)).rejects.toThrow(/already been decided/);
    expect((await read<{ n: number }>(`select count(*)::int as n from approvals where entity_id = '${id}'`))[0]!.n).toBe(2);
  });

  it("a manager's refusal ends the route; HR's refusal at the second step ends it too, with a reason", async () => {
    const a = await staff();
    const one = await submit(a, "sick", await dubai(-9));
    await decide(manager, (await step(one))!.id, "rejected", "Fictional: no cover");
    expect(await status(one)).toBe("rejected");
    expect(await step(one)).toBeUndefined();

    const two = await submit(await staff(), "sick", await dubai(-9));
    await decide(manager, (await step(two))!.id);
    await decide(hr, (await step(two))!.id, "rejected", "Fictional: evidence does not support it");
    expect(await status(two)).toBe("rejected");
  });

  it("cover is read at the time: with no eligible HR the step says so and nobody can decide; a granted HR role can; the requester never can", async () => {
    const p = await staff();
    const id = await submit(p, "sick", await dubai(-9));
    await decide(manager, (await step(id))!.id);
    const s = (await step(id))!;
    await db.seed(`update user_roles set revoked_at = now() where user_id = '${hr.userId}' and role = 'hr_admin'`);
    expect((await state(p, id)).step).toMatchObject({ state: "needs_reassignment", role: "HR" });
    await expect(decide(hr, s.id)).rejects.toThrow(/Only an HR Admin/);
    await expect(decide(ceo, s.id)).rejects.toThrow(/Only an HR Admin/); // a title alone is not cover
    await db.seed(`insert into user_roles (user_id, role, company_id) values ('${ceo.userId}', 'hr_admin', '${COMPANY_AE}')`);
    expect((await state(p, id)).step).toMatchObject({ state: "with_reviewer", role: "HR" });
    await decide(ceo, s.id);
    expect(await status(id)).toBe("approved");
    hr2 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
    await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${hr2.employeeId}'`);
    const own = await submit(hr2, "sick", await dubai(-9));
    await decide(manager, (await step(own))!.id);
    await expect(decide(hr2, (await step(own))!.id)).rejects.toThrow(/Only an HR Admin/);
    expect(await waiting(hr2)).toEqual(expect.not.arrayContaining([expect.objectContaining({ request_id: own })]));
  });

  it("two decisions at the same instant record one; an HR agreement recorded before this release is not asked again", async () => {
    await db.seed(`insert into user_roles (user_id, role, company_id) values ('${hr.userId}', 'hr_admin', '${COMPANY_AE}') on conflict do nothing`);
    await db.seed(`update user_roles set revoked_at = null where user_id = '${hr.userId}' and role = 'hr_admin'`);
    const p = await staff();
    const id = await submit(p, "sick", await dubai(-9));
    await decide(manager, (await step(id))!.id);
    const s = (await step(id))!;
    const both = await Promise.allSettled([decide(hr, s.id), decide(hr, s.id)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await status(id)).toBe("approved");

    const old = await submit(await staff(), "sick", await dubai(-9));
    await db.seed(`update leave_request_reviews set status = 'agreed', decided_by = '${hr.userId}', decided_at = now() where leave_request_id = '${old}'`); // as recorded before row 113
    await decide(manager, (await step(old))!.id);
    expect(await status(old)).toBe("approved");
  });
});
