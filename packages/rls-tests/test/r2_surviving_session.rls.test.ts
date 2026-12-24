import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { RlsTestDatabase } from "../src/harness";

// Round 2 targeted follow-up: three SURVIVING-SESSION gaps (a deactivated account whose session still works). Fictional local data only.
//  A. onboarding_access_snapshot(), account_holdings() and direct employee_onboarding_plans reads: assert the RETURNED VALUES a deactivated caller receives.
//  B. hr_queue_acknowledgements (ONE read policy, Phase 2 verifier requires exactly one): both attendance sources, contract/probation/document cases, POPULATED rows.
//  C. HR Suggestions (ai_drafts): deactivated System Administrator / dual-role INACTIVE user: read rationale, reject, claim, authorize path with ledger and balance read-back.
// BEFORE = current schema (20270122000400 and earlier = what the lead pushed). AFTER = current schema + the proposal, applied by afterDb() (switch to db.setup() once the real migration exists).
// The existing tests (r2_inactive_guards RESIDUAL, r2_hr_suggestions_scope) are NOT edited: their BEFORE results stay as recorded.
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";
const FUTURE_MIGRATION = "20270122000600_surviving_session_active_checks.sql"; // lead's number (provisional)
const PROPOSAL = path.resolve(__dirname, "../../../supabase/migrations/20270122000600_surviving_session_active_checks.sql");
const ROLLBACK = path.resolve(__dirname, "../../../supabase/manual-sql/r2surv_90_rollback.sql");
const VERIFY = path.resolve(__dirname, "../../../supabase/manual-sql/people_hr_phase2_20_verify_readonly.sql");

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = {
  hrA: id(), hrD: id(), hrB: id(), hrAE: id(), hrSA: id(), hrGlobal: id(), ceoA: id(), ceoD: id(), sysA: id(), sysD: id(), hrGD: id(), dualA: id(), dualD: id(), staff: id(), target: id(), empB: id(),
};
const E = { staff: id(), target: id(), b: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const inDays = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const INVITE = "invitee.fictional@example.invalid";
const RATIONALE = "Fictional rationale: balance is negative";

function suite(after: boolean) {
  describe(`surviving sessions (${after ? "AFTER: proposal applied" : "BEFORE: current schema"})`, () => {
    const db = new RlsTestDatabase();
    const exposed = !after;
    const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
    const fx = (sql: string) => db.seed(`set local session_replication_role = replica; ${sql}`);
    const setStatus = (uid: string, active: boolean) => db.seed(`update profiles set is_active = ${active}, account_status = '${active ? "active" : "deactivated"}' where id = '${uid}'`);
    const afterDb = async () => {
      if (after) { await db.setup(); }   // lead: switch to `await db.setup()` when FUTURE_MIGRATION exists
      else { await db.setupBefore(FUTURE_MIGRATION); await db.seed(GRANTS); await db.applyMigration(STAGE_C); }
    };
    const attempt = async (uid: string | null, sql: string) => {
      try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[], message: "", code: "" }; }
      catch (e) { return { ok: false as const, rowCount: 0, rows: [] as Row[], message: String((e as Error).message), code: String((e as { code?: string }).code ?? "") }; }
    };
    const read = async (uid: string | null, sql: string) => (await db.asUser(uid, (q) => q(sql))).rows as Row[];

    beforeAll(async () => {
      await afterDb();
      await admin(`
        insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR') on conflict do nothing;
        insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED');
        insert into auth.users (id, email) values ${Object.entries(U).map(([k, u]) => `('${u}', '${k.toLowerCase()}.fictional@example.invalid')`).join(",")};
        insert into user_roles (user_id, role, company_id, country_code) values
          ('${U.hrA}', 'hr_admin', '${CO.a}', null), ('${U.hrD}', 'hr_admin', '${CO.a}', null), ('${U.hrB}', 'hr_admin', '${CO.b}', null),
          ('${U.hrAE}', 'hr_admin', null, 'AE'), ('${U.hrGD}', 'hr_admin', null, null), ('${U.hrSA}', 'hr_admin', null, 'SA'), ('${U.hrGlobal}', 'hr_admin', null, null),
          ('${U.ceoA}', 'ceo', '${CO.a}', null), ('${U.ceoD}', 'ceo', '${CO.a}', null),
          ('${U.sysA}', 'sys_admin', null, null), ('${U.sysD}', 'sys_admin', null, null),
          ('${U.dualA}', 'hr_admin', '${CO.a}', null), ('${U.dualA}', 'sys_admin', null, null), ('${U.dualD}', 'hr_admin', '${CO.a}', null), ('${U.dualD}', 'sys_admin', null, null),
          ('${U.target}', 'line_manager', '${CO.a}', null);
        insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
          ('${E.staff}', '${U.staff}', 'SS-001', '${CO.a}', 'AE', 'Fictional', 'Staff', '2024-01-01', 'Technician'),
          ('${E.target}', '${U.target}', 'SS-002', '${CO.a}', 'AE', 'Fictional', 'Target', '2024-01-01', 'Manager'),
          ('${E.b}', '${U.empB}', 'SS-003', '${CO.b}', 'AE', 'Fictional', 'Birch', '2024-01-01', 'Technician');
        insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.target}', '${CO.a}', '{}');
        insert into proj_projects (company_id, reference, name, kind, status, pm_user_id, created_by) values ('${CO.a}', 'FICT-PRJ-7', 'Fictional project', 'internal', 'planning', '${U.target}', '${U.sysA}');
        insert into employee_onboarding_plans (employee_id, company_id, invite_email, hr_roles, prepared_by) values ('${E.target}', '${CO.a}', '${INVITE}', '[{"role":"line_manager","companyId":"${CO.a}"}]'::jsonb, '${U.hrA}');
      `);
      for (const u of [U.hrD, U.hrGD, U.ceoD, U.sysD, U.dualD, U.target]) await setStatus(u, false);   // the TARGET is deactivated too (offboarding inspection)
      for (const u of [U.hrA, U.hrB, U.hrAE, U.hrSA, U.hrGlobal, U.ceoA, U.sysA, U.dualA, U.staff, U.empB]) await setStatus(u, true);
    }, 240_000);
    afterAll(async () => { await db.teardown(); });

    it("fixture sanity: deactivated callers, deactivated target, proposal present only in AFTER", async () => {
      const s = Object.fromEntries((await admin(`select id, is_active, account_status::text st from profiles`)).map((r) => [r.id, [r.is_active, r.st]]));
      for (const u of [U.hrD, U.hrGD, U.ceoD, U.sysD, U.dualD, U.target]) expect(s[u]).toEqual([false, "deactivated"]);
      for (const u of [U.hrA, U.sysA, U.dualA, U.ceoA]) expect(s[u]).toEqual([true, "active"]);
      expect((await admin(`select pg_get_functiondef('public.onboarding_access_snapshot(uuid)'::regprocedure) like '%pay_session_active%' as p`))[0]!.p).toBe(after);
    });

    // ======================= A. onboarding_access_snapshot
    describe("A1 onboarding_access_snapshot", () => {
      const snap = (uid: string, emp = E.target) => attempt(uid, `select onboarding_access_snapshot('${emp}') as j`);
      it("deactivated HR Admin / dual-role: exact values returned (BEFORE) vs refused (AFTER); active HR Admin and System Administrator inspect a DEACTIVATED target", async () => {
        const ctl = await snap(U.hrA);
        expect(ctl.ok).toBe(true);
        const j = ctl.rows[0]!.j as Row;
        expect(j.employeeId).toBe(E.target);
        expect(j.companyId).toBe(CO.a);
        expect(j.account).toEqual({ status: "deactivated", active: false, email: "target.fictional@example.invalid" });   // offboarding: the DEACTIVATED target is inspectable
        expect(j.roles).toEqual([{ role: "line_manager", companyId: CO.a }]);
        expect(j.modules).toEqual([{ module: "sales", companyId: CO.a, capabilities: [] }]);
        for (const u of [U.sysA, U.dualA]) {
          const r = await snap(u); expect(r.ok).toBe(true); expect((r.rows[0]!.j as Row).account.email).toBe("target.fictional@example.invalid");
        }
        for (const u of [U.hrD, U.dualD, U.sysD]) {
          const r = await snap(u);
          if (exposed) { expect(r.ok).toBe(true); expect(r.rows[0]!.j).toEqual(j); }   // BEFORE: the full protected payload (account email, role grants, module grants)
          else { expect(r.ok).toBe(false); expect(r.code).toBe("42501"); expect(r.message).toMatch(/not active/); }
        }
      });
      it("wrong-company HR, ordinary staff and country-only HR keep their existing refusal (company/country restrictions untouched)", async () => {
        for (const u of [U.hrB, U.staff, U.hrSA, U.hrAE]) {
          const r = await snap(u); expect(r.ok).toBe(false); expect(r.message).toMatch(/cannot see onboarding for this employee/);
        }
        const unknown = await snap(U.hrA, id()); expect(unknown.ok && unknown.rows[0]!.j).toBeNull();
      });
    });

    // ======================= A. account_holdings
    describe("A2 account_holdings", () => {
      const hold = (uid: string, target = U.target) => attempt(uid, `select account_holdings('${target}') as j`);
      it("deactivated System Administrator / dual-role: exact values returned (BEFORE) vs refused (AFTER); active System Administrator inspects a DEACTIVATED target", async () => {
        const ctl = await hold(U.sysA);
        expect(ctl.ok).toBe(true);
        const j = ctl.rows[0]!.j as Row;
        expect(j.projects_managed).toEqual([{ reference: "FICT-PRJ-7", role: "pm" }]);
        expect(j.roles).toEqual([{ role: "line_manager", company: "Fictional Aurora LLC" }]);
        expect(j.module_access).toEqual([{ module: "Sales", company: "Fictional Aurora LLC" }]);
        expect((await hold(U.dualA)).ok).toBe(true);
        for (const u of [U.sysD, U.dualD]) {
          const r = await hold(u);
          if (exposed) { expect(r.ok).toBe(true); expect(r.rows[0]!.j).toEqual(j); }
          else { expect(r.ok).toBe(false); expect(r.code).toBe("42501"); }
        }
      });
      it("HR Admins (even active) and ordinary staff stay refused (System Administrator only)", async () => {
        for (const u of [U.hrA, U.hrD, U.staff]) { const r = await hold(u); expect(r.ok).toBe(false); expect(r.message).toMatch(/Only a System Administrator/); }
      });
    });

    // ======================= A. direct reads of employee_onboarding_plans
    describe("A3 employee_onboarding_plans direct reads", () => {
      const plans = (uid: string) => read(uid, `select employee_id, invite_email, hr_roles from employee_onboarding_plans`);
      it("deactivated HR Admin / System Administrator / dual-role read the invite email and planned roles (BEFORE) vs nothing (AFTER); active permitted callers read them", async () => {
        for (const u of [U.hrA, U.sysA, U.dualA]) {
          const r = await plans(u); expect(r).toHaveLength(1);
          expect(r[0]).toMatchObject({ employee_id: E.target, invite_email: INVITE }); expect(r[0]!.hr_roles).toEqual([{ role: "line_manager", companyId: CO.a }]);
        }
        for (const u of [U.hrD, U.sysD, U.dualD]) {
          const r = await plans(u);
          if (exposed) { expect(r).toHaveLength(1); expect(r[0]!.invite_email).toBe(INVITE); } else expect(r).toHaveLength(0);
        }
        for (const u of [U.hrB, U.staff]) expect(await plans(u)).toHaveLength(0);                       // wrong company / ordinary staff
        expect(await plans(null as unknown as string).then((r) => r.length, () => 0)).toBe(0);           // anon: nothing (or refused)
      });
      it("a deactivated HR Admin writing a plan: stored outcome read back by a superuser", async () => {
        const upd = await attempt(U.hrD, `update employee_onboarding_plans set invite_email = 'changed.by.deactivated@example.invalid' where employee_id = '${E.target}'`);
        // already refused in BOTH modes (the update's with-check reads employees, closed by 20270122000300); recorded as an existing control, the stored value is read back
        expect((await admin(`select invite_email from employee_onboarding_plans where employee_id = '${E.target}'`))[0]!.invite_email).toBe(INVITE);
        expect(!upd.ok || upd.rowCount === 0).toBe(true);
        await admin(`update employee_onboarding_plans set invite_email = '${INVITE}' where employee_id = '${E.target}'`);
        const ctl = await attempt(U.hrA, `update employee_onboarding_plans set invite_email = 'changed.by.active@example.invalid' where employee_id = '${E.target}'`);
        expect(ctl).toMatchObject({ ok: true, rowCount: 1 });
        expect((await admin(`select invite_email from employee_onboarding_plans where employee_id = '${E.target}'`))[0]!.invite_email).toBe("changed.by.active@example.invalid");
        await admin(`update employee_onboarding_plans set invite_email = '${INVITE}' where employee_id = '${E.target}'`);
      });
    });

    // ======================= B. hr_queue_acknowledgements
    describe("B hr_queue_acknowledgements read policy", () => {
      const ACK: Record<string, string> = {};
      beforeAll(async () => {
        const mk = async (label: string, kind: string, source: string, emp = E.staff, co = CO.a) => {
          await admin(`insert into hr_queue_acknowledgements (company_id, employee_id, kind, source_id, source_date, note, acknowledged_by) values ('${co}', '${emp}', '${kind}', '${source}', '${inDays(5)}', 'ack-${label}', '${U.hrA}')`);
          ACK[label] = `ack-${label}`;
        };
        const c = id(), p = id(), d = id(), i = id(), att = id(), win = id(), cB = id();
        await admin(`
          insert into employment_contracts (id, employee_id, contract_type, start_date, end_date, is_current, version_no, created_by) values ('${c}', '${E.staff}', 'fixed_term', '2024-01-01', '${inDays(20)}', true, 1, '${U.hrA}');
          insert into employment_contracts (id, employee_id, contract_type, start_date, probation_end_date, is_current, version_no, created_by) values ('${p}', '${E.target}', 'probation', '2024-01-01', '${inDays(5)}', true, 1, '${U.hrA}');
          insert into employment_contracts (id, employee_id, contract_type, start_date, end_date, is_current, version_no, created_by) values ('${cB}', '${E.b}', 'fixed_term', '2024-01-01', '${inDays(20)}', true, 1, '${U.hrB}');
          insert into employee_documents (id, employee_id, document_type, file_path, expiry_date) values ('${d}', '${E.staff}', 'visa', 'a/b/v.pdf', '${inDays(5)}');
          insert into identity_documents (id, employee_id, document_type, document_number, expiry_date, created_by) values ('${i}', '${E.staff}', 'passport', 'FICT-0001', '${inDays(5)}', '${U.hrA}');
          insert into attendance_records (id, employee_id, work_date, status, source, presence_conflict) values ('${att}', '${E.staff}', '${inDays(-1)}', 'present', 'manual', 'differs');
        `);
        await fx(`insert into recovery_windows (id, period_id, employee_id, company_id, window_index, window_start, window_end, status, closed_at, closed_reason, starting_local_date, country_code, timezone, classification, policy_version_id, hr_verification_required)
          values ('${win}', '${id()}', '${E.staff}', '${CO.a}', 1, now() - interval '30 hours', now() - interval '6 hours', 'closed', now(), 'elapsed_window', '${inDays(-2)}', 'AE', 'Asia/Dubai', 'rest_day', '${id()}', true)`);
        await mk("contract", "contract_end", c); await mk("probation", "probation", p, E.target); await mk("document", "employee_document", d); await mk("identity", "identity_document", i);
        await mk("attendance", "attendance", att); await mk("recovery", "attendance", win); await mk("companyB", "contract_end", cB, E.b, CO.b);
      }, 120_000);
      const notes = async (uid: string) => (await read(uid, `select note from hr_queue_acknowledgements where note like 'ack-%' order by note`)).map((r) => r.note as string);
      const ALL_A = ["ack-attendance", "ack-contract", "ack-document", "ack-identity", "ack-probation", "ack-recovery"];

      it("populated: the exact acknowledgement notes each viewer reads (both attendance sources, contract, probation, document, identity)", async () => {
        expect(await notes(U.hrA)).toEqual(ALL_A);                                                    // active permitted viewer: everything of company A
        expect(await notes(U.hrGlobal)).toEqual([...ALL_A, "ack-companyB"].sort());                    // global HR, both companies
        expect(await notes(U.hrB)).toEqual(["ack-companyB"]);                                          // wrong company: only its own
        expect(await notes(U.staff)).toEqual([]);                                                      // ordinary staff
        expect(await notes(U.ceoA)).toEqual(["ack-contract", "ack-probation", "ack-recovery"]);        // CEO: sources it can read (existing narrowing)
        // deactivated viewers: contract/probation/document/identity sources are already closed by 20270122000300. attendance_records is closed for company-scoped HR only INDIRECTLY (its policy
        // reads employees, which is guarded) but NOT for a GLOBAL HR grant (company_id is null, so has_role('hr_admin', null) is true); recovery_windows is open to every deactivated viewer
        // (can_view_recovery_evidence is SECURITY DEFINER and ignores account status).
        if (exposed) {
          expect(await notes(U.hrD)).toEqual(["ack-recovery"]);                                       // the gap: recovery_windows source
          expect(await notes(U.ceoD)).toEqual(["ack-recovery"]);
          expect(await notes(U.dualD)).toEqual(["ack-recovery"]);
          expect(await notes(U.hrGD)).toEqual(["ack-attendance", "ack-recovery"]);    // deactivated GLOBAL HR: BOTH attendance sources (company B contract ack is hidden by the contract guard)
        } else {
          for (const u of [U.hrD, U.ceoD, U.dualD, U.sysD, U.hrGD]) expect(await notes(u)).toEqual([]);
        }
        expect(await notes(U.sysA)).toEqual([]);                                                       // sys_admin is not an HR-queue role (unchanged)
      });
      it("exactly ONE policy, same name, SELECT only; both attendance sources and every other source still named in it", async () => {
        const p = await admin(`select policyname, cmd, qual from pg_policies where schemaname = 'public' and tablename = 'hr_queue_acknowledgements'`);
        expect(p).toHaveLength(1);
        expect(p[0]).toMatchObject({ policyname: "hr_queue_ack_select", cmd: "SELECT" });
        for (const t of ["employment_contracts", "employee_documents", "identity_documents", "attendance_records", "recovery_windows"]) expect(p[0]!.qual).toContain(t);
        expect(String(p[0]!.qual).includes("pay_session_active")).toBe(after);
      });
      it("existing Phase 2 verifier (people_hr_phase2_20_verify_readonly.sql) reports every row OK against this schema", async () => {
        const rows = await admin(readFileSync(VERIFY, "utf8"));
        expect(rows).toHaveLength(7);
        expect(rows.filter((r) => r.result !== "OK" && !/^\d+$/.test(r.result))).toEqual([]);
        expect(rows.filter((r) => r.result === "OK")).toHaveLength(6);
      });
      it("direct writes stay refused; the function still acknowledges for an ACTIVE HR Admin and refuses a deactivated one (stored read back)", async () => {
        const c = id();
        await admin(`insert into employment_contracts (id, employee_id, contract_type, start_date, end_date, is_current, version_no, created_by) values ('${c}', '${E.staff}', 'fixed_term', '2024-01-01', '${inDays(30)}', true, 1, '${U.hrA}')`);
        const dead = await attempt(U.hrD, `select acknowledge_hr_queue_item('contract_end', '${c}', '${inDays(30)}', 'ack-by-dead')`);
        expect((await admin(`select count(*)::int n from hr_queue_acknowledgements where source_id = '${c}'`))[0]!.n).toBe(0);
        expect(dead.ok).toBe(false);
        expect(await attempt(U.hrA, `select acknowledge_hr_queue_item('contract_end', '${c}', '${inDays(30)}', 'ack-by-live')`)).toMatchObject({ ok: true });
        expect((await admin(`select note from hr_queue_acknowledgements where source_id = '${c}'`))[0]!.note).toBe("ack-by-live");
      });
    });

    // ======================= C. HR Suggestions
    describe("C ai_drafts: deactivated System Administrator and dual-role INACTIVE user", () => {
      const BAD = id();  // unknown employee id
      const newDraft = async (payload: unknown = { employee_id: E.staff, leave_type_code: "annual", amount_days: 2 }, status = "draft") => {
        const d = id();
        await admin(`insert into ai_drafts (id, entity_type, entity_id, proposed_action, proposed_payload, rationale, created_by_agent, status) values ('${d}', 'leave_ledger', null, 'adjust_balance', '${JSON.stringify(payload)}'::jsonb, '${RATIONALE}', 'fictional-agent', '${status}')`);
        return d;
      };
      const stored = async (d: string) => (await admin(`select status::text status, authorized_by, authorized_at, reference_id from ai_drafts where id = '${d}'`))[0]!;
      const ledgerCount = async () => Number((await admin(`select count(*)::int n from leave_ledger where reference_type = 'manual_adjustment'`))[0]!.n);
      const balanceSum = async () => Number((await admin(`select coalesce(sum(balance_days),0)::float8 b from leave_balances`))[0]!.b);
      /** the three steps of lib/actions/aiDrafts.ts authorizeAiDraft + ledgerAdjustments.ts postLeaveLedgerAdjustment, as the caller, each committed. empSql is the literal the ledger insert receives. */
      const authorize = async (uid: string, d: string, empSql: string) => {
        const seen = await read(uid, `select proposed_payload, rationale from ai_drafts where id = '${d}'`);
        if (seen.length === 0) return { stage: "not-visible" as const, rationale: null as string | null };
        const claim = await attempt(uid, `update ai_drafts set status = 'authorized', authorized_by = '${uid}', authorized_at = now() where id = '${d}' and status = 'draft'`);
        if (!claim.ok || claim.rowCount === 0) return { stage: "claim-refused" as const, rationale: seen[0]!.rationale as string };
        const led = await attempt(uid, `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values (${empSql}, 'annual', current_date, 'adjustment', 2, 'manual_adjustment', '${uid}') returning id`);
        if (!led.ok) { await attempt(uid, `update ai_drafts set status = 'draft', authorized_by = null, authorized_at = null where id = '${d}'`); return { stage: "ledger-refused" as const, rationale: seen[0]!.rationale as string, message: led.message }; }
        await attempt(uid, `update ai_drafts set reference_id = '${led.rows[0]!.id}' where id = '${d}'`);
        return { stage: "done" as const, rationale: seen[0]!.rationale as string };
      };

      it("read: a deactivated System Administrator and a dual-role inactive user read the employee-linked rationale (BEFORE) vs nothing (AFTER); active sysadmin, dual-role, HR, global HR and country-only HR read it", async () => {
        const d = await newDraft();
        for (const u of [U.sysD, U.dualD]) {
          const r = await read(u, `select rationale, proposed_payload from ai_drafts where id = '${d}'`);
          if (exposed) { expect(r).toHaveLength(1); expect(r[0]!.rationale).toBe(RATIONALE); expect((r[0]!.proposed_payload as Row).employee_id).toBe(E.staff); } else expect(r).toHaveLength(0);
        }
        for (const u of [U.sysA, U.dualA, U.hrA, U.hrGlobal, U.hrAE]) { const r = await read(u, `select rationale from ai_drafts where id = '${d}'`); expect(r).toHaveLength(1); expect(r[0]!.rationale).toBe(RATIONALE); }
        for (const u of [U.hrB, U.hrSA, U.staff, U.hrD]) expect(await read(u, `select id from ai_drafts where id = '${d}'`)).toHaveLength(0);   // wrong company, other country, staff, deactivated HR (already closed by 20270122000200)
      });
      it("reject: stored status read back; active sysadmin, HR, global HR, country-only HR reject", async () => {
        for (const u of [U.sysD, U.dualD]) {
          const d = await newDraft();
          const r = await attempt(u, `update ai_drafts set status = 'rejected' where id = '${d}'`);
          expect(r.ok && r.rowCount).toBe(exposed ? 1 : 0);
          expect((await stored(d)).status).toBe(exposed ? "rejected" : "draft");
        }
        for (const u of [U.sysA, U.dualA, U.hrA, U.hrGlobal, U.hrAE]) {
          const d = await newDraft();
          const r = await attempt(u, `update ai_drafts set status = 'rejected' where id = '${d}'`);
          expect(r.ok && r.rowCount).toBe(1); expect((await stored(d)).status).toBe("rejected");
        }
      });
      it("claim as authorized (direct update): stored status/authorized_by read back", async () => {
        for (const u of [U.sysD, U.dualD]) {
          const d = await newDraft();
          const c = await attempt(u, `update ai_drafts set status = 'authorized', authorized_by = '${u}', authorized_at = now() where id = '${d}' and status = 'draft'`);
          expect(c.ok && c.rowCount).toBe(exposed ? 1 : 0);
          const s = await stored(d);
          expect(s.status).toBe(exposed ? "authorized" : "draft"); expect(s.authorized_by).toBe(exposed ? u : null);
        }
        const d = await newDraft();
        expect((await attempt(U.sysA, `update ai_drafts set status = 'authorized', authorized_by = '${U.sysA}', authorized_at = now() where id = '${d}' and status = 'draft'`)).rowCount).toBe(1);   // active sysadmin decides
        expect((await stored(d)).status).toBe("authorized");
      });
      it("authorize path with the real ledger step: deactivated callers post NO ledger entry and move NO balance; the draft stays pending (AFTER) / is claimed then refused and undone (BEFORE)", async () => {
        for (const u of [U.sysD, U.dualD]) {
          const d = await newDraft(); const l0 = await ledgerCount(); const b0 = await balanceSum();
          const out = await authorize(u, d, `'${E.staff}'`);
          if (exposed) { expect(out.stage).toBe("ledger-refused"); expect(out.rationale).toBe(RATIONALE); }   // BEFORE: rationale disclosed, claim succeeded, only the ledger layer stopped it
          else expect(out.stage).toBe("not-visible");
          expect((await stored(d)).status).toBe("draft"); expect((await stored(d)).reference_id).toBeNull();
          expect(await ledgerCount()).toBe(l0); expect(await balanceSum()).toBe(b0);
        }
      });
      it("controls: active HR, active dual-role and global HR authorize and post exactly one ledger entry (balance +2, reference stored); active sysadmin and country-only HR claim then are refused by the company-only ledger policy and nothing moves", async () => {
        // HR Batch 1 (20270126000600, Session A F3): one HR Admin can no longer post a manual balance change alone. The direct insert this helper copies from the old app path is refused for everyone; the app now prepares the change for a second reviewer (hr_prepare_leave_adjustment, tested in hr_leave_balance_change_review.rls.test.ts).
        for (const u of [U.hrA, U.dualA, U.hrGlobal]) {
          const d = await newDraft(); const l0 = await ledgerCount(); const b0 = await balanceSum();
          const out = await authorize(u, d, `'${E.staff}'`);
          if (after) {
            expect(out.stage).toBe("ledger-refused");
            expect(await ledgerCount()).toBe(l0); expect(await balanceSum()).toBe(b0);
            const s = await stored(d); expect(s.status).toBe("draft"); expect(s.authorized_by).toBeNull(); expect(s.reference_id).toBeNull();
            continue;
          }
          expect(out.stage).toBe("done");
          expect(await ledgerCount()).toBe(l0 + 1); expect(await balanceSum()).toBe(b0 + 2);
          const s = await stored(d); expect(s.status).toBe("authorized"); expect(s.authorized_by).toBe(u); expect(s.reference_id).toBeTruthy();
        }
        for (const u of [U.sysA, U.hrAE]) {   // no new manual-posting right: leave_ledger_insert_hr stays company-only
          const d = await newDraft(); const l0 = await ledgerCount(); const b0 = await balanceSum();
          expect((await authorize(u, d, `'${E.staff}'`)).stage).toBe("ledger-refused");
          expect((await stored(d)).status).toBe("draft"); expect(await ledgerCount()).toBe(l0); expect(await balanceSum()).toBe(b0);
        }
      });
      it("malformed or unresolved employee links never change a balance (null id, non-uuid, unknown uuid, non-string) for every caller that can see them", async () => {
        const cases: [string, unknown, string][] = [
          ["null id", { employee_id: null, leave_type_code: "annual", amount_days: 2 }, "null"],
          ["non-uuid", { employee_id: "not-a-uuid", leave_type_code: "annual", amount_days: 2 }, "'not-a-uuid'"],
          ["unknown uuid", { employee_id: BAD, leave_type_code: "annual", amount_days: 2 }, `'${BAD}'`],
          ["non-string", { employee_id: 12345, leave_type_code: "annual", amount_days: 2 }, "12345"],
        ];
        for (const [label, payload, lit] of cases) {
          for (const u of [U.sysA, U.hrGlobal, U.dualA, U.sysD, U.dualD, U.hrA]) {
            const d = await newDraft(payload); const l0 = await ledgerCount(); const b0 = await balanceSum();
            const out = await authorize(u, d, lit);
            expect(["not-visible", "ledger-refused"], `${label} / ${u}`).toContain(out.stage);
            expect((await stored(d)).status, label).toBe("draft"); expect((await stored(d)).reference_id).toBeNull();
            expect(await ledgerCount(), label).toBe(l0); expect(await balanceSum(), label).toBe(b0);
          }
        }
      });
      it("the update guard no longer exempts a deactivated System Administrator (content and re-decisions refused)", async () => {
        const d = await newDraft(undefined, "authorized");
        const r = await attempt(U.sysD, `update ai_drafts set status = 'rejected' where id = '${d}'`);
        expect((await stored(d)).status).toBe(exposed ? "rejected" : "authorized");   // BEFORE: sysadmin exempt from the guard AND from visibility; AFTER: invisible
        if (!exposed) expect(!r.ok || r.rowCount === 0).toBe(true);
        const d2 = await newDraft(undefined, "authorized");
        expect((await attempt(U.sysA, `update ai_drafts set status = 'rejected' where id = '${d2}'`)).rowCount).toBe(1);   // active sysadmin exemption unchanged
        expect((await stored(d2)).status).toBe("rejected");
      });
      it("trusted no-JWT jobs stay unconstrained", async () => {
        const d = await newDraft();
        await admin(`update ai_drafts set status = 'rejected', rationale = 'job edit' where id = '${d}'`);
        expect((await stored(d)).status).toBe("rejected");
      });
    });
  });
}

suite(false);
suite(true);

// Rollback restores the original definitions verbatim: compare against a pristine BEFORE database.
describe("rollback pack restores the originals verbatim", () => {
  const db = new RlsTestDatabase();
  const fingerprint = async () => (await db.seed(`
    select 'snapshot' k, md5(pg_get_functiondef('public.onboarding_access_snapshot(uuid)'::regprocedure)) h
    union all select 'holdings', md5(pg_get_functiondef('public.account_holdings(uuid)'::regprocedure))
    union all select 'helper', md5(pg_get_functiondef('public.ai_draft_hr_in_scope(text,uuid,jsonb)'::regprocedure))
    union all select 'guard', md5(pg_get_functiondef('public.ai_drafts_guard_update()'::regprocedure))
    union all select 'ack_policy', md5(pg_get_expr(polqual, polrelid)) from pg_policy where polrelid = 'public.hr_queue_acknowledgements'::regclass
    union all select 'plans_policies', count(*)::text from pg_policy where polrelid = 'public.employee_onboarding_plans'::regclass
    union all select 'plans_triggers', count(*)::text from pg_trigger where tgrelid = 'public.employee_onboarding_plans'::regclass and not tgisinternal
    order by 1`)).rows as Row[];
  it("proposal then rollback gives the identical fingerprint to the untouched schema", async () => {
    await db.setupBefore(FUTURE_MIGRATION); await db.seed(GRANTS); await db.applyMigration(STAGE_C);
    const original = await fingerprint();
    await db.seed(readFileSync(PROPOSAL, "utf8"));
    const patched = await fingerprint();
    expect(patched).not.toEqual(original);
    await db.seed(readFileSync(PROPOSAL, "utf8"));                       // idempotent: second run changes nothing
    expect(await fingerprint()).toEqual(patched);
    await db.seed(readFileSync(ROLLBACK, "utf8"));
    expect(await fingerprint()).toEqual(original);
    await db.teardown();
  }, 240_000);
});
