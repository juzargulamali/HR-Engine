-- STAGE B3 of 5 (NARROWING, build-independent): the existing HR audit policy and the HR employee insert/update policies answer ACTIVE accounts only.
-- Stage B closed this for employee audit rows and the three private fields; the Round 4 review showed a deactivated HR Admin with an existing session still read compensation (and every other
-- listed category's) audit snapshots and could change a non-private employee field. This file closes exactly that, with no change to has_role (a global helper rewrite is avoided on purpose).
--   * audit_log_select_hr: the same table list and company rule; the account must be active for EVERY listed category (previously only table_name = 'employees').
--   * employees_update_hr and employees_insert_hr: the same has_role('hr_admin', company_id) test plus an active account.
-- Preserved: active HR permissions, audit writing (triggers run as the table owner and never read this policy), existing audit history, self-service (employees_update_self), and trusted
-- background work (no session: the service role and migrations bypass row security; triggers keep their no-JWT convention).
-- WIDER ISSUES reported, not changed here (docs/enginious-os/modules/birthdays-today.md section 8): has_role ignores account status in the many other HR-gated policies and tables.
-- ATOMIC: one transaction. ROLLBACK (an emergency reversal: it lets a deactivated HR session read audit snapshots and edit employees again): supabase/manual-sql/privbd_94_stage_b3_emergency_rollback.sql.

begin;

drop policy if exists audit_log_select_hr on public.audit_log;
create policy audit_log_select_hr on public.audit_log
  for select
  using (
    table_name = any (array['employees', 'compensation_details', 'employment_contracts', 'leave_requests', 'leave_ledger', 'comp_day_ledger', 'approvals',
                            'reimbursement_claims', 'timesheets', 'payroll_export_runs', 'generated_letters'])
    and company_id is not null
    and public.has_role('hr_admin', company_id)
    and public.session_account_active()
  );

drop policy if exists employees_update_hr on public.employees;
create policy employees_update_hr on public.employees
  for update
  using (public.has_role('hr_admin', company_id) and public.session_account_active())
  with check (public.has_role('hr_admin', company_id) and public.session_account_active());

drop policy if exists employees_insert_hr on public.employees;
create policy employees_insert_hr on public.employees
  for insert
  with check (public.has_role('hr_admin', company_id) and public.session_account_active());

commit;
