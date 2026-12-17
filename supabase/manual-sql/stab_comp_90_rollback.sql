-- EMERGENCY REVERSAL (re-opens pay access to DEACTIVATED HR and Finance sessions). Run only deliberately; the default recovery is to re-apply the migration.
-- Restores the 20260924000000 / 20270118000200 policies and removes the guard triggers. Keeps all pay data. One transaction, safe to run twice.
begin;
drop trigger if exists compensation_details_active_session on public.compensation_details;
drop trigger if exists compensation_corrections_active_session on public.compensation_corrections;
drop function if exists public.compensation_active_session_guard();
-- the helper is dropped last (nothing references it once the policies and triggers are restored)
drop policy if exists compensation_select on public.compensation_details;
create policy compensation_select on public.compensation_details for select
  using (employee_id = current_employee_id()
    or has_role('hr_admin', (select company_id from employees where id = employee_id))
    or has_role('finance', (select company_id from employees where id = employee_id)));
drop policy if exists compensation_insert on public.compensation_details;
create policy compensation_insert on public.compensation_details for insert
  with check (has_role('hr_admin', (select company_id from employees where id = employee_id))
    or has_role('finance', (select company_id from employees where id = employee_id)));
drop policy if exists compensation_update on public.compensation_details;
create policy compensation_update on public.compensation_details for update
  using (has_role('hr_admin', (select company_id from employees where id = employee_id))
    or has_role('finance', (select company_id from employees where id = employee_id)))
  with check (has_role('hr_admin', (select company_id from employees where id = employee_id))
    or has_role('finance', (select company_id from employees where id = employee_id)));
drop policy if exists compensation_corrections_select on public.compensation_corrections;
create policy compensation_corrections_select on public.compensation_corrections for select
  using (has_role('hr_admin', company_id) or has_role('finance', company_id));
drop function if exists public.pay_session_active();
commit;
