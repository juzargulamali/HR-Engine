import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import path from "node:path";
import { readFileSync } from "node:fs";
const GRANTS = readFileSync(path.resolve(__dirname, "../../../supabase/tests/grant-authenticated-access.sql"), "utf8");
const STAGE_C = "20270119000300_employee_private_columns_restrict.sql";

// Round 2 (HR Suggestions = ai_drafts). Owner decision: keep the human review and the leave-adjustment process; narrow ACCESS so a company/country HR Admin sees and decides
// EMPLOYEE-LINKED suggestions only for employees their CURRENT grants cover. BEFORE = current schema (has_role_any_scope policies: any HR Admin of any company reads/rejects/claims every draft).
// BEFORE = schema before 20270122000200; AFTER = full schema. Fictional data only.
// Employee link (verified): ai_drafts.proposed_payload->>'employee_id' (api/ai/detect-balance-discrepancies/route.ts writes it, lib/actions/aiDrafts.ts authorizeAiDraft reads it).
const id = () => randomUUID();
const CO = { a: id(), b: id(), c: id() };
const U = { hrA: id(), hrB: id(), hrAE: id(), hrSA: id(), hrGlobal: id(), hrAD: id(), hrCountryCo: id(), emp: id(), sys: id() };
const E = { a: id(), b: id(), c: id() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const s0 = (r: Row) => r.reference_id as string;
const RATIONALE = "Fictional rationale: balance is negative";

const MIG = "20270122000200_hr_suggestions_scope.sql";
async function beforeDb(db: RlsTestDatabase) { await db.setupBefore(MIG); await db.seed(GRANTS); await db.applyMigration(STAGE_C); }

function suite(patched: boolean) {
  describe(`HR suggestions scope (${patched ? "AFTER: proposal applied" : "BEFORE: current schema"})`, () => {
    const db = new RlsTestDatabase();
    const admin = async (sql: string) => (await db.seed(sql)).rows as Row[];
    const attempt = async (uid: string | null, sql: string) => {
      try { const r = await db.asUserCommit(uid, (q) => q(sql)); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[] }; }
      catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
    };
    const read = async (uid: string | null, sql: string) => (await db.asUser(uid, (q) => q(sql))).rows as Row[];
    const visibleIds = async (uid: string) => (await read(uid, `select id from ai_drafts`)).map((r) => r.id as string);
    const exposed = !patched;
    const newDraft = async (opts: { payload?: unknown; type?: string; entityId?: string | null; status?: string } = {}) => {
      const d = id();
      const payload = opts.payload ?? { employee_id: E.a, leave_type_code: "annual", amount_days: 2 };
      await admin(`insert into ai_drafts (id, entity_type, entity_id, proposed_action, proposed_payload, rationale, created_by_agent, status)
        values ('${d}', '${opts.type ?? "leave_ledger"}', ${opts.entityId ? `'${opts.entityId}'` : "null"}, 'adjust_balance', '${JSON.stringify(payload)}'::jsonb, '${RATIONALE}', 'fictional-agent', '${opts.status ?? "draft"}')`);
      return d;
    };
    const stored = async (d: string) => (await admin(`select status, authorized_by, authorized_at, reference_id from ai_drafts where id = '${d}'`))[0]!;
    const ledgerRows = (emp: string) => admin(`select id, amount_days::float8 as a, created_by from leave_ledger where employee_id = '${emp}' and reference_type = 'manual_adjustment'`);
    const balance = async (emp: string) => Number((await admin(`select coalesce(sum(balance_days),0)::float8 as b from leave_balances where employee_id = '${emp}'`))[0]!.b);
    /** the same three steps as lib/actions/aiDrafts.ts authorizeAiDraft, as the caller, each committed (claim, ledger insert, undo-or-reference) */
    const authorize = async (uid: string, d: string, emp: string) => {
      const draft = await read(uid, `select proposed_payload, rationale from ai_drafts where id = '${d}'`);
      if (draft.length === 0) return { stage: "not-visible" as const, rationale: null };
      const claim = await attempt(uid, `update ai_drafts set status = 'authorized', authorized_by = '${uid}', authorized_at = now() where id = '${d}' and status = 'draft'`);
      if (!claim.ok || claim.rowCount === 0) return { stage: "claim-refused" as const, rationale: draft[0]!.rationale as string, claim };
      const led = await attempt(uid, `insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, created_by) values ('${emp}', 'annual', current_date, 'adjustment', 2, 'manual_adjustment', '${uid}') returning id`);
      if (!led.ok) {
        await attempt(uid, `update ai_drafts set status = 'draft', authorized_by = null, authorized_at = null where id = '${d}'`);
        return { stage: "ledger-refused" as const, rationale: draft[0]!.rationale as string, claim, led };
      }
      await attempt(uid, `update ai_drafts set reference_id = '${led.rows[0]!.id}' where id = '${d}'`);
      return { stage: "done" as const, rationale: draft[0]!.rationale as string, claim, led };
    };

    beforeAll(async () => {
      if (patched) await db.setup(); else await beforeDb(db);
      await admin(`
        insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('SA', 'Saudi Arabia', 'SAR') on conflict do nothing;
        insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Fictional Aurora LLC', 'AE', 'AED'), ('${CO.b}', 'Fictional Birch LLC', 'AE', 'AED'), ('${CO.c}', 'Fictional Cedar KSA', 'SA', 'SAR');
        insert into auth.users (id, email) values ${Object.values(U).map((u, i) => `('${u}', 'hs${i}@example.invalid')`).join(",")};
        insert into user_roles (user_id, role, company_id, country_code) values
          ('${U.hrA}', 'hr_admin', '${CO.a}', null), ('${U.hrB}', 'hr_admin', '${CO.b}', null), ('${U.hrAE}', 'hr_admin', null, 'AE'), ('${U.hrSA}', 'hr_admin', null, 'SA'),
          ('${U.hrGlobal}', 'hr_admin', null, null), ('${U.hrAD}', 'hr_admin', '${CO.a}', null), ('${U.hrCountryCo}', 'hr_admin', '${CO.a}', 'AE'), ('${U.sys}', 'sys_admin', null, null);
        insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, job_title) values
          ('${E.a}', '${U.emp}', 'HS-001', '${CO.a}', 'AE', 'Fictional', 'Aurora', '2024-01-01', 'Technician'),
          ('${E.b}', null, 'HS-002', '${CO.b}', 'AE', 'Fictional', 'Birch', '2024-01-01', 'Technician'),
          ('${E.c}', null, 'HS-003', '${CO.c}', 'SA', 'Fictional', 'Cedar', '2024-01-01', 'Technician');
        update profiles set is_active = false, account_status = 'deactivated' where id = '${U.hrAD}';
      `);
    }, 180_000);
    afterAll(async () => { await db.teardown(); });

    it("fixture sanity: grants, employees, active status", async () => {
      expect((await admin(`select count(*)::int n from user_roles where role = 'hr_admin' and revoked_at is null`))[0]!.n).toBe(7);
      expect((await admin(`select is_active from profiles where id = '${U.hrAD}'`))[0]!.is_active).toBe(false);
    });

    // ---- visibility matrix: draft for employee in company A (AE)
    it("visibility of a company-A employee draft per caller", async () => {
      const d = await newDraft();
      const sees = async (u: string) => (await visibleIds(u)).includes(d);
      expect(await sees(U.hrA)).toBe(true);                    // own company: always
      expect(await sees(U.hrGlobal)).toBe(true);               // global grant keeps its reach
      expect(await sees(U.sys)).toBe(true);                    // sysadmin unchanged
      expect(await sees(U.hrAE)).toBe(true);                   // country-limited covering AE
      expect(await sees(U.hrCountryCo)).toBe(true);            // company A + AE
      expect(await sees(U.emp)).toBe(false);                   // ordinary staff (even the employee the draft is about)
      expect(await sees(U.hrSA)).toBe(exposed);                // country-limited to another country
      expect(await sees(U.hrB)).toBe(exposed);                 // same country, OTHER company: the gap
      expect(await sees(U.hrAD)).toBe(exposed);                // deactivated HR of the right company
      expect(await read(null, `select id from ai_drafts`).then(() => "ok", (e) => String(e.message))).toBeDefined();
    });
    it("anon reads nothing from ai_drafts", async () => {
      await newDraft();
      let n: number | string;
      try { n = (await read(null, `select id from ai_drafts`)).length; } catch (e) { n = String((e as Error).message); }
      expect(n === 0 || typeof n === "string").toBe(true);
    });
    it("rationale is only readable where the row is visible (company B HR)", async () => {
      const d = await newDraft();
      const r = await read(U.hrB, `select rationale from ai_drafts where id = '${d}'`);
      expect(r.length).toBe(exposed ? 1 : 0);
      if (exposed) expect(r[0]!.rationale).toBe(RATIONALE);
    });

    // ---- reject
    it("reject: HR of the OTHER company (same country) can / cannot reject; stored status read back as superuser", async () => {
      const d = await newDraft();
      const r = await attempt(U.hrB, `update ai_drafts set status = 'rejected' where id = '${d}'`);
      expect(r.ok && r.rowCount).toBe(exposed ? 1 : 0);
      expect((await stored(d)).status).toBe(exposed ? "rejected" : "draft");
    });
    it("reject: the right company HR, global HR and country HR can reject (positive controls, stored)", async () => {
      for (const u of [U.hrA, U.hrGlobal, U.hrAE, U.sys]) {
        const d = await newDraft();
        const r = await attempt(u, `update ai_drafts set status = 'rejected' where id = '${d}'`);
        expect(r.ok && r.rowCount).toBe(1);
        expect((await stored(d)).status).toBe("rejected");
      }
    });
    it("reject: country-limited HR of another country, deactivated HR and ordinary staff cannot reject", async () => {
      for (const [u, wouldWork] of [[U.hrSA, exposed], [U.hrAD, exposed], [U.emp, false]] as const) {
        const d = await newDraft();
        const r = await attempt(u, `update ai_drafts set status = 'rejected' where id = '${d}'`);
        expect(r.ok && r.rowCount).toBe(wouldWork ? 1 : 0);
        expect((await stored(d)).status).toBe(wouldWork ? "rejected" : "draft");
      }
    });
    it("country-limited HR sees a draft for an employee in another company of the same country (covered by the grant) but not another country", async () => {
      const dB = await newDraft({ payload: { employee_id: E.b, leave_type_code: "annual", amount_days: 1 } });
      const dC = await newDraft({ payload: { employee_id: E.c, leave_type_code: "annual", amount_days: 1 } });
      const ae = await visibleIds(U.hrAE);
      expect(ae.includes(dB)).toBe(true);
      expect(ae.includes(dC)).toBe(exposed);
      const sa = await visibleIds(U.hrSA);
      expect(sa.includes(dC)).toBe(true);
      expect(sa.includes(dB)).toBe(exposed);
    });

    // ---- authorise path
    it("authorize: company B HR cannot claim, read the rationale of, or post a ledger entry for company A's draft", async () => {
      const d = await newDraft();
      const before = await balance(E.a);
      const out = await authorize(U.hrB, d, E.a);
      if (exposed) {
        expect(out.stage).toBe("ledger-refused");        // claim succeeded (status flipped) and the rationale was disclosed; only the ledger RLS stopped it, then the claim was undone
        expect(out.rationale).toBe(RATIONALE);
      } else {
        expect(out.stage).toBe("not-visible");
      }
      expect((await stored(d)).status).toBe("draft");
      expect((await stored(d)).authorized_by).toBeNull();
      expect(await ledgerRows(E.a)).toHaveLength(0);
      expect(await balance(E.a)).toBe(before);
    });
    it("authorize: a claim by company B HR (direct update) flips the stored status only before the fix", async () => {
      const d = await newDraft();
      const c = await attempt(U.hrB, `update ai_drafts set status = 'authorized', authorized_by = '${U.hrB}', authorized_at = now() where id = '${d}' and status = 'draft'`);
      expect(c.ok && c.rowCount).toBe(exposed ? 1 : 0);
      expect((await stored(d)).status).toBe(exposed ? "authorized" : "draft");
      expect(await ledgerRows(E.a)).toHaveLength(0);  // authorized with NO ledger entry behind it (the stuck state the undo exists to avoid)
    });
    it("authorize: deactivated HR (right company) cannot claim; ordinary staff cannot", async () => {
      for (const [u, wouldClaim] of [[U.hrAD, exposed], [U.emp, false]] as const) {
        const d = await newDraft();
        const rows0 = (await ledgerRows(E.a)).length;
        const out = await authorize(u, d, E.a);
        const s = await stored(d);
        if (wouldClaim) {
          expect(out.stage).toBe("done");                       // BEFORE: a deactivated HR session claims the draft AND posts the ledger entry (leave_ledger_insert_hr ignores account status; separate item)
          expect(s.status).toBe("authorized");
          expect((await ledgerRows(E.a)).length).toBe(rows0 + 1);
        } else {
          expect(["not-visible", "claim-refused"]).toContain(out.stage);
          expect(s.status).toBe("draft"); expect(s.authorized_by).toBeNull();
          expect((await ledgerRows(E.a)).length).toBe(rows0);
        }
      }
    });
    // HR Batch 1 (20270126000600, Session A F3): one HR Admin can no longer post a manual balance change alone. The direct insert this helper copies from the old app path is refused for everyone; the app now prepares the change for a second reviewer (hr_prepare_leave_adjustment, tested in hr_leave_balance_change_review.rls.test.ts).
    it("authorize: the right company HR posts exactly ONE ledger entry before HR Batch 1; after it the direct insert is refused, the claim is undone and nothing moves", async () => {
      const d = await newDraft();
      const before = await balance(E.a);
      const rows0 = (await ledgerRows(E.a)).length;
      const out = await authorize(U.hrA, d, E.a);
      if (patched) {
        expect(out.stage).toBe("ledger-refused");
        expect((await stored(d)).status).toBe("draft");
        expect(await ledgerRows(E.a)).toHaveLength(rows0);
        expect(await balance(E.a)).toBe(before);
        return;
      }
      expect(out.stage).toBe("done");
      const rows = await ledgerRows(E.a);
      expect(rows).toHaveLength(rows0 + 1);
      const refId = s0(await stored(d));
      expect(rows.find((r) => r.created_by === U.hrA && r.id === refId)!.a).toBe(2);
      expect(await balance(E.a)).toBe(before + 2);
      const s = await stored(d);
      expect(s.status).toBe("authorized");
      expect(s.authorized_by).toBe(U.hrA);
      expect(s.reference_id).toBeTruthy();
      const again = await authorize(U.hrA, d, E.a);               // the compare-and-swap (status = 'draft') matches nothing
      expect(again.stage).toBe("claim-refused");
      expect(await ledgerRows(E.a)).toHaveLength(rows0 + 1);
      expect(await balance(E.a)).toBe(before + 2);
    });
    it("authorize: global HR posts a ledger entry for a company-C employee before HR Batch 1 (global reach kept); after it the direct insert is refused for global HR too", async () => {
      const d = await newDraft({ payload: { employee_id: E.c, leave_type_code: "annual", amount_days: 2 } });
      const before = await balance(E.c);
      const out = await authorize(U.hrGlobal, d, E.c);
      if (patched) {
        expect(out.stage).toBe("ledger-refused");
        expect(await balance(E.c)).toBe(before);
        expect((await ledgerRows(E.c))).toHaveLength(0);
        return;
      }
      expect(out.stage).toBe("done");
      expect(await balance(E.c)).toBe(before + 2);
      expect((await ledgerRows(E.c))).toHaveLength(1);
    });
    it("authorize: country-limited HR in scope can claim but the existing ledger policy (company-only has_role) refuses; the claim is undone and nothing posts", async () => {
      const d = await newDraft({ payload: { employee_id: E.b, leave_type_code: "annual", amount_days: 2 } });
      const out = await authorize(U.hrAE, d, E.b);
      expect(out.stage).toBe("ledger-refused");
      expect((await stored(d)).status).toBe("draft");
      expect(await ledgerRows(E.b)).toHaveLength(0);
    });

    // ---- reject semantics
    it("reject never posts a ledger entry or moves a balance", async () => {
      const d = await newDraft();
      const before = await balance(E.a);
      const rowsBefore = (await admin(`select count(*)::int n from leave_ledger`))[0]!.n;
      expect((await attempt(U.hrA, `update ai_drafts set status = 'rejected' where id = '${d}'`)).ok).toBe(true);
      expect((await admin(`select count(*)::int n from leave_ledger`))[0]!.n).toBe(rowsBefore);
      expect(await balance(E.a)).toBe(before);
      expect((await stored(d)).reference_id).toBeNull();
    });
    it("reject decides only a PENDING draft: an authorized or already-rejected draft keeps its status (BEFORE: a blind update overwrites it)", async () => {
      const dAuth = await newDraft({ status: "authorized" });
      const dRej = await newDraft({ status: "rejected" });
      for (const d of [dAuth, dRej]) {
        const r = await attempt(U.hrA, `update ai_drafts set status = 'rejected' where id = '${d}'`);   // exactly what rejectAiDraft sends today (no status filter)
        if (patched) expect(r.ok).toBe(false); else expect(r.ok && r.rowCount).toBe(1);
      }
      expect((await stored(dAuth)).status).toBe(patched ? "authorized" : "rejected");
      expect((await stored(dRej)).status).toBe("rejected");
      // the pending-only form the action should send matches no row for a decided draft, in both schemas
      const guarded = await attempt(U.hrA, `update ai_drafts set status = 'rejected' where id = '${dRej}' and status = 'draft'`);
      expect(guarded.ok && guarded.rowCount).toBe(0);
    });
    it("content columns and decision fields cannot be rewritten by a signed-in HR session (retarget attack: point a draft at an in-scope employee)", async () => {
      const d = await newDraft({ payload: { employee_id: E.a, leave_type_code: "annual", amount_days: 2 } });
      const r = await attempt(U.hrA, `update ai_drafts set proposed_payload = jsonb_set(proposed_payload, '{amount_days}', '500') where id = '${d}'`);
      if (patched) expect(r.ok).toBe(false); else expect(r.ok && r.rowCount).toBe(1);
      const p = (await admin(`select (proposed_payload->>'amount_days')::int a from ai_drafts where id = '${d}'`))[0]!.a;
      expect(p).toBe(patched ? 2 : 500);
      const forged = await newDraft();
      const f = await attempt(U.hrA, `update ai_drafts set status = 'authorized', authorized_by = '${U.hrB}', authorized_at = now() where id = '${forged}'`);
      if (patched) expect(f.ok).toBe(false); else expect(f.ok && f.rowCount).toBe(1);
    });
    it("trusted no-JWT job (superuser/service role) can still insert and update drafts", async () => {
      const d = await newDraft();
      await admin(`update ai_drafts set status = 'discarded' where id = '${d}'`);
      expect((await stored(d)).status).toBe("discarded");
    });

    // ---- fail safely
    it("missing, malformed, wrong-type and unresolvable employee ids: scoped HR never sees them, global HR and sysadmin do, nothing raises", async () => {
      const bad = {
        missing: await newDraft({ payload: { leave_type_code: "annual" } }),                       // leave_ledger with no employee_id
        malformed: await newDraft({ payload: { employee_id: "not-a-uuid" } }),
        numeric: await newDraft({ payload: { employee_id: 12345 } }),
        nul: await newDraft({ payload: { employee_id: null } }),
        unresolvable: await newDraft({ payload: { employee_id: id() } }),
        array: await newDraft({ payload: [E.a] }),
      };
      const good = await newDraft();
      for (const u of [U.hrA, U.hrB, U.hrAE]) {
        const ids = await visibleIds(u);                       // the list itself must not error
        if (u === U.hrA || u === U.hrAE) expect(ids).toContain(good);
        for (const [k, d] of Object.entries(bad)) expect(ids.includes(d), `${k} for ${u}`).toBe(exposed);
      }
      for (const u of [U.hrGlobal, U.sys]) { const ids = await visibleIds(u); for (const d of Object.values(bad)) expect(ids).toContain(d); }
      const r = await attempt(U.hrA, `update ai_drafts set status = 'rejected' where id = '${bad.malformed}'`);
      expect(r.ok && r.rowCount).toBe(exposed ? 1 : 0);
      expect((await stored(bad.malformed)).status).toBe(exposed ? "rejected" : "draft");
    });

    // ---- non-employee drafts unchanged
    it("a draft that names no employee (other entity type, no employee_id key) is unchanged: any HR Admin grant reads and rejects it; ordinary staff do not", async () => {
      const d = await newDraft({ type: "letter", payload: { note: "fictional" } });
      for (const u of [U.hrA, U.hrB, U.hrSA, U.hrGlobal, U.sys, U.hrAD]) expect(await visibleIds(u)).toContain(d);
      expect(await visibleIds(U.emp)).not.toContain(d);
      const r = await attempt(U.hrB, `update ai_drafts set status = 'rejected' where id = '${d}'`);
      expect(r.ok && r.rowCount).toBe(1);
      expect((await stored(d)).status).toBe("rejected");
    });

    it("delete is denied to every signed-in role (no delete policy), before and after", async () => {
      const d = await newDraft();
      for (const u of [U.hrA, U.hrGlobal, U.sys]) { const r = await attempt(u, `delete from ai_drafts where id = '${d}'`); expect(r.ok && r.rowCount).toBe(0); }
      expect((await admin(`select count(*)::int n from ai_drafts where id = '${d}'`))[0]!.n).toBe(1);
    });
  });
}

suite(false);
suite(true);
