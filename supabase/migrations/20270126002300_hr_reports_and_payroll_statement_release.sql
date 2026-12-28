-- =============================================================================
-- Row 111: Reports & Statements (ten read-only reports with one definition for screen, Excel, PDF and print), the download log, and the explicit release of an
-- approved payroll statement to the employee. LOCAL PROPOSAL, not installed anywhere hosted. Needs rows 109 and 110. Additive and safe to run twice.
-- Nothing is released, recalculated or sent by installing it. Reports change nothing.
-- =============================================================================

-- ------------------------------------------------------------------------------------------------ who the caller is, for one person's records
create or replace function public._rpt_levels(p_employee public.employees)
returns text[] language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r jsonb := public._lc_roles(p_employee);
begin
  if not coalesce((r ->> 'active')::boolean, false) then return '{}'; end if;
  return array_remove(array[
    case when (r ->> 'subject')::boolean then 'own' end,
    case when p_employee.manager_id is not null and p_employee.manager_id = public.current_employee_id() and p_employee.employment_status <> 'terminated' then 'team' end,
    case when (r ->> 'hr')::boolean then 'hr' end,
    case when public.has_role('finance', p_employee.company_id) then 'finance' end,
    case when (r ->> 'exec')::boolean then 'exec' end,
    case when (r ->> 'founder')::boolean then 'founder' end], null);
end;
$$;
revoke all on function public._rpt_levels(public.employees) from public, anon, authenticated, service_role;

-- The approved viewing matrix (decision 36). A dash is simply not listed. System Administrator appears nowhere (decision 42).
create or replace function public._rpt_view_levels(p_report text)
returns text[] language sql immutable set search_path = public, pg_temp as $$
  select case p_report
    when 'directory' then '{own,team,hr,finance,exec,founder}'
    when 'leave' then '{own,team,hr,finance,exec,founder}'
    when 'recovery' then '{own,team,hr,finance,exec,founder}'
    when 'attendance' then '{own,team,hr,finance,exec,founder}'
    when 'payroll' then '{own,hr,finance,exec,founder}'
    when 'reimbursements' then '{own,team,hr,finance,exec,founder}'
    when 'loans' then '{own,hr,finance,exec,founder}'
    when 'internship' then '{own,team,hr,finance,exec,founder}'
    when 'movements' then '{team,hr,finance,exec,founder}'
    when 'summary' then '{hr,finance,exec,founder}'
    else '{}' end::text[];
$$;

-- Downloading and printing (decisions 37 to 39). Narrower than viewing: nothing is inferred from screen access.
create or replace function public._rpt_export_levels(p_report text)
returns text[] language sql immutable set search_path = public, pg_temp as $$
  select case p_report
    when 'directory' then '{hr,founder}'
    when 'leave' then '{own,team,hr,founder}'
    when 'recovery' then '{own,hr,founder}'
    when 'attendance' then '{own,team,hr,founder}'
    when 'payroll' then '{own,finance,founder}'
    when 'reimbursements' then '{finance,founder}'
    when 'loans' then '{finance,founder}'
    when 'internship' then '{hr,founder}'
    when 'movements' then '{hr,founder}'
    when 'summary' then '{hr,finance,founder}'
    else '{}' end::text[];
$$;

-- ------------------------------------------------------------------------------------------------ release of payroll statements
create table if not exists public.payroll_statement_releases (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.payroll_export_runs(id) on delete restrict,
  employee_id uuid not null references public.employees(id) on delete restrict,
  company_id uuid not null references public.companies(id),
  revision int not null,
  content_hash text not null,
  run_version text not null,
  period_year int not null,
  period_month int not null,
  lines jsonb not null,
  released_by uuid not null references public.profiles(id),
  released_at timestamptz not null default now(),
  unique (run_id, employee_id, revision)
);
alter table public.payroll_statement_releases enable row level security;
revoke all on public.payroll_statement_releases from public, anon, authenticated;

create or replace function public.payroll_statement_release_is_final()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'A released payroll statement is kept as it was released.' using errcode = '23514';
end;
$$;
drop trigger if exists payroll_statement_releases_final on public.payroll_statement_releases;
create trigger payroll_statement_releases_final before update or delete on public.payroll_statement_releases for each row execute function public.payroll_statement_release_is_final();

-- One person's lines on a run as a statement shows them: no reviewer words, no evidence. Days (leave encashment) are never money.
create or replace function public._rpt_statement_lines(p_run uuid, p_employee uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'type', case when l.source_reference_type = 'leave_pay_adjustment' then 'adjustment' when l.pay_category = 'stipend' then 'stipend' else l.component_code end,
      'days', l.component_code = 'leave_encashment' or (l.source_reference_type is not distinct from 'leave_ledger' and not l.is_manual),
      'amount', round(l.amount, 2), 'currency', l.currency) order by l.component_code, l.pay_category nulls last, l.amount, l.id), '[]'::jsonb)
    from public.payroll_export_lines l where l.run_id = p_run and l.employee_id = p_employee;
$$;
revoke all on function public._rpt_statement_lines(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public._rpt_may_release(p_company uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and public.pay_session_active() and (public.has_role('finance', p_company) or public._lc_founder(auth.uid()));
$$;
revoke all on function public._rpt_may_release(uuid) from public, anon, authenticated, service_role;

create or replace function public.payroll_statement_state(p_run_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.payroll_export_runs%rowtype;
begin
  select * into r from public.payroll_export_runs where id = p_run_id;
  if r.id is null or not public._rpt_may_release(r.company_id) then raise exception 'Only Finance of this company, or a global CEO or CTO, releases payroll statements.' using errcode = '42501'; end if;
  return jsonb_build_object('run_status', r.status, 'version', public.payroll_run_version(r.id), 'people', coalesce((
    select jsonb_agg(jsonb_build_object('employee_id', e.id, 'name', e.first_name || ' ' || e.last_name, 'number', e.employee_number, 'own', e.user_id is not distinct from auth.uid(),
        'state', case when s.id is null then 'not_released' when s.content_hash = md5(public._rpt_statement_lines(r.id, e.id)::text) then 'released' else 'changed' end,
        'released_at', s.released_at, 'released_by', public.fss_person(s.released_by), 'revision', s.revision) order by e.first_name, e.last_name, e.id)
      from (select distinct employee_id from public.payroll_export_lines where run_id = r.id) x
      join public.employees e on e.id = x.employee_id
      left join lateral (select * from public.payroll_statement_releases y where y.run_id = r.id and y.employee_id = e.id order by y.revision desc limit 1) s on true), '[]'::jsonb));
end;
$$;
revoke all on function public.payroll_statement_state(uuid) from public, anon;
grant execute on function public.payroll_statement_state(uuid) to authenticated;

-- Release is its own explicit step. Own statement is always left out; a repeat changes nothing; a changed statement needs this again before the employee sees it.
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
begin
  select * into r from public.payroll_export_runs where id = p_run_id for update;
  if r.id is null or not public._rpt_may_release(r.company_id) then raise exception 'Only Finance of this company, or a global CEO or CTO, releases payroll statements.' using errcode = '42501'; end if;
  if r.status <> 'approved' then raise exception 'Only an approved payroll run can be released to employees.' using errcode = '23514'; end if;
  if p_expected_version is distinct from public.payroll_run_version(r.id) then raise exception 'The run changed since you opened it. Reload and check it before releasing.' using errcode = '55000'; end if;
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
    insert into public.payroll_statement_releases (run_id, employee_id, company_id, revision, content_hash, run_version, period_year, period_month, lines, released_by)
    values (r.id, p.id, r.company_id, coalesce(s.revision, 0) + 1, v_hash, p_expected_version, r.period_year, r.period_month, v_lines, auth.uid());
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('released', v_done, 'already', v_already, 'own_excluded', to_jsonb(v_own));
end;
$$;
revoke all on function public.payroll_release_statements(uuid, text, uuid[]) from public, anon, service_role;
grant execute on function public.payroll_release_statements(uuid, text, uuid[]) to authenticated;

-- ------------------------------------------------------------------------------------------------ the download log (decision 40)
create table if not exists public.report_download_log (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null,
  report text not null,
  company_id uuid,
  period_from date,
  period_to date,
  format text not null check (format in ('excel', 'pdf', 'print', 'csv')),
  result text not null check (result in ('provided', 'refused', 'too_large')),
  row_count int,
  at timestamptz not null default now()
);
alter table public.report_download_log enable row level security;
revoke all on public.report_download_log from public, anon, authenticated;
create index if not exists report_download_log_at on public.report_download_log (at desc);

-- For the CSV files that existed before these reports: the same log. No file contents are ever stored.
create or replace function public.rpt_log_download(p_report text, p_company_id uuid, p_from date, p_to date, p_format text, p_rows int default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Not allowed' using errcode = '42501'; end if;
  insert into public.report_download_log (actor, report, company_id, period_from, period_to, format, result, row_count)
  values (auth.uid(), left(p_report, 40), p_company_id, p_from, p_to, p_format, 'provided', p_rows);
end;
$$;
revoke all on function public.rpt_log_download(text, uuid, date, date, text, int) from public, anon;
grant execute on function public.rpt_log_download(text, uuid, date, date, text, int) to authenticated;

-- ------------------------------------------------------------------------------------------------ the columns of each report
create or replace function public._rpt_columns(p_report text)
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', split_part(c, '|', 1), 'label', split_part(c, '|', 2), 'type', split_part(c, '|', 3), 'sum', split_part(c, '|', 4) = 'sum') order by n), '[]'::jsonb)
    from unnest(case p_report
      when 'directory' then array['company|Company|text','number|Employee number|text','name|Employee|text','department|Department|text','designation|Designation|text','type|Employment type|text','joined|Joining date|date','manager|Manager|text','status|Status|text']
      when 'leave' then array['company|Company|text','number|Number|text','name|Employee|text','leave_type|Leave type|text','period|Employment period|text','opening|Opening|days','accrued|Accrued|days|sum','taken|Taken|days|sum','adjusted|Adjusted|days|sum','returned|Cancelled or returned|days|sum','encashed|Encashed|days|sum','set_aside|Set aside with an earlier period|days|sum','closing|Closing|days','advance|Booked in advance|days|sum','pending|Waiting for a decision|days','early_returns|Early returns|number','note|Note|text']
      when 'recovery' then array['company|Company|text','number|Number|text','name|Employee|text','date|Date|date','period|Employment period|text','entry|Entry|text','source|Source|text','days|Days|days|sum','expiry|Use before|date','remaining|Remaining today|days','note|Note|text']
      when 'attendance' then array['company|Company|text','number|Number|text','name|Employee|text','date|Date|date','clock_in|In|text','clock_out|Out|text','hours|Hours|number|sum','mode|Work mode|text','holiday|Holiday|text','leave|Leave|text','exceptions|Exceptions|text','corrections|Corrections|number']
      when 'payroll' then array['company|Company|text','number|Number|text','name|Employee|text','month|Month|text','currency|Currency|text','salary|Salary|money|sum','stipend|Stipend|money|sum','allowances|Allowances|money|sum','additions|Additions|money|sum','reimbursements|Reimbursements|money|sum','adjustments|Adjustments|money|sum','deductions|Deductions|money|sum','total|Total|money|sum','encashed_days|Leave encashed (days)|days','status|Processing status|text','release|Statement|text']
      when 'reimbursements' then array['company|Company|text','number|Number|text','name|Employee|text','date|Claim date|date','currency|Currency|text','amount|Amount|money|sum','status|Status|text','reconciled|Payroll|text']
      when 'loans' then array['company|Company|text','number|Number|text','name|Employee|text','type|Type|text','issued|Issued|date','currency|Currency|text','opening|Issued before the period|money|sum','new|Issued in the period|money|sum','repaid|Repayments|money','deducted|Deductions|money','outstanding|Outstanding|money','note|Note|text']
      when 'internship' then array['company|Company|text','number|Number|text','name|Intern|text','supervisor|Supervisor|text','start|Start|date','end|End|date','paid|Paid or unpaid|text','stipend|Monthly stipend|money','currency|Currency|text','state|State|text','versions|Term versions|number']
      when 'movements' then array['company|Company|text','number|Number|text','name|Employee|text','date|Date|date','movement|Movement|text','detail|Detail|text']
      when 'summary' then array['company|Company|text','section|Section|text','measure|Measure|text','value|Value|number','currency|Currency|text']
      else array[]::text[] end) with ordinality t(c, n);
$$;

-- ------------------------------------------------------------------------------------------------ employment periods, as the reports read them
-- The spans a person was employed: each earlier period kept at rehire, then the current one. A rehire moves today's joining and end dates, so history is never
-- read from those two columns alone. Without a rehire there is one span: the record's own dates.
create or replace function public._rpt_spans(p_employee uuid)
returns table (no int, lo date, hi date)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.period_no, p.start_date, p.end_date from public.employment_periods p where p.employee_id = p_employee
  union all
  select coalesce((select max(p.period_no) + 1 from public.employment_periods p where p.employee_id = e.id), 1),
         coalesce((select max(p.rehire_start_date) from public.employment_periods p where p.employee_id = e.id), e.hire_date), e.termination_date
    from public.employees e where e.id = p_employee;
$$;
-- Which employment period a ledger entry belongs to, by the same rule row 108 uses when it sets a balance aside: an entry that sets a period's balance aside
-- belongs to that period whenever it was posted; any other entry belongs to the period that was running when it was recorded.
create or replace function public._rpt_period_of(p_employee uuid, p_reference_type text, p_reference_id uuid, p_created timestamptz)
returns int language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    case when p_reference_type = 'period_closing' then (select p.period_no from public.employment_periods p where p.id = p_reference_id) end,
    (select min(p.period_no) from public.employment_periods p where p.employee_id = p_employee
       and p.rehired_at >= coalesce(case when p_reference_type = 'exit_leave_split' then (select q.created_at from public.leave_requests q where q.id = p_reference_id) end, p_created)),
    (select max(p.period_no) + 1 from public.employment_periods p where p.employee_id = p_employee), 1);
$$;
-- The days of an approved booking that fall inside a period: the booked figure when the whole booking counts and lies inside it, otherwise the part inside it
-- worked out by the country's own rule. Null when it cannot be worked out (for example no working calendar): unknown, never zero.
create or replace function public._rpt_leave_days(r public.leave_requests, p_country text, p_from date, p_to date)
returns numeric language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_range daterange := public.leave_effective_range(r.start_date, r.end_date, r.employment_ended_on);
  v_end date;
  a date;
  b date;
begin
  if isempty(v_range) then return 0; end if;
  v_end := upper(v_range) - 1;
  a := greatest(r.start_date, p_from);
  b := least(v_end, p_to);
  if a > b then return 0; end if;
  if a = r.start_date and b = v_end and v_end = r.end_date then return r.total_days; end if;
  return public.leave_expected_total_days(p_country, a, b, a = r.start_date and r.half_day_start, b = v_end and public.leave_effective_half_end(r), r.leave_type_code);
exception when others then
  return null;
end;
$$;
revoke all on function public._rpt_spans(uuid) from public, anon, authenticated, service_role;
revoke all on function public._rpt_period_of(uuid, text, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public._rpt_leave_days(public.leave_requests, text, date, date) from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------------------------ the rows. p_ids are already scoped to the caller; p_wide are the
-- people the caller sees as HR, Finance, an executive or a founder (never only as their manager or as themselves).
create or replace function public._rpt_rows(p_report text, p_ids uuid[], p_wide uuid[], p_money uuid[], p_from date, p_to date)
returns table (company text, name text, day date, key text, company_id uuid, employee_id uuid, currency text, pending boolean, status text, cells jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  if p_report = 'directory' then
    return query
    select c.legal_name, e.first_name || ' ' || e.last_name, e.hire_date, e.id::text, e.company_id, e.id, null::text, false,
           case when e.employment_status = 'terminated' then 'former' else 'active' end,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'department', d.name, 'designation', e.job_title,
             'type', replace(e.employment_type::text, '_', ' '), 'joined', e.hire_date, 'manager', m.first_name || ' ' || m.last_name,
             'status', case when e.employment_status = 'terminated' then 'Former, last day ' || coalesce(to_char(e.termination_date, 'YYYY-MM-DD'), 'not recorded') else initcap(replace(e.employment_status::text, '_', ' ')) end)
      from public.employees e join public.companies c on c.id = e.company_id left join public.departments d on d.id = e.department_id left join public.employees m on m.id = e.manager_id
     where e.id = any(p_ids);

  elsif p_report = 'leave' then
    return query
    with periods as (
      select e.id as emp, 1 as no, date '0001-01-01' as lo, date '9999-12-31' as hi from public.employees e where e.id = any(p_ids) and not exists (select 1 from public.employment_periods p where p.employee_id = e.id)
      union all
      select p.employee_id, p.period_no, case when p.period_no = 1 then date '0001-01-01' else p.start_date end, p.rehire_start_date - 1 from public.employment_periods p where p.employee_id = any(p_ids)
      union all
      select p.employee_id, max(p.period_no) + 1, max(p.rehire_start_date), date '9999-12-31' from public.employment_periods p where p.employee_id = any(p_ids) group by p.employee_id
    ), entries as (
      select l.employee_id as emp, l.leave_type_code as t, l.txn_date as d, l.entry_type::text as et, l.amount_days as v,
             l.reference_type is not distinct from 'period_closing' as closing, public._rpt_period_of(l.employee_id, l.reference_type, l.reference_id, l.created_at) as no
        from public.leave_ledger l where l.employee_id = any(p_ids)
    ), types as (
      select distinct emp, t from entries where d <= p_to or closing
      union select distinct q.employee_id, q.leave_type_code from public.leave_requests q where q.employee_id = any(p_ids) and q.deleted_at is null and q.status <> 'draft' and q.start_date <= p_to and q.end_date >= p_from
    ), sets as (
      -- what was set aside from a period, and what was recorded in it but HR counted as part of the current balance instead (they add up to the whole period)
      -- the moved days count in the next period from the day HR's correction there took them out of the figure (or from its first day)
      select k.emp, k.t, k.no, k.set_aside, k.raw - k.set_aside as moved, p.balance_separated_at::date as separated_on,
             coalesce((select min(z.txn_date) from public.leave_ledger z where z.employee_id = k.emp and z.leave_type_code = k.t and z.reference_type in ('balance_confirmation', 'balance_change_review')
                         and public._rpt_period_of(z.employee_id, z.reference_type, z.reference_id, z.created_at) = k.no + 1), p.rehire_start_date) as on_day
        from (select emp, t, no, coalesce(-sum(v) filter (where closing), 0) as set_aside, coalesce(sum(v) filter (where not closing), 0) as raw from entries group by emp, t, no) k
        join public.employment_periods p on p.employee_id = k.emp and p.period_no = k.no and p.balance_separated_at is not null
    ), m as (
      select t.emp, t.t, p.no, p.lo, p.hi, greatest(p.lo, p_from) as a, least(p.hi, p_to) as b from types t join periods p on p.emp = t.emp
       where (p.lo <= p_to and p.hi >= p_from)
          or (p.hi < p_from and exists (select 1 from entries x where x.emp = t.emp and x.t = t.t and x.no = p.no and x.closing and x.d between p_from and p_to))
    )
    select c.legal_name, e.first_name || ' ' || e.last_name, m.a, e.id::text || m.t || m.no, e.company_id, e.id, null::text, false, m.t,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'leave_type', replace(m.t, '_', ' '),
             'period', case when m.no = 1 and m.hi = date '9999-12-31' then 'Current' else 'Period ' || m.no end,
             'opening', x.opening + case when inc.on_day < m.a then inc.days else 0 end,
             'accrued', x.accrued, 'taken', x.taken,
             'adjusted', x.adjusted + case when inc.on_day between m.a and m.b then inc.days else 0 end - coalesce(own.moved, 0),
             'returned', x.returned, 'encashed', x.encashed, 'set_aside', -coalesce(own.set_aside, x.unseparated),
             'closing', x.opening + x.accrued - x.taken + x.adjusted + x.returned - x.encashed + case when inc.on_day <= m.b then inc.days else 0 end - coalesce(own.moved, 0) - coalesce(own.set_aside, x.unseparated),
             'advance', (select coalesce(sum(q.advance_days), 0) from public.leave_requests q where q.employee_id = e.id and q.leave_type_code = m.t and q.status = 'approved' and q.deleted_at is null and q.start_date between m.a and m.b),
             'pending', (select coalesce(sum(q.total_days), 0) from public.leave_requests q where q.employee_id = e.id and q.leave_type_code = m.t and q.status in ('submitted', 'pending_approval') and q.deleted_at is null and q.start_date between m.a and m.b),
             'early_returns', (select count(*) from public.leave_change_requests h join public.leave_requests q on q.id = h.leave_request_id
                                where h.employee_id = e.id and q.leave_type_code = m.t and h.kind = 'return_unused' and h.status = 'applied' and h.return_first_day between m.a and m.b),
             'note', nullif(concat_ws('. ',
                       case when own.separated_on is not null then 'Balance of this period set aside on ' || to_char(own.separated_on, 'YYYY-MM-DD') end,
                       case when coalesce(own.moved, 0) <> 0 then 'Days HR counted as part of the current balance are moved out' end,
                       case when inc.on_day <= m.b and inc.days <> 0 then 'Includes days HR counted from the earlier period' end,
                       case when m.t in ('annual') and not exists (select 1 from public.leave_balance_confirmations k where k.employee_id = e.id) then 'Balance not confirmed by HR: history may be incomplete' end), ''))
      from m join public.employees e on e.id = m.emp join public.companies c on c.id = e.company_id
      left join sets own on own.emp = m.emp and own.t = m.t and own.no = m.no and m.hi <= p_to
      left join lateral (select coalesce(sum(z.moved), 0) as days, max(z.on_day) as on_day from sets z where z.emp = m.emp and z.t = m.t and z.no = m.no - 1) inc on true
      cross join lateral (
        -- an ended period shows everything that belongs to it, whenever it was posted; a running one shows what is dated up to the end of the report
        select coalesce(sum(l.v) filter (where not l.closing and l.d < m.a), 0) as opening,
               coalesce(sum(l.v) filter (where not l.closing and l.d >= m.a and l.et in ('accrual', 'carryover')), 0) as accrued,
               coalesce(-sum(l.v) filter (where not l.closing and l.d >= m.a and l.et = 'deduction'), 0) as taken,
               coalesce(sum(l.v) filter (where not l.closing and l.d >= m.a and l.et = 'adjustment'), 0) as adjusted,
               coalesce(sum(l.v) filter (where not l.closing and l.d >= m.a and l.et = 'reversal'), 0) as returned,
               coalesce(-sum(l.v) filter (where not l.closing and l.d >= m.a and l.et = 'encashment'), 0) as encashed,
               -- set aside without a recorded separation (an earlier exit check), shown with the period it belongs to
               case when m.hi <= p_to then coalesce(-sum(l.v) filter (where l.closing), 0) else 0 end as unseparated
          from entries l where l.emp = m.emp and l.t = m.t and l.no = m.no and (l.d <= p_to or m.hi <= p_to)) x;

  elsif p_report = 'recovery' then
    return query
    with lots as (
      select e.id as emp, l.lot_id, l.lot_remaining from public.employees e cross join lateral public.comp_day_replay_lots(e.id, public.leave_local_today(e.country_code)) l where e.id = any(p_ids)
    ), periods as (
      select e.id as emp, s.no, case when s.no = 1 then date '0001-01-01' else s.lo end as lo,
             coalesce((select p.rehire_start_date - 1 from public.employment_periods p where p.employee_id = e.id and p.period_no = s.no), date '9999-12-31') as hi
        from public.employees e cross join lateral public._rpt_spans(e.id) s where e.id = any(p_ids)
    ), moves as (
      select l.employee_id as emp, l.id::text as k, l.txn_date as d, l.entry_type::text as t, l.source, l.days, l.expiry_date, x.lot_remaining,
             l.reference_type is not distinct from 'period_closing' as closing, public._rpt_period_of(l.employee_id, l.reference_type, l.reference_id, l.created_at) as no,
             concat_ws('. ', case when l.reference_type = 'period_closing' then 'Set aside with the earlier period' end,
                             case when ext.id is not null then 'Extended from ' || to_char(ext.original_expiry_date, 'YYYY-MM-DD') end,
                             case when exists (select 1 from public.recovery_credit_holds h where h.credit_id = l.id and h.status = 'active') then 'On hold: HR to decide' end,
                             case when l.entry_type = 'earned' and l.expiry_date is null then 'No use-before date recorded' end) as note
        from public.comp_day_ledger l left join lots x on x.lot_id = l.id left join public.recovery_credit_extensions ext on ext.new_credit_id = l.id
       where l.employee_id = any(p_ids)
    ), shown as (
      select v.*, p.hi from moves v join periods p on p.emp = v.emp and p.no = v.no
       where (p.lo <= p_to and p.hi >= p_from and (v.d <= p_to or p.hi <= p_to))
          or (p.hi < p_from and exists (select 1 from moves z where z.emp = v.emp and z.no = v.no and z.closing and z.d between p_from and p_to))
    )
    select c.legal_name, e.first_name || ' ' || e.last_name, q.d, q.k, e.company_id, e.id, null::text, false, q.t,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'date', q.d,
             'period', case when exists (select 1 from public.employment_periods p where p.employee_id = e.id) then 'Period ' || q.no else 'Current' end, 'entry', initcap(q.t),
             'source', replace(q.source, '_', ' '), 'days', q.days, 'expiry', q.expiry_date, 'remaining', q.lot_remaining, 'note', nullif(q.note, ''))
      from (
        select emp, k, d, t, source, days, expiry_date, lot_remaining, note, no from shown where d >= p_from or closing
        union all
        select m.emp, 'opening' || m.emp::text || m.no, p_from, 'opening balance', null, sum(m.days), null::date, null::numeric, null, m.no from shown m where m.d < p_from and not m.closing group by m.emp, m.no
      ) q join public.employees e on e.id = q.emp join public.companies c on c.id = e.company_id;

  elsif p_report = 'attendance' then
    return query
    with days as (
      select a.employee_id as emp, a.work_date as d from public.attendance_records a where a.employee_id = any(p_ids) and a.work_date between p_from and p_to
      union
      select s.employee_id, (s.clock_in_at at time zone public.country_timezone(e.country_code))::date from public.attendance_sessions s join public.employees e on e.id = s.employee_id
       where s.employee_id = any(p_ids) and s.clock_in_at >= p_from - 1 and s.clock_in_at < p_to + 2 and (s.clock_in_at at time zone public.country_timezone(e.country_code))::date between p_from and p_to
      union
      select q.employee_id, g::date from public.leave_requests q
       cross join lateral (select public.leave_effective_range(q.start_date, q.end_date, q.employment_ended_on) as r) f
       cross join lateral generate_series(greatest(lower(f.r), p_from), least(upper(f.r) - 1, p_to), interval '1 day') g
       where q.employee_id = any(p_ids) and q.status = 'approved' and q.deleted_at is null and q.start_date <= p_to and q.end_date >= p_from and not isempty(f.r)
    )
    select c.legal_name, e.first_name || ' ' || e.last_name, days.d, e.id::text || days.d::text, e.company_id, e.id, null::text, false,
           case when a.presence_conflict is not null or s.open then 'exception' else 'recorded' end,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'date', days.d,
             'clock_in', coalesce(s.first_in, to_char(a.clock_in at time zone z.tz, 'HH24:MI')), 'clock_out', coalesce(s.last_out, to_char(a.clock_out at time zone z.tz, 'HH24:MI')),
             'hours', a.hours_worked, 'mode', replace(a.work_mode::text, '_', ' '), 'holiday', h.name, 'leave', l.words,
             'exceptions', concat_ws('; ', case when a.presence_conflict is not null then 'Presence conflict' end, case when s.open then 'Session still open' end,
                                     case when a.id is null and s.n is null then 'No attendance record' end),
             'corrections', coalesce(s.corrections, 0)
                            -- changes HR made to the day's register entry; the reason stays in the record, not in the report
                            + (select count(*) from public.audit_log h where h.table_name = 'attendance_register_correction' and h.after_data ->> 'employee_id' = e.id::text and h.after_data ->> 'work_date' = days.d::text))
      from days join public.employees e on e.id = days.emp join public.companies c on c.id = e.company_id
      cross join lateral (select public.country_timezone(e.country_code) as tz) z
      left join lateral (select * from public.attendance_records r where r.employee_id = e.id and r.work_date = days.d limit 1) a on true
      left join public.public_holidays h on h.country_code = e.country_code and h.holiday_date = days.d
      left join lateral (
        select count(*) as n, to_char(min(x.clock_in_at) at time zone z.tz, 'HH24:MI') as first_in,
               case when max(x.clock_out_at) is not null then to_char(max(x.clock_out_at) at time zone z.tz, 'HH24:MI') ||
                 case when (max(x.clock_out_at) at time zone z.tz)::date > days.d then ' (next day)' else '' end end as last_out,
               bool_or(x.status = 'open') as open, (select count(*) from public.attendance_session_corrections k join public.attendance_sessions y on y.id = k.session_id
                 where y.employee_id = e.id and (y.clock_in_at at time zone z.tz)::date = days.d) as corrections
          from public.attendance_sessions x where x.employee_id = e.id and (x.clock_in_at at time zone z.tz)::date = days.d having count(*) > 0) s on true
      left join lateral (
        select string_agg(case when (q.start_date = days.d and q.half_day_start) or (least(q.end_date, q.employment_ended_on) = days.d and public.leave_effective_half_end(q)) then '½ day leave' else 'Leave' end, ', ') as words
          from public.leave_requests q where q.employee_id = e.id and q.status = 'approved' and q.deleted_at is null and public.leave_effective_range(q.start_date, q.end_date, q.employment_ended_on) @> days.d) l on true
     where a.id is not null or s.n is not null or l.words is not null;

  elsif p_report = 'payroll' then
    return query
    with own as (
      select distinct on (s.run_id, s.employee_id) s.run_id, s.employee_id as emp, s.company_id as co, s.period_year as y, s.period_month as mth, s.lines, 'approved'::text as st, 'Released to you'::text as rel
        from public.payroll_statement_releases s
       where s.employee_id = any(p_ids) and not (s.employee_id = any(p_money)) and make_date(s.period_year, s.period_month, 1) between date_trunc('month', p_from)::date and p_to
       order by s.run_id, s.employee_id, s.revision desc
    ), wide as (
      select r.id as run_id, x.employee_id as emp, r.company_id as co, r.period_year as y, r.period_month as mth, public._rpt_statement_lines(r.id, x.employee_id) as lines,
             case when r.status = 'approved' and r.sent_at is not null then 'sent' else r.status::text end as st, null::text as rel
        from public.payroll_export_runs r
        join lateral (select distinct l.employee_id from public.payroll_export_lines l where l.run_id = r.id and l.employee_id = any(p_money)) x on true
       where make_date(r.period_year, r.period_month, 1) between date_trunc('month', p_from)::date and p_to
         and (public.has_role('hr_admin', r.company_id) or public.has_role('finance', r.company_id) or public.has_role('ceo', r.company_id) or public.has_role('cto', r.company_id) or public._lc_founder(auth.uid()))
    )
    select c.legal_name, e.first_name || ' ' || e.last_name, make_date(q.y, q.mth, 1), q.run_id::text || e.id::text || t.currency, q.co, e.id, t.currency,
           q.st not in ('approved', 'sent', 'rejected', 'cancelled'), q.st,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'month', to_char(make_date(q.y, q.mth, 1), 'YYYY-MM'),
             'currency', t.currency, 'salary', t.salary, 'stipend', t.stipend, 'allowances', t.allowances, 'additions', t.additions, 'reimbursements', t.reimbursements,
             'adjustments', t.adjustments, 'deductions', t.deductions, 'total', t.total, 'encashed_days', t.days,
             'status', case q.st when 'approved' then 'Approved (payment not confirmed here)'
                                 when 'sent' then 'Approved and marked as sent (payment not confirmed here)' else initcap(replace(q.st, '_', ' ')) end,
             'release', coalesce(q.rel, (select case when y.content_hash = md5(q.lines::text) then 'Released' else 'Changed since release' end
                                           from public.payroll_statement_releases y where y.run_id = q.run_id and y.employee_id = e.id order by y.revision desc limit 1), 'Not released'))
      from (select * from own union all select * from wide) q
      join public.employees e on e.id = q.emp join public.companies c on c.id = q.co
      cross join lateral (
        select l ->> 'currency' as currency,
               coalesce(sum((l ->> 'amount')::numeric) filter (where l ->> 'type' = 'basic_salary'), 0) as salary,
               coalesce(sum((l ->> 'amount')::numeric) filter (where l ->> 'type' = 'stipend'), 0) as stipend,
               coalesce(sum((l ->> 'amount')::numeric) filter (where l ->> 'type' = 'other_allowance'), 0) as allowances,
               coalesce(sum((l ->> 'amount')::numeric) filter (where l ->> 'type' = 'bonus'), 0) as additions,
               coalesce(sum((l ->> 'amount')::numeric) filter (where l ->> 'type' = 'reimbursement'), 0) as reimbursements,
               coalesce(sum((l ->> 'amount')::numeric) filter (where l ->> 'type' = 'adjustment' and not (l ->> 'days')::boolean), 0) as adjustments,
               coalesce(sum((l ->> 'amount')::numeric) filter (where l ->> 'type' = 'deduction'), 0) as deductions,
               coalesce(sum((l ->> 'amount')::numeric) filter (where not (l ->> 'days')::boolean), 0) as total,
               coalesce(sum((l ->> 'amount')::numeric) filter (where (l ->> 'days')::boolean), 0) as days
          from jsonb_array_elements(q.lines) l group by 1) t;

  elsif p_report = 'reimbursements' then
    return query
    select c.legal_name, e.first_name || ' ' || e.last_name, q.claim_date, q.id::text, e.company_id, e.id, q.currency::text,
           q.status in ('submitted', 'pending_approval'), q.bucket,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'date', q.claim_date, 'currency', q.currency,
             'amount', q.total_amount, 'status', initcap(q.bucket),
             'reconciled', case when q.bucket = 'reconciled' then 'On an approved payroll run' when q.bucket = 'outstanding' then 'Not yet on an approved payroll run' end)
      from (
        select r.*, case when r.status in ('submitted', 'pending_approval') then 'submitted' when r.status in ('rejected', 'cancelled') then r.status::text
            when exists (select 1 from public.payroll_export_lines l join public.payroll_export_runs u on u.id = l.run_id and u.status = 'approved'
                          where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = r.id) then 'reconciled'
            else 'outstanding' end as bucket
          from public.reimbursement_claims r where r.employee_id = any(p_ids) and r.deleted_at is null and r.status <> 'draft' and r.claim_date between p_from and p_to) q
      join public.employees e on e.id = q.employee_id join public.companies c on c.id = e.company_id;

  elsif p_report = 'loans' then
    return query
    select c.legal_name, e.first_name || ' ' || e.last_name, l.issued_date, l.id::text, e.company_id, e.id, l.currency::text, false, l.loan_type,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'type', replace(l.loan_type, '_', ' '), 'issued', l.issued_date,
             'currency', l.currency, 'opening', case when l.issued_date < p_from then l.amount end, 'new', case when l.issued_date >= p_from then l.amount end,
             'repaid', null, 'deducted', null, 'outstanding', null,
             'note', 'Repayments are not recorded in this system, so the outstanding amount is not known')
      from public.employee_loans l join public.employees e on e.id = l.employee_id join public.companies c on c.id = e.company_id
     where l.employee_id = any(p_ids) and l.issued_date <= p_to;

  elsif p_report = 'internship' then
    return query
    select c.legal_name, e.first_name || ' ' || e.last_name, t.start_date, e.id::text, e.company_id, e.id, k.currency::text, false,
           case when t.status = 'active' and t.end_date < public.leave_local_today(e.country_code) then 'expired' when t.status = 'active' and t.end_date - public.leave_local_today(e.country_code) <= 30 then 'expiring' else t.status end,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'supervisor', m.first_name || ' ' || m.last_name,
             'start', t.start_date, 'end', coalesce(t.closed_on, t.end_date), 'paid', case when t.paid then 'Paid' else 'Unpaid' end,
             'stipend', k.base_salary, 'currency', k.currency,
             'state', case when t.status = 'active' and t.end_date < public.leave_local_today(e.country_code) then 'Ended, awaiting a decision'
                           when t.status = 'active' and t.end_date - public.leave_local_today(e.country_code) <= 30 then 'Ending within 30 days' else initcap(t.status) end,
             'versions', (select count(*) from public.internship_terms v where v.employee_id = e.id))
      from public.employees e join public.companies c on c.id = e.company_id
      join lateral (select * from public.internship_terms v where v.employee_id = e.id and v.status <> 'superseded' order by v.version_no desc limit 1) t on true
      left join public.employees m on m.id = e.manager_id
      -- the stipend in force during the internship, for the people entitled to money figures (and the intern)
      left join lateral (select d.base_salary, d.currency from public.compensation_details d where t.paid and e.id = any(p_money) and d.employee_id = e.id and d.effective_from <= coalesce(t.closed_on - 1, t.end_date)
                          order by d.effective_from desc limit 1) k on true
     where e.id = any(p_ids) and t.start_date <= p_to and coalesce(t.closed_on, t.end_date) >= p_from;

  elsif p_report = 'movements' then
    return query
    with mv as (
      -- one event per period: the first is a joining, each later one a rehire
      select e.id as emp, s.lo as d, case when s.no = 1 then 'Joined' else 'Rehired' end as mv, case when s.no = 1 then null else 'A new period, starting at zero' end as detail, 'start' || e.id::text || s.no as k
        from public.employees e cross join lateral public._rpt_spans(e.id) s where e.id = any(p_ids)
      union all
      select x.employee_id, x.last_day,
             case when x.employee_id = any(p_wide) then case coalesce((select k.kind from public.employment_cases k where k.exit_id = x.id limit 1), '')
                  when 'resignation' then 'Resigned' when 'termination' then case when public.has_role('finance', x.company_id) and not (public.has_role('hr_admin', x.company_id) or public._lc_founder(auth.uid())) then 'Employment ended' else 'Terminated' end
                  when 'non_renewal' then case when exists (select 1 from public.internship_terms t where t.employee_id = x.employee_id and t.status = 'completed' and t.closed_on = x.last_day) then 'Internship completed' else 'Contract not renewed' end else 'Employment ended' end else 'Employment ended' end,
             case when x.status = 'scheduled' then 'Scheduled, not yet in effect' end, 'exit' || x.id::text
        from public.employment_exits x where x.employee_id = any(p_ids) and x.status <> 'cancelled'
      union all
      select t.employee_id, t.created_at::date, 'Internship extended', 'Now ends ' || to_char(t.end_date, 'YYYY-MM-DD'), 'ext' || t.id::text from public.internship_terms t
       where t.employee_id = any(p_ids) and t.version_no > 1 and t.end_date > (select p.end_date from public.internship_terms p where p.employee_id = t.employee_id and p.version_no = t.version_no - 1)
      union all
      select t.employee_id, t.closed_on, 'Converted from intern', null, 'conv' || t.id::text from public.internship_terms t where t.employee_id = any(p_ids) and t.status = 'converted'
    )
    select c.legal_name, e.first_name || ' ' || e.last_name, mv.d, mv.k, e.company_id, e.id, null::text, false, mv.mv,
           jsonb_build_object('company', c.legal_name, 'number', e.employee_number, 'name', e.first_name || ' ' || e.last_name, 'date', mv.d, 'movement', mv.mv,
             'detail', case when e.id = any(p_wide) then mv.detail end)
      from mv join public.employees e on e.id = mv.emp join public.companies c on c.id = e.company_id
     where mv.d between p_from and p_to
       -- a manager sees their team's status only, not the history of how they got there
       and (e.id = any(p_wide) or mv.mv in ('Joined', 'Rehired', 'Employment ended', 'Converted from intern', 'Internship extended'));

  elsif p_report = 'summary' then
    return query
    with s as (
      select e.*, public.has_role('hr_admin', e.company_id) or public.has_role('ceo', e.company_id) or public.has_role('cto', e.company_id) or public._lc_founder(auth.uid()) as people_side,
             public.has_role('finance', e.company_id) or public.has_role('ceo', e.company_id) or public.has_role('cto', e.company_id) or public._lc_founder(auth.uid()) as money_side
        from public.employees e where e.id = any(p_ids)
    ), rows as (
      select s.company_id as co, 'People'::text as sec, x.m, x.v, null::text as cur from s cross join lateral (values
          ('Headcount at the end of the period', case when exists (select 1 from public._rpt_spans(s.id) a where a.lo <= p_to and (a.hi is null or a.hi >= p_to)) then 1 else 0 end),
          ('Joined or rehired in the period', (select count(*) from public._rpt_spans(s.id) a where a.lo between p_from and p_to)::int),
          ('Left in the period', (select count(*) from public._rpt_spans(s.id) a where a.hi between p_from and p_to)::int)) x(m, v) where s.people_side
      union all
      -- the same days the attendance statement marks as an exception: a presence conflict, or a session still open
      -- the outer join keeps a zero row for a company with none; its undated rows are not days and are not counted
      select s.company_id, 'Attendance', 'Days with an attendance exception', (count(distinct (s.id, x.d)) filter (where x.d is not null))::int, null from s left join lateral (
          select a.work_date as d from public.attendance_records a where a.employee_id = s.id and a.work_date between p_from and p_to and a.presence_conflict is not null
          union all
          select (o.clock_in_at at time zone public.country_timezone(s.country_code))::date from public.attendance_sessions o
           where o.employee_id = s.id and o.status = 'open' and (o.clock_in_at at time zone public.country_timezone(s.country_code))::date between p_from and p_to) x on true
       where s.people_side group by s.company_id
      union all
      select s.company_id, 'Leave', x.m, x.v, null from (
          select s.company_id, coalesce(sum(y.days), 0) as taken, count(*) filter (where y.id is not null and y.days is null) as unknown
            from s left join lateral (select q.id, public._rpt_leave_days(q, s.country_code, p_from, p_to) as days from public.leave_requests q
                                       where q.employee_id = s.id and q.status = 'approved' and q.deleted_at is null and q.start_date <= p_to and q.end_date >= p_from) y on true
           where s.people_side group by s.company_id) s
        cross join lateral (values ('Approved leave days falling in the period', case when s.unknown > 0 then null else s.taken end),
                                   ('Approved bookings whose days in the period are not known', s.unknown::numeric)) x(m, v)
      union all
      select s.company_id, 'Open HR actions today (not for the period)', 'Leave requests waiting for a decision', count(q.id), null from s left join public.leave_requests q on q.employee_id = s.id and q.status in ('submitted', 'pending_approval') and q.deleted_at is null
       where s.people_side group by s.company_id
      union all
      select s.company_id, 'Open HR actions today (not for the period)', 'Open resignation or employment cases', count(k.id), null from s left join public.employment_cases k on k.employee_id = s.id and k.status in ('open', 'awaiting_approval', 'approved', 'communicated')
       where s.people_side group by s.company_id
      union all
      select s.company_id, 'Open HR actions today (not for the period)', 'Internships ended with no decision', count(t.id), null from s left join public.internship_terms t on t.employee_id = s.id and t.status = 'active' and t.end_date < public.leave_local_today(s.country_code)
       where s.people_side group by s.company_id
      union all
      select u.company_id, 'Payroll', case when u.status = 'approved' then 'Approved payroll total' else 'Payroll not yet approved' end, sum(l.amount), l.currency::text
        from public.payroll_export_runs u join public.payroll_export_lines l on l.run_id = u.id join s on s.id = l.employee_id and s.money_side
       where u.status not in ('rejected', 'cancelled') and make_date(u.period_year, u.period_month, 1) between date_trunc('month', p_from)::date and p_to
         and l.component_code <> 'leave_encashment' and not (l.source_reference_type is not distinct from 'leave_ledger' and not l.is_manual)
       group by u.company_id, 2, 3, l.currency
    )
    select c.legal_name, rows.m, null::date, rows.co::text || rows.sec || rows.m || coalesce(rows.cur, ''), rows.co, null::uuid, rows.cur, false, rows.sec,
           jsonb_build_object('company', c.legal_name, 'section', rows.sec, 'measure', rows.m, 'value', case when count(*) filter (where rows.v is null) > 0 then null else sum(rows.v) end, 'currency', rows.cur)
      from rows join public.companies c on c.id = rows.co group by c.legal_name, rows.co, rows.sec, rows.m, rows.cur;
  end if;
end;
$$;
revoke all on function public._rpt_rows(text, uuid[], uuid[], uuid[], date, date) from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------------------------ the one call every screen and file uses
create or replace function public.rpt_report(p_report text, p_from date, p_to date, p_filters jsonb default '{}'::jsonb, p_for text default 'screen', p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f jsonb := coalesce(p_filters, '{}'::jsonb);
  v_export boolean := p_for <> 'screen';
  v_levels text[];
  v_wide_levels text[];
  v_ids uuid[];
  v_wide uuid[];
  v_money uuid[];
  v_total int;
  v_rows jsonb;
  v_totals jsonb;
  v_company uuid := nullif(f ->> 'company', '')::uuid;
  v_status text := nullif(f ->> 'status', '');
  v_max constant int := 5000;
  v_columns jsonb := public._rpt_columns(p_report);
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to see reports.' using errcode = '42501'; end if;
  if cardinality(public._rpt_view_levels(p_report)) = 0 then raise exception 'There is no such report.' using errcode = '22023'; end if;
  if p_for not in ('screen', 'excel', 'pdf', 'print') then raise exception 'Unknown format.' using errcode = '22023'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 1100 then raise exception 'Choose a period of up to three years.' using errcode = '22023'; end if;
  v_levels := case when v_export then public._rpt_export_levels(p_report) else public._rpt_view_levels(p_report) end;
  v_wide_levels := array(select x from unnest(v_levels) x where x in ('hr', 'finance', 'exec', 'founder'));

  -- scope first: who the caller may see at all for this report and this use, then the filters
  with mine as (
    select e.id, l.levels
      from public.employees e cross join lateral (select public._rpt_levels(e) as levels) l
     where e.deleted_at is null and l.levels && v_levels
       and (v_company is null or e.company_id = v_company)
       and (nullif(f ->> 'department', '') is null or e.department_id = (f ->> 'department')::uuid)
       and (nullif(f ->> 'employee', '') is null or e.id = (f ->> 'employee')::uuid)
       and (nullif(f ->> 'type', '') is null or (case when public._ic_intern_on(e.id, p_to) then 'intern' else e.employment_type::text end) = f ->> 'type')
       and (nullif(f ->> 'manager', '') is null or e.manager_id = (f ->> 'manager')::uuid)
       and (nullif(f ->> 'employment', '') is null or f ->> 'employment' = 'all' or (f ->> 'employment' = 'former') = (e.employment_status = 'terminated'))
  )
  select coalesce(array_agg(id), '{}'),
         coalesce(array_agg(id) filter (where levels && v_wide_levels), '{}'),
         -- money figures: never through the team relationship; own only through the released-statement route
         coalesce(array_agg(id) filter (where levels && v_wide_levels or (p_report = 'internship' and 'own' = any(levels))), '{}')
    into v_ids, v_wide, v_money from mine;

  if v_export and cardinality(v_ids) = 0 and not exists (select 1 from public.employees e where e.deleted_at is null and public._rpt_levels(e) && v_levels) then
    insert into public.report_download_log (actor, report, company_id, period_from, period_to, format, result) values (auth.uid(), p_report, v_company, p_from, p_to, p_for, 'refused');
    return jsonb_build_object('refused', true);
  end if;

  with r as materialized (
    select * from public._rpt_rows(p_report, v_ids, v_wide, v_money, p_from, p_to) x where v_status is null or x.status = v_status
  ), g as (
    -- what a money row counts as: rejected and cancelled amounts are listed on their own and never join an approved or payable figure
    select r.company, r.currency, r.pending, r.cells, case
        when p_report = 'reimbursements' then case r.status when 'submitted' then 'waiting for a decision' when 'outstanding' then 'approved, not yet on payroll'
                                                            when 'reconciled' then 'approved, on payroll' else r.status || ', not payable' end
        when p_report = 'payroll' then case when r.status in ('approved', 'sent') then 'approved' when r.status in ('rejected', 'cancelled') then r.status || ' run, not payable' else 'not yet approved' end
        when r.pending then 'not yet approved or waiting' end as grp
      from r
  ), page as (
    select r.cells, r.pending, row_number() over (order by r.company, r.name, r.day, r.key) as n from r order by n
     limit case when v_export then v_max else least(greatest(p_limit, 1), 200) end offset case when v_export then 0 else greatest(p_offset, 0) end
  ), keys as (
    select c ->> 'key' as k, ord from jsonb_array_elements(v_columns) with ordinality t(c, ord) where (c ->> 'sum')::boolean
  ), sums as (
    select g.company, g.currency, g.pending, g.grp, keys.k, keys.ord, sum((g.cells ->> keys.k)::numeric) as total, count(*) filter (where g.cells ->> keys.k is null) as unknown
      from g cross join keys group by g.company, g.currency, g.pending, g.grp, keys.k, keys.ord
  ), grouped as (
    select company, currency, pending, grp, jsonb_object_agg(k, total) as values, max(unknown) as unknown from sums group by company, currency, pending, grp
  )
  select (select count(*) from r),
         coalesce((select jsonb_agg(page.cells || case when page.pending then jsonb_build_object('_pending', true) else '{}'::jsonb end order by page.n) from page), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('company', company, 'currency', currency, 'pending', pending, 'group', grp, 'values', values) order by company, currency, pending, grp) from grouped), '[]'::jsonb)
    into v_total, v_rows, v_totals;

  if v_export then
    insert into public.report_download_log (actor, report, company_id, period_from, period_to, format, result, row_count)
    values (auth.uid(), p_report, v_company, p_from, p_to, p_for, case when v_total > v_max then 'too_large' else 'provided' end, v_total);
    if v_total > v_max then return jsonb_build_object('too_large', true, 'total_rows', v_total, 'limit', v_max); end if;
  end if;
  return jsonb_build_object('columns', v_columns, 'rows', v_rows, 'total_rows', v_total, 'totals', v_totals);
end;
$$;
revoke all on function public.rpt_report(text, date, date, jsonb, text, int, int) from public, anon, service_role;
grant execute on function public.rpt_report(text, date, date, jsonb, text, int, int) to authenticated;

-- ------------------------------------------------------------------------------------------------ which reports and filter choices this person has
create or replace function public.rpt_options()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to see reports.' using errcode = '42501'; end if;
  with mine as (
    select e.id, e.company_id, e.department_id, e.manager_id, e.first_name || ' ' || e.last_name as name, e.employee_number, l.levels
      from public.employees e cross join lateral (select public._rpt_levels(e) as levels) l where e.deleted_at is null and cardinality(l.levels) > 0
  ), have as (select coalesce(array_agg(distinct x), '{}') as levels from mine cross join unnest(mine.levels) x)
  select jsonb_build_object(
    'reports', (select jsonb_agg(jsonb_build_object('key', k, 'download', public._rpt_export_levels(k) && have.levels,
                    -- true when the screen can hold records this person may see but not download
                    'limited', not ('founder' = any(have.levels) and 'founder' = any(public._rpt_export_levels(k))) and exists (select 1 from unnest(public._rpt_view_levels(k)) v(l) where v.l = any(have.levels) and v.l <> all(public._rpt_export_levels(k)))) order by n)
                  from unnest(array['directory','leave','recovery','attendance','payroll','reimbursements','loans','internship','movements','summary']) with ordinality t(k, n), have
                 where public._rpt_view_levels(k) && have.levels),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'number', employee_number, 'company', company_id) order by name, id) from mine), '[]'::jsonb),
    'companies', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.legal_name) order by c.legal_name) from public.companies c where c.id in (select company_id from mine)), '[]'::jsonb),
    'departments', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'company', d.company_id) order by d.name) from public.departments d where d.id in (select department_id from mine)), '[]'::jsonb),
    'managers', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.first_name || ' ' || m.last_name) order by m.first_name, m.last_name) from public.employees m
                            where m.id in (select manager_id from mine where mine.levels && array['hr','finance','exec','founder'])), '[]'::jsonb),
    'own_company', (select company_id from public.employees where id = public.current_employee_id()))
    into v;
  return v;
end;
$$;
revoke all on function public.rpt_options() from public, anon, service_role;
grant execute on function public.rpt_options() to authenticated;
