import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { stageSecondReview } from "../src/leaveReviewFixtures";
import { computeConfirmationBasis } from "../../domain/src/leaveBalanceConfirmation";

// 20270123001100: the automation switches (OFF by default), run bookkeeping, HR status scoping and the write-time-verified posting batches
// (leave_accrual_post_batch, comp_expiry_post_batch), against real PostgreSQL. FICTIONAL data only. Country AE.
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id() };
const U = { hr: id(), hrB: id(), emp: id() };
const POLICY = id();
const POLICY_PL = id();
const SYSTEM = "00000000-0000-0000-0000-000000000000";

describe("leave automation: switches, statuses and the posting batches", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  let today = "";
  let todayPL = ""; // Warsaw's business date (named zone): Dubai is a calendar day ahead for part of every evening
  let hired = ""; // 30 months before today: exactly two completed years (60 UAE days covered at confirmation) on every run date; the rows below plan for the third year (90)
  const admin = async (text: string) => (await db.seed(text)).rows as Row[];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const addDays = (iso: string, d: number) => new Date(Date.parse(iso + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10);

  async function employee(o: { company?: string; annual?: number; opening?: boolean; comp?: number; country?: string } = {}) {
    n += 1;
    const user = id();
    const emp = id();
    await admin(`insert into auth.users (id, email) values ('${user}', 'aut${n}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values ('${emp}', '${user}', 'AUT${n}', '${o.company ?? CO.a}', '${o.country ?? "AE"}', 'Fictional', 'Person${n}', '${hired}')`);
    if (o.annual !== undefined)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${emp}', 'annual', '${hired}', '${o.opening ? "adjustment" : "accrual"}', ${o.annual}, '${o.opening ? "opening_balance" : "policy_run"}', '${SYSTEM}')`);
    if (o.comp !== undefined)
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${emp}', '${hired}', 'earned', ${o.comp}, 'holiday_worked', null, '${SYSTEM}')`);
    return { emp, user };
  }
  const facts = (uid: string, emp: string) => db.asUser(uid, async (q) => (await q("select hr_leave_balance_facts($1, null) as v", [emp])).rows[0].v as Row);
  /** The basis the web server action would issue (real calculator numbers, protected service-role function). `covered` is kept for old call sites and is NOT used: the entitlement is always the calculator's. */
  async function confirmImported(emp: string, figure: number, _covered?: number, reason: string | null = null) {
    const f = await facts(U.hr, emp);
    const e = (await admin(`select hire_date::text as h, country_code as c from employees where id = '${emp}'`))[0]!;
    const calc = computeConfirmationBasis({ countryCode: e.c, hireDate: e.h, confirmedThrough: f.confirmed_through, mode: "imported_balance" });
    if (!calc.ok) throw new Error(calc.reason);
    const basis = (await admin(`select lbc_issue_entitlement_basis('${U.hr}', '${emp}', '${f.confirmed_through}', 'imported_balance', ${calc.entitlementCovered}, 0, '{}'::jsonb, null) as v`))[0]!.v as Row;
    await stageSecondReview(db, emp, f.confirmed_through, { figure, mode: "imported_balance" }, null); // HR Batch 1: a changed figure needs a second reviewer (fixture stands in for the preparer)
    return db.asUserCommit(U.hr, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v",
      [emp, f.confirmed_through, JSON.stringify({ figure, mode: "imported_balance", basis_id: basis.basis_id }), reason, f.evidence_token, id()])).rows[0].v as Row);
  }
  /** HR confirms the Recovery balance as the shared spendable figure (posts nothing; records the baseline). */
  async function confirmRecovery(emp: string) {
    const f = await facts(U.hr, emp);
    const sp = Number((await admin(`select comp_day_spendable('${emp}') as v`))[0]!.v);
    return db.asUserCommit(U.hr, async (q) => (await q("select hr_confirm_leave_balances($1, $2, null, $3::jsonb, null, $4, $5) as v", [emp, f.confirmed_through, JSON.stringify({ figure: sp }), f.evidence_token, id()])).rows[0].v as Row);
  }
  /** What the planner puts on every Annual row: the evidence it was planned from, read from the same tables the batch re-reads. */
  async function evidenceFor(emp: string) {
    const r = (await admin(`select hire_date::text as h, country_code as c, lbc_fte_signature(id) as sig, lbc_active_leave_policy_id(country_code, current_date) as pol from employees where id = '${emp}'`))[0]!;
    return { expected_hire_date: r.h, expected_country: r.c, expected_fte_signature: r.sig, expected_policy_version_id: r.pol };
  }
  const net = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`))[0]!.v);
  const month = () => today.slice(0, 7);
  const accrual = async (rows: Row[], run = id()) => {
    const full = await Promise.all(rows.map(async (r) => ("expected_hire_date" in r || r.noEvidence ? r : { ...(await evidenceFor(r.employee_id)), ...r })));
    return (await admin(`select leave_accrual_post_batch('${run}', '${JSON.stringify(full)}'::jsonb) as v`))[0]!.v as Row;
  };
  const expiry = async (rows: Row[], run = id()) => {
    const full = await Promise.all(rows.map(async (r) => ("expected_country" in r ? r : { expected_country: (await admin(`select country_code as c from employees where id = '${r.employee_id}'`))[0]?.c ?? "AE", ...r })));
    return (await admin(`select comp_expiry_post_batch('${run}', '${JSON.stringify(full)}'::jsonb) as v`))[0]!.v as Row;
  };
  const setSwitch = (job: string, on: boolean) => admin(`update automation_job_settings set enabled = ${on}, enabled_at = ${on ? "now()" : "null"}, enabled_by = ${on ? "'test'" : "null"} where job_key = '${job}'`);
  const arow = (emp: string, conf: string | null, o: Row = {}) => ({ employee_id: emp, leave_type_code: "annual", amount_days: 30, txn_date: today, idempotency_key: `accrual:${emp}:annual:${month()}`, max_balance_days: null, expected_confirmation_id: conf, expected_grants: 0, entitlement_to_date: 90, ...o });

  beforeAll(async () => {
    await db.setup();
    await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'hr@example.invalid'), ('${U.hrB}', 'hrb@example.invalid'), ('${U.emp}', 'emp@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.emp}', 'employee', '${CO.a}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY_PL}', 'PL', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY_PL}', 'annual', 'Annual Leave', 'monthly_accrual')`);
    today = (await admin(`select (now() at time zone 'Asia/Dubai')::date::text as d`))[0]!.d;
    todayPL = (await admin(`select (now() at time zone 'Europe/Warsaw')::date::text as d`))[0]!.d;
    hired = (await admin(`select ('${today}'::date - interval '30 months')::date::text as d`))[0]!.d;
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  it("automation is OFF by default: both batches refuse every row and write nothing", async () => {
    expect((await admin(`select job_key, enabled from automation_job_settings order by job_key`))).toEqual([{ job_key: "comp_day_expiry", enabled: false }, { job_key: "leave_accrual", enabled: false }]);
    const { emp } = await employee({ annual: 18, opening: true, comp: 5 });
    const conf = (await confirmImported(emp, 18, 60)).annual.confirmation_id as string;
    const before = await admin(`select count(*)::int as c from leave_ledger`);
    const r = await accrual([arow(emp, conf)]);
    expect(r.enabled).toBe(false);
    expect(r.rows[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/switched off/) });
    expect((await admin(`select count(*)::int as c from leave_ledger`))[0]).toEqual(before[0]);
    const e = await expiry([{ employee_id: emp, credit_id: id(), days: 1, txn_date: today, idempotency_key: "x" }]);
    expect(e.rows[0]).toMatchObject({ outcome: "refused" });
  });

  describe("Annual accrual batch", () => {
    let emp = "";
    let conf = "";
    beforeAll(async () => {
      await setSwitch("leave_accrual", true);
      ({ emp } = await employee({ annual: 18, opening: true }));
      conf = (await confirmImported(emp, 18, 60)).annual.confirmation_id as string;
    });

    it("posts only what the confirmed baseline allows, once; a repeat or a concurrent repeat is a duplicate", async () => {
      const row = arow(emp, conf);
      const run = id();
      const r = await accrual([row], run);
      expect(r.counts).toMatchObject({ posted: 1 });
      expect(r.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 30 });
      expect(await net(emp)).toBe(48);
      const ledger = await admin(`select entry_type, amount_days::float8 as a, reference_type, reference_id, created_by, idempotency_key from leave_ledger where idempotency_key = '${row.idempotency_key}'`);
      expect(ledger).toEqual([{ entry_type: "accrual", a: 30, reference_type: "policy_run", reference_id: run, created_by: SYSTEM, idempotency_key: row.idempotency_key }]);
      const again = await accrual([row]);
      expect(again.rows[0]).toMatchObject({ outcome: "duplicate" });
      expect(await net(emp)).toBe(48);
      // two deliveries at the same time (a retried invocation racing the first): one posted at most
      const { emp: e2 } = await employee({ annual: 5, opening: true });
      const c2 = (await confirmImported(e2, 5, 60)).annual.confirmation_id as string;
      const row2 = arow(e2, c2);
      const both = await Promise.all([accrual([row2]), accrual([row2])]);
      expect(both.map((b) => b.rows[0].outcome).sort()).toEqual(["duplicate", "posted"]);
      expect(await net(e2)).toBe(35);
      // grants after the boundary now include the 30: a missed run later in the month cannot re-grant it (nothing is owed any more)
      const next = await accrual([arow(emp, conf, { idempotency_key: `accrual:${emp}:annual:${addDays(today, 40).slice(0, 7)}`, expected_grants: 30, amount_days: 5 })]);
      expect(next.rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/nothing is owed/i) });
      expect(await net(emp)).toBe(48);
    });

    it("two days used after confirmation leave the grant unchanged (46 after the 30 credited)", async () => {
      const { emp: e } = await employee({ annual: 18, opening: true });
      const c = (await confirmImported(e, 18, 60)).annual.confirmation_id as string;
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${e}', 'annual', current_date, 'deduction', -2, 'leave_request', '${SYSTEM}')`);
      const r = await accrual([arow(e, c)]);
      expect(r.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 30 });
      expect(await net(e)).toBe(46);
    });

    it("stale rows are skipped: HR changed the confirmation, or a grant was posted, after the plan was made", async () => {
      const { emp: e } = await employee({ annual: 10, opening: true });
      const c1 = (await confirmImported(e, 10, 60)).annual.confirmation_id as string;
      const c2 = (await confirmImported(e, 11, 60, "Corrected after the paper check")).annual.confirmation_id as string;
      const r1 = await accrual([arow(e, c1)]);
      expect(r1.rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/confirmation changed/i) });
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by, created_at) values ('${e}', 'annual', current_date, 'accrual', 2, 'policy_run', '${SYSTEM}', clock_timestamp())`);
      const r2 = await accrual([arow(e, c2, { expected_grants: 0 })]);
      expect(r2.rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/Grants posted since/i) });
      // the plan recomputed with the new grants: owed = 90 - 60 - 2 = 28; asking for 30 is more than owed
      const r3 = await accrual([arow(e, c2, { expected_grants: 2 })]);
      expect(r3.rows[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/more than the entitlement earned/i) });
      const r4 = await accrual([arow(e, c2, { expected_grants: 2, amount_days: 28 })]);
      expect(r4.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 28 });
      // a plan made on another local date is stale
      const r5 = await accrual([arow(e, c2, { txn_date: addDays(today, -1), idempotency_key: "other-day" })]);
      expect(r5.rows[0]).toMatchObject({ outcome: "stale" });
    });

    // HR Batch 1 (20270126000600: Q02, Session A F8, LEAVE-06): this test used to assert that the 30 days due were cut to 10 to stay under a maximum of 50 (and the
    // next run refused as "at the policy maximum"). That was the reported defect: the balance already held used up the room and suppressed new entitlement.
    // The full entitlement due is posted; the plan must still name the policy's current maximum (a different one is stale).
    it("the policy maximum does not reduce the entitlement due at write time; a plan that names a different maximum is still stale", async () => {
      const { emp: e } = await employee({ annual: 40, opening: true });
      const c = (await confirmImported(e, 40, 60)).annual.confirmation_id as string;
      await admin(`update policy_leave_types set max_balance_days = 50 where policy_version_id = '${POLICY}' and leave_type_code = 'annual'`);
      try {
        const stale = await accrual([arow(e, c, { max_balance_days: null, idempotency_key: `stale-cap:${e}` })]);
        expect(stale.rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/balance cap changed/i) });
        expect(await net(e)).toBe(40);
        const r = await accrual([arow(e, c, { max_balance_days: 50 })]);
        expect(r.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 30, reason: null });
        expect(await net(e)).toBe(70);
      } finally {
        await admin(`update policy_leave_types set max_balance_days = null where policy_version_id = '${POLICY}' and leave_type_code = 'annual'`);
      }
    });

    it("refusals: Recovery is never accrued; an unconfirmed employee is held whatever the ledger looks like (row 81 safeguard); a needs-review confirmation is held too", async () => {
      const { emp: e } = await employee({ annual: 10 });
      const rec = await accrual([arow(e, null, { leave_type_code: "recovery" })]);
      expect(rec.rows[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/Recovery Leave is never accrued/) });
      // unconfirmed, a clean record (an accrual only): row 79 posted this on its safe path; since row 81 it is held (confirmation_pending), with or without the ledger count
      for (const [i, o] of [{ expected_grants: undefined, entitlement_to_date: undefined }, { expected_ledger_count: 1, amount_days: 2.5 }, { expected_ledger_count: 1 }].entries()) {
        const r = await accrual([arow(e, null, { ...o, idempotency_key: `pending-${i}` })]);
        expect(r.rows[0]).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
        expect(r.counts).toMatchObject({ refused: 1, confirmation_pending: 1, posted: 0 });
      }
      expect(await net(e)).toBe(10);
      const { emp: h } = await employee({ annual: 18, opening: true });
      const held = await accrual([arow(h, null, { expected_ledger_count: 1 })]);
      expect(held.rows[0]).toMatchObject({ outcome: "refused", reason_code: "confirmation_pending" });
      // a needs-review confirmation is held too
      const { emp: nr } = await employee({ country: "PL" }); // Poland with no contract history: the calculator (and the database) cannot decide
      const f = await facts(U.hr, nr);
      const nb = (await admin(`select lbc_issue_entitlement_basis('${U.hr}', '${nr}', '${f.confirmed_through}', 'imported_balance', null, 0, '{}'::jsonb, 'No FTE history') as v`))[0]!.v as Row;
      await stageSecondReview(db, nr, f.confirmed_through, { figure: 5, mode: "imported_balance" }, null); // HR Batch 1: a changed figure needs a second reviewer
      const c = (await db.asUserCommit(U.hr, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, null, $4, $5) as v",
        [nr, f.confirmed_through, JSON.stringify({ figure: 5, mode: "imported_balance", basis_id: nb.basis_id }), f.evidence_token, id()])).rows[0].v as Row)).annual.confirmation_id as string;
      const review = await accrual([arow(nr, c, { txn_date: todayPL, idempotency_key: `accrual:${nr}:annual:${todayPL.slice(0, 7)}` })]); // a Polish row carries Poland's business date and month
      expect(review.rows[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/held for review/) });
    });

    it("an injected failure on one row refuses that row only; the others post", async () => {
      const { emp: good } = await employee({ annual: 18, opening: true });
      const { emp: bad } = await employee({ annual: 18, opening: true });
      const cg = (await confirmImported(good, 18, 60)).annual.confirmation_id as string;
      const cb = (await confirmImported(bad, 18, 60)).annual.confirmation_id as string;
      await admin(`create function lva_fail() returns trigger language plpgsql as $$ begin if new.employee_id = '${bad}' and new.entry_type = 'accrual' then raise exception 'injected'; end if; return new; end $$;
        create trigger lva_fail before insert on leave_ledger for each row execute function lva_fail()`);
      try {
        const r = await accrual([arow(bad, cb), arow(good, cg)]);
        expect(r.rows.map((x: Row) => x.outcome)).toEqual(["refused", "posted"]);
        expect(await net(bad)).toBe(18);
        expect(await net(good)).toBe(48);
      } finally {
        await admin(`drop trigger lva_fail on leave_ledger; drop function lva_fail()`);
      }
    });

    it("serialised with a confirmation: a confirmation in flight makes the plan stale, and the batch waits for the employee lock", async () => {
      const { emp: e } = await employee({ annual: 18, opening: true });
      const c1 = (await confirmImported(e, 18, 60)).annual.confirmation_id as string;
      const f = await facts(U.hr, e);
      const bid = (await admin(`select lbc_issue_entitlement_basis('${U.hr}', '${e}', '${f.confirmed_through}', 'imported_balance', 60, 0, '{}'::jsonb, null) as v`))[0]!.v.basis_id as string;
      await stageSecondReview(db, e, f.confirmed_through, { figure: 20, mode: "imported_balance" }, null); // HR Batch 1: a changed figure needs a second reviewer
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const conf = db.asUserCommit(U.hr, async (q) => {
        const v = (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v", [e, f.confirmed_through, JSON.stringify({ figure: 20, mode: "imported_balance", basis_id: bid }), "fix", f.evidence_token, id()])).rows[0].v as Row;
        await gate;
        return v;
      });
      await sleep(300);
      const batch = accrual([arow(e, c1)]);
      for (let i = 0; i < 100; i++) {
        if ((await admin(`select count(*)::int as c from pg_locks where locktype = 'advisory' and not granted`))[0]!.c > 0) break;
        await sleep(50);
      }
      release();
      await conf;
      const r = await batch;
      expect(r.rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/confirmation changed/i) });
      expect(await net(e)).toBe(20); // the confirmation's +2; the batch posted nothing
    });
  });

  describe("Recovery expiry batch", () => {
    beforeAll(async () => {
      await setSwitch("comp_day_expiry", true);
    });
    const lapsed = async (days: number, expiry = addDays(today, -1)) => {
      const { emp } = await employee({ comp: 2 });
      const credit = (await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${emp}', '${addDays(today, -200)}', 'earned', ${days}, 'holiday_worked', '${expiry}', '${SYSTEM}') returning id`))[0]!.id as string;
      await confirmRecovery(emp); // since row 81 an expiry is posted only for a person whose Recovery balance HR has confirmed
      return { emp, credit };
    };
    it("posts exactly the lapsed remainder once; repeats and stale rows post nothing", async () => {
      const { emp, credit } = await lapsed(3);
      expect(Number((await admin(`select comp_day_spendable('${emp}') as v`))[0]!.v)).toBe(2); // the lapsed 3 are not spendable
      const row = { employee_id: emp, credit_id: credit, days: 3, txn_date: today, idempotency_key: `expiry:${credit}` };
      const wrong = await expiry([{ ...row, days: 2, idempotency_key: "w" }]);
      expect(wrong.rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/remaining days/i) });
      const r = await expiry([row]);
      expect(r.rows[0]).toMatchObject({ outcome: "posted", amount_posted: 3 });
      const posted = await admin(`select entry_type, days::float8 as d, reference_type, reference_id, created_by from comp_day_ledger where idempotency_key = 'expiry:${credit}'`);
      expect(posted).toEqual([{ entry_type: "expired", d: -3, reference_type: "comp_day_expiry_sweep", reference_id: credit, created_by: SYSTEM }]);
      expect((await expiry([row])).rows[0]).toMatchObject({ outcome: "duplicate" });
      expect(Number((await admin(`select comp_day_spendable('${emp}') as v`))[0]!.v)).toBe(2);
      expect(Number((await admin(`select lapsed_unswept as v from comp_day_replay('${emp}')`))[0]!.v)).toBe(0);
      // the undated credit and a credit that has not lapsed are never expired
      const live = await lapsed(2, addDays(today, 30));
      expect((await expiry([{ employee_id: live.emp, credit_id: live.credit, days: 2, txn_date: today, idempotency_key: "live" }])).rows[0]).toMatchObject({ outcome: "stale", reason: expect.stringMatching(/not lapsed/) });
      const undated = (await admin(`select id from comp_day_ledger where employee_id = '${live.emp}' and expiry_date is null limit 1`))[0]!.id;
      expect((await expiry([{ employee_id: live.emp, credit_id: undated, days: 2, txn_date: today, idempotency_key: "undated" }])).rows[0]).toMatchObject({ outcome: "stale" });
    });
    it("concurrent deliveries post once", async () => {
      const { emp, credit } = await lapsed(1);
      const row = { employee_id: emp, credit_id: credit, days: 1, txn_date: today, idempotency_key: `expiry:${credit}` };
      const both = await Promise.all([expiry([row]), expiry([row])]);
      expect(both.map((b) => b.rows[0].outcome).sort()).toEqual(["duplicate", "posted"]);
    });
  });

  describe("HR status and automation status are scoped to the caller's own companies", () => {
    it("hr_leave_balance_status lists only the caller's eligible employees; a non-HR caller is refused", async () => {
      const { emp: inB } = await employee({ company: CO.b, annual: 3, opening: true });
      const a = await db.asUser(U.hr, async (q) => (await q("select * from hr_leave_balance_status(null)")).rows as Row[]);
      const b = await db.asUser(U.hrB, async (q) => (await q("select * from hr_leave_balance_status(null)")).rows as Row[]);
      expect(a.every((r) => r.company_id === CO.a)).toBe(true);
      expect(b.map((r) => r.employee_id)).toEqual([inB]);
      expect(a.length).toBeGreaterThan(3);
      // asking for the other company returns nothing
      expect((await db.asUser(U.hr, async (q) => (await q("select * from hr_leave_balance_status($1)", [CO.b])).rows)).length).toBe(0);
      await expect(db.asUser(U.emp, async (q) => q("select * from hr_leave_balance_status(null)"))).rejects.toThrow(/Only HR Admin/);
      await expect(db.asUser(null, async (q) => q("select * from hr_leave_balance_status(null)"))).rejects.toThrow(/permission denied/i);
      // not-eligible employees (terminated, deleted) never appear
      await admin(`update employees set employment_status = 'terminated' where id = '${inB}'`);
      expect((await db.asUser(U.hrB, async (q) => (await q("select * from hr_leave_balance_status(null)")).rows)).length).toBe(0);
    });

    it("hr_leave_automation_status shows enabled, last run and counts for the caller's companies only, and no one else's", async () => {
      await admin(`select automation_record_run('leave_accrual', 'partial', 'Two employees were held', '{"posted": 7, "by_company": {"${CO.a}": {"posted": 2, "held": 1}, "${CO.b}": {"posted": 5, "held": 9}}}'::jsonb)`);
      const sa = await db.asUser(U.hr, async (q) => (await q("select hr_leave_automation_status() as v")).rows[0].v as Row);
      const sb = await db.asUser(U.hrB, async (q) => (await q("select hr_leave_automation_status() as v")).rows[0].v as Row);
      const jobA = sa.jobs.find((j: Row) => j.job_key === "leave_accrual");
      expect(jobA.enabled).toBe(true);
      expect(jobA.last_run).toMatchObject({ outcome: "partial", reason: "Two employees were held", counts: { posted: 2, held: 1 } });
      expect(sb.jobs.find((j: Row) => j.job_key === "leave_accrual").last_run.counts).toEqual({ posted: 5, held: 9 });
      expect(JSON.stringify(sa)).not.toContain(CO.b);
      expect(sa.confirmations.eligible).toBeGreaterThan(0);
      expect(sb.confirmations.eligible).toBe(0); // the only Birch employee was terminated above
      await expect(db.asUser(U.emp, async (q) => q("select hr_leave_automation_status()"))).rejects.toThrow(/Only HR Admin/);
      await expect(db.asUser(null, async (q) => q("select hr_leave_automation_status()"))).rejects.toThrow(/permission denied/i);
      // the unused job has never run
      expect(sa.jobs.find((j: Row) => j.job_key === "comp_day_expiry").last_run).toBeNull();
    });

    it("run bookkeeping validates its input; the switch audit records who flipped it", async () => {
      await expect(admin(`select automation_record_run('nope', 'success', null, '{}')`)).rejects.toThrow(/Unknown automation job/);
      await expect(admin(`select automation_record_run('leave_accrual', 'weird', null, '{}')`)).rejects.toThrow(/Unknown run outcome/);
      await expect(admin(`insert into automation_job_settings (job_key) values ('third')`)).rejects.toThrow();
      await setSwitch("comp_day_expiry", false);
      await setSwitch("comp_day_expiry", true);
      expect((await admin(`select count(*)::int as c from audit_log where table_name = 'automation_job_settings'`))[0]!.c).toBeGreaterThanOrEqual(2);
    });
  });
});
