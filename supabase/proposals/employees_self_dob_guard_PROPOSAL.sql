-- PROPOSAL ONLY, NOT A MIGRATION, NOT INSTALLED ANYWHERE. For a separate owner decision.
-- Policy proposed: date of birth is corrected by HR only (existing HR edit right); the employee keeps self-service for personal e-mail and phone.
-- Today (Round 4 baseline, proved in packages/rls-tests/test/employee_self_dob_proposal.rls.test.ts): guard_employee_self_update does not list date_of_birth, nationality or gender, so an employee
-- CAN change their own date of birth through the data API. This guard would stop that for date_of_birth only. It does not touch HR, nationality or gender.
-- To adopt: copy into a new, timestamped migration after the owner approves, and update docs/enginious-os/modules/birthdays-today.md section 8.
begin;
create or replace function public.guard_employee_self_dob()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.has_role('hr_admin', old.company_id) then
    return new;
  end if;
  if new.date_of_birth is distinct from old.date_of_birth then
    raise exception 'Only HR can change a date of birth.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_employee_self_dob() from public, anon, authenticated;
drop trigger if exists employees_guard_self_dob on public.employees;
create trigger employees_guard_self_dob before update on public.employees for each row execute function public.guard_employee_self_dob();
commit;
