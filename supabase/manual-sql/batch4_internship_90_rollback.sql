-- RECOVERY for 20270126002100_hr_internship_terms_and_transitions.sql (row 109). CHANGES THE DATABASE. Only for backing the file out BEFORE anyone has used it.
-- Removes the internship rules and restores three functions. It refuses, changing nothing, once it has been used; the way forward is then a new migration. Added columns and empty tables stay; no record is deleted.
-- Back out in the order 111, 110, 109, and remove the matching web build first.
begin;
do $$
begin
  if exists (select 1 from pg_proc where proname = '_ic_payroll_facts') or exists (select 1 from public.internship_terms) or exists (select 1 from public.internship_recovery_exceptions) then
    raise exception 'Row 109 cannot be backed out: something depends on it. Nothing was changed. Fix forward with a new migration.';
  end if;
end $$;
drop trigger if exists ic_employee_guard on public.employees;
drop trigger if exists ic_role_guard on public.user_roles;
drop trigger if exists ic_loan_guard on public.employee_loans;
drop trigger if exists ic_leave_request_guard on public.leave_requests;
drop trigger if exists ic_leave_ledger_guard on public.leave_ledger;
drop trigger if exists ic_compensation_guard on public.compensation_details;
drop trigger if exists ic_payroll_line_guard on public.payroll_export_lines;
drop trigger if exists employees_guard_self_update on public.employees;
drop trigger if exists ic_close_on_exit on public.employment_exits;
drop trigger if exists employees_guard_self_update on public.employees;
create trigger employees_guard_self_update before update on public.employees for each row execute function public.guard_employee_self_update();
-- _hr_access_held: as last defined in 20270126000500_hr_employment_exit_access_rehire.sql
create or replace function public._hr_access_held()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and coalesce(current_setting('hrb1.access_cutoff', true), '') <> 'on'
     and exists (
       select 1 from public.employees e
        where e.user_id = auth.uid()
          and (exists (select 1 from public.employment_exits x
                        where x.employee_id = e.id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null and x.access_cutoff_at <= now())
            or exists (select 1 from public.employment_periods p
                        where p.employee_id = e.id and p.period_no = (select max(p2.period_no) from public.employment_periods p2 where p2.employee_id = e.id)
                          and ((p.access_review_required and p.access_reviewed_at is null) or p.rehire_start_date > public.hr_business_date(e.country_code, now())))));
$$;

-- employment_contract_terms: as last defined in 20270126002000_hr_employment_lifecycle.sql
create or replace function public.employment_contract_terms()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  prev public.employment_contracts%rowtype;
  v_rehired boolean;
begin
  if tg_op = 'UPDATE' and new.probation_choice is not distinct from old.probation_choice and new.start_date = old.start_date
     and new.probation_end_date is not distinct from old.probation_end_date then
    return new;
  end if;
  v_rehired := exists (select 1 from public.employment_periods p where p.employee_id = new.employee_id and p.rehire_start_date <= new.start_date);
  if tg_op = 'INSERT' then
    -- a RENEWAL is a later version within the same employment period: probation is neither restarted nor silently dropped
    select * into prev from public.employment_contracts k
     where k.employee_id = new.employee_id and k.version_no < new.version_no
       and k.start_date >= coalesce((select max(p.rehire_start_date) from public.employment_periods p where p.employee_id = new.employee_id), '-infinity'::date)
     order by k.version_no desc limit 1;
    if prev.id is not null and auth.uid() is not null then
      if new.probation_choice is null then
        new.probation_choice := prev.probation_choice;
        new.probation_end_date := coalesce(new.probation_end_date, prev.probation_end_date);
        return new;
      end if;
      if new.probation_choice = 'none' and prev.probation_end_date >= new.start_date then
        raise exception 'Probation is still running until %. Leave probation as it is, or enter its actual end date as a custom date.', to_char(prev.probation_end_date, 'DD Mon YYYY') using errcode = '23514';
      end if;
      if new.probation_choice in ('3', '4', '5', '6') and public.probation_end(new.start_date, new.probation_choice::int) is distinct from prev.probation_end_date then
        raise exception 'A renewal does not start a new probation. Leave probation as it is, or enter its actual end date as a custom date.' using errcode = '23514';
      end if;
    end if;
  end if;
  if new.probation_choice is null then
    return new;
  end if;
  if new.probation_choice <> 'none' and v_rehired then
    raise exception 'A rehired person has no second probation. Choose "No probation".' using errcode = '23514';
  end if;
  if new.probation_choice = 'none' then
    new.probation_end_date := null;
  elsif new.probation_choice = 'custom' then
    if new.probation_end_date is null or new.probation_end_date < new.start_date then
      -- a probation carried over from the earlier version may have ended before this version starts
      if not (prev.id is not null and new.probation_end_date is not distinct from prev.probation_end_date and new.probation_end_date is not null) then
        raise exception 'Enter the last day of the probation period, on or after the start date.' using errcode = '23514';
      end if;
    end if;
  else
    new.probation_end_date := public.probation_end(new.start_date, new.probation_choice::int);
  end if;
  return new;
end;
$$;
revoke all on function public.employment_contract_terms() from public, anon, authenticated, service_role;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_ic_intern_on', '_ic_annual_basis', '_ic_event', 'ic_employee_guard', 'ic_role_guard', 'ic_loan_guard', 'ic_leave_request_guard', 'ic_leave_ledger_guard', 'ic_compensation_guard', 'ic_payroll_line_guard', '_ic_assert_hr', '_ic_cutoff', '_ic_contract', 'ic_register', 'ic_amend', 'ic_finance_review', 'ic_recommend', 'ic_prepare_conversion', '_ic_apply', 'ic_decide_conversion', '_ic_try_apply', 'ic_process_due', 'ic_retry_conversion', 'ic_return_conversion', 'ic_close_on_exit', 'ic_recovery_exception', 'ic_recovery_exception_verify', 'ic_view', 'ic_queue', 'ic_certificate_facts') loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;
commit;
