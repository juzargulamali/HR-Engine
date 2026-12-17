-- EMERGENCY REVERSAL of Stage B (20270119000200). WRITES (policy, trigger and function of Stage B only; no row is touched).
-- IT RESTORES INACTIVE ACCESS: afterwards a deactivated HR Admin with an existing session can read employee audit snapshots again and can write the three private fields again. It is not a recovery path.
-- REFUSES TO RUN while Stage B2 or B3 is installed (they depend on session_account_active()): reverse those first (privbd_94 for B3, then privbd_93 for B2), or fix forward.
-- Default recovery keeps the protection: re-apply 20270119000200 (idempotent). To go forward again after this file, run migration 20270119000200.
begin;
do $$
begin
  if to_regprocedure('public.employee_set_date_of_birth(uuid, date, date)') is not null
     or exists (select 1 from pg_policies where tablename = 'employees' and policyname = 'employees_update_hr' and coalesce(qual, '') like '%session_account_active%')
     or exists (select 1 from pg_policies where tablename = 'termination_settlement_inputs' and coalesce(qual, '') like '%session_account_active%') then
    raise exception 'Stage B2, B3 or the settlement-input policies (20270120000300) are installed and depend on Stage B. Reverse B3 (privbd_94), B2 (privbd_93) and stab_settleaudit_90 first, or fix forward.';
  end if;
end $$;
drop trigger if exists employees_private_fields_active_guard on public.employees;
drop function if exists public.employees_private_fields_active_guard();
drop policy if exists audit_log_select_hr on public.audit_log;
create policy audit_log_select_hr on public.audit_log
  for select
  using (
    table_name = any (array['employees', 'compensation_details', 'employment_contracts', 'leave_requests', 'leave_ledger', 'comp_day_ledger', 'approvals',
                            'reimbursement_claims', 'timesheets', 'payroll_export_runs', 'generated_letters'])
    and company_id is not null
    and public.has_role('hr_admin', company_id)
  );
drop function if exists public.session_account_active();
commit;
