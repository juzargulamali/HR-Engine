-- Row 128. Q1: an HR employee proposes the finish time of their own open shift and their reporting manager approves it.
-- Q2: a verified, applied finish time that earns no Recovery Leave closes its own review. Q3: one Verify & Approve action; a sole HR
-- applicant's Recovery credit goes to their reporting manager. Also: nobody verifies their own window.
-- Additive. No data is rewritten. No new role: eligibility is worked out from the current manager, HR Admin role and CEO/CTO role.

create table if not exists public.hr_self_clock_proposals (
  id                 uuid primary key default gen_random_uuid(),
  session_id         uuid not null references public.attendance_sessions(id),
  employee_id        uuid not null references public.employees(id),
  company_id         uuid not null references public.companies(id),
  revision           int not null default 1,
  clock_in_at        timestamptz not null,
  proposed_out_at    timestamptz not null,
  reason             text not null check (char_length(btrim(reason)) between 3 and 500),
  status             text not null default 'waiting_approval' check (status in ('waiting_approval', 'approved_held', 'applied', 'rejected', 'withdrawn', 'superseded')),
  hold_reason        text,
  prepared_at        timestamptz not null default now(),
  decided_by         uuid references auth.users(id),
  decided_at         timestamptz,
  decision_note      text,
  applied_at         timestamptz,
  applied_by         uuid references auth.users(id)
);
create unique index if not exists uq_self_clock_open on public.hr_self_clock_proposals (session_id) where status in ('waiting_approval', 'approved_held');
create index if not exists idx_self_clock_employee on public.hr_self_clock_proposals (employee_id, prepared_at desc);
alter table public.hr_self_clock_proposals enable row level security;
revoke all on table public.hr_self_clock_proposals from public, anon, authenticated;

-- Who may check this employee's own time: their reporting manager while that person can act; otherwise a CEO or CTO for all companies.
-- Never the employee. No HR access is given by being named here.
create or replace function public._hr_own_time_approvers(p_employee uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  with e as (select * from public.employees where id = p_employee),
  manager as (
    select m.user_id from public.employees m, e
     where m.id = e.manager_id and m.deleted_at is null and m.employment_status = 'active' and m.user_id is distinct from e.user_id and public._hr_gap_can_act(m.user_id)
  )
  select user_id from manager
  union
  select distinct ur.user_id from public.user_roles ur, e
   where not exists (select 1 from manager) and ur.role in ('ceo', 'cto') and public._lc_founder(ur.user_id) and ur.user_id is distinct from e.user_id
$$;
revoke all on function public._hr_own_time_approvers(uuid) from public, anon, authenticated;

create or replace function public._hr_names(p_users uuid[]) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select string_agg(distinct coalesce(public.hr_person_name(u), 'an authorised person'), ' or ') from unnest(p_users) u
$$;
revoke all on function public._hr_names(uuid[]) from public, anon, authenticated;

create or replace function public.hr_self_clock_propose(p_session_id uuid, p_clock_out_at timestamptz, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.attendance_sessions%rowtype;
  e public.employees%rowtype;
  p public.hr_self_clock_proposals%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_start timestamptz;
  v_rev int;
begin
  if auth.uid() is null or not public.session_account_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into s from public.attendance_sessions where id = p_session_id for update;
  select * into e from public.employees where id = s.employee_id;
  if s.id is null or e.user_id is distinct from auth.uid() then raise exception 'You can propose a finish time only for your own shift.' using errcode = '42501'; end if;
  if not public.user_has_role(auth.uid(), 'hr_admin', e.company_id) then
    raise exception 'Ask HR to enter your finish time.' using errcode = '42501', hint = 'self_clock_ordinary_route';
  end if;
  if char_length(v_reason) not between 3 and 500 then raise exception 'Say why the finish time is missing (3 to 500 characters).' using errcode = '22023'; end if;
  select * into p from public.hr_self_clock_proposals where session_id = s.id and status in ('waiting_approval', 'approved_held') for update;
  if p.id is not null and p.proposed_out_at = p_clock_out_at and p.reason = v_reason and p.status = 'waiting_approval' then
    return jsonb_build_object('id', p.id, 'revision', p.revision, 'status', p.status, 'replayed', true);
  end if;
  if s.status <> 'open' then raise exception 'This shift already has a finish time. Reload the page.' using errcode = '55000', hint = 'self_clock_stale'; end if;
  select segment_start into v_start from public.attendance_segments where session_id = s.id and segment_end is null;
  if v_start is null then raise exception 'This shift has no open work segment.' using errcode = '55000'; end if;
  if p_clock_out_at is null or p_clock_out_at <= v_start or p_clock_out_at > public.recovery_now() then
    raise exception 'The finish time must be after the shift started and not in the future.' using errcode = '22023';
  end if;
  if not exists (select 1 from public._hr_own_time_approvers(e.id)) then
    raise exception 'Nobody can check this yet. Record a reporting manager who can sign in, then send it again. Nothing was saved.' using errcode = '55000', hint = 'self_clock_no_approver';
  end if;
  v_rev := coalesce((select max(revision) from public.hr_self_clock_proposals where session_id = s.id), 0) + 1;
  update public.hr_self_clock_proposals set status = 'superseded' where session_id = s.id and status in ('waiting_approval', 'approved_held');
  insert into public.hr_self_clock_proposals (session_id, employee_id, company_id, revision, clock_in_at, proposed_out_at, reason)
    values (s.id, e.id, e.company_id, v_rev, s.clock_in_at, p_clock_out_at, v_reason) returning * into p;
  perform public._lc_notify(array(select public._hr_own_time_approvers(e.id)), 'own_clock_approval',
    jsonb_build_object('key', p.id::text, 'proposal_id', p.id, 'text', 'A finish time is waiting for your check.'));
  return jsonb_build_object('id', p.id, 'revision', p.revision, 'status', p.status, 'replayed', false);
end $$;
revoke all on function public.hr_self_clock_propose(uuid, timestamptz, text) from public, anon;
grant execute on function public.hr_self_clock_propose(uuid, timestamptz, text) to authenticated;

-- Q2. Only after an authorised reviewer verified the hours AND they are in effect: a window that earns nothing, has no open request and
-- whose only reason for review was the missing finish time is verified by that reviewer. Every other flag stays for its own check.
create or replace function public._hr_close_zero_credit_review(p_session_id uuid, p_reviewer uuid, p_note text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  update public.recovery_windows w
     set hr_verified_by = p_reviewer, hr_verified_at = now(), hr_verification_note = left(p_note, 500), updated_at = now()
   where w.id in (select a.window_id from public.recovery_window_allocations a where a.session_id = p_session_id)
     and w.status = 'closed' and w.hr_verification_required and w.hr_verified_at is null
     and w.entitlement_days = 0 and w.review_flags <@ array['forgotten_clock_out', 'hr_recorded']::text[]
     and public.recovery_window_credited_days(w.id) = 0
     and not exists (select 1 from public.recovery_credit_requests r where r.recovery_window_id = w.id and r.status in ('submitted', 'pending_approval'));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public._hr_close_zero_credit_review(uuid, uuid, text) from public, anon, authenticated;

-- The approved time is put in force once. If another safeguard refuses it (for example an approved credit would have to move), nothing
-- is changed, the approval is kept and the reason is shown; the approver finishes it after the safeguard clears.
create or replace function public._hr_self_clock_apply(p_id uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.hr_self_clock_proposals%rowtype;
  s public.attendance_sessions%rowtype;
  e public.employees%rowtype;
  v_segment uuid;
  v_start timestamptz;
  v_tz text;
  v_date date;
  v_reason text;
begin
  select * into p from public.hr_self_clock_proposals where id = p_id for update;
  if p.status = 'applied' then return 'applied'; end if;
  select * into s from public.attendance_sessions where id = p.session_id for update;
  select * into e from public.employees where id = p.employee_id;
  select id, segment_start into v_segment, v_start from public.attendance_segments where session_id = p.session_id and segment_end is null for update;
  if s.status <> 'open' or s.clock_in_at is distinct from p.clock_in_at or v_segment is null or p.proposed_out_at <= v_start then
    update public.hr_self_clock_proposals set status = 'superseded', hold_reason = 'The shift changed after this was sent.' where id = p.id;
    return 'superseded';
  end if;
  begin
    v_reason := 'Missed clock-out approved: ' || p.reason;
    update public.attendance_segments set segment_end = p.proposed_out_at where id = v_segment;
    update public.attendance_sessions
       set status = 'closed', clock_out_at = p.proposed_out_at, hr_closed_by = p.decided_by, hr_closed_at = now(), hr_closed_reason = v_reason
     where id = p.session_id;
    v_tz := public.country_timezone(e.country_code);
    for v_date in select distinct (segment_start at time zone v_tz)::date from public.attendance_segments where session_id = p.session_id loop
      perform public.sync_attendance_presence_for_day(p.employee_id, v_date);
      perform public.sync_attendance_recovery_for_day(p.employee_id, v_date);
    end loop;
    perform public._hr_close_zero_credit_review(p.session_id, p.decided_by, 'Hours checked when the missed clock-out was approved.');
    update public.hr_self_clock_proposals set status = 'applied', applied_at = now(), applied_by = auth.uid(), hold_reason = null where id = p.id;
    return 'applied';
  exception when others then
    -- people get the reason in plain words; the database message goes to the server log only
    raise warning 'own clock-out % held: %', p.id, sqlerrm;
    update public.hr_self_clock_proposals set status = 'approved_held', hold_reason = case
        when sqlerrm ilike '%payroll%' then 'These hours are already used by payroll. HR records the correction, then the approver presses Apply now.'
        when sqlerrm ilike '%credit%' or sqlerrm ilike '%balance%' then 'Recovery Leave already given for that day would have to change. HR settles that first, then the approver presses Apply now.'
        when sqlerrm ilike '%overlap%' then 'The time overlaps another shift. HR corrects that shift, then the approver presses Apply now.'
        else 'Another record for that day has to be settled first. HR checks it in Attendance, then the approver presses Apply now.' end
      where id = p.id;
    return 'approved_held';
  end;
end $$;
revoke all on function public._hr_self_clock_apply(uuid) from public, anon, authenticated;

create or replace function public.hr_self_clock_decide(p_id uuid, p_revision int, p_approve boolean, p_note text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.hr_self_clock_proposals%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_result text;
begin
  if auth.uid() is null or not public.session_account_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into p from public.hr_self_clock_proposals where id = p_id for update;
  if p.id is null or auth.uid() not in (select public._hr_own_time_approvers(p.employee_id)) then
    raise exception 'This item is not waiting for you.' using errcode = '42501';
  end if;
  if p_revision is distinct from p.revision then raise exception 'This changed after you opened it. Reload the page. Nothing was saved.' using errcode = 'P0001', hint = 'self_clock_stale'; end if;
  -- a repeated press by the same person changes nothing more
  if p.decided_by = auth.uid() and ((p_approve and p.status = 'applied') or (not p_approve and p.status = 'rejected')) then return p.status; end if;
  if p.status <> 'waiting_approval' then raise exception 'This is no longer waiting. Reload the page.' using errcode = '55000', hint = 'self_clock_stale'; end if;
  if p_approve is null or (not p_approve and char_length(coalesce(v_note, '')) < 3) then raise exception 'Say what is wrong.' using errcode = '22023'; end if;
  update public.hr_self_clock_proposals set status = case when p_approve then 'waiting_approval' else 'rejected' end, decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = p.id;
  if not p_approve then
    perform public._lc_notify(array[(select user_id from public.employees where id = p.employee_id)], 'own_clock_approval',
      jsonb_build_object('key', p.id || ':rejected', 'proposal_id', p.id, 'text', 'Your finish time was not approved.'));
    return 'rejected';
  end if;
  v_result := public._hr_self_clock_apply(p.id);
  return v_result;
end $$;
revoke all on function public.hr_self_clock_decide(uuid, int, boolean, text) from public, anon;
grant execute on function public.hr_self_clock_decide(uuid, int, boolean, text) to authenticated;

-- Finishing a held approval. The approval stays valid only while its author may still give it.
create or replace function public.hr_self_clock_finish(p_id uuid, p_revision int) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.hr_self_clock_proposals%rowtype;
begin
  if auth.uid() is null or not public.session_account_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into p from public.hr_self_clock_proposals where id = p_id for update;
  if p.id is null or auth.uid() not in (select public._hr_own_time_approvers(p.employee_id)) then raise exception 'This item is not waiting for you.' using errcode = '42501'; end if;
  if p_revision is distinct from p.revision then raise exception 'This changed after you opened it. Reload the page.' using errcode = 'P0001', hint = 'self_clock_stale'; end if;
  if p.status = 'applied' then return 'applied'; end if;
  if p.status <> 'approved_held' then raise exception 'This is no longer waiting. Reload the page.' using errcode = '55000', hint = 'self_clock_stale'; end if;
  if p.decided_by not in (select public._hr_own_time_approvers(p.employee_id)) then
    update public.hr_self_clock_proposals set status = 'waiting_approval', decided_by = null, decided_at = null, hold_reason = 'The earlier approver can no longer approve it.' where id = p.id;
    return 'waiting_approval';
  end if;
  return public._hr_self_clock_apply(p.id);
end $$;
revoke all on function public.hr_self_clock_finish(uuid, int) from public, anon;
grant execute on function public.hr_self_clock_finish(uuid, int) to authenticated;

-- The signed-in person's own open shift (when they hold HR Admin for their company), their proposals, and the ones waiting for them.
create or replace function public.hr_self_clock_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.session_account_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return jsonb_build_object(
    'open_shifts', coalesce((
      select jsonb_agg(jsonb_build_object('session_id', s.id, 'clock_in', s.clock_in_at, 'time_zone', public.country_timezone(e.country_code),
               'approvers', public._hr_names(array(select public._hr_own_time_approvers(e.id)))) order by s.clock_in_at)
        from public.attendance_sessions s join public.employees e on e.id = s.employee_id
       where e.user_id = auth.uid() and s.status = 'open' and public.user_has_role(auth.uid(), 'hr_admin', e.company_id)
         and not exists (select 1 from public.hr_self_clock_proposals p where p.session_id = s.id and p.status in ('waiting_approval', 'approved_held'))
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'revision', p.revision, 'session_id', p.session_id, 'employee_id', e.id,
               'employee_name', btrim(e.first_name || ' ' || e.last_name), 'mine', e.user_id = auth.uid(),
               'clock_in', p.clock_in_at, 'clock_out', p.proposed_out_at, 'time_zone', public.country_timezone(e.country_code),
               'reason', p.reason, 'status', p.status, 'hold_reason', p.hold_reason, 'sent_at', p.prepared_at,
               'approvers', public._hr_names(array(select public._hr_own_time_approvers(e.id))),
               'decided_by_name', public.hr_person_name(p.decided_by), 'decided_at', p.decided_at, 'decision_note', p.decision_note, 'applied_at', p.applied_at,
               'can_decide', p.status = 'waiting_approval' and auth.uid() in (select public._hr_own_time_approvers(e.id)),
               'can_finish', p.status = 'approved_held' and auth.uid() in (select public._hr_own_time_approvers(e.id))
             ) order by p.prepared_at desc, p.id)
        from public.hr_self_clock_proposals p join public.employees e on e.id = p.employee_id
       where p.status <> 'superseded'
         and (e.user_id = auth.uid() or p.decided_by = auth.uid()
              or (p.status in ('waiting_approval', 'approved_held') and (auth.uid() in (select public._hr_own_time_approvers(e.id)) or public.has_role('hr_admin', e.company_id, e.country_code))))
    ), '[]'::jsonb));
end $$;
revoke all on function public.hr_self_clock_list() from public, anon;
grant execute on function public.hr_self_clock_list() to authenticated;

-- Is there an HR Admin of the company, other than the person, who can act?
create or replace function public._hr_other_hr_exists(p_employee uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.employees e join public.user_roles ur on ur.role = 'hr_admin' and ur.revoked_at is null
        and (ur.company_id is null or ur.company_id = e.company_id) and (ur.country_code is null or ur.country_code = e.country_code)
     where e.id = p_employee and ur.user_id is distinct from e.user_id and public._hr_gap_can_act(ur.user_id))
$$;
revoke all on function public._hr_other_hr_exists(uuid) from public, anon, authenticated;

-- The reporting manager may complete HR's check only for the Recovery case of a sole HR employee.
create or replace function public._recovery_manager_case(p_employee uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.employees e where e.id = p_employee and e.user_id is distinct from p_user and public.user_has_role(e.user_id, 'hr_admin', e.company_id))
     and not public._hr_other_hr_exists(p_employee)
     and p_user in (select public._hr_own_time_approvers(p_employee))
$$;
revoke all on function public._recovery_manager_case(uuid, uuid) from public, anon, authenticated;

create or replace function public.recovery_can_verify_window(p_window_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and exists (
    select 1 from public.recovery_windows w join public.employees e on e.id = w.employee_id
     where w.id = p_window_id and e.user_id is distinct from auth.uid()
       and (public.has_role('hr_admin', w.company_id) or public._recovery_manager_case(w.employee_id, auth.uid())))
$$;
revoke all on function public.recovery_can_verify_window(uuid) from public, anon;
grant execute on function public.recovery_can_verify_window(uuid) to authenticated;

create or replace function hr_verify_recovery_window(p_window_id uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare w recovery_windows%rowtype;
begin
  select * into w from recovery_windows where id = p_window_id for update;
  if not found then raise exception 'Recovery window not found.'; end if;
  if not public.session_account_active() or not public.recovery_can_verify_window(p_window_id) then
    raise exception 'Only HR Admin may verify this, or the reporting manager of a sole HR employee. Nobody verifies their own hours.' using errcode = '42501';
  end if;
  if w.status <> 'closed' then raise exception 'Only a closed recovery window can be verified.'; end if;
  if p_note is null or length(trim(p_note)) = 0 then
    raise exception 'Describe what you checked (for example the person you confirmed the work with) when verifying a window.';
  end if;
  if w.hr_verified_at is not null then return; end if;
  update recovery_windows set hr_verified_by = auth.uid(), hr_verified_at = now(), hr_verification_note = p_note, updated_at = now() where id = p_window_id;
end $$;

-- Q3. Verification and decision, two recorded events, one transaction. The decision keeps every rule of decide_recovery_credit_request.
create or replace function public.recovery_verify_and_approve(p_request_id uuid, p_note text, p_revision int default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.recovery_credit_requests%rowtype; w public.recovery_windows%rowtype;
begin
  if auth.uid() is null or not public.session_account_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into r from public.recovery_credit_requests where id = p_request_id for update;
  if r.id is null then raise exception 'This request is not waiting for you.' using errcode = '42501'; end if;
  if r.status = 'approved' and exists (select 1 from public.approvals a where a.entity_type = 'recovery_credit' and a.entity_id = r.id and a.decision = 'approved' and a.decided_at is not null)
     and exists (select 1 from public.recovery_windows x where x.id = r.recovery_window_id and x.hr_verified_by = auth.uid()) then
    return 'already_approved';
  end if;
  select * into w from public.recovery_windows where id = r.recovery_window_id for update;
  if w.id is null or not public.recovery_can_verify_window(w.id) then raise exception 'You may not verify these hours.' using errcode = '42501'; end if;
  if p_revision is not null and p_revision is distinct from w.revision_no then
    raise exception 'The hours changed after you opened this. Reload the page. Nothing was saved.' using errcode = 'P0001', hint = 'recovery_review_stale';
  end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say what you checked.' using errcode = '22023'; end if;
  if w.hr_verification_required and w.hr_verified_at is null then perform public.hr_verify_recovery_window(w.id, btrim(p_note)); end if;
  perform public.decide_recovery_credit_request(r.id, 'approved', btrim(p_note), btrim(p_note));
  return (select status::text from public.recovery_credit_requests where id = r.id);
end $$;
revoke all on function public.recovery_verify_and_approve(uuid, text, int) from public, anon;
grant execute on function public.recovery_verify_and_approve(uuid, text, int) to authenticated;

-- What the person deciding needs to see: recorded hours, whether a check is outstanding, and whether they may give it.
create or replace function public.recovery_review_facts(p_request_ids uuid[]) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'request_id', r.id, 'window_id', w.id, 'revision', w.revision_no, 'recorded_seconds', w.recorded_seconds, 'proposed_days', r.proposed_days,
      'needs_verification', w.hr_verification_required and w.hr_verified_at is null, 'can_verify', public.recovery_can_verify_window(w.id))), '[]'::jsonb)
    from public.recovery_credit_requests r join public.recovery_windows w on w.id = r.recovery_window_id
   where r.id = any (p_request_ids) and exists (select 1 from public.approvals a where a.entity_type = 'recovery_credit' and a.entity_id = r.id and a.decision = 'pending'
           and (a.approver_id = auth.uid() or (a.approver_id is null and exists (select 1 from unnest(a.queue_roles) q where public.has_role(q, w.company_id)))))
$$;
revoke all on function public.recovery_review_facts(uuid[]) from public, anon;
grant execute on function public.recovery_review_facts(uuid[]) to authenticated;

-- recovery_route_request restated from 20270126000200 with the sole-HR case added.
create or replace function recovery_route_request(p_request_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  r recovery_credit_requests%rowtype;
  v_company uuid;
  v_user uuid;
  v_lead_user uuid;
  v_roles app_role[];
  v_approval_id uuid;
  v_trusted_automation boolean;
begin
  select * into r from recovery_credit_requests where id = p_request_id for update;
  if not found then raise exception 'Recovery credit request not found.'; end if;
  select e.company_id, e.user_id into v_company, v_user from employees e where e.id = r.employee_id;

  select id into v_approval_id from approvals where entity_type = 'recovery_credit' and entity_id = p_request_id and step_order = 1;
  if v_approval_id is not null then return v_approval_id; end if;
  -- A CEO/CTO's credit needs no approver. When nothing blocks it (the window is
  -- closed and verified, the amount is current) it is approved right here, by the
  -- system, through the same decide_leave_approval() finalisation as any approval.
  -- It only runs for the background processor (no signed-in user) or the CEO/CTO's
  -- own session, so a correction an HR Admin makes after approval creates a
  -- request that goes to the HR queue for a human to approve, never auto-approved.
  -- Anything recovery_request_blocker() reports (HR verification pending, a
  -- reduction that needs acknowledging, a stale amount) also falls through to the
  -- normal single-step HR queue below.
  -- R0A: "nobody signed in" is no longer what allows the automatic approval. It needs positive evidence of the trusted automation: the
  -- scheduled processor (recovery_process_due marks its transaction and is reached only with the service key) or a session of the
  -- database owner itself. Any other context with no signed-in person falls through to the normal HR queue, where a human decides.
  v_trusted_automation := auth.uid() is null and (session_user = current_user or (coalesce(auth.role(), '') = 'service_role' and coalesce(current_setting('app.audit_origin', true), '') = 'processor'));
  if is_c_level(v_user, v_company)
     and (v_trusted_automation or (auth.uid() is not null and auth.uid() = v_user))
     and recovery_request_blocker(p_request_id) is null then
    begin
      insert into approvals (entity_type, entity_id, step_order, approver_id, decision)
      values ('recovery_credit', p_request_id, 1, v_user, 'pending')
      returning id into v_approval_id;
    exception when unique_violation then
      select id into v_approval_id from approvals
      where entity_type = 'recovery_credit' and entity_id = p_request_id and step_order = 1;
      return v_approval_id;
    end;
    -- R0A: the decision states who makes it (the executive's own session, or the named automated origin).
    perform approval_decide_internal(
      v_approval_id, 'approved',
      'Approved automatically: a CEO or CTO''s Recovery Leave needs no approver.',
      auth.uid(),
      case when v_trusted_automation then 'system:executive_recovery_auto' else 'user' end
    );
    update recovery_credit_requests set routing_issue = null where id = p_request_id and routing_issue is not null;
    return v_approval_id;
  end if;

  if r.applicant_route is null then return null; end if;

  if r.applicant_route = 'employee_lead_then_hr' then
    select e.user_id into v_lead_user from employees e
    where e.id = r.project_lead_employee_id and e.employment_status <> 'terminated' and e.deleted_at is null and user_is_active(e.user_id);
    if v_lead_user is null then
      update recovery_credit_requests set routing_issue = 'The named project lead has no active HR Engine account to approve with. HR must assign another lead.' where id = p_request_id;
      return null;
    end if;
    if v_lead_user = v_user then
      update recovery_credit_requests set routing_issue = 'The resolved project lead is the applicant. HR must review this request.' where id = p_request_id;
      return null;
    end if;
    if not recovery_eligible_approver_exists(v_company, array['hr_admin']::app_role[], v_user) then
      update recovery_credit_requests set routing_issue = 'No HR Admin is currently available to take the second approval step.' where id = p_request_id;
      return null;
    end if;
    insert into approvals (entity_type, entity_id, step_order, approver_id, decision)
    values ('recovery_credit', p_request_id, 1, v_lead_user, 'pending')
    on conflict (entity_type, entity_id, step_order) do nothing
    returning id into v_approval_id;
  else
    -- Row 128 (Q3): a sole HR employee's credit goes to their reporting manager, who can check and decide that one case. Routine credits
    -- of other people never move to an executive.
    if r.applicant_route = 'hr_admin_ceo_cto_queue' and not public._hr_other_hr_exists(r.employee_id) then
      select m.user_id into v_lead_user from employees e join employees m on m.id = e.manager_id
       where e.id = r.employee_id and m.user_id in (select public._hr_own_time_approvers(r.employee_id));
      if v_lead_user is not null then
        insert into approvals (entity_type, entity_id, step_order, approver_id, decision)
        values ('recovery_credit', p_request_id, 1, v_lead_user, 'pending')
        on conflict (entity_type, entity_id, step_order) do nothing returning id into v_approval_id;
        update recovery_credit_requests set routing_issue = null where id = p_request_id and routing_issue is not null;
        if v_approval_id is null then
          select id into v_approval_id from approvals where entity_type = 'recovery_credit' and entity_id = p_request_id and step_order = 1;
        end if;
        return v_approval_id;
      end if;
    end if;
    v_roles := case r.applicant_route when 'hr_admin_ceo_cto_queue' then array['ceo', 'cto']::app_role[] else array['hr_admin']::app_role[] end;
    if not recovery_eligible_approver_exists(v_company, v_roles, v_user) then
      update recovery_credit_requests
      set routing_issue = 'No eligible approver currently holds the ' || array_to_string(v_roles, ' or ') || ' role for this company.'
      where id = p_request_id;
      return null;
    end if;
    insert into approvals (entity_type, entity_id, step_order, queue_roles, decision)
    values ('recovery_credit', p_request_id, 1, v_roles, 'pending')
    on conflict (entity_type, entity_id, step_order) do nothing
    returning id into v_approval_id;
  end if;

  update recovery_credit_requests set routing_issue = null where id = p_request_id and routing_issue is not null;
  if v_approval_id is null then
    select id into v_approval_id from approvals where entity_type = 'recovery_credit' and entity_id = p_request_id and step_order = 1;
  end if;
  return v_approval_id;
end;
$$;
