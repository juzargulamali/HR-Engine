-- WRITES (policy and trigger of Stage B 20270119000200 only; no row is touched). SAFE for active users: it restores the audit policy exactly as it was before Stage B and removes the inactive-account write guard.
-- Effect: a deactivated HR Admin with an existing session can read employee audit snapshots again and can write the three private fields again (the two gaps Stage B closed). Use only if Stage B itself misbehaves.
-- To go forward again, run migration 20270119000200 (idempotent).
begin;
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
