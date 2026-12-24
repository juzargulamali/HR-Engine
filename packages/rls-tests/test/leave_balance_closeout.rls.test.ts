import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { stageSecondReview } from "../src/leaveReviewFixtures";
import { computeConfirmationBasis } from "../../domain/src/leaveBalanceConfirmation";
import { computeAnnualLeaveEntitlementToDate } from "../../domain/src/annualLeaveEntitlement";

// PR #131 focused closeout (database): findings A1-A5 of the closeout brief, each REPRODUCED on the unfixed rows 77-79 first (evidence in the lead's scratchpad, NOTES-f-wA.md), then fixed in place.
// Real PostgreSQL. FICTIONAL data only. Country AE (Asia/Dubai, Mon-Fri week) unless a test says otherwise.
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id() };
const U = { hr: id(), hr2: id(), hrGlobal: id(), hrB: id(), emp: id() };
const POLICY = id();
const V2 = id();
const VERIFY_SQL = readFileSync(path.resolve(import.meta.dirname, "../../../supabase/manual-sql/lvauto_20_verify_readonly.sql"), "utf8");

describe("PR 131 closeout: confirmation dates, verifier, Recovery dates, basis ownership, replay receipts, AE v2 calendar days", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  // One reference instant. Each country's business date is read in its OWN named time zone: Dubai and Warsaw differ by a calendar day for part of every evening, and Warsaw's offset changes with daylight saving.
  const NOW = Date.now();
  let today = new Date(NOW).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
  let todayPL = new Date(NOW).toLocaleDateString("en-CA", { timeZone: "Europe/Warsaw" });
  const admin = async (text: string) => (await db.seed(text)).rows as Row[];
  const addDays = (iso: string, d: number) => new Date(Date.parse(iso + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10);
  const USR: Record<string, string> = {};
  const EMP: Record<string, string> = {};

  async function employee(key: string, o: { company?: string; country?: string; hire?: string; created?: string; annual?: number; comp?: number } = {}) {
    n += 1;
    USR[key] = id();
    EMP[key] = id();
    const hire = o.hire ?? "2024-01-01";
    await admin(`insert into auth.users (id, email) values ('${USR[key]}', 'co${n}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, created_at)
      values ('${EMP[key]}', '${USR[key]}', 'CO${n}', '${o.company ?? CO.a}', '${o.country ?? "AE"}', 'Fictional', 'Person${n}', '${hire}', ${o.created ? `'${o.created}'` : "now()"})`);
    // ledger rows are dated in the past on purpose (created_at = hire date): a past confirmation date is only reconstructable when nothing else was recorded after it
    if (o.annual !== undefined)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by, created_at) values ('${EMP[key]}', 'annual', '${hire}', 'accrual', ${o.annual}, 'policy_run', '${U.hr}', '${hire}T08:00:00Z')`);
    if (o.comp !== undefined)
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, created_by) values ('${EMP[key]}', '${hire}', 'earned', ${o.comp}, 'opening_balance', 'manual_adjustment', '${U.hr}')`);
    return EMP[key]!;
  }
  const contract = (emp: string, start: string, fte: number) =>
    admin(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, is_current, fte_fraction, created_by) values ('${emp}', 'permanent', '${start}', ${n + 100}, true, ${fte}, '${U.hr}')`);

  const facts = (uid: string | null, emp: string, d: string | null = null) => db.asUser(uid, async (q) => (await q("select hr_leave_balance_facts($1, $2) as v", [emp, d])).rows[0].v as Row);
  /** The entitlement basis exactly as the protected server path issues it (real calculator numbers), issued FOR `actor` (default the first HR). */
  async function basisFor(emp: string, through: string, mode: "imported_balance" | "fresh_start", actor: string = U.hr) {
    const e = (await admin(`select hire_date::text as h, country_code as c from employees where id = '${emp}'`))[0]!;
    const cs = await admin(`select start_date::text as s, fte_fraction::float8 as f from employment_contracts where employee_id = '${emp}'`);
    const calc = computeConfirmationBasis({ countryCode: e.c, hireDate: e.h, confirmedThrough: through, mode, fteFractionHistory: cs.map((c) => ({ effectiveFrom: c.s, fteFraction: c.f })) });
    if (!calc.ok) throw new Error("fixture: calculator blocked: " + calc.reason);
    const r = await admin(`select lbc_issue_entitlement_basis('${actor}', '${emp}', '${through}', '${mode}', ${calc.entitlementCovered}, ${calc.grantDue}, '{}'::jsonb, null) as v`);
    return (r[0]!.v as Row).basis_id as string;
  }
  const annualArg = async (emp: string, figure: number, through: string, mode: "imported_balance" | "fresh_start" = "imported_balance", actor: string = U.hr) => ({ figure, mode, basis_id: await basisFor(emp, through, mode, actor) });

  /** What the web echoes back from the preview, per Recovery part (days and the EFFECTIVE earned and expiry dates). Derived here with the real window rule, independent of the preview function. */
  async function reviewedParts(emp: string, rows: Row[], through: string = today) {
    const out: Row[] = [];
    for (const r of rows) {
      let expiry: string | null = r.expiry_date ?? null;
      if (!expiry) {
        const w = (await admin(`select (lbc_recovery_expiry('${emp}', '${r.earned_date}')->>'days')::int as d`))[0]!.d as number;
        expiry = addDays(r.earned_date, w);
      }
      out.push({ ...r, reviewed: { days: r.days, earned_date: r.earned_date ?? null, expiry_date: expiry, lapsed: expiry <= through } });
    }
    return out;
  }
  type Args = { through?: string | null; annual?: Row | null; recovery?: Row | null; reason?: string | null; token?: string; key?: string };
  async function confirm(uid: string | null, emp: string, a: Args) {
    const f = await facts(uid, emp, a.through ?? null);
    const through = a.through ?? f.confirmed_through;
    await stageSecondReview(db, emp, through, a.annual, a.recovery); // HR Batch 1: a changed figure needs a second reviewer (fixture stands in for the preparer)
    return db.asUserCommit(uid, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7) as v",
      [emp, through, a.annual ? JSON.stringify(a.annual) : null, a.recovery ? JSON.stringify(a.recovery) : null, a.reason ?? null, a.token ?? f.evidence_token, a.key ?? id()])).rows[0].v as Row);
  }
  const net = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`))[0]!.v);
  const counts = async (emp: string) => (await admin(`select (select count(*)::int from leave_ledger where employee_id='${emp}') as l, (select count(*)::int from comp_day_ledger where employee_id='${emp}') as c, (select count(*)::int from leave_balance_confirmations where employee_id='${emp}') as f, (select count(*)::int from recovery_credit_classifications where employee_id='${emp}') as k`))[0]!;
  const compRows = (emp: string) => admin(`select id, entry_type, days::float8 as days, source, expiry_date::text as expiry, txn_date::text as txn from comp_day_ledger where employee_id='${emp}' order by created_at, id`);
  const spendable = async (emp: string) => Number((await admin(`select comp_day_spendable('${emp}') as v`))[0]!.v);
  /** The owner verifier, run as the owner would (read-only), returning the value of one numbered check. */
  async function verifierRow(rowNo: number): Promise<string> {
    const rows = await admin(VERIFY_SQL);
    const r = rows.find((x) => Number(x.row_no) === rowNo);
    if (!r) throw new Error("verifier row " + rowNo + " missing");
    return String(r.value);
  }
  const nonOk = async () => (await admin(VERIFY_SQL)).filter((x) => x.kind === "check" && !/^OK/.test(String(x.value))).map((x) => `${x.row_no}: ${x.what}`);

  beforeAll(async () => {
    await db.setup();
    await admin(`insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ('${U.hr}', 'hr@example.invalid'), ('${U.hr2}', 'hr2@example.invalid'), ('${U.hrGlobal}', 'hrg@example.invalid'), ('${U.hrB}', 'hrb@example.invalid'), ('${U.emp}', 'emp@example.invalid');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hr2}', 'hr_admin', '${CO.a}'), ('${U.hrGlobal}', 'hr_admin', null), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.emp}', 'employee', '${CO.a}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${POLICY}', 'AE', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${POLICY}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${POLICY}', 'recovery', 'Recovery Leave', 'annual_grant');
      update policy_versions set effective_to = '2026-02-28' where id = '${POLICY}';`);
    // AE version 2 (calendar days, March 2026 only, used by the weekend tests) and version 3 (the same rules as version 1 again) from April 2026: every other test sees the same policy as before
    const v3 = id();
    await admin(`insert into policy_versions (id, country_code, policy_type, version_no, effective_from, effective_to, status, payload, created_by, approved_by, approved_at) values
        ('${V2}', 'AE', 'leave_rules', 2, '2026-03-01', '2026-03-31', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${U.hr}', '${U.hr}', now()),
        ('${v3}', 'AE', 'leave_rules', 3, '2026-04-01', null, 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${V2}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${v3}', 'annual', 'Annual Leave', 'monthly_accrual'), ('${v3}', 'recovery', 'Recovery Leave', 'annual_grant')`);
    // Poland needs its own active leave policy for the joining-date grant fixtures
    const pl = id();
    await admin(`insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${pl}', 'PL', 'leave_rules', 1, '2020-01-01', 'active', '{}'::jsonb, '${U.hr}', '${U.hr}', now());
      insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) values ('${pl}', 'annual', 'Annual Leave', 'annual_grant')`);
    today = (await admin(`select (now() at time zone 'Asia/Dubai')::date::text as d`))[0]!.d;
    todayPL = (await admin(`select (now() at time zone 'Europe/Warsaw')::date::text as d`))[0]!.d;
  }, 120_000);
  afterAll(async () => {
    await db.teardown();
  });

  // =====================================================================================================================================================================
  // A1. The confirmation date: default, later confirmations, unreconstructable dates
  // =====================================================================================================================================================================
  describe("A1 confirmation date", () => {
    const hire = () => addDays(today, -200);
    it("a 0/0 confirmation with no ledger rows reopens on local TODAY months later (the joining-date default is only for the first-time flow); the first-time flow is unchanged", async () => {
      const first = await employee("a1first", { hire: addDays(today, -30), created: `${addDays(today, -30)}T07:00:00Z` });
      const f0 = await facts(U.hr, first);
      expect(f0.confirmed_through).toBe(addDays(today, -30)); // first-time flow: joining date
      expect(f0.annual.fresh_start_allowed).toBe(true);
      const e = await employee("a1zero", { hire: hire(), created: `${hire()}T07:00:00Z` });
      expect((await facts(U.hr, e)).confirmed_through).toBe(hire());
      const r = await confirm(U.hr, e, { through: hire(), annual: await annualArg(e, 0, hire(), "fresh_start"), recovery: { figure: 0 } });
      expect([Number(r.annual.posted_delta), Number(r.recovery.posted_delta)]).toEqual([0, 0]);
      expect((await counts(e)).l).toBe(0);
      const again = await facts(U.hr, e);
      expect(again.confirmed_through).toBe(today); // before the fix: the joining date, months ago
      expect(again.annual.fresh_start_allowed).toBe(false);
      expect(again.annual.reconstructable).toBe(true);
      expect(Number(again.annual.figure_as_of_date)).toBe(0);
    });

    it("a confirmation of EITHER kind (here Recovery only) also ends the joining-date default, and a later correction posts at today", async () => {
      const e = await employee("a1rec", { hire: hire(), created: `${hire()}T07:00:00Z` });
      await confirm(U.hr, e, { through: hire(), recovery: { figure: 0 } });
      const f = await facts(U.hr, e);
      expect(f.confirmed_through).toBe(today);
      expect(f.annual.status).toBe("pending");
    });

    it("an explicitly EARLIER date while a later confirmation exists is refused in the facts (figure null, reason) and at save: later confirmation postings never show as earlier balances, nothing is written", async () => {
      const e = await employee("a1later", { hire: addDays(today, -300), annual: 20 });
      const c1 = await confirm(U.hr, e, { annual: await annualArg(e, 25, today), reason: "Five days found in the register" });
      expect(Number(c1.annual.posted_delta)).toBe(5);
      const early = addDays(today, -5);
      const f = await facts(U.hr, e, early);
      expect(f.annual.reconstructable).toBe(false); // before the fix: true, with ledger_net 25 (the later +5 shown as an earlier balance)
      expect(f.annual.figure_as_of_date).toBeNull();
      expect(f.annual.reconstruct_note).toMatch(/later confirmation/i);
      const before = await counts(e);
      await expect(confirm(U.hr, e, { through: early, annual: await annualArg(e, 22, early), reason: "Earlier date" })).rejects.toThrow(/later confirmation/i);
      expect(await counts(e)).toEqual(before);
      expect(await net(e)).toBe(25);
      // the same date and a later date still work
      expect((await facts(U.hr, e, today)).annual.reconstructable).toBe(true);
      const fix = await confirm(U.hr, e, { annual: await annualArg(e, 26, today), reason: "One more day found" });
      expect(Number(fix.annual.posted_delta)).toBe(1);
    });

    it("a Recovery date earlier than a later Recovery confirmation is refused the same way", async () => {
      const e = await employee("a1recLater", { hire: addDays(today, -300), comp: 5 });
      await confirm(U.hr, e, { recovery: { figure: 5 } });
      const f = await facts(U.hr, e, addDays(today, -5));
      expect(f.recovery.reconstructable).toBe(false);
      expect(f.recovery.reconstruct_note).toMatch(/later confirmation/i);
      await expect(confirm(U.hr, e, { through: addDays(today, -5), recovery: { figure: 5 }, reason: "earlier" })).rejects.toThrow(/later confirmation/i);
    });

    it("an unreconstructable date makes the Annual figure unknown (null), not a number: new starters in the future, dates before hire", async () => {
      const e = await employee("a1unk", { hire: addDays(today, -60), annual: 10 });
      const before = await facts(U.hr, e, addDays(today, -90));
      expect(before.annual.reconstructable).toBe(false);
      expect(before.annual.figure_as_of_date).toBeNull();
      const future = await facts(U.hr, e, addDays(today, 3));
      expect(future.annual.reconstructable).toBe(false);
      expect(future.annual.figure_as_of_date).toBeNull();
    });
  });

  // =====================================================================================================================================================================
  // A2. Owner verifier, check 62
  // =====================================================================================================================================================================
  describe("A2 owner verifier check 62", () => {
    // Poland, constant full-time contract starting on 1 January of this year: 26 days are due on the joining date
    const jan1 = () => `${todayPL.slice(0, 4)}-01-01`; // Polish scenarios: Warsaw's year and date
    const pl = async (key: string) => {
      const e = await employee(key, { country: "PL", hire: jan1(), created: `${jan1()}T07:00:00Z` });
      await contract(e, jan1(), 1);
      return e;
    };
    it("fixture: the joining-date entitlement is 26", async () => {
      const calc = computeConfirmationBasis({ countryCode: "PL", hireDate: jan1(), confirmedThrough: jan1(), mode: "fresh_start", fteFractionHistory: [{ effectiveFrom: jan1(), fteFraction: 1 }] });
      expect(calc.ok && calc.grantDue).toBe(26);
      expect(computeAnnualLeaveEntitlementToDate({ countryCode: "PL", hireDate: jan1(), asOfDate: jan1(), fteFractionHistory: [{ effectiveFrom: jan1(), fteFraction: 1 }] })).toBe(26);
    });
    it("a real joining-date grant of 26 is ACCEPTED (before the fix the grant was added twice and the check failed), and so is the correction that follows", async () => {
      const e = await pl("a2g26");
      const r = await confirm(U.hr, e, { through: jan1(), annual: await annualArg(e, 0, jan1(), "fresh_start") });
      expect([Number(r.annual.posted_delta), Number(r.annual.resulting_balance), Number(r.annual.grant_due)]).toEqual([26, 26, 26]);
      expect(await verifierRow(62)).toBe("OK");
      const c = await confirm(U.hr, e, { annual: await annualArg(e, 24, todayPL), reason: "Two days taken before the system" });
      expect(c.annual.kind).toBe("correction");
      expect(Number(c.annual.posted_delta)).toBe(-2);
      expect(await net(e)).toBe(24);
      expect(await verifierRow(62)).toBe("OK"); // current AND superseded rows
    });
    it("26 plus 2 brought forward posts 28 and is ACCEPTED; a correction on it too", async () => {
      const e = await pl("a2g28");
      const r = await confirm(U.hr, e, { through: jan1(), annual: await annualArg(e, 2, jan1(), "fresh_start") });
      expect([Number(r.annual.posted_delta), Number(r.annual.resulting_balance), Number(r.annual.grant_due)]).toEqual([28, 28, 26]);
      expect(await verifierRow(62)).toBe("OK");
      const c = await confirm(U.hr, e, { annual: await annualArg(e, 27, todayPL), reason: "One brought-forward day was already used" });
      expect(Number(c.annual.posted_delta)).toBe(-1);
      expect(await verifierRow(62)).toBe("OK");
    });
    it("legitimate zero postings (0/0 start, exact-match correction) stay accepted", async () => {
      const e = await employee("a2zero", { hire: addDays(today, -40), created: `${addDays(today, -40)}T07:00:00Z` });
      await confirm(U.hr, e, { through: addDays(today, -40), annual: await annualArg(e, 0, addDays(today, -40), "fresh_start") });
      await confirm(U.hr, e, { through: today, annual: await annualArg(e, 0, today), reason: "Re-checked" });
      expect(await verifierRow(62)).toBe("OK");
    });
    it("on a disposable fixture a MISSING or WRONG nonzero linked posting still FAILS (and a negative resulting balance would too)", async () => {
      const e = await employee("a2bad", { hire: addDays(today, -40) });
      const insertConf = (delta: number, resulting: number, ledger: number | null) => `
        insert into leave_balance_confirmations (id, employee_id, company_id, leave_kind, kind, status, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance, mode, entitlement_covered, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
          values ('${"00000000-0000-0000-0000-0000000000a2"}', '${e}', '${CO.a}', 'annual', 'confirmation', 'current', 'confirmed', '${today}', ${resulting}, 0, ${delta}, ${resulting}, 'imported_balance', 0, now(), 't', 'h', 'fixture-a2', '${U.hr}');
        ${ledger === null ? "" : `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by, created_at) values ('${e}', 'annual', '${today}', 'adjustment', ${ledger}, 'balance_confirmation', '00000000-0000-0000-0000-0000000000a2', '${U.hr}', now())`}`;
      const probe = async (delta: number, resulting: number, ledger: number | null) => {
        const client = (db as unknown as { requirePool(): { connect(): Promise<{ query(s: string): Promise<{ rows: Row[] }>; release(): void }> } }).requirePool();
        const c = await client.connect();
        try {
          await c.query("begin");
          await c.query(insertConf(delta, resulting, ledger));
          const out = (await c.query(VERIFY_SQL)).rows.find((x) => Number(x.row_no) === 62)!.value as string;
          return out;
        } finally {
          await c.query("rollback");
          c.release();
        }
      };
      expect(await probe(5, 5, 5)).toBe("OK"); // control: the same shape with the posting present
      expect(await probe(5, 5, null)).toBe("NOT OK"); // missing nonzero linked posting
      expect(await probe(5, 5, 4)).toBe("NOT OK"); // wrong nonzero linked posting
      expect(await probe(0, 0, null)).toBe("OK"); // zero posting
    });
  });

  // =====================================================================================================================================================================
  // A3. Recovery dates: reversed, effective expiry drift
  // =====================================================================================================================================================================
  describe("A3 Recovery dates", () => {
    async function unclassified(key: string) {
      const e = await employee(key, { comp: 25 });
      await confirm(U.hr, e, { recovery: { figure: 30, acknowledge_unclassified: true }, reason: "Five imported days with no dates" });
      const credit = (await compRows(e)).find((x) => x.source === "unclassified_confirmation")!.id as string;
      return { e, credit };
    }
    const preview = (e: string, credit: string, parts: unknown) => db.asUser(U.hr, async (q) => (await q("select hr_preview_recovery_classification($1, $2, $3::jsonb) as v", [e, credit, JSON.stringify(parts)])).rows[0].v as Row);
    const classify = (e: string, credit: string, parts: unknown, token: string, key = id(), reason: string | null = "Found in the paper register", uid = U.hr) =>
      db.asUserCommit(uid, async (q) => (await q("select hr_classify_recovery_credit($1, $2, $3::jsonb, $4, $5, $6) as v", [e, credit, JSON.stringify(parts), reason, token, key])).rows[0].v as Row);
    const thisYear = () => today.slice(0, 4);

    it("initial entry: earned 10 December with expiry 9 December of the same year is refused with a plain message; expiry-only and unknown dates stay valid", async () => {
      const e = await employee("a3conf", { comp: 5 });
      const before = await counts(e);
      const bad = await reviewedParts(e, [{ days: 2, earned_date: `${thisYear()}-12-10`, expiry_date: `${thisYear()}-12-09` }], `${thisYear()}-12-31`);
      await expect(confirm(U.hr, e, { recovery: { figure: 7, breakdown: bad }, reason: "x" })).rejects.toThrow(/earned date is after its expiry date/i);
      // a reversed pair in the future too (still not allowed, expiry before earned)
      const bad2 = await reviewedParts(e, [{ days: 2, earned_date: addDays(today, -3), expiry_date: addDays(today, -4) }]);
      await expect(confirm(U.hr, e, { recovery: { figure: 7, breakdown: bad2 }, reason: "x" })).rejects.toThrow(/earned date is after its expiry date/i);
      expect(await counts(e)).toEqual(before);
      // expiry-only (no earned date) and equal earned and expiry are valid shapes
      const ok = await reviewedParts(e, [{ days: 1, expiry_date: addDays(today, 40) }, { days: 1, earned_date: addDays(today, -2), expiry_date: addDays(today, 30) }]);
      const r = await confirm(U.hr, e, { recovery: { figure: 7, breakdown: ok }, reason: "Two documented days" });
      expect(Number(r.recovery.posted_delta)).toBe(2);
      // unknown dates (the acknowledgement) stay valid
      const u = await employee("a3unk", { comp: 5 });
      const ru = await confirm(U.hr, u, { recovery: { figure: 6, acknowledge_unclassified: true }, reason: "No dates yet" });
      expect(Number(ru.recovery.unclassified_days)).toBe(1);
    });

    it("later classification: reversed dates are refused in the preview (a problem) and at save, EVEN with acknowledge_lapsed; nothing is written", async () => {
      const { e, credit } = await unclassified("a3cls");
      const reversed = [{ days: 5, earned_date: `${thisYear()}-12-10`, expiry_date: `${thisYear()}-12-09`, acknowledge_lapsed: true }];
      const dated = [{ days: 5, earned_date: addDays(today, -3), expiry_date: addDays(today, -4), acknowledge_lapsed: true }];
      for (const parts of [reversed, dated]) {
        const pv = await preview(e, credit, parts);
        expect(pv.valid).toBe(false);
        expect(pv.problems.join(" ")).toMatch(/earned date is after its expiry date/i);
        const before = await counts(e);
        const tok = pv.evidence_token as string;
        await expect(classify(e, credit, parts.map((p) => ({ ...p, reviewed: { days: 5, earned_date: p.earned_date, expiry_date: p.expiry_date, lapsed: true } })), tok)).rejects.toThrow(/earned date is after its expiry date/i);
        expect(await counts(e)).toEqual(before);
      }
    });

    it("classification: expiry-only and a given expiry with an earlier earned date remain valid", async () => {
      const { e, credit } = await unclassified("a3clsok");
      const parts = [{ days: 2, expiry_date: addDays(today, 50) }, { days: 3, earned_date: addDays(today, -5), expiry_date: addDays(today, 90) }];
      const pv = await preview(e, credit, parts);
      expect([pv.valid, Number(pv.spendable_after)]).toEqual([true, 30]);
      const r = await classify(e, credit, pv.pieces.map((p: Row, i: number) => ({ ...parts[i], reviewed: { days: p.days, earned_date: p.earned_date, expiry_date: p.expiry_date, lapsed: p.needs_acknowledge_lapsed } })), pv.evidence_token);
      expect(Number(r.classified_days)).toBe(5);
    });

    // The Recovery window rule (overtime_rules policy, 'expiry_days') changes between preview and save while both effective dates remain in the future
    async function withWindowRule(days: number, fn: (change: (d: number) => Promise<void>) => Promise<void>) {
      const pid = id();
      await admin(`insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
        values ('${pid}', 'AE', 'overtime_rules', 77, '2020-01-01', 'active', '{"rules":{"expiry_days":${days}}}'::jsonb, '${U.hr}', '${U.hr}', now())`);
      try {
        await fn(async (d) => void (await admin(`update policy_versions set payload = '{"rules":{"expiry_days":${d}}}'::jsonb where id = '${pid}'`)));
      } finally {
        await admin(`delete from policy_versions where id = '${pid}'`);
      }
    }

    it("initial entry, earned-only part: the Recovery window rule changes between preview and save (both expiries still future): STALE (40001), zero writes; unchanged rule saves", async () => {
      const e = await employee("a3drift", { comp: 5 });
      await withWindowRule(200, async (change) => {
        const earned = addDays(today, -10);
        const parts = await reviewedParts(e, [{ days: 2, earned_date: earned }]); // reviewed expiry = earned + 200
        expect(parts[0]!.reviewed.expiry_date).toBe(addDays(earned, 200));
        await change(150); // earned + 150 is still in the future: the totals are the same, the stored expiry would differ
        const before = await counts(e);
        await expect(confirm(U.hr, e, { recovery: { figure: 7, breakdown: parts }, reason: "Two days from the register" })).rejects.toMatchObject({ code: "40001", message: expect.stringMatching(/preview again/i) });
        expect(await counts(e)).toEqual(before);
        // a fresh preview carries the new effective dates and saves with exactly that expiry
        const fresh = await reviewedParts(e, [{ days: 2, earned_date: earned }]);
        expect(fresh[0]!.reviewed.expiry_date).toBe(addDays(earned, 150));
        await confirm(U.hr, e, { recovery: { figure: 7, breakdown: fresh }, reason: "Two days from the register" });
        const saved = (await compRows(e)).find((x) => x.source === "confirmation_dated")!;
        expect(saved.expiry).toBe(addDays(earned, 150));
      });
    });

    it("initial entry: a missing reviewed date, or one that differs in amount, earned or expiry date, is stale; the read-only preview function returns exactly the dates the save compares", async () => {
      const e = await employee("a3rev", { comp: 5 });
      const earned = addDays(today, -10);
      const pv = await db.asUser(U.hr, async (q) => (await q("select hr_preview_recovery_breakdown($1, $2, $3::jsonb) as v", [e, today, JSON.stringify([{ days: 2, earned_date: earned }, { days: 1, expiry_date: addDays(today, 40) }])])).rows[0].v as Row);
      expect(pv.valid).toBe(true);
      expect(pv.pieces.map((p: Row) => [Number(p.days), p.earned_date, p.expiry_date])).toEqual([[2, earned, addDays(earned, 180)], [1, null, addDays(today, 40)]]);
      const rows = [{ days: 2, earned_date: earned }, { days: 1, expiry_date: addDays(today, 40) }];
      const withReviewed = (mut: (r: Row) => Row) => rows.map((r, i) => ({ ...r, reviewed: mut({ days: pv.pieces[i].days, earned_date: pv.pieces[i].earned_date, expiry_date: pv.pieces[i].expiry_date, lapsed: false }) }));
      const before = await counts(e);
      const noRev = rows.map((r) => ({ ...r }));
      await expect(confirm(U.hr, e, { recovery: { figure: 8, breakdown: noRev }, reason: "x" })).rejects.toMatchObject({ code: "40001" });
      for (const mut of [(r: Row) => ({ ...r, expiry_date: addDays(r.expiry_date, 1) }), (r: Row) => ({ ...r, earned_date: r.earned_date ? addDays(r.earned_date, 1) : "2020-01-01" }), (r: Row) => ({ ...r, days: Number(r.days) + 1 })])
        await expect(confirm(U.hr, e, { recovery: { figure: 8, breakdown: withReviewed(mut) }, reason: "x" })).rejects.toMatchObject({ code: "40001" });
      expect(await counts(e)).toEqual(before);
      const ok = await confirm(U.hr, e, { recovery: { figure: 8, breakdown: withReviewed((r) => r) }, reason: "Three documented days" });
      expect(Number(ok.recovery.posted_delta)).toBe(3);
    });

    it("classification, earned-only part: the window rule changes between preview and save (both future): STALE, zero writes; per-part acknowledgements are kept", async () => {
      const { e, credit } = await unclassified("a3cdrift");
      await withWindowRule(200, async (change) => {
        const parts = [{ days: 3, earned_date: addDays(today, -10) }, { days: 2, earned_date: addDays(today, -300), acknowledge_lapsed: true }];
        const pv = await preview(e, credit, parts);
        expect(pv.valid).toBe(true);
        const echoed = () => pv.pieces.map((p: Row, i: number) => ({ ...parts[i], reviewed: { days: p.days, earned_date: p.earned_date, expiry_date: p.expiry_date, lapsed: p.needs_acknowledge_lapsed } }));
        expect(echoed()[1].reviewed).toMatchObject({ lapsed: true });
        await change(150);
        const before = await counts(e);
        await expect(classify(e, credit, echoed(), pv.evidence_token)).rejects.toMatchObject({ code: "40001", message: expect.stringMatching(/preview again/i) });
        expect(await counts(e)).toEqual(before);
        // the part that was future turns LAPSED under a new rule: still stale (a fresh preview is required, never a silent change of the lapse state)
        await change(5);
        await expect(classify(e, credit, echoed(), pv.evidence_token)).rejects.toMatchObject({ code: "40001" });
        expect(await counts(e)).toEqual(before);
        await change(200);
        // a fresh preview under the rule in force saves, with the lapsed part's own acknowledgement preserved
        const pv2 = await preview(e, credit, parts);
        const ok = await classify(e, credit, pv2.pieces.map((p: Row, i: number) => ({ ...parts[i], reviewed: { days: p.days, earned_date: p.earned_date, expiry_date: p.expiry_date, lapsed: p.needs_acknowledge_lapsed } })), pv2.evidence_token);
        expect([Number(ok.classified_days), Number(ok.lapsing_days), Number(ok.spendable_after)]).toEqual([5, 2, 28]);
      });
    });

    it("classification: a missing reviewed object is stale too (the web must send back what it got)", async () => {
      const { e, credit } = await unclassified("a3cnorev");
      const parts = [{ days: 5, earned_date: addDays(today, -10) }];
      const pv = await preview(e, credit, parts);
      await expect(classify(e, credit, parts, pv.evidence_token)).rejects.toMatchObject({ code: "40001" });
      expect((await counts(e)).k).toBe(0);
    });
  });

  // =====================================================================================================================================================================
  // A4. Basis ownership
  // =====================================================================================================================================================================
  describe("A4 basis ownership", () => {
    it("a second authorised HR cannot reuse the first person's preview (basis): stale 40001, nothing written, the basis is not consumed; HR2's own fresh preview succeeds", async () => {
      const e = await employee("a4own", { hire: addDays(today, -200), annual: 10 });
      const tok = (await facts(U.hr2, e)).evidence_token as string;
      const bid = await basisFor(e, today, "imported_balance", U.hr); // issued for HR 1
      const before = await counts(e);
      await expect(confirm(U.hr2, e, { annual: { figure: 12, mode: "imported_balance", basis_id: bid }, reason: "Two more days", token: tok })).rejects.toMatchObject({ code: "40001", message: expect.stringMatching(/prepared by someone else|another person|preview again/i) });
      expect(await counts(e)).toEqual(before);
      expect((await admin(`select consumed_at from leave_entitlement_bases where id = '${bid}'`))[0]!.consumed_at).toBeNull();
      // HR 2's own preview works
      const own = await confirm(U.hr2, e, { annual: await annualArg(e, 12, today, "imported_balance", U.hr2), reason: "Two more days" });
      expect(Number(own.annual.posted_delta)).toBe(2);
      // and HR 1's issued basis is still HR 1's
      const again = await confirm(U.hr, e, { annual: { figure: 13, mode: "imported_balance", basis_id: bid }, reason: "One more" });
      expect(Number(again.annual.posted_delta)).toBe(1);
    });

    it("the basis must still belong to the employee's CURRENT company: an employee who moved company since the preview needs a fresh preview", async () => {
      const e = await employee("a4move", { hire: addDays(today, -200), annual: 10 });
      const bid = await basisFor(e, today, "imported_balance", U.hrGlobal); // a global HR Admin can act in both companies
      const tok = (await facts(U.hrGlobal, e)).evidence_token as string;
      await admin(`update employees set company_id = '${CO.b}' where id = '${e}'`);
      const before = await counts(e);
      await expect(confirm(U.hrGlobal, e, { annual: { figure: 11, mode: "imported_balance", basis_id: bid }, reason: "One more day", token: tok })).rejects.toMatchObject({ code: "40001" });
      expect(await counts(e)).toEqual(before);
      const ok = await confirm(U.hrGlobal, e, { annual: await annualArg(e, 11, today, "imported_balance", U.hrGlobal), reason: "One more day" });
      expect(Number(ok.annual.posted_delta)).toBe(1);
      expect((await admin(`select company_id from leave_balance_confirmations where employee_id = '${e}'`))[0]!.company_id).toBe(CO.b);
    });
  });

  // =====================================================================================================================================================================
  // A5. Replay: first, scoped, and a receipt for the web
  // =====================================================================================================================================================================
  describe("A5 replay receipts", () => {
    const receipt = (uid: string | null, emp: string, kind: string, key: string, req: Row) => db.asUser(uid, async (q) => (await q("select hr_replay_receipt($1, $2, $3, $4::jsonb) as v", [emp, kind, key, JSON.stringify(req)])).rows[0].v as Row | null);
    const confirmReq = (through: string, annual: Row | null, recovery: Row | null, reason: string | null) => ({ confirmed_through: through, annual, recovery, reason });
    const strip = (r: Row) => { const { replayed: _r, ...rest } = r; return rest; };

    it("an Annual correction 10 -> 12 whose response was lost: the identical retry returns the ORIGINAL result (replayed), writes nothing, even after the balance, evidence and employee state moved on", async () => {
      const e = await employee("a5conf", { hire: addDays(today, -200), annual: 10 });
      const first = await confirm(U.hr, e, { annual: await annualArg(e, 10, today), reason: "Matches the register" });
      expect(Number(first.annual.posted_delta)).toBe(0);
      const key = id();
      const annual = await annualArg(e, 12, today);
      const token = (await facts(U.hr, e)).evidence_token as string;
      const original = await confirm(U.hr, e, { annual, reason: "Two days found", key, token });
      expect([original.replayed, Number(original.annual.posted_delta), Number(original.annual.resulting_balance)]).toEqual([false, 2, 12]);
      const rows = await counts(e);
      // the world moved on: the balance changed again and the employee left (the retry must not depend on either)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${e}', 'annual', '${today}', 'adjustment', 3, 'manual_adjustment', '${U.hr}')`);
      await admin(`update employees set employment_status = 'terminated' where id = '${e}'`);
      const retry = await confirm(U.hr, e, { annual, reason: "Two days found", key, token });
      expect(retry.replayed).toBe(true);
      expect(strip(retry)).toEqual(strip(original));
      expect((await counts(e)).f).toBe(rows.f);
      expect((await counts(e)).l).toBe(rows.l + 1); // only the manual row added by the test, nothing by the retry
      await admin(`update employees set employment_status = 'active' where id = '${e}'`);
    });

    it("the same key is never anybody else's receipt: another actor, another employee, a changed request", async () => {
      const e = await employee("a5scope", { hire: addDays(today, -200), annual: 10 });
      const other = await employee("a5scope2", { hire: addDays(today, -200), annual: 10 });
      const key = id();
      const annual = await annualArg(e, 12, today);
      const token = (await facts(U.hr, e)).evidence_token as string;
      const original = await confirm(U.hr, e, { annual, reason: "Two days found", key, token });
      const before = await counts(e);
      // another HR Admin of the same company with the same key and the same payload
      await expect(confirm(U.hr2, e, { annual, reason: "Two days found", key, token })).rejects.toThrow(/already used for a different confirmation/i);
      // another employee with the same key
      await expect(confirm(U.hr, other, { annual: await annualArg(other, 12, today), reason: "Two days found", key })).rejects.toThrow(/already used for a different confirmation/i);
      // a changed request under the same key (figure, date, reason)
      await expect(confirm(U.hr, e, { annual: { ...annual, figure: 13 }, reason: "Two days found", key, token })).rejects.toThrow(/already used for a different confirmation/i);
      await expect(confirm(U.hr, e, { annual, reason: "A different reason", key, token })).rejects.toThrow(/already used for a different confirmation/i);
      expect(await counts(e)).toEqual(before);
      expect((await counts(other)).f).toBe(0);
      // the original actor still replays
      expect((await confirm(U.hr, e, { annual, reason: "Two days found", key, token })).replayed).toBe(true);
      void original;
    });

    it("hr_replay_receipt (confirm): null when this actor never used the key for this employee, replay with the exact original result, conflict for a different request; read-only; HR only", async () => {
      const e = await employee("a5rcpt", { hire: addDays(today, -200), annual: 10 });
      const key = id();
      const annual = await annualArg(e, 12, today);
      const token = (await facts(U.hr, e)).evidence_token as string;
      const req = confirmReq(today, { figure: 12, mode: "imported_balance" }, null, "Two days found");
      expect(await receipt(U.hr, e, "confirm", key, req)).toBeNull();
      const original = await confirm(U.hr, e, { annual, reason: "Two days found", key, token });
      const before = await counts(e);
      const rc = await receipt(U.hr, e, "confirm", key, req);
      expect(rc!.status).toBe("replay");
      expect(rc!.result.replayed).toBe(true);
      expect(strip(rc!.result)).toEqual(strip(original));
      expect((await receipt(U.hr, e, "confirm", key, confirmReq(today, { figure: 13, mode: "imported_balance" }, null, "Two days found")))!.status).toBe("conflict");
      expect((await receipt(U.hr, e, "confirm", key, confirmReq(addDays(today, -1), { figure: 12, mode: "imported_balance" }, null, "Two days found")))!.status).toBe("conflict");
      expect((await receipt(U.hr, e, "confirm", key, confirmReq(today, { figure: 12, mode: "fresh_start" }, null, "Two days found")))!.status).toBe("conflict");
      // never someone else's receipt: another actor, another employee, a Recovery kind mismatch are all NULL
      expect(await receipt(U.hr2, e, "confirm", key, req)).toBeNull();
      const other = await employee("a5rcpt2", { hire: addDays(today, -200), annual: 10 });
      expect(await receipt(U.hr, other, "confirm", key, req)).toBeNull();
      expect(await receipt(U.hr, e, "confirm", id(), req)).toBeNull();
      // access: HR of that company only, the same denial text, anonymous and non-HR refused
      await expect(receipt(U.emp, e, "confirm", key, req)).rejects.toThrow(/Only HR Admin of this employee's company may confirm leave balances/);
      await expect(receipt(U.hrB, e, "confirm", key, req)).rejects.toThrow(/Only HR Admin of this employee's company may confirm leave balances/);
      await expect(receipt(null, e, "confirm", key, req)).rejects.toThrow();
      await expect(receipt(U.hr, e, "other", key, req)).rejects.toThrow(/confirm|classify/i);
      expect(await counts(e)).toEqual(before);
    });

    it("Recovery classification whose response was lost: the identical retry replays the ORIGINAL result (every field), the receipt says so, a changed request is a conflict; other actors get nothing", async () => {
      const e = await employee("a5cls", { comp: 25 });
      await confirm(U.hr, e, { recovery: { figure: 30, acknowledge_unclassified: true }, reason: "Five imported days with no dates" });
      const credit = (await compRows(e)).find((x) => x.source === "unclassified_confirmation")!.id as string;
      const parts = [{ days: 3, earned_date: addDays(today, -10), note: "register p3" }, { days: 2, earned_date: addDays(today, -200), note: "register p9", acknowledge_lapsed: true }];
      const pv = await db.asUser(U.hr, async (q) => (await q("select hr_preview_recovery_classification($1, $2, $3::jsonb) as v", [e, credit, JSON.stringify(parts)])).rows[0].v as Row);
      const sent = pv.pieces.map((p: Row, i: number) => ({ ...parts[i], reviewed: { days: p.days, earned_date: p.earned_date, expiry_date: p.expiry_date, lapsed: p.needs_acknowledge_lapsed } }));
      const key = id();
      const run = (uid: string, b: unknown, reason = "Found in the paper register") => db.asUserCommit(uid, async (q) => (await q("select hr_classify_recovery_credit($1, $2, $3::jsonb, $4, $5, $6) as v", [e, credit, JSON.stringify(b), reason, pv.evidence_token, key])).rows[0].v as Row);
      const original = await run(U.hr, sent);
      expect(original.replayed).toBe(false);
      const rows = await compRows(e);
      const retry = await run(U.hr, sent);
      expect(retry.replayed).toBe(true);
      expect(strip(retry)).toEqual(strip(original)); // before the fix the replay lacked spendable_before / spendable_after
      expect(await compRows(e)).toEqual(rows);
      const req = { credit_id: credit, breakdown: parts, reason: "Found in the paper register" };
      const rc = await receipt(U.hr, e, "classify", key, req);
      expect(rc!.status).toBe("replay");
      expect(strip(rc!.result)).toEqual(strip(original));
      expect((await receipt(U.hr, e, "classify", key, { ...req, reason: "Another reason" }))!.status).toBe("conflict");
      expect((await receipt(U.hr, e, "classify", key, { ...req, breakdown: [parts[0], { ...parts[1], days: 1 }] }))!.status).toBe("conflict");
      expect(await receipt(U.hr2, e, "classify", key, req)).toBeNull();
      await expect(run(U.hr2, sent)).rejects.toThrow(/already used for a different classification/i);
      await expect(run(U.hr, sent, "A different reason")).rejects.toThrow(/already used for a different classification/i);
      expect(await compRows(e)).toEqual(rows);
      expect(await spendable(e)).toBe(28);
      await expect(receipt(U.emp, e, "classify", key, req)).rejects.toThrow(/Only HR Admin of this employee's company may classify Recovery days/);
    });
  });

  // =====================================================================================================================================================================
  // A6. AE v2 policy (calendar-day counting) across a weekend
  // =====================================================================================================================================================================
  describe("AE v2 calendar-day request across a weekend", () => {
    // Thu 5 March 2026 to Mon 9 March 2026: five CALENDAR days (Thu, Fri, Sat, Sun, Mon). Dated in the past with ledger rows created before it, so the Friday is a reconstructable date.
    const thu = "2026-03-05";
    const fri = "2026-03-06";
    const mon = "2026-03-09";
    const work = async (emp: string, day: string) => {
      const s = id();
      await admin(`insert into attendance_sessions (id, employee_id, clock_in_at, clock_out_at, status) values ('${s}', '${emp}', '${day}T05:00:00Z', '${day}T09:00:00Z', 'closed');
        insert into attendance_segments (session_id, employee_id, work_mode, segment_start, segment_end) values ('${s}', '${emp}', 'office', '${day}T05:00:00Z', '${day}T09:00:00Z')`);
    };
    async function request(emp: string) {
      const rid = id();
      await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${emp}', 'annual', '${thu}', '${mon}', 5, 'approved', '2026-03-01T00:00:00Z');
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by, created_at) values ('${emp}', 'annual', '${thu}', 'deduction', -5, 'leave_request', '${rid}', '${U.hr}', '2026-03-01T09:00:00Z')`);
      return rid;
    }
    const review = (rid: string, d: string) => db.asUser(U.hr, async (q) => (await q("select hr_get_leave_day_review($1, $2) as v", [rid, d])).rows[0].v as Row);
    const restore = async (rid: string, d: string, decision: "restore_one" | "restore_half") => {
      const token = (await review(rid, d)).evidence_token as string;
      // HR Batch 1 (20270126000600): a restoration needs the manager's confirmation first. These suites test HR's decision, so the fixture records the confirmation (whole day) as the owner.
      await db.seed(`insert into leave_day_work_confirmations (leave_request_id, local_date, employee_id, company_id, confirmed_days, note, confirmed_by) select lr.id, '${d}', lr.employee_id, e.company_id, 1, 'Fixture: the manager confirmed the work', '00000000-0000-0000-0000-0000000000aa' from leave_requests lr join employees e on e.id = lr.employee_id where lr.id = '${rid}' on conflict do nothing`);
      return db.asUserCommit(U.hr, async (q) => (await q("select hr_decide_leave_day_review($1, $2, $3, 'closeout fixture', $4) as v", [rid, d, decision, token])).rows[0].v as Row);
    };
    it("fixture: the policy counts Thu to Mon as five calendar days (and one day as one)", async () => {
      expect((await admin(`select leave_expected_total_days('AE', '${thu}', '${mon}', false, false) as d`))[0]!.d).toBe("5");
      expect((await admin(`select leave_expected_total_days('AE', '2026-03-07', '2026-03-07', false, false) as d`))[0]!.d).toBe("1");
    });

    it("through Friday: the Thursday and Friday are taken, the Saturday, Sunday and Monday (three calendar days) are reserved; figure 28; confirming 28 posts zero", async () => {
      const e = await employee("ae2", { hire: "2025-01-01", annual: 30 });
      await request(e);
      const f = await facts(U.hr, e, fri);
      expect(f.annual.reconstructable).toBe(true);
      expect([Number(f.annual.ledger_net), Number(f.annual.future_deducted_days), Number(f.annual.figure_as_of_date)]).toEqual([25, 3, 28]);
      const r = await confirm(U.hr, e, { through: fri, annual: await annualArg(e, 28, fri) });
      expect([Number(r.annual.posted_delta), Number(r.annual.resulting_balance)]).toEqual([0, 25]);
    });

    it("restored/reserved split per date: restoring the Thursday (taken) leaves the reserve at 3; also restoring the Monday (reserved) lowers it to 2; the figure through Friday stays 29", async () => {
      const e = await employee("ae2r", { hire: "2025-01-01", annual: 30 });
      const rid = await request(e);
      await work(e, thu);
      await work(e, mon);
      await restore(rid, thu, "restore_one");
      const backdate = () => admin(`alter table leave_ledger disable trigger user; update leave_ledger set created_at = '2026-03-06T08:00:00Z' where employee_id = '${e}' and reference_type = 'leave_day_review'; alter table leave_ledger enable trigger user`);
      await backdate(); // fixture: the review rows are dated on or before the confirmed Friday, so the Friday is a date the facts can rebuild
      let f = await facts(U.hr, e, fri);
      expect(f.annual.reconstructable).toBe(true);
      expect([Number(f.annual.ledger_net), Number(f.annual.future_deducted_days), Number(f.annual.figure_as_of_date)]).toEqual([26, 3, 29]);
      await restore(rid, mon, "restore_one");
      await backdate();
      f = await facts(U.hr, e, fri);
      expect([Number(f.annual.ledger_net), Number(f.annual.future_deducted_days), Number(f.annual.figure_as_of_date)]).toEqual([27, 2, 29]);
      const r = await confirm(U.hr, e, { through: fri, annual: await annualArg(e, 29, fri) });
      expect(Number(r.annual.posted_delta)).toBe(0);
    });
  });
});
