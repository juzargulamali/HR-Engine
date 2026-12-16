-- STAGE B of 3 (NARROWING, build-independent): employee audit snapshots and the three private employee fields stop answering an account that is no longer active.
-- Install with or right after Stage A (20270119000100). It changes no column privilege and no role, so every web build that can still be served keeps working.
--
-- WHY (found in the Round 4 review). (1) audit_log.before_data / after_data hold the WHOLE employee row as JSON, including personal_email, phone and date_of_birth. The employee audit rows
-- are read through audit_log_select_hr, whose test is has_role('hr_admin', company_id): has_role ignores the account state, so a DEACTIVATED HR Admin with an existing session could
-- still read those snapshots while the checked reader (employee_private_fields) already refused it. (2) employees_update_hr / employees_update_self likewise answer a deactivated account,
-- so an inactive session could still WRITE the three fields.
--
-- WHAT (scoped, nothing global).
--   1. session_account_active(): no argument, true only when the SIGNED-IN session's profile is active (is_active and not deactivated). SECURITY DEFINER, fixed search path, executable by
--      signed-in users (a row policy runs as the caller) but it can only describe the caller's own account.
--   2. audit_log_select_hr is replaced by the same policy plus one clause: for table_name = 'employees' the caller's account must also be active. The company rule, the table list and every
--      other table's audit rows are exactly as before (revoked grants were already refused by has_role; they stay refused). Existing audit rows are not touched; writing audit rows is not touched.
--   3. employees_private_fields_active_guard: a row trigger that refuses a change to personal_email, phone or date_of_birth (an update that changes one, or an insert that sets one) when the
--      session is signed in and its account is not active. No JWT session (migration, seed, trusted back end) is never constrained, the same convention as guard_employee_self_update.
--
-- NOT CHANGED, reported separately: has_role ignores account status everywhere else (other audit tables, other employee columns); guard_employee_self_update does not guard date_of_birth, nationality
-- or gender. See docs/enginious-os/modules/birthdays-today.md section 8.
-- ATOMIC: one transaction. ROLLBACK (safe, nothing re-opened for active users): supabase/manual-sql/privbd_92_stage_b_rollback.sql.

begin;

create or replace function public.session_account_active()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated');
$$;
revoke all on function public.session_account_active() from public, anon;
grant execute on function public.session_account_active() to authenticated;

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

create or replace function public.employees_private_fields_active_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if (tg_op = 'INSERT' and (new.personal_email is not null or new.phone is not null or new.date_of_birth is not null))
     or (tg_op = 'UPDATE' and (new.personal_email is distinct from old.personal_email or new.phone is distinct from old.phone or new.date_of_birth is distinct from old.date_of_birth)) then
    if not public.session_account_active() then
      raise exception 'This account is not active, so it cannot change protected employee fields.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.employees_private_fields_active_guard() from public, anon, authenticated;

drop trigger if exists employees_private_fields_active_guard on public.employees;
create trigger employees_private_fields_active_guard
  before insert or update on public.employees
  for each row execute function public.employees_private_fields_active_guard();

commit;
