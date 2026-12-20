import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { classifyLedgerRows } from "../../../apps/web/src/lib/leaveLedger/classifyLedgerRows";
import { computeConfirmationBasis } from "../../domain/src/leaveBalanceConfirmation";

// 20270123000900 / 001000: HR "Confirm leave balances" and Recovery classification, against real PostgreSQL. FICTIONAL data only. Country AE (Asia/Dubai, Mon-Fri) unless a test says otherwise.
// The database is built BEFORE the new migrations so the CURRENT gap (held staff have no way out) is reproduced first, then superseded.
const id = () => randomUUID();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CO = { a: id(), b: id() };
const U = { hr: id(), hrB: id(), hrInactive: id(), emp: id(), sys: id() };
const EMP: Record<string, string> = {};
const USR: Record<string, string> = {};
const DENIED = /Only HR Admin of this employee's company may confirm leave balances\./;
const STALE = "The balances changed since you opened this. Reload and confirm again.";
const POLICY = id();

describe("leave balance confirmation (HR) and Recovery classification", () => {
  const db = new RlsTestDatabase();
  let n = 0;
  let today = "";
  let todayPL = ""; // Warsaw's business date: Dubai is a calendar day ahead for part of every evening, and Warsaw's offset changes with daylight saving (a named zone, never a fixed offset)
  const admin = async (text: string) => (await db.seed(text)).rows as Row[];
  const addDays = (iso: string, d: number) => new Date(Date.parse(iso + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10);

  async function employee(key: string, o: { company?: string; country?: string; hire?: string; created?: string; annual?: number; opening?: boolean; adj?: number; comp?: number; compOpening?: boolean } = {}) {
    n += 1;
    const company = o.company ?? CO.a;
    USR[key] = id();
    EMP[key] = id();
    const hire = o.hire ?? "2024-01-01";
    await admin(`insert into auth.users (id, email) values ('${USR[key]}', 'lbc${n}@example.invalid');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, created_at)
      values ('${EMP[key]}', '${USR[key]}', 'LBC${n}', '${company}', '${o.country ?? "AE"}', 'Fictional', 'Person${n}', '${hire}', ${o.created ? `'${o.created}'` : "now()"})`);
    if (o.annual !== undefined)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by)
        values ('${EMP[key]}', 'annual', '${hire}', '${o.opening ? "adjustment" : "accrual"}', ${o.annual}, ${o.opening ? "'opening_balance'" : "'policy_run'"}, '${U.hr}')`);
    if (o.adj !== undefined)
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${EMP[key]}', 'annual', '${hire}', 'adjustment', ${o.adj}, '${U.hr}')`);
    if (o.comp !== undefined)
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, created_by)
        values ('${EMP[key]}', '${hire}', 'earned', ${o.comp}, ${o.compOpening === false ? "'holiday_worked'" : "'opening_balance'"}, 'manual_adjustment', '${U.hr}')`);
    return EMP[key]!;
  }
  const contract = (emp: string, start: string, fte: number) => admin(`insert into employment_contracts (employee_id, contract_type, start_date, version_no, is_current, fte_fraction, created_by) values ('${emp}', 'permanent', '${start}', ${n + 100}, true, ${fte}, '${U.hr}')`);
  /** approved annual leave with its approval-time deduction (as decide_leave_approval writes it) */
  async function approved(emp: string, start: string, end: string, total: number, o: { status?: string; deduct?: number } = {}) {
    const rid = id();
    await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status, decided_at) values ('${rid}', '${emp}', 'annual', '${start}', '${end}', ${total}, '${o.status ?? "approved"}', now())`);
    if ((o.status ?? "approved") === "approved")
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by) values ('${emp}', 'annual', '${start}', 'deduction', ${-(o.deduct ?? total)}, 'leave_request', '${rid}', '${U.hr}')`);
    return rid;
  }
  const pending = async (emp: string, start: string, end: string, total: number) => {
    const rid = id();
    await admin(`insert into leave_requests (id, employee_id, leave_type_code, start_date, end_date, total_days, status) values ('${rid}', '${emp}', 'annual', '${start}', '${end}', ${total}, 'submitted')`);
    return rid;
  };

  /** The numbers the web server action computes with the real calculator, then hands to the protected issuing function (service role). Overrides let a test hand over WRONG numbers on purpose. */
  async function issueBasis(uid: string, emp: string, through: string, annual: Row) {
    const e = (await admin(`select hire_date::text as h, country_code as c from employees where id = '${emp}'`))[0]!;
    const cs = await admin(`select start_date::text as s, fte_fraction::float8 as f from employment_contracts where employee_id = '${emp}'`);
    const calc = computeConfirmationBasis({ countryCode: e.c, hireDate: e.h, confirmedThrough: through < e.h ? e.h : through, mode: annual.mode, fteFractionHistory: cs.map((c) => ({ effectiveFrom: c.s, fteFraction: c.f })) });
    const cov = "entitlement_covered" in annual ? annual.entitlement_covered : calc.ok ? calc.entitlementCovered : null;
    const grant = "grant_due" in annual ? annual.grant_due : calc.ok ? calc.grantDue : 0;
    const missing = "basis_missing_reason" in annual ? annual.basis_missing_reason : calc.ok ? null : calc.reason;
    const r = await admin(`select lbc_issue_entitlement_basis(${uid ? `'${uid}'` : "null"}, '${emp}', '${through}', '${annual.mode}', ${cov === null ? "null" : cov}, ${grant}, '{"calculator":"fixture"}'::jsonb, ${missing ? `'${String(missing).replace(/'/g, "''")}'` : "null"}) as v`);
    return (r[0]!.v as Row).basis_id as string;
  }
  /** A frozen annual argument (figure, mode, basis_id): the same object can be sent twice for a safe retry. */
  const annualFor = async (emp: string, figure: number, through: string = today, mode = "imported_balance") => ({ figure, mode, basis_id: await issueBasis(U.hr, emp, through, { mode }) });
  const facts = (uid: string | null, emp: string, d: string | null = null) => db.asUser(uid, async (q) => (await q("select hr_leave_balance_facts($1, $2) as v", [emp, d])).rows[0].v as Row);
  type Args = { through?: string | null; annual?: unknown; recovery?: unknown; reason?: string | null; token?: string; key?: string };
  /** The classification preview's pieces echoed back per part as reviewed (what the web does). A part the database refused has no piece and carries none. */
  async function echoClassify(emp: string, credit: string, parts: Row[]): Promise<Row[]> {
    const pv = await db.asUser(U.hr, async (q) => (await q("select hr_preview_recovery_classification($1, $2, $3::jsonb) as v", [emp, credit, JSON.stringify(parts)])).rows[0].v as Row);
    return parts.map((p, i) => {
      const piece = (pv.pieces as Row[]).find((x) => x.part === i + 1);
      return piece ? { ...p, reviewed: { days: piece.days, earned_date: piece.earned_date, expiry_date: piece.expiry_date, lapsed: piece.lapsed } } : p;
    });
  }
  /** What the web echoes back from the preview: each Recovery part that the database can derive carries reviewed = {days, earned_date, expiry_date, lapsed} (a part with a problem of its own has none: its own refusal is what the test is after). */
  async function echoParts(uid: string | null, emp: string, through: string, parts: Row[]): Promise<Row[]> {
    const pv = await db.asUser(uid, async (q) => (await q("select hr_preview_recovery_breakdown($1, $2, $3::jsonb) as v", [emp, through, JSON.stringify(parts)])).rows[0].v as Row);
    return parts.map((p, i) => {
      const piece = (pv.pieces as Row[]).find((x) => x.part === i + 1);
      return piece ? { ...p, reviewed: { days: piece.days, earned_date: piece.earned_date, expiry_date: piece.expiry_date, lapsed: piece.lapsed } } : p;
    });
  }
  async function confirm(uid: string | null, emp: string, a: Args) {
    const token = a.token ?? ((await facts(uid, emp, a.through ?? null)).evidence_token as string);
    const through = a.through ?? (await facts(uid, emp, null)).confirmed_through;
    if (a.recovery && Array.isArray((a.recovery as Row).breakdown) && (a.recovery as Row).breakdown.length > 0) a = { ...a, recovery: { ...(a.recovery as Row), breakdown: await echoParts(uid, emp, through, (a.recovery as Row).breakdown) } };
    let annual = a.annual as Row | null | undefined;
    if (annual && typeof annual === "object" && !("basis_id" in annual) && !("raw" in annual)) annual = { figure: annual.figure, mode: annual.mode, basis_id: await issueBasis(uid ?? U.hr, emp, through, annual) };
    return db.asUserCommit(uid, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7) as v",
      [emp, through, annual === undefined ? null : JSON.stringify(annual), a.recovery === undefined ? null : JSON.stringify(a.recovery), a.reason ?? null, token, a.key ?? id()])).rows[0].v as Row);
  }
  // the second argument is kept for readability of old call sites: the entitlement is always the REAL calculator's number, never a fixture
  const imported = (figure: number, _legacyCovered?: number, extra: Row = {}) => ({ figure, mode: "imported_balance", ...extra });
  const annualNet = async (emp: string) => Number((await admin(`select coalesce(sum(amount_days),0)::float8 as v from leave_ledger where employee_id='${emp}' and leave_type_code='annual'`))[0]!.v);
  const spendable = async (emp: string) => Number((await admin(`select comp_day_spendable('${emp}') as v`))[0]!.v);
  const confs = (emp: string) => admin(`select id, leave_kind, kind, status, outcome, posted_delta::float8 as posted_delta, resulting_balance::float8 as resulting, supersedes_id, mode, entitlement_covered::float8 as covered, grant_due::float8 as grant_due, unclassified_days::float8 as unclassified, reason from leave_balance_confirmations where employee_id='${emp}' order by created_at, leave_kind, id`);
  const ledgerRows = (emp: string) => admin(`select entry_type, amount_days::float8 as amt, reference_type, reference_id, idempotency_key from leave_ledger where employee_id='${emp}' order by created_at, id`);
  const compRows = (emp: string) => admin(`select id, entry_type, days::float8 as days, source, expiry_date::text as expiry, reference_type, reference_id, reversal_of_id, txn_date::text as txn from comp_day_ledger where employee_id='${emp}' order by created_at, id`);
  /** everything but one employee: ledgers, requests, confirmations, in a stable order */
  async function fingerprint(except: string) {
    const r = await admin(`select md5(string_agg(x, '|' order by x)) as v from (
      select 'L:' || id || ':' || amount_days || ':' || entry_type || ':' || created_at as x from leave_ledger where employee_id <> '${except}'
      union all select 'C:' || id || ':' || days || ':' || entry_type || ':' || created_at from comp_day_ledger where employee_id <> '${except}'
      union all select 'R:' || id || ':' || status || ':' || total_days from leave_requests where employee_id <> '${except}'
      union all select 'F:' || id || ':' || status || ':' || leave_kind from leave_balance_confirmations where employee_id <> '${except}') t`);
    return r[0]!.v as string;
  }
  const statusFor = (uid: string, company: string | null = null) => db.asUser(uid, async (q) => (await q("select * from hr_leave_balance_status($1)", [company])).rows as Row[]);

  beforeAll(async () => {
    await db.setupBefore("20270123000900_leave_balance_confirmation.sql");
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

  // ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
  // The eight fictional held staff (six without a baseline, one with an opening balance, one with a manual adjustment), a genuine new hire and another company.
  const HELD = ["h1", "h2", "h3", "h4", "h5", "h6"];
  it("CURRENT GAP (before this migration): held staff stay held and nothing in the database can confirm them", async () => {
    for (const k of HELD) await employee(k);
    await employee("h7", { annual: 18, opening: true, comp: 25 });
    await employee("h8", { adj: 4 });
    await employee("newHire", { hire: today, created: new Date().toISOString() });
    await employee("other", { company: CO.b, annual: 10, opening: true });
    expect((await admin(`select to_regprocedure('public.hr_confirm_leave_balances(uuid,date,jsonb,jsonb,text,text,text)') is null as gone`))[0]!.gone).toBe(true);
    // what the accrual job's classifier says today, from the real ledger rows
    const rows = (await admin(`select id, employee_id, leave_type_code, entry_type, amount_days::float8 as amount_days, reference_type, reversal_of_id from leave_ledger where leave_type_code = 'annual'`)) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    const c = classifyLedgerRows(rows);
    expect(c.ambiguousKeys.has(`${EMP.h7}:annual`)).toBe(true); // opening balance: held "opening_balance_unconfirmed"
    expect(c.heldReasonByKey.get(`${EMP.h7}:annual`)).toBe("opening_balance_unconfirmed");
    expect(c.ambiguousKeys.has(`${EMP.h8}:annual`)).toBe(true); // manual adjustment: held "untagged_adjustment"
    // the six without a baseline have NO ledger row at all: the job holds them as no_baseline_existing_employee (route.ts), and there is no way to give them a baseline
    for (const k of HELD) expect(rows.filter((r) => r.employee_id === EMP[k])).toHaveLength(0);
  });

  it("applies the new migrations (re-applying them is a no-op)", async () => {
    for (const f of ["20270123000900_leave_balance_confirmation.sql", "20270123001000_recovery_credit_classification.sql", "20270123001100_leave_automation_status_and_batches.sql"]) {
      await db.applyMigration(f);
      await db.applyMigration(f); // idempotent
    }
    await admin(`grant select, insert, update, delete on all tables in schema public to anon, authenticated; grant usage, select on all sequences in schema public to anon, authenticated;`);
    expect((await admin(`select enabled from automation_job_settings order by job_key`)).map((r) => r.enabled)).toEqual([false, false]); // automation is OFF by default
  });

  it("every held employee shows as pending, with an actionable reason, and nothing is confirmed yet", async () => {
    const st = await statusFor(U.hr);
    expect(st).toHaveLength(9); // 6 + h7 + h8 + newHire; the other company is invisible
    expect(st.every((r) => r.annual_status === "pending" && r.recovery_status === "pending")).toBe(true);
    expect(st.find((r) => r.employee_id === EMP.h7)!.annual_reason).toMatch(/opening balance/i);
    expect(st.find((r) => r.employee_id === EMP.h8)!.annual_reason).toMatch(/adjustment/i);
    expect(st.some((r) => r.employee_id === EMP.other)).toBe(false);
  });

  it("confirming ONE held employee changes nothing for any other employee (byte-identical ledgers, requests, statuses)", async () => {
    const before = await fingerprint(EMP.h1!);
    const statusBefore = (await statusFor(U.hr)).filter((r) => r.employee_id !== EMP.h1).map((r) => `${r.employee_id}:${r.annual_status}:${r.recovery_status}`).sort();
    const f = await facts(U.hr, EMP.h1!);
    expect(f.annual.status).toBe("pending");
    expect(Number(f.annual.figure_as_of_date)).toBe(0);
    const r = await confirm(U.hr, EMP.h1!, { annual: imported(20, 60), recovery: { figure: 0 } });
    expect(r.replayed).toBe(false);
    expect(Number(r.annual.posted_delta)).toBe(20);
    expect(r.annual.status).toBe("confirmed");
    expect(await annualNet(EMP.h1!)).toBe(20);
    const rows = await ledgerRows(EMP.h1!);
    expect(rows).toEqual([expect.objectContaining({ entry_type: "adjustment", amt: 20, reference_type: "balance_confirmation", reference_id: r.annual.confirmation_id })]);
    expect(await fingerprint(EMP.h1!)).toBe(before);
    const statusAfter = (await statusFor(U.hr)).filter((x) => x.employee_id !== EMP.h1).map((x) => `${x.employee_id}:${x.annual_status}:${x.recovery_status}`).sort();
    expect(statusAfter).toEqual(statusBefore);
    const mine = (await statusFor(U.hr)).find((x) => x.employee_id === EMP.h1)!;
    expect([mine.annual_status, mine.recovery_status]).toEqual(["confirmed", "confirmed"]);
    // the audit trail names the actor and the employee's company
    const audit = await admin(`select actor_id, company_id from audit_log where table_name = 'leave_balance_confirmations' and record_id = '${r.annual.confirmation_id}'`);
    expect(audit[0]).toMatchObject({ actor_id: U.hr, company_id: CO.a });
  });

  it("0/0 for a genuine new starter in one action: both confirmed, nothing posted", async () => {
    const f = await facts(U.hr, EMP.newHire!);
    expect(f.confirmed_through).toBe(today); // default = joining date for a fresh starter
    expect(f.annual.fresh_start_allowed).toBe(true);
    const r = await confirm(U.hr, EMP.newHire!, { annual: { figure: 0, mode: "fresh_start", entitlement_covered: 0, grant_due: 0, basis: {} }, recovery: { figure: 0 } });
    expect(Number(r.annual.posted_delta)).toBe(0);
    expect(r.annual.ledger_entry_id).toBeNull();
    expect(r.recovery.ledger_entry_id).toBeNull();
    expect(await ledgerRows(EMP.newHire!)).toHaveLength(0);
    expect(await compRows(EMP.newHire!)).toHaveLength(0);
    expect((await confs(EMP.newHire!)).map((c) => [c.leave_kind, c.status, c.outcome])).toEqual([["annual", "current", "confirmed"], ["recovery", "current", "confirmed"]]);
  });

  it("first-day entitlement: fresh_start grants what is due on the joining date once; imported_balance grants nothing on top; a correction never grants twice", async () => {
    // Poland, constant full-time contract starting today: the real calculator prices the remaining whole months of the hire year at 26 days a year
    const pl = await employee("plFresh", { country: "PL", hire: todayPL, created: new Date().toISOString() });
    await contract(pl, todayPL, 1);
    const calc = computeConfirmationBasis({ countryCode: "PL", hireDate: todayPL, confirmedThrough: todayPL, mode: "fresh_start", fteFractionHistory: [{ effectiveFrom: todayPL, fteFraction: 1 }] });
    if (!calc.ok) throw new Error("fixture: calculator blocked");
    const due = calc.entitlementCovered;
    expect(due).toBeGreaterThan(0);
    const f = await facts(U.hr, pl);
    expect(f.annual.fresh_start_allowed).toBe(true);
    // the caller cannot invent the grant: a wrong figure is refused when the basis is issued, and a figure not issued by the server path is not accepted at all
    await expect(confirm(U.hr, pl, { annual: { figure: 0, mode: "fresh_start", entitlement_covered: due, grant_due: due + 1 } })).rejects.toThrow(/grant due on the joining date must equal|cannot exceed/i);
    await expect(confirm(U.hr, pl, { annual: { figure: 0, mode: "fresh_start", entitlement_covered: due + 1, grant_due: due + 1 } })).rejects.toThrow(/do not match the policy calculation/i);
    await expect(confirm(U.hr, pl, { annual: { raw: 1, figure: 0, mode: "fresh_start", entitlement_covered: due, grant_due: due } })).rejects.toThrow(/basis is missing/i);
    expect(await ledgerRows(pl)).toHaveLength(0);
    const r = await confirm(U.hr, pl, { annual: { figure: 0, mode: "fresh_start" } });
    expect(Number(r.annual.posted_delta)).toBe(due);
    expect(Number(r.annual.resulting_balance)).toBe(due);
    expect(await ledgerRows(pl)).toEqual([expect.objectContaining({ entry_type: "accrual", amt: due, reference_type: "balance_confirmation" })]);
    // a correction to the same figure (imported mode, the figure already includes the grant) posts nothing and keeps history
    const c = await confirm(U.hr, pl, { annual: imported(due), reason: "Re-checked against the contract start" });
    expect(c.annual.kind).toBe("correction");
    expect(Number(c.annual.posted_delta)).toBe(0);
    expect(await annualNet(pl)).toBe(due);
    // a genuinely future confirmation is still refused: one day after POLAND's business date (not Dubai's)
    await expect(confirm(U.hr, pl, { through: addDays(todayPL, 1), annual: imported(due), reason: "future" })).rejects.toThrow(/future/i);
    // a second fresh start is refused (a confirmation and a ledger row exist)
    await expect(confirm(U.hr, pl, { annual: { figure: 0, mode: "fresh_start" }, reason: "again" })).rejects.toThrow(/fresh start/i);
    // imported_balance on a different new starter posts only the difference (here none)
    const ae = await employee("freshImported", { hire: today, created: new Date().toISOString() });
    const i = await confirm(U.hr, ae, { annual: imported(0) });
    expect(Number(i.annual.posted_delta)).toBe(0);
    expect(await ledgerRows(ae)).toHaveLength(0);
  });

    it("exact match posts no ledger row but records the confirmation; the opening balance and the manual adjustment stay untouched", async () => {
    const before = await ledgerRows(EMP.h7!);
    const compBefore = await compRows(EMP.h7!);
    const r = await confirm(U.hr, EMP.h7!, { annual: imported(18, 60), recovery: { figure: 25 } });
    expect(Number(r.annual.posted_delta)).toBe(0);
    expect(Number(r.recovery.posted_delta)).toBe(0);
    expect(await ledgerRows(EMP.h7!)).toEqual(before);
    expect(await compRows(EMP.h7!)).toEqual(compBefore);
    expect((await confs(EMP.h7!)).map((c) => `${c.leave_kind}:${c.status}`).sort()).toEqual(["annual:current", "recovery:current"]);
    // h8: a manual adjustment of 4, HR confirms 4
    const r8 = await confirm(U.hr, EMP.h8!, { annual: imported(4, 60) });
    expect(Number(r8.annual.posted_delta)).toBe(0);
    expect(await annualNet(EMP.h8!)).toBe(4);
  });

  it("unchanged vs corrected: a correction supersedes the old record, posts only the difference, keeps every past row", async () => {
    const same = await confirm(U.hr, EMP.h7!, { annual: imported(18, 60), reason: "Re-checked: no change" });
    expect(same.annual.kind).toBe("correction");
    expect(Number(same.annual.posted_delta)).toBe(0);
    const fix = await confirm(U.hr, EMP.h7!, { annual: imported(15.5, 60), reason: "Three and a half days taken before go-live" });
    expect(Number(fix.annual.posted_delta)).toBe(-2.5);
    expect(await annualNet(EMP.h7!)).toBe(15.5);
    const all = (await confs(EMP.h7!)).filter((c) => c.leave_kind === "annual");
    expect(all.map((c) => `${c.kind}:${c.status}`)).toEqual(["confirmation:superseded", "correction:superseded", "correction:current"]);
    expect(all[1]!.supersedes_id).toBe(all[0]!.id);
    expect(all[2]!.supersedes_id).toBe(all[1]!.id);
    expect(await ledgerRows(EMP.h7!)).toEqual([
      expect.objectContaining({ entry_type: "adjustment", amt: 18, reference_type: "opening_balance" }),
      expect.objectContaining({ entry_type: "adjustment", amt: -2.5, reference_type: "balance_confirmation", reference_id: fix.annual.confirmation_id }),
    ]);
    // a change needs a reason
    await expect(confirm(U.hr, EMP.h7!, { annual: imported(16, 60) })).rejects.toThrow(/reason is required/i);
    // history is readable and distinguishable in the facts
    const f = await facts(U.hr, EMP.h7!);
    expect(f.annual.history.map((h: Row) => h.kind)).toEqual(["correction", "correction", "confirmation"]);
    expect(f.annual.current.id).toBe(fix.annual.confirmation_id);
  });

  it("earlier approved future absence is never subtracted twice; its cancellation and a lower figure are handled", async () => {
    const e = await employee("future", { annual: 30 });
    const start = addDays(today, 10);
    const rid = await approved(e, start, addDays(start, 4), 5); // 5 days already deducted at approval
    const f = await facts(U.hr, e);
    expect(Number(f.annual.ledger_net)).toBe(25);
    expect(Number(f.annual.future_deducted_days)).toBe(5);
    expect(Number(f.annual.figure_as_of_date)).toBe(30);
    const r = await confirm(U.hr, e, { annual: imported(30, 60) }); // HR: 30 through today
    expect(Number(r.annual.posted_delta)).toBe(0); // the 5 are not subtracted twice
    expect(Number(r.annual.resulting_balance)).toBe(25);
    expect(await annualNet(e)).toBe(25);
    // lower than the deducted future leave is refused (would go negative)
    await expect(confirm(U.hr, e, { annual: imported(3, 60), reason: "x" })).rejects.toThrow(/already deducted/i);
    // HR says 28: difference -2 on top of the future leave
    const r2 = await confirm(U.hr, e, { annual: imported(28, 60), reason: "Two days taken earlier" });
    expect(Number(r2.annual.posted_delta)).toBe(-2);
    expect(await annualNet(e)).toBe(23);
    // cancellation of the absence afterwards: the deduction is reversed, the facts follow, nothing is re-posted
    await admin(`update leave_requests set status = 'cancelled' where id = '${rid}';
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, created_by)
      select employee_id, 'annual', '${today}', 'reversal', 5, 'leave_request', '${rid}', id, '${U.hr}' from leave_ledger where reference_id = '${rid}' and entry_type = 'deduction'`);
    const after = await facts(U.hr, e);
    expect(Number(after.annual.future_deducted_days)).toBe(0);
    expect(Number(after.annual.ledger_net)).toBe(28);
    expect(Number(after.annual.current.hr_figure)).toBe(28);
  });

  // The guard refuses a request whose charged days do not equal what the leave calendar counts for its dates (here Mon-Fri, no holidays). So the days recorded must be derived from the
  // dates, never fixed: seven CONSECUTIVE days always hold exactly five weekdays, whatever weekday the run happens on. (An eight-day span with a fixed total of six was valid on only some weekdays.)
  const weekdays = (from: string, to: string) => { let c = 0; for (let d = from; d <= to; d = addDays(d, 1)) { const w = new Date(d + "T00:00:00Z").getUTCDay(); if (w >= 1 && w <= 5) c += 1; } return c; }; // independent of the database function
  const spans = async (anchor: string | null) => {
    const asOf = anchor ?? today;
    const e = await employee(`spanning${anchor ?? ""}`, { annual: 20 });
    const start = addDays(asOf, -2);
    const end = addDays(asOf, 4); // seven consecutive days spanning the date
    const total = weekdays(start, end);
    expect(total).toBe(5);
    // the fixture calendar agrees with that independent count, for the whole request and for the days after the date
    expect(Number((await admin(`select leave_expected_total_days('AE', '${start}', '${end}', false, false) as d`))[0]!.d)).toBe(total);
    const after = weekdays(addDays(asOf, 1), end);
    expect(Number((await admin(`select leave_expected_total_days('AE', '${addDays(asOf, 1)}', '${end}', false, false) as d`))[0]!.d)).toBe(after);
    await approved(e, start, end, total, { deduct: total });
    const f = await facts(U.hr, e, anchor);
    // a refusal or an unreadable result must fail here with its own reason, not as "0 is not N" (Number(null) is 0)
    expect(f.annual.reconstruct_note ?? null).toBeNull();
    expect(f.annual.reconstructable).toBe(true);
    expect(f.annual.future_deducted_days).not.toBeNull();
    return { f, after, total };
  };
  it("an approved absence that SPANS the date is apportioned (days after the date only); an unrecountable one is refused", async () => {
    const e0 = await spans(null);
    const expected = Math.round((e0.total * e0.after / e0.total) * 100) / 100;
    expect(Number(e0.f.annual.future_deducted_days)).toBe(expected);
    expect(Number(e0.f.annual.figure_as_of_date)).toBe(20 - e0.total + expected);
    // no active leave policy for a country: the request cannot be recounted, so that date cannot be confirmed
    const e = await employee("spanning-refused", { annual: 20 });
    await approved(e, addDays(today, -2), addDays(today, 4), 5, { deduct: 5 });
    await admin(`update policy_versions set effective_to = '2020-01-02' where id = '${POLICY}'`);
    try {
      const g = await facts(U.hr, e);
      expect(g.annual.reconstructable).toBe(false);
      expect(g.annual.reconstruct_note).toMatch(/cannot be counted/i);
      await expect(confirm(U.hr, e, { annual: imported(14, 60) })).rejects.toThrow(/cannot be counted/i);
    } finally {
      await admin(`update policy_versions set effective_to = null where id = '${POLICY}'`);
    }
  });

  it("all seven weekdays: for every weekday as the confirmation date, the seven-day shape is valid and apportioned; the old eight-day shape with a fixed six is valid only when it holds six weekdays", async () => {
    // The confirmation date is always today, so the weekday of the run cannot be chosen. This calls the database guard (the function behind the confirmation) directly for seven consecutive dates,
    // which are every weekday once, and checks it against an independent JS count of weekdays.
    const days = new Set<number>(); const eight = new Set<number>();
    for (let k = 0; k < 7; k += 1) {
      const date = addDays(today, k); days.add(new Date(date + "T00:00:00Z").getUTCDay());
      const start = addDays(date, -2), end = addDays(date, 4), after = weekdays(addDays(date, 1), end);
      const e = await employee(`wk${k}`, { annual: 20 });
      await approved(e, start, end, 5, { deduct: 5 });
      const seven = (await admin(`select lbc_annual_future_detail('${e}', '${date}') as v`))[0]!.v as Row;
      expect(seven.refuse).toBeNull();
      expect(Number(seven.future)).toBe(after);
      // control: the earlier eight-day shape with a fixed total of six
      const oldEnd = addDays(date, 5), w = weekdays(start, oldEnd); eight.add(w);
      const o = await employee(`wk6-${k}`, { annual: 20 });
      await approved(o, start, oldEnd, 6, { deduct: 6 });
      const six = (await admin(`select lbc_annual_future_detail('${o}', '${date}') as v`))[0]!.v as Row;
      if (w === 6) { expect(six.refuse).toBeNull(); expect(Number(six.future)).toBe(weekdays(addDays(date, 1), oldEnd)); }
      else { expect(six.future).toBeNull(); expect(String(six.refuse)).toMatch(/day counts do not add up to the days charged/i); }
    }
    expect(days.size).toBe(7);
    expect([...eight].sort()).toEqual([5, 6]); // both the valid six-day control and the refused five-day case were exercised
  });
  it("a request whose recorded days do not match its dates is still refused, with its own reason (the earlier fixed total of six on a five-weekday span)", async () => {
    const e = await employee("mismatch", { annual: 20 });
    const start = addDays(today, -2), end = addDays(today, 4); // five weekdays
    await approved(e, start, end, 6, { deduct: 6 });
    const f = await facts(U.hr, e);
    expect(f.annual.reconstructable).toBe(false);
    expect(f.annual.future_deducted_days).toBeNull();
    expect(f.annual.reconstruct_note).toMatch(/day counts do not add up to the days charged/i);
  });

  it("pending requests are shown separately and never counted", async () => {
    const e = await employee("pend", { annual: 12 });
    await pending(e, addDays(today, 20), addDays(today, 21), 2);
    const f = await facts(U.hr, e);
    expect(Number(f.annual.pending_request_days)).toBe(2);
    expect(Number(f.annual.figure_as_of_date)).toBe(12);
    const r = await confirm(U.hr, e, { annual: imported(12, 60) });
    expect(Number(r.annual.posted_delta)).toBe(0);
    expect(Number(r.annual.resulting_balance)).toBe(12);
  });

  it("a past date is accepted only when it can be reconstructed", async () => {
    const hire = addDays(today, -5);
    const fresh = await employee("pastFresh", { hire, created: `${hire}T00:00:00Z` });
    const f = await facts(U.hr, fresh);
    expect(f.confirmed_through).toBe(hire);
    expect(f.annual.reconstructable).toBe(true);
    expect(f.annual.fresh_start_allowed).toBe(true);
    const ok = await confirm(U.hr, fresh, { annual: { figure: 0, mode: "fresh_start", entitlement_covered: 0, grant_due: 0, basis: {} } });
    expect(Number(ok.annual.posted_delta)).toBe(0);
    // rows were posted after yesterday: yesterday cannot be rebuilt
    const e = await employee("pastBad", { annual: 10 });
    const y = addDays(today, -1);
    const g = await facts(U.hr, e, y);
    expect(g.annual.reconstructable).toBe(false);
    expect(g.annual.reconstruct_note).toMatch(/confirm the figure the person has today/i);
    await expect(confirm(U.hr, e, { through: y, annual: imported(10, 60) })).rejects.toThrow(/confirm the figure the person has today/i);
    // before the hire date and in the future are refused
    await expect(confirm(U.hr, fresh, { through: addDays(hire, -1), annual: imported(0, 0), reason: "x" })).rejects.toThrow(/before the hire date/i);
    await expect(confirm(U.hr, fresh, { through: addDays(today, 1), annual: imported(0, 0), reason: "x" })).rejects.toThrow(/future/i);
  });

  it("an annual confirmation whose basis cannot be computed posts the difference, is needs_review and says why", async () => {
    const e = await employee("noBasis", { country: "PL" }); // Poland with no contract history: the calculator is blocked, so is the database
    const r = await confirm(U.hr, e, { annual: { figure: 7, mode: "imported_balance", basis_missing_reason: "Poland: no FTE history on the contract" } });
    expect(r.annual.status).toBe("needs_review");
    expect(await annualNet(e)).toBe(7);
    const st = (await statusFor(U.hr)).find((x) => x.employee_id === e)!;
    expect(st.annual_status).toBe("needs_review");
    expect(st.annual_reason).toMatch(/FTE history/);
    await expect(confirm(U.hr, e, { annual: { figure: 7, mode: "imported_balance", basis_missing_reason: "" }, reason: "x" })).rejects.toThrow(/basis/i);
  });

  it("the entitlement is the database's own number: a wrong figure, a wrong grant or a basis that does not belong is refused and nothing is written", async () => {
    const e = await employee("bounds");
    await expect(confirm(U.hr, e, { annual: { figure: 5, mode: "imported_balance", entitlement_covered: 999 } })).rejects.toThrow(/do not match the policy calculation/i);
    await expect(confirm(U.hr, e, { annual: { figure: 5, mode: "imported_balance", entitlement_covered: -1 } })).rejects.toThrow();
    await expect(confirm(U.hr, e, { annual: { figure: 5, mode: "imported_balance", grant_due: 5 } })).rejects.toThrow(/fresh start/i);
    expect(await confs(e)).toHaveLength(0);
    expect(await ledgerRows(e)).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
  describe("Recovery", () => {
    it("unknown dates: acknowledge_unclassified keeps the undated 25 intact and adds an undated flagged credit; a mismatching breakdown is rejected", async () => {
      const e = await employee("rec1", { comp: 25 });
      expect(await spendable(e)).toBe(25);
      await expect(confirm(U.hr, e, { recovery: { figure: 30 } })).rejects.toThrow(/higher than the shared balance/i);
      await expect(confirm(U.hr, e, { recovery: { figure: 30, breakdown: [{ days: 4, earned_date: addDays(today, -10) }] } })).rejects.toThrow(/adds up to 4\.00 but the increase is 5\.00/i);
      await expect(confirm(U.hr, e, { recovery: { figure: 30, acknowledge_unclassified: true, breakdown: [{ days: 5, earned_date: addDays(today, -10) }] } })).rejects.toThrow(/not both/i);
      await expect(confirm(U.hr, e, { recovery: { figure: 30, breakdown: [{ days: 5 }] } })).rejects.toThrow(/earned date or an expiry date/i);
      expect(await compRows(e)).toHaveLength(1); // nothing was written by the refusals
      const r = await confirm(U.hr, e, { recovery: { figure: 30, acknowledge_unclassified: true }, reason: "Five days carried from before the system; dates unknown" });
      expect(Number(r.recovery.posted_delta)).toBe(5);
      expect(Number(r.recovery.unclassified_days)).toBe(5);
      const rows = await compRows(e);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ days: 25, source: "opening_balance", expiry: null }); // untouched
      expect(rows[1]).toMatchObject({ days: 5, source: "unclassified_confirmation", expiry: null, reference_type: "balance_confirmation", reference_id: r.recovery.confirmation_id });
      expect(await spendable(e)).toBe(30);
      const f = await facts(U.hr, e);
      expect(f.recovery.status).toBe("needs_review");
      expect(Number(f.recovery.unclassified_days)).toBe(5);
      expect(Number(f.recovery.undated_days)).toBe(30);
      expect(f.recovery.credits.filter((c: Row) => c.unclassified)).toHaveLength(1);
      // Annual can be confirmed independently while Recovery needs review
      const a = await confirm(U.hr, e, { annual: imported(0, 0) });
      expect(a.annual.status).toBe("confirmed");
      const st = (await statusFor(U.hr)).find((x) => x.employee_id === e)!;
      expect([st.annual_status, st.recovery_status]).toEqual(["confirmed", "needs_review"]);
    });

    it("a valid dated breakdown adds dated credits whose expiry comes only from the earned date plus the existing window length, or a given expiry date", async () => {
      const e = await employee("rec2", { comp: 25 });
      const d1 = addDays(today, -30);
      const exp2 = addDays(today, 40);
      const r = await confirm(U.hr, e, { recovery: { figure: 28, breakdown: [{ days: 2, earned_date: d1 }, { days: 1, expiry_date: exp2, note: "document 12" }] }, reason: "Dates from the paper register" });
      expect(Number(r.recovery.posted_delta)).toBe(3);
      const rows = (await compRows(e)).filter((x) => x.source === "confirmation_dated");
      expect(rows).toHaveLength(2);
      rows.sort((a, b) => Number(b.days) - Number(a.days)); // rows made in one transaction share a timestamp: order by size, not by insertion
      expect(rows[0]).toMatchObject({ days: 2, txn: d1, expiry: addDays(d1, 180) }); // 180 = the existing window length (platform default; no period snapshot in the fixture)
      expect(rows[1]).toMatchObject({ days: 1, expiry: exp2 });
      expect(await spendable(e)).toBe(28);
      // an already-expired part is refused: the figure must only hold days that can still be spent
      await expect(confirm(U.hr, e, { recovery: { figure: 30, breakdown: [{ days: 2, earned_date: addDays(today, -300) }] }, reason: "x" })).rejects.toThrow(/already expired/i);
    });

    it("reduction: allowed only when one credit can absorb it, as a linked reversal; otherwise refused and pointed to the existing approval", async () => {
      const e = await employee("rec3", { comp: 25 });
      const r = await confirm(U.hr, e, { recovery: { figure: 20 }, reason: "Five days were used before go-live" });
      expect(Number(r.recovery.posted_delta)).toBe(-5);
      const rows = await compRows(e);
      expect(rows[1]).toMatchObject({ entry_type: "reversal", days: -5, reference_type: "balance_confirmation", reversal_of_id: rows[0]!.id });
      expect(await spendable(e)).toBe(20);
      // two credits hold days: a further reduction is ambiguous and refused, nothing written
      const e2 = await employee("rec4", { comp: 25 });
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${e2}', '${addDays(today, -5)}', 'earned', 5, 'holiday_worked', '${addDays(today, 175)}', '${U.hr}')`);
      const before = await compRows(e2);
      await expect(confirm(U.hr, e2, { recovery: { figure: 28 }, reason: "x" })).rejects.toThrow(/held in 2 credit\(s\)[\s\S]*no other screen that reduces these credits/i);
      expect(await compRows(e2)).toEqual(before);
      // more than the single credit holds is refused too
      await expect(confirm(U.hr, e, { recovery: { figure: 0.5 }, reason: "x" })).resolves.toBeTruthy(); // 20 -> 0.5 is within the single credit
      await expect(confirm(U.hr, e, { recovery: { figure: 400.5 }, reason: "x" })).rejects.toThrow(/between 0 and 400/);
    });

    it("shared spendable parity: the figure equals comp_day_spendable and the per-credit view adds up to it", async () => {
      const e = await employee("rec5", { comp: 10 });
      await confirm(U.hr, e, { recovery: { figure: 14, breakdown: [{ days: 4, earned_date: addDays(today, -3) }] }, reason: "Four days from the register" });
      const lots = await admin(`select coalesce(sum(lot_remaining) filter (where not lot_lapsed), 0)::float8 as s from comp_day_replay_lots('${e}')`);
      expect(lots[0]!.s).toBe(14);
      expect(await spendable(e)).toBe(14);
      const sp = await admin(`select spendable::float8 as s, review_needed from comp_day_replay('${e}')`);
      expect(sp[0]).toMatchObject({ s: 14, review_needed: 0 });
    });

    it("later classification: classifies only the remaining units once, with a traceable link, without duplicating the balance; a lapsed part is shown first and expires only when the sweep runs", async () => {
      const e = await employee("cls", { comp: 25 });
      const c = await confirm(U.hr, e, { recovery: { figure: 30, acknowledge_unclassified: true }, reason: "dates unknown" });
      const credit = (await compRows(e)).find((x) => x.source === "unclassified_confirmation")!.id as string;
      const ledgerSumBefore = (await compRows(e)).reduce((s, x) => s + x.days, 0);
      const parts = [{ days: 3, earned_date: addDays(today, -10), note: "register p3" }, { days: 2, earned_date: addDays(today, -200), note: "register p9" }];
      const token = (await facts(U.hr, e)).evidence_token as string;
      const prev = await db.asUser(U.hr, async (q) => (await q("select hr_preview_recovery_classification($1, $2, $3::jsonb) as v", [e, credit, JSON.stringify(parts)])).rows[0].v as Row);
      expect(prev.valid).toBe(false);
      expect(prev.problems[0]).toMatch(/Part 2 expired on/);
      expect(Number(prev.spendable_now)).toBe(30);
      const withAck = [parts[0], { ...parts[1], acknowledge_lapsed: true }];
      const prev2 = await db.asUser(U.hr, async (q) => (await q("select hr_preview_recovery_classification($1, $2, $3::jsonb) as v", [e, credit, JSON.stringify(withAck)])).rows[0].v as Row);
      expect(prev2.valid).toBe(true);
      expect(Number(prev2.lapsing_days)).toBe(2);
      expect(Number(prev2.spendable_after)).toBe(28);
      const classify = (uid: string, parts_: unknown, key = id(), reason: string | null = "Found in the paper register", tok = token, credit_ = credit) =>
        db.asUserCommit(uid, async (q) => (await q("select hr_classify_recovery_credit($1, $2, $3::jsonb, $4, $5, $6) as v", [e, credit_, JSON.stringify(await echoClassify(e, credit_, parts_ as Row[])), reason, tok, key])).rows[0].v as Row);
      await expect(classify(U.hr, parts)).rejects.toThrow(/Part 2 expired on/); // never silently
      await expect(classify(U.hr, [parts[0]])).rejects.toThrow(/add up to 3 but 5/i);
      await expect(classify(U.hr, withAck, id(), null)).rejects.toThrow(/reason is required/i);
      const key = id();
      const r = await classify(U.hr, withAck, key);
      expect(Number(r.classified_days)).toBe(5);
      expect(Number(r.lapsing_days)).toBe(2);
      const rows = await compRows(e);
      const void_ = rows.find((x) => x.entry_type === "reversal")!;
      expect(void_).toMatchObject({ days: -5, reversal_of_id: credit, reference_type: "recovery_classification", reference_id: r.classification_id });
      const dated = rows.filter((x) => x.source === "classified_recovery");
      expect(dated.map((d) => d.days).sort()).toEqual([2, 3]);
      expect(dated.every((d) => d.reference_id === r.classification_id)).toBe(true);
      expect(rows.reduce((s, x) => s + x.days, 0)).toBe(ledgerSumBefore); // not duplicated: -5 + 3 + 2
      expect(await spendable(e)).toBe(28); // the lapsed part is not spendable
      expect((await facts(U.hr, e)).recovery.unclassified_days).toEqual(0);
      // once: a second classification of the same credit, or an exact replay, does not post again
      const again = await classify(U.hr, withAck, key);
      expect(again.replayed).toBe(true);
      expect((await compRows(e)).length).toBe(rows.length);
      await expect(classify(U.hr, withAck, key, "a different reason")).rejects.toThrow(/different classification/i);
      const t2 = (await facts(U.hr, e)).evidence_token as string;
      await expect(classify(U.hr, withAck, id(), "again", t2)).rejects.toThrow(/no remaining days|already classified/i);
      // the opening 25 can not be classified through this route
      const opening = rows.find((x) => x.source === "opening_balance")!.id as string;
      await expect(classify(U.hr, [{ days: 25, earned_date: addDays(today, -10) }], id(), "x", t2, opening)).rejects.toThrow(/Only an unclassified credit/i);
      // the lapsed part expires only when the owner's switch is on and the job posts it
      const rowsBeforeSweep = await compRows(e);
      const lapsedRow = dated.find((d) => d.days === 2)!;
      const sweepRow = { employee_id: e, credit_id: lapsedRow.id, days: 2, txn_date: today, idempotency_key: `expiry:${lapsedRow.id}` };
      const off = await admin(`select comp_expiry_post_batch('${id()}', '${JSON.stringify([sweepRow])}'::jsonb) as v`);
      expect(off[0]!.v.rows[0]).toMatchObject({ outcome: "refused", reason: expect.stringMatching(/switched off/) });
      expect(await compRows(e)).toEqual(rowsBeforeSweep);
      expect(c).toBeTruthy();
    });

    it("unsafe or ambiguous reductions are refused when review items exist", async () => {
      const e = await employee("rec6", { comp: 5 });
      // an overspend: a spend larger than the credit leaves review items, so a figure cannot be confirmed over it
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, created_by) values ('${e}', '${today}', 'redeemed', -8, 'leave_request', '${U.hr}')`);
      await expect(confirm(U.hr, e, { recovery: { figure: 0 }, reason: "x" })).rejects.toThrow(/need HR review first/i);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
  describe("repeated confirmation, stale evidence and access", () => {
    it("repeating the same confirmation replays; a different content under the same key is refused; the same token after a change is stale", async () => {
      const e = await employee("idem", { annual: 9, opening: true });
      const f = await facts(U.hr, e);
      const args = { annual: await annualFor(e, 9), recovery: { figure: 0 }, token: f.evidence_token as string, key: id() };
      const first = await confirm(U.hr, e, args);
      const rowsAfter = (await confs(e)).length;
      const replay = await confirm(U.hr, e, args);
      expect(replay.replayed).toBe(true);
      expect(replay.annual.confirmation_id).toBe(first.annual.confirmation_id);
      expect((await confs(e)).length).toBe(rowsAfter);
      await expect(confirm(U.hr, e, { ...args, annual: await annualFor(e, 10), reason: "different" })).rejects.toMatchObject({ code: "22023" });
      // a new key with the OLD token: the state moved on (the confirmation itself), so it is stale
      await expect(confirm(U.hr, e, { annual: imported(9, 60), token: f.evidence_token as string, reason: "again" })).rejects.toMatchObject({ code: "40001", message: STALE });
      await expect(confirm(U.hr, e, { annual: imported(9, 60), token: "", reason: "again" })).rejects.toMatchObject({ code: "40001" });
    });

    it("at least one figure is required and a blank stays unconfirmed", async () => {
      const e = await employee("blank");
      await expect(confirm(U.hr, e, { annual: undefined, recovery: undefined })).rejects.toThrow(/at least one figure/i);
      expect(await confs(e)).toHaveLength(0);
      const st = (await statusFor(U.hr)).find((x) => x.employee_id === e)!;
      expect(st.annual_status).toBe("pending");
    });

    it("denials: inactive HR, wrong company, employee without HR role, anonymous; no probing difference", async () => {
      const e = await employee("deny", { annual: 3 });
      const tok = (await facts(U.hr, e)).evidence_token as string;
      for (const uid of [U.hrInactive, U.hrB, U.emp, USR.deny!]) {
        await expect(facts(uid, e)).rejects.toThrow(DENIED);
        await expect(confirm(uid, e, { annual: imported(3, 60), token: tok, through: today })).rejects.toThrow(DENIED);
      }
      await expect(facts(U.hr, id())).rejects.toThrow(DENIED); // an unknown employee reads exactly like a forbidden one
      await expect(facts(null, e)).rejects.toThrow(/permission denied/i); // anonymous: no EXECUTE at all
      await expect(confirm(null, e, { annual: imported(3, 60), token: tok, through: today })).rejects.toThrow(/permission denied/i);
      expect(await confs(e)).toHaveLength(0);
      expect(await annualNet(e)).toBe(3);
    });

    it("direct database access: authenticated users cannot write the new tables or read them as the wrong HR; helpers and service functions are not callable", async () => {
      const e = await employee("direct", { annual: 3 });
      const r = await confirm(U.hr, e, { annual: imported(3, 60) });
      const confId = r.annual.confirmation_id as string;
      // reads: HR of the company only
      expect((await db.asUser(U.hr, async (q) => (await q("select id from leave_balance_confirmations where employee_id = $1", [e])).rows)).length).toBe(1);
      for (const uid of [U.hrB, U.emp, USR.direct!, U.hrInactive]) expect((await db.asUser(uid, async (q) => (await q("select id from leave_balance_confirmations where employee_id = $1", [e])).rows)).length).toBe(0);
      expect((await db.asUser(null, async (q) => (await q("select id from leave_balance_confirmations")).rows)).length).toBe(0);
      // writes: no direct insert, update or delete for anybody (RLS has no write policy)
      await expect(db.asUser(U.hr, async (q) => q(`insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
        values ($1, $2, 'annual', 'confirmation', 'confirmed', current_date, 1, 0, 1, 1, now(), 't', 'h', 'direct-1', $3)`, [e, CO.a, U.hr]))).rejects.toThrow(/row-level security|permission denied/i);
      const upd = await db.asUser(U.hr, async (q) => q("update leave_balance_confirmations set hr_figure = 99 where id = $1", [confId]));
      expect(upd.rowCount).toBe(0);
      const del = await db.asUser(U.hr, async (q) => q("delete from leave_balance_confirmations where id = $1", [confId]));
      expect(del.rowCount).toBe(0);
      // even a superuser path cannot rewrite a record: only status current -> superseded is allowed
      await expect(admin(`update leave_balance_confirmations set hr_figure = 99 where id = '${confId}'`)).rejects.toThrow(/cannot be changed/i);
      await expect(admin(`delete from leave_balance_confirmations where id = '${confId}'`)).rejects.toThrow(/cannot be deleted/i);
      // the other new tables: no policy, no rows, no writes
      expect((await db.asUser(U.hrB, async (q) => (await q("select 1 from recovery_credit_classifications")).rows)).length).toBe(0);
      for (const t of ["recovery_credit_classifications_none", "automation_job_settings", "automation_job_runs"]) {
        if (t.endsWith("_none")) continue;
        expect((await db.asUser(U.hr, async (q) => (await q(`select 1 from ${t}`)).rows)).length).toBe(0);
        await expect(db.asUser(U.hr, async (q) => q(`delete from ${t}`).then((x) => { if (x.rowCount) throw new Error("deleted"); return x; }))).resolves.toBeTruthy();
      }
      await expect(db.asUser(U.hr, async (q) => q("update automation_job_settings set enabled = true"))).resolves.toMatchObject({ rowCount: 0 });
      expect((await admin(`select enabled from automation_job_settings`)).every((x) => x.enabled === false)).toBe(true);
      // internal helpers and the service-only functions are not callable by a signed-in user
      for (const call of ["lbc_facts($1, null)", "lbc_evidence_token($1)", "comp_day_replay_lots($1)", "lbc_annual_grants_after($1, now())", "automation_job_enabled('leave_accrual')", "automation_record_run('leave_accrual', 'success', null, '{}')"])
        await expect(db.asUser(U.hr, async (q) => q(`select ${call}`, call.includes("$1") ? [e] : []))).rejects.toThrow(/permission denied/i);
      for (const call of ["leave_accrual_post_batch($1, '[]'::jsonb)", "comp_expiry_post_batch($1, '[]'::jsonb)"])
        await expect(db.asUser(U.hr, async (q) => q(`select ${call}`, [id()]))).rejects.toThrow(/permission denied/i);
      // direct ledger writes by HR still follow the existing ledger policy (untouched): HR cannot post as another company
      await expect(db.asUser(U.hrB, async (q) => q(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ($1, 'annual', current_date, 'adjustment', 1, $2)`, [e, U.hrB]))).rejects.toThrow(/row-level security/i);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
  describe("atomicity and concurrency (two real connections)", () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    async function waitForBlockedLock() {
      for (let i = 0; i < 100; i++) {
        const r = await admin(`select count(*)::int as c from pg_locks where locktype = 'advisory' and not granted`);
        if (r[0]!.c > 0) return;
        await sleep(50);
      }
      throw new Error("the second connection never blocked on the employee lock");
    }

    it("two simultaneous confirmations of the same employee with the same evidence: one wins, the other is stale; exactly one set of rows exists", async () => {
      const e = await employee("race1", { annual: 10, opening: true });
      const tok = (await facts(U.hr, e)).evidence_token as string;
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const bases: Record<number, Row> = { 12: await annualFor(e, 12), 14: await annualFor(e, 14) };
      const call = (key: string, figure: number, hold: boolean) => db.asUserCommit(U.hr, async (q) => {
        const v = (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v", [e, today, JSON.stringify(bases[figure]), "race", tok, key])).rows[0].v as Row;
        if (hold) await gate;
        return v;
      });
      const a = call(id(), 12, true);
      await sleep(200);
      const b = call(id(), 14, false).then((v) => ({ ok: v }), (err) => ({ err }));
      await waitForBlockedLock();
      release();
      const winner = await a;
      const loser = await b;
      expect(Number(winner.annual.posted_delta)).toBe(2);
      expect((loser as Row).err).toMatchObject({ code: "40001", message: STALE });
      expect(await annualNet(e)).toBe(12);
      expect((await confs(e)).filter((c) => c.status === "current")).toHaveLength(1);
      expect(await ledgerRows(e)).toHaveLength(2);
    });

    it("the same request sent twice at once posts once (idempotency under the lock)", async () => {
      const e = await employee("race2", { annual: 10, opening: true });
      const tok = (await facts(U.hr, e)).evidence_token as string;
      const key = id();
      const frozen = await annualFor(e, 11);
      const run = () => db.asUserCommit(U.hr, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v", [e, today, JSON.stringify(frozen), "same", tok, key])).rows[0].v as Row);
      const results = await Promise.all([run(), run(), run()]);
      expect(results.filter((r) => r.replayed === false)).toHaveLength(1);
      expect(new Set(results.map((r) => r.annual.confirmation_id)).size).toBe(1);
      expect(await annualNet(e)).toBe(11);
      expect((await ledgerRows(e)).filter((r) => r.reference_type === "balance_confirmation")).toHaveLength(1);
    });

    it("a leave cancellation (the employee's own call) that is in flight while the form is open: the confirmation is serialised after it and refuses stale evidence", async () => {
      const e = await employee("race3", { annual: 30 });
      const start = addDays(today, 10);
      const rid = await approved(e, start, addDays(start, 2), 3);
      const tok = (await facts(U.hr, e)).evidence_token as string;
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const cancel = db.asUserCommit(USR.race3!, async (q) => {
        await q("select cancel_leave_request($1)", [rid]);
        await gate;
      });
      await sleep(300);
      const frozen3 = await annualFor(e, 30);
      const conf = db.asUserCommit(U.hr, async (q) => (await q("select hr_confirm_leave_balances($1, $2, $3::jsonb, null, $4, $5, $6) as v", [e, today, JSON.stringify(frozen3), "x", tok, id()])).rows[0].v).then(() => "ok", (err) => err);
      await waitForBlockedLock();
      release();
      await cancel;
      const outcome = await conf;
      expect(outcome).toMatchObject({ code: "40001", message: STALE });
      expect(await annualNet(e)).toBe(30); // the cancellation restored the days; the confirmation wrote nothing
      expect(await confs(e)).toHaveLength(0);
    });

    it("a credit, an adjustment or an approval posted after the form was opened makes the evidence stale", async () => {
      const e = await employee("stale1", { annual: 5, comp: 3 });
      const tok = (await facts(U.hr, e)).evidence_token as string;
      await admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', current_date, 'adjustment', 1, '${U.hr}')`);
      await expect(confirm(U.hr, e, { annual: imported(5, 60), token: tok, through: today })).rejects.toMatchObject({ code: "40001" });
      const tok2 = (await facts(U.hr, e)).evidence_token as string;
      await admin(`insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, created_by) values ('${e}', current_date, 'earned', 1, 'holiday_worked', current_date + 100, '${U.hr}')`);
      await expect(confirm(U.hr, e, { recovery: { figure: 3 }, token: tok2, through: today })).rejects.toMatchObject({ code: "40001" });
      const tok3 = (await facts(U.hr, e)).evidence_token as string;
      await approved(e, addDays(today, 30), addDays(today, 30), 1);
      await expect(confirm(U.hr, e, { annual: imported(6, 60), token: tok3, through: today })).rejects.toMatchObject({ code: "40001" });
      expect(await confs(e)).toHaveLength(0);
    });

    it("an injected failure in the Recovery part rolls back the Annual part too: nothing is partially written, and the same request can be retried", async () => {
      const e = await employee("fail1", { annual: 4, opening: true, comp: 2 });
      await admin(`create or replace function lbc_test_fail() returns trigger language plpgsql as $$ begin if new.source = 'unclassified_confirmation' then raise exception 'injected failure'; end if; return new; end $$;
        create trigger lbc_test_fail before insert on comp_day_ledger for each row execute function lbc_test_fail()`);
      const key = id();
      const tok = (await facts(U.hr, e)).evidence_token as string;
      const before = { l: await ledgerRows(e), c: await compRows(e) };
      await expect(confirm(U.hr, e, { annual: imported(9, 60), recovery: { figure: 5, acknowledge_unclassified: true }, reason: "x", key, token: tok, through: today })).rejects.toThrow(/injected failure/);
      expect(await confs(e)).toHaveLength(0);
      expect(await ledgerRows(e)).toEqual(before.l);
      expect(await compRows(e)).toEqual(before.c);
      expect((await facts(U.hr, e)).evidence_token).toBe(tok);
      await admin(`drop trigger lbc_test_fail on comp_day_ledger; drop function lbc_test_fail()`);
      const ok = await confirm(U.hr, e, { annual: imported(9, 60), recovery: { figure: 5, acknowledge_unclassified: true }, reason: "x", key, token: tok, through: today });
      expect(ok.replayed).toBe(false);
      expect(await annualNet(e)).toBe(9);
      expect(await spendable(e)).toBe(5);
    });

    it("an injected failure while posting the Annual difference leaves no confirmation row (record and ledger are one unit)", async () => {
      const e = await employee("fail2", { annual: 4, opening: true });
      await admin(`create or replace function lbc_test_fail2() returns trigger language plpgsql as $$ begin if new.reference_type = 'balance_confirmation' then raise exception 'injected ledger failure'; end if; return new; end $$;
        create trigger lbc_test_fail2 before insert on leave_ledger for each row execute function lbc_test_fail2()`);
      try {
        await expect(confirm(U.hr, e, { annual: imported(9, 60), reason: "x" })).rejects.toThrow(/injected ledger failure/);
        expect(await confs(e)).toHaveLength(0);
        expect(await annualNet(e)).toBe(4);
      } finally {
        await admin(`drop trigger lbc_test_fail2 on leave_ledger; drop function lbc_test_fail2()`);
      }
    });
  });
});
