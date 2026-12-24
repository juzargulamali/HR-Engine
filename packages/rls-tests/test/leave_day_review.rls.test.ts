import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";

// 20270123000300_leave_day_work_review.sql: HR review of work recorded on approved leave days. Fictional data only. Country AE (Asia/Dubai, UTC+4, Mon-Fri week, calendar-day deduction).
const id = () => randomUUID();
const POLICY = id();
const CO = { a: id(), b: id() };
const U = { hr: id(), hrB: id(), mgr: id(), anon: null as null };
const UID_EMP: Record<string, string> = {};
const EMP: Record<string, string> = {};
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const DENIED = /Only HR Admin may review work during approved leave\./;

describe("HR review of work during approved leave", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];

  async function employee(key: string, company = CO.a) {
    n += 1;
    UID_EMP[key] = id();
    EMP[key] = id();
    await admin(`insert into auth.users (id, email) values ('${UID_EMP[key]}', 'ldr${n}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date)
      values ('${EMP[key]}', '${UID_EMP[key]}', 'LDR${n}', '${company}', 'AE', 'Fictional', 'Person${n}', '2024-01-01');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${EMP[key]}', 'annual', '2026-01-01', 'accrual', 30, '${U.hr}')`);
    return EMP[key];
  }
  /** approved request with its approval-time deduction(s) as decide_leave_approval writes them (one aggregate row per source) */
  async function approvedRequest(key: string, o: { type?: string; start: string; end: string; total: number; hs?: boolean; he?: boolean; comp?: number }) {
    const emp = await employee(key);
    const rid = id();
    const type = o.type ?? "annual";
    await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, half_day_start, half_day_end, total_days, status, decided_at)
      values ('${rid}', '${emp}', '${type}', '${o.start}', '${o.end}', ${o.hs ?? false}, ${o.he ?? false}, ${o.total}, 'approved', '${o.start}T00:00:00Z')`);
    const comp = o.comp ?? 0;
    if (type === "recovery") {
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${emp}', '${o.start}', 'redeemed', ${-o.total}, 'leave_request', '${rid}', '${U.hr}')`);
    } else {
      if (comp > 0) await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${emp}', '${o.start}', 'redeemed', ${-comp}, 'leave_request', '${rid}', '${U.hr}')`);
      if (o.total - comp > 0)
        await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${emp}', '${type}', '${o.start}', 'deduction', ${-(o.total - comp)}, 'leave_request', '${rid}', '${U.hr}')`);
    }
    return { emp, rid };
  }
  /** a completed work session; times are UTC (Dubai = UTC+4) */
  async function work(emp: string, startUtc: string, endUtc: string | null, mode = "office", extra = "") {
    const s = id();
    await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status ${extra ? ", " + extra.split("=")[0] : ""}) values ('${s}', '${emp}', '${startUtc}', ${endUtc ? `'${endUtc}'` : "null"}, '${endUtc ? "closed" : "open"}' ${extra ? ", " + extra.split("=")[1] : ""});
      insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', '${mode}', '${startUtc}', ${endUtc ? `'${endUtc}'` : "null"})`);
    return s;
  }
  const get = (uid: string | null, rid: string, d: string) => db.asUser(uid, async (q) => (await q("select hr_get_leave_day_review($1, $2) as v", [rid, d])).rows[0].v as Row);
  // the evidence token the HR user loaded (hr_get_leave_day_review) is passed back; callers that cannot load it (denied users) pass "unavailable"
  const decide = async (uid: string | null, rid: string, d: string, dec: string, reason: string | null = "Fixture reason") => {
    let token = "unavailable";
    try { token = (await get(uid, rid, d)).evidence_token as string; } catch { /* denied or not found: the decision call reports it */ }
    // HR Batch 1 (20270126000600): a restoration needs the manager's confirmation first. These suites test HR's decision, so the fixture records the confirmation (whole day) as the owner.
    await db.seed(`insert into leave_day_work_confirmations (leave_request_id, local_date, employee_id, company_id, confirmed_days, note, confirmed_by) select lr.id, '${d}', lr.employee_id, e.company_id, 1, 'Fixture: the manager confirmed the work', '00000000-0000-0000-0000-0000000000aa' from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = '${rid}' on conflict do nothing`);
    return db.asUserCommit(uid, async (q) => (await q("select hr_decide_leave_day_review($1, $2, $3, $4, $5) as v", [rid, d, dec, reason, token])).rows[0].v as Row);
  };
  const balance = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id = '${emp}' and leave_type_code = 'annual'`))[0]!.v);
  const reversals = (rid: string) => admin(`select id, amount_days::float8 as amt, reversal_of_id, reference_type, reference_id, idempotency_key, entry_type, leave_type_code, txn_date from leave_ledger where entry_type = 'reversal' and employee_id = (select employee_id from leave_requests where id = '${rid}') order by created_at, id`);

  beforeAll(async () => {
    await db.setup();
    await admin(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'hr@example.invalid'), ('${U.hrB}', 'hrb@example.invalid'), ('${U.mgr}', 'mgr@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.mgr}', 'line_manager', '${CO.a}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${POLICY}', 'recovery', 'Recovery Leave', 'annual_grant');
      insert into public_holidays (country_code, holiday_date, name) values ('AE', '2026-03-11', 'Fictional holiday') on conflict do nothing`);
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("actionable annual full day: detail is read-only, then Keep writes the decision only", async () => {
    const { emp, rid } = await approvedRequest("keep", { start: "2026-03-02", end: "2026-03-04", total: 3 });
    await work(emp, "2026-03-03T05:00:00Z", "2026-03-03T09:00:00Z"); // 09:00-13:00 Dubai on 2026-03-03
    const before = await balance(emp);
    const v = await get(U.hr, rid, "2026-03-03");
    expect(v).toMatchObject({ eligibility: "actionable", review_only_reasons: [], original_charge: 1, recorded_minutes: 240, open_clock: false, decided: false, review: null, leave_type_code: "annual", restorable_days: 1 });
    expect(v.funding).toHaveLength(1);
    expect((await admin(`select count(*)::int as n from leave_day_reviews`))[0]!.n).toBe(0); // reading creates nothing
    expect(await balance(emp)).toBe(before);
    const r = await decide(U.hr, rid, "2026-03-03", "keep");
    expect(r).toMatchObject({ decision: "keep", restored_days: 0, ledger_entry_id: null, replayed: false, status: "decided" });
    expect(await balance(emp)).toBe(before);
    expect(await reversals(rid)).toHaveLength(0);
    const rev = (await admin(`select status, decision, reason, decided_by, evidence->>'recorded_minutes' as m from leave_day_reviews where leave_request_id = '${rid}'`))[0]!;
    expect(rev).toMatchObject({ status: "decided", decision: "keep", reason: "Fixture reason", decided_by: U.hr, m: "240" });
    const audit = await admin(`select action from audit_log where table_name = 'leave_day_reviews' and record_id = '${r.review_id}' order by occurred_at`);
    expect(audit.map((a) => a.action)).toEqual(["insert", "update"]);
  });

  it("restore half and restore one day post ONE linked reversal each, balance +0.5 / +1, expiry untouched", async () => {
    const a = await approvedRequest("half", { start: "2026-03-02", end: "2026-03-04", total: 3 });
    await work(a.emp, "2026-03-03T05:00:00Z", "2026-03-03T09:00:00Z");
    const b = await approvedRequest("one", { start: "2026-03-02", end: "2026-03-04", total: 3 });
    await work(b.emp, "2026-03-03T05:00:00Z", "2026-03-03T09:00:00Z");
    const compBefore = Number((await admin(`select count(*)::int as n from comp_day_ledger`))[0]!.n);
    const ba = await balance(a.emp);
    const bb = await balance(b.emp);
    const ra = await decide(U.hr, a.rid, "2026-03-03", "restore_half", "Worked half a day");
    const rb = await decide(U.hr, b.rid, "2026-03-03", "restore_one", "Worked a full day");
    expect(await balance(a.emp)).toBe(ba + 0.5);
    expect(await balance(b.emp)).toBe(bb + 1);
    const rows = await reversals(a.rid);
    const ded = (await admin(`select id from leave_ledger where reference_id = '${a.rid}' and entry_type = 'deduction'`))[0]!.id;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amt: 0.5, reversal_of_id: ded, reference_type: "leave_day_review", reference_id: ra.review_id, idempotency_key: `leave_day_restore:${ra.review_id}`, entry_type: "reversal", leave_type_code: "annual" });
    expect(ra.ledger_entry_id).toBe(rows[0]!.id);
    expect((await reversals(b.rid))[0]).toMatchObject({ amt: 1, reference_id: rb.review_id });
    expect(Number((await admin(`select count(*)::int as n from comp_day_ledger`))[0]!.n)).toBe(compBefore); // never comp_day_ledger
    expect((await admin(`select count(*)::int as n from leave_ledger where employee_id = '${a.emp}' and entry_type in ('opening_balance'::text::leave_ledger_entry_type) `).catch(() => [{ n: 0 }]))[0]!.n).toBe(0);
    // the original deduction and request are untouched
    expect(Number((await admin(`select amount_days::float8 as v from leave_ledger where id = '${ded}'`))[0]!.v)).toBe(-3);
    expect((await admin(`select status, total_days::float8 as t from leave_requests where id = '${a.rid}'`))[0]).toMatchObject({ status: "approved", t: 3 });
  });

  it("replay: the same decision twice yields ONE ledger row; a different decision is refused", async () => {
    const { emp, rid } = await approvedRequest("replay", { start: "2026-03-02", end: "2026-03-04", total: 3 });
    await work(emp, "2026-03-03T05:00:00Z", "2026-03-03T09:00:00Z");
    const first = await decide(U.hr, rid, "2026-03-03", "restore_half");
    const again = await decide(U.hr, rid, "2026-03-03", "restore_half", "Different wording");
    expect(again).toMatchObject({ review_id: first.review_id, ledger_entry_id: first.ledger_entry_id, restored_days: 0.5, replayed: true, reason: "Fixture reason" });
    expect(await reversals(rid)).toHaveLength(1);
    await expect(decide(U.hr, rid, "2026-03-03", "restore_one")).rejects.toThrow(/This day has already been reviewed \(decision: restore_half\)\. A decision cannot be changed\./);
    await expect(decide(U.hr, rid, "2026-03-03", "keep")).rejects.toThrow(/already been reviewed/);
    expect(await reversals(rid)).toHaveLength(1);
    expect((await admin(`select count(*)::int as n from leave_day_reviews where leave_request_id = '${rid}'`))[0]!.n).toBe(1);
  });

  it("cap: several dates restore up to the deduction and no further; the DB guard refuses an over-restoration even by direct insert", async () => {
    const { emp, rid } = await approvedRequest("cap", { start: "2026-03-02", end: "2026-03-03", total: 2 });
    await work(emp, "2026-03-02T05:00:00Z", "2026-03-02T09:00:00Z");
    await work(emp, "2026-03-03T05:00:00Z", "2026-03-03T09:00:00Z");
    await decide(U.hr, rid, "2026-03-02", "restore_one");
    const second = await decide(U.hr, rid, "2026-03-03", "restore_one");
    expect(second.restored_days).toBe(1);
    const ded = (await admin(`select id from leave_ledger where reference_id = '${rid}' and entry_type = 'deduction'`))[0]!.id;
    await expect(admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by)
      values ('${emp}', 'annual', current_date, 'reversal', 0.5, 'leave_day_review', '${id()}', '${ded}', '${U.hr}')`)).rejects.toThrow(/cannot exceed the deduction itself/);
    // half then more on one request: a 1-day request already restored by half cannot restore a whole day on another review
    const h = await approvedRequest("cap2", { start: "2026-03-09", end: "2026-03-09", total: 1 });
    await work(h.emp, "2026-03-09T05:00:00Z", "2026-03-09T09:00:00Z");
    await decide(U.hr, h.rid, "2026-03-09", "restore_half");
    const dedH = (await admin(`select id from leave_ledger where reference_id = '${h.rid}' and entry_type = 'deduction'`))[0]!.id;
    await expect(admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by)
      values ('${h.emp}', 'annual', current_date, 'reversal', 1, 'leave_day_review', '${id()}', '${dedH}', '${U.hr}')`)).rejects.toThrow(/cannot exceed the deduction itself/);
    await expect(admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by)
      values ('${h.emp}', 'annual', current_date, 'reversal', 0.5, 'leave_day_review', '${id()}', '${dedH}', '${U.hr}')`)).resolves.toBeDefined(); // exactly the remainder is allowed
  });

  it("review-only: Recovery Leave, mixed funding, comp funding, holiday, half day, previously adjusted, open clock, overlap, travel", async () => {
    const reasons = async (rid: string, d: string) => (await get(U.hr, rid, d)).review_only_reasons as string[];
    const ctx = async (key: string, o: Parameters<typeof approvedRequest>[1]) => { const r = await approvedRequest(key, o); await work(r.emp, `${o.start}T05:00:00Z`, `${o.start}T09:00:00Z`); return r; };

    const rec = await ctx("rec", { type: "recovery", start: "2026-03-02", end: "2026-03-02", total: 1 });
    expect(await reasons(rec.rid, "2026-03-02")).toContain("recovery_leave_review_only");
    await expect(decide(U.hr, rec.rid, "2026-03-02", "restore_one")).rejects.toThrow(/can only be reviewed, not changed: .*recovery_leave_review_only/);

    const mixed = await ctx("mixed", { start: "2026-03-02", end: "2026-03-03", total: 2, comp: 1 });
    expect(await reasons(mixed.rid, "2026-03-02")).toContain("mixed_funding");
    await expect(decide(U.hr, mixed.rid, "2026-03-02", "restore_half")).rejects.toThrow(/mixed_funding/);

    const hol = await approvedRequest("hol", { start: "2026-03-09", end: "2026-03-11", total: 2 }); // 2026-03-11 is a public holiday, charged 0
    await work(hol.emp, "2026-03-11T05:00:00Z", "2026-03-11T09:00:00Z");
    const hv = await get(U.hr, hol.rid, "2026-03-11");
    expect(hv.review_only_reasons).toContain("zero_charge_day");
    expect(hv.original_charge).toBe(0);

    const half = await approvedRequest("halfday", { start: "2026-03-16", end: "2026-03-17", total: 1.5, he: true });
    await work(half.emp, "2026-03-17T05:00:00Z", "2026-03-17T09:00:00Z");
    expect(await reasons(half.rid, "2026-03-17")).toEqual(expect.arrayContaining(["half_day_boundary", "partial_day_charge"]));

    const adj = await ctx("adj", { start: "2026-03-02", end: "2026-03-02", total: 1 });
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${adj.emp}', 'annual', '2026-03-05', 'adjustment', 0.5, 'leave_request', '${adj.rid}', '${U.hr}')`);
    expect(await reasons(adj.rid, "2026-03-02")).toContain("previously_adjusted");

    const open = await approvedRequest("open", { start: "2026-03-18", end: "2026-03-18", total: 1 });
    await work(open.emp, "2026-03-18T05:00:00Z", null);
    const ov = await get(U.hr, open.rid, "2026-03-18");
    expect(ov.open_clock).toBe(true);
    expect(ov.review_only_reasons).toContain("open_clock");

    const olap = await approvedRequest("olap", { start: "2026-03-19", end: "2026-03-19", total: 1 });
    await work(olap.emp, "2026-03-19T05:00:00Z", "2026-03-19T09:00:00Z");
    await work(olap.emp, "2026-03-19T07:00:00Z", "2026-03-19T10:00:00Z");
    expect(await reasons(olap.rid, "2026-03-19")).toContain("overlapping_sessions");

    const trav = await approvedRequest("trav", { start: "2026-03-20", end: "2026-03-20", total: 1 });
    await work(trav.emp, "2026-03-20T05:00:00Z", "2026-03-20T09:00:00Z", "business_travel");
    expect(await reasons(trav.rid, "2026-03-20")).toContain("business_travel_segment");

    const none = await approvedRequest("none", { start: "2026-03-23", end: "2026-03-23", total: 1 });
    expect(await reasons(none.rid, "2026-03-23")).toContain("no_recorded_work");
    expect((await reversals(none.rid)).length + (await reversals(open.rid)).length).toBe(0);
  });

  it("evidence edited by HR after approval is review-only", async () => {
    const r = await approvedRequest("edited", { start: "2026-03-24", end: "2026-03-24", total: 1 });
    await work(r.emp, "2026-03-24T05:00:00Z", "2026-03-24T09:00:00Z", "office", "hr_closed_at=now()");
    expect((await get(U.hr, r.rid, "2026-03-24")).review_only_reasons).toContain("evidence_edited_after_approval");
  });

  it("only HR Admin of the same company: other-company HR, employee, manager and anon are denied; nothing is written", async () => {
    const { emp, rid } = await approvedRequest("authz", { start: "2026-03-25", end: "2026-03-25", total: 1 });
    await work(emp, "2026-03-25T05:00:00Z", "2026-03-25T09:00:00Z");
    for (const who of [U.hrB, UID_EMP.authz!, U.mgr, null]) {
      const refused = who === null ? /permission denied for function/ : DENIED; // anon has no execute privilege at all
      await expect(get(who, rid, "2026-03-25")).rejects.toThrow(refused);
      await expect(decide(who, rid, "2026-03-25", "restore_one")).rejects.toThrow(refused);
      await expect(db.asUser(who, (q) => q("select hr_list_leave_work_overlaps($1, '2026-03-01', '2026-03-31')", [CO.a]))).rejects.toThrow(refused);
    }
    expect((await admin(`select count(*)::int as n from leave_day_reviews where leave_request_id = '${rid}'`))[0]!.n).toBe(0);
    expect(await reversals(rid)).toHaveLength(0);
    // table reads: HR of the company reads, others see nothing; no direct writes
    await decide(U.hr, rid, "2026-03-25", "keep");
    expect(await db.asUser(U.hr, async (q) => (await q("select count(*)::int as n from leave_day_reviews")).rows[0].n)).toBeGreaterThan(0);
    expect(await db.asUser(U.hrB, async (q) => (await q("select count(*)::int as n from leave_day_reviews")).rows[0].n)).toBe(0);
    expect(await db.asUser(UID_EMP.authz!, async (q) => (await q("select count(*)::int as n from leave_day_reviews")).rows[0].n)).toBe(0);
    // no insert/update/delete policy exists (the harness re-grants table privileges, so the policy is what is proven here): updates and deletes touch 0 rows, inserts are refused
    expect((await db.asUser(U.hr, (q) => q("update leave_day_reviews set reason = 'x'"))).rowCount).toBe(0);
    expect((await db.asUser(U.hr, (q) => q("delete from leave_day_reviews"))).rowCount).toBe(0);
    await expect(db.asUser(U.hr, (q) => q(`insert into leave_day_reviews (company_id, employee_id, leave_request_id, local_date, eligibility) values ('${CO.a}', '${emp}', '${rid}', '2026-03-26', 'actionable')`))).rejects.toThrow(/row-level security/);
    await expect(admin(`delete from leave_day_reviews`)).rejects.toThrow(/permanent record/);
    await expect(admin(`update leave_day_reviews set decision = 'restore_one'`)).rejects.toThrow(/cannot be changed/);
  });

  it("an inactive (deactivated) HR session is refused", async () => {
    const { emp, rid } = await approvedRequest("inact", { start: "2026-03-26", end: "2026-03-26", total: 1 });
    await work(emp, "2026-03-26T05:00:00Z", "2026-03-26T09:00:00Z");
    await admin(`update profiles set is_active = false, account_status = 'deactivated' where id = '${U.hr}'`);
    try {
      await expect(decide(U.hr, rid, "2026-03-26", "keep")).rejects.toThrow(DENIED);
      await expect(get(U.hr, rid, "2026-03-26")).rejects.toThrow(DENIED);
    } finally {
      await admin(`update profiles set is_active = true, account_status = 'active' where id = '${U.hr}'`);
    }
  });

  it("validation: reason required and limited, decision must be one of the three", async () => {
    const { emp, rid } = await approvedRequest("valid", { start: "2026-03-27", end: "2026-03-27", total: 1 });
    await work(emp, "2026-03-27T05:00:00Z", "2026-03-27T09:00:00Z");
    await expect(decide(U.hr, rid, "2026-03-27", "restore_one", "   ")).rejects.toThrow(/A reason is required/);
    await expect(decide(U.hr, rid, "2026-03-27", "restore_one", null)).rejects.toThrow(/A reason is required/);
    await expect(decide(U.hr, rid, "2026-03-27", "restore_one", "x".repeat(501))).rejects.toThrow(/500 characters or fewer/);
    await expect(decide(U.hr, rid, "2026-03-27", "refund", "Reason")).rejects.toThrow(/Choose Keep, Restore half or Restore one day/);
    await expect(decide(U.hr, id(), "2026-03-27", "keep")).rejects.toThrow(/Leave request not found/);
    expect((await admin(`select count(*)::int as n from leave_day_reviews where leave_request_id = '${rid}'`))[0]!.n).toBe(0);
  });

  it("midnight crossing: one overnight session is split per local date", async () => {
    const { emp, rid } = await approvedRequest("mid", { start: "2026-04-01", end: "2026-04-02", total: 2 });
    await work(emp, "2026-04-01T19:00:00Z", "2026-04-01T21:00:00Z"); // 23:00 Dubai on 04-01 to 01:00 on 04-02
    const d1 = await get(U.hr, rid, "2026-04-01");
    const d2 = await get(U.hr, rid, "2026-04-02");
    expect(d1.recorded_minutes).toBe(60);
    expect(d2.recorded_minutes).toBe(60);
    const list = await db.asUser(U.hr, async (q) => (await q("select hr_list_leave_work_overlaps($1, '2026-04-01', '2026-04-02') as v", [CO.a])).rows[0].v as Row);
    const mine = (list.rows as Row[]).filter((r) => r.request_id === rid);
    expect(mine.map((r) => [r.local_date, r.recorded_minutes])).toEqual([["2026-04-01", 60], ["2026-04-02", 60]]);
    expect(mine[0]).toMatchObject({ eligibility: d1.eligibility, review_only_reasons: d1.review_only_reasons, leave_type_code: "annual", decided: false });
  });

  it("list: bounded range and company scope; Recovery rows are listed as review-only; decided rows are marked", async () => {
    await expect(db.asUser(U.hr, (q) => q("select hr_list_leave_work_overlaps($1, '2026-01-01', '2026-06-30')", [CO.a]))).rejects.toThrow(/93 days or fewer/);
    const l = await db.asUser(U.hr, async (q) => (await q("select hr_list_leave_work_overlaps($1, '2026-03-01', '2026-03-31') as v", [CO.a])).rows[0].v as Row);
    expect(l.truncated).toBe(false);
    const rows = l.rows as Row[];
    expect(rows.some((r) => r.leave_type_code === "recovery" && r.eligibility === "review_only")).toBe(true);
    expect(rows.some((r) => r.decided === true && ["keep", "restore_half", "restore_one"].includes(r.decision))).toBe(true);
    const lb = await db.asUser(U.hrB, async (q) => (await q("select hr_list_leave_work_overlaps($1, '2026-03-01', '2026-03-31') as v", [CO.b])).rows[0].v as Row);
    expect(lb.rows).toHaveLength(0);
  });

  it("cancel after a half restoration reverses only the net remainder, once", async () => {
    const future = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const s = future(30), e2 = future(31);
    const { emp, rid } = await approvedRequest("cancel", { start: s, end: e2, total: 2 });
    await work(emp, `${s}T05:00:00Z`, `${s}T09:00:00Z`);
    const before = await balance(emp); // 28
    await decide(U.hr, rid, s, "restore_half");
    expect(await balance(emp)).toBe(before + 0.5);
    // round 2 (Q14): the employee's own call returns nothing; the manager's approval returns the net remainder
    await db.asUserCommit(UID_EMP.cancel!, (q) => q("select cancel_leave_request($1)", [rid]));
    expect(await balance(emp)).toBe(before + 0.5);
    await cancelLeaveWithApproval(db, UID_EMP.cancel!, rid, { fixtureManager: true });
    expect(await balance(emp)).toBe(30); // 30 accrual, fully returned: 0.5 once + 1.5 net
    const revs = await reversals(rid);
    expect(revs.map((r) => r.amt)).toEqual([0.5, 1.5]);
    expect(revs[1]!.reference_type).toBe("leave_request");
    // idempotent: a second cancel is refused and posts nothing
    await expect(db.asUserCommit(UID_EMP.cancel!, (q) => q("select cancel_leave_request($1)", [rid]))).rejects.toThrow(/no longer be cancelled/);
    expect(await balance(emp)).toBe(30);
    // a cancelled request is no longer actionable
    expect((await get(U.hr, rid, s)).review_only_reasons).toEqual(expect.arrayContaining(["request_not_approved"]));
  });

  it("cancel with no restoration is unchanged: one full reversal", async () => {
    const future = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const { emp, rid } = await approvedRequest("cancel0", { start: future(40), end: future(41), total: 2 });
    await cancelLeaveWithApproval(db, UID_EMP.cancel0!, rid, { fixtureManager: true }); // round 2 (Q14)
    expect((await reversals(rid)).map((r) => r.amt)).toEqual([2]);
    expect(await balance(emp)).toBe(30);
  });
});
