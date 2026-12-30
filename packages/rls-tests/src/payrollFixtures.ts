/**
 * Test set-up only (payroll correction, Q25). Since row 96 a payroll run is submitted only after a completed check of its lines
 * (payroll_export_runs.lines_checked_at, written by payroll_refresh_run_inclusions). Older suites build a run by hand with one manual line
 * and no generated lines, because they test routing, decisions and status moves, not the check. This marks such a hand-built run as
 * checked, as the database owner (a trusted context; a signed-in person cannot write the column). It records no inclusion reasons, so it
 * stands for "checked, with nobody given an automatic line". The check rule itself is proved in hr_payroll_claims_r96b_changes.rls.test.ts.
 * Does nothing on a database built before row 96 (the column does not exist there).
 */
export const MARK_PAYROLL_RUN_CHECKED = (runId: string) => `do $fixture$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payroll_export_runs' and column_name = 'lines_checked_at') then
    update public.payroll_export_runs set lines_checked_at = now() where id = '${runId}';
  end if;
end $fixture$;`;

/**
 * Test set-up only (payroll roles, row 96 block B10). Since that block an HR Admin of the company prepares and submits a payroll run, and
 * a Finance person who neither prepared nor submitted it gives the Finance check. Older suites prepare and submit a run as a Finance
 * person because they test something else (routing, holds, status moves, the reconciliation file). This gives such a person the HR Admin
 * role for the company AS WELL, as the database owner, so they are a dual-role preparer: every rule those suites prove still applies to
 * them, and a different Finance person still has to check the run. The one-HR, one-Finance route itself is proved in
 * payroll_roles_workflow.rls.test.ts. `company` null gives the role for every company.
 */
export const ALSO_HR_ADMIN = (userId: string, company: string | null) => `insert into public.user_roles (user_id, role, company_id)
  select '${userId}', 'hr_admin', ${company ? `'${company}'` : "null"}
   where not exists (select 1 from public.user_roles ur where ur.user_id = '${userId}' and ur.role = 'hr_admin' and ur.revoked_at is null and ur.company_id is not distinct from ${company ? `'${company}'` : "null"});`;

type SeedDb = { seed: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>; asUserCommit: <T>(userId: string | null, fn: (q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>) => Promise<T>) => Promise<T> };

/**
 * Decide a payroll approval step the way the app does since row 96 block B10, as the signed-in person, in two requests:
 * payroll_decide_prepare (the stage of the step and the run's current version, read here as the owner as the run page reads it for the
 * person), then decide_leave_approval for the step it answers. A payroll decision that was not prepared is refused by design. When
 * prepare answers that this person already made this decision, nothing more is sent (a repeat). On a database built before that block
 * the earlier single call is made.
 */
export async function decidePayrollStep(db: SeedDb, userId: string, approvalId: string, decision: "approved" | "rejected" = "approved", reason: string | null = null) {
  const has = (await db.seed(`select to_regprocedure('public.payroll_decide_prepare(uuid,text,text,text,text)') is not null as has`)).rows[0]!.has;
  if (!has) {
    return db.asUserCommit(userId, (q) => q(`select decide_leave_approval($1, $2::approval_decision, $3)`, [approvalId, decision, reason]));
  }
  const step = (await db.seed(`select a.entity_id::text as run, coalesce((select case s.approver_type when 'role:finance' then 'finance' else 'executive' end from public.approval_workflow_steps s
      where s.workflow_id = a.workflow_id and s.step_order = a.step_order), case when a.step_order = 1 then 'finance' else 'executive' end) as stage,
      public.payroll_run_version(a.entity_id) as version from public.approvals a where a.id = '${approvalId}'`)).rows[0] as { run: string; stage: string; version: string } | undefined;
  if (!step) throw new Error(`no approval step ${approvalId}`);
  const why = decision === "rejected" ? (reason ?? "Fictional: returned by the test") : reason;
  const prepared = await db.asUserCommit(userId, (q) => q(`select payroll_decide_prepare($1, $2, $3, $4, $5) as r`, [step.run, step.stage, decision, why, step.version]));
  const r = prepared.rows[0]!.r as { replayed: boolean; approval_id?: string };
  if (r.replayed) return prepared;
  return db.asUserCommit(userId, (q) => q(`select decide_leave_approval($1, $2::approval_decision, $3)`, [r.approval_id, decision, why]));
}

/**
 * The same decision as ONE piece of SQL for suites that send their own statement as the signed-in person (prepare, then the decision, in
 * one transaction). The stage of the step and the version are read here as the owner. A return with no comment gets a fictional reason,
 * because a payroll return needs one. On a database built before row 96 block B10 it is the earlier single call.
 */
export async function payrollDecideSql(db: Pick<SeedDb, "seed">, approvalId: string, decision: "approved" | "rejected" | string = "approved", comment: string | null = null): Promise<string> {
  const lit = (v: string | null) => (v === null ? "null" : `'${v.replaceAll("'", "''")}'`);
  const has = (await db.seed(`select to_regprocedure('public.payroll_decide_prepare(uuid,text,text,text,text)') is not null as has`)).rows[0]!.has;
  const step = has ? ((await db.seed(`select a.entity_id::text as run, coalesce((select case s.approver_type when 'role:finance' then 'finance' else 'executive' end from public.approval_workflow_steps s
      where s.workflow_id = a.workflow_id and s.step_order = a.step_order), case when a.step_order = 1 then 'finance' else 'executive' end) as stage,
      public.payroll_run_version(a.entity_id) as version from public.approvals a where a.id = '${approvalId}' and a.entity_type = 'payroll_export_run'`)).rows[0] as { run: string; stage: string; version: string } | undefined) : undefined;
  const why = decision === "rejected" ? (comment ?? "Fictional: returned by the test") : comment;
  const call = `select decide_leave_approval('${approvalId}', '${decision}'::approval_decision, ${lit(why)})`;
  return step ? `select payroll_decide_prepare('${step.run}', '${step.stage}', '${decision}', ${lit(why)}, '${step.version}'); ${call}` : call;
}

/**
 * The people a suite starts with are ESTABLISHED staff who were paid before the system held their payroll: record that, the way Finance records it for an
 * unclear history (row 115). Without it their first run is rightly held for a first-salary check. It records history only, never a check, and leaves the rule on:
 * anyone added afterwards is still held. Run it after the employees are inserted.
 */
export const RECORD_PAID_BEFORE = `do $fixture$ begin
  if to_regclass('public.payroll_prior_pay_evidence') is null then return; end if;   -- a suite that starts on an earlier schema
  insert into public.payroll_prior_pay_evidence (employee_id, company_id, period_start, evidence_ref, confirmed_by)
    select e.id, e.company_id, e.hire_date, 'Fixture: fictional earlier payroll record', (select id from auth.users order by id limit 1)
      from public.employees e where e.hire_date is not null
    on conflict do nothing;
end $fixture$`;
