-- =============================================================================
-- Row 109: internship terms and transitions (LOCAL PROPOSAL, not installed anywhere hosted).
-- An intern is an employee whose employment type is 'intern' AND who has internship terms. Nothing is inferred from a title, a contract type,
-- a missing salary or a zero amount, and no existing employee is reclassified. Additive and safe to run twice.
-- =============================================================================

alter table public.employees add column if not exists employment_start_date date;   -- set only by a continuous conversion; hire_date keeps the service start
alter table public.payroll_export_lines add column if not exists pay_category text;
alter table public.payroll_export_lines drop constraint if exists payroll_export_lines_pay_category_check;
alter table public.payroll_export_lines add constraint payroll_export_lines_pay_category_check check (pay_category is null or pay_category in ('salary', 'stipend'));

create table if not exists public.internship_terms (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees(id),
  company_id            uuid not null references public.companies(id),
  version_no            int not null,
  start_date            date not null,
  end_date              date not null,
  paid                  boolean not null,
  exceptional_stipend   boolean not null default false,
  exceptional_reviewed_by uuid,
  exceptional_reviewed_at timestamptz,
  schedule              text not null check (schedule in ('full_time', 'part_time', 'flexible')),
  schedule_note         text,
  time_zone             text not null,
  access_cutoff_at      timestamptz not null,
  mandatory_annual      boolean not null default false,
  mandatory_basis       text,
  reason                text,
  status                text not null default 'active' check (status in ('active', 'superseded', 'converted', 'completed', 'ended')),
  closed_on             date,
  designation           text,
  lapse_notified_at     timestamptz,
  created_by            uuid not null,
  created_at            timestamptz not null default now(),
  unique (employee_id, version_no),
  check (end_date >= start_date),
  check (paid or not exceptional_stipend),
  check (not mandatory_annual or length(btrim(coalesce(mandatory_basis, ''))) >= 5)
);
create unique index if not exists internship_terms_one_active on public.internship_terms (employee_id) where status = 'active';
create index if not exists internship_terms_company_end on public.internship_terms (company_id, end_date) where status = 'active';

create table if not exists public.internship_cases (
  id               uuid primary key default gen_random_uuid(),
  employee_id      uuid not null references public.employees(id),
  company_id       uuid not null references public.companies(id),
  kind             text not null check (kind in ('extend', 'convert')),
  status           text not null check (status in ('recommended', 'returned', 'prepared', 'approved', 'applied', 'refused', 'closed')),
  recommended_by   uuid not null,
  recommended_note text not null,
  recommended_at   timestamptz not null default now(),
  effective_date   date,
  proposal         jsonb,
  prepared_by      uuid,
  prepared_at      timestamptz,
  decided_by       uuid,
  decided_at       timestamptz,
  decision_note    text,
  applied_at       timestamptz,
  rev              int not null default 1
);
-- When an approved conversion could not be put in force on its date: kept on the case so HR sees it and can act.
alter table public.internship_cases add column if not exists apply_failed_at timestamptz;
create unique index if not exists internship_cases_one_open on public.internship_cases (employee_id) where status in ('recommended', 'returned', 'prepared', 'approved');

create table if not exists public.internship_events (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id),
  kind        text not null,
  actor       uuid,
  at          timestamptz not null default now(),
  note        text,
  detail      jsonb not null default '{}'::jsonb
);
create index if not exists internship_events_employee on public.internship_events (employee_id, at desc);

-- A Recovery payout at the end of an internship is never automatic: HR records the exception and Finance verifies it. Neither step pays anything.
create table if not exists public.internship_recovery_exceptions (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id),
  company_id  uuid not null references public.companies(id),
  days        numeric(5,2) not null check (days > 0 and days <= 500),
  reason      text not null,
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  verified_by uuid,
  verified_at timestamptz,
  verify_note text,
  check (verified_by is null or verified_by <> recorded_by)
);

do $$
declare t text;
begin
  foreach t in array array['internship_terms', 'internship_cases', 'internship_events', 'internship_recovery_exceptions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

-- ------------------------------------------------------------------------------------------------ who is an intern, and when
-- True when the person was serving as an intern on that day: inside an internship that was later converted, or currently typed as an intern.
create or replace function public._ic_intern_on(p_employee uuid, p_day date)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.internship_terms t where t.employee_id = p_employee and t.status = 'converted' and p_day >= t.start_date and p_day < t.closed_on)
      or exists (select 1 from public.employees e where e.id = p_employee and e.employment_type = 'intern'
                   and (e.employment_start_date is null or p_day < e.employment_start_date));
$$;
create or replace function public._ic_annual_basis(p_employee uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select t.mandatory_annual from public.internship_terms t where t.employee_id = p_employee and t.status <> 'superseded' order by t.version_no desc limit 1), false);
$$;
revoke all on function public._ic_intern_on(uuid, date) from public, anon, authenticated, service_role;
revoke all on function public._ic_annual_basis(uuid) from public, anon, authenticated, service_role;

create or replace function public._ic_event(p_employee uuid, p_kind text, p_note text default null, p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.internship_events (employee_id, kind, actor, note, detail) values (p_employee, p_kind, auth.uid(), p_note, coalesce(p_detail, '{}'::jsonb));
$$;
revoke all on function public._ic_event(uuid, text, text, jsonb) from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------------------------ guards
create or replace function public.ic_employee_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_write boolean := coalesce(current_setting('ic.write', true), '') = 'on';
  m public.employees%rowtype;
begin
  if tg_op = 'UPDATE' and auth.uid() is not null and not v_write then
    if new.employment_type = 'intern' and old.employment_type <> 'intern' then
      raise exception 'An existing employee is not reclassified as an intern. Interns are registered through Add Employee.' using errcode = '23514';
    end if;
    if old.employment_type = 'intern' and new.employment_type <> 'intern' and exists (select 1 from public.internship_terms t where t.employee_id = old.id and t.status = 'active') then
      raise exception 'This person has active internship terms. Use the internship conversion, which needs approval.' using errcode = '23514';
    end if;
    if new.employment_start_date is distinct from old.employment_start_date then
      raise exception 'The employment start date is set by an internship conversion only.' using errcode = '42501';
    end if;
  end if;
  if new.employment_type = 'intern' and (tg_op = 'INSERT' or new.manager_id is distinct from old.manager_id or old.employment_type <> 'intern') then
    if new.manager_id is null then raise exception 'Choose the intern''s supervisor (reporting manager).' using errcode = '23514'; end if;
    select * into m from public.employees where id = new.manager_id;
    if m.id is null or m.deleted_at is not null or m.employment_status = 'terminated' or m.company_id <> new.company_id or m.id = new.id then
      raise exception 'The supervisor must be a current employee of the same company.' using errcode = '23514';
    end if;
  end if;
  if new.manager_id is not null and (tg_op = 'INSERT' or new.manager_id is distinct from old.manager_id)
     and exists (select 1 from public.employees x where x.id = new.manager_id and x.employment_type = 'intern') then
    raise exception 'An intern cannot be another person''s manager.' using errcode = '23514';
  end if;
  if new.employment_type = 'intern' and new.user_id is not null and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id or old.employment_type <> 'intern')
     and exists (select 1 from public.user_roles r where r.user_id = new.user_id and r.revoked_at is null and r.role::text in ('hr_admin', 'finance', 'ceo', 'cto', 'sys_admin')) then
    raise exception 'This sign-in holds a business role. An intern''s access is limited to their own record and assigned work.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.ic_employee_guard() from public, anon, authenticated, service_role;
drop trigger if exists ic_employee_guard on public.employees;
create trigger ic_employee_guard before insert or update on public.employees for each row execute function public.ic_employee_guard();

create or replace function public.ic_role_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.revoked_at is null and new.role::text in ('hr_admin', 'finance', 'ceo', 'cto', 'sys_admin')
     and exists (select 1 from public.employees e where e.user_id = new.user_id and e.employment_type = 'intern' and e.deleted_at is null) then
    raise exception 'An intern cannot hold a business role.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.ic_role_guard() from public, anon, authenticated, service_role;
drop trigger if exists ic_role_guard on public.user_roles;
create trigger ic_role_guard before insert or update on public.user_roles for each row execute function public.ic_role_guard();

-- No salary advance and no employee loan for an intern, on any path, whoever writes (form, service key or SQL). Existing rows are untouched.
create or replace function public.ic_loan_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.employees e where e.id = new.employee_id and e.employment_type = 'intern')
     or public._ic_intern_on(new.employee_id, new.issued_date) then
    raise exception 'Interns cannot have a salary advance or an employee loan. Business expenses are claimed through Reimbursements.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.ic_loan_guard() from public, anon, authenticated, service_role;
drop trigger if exists ic_loan_guard on public.employee_loans;
create trigger ic_loan_guard before insert or update on public.employee_loans for each row execute function public.ic_loan_guard();

-- No discretionary paid leave. A mandatory entitlement is used only where HR recorded its approved basis on the terms.
create or replace function public.ic_leave_request_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.leave_type_code = 'annual'
     and (tg_op = 'INSERT' or new.leave_type_code is distinct from old.leave_type_code or new.start_date is distinct from old.start_date)
     and public._ic_intern_on(new.employee_id, new.start_date) and not public._ic_annual_basis(new.employee_id) then
    raise exception 'Interns have no paid Annual Leave. Request unpaid time off, or use earned Recovery Leave. HR records an approved policy or agreement basis if a mandatory entitlement applies.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.ic_leave_request_guard() from public, anon, authenticated, service_role;
drop trigger if exists ic_leave_request_guard on public.leave_requests;
create trigger ic_leave_request_guard before insert or update on public.leave_requests for each row execute function public.ic_leave_request_guard();

create or replace function public.ic_leave_ledger_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.leave_type_code = 'annual' and new.amount_days > 0 and new.entry_type::text in ('accrual', 'adjustment', 'carryover', 'opening_balance')
     and new.reference_type is distinct from 'period_closing'
     and public._ic_intern_on(new.employee_id, new.txn_date) and not public._ic_annual_basis(new.employee_id) then
    raise exception 'No Annual Leave is credited to an intern without a recorded mandatory entitlement.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.ic_leave_ledger_guard() from public, anon, authenticated, service_role;
drop trigger if exists ic_leave_ledger_guard on public.leave_ledger;
create trigger ic_leave_ledger_guard before insert on public.leave_ledger for each row execute function public.ic_leave_ledger_guard();

-- An explicitly unpaid internship cannot create a salary debt.
create or replace function public.ic_compensation_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.base_salary > 0 and exists (select 1 from public.internship_terms t join public.employees e on e.id = t.employee_id
        where t.employee_id = new.employee_id and t.status = 'active' and not t.paid and e.employment_type = 'intern'
          and (tg_op = 'INSERT') and new.effective_from <= t.end_date) then
    raise exception 'This is an unpaid internship, so no pay record is added. Amend the internship terms to paid first.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.ic_compensation_guard() from public, anon, authenticated, service_role;
drop trigger if exists ic_compensation_guard on public.compensation_details;
create trigger ic_compensation_guard before insert on public.compensation_details for each row execute function public.ic_compensation_guard();

-- Payroll lines: a salary line of an internship period is marked as a stipend; an advance or loan payment to an intern is refused.
create or replace function public.ic_payroll_line_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.payroll_export_runs%rowtype;
  v_end date;
begin
  select * into r from public.payroll_export_runs where id = new.run_id;
  v_end := (make_date(r.period_year, r.period_month, 1) + interval '1 month - 1 day')::date;
  if public._ic_intern_on(new.employee_id, v_end) then
    if new.component_code <> 'deduction' and new.component_code <> 'reimbursement' and coalesce(new.label, '') ~* '(advance|\mloan)' then
      raise exception 'Interns cannot be paid a salary advance or a loan through payroll.' using errcode = '23514';
    end if;
    if new.component_code = 'basic_salary' and new.pay_category is null then new.pay_category := 'stipend'; end if;
  elsif new.component_code = 'basic_salary' and new.pay_category is null and tg_op = 'INSERT' then
    new.pay_category := 'salary';
  end if;
  -- an unpaid internship never creates a stipend, however the line is written
  if new.pay_category = 'stipend'
     and exists (select 1 from public.internship_terms t where t.employee_id = new.employee_id and t.status <> 'superseded' and not t.paid and t.start_date <= v_end
                   and (t.status = 'active' or t.closed_on > date_trunc('month', v_end)::date))
     and not exists (select 1 from public.internship_terms t where t.employee_id = new.employee_id and t.status <> 'superseded' and t.paid and t.start_date <= v_end
                   and (t.status = 'active' or t.closed_on > date_trunc('month', v_end)::date)) then
    raise exception 'This internship was unpaid, so no stipend can be put on payroll.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.ic_payroll_line_guard() from public, anon, authenticated, service_role;
drop trigger if exists ic_payroll_line_guard on public.payroll_export_lines;
create trigger ic_payroll_line_guard before insert or update on public.payroll_export_lines for each row execute function public.ic_payroll_line_guard();

-- ------------------------------------------------------------------------------------------------ access at expiry
-- Restated from row 93 with one added condition: unresolved internship terms past their agreed cutoff hold the intern's own access.
-- It is worked out on every request, so it applies even when the daily job is late. Other holds are independent of it.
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
                          and ((p.access_review_required and p.access_reviewed_at is null) or p.rehire_start_date > public.hr_business_date(e.country_code, now())))
            or exists (select 1 from public.internship_terms t                                                                   -- ADDED (row 109)
                        where t.employee_id = e.id and t.status = 'active' and t.access_cutoff_at <= now() and e.employment_type = 'intern'
                          and not exists (select 1 from public.internship_cases c where c.employee_id = e.id and c.status = 'approved'))));
$$;

-- The self-update guard of row 93 is left exactly as it is (its owner checks read its definition). Only its trigger gains a condition: the internship functions
-- below write the employment columns on behalf of an approving executive, and mark that for the one transaction (a signed-in person cannot set the mark).
drop trigger if exists employees_guard_self_update on public.employees;
create trigger employees_guard_self_update before update on public.employees
  for each row when (coalesce(current_setting('ic.write', true), '') <> 'on') execute function public.guard_employee_self_update();

-- Restated from row 108: a conversion may set its own probation decision.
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
    -- a continuous internship conversion is not a renewal: HR decides its probation (row 109)
    if prev.id is not null and auth.uid() is not null and coalesce(current_setting('ic.write', true), '') <> 'on' then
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

-- ------------------------------------------------------------------------------------------------ actions
create or replace function public._ic_assert_hr(p_employee uuid)
returns public.employees language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.employees%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in with an active account.' using errcode = '42501'; end if;
  select * into e from public.employees where id = p_employee and deleted_at is null for update;
  if e.id is null or not (public.has_role('hr_admin', e.company_id, e.country_code) or public.has_role('hr_admin', e.company_id)) then
    raise exception 'This record was not found, or you are not permitted to change it.' using errcode = '42501';
  end if;
  if e.user_id is not distinct from auth.uid() then raise exception 'Another HR Admin must change your own record.' using errcode = '42501'; end if;
  return e;
end;
$$;
revoke all on function public._ic_assert_hr(uuid) from public, anon, authenticated, service_role;

create or replace function public._ic_cutoff(p_country text, p_end date)
returns timestamptz language sql stable set search_path = public, pg_temp as $$
  select ((p_end + 1)::timestamp at time zone public.country_timezone(p_country));
$$;
revoke all on function public._ic_cutoff(text, date) from public, anon, authenticated, service_role;

-- A new fixed-term contract version for the internship dates. No probation; the earlier versions stay.
create or replace function public._ic_contract(p_employee uuid, p_start date, p_end date)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_new uuid;
begin
  if exists (select 1 from public.employment_contracts k where k.employee_id = p_employee and k.is_current and k.contract_type = 'fixed_term' and k.end_date = p_end) then return; end if;
  insert into public.employment_contracts (employee_id, contract_type, start_date, end_date, version_no, created_by)
  values (p_employee, 'fixed_term', p_start, p_end, coalesce((select max(version_no) from public.employment_contracts where employee_id = p_employee), 0) + 1, auth.uid())
  returning id into v_new;
  update public.employment_contracts set is_current = false, superseded_by = v_new where employee_id = p_employee and id <> v_new and is_current;
end;
$$;
revoke all on function public._ic_contract(uuid, date, date) from public, anon, authenticated, service_role;

create or replace function public.ic_register(p_employee_id uuid, p_start date, p_end date, p_paid boolean, p_schedule text, p_schedule_note text default null,
    p_exceptional boolean default false, p_mandatory_annual boolean default false, p_mandatory_basis text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.employees := public._ic_assert_hr(p_employee_id);
  t public.internship_terms%rowtype;
begin
  if e.employment_type <> 'intern' then raise exception 'This person is not registered as an intern. Existing staff are not reclassified.' using errcode = '23514'; end if;
  if e.manager_id is null then raise exception 'Choose the intern''s supervisor (reporting manager) first.' using errcode = '23514'; end if;
  if p_end is null then raise exception 'Enter the internship end date.' using errcode = '23514'; end if;
  if p_start is null or p_start < e.hire_date or p_end < p_start then raise exception 'The internship dates must start on or after the joining date and end on or after the start.' using errcode = '23514'; end if;
  if p_paid is null then raise exception 'Say whether the internship is paid or unpaid.' using errcode = '23514'; end if;
  select * into t from public.internship_terms where employee_id = e.id and status = 'active';
  if t.id is not null then
    if (t.start_date, t.end_date, t.paid, t.schedule, t.schedule_note, t.exceptional_stipend, t.mandatory_annual, t.mandatory_basis)
         is not distinct from (p_start, p_end, p_paid, p_schedule, nullif(btrim(coalesce(p_schedule_note, '')), ''), coalesce(p_exceptional, false) and p_paid,
                               coalesce(p_mandatory_annual, false), nullif(btrim(coalesce(p_mandatory_basis, '')), '')) then
      return jsonb_build_object('replayed', true, 'terms_id', t.id);
    end if;
    raise exception 'Internship terms are already active for this person. Amend them instead.' using errcode = '23514';
  end if;
  if exists (select 1 from public.internship_terms x where x.employee_id = e.id and x.status in ('converted', 'completed', 'ended') and x.closed_on > p_start) then
    raise exception 'These dates overlap an earlier internship.' using errcode = '23514';
  end if;
  if not p_paid and exists (select 1 from public.compensation_details c where c.employee_id = e.id and c.is_current and c.base_salary > 0) then
    raise exception 'A pay record exists, so this internship cannot be recorded as unpaid.' using errcode = '23514';
  end if;
  insert into public.internship_terms (employee_id, company_id, version_no, start_date, end_date, paid, exceptional_stipend, schedule, schedule_note, time_zone, access_cutoff_at, mandatory_annual, mandatory_basis, created_by)
  values (e.id, e.company_id, coalesce((select max(version_no) from public.internship_terms where employee_id = e.id), 0) + 1, p_start, p_end, p_paid, coalesce(p_exceptional, false) and p_paid,
          p_schedule, nullif(btrim(coalesce(p_schedule_note, '')), ''), public.country_timezone(e.country_code), public._ic_cutoff(e.country_code, p_end),
          coalesce(p_mandatory_annual, false), nullif(btrim(coalesce(p_mandatory_basis, '')), ''), auth.uid())
  returning * into t;
  perform public._ic_contract(e.id, p_start, p_end);
  perform public._ic_event(e.id, 'registered', null, jsonb_build_object('start', p_start, 'end', p_end, 'paid', p_paid));
  return jsonb_build_object('replayed', false, 'terms_id', t.id);
end;
$$;

-- An extension or any other change of terms is a new version with a reason; the earlier version stays.
create or replace function public.ic_amend(p_employee_id uuid, p_expected_version int, p_end date, p_paid boolean, p_schedule text, p_reason text,
    p_schedule_note text default null, p_exceptional boolean default false, p_mandatory_annual boolean default false, p_mandatory_basis text default null, p_restore_access boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.employees := public._ic_assert_hr(p_employee_id);
  t public.internship_terms%rowtype;
  v_cutoff timestamptz;
  v_note text := nullif(btrim(coalesce(p_schedule_note, '')), '');
  v_basis text := nullif(btrim(coalesce(p_mandatory_basis, '')), '');
begin
  select * into t from public.internship_terms where employee_id = e.id and status = 'active' for update;
  if t.id is null then raise exception 'There are no active internship terms to amend.' using errcode = '23514'; end if;
  if t.version_no <> p_expected_version then
    if t.version_no = p_expected_version + 1
       and (t.end_date, t.paid, t.schedule, t.reason, t.schedule_note, t.exceptional_stipend, t.mandatory_annual, t.mandatory_basis)
         is not distinct from (p_end, p_paid, p_schedule, btrim(p_reason), v_note, coalesce(p_exceptional, false) and p_paid, coalesce(p_mandatory_annual, false), v_basis) then
      return jsonb_build_object('replayed', true, 'terms_id', t.id);
    end if;
    raise exception 'The terms changed since you opened this. Look at the latest terms and try again.' using errcode = '55000';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Give the reason for the change.' using errcode = '23514'; end if;
  if p_end is null or p_end < t.start_date then raise exception 'The end date is on or after the start date.' using errcode = '23514'; end if;
  if exists (select 1 from public.employment_exits x where x.employee_id = e.id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null) then
    raise exception 'An end of employment is already recorded. Change that first.' using errcode = '23514';
  end if;
  if exists (select 1 from public.internship_cases c where c.employee_id = e.id and c.status in ('prepared', 'approved')) then
    raise exception 'A conversion is waiting. Have it returned before changing the terms.' using errcode = '23514';
  end if;
  if p_paid is distinct from t.paid then
    if t.start_date <= public.leave_local_today(e.country_code)
       or exists (select 1 from public.payroll_export_lines l join public.payroll_export_runs u on u.id = l.run_id
                   where l.employee_id = e.id and make_date(u.period_year, u.period_month, 1) >= date_trunc('month', t.start_date)) then
      raise exception 'Paid or unpaid cannot be changed once the internship has started, because earlier months would be priced again. Nothing was saved. Keep the recorded choice and save your other changes. To pay an agreed amount from now on, Finance can add it as a manual line on the payroll run.' using errcode = '23514';
    end if;
    if not p_paid and exists (select 1 from public.compensation_details c where c.employee_id = e.id and c.is_current and c.base_salary > 0) then
      raise exception 'A pay record exists, so this internship cannot be changed to unpaid. Nothing was saved.' using errcode = '23514';
    end if;
  end if;
  v_cutoff := public._ic_cutoff(e.country_code, p_end);
  if t.access_cutoff_at <= now() and v_cutoff > now() and not coalesce(p_restore_access, false) then
    raise exception 'Access ended on % (%). Tick Restore access to confirm that this change should restore it. Other access restrictions are not changed.',
      to_char(t.end_date, 'DD Mon YYYY'), t.time_zone using errcode = '23514', hint = 'restore_needed';
  end if;
  update public.internship_terms set status = 'superseded' where id = t.id;
  insert into public.internship_terms (employee_id, company_id, version_no, start_date, end_date, paid, exceptional_stipend, schedule, schedule_note, time_zone, access_cutoff_at, mandatory_annual, mandatory_basis, reason, created_by)
  values (e.id, e.company_id, t.version_no + 1, t.start_date, p_end, p_paid, coalesce(p_exceptional, false) and p_paid, p_schedule, v_note, t.time_zone, v_cutoff,
          coalesce(p_mandatory_annual, false), v_basis, btrim(p_reason), auth.uid());
  if p_end <> t.end_date then perform public._ic_contract(e.id, t.start_date, p_end); end if;
  update public.internship_cases set status = 'closed', rev = rev + 1 where employee_id = e.id and kind = 'extend' and status in ('recommended', 'returned') and p_end > t.end_date;
  perform public._ic_event(e.id, case when p_end > t.end_date then 'extended' else 'amended' end, btrim(p_reason),
    jsonb_build_object('end_from', t.end_date, 'end_to', p_end, 'paid', p_paid, 'restored_access', coalesce(p_restore_access, false) and t.access_cutoff_at <= now()));
  return jsonb_build_object('replayed', false, 'version', t.version_no + 1);
end;
$$;

create or replace function public.ic_finance_review(p_terms_id uuid, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.internship_terms%rowtype; e public.employees%rowtype;
begin
  select * into t from public.internship_terms where id = p_terms_id for update;
  select * into e from public.employees where id = t.employee_id;
  if t.id is null or auth.uid() is null or not public.pay_session_active() or not public.has_role('finance', e.company_id) or e.user_id is not distinct from auth.uid() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if t.status <> 'active' or not t.exceptional_stipend then raise exception 'There is no exceptional stipend waiting for review.' using errcode = '23514'; end if;
  if t.exceptional_reviewed_at is not null then return jsonb_build_object('replayed', true); end if;
  update public.internship_terms set exceptional_reviewed_by = auth.uid(), exceptional_reviewed_at = now() where id = t.id;
  perform public._ic_event(e.id, 'stipend_reviewed', nullif(btrim(coalesce(p_note, '')), ''));
  return jsonb_build_object('replayed', false);
end;
$$;

create or replace function public.ic_recommend(p_employee_id uuid, p_kind text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.employees%rowtype; c public.internship_cases%rowtype;
begin
  select * into e from public.employees where id = p_employee_id and deleted_at is null for update;
  if auth.uid() is null or not public.pay_session_active() or e.id is null or e.manager_id is null or e.manager_id is distinct from public.current_employee_id() then
    raise exception 'Only the intern''s supervisor can recommend.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.internship_terms t where t.employee_id = e.id and t.status = 'active') then raise exception 'There are no active internship terms.' using errcode = '23514'; end if;
  if p_kind not in ('extend', 'convert') or length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Choose extension or conversion and say why.' using errcode = '23514'; end if;
  select * into c from public.internship_cases where employee_id = e.id and status in ('recommended', 'returned', 'prepared', 'approved') for update;
  if c.id is null then
    insert into public.internship_cases (employee_id, company_id, kind, status, recommended_by, recommended_note) values (e.id, e.company_id, p_kind, 'recommended', auth.uid(), btrim(p_note)) returning * into c;
  elsif c.status in ('recommended', 'returned') then
    if c.kind = p_kind and c.recommended_note = btrim(p_note) and c.status = 'recommended' then return jsonb_build_object('replayed', true, 'case_id', c.id); end if;
    update public.internship_cases set kind = p_kind, status = 'recommended', recommended_by = auth.uid(), recommended_note = btrim(p_note), recommended_at = now(), rev = rev + 1 where id = c.id;
  else
    raise exception 'A conversion is already being decided.' using errcode = '23514';
  end if;
  perform public._ic_event(e.id, 'recommended', btrim(p_note), jsonb_build_object('kind', p_kind));
  return jsonb_build_object('replayed', false, 'case_id', c.id);
end;
$$;

create or replace function public.ic_prepare_conversion(p_employee_id uuid, p_expected_rev int, p_effective date, p_employment_type text, p_contract_type text, p_contract_end date,
    p_job_title text, p_salary numeric, p_allowance numeric, p_currency text, p_probation_choice text, p_probation_end date default null, p_notice_days int default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.employees := public._ic_assert_hr(p_employee_id);
  t public.internship_terms%rowtype;
  c public.internship_cases%rowtype;
  v_today date := public.leave_local_today(e.country_code);
begin
  select * into t from public.internship_terms where employee_id = e.id and status = 'active';
  select * into c from public.internship_cases where employee_id = e.id and status in ('recommended', 'returned', 'prepared') for update;
  if t.id is null or c.id is null then raise exception 'The supervisor''s recommendation comes first.' using errcode = '23514'; end if;
  if c.rev <> p_expected_rev then raise exception 'This changed since you opened it. Look again.' using errcode = '55000'; end if;
  if p_effective is null or p_effective < v_today or p_effective <= t.start_date or p_effective > t.end_date + 1 then
    raise exception 'The employment start is from today and no later than the day after the internship ends (%). To convert later, extend the internship first.', to_char(t.end_date, 'DD Mon YYYY') using errcode = '23514';
  end if;
  if p_employment_type not in ('full_time', 'part_time') or p_contract_type not in ('permanent', 'fixed_term', 'probation') then raise exception 'Choose the employment type and contract.' using errcode = '23514'; end if;
  if p_contract_type = 'fixed_term' and (p_contract_end is null or p_contract_end <= p_effective) then raise exception 'A fixed-term contract needs an end date after it starts.' using errcode = '23514'; end if;
  if p_salary is null or p_salary <= 0 or p_salary > 10000000 or coalesce(p_allowance, 0) < 0 or length(coalesce(p_currency, '')) <> 3 then raise exception 'Enter the salary and its currency.' using errcode = '23514'; end if;
  if p_probation_choice is null or p_probation_choice not in ('none', '3', '4', '5', '6', 'custom') then raise exception 'Decide the probation for this conversion.' using errcode = '23514'; end if;
  update public.internship_cases set kind = 'convert', status = 'prepared', effective_date = p_effective, prepared_by = auth.uid(), prepared_at = now(), decided_by = null, decided_at = null, decision_note = null, rev = rev + 1,
    proposal = jsonb_build_object('employment_type', p_employment_type, 'contract_type', p_contract_type, 'contract_end', p_contract_end, 'job_title', nullif(btrim(coalesce(p_job_title, '')), ''),
      'salary', p_salary, 'allowance', coalesce(p_allowance, 0), 'currency', upper(p_currency), 'probation_choice', p_probation_choice, 'probation_end', p_probation_end, 'notice_days', p_notice_days, 'terms_version', t.version_no)
   where id = c.id;
  perform public._ic_event(e.id, 'conversion_prepared', null, jsonb_build_object('effective', p_effective));
  return jsonb_build_object('case_id', c.id, 'rev', c.rev + 1);
end;
$$;

-- Applies an approved conversion once, on or after its effective date. The same person, number, documents, leave records and Recovery credits (with their
-- original expiry dates) continue. hire_date keeps the service start; regular entitlement starts on employment_start_date.
create or replace function public._ic_apply(p_case_id uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.internship_cases%rowtype;
  e public.employees%rowtype;
  t public.internship_terms%rowtype;
  p jsonb;
  v_event uuid;
  v_old public.employment_contracts%rowtype;
  v_new uuid;
  v_cur public.compensation_details%rowtype;
  v_outcome text;
begin
  select * into c from public.internship_cases where id = p_case_id;
  select * into e from public.employees where id = c.employee_id for update;
  select * into c from public.internship_cases where id = p_case_id for update;
  if c.status <> 'approved' or c.effective_date > public.leave_local_today(e.country_code) then return 'not_due'; end if;
  if e.employment_status = 'terminated' or e.deleted_at is not null then return 'left'; end if;
  select * into t from public.internship_terms where employee_id = e.id and status = 'active' for update;
  if t.id is null then return 'no_terms'; end if;
  p := c.proposal;
  perform set_config('ic.write', 'on', true);
  update public.internship_terms set status = 'converted', closed_on = c.effective_date, designation = e.job_title where id = t.id;
  update public.employees set employment_type = (p ->> 'employment_type')::public.employment_type, employment_start_date = c.effective_date,
         job_title = coalesce(p ->> 'job_title', job_title) where id = e.id;
  select * into v_old from public.employment_contracts where employee_id = e.id and is_current order by version_no desc limit 1;
  insert into public.employment_contracts (employee_id, contract_type, start_date, end_date, notice_period_days, notice_confirmed, probation_choice, probation_end_date, version_no, created_by)
  values (e.id, (p ->> 'contract_type')::public.contract_type, c.effective_date, (p ->> 'contract_end')::date, coalesce((p ->> 'notice_days')::int, 30), (p ->> 'notice_days') is not null,
          p ->> 'probation_choice', case when p ->> 'probation_choice' = 'custom' then (p ->> 'probation_end')::date end,
          coalesce((select max(version_no) from public.employment_contracts where employee_id = e.id), 0) + 1, c.prepared_by)
  returning id into v_new;
  update public.employment_contracts set is_current = false, superseded_by = v_new where employee_id = e.id and id <> v_new and is_current;
  -- Pay goes through the existing approved pay change: prepared by HR, approved by the executive who approved the conversion.
  select * into v_cur from public.compensation_details where employee_id = e.id and is_current order by effective_from desc, created_at desc limit 1;
  insert into public.employee_career_events (employee_id, event_type, effective_date, previous_base_salary, new_base_salary, previous_allowances, new_allowances, currency, note, created_by, base_compensation_id, applied_at)
  values (e.id, 'salary_change', c.effective_date, v_cur.base_salary, (p ->> 'salary')::numeric, v_cur.allowances,
          case when (p ->> 'allowance')::numeric > 0 then jsonb_build_object('other', (p ->> 'allowance')::numeric) else '{}'::jsonb end, p ->> 'currency', 'Internship conversion', c.prepared_by, v_cur.id, null)
  returning id into v_event;
  if v_cur.id is not null then
    insert into public.pay_change_approvals (company_id, employee_id, kind, career_event_id, compensation_id, current_effective_from, current_base_salary, current_allowances,
        proposed_effective_date, proposed_base_salary, proposed_allowances, currency, reason, prepared_by, status, decided_by, decided_at)
    values (e.company_id, e.id, 'change', v_event, v_cur.id, v_cur.effective_from, v_cur.base_salary, v_cur.allowances, c.effective_date, (p ->> 'salary')::numeric,
        case when (p ->> 'allowance')::numeric > 0 then jsonb_build_object('other', (p ->> 'allowance')::numeric) else '{}'::jsonb end, p ->> 'currency', 'Internship conversion', c.prepared_by, 'approved', c.decided_by, c.decided_at);
  end if;
  v_outcome := public._hr_apply_career_event(v_event);
  if v_outcome <> 'applied' then raise exception 'The salary for this conversion could not be put in force (%). Nothing was changed.', v_outcome using errcode = '23514'; end if;
  update public.internship_cases set status = 'applied', applied_at = now(), rev = rev + 1 where id = c.id;
  perform set_config('ic.write', '', true);
  perform public._ic_event(e.id, 'converted', null, jsonb_build_object('effective', c.effective_date));
  return 'applied';
end;
$$;
revoke all on function public._ic_apply(uuid) from public, anon, authenticated, service_role;

create or replace function public.ic_decide_conversion(p_case_id uuid, p_expected_rev int, p_decision text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.internship_cases%rowtype;
  e public.employees%rowtype;
  t public.internship_terms%rowtype;
  r jsonb;
  v_applied text;
begin
  select * into c from public.internship_cases where id = p_case_id;
  select * into e from public.employees where id = c.employee_id for update;
  select * into c from public.internship_cases where id = p_case_id for update;
  r := public._lc_roles(e);
  if c.id is null or not (r ->> 'active')::boolean or not ((r ->> 'exec')::boolean or (r ->> 'founder')::boolean) then raise exception 'Only an eligible CEO or CTO can decide a conversion.' using errcode = '42501'; end if;
  if (r ->> 'subject')::boolean or c.prepared_by = auth.uid() then raise exception 'You prepared this or it is about you, so another CEO or CTO decides.' using errcode = '42501'; end if;
  if c.status in ('approved', 'applied') and p_decision = 'approve' and c.decided_by = auth.uid() then return jsonb_build_object('replayed', true, 'status', c.status); end if;
  if c.status <> 'prepared' or c.rev <> p_expected_rev then raise exception 'This changed since you opened it. Look again.' using errcode = '55000'; end if;
  if p_decision not in ('approve', 'refuse', 'return') then raise exception 'Choose approve, refuse or return.' using errcode = '23514'; end if;
  if p_decision <> 'approve' then
    if length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Say why.' using errcode = '23514'; end if;
    update public.internship_cases set status = case when p_decision = 'refuse' then 'refused' else 'returned' end, decided_by = auth.uid(), decided_at = now(), decision_note = btrim(p_note), rev = rev + 1 where id = c.id;
    perform public._ic_event(e.id, case when p_decision = 'refuse' then 'conversion_refused' else 'conversion_returned' end, btrim(p_note));
    return jsonb_build_object('replayed', false, 'status', p_decision);
  end if;
  select * into t from public.internship_terms where employee_id = e.id and status = 'active';
  if t.id is null or t.version_no <> (c.proposal ->> 'terms_version')::int or c.effective_date > t.end_date + 1 then
    raise exception 'The internship terms changed after this was prepared. Return it to HR.' using errcode = '23514';
  end if;
  if c.effective_date < public.leave_local_today(e.country_code) then raise exception 'The proposed start date has passed. Return it to HR for a new date.' using errcode = '23514'; end if;
  if e.employment_status = 'terminated' or exists (select 1 from public.employment_exits x where x.employee_id = e.id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null) then
    raise exception 'An end of employment is recorded for this person.' using errcode = '23514';
  end if;
  update public.internship_cases set status = 'approved', decided_by = auth.uid(), decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), ''), rev = rev + 1 where id = c.id;
  perform public._ic_event(e.id, 'conversion_approved', nullif(btrim(coalesce(p_note, '')), ''));
  v_applied := public._ic_apply(c.id);
  return jsonb_build_object('replayed', false, 'status', case when v_applied = 'applied' then 'applied' else 'approved' end);
end;
$$;

-- The daily run (no new schedule: the employment-changes job calls it). Applies due conversions and tells HR once about each expired, undecided internship.
-- One attempt at an approved conversion that is due. A failure changes nothing about the person; it is noted on the case, once, and HR is told once.
create or replace function public._ic_try_apply(p_case_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.internship_cases%rowtype;
  v_result text;
  v_state text;
begin
  begin
    v_result := public._ic_apply(p_case_id);
  exception when others then
    v_state := sqlstate;
  end;
  if v_state is null and v_result in ('applied', 'not_due', 'left') then return jsonb_build_object('status', v_result); end if;
  select * into c from public.internship_cases where id = p_case_id for update;
  if c.status = 'approved' and c.apply_failed_at is null then
    update public.internship_cases set apply_failed_at = now() where id = c.id;
    perform public._ic_event(c.employee_id, 'conversion_failed');
    perform public._lc_notify(public._lc_hr_users(c.company_id), 'internship_conversion_failed', jsonb_build_object('key', c.id::text, 'employee_id', c.employee_id));
  end if;
  return jsonb_build_object('status', 'failed', 'sqlstate', coalesce(v_state, 'P0001'));
end;
$$;
revoke all on function public._ic_try_apply(uuid) from public, anon, authenticated, service_role;

create or replace function public.ic_process_due()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  x jsonb;
  v_applied int := 0;
  v_lapsed int := 0;
  v_failures jsonb := '[]'::jsonb;
begin
  for r in select c.id, c.employee_id from public.internship_cases c join public.employees e on e.id = c.employee_id
            where c.status = 'approved' and c.effective_date <= public.leave_local_today(e.country_code) order by c.effective_date loop
    x := public._ic_try_apply(r.id);
    if x ->> 'status' = 'applied' then v_applied := v_applied + 1;
    elsif x ->> 'status' = 'failed' then v_failures := v_failures || jsonb_build_object('case_id', r.id, 'sqlstate', x ->> 'sqlstate');
    end if;
  end loop;
  for r in select t.id, t.employee_id, t.company_id, t.end_date from public.internship_terms t
            where t.status = 'active' and t.access_cutoff_at <= now() and t.lapse_notified_at is null
              and not exists (select 1 from public.internship_cases c where c.employee_id = t.employee_id and c.status = 'approved')
              and not exists (select 1 from public.employment_exits x where x.employee_id = t.employee_id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null)
            for update loop
    perform public._lc_notify(public._lc_hr_users(r.company_id), 'internship_expired', jsonb_build_object('employee_id', r.employee_id, 'end_date', r.end_date));
    update public.internship_terms set lapse_notified_at = now() where id = r.id;
    perform public._ic_event(r.employee_id, 'expired_undecided');
    v_lapsed := v_lapsed + 1;
  end loop;
  return jsonb_build_object('conversions_applied', v_applied, 'expired_notified', v_lapsed, 'failures', v_failures);
end;
$$;

-- HR's two ways forward for an approved conversion that is past its date and not in force: try again, or take it back to preparation.
create or replace function public.ic_retry_conversion(p_case_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.internship_cases%rowtype;
  e public.employees%rowtype;
begin
  select * into c from public.internship_cases where id = p_case_id;
  e := public._ic_assert_hr(c.employee_id);
  select * into c from public.internship_cases where id = p_case_id for update;
  if c.status = 'applied' then return jsonb_build_object('status', 'applied', 'replayed', true); end if;
  if c.status <> 'approved' or c.effective_date > public.leave_local_today(e.country_code) then
    raise exception 'There is no approved conversion waiting to be put in force.' using errcode = '23514';
  end if;
  return public._ic_try_apply(c.id) || jsonb_build_object('replayed', false);
end;
$$;
create or replace function public.ic_return_conversion(p_case_id uuid, p_expected_rev int, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.internship_cases%rowtype;
  e public.employees%rowtype;
begin
  select * into c from public.internship_cases where id = p_case_id;
  e := public._ic_assert_hr(c.employee_id);
  select * into c from public.internship_cases where id = p_case_id for update;
  if c.status = 'returned' and c.decision_note is not distinct from btrim(p_note) then return jsonb_build_object('replayed', true); end if;
  if c.status <> 'approved' or c.apply_failed_at is null or c.rev <> p_expected_rev then raise exception 'This changed since you opened it. Look again.' using errcode = '55000'; end if;
  if length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Say why.' using errcode = '23514'; end if;
  update public.internship_cases set status = 'returned', decision_note = btrim(p_note), apply_failed_at = null, rev = rev + 1 where id = c.id;
  perform public._ic_event(e.id, 'conversion_returned', btrim(p_note));
  return jsonb_build_object('replayed', false);
end;
$$;
revoke all on function public.ic_retry_conversion(uuid) from public, anon, service_role;
revoke all on function public.ic_return_conversion(uuid, int, text) from public, anon, service_role;
grant execute on function public.ic_retry_conversion(uuid) to authenticated;
grant execute on function public.ic_return_conversion(uuid, int, text) to authenticated;

-- Completion is the existing end of employment: when it takes effect the internship is closed with its designation. Nothing is paid out.
create or replace function public.ic_close_on_exit()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'effective' then
    update public.internship_terms t set status = case when new.last_day >= t.end_date then 'completed' else 'ended' end, closed_on = new.last_day,
           designation = (select job_title from public.employees where id = new.employee_id)
     where t.employee_id = new.employee_id and t.status = 'active';
    if found then
      update public.internship_cases set status = 'closed', rev = rev + 1 where employee_id = new.employee_id and status in ('recommended', 'returned', 'prepared', 'approved');
      perform public._ic_event(new.employee_id, 'ended', null, jsonb_build_object('last_day', new.last_day));
    end if;
  end if;
  return null;
end;
$$;
revoke all on function public.ic_close_on_exit() from public, anon, authenticated, service_role;
drop trigger if exists ic_close_on_exit on public.employment_exits;
create trigger ic_close_on_exit after insert or update of status on public.employment_exits for each row execute function public.ic_close_on_exit();

create or replace function public.ic_recovery_exception(p_employee_id uuid, p_days numeric, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.employees := public._ic_assert_hr(p_employee_id); v_id uuid;
begin
  if not exists (select 1 from public.internship_terms t where t.employee_id = e.id) then raise exception 'This applies to an internship only.' using errcode = '23514'; end if;
  if p_days is null or p_days <= 0 or p_days > 500 or p_days * 2 <> trunc(p_days * 2) or length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Enter the days (whole or half) and the reason.' using errcode = '23514'; end if;
  select id into v_id from public.internship_recovery_exceptions where employee_id = e.id and days = p_days and reason = btrim(p_reason);
  if v_id is not null then return jsonb_build_object('replayed', true, 'id', v_id); end if;
  insert into public.internship_recovery_exceptions (employee_id, company_id, days, reason, recorded_by) values (e.id, e.company_id, p_days, btrim(p_reason), auth.uid()) returning id into v_id;
  perform public._ic_event(e.id, 'recovery_exception', btrim(p_reason), jsonb_build_object('days', p_days));
  return jsonb_build_object('replayed', false, 'id', v_id);
end;
$$;
create or replace function public.ic_recovery_exception_verify(p_id uuid, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare x public.internship_recovery_exceptions%rowtype; e public.employees%rowtype;
begin
  select * into x from public.internship_recovery_exceptions where id = p_id for update;
  select * into e from public.employees where id = x.employee_id;
  if x.id is null or auth.uid() is null or not public.pay_session_active() or not public.has_role('finance', x.company_id) or x.recorded_by = auth.uid() or e.user_id is not distinct from auth.uid() then
    raise exception 'Another authorised Finance person for this company verifies this.' using errcode = '42501';
  end if;
  if x.verified_at is not null then return jsonb_build_object('replayed', true); end if;
  update public.internship_recovery_exceptions set verified_by = auth.uid(), verified_at = now(), verify_note = nullif(btrim(coalesce(p_note, '')), '') where id = x.id;
  perform public._ic_event(e.id, 'recovery_exception_verified', nullif(btrim(coalesce(p_note, '')), ''));
  return jsonb_build_object('replayed', false);
end;
$$;

-- ------------------------------------------------------------------------------------------------ readers
create or replace function public.ic_view(p_employee_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  e public.employees%rowtype;
  r jsonb;
  v_hr boolean; v_exec boolean; v_fin boolean; v_sup boolean; v_self boolean; v_money boolean;
begin
  select * into e from public.employees where id = p_employee_id;
  if auth.uid() is null or e.id is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  r := public._lc_roles(e);
  if not (r ->> 'active')::boolean then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_self := (r ->> 'subject')::boolean;
  v_hr := (r ->> 'hr')::boolean; v_exec := (r ->> 'exec')::boolean or (r ->> 'founder')::boolean;
  v_fin := public.has_role('finance', e.company_id);
  v_sup := e.manager_id is not null and e.manager_id is not distinct from public.current_employee_id();
  if not (v_self or v_hr or v_exec or v_fin or v_sup) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not exists (select 1 from public.internship_terms where employee_id = e.id) and e.employment_type <> 'intern' then return jsonb_build_object('intern', false); end if;
  v_money := v_hr or v_fin or (r ->> 'founder')::boolean or v_self;
  return jsonb_build_object(
    'intern', true,
    'current_intern', e.employment_type = 'intern',
    'viewer', jsonb_build_object('hr', v_hr and not v_self, 'exec', v_exec and not v_self, 'finance', v_fin and not v_self, 'supervisor', v_sup, 'subject', v_self),
    'today', public.leave_local_today(e.country_code),
    'terms', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'version', t.version_no, 'status', t.status, 'start_date', t.start_date, 'end_date', t.end_date, 'paid', t.paid,
          'schedule', t.schedule, 'schedule_note', t.schedule_note, 'time_zone', t.time_zone, 'access_cutoff_at', t.access_cutoff_at, 'access_ended', t.status = 'active' and t.access_cutoff_at <= now()
               and not exists (select 1 from public.internship_cases c where c.employee_id = t.employee_id and c.status = 'approved'),
          'mandatory_annual', t.mandatory_annual, 'mandatory_basis', case when v_hr then t.mandatory_basis end, 'reason', case when v_hr then t.reason end,
          'exceptional', case when v_money then t.exceptional_stipend end, 'exceptional_reviewed', t.exceptional_reviewed_at is not null, 'closed_on', t.closed_on, 'designation', t.designation) order by t.version_no desc)
        from public.internship_terms t where t.employee_id = e.id), '[]'::jsonb),
    'stipend', case when v_money then (select jsonb_build_object('amount', c.base_salary, 'currency', c.currency, 'from', c.effective_from) from public.compensation_details c
          where c.employee_id = e.id and c.is_current and e.employment_type = 'intern' order by c.effective_from desc limit 1) end,
    'case', case when v_hr or v_exec or v_sup then (select jsonb_build_object('id', c.id, 'kind', c.kind, 'status', c.status, 'rev', c.rev, 'recommended_note', c.recommended_note, 'recommended_by', public.fss_person(c.recommended_by),
          'effective_date', c.effective_date, 'proposal', case when v_hr or (r ->> 'founder')::boolean or (r ->> 'exec')::boolean then c.proposal end, 'prepared_by_me', c.prepared_by = auth.uid(), 'decision_note', c.decision_note)
        from public.internship_cases c where c.employee_id = e.id order by c.recommended_at desc limit 1) end,
    'apply_failed', case when v_hr or v_exec then exists (select 1 from public.internship_cases c where c.employee_id = e.id and c.status = 'approved' and c.apply_failed_at is not null) end,
    'exceptions', case when v_hr or v_fin then coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'days', x.days, 'reason', x.reason, 'verified', x.verified_at is not null, 'recorded_by_me', x.recorded_by = auth.uid()) order by x.recorded_at desc)
        from public.internship_recovery_exceptions x where x.employee_id = e.id), '[]'::jsonb) else '[]'::jsonb end,
    'issues', case when v_hr or v_fin then to_jsonb(array_remove(array[
          case when e.employment_type = 'intern' and not exists (select 1 from public.internship_terms t where t.employee_id = e.id and t.status = 'active') and e.employment_status <> 'terminated' then 'terms_missing' end,
          case when e.employment_type = 'intern' and e.manager_id is null then 'supervisor_missing' end,
          case when e.employment_type = 'intern' and exists (select 1 from public.internship_terms t where t.employee_id = e.id and t.status = 'active' and t.paid)
                and not exists (select 1 from public.compensation_details c where c.employee_id = e.id and c.is_current and c.base_salary > 0) then 'stipend_missing' end,
          case when e.employment_type = 'intern' and exists (select 1 from public.employee_loans l where l.employee_id = e.id) then 'prior_loan_records' end], null)) else '[]'::jsonb end,
    'events', case when v_hr then coalesce((select jsonb_agg(jsonb_build_object('kind', v.kind, 'at', v.at, 'by', public.fss_person(v.actor), 'note', v.note, 'detail', v.detail) order by v.at desc, v.id desc)
        from public.internship_events v where v.employee_id = e.id), '[]'::jsonb) else '[]'::jsonb end);
end;
$$;

-- What is waiting, for the signed-in person only. Expiry reminders are one row per internship at its current stage (30, 14 or 3 days), so nothing repeats.
create or replace function public.ic_queue()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() then return '[]'::jsonb; end if;
  with open as (
    select t.*, e.first_name || ' ' || e.last_name as name, e.country_code, public.leave_local_today(e.country_code) as today, e.user_id, e.manager_id,
           public.has_role('hr_admin', e.company_id, e.country_code) or public.has_role('hr_admin', e.company_id) as hr,
           public.has_role('finance', e.company_id) as fin,
           public.has_role('ceo', e.company_id, e.country_code) or public.has_role('cto', e.company_id, e.country_code) or public._lc_founder(auth.uid()) as exec
      from public.internship_terms t join public.employees e on e.id = t.employee_id
     where t.status = 'active' and e.deleted_at is null and e.user_id is distinct from auth.uid()
  ), items as (
    select o.employee_id, o.name, o.company_id, 'expiring'::text as kind, o.end_date as due, case when o.end_date - o.today <= 3 then 3 when o.end_date - o.today <= 14 then 14 else 30 end as stage, o.id as source_id
      from open o where o.hr and o.end_date >= o.today and o.end_date - o.today <= 30
       and not exists (select 1 from public.internship_cases c where c.employee_id = o.employee_id and c.status = 'approved')
       and not exists (select 1 from public.employment_exits x where x.employee_id = o.employee_id and x.status = 'scheduled')
    union all
    select o.employee_id, o.name, o.company_id, 'expired', o.end_date, 0, o.id from open o where o.hr and o.access_cutoff_at <= now()
       and not exists (select 1 from public.internship_cases c where c.employee_id = o.employee_id and c.status = 'approved')
       and not exists (select 1 from public.employment_exits x where x.employee_id = o.employee_id and x.status in ('scheduled', 'effective') and x.closed_by_rehire_at is null)
    union all
    select o.employee_id, o.name, o.company_id, 'conversion_failed', c.effective_date, 0, c.id from open o join public.internship_cases c on c.employee_id = o.employee_id and c.status = 'approved'
     where o.hr and (c.apply_failed_at is not null or c.effective_date < o.today)
    union all
    select o.employee_id, o.name, o.company_id, 'recommendation', o.end_date, 0, c.id from open o join public.internship_cases c on c.employee_id = o.employee_id and c.status in ('recommended', 'returned') where o.hr
    union all
    select o.employee_id, o.name, o.company_id, 'conversion_decision', c.effective_date, 0, c.id from open o join public.internship_cases c on c.employee_id = o.employee_id and c.status = 'prepared'
     where o.exec and c.prepared_by <> auth.uid()
    union all
    select o.employee_id, o.name, o.company_id, 'stipend_review', o.end_date, 0, o.id from open o where o.fin and o.exceptional_stipend and o.exceptional_reviewed_at is null
    union all
    select x.employee_id, e.first_name || ' ' || e.last_name, x.company_id, 'recovery_exception', x.recorded_at::date, 0, x.id
      from public.internship_recovery_exceptions x join public.employees e on e.id = x.employee_id
     where x.verified_at is null and x.recorded_by <> auth.uid() and e.user_id is distinct from auth.uid() and public.has_role('finance', x.company_id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('employee_id', employee_id, 'name', name, 'company_id', company_id, 'kind', kind, 'date', due, 'stage', stage, 'source_id', source_id) order by due, name), '[]'::jsonb) into v from items;
  return v;
end;
$$;

-- The verified facts a completion certificate is written from. HR of the company, also after access has ended. Completed internships only.
create or replace function public.ic_certificate_facts(p_employee_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e public.employees%rowtype; t public.internship_terms%rowtype;
begin
  select * into e from public.employees where id = p_employee_id;
  if auth.uid() is null or not public.pay_session_active() or e.id is null or not (public.has_role('hr_admin', e.company_id, e.country_code) or public.has_role('hr_admin', e.company_id)) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into t from public.internship_terms where employee_id = e.id and status in ('completed', 'converted') order by version_no desc limit 1;
  if t.id is null then raise exception 'A completion certificate is issued after the internship is completed or converted.' using errcode = '23514'; end if;
  return jsonb_build_object('start_date', t.start_date, 'end_date', case when t.status = 'converted' then t.closed_on - 1 else t.closed_on end, 'designation', coalesce(t.designation, e.job_title, 'Intern'));
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'ic_register(uuid, date, date, boolean, text, text, boolean, boolean, text)', 'ic_amend(uuid, int, date, boolean, text, text, text, boolean, boolean, text, boolean)',
    'ic_finance_review(uuid, text)', 'ic_recommend(uuid, text, text)', 'ic_prepare_conversion(uuid, int, date, text, text, date, text, numeric, numeric, text, text, date, int)',
    'ic_decide_conversion(uuid, int, text, text)', 'ic_recovery_exception(uuid, numeric, text)', 'ic_recovery_exception_verify(uuid, text)', 'ic_view(uuid)', 'ic_queue()', 'ic_certificate_facts(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, service_role', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke all on function public.ic_process_due() from public, anon, authenticated;
grant execute on function public.ic_process_due() to service_role;
