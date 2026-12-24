import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { ALSO_HR_ADMIN, decidePayrollStep, MARK_PAYROLL_RUN_CHECKED } from "../src/payrollFixtures";

// HR Batch 1 R0E, audit finding NEW-V2 (migration 20270126000700): payroll with one or two Finance holders. Fictional data.
// Before: the first step always went to the longest-standing Finance holder, and was refused when that person was the submitter, so the
// longest-standing holder could never submit and a company with one holder could not submit at all, with a message that named nobody.
// Now: the step goes to the longest-standing OTHER eligible holder; with one holder the message says a second authorised Finance person
// is needed and who arranges it; nobody approves their own run; the R0A decision rules and the final authoriser are untouched.
const MANUAL_SQL = path.resolve(import.meta.dirname, "../../../supabase/manual-sql");
const CO = randomUUID();
const OTHER = randomUUID();
const U = { finOld: randomUUID(), finNew: randomUUID(), alt: randomUUID(), ceo: randomUUID(), sys: randomUUID(), emp: randomUUID(), finOther: randomUUID(), finGone: randomUUID(), finLeft: randomUUID() };
const E = { finOld: randomUUID(), finNew: randomUUID(), alt: randomUUID(), ceo: randomUUID(), emp: randomUUID(), finLeft: randomUUID() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("payroll submission with one or two Finance holders (NEW-V2)", () => {
  const db = new RlsTestDatabase();
  const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
  const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
  const fail = async (p: Promise<unknown>) => { try { await p; return { code: "ok", message: "" }; } catch (e) { return { code: (e as { code?: string }).code ?? "?", message: (e as Error).message }; } };
  let period = 0;
  async function draftRun(generator: string) {
    const id = randomUUID();
    period++;
    await as(generator, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, CO, (period % 12) + 1, 2031 + Math.floor(period / 12), generator]);
    await as(generator, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency) values ($1, $2, 'bonus', 'Fictional bonus', 500, 'AED')`, [id, E.emp]);
    await db.seed(MARK_PAYROLL_RUN_CHECKED(id)); // set-up only (payroll correction): this suite is about who the step goes to, not the check
    return id;
  }
  const submit = (user: string, id: string) => as(user, `select submit_payroll_run($1) as v`, [id]);
  // (payroll roles, row 96 B10) a payroll step is decided through payroll_decide_run; the helper makes that call as the signed-in person
  const decide = (user: string, approvalId: string, decision: "approved" | "rejected" = "approved") => decidePayrollStep(db, user, approvalId, decision);
  const steps = (id: string) => admin<{ id: string; step_order: number; decision: string; approver_id: string }>(`select id, step_order, decision, approver_id from approvals where entity_type = 'payroll_export_run' and entity_id = '${id}' order by step_order`);
  const runState = async (id: string) => JSON.stringify(await admin(`select r.status, r.authorized_by, r.sent_at, (select count(*)::int from payroll_export_lines l where l.run_id = r.id) as lines, (select count(*)::int from approvals a where a.entity_type = 'payroll_export_run' and a.entity_id = r.id) as steps from payroll_export_runs r where r.id = '${id}'`));

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, u]) => `('${u}', '${k}@newv2.example.test')`).join(",")};
      update profiles set is_active = true, account_status = 'active' where id in (${Object.values(U).map((u) => `'${u}'`).join(",")});
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional NEW-V2 Payroll Co LLC', 'AE', 'AED'), ('${OTHER}', 'Fictional NEW-V2 Other Co LLC', 'AE', 'AED');
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.ceo}', '${U.ceo}', 'V01', '${CO}', 'AE', 'Fic', 'Chief', '2024-01-01'),
        ('${E.finOld}', '${U.finOld}', 'V02', '${CO}', 'AE', 'Fic', 'FinanceOne', '2024-01-01'),
        ('${E.finNew}', '${U.finNew}', 'V03', '${CO}', 'AE', 'Fic', 'FinanceTwo', '2024-01-01'),
        ('${E.alt}', '${U.alt}', 'V04', '${CO}', 'AE', 'Fic', 'Alternate', '2024-01-01'),
        ('${E.emp}', '${U.emp}', 'V05', '${CO}', 'AE', 'Fic', 'Employee', '2024-02-01'),
        ('${E.finLeft}', '${U.finLeft}', 'V06', '${CO}', 'AE', 'Fic', 'Leaver', '2024-02-01');
      insert into user_roles (user_id, role, company_id, granted_at) values
        ('${U.ceo}', 'ceo', '${CO}', now() - interval '90 days'), ('${U.sys}', 'sys_admin', null, now() - interval '90 days'),
        ('${U.finOld}', 'finance', '${CO}', now() - interval '60 days'), ('${U.finNew}', 'finance', '${CO}', now() - interval '10 days'),
        -- never eligible, although each was granted Finance earlier than everyone else: another company's holder, a deactivated account, a leaver
        ('${U.finOther}', 'finance', '${OTHER}', now() - interval '80 days'), ('${U.finGone}', 'finance', '${CO}', now() - interval '80 days'), ('${U.finLeft}', 'finance', '${CO}', now() - interval '80 days');
      -- (payroll roles, row 96 B10) HR prepares and submits a run. The two Finance holders of this suite are HR Admins as well (dual-role
      -- preparers), so what it proves is unchanged: the step goes to the OTHER Finance holder and nobody clears their own run.
      ${ALSO_HR_ADMIN(U.finOld, CO)} ${ALSO_HR_ADMIN(U.finNew, CO)}
      update profiles set is_active = false where id = '${U.finGone}';
      update employees set employment_status = 'terminated', termination_date = '2026-01-01' where id = '${E.finLeft}';
    `);
  }, 120_000);
  afterAll(async () => { await db.teardown(); });

  it("with two eligible holders the longest-standing one can submit and the step goes to the other", async () => {
    const id = await draftRun(U.finOld);
    expect((await submit(U.finOld, id)).rows[0].v).toBe("submitted");
    const s = await steps(id);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ step_order: 1, decision: "pending", approver_id: U.finNew });
    // The submitter cannot decide their own run; the other holder can, and the run then goes to the executive, who authorises it.
    expect((await fail(decide(U.finOld, s[0]!.id))).code).not.toBe("ok");
    await decide(U.finNew, s[0]!.id);
    const s2 = await steps(id);
    expect(s2[1]).toMatchObject({ step_order: 2, decision: "pending", approver_id: U.ceo });
    await decide(U.ceo, s2[1]!.id);
    expect((await admin(`select status, authorized_by from payroll_export_runs where id = '${id}'`))[0]).toEqual({ status: "approved", authorized_by: U.ceo });
  });

  it("the newer holder can submit too, and the step goes to the longest-standing one; a repeat changes nothing", async () => {
    const id = await draftRun(U.finNew);
    expect((await submit(U.finNew, id)).rows[0].v).toBe("submitted");
    expect((await submit(U.finNew, id)).rows[0].v).toBe("already_submitted");
    const s = await steps(id);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ approver_id: U.finOld });
    expect((await fail(decide(U.finNew, s[0]!.id))).code).not.toBe("ok");
  });

  it("with one eligible holder nothing is sent, the run stays a draft, and the message says a second authorised Finance person is needed and who arranges it", async () => {
    const grant = (await admin(`select id from user_roles where user_id = '${U.finNew}' and role = 'finance' and revoked_at is null`))[0]!.id;
    await as(U.sys, `select revoke_role_grant($1)`, [grant]);
    const id = await draftRun(U.finOld);
    const before = await runState(id);
    const r = await fail(submit(U.finOld, id));
    expect(r.code).toBe("42501");
    expect(r.message).toMatch(/needs a second authorised Finance person for this company/);
    expect(r.message).toMatch(/you are the only one/);
    expect(r.message).toMatch(/System Administrator can give that role for this company to an alternate in People & Access, HR roles/);
    expect(await runState(id)).toBe(before);
    expect((await admin(`select status from payroll_export_runs where id = '${id}'`))[0]!.status).toBe("draft");
    // The earlier two-request path (status write, then routing) opens nothing either: the routing function still refuses the only holder.
    const direct = await fail(as(U.finOld, `select create_initial_approval('payroll_export_run', $1)`, [id]));
    expect(direct.code).not.toBe("ok");
    expect(await steps(id)).toHaveLength(0);

    // An explicitly granted alternate for that company resolves it: the same run is submitted and goes to the alternate.
    await as(U.sys, `insert into user_roles (user_id, role, company_id) values ($1, 'finance', $2)`, [U.alt, CO]);
    expect((await submit(U.finOld, id)).rows[0].v).toBe("submitted");
    const s = await steps(id);
    expect(s[0]).toMatchObject({ approver_id: U.alt, decision: "pending" });
    expect((await fail(decide(U.finOld, s[0]!.id))).code).not.toBe("ok");   // still never their own run
    await decide(U.alt, s[0]!.id);
    expect((await steps(id))[1]).toMatchObject({ step_order: 2, approver_id: U.ceo });
  });

  it("an alternate for ANOTHER company, a deactivated account and a leaver are never chosen, and a company with no eligible holder at all keeps its plain message", async () => {
    expect((await db.asUser(U.finOld, async (q) => (await q(`select resolve_approver_for_company_excluding('role:finance', $1, $2) as v`, [CO, U.finOld])).rows[0] as Row)).v).toBe(U.alt);
    expect((await db.asUser(U.finOld, async (q) => (await q(`select resolve_approver_for_company_excluding('role:finance', $1, $2) as v`, [CO, U.alt])).rows[0] as Row)).v).toBe(U.finOld);
    expect((await db.asUser(U.finOld, async (q) => (await q(`select resolve_approver_for_company_excluding('role:finance', $1, null) as v`, [OTHER])).rows[0] as Row)).v).toBe(U.finOther);
    expect((await fail(db.asUser(null, (q) => q(`select resolve_approver_for_company_excluding('role:finance', '${CO}', null)`)))).code).toBe("42501");
  });

  it("the forward-recovery switch of 20270126000700 no longer decides who checks a payroll run: off or on, the step goes to a Finance person who neither prepared nor submitted it", async () => {
    // (payroll roles, row 96 B10) Before that block the switch brought back the earlier refusal of the longest-standing holder. The
    // submission now opens the first step itself, for an eligible OTHER Finance person, and does not read the switch.
    await admin(`update hr_personal_adjustment_settings set enforce = false`);
    try {
      const id = await draftRun(U.finOld);
      expect((await submit(U.finOld, id)).rows[0].v).toBe("submitted");
      expect((await steps(id))[0]).toMatchObject({ approver_id: U.alt });
      expect((await fail(decide(U.finOld, (await steps(id))[0]!.id))).code).not.toBe("ok");
    } finally { await admin(`update hr_personal_adjustment_settings set enforce = true`); }
  });

  it("R0A is intact after this migration: its own verification still reports every check OK", async () => {
    const rows = await admin<Row>(readFileSync(path.join(MANUAL_SQL, "r0a_20_verify_readonly.sql"), "utf8"));
    const checks = rows.filter((r) => r.kind === "check");
    expect(checks.length).toBe(8);
    expect(checks.filter((r) => !String(r.result).startsWith("OK"))).toEqual([]);
  });
});
