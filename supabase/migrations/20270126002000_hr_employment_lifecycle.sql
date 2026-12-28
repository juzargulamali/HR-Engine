-- Row 108: employment lifecycle (contract terms, resignation and termination cases, early return, exit leave from every funding source, rehire at zero).
-- Batch 4 lifecycle brief. FORWARD ONLY after rows 104 to 107; ADDITIVE and IDEMPOTENT, one transaction. Safe to run twice. Needs rows 93 to 96 and everything to row 107.
--
-- NO DATA CHANGES at install: no ledger entry, employee, account or existing exit is altered. Scheduled exits already on record keep running. No scheduled job is added.
--
-- WHAT CHANGES FOR PEOPLE AT ONCE
--   * A NEW exit (from any signed-in path, older web build and direct calls included) needs a case that is ready: an agreed or unchanged resignation, or a termination
--     confirmed by an independent global CEO or CTO and formally communicated. Recorded exits and last-day corrections are unaffected.
--   * A new rehire starts with zero Annual and Recovery Leave; the earlier balance is separated and kept as that period's figure. People rehired before this file are NOT
--     changed: HR separates each one deliberately (lc_separate_old_balance).
--   * The manager confirms an early return and HR verifies it (one HR step). Days go back to the sources they came from, last used first.
--   * Leave paid from Recovery Leave can be reconciled at exit. A Recovery part that was not taken is recorded and NOT returned (Recovery Leave is forfeited at exit).
--
-- ROLLBACK: supabase/manual-sql/hrb4_108_90_rollback.sql, refused once any case, return, separation or recovery allocation exists. After real use, fix forward.
-- NEVER re-run 000500, 000600 or 20270126001700 alone afterwards: they would replace functions this file extends. If one was, apply this file again.
begin;

do $$
begin
  if to_regprocedure('public.leave_effective_range(date,date,date)') is null or to_regprocedure('public.hr_schedule_exit(uuid,date,timestamptz,text)') is null
     or to_regclass('public.exit_leave_records') is null or to_regprocedure('public.leave_change_open_step(uuid)') is null then
    raise exception 'Install rows 93 to 96 and 104 to 107 first. Nothing was changed.';
  end if;
end $$;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 1. Contract terms: the agreed notice period and the probation choice. NULL means unknown (nothing is inferred for existing contracts).
-- ------------------------------------------------------------------------------------------------------------------------------------------
alter table public.employment_contracts add column if not exists probation_choice text;
alter table public.employment_contracts add column if not exists notice_confirmed boolean not null default false;
alter table public.employment_contracts drop constraint if exists employment_contracts_probation_choice_check;
alter table public.employment_contracts add constraint employment_contracts_probation_choice_check check (probation_choice is null or probation_choice in ('none', '3', '4', '5', '6', 'custom'));

-- The last day of an N-month probation: N local calendar months from the start, inclusive (the day before the same date N months later; a month end is clamped by the calendar).
create or replace function public.probation_end(p_start date, p_months int)
returns date
language sql
immutable
as $$
  select (p_start + make_interval(months => p_months))::date - 1;
$$;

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
drop trigger if exists employment_contract_terms on public.employment_contracts;
create trigger employment_contract_terms before insert or update on public.employment_contracts for each row execute function public.employment_contract_terms();

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 2. Cases. No API role reads or writes these tables: the functions below decide what each person may see, so a confidential case cannot
--    leak through a table read, an activity feed or a search. The events table is the history; nothing in it is edited or removed.
-- ------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.employment_cases (
  id                 uuid primary key default gen_random_uuid(),
  employee_id        uuid not null references public.employees(id),
  company_id         uuid not null references public.companies(id),
  kind               text not null check (kind in ('resignation', 'termination')),
  status             text not null check (status in ('open', 'awaiting_approval', 'approved', 'communicated', 'scheduled', 'withdrawn', 'rejected', 'closed')),
  rev                int not null default 1,
  notice_date        date not null,               -- the resignation's own date, or the date the case was opened
  proposed_last_day  date,
  reason             text check (reason is null or length(reason) <= 2000),
  reason_given_by    uuid not null,               -- who typed it (on behalf of the employee when HR records external notice)
  on_behalf          boolean not null default false,
  channel            text check (channel is null or length(channel) <= 100),
  evidence_ref       text check (evidence_ref is null or length(evidence_ref) <= 500),
  received_on        date,
  version_no         int not null default 0,      -- the current arrangements (0 = none yet)
  reviewed_by        uuid,                        -- HR's confidential review of a termination
  approved_version   int,
  approved_by        uuid,
  approved_at        timestamptz,
  communicated_version int,
  communicated_at    timestamptz,
  communication      text check (communication is null or communication in ('in_app', 'external')),
  message            text check (message is null or length(message) <= 4000),
  employee_response  text check (employee_response is null or employee_response in ('accepted', 'clarification', 'acknowledged', 'refused', 'no_response', 'delivered_externally')),
  response_version   int,
  withdrawal_requested_at timestamptz,
  exit_id            uuid references public.employment_exits(id),
  created_at         timestamptz not null default now()
);
alter table public.employment_cases add column if not exists contract_id uuid references public.employment_contracts(id);
alter table public.employment_cases add column if not exists contract_version_no int;
alter table public.employment_cases add column if not exists contract_end_date date;
alter table public.employment_cases add column if not exists contract_conflict_at timestamptz;
alter table public.employment_cases add column if not exists response_terms_key text;   -- the exact employee-facing arrangements the answer was given for
alter table public.employment_cases add column if not exists cover_employee_id uuid references public.employees(id);
alter table public.employment_cases add column if not exists cover_until date;
alter table public.employment_cases add column if not exists cover_by uuid;
alter table public.employment_cases drop constraint if exists employment_cases_kind_check;
alter table public.employment_cases add constraint employment_cases_kind_check check (kind in ('resignation', 'termination', 'non_renewal'));
alter table public.employment_cases drop constraint if exists employment_cases_employee_response_check;
alter table public.employment_cases add constraint employment_cases_employee_response_check
  check (employee_response is null or employee_response in ('accepted', 'accepted_externally', 'clarification', 'acknowledged', 'refused', 'no_response', 'delivered_externally'));
create unique index if not exists employment_cases_one_open on public.employment_cases (employee_id, kind) where status not in ('withdrawn', 'rejected', 'closed');
create index if not exists employment_cases_company on public.employment_cases (company_id, status);

create table if not exists public.employment_case_versions (
  case_id             uuid not null references public.employment_cases(id),
  version_no          int not null,
  notice_start        date not null,
  last_day_worked     date not null,
  last_day_employed   date not null,
  access_cutoff_at    timestamptz,                 -- null: the end of the last day employed, local time
  contract_notice_days int,
  contract_notice_confirmed boolean not null,
  applied_notice_days int not null check (applied_notice_days >= 0),
  rationale           text not null check (length(btrim(rationale)) between 5 and 2000),
  instructions        text check (instructions is null or length(instructions) <= 4000),
  handover            jsonb not null default '[]'::jsonb check (jsonb_typeof(handover) = 'array'),
  prepared_by         uuid not null,
  prepared_at         timestamptz not null default now(),
  primary key (case_id, version_no),
  check (last_day_worked <= last_day_employed)
);

create table if not exists public.employment_case_events (
  id         bigint generated always as identity primary key,
  case_id    uuid not null references public.employment_cases(id),
  at         timestamptz not null default now(),
  actor      uuid,
  kind       text not null,
  version_no int,
  note       text,
  detail     jsonb not null default '{}'::jsonb
);
create index if not exists employment_case_events_case on public.employment_case_events (case_id, id);

alter table public.employment_cases enable row level security;
alter table public.employment_case_versions enable row level security;
alter table public.employment_case_events enable row level security;
revoke all on public.employment_cases, public.employment_case_versions, public.employment_case_events from public, anon, authenticated;

create or replace function public.lc_history_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_table_name = 'employment_case_versions' and tg_op = 'UPDATE' and auth.uid() is not null
     and (to_jsonb(new) - 'handover') = (to_jsonb(old) - 'handover') then
    return new;   -- only the done marks of handover items move
  end if;
  if auth.uid() is null then return coalesce(new, old); end if;
  raise exception 'The history of an employment case is never edited or removed.' using errcode = '42501';
end;
$$;
drop trigger if exists lc_history_guard on public.employment_case_versions;
create trigger lc_history_guard before update or delete on public.employment_case_versions for each row execute function public.lc_history_guard();
drop trigger if exists lc_history_guard on public.employment_case_events;
create trigger lc_history_guard before update or delete on public.employment_case_events for each row execute function public.lc_history_guard();

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 3. Who is who
-- ------------------------------------------------------------------------------------------------------------------------------------------
-- A global founder: an active account holding an all-companies, all-countries CEO or CTO grant, not a leaver. A company or country grant alone is not enough.
create or replace function public._lc_founder(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
                  where ur.user_id = p_user and ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null
                    and pr.is_active and pr.account_status <> 'deactivated'
                    and not exists (select 1 from public.employees e where e.user_id = ur.user_id and (e.employment_status = 'terminated' or e.deleted_at is not null)));
$$;
revoke all on function public._lc_founder(uuid) from public, anon, authenticated, service_role;

-- What the signed-in person is to this employee.
create or replace function public._lc_roles(p_employee public.employees)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when auth.uid() is null or not public.pay_session_active() then jsonb_build_object('active', false)
    else jsonb_build_object('active', true,
      'subject', p_employee.user_id is not distinct from auth.uid(),
      'hr', public.has_role('hr_admin', p_employee.company_id, p_employee.country_code) or public.has_role('hr_admin', p_employee.company_id),
      'exec', public.has_role('ceo', p_employee.company_id, p_employee.country_code) or public.has_role('cto', p_employee.company_id, p_employee.country_code),
      'founder', public._lc_founder(auth.uid())) end;
$$;
revoke all on function public._lc_roles(public.employees) from public, anon, authenticated, service_role;

create or replace function public._lc_case_manager(p_case public.employment_cases)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and public.pay_session_active() and exists (
    select 1 from public.employees e
      join public.employees me on me.user_id = auth.uid() and me.deleted_at is null and me.employment_status <> 'terminated'
     where e.id = p_case.employee_id and me.id <> e.id
       and (me.id = e.manager_id
            or (me.id = p_case.cover_employee_id and p_case.cover_until >= public.leave_local_today(e.country_code) and me.company_id = e.company_id)));
$$;
revoke all on function public._lc_case_manager(public.employment_cases) from public, anon, authenticated, service_role;

-- Who is told to act for the manager: the direct manager and an unexpired cover, when they can sign in.
create or replace function public._lc_manager_users(p_case uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(m.user_id), '{}') from public.employment_cases c
    join public.employees e on e.id = c.employee_id
    join public.employees m on (m.id = e.manager_id or (m.id = c.cover_employee_id and c.cover_until >= public.leave_local_today(e.country_code)))
   where c.id = p_case and m.user_id is not null and m.deleted_at is null and m.employment_status <> 'terminated';
$$;
revoke all on function public._lc_manager_users(uuid) from public, anon, authenticated, service_role;

-- Both all-companies CEO and CTO are told that a resignation exists: information only, once each, with no link, no reason and no task.
create or replace function public._lc_tell_executives(p_case uuid, p_already uuid[])
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notifications (user_id, type, payload)
  select distinct ur.user_id, 'resignation_notice', jsonb_build_object('key', c.id,
           'text', format('Resignation recorded: %s, %s, proposed last day %s. For information only.', btrim(e.first_name || ' ' || e.last_name), co.legal_name, to_char(c.proposed_last_day, 'DD Mon YYYY')))
    from public.employment_cases c
    join public.employees e on e.id = c.employee_id
    join public.companies co on co.id = c.company_id
    join public.user_roles ur on public._lc_founder(ur.user_id)
   where c.id = p_case and c.kind = 'resignation'
     and ur.user_id is distinct from auth.uid() and ur.user_id is distinct from e.user_id and not (ur.user_id = any (coalesce(p_already, '{}')))
     and not exists (select 1 from public.notifications n where n.user_id = ur.user_id and n.type = 'resignation_notice' and n.payload ->> 'key' = c.id::text);
$$;
revoke all on function public._lc_tell_executives(uuid, uuid[]) from public, anon, authenticated, service_role;

-- The contract a non-renewal was confirmed for is still the latest one, unchanged and fixed-term.
create or replace function public._lc_contract_stands(p_case uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.employment_cases c join public.employment_contracts k on k.id = c.contract_id
                  where c.id = p_case and k.contract_type = 'fixed_term' and k.end_date = c.contract_end_date and c.contract_conflict_at is null
                    and not exists (select 1 from public.employment_contracts n where n.employee_id = c.employee_id and n.version_no > k.version_no));
$$;
revoke all on function public._lc_contract_stands(uuid) from public, anon, authenticated, service_role;

-- A renewal (or any change to the end date) cancels a not-yet-effective exit that rested on the old date, and hands the case back to HR.
-- An exit that has already taken effect is never reversed by a contract.
create or replace function public.employment_contract_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
begin
  if tg_op = 'UPDATE' and new.end_date is not distinct from old.end_date and new.contract_type = old.contract_type then return null; end if;
  e := public._hr_lock_employee(new.employee_id);
  if tg_op = 'INSERT' and auth.uid() is not null and e.employment_status = 'terminated' and new.start_date > e.termination_date then
    raise exception 'Employment has already ended, so a renewal cannot bring it back. Use Rehire if the person returns.' using errcode = '23514';
  end if;
  for c in select * from public.employment_cases x where x.employee_id = new.employee_id and x.kind = 'non_renewal' and x.status not in ('withdrawn', 'rejected', 'closed')
             and x.contract_conflict_at is null and (tg_op = 'INSERT' or x.contract_id = new.id) for update loop
    continue when c.exit_id is not null and exists (select 1 from public.employment_exits x where x.id = c.exit_id and x.status = 'effective');
    update public.employment_cases set contract_conflict_at = now(), rev = rev + 1 where id = c.id;
    update public.employment_exits set status = 'cancelled', cancelled_at = now(), cancelled_by = coalesce(auth.uid(), scheduled_by),
           cancel_reason = 'The contract changed after non-renewal was confirmed, so this scheduled end was stopped. HR decides what happens next.'
     where id = c.exit_id and status = 'scheduled';
    perform public._lc_event(c.id, 'contract_changed', 'The contract changed after non-renewal was confirmed.');
    perform public._lc_notify(public._lc_hr_users(c.company_id), 'exit_case', jsonb_build_object('key', c.id || ':contract', 'case_id', c.id, 'text', 'A contract changed after non-renewal was confirmed. HR needs to decide.'));
  end loop;
  return null;
end;
$$;
revoke all on function public.employment_contract_changed() from public, anon, authenticated, service_role;
drop trigger if exists employment_contract_changed on public.employment_contracts;
create trigger employment_contract_changed after insert or update on public.employment_contracts for each row execute function public.employment_contract_changed();

-- What the employee is asked to agree to. Internal notes and handover done marks are not part of it.
create or replace function public._lc_terms_key(p_case uuid, p_version int)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select md5(jsonb_build_array(v.notice_start, v.last_day_worked, v.last_day_employed, coalesce(v.access_cutoff_at, ((v.last_day_employed + 1)::timestamp at time zone public.hr_business_time_zone(e.country_code))),
                               v.applied_notice_days, coalesce(v.instructions, ''),
                               (select coalesce(jsonb_agg(h - 'done'), '[]'::jsonb) from jsonb_array_elements(v.handover) h))::text)
    from public.employment_case_versions v join public.employment_cases c on c.id = v.case_id join public.employees e on e.id = c.employee_id
   where v.case_id = p_case and v.version_no = p_version;
$$;
revoke all on function public._lc_terms_key(uuid, int) from public, anon, authenticated, service_role;

create or replace function public._lc_notify(p_users uuid[], p_type text, p_payload jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notifications (user_id, type, payload)
  select distinct u, p_type, p_payload from unnest(p_users) u
   where u is not null and u is distinct from auth.uid()
     and exists (select 1 from public.profiles pr where pr.id = u and pr.is_active and pr.account_status <> 'deactivated')
     and not exists (select 1 from public.notifications n where n.user_id = u and n.type = p_type and n.read_at is null and n.payload ->> 'key' = p_payload ->> 'key');
$$;
revoke all on function public._lc_notify(uuid[], text, jsonb) from public, anon, authenticated, service_role;

create or replace function public._lc_hr_users(p_company uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct ur.user_id), '{}') from public.user_roles ur
   where ur.role = 'hr_admin' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = p_company);
$$;
revoke all on function public._lc_hr_users(uuid) from public, anon, authenticated, service_role;

drop function if exists public._lc_manager_user(uuid);

create or replace function public._lc_event(p_case uuid, p_kind text, p_note text default null, p_detail jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.employment_case_events (case_id, actor, kind, version_no, note, detail)
  select c.id, auth.uid(), p_kind, nullif(c.version_no, 0), p_note, p_detail from public.employment_cases c where c.id = p_case;
$$;
revoke all on function public._lc_event(uuid, text, text, jsonb) from public, anon, authenticated, service_role;

-- Why this case cannot be put on the employment record yet, or null when it can. One rule for the screen, the schedule call and the exit guard.
create or replace function public._lc_not_ready(p_case uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  v public.employment_case_versions%rowtype;
begin
  select * into c from public.employment_cases where id = p_case;
  if c.id is null or c.status in ('withdrawn', 'rejected', 'closed') then return 'This case is closed.'; end if;
  if c.status = 'scheduled' then return 'This case is already on the employment record.'; end if;
  if c.version_no = 0 then return 'HR has not confirmed the arrangements yet.'; end if;
  select * into v from public.employment_case_versions where case_id = c.id and version_no = c.version_no;
  if exists (select 1 from public.employment_cases o where o.employee_id = c.employee_id and o.id <> c.id and o.status not in ('withdrawn', 'rejected', 'closed')) then
    return 'Another open exit case exists for this person. HR closes one of them first.';
  end if;
  if c.withdrawal_requested_at is not null then return 'A withdrawal request is waiting for HR''s answer.'; end if;
  if c.kind = 'resignation' then
    -- agreement is to the exact arrangements shown (notice, dates, handover, instructions, access time), not to the last day alone
    if not coalesce(c.employee_response in ('accepted', 'accepted_externally') and c.response_terms_key = public._lc_terms_key(c.id, c.version_no), false) then
      return 'The employee has to accept these arrangements first. Their resignation stays on record.';
    end if;
  elsif c.kind = 'non_renewal' then
    if not public._lc_contract_stands(c.id) then return 'The contract changed after non-renewal was confirmed. Close this case, or start again from the current contract.'; end if;
    if v.last_day_employed is distinct from c.contract_end_date then return 'A non-renewal ends on the recorded contract end date.'; end if;
    if c.communicated_version is distinct from c.version_no then return 'HR has not recorded that the non-renewal was communicated.'; end if;
  else
    if c.approved_version is distinct from c.version_no then return 'This version has not been confirmed by an independent CEO or CTO.'; end if;
    if c.communicated_version is distinct from c.version_no then return 'HR has not recorded that this decision was communicated.'; end if;
  end if;
  return null;
end;
$$;
revoke all on function public._lc_not_ready(uuid) from public, anon, authenticated, service_role;

-- THE GATE. Every signed-in path that records a new exit passes here: End employment, the older form, an older web build and a direct call.
create or replace function public.employment_exit_case_gate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  v_reason text;
  v_cutoff timestamptz;
begin
  if auth.uid() is null then return new; end if;   -- owner maintenance and fixtures, as every guard here
  select x.* into c from public.employment_cases x
   where x.employee_id = new.employee_id and x.status in ('open', 'awaiting_approval', 'approved', 'communicated')
     and exists (select 1 from public.employment_case_versions v where v.case_id = x.id and v.version_no = x.version_no and v.last_day_employed = new.last_day)
   order by x.kind desc limit 1 for update;
  if c.id is null then
    raise exception 'Employment is ended from an exit case. Open or finish a resignation or termination case for this person with % as the last day, then schedule it from the case.', new.last_day using errcode = '55000', hint = 'exit_case_required';
  end if;
  v_reason := public._lc_not_ready(c.id);
  if v_reason is not null then
    raise exception '%', v_reason using errcode = '55000', hint = 'exit_case_not_ready';
  end if;
  select coalesce(v.access_cutoff_at, ((v.last_day_employed + 1)::timestamp at time zone new.time_zone)) into v_cutoff
    from public.employment_case_versions v where v.case_id = c.id and v.version_no = c.version_no;
  if new.access_cutoff_at is distinct from v_cutoff then
    raise exception 'The case sets access to end at % (%). Use that time, or change the arrangements on the case first.', to_char(v_cutoff at time zone new.time_zone, 'DD Mon YYYY HH24:MI'), new.time_zone
      using errcode = '55000', hint = 'exit_case_cutoff';
  end if;
  return new;
end;
$$;
revoke all on function public.employment_exit_case_gate() from public, anon, authenticated, service_role;
drop trigger if exists employment_exit_case_gate on public.employment_exits;
create trigger employment_exit_case_gate before insert on public.employment_exits for each row execute function public.employment_exit_case_gate();

-- Keeps the case in step with its exit record, however the record was written.
create or replace function public.employment_exit_case_link()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_case uuid;
begin
  if tg_op = 'INSERT' then
    select x.id into v_case from public.employment_cases x
     where x.employee_id = new.employee_id and x.status in ('open', 'approved', 'communicated') and x.contract_conflict_at is null
       and exists (select 1 from public.employment_case_versions v where v.case_id = x.id and v.version_no = x.version_no and v.last_day_employed = new.last_day)
     order by x.kind desc limit 1;
    if v_case is not null then
      update public.employment_cases set status = 'scheduled', exit_id = new.id, rev = rev + 1 where id = v_case;
      perform public._lc_event(v_case, 'scheduled', null, jsonb_build_object('last_day', new.last_day));
    end if;
  elsif new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.employment_cases set status = case kind when 'termination' then 'communicated' else 'open' end, exit_id = null, rev = rev + 1
     where exit_id = new.id and status = 'scheduled' returning id into v_case;
    if v_case is not null then perform public._lc_event(v_case, 'schedule_cancelled', new.cancel_reason); end if;
  end if;
  return null;
end;
$$;
revoke all on function public.employment_exit_case_link() from public, anon, authenticated, service_role;
drop trigger if exists employment_exit_case_link on public.employment_exits;
create trigger employment_exit_case_link after insert or update of status on public.employment_exits for each row execute function public.employment_exit_case_link();

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 4. Case actions. Every one: active session, role checked here, employee then case locked, and the revision the screen showed.
-- ------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public._lc_lock(p_case uuid, p_expected_rev int)
returns public.employment_cases
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
begin
  select * into c from public.employment_cases where id = p_case;
  if c.id is null then raise exception 'This case was not found, or it is not yours to open.' using errcode = '42501'; end if;
  perform public._hr_lock_employee(c.employee_id);
  select * into c from public.employment_cases where id = p_case for update;
  if p_expected_rev is distinct from c.rev then
    raise exception 'This case changed while the page was open, so nothing was saved. Reload and check it.' using errcode = '55000', hint = 'stale_case';
  end if;
  return c;
end;
$$;
revoke all on function public._lc_lock(uuid, int) from public, anon, authenticated, service_role;

create or replace function public._lc_open(p_employee public.employees, p_kind text, p_notice date, p_last date, p_reason text, p_behalf boolean, p_channel text, p_evidence text, p_received date)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if p_employee.employment_status = 'terminated' then raise exception 'This person''s employment has already ended.' using errcode = '23514'; end if;
  select * into c from public.employment_cases where employee_id = p_employee.id and kind = p_kind and status not in ('withdrawn', 'rejected', 'closed') for update;
  if c.id is not null then
    if c.proposed_last_day is not distinct from p_last and c.reason is not distinct from v_reason and c.reason_given_by = auth.uid() then return c.id; end if;
    raise exception 'There is already an open % for this person. Continue that one.', p_kind using errcode = '23505';
  end if;
  insert into public.employment_cases (employee_id, company_id, kind, status, notice_date, proposed_last_day, reason, reason_given_by, on_behalf, channel, evidence_ref, received_on)
  values (p_employee.id, p_employee.company_id, p_kind, 'open', p_notice, p_last, v_reason, auth.uid(), p_behalf, p_channel, p_evidence, p_received)
  returning * into c;
  perform public._lc_event(c.id, case when p_behalf then 'recorded_on_behalf' else 'opened' end, v_reason,
    jsonb_strip_nulls(jsonb_build_object('notice_date', p_notice, 'proposed_last_day', p_last, 'channel', p_channel, 'evidence_ref', p_evidence, 'received_on', p_received)));
  return c.id;
end;
$$;
revoke all on function public._lc_open(public.employees, text, date, date, text, boolean, text, text, date) from public, anon, authenticated, service_role;

create or replace function public.lc_submit_resignation(p_proposed_last_day date, p_reason text default null, p_letter_ref text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e public.employees%rowtype;
  v_today date;
  v_id uuid;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in with an active account to send a resignation.' using errcode = '42501'; end if;
  select * into e from public.employees where user_id = auth.uid() and deleted_at is null;
  if e.id is null then raise exception 'No employee record is linked to your account.' using errcode = '42501'; end if;
  e := public._hr_lock_employee(e.id);
  v_today := public.leave_local_today(e.country_code);
  if p_proposed_last_day is null or p_proposed_last_day < v_today then raise exception 'Choose a proposed last day, today or later.' using errcode = '23514'; end if;
  v_id := public._lc_open(e, 'resignation', v_today, p_proposed_last_day, p_reason, false, null, nullif(btrim(coalesce(p_letter_ref, '')), ''), null);
  perform public._lc_notify(public._lc_hr_users(e.company_id) || public._lc_manager_users(v_id), 'exit_case', jsonb_build_object('key', v_id, 'case_id', v_id, 'text', 'A resignation was sent.'));
  perform public._lc_tell_executives(v_id, public._lc_hr_users(e.company_id) || public._lc_manager_users(v_id));
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.lc_record_external_resignation(p_employee_id uuid, p_received_on date, p_channel text, p_evidence_ref text, p_proposed_last_day date, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e public.employees%rowtype;
  r jsonb;
  v_id uuid;
begin
  e := public._hr_lock_employee(p_employee_id);
  r := public._lc_roles(e);
  if e.id is null or not coalesce((r ->> 'hr')::boolean, false) or (r ->> 'subject')::boolean then
    raise exception 'Only HR records a resignation received outside the system, and never their own.' using errcode = '42501';
  end if;
  if p_received_on is null or p_received_on > public.leave_local_today(e.country_code) then raise exception 'Enter the date it was received (not in the future).' using errcode = '23514'; end if;
  if length(btrim(coalesce(p_channel, ''))) < 2 or length(btrim(coalesce(p_evidence_ref, ''))) < 3 then
    raise exception 'Say how it was received and where the evidence is kept.' using errcode = '23514';
  end if;
  if p_proposed_last_day is null or p_proposed_last_day < p_received_on then raise exception 'Enter the proposed last day, on or after the date received.' using errcode = '23514'; end if;
  v_id := public._lc_open(e, 'resignation', p_received_on, p_proposed_last_day, p_reason, true, btrim(p_channel), btrim(p_evidence_ref), p_received_on);
  perform public._lc_notify(public._lc_hr_users(e.company_id) || public._lc_manager_users(v_id) || e.user_id, 'exit_case', jsonb_build_object('key', v_id, 'case_id', v_id, 'text', 'A resignation was recorded.'));
  perform public._lc_tell_executives(v_id, public._lc_hr_users(e.company_id) || public._lc_manager_users(v_id));
  return jsonb_build_object('id', v_id);
end;
$$;

-- The manager or HR answers a resignation: accept, decline the proposed date with a reason, or propose another day. None of these removes or vetoes the resignation.
create or replace function public.lc_respond(p_case_id uuid, p_expected_rev int, p_response text, p_note text default null, p_proposed_last_day date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if c.kind <> 'resignation' or c.status <> 'open' or (r ->> 'subject')::boolean or not ((r ->> 'hr')::boolean or public._lc_case_manager(c)) then
    raise exception 'Only the direct manager, their recorded cover or HR answers an open resignation.' using errcode = '42501';
  end if;
  if p_response is null or p_response not in ('accept', 'decline', 'propose') then raise exception 'Choose accept, decline or propose another date.' using errcode = '22023'; end if;
  if p_response <> 'accept' and length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Give a reason.' using errcode = '23514'; end if;
  if p_response = 'propose' and p_proposed_last_day is null then raise exception 'Enter the date you propose.' using errcode = '23514'; end if;
  update public.employment_cases set rev = rev + 1 where id = c.id;
  perform public._lc_event(c.id, 'response_' || p_response, nullif(btrim(coalesce(p_note, '')), ''), jsonb_strip_nulls(jsonb_build_object('proposed_last_day', p_proposed_last_day, 'as', case when public._lc_case_manager(c) then 'manager' else 'hr' end)));
  perform public._lc_notify(public._lc_hr_users(c.company_id), 'exit_case', jsonb_build_object('key', c.id, 'case_id', c.id, 'text', 'A resignation was answered.'));
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1);
end;
$$;

-- Termination is opened only by HR, a CEO or a CTO whose grant covers the person. It is confidential until HR records formal communication: nobody else is told.
create or replace function public.lc_initiate_termination(p_employee_id uuid, p_proposed_last_day date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e public.employees%rowtype;
  r jsonb;
  v_id uuid;
begin
  e := public._hr_lock_employee(p_employee_id);
  r := public._lc_roles(e);
  if e.id is null or not coalesce((r ->> 'hr')::boolean or (r ->> 'exec')::boolean, false) or (r ->> 'subject')::boolean then
    raise exception 'Only HR, a CEO or a CTO responsible for this person may open a termination case, and never their own.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Record the reason (5 characters or more).' using errcode = '23514'; end if;
  if p_proposed_last_day is null then raise exception 'Enter the proposed last day.' using errcode = '23514'; end if;
  v_id := public._lc_open(e, 'termination', public.leave_local_today(e.country_code), p_proposed_last_day, p_reason, false, null, null, null);
  perform public._lc_notify(public._lc_hr_users(e.company_id), 'exit_case', jsonb_build_object('key', v_id, 'case_id', v_id, 'text', 'A confidential employment case needs HR review.'));
  return jsonb_build_object('id', v_id);
end;
$$;

-- HR confirms that a fixed-term contract will NOT be renewed. Time passing alone never does this, and nothing ends until the case is scheduled.
create or replace function public.lc_open_non_renewal(p_employee_id uuid, p_contract_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e public.employees%rowtype;
  r jsonb;
  k public.employment_contracts%rowtype;
  v_id uuid;
begin
  e := public._hr_lock_employee(p_employee_id);
  r := public._lc_roles(e);
  if e.id is null or not coalesce((r ->> 'hr')::boolean, false) or (r ->> 'subject')::boolean then raise exception 'Only HR confirms a non-renewal, and never their own.' using errcode = '42501'; end if;
  select * into k from public.employment_contracts x where x.employee_id = e.id order by x.version_no desc limit 1;
  if k.id is null or k.id is distinct from p_contract_id then raise exception 'The contract changed while the page was open. Reload and check it.' using errcode = '55000'; end if;
  if k.contract_type <> 'fixed_term' or k.end_date is null then raise exception 'Only a fixed-term contract with a recorded end date expires. For anything else use a resignation or termination case.' using errcode = '23514'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Record the decision not to renew (5 characters or more).' using errcode = '23514'; end if;
  v_id := public._lc_open(e, 'non_renewal', public.leave_local_today(e.country_code), k.end_date, p_reason, false, null, null, null);
  update public.employment_cases set contract_id = k.id, contract_version_no = k.version_no, contract_end_date = k.end_date where id = v_id and contract_id is null;
  return jsonb_build_object('id', v_id);
end;
$$;

-- HR authorises a named colleague to act for the manager on this resignation, until a date. Ending it early: send no person.
create or replace function public.lc_set_cover(p_case_id uuid, p_expected_rev int, p_cover_employee_id uuid, p_until date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  m public.employees%rowtype;
  r jsonb;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if c.kind <> 'resignation' or c.status not in ('open', 'scheduled') or not (r ->> 'hr')::boolean or (r ->> 'subject')::boolean then raise exception 'Only HR records cover, on an open resignation.' using errcode = '42501'; end if;
  if p_cover_employee_id is not null then
    select * into m from public.employees where id = p_cover_employee_id and deleted_at is null;
    if m.id is null or m.id = e.id or m.company_id <> e.company_id or m.employment_status = 'terminated' or m.user_id is null then
      raise exception 'Choose a current colleague of the same company who can sign in.' using errcode = '23514';
    end if;
    if p_until is null or p_until < public.leave_local_today(e.country_code) then raise exception 'Enter the last day the cover applies.' using errcode = '23514'; end if;
    if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Say why the cover is authorised.' using errcode = '23514'; end if;
  end if;
  update public.employment_cases set cover_employee_id = p_cover_employee_id, cover_until = case when p_cover_employee_id is null then null else p_until end, cover_by = auth.uid(), rev = rev + 1 where id = c.id;
  perform public._lc_event(c.id, case when p_cover_employee_id is null then 'cover_ended' else 'cover_recorded' end, nullif(btrim(coalesce(p_reason, '')), ''),
    jsonb_strip_nulls(jsonb_build_object('cover', btrim(m.first_name || ' ' || m.last_name), 'until', p_until)));
  if p_cover_employee_id is not null then
    perform public._lc_notify(array[m.user_id], 'exit_case', jsonb_build_object('key', c.id || ':cover:' || c.rev, 'case_id', c.id, 'text', 'HR asked you to cover the manager on a resignation.'));
  end if;
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1);
end;
$$;

-- HR confirms the arrangements. A new version invalidates the approval, the communication and the employee's answer given for an older one.
drop function if exists public.lc_save_terms(uuid, int, date, date, date, timestamptz, int, text, text, jsonb);
create or replace function public.lc_save_terms(p_case_id uuid, p_expected_rev int, p_notice_start date, p_last_day_worked date, p_last_day_employed date, p_access_cutoff_at timestamptz,
                                                p_applied_notice_days int, p_rationale text, p_instructions text default null, p_handover jsonb default '[]'::jsonb, p_default_cutoff boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
  k record;
  v_item jsonb;
  v_hand jsonb := '[]'::jsonb;
  v_prev public.employment_case_versions%rowtype;
  v_cutoff timestamptz := p_access_cutoff_at;
  v_key text;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if not (r ->> 'hr')::boolean or (r ->> 'subject')::boolean then raise exception 'Only HR confirms the arrangements, and never their own.' using errcode = '42501'; end if;
  if c.status in ('scheduled', 'withdrawn', 'rejected', 'closed') then raise exception 'These arrangements can no longer be changed here. Cancel the schedule first.' using errcode = '55000'; end if;
  if p_notice_start is null or p_last_day_worked is null or p_last_day_employed is null then raise exception 'Enter the notice start, the last day worked and the last day employed.' using errcode = '23514'; end if;
  if p_last_day_worked > p_last_day_employed then raise exception 'The last day worked cannot be after the last day employed.' using errcode = '23514'; end if;
  if p_last_day_employed < e.hire_date then raise exception 'The last day cannot be before the start date (%).', e.hire_date using errcode = '23514'; end if;
  if p_applied_notice_days is null or p_applied_notice_days < 0 then raise exception 'Enter the notice days that apply (0 or more).' using errcode = '23514'; end if;
  if length(btrim(coalesce(p_rationale, ''))) < 5 then raise exception 'Record why these arrangements are correct (contract, country rule, leave during notice, any variation).' using errcode = '23514'; end if;
  if jsonb_typeof(coalesce(p_handover, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_handover, '[]'::jsonb)) > 30 then raise exception 'List at most 30 handover items.' using errcode = '23514'; end if;
  for v_item in select * from jsonb_array_elements(coalesce(p_handover, '[]'::jsonb)) loop
    if length(btrim(coalesce(v_item ->> 'item', ''))) < 2 then raise exception 'Each handover item needs a description.' using errcode = '23514'; end if;
    v_hand := v_hand || jsonb_build_object('item', btrim(v_item ->> 'item'), 'owner', btrim(coalesce(v_item ->> 'owner', '')), 'due', nullif(v_item ->> 'due', ''), 'done', false);
  end loop;
  if c.kind = 'non_renewal' then
    if not public._lc_contract_stands(c.id) then raise exception 'The contract changed after non-renewal was confirmed. Close this case, or start again from the current contract.' using errcode = '55000'; end if;
    if p_last_day_employed <> c.contract_end_date then
      raise exception 'A non-renewal ends on the recorded contract end date (%). Ending earlier is a termination case.', to_char(c.contract_end_date, 'DD Mon YYYY') using errcode = '23514';
    end if;
  end if;
  select * into v_prev from public.employment_case_versions where case_id = c.id and version_no = c.version_no;
  if p_default_cutoff then
    v_cutoff := null;
  elsif p_access_cutoff_at is null and v_prev.access_cutoff_at is not null then
    if v_prev.last_day_employed <> p_last_day_employed then
      raise exception 'The last day changed. Set the time access ends for the new day, or choose the end of the last day.' using errcode = '23514';
    end if;
    v_cutoff := v_prev.access_cutoff_at;
  end if;
  select k2.notice_period_days, k2.notice_confirmed into k from public.employment_contracts k2 where k2.employee_id = e.id and k2.is_current limit 1;
  insert into public.employment_case_versions (case_id, version_no, notice_start, last_day_worked, last_day_employed, access_cutoff_at, contract_notice_days, contract_notice_confirmed,
                                               applied_notice_days, rationale, instructions, handover, prepared_by)
  values (c.id, c.version_no + 1, p_notice_start, p_last_day_worked, p_last_day_employed, v_cutoff, k.notice_period_days, coalesce(k.notice_confirmed, false),
          p_applied_notice_days, btrim(p_rationale), nullif(btrim(coalesce(p_instructions, '')), ''), v_hand, auth.uid());
  update public.employment_cases set version_no = version_no + 1, rev = rev + 1, status = 'open', reviewed_by = null where id = c.id;
  perform public._lc_event(c.id, 'terms_saved', btrim(p_rationale), jsonb_build_object('last_day_worked', p_last_day_worked, 'last_day_employed', p_last_day_employed, 'applied_notice_days', p_applied_notice_days));
  v_key := public._lc_terms_key(c.id, c.version_no + 1);
  if c.employee_response in ('accepted', 'accepted_externally') and c.response_terms_key = v_key then
    update public.employment_cases set response_version = version_no where id = c.id;
  elsif c.kind = 'resignation' then
    perform public._lc_notify(array[e.user_id], 'exit_case', jsonb_build_object('key', c.id || ':v' || (c.version_no + 1), 'case_id', c.id, 'text', 'HR sent the arrangements for your resignation.'));
  end if;
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1, 'version_no', c.version_no + 1);
end;
$$;

-- Termination: HR's confidential review sends exactly this version to an independent founder.
create or replace function public.lc_submit_for_approval(p_case_id uuid, p_expected_rev int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
  v_founders uuid[];
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if c.kind <> 'termination' or not (r ->> 'hr')::boolean or (r ->> 'subject')::boolean then raise exception 'Only HR sends a termination case for confirmation.' using errcode = '42501'; end if;
  if c.status <> 'open' or c.version_no = 0 then raise exception 'Confirm the arrangements first.' using errcode = '55000'; end if;
  update public.employment_cases set status = 'awaiting_approval', reviewed_by = auth.uid(), rev = rev + 1 where id = c.id;
  perform public._lc_event(c.id, 'sent_for_confirmation');
  select coalesce(array_agg(distinct ur.user_id), '{}') into v_founders from public.user_roles ur
   where public._lc_founder(ur.user_id) and ur.user_id is distinct from c.reason_given_by and ur.user_id is distinct from auth.uid() and ur.user_id is distinct from e.user_id;
  perform public._lc_notify(v_founders, 'exit_case', jsonb_build_object('key', c.id || ':v' || c.version_no, 'case_id', c.id, 'text', 'A confidential employment case is waiting for your decision.'));
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1, 'approver_available', cardinality(v_founders) > 0);
end;
$$;

create or replace function public.lc_decide_termination(p_case_id uuid, p_expected_rev int, p_approve boolean, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  if auth.uid() is null or not public.pay_session_active() or not public._lc_founder(auth.uid()) then
    raise exception 'Only a CEO or CTO for all companies decides a termination.' using errcode = '42501';
  end if;
  if e.user_id is not distinct from auth.uid() or c.reason_given_by = auth.uid() or c.reviewed_by = auth.uid() then
    raise exception 'The person concerned, the initiator and the HR reviewer cannot confirm this case. Another eligible CEO or CTO decides it.' using errcode = '42501';
  end if;
  if c.kind <> 'termination' or c.status <> 'awaiting_approval' then raise exception 'This case is not waiting for a decision. Reload the page.' using errcode = '55000'; end if;
  if p_approve is null then raise exception 'Choose confirm or decline.' using errcode = '22023'; end if;
  if not p_approve and length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Give a reason for declining.' using errcode = '23514'; end if;
  if p_approve then
    update public.employment_cases set status = 'approved', approved_version = version_no, approved_by = auth.uid(), approved_at = now(), rev = rev + 1 where id = c.id;
  else
    update public.employment_cases set status = 'rejected', rev = rev + 1 where id = c.id;
  end if;
  perform public._lc_event(c.id, case when p_approve then 'confirmed' else 'declined' end, nullif(btrim(coalesce(p_note, '')), ''));
  perform public._lc_notify(public._lc_hr_users(c.company_id), 'exit_case', jsonb_build_object('key', c.id || ':decided:' || c.version_no, 'case_id', c.id, 'text', 'A confidential employment case was decided.'));
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1);
end;
$$;

-- HR records formal communication. Only the message and the arrangements become visible to the employee.
create or replace function public.lc_record_communication(p_case_id uuid, p_expected_rev int, p_method text, p_message text, p_evidence_ref text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if c.kind not in ('termination', 'non_renewal') or not (r ->> 'hr')::boolean or (r ->> 'subject')::boolean then raise exception 'Only HR records the communication.' using errcode = '42501'; end if;
  if c.kind = 'termination' and (c.status not in ('approved', 'communicated') or c.approved_version is distinct from c.version_no) then raise exception 'This version has not been confirmed, so it cannot be communicated.' using errcode = '55000'; end if;
  if c.kind = 'non_renewal' and (c.status not in ('open', 'communicated') or c.version_no = 0 or not public._lc_contract_stands(c.id)) then
    raise exception 'Confirm the arrangements for the current contract first.' using errcode = '55000';
  end if;
  if p_method is null or p_method not in ('in_app', 'external') then raise exception 'Choose how it was communicated.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_message, ''))) < 5 then raise exception 'Enter the approved message for the employee.' using errcode = '23514'; end if;
  if p_method = 'external' and length(btrim(coalesce(p_evidence_ref, ''))) < 3 then raise exception 'Say where the delivery evidence is kept.' using errcode = '23514'; end if;
  update public.employment_cases set status = 'communicated', communicated_version = version_no, communicated_at = now(), communication = p_method, message = btrim(p_message),
         employee_response = case when p_method = 'external' then 'delivered_externally' end, response_version = case when p_method = 'external' then version_no end, rev = rev + 1
   where id = c.id;
  perform public._lc_event(c.id, 'communicated', null, jsonb_strip_nulls(jsonb_build_object('method', p_method, 'evidence_ref', nullif(btrim(coalesce(p_evidence_ref, '')), ''), 'message', btrim(p_message))));
  perform public._lc_notify(array[e.user_id] || public._lc_manager_users(c.id), 'exit_case', jsonb_build_object('key', c.id || ':told:' || c.version_no, 'case_id', c.id, 'text', 'There is an update about an employment arrangement.'));
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1);
end;
$$;

-- The employee's answer to exactly the version shown. Acknowledging receipt is not agreeing to changed terms. HR may record a refusal or no response; never an acceptance.
create or replace function public.lc_employee_answer(p_case_id uuid, p_expected_rev int, p_answer text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
  v_subject boolean;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  v_subject := coalesce((r ->> 'subject')::boolean, false);
  if c.version_no = 0 or c.status in ('withdrawn', 'rejected', 'closed') or (c.kind <> 'resignation' and c.communicated_version is distinct from c.version_no) then
    raise exception 'This case was not found, or it is not yours to answer.' using errcode = '42501';
  end if;
  if v_subject then
    if p_answer is null or (c.kind = 'resignation' and p_answer not in ('accepted', 'clarification'))
       or (c.kind <> 'resignation' and p_answer not in ('acknowledged', 'accepted', 'clarification', 'refused')) then
      raise exception 'Choose one of the answers shown.' using errcode = '22023';
    end if;
  elsif coalesce((r ->> 'hr')::boolean, false) and p_answer = 'accepted_externally' and c.kind = 'resignation' then
    -- only for someone who has no account to answer with: the written agreement is the evidence
    if e.user_id is not null and exists (select 1 from public.profiles pr where pr.id = e.user_id and pr.is_active and pr.account_status <> 'deactivated') then
      raise exception 'This person can sign in, so they accept the arrangements themselves.' using errcode = '42501';
    end if;
    if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say where the written agreement is kept.' using errcode = '23514'; end if;
  elsif not coalesce((r ->> 'hr')::boolean, false) or p_answer is null or p_answer not in ('refused', 'no_response', 'delivered_externally') then
    raise exception 'Only the employee accepts or asks for clarification. HR may record a refusal, no response or external delivery.' using errcode = '42501';
  end if;
  if p_answer in ('clarification', 'refused') and length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say what needs clarifying, or why.' using errcode = '23514'; end if;
  if c.employee_response is not distinct from p_answer and c.response_version = c.version_no and c.response_terms_key = public._lc_terms_key(c.id, c.version_no) then return jsonb_build_object('id', c.id, 'rev', c.rev, 'replayed', true); end if;
  update public.employment_cases set employee_response = p_answer, response_version = version_no, response_terms_key = public._lc_terms_key(id, version_no), rev = rev + 1 where id = c.id;
  perform public._lc_event(c.id, 'answer_' || p_answer, nullif(btrim(coalesce(p_note, '')), ''), jsonb_build_object('by_employee', v_subject));
  if v_subject then
    perform public._lc_notify(public._lc_hr_users(c.company_id), 'exit_case', jsonb_build_object('key', c.id || ':answer:' || c.rev, 'case_id', c.id, 'text', 'An employee answered the arrangements sent to them.'));
  end if;
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1, 'replayed', false);
end;
$$;

create or replace function public.lc_request_withdrawal(p_case_id uuid, p_expected_rev int, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  if auth.uid() is null or not public.pay_session_active() or e.user_id is distinct from auth.uid() or c.kind <> 'resignation' then
    raise exception 'Only the person who resigned asks to withdraw it.' using errcode = '42501';
  end if;
  if c.status not in ('open', 'scheduled') then raise exception 'This resignation can no longer be withdrawn here. Contact HR.' using errcode = '55000'; end if;
  if c.withdrawal_requested_at is not null then return jsonb_build_object('id', c.id, 'rev', c.rev, 'replayed', true); end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason.' using errcode = '23514'; end if;
  update public.employment_cases set withdrawal_requested_at = now(), rev = rev + 1 where id = c.id;
  perform public._lc_event(c.id, 'withdrawal_requested', btrim(p_reason));
  perform public._lc_notify(public._lc_hr_users(c.company_id), 'exit_case', jsonb_build_object('key', c.id || ':withdraw', 'case_id', c.id, 'text', 'A withdrawal of a resignation was requested.'));
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1, 'replayed', false);
end;
$$;

-- HR's answer. Accepting cancels a future schedule once, through the existing cancellation.
create or replace function public.lc_decide_withdrawal(p_case_id uuid, p_expected_rev int, p_accept boolean, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
  v_exit uuid;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if not (r ->> 'hr')::boolean or (r ->> 'subject')::boolean or c.withdrawal_requested_at is null then raise exception 'Only HR answers a waiting withdrawal request.' using errcode = '42501'; end if;
  if p_accept is null or length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Record the answer and why.' using errcode = '23514'; end if;
  if p_accept then
    v_exit := c.exit_id;
    if v_exit is not null then perform public.hr_cancel_exit(v_exit, 'Resignation withdrawn: ' || left(btrim(p_note), 400)); end if;
    update public.employment_cases set status = 'withdrawn', withdrawal_requested_at = null, exit_id = v_exit, rev = rev + 1 where id = c.id;
  else
    update public.employment_cases set withdrawal_requested_at = null, rev = rev + 1 where id = c.id;
  end if;
  perform public._lc_event(c.id, case when p_accept then 'withdrawal_accepted' else 'withdrawal_refused' end, btrim(p_note));
  perform public._lc_notify(array[e.user_id] || public._lc_manager_users(c.id), 'exit_case', jsonb_build_object('key', c.id || ':withdrawal:' || c.rev, 'case_id', c.id, 'text', 'HR answered a withdrawal request.'));
  return jsonb_build_object('id', c.id);
end;
$$;

-- HR closes a case that will not be carried out (a competing case was chosen, or it was opened in error). Never one on the employment record.
create or replace function public.lc_close(p_case_id uuid, p_expected_rev int, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if not (r ->> 'hr')::boolean or (r ->> 'subject')::boolean then raise exception 'Only HR closes a case.' using errcode = '42501'; end if;
  if c.status in ('scheduled', 'withdrawn', 'rejected', 'closed') then raise exception 'This case cannot be closed here. Cancel its schedule first.' using errcode = '55000'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Say why it is closed.' using errcode = '23514'; end if;
  update public.employment_cases set status = 'closed', withdrawal_requested_at = null, rev = rev + 1 where id = c.id;
  perform public._lc_event(c.id, 'closed', btrim(p_reason));
  return jsonb_build_object('id', c.id);
end;
$$;

-- Puts a ready case on the employment record through the existing End employment function (its checks, cutoff, forfeiture and due processing are unchanged).
create or replace function public.lc_schedule(p_case_id uuid, p_expected_rev int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  v public.employment_case_versions%rowtype;
  v_reason text;
  v_res jsonb;
begin
  select * into c from public.employment_cases where id = p_case_id;
  if c.status = 'scheduled' and c.exit_id is not null and public.has_role('hr_admin', c.company_id) then
    return jsonb_build_object('id', c.id, 'replayed', true);
  end if;
  c := public._lc_lock(p_case_id, p_expected_rev);
  perform public._hr_exit_assert(c.employee_id, false);
  v_reason := public._lc_not_ready(c.id);
  if v_reason is not null then raise exception '%', v_reason using errcode = '55000'; end if;
  select * into v from public.employment_case_versions where case_id = c.id and version_no = c.version_no;
  v_res := public.hr_schedule_exit(c.employee_id, v.last_day_employed, v.access_cutoff_at, case c.kind when 'resignation' then 'Resignation (see the employment case)' when 'non_renewal' then 'Contract expired (see the employment case)' else 'Employment case' end);
  return jsonb_build_object('id', c.id, 'replayed', false, 'exit', v_res);
end;
$$;

create or replace function public.lc_mark_handover(p_case_id uuid, p_expected_rev int, p_index int, p_done boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
begin
  c := public._lc_lock(p_case_id, p_expected_rev);
  select * into e from public.employees where id = c.employee_id;
  r := public._lc_roles(e);
  if (r ->> 'subject')::boolean or not ((r ->> 'hr')::boolean or (public._lc_case_manager(c) and (c.kind = 'resignation' or c.communicated_version is not null))) then
    raise exception 'The manager or HR marks handover items.' using errcode = '42501';
  end if;
  update public.employment_case_versions v set handover = jsonb_set(v.handover, array[p_index::text, 'done'], to_jsonb(coalesce(p_done, false)), false)
   where v.case_id = c.id and v.version_no = c.version_no and p_index >= 0 and p_index < jsonb_array_length(v.handover);
  if not found then raise exception 'That handover item was not found.' using errcode = '23514'; end if;
  update public.employment_cases set rev = rev + 1 where id = c.id;
  perform public._lc_event(c.id, 'handover_marked', null, jsonb_build_object('item', p_index, 'done', p_done));
  return jsonb_build_object('id', c.id, 'rev', c.rev + 1);
end;
$$;

-- The one read. Each caller gets only the cases, and only the fields, their relationship allows. A termination is invisible to the employee and the manager
-- until it is communicated, and then they see the message and arrangements only: never the reason, the review or the history.
create or replace function public.lc_cases(p_employee_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c public.employment_cases%rowtype;
  e public.employees%rowtype;
  r jsonb;
  v_full boolean;
  v_shown boolean;
  v_row jsonb;
  v_out jsonb := '[]'::jsonb;
  v_manager boolean;
begin
  if auth.uid() is null or not public.pay_session_active() then return v_out; end if;
  for c in select * from public.employment_cases x where p_employee_id is null or x.employee_id = p_employee_id order by x.created_at desc loop
    select * into e from public.employees where id = c.employee_id;
    r := public._lc_roles(e);
    v_manager := public._lc_case_manager(c);
    r := r || jsonb_build_object('manager', v_manager);
    -- every test is made true or false: an unknown (null) must never show a case
    v_full := not coalesce((r ->> 'subject')::boolean, true) and (coalesce((r ->> 'hr')::boolean, false) or c.reason_given_by is not distinct from auth.uid()
              or (c.kind = 'termination' and coalesce((r ->> 'founder')::boolean, false) and (c.status = 'awaiting_approval' or c.approved_by is not distinct from auth.uid())));
    v_shown := v_full
      or (c.kind = 'resignation' and (coalesce((r ->> 'subject')::boolean, false) or coalesce((r ->> 'manager')::boolean, false)))
      or (c.kind <> 'resignation' and c.communicated_version is not null and (coalesce((r ->> 'subject')::boolean, false) or coalesce((r ->> 'manager')::boolean, false)));
    continue when not v_shown;
    v_row := jsonb_build_object('id', c.id, 'employee_id', c.employee_id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'kind', c.kind, 'status', c.status, 'rev', c.rev,
      'notice_date', c.notice_date, 'time_zone', public.country_timezone(e.country_code), 'version_no', c.version_no, 'communicated_at', c.communicated_at, 'employee_response', c.employee_response,
      'response_current', coalesce(c.response_terms_key = public._lc_terms_key(c.id, c.version_no), false),
      'exit_status', (select x.status from public.employment_exits x where x.id = c.exit_id),
      'contract_end_date', c.contract_end_date, 'contract_changed', c.contract_conflict_at is not null,
      'viewer', jsonb_build_object('full', v_full, 'subject', (r ->> 'subject')::boolean, 'manager', (r ->> 'manager')::boolean,
        'hr', (r ->> 'hr')::boolean and not (r ->> 'subject')::boolean,
        'can_decide', c.kind = 'termination' and c.status = 'awaiting_approval' and (r ->> 'founder')::boolean and not (r ->> 'subject')::boolean
                      and c.reason_given_by <> auth.uid() and c.reviewed_by is distinct from auth.uid()));
    if c.kind = 'resignation' or v_full then
      v_row := v_row || jsonb_build_object('proposed_last_day', c.proposed_last_day, 'withdrawal_requested', c.withdrawal_requested_at is not null);
    end if;
    if c.kind <> 'resignation' and c.communicated_version is not null then v_row := v_row || jsonb_build_object('message', c.message); end if;
    -- the arrangements: the current version for those who prepare and decide; for others only a version meant for them
    if c.version_no > 0 and (v_full or c.kind = 'resignation' or c.communicated_version = c.version_no) then
      v_row := v_row || jsonb_build_object('terms', (select to_jsonb(v) - 'case_id' - 'prepared_by' - (case when v_full then '' else 'rationale' end)
                                                       from public.employment_case_versions v where v.case_id = c.id and v.version_no = c.version_no));
    end if;
    if v_full then
      v_row := v_row || jsonb_build_object('reason', c.reason, 'on_behalf', c.on_behalf, 'channel', c.channel, 'evidence_ref', c.evidence_ref, 'received_on', c.received_on,
        'not_ready', case when c.status in ('open', 'approved', 'communicated') then public._lc_not_ready(c.id) end,
        'cover', case when c.cover_employee_id is not null then (select jsonb_build_object('employee_id', m.id, 'name', btrim(m.first_name || ' ' || m.last_name), 'until', c.cover_until,
                    'expired', c.cover_until < public.leave_local_today(e.country_code)) from public.employees m where m.id = c.cover_employee_id) end,
        'no_manager', c.kind = 'resignation' and coalesce(array_length(public._lc_manager_users(c.id), 1), 0) = 0,
        'competing', exists (select 1 from public.employment_cases o where o.employee_id = c.employee_id and o.id <> c.id and o.status not in ('withdrawn', 'rejected', 'closed')),
        'approver_available', c.status <> 'awaiting_approval' or exists (select 1 from public.user_roles ur where public._lc_founder(ur.user_id)
              and ur.user_id is distinct from c.reason_given_by and ur.user_id is distinct from c.reviewed_by and ur.user_id is distinct from e.user_id),
        'events', (select coalesce(jsonb_agg(jsonb_build_object('at', ev.at, 'kind', ev.kind, 'note', ev.note, 'detail', ev.detail, 'version_no', ev.version_no,
                     'by', (select p.full_name from public.profiles p where p.id = ev.actor)) order by ev.id), '[]'::jsonb) from public.employment_case_events ev where ev.case_id = c.id));
      if c.status not in ('withdrawn', 'rejected', 'closed') and (r ->> 'hr')::boolean then
        v_row := v_row || jsonb_build_object('outstanding', jsonb_build_object(
          'leave_from_notice', (select count(*) from public.leave_requests q where q.employee_id = e.id and q.deleted_at is null and q.status in ('submitted', 'pending_approval', 'approved')
                                  and q.end_date >= coalesce((select v.notice_start from public.employment_case_versions v where v.case_id = c.id and v.version_no = c.version_no), c.notice_date)),
          'assets', (select count(*) from public.asset_assignments a where a.employee_id = e.id and a.returned_date is null),
          'approvals_to_decide', (select count(*) from public.approvals a where a.approver_id = e.user_id and a.decision = 'pending'),
          'direct_reports', (select count(*) from public.employees m where m.manager_id = e.id and m.deleted_at is null and m.employment_status <> 'terminated')));
      end if;
    end if;
    v_out := v_out || v_row;
  end loop;
  return v_out;
end;
$$;

revoke all on function public.lc_submit_resignation(date, text, text), public.lc_record_external_resignation(uuid, date, text, text, date, text),
  public.lc_respond(uuid, int, text, text, date), public.lc_initiate_termination(uuid, date, text),
  public.lc_save_terms(uuid, int, date, date, date, timestamptz, int, text, text, jsonb, boolean), public.lc_submit_for_approval(uuid, int),
  public.lc_decide_termination(uuid, int, boolean, text), public.lc_record_communication(uuid, int, text, text, text), public.lc_employee_answer(uuid, int, text, text),
  public.lc_request_withdrawal(uuid, int, text), public.lc_decide_withdrawal(uuid, int, boolean, text), public.lc_close(uuid, int, text), public.lc_schedule(uuid, int),
  public.lc_mark_handover(uuid, int, int, boolean), public.lc_cases(uuid), public.lc_open_non_renewal(uuid, uuid, text), public.lc_set_cover(uuid, int, uuid, date, text) from public, anon;
grant execute on function public.lc_submit_resignation(date, text, text), public.lc_record_external_resignation(uuid, date, text, text, date, text),
  public.lc_respond(uuid, int, text, text, date), public.lc_initiate_termination(uuid, date, text),
  public.lc_save_terms(uuid, int, date, date, date, timestamptz, int, text, text, jsonb, boolean), public.lc_submit_for_approval(uuid, int),
  public.lc_decide_termination(uuid, int, boolean, text), public.lc_record_communication(uuid, int, text, text, text), public.lc_employee_answer(uuid, int, text, text),
  public.lc_request_withdrawal(uuid, int, text), public.lc_decide_withdrawal(uuid, int, boolean, text), public.lc_close(uuid, int, text), public.lc_schedule(uuid, int),
  public.lc_mark_handover(uuid, int, int, boolean), public.lc_cases(uuid), public.lc_open_non_renewal(uuid, uuid, text), public.lc_set_cover(uuid, int, uuid, date, text) to authenticated;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 5. Payroll: a late change to days in a period that is already with approvers, approved or sent needs Finance to look at that month.
-- ------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.leave_late_pay_reviews (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees(id),
  company_id   uuid not null references public.companies(id),
  period_year  int not null,
  period_month int not null check (period_month between 1 and 12),
  source       text not null check (source in ('early_return', 'exit_leave')),
  source_id    uuid not null,
  run_status   text not null,
  status       text not null default 'open' check (status in ('open', 'recorded')),
  outcome      text check (outcome is null or outcome in ('no_impact', 'adjust_in_later_period', 'recovery_agreed')),
  note         text check (note is null or length(note) between 5 and 1000),
  recorded_by  uuid,
  recorded_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (source, source_id, period_year, period_month)
);
alter table public.leave_late_pay_reviews add column if not exists run_id uuid references public.payroll_export_runs(id);
alter table public.leave_late_pay_reviews add column if not exists leave_request_id uuid references public.leave_requests(id);
alter table public.leave_late_pay_reviews add column if not exists change_note text;
alter table public.leave_late_pay_reviews add column if not exists finding_id uuid references public.leave_pay_findings(id);
alter table public.leave_late_pay_reviews drop constraint if exists leave_late_pay_reviews_outcome_check;
-- outcomes of an earlier unpublished form that cleared a month on a note alone are reopened
update public.leave_late_pay_reviews set status = 'open', outcome = null, recorded_by = null, recorded_at = null where outcome in ('adjust_in_later_period', 'recovery_agreed');
alter table public.leave_late_pay_reviews add constraint leave_late_pay_reviews_outcome_check check (outcome is null or outcome in ('no_impact', 'difference', 'unresolved', 'to_reconcile'));
alter table public.leave_late_pay_reviews enable row level security;
revoke all on public.leave_late_pay_reviews from public, anon, authenticated;
grant select on public.leave_late_pay_reviews to authenticated;
drop policy if exists leave_late_pay_reviews_select on public.leave_late_pay_reviews;
create policy leave_late_pay_reviews_select on public.leave_late_pay_reviews for select
  using (public.pay_session_active() and (public.has_role('finance', company_id) or public.has_role('hr_admin', company_id)));
drop trigger if exists audit_leave_late_pay_reviews on public.leave_late_pay_reviews;
create trigger audit_leave_late_pay_reviews after insert or update on public.leave_late_pay_reviews for each row execute function public.write_audit_log();

create or replace function public._lc_flag_pay(p_employee uuid, p_from date, p_to date, p_source text, p_source_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int := 0;
  v_request uuid;
  v_change text;
begin
  if p_from is null or p_to is null or p_to < p_from then return 0; end if;
  if p_source = 'early_return' then
    select c.leave_request_id, format('Back early from leave: %s day(s) returned from %s', trim_scale(c.unused_days), to_char(c.return_first_day, 'DD Mon YYYY')) into v_request, v_change
      from public.leave_change_requests c where c.id = p_source_id;
  else
    select x.leave_request_id, format('Leave across the last day: %s of %s day(s) taken up to %s', trim_scale(x.days_taken), trim_scale(x.charged_days), to_char(x.last_day, 'DD Mon YYYY')) into v_request, v_change
      from public.exit_leave_records x where x.id = p_source_id;
  end if;
  insert into public.leave_late_pay_reviews (employee_id, company_id, period_year, period_month, source, source_id, run_status, run_id, leave_request_id, change_note)
  select e.id, e.company_id, extract(year from m)::int, extract(month from m)::int, p_source, p_source_id, case when r.sent_at is not null then 'sent' else r.status::text end, r.id, v_request, v_change
    from public.employees e
    cross join generate_series(date_trunc('month', p_from), date_trunc('month', p_to), interval '1 month') m
    cross join lateral (select q.id, q.status, q.sent_at from public.payroll_export_runs q
                         where q.company_id = e.company_id and q.period_year = extract(year from m)::int and q.period_month = extract(month from m)::int
                           and q.status::text not in ('draft', 'rejected', 'cancelled')
                         order by q.generated_at desc limit 1) r
   where e.id = p_employee
  on conflict (source, source_id, period_year, period_month) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public._lc_flag_pay(uuid, date, date, text, uuid) from public, anon, authenticated, service_role;

-- The run that stands for the month now, in the words the existing pay-difference rules use.
create or replace function public._lc_month_run(p_company uuid, p_year int, p_month int)
returns table (run_id uuid, state text)
language sql
stable
security definer
set search_path = public
as $$
  select r.id, case when r.status::text = 'draft' then 'draft' when r.status::text in ('submitted', 'pending_approval') then 'with_approvers' when r.sent_at is null then 'approved_unsent' else 'sent' end
    from public.payroll_export_runs r
   where r.company_id = p_company and r.period_year = p_year and r.period_month = p_month and r.status::text not in ('rejected', 'cancelled')
   order by r.generated_at desc limit 1;
$$;
revoke all on function public._lc_month_run(uuid, int, int) from public, anon, authenticated, service_role;

-- What the Payroll page shows: the person, the month, the run as it stands, the change, and which answers are possible.
create or replace function public.lc_pay_review_list(p_company_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when auth.uid() is null or not public.pay_session_active() or not (public.has_role('finance', p_company_id) or public.has_role('hr_admin', p_company_id)) then '[]'::jsonb
    else coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'month', to_char(make_date(x.period_year, x.period_month, 1), 'YYYY-MM'),
            'status', x.status, 'outcome', x.outcome, 'note', x.note, 'change', x.change_note, 'run_id', m.run_id, 'run_state', coalesce(m.state, 'draft'),
            'choices', case when lr.leave_type_code in ('annual', 'recovery') then '["no_impact"]'::jsonb else '[]'::jsonb end
                       || case when m.state = 'sent' then '["to_reconcile"]'::jsonb when m.state in ('with_approvers', 'approved_unsent') then '["difference", "unresolved"]'::jsonb else '[]'::jsonb end,
            'own', e.user_id is not distinct from auth.uid()) order by (x.status = 'open') desc, x.period_year, x.period_month, x.created_at)
        from public.leave_late_pay_reviews x
        join public.employees e on e.id = x.employee_id
        left join public.leave_requests lr on lr.id = x.leave_request_id
        left join lateral public._lc_month_run(x.company_id, x.period_year, x.period_month) m on true
       where x.company_id = p_company_id), '[]'::jsonb) end;
$$;
revoke all on function public.lc_pay_review_list(uuid) from public, anon;
grant execute on function public.lc_pay_review_list(uuid) to authenticated;

-- Finance classifies the month. "No effect on pay" is possible only for fully paid leave. Anything else becomes a finding in the existing flow, which holds
-- an unsent run until it is prepared again or the CEO or CTO approves an exception, and carries a sent month's difference once, after HR's classification.
create or replace function public.lc_record_pay_review(p_id uuid, p_outcome text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  x public.leave_late_pay_reviews%rowtype;
  lr public.leave_requests%rowtype;
  m record;
  v_note text := btrim(coalesce(p_note, ''));
  v_review uuid;
  v_finding uuid;
  v_month text;
begin
  select * into x from public.leave_late_pay_reviews where id = p_id;
  if x.id is null or auth.uid() is null or not public.pay_session_active() or not public.has_role('finance', x.company_id) then
    raise exception 'Only Finance of the company records this.' using errcode = '42501';
  end if;
  if exists (select 1 from public.employees e where e.id = x.employee_id and e.user_id = auth.uid()) then raise exception 'You cannot review your own pay.' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || x.company_id::text || ':' || x.period_year::text || ':' || x.period_month::text, 0));
  select * into x from public.leave_late_pay_reviews where id = p_id for update;
  if x.status = 'recorded' then
    if x.outcome = p_outcome and x.recorded_by = auth.uid() then return jsonb_build_object('id', x.id, 'replayed', true); end if;
    raise exception 'This month was already recorded. Reload the page.' using errcode = '55000';
  end if;
  if p_outcome is null or p_outcome not in ('no_impact', 'difference', 'unresolved', 'to_reconcile') or length(v_note) < 5 then
    raise exception 'Choose the outcome and say what it is based on.' using errcode = '23514';
  end if;
  select * into lr from public.leave_requests where id = x.leave_request_id;
  select * into m from public._lc_month_run(x.company_id, x.period_year, x.period_month);
  v_month := to_char(make_date(x.period_year, x.period_month, 1), 'YYYY-MM');
  if p_outcome = 'no_impact' then
    if lr.leave_type_code is null or lr.leave_type_code not in ('annual', 'recovery') then
      raise exception 'This leave affects what is paid, so it cannot be recorded as having no effect. Record the difference.' using errcode = '23514';
    end if;
  elsif m.run_id is null or m.state = 'draft' then
    raise exception 'The run for % is a draft again: prepare it afresh, then record that the leave has no effect or wait for it to be submitted.', v_month using errcode = '55000';
  elsif (p_outcome = 'to_reconcile') <> (m.state = 'sent') then
    raise exception '%', case when m.state = 'sent' then 'This month was already sent: record it to be reconciled.' else 'This month has not been sent: record a known difference, or that you cannot tell yet.' end using errcode = '23514';
  else
    insert into public.leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis, status, decided_by, decided_at)
    values (lr.id, x.employee_id, x.company_id, 'closed_period', 'finance', jsonb_build_object('months', jsonb_build_array(v_month), 'late_change', x.source_id), 'agreed', auth.uid(), now())
    returning id into v_review;
    insert into public.leave_pay_findings (leave_request_id, review_id, employee_id, company_id, period_year, period_month, run_id, run_state, stated, finding, reason, status, recorded_by)
    values (lr.id, v_review, x.employee_id, x.company_id, x.period_year, x.period_month, m.run_id, m.state,
            jsonb_build_object('finding', p_outcome, 'reason', left(x.change_note || '. ' || v_note, 500)), p_outcome, left(x.change_note || '. ' || v_note, 500), 'open', auth.uid())
    returning id into v_finding;
  end if;
  update public.leave_late_pay_reviews set status = 'recorded', outcome = p_outcome, note = v_note, recorded_by = auth.uid(), recorded_at = now(), finding_id = v_finding where id = x.id;
  return jsonb_build_object('id', x.id, 'replayed', false, 'finding_id', v_finding);
end;
$$;
revoke all on function public.lc_record_pay_review(uuid, text, text) from public, anon;
grant execute on function public.lc_record_pay_review(uuid, text, text) to authenticated;

-- An unreviewed month is not approved or sent. It can still be rejected or returned to draft.
create or replace function public.lc_pay_review_hold()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- approving, and sending an approved run; a run already sent keeps its history
  if ((new.status::text = 'approved' and old.status is distinct from new.status) or (new.sent_at is not null and old.sent_at is null))
     and exists (select 1 from public.leave_late_pay_reviews x where x.company_id = new.company_id and x.period_year = new.period_year and x.period_month = new.period_month and x.status = 'open') then
    raise exception 'A late change to leave affects this month and Finance has not recorded its review yet. Finance records it on the Payroll page, then continue.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.lc_pay_review_hold() from public, anon, authenticated, service_role;
drop trigger if exists lc_pay_review_hold on public.payroll_export_runs;
create trigger lc_pay_review_hold before update of status, sent_at on public.payroll_export_runs for each row execute function public.lc_pay_review_hold();

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 6. Early return: report the first day back (employee, manager or HR); the manager confirms (existing approval); HR verifies (one step).
-- ------------------------------------------------------------------------------------------------------------------------------------------
alter table public.leave_requests add column if not exists returned_last_day date;
comment on column public.leave_requests.returned_last_day is 'Set when HR verifies an early return: the last date the leave still covers. The booking keeps its original dates.';
alter table public.leave_change_requests add column if not exists return_first_day date;
alter table public.leave_change_requests add column if not exists return_half boolean not null default false;
alter table public.leave_requests add column if not exists returned_half boolean not null default false;

-- Whether the LAST date the booking still counts is only half a day: the booked half day, or the day the person came back at half day.
create or replace function public.leave_effective_half_end(r public.leave_requests)
returns boolean
language sql
stable
as $$
  select case when r.returned_half and r.returned_last_day = least(r.end_date, r.employment_ended_on) then true
              else r.half_day_end and least(r.end_date, r.employment_ended_on) = r.end_date end;
$$;
revoke all on function public.leave_effective_half_end(public.leave_requests) from public, anon;
grant execute on function public.leave_effective_half_end(public.leave_requests) to authenticated;

-- Poland counts leave in hours the app does not calculate: a half-day return goes to HR as a note with a next step. No date is invented and nothing is credited.
create table if not exists public.leave_return_hour_notes (
  id             uuid primary key default gen_random_uuid(),
  leave_request_id uuid not null references public.leave_requests(id),
  employee_id    uuid not null references public.employees(id),
  company_id     uuid not null references public.companies(id),
  first_day_back date not null,
  note           text not null,
  reported_by    uuid not null,
  reported_at    timestamptz not null default now(),
  status         text not null default 'open' check (status in ('open', 'handled')),
  outcome        text,
  handled_by     uuid,
  handled_at     timestamptz
);
create unique index if not exists leave_return_hour_notes_once on public.leave_return_hour_notes (leave_request_id, first_day_back) where status = 'open';
alter table public.leave_return_hour_notes enable row level security;
revoke all on public.leave_return_hour_notes from public, anon, authenticated;

create or replace function public.lc_record_return_hours(p_id uuid, p_outcome text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n public.leave_return_hour_notes%rowtype;
begin
  select * into n from public.leave_return_hour_notes where id = p_id for update;
  if n.id is null or auth.uid() is null or not public.pay_session_active() or not public.has_role('hr_admin', n.company_id)
     or exists (select 1 from public.employees e where e.id = n.employee_id and e.user_id = auth.uid()) then
    raise exception 'Only HR of the company records this, and never their own.' using errcode = '42501';
  end if;
  if n.status = 'handled' then return jsonb_build_object('id', n.id, 'replayed', true); end if;
  if length(btrim(coalesce(p_outcome, ''))) < 5 then raise exception 'Say how the hours were dealt with.' using errcode = '23514'; end if;
  update public.leave_return_hour_notes set status = 'handled', outcome = btrim(p_outcome), handled_by = auth.uid(), handled_at = now() where id = n.id;
  return jsonb_build_object('id', n.id, 'replayed', false);
end;
$$;
revoke all on function public.lc_record_return_hours(uuid, text) from public, anon;
grant execute on function public.lc_record_return_hours(uuid, text) to authenticated;

-- A closed return report leaves nothing waiting in anyone's notifications.
create or replace function public.lc_return_closed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.kind = 'return_unused' and new.status not in ('waiting_manager', 'waiting_hr') then
    update public.notifications set read_at = now() where type = 'early_return' and read_at is null and payload ->> 'key' = new.id::text;
  end if;
  return null;
end;
$$;
revoke all on function public.lc_return_closed() from public, anon, authenticated, service_role;
drop trigger if exists lc_return_closed on public.leave_change_requests;
create trigger lc_return_closed after update of status on public.leave_change_requests for each row execute function public.lc_return_closed();

create or replace function public.leave_requests_effective_dates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period date;
begin
  -- a request a signed-in person is sending now belongs to the current period, whatever else it says
  if tg_op = 'INSERT' and auth.uid() is not null then
    new.employment_ended_on := null;
    new.returned_last_day := null;
    new.returned_half := false;
  else
    v_period := (select p.end_date from public.employment_periods p where p.employee_id = new.employee_id and p.rehired_at >= new.created_at order by p.period_no limit 1);
    -- the one column every reader already uses: the last date the booking still counts, whether employment ended or the person came back early
    new.employment_ended_on := least(v_period, new.returned_last_day);
  end if;
  return new;
end;
$$;
create or replace function public.exit_leave_change_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.exit_leave_records z where z.leave_request_id = new.leave_request_id and z.status <> 'superseded') then
    raise exception 'This leave was reconciled at the end of employment and cannot be changed here. Ask HR.' using errcode = '55000';
  end if;
  -- dates released by a rehire cannot be brought back to life by moving or returning the old booking
  if exists (select 1 from public.leave_requests r where r.id = new.leave_request_id and r.employment_ended_on < r.end_date and r.returned_last_day is distinct from r.employment_ended_on) then
    raise exception 'This leave is from an earlier period of employment and cannot be changed. Send a new request.' using errcode = '55000';
  end if;
  return new;
end;
$$;

create or replace function public.lc_report_return(p_request_id uuid, p_first_day_back date, p_half boolean, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r public.leave_requests%rowtype;
  e public.employees%rowtype;
  c public.leave_change_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_half boolean := coalesce(p_half, false);
  v_today date;
  v_charge jsonb;
  v_remaining numeric;
  v_unused numeric;
  v_end date;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in with an active account.' using errcode = '42501'; end if;
  select q.* into r from public.leave_requests q where q.id = p_request_id and q.deleted_at is null;
  select * into e from public.employees where id = r.employee_id;
  if r.id is null or not (e.user_id is not distinct from auth.uid() or public.is_manager_of(e.id) or public.has_role('hr_admin', e.company_id)) then
    raise exception 'Leave request not found, or it is not yours to report on.' using errcode = '42501';
  end if;
  select * into r from public.leave_requests where id = p_request_id for update;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));
  if r.status <> 'approved' then raise exception 'Only approved leave that has started can be returned early.' using errcode = '23514'; end if;
  if exists (select 1 from public.employment_periods p where p.employee_id = r.employee_id and p.rehired_at >= r.created_at) then
    raise exception 'This booking belongs to an earlier employment period, so it is not reported here. Tell HR: they record what was actually taken on the profile and Finance checks it.' using errcode = '23514';
  end if;
  select * into c from public.leave_change_requests x where x.leave_request_id = r.id and x.status in ('waiting_manager', 'waiting_hr');
  if c.id is not null then
    if c.kind = 'return_unused' and c.return_first_day = p_first_day_back and c.return_half = v_half then
      return jsonb_build_object('replayed', true, 'change_id', c.id);
    end if;
    raise exception 'A change to this leave is already waiting for a decision. It is decided or withdrawn first.' using errcode = '23505';
  end if;
  v_today := public.leave_local_today(e.country_code);
  v_end := least(r.end_date, coalesce(r.employment_ended_on, r.end_date));
  if r.start_date > v_today then raise exception 'This leave has not started yet. Ask to cancel it or change its dates instead.' using errcode = '23514'; end if;
  if p_first_day_back is null or p_first_day_back < r.start_date or p_first_day_back > v_end or p_first_day_back > v_today then
    raise exception 'Enter the first day actually worked again: from % to %, and not in the future.', r.start_date, least(v_end, v_today) using errcode = '23514';
  end if;
  if v_note is null or length(v_note) < 3 then raise exception 'Say how the return is known (what was worked, or the message received).' using errcode = '23514'; end if;
  -- Poland counts leave by scheduled hours, which the app does not calculate: the hours go to HR, with no date made up and nothing credited
  if v_half and e.country_code = 'PL' then
    insert into public.leave_return_hour_notes (leave_request_id, employee_id, company_id, first_day_back, note, reported_by)
    values (r.id, e.id, e.company_id, p_first_day_back, left(v_note, 500), auth.uid()) on conflict (leave_request_id, first_day_back) where status = 'open' do nothing;
    perform public._lc_notify(public._lc_hr_users(e.company_id), 'early_return', jsonb_build_object('key', r.id || ':hours:' || p_first_day_back, 'text', 'A part-day return in Poland needs HR to work out the hours.'));
    return jsonb_build_object('replayed', false, 'routed_to_hr', true);
  end if;
  if public.leave_calendar_gap(e.country_code, p_first_day_back, v_end, r.leave_type_code) is not null then
    raise exception 'The public holiday calendar for these dates is not confirmed, so the unused days cannot be counted. HR confirms the calendar, then report again.' using errcode = '23514';
  end if;
  v_unused := public.leave_expected_total_days(e.country_code, p_first_day_back, v_end, false, public.leave_effective_half_end(r), r.leave_type_code);
  if v_unused is null then raise exception 'No leave policy covers these dates, so the unused days cannot be counted. Ask HR.' using errcode = '23514'; end if;
  if v_half then v_unused := v_unused - 0.5; end if;
  v_charge := public.leave_request_charge(r.id);
  v_remaining := (v_charge ->> 'remaining')::numeric;
  v_unused := least(v_unused, v_remaining);
  if v_unused <= 0 then raise exception 'No unused day is left to return for that date.' using errcode = '23514'; end if;
  insert into public.leave_change_requests (leave_request_id, employee_id, company_id, kind, reason, original_start_date, original_end_date, original_half_day_start,
      original_half_day_end, original_days, charged_before, unused_days, requested_by, return_first_day, return_half)
  values (r.id, e.id, e.company_id, 'return_unused',
    -- the manager reads this line on the approval: it names the day
    left(format('First day back %s%s. %s', to_char(p_first_day_back, 'DD Mon YYYY'), case when v_half then ' (half day)' else '' end, v_note), 500), r.start_date, r.end_date, r.half_day_start, r.half_day_end, r.total_days, v_remaining, v_unused, auth.uid(), p_first_day_back, v_half)
  returning * into c;
  perform public.leave_change_open_step(c.id);
  perform public._lc_notify(array[public.leave_change_resolve_approver(e.id)] || public._lc_hr_users(e.company_id), 'early_return',
    jsonb_build_object('key', c.id, 'change_id', c.id, 'text', 'An early return from leave was reported.'));
  return jsonb_build_object('replayed', false, 'change_id', c.id, 'unused_days', v_unused);
end;
$$;

-- HR's one verification. The days go back to where they were taken from, last used first: the Annual Leave part (used after Recovery) before the Recovery part.
create or replace function public.lc_verify_return(p_change_id uuid, p_approve boolean, p_expected_unused numeric, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.leave_change_requests%rowtype;
  r public.leave_requests%rowtype;
  e public.employees%rowtype;
  d record;
  v_left numeric;
  v_take numeric;
  v_annual numeric := 0;
  v_recovery numeric := 0;
  v_charge jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_last date;
  v_old_end date;
begin
  select * into c from public.leave_change_requests where id = p_change_id;
  select * into e from public.employees where id = c.employee_id;
  if c.id is null or auth.uid() is null or not public.pay_session_active() or not public.has_role('hr_admin', c.company_id) or e.user_id is not distinct from auth.uid() then
    raise exception 'Only HR of the company verifies a return, and never their own.' using errcode = '42501';
  end if;
  if c.manager_decided_by is not distinct from auth.uid() then raise exception 'You confirmed this as the manager. Another HR Admin verifies it.' using errcode = '42501'; end if;
  select * into r from public.leave_requests where id = c.leave_request_id for update;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || c.employee_id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || c.employee_id::text));
  select * into c from public.leave_change_requests where id = p_change_id for update;
  if c.status = 'applied' and c.closed_by = auth.uid() and coalesce(p_approve, false) then return jsonb_build_object('id', c.id, 'status', c.status, 'replayed', true); end if;
  if c.kind <> 'return_unused' or c.status <> 'waiting_hr' or c.return_first_day is null then
    raise exception 'This return is not waiting for HR. Reload the page.' using errcode = '55000';
  end if;
  if p_approve is null then raise exception 'Choose verify or decline.' using errcode = '22023'; end if;
  if not p_approve then
    if v_note is null or length(v_note) < 3 then raise exception 'Say why it is declined, so that it can be corrected.' using errcode = '23514'; end if;
    update public.leave_change_requests set status = 'rejected', closed_by = auth.uid(), closed_at = now(), manager_note = left(coalesce(manager_note || E'\n', '') || 'HR: ' || v_note, 2000) where id = c.id;
    perform public._lc_notify(array[e.user_id, c.manager_decided_by], 'early_return', jsonb_build_object('key', c.id || ':declined', 'change_id', c.id, 'text', 'HR did not verify an early return.'));
    return jsonb_build_object('id', c.id, 'status', 'rejected', 'replayed', false);
  end if;
  if p_expected_unused is distinct from c.unused_days then raise exception 'The figures changed while this page was open. Reload and check them.' using errcode = '55000'; end if;
  if exists (select 1 from public.leave_balance_change_reviews v where v.leave_request_id = r.id and v.source = 'leave_return' and v.status = 'waiting') then
    raise exception 'A balance change review for this return is already waiting. Decide or withdraw it first, so the days are not returned twice.' using errcode = '55000';
  end if;
  v_charge := public.leave_request_charge(r.id);
  if r.status <> 'approved' or c.unused_days > (v_charge ->> 'remaining')::numeric then
    raise exception 'The booking or its charge changed after this was reported. Decline it and report the return again.' using errcode = '55000';
  end if;
  v_old_end := least(r.end_date, coalesce(r.employment_ended_on, r.end_date));
  v_left := c.unused_days;
  for d in select l.id, l.leave_type_code, -l.amount_days - coalesce((select sum(x.amount_days) from public.leave_ledger x where x.reversal_of_id = l.id), 0) as open
             from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = r.id and l.entry_type = 'deduction' order by l.created_at desc, l.id loop
    v_take := least(v_left, d.open);
    continue when v_take <= 0;
    insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
    values (r.employee_id, d.leave_type_code, current_date, 'reversal', v_take, 'leave_change', c.id, d.id, 'Returned: back early from leave, confirmed by the manager and verified by HR',
            auth.uid(), 'early_return:' || c.id::text || ':' || d.id::text);
    v_left := v_left - v_take; v_annual := v_annual + v_take;
  end loop;
  for d in select l.id, -l.days - coalesce((select sum(x.days) from public.comp_day_ledger x where x.reversal_of_id = l.id and x.days > 0), 0) as open
             from public.comp_day_ledger l where l.reference_type = 'leave_request' and l.reference_id = r.id and l.days < 0 and l.reversal_of_id is null order by l.created_at desc, l.id loop
    v_take := least(v_left, d.open);
    continue when v_take <= 0;
    insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, reversal_of_id, note, created_by)
    values (r.employee_id, current_date, 'reversal', v_take, 'leave_change', c.id, d.id, 'Returned: back early from leave (the credit keeps its original expiry date)', auth.uid());
    v_left := v_left - v_take; v_recovery := v_recovery + v_take;
  end loop;
  if v_left > 0 then raise exception 'The days to return could not all be matched to what was taken off. Nothing was returned.' using errcode = '55000'; end if;
  v_last := case when c.return_half then c.return_first_day else c.return_first_day - 1 end;
  update public.leave_requests set returned_last_day = v_last, returned_half = c.return_half where id = r.id;
  v_charge := public.leave_request_charge(r.id);
  update public.leave_change_requests set status = 'applied', closed_by = auth.uid(), closed_at = now(), days_returned = c.unused_days, remaining_charge = (v_charge ->> 'remaining')::numeric where id = c.id;
  perform public._lc_flag_pay(r.employee_id, c.return_first_day, v_old_end, 'early_return', c.id);
  perform public._lc_notify(array[e.user_id, c.manager_decided_by], 'early_return', jsonb_build_object('key', c.id || ':verified', 'change_id', c.id, 'text', 'An early return was verified and the unused days returned.'));
  update public.notifications set read_at = now() where type = 'early_return' and read_at is null and payload ->> 'key' = c.id::text;
  return jsonb_build_object('id', c.id, 'status', 'applied', 'replayed', false, 'annual_days', v_annual, 'recovery_days', v_recovery);
end;
$$;

-- What waits for the signed-in person about returns: to verify (HR), and clock-ins on booked leave with no return reported (manager and HR). A clock-in credits nothing.
create or replace function public.lc_return_queue()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when auth.uid() is null or not public.pay_session_active() then '{"to_verify": [], "clocked_in": [], "hours_for_hr": []}'::jsonb else jsonb_build_object(
    'hours_for_hr', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'employee_id', n.employee_id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'first_day_back', n.first_day_back, 'note', n.note) order by n.reported_at)
        from public.leave_return_hour_notes n join public.employees e on e.id = n.employee_id
       where n.status = 'open' and public.has_role('hr_admin', n.company_id) and e.user_id is distinct from auth.uid()), '[]'::jsonb),
    'to_verify', coalesce((select jsonb_agg(jsonb_build_object('change_id', c.id, 'employee_id', c.employee_id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'start_date', c.original_start_date,
          'end_date', c.original_end_date, 'first_day_back', c.return_first_day, 'half', c.return_half, 'unused_days', c.unused_days, 'note', c.reason, 'manager_note', c.manager_note,
          'reported_by', (select p.full_name from public.profiles p where p.id = c.requested_by)) order by c.requested_at)
        from public.leave_change_requests c join public.employees e on e.id = c.employee_id
       where c.kind = 'return_unused' and c.status = 'waiting_hr' and c.return_first_day is not null and public.has_role('hr_admin', c.company_id)
         and e.user_id is distinct from auth.uid() and c.manager_decided_by is distinct from auth.uid()), '[]'::jsonb),
    'clocked_in', coalesce((select jsonb_agg(jsonb_build_object('request_id', r.id, 'employee_id', e.id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'date', s.local_date) order by s.local_date)
        from public.leave_requests r join public.employees e on e.id = r.employee_id
        join lateral (select distinct (a.clock_in_at at time zone public.country_timezone(e.country_code))::date as local_date from public.attendance_sessions a
                       where a.employee_id = e.id and a.clock_in_at >= r.start_date::timestamp - interval '1 day') s on public.leave_effective_range(r.start_date, r.end_date, r.employment_ended_on) @> s.local_date
          and not (public.leave_effective_half_end(r) and s.local_date = least(r.end_date, r.employment_ended_on))
          and not (r.half_day_start and s.local_date = r.start_date)
       where r.status = 'approved' and r.deleted_at is null and e.user_id is distinct from auth.uid() and (public.is_manager_of(e.id) or public.has_role('hr_admin', e.company_id))
         and not exists (select 1 from public.leave_change_requests c where c.leave_request_id = r.id and c.status in ('waiting_manager', 'waiting_hr'))), '[]'::jsonb)) end;
$$;
revoke all on function public.lc_report_return(uuid, date, boolean, text), public.lc_verify_return(uuid, boolean, numeric, text), public.lc_return_queue() from public, anon;
grant execute on function public.lc_report_return(uuid, date, boolean, text), public.lc_verify_return(uuid, boolean, numeric, text), public.lc_return_queue() to authenticated;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 7. Rehire at zero: the earlier balance is separated at once and kept as that period's figure; it never moves into the new period.
-- ------------------------------------------------------------------------------------------------------------------------------------------
alter table public.employment_periods add column if not exists balance_separated_at timestamptz;
alter table public.employment_periods add column if not exists balance_separated_by uuid;
alter table public.employment_periods add column if not exists separated_annual_days numeric(7,2);
alter table public.employment_periods add column if not exists separated_recovery_days numeric(7,2);

create or replace function public.recovery_ledger_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_direct boolean := current_user in ('authenticated', 'anon');
  v_self boolean;
  v_orig public.comp_day_ledger%rowtype;
  v_sum numeric;
  v_void numeric;
  v_pos jsonb;
  v_need numeric;
begin
  -- the separation of an earlier period's balance at rehire, posted only by the function that does it (never by a direct API write)
  if not v_direct and current_setting('lc.period_closing', true) = 'on' then
    return new;
  end if;

  if not public.hr_integrity_enabled('recovery_ledger_guard') then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if v_uid is not null or v_direct then
      raise exception 'A Recovery Leave ledger entry is never edited. Post a linked correction instead.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- A credit HR has put on hold is not expired by anyone, on any path, until the hold is released.
  if new.entry_type = 'expired' and new.reference_id is not null
     and exists (select 1 from public.recovery_credit_holds h where h.credit_id = new.reference_id and h.status = 'active') then
    raise exception 'This Recovery credit is on hold for HR review and cannot be expired until the hold is released.' using errcode = '55006';
  end if;

  -- Round 2: the charge of a booking draws only on credits that are not waiting for HR (on hold, or with no date). Checked whenever a signed-in
  -- person is behind the posting (every approval, and a request processed at once for its own requester), and also with nobody signed in when
  -- the row is the charge of a leave request that is still waiting for its decision (an automated decision). A direct API 'redeemed' row is
  -- refused further down anyway; an owner's own correction that is not the charge of a waiting request stays the owner's documented SQL.
  -- Only a person who HAS days waiting for HR is checked. Any leave type funded from Recovery days is covered, not only Recovery Leave.
  if new.entry_type = 'redeemed' and new.days < 0 and not v_direct and public.hr_integrity_enabled('recovery_review_blocks_use')
     and (v_uid is not null or (new.reference_type = 'leave_request' and exists (
            select 1 from public.leave_requests lr where lr.id = new.reference_id and lr.status::text in ('submitted', 'pending_approval')))) then
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || new.employee_id::text));
    v_pos := public.recovery_credit_position(new.employee_id);
    if v_pos is not null and (v_pos ->> 'waiting_for_hr')::numeric > 0 then
      v_need := -new.days;
      if new.reference_type = 'leave_request' then
        -- a Recovery Leave request is funded from Recovery days only: the whole request must fit, not just this draw
        select greatest(v_need, lr.total_days) into v_need from public.leave_requests lr where lr.id = new.reference_id and lr.leave_type_code = 'recovery';
        v_need := coalesce(v_need, -new.days);
      end if;
      if v_need > (v_pos ->> 'usable')::numeric + 0.004 then
        raise exception '%', public.recovery_waiting_message('approve', v_need, (v_pos ->> 'usable')::numeric, (v_pos ->> 'waiting_for_hr')::numeric) using errcode = '23514';
      end if;
    end if;
  end if;

  -- No signed-in person and not an API role: the owner's SQL or the scheduled jobs' service key. Trusted automation, restricted by its own switches.
  if v_uid is null and not v_direct then
    return new;
  end if;
  if v_uid is null then
    raise exception 'Sign in to post to the Recovery Leave ledger.' using errcode = '42501';
  end if;
  if new.created_by is distinct from v_uid then
    raise exception 'A Recovery Leave ledger entry is recorded under the person who made it.' using errcode = '42501';
  end if;

  v_self := new.employee_id is not distinct from public.current_employee_id();

  if v_direct then
    if not has_role('hr_admin', (select e.company_id from public.employees e where e.id = new.employee_id)) then
      raise exception 'Only an HR Admin of the employee''s company may post to the Recovery Leave ledger.' using errcode = '42501';
    end if;
    if v_self then
      raise exception 'You cannot post to your own Recovery Leave balance. Ask another HR Admin.' using errcode = '42501';
    end if;
    if new.entry_type::text not in ('adjustment', 'reversal') or new.days >= 0 then
      raise exception 'A manual Recovery Leave entry can only reduce a balance (an adjustment or a linked reversal). Credits are earned only through an approved Recovery credit request.' using errcode = '42501';
    end if;
    if new.note is null or btrim(new.note) = '' then
      raise exception 'A manual Recovery Leave entry needs a written reason.' using errcode = '23514';
    end if;
    if new.reference_type is null or btrim(new.reference_type) = '' or new.reference_id is null then
      raise exception 'A manual Recovery Leave entry needs a reference to the record it corrects.' using errcode = '23514';
    end if;
    if new.expiry_date is not null or new.idempotency_key like 'lbc:%' or new.idempotency_key like 'expiry:%' then
      raise exception 'A manual Recovery Leave entry cannot carry an expiry date or a system reference.' using errcode = '23514';
    end if;
    if new.entry_type = 'reversal' then
      select * into v_orig from public.comp_day_ledger where id = new.reversal_of_id;
      if v_orig.id is null or v_orig.employee_id <> new.employee_id or v_orig.days <= 0 or -new.days > v_orig.days then
        raise exception 'A manual reversal must point at a credit of the same employee and cannot be larger than it.' using errcode = '23514';
      end if;
    elsif new.reversal_of_id is not null then
      raise exception 'Only a reversal points at another ledger entry.' using errcode = '23514';
    end if;
    return new;
  end if;

  -- From here on: a posting made by one of the database's own functions on behalf of the signed-in person.
  if v_self then
    if new.reference_type in ('balance_confirmation', 'recovery_classification', 'recovery_expiry_extension', 'manual_adjustment') then
      raise exception 'You cannot confirm, classify, extend or adjust your own Recovery Leave balance. Ask another HR Admin.' using errcode = '42501';
    end if;
    -- Two things may raise a person's own balance in their own session: the refund of their own cancelled leave (checked below: it points at
    -- the charge and cannot exceed it), and a credit for an APPROVED Recovery credit request (checked below). Who may approve a request is
    -- decided by the approval route, which refuses the beneficiary everywhere except the existing route for a CEO or CTO's own credit
    -- (recovery_route_request, kept by R0A and not changed here).
    if new.days > 0 and not (new.entry_type = 'reversal' and new.reference_type = 'leave_request' and new.reversal_of_id is not null)
       and not (new.entry_type = 'earned' and new.reference_type in ('recovery_credit_request', 'attendance_record')) then
      raise exception 'A Recovery credit cannot be posted by the person who receives it.' using errcode = '42501';
    end if;
  end if;

  if new.entry_type = 'adjustment' and new.days > 0 then
    raise exception 'A Recovery credit is earned only through an approved Recovery credit request.' using errcode = '42501';
  end if;

  if new.entry_type = 'reversal' and new.days > 0 then
    -- a refund: it returns a charge, once, never more than the charge
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || new.employee_id::text));
    select * into v_orig from public.comp_day_ledger where id = new.reversal_of_id;
    if v_orig.id is null or v_orig.employee_id <> new.employee_id or v_orig.days >= 0 then
      raise exception 'A Recovery Leave refund must point at a charge of the same employee.' using errcode = '23514';
    end if;
    select coalesce(sum(r.days), 0) into v_sum from public.comp_day_ledger r where r.reversal_of_id = v_orig.id and r.days > 0;
    if v_sum + new.days > -v_orig.days then
      raise exception 'The refunds of a Recovery Leave charge cannot exceed the charge itself.' using errcode = '23514';
    end if;
  end if;

  if new.entry_type = 'earned' then
    -- the same key every Recovery ledger writer takes: the "one active credit per request" check that follows cannot be raced
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || new.employee_id::text));
    if new.days <= 0 then
      raise exception 'A Recovery credit must be more than zero days.' using errcode = '23514';
    end if;
    if new.reference_type = 'recovery_credit_request' or new.reference_type = 'attendance_record' then
      if not exists (
        select 1 from public.recovery_credit_requests r
        where r.employee_id = new.employee_id
          and ((new.reference_type = 'recovery_credit_request' and r.id = new.reference_id)
            or (new.reference_type = 'attendance_record' and r.attendance_record_id = new.reference_id))
          and exists (select 1 from public.approvals a where a.entity_type = 'recovery_credit' and a.entity_id = r.id and a.decision = 'approved')
          and not exists (select 1 from public.approvals a where a.entity_type = 'recovery_credit' and a.entity_id = r.id and a.decision = 'pending')
      ) then
        raise exception 'A Recovery credit is earned only through an approved Recovery credit request of the same employee.' using errcode = '42501';
      end if;
    elsif new.reference_type = 'balance_confirmation' then
      if not exists (select 1 from public.leave_balance_confirmations c
                     where c.id = new.reference_id and c.employee_id = new.employee_id and c.leave_kind = 'recovery' and c.created_by = v_uid) then
        raise exception 'A confirmed Recovery balance is posted only with the confirmation the same HR Admin just recorded.' using errcode = '42501';
      end if;
    elsif new.reference_type in ('recovery_classification', 'recovery_expiry_extension', 'recovery_credit_hold') then
      -- a re-issue of days voided in the same action (or, for a hold, of the days the hold took out): never more than was voided
      select coalesce(-sum(r.days), 0) into v_void from public.comp_day_ledger r
      where r.employee_id = new.employee_id and r.reference_type = new.reference_type and r.reference_id = new.reference_id and r.entry_type = 'reversal' and r.days < 0;
      select coalesce(sum(r.days), 0) into v_sum from public.comp_day_ledger r
      where r.employee_id = new.employee_id and r.reference_type = new.reference_type and r.reference_id = new.reference_id and r.entry_type = 'earned';
      if new.reference_id is null or v_sum + new.days > v_void then
        raise exception 'Re-issued Recovery days cannot exceed the days voided in the same action.' using errcode = '23514';
      end if;
    else
      raise exception 'A Recovery credit is earned only through an approved Recovery credit request.' using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

alter table public.employment_periods add column if not exists separation_note text;
drop function if exists public.lc_separate_old_balance(uuid, text);

-- A confirmation or balance review entered after the rehire, or a LATER period already reconciled, may already include or have removed the earlier days:
-- the figure is then not certain.
create or replace function public._lc_figure_unclear(p_period_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.employment_periods p join public.leave_ledger l on l.employee_id = p.employee_id
                  where p.id = p_period_id and l.created_at > p.rehired_at and l.leave_type_code = 'annual' and l.reference_type in ('balance_confirmation', 'balance_change_review'))
      or exists (select 1 from public.employment_periods p join public.employment_periods q on q.employee_id = p.employee_id and q.period_no > p.period_no and q.annual_balance_status = 'reconciled'
                  where p.id = p_period_id);
$$;
revoke all on function public._lc_figure_unclear(uuid) from public, anon, authenticated, service_role;

-- Takes exactly one period's amounts off the live balance: what stood before that rehire, less what earlier periods already keep. Later activity is never taken
-- because of its kind; only an exit-leave correction of a booking made in that period or an earlier one follows its booking.
create or replace function public._lc_separate(p_period_id uuid, p_actor uuid, p_annual numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.employment_periods%rowtype;
  t record;
  v_recovery numeric;
  v_annual numeric := 0;
  v_note text;
begin
  select * into p from public.employment_periods where id = p_period_id for update;
  if p.balance_separated_at is not null then return jsonb_build_object('replayed', true); end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || p.employee_id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || p.employee_id::text));
  if public._lc_figure_unclear(p.id) then v_note := 'A balance confirmation or a later reconciliation was recorded after this rehire. HR and Finance check this figure.'; end if;
  for t in
    with types as (select distinct l.leave_type_code from public.leave_ledger l where l.employee_id = p.employee_id)
    select types.leave_type_code,
           coalesce((select sum(l.amount_days) from public.leave_ledger l
                      where l.employee_id = p.employee_id and l.leave_type_code = types.leave_type_code
                        and ((l.reference_type is distinct from 'period_closing'
                              and (l.created_at <= p.rehired_at or (l.reference_type = 'exit_leave_split'
                                   and exists (select 1 from public.leave_requests q where q.id = l.reference_id and q.created_at <= p.rehired_at))))
                             or (l.reference_type = 'period_closing'
                                 and l.reference_id in (select o.id from public.employment_periods o where o.employee_id = p.employee_id and o.period_no <= p.period_no)))), 0) as days
      from types
  loop
    if t.leave_type_code = 'annual' and p_annual is not null then t.days := p_annual; end if;
    if t.leave_type_code = 'annual' then
      -- plus what an earlier exit-leave check already set aside on this period
      v_annual := t.days - coalesce((select sum(l.amount_days) from public.leave_ledger l
                                      where l.employee_id = p.employee_id and l.leave_type_code = 'annual' and l.reference_type = 'period_closing' and l.reference_id = p.id), 0);
    end if;
    continue when t.days = 0;
    insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, note, created_by, idempotency_key)
    values (p.employee_id, t.leave_type_code, current_date, 'adjustment', -t.days, 'period_closing', p.id,
            'Separated: balance of the earlier employment period, kept on that period and not carried over', p_actor, 'period_closing:' || p.id::text || ':' || t.leave_type_code);
  end loop;
  select coalesce(sum(c.days), 0) into v_recovery from public.comp_day_ledger c
   where c.employee_id = p.employee_id
     and ((c.reference_type is distinct from 'period_closing' and c.created_at <= p.rehired_at)
          or (c.reference_type = 'period_closing' and c.reference_id in (select o.id from public.employment_periods o where o.employee_id = p.employee_id and o.period_no < p.period_no)));
  if v_recovery <> 0 then
    perform set_config('lc.period_closing', 'on', true);
    insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, note, created_by)
    values (p.employee_id, current_date, case when v_recovery > 0 then 'reversal' else 'adjustment' end::public.comp_day_entry_type, -v_recovery, 'period_closing', 'period_closing', p.id,
            'Separated: balance of the earlier employment period, not carried over', p_actor);
    perform set_config('lc.period_closing', '', true);
  end if;
  update public.employment_periods set balance_separated_at = now(), balance_separated_by = p_actor, separated_annual_days = v_annual, separated_recovery_days = v_recovery, separation_note = v_note
   where id = p.id;
  return jsonb_build_object('replayed', false, 'annual_days', v_annual, 'recovery_days', v_recovery, 'check', v_note is not null);
end;
$$;
revoke all on function public._lc_separate(uuid, uuid, numeric) from public, anon, authenticated, service_role;
drop function if exists public._lc_separate(uuid, uuid);

create or replace function public.lc_separate_on_rehire()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p record;
begin
  -- the cases of the earlier period are finished: a new period can have its own
  update public.employment_cases set status = 'closed', withdrawal_requested_at = null, rev = rev + 1 where employee_id = new.employee_id and status not in ('withdrawn', 'rejected', 'closed');
  if auth.uid() is not null then
    -- oldest first, so that an earlier period never yet dealt with keeps its own amount; the new period starts at zero whatever is found
    for p in select q.id from public.employment_periods q where q.employee_id = new.employee_id and q.balance_separated_at is null and q.annual_balance_status <> 'reconciled' order by q.period_no loop
      perform public._lc_separate(p.id, auth.uid());
    end loop;
  end if;
  return null;
end;
$$;
revoke all on function public.lc_separate_on_rehire() from public, anon, authenticated, service_role;
drop trigger if exists zz_lc_separate_on_rehire on public.employment_periods;
create trigger zz_lc_separate_on_rehire after insert on public.employment_periods for each row execute function public.lc_separate_on_rehire();

-- For a person rehired before this row: HR separates each earlier period deliberately, oldest first. Where the figure is not certain HR states it.
create or replace function public.lc_separate_old_balance(p_period_id uuid, p_note text, p_annual_days numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.employment_periods%rowtype;
  o public.employment_periods%rowtype;
  v_res jsonb;
begin
  select * into p from public.employment_periods where id = p_period_id;
  perform public._hr_exit_assert(p.employee_id, true);
  if p.balance_separated_at is not null then return jsonb_build_object('replayed', true); end if;
  if length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Say why the earlier balance is being separated.' using errcode = '23514'; end if;
  if p.annual_balance_status = 'reconciled' then raise exception 'This period was already reconciled, so there is nothing to separate.' using errcode = '55000'; end if;
  select * into o from public.employment_periods q where q.employee_id = p.employee_id and q.period_no < p.period_no and q.balance_separated_at is null and q.annual_balance_status <> 'reconciled'
   order by q.period_no limit 1;
  if o.id is not null then raise exception 'Separate the earlier period that ended on % first.', to_char(o.end_date, 'DD Mon YYYY') using errcode = '55000'; end if;
  if public._lc_figure_unclear(p.id) and p_annual_days is null then
    raise exception 'A balance confirmation or a later reconciliation was recorded after this rehire, so the earlier Annual Leave figure is not certain. Agree with Finance how many of its days are still in the current balance and enter that number (0 if none).' using errcode = '55000', hint = 'figure_needed';
  end if;
  if p_annual_days is not null and (not public._lc_figure_unclear(p.id) or p_annual_days * 2 <> trunc(p_annual_days * 2) or abs(p_annual_days) > 500) then
    raise exception 'Leave the days empty: the earlier figure is worked out from the records.' using errcode = '23514';
  end if;
  v_res := public._lc_separate(p.id, auth.uid(), p_annual_days);
  update public.employment_periods set separation_note = left(coalesce(separation_note || ' ', '') || btrim(p_note), 500) where id = p.id;
  return v_res;
end;
$$;
revoke all on function public.lc_separate_old_balance(uuid, text, numeric) from public, anon;
grant execute on function public.lc_separate_old_balance(uuid, text, numeric) to authenticated;

create or replace function public._hr_annual_closing_entry_ids(p_employee_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case
             when p.balance_separated_at is not null then
               (select coalesce(array_agg(l.id), '{}'::uuid[]) from leave_ledger l
                 where l.employee_id = p.employee_id and l.leave_type_code = 'annual' and (l.reference_type = 'period_closing' or (l.reference_type = 'exit_leave_split' and l.created_at > p.rehired_at)))
             when p.annual_balance_status = 'reconciled' then coalesce(p.annual_reconciliation_entry_ids, '{}'::uuid[])
             when p.annual_balance_status = 'payment_not_tracked' then (select coalesce(array_agg(l.id), '{}'::uuid[]) from leave_ledger l
                                               where l.employee_id = p.employee_id and l.leave_type_code = 'annual' and l.created_at > p.rehired_at
                                                 and l.reference_type in ('balance_confirmation', 'balance_change_review', 'exit_leave_split'))
             else '{}'::uuid[] end
      from employment_periods p
     where p.employee_id = p_employee_id
     order by p.period_no desc limit 1), '{}'::uuid[]);
$$;
create or replace function public.leave_requests_period_isolation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.leave_type_code is distinct from 'annual' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if not (new.status = 'approved' and old.status is distinct from 'approved') then
      return new;
    end if;
  end if;
  if exists (select 1 from employment_periods p where p.employee_id = new.employee_id and p.annual_balance_status = 'payment_not_tracked' and p.balance_separated_at is null) then
    raise exception 'Annual Leave from this person''s earlier employment period has not been reconciled (payment not tracked). HR and Finance reconcile it on the employee profile before Annual Leave can be booked or approved.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create or replace function public.my_annual_leave_hold()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.employment_periods p where p.employee_id = public.current_employee_id() and p.annual_balance_status = 'payment_not_tracked' and p.balance_separated_at is null);
$$;
create or replace function public.fss_collect(p_employee uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb := public.fss_collect_base(p_employee);
  v_rows jsonb;
  v_rehired timestamptz;
  v_start date;
  v_closing uuid[];
  v_in numeric;
  v_earlier numeric;
  v_earlier_rows int;
begin
  if v is null then return null; end if;
  -- Entries written before the latest rehire belong to the earlier employment even when they are dated later (a booking's deduction carries
  -- the date of the leave): they are never counted as leave taken in this period.
  select max(p.rehired_at) into v_rehired from public.employment_periods p where p.employee_id = p_employee;
  if v_rehired is not null then
    v_start := public.fss_period_start(p_employee);
    v_closing := public._hr_annual_closing_entry_ids(p_employee);
    select coalesce(sum(l.amount_days) filter (where l.txn_date >= v_start and l.created_at > v_rehired and not (l.id = any(v_closing))), 0),
           coalesce(sum(l.amount_days) filter (where (l.txn_date < v_start or l.created_at <= v_rehired or l.id = any(v_closing)) and l.reference_type is distinct from 'period_closing'), 0),
           count(*) filter (where (l.txn_date < v_start or l.created_at <= v_rehired or l.id = any(v_closing)) and l.reference_type is distinct from 'period_closing')
      into v_in, v_earlier, v_earlier_rows
      from public.leave_ledger l where l.employee_id = p_employee and l.leave_type_code = 'annual';
    v := jsonb_set(v, '{leave}', (v -> 'leave') || jsonb_build_object('balance_days', v_in, 'earlier_period_days', v_earlier, 'earlier_period_rows', v_earlier_rows));
  end if;
  -- added only when there is something to say, so statements of everyone else keep their fingerprint
  v_rows := public._hr_exit_leave_rows(p_employee);
  if jsonb_array_length(v_rows) > 0 then
    v := jsonb_set(v, '{leave,exit_bookings}', (
      select jsonb_agg(jsonb_build_object('request_id', r -> 'request_id', 'start_date', r -> 'start_date', 'end_date', r -> 'end_date', 'last_day', r -> 'last_day',
                                          'state', r -> 'state', 'charged_days', r -> 'charged_days', 'days_taken', r -> 'days_taken', 'record_id', r -> 'record_id'))
        from jsonb_array_elements(v_rows) r));
  end if;
  return v;
end;
$$;
create or replace function public.exit_leave_confirmation_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and new.leave_kind = 'annual' and public._hr_exit_leave_unresolved(new.employee_id) > 0
     -- an old case does not block the fresh period once its balance is separated, or the latest earlier period is reconciled
     and not exists (select 1 from public.employment_periods p where p.employee_id = new.employee_id and (p.balance_separated_at is not null or p.annual_balance_status = 'reconciled')
                        and p.period_no = (select max(period_no) from public.employment_periods where employee_id = new.employee_id)
                        and exists (select 1 from public.employees e where e.id = new.employee_id and e.employment_status <> 'terminated')) then
    raise exception 'The Annual Leave balance cannot be confirmed yet: leave booked across or after a last day of employment is not reconciled. HR records the days actually taken and Finance checks them (employee profile, Compensation tab).'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create or replace function public.hr_reconcile_period_balance(p_period_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p employment_periods%rowtype;
  v_employee uuid;
  v_note text;
begin
  select employee_id into v_employee from employment_periods where id = p_period_id;
  perform _hr_exit_assert(v_employee, true);
  v_note := _hr_exit_reason(p_note);
  select * into p from employment_periods where id = p_period_id for update;
  if p.annual_balance_status = 'reconciled' then return jsonb_build_object('status', 'reconciled', 'replayed', true); end if;
  if p.annual_balance_status <> 'payment_not_tracked' then raise exception 'There is no earlier Annual Leave balance to reconcile for this period.' using errcode = '22023'; end if;
  if p.balance_separated_at is not null then
    -- the earlier balance already sits on that period and nothing carries over: recording the outcome changes no balance and no pay
    update employment_periods set annual_balance_status = 'reconciled', annual_reconciled_at = now(), annual_reconciled_by = auth.uid(), annual_reconciliation_note = v_note,
           annual_reconciliation_entry_ids = public._hr_annual_closing_entry_ids(p.employee_id), annual_carried_days = 0 where id = p.id;
    return jsonb_build_object('status', 'reconciled', 'replayed', false, 'carried_days', 0);
  end if;
  raise exception 'Separate the earlier balance first: nothing is carried into the new period.' using errcode = '55000';
end;
$$;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- 8. Exit leave from every funding source
-- ------------------------------------------------------------------------------------------------------------------------------------------
alter table public.exit_leave_records add column if not exists restore_recovery_days numeric(5,2) not null default 0;

create or replace function public._hr_exit_leave_rows(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e public.employees%rowtype;
  r public.leave_requests%rowtype;
  p public.employment_periods%rowtype;
  x public.exit_leave_records%rowtype;
  v_last date;
  v_rows jsonb := '[]'::jsonb;
  v_gross numeric;
  v_other numeric;
  v_split numeric;
  v_original numeric;
  v_ded_n int;
  v_ded uuid;
  v_comp numeric;
  v_max numeric;
  v_block text;
  v_state text;
  v_comp_original numeric;
begin
  select * into e from public.employees where id = p_employee_id;
  if e.id is null then return v_rows; end if;
  for r in
    select * from public.leave_requests q
     where q.employee_id = e.id and q.deleted_at is null
       and (q.leave_type_code in ('annual', 'recovery') or exists (select 1 from public.comp_day_ledger c where c.reference_type = 'leave_request' and c.reference_id = q.id)) and q.status in ('submitted', 'pending_approval', 'approved')
     order by q.start_date, q.id
  loop
    select * into p from public.employment_periods ep where ep.employee_id = e.id and ep.rehired_at >= r.created_at order by ep.period_no limit 1;
    if p.id is not null then
      -- closed only by a reconciliation of the period the booking was made in: a later period's decision does not settle it
      continue when p.annual_balance_status = 'reconciled';
      v_last := p.end_date;
    else
      v_last := case when e.employment_status = 'terminated' then e.termination_date end;
    end if;
    select * into x from public.exit_leave_records z where z.leave_request_id = r.id and z.status <> 'superseded';
    continue when v_last is null;
    continue when r.end_date <= v_last and x.id is null;

    select coalesce(sum(-l.amount_days), 0), count(*), min(l.id::text)::uuid into v_gross, v_ded_n, v_ded
      from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = r.id and l.entry_type = 'deduction';
    select coalesce(sum(l.amount_days) filter (where l.reference_type is distinct from 'exit_leave_split'), 0),
           coalesce(sum(l.amount_days) filter (where l.reference_type = 'exit_leave_split'), 0)
      into v_other, v_split
      from public.leave_ledger l
     where l.reversal_of_id in (select d.id from public.leave_ledger d where d.reference_type = 'leave_request' and d.reference_id = r.id and d.entry_type = 'deduction');
    v_original := v_gross - v_other;
    -- the Recovery Leave part as it was taken off (less anything an earlier ordinary step returned)
    select coalesce(-sum(c.days), 0) into v_comp from public.comp_day_ledger c where c.reference_type = 'leave_request' and c.reference_id = r.id and c.days < 0 and c.reversal_of_id is null;
    select v_comp - coalesce(sum(c.days), 0) into v_comp_original from public.comp_day_ledger c
     where c.days > 0 and c.reversal_of_id in (select d.id from public.comp_day_ledger d where d.reference_type = 'leave_request' and d.reference_id = r.id and d.days < 0 and d.reversal_of_id is null);
    v_comp_original := greatest(0, v_comp_original);
    -- already returned in full by an earlier step (nothing left to split)
    continue when r.status = 'approved' and x.id is null and v_ded_n + (case when v_comp > 0 then 1 else 0 end) > 0 and v_original + v_comp_original <= 0;

    v_block := null;
    v_max := 0;
    if r.start_date <= v_last then
      if public.leave_calendar_gap(e.country_code, r.start_date, least(r.end_date, v_last), r.leave_type_code) is not null then
        v_max := null;
      else
        v_max := public.leave_expected_total_days(e.country_code, r.start_date, least(r.end_date, v_last), r.half_day_start, r.half_day_end and r.end_date <= v_last, r.leave_type_code);
      end if;
      if v_max is null then v_block := 'The days up to the last day cannot be counted: the leave policy or the confirmed public holiday calendar is missing. Next: HR puts the policy and calendar in place, then records the days.';
      end if;
    end if;
    v_state := case
      when r.status <> 'approved' then 'waiting_decision'
      when v_block is not null then 'blocked'
      when x.id is null then 'to_record'
      when x.last_day <> v_last or x.request_start <> r.start_date or x.request_end <> r.end_date or x.half_day_start <> r.half_day_start
           or x.half_day_end <> r.half_day_end or x.charged_days <> v_original + v_comp_original or x.days_taken > greatest(0, least(v_max, v_original + v_comp_original)) then 'changed'
      when x.status = 'finance_checked' and v_split = x.restore_days - x.restore_recovery_days then 'verified'
      when x.status = 'recorded' then 'waiting_finance'
      else 'changed' end;

    v_rows := v_rows || jsonb_build_object(
      'request_id', r.id, 'start_date', r.start_date, 'end_date', r.end_date, 'half_day_start', r.half_day_start, 'half_day_end', r.half_day_end,
      'booked_days', r.total_days, 'status', r.status, 'leave_type_code', r.leave_type_code, 'last_day', v_last,
      'charged_days', v_original + v_comp_original, 'still_charged_days', v_original + v_comp_original - v_split - case when x.status = 'finance_checked' then x.restore_recovery_days else 0 end,
      'charged_annual', v_original, 'charged_recovery', v_comp_original, 'returned_annual', v_split, 'restore_recovery_days', x.restore_recovery_days,
      'max_taken', case when v_max is null then null else greatest(0, least(v_max, v_original + v_comp_original)) end, 'blocked_reason', v_block, 'state', v_state,
      'deduction_id', v_ded, 'record_id', x.id, 'days_taken', x.days_taken, 'restore_days', x.restore_days);
  end loop;
  return v_rows;
end;
$$;

drop function if exists public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text);
create or replace function public.exit_leave_record(p_employee_id uuid, p_request_id uuid, p_days_taken numeric, p_reason text, p_expected_last_day date, p_expected_charged numeric,
                                                    p_expected_record uuid, p_expected_state text, p_restore_recovery numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.fss_viewer(p_employee_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_row jsonb;
  x public.exit_leave_records%rowtype;
  v_original numeric;
  v_balance numeric;
  v_split numeric;
  v_id uuid;
  v_restore numeric;
  v_rec numeric;
  v_annual_part numeric;
begin
  if v_viewer is null or not (v_viewer ->> 'is_hr')::boolean or (v_viewer ->> 'is_subject')::boolean then
    raise exception 'Only an HR Admin of the person''s company records the days actually taken, and never their own.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('final_settlement:' || p_employee_id::text));
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || p_employee_id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || p_employee_id::text));
  select r into v_row from jsonb_array_elements(public._hr_exit_leave_rows(p_employee_id)) r where r ->> 'request_id' = p_request_id::text;
  if v_row is null then
    raise exception 'This leave request does not need days recorded for a last day. Reload the page.' using errcode = '55000';
  end if;
  if v_row ->> 'state' = 'waiting_decision' then
    raise exception 'This leave request is still waiting for a decision. It is approved or rejected first.' using errcode = '55000';
  end if;
  if v_row ->> 'blocked_reason' is not null then
    raise exception '%', v_row ->> 'blocked_reason' using errcode = '55000';
  end if;
  v_original := (v_row ->> 'charged_days')::numeric;
  if p_expected_last_day is distinct from (v_row ->> 'last_day')::date or p_expected_charged is distinct from v_original then
    raise exception 'The last day or the booking changed while this page was open. Check the figures again, then save.' using errcode = '55000';
  end if;
  if p_days_taken is null or p_days_taken < 0 or p_days_taken > (v_row ->> 'max_taken')::numeric or p_days_taken * 2 <> trunc(p_days_taken * 2) then
    raise exception 'Days taken must be in half days, from 0 to % (what this booking covers up to and including the last day).', trim_scale((v_row ->> 'max_taken')::numeric) using errcode = '23514';
  end if;
  if v_reason is null or length(v_reason) < 5 or length(v_reason) > 1000 then
    raise exception 'Say what the number of days is based on (5 to 1000 characters).' using errcode = '23514';
  end if;
  -- where the days not taken came from: by default the last source used first (Annual Leave was drawn after Recovery Leave)
  v_restore := v_original - p_days_taken;
  v_rec := coalesce(p_restore_recovery, greatest(0, v_restore - (v_row ->> 'charged_annual')::numeric));
  v_annual_part := v_restore - v_rec;
  if v_rec < 0 or v_rec > (v_row ->> 'charged_recovery')::numeric or v_annual_part < 0 or v_annual_part > (v_row ->> 'charged_annual')::numeric or v_rec * 2 <> trunc(v_rec * 2) then
    raise exception 'The % day(s) not taken cannot be split that way: at most % came from Annual Leave and % from Recovery Leave.', trim_scale(v_restore), trim_scale((v_row ->> 'charged_annual')::numeric),
      trim_scale((v_row ->> 'charged_recovery')::numeric) using errcode = '23514';
  end if;
  select * into x from public.exit_leave_records z where z.leave_request_id = p_request_id and z.status <> 'superseded' for update;
  -- the same save sent again returns what is already stored
  if x.id is not null and v_row ->> 'state' in ('waiting_finance', 'verified') and x.days_taken = p_days_taken and x.restore_recovery_days = v_rec and x.reason = v_reason and x.recorded_by = auth.uid() then
    return jsonb_build_object('id', x.id, 'status', x.status, 'replayed', true);
  end if;
  -- anything else must have been written from the current record and review state: a late retry or an older tab changes nothing
  if p_expected_record is distinct from x.id or p_expected_state is distinct from v_row ->> 'state' then
    raise exception 'The days for this booking were recorded or checked again after this page was opened, so nothing was saved. Reload the page and check the current record.'
      using errcode = '55000', hint = 'stale_record';
  end if;
  if x.id is not null then
    update public.exit_leave_records set status = 'superseded', superseded_at = now() where id = x.id;
  end if;
  select coalesce(sum(l.amount_days), 0) into v_balance from public.leave_ledger l where l.employee_id = p_employee_id and l.leave_type_code = 'annual';
  v_split := (v_row ->> 'returned_annual')::numeric;
  insert into public.exit_leave_records (employee_id, company_id, leave_request_id, last_day, request_start, request_end, half_day_start, half_day_end,
                                         charged_days, days_taken, restore_days, restore_recovery_days, balance_before, balance_proposed, reason, recorded_by)
  select p_employee_id, e.company_id, p_request_id, (v_row ->> 'last_day')::date, (v_row ->> 'start_date')::date, (v_row ->> 'end_date')::date,
         (v_row ->> 'half_day_start')::boolean, (v_row ->> 'half_day_end')::boolean, v_original, p_days_taken, v_restore, v_rec,
         v_balance, v_balance + v_annual_part - v_split, v_reason, auth.uid()
    from public.employees e where e.id = p_employee_id
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'status', 'recorded', 'replayed', false);
end;
$$;
revoke all on function public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text, numeric) from public, anon, service_role;
grant execute on function public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text, numeric) to authenticated;

create or replace function public.exit_leave_finance_check(p_record_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  x public.exit_leave_records%rowtype;
  v_viewer jsonb;
  v_row jsonb;
  v_delta numeric;
  v_entry uuid;
  v_balance numeric;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_left numeric;
  v_take numeric;
  d record;
  p public.employment_periods%rowtype;
begin
  select * into x from public.exit_leave_records where id = p_record_id;
  v_viewer := case when x.id is null then null else public.fss_viewer(x.employee_id) end;
  if v_viewer is null or not (v_viewer ->> 'is_finance')::boolean or (v_viewer ->> 'is_subject')::boolean then
    raise exception 'Only Finance of the person''s company checks this, and never their own.' using errcode = '42501';
  end if;
  if x.recorded_by = auth.uid() then
    raise exception 'The Finance check must be done by a different person from the one who recorded the days.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('final_settlement:' || x.employee_id::text));
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || x.employee_id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || x.employee_id::text));
  select * into x from public.exit_leave_records where id = p_record_id for update;
  select r into v_row from jsonb_array_elements(public._hr_exit_leave_rows(x.employee_id)) r where r ->> 'request_id' = x.leave_request_id::text;
  if x.status = 'finance_checked' and x.checked_by = auth.uid() then
    -- "already checked" is only the answer while the check still stands: the same record still verified, or its period since reconciled and closed
    if (v_row ->> 'state' = 'verified' and v_row ->> 'record_id' = x.id::text)
       or (v_row is null and (select q.annual_balance_status from public.employment_periods q join public.leave_requests lr on lr.id = x.leave_request_id
                                 where q.employee_id = x.employee_id and q.rehired_at >= lr.created_at order by q.period_no limit 1) = 'reconciled') then
      return jsonb_build_object('id', x.id, 'status', x.status, 'replayed', true);
    end if;
    raise exception 'This was checked earlier, but something it depends on has changed since, so it is not settled. Nothing was changed. Reload and check the current figures.' using errcode = '55000';
  end if;
  if x.status <> 'recorded' or v_row is null or v_row ->> 'state' <> 'waiting_finance' or v_row ->> 'record_id' <> x.id::text or v_row ->> 'blocked_reason' is not null then
    raise exception 'The record changed after it was opened (a new entry by HR, a different last day or a changed booking). Nothing was released. Reload and check the current figures.' using errcode = '55000';
  end if;
  if v_note is not null and length(v_note) > 1000 then raise exception 'The note is too long (1000 characters at most).' using errcode = '23514'; end if;
  -- only the Annual Leave part moves a balance. A Recovery part not taken stays on the record and is not returned: Recovery Leave is forfeited when employment ends.
  v_delta := (x.restore_days - x.restore_recovery_days) - (v_row ->> 'returned_annual')::numeric;
  if v_delta <> 0 then
    v_left := abs(v_delta);
    for d in select l.id, -l.amount_days - coalesce((select sum(r.amount_days) from public.leave_ledger r where r.reversal_of_id = l.id), 0) as open,
                    coalesce((select sum(r.amount_days) from public.leave_ledger r where r.reversal_of_id = l.id and r.reference_type = 'exit_leave_split'), 0) as given
               from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = x.leave_request_id and l.entry_type = 'deduction' order by l.created_at desc, l.id loop
      v_take := least(v_left, case when v_delta > 0 then d.open else d.given end);
      continue when v_take <= 0;
      insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
        values (x.employee_id, 'annual', current_date, 'reversal', sign(v_delta) * v_take, 'exit_leave_split', x.leave_request_id, d.id,
                'Days not taken up to the last day, recorded by HR and checked by Finance', auth.uid(), 'exit_leave:' || x.id::text || ':' || d.id::text)
        returning id into v_entry;
      v_left := v_left - v_take;
    end loop;
    if v_left > 0 then raise exception 'The days could not all be matched to a deduction on the leave record. Nothing was released.' using errcode = '55000'; end if;
    -- for a person already back in a new period, the returned days belong to the earlier one: separated at once, so the new balance does not move
    select * into p from public.employment_periods q where q.employee_id = x.employee_id
       and exists (select 1 from public.leave_requests lr where lr.id = x.leave_request_id and q.rehired_at >= lr.created_at) order by q.period_no limit 1;
    -- (also when a later period is already reconciled: the live balance is then the fresh one, though this period was never separated)
    if p.id is not null and (p.balance_separated_at is not null
        or exists (select 1 from public.employment_periods q where q.employee_id = p.employee_id and q.period_no > p.period_no and q.annual_balance_status = 'reconciled')) then
      insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, note, created_by, idempotency_key)
        values (x.employee_id, 'annual', current_date, 'adjustment', -v_delta, 'period_closing', p.id, 'Kept on the earlier employment period (exit leave reconciliation)', auth.uid(), 'exit_leave_closing:' || x.id::text);
      update public.employment_periods set separated_annual_days = coalesce(separated_annual_days, 0) + v_delta where id = p.id and balance_separated_at is not null;
    end if;
  end if;
  perform public._lc_flag_pay(x.employee_id, x.last_day + 1, x.request_end, 'exit_leave', x.id);
  select coalesce(sum(l.amount_days), 0) into v_balance from public.leave_ledger l where l.employee_id = x.employee_id and l.leave_type_code = 'annual';
  update public.exit_leave_records set status = 'finance_checked', checked_by = auth.uid(), checked_at = now(), check_note = v_note, ledger_entry_id = v_entry,
         balance_after = v_balance where id = x.id;
  return jsonb_build_object('id', x.id, 'status', 'finance_checked', 'replayed', false, 'balance_after', v_balance);
end;
$$;

CREATE OR REPLACE FUNCTION public.hr_list_leave_work_overlaps(p_company_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  rec record;
  v_facts jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_count int := 0;
  v_truncated boolean := false;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may review work during approved leave.' using errcode = '42501';
  end if;
  perform public.ldr_assert_hr(p_company_id);
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a valid date range.';
  end if;
  if p_to - p_from + 1 > 93 then
    raise exception 'Choose a date range of 93 days or fewer.';
  end if;

  for rec in
    select lr.id as request_id, g::date as local_date, btrim(e.first_name || ' ' || e.last_name) as name
    from public.leave_requests lr
    join public.employees e on e.id = lr.employee_id
    cross join lateral generate_series(greatest(lr.start_date, p_from), least(lr.end_date, lr.employment_ended_on, p_to), interval '1 day') g
    where e.company_id = p_company_id and lr.status = 'approved' and lr.deleted_at is null and lr.leave_type_code in ('annual', 'recovery')
      and not (g::date = lr.start_date and lr.half_day_start) and not (g::date = least(lr.end_date, lr.employment_ended_on) and public.leave_effective_half_end(lr))
      and exists (
        select 1 from public.attendance_segments s
        where s.employee_id = e.id
          and s.segment_start < (((g::date + 1)::timestamp) at time zone public.country_timezone(e.country_code))
          and coalesce(s.segment_end, 'infinity'::timestamptz) > ((g::date::timestamp) at time zone public.country_timezone(e.country_code)))
    order by g::date, name, lr.id
  loop
    v_facts := public.ldr_facts(rec.request_id, rec.local_date);
    if v_facts is null or ((v_facts ->> 'recorded_minutes')::int <= 0 and not (v_facts ->> 'open_clock')::boolean) then
      continue;
    end if;
    if v_count >= 200 then
      v_truncated := true;
      exit;
    end if;
    v_count := v_count + 1;
    v_rows := v_rows || jsonb_build_object('request_id', rec.request_id, 'employee_id', v_facts -> 'employee_id', 'employee_name', v_facts -> 'employee_name',
      'leave_type_code', v_facts -> 'leave_type_code', 'local_date', rec.local_date, 'recorded_minutes', v_facts -> 'recorded_minutes', 'open_clock', v_facts -> 'open_clock',
      'eligibility', v_facts -> 'eligibility', 'review_only_reasons', v_facts -> 'review_only_reasons', 'decided', v_facts -> 'decided', 'decision', v_facts #> '{review,decision}');
  end loop;

  return jsonb_build_object('from', p_from, 'to', p_to, 'truncated', v_truncated, 'rows', v_rows);
end;
$function$;
CREATE OR REPLACE FUNCTION public.manager_leave_day_work_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_rows jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() or public.current_employee_id() is null then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(x.row order by x.local_date desc, x.name, x.request_id), '[]'::jsonb) into v_rows
  from (
    select d.local_date, btrim(e.first_name || ' ' || e.last_name) as name, lr.id as request_id,
           jsonb_build_object('request_id', lr.id, 'employee_id', e.id, 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'local_date', d.local_date,
             'recorded_minutes', round(w.secs / 60.0),
             'confirmed_days', c.confirmed_days, 'confirmed_at', c.confirmed_at, 'confirmed_by_me', c.confirmed_by = auth.uid(), 'note', c.note) as row
    from public.leave_requests lr
    join public.employees e on e.id = lr.employee_id
    cross join lateral (select g::date as local_date from generate_series(greatest(lr.start_date, current_date - 93), least(lr.end_date, lr.employment_ended_on, current_date), interval '1 day') g) d
    cross join lateral (
      select coalesce(sum(extract(epoch from (least(s.segment_end, ((d.local_date + 1)::timestamp) at time zone public.country_timezone(e.country_code))
                                              - greatest(s.segment_start, (d.local_date::timestamp) at time zone public.country_timezone(e.country_code))))), 0) as secs
      from public.attendance_segments s
      join public.attendance_sessions a on a.id = s.session_id
      where s.employee_id = e.id and a.status = 'closed' and s.segment_end is not null
        and s.segment_start < ((d.local_date + 1)::timestamp) at time zone public.country_timezone(e.country_code)
        and s.segment_end > (d.local_date::timestamp) at time zone public.country_timezone(e.country_code)) w
    left join public.leave_day_work_confirmations c on c.leave_request_id = lr.id and c.local_date = d.local_date
    where lr.status = 'approved' and lr.deleted_at is null and lr.leave_type_code = 'annual'
      and lr.end_date >= current_date - 93 and lr.start_date <= current_date
      and not (d.local_date = lr.start_date and lr.half_day_start) and not (d.local_date = least(lr.end_date, lr.employment_ended_on) and public.leave_effective_half_end(lr))
      and e.id is distinct from public.current_employee_id() and public.is_manager_of(e.id)
      and w.secs > 0
    limit 200
  ) x;
  return v_rows;
end;
$function$;
CREATE OR REPLACE FUNCTION public.ldr_facts(p_request_id uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  r public.leave_requests%rowtype;
  e public.employees%rowtype;
  c public.countries%rowtype;
  v_tz text;
  v_reasons text[] := '{}';
  v_tot numeric[] := array[0, 0, 0];
  v_day numeric[] := array[null, null, null]::numeric[];
  v_modes text[] := '{}';
  v_names text[] := array['workingDays', 'calendarDays', 'calendarDaysExtendForHolidays'];
  v_charge numeric;
  v_charges numeric[] := '{}';
  v_d date;
  v_hol boolean;
  v_wd boolean;
  v_val numeric;
  v_counted boolean[];
  i int;
  v_leave_rows jsonb;
  v_comp_rows jsonb;
  v_n_leave int;
  v_n_comp int;
  v_funding jsonb;
  v_row_id uuid;
  v_row_amount numeric := 0;
  v_row_restored numeric := 0;
  v_row_type text;
  v_prev boolean;
  v_work jsonb;
  v_minutes int := 0;
  v_review public.leave_day_reviews%rowtype;
  v_recovery jsonb;
  v_restorable numeric := 0;
  v_start timestamptz;
  v_end timestamptz;
  v_rc_overlap boolean := false;
  v_rc_unresolved boolean := false;
begin
  select * into r from public.leave_requests where id = p_request_id and deleted_at is null;
  if r.id is null then
    return null;
  end if;
  select * into e from public.employees where id = r.employee_id;
  select * into c from public.countries where code = e.country_code;
  v_tz := public.country_timezone(e.country_code);

  -- request-level reasons
  if r.status <> 'approved' then v_reasons := array_append(v_reasons, 'request_not_approved'); end if;
  if r.leave_type_code = 'recovery' then v_reasons := array_append(v_reasons, 'recovery_leave_review_only');
  elsif r.leave_type_code <> 'annual' then v_reasons := array_append(v_reasons, 'leave_type_not_supported'); end if;
  if p_date < r.start_date or p_date > least(r.end_date, r.employment_ended_on) then v_reasons := array_append(v_reasons, 'date_outside_request'); end if;

  -- per-date charge, derived with the same rule as computeLeaveDays under each deduction mode; trusted only where it reproduces the stored total
  for v_d in select g::date from generate_series(r.start_date, r.end_date, interval '1 day') g loop
    select exists (select 1 from public.public_holidays h where h.country_code = e.country_code and h.holiday_date = v_d) into v_hol;
    if c.working_weekdays is not null and cardinality(c.working_weekdays) > 0 then
      v_wd := extract(dow from v_d)::int = any (c.working_weekdays);
    else
      v_wd := ((extract(dow from v_d)::int - c.week_start_day + 7) % 7) < 5;
    end if;
    v_val := case when v_d = r.start_date and v_d = r.end_date then (case when r.half_day_start or public.leave_effective_half_end(r) then 0.5 else 1 end)
                  else 1 - (case when v_d = r.start_date and r.half_day_start then 0.5 else 0 end) - (case when v_d = least(r.end_date, r.employment_ended_on) and public.leave_effective_half_end(r) then 0.5 else 0 end) end;
    v_counted := array[v_wd and not v_hol, true, not v_hol];
    for i in 1..3 loop
      if v_counted[i] then v_tot[i] := v_tot[i] + v_val; end if;
      if v_d = p_date then v_day[i] := case when v_counted[i] then v_val else 0 end; end if;
    end loop;
  end loop;
  for i in 1..3 loop
    if v_tot[i] = r.total_days then
      v_modes := v_modes || v_names[i];
      if v_day[i] is not null then v_charges := v_charges || v_day[i]; end if;
    end if;
  end loop;
  if cardinality(v_modes) = 0 or cardinality(v_charges) = 0 or (select min(x) <> max(x) from unnest(v_charges) x) then
    v_charge := null;
    if not ('date_outside_request' = any (v_reasons)) then v_reasons := array_append(v_reasons, 'charge_not_derivable'); end if;
  else
    v_charge := v_charges[1];
    if v_charge = 0 then v_reasons := array_append(v_reasons, 'zero_charge_day');
    elsif v_charge <> 1 then v_reasons := array_append(v_reasons, 'partial_day_charge'); end if;
  end if;
  if (p_date = r.start_date and r.half_day_start) or (p_date = least(r.end_date, r.employment_ended_on) and public.leave_effective_half_end(r)) then
    v_reasons := array_append(v_reasons, 'half_day_boundary');
  end if;
  -- ANY public holiday of the employee's country is review-only, whether or not the deduction mode charged it (calendar-day counting charges a full holiday)
  if exists (select 1 from public.public_holidays h where h.country_code = e.country_code and h.holiday_date = p_date) then
    v_reasons := array_append(v_reasons, 'public_holiday');
  end if;

  -- funding rows (what approval actually deducted)
  select coalesce(jsonb_agg(jsonb_build_object('source', 'leave_ledger', 'ledger_id', l.id, 'entry_type', l.entry_type, 'leave_type_code', l.leave_type_code, 'amount_days', l.amount_days,
           'restored_days', coalesce(x.restored, 0), 'remaining_days', -l.amount_days - coalesce(x.restored, 0)) order by l.created_at, l.id), '[]'::jsonb), count(*)
    into v_leave_rows, v_n_leave
  from public.leave_ledger l
  left join lateral (select sum(rv.amount_days) as restored from public.leave_ledger rv where rv.reversal_of_id = l.id) x on true
  where l.reference_type = 'leave_request' and l.reference_id = r.id and l.entry_type = 'deduction' and l.amount_days < 0;
  select coalesce(jsonb_agg(jsonb_build_object('source', 'comp_day_ledger', 'ledger_id', cl.id, 'entry_type', cl.entry_type, 'amount_days', cl.days,
           'restored_days', coalesce(x.restored, 0), 'remaining_days', -cl.days - coalesce(x.restored, 0)) order by cl.created_at, cl.id), '[]'::jsonb), count(*)
    into v_comp_rows, v_n_comp
  from public.comp_day_ledger cl
  left join lateral (select sum(rv.days) as restored from public.comp_day_ledger rv where rv.reversal_of_id = cl.id) x on true
  where cl.reference_type = 'leave_request' and cl.reference_id = r.id and cl.days < 0;
  v_funding := v_leave_rows || v_comp_rows;

  if r.leave_type_code = 'annual' then
    if v_n_comp > 0 and v_n_leave > 0 then v_reasons := array_append(v_reasons, 'mixed_funding');
    elsif v_n_comp > 0 then v_reasons := array_append(v_reasons, 'comp_day_funding');
    elsif v_n_leave <> 1 then v_reasons := array_append(v_reasons, 'funding_not_single_annual_row'); end if;
    if v_n_leave = 1 and v_n_comp = 0 then
      select (el ->> 'ledger_id')::uuid, -(el ->> 'amount_days')::numeric, (el ->> 'restored_days')::numeric, el ->> 'leave_type_code'
        into v_row_id, v_row_amount, v_row_restored, v_row_type
      from jsonb_array_elements(v_leave_rows) el limit 1;
      if v_row_type <> 'annual' then v_reasons := array_append(v_reasons, 'funding_not_single_annual_row'); end if;
      if v_row_amount <> r.total_days then v_reasons := array_append(v_reasons, 'ledger_total_mismatch'); end if;
    end if;
  end if;

  -- anything on the request other than earlier leave-day restorations
  select exists (select 1 from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = r.id and l.entry_type in ('reversal', 'adjustment'))
      or exists (select 1 from public.comp_day_ledger cl where cl.reference_type = 'leave_request' and cl.reference_id = r.id and cl.entry_type in ('reversal', 'adjustment'))
      or exists (select 1 from public.leave_ledger x where x.reversal_of_id in (select l.id from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = r.id)
                 and coalesce(x.reference_type, '') <> 'leave_day_review')
    into v_prev;
  if v_prev then v_reasons := array_append(v_reasons, 'previously_adjusted'); end if;

  -- recorded work on the LOCAL date
  v_work := public.ldr_work_on_date(r.employee_id, p_date, v_tz, r.decided_at);
  v_minutes := (v_work ->> 'recorded_minutes')::int;
  if (v_work ->> 'open_clock')::boolean then v_reasons := array_append(v_reasons, 'open_clock');
  elsif v_minutes <= 0 then v_reasons := array_append(v_reasons, 'no_recorded_work'); end if;
  if (v_work ->> 'overlapping_sessions')::boolean then v_reasons := array_append(v_reasons, 'overlapping_sessions'); end if;
  if (v_work ->> 'business_travel')::boolean then v_reasons := array_append(v_reasons, 'business_travel_segment'); end if;
  if (v_work ->> 'lead_count')::int > 1 then v_reasons := array_append(v_reasons, 'multiple_project_leads'); end if;
  if (v_work ->> 'edited_after_approval')::boolean then v_reasons := array_append(v_reasons, 'evidence_edited_after_approval'); end if;

  select * into v_review from public.leave_day_reviews where leave_request_id = r.id and local_date = p_date;

  if v_row_id is not null then
    v_restorable := least(1 - coalesce(case when v_review.status = 'decided' then v_review.restored_days end, 0), v_row_amount - v_row_restored);
    if v_review.status is distinct from 'decided' and v_restorable < 0.5 then v_reasons := array_append(v_reasons, 'nothing_left_to_restore'); end if;
  end if;

  -- related Recovery credit windows: listed, and DECIDING. A window that overlaps this date's completed work and has anything at stake
  -- (still open, an entitlement, a band, HR verification, a credit request or a credit ledger row) makes the day review-only.
  -- A whole window is never assumed to belong to one leave day, and no credit is ever offset automatically.
  v_start := (p_date::timestamp) at time zone v_tz;
  v_end := ((p_date + 1)::timestamp) at time zone v_tz;
  select coalesce(jsonb_agg(q.j order by q.ws), '[]'::jsonb),
         coalesce(bool_or(q.j ->> 'blocking' = 'overlap'), false),
         coalesce(bool_or(q.j ->> 'blocking' = 'unresolved'), false)
    into v_recovery, v_rc_overlap, v_rc_unresolved
  from (
    select w.window_start as ws,
           jsonb_build_object('window_id', w.id, 'window_index', w.window_index, 'window_start', w.window_start, 'window_end', w.window_end,
             'recorded_seconds', w.recorded_seconds, 'entitlement_days', w.entitlement_days, 'band', w.band, 'status', w.status,
             'credited_days', cr.credited, 'overlaps_work', ow.overlaps, 'spans_other_dates', (w.window_start < v_start or w.window_end > v_end),
             'hr_verification_required', w.hr_verification_required, 'credit_request_count', cr.n_req,
             'blocking', case
               when not ow.overlaps then null
               -- an AWARD artefact exists or may exist: an entitlement or band, any credit request, any credit ledger row, a credited amount
               when w.entitlement_days is null or w.band is null or w.entitlement_days > 0 or w.band <> 'none' or cr.n_req > 0 or cr.n_ledger > 0 or cr.credited <> 0 then
                 case when cr.credited <> 0 or cr.n_approved > 0 or w.hr_verification_required or w.window_start < v_start or w.window_end > v_end then 'overlap' else 'unresolved' end
               -- still open: later work inside the window could still earn an entitlement
               when w.status = 'open' then 'unresolved'
               -- closed, zero entitlement, no request, no ledger row (the engine's own leave_conflict / hr_verification_required flag, or a 24h window that merely spans
               -- other local dates): nothing is awarded, so it does not block
               else null end) as j
    from public.recovery_windows w
    cross join lateral (
      select exists (
        select 1 from public.attendance_segments s
        join public.attendance_sessions a on a.id = s.session_id
        where s.employee_id = r.employee_id and a.status = 'closed' and s.segment_end is not null
          and s.segment_start < v_end and s.segment_end > v_start
          and greatest(s.segment_start, v_start) < w.window_end and least(s.segment_end, v_end) > w.window_start) as overlaps) ow
    cross join lateral (
      select public.recovery_window_credited_days(w.id) as credited,
             (select count(*) from public.recovery_credit_requests q where q.recovery_window_id = w.id) as n_req,
             (select count(*) from public.recovery_credit_requests q where q.recovery_window_id = w.id and q.status::text = 'approved') as n_approved,
             (select count(*) from public.comp_day_ledger cl join public.recovery_credit_requests q on cl.reference_type = 'recovery_credit_request' and cl.reference_id = q.id
                where q.recovery_window_id = w.id) as n_ledger) cr
    where w.employee_id = r.employee_id and w.window_start < v_end and w.window_end > v_start
  ) q;
  -- an older per-day credit request (no window) for this very date
  if exists (select 1 from public.recovery_credit_requests q where q.employee_id = r.employee_id and q.work_date = p_date and q.recovery_window_id is null) then
    if exists (select 1 from public.recovery_credit_requests q where q.employee_id = r.employee_id and q.work_date = p_date and q.recovery_window_id is null and q.status::text = 'approved') then
      v_rc_overlap := true;
    else
      v_rc_unresolved := true;
    end if;
  end if;
  if v_rc_overlap then v_reasons := array_append(v_reasons, 'recovery_credit_overlap'); end if;
  if v_rc_unresolved then v_reasons := array_append(v_reasons, 'recovery_credit_unresolved'); end if;

  if cardinality(v_reasons) > 0 then v_restorable := 0; end if;

  return jsonb_build_object(
    'request_id', r.id, 'employee_id', r.employee_id, 'company_id', e.company_id,
    'employee_name', btrim(e.first_name || ' ' || e.last_name), 'country_code', e.country_code, 'time_zone', v_tz, 'local_date', p_date,
    'leave_type_code', r.leave_type_code, 'request_status', r.status, 'start_date', r.start_date, 'end_date', r.end_date,
    'half_day_start', r.half_day_start, 'half_day_end', r.half_day_end, 'request_total_days', r.total_days, 'decided_at', r.decided_at,
    'eligibility', case when cardinality(v_reasons) = 0 then 'actionable' else 'review_only' end,
    'review_only_reasons', to_jsonb(v_reasons),
    'original_charge', v_charge, 'charge_modes_matched', to_jsonb(v_modes),
    'funding', v_funding,
    'recorded_minutes', v_minutes, 'recorded_seconds', (v_work ->> 'recorded_seconds')::numeric,
    'open_clock', (v_work ->> 'open_clock')::boolean, 'work_segments', v_work -> 'work_segments',
    'related_recovery', v_recovery,
    'previously_adjusted', v_prev,
    'restorable_days', v_restorable,
    'review_row_id', v_review.id,
    'review', case when v_review.id is null then null else jsonb_build_object('id', v_review.id, 'status', v_review.status, 'decision', v_review.decision, 'reason', v_review.reason,
         'decided_by', v_review.decided_by, 'decided_at', v_review.decided_at, 'ledger_entry_id', v_review.ledger_entry_id, 'restored_days', v_review.restored_days, 'created_at', v_review.created_at) end,
    'decided', coalesce(v_review.status = 'decided', false),
    'deduction_ledger_id', v_row_id,
    'evidence_token', md5(jsonb_build_object('reasons', to_jsonb(v_reasons), 'charge', v_charge, 'total', r.total_days, 'status', r.status, 'decided_at', r.decided_at,
        'seconds', v_work ->> 'recorded_seconds', 'segments', v_work -> 'work_segments', 'open', v_work ->> 'open_clock', 'funding', v_funding,
        'recovery', v_recovery, 'restorable', v_restorable, 'review_status', v_review.status, 'review_decision', v_review.decision)::text)
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.recovery_break_evaluate(p_employee_id uuid, p_start date, p_end date, p_half_start boolean, p_half_end boolean, p_leave_type text, p_exclude uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_country text;
  v_lo date := p_start;
  v_hi date := p_end;
  v_ids uuid[] := '{}';
  v_this numeric;
  v_days numeric;
  v_annual boolean := p_leave_type = 'annual';
  v_found boolean;
  v_adjacent boolean;
  v_gap boolean;
  v_day date;
  v_limit numeric;
  r record;
begin
  select e.country_code into v_country from public.employees e where e.id = p_employee_id;
  if v_country is null or p_start is null or p_end is null or p_end < p_start then
    return null;
  end if;
  v_this := case when p_leave_type = 'recovery' then coalesce(public.recovery_request_workdays(v_country, p_start, p_end, p_half_start, p_half_end), 0) else 0 end;
  v_days := v_this;
  loop
    v_found := false;
    for r in
      select lr.id, lr.leave_type_code, lr.start_date, least(lr.end_date, lr.employment_ended_on) as end_date, lr.half_day_start, public.leave_effective_half_end(lr) as half_day_end
      from public.leave_requests lr
      where lr.employee_id = p_employee_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval', 'approved')
        and (p_exclude is null or lr.id <> p_exclude) and not (lr.id = any (v_ids))
        and least(lr.end_date, lr.employment_ended_on) >= greatest(v_lo - 31, lr.start_date) and lr.start_date <= v_hi + 31
      order by lr.start_date
    loop
      if r.start_date <= v_hi and r.end_date >= v_lo then
        v_adjacent := true;
      else
        -- joined unless a scheduled workday lies between the two (a genuine return to work)
        v_gap := false;
        for v_day in select g::date from generate_series(case when r.end_date < v_lo then r.end_date + 1 else v_hi + 1 end,
                                                         case when r.end_date < v_lo then v_lo - 1 else r.start_date - 1 end, interval '1 day') g loop
          if public.recovery_is_scheduled_workday(v_country, v_day) then v_gap := true; exit; end if;
        end loop;
        v_adjacent := not v_gap;
      end if;
      if v_adjacent then
        v_ids := v_ids || r.id;
        v_lo := least(v_lo, r.start_date);
        v_hi := greatest(v_hi, r.end_date);
        if r.leave_type_code = 'annual' then v_annual := true; end if;
        if r.leave_type_code = 'recovery' then
          v_days := v_days + coalesce(public.recovery_request_workdays(v_country, r.start_date, r.end_date, r.half_day_start, r.half_day_end), 0);
        end if;
        v_found := true;
      end if;
    end loop;
    exit when not v_found;
  end loop;
  v_limit := case when v_annual then 10 else 3 end;
  return jsonb_build_object(
    'break_start', v_lo, 'break_end', v_hi, 'joined_to_annual', v_annual, 'usual_limit', v_limit,
    'recovery_days', v_days, 'this_request_recovery_days', v_this, 'over_limit', v_days > v_limit, 'joined_request_ids', to_jsonb(v_ids));
end;
$function$;

commit;
