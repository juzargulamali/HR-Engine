-- HR review of work recorded on a day of APPROVED leave (the owner-approved rule 7 of the Attendance / Leave / Recovery correction round).
--
-- WHAT THIS ADDS (nothing existing is rewritten except cancel_leave_request, see 5):
--   1. public.leave_day_reviews: one row per (leave request, local date). Readable only by HR Admin of the employee's company with an ACTIVE session; NO direct insert/update/delete
--      grant (the RPCs below are the only writers); append-only audit (insert/update audited, delete refused, only open -> decided is allowed once).
--   2. hr_get_leave_day_review(request, local_date): READ-ONLY evidence and eligibility. hr_list_leave_work_overlaps(company, from, to): the list, built on the SAME internal helper.
--   3. hr_decide_leave_day_review(request, local_date, decision, reason): Keep / Restore half / Restore one day. Only a CONFIRMED, UNAMBIGUOUS full ANNUAL leave day is actionable.
--      A restore posts ONE linked leave_ledger 'reversal' (reversal_of_id = the original deduction row, reference_type 'leave_day_review', idempotency_key 'leave_day_restore:<review id>').
--      It never touches comp_day_ledger, opening balances, adjustments, attendance, payroll or any past charge, and notifies nobody. Nothing is refunded from clocked hours automatically.
--   4. leave_ledger_restore_guard(): a DB-level guard on every linked reversal of a deduction (sum of reversals <= the deduction), and the shape rules for leave_day_review restorations.
--   5. cancel_leave_request(): the 20270120000200 definition, with ONE change: each deduction row is reversed for its NET unreversed amount (charge minus restorations already posted),
--      not skipped as soon as ANY reversal exists. Without this a cancel after a half restoration would leave the remainder charged.
-- Recovery Leave, mixed funding, holidays/zero-charge days, half days, ambiguous evidence and previously adjusted days are REVIEW ONLY (machine-readable reason codes).
-- Same convention as 20270120000100 / 20270122000300 (pay_session_active(), restrictive inactive_session_read, row guard). Authorisation = has_role('hr_admin', <employee's company>), the same
-- test hr_close_attendance_session uses. DEPENDS ON 20270120000100, 20270122000300, 20261108000000 (attendance_sessions.recorded_by_hr_at, recovery_windows).
-- ATOMIC (one transaction) and IDEMPOTENT. ROLLBACK: supabase/manual-sql/ (the round fragment); it cannot undo restorations already posted and never deletes ledger rows.
begin;

do $$
begin
  if to_regprocedure('public.pay_session_active()') is null then
    raise exception 'Install 20270120000100_compensation_active_session.sql first: it creates pay_session_active(). Nothing was changed.';
  end if;
  if to_regprocedure('public.inactive_session_row_guard()') is null then
    raise exception 'Install 20270122000300_inactive_session_sensitive_records.sql first: it creates inactive_session_row_guard(). Nothing was changed.';
  end if;
end $$;

-- 1. The review table ---------------------------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.leave_day_reviews (
  id                     uuid primary key default gen_random_uuid(),
  company_id             uuid not null references public.companies(id),
  employee_id            uuid not null references public.employees(id),
  leave_request_id       uuid not null references public.leave_requests(id),
  local_date             date not null,
  status                 text not null default 'open' check (status in ('open', 'decided')),
  eligibility            text not null check (eligibility in ('actionable', 'review_only')),
  review_only_reasons    text[] not null default '{}',
  original_charge        numeric(6,2),
  recorded_minutes       integer not null default 0 check (recorded_minutes >= 0),
  related_recovery       jsonb not null default '[]'::jsonb,
  evidence               jsonb not null default '{}'::jsonb,
  decision               text check (decision in ('keep', 'restore_half', 'restore_one')),
  restored_days          numeric(3,1) not null default 0 check (restored_days in (0, 0.5, 1)),
  reason                 text check (reason is null or (length(btrim(reason)) > 0 and length(reason) <= 500)),
  decided_by             uuid references auth.users(id),
  decided_at             timestamptz,
  ledger_entry_id        uuid references public.leave_ledger(id),
  created_at             timestamptz not null default now(),
  unique (leave_request_id, local_date),
  check (status = 'open' or (decision is not null and reason is not null and decided_by is not null and decided_at is not null)),
  check ((decision = 'keep' and restored_days = 0 and ledger_entry_id is null)
      or (decision = 'restore_half' and restored_days = 0.5 and ledger_entry_id is not null)
      or (decision = 'restore_one' and restored_days = 1 and ledger_entry_id is not null)
      or decision is null)
);
create index if not exists idx_leave_day_reviews_company on public.leave_day_reviews(company_id, local_date);

alter table public.leave_day_reviews enable row level security;
revoke all on public.leave_day_reviews from public, anon, authenticated;
grant select on public.leave_day_reviews to authenticated;

drop policy if exists leave_day_reviews_select_hr on public.leave_day_reviews;
create policy leave_day_reviews_select_hr on public.leave_day_reviews for select
  using (public.has_role('hr_admin', company_id) and public.pay_session_active());
-- NOT named inactive_session_read: the installed r2inact verifier counts exactly 12 policies with that name.
drop policy if exists leave_day_reviews_active_session on public.leave_day_reviews;
create policy leave_day_reviews_active_session on public.leave_day_reviews as restrictive for select using (public.pay_session_active());

drop trigger if exists inactive_session_guard on public.leave_day_reviews;
create trigger inactive_session_guard before insert or update or delete on public.leave_day_reviews
  for each row execute function public.inactive_session_row_guard();

-- Append-only: never deleted; the only update is the single open -> decided transition, which may not change identity/evidence columns.
create or replace function public.leave_day_reviews_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A leave day review is a permanent record and cannot be deleted.' using errcode = '42501';
  end if;
  if old.status <> 'open' or new.status <> 'decided' then
    raise exception 'A decided leave day review cannot be changed.' using errcode = '42501';
  end if;
  if (new.id, new.company_id, new.employee_id, new.leave_request_id, new.local_date, new.eligibility, new.review_only_reasons, new.original_charge, new.recorded_minutes, new.related_recovery, new.evidence, new.created_at)
     is distinct from
     (old.id, old.company_id, old.employee_id, old.leave_request_id, old.local_date, old.eligibility, old.review_only_reasons, old.original_charge, old.recorded_minutes, old.related_recovery, old.evidence, old.created_at) then
    raise exception 'The evidence snapshot of a leave day review cannot be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.leave_day_reviews_immutable() from public, anon, authenticated;
drop trigger if exists leave_day_reviews_immutable on public.leave_day_reviews;
create trigger leave_day_reviews_immutable before update or delete on public.leave_day_reviews
  for each row execute function public.leave_day_reviews_immutable();

drop trigger if exists audit_leave_day_reviews on public.leave_day_reviews;
create trigger audit_leave_day_reviews after insert or update on public.leave_day_reviews
  for each row execute function public.write_audit_log();

-- 4. DB-level guard on linked reversals of a deduction ---------------------------------------------------------------------------------------------------------------------
create or replace function public.leave_ledger_restore_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_orig public.leave_ledger%rowtype;
  v_prior numeric;
begin
  select * into v_orig from public.leave_ledger where id = new.reversal_of_id;
  if v_orig.id is null then
    raise exception 'A reversal must point at an existing ledger row.' using errcode = '23514';
  end if;
  -- same key the other ledger writers take, so two restorations / a cancel cannot race past the cap (re-entrant inside the RPCs)
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || new.employee_id::text));

  if new.reference_type = 'leave_day_review' then
    if new.entry_type <> 'reversal' or v_orig.entry_type <> 'deduction' or v_orig.leave_type_code <> 'annual' or new.leave_type_code <> 'annual'
       or new.employee_id <> v_orig.employee_id or new.amount_days not in (0.5, 1.0) then
      raise exception 'A leave day restoration must be a half or whole day reversal of an Annual Leave deduction of the same employee.' using errcode = '23514';
    end if;
  end if;

  if v_orig.amount_days < 0 and new.amount_days > 0 then
    select coalesce(sum(r.amount_days), 0) into v_prior from public.leave_ledger r where r.reversal_of_id = v_orig.id;
    if v_prior + new.amount_days > -v_orig.amount_days then
      raise exception 'Restorations of a deduction cannot exceed the deduction itself.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.leave_ledger_restore_guard() from public, anon, authenticated;
drop trigger if exists leave_ledger_restore_guard on public.leave_ledger;
create trigger leave_ledger_restore_guard before insert on public.leave_ledger
  for each row when (new.reversal_of_id is not null) execute function public.leave_ledger_restore_guard();

-- 2a. Internal helper: recorded work on ONE local date ------------------------------------------------------------------------------------------------------------------------
-- Completed sessions only; each segment is split at the employee's local midnight. An OPEN session (or open segment) is reported as open_clock, never counted as minutes.
create or replace function public.ldr_work_on_date(p_employee_id uuid, p_date date, p_tz text, p_approved_at timestamptz)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_start timestamptz := (p_date::timestamp) at time zone p_tz;
  v_end   timestamptz := ((p_date + 1)::timestamp) at time zone p_tz;
  v_secs numeric;
  v_segments jsonb;
  v_open boolean;
  v_overlap boolean;
  v_travel boolean;
  v_leads int;
  v_edited boolean;
begin
  select coalesce(sum(x.secs), 0),
         coalesce(jsonb_agg(jsonb_build_object('session_id', x.session_id, 'segment_id', x.id, 'work_mode', x.work_mode, 'project_name', x.project_name,
                  'minutes_on_date', round(x.secs / 60.0, 2), 'segment_start', x.segment_start, 'segment_end', x.segment_end) order by x.segment_start), '[]'::jsonb),
         coalesce(bool_or(x.work_mode = 'business_travel'), false),
         count(distinct x.project_lead_employee_id)
    into v_secs, v_segments, v_travel, v_leads
  from (
    select s.id, s.session_id, s.work_mode, s.project_name, s.project_lead_employee_id, s.segment_start, s.segment_end,
           extract(epoch from (least(s.segment_end, v_end) - greatest(s.segment_start, v_start))) as secs
    from public.attendance_segments s
    join public.attendance_sessions a on a.id = s.session_id
    where s.employee_id = p_employee_id and a.status = 'closed' and s.segment_end is not null
      and s.segment_start < v_end and s.segment_end > v_start
  ) x;

  select exists (select 1 from public.attendance_sessions a where a.employee_id = p_employee_id and a.status = 'open' and a.clock_in_at < v_end)
         or exists (select 1 from public.attendance_segments s where s.employee_id = p_employee_id and s.segment_end is null and s.segment_start < v_end)
    into v_open;

  select exists (
    select 1 from public.attendance_segments s1
    join public.attendance_segments s2 on s2.employee_id = s1.employee_id and s2.id > s1.id
    where s1.employee_id = p_employee_id
      and s1.segment_start < v_end and coalesce(s1.segment_end, 'infinity'::timestamptz) > v_start
      and s2.segment_start < v_end and coalesce(s2.segment_end, 'infinity'::timestamptz) > v_start
      and s1.segment_start < coalesce(s2.segment_end, 'infinity'::timestamptz) and s2.segment_start < coalesce(s1.segment_end, 'infinity'::timestamptz)
  ) into v_overlap;

  select exists (
    select 1 from public.attendance_sessions a
    join public.attendance_segments s on s.session_id = a.id
    where a.employee_id = p_employee_id and s.segment_start < v_end and coalesce(s.segment_end, 'infinity'::timestamptz) > v_start
      and p_approved_at is not null
      and (a.hr_closed_at > p_approved_at or a.recorded_by_hr_at > p_approved_at)
  ) into v_edited;

  return jsonb_build_object(
    'recorded_seconds', round(v_secs, 3),
    'recorded_minutes', round(v_secs / 60.0)::int,
    'work_segments', v_segments,
    'open_clock', v_open,
    'overlapping_sessions', v_overlap,
    'business_travel', v_travel,
    'lead_count', v_leads,
    'edited_after_approval', v_edited
  );
end;
$$;
revoke all on function public.ldr_work_on_date(uuid, date, text, timestamptz) from public, anon, authenticated;

-- 2b. Internal helper: the whole evidence + eligibility, no authorisation (callers authorise) ------------------------------------------------------------------------------
create or replace function public.ldr_facts(p_request_id uuid, p_date date)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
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
  if p_date < r.start_date or p_date > r.end_date then v_reasons := array_append(v_reasons, 'date_outside_request'); end if;

  -- per-date charge, derived with the same rule as computeLeaveDays under each deduction mode; trusted only where it reproduces the stored total
  for v_d in select g::date from generate_series(r.start_date, r.end_date, interval '1 day') g loop
    select exists (select 1 from public.public_holidays h where h.country_code = e.country_code and h.holiday_date = v_d) into v_hol;
    if c.working_weekdays is not null and cardinality(c.working_weekdays) > 0 then
      v_wd := extract(dow from v_d)::int = any (c.working_weekdays);
    else
      v_wd := ((extract(dow from v_d)::int - c.week_start_day + 7) % 7) < 5;
    end if;
    v_val := case when v_d = r.start_date and v_d = r.end_date then (case when r.half_day_start or r.half_day_end then 0.5 else 1 end)
                  else 1 - (case when v_d = r.start_date and r.half_day_start then 0.5 else 0 end) - (case when v_d = r.end_date and r.half_day_end then 0.5 else 0 end) end;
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
  if (p_date = r.start_date and r.half_day_start) or (p_date = r.end_date and r.half_day_end) then
    v_reasons := array_append(v_reasons, 'half_day_boundary');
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

  -- related Recovery credit windows: INFORMATION ONLY
  v_start := (p_date::timestamp) at time zone v_tz;
  v_end := ((p_date + 1)::timestamp) at time zone v_tz;
  select coalesce(jsonb_agg(jsonb_build_object('window_id', w.id, 'window_index', w.window_index, 'window_start', w.window_start, 'window_end', w.window_end,
           'recorded_seconds', w.recorded_seconds, 'entitlement_days', w.entitlement_days, 'band', w.band, 'status', w.status,
           'credited_days', public.recovery_window_credited_days(w.id)) order by w.window_start), '[]'::jsonb)
    into v_recovery
  from public.recovery_windows w
  where w.employee_id = r.employee_id and w.window_start < v_end and w.window_end > v_start;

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
    'deduction_ledger_id', v_row_id
  );
end;
$$;
revoke all on function public.ldr_facts(uuid, date) from public, anon, authenticated;

-- Authorisation shared by the three RPCs (the same notion hr_close_attendance_session uses: HR Admin of the employee's company; plus an ACTIVE session).
create or replace function public.ldr_assert_hr(p_company_id uuid)
returns void
language plpgsql
stable
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.pay_session_active() or not public.has_role('hr_admin', p_company_id) then
    raise exception 'Only HR Admin may review work during approved leave.' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.ldr_assert_hr(uuid) from public, anon, authenticated;

-- 2c. READ-ONLY detail ----------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.hr_get_leave_day_review(p_request_id uuid, p_local_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
  v_facts jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may review work during approved leave.' using errcode = '42501';
  end if;
  select e.company_id into v_company from public.leave_requests lr join public.employees e on e.id = lr.employee_id where lr.id = p_request_id and lr.deleted_at is null;
  if v_company is null then
    raise exception 'Leave request not found.';
  end if;
  perform public.ldr_assert_hr(v_company);
  v_facts := public.ldr_facts(p_request_id, p_local_date);
  return v_facts - 'review_row_id' - 'deduction_ledger_id';
end;
$$;
revoke all on function public.hr_get_leave_day_review(uuid, date) from public, anon;
grant execute on function public.hr_get_leave_day_review(uuid, date) to authenticated;

-- 3. Decision ------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.hr_decide_leave_day_review(p_request_id uuid, p_local_date date, p_decision text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
  v_employee uuid;
  v_facts jsonb;
  v_review public.leave_day_reviews%rowtype;
  v_want numeric;
  v_ledger_id uuid;
  v_ded uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_now timestamptz := now();
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may review work during approved leave.' using errcode = '42501';
  end if;
  select e.company_id, e.id into v_company, v_employee from public.leave_requests lr join public.employees e on e.id = lr.employee_id where lr.id = p_request_id and lr.deleted_at is null;
  if v_company is null then
    raise exception 'Leave request not found.';
  end if;
  perform public.ldr_assert_hr(v_company);

  if p_decision is null or p_decision not in ('keep', 'restore_half', 'restore_one') then
    raise exception 'Choose Keep, Restore half or Restore one day.';
  end if;
  if v_reason = '' then
    raise exception 'A reason is required for this decision.';
  end if;
  if length(v_reason) > 500 then
    raise exception 'The reason must be 500 characters or fewer.';
  end if;

  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_employee::text));

  select * into v_review from public.leave_day_reviews where leave_request_id = p_request_id and local_date = p_local_date for update;
  if v_review.id is not null and v_review.status = 'decided' then
    if v_review.decision = p_decision then
      return jsonb_build_object('review_id', v_review.id, 'request_id', p_request_id, 'local_date', p_local_date, 'status', 'decided', 'decision', v_review.decision,
               'restored_days', v_review.restored_days, 'ledger_entry_id', v_review.ledger_entry_id, 'reason', v_review.reason, 'decided_at', v_review.decided_at, 'replayed', true);
    end if;
    raise exception 'This day has already been reviewed (decision: %). A decision cannot be changed.', v_review.decision;
  end if;

  v_facts := public.ldr_facts(p_request_id, p_local_date);
  if v_facts ->> 'eligibility' <> 'actionable' then
    raise exception 'This day can only be reviewed, not changed: %', (select string_agg(x, ', ') from jsonb_array_elements_text(v_facts -> 'review_only_reasons') x);
  end if;

  v_want := case p_decision when 'restore_half' then 0.5 when 'restore_one' then 1 else 0 end;
  if v_want > (v_facts ->> 'restorable_days')::numeric then
    raise exception 'Not enough charge is left on this day to restore that much.';
  end if;
  v_ded := (v_facts ->> 'deduction_ledger_id')::uuid;

  if v_review.id is null then
    insert into public.leave_day_reviews (company_id, employee_id, leave_request_id, local_date, status, eligibility, review_only_reasons, original_charge, recorded_minutes, related_recovery, evidence)
    values (v_company, v_employee, p_request_id, p_local_date, 'open', 'actionable', '{}', (v_facts ->> 'original_charge')::numeric, (v_facts ->> 'recorded_minutes')::int,
            v_facts -> 'related_recovery', v_facts - 'review' - 'review_row_id' - 'decided' - 'restorable_days')
    returning * into v_review;
  end if;

  if v_want > 0 then
    insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
    values (v_employee, 'annual', current_date, 'reversal', v_want, 'leave_day_review', v_review.id, v_ded,
            'HR restored ' || v_want::text || ' day(s) of Annual Leave for work recorded on ' || p_local_date::text || ': ' || v_reason, auth.uid(), 'leave_day_restore:' || v_review.id::text)
    returning id into v_ledger_id;
  end if;

  update public.leave_day_reviews
  set status = 'decided', decision = p_decision, restored_days = v_want, reason = v_reason, decided_by = auth.uid(), decided_at = v_now, ledger_entry_id = v_ledger_id
  where id = v_review.id;

  return jsonb_build_object('review_id', v_review.id, 'request_id', p_request_id, 'local_date', p_local_date, 'status', 'decided', 'decision', p_decision,
           'restored_days', v_want, 'ledger_entry_id', v_ledger_id, 'reason', v_reason, 'decided_at', v_now, 'replayed', false);
end;
$$;
revoke all on function public.hr_decide_leave_day_review(uuid, date, text, text) from public, anon;
grant execute on function public.hr_decide_leave_day_review(uuid, date, text, text) to authenticated;

-- 2d. List ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.hr_list_leave_work_overlaps(p_company_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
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
    cross join lateral generate_series(greatest(lr.start_date, p_from), least(lr.end_date, p_to), interval '1 day') g
    where e.company_id = p_company_id and lr.status = 'approved' and lr.deleted_at is null and lr.leave_type_code in ('annual', 'recovery')
      and not (g::date = lr.start_date and lr.half_day_start) and not (g::date = lr.end_date and lr.half_day_end)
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
$$;
revoke all on function public.hr_list_leave_work_overlaps(uuid, date, date) from public, anon;
grant execute on function public.hr_list_leave_work_overlaps(uuid, date, date) to authenticated;

-- 5. cancel_leave_request: the 20270120000200 definition, with ONE change (net unreversed amount per deduction row) ---------------------------------------------------------------
create or replace function cancel_leave_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request leave_requests%rowtype;
  v_ledger_row record;
  v_comp_row record;
  v_net numeric;
begin
  select lr.* into v_request
  from leave_requests lr
  join employees e on e.id = lr.employee_id
  where lr.id = p_request_id and e.user_id = auth.uid()
  for update of lr;

  if v_request.id is null then
    raise exception 'Leave request not found, or it is not yours to cancel';
  end if;

  if v_request.status not in ('submitted', 'pending_approval', 'approved') then
    raise exception 'This request can no longer be cancelled (status: %)', v_request.status;
  end if;

  if v_request.status = 'approved' and v_request.start_date <= current_date then
    raise exception 'An approved request can only be cancelled before it starts — once it has started, ask HR for a manual adjustment instead';
  end if;

  update leave_requests set status = 'cancelled', decided_at = now() where id = p_request_id;

  update approvals
  set decision = 'cancelled', decided_at = now(), comments = coalesce(comments, 'Cancelled by requester')
  where entity_type = 'leave_request' and entity_id = p_request_id and decision = 'pending';

  if v_request.status = 'approved' then
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_request.employee_id::text));

    for v_ledger_row in
      select l.* from leave_ledger l
      where l.reference_type = 'leave_request' and l.reference_id = p_request_id and l.amount_days < 0
    loop
      -- NET unreversed amount: the charge minus every reversal already posted against THIS row (for example an HR half-day restoration)
      select -v_ledger_row.amount_days - coalesce(sum(r.amount_days), 0) into v_net from leave_ledger r where r.reversal_of_id = v_ledger_row.id;
      if v_net > 0 then
        insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by)
        values (v_ledger_row.employee_id, v_ledger_row.leave_type_code, current_date, 'reversal', v_net, 'leave_request', p_request_id, v_ledger_row.id, 'Reversed: leave request cancelled before it started', auth.uid());
      end if;
    end loop;

    for v_comp_row in
      select c.* from comp_day_ledger c
      where c.reference_type = 'leave_request' and c.reference_id = p_request_id and c.days < 0
        and not exists (select 1 from comp_day_ledger r where r.reversal_of_id = c.id)
    loop
      insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, reversal_of_id, created_by)
      values (v_comp_row.employee_id, current_date, 'reversal', -v_comp_row.days, 'leave_request', p_request_id, v_comp_row.id, auth.uid());
    end loop;
  end if;
end;
$$;

commit;
