-- STAGE B2 of 5 (NARROWING, build-independent): a stored date of birth is changed or removed only by ACTIVE HR with the existing HR edit right over that employee.
-- Owner decision of 17 December: HR-only corrections to a stored date of birth. Employees keep seeing their own date and keep editing their own private e-mail and phone.
-- This file is a versioned migration. The owner's APPROVAL of the policy is not permission to apply SQL to a hosted database; the owner decides separately when to run it.
--
-- WHERE THE PROTECTION TAKES EFFECT (the effective rule; the server action in apps/web/src/lib/actions/employees.ts agrees with it):
--   1. employees_dob_hr_only_guard (row trigger, BEFORE INSERT OR UPDATE on employees): a signed-in session that changes (or, on insert, sets) date_of_birth must hold an unrevoked hr_admin
--      grant for the employee's company (exactly the test employees_update_hr already uses, so country-scoped HR rights are NOT widened) and an active account. A self match, a title,
--      a manager relationship, Finance, CEO, CTO, System Administrator or any client flag grants no write right. The WHOLE statement fails, so a combined edit (contact fields plus birth date)
--      leaves the record unchanged. A session with no JWT (migration, seed, trusted back end) is never constrained, the same convention as guard_employee_self_update.
--   2. A stored date is REMOVED (non-null to null) only through employee_set_date_of_birth(). A direct update that nulls it is refused even for HR. This is what stops an older web build's
--      form (which posts a blank when its read failed or was never made) from clearing a date at the moment of release.
--   3. employee_set_date_of_birth(employee, expected, new): the one compare-and-set writer used by the web action. SECURITY DEFINER, fixed search path. Returns 'updated', 'unchanged'
--      (already that value), 'conflict' (the stored date is not the one the form was built from: a newer correction stays) or 'denied' (not active HR with the edit right, or no such employee:
--      the two are not distinguished). The compare and the write are one statement, so no later reader of the column is needed.
-- HOW THE VERIFIER DETECTS IT: supabase/manual-sql/privbd_20_verify_readonly.sql, stage B2 rows: the function signature and its grants, the trigger present and ENABLED, and the trigger function.
-- NOT CHANGED: row policies, country-scoped profile access, nationality and gender (see docs/enginious-os/modules/birthdays-today.md section 8), onboarding by HR (an HR insert may set a date).
-- ATOMIC: one transaction. ROLLBACK (re-opens self and other direct date-of-birth edits for active users: an emergency reversal): supabase/manual-sql/privbd_93_stage_b2_emergency_rollback.sql.

begin;

create or replace function public.employees_dob_hr_only_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.date_of_birth is not null and not (public.session_account_active() and public.has_role('hr_admin', new.company_id)) then
      raise exception 'Only active HR can set a date of birth.' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.date_of_birth is distinct from old.date_of_birth then
    if not (public.session_account_active() and public.has_role('hr_admin', old.company_id)) then
      raise exception 'Only active HR can change a date of birth.' using errcode = '42501';
    end if;
    if old.date_of_birth is not null and new.date_of_birth is null and coalesce(current_setting('app.dob_removal_confirmed', true), '') <> 'on' then
      raise exception 'A stored date of birth is removed only through the explicit removal action.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.employees_dob_hr_only_guard() from public, anon, authenticated;

drop trigger if exists employees_dob_hr_only_guard on public.employees;
create trigger employees_dob_hr_only_guard
  before insert or update on public.employees
  for each row execute function public.employees_dob_hr_only_guard();

create or replace function public.employee_set_date_of_birth(p_employee_id uuid, p_expected date, p_new date)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
  v_current date;
begin
  if auth.uid() is null or not public.session_account_active() then
    return 'denied';
  end if;
  select e.company_id, e.date_of_birth into v_company, v_current from public.employees e where e.id = p_employee_id;
  if not found or not public.has_role('hr_admin', v_company) then
    return 'denied';
  end if;
  if v_current is not distinct from p_new then
    return 'unchanged';
  end if;
  if v_current is distinct from p_expected then
    return 'conflict';
  end if;
  if p_new is null then
    perform set_config('app.dob_removal_confirmed', 'on', true);
  end if;
  update public.employees set date_of_birth = p_new where id = p_employee_id;
  perform set_config('app.dob_removal_confirmed', '', true);
  return 'updated';
end;
$$;
revoke all on function public.employee_set_date_of_birth(uuid, date, date) from public, anon;
grant execute on function public.employee_set_date_of_birth(uuid, date, date) to authenticated;

commit;
