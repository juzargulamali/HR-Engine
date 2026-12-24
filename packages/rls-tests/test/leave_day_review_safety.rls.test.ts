import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// 20270123000500_leave_day_review_safety.sql (QA item 2). Fictional data only. Country AE (Asia/Dubai, UTC+4, calendar-day deduction).
const id = () => randomUUID();
const POLICY = id();
const CO = id();
const HR = id();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const UID: Record<string, string> = {};

describe("leave day review safety", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];

  async function approvedRequest(key: string, o: { start: string; end: string; total: number }) {
    n += 1;
    UID[key] = id();
    const emp = id();
    const rid = id();
    await admin(`insert into auth.users (id, email) values ('${UID[key]}', 'rev${n}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${emp}', '${UID[key]}', 'REV${n}', '${CO}', 'AE', 'Fictional', 'Rev${n}', '2024-01-01');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${emp}', 'annual', '2026-01-01', 'accrual', 30, '${HR}');
      insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, half_day_start, half_day_end, total_days, status, decided_at)
        values ('${rid}', '${emp}', 'annual', '${o.start}', '${o.end}', false, false, ${o.total}, 'approved', '${o.start}T00:00:00Z');
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${emp}', 'annual', '${o.start}', 'deduction', ${-o.total}, 'leave_request', '${rid}', '${HR}')`);
    return { emp, rid };
  }
  async function work(emp: string, startUtc: string, endUtc: string) {
    const s = id();
    await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '${startUtc}', '${endUtc}', 'closed');
      insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', 'office', '${startUtc}', '${endUtc}')`);
  }
  /** a Recovery window row (and its period); a credit request / earned ledger row only when asked */
  async function window(emp: string, startUtc: string, endUtc: string, o: { status?: string; ent?: number; band?: string; hrv?: boolean; request?: "pending" | "approved" } = {}) {
    const period = id(), w = id();
    const ent = o.ent ?? 0;
    const closed = (o.status ?? "closed") === "closed";
    await admin(`insert into recovery_periods (id, employee_id, company_id, country_code, timezone, policy_version_id, rules, started_at, last_work_end_at, has_open_session, status)
        values ('${period}', '${emp}', '${CO}', 'AE', 'Asia/Dubai', '${POLICY}', '{}'::jsonb, '${startUtc}', '${endUtc}', false, 'ended');
      insert into recovery_windows (id, period_id, employee_id, company_id, window_index, window_start, window_end, status, closed_at, starting_local_date, country_code, timezone, classification, policy_version_id, entitlement_days, band, hr_verification_required)
        values ('${w}', '${period}', '${emp}', '${CO}', 1, '${startUtc}', '${endUtc}', '${closed ? "closed" : "open"}', ${closed ? "now()" : "null"}, (('${startUtc}'::timestamptz at time zone 'Asia/Dubai')::date), 'AE', 'Asia/Dubai', 'normal_day', '${POLICY}', ${ent}, '${o.band ?? (ent > 0 ? "full" : "none")}', ${o.hrv ?? false})`);
    if (o.request) {
      const rec = id(), rq = id();
      await admin(`insert into attendance_records (id, employee_id, work_date) values ('${rec}', '${emp}', (('${startUtc}'::timestamptz at time zone 'Asia/Dubai')::date));
        insert into recovery_credit_requests (id, employee_id, attendance_record_id, work_date, event_type, proposed_days, status, created_by, recovery_window_id)
          values ('${rq}', '${emp}', '${rec}', (('${startUtc}'::timestamptz at time zone 'Asia/Dubai')::date), 'window', 1, '${o.request === "approved" ? "approved" : "submitted"}', '${HR}', '${w}')`);
      if (o.request === "approved")
        await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${emp}', current_date, 'earned', 1, 'recovery_credit_request', '${rq}', '${HR}')`);
    }
    return w;
  }
  const get = (uid: string, rid: string, d: string) => db.asUser(uid, async (q) => (await q("select hr_get_leave_day_review($1, $2) as v", [rid, d])).rows[0].v as Row);
  // HR Batch 1 (20270126000600): a restoration needs the manager's confirmation first. These suites test HR's decision, so the fixture records the confirmation (whole day) as the owner.
  const decideTok = async (uid: string, rid: string, d: string, dec: string, token: string | null, reason: string | null = "Fixture reason") => {
    await db.seed(`insert into leave_day_work_confirmations (leave_request_id, local_date, employee_id, company_id, confirmed_days, note, confirmed_by) select lr.id, '${d}', lr.employee_id, e.company_id, 1, 'Fixture: the manager confirmed the work', '00000000-0000-0000-0000-0000000000aa' from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = '${rid}' on conflict do nothing`);
    return db.asUserCommit(uid, async (q) => (await q("select hr_decide_leave_day_review($1, $2, $3, $4, $5) as v", [rid, d, dec, reason, token])).rows[0].v as Row);
  };
  const decide = async (rid: string, d: string, dec: string) => decideTok(HR, rid, d, dec, (await get(HR, rid, d)).evidence_token as string);
  const balance = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id = '${emp}' and leave_type_code = 'annual'`))[0]!.v);
  const reversalCount = async (rid: string) => Number((await admin(`select count(*)::int as n from leave_ledger where entry_type = 'reversal' and reference_type = 'leave_day_review' and reversal_of_id in (select id from leave_ledger where reference_id = '${rid}')`))[0]!.n);

  beforeAll(async () => {
    await db.setup();
    await admin(`insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Aurora LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${HR}', 'hr@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${HR}', 'hr_admin', '${CO}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${HR}', '${HR}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual');
      insert into public_holidays (country_code, holiday_date, name) values ('AE', '2026-03-11', 'Fictional holiday'), ('AE', '2026-05-27', 'Fictional holiday two') on conflict do nothing`);
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("a CHARGED public holiday (calendar-day rule) with eligible work is review-only: public_holiday, no decision, direct calls refused", async () => {
    const a = await approvedRequest("hol1", { start: "2026-03-09", end: "2026-03-11", total: 3 }); // holiday is the last day, charged 1
    await work(a.emp, "2026-03-11T05:00:00Z", "2026-03-11T08:30:00Z"); // 3.5 h
    const v = await get(HR, a.rid, "2026-03-11");
    expect(v.original_charge).toBe(1);
    expect(v.recorded_minutes).toBe(210);
    expect(v.review_only_reasons).toContain("public_holiday");
    expect(v.review_only_reasons).not.toContain("zero_charge_day");
    expect(v.eligibility).toBe("review_only");
    expect(v.restorable_days).toBe(0);
    for (const dec of ["keep", "restore_half", "restore_one"]) await expect(decideTok(HR, a.rid, "2026-03-11", dec, v.evidence_token)).rejects.toThrow(/can only be reviewed, not changed: .*public_holiday/);
    expect(Number((await admin(`select count(*)::int as n from leave_day_reviews where leave_request_id = '${a.rid}'`))[0]!.n)).toBe(0);
    expect(await reversalCount(a.rid)).toBe(0);
    // the same request's ordinary working day is still actionable
    await work(a.emp, "2026-03-10T05:00:00Z", "2026-03-10T09:00:00Z");
    expect((await get(HR, a.rid, "2026-03-10")).eligibility).toBe("actionable");
  });

  it("a charged holiday in the middle of a longer request, and an excluded (zero-charge) holiday, are both review-only", async () => {
    const mid = await approvedRequest("hol2", { start: "2026-05-26", end: "2026-05-28", total: 3 }); // holiday 05-27 in the middle
    await work(mid.emp, "2026-05-27T05:00:00Z", "2026-05-27T08:30:00Z");
    const v = await get(HR, mid.rid, "2026-05-27");
    expect(v.original_charge).toBe(1);
    expect(v.review_only_reasons).toContain("public_holiday");
    await expect(decideTok(HR, mid.rid, "2026-05-27", "restore_one", v.evidence_token)).rejects.toThrow(/public_holiday/);
    const ex = await approvedRequest("hol3", { start: "2026-03-09", end: "2026-03-11", total: 2 }); // working-day rule: holiday excluded
    await work(ex.emp, "2026-03-11T05:00:00Z", "2026-03-11T08:30:00Z");
    const x = await get(HR, ex.rid, "2026-03-11");
    expect(x.review_only_reasons).toEqual(expect.arrayContaining(["zero_charge_day", "public_holiday"]));
    await expect(decideTok(HR, ex.rid, "2026-03-11", "restore_half", x.evidence_token)).rejects.toThrow(/can only be reviewed/);
  });

  it("Recovery windows: unresolved, credited and ambiguously attributed windows overlapping the work make the day review-only; adjacent windows do not", async () => {
    const day = "2026-04-07";
    const mk = async (key: string) => { const r = await approvedRequest(key, { start: "2026-04-06", end: "2026-04-08", total: 3 }); await work(r.emp, `${day}T05:00:00Z`, `${day}T09:00:00Z`); return r; }; // 09:00-13:00 Dubai
    const reasonsOf = async (r: { rid: string }) => (await get(HR, r.rid, day)).review_only_reasons as string[];

    const unresolved = await mk("rc1");
    await window(unresolved.emp, `${day}T04:00:00Z`, `${day}T12:00:00Z`, { ent: 1 }); // inside the date, entitlement not yet requested
    expect(await reasonsOf(unresolved)).toContain("recovery_credit_unresolved");
    await expect(decide(unresolved.rid, day, "restore_one")).rejects.toThrow(/recovery_credit_unresolved/);

    const open = await mk("rc2");
    await window(open.emp, `${day}T04:00:00Z`, `${day}T12:00:00Z`, { status: "open" });
    expect(await reasonsOf(open)).toContain("recovery_credit_unresolved");

    const pending = await mk("rc3");
    await window(pending.emp, `${day}T04:00:00Z`, `${day}T12:00:00Z`, { ent: 1, request: "pending" });
    expect(await reasonsOf(pending)).toContain("recovery_credit_unresolved");

    const credited = await mk("rc4");
    await window(credited.emp, `${day}T04:00:00Z`, `${day}T12:00:00Z`, { ent: 1, request: "approved" });
    expect(await reasonsOf(credited)).toContain("recovery_credit_overlap");
    await expect(decide(credited.rid, day, "restore_half")).rejects.toThrow(/recovery_credit_overlap/);
    expect(await reversalCount(credited.rid)).toBe(0);

    const spans = await mk("rc5");
    await window(spans.emp, "2026-04-06T18:00:00Z", `${day}T12:00:00Z`, { ent: 0.5, band: "half" }); // starts the previous local date: attribution unclear
    expect(await reasonsOf(spans)).toContain("recovery_credit_overlap");

    const verify = await mk("rc6");
    await window(verify.emp, `${day}T04:00:00Z`, `${day}T12:00:00Z`, { hrv: true }); // flag only (engine leave_conflict): no entitlement, request or ledger row -> awards nothing, does not block (20270123000600)
    expect((await reasonsOf(verify)).filter((x) => x.startsWith("recovery_credit_"))).toEqual([]);
    const verify2 = await mk("rc6b");
    await window(verify2.emp, `${day}T04:00:00Z`, `${day}T12:00:00Z`, { hrv: true, ent: 0.5, band: "half" });
    expect(await reasonsOf(verify2)).toContain("recovery_credit_overlap");

    const clean = await mk("rc7"); // adjacent windows that do not overlap this date's work segments, plus a zero-entitlement closed one that does
    await window(clean.emp, `${day}T00:00:00Z`, `${day}T04:00:00Z`, { ent: 1, request: "approved" }); // ends before the work starts
    await window(clean.emp, `${day}T10:00:00Z`, `${day}T14:00:00Z`, { ent: 1 }); // starts after the work ends
    const cv = await get(HR, clean.rid, day);
    expect(cv.related_recovery.length).toBe(2); // listed for information
    expect(cv.review_only_reasons).toEqual([]);
    expect(cv.eligibility).toBe("actionable");
    expect(await decide(clean.rid, day, "restore_half")).toMatchObject({ decision: "restore_half", restored_days: 0.5 });
  });

  it("a clean full Annual day stays actionable; a stale or missing evidence token is refused and nothing is written", async () => {
    const day = "2026-04-14";
    const r = await approvedRequest("stale", { start: "2026-04-13", end: "2026-04-15", total: 3 });
    await work(r.emp, `${day}T05:00:00Z`, `${day}T09:00:00Z`);
    const v = await get(HR, r.rid, day);
    expect(v).toMatchObject({ eligibility: "actionable", restorable_days: 1 });
    expect(typeof v.evidence_token).toBe("string");
    await expect(decideTok(HR, r.rid, day, "restore_one", null)).rejects.toThrow(/Reload this day before deciding/);
    await expect(decideTok(HR, r.rid, day, "restore_one", "0".repeat(32))).rejects.toThrow(/evidence for this day has changed/);
    await work(r.emp, `${day}T10:00:00Z`, `${day}T11:00:00Z`); // material evidence changes after HR loaded it
    await expect(decideTok(HR, r.rid, day, "restore_one", v.evidence_token)).rejects.toThrow(/evidence for this day has changed/);
    expect(await reversalCount(r.rid)).toBe(0);
    const fresh = await get(HR, r.rid, day);
    expect(fresh.evidence_token).not.toBe(v.evidence_token);
    expect(await decideTok(HR, r.rid, day, "restore_one", fresh.evidence_token)).toMatchObject({ decision: "restore_one", replayed: false });
    // a Recovery window appearing after load also invalidates the token
    const r2 = await approvedRequest("stale2", { start: "2026-04-13", end: "2026-04-15", total: 3 });
    await work(r2.emp, `${day}T05:00:00Z`, `${day}T09:00:00Z`);
    const v2 = await get(HR, r2.rid, day);
    await window(r2.emp, `${day}T04:00:00Z`, `${day}T12:00:00Z`, { ent: 1 });
    await expect(decideTok(HR, r2.rid, day, "keep", v2.evidence_token)).rejects.toThrow(/evidence for this day has changed|can only be reviewed/);
    expect(await reversalCount(r2.rid)).toBe(0);
  });

  it("TWO concurrent sessions deciding the same day post exactly one restoration; a repeat replays; the cap holds across days", async () => {
    const day = "2026-04-21";
    const r = await approvedRequest("race", { start: "2026-04-21", end: "2026-04-22", total: 2 });
    await work(r.emp, `${day}T05:00:00Z`, `${day}T09:00:00Z`);
    await work(r.emp, "2026-04-22T05:00:00Z", "2026-04-22T09:00:00Z");
    const before = await balance(r.emp);
    const tok = (await get(HR, r.rid, day)).evidence_token as string;
    const results = await Promise.allSettled([decideTok(HR, r.rid, day, "restore_one", tok), decideTok(HR, r.rid, day, "restore_one", tok), decideTok(HR, r.rid, day, "restore_half", tok)]);
    const ok = results.filter((x) => x.status === "fulfilled").map((x) => (x as PromiseFulfilledResult<Row>).value);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(await reversalCount(r.rid)).toBe(1);
    expect((await admin(`select count(*)::int as n from leave_day_reviews where leave_request_id = '${r.rid}'`))[0]!.n).toBe(1);
    const posted = ok.find((x) => x.replayed === false)!;
    expect(await balance(r.emp)).toBe(before + posted.restored_days);
    const again = await decideTok(HR, r.rid, day, posted.decision, tok);
    expect(again).toMatchObject({ replayed: true, review_id: posted.review_id });
    expect(await reversalCount(r.rid)).toBe(1);
    // two sessions on DIFFERENT days of one request cannot exceed the deduction
    const r2 = await approvedRequest("race2", { start: "2026-04-21", end: "2026-04-21", total: 1 });
    await work(r2.emp, `${day}T05:00:00Z`, `${day}T09:00:00Z`);
    const t2 = (await get(HR, r2.rid, day)).evidence_token as string;
    const res2 = await Promise.allSettled([decideTok(HR, r2.rid, day, "restore_one", t2), decideTok(HR, r2.rid, day, "restore_one", t2)]);
    expect(res2.every((x) => x.status === "fulfilled")).toBe(true);
    expect(await reversalCount(r2.rid)).toBe(1);
    expect(await balance(r2.emp)).toBe(30);
  });
});
