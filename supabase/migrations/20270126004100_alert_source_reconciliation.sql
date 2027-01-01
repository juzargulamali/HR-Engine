-- Row 129. Q4: a working-time alert is checked against its own source record. Q5: one reader gives the exact incident.
-- "Acknowledged" stays "seen". Only a proven resolved, acknowledged alert moves to history (status 'obsolete', with why and when kept).
-- An open (unseen) alert is never moved. No record, balance, credit or total changes. No new schedule: alerts settle when their source
-- changes, and older ones through the audited reconciliation below.

alter table public.recovery_alerts add column if not exists resolved_outcome text;
alter table public.recovery_alerts add column if not exists resolved_reason text;
alter table public.recovery_alerts add column if not exists resolved_at timestamptz;

create table if not exists public.recovery_alert_reconciliations (
  id bigint generated always as identity primary key,
  alert_id uuid not null references public.recovery_alerts(id),
  company_id uuid not null references public.companies(id),
  outcome text not null,
  reason text not null,
  previous_status text not null,
  actor_id uuid,
  at timestamptz not null default now()
);
alter table public.recovery_alert_reconciliations enable row level security;
revoke all on table public.recovery_alert_reconciliations from public, anon, authenticated;
revoke all on sequence public.recovery_alert_reconciliations_id_seq from public, anon, authenticated;

-- What the source says now. outcome:
--   replaced, cleared, handled                          -> resolved (an acknowledged alert moves to history)
--   open_shift, period_running, verification, credit, correction -> still outstanding
--   unmatched                                           -> the source cannot be matched; a person must look
create or replace function public._recovery_alert_state(p_alert_id uuid, out outcome text, out reason text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a public.recovery_alerts%rowtype;
  p public.recovery_periods%rowtype;
  v_from date;
  v_to date;
  v_index int;
  nx public.recovery_periods%rowtype;
begin
  select * into a from public.recovery_alerts where id = p_alert_id;
  select * into p from public.recovery_periods where id = a.period_id;
  if p.id is null or p.employee_id <> a.employee_id or p.company_id <> a.company_id or p.started_at <> a.period_started_at then
    outcome := 'unmatched'; reason := 'The working period behind this alert cannot be matched to it.'; return;
  end if;
  if p.status = 'superseded' then
    -- replaced only when the replacement is real and nothing about it is left without a warning of its own
    v_from := (p.started_at at time zone p.timezone)::date;
    v_to := (p.last_work_end_at at time zone p.timezone)::date;
    if exists (select 1 from public.hr_self_clock_proposals x where x.employee_id = a.employee_id and x.status in ('waiting_approval', 'approved_held') and (x.clock_in_at at time zone p.timezone)::date between v_from and v_to)
       or exists (select 1 from public.hr_attendance_changes c where c.employee_id = a.employee_id and c.status = 'waiting' and c.work_date between v_from and v_to)
       or exists (select 1 from public.hr_attendance_gaps g where g.employee_id = a.employee_id and g.status in ('waiting_reviewer', 'waiting_hr') and g.work_date between v_from and v_to) then
      outcome := 'correction'; reason := 'A correction for these days is still waiting.'; return;
    end if;
    select n.* into nx from public.recovery_periods n
     where n.employee_id = a.employee_id and n.company_id = a.company_id and n.id <> p.id and n.status <> 'superseded'
       and n.started_at <= p.last_work_end_at and n.last_work_end_at >= p.started_at
     order by n.started_at desc limit 1;
    if nx.id is null then
      if exists (select 1 from public.attendance_sessions s where s.employee_id = a.employee_id and s.clock_in_at <= p.last_work_end_at and coalesce(s.clock_out_at, s.clock_in_at) >= p.started_at
                   and s.status in ('open', 'closed')) then
        outcome := 'unmatched'; reason := 'The hours were changed and no recalculated version was found.'; return;
      end if;
      outcome := 'replaced'; reason := 'Nothing is recorded for these hours any more.'; return;
    end if;
    if not exists (select 1 from public.recovery_alerts b where b.period_id = nx.id and b.alert_type = a.alert_type and b.id <> a.id) then
      if nx.has_open_session then outcome := 'open_shift'; reason := 'The recalculated hours still include a shift with no finish time.'; return; end if;
      if nx.status <> 'ended' or exists (select 1 from public.recovery_windows w where w.period_id = nx.id and w.status <> 'closed') then
        outcome := 'period_running'; reason := 'The recalculated working period has not finished yet.'; return;
      end if;
      if exists (select 1 from public.recovery_windows w where w.period_id = nx.id and w.hr_verification_required and w.hr_verified_at is null) then
        outcome := 'verification'; reason := 'The recalculated hours still need to be checked.'; return;
      end if;
      if exists (select 1 from public.recovery_credit_requests q join public.recovery_windows w on w.id = q.recovery_window_id where w.period_id = nx.id and q.status in ('submitted', 'pending_approval')) then
        outcome := 'credit'; reason := 'A Recovery Leave decision for the recalculated hours is still waiting.'; return;
      end if;
    end if;
    outcome := 'replaced'; reason := 'These hours were recalculated after a change, and this version is no longer used.'; return;
  end if;
  if not exists (select 1 from public.recovery_windows w where w.period_id = p.id) then
    outcome := 'unmatched'; reason := 'There are no recorded hours behind this alert.'; return;
  end if;
  if a.alert_type = 'long_work' and p.recorded_seconds < coalesce((a.details ->> 'threshold_hours')::numeric, 0) * 3600 then
    outcome := 'cleared'; reason := 'After the correction the hours are below the warning level.';
  elsif a.alert_type = 'window_rollover' then
    v_index := (a.details ->> 'window_index')::int;
    if v_index is null then outcome := 'unmatched'; reason := 'The 24-hour window of this alert is not recorded.'; return; end if;
    if not exists (select 1 from public.recovery_windows w where w.period_id = p.id and w.window_index >= v_index and w.recorded_seconds > 0) then
      outcome := 'cleared'; reason := 'After the correction no work remains past the first 24 hours.';
    end if;
  end if;
  if p.has_open_session then outcome := 'open_shift'; reason := 'A shift in this period has no finish time yet.'; return; end if;
  -- a correction still being agreed about these days keeps the warning where it is
  v_from := (p.started_at at time zone p.timezone)::date;
  v_to := (p.last_work_end_at at time zone p.timezone)::date;
  if exists (select 1 from public.hr_self_clock_proposals x join public.attendance_recovery_sessions_of(p.id) s(session_id) on s.session_id = x.session_id
              where x.status in ('waiting_approval', 'approved_held'))
     or exists (select 1 from public.hr_attendance_changes c where c.employee_id = a.employee_id and c.status = 'waiting' and c.work_date between v_from and v_to)
     or exists (select 1 from public.hr_attendance_gaps g where g.employee_id = a.employee_id and g.status in ('waiting_reviewer', 'waiting_hr') and g.work_date between v_from and v_to) then
    outcome := 'correction'; reason := 'A correction for these days is still waiting.'; return;
  end if;
  if outcome is not null then return; end if;
  if p.status <> 'ended' or exists (select 1 from public.recovery_windows w where w.period_id = p.id and w.status <> 'closed') then
    outcome := 'period_running'; reason := 'The working period has not finished yet.'; return;
  end if;
  if exists (select 1 from public.recovery_windows w where w.period_id = p.id and w.hr_verification_required and w.hr_verified_at is null) then
    outcome := 'verification'; reason := 'The recorded hours still need to be checked.'; return;
  end if;
  if exists (select 1 from public.recovery_credit_requests r join public.recovery_windows w on w.id = r.recovery_window_id
              where w.period_id = p.id and r.status in ('submitted', 'pending_approval')) then
    outcome := 'credit'; reason := 'A Recovery Leave decision for these hours is still waiting.'; return;
  end if;
  outcome := 'handled'; reason := 'The shift is finished, the hours need no further check and no decision is waiting.';
end $$;

create or replace function public.attendance_recovery_sessions_of(p_period_id uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct a.session_id from public.recovery_window_allocations a join public.recovery_windows w on w.id = a.window_id where w.period_id = p_period_id
$$;
revoke all on function public.attendance_recovery_sessions_of(uuid) from public, anon, authenticated;
revoke all on function public._recovery_alert_state(uuid) from public, anon, authenticated;

-- The shifts behind an incident, with whether each was corrected and why.
create or replace function public._recovery_shifts(p_sessions uuid[]) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('session_id', t.id, 'clock_in', t.clock_in_at, 'clock_out', t.clock_out_at,
           'corrected', exists (select 1 from public.attendance_session_corrections c where c.session_id = t.id) or t.hr_closed_at is not null,
           'change_reason', coalesce((select c.reason from public.attendance_session_corrections c where c.session_id = t.id order by c.created_at desc limit 1), t.hr_closed_reason))
         order by t.clock_in_at), '[]'::jsonb)
    from public.attendance_sessions t where t.id = any(p_sessions)
$$;
revoke all on function public._recovery_shifts(uuid[]) from public, anon, authenticated;
create or replace function public._recovery_resolvers(p_company uuid, p_not uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select public._hr_names(array(select ur.user_id from public.user_roles ur where ur.role = 'hr_admin' and ur.revoked_at is null
    and (ur.company_id is null or ur.company_id = p_company) and ur.user_id is distinct from p_not and public._hr_gap_can_act(ur.user_id)))
$$;
revoke all on function public._recovery_resolvers(uuid, uuid) from public, anon, authenticated;

create or replace function public._recovery_alert_close(p_alert_id uuid, p_actor uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.recovery_alerts%rowtype; s record;
begin
  select * into a from public.recovery_alerts where id = p_alert_id for update;
  if a.id is null or a.status <> 'acknowledged' then return false; end if;
  select * into s from public._recovery_alert_state(a.id);
  if s.outcome not in ('replaced', 'cleared', 'handled') then return false; end if;
  update public.recovery_alerts set status = 'obsolete', resolved_outcome = s.outcome, resolved_reason = s.reason, resolved_at = now() where id = a.id;
  insert into public.recovery_alert_reconciliations (alert_id, company_id, outcome, reason, previous_status, actor_id)
    values (a.id, a.company_id, s.outcome, s.reason, 'acknowledged', p_actor);
  return true;
end $$;
revoke all on function public._recovery_alert_close(uuid, uuid) from public, anon, authenticated;

-- Settling as the source changes: a verification, a decision, a replaced period, or the acknowledgement itself.
create or replace function public._recovery_alert_settle() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_period uuid; v_id uuid;
begin
  if tg_table_name = 'recovery_alerts' then
    perform public._recovery_alert_close(new.id, auth.uid());
    return null;
  end if;
  if tg_table_name = 'recovery_periods' then v_period := new.id;
  elsif tg_table_name = 'recovery_windows' then v_period := new.period_id;
  else select w.period_id into v_period from public.recovery_windows w where w.id = new.recovery_window_id;
  end if;
  for v_id in select id from public.recovery_alerts where period_id = v_period and status = 'acknowledged' loop
    perform public._recovery_alert_close(v_id, auth.uid());
  end loop;
  return null;
end $$;
revoke all on function public._recovery_alert_settle() from public, anon, authenticated;
drop trigger if exists recovery_alert_settle on public.recovery_alerts;
create constraint trigger recovery_alert_settle after update on public.recovery_alerts deferrable initially deferred
  for each row when (new.status = 'acknowledged' and old.status is distinct from 'acknowledged') execute function public._recovery_alert_settle();
drop trigger if exists recovery_alert_settle on public.recovery_periods;
create constraint trigger recovery_alert_settle after update on public.recovery_periods deferrable initially deferred
  for each row execute function public._recovery_alert_settle();
drop trigger if exists recovery_alert_settle on public.recovery_windows;
create constraint trigger recovery_alert_settle after update on public.recovery_windows deferrable initially deferred
  for each row execute function public._recovery_alert_settle();
drop trigger if exists recovery_alert_settle on public.recovery_credit_requests;
create constraint trigger recovery_alert_settle after update on public.recovery_credit_requests deferrable initially deferred
  for each row execute function public._recovery_alert_settle();

-- Who may see working-time alerts of a company: the same people as the Alerts page.
create or replace function public._recovery_alert_viewer(p_company uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and public.session_account_active()
     and (public.has_role('hr_admin', p_company) or public.has_role('ceo', p_company) or public.has_role('cto', p_company))
$$;
revoke all on function public._recovery_alert_viewer(uuid) from public, anon, authenticated;

-- The exact incident behind each id the page is showing: a live working-time alert, or hours that still need a check and raised no
-- warning (an ordinary corrected shift). Bounded to the ids asked for; nothing is written.
create or replace function public.recovery_alert_incidents(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.session_account_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  if coalesce(cardinality(p_ids), 0) > 500 then raise exception 'Too many at once.' using errcode = '22023'; end if;
  return coalesce((
    select jsonb_agg(x.item order by x.at, x.id) from (
      select a.id, a.triggered_at as at, jsonb_build_object(
        'alert_id', a.id, 'period_id', a.period_id, 'company_id', a.company_id, 'employee_id', e.id,
        'employee_name', btrim(e.first_name || ' ' || e.last_name), 'type', a.alert_type, 'status', a.status,
        'triggered_at', a.triggered_at, 'time_zone', p.timezone, 'outcome', s.outcome, 'reason', s.reason,
        'recorded_seconds', p.recorded_seconds, 'started_at', p.started_at, 'ended_at', p.last_work_end_at,
        'shifts', public._recovery_shifts(array(select public.attendance_recovery_sessions_of(p.id))),
        'verify', coalesce((select jsonb_agg(jsonb_build_object('window_id', w.id, 'date', w.starting_local_date, 'recorded_seconds', w.recorded_seconds, 'can', public.recovery_can_verify_window(w.id)) order by w.window_index)
                      from public.recovery_windows w where w.period_id = p.id and w.status = 'closed' and w.hr_verification_required and w.hr_verified_at is null), '[]'::jsonb),
        'credits', coalesce((select jsonb_agg(jsonb_build_object('request_id', r.id, 'date', r.work_date, 'days', r.proposed_days,
                        'with', coalesce((select coalesce(public.hr_person_name(ap.approver_id), 'an HR Admin or executive queue') from public.approvals ap
                                           where ap.entity_type = 'recovery_credit' and ap.entity_id = r.id and ap.decision = 'pending' order by ap.step_order limit 1),
                                         coalesce(r.routing_issue, 'No approver yet')),
                        'mine', exists (select 1 from public.approvals ap where ap.entity_type = 'recovery_credit' and ap.entity_id = r.id and ap.decision = 'pending'
                                   and e.user_id is distinct from auth.uid()
                                   and (ap.approver_id = auth.uid() or (ap.approver_id is null and exists (select 1 from unnest(ap.queue_roles) q where public.has_role(q, r_c.company_id)))))
                      ) order by r.work_date) from public.recovery_credit_requests r join public.recovery_windows r_c on r_c.id = r.recovery_window_id
                      where r_c.period_id = p.id and r.status in ('submitted', 'pending_approval')), '[]'::jsonb),
        'resolvers', public._recovery_resolvers(a.company_id, e.user_id)
      ) as item
        from public.recovery_alerts a
        join public.employees e on e.id = a.employee_id
        left join public.recovery_periods p on p.id = a.period_id
        cross join lateral public._recovery_alert_state(a.id) s
       where a.id = any(p_ids) and a.status in ('open', 'acknowledged') and public._recovery_alert_viewer(a.company_id)
      union all
      select w.id, w.window_start, jsonb_build_object(
        'alert_id', w.id, 'period_id', w.period_id, 'company_id', w.company_id, 'employee_id', e.id,
        'employee_name', btrim(e.first_name || ' ' || e.last_name), 'type', 'verification', 'status', 'open',
        'triggered_at', w.window_start, 'time_zone', p.timezone, 'outcome', 'verification',
        'reason', case when w.status = 'closed' then 'The recorded hours still need to be checked.' else 'The working period has not finished yet.' end,
        'recorded_seconds', w.recorded_seconds, 'started_at', p.started_at, 'ended_at', p.last_work_end_at,
        'shifts', public._recovery_shifts(array(select distinct al.session_id from public.recovery_window_allocations al where al.window_id = w.id)),
        'verify', case when w.status = 'closed' then jsonb_build_array(jsonb_build_object('window_id', w.id, 'date', w.starting_local_date, 'recorded_seconds', w.recorded_seconds, 'can', public.recovery_can_verify_window(w.id))) else '[]'::jsonb end,
        'credits', '[]'::jsonb,
        'resolvers', public._recovery_resolvers(w.company_id, e.user_id)
      )
        from public.recovery_windows w
        join public.employees e on e.id = w.employee_id
        join public.recovery_periods p on p.id = w.period_id
       where w.id = any(p_ids) and w.hr_verification_required and w.hr_verified_at is null
         and (public._recovery_alert_viewer(w.company_id) or public.recovery_can_verify_window(w.id))
    ) x
  ), '[]'::jsonb);
end $$;
revoke all on function public.recovery_alert_incidents(uuid[]) from public, anon;
grant execute on function public.recovery_alert_incidents(uuid[]) to authenticated;

-- The audited, repeat-safe pass over older acknowledged alerts of one company. With p_apply false it only counts, and returns a key of
-- the exact set that would move; applying with that key refuses if the set has changed since it was shown.
create or replace function public.recovery_alerts_reconcile(p_company_id uuid, p_apply boolean default false, p_expected text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_ids uuid[]; v_moved int := 0; v_counts jsonb; v_key text;
begin
  if auth.uid() is null or not public.session_account_active() or not public.has_role('hr_admin', p_company_id) then
    raise exception 'Only HR Admin of the company reconciles its alerts.' using errcode = '42501';
  end if;
  if p_apply is null then p_apply := false; end if;
  with s as (
    select a.id, x.outcome from public.recovery_alerts a cross join lateral public._recovery_alert_state(a.id) x
     where a.company_id = p_company_id and a.status = 'acknowledged'
  )
  select coalesce((select jsonb_object_agg(outcome, n) from (select outcome, count(*) as n from s group by outcome) c), '{}'::jsonb),
         coalesce((select array_agg(id order by id) from s where outcome in ('replaced', 'cleared', 'handled')), '{}')
    into v_counts, v_ids;
  v_key := md5(array_to_string(v_ids, ','));
  if p_apply then
    if p_expected is not null and p_expected <> v_key then
      raise exception 'The list changed since it was shown. Check the new number and press again. Nothing was moved.' using errcode = 'P0001', hint = 'reconcile_changed';
    end if;
    foreach v_id in array v_ids loop
      if public._recovery_alert_close(v_id, auth.uid()) then v_moved := v_moved + 1; end if;
    end loop;
  end if;
  return jsonb_build_object('acknowledged_before', v_counts, 'eligible', cardinality(v_ids), 'key', v_key, 'moved_to_history', v_moved, 'applied', p_apply);
end $$;
revoke all on function public.recovery_alerts_reconcile(uuid, boolean, text) from public, anon;
grant execute on function public.recovery_alerts_reconcile(uuid, boolean, text) to authenticated;
