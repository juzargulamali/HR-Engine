-- EMERGENCY REVERSAL of Stage B3 (20270119000260). WRITES (three policies; no row is touched).
-- IT RESTORES INACTIVE ACCESS: afterwards a deactivated HR Admin with an existing session can again read compensation (and every other listed category's) audit snapshots and can again edit a
-- non-private employee field. Stage B's narrower rule (employee audit rows and the three private fields need an active account) stays. Default recovery: re-apply 20270119000260 (idempotent).
begin;
drop policy if exists audit_log_select_hr on public.audit_log;
create policy audit_log_select_hr on public.audit_log
  for select
  using (
    table_name = any (array['employees', 'compensation_details', 'employment_contracts', 'leave_requests', 'leave_ledger', 'comp_day_ledger', 'approvals',
                            'reimbursement_claims', 'timesheets', 'payroll_export_runs', 'generated_letters'])
    and company_id is not null
    and public.has_role('hr_admin', company_id)
    and (table_name <> 'employees' or public.session_account_active())
  );
drop policy if exists employees_update_hr on public.employees;
create policy employees_update_hr on public.employees for update using (public.has_role('hr_admin', company_id)) with check (public.has_role('hr_admin', company_id));
drop policy if exists employees_insert_hr on public.employees;
create policy employees_insert_hr on public.employees for insert with check (public.has_role('hr_admin', company_id));
commit;
