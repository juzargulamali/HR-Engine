-- EMERGENCY REVERSAL of 20270122000100 (re-opens payroll, claims, approval decisions and the asset register to DEACTIVATED sessions, and removes the
-- one-open-assignment rule). Run only deliberately; the default recovery is to re-apply the migration (idempotent, keeps protection). Never run hosted by Claude.
-- EXACT STATE AFTER THIS FILE = the state before the migration: no restrictive policies on payroll_export_runs / payroll_export_lines (their existing permissive policies
-- are untouched and were never rewritten); no active-session triggers on payroll, claims, claim lines or approvals; the four asset policies exactly as in
-- 20260928000000; no asset_assignments_one_open index; the four guard functions dropped (nothing references them once the triggers are gone).
-- NOT TOUCHED: pay_session_active() and the #124 compensation protections (they belong to row 56 / #124; stab_comp_90_rollback.sql is a separate historical reversal and is NOT part of the Round 2 sequence).
-- No payroll, claim, approval or asset row is changed. One transaction, safe to run twice.
begin;
drop trigger if exists payroll_runs_active_session on public.payroll_export_runs;
drop trigger if exists payroll_lines_active_session on public.payroll_export_lines;
drop trigger if exists reimbursement_claims_active_session on public.reimbursement_claims;
drop trigger if exists reimbursement_claim_lines_active_session on public.reimbursement_claim_lines;
drop trigger if exists approvals_decision_active_session on public.approvals;
drop policy if exists payroll_runs_active_session on public.payroll_export_runs;
drop policy if exists payroll_lines_active_session on public.payroll_export_lines;

drop policy if exists assets_select on public.assets;
create policy assets_select on public.assets for select
  using (
    deleted_at is null
    and (
      has_role('hr_admin', company_id)
      or has_role('finance', company_id)
      or exists (
        select 1 from asset_assignments aa
        where aa.asset_id = assets.id
          and (aa.employee_id = current_employee_id() or is_manager_of(aa.employee_id))
      )
    )
  );
drop policy if exists assets_write on public.assets;
create policy assets_write on public.assets for all
  using (has_role('hr_admin', company_id))
  with check (has_role('hr_admin', company_id));
drop policy if exists asset_assignments_select on public.asset_assignments;
create policy asset_assignments_select on public.asset_assignments for select
  using (
    employee_id = current_employee_id()
    or is_manager_of(employee_id)
    or has_role('hr_admin', (select company_id from employees where id = employee_id))
    or has_role('finance', (select company_id from employees where id = employee_id))
  );
drop policy if exists asset_assignments_write on public.asset_assignments;
create policy asset_assignments_write on public.asset_assignments for all
  using (has_role('hr_admin', (select company_id from employees where id = employee_id)))
  with check (has_role('hr_admin', (select company_id from employees where id = employee_id)));
drop index if exists public.asset_assignments_one_open;

drop function if exists public.payroll_active_session_guard();
drop function if exists public.finance_active_session_guard();
drop function if exists public.approval_decision_active_session_guard();
commit;
