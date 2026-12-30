-- Round A, decisions 3, 4 and 8 (row 114). One HR Admin prepares a manual leave balance correction; the employee reviews it. An increase takes effect as soon as the
-- preparer posts it and stays reviewable. A decrease (or unclear effect) is held until the employee confirms the exact figures or an independent reviewer clears it.
-- A second HR Admin is no longer required. Manual attendance changes send the employee a private notice (they are not held). Reminders and overdue flags are a
-- function that NOTHING schedules. Additive and repeat-safe; no balance is changed by installing it. Balance changes already waiting at install get a notice
-- asking the employee (nothing is treated as answered).
-- Forward recovery: hr_integrity_switches key correction_employee_review = false returns to "a different HR Admin approves".

create table if not exists hr_correction_notices (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id),
  company_id uuid not null references companies(id),
  kind text not null check (kind in ('leave_balance', 'attendance')),
  subject_id uuid not null,
  revision integer not null default 1,
  old_values jsonb not null default '{}'::jsonb,
  new_values jsonb not null default '{}'::jsonb,
  reason text,
  effect text not null,
  adverse boolean not null,
  effective boolean not null,
  status text not null check (status in ('awaiting_employee', 'confirmed', 'disputed', 'needs_review', 'referred', 'cleared', 'upheld', 'noted', 'withdrawn')),
  prepared_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  response_note text,
  response_suggestion text,
  response_evidence text,
  response_recorded_by uuid references auth.users(id),
  reminded_at timestamptz,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  resolution_note text,
  unique (kind, subject_id, revision)
);
create index if not exists hr_correction_notices_employee on hr_correction_notices (employee_id, status);
create index if not exists hr_correction_notices_company on hr_correction_notices (company_id, status);
alter table hr_correction_notices enable row level security;
revoke all on table hr_correction_notices from public, anon, authenticated;   -- read only through hr_correction_notices_list

-- The history of each notice. Append only.
create table if not exists hr_correction_events (
  id bigint generated always as identity primary key,
  notice_id uuid not null references hr_correction_notices(id),
  event text not null,
  note text,
  actor_id uuid,
  at timestamptz not null default now()
);
alter table hr_correction_events enable row level security;
revoke all on table hr_correction_events from public, anon, authenticated;
revoke all on sequence hr_correction_events_id_seq from public, anon, authenticated;

create table if not exists hr_reminder_log (key text primary key, sent_at timestamptz not null default now());
alter table hr_reminder_log enable row level security;
revoke all on table hr_reminder_log from public, anon, authenticated;

create or replace function _hr_notice_add(p_employee uuid, p_kind text, p_subject uuid, p_old jsonb, p_new jsonb, p_reason text, p_effect text, p_adverse boolean, p_effective boolean, p_by uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  e public.employees%rowtype;
  v_id uuid;
  v_rev integer;
begin
  select * into e from public.employees where id = p_employee;
  select coalesce(max(revision), 0) + 1 into v_rev from public.hr_correction_notices where kind = p_kind and subject_id = p_subject;
  update public.hr_correction_notices set status = 'withdrawn', resolved_at = now() where kind = p_kind and subject_id = p_subject and status in ('awaiting_employee', 'confirmed', 'disputed', 'needs_review', 'referred', 'noted');
  insert into public.hr_correction_notices (employee_id, company_id, kind, subject_id, revision, old_values, new_values, reason, effect, adverse, effective, status, prepared_by)
  values (p_employee, e.company_id, p_kind, p_subject, v_rev, p_old, p_new, p_reason, p_effect, p_adverse, p_effective, 'awaiting_employee', p_by)
  returning id into v_id;
  insert into public.hr_correction_events (notice_id, event, note, actor_id) values (v_id, case when p_effective then 'made' else 'proposed' end, p_reason, p_by);
  perform public._lc_notify(array[e.user_id], 'correction_notice', jsonb_build_object('key', v_id::text, 'notice_id', v_id, 'text', 'HR changed or proposed a change to your record. Please review it.'));
  return v_id;
end;
$$;
revoke all on function _hr_notice_add(uuid, text, uuid, jsonb, jsonb, text, text, boolean, boolean, uuid) from public, anon, authenticated;

-- May the person who prepared this balance change also post it? An increase nobody disputes, or a change the employee confirmed or an independent reviewer cleared.
create or replace function hr_correction_preparer_may_post(p_review_id uuid) returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.hr_integrity_enabled('correction_employee_review') and exists (select 1 from public.hr_correction_notices n
    where n.kind = 'leave_balance' and n.subject_id = p_review_id and n.status <> 'withdrawn'
      and n.revision = (select max(m.revision) from public.hr_correction_notices m where m.kind = 'leave_balance' and m.subject_id = p_review_id)
      and (n.status in ('confirmed', 'cleared', 'noted') or (not n.adverse and n.status in ('awaiting_employee', 'needs_review'))))
$$;
revoke all on function hr_correction_preparer_may_post(uuid) from public, anon;
grant execute on function hr_correction_preparer_may_post(uuid) to authenticated;

create or replace function hr_balance_review_notice() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'waiting' and auth.uid() is not null then
      perform public._hr_notice_add(new.employee_id, 'leave_balance', new.id,
        jsonb_build_object('days', new.current_figure, 'balance', new.leave_type_code), jsonb_build_object('days', new.proposed_figure, 'balance', new.leave_type_code, 'from', new.effective_date),
        new.reason, format('%s days %s your %s balance. Not applied yet.', trim_scale(abs(new.difference)), case when new.difference > 0 then 'added to' else 'taken from' end, new.leave_type_code),
        new.difference < 0, false, new.prepared_by);
    end if;
    return null;
  end if;
  if new.status = old.status then return null; end if;
  if new.status = 'approved' then
    update public.hr_correction_notices set effective = true, effect = replace(effect, 'Not applied yet.', 'Applied.'),
           status = case when status in ('awaiting_employee', 'needs_review', 'referred') and not adverse then status
                         when status in ('awaiting_employee', 'needs_review', 'referred', 'disputed') then 'cleared' else status end,
           resolved_by = case when new.decided_by <> new.prepared_by then new.decided_by else resolved_by end
     where kind = 'leave_balance' and subject_id = new.id and status <> 'withdrawn';
    insert into public.hr_correction_events (notice_id, event, actor_id) select id, 'applied', new.decided_by from public.hr_correction_notices where kind = 'leave_balance' and subject_id = new.id and status <> 'withdrawn';
  else
    update public.hr_correction_notices set status = case when new.status = 'rejected' and new.decided_by <> new.prepared_by then 'upheld' else 'withdrawn' end,
           resolved_by = new.decided_by, resolved_at = now(), resolution_note = coalesce(new.decision_note, resolution_note)
     where kind = 'leave_balance' and subject_id = new.id and status <> 'withdrawn';
  end if;
  return null;
end;
$$;
revoke all on function hr_balance_review_notice() from public, anon, authenticated;
drop trigger if exists hr_balance_review_notice on leave_balance_change_reviews;
create trigger hr_balance_review_notice after insert or update of status on leave_balance_change_reviews for each row execute function hr_balance_review_notice();

-- The old rule was a table constraint "decided by someone else". It becomes a trigger that also allows the preparer once the employee-review rule is met.
alter table leave_balance_change_reviews drop constraint if exists leave_balance_change_reviews_check1;
create or replace function hr_balance_review_independence() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if new.status = 'approved' and new.decided_by = new.prepared_by and not public.hr_correction_preparer_may_post(new.id) then
    raise exception 'This change takes days away (or its effect is unclear), so it is applied only after the employee confirms it or an independent reviewer clears it. Nothing was posted.' using errcode = '42501', hint = 'correction_awaiting_employee';
  end if;
  return new;
end;
$$;
revoke all on function hr_balance_review_independence() from public, anon, authenticated;
drop trigger if exists hr_balance_review_independence on leave_balance_change_reviews;
create trigger hr_balance_review_independence before insert or update on leave_balance_change_reviews for each row execute function hr_balance_review_independence();

-- A global CEO or CTO resolves only what HR or Finance referred to them, and never their own.
create or replace function hr_correction_review_role(p_notice_id uuid) returns text
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case
    when auth.uid() is null or n.prepared_by = auth.uid() or e.user_id = auth.uid() or not public.pay_session_active() then null
    when public.has_role('hr_admin', e.company_id, e.country_code) then 'hr'
    when n.status = 'referred' and public._lc_founder(auth.uid()) then 'executive'
  end
  from public.hr_correction_notices n join public.employees e on e.id = n.employee_id where n.id = p_notice_id
$$;
revoke all on function hr_correction_review_role(uuid) from public, anon, authenticated;

create or replace function hr_correction_respond(p_notice_id uuid, p_revision integer, p_response text, p_note text default null, p_suggestion text default null, p_evidence text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  n public.hr_correction_notices%rowtype;
  e public.employees%rowtype;
  v_offline boolean := false;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_status text := case p_response when 'confirm' then 'confirmed' when 'concern' then 'disputed' end;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into n from public.hr_correction_notices where id = p_notice_id for update;
  select * into e from public.employees where id = n.employee_id;
  if n.id is null then raise exception 'This item was not found, or it is not yours to answer.' using errcode = '42501'; end if;
  if e.user_id is distinct from auth.uid() then
    -- No sign-in: HR records the written answer with where it is kept. Never for someone who can answer themselves.
    if not public.has_role('hr_admin', e.company_id, e.country_code) or (e.user_id is not null and public.user_is_active(e.user_id)) then
      raise exception 'This item was not found, or it is not yours to answer.' using errcode = '42501';
    end if;
    if length(btrim(coalesce(p_evidence, ''))) < 3 then raise exception 'Say where the written answer is kept.' using errcode = '23514'; end if;
    v_offline := true;
  end if;
  if v_status is null then raise exception 'Choose Confirm or Raise a concern.' using errcode = '22023'; end if;
  if p_revision is distinct from n.revision or n.status = 'withdrawn' then
    raise exception 'This item changed after you opened it. Reload and review the latest version. Nothing was saved.' using errcode = 'P0001', hint = 'notice_revision_changed';
  end if;
  if n.status = v_status and n.responded_at is not null then return jsonb_build_object('id', n.id, 'status', n.status, 'replayed', true); end if;
  if n.status not in ('awaiting_employee', 'needs_review', 'referred') or n.responded_at is not null then
    raise exception 'This version has already been answered or resolved, and that outcome stays on record. Tell HR about new evidence: HR can withdraw a change that is not applied yet, or propose or make a further correction, which you are asked about again.' using errcode = 'P0001', hint = 'notice_resolved';
  end if;
  if v_status = 'disputed' and v_note is null then raise exception 'Say what is wrong, so it can be checked.' using errcode = '23514'; end if;
  if length(coalesce(v_note, '')) > 1000 or length(coalesce(p_suggestion, '')) > 1000 or length(coalesce(p_evidence, '')) > 500 then raise exception 'Keep the text shorter.' using errcode = '22023'; end if;
  update public.hr_correction_notices set status = v_status, responded_at = now(), response_note = v_note, response_suggestion = nullif(btrim(coalesce(p_suggestion, '')), ''),
         response_evidence = nullif(btrim(coalesce(p_evidence, '')), ''), response_recorded_by = auth.uid() where id = n.id;
  insert into public.hr_correction_events (notice_id, event, note, actor_id) values (n.id, case when v_offline then 'written_answer_' else 'answer_' end || v_status, v_note, auth.uid());
  perform public._lc_notify(array[n.prepared_by], 'correction_answer', jsonb_build_object('key', n.id || ':' || v_status, 'notice_id', n.id,
    'text', case when v_status = 'confirmed' then 'An employee confirmed a correction.' else 'An employee raised a concern about a correction.' end));
  return jsonb_build_object('id', n.id, 'status', v_status, 'replayed', false);
end;
$$;
revoke all on function hr_correction_respond(uuid, integer, text, text, text, text) from public, anon;
grant execute on function hr_correction_respond(uuid, integer, text, text, text, text) to authenticated;

-- Refer (HR or Finance), resolve (independent HR, or the executive it was referred to) or reopen on new evidence (independent HR).
create or replace function hr_correction_resolve(p_notice_id uuid, p_revision integer, p_action text, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  n public.hr_correction_notices%rowtype;
  e public.employees%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_role text;
  v_status text;
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into n from public.hr_correction_notices where id = p_notice_id for update;
  select * into e from public.employees where id = n.employee_id;
  if n.id is null or e.user_id = auth.uid() or not (public.has_role('hr_admin', e.company_id, e.country_code) or public.has_role('finance', e.company_id) or public._lc_founder(auth.uid())) then
    raise exception 'This item was not found, or it is not yours to decide.' using errcode = '42501';
  end if;
  if v_note is null or length(v_note) < 3 then raise exception 'Record the facts and the reason.' using errcode = '23514'; end if;
  if p_revision is distinct from n.revision or n.status = 'withdrawn' then raise exception 'This item changed after you opened it. Reload it. Nothing was saved.' using errcode = 'P0001', hint = 'notice_revision_changed'; end if;
  v_role := public.hr_correction_review_role(n.id);
  if p_action = 'refer' then
    if not (public.has_role('hr_admin', e.company_id, e.country_code) or public.has_role('finance', e.company_id)) or n.status not in ('awaiting_employee', 'disputed', 'needs_review') then
      raise exception 'Only HR or Finance refers an open item to a CEO or CTO.' using errcode = '42501';
    end if;
    v_status := 'referred';
  elsif p_action in ('clear', 'uphold') then
    if v_role is null then raise exception 'Someone other than the person who prepared this, and not the employee, decides it. If there is nobody, refer it to a CEO or CTO.' using errcode = '42501'; end if;
    if n.status not in ('awaiting_employee', 'disputed', 'needs_review', 'referred', 'confirmed') then raise exception 'This item is already resolved.' using errcode = '22023'; end if;
    v_status := case p_action when 'clear' then 'cleared' else 'upheld' end;
  elsif p_action = 'reopen' then
    if v_role is distinct from 'hr' or n.status not in ('cleared', 'upheld', 'confirmed') then raise exception 'Only an independent HR Admin reopens a resolved item, on new evidence.' using errcode = '42501'; end if;
    insert into public.hr_correction_notices (employee_id, company_id, kind, subject_id, revision, old_values, new_values, reason, effect, adverse, effective, status, prepared_by)
    values (n.employee_id, n.company_id, n.kind, n.subject_id, n.revision + 1, n.old_values, n.new_values, v_note, n.effect, n.adverse, n.effective, 'awaiting_employee', n.prepared_by);
    insert into public.hr_correction_events (notice_id, event, note, actor_id) values (n.id, 'reopened', v_note, auth.uid());
    perform public._lc_notify(array[e.user_id], 'correction_notice', jsonb_build_object('key', n.id || ':reopen', 'notice_id', n.id, 'text', 'A change to your record was opened again. Please review it.'));
    return jsonb_build_object('id', n.id, 'status', 'reopened', 'revision', n.revision + 1);
  else
    raise exception 'Choose refer, clear, uphold or reopen.' using errcode = '22023';
  end if;
  update public.hr_correction_notices set status = v_status, resolved_by = case when v_status = 'referred' then resolved_by else auth.uid() end,
         resolved_at = case when v_status = 'referred' then resolved_at else now() end, resolution_note = v_note where id = n.id;
  insert into public.hr_correction_events (notice_id, event, note, actor_id) values (n.id, v_status, v_note, auth.uid());
  if v_status = 'upheld' and n.kind = 'leave_balance' and not n.effective then
    update public.leave_balance_change_reviews set status = 'rejected', decided_by = auth.uid(), decided_at = now(), decision_note = left(v_note, 500) where id = n.subject_id and status = 'waiting';
  end if;
  perform public._lc_notify(array[e.user_id, n.prepared_by], 'correction_outcome', jsonb_build_object('key', n.id || ':' || v_status, 'notice_id', n.id, 'text', 'A correction was reviewed.'));
  if v_status = 'referred' then
    perform public._lc_notify(array(select ur.user_id from public.user_roles ur where ur.role in ('ceo', 'cto') and ur.revoked_at is null and public._lc_founder(ur.user_id)),
      'correction_referred', jsonb_build_object('key', n.id || ':referred', 'notice_id', n.id, 'text', 'A correction was referred to you for review.'));
  end if;
  return jsonb_build_object('id', n.id, 'status', v_status);
end;
$$;
revoke all on function hr_correction_resolve(uuid, integer, text, text) from public, anon;
grant execute on function hr_correction_resolve(uuid, integer, text, text) to authenticated;

create or replace function hr_correction_notices_list() returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', n.id, 'revision', n.revision, 'kind', n.kind, 'subject_id', n.subject_id, 'employee_id', n.employee_id, 'employee_name', btrim(e.first_name || ' ' || e.last_name),
      'mine', e.user_id = auth.uid(), 'old', n.old_values, 'new', n.new_values, 'reason', n.reason, 'time_zone', public.country_timezone(e.country_code),
      'work_date', case when n.kind = 'attendance' then coalesce((select c.work_date::text from public.hr_attendance_changes c where c.id = n.subject_id), n.new_values ->> 'date') end,
      'change_kind', case when n.kind = 'attendance' then (select c.kind from public.hr_attendance_changes c where c.id = n.subject_id) end,
      'superseded', exists (select 1 from public.hr_correction_notices m where m.kind = n.kind and m.subject_id = n.subject_id and m.revision > n.revision), 'effect', n.effect, 'adverse', n.adverse, 'effective', n.effective, 'status', n.status,
      'changed_by', public.hr_person_name(n.prepared_by), 'changed_at', n.created_at,
      'response_note', n.response_note, 'response_suggestion', n.response_suggestion, 'resolution_note', n.resolution_note,
      'resolved_by', public.hr_person_name(n.resolved_by),
      'facts', coalesce((select jsonb_agg(jsonb_build_object('by', public.hr_person_name(v.actor_id), 'note', v.note) order by v.id) from public.hr_correction_events v where v.notice_id = n.id and v.event = 'facts'), '[]'::jsonb),
      'can_add_facts', e.user_id is distinct from auth.uid() and n.status in ('disputed', 'needs_review', 'referred')
          and (public.has_role('finance', e.company_id) or exists (select 1 from public.employees m where m.id = e.manager_id and m.user_id = auth.uid())
               or (n.kind = 'attendance' and coalesce(public._hr_att_site_reviewer(e.id, (select c.work_date from public.hr_attendance_changes c where c.id = n.subject_id)) = auth.uid(), false))),
      'can_withdraw', n.kind = 'attendance' and n.status <> 'withdrawn' and e.user_id is distinct from auth.uid() and public.has_role('hr_admin', e.company_id, e.country_code)
          and exists (select 1 from public.hr_attendance_changes c where c.id = n.subject_id and c.status = 'waiting')
          and n.revision = (select max(m.revision) from public.hr_correction_notices m where m.kind = 'attendance' and m.subject_id = n.subject_id),
      'can_apply', n.kind = 'attendance' and n.status in ('confirmed', 'cleared') and e.user_id is distinct from auth.uid() and public.has_role('hr_admin', e.company_id, e.country_code)
          and exists (select 1 from public.hr_attendance_changes c where c.id = n.subject_id and c.status = 'waiting')
          and n.revision = (select max(m.revision) from public.hr_correction_notices m where m.kind = 'attendance' and m.subject_id = n.subject_id),
      'can_respond', n.status in ('awaiting_employee', 'needs_review', 'referred') and n.responded_at is null and e.user_id = auth.uid(),
      'can_record_answer', n.status in ('awaiting_employee', 'needs_review', 'referred') and n.responded_at is null and e.user_id is distinct from auth.uid()
          and public.has_role('hr_admin', e.company_id, e.country_code) and (e.user_id is null or not public.user_is_active(e.user_id)),
      'can_resolve', public.hr_correction_review_role(n.id) is not null and n.status in ('awaiting_employee', 'disputed', 'needs_review', 'referred', 'confirmed'),
      'can_refer', e.user_id is distinct from auth.uid() and n.status in ('awaiting_employee', 'disputed', 'needs_review') and (public.has_role('hr_admin', e.company_id, e.country_code) or public.has_role('finance', e.company_id))
    ) order by n.created_at desc, n.id)
    from public.hr_correction_notices n join public.employees e on e.id = n.employee_id
   where n.status <> 'withdrawn'
     and (e.user_id = auth.uid() or public.has_role('hr_admin', e.company_id, e.country_code)
          or (n.status in ('disputed', 'needs_review') and exists (select 1 from public.employees m where m.id = e.manager_id and m.user_id = auth.uid()))
          or (n.kind = 'attendance' and n.status in ('disputed', 'needs_review')
              and coalesce(public._hr_att_site_reviewer(e.id, (select c.work_date from public.hr_attendance_changes c where c.id = n.subject_id)) = auth.uid(), false))
          or (public.has_role('finance', e.company_id) and n.status in ('disputed', 'needs_review'))
          or (n.status in ('referred', 'cleared', 'upheld') and public._lc_founder(auth.uid()) and (n.status = 'referred' or n.resolved_by = auth.uid())))
  ), '[]'::jsonb);
end;
$$;
revoke all on function hr_correction_notices_list() from public, anon;
grant execute on function hr_correction_notices_list() to authenticated;

-- Manual attendance changes: a private notice to the employee (their own clocking and automatic statuses send none). A change that takes effect here is a
-- routine one: adverse changes are held as proposals above this (hr_attendance_changes), which send their own notice.
create or replace function hr_attendance_manual_notice() returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  j jsonb := to_jsonb(new); v_old jsonb; v_new jsonb; v_emp uuid; v_effect text;
  v_adverse boolean := not public.hr_integrity_enabled('correction_employee_review');
begin
  if auth.uid() is null or coalesce(current_setting('enginious.apply_attendance', true), '') = 'on' then return null; end if;
  v_emp := case when tg_table_name = 'audit_log' then (j -> 'after_data' ->> 'employee_id')::uuid else (j ->> 'employee_id')::uuid end;
  if exists (select 1 from public.employees e where e.id = v_emp and e.user_id = auth.uid()) then return null; end if;
  if tg_table_name = 'audit_log' then
    v_old := j -> 'before_data'; v_new := j -> 'after_data';
    perform public._hr_notice_add(v_emp, 'attendance', (j ->> 'id')::uuid,
      jsonb_build_object('status', v_old ->> 'status', 'hours', v_old -> 'hours_worked'), jsonb_build_object('status', v_new ->> 'status', 'hours', v_new -> 'hours_worked', 'date', v_new ->> 'work_date'),
      v_new ->> 'reason', 'Your attendance for ' || (v_new ->> 'work_date') || ' was changed by hand. It is in effect.', v_adverse, true, auth.uid());
  elsif tg_table_name = 'attendance_session_corrections' and j ->> 'kind' = 'add_missing' then
    -- the one notice for a shift HR added: there was no record before, and HR's own reason is here
    perform public._hr_notice_add(v_emp, 'attendance', (j ->> 'id')::uuid, '{}'::jsonb,
      jsonb_build_object('clock_in', j -> 'corrected_clock_in_at', 'clock_out', j -> 'corrected_clock_out_at'),
      j ->> 'reason', 'Attendance was added for you by hand. It is in effect.', false, true, auth.uid());
  elsif tg_table_name = 'attendance_session_corrections' then
    perform public._hr_notice_add(v_emp, 'attendance', (j ->> 'id')::uuid,
      jsonb_build_object('clock_in', j -> 'original_clock_in_at', 'clock_out', j -> 'original_clock_out_at'), jsonb_build_object('clock_in', j -> 'corrected_clock_in_at', 'clock_out', j -> 'corrected_clock_out_at'),
      j ->> 'reason', 'A clock time on your attendance was corrected. It is in effect.', v_adverse, true, auth.uid());
  else
    if tg_op = 'INSERT' and (j ->> 'recorded_by_hr')::boolean then return null; end if;   -- its add_missing record sends the notice
    v_effect := case when tg_op = 'INSERT' then 'Attendance was added for you by hand. It is in effect.' else 'A missing clock-out was entered for you. It is in effect.' end;
    -- closing a shift: the earlier record had this clock-in and no clock-out
    perform public._hr_notice_add(v_emp, 'attendance', (j ->> 'id')::uuid, case when tg_op = 'UPDATE' then jsonb_build_object('clock_in', j -> 'clock_in_at', 'clock_out', null) else '{}'::jsonb end,
      jsonb_build_object('clock_in', j -> 'clock_in_at', 'clock_out', j -> 'clock_out_at'), coalesce(j ->> 'hr_closed_reason', 'Recorded by HR'), v_effect, false, true, auth.uid());
  end if;
  return null;
end;
$$;
revoke all on function hr_attendance_manual_notice() from public, anon, authenticated;


CREATE OR REPLACE FUNCTION public.leave_ledger_integrity_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_emp_user uuid;
  v_req public.leave_requests%rowtype;
  v_chk jsonb;
  v_state text;
  v_limit numeric := public.leave_advance_limit_days();
begin
  -- Batches and owner maintenance run with no signed-in person and are not second-guessed here (they carry their own run records).
  if auth.uid() is null then
    return new;
  end if;

  -- The real actor: whoever is signed in, never a value the caller supplied.
  new.created_by := auth.uid();

  select e.user_id into v_emp_user from public.employees e where e.id = new.employee_id;

  if new.reference_type is null or new.reference_type in ('manual_adjustment', 'opening_balance', 'balance_confirmation', 'balance_change_review') then
    if v_emp_user is not null and v_emp_user = auth.uid() then
      raise exception 'You cannot post a change to your own leave balance. Another HR Admin of your company must do it.' using errcode = '42501';
    end if;
    if new.reference_type is null or new.reference_type in ('manual_adjustment', 'opening_balance') then
      raise exception 'A manual balance change is prepared by one HR Admin and approved by another before it is posted. Use the balance change review on the employee''s Leave tab. Nothing was posted.'
        using errcode = '42501';
    end if;
    if new.reference_type = 'balance_change_review' then
      if new.entry_type not in ('adjustment', 'reversal') or not exists (
        select 1 from public.leave_balance_change_reviews r
        where r.id = new.reference_id and r.employee_id = new.employee_id and r.leave_type_code = new.leave_type_code and r.status = 'approved'
          and r.decided_by = auth.uid() and (r.prepared_by <> auth.uid() or hr_correction_preparer_may_post(r.id)) and r.difference = new.amount_days and r.ledger_entry_id is null
      ) then
        raise exception 'This balance change has no approved review behind it. Nothing was posted.' using errcode = '42501';
      end if;
    end if;
    if new.reference_type = 'balance_confirmation' then
      if new.entry_type not in ('adjustment', 'accrual') or not exists (
        select 1 from public.leave_balance_confirmations c where c.id = new.reference_id and c.employee_id = new.employee_id and c.created_by = auth.uid()
      ) then
        raise exception 'This entry has no leave balance confirmation behind it. Nothing was posted.' using errcode = '42501';
      end if;
    end if;
  end if;

  if new.reference_type = 'leave_request' and new.entry_type = 'deduction' then
    select * into v_req from public.leave_requests r where r.id = new.reference_id for update;
    if v_req.id is null or v_req.employee_id <> new.employee_id or v_req.leave_type_code <> new.leave_type_code then
      raise exception 'A leave deduction must belong to a leave request of the same person and leave type. Nothing was posted.' using errcode = '23514';
    end if;
    if v_req.status not in ('submitted', 'pending_approval') then
      raise exception 'This leave request is % and is not waiting for a decision, so nothing more can be taken off the balance for it.', v_req.status using errcode = '23514';
    end if;
    if new.amount_days >= 0 or -new.amount_days > v_req.total_days then
      raise exception 'A leave deduction cannot be more than the days of its request. Nothing was posted.' using errcode = '23514';
    end if;
    if exists (select 1 from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = new.reference_id and l.entry_type = 'deduction') then
      raise exception 'The days of this leave request were already taken off the balance. Nothing more was posted.' using errcode = '23505';
    end if;

    -- Round 2 (Q01, Q30, F7): the advance is worked out AGAIN at the moment the days are actually taken off, from the balance as it is now
    -- (every booking already approved is in it), not from what was captured when the request was sent. Serialised per person, after the
    -- lock every decision already holds (comp_day_ledger first, leave_ledger second: the order submit and the balance confirmation use).
    -- Nothing is posted and the request stays waiting, with its step, when: the balance does not cover the days and HR's confirmation is
    -- absent or out of date (the shortfall is unknown: HR resolves it); the limit would be passed; the advance now needed is more than the
    -- employee agreed to; or HR has not agreed to that amount. The exception rolls the whole decision back, an automatic one included.
    if new.leave_type_code = 'annual' then
      perform pg_advisory_xact_lock(hashtext('leave_ledger:' || new.employee_id::text));
      v_chk := public.leave_advance_recheck(v_req.id, -new.amount_days);
      v_state := v_chk ->> 'state';
      if v_state = 'balance_unknown' then
        raise exception 'The Annual Leave balance on record (% day(s)) does not cover this request of % day(s), and the shortfall cannot be known: %. Nothing was approved and nothing was taken off the balance. The request is kept. An HR Admin of the employee''s company confirms the balance on the employee''s Leave tab; then decide it again.',
          trim_scale((v_chk ->> 'balance')::numeric), trim_scale(-new.amount_days), rtrim(coalesce(v_chk ->> 'confirmation_reason', 'HR has not confirmed this balance'), '.')
          using errcode = '23514', hint = 'advance_balance_unknown';
      elsif v_state = 'confirmation_needed' then
        raise exception 'The Annual Leave balance on record (% day(s)) covers this request of % day(s), but HR has not confirmed it yet: %. Nothing was approved and nothing was taken off the balance. The request and any earlier review are kept. An HR Admin of the employee''s company confirms the balance on the employee''s Leave tab; then approve again.',
          trim_scale((v_chk ->> 'balance')::numeric), trim_scale(-new.amount_days), rtrim(coalesce(v_chk ->> 'confirmation_reason', 'HR has not confirmed this balance'), '.')
          using errcode = '23514', hint = 'advance_confirmation_needed';
      elsif v_state = 'over_limit' then
        raise exception 'Approving this would leave % day(s) of advance Annual Leave outstanding. The limit is % at any one time (the balance is % before this request of % day(s)). Reject it or ask HR; nothing was approved.',
          trim_scale((v_chk ->> 'advance_after')::numeric), trim_scale(v_limit), trim_scale((v_chk ->> 'balance')::numeric), trim_scale(-new.amount_days)
          using errcode = '23514', hint = 'advance_over_limit';
      elsif v_state = 'hr_declined' then
        raise exception 'HR did not agree to the % day(s) of advance Annual Leave on this request, so it cannot be approved. Reject it, or ask the employee to cancel it and send a shorter request.', trim_scale((v_chk ->> 'consented_days')::numeric)
          using errcode = 'P0001', hint = 'advance_hr_declined';
      elsif v_state = 'consent_needed' then
        raise exception 'This request now needs % day(s) of advance Annual Leave: the balance changed while it was waiting, and the employee agreed to % day(s) when it was sent. The employee must confirm the new figure on My Leave, and an HR Admin must agree to it, before the request can be approved. Nothing was approved and nothing was taken off the balance.',
          trim_scale((v_chk ->> 'advance_needed')::numeric), trim_scale((v_chk ->> 'consented_days')::numeric)
          using errcode = '23514', hint = 'advance_consent_needed';
      elsif v_state = 'hr_needed' then
        raise exception 'This request includes % day(s) of advance Annual Leave. An HR Admin of the employee''s company must agree to the advance before the request can be approved, and HR has not decided yet. Nothing was saved.', trim_scale((v_chk ->> 'advance_needed')::numeric)
          using errcode = 'P0001', hint = 'advance_hr_pending';
      elsif v_state not in ('ready', 'covered') then
        -- Row 97: a state this guard does not know is never posted.
        raise exception 'This request cannot be approved right now (%). Nothing was approved and nothing was taken off the balance. The request is kept.', coalesce(v_state, 'unknown')
          using errcode = '23514', hint = 'advance_state_unknown';
      elsif v_state in ('ready', 'covered') then
        -- the amount actually in effect when the days were taken off (none when the balance covers them), and who approved it, kept on the
        -- agreement where one exists
        update public.leave_advance_agreements
           set posted_days = (v_chk ->> 'advance_needed')::numeric, posted_at = now(), posted_by = auth.uid()
         where leave_request_id = v_req.id;
      end if;
    end if;
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.hr_decide_leave_balance_change(p_review_id uuid, p_decision text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  r public.leave_balance_change_reviews%rowtype;
  e public.employees%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_cur numeric;
  v_entry uuid;
  v_target text := case p_decision when 'approve' then 'approved' when 'reject' then 'rejected' else 'withdrawn' end;
begin
  select * into r from public.leave_balance_change_reviews where id = p_review_id;
  if r.id is null then
    -- same refusal as a row the caller may not see
    raise exception 'Only HR Admin of this employee''s company may change leave balances.' using errcode = '42501';
  end if;
  e := public.lbcr_assert_actor(r.employee_id);
  if p_decision is null or p_decision not in ('approve', 'reject', 'withdraw') then raise exception 'Choose approve, reject or withdraw.'; end if;

  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));
  select * into r from public.leave_balance_change_reviews where id = p_review_id for update;

  if r.status <> 'waiting' then
    -- a repeat by the same person of the decision already recorded changes nothing and says so
    if r.decided_by = auth.uid() and r.status = v_target then
      return jsonb_build_object('replayed', true, 'review', public.lbcr_json(r));
    end if;
    raise exception 'This balance change was already %. Reload the page.', r.status using errcode = '23514';
  end if;

  if p_decision = 'withdraw' then
    if r.prepared_by <> auth.uid() then raise exception 'Only the person who prepared this change can withdraw it. You can reject it instead.' using errcode = '42501'; end if;
    update public.leave_balance_change_reviews set status = 'withdrawn', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = r.id returning * into r;
    return jsonb_build_object('replayed', false, 'review', public.lbcr_json(r));
  end if;

  if r.prepared_by = auth.uid() and not (p_decision = 'approve' and public.hr_correction_preparer_may_post(r.id)) then
    raise exception 'This change takes days away, or the employee raised a concern, so you cannot clear it yourself. It waits for the employee to confirm it or for an independent reviewer.' using errcode = '42501', hint = 'correction_awaiting_employee';
  end if;
  -- Someone else''s unanswered or disputed item: applying or rejecting it here is the independent review.
  if r.prepared_by <> auth.uid() and exists (select 1 from public.employees x where x.id = r.employee_id and x.user_id = auth.uid()) then
    raise exception 'You cannot decide a change to your own balance.' using errcode = '42501';
  end if;

  if p_decision = 'reject' then
    if v_note is null or length(v_note) < 3 then raise exception 'Say why this change is rejected, so the preparer knows what to correct.'; end if;
    update public.leave_balance_change_reviews set status = 'rejected', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = r.id returning * into r;
    return jsonb_build_object('replayed', false, 'review', public.lbcr_json(r));
  end if;

  -- approve
  if r.source = 'confirmation' then
    raise exception 'Approve this on the Confirm leave balances form: preview the same figure and confirm it. Nothing was posted.';
  end if;
  select coalesce(sum(l.amount_days), 0) into v_cur from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = r.leave_type_code;
  if v_cur <> r.current_figure then
    raise exception 'The balance changed since this was prepared (it was %, it is now %). Reject it and ask for it to be prepared again. Nothing was posted.',
      trim_scale(r.current_figure), trim_scale(v_cur) using errcode = '40001';
  end if;

  -- mark first (the ledger guard looks for an approved review decided by this person), then post exactly one row
  update public.leave_balance_change_reviews set status = 'approved', decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = r.id;
  insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
    values (e.id, r.leave_type_code, r.effective_date, case when r.source = 'leave_return' then 'reversal'::leave_ledger_entry_type else 'adjustment'::leave_ledger_entry_type end,
      r.difference, 'balance_change_review', r.id, r.deduction_id,
      case when r.source = 'leave_return' then 'Unused leave returned after the leave started' else 'Manual balance adjustment' end
        || ': ' || r.reason || ' (reference: ' || r.reference || case when r.prepared_by = auth.uid() then '; prepared and posted by HR under employee review)' else '; prepared by a different person and approved)' end,
      auth.uid(), 'lbcr:' || r.id::text)
    returning id into v_entry;
  update public.leave_balance_change_reviews set ledger_entry_id = v_entry where id = r.id returning * into r;
  return jsonb_build_object('replayed', false, 'review', public.lbcr_json(r));
end;
$function$;

CREATE OR REPLACE FUNCTION public.lbc_independent_review_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_manual numeric := round(new.posted_delta - coalesce(new.grant_due, 0), 2);
  r public.leave_balance_change_reviews%rowtype;
begin
  if auth.uid() is null then
    return null;
  end if;
  if exists (select 1 from public.employees e where e.id = new.employee_id and e.user_id = auth.uid()) then
    raise exception 'You cannot confirm or change your own leave balance. Another HR Admin of your company must do it.' using errcode = '42501';
  end if;
  if v_manual = 0 then
    return null;
  end if;
  select * into r from public.leave_balance_change_reviews x
  where x.employee_id = new.employee_id and x.leave_type_code = new.leave_kind and x.status = 'waiting' and x.source = 'confirmation'
  for update;
  if r.id is null and v_manual > 0 and hr_integrity_enabled('correction_employee_review') then
    -- An increase takes effect with one HR Admin; the employee is told and can raise a concern.
    perform public._hr_notice_add(new.employee_id, 'leave_balance', new.id, jsonb_build_object('days', new.hr_figure - v_manual, 'balance', new.leave_kind),
      jsonb_build_object('days', new.hr_figure, 'balance', new.leave_kind, 'from', new.confirmed_through), 'HR confirmed your balance.',
      format('%s days added to your %s balance. Applied.', trim_scale(v_manual), new.leave_kind), false, true, auth.uid());
    return null;
  end if;
  if r.id is null then
    raise exception 'This takes % day(s) from the % balance, so send it for the employee''s review first. Nothing was saved.',
      trim_scale(abs(v_manual)), initcap(new.leave_kind) using errcode = '42501';
  end if;
  if r.prepared_by = auth.uid() and not public.hr_correction_preparer_may_post(r.id) then
    raise exception 'This takes days away, so it waits for the employee to confirm it or for an independent reviewer. Nothing was saved.' using errcode = '42501', hint = 'correction_awaiting_employee';
  end if;
  if r.proposed_figure <> new.hr_figure or r.effective_date <> new.confirmed_through or r.difference <> v_manual or r.mode is distinct from new.mode then
    raise exception 'The balance or the figure is not what was sent for review (prepared: % through %, difference %). Reject that change and ask for it to be prepared again. Nothing was saved.',
      trim_scale(r.proposed_figure), r.effective_date, trim_scale(r.difference) using errcode = '40001';
  end if;
  update public.leave_balance_change_reviews
  set status = 'approved', decided_by = auth.uid(), decided_at = now(), confirmation_id = new.id, decision_note = 'Approved by confirming the same figure'
  where id = r.id;
  return null;
end;
$function$;


-- Working days AFTER p_from up to and including p_to on the company-local calendar. NULL = that calendar is missing, which is shown, never guessed.
create or replace function hr_working_days_between(p_country text, p_from timestamptz, p_to timestamptz) returns integer
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_from date := (p_from at time zone public.country_timezone(p_country))::date;
  v_to date := (p_to at time zone public.country_timezone(p_country))::date;
begin
  if v_to <= v_from then return 0; end if;
  if v_to - v_from > 400 then v_from := v_to - 400; end if;
  if public.leave_calendar_gap(p_country, v_from, v_to, 'annual') is not null then return null; end if;
  return (select count(*)::int from generate_series(v_from + 1, v_to, interval '1 day') d where public.recovery_is_scheduled_workday(p_country, d::date));
end;
$$;
revoke all on function hr_working_days_between(text, timestamptz, timestamptz) from public, anon, authenticated;

create or replace function _hr_remind_once(p_key text, p_users uuid[], p_type text, p_text text, p_ref jsonb) returns boolean
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  -- Nothing is marked as sent while there is nobody who could receive it (no account, or a deactivated one): the next run tries again.
  if not exists (select 1 from public.profiles pr where pr.id = any(p_users) and pr.is_active and pr.account_status <> 'deactivated') then return false; end if;
  insert into public.hr_reminder_log (key) values (p_key) on conflict do nothing;
  if not found then return false; end if;
  perform public._lc_notify(p_users, p_type, jsonb_build_object('key', p_key, 'text', p_text) || p_ref);
  return true;
end;
$$;
revoke all on function _hr_remind_once(text, uuid[], text, text, jsonb) from public, anon, authenticated;

-- One pass of reminders and overdue flags at the given time. Callable only by the database owner or the service role; NOT scheduled by this file.
-- Activation (a schedule that calls it) is a separate owner decision.
create or replace function hr_run_reminders(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  n record; a record;
  v_reminded int := 0; v_routed int := 0; v_nudged int := 0; v_flagged int := 0; v_unknown int := 0; v_failed int := 0;
  v_age int; v_who uuid[]; v_urgent boolean;
begin
  for n in select x.*, e.user_id, e.country_code from public.hr_correction_notices x join public.employees e on e.id = x.employee_id
            where x.status in ('awaiting_employee', 'needs_review', 'referred') and x.responded_at is null and (x.adverse or not x.effective) for update of x skip locked loop
    begin
    if n.reminded_at is null and p_now >= n.created_at + interval '48 hours' then
      -- Marked only when it was delivered: an unreachable recipient or a failed delivery is tried again on the next pass while the answer is outstanding.
      if public._hr_remind_once('notice48:' || n.id, array[n.user_id], 'correction_reminder', 'A change to your record is waiting for your answer.', jsonb_build_object('notice_id', n.id)) then
        update public.hr_correction_notices set reminded_at = p_now where id = n.id;
        v_reminded := v_reminded + 1;
      end if;
    end if;
    -- A change already in effect is never routed or held because nobody replied.
    if n.adverse and not n.effective and n.status = 'awaiting_employee' then
      -- Three whole working days of the employee's calendar have ENDED (today does not count until it is over).
      v_age := public.hr_working_days_between(n.country_code, n.created_at, p_now - interval '1 day');
      if v_age is null then v_unknown := v_unknown + 1;
      elsif v_age >= 3 then
        update public.hr_correction_notices set status = 'needs_review' where id = n.id;
        insert into public.hr_correction_events (notice_id, event, note) values (n.id, 'no_answer_routed', 'No answer after three working days. Silence is not agreement.');
        v_routed := v_routed + 1;
        n.status := 'needs_review';
      end if;
    end if;
    -- The independent-review message is likewise logged only once delivered (its own key, its own clock).
    if n.adverse and not n.effective and n.status = 'needs_review' then
      perform public._hr_remind_once('notice3d:' || n.id, array(select ur.user_id from public.user_roles ur where ur.role = 'hr_admin' and ur.revoked_at is null and ur.user_id <> n.prepared_by
          and (ur.company_id is null or ur.company_id = n.company_id)) || n.prepared_by, 'correction_needs_review', 'A correction has no answer and needs an independent review.', jsonb_build_object('notice_id', n.id));
    end if;
    exception when others then v_failed := v_failed + 1; raise warning 'reminder for correction % failed: %', n.id, sqlstate;
    end;
  end loop;

  for a in select ap.id, ap.approver_id, ap.created_at, ap.reviewer_basis, lr.id as request_id, lr.start_date, e.company_id, e.country_code
             from public.approvals ap join public.leave_requests lr on lr.id = ap.entity_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
             join public.employees e on e.id = lr.employee_id
            where ap.entity_type = 'leave_request' and ap.decision = 'pending' loop
    begin
    v_age := public.hr_working_days_between(a.country_code, a.created_at, p_now);
    -- urgent: leave about to start, or leave in a month whose payroll run is already open
    v_urgent := a.start_date <= (p_now at time zone public.country_timezone(a.country_code))::date + 2 or public._hr_leave_meets_payroll(a.request_id);
    if v_age is null then v_unknown := v_unknown + 1; end if;
    v_who := case when a.reviewer_basis = 'hr_final' then array(select h.user_id from public.leave_hr_final_holders(a.request_id) h) else array[a.approver_id] end;
    if coalesce(v_age, 0) >= 2 or (v_urgent and coalesce(v_age, 0) >= 1) then
      if public._hr_remind_once('step2:' || a.id || ':' || coalesce(a.approver_id::text, 'hr'), v_who, 'approval_reminder', 'A leave request is waiting for your decision.', jsonb_build_object('request_id', a.request_id)) then v_nudged := v_nudged + 1; end if;
    end if;
    if coalesce(v_age, 0) >= 4 or v_age is null or (v_urgent and coalesce(v_age, 0) >= 1) or not public._hr_step_has_reviewer(a.id) then
      if public._hr_remind_once('step4:' || a.id, array(select ur.user_id from public.user_roles ur where ur.role = 'hr_admin' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = a.company_id)),
           'approval_overdue', 'A leave decision is overdue and may need authorised cover.', jsonb_build_object('request_id', a.request_id)) then v_flagged := v_flagged + 1; end if;
    end if;
    exception when others then v_failed := v_failed + 1; raise warning 'reminder for approval % failed: %', a.id, sqlstate;
    end;
  end loop;
  for a in select ap.id, ap.approver_id, ap.created_at, ap.queue_roles, r.id as run_id, r.company_id, c.country_code, make_date(r.period_year, r.period_month, 1) as month
             from public.approvals ap join public.payroll_export_runs r on r.id = ap.entity_id and r.status::text in ('submitted', 'pending_approval')
             join public.companies c on c.id = r.company_id
            where ap.entity_type = 'payroll_export_run' and ap.decision = 'pending' loop
    begin
    v_age := public.hr_working_days_between(a.country_code, a.created_at, p_now);
    v_urgent := (p_now at time zone public.country_timezone(a.country_code))::date >= (a.month + interval '1 month')::date - 3;
    if v_age is null then v_unknown := v_unknown + 1; end if;
    if a.approver_id is not null and (coalesce(v_age, 0) >= 2 or (v_urgent and coalesce(v_age, 0) >= 1)) then
      if public._hr_remind_once('step2:' || a.id || ':' || a.approver_id::text, array[a.approver_id], 'approval_reminder', 'A payroll run is waiting for your decision.', jsonb_build_object('run_id', a.run_id)) then v_nudged := v_nudged + 1; end if;
    end if;
    if coalesce(v_age, 0) >= 4 or v_age is null or (v_urgent and coalesce(v_age, 0) >= 1) or not public._hr_step_has_reviewer(a.id) then
      if public._hr_remind_once('step4:' || a.id, array(select ur.user_id from public.user_roles ur where ur.role in ('finance', 'hr_admin') and ur.revoked_at is null and (ur.company_id is null or ur.company_id = a.company_id)),
           'approval_overdue', 'A payroll decision is overdue or urgent and may need authorised cover.', jsonb_build_object('run_id', a.run_id)) then v_flagged := v_flagged + 1; end if;
    end if;
    exception when others then v_failed := v_failed + 1; raise warning 'reminder for payroll approval % failed: %', a.id, sqlstate;
    end;
  end loop;
  return jsonb_build_object('employee_reminders', v_reminded, 'routed_for_review', v_routed, 'step_reminders', v_nudged, 'overdue_flags', v_flagged, 'calendar_unknown', v_unknown, 'failed', v_failed);
end;
$$;
revoke all on function hr_run_reminders(timestamptz) from public, anon, authenticated;
do $$ begin if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function hr_run_reminders(timestamptz) to service_role; end if; end $$;

-- Whether a pending step has anyone who can act on it now: a named, active account, a queue, or (HR's own decision) an eligible HR Admin.
create or replace function _hr_step_has_reviewer(p_approval_id uuid) returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case when a.reviewer_basis = 'hr_final' then exists (select 1 from public.leave_hr_final_holders(a.entity_id))
              when a.approver_id is not null then public.user_is_active(a.approver_id)
              else cardinality(coalesce(a.queue_roles::text[], '{}')) > 0 end
    from public.approvals a where a.id = p_approval_id
$$;
revoke all on function _hr_step_has_reviewer(uuid) from public, anon, authenticated;

create or replace function _hr_leave_meets_payroll(p_request_id uuid) returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select exists (select 1 from public.leave_requests q join public.employees e on e.id = q.employee_id
    join public.payroll_export_runs r on r.company_id = e.company_id and r.status::text in ('draft', 'submitted', 'pending_approval')
   where q.id = p_request_id and make_date(r.period_year, r.period_month, 1) <= q.end_date and (make_date(r.period_year, r.period_month, 1) + interval '1 month')::date > q.start_date)
$$;
revoke all on function _hr_leave_meets_payroll(uuid) from public, anon, authenticated;

-- What a responsible person has to look at now: a step or a held change that nobody will otherwise move, whether or not any reminder job runs. Read only:
-- it decides nothing, grants nothing and counts no day it cannot count. Ages run from when the step began. Names and dates only.
create or replace function hr_attention_items() returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  return (with leave_steps as (
    select lr.id as ref, btrim(e.first_name || ' ' || e.last_name) as who, e.country_code, e.company_id, ap.created_at as since, lr.start_date,
           public.hr_working_days_between(e.country_code, ap.created_at, now()) as age, public._hr_step_has_reviewer(ap.id) as staffed,
           (lr.start_date <= (now() at time zone public.country_timezone(e.country_code))::date + 2 or public._hr_leave_meets_payroll(lr.id)) as urgent,
           case when ap.reviewer_basis = 'hr_final' then 'HR' else coalesce(public.hr_person_name(ap.approver_id), 'No named reviewer') end as waiting_for
      from public.approvals ap
      join public.leave_requests lr on lr.id = ap.entity_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
      join public.employees e on e.id = lr.employee_id
     where ap.entity_type = 'leave_request' and ap.decision = 'pending' and public.has_role('hr_admin', e.company_id)
  ), pay_steps as (
    select r.id as ref, 'Payroll ' || to_char(make_date(r.period_year, r.period_month, 1), 'YYYY-MM') || ', ' || c.legal_name as who, c.country_code, c.id as company_id, ap.created_at as since,
           public.hr_working_days_between(c.country_code, ap.created_at, now()) as age, public._hr_step_has_reviewer(ap.id) as staffed,
           (now() at time zone public.country_timezone(c.country_code))::date >= (make_date(r.period_year, r.period_month, 1) + interval '1 month')::date - 3 as urgent,
           coalesce(public.hr_person_name(ap.approver_id), 'No named reviewer') as waiting_for
      from public.approvals ap
      join public.payroll_export_runs r on r.id = ap.entity_id and r.status::text in ('submitted', 'pending_approval')
      join public.companies c on c.id = r.company_id
     where ap.entity_type = 'payroll_export_run' and ap.decision = 'pending' and (public.has_role('hr_admin', c.id) or public.has_role('finance', c.id) or public.payroll_is_founder(c.id))
  ), items as (
    select 'leave' as kind, ref, who, since, age,
           case when age is null then 'calendar_missing' when not staffed then 'no_reviewer' when age >= 4 then 'overdue' when urgent then 'urgent' end as problem,
           country_code, waiting_for, start_date::text as date from leave_steps
    union all
    select 'payroll', ref, who, since, age,
           case when age is null then 'calendar_missing' when not staffed then 'no_reviewer' when age >= 4 then 'overdue' when urgent then 'urgent' end,
           country_code, waiting_for, null from pay_steps
    union all
    select 'record_change', n.id, btrim(e.first_name || ' ' || e.last_name), n.created_at, public.hr_working_days_between(e.country_code, n.created_at, now()),
           case when n.adverse and public.hr_working_days_between(e.country_code, n.created_at, now()) is null then 'calendar_missing'
                when n.status = 'awaiting_employee' and n.responded_at is null and (e.user_id is null or not public.user_is_active(e.user_id)) then 'no_reviewer' end,
           e.country_code, null, null
      from public.hr_correction_notices n join public.employees e on e.id = n.employee_id
     where not n.effective and n.status in ('awaiting_employee', 'needs_review', 'disputed', 'referred')
       and e.user_id is distinct from auth.uid() and public.has_role('hr_admin', e.company_id, e.country_code)
    union all
    select 'attendance_report', g.id, btrim(e.first_name || ' ' || e.last_name), g.created_at, public.hr_working_days_between(e.country_code, g.created_at, now()),
           case when g.reviewer_answered_at is null and r.reviewer is null then 'no_reviewer' end,
           e.country_code, case when g.reviewer_answered_at is null and r.reviewer is not null then public.hr_person_name(r.reviewer) else array_to_string(public._hr_gap_hr_names(e.id), ' or ') end, g.work_date::text
      from public.hr_attendance_gaps g join public.employees e on e.id = g.employee_id
      cross join lateral public._hr_attendance_gap_route(g.employee_id, g.work_date, g.project_id, g.work_mode) r
     where g.status in ('waiting_reviewer', 'waiting_hr') and e.user_id is distinct from auth.uid() and public.has_role('hr_admin', e.company_id, e.country_code)
  )
  select case when not public.pay_session_active() then '[]'::jsonb else
    coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'ref_id', ref, 'subject', who, 'since', since, 'working_days', age, 'problem', problem,
        'country', country_code, 'waiting_for', waiting_for, 'date', date) order by since, ref) from items where problem is not null), '[]'::jsonb) end);
end;
$$;
revoke all on function hr_attention_items() from public, anon;
grant execute on function hr_attention_items() to authenticated;

CREATE OR REPLACE FUNCTION public.lbcr_json(r leave_balance_change_reviews)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select jsonb_build_object(
    'id', r.id, 'employee_id', r.employee_id, 'source', r.source, 'leave_kind', r.leave_kind, 'leave_type_code', r.leave_type_code,
    'effective_date', r.effective_date, 'mode', r.mode, 'current_figure', r.current_figure, 'proposed_figure', r.proposed_figure,
    'difference', r.difference, 'request', r.request, 'leave_request_id', r.leave_request_id, 'reason', r.reason, 'reference', r.reference,
    'status', r.status, 'prepared_by', r.prepared_by, 'prepared_at', r.prepared_at,
    'prepared_by_name', (select p.full_name from public.profiles p where p.id = r.prepared_by),
    'decided_by', r.decided_by, 'decided_at', r.decided_at,
    'decided_by_name', (select p.full_name from public.profiles p where p.id = r.decided_by),
    'decision_note', r.decision_note,
    'viewer_is_preparer', r.prepared_by = auth.uid(),
    'preparer_may_post', r.status = 'waiting' and public.hr_correction_preparer_may_post(r.id),
    'viewer_is_employee', exists (select 1 from public.employees e where e.id = r.employee_id and e.user_id = auth.uid()),
    'advance_outstanding', case when r.leave_kind = 'annual' and r.current_figure < 0 then -r.current_figure else null end
  );
$function$;


drop trigger if exists hr_attendance_manual_notice on audit_log;
create trigger hr_attendance_manual_notice after insert on audit_log for each row when (new.table_name = 'attendance_register_correction') execute function hr_attendance_manual_notice();
drop trigger if exists hr_attendance_manual_notice on attendance_session_corrections;
create trigger hr_attendance_manual_notice after insert on attendance_session_corrections for each row execute function hr_attendance_manual_notice();
drop trigger if exists hr_attendance_manual_notice_insert on attendance_sessions;
create trigger hr_attendance_manual_notice_insert after insert on attendance_sessions for each row execute function hr_attendance_manual_notice();
drop trigger if exists hr_attendance_manual_notice_close on attendance_sessions;
create trigger hr_attendance_manual_notice_close after update of hr_closed_at on attendance_sessions for each row when (old.hr_closed_at is null and new.hr_closed_at is not null) execute function hr_attendance_manual_notice();


-- Changes that were already waiting for a second HR Admin: ask the employee. No answer is assumed, and the old reviewer route still works.
do $$
declare r record;
begin
  for r in select * from leave_balance_change_reviews x where x.status = 'waiting'
            and not exists (select 1 from hr_correction_notices n where n.kind = 'leave_balance' and n.subject_id = x.id) loop
    perform _hr_notice_add(r.employee_id, 'leave_balance', r.id, jsonb_build_object('days', r.current_figure, 'balance', r.leave_type_code),
      jsonb_build_object('days', r.proposed_figure, 'balance', r.leave_type_code, 'from', r.effective_date), r.reason,
      format('%s days %s your %s balance. Not applied yet.', trim_scale(abs(r.difference)), case when r.difference > 0 then 'added to' else 'taken from' end, r.leave_type_code),
      r.difference < 0, false, r.prepared_by);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------
-- Decision 3, attendance: a change that could lose pay or days stays PROPOSED. The register entry, session times, Recovery and every reader keep the earlier
-- value until the employee confirms that exact revision or an independent reviewer clears it, and HR then applies it. A first entry is not a correction.
-- Forward recovery: correction_employee_review = false stops NEW holds; a proposal already waiting still needs confirmation or review (nothing held is applied
-- or dropped by switching off).
create table if not exists hr_attendance_changes (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id),
  company_id uuid not null references companies(id),
  kind text not null check (kind in ('first', 'register', 'delete', 'session')),
  target_id uuid not null,          -- the attendance record, the session, or (first: no record yet) a fixed id for the employee and date
  work_date date not null,
  payload jsonb not null default '{}'::jsonb,
  before_values jsonb not null,
  reason text not null,
  prepared_by uuid not null references auth.users(id),
  status text not null default 'waiting' check (status in ('waiting', 'applied', 'declined', 'withdrawn')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id)
);
create unique index if not exists uq_hr_attendance_changes_open on hr_attendance_changes (kind, target_id) where status = 'waiting';
alter table hr_attendance_changes enable row level security;
revoke all on table hr_attendance_changes from public, anon, authenticated;

create or replace function _hr_att_adverse(o_status text, o_hours numeric, n_status text, n_hours numeric) returns boolean
language sql immutable set search_path = public as $$
  select case
    when o_status = 'not_recorded' and o_hours is null then false
    when o_status is not distinct from n_status then o_hours is not null and (n_hours is null or n_hours < o_hours)
    when o_status in ('absent', 'not_recorded') and n_status in ('present', 'partial_day') then o_hours is not null and coalesce(n_hours, 0) < o_hours
    when o_status = 'partial_day' and n_status = 'present' then o_hours is not null and n_hours is not null and n_hours < o_hours
    else true
  end
$$;

-- The assigned site lead or project manager for a day the person was on a site crew; NULL when there was no site assignment.
create or replace function _hr_att_site_project(p_employee uuid, p_date date) returns uuid
language sql stable security definer set search_path = public as $$
  select i.project_id from employees e join proj_site_crew c on c.user_id = e.user_id join proj_plan_items i on i.id = c.plan_item_id
   where e.id = p_employee and p_date between coalesce(i.start_date, i.starts_at::date) and coalesce(i.end_date, i.ends_at::date, i.start_date, i.starts_at::date)
   order by i.project_id limit 1
$$;
revoke all on function _hr_att_site_project(uuid, date) from public, anon, authenticated;

create or replace function _hr_att_site_reviewer(p_employee uuid, p_date date) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v_project uuid := _hr_att_site_project(p_employee, p_date); v_who uuid;
begin
  if v_project is null then return null; end if;
  select r.reviewer into v_who from _hr_attendance_gap_route(p_employee, p_date, v_project, 'site_work') r;
  return v_who;
end $$;
revoke all on function _hr_att_site_reviewer(uuid, date) from public, anon, authenticated;

-- A FIRST entry for a day (nothing stored, or a blank "not recorded" row). NULL only when the records show it takes nothing away; otherwise the
-- plain reason it could, or why that cannot be told. A missing record is never read as absence, and a rest day is not an absence.
create or replace function _hr_att_first_risk(p_employee uuid, p_date date, p_status text, p_hours numeric) returns text
language plpgsql stable security definer set search_path = public as $$
declare e employees%rowtype; v_clock numeric; v_sessions int; v_full boolean; v_half boolean; v_site boolean;
begin
  select * into e from employees where id = p_employee;
  select count(*), coalesce(sum(extract(epoch from (s.clock_out_at - s.clock_in_at)) / 3600), 0) into v_sessions, v_clock
    from attendance_sessions s where s.employee_id = p_employee and (s.clock_in_at at time zone country_timezone(e.country_code))::date = p_date;
  if p_status = 'present' then
    if p_hours is not null and p_hours = 0 then return 'No working time would be recorded.'; end if;
    if p_hours is not null and p_hours < v_clock - 0.25 then return 'The hours are less than the clock records show.'; end if;
    return null;
  end if;
  if p_status is null or p_status = 'not_recorded' then
    return case when p_hours is null and v_sessions = 0 then null else 'The entry would not show the time worked.' end;
  end if;
  if v_sessions > 0 then return 'Clock records show work on this day.'; end if;
  v_site := _hr_att_site_project(p_employee, p_date) is not null;
  select coalesce(bool_or(not ((q.start_date = p_date and q.half_day_start) or (least(q.end_date, q.employment_ended_on) = p_date and leave_effective_half_end(q)))), false),
         coalesce(bool_or((q.start_date = p_date and q.half_day_start) or (least(q.end_date, q.employment_ended_on) = p_date and leave_effective_half_end(q))), false)
    into v_full, v_half
    from leave_requests q where q.employee_id = p_employee and q.status = 'approved' and q.deleted_at is null and leave_effective_range(q.start_date, q.end_date, q.employment_ended_on) @> p_date;
  if p_status = 'partial_day' then
    if v_half and not v_site and coalesce(p_hours, 0) > 0 then return null; end if;
    return 'A partial day can mean less paid time or entitlement.';
  end if;
  if v_full then return null; end if;
  if p_status = 'leave' then return 'No approved leave covers the whole day.'; end if;
  if v_site then return 'The person was assigned to site work that day.'; end if;
  if leave_calendar_year_state(e.country_code, extract(year from p_date)::int) <> 'confirmed' then return 'The working calendar for this date is not confirmed.'; end if;
  if not recovery_is_scheduled_workday(e.country_code, p_date) then return null; end if;
  return 'It is a scheduled working day with no approved leave.';
end $$;
revoke all on function _hr_att_first_risk(uuid, date, text, numeric) from public, anon, authenticated;

-- The boundary for every route (register, delete, session correction, a direct table write, or any other function): an adverse change to an existing entry
-- made by hand is refused unless it is the application of an agreed proposal. Not security definer: current_user tells a direct table write apart.
create or replace function hr_attendance_hold_guard() returns trigger language plpgsql set search_path = public as $$
declare v_adverse boolean; v_blank boolean;
begin
  if auth.uid() is null or not hr_integrity_enabled('correction_employee_review') or coalesce(current_setting('enginious.apply_attendance', true), '') = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_table_name = 'attendance_records' and tg_op = 'INSERT' then
    -- an insert that will turn into an update is judged by the update
    if not (new.source = 'manual' or current_user = 'authenticated') or exists (select 1 from attendance_records a where a.employee_id = new.employee_id and a.work_date = new.work_date) then return new; end if;
    v_blank := true;
  elsif tg_table_name = 'attendance_records' and tg_op = 'UPDATE' then
    v_blank := (new.source = 'manual' or current_user = 'authenticated') and old.status = 'not_recorded' and old.hours_worked is null;
  else
    v_blank := false;
  end if;
  if v_blank then
    -- a direct table write may only add an entry that cannot take anything away; the functions can also check the leave, clock and calendar records
    if current_user = 'authenticated' then v_adverse := new.status in ('absent', 'partial_day', 'leave');
    else
      v_adverse := _hr_att_first_risk(new.employee_id, new.work_date, new.status, new.hours_worked) is not null;
      if not v_adverse and new.status = 'absent' and length(btrim(coalesce(current_setting('enginious.attendance_reason', true), ''))) < 3 then
        raise exception 'Give the reason for recording an absence. Nothing was saved.' using errcode = '23514', hint = 'attendance_reason_needed';
      end if;
    end if;
  elsif tg_table_name = 'attendance_sessions' then
    v_adverse := to_jsonb(old) ->> 'status' = 'closed' and ((to_jsonb(new) ->> 'clock_in_at')::timestamptz > (to_jsonb(old) ->> 'clock_in_at')::timestamptz
      or (to_jsonb(new) ->> 'clock_out_at')::timestamptz < (to_jsonb(old) ->> 'clock_out_at')::timestamptz);
  elsif tg_op = 'DELETE' then
    -- a self-clock row removed by the automatic presence cleanup is not a hand change; removing one on request is checked in delete_attendance_record
    v_adverse := (old.source is distinct from 'self_clock' or current_user = 'authenticated') and not (old.status = 'not_recorded' and old.hours_worked is null);
  else
    v_adverse := (new.source = 'manual' or current_user = 'authenticated') and _hr_att_adverse(old.status, old.hours_worked, new.status, new.hours_worked);
  end if;
  if v_adverse then
    raise exception 'This change could cost pay or days, so it has to be sent for the employee''s review. Nothing was changed.' using errcode = '42501', hint = 'attendance_change_needs_review';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists hr_attendance_hold_guard on attendance_records;
create trigger hr_attendance_hold_guard before insert or update or delete on attendance_records for each row execute function hr_attendance_hold_guard();
drop trigger if exists hr_attendance_hold_guard on attendance_sessions;
create trigger hr_attendance_hold_guard before update of clock_in_at, clock_out_at on attendance_sessions for each row execute function hr_attendance_hold_guard();
grant execute on function _hr_att_adverse(text, numeric, text, numeric) to authenticated;

create or replace function hr_attendance_first_absence_notice() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not hr_integrity_enabled('correction_employee_review') or coalesce(current_setting('enginious.apply_attendance', true), '') = 'on' then return null; end if;
  if tg_op = 'UPDATE' then
    if not (old.status = 'not_recorded' and old.hours_worked is null) then return null; end if;
  end if;
  if exists (select 1 from employees e where e.id = new.employee_id and e.user_id = auth.uid()) then return null; end if;
  perform _hr_notice_add(new.employee_id, 'attendance', new.id, jsonb_build_object('status', 'no record'), jsonb_build_object('status', 'absent', 'date', new.work_date),
    btrim(coalesce(current_setting('enginious.attendance_reason', true), '')),
    'You were recorded as absent on ' || new.work_date || '. There was no entry before. The records show no pay or days are affected. It is in effect.', false, true, auth.uid());
  return null;
end $$;
revoke all on function hr_attendance_first_absence_notice() from public, anon, authenticated;
drop trigger if exists hr_attendance_first_absence_notice on attendance_records;
create trigger hr_attendance_first_absence_notice after insert or update on attendance_records for each row when (new.status = 'absent' and new.source = 'manual') execute function hr_attendance_first_absence_notice();

-- What the target looks like now, for the stale check. NULL = it no longer exists.
create or replace function _hr_att_current(p_kind text, p_target uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when p_kind = 'session' then
    (select jsonb_build_object('clock_in', s.clock_in_at, 'clock_out', s.clock_out_at) from attendance_sessions s where s.id = p_target)
  else (select jsonb_build_object('status', r.status, 'hours', r.hours_worked, 'work_mode', r.work_mode) from attendance_records r where r.id = p_target) end
$$;
revoke all on function _hr_att_current(text, uuid) from public, anon, authenticated;

-- Run the real change (all its own rules apply). Used to apply, and as a rolled-back rehearsal when proposing.
create or replace function _hr_att_perform(c hr_attendance_changes) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('enginious.apply_attendance', 'on', true);
  if c.kind in ('register', 'first') then
    perform * from record_attendance_register(c.work_date, jsonb_build_array(c.payload));
  elsif c.kind = 'delete' then
    perform delete_attendance_record(c.target_id);
  else
    perform hr_correct_attendance_session(c.target_id, (c.payload ->> 'clock_in')::timestamptz, (c.payload ->> 'clock_out')::timestamptz, c.reason);
  end if;
  perform set_config('enginious.apply_attendance', '', true);
end $$;
revoke all on function _hr_att_perform(hr_attendance_changes) from public, anon, authenticated;

-- One open proposal per record. Different terms are a new revision of the same request (a fresh answer is needed); the same terms again change nothing.
create or replace function _hr_att_propose(p_employee uuid, p_kind text, p_target uuid, p_date date, p_payload jsonb, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare c hr_attendance_changes%rowtype; e employees%rowtype; v_new jsonb; v_effect text; v_before jsonb;
begin
  select * into e from employees where id = p_employee;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give the reason for changing an existing attendance entry. Nothing was saved.' using errcode = '23514', hint = 'attendance_reason_needed'; end if;
  if e.user_id = auth.uid() then raise exception 'Nobody changes their own attendance. Another HR Admin does it.' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('attendance_change:' || p_target::text));
  select * into c from hr_attendance_changes where kind = p_kind and target_id = p_target and status = 'waiting' for update;
  v_before := case when p_kind = 'first' then jsonb_build_object('status', 'no record') else _hr_att_current(p_kind, p_target) end;
  -- A true retry: the same figures, the same reason, against the same entry. Anything else is a new revision that needs a fresh answer.
  if c.id is not null and jsonb_strip_nulls(c.payload - 'reason') = jsonb_strip_nulls(p_payload - 'reason') and btrim(c.reason) = btrim(p_reason)
     and c.before_values = v_before then return c.id; end if;
  if c.id is null then
    insert into hr_attendance_changes (employee_id, company_id, kind, target_id, work_date, payload, before_values, reason, prepared_by)
      values (p_employee, e.company_id, p_kind, p_target, p_date, p_payload, v_before, btrim(p_reason), auth.uid()) returning * into c;
  else
    update hr_attendance_changes set payload = p_payload, before_values = v_before, reason = btrim(p_reason), prepared_by = auth.uid() where id = c.id returning * into c;
  end if;
  -- rehearse the change and roll it back, so a proposal that could never be applied is refused now
  begin
    perform _hr_att_perform(c);
    raise exception 'rehearsal' using errcode = 'RA001';
  exception when sqlstate 'RA001' then null;
  end;
  perform set_config('enginious.apply_attendance', '', true);
  v_new := case p_kind when 'delete' then jsonb_build_object('removed', true) when 'register' then jsonb_build_object('status', p_payload ->> 'status', 'hours', p_payload -> 'hours_worked', 'work_mode', p_payload ->> 'work_mode')
                      when 'first' then jsonb_build_object('status', p_payload ->> 'status', 'hours', p_payload -> 'hours_worked', 'work_mode', p_payload ->> 'work_mode', 'date', p_date) else p_payload end;
  v_effect := case p_kind when 'delete' then 'Your attendance entry for ' || p_date || ' would be removed.'
                          when 'first' then 'You would be recorded as ' || replace(p_payload ->> 'status', '_', ' ') || coalesce(' ' || nullif(p_payload ->> 'hours_worked', '') || ' h', '') || ' on ' || p_date || '. There is no entry now. '
                                               || coalesce(_hr_att_first_risk(p_employee, p_date, p_payload ->> 'status', nullif(p_payload ->> 'hours_worked', '')::numeric), '')
                          when 'register' then 'Your attendance for ' || p_date || ' would change from ' || coalesce(c.before_values ->> 'status', 'not recorded') || coalesce(' ' || (c.before_values ->> 'hours') || ' h', '')
                                               || ' to ' || coalesce(p_payload ->> 'status', 'not recorded') || coalesce(' ' || nullif(p_payload ->> 'hours_worked', '') || ' h', '') || '.'
                          else 'Your clock times for ' || p_date || ' would be shortened or moved.' end
              || ' Not applied yet; pay and days stay as they are.';
  perform _hr_notice_add(p_employee, 'attendance', c.id, c.before_values, v_new, c.reason, v_effect, true, false, auth.uid());
  return c.id;
end $$;
revoke all on function _hr_att_propose(uuid, text, uuid, date, jsonb, text) from public, anon, authenticated;

-- The register: routine rows are saved as before; a row that could lose pay or days becomes a proposal. Each row says which happened.
create or replace function hr_record_attendance_register_reviewed(p_work_date date, p_rows jsonb)
returns table(attendance_employee_id uuid, held boolean, credited boolean, reversed boolean, needs_policy_review boolean, unchanged boolean)
language plpgsql security definer set search_path = public as $$
declare v_row jsonb; v_old attendance_records%rowtype; v_company uuid; v_country text; r record; v_blank boolean; v_hold boolean;
begin
  if not session_account_active() then raise exception 'This account is not active.' using errcode = '42501'; end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    attendance_employee_id := (v_row ->> 'employee_id')::uuid;
    select company_id, country_code into v_company, v_country from employees where id = attendance_employee_id;
    if v_company is null or not has_role('hr_admin', v_company) then raise exception 'Only HR Admin may record attendance for this employee' using errcode = '42501'; end if;
    select * into v_old from attendance_records a where a.employee_id = attendance_employee_id and a.work_date = p_work_date;
    v_blank := v_old.id is null or (v_old.status = 'not_recorded' and v_old.hours_worked is null);
    v_hold := false;
    if hr_integrity_enabled('correction_employee_review') then
      if v_blank then v_hold := _hr_att_first_risk(attendance_employee_id, p_work_date, v_row ->> 'status', nullif(v_row ->> 'hours_worked', '')::numeric) is not null;
      else v_hold := _hr_att_adverse(v_old.status, v_old.hours_worked, v_row ->> 'status', nullif(v_row ->> 'hours_worked', '')::numeric);
      end if;
    end if;
    if v_hold then
      perform _hr_att_propose(attendance_employee_id, case when v_old.id is null then 'first' else 'register' end,
        coalesce(v_old.id, md5(attendance_employee_id::text || ':' || p_work_date::text)::uuid), p_work_date, v_row, v_row ->> 'reason');
      held := true; credited := false; reversed := false; needs_policy_review := false; unchanged := false;
    else
      perform set_config('enginious.attendance_reason', coalesce(v_row ->> 'reason', ''), true);
      select * into r from record_attendance_register(p_work_date, jsonb_build_array(v_row));
      held := false; credited := r.credited; reversed := r.reversed; needs_policy_review := r.needs_policy_review; unchanged := r.unchanged;
    end if;
    return next;
  end loop;
end $$;

create or replace function hr_remove_attendance_reviewed(p_record_id uuid, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare a attendance_records%rowtype; v_company uuid;
begin
  select * into a from attendance_records where id = p_record_id;
  select company_id into v_company from employees where id = a.employee_id;
  if a.id is null or not session_account_active() or not has_role('hr_admin', v_company) then raise exception 'Only HR Admin may delete an attendance record' using errcode = '42501'; end if;
  if hr_integrity_enabled('correction_employee_review') and not (a.status = 'not_recorded' and a.hours_worked is null) then
    perform _hr_att_propose(a.employee_id, 'delete', a.id, a.work_date, '{}'::jsonb, p_reason);
    return 'held';
  end if;
  perform delete_attendance_record(p_record_id);
  return 'removed';
end $$;

create or replace function hr_correct_attendance_reviewed(p_session_id uuid, p_clock_in_at timestamptz, p_clock_out_at timestamptz, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare s attendance_sessions%rowtype; v_company uuid; v_country text;
begin
  select * into s from attendance_sessions where id = p_session_id;
  select company_id, country_code into v_company, v_country from employees where id = s.employee_id;
  if s.id is null or not session_account_active() or not has_role('hr_admin', v_company) then raise exception 'Only HR Admin may correct attendance.' using errcode = '42501'; end if;
  if hr_integrity_enabled('correction_employee_review') and s.status = 'closed' and (p_clock_in_at > s.clock_in_at or p_clock_out_at < s.clock_out_at) then
    perform _hr_att_propose(s.employee_id, 'session', s.id, (s.clock_in_at at time zone country_timezone(v_country))::date,
      jsonb_build_object('clock_in', p_clock_in_at, 'clock_out', p_clock_out_at), p_reason);
    return 'held';
  end if;
  perform hr_correct_attendance_session(p_session_id, p_clock_in_at, p_clock_out_at, p_reason);
  return 'applied';
end $$;

-- HR applies an agreed proposal, once, only for the revision that was on screen, that the employee confirmed or a reviewer cleared, and only if the
-- entry has not changed since. The earlier one-argument forms are dropped: they named no revision.
drop function if exists hr_attendance_change_apply(uuid);
drop function if exists hr_attendance_change_withdraw(uuid);
create or replace function hr_attendance_change_apply(p_change_id uuid, p_notice_id uuid, p_revision integer) returns text
language plpgsql security definer set search_path = public as $$
declare c hr_attendance_changes%rowtype; e employees%rowtype; n hr_correction_notices%rowtype;
begin
  select * into c from hr_attendance_changes where id = p_change_id for update;
  select * into e from employees where id = c.employee_id;
  if c.id is null or not session_account_active() or not has_role('hr_admin', e.company_id, e.country_code) or e.user_id = auth.uid() then
    raise exception 'Only an HR Admin, not the employee, applies this.' using errcode = '42501';
  end if;
  select * into n from hr_correction_notices where kind = 'attendance' and subject_id = c.id order by revision desc limit 1 for update;
  if p_notice_id is null or p_revision is null or n.id is distinct from p_notice_id or n.revision is distinct from p_revision then
    raise exception 'This proposal changed after you opened it. Reload and review the latest version. Nothing was changed.' using errcode = 'P0001', hint = 'notice_revision_changed';
  end if;
  if c.status = 'applied' then return 'applied'; end if;
  if c.status <> 'waiting' then raise exception 'This proposal is no longer open. Reload the page.' using errcode = '55000', hint = 'notice_revision_changed'; end if;
  if n.status not in ('confirmed', 'cleared') then
    raise exception 'The employee has not confirmed this and no reviewer has cleared it. Nothing was changed.' using errcode = '42501', hint = 'correction_awaiting_employee';
  end if;
  if (c.kind = 'first' and exists (select 1 from attendance_records a where a.employee_id = c.employee_id and a.work_date = c.work_date))
     or (c.kind <> 'first' and _hr_att_current(c.kind, c.target_id) is distinct from c.before_values) then
    raise exception 'The attendance entry changed after this was proposed. Propose it again. Nothing was changed.' using errcode = '55000', hint = 'attendance_change_stale';
  end if;
  update hr_attendance_changes set status = 'applied', decided_at = now(), decided_by = auth.uid() where id = c.id;
  perform _hr_att_perform(c);
  update hr_correction_notices set effective = true, effect = replace(effect, 'Not applied yet; pay and days stay as they are.', 'Applied.') where id = n.id;
  insert into hr_correction_events (notice_id, event, actor_id) values (n.id, 'applied', auth.uid());
  perform _lc_notify(array[e.user_id], 'correction_outcome', jsonb_build_object('key', n.id || ':applied', 'notice_id', n.id, 'text', 'An agreed correction to your record was applied.'));
  return 'applied';
end $$;

-- Upheld concern or withdrawal closes the proposal; the record never moved.
create or replace function hr_attendance_change_close() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'attendance' and new.status = 'upheld' and old.status <> 'upheld' then
    update hr_attendance_changes set status = 'declined', decided_at = now(), decided_by = new.resolved_by where id = new.subject_id and status = 'waiting';
  end if;
  return null;
end $$;
drop trigger if exists hr_attendance_change_close on hr_correction_notices;
create trigger hr_attendance_change_close after update of status on hr_correction_notices for each row execute function hr_attendance_change_close();

create or replace function hr_attendance_change_withdraw(p_change_id uuid, p_notice_id uuid, p_revision integer) returns text
language plpgsql security definer set search_path = public as $$
declare c hr_attendance_changes%rowtype; e employees%rowtype; n hr_correction_notices%rowtype;
begin
  select * into c from hr_attendance_changes where id = p_change_id for update;
  select * into e from employees where id = c.employee_id;
  if c.id is null or not session_account_active() or not has_role('hr_admin', e.company_id, e.country_code) or e.user_id = auth.uid() then
    raise exception 'Only an HR Admin, not the employee, withdraws this.' using errcode = '42501';
  end if;
  select * into n from hr_correction_notices where kind = 'attendance' and subject_id = c.id order by revision desc limit 1 for update;
  if p_notice_id is null or p_revision is null or n.id is distinct from p_notice_id or n.revision is distinct from p_revision then
    raise exception 'This proposal changed after you opened it. Reload and review the latest version. Nothing was changed.' using errcode = 'P0001', hint = 'notice_revision_changed';
  end if;
  if c.status = 'withdrawn' then return 'withdrawn'; end if;
  -- Only a change that was never applied; the record it would have changed is left exactly as it is now.
  if c.status <> 'waiting' then raise exception 'This proposal is no longer open. Reload the page.' using errcode = '55000', hint = 'notice_revision_changed'; end if;
  update hr_attendance_changes set status = 'withdrawn', decided_at = now(), decided_by = auth.uid() where id = c.id;
  update hr_correction_notices set status = 'withdrawn', resolved_at = now() where kind = 'attendance' and subject_id = c.id and status <> 'withdrawn';
  insert into hr_correction_events (notice_id, event, actor_id) values (n.id, 'withdrawn', auth.uid());
  return 'withdrawn';
end $$;

-- The line manager (facts) or Finance (amounts) adds what they know to a disputed or unanswered item. It decides nothing.
create or replace function hr_correction_add_facts(p_notice_id uuid, p_revision integer, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare n hr_correction_notices%rowtype; e employees%rowtype;
begin
  select * into n from hr_correction_notices where id = p_notice_id for update;
  select * into e from employees where id = n.employee_id;
  if n.id is null or not pay_session_active() or e.user_id = auth.uid() or n.status not in ('disputed', 'needs_review', 'referred')
     or not (exists (select 1 from employees m where m.id = e.manager_id and m.user_id = auth.uid()) or has_role('finance', e.company_id)
             or coalesce(_hr_att_site_reviewer(e.id, (select c.work_date from hr_attendance_changes c where c.id = n.subject_id)) = auth.uid(), false)) then
    raise exception 'This item was not found, or you are not asked for facts on it.' using errcode = '42501';
  end if;
  if p_revision is distinct from n.revision then raise exception 'This item changed after you opened it. Reload it.' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p_note, ''))) not between 3 and 1000 then raise exception 'Write the facts you know.' using errcode = '23514'; end if;
  insert into hr_correction_events (notice_id, event, note, actor_id) values (n.id, 'facts', btrim(p_note), auth.uid());
end $$;

do $$
declare f text;
begin
  foreach f in array array['hr_record_attendance_register_reviewed(date, jsonb)', 'hr_remove_attendance_reviewed(uuid, text)', 'hr_correct_attendance_reviewed(uuid, timestamptz, timestamptz, text)',
    'hr_attendance_change_apply(uuid, uuid, integer)', 'hr_attendance_change_withdraw(uuid, uuid, integer)', 'hr_correction_add_facts(uuid, integer, text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  execute 'revoke all on function hr_attendance_change_close() from public, anon, authenticated';
end $$;

CREATE OR REPLACE FUNCTION public.delete_attendance_record(p_record_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_employee_id uuid;
  v_company_id uuid;
  v_was_credited comp_day_ledger%rowtype;
  v_has_recovery_request boolean;
begin
  select employee_id into v_employee_id from attendance_records where id = p_record_id;
  if v_employee_id is null then
    raise exception 'Attendance record not found';
  end if;

  select company_id into v_company_id from employees where id = v_employee_id;
  if not has_role('hr_admin', v_company_id) then
    raise exception 'Only HR Admin may delete an attendance record';
  end if;

  select exists(select 1 from recovery_credit_requests where attendance_record_id = p_record_id) into v_has_recovery_request;
  if v_has_recovery_request then
    raise exception 'This attendance record has a recovery credit request on file (submitted, approved, or otherwise) and cannot be deleted, to preserve that workflow''s history. Correct the day''s status instead (e.g. mark it absent) via the attendance register — that cancels a pending request or reverses an approved credit in place, without deleting anything.';
  end if;

  if hr_integrity_enabled('correction_employee_review') and coalesce(current_setting('enginious.apply_attendance', true), '') <> 'on'
     and exists (select 1 from attendance_records r where r.id = p_record_id and not (r.status = 'not_recorded' and r.hours_worked is null)) then
    raise exception 'This change could cost pay or days, so it has to be sent for the employee''s review. Nothing was changed.' using errcode = '42501', hint = 'attendance_change_needs_review';
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_employee_id::text));

  select cl.* into v_was_credited from comp_day_ledger cl
  where cl.reference_type = 'attendance_record' and cl.reference_id = p_record_id and cl.entry_type = 'earned'
    and not exists (select 1 from comp_day_ledger r where r.reversal_of_id = cl.id);

  if v_was_credited.id is not null then
    insert into comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, reversal_of_id, created_by)
    values (v_was_credited.employee_id, current_date, 'reversal', -v_was_credited.days, 'holiday_worked', 'attendance_record', p_record_id, v_was_credited.id, auth.uid());
  end if;

  delete from attendance_records where id = p_record_id;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------------------------------------------------------
-- Decision 2: missing attendance. The employee reports it; the person who led that work on that date (else the Project Manager, or the line manager for ordinary
-- work) confirms the facts; HR records it once through the existing hr_add_missing_attendance safeguards. A confirmation records nothing and gives no project access.
create table if not exists hr_attendance_gaps (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id),
  work_date date not null,
  from_time time not null,
  to_time time not null,
  work_mode text not null check (work_mode in ('office', 'wfh', 'site_work', 'client_meeting', 'business_travel')),
  project_id uuid references proj_projects(id),
  facts text not null check (length(btrim(facts)) between 3 and 1000),
  reviewer_id uuid references auth.users(id),
  reviewer_role text not null check (reviewer_role in ('site_lead', 'project_manager', 'line_manager', 'hr')),
  route_note text,
  status text not null check (status in ('waiting_reviewer', 'waiting_hr', 'recorded', 'declined')),
  reviewer_answer text,
  reviewer_answered_by uuid references auth.users(id),
  reviewer_answered_at timestamptz,
  resolution_note text,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  session_id uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists uq_hr_attendance_gaps_open on hr_attendance_gaps (employee_id, work_date) where status in ('waiting_reviewer', 'waiting_hr', 'recorded');
alter table hr_attendance_gaps enable row level security;
revoke all on table hr_attendance_gaps from public, anon, authenticated;

-- May this account act for someone now: an active, not deactivated sign-in that does not belong to an ended or removed employee.
create or replace function _hr_gap_can_act(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and exists (select 1 from profiles p where p.id = p_user and p.is_active and p.account_status <> 'deactivated')
     and not exists (select 1 from employees x where x.user_id = p_user and (x.employment_status = 'terminated' or x.deleted_at is not null))
$$;
revoke all on function _hr_gap_can_act(uuid) from public, anon, authenticated;

-- Who confirms the facts, by the TYPE of work and the assignment on that date. Ordinary work: the line manager, even when a project is named. Site work:
-- the site lead assigned for that date (any team), otherwise that project's Project Manager. Never the applicant. No eligible person, or more than one
-- lead, is a stated fallback to HR.
drop function if exists _hr_attendance_gap_route(uuid, date, uuid);
create or replace function _hr_attendance_gap_route(p_employee uuid, p_date date, p_project uuid, p_work_mode text, out reviewer uuid, out reviewer_role text, out note text)
language plpgsql stable security definer set search_path = public as $$
declare e employees%rowtype; v_leads uuid[]; v_pm uuid;
begin
  select * into e from employees where id = p_employee;
  if p_work_mode is distinct from 'site_work' or p_project is null then
    select m.user_id into reviewer from employees m
     where m.id = e.manager_id and m.deleted_at is null and m.employment_status = 'active' and m.user_id is distinct from e.user_id and _hr_gap_can_act(m.user_id);
    reviewer_role := 'line_manager';
    if reviewer is null then note := 'No line manager can confirm this: none is recorded, or they cannot sign in.'; end if;
  else
    select array_agg(distinct i.owner_id) into v_leads
      from proj_plan_items i join proj_site_crew c on c.plan_item_id = i.id and c.user_id = e.user_id
     where i.project_id = p_project and i.owner_id is not null and i.owner_id is distinct from e.user_id
       and p_date between coalesce(i.start_date, i.starts_at::date) and coalesce(i.end_date, i.ends_at::date, i.start_date, i.starts_at::date);
    select array_agg(l) into v_leads from unnest(v_leads) l where _hr_gap_can_act(l);
    if cardinality(v_leads) = 1 then
      reviewer := v_leads[1]; reviewer_role := 'site_lead';
    elsif cardinality(v_leads) > 1 then
      note := 'More than one site lead is assigned for that date.';
    else
      select pm_user_id into v_pm from proj_projects where id = p_project;
      if v_pm is distinct from e.user_id and _hr_gap_can_act(v_pm) then reviewer := v_pm; reviewer_role := 'project_manager';
      else note := 'No site lead or Project Manager can confirm that work: none is assigned, they cannot sign in, or it is the person reporting.'; end if;
    end if;
  end if;
  if reviewer is null then reviewer_role := 'hr'; end if;
end $$;
revoke all on function _hr_attendance_gap_route(uuid, date, uuid, text) from public, anon, authenticated;

-- The result says whether a new report was made (replayed = false) or the identical one already stored was returned.
drop function if exists hr_attendance_gap_report(date, time, time, text, uuid, text);
create or replace function hr_attendance_gap_report(p_work_date date, p_from time, p_to time, p_work_mode text, p_project_id uuid, p_facts text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_emp uuid := current_employee_id(); e employees%rowtype; r record; v_id uuid; v_today date; g hr_attendance_gaps%rowtype;
begin
  if v_emp is null then raise exception 'Only a signed-in employee reports their own missing attendance.' using errcode = '42501'; end if;
  select * into e from employees where id = v_emp;
  v_today := (now() at time zone country_timezone(e.country_code))::date;
  if p_work_date is null or p_work_date > v_today then raise exception 'Choose a date that has happened.' using errcode = '22023'; end if;
  if p_from is null or p_to is null or p_from = p_to then raise exception 'Give the start and finish times.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_facts, ''))) < 3 then raise exception 'Say what you were working on.' using errcode = '23514'; end if;
  if p_work_mode = 'site_work' and p_project_id is null then raise exception 'Choose the project for site work.' using errcode = '23514'; end if;
  if p_project_id is not null and not exists (select 1 from proj_projects p where p.id = p_project_id and p.company_id = e.company_id) then
    raise exception 'That project is not in your company.' using errcode = '42501';
  end if;
  select * into r from _hr_attendance_gap_route(v_emp, p_work_date, p_project_id, p_work_mode);
  begin
    insert into hr_attendance_gaps (employee_id, work_date, from_time, to_time, work_mode, project_id, facts, reviewer_id, reviewer_role, route_note, status)
      values (v_emp, p_work_date, p_from, p_to, p_work_mode, p_project_id, btrim(p_facts), r.reviewer, r.reviewer_role, r.note,
              case when r.reviewer is null then 'waiting_hr' else 'waiting_reviewer' end) returning id into v_id;
  exception when unique_violation then
    -- (a simultaneous submission waits here until the first one commits)
    select * into g from hr_attendance_gaps x where x.employee_id = v_emp and x.work_date = p_work_date and x.status in ('waiting_reviewer', 'waiting_hr', 'recorded');
    if g.from_time = p_from and g.to_time = p_to and g.work_mode = p_work_mode and g.project_id is not distinct from p_project_id
       and regexp_replace(btrim(g.facts), '\s+', ' ', 'g') = regexp_replace(btrim(p_facts), '\s+', ' ', 'g') then
      return jsonb_build_object('id', g.id, 'status', g.status, 'replayed', true);  -- the same submission again: one item
    end if;
    raise exception 'You already reported % (% to %), and it is %. Your new details were not saved. %', p_work_date, to_char(g.from_time, 'HH24:MI'), to_char(g.to_time, 'HH24:MI'),
      case g.status when 'recorded' then 'recorded' else 'still open' end,
      case g.status when 'recorded' then 'To correct the recorded entry, open Approvals, Changes to records, and use "Something is wrong?", or ask HR.'
        else 'To change it, ask the person it is waiting for to note what is different; HR can then decline that report and you report the day again.' end
      using errcode = '23505', hint = 'gap_already_reported';
  end;
  if r.reviewer is not null then insert into notifications (user_id, type, payload) values (r.reviewer, 'attendance_gap_to_confirm', jsonb_build_object('gap_id', v_id, 'text', 'A colleague reported missing attendance and needs you to confirm whether they were there.')); end if;
  return jsonb_build_object('id', v_id, 'status', case when r.reviewer is null then 'waiting_hr' else 'waiting_reviewer' end, 'replayed', false);
end $$;

create or replace function hr_attendance_gap_respond(p_id uuid, p_confirm boolean, p_note text)
returns text language plpgsql security definer set search_path = public as $$
declare g hr_attendance_gaps%rowtype; r record;
begin
  select * into g from hr_attendance_gaps where id = p_id for update;
  if found then select * into r from _hr_attendance_gap_route(g.employee_id, g.work_date, g.project_id, g.work_mode); end if;
  if g.id is null or not public._hr_session_open() or (r.reviewer is distinct from auth.uid() and g.reviewer_answered_by is distinct from auth.uid()) then
    raise exception 'This item is not waiting for you.' using errcode = '42501';
  end if;
  if g.reviewer_answered_at is not null or g.status not in ('waiting_reviewer', 'waiting_hr') then raise exception 'This was already answered. Reload the page.' using errcode = '55000'; end if;
  if p_confirm is null or (not p_confirm and length(btrim(coalesce(p_note, ''))) < 3) then raise exception 'Say what is different.' using errcode = '23514'; end if;
  update hr_attendance_gaps set status = 'waiting_hr', reviewer_id = auth.uid(), reviewer_role = r.reviewer_role, route_note = null, reviewer_answered_by = auth.uid(), reviewer_answered_at = now(),
    reviewer_answer = case when p_confirm then 'Confirmed' else 'Not confirmed' end || coalesce(': ' || nullif(btrim(p_note), ''), '') where id = p_id;
  return 'waiting_hr';
end $$;

-- Restated from 20261108000000 with one refusal, marked ADDED (row 114).
create or replace function hr_add_missing_attendance(
  p_employee_id uuid,
  p_clock_in_at timestamptz,
  p_clock_out_at timestamptz,
  p_work_mode text,
  p_project_name text,
  p_project_lead_employee_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_country text;
  v_tz text;
  v_session_id uuid;
  v_segment_id uuid;
  v_date date;
  v_model text;
  v_other record;   -- ADDED (row 114)
begin
  select company_id, country_code into v_company, v_country from employees where id = p_employee_id and deleted_at is null;
  if v_company is null then raise exception 'Employee not found.'; end if;
  if not has_role('hr_admin', v_company) then raise exception 'Only HR Admin may add missing attendance.'; end if;
  if p_reason is null or length(trim(p_reason)) = 0 then raise exception 'A reason is required to add missing attendance.'; end if;
  if p_work_mode not in ('office', 'wfh', 'site_work', 'client_meeting', 'business_travel') then
    raise exception 'Invalid work mode: %', p_work_mode;
  end if;
  if p_work_mode = 'site_work' and (p_project_name is null or length(trim(p_project_name)) = 0 or p_project_lead_employee_id is null) then
    raise exception 'Site work / Installation requires a project name and a project lead.';
  end if;
  if p_project_lead_employee_id is not null and not exists (
    select 1 from employees e where e.id = p_project_lead_employee_id and e.company_id = v_company and e.employment_status = 'active' and e.deleted_at is null
  ) then
    raise exception 'The project lead must be a currently active employee of the same company.';
  end if;
  if p_clock_in_at is null or p_clock_out_at is null or p_clock_out_at <= p_clock_in_at then
    raise exception 'The clock-out must be after the clock-in.';
  end if;
  if p_clock_out_at > recovery_now() then raise exception 'A clock-out time cannot be in the future.'; end if;

  perform pg_advisory_xact_lock(hashtext('attendance_session:' || p_employee_id::text));
  v_tz := country_timezone(v_country);

  -- ADDED (row 114): one shift once. A time already recorded is corrected, not entered again (an older form, or the same shift recorded from a
  -- missing-attendance report). A separate shift on the same date does not overlap and is still added.
  select clock_in_at, clock_out_at into v_other from attendance_sessions
   where employee_id = p_employee_id and tstzrange(clock_in_at, coalesce(clock_out_at, 'infinity'::timestamptz), '[)') && tstzrange(p_clock_in_at, p_clock_out_at, '[)')
   order by clock_in_at limit 1;
  if found then
    raise exception 'A shift from % to % is already recorded and overlaps these times. Correct that shift instead of adding another. Nothing was saved.',
      to_char(v_other.clock_in_at at time zone v_tz, 'DD Mon HH24:MI'), coalesce(to_char(v_other.clock_out_at at time zone v_tz, 'DD Mon HH24:MI'), '(still open)')
      using errcode = '23514', hint = 'attendance_overlap';
  end if;

  perform set_config('recovery.defer', 'on', true);
  insert into attendance_sessions (employee_id, clock_in_at, clock_out_at, status, recorded_by_hr, recorded_by_hr_by, recorded_by_hr_at, recorded_by_hr_reason)
  values (p_employee_id, p_clock_in_at, p_clock_out_at, 'closed', true, auth.uid(), now(), p_reason)
  returning id, recovery_model into v_session_id, v_model;
  insert into attendance_segments (session_id, employee_id, work_mode, project_name, project_lead_employee_id, segment_start, segment_end)
  values (v_session_id, p_employee_id, p_work_mode, nullif(trim(p_project_name), ''), p_project_lead_employee_id, p_clock_in_at, p_clock_out_at)
  returning id into v_segment_id;
  insert into attendance_session_corrections (session_id, employee_id, kind, original_clock_in_at, original_clock_out_at, corrected_clock_in_at, corrected_clock_out_at, reason, actor_id)
  values (v_session_id, p_employee_id, 'add_missing', null, null, p_clock_in_at, p_clock_out_at, p_reason, auth.uid());
  perform set_config('recovery.defer', 'off', true);

  v_date := (p_clock_in_at at time zone v_tz)::date;
  perform sync_attendance_presence_for_day(p_employee_id, v_date);
  if v_model = 'windowed' then
    perform recovery_recalculate_employee(p_employee_id, null, 'hr_correction', p_reason, auth.uid());
  else
    perform sync_attendance_recovery_for_day(p_employee_id, v_date);
  end if;
  return v_session_id;
end;
$$;

create or replace function hr_attendance_gap_resolve(p_id uuid, p_record boolean, p_note text)
returns text language plpgsql security definer set search_path = public as $$
declare g hr_attendance_gaps%rowtype; e employees%rowtype; r record; v_tz text; v_in timestamptz; v_out timestamptz; v_lead uuid; v_project text; v_session uuid; v_why text; v_have record; v_covered boolean := false;
begin
  select * into g from hr_attendance_gaps where id = p_id for update;
  if found then select * into e from employees where id = g.employee_id; end if;
  if g.id is null or not has_role('hr_admin', e.company_id, e.country_code) then raise exception 'Only HR resolves this.' using errcode = '42501'; end if;
  if e.user_id = auth.uid() then raise exception 'Another HR Admin resolves your own missing attendance.' using errcode = '42501'; end if;
  if g.status in ('recorded', 'declined') then raise exception 'This was already resolved. Reload the page.' using errcode = '55000'; end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Give the reason for your decision.' using errcode = '23514'; end if;
  if p_record is null then raise exception 'Choose record or decline.' using errcode = '22023'; end if;
  -- While an eligible reviewer still owes the answer, HR neither records nor declines (checked now, so an older page cannot get round it).
  select * into r from _hr_attendance_gap_route(g.employee_id, g.work_date, g.project_id, g.work_mode);
  if g.reviewer_answered_at is null and r.reviewer is not null then
    raise exception 'This report is waiting for % (%) to confirm the facts. Record or decline it after they answer. Nothing was saved.', coalesce(hr_person_name(r.reviewer), 'the assigned person'),
      case r.reviewer_role when 'site_lead' then 'Site lead' when 'project_manager' then 'Project Manager' else 'Line manager' end using errcode = '55000', hint = 'gap_waiting_reviewer';
  end if;
  v_why := case when g.reviewer_answer like 'Not confirmed%' then 'Missing attendance reported by the employee (the reviewer did not confirm it): '
                when g.reviewer_answered_at is null then 'Missing attendance reported by the employee (no reviewer could confirm it): '
                else 'Missing attendance reported by the employee: ' end;
  v_tz := country_timezone(e.country_code);
  v_in := (g.work_date + g.from_time) at time zone v_tz;
  v_out := (g.work_date + g.to_time + case when g.to_time <= g.from_time then interval '1 day' else interval '0' end) at time zone v_tz;
  -- HR may have recorded this time separately while the report waited (or the employee clocked it). The report must end the same way as the record.
  perform pg_advisory_xact_lock(hashtext('attendance_session:' || g.employee_id::text));
  select s.id, s.clock_in_at, s.clock_out_at, coalesce(s.clock_in_at <= v_in and s.clock_out_at >= v_out, false) as covers into v_have from attendance_sessions s
   where s.employee_id = g.employee_id and tstzrange(s.clock_in_at, coalesce(s.clock_out_at, 'infinity'::timestamptz), '[)') && tstzrange(v_in, v_out, '[)')
   order by 4 desc, s.clock_in_at limit 1;
  v_covered := coalesce(v_have.covers, false);
  if v_covered and not p_record then
    raise exception 'These times are already recorded (% to %), so this report cannot be declined. Record it to close it against that shift: no second shift is added. Nothing was saved.',
      to_char(v_have.clock_in_at at time zone v_tz, 'DD Mon HH24:MI'), to_char(v_have.clock_out_at at time zone v_tz, 'DD Mon HH24:MI') using errcode = '23514', hint = 'gap_already_on_record';
  end if;
  if p_record and v_covered then
    v_session := v_have.id;
  elsif p_record and v_have.id is not null then
    raise exception 'A shift from % to % is already recorded and only partly matches this report. Correct that shift to the right times, then record the report; or decline it and say why. Nothing was saved.',
      to_char(v_have.clock_in_at at time zone v_tz, 'DD Mon HH24:MI'), coalesce(to_char(v_have.clock_out_at at time zone v_tz, 'DD Mon HH24:MI'), '(still open)') using errcode = '23514', hint = 'gap_partly_on_record';
  elsif p_record then
    if g.project_id is not null then
      select p.name into v_project from proj_projects p where p.id = g.project_id;
    end if;
    if g.work_mode = 'site_work' then
      -- the person who answered, else the Project Manager; only an active employee of the company can be named on the entry
      select m.id into v_lead from employees m, lateral (values (1, g.reviewer_answered_by), (2, (select pm_user_id from proj_projects where id = g.project_id))) w(n, u)
       where m.user_id = w.u and m.company_id = e.company_id and m.employment_status = 'active' and m.deleted_at is null and m.id <> e.id order by w.n limit 1;
      if v_lead is null then raise exception 'No active lead or Project Manager can be named for this site work. Set a Project Manager on the project, then record it. Nothing was saved.' using errcode = '23514', hint = 'gap_lead_missing'; end if;
    end if;
    v_session := hr_add_missing_attendance(g.employee_id, v_in, v_out, g.work_mode, v_project, v_lead, v_why || btrim(p_note));
  end if;
  update hr_attendance_gaps set status = case when p_record then 'recorded' else 'declined' end,
    resolution_note = btrim(p_note) || case when v_covered then ' (These times were already recorded, so no second shift was added.)' else '' end, resolved_by = auth.uid(), resolved_at = now(),
    session_id = v_session where id = p_id;
  if e.user_id is not null then insert into notifications (user_id, type, payload) values (e.user_id, 'attendance_gap_resolved', jsonb_build_object('gap_id', p_id, 'text', 'HR has decided your missing attendance report.')); end if;
  return case when v_covered then 'already_recorded' when p_record then 'recorded' else 'declined' end;
end $$;

-- Eligible HR Admins for a report about this employee (never the employee).
create or replace function _hr_gap_hr_names(p_employee uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct coalesce(hr_person_name(ur.user_id), 'HR Admin') order by coalesce(hr_person_name(ur.user_id), 'HR Admin')), '{}')
    from employees e join user_roles ur on ur.role = 'hr_admin' and ur.revoked_at is null
         and (ur.company_id is null or ur.company_id = e.company_id) and (ur.country_code is null or ur.country_code = e.country_code)
   where e.id = p_employee and ur.user_id is distinct from e.user_id and _hr_gap_can_act(ur.user_id)
$$;
revoke all on function _hr_gap_hr_names(uuid) from public, anon, authenticated;

-- The signed-in person's own reports, the ones waiting for them, and (HR) the ones in their company. Names, the date, times and the project's name only.
-- While unanswered, the reviewer is worked out now (not as stored), so the screen names the person the decision will accept.
drop function if exists hr_attendance_gap_list();
create or replace function hr_attendance_gap_list()
returns table(id uuid, employee_name text, work_date date, from_time time, to_time time, work_mode text, project_name text, facts text, status text,
              reviewer_name text, reviewer_role text, route_note text, reviewer_answer text, resolution_note text, mine boolean, can_respond boolean, can_resolve boolean,
              next_names text[], next_role text)
language sql stable security definer set search_path = public as $$
  with x as (
    select g.*, e.user_id as person, e.company_id, e.country_code, concat_ws(' ', e.first_name, e.last_name) as who, p.name as project,
           g.status in ('waiting_reviewer', 'waiting_hr') as open,
           r.reviewer as now_reviewer, r.reviewer_role as now_role, r.note as now_note
      from hr_attendance_gaps g join employees e on e.id = g.employee_id left join proj_projects p on p.id = g.project_id
      cross join lateral _hr_attendance_gap_route(g.employee_id, g.work_date, g.project_id, g.work_mode) r
     where public._hr_session_open() and (g.status in ('waiting_reviewer', 'waiting_hr') or g.resolved_at > now() - interval '30 days')
  ), y as (
    select x.*, x.open and x.reviewer_answered_at is null and x.now_reviewer is not null as owes from x
  )
  select y.id, y.who, y.work_date, y.from_time, y.to_time, y.work_mode, y.project, y.facts,
         case when not y.open then y.status when y.owes then 'waiting_reviewer' else 'waiting_hr' end,
         case when y.owes then hr_person_name(y.now_reviewer) when y.reviewer_answered_by is not null then hr_person_name(y.reviewer_answered_by) end,
         case when y.owes then y.now_role else y.reviewer_role end,
         case when y.open and not y.owes and y.reviewer_answered_at is null then y.now_note end,
         y.reviewer_answer, y.resolution_note,
         y.person = auth.uid(), y.owes and y.now_reviewer = auth.uid(),
         y.open and not y.owes and y.person is distinct from auth.uid() and has_role('hr_admin', y.company_id, y.country_code),
         case when not y.open then null when y.owes then array[coalesce(hr_person_name(y.now_reviewer), 'the assigned person (name not available)')] else _hr_gap_hr_names(y.employee_id) end,
         case when not y.open then null when y.owes then y.now_role else 'hr' end
    from y
   where y.person = auth.uid() or y.reviewer_answered_by = auth.uid() or (y.owes and y.now_reviewer = auth.uid()) or has_role('hr_admin', y.company_id, y.country_code)
   order by y.created_at desc;
$$;

revoke all on function hr_attendance_gap_report(date, time, time, text, uuid, text) from public, anon;
revoke all on function hr_attendance_gap_respond(uuid, boolean, text) from public, anon;
revoke all on function hr_attendance_gap_resolve(uuid, boolean, text) from public, anon;
revoke all on function hr_attendance_gap_list() from public, anon;
grant execute on function hr_attendance_gap_report(date, time, time, text, uuid, text), hr_attendance_gap_respond(uuid, boolean, text), hr_attendance_gap_resolve(uuid, boolean, text), hr_attendance_gap_list() to authenticated;

-- The projects the signed-in person is on (member or site crew): id and name only, for the report form.
create or replace function hr_attendance_gap_projects()
returns table(id uuid, name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name from proj_projects p
  where public._hr_session_open() and p.company_id = (select e.company_id from employees e where e.id = current_employee_id())
    and (exists (select 1 from proj_project_members m where m.project_id = p.id and m.user_id = auth.uid() and m.removed_at is null)
      or exists (select 1 from proj_site_crew c where c.project_id = p.id and c.user_id = auth.uid()))
  order by p.name;
$$;
revoke all on function hr_attendance_gap_projects() from public, anon;
grant execute on function hr_attendance_gap_projects() to authenticated;
