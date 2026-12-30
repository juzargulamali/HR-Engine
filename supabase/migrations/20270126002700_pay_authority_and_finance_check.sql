-- Round A, decisions 5 and 6 (row 115): a real salary or allowance change needs its exact terms authorised once by a CEO or CTO for all companies, then an
-- independent Finance check before it takes effect. HR prepares it; nothing applies early. A correction that does not raise pay, or that restores terms already
-- authorised, needs HR and Finance only. Cover is an ordinary company role grant (People & Access); a title alone gives none. Additive and repeat-safe.
-- Forward recovery: hr_integrity_switches key pay_founder_authority = false returns to "one of HR or Finance prepares, another approves".

create table if not exists pay_term_authorities (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  employee_id uuid not null references employees(id),
  base_salary numeric(14,2) not null,
  allowances jsonb not null,
  currency text,
  effective_date date not null,
  authorised_by uuid not null references auth.users(id),
  authorised_at timestamptz not null default now(),
  note text
);
create index if not exists pay_term_authorities_employee on pay_term_authorities (employee_id);
alter table pay_term_authorities enable row level security;
revoke all on table pay_term_authorities from public, anon, authenticated;

-- Does this prepared change need a founder's authority at all?
create or replace function pay_change_needs_authority(p_approval_id uuid) returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.hr_integrity_enabled('pay_founder_authority') and case
    when a.kind = 'change' then a.proposed_base_salary is distinct from a.current_base_salary or a.proposed_allowances is distinct from a.current_allowances
    else a.proposed_base_salary > coalesce(a.current_base_salary, 0) or public._pay_allowance_total(a.proposed_allowances) > public._pay_allowance_total(coalesce(a.current_allowances, '{}'::jsonb))
  end
  from public.pay_change_approvals a where a.id = p_approval_id
$$;
revoke all on function pay_change_needs_authority(uuid) from public, anon, authenticated;

-- An authority covers exactly these terms, is by someone who is still a CEO or CTO for all companies, and is independent of the preparer and the checker.
create or replace function pay_change_authorised_by(p_approval_id uuid, p_checker uuid) returns uuid
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select t.authorised_by from public.pay_change_approvals a
    join public.pay_term_authorities t on t.employee_id = a.employee_id and t.base_salary = a.proposed_base_salary and t.allowances = a.proposed_allowances
         and t.currency is not distinct from a.currency and t.effective_date = a.proposed_effective_date
   where a.id = p_approval_id and public._lc_founder(t.authorised_by) and t.authorised_by is distinct from a.prepared_by and t.authorised_by is distinct from p_checker
   order by t.authorised_at desc limit 1
$$;
revoke all on function pay_change_authorised_by(uuid, uuid) from public, anon, authenticated;

create or replace function pay_change_authorise(p_approval_id uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  a public.pay_change_approvals%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() or not public._lc_founder(auth.uid()) then
    raise exception 'Only a CEO or CTO for all companies authorises new pay terms.' using errcode = '42501';
  end if;
  select * into a from public.pay_change_approvals where id = p_approval_id for update;
  if a.id is null then raise exception 'This pay change was not found.' using errcode = '42501'; end if;
  if public.hr_user_owns_employee_record(auth.uid(), a.employee_id) or a.prepared_by = auth.uid() then
    raise exception 'You cannot authorise your own pay, or a change you prepared. Another CEO or CTO does it.' using errcode = '42501';
  end if;
  if a.status <> 'waiting' then raise exception 'This pay change is no longer waiting (it is %).', a.status using errcode = '22023'; end if;
  if public.pay_change_authorised_by(a.id, null) is null then
    insert into public.pay_term_authorities (company_id, employee_id, base_salary, allowances, currency, effective_date, authorised_by, note)
    values (a.company_id, a.employee_id, a.proposed_base_salary, a.proposed_allowances, a.currency, a.proposed_effective_date, auth.uid(), left(nullif(btrim(coalesce(p_note, '')), ''), 500));
    perform public._lc_notify(array(select ur.user_id from public.user_roles ur where ur.role = 'finance' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = a.company_id)),
      'pay_authorised', jsonb_build_object('key', a.id || ':authorised', 'pay_change_id', a.id, 'text', 'A pay change is authorised and waiting for the Finance check.'));
  end if;
  return jsonb_build_object('id', a.id, 'authorised', true);
end;
$$;
revoke all on function pay_change_authorise(uuid, text) from public, anon;
grant execute on function pay_change_authorise(uuid, text) to authenticated;

-- Pay changes waiting: who has authorised, who checks. For founders (to authorise) and HR / Finance (to follow progress).
create or replace function pay_change_progress() returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'employee_id', e.id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'kind', a.kind,
      'current_base', a.current_base_salary, 'current_allowances', a.current_allowances, 'proposed_base', a.proposed_base_salary, 'proposed_allowances', a.proposed_allowances,
      'currency', a.currency, 'effective_date', a.proposed_effective_date, 'reason', a.reason, 'prepared_at', a.prepared_at,
      'prepared_by', public.hr_person_name(a.prepared_by),
      'needs_authority', public.pay_change_needs_authority(a.id),
      'authorised_by', public.hr_person_name(public.pay_change_authorised_by(a.id, null)),
      'founder_names', (select string_agg(distinct public.hr_person_name(ur.user_id), ' or ') from public.user_roles ur
                         where ur.role in ('ceo', 'cto') and public._lc_founder(ur.user_id) and ur.user_id <> a.prepared_by and not public.hr_user_owns_employee_record(ur.user_id, a.employee_id)),
      'finance_names', (select string_agg(distinct public.hr_person_name(ur.user_id), ' or ') from public.user_roles ur join public.profiles pr on pr.id = ur.user_id and pr.is_active
                         where ur.role = 'finance' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = a.company_id)
                           and ur.user_id <> a.prepared_by and not public.hr_user_owns_employee_record(ur.user_id, a.employee_id)),
      'can_authorise', public._lc_founder(auth.uid()) and a.prepared_by <> auth.uid() and not public.hr_user_owns_employee_record(auth.uid(), a.employee_id)
                        and public.pay_change_needs_authority(a.id) and public.pay_change_authorised_by(a.id, null) is null
    ) order by a.prepared_at, a.id)
    from public.pay_change_approvals a join public.employees e on e.id = a.employee_id
   where a.status = 'waiting' and (public._lc_founder(auth.uid()) or public.has_role('hr_admin', e.company_id) or public.has_role('finance', e.company_id))
     and e.user_id is distinct from auth.uid()
  ), '[]'::jsonb);
end;
$$;
revoke all on function pay_change_progress() from public, anon;
grant execute on function pay_change_progress() to authenticated;

create or replace function pay_change_tell_founders() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if public.pay_change_needs_authority(new.id) and public.pay_change_authorised_by(new.id, null) is null then
    perform public._lc_notify(array(select ur.user_id from public.user_roles ur where ur.role in ('ceo', 'cto') and public._lc_founder(ur.user_id)),
      'pay_authority_needed', jsonb_build_object('key', new.id || ':authority', 'pay_change_id', new.id, 'text', 'New pay terms are waiting for your authorisation.'));
  end if;
  return null;
end;
$$;
revoke all on function pay_change_tell_founders() from public, anon, authenticated;
drop trigger if exists pay_change_tell_founders on pay_change_approvals;
create trigger pay_change_tell_founders after insert on pay_change_approvals for each row execute function pay_change_tell_founders();


CREATE OR REPLACE FUNCTION public.decide_pay_change(p_approval_id uuid, p_decision text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a pay_change_approvals%rowtype;
  emp employees%rowtype;
  cur compensation_details%rowtype;
  ev employee_career_events%rowtype;
  v_employee uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_outcome text;
  v jsonb;
  v_denied constant text := 'You are not allowed to decide this pay change.';
  v_moved constant text := 'Pay for this employee changed after this was prepared, so it was not approved. Nothing was changed. The person who prepared it withdraws it and prepares it again.';
begin
  if auth.uid() is null then raise exception 'Sign in to decide a pay change.' using errcode = '42501'; end if;
  if not pay_session_active() then raise exception 'This account is not active, so it cannot change pay records.' using errcode = '42501'; end if;
  if not hr_personal_adjustment_rules_on() then raise exception 'Two-person approval of pay changes is switched off, so there is nothing to decide here.' using errcode = '22023'; end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then raise exception 'Choose approve or decline.' using errcode = '22023'; end if;
  select employee_id into v_employee from pay_change_approvals where id = p_approval_id;   -- an unlocked read, only to know whose lock to take first
  if v_employee is null then raise exception '%', v_denied using errcode = '42501'; end if;
  emp := _hr_lock_employee(v_employee);                                                     -- lock 1: the employee, as on every pay path
  if emp.id is null or not (has_role('hr_admin', emp.company_id) or has_role('finance', emp.company_id)) then raise exception '%', v_denied using errcode = '42501'; end if;
  select * into a from pay_change_approvals where id = p_approval_id for update;
  if not found then raise exception '%', v_denied using errcode = '42501'; end if;
  if hr_user_owns_employee_record(auth.uid(), a.employee_id) then
    raise exception 'This change is to your own pay, so you cannot decide it. Another authorised person must.' using errcode = '42501';
  end if;
  if a.prepared_by = auth.uid() then
    raise exception 'You prepared this pay change, so you cannot approve or decline it. A second authorised person must. You can withdraw it.' using errcode = '42501';
  end if;
  if a.new_job_title is not null and not has_role('hr_admin', emp.company_id) and not hr_integrity_enabled('pay_founder_authority') then
    raise exception 'This change also moves the job title, which only an HR Admin can change, so an HR Admin of the company decides it.' using errcode = '42501';
  end if;
  if a.status <> 'waiting' then
    if a.decided_by = auth.uid() and ((p_decision = 'approved' and a.status in ('approved', 'applied')) or (p_decision = 'declined' and a.status = 'declined')) then
      return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'already_decided');   -- a second press changes nothing
    end if;
    raise exception 'This pay change is no longer waiting (it is %). Reload the page.', a.status using errcode = '22023';
  end if;
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'Keep the note under 500 characters.' using errcode = '22023'; end if;

  if p_decision = 'declined' then
    if v_note is null or char_length(v_note) < 5 then raise exception 'Enter a short reason for declining (at least 5 characters).' using errcode = '22023'; end if;
    update pay_change_approvals set status = 'declined', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = a.id;
    if a.kind = 'change' then
      update employee_career_events set dismissed_at = now(), dismissed_by = auth.uid() where id = a.career_event_id and applied_at is null and dismissed_at is null;
    end if;
    return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'declined');
  end if;

  if hr_integrity_enabled('pay_founder_authority') then
    if not has_role('finance', emp.company_id) then
      raise exception 'Finance checks the amount, currency, date and evidence before a pay change takes effect. Ask a Finance person of the company.' using errcode = '42501', hint = 'pay_finance_check';
    end if;
    if pay_change_needs_authority(a.id) and pay_change_authorised_by(a.id, auth.uid()) is null then
      raise exception 'These terms are not authorised yet. A CEO or CTO for all companies, other than the person checking, authorises the exact terms first. Nothing was changed.' using errcode = '42501', hint = 'pay_authority_needed';
    end if;
  end if;
  if emp.deleted_at is not null or (a.kind = 'change' and emp.employment_status = 'terminated') then
    raise exception 'This employee has left or was removed, so this pay change cannot be approved. Nothing was changed.' using errcode = '22023';
  end if;
  if a.kind = 'change' then
    select * into ev from employee_career_events where id = a.career_event_id for update;   -- lock 2: the change
    if not found or ev.applied_at is not null or ev.dismissed_at is not null then
      raise exception 'This change was cancelled or is already in force, so it cannot be approved. Reload the page.' using errcode = '22023';
    end if;
    if ev.new_base_salary is distinct from a.proposed_base_salary or ev.new_allowances is distinct from a.proposed_allowances or ev.effective_date is distinct from a.proposed_effective_date then
      raise exception 'The saved change no longer matches what was prepared for approval. Nothing was changed. It must be withdrawn and prepared again.' using errcode = '22023';
    end if;
    select * into cur from compensation_details where employee_id = a.employee_id and is_current order by effective_from desc, created_at desc limit 1;
  else
    select * into cur from compensation_details where id = a.compensation_id for update;
  end if;
  if cur.id is distinct from a.compensation_id or cur.base_salary is distinct from a.current_base_salary
     or cur.allowances is distinct from a.current_allowances or cur.effective_from is distinct from a.current_effective_from then
    raise exception '%', v_moved using errcode = '22023';
  end if;

  update pay_change_approvals set status = 'approved', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = a.id;
  if a.kind = 'change' then
    if a.proposed_effective_date <= hr_business_today(emp.country_code) then
      v_outcome := _hr_apply_career_event(a.career_event_id);
      if v_outcome <> 'applied' then
        raise exception 'The change could not be put in force (%). Nothing was changed; reload the page and try again.',
          case v_outcome when 'left' then 'the employee has left' when 'conflict' then 'pay changed while it was being approved' else 'it was already handled' end using errcode = '40001';
      end if;
      return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'approved_in_force');
    end if;
    -- The hold "waiting for a second person" is released; the change is now an ordinary scheduled change. One held for another reason stays held.
    update employee_career_events set conflict_at = null, conflict_reason = null
     where id = a.career_event_id and conflict_reason like 'Waiting for a second authorised person%';
    return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'approved_scheduled');
  end if;

  perform set_config('hrb1.pay_change_approval', a.id::text, true);
  v := _hr_correct_pay(a.compensation_id, a.proposed_effective_date, a.proposed_base_salary, a.proposed_allowances, a.reason, a.request_key, a.prepared_by, true);
  perform set_config('hrb1.pay_change_approval', '', true);
  update pay_change_approvals
     set status = 'applied', applied_at = now(), applied_compensation_id = a.compensation_id, applied_correction_id = (v ->> 'correction_id')::uuid, impact = v -> 'impact'
   where id = a.id;
  return _pay_change_view(a.id, auth.uid()) || jsonb_build_object('result', 'approved_in_force');
end;
$function$;


-- ---------------------------------------------------------------------------------------------------------------------------------------------------------
-- Decision 6, first salary: in the first payroll that pays someone a basic salary (for this company, this employment period and these terms), an independent
-- Finance person compares it with the approved employment terms before the run can go on. "First" is read from APPROVED payroll history only: the date a pay
-- record was typed, an old hire date, an excluded month, a draft or an earlier employment period never counts as having been paid. Where the recorded history
-- does not reach back far enough to tell, Finance may instead record the evidence that the person was paid before. No check is ever invented, nothing already
-- sent is reopened and no approval is rewritten: a run approved but not yet sent cannot be released or marked sent until the check is made.
create table if not exists payroll_first_salary_checks (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references payroll_export_runs(id),
  employee_id uuid not null references employees(id),
  terms_key text not null,
  terms jsonb not null,
  proration_reason text,
  evidence_ref text not null,
  checked_by uuid not null references auth.users(id),
  checked_at timestamptz not null default now()
);
create index if not exists payroll_first_salary_checks_lookup on payroll_first_salary_checks (employee_id, terms_key);
alter table payroll_first_salary_checks enable row level security;
revoke all on table payroll_first_salary_checks from public, anon, authenticated;   -- append only, through the functions below

create table if not exists payroll_prior_pay_evidence (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id),
  company_id uuid not null references companies(id),
  period_start date not null,        -- the employment period (or converted terms) this evidence is about
  run_id uuid references payroll_export_runs(id),     -- the run Finance was reviewing when recording it
  evidence_ref text not null check (length(btrim(evidence_ref)) between 3 and 500),
  confirmed_by uuid not null references auth.users(id),
  confirmed_at timestamptz not null default now(),
  unique (employee_id, company_id, period_start)
);
alter table payroll_prior_pay_evidence enable row level security;
revoke all on table payroll_prior_pay_evidence from public, anon, authenticated;

-- The earlier employment period a payroll month belongs to, for someone rehired since. Only where the current start date is later than the month asked
-- about begins, so a month with no earlier employment (between leaving and returning) gives nothing. employment_periods keeps the corrected last day.
create or replace function _payroll_earlier_employment(p_employee uuid, p_month_start date, p_month_end date)
returns setof employment_periods language sql stable security definer set search_path = public, pg_temp as $$
  select p.* from employment_periods p join employees e on e.id = p.employee_id and e.company_id = p.company_id
   where p.employee_id = p_employee and e.hire_date > p_month_start and p.start_date <= p_month_end and p.end_date >= p_month_start
   order by p.period_no desc limit 1
$$;
revoke all on function _payroll_earlier_employment(uuid, date, date) from public, anon, authenticated, service_role;

-- A MONTH SHARED BY TWO EMPLOYMENTS (left and rehired inside it). One salary line cannot show which employment it pays, so Finance records how much of it
-- belongs to the earlier one. Append only; the latest entry counts, and only while the line totals and both periods are still what it was recorded against.
-- Nothing is calculated and no amount on the run changes. Without it, the person is unchecked and the month proves no payment for either employment.
create table if not exists payroll_salary_splits (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references payroll_export_runs(id),
  employee_id uuid not null references employees(id),
  earlier_from date not null,
  earlier_to date not null,
  new_from date not null,
  basic_total numeric(14,2) not null,
  allowance_total numeric(14,2) not null,
  earlier_basic numeric(14,2) not null check (earlier_basic >= 0 and earlier_basic <= basic_total),
  earlier_allowance numeric(14,2) not null check (earlier_allowance >= 0 and earlier_allowance <= allowance_total),
  note text not null check (length(btrim(note)) between 3 and 500),
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp()
);
create index if not exists payroll_salary_splits_lookup on payroll_salary_splits (run_id, employee_id);
alter table payroll_salary_splits enable row level security;
revoke all on table payroll_salary_splits from public, anon, authenticated;

-- Every employment this person has had with the company: each closed period, then the current one (its start as HR has it now, corrections included).
create or replace function _payroll_employments(p_employee uuid)
returns table(start_date date, end_date date, is_current boolean) language sql stable security definer set search_path = public, pg_temp as $$
  select p.start_date, p.end_date, false from employment_periods p join employees e on e.id = p.employee_id and e.company_id = p.company_id where p.employee_id = p_employee
  union all
  select e.hire_date, case when e.employment_status = 'terminated' then e.termination_date end, true from employees e where e.id = p_employee
$$;
revoke all on function _payroll_employments(uuid) from public, anon, authenticated, service_role;

-- Those that fall in a month, oldest first.
create or replace function _payroll_month_employments(p_employee uuid, p_month date)
returns table(n integer, total integer, start_date date, end_date date, is_current boolean) language sql stable security definer set search_path = public, pg_temp as $$
  select (row_number() over (order by x.start_date))::int, (count(*) over ())::int, x.start_date, x.end_date, x.is_current
    from _payroll_employments(p_employee) x
   where x.start_date < (p_month + interval '1 month')::date and coalesce(x.end_date, 'infinity'::date) >= p_month
$$;
revoke all on function _payroll_month_employments(uuid, date) from public, anon, authenticated, service_role;

-- A month in which one employment ended and the next began, read from the whole history, whichever employment is current today. "employments" is how
-- many fall in the month: more than two cannot be divided between an earlier and a later part.
drop function if exists _payroll_shared_month(uuid, date);
create function _payroll_shared_month(p_employee uuid, p_month date)
returns table(earlier_from date, earlier_to date, new_from date, new_to date, new_is_current boolean, employments integer)
language sql stable rows 1 security definer set search_path = public, pg_temp as $$
  select a.start_date, a.end_date, b.start_date, b.end_date, b.is_current, a.total
    from _payroll_month_employments(p_employee, p_month) a join _payroll_month_employments(p_employee, p_month) b on b.n = a.n + 1
   where a.n = 1
$$;
revoke all on function _payroll_shared_month(uuid, date) from public, anon, authenticated, service_role;

-- What is on a run for a person: the salary line and the hand-entered other allowance (claims carried onto the run are not salary).
create or replace function _payroll_salary_lines(p_run_id uuid, p_employee uuid)
returns table(basic numeric, allowance numeric, currency text) language sql stable rows 1 security definer set search_path = public, pg_temp as $$
  select sum(l.amount) filter (where l.component_code = 'basic_salary'),
         coalesce(sum(l.amount) filter (where l.component_code = 'other_allowance' and l.source_reference_id is null), 0),
         min(l.currency) filter (where l.component_code = 'basic_salary')
    from payroll_export_lines l where l.run_id = p_run_id and l.employee_id = p_employee
$$;
revoke all on function _payroll_salary_lines(uuid, uuid) from public, anon, authenticated, service_role;

-- The split that still describes this run, if Finance recorded one.
create or replace function _payroll_salary_split(p_run_id uuid, p_employee uuid)
returns setof payroll_salary_splits language sql stable rows 1 security definer set search_path = public, pg_temp as $$
  select z.* from (select * from payroll_salary_splits s where s.run_id = p_run_id and s.employee_id = p_employee order by s.recorded_at desc, s.id desc limit 1) z
    join payroll_export_runs r on r.id = z.run_id
    join lateral _payroll_shared_month(z.employee_id, make_date(r.period_year, r.period_month, 1)) p on true
    join lateral _payroll_salary_lines(z.run_id, z.employee_id) l on true
   where p.employments = 2 and p.earlier_from = z.earlier_from and p.earlier_to = z.earlier_to and p.new_from = z.new_from
     and l.basic = z.basic_total and l.allowance = z.allowance_total
$$;
revoke all on function _payroll_salary_split(uuid, uuid) from public, anon, authenticated, service_role;

-- Does a run's salary line show that the employment (or converted terms) beginning on p_since was paid? In a shared month only the recorded part counts.
create or replace function _payroll_line_pays(p_run_id uuid, p_employee uuid, p_since date)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when not exists (select 1 from payroll_export_runs r, lateral _payroll_shared_month(p_employee, make_date(r.period_year, r.period_month, 1)) p where r.id = p_run_id) then true
    else coalesce((select case when p_since >= s.new_from then s.basic_total > s.earlier_basic else s.earlier_basic > 0 end from _payroll_salary_split(p_run_id, p_employee) s), false)
  end
$$;
revoke all on function _payroll_line_pays(uuid, uuid, date) from public, anon, authenticated, service_role;

-- The people on this run for whom no earlier applicable payroll is established, with what is being paid and what the records say. One row per person,
-- except in a shared month: 'unsplit' until Finance records the split, then one row for each part that still needs a check ('earlier', 'current').
create or replace function _payroll_first_salaries(p_run_id uuid)
returns table(employee_id uuid, terms jsonb, terms_key text, entered_by uuid, period_start date, history_unclear boolean)
language sql stable security definer set search_path = public as $$
  with run as (select *, make_date(period_year, period_month, 1) as month from payroll_export_runs where id = p_run_id),
  paid as (
    select l.employee_id, sum(l.amount) filter (where l.component_code = 'basic_salary') as basic_line,
           coalesce(sum(l.amount) filter (where l.component_code = 'other_allowance' and l.source_reference_id is null), 0) as allowance_line,
           min(l.currency) filter (where l.component_code = 'basic_salary') as line_currency
      from payroll_export_lines l where l.run_id = p_run_id group by l.employee_id
    having count(*) filter (where l.component_code = 'basic_salary') > 0
  ), parts as (
    -- a month that holds one employment (or none): the line is that employment's
    select p.employee_id, null::text as part, o.start_date is not null as earlier, coalesce(o.start_date, e.hire_date) as emp_start, o.end_date as emp_end,
           o.end_date as emp_full_end, (r.month + interval '1 month - 1 day')::date as pay_as_at, o.start_date is null as is_current, p.basic_line, p.allowance_line, p.line_currency
      from paid p join employees e on e.id = p.employee_id join run r on r.company_id = e.company_id
      left join lateral (select * from _payroll_month_employments(p.employee_id, r.month) x where x.total = 1 and not x.is_current) o on true
     where not exists (select 1 from _payroll_shared_month(p.employee_id, r.month))
    union all
    -- a month shared by two employments, read from the history whichever employment is current today
    select p.employee_id, v.part, v.part = 'earlier', v.emp_start, v.emp_end, v.emp_full_end, v.pay_as_at, v.is_current, v.basic_line, v.allowance_line, p.line_currency
      from paid p join employees e on e.id = p.employee_id join run r on r.company_id = e.company_id
      join lateral _payroll_shared_month(p.employee_id, r.month) o on true
      left join lateral _payroll_salary_split(p_run_id, p.employee_id) s on true
      cross join lateral (select (r.month + interval '1 month - 1 day')::date as month_end) m
      cross join lateral (values
          ('unsplit', o.new_from, null::date, o.new_to, least(m.month_end, o.new_to), o.new_is_current, p.basic_line, p.allowance_line, s.id is null),
          ('earlier', o.earlier_from, o.earlier_to, o.earlier_to, o.earlier_to, false, s.earlier_basic, s.earlier_allowance, s.earlier_basic > 0),
          ('current', o.new_from, case when o.new_to <= m.month_end then o.new_to end, o.new_to, least(m.month_end, o.new_to), o.new_is_current,
           s.basic_total - s.earlier_basic, s.allowance_total - s.earlier_allowance, s.basic_total > s.earlier_basic))
        v(part, emp_start, emp_end, emp_full_end, pay_as_at, is_current, basic_line, allowance_line, applies)
     where v.applies
  ), started as (
    -- when this employment period, or the converted terms within it, began
    -- each employment keeps its own start, so its check and evidence stay apart from another's
    select q.*, e.company_id,
           greatest(q.emp_start, coalesce((select max(v.effective_date) from internship_cases v
             where v.employee_id = q.employee_id and v.kind = 'convert' and v.status = 'applied' and (q.emp_full_end is null or v.effective_date <= q.emp_full_end)),
             q.emp_start)) as period_start
      from parts q join employees e on e.id = q.employee_id
  )
  select s.employee_id, t.terms, md5(t.terms::text), c.created_by, s.period_start,
         not exists (select 1 from payroll_export_runs h where h.company_id = r.company_id and h.status = 'approved' and h.id <> r.id
                      and make_date(h.period_year, h.period_month, 1) <= date_trunc('month', s.period_start)::date)
    from started s
    join run r on true
    join lateral (select * from compensation_details c where c.employee_id = s.employee_id and c.effective_from <= s.pay_as_at
                   order by c.effective_from desc, c.created_at desc limit 1) c on true
    -- the contract that started within this employment by then; for the current employment otherwise the current one, for a closed one the latest by then
    left join lateral (select * from employment_contracts k where k.employee_id = s.employee_id
                        and (k.start_date between s.emp_start and s.pay_as_at or case when s.is_current then k.is_current else k.start_date <= s.pay_as_at end)
                        order by (k.start_date between s.emp_start and s.pay_as_at) desc, k.start_date desc, k.version_no desc limit 1) k on true
    cross join lateral (select jsonb_build_object('period', to_char(r.month, 'YYYY-MM'), 'pay_record', c.id, 'base_salary', c.base_salary, 'currency', c.currency,
             'allowances', coalesce(c.allowances, '{}'::jsonb), 'effective_from', c.effective_from,
             'contract_version', k.version_no, 'contract_start', k.start_date, 'contract_type', k.contract_type,
             'basic_line', s.basic_line, 'allowance_line', s.allowance_line, 'line_currency', s.line_currency)
           || case when s.part is null then '{}'::jsonb else jsonb_build_object('part', s.part, 'employment_from', s.emp_start, 'employment_to', s.emp_end) end as terms) t
   where (s.part is not distinct from 'unsplit' or not exists (select 1 from payroll_export_lines o join payroll_export_runs x on x.id = o.run_id
                      where o.employee_id = s.employee_id and o.component_code = 'basic_salary' and x.company_id = r.company_id and x.id <> r.id and x.status = 'approved'
                        and make_date(x.period_year, x.period_month, 1) >= date_trunc('month', s.period_start)::date
                        and make_date(x.period_year, x.period_month, 1) < r.month
                        and _payroll_line_pays(x.id, s.employee_id, s.period_start)))
     and (s.part is not distinct from 'unsplit'
          or not exists (select 1 from payroll_prior_pay_evidence w where w.employee_id = s.employee_id and w.company_id = r.company_id and w.period_start = s.period_start))
$$;
revoke all on function _payroll_first_salaries(uuid) from public, anon, authenticated;

create or replace function _payroll_first_salary_checked(p_employee uuid, p_key text) returns payroll_first_salary_checks
language sql stable security definer set search_path = public as $$
  select * from payroll_first_salary_checks where employee_id = p_employee and terms_key = p_key order by checked_at desc limit 1
$$;
revoke all on function _payroll_first_salary_checked(uuid, text) from public, anon, authenticated;

-- May this signed-in person check this new starter on this run? Finance of the company, and not the person paid, who entered the pay, or who prepared or sent the run.
create or replace function _payroll_first_salary_may_check(p_run_id uuid, p_employee uuid, p_entered_by uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select pay_session_active() and exists (select 1 from payroll_export_runs r join employees e on e.id = p_employee
    where r.id = p_run_id and has_role('finance', r.company_id) and e.user_id is distinct from auth.uid() and p_entered_by is distinct from auth.uid()
      and r.generated_by is distinct from auth.uid() and r.submitted_by is distinct from auth.uid())
$$;
revoke all on function _payroll_first_salary_may_check(uuid, uuid, uuid) from public, anon, authenticated;

-- Who took part in this run's first-salary work: recorded a salary split, checked a first salary or recorded that someone was paid before. By the
-- person, whatever roles they held then or hold now. Stops with the same switch as the rest of the check.
create or replace function _payroll_first_salary_participant(p_run_id uuid, p_user_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select hr_integrity_enabled('first_salary_check') and (
       exists (select 1 from payroll_salary_splits z where z.run_id = p_run_id and z.recorded_by = p_user_id)
    or exists (select 1 from payroll_first_salary_checks c where c.run_id = p_run_id and c.checked_by = p_user_id)
    or exists (select 1 from payroll_prior_pay_evidence w where w.run_id = p_run_id and w.confirmed_by = p_user_id)
    -- a check made on another run that is what settles a person on this one
    or (exists (select 1 from payroll_first_salary_checks c join payroll_export_lines l on l.run_id = p_run_id and l.employee_id = c.employee_id where c.checked_by = p_user_id)
        and exists (select 1 from _payroll_first_salaries(p_run_id) f, lateral _payroll_first_salary_checked(f.employee_id, f.terms_key) k where k.checked_by = p_user_id)))
$$;
revoke all on function _payroll_first_salary_participant(uuid, uuid) from public, anon, authenticated, service_role;

-- Row 96's text with one rule added, marked ADDED (row 115): a participant does not give the final approval. Everything that says who may decide
-- (the approval controls, the queue and next-person names, the routing and both guards) reads this one function.
create or replace function public.payroll_run_actor_block(p_run_id uuid, p_stage text, p_user_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when r.generated_by = p_user_id then 'you prepared this payroll run'
    when r.submitted_by = p_user_id then 'you submitted this payroll run'
    when p_stage = 'executive' and (r.finance_checked_by = p_user_id
           or exists (select 1 from public.approvals a join public.approval_workflow_steps s on s.workflow_id = a.workflow_id and s.step_order = a.step_order
                       where a.entity_type = 'payroll_export_run' and a.entity_id = r.id and a.decision = 'approved' and s.approver_type = 'role:finance' and a.approver_id = p_user_id))
      then 'you gave the Finance check on this payroll run'
    when p_stage = 'executive' and public._payroll_first_salary_participant(r.id, p_user_id)   -- ADDED (row 115)
      then 'you recorded or checked first salary information on this run, so another CEO or CTO decides it'
    when public.payroll_run_personal_change(r.id, p_user_id) then 'this payroll run contains a change to your own pay'
    else null end
  from public.payroll_export_runs r where r.id = p_run_id;
$$;

-- A final step already waiting with somebody who has just taken part moves to the next person who may decide it, so the queue and reminders name
-- somebody who can. With nobody eligible it stays where it is: the run page and reminders say who can arrange cover.
create or replace function _payroll_move_final_step(p_run_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update approvals a set approver_id = n.user_id
    from approval_workflow_steps s, (select e.user_id from payroll_run_eligible(p_run_id, 'executive') e limit 1) n
   where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'pending'
     and s.workflow_id = a.workflow_id and s.step_order = a.step_order and s.approver_type = 'role:ceo'
     and _payroll_first_salary_participant(p_run_id, a.approver_id)
$$;
revoke all on function _payroll_move_final_step(uuid) from public, anon, authenticated, service_role;

create or replace function payroll_first_salary_list(p_run_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_company uuid;
begin
  select company_id into v_company from payroll_export_runs where id = p_run_id;
  if v_company is null or not pay_session_active() or not (has_role('finance', v_company) or has_role('hr_admin', v_company) or payroll_is_founder(v_company)) then
    raise exception 'This payroll run was not found, or it is not yours to see.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(x.item order by x.name, x.employee_id, x.ord) from (
    with f as (select * from _payroll_first_salaries(p_run_id)),
    -- shared months on this run, with the split as recorded (if it still describes the run)
    sh as (
      select q.employee_id, o.earlier_from, o.earlier_to, o.new_from, o.new_to, o.new_is_current, o.employments, l.basic, l.allowance, l.currency,
             s.earlier_basic, s.earlier_allowance, s.note, s.recorded_by, s.recorded_at,
             s.id is null and exists (select 1 from payroll_salary_splits z where z.run_id = p_run_id and z.employee_id = q.employee_id) as outdated,
             md5(concat_ws('|', p_run_id, q.employee_id, l.basic, l.allowance, o.earlier_from, o.earlier_to, o.new_from, o.employments,
                           (select z.id from payroll_salary_splits z where z.run_id = p_run_id and z.employee_id = q.employee_id order by z.recorded_at desc, z.id desc limit 1))) as split_key,
             o.employments = 2 and (select r.sent_at is null from payroll_export_runs r where r.id = p_run_id)
               and _payroll_first_salary_may_check(p_run_id, q.employee_id, null)
               and not exists (select 1 from f where f.employee_id = q.employee_id and f.entered_by = auth.uid()) as can_record
        from (select distinct l.employee_id from payroll_export_lines l where l.run_id = p_run_id and l.component_code = 'basic_salary') q
        join payroll_export_runs r on r.id = p_run_id
        join lateral _payroll_shared_month(q.employee_id, make_date(r.period_year, r.period_month, 1)) o on true
        join lateral _payroll_salary_lines(p_run_id, q.employee_id) l on true
        left join lateral _payroll_salary_split(p_run_id, q.employee_id) s on true
    )
    select ids.employee_id, btrim(e.first_name || ' ' || e.last_name) as name, case f.terms ->> 'part' when 'earlier' then 1 else 2 end as ord,
      jsonb_build_object(
        'employee_id', ids.employee_id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'terms', f.terms, 'terms_key', f.terms_key,
        'entered_by', hr_person_name(f.entered_by), 'checked_by', hr_person_name(k.checked_by), 'checked_at', k.checked_at,
        'evidence_ref', k.evidence_ref, 'proration_reason', k.proration_reason,
        'stale', f.employee_id is not null and k.id is null and exists (select 1 from payroll_first_salary_checks o where o.run_id = p_run_id and o.employee_id = f.employee_id
                                                                        and (o.terms ->> 'part') is not distinct from (f.terms ->> 'part')),
        'period_start', f.period_start, 'history_unclear', f.history_unclear,
        'run_sent', (select r.sent_at is not null from payroll_export_runs r where r.id = p_run_id),
        'can_check', f.employee_id is not null and k.id is null and (f.terms ->> 'part') is distinct from 'unsplit' and _payroll_first_salary_may_check(p_run_id, f.employee_id, f.entered_by),
        'split', case when sh.employee_id is null then null else jsonb_build_object(
            'key', sh.split_key, 'basic_total', sh.basic, 'allowance_total', sh.allowance, 'currency', sh.currency, 'earlier_from', sh.earlier_from, 'earlier_to', sh.earlier_to,
            'new_from', sh.new_from, 'new_to', sh.new_to, 'new_is_current', sh.new_is_current, 'employments', sh.employments, 'recorded', sh.recorded_at is not null, 'earlier_basic', sh.earlier_basic, 'earlier_allowance', sh.earlier_allowance, 'note', sh.note,
            'recorded_by', hr_person_name(sh.recorded_by), 'outdated', sh.outdated, 'can_record', sh.can_record) end) as item
      -- a shared month whose split leaves nothing to check is still listed, so it can be seen and corrected
      from (select f.employee_id, f.terms_key from f union all select sh.employee_id, null from sh where not exists (select 1 from f where f.employee_id = sh.employee_id)) ids
      join employees e on e.id = ids.employee_id
      left join f on f.employee_id = ids.employee_id and f.terms_key = ids.terms_key
      left join sh on sh.employee_id = ids.employee_id
      left join lateral (select * from _payroll_first_salary_checked(f.employee_id, f.terms_key)) k on true) x), '[]'::jsonb);
end $$;

-- Finance records how much of a shared month's salary line belongs to the earlier employment. It changes no amount. The same people who may check may
-- record it, and whoever records one does not also give the run's final approval (payroll_run_actor_block, below).
create or replace function payroll_first_salary_split(p_run_id uuid, p_employee_id uuid, p_split_key text, p_earlier_basic numeric, p_earlier_allowance numeric, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare r payroll_export_runs%rowtype; v_item jsonb; v_split jsonb;
begin
  select * into r from payroll_export_runs where id = p_run_id for update;
  if r.id is null or not pay_session_active() or not has_role('finance', r.company_id) then raise exception 'Only Finance of the company records this.' using errcode = '42501'; end if;
  if r.status::text not in ('draft', 'submitted', 'pending_approval', 'approved') or r.sent_at is not null then raise exception 'This run is already closed.' using errcode = '55000'; end if;
  select x into v_item from jsonb_array_elements(payroll_first_salary_list(p_run_id)) x where x ->> 'employee_id' = p_employee_id::text and x -> 'split' <> 'null'::jsonb limit 1;
  v_split := v_item -> 'split';
  if v_split is null then raise exception 'This person has no month shared between two employments on this run. Reload the page.' using errcode = '55000'; end if;
  if (v_split ->> 'employments')::int > 2 then
    raise exception 'More than two employments fall in this month, so the line cannot be divided here. Record "no salary line" for this person on this run with the reason, and pay it outside this run. Nothing was saved.' using errcode = '23514';
  end if;
  if not (v_split ->> 'can_record')::boolean or exists (select 1 from _payroll_first_salaries(p_run_id) f where f.employee_id = p_employee_id and f.entered_by = auth.uid()) then
    raise exception 'Another Finance person records this: not the person paid, who entered the pay, or who prepared or sent the run.' using errcode = '42501';
  end if;
  if (v_split ->> 'recorded')::boolean and (v_split ->> 'earlier_basic')::numeric = p_earlier_basic and (v_split ->> 'earlier_allowance')::numeric = coalesce(p_earlier_allowance, 0) then return; end if;
  if (v_split ->> 'key') is distinct from p_split_key then raise exception 'The salary line or the employment dates changed after you opened it. Reload and check again. Nothing was saved.' using errcode = 'P0001', hint = 'first_salary_changed'; end if;
  if p_earlier_basic is null or p_earlier_basic = 'NaN'::numeric or p_earlier_basic < 0 or p_earlier_basic > (v_split ->> 'basic_total')::numeric or p_earlier_basic <> round(p_earlier_basic, 2)
     or coalesce(p_earlier_allowance, 0) < 0 or coalesce(p_earlier_allowance, 0) > (v_split ->> 'allowance_total')::numeric then
    raise exception 'The part for the earlier employment cannot be less than nothing or more than what is on the run. Nothing was saved.' using errcode = '23514';
  end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say what shows how the month divides.' using errcode = '23514'; end if;
  insert into payroll_salary_splits (run_id, employee_id, earlier_from, earlier_to, new_from, basic_total, allowance_total, earlier_basic, earlier_allowance, note, recorded_by)
  values (p_run_id, p_employee_id, (v_split ->> 'earlier_from')::date, (v_split ->> 'earlier_to')::date, (v_split ->> 'new_from')::date,
          (v_split ->> 'basic_total')::numeric, (v_split ->> 'allowance_total')::numeric, p_earlier_basic, coalesce(p_earlier_allowance, 0), btrim(p_note), auth.uid());
  perform _payroll_move_final_step(p_run_id);
end $$;

-- Finance states what the approved terms say. The figures must equal the pay record; a basic line other than the full contractual amount needs its proration reason.
create or replace function payroll_first_salary_check(p_run_id uuid, p_employee_id uuid, p_terms_key text, p_base_salary numeric, p_currency text,
                                                      p_effective_from date, p_evidence_ref text, p_proration_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r payroll_export_runs%rowtype; f record;
begin
  select * into r from payroll_export_runs where id = p_run_id for update;
  if r.id is null or not pay_session_active() or not has_role('finance', r.company_id) then raise exception 'Only Finance of the company checks a first salary.' using errcode = '42501'; end if;
  if r.status::text not in ('draft', 'submitted', 'pending_approval', 'approved') or r.sent_at is not null then raise exception 'This run is already closed, so its checks cannot change.' using errcode = '55000'; end if;
  select * into f from _payroll_first_salaries(p_run_id) x where x.employee_id = p_employee_id order by (x.terms_key is not distinct from p_terms_key) desc limit 1;
  if f.employee_id is null then raise exception 'This person has no first salary waiting on this run. Reload the page.' using errcode = '55000'; end if;
  if f.terms ->> 'part' = 'unsplit' then
    raise exception 'This month covers two employments. Record first how much of it is for the earlier one. Nothing was saved.' using errcode = '23514', hint = 'first_salary_split_needed';
  end if;
  if not _payroll_first_salary_may_check(p_run_id, p_employee_id, f.entered_by) then
    raise exception 'Another Finance person checks this: not the person paid, who entered the pay, or who prepared or sent the run.' using errcode = '42501';
  end if;
  if f.terms_key is distinct from p_terms_key then raise exception 'The pay record or the run changed after you opened it. Reload and check again. Nothing was saved.' using errcode = 'P0001', hint = 'first_salary_changed'; end if;
  if (select checked_at from _payroll_first_salary_checked(p_employee_id, f.terms_key)) is not null then return; end if;
  if p_base_salary is distinct from (f.terms ->> 'base_salary')::numeric or upper(btrim(coalesce(p_currency, ''))) is distinct from upper(f.terms ->> 'currency')
     or p_effective_from is distinct from (f.terms ->> 'effective_from')::date then
    raise exception 'What you read in the approved terms does not match the pay record (amount, currency or effective date). Nothing was saved. HR corrects the record, or the terms are clarified.' using errcode = '23514', hint = 'first_salary_mismatch';
  end if;
  if upper(f.terms ->> 'line_currency') is distinct from upper(f.terms ->> 'currency') then raise exception 'The salary line is in a different currency from the pay record. Nothing was saved.' using errcode = '23514'; end if;
  if (f.terms ->> 'basic_line')::numeric is distinct from (f.terms ->> 'base_salary')::numeric and length(btrim(coalesce(p_proration_reason, ''))) < 3 then
    raise exception 'The salary line is not the full monthly amount. Say how it was prorated.' using errcode = '23514', hint = 'first_salary_proration';
  end if;
  if length(btrim(coalesce(p_evidence_ref, ''))) < 3 then raise exception 'Say which approved terms you compared it with.' using errcode = '23514'; end if;
  insert into payroll_first_salary_checks (run_id, employee_id, terms_key, terms, proration_reason, evidence_ref, checked_by)
  values (p_run_id, p_employee_id, f.terms_key, f.terms, nullif(btrim(coalesce(p_proration_reason, '')), ''), btrim(p_evidence_ref), auth.uid());
  perform _payroll_move_final_step(p_run_id);
end $$;

-- Where the recorded history cannot tell: Finance records the evidence that this person was already paid for this employment period. It says nothing about
-- amounts and is not a salary check. It names what was on screen (the employment period and the terms), so a form opened before a rehire, conversion or
-- change of terms cannot attach its evidence to the new ones. The earlier three-argument form named neither and is removed.
drop function if exists payroll_prior_pay_confirm(uuid, uuid, text);
create or replace function payroll_prior_pay_confirm(p_run_id uuid, p_employee_id uuid, p_terms_key text, p_period_start date, p_evidence_ref text)
returns void language plpgsql security definer set search_path = public as $$
declare r payroll_export_runs%rowtype; f record;
begin
  select * into r from payroll_export_runs where id = p_run_id for update;
  if r.id is null or not pay_session_active() or not has_role('finance', r.company_id) then raise exception 'Only Finance of the company records this.' using errcode = '42501'; end if;
  if r.status::text not in ('draft', 'submitted', 'pending_approval', 'approved') or r.sent_at is not null then raise exception 'This run is already closed.' using errcode = '55000'; end if;
  select * into f from _payroll_first_salaries(p_run_id) x where x.employee_id = p_employee_id order by (x.terms_key is not distinct from p_terms_key) desc limit 1;
  if f.terms ->> 'part' = 'unsplit' then
    raise exception 'This month covers two employments. Record first how much of it is for the earlier one. Nothing was saved.' using errcode = '23514', hint = 'first_salary_split_needed';
  end if;
  if f.employee_id is null or (f.terms_key is distinct from p_terms_key and f.period_start is distinct from p_period_start) then
    -- the same record sent again is harmless; anything else means the page is out of date
    if exists (select 1 from payroll_prior_pay_evidence w where w.employee_id = p_employee_id and w.company_id = r.company_id and w.period_start = p_period_start) then return; end if;
    raise exception 'This person, their employment period or their terms changed after you opened it. Reload and check again. Nothing was saved.' using errcode = 'P0001', hint = 'first_salary_changed';
  end if;
  if f.terms_key is distinct from p_terms_key or f.period_start is distinct from p_period_start then
    raise exception 'This person, their employment period or their terms changed after you opened it. Reload and check again. Nothing was saved.' using errcode = 'P0001', hint = 'first_salary_changed';
  end if;
  if not f.history_unclear then raise exception 'The payroll history covers this period and shows no earlier salary, so the terms have to be checked.' using errcode = '23514', hint = 'first_salary_history_clear'; end if;
  if not _payroll_first_salary_may_check(p_run_id, p_employee_id, f.entered_by) then
    raise exception 'Another Finance person records this: not the person paid, who entered the pay, or who prepared or sent the run.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_evidence_ref, ''))) < 3 then raise exception 'Say what shows they were paid before.' using errcode = '23514'; end if;
  insert into payroll_prior_pay_evidence (employee_id, company_id, period_start, run_id, evidence_ref, confirmed_by)
  values (p_employee_id, r.company_id, f.period_start, p_run_id, btrim(p_evidence_ref), auth.uid()) on conflict (employee_id, company_id, period_start) do nothing;
  perform _payroll_move_final_step(p_run_id);
end $$;

create or replace function _payroll_first_salary_open(p_run_id uuid) returns integer
language sql stable security definer set search_path = public as $$
  select case when not hr_integrity_enabled('first_salary_check') then 0 else
    (select count(*)::int from _payroll_first_salaries(p_run_id) f where (select checked_at from _payroll_first_salary_checked(f.employee_id, f.terms_key)) is null) end
$$;
revoke all on function _payroll_first_salary_open(uuid) from public, anon, authenticated;

-- The gate on every approval step of a run, whichever screen or call records the decision.
create or replace function payroll_first_salary_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if new.entity_type <> 'payroll_export_run' or new.decision is distinct from 'approved' or old.decision is not distinct from new.decision
     or not hr_integrity_enabled('first_salary_check') then
    return new;
  end if;
  v_n := _payroll_first_salary_open(new.entity_id);
  if v_n > 0 then
    raise exception 'Finance has not yet checked the first salary of % against the approved terms (or the terms changed since). Nothing was approved.',
      case when v_n = 1 then '1 person' else v_n || ' people' end using errcode = '23514', hint = 'first_salary_unchecked';
  end if;
  -- a founder who made one of these checks, or recorded on this run that someone was paid before (covering Finance), cannot also give the final decision
  if auth.uid() is not null and (exists (select 1 from payroll_export_runs r, lateral _payroll_first_salaries(r.id) f, lateral _payroll_first_salary_checked(f.employee_id, f.terms_key) k
                                          where r.id = new.entity_id and k.checked_by = auth.uid() and payroll_is_founder(r.company_id))
      or exists (select 1 from payroll_prior_pay_evidence w join payroll_export_runs r on r.id = w.run_id
                  where w.run_id = new.entity_id and w.confirmed_by = auth.uid() and payroll_is_founder(r.company_id))
      or exists (select 1 from payroll_salary_splits z join payroll_export_runs r on r.id = z.run_id
                  where z.run_id = new.entity_id and z.recorded_by = auth.uid() and payroll_is_founder(r.company_id))) then
    raise exception 'You checked a first salary on this run, so another CEO or CTO decides it. Nothing was approved.' using errcode = '42501', hint = 'first_salary_checker';
  end if;
  return new;
end $$;
drop trigger if exists approvals_payroll_first_salary_guard on approvals;
create trigger approvals_payroll_first_salary_guard before update of decision on approvals for each row execute function payroll_first_salary_guard();

-- Before the next effective action on a run, including one approved before this update: marking it sent, and taking its file while it is unsent.
create or replace function payroll_first_salary_run_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare v_run uuid; v_n integer;
begin
  if tg_table_name = 'payroll_export_runs' then
    if not ((new.status::text = 'approved' and old.status is distinct from new.status) or (new.sent_at is not null and old.sent_at is null)) then return new; end if;
    v_run := new.id;
  else
    if exists (select 1 from payroll_export_runs r where r.id = new.run_id and r.sent_at is not null) then return new; end if;
    v_run := new.run_id;
  end if;
  v_n := _payroll_first_salary_open(v_run);
  if v_n > 0 then
    raise exception 'This run is on hold: Finance has not checked the first salary of % against the approved terms. Finance records it on the Payroll page. Nothing was changed.',
      case when v_n = 1 then '1 person' else v_n || ' people' end using errcode = '23514', hint = 'first_salary_unchecked';
  end if;
  return new;
end $$;
revoke all on function payroll_first_salary_run_guard() from public, anon, authenticated;
drop trigger if exists payroll_first_salary_send_guard on payroll_export_runs;
create trigger payroll_first_salary_send_guard before update of status, sent_at on payroll_export_runs for each row execute function payroll_first_salary_run_guard();
drop trigger if exists payroll_first_salary_file_guard on payroll_run_exports;
create trigger payroll_first_salary_file_guard before insert on payroll_run_exports for each row execute function payroll_first_salary_run_guard();

revoke all on function payroll_first_salary_list(uuid) from public, anon;
revoke all on function payroll_prior_pay_confirm(uuid, uuid, text, date, text) from public, anon;
grant execute on function payroll_prior_pay_confirm(uuid, uuid, text, date, text) to authenticated;
revoke all on function payroll_first_salary_split(uuid, uuid, text, numeric, numeric, text) from public, anon;
grant execute on function payroll_first_salary_split(uuid, uuid, text, numeric, numeric, text) to authenticated;
revoke all on function payroll_first_salary_check(uuid, uuid, text, numeric, text, date, text, text) from public, anon;
grant execute on function payroll_first_salary_list(uuid), payroll_first_salary_check(uuid, uuid, text, numeric, text, date, text, text) to authenticated;
revoke all on function payroll_first_salary_guard() from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------ a rehire does not hide earlier salary
-- Row 110's text with one addition, marked ADDED (row 115).
create or replace function public.payroll_run_inclusion_facts(p_run_id uuid)
returns setof public.payroll_run_inclusions language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_run payroll_export_runs%rowtype;
  v_start date;
  v_end date;
  e record;
  c_end compensation_details%rowtype;
  c_start compensation_details%rowtype;
  c_cur compensation_details%rowtype;
  v_reasons text[];
  v_notes text[];
  v_outcome text;
  v_basis jsonb;
  v_other numeric;
  v_old payroll_run_inclusions%rowtype;
  v_row payroll_run_inclusions%rowtype;
  v_exits boolean := to_regclass('public.employment_exits') is not null;
  v_exit_day date;
  v_change_day date;
  v_hand boolean;
  v_pay jsonb;
  v_pay_start jsonb;
  v_excl constant text[] := array['record_removed', 'left_before_period', 'not_yet_joined', 'no_pay_record', 'no_pay_record_for_period', 'unpaid_internship'];
  v_intern jsonb;   -- ADDED (row 110)
  v_prior employment_periods%rowtype;
begin
  select * into v_run from payroll_export_runs where id = p_run_id;
  if not found then
    return;
  end if;
  v_start := make_date(v_run.period_year, v_run.period_month, 1);
  v_end := (v_start + interval '1 month - 1 day')::date;

  for e in select * from employees where company_id = v_run.company_id order by id loop
    v_reasons := '{}'; v_notes := '{}'; c_end := null; c_start := null; c_cur := null; v_other := null; v_exit_day := null; v_change_day := null; v_hand := false; v_old := null; v_prior := null;
    select * into c_end from compensation_details where employee_id = e.id and effective_from <= v_end order by effective_from desc, created_at desc limit 1;
    select * into c_start from compensation_details where employee_id = e.id and effective_from <= v_start order by effective_from desc, created_at desc limit 1;
    select * into c_cur from compensation_details where employee_id = e.id and is_current order by effective_from desc, created_at desc limit 1;

    -- Exclusions: facts that mean no salary line belongs on this run at all.
    if e.deleted_at is not null then v_reasons := array_append(v_reasons, 'record_removed'); end if;
    if e.employment_status = 'terminated' and e.termination_date is not null and e.termination_date < v_start then v_reasons := array_append(v_reasons, 'left_before_period'); end if;
    if e.hire_date > v_end then v_reasons := array_append(v_reasons, 'not_yet_joined'); end if;
    if not exists (select 1 from compensation_details where employee_id = e.id) then
      v_reasons := array_append(v_reasons, 'no_pay_record');
    elsif c_end.id is null then
      v_reasons := array_append(v_reasons, 'no_pay_record_for_period');
    end if;

    -- Review cases: an amount would need a rule that is not defined (proration, pay while On leave or Suspended, ...). Nothing is computed.
    if e.hire_date > v_start and e.hire_date <= v_end then v_reasons := array_append(v_reasons, 'joined_during_period'); end if;
    if e.employment_status = 'terminated' then
      if e.termination_date is null then v_reasons := array_append(v_reasons, 'termination_date_missing');
      elsif e.termination_date between v_start and v_end then v_reasons := array_append(v_reasons, 'left_during_period');
      elsif e.termination_date > v_end then v_reasons := array_append(v_reasons, 'left_after_period');
      end if;
    elsif e.employment_status = 'on_leave' then v_reasons := array_append(v_reasons, 'on_leave');
    elsif e.employment_status = 'suspended' then v_reasons := array_append(v_reasons, 'suspended');
    end if;
    -- ROUND 2: an exit recorded for a last day up to the period end that has not taken effect yet (the person still reads as employed).
    if v_exits and e.employment_status <> 'terminated' then
      execute 'select min(x.last_day) from public.employment_exits x where x.employee_id = $1 and x.status = ''scheduled'' and x.closed_by_rehire_at is null and x.last_day <= $2'
        into v_exit_day using e.id, v_end;
      if v_exit_day is not null then
        v_reasons := array_append(v_reasons, case when v_exit_day < v_start then 'exit_scheduled_before_period' else 'exit_scheduled_during_period' end);
      end if;
    end if;
    if c_end.id is not null then
      if c_start.id is distinct from c_end.id then v_reasons := array_append(v_reasons, 'pay_changed_during_period'); end if;
      if c_cur.id is not null and c_cur.effective_from <= v_end and c_cur.id <> c_end.id then v_reasons := array_append(v_reasons, 'pay_history_unclear'); end if;
      if c_end.base_salary is null or c_end.base_salary <= 0 then v_reasons := array_append(v_reasons, 'basic_pay_not_positive'); end if;
      if c_end.allowances->>'other' is not null then v_other := (c_end.allowances->>'other')::numeric; end if;
    end if;
    -- ROUND 2: a pay change dated up to the period end that is recorded and not in force yet (scheduled, or held for HR review).
    select min(c.effective_date) into v_change_day from employee_career_events c
     where c.employee_id = e.id and c.new_base_salary is not null and c.applied_at is null and c.dismissed_at is null and c.effective_date <= v_end;
    if v_change_day is not null then v_reasons := array_append(v_reasons, 'pay_change_scheduled_not_applied'); end if;
    -- ADDED (row 110): internship cases
    v_intern := public._ic_payroll_facts(e.id, v_start, v_end);
    if v_intern is not null then
      if not (v_intern->>'paid')::boolean and v_intern->>'converted_on' is null then
        v_reasons := array_append(array_remove(array_remove(array_remove(v_reasons, 'no_pay_record'), 'no_pay_record_for_period'), 'joined_during_period'), 'unpaid_internship');
      else
        if (v_intern->>'converted_on')::date > v_start and (v_intern->>'converted_on')::date <= v_end then
          v_reasons := array_append(v_reasons, case when (v_intern->>'paid')::boolean then 'converted_during_period' else 'converted_from_unpaid_internship' end);
        end if;
        if (v_intern->>'paid')::boolean and c_end.id is null then v_reasons := array_append(v_reasons, 'stipend_not_set'); end if;
        if v_intern ? 'ends_in_period' then v_reasons := array_append(v_reasons, 'internship_ends_during_period'); end if;
        if v_intern ? 'expired_undecided' then v_reasons := array_append(v_reasons, 'internship_expired'); end if;
        if v_intern ? 'unpaid_leave' then v_reasons := array_append(v_reasons, 'unpaid_leave_for_stipend'); end if;
        if v_intern ? 'stipend_awaiting_finance' then v_reasons := array_append(v_reasons, 'stipend_awaiting_finance'); end if;
      end if;
    end if;
    -- ADDED (row 115): rehired since. A month worked in the EARLIER employment is not "not yet joined": it goes to the Finance review with that
    -- period's dates and the pay record in force for the month. Reasons that describe the new employment do not apply to it. Nothing is computed.
    select * into v_prior from public._payroll_earlier_employment(e.id, v_start, v_end);
    if v_prior.id is not null and not (v_reasons && array['record_removed', 'no_pay_record', 'no_pay_record_for_period', 'unpaid_internship']) then
      if v_prior.rehire_start_date > v_end then
        v_reasons := array_remove(array_remove(array_remove(array_remove(array_remove(array_remove(v_reasons, 'not_yet_joined'), 'left_after_period'),
          'termination_date_missing'), 'joined_during_period'), 'on_leave'), 'suspended');
      end if;
      v_reasons := array_append(v_reasons, 'earlier_employment_before_rehire');
    end if;
    if e.user_id is null then v_notes := array_append(v_notes, 'no_linked_account'); end if;

    -- ROUND 2: a hand-entered pay line that is older than a change of the pay record (only where nothing else makes this a review case).
    select * into v_old from payroll_run_inclusions i where i.run_id = p_run_id and i.employee_id = e.id;
    if cardinality(v_reasons) = 0 and v_old.run_id is not null
       and exists (select 1 from payroll_export_lines m where m.run_id = p_run_id and m.employee_id = e.id and m.is_manual and m.component_code in ('basic_salary', 'other_allowance'))
       and ('hand_entered_pay_before_pay_change' = any(v_old.reason_codes)
            or (v_old.outcome = 'included' and (v_old.salary_amount, v_old.allowance_other, v_old.currency) is distinct from (c_end.base_salary::numeric(14,2), v_other::numeric(14,2), c_end.currency))) then
      v_hand := true;
      v_reasons := array['hand_entered_pay_before_pay_change'];
    end if;

    v_outcome := case when v_reasons && v_excl then 'excluded' when cardinality(v_reasons) > 0 then 'needs_review' else 'included' end;
    if v_outcome = 'included' then v_reasons := array['in_force_whole_period']; end if;

    v_pay := case when c_end.id is null then null else jsonb_build_object('effective_from', c_end.effective_from, 'basic_salary', c_end.base_salary, 'other_allowance', v_other, 'currency', c_end.currency) end;
    v_pay_start := case when c_start.id is null or c_start.id is not distinct from c_end.id then null else
        jsonb_build_object('effective_from', c_start.effective_from, 'basic_salary', c_start.base_salary,
                           'other_allowance', case when c_start.allowances->>'other' is not null then (c_start.allowances->>'other')::numeric end, 'currency', c_start.currency) end;
    v_basis := jsonb_strip_nulls(jsonb_build_object(
      'period_start', v_start, 'period_end', v_end,
      'employment_status', e.employment_status, 'hire_date', e.hire_date, 'termination_date', e.termination_date,
      'pay', v_pay,
      'pay_at_period_start', v_pay_start,
      'current_pay_effective_from', case when 'pay_history_unclear' = any(v_reasons) then c_cur.effective_from end,
      'scheduled_last_day', v_exit_day,
      'scheduled_pay_change_from', v_change_day,
      'internship', v_intern,
      'earlier_period_start', v_prior.start_date,
      'earlier_last_day', v_prior.end_date,
      'rehired_from', v_prior.rehire_start_date,
      'also_in_period', (select string_agg(x.start_date::text || ' to ' || x.end_date::text, ', ' order by x.start_date)   -- ADDED (row 115)
          from public.employment_periods x where x.employee_id = e.id and x.company_id = e.company_id and v_prior.id is not null and x.id <> v_prior.id
           and x.start_date <= v_end and x.end_date >= v_start),
      'earlier_settlement_approved', case when v_prior.id is not null and exists (select 1 from public.final_settlement_statements z
          where z.employee_id = e.id and z.status = 'approved' and z.period_end = v_prior.end_date) then true end,
      'pay_when_entered_by_hand', case when v_hand then coalesce(v_old.basis->'pay_when_entered_by_hand',
        jsonb_build_object('basic_salary', v_old.salary_amount, 'other_allowance', v_old.allowance_other, 'currency', v_old.currency)) end));

    if v_prior.id is not null and v_prior.rehire_start_date > v_end then
      v_basis := (v_basis - 'employment_status' - 'hire_date' - 'termination_date') || jsonb_build_object('hire_date', v_prior.start_date, 'termination_date', v_prior.end_date);
    end if;
    v_row := null;
    v_row.run_id := p_run_id;
    v_row.employee_id := e.id;
    v_row.employee_number := e.employee_number;
    v_row.employee_name := btrim(e.first_name || ' ' || e.last_name);
    v_row.outcome := v_outcome;
    v_row.reason_codes := v_reasons;
    v_row.notes := v_notes;
    v_row.basis := v_basis;
    v_row.compensation_id := c_end.id;
    v_row.salary_amount := c_end.base_salary;
    v_row.allowance_other := v_other;
    v_row.currency := c_end.currency;
    v_row.period_facts := jsonb_strip_nulls(jsonb_build_object(
      'record_removed', case when e.deleted_at is not null then true end,
      'hire_date', e.hire_date,
      'left_on', case when e.employment_status = 'terminated' and (e.termination_date is null or e.termination_date <= v_end) then coalesce(e.termination_date::text, 'date missing') end,
      'scheduled_last_day', v_exit_day,
      'scheduled_pay_change_from', v_change_day,
      'pay', v_pay,
      'pay_at_period_start', v_pay_start,
      'pay_history_unclear', case when 'pay_history_unclear' = any(v_reasons) then true end,
      'hand_entered_pay_before_pay_change', case when v_hand then true end,
      'internship', v_intern,
      'earlier_employment', case when v_prior.id is not null then (select string_agg(x.start_date::text || ' to ' || x.end_date::text, ', ' order by x.start_date)
          from public.employment_periods x where x.employee_id = e.id and x.company_id = e.company_id and x.start_date <= v_end and x.end_date >= v_start) end));
    return next v_row;
  end loop;
  return;
end;
$$;

-- ------------------------------------------------------------------------------------------------ release only statements that are ready
-- Whose statement may not be released yet: an unsent run with a first salary Finance has not checked for this version (the same reading that holds approval).
-- A run already marked sent is history and is not re-judged. Stops with the same switch as the rest of the check.
create or replace function public._payroll_statement_held(p_run_id uuid)
returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select distinct f.employee_id from public.payroll_export_runs r, lateral public._payroll_first_salaries(r.id) f
   where r.id = p_run_id and r.sent_at is null and public.hr_integrity_enabled('first_salary_check')
     and (select checked_at from public._payroll_first_salary_checked(f.employee_id, f.terms_key)) is null
$$;
revoke all on function public._payroll_statement_held(uuid) from public, anon, authenticated, service_role;

-- Row 111's two functions with the hold added: the screen and the release, whichever form or call is used.
create or replace function public.payroll_statement_state(p_run_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.payroll_export_runs%rowtype;
begin
  select * into r from public.payroll_export_runs where id = p_run_id;
  if r.id is null or not public._rpt_may_release(r.company_id) then raise exception 'Only Finance of this company, or a global CEO or CTO, releases payroll statements.' using errcode = '42501'; end if;
  return jsonb_build_object('run_status', r.status, 'version', public.payroll_run_version(r.id), 'people', coalesce((
    select jsonb_agg(jsonb_build_object('employee_id', e.id, 'name', e.first_name || ' ' || e.last_name, 'number', e.employee_number, 'own', e.user_id is not distinct from auth.uid(),
        'state', case when s.id is null then 'not_released' when s.content_hash = md5(public._rpt_statement_lines(r.id, e.id)::text) then 'released' else 'changed' end,
        'held', e.id in (select public._payroll_statement_held(r.id)),
        'released_at', s.released_at, 'released_by', public.fss_person(s.released_by), 'revision', s.revision) order by e.first_name, e.last_name, e.id)
      from (select distinct employee_id from public.payroll_export_lines where run_id = r.id) x
      join public.employees e on e.id = x.employee_id
      left join lateral (select * from public.payroll_statement_releases y where y.run_id = r.id and y.employee_id = e.id order by y.revision desc limit 1) s on true), '[]'::jsonb));
end;
$$;
create or replace function public.payroll_release_statements(p_run_id uuid, p_expected_version text, p_employee_ids uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.payroll_export_runs%rowtype;
  p record;
  v_lines jsonb;
  v_hash text;
  s public.payroll_statement_releases%rowtype;
  v_done int := 0;
  v_already int := 0;
  v_own text[] := '{}';
  v_held text[] := '{}';
  v_hold uuid[];
begin
  select * into r from public.payroll_export_runs where id = p_run_id for update;
  if r.id is null or not public._rpt_may_release(r.company_id) then raise exception 'Only Finance of this company, or a global CEO or CTO, releases payroll statements.' using errcode = '42501'; end if;
  if r.status <> 'approved' then raise exception 'Only an approved payroll run can be released to employees.' using errcode = '23514'; end if;
  if p_expected_version is distinct from public.payroll_run_version(r.id) then raise exception 'The run changed since you opened it. Reload and check it before releasing.' using errcode = '55000'; end if;
  v_hold := array(select public._payroll_statement_held(r.id));
  for p in
    select e.id, e.user_id, e.first_name || ' ' || e.last_name as name from public.employees e
     where e.id in (select employee_id from public.payroll_export_lines where run_id = r.id) and (p_employee_ids is null or e.id = any(p_employee_ids))
     order by e.id
  loop
    if p.user_id is not distinct from auth.uid() then v_own := v_own || p.name; continue; end if;
    v_lines := public._rpt_statement_lines(r.id, p.id);
    v_hash := md5(v_lines::text);
    select * into s from public.payroll_statement_releases y where y.run_id = r.id and y.employee_id = p.id order by y.revision desc limit 1;
    if s.id is not null and s.content_hash = v_hash then v_already := v_already + 1; continue; end if;
    if p.id = any(v_hold) then v_held := v_held || p.name; continue; end if;   -- ADDED (row 115): nothing is issued for this person
    insert into public.payroll_statement_releases (run_id, employee_id, company_id, revision, content_hash, run_version, period_year, period_month, lines, released_by)
    values (r.id, p.id, r.company_id, coalesce(s.revision, 0) + 1, v_hash, p_expected_version, r.period_year, r.period_month, v_lines, auth.uid());
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('released', v_done, 'already', v_already, 'own_excluded', to_jsonb(v_own), 'held', to_jsonb(v_held));
end;
$$;
