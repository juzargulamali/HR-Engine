import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { cancelLeaveWithApproval } from "../src/leaveChange";
import { stageSecondReview } from "../src/leaveReviewFixtures";
import { classifyLedgerRows } from "../../../apps/web/src/lib/leaveLedger/classifyLedgerRows";
import { computeConfirmationBasis, confirmedAnnualAccrualDelta } from "../../domain/src/leaveBalanceConfirmation";
import { computeAnnualLeaveEntitlementToDate } from "../../domain/src/annualLeaveEntitlement";

// PR #131 QA pass (database): every finding below was REPRODUCED against the unfixed migrations first (evidence in the lead's scratchpad), then fixed in rows 77-79 in place.
// Real PostgreSQL, two real connections where concurrency matters. FICTIONAL data only. Country AE (Asia/Dubai, Mon-Fri week) unless a test says otherwise.
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id() };
const U = { hr: id(), hrB: id(), hrInactive: id(), emp: id() };
const POLICY = id();
const SYSTEM = "00000000-0000-0000-0000-000000000000";
const STALE = "The balances changed since you opened this. Reload and confirm again.";

describe("PR 131 QA: confirmation basis, per-date reserve, writer ordering, facts, Recovery classification, batch evidence", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  // One reference instant; each country's business date comes from its OWN named zone (Dubai is a calendar day ahead of Warsaw for part of every evening; Warsaw's offset changes with daylight saving).
  const NOW = Date.now();
  let today = new Date(NOW).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
  let todayPL = new Date(NOW).toLocaleDateString("en-CA", { timeZone: "Europe/Warsaw" });
  let hasBasis = true;
  const admin = async (text: string) => (await db.seed(text)).rows as Row[];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const addDays = (iso: string, d: number) => new Date(Date.parse(iso + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10);
  const dow = (iso: string) => new Date(iso + "T00:00:00Z").getUTCDay();
  const isWeekday = (iso: string) => dow(iso) >= 1 && dow(iso) <= 5;
  const prevWeekdayOrSame = (iso: string): string => (isWeekday(iso) ? iso : prevWeekdayOrSame(addDays(iso, -1)));
  const nextWeekday = (iso: string): string => (isWeekday(addDays(iso, 1)) ? addDays(iso, 1) : nextWeekday(addDays(iso, 1)));
  const USR: Record<string, string> = {};
  const EMP: Record<string, string> = {};

  async function employee(key: string, o: { company?: string; country?: string; hire?: string; created?: string; annual?: number; opening?: boolean; adj?: number; comp?: number } = {}) {
    n += 1;
    USR[key] = id();
    EMP[key] = id();
    const hire = o.hire ?? "2024-01-01";
    await admin(`insert into auth.users (id, email) values ('${USR[key]}', 'qa${n}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, created_at)
      values ('${EMP[key]}', '${USR[key]}', 'QA${n}', '${o.company ?? CO.a}', '${o.country ?? "AE"}', 'Fictional', 'Person${n}', '${hire}', ${o.created ? `'${o.created}'` : "now()"})`);
    if (o.annual !== undefined)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by)
        values ('${EMP[key]}', 'annual', '${hire}', '${o.opening ? "adjustment" : "accrual"}', ${o.annual}, ${o.opening ? "'opening_balance'" : "'policy_run'"}, '${U.hr}')`);
    if (o.adj !== undefined)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${EMP[key]}', 'annual', '${hire}', 'adjustment', ${o.adj}, '${U.hr}')`);
    if (o.comp !== undefined)
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, created_by) values ('${EMP[key]}', '${hire}', 'earned', ${o.comp}, 'opening_balance', 'manual_adjustment', '${U.hr}')`);
    return EMP[key]!;
  }
  const contract = (emp: string, start: string, fte: number) =>
    admin(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, is_current, fte_fraction, created_by) values ('${emp}', 'permanent', '${start}', ${n + 100}, true, ${fte}, '${U.hr}')`);
  async function approved(emp: string, start: string, end: string, total: number, o: { deduct?: number; comp?: number } = {}) {
    const rid = id();
    await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${emp}', 'annual', '${start}', '${end}', ${total}, 'approved', '${start}T00:00:00Z')`);
    if (o.comp) await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, created_by) values ('${emp}', '${start}', 'redeemed', ${-o.comp}, 'leave_request', '${rid}', '${U.hr}')`);
    await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${emp}', 'annual', '${start}', 'deduction', ${-(o.deduct ?? total)}, 'leave_request', '${rid}', '${U.hr}')`);
    return rid;
  }
  async function work(emp: string, day: string) {
    const s = id();
    await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '${day}T05:00:00Z', '${day}T09:00:00Z', 'closed');
      insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', 'office', '${day}T05:00:00Z', '${day}T09:00:00Z')`);
  }
  const reviewFacts = (rid: string, d: string) => db.asUser(U.hr, async (q) => (await q("select hr_get_leave_day_review($1, $2) as v", [rid, d])).rows[0].v as Row);
  async function restore(rid: string, d: string, decision: "restore_one" | "restore_half") {
    const token = (await reviewFacts(rid, d)).evidence_token as string;
    // HR Batch 1 (20270126000600): a restoration needs the manager's confirmation first. These suites test HR's decision, so the fixture records the confirmation (whole day) as the owner.
    await db.seed(`insert into leave_day_work_confirmations (leave_request_id, local_date, employee_id, company_id, confirmed_days, note, confirmed_by) select lr.id, '${d}', lr.employee_id, e.company_id, 1, 'Fixture: the manager confirmed the work', '00000000-0000-0000-0000-0000000000aa' from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = '${rid}' on conflict do nothing`);
    return db.asUserCommit(U.hr, async (q) => (await q("select hr_decide_leave_day_review($1, $2, $3, 'QA fixture', $4) as v", [rid, d, decision, token])).rows[0].v as Row);
  }
  const facts = (uid: string | null, emp: string, d: string | null = null) => db.asUser(uid, async (q) => (await q("select hr_leave_balance_facts($1, $2) as v", [emp, d])).rows[0].v as Row);
  /** The entitlement basis exactly as the protected server path issues it (real calculator numbers). Falls back to the pre-fix payload when the function does not exist (reproduction run on the unfixed migrations). */
  async function annualArg(emp: string, figure: number, through: string, mode: "imported_balance" | "fresh_start" = "imported_balance", over: Row = {}) {
    const e = (await admin(`select hire_date::text as h, country_code as c from employees where id = '${emp}'`))[0]!;
    const cs = await admin(`select start_date::text as s, fte_fraction::float8 as f from employment_contracts where employee_id = '${emp}'`);
    const calc = computeConfirmationBasis({ countryCode: e.c, hireDate: e.h, confirmedThrough: through, mode, fteFractionHistory: cs.map((c) => ({ effectiveFrom: c.s, fteFraction: c.f })) });
    const cov = "covered" in over ? over.covered : calc.ok ? calc.entitlementCovered : null;
    const grant = "grant" in over ? over.grant : calc.ok ? calc.grantDue : 0;
    const missing = calc.ok ? null : calc.reason;
    if (!hasBasis) return { figure, mode, entitlement_covered: cov, grant_due: grant, basis: {}, ...(cov === null ? { basis_missing_reason: missing } : {}) };
    const r = await admin(`select lbc_issue_entitlement_basis('${over.actor ?? U.hr}', '${emp}', '${through}', '${mode}', ${cov === null ? "null" : cov}, ${grant}, '{}'::jsonb, ${missing && cov === null ? `'${String(missing).replace(/'/g, "''")}'` : "null"}) as v`);
    return { figure, mode, basis_id: (r[0]!.v as Row).basis_id as string };
  }
  type Args = { through?: string; annual?: Row | null; recovery?: Row | null; reason?: string | null; token?: string; key?: string };
  /** The preview's effective dates echoed back per Recovery part as reviewed (what the web does); a part the database refused carries none. */
  async function echoParts(uid: string, emp: string, through: string, parts: Row[]): Promise<Row[]> {
    const pv = await db.asUser(uid, async (q) => (await q("select hr_preview_recovery_breakdown($1, $2, $3::jsonb) as v", [emp, through, JSON.stringify(parts)])).rows[0].v as Row);
    return parts.map((p, i) => {
      const piece = (pv.pieces as Row[]).find((x) => x.part === i + 1);
      return piece ? { ...p, reviewed: { days: piece.days, earned_date: piece.earned_date, expiry_date: piece.expiry_date, lapsed: piece.lapsed } } : p;
    });
  }
  async function confirm(uid: string, emp: string, a: Args) {
    const f = await facts(uid, emp, a.through ?? null);
    const through = a.through ?? f.confirmed_through;
    if (a.recovery && Array.isArray(a.recovery.breakdown) && a.recovery.breakdown.length > 0) a = { ...a, recovery: { ...a.recovery, breakdown: await echoParts(uid, emp, through, a.recovery.breakdown) } };
    await stageSecondReview(db, emp, through, a.annual, a.recovery); // HR Batch 1: a changed figure needs a second reviewer (fixture stands in for the preparer)
    return db.asUserCommit(uid, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7) as v",
      [emp, through, a.annual ? JSON.stringify(a.annual) : null, a.recovery ? JSON.stringify(a.recovery) : null, a.reason ?? null, a.token ?? f.evidence_token, a.key ?? id()])).rows[0].v as Row);
  }
  const net = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`))[0]!.v);
  const spendable = async (emp: string) => Number((await admin(`select comp_day_spendable('${emp}') as v`))[0]!.v);
  const compRows = (emp: string) => admin(`select id, entry_type, days::float8 as days, source, expiry_date::text as expiry, reference_type, reference_id, reversal_of_id from comp_day_ledger where employee_id='${emp}' order by created_at, id`);
  const confs = (emp: string) => admin(`select id, leave_kind, kind, status, outcome, posted_delta::float8 as posted_delta, resulting_balance::float8 as resulting, boundary_at from leave_balance_confirmations where employee_id='${emp}' order by created_at, leave_kind, id`);
  const setSwitch = (job: string, on: boolean) => admin(`update automation_job_settings set enabled = ${on} where job_key = '${job}'`);

  beforeAll(async () => {
    await db.setup();
    hasBasis = (await admin(`select to_regprocedure('public.lbc_issue_entitlement_basis(uuid,uuid,date,text,numeric,numeric,jsonb,text)') is not null as v`))[0]!.v as boolean;
    await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'hr@example.invalid'), ('${U.hrB}', 'hrb@example.invalid'), ('${U.hrInactive}', 'hri@example.invalid'), ('${U.emp}', 'emp@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.hrInactive}', 'hr_admin', '${CO.a}'), ('${U.emp}', 'employee', '${CO.a}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${POLICY}', 'recovery', 'Recovery Leave', 'annual_grant');
      update profiles set is_active = false, account_status = 'deactivated' where id = '${U.hrInactive}'`);
    today = (await admin(`select (now() at time zone 'Asia/Dubai')::date::text as d`))[0]!.d;
    todayPL = (await admin(`select (now() at time zone 'Europe/Warsaw')::date::text as d`))[0]!.d;
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  // =====================================================================================================================================================================
  // 2b. Future-deducted leave is attributed to the actual DAYS (the proportional spread reserved 1.33 instead of 2)
  // =====================================================================================================================================================================
  describe("per-date attribution of leave already deducted (2b)", () => {
    // d1 = the latest working day on or before today, d2/d3 = the next two working days: one request d1..d3, three full UAE days, only d1 is "through today"
    const d1 = prevWeekdayOrSame(today);
    const d2 = nextWeekday(today);
    const d3 = nextWeekday(d2);
    it("fixture: the request is three counted days", async () => {
      expect((await admin(`select leave_expected_total_days('AE', '${d1}', '${d3}', false, false) as d`))[0]!.d).toBe("3");
    });

    it("first date restored in full by an HR day review: net 28, the two future days still reserve 2 (not 1.33), figure through today 30, confirming 30 posts nothing", async () => {
      const e = await employee("full", { annual: 30 });
      const rid = await approved(e, d1, d3, 3);
      await work(e, d1);
      await restore(rid, d1, "restore_one");
      const f = await facts(U.hr, e);
      expect(Number(f.annual.ledger_net)).toBe(28);
      expect(Number(f.annual.future_deducted_days)).toBe(2);
      expect(Number(f.annual.figure_as_of_date)).toBe(30);
      expect(f.annual.reconstructable).toBe(true);
      const r = await confirm(U.hr, e, { annual: await annualArg(e, 30, f.confirmed_through) });
      expect(Number(r.annual.posted_delta)).toBe(0);
      expect(Number(r.annual.resulting_balance)).toBe(28);
      expect(await net(e)).toBe(28);
    });

    it("first date restored by half: net 27.5 (30 - 3 + 0.5), the future days reserve 2, figure through today 29.5 - confirming 29.5 posts nothing, confirming 30 posts the half-day difference (0.5)", async () => {
      const e = await employee("half", { annual: 30 });
      const rid = await approved(e, d1, d3, 3);
      await work(e, d1);
      await restore(rid, d1, "restore_half");
      const f = await facts(U.hr, e);
      expect(Number(f.annual.ledger_net)).toBe(27.5);
      expect(Number(f.annual.future_deducted_days)).toBe(2);
      expect(Number(f.annual.figure_as_of_date)).toBe(29.5);
      const r = await confirm(U.hr, e, { annual: await annualArg(e, 29.5, f.confirmed_through) });
      expect(Number(r.annual.posted_delta)).toBe(0);
      expect(await net(e)).toBe(27.5);
      const e2 = await employee("half2", { annual: 30 });
      const rid2 = await approved(e2, d1, d3, 3);
      await work(e2, d1);
      await restore(rid2, d1, "restore_half");
      const r2 = await confirm(U.hr, e2, { annual: await annualArg(e2, 30, today), reason: "Half a day taken" });
      expect(Number(r2.annual.posted_delta)).toBe(0.5);
      expect(await net(e2)).toBe(28);
    });

    it("a restoration that is not tied to a day, mixed Recovery funding, or a charge that does not add up is REFUSED with guidance: no guessed fraction", async () => {
      const e = await employee("untied", { annual: 30 });
      const rid = await approved(e, d1, d3, 3);
      const ded = (await admin(`select id from leave_ledger where reference_id = '${rid}' and entry_type = 'deduction'`))[0]!.id;
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by) values ('${e}', 'annual', '${today}', 'reversal', 1, 'manual_correction', '${rid}', '${ded}', '${U.hr}')`);
      const f = await facts(U.hr, e);
      expect(f.annual.reconstructable).toBe(false);
      expect(f.annual.future_deducted_days).toBeNull();
      expect(f.annual.reconstruct_note).toMatch(/cannot be counted[\s\S]*No fraction is guessed/i);
      await expect(confirm(U.hr, e, { annual: await annualArg(e, 30, today) })).rejects.toThrow(/cannot be counted/i);
      const m = await employee("mixed", { annual: 30, comp: 5 });
      await approved(m, d1, d3, 3, { deduct: 2, comp: 1 });
      const fm = await facts(U.hr, m);
      expect(fm.annual.reconstructable).toBe(false);
      expect(fm.annual.reconstruct_note).toMatch(/Recovery Leave/);
      const bad = await employee("sum", { annual: 30 });
      await approved(bad, d1, d3, 3, { deduct: 2.5 });
      expect((await facts(U.hr, bad)).annual.reconstructable).toBe(false);
      for (const x of [e, m, bad]) expect(await confs(x)).toHaveLength(0);
    });

    it("a request that starts after the date reserves exactly what is still charged; a legal cancellation after a half-day restoration reverses only the remainder", async () => {
      const e = await employee("cancel", { annual: 30 });
      const rid = await approved(e, d2, d3, 2);
      const f = await facts(U.hr, e);
      expect([Number(f.annual.future_deducted_days), Number(f.annual.figure_as_of_date)]).toEqual([2, 30]);
      // half a day restored on d2 (the #130 shape: a linked reversal with a decided review row), then the employee cancels before it starts
      const ded = (await admin(`select id from leave_ledger where reference_id = '${rid}' and entry_type = 'deduction'`))[0]!.id;
      const review = id();
      await admin(`insert into leave_day_reviews (id, company_id, employee_id, leave_request_id, local_date, status, eligibility, original_charge) values ('${review}', '${CO.a}', '${e}', '${rid}', '${d2}', 'open', 'actionable', 1)`);
      const rev = (await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by) values ('${e}', 'annual', '${today}', 'reversal', 0.5, 'leave_day_review', '${review}', '${ded}', '${U.hr}') returning id`))[0]!.id;
      await admin(`update leave_day_reviews set status = 'decided', decision = 'restore_half', restored_days = 0.5, reason = 'fixture', decided_by = '${U.hr}', decided_at = now(), ledger_entry_id = '${rev}' where id = '${review}'`);
      expect(await net(e)).toBe(28.5);
      expect(Number((await facts(U.hr, e)).annual.future_deducted_days)).toBe(1.5);
      // round 2 (Q14): the employee asks, the manager approves; the amount returned is unchanged
      await cancelLeaveWithApproval(db, USR.cancel!, rid, { fixtureManager: true });
      expect(await net(e)).toBe(30); // 28.5 + only the remaining 1.5, never the full 2
      const after = await facts(U.hr, e);
      expect([Number(after.annual.future_deducted_days), Number(after.annual.figure_as_of_date)]).toEqual([0, 30]);
      const r = await confirm(U.hr, e, { annual: await annualArg(e, 30, after.confirmed_through) });
      expect(Number(r.annual.posted_delta)).toBe(0);
    });
  });

  // =====================================================================================================================================================================
  // 1b. A writer that STARTED before a confirmation and commits after (two real connections)
  // =====================================================================================================================================================================
  describe("parallel writers (1b)", () => {
    it("a manual HR adjustment in flight when the confirmation is attempted: the confirmation waits for it and refuses stale evidence (covered once, never double counted)", async () => {
      const e = await employee("par1", { annual: 10 });
      const f = await facts(U.hr, e);
      const annual = await annualArg(e, 10, f.confirmed_through);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const adjust = db.asUserCommit(U.hr, async (q) => {
        // HR Batch 1: nobody inserts into the leave ledger directly any more. The in-flight writer here is a writer with no signed-in person (a batch, owner maintenance): same locks, same timing.
        await q("reset role");
        await q("select set_config('request.jwt.claims', '', true)");
        await q("insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ($1, 'annual', current_date, 'adjustment', 3, 'manual_adjustment', 'QA manual', $2)", [e, U.hr]);
        await gate; // the app's single insert is open: not yet committed
      });
      await sleep(300);
      let settled = false;
      const conf = confirm(U.hr, e, { annual, token: f.evidence_token, through: f.confirmed_through }).then((v) => ({ ok: v }), (err) => ({ err })).finally(() => (settled = true));
      await sleep(1500);
      const waitedForTheWriter = !settled;
      release();
      await adjust;
      const out = (await conf) as Row;
      expect(waitedForTheWriter).toBe(true); // before the fix the confirmation committed straight past the open adjustment
      expect(out.err).toMatchObject({ code: "40001", message: STALE });
      expect(await net(e)).toBe(13);
      expect(await confs(e)).toHaveLength(0);
    });

    it("a grant-type entry written by a transaction that STARTED before the confirmation but inserts after it is an identifiable subsequent entry (created_at after boundary_at): the accrual job cannot grant it twice", async () => {
      const e = await employee("par2", { annual: 10, opening: true });
      const f = await facts(U.hr, e);
      let startedLate!: () => void;
      const started = new Promise<void>((r) => (startedLate = r));
      let proceed!: () => void;
      const gate = new Promise<void>((r) => (proceed = r));
      const late = db.asUserCommit(U.hr, async (q) => {
        await q("select now()"); // the transaction (and its now()) begins here
        startedLate();
        await gate;
        // HR Batch 1: nobody inserts into the leave ledger directly any more. The in-flight writer here is a writer with no signed-in person (a batch, owner maintenance): same locks, same timing.
        await q("reset role");
        await q("select set_config('request.jwt.claims', '', true)");
        await q("insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, note, created_by) values ($1, 'annual', current_date, 'accrual', 4, 'manual_grant', 'QA late grant', $2)", [e, U.hr]);
      });
      await started;
      await sleep(200);
      const r = await confirm(U.hr, e, { annual: await annualArg(e, 10, f.confirmed_through), token: f.evidence_token, through: f.confirmed_through });
      expect(Number(r.annual.posted_delta)).toBe(0);
      proceed();
      await late;
      const c = (await confs(e)).find((x) => x.status === "current")!;
      const row = (await admin(`select id, created_at, entry_type, amount_days::float8 as amt from leave_ledger where employee_id = '${e}' and reference_type = 'manual_grant'`))[0]!;
      expect(new Date(row.created_at).getTime()).toBeGreaterThan(new Date(c.boundary_at).getTime()); // before the fix: earlier than boundary_at, so it looked covered
      expect(Number((await admin(`select lbc_annual_grants_after('${e}', '${new Date(c.boundary_at).toISOString()}') as v`))[0]!.v)).toBe(4);
      const cls = classifyLedgerRows(
        (await admin(`select id, employee_id, leave_type_code, entry_type, amount_days::float8 as amount_days, reference_type, reversal_of_id, created_at from leave_ledger where employee_id = '${e}'`)).map((x) => ({ ...x, created_at: new Date(x.created_at).toISOString() })) as never,
        [{ id: c.id, employeeId: e, leaveTypeCode: "annual", entitlementCovered: 60, basisMissingReason: null, boundaryAt: new Date(c.boundary_at).toISOString() }] as never,
      );
      expect(cls.grantTotalByKey.get(`${e}:annual`)).toBe(4);
    });

    it("a leave approval whose transaction STARTED before a confirmation but executes after it lands AFTER it (created_at after boundary_at); the facts then reserve it as a new subsequent change", async () => {
      const e = await employee("par3", { annual: 20 });
      const rid = id();
      const apr = id();
      const wf = (await admin(`select id from approval_workflows where company_id = '${CO.a}' and entity_type = 'leave_request'`))[0]!.id;
      await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days) values ('${rid}', '${e}', 'annual', '${addDays(today, 30)}', '${addDays(today, 31)}', 2);
        insert into approvals (id, entity_type, entity_id, workflow_id, step_order, approver_id) values ('${apr}', 'leave_request', '${rid}', '${wf}', 1, '${U.hr}')`);
      const f = await facts(U.hr, e);
      const annual = await annualArg(e, 20, f.confirmed_through);
      let begun!: () => void;
      const started = new Promise<void>((r) => (begun = r));
      let go!: () => void;
      const gate = new Promise<void>((r) => (go = r));
      const approve = db.asUserCommit(U.hr, async (q) => {
        await q("select now()"); // the approval's transaction (and its now()) begins before the confirmation
        begun();
        await gate;
        await q("select decide_leave_approval($1, 'approved', null)", [apr]);
      });
      await started;
      await sleep(200);
      await confirm(U.hr, e, { annual, token: f.evidence_token, through: f.confirmed_through }); // commits first
      go();
      await approve;
      const c = (await confs(e))[0]!;
      const ded = (await admin(`select created_at, amount_days::float8 as amt from leave_ledger where reference_id = '${rid}' and entry_type = 'deduction'`))[0]!;
      expect(new Date(ded.created_at).getTime()).toBeGreaterThan(new Date(c.boundary_at).getTime()); // before the fix: the transaction start, earlier than the boundary
      expect(await net(e)).toBe(18);
      const after = await facts(U.hr, e);
      expect([Number(after.annual.future_deducted_days), Number(after.annual.figure_as_of_date)]).toEqual([2, 20]);
    });

    it("lock order is the same for every writer: a manual reversal, an approval and a confirmation run together without a deadlock", async () => {
      const e = await employee("par4", { annual: 10 });
      const rid = await approved(e, addDays(today, 40), addDays(today, 40), 1);
      const ded = (await admin(`select id from leave_ledger where reference_id = '${rid}' and entry_type = 'deduction'`))[0]!.id;
      const f = await facts(U.hr, e);
      const annual = await annualArg(e, 9, f.confirmed_through);
      const results = await Promise.allSettled([
        db.asUserCommit(U.hr, async (q) => q("insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by) values ($1, 'annual', current_date, 'reversal', 0.5, 'manual_correction', $2, $3, $4)", [e, rid, ded, U.hr])),
        confirm(U.hr, e, { annual, token: f.evidence_token, through: f.confirmed_through, reason: "race" }),
        db.asUserCommit(U.hr, async (q) => q("insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ($1, 'annual', current_date, 'adjustment', 1, 'manual_adjustment', $2)", [e, U.hr])),
      ]);
      for (const r of results) if (r.status === "rejected") expect(String((r.reason as Error).message)).not.toMatch(/deadlock/i);
    });
  });

  // =====================================================================================================================================================================
  // 2c/2d. The entitlement basis: the database's own number, bound to the evidence at preview, consumed once
  // =====================================================================================================================================================================
  describe("entitlement basis (2c, 2d)", () => {
    it("PL example: constant full-time contract from 1 March 2025, confirmed through 1 January 2026: the real calculator gives 22 + 26 = 48 and the confirmation accepts it", async () => {
      expect(computeAnnualLeaveEntitlementToDate({ countryCode: "PL", hireDate: "2025-03-01", asOfDate: "2026-01-01", fteFractionHistory: [{ effectiveFrom: "2025-03-01", fteFraction: 1 }] })).toBe(48);
      const e = await employee("pl48", { country: "PL", hire: "2025-03-01" });
      await contract(e, "2025-03-01", 1);
      if (hasBasis) expect(Number((await admin(`select lbc_entitlement_to_date('${e}', '2026-01-01') as v`))[0]!.v)).toBe(48); // the database agrees with the calculator
      const through = "2026-01-01";
      expect((await facts(U.hr, e, through)).annual.reconstructable).toBe(true);
      const r = await confirm(U.hr, e, { annual: await annualArg(e, 20, through), through });
      expect(Number(r.annual.posted_delta)).toBe(20);
      expect(Number(r.annual.resulting_balance)).toBe(20);
      const conf = (await admin(`select entitlement_covered::float8 as cov, grant_due::float8 as g from leave_balance_confirmations where employee_id = '${e}'`))[0]!;
      expect(conf).toEqual({ cov: 48, g: 0 });
      // the follow-up run: only what is earned AFTER the confirmed date and not covered; a missed/duplicate row cannot re-grant 22 or 26
      const entNow = computeAnnualLeaveEntitlementToDate({ countryCode: "PL", hireDate: "2025-03-01", asOfDate: todayPL, fteFractionHistory: [{ effectiveFrom: "2025-03-01", fteFraction: 1 }] })!;
      const delta = confirmedAnnualAccrualDelta({ entitlementToDate: entNow, entitlementCovered: 48, grantsAfterBoundary: 0, netBalance: 20, maxBalanceDays: null });
      expect(delta).toBe(Math.max(0, entNow - 48));
      if (hasBasis) {
        await admin(`insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at) values ('${id()}', 'PL', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now()) on conflict do nothing`);
        await setSwitch("leave_accrual", true);
        try {
          const ev = (await admin(`select hire_date::text as h, country_code as c, lbc_fte_signature(id) as sig, lbc_active_leave_policy_id(country_code, current_date) as pol from employees where id = '${e}'`))[0]!;
          const conf0 = (await confs(e))[0]!.id;
          const row = { employee_id: e, leave_type_code: "annual", amount_days: delta > 0 ? delta : 5, txn_date: todayPL, idempotency_key: `accrual:${e}:annual:${todayPL.slice(0, 7)}`, max_balance_days: null, expected_confirmation_id: conf0, expected_grants: 0, entitlement_to_date: entNow,
            expected_hire_date: ev.h, expected_country: ev.c, expected_fte_signature: ev.sig, expected_policy_version_id: ev.pol };
          const out = (await admin(`select leave_accrual_post_batch('${id()}', '${JSON.stringify([row])}'::jsonb) as v`))[0]!.v.rows[0] as Row;
          if (delta > 0) expect(out).toMatchObject({ outcome: "posted", amount_posted: delta });
          else expect(out).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/nothing is owed/i) });
        } finally {
          await setSwitch("leave_accrual", false);
        }
      }
    });

    it("the caller cannot invent the entitlement: a wrong covered figure or grant is refused when the basis is issued, so no later accrual or joining grant can come from it", async () => {
      if (!hasBasis) return;
      const e = await employee("inc", { country: "PL", hire: "2025-03-01" });
      await contract(e, "2025-03-01", 1);
      const issue = (cov: string, grant: string, mode = "imported_balance", through = "2026-01-01") => admin(`select lbc_issue_entitlement_basis('${U.hr}', '${e}', '${through}', '${mode}', ${cov}, ${grant}, '{}'::jsonb, null)`);
      for (const bad of ["22", "26", "47.99", "49", "0", "999", "-1"]) await expect(issue(bad, "0")).rejects.toThrow(/do not match the policy calculation|violates check/i);
      await expect(issue("48", "5")).rejects.toThrow(/Only a fresh start/i);
      await expect(issue("48", "48", "fresh_start")).rejects.toThrow(/joining date/i); // a fresh start only on the hire date
      await expect(issue("null", "0")).rejects.toThrow(/entitlement basis \(or the reason/i);
      // AE: a new starter's joining-date grant can only be what the calculator gives (0 on day one), never an invented 5
      const ae = await employee("joinAE", { hire: today, created: new Date().toISOString() });
      await expect(admin(`select lbc_issue_entitlement_basis('${U.hr}', '${ae}', '${today}', 'fresh_start', 0, 5, '{}'::jsonb, null)`)).rejects.toThrow(/joining date must equal/i);
      expect((await admin(`select count(*)::int as c from leave_entitlement_bases where employee_id in ('${e}', '${ae}')`))[0]!.c).toBe(0);
    });

    it("who may issue and use it: the issuing function is service-role only, HR must be active HR of THAT company, the table is unreadable, and a direct confirm without a basis (or with someone else's) is refused", async () => {
      if (!hasBasis) return;
      const e = await employee("who", { annual: 3 });
      const sql = `select lbc_issue_entitlement_basis('${U.hr}', '${e}', '${today}', 'imported_balance', 60, 0, '{}'::jsonb, null)`;
      const cov = Number((await admin(`select lbc_entitlement_to_date('${e}', '${today}') as v`))[0]!.v);
      const ok = `select lbc_issue_entitlement_basis($1, $2, '${today}', 'imported_balance', ${cov}, 0, '{}'::jsonb, null)`;
      await expect(db.asUser(U.hr, async (q) => q(ok, [U.hr, e]))).rejects.toThrow(/permission denied/i);
      await expect(db.asUser(null, async (q) => q(ok, [U.hr, e]))).rejects.toThrow(/permission denied/i);
      expect((await db.asUser(U.hr, async (q) => q("select * from leave_entitlement_bases"))).rows).toHaveLength(0); // RLS and no policy: nothing is visible to any API role
      await expect(db.asUser(U.hr, async (q) => q("insert into leave_entitlement_bases (employee_id, company_id, issued_by, confirmed_through, mode, entitlement_covered, hire_date, country_code, fte_signature, expires_at) values ($1, $2, $3, current_date, 'imported_balance', 1, current_date, 'AE', 'x', now() + interval '1 hour')", [e, CO.a, U.hr]))).rejects.toThrow(/permission denied|row-level security/i);
      for (const actor of [U.hrB, U.hrInactive, U.emp, USR.who!, id()]) await expect(admin(ok.replace("$1", `'${actor}'`).replace("$2", `'${e}'`))).rejects.toThrow(/Only HR Admin of this employee's company/);
      // service role (where the platform has it) is the one that may call it
      expect((await admin(`select has_function_privilege('service_role', 'public.lbc_issue_entitlement_basis(uuid,uuid,date,text,numeric,numeric,jsonb,text)', 'execute') as v`))[0]!.v).toBe(true);
      expect(sql).toBeTruthy();
      const f = await facts(U.hr, e);
      await expect(confirm(U.hr, e, { annual: { figure: 3, mode: "imported_balance", entitlement_covered: 60, grant_due: 0, basis: {} } })).rejects.toThrow(/basis is missing/i);
      const other = await employee("who2", { annual: 3 });
      const foreign = await annualArg(other, 3, f.confirmed_through);
      await expect(confirm(U.hr, e, { annual: foreign })).rejects.toMatchObject({ code: "40001", message: expect.stringMatching(/does not belong/) });
      const wrongDate = await annualArg(e, 3, addDays(today, -1));
      await expect(confirm(U.hr, e, { annual: wrongDate })).rejects.toMatchObject({ code: "40001" });
      expect(await confs(e)).toHaveLength(0);
    });

    it("recheck at save: a changed hire date, country, contract history, leave policy, an expired or already-used preview are refused with 'preview again'; a retry of the SAME frozen preview replays", async () => {
      if (!hasBasis) return;
      const changed = /changed since you previewed\. Preview again\./;
      const rejects = async (key: string, mutate: string, undo: string, msg: RegExp, opts: { country?: string; hire?: string } = {}) => {
        const e = await employee(key, { annual: 10, ...opts });
        const f = await facts(U.hr, e);
        const annual = await annualArg(e, 10, f.confirmed_through);
        await admin(mutate.replace(/EMP/g, e));
        try {
          await expect(confirm(U.hr, e, { annual, token: undefined, through: f.confirmed_through })).rejects.toMatchObject({ code: "40001", message: expect.stringMatching(msg) });
        } finally {
          await admin(undo.replace(/EMP/g, e));
        }
        expect(await confs(e)).toHaveLength(0);
        expect(await net(e)).toBe(10);
      };
      await rejects("chHire", `update employees set hire_date = '2023-06-01' where id = 'EMP'`, `update employees set hire_date = '2024-01-01' where id = 'EMP'`, changed);
      await rejects("chFte", `insert into employment_contracts (employee_id, contract_type, start_date, version_no, is_current, fte_fraction, created_by) values ('EMP', 'permanent', '2025-01-01', 901, true, 0.5, '${U.hr}')`, `delete from employment_contracts where employee_id = 'EMP'`, changed);
      await rejects("chExpire", `update leave_entitlement_bases set expires_at = now() - interval '1 minute' where employee_id = 'EMP'`, `select 1`, /older than 15 minutes\. Preview again\./);
      await rejects("chUsed", `update leave_entitlement_bases set consumed_at = now() where employee_id = 'EMP'`, `select 1`, /already used\. Preview again\./);
      // policy: another version of the active country policy takes over
      const e = await employee("chPol", { annual: 10 });
      const f = await facts(U.hr, e);
      const annual = await annualArg(e, 10, f.confirmed_through);
      const v2 = id();
      await admin(`update policy_versions set status = 'superseded' where id = '${POLICY}'; insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at) values ('${v2}', 'AE', 'leave_rules', 2, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now())`).catch(() => undefined);
      const flipped = (await admin(`select lbc_active_leave_policy_id('AE', current_date) as v`))[0]!.v !== POLICY;
      try {
        if (flipped) await expect(confirm(U.hr, e, { annual, through: f.confirmed_through })).rejects.toMatchObject({ code: "40001", message: expect.stringMatching(changed) });
      } finally {
        await admin(`update policy_versions set status = 'superseded' where id = '${v2}'; update policy_versions set status = 'active' where id = '${POLICY}'`).catch(() => undefined);
      }
      // the same frozen preview, sent twice with the same key: one confirmation, the second is a replay; a NEW key with the consumed basis is refused
      const e2 = await employee("retry", { annual: 10 });
      const f2 = await facts(U.hr, e2);
      const frozen = await annualArg(e2, 12, f2.confirmed_through);
      const key = id();
      const first = await confirm(U.hr, e2, { annual: frozen, token: f2.evidence_token, key, reason: "QA" });
      const again = await confirm(U.hr, e2, { annual: frozen, token: f2.evidence_token, key, reason: "QA" });
      expect([first.replayed, again.replayed]).toEqual([false, true]);
      expect(again.annual.confirmation_id).toBe(first.annual.confirmation_id);
      expect(await net(e2)).toBe(12);
    });

    it("a direct call can set the remaining balance but cannot move the entitlement: confirmed AE employee 18 -> 48 and the 46 variant (two days used) post as before", async () => {
      // AE hired 2024-01-01: 30 a year from the 12th completed month; at today's date the entitlement is the calculator's number
      const e = await employee("ae48", { annual: 18, opening: true });
      const through = today;
      const r = await confirm(U.hr, e, { annual: await annualArg(e, 18, through) });
      expect(Number(r.annual.posted_delta)).toBe(0);
      const covered = Number((await admin(`select entitlement_covered::float8 as v from leave_balance_confirmations where employee_id = '${e}'`))[0]!.v);
      expect(covered).toBe(computeAnnualLeaveEntitlementToDate({ countryCode: "AE", hireDate: "2024-01-01", asOfDate: through })!);
      // the later month: 30 more earned after the confirmed date, none covered; 48 = 18 remaining + 30; two days used in between leave 46
      const delta = confirmedAnnualAccrualDelta({ entitlementToDate: covered + 30, entitlementCovered: covered, grantsAfterBoundary: 0, netBalance: 18, maxBalanceDays: null });
      expect(18 + delta).toBe(48);
      expect(18 - 2 + delta).toBe(46);
    });
  });

  // =====================================================================================================================================================================
  // 1c. Facts: the fresh shortcut is not offered twice, the employee message matches the planner
  // =====================================================================================================================================================================
  describe("facts (1c, 4)", () => {
    it("UAE 0/0 starter who saved without ledger rows: the facts no longer offer the fresh shortcut, and a correction works", async () => {
      const e = await employee("zero", { hire: today, created: new Date().toISOString() });
      const f = await facts(U.hr, e);
      expect(f.annual.fresh_start_allowed).toBe(true);
      expect(f.recovery.fresh_zero_allowed).toBe(true);
      const r = await confirm(U.hr, e, { annual: await annualArg(e, 0, f.confirmed_through, "fresh_start"), recovery: { figure: 0 } });
      expect(Number(r.annual.posted_delta)).toBe(0);
      expect((await admin(`select count(*)::int as c from leave_ledger where employee_id = '${e}'`))[0]!.c).toBe(0);
      const again = await facts(U.hr, e);
      expect(again.annual.fresh_start_allowed).toBe(false); // before the fix: still true, and the repeat was then refused by the RPC
      expect(again.recovery.fresh_zero_allowed).toBe(false);
      expect(again.annual.status).toBe("confirmed");
      // the offered correction (imported balance, a reason) works and keeps the history
      const fix = await confirm(U.hr, e, { annual: await annualArg(e, 5, again.confirmed_through), reason: "Five days carried in from the previous employer" });
      expect(fix.annual.kind).toBe("correction");
      expect(Number(fix.annual.posted_delta)).toBe(5);
      expect(await net(e)).toBe(5);
      expect((await confs(e)).filter((c) => c.leave_kind === "annual").map((c) => c.status)).toEqual(["superseded", "current"]);
    });

    it("pre-existing Recovery history never gets a fresh zero shortcut", async () => {
      const e = await employee("recHist", { comp: 5 });
      expect((await facts(U.hr, e)).recovery.fresh_zero_allowed).toBe(false);
      const c = await employee("recConf", { hire: today, created: new Date().toISOString() });
      await confirm(U.hr, c, { recovery: { figure: 0 } });
      expect((await facts(U.hr, c)).recovery.fresh_zero_allowed).toBe(false);
    });

    it("the employee message follows the planner: a saved confirmation is a stored baseline, not an active job; safe unconfirmed records are flagged; everyone else is held", async () => {
      const text = async (emp: string) => (await facts(U.hr, emp)) as Row;
      await setSwitch("leave_accrual", false);
      // confirmed: baseline wording, says the job is off
      const c = await employee("msgConf", { annual: 4 });
      await confirm(U.hr, c, { annual: await annualArg(c, 4, today) });
      let f = await text(c);
      expect(f.automation_next.annual).toMatch(/stored baseline, not an active job/);
      expect(f.automation_next.annual).toMatch(/switched off by the owner/);
      expect(f.automation_next.annual_job_enabled).toBe(false);
      await setSwitch("leave_accrual", true);
      try {
        f = await text(c);
        expect(f.automation_next.annual).toMatch(/switched on/);
        expect(f.automation_next.annual_job_enabled).toBe(true);
      } finally {
        await setSwitch("leave_accrual", false);
      }
      // unconfirmed new starter (record created on the hire date, no ledger rows): the planner's safe path
      const s = await employee("msgSafe", { hire: today, created: new Date().toISOString() });
      f = await text(s);
      expect(f.annual.safe_unconfirmed_path).toBe(true);
      expect(f.automation_next.annual).toMatch(/may accrue this person without a confirmation/);
      // unconfirmed with grants already recorded and nothing ambiguous: also the planner's valid history
      const g = await employee("msgGrant", { annual: 6 });
      expect((await text(g)).annual.safe_unconfirmed_path).toBe(true);
      // existing staff without any history (record created long after the hire date): held
      const h = await employee("msgHeld", { hire: "2022-01-01" });
      f = await text(h);
      expect(f.annual.safe_unconfirmed_path).toBe(false);
      expect(f.automation_next.annual).toMatch(/^Held: there is no grant history/);
      // an opening balance, and an untagged manual adjustment: held, with their own reason
      const o = await employee("msgOpen", { annual: 18, opening: true });
      f = await text(o);
      expect([f.annual.safe_unconfirmed_path, f.automation_next.annual]).toEqual([false, expect.stringMatching(/^Held: an opening balance is recorded/)]);
      const a = await employee("msgAdj", { adj: 4 });
      f = await text(a);
      expect([f.annual.safe_unconfirmed_path, f.automation_next.annual]).toEqual([false, expect.stringMatching(/^Held: a manual adjustment without a known source/)]);
    });

    it("the posting batch holds an unconfirmed employee whose only rows are deductions, created long after hire (row 81: held as confirmation_pending before any ledger rule is looked at)", async () => {
      if (!hasBasis) return;
      await setSwitch("leave_accrual", true);
      try {
        const e = await employee("heldBatch", { hire: "2022-01-01" });
        await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${e}', 'annual', '2024-03-01', 'deduction', -2, 'leave_request', '${U.hr}')`);
        const ev = (await admin(`select hire_date::text as h, country_code as c, lbc_fte_signature(id) as sig, lbc_active_leave_policy_id(country_code, current_date) as pol from employees where id = '${e}'`))[0]!;
        const row = { employee_id: e, leave_type_code: "annual", amount_days: 2, txn_date: today, idempotency_key: `held:${e}`, max_balance_days: null, expected_confirmation_id: null, expected_ledger_count: 1,
          expected_hire_date: ev.h, expected_country: ev.c, expected_fte_signature: ev.sig, expected_policy_version_id: ev.pol };
        const out = (await admin(`select leave_accrual_post_batch('${id()}', '${JSON.stringify([row])}'::jsonb) as v`))[0]!.v.rows[0] as Row;
        expect(out).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending", reason: expect.stringMatching(/not confirmed yet/) });
        expect(await net(e)).toBe(-2);
      } finally {
        await setSwitch("leave_accrual", false);
      }
    });
  });

  // =====================================================================================================================================================================
  // 4. Batch evidence: stale hire date, country, FTE history, policy and cap are refused at write time
  // =====================================================================================================================================================================
  describe("posting batches re-verify their evidence at write time (4)", () => {
    it("a changed hire date, country, contract history, active policy or policy cap makes the row stale; a row without the evidence is refused; the Recovery expiry re-verifies the country", async () => {
      if (!hasBasis) return;
      await setSwitch("leave_accrual", true);
      await setSwitch("comp_day_expiry", true);
      try {
        const base = async (key: string) => {
          const e = await employee(key, { annual: 18, opening: true });
          const f = await facts(U.hr, e);
          const r = await confirm(U.hr, e, { annual: await annualArg(e, 18, f.confirmed_through), token: f.evidence_token });
          const ev = (await admin(`select hire_date::text as h, country_code as c, lbc_fte_signature(id) as sig, lbc_active_leave_policy_id(country_code, current_date) as pol from employees where id = '${e}'`))[0]!;
          const covered = Number((await admin(`select entitlement_covered::float8 as v from leave_balance_confirmations where id = '${r.annual.confirmation_id}'`))[0]!.v);
          const row = (o: Row = {}) => ({ employee_id: e, leave_type_code: "annual", amount_days: 5, txn_date: today, idempotency_key: `k:${e}:${id()}`, max_balance_days: null, expected_confirmation_id: r.annual.confirmation_id, expected_grants: 0, entitlement_to_date: covered + 30,
            expected_hire_date: ev.h, expected_country: ev.c, expected_fte_signature: ev.sig, expected_policy_version_id: ev.pol, ...o });
          return { e, row };
        };
        const run = async (rows: Row[]) => ((await admin(`select leave_accrual_post_batch('${id()}', '${JSON.stringify(rows)}'::jsonb) as v`))[0]!.v.rows as Row[]);
        const b = await base("bs1");
        expect((await run([b.row()]))[0]).toMatchObject({ outcome: "posted" });
        const b2 = await base("bs2");
        await admin(`update employees set hire_date = '2023-12-01' where id = '${b2.e}'`);
        expect((await run([b2.row()]))[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/hire date changed/) });
        await admin(`update employees set hire_date = '2024-01-01' where id = '${b2.e}'`);
        await admin(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, is_current, fte_fraction, created_by) values ('${b2.e}', 'permanent', '2024-01-01', 701, true, 0.8, '${U.hr}')`);
        expect((await run([b2.row()]))[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/contract \(FTE\) history changed/) });
        const b3 = await base("bs3");
        await admin(`update policy_leave_types set max_balance_days = 100 where policy_version_id = '${POLICY}' and leave_type_code = 'annual'`);
        try {
          expect((await run([b3.row({ max_balance_days: null })]))[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/balance cap changed/) });
          expect((await run([b3.row({ max_balance_days: 100, idempotency_key: `cap:${b3.e}` })]))[0]).toMatchObject({ outcome: "posted" });
        } finally {
          await admin(`update policy_leave_types set max_balance_days = null where policy_version_id = '${POLICY}' and leave_type_code = 'annual'`);
        }
        const b4 = await base("bs4");
        expect((await run([b4.row({ expected_policy_version_id: id() })]))[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/leave policy changed/) });
        expect((await run([b4.row({ expected_country: "SA" })]))[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/country changed/) });
        const bare = b4.row();
        delete (bare as Row).expected_fte_signature;
        expect((await run([bare]))[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/does not carry/) });
        expect(await net(b2.e)).toBe(18);
        // Recovery expiry: the country is part of the evidence
        const rc = await employee("bsRec", { comp: 3 });
        await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${rc}', '2024-02-01', 'earned', 2, 'holiday_worked', '2024-06-01', '${U.hr}')`);
        const credit = (await admin(`select id from comp_day_ledger where employee_id = '${rc}' and source = 'holiday_worked'`))[0]!.id;
        const exp = async (o: Row) => ((await admin(`select comp_expiry_post_batch('${id()}', '${JSON.stringify([{ employee_id: rc, credit_id: credit, days: 2, txn_date: today, idempotency_key: `x:${id()}`, ...o }])}'::jsonb) as v`))[0]!.v.rows as Row[])[0]!;
        expect(await exp({ expected_country: "PL" })).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/country changed/) });
        expect(await exp({})).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/does not carry the country/) });
        // row 81: an expiry is posted only for a person whose Recovery balance HR has confirmed
        expect(await exp({ expected_country: "AE" })).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
        await confirm(U.hr, rc, { recovery: { figure: Number((await admin(`select comp_day_spendable('${rc}') as v`))[0]!.v) } });
        expect(await exp({ expected_country: "AE" })).toMatchObject({ outcome: "posted" });
      } finally {
        await setSwitch("leave_accrual", false);
        await setSwitch("comp_day_expiry", false);
      }
    });
  });

  // =====================================================================================================================================================================
  // 3. Recovery: 25 + 5 undated, later 3 valid / 2 lapsed
  // =====================================================================================================================================================================
  describe("Recovery classification (3)", () => {
    async function setup(key: string, spend = 0) {
      const e = await employee(key, { comp: 25 });
      await confirm(U.hr, e, { recovery: { figure: 30, acknowledge_unclassified: true }, reason: "Five imported days with no dates" });
      if (spend > 0) await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, created_by) values ('${e}', '${today}', 'redeemed', ${-spend}, 'leave_request', '${U.hr}')`);
      const credit = (await compRows(e)).find((x) => x.source === "unclassified_confirmation")!.id as string;
      return { e, credit };
    }
    const preview = (e: string, credit: string, parts: unknown) => db.asUser(U.hr, async (q) => (await q("select hr_preview_recovery_classification($1, $2, $3::jsonb) as v", [e, credit, JSON.stringify(parts)])).rows[0].v as Row);
    const classify = async (e: string, credit: string, parts: unknown, token: string, key = id(), reason: string | null = "Found in the paper register") => {
      // the preview's pieces echoed back per part as reviewed (what the web does); a part the database refused carries none
      const pv = await preview(e, credit, parts);
      const sent = (parts as Row[]).map((p, i) => {
        const piece = (pv.pieces as Row[]).find((x) => x.part === i + 1);
        return piece ? { ...p, reviewed: { days: piece.days, earned_date: piece.earned_date, expiry_date: piece.expiry_date, lapsed: piece.lapsed } } : p;
      });
      return db.asUserCommit(U.hr, async (q) => (await q("select hr_classify_recovery_credit($1, $2, $3::jsonb, $4, $5, $6) as v", [e, credit, JSON.stringify(sent), reason, token, key])).rows[0].v as Row);
    };
    const parts = () => [{ days: 3, earned_date: addDays(today, -10), note: "register p3" }, { days: 2, earned_date: addDays(today, -200), note: "register p9" }];

    it("25 undated + 5 undated: 30 before, 28 immediately after (3 valid, 2 lapsed with an explicit acknowledgement), 28 after the sweep and after a retry, no duplicate entries", async () => {
      const { e, credit } = await setup("rc1");
      expect(await spendable(e)).toBe(30);
      const p = parts();
      // preview without acknowledgement: names the lapsed part and what the sweep will record, and does not change anything
      const p0 = await preview(e, credit, p);
      expect(p0.valid).toBe(false);
      expect(p0.pieces.map((x: Row) => x.needs_acknowledge_lapsed)).toEqual([false, true]);
      expect([Number(p0.spendable_before), Number(p0.spendable_after), Number(p0.lapsing_days), p0.needs_acknowledgement]).toEqual([30, 28, 2, true]);
      expect(p0.later_sweep).toHaveLength(1);
      expect(p0.later_sweep[0].records).toMatch(/records an expiry of 2 day\(s\)/);
      const ack = [p[0], { ...p[1], acknowledge_lapsed: true }];
      const p1 = await preview(e, credit, ack);
      expect([p1.valid, Number(p1.spendable_after)]).toEqual([true, 28]);
      const token = p1.evidence_token as string;
      const before = await compRows(e);
      // the DB rechecks per part on save: no acknowledgement, a declined one, an acknowledgement on the part that has NOT expired, or a stringly "true" are all refused
      await expect(classify(e, credit, p, token)).rejects.toThrow(/Part 2 expired on/);
      await expect(classify(e, credit, [p[0], { ...p[1], acknowledge_lapsed: false }], token)).rejects.toThrow(/Part 2 expired on/);
      await expect(classify(e, credit, [p[0], { ...p[1], acknowledge_lapsed: "true" }], token)).rejects.toThrow(/Part 2 expired on/);
      await expect(classify(e, credit, [{ ...p[0], acknowledge_lapsed: true }, { ...p[1], acknowledge_lapsed: true }], token)).rejects.toThrow(/Part 1 has not expired[\s\S]*needs no acknowledgement/);
      expect(await compRows(e)).toEqual(before);
      // a stale preview: anything posted since makes the token stale, nothing is written
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${e}', '${today}', 'earned', 1, 'holiday_worked', '${addDays(today, 100)}', '${U.hr}')`);
      await expect(classify(e, credit, ack, token)).rejects.toMatchObject({ code: "40001" });
      await admin(`delete from comp_day_ledger where employee_id = '${e}' and source = 'holiday_worked'`).catch(() => undefined);
    });

    it("the saved classification: 30 -> 28 immediately, still 28 after the sweep posts the lapsed part, and a retry or a second sweep posts nothing more", async () => {
      const { e, credit } = await setup("rc2");
      const p = parts();
      const ack = [p[0], { ...p[1], acknowledge_lapsed: true }];
      const token = (await preview(e, credit, ack)).evidence_token as string;
      const key = id();
      const r = await classify(e, credit, ack, token, key);
      expect([Number(r.classified_days), Number(r.lapsing_days), Number(r.spendable_before), Number(r.spendable_after)]).toEqual([5, 2, 30, 28]);
      expect(await spendable(e)).toBe(28);
      const rows = await compRows(e);
      expect(rows.filter((x) => x.source === "classified_recovery").map((x) => x.days).sort()).toEqual([2, 3]);
      expect(rows.find((x) => x.entry_type === "reversal")).toMatchObject({ days: -5, reversal_of_id: credit });
      expect(rows.reduce((s, x) => s + x.days, 0)).toBe(30); // -5 + 3 + 2: nothing duplicated
      // retry of the same request (a double click or a lost response): a replay, no new rows
      const retry = await classify(e, credit, ack, token, key);
      expect(retry.replayed).toBe(true);
      expect((await compRows(e)).length).toBe(rows.length);
      // the sweep (owner's switch ON) records the 2 lapsed days; spendable stays 28; a second sweep with the same key is a duplicate and a new key finds nothing lapsed
      const lapsed = rows.find((x) => x.source === "classified_recovery" && x.days === 2)!;
      await setSwitch("comp_day_expiry", true);
      try {
        const sweep = (k: string) => admin(`select comp_expiry_post_batch('${id()}', '${JSON.stringify([{ employee_id: e, credit_id: lapsed.id, days: 2, txn_date: today, idempotency_key: k, expected_country: "AE" }])}'::jsonb) as v`).then((x) => x[0]!.v.rows[0] as Row).catch((err) => ({ err }));
        if (hasBasis) {
          expect(await sweep(`sweep:${lapsed.id}`)).toMatchObject({ outcome: "posted", amount_posted: 2 });
          expect(await spendable(e)).toBe(28);
          expect(await sweep(`sweep:${lapsed.id}`)).toMatchObject({ outcome: "duplicate" });
          expect(await sweep(`sweep2:${lapsed.id}`)).toMatchObject({ outcome: "stale" });
          expect(await spendable(e)).toBe(28);
          expect((await compRows(e)).filter((x) => x.entry_type === "expired")).toHaveLength(1);
        }
      } finally {
        await setSwitch("comp_day_expiry", false);
      }
      // the Annual confirmation stays available independently of the Recovery review state
      const a = await confirm(U.hr, e, { annual: await annualArg(e, 0, today) });
      expect(a.annual.status).toBe("confirmed");
    });

    it("partial usage: only the REMAINING units of the credit are classified, and the original undated rights of the opening 25 are untouched", async () => {
      const { e, credit } = await setup("rc3", 27); // 27 spent: the 25 opening days first, then 2 of the 5
      expect(await spendable(e)).toBe(3);
      const p = [{ days: 2, earned_date: addDays(today, -5) }, { days: 1, earned_date: addDays(today, -300), acknowledge_lapsed: true }];
      const wrong = await preview(e, credit, [{ days: 5, earned_date: addDays(today, -5) }]);
      expect(wrong.valid).toBe(false);
      expect(wrong.problems[0]).toMatch(/add up to 5 but 3 day\(s\) remain/);
      const pv = await preview(e, credit, p);
      expect([pv.valid, Number(pv.credit_remaining), Number(pv.spendable_before), Number(pv.spendable_after)]).toEqual([true, 3, 3, 2]);
      const r = await classify(e, credit, p, pv.evidence_token as string);
      expect([Number(r.classified_days), Number(r.spendable_after)]).toEqual([3, 2]);
      const opening = (await compRows(e)).find((x) => x.source === "opening_balance")!;
      expect([opening.days, opening.expiry]).toEqual([25, null]);
      expect(await spendable(e)).toBe(2);
    });

    it("limits: Annual and Recovery figures are 0..400 in the database too, so the form and action can be aligned to 400", async () => {
      const e = await employee("lim", { comp: 1 });
      await expect(confirm(U.hr, e, { recovery: { figure: 401 } })).rejects.toThrow(/between 0 and 400/);
      await expect(confirm(U.hr, e, { annual: await annualArg(e, 401, today) })).rejects.toThrow(/between 0 and 400/);
      const ok = await confirm(U.hr, e, { annual: await annualArg(e, 400, today), reason: "QA" });
      expect(Number(ok.annual.resulting_balance)).toBe(400);
    });

    it("an impossible reduction names only alternatives that exist: credits from opening/confirmation have none in OS, window credits arrive through Approvals", async () => {
      const e = await employee("red", { comp: 25 });
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${e}', '${addDays(today, -5)}', 'earned', 5, 'holiday_worked', '${addDays(today, 175)}', '${U.hr}')`);
      await expect(confirm(U.hr, e, { recovery: { figure: 28 }, reason: "x" })).rejects.toThrow(/held in 2 credit\(s\)[\s\S]*There is no other screen that reduces these credits/);
      const w = await employee("redWin", { comp: 25 });
      const wid = id();
      await admin(`insert into comp_day_ledger (id, employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, created_by) values ('${wid}', '${w}', '${addDays(today, -5)}', 'earned', 5, 'recovery_window', '${addDays(today, 175)}', 'recovery_credit_request', '${id()}', '${U.hr}')`);
      await expect(confirm(U.hr, w, { recovery: { figure: 28 }, reason: "x" })).rejects.toThrow(/arrives as a request in Approvals/);
    });
  });
});
