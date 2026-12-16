-- STAGE A of 3 (ADDITIVE): the checked private-field reader and the birthday operations. Nothing is revoked, no policy changes, no row is touched; idempotent.
-- Safe for EVERY web build that can still be served (main, draft #121 and this branch): it only ADDS functions. The restrictions are separate, later migrations:
--   20270119000200  STAGE B  audit-read and write guards for inactive accounts (narrowing, build-independent; safe to install with or right after this one)
--   20270119000300  STAGE C  column-level read protection of the three fields. GATED: install only when no build that reads the three columns directly can still be served
--                           (see docs/launch-refinement-install-order.md row 55 and docs/enginious-os/modules/birthdays-today.md section 5). Privacy is NOT complete before Stage C.
--
-- WHY. Personal e-mail, personal phone and full date of birth (and so birth year and age) are visible only to the employee and to an active HR Admin whose scope covers the
-- employee's company AND country (owner-confirmed). employees_select returns the whole row to System Administrator, Finance, CEO, CTO and the line manager, so until Stage C
-- a direct data-API call still reads all three (packages/rls-tests/test/employee_private_fields_direct_read.rls.test.ts, the preserved Round 3 result).
--
-- WHAT.
--   1. employee_private_fields(employee_id): the only reader after Stage C. SECURITY DEFINER, fixed search path, qualified names. Returns the three values to the linked employee of
--      that record or to an active holder of hr_admin whose grant covers the record's company and country; otherwise no row. No title (System Administrator, Finance, manager,
--      CEO, CTO) gives access; a separately held HR Admin grant is evaluated on its own.
--   2. birthdays_today() and birthdays_upcoming(): the only birthday readers for people who cannot read the rows. No argument: the viewer, the grants, the membership and the
--      clock all come from the database (auth.uid(), user_roles, employees, now()). Today: the viewer's own birthday flag, then colleagues of the viewer's own company AND country;
--      every region for an active CEO or CTO (by role; no employee link needed). Display name and country only: no date, year, age or contact. Upcoming (days 1 to 3): the SAME
--      audience as the existing card (HR Admin, CEO, CTO of the employee's company, via the same company rule), without the date of birth reaching the client.
--      Celebrants are judged on THEIR local date (country_timezone), a 29 February birthday is celebrated on 28 February in a common year, and deleted, terminated,
--      past-termination and missing-birth-date people are never returned. The internal _birthdays_*_for functions take an explicit viewer and instant for the repository's
--      tests; nobody signed in can execute them, so no caller can choose a viewer, region or date.
--
-- ATOMIC. The whole file is one transaction (begin/commit below): each function is created and its privileges set in the same transaction, so an interrupted run leaves nothing
-- (not even an internal function with default privileges). Supabase also runs a file as one unit; the explicit block does not depend on that.
-- ROLLBACK (safe): supabase/manual-sql/privbd_90_rollback.sql drops these functions only; it changes no table privilege and re-opens nothing. Roll the web build back first.

begin;

-- 2. the private fields: one checked reader --------------------------------------------------------------------------------------------------------------------------------
create or replace function public.employee_private_fields(p_employee_id uuid)
returns table (personal_email text, phone text, date_of_birth date)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select e.personal_email, e.phone, e.date_of_birth
  from public.employees e
  where e.id = p_employee_id
    and auth.uid() is not null
    and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated')
    and (
      (e.user_id = auth.uid() and e.deleted_at is null)
      or exists (
        select 1 from public.user_roles ur
        where ur.user_id = auth.uid() and ur.role = 'hr_admin' and ur.revoked_at is null
          and (ur.company_id is null or ur.company_id = e.company_id)
          and (ur.country_code is null or ur.country_code = e.country_code)
      )
    );
$$;
revoke all on function public.employee_private_fields(uuid) from public, anon;
grant execute on function public.employee_private_fields(uuid) to authenticated;

-- 3. birthdays --------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Does a birth date fall on the given calendar day? 29 February is celebrated on 28 February in a common year.
create or replace function public._birthday_falls_on(p_dob date, p_day date)
returns boolean language sql immutable
set search_path = pg_catalog
as $$
  select p_dob is not null and (
    (extract(month from p_dob) = extract(month from p_day) and extract(day from p_dob) = extract(day from p_day))
    or (extract(month from p_dob) = 2 and extract(day from p_dob) = 29 and extract(month from p_day) = 2 and extract(day from p_day) = 28
        and not (extract(year from p_day)::int % 4 = 0 and (extract(year from p_day)::int % 100 <> 0 or extract(year from p_day)::int % 400 = 0)))
  );
$$;
revoke all on function public._birthday_falls_on(date, date) from public, anon, authenticated;

-- The viewer must be a live account.
create or replace function public._birthday_viewer_ok(p_user uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select p_user is not null and exists (select 1 from public.profiles pr where pr.id = p_user and pr.is_active and pr.account_status <> 'deactivated');
$$;
revoke all on function public._birthday_viewer_ok(uuid) from public, anon, authenticated;

create or replace function public._birthdays_today_for(p_user uuid, p_at timestamptz)
returns table (kind text, display_name text, given_name text, country_code text)
language sql stable security definer
set search_path = public, pg_temp
as $$
  with viewer as (
    select e.id, e.company_id, e.country_code
    from public.employees e
    where e.user_id = p_user and e.deleted_at is null
      and e.employment_status <> 'terminated'
      and (e.termination_date is null or e.termination_date >= (p_at at time zone public.country_timezone(e.country_code))::date)
    limit 1
  ),
  exec as (
    select exists (select 1 from public.user_roles ur where ur.user_id = p_user and ur.role in ('ceo', 'cto') and ur.revoked_at is null) as is_exec
  ),
  cand as (
    select e.id, e.first_name, e.last_name, e.country_code, e.company_id, e.date_of_birth,
           (p_at at time zone public.country_timezone(e.country_code))::date as local_day, e.termination_date
    from public.employees e
    where public._birthday_viewer_ok(p_user)
      and e.deleted_at is null and e.date_of_birth is not null and e.employment_status <> 'terminated'
  )
  select case when c.id = (select id from viewer) then 'self' else 'colleague' end,
         btrim(c.first_name || ' ' || c.last_name),
         case when c.id = (select id from viewer) then c.first_name end,
         c.country_code
  from cand c
  where public._birthday_falls_on(c.date_of_birth, c.local_day)
    and (c.termination_date is null or c.termination_date >= c.local_day)
    and (
      c.id = (select id from viewer)
      or (select is_exec from exec)
      or exists (select 1 from viewer v where v.company_id = c.company_id and v.country_code = c.country_code)
    )
  order by 1 desc, 2;
$$;
revoke all on function public._birthdays_today_for(uuid, timestamptz) from public, anon, authenticated;

create or replace function public.birthdays_today()
returns table (kind text, display_name text, given_name text, country_code text)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select * from public._birthdays_today_for(auth.uid(), now());
$$;
revoke all on function public.birthdays_today() from public, anon;
grant execute on function public.birthdays_today() to authenticated;

create or replace function public._birthdays_upcoming_for(p_user uuid, p_at timestamptz)
returns table (employee_id uuid, display_name text, country_code text, days_until int)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select e.id, btrim(e.first_name || ' ' || e.last_name), e.country_code, d.n
  from public.employees e
  cross join lateral (select (p_at at time zone public.country_timezone(e.country_code))::date as local_day) l
  cross join generate_series(1, 3) as d(n)
  where public._birthday_viewer_ok(p_user)
    and e.deleted_at is null and e.date_of_birth is not null and e.employment_status <> 'terminated'
    and public._birthday_falls_on(e.date_of_birth, l.local_day + d.n)
    and (e.termination_date is null or e.termination_date >= l.local_day + d.n)
    and exists (
      select 1 from public.user_roles ur
      where ur.user_id = p_user and ur.role in ('hr_admin', 'ceo', 'cto') and ur.revoked_at is null
        and (ur.company_id is null or ur.company_id = e.company_id)
        and ur.country_code is null
    )
  order by d.n, 2;
$$;
revoke all on function public._birthdays_upcoming_for(uuid, timestamptz) from public, anon, authenticated;

create or replace function public.birthdays_upcoming()
returns table (employee_id uuid, display_name text, country_code text, days_until int)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select * from public._birthdays_upcoming_for(auth.uid(), now());
$$;
revoke all on function public.birthdays_upcoming() from public, anon;
grant execute on function public.birthdays_upcoming() to authenticated;

commit;
