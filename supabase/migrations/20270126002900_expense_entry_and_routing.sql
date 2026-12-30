-- Row 117 (Round B, decisions 9-12, 15, 21, 22): expense classification, entry and routing.
--
-- One expense = one existing reimbursement claim with one line. That claim stays the payable unit, so payroll, statements and settlement keep
-- working per claim and a returned expense never holds back another one. The tables here add the classification, the review stage and the history.
-- Claims submitted before this migration have no expense row and keep their original approval route untouched.
--
-- Additive and idempotent. Install order: after 20270126002800. Changes two existing functions (request_status_guard, claim_line_claim_lock).

-- ------------------------------------------------------------------------------------------------ tables
create table if not exists public.expense_settings (
  id boolean primary key default true check (id),
  classification_required boolean not null default true,   -- new drafts must be classified before they can be submitted
  updated_at timestamptz not null default now()
);
insert into public.expense_settings (id) values (true) on conflict do nothing;

create table if not exists public.expense_batches (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users(id),
  company_id uuid not null references companies(id),
  source text not null default 'manual' check (source in ('manual', 'import')),
  file_name text,
  rows jsonb not null default '[]'::jsonb,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.expense_items (
  claim_id uuid primary key references reimbursement_claims(id) on delete cascade,
  company_id uuid not null references companies(id),
  employee_id uuid not null references employees(id),          -- claimant and payee
  kind text not null check (kind in ('project', 'internal')),
  project_id uuid references proj_projects(id),
  job_reference text,                                          -- an unlisted job, kept privately until Finance routes it
  recorded_by uuid not null references auth.users(id),
  incurred_by uuid not null references employees(id),
  paid_by text not null default 'employee' check (paid_by in ('employee', 'company_card', 'company_bill', 'advance')),
  expense_date date not null,
  category text not null,
  purpose text,
  orig_amount numeric(14,3) not null check (orig_amount > 0),
  orig_currency text not null check (orig_currency ~ '^[A-Z]{3}$'),
  fx_rate numeric(18,8),
  fx_source text,
  fx_date date,
  missing_receipt_reason text,
  receipt_exception_by uuid,
  receipt_exception_note text,
  original_required boolean not null default false,
  original_received_by uuid,
  original_received_at timestamptz,
  receipt_sha256 text,
  duplicate_reason text,
  stage text not null default 'draft' check (stage in ('draft', 'held_job', 'waiting_confirmation', 'waiting_review', 'waiting_finance', 'waiting_founder', 'cleared', 'returned', 'rejected', 'withdrawn')),
  stage_since timestamptz not null default now(),
  version int not null default 1,
  confirmed_version int,
  confirmed_by uuid,
  confirmed_note text,
  submitted_at timestamptz,
  days_after_expense int,                                      -- at first submission, in the company's own calendar
  late_note text,
  budget_exception_note text,
  budget_exception_by uuid,
  founder_required boolean not null default false,
  founder_by uuid,
  match_note text,                                             -- Finance's recorded answer to a possible duplicate
  cover_user_id uuid,                                          -- purpose review only
  finance_cover_user uuid,                                     -- an explicitly authorised global CEO or CTO, this expense only
  finance_cover_until date,
  finance_cover_by uuid,
  linked_claim_id uuid references reimbursement_claims(id),    -- a new expense raised from a rejected one, which stays as it was
  batch_id uuid references expense_batches(id),
  client_key text,
  created_at timestamptz not null default now()
);
create unique index if not exists uq_expense_items_client_key on public.expense_items (recorded_by, client_key) where client_key is not null;
create index if not exists idx_expense_items_stage on public.expense_items (company_id, stage);
create index if not exists idx_expense_items_employee on public.expense_items (employee_id);
create index if not exists idx_expense_items_project on public.expense_items (project_id);
create unique index if not exists uq_expense_items_linked on public.expense_items (linked_claim_id) where linked_claim_id is not null and stage not in ('rejected', 'withdrawn');

create table if not exists public.expense_allocations (
  claim_id uuid not null references expense_items(claim_id) on delete cascade,
  seq int not null,
  project_id uuid references proj_projects(id),                -- null = company overhead (reporting manager)
  amount numeric(14,3) not null check (amount > 0),            -- in the original currency
  reviewed_by uuid,
  reviewed_at timestamptz,
  reviewed_version int,
  covers text,                                                 -- for a split: what this part is on the receipt, shown to its checker
  allocated_by uuid,
  primary key (claim_id, seq)
);

create table if not exists public.expense_events (
  id bigint generated always as identity primary key,
  claim_id uuid not null references expense_items(claim_id) on delete cascade,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  note text,
  version int not null,
  allocation_seq int
);
create index if not exists idx_expense_events_claim on public.expense_events (claim_id, id);

alter table public.expense_settings enable row level security;
alter table public.expense_batches enable row level security;
alter table public.expense_items enable row level security;
alter table public.expense_allocations enable row level security;
alter table public.expense_events enable row level security;
revoke all on table public.expense_settings, public.expense_batches, public.expense_items, public.expense_allocations, public.expense_events from anon, authenticated, public;
-- Read and written only through the functions below.

-- ------------------------------------------------------------------------------------------------ helpers
create or replace function public._exp_writing() returns boolean language sql stable set search_path = public, pg_temp as $$
  select coalesce(current_setting('expense.writing', true), '') = 'on';
$$;
create or replace function public._exp_open() returns void language sql set search_path = public, pg_temp as $$
  select set_config('expense.writing', 'on', true);
$$;

create or replace function public._exp_require_session() returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Sign in with an active account.' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.expense_person_ok(p_user uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null
     and exists (select 1 from public.profiles p where p.id = p_user and p.is_active and p.account_status <> 'deactivated')
     and not exists (select 1 from public.employees e where e.user_id = p_user and (e.employment_status = 'terminated' or e.deleted_at is not null));
$$;

create or replace function public.expense_is_finance(p_user uuid, p_company uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.expense_person_ok(p_user) and exists (
    select 1 from public.user_roles r where r.user_id = p_user and r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = p_company));
$$;

create or replace function public.expense_project_leads(p_project uuid) returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select u from (
    select pr.pm_user_id as u from public.proj_projects pr where pr.id = p_project
    union
    select m.user_id from public.proj_project_members m where m.project_id = p_project and m.removed_at is null and m.role = 'acting_pm' and m.acting_until >= current_date
  ) x where public.expense_person_ok(u);
$$;

-- May this person put a cost of this date on this job? The job's PM or acting PM, Finance of the job's company, or somebody who was on the team, a
-- booking or the dated site crew on that day. Days are counted on the calendar of the job's company (a booking on its own recorded time zone).
create or replace function public.expense_may_use_job(p_user uuid, p_project uuid, p_on date) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.proj_projects pr join public.companies co on co.id = pr.company_id where pr.id = p_project and pr.status <> 'archived' and (
         pr.pm_user_id = p_user
      or p_user in (select public.expense_project_leads(pr.id))
      or exists (select 1 from public.proj_project_members m where m.project_id = pr.id and m.user_id = p_user
                  and public.leave_local_today(co.country_code, m.added_at) <= p_on
                  and (m.removed_at is null or public.leave_local_today(co.country_code, m.removed_at) >= p_on))
      or exists (select 1 from public.proj_site_bookings b where b.project_id = pr.id and b.user_id = p_user and b.state <> 'cancelled'
                  and p_on between (b.starts_at at time zone b.tz)::date and (b.ends_at at time zone b.tz)::date)
      or exists (select 1 from public.proj_site_crew c join public.proj_plan_items pi on pi.id = c.plan_item_id
                  where c.project_id = pr.id and c.user_id = p_user and pi.status <> 'cancelled'
                  and p_on between coalesce(pi.start_date, (pi.starts_at at time zone pi.tz)::date) and coalesce(pi.end_date, pi.start_date, (pi.ends_at at time zone pi.tz)::date))
      or public.expense_is_finance(p_user, pr.company_id)));
$$;

-- The person cannot confirm for themselves and never will: no sign-in at all, or a completed exit (ended, last day passed) with the linked account
-- closed. A suspended account of somebody still employed, an ended employment whose account is still open, or anything uncertain is NOT this.
create or replace function public.expense_offline_payer(p_employee uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.employees e join public.companies c on c.id = e.company_id
     where e.id = p_employee and e.deleted_at is null and (
          e.user_id is null
       or (e.employment_status = 'terminated' and e.termination_date is not null and e.termination_date <= public.leave_local_today(c.country_code)
           and exists (select 1 from public.profiles p where p.id = e.user_id and p.account_status = 'deactivated'))));
$$;

-- Was this person employed on that day: the current or last employment as corrected, or an earlier period closed by a rehire.
create or replace function public.expense_employed_on(p_employee uuid, p_on date) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.employees e where e.id = p_employee and e.termination_date is not null and p_on between e.hire_date and e.termination_date)
      or exists (select 1 from public.employment_periods p where p.employee_id = p_employee and p_on between p.start_date and p.end_date);
$$;

-- Whether to offer the exact lookup on the entry form: Finance, or somebody leading a job.
create or replace function public.expense_can_enter_for_others() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.expense_person_ok(auth.uid()) and (
       exists (select 1 from public.user_roles r where r.user_id = auth.uid() and r.role = 'finance' and r.revoked_at is null)
    or exists (select 1 from public.proj_projects pr where pr.status <> 'archived' and auth.uid() in (select public.expense_project_leads(pr.id))));
$$;

-- One decision on whether a cost date can stand for this person: why not, or null. It reads the employment records, not the account: an approved exit
-- that is still current counts from its last day even before processing marks the person ended. A cancelled exit, one closed by a rehire and a
-- correction that is only proposed do not. Dates are compared as entered; "today" elsewhere is the company's.
create or replace function public.expense_date_problem(p_employee uuid, p_on date, p_known_only boolean default false) returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e public.employees%rowtype; v_last date;
begin
  select * into e from public.employees where id = p_employee;
  if e.id is null or p_on is null then return null; end if;
  if exists (select 1 from public.employment_periods p where p.employee_id = e.id and p_on between p.start_date and p.end_date) then return null; end if;
  -- p_known_only: for money already in the process, where "no last day recorded" is not evidence that the date was outside employment
  if e.employment_status = 'terminated' and not (p_known_only and e.termination_date is null) then
    if public.expense_employed_on(e.id, p_on) then return null; end if;
    return case when e.termination_date is null then 'This person has left and no last day is recorded. HR records it first.'
                else format('This person has left. Choose a date within their employment (%s to %s).', to_char(e.hire_date, 'DD Mon YYYY'), to_char(e.termination_date, 'DD Mon YYYY')) end;
  end if;
  select max(x.last_day) into v_last from public.employment_exits x
   where x.employee_id = e.id and x.status in ('scheduled', 'effective') and x.cancelled_at is null and x.closed_by_rehire_at is null and x.last_day < p_on;
  if v_last is not null then
    return format('This person''s last day was %s. Choose a date within their employment.', to_char(v_last, 'DD Mon YYYY'));
  end if;
  if p_on < e.hire_date and exists (select 1 from public.employment_periods p where p.employee_id = e.id and p.start_date <= p_on) then
    return 'That date falls between two employments of this person. Choose a date within one of them.';
  end if;
  return null;
end;
$$;

-- Why this cost of this person cannot be put on this job by this signed-in person, or null when it can. One rule for the preview and for saving.
create or replace function public.expense_job_problem(p_actor uuid, p_employee uuid, p_project uuid, p_on date) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e public.employees%rowtype; v_company uuid; v_lead boolean := false;
begin
  select * into e from public.employees where id = p_employee and deleted_at is null;
  if e.id is null then return 'That person was not found.'; end if;
  -- a cost has to be from a day they were employed
  if public.expense_date_problem(e.id, p_on) is not null then return public.expense_date_problem(e.id, p_on); end if;
  if p_project is not null then
    select company_id into v_company from public.proj_projects where id = p_project;
    v_lead := p_actor in (select public.expense_project_leads(p_project));
    if not (public.expense_may_use_job(coalesce(e.user_id, p_actor), p_project, p_on) or v_lead
            or (public.expense_is_finance(p_actor, e.company_id) and v_company = e.company_id)
            or public.expense_is_finance(p_actor, v_company)) then
      return 'That job is not one that can be used for this date. Give its reference instead and Finance will route it.';
    end if;
  end if;
  if e.user_id is distinct from p_actor and not (public.expense_is_finance(p_actor, e.company_id) or v_lead) then
    return 'You cannot enter an expense for that person.';
  end if;
  return null;
end;
$$;

-- Jobs the signed-in person may name for a date: by name, code or PM. Nothing else about a project is returned.
create or replace function public.expense_jobs(p_query text default null, p_on date default null, p_for_employee uuid default null)
returns table (project_id uuid, reference text, name text, company text, pm_name text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_user uuid := auth.uid(); v_on date;
begin
  perform public._exp_require_session();
  if p_for_employee is not null then select e.user_id into v_user from public.employees e where e.id = p_for_employee and e.deleted_at is null; end if;
  v_on := coalesce(p_on, (select public.leave_local_today(e.country_code) from public.employees e where e.user_id = auth.uid() and e.deleted_at is null limit 1), current_date);
  return query
    select pr.id, pr.reference, pr.name, c.legal_name, public.pbx_name(pr.pm_user_id)
      from public.proj_projects pr join public.companies c on c.id = pr.company_id
     where pr.status <> 'archived'
       and (public.expense_may_use_job(auth.uid(), pr.id, v_on)
            or (v_user is not null and public.expense_may_use_job(v_user, pr.id, v_on) and auth.uid() in (select public.expense_project_leads(pr.id))))
       and (p_query is null or length(btrim(p_query)) = 0
            or pr.name ilike '%' || btrim(p_query) || '%' or pr.reference ilike '%' || btrim(p_query) || '%' or public.pbx_name(pr.pm_user_id) ilike '%' || btrim(p_query) || '%')
     order by pr.name, pr.reference limit 200;
end;
$$;

-- People the signed-in person may enter expenses for: Finance, the companies it covers; a PM, the people on their own jobs, or anyone named exactly (a short-notice helper).
-- Somebody who has left is never listed or found by part of a name: only the exact name or employee number finds them, for Finance or a PM of their company.
create or replace function public.expense_colleagues(p_query text default null)
returns table (employee_id uuid, name text, employee_number text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_q text := btrim(coalesce(p_query, ''));
begin
  perform public._exp_require_session();
  return query
    select e.id, e.first_name || ' ' || e.last_name || case when e.employment_status = 'terminated' then ', left ' || to_char(e.termination_date, 'DD Mon YYYY') else '' end, e.employee_number
      from public.employees e
     where e.deleted_at is null and e.user_id is distinct from auth.uid()
       and ((e.employment_status <> 'terminated'
             and (public.expense_is_finance(auth.uid(), e.company_id)
                  or exists (select 1 from public.proj_projects pr where auth.uid() in (select public.expense_project_leads(pr.id)) and e.user_id is not null
                              and public.expense_may_use_job(e.user_id, pr.id, current_date) and pr.company_id = e.company_id)
                  or (exists (select 1 from public.proj_projects pr where auth.uid() in (select public.expense_project_leads(pr.id)) and pr.company_id = e.company_id)
                      and (lower(e.employee_number) = lower(v_q) or lower(e.first_name || ' ' || e.last_name) = lower(v_q))))
             and (v_q = '' or (e.first_name || ' ' || e.last_name) ilike '%' || v_q || '%' or e.employee_number ilike '%' || v_q || '%'))
         or (e.employment_status = 'terminated' and e.termination_date is not null
             and (lower(e.employee_number) = lower(v_q) or lower(e.first_name || ' ' || e.last_name) = lower(v_q))
             and (public.expense_is_finance(auth.uid(), e.company_id)
                  or exists (select 1 from public.proj_projects pr where auth.uid() in (select public.expense_project_leads(pr.id)) and pr.company_id = e.company_id))))
     order by 2 limit 50;
end;
$$;

-- ------------------------------------------------------------------------------------------------ routing, computed when asked
-- Who verifies the purpose of one allocation, right now. needed=false: it goes straight to independent Finance.
create or replace function public.expense_operational(p_claim uuid)
returns table (seq int, needed boolean, user_id uuid, basis text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; a record; v_mgr uuid; v_exec boolean; v_fin boolean;
begin
  select * into i from public.expense_items x where x.claim_id = p_claim;
  if i.claim_id is null then return; end if;
  select * into e from public.employees x where x.id = i.employee_id;
  v_exec := e.user_id is not null and public.is_c_level(e.user_id, e.company_id);
  v_fin := e.user_id is not null and public.expense_is_finance(e.user_id, e.company_id);
  v_mgr := public.resolve_approver('direct_manager', e.id);
  if v_mgr is not distinct from e.user_id or not public.expense_person_ok(v_mgr) then v_mgr := null; end if;
  for a in select * from public.expense_allocations x where x.claim_id = p_claim order by x.seq loop
    seq := a.seq;
    if v_exec then needed := false; user_id := null; basis := 'executive'; return next;
    elsif v_fin or a.project_id is null then
      needed := true; user_id := v_mgr; basis := 'reporting manager'; return next;
    elsif e.user_id is not null and e.user_id in (select public.expense_project_leads(a.project_id)) then
      needed := false; user_id := null; basis := 'own project'; return next;
    else
      needed := true; basis := 'project manager';
      if exists (select 1 from public.expense_project_leads(a.project_id)) then
        for user_id in select public.expense_project_leads(a.project_id) loop return next; end loop;
      else user_id := null; return next; end if;
    end if;
    if needed and i.cover_user_id is not null and public.expense_person_ok(i.cover_user_id) and i.cover_user_id is distinct from e.user_id then
      user_id := i.cover_user_id; basis := 'named cover'; return next;
    end if;
  end loop;
end;
$$;

-- Finance for one expense: the company's Finance role, or the global CEO or CTO explicitly authorised for this expense until a date. A title alone
-- gives nothing, and the authorisation ends by itself (date passed, role ended, account off) or when it is withdrawn.
create or replace function public.expense_finance_acts(p_user uuid, p_claim uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.expense_items i join public.companies co on co.id = i.company_id
     where i.claim_id = p_claim and (
          public.expense_is_finance(p_user, i.company_id)
       or (i.finance_cover_user = p_user and public.expense_person_ok(p_user) and i.finance_cover_until >= public.leave_local_today(co.country_code)
           and exists (select 1 from public.user_roles r where r.user_id = p_user and r.role in ('ceo', 'cto') and r.company_id is null and r.country_code is null and r.revoked_at is null))));
$$;

-- Everyone who has had a hand in this expense: the claimant, the payer, whoever entered it, anyone who checked its purpose, chose its job, divided or
-- converted it, or gave it an exception. Read from the permanent history, so a later role change or a new version does not erase it. None of them
-- gives the final clearance or an independent exception.
create or replace function public.expense_participants(p_claim uuid) returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select u from (
    select e.user_id as u from public.expense_items i join public.employees e on e.id = i.employee_id where i.claim_id = p_claim
    union select e.user_id from public.expense_items i join public.employees e on e.id = i.incurred_by where i.claim_id = p_claim
    union select i.recorded_by from public.expense_items i where i.claim_id = p_claim
    union select a.reviewed_by from public.expense_allocations a where a.claim_id = p_claim
    union select v.actor from public.expense_events v where v.claim_id = p_claim
      and v.action in ('purpose verified', 'payer confirmation recorded offline', 'job identified', 'split', 'converted', 'project amount recorded', 'exception authorised')
  ) x where u is not null;
$$;

-- Who may clear it financially: somebody acting as Finance for it who has had no hand in it.
create or replace function public.expense_clearers(p_claim uuid) returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select u from (
    select r.user_id as u from public.expense_items i join public.user_roles r on r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id)
     where i.claim_id = p_claim
    union select i.finance_cover_user from public.expense_items i where i.claim_id = p_claim
  ) x where u is not null and public.expense_finance_acts(u, p_claim) and u not in (select public.expense_participants(p_claim));
$$;

-- This account will not act again as things stand: deactivated, or the employment has ended with its last day passed. A sign-in problem is not this.
create or replace function public.expense_user_gone(p_user uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles p where p.id = p_user and p.account_status = 'deactivated')
      or exists (select 1 from public.employees e join public.companies c on c.id = e.company_id where e.user_id = p_user
                  and (e.deleted_at is not null or (e.employment_status = 'terminated' and e.termination_date is not null and e.termination_date <= public.leave_local_today(c.country_code))));
$$;

-- Nobody can carry this delegated expense forward or correct it: it waits for a confirmation, its date is outside the person's employment on the
-- recorded facts (nothing proposed or missing counts), neither the payer nor whoever entered it can act, and nothing has been paid or owed on it.
-- (plpgsql: the payments table is created by the next file.)
create or replace function public.expense_stranded(p_claim uuid) returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return exists (
    select 1 from public.expense_items i join public.employees e on e.id = i.employee_id join public.reimbursement_claims c on c.id = i.claim_id
     where i.claim_id = p_claim and i.stage = 'waiting_confirmation' and c.status = 'submitted'
       and i.paid_by = 'employee' and i.recorded_by is distinct from e.user_id
       and public.expense_offline_payer(e.id) and public.expense_user_gone(i.recorded_by)
       and public.expense_date_problem(e.id, i.expense_date, true) is not null
       and not exists (select 1 from public.employment_exit_corrections x where x.employee_id = e.id and x.status = 'pending')
       and not exists (select 1 from public.expense_payments p where p.claim_id = p_claim and p.reversed_at is null)
       and not exists (select 1 from public.payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = p_claim));
end;
$$;

-- Who may resolve such an expense: active Finance of its company who has had no hand in it. A title, Finance cover or another company gives nothing.
create or replace function public.expense_resolvers(p_claim uuid) returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select distinct r.user_id from public.expense_items i join public.user_roles r on r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id)
   where i.claim_id = p_claim and public.expense_is_finance(r.user_id, i.company_id) and r.user_id not in (select public.expense_participants(p_claim));
$$;

-- Who acts on a confirmation that the payer cannot give: whoever entered it while they can still act, otherwise Finance of the company; where nobody
-- can carry it forward at all, those who may resolve it. The queue, the next-person names and the reminders all read this.
create or replace function public.expense_confirmers(p_claim uuid) returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select i.recorded_by from public.expense_items i where i.claim_id = p_claim and public.expense_offline_payer(i.employee_id) and public.expense_person_ok(i.recorded_by)
  union
  select r.user_id from public.expense_items i join public.user_roles r on r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id)
   where i.claim_id = p_claim and public.expense_offline_payer(i.employee_id) and not public.expense_person_ok(i.recorded_by) and public.expense_person_ok(r.user_id)
     and not public.expense_stranded(p_claim)
  union
  select u from public.expense_resolvers(p_claim) u where public.expense_stranded(p_claim);
$$;

-- Who may give the independent exception: an authorised approver of the company who has had no hand in this expense.
create or replace function public.expense_founder_deciders(p_claim uuid) returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select u from public.expense_items i, lateral public.pbx_route_approvers(i.company_id, 'executive', array(select public.expense_participants(p_claim))) u
   where i.claim_id = p_claim and public.expense_person_ok(u);
$$;

-- A change of facts that other people's open screens must not act on. The payer's confirmation and the purpose checks that still describe the
-- current facts are carried to the new version.
create or replace function public._exp_bump(p_claim uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v int;
begin
  select version into v from public.expense_items where claim_id = p_claim;
  update public.expense_items set version = v + 1, confirmed_version = case when confirmed_version = v then v + 1 else confirmed_version end where claim_id = p_claim;
  update public.expense_allocations set reviewed_version = v + 1 where claim_id = p_claim and reviewed_version = v;
end;
$$;

create or replace function public._exp_log(p_claim uuid, p_action text, p_note text default null, p_seq int default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.expense_events (claim_id, actor, action, note, version, allocation_seq)
  select i.claim_id, auth.uid(), p_action, left(p_note, 500), i.version, p_seq from public.expense_items i where i.claim_id = p_claim;
$$;

create or replace function public._exp_notify(p_users uuid[], p_claim uuid, p_text text) returns void
language sql security definer set search_path = public, pg_temp as $$
  select public._lc_notify(p_users, 'expense', jsonb_build_object('key', p_claim || ':' || p_text, 'claim_id', p_claim, 'text', p_text));
$$;

-- Moves an item to whatever it is waiting for next, from the facts that are true now, and tells the people who can act.
create or replace function public._exp_advance(p_claim uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_stage text; v_who uuid[]; v_text text;
begin
  select * into i from public.expense_items x where x.claim_id = p_claim;
  select * into e from public.employees x where x.id = i.employee_id;
  if i.kind = 'project' and i.project_id is null and not exists (select 1 from public.expense_allocations a where a.claim_id = p_claim and a.project_id is not null) then
    v_stage := 'held_job';
    select array_agg(distinct r.user_id) into v_who from public.user_roles r where r.role = 'finance' and r.revoked_at is null and (r.company_id is null or r.company_id = i.company_id);
    if i.finance_cover_user is not null and public.expense_finance_acts(i.finance_cover_user, p_claim) then v_who := v_who || i.finance_cover_user; end if;
    v_text := 'An expense names a job that needs to be identified.';
  elsif i.recorded_by is distinct from e.user_id and i.paid_by = 'employee' and i.confirmed_version is distinct from i.version then
    v_stage := 'waiting_confirmation';
    if public.expense_offline_payer(e.id) then
      v_who := array(select public.expense_confirmers(p_claim)); v_text := 'Record how the person who paid confirmed an expense: they cannot sign in.';
    else
      v_who := array[e.user_id]; v_text := 'An expense was entered for you. Check it and confirm.';
    end if;
  elsif exists (select 1 from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
                 where o.needed and a.reviewed_version is distinct from i.version) then
    v_stage := 'waiting_review';
    select array_agg(distinct o.user_id) into v_who from public.expense_operational(p_claim) o join public.expense_allocations a on a.claim_id = p_claim and a.seq = o.seq
     where o.needed and a.reviewed_version is distinct from i.version and o.user_id is not null;
    v_text := 'An expense is waiting for your review.';
  else
    v_stage := 'waiting_finance';
    select array_agg(u) into v_who from public.expense_clearers(p_claim) u;
    v_text := 'An expense is waiting for Finance.';
  end if;
  perform public._exp_open();
  update public.expense_items set stage = v_stage, stage_since = case when stage is distinct from v_stage then now() else stage_since end where claim_id = p_claim;
  update public.reimbursement_claims set status = 'submitted' where id = p_claim and status = 'draft';
  perform public._exp_notify(v_who, p_claim, v_text);
  return v_stage;
end;
$$;

-- ------------------------------------------------------------------------------------------------ entry
-- Creates or changes one expense (draft, or one that was returned). Retry-safe on p.client_key; a change needs the version the person was looking at.
-- Is what a screen is sending exactly what is stored? A retry may only be treated as the same attempt on this evidence, never on a version it has just
-- been told. A first attempt (no claim id) must match the receipt too; an edit that sends no file keeps the stored one.
create or replace function public._exp_same(i public.expense_items, p jsonb) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select (i.orig_amount, i.orig_currency, i.expense_date, i.paid_by, i.kind, i.purpose, i.category, i.missing_receipt_reason)
         is not distinct from
         (nullif(p ->> 'amount', '')::numeric(14,3),
          coalesce(upper(nullif(btrim(coalesce(p ->> 'currency', '')), '')), (select c.default_currency from public.companies c where c.id = i.company_id))::text,
          nullif(p ->> 'expense_date', '')::date, coalesce(nullif(p ->> 'paid_by', ''), 'employee'), p ->> 'kind',
          nullif(btrim(coalesce(p ->> 'purpose', '')), ''), coalesce(nullif(btrim(coalesce(p ->> 'category', '')), ''), 'other'),
          nullif(btrim(coalesce(p ->> 'missing_receipt_reason', '')), ''))
     and (p ->> 'kind' = 'internal' or (i.project_id is not distinct from nullif(p ->> 'project_id', '')::uuid
          and i.job_reference is not distinct from case when nullif(p ->> 'project_id', '') is null then nullif(btrim(coalesce(p ->> 'job_reference', '')), '') end))
     and (i.original_required or not coalesce((p ->> 'original_required')::boolean, false))
     and (i.employee_id = coalesce(nullif(p ->> 'employee_id', '')::uuid, (select e.id from public.employees e where e.user_id = auth.uid() and e.deleted_at is null limit 1))
          or nullif(p ->> 'claim_id', '') is not null)
     and ((nullif(p ->> 'receipt_path', '') is null and nullif(p ->> 'claim_id', '') is not null)
          or nullif(p ->> 'receipt_path', '') is not distinct from (select l.receipt_file_path from public.reimbursement_claim_lines l where l.claim_id = i.claim_id order by l.line_no limit 1))
$$;

-- What a retry is told about the expense its attempt already made.
create or replace function public._exp_replay(i public.expense_items, p jsonb) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('claim_id', i.claim_id, 'version', i.version, 'stage', i.stage, 'replayed', true, 'same', public._exp_same(i, p),
    'saved', jsonb_build_object('amount', i.orig_amount, 'currency', i.orig_currency, 'expense_date', i.expense_date, 'purpose', i.purpose))
$$;

create or replace function public.expense_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_claim uuid := nullif(p ->> 'claim_id', '')::uuid;
  v_key text := nullif(btrim(coalesce(p ->> 'client_key', '')), '');
  v_self public.employees%rowtype;
  e public.employees%rowtype;
  i public.expense_items%rowtype;
  l public.reimbursement_claim_lines%rowtype;
  v_kind text := p ->> 'kind';
  v_project uuid := nullif(p ->> 'project_id', '')::uuid;
  v_job text := nullif(btrim(coalesce(p ->> 'job_reference', '')), '');
  v_date date := nullif(p ->> 'expense_date', '')::date;
  v_amount numeric := nullif(p ->> 'amount', '')::numeric;
  v_currency text := upper(nullif(btrim(coalesce(p ->> 'currency', '')), ''));
  v_category text := coalesce(nullif(btrim(coalesce(p ->> 'category', '')), ''), 'other');
  v_purpose text := nullif(btrim(coalesce(p ->> 'purpose', '')), '');
  v_paid text := coalesce(nullif(p ->> 'paid_by', ''), 'employee');
  v_missing text := nullif(btrim(coalesce(p ->> 'missing_receipt_reason', '')), '');
  v_path text := nullif(p ->> 'receipt_path', '');
  v_sha text := nullif(p ->> 'receipt_sha256', '');
  v_payable text;
  v_changed boolean;
  v_replaced boolean;
  v_linked uuid := nullif(p ->> 'linked_claim_id', '')::uuid;
  v_problem text;
begin
  perform public._exp_require_session();
  select * into v_self from public.employees where user_id = v_uid and deleted_at is null limit 1;
  if v_claim is null and v_key is not null then
    select * into i from public.expense_items where recorded_by = v_uid and client_key = v_key;
    if i.claim_id is not null then return public._exp_replay(i, p); end if;
  end if;

  if v_claim is not null then
    select * into i from public.expense_items where claim_id = v_claim for update;
    if i.claim_id is null then raise exception 'That expense was not found.' using errcode = 'P0002'; end if;
    select * into e from public.employees where id = i.employee_id;
    if not (v_uid = i.recorded_by or v_uid = e.user_id) then raise exception 'That expense was not found.' using errcode = 'P0002'; end if;
    if i.stage not in ('draft', 'returned') then
      -- the same screen sent again after its answer was lost: nothing to write, and it is told where the expense now stands
      if i.stage in ('waiting_confirmation', 'held_job', 'waiting_review', 'waiting_finance', 'waiting_founder', 'cleared')
         and nullif(p ->> 'version', '')::int is not distinct from i.version and public._exp_same(i, p) then
        return public._exp_replay(i, p);
      end if;
      raise exception 'This expense is being reviewed, so it cannot be changed. Withdraw it first.' using errcode = '23514';
    end if;
    if nullif(p ->> 'version', '')::int is distinct from i.version then
      raise exception '%', case when i.stage = 'returned' then 'This expense was returned after you opened it. Open it to read why before sending it again. Nothing was saved.'
                                else 'This expense changed since you opened it. Open the current version and try again. Nothing was saved.' end using errcode = 'P0001';
    end if;
  else
    select * into e from public.employees where id = coalesce(nullif(p ->> 'employee_id', '')::uuid, v_self.id) and deleted_at is null;
    if e.id is null then raise exception 'No employee record is linked to this expense.' using errcode = '23514'; end if;
  end if;

  if v_kind not in ('project', 'internal') then raise exception 'Choose Project or Internal company.' using errcode = '22023'; end if;
  if v_date is null or v_date > public.leave_local_today(e.country_code) then raise exception 'Enter the date the cost was incurred; it cannot be in the future.' using errcode = '22023'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Amount must be greater than zero.' using errcode = '22023'; end if;
  select default_currency into v_payable from public.companies where id = e.company_id;
  v_currency := coalesce(v_currency, v_payable);
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'Use a 3-letter currency code.' using errcode = '22023'; end if;
  if v_amount <> round(v_amount, public.pbx_currency_decimals(v_currency)) then raise exception '% amounts have at most % decimal places.', v_currency, public.pbx_currency_decimals(v_currency) using errcode = '22023'; end if;
  if v_paid not in ('employee', 'company_card', 'company_bill', 'advance') then raise exception 'Choose who paid.' using errcode = '22023'; end if;
  if v_kind = 'internal' then v_project := null; v_job := null; end if;
  if v_kind = 'project' and v_project is null and v_job is null then raise exception 'Choose the job, or give its reference if it is not listed.' using errcode = '22023'; end if;
  if v_project is not null then v_job := null; end if;
  -- the job must be usable for this claimant on the date of the cost; entering for someone else needs the job's PM or Finance of their company
  if v_claim is null or v_project is distinct from i.project_id or v_date is distinct from i.expense_date then
    v_problem := public.expense_job_problem(case when v_claim is null then v_uid else i.recorded_by end, e.id, v_project, v_date);
    if v_problem is not null then raise exception '%', v_problem using errcode = '42501'; end if;
  end if;
  if v_claim is null and v_linked is not null
     and not exists (select 1 from public.expense_items o where o.claim_id = v_linked and o.stage = 'rejected' and o.employee_id = e.id and (o.recorded_by = v_uid or e.user_id = v_uid)) then
    raise exception 'New evidence starts a new expense only from your own rejected one.' using errcode = '23514';
  end if;
  if v_path is not null then
    -- only a file this person uploaded into their own private folder can be attached
    if v_path not like '%/' || coalesce(v_self.id::text, '-') || '/receipts/%' and v_path is distinct from (select receipt_file_path from public.reimbursement_claim_lines where claim_id = v_claim limit 1) then
      raise exception 'That receipt is not one you uploaded.' using errcode = '42501';
    end if;
    if exists (select 1 from public.reimbursement_claim_lines x where x.receipt_file_path = v_path and x.claim_id is distinct from v_claim) and v_claim is null and coalesce(p ->> 'shared_receipt', '') <> 'true' then
      raise exception 'That receipt is already on another expense.' using errcode = '23505';
    end if;
  end if;

  perform public._exp_open();
  if v_claim is null then
    insert into public.reimbursement_claims (employee_id, currency, claim_date) values (e.id, v_currency, public.leave_local_today(e.country_code)) returning id into v_claim;
    insert into public.reimbursement_claim_lines (claim_id, line_no, expense_date, category, amount, description, receipt_file_path)
    values (v_claim, 1, v_date, v_category, v_amount, v_purpose, v_path);
    insert into public.expense_items (claim_id, company_id, employee_id, kind, project_id, job_reference, recorded_by, incurred_by, paid_by, expense_date, category, purpose,
        orig_amount, orig_currency, missing_receipt_reason, receipt_sha256, original_required, batch_id, client_key, linked_claim_id)
    values (v_claim, e.company_id, e.id, v_kind, v_project, v_job, v_uid, coalesce(nullif(p ->> 'incurred_by', '')::uuid, e.id), v_paid, v_date, v_category, v_purpose,
        v_amount, v_currency, v_missing, v_sha, coalesce((p ->> 'original_required')::boolean, false), nullif(p ->> 'batch_id', '')::uuid, v_key, v_linked);
    insert into public.expense_allocations (claim_id, seq, project_id, amount) values (v_claim, 1, v_project, v_amount);
    perform public._exp_log(v_claim, 'created', null);
    if v_linked is not null then
      perform public._exp_log(v_claim, 'new evidence for a rejected expense', 'The rejected expense and its reason are kept: ' || v_linked);
      perform public._exp_log(v_linked, 'sent again with new evidence', 'New expense: ' || v_claim);
    end if;
  else
    select * into l from public.reimbursement_claim_lines where claim_id = v_claim order by line_no limit 1;
    v_path := coalesce(v_path, l.receipt_file_path);
    v_changed := (i.orig_amount, i.orig_currency, i.expense_date, i.paid_by, i.kind, i.project_id, i.job_reference, i.purpose, i.category)
                 is distinct from (v_amount, v_currency, v_date, v_paid, v_kind, v_project, v_job, v_purpose, v_category);
    -- A material change invalidates the earlier confirmation and review. Adding the missing receipt keeps them; replacing a receipt they saw does not.
    -- Either way the version moves, so a screen opened before cannot decide on what it did not show.
    v_replaced := v_path is distinct from l.receipt_file_path and l.receipt_file_path is not null;
    if v_changed then
      perform public._exp_log(v_claim, 'changed', format('was %s %s dated %s, %s, %s', i.orig_currency, i.orig_amount, i.expense_date, i.paid_by, coalesce(i.purpose, '')));
      update public.reimbursement_claims set currency = v_currency where id = v_claim;
      update public.reimbursement_claim_lines set expense_date = v_date, category = v_category, amount = v_amount, description = v_purpose where id = l.id;
      update public.expense_items set version = version + 1, kind = v_kind, project_id = v_project, job_reference = v_job, paid_by = v_paid, expense_date = v_date, category = v_category,
          purpose = v_purpose, orig_amount = v_amount, orig_currency = v_currency, fx_rate = null, fx_source = null, fx_date = null, founder_required = false, founder_by = null,
          budget_exception_by = null, budget_exception_note = null, late_note = null, duplicate_reason = null, receipt_exception_by = null, receipt_exception_note = null,
          original_received_by = null, original_received_at = null, match_note = null
       where claim_id = v_claim;
      delete from public.expense_allocations where claim_id = v_claim;
      insert into public.expense_allocations (claim_id, seq, project_id, amount) values (v_claim, 1, v_project, v_amount);
    end if;
    if v_path is distinct from l.receipt_file_path then
      if not v_changed then
        if v_replaced then
          update public.expense_items set version = version + 1 where claim_id = v_claim;
        else
          perform public._exp_bump(v_claim);
        end if;
      end if;
      update public.reimbursement_claim_lines set receipt_file_path = v_path where id = l.id;
      update public.expense_items set receipt_sha256 = v_sha, receipt_exception_by = null, receipt_exception_note = null,
          original_received_by = case when v_replaced then null else original_received_by end, original_received_at = case when v_replaced then null else original_received_at end
       where claim_id = v_claim;
      perform public._exp_log(v_claim, case when v_replaced then 'receipt replaced' else 'receipt added' end, null);
    end if;
    update public.expense_items set original_required = original_required or coalesce((p ->> 'original_required')::boolean, false) where claim_id = v_claim;
    update public.expense_items set missing_receipt_reason = v_missing where claim_id = v_claim;
  end if;
  return (select jsonb_build_object('claim_id', claim_id, 'version', version, 'stage', stage, 'replayed', false) from public.expense_items where claim_id = v_claim);
end;
$$;

create or replace function public.expense_possible_duplicates(p_claim uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct c.id
    from public.expense_items i
    join public.reimbursement_claims c on c.employee_id = i.employee_id and c.id <> i.claim_id and c.deleted_at is null and c.status not in ('cancelled', 'rejected')
    left join public.expense_items o on o.claim_id = c.id
    join public.reimbursement_claim_lines l on l.claim_id = c.id
   where i.claim_id = p_claim
     and ((coalesce(o.orig_amount, l.amount) = i.orig_amount and coalesce(o.orig_currency, c.currency) = i.orig_currency and l.expense_date = i.expense_date)
          or (i.receipt_sha256 is not null and o.receipt_sha256 = i.receipt_sha256));
$$;

create or replace function public.expense_submit(p_claim uuid, p_version int, p_duplicate_reason text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype; v_stage text; v_dups int;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  select * into e from public.employees where id = i.employee_id;
  if i.claim_id is null or not (auth.uid() = i.recorded_by or auth.uid() = e.user_id) then raise exception 'That expense was not found.' using errcode = 'P0002'; end if;
  if i.stage not in ('draft', 'returned') then return jsonb_build_object('stage', i.stage, 'replayed', true); end if;
  if p_version is distinct from i.version then raise exception 'This expense changed since you opened it. Check the current details and try again.' using errcode = 'P0001'; end if;
  if public.expense_date_problem(e.id, i.expense_date) is not null then
    raise exception '% Nothing was sent.', public.expense_date_problem(e.id, i.expense_date) using errcode = '23514', hint = 'expense_outside_employment';
  end if;
  if not exists (select 1 from public.reimbursement_claim_lines where claim_id = p_claim and receipt_file_path is not null) and coalesce(length(i.missing_receipt_reason), 0) < 3 then
    raise exception 'Add the receipt, or say why there is none.' using errcode = '23514';
  end if;
  select count(*) into v_dups from public.expense_possible_duplicates(p_claim);
  if v_dups > 0 and i.duplicate_reason is null and coalesce(length(btrim(p_duplicate_reason)), 0) < 3 then
    raise exception 'This looks like an expense already entered. If it is a separate purchase, say why.' using errcode = '23505';
  end if;
  perform public._exp_open();
  update public.expense_items set
      duplicate_reason = coalesce(nullif(btrim(coalesce(p_duplicate_reason, '')), ''), duplicate_reason),
      submitted_at = coalesce(submitted_at, now()),
      -- counted from the FIRST submission, against the expense date as it now stands: correcting the date corrects the lateness
      days_after_expense = public.leave_local_today((select c.country_code from public.companies c where c.id = i.company_id), coalesce(submitted_at, now())) - i.expense_date
   where claim_id = p_claim;
  update public.reimbursement_claims set submitted_at = coalesce(submitted_at, now()) where id = p_claim;
  -- A PM who enters for colleagues on their own job has thereby verified the purpose.
  if auth.uid() is distinct from e.user_id then
    update public.expense_allocations a set reviewed_by = auth.uid(), reviewed_at = now(), reviewed_version = i.version
     where a.claim_id = p_claim and a.project_id is not null and auth.uid() in (select public.expense_project_leads(a.project_id))
       and exists (select 1 from public.expense_operational(p_claim) o where o.seq = a.seq and o.user_id = auth.uid());
  end if;
  perform public._exp_log(p_claim, 'submitted', p_duplicate_reason);
  v_stage := public._exp_advance(p_claim);
  return jsonb_build_object('stage', v_stage, 'replayed', false);
end;
$$;

-- A date that stopped being valid after sending (a last day recorded or corrected) stops the next step forward, whichever call makes it. Return, reject,
-- withdraw and Finance reopening stay open, so the draft, receipt, reason and history are kept and somebody can put it right.
create or replace function public.expense_date_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v text;
begin
  if new.stage is not distinct from old.stage or new.stage not in ('waiting_confirmation', 'held_job', 'waiting_review', 'waiting_finance', 'waiting_founder', 'cleared')
     or (old.stage = 'cleared' and new.stage = 'waiting_finance') then
    return new;
  end if;
  v := public.expense_date_problem(new.employee_id, new.expense_date, true);
  if v is null then return new; end if;
  raise exception '% Nothing was changed. Return or withdraw it so that the date can be corrected.', v using errcode = '23514', hint = 'expense_outside_employment';
end;
$$;
drop trigger if exists expense_date_guard on public.expense_items;
create trigger expense_date_guard before update of stage on public.expense_items for each row execute function public.expense_date_guard();

create or replace function public.expense_withdraw(p_claim uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.expense_items%rowtype; e public.employees%rowtype;
begin
  perform public._exp_require_session();
  select * into i from public.expense_items where claim_id = p_claim for update;
  select * into e from public.employees where id = i.employee_id;
  if i.claim_id is null or not (auth.uid() = i.recorded_by or auth.uid() = e.user_id) then raise exception 'That expense was not found.' using errcode = 'P0002'; end if;
  if i.stage = 'withdrawn' then return 'withdrawn'; end if;
  if i.stage in ('cleared', 'rejected') then raise exception 'This expense can no longer be withdrawn (it is %).', i.stage using errcode = '23514'; end if;
  perform public._exp_open();
  update public.reimbursement_claims set status = 'cancelled' where id = p_claim and status <> 'cancelled';
  update public.expense_items set stage = 'withdrawn', stage_since = now() where claim_id = p_claim;
  perform public._exp_log(p_claim, 'withdrawn', null);
  return 'withdrawn';
end;
$$;

-- ------------------------------------------------------------------------------------------------ guards on the existing tables
create or replace function public.request_status_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_type approvable_entity := tg_argv[0]::approvable_entity;
  v_noun text := case tg_argv[0] when 'reimbursement_claim' then 'claim' else 'timesheet' end;
  v_expense boolean := false;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;
  if v_type = 'reimbursement_claim' then
    v_expense := exists (select 1 from public.expense_items i where i.claim_id = new.id);
  end if;

  -- A classified expense moves only through the expense functions (and through its own cancellation).
  if v_expense and auth.uid() is not null and not public._exp_writing() and new.status <> 'cancelled' then
    raise exception 'This expense is reviewed line by line. Open it to continue.' using errcode = '23514';
  end if;

  -- A signed-in caller (a person's own write, or decide_leave_approval() running for them) may only make these moves.
  -- A trusted context with no user session (migrations, maintenance by the owner) is not second-guessed here; the closure below still runs.
  if auth.uid() is not null and not (v_expense and public._exp_writing()) then
    if old.status = 'draft' and new.status = 'submitted' then
      null;
    elsif old.status = 'submitted' and new.status in ('pending_approval', 'approved', 'rejected', 'cancelled') then
      null;
    elsif old.status = 'pending_approval' and new.status in ('approved', 'rejected', 'cancelled') then
      null;
    elsif new.status = 'cancelled' then
      raise exception 'This % can no longer be cancelled (status: %).', v_noun, old.status using errcode = '23514';
    elsif new.status = 'submitted' then
      raise exception 'This % is no longer a draft (status: %), so it cannot be submitted again.', v_noun, old.status using errcode = '23514';
    else
      raise exception 'This % is % and cannot be changed to %.', v_noun, old.status, new.status using errcode = '23514';
    end if;
  end if;

  if old.status = 'draft' and new.status = 'submitted' and v_type = 'reimbursement_claim' then
    if not exists (select 1 from reimbursement_claim_lines l where l.claim_id = new.id and l.amount > 0) then
      raise exception 'Add an expense before submitting.' using errcode = '23514';
    end if;
    -- A new claim from an old screen is not sent on the old route without being classified.
    if not v_expense and auth.uid() is not null and (select s.classification_required from public.expense_settings s) then
      raise exception 'This claim needs to say which job or company it is for. Reload the page and add it under Add expense; nothing was sent.' using errcode = '23514';
    end if;
  end if;

  if new.status = 'cancelled' then
    begin
      perform 1 from approvals a
      where a.entity_type = v_type and a.entity_id = new.id and a.decision = 'pending'
      for update nowait;
    exception when lock_not_available then
      raise exception 'This % is being decided right now. Refresh the page and try again.', v_noun using errcode = '55P03';
    end;
    update approvals a
    set decision = 'cancelled', decided_at = now(), comments = coalesce(a.comments, 'Cancelled by requester')
    where a.entity_type = v_type and a.entity_id = new.id and a.decision = 'pending';
    if v_expense and not public._exp_writing() then
      update public.expense_items set stage = 'withdrawn', stage_since = now() where claim_id = new.id;
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.claim_line_claim_lock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim_id uuid := case when tg_op = 'DELETE' then old.claim_id else new.claim_id end;
  v_status request_status;
begin
  select c.status into v_status from reimbursement_claims c where c.id = v_claim_id for update;
  -- Not found: the claim itself is being deleted in this transaction (its lines go with it). Nothing to protect.
  if not found or auth.uid() is null or public._exp_writing() then
    return coalesce(new, old);
  end if;
  if exists (select 1 from public.expense_items i where i.claim_id = v_claim_id) then
    raise exception 'This expense is changed from its own page, so its checks stay with it.' using errcode = '23514';
  end if;
  if v_status <> 'draft' then
    raise exception 'Expenses can only be changed while the claim is a draft (status: %).', v_status using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;

-- A submitted expense is history: it is not deleted. An expense never gets a step on the old approval route.
create or replace function public.expense_claim_delete_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and exists (select 1 from public.expense_items i where i.claim_id = old.id and i.submitted_at is not null) then
    raise exception 'This expense has been sent for review, so it is kept. Withdraw it instead.' using errcode = '23514';
  end if;
  return old;
end;
$$;
drop trigger if exists expense_claim_delete_guard on public.reimbursement_claims;
create trigger expense_claim_delete_guard before delete on public.reimbursement_claims for each row execute function public.expense_claim_delete_guard();

create or replace function public.expense_no_legacy_step() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.entity_type = 'reimbursement_claim' and exists (select 1 from public.expense_items i where i.claim_id = new.entity_id) then
    raise exception 'This expense is reviewed line by line, not on the older claim route.' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists expense_no_legacy_step on public.approvals;
create trigger expense_no_legacy_step before insert on public.approvals for each row execute function public.expense_no_legacy_step();

revoke all on function public._exp_writing(), public._exp_open(), public._exp_require_session(), public._exp_log(uuid, text, text, int), public._exp_notify(uuid[], uuid, text), public._exp_advance(uuid) from public, anon, authenticated;
revoke all on function public.expense_person_ok(uuid), public.expense_is_finance(uuid, uuid), public.expense_project_leads(uuid), public.expense_may_use_job(uuid, uuid, date),
  public.expense_operational(uuid), public.expense_clearers(uuid), public.expense_possible_duplicates(uuid),
  public.expense_job_problem(uuid, uuid, uuid, date), public.expense_finance_acts(uuid, uuid), public.expense_participants(uuid), public.expense_founder_deciders(uuid), public._exp_bump(uuid),
  public.expense_offline_payer(uuid), public.expense_employed_on(uuid, date), public._exp_same(public.expense_items, jsonb), public._exp_replay(public.expense_items, jsonb), public.expense_date_problem(uuid, date, boolean), public.expense_date_guard(), public.expense_confirmers(uuid), public.expense_user_gone(uuid), public.expense_stranded(uuid), public.expense_resolvers(uuid) from public, anon, authenticated;
revoke all on function public.expense_claim_delete_guard(), public.expense_no_legacy_step() from public, anon, authenticated;
revoke all on function public.expense_jobs(text, date, uuid), public.expense_colleagues(text), public.expense_save(jsonb), public.expense_submit(uuid, int, text), public.expense_withdraw(uuid), public.expense_can_enter_for_others() from public, anon;
grant execute on function public.expense_jobs(text, date, uuid), public.expense_colleagues(text), public.expense_save(jsonb), public.expense_submit(uuid, int, text), public.expense_withdraw(uuid), public.expense_can_enter_for_others() to authenticated;
