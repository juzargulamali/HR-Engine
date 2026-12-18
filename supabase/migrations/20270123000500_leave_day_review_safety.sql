-- Forward correction of 20270123000300 (row 71), QA item 2: stop ambiguous Annual Leave refunds.
--   * ldr_facts: ANY public holiday date is review-only ('public_holiday'), whether or not the deduction mode charged it (UAE calendar-day counting charges a full holiday).
--   * ldr_facts: a Recovery window that overlaps this date's completed work and has anything at stake makes the day review-only:
--       'recovery_credit_overlap'    credited/approved, HR verification required, or the window spans other local dates (attribution unclear), or an approved older per-day request;
--       'recovery_credit_unresolved' window still open, an entitlement/band, a credit request or credit ledger row not yet resolved, or an older per-day request.
--     Windows that do not overlap this date's work (adjacent) never block. No credit is offset automatically.
--   * ldr_facts returns evidence_token (md5 of the material evidence); hr_get_leave_day_review passes it through; hr_decide_leave_day_review takes it as a 5th argument,
--     re-derives the evidence under the employee lock and refuses a missing or stale token. The 4-argument overload is dropped (replaced by the 5-argument function).
--   * hr_list_leave_work_overlaps is unchanged: it is built on ldr_facts, so it shows the same reasons.
-- Nothing else is touched (not cancel_leave_request, not the table, not the guard). ATOMIC and IDEMPOTENT. Rollback: supabase/manual-sql rev fragment.
begin;

do $$
begin
  if to_regprocedure('public.ldr_facts(uuid,date)') is null or to_regprocedure('public.hr_decide_leave_day_review(uuid,date,text,text)') is null and to_regprocedure('public.hr_decide_leave_day_review(uuid,date,text,text,text)') is null then
    raise exception 'Install 20270123000300_leave_day_work_review.sql first. Nothing was changed.';
  end if;
end $$;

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
               when cr.credited <> 0 or cr.n_approved > 0 or w.hr_verification_required or w.window_start < v_start or w.window_end > v_end then 'overlap'
               when w.status = 'open' or w.entitlement_days > 0 or w.band <> 'none' or cr.n_req > 0 or cr.n_ledger > 0 then 'unresolved'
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
$$;
revoke all on function public.ldr_facts(uuid, date) from public, anon, authenticated;

drop function if exists public.hr_decide_leave_day_review(uuid, date, text, text);
create or replace function public.hr_decide_leave_day_review(p_request_id uuid, p_local_date date, p_decision text, p_reason text, p_evidence_token text default null)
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
  -- the evidence is re-derived HERE, under the employee lock, and must be exactly what the HR user loaded (hr_get_leave_day_review -> evidence_token)
  if p_evidence_token is null or btrim(p_evidence_token) = '' then
    raise exception 'Reload this day before deciding: the evidence reference is missing.';
  end if;
  if p_evidence_token is distinct from v_facts ->> 'evidence_token' then
    raise exception 'The evidence for this day has changed since you opened it. Reload it and review again.';
  end if;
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
revoke all on function public.hr_decide_leave_day_review(uuid, date, text, text, text) from public, anon;
grant execute on function public.hr_decide_leave_day_review(uuid, date, text, text, text) to authenticated;

commit;
