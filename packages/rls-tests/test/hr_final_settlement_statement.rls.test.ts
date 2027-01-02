import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// HR Batch 1, row 96 part A: 20270126000800_hr_settlement_payroll_claims.sql (final settlement statement).
// Fictional companies and people only. Every expected figure below is worked out by hand in the comment beside it, not taken from the function under test.
const FIX = "20270126000800_hr_settlement_payroll_claims.sql";

const CO = { ae: randomUUID(), sa: randomUUID(), pl: randomUUID(), other: randomUUID() };
// hr2 also holds Finance and CEO for the UAE company (one person, three roles); subj is an HR Admin who is also the person leaving.
const U = {
  hr: randomUUID(), hr2: randomUUID(), fin: randomUUID(), fin2: randomUUID(), ceo: randomUUID(), cto: randomUUID(), staff: randomUUID(), subj: randomUUID(),
  hrOther: randomUUID(), finOther: randomUUID(), ceoOther: randomUUID(), gone: randomUUID(),
};
const POLICY_AE = randomUUID();
const NOT_PERMITTED = /not found, or you are not permitted/;

type Json = Record<string, any>;
type Item = { code: string; kind: string; component: string; owner: string; message: string };

describe("final settlement statement (row 96 part A)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Json>(sql: string) => (await db.seed(sql)).rows as T[];
  const call = async (user: string | null, sql: string, params: unknown[] = []) => (await db.asUserCommit(user, (q) => q(sql, params))).rows[0] as Json;
  const view = async (user: string | null, employee: string) => (await call(user, `select final_settlement_view($1) as v`, [employee])).v as Json;
  const save = async (user: string, employee: string, note: string | null = "Reconciled against the leave record and the contract.", fp?: string) =>
    (await call(user, `select final_settlement_save($1, $2, $3) as v`, [employee, fp ?? (await view(user, employee)).live.fingerprint, note])).v as Json;
  const financeCheck = async (user: string, id: string, note: string | null = "Checked pay, claims and currency.") => (await call(user, `select final_settlement_finance_check($1, $2) as v`, [id, note])).v as Json;
  const approve = async (user: string, id: string) => (await call(user, `select final_settlement_approve($1) as v`, [id])).v as Json;
  const reopen = async (user: string, id: string, reason: string | null) => (await call(user, `select final_settlement_reopen($1, $2) as v`, [id, reason])).v as Json;
  const stored = async (employee: string) => admin(`select to_jsonb(s) as j from final_settlement_statements s where employee_id = '${employee}' order by version_no`);
  const items = (v: Json, kind?: string) => (v.live.figures.unresolved as Item[]).filter((i) => !kind || i.kind === kind).map((i) => i.code).sort();

  let n = 0;
  /** A fictional leaver. Annual credits are posted as accrual rows on the dates given. */
  async function leaver(o: { company?: string; country?: string; hire: string; exit: string; salary?: number; currency?: string; userId?: string | null; credits?: [string, number][]; status?: string }) {
    const id = randomUUID();
    n++;
    const country = o.country ?? "AE";
    const company = o.company ?? (country === "SA" ? CO.sa : country === "PL" ? CO.pl : CO.ae);
    await admin(`
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, termination_date, employment_status)
        values ('${id}', ${o.userId ? `'${o.userId}'` : "null"}, 'FS${String(n).padStart(3, "0")}', '${company}', '${country}', 'Fic', 'Leaver${n}', '${o.hire}', '${o.exit}', '${o.status ?? "terminated"}');
      ${o.salary === 0 ? "" : `insert into compensation_details (employee_id, effective_from, base_salary, currency, created_by) values ('${id}', '${o.hire}', ${o.salary ?? 9000}, '${o.currency ?? (country === "SA" ? "SAR" : country === "PL" ? "PLN" : "AED")}', '${U.hr}');`}
    `);
    for (const [date, days] of o.credits ?? []) await credit(id, date, days);
    return id;
  }
  const credit = (employee: string, date: string, days: number, type = "accrual", ref: string | null = null) =>
    admin(`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${employee}', 'annual', '${date}', '${type}', ${days}, ${ref ? `'${ref}'` : "null"}, '${U.hr}')`);
  const validate = (user: string, company: string, country: string, component: string, o: { applies?: boolean; divisor?: number | null; rule?: string } = {}) =>
    call(user, `select settlement_method_validation_record($1, $2, $3, $4, $5, 'Fictional regime, unlimited contract', 'Basic pay only', $6, '2020-01-01', 'Worked example FIC-01', 'Fictional Local Reviewer', '2026-01-05') as v`,
      [company, country, component, o.applies ?? true, o.rule ?? "rule v1", o.divisor === undefined ? 30 : o.divisor]);
  async function claim(employee: string, amount: number, status = "approved", currency = "AED") {
    const id = randomUUID();
    // The total is kept equal to the claim's lines by the database, so the amount goes in as one line.
    await admin(`insert into reimbursement_claims (id, employee_id, currency, status) values ('${id}', '${employee}', '${currency}', 'draft');
      insert into reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount) values ('${id}', 1, '2025-08-01', 'travel', ${amount});
      update reimbursement_claims set status = '${status}' where id = '${id}';`);
    return id;
  }
  let period = 0;
  async function putOnRun(claimId: string, employee: string, amount: number, sent: boolean) {
    const run = randomUUID();
    period++;
    await admin(`
      insert into payroll_export_runs (id, company_id, period_month, period_year, status, generated_by, sent_at) values ('${run}', '${CO.ae}', ${(period % 12) + 1}, ${2040 + Math.floor(period / 12)}, '${sent ? "approved" : "draft"}', '${U.fin}', ${sent ? "now()" : "null"});
      insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, created_by) values ('${run}', '${employee}', 'reimbursement', ${amount}, 'AED', 'reimbursement_claim', '${claimId}', '${U.fin}');
    `);
    return run;
  }

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into auth.users (id, email) values ${Object.values(U).map((u) => `('${u}', '${u}@example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active', full_name = 'Fictional ' || left(id::text, 4) where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      update profiles set account_status = 'deactivated' where id = '${U.gone}';
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR'), ('PL', 'Poland', 'PLN') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values
        ('${CO.ae}', 'Fictional Settlement Co LLC', 'AE', 'AED'), ('${CO.sa}', 'Fictional Settlement Co KSA', 'SA', 'SAR'),
        ('${CO.pl}', 'Fictional Settlement Co sp. z o.o.', 'PL', 'PLN'), ('${CO.other}', 'Fictional Other Co LLC', 'AE', 'AED');
      insert into user_roles (user_id, role, company_id) values
        ('${U.hr}', 'hr_admin', '${CO.ae}'), ('${U.hr}', 'hr_admin', '${CO.sa}'), ('${U.hr}', 'hr_admin', '${CO.pl}'),
        ('${U.hr2}', 'hr_admin', '${CO.ae}'), ('${U.hr2}', 'finance', '${CO.ae}'), ('${U.hr2}', 'ceo', '${CO.ae}'),
        ('${U.fin}', 'finance', '${CO.ae}'), ('${U.fin}', 'finance', '${CO.sa}'), ('${U.fin}', 'finance', '${CO.pl}'),
        ('${U.fin2}', 'finance', '${CO.ae}'), ('${U.fin2}', 'cto', '${CO.ae}'),
        ('${U.ceo}', 'ceo', '${CO.ae}'), ('${U.cto}', 'cto', '${CO.ae}'), ('${U.staff}', 'employee', '${CO.ae}'),
        ('${U.subj}', 'hr_admin', '${CO.ae}'), ('${U.subj}', 'ceo', '${CO.ae}'),
        ('${U.hrOther}', 'hr_admin', '${CO.other}'), ('${U.finOther}', 'finance', '${CO.other}'), ('${U.ceoOther}', 'ceo', '${CO.other}'),
        ('${U.gone}', 'hr_admin', '${CO.ae}');
      insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by)
        values ('${POLICY_AE}', 'AE', 'end_of_service_benefit', 1, '2020-01-01', 'active', '{"tiers":[{"upToYears":5,"daysPerYear":21},{"upToYears":null,"daysPerYear":30}]}', '${U.hr}');
    `);
  }, 240_000);
  afterAll(async () => { await db.teardown(); });

  it("installs twice without error and leaves no API access to the tables", async () => {
    await db.applyMigration(FIX);
    for (const t of ["final_settlement_statements", "settlement_method_validations"]) {
      const grants = await admin(`select grantee, privilege_type from information_schema.role_table_grants where table_name = '${t}' and grantee in ('anon', 'authenticated', 'PUBLIC')`);
      expect(grants).toEqual([]);
    }
    const fns = await admin<{ n: string; anon: boolean; auth: boolean }>(`select p.proname as n, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and (p.proname like 'fss\\_%' or p.proname like 'final\\_settlement\\_%' or p.proname like 'settlement\\_method\\_validation%') order by 1`);
    expect(fns.filter((f) => f.anon)).toEqual([]);
    expect(fns.filter((f) => f.auth).map((f) => f.n)).toEqual(["final_settlement_approve", "final_settlement_correction_raise", "final_settlement_correction_review", "final_settlement_finance_check", "final_settlement_payment_answer", "final_settlement_payment_checks", "final_settlement_payment_tasks", "final_settlement_reopen", "final_settlement_save", "final_settlement_view", "settlement_method_validation_record", "settlement_method_validation_withdraw"]);
  });

  describe("with no validated method", () => {
    it("a missing method is never zero: leave pay, end-of-service benefit and the total are withheld, each with an owner", async () => {
      const e = await leaver({ company: CO.other, hire: "2021-01-01", exit: "2026-01-01", credits: [["2026-01-01", 150]] });
      const f = (await view(U.hrOther, e)).live.figures;
      expect(f.leave.amount).toBeNull();
      expect(f.leave.days).toBe(150);
      expect(f.eosb.amount).toBeNull();
      expect(f.eosb.status).toBe("withheld");
      expect(f.total).toBeNull();
      expect(f.can_be_final).toBe(false);
      const blocking = (f.unresolved as Item[]).filter((i) => i.kind === "blocking");
      expect(blocking.map((i) => i.code).sort()).toEqual(["eosb_method", "exit_leave_method"]);
      for (const i of blocking) {
        expect(i.message).toContain("method not validated");
        expect(i.owner).toBe("Local payroll reviewer and HR owner");
      }
      expect(f.payment_status).toBe("not tracked in OS");
    });
  });

  describe("method validation record", () => {
    it("only HR Admin of that company records it; replacing keeps the earlier record; it cannot be edited or deleted", async () => {
      const args = `'${CO.ae}', 'AE', 'exit_leave', true, 'rule v0', 'Fictional regime', 'Basic pay only', 30, '2020-01-01', 'Worked example FIC-00', 'Fictional Local Reviewer', '2026-01-05'`;
      for (const u of [U.fin, U.ceo, U.staff, U.hrOther, U.gone]) {
        await expect(call(u, `select settlement_method_validation_record(${args})`)).rejects.toThrow(/Only HR Admin of this company/);
      }
      await expect(call(null, `select settlement_method_validation_record(${args})`)).rejects.toThrow(/permission denied/);
      expect(await admin(`select 1 from settlement_method_validations`)).toEqual([]);
      // UAE exit leave needs the confirmed divisor; nothing is assumed.
      await expect(validate(U.hr, CO.ae, "AE", "exit_leave", { divisor: null })).rejects.toThrow(/Record the divisor/);
      const first = (await validate(U.hr, CO.ae, "AE", "exit_leave", { rule: "rule v0" })).v;
      expect(first.recorded_by).toBe(U.hr);
      expect((await validate(U.hr, CO.ae, "AE", "exit_leave", { rule: "rule v0" })).v).toMatchObject({ id: first.id, replayed: true });
      const second = (await validate(U.hr, CO.ae, "AE", "exit_leave")).v;
      expect(second.id).not.toBe(first.id);
      expect(await admin(`select rule_version, status, withdrawn_by::text from settlement_method_validations where company_id = '${CO.ae}' and component = 'exit_leave' order by recorded_at`)).toEqual([
        { rule_version: "rule v0", status: "withdrawn", withdrawn_by: U.hr },
        { rule_version: "rule v1", status: "current", withdrawn_by: null },
      ]);
      await expect(admin(`update settlement_method_validations set daily_rate_divisor = 22 where id = '${second.id}'`)).rejects.toThrow(/cannot be edited/);
      await expect(admin(`delete from settlement_method_validations where id = '${second.id}'`)).rejects.toThrow(/never deleted/);
      await expect(db.asUser(U.hr, (q) => q(`select * from settlement_method_validations`))).rejects.toThrow(/permission denied/);
      // End-of-service: tied to the active policy version; the Saudi and Polish companies have no policy, so only "does not apply" can be recorded there.
      await expect(validate(U.hr, CO.sa, "SA", "end_of_service_benefit")).rejects.toThrow(/no active end-of-service policy/);
      const eosb = (await validate(U.hr, CO.ae, "AE", "end_of_service_benefit")).v;
      expect(eosb.policy_version_id).toBe(POLICY_AE);
      await expect(call(U.hrOther, `select settlement_method_validation_withdraw($1, 'x')`, [eosb.id])).rejects.toThrow(NOT_PERMITTED);
    });
  });

  describe("United Arab Emirates", () => {
    it("the reported gap: a person leaves after an anniversary and before the next posting; the difference is shown and HR must reconcile before saving", async () => {
      // Hired 15 Jan 2025. The 1 Jan 2026 posting saw 11 completed months: 11 x 2 = 22 days. The anniversary (15 Jan 2026) makes 30 days due.
      // Last day 20 Jan 2026, before the February posting: 30 - 22 = 8 days were earned and never posted.
      const e = await leaver({ hire: "2025-01-15", exit: "2026-01-20", salary: 9000, credits: [["2026-01-01", 22]] });
      const v = await view(U.hr, e);
      const f = v.live.figures;
      expect(f.leave).toMatchObject({ status: "figure", days: 22, entitlement_through_exit: 30, credited_days: 22, difference_days: 8, daily_rate: 300, amount: 6600 }); // 9000 / 30 = 300; 22 x 300
      expect(f.leave).toMatchObject({ reviewer: "Fictional Local Reviewer", rule_version: "rule v1" });
      const hr = (f.unresolved as Item[]).filter((i) => i.kind === "hr");
      expect(hr.map((i) => i.code).sort()).toEqual(["leave_difference", "leave_not_confirmed", "leave_part_period"]);
      expect(hr.find((i) => i.code === "leave_difference")!.message).toContain("a difference of 8");
      expect(hr.find((i) => i.code === "leave_part_period")!.message).toContain("from 2026-01-15 to 2026-01-20");
      // Nothing was posted by looking.
      expect(await admin(`select count(*)::int as n from leave_ledger where employee_id = '${e}'`)).toEqual([{ n: 1 }]);
      await expect(save(U.hr, e, null)).rejects.toThrow(/Say how you reconciled/);
      await expect(save(U.hr, e, "   ")).rejects.toThrow(/Say how you reconciled/);
      expect(await stored(e)).toEqual([]);
      const s = await save(U.hr, e, "Eight days posted outside OS are not due: checked against the contract.");
      expect(s).toMatchObject({ version_no: 1, status: "hr_confirmed", prepared_by: U.hr, replayed: false, period_start: "2025-01-15", period_end: "2026-01-20" });
      expect(await admin(`select count(*)::int as n from leave_ledger where employee_id = '${e}'`)).toEqual([{ n: 1 }]);
    });

    it("month end, a missed posting, and end-of-service benefit worked by hand", async () => {
      // Hired 31 Mar 2025. 30 Oct 2025 is 6 completed months (12 days); 31 Oct 2025 is 7 (14 days).
      const a = await leaver({ hire: "2025-03-31", exit: "2025-10-30", credits: [["2025-10-01", 12]] });
      const b = await leaver({ hire: "2025-03-31", exit: "2025-10-31", credits: [["2025-10-01", 12]] });
      expect((await view(U.hr, a)).live.figures.leave).toMatchObject({ entitlement_through_exit: 12, difference_days: 0 });
      expect((await view(U.hr, b)).live.figures.leave).toMatchObject({ entitlement_through_exit: 14, difference_days: 2 });
      // Missed posting: hired 10 Jan 2025; July (12) and August (14 in total) posted, September missed; last day 12 Oct 2025 is 9 months = 18 due, 14 credited.
      const c = await leaver({ hire: "2025-01-10", exit: "2025-10-12", credits: [["2025-07-10", 12], ["2025-08-10", 2]] });
      expect((await view(U.hr, c)).live.figures.leave).toMatchObject({ entitlement_through_exit: 18, credited_days: 14, difference_days: 4 });
      // End-of-service: 1 Jan 2018 to 1 Jan 2026 is 2922 days = exactly 8 years at 365.25. 5 x 21 + 3 x 30 = 195 days x (9000 / 30) = 58500.
      const d = await leaver({ hire: "2018-01-01", exit: "2026-01-01", salary: 9000, credits: [["2026-01-01", 240]] });
      const f = (await view(U.fin, d)).live.figures;
      expect(f.eosb).toMatchObject({ status: "figure", amount: 58500, reviewer: "Fictional Local Reviewer", rule_version: "rule v1", policy_version_no: "1" });
      expect(f.years_of_service).toBe(8);
      expect(f.leave).toMatchObject({ entitlement_through_exit: 240, difference_days: 0, amount: 72000 }); // 8 x 30 = 240 days x 300
      expect(f.total).toBe(130500);
      expect(f.can_be_final).toBe(true);
    });

    it("rehire: days from before the current employment period are reported apart and never counted again", async () => {
      // Second period from 1 Mar 2024; last day 15 Apr 2025: 13 completed months = 1 year = 30 days. The earlier period left 20 days on the record.
      const e = await leaver({ hire: "2024-03-01", exit: "2025-04-15", credits: [["2022-12-31", 30], ["2025-03-01", 30]] });
      await credit(e, "2023-03-10", -10, "deduction");
      const v = await view(U.hr, e);
      expect(v.live.inputs.leave).toMatchObject({ balance_days: 30, earlier_period_days: 20, earlier_period_rows: 2 });
      // The earlier period's 30 credited days are not credits of this period: 30 due, 30 credited here, no difference (counting them would have hidden a gap of 30).
      expect(v.live.figures.leave).toMatchObject({ days: 30, amount: 9000, earlier_period_days: 20, entitlement_through_exit: 30, credited_days: 30, difference_days: 0 });
      const item = (v.live.figures.unresolved as Item[]).find((i) => i.code === "earlier_period")!;
      expect(item.message).toContain("Payment is not tracked in OS");
      expect(item.owner).toBe("HR Admin and Finance");
    });

    it("an advance is shown for reconciliation, never deducted", async () => {
      const e = await leaver({ hire: "2025-06-01", exit: "2025-09-10", credits: [] });
      await credit(e, "2025-08-01", -3, "deduction");
      const f = (await view(U.hr, e)).live.figures;
      expect(f.leave).toMatchObject({ status: "advance", days: -3, amount: 0 });
      expect(items({ live: { figures: f } })).toEqual(expect.arrayContaining(["leave_advance", "leave_advance_finance"]));
      // 1 Jun to 10 Sep 2025 is 101 days = 0.27652 years x 21 days x (9000 / 30) = 1742.09 end-of-service (the validated fictional policy has no minimum service).
      expect(f.eosb.amount).toBe(1742.09);
      expect(f.total).toBe(1742.09); // nothing is deducted for the advance
    });
  });

  describe("current confirmation", () => {
    const confirmation = (employee: string, through: string, boundary: string) => admin(`
      insert into leave_balance_confirmations (employee_id, company_id, leave_kind, kind, outcome, confirmed_through, hr_figure, ledger_figure, posted_delta, resulting_balance, mode, entitlement_covered, boundary_at, evidence_token, request_hash, idempotency_key, created_by)
      values ('${employee}', '${CO.ae}', 'annual', 'confirmation', 'confirmed', '${through}', 30, 30, 0, 30, 'imported_balance', 30, ${boundary}, 'fictional', 'fictional', '${randomUUID()}', '${U.hr}')`);

    it("a confirmation that covers the last day and is later than the last ledger change is current; an older or shorter one is not", async () => {
      const fresh = await leaver({ hire: "2024-01-10", exit: "2025-01-10", credits: [["2025-01-10", 30]] });
      await confirmation(fresh, "2025-01-10", "now()");
      let v = await view(U.hr, fresh);
      expect(v.live.inputs.leave.confirmation_fresh).toBe(true);
      expect(items(v)).not.toContain("leave_not_confirmed");
      expect(v.live.figures.leave).toMatchObject({ credited_days: 30, difference_days: 0 });
      expect(v.live.inputs.leave.credited_basis).toBe("confirmation");
      // A credit posted after the confirmation is added to what the confirmation covers: 30 + 2 = 32 credited against 30 due.
      await credit(fresh, "2025-01-10", 2);
      expect((await view(U.hr, fresh)).live.figures.leave).toMatchObject({ credited_days: 32, difference_days: -2 });
      // A ledger change after the confirmation makes it stale.
      await credit(fresh, "2025-01-10", -1, "deduction");
      v = await view(U.hr, fresh);
      expect(v.live.inputs.leave.confirmation_fresh).toBe(false);
      expect(items(v, "hr")).toContain("leave_not_confirmed");

      const short = await leaver({ hire: "2024-01-10", exit: "2025-01-10", credits: [["2025-01-10", 30]] });
      await confirmation(short, "2025-01-09", "now()");
      expect((await view(U.hr, short)).live.inputs.leave.confirmation_fresh).toBe(false);

      const none = await leaver({ hire: "2024-01-10", exit: "2025-01-10", credits: [["2025-01-10", 30]] });
      const item = ((await view(U.hr, none)).live.figures.unresolved as Item[]).find((i) => i.code === "leave_not_confirmed")!;
      expect(item.owner).toBe("HR Admin");
    });

    it("an unconfirmed opening balance cannot be compared: needs reconciliation, never a guessed difference", async () => {
      const e = await leaver({ hire: "2024-01-10", exit: "2025-01-10", credits: [] });
      await credit(e, "2024-06-01", 12, "adjustment", "opening_balance");
      const v = await view(U.hr, e);
      expect(v.live.figures.leave).toMatchObject({ credited_days: null, difference_days: null });
      expect(items(v, "hr")).toContain("leave_compare_unavailable");
    });
  });

  describe("Saudi Arabia", () => {
    it("the anniversary decides the entitlement; the daily rate is the one entered for the person, and a missing rate withholds the figure", async () => {
      // Hired 10 Jun 2020. 9 Jun 2025 is 4 completed years: 4 x 21 = 84. 10 Jun 2025 is 5: 105. 10 Jun 2026 is 6: 105 + 30 = 135.
      const before = await leaver({ country: "SA", hire: "2020-06-10", exit: "2025-06-09", salary: 6000, credits: [["2025-01-01", 84]] });
      const on = await leaver({ country: "SA", hire: "2020-06-10", exit: "2025-06-10", salary: 6000, credits: [["2025-01-01", 84]] });
      const sixth = await leaver({ country: "SA", hire: "2020-06-10", exit: "2026-06-10", salary: 6000, credits: [["2026-01-01", 105]] });
      // No validated Saudi method yet: withheld, even with a rate.
      expect((await view(U.hr, before)).live.figures.leave.amount).toBeNull();
      await validate(U.hr, CO.sa, "SA", "exit_leave", { divisor: null, rule: "KSA rule v1" });
      await validate(U.hr, CO.sa, "SA", "end_of_service_benefit", { applies: false, divisor: null, rule: "KSA eosb n/a (fictional)" });
      let v = await view(U.hr, before);
      expect(v.live.figures.leave).toMatchObject({ entitlement_through_exit: 84, difference_days: 0, amount: null, status: "withheld" });
      expect(items(v, "blocking")).toEqual(["statutory_rate_missing"]);
      expect(v.live.figures.total).toBeNull();
      await call(U.fin, `insert into termination_settlement_inputs (employee_id, leave_encashment_daily_rate) values ($1, 250)`, [before]);
      v = await view(U.hr, before);
      expect(v.live.figures.leave).toMatchObject({ status: "figure", daily_rate: 250, amount: 21000, rule_version: "KSA rule v1" }); // 84 x 250
      expect(v.live.figures.eosb).toMatchObject({ status: "not_applicable", amount: null, reviewer: "Fictional Local Reviewer" });
      expect(v.live.figures.total).toBe(21000);
      expect((await view(U.hr, on)).live.figures.leave).toMatchObject({ entitlement_through_exit: 105, credited_days: 84, difference_days: 21 });
      // The rate table holds one rate per person. After a rehire (a new period that began after the rate was entered) the old rate is not reused.
      await admin(`update employees set hire_date = current_date + 1, termination_date = current_date + 30 where id = '${before}'`);
      v = await view(U.hr, before);
      expect(v.live.inputs.rate_input).toBeNull();
      expect((v.live.figures.unresolved as Item[]).find((i) => i.code === "statutory_rate_missing")!.message).toContain("entered for an earlier employment period");
      expect(v.live.figures.leave.amount).toBeNull();
      expect((await view(U.hr, sixth)).live.figures.leave).toMatchObject({ entitlement_through_exit: 135, credited_days: 105, difference_days: 30 });
    });
  });

  describe("Poland", () => {
    it("needs its termination reconciliation for this exact last day, and an acknowledged excess, before any leave figure", async () => {
      const e = await leaver({ country: "PL", hire: "2024-01-01", exit: "2026-04-10", salary: 8000, credits: [["2026-01-01", 61]] });
      await validate(U.hr, CO.pl, "PL", "exit_leave", { divisor: null, rule: "PL rule v1" });
      await validate(U.hr, CO.pl, "PL", "end_of_service_benefit", { applies: false, divisor: null, rule: "PL eosb n/a (fictional)" });
      await call(U.fin, `insert into termination_settlement_inputs (employee_id, leave_encashment_daily_rate) values ($1, 400)`, [e]);
      let v = await view(U.hr, e);
      expect(items(v, "blocking")).toEqual(["poland_reconciliation"]);
      expect(v.live.figures.leave.amount).toBeNull();
      // A reconciliation for another date does not count.
      await admin(`insert into poland_termination_leave_reconciliations (employee_id, termination_date, raw_delta_days, applied_days, excess_requiring_review_days, created_by) values ('${e}', '2026-03-31', 0, 0, 0, '${U.hr}')`);
      expect(items(await view(U.hr, e), "blocking")).toEqual(["poland_reconciliation"]);
      await admin(`update poland_termination_leave_reconciliations set termination_date = '2026-04-10', excess_requiring_review_days = 2 where employee_id = '${e}'`);
      v = await view(U.hr, e);
      expect(items(v, "blocking")).toEqual(["poland_reconciliation"]);
      expect((v.live.figures.unresolved as Item[])[0]!.message).toContain("HR must review and acknowledge");
      await admin(`update poland_termination_leave_reconciliations set excess_reviewed_at = now(), excess_reviewed_by = '${U.hr}' where employee_id = '${e}'`);
      v = await view(U.hr, e);
      expect(items(v, "blocking")).toEqual([]);
      expect(v.live.figures.leave).toMatchObject({ status: "figure", days: 61, amount: 24400 }); // 61 x 400
    });
  });

  describe("claims and payroll runs", () => {
    it("a claim on a sent run is not counted again; each claim is listed in its own group with its run", async () => {
      const e = await leaver({ hire: "2025-06-01", exit: "2025-09-10", credits: [] });
      const free = await claim(e, 100);
      const included = await claim(e, 200);
      const sent = await claim(e, 400);
      const pending = await claim(e, 800, "pending_approval");
      await claim(e, 1600, "rejected");
      await claim(e, 3200, "draft");
      const draftRun = await putOnRun(included, e, 200, false);
      const sentRun = await putOnRun(sent, e, 400, true);
      const v = await view(U.fin, e);
      const c = v.live.figures.claims;
      expect(c.payable_amount).toBe(100);
      expect(c.approved_not_on_run.map((x: Json) => x.id)).toEqual([free]);
      expect(c.included_not_sent).toEqual([expect.objectContaining({ id: included, run: expect.objectContaining({ id: draftRun, sent_at: null }) })]);
      expect(c.sent).toEqual([expect.objectContaining({ id: sent, run: expect.objectContaining({ id: sentRun }) })]);
      expect(c.sent[0].run.sent_at).not.toBeNull();
      expect(c.unresolved.map((x: Json) => x.id)).toEqual([pending]);
      expect(v.live.figures.total).toBe(1842.09); // 1742.09 end-of-service (101 days of service, as above) + the one payable claim; the 200 and 400 on runs are NOT added
      const fin = (v.live.figures.unresolved as Item[]).filter((i) => i.kind === "finance");
      expect(fin.map((i) => i.code).sort()).toEqual(["claims_on_run", "claims_sent", "claims_unresolved"]);
      expect(fin.find((i) => i.code === "claims_sent")!.message).toContain("Sent is not proof of payment");
      // Finance must say how the flagged claims were checked.
      const s = await save(U.hr, e);
      await expect(financeCheck(U.fin, s.id, null)).rejects.toThrow(/Say how you checked/);
      expect((await stored(e))[0]!.j.status).toBe("hr_confirmed");
      // The run being sent later is a material change: the saved version is out of date.
      await admin(`update payroll_export_runs set sent_at = now(), status = 'approved' where id = '${draftRun}'`);
      const later = await view(U.fin, e);
      expect(later.latest_out_of_date).toBe(true);
      expect(later.latest_changed).toEqual(["claims"]);
      expect(later.live.figures.claims.payable_amount).toBe(100);
    });

    it("a claim or a loan in another currency withholds the total (unchanged rule)", async () => {
      const e = await leaver({ hire: "2025-06-01", exit: "2025-09-10", credits: [] });
      await claim(e, 50, "approved", "USD");
      let v = await view(U.fin, e);
      expect(v.live.figures.total).toBeNull();
      expect(items(v, "blocking")).toEqual(["claims_other_currency"]);
      const e2 = await leaver({ hire: "2025-06-01", exit: "2025-09-10", credits: [] });
      await admin(`insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${e2}', 'loan', 500, 'AED', '2025-07-01', '${U.hr}'), ('${e2}', 'cash_advance', 70, 'EUR', '2025-07-02', '${U.hr}')`);
      v = await view(U.fin, e2);
      expect(v.live.figures.loans.deduction_amount).toBe(500);
      expect(v.live.figures.loans.other_currency).toHaveLength(1);
      expect(v.live.figures.total).toBeNull();
      expect(items(v, "blocking")).toEqual(["loans_other_currency"]);
    });
  });

  describe("who may read", () => {
    it("HR Admin, Finance and CEO / CTO of the company read; the person concerned, other staff, another company and an inactive account do not", async () => {
      const e = await leaver({ hire: "2024-01-10", exit: "2025-01-10", userId: U.subj, credits: [["2025-01-10", 30]] });
      for (const u of [U.hr, U.fin, U.ceo, U.cto]) expect((await view(u, e)).live.figures.leave.days).toBe(30);
      await expect(view(U.subj, e)).rejects.toThrow(/cannot open your own settlement statement/);
      for (const u of [U.staff, U.hrOther, U.finOther, U.ceoOther, U.gone]) await expect(view(u, e)).rejects.toThrow(NOT_PERMITTED);
      await expect(view(U.hr, randomUUID())).rejects.toThrow(NOT_PERMITTED);
      await expect(view(null, e)).rejects.toThrow(/permission denied/);
      await expect(db.asUser(U.hr, (q) => q(`select * from final_settlement_statements`))).rejects.toThrow(/permission denied/);
      await expect(save(U.subj, e, "x", "any")).rejects.toThrow(/cannot prepare your own/);
      expect(await stored(e)).toEqual([]);
    });
  });

  describe("versions and the three-person review", () => {
    let e: string;
    let v1: Json;
    const unchanged = async (fn: () => Promise<unknown>, pattern: RegExp) => {
      const before = await stored(e);
      await expect(fn()).rejects.toThrow(pattern);
      expect(await stored(e)).toEqual(before);
    };

    it("HR saves a version; a repeat returns the same one; a stale page is refused; only HR of the company prepares", async () => {
      e = await leaver({ hire: "2018-01-01", exit: "2026-01-01", salary: 9000, userId: U.staff, credits: [["2026-01-01", 240]] });
      await claim(e, 100);
      for (const u of [U.fin, U.ceo, U.hrOther]) await unchanged(() => call(u, `select final_settlement_save($1, 'x', 'note')`, [e]), /not permitted to prepare/);
      await unchanged(() => save(U.hr, e, "note", "stale-fingerprint"), /figures changed while this page was open/);
      v1 = await save(U.hr, e);
      expect(v1).toMatchObject({ version_no: 1, status: "hr_confirmed", prepared_by: U.hr, total_amount: 130600, currency: "AED", replayed: false }); // 72000 + 58500 + 100
      expect(v1.inputs.claims).toHaveLength(1);
      expect(v1.figures.payment_status).toBe("not tracked in OS");
      expect(await save(U.hr, e)).toMatchObject({ id: v1.id, replayed: true });
      // A second HR person cannot save over a version that already covers the same figures.
      await unchanged(() => save(U.hr2, e), /Version 1 already covers these figures/);
      expect(await stored(e)).toHaveLength(1);
    });

    it("Finance check: refused for the preparer, non-Finance, another company and the person concerned; state unchanged each time", async () => {
      await admin(`insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'finance', '${CO.ae}')`);
      await unchanged(() => financeCheck(U.hr, v1.id), /different person from the one who prepared/);
      await admin(`update user_roles set revoked_at = now() where user_id = '${U.hr}' and role = 'finance'`);
      await unchanged(() => financeCheck(U.ceo, v1.id), /Only Finance of the person's company/);
      await unchanged(() => financeCheck(U.finOther, v1.id), NOT_PERMITTED);
      await admin(`insert into user_roles (user_id, role, company_id) values ('${U.staff}', 'finance', '${CO.ae}')`);
      await unchanged(() => financeCheck(U.staff, v1.id), /cannot act on your own settlement statement/);
      await admin(`update user_roles set revoked_at = now() where user_id = '${U.staff}' and role = 'finance'`);
      await unchanged(() => approve(U.ceo, v1.id), /not waiting for approval \(status: hr confirmed\)/);
      const checked = await financeCheck(U.fin2, v1.id, null);
      expect(checked).toMatchObject({ status: "finance_checked", finance_checked_by: U.fin2, replayed: false });
      expect(await financeCheck(U.fin2, v1.id)).toMatchObject({ status: "finance_checked", replayed: true });
      await unchanged(() => financeCheck(U.fin, v1.id), /not waiting for the Finance check/);
    });

    it("approval: refused for the preparer, the Finance checker, the person concerned, a non-executive and another company; then a different executive approves", async () => {
      await admin(`insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'ceo', '${CO.ae}'), ('${U.staff}', 'ceo', '${CO.ae}')`);
      await unchanged(() => approve(U.hr, v1.id), /different person from the HR preparer and the Finance checker/);
      await unchanged(() => approve(U.fin2, v1.id), /different person from the HR preparer and the Finance checker/); // fin2 also holds CTO
      await unchanged(() => approve(U.staff, v1.id), /cannot act on your own settlement statement/);
      await admin(`update user_roles set revoked_at = now() where user_id in ('${U.hr}', '${U.staff}') and role = 'ceo'`);
      await unchanged(() => approve(U.fin, v1.id), /Only a CEO or CTO of the person's company/);
      await unchanged(() => approve(U.ceoOther, v1.id), NOT_PERMITTED);
      const done = await approve(U.cto, v1.id);
      expect(done).toMatchObject({ status: "approved", approved_by: U.cto, prepared_by: U.hr, finance_checked_by: U.fin2, replayed: false });
      expect(await approve(U.cto, v1.id)).toMatchObject({ status: "approved", replayed: true });
      // Approval records liability only: nothing about payment exists on the row, and no ledger or claim row changed.
      expect(Object.keys((await stored(e))[0]!.j).filter((k) => /paid|payment/.test(k))).toEqual([]);
      expect(await admin(`select status from reimbursement_claims where employee_id = '${e}'`)).toEqual([{ status: "approved" }]);
      expect(await admin(`select count(*)::int as n from leave_ledger where employee_id = '${e}'`)).toEqual([{ n: 1 }]);
    });

    it("a saved version cannot be rewritten or deleted, even by a privileged session", async () => {
      await expect(admin(`update final_settlement_statements set total_amount = 1 where id = '${v1.id}'`)).rejects.toThrow(/keeps its inputs and figures/);
      await expect(admin(`update final_settlement_statements set status = 'hr_confirmed' where id = '${v1.id}'`)).rejects.toThrow(/cannot move from approved to hr_confirmed/);
      await expect(admin(`delete from final_settlement_statements where id = '${v1.id}'`)).rejects.toThrow(/never deleted/);
    });

    it("a material change after approval reopens review: the approval no longer stands, a new version is saved, the earlier one stays readable", async () => {
      await admin(`insert into employee_loans (employee_id, loan_type, amount, currency, issued_date, created_by) values ('${e}', 'loan', 600, 'AED', '2025-12-01', '${U.hr}')`);
      const v = await view(U.ceo, e);
      expect(v.latest_out_of_date).toBe(true);
      expect(v.latest_changed).toEqual(["loans"]);
      expect(v.live.figures.total).toBe(130000);
      const v2 = await save(U.hr2, e);
      expect(v2).toMatchObject({ version_no: 2, status: "hr_confirmed", prepared_by: U.hr2, total_amount: 130000 });
      const rows = await stored(e);
      expect(rows).toHaveLength(2);
      expect(rows[0]!.j).toMatchObject({ version_no: 1, status: "reopened", reopened_by: U.hr2, total_amount: 130600, approved_by: U.cto, reopen_reason: "Inputs changed since this version was saved: loans" });
      expect(rows[0]!.j.inputs.loans).toEqual([]);
      expect((await view(U.fin, e)).versions.map((x: Json) => [x.version_no, x.status])).toEqual([[2, "hr_confirmed"], [1, "reopened"]]);
      // The other inputs reopen too: pay, the leave record, the exit date.
      for (const [sql, key] of [
        [`update compensation_details set base_salary = 9300 where employee_id = '${e}'`, "compensation"],
        [`insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, created_by) values ('${e}', 'annual', '2026-01-01', 'deduction', -1, '${U.hr}')`, "leave"],
        [`update employees set termination_date = '2026-01-02' where id = '${e}'`, "employee"],
      ] as const) {
        await admin(sql);
        expect((await view(U.hr, e)).latest_changed).toContain(key);
      }
      await unchanged(() => financeCheck(U.fin, v2.id), /inputs changed after this version was saved/);
    });

    it("an out-of-date reviewed version cannot be approved; explicit reopening needs a reason and one of the three roles", async () => {
      const x = await leaver({ hire: "2018-01-01", exit: "2026-01-01", salary: 9000, credits: [["2026-01-01", 240]] });
      const s = await save(U.hr, x);
      await financeCheck(U.fin, s.id);
      await claim(x, 10);
      await expect(approve(U.ceo, s.id)).rejects.toThrow(/inputs changed after this version was reviewed/);
      expect((await stored(x))[0]!.j.status).toBe("finance_checked");
      await expect(reopen(U.staff, s.id, "x")).rejects.toThrow(NOT_PERMITTED);
      await expect(reopen(U.ceoOther, s.id, "x")).rejects.toThrow(NOT_PERMITTED);
      await expect(reopen(U.fin, s.id, " ")).rejects.toThrow(/Give the reason/);
      expect(await reopen(U.fin, s.id, "A commission figure is still to come.")).toMatchObject({ status: "reopened", reopened_by: U.fin, reopen_reason: "A commission figure is still to come." });
      expect(await reopen(U.fin, s.id, "again")).toMatchObject({ replayed: true, reopen_reason: "A commission figure is still to come." });
      await expect(financeCheck(U.fin, s.id)).rejects.toThrow(/not waiting for the Finance check \(status: reopened\)/);
    });

    it("a version with a withheld amount can be saved and checked but never approved as final", async () => {
      const x = await leaver({ company: CO.other, hire: "2021-01-01", exit: "2026-01-01", credits: [["2026-01-01", 150]] });
      await admin(`insert into user_roles (user_id, role, company_id) values ('${U.fin}', 'finance', '${CO.other}') on conflict do nothing`);
      const s = await save(U.hrOther, x);
      expect(s.total_amount).toBeNull();
      expect((s.unresolved as Item[]).filter((i) => i.kind === "blocking").length).toBeGreaterThan(0);
      await financeCheck(U.fin, s.id);
      await expect(approve(U.ceoOther, s.id)).rejects.toThrow(/cannot be approved as final: an amount is withheld or unresolved/);
      expect((await stored(x))[0]!.j).toMatchObject({ status: "finance_checked", approved_by: null });
    });

    it("a later employment period never reuses the earlier period's version", async () => {
      const x = await leaver({ hire: "2018-01-01", exit: "2026-01-01", salary: 9000, credits: [["2026-01-01", 240]] });
      const s = await save(U.hr, x);
      // Rehired: a new period with a new start date; the person is active again.
      await admin(`update employees set employment_status = 'active', hire_date = '2026-06-01', termination_date = null where id = '${x}'`);
      const v = await view(U.hr, x);
      expect(v.latest_out_of_date).toBe(true);
      expect(v.latest_changed).toEqual(expect.arrayContaining(["employee", "leave"]));
      expect(v.versions[0]).toMatchObject({ period_start: "2018-01-01", period_end: "2026-01-01", total_amount: 130500 });
      // The earlier period's credits are no longer inside the period: none of the 240 days is counted for the new one.
      expect(v.live.inputs.leave).toMatchObject({ balance_days: 0, earlier_period_days: 240 });
      await expect(financeCheck(U.fin, s.id)).rejects.toThrow(/inputs changed/);
      await expect(save(U.hr, x)).rejects.toThrow(/only after employment has ended/);
    });

    it("two people saving at the same moment produce one version", async () => {
      const x = await leaver({ hire: "2018-01-01", exit: "2026-01-01", salary: 9000, credits: [["2026-01-01", 240]] });
      const fp = (await view(U.hr, x)).live.fingerprint;
      const results = await Promise.allSettled([save(U.hr, x, "first", fp), save(U.hr2, x, "second", fp), save(U.hr, x, "first", fp)]);
      expect(await stored(x)).toHaveLength(1);
      for (const r of results) if (r.status === "rejected") expect(String(r.reason)).toMatch(/Version 1 already covers these figures/);
      expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    });
  });
});
