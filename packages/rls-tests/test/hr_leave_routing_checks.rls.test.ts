import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, COMPANY_OTHER, COMPANY_SA, createRecoveryFixtures, type Person } from "../src/recoveryFixtures";
import { CONFIRM_ANNUAL_BALANCES_SQL } from "../src/leaveConfirmFixtures";

// HR Batch 1: ROUTING for leave requests (owner answers Q13 and Q01, audit LEAVE-18).
// The first block was written by row 94 part A to RECORD the routing as it was, with three cases marked as defects. The consolidated
// correction (migration 20270126000700 section 6 and the correction section of 20270126000600) changed those three, so they now assert the
// corrected behaviour; the cases marked PASS are unchanged. The later blocks cover reassignment by HR, a change of manager while a request
// waits, the forward-recovery switch and HR's agreement to advance leave. Fictional data only.
// ROUND 2 (independent review, Q13 / LEAVE-18). Two expectations here conflicted with the approved routes and were corrected, and one
// more followed from the same rule; each is marked "ROUND 2 CORRECTED" with the old expectation, the new one and the rule. New cases
// cover eligibility read again at the decision, a kept request, a changed manager, no global executive, and the in-app notice.

const db = new RlsTestDatabase();
const fx = createRecoveryFixtures(db);
const { newPerson } = fx;

let hr: Person;
let globalCeo: Person;
let globalCto: Person;
let countryCeo: Person;
let countryCto: Person;
let manager: Person;
let hr2: Person;
let otherHr: Person;

type Row = Record<string, any>;
const asCommit = <T = Row>(p: Person, sql: string, params: unknown[] = []) => db.asUserCommit(p.userId, async (q) => (await q(sql, params)).rows as T[]);
const read = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string }) => e);
let cursor = 30;
const day = async () => { cursor += 2; return (await read(`select ((now() at time zone 'Asia/Dubai')::date + ${cursor})::text as d`))[0]!.d as string; };
const submit = async (p: Person, d: string) => (await asCommit(p, "select submit_leave_request('annual', $1::date, $1::date, false, false, 1, 'Fictional reason') as id", [d]))[0]!.id as string;
const steps = (id: string) => read(`select id, approver_id, decision::text as decision, comments from approvals where entity_type = 'leave_request' and entity_id = '${id}' order by step_order`);
const status = async (id: string) => (await read(`select status::text as s from leave_requests where id = '${id}'`))[0]!.s as string;
const deductions = async (id: string) => (await read(`select count(*)::int as n from leave_ledger where reference_type = 'leave_request' and reference_id = '${id}' and entry_type = 'deduction'`))[0]!.n as number;
const decide = (p: Person, approvalId: string, decision = "approved") => asCommit(p, "select decide_leave_approval($1, $2::approval_decision, 'Fictional note')", [approvalId, decision]);
const requestCount = async (p: Person) => (await read(`select count(*)::int as n from leave_requests where employee_id = '${p.employeeId}'`))[0]!.n as number;
const stepRow = async (id: string) => (await read(`select id, approver_id, decision::text as decision, reassignment_needed_at is not null as needs, reassignment_reason from approvals where entity_type = 'leave_request' and entity_id = '${id}' order by step_order desc limit 1`))[0]!;
const history = (id: string) => read(`select kind, from_approver_id, to_approver_id, reason, actor_id from approval_reassignments where leave_request_id = '${id}' order by created_at, id`);
const reassign = (who: Person, approvalId: string, reviewer: Person, reason = "Fictional reason: the reviewer cannot act") =>
  asCommit(who, "select hr_reassign_leave_approval($1, $2, $3) as v", [approvalId, reviewer.employeeId, reason]).then((r) => r[0]!.v as Row);
const waitingState = (who: Person, id: string) => db.asUser(who.userId, async (q) => (await q("select leave_request_waiting_state($1) as v", [id])).rows[0].v as Row);
const setActive = (p: Person, on: boolean) => db.seed(`update profiles set is_active = ${on}, account_status = '${on ? "active" : "deactivated"}' where id = '${p.userId}'`);
const rulesOn = (on: boolean) => db.seed(`update hr_personal_adjustment_settings set enforce = ${on}`);
const hrQueue = (who: Person) => db.asUser(who.userId, async (q) => (await q("select hr_leave_requests_waiting_on_hr() as v")).rows[0].v as Row[]);
const notices = (id: string) => read(`select user_id, payload from notifications where type = 'leave_executive_self_processed' and payload ->> 'leave_request_id' = '${id}' order by user_id`);
/** Everything a refused action must leave untouched, as one comparable value. */
async function snapshot() {
  return (await read(`
    select md5(
      coalesce((select string_agg(md5(r::text), ',' order by r.id) from leave_requests r), '') || '|' ||
      coalesce((select string_agg(md5(a::text), ',' order by a.id) from approvals a), '') || '|' ||
      coalesce((select string_agg(md5(h::text), ',' order by h.id) from approval_reassignments h), '') || '|' ||
      coalesce((select string_agg(md5(x::text), ',' order by x.id) from leave_advance_agreements x), '') || '|' ||
      coalesce((select string_agg(md5(l::text), ',' order by l.id) from leave_ledger l), '') || '|' ||
      (select count(*) from audit_log)::text) as s`))[0]!.s as string;
}
/** HR has confirmed this person's Annual balance at `figure` (a stored confirmation plus the matching ledger), written as fixtures by the database owner. */
async function confirmedAnnual(p: Person, figure: number) {
  const id = randomUUID();
  await db.seed(`
    insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by)
      select '${p.employeeId}', 'annual', '2026-06-01', 'adjustment', ${figure} - b.b, 'opening_balance', 'Fictional confirmed balance', '${hr.userId}'
      from (select coalesce(sum(amount_days), 0) as b from leave_ledger where employee_id = '${p.employeeId}' and leave_type_code = 'annual') b
      where ${figure} - b.b <> 0;
    update leave_balance_confirmations set status = 'superseded' where employee_id = '${p.employeeId}' and leave_kind = 'annual' and status = 'current';
    insert into leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance,
        mode, entitlement_covered, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
      values ('${id}', '${p.employeeId}', (select company_id from employees where id = '${p.employeeId}'), 'annual', 'confirmation', 'current', 'confirmed', '2026-06-01',
        ${Math.max(figure, 0)}, ${Math.max(figure, 0)}, 0, ${Math.max(figure, 0)}, 'imported_balance', 0, clock_timestamp(), 'fixture', 'fixture', 'fixture-${id}', '${hr.userId}');
  `);
}
const submitAdvance = async (p: Person, d: string) => (await asCommit(p, "select submit_leave_request('annual', $1::date, $1::date, false, false, 1, 'Fictional reason', true) as id", [d]))[0]!.id as string;
const decideAdvance = (who: Person, id: string, decision: string, note: string | null = null) =>
  asCommit(who, "select hr_decide_leave_advance($1, $2, $3) as v", [id, decision, note]).then((r) => r[0]!.v as Row);
const agreement = async (id: string) => (await read(`select status, decided_by, advance_days::float8 as days from leave_advance_agreements where leave_request_id = '${id}'`))[0];
const withoutGlobals = async <T>(fn: () => Promise<T>) => {
  await db.seed(`update user_roles set revoked_at = now() where user_id in ('${globalCeo.userId}', '${globalCto.userId}') and company_id is null`);
  try { return await fn(); } finally { await db.seed(`update user_roles set revoked_at = null where user_id in ('${globalCeo.userId}', '${globalCto.userId}') and company_id is null`); }
};
/**
 * HR Batch 1 round 2 (Q01): an approval is held when the balance on record does not cover the days and HR has not confirmed the balance. Routing
 * is what this file tests, so everyone has fictional Annual days on record (a past accrual row; confirmedAnnual() brings the ledger to its figure).
 */
const recordDays = async (p: Person) => {
  await db.seed(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, note, created_by, created_at)
    values ('${p.employeeId}', 'annual', '2026-01-01', 'accrual', 20, 'Fictional days on record', '${p.userId}', '2026-01-01T00:00:00Z')`);
  await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the days on record (these tests are about routing, not about the confirmation)
};
async function staff(managerOf: Person | null, company = COMPANY_AE, country = "AE") {
  const p = await newPerson(company, country);
  await db.seed(`update employees set manager_id = ${managerOf ? `'${managerOf.employeeId}'` : "null"} where id = '${p.employeeId}'`);
  await recordDays(p);
  return p;
}

beforeAll(async () => {
  await db.setup();
  // Row 113 changed the order (manager confirms, then one HR decision), proved in hr_leave_manager_then_hr.rls.test.ts. This suite proves the rules underneath,
  // and HR agreements recorded before row 113, so it runs with the owner's forward-recovery switch off.
  await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_manager_then_hr', false, 'test: earlier order') on conflict (key) do update set enabled = false`);
  await fx.setupDatabase();
  hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  hr2 = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  otherHr = await newPerson(COMPANY_OTHER, "AE", ["hr_admin"]);
  manager = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
  countryCeo = await newPerson(COMPANY_AE, "AE", ["ceo"]); // the fixture grants the role for this one company: a country executive
  countryCto = await newPerson(COMPANY_AE, "AE", ["cto"]);
  globalCeo = await newPerson(COMPANY_AE, "AE");
  globalCto = await newPerson(COMPANY_AE, "AE");
  await db.seed(`
    insert into user_roles (user_id, role, company_id) values ('${globalCeo.userId}', 'ceo', null), ('${globalCto.userId}', 'cto', null);
    update profiles set account_status = 'active';
    update employees set manager_id = null where id in ('${countryCeo.employeeId}', '${countryCto.employeeId}', '${globalCeo.employeeId}', '${globalCto.employeeId}');
    update employees set manager_id = '${countryCeo.employeeId}' where id in ('${manager.employeeId}', '${hr.employeeId}', '${hr2.employeeId}');
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 221, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${globalCeo.userId}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
      select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 221;`);
  for (const p of [hr, hr2, otherHr, manager, countryCeo, countryCto, globalCeo, globalCto]) await recordDays(p);
    await db.seed(CONFIRM_ANNUAL_BALANCES_SQL); // row 97: HR has confirmed the Annual balances these fixtures seed
  }, 120_000);
afterAll(async () => {
  await db.teardown();
});

describe("Q13 / LEAVE-18: who decides a leave request", () => {
  it("PASS: ordinary staff go to their direct manager, who decides; the decision records the manager and posts one deduction", async () => {
    const p = await staff(manager);
    const id = await submit(p, await day());
    const s = await steps(id);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ approver_id: manager.userId, decision: "pending" });
    await decide(manager, s[0]!.id);
    expect(await status(id)).toBe("approved");
    expect((await steps(id))[0]).toMatchObject({ decision: "approved", approver_id: manager.userId });
    expect(await deductions(id)).toBe(1);
  });

  it("PASS: an HR Admin's own leave goes to their reporting manager, not to HR, and HR cannot decide it themselves", async () => {
    const id = await submit(hr, await day());
    const s = await steps(id);
    expect(s[0]).toMatchObject({ approver_id: countryCeo.userId, decision: "pending" });
    expect(await failure(decide(hr, s[0]!.id))).not.toBeNull();
    expect(await status(id)).toBe("submitted"); // a one-step request waits as "submitted"
    expect(await deductions(id)).toBe(0);
  });

  it("CORRECTED (Q13): a country executive's own leave is not approved on the spot; it waits with a CEO or CTO for all companies, who decides it", async () => {
    // what My Leave tells each person before they send anything: about themselves only
    const route = (p: Person) => db.asUser(p.userId, async (q) => (await q("select my_leave_executive_route() as v")).rows[0].v as Row | null);
    expect(await route(manager)).toBeNull(); // not an executive: the ordinary route
    expect(await route(globalCeo)).toEqual({ kind: "auto" });
    expect((await route(countryCeo))!.kind).toBe("person");
    expect(await withoutGlobals(() => route(countryCeo))).toEqual({ kind: "needs_reviewer" });
    expect(await failure(db.asUser(null, async (q) => q("select my_leave_executive_route()")))).not.toBeNull(); // signed out: refused
    const id = await submit(countryCeo, await day());
    const s = await steps(id);
    expect(await status(id)).toBe("submitted");
    expect(s).toHaveLength(1);
    // one of the two all-companies executives (the longest-standing; these two were granted in the same instant)
    const reviewer = [globalCeo, globalCto].find((g) => g.userId === s[0]!.approver_id)!;
    expect(reviewer).toBeDefined();
    expect(s[0]!.decision).toBe("pending");
    expect(await deductions(id)).toBe(0);
    // the requester cannot decide it, nor can the other executive of the same company
    expect(await failure(decide(countryCeo, s[0]!.id))).not.toBeNull();
    expect(await failure(decide(countryCto, s[0]!.id))).not.toBeNull();
    expect(await status(id)).toBe("submitted");
    expect((await waitingState(countryCeo, id)).step).toMatchObject({ state: "with_reviewer" });
    await decide(reviewer, s[0]!.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    expect((await steps(id))[0]).toMatchObject({ approver_id: reviewer.userId, decision: "approved" });
  });

  // ROUND 2 CORRECTED. OLD expectation: with no all-companies CEO or CTO, HR named the CTO of the SAME company and that person approved the
  // country CEO's leave. NEW: nobody of the same company or country can be named or can decide; the one request stays, visible to HR, until a
  // different, active CEO or CTO for all companies exists; HR then names that person and they decide. RULE: Q13 ("Country CEOs go to a
  // global CEO or CTO"; "Never widen a role") and LEAVE-18.
  it("ROUND 2 CORRECTED (Q13): with no other CEO or CTO for all companies, a country executive's request is kept as ONE visible case for HR; the same company's CTO cannot be named or decide; a global executive named later decides", async () => {
    const before0 = await requestCount(countryCeo);
    const { id, st, queued, refusedCto, refusedManager, refusedWrite, refusedDecision, unchanged, mine } = await withoutGlobals(async () => {
      const id = await submit(countryCeo, await day());
      const st = await stepRow(id);
      const queued = (await hrQueue(hr)).find((x) => x.request_id === id)!;
      const mine = (await db.asUser(countryCeo.userId, async (q) => (await q("select my_leave_waiting_states() as v")).rows[0].v as Row[])).find((m) => m.request_id === id)!;
      const before = await snapshot();
      // an executive's own leave cannot be given to the CTO of the same company, to a manager below them, or by a direct write
      const refusedCto = await failure(reassign(hr, st.id, countryCto));
      const refusedManager = await failure(reassign(hr, st.id, manager));
      const refusedWrite = await failure(db.seed(`update approvals set approver_id = '${countryCto.userId}' where id = '${st.id}'`));
      // nobody can decide it while it has no eligible reviewer
      for (const p of [countryCeo, countryCto, hr, manager]) expect(await failure(decide(p, st.id))).not.toBeNull();
      const refusedDecision = await failure(db.seed(`update approvals set decision = 'approved', decided_at = now() where id = '${st.id}'`));
      return { id, st, queued, refusedCto, refusedManager, refusedWrite, refusedDecision, unchanged: (await snapshot()) === before, mine };
    });
    expect(await requestCount(countryCeo)).toBe(before0 + 1); // one request, kept
    expect(await status(id)).toBe("submitted");
    expect(st).toMatchObject({ approver_id: null, decision: "pending", needs: true });
    expect(st.reassignment_reason).toMatch(/An HR Admin of the company can name a reviewer/);
    expect(await steps(id)).toHaveLength(1);
    // what the requester reads on My Leave: who holds it now and what happens next
    expect(mine.step).toMatchObject({ state: "needs_reassignment", owner: "hr", reviewer_rule: "global_executive", can_be_named: false });
    expect(mine.step.next_action).toMatch(/needs a different, active CEO or CTO for all companies, and there is none\. The request is kept with HR/);
    // HR sees the one case, with nobody to name: the same company's CTO is NOT offered
    expect(queued.step).toMatchObject({ state: "needs_reassignment", approval_id: st.id, owner: "hr", can_be_named: false });
    expect(queued.reviewer_candidates).toEqual([]);
    expect(refusedCto?.message).toMatch(/can only be decided by a different, active CEO or CTO for all companies/);
    expect(refusedManager?.message).toMatch(/can only be decided by a different, active CEO or CTO for all companies/);
    expect(refusedWrite?.message).toMatch(/can only be given to a different, active CEO or CTO for all companies/);
    expect(refusedDecision?.message).toMatch(/can no longer be decided by its present reviewer/);
    expect(unchanged).toBe(true); // every refusal left the request, its step, its history, the ledger and the audit log as they were
    expect(await history(id)).toMatchObject([{ kind: "needs_reassignment", to_approver_id: null, actor_id: countryCeo.userId }]);

    // the two all-companies executives are active again: HR is offered them, and only them
    const offered = ((await hrQueue(hr)).find((x) => x.request_id === id)!.reviewer_candidates as Row[]).map((c) => c.employee_id).sort();
    expect(offered).toEqual([globalCeo.employeeId, globalCto.employeeId].sort());
    expect((await waitingState(countryCeo, id)).step).toMatchObject({ owner: "hr", can_be_named: true, next_action: "An HR Admin of the company names a reviewer. The request is kept." });
    expect(await failure(decide(globalCto, st.id))).not.toBeNull(); // being eligible is not being assigned
    expect(await reassign(hr, st.id, globalCto)).toMatchObject({ replayed: false });
    expect(await stepRow(id)).toMatchObject({ id: st.id, approver_id: globalCto.userId, needs: false, reassignment_reason: null });
    expect((await waitingState(countryCeo, id)).step).toMatchObject({ state: "with_reviewer", owner: "reviewer" });
    expect(await failure(decide(countryCto, st.id))).not.toBeNull();
    expect(await failure(decide(globalCeo, st.id))).not.toBeNull(); // the other global executive was not named
    expect(await deductions(id)).toBe(0);
    await decide(globalCto, st.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    expect(await history(id)).toMatchObject([{ kind: "needs_reassignment" }, { kind: "hr_reassignment", from_approver_id: null, to_approver_id: globalCto.userId, actor_id: hr.userId }]);
    expect(await steps(id)).toHaveLength(1);
  });

  it("ROUND 2 (Q13): the all-companies executive a country executive's leave waits with loses that scope: they are refused at the decision, nothing is written, and HR names the other one", async () => {
    const id = await submit(countryCto, await day());
    const st = await stepRow(id);
    const first = [globalCeo, globalCto].find((g) => g.userId === st.approver_id)!;
    const other = first === globalCeo ? globalCto : globalCeo;
    expect(first).toBeDefined();
    // the reviewer's grant is narrowed to the one company: still a CEO or CTO there, no longer one for all companies
    await db.seed(`update user_roles set company_id = '${COMPANY_AE}' where user_id = '${first.userId}' and role in ('ceo', 'cto') and company_id is null`);
    try {
      const before = await snapshot();
      const err = await failure(decide(first, st.id));
      expect(err?.message).toMatch(/can no longer be decided by its present reviewer\. The reviewer is not a CEO or CTO for all companies/);
      expect(err?.code).toBe("42501");
      expect((await failure(decide(first, st.id, "rejected")))?.code).toBe("42501"); // a rejection is a decision too
      expect(await snapshot()).toBe(before);
      expect(await status(id)).toBe("submitted");
      const item = (await hrQueue(hr)).find((x) => x.request_id === id)!;
      expect(item.step).toMatchObject({ state: "needs_reassignment", owner: "hr", reason: "The reviewer is not a CEO or CTO for all companies, which an executive's own leave needs." });
      expect((item.reviewer_candidates as Row[]).map((c) => c.employee_id)).toEqual([other.employeeId]);
      await reassign(hr, st.id, other);
      // the named person is checked again at THEIR decision: narrowed too, they are refused as well
      await db.seed(`update user_roles set company_id = '${COMPANY_AE}' where user_id = '${other.userId}' and role in ('ceo', 'cto') and company_id is null`);
      try {
        const again = await snapshot();
        expect((await failure(decide(other, st.id)))?.message).toMatch(/The reviewer is not a CEO or CTO for all companies/);
        expect(await snapshot()).toBe(again);
        expect(((await hrQueue(hr)).find((x) => x.request_id === id)!.reviewer_candidates as Row[])).toEqual([]);
      } finally {
        await db.seed(`update user_roles set company_id = null where user_id = '${other.userId}' and role in ('ceo', 'cto') and company_id = '${COMPANY_AE}'`);
      }
      expect((await failure(decide(first, st.id)))?.message).toMatch(/Only the assigned approver/); // the previous reviewer is out
      await decide(other, st.id);
      expect(await status(id)).toBe("approved");
      expect(await deductions(id)).toBe(1);
      expect(await history(id)).toMatchObject([{ kind: "hr_reassignment", from_approver_id: first.userId, to_approver_id: other.userId, actor_id: hr.userId }]);
    } finally {
      await db.seed(`update user_roles set company_id = null where user_id = '${first.userId}' and role in ('ceo', 'cto') and company_id = '${COMPANY_AE}'`);
    }
  });

  it("ROUND 2 (Q13): an all-companies executive's own ordinary leave is processed at once with one deduction and an audit entry in their name, and HR and the other executive are told in the app", async () => {
    const id = await submit(globalCeo, await day());
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    const audit = await read(`select table_name, actor_id from audit_log where record_id = '${id}' or record_id in (select id from approvals where entity_id = '${id}')`);
    expect(audit.filter((a) => a.table_name === "leave_requests").length).toBeGreaterThanOrEqual(1);
    expect(audit.filter((a) => a.table_name === "approvals").length).toBeGreaterThanOrEqual(1);
    expect(audit.every((a) => a.actor_id === globalCeo.userId)).toBe(true);
    // one in-app notice each for the HR Admins of the company and the other all-companies executive; nobody else, and not the requester
    const told = await notices(id);
    expect(told.map((n) => n.user_id).sort()).toEqual([hr.userId, hr2.userId, globalCto.userId].sort());
    expect(told.find((n) => n.user_id === globalCto.userId)!.payload).toMatchObject({ leave_request_id: id, employee_id: globalCeo.employeeId, leave_type_code: "annual", total_days: 1, reader: "executive" });
    expect(told.find((n) => n.user_id === hr.userId)!.payload).toMatchObject({ reader: "hr" });
    // each reader sees only their own notice; another company's HR and an ordinary manager see none
    const own = (p: Person) => db.asUser(p.userId, async (q) => (await q("select user_id from notifications where type = 'leave_executive_self_processed' and payload ->> 'leave_request_id' = $1", [id])).rows as Row[]);
    expect(await own(hr)).toEqual([{ user_id: hr.userId }]);
    expect(await own(globalCto)).toEqual([{ user_id: globalCto.userId }]);
    for (const p of [otherHr, manager, countryCeo, globalCeo]) expect(await own(p)).toEqual([]);
    // sending the same dates again is refused and adds no request, no posting and no second notice
    const n = await requestCount(globalCeo);
    const dates = (await read(`select start_date::text as d from leave_requests where id = '${id}'`))[0]!.d as string;
    expect(await failure(submit(globalCeo, dates))).not.toBeNull();
    expect(await requestCount(globalCeo)).toBe(n);
    expect(await deductions(id)).toBe(1);
    expect(await notices(id)).toHaveLength(3);
    // "Mark as read": a reader marks their own notice; nobody marks another person's, and nobody can write one
    const mark = (p: Person, owner: Person) => asCommit(p, "update notifications set read_at = now() where type = 'leave_executive_self_processed' and payload ->> 'leave_request_id' = $1 and user_id = $2 returning id", [id, owner.userId]);
    expect(await mark(manager, hr)).toHaveLength(0);
    expect(await mark(hr, hr)).toHaveLength(1);
    expect((await read(`select count(*)::int as n from notifications where type = 'leave_executive_self_processed' and payload ->> 'leave_request_id' = '${id}' and read_at is not null`))[0]!.n).toBe(1);
    expect(await failure(asCommit(manager, "insert into notifications (user_id, type, payload) values ($1, 'leave_executive_self_processed', '{}'::jsonb)", [manager.userId]))).not.toBeNull();
  });

  it("ROUND 2 (Q13): an all-companies executive's own leave is still subject to the balance check: over the confirmed balance it is refused and nothing is stored or announced", async () => {
    const exec = await newPerson(COMPANY_AE, "AE");
    await db.seed(`insert into user_roles (user_id, role, company_id) values ('${exec.userId}', 'cto', null); update profiles set account_status = 'active' where id = '${exec.userId}'; update employees set manager_id = null where id = '${exec.employeeId}'`);
    try {
      await confirmedAnnual(exec, 0);
      const before = await snapshot();
      const told = (await read(`select count(*)::int as n from notifications where type = 'leave_executive_self_processed'`))[0]!.n;
      const err = await failure(submit(exec, await day()));
      expect(err?.message).toMatch(/more Annual Leave than you have/);
      expect(await requestCount(exec)).toBe(0);
      expect(await snapshot()).toBe(before);
      expect((await read(`select count(*)::int as n from notifications where type = 'leave_executive_self_processed'`))[0]!.n).toBe(told);
    } finally {
      await db.seed(`update user_roles set revoked_at = now() where user_id = '${exec.userId}' and role = 'cto'`);
    }
  });

  it("ROUND 2 (Q13): an exception on an all-companies executive's own leave (advance Annual Leave) needs HR AND the other all-companies executive; neither alone is enough, and a company executive cannot stand in", async () => {
    await confirmedAnnual(globalCto, 0);
    const id = await submitAdvance(globalCto, await day());
    expect(await status(id)).toBe("submitted"); // never processed at once
    const st = await stepRow(id);
    expect(st).toMatchObject({ approver_id: globalCeo.userId, decision: "pending", needs: false });
    expect(await agreement(id)).toMatchObject({ status: "requested", days: 1 });
    expect(await notices(id)).toEqual([]); // nothing was processed, so nothing is announced: HR and the other executive each have it to decide
    // HR sees it on their list; the other executive is its reviewer
    expect((await hrQueue(hr)).find((x) => x.request_id === id)!.advance).toMatchObject({ status: "requested", days: 1 });
    expect((await waitingState(globalCeo, id)).step).toMatchObject({ state: "with_reviewer", owner: "reviewer" });
    const before = await snapshot();
    // the executive alone: refused until HR has agreed
    expect((await failure(decide(globalCeo, st.id)))?.message).toMatch(/must agree to the advance before the request can be approved/);
    // the requester cannot agree to their own advance, a company executive cannot, and nobody but the assigned executive decides
    expect((await failure(decideAdvance(globalCto, id, "agreed")))?.code).toBe("42501");
    expect((await failure(decideAdvance(countryCeo, id, "agreed")))?.code).toBe("42501");
    expect(await failure(decide(countryCeo, st.id))).not.toBeNull();
    expect(await failure(decide(globalCto, st.id))).not.toBeNull();
    expect(await snapshot()).toBe(before);
    // HR alone: agreed, and the request still waits
    expect(await decideAdvance(hr, id, "agreed", "Fictional note")).toMatchObject({ status: "agreed", replayed: false });
    expect(await status(id)).toBe("submitted");
    expect(await deductions(id)).toBe(0);
    expect(await failure(decide(hr, st.id))).not.toBeNull(); // agreeing gives HR no right to approve
    await decide(globalCeo, st.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    expect((await steps(id))[0]).toMatchObject({ approver_id: globalCeo.userId, decision: "approved" });

    // and when HR declines the exception, the other executive cannot approve it; they reject it
    const second = await submitAdvance(globalCto, await day());
    const st2 = await stepRow(second);
    await decideAdvance(hr2, second, "declined", "Fictional reason: not this quarter");
    expect((await failure(decide(globalCeo, st2.id)))?.message).toMatch(/HR did not agree/);
    expect(await status(second)).toBe("submitted");
    await decide(globalCeo, st2.id, "rejected");
    expect(await status(second)).toBe("rejected");
    expect(await deductions(second)).toBe(0);
  });

  // ROUND 2 CORRECTED. OLD expectation: a request sent while the manager's account is inactive was refused ("No approver could be
  // resolved") and nothing was stored. NEW: the one request is kept with nobody assigned, it says why and that HR names a reviewer, the
  // history holds the reason, the inactive manager cannot decide it, and the person HR names decides it once. RULE: Q13 ("A missing, inactive
  // or circular route goes to an authorised alternate or HR for reassignment") and the owner brief ("retain the request and route it for
  // authorised reassignment").
  it("ROUND 2 CORRECTED (Q13): a request sent while the manager is inactive is kept as one request for HR, never given to the inactive manager; a retry adds nothing; the person HR names decides it once", async () => {
    const lead = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const p = await staff(lead);
    await setActive(lead, false);
    const before = await requestCount(p);
    const d = await day();
    const id = await submit(p, d);
    expect(await requestCount(p)).toBe(before + 1);
    expect(await status(id)).toBe("submitted");
    const st = await stepRow(id);
    expect(st).toMatchObject({ approver_id: null, decision: "pending", needs: true });
    expect(st.reassignment_reason).toBe("This person's manager cannot decide it: the manager has no active account or is not a current employee, or there is nobody above the manager. An HR Admin of the company can name a reviewer.");
    expect(await steps(id)).toHaveLength(1);
    expect(await history(id)).toMatchObject([{ kind: "needs_reassignment", from_approver_id: null, to_approver_id: null, actor_id: p.userId }]);
    // a retry (the same dates sent again) is refused and adds no request, step, history row or posting
    const kept = await snapshot();
    expect(await failure(submit(p, d))).not.toBeNull();
    expect(await snapshot()).toBe(kept);
    expect(await requestCount(p)).toBe(before + 1);
    // the requester reads who holds it and what happens next; HR has it on their list
    expect((await waitingState(p, id)).step).toMatchObject({ state: "needs_reassignment", owner: "hr", reviewer_rule: "line_or_executive", can_be_named: true, next_action: "An HR Admin of the company names a reviewer. The request is kept." });
    const item = (await hrQueue(hr)).find((x) => x.request_id === id)!;
    expect(item.step).toMatchObject({ state: "needs_reassignment", approval_id: st.id });
    const offered = (item.reviewer_candidates as Row[]).map((c) => c.employee_id);
    expect(offered).toContain(countryCeo.employeeId);
    expect(offered).not.toContain(lead.employeeId);
    expect(offered).not.toContain(p.employeeId);
    // nobody decides it meanwhile: not the inactive manager, not the manager once active again, not HR, not an executive who was not named
    expect(await failure(decide(lead, st.id))).not.toBeNull();
    expect(await snapshot()).toBe(kept);
    await setActive(lead, true);
    const reactivated = await snapshot(); // (switching the account back on is itself audited)
    for (const who of [lead, hr, countryCeo, p]) expect(await failure(decide(who, st.id))).not.toBeNull();
    expect(await snapshot()).toBe(reactivated);
    await reassign(hr, st.id, countryCeo);
    expect(await stepRow(id)).toMatchObject({ id: st.id, approver_id: countryCeo.userId, needs: false });
    expect((await failure(decide(lead, st.id)))?.message).toMatch(/Only the assigned approver/);
    // two identical decisions at the same instant: one is recorded, the posting is single
    const results = await Promise.allSettled([decide(countryCeo, st.id), decide(countryCeo, st.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    expect(await failure(decide(countryCeo, st.id))).not.toBeNull(); // and a later repeat changes nothing
    expect(await deductions(id)).toBe(1);
    expect(await history(id)).toMatchObject([{ kind: "needs_reassignment" }, { kind: "hr_reassignment", to_approver_id: countryCeo.userId, actor_id: hr.userId }]);
  });

  it("ROUND 2 (Q13): a kept request moves to the manager HR then records, in that change; the earlier manager cannot decide it", async () => {
    const lead = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const next = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    await db.seed(`update profiles set account_status = 'active' where id = '${next.userId}'`);
    const p = await staff(lead);
    await setActive(lead, false);
    const id = await submit(p, await day());
    const st = await stepRow(id);
    expect(st).toMatchObject({ approver_id: null, needs: true });
    await asCommit(hr, "update employees set manager_id = $1 where id = $2", [next.employeeId, p.employeeId]);
    expect(await stepRow(id)).toMatchObject({ id: st.id, approver_id: next.userId, decision: "pending", needs: false, reassignment_reason: null });
    expect(await history(id)).toMatchObject([{ kind: "needs_reassignment" }, { kind: "manager_change", from_approver_id: null, to_approver_id: next.userId, actor_id: hr.userId }]);
    expect((await waitingState(p, id)).step).toMatchObject({ state: "with_reviewer", owner: "reviewer" });
    await setActive(lead, true);
    expect((await failure(decide(lead, st.id)))?.message).toMatch(/Only the assigned approver/);
    await decide(next, st.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    expect(await steps(id)).toHaveLength(1);
  });

  it("ROUND 2 (Q13): a reviewer HR named is checked again at the decision: once they are no longer someone HR could name, they are refused and the request returns to HR's list", async () => {
    const lead = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const upper = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    await db.seed(`update profiles set account_status = 'active' where id in ('${lead.userId}', '${upper.userId}'); update employees set manager_id = '${upper.employeeId}' where id = '${lead.employeeId}'`);
    const p = await staff(lead);
    const id = await submit(p, await day());
    const st = await stepRow(id);
    await setActive(lead, false);
    await reassign(hr, st.id, upper); // above the person in the reporting line: eligible today
    // the reporting line changes: the named person is no longer above this employee and holds no executive role
    await db.seed(`update employees set manager_id = null where id = '${lead.employeeId}'`);
    const before = await snapshot();
    const err = await failure(decide(upper, st.id));
    expect(err?.message).toMatch(/can no longer be decided by its present reviewer\. The reviewer HR named is no longer eligible to decide this request\./);
    expect(err?.code).toBe("42501");
    expect(await snapshot()).toBe(before);
    expect(await status(id)).toBe("submitted");
    expect(await deductions(id)).toBe(0);
    const item = (await hrQueue(hr)).find((x) => x.request_id === id)!;
    expect(item.step).toMatchObject({ state: "needs_reassignment", reason: "The reviewer HR named is no longer eligible to decide this request." });
    expect((item.reviewer_candidates as Row[]).map((c) => c.employee_id)).not.toContain(upper.employeeId);
    await reassign(hr, st.id, countryCeo, "Fictional reason: the named reviewer left the line");
    expect((await failure(decide(upper, st.id)))?.message).toMatch(/Only the assigned approver/);
    await decide(countryCeo, st.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    expect(await history(id)).toMatchObject([{ kind: "hr_reassignment", to_approver_id: upper.userId }, { kind: "hr_reassignment", from_approver_id: upper.userId, to_approver_id: countryCeo.userId }]);
  });

  it("ROUND 2 (Q13): an executive who decides for staff with no manager loses the role while the request waits: refused at the decision with nothing written; with the role back they decide", async () => {
    const p = await staff(null);
    const id = await submit(p, await day());
    const st = await stepRow(id);
    const reviewer = [countryCeo, countryCto, globalCeo, globalCto].find((x) => x.userId === st.approver_id)!;
    expect(reviewer).toBeDefined();
    await db.seed(`update user_roles set revoked_at = '2000-01-01' where user_id = '${reviewer.userId}' and role in ('ceo', 'cto') and revoked_at is null`);
    try {
      const before = await snapshot();
      expect((await failure(decide(reviewer, st.id)))?.message).toMatch(/can no longer be decided by its present reviewer\. The reviewer (no longer holds the role|is no longer this person's manager)/);
      expect(await snapshot()).toBe(before);
      expect((await waitingState(p, id)).step).toMatchObject({ state: "needs_reassignment", owner: "hr" });
    } finally {
      await db.seed(`update user_roles set revoked_at = null where user_id = '${reviewer.userId}' and role in ('ceo', 'cto') and revoked_at = '2000-01-01'`);
    }
    await decide(reviewer, st.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
  });

  it("CORRECTED (Q13): a reviewer who becomes inactive while the request waits cannot decide it; HR names another eligible person for that one step and history is kept", async () => {
    const lead = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const plain = await newPerson(COMPANY_AE, "AE"); // an employee with no manager or executive role
    const elsewhere = await newPerson(COMPANY_AE, "AE", ["line_manager"]); // a manager of another team: not above this person, so cannot be named
    await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${lead.employeeId}'`); // manager is the reviewer's own manager
    const p = await staff(lead);
    const id = await submit(p, await day());
    const s = await steps(id);
    await db.seed(`update profiles set account_status = 'active' where id in ('${lead.userId}', '${plain.userId}', '${p.userId}', '${elsewhere.userId}')`);

    // while the reviewer can act, nobody may move the request away from them
    expect((await failure(reassign(hr, s[0]!.id, manager)))?.message).toMatch(/who can still decide it/);

    await setActive(lead, false);
    expect((await failure(decide(lead, s[0]!.id)))?.message).toMatch(/not active/);
    expect(await status(id)).toBe("submitted");
    expect(await deductions(id)).toBe(0);
    // nobody else can simply pick it up
    expect(await failure(decide(hr, s[0]!.id))).not.toBeNull();
    expect(await failure(decide(countryCeo, s[0]!.id))).not.toBeNull();
    // the requester and HR are told it waits for a reviewer, and who arranges that
    expect((await waitingState(p, id)).step).toMatchObject({ state: "needs_reassignment", reason: "The reviewer's account is not active.", who_arranges: "An HR Admin of the company can name a reviewer." });
    const queue = await db.asUser(hr.userId, async (q) => (await q("select hr_leave_requests_waiting_on_hr() as v")).rows[0].v as Row[]);
    const item = queue.find((x) => x.request_id === id)!;
    expect(item.step).toMatchObject({ state: "needs_reassignment", approval_id: s[0]!.id });
    const candidateIds = (item.reviewer_candidates as Row[]).map((c) => c.employee_id);
    expect(candidateIds).toContain(manager.employeeId);
    expect(candidateIds).not.toContain(p.employeeId);
    expect(candidateIds).not.toContain(hr.employeeId);
    expect(candidateIds).not.toContain(lead.employeeId);
    expect(candidateIds).not.toContain(plain.employeeId);
    expect(candidateIds).not.toContain(elsewhere.employeeId);
    expect(candidateIds).toContain(countryCeo.employeeId);
    // another company's HR sees nothing of it
    expect(await db.asUser(otherHr.userId, async (q) => (await q("select hr_leave_requests_waiting_on_hr() as v")).rows[0].v as Row[])).toEqual([]);

    // refusals change nothing: the requester, another company's HR, a manager, HR naming themselves, the requester, a person with no role, the inactive reviewer, no reason
    const before = await snapshot();
    expect((await failure(reassign(p, s[0]!.id, manager)))?.code).toBe("42501");
    expect((await failure(reassign(otherHr, s[0]!.id, manager)))?.code).toBe("42501");
    expect((await failure(reassign(manager, s[0]!.id, manager)))?.code).toBe("42501");
    expect((await failure(reassign(hr, s[0]!.id, hr)))?.message).toMatch(/cannot name yourself/);
    expect((await failure(reassign(hr, s[0]!.id, p)))?.message).toMatch(/cannot review it/);
    expect((await failure(reassign(hr, s[0]!.id, plain)))?.message).toMatch(/above this person in the reporting line/);
    expect((await failure(reassign(hr, s[0]!.id, elsewhere)))?.message).toMatch(/above this person in the reporting line/);
    expect((await failure(reassign(hr, s[0]!.id, lead)))?.message).toMatch(/above this person in the reporting line/);
    expect((await failure(reassign(hr, s[0]!.id, manager, " ")))?.message).toMatch(/Enter why a reviewer is being named/);
    expect(await snapshot()).toBe(before);

    const out = await reassign(hr, s[0]!.id, manager);
    expect(out).toMatchObject({ replayed: false, leave_request_id: id });
    expect(await stepRow(id)).toMatchObject({ approver_id: manager.userId, decision: "pending", needs: false });
    expect(await history(id)).toMatchObject([{ kind: "hr_reassignment", from_approver_id: lead.userId, to_approver_id: manager.userId, actor_id: hr.userId, reason: "Fictional reason: the reviewer cannot act" }]);
    // a repeat changes nothing more
    const again = await snapshot();
    expect(await reassign(hr, s[0]!.id, manager)).toMatchObject({ replayed: true });
    expect(await snapshot()).toBe(again);
    // the step's own audit trail carries the change (the audit trigger on approvals)
    expect((await read(`select count(*)::int as n from audit_log where table_name = 'approvals' and record_id = '${s[0]!.id}'`))[0]!.n).toBeGreaterThanOrEqual(2);
    // the named person could already read this person's leave (they are above them in the reporting line): naming opened no record
    expect(await db.asUser(manager.userId, async (q) => (await q("select id from leave_requests where id = $1", [id])).rows)).toHaveLength(1);
    // naming gives that one decision and nothing else: no role was granted, and HR still cannot decide
    expect((await read(`select count(*)::int as n from user_roles where user_id = '${manager.userId}'`))[0]!.n).toBe(1);
    expect(await failure(decide(hr, s[0]!.id))).not.toBeNull();
    await setActive(lead, true);
    expect((await failure(decide(lead, s[0]!.id)))?.message).toMatch(/Only the assigned approver/);
    await decide(manager, s[0]!.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    // a decided step cannot be moved
    expect((await failure(reassign(hr, s[0]!.id, countryCeo)))?.message).toMatch(/no longer waiting/);
  });

  it("CORRECTED (Q13): an HR Admin cannot name the reviewer of their own request; another HR Admin of the company does", async () => {
    const id = await submit(hr, await day());
    const st = await stepRow(id);
    expect(st.approver_id).toBe(countryCeo.userId);
    await setActive(countryCeo, false);
    try {
      const before = await snapshot();
      expect((await failure(reassign(hr, st.id, countryCto)))?.message).toMatch(/cannot name the reviewer of your own leave request/);
      expect(await snapshot()).toBe(before);
      // their own request is not in their HR list either
      expect((await db.asUser(hr.userId, async (q) => (await q("select hr_leave_requests_waiting_on_hr() as v")).rows[0].v as Row[])).some((x) => x.request_id === id)).toBe(false);
      await reassign(hr2, st.id, countryCto);
      expect(await stepRow(id)).toMatchObject({ approver_id: countryCto.userId, needs: false });
    } finally {
      await setActive(countryCeo, true);
    }
    await asCommit(hr, "select cancel_leave_request($1)", [id]);
  });

  it("two identical namings at the same instant record one move", async () => {
    const lead = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const p = await staff(lead);
    const id = await submit(p, await day());
    const st = await stepRow(id);
    await setActive(lead, false);
    const results = await Promise.allSettled([reassign(hr, st.id, countryCeo), reassign(hr, st.id, countryCeo)]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await history(id)).toHaveLength(1);
    expect(await stepRow(id)).toMatchObject({ approver_id: countryCeo.userId });
  });

  it("CORRECTED (Q13 / QA note): after a change of manager the waiting request moves to the new manager in the same change; the former manager can no longer decide it and history is kept", async () => {
    const former = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const next = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    await db.seed(`update profiles set account_status = 'active' where id in ('${former.userId}', '${next.userId}')`);
    const p = await staff(former);
    const id = await submit(p, await day());
    const s = await steps(id);
    // the change is made by HR in People & Access (a signed-in session), so the history names them
    await asCommit(hr, "update employees set manager_id = $1 where id = $2", [next.employeeId, p.employeeId]);
    expect(await stepRow(id)).toMatchObject({ id: s[0]!.id, approver_id: next.userId, decision: "pending", needs: false });
    expect(await history(id)).toMatchObject([{ kind: "manager_change", from_approver_id: former.userId, to_approver_id: next.userId, actor_id: hr.userId }]);
    expect((await failure(decide(former, s[0]!.id)))?.message).toMatch(/Only the assigned approver/);
    expect(await status(id)).toBe("submitted");
    expect(await deductions(id)).toBe(0);
    await decide(next, s[0]!.id);
    expect(await status(id)).toBe("approved");
    expect((await steps(id))[0]).toMatchObject({ approver_id: next.userId, decision: "approved" });
    expect(await deductions(id)).toBe(1); // the posting is still single
    // a later change of manager does not touch the decided step
    await db.seed(`update employees set manager_id = '${former.employeeId}' where id = '${p.employeeId}'`);
    expect((await steps(id))[0]).toMatchObject({ approver_id: next.userId, decision: "approved" });
    expect(await history(id)).toHaveLength(1);
  });

  it("a change of manager to nobody, or to a person who cannot act, leaves the request with no reviewer and marked for HR; a step can never be moved to the requester", async () => {
    const former = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const inactive = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    await db.seed(`update profiles set account_status = 'active' where id = '${former.userId}'`);
    await setActive(inactive, false);
    const p = await staff(former);
    const q = await staff(former);
    const idP = await submit(p, await day());
    const idQ = await submit(q, await day());
    await db.seed(`update employees set manager_id = null where id = '${p.employeeId}'`);
    await db.seed(`update employees set manager_id = '${inactive.employeeId}' where id = '${q.employeeId}'`);
    const sp = await stepRow(idP);
    const sq = await stepRow(idQ);
    expect(sp).toMatchObject({ approver_id: null, decision: "pending", needs: true });
    expect(sp.reassignment_reason).toMatch(/manager was removed/);
    expect(sq).toMatchObject({ approver_id: null, decision: "pending", needs: true });
    expect(sq.reassignment_reason).toMatch(/no active account/);
    expect(await history(idP)).toMatchObject([{ kind: "needs_reassignment", from_approver_id: former.userId, to_approver_id: null }]);
    // the former manager is no longer the manager and can no longer decide either request
    expect(await failure(decide(former, sp.id))).not.toBeNull();
    expect(await failure(decide(former, sq.id))).not.toBeNull();
    expect(await status(idP)).toBe("submitted");
    // whichever path writes it, the step is never handed to the requester
    expect((await failure(db.seed(`update approvals set approver_id = '${p.userId}' where id = '${sp.id}'`)))?.message).toMatch(/cannot be given to the person who sent it/);
    // HR names a reviewer; a person HR named stays even if the manager changes again
    await reassign(hr, sp.id, countryCto);
    await db.seed(`update employees set manager_id = '${countryCeo.employeeId}' where id = '${p.employeeId}'`);
    expect(await stepRow(idP)).toMatchObject({ approver_id: countryCto.userId, needs: false });
    await decide(countryCto, sp.id);
    expect(await status(idP)).toBe("approved");
    await asCommit(q, "select cancel_leave_request($1)", [idQ]);
  });

  it("a step that was not with the former manager because they were the manager is left alone by a change of manager", async () => {
    // no manager on record: the request went to an executive through the fallback
    const p = await staff(null);
    const id = await submit(p, await day());
    const first = await stepRow(id);
    await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${p.employeeId}'`);
    expect(await stepRow(id)).toMatchObject({ approver_id: first.approver_id, needs: false });
    expect(await history(id)).toHaveLength(0);
    await asCommit(p, "select cancel_leave_request($1)", [id]);
  });

  it("forward recovery (the row 95 switch off): the earlier routing answers again, and HR can still name a reviewer for a step that is stuck", async () => {
    await rulesOn(false);
    try {
      const id = await submit(countryCto, await day());
      expect(await status(id)).toBe("approved"); // processed at once, as before the correction
      const former = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
      await db.seed(`update profiles set account_status = 'active' where id = '${former.userId}'`);
      const p = await staff(former);
      const waiting = await submit(p, await day());
      await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${p.employeeId}'`);
      const st = await stepRow(waiting);
      expect(st).toMatchObject({ approver_id: former.userId, needs: false }); // nothing moved
      // the step is with someone who is no longer the manager: HR may name a reviewer
      expect((await waitingState(hr, waiting)).step).toMatchObject({ state: "needs_reassignment", reason: "The reviewer is no longer this person's manager." });
      await reassign(hr, st.id, manager);
      expect(await stepRow(waiting)).toMatchObject({ approver_id: manager.userId });
      await asCommit(p, "select cancel_leave_request($1)", [waiting]);
    } finally {
      await rulesOn(true);
    }
  });

  // ROUND 2 CORRECTED. OLD expectation: with no manager and no executive for the company the request was refused ("No approver could be
  // resolved") and nothing was stored. NEW: the one request is kept with nobody assigned and says what is missing; nobody can decide it; it
  // can be named a reviewer as soon as an eligible person exists. RULE: Q13 ("A missing, inactive or circular route goes to an authorised
  // alternate or HR for reassignment") and the owner brief ("If none exists, show who can arrange reassignment ... Keep the original request").
  it("ROUND 2 CORRECTED (Q13): a missing route (no manager, and no executive for the company) keeps the one request with nobody assigned and says what is missing; nothing is posted", async () => {
    // a company with no executive of its own: the two global executives are the only fallback, so remove them for this case only
    const p = await staff(null, COMPANY_SA, "SA");
    await db.seed(`
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${randomUUID()}', 'SA', 'leave_rules', 221, '2026-06-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${hr.userId}', '${globalCeo.userId}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method)
        select id, 'annual', 'Annual Leave', 'monthly_accrual' from policy_versions where policy_type = 'leave_rules' and version_no = 221 and country_code = 'SA';`);
    const { id, st, mine } = await withoutGlobals(async () => {
      const id = await submit(p, await day());
      const st = await stepRow(id);
      for (const who of [p, hr, countryCeo]) expect(await failure(decide(who, st.id))).not.toBeNull();
      return { id, st, mine: await waitingState(p, id) };
    });
    expect(await requestCount(p)).toBe(1);
    expect(await status(id)).toBe("submitted");
    expect(st).toMatchObject({ approver_id: null, decision: "pending", needs: true });
    expect(st.reassignment_reason).toBe("No manager is recorded for this person, and no CEO or CTO of the company is available to decide it. An HR Admin of the company can name a reviewer.");
    expect(mine.step).toMatchObject({ state: "needs_reassignment", owner: "hr", can_be_named: false });
    expect(mine.step.next_action).toMatch(/Nobody can be named yet: there is no active CEO or CTO for the company and nobody above this person in the reporting line\. The request is kept with HR/);
    expect(await history(id)).toMatchObject([{ kind: "needs_reassignment", to_approver_id: null, actor_id: p.userId }]);
    expect(await deductions(id)).toBe(0);
    // with an executive for all companies active again, a reviewer can be named (the step itself is still with nobody until HR does)
    expect((await waitingState(p, id)).step).toMatchObject({ owner: "hr", can_be_named: true });
    expect((await stepRow(id)).approver_id).toBeNull();
    await asCommit(p, "select cancel_leave_request($1)", [id]);
  });

  it("PASS: staff with no manager fall back to an executive of the company, never to themselves", async () => {
    const p = await staff(null);
    const id = await submit(p, await day());
    const s = await steps(id);
    expect(s[0]!.decision).toBe("pending");
    expect([countryCeo.userId, globalCeo.userId, globalCto.userId]).toContain(s[0]!.approver_id);
    expect(s[0]!.approver_id).not.toBe(p.userId);
  });

  // ROUND 2 CORRECTED. OLD expectation: a route that resolves to the requester was refused when the request was sent ("... is you") and
  // nothing was stored; in practice the case returned early without asserting anything, because a person can no longer be recorded as their
  // own manager. NEW: the conflict is set up for real (an older self-reporting line, as data from before the guard), and the one request is
  // kept with nobody assigned; the requester cannot decide it; the person HR names does. RULE: Q13 ("A missing, inactive or circular route
  // goes to an authorised alternate or HR for reassignment").
  it("ROUND 2 CORRECTED (Q13): a conflict (the route leads back to the requester) keeps the one request with nobody assigned; the requester never decides it; the person HR names does", async () => {
    const p = await staff(null);
    expect((await failure(db.seed(`update employees set manager_id = id where id = '${p.employeeId}'`)))?.message).toBeDefined(); // today the database refuses a self-reporting line
    await rulesOn(false); // as older data: a self-reporting line recorded before the guard
    try { await db.seed(`update employees set manager_id = id where id = '${p.employeeId}'`); } finally { await rulesOn(true); }
    expect((await read(`select manager_id = id as self from employees where id = '${p.employeeId}'`))[0]!.self).toBe(true);
    const id = await submit(p, await day());
    expect(await requestCount(p)).toBe(1);
    const st = await stepRow(id);
    expect(st).toMatchObject({ approver_id: null, decision: "pending", needs: true });
    expect(st.reassignment_reason).toBe("The approval route leads back to the person who sent the request, who cannot decide it. An HR Admin of the company can name a reviewer.");
    expect(await history(id)).toMatchObject([{ kind: "needs_reassignment", to_approver_id: null, actor_id: p.userId }]);
    expect(await failure(decide(p, st.id))).not.toBeNull();
    expect((await failure(reassign(hr, st.id, p)))?.message).toMatch(/cannot review it/);
    expect(await status(id)).toBe("submitted");
    await reassign(hr, st.id, countryCeo);
    await decide(countryCeo, st.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
    // the older self-reporting line is corrected again (the row 95 verification reports one as a failure, as it should)
    await db.seed(`update employees set manager_id = null where id = '${p.employeeId}'`);
  });

  it("PASS: the requester never decides their own request, even when they are the assigned approver's peer or hold HR Admin", async () => {
    const p = await newPerson(COMPANY_AE, "AE", ["hr_admin", "line_manager"]);
    await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${p.employeeId}'`);
    const id = await submit(p, await day());
    const s = await steps(id);
    expect(await failure(decide(p, s[0]!.id))).not.toBeNull();
    expect(await status(id)).toBe("submitted"); // a one-step request waits as "submitted"
  });

  it("PASS: an executive of another company cannot decide the request", async () => {
    const outsider = await newPerson(COMPANY_OTHER, "AE", ["ceo"]);
    const p = await staff(manager);
    const id = await submit(p, await day());
    const s = await steps(id);
    expect(await failure(decide(outsider, s[0]!.id))).not.toBeNull();
    expect(await status(id)).toBe("submitted"); // a one-step request waits as "submitted"
    expect(await deductions(id)).toBe(0);
  });
});

describe("Q01: advance Annual Leave needs HR's agreement as well as the manager's", () => {
  it("the manager cannot give final approval until an HR Admin of the company agrees; then one approval posts once", async () => {
    const p = await staff(manager);
    await confirmedAnnual(p, 0);
    const id = await submitAdvance(p, await day());
    const st = await stepRow(id);
    expect(await agreement(id)).toMatchObject({ status: "requested", decided_by: null, days: 1 });
    // everyone who handles the request is told what it waits for
    for (const who of [p, manager, hr]) expect((await waitingState(who, id)).advance).toMatchObject({ status: "requested", days: 1 });
    expect((await db.asUser(hr.userId, async (q) => (await q("select hr_leave_requests_waiting_on_hr() as v")).rows[0].v as Row[])).some((x) => x.request_id === id && x.advance.status === "requested")).toBe(true);

    const before = await snapshot();
    const early = await failure(decide(manager, st.id));
    expect(early?.message).toMatch(/An HR Admin of the employee's company must agree to the advance before the request can be approved/);
    expect(await snapshot()).toBe(before);
    // refusals: the requester, the manager, another company's HR, a decline with no reason
    expect((await failure(decideAdvance(p, id, "agreed")))?.code).toBe("42501");
    expect((await failure(decideAdvance(manager, id, "agreed")))?.code).toBe("42501");
    expect((await failure(decideAdvance(otherHr, id, "agreed")))?.code).toBe("42501");
    expect((await failure(decideAdvance(hr, id, "declined", " ")))?.message).toMatch(/Give a reason for declining/);
    expect(await snapshot()).toBe(before);

    expect(await decideAdvance(hr, id, "agreed", "Fictional note")).toMatchObject({ status: "agreed", replayed: false });
    expect(await agreement(id)).toMatchObject({ status: "agreed", decided_by: hr.userId });
    // a repeat changes nothing; a different answer afterwards is refused
    const agreed = await snapshot();
    expect(await decideAdvance(hr, id, "agreed", "Fictional note")).toMatchObject({ replayed: true });
    expect((await failure(decideAdvance(hr2, id, "declined", "Fictional reason")))?.message).toMatch(/already been decided/);
    expect(await snapshot()).toBe(agreed);
    // HR's agreement is not the approval: the request still waits for its reviewer
    expect(await status(id)).toBe("submitted");
    await decide(manager, st.id);
    expect(await status(id)).toBe("approved");
    expect(await deductions(id)).toBe(1);
  });

  it("an HR Admin cannot agree to the advance on their own request; a declined advance cannot be approved, only rejected or cancelled", async () => {
    await confirmedAnnual(hr, 0);
    const own = await submitAdvance(hr, await day());
    expect((await failure(decideAdvance(hr, own, "agreed")))?.message).toMatch(/cannot decide the advance on your own leave request/);
    expect(await agreement(own)).toMatchObject({ status: "requested" });
    await decideAdvance(hr2, own, "declined", "Fictional reason: not this quarter");
    const st = await stepRow(own);
    const before = await snapshot();
    expect((await failure(decide(countryCeo, st.id)))?.message).toMatch(/HR did not agree to the 1 day\(s\) of advance Annual Leave/);
    expect(await snapshot()).toBe(before);
    expect((await waitingState(hr, own)).advance).toMatchObject({ status: "declined", decision_note: "Fictional reason: not this quarter" });
    await decide(countryCeo, st.id, "rejected");
    expect(await status(own)).toBe("rejected");
  });

  it("two HR Admins deciding at the same instant record one decision; a request with no advance needs no agreement", async () => {
    const p = await staff(manager);
    await confirmedAnnual(p, 0);
    const id = await submitAdvance(p, await day());
    const results = await Promise.allSettled([decideAdvance(hr, id, "agreed"), decideAdvance(hr2, id, "agreed")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await read(`select count(*)::int as n from leave_advance_agreements where leave_request_id = '${id}' and status = 'agreed'`))[0]!.n).toBe(1);
    await asCommit(p, "select cancel_leave_request($1)", [id]);
    // an ordinary request (balance within reach) has no agreement row and is approved by the manager alone
    const q = await staff(manager);
    await confirmedAnnual(q, 5);
    const plain = await submit(q, await day());
    expect(await agreement(plain)).toBeUndefined();
    expect((await failure(decideAdvance(hr, plain, "agreed")))?.message).toMatch(/asks for no advance leave/);
    await decide(manager, (await stepRow(plain)).id);
    expect(await status(plain)).toBe("approved");
  });

  it("the owner can switch the agreement rule off by moving forward; the manager then approves alone, and switching it on restores it", async () => {
    const p = await staff(manager);
    await confirmedAnnual(p, 0);
    const id = await submitAdvance(p, await day());
    await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('leave_advance_hr_agreement', false, 'test: switched off') on conflict (key) do update set enabled = false, updated_at = now()`);
    try {
      await decide(manager, (await stepRow(id)).id);
      expect(await status(id)).toBe("approved");
    } finally {
      // back to the installed state: no stored row (a missing row means ON), so the part B pack still counts exactly its own four
      await db.seed(`delete from hr_integrity_switches where key = 'leave_advance_hr_agreement'`);
    }
    const second = await submitAdvance(p, await day());
    expect((await failure(decide(manager, (await stepRow(second)).id)))?.message).toMatch(/must agree to the advance/);
  });
});

describe("owner files stay repeatable", () => {
  it("both corrected migrations can be run a second time and change nothing that is waiting", async () => {
    const before = await snapshot();
    for (const f of ["20270126000600_hr_leave_ledger_integrity.sql", "20270126000700_hr_personal_adjustments_scoped_approvals.sql"]) {
      await db.seed(readFileSync(path.join(__dirname, "..", "..", "..", "supabase", "migrations", f), "utf8"));
    }
    expect(await snapshot()).toBe(before);
  });

  it("ROUND 2: every route records how the reviewer was given, and a later step of the workflow is checked again at its decision too", async () => {
    const basis = async (id: string) => (await read(`select step_order, reviewer_basis from approvals where entity_type = 'leave_request' and entity_id = '${id}' order by step_order`)).map((r) => r.reviewer_basis);
    const p = await staff(manager);
    const ordinary = await submit(p, await day());
    expect(await basis(ordinary)).toEqual(["route:direct_manager"]);
    const exec = await submit(countryCeo, await day());
    expect(await basis(exec)).toEqual(["route:global_executive"]);
    const own = await submit(globalCeo, await day());
    expect(await basis(own)).toEqual(["self:global_executive"]);
    for (const [who, id] of [[p, ordinary], [countryCeo, exec]] as const) await asCommit(who, "select cancel_leave_request($1)", [id]);

    // a two-step workflow for this case only: the manager, then HR
    const wf = (await read(`select id from approval_workflows where company_id = '${COMPANY_AE}' and entity_type = 'leave_request' and is_active order by created_at limit 1`))[0]!.id as string;
    await db.seed(`insert into approval_workflow_steps (workflow_id, step_order, approver_type) values ('${wf}', 2, 'role:hr_admin')`);
    try {
      const q = await staff(manager);
      const id = await submit(q, await day());
      await decide(manager, (await stepRow(id)).id);
      const second = await stepRow(id);
      expect(await basis(id)).toEqual(["route:direct_manager", "route:role:hr_admin"]);
      const holder = [hr, hr2].find((h) => h.userId === second.approver_id)!;
      expect(holder).toBeDefined();
      // the HR Admin loses the role while the second step waits: refused at the decision, nothing written
      await db.seed(`update user_roles set revoked_at = '2000-01-01' where user_id = '${holder.userId}' and role = 'hr_admin' and revoked_at is null`);
      try {
        const before = await snapshot();
        expect((await failure(decide(holder, second.id)))?.message).toMatch(/can no longer be decided by its present reviewer\. The reviewer no longer holds the role this step needs\./);
        expect(await snapshot()).toBe(before);
        expect(await status(id)).toBe("pending_approval");
        expect(await deductions(id)).toBe(0);
      } finally {
        await db.seed(`update user_roles set revoked_at = null where user_id = '${holder.userId}' and role = 'hr_admin' and revoked_at = '2000-01-01'`);
      }
      await decide(holder, second.id);
      expect(await status(id)).toBe("approved");
      expect(await deductions(id)).toBe(1);
    } finally {
      await db.seed(`delete from approval_workflow_steps where workflow_id = '${wf}' and step_order = 2`);
    }
  });

  it("ROUND 2: leave steps already waiting when the file is first installed are stamped once and checked the same way; a step the database owner writes directly has no record and keeps only the checks that need none", async () => {
    const former = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    await db.seed(`update profiles set account_status = 'active' where id = '${former.userId}'`);
    const p = await staff(former);
    await rulesOn(false); // as before the install: a change of manager moves nothing
    let id: string;
    try {
      id = await submit(p, await day());
      await db.seed(`update employees set manager_id = '${manager.employeeId}' where id = '${p.employeeId}'`);
    } finally {
      await rulesOn(true);
    }
    const st = await stepRow(id);
    expect(st.approver_id).toBe(former.userId);
    // the state before the first install: the column is not there yet
    await db.seed(`alter table approvals drop column reviewer_basis`);
    await db.seed(readFileSync(path.join(__dirname, "..", "..", "..", "supabase", "migrations", "20270126000700_hr_personal_adjustments_scoped_approvals.sql"), "utf8"));
    expect((await read(`select reviewer_basis from approvals where id = '${st.id}'`))[0]!.reviewer_basis).toBe("route:direct_manager");
    expect((await read(`select count(*)::int as n from approvals where decision <> 'pending' and reviewer_basis is not null`))[0]!.n).toBe(0); // decided steps are left alone
    const before = await snapshot();
    expect((await failure(decide(former, st.id)))?.message).toMatch(/The reviewer is no longer this person's manager\./);
    expect(await snapshot()).toBe(before);
    await reassign(hr, st.id, manager);
    await decide(manager, st.id);
    expect(await status(id)).toBe("approved");

    // written directly by the database owner (no signed-in person can insert a step): no record of how the reviewer was given
    const q = await staff(manager);
    const d = await day();
    const rid = randomUUID();
    const wf = (await read(`select id from approval_workflows where company_id = '${COMPANY_AE}' and entity_type = 'leave_request' and is_active order by created_at limit 1`))[0]!.id as string;
    await db.seed(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${rid}', '${q.employeeId}', 'annual', '${d}', '${d}', 1, 'submitted')`);
    expect((await failure(asCommit(hr, `insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id) values ('leave_request', '${rid}', '${wf}', 1, '${hr.userId}') returning id`)))).not.toBeNull(); // a signed-in person cannot
    const direct = (await read(`insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id) values ('leave_request', '${rid}', '${wf}', 1, '${hr2.userId}') returning id, reviewer_basis`))[0]!;
    expect(direct.reviewer_basis).toBeNull();
    await setActive(hr2, false);
    try {
      expect(await failure(decide(hr2, direct.id))).not.toBeNull(); // an inactive account is refused whatever the record
    } finally {
      await setActive(hr2, true);
    }
    expect((await failure(db.seed(`update approvals set approver_id = '${q.userId}' where id = '${direct.id}'`)))?.message).toMatch(/cannot be given to the person who sent it/);
    // and for an executive's own leave even the database owner cannot write a step for anyone but an all-companies CEO or CTO
    const xid = randomUUID();
    const xd = await day();
    await db.seed(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${xid}', '${countryCeo.employeeId}', 'annual', '${xd}', '${xd}', 1, 'submitted')`);
    expect((await failure(db.seed(`insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id) values ('leave_request', '${xid}', '${wf}', 1, '${countryCto.userId}')`)))?.message).toMatch(/can only be given to a different, active CEO or CTO for all companies/);
    expect((await failure(db.seed(`insert into approvals (entity_type, entity_id, workflow_id, step_order, approver_id) values ('leave_request', '${xid}', '${wf}', 1, '${countryCeo.userId}')`)))?.message).toMatch(/Only a CEO or CTO for all companies has their own leave processed without a reviewer/);
    await db.seed(`update leave_requests set status = 'cancelled' where id in ('${rid}', '${xid}'); update approvals set decision = 'cancelled' where id = '${direct.id}'`);
  });

  it("ROUND 2: the row 95 verification passes its round 2 rows, the preflight reads, and R0A's own verification still reads CORRECTED with every check OK", async () => {
    const manual = (f: string) => readFileSync(path.join(__dirname, "..", "..", "..", "supabase", "manual-sql", f), "utf8");
    const before = await snapshot();
    const ver = await read(manual("hrb1_r95_20_verify_readonly.sql"));
    expect(ver.filter((r) => /^19[abc] /.test(r.check_name)).map((r) => r.result)).toEqual(["PASS", "PASS", "PASS"]);
    expect(ver.filter((r) => r.result !== "PASS")).toEqual([]);
    const pre = await read(manual("hrb1_r95_00_preflight_readonly.sql"));
    // Rows 18 and 19: numbered 31 and 32 by the route worker; renumbered at integration because the pay worker's rows 30 to 34 use those numbers.
    expect(pre.filter((r) => r.row_no === 18 || r.row_no === 19).map((r) => r.kind)).toEqual(["review", "review"]);
    expect(new Set(pre.map((r) => r.row_no)).size).toBe(pre.length); // every preflight row has its own number
    const r0a = (await read(manual("r0a_20_verify_readonly.sql"))).filter((r) => r.kind === "check");
    expect(r0a).toHaveLength(8);
    expect(r0a.filter((r) => !String(r.result).startsWith("OK"))).toEqual([]);
    expect(r0a.some((r) => /CORRECTED/.test(String(r.result)))).toBe(true);
    expect(await snapshot()).toBe(before); // all three files only read
  });

  it("ROUND 2: a failure case. With the decision trigger disabled the verification says FAIL on row 19b, and PASS again once it is enabled", async () => {
    const manual = (f: string) => readFileSync(path.join(__dirname, "..", "..", "..", "supabase", "manual-sql", f), "utf8");
    await db.seed(`alter table approvals disable trigger approvals_leave_decision_eligibility`);
    try {
      const ver = await read(manual("hrb1_r95_20_verify_readonly.sql"));
      expect(ver.filter((r) => r.result !== "PASS").map((r) => String(r.check_name).slice(0, 3))).toEqual(["19b"]);
    } finally {
      await db.seed(`alter table approvals enable trigger approvals_leave_decision_eligibility`);
    }
    expect((await read(manual("hrb1_r95_20_verify_readonly.sql"))).filter((r) => r.result !== "PASS")).toEqual([]);
  });

  it("ROUND 2: forward recovery (the row 95 file) returns the earlier answers for a missing reviewer and for the decision, removes nothing, and switching on again restores the rules", async () => {
    const manual = (f: string) => readFileSync(path.join(__dirname, "..", "..", "..", "supabase", "manual-sql", f), "utf8");
    const lead = await newPerson(COMPANY_AE, "AE", ["line_manager"]);
    const p = await staff(lead);
    await setActive(lead, false);
    const kept = await submit(p, await day()); // kept while the rules are on
    const rowsBefore = (await read(`select (select count(*) from approval_reassignments)::int as h, (select count(*) from notifications where type = 'leave_executive_self_processed')::int as n`))[0]!;
    await db.seed(manual("hrb1_r95_90_forward_recovery.sql"));
    try {
      expect((await failure(submit(p, await day())))?.message).toMatch(/No approver could be resolved/); // as before the migration
      expect(await status(kept)).toBe("submitted"); // what was kept stays
      expect((await read(`select (select count(*) from approval_reassignments)::int as h, (select count(*) from notifications where type = 'leave_executive_self_processed')::int as n`))[0]).toEqual(rowsBefore);
      await reassign(hr, (await stepRow(kept)).id, countryCeo); // HR can still name a reviewer
    } finally {
      await rulesOn(true);
    }
    await decide(countryCeo, (await stepRow(kept)).id);
    expect(await status(kept)).toBe("approved");
    expect(await deductions(kept)).toBe(1);
  });
});
