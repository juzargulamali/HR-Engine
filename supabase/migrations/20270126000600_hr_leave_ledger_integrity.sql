-- HR Batch 1, row 94: leave, attendance, Recovery and ledger integrity. ONE FILE, ONE TRANSACTION, TWO SELF-CONTAINED PARTS joined by the lead.
--   PART A: leave requests, the Annual Leave ledger, chargeable days, advance leave, balance changes with a second reviewer.
--   PART B: the Recovery ledger, Recovery limits per break, credit holds and extensions, work on booked leave, attendance self-correction.
--   The parts share no object. Each has its own owner pack (hrb1_r94a_*, hrb1_r94b_*). A failure anywhere rolls back both parts.
--   CORRECTION SECTION (last, after part B): advance Annual Leave needs an HR Admin's agreement before final approval (Q01). It uses part
--   A's leave_requests.advance_days and part B's switch table; hrb1_r94a_20_verify_readonly.sql checks it (row 15).
--   ROUND 2 (Q01, Q10, Q30; F7; LEAVE-02, 07, 12, 16), in part A and the correction section, each in its own headed block:
--     * A public holiday calendar counts for a day count only once an HR Admin who may enter holidays has confirmed that country and year
--       (leave_calendar_confirmations, hr_confirm_leave_calendar), and again after any later change to its holidays or the working week.
--       A year with some holidays entered is no longer taken as a checked calendar. No holiday date is added by this file.
--     * Advance Annual Leave is worked out again from the balance as it is, inside the ledger guard, before any deduction is accepted
--       (leave_advance_recheck). When the balance on record does not cover the days and HR's confirmation is absent or out of date, the
--       decision is refused and the request is kept for HR. When the advance is more than the employee agreed to, the employee confirms the
--       new figure (confirm_leave_advance) and HR agrees to it before anything is posted. Nothing is turned into unpaid leave and no pay
--       deduction is written. hrb1_r94a_20_verify_readonly.sql checks these (rows 40 to 46).
-- =====================================================================================================================
begin;

-- HR Batch 1, row 94, PART A (worker r94a): leave requests, the leave ledger and balance changes at the trusted boundary.
-- Owner answers Q01, Q02, Q10 to Q15, Q27, Q28, Q30; Session A findings F1, F2, F3, F7; audit LEAVE-01, 02, 09, 10, 11, 12, 13.
--
-- WHAT THIS DOES
--   A. leave_requests: signed-in people write a leave request only through submit_leave_request / cancel_leave_request and the decision
--      function. The three direct-write policies are dropped and INSERT / UPDATE / DELETE are withdrawn from the API roles. A guard makes
--      only valid status moves possible, keeps the booked dates and days fixed, closes the pending approval step in the same transaction as
--      a cancellation, and makes status and ledger agree: a request becomes 'approved' only with an approved step and linked deductions
--      that add up to its days (at most one row per ledger); an approved request that becomes 'cancelled' gets exactly the net reversal,
--      posted by the same statement, on every path.
--   B. approvals (leave requests only): a step is created or decided only while the request is waiting (stale decisions are refused with a
--      plain sentence). Claims and timesheets keep their own guard (20270125000100); nothing of R0A is replaced.
--   C. Chargeable days: leave_expected_total_days gains a leave-type argument. Recovery Leave charges scheduled workdays only (rest days and
--      public holidays are not charged); Annual Leave keeps its present rule. A request whose count needs the public holiday calendar is
--      refused, with the missing year named, when no holiday is recorded for that year (no holiday date is added by this file).
--   D. Advance Annual Leave (Q01): at most 10 days outstanding at any one time, judged after existing bookings, only where HR has confirmed
--      the Annual balance (an unconfirmed balance is never treated as zero). Beyond the limit the request and the approval are refused with
--      the figures; within it the requester must state the advance and the days are stored on the request (leave_requests.advance_days).
--   E. cancel_leave_request: locks the pending step before the request (the order a decision uses, so the two cannot deadlock) and judges
--      "before it starts" on the employee's local date. The reversal itself is posted by the guard in A.
--   F. leave_ledger: no direct INSERT for signed-in people (policy dropped, privilege withdrawn). Every row written in a signed-in session
--      records that person as its creator. Nobody posts a manual change to their own balance. A deduction linked to a leave request is
--      accepted once, while the request is waiting, for the same person and leave type.
--   G. Independent review of a manual balance change: leave_balance_change_reviews (one waiting row per person and kind). One HR Admin
--      prepares (current figure, proposed figure, difference, reason, reference); a different HR Admin of that company, who is neither the
--      preparer nor the employee, approves; it posts once. A leave balance confirmation that posts a typed difference needs such an approved
--      review (guard on leave_balance_confirmations); a confirmation or a Recovery classification of one's own balance is refused.
--      The same review carries "return unused leave days after the leave started" (a linked reversal, capped by the existing restoration
--      guard, so the same time is never returned twice).
--   H. Read helpers for the screens: leave_request_preview (requester), leave_request_impact (requester, approver, manager, HR),
--      hr_leave_balance_change_reviews (HR).
--
-- DEPENDS ON every migration up to 20270126000200 (R0A). Uses none of Session B's objects. Replaces three functions:
--   submit_leave_request(text,date,date,boolean,boolean,numeric,text)  previous body: 20270123000100
--   cancel_leave_request(uuid)                                         previous body: 20270123000300
--   lbc_accrual_one(uuid,jsonb)                                        previous body: 20270124000200
-- decide_leave_approval, approval_decide_internal, create_initial_approval, resolve_approver and hr_confirm_leave_balances are NOT replaced.
-- Changes no existing row. Additive and repeatable (create or replace, if not exists, drop ... if exists).
-- VERIFY: supabase/manual-sql/hrb1_r94a_20_verify_readonly.sql. PREFLIGHT: hrb1_r94a_00_preflight_readonly.sql.
-- FORWARD RECOVERY: supabase/manual-sql/hrb1_r94a_90_forward_recovery.sql. It switches ONE rule off, the second-reviewer rule for balance
-- confirmations (it disables the trigger lbc_independent_review_guard), and keeps everything else. It never restores an older function
-- body and never reopens direct writes. Re-applying this file switches the rule back on.
--   I. lbc_accrual_one (Annual accrual, which stays switched OFF): the policy maximum no longer reduces the entitlement that is due
--      (Q02, F8, LEAVE-06). Complete successor of the 20270124000200 body with that one change; see the last section.

do $$
begin
  if to_regprocedure('public.approval_decide_internal(uuid,approval_decision,text,uuid,text)') is null
     or to_regprocedure('public.lbc_assert_hr(uuid,text)') is null
     or to_regprocedure('public.lbc_facts(uuid,date)') is null
     or to_regprocedure('public.leave_ledger_restore_guard()') is null
     or to_regprocedure('public.country_timezone(text)') is null then
    raise exception 'Install every migration up to 20270126000200 first. Nothing was changed.';
  end if;
end $$;

-- =====================================================================================================================================
-- C. Chargeable days
-- =====================================================================================================================================

-- The 5-argument function (20270123000100) is left as it is: it is the Annual rule and other installed functions call it.
create or replace function public.leave_expected_total_days(p_country_code text, p_start date, p_end date, p_half_start boolean, p_half_end boolean, p_leave_type_code text)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_payload jsonb;
  v_found boolean;
  v_calendar boolean;
  v_extend boolean;
  v_weekdays int[];
  v_week_start int;
  v_total numeric := 0;
  v_day date;
  v_is_working boolean;
  v_excluded boolean;
  v_counted boolean;
  v_first boolean;
  v_last boolean;
begin
  select pv.payload, true into v_payload, v_found
  from policy_versions pv
  where pv.country_code = p_country_code and pv.policy_type = 'leave_rules' and pv.status = 'active'
    and pv.effective_from <= p_start and (pv.effective_to is null or pv.effective_to >= p_start)
  order by pv.version_no desc
  limit 1;
  if not coalesce(v_found, false) then
    return null;
  end if;
  select c.working_weekdays, c.week_start_day into v_weekdays, v_week_start from countries c where c.code = p_country_code;
  if not found then
    return null;
  end if;
  -- Recovery Leave replaces days the person would have worked: scheduled workdays only, whatever the Annual counting rule is.
  v_calendar := coalesce(v_payload ->> 'deduction_mode', '') = 'calendarDays' and p_leave_type_code is distinct from 'recovery';
  v_extend := (v_payload -> 'extend_for_holidays') = 'true'::jsonb;

  for v_day in select g::date from generate_series(p_start, p_end, interval '1 day') g loop
    v_excluded := exists (select 1 from public_holidays h where h.country_code = p_country_code and h.holiday_date = v_day)
                  and (not v_calendar or v_extend);
    if v_calendar then
      v_counted := not v_excluded;
    else
      if v_weekdays is not null and cardinality(v_weekdays) > 0 then
        v_is_working := extract(dow from v_day)::int = any (v_weekdays);
      else
        v_is_working := ((extract(dow from v_day)::int - v_week_start + 7) % 7) < 5;
      end if;
      v_counted := v_is_working and not v_excluded;
    end if;
    if v_counted then
      v_first := v_day = p_start;
      v_last := v_day = p_end;
      if v_first and v_last then
        v_total := v_total + case when p_half_start or p_half_end then 0.5 else 1 end;
      else
        v_total := v_total + 1 - case when v_first and p_half_start then 0.5 else 0 end - case when v_last and p_half_end then 0.5 else 0 end;
      end if;
    end if;
  end loop;
  return v_total;
end;
$$;
revoke all on function public.leave_expected_total_days(text, date, date, boolean, boolean, text) from public, anon, authenticated;

-- The first calendar year of the range for which the count needs the public holiday calendar and HR has not confirmed that calendar for the
-- country (round 2: one recorded holiday is no longer enough; see the block below). NULL = nothing is missing (or holidays play no part in
-- this count: calendar-day counting with no holiday extension, or no active policy).
create or replace function public.leave_calendar_missing_year(p_country_code text, p_start date, p_end date, p_leave_type_code text)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return (public.leave_calendar_gap(p_country_code, p_start, p_end, p_leave_type_code) ->> 'year')::int;
end;
$$;
revoke all on function public.leave_calendar_missing_year(text, date, date, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- C2 (HR Batch 1 round 2, Q10 / LEAVE-16): the calendar of a country and year counts only once HR has confirmed it
-- ---------------------------------------------------------------------------------------------------------------------------------------
-- A year with one holiday row is a partly entered calendar, not a validated one. No sign-off for holidays existed (public_holidays has
-- none; a leave policy's approval covers the policy, not the dates), so this adds the smallest explicit one:
--   * leave_calendar_confirmations: one CURRENT row per country and year, written only by hr_confirm_leave_calendar. It stores who confirmed,
--     when, how many holidays and a fingerprint of exactly what was confirmed: the holiday dates of that year AND the country's working week
--     (working_weekdays, week_start_day), the two inputs of the day count.
--   * a calendar counts as confirmed only while that fingerprint still matches. A holiday added or removed, or a changed working week, after
--     the confirmation makes the year unconfirmed again until HR confirms the new calendar (the earlier row is kept as superseded).
--   * who: the same people who may enter public holidays for the country (policy public_holidays_write: HR Admin for all companies, for that
--     country), in an active session. Audited (write_audit_log). No holiday date is added or changed by this file.
--   * owner SQL may insert a confirmation directly for a fixture database; nothing here does so.
create table if not exists public.leave_calendar_confirmations (
  id                    uuid primary key default gen_random_uuid(),
  country_code          text not null references public.countries(code),
  calendar_year         int  not null check (calendar_year between 2000 and 2100),
  status                text not null default 'current' check (status in ('current', 'superseded')),
  holiday_count         int  not null check (holiday_count > 0),
  calendar_fingerprint  text not null,
  working_weekdays      int[],
  week_start_day        int,
  note                  text check (note is null or length(note) <= 500),
  confirmed_by          uuid not null,
  confirmed_at          timestamptz not null default now(),
  superseded_at         timestamptz
);
create unique index if not exists leave_calendar_confirmations_one_current on public.leave_calendar_confirmations (country_code, calendar_year) where status = 'current';
alter table public.leave_calendar_confirmations enable row level security;
revoke all on public.leave_calendar_confirmations from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.leave_calendar_confirmations from authenticated;
grant select on public.leave_calendar_confirmations to authenticated;
-- reference data, readable like public_holidays itself; no write policy exists, so signed-in people write only through the function
drop policy if exists leave_calendar_confirmations_select on public.leave_calendar_confirmations;
create policy leave_calendar_confirmations_select on public.leave_calendar_confirmations for select using (auth.role() = 'authenticated');
drop trigger if exists audit_leave_calendar_confirmations on public.leave_calendar_confirmations;
create trigger audit_leave_calendar_confirmations after insert or update on public.leave_calendar_confirmations for each row execute function public.write_audit_log();

-- What a confirmation covers: the holiday dates of the year and the working week. NULL when the country is unknown.
create or replace function public.leave_calendar_fingerprint(p_country_code text, p_year int)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select md5(
    coalesce((select string_agg(h.holiday_date::text, ',' order by h.holiday_date) from public_holidays h
              where h.country_code = c.code and h.holiday_date >= make_date(p_year, 1, 1) and h.holiday_date <= make_date(p_year, 12, 31)), '')
    || '|' || coalesce(array_to_string(c.working_weekdays, ','), '') || '|' || coalesce(c.week_start_day::text, ''))
  from countries c where c.code = p_country_code;
$$;
revoke all on function public.leave_calendar_fingerprint(text, int) from public, anon, authenticated;

-- 'confirmed'      HR confirmed this calendar and nothing in it has changed since
-- 'none_entered'   no public holiday is recorded for the year
-- 'not_confirmed'  holidays are recorded but HR has not confirmed that the calendar is complete
-- 'changed'        HR confirmed it, and a holiday or the working week changed afterwards
create or replace function public.leave_calendar_year_state(p_country_code text, p_year int)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_print text;
begin
  if not exists (select 1 from public_holidays h where h.country_code = p_country_code
                 and h.holiday_date >= make_date(p_year, 1, 1) and h.holiday_date <= make_date(p_year, 12, 31)) then
    return 'none_entered';
  end if;
  select c.calendar_fingerprint into v_print from leave_calendar_confirmations c
   where c.country_code = p_country_code and c.calendar_year = p_year and c.status = 'current';
  if not found then
    return 'not_confirmed';
  end if;
  if v_print is distinct from leave_calendar_fingerprint(p_country_code, p_year) then
    return 'changed';
  end if;
  return 'confirmed';
end;
$$;
revoke all on function public.leave_calendar_year_state(text, int) from public, anon, authenticated;

-- The first year of the range whose calendar the count needs and that is not confirmed: {"year", "reason"}; NULL when nothing is missing.
create or replace function public.leave_calendar_gap(p_country_code text, p_start date, p_end date, p_leave_type_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_payload jsonb;
  v_year int;
  v_state text;
begin
  select pv.payload into v_payload
  from policy_versions pv
  where pv.country_code = p_country_code and pv.policy_type = 'leave_rules' and pv.status = 'active'
    and pv.effective_from <= p_start and (pv.effective_to is null or pv.effective_to >= p_start)
  order by pv.version_no desc
  limit 1;
  if not found then
    return null;
  end if;
  if p_leave_type_code is distinct from 'recovery'
     and coalesce(v_payload ->> 'deduction_mode', '') = 'calendarDays'
     and (v_payload -> 'extend_for_holidays') is distinct from 'true'::jsonb then
    return null;
  end if;
  for v_year in select y from generate_series(extract(year from p_start)::int, extract(year from p_end)::int) y loop
    v_state := leave_calendar_year_state(p_country_code, v_year);
    if v_state <> 'confirmed' then
      return jsonb_build_object('year', v_year, 'reason', v_state);
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.leave_calendar_gap(text, date, date, text) from public, anon, authenticated;

-- The sentence a person reads when a request cannot be counted. It says what is missing and who puts it right.
create or replace function public.leave_calendar_gap_message(p_gap jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_gap ->> 'reason'
    when 'none_entered' then format('The public holidays for %s have not been entered for your country yet, so the days of this request cannot be counted. Ask HR to add the %s public holidays and confirm the calendar, then send the request again.', p_gap ->> 'year', p_gap ->> 'year')
    when 'changed' then format('The %s public holiday calendar for your country was changed after HR confirmed it, so the days of this request cannot be counted until HR confirms it again. An HR Admin who manages public holidays does this on the Holidays page. Then send the request again.', p_gap ->> 'year')
    else format('The %s public holiday calendar for your country has holidays entered but HR has not confirmed that it is complete, so the days of this request cannot be counted. An HR Admin who manages public holidays confirms it on the Holidays page. Then send the request again.', p_gap ->> 'year')
  end;
$$;
revoke all on function public.leave_calendar_gap_message(jsonb) from public, anon, authenticated;

-- HR confirms the calendar of one country and year as it stands now. A repeat with nothing changed writes nothing.
create or replace function public.hr_confirm_leave_calendar(p_country_code text, p_year int, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_print text;
  v_count int;
  v_cur public.leave_calendar_confirmations%rowtype;
  v_new public.leave_calendar_confirmations%rowtype;
  c public.countries%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only an HR Admin who manages public holidays for this country may confirm its calendar.' using errcode = '42501';
  end if;
  select * into c from public.countries where code = p_country_code;
  -- one answer for "no such country" and "not yours": the same people who may enter the holidays (policy public_holidays_write)
  if c.code is null or not public.has_role('hr_admin', null, p_country_code) then
    raise exception 'Only an HR Admin who manages public holidays for this country may confirm its calendar.' using errcode = '42501';
  end if;
  if p_year is null or p_year < 2000 or p_year > 2100 then
    raise exception 'Choose the year to confirm.';
  end if;
  if length(coalesce(v_note, '')) > 500 then
    raise exception 'The note must be 500 characters or fewer.';
  end if;
  perform pg_advisory_xact_lock(hashtext('leave_calendar:' || p_country_code || ':' || p_year::text));
  select count(*) into v_count from public.public_holidays h
   where h.country_code = p_country_code and h.holiday_date >= make_date(p_year, 1, 1) and h.holiday_date <= make_date(p_year, 12, 31);
  if v_count = 0 then
    raise exception 'No public holiday is entered for % yet. Add the holidays first, then confirm the calendar. Nothing was saved.', p_year;
  end if;
  v_print := public.leave_calendar_fingerprint(p_country_code, p_year);
  select * into v_cur from public.leave_calendar_confirmations x
   where x.country_code = p_country_code and x.calendar_year = p_year and x.status = 'current' for update;
  if v_cur.id is not null and v_cur.calendar_fingerprint = v_print then
    return jsonb_build_object('id', v_cur.id, 'country_code', p_country_code, 'year', p_year, 'holiday_count', v_cur.holiday_count,
      'confirmed_at', v_cur.confirmed_at, 'replayed', true);
  end if;
  if v_cur.id is not null then
    update public.leave_calendar_confirmations set status = 'superseded', superseded_at = now() where id = v_cur.id;
  end if;
  insert into public.leave_calendar_confirmations (country_code, calendar_year, holiday_count, calendar_fingerprint, working_weekdays, week_start_day, note, confirmed_by)
  values (p_country_code, p_year, v_count, v_print, c.working_weekdays, c.week_start_day, v_note, auth.uid())
  returning * into v_new;
  return jsonb_build_object('id', v_new.id, 'country_code', p_country_code, 'year', p_year, 'holiday_count', v_new.holiday_count,
    'confirmed_at', v_new.confirmed_at, 'replayed', false);
end;
$$;
revoke all on function public.hr_confirm_leave_calendar(text, int, text) from public, anon;
grant execute on function public.hr_confirm_leave_calendar(text, int, text) to authenticated;

-- For the Holidays page and anyone asking "is this year ready": one entry per year that has a holiday or a confirmation, per country.
-- Reference data like the holidays themselves, so any signed-in person may read it; may_confirm says whether the caller can put it right.
create or replace function public.leave_calendar_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'country_code', y.country_code, 'year', y.yr, 'state', public.leave_calendar_year_state(y.country_code, y.yr),
             'holiday_count', (select count(*) from public.public_holidays h where h.country_code = y.country_code and extract(year from h.holiday_date)::int = y.yr),
             'confirmed_at', x.confirmed_at, 'confirmed_holiday_count', x.holiday_count,
             'confirmed_by_name', (select pr.full_name from public.profiles pr where pr.id = x.confirmed_by),
             'may_confirm', public.has_role('hr_admin', null, y.country_code))
           order by y.country_code, y.yr)
      from (select h.country_code, extract(year from h.holiday_date)::int as yr from public.public_holidays h
            union
            select k.country_code, k.calendar_year from public.leave_calendar_confirmations k where k.status = 'current') y
      left join public.leave_calendar_confirmations x on x.country_code = y.country_code and x.calendar_year = y.yr and x.status = 'current'), '[]'::jsonb);
end;
$$;
revoke all on function public.leave_calendar_status() from public, anon;
grant execute on function public.leave_calendar_status() to authenticated;

-- =====================================================================================================================================
-- D. Balance position and the advance limit
-- =====================================================================================================================================

alter table public.leave_requests add column if not exists advance_days numeric(5,2) check (advance_days is null or advance_days > 0);
comment on column public.leave_requests.advance_days is
  'Annual Leave only: the days of this request that were asked for as an advance (beyond the HR-confirmed balance after existing bookings) when it was sent. NULL = none, or the balance was not HR-confirmed.';

create or replace function public.leave_advance_limit_days()
returns numeric
language sql
immutable
set search_path = public
as $$ select 10::numeric $$;
revoke all on function public.leave_advance_limit_days() from public, anon, authenticated;

-- One person's position for one leave type and one request of p_days. Internal (no grants): the callers check who is asking.
--   annual    available = the ledger balance (approved leave, future leave included, is already taken off); pending = other requests still
--             waiting; projected = available - pending - p_days. confirmed = HR has a current confirmation of the Annual balance.
--             The advance figures are worked out only when confirmed (an unconfirmed balance is never treated as zero).
--   recovery  available = the shared spendable Recovery figure; no advance exists.
--   other     no balance is kept: only the charge is reported.
create or replace function public.leave_balance_position(p_employee_id uuid, p_leave_type_code text, p_days numeric, p_exclude_request uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_available numeric;
  v_pending numeric;
  v_booked numeric;
  v_projected numeric;
  v_confirmed boolean := null;
  v_through date;
  v_existing numeric := null;
  v_after numeric := null;
  v_needed numeric := null;
  v_today date;
  v_kind text;
  v_conf jsonb := null;
  v_limit numeric := leave_advance_limit_days();
begin
  select (now() at time zone country_timezone(e.country_code))::date into v_today from employees e where e.id = p_employee_id;

  select coalesce(sum(r.total_days), 0) into v_pending
  from leave_requests r
  where r.employee_id = p_employee_id and r.leave_type_code = p_leave_type_code and r.status in ('submitted', 'pending_approval')
    and r.deleted_at is null and (p_exclude_request is null or r.id <> p_exclude_request);
  select coalesce(sum(r.total_days), 0) into v_booked
  from leave_requests r
  where r.employee_id = p_employee_id and r.leave_type_code = p_leave_type_code and r.status = 'approved' and r.end_date >= v_today
    and r.deleted_at is null and (p_exclude_request is null or r.id <> p_exclude_request);

  if p_leave_type_code = 'annual' then
    v_kind := 'annual';
    select coalesce(sum(l.amount_days), 0) into v_available from leave_ledger l where l.employee_id = p_employee_id and l.leave_type_code = 'annual';
    -- (round 2, rehire) Days of an EARLIER employment period that are still isolated (payment not tracked, 20270126000500) are not available in the new period.
    if to_regprocedure('public._hr_annual_isolated_days(uuid)') is not null then
      execute 'select $1 - public._hr_annual_isolated_days($2)' into v_available using v_available, p_employee_id;
    end if;
    -- Round 2: "confirmed" means a current HR confirmation that still describes the ledger (leave_annual_confirmation_state, block D2).
    -- An absent or out-of-date confirmation gives no advance figures: the shortfall is not known, and is never treated as zero.
    v_conf := leave_annual_confirmation_state(p_employee_id);
    v_confirmed := (v_conf ->> 'state') = 'confirmed';
    v_through := (v_conf ->> 'confirmed_through')::date;
    v_projected := v_available - v_pending - coalesce(p_days, 0);
    if v_confirmed then
      v_existing := greatest(0, -(v_available - v_pending));
      v_after := greatest(0, -v_projected);
      v_needed := greatest(0, v_after - v_existing);
    end if;
  elsif p_leave_type_code = 'recovery' then
    v_kind := 'recovery';
    v_available := comp_day_spendable(p_employee_id);
    -- (round 2, Q07 / Q17, closed at integration; same rule as recovery_usable_guard) Days waiting for HR (a credit on hold, or with no
    -- date) cannot be booked, so "available" is the USABLE figure of recovery_credit_position, the one the refusals quote. Both functions are
    -- created later in this file (part B), hence the lookup and the dynamic call; with the owner's switch off the figure is as before.
    if v_available is not null and to_regprocedure('public.recovery_credit_position(uuid)') is not null and to_regprocedure('public.hr_integrity_enabled(text)') is not null then
      execute 'select case when public.hr_integrity_enabled(''recovery_review_blocks_use'') then (public.recovery_credit_position($1) ->> ''usable'')::numeric else $2 end'
        into v_available using p_employee_id, v_available;
    end if;
    select true, c.confirmed_through into v_confirmed, v_through
    from leave_balance_confirmations c where c.employee_id = p_employee_id and c.leave_kind = 'recovery' and c.status = 'current';
    v_confirmed := coalesce(v_confirmed, false);
    v_projected := case when v_available is null then null else v_available - v_pending - coalesce(p_days, 0) end;
  else
    v_kind := 'none';
  end if;

  return jsonb_build_object(
    'kind', v_kind,
    'days', p_days,
    'available', v_available,
    'pending', v_pending,
    'booked', v_booked,
    'projected', v_projected,
    'confirmed', v_confirmed,
    'confirmed_through', v_through,
    'confirmation_state', v_conf ->> 'state',
    'confirmation_reason', v_conf ->> 'reason',
    'shortfall', case when v_projected is null then null else greatest(0, -v_projected) end,
    'existing_advance', v_existing,
    'advance_needed', v_needed,
    'advance_after', v_after,
    'advance_limit', case when v_kind = 'annual' then v_limit else null end,
    'over_limit', case when v_after is null then null else v_after > v_limit end
  );
end;
$$;
revoke all on function public.leave_balance_position(uuid, text, numeric, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- D2 (HR Batch 1 round 2, Q01 / Q30 / F7): is HR's confirmation of the Annual balance still usable?
-- ---------------------------------------------------------------------------------------------------------------------------------------
-- {"state", "reason", "confirmed_through", "confirmation_id"}. No time limit is invented: a confirmation goes out of date only on facts
-- already recorded.
--   'none'       no current confirmation
--   'stale'      a current confirmation exists but no longer describes the balance: HR's own record holds it for review; or it is dated
--                before the current joining date; or, after it was made, the Annual ledger gained an entry that no confirmation and no
--                second reviewer stands behind (an adjustment or opening balance outside the review, or a reversal that names no entry)
--   'confirmed'  otherwise. Approved leave, its cancellation, a reviewed balance change and a later confirmation are ordinary movements
--                and do not make a confirmation stale.
create or replace function public.leave_annual_confirmation_state(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c leave_balance_confirmations%rowtype;
  v_hire date;
begin
  select * into c from leave_balance_confirmations x where x.employee_id = p_employee_id and x.leave_kind = 'annual' and x.status = 'current';
  if c.id is null then
    return jsonb_build_object('state', 'none', 'reason', 'HR has not confirmed this Annual Leave balance yet.', 'confirmed_through', null, 'confirmation_id', null);
  end if;
  select e.hire_date into v_hire from employees e where e.id = p_employee_id;
  if c.outcome <> 'confirmed' then
    return jsonb_build_object('state', 'stale', 'reason', 'HR''s confirmation of this Annual Leave balance is held for review.', 'confirmed_through', c.confirmed_through, 'confirmation_id', c.id);
  end if;
  if v_hire is not null and c.confirmed_through < v_hire then
    return jsonb_build_object('state', 'stale', 'reason', 'HR''s confirmation of this Annual Leave balance is dated before the current joining date.', 'confirmed_through', c.confirmed_through, 'confirmation_id', c.id);
  end if;
  if exists (
    select 1 from leave_ledger l
    where l.employee_id = p_employee_id and l.leave_type_code = 'annual' and l.created_at > c.boundary_at
      and ((l.entry_type = 'adjustment' and coalesce(l.reference_type, '') not in ('balance_confirmation', 'balance_change_review'))
           or (l.entry_type = 'reversal' and l.reversal_of_id is null and coalesce(l.reference_type, '') <> 'balance_change_review'))
  ) then
    return jsonb_build_object('state', 'stale', 'reason', 'The Annual Leave balance was changed after HR confirmed it, by an entry that was not reviewed.', 'confirmed_through', c.confirmed_through, 'confirmation_id', c.id);
  end if;
  return jsonb_build_object('state', 'confirmed', 'reason', null, 'confirmed_through', c.confirmed_through, 'confirmation_id', c.id);
end;
$$;
revoke all on function public.leave_annual_confirmation_state(uuid) from public, anon, authenticated;

-- =====================================================================================================================================
-- A. leave_requests: the only writers are the functions
-- =====================================================================================================================================

drop policy if exists leave_requests_insert on public.leave_requests;
drop policy if exists leave_requests_update_self on public.leave_requests;
drop policy if exists leave_requests_update_hr on public.leave_requests;
revoke insert, update, delete, truncate on public.leave_requests from public, anon, authenticated;

create or replace function public.leave_requests_integrity_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_signed boolean := auth.uid() is not null;
  v_leave_sum numeric;
  v_leave_n int;
  v_comp_sum numeric;
  v_comp_n int;
begin
  if tg_op = 'INSERT' then
    -- A trusted context with no signed-in person (migrations, owner SQL, fixtures) is not second-guessed, the rule every other guard here follows.
    if v_signed then
      if new.status <> 'submitted' or new.decided_at is not null or new.deleted_at is not null then
        raise exception 'A new leave request starts as submitted. Nothing was saved.' using errcode = '23514';
      end if;
      if not exists (select 1 from employees e where e.id = new.employee_id and e.user_id = auth.uid() and e.deleted_at is null) then
        raise exception 'A leave request can only be sent by the person taking the leave.' using errcode = '42501';
      end if;
      -- Round 2 (Q12, closed at integration): a request whose first day has already passed, by the employee's own calendar day (the country's
      -- time zone), needs a reason. The form and the server action already ask for it; this is the same rule for a direct call. Only the
      -- missing reason is refused, never the age of the dates: a request more than seven days back is kept and shown on HR's work list.
      if nullif(btrim(coalesce(new.reason, '')), '') is null
         and new.start_date < (select (now() at time zone public.country_timezone(e.country_code))::date from employees e where e.id = new.employee_id) then
        raise exception 'These dates have already begun, so the request needs a reason. Add the reason, then send it again. Nothing was sent.'
          using errcode = '23514', hint = 'past_date_reason_needed';
      end if;
    end if;
    return new;
  end if;

  if v_signed then
    if new.employee_id is distinct from old.employee_id or new.leave_type_code is distinct from old.leave_type_code
       or new.start_date is distinct from old.start_date or new.end_date is distinct from old.end_date
       or new.half_day_start is distinct from old.half_day_start or new.half_day_end is distinct from old.half_day_end
       or new.total_days is distinct from old.total_days or new.advance_days is distinct from old.advance_days then
      -- Round 2 (Q14): the one way the dates and days of a leave request change is an amendment of APPROVED leave that the assigned manager
      -- has just approved (leave_change_apply_decision). The row must become exactly what was asked for; nothing else may move.
      if not (old.status = 'approved' and new.status = 'approved'
              and new.employee_id = old.employee_id and new.leave_type_code = old.leave_type_code and new.advance_days is not distinct from old.advance_days
              and exists (
                select 1 from public.leave_change_requests c join public.approvals a on a.id = c.approval_id
                where c.leave_request_id = new.id and c.kind = 'amend' and c.status = 'waiting_manager'
                  and a.decision = 'approved' and a.approver_id = auth.uid()
                  and c.new_start_date = new.start_date and c.new_end_date = new.end_date
                  and c.new_half_day_start = new.half_day_start and c.new_half_day_end = new.half_day_end and c.new_days = new.total_days)) then
        raise exception 'The dates and days of a leave request cannot be changed directly. For approved leave, ask for a change of dates from My Leave: it takes effect when the manager approves it.' using errcode = '23514';
      end if;
    end if;

    if new.status is distinct from old.status then
      if old.status = 'submitted' and new.status in ('pending_approval', 'approved', 'rejected', 'cancelled') then
        null;
      elsif old.status = 'pending_approval' and new.status in ('approved', 'rejected', 'cancelled') then
        null;
      elsif old.status = 'approved' and new.status = 'cancelled' then
        -- Round 2 (Q14): approved leave is cancelled only by the assigned manager's approval of the employee's ask, on every signed-in path.
        if not exists (
          select 1 from public.leave_change_requests c join public.approvals a on a.id = c.approval_id
          where c.leave_request_id = new.id and c.kind = 'cancel' and c.status = 'waiting_manager'
            and a.decision = 'approved' and a.approver_id = auth.uid()) then
          raise exception 'Approved leave is cancelled only after the manager approves the cancellation. Nothing was changed.' using errcode = '23514';
        end if;
      elsif old.status = 'cancelled' then
        raise exception 'This leave request was cancelled, so there is nothing to decide. Refresh the page.' using errcode = '23514';
      elsif new.status = 'cancelled' then
        raise exception 'This request can no longer be cancelled (status: %)', old.status using errcode = '23514';
      else
        raise exception 'This leave request is % and cannot be changed to %.', old.status, new.status using errcode = '23514';
      end if;
    elsif old.status in ('approved', 'rejected', 'cancelled') and new.decided_at is distinct from old.decided_at then
      -- a second decision arriving for a request that is already settled (the status would not change, the ledger would)
      raise exception 'This leave request was already % and cannot be decided again. Refresh the page.', old.status using errcode = '23514';
    end if;

    if new.status = 'approved' and old.status in ('submitted', 'pending_approval') then
      if not exists (select 1 from approvals a where a.entity_type = 'leave_request' and a.entity_id = new.id and a.decision = 'approved') then
        raise exception 'A leave request is approved only through its approval step. Nothing was saved.' using errcode = '23514';
      end if;
      select coalesce(sum(-l.amount_days), 0), count(*) into v_leave_sum, v_leave_n
      from leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = new.id and l.entry_type = 'deduction';
      select coalesce(sum(-c.days), 0), count(*) into v_comp_sum, v_comp_n
      from comp_day_ledger c where c.reference_type = 'leave_request' and c.reference_id = new.id and c.entry_type = 'redeemed';
      if v_leave_n > 1 or v_comp_n > 1 or v_leave_sum + v_comp_sum <> new.total_days then
        raise exception 'The days taken off the balance (%) do not match the days of this request (%). Nothing was saved.', v_leave_sum + v_comp_sum, new.total_days using errcode = '23514';
      end if;
    end if;
  end if;

  -- Every signed-in path: a cancellation closes its pending step in the same transaction, so a withdrawn request can never be decided afterwards.
  -- cancel_leave_request() already holds these rows; any other path that reaches here while a decision is in flight is refused at once
  -- instead of waiting on a lock the decision cannot release to it. Owner maintenance (no signed-in person, for example the pre-launch
  -- cleanup pack) closes its own steps with its own marker and is left to do so.
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' and auth.uid() is not null then
    begin
      perform 1 from approvals a
      where a.entity_type = 'leave_request' and a.entity_id = new.id and a.decision = 'pending'
      for update nowait;
    exception when lock_not_available then
      raise exception 'This leave request is being decided right now. Refresh the page and try again.' using errcode = '55P03';
    end;
    update approvals a
    set decision = 'cancelled', decided_at = now(),
        comments = coalesce(a.comments, case when exists (select 1 from employees e where e.id = new.employee_id and e.user_id = auth.uid())
                                             then 'Cancelled by requester' else 'Closed because the leave request was cancelled' end)
    where a.entity_type = 'leave_request' and a.entity_id = new.id and a.decision = 'pending';
  end if;

  return new;
end;
$$;
revoke all on function public.leave_requests_integrity_guard() from public, anon, authenticated;

drop trigger if exists leave_requests_integrity_guard on public.leave_requests;
create trigger leave_requests_integrity_guard
  before insert or update on public.leave_requests
  for each row execute function public.leave_requests_integrity_guard();

-- Approved -> cancelled: the NET amount still charged comes back once, linked to the deduction it reverses (a half day HR already restored is
-- not returned again; leave_ledger_restore_guard caps the total). The Recovery part goes back to the credit it came from. Runs for every path.
create or replace function public.leave_requests_cancel_reversal()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row record;
  v_net numeric;
  v_note text := case when auth.uid() is null then 'Reversed: leave request cancelled (no signed-in person; recorded against the original entry''s creator)'
                      else 'Reversed: leave request cancelled before it started' end;
begin
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || new.employee_id::text));

  for v_row in
    select l.* from leave_ledger l
    where l.reference_type = 'leave_request' and l.reference_id = new.id and l.amount_days < 0
  loop
    select -v_row.amount_days - coalesce(sum(r.amount_days), 0) into v_net from leave_ledger r where r.reversal_of_id = v_row.id;
    if v_net > 0 then
      insert into leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by)
      values (v_row.employee_id, v_row.leave_type_code, current_date, 'reversal', v_net, 'leave_request', new.id, v_row.id, v_note, coalesce(auth.uid(), v_row.created_by));
    end if;
  end loop;

  for v_row in
    select c.* from comp_day_ledger c
    where c.reference_type = 'leave_request' and c.reference_id = new.id and c.days < 0
      and not exists (select 1 from comp_day_ledger r where r.reversal_of_id = c.id)
  loop
    insert into comp_day_ledger (employee_id, txn_date, entry_type, days, reference_type, reference_id, reversal_of_id, created_by)
    values (v_row.employee_id, current_date, 'reversal', -v_row.days, 'leave_request', new.id, v_row.id, coalesce(auth.uid(), v_row.created_by));
  end loop;
  return null;
end;
$$;
revoke all on function public.leave_requests_cancel_reversal() from public, anon, authenticated;

drop trigger if exists leave_requests_cancel_reversal on public.leave_requests;
create trigger leave_requests_cancel_reversal
  after update of status on public.leave_requests
  for each row when (old.status = 'approved' and new.status = 'cancelled')
  execute function public.leave_requests_cancel_reversal();

-- =====================================================================================================================================
-- B. approvals: a leave step exists and is decided only while its request is waiting
-- =====================================================================================================================================

create or replace function public.leave_approval_source_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status request_status;
  v_found boolean;
begin
  if new.entity_type <> 'leave_request' or auth.uid() is null then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.decision is not distinct from old.decision then
      return new;
    end if;
    if old.decision <> 'pending' then
      raise exception 'This approval has already been decided' using errcode = '23514';
    end if;
    if new.decision not in ('approved', 'rejected') then
      return new;   -- closing a pending step (a cancellation) needs no waiting request
    end if;
  elsif new.decision <> 'pending' then
    return new;
  end if;

  -- The request's row lock, taken after the step's own lock: the order a decision has always used. cancel_leave_request() takes the same order.
  select r.status, true into v_status, v_found from leave_requests r where r.id = new.entity_id and r.deleted_at is null for update;
  if v_found is not true then
    raise exception 'This leave request no longer exists, so there is nothing to decide. Refresh the page.' using errcode = '23514';
  end if;
  if v_status not in ('submitted', 'pending_approval') then
    if v_status = 'cancelled' then
      raise exception 'This leave request was cancelled by the person who sent it, so there is nothing to decide. Refresh the page.' using errcode = '23514';
    end if;
    raise exception 'This leave request is no longer waiting for a decision (status: %). Refresh the page.', v_status using errcode = '23514';
  end if;

  if tg_op = 'INSERT' and exists (
    select 1 from approvals a where a.entity_type = 'leave_request' and a.entity_id = new.entity_id and a.decision = 'pending'
  ) then
    raise exception 'This leave request is already waiting for a decision.' using errcode = '23505';
  end if;
  return new;
end;
$$;
revoke all on function public.leave_approval_source_guard() from public, anon, authenticated;

drop trigger if exists approvals_leave_source_guard on public.approvals;
create trigger approvals_leave_source_guard
  before insert or update of decision on public.approvals
  for each row execute function public.leave_approval_source_guard();

-- =====================================================================================================================================
-- Submit and cancel (owned by this area; complete successors)
-- =====================================================================================================================================

-- The full entry point. p_confirm_advance: the requester has seen the shortfall and asks for those days as advance leave.
create or replace function public.submit_leave_request(
  p_leave_type_code text,
  p_start_date date,
  p_end_date date,
  p_half_day_start boolean,
  p_half_day_end boolean,
  p_total_days numeric,
  p_reason text,
  p_confirm_advance boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee_id uuid;
  v_request_id uuid;
  v_country text;
  v_expected numeric;
  v_gap jsonb;
  v_pos jsonb;
  v_advance numeric := null;
begin
  if auth.uid() is null then
    raise exception 'Sign in to request leave.' using errcode = '42501';
  end if;
  select id, country_code into v_employee_id, v_country from employees where user_id = auth.uid() and deleted_at is null;
  if v_employee_id is null then
    raise exception 'No employee record is linked to your account.';
  end if;

  -- An incomplete calendar is said, never silently charged.
  -- Round 2: a calendar counts only once HR has confirmed it (block C2); the sentence says which year and who puts it right.
  v_gap := leave_calendar_gap(v_country, p_start_date, p_end_date, p_leave_type_code);
  if v_gap is not null then
    raise exception '%', leave_calendar_gap_message(v_gap) using errcode = '23514', hint = 'calendar_' || (v_gap ->> 'reason');
  end if;

  -- The stored charge must agree with the date calculation (the same rule as the app's computeLeaveDays), per leave type.
  -- Only enforced where an active leave policy covers the start date (the type guard refuses the request otherwise).
  v_expected := leave_expected_total_days(v_country, p_start_date, p_end_date, coalesce(p_half_day_start, false), coalesce(p_half_day_end, false), p_leave_type_code);
  if v_expected is not null and p_total_days is distinct from v_expected then
    raise exception 'The number of leave days (%) does not match these dates and your country''s calendar (%). Please resubmit.', p_total_days, v_expected;
  end if;

  -- Advance Annual Leave: only where HR has confirmed the balance. Serialised per person so two requests cannot both pass on the same balance.
  if p_leave_type_code = 'annual' then
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_employee_id::text));
    perform pg_advisory_xact_lock(hashtext('leave_ledger:' || v_employee_id::text));
    v_pos := leave_balance_position(v_employee_id, 'annual', p_total_days, null);
    if coalesce((v_pos ->> 'confirmed')::boolean, false) and (v_pos ->> 'advance_needed')::numeric > 0 then
      if (v_pos ->> 'over_limit')::boolean then
        raise exception 'This request needs % day(s) of advance Annual Leave. You already have % day(s) of advance outstanding and the limit is % at any one time, so at most % more can be asked for. Shorten the request or speak to HR. Nothing was sent.',
          trim_scale((v_pos ->> 'advance_needed')::numeric), trim_scale((v_pos ->> 'existing_advance')::numeric), trim_scale((v_pos ->> 'advance_limit')::numeric),
          trim_scale(greatest(0, (v_pos ->> 'advance_limit')::numeric - (v_pos ->> 'existing_advance')::numeric))
          using errcode = '23514';
      end if;
      if not coalesce(p_confirm_advance, false) then
        raise exception 'This request uses % day(s) more Annual Leave than you have after your existing bookings. Confirm on the form that you are asking for those days as advance leave, then send it again.',
          trim_scale((v_pos ->> 'advance_needed')::numeric)
          using errcode = '23514';
      end if;
      v_advance := (v_pos ->> 'advance_needed')::numeric;
    end if;
  end if;

  insert into leave_requests (employee_id, leave_type_code, start_date, end_date, half_day_start, half_day_end, total_days, reason, advance_days)
  values (v_employee_id, p_leave_type_code, p_start_date, p_end_date, coalesce(p_half_day_start, false), coalesce(p_half_day_end, false), p_total_days, p_reason, v_advance)
  returning id into v_request_id;

  -- Routing stays the single shared implementation; calling it here keeps the insert and the first step in one transaction.
  perform create_initial_approval('leave_request', v_request_id);

  return v_request_id;
end;
$$;
revoke all on function public.submit_leave_request(text, date, date, boolean, boolean, numeric, text, boolean) from public, anon;
grant execute on function public.submit_leave_request(text, date, date, boolean, boolean, numeric, text, boolean) to authenticated;

-- The existing 7-argument entry point: same rules, no advance stated.
create or replace function submit_leave_request(
  p_leave_type_code text,
  p_start_date date,
  p_end_date date,
  p_half_day_start boolean,
  p_half_day_end boolean,
  p_total_days numeric,
  p_reason text
)
returns uuid
language sql
security definer
set search_path = public
as $$
  select public.submit_leave_request(p_leave_type_code, p_start_date, p_end_date, p_half_day_start, p_half_day_end, p_total_days, p_reason, false);
$$;
revoke all on function public.submit_leave_request(text, date, date, boolean, boolean, numeric, text) from public, anon;
grant execute on function public.submit_leave_request(text, date, date, boolean, boolean, numeric, text) to authenticated;

-- =====================================================================================================================================
-- E2. Cancelling or changing APPROVED leave needs the manager (HR Batch 1 round 2: Q14, Q20, Q27; LEAVE-01, 09, 10, 11)
-- =====================================================================================================================================
-- The rule (owner answer 14): a request that is still waiting is withdrawn at once. Approved leave that has NOT started stays booked and
-- charged until the manager approves its cancellation or a change of dates; a rejection, a withdrawal or a failed save leaves the booking
-- exactly as it was; on approval only the net change is applied, once, as a reversal linked to the original deduction. Once leave has
-- STARTED nothing is returned here: the employee asks for the unused days, the manager confirms them with a written note, and HR
-- reconciles them through the existing "return unused days" balance change (prepared by one HR Admin, approved by another; section G),
-- whose cap on restorations means a half day HR already restored is never returned again.
--
--   * approvable_entity gains 'leave_change'. The step is an ordinary row of approvals with an assigned approver, decided through
--     decide_leave_approval -> approval_decide_internal (20270126000200, NOT replaced): that function checks the signed-in identity, the
--     active account and "only the assigned approver", records the decision, and does nothing more for an entity type it does not know.
--     The effect is applied by the trigger approvals_leave_change_apply below, in the same transaction; any refusal there rolls the
--     decision back, so a failed save keeps the original.
--   * leave_change_requests (new): one row per ask, at most one open per leave request. It keeps the original dates and days, what is
--     proposed, what was still charged when it was asked, and, once applied, the days returned and the remaining charge.
--   * "Before it starts" is the employee's own calendar day (leave_local_today: the country's time zone), in the request, at the decision
--     and on the screens (LEAVE-11).
--   * Lock order, the one a decision already uses: the step, the change, the leave request row, then the per-person ledger locks.
-- Not built here, and said on the screen instead: a change that needs MORE days than are booked (keep the booking and send a request for
-- the extra days, which goes through the balance, advance and limit checks), and a change of dates of leave charged to Recovery Leave
-- (ask to cancel it and send a new request). Changes no existing row. Repeatable.

do $$
begin
  if to_regprocedure('public.resolve_approver(text,uuid)') is null
     or to_regprocedure('public.is_c_level(uuid,uuid)') is null
     or to_regprocedure('public.is_manager_of(uuid)') is null
     or to_regprocedure('public.pay_session_active()') is null
     or to_regprocedure('public.decide_leave_approval(uuid,approval_decision,text)') is null
     or to_regtype('public.approvable_entity') is null then
    raise exception 'The approval functions this file builds on are missing. Install every migration up to 20270126000200 first. Nothing was changed.';
  end if;
end $$;

-- The new value is only ever used inside function bodies and as text in policies below, never as a literal of this transaction.
alter type public.approvable_entity add value if not exists 'leave_change';

-- The employee's own calendar day. p_now is a parameter so the midnight boundary can be shown exactly; every caller here uses now().
create or replace function public.leave_local_today(p_country_code text, p_now timestamptz default now())
returns date
language sql
stable
set search_path = public, pg_temp
as $$
  select (p_now at time zone public.country_timezone(p_country_code))::date;
$$;
revoke all on function public.leave_local_today(text, timestamptz) from public, anon;
grant execute on function public.leave_local_today(text, timestamptz) to authenticated;

create table if not exists public.leave_change_requests (
  id                       uuid primary key default gen_random_uuid(),
  leave_request_id         uuid not null references public.leave_requests(id),
  employee_id              uuid not null references public.employees(id),
  company_id               uuid not null references public.companies(id),
  kind                     text not null check (kind in ('cancel', 'amend', 'return_unused')),
  status                   text not null default 'waiting_manager' check (status in ('waiting_manager', 'waiting_hr', 'applied', 'rejected', 'withdrawn')),
  reason                   text check (reason is null or length(btrim(reason)) between 3 and 500),
  original_start_date      date not null,
  original_end_date        date not null,
  original_half_day_start  boolean not null,
  original_half_day_end    boolean not null,
  original_days            numeric(5,2) not null,
  charged_before           numeric(6,2) not null check (charged_before >= 0),
  new_start_date           date,
  new_end_date             date,
  new_half_day_start       boolean,
  new_half_day_end         boolean,
  new_days                 numeric(5,2) check (new_days is null or new_days > 0),
  unused_days              numeric(5,2) check (unused_days is null or unused_days > 0),
  days_returned            numeric(6,2) check (days_returned is null or days_returned >= 0),
  remaining_charge         numeric(6,2) check (remaining_charge is null or remaining_charge >= 0),
  approval_id              uuid references public.approvals(id),
  requested_by             uuid not null,
  requested_at             timestamptz not null default now(),
  manager_decided_by       uuid,
  manager_decided_at       timestamptz,
  manager_note             text check (manager_note is null or length(manager_note) <= 2000),
  closed_by                uuid,
  closed_at                timestamptz,
  balance_review_id        uuid,   -- the HR balance change (leave_balance_change_reviews, section G) that returned the unused days
  check (kind <> 'amend' or (new_start_date is not null and new_end_date is not null and new_end_date >= new_start_date
                             and new_half_day_start is not null and new_half_day_end is not null and new_days is not null)),
  check (kind <> 'return_unused' or (unused_days is not null and reason is not null)),
  check (kind <> 'amend' or reason is not null),
  check ((status in ('waiting_manager', 'waiting_hr')) = (closed_at is null)),
  check (status <> 'applied' or (days_returned is not null and remaining_charge is not null))
);
create unique index if not exists leave_change_requests_one_open on public.leave_change_requests (leave_request_id) where status in ('waiting_manager', 'waiting_hr');
create index if not exists idx_leave_change_requests_employee on public.leave_change_requests (employee_id, requested_at);
create index if not exists idx_leave_change_requests_company_open on public.leave_change_requests (company_id) where status in ('waiting_manager', 'waiting_hr');
create index if not exists idx_leave_change_requests_approval on public.leave_change_requests (approval_id);

alter table public.leave_change_requests enable row level security;
revoke all on public.leave_change_requests from public, anon, authenticated;
grant select on public.leave_change_requests to authenticated;
drop policy if exists leave_change_requests_select on public.leave_change_requests;
create policy leave_change_requests_select on public.leave_change_requests for select
  using (public.pay_session_active() and (
    employee_id = public.current_employee_id()
    or public.is_manager_of(employee_id)
    or public.has_role('hr_admin', company_id)
    or exists (select 1 from public.approvals a where a.id = approval_id and a.approver_id = auth.uid())));
drop trigger if exists audit_leave_change_requests on public.leave_change_requests;
create trigger audit_leave_change_requests after insert or update on public.leave_change_requests
  for each row execute function public.write_audit_log();

-- What one leave request has taken off the balances and what has come back so far. Internal.
create or replace function public.leave_request_charge(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_leave_rows int;
  v_leave_charged numeric;
  v_leave_returned numeric;
  v_deduction uuid;
  v_comp_rows int;
  v_comp_charged numeric;
  v_comp_returned numeric;
begin
  select count(*), coalesce(sum(-l.amount_days), 0), min(l.id::text)::uuid into v_leave_rows, v_leave_charged, v_deduction
  from public.leave_ledger l
  where l.reference_type = 'leave_request' and l.reference_id = p_request_id and l.entry_type = 'deduction' and l.amount_days < 0;
  select coalesce(sum(r.amount_days), 0) into v_leave_returned
  from public.leave_ledger r
  where r.amount_days > 0 and r.reversal_of_id in (
    select l.id from public.leave_ledger l
    where l.reference_type = 'leave_request' and l.reference_id = p_request_id and l.entry_type = 'deduction' and l.amount_days < 0);
  select count(*), coalesce(sum(-c.days), 0) into v_comp_rows, v_comp_charged
  from public.comp_day_ledger c
  where c.reference_type = 'leave_request' and c.reference_id = p_request_id and c.days < 0 and c.reversal_of_id is null;
  select coalesce(sum(r.days), 0) into v_comp_returned
  from public.comp_day_ledger r
  where r.days > 0 and r.reversal_of_id in (
    select c.id from public.comp_day_ledger c
    where c.reference_type = 'leave_request' and c.reference_id = p_request_id and c.days < 0 and c.reversal_of_id is null);
  return jsonb_build_object(
    'leave_rows', v_leave_rows, 'comp_rows', v_comp_rows,
    'deduction_id', case when v_leave_rows = 1 then v_deduction else null end,
    'charged', v_leave_charged + v_comp_charged,
    'returned', v_leave_returned + v_comp_returned,
    'remaining', greatest(0, v_leave_charged + v_comp_charged - v_leave_returned - v_comp_returned),
    'leave_remaining', greatest(0, v_leave_charged - v_leave_returned));
end;
$$;
revoke all on function public.leave_request_charge(uuid) from public, anon, authenticated;

-- Who decides a change to this person's approved leave: the person their leave requests go to now. A CEO or CTO's own leave goes to a
-- different active CEO or CTO for all companies (the route the request preview above already states). Never the person themselves.
-- NULL = nobody can be found; the change is then kept waiting and visible until a manager is assigned (leave_change_send_to_manager).
create or replace function public.leave_change_resolve_approver(p_employee_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_step text;
  v_user uuid;
begin
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  if e.id is null then return null; end if;
  if e.user_id is not null and public.is_c_level(e.user_id, e.company_id) then
    select ur.user_id into v_user from public.user_roles ur
     where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null and ur.user_id <> e.user_id
       and not exists (select 1 from public.employees e2 where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
       and exists (select 1 from public.profiles pr where pr.id = ur.user_id and pr.is_active and pr.account_status <> 'deactivated')
     order by ur.granted_at asc, ur.user_id asc limit 1;
    return v_user;
  end if;
  select s.approver_type into v_step
  from public.approval_workflows w join public.approval_workflow_steps s on s.workflow_id = w.id and s.step_order = 1
  where w.company_id = e.company_id and w.entity_type = 'leave_request' and w.is_active
  order by w.created_at limit 1;
  v_user := public.resolve_approver(coalesce(v_step, 'direct_manager'), e.id);
  if v_user is null or v_user is not distinct from e.user_id
     or not exists (select 1 from public.profiles pr where pr.id = v_user and pr.is_active and pr.account_status <> 'deactivated') then
    return null;
  end if;
  return v_user;
end;
$$;
revoke all on function public.leave_change_resolve_approver(uuid) from public, anon, authenticated;

create or replace function public.leave_change_json(c public.leave_change_requests)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_step public.approvals%rowtype;
begin
  select * into v_step from public.approvals a where a.id = c.approval_id;
  return jsonb_build_object(
    'id', c.id, 'leave_request_id', c.leave_request_id, 'employee_id', c.employee_id, 'kind', c.kind, 'status', c.status, 'reason', c.reason,
    'original_start_date', c.original_start_date, 'original_end_date', c.original_end_date,
    'original_half_day_start', c.original_half_day_start, 'original_half_day_end', c.original_half_day_end, 'original_days', c.original_days,
    'charged_before', c.charged_before,
    'new_start_date', c.new_start_date, 'new_end_date', c.new_end_date, 'new_half_day_start', c.new_half_day_start, 'new_half_day_end', c.new_half_day_end,
    'new_days', c.new_days, 'unused_days', c.unused_days,
    -- what approving it would return: everything still charged, the difference, or (after the start) nothing until HR has checked
    'days_to_return', case c.kind when 'cancel' then c.charged_before when 'amend' then greatest(0, c.charged_before - c.new_days) else c.unused_days end,
    'charge_after', case c.kind when 'cancel' then 0 when 'amend' then c.new_days else greatest(0, c.charged_before - c.unused_days) end,
    'days_returned', c.days_returned, 'remaining_charge', c.remaining_charge,
    'approval_id', case when v_step.decision = 'pending' then v_step.id else null end,
    'approver_id', case when v_step.decision = 'pending' then v_step.approver_id else null end,
    'approver_name', case when v_step.decision = 'pending' then (select p.full_name from public.profiles p where p.id = v_step.approver_id) else null end,
    'needs_manager', c.status = 'waiting_manager' and (v_step.id is null or v_step.decision <> 'pending'),
    'requested_at', c.requested_at, 'manager_decided_at', c.manager_decided_at, 'manager_note', c.manager_note,
    'manager_name', (select p.full_name from public.profiles p where p.id = c.manager_decided_by),
    'closed_at', c.closed_at);
end;
$$;
revoke all on function public.leave_change_json(public.leave_change_requests) from public, anon, authenticated;

-- Opens the step for the person who decides now. Internal: the callers hold the change row. Returns NULL when nobody can be found.
create or replace function public.leave_change_open_step(p_change_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.leave_change_requests%rowtype;
  v_approver uuid;
  v_step uuid;
  v_order int;
begin
  select * into c from public.leave_change_requests where id = p_change_id;
  v_approver := public.leave_change_resolve_approver(c.employee_id);
  if v_approver is null then
    return null;
  end if;
  select coalesce(max(a.step_order), 0) + 1 into v_order from public.approvals a where a.entity_type::text = 'leave_change' and a.entity_id = c.id;
  insert into public.approvals (entity_type, entity_id, step_order, approver_id, decision)
  values ('leave_change', c.id, v_order, v_approver, 'pending')
  returning id into v_step;
  update public.leave_change_requests set approval_id = v_step where id = c.id;
  return v_step;
end;
$$;
revoke all on function public.leave_change_open_step(uuid) from public, anon, authenticated;

-- The employee asks to cancel, to change the dates of, or (after the start) to return unused days of their own APPROVED leave.
-- Nothing is returned and the booking is not touched here. A repeat of the same ask returns the one already waiting.
create or replace function public.request_leave_change(
  p_request_id uuid, p_kind text, p_reason text default null,
  p_new_start_date date default null, p_new_end_date date default null,
  p_new_half_day_start boolean default null, p_new_half_day_end boolean default null,
  p_unused_days numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r public.leave_requests%rowtype;
  e public.employees%rowtype;
  c public.leave_change_requests%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_today date;
  v_charge jsonb;
  v_remaining numeric;
  v_missing int;
  v_days numeric;
  v_hs boolean := coalesce(p_new_half_day_start, false);
  v_he boolean := coalesce(p_new_half_day_end, false);
  v_other record;
  v_step uuid;
begin
  if auth.uid() is null then
    raise exception 'Leave request not found, or it is not yours to cancel' using errcode = '42501';
  end if;
  -- Ownership first, without a lock: one answer for "not found" and "not yours".
  select emp.* into e from public.leave_requests lr join public.employees emp on emp.id = lr.employee_id
  where lr.id = p_request_id and lr.deleted_at is null and emp.user_id = auth.uid();
  if e.id is null then
    raise exception 'Leave request not found, or it is not yours to cancel' using errcode = '42501';
  end if;
  if not public.pay_session_active() then
    raise exception 'This account is not active, so it cannot change leave.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('cancel', 'amend', 'return_unused') then
    raise exception 'Choose what to ask for: cancel the leave, change its dates, or return unused days.';
  end if;

  -- The leave request row, then the per-person ledger locks (the order an approval uses).
  select * into r from public.leave_requests where id = p_request_id for update;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));

  if r.status in ('submitted', 'pending_approval') then
    raise exception 'This request is still waiting for a decision, so it can be withdrawn at once from My Leave. Nothing was sent.' using errcode = '23514';
  elsif r.status <> 'approved' then
    raise exception 'This request can no longer be cancelled (status: %)', r.status using errcode = '23514';
  end if;

  -- One open ask per leave request. Read without a lock: a decision on it may be in flight and holds that row.
  select * into c from public.leave_change_requests x where x.leave_request_id = r.id and x.status in ('waiting_manager', 'waiting_hr');
  if c.id is not null then
    if c.kind = p_kind
       and (p_kind <> 'amend' or (c.new_start_date = p_new_start_date and c.new_end_date = p_new_end_date and c.new_half_day_start = v_hs and c.new_half_day_end = v_he))
       and (p_kind <> 'return_unused' or c.unused_days = p_unused_days) then
      return jsonb_build_object('replayed', true, 'change', public.leave_change_json(c));
    end if;
    raise exception 'A change to this leave is already waiting for a decision. Withdraw it first if you want to ask for something else. Nothing was sent.' using errcode = '23505';
  end if;

  if v_reason is not null and (length(v_reason) < 3 or length(v_reason) > 500) then
    raise exception 'The reason must be between 3 and 500 characters.';
  end if;
  if p_kind <> 'cancel' and v_reason is null then
    raise exception 'Give a reason: your manager reads it before deciding.';
  end if;

  v_today := public.leave_local_today(e.country_code);
  v_charge := public.leave_request_charge(r.id);
  v_remaining := (v_charge ->> 'remaining')::numeric;

  if p_kind in ('cancel', 'amend') and r.start_date <= v_today then
    raise exception 'An approved request can only be cancelled before it starts. This leave started on % (your local date is %), so nothing was changed. Ask to return the unused days instead: your manager confirms them and HR checks them.', r.start_date, v_today
      using errcode = '23514', hint = 'leave_started';
  end if;

  if p_kind = 'amend' then
    if p_new_start_date is null or p_new_end_date is null or p_new_end_date < p_new_start_date or p_new_end_date - p_new_start_date > 366 then
      raise exception 'Choose a new start date and a new end date on or after it.';
    end if;
    if p_new_start_date <= v_today then
      raise exception 'The new dates must start after today (%). Nothing was sent.', v_today using errcode = '23514';
    end if;
    if p_new_start_date = r.start_date and p_new_end_date = r.end_date and v_hs = r.half_day_start and v_he = r.half_day_end then
      raise exception 'These are the dates already booked, so there is nothing to change.';
    end if;
    if (v_charge ->> 'comp_rows')::int > 0 or (v_charge ->> 'leave_rows')::int <> 1 then
      raise exception 'The dates of leave taken from Recovery Leave cannot be changed here. Ask to cancel it; when your manager approves, send a new request. Nothing was sent.' using errcode = '23514';
    end if;
    v_missing := public.leave_calendar_missing_year(e.country_code, p_new_start_date, p_new_end_date, r.leave_type_code);
    if v_missing is not null then
      raise exception 'The public holidays for % have not been entered for your country yet, so the days of the new dates cannot be counted. Ask HR to add the % public holidays, then ask again. Nothing was sent.', v_missing, v_missing
        using errcode = '23514';
    end if;
    v_days := public.leave_expected_total_days(e.country_code, p_new_start_date, p_new_end_date, v_hs, v_he, r.leave_type_code);
    if v_days is null or v_days <= 0 then
      raise exception 'The days of the new dates cannot be counted (no active leave policy covers them, or they contain no day that is charged). Ask HR. Nothing was sent.' using errcode = '23514';
    end if;
    if v_days > v_remaining then
      raise exception 'The new dates need % day(s) and this booking is charged % day(s). To take more days, keep this booking and send a new request for the extra days. Nothing was sent.',
        trim_scale(v_days), trim_scale(v_remaining) using errcode = '23514', hint = 'needs_more_days';
    end if;
    select o.start_date, o.end_date into v_other from public.leave_requests o
    where o.employee_id = r.employee_id and o.id <> r.id and o.status in ('submitted', 'pending_approval', 'approved')
      and daterange(o.start_date, o.end_date, '[]') && daterange(p_new_start_date, p_new_end_date, '[]')
    limit 1;
    if found then
      raise exception 'The new dates overlap another leave request of yours (% to %). Nothing was sent.', v_other.start_date, v_other.end_date using errcode = '23514';
    end if;
  elsif p_kind = 'return_unused' then
    if r.start_date > v_today then
      raise exception 'This leave has not started yet (your local date is %). Ask to cancel it or to change its dates instead.', v_today using errcode = '23514';
    end if;
    if (v_charge ->> 'comp_rows')::int > 0 or (v_charge ->> 'leave_rows')::int <> 1 then
      raise exception 'This leave was taken from Recovery Leave, which is not returned here. Ask HR: they correct it in the Recovery record. Nothing was sent.' using errcode = '23514';
    end if;
    if p_unused_days is null or p_unused_days <= 0 or p_unused_days * 2 <> trunc(p_unused_days * 2) then
      raise exception 'Enter the unused days in whole or half days.';
    end if;
    if p_unused_days > v_remaining then
      raise exception 'Only % day(s) of this leave are still charged (% of the % booked were already returned), so % cannot be asked for. Nothing was sent.',
        trim_scale(v_remaining), trim_scale((v_charge ->> 'returned')::numeric), trim_scale((v_charge ->> 'charged')::numeric), trim_scale(p_unused_days)
        using errcode = '23514', hint = 'already_returned';
    end if;
  end if;

  insert into public.leave_change_requests (leave_request_id, employee_id, company_id, kind, reason,
      original_start_date, original_end_date, original_half_day_start, original_half_day_end, original_days, charged_before,
      new_start_date, new_end_date, new_half_day_start, new_half_day_end, new_days, unused_days, requested_by)
    values (r.id, e.id, e.company_id, p_kind, v_reason,
      r.start_date, r.end_date, r.half_day_start, r.half_day_end, r.total_days, v_remaining,
      case when p_kind = 'amend' then p_new_start_date end, case when p_kind = 'amend' then p_new_end_date end,
      case when p_kind = 'amend' then v_hs end, case when p_kind = 'amend' then v_he end, case when p_kind = 'amend' then v_days end,
      case when p_kind = 'return_unused' then p_unused_days end, auth.uid())
    returning * into c;
  v_step := public.leave_change_open_step(c.id);
  select * into c from public.leave_change_requests where id = c.id;
  return jsonb_build_object('replayed', false, 'change', public.leave_change_json(c));
end;
$$;
revoke all on function public.request_leave_change(uuid, text, text, date, date, boolean, boolean, numeric) from public, anon;
grant execute on function public.request_leave_change(uuid, text, text, date, date, boolean, boolean, numeric) to authenticated;

-- The employee takes their ask back while it waits. The booking was never touched, so nothing else changes.
create or replace function public.withdraw_leave_change(p_change_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.leave_change_requests%rowtype;
begin
  if auth.uid() is null or not exists (
    select 1 from public.leave_change_requests x join public.employees emp on emp.id = x.employee_id
    where x.id = p_change_id and emp.user_id = auth.uid()) then
    raise exception 'This change could not be found, or it is not yours to withdraw.' using errcode = '42501';
  end if;
  -- the step first, then the change: the order a decision takes, so the two wait for each other
  perform 1 from public.approvals a
  where a.entity_type::text = 'leave_change' and a.entity_id = p_change_id and a.decision = 'pending'
  for update;
  select * into c from public.leave_change_requests where id = p_change_id for update;
  if c.status = 'withdrawn' then
    return jsonb_build_object('replayed', true, 'change', public.leave_change_json(c));
  end if;
  if c.status not in ('waiting_manager', 'waiting_hr') then
    raise exception 'This change was already % and can no longer be withdrawn. Refresh the page.', replace(c.status, '_', ' ') using errcode = '23514';
  end if;
  if c.status = 'waiting_hr' and to_regclass('public.leave_balance_change_reviews') is not null and exists (
    select 1 from public.leave_balance_change_reviews b where b.leave_request_id = c.leave_request_id and b.source = 'leave_return' and b.status = 'waiting') then
    raise exception 'HR has already prepared the return of these days. Ask HR to withdraw it first. Nothing was changed.' using errcode = '23514';
  end if;
  update public.approvals a set decision = 'cancelled', decided_at = now(), comments = coalesce(a.comments, 'Withdrawn by the person who asked')
  where a.entity_type::text = 'leave_change' and a.entity_id = c.id and a.decision = 'pending';
  update public.leave_change_requests set status = 'withdrawn', closed_by = auth.uid(), closed_at = now() where id = c.id returning * into c;
  return jsonb_build_object('replayed', false, 'change', public.leave_change_json(c));
end;
$$;
revoke all on function public.withdraw_leave_change(uuid) from public, anon;
grant execute on function public.withdraw_leave_change(uuid) to authenticated;

-- Sends a waiting change to the person who decides NOW (the manager changed, left, or none was assigned when it was asked). The employee
-- or an HR Admin of the employee's company may do it; the earlier step is closed, so the previous reviewer can no longer decide it.
create or replace function public.leave_change_send_to_manager(p_change_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.leave_change_requests%rowtype;
  e public.employees%rowtype;
  v_new uuid;
  v_old public.approvals%rowtype;
begin
  select * into c from public.leave_change_requests where id = p_change_id;
  if c.id is not null then
    select * into e from public.employees where id = c.employee_id;
  end if;
  if auth.uid() is null or not public.pay_session_active() or c.id is null
     or not (e.user_id is not distinct from auth.uid() or public.has_role('hr_admin', e.company_id, e.country_code)) then
    raise exception 'This change could not be found, or you may not send it on.' using errcode = '42501';
  end if;
  select * into v_old from public.approvals a
  where a.entity_type::text = 'leave_change' and a.entity_id = p_change_id and a.decision = 'pending'
  for update;
  select * into c from public.leave_change_requests where id = p_change_id for update;
  if c.status <> 'waiting_manager' then
    raise exception 'This change is no longer waiting for a manager (it is %). Refresh the page.', replace(c.status, '_', ' ') using errcode = '23514';
  end if;
  v_new := public.leave_change_resolve_approver(c.employee_id);
  if v_new is null then
    raise exception 'Nobody can be found to decide this yet: no active manager is assigned to this person. An HR Admin assigns the manager on the employee''s profile; then send it again. The leave stays booked as it is.'
      using errcode = '23514', hint = 'no_manager';
  end if;
  if v_old.id is not null and v_old.approver_id = v_new then
    return jsonb_build_object('replayed', true, 'change', public.leave_change_json(c));
  end if;
  if v_old.id is not null then
    update public.approvals a set decision = 'cancelled', decided_at = now(), comments = coalesce(a.comments, 'Sent to the current manager instead')
    where a.id = v_old.id;
  end if;
  perform public.leave_change_open_step(c.id);
  select * into c from public.leave_change_requests where id = c.id;
  return jsonb_build_object('replayed', false, 'change', public.leave_change_json(c));
end;
$$;
revoke all on function public.leave_change_send_to_manager(uuid) from public, anon;
grant execute on function public.leave_change_send_to_manager(uuid) to authenticated;

-- The effect of the manager's decision, in the decision's own transaction. decide_leave_approval has already checked the signed-in identity,
-- the active account and that the caller is the assigned approver, and has recorded the decision; a refusal here rolls that back.
create or replace function public.leave_change_apply_decision()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.leave_change_requests%rowtype;
  e public.employees%rowtype;
  r public.leave_requests%rowtype;
  v_note text := nullif(btrim(coalesce(new.comments, '')), '');
  v_today date;
  v_charge jsonb;
  v_remaining numeric;
  v_missing int;
  v_days numeric;
  v_delta numeric;
begin
  if new.entity_type::text <> 'leave_change' then
    return null;
  end if;
  if old.decision <> 'pending' or new.decision not in ('approved', 'rejected') then
    return null;   -- a step closed by a withdrawal or a re-send: nothing to apply
  end if;
  if auth.uid() is null then
    raise exception 'A change to approved leave is decided by a signed-in person. Nothing was changed.' using errcode = '42501';
  end if;

  select * into c from public.leave_change_requests where id = new.entity_id for update;
  if c.id is null or c.status <> 'waiting_manager' or c.approval_id is distinct from new.id then
    raise exception 'This change to approved leave is no longer waiting for a decision (it was withdrawn, sent to someone else or already decided). Refresh the page.' using errcode = '23514';
  end if;
  select * into e from public.employees where id = c.employee_id;
  if e.user_id is not distinct from auth.uid() then
    raise exception 'You cannot decide a change to your own leave. Nothing was changed.' using errcode = '42501';
  end if;
  -- still the person who decides this employee's leave, at the moment of the decision
  if auth.uid() is distinct from public.leave_change_resolve_approver(c.employee_id) and not public.is_manager_of(c.employee_id) then
    raise exception 'You are no longer the person who decides this employee''s leave, so nothing was changed. The employee or HR sends this to the current manager.' using errcode = '42501', hint = 'stale_reviewer';
  end if;
  if length(coalesce(v_note, '')) > 2000 then
    raise exception 'The note must be 2000 characters or fewer.';
  end if;

  if new.decision = 'rejected' then
    update public.leave_change_requests
       set status = 'rejected', manager_decided_by = auth.uid(), manager_decided_at = now(), manager_note = v_note, closed_by = auth.uid(), closed_at = now()
     where id = c.id;
    return null;   -- the booking and its charge are exactly as they were
  end if;

  select * into r from public.leave_requests where id = c.leave_request_id for update;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || c.employee_id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || c.employee_id::text));
  if r.status <> 'approved' then
    raise exception 'This leave is no longer approved (it is %), so there is nothing to change. Reject this instead. Nothing was changed.', r.status using errcode = '23514';
  end if;
  v_today := public.leave_local_today(e.country_code);
  v_charge := public.leave_request_charge(r.id);
  v_remaining := (v_charge ->> 'remaining')::numeric;

  if c.kind = 'return_unused' then
    if v_note is null or length(v_note) < 3 then
      raise exception 'Say what you are confirming: which days were not taken and how you know. HR checks it before any day is returned. Nothing was saved.' using errcode = '23514', hint = 'manager_note_missing';
    end if;
    if c.unused_days > v_remaining then
      raise exception 'Only % day(s) of this leave are still charged, so % cannot be confirmed as unused. Reject this and ask the employee to ask again. Nothing was saved.',
        trim_scale(v_remaining), trim_scale(c.unused_days) using errcode = '23514';
    end if;
    -- nothing is returned here: HR reconciles the unused time (section G, a second HR reviewer posts the linked reversal)
    update public.leave_change_requests
       set status = 'waiting_hr', manager_decided_by = auth.uid(), manager_decided_at = now(), manager_note = v_note
     where id = c.id;
    return null;
  end if;

  if r.start_date <= v_today then
    raise exception 'This leave started on % (the employee''s local date is now %), so it can no longer be cancelled or moved. Reject this; the employee can then ask to return the unused days. Nothing was changed.', r.start_date, v_today
      using errcode = '23514', hint = 'leave_started';
  end if;
  if r.start_date <> c.original_start_date or r.end_date <> c.original_end_date or r.half_day_start <> c.original_half_day_start
     or r.half_day_end <> c.original_half_day_end or r.total_days <> c.original_days or v_remaining <> c.charged_before then
    raise exception 'The booking or its charge changed after this was asked. Reject this and ask the employee to send it again. Nothing was changed.' using errcode = '23514', hint = 'booking_changed';
  end if;

  if c.kind = 'cancel' then
    -- leave_requests_integrity_guard lets approved -> cancelled through only for this approved step; leave_requests_cancel_reversal returns
    -- the NET days once, each linked to the deduction it reverses.
    update public.leave_requests set status = 'cancelled', decided_at = now() where id = r.id;
    v_charge := public.leave_request_charge(r.id);
    update public.leave_change_requests
       set status = 'applied', manager_decided_by = auth.uid(), manager_decided_at = now(), manager_note = v_note, closed_by = auth.uid(), closed_at = now(),
           days_returned = c.charged_before - (v_charge ->> 'remaining')::numeric, remaining_charge = (v_charge ->> 'remaining')::numeric
     where id = c.id;
    return null;
  end if;

  -- amend: the dates move and only the difference comes back
  if c.new_start_date <= v_today then
    raise exception 'The new dates start on %, which is no longer in the future (the employee''s local date is now %). Reject this and ask the employee to send it again. Nothing was changed.', c.new_start_date, v_today
      using errcode = '23514';
  end if;
  if (v_charge ->> 'comp_rows')::int > 0 or (v_charge ->> 'leave_rows')::int <> 1 then
    raise exception 'This leave is not charged to the leave ledger as one entry, so its dates cannot be changed here. Reject this. Nothing was changed.' using errcode = '23514';
  end if;
  v_missing := public.leave_calendar_missing_year(e.country_code, c.new_start_date, c.new_end_date, r.leave_type_code);
  if v_missing is null then
    v_days := public.leave_expected_total_days(e.country_code, c.new_start_date, c.new_end_date, c.new_half_day_start, c.new_half_day_end, r.leave_type_code);
  end if;
  if v_days is null or v_days <> c.new_days then
    raise exception 'The calendar or the leave policy changed after this was asked, so the new dates no longer count as % day(s). Reject this and ask the employee to send it again. Nothing was changed.', trim_scale(c.new_days)
      using errcode = '23514', hint = 'days_changed';
  end if;
  v_delta := v_remaining - c.new_days;
  if v_delta < 0 then
    raise exception 'The new dates need more days than this booking is charged. Reject this. Nothing was changed.' using errcode = '23514';
  end if;
  begin
    update public.leave_requests
       set start_date = c.new_start_date, end_date = c.new_end_date, half_day_start = c.new_half_day_start, half_day_end = c.new_half_day_end, total_days = c.new_days
     where id = r.id;
  exception when exclusion_violation then
    raise exception 'The new dates overlap another leave request of this person. Reject this and ask the employee to choose other dates. Nothing was changed.' using errcode = '23514';
  end;
  if v_delta > 0 then
    insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
    values (r.employee_id, r.leave_type_code, v_today, 'reversal', v_delta, 'leave_change', c.id, (v_charge ->> 'deduction_id')::uuid,
            'Returned: the dates of this leave were changed with the manager''s approval (' || trim_scale(c.original_days)::text || ' day(s) booked, ' || trim_scale(c.new_days)::text || ' after the change)',
            auth.uid(), 'leave_change:' || c.id::text);
  end if;
  update public.leave_change_requests
     set status = 'applied', manager_decided_by = auth.uid(), manager_decided_at = now(), manager_note = v_note, closed_by = auth.uid(), closed_at = now(),
         days_returned = v_delta, remaining_charge = c.new_days
   where id = c.id;
  return null;
end;
$$;
revoke all on function public.leave_change_apply_decision() from public, anon, authenticated;

drop trigger if exists approvals_leave_change_apply on public.approvals;
create trigger approvals_leave_change_apply
  after update of decision on public.approvals
  for each row execute function public.leave_change_apply_decision();

-- A step for a change to approved leave is opened only by the functions above (never by a direct insert) and only for a waiting change.
create or replace function public.leave_change_step_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.entity_type::text <> 'leave_change' then
    return new;
  end if;
  if new.decision <> 'pending' or new.approver_id is null
     or not exists (select 1 from public.leave_change_requests c where c.id = new.entity_id and c.status = 'waiting_manager')
     or exists (select 1 from public.approvals a where a.entity_type::text = 'leave_change' and a.entity_id = new.entity_id and a.decision = 'pending')
     or exists (select 1 from public.leave_change_requests c join public.employees e on e.id = c.employee_id where c.id = new.entity_id and e.user_id = new.approver_id) then
    raise exception 'A step for a change to approved leave is opened only when the employee asks for the change. Nothing was saved.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.leave_change_step_guard() from public, anon, authenticated;
drop trigger if exists approvals_leave_change_step_guard on public.approvals;
create trigger approvals_leave_change_step_guard
  before insert on public.approvals
  for each row execute function public.leave_change_step_guard();

-- What the employee, the person deciding, the manager line and HR see on the request: the days first booked, what has come back and why,
-- what is still charged, what may be asked for now, and the change that is waiting.
create or replace function public.leave_request_change_state(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r public.leave_requests%rowtype;
  e public.employees%rowtype;
  v_charge jsonb;
  v_today date;
  v_open public.leave_change_requests%rowtype;
  v_first numeric;
  v_own boolean;
  v_simple boolean;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into r from public.leave_requests where id = p_request_id and deleted_at is null;
  if r.id is not null then
    select * into e from public.employees where id = r.employee_id;
  end if;
  if r.id is null or not (
    e.user_id is not distinct from auth.uid()
    or exists (select 1 from public.approvals a where a.entity_type = 'leave_request' and a.entity_id = r.id and a.approver_id = auth.uid())
    or exists (select 1 from public.leave_change_requests x join public.approvals a on a.id = x.approval_id where x.leave_request_id = r.id and a.approver_id = auth.uid())
    or public.is_manager_of(r.employee_id)
    or public.has_role('hr_admin', e.company_id, e.country_code)
  ) then
    raise exception 'This leave request could not be found, or you may not see it.' using errcode = '42501';
  end if;
  v_own := e.user_id is not distinct from auth.uid();
  v_today := public.leave_local_today(e.country_code);
  v_charge := public.leave_request_charge(r.id);
  v_simple := (v_charge ->> 'comp_rows')::int = 0 and (v_charge ->> 'leave_rows')::int = 1;
  select * into v_open from public.leave_change_requests x where x.leave_request_id = r.id and x.status in ('waiting_manager', 'waiting_hr');
  -- the days first booked: before any approved change of dates
  select x.original_days into v_first from public.leave_change_requests x where x.leave_request_id = r.id order by x.requested_at asc limit 1;
  return jsonb_build_object(
    'request_id', r.id, 'employee_id', r.employee_id, 'status', r.status, 'leave_type_code', r.leave_type_code,
    'start_date', r.start_date, 'end_date', r.end_date, 'total_days', r.total_days,
    'local_today', v_today, 'started', r.start_date <= v_today,
    'original_days', coalesce(v_first, r.total_days),
    'charged_days', (v_charge ->> 'charged')::numeric,
    'returned_days', (v_charge ->> 'returned')::numeric,
    'remaining_charge', (v_charge ->> 'remaining')::numeric,
    'returns', coalesce((
      select jsonb_agg(jsonb_build_object('date', x.txn_date, 'days', x.days, 'source', x.source) order by x.created_at)
      from (
        select l.txn_date, l.amount_days as days, coalesce(l.reference_type, 'other') as source, l.created_at
        from public.leave_ledger l
        where l.amount_days > 0 and l.reversal_of_id in (
          select d.id from public.leave_ledger d where d.reference_type = 'leave_request' and d.reference_id = r.id and d.entry_type = 'deduction')
        union all
        select c2.txn_date, c2.days, 'recovery' as source, c2.created_at
        from public.comp_day_ledger c2
        where c2.days > 0 and c2.reversal_of_id in (
          select d.id from public.comp_day_ledger d where d.reference_type = 'leave_request' and d.reference_id = r.id and d.days < 0)
      ) x), '[]'::jsonb),
    'can_withdraw_now', v_own and r.status in ('submitted', 'pending_approval'),
    'can_ask_cancel', v_own and r.status = 'approved' and r.start_date > v_today and v_open.id is null,
    'can_ask_change', v_own and r.status = 'approved' and r.start_date > v_today and v_open.id is null and v_simple,
    'can_ask_return', v_own and r.status = 'approved' and r.start_date <= v_today and v_open.id is null and v_simple and (v_charge ->> 'remaining')::numeric > 0,
    'open_change', case when v_open.id is null then null else public.leave_change_json(v_open) end,
    'history', coalesce((
      select jsonb_agg(public.leave_change_json(h) order by h.requested_at desc)
      from (select * from public.leave_change_requests x where x.leave_request_id = r.id and x.status not in ('waiting_manager', 'waiting_hr')
            order by x.requested_at desc limit 10) h), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.leave_request_change_state(uuid) from public, anon;
grant execute on function public.leave_request_change_state(uuid) to authenticated;

-- The caller's own leave on My Leave, in one read: every approved request that has not ended more than 93 days ago, and every request
-- that has a change on record. An empty array when no employee record is linked.
create or replace function public.my_leave_change_states()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_emp uuid;
  v_out jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select id into v_emp from public.employees where user_id = auth.uid() and deleted_at is null;
  if v_emp is null then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(public.leave_request_change_state(x.id)), '[]'::jsonb) into v_out
  from (
    select lr.id from public.leave_requests lr
    where lr.employee_id = v_emp and lr.deleted_at is null
      and ((lr.status = 'approved' and lr.end_date >= current_date - 93)
           or exists (select 1 from public.leave_change_requests c where c.leave_request_id = lr.id))
    order by lr.start_date desc limit 100
  ) x;
  return v_out;
end;
$$;
revoke all on function public.my_leave_change_states() from public, anon;
grant execute on function public.my_leave_change_states() to authenticated;

-- For the Approvals screen, in one read. 'to_decide': the changes whose open step is assigned to the caller. 'for_hr': for an HR Admin of
-- the employee's company (never their own leave), the changes that cannot move without HR: nobody to decide them, or unused days the
-- manager has confirmed and HR now reconciles on the employee's Leave tab.
create or replace function public.leave_changes_to_act_on()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_decide jsonb;
  v_hr jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  if not public.pay_session_active() then
    return jsonb_build_object('to_decide', '[]'::jsonb, 'for_hr', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'change', public.leave_change_json(c), 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
           'state', public.leave_request_change_state(lr.id)) order by c.requested_at), '[]'::jsonb) into v_decide
  from public.leave_change_requests c
  join public.approvals a on a.id = c.approval_id and a.decision = 'pending' and a.approver_id = auth.uid()
  join public.leave_requests lr on lr.id = c.leave_request_id
  join public.employees e on e.id = c.employee_id
  where c.status = 'waiting_manager';

  select coalesce(jsonb_agg(jsonb_build_object(
           'change', public.leave_change_json(c), 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
           'state', public.leave_request_change_state(lr.id),
           'needs', case when c.status = 'waiting_hr' then 'hr_reconciliation'
                         when a.id is null or a.decision <> 'pending' then 'no_manager'
                         else 'reviewer_cannot_act' end) order by c.requested_at), '[]'::jsonb) into v_hr
  from public.leave_change_requests c
  join public.leave_requests lr on lr.id = c.leave_request_id
  join public.employees e on e.id = c.employee_id
  left join public.approvals a on a.id = c.approval_id
  where c.status in ('waiting_manager', 'waiting_hr')
    and public.has_role('hr_admin', e.company_id, e.country_code)
    and e.user_id is distinct from auth.uid()
    and (c.status = 'waiting_hr'
         or a.id is null or a.decision <> 'pending'
         or a.approver_id is distinct from public.leave_change_resolve_approver(c.employee_id));
  return jsonb_build_object('to_decide', v_decide, 'for_hr', v_hr);
end;
$$;
revoke all on function public.leave_changes_to_act_on() from public, anon;
grant execute on function public.leave_changes_to_act_on() to authenticated;

-- REPLACES cancel_leave_request (previous body: 20270123000300, then this file's first version). A request that is still waiting is
-- withdrawn at once, as before. APPROVED leave is no longer cancelled here: the call records the ask and sends it to the manager
-- (request_leave_change); the booking and its charge stay until the manager approves. Nothing is reversed by this function on any path.
create or replace function cancel_leave_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request leave_requests%rowtype;
  v_status request_status;
begin
  if auth.uid() is null then
    raise exception 'Leave request not found, or it is not yours to cancel';
  end if;
  -- Ownership first, without a lock.
  select lr.status into v_status
  from leave_requests lr join employees e on e.id = lr.employee_id
  where lr.id = p_request_id and e.user_id = auth.uid();
  if not found then
    raise exception 'Leave request not found, or it is not yours to cancel';
  end if;

  -- Approved leave (Q14): the requester does not cancel it alone. The ask goes to the manager and the booking and its charge stay as they
  -- are until the manager approves (request_leave_change takes its own locks and reads the status again under them). Once the leave has
  -- started it refuses with the route for unused days. A repeat returns the ask that is already waiting.
  if v_status = 'approved' then
    perform public.request_leave_change(p_request_id, 'cancel', null);
    return;
  end if;

  -- Lock order: the pending step, then the request. A decision takes the same order, so a cancellation and a decision at the same instant
  -- wait for each other instead of deadlocking (LEAVE-10).
  perform 1 from approvals a
  where a.entity_type = 'leave_request' and a.entity_id = p_request_id and a.decision = 'pending'
  for update;

  select lr.* into v_request from leave_requests lr where lr.id = p_request_id for update;

  -- The approval won the race: the request is approved and charged. It is not reversed here; the requester asks the manager from My Leave.
  if v_request.status = 'approved' then
    raise exception 'This request was approved a moment ago, so it can no longer be withdrawn at once. Refresh the page: you can ask your manager to cancel it. Nothing was changed.'
      using errcode = '23514', hint = 'approved_meanwhile';
  end if;
  if v_request.status not in ('submitted', 'pending_approval') then
    raise exception 'This request can no longer be cancelled (status: %)', v_request.status;
  end if;

  -- The guard closes the pending step in the same transaction. Nothing was charged yet, so nothing is returned.
  update leave_requests set status = 'cancelled', decided_at = now() where id = p_request_id;
end;
$$;
revoke all on function public.cancel_leave_request(uuid) from public, anon;
grant execute on function public.cancel_leave_request(uuid) to authenticated;

-- =====================================================================================================================================
-- G. Independent review of a manual balance change
-- =====================================================================================================================================

create table if not exists public.leave_balance_change_reviews (
  id                uuid primary key default gen_random_uuid(),
  employee_id       uuid not null references public.employees(id),
  company_id        uuid not null references public.companies(id),
  source            text not null check (source in ('confirmation', 'adjustment', 'leave_return')),
  leave_kind        text not null check (leave_kind in ('annual', 'recovery', 'other')),
  leave_type_code   text not null,
  effective_date    date not null,
  mode              text check (mode is null or mode in ('fresh_start', 'imported_balance')),
  current_figure    numeric(7,2) not null,
  proposed_figure   numeric(7,2) not null,
  difference        numeric(7,2) not null check (difference <> 0),
  request           jsonb not null default '{}'::jsonb,
  leave_request_id  uuid references public.leave_requests(id),
  deduction_id      uuid references public.leave_ledger(id),
  reason            text not null check (length(btrim(reason)) between 3 and 500),
  reference         text not null check (length(btrim(reference)) between 2 and 200),
  status            text not null default 'waiting' check (status in ('waiting', 'approved', 'rejected', 'withdrawn')),
  prepared_by       uuid not null,
  prepared_at       timestamptz not null default now(),
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text check (decision_note is null or length(decision_note) <= 500),
  confirmation_id   uuid references public.leave_balance_confirmations(id),
  ledger_entry_id   uuid references public.leave_ledger(id),
  idempotency_key   text not null check (length(idempotency_key) between 1 and 200),
  check ((status = 'waiting' and decided_by is null and decided_at is null) or (status <> 'waiting' and decided_by is not null and decided_at is not null)),
  check (status <> 'approved' or decided_by <> prepared_by),
  check (source <> 'leave_return' or (leave_request_id is not null and deduction_id is not null and difference > 0))
);
create unique index if not exists leave_balance_change_reviews_one_waiting
  on public.leave_balance_change_reviews (employee_id, leave_type_code) where status = 'waiting';
create unique index if not exists leave_balance_change_reviews_key on public.leave_balance_change_reviews (idempotency_key, leave_type_code);
create index if not exists leave_balance_change_reviews_employee on public.leave_balance_change_reviews (employee_id, prepared_at);
create index if not exists leave_balance_change_reviews_company on public.leave_balance_change_reviews (company_id, status);

alter table public.leave_balance_change_reviews enable row level security;
revoke all on public.leave_balance_change_reviews from public, anon, authenticated;
grant select on public.leave_balance_change_reviews to authenticated;

drop policy if exists leave_balance_change_reviews_select_hr on public.leave_balance_change_reviews;
create policy leave_balance_change_reviews_select_hr on public.leave_balance_change_reviews for select
  using (public.has_role('hr_admin', company_id, (select e.country_code from public.employees e where e.id = employee_id)) and public.pay_session_active());
drop policy if exists leave_balance_change_reviews_active_session on public.leave_balance_change_reviews;
create policy leave_balance_change_reviews_active_session on public.leave_balance_change_reviews as restrictive for select using (public.pay_session_active());

-- A decided review is a permanent record; a waiting one may only be decided (never re-pointed at another person, figure or preparer).
create or replace function public.leave_balance_change_reviews_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A balance change review is a permanent record and cannot be deleted.' using errcode = '42501';
  end if;
  if old.status <> 'waiting' then
    -- the one permitted touch of a decided row: linking the single ledger entry an approval posted
    if old.status = 'approved' and old.ledger_entry_id is null and new.ledger_entry_id is not null
       and (to_jsonb(new) - 'ledger_entry_id') is not distinct from (to_jsonb(old) - 'ledger_entry_id') then
      return new;
    end if;
    raise exception 'This balance change was already %. Prepare a new one instead.', old.status using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['status', 'decided_by', 'decided_at', 'decision_note', 'confirmation_id', 'ledger_entry_id'])
     is distinct from (to_jsonb(old) - array['status', 'decided_by', 'decided_at', 'decision_note', 'confirmation_id', 'ledger_entry_id']) then
    raise exception 'A prepared balance change cannot be edited. Withdraw it and prepare it again.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.leave_balance_change_reviews_immutable() from public, anon, authenticated;
drop trigger if exists leave_balance_change_reviews_immutable on public.leave_balance_change_reviews;
create trigger leave_balance_change_reviews_immutable before update or delete on public.leave_balance_change_reviews
  for each row execute function public.leave_balance_change_reviews_immutable();

drop trigger if exists audit_leave_balance_change_reviews on public.leave_balance_change_reviews;
create trigger audit_leave_balance_change_reviews after insert or update on public.leave_balance_change_reviews
  for each row execute function public.write_audit_log();

-- Who may prepare or review: an HR Admin of the employee's company and country with an active session (the test the confirmation already
-- uses), never the employee whose balance it is. Same refusal text for a missing, other-company or non-HR caller.
create or replace function public.lbcr_assert_actor(p_employee_id uuid)
returns public.employees
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
begin
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  if auth.uid() is null or not public.pay_session_active() or e.id is null or not public.has_role('hr_admin', e.company_id, e.country_code) then
    raise exception 'Only HR Admin of this employee''s company may change leave balances.' using errcode = '42501';
  end if;
  if e.user_id is not null and e.user_id = auth.uid() then
    raise exception 'You cannot prepare, approve or post a change to your own leave balance. Another HR Admin of your company must do it.' using errcode = '42501';
  end if;
  return e;
end;
$$;
revoke all on function public.lbcr_assert_actor(uuid) from public, anon, authenticated;

create or replace function public.lbcr_json(r public.leave_balance_change_reviews)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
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
    'viewer_is_employee', exists (select 1 from public.employees e where e.id = r.employee_id and e.user_id = auth.uid()),
    'advance_outstanding', case when r.leave_kind = 'annual' and r.current_figure < 0 then -r.current_figure else null end
  );
$$;
revoke all on function public.lbcr_json(public.leave_balance_change_reviews) from public, anon, authenticated;

-- The reviews of one person: everything still waiting, plus the ten most recent decided ones. HR Admin of the company only.
create or replace function public.hr_leave_balance_change_reviews(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
begin
  select * into e from public.employees where id = p_employee_id and deleted_at is null;
  perform public.lbc_assert_hr(e.company_id, e.country_code);
  return jsonb_build_object(
    'waiting', coalesce((select jsonb_agg(public.lbcr_json(r) order by r.prepared_at)
                         from public.leave_balance_change_reviews r where r.employee_id = e.id and r.status = 'waiting'), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(public.lbcr_json(x) order by x.decided_at desc)
                        from (select * from public.leave_balance_change_reviews r where r.employee_id = e.id and r.status <> 'waiting'
                              order by r.decided_at desc limit 10) x), '[]'::jsonb),
    'other_reviewer_exists', exists (
      select 1 from public.user_roles ur
      where ur.role = 'hr_admin' and ur.revoked_at is null and ur.user_id <> auth.uid()
        and (ur.company_id is null or ur.company_id = e.company_id) and (ur.country_code is null or ur.country_code = e.country_code)
        and ur.user_id is distinct from e.user_id and public.user_is_active(ur.user_id)),
    -- false only after the owner ran hrb1_r94a_90 (forward recovery), which switches the second-reviewer rule for confirmations off;
    -- the card then offers the plain Confirm button again. Re-applying this migration switches the rule back on.
    'second_reviewer_required', exists (
      select 1 from pg_trigger t where t.tgrelid = 'public.leave_balance_confirmations'::regclass and t.tgname = 'lbc_independent_review_guard'
        and not t.tgisinternal and t.tgenabled <> 'D')
  );
end;
$$;
revoke all on function public.hr_leave_balance_change_reviews(uuid) from public, anon;
grant execute on function public.hr_leave_balance_change_reviews(uuid) to authenticated;

-- Step 1 of a leave balance confirmation that changes a figure: the preparer sends it to a second reviewer. Nothing is posted.
-- p_annual = {figure, mode}; p_recovery = {figure, breakdown?, acknowledge_unclassified?}: the same shapes hr_confirm_leave_balances takes
-- (no basis id: the reviewer's own preview issues theirs). One row per kind whose figure differs from the ledger.
create or replace function public.hr_prepare_leave_balance_change(
  p_employee_id uuid, p_confirmed_through date, p_annual jsonb, p_recovery jsonb, p_reason text, p_reference text, p_evidence_token text, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_reference text := btrim(coalesce(p_reference, ''));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_facts jsonb;
  v_today date;
  v_fig numeric;
  v_cur numeric;
  v_mode text;
  v_kind text;
  v_req jsonb;
  v_old public.leave_balance_change_reviews%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_new public.leave_balance_change_reviews%rowtype;
  v_same int := 0;
begin
  e := public.lbcr_assert_actor(p_employee_id);
  if v_key = '' or length(v_key) > 200 then raise exception 'A request reference is required.'; end if;

  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));

  -- A repeat of a call that already went through answers with the same rows and writes nothing.
  if exists (select 1 from public.leave_balance_change_reviews r where r.idempotency_key = v_key) then
    if exists (select 1 from public.leave_balance_change_reviews r where r.idempotency_key = v_key and (r.employee_id <> e.id or r.prepared_by <> auth.uid())) then
      raise exception 'This request reference was already used for a different change. Reload the page and try again.' using errcode = '22023';
    end if;
    return jsonb_build_object('replayed', true, 'reviews',
      (select jsonb_agg(public.lbcr_json(r)) from public.leave_balance_change_reviews r where r.idempotency_key = v_key));
  end if;

  if p_confirmed_through is null then raise exception 'Choose the date the figures are confirmed through.'; end if;
  if p_annual is null and p_recovery is null then raise exception 'Enter at least one figure: Annual days, Recovery days, or both.'; end if;
  if length(v_reason) < 3 then raise exception 'A reason is required: say why the balance is being changed.'; end if;
  if length(v_reason) > 500 then raise exception 'The reason must be 500 characters or fewer.'; end if;
  if length(v_reference) < 2 then raise exception 'A reference is required: name the record this figure comes from (for example the leave card, payslip or case number).'; end if;
  if length(v_reference) > 200 then raise exception 'The reference must be 200 characters or fewer.'; end if;
  if e.employment_status <> 'active' then raise exception 'Only an active employee can have balances confirmed.'; end if;
  if p_evidence_token is null or p_evidence_token is distinct from public.lbc_evidence_token(e.id) then
    raise exception 'The balances changed since you opened this. Reload and try again.' using errcode = '40001';
  end if;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;
  if p_confirmed_through > v_today then raise exception 'The confirmation date cannot be in the future.'; end if;
  if p_confirmed_through < e.hire_date then raise exception 'The confirmation date cannot be before the hire date: nothing accrues before employment.'; end if;

  v_facts := public.lbc_facts(e.id, p_confirmed_through);

  foreach v_kind in array array['annual', 'recovery'] loop
    v_req := case v_kind when 'annual' then p_annual else p_recovery end;
    continue when v_req is null;
    if jsonb_typeof(v_req) <> 'object' or jsonb_typeof(v_req -> 'figure') is distinct from 'number' then
      raise exception 'Enter the % days remaining as a number (0 is a valid figure).', initcap(v_kind);
    end if;
    v_fig := round((v_req ->> 'figure')::numeric, 2);
    if v_fig < 0 or v_fig > 400 then raise exception 'The % days remaining must be between 0 and 400.', initcap(v_kind); end if;
    if not coalesce((v_facts -> v_kind ->> 'reconstructable')::boolean, false) then
      raise exception '%', coalesce(v_facts -> v_kind ->> 'reconstruct_note', 'That date cannot be reconstructed reliably.');
    end if;
    v_mode := null;
    if v_kind = 'annual' then
      v_mode := v_req ->> 'mode';
      if v_mode is null or v_mode not in ('fresh_start', 'imported_balance') then raise exception 'Choose fresh start or imported balance for Annual Leave.'; end if;
      -- Both modes compare with the ledger figure through the date: a fresh start's computed joining-date grant is not a typed change
      -- (the confirmation guard subtracts it the same way), anything else is.
      v_cur := (v_facts -> 'annual' ->> 'figure_as_of_date')::numeric;
      v_req := jsonb_build_object('figure', v_fig, 'mode', v_mode);
    else
      v_cur := (v_facts -> 'recovery' ->> 'spendable')::numeric;
      v_req := jsonb_build_object('figure', v_fig,
        'breakdown', case when jsonb_typeof(v_req -> 'breakdown') = 'array' then v_req -> 'breakdown' else '[]'::jsonb end,
        'acknowledge_unclassified', coalesce((v_req ->> 'acknowledge_unclassified')::boolean, false));
    end if;
    if v_cur is null then raise exception 'The % balance could not be read. Nothing was saved.', initcap(v_kind); end if;
    if round(v_fig - v_cur, 2) = 0 then
      v_same := v_same + 1;
      continue;   -- nothing to review for this kind: it can be confirmed directly
    end if;

    select * into v_old from public.leave_balance_change_reviews r where r.employee_id = e.id and r.leave_type_code = v_kind and r.status = 'waiting' for update;
    if v_old.id is not null then
      if v_old.prepared_by <> auth.uid() then
        raise exception 'A change to the % balance is already waiting for a second reviewer. Review it or reject it before preparing another.', initcap(v_kind) using errcode = '23505';
      end if;
      update public.leave_balance_change_reviews set status = 'withdrawn', decided_by = auth.uid(), decided_at = now(), decision_note = 'Replaced by a newer figure from the same preparer'
      where id = v_old.id;
    end if;

    insert into public.leave_balance_change_reviews (employee_id, company_id, source, leave_kind, leave_type_code, effective_date, mode, current_figure, proposed_figure, difference,
        request, reason, reference, prepared_by, idempotency_key)
      values (e.id, e.company_id, 'confirmation', v_kind, v_kind, p_confirmed_through, v_mode, v_cur, v_fig, round(v_fig - v_cur, 2), v_req, v_reason, v_reference, auth.uid(), v_key)
      returning * into v_new;
    v_out := v_out || public.lbcr_json(v_new);
  end loop;

  if jsonb_array_length(v_out) = 0 then
    raise exception 'These figures match the ledger, so there is nothing for a second reviewer to check. Confirm them directly.';
  end if;
  return jsonb_build_object('replayed', false, 'reviews', v_out, 'unchanged_kinds', v_same);
end;
$$;
revoke all on function public.hr_prepare_leave_balance_change(uuid, date, jsonb, jsonb, text, text, text, text) from public, anon;
grant execute on function public.hr_prepare_leave_balance_change(uuid, date, jsonb, jsonb, text, text, text, text) to authenticated;

-- A manual adjustment of a leave-ledger balance by a number of days, or the return of unused days of approved leave that has started
-- (p_leave_request_id given: a linked reversal of that request's deduction). Prepared here; posted only when a second reviewer approves.
-- Recovery Leave is not adjusted here (it lives in the Recovery ledger and has its own corrections).
create or replace function public.hr_prepare_leave_adjustment(
  p_employee_id uuid, p_leave_type_code text, p_amount_days numeric, p_reason text, p_reference text, p_leave_request_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_reference text := btrim(coalesce(p_reference, ''));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_amount numeric := round(coalesce(p_amount_days, 0), 2);
  v_cur numeric;
  v_today date;
  v_req public.leave_requests%rowtype;
  v_ded public.leave_ledger%rowtype;
  v_ded_count int;
  v_net numeric;
  v_new public.leave_balance_change_reviews%rowtype;
  v_type text := p_leave_type_code;
begin
  e := public.lbcr_assert_actor(p_employee_id);
  if v_key = '' or length(v_key) > 200 then raise exception 'A request reference is required.'; end if;

  -- Round 2: the leave request row before the per-person ledger locks, the order an approval and a change to approved leave use.
  if p_leave_request_id is not null then
    perform 1 from public.leave_requests r where r.id = p_leave_request_id and r.employee_id = e.id for update;
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));

  select * into v_new from public.leave_balance_change_reviews r where r.idempotency_key = v_key limit 1;
  if v_new.id is not null then
    if v_new.employee_id <> e.id or v_new.prepared_by <> auth.uid() then
      raise exception 'This request reference was already used for a different change. Reload the page and try again.' using errcode = '22023';
    end if;
    return jsonb_build_object('replayed', true, 'review', public.lbcr_json(v_new));
  end if;

  if length(v_reason) < 3 then raise exception 'A reason is required: say why the balance is being changed.'; end if;
  if length(v_reason) > 500 then raise exception 'The reason must be 500 characters or fewer.'; end if;
  if length(v_reference) < 2 then raise exception 'A reference is required: name the record this change comes from (for example the leave card, payslip or case number).'; end if;
  if length(v_reference) > 200 then raise exception 'The reference must be 200 characters or fewer.'; end if;
  if v_amount = 0 or abs(v_amount) > 60 or v_amount * 2 <> trunc(v_amount * 2) then
    raise exception 'Enter the change in days, in whole or half days, up to 60. Zero is not a change.';
  end if;

  if p_leave_request_id is not null then
    select * into v_req from public.leave_requests r where r.id = p_leave_request_id and r.employee_id = e.id for update;
    if v_req.id is null then raise exception 'That leave request does not belong to this person.'; end if;
    v_today := (now() at time zone public.country_timezone(e.country_code))::date;
    if v_req.status <> 'approved' then raise exception 'Days can only be returned for approved leave (this request is %).', v_req.status; end if;
    if v_req.start_date > v_today then raise exception 'This leave has not started yet. The employee asks to cancel it from My Leave; the days come back when the manager approves.'; end if;
    if v_amount <= 0 then raise exception 'Returning unused leave adds days back: enter a positive number.'; end if;
    select count(*) into v_ded_count from public.leave_ledger l
      where l.reference_type = 'leave_request' and l.reference_id = v_req.id and l.entry_type = 'deduction';
    if v_ded_count <> 1 then
      raise exception 'This leave was not charged to the leave ledger as one entry (Recovery Leave is returned through the Recovery correction), so it cannot be returned here.';
    end if;
    select * into v_ded from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = v_req.id and l.entry_type = 'deduction';
    select -v_ded.amount_days - coalesce(sum(r.amount_days), 0) into v_net from public.leave_ledger r where r.reversal_of_id = v_ded.id;
    if v_amount > v_net then
      raise exception 'Only % day(s) of this leave are still charged (the rest was already returned), so % cannot be returned.', trim_scale(v_net), trim_scale(v_amount);
    end if;
    v_type := v_ded.leave_type_code;
  else
    if v_type is null or v_type = 'recovery' then
      raise exception 'Recovery Leave is not adjusted here: use the Recovery correction or confirm the Recovery balance.';
    end if;
    if not exists (
      select 1 from public.policy_leave_types plt join public.policy_versions pv on pv.id = plt.policy_version_id
      where pv.country_code = e.country_code and pv.policy_type = 'leave_rules' and pv.status = 'active' and plt.leave_type_code = v_type
    ) and not exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = v_type) then
      raise exception 'That is not a leave type of this person''s active leave policy.';
    end if;
  end if;

  select coalesce(sum(l.amount_days), 0) into v_cur from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = v_type;

  if exists (select 1 from public.leave_balance_change_reviews r where r.employee_id = e.id and r.leave_type_code = v_type and r.status = 'waiting') then
    raise exception 'A change to this balance is already waiting for a second reviewer. It must be approved, rejected or withdrawn first.' using errcode = '23505';
  end if;

  insert into public.leave_balance_change_reviews (employee_id, company_id, source, leave_kind, leave_type_code, effective_date, current_figure, proposed_figure, difference,
      leave_request_id, deduction_id, reason, reference, prepared_by, idempotency_key)
    values (e.id, e.company_id, case when v_req.id is null then 'adjustment' else 'leave_return' end, case when v_type = 'annual' then 'annual' else 'other' end, v_type,
      (now() at time zone public.country_timezone(e.country_code))::date, v_cur, v_cur + v_amount, v_amount, v_req.id, v_ded.id, v_reason, v_reference, auth.uid(), v_key)
    returning * into v_new;
  return jsonb_build_object('replayed', false, 'review', public.lbcr_json(v_new));
end;
$$;
revoke all on function public.hr_prepare_leave_adjustment(uuid, text, numeric, text, text, uuid, text) from public, anon;
grant execute on function public.hr_prepare_leave_adjustment(uuid, text, numeric, text, text, uuid, text) to authenticated;

-- Step 2. 'withdraw': the preparer takes it back. 'reject': a different HR Admin refuses it with a reason. 'approve': a different HR Admin,
-- who is not the employee, approves an adjustment or a leave return and it posts once. A CONFIRMATION is approved on the confirmation form
-- itself (the reviewer previews the same figure and confirms; the guard below ties it to this row), so 'approve' is refused for it here.
create or replace function public.hr_decide_leave_balance_change(p_review_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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

  if r.prepared_by = auth.uid() then
    raise exception 'You prepared this change, so a different HR Admin must review it.' using errcode = '42501';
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
        || ': ' || r.reason || ' (reference: ' || r.reference || '; prepared by a different person and approved)',
      auth.uid(), 'lbcr:' || r.id::text)
    returning id into v_entry;
  update public.leave_balance_change_reviews set ledger_entry_id = v_entry where id = r.id returning * into r;
  return jsonb_build_object('replayed', false, 'review', public.lbcr_json(r));
end;
$$;
revoke all on function public.hr_decide_leave_balance_change(uuid, text, text) from public, anon;
grant execute on function public.hr_decide_leave_balance_change(uuid, text, text) to authenticated;

-- E2 (continued, HR Batch 1 round 2; Q14, Q20): returning unused days AFTER the leave started needs the manager's confirmation first.
-- The employee asks (request_leave_change, kind 'return_unused'), the manager confirms with a note on Approvals, and only then can an HR
-- Admin prepare the return above; a second HR Admin approves it and it posts once, linked to the deduction, capped by
-- leave_ledger_restore_guard (a half day already restored through the leave-day review is never returned again). HR cannot prepare more
-- than the manager confirmed. When the second reviewer approves, the employee's ask is closed with the days returned and what is left.
-- FORWARD RECOVERY for this one rule: the switch 'leave_return_manager_evidence' in hr_integrity_switches (part B's table; a missing row
-- means ON). With it off HR and the second reviewer alone return unused days, as before this round. See hrb1_r94a_90_forward_recovery.sql.
create or replace function public.leave_return_manager_evidence_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.leave_change_requests%rowtype;
  v_remaining numeric;
begin
  if new.source <> 'leave_return' then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is null or not public.hr_integrity_enabled('leave_return_manager_evidence') then
      return new;
    end if;
    select * into c from public.leave_change_requests x
    where x.leave_request_id = new.leave_request_id and x.kind = 'return_unused' and x.status = 'waiting_hr';
    if c.id is null then
      raise exception 'The employee''s manager has not confirmed unused days for this leave yet. The employee asks to return the unused days from My Leave and the manager confirms them on Approvals; then you can prepare the return here. Nothing was saved.'
        using errcode = 'P0001', hint = 'manager_confirmation_missing';
    end if;
    if new.difference > c.unused_days then
      raise exception 'The manager confirmed % unused day(s) for this leave. You can return at most that. Nothing was saved.', trim_scale(c.unused_days)
        using errcode = 'P0001', hint = 'manager_confirmation_smaller';
    end if;
    return new;
  end if;

  -- AFTER UPDATE: the second reviewer approved the return. Close the employee's ask with what came back and what is still charged.
  if new.status = 'approved' and old.status = 'waiting' then
    v_remaining := (public.leave_request_charge(new.leave_request_id) ->> 'remaining')::numeric;
    update public.leave_change_requests x
       set status = 'applied', closed_by = auth.uid(), closed_at = now(), balance_review_id = new.id,
           days_returned = new.difference, remaining_charge = greatest(0, v_remaining - new.difference)
     where x.leave_request_id = new.leave_request_id and x.kind = 'return_unused' and x.status = 'waiting_hr';
  end if;
  return null;
end;
$$;
revoke all on function public.leave_return_manager_evidence_guard() from public, anon, authenticated;
drop trigger if exists leave_return_manager_evidence_before on public.leave_balance_change_reviews;
create trigger leave_return_manager_evidence_before before insert on public.leave_balance_change_reviews
  for each row execute function public.leave_return_manager_evidence_guard();
drop trigger if exists leave_return_manager_evidence_after on public.leave_balance_change_reviews;
create trigger leave_return_manager_evidence_after after update of status on public.leave_balance_change_reviews
  for each row execute function public.leave_return_manager_evidence_guard();

-- The confirmation itself: never of one's own balance; a typed difference needs the waiting review of a DIFFERENT preparer with the same
-- figure, date and difference. The confirming person becomes the reviewer of record; the review is closed in the same transaction.
-- (posted_delta - grant_due) is the typed difference: the joining-date entitlement a fresh start grants is the database's own figure.
create or replace function public.lbc_independent_review_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  if r.id is null then
    raise exception 'This changes the % balance by % day(s), so a second reviewer must approve it first. Send it for review. Nothing was saved.',
      initcap(new.leave_kind), trim_scale(v_manual) using errcode = '42501';
  end if;
  if r.prepared_by = auth.uid() then
    raise exception 'You prepared this change, so a different HR Admin must review and confirm it. Nothing was saved.' using errcode = '42501';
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
$$;
revoke all on function public.lbc_independent_review_guard() from public, anon, authenticated;
drop trigger if exists lbc_independent_review_guard on public.leave_balance_confirmations;
-- AFTER the row exists (so the review can point at it) and before the confirmation posts its ledger rows; a refusal rolls the whole call back.
create trigger lbc_independent_review_guard after insert on public.leave_balance_confirmations
  for each row execute function public.lbc_independent_review_guard();

-- Nobody classifies their own Recovery credit either (it changes when their own days expire).
create or replace function public.lbc_no_self_classification()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and exists (select 1 from public.employees e where e.id = new.employee_id and e.user_id = auth.uid()) then
    raise exception 'You cannot classify your own Recovery Leave. Another HR Admin of your company must do it.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.lbc_no_self_classification() from public, anon, authenticated;
do $$
begin
  if to_regclass('public.recovery_credit_classifications') is not null then
    drop trigger if exists lbc_no_self_classification on public.recovery_credit_classifications;
    create trigger lbc_no_self_classification before insert on public.recovery_credit_classifications
      for each row execute function public.lbc_no_self_classification();
  end if;
end $$;

-- =====================================================================================================================================
-- F. leave_ledger: no direct writes; real actor; no self-posting; one linked deduction; the advance limit
-- =====================================================================================================================================

drop policy if exists leave_ledger_insert_hr on public.leave_ledger;
revoke insert, update, delete, truncate on public.leave_ledger from public, anon, authenticated;

create or replace function public.leave_ledger_integrity_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
          and r.decided_by = auth.uid() and r.prepared_by <> auth.uid() and r.difference = new.amount_days and r.ledger_entry_id is null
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
$$;
revoke all on function public.leave_ledger_integrity_guard() from public, anon, authenticated;
drop trigger if exists leave_ledger_integrity_guard on public.leave_ledger;
create trigger leave_ledger_integrity_guard before insert on public.leave_ledger
  for each row execute function public.leave_ledger_integrity_guard();

-- =====================================================================================================================================
-- H. What the requester, the approver and HR see
-- =====================================================================================================================================

-- The requester's own preview, before anything is sent: the charge, the day back at work, the balance position and who decides.
create or replace function public.leave_request_preview(p_leave_type_code text, p_start_date date, p_end_date date, p_half_day_start boolean, p_half_day_end boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_days numeric;
  v_missing int;
  v_gap jsonb;
  v_pos jsonb;
  v_return date;
  v_weekdays int[];
  v_week_start int;
  v_today date;
  v_workflow uuid;
  v_step text;
  v_next_user uuid;
  v_next jsonb;
  i int := 0;
begin
  if auth.uid() is null then raise exception 'Sign in to request leave.' using errcode = '42501'; end if;
  select * into e from public.employees where user_id = auth.uid() and deleted_at is null;
  if e.id is null then raise exception 'No employee record is linked to your account.'; end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date or p_end_date - p_start_date > 366 then
    raise exception 'Choose a start date and an end date on or after it.';
  end if;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;

  v_gap := public.leave_calendar_gap(e.country_code, p_start_date, p_end_date, p_leave_type_code);
  v_missing := (v_gap ->> 'year')::int;
  if v_missing is null then
    v_days := public.leave_expected_total_days(e.country_code, p_start_date, p_end_date, coalesce(p_half_day_start, false), coalesce(p_half_day_end, false), p_leave_type_code);
  end if;

  -- Back at work: the first scheduled workday after the last day off that is not a recorded public holiday.
  select c.working_weekdays, c.week_start_day into v_weekdays, v_week_start from public.countries c where c.code = e.country_code;
  v_return := p_end_date;
  loop
    v_return := v_return + 1;
    i := i + 1;
    exit when i > 30;
    continue when exists (select 1 from public.public_holidays h where h.country_code = e.country_code and h.holiday_date = v_return);
    if v_weekdays is not null and cardinality(v_weekdays) > 0 then
      exit when extract(dow from v_return)::int = any (v_weekdays);
    else
      exit when ((extract(dow from v_return)::int - v_week_start + 7) % 7) < 5;
    end if;
  end loop;

  -- Who decides first (read only; the routing functions stay the authority when the request is sent).
  select w.id into v_workflow from public.approval_workflows w
  where w.company_id = e.company_id and w.entity_type = 'leave_request' and w.is_active order by w.created_at limit 1;
  if v_workflow is null then
    v_next := jsonb_build_object('kind', 'none', 'why', 'No approval route is set up for your company yet. HR Admin can set it up.');
  elsif public.is_c_level(auth.uid(), e.company_id) then
    v_pos := case when v_days is null then null else public.leave_balance_position(e.id, p_leave_type_code, v_days, null) end;
    -- HR Batch 1 correction (Q13): only a CEO or CTO for ALL companies has their own ordinary leave processed at once. A CEO or CTO of one
    -- company goes to an all-companies CEO or CTO who is not the requester (migration 20270126000700 routes it; this is the preview).
    if exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null)
       -- round 2: nor when the balance does not cover the days and the shortfall cannot be known (kept for HR, never processed at once)
       and not (p_leave_type_code = 'annual' and v_days is not null
                and (coalesce((v_pos ->> 'advance_needed')::numeric, 0) > 0
                     or (not coalesce((v_pos ->> 'confirmed')::boolean, false) and coalesce((v_pos ->> 'shortfall')::numeric, 0) > 0))) then
      v_next := jsonb_build_object('kind', 'auto');
    else
      select ur.user_id into v_next_user from public.user_roles ur
       where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null and ur.user_id <> auth.uid()
         and not exists (select 1 from public.employees e2 where e2.user_id = ur.user_id and (e2.employment_status = 'terminated' or e2.deleted_at is not null))
         and exists (select 1 from public.profiles pr where pr.id = ur.user_id and pr.is_active and pr.account_status <> 'deactivated')
       order by ur.granted_at asc, ur.user_id asc limit 1;
      if v_next_user is null then
        v_next := jsonb_build_object('kind', 'none', 'why', 'No CEO or CTO for all companies is available to decide your leave. You can still send the request: it is kept, and an HR Admin of your company names a reviewer.');
      else
        v_next := jsonb_build_object('kind', 'person', 'name', (select p.full_name from public.profiles p where p.id = v_next_user));
      end if;
    end if;
  else
    select s.approver_type into v_step from public.approval_workflow_steps s where s.workflow_id = v_workflow and s.step_order = 1;
    v_next_user := case when v_step is null then null else public.resolve_approver(v_step, e.id) end;
    if v_next_user is null or v_next_user = auth.uid() then
      v_next := jsonb_build_object('kind', 'none', 'why', 'Nobody can be found to decide your leave (no manager is assigned, or the person is not active). HR Admin can assign one.');
    else
      v_next := jsonb_build_object('kind', 'person', 'name', (select p.full_name from public.profiles p where p.id = v_next_user));
    end if;
  end if;

  return jsonb_build_object(
    'leave_type_code', p_leave_type_code,
    'local_today', v_today,
    'charge_days', v_days,
    'calendar_missing_year', v_missing,
    'calendar_missing_reason', v_gap ->> 'reason',
    'calendar_resolver', case when v_gap is null then null else 'An HR Admin who manages public holidays for your country (Holidays page)' end,
    'recovery_workdays_only', p_leave_type_code = 'recovery',
    'return_date', v_return,
    'returns_same_day', coalesce(p_half_day_end, false),
    'position', case when v_days is null then null else public.leave_balance_position(e.id, p_leave_type_code, v_days, null) end,
    'next', v_next
  );
end;
$$;
revoke all on function public.leave_request_preview(text, date, date, boolean, boolean) from public, anon;
grant execute on function public.leave_request_preview(text, date, date, boolean, boolean) to authenticated;

-- The balance effect of ONE request, for the people who handle it: the requester, a person assigned a step of it, the direct manager chain,
-- HR Admin of the company. Anyone else gets the same answer as for a request that does not exist.
create or replace function public.leave_request_impact(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r public.leave_requests%rowtype;
  e public.employees%rowtype;
  v_waiting boolean;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  select * into r from public.leave_requests where id = p_request_id and deleted_at is null;
  if r.id is not null then
    select * into e from public.employees where id = r.employee_id;
  end if;
  if r.id is null or not (
    e.user_id = auth.uid()
    or exists (select 1 from public.approvals a where a.entity_type = 'leave_request' and a.entity_id = r.id and a.approver_id = auth.uid())
    or public.is_manager_of(r.employee_id)
    or public.has_role('hr_admin', e.company_id, e.country_code)
  ) then
    raise exception 'This leave request could not be found, or you may not see its balance.' using errcode = '42501';
  end if;
  v_waiting := r.status in ('submitted', 'pending_approval');
  return jsonb_build_object(
    'request_id', r.id,
    'status', r.status,
    'leave_type_code', r.leave_type_code,
    'total_days', r.total_days,
    'advance_days', r.advance_days,
    'waiting', v_waiting,
    -- while waiting: the position if this request is approved; afterwards: the position as it stands (the request is already in it)
    'position', public.leave_balance_position(r.employee_id, r.leave_type_code, case when v_waiting then r.total_days else 0 end, r.id),
    -- round 2: what a decision made NOW would meet (the advance worked out from the balance as it is), and who acts next
    'recheck', case when v_waiting and r.leave_type_code = 'annual' then public.leave_advance_recheck(r.id, null) else null end
  );
end;
$$;
revoke all on function public.leave_request_impact(uuid) from public, anon;
grant execute on function public.leave_request_impact(uuid) to authenticated;


-- =====================================================================================================================================
-- Annual accrual: the policy maximum must not suppress new entitlement (Q02, Session A F8, audit LEAVE-06 / LEAVE-04)
-- =====================================================================================================================================
-- COMPLETE SUCCESSOR of public.lbc_accrual_one(uuid, jsonb), whose latest definition is in
-- 20270124000200_leave_automation_readiness_owner_switch_and_hold.sql. The body below is that definition as the database holds it
-- (taken with pg_get_functiondef from a database built from the migrations), with ONE change, marked "HR Batch 1" inside: the amount
-- due is no longer reduced to fit under policy_leave_types.max_balance_days. Every other line, check and message is unchanged.
-- Accrual stays OFF: this function runs only from leave_accrual_post_batch, which the owner's switch still guards. No policy row is changed.
create or replace function public.lbc_accrual_one(p_run_id uuid, p_row jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  e public.employees%rowtype;
  v_emp uuid := nullif(p_row ->> 'employee_id', '')::uuid;
  v_key text := nullif(btrim(coalesce(p_row ->> 'idempotency_key', '')), '');
  v_amount numeric := round(coalesce((p_row ->> 'amount_days')::numeric, 0), 2);
  v_txn date := nullif(p_row ->> 'txn_date', '')::date;
  v_max numeric := case when jsonb_typeof(p_row -> 'max_balance_days') = 'number' then (p_row ->> 'max_balance_days')::numeric else null end;
  v_exp_conf uuid := nullif(p_row ->> 'expected_confirmation_id', '')::uuid;
  v_exp_grants numeric := case when jsonb_typeof(p_row -> 'expected_grants') = 'number' then (p_row ->> 'expected_grants')::numeric else null end;
  v_ent numeric := case when jsonb_typeof(p_row -> 'entitlement_to_date') = 'number' then (p_row ->> 'entitlement_to_date')::numeric else null end;
  v_exp_count int := case when jsonb_typeof(p_row -> 'expected_ledger_count') = 'number' then (p_row ->> 'expected_ledger_count')::int else null end;
  v_exp_hire date := nullif(p_row ->> 'expected_hire_date', '')::date;
  v_exp_country text := nullif(btrim(coalesce(p_row ->> 'expected_country', '')), '');
  v_exp_fte text := nullif(btrim(coalesce(p_row ->> 'expected_fte_signature', '')), '');
  v_exp_policy uuid := nullif(p_row ->> 'expected_policy_version_id', '')::uuid;
  v_policy uuid;
  v_cap numeric;
  v_conf public.leave_balance_confirmations%rowtype;
  v_today date;
  v_net numeric;
  v_grants numeric;
  v_owed numeric;
  v_post numeric;
  v_id uuid;
begin
  select * into e from public.employees where id = v_emp;
  if e.id is null or v_key is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'Unknown employee or missing request reference.');
  end if;
  if coalesce(p_row ->> 'leave_type_code', 'annual') <> 'annual' then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'Only Annual Leave is accrued by this job. Recovery Leave is never accrued here.');
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || e.id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || e.id::text));
  if exists (select 1 from public.leave_ledger l where l.idempotency_key = v_key) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'duplicate', 'reason', 'Already posted for this period.');
  end if;
  -- SCOPE (row 81, corrections): re-read UNDER the employee locks at write time. Deleted, not active or not started yet (whatever the confirmation state): held, nothing is posted, never a failure.
  if not public.lbc_employee_in_scope(e.id) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason_code', 'not_in_scope', 'reason', 'Held: the employee is no longer active, was removed, or has not started yet (not_in_scope).');
  end if;
  if e.employment_status <> 'active' then -- unreachable since the scope rule above (kept as in row 79)
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee is no longer active.');
  end if;
  v_today := (now() at time zone public.country_timezone(e.country_code))::date;
  if v_txn is distinct from v_today then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee''s local date has changed since the plan was made.');
  end if;
  if v_txn < e.hire_date then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'Nothing accrues before the hire date.');
  end if;
  if v_amount <= 0 or v_amount > 60 then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The amount is outside what one run may post.');
  end if;

  -- The evidence the plan was made from must still be true at the moment of writing: hire date, country, contract (FTE) history, the active leave policy and its balance cap.
  if v_exp_hire is null or v_exp_country is null or v_exp_fte is null or v_exp_policy is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The row does not carry the hire, country, contract and policy evidence it was planned from.');
  end if;
  if v_exp_hire is distinct from e.hire_date then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The hire date changed since the plan was made.');
  end if;
  if v_exp_country is distinct from e.country_code then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The employee''s country changed since the plan was made.');
  end if;
  if v_exp_fte is distinct from public.lbc_fte_signature(e.id) then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The contract (FTE) history changed since the plan was made.');
  end if;
  v_policy := public.lbc_active_leave_policy_id(e.country_code, v_txn);
  if v_policy is distinct from v_exp_policy then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The active leave policy changed since the plan was made.');
  end if;
  select plt.max_balance_days into v_cap from public.policy_leave_types plt where plt.policy_version_id = v_policy and plt.leave_type_code = 'annual';
  if v_cap is distinct from v_max then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The policy balance cap changed since the plan was made.');
  end if;

  select * into v_conf from public.leave_balance_confirmations where employee_id = e.id and leave_kind = 'annual' and status = 'current';
  -- FUTURE-HIRE SAFEGUARD (row 81): an active employee WITHOUT a current Annual confirmation is held for Annual only, whatever the ledger looks like (including a genuine zero starter).
  -- Recovery is independent. The branch below that handled an unconfirmed employee (the row 79 'safe path') is therefore no longer reachable; it is kept unchanged.
  if v_conf.id is null then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason_code', 'confirmation_pending', 'reason', 'Held: the Annual Leave balance is not confirmed yet (confirmation_pending).');
  end if;
  select coalesce(sum(l.amount_days), 0) into v_net from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual';

  if v_conf.id is not null then
    if v_exp_conf is distinct from v_conf.id then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The confirmation changed since the plan was made.');
    end if;
    if v_conf.outcome <> 'confirmed' or v_conf.entitlement_covered is null then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The confirmation is held for review.');
    end if;
    if exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.entry_type = 'reversal' and l.reversal_of_id is null) then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'A reversal without its original entry is recorded.');
    end if;
    v_grants := public.lbc_annual_grants_after(e.id, v_conf.boundary_at);
    if v_exp_grants is null or abs(v_grants - v_exp_grants) > 0.004 then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'Grants posted since the confirmation changed since the plan was made.');
    end if;
    if v_ent is null then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The entitlement to date is missing from the row.');
    end if;
    v_owed := round(v_ent - v_conf.entitlement_covered - v_grants, 2);
    if v_owed <= 0 then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'Nothing is owed after the confirmation and the grants already posted.');
    end if;
    if v_amount > v_owed + 0.004 then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The amount is more than the entitlement earned since the confirmation.');
    end if;
  else
    -- the existing safe path for records with a valid baseline: nothing may have changed and nothing ambiguous may exist
    if v_exp_conf is not null then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The confirmation changed since the plan was made.');
    end if;
    if v_exp_count is null or v_exp_count <> (select count(*) from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual') then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'stale', 'reason', 'The Annual Leave ledger changed since the plan was made.');
    end if;
    if exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual'
               and ((l.entry_type = 'adjustment' and l.reference_type is distinct from 'termination_settlement') or (l.entry_type = 'reversal' and l.reversal_of_id is null))) then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The balance is not confirmed and an opening balance or manual adjustment is recorded. HR must confirm it first.');
    end if;
    -- the planner's safe path only: grants already recorded, or no Annual row at all and a record created on or before hire + 2 days. Anyone else is held until HR confirms the days remaining.
    if not exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and (l.entry_type in ('accrual', 'carryover') or (l.entry_type = 'adjustment' and l.reference_type = 'termination_settlement')))
       and (exists (select 1 from public.leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual')
            or e.created_at > ((e.hire_date::timestamp at time zone 'UTC') + interval '2 days' - interval '1 millisecond')) then
      return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The balance is not confirmed and nothing proves a valid starting history. HR must confirm it first.');
    end if;
  end if;

  v_post := v_amount;
  -- HR Batch 1 (Q02, Session A F8, LEAVE-06): the policy maximum no longer reduces the entitlement that is due. Before this, days carried
  -- in from an earlier year used up the room under the maximum and the new year's entitlement was cut by the same number (7 carried with a
  -- maximum of 26 posted 19, not 26). The full entitlement due is posted; carry-over limits are applied by HR when the balance is confirmed.
  -- The plan must still name the policy's current maximum (checked above), so a changed policy still makes the plan stale.
  if v_post <= 0 then
    return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'refused', 'reason', 'The balance is already at the policy maximum.');
  end if;
  insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, created_by, created_at, idempotency_key)
  values (e.id, 'annual', v_txn, 'accrual', v_post, 'policy_run', p_run_id, '00000000-0000-0000-0000-000000000000', clock_timestamp(), v_key)
  returning id into v_id;
  return jsonb_build_object('employee_id', v_emp, 'idempotency_key', v_key, 'outcome', 'posted', 'reason', case when v_post < v_amount then 'Posted, reduced to stay within the policy maximum.' else null end,
    'amount_posted', v_post, 'ledger_entry_id', v_id);
end;
$function$;
revoke all on function public.lbc_accrual_one(uuid, jsonb) from public, anon, authenticated;

-- =====================================================================================================================
-- PART B
-- =====================================================================================================================
-- HR Batch 1, R0D part B: Recovery Leave ledger integrity, Recovery limits, credit holds and extensions, work during booked leave, attendance self-correction
-- (owner answers Q03, Q07, Q16, Q17, Q19, Q20, Q27; Session A finding F3 (Recovery side); audit LEAVE-13 (Recovery side)).
--
-- PART B IS SELF-CONTAINED. It does not depend on part A (the Annual Leave ledger and leave request work) and touches none of its objects:
-- it adds its own triggers and functions and replaces exactly ONE existing function (hr_decide_leave_day_review, section 4).
--
-- WHAT THIS DOES
--   1. Recovery ledger (comp_day_ledger). Before: an HR Admin could insert any row directly (any type, any amount, any creator, their own
--      record), and nothing tied an 'earned' credit to an approved request. Now a BEFORE INSERT guard and a narrower insert policy hold:
--        * a signed-in person is always recorded as the creator (created_by = the session's own identity) on every path;
--        * a direct entry is a REDUCTION only ('adjustment' or a linked 'reversal', days below zero), with a written reason (note), a
--          reference, and never on the person's own record;
--        * nobody can be the cause of a row that raises their own Recovery balance, with two exceptions: the refund of their own
--          cancelled leave (it points at the original charge and can never exceed it) and a credit for an approved Recovery credit
--          request (the approval route decides who may approve; it refuses the beneficiary except on the existing route for a CEO or
--          CTO's own credit, which R0A kept and this file does not change). Nobody can post an HR correction (balance confirmation,
--          classification, extension, manual entry) to their own record;
--        * ONE EARNING ROUTE: with a signed-in person behind it, an 'earned' credit is accepted only for an approved Recovery credit
--          request of that employee (every approval step decided, none pending), or as the net-zero re-issue of days HR voided in the same
--          action (classification, expiry extension), or as an HR balance confirmation that the same person just recorded. A positive
--          'adjustment' by a signed-in person is refused. The existing "one active credit per request" check now runs under the
--          employee's ledger lock, so two decisions at the same instant cannot both post;
--        * a refund ('reversal', days above zero) must point at a charge of the same employee and the refunds of one charge can never
--          exceed it;
--        * an 'expired' row for a credit that HR has put on hold is refused (section 3);
--        * existing rows are never edited by a signed-in person (original entries are kept; corrections are linked rows).
--      Sessions with no signed-in person that are not an API role (the owner's SQL, the service key used by the scheduled jobs) are not
--      restricted here: they are the trusted automation, and both jobs stay OFF behind their own switches. No switch is touched.
--   2. Recovery limits (Q16). recovery_limit_exceptions (new). A break is the employee's chain of leave requests with no scheduled workday
--      between them (rest days, public holidays and a year end do not separate them). Recovery Leave in one break: 3 scheduled workdays
--      when it stands alone, 10 when the break includes Annual Leave; half-days count as 0.5. Over the limit, the request is refused unless
--      an exception is asked for ON THAT REQUEST with a reason (submit_leave_request_with_recovery_exception), and it cannot be APPROVED
--      until an HR Admin of the employee's company (never the employee) has approved the exception (hr_decide_recovery_limit_exception);
--      the manager's decision is the ordinary approval. An exception covers that break only, up to the days it was approved for.
--      Earlier approvals are never touched. Read: recovery_limit_preview (the form), recovery_limit_for_request (approver, HR).
--   3. Credits (Q03, Q07, Q17). recovery_credit_holds and recovery_credit_extensions (new). HR can put a disputed credit on hold (its
--      original dates are stored and never changed; the expiry job cannot post against it) and release it; HR can approve a documented
--      extension of a credit's expiry (reason required, never for oneself): the remaining days are voided and re-issued with the new date
--      in one action, linked both ways, the original row untouched. recovery_credit_lots (read) lists each credit with its final usable
--      date, and separately the credits with no reliable date (never expired or dated by assumption) and those on hold.
--      ROUND 2 (QA R0D, third bullet; Q07, Q17): a credit HR is reviewing is NOT USED and NOT EXPIRED until HR documents a resolution.
--        * HOW DAYS ARE ALLOCATED (verified, unchanged): decide_leave_approval draws min(request, comp_day_spendable) as ONE unlinked
--          'redeemed' row; comp_day_replay / comp_day_replay_lots then place every unlinked spend on the credit with the EARLIEST expiry
--          that is still valid on the spend's date (comp_day_pick_lot mode 1; credits with no date come last). Before this round a hold
--          only refused an 'expired' row, so a held credit with an early date was the FIRST one a booking consumed.
--        * ON HOLD: placing a hold now takes the credit's remaining days out of the ledger balance in the same action (one linked
--          'reversal', reference_type 'recovery_credit_hold', the original row untouched) and stores them on the hold with the original
--          dates. They are therefore in no spendable figure, no booking can draw on them and no expiry run can find them. Releasing the
--          hold (a written resolution is required) returns exactly those days as ONE credit with the ORIGINAL earned and expiry dates;
--          a repeat returns nothing more. Days refunded to a held credit by a cancelled booking join the hold in the same transaction.
--          If the employment ended while the credit was on hold (Recovery Leave forfeited), a release returns nothing.
--        * NO DATE: a credit with no expiry date stays in the ledger (it is never dated by assumption and never expires) but is not
--          used automatically: a booking may use only dated, valid credits (recovery_credit_position). HR resolves it by recording its
--          verified dates (the existing classification, hr_classify_recovery_credit) or by a documented balance correction.
--        * REFUSALS name HR: at submission (trigger leave_requests_recovery_usable_before), at every approval step (trigger
--          approvals_recovery_usable_guard) and at the ledger itself ('redeemed' row, recovery_ledger_guard). They apply only to a person
--          who has days waiting for HR; everyone else is untouched. Switch: 'recovery_review_blocks_use'.
--        * VISIBLE: recovery_credit_lots lists the held and undated credits for the employee, their manager line and HR;
--          recovery_credit_summary gives the usable figure and the days waiting for HR; hr_recovery_credits_waiting is HR's list.
--        * The expiry-only extension of a valid, undisputed credit is unchanged. Extending a credit that is on hold ends the hold and
--          returns its days with the new date in one documented action. Nothing here expires, dates or earns anything by itself.
--   4. Work during booked leave (Q20). leave_day_work_confirmations (new): the manager confirms how much of the day was worked
--      (manager_confirm_leave_day_work; manager_leave_day_work_list is the read behind the manager's list). hr_decide_leave_day_review
--      (REPLACED; previous definition in 20270123000500) keeps every check it had and adds two: HR cannot review their own leave, and a
--      restoration needs the manager's confirmation and cannot exceed it.
--   5. Attendance corrections (Q19). An HR Admin can no longer correct, add or close their own attendance (two small triggers; the three
--      hr_*attendance* functions are unchanged).
--
-- CHANGES NO EXISTING ROW. Posts nothing. Registers no scheduled job and changes no switch. Additive and idempotent (safe to run twice).
-- DEPENDS ON every migration up to 20270126000200 (R0A). Does not depend on any Session B migration or on part A.
-- R0A is untouched: decide_leave_approval, approval_decide_internal and recovery_route_request are not replaced, called or re-granted.
-- VERIFY: supabase/manual-sql/hrb1_r94b_20_verify_readonly.sql (after hrb1_r94b_00_preflight_readonly.sql before installing).
-- FORWARD RECOVERY: supabase/manual-sql/hrb1_r94b_90_forward_recovery.sql switches the new refusals off by moving forward (it never
-- restores an older function body); rows created since stay in place.

do $$
begin
  if to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null then
    raise exception 'Install 20270126000200_approval_decision_identity.sql (R0A) first. Nothing was changed.';
  end if;
  if to_regprocedure('public.comp_day_replay_lots(uuid, date)') is null or to_regprocedure('public.hr_decide_leave_day_review(uuid, date, text, text, text)') is null
     or to_regclass('public.leave_balance_confirmations') is null or to_regclass('public.attendance_session_corrections') is null then
    raise exception 'The Recovery Leave, leave day review and attendance migrations up to 20270124000200 must be installed first. Nothing was changed.';
  end if;
end $$;

-- 0. One switch table for forward recovery --------------------------------------------------------------------------------------------------------
-- Each new refusal reads its row here. All rows start ON. Only the owner's forward-recovery file changes them; no API role can read or write it.
create table if not exists public.hr_integrity_switches (
  key         text primary key,
  enabled     boolean not null default true,
  note        text,
  updated_at  timestamptz not null default now()
);
alter table public.hr_integrity_switches enable row level security;
revoke all on public.hr_integrity_switches from public, anon, authenticated;
insert into public.hr_integrity_switches (key, note) values
  ('recovery_ledger_guard', 'Recovery ledger rules on insert and update (20270126000600 part B, section 1)'),
  ('recovery_limits', 'Recovery Leave limits per break and the exception gate on approval (section 2)'),
  ('leave_day_manager_confirmation', 'A restoration of leave for work on a leave day needs the manager''s confirmation (section 4)'),
  ('attendance_self_correction_guard', 'An HR Admin cannot correct their own attendance (section 5)'),
  ('recovery_review_blocks_use', 'Recovery credits waiting for HR (on hold, or with no date) are not used by a booking (section 3, round 2)')
on conflict (key) do nothing;

create or replace function public.hr_integrity_enabled(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- a missing row means ON: the rule is only ever switched off deliberately
  select coalesce((select s.enabled from public.hr_integrity_switches s where s.key = p_key), true);
$$;
revoke all on function public.hr_integrity_enabled(text) from public, anon;
grant execute on function public.hr_integrity_enabled(text) to authenticated, service_role;

-- "3", "3.5", "10": a day count as people write it.
create or replace function public.hr_days_text(p_days numeric)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when p_days is null then null when p_days = trunc(p_days) then trunc(p_days)::text else trim(trailing '0' from round(p_days, 2)::text) end;
$$;
revoke all on function public.hr_days_text(numeric) from public, anon;
grant execute on function public.hr_days_text(numeric) to authenticated, service_role;

-- 1. Recovery ledger ----------------------------------------------------------------------------------------------------------------------------------
alter table public.comp_day_ledger add column if not exists note text;
comment on column public.comp_day_ledger.note is 'The written reason for a manual entry or an HR correction. Required on a direct entry.';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'comp_day_ledger_note_length' and conrelid = 'public.comp_day_ledger'::regclass) then
    alter table public.comp_day_ledger add constraint comp_day_ledger_note_length check (note is null or length(note) <= 500);
  end if;
end $$;

-- SECURITY INVOKER on purpose: current_user tells a direct API insert (authenticated / anon) from a posting made by one of the database's own
-- SECURITY DEFINER functions (which run as their owner). Everything it reads on the direct path is readable by the caller.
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
revoke all on function public.recovery_ledger_guard() from public, anon, authenticated;

drop trigger if exists comp_day_ledger_integrity_guard on public.comp_day_ledger;
create trigger comp_day_ledger_integrity_guard before insert or update on public.comp_day_ledger for each row execute function public.recovery_ledger_guard();

-- The direct insert policy says the same thing the guard enforces (two walls): a reduction only, by an HR Admin of the employee's own company,
-- in an active session, under their own name, never for themselves, with a reason and a reference.
drop policy if exists comp_ledger_insert_hr on public.comp_day_ledger;
create policy comp_ledger_insert_hr on public.comp_day_ledger for insert
  with check (
    has_role('hr_admin', (select e.company_id from public.employees e where e.id = comp_day_ledger.employee_id))
    and (not public.hr_integrity_enabled('recovery_ledger_guard') or (
      public.pay_session_active()
      and created_by = auth.uid()
      and employee_id is distinct from public.current_employee_id()
      and entry_type in ('adjustment', 'reversal')
      and days < 0
      and note is not null and btrim(note) <> ''
      and reference_type is not null and reference_id is not null
    ))
  );

-- 2. Recovery limits -----------------------------------------------------------------------------------------------------------------------------------
-- A scheduled workday: a working weekday of the employee's country that is not a public holiday (the calendar the leave day count already uses).
create or replace function public.recovery_is_scheduled_workday(p_country_code text, p_day date)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_weekdays int[];
  v_week_start int;
  v_working boolean;
begin
  select c.working_weekdays, c.week_start_day into v_weekdays, v_week_start from public.countries c where c.code = p_country_code;
  if v_weekdays is not null and cardinality(v_weekdays) > 0 then
    v_working := extract(dow from p_day)::int = any (v_weekdays);
  else
    v_working := ((extract(dow from p_day)::int - coalesce(v_week_start, 1) + 7) % 7) < 5;
  end if;
  return v_working and not exists (select 1 from public.public_holidays h where h.country_code = p_country_code and h.holiday_date = p_day);
end;
$$;
revoke all on function public.recovery_is_scheduled_workday(text, date) from public, anon, authenticated;

-- Scheduled workdays a request covers (half-days count 0.5). Independent of the stored charge, so a calendar-day country still counts workdays here.
create or replace function public.recovery_request_workdays(p_country_code text, p_start date, p_end date, p_half_start boolean, p_half_end boolean)
returns numeric
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_total numeric := 0;
  v_day date;
begin
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 400 then
    return null;
  end if;
  for v_day in select g::date from generate_series(p_start, p_end, interval '1 day') g loop
    if public.recovery_is_scheduled_workday(p_country_code, v_day) then
      if v_day = p_start and v_day = p_end then
        v_total := v_total + case when coalesce(p_half_start, false) or coalesce(p_half_end, false) then 0.5 else 1 end;
      else
        v_total := v_total + 1 - case when v_day = p_start and coalesce(p_half_start, false) then 0.5 else 0 end
                               - case when v_day = p_end and coalesce(p_half_end, false) then 0.5 else 0 end;
      end if;
    end if;
  end loop;
  return v_total;
end;
$$;
revoke all on function public.recovery_request_workdays(text, date, date, boolean, boolean) from public, anon, authenticated;

create table if not exists public.recovery_limit_exceptions (
  id                uuid primary key default gen_random_uuid(),
  leave_request_id  uuid not null unique references public.leave_requests(id),
  employee_id       uuid not null references public.employees(id),
  company_id        uuid not null references public.companies(id),
  break_start       date not null,
  break_end         date not null,
  joined_to_annual  boolean not null,
  usual_limit       numeric(5,2) not null,
  recovery_days     numeric(6,2) not null check (recovery_days > 0),
  reason            text not null check (length(btrim(reason)) > 0 and length(reason) <= 500),
  status            text not null default 'requested' check (status in ('requested', 'approved', 'declined')),
  requested_by      uuid not null,
  requested_at      timestamptz not null default now(),
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text check (decision_note is null or length(decision_note) <= 500),
  check ((status = 'requested') = (decided_by is null))
);
create index if not exists idx_recovery_limit_exceptions_employee on public.recovery_limit_exceptions (employee_id);
alter table public.recovery_limit_exceptions enable row level security;
revoke all on public.recovery_limit_exceptions from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.recovery_limit_exceptions from authenticated;
grant select on public.recovery_limit_exceptions to authenticated;
drop policy if exists recovery_limit_exceptions_select on public.recovery_limit_exceptions;
create policy recovery_limit_exceptions_select on public.recovery_limit_exceptions for select
  using (public.pay_session_active() and (employee_id = public.current_employee_id() or public.is_manager_of(employee_id) or has_role('hr_admin', company_id)));
drop trigger if exists audit_recovery_limit_exceptions on public.recovery_limit_exceptions;
create trigger audit_recovery_limit_exceptions after insert or update on public.recovery_limit_exceptions for each row execute function public.write_audit_log();

-- The break a request belongs to, and the Recovery days in it. p_exclude is the request itself when it already exists.
create or replace function public.recovery_break_evaluate(p_employee_id uuid, p_start date, p_end date, p_half_start boolean, p_half_end boolean, p_leave_type text, p_exclude uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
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
      select lr.id, lr.leave_type_code, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end
      from public.leave_requests lr
      where lr.employee_id = p_employee_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval', 'approved')
        and (p_exclude is null or lr.id <> p_exclude) and not (lr.id = any (v_ids))
        and lr.end_date >= v_lo - 31 and lr.start_date <= v_hi + 31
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
$$;
revoke all on function public.recovery_break_evaluate(uuid, date, date, boolean, boolean, text, uuid) from public, anon, authenticated;

-- An approved exception on any request of the break covers the break up to the days HR approved.
create or replace function public.recovery_break_covered(p_request_ids uuid[], p_recovery_days numeric)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.recovery_limit_exceptions x
                 where x.leave_request_id = any (p_request_ids) and x.status = 'approved' and x.recovery_days >= p_recovery_days);
$$;
revoke all on function public.recovery_break_covered(uuid[], numeric) from public, anon, authenticated;

create or replace function public.recovery_limit_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ev jsonb;
  v_ids uuid[];
  v_reason text;
  v_x public.recovery_limit_exceptions%rowtype;
  v_company uuid;
  v_days text;
  v_limit text;
  v_what text;
begin
  -- Enforced for every signed-in person, through any function or a direct write. A session with no signed-in person is the owner's SQL.
  if auth.uid() is null or not public.hr_integrity_enabled('recovery_limits') then
    return coalesce(new, old);
  end if;
  if new.deleted_at is not null or new.status not in ('submitted', 'pending_approval', 'approved') then
    return new;
  end if;
  if tg_op = 'UPDATE' and not (
       (new.status = 'approved' and old.status is distinct from 'approved')
       or old.status not in ('submitted', 'pending_approval', 'approved')
       or new.start_date is distinct from old.start_date or new.end_date is distinct from old.end_date
       or new.half_day_start is distinct from old.half_day_start or new.half_day_end is distinct from old.half_day_end
       or new.leave_type_code is distinct from old.leave_type_code) then
    return new;
  end if;

  v_ev := public.recovery_break_evaluate(new.employee_id, new.start_date, new.end_date, new.half_day_start, new.half_day_end, new.leave_type_code, new.id);
  if v_ev is null or not (v_ev ->> 'over_limit')::boolean then
    return new;
  end if;
  select coalesce(array_agg(x::uuid), '{}') || new.id into v_ids from jsonb_array_elements_text(v_ev -> 'joined_request_ids') x;
  if public.recovery_break_covered(v_ids, (v_ev ->> 'recovery_days')::numeric) then
    return new;
  end if;
  v_days := public.hr_days_text((v_ev ->> 'recovery_days')::numeric);
  v_limit := public.hr_days_text((v_ev ->> 'usual_limit')::numeric);
  v_what := case when (v_ev ->> 'joined_to_annual')::boolean then 'joined to Annual Leave' else 'on its own' end;

  if tg_when = 'AFTER' then
    -- record the exception asked for on this request (the BEFORE pass has already refused a request that asked for none)
    v_reason := btrim(coalesce(current_setting('recovery.exception_reason', true), ''));
    if tg_op = 'INSERT' and v_reason <> '' then
      select e.company_id into v_company from public.employees e where e.id = new.employee_id;
      insert into public.recovery_limit_exceptions (leave_request_id, employee_id, company_id, break_start, break_end, joined_to_annual, usual_limit, recovery_days, reason, requested_by)
      values (new.id, new.employee_id, v_company, (v_ev ->> 'break_start')::date, (v_ev ->> 'break_end')::date, (v_ev ->> 'joined_to_annual')::boolean,
              (v_ev ->> 'usual_limit')::numeric, (v_ev ->> 'recovery_days')::numeric, left(v_reason, 500), auth.uid())
      on conflict (leave_request_id) do nothing;
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    v_reason := btrim(coalesce(current_setting('recovery.exception_reason', true), ''));
    if v_reason = '' then
      raise exception 'This break would include % Recovery Leave day(s) %. The usual limit is % day(s). Shorten the request, or ask for an exception on this request and give a reason: your manager and HR decide it.', v_days, v_what, v_limit
        using errcode = 'P0001', hint = 'recovery_limit_exceeded';
    end if;
    return new;
  end if;

  -- UPDATE: an approval, a return to an active status, or a change of dates on a request that is over the limit and not covered
  select * into v_x from public.recovery_limit_exceptions where leave_request_id = new.id;
  if v_x.id is null then
    raise exception 'This break includes % Recovery Leave day(s) %. The usual limit is % day(s) and no exception was asked for on this request, so it cannot go ahead. The employee can cancel it and ask again with an exception.', v_days, v_what, v_limit
      using errcode = 'P0001', hint = 'recovery_limit_exceeded';
  elsif v_x.status = 'requested' then
    raise exception 'This break includes % Recovery Leave day(s) %. The usual limit is % day(s). HR has not decided the exception on this request yet: an HR Admin decides it first, then it can be approved.', v_days, v_what, v_limit
      using errcode = 'P0001', hint = 'recovery_exception_pending';
  elsif v_x.status = 'declined' then
    raise exception 'HR declined the Recovery Leave exception on this request (% day(s), usual limit %). It cannot be approved. Reject it, or ask the employee to cancel and shorten it.', v_days, v_limit
      using errcode = 'P0001', hint = 'recovery_exception_declined';
  else
    raise exception 'The break now includes % Recovery Leave day(s), more than the % day(s) HR approved as an exception. HR must review the exception again.', v_days, public.hr_days_text(v_x.recovery_days)
      using errcode = 'P0001', hint = 'recovery_exception_outgrown';
  end if;
end;
$$;
revoke all on function public.recovery_limit_guard() from public, anon, authenticated;

drop trigger if exists leave_requests_recovery_limit_before on public.leave_requests;
create trigger leave_requests_recovery_limit_before before insert or update on public.leave_requests for each row execute function public.recovery_limit_guard();
drop trigger if exists leave_requests_recovery_limit_after on public.leave_requests;
create trigger leave_requests_recovery_limit_after after insert on public.leave_requests for each row execute function public.recovery_limit_guard();

-- Read for the request form: what the limit would say for the signed-in employee's own dates. Changes nothing.
create or replace function public.recovery_limit_preview(p_start_date date, p_end_date date, p_half_day_start boolean default false, p_half_day_end boolean default false, p_leave_type_code text default 'recovery')
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_employee uuid;
  v_ev jsonb;
  v_ids uuid[];
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Sign in to check the Recovery Leave limit.' using errcode = '42501';
  end if;
  select id into v_employee from public.employees where user_id = auth.uid() and deleted_at is null;
  if v_employee is null then
    raise exception 'No employee record is linked to your account.';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date or p_end_date - p_start_date > 400 then
    raise exception 'Choose a start date and an end date (the end date on or after the start date).';
  end if;
  v_ev := public.recovery_break_evaluate(v_employee, p_start_date, p_end_date, coalesce(p_half_day_start, false), coalesce(p_half_day_end, false), p_leave_type_code, null);
  select coalesce(array_agg(x::uuid), '{}') into v_ids from jsonb_array_elements_text(v_ev -> 'joined_request_ids') x;
  return (v_ev - 'joined_request_ids') || jsonb_build_object(
    'joined_requests', jsonb_array_length(v_ev -> 'joined_request_ids'),
    'exception_needed', (v_ev ->> 'over_limit')::boolean and not public.recovery_break_covered(v_ids, (v_ev ->> 'recovery_days')::numeric),
    'who_decides', 'Your manager decides the request. An HR Admin of your company decides the exception.');
end;
$$;
revoke all on function public.recovery_limit_preview(date, date, boolean, boolean, text) from public, anon;
grant execute on function public.recovery_limit_preview(date, date, boolean, boolean, text) to authenticated;

-- Read for the approver and HR: the limit, the days in the break and the exception on one existing request.
create or replace function public.recovery_limit_for_request(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  v_company uuid;
  v_ev jsonb;
  v_ids uuid[];
  v_x public.recovery_limit_exceptions%rowtype;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Sign in to see this request.' using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null;
  if lr.id is not null then
    select e.company_id into v_company from public.employees e where e.id = lr.employee_id;
  end if;
  -- one answer for "not found" and "not yours": no probing
  if lr.id is null or not (
       lr.employee_id is not distinct from public.current_employee_id() or public.is_manager_of(lr.employee_id) or has_role('hr_admin', v_company)
       or exists (select 1 from public.approvals a where a.entity_type = 'leave_request' and a.entity_id = lr.id and a.approver_id = auth.uid())) then
    raise exception 'Leave request not found.' using errcode = '42501';
  end if;
  v_ev := public.recovery_break_evaluate(lr.employee_id, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end, lr.leave_type_code, lr.id);
  select coalesce(array_agg(x::uuid), '{}') || lr.id into v_ids from jsonb_array_elements_text(v_ev -> 'joined_request_ids') x;
  select * into v_x from public.recovery_limit_exceptions where leave_request_id = lr.id;
  return (v_ev - 'joined_request_ids') || jsonb_build_object(
    'request_id', lr.id, 'request_status', lr.status,
    'joined_requests', jsonb_array_length(v_ev -> 'joined_request_ids'),
    'exception_needed', (v_ev ->> 'over_limit')::boolean and not public.recovery_break_covered(v_ids, (v_ev ->> 'recovery_days')::numeric),
    'exception', case when v_x.id is null then null else jsonb_build_object(
      'status', v_x.status, 'reason', v_x.reason, 'requested_at', v_x.requested_at, 'approved_for_days', v_x.recovery_days, 'usual_limit', v_x.usual_limit,
      'decided_at', v_x.decided_at, 'decision_note', v_x.decision_note) end,
    'can_decide_exception', has_role('hr_admin', v_company) and lr.employee_id is distinct from public.current_employee_id());
end;
$$;
revoke all on function public.recovery_limit_for_request(uuid) from public, anon;
grant execute on function public.recovery_limit_for_request(uuid) to authenticated;

-- The request and its exception in ONE action. The request itself is made by submit_leave_request (unchanged, whatever its current body is):
-- this function only states the reason for the transaction, and the trigger above records it against the new request.
create or replace function public.submit_leave_request_with_recovery_exception(
  p_leave_type_code text, p_start_date date, p_end_date date, p_half_day_start boolean, p_half_day_end boolean, p_total_days numeric, p_reason text, p_exception_reason text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in to request leave.' using errcode = '42501';
  end if;
  if p_exception_reason is null or btrim(p_exception_reason) = '' then
    raise exception 'Give a reason for the exception.';
  end if;
  if length(p_exception_reason) > 500 then
    raise exception 'The reason must be 500 characters or fewer.';
  end if;
  perform set_config('recovery.exception_reason', btrim(p_exception_reason), true);
  v_id := public.submit_leave_request(p_leave_type_code, p_start_date, p_end_date, p_half_day_start, p_half_day_end, p_total_days, p_reason);
  perform set_config('recovery.exception_reason', '', true);
  return v_id;
end;
$$;
revoke all on function public.submit_leave_request_with_recovery_exception(text, date, date, boolean, boolean, numeric, text, text) from public, anon;
grant execute on function public.submit_leave_request_with_recovery_exception(text, date, date, boolean, boolean, numeric, text, text) to authenticated;

-- HR's decision on the exception. The manager's decision is the ordinary approval of the request.
create or replace function public.hr_decide_recovery_limit_exception(p_request_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  v_x public.recovery_limit_exceptions%rowtype;
  v_company uuid;
  v_ev jsonb;
  v_note text := btrim(coalesce(p_note, ''));
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may decide a Recovery Leave exception.' using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null for update;
  if lr.id is not null then
    select e.company_id into v_company from public.employees e where e.id = lr.employee_id;
  end if;
  if lr.id is null or not has_role('hr_admin', v_company) then
    raise exception 'Only HR Admin may decide a Recovery Leave exception.' using errcode = '42501';
  end if;
  if lr.employee_id is not distinct from public.current_employee_id() then
    raise exception 'You cannot decide an exception on your own leave request. Ask another HR Admin.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then
    raise exception 'Choose Approve or Decline.';
  end if;
  if v_note = '' then
    raise exception 'A reason is required for this decision.';
  end if;
  if length(v_note) > 500 then
    raise exception 'The reason must be 500 characters or fewer.';
  end if;

  select * into v_x from public.recovery_limit_exceptions where leave_request_id = p_request_id for update;
  if v_x.id is null then
    raise exception 'No exception was asked for on this request.';
  end if;
  if v_x.status <> 'requested' then
    if v_x.status = p_decision and v_x.decided_by = auth.uid() then
      return jsonb_build_object('request_id', p_request_id, 'status', v_x.status, 'approved_for_days', v_x.recovery_days, 'usual_limit', v_x.usual_limit, 'decided_at', v_x.decided_at, 'replayed', true);
    end if;
    raise exception 'This exception has already been decided (%). A decision cannot be changed.', v_x.status;
  end if;
  if lr.status not in ('submitted', 'pending_approval') then
    raise exception 'This request is no longer waiting for a decision (%).', lr.status;
  end if;

  -- the break as it stands NOW: the approval covers exactly these days
  v_ev := public.recovery_break_evaluate(lr.employee_id, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end, lr.leave_type_code, lr.id);
  update public.recovery_limit_exceptions
  set status = p_decision, decided_by = auth.uid(), decided_at = now(), decision_note = v_note,
      break_start = (v_ev ->> 'break_start')::date, break_end = (v_ev ->> 'break_end')::date, joined_to_annual = (v_ev ->> 'joined_to_annual')::boolean,
      usual_limit = (v_ev ->> 'usual_limit')::numeric, recovery_days = greatest((v_ev ->> 'recovery_days')::numeric, 0.5)
  where id = v_x.id
  returning * into v_x;
  return jsonb_build_object('request_id', p_request_id, 'status', v_x.status, 'approved_for_days', v_x.recovery_days, 'usual_limit', v_x.usual_limit, 'decided_at', v_x.decided_at, 'replayed', false);
end;
$$;
revoke all on function public.hr_decide_recovery_limit_exception(uuid, text, text) from public, anon;
grant execute on function public.hr_decide_recovery_limit_exception(uuid, text, text) to authenticated;

-- 3. Credits: hold, extension, the employee's view --------------------------------------------------------------------------------------------------------
create table if not exists public.recovery_credit_holds (
  id                    uuid primary key default gen_random_uuid(),
  credit_id             uuid not null references public.comp_day_ledger(id),
  employee_id           uuid not null references public.employees(id),
  company_id            uuid not null references public.companies(id),
  original_earned_date  date not null,
  original_expiry_date  date,
  days_on_hold          numeric(6,2) not null,
  reason                text not null check (length(btrim(reason)) > 0 and length(reason) <= 500),
  status                text not null default 'active' check (status in ('active', 'released')),
  placed_by             uuid not null,
  placed_at             timestamptz not null default now(),
  released_by           uuid,
  released_at           timestamptz,
  resolution            text check (resolution is null or length(resolution) <= 500),
  check ((status = 'active') = (released_by is null and released_at is null))
);
-- Round 2: the days a hold takes out of the balance (void_id: the linked reversal) and what its release returned (one credit, or nothing).
alter table public.recovery_credit_holds add column if not exists void_id uuid references public.comp_day_ledger(id);
alter table public.recovery_credit_holds add column if not exists returned_credit_id uuid references public.comp_day_ledger(id);
alter table public.recovery_credit_holds add column if not exists days_returned numeric(6,2);
alter table public.recovery_credit_holds add column if not exists not_returned_reason text;
create unique index if not exists recovery_credit_holds_one_active on public.recovery_credit_holds (credit_id) where status = 'active';
create index if not exists idx_recovery_credit_holds_employee on public.recovery_credit_holds (employee_id);
alter table public.recovery_credit_holds enable row level security;
revoke all on public.recovery_credit_holds from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.recovery_credit_holds from authenticated;
grant select on public.recovery_credit_holds to authenticated;
drop policy if exists recovery_credit_holds_select on public.recovery_credit_holds;
create policy recovery_credit_holds_select on public.recovery_credit_holds for select
  using (public.pay_session_active() and (employee_id = public.current_employee_id() or has_role('hr_admin', company_id)));
drop trigger if exists audit_recovery_credit_holds on public.recovery_credit_holds;
create trigger audit_recovery_credit_holds after insert or update on public.recovery_credit_holds for each row execute function public.write_audit_log();

create table if not exists public.recovery_credit_extensions (
  id                    uuid primary key default gen_random_uuid(),
  credit_id             uuid not null references public.comp_day_ledger(id),
  new_credit_id         uuid not null references public.comp_day_ledger(id),
  reversal_id           uuid not null references public.comp_day_ledger(id),
  employee_id           uuid not null references public.employees(id),
  company_id            uuid not null references public.companies(id),
  days_extended         numeric(6,2) not null check (days_extended > 0),
  original_earned_date  date not null,
  original_expiry_date  date not null,
  new_expiry_date       date not null,
  reason                text not null check (length(btrim(reason)) > 0 and length(reason) <= 500),
  spendable_before      numeric(7,2) not null,
  spendable_after       numeric(7,2) not null,
  idempotency_key       text not null unique check (length(idempotency_key) between 1 and 200),
  approved_by           uuid not null,
  created_at            timestamptz not null default now(),
  check (new_expiry_date > original_expiry_date)
);
create index if not exists idx_recovery_credit_extensions_employee on public.recovery_credit_extensions (employee_id);
alter table public.recovery_credit_extensions enable row level security;
revoke all on public.recovery_credit_extensions from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.recovery_credit_extensions from authenticated;
grant select on public.recovery_credit_extensions to authenticated;
drop policy if exists recovery_credit_extensions_select on public.recovery_credit_extensions;
create policy recovery_credit_extensions_select on public.recovery_credit_extensions for select
  using (public.pay_session_active() and (employee_id = public.current_employee_id() or has_role('hr_admin', company_id)));
drop trigger if exists audit_recovery_credit_extensions on public.recovery_credit_extensions;
create trigger audit_recovery_credit_extensions after insert on public.recovery_credit_extensions for each row execute function public.write_audit_log();

-- The one access rule of the three HR actions below: an HR Admin of the employee's own company, in an active session, never for themselves.
create or replace function public.recovery_credit_assert_hr(p_credit_id uuid)
returns public.comp_day_ledger
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  c public.comp_day_ledger%rowtype;
  v_company uuid;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may change a Recovery credit.' using errcode = '42501';
  end if;
  select * into c from public.comp_day_ledger where id = p_credit_id;
  if c.id is not null then
    select e.company_id into v_company from public.employees e where e.id = c.employee_id;
  end if;
  -- one answer for "not found" and "another company's": no probing
  if c.id is null or not has_role('hr_admin', v_company) then
    raise exception 'Only HR Admin may change a Recovery credit.' using errcode = '42501';
  end if;
  if c.employee_id is not distinct from public.current_employee_id() then
    raise exception 'You cannot change your own Recovery credit. Ask another HR Admin.' using errcode = '42501';
  end if;
  return c;
end;
$$;
revoke all on function public.recovery_credit_assert_hr(uuid) from public, anon, authenticated;

create or replace function public.hr_hold_recovery_credit(p_credit_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.comp_day_ledger%rowtype;
  v_company uuid;
  v_lot record;
  v_hold public.recovery_credit_holds%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_id uuid := gen_random_uuid();
  v_void uuid;
  v_today date;
begin
  c := public.recovery_credit_assert_hr(p_credit_id);
  if v_reason = '' then raise exception 'A reason is required to put a credit on hold.'; end if;
  if length(v_reason) > 500 then raise exception 'The reason must be 500 characters or fewer.'; end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || c.employee_id::text));

  select * into v_hold from public.recovery_credit_holds where credit_id = p_credit_id and status = 'active';
  if v_hold.id is not null then
    return jsonb_build_object('hold_id', v_hold.id, 'credit_id', p_credit_id, 'status', 'active', 'original_expiry_date', v_hold.original_expiry_date, 'days_on_hold', v_hold.days_on_hold, 'replayed', true);
  end if;
  select l.* into v_lot from public.comp_day_replay_lots(c.employee_id) l where l.lot_id = p_credit_id;
  if v_lot.lot_id is null or v_lot.lot_remaining <= 0 then
    raise exception 'This credit has no days left, so there is nothing to hold.';
  end if;
  if v_lot.lot_expiry is null then
    raise exception 'This credit has no date recorded, so it is already kept out of use until HR records its verified dates. There is nothing to put on hold.';
  end if;
  select e.company_id, (now() at time zone public.country_timezone(e.country_code))::date into v_company, v_today from public.employees e where e.id = c.employee_id;
  -- Round 2: the remaining days leave the balance with the hold (one linked reversal; the credit's own row is untouched) and are kept on the
  -- hold row with the original dates. No booking and no expiry run can reach them until HR releases the hold.
  insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
  values (c.employee_id, v_today, 'reversal', -v_lot.lot_remaining, 'credit_hold', 'recovery_credit_hold', v_id, p_credit_id, v_reason, auth.uid(), 'rch:' || v_id::text || ':void')
  returning id into v_void;
  insert into public.recovery_credit_holds (id, credit_id, employee_id, company_id, original_earned_date, original_expiry_date, days_on_hold, reason, placed_by, void_id)
  values (v_id, p_credit_id, c.employee_id, v_company, v_lot.lot_txn, v_lot.lot_expiry, v_lot.lot_remaining, v_reason, auth.uid(), v_void)
  returning * into v_hold;
  return jsonb_build_object('hold_id', v_hold.id, 'credit_id', p_credit_id, 'status', 'active', 'original_expiry_date', v_hold.original_expiry_date, 'days_on_hold', v_hold.days_on_hold, 'replayed', false);
end;
$$;
revoke all on function public.hr_hold_recovery_credit(uuid, text) from public, anon;
grant execute on function public.hr_hold_recovery_credit(uuid, text) to authenticated;

create or replace function public.hr_release_recovery_credit_hold(p_hold_id uuid, p_resolution text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hold public.recovery_credit_holds%rowtype;
  v_res text := btrim(coalesce(p_resolution, ''));
  v_status text;
  v_today date;
  v_new uuid;
  v_why text;
  v_forfeit date;
begin
  select * into v_hold from public.recovery_credit_holds where id = p_hold_id for update;
  if v_hold.id is null then
    raise exception 'Only HR Admin may change a Recovery credit.' using errcode = '42501';
  end if;
  perform public.recovery_credit_assert_hr(v_hold.credit_id);
  if v_res = '' then raise exception 'Say how the review ended before releasing the hold.'; end if;
  if length(v_res) > 500 then raise exception 'The resolution must be 500 characters or fewer.'; end if;
  if v_hold.status = 'released' then
    return jsonb_build_object('hold_id', v_hold.id, 'status', 'released', 'released_at', v_hold.released_at, 'replayed', true,
             'returned_credit_id', v_hold.returned_credit_id, 'days_returned', coalesce(v_hold.days_returned, 0), 'not_returned_reason', v_hold.not_returned_reason);
  end if;
  -- Round 2: the days the hold took out come back ONCE, as one credit with the ORIGINAL earned and expiry dates (never a new or assumed date).
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || v_hold.employee_id::text));
  select * into v_hold from public.recovery_credit_holds where id = p_hold_id for update;
  if v_hold.status = 'released' then
    return jsonb_build_object('hold_id', v_hold.id, 'status', 'released', 'released_at', v_hold.released_at, 'replayed', true,
             'returned_credit_id', v_hold.returned_credit_id, 'days_returned', coalesce(v_hold.days_returned, 0), 'not_returned_reason', v_hold.not_returned_reason);
  end if;
  select e.employment_status::text, (now() at time zone public.country_timezone(e.country_code))::date into v_status, v_today from public.employees e where e.id = v_hold.employee_id;
  select max((l.created_at at time zone 'UTC')::date) into v_forfeit from public.comp_day_ledger l
  where l.employee_id = v_hold.employee_id and l.source = 'termination_forfeiture' and l.created_at > v_hold.placed_at;
  if v_status = 'terminated' or v_forfeit is not null then
    -- Recovery Leave is forfeited when employment ends: the held days are not handed back afterwards (and are never forfeited twice: they
    -- were outside the balance when the forfeiture was posted).
    v_why := 'The employment ended while this credit was on hold, so its days were not returned.';
  elsif v_hold.void_id is not null and v_hold.days_on_hold > 0 then
    insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, note, created_by, idempotency_key)
    values (v_hold.employee_id, v_hold.original_earned_date, 'earned', v_hold.days_on_hold, 'credit_hold_release', v_hold.original_expiry_date,
            'recovery_credit_hold', v_hold.id, v_res, auth.uid(), 'rch:' || v_hold.id::text || ':return')
    returning id into v_new;
  end if;
  update public.recovery_credit_holds
     set status = 'released', released_by = auth.uid(), released_at = now(), resolution = v_res, returned_credit_id = v_new,
         days_returned = case when v_new is null then 0 else v_hold.days_on_hold end, not_returned_reason = v_why
   where id = v_hold.id returning * into v_hold;
  return jsonb_build_object('hold_id', v_hold.id, 'status', 'released', 'released_at', v_hold.released_at, 'replayed', false,
           'returned_credit_id', v_new, 'days_returned', v_hold.days_returned, 'not_returned_reason', v_why,
           'final_usable_date', case when v_new is null or v_hold.original_expiry_date is null then null else v_hold.original_expiry_date - 1 end,
           -- said to HR at once: the original date passed while the credit was on hold. Nothing is removed; HR may record a documented extension.
           'final_usable_date_passed', v_new is not null and v_hold.original_expiry_date is not null and v_hold.original_expiry_date <= v_today);
end;
$$;
revoke all on function public.hr_release_recovery_credit_hold(uuid, text) from public, anon;
grant execute on function public.hr_release_recovery_credit_hold(uuid, text) to authenticated;

-- A documented extension. The original row is never edited: its remaining days are voided (linked reversal) and re-issued with the new expiry and the
-- ORIGINAL earned date in the same transaction, both rows carrying the extension's id. A repeat with the same key returns the first result.
create or replace function public.hr_extend_recovery_credit(p_credit_id uuid, p_new_expiry_date date, p_reason text, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c public.comp_day_ledger%rowtype;
  v_company uuid;
  v_country text;
  v_today date;
  v_lot record;
  v_x public.recovery_credit_extensions%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_id uuid := gen_random_uuid();
  v_rev uuid;
  v_new uuid;
  v_before numeric;
  v_after numeric;
  v_review_before int;
  v_review_after int;
  v_hold public.recovery_credit_holds%rowtype;
  v_status text;
begin
  c := public.recovery_credit_assert_hr(p_credit_id);
  if v_key = '' or length(v_key) > 200 then raise exception 'A request reference is required.'; end if;
  if v_reason = '' then raise exception 'A reason is required to extend a credit.'; end if;
  if length(v_reason) > 500 then raise exception 'The reason must be 500 characters or fewer.'; end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || c.employee_id::text));

  select * into v_x from public.recovery_credit_extensions where idempotency_key = v_key;
  if v_x.id is not null then
    if v_x.approved_by <> auth.uid() or v_x.credit_id <> p_credit_id or v_x.new_expiry_date is distinct from p_new_expiry_date then
      raise exception 'This request reference was already used for a different extension.';
    end if;
    return jsonb_build_object('extension_id', v_x.id, 'credit_id', v_x.credit_id, 'new_credit_id', v_x.new_credit_id, 'days_extended', v_x.days_extended,
             'original_expiry_date', v_x.original_expiry_date, 'new_expiry_date', v_x.new_expiry_date, 'final_usable_date', v_x.new_expiry_date - 1, 'replayed', true);
  end if;

  select e.company_id, e.country_code, e.employment_status::text into v_company, v_country, v_status from public.employees e where e.id = c.employee_id;
  v_today := (now() at time zone public.country_timezone(v_country))::date;

  -- Round 2: a credit that is ON HOLD. Its days are kept on the hold, outside the balance. The documented extension is HR's resolution: the
  -- hold ends and exactly those days come back once, with the ORIGINAL earned date and the new expiry date HR gives.
  select * into v_hold from public.recovery_credit_holds where credit_id = p_credit_id and status = 'active' for update;
  if v_hold.id is not null then
    if v_status = 'terminated' or exists (select 1 from public.comp_day_ledger l where l.employee_id = c.employee_id and l.source = 'termination_forfeiture' and l.created_at > v_hold.placed_at) then
      raise exception 'The employment ended while this credit was on hold, so there is nothing to extend. Release the hold with a resolution instead.';
    end if;
    if v_hold.void_id is null or v_hold.original_expiry_date is null or v_hold.days_on_hold <= 0 then
      raise exception 'This credit on hold has no days or no date to extend. Release the hold with a resolution instead.';
    end if;
    if p_new_expiry_date is null or p_new_expiry_date <= v_hold.original_expiry_date or p_new_expiry_date <= v_today then
      raise exception 'The new expiry date must be after the current one (%) and after today.', v_hold.original_expiry_date;
    end if;
    v_before := public.comp_day_spendable(c.employee_id);
    if v_before is null then raise exception 'The Recovery Leave balance could not be read. Nothing was saved.'; end if;
    insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, note, created_by, idempotency_key)
    values (c.employee_id, v_hold.original_earned_date, 'earned', v_hold.days_on_hold, 'expiry_extension', p_new_expiry_date, 'recovery_credit_hold', v_hold.id, v_reason, auth.uid(), 'rch:' || v_hold.id::text || ':return')
    returning id into v_new;
    v_after := public.comp_day_spendable(c.employee_id);
    if v_after is null then raise exception 'The Recovery Leave balance could not be read. Nothing was saved.'; end if;
    insert into public.recovery_credit_extensions (id, credit_id, new_credit_id, reversal_id, employee_id, company_id, days_extended, original_earned_date, original_expiry_date, new_expiry_date,
                                                   reason, spendable_before, spendable_after, idempotency_key, approved_by)
    values (v_id, p_credit_id, v_new, v_hold.void_id, c.employee_id, v_company, v_hold.days_on_hold, v_hold.original_earned_date, v_hold.original_expiry_date, p_new_expiry_date,
            v_reason, v_before, v_after, v_key, auth.uid());
    update public.recovery_credit_holds
       set status = 'released', released_by = auth.uid(), released_at = now(), resolution = left('Extended to ' || p_new_expiry_date::text || ': ' || v_reason, 500),
           returned_credit_id = v_new, days_returned = v_hold.days_on_hold
     where id = v_hold.id;
    return jsonb_build_object('extension_id', v_id, 'credit_id', p_credit_id, 'new_credit_id', v_new, 'days_extended', v_hold.days_on_hold,
             'original_expiry_date', v_hold.original_expiry_date, 'new_expiry_date', p_new_expiry_date, 'final_usable_date', p_new_expiry_date - 1, 'replayed', false, 'hold_released', true);
  end if;

  select l.* into v_lot from public.comp_day_replay_lots(c.employee_id) l where l.lot_id = p_credit_id;
  if v_lot.lot_id is null or v_lot.lot_remaining <= 0 then
    raise exception 'This credit has no days left to extend. If it was already removed by the expiry run, HR reviews it as a balance correction.';
  end if;
  if v_lot.lot_expiry is null then
    raise exception 'This credit has no expiry date, so there is nothing to extend. Record its verified dates first.';
  end if;
  if v_lot.lot_suspect then
    raise exception 'This credit is held for review because its history cannot be traced exactly. Resolve that before extending it.';
  end if;
  if p_new_expiry_date is null or p_new_expiry_date <= v_lot.lot_expiry or p_new_expiry_date <= v_today then
    raise exception 'The new expiry date must be after the current one (%) and after today.', v_lot.lot_expiry;
  end if;

  v_before := public.comp_day_spendable(c.employee_id);
  select r.review_needed into v_review_before from public.comp_day_replay(c.employee_id) r;
  if v_before is null then raise exception 'The Recovery Leave balance could not be read. Nothing was saved.'; end if;

  insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
  values (c.employee_id, v_today, 'reversal', -v_lot.lot_remaining, 'expiry_extension_void', 'recovery_expiry_extension', v_id, p_credit_id, v_reason, auth.uid(), 'rce:' || v_id::text || ':void')
  returning id into v_rev;
  insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, expiry_date, reference_type, reference_id, note, created_by, idempotency_key)
  values (c.employee_id, v_lot.lot_txn, 'earned', v_lot.lot_remaining, 'expiry_extension', p_new_expiry_date, 'recovery_expiry_extension', v_id, v_reason, auth.uid(), 'rce:' || v_id::text || ':new')
  returning id into v_new;

  v_after := public.comp_day_spendable(c.employee_id);
  select r.review_needed into v_review_after from public.comp_day_replay(c.employee_id) r;
  -- the days exist once: spendable rises only by the days that had lapsed (zero when the credit was still valid), and no new history problem appears
  if v_after is null or abs(v_after - (v_before + case when v_lot.lot_lapsed then v_lot.lot_remaining else 0 end)) > 0.004 or coalesce(v_review_after, 0) > coalesce(v_review_before, 0) then
    raise exception 'The Recovery balance did not match the expected result after extending (before %, after %). Nothing was saved.', v_before, coalesce(v_after::text, 'unreadable');
  end if;

  insert into public.recovery_credit_extensions (id, credit_id, new_credit_id, reversal_id, employee_id, company_id, days_extended, original_earned_date, original_expiry_date, new_expiry_date,
                                                 reason, spendable_before, spendable_after, idempotency_key, approved_by)
  values (v_id, p_credit_id, v_new, v_rev, c.employee_id, v_company, v_lot.lot_remaining, v_lot.lot_txn, v_lot.lot_expiry, p_new_expiry_date, v_reason, v_before, v_after, v_key, auth.uid());
  -- a hold on the old credit ends with the extension; its original dates stay on the hold row
  update public.recovery_credit_holds set status = 'released', released_by = auth.uid(), released_at = now(), resolution = left('Extended to ' || p_new_expiry_date::text || ': ' || v_reason, 500)
  where credit_id = p_credit_id and status = 'active';

  return jsonb_build_object('extension_id', v_id, 'credit_id', p_credit_id, 'new_credit_id', v_new, 'days_extended', v_lot.lot_remaining,
           'original_expiry_date', v_lot.lot_expiry, 'new_expiry_date', p_new_expiry_date, 'final_usable_date', p_new_expiry_date - 1, 'replayed', false);
end;
$$;
revoke all on function public.hr_extend_recovery_credit(uuid, date, text, text) from public, anon;
grant execute on function public.hr_extend_recovery_credit(uuid, date, text, text) to authenticated;

-- Read: each credit that still holds days, for the employee, their manager line and HR. The final usable date is the last local date on which leave funded by
-- the credit can be approved (a credit is lapsed from its expiry date on). Credits with no date are listed apart and are never dated by assumption.
create or replace function public.recovery_credit_lots(p_employee_id uuid default null)
returns table (credit_id uuid, earned_date date, days_remaining numeric, expiry_date date, final_usable_date date, state text, source text,
               hold_reason text, extended_from date, needs_review boolean)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_employee uuid := coalesce(p_employee_id, public.current_employee_id());
  v_company uuid;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Sign in to see Recovery credits.' using errcode = '42501';
  end if;
  select e.company_id into v_company from public.employees e where e.id = v_employee;
  if v_company is null or not (v_employee is not distinct from public.current_employee_id() or public.is_manager_of(v_employee) or has_role('hr_admin', v_company)) then
    raise exception 'Recovery credits not found.' using errcode = '42501';
  end if;
  -- Round 2: a credit on hold is listed from its hold (its days are kept there, outside the balance, with the original dates). States:
  -- 'usable' (a booking can use it), 'on_hold' and 'no_date' (waiting for HR: not used, not expired), 'lapsed' (its date has passed).
  return query
    select q.c1, q.c2, q.c3, q.c4, q.c5, q.c6, q.c7, q.c8, q.c9, q.c10
    from (
      select l.lot_id as c1, l.lot_txn as c2, l.lot_remaining as c3, l.lot_expiry as c4, case when l.lot_expiry is null then null else l.lot_expiry - 1 end as c5,
             case when l.lot_expiry is null then 'no_date'
                  when l.lot_lapsed then 'lapsed'
                  else 'usable' end as c6,
             l.lot_source as c7, null::text as c8, x.original_expiry_date as c9, l.lot_suspect as c10
      from public.comp_day_replay_lots(v_employee) l
      left join public.recovery_credit_extensions x on x.new_credit_id = l.lot_id
      where l.lot_remaining > 0
        and not exists (select 1 from public.recovery_credit_holds h where h.credit_id = l.lot_id and h.status = 'active')
      union all
      select h.credit_id, h.original_earned_date,
             (h.days_on_hold + coalesce((select l.lot_remaining from public.comp_day_replay_lots(v_employee) l where l.lot_id = h.credit_id), 0))::numeric,
             h.original_expiry_date, case when h.original_expiry_date is null then null else h.original_expiry_date - 1 end,
             'on_hold', c.source, h.reason, null::date, false
      from public.recovery_credit_holds h
      join public.comp_day_ledger c on c.id = h.credit_id
      where h.employee_id = v_employee and h.status = 'active'
    ) q
    where q.c3 > 0
    order by (q.c4 is null), q.c4, q.c2, q.c1;
end;
$$;
revoke all on function public.recovery_credit_lots(uuid) from public, anon;
grant execute on function public.recovery_credit_lots(uuid) to authenticated;

-- 3b. ROUND 2: credits waiting for HR are not used by a booking (QA R0D third bullet; Q07, Q17) -----------------------------------------------------------
-- One figure for everyone who asks "what can be used now": the shared spendable figure (comp_day_spendable, unchanged) less the credits with
-- no date. Days on hold are already outside the ledger balance (the hold took them out), so they are reported, not subtracted.
--   spendable       the shared replay figure (unchanged)
--   usable          what a booking may use now
--   on_hold         days kept on active holds
--   undated         days on credits with no expiry date (never dated by assumption)
--   waiting_for_hr  on_hold + undated: visible to the employee and HR, not used and not expired until HR documents a resolution
-- NULL = the balance could not be read (never a trustworthy zero).
create or replace function public.recovery_credit_position(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_spend numeric;
  v_undated numeric;
  v_held_left numeric;
  v_on_hold numeric;
begin
  v_spend := public.comp_day_spendable(p_employee_id);
  if v_spend is null then
    return null;
  end if;
  -- v_held_left: days sitting on a credit that is on hold (normally none: the hold takes them out, and a refund joins the hold at once)
  select coalesce(sum(l.lot_remaining) filter (where l.lot_expiry is null and h.id is null), 0),
         coalesce(sum(l.lot_remaining) filter (where h.id is not null and not l.lot_lapsed), 0)
    into v_undated, v_held_left
  from public.comp_day_replay_lots(p_employee_id) l
  left join public.recovery_credit_holds h on h.credit_id = l.lot_id and h.status = 'active'
  where l.lot_remaining > 0;
  select coalesce(sum(h.days_on_hold), 0) + v_held_left into v_on_hold from public.recovery_credit_holds h where h.employee_id = p_employee_id and h.status = 'active';
  return jsonb_build_object(
    'spendable', v_spend,
    'usable', greatest(0, v_spend - v_undated - v_held_left),
    'on_hold', v_on_hold,
    'undated', v_undated,
    'waiting_for_hr', v_on_hold + v_undated);
end;
$$;
revoke all on function public.recovery_credit_position(uuid) from public, anon, authenticated;

-- The one sentence of the refusals: it names HR and says what can be used now.
create or replace function public.recovery_waiting_message(p_when text, p_needed numeric, p_usable numeric, p_waiting numeric)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when p_when = 'submit'
    then 'This request needs ' || public.hr_days_text(p_needed) || ' day(s) of Recovery Leave and you can use ' || public.hr_days_text(p_usable) || ' day(s) now. '
      || public.hr_days_text(p_waiting) || ' more day(s) are waiting for HR to review (on hold, or with no date recorded) and cannot be used until HR has reviewed them. '
      || case when p_usable > 0 then 'Ask HR to review those credits, or shorten the request to ' || public.hr_days_text(p_usable) || ' day(s) or fewer.'
              else 'Ask HR to review those credits, then send the request again.' end || ' Nothing was sent.'
    else 'This leave cannot be approved yet: it needs ' || public.hr_days_text(p_needed) || ' day(s) of Recovery Leave and only ' || public.hr_days_text(p_usable) || ' day(s) can be used now. '
      || public.hr_days_text(p_waiting) || ' more day(s) are waiting for HR to review (on hold, or with no date recorded). An HR Admin must review those credits first; then decide this request again. Nothing was changed.'
    end;
$$;
revoke all on function public.recovery_waiting_message(text, numeric, numeric, numeric) from public, anon, authenticated;

-- Read for the screens: the employee's own figure, their manager line and HR of the company (the same people as recovery_credit_lots).
create or replace function public.recovery_credit_summary(p_employee_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_employee uuid := coalesce(p_employee_id, public.current_employee_id());
  v_company uuid;
  v_pos jsonb;
  v_pending numeric;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Sign in to see Recovery credits.' using errcode = '42501';
  end if;
  select e.company_id into v_company from public.employees e where e.id = v_employee;
  if v_company is null or not (v_employee is not distinct from public.current_employee_id() or public.is_manager_of(v_employee) or has_role('hr_admin', v_company)) then
    raise exception 'Recovery credits not found.' using errcode = '42501';
  end if;
  v_pos := public.recovery_credit_position(v_employee);
  if v_pos is null then
    raise exception 'The Recovery Leave balance could not be read.';
  end if;
  select coalesce(sum(r.total_days), 0) into v_pending
  from public.leave_requests r
  where r.employee_id = v_employee and r.leave_type_code = 'recovery' and r.status::text in ('submitted', 'pending_approval') and r.deleted_at is null;
  -- usable_for_new_request: what a NEW request may ask for (what can be used now, less the Recovery Leave requests already waiting)
  return v_pos || jsonb_build_object('pending', v_pending, 'usable_for_new_request', greatest(0, (v_pos ->> 'usable')::numeric - v_pending),
                                     'review_blocks_use', public.hr_integrity_enabled('recovery_review_blocks_use'));
end;
$$;
revoke all on function public.recovery_credit_summary(uuid) from public, anon;
grant execute on function public.recovery_credit_summary(uuid) to authenticated;

-- The two refusals that name HR before anything is posted. Both apply ONLY to a person who has days waiting for HR.
--   leave_requests, BEFORE INSERT: a Recovery Leave request larger than what can be used now (after the requests already waiting) is not sent.
--   approvals, BEFORE UPDATE:      a step of such a request is not approved while it is larger than what can be used now. Rejecting stays possible.
-- The ledger guard (section 1) is the third wall, on the 'redeemed' row itself.
create or replace function public.recovery_usable_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_pos jsonb;
  v_pending numeric;
  v_usable numeric;
  lr public.leave_requests%rowtype;
begin
  if not public.hr_integrity_enabled('recovery_review_blocks_use') then
    return new;
  end if;

  if tg_table_name = 'leave_requests' then
    if new.leave_type_code is distinct from 'recovery' or new.status::text not in ('submitted', 'pending_approval') or new.total_days is null then
      return new;
    end if;
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || new.employee_id::text));
    v_pos := public.recovery_credit_position(new.employee_id);
    if v_pos is null or (v_pos ->> 'waiting_for_hr')::numeric <= 0 then
      return new;
    end if;
    select coalesce(sum(r.total_days), 0) into v_pending
    from public.leave_requests r
    where r.employee_id = new.employee_id and r.leave_type_code = 'recovery' and r.status::text in ('submitted', 'pending_approval') and r.deleted_at is null and r.id <> new.id;
    v_usable := greatest(0, (v_pos ->> 'usable')::numeric - v_pending);
    if new.total_days > v_usable + 0.004 then
      raise exception '%', public.recovery_waiting_message('submit', new.total_days, v_usable, (v_pos ->> 'waiting_for_hr')::numeric) using errcode = '23514';
    end if;
    return new;
  end if;

  -- approvals
  if new.entity_type::text <> 'leave_request' or new.decision::text <> 'approved' or old.decision::text <> 'pending' then
    return new;
  end if;
  select * into lr from public.leave_requests where id = new.entity_id;
  if lr.id is null or lr.leave_type_code is distinct from 'recovery' or lr.status::text not in ('submitted', 'pending_approval') then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || lr.employee_id::text));
  v_pos := public.recovery_credit_position(lr.employee_id);
  if v_pos is null or (v_pos ->> 'waiting_for_hr')::numeric <= 0 then
    return new;
  end if;
  if lr.total_days > (v_pos ->> 'usable')::numeric + 0.004 then
    raise exception '%', public.recovery_waiting_message('approve', lr.total_days, (v_pos ->> 'usable')::numeric, (v_pos ->> 'waiting_for_hr')::numeric) using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.recovery_usable_guard() from public, anon, authenticated;

drop trigger if exists leave_requests_recovery_usable_before on public.leave_requests;
create trigger leave_requests_recovery_usable_before before insert on public.leave_requests for each row execute function public.recovery_usable_guard();
drop trigger if exists approvals_recovery_usable_guard on public.approvals;
create trigger approvals_recovery_usable_guard before update of decision on public.approvals for each row execute function public.recovery_usable_guard();

-- Days refunded to a credit that is on hold (a booking approved before the hold is cancelled during it) join the hold in the same
-- transaction: one more linked reversal under the hold's reference, and the hold's own count rises by the same days. Nothing is created
-- or lost; the release returns them with the rest.
create or replace function public.recovery_hold_absorb_refund()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  h record;
  v_rem numeric;
  v_n int;
begin
  if not exists (select 1 from public.recovery_credit_holds x where x.employee_id = new.employee_id and x.status = 'active') then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || new.employee_id::text));
  for h in select x.* from public.recovery_credit_holds x where x.employee_id = new.employee_id and x.status = 'active' order by x.placed_at, x.id for update loop
    select l.lot_remaining into v_rem from public.comp_day_replay_lots(new.employee_id) l where l.lot_id = h.credit_id;
    if coalesce(v_rem, 0) > 0 then
      select count(*) into v_n from public.comp_day_ledger c where c.reference_type = 'recovery_credit_hold' and c.reference_id = h.id and c.days < 0;
      insert into public.comp_day_ledger (employee_id, txn_date, entry_type, days, source, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
      values (new.employee_id, new.txn_date, 'reversal', -v_rem, 'credit_hold', 'recovery_credit_hold', h.id, h.credit_id,
              'Days returned to a credit that is on hold stay on hold until HR releases it.', coalesce(auth.uid(), h.placed_by), 'rch:' || h.id::text || ':void:' || (v_n + 1)::text);
      update public.recovery_credit_holds set days_on_hold = days_on_hold + v_rem where id = h.id;
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.recovery_hold_absorb_refund() from public, anon, authenticated;

drop trigger if exists comp_day_ledger_hold_absorb_refund on public.comp_day_ledger;
create trigger comp_day_ledger_hold_absorb_refund after insert on public.comp_day_ledger for each row
  when (new.entry_type = 'reversal' and new.days > 0) execute function public.recovery_hold_absorb_refund();

-- HR's review list: the people of the HR Admin's own companies who have Recovery days waiting for HR (on hold, or with no date), the
-- longest-waiting hold first. Never the HR Admin's own record (another HR Admin reviews that). Read only; the review itself is done on the
-- person's profile (Leave), with the existing hold, release, extension and classification controls.
create or replace function public.hr_recovery_credits_waiting()
returns table (employee_id uuid, employee_name text, company_id uuid, on_hold_days numeric, undated_days numeric, oldest_hold_at timestamptz, hold_reasons text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me uuid := public.current_employee_id();
  r record;
  v_pos jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may see the Recovery credits waiting for review.' using errcode = '42501';
  end if;
  for r in
    select e.id, btrim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')) as name, e.company_id as co
    from public.employees e
    where e.deleted_at is null and e.employment_status::text <> 'terminated' and e.id is distinct from v_me and has_role('hr_admin', e.company_id)
      and (exists (select 1 from public.recovery_credit_holds h where h.employee_id = e.id and h.status = 'active')
           or exists (select 1 from public.comp_day_ledger l where l.employee_id = e.id and l.days > 0 and l.entry_type::text in ('earned', 'adjustment')
                        and (l.expiry_date is null or l.entry_type::text = 'adjustment')))
    order by e.last_name, e.first_name, e.id
  loop
    v_pos := public.recovery_credit_position(r.id);
    if v_pos is not null and (v_pos ->> 'waiting_for_hr')::numeric > 0 then
      employee_id := r.id; employee_name := r.name; company_id := r.co;
      on_hold_days := (v_pos ->> 'on_hold')::numeric; undated_days := (v_pos ->> 'undated')::numeric;
      select min(h.placed_at), string_agg(h.reason, '; ' order by h.placed_at) into oldest_hold_at, hold_reasons
      from public.recovery_credit_holds h where h.employee_id = r.id and h.status = 'active';
      return next;
    end if;
  end loop;
end;
$$;
revoke all on function public.hr_recovery_credits_waiting() from public, anon;
grant execute on function public.hr_recovery_credits_waiting() to authenticated;

-- 4. Work during booked leave: the manager's confirmation ---------------------------------------------------------------------------------------------
create table if not exists public.leave_day_work_confirmations (
  id                uuid primary key default gen_random_uuid(),
  leave_request_id  uuid not null references public.leave_requests(id),
  local_date        date not null,
  employee_id       uuid not null references public.employees(id),
  company_id        uuid not null references public.companies(id),
  confirmed_days    numeric(3,1) not null check (confirmed_days in (0, 0.5, 1)),
  note              text not null check (length(btrim(note)) > 0 and length(note) <= 500),
  confirmed_by      uuid not null,
  confirmed_at      timestamptz not null default now(),
  unique (leave_request_id, local_date)
);
alter table public.leave_day_work_confirmations enable row level security;
revoke all on public.leave_day_work_confirmations from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.leave_day_work_confirmations from authenticated;
grant select on public.leave_day_work_confirmations to authenticated;
drop policy if exists leave_day_work_confirmations_select on public.leave_day_work_confirmations;
create policy leave_day_work_confirmations_select on public.leave_day_work_confirmations for select
  using (public.pay_session_active() and (employee_id = public.current_employee_id() or public.is_manager_of(employee_id) or has_role('hr_admin', company_id)));
drop trigger if exists audit_leave_day_work_confirmations on public.leave_day_work_confirmations;
create trigger audit_leave_day_work_confirmations after insert on public.leave_day_work_confirmations for each row execute function public.write_audit_log();

-- The employee's manager (anyone above them in the reporting line) says how much of the leave day was worked: none, half or the whole day. Once per day.
create or replace function public.manager_confirm_leave_day_work(p_request_id uuid, p_local_date date, p_confirmed_days numeric, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  v_company uuid;
  v_c public.leave_day_work_confirmations%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only the employee''s manager may confirm work on a leave day.' using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null;
  if lr.id is null or not public.is_manager_of(lr.employee_id) or lr.employee_id is not distinct from public.current_employee_id() then
    raise exception 'Only the employee''s manager may confirm work on a leave day.' using errcode = '42501';
  end if;
  if lr.status <> 'approved' or p_local_date is null or p_local_date < lr.start_date or p_local_date > lr.end_date then
    raise exception 'Choose a day inside an approved leave request.';
  end if;
  if p_confirmed_days is null or p_confirmed_days not in (0, 0.5, 1) then
    raise exception 'Choose No work, Half a day or The whole day.';
  end if;
  if v_note = '' then raise exception 'Say what you are confirming.'; end if;
  if length(v_note) > 500 then raise exception 'The note must be 500 characters or fewer.'; end if;

  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || lr.employee_id::text));
  select * into v_c from public.leave_day_work_confirmations where leave_request_id = p_request_id and local_date = p_local_date;
  if v_c.id is not null then
    if v_c.confirmed_days = p_confirmed_days and v_c.confirmed_by = auth.uid() then
      return jsonb_build_object('confirmation_id', v_c.id, 'request_id', p_request_id, 'local_date', p_local_date, 'confirmed_days', v_c.confirmed_days, 'confirmed_at', v_c.confirmed_at, 'replayed', true);
    end if;
    raise exception 'Work on this day has already been confirmed (% day). It cannot be changed here: HR reviews the day.', public.hr_days_text(v_c.confirmed_days);
  end if;
  select e.company_id into v_company from public.employees e where e.id = lr.employee_id;
  insert into public.leave_day_work_confirmations (leave_request_id, local_date, employee_id, company_id, confirmed_days, note, confirmed_by)
  values (p_request_id, p_local_date, lr.employee_id, v_company, p_confirmed_days, v_note, auth.uid())
  returning * into v_c;
  return jsonb_build_object('confirmation_id', v_c.id, 'request_id', p_request_id, 'local_date', p_local_date, 'confirmed_days', v_c.confirmed_days, 'confirmed_at', v_c.confirmed_at, 'replayed', false);
end;
$$;
revoke all on function public.manager_confirm_leave_day_work(uuid, date, numeric, text) from public, anon;
grant execute on function public.manager_confirm_leave_day_work(uuid, date, numeric, text) to authenticated;

-- What the manager confirms from: the approved Annual Leave days of the people who report to the caller, in the last 93 days, on which completed
-- work was recorded, with the recorded time and the confirmation if there is one. It shows nothing the manager could not already read (their
-- reports' leave requests and attendance are readable to them through row-level security); it is a function so the list is the same for everyone
-- and limited to people the caller manages. Half days of a request are left out, as in HR's list (HR cannot change them here). Read only.
-- Returns a JSON array (empty when there is nothing, or no employee record is linked to the caller).
create or replace function public.manager_leave_day_work_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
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
    cross join lateral (select g::date as local_date from generate_series(greatest(lr.start_date, current_date - 93), least(lr.end_date, current_date), interval '1 day') g) d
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
      and not (d.local_date = lr.start_date and lr.half_day_start) and not (d.local_date = lr.end_date and lr.half_day_end)
      and e.id is distinct from public.current_employee_id() and public.is_manager_of(e.id)
      and w.secs > 0
    limit 200
  ) x;
  return v_rows;
end;
$$;
revoke all on function public.manager_leave_day_work_list() from public, anon;
grant execute on function public.manager_leave_day_work_list() to authenticated;

-- REPLACES hr_decide_leave_day_review (previous definition: 20270123000500_leave_day_review_safety.sql). Every check and effect of that body is kept
-- word for word. Added: (a) HR cannot review their own leave; (b) a restoration needs the manager's confirmation for that day and cannot exceed it.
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
  v_confirmed numeric;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may review work during approved leave.' using errcode = '42501';
  end if;
  select e.company_id, e.id into v_company, v_employee from public.leave_requests lr join public.employees e on e.id = lr.employee_id where lr.id = p_request_id and lr.deleted_at is null;
  if v_company is null then
    raise exception 'Leave request not found.';
  end if;
  perform public.ldr_assert_hr(v_company);
  -- added (a)
  if v_employee is not distinct from public.current_employee_id() then
    raise exception 'You cannot review work on your own leave. Ask another HR Admin.' using errcode = '42501';
  end if;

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
  -- added (b): a clock-in alone restores nothing; HR restores only what the manager confirmed was worked
  if v_want > 0 and public.hr_integrity_enabled('leave_day_manager_confirmation') then
    select c.confirmed_days into v_confirmed from public.leave_day_work_confirmations c where c.leave_request_id = p_request_id and c.local_date = p_local_date;
    if v_confirmed is null then
      raise exception 'The employee''s manager has not confirmed the work on this day yet. Ask the manager to confirm it; then you can restore the confirmed part.'
        using errcode = 'P0001', hint = 'manager_confirmation_missing';
    end if;
    if v_want > v_confirmed then
      raise exception 'The manager confirmed % day of work on this day. You can restore at most that.', public.hr_days_text(v_confirmed)
        using errcode = 'P0001', hint = 'manager_confirmation_smaller';
    end if;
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

-- 5. Attendance: nobody corrects their own ----------------------------------------------------------------------------------------------------------------
-- hr_correct_attendance_session and hr_add_missing_attendance write an attendance_session_corrections row; hr_close_attendance_session stamps hr_closed_by.
-- Both are refused when the acting HR Admin is the employee. The three functions are unchanged; the refusal rolls their whole action back.
create or replace function public.attendance_self_correction_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid;
begin
  if auth.uid() is null or not public.hr_integrity_enabled('attendance_self_correction_guard') then
    return new;
  end if;
  if tg_table_name = 'attendance_session_corrections' then
    v_actor := new.actor_id;
    if v_actor is distinct from auth.uid() then
      raise exception 'An attendance correction is recorded under the person who made it.' using errcode = '42501';
    end if;
  else
    if new.hr_closed_by is null or new.hr_closed_by is not distinct from old.hr_closed_by then
      return new;
    end if;
    v_actor := new.hr_closed_by;
  end if;
  if exists (select 1 from public.employees e where e.id = new.employee_id and e.user_id = v_actor) then
    raise exception 'You cannot correct your own attendance. Ask another HR Admin of your company.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.attendance_self_correction_guard() from public, anon, authenticated;

drop trigger if exists attendance_session_corrections_no_self on public.attendance_session_corrections;
create trigger attendance_session_corrections_no_self before insert on public.attendance_session_corrections for each row execute function public.attendance_self_correction_guard();
drop trigger if exists attendance_sessions_no_self_close on public.attendance_sessions;
create trigger attendance_sessions_no_self_close before update of hr_closed_by on public.attendance_sessions for each row execute function public.attendance_self_correction_guard();

-- =====================================================================================================================
-- CORRECTION SECTION (HR Batch 1, after parts A and B were joined): advance Annual Leave needs HR as well as the manager (Q01)
-- =====================================================================================================================
-- Part A stores the advance days on the request (leave_requests.advance_days) and holds the 10-day limit. The owner's answer also asks for
-- HR's approval. This section adds it the way part B gates a Recovery Leave exception:
--   * leave_advance_agreements (new): one row per leave request that carries advance days, created with the request.
--   * a guard on leave_requests: such a request cannot reach FINAL approval until an HR Admin of the employee's company, who is not the
--     requester, has agreed to the advance (hr_decide_leave_advance). The manager's decision stays the ordinary approval and is refused,
--     with the reason, until then. A declined advance cannot be approved: the manager rejects it or the employee cancels it.
--   * the decision is recorded once with the real person; a repeat by the same person changes nothing; it cannot be changed afterwards.
-- FORWARD RECOVERY for this one rule: the guard reads the switch 'leave_advance_hr_agreement' in hr_integrity_switches (part B's table). No
-- row is stored for it, and a missing row means ON (part B's rule, and part B's owner pack goes on counting exactly its own four rows).
-- The owner switches it off by moving forward, and on again by setting enabled = true:
--   insert into public.hr_integrity_switches (key, enabled, note) values ('leave_advance_hr_agreement', false, 'switched off by the owner')
--     on conflict (key) do update set enabled = false, updated_at = now();
-- With it off the manager's approval alone is final again; agreements already recorded stay. hrb1_r94a_20_verify_readonly.sql row 15 reports it.
-- Like every guard of this file it acts on signed-in sessions; owner SQL is not second-guessed. Changes no existing row. Repeatable.

create table if not exists public.leave_advance_agreements (
  id                uuid primary key default gen_random_uuid(),
  leave_request_id  uuid not null unique references public.leave_requests(id),
  employee_id       uuid not null references public.employees(id),
  company_id        uuid not null references public.companies(id),
  advance_days      numeric(5,2) not null check (advance_days > 0),
  status            text not null default 'requested' check (status in ('requested', 'agreed', 'declined')),
  requested_at      timestamptz not null default now(),
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text check (decision_note is null or length(decision_note) <= 500),
  check ((status = 'requested') = (decided_by is null))
);
-- Round 2 (Q01): advance_days is the amount the EMPLOYEE has agreed to (at sending, or later through confirm_leave_advance when the
-- advance grew). consented_at says when. earlier_decisions keeps every consent and HR decision that a larger amount replaced, so nothing is
-- lost when HR is asked again. posted_* is the advance actually in effect when the days were taken off, and who approved it.
alter table public.leave_advance_agreements add column if not exists consented_at timestamptz;
alter table public.leave_advance_agreements add column if not exists earlier_decisions jsonb not null default '[]'::jsonb;
alter table public.leave_advance_agreements add column if not exists posted_days numeric(5,2);
alter table public.leave_advance_agreements add column if not exists posted_at timestamptz;
alter table public.leave_advance_agreements add column if not exists posted_by uuid;
create index if not exists idx_leave_advance_agreements_employee on public.leave_advance_agreements (employee_id);
create index if not exists idx_leave_advance_agreements_open on public.leave_advance_agreements (company_id) where status = 'requested';
alter table public.leave_advance_agreements enable row level security;
revoke all on public.leave_advance_agreements from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.leave_advance_agreements from authenticated;
grant select on public.leave_advance_agreements to authenticated;
drop policy if exists leave_advance_agreements_select on public.leave_advance_agreements;
create policy leave_advance_agreements_select on public.leave_advance_agreements for select
  using (public.pay_session_active() and (employee_id = public.current_employee_id() or public.is_manager_of(employee_id) or has_role('hr_admin', company_id)
         or exists (select 1 from public.approvals a where a.entity_type = 'leave_request' and a.entity_id = leave_request_id and a.approver_id = auth.uid())));
drop trigger if exists audit_leave_advance_agreements on public.leave_advance_agreements;
create trigger audit_leave_advance_agreements after insert or update on public.leave_advance_agreements for each row execute function public.write_audit_log();

create or replace function public.leave_advance_agreement_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_x public.leave_advance_agreements%rowtype;
  v_company uuid;
begin
  if tg_op = 'INSERT' then
    -- AFTER INSERT: the agreement is asked for with the request itself, on every path.
    if coalesce(new.advance_days, 0) > 0 then
      select e.company_id into v_company from public.employees e where e.id = new.employee_id;
      insert into public.leave_advance_agreements (leave_request_id, employee_id, company_id, advance_days, consented_at)
      values (new.id, new.employee_id, v_company, new.advance_days, now())
      on conflict (leave_request_id) do nothing;
    end if;
    return new;
  end if;

  -- BEFORE UPDATE: final approval only. A session with no signed-in person is the owner's SQL.
  if auth.uid() is null or not public.hr_integrity_enabled('leave_advance_hr_agreement') then return new; end if;
  if not (new.status = 'approved' and old.status is distinct from 'approved') then return new; end if;

  -- Round 2: the rule follows the agreement row, which also exists when the advance arose AFTER the request was sent (the employee
  -- confirmed it through confirm_leave_advance). The amount itself is rechecked where the days are taken off (leave_ledger_integrity_guard).
  select * into v_x from public.leave_advance_agreements where leave_request_id = new.id;
  if v_x.id is null and coalesce(new.advance_days, 0) <= 0 then return new; end if;
  if v_x.id is not null and v_x.status = 'agreed' and v_x.advance_days >= coalesce(new.advance_days, 0) then
    return new;
  end if;
  if v_x.id is not null and v_x.status = 'declined' then
    raise exception 'HR did not agree to the % day(s) of advance Annual Leave on this request, so it cannot be approved. Reject it, or ask the employee to cancel it and send a shorter request.', public.hr_days_text(v_x.advance_days)
      using errcode = 'P0001', hint = 'advance_hr_declined';
  end if;
  raise exception 'This request includes % day(s) of advance Annual Leave. An HR Admin of the employee''s company must agree to the advance before the request can be approved, and HR has not decided yet. Nothing was saved.', public.hr_days_text(coalesce(v_x.advance_days, new.advance_days))
    using errcode = 'P0001', hint = 'advance_hr_pending';
end;
$$;
revoke all on function public.leave_advance_agreement_guard() from public, anon, authenticated;

drop trigger if exists leave_requests_advance_agreement_after on public.leave_requests;
create trigger leave_requests_advance_agreement_after after insert on public.leave_requests for each row execute function public.leave_advance_agreement_guard();
drop trigger if exists leave_requests_advance_agreement_before on public.leave_requests;
create trigger leave_requests_advance_agreement_before before update on public.leave_requests for each row execute function public.leave_advance_agreement_guard();

-- HR's decision on the advance. The manager's decision is the ordinary approval of the request.
create or replace function public.hr_decide_leave_advance(p_request_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  e public.employees%rowtype;
  v_x public.leave_advance_agreements%rowtype;
  v_chk jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may decide an advance of Annual Leave.' using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null for update;
  if lr.id is not null then
    select * into e from public.employees where id = lr.employee_id;
  end if;
  -- one answer for "not found" and "not yours"
  if lr.id is null or not has_role('hr_admin', e.company_id, e.country_code) then
    raise exception 'Only HR Admin may decide an advance of Annual Leave.' using errcode = '42501';
  end if;
  if e.user_id = auth.uid() then
    raise exception 'You cannot decide the advance on your own leave request. Ask another HR Admin.' using errcode = '42501';
  end if;
  if coalesce(lr.advance_days, 0) <= 0 and not exists (select 1 from public.leave_advance_agreements x where x.leave_request_id = lr.id) then
    raise exception 'This request asks for no advance leave, so there is nothing to decide.';
  end if;
  if p_decision is null or p_decision not in ('agreed', 'declined') then
    raise exception 'Choose Agree or Decline.';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Give a reason for declining: the employee and the manager see it.';
  end if;
  if length(coalesce(v_note, '')) > 500 then
    raise exception 'The note must be 500 characters or fewer.';
  end if;

  if coalesce(lr.advance_days, 0) > 0 then
    insert into public.leave_advance_agreements (leave_request_id, employee_id, company_id, advance_days, consented_at)
    values (lr.id, lr.employee_id, e.company_id, lr.advance_days, lr.created_at)
    on conflict (leave_request_id) do nothing;
  end if;
  select * into v_x from public.leave_advance_agreements where leave_request_id = lr.id for update;
  if v_x.status <> 'requested' then
    if v_x.status = p_decision and v_x.decided_by = auth.uid() then
      return jsonb_build_object('request_id', lr.id, 'status', v_x.status, 'advance_days', v_x.advance_days, 'decided_at', v_x.decided_at, 'replayed', true);
    end if;
    raise exception 'The advance on this request has already been decided (%). A decision cannot be changed.', v_x.status;
  end if;
  if lr.status not in ('submitted', 'pending_approval') then
    raise exception 'This request is no longer waiting for a decision (%).', lr.status;
  end if;

  -- Round 2: HR agrees to the amount the advance really is NOW, never to a figure captured earlier. Same lock order as a decision
  -- (the request row, then the person's ledger locks). Declining is always possible.
  if p_decision = 'agreed' then
    perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || lr.employee_id::text));
    perform pg_advisory_xact_lock(hashtext('leave_ledger:' || lr.employee_id::text));
    v_chk := public.leave_advance_recheck(lr.id, null);
    if v_chk ->> 'state' = 'balance_unknown' then
      raise exception 'The advance on this request cannot be worked out: %. Confirm the Annual Leave balance on the employee''s Leave tab first, then decide the advance. Nothing was saved.',
        rtrim(coalesce(v_chk ->> 'confirmation_reason', 'HR has not confirmed this balance'), '.') using errcode = '23514', hint = 'advance_balance_unknown';
    elsif v_chk ->> 'state' = 'over_limit' then
      raise exception 'Agreeing would leave % day(s) of advance Annual Leave outstanding. The limit is % at any one time. Decline the advance, or ask the employee for a shorter request. Nothing was saved.',
        trim_scale((v_chk ->> 'advance_after')::numeric), trim_scale((v_chk ->> 'advance_limit')::numeric) using errcode = '23514', hint = 'advance_over_limit';
    elsif v_chk ->> 'state' = 'consent_needed' then
      raise exception 'This request now needs % day(s) of advance Annual Leave and the employee has agreed to % day(s). The employee must confirm the new figure on My Leave before HR can agree. Nothing was saved.',
        trim_scale((v_chk ->> 'advance_needed')::numeric), trim_scale((v_chk ->> 'consented_days')::numeric) using errcode = '23514', hint = 'advance_consent_needed';
    end if;
  end if;

  update public.leave_advance_agreements
     set status = p_decision, decided_by = auth.uid(), decided_at = now(), decision_note = v_note
   where id = v_x.id
  returning * into v_x;
  return jsonb_build_object('request_id', lr.id, 'status', v_x.status, 'advance_days', v_x.advance_days, 'decided_at', v_x.decided_at, 'replayed', false);
end;
$$;
revoke all on function public.hr_decide_leave_advance(uuid, text, text) from public, anon;
grant execute on function public.hr_decide_leave_advance(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- ROUND 2 (Q01 / Q07 / Q30 / F7 / LEAVE-12): the advance is worked out again before any deduction or automatic approval takes effect
-- ---------------------------------------------------------------------------------------------------------------------------------------
-- leave_advance_recheck is the ONE calculation. leave_ledger_integrity_guard calls it where the days are taken off (so every decision,
-- an automatic one included, meets it); hr_decide_leave_advance and confirm_leave_advance call it; the screens read it through
-- leave_request_impact and hr_leave_advance_rechecks; migration 20270126000700 asks leave_request_needs_hr_first before it processes an
-- executive's own leave at once.
--   balance   the Annual ledger as it is now: every approved booking, future ones included, is already in it. Other requests that are
--             still waiting are not bookings; each is rechecked when its own days are taken off.
--   needed    the advance this request would add: max(0, -(balance - days)) - max(0, -balance).
--   state     'not_applicable'  not Annual Leave, or the request is no longer waiting
--             'covered'         the balance on record covers the days: no advance is in effect
--             'balance_unknown' it does not, and HR's confirmation is absent or out of date: the shortfall cannot be known. Kept for HR.
--             'over_limit'      more than the limit would be outstanding
--             'hr_declined'     HR declined the advance (final)
--             'consent_needed'  the advance is now more than the employee agreed to
--             'hr_needed'       the employee agreed; HR has not agreed to that amount
--             'ready'           the employee and HR have both agreed to at least the amount needed
-- p_deduct_days: the days actually being taken off the Annual ledger (the guard passes them); NULL = the days of the request.
-- No pay is deducted and no day is turned into unpaid leave anywhere here: the only outcomes are "post the approved days" or "post nothing".
create or replace function public.leave_advance_recheck(p_request_id uuid, p_deduct_days numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r public.leave_requests%rowtype;
  x public.leave_advance_agreements%rowtype;
  v_days numeric;
  v_balance numeric;
  v_existing numeric;
  v_after numeric;
  v_needed numeric;
  v_consented numeric;
  v_conf jsonb;
  v_limit numeric := public.leave_advance_limit_days();
  v_state text;
begin
  select * into r from public.leave_requests where id = p_request_id and deleted_at is null;
  if r.id is null or r.leave_type_code <> 'annual' or r.status not in ('submitted', 'pending_approval') then
    return jsonb_build_object('state', 'not_applicable');
  end if;
  v_days := coalesce(p_deduct_days, r.total_days);
  select coalesce(sum(l.amount_days), 0) into v_balance from public.leave_ledger l where l.employee_id = r.employee_id and l.leave_type_code = 'annual';
  -- (round 2, rehire; same rule as leave_balance_position) Days of an EARLIER employment period that are still isolated (row 93) never cover a new booking.
  if to_regprocedure('public._hr_annual_isolated_days(uuid)') is not null then
    execute 'select $1 - public._hr_annual_isolated_days($2)' into v_balance using v_balance, r.employee_id;
  end if;
  v_existing := greatest(0, -v_balance);
  v_after := greatest(0, -(v_balance - v_days));
  v_needed := v_after - v_existing;
  select * into x from public.leave_advance_agreements where leave_request_id = r.id;
  v_consented := coalesce(x.advance_days, r.advance_days, 0);
  v_conf := public.leave_annual_confirmation_state(r.employee_id);

  if v_needed <= 0 then
    v_state := 'covered';
  elsif v_conf ->> 'state' <> 'confirmed' then
    v_state := 'balance_unknown';
  elsif v_after > v_limit then
    v_state := 'over_limit';
  elsif x.id is not null and x.status = 'declined' then
    v_state := 'hr_declined';
  elsif v_needed > v_consented then
    v_state := 'consent_needed';
  elsif public.hr_integrity_enabled('leave_advance_hr_agreement') and not (x.id is not null and x.status = 'agreed' and x.advance_days >= v_needed) then
    v_state := 'hr_needed';
  else
    v_state := 'ready';
  end if;

  return jsonb_build_object(
    'state', v_state,
    'request_id', r.id,
    'days', v_days,
    'balance', v_balance,
    'existing_advance', v_existing,
    'advance_needed', v_needed,
    'advance_after', v_after,
    'advance_limit', v_limit,
    'consented_days', v_consented,
    'submitted_advance_days', r.advance_days,
    'hr_status', x.status,
    'hr_agreed_days', case when x.status = 'agreed' then x.advance_days else null end,
    'confirmation_state', v_conf ->> 'state',
    'confirmation_reason', v_conf ->> 'reason',
    'confirmed_through', v_conf ->> 'confirmed_through',
    'next_actor', case v_state
        when 'balance_unknown' then 'hr'
        when 'over_limit' then 'approver'
        when 'hr_declined' then 'approver'
        when 'consent_needed' then 'employee'
        when 'hr_needed' then 'hr'
        else null end);
end;
$$;
revoke all on function public.leave_advance_recheck(uuid, numeric) from public, anon, authenticated;

-- For the routing in 20270126000700: true when a decision made now would be held (so the request must never be processed at once).
create or replace function public.leave_request_needs_hr_first(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.leave_advance_recheck(p_request_id, null) ->> 'state', 'not_applicable') not in ('not_applicable', 'covered', 'ready');
$$;
revoke all on function public.leave_request_needs_hr_first(uuid) from public, anon, authenticated;

-- The employee's explicit agreement to the advance as it is NOW, on their own waiting request. p_days is the figure they were shown: it
-- must be the figure the database works out at this moment, or nothing is saved. A larger amount than HR agreed to sends the advance back
-- to HR (the earlier consent and HR decision are kept in earlier_decisions). A repeat for an amount already agreed changes nothing.
create or replace function public.confirm_leave_advance(p_request_id uuid, p_days numeric)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  e public.employees%rowtype;
  x public.leave_advance_agreements%rowtype;
  v_chk jsonb;
  v_needed numeric;
begin
  if auth.uid() is null then
    raise exception 'Leave request not found, or it is not yours.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.leave_requests q join public.employees p on p.id = q.employee_id
                 where q.id = p_request_id and q.deleted_at is null and p.user_id = auth.uid() and p.deleted_at is null) then
    raise exception 'Leave request not found, or it is not yours.' using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id for update;
  select * into e from public.employees where id = lr.employee_id;
  if lr.status not in ('submitted', 'pending_approval') then
    raise exception 'This request is no longer waiting for a decision (%), so there is no advance to confirm.', lr.status using errcode = '23514';
  end if;
  if lr.leave_type_code <> 'annual' then
    raise exception 'Advance leave exists for Annual Leave only.' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtext('comp_day_ledger:' || lr.employee_id::text));
  perform pg_advisory_xact_lock(hashtext('leave_ledger:' || lr.employee_id::text));
  v_chk := public.leave_advance_recheck(lr.id, null);
  v_needed := (v_chk ->> 'advance_needed')::numeric;
  select * into x from public.leave_advance_agreements where leave_request_id = lr.id for update;

  if v_chk ->> 'state' = 'covered' then
    raise exception 'Your Annual Leave balance covers this request now, so no advance leave is needed. Nothing was changed.' using errcode = '23514';
  elsif v_chk ->> 'state' = 'balance_unknown' then
    raise exception 'The advance cannot be worked out yet: %. Your request is kept. HR Admin confirms your balance; nothing was changed.',
      rtrim(coalesce(v_chk ->> 'confirmation_reason', 'HR has not confirmed your Annual Leave balance'), '.') using errcode = '23514', hint = 'advance_balance_unknown';
  elsif v_chk ->> 'state' = 'over_limit' then
    raise exception 'This request now needs % day(s) of advance Annual Leave. You already have % day(s) of advance outstanding and the limit is % at any one time, so at most % more can be asked for. Cancel it and send a shorter request, or speak to HR. Nothing was changed.',
      trim_scale(v_needed), trim_scale((v_chk ->> 'existing_advance')::numeric), trim_scale((v_chk ->> 'advance_limit')::numeric),
      trim_scale(greatest(0, (v_chk ->> 'advance_limit')::numeric - (v_chk ->> 'existing_advance')::numeric))
      using errcode = '23514', hint = 'advance_over_limit';
  elsif v_chk ->> 'state' = 'hr_declined' then
    raise exception 'HR did not agree to advance leave on this request. Cancel it and send a shorter request, or speak to HR. Nothing was changed.' using errcode = '23514', hint = 'advance_hr_declined';
  end if;
  if v_needed <= (v_chk ->> 'consented_days')::numeric then
    return jsonb_build_object('request_id', lr.id, 'advance_days', (v_chk ->> 'consented_days')::numeric, 'hr_status', x.status, 'replayed', true);
  end if;
  if p_days is null or p_days <> v_needed then
    raise exception 'This request needs % day(s) of advance Annual Leave now, not %. Reload the page and confirm the figure shown. Nothing was changed.',
      trim_scale(v_needed), coalesce(trim_scale(p_days)::text, 'the figure sent') using errcode = '23514', hint = 'advance_figure_changed';
  end if;

  if x.id is null then
    insert into public.leave_advance_agreements (leave_request_id, employee_id, company_id, advance_days, consented_at)
    values (lr.id, lr.employee_id, e.company_id, v_needed, now())
    returning * into x;
  else
    update public.leave_advance_agreements
       set earlier_decisions = earlier_decisions || jsonb_build_object(
             'advance_days', x.advance_days, 'consented_at', x.consented_at, 'status', x.status, 'decided_by', x.decided_by,
             'decided_at', x.decided_at, 'decision_note', x.decision_note, 'replaced_at', now()),
           advance_days = v_needed, consented_at = now(), status = 'requested', decided_by = null, decided_at = null, decision_note = null
     where id = x.id
    returning * into x;
  end if;
  return jsonb_build_object('request_id', lr.id, 'advance_days', x.advance_days, 'hr_status', x.status, 'replayed', false);
end;
$$;
revoke all on function public.confirm_leave_advance(uuid, numeric) from public, anon;
grant execute on function public.confirm_leave_advance(uuid, numeric) to authenticated;

-- For HR on Approvals: the waiting Annual Leave requests of the HR Admin's companies that a decision would hold for a reason HR or the
-- employee must clear first (the balance is not confirmed, the employee has not agreed to the new amount, the limit would be passed).
-- "HR has not agreed yet" is already listed by hr_leave_requests_waiting_on_hr (20270126000700). Never the HR Admin's own request.
create or replace function public.hr_leave_advance_rechecks()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(t.chk || jsonb_build_object(
             'employee_id', t.employee_id, 'employee_name', t.employee_name, 'leave_type_code', 'annual',
             'start_date', t.start_date, 'end_date', t.end_date, 'total_days', t.total_days) order by t.start_date, t.id)
      from (
        select lr.id, lr.start_date, lr.end_date, lr.total_days, e.id as employee_id, btrim(e.first_name || ' ' || e.last_name) as employee_name,
               public.leave_advance_recheck(lr.id, null) as chk
          from public.leave_requests lr
          join public.employees e on e.id = lr.employee_id
         where lr.deleted_at is null and lr.leave_type_code = 'annual' and lr.status in ('submitted', 'pending_approval')
           and e.user_id is distinct from auth.uid()
           and public.has_role('hr_admin', e.company_id, e.country_code)
      ) t
     where t.chk ->> 'state' in ('balance_unknown', 'consent_needed', 'over_limit')), '[]'::jsonb);
end;
$$;
revoke all on function public.hr_leave_advance_rechecks() from public, anon;
grant execute on function public.hr_leave_advance_rechecks() to authenticated;

-- Release the hold on one credit, named by the credit (the screen lists credits, not holds). Part B's hr_release_recovery_credit_hold
-- stays the one place that checks who may do it and records it: this only finds the active hold. Not HR's own credit; a repeat is refused
-- plainly because no hold is active any more.
create or replace function public.hr_release_recovery_credit_hold_for_credit(p_credit_id uuid, p_resolution text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hold uuid;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Only HR Admin may change a Recovery credit.' using errcode = '42501';
  end if;
  perform public.recovery_credit_assert_hr(p_credit_id);
  select h.id into v_hold from public.recovery_credit_holds h where h.credit_id = p_credit_id and h.status = 'active';
  if v_hold is null then
    raise exception 'This credit is not on hold any more. Reload the page.';
  end if;
  return public.hr_release_recovery_credit_hold(v_hold, p_resolution);
end;
$$;
revoke all on function public.hr_release_recovery_credit_hold_for_credit(uuid, text) from public, anon;
grant execute on function public.hr_release_recovery_credit_hold_for_credit(uuid, text) to authenticated;

-- =====================================================================================================================
-- REMAINING CORRECTIONS (owner answers Q11 and Q12): some leave requests need a second review before they take final effect
-- =====================================================================================================================
-- Until now these cases were only LISTED for HR; the manager's approval alone was final. The owner's rules:
--   Q11  "Allow eligible probation requests through manager and HR."                          kind 'probation'              HR Admin
--   Q12  "Allow a reasoned correction up to seven calendar days back."                         no extra review (the reason is already required)
--   Q12  "HR handles older requests..."                                                        kind 'older_than_seven_days'  HR Admin
--   Q12  "...and Finance reviews closed periods."                                              kind 'closed_period'          Finance
--   Q11  "For Poland, calculate scheduled hours and allow statutory exceptions only."          kind 'pl_part_day'            HOLD (see below)
-- Built the way the advance agreement above is built (leave_advance_agreements):
--   * (leave QA) WHAT IS REQUIRED IS DECIDED AT FINAL APPROVAL, from the facts as they are then (leave_request_reviews_outstanding
--     below): a month that closes while the request waits, or a request that was waiting before this rule existed, is held and routed
--     to the right reviewer exactly like one recognised when it was sent. The rows written with the request are the record, not the rule.
--   * leave_request_reviews (new): one row per request and kind, written WITH the request by a trigger, on every path that creates one.
--     Nothing is refused at sending: an urgent, same-day, late or probation request is always accepted and kept.
--   * a guard on leave_requests: the request cannot reach FINAL approval while one of its reviews is not agreed. The manager's (or any
--     reviewer's) decision is the ordinary approval and is refused, with the reason and nothing changed, until then. So a manager alone
--     is never enough for these cases, and HR or Finance alone is never enough either: their agreement approves nothing.
--   * leave_decide_request_review: the HR Admin (or, for a closed period, the Finance person) of the employee's company, never the
--     requester, agrees or declines once. A declined review approves and rejects nothing: the reviewer rejects the request or the
--     employee cancels it (no automatic denial).
--   * several kinds on one request are independent: each needs its own agreement (probation AND older AND closed period can all apply).
-- How each kind is recognised, at the moment the request is created, from recorded facts only:
--   probation              the first day of leave is on or before probation_end_date of the person's current contract. The owner's word
--                          "eligible" has no recorded per-country rule, so no request is judged ineligible here: every such request goes
--                          to the manager AND HR, and HR's agreement is the eligibility decision.
--   older_than_seven_days  the first day of leave is MORE than seven calendar days before the person's own calendar day (their country's
--                          time zone) when it is sent. Seven days back exactly is a correction that needs no HR review; eight does.
--   closed_period          a payroll run of the person's company, for a month the leave touches, has left draft (it is submitted, with an
--                          approver, or approved). THIS DEFINITION IS A READING, NOT AN OWNER RULE: the app has no other record of a
--                          period being closed. A rejected or cancelled run does not close its month. Owner to confirm (handoff).
--   pl_part_day            the person's country is Poland and the request asks for a half-day. The app holds no scheduled hours and no
--                          list of permitted exceptions, so there are NO validated inputs: the request is accepted and kept as a review
--                          case, it CANNOT be agreed (leave_decide_request_review refuses 'agreed' for this kind) and so it is never
--                          approved and never charged half a day. HR declines it with a reason, or the employee cancels and sends
--                          whole days. Opens when a validated hours method exists (dependency, handoff).
-- A review row says the kind, the facts it was recognised from and the decision. It carries no medical or private detail. The decision
-- note is read by the employee and HR (and Finance for a closed period), NOT by the manager: the manager sees only kind and status.
-- FORWARD RECOVERY: the switch 'leave_request_second_review' in hr_integrity_switches (missing row = ON, like the advance switch):
--   insert into public.hr_integrity_switches (key, enabled, note) values ('leave_request_second_review', false, 'switched off by the owner')
--     on conflict (key) do update set enabled = false, updated_at = now();
-- With it off no new review is asked for and the manager's approval alone is final again; reviews already recorded stay.
-- Acts on signed-in sessions only, like every guard of this file. Changes no existing row. Repeatable.
create table if not exists public.leave_request_reviews (
  id                uuid primary key default gen_random_uuid(),
  leave_request_id  uuid not null references public.leave_requests(id),
  employee_id       uuid not null references public.employees(id),
  company_id        uuid not null references public.companies(id),
  kind              text not null check (kind in ('probation', 'older_than_seven_days', 'closed_period', 'pl_part_day')),
  reviewer_role     text not null check (reviewer_role in ('hr_admin', 'finance')),
  basis             jsonb not null default '{}'::jsonb,
  status            text not null default 'requested' check (status in ('requested', 'agreed', 'declined')),
  requested_at      timestamptz not null default now(),
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text check (decision_note is null or length(decision_note) <= 500),
  check ((status = 'requested') = (decided_by is null)),
  check ((kind = 'closed_period') = (reviewer_role = 'finance')),
  check (not (kind = 'pl_part_day' and status = 'agreed'))
);
-- (leave QA) One row per request and kind, EXCEPT a closed period: each Finance agreement covers the months recorded in its basis, and a
-- month that closes later needs a fresh agreement, recorded as a further row beside the earlier one (which is never changed). At most
-- one closed-period row of a request is undecided or declined at a time. (The earlier one-per-kind constraint is replaced; unpublished.)
alter table public.leave_request_reviews drop constraint if exists leave_request_reviews_leave_request_id_kind_key;
create unique index if not exists leave_request_reviews_one_per_kind on public.leave_request_reviews (leave_request_id, kind) where kind <> 'closed_period';
create unique index if not exists leave_request_reviews_one_open_closed_period on public.leave_request_reviews (leave_request_id) where kind = 'closed_period' and status <> 'agreed';
create index if not exists idx_leave_request_reviews_request on public.leave_request_reviews (leave_request_id);
create index if not exists idx_leave_request_reviews_open on public.leave_request_reviews (company_id, reviewer_role) where status = 'requested';
create index if not exists idx_leave_request_reviews_employee on public.leave_request_reviews (employee_id);
alter table public.leave_request_reviews enable row level security;
revoke all on public.leave_request_reviews from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.leave_request_reviews from authenticated;
grant select on public.leave_request_reviews to authenticated;
drop policy if exists leave_request_reviews_select on public.leave_request_reviews;
create policy leave_request_reviews_select on public.leave_request_reviews for select
  using (public.pay_session_active() and (employee_id = public.current_employee_id() or has_role('hr_admin', company_id)
         or (reviewer_role = 'finance' and has_role('finance', company_id))));
drop trigger if exists audit_leave_request_reviews on public.leave_request_reviews;
create trigger audit_leave_request_reviews after insert or update on public.leave_request_reviews for each row execute function public.write_audit_log();

-- Which reviews a request needs, from recorded facts (see the block comment). One row per kind that applies.
create or replace function public.leave_request_review_kinds(p_employee_id uuid, p_start date, p_end date, p_half_day boolean, p_at timestamptz)
returns table (kind text, reviewer_role text, basis jsonb)
language sql stable security definer
set search_path = public, pg_temp
as $$
  with e as (
    select emp.id, emp.company_id, emp.country_code, (p_at at time zone public.country_timezone(emp.country_code))::date as today
      from public.employees emp where emp.id = p_employee_id
  )
  select 'probation', 'hr_admin', jsonb_build_object('probation_end_date', c.probation_end_date)
    from e join lateral (select ec.probation_end_date from public.employment_contracts ec
                          where ec.employee_id = e.id and ec.is_current and ec.probation_end_date is not null
                          order by ec.version_no desc limit 1) c on p_start <= c.probation_end_date
  union all
  select 'older_than_seven_days', 'hr_admin', jsonb_build_object('days_back', e.today - p_start, 'sent_on', e.today)
    from e where e.today - p_start > 7
  union all
  select 'closed_period', 'finance', jsonb_build_object('months', m.months)
    from e cross join lateral (
      select jsonb_agg(to_char(make_date(r.period_year, r.period_month, 1), 'YYYY-MM') order by r.period_year, r.period_month) as months
        from public.payroll_export_runs r
       where r.company_id = e.company_id and r.status::text in ('submitted', 'pending_approval', 'approved')
         and make_date(r.period_year, r.period_month, 1) between date_trunc('month', p_start)::date and date_trunc('month', p_end)::date) m
   where m.months is not null
  union all
  select 'pl_part_day', 'hr_admin', jsonb_build_object('validated_hours', false)
    from e where e.country_code = 'PL' and coalesce(p_half_day, false);
$$;
revoke all on function public.leave_request_review_kinds(uuid, date, date, boolean, timestamptz) from public, anon, authenticated;

-- (payroll and late leave, Q12) WHICH PAYROLL MONTHS A LEAVE REQUEST REACHES, AND WHAT A FINANCE AGREEMENT COVERS.
-- A leave request needs Finance only for a month whose payroll run has LEFT DRAFT (submitted, with the executive, approved, sent). A draft
-- needs nothing here: its figures are refreshed by the re-check. Spanning two months is not a reason by itself.
--   state   with_approvers (submitted or with the executive) / approved_unsent / sent. "Sent" is not "paid": the app holds no payment record.
--   token   one value per month for EXACTLY this leave (type, dates, days, half-days) against EXACTLY this run, this person's lines on it,
--           and whether it has been sent. An agreement covers the tokens it was given and nothing else: a later month, a replaced run,
--           changed figures for the person, a run that has since been SENT (a different question: it then needs a reconciliation
--           finding) or a request whose dates changed all give a different token and are asked again. An agreement for unchanged facts
--           is kept: a run that goes from "with the approvers" to "approved" with the same figures asks nothing new.
-- NO PAY EFFECT. The app computes no pay from leave, so it cannot prove that a leave changes nothing in a month. The only proof it accepts is
-- a rule the owner has validated and recorded in leave_pay_effect_rules (country, kind of leave, dates in force, who validated it and from
-- what). The table ships EMPTY: no rule is invented here. With a rule in force for the whole leave, no month is asked of Finance; every
-- other review of the request (probation, late request, Polish half-day, advance, Recovery exception) is untouched.
create table if not exists public.leave_pay_effect_rules (
  id              uuid primary key default gen_random_uuid(),
  country_code    text not null,
  leave_type_code text not null,
  effect          text not null check (effect = 'none'),
  effective_from  date not null,
  effective_to    date,
  validated_by    text not null check (btrim(validated_by) <> ''),
  validated_on    date not null,
  source_note     text not null check (btrim(source_note) <> ''),
  withdrawn_at    timestamptz,
  created_at      timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from)
);
alter table public.leave_pay_effect_rules enable row level security;
revoke all on public.leave_pay_effect_rules from public, anon, authenticated;
create index if not exists idx_leave_pay_effect_rules_lookup on public.leave_pay_effect_rules (country_code, leave_type_code) where withdrawn_at is null;

create or replace function public.leave_request_payroll_coverage(p_request_id uuid)
returns table (month text, run_id uuid, state text, token text)
language sql stable security definer
set search_path = public, pg_temp
as $$
  with lr as (
    select r.id, r.employee_id, r.leave_type_code, r.start_date, r.end_date, r.total_days, coalesce(r.half_day_start, false) as h1, coalesce(r.half_day_end, false) as h2, e.company_id, e.country_code
      from public.leave_requests r join public.employees e on e.id = r.employee_id where r.id = p_request_id
  ), runs as (
    select lr.*, pr.id as run_id, pr.period_year, pr.period_month,
           case when pr.status::text in ('submitted', 'pending_approval') then 'with_approvers' when pr.sent_at is null then 'approved_unsent' else 'sent' end as state
      from lr join public.payroll_export_runs pr
        on pr.company_id = lr.company_id and pr.status::text in ('submitted', 'pending_approval', 'approved')
       and make_date(pr.period_year, pr.period_month, 1) between date_trunc('month', lr.start_date)::date and date_trunc('month', lr.end_date)::date
     where not exists (select 1 from public.leave_pay_effect_rules x
                        where x.country_code = lr.country_code and x.leave_type_code = lr.leave_type_code and x.effect = 'none' and x.withdrawn_at is null
                          and x.effective_from <= lr.start_date and (x.effective_to is null or x.effective_to >= lr.end_date))
  )
  select to_char(make_date(period_year, period_month, 1), 'YYYY-MM'), run_id, state,
         md5(concat_ws('|', id, leave_type_code, start_date, end_date, total_days, h1, h2, period_year, period_month, run_id, state = 'sent',
               (select coalesce(string_agg(concat_ws(':', l.component_code, l.amount, l.currency, l.is_manual), ',' order by l.component_code, l.amount, l.currency, l.is_manual), '')
                  from public.payroll_export_lines l where l.run_id = runs.run_id and l.employee_id = runs.employee_id)))
    from runs order by 1;
$$;
revoke all on function public.leave_request_payroll_coverage(uuid) from public, anon, authenticated;

-- (leave QA, Q12) WHAT A REQUEST STILL NEEDS NOW. The reviews written with the request are a record of what was known when it was sent;
-- they are not the whole rule. A month can close while the request waits for its manager, and a request can have been waiting since
-- before this rule existed (no rows at all). So the requirement is worked out HERE, from the facts as they are at the moment of asking,
-- and the guard, the work list, the waiting state and the decision all read this one function:
--   * the kinds come from leave_request_review_kinds with the moment the request was SENT (submitted_at, else created_at). The seven-day
--     test therefore never moves: a timely request that waits three weeks for its manager is still a timely request.
--   * probation, older than seven days and a Polish half-day are outstanding until their one row is agreed.
--   * a closed period is outstanding for the months of leave_request_payroll_coverage whose token no Finance agreement of this request
--     holds. Months agreed on unchanged facts stay agreed; a month whose run was sent back or cancelled is no longer asked for.
--   * a declined review stays outstanding (it holds the request until the reviewer rejects it or the employee cancels it).
-- review_id is null when no row is stored yet: the review is still listed and can still be decided (the decision writes the row). That
-- is what keeps a usable route after a refused approval, whose own writes are rolled back with it.
-- basis ->> 'key' names EXACTLY what is asked (for a closed period: the months and their tokens; for the other kinds: the request's own
-- facts). The screen sends it back with the decision, and the decision is refused when it no longer matches (leave_decide_request_review).
create or replace function public.leave_request_reviews_outstanding(p_request_id uuid)
returns table (kind text, reviewer_role text, basis jsonb, status text, review_id uuid, requested_at timestamptz)
language sql stable security definer
set search_path = public, pg_temp
as $$
  with lr as (
    select r.id, r.employee_id, r.start_date, r.end_date, coalesce(r.half_day_start, false) or coalesce(r.half_day_end, false) as half, coalesce(r.submitted_at, r.created_at) as sent_at,
           concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, coalesce(r.half_day_start, false), coalesce(r.half_day_end, false)) as facts
      from public.leave_requests r where r.id = p_request_id and public.hr_integrity_enabled('leave_request_second_review')
  ), k as (
    select x.kind, x.reviewer_role, x.basis, lr.sent_at, lr.facts from lr cross join lateral public.leave_request_review_kinds(lr.employee_id, lr.start_date, lr.end_date, lr.half, lr.sent_at) x
     where x.kind <> 'closed_period'
  ), stored as (
    select v.* from public.leave_request_reviews v where v.leave_request_id = p_request_id
  ), cov as (
    select c.* from lr cross join lateral public.leave_request_payroll_coverage(lr.id) c
  ), agreed as (
    select m.key as month, m.value as token
      from stored v cross join lateral jsonb_each_text(coalesce(v.basis -> 'coverage', '{}'::jsonb)) m
     where v.kind = 'closed_period' and v.status = 'agreed'
  ), missing as (
    select jsonb_agg(c.month order by c.month) as months, jsonb_object_agg(c.month, c.token) as coverage, jsonb_object_agg(c.month, c.state) as states,
           jsonb_object_agg(c.month, c.run_id) as runs, md5(string_agg(c.month || ':' || c.token, ',' order by c.month)) as key
      from cov c where not exists (select 1 from agreed a where a.month = c.month and a.token = c.token)
  ), covered as (
    select coalesce(jsonb_agg(c.month order by c.month), '[]'::jsonb) as months
      from cov c where exists (select 1 from agreed a where a.month = c.month and a.token = c.token)
  )
  -- the single-row kinds that apply now and are not agreed
  select k.kind, k.reviewer_role, coalesce(v.basis, k.basis) || jsonb_build_object('key', md5(k.kind || '|' || k.facts)), coalesce(v.status, 'requested'), v.id, coalesce(v.requested_at, k.sent_at)
    from k left join stored v on v.kind = k.kind
   where coalesce(v.status, 'requested') <> 'agreed'
  union all
  -- months that have left draft and that no agreement covers on today's facts
  select 'closed_period', 'finance',
         jsonb_build_object('months', mi.months, 'coverage', mi.coverage, 'states', mi.states, 'runs', mi.runs, 'key', mi.key)
           || case when jsonb_array_length(co.months) > 0 then jsonb_build_object('agreed_months', co.months) else '{}'::jsonb end,
         coalesce(v.status, 'requested'), v.id, coalesce(v.requested_at, (select sent_at from lr))
    from missing mi cross join covered co left join stored v on v.kind = 'closed_period' and v.status <> 'agreed'
   where mi.months is not null
  union all
  -- a declined review holds the request even where the fact behind it no longer applies (the decision was made and is not undone)
  select v.kind, v.reviewer_role, v.basis, v.status, v.id, v.requested_at
    from stored v
   where v.status = 'declined' and exists (select 1 from lr)
     and not (v.kind <> 'closed_period' and exists (select 1 from k where k.kind = v.kind))
     and not (v.kind = 'closed_period' and exists (select 1 from missing mi where mi.months is not null));
$$;
revoke all on function public.leave_request_reviews_outstanding(uuid) from public, anon, authenticated;

create or replace function public.leave_request_review_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
  v_open record;
begin
  if tg_op = 'INSERT' then
    -- AFTER INSERT: the reviews are asked for with the request itself. A request written with no signed-in person (owner SQL, fixtures)
    -- is not second-guessed, as everywhere in this file.
    if auth.uid() is null or not public.hr_integrity_enabled('leave_request_second_review') then return new; end if;
    select e.company_id into v_company from public.employees e where e.id = new.employee_id;
    insert into public.leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis)
    select new.id, new.employee_id, v_company, k.kind, k.reviewer_role, k.basis
      from public.leave_request_review_kinds(new.employee_id, new.start_date, new.end_date, new.half_day_start or new.half_day_end, now()) k
    on conflict do nothing;
    return new;
  end if;

  -- BEFORE UPDATE: final approval only. (leave QA) What is required is worked out NOW (leave_request_reviews_outstanding), not read
  -- from the rows written when the request was sent.
  if auth.uid() is null or not public.hr_integrity_enabled('leave_request_second_review') then return new; end if;
  if not (new.status = 'approved' and old.status is distinct from 'approved') then return new; end if;
  -- ORDER with a payroll submission: take the lock of every payroll period the leave touches, in calendar order, before reading the
  -- runs. A run leaving draft takes the same lock (leave_review_period_order below, and the key payroll creation already uses), so
  -- one of the two always finishes first: either this approval commits before the month closes, or it waits and then sees it closed.
  select e.company_id into v_company from public.employees e where e.id = new.employee_id;
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || v_company::text || ':' || extract(year from m.d)::int::text || ':' || extract(month from m.d)::int::text, 0))
     from generate_series(date_trunc('month', new.start_date), date_trunc('month', new.end_date), interval '1 month') with ordinality as m(d, n)
    where m.n <= 24;
  select o.kind, o.status, o.reviewer_role into v_open from public.leave_request_reviews_outstanding(new.id) o
   order by (o.status = 'declined') desc, o.kind limit 1;
  if not found then return new; end if;
  if v_open.status = 'declined' then
    raise exception '% did not agree to this request (%), so it cannot be approved. Reject it, or ask the employee to cancel it. Nothing was saved.',
      case when v_open.reviewer_role = 'finance' then 'Finance' else 'HR' end, public.leave_request_review_label(v_open.kind)
      using errcode = 'P0001', hint = 'second_review_declined';
  end if;
  if v_open.kind = 'pl_part_day' then
    raise exception 'This is a half-day request in Poland. Leave in Poland is counted by scheduled hours, and the app has no validated hours for this person, so a half-day cannot be approved or charged. The request is kept for HR. Nothing was saved.'
      using errcode = 'P0001', hint = 'second_review_on_hold';
  end if;
  raise exception 'This request also needs % (%). It cannot be approved until then. The request is kept and nothing was saved.',
    case when v_open.reviewer_role = 'finance' then 'a Finance review' else 'an HR Admin''s agreement' end, public.leave_request_review_label(v_open.kind)
    using errcode = 'P0001', hint = 'second_review_pending';
end;
$$;
revoke all on function public.leave_request_review_guard() from public, anon, authenticated;

-- The words staff read for a kind. One place, so the guard, the decision and the screens say the same thing.
create or replace function public.leave_request_review_label(p_kind text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select case p_kind
    when 'probation' then 'the leave starts inside the probation period'
    when 'older_than_seven_days' then 'the leave started more than seven days before it was requested'
    when 'closed_period' then 'the leave falls in a month whose payroll has already been submitted'
    when 'pl_part_day' then 'a half-day in Poland, where leave is counted by scheduled hours'
    else p_kind end;
$$;
revoke all on function public.leave_request_review_label(text) from public, anon, authenticated;

drop trigger if exists leave_requests_second_review_after on public.leave_requests;
create trigger leave_requests_second_review_after after insert on public.leave_requests for each row execute function public.leave_request_review_guard();
drop trigger if exists leave_requests_second_review_before on public.leave_requests;
create trigger leave_requests_second_review_before before update on public.leave_requests for each row execute function public.leave_request_review_guard();

-- (leave QA) ORDER between a payroll run leaving draft and a leave approval for the same company and month. This trigger only takes
-- the period lock (the key payroll creation already uses in 20270126000800); it reads nothing, changes nothing and refuses nothing.
create or replace function public.leave_review_period_order()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status is distinct from old.status and new.status::text in ('submitted', 'pending_approval', 'approved') then
    perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || new.company_id::text || ':' || new.period_year::text || ':' || new.period_month::text, 0));
  end if;
  return new;
end;
$$;
revoke all on function public.leave_review_period_order() from public, anon, authenticated;
drop trigger if exists leave_review_period_order on public.payroll_export_runs;
create trigger leave_review_period_order before update of status on public.payroll_export_runs for each row execute function public.leave_review_period_order();

-- (payroll and late leave, Q12) A PAY DIFFERENCE CARRIED TO THE NEXT PAYROLL. When leave is agreed for a month whose payroll was already
-- SENT, the month's history stays locked. Finance says what it found: no difference, something to reconcile outside the app (payment not
-- confirmed: nothing is assumed either way and nothing is resent), or a difference with an amount Finance itself states, only once it has
-- confirmed with the payer that the month was paid. Such a difference is ONE row here, for the original period, and the payroll generator
-- (20270126000800) puts it once, itemised, on the next eligible run of the company, where HR, Finance and the executive see it again.
-- Nothing is calculated: no rate, divisor or limit exists here. A recovery from pay needs the words of who authorised it.
create table if not exists public.leave_payroll_adjustments (
  id                    uuid primary key default gen_random_uuid(),
  leave_request_id      uuid not null references public.leave_requests(id) on delete restrict,
  review_id             uuid not null references public.leave_request_reviews(id) on delete restrict,
  employee_id           uuid not null references public.employees(id) on delete restrict,
  company_id            uuid not null references public.companies(id) on delete restrict,
  original_period_year  integer not null,
  original_period_month integer not null check (original_period_month between 1 and 12),
  original_run_id       uuid not null references public.payroll_export_runs(id) on delete restrict,
  direction             text not null check (direction in ('pay_employee', 'recover')),
  amount                numeric(14,2) not null check (amount > 0),
  currency              text not null check (currency ~ '^[A-Z]{3}$'),
  reason                text not null check (length(btrim(reason)) >= 3),
  authorisation         text check (direction <> 'recover' or length(btrim(coalesce(authorisation, ''))) >= 3),
  recorded_by           uuid not null,
  recorded_at           timestamptz not null default now(),
  status                text not null default 'open' check (status in ('open', 'withdrawn')),
  withdrawn_by          uuid,
  withdrawn_at          timestamptz,
  withdrawn_reason      text
);
create unique index if not exists leave_payroll_adjustments_once on public.leave_payroll_adjustments (leave_request_id, original_period_year, original_period_month) where status = 'open';
create index if not exists idx_leave_payroll_adjustments_company on public.leave_payroll_adjustments (company_id, original_period_year, original_period_month) where status = 'open';
create index if not exists idx_leave_payroll_adjustments_employee on public.leave_payroll_adjustments (employee_id);
alter table public.leave_payroll_adjustments enable row level security;
revoke all on public.leave_payroll_adjustments from public, anon, authenticated;
grant select on public.leave_payroll_adjustments to authenticated;
drop policy if exists leave_payroll_adjustments_select on public.leave_payroll_adjustments;
create policy leave_payroll_adjustments_select on public.leave_payroll_adjustments for select
  using (public.pay_session_active() and (has_role('finance', company_id) or has_role('hr_admin', company_id) or has_role('ceo', company_id) or has_role('cto', company_id)));
drop trigger if exists audit_leave_payroll_adjustments on public.leave_payroll_adjustments;
create trigger audit_leave_payroll_adjustments after insert or update on public.leave_payroll_adjustments for each row execute function public.write_audit_log();

-- (late leave payroll corrections, 24 December 2026) WHAT FINANCE FOUND FOR EACH MONTH, KEPT APART FROM THE REVIEW THE EMPLOYEE CAN READ.
-- One row per Finance agreement and payroll month. The review row (leave_request_reviews, readable by the employee) says only that
-- Finance agreed and for which months; every figure, reason and authorisation is HERE, readable by Finance and the executives only.
--   For a month whose run has NOT been sent (with the approvers, or approved and unsent) Finance says one of:
--     unchanged    the figures on that run stand for this leave: nothing is held;
--     difference   the figures are known to be wrong for this leave (reason);
--     unresolved   Finance cannot yet tell (reason).
--   The last two HOLD that month's run (20270126000800 reads leave_pay_findings_holding): it is not forwarded, approved, exported or
--   marked as sent until Finance settles the finding. A run still with the approvers is returned and prepared again (the existing
--   return path), and Finance then says the replacement reflects the leave. An APPROVED run is never reopened: Finance either finds
--   that the figures stand after all, or releases it AS APPROVED with a reason, and the difference stays open here to be reconciled
--   once payment is known. Nothing is assumed about payment.
--   For a month already SENT Finance says: no_difference, to_reconcile (payment not confirmed: stays open, nothing assumed, nothing
--   resent), or underpaid / recover with its own figure once it has confirmed the payment with whoever pays.
-- A FIGURE IS CARRIED TO THE NEXT PAYROLL ONLY WITH HR'S OWN CLASSIFICATION OF THE LEAVE. A manager's approval is not one, and "no HR
-- review is outstanding" is not one either (an on-time request outside probation never had an HR review). The evidence is either an HR
-- Admin's recorded agreement to THIS request on its present facts (reused, no extra step) or an HR Admin's confirmation given here. Until
-- then Finance's figure is kept as a proposal on the finding, nothing is carried, and HR finds it in its own list.
create table if not exists public.leave_pay_findings (
  id                uuid primary key default gen_random_uuid(),
  leave_request_id  uuid not null references public.leave_requests(id) on delete restrict,
  review_id         uuid not null references public.leave_request_reviews(id) on delete restrict,
  employee_id       uuid not null references public.employees(id) on delete restrict,
  company_id        uuid not null references public.companies(id) on delete restrict,
  period_year       integer not null,
  period_month      integer not null check (period_month between 1 and 12),
  run_id            uuid not null references public.payroll_export_runs(id) on delete restrict,
  run_state         text not null check (run_state in ('with_approvers', 'approved_unsent', 'sent')),
  stated            jsonb not null,                       -- exactly what Finance stated with the decision (normalised); never changed
  finding           text not null check (finding in ('unchanged', 'difference', 'unresolved', 'no_difference', 'to_reconcile', 'underpaid', 'recover')),
  payment_confirmed boolean not null default false,
  amount            numeric(14,2) check (amount is null or amount > 0),
  currency          text check (currency is null or currency ~ '^[A-Z]{3}$'),
  reason            text,
  authorisation     text,
  status            text not null default 'open' check (status in ('open', 'settled')),
  hr_review_id      uuid references public.leave_request_reviews(id) on delete restrict,   -- HR's existing agreement to this request, reused
  hr_decision       text check (hr_decision in ('confirmed', 'disputed')),
  hr_decided_by     uuid,
  hr_decided_at     timestamptz,
  hr_note           text check (hr_note is null or length(hr_note) <= 500),
  hr_facts_key      text,                                 -- the request's facts HR confirmed; a changed request needs HR again
  released_by       uuid,
  released_at       timestamptz,
  release_reason    text,
  resolution        jsonb,
  resolved_by       uuid,
  resolved_at       timestamptz,
  adjustment_id     uuid references public.leave_payroll_adjustments(id) on delete restrict,
  recorded_by       uuid not null,
  recorded_at       timestamptz not null default now(),
  history           jsonb not null default '[]'::jsonb,
  finance_actors    uuid[] not null default '{}',         -- every person who proposed or verified a FIGURE on this finding as Finance
  unique (review_id, period_year, period_month)
);
-- HR AND FINANCE INDEPENDENCE ON ONE CORRECTION. A person may hold both roles; on any one correction the person who classifies the leave
-- as HR and the people who propose or verify its figure as Finance are different people, whichever of them acts first. finance_actors
-- is the list the HR side is checked against. (Added to a table an earlier unpublished form of this row may have created; filled once
-- from what that form recorded.)
alter table public.leave_pay_findings add column if not exists finance_actors uuid[] not null default '{}';
update public.leave_pay_findings f
   set finance_actors = coalesce((select array_agg(distinct x.u) from (
           select f.recorded_by as u where f.stated ->> 'finding' in ('underpaid', 'recover')
           union all select (h ->> 'by')::uuid from jsonb_array_elements(f.history) h
                      where h ->> 'event' = 'figure proposed, waiting for HR classification'
                         or (h ->> 'event' = 'settled' and h -> 'resolution' ->> 'finding' in ('underpaid', 'recover'))) x where x.u is not null), '{}')
 where f.finance_actors = '{}'
   and (f.stated ->> 'finding' in ('underpaid', 'recover') or exists (select 1 from jsonb_array_elements(f.history) h where h ->> 'event' in ('figure proposed, waiting for HR classification', 'settled')));
create index if not exists idx_leave_pay_findings_open on public.leave_pay_findings (company_id, period_year, period_month) where status = 'open';
create index if not exists idx_leave_pay_findings_request on public.leave_pay_findings (leave_request_id);
alter table public.leave_pay_findings enable row level security;
revoke all on public.leave_pay_findings from public, anon, authenticated;
grant select on public.leave_pay_findings to authenticated;
drop policy if exists leave_pay_findings_select on public.leave_pay_findings;
create policy leave_pay_findings_select on public.leave_pay_findings for select
  using (public.pay_session_active() and (has_role('finance', company_id) or has_role('ceo', company_id) or has_role('cto', company_id)));
drop trigger if exists audit_leave_pay_findings on public.leave_pay_findings;
create trigger audit_leave_pay_findings after insert or update on public.leave_pay_findings for each row execute function public.write_audit_log();
alter table public.leave_payroll_adjustments add column if not exists finding_id uuid references public.leave_pay_findings(id) on delete restrict;
alter table public.leave_payroll_adjustments add column if not exists hr_evidence text;

-- One statement in one shape, so that a repeat is compared with what was stored and not with how it was typed. Returns null for
-- anything that is not an object with a finding. Nothing is checked for sense here.
create or replace function public.leave_pay_finding_normalise(p jsonb)
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_amount numeric;
begin
  if p is null or jsonb_typeof(p) <> 'object' or nullif(btrim(coalesce(p ->> 'finding', '')), '') is null then return null; end if;
  begin
    v_amount := round((p ->> 'amount')::numeric, 2);
    if v_amount = 'NaN'::numeric then v_amount := null; end if;
  exception when others then
    v_amount := null;
  end;
  return jsonb_strip_nulls(jsonb_build_object(
    'finding', btrim(p ->> 'finding'),
    'payment_confirmed', case when coalesce(p ->> 'payment_confirmed', '') = 'true' then true end,
    'amount', case when v_amount is not null then to_char(v_amount, 'FM999999999990.00') end,
    'currency', nullif(upper(btrim(coalesce(p ->> 'currency', ''))), ''),
    'reason', nullif(btrim(coalesce(p ->> 'reason', '')), ''),
    'authorisation', nullif(btrim(coalesce(p ->> 'authorisation', '')), '')));
end;
$$;
revoke all on function public.leave_pay_finding_normalise(jsonb) from public, anon, authenticated;

-- HR's own recorded agreement to THIS request on its present facts: the review an HR Admin (never the employee) agreed, whose key is
-- the key of the request as it is now. Null when there is none. A manager's approval is never one.
create or replace function public.leave_request_hr_evidence(p_request_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select v.id
    from public.leave_requests r
    join public.employees e on e.id = r.employee_id
    join public.leave_request_reviews v on v.leave_request_id = r.id
   where r.id = p_request_id and v.reviewer_role = 'hr_admin' and v.status = 'agreed' and v.decided_by is not null
     and v.decided_by is distinct from e.user_id
     and v.basis ->> 'key' = md5(v.kind || '|' || concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, coalesce(r.half_day_start, false), coalesce(r.half_day_end, false)))
   order by v.decided_at desc limit 1;
$$;
revoke all on function public.leave_request_hr_evidence(uuid) from public, anon, authenticated;

-- The same evidence, given by somebody who is NOT one of the people named: the Finance people of the correction. An HR agreement is
-- never the evidence for a figure its own author proposes or verifies as Finance. Null when there is none from anybody else.
create or replace function public.leave_request_hr_evidence_from_other(p_request_id uuid, p_not uuid[])
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select v.id
    from public.leave_requests r
    join public.employees e on e.id = r.employee_id
    join public.leave_request_reviews v on v.leave_request_id = r.id
   where r.id = p_request_id and v.reviewer_role = 'hr_admin' and v.status = 'agreed' and v.decided_by is not null
     and v.decided_by is distinct from e.user_id
     and not (v.decided_by = any (coalesce(p_not, '{}'::uuid[])))
     and v.basis ->> 'key' = md5(v.kind || '|' || concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, coalesce(r.half_day_start, false), coalesce(r.half_day_end, false)))
   order by v.decided_at desc limit 1;
$$;
revoke all on function public.leave_request_hr_evidence_from_other(uuid, uuid[]) from public, anon, authenticated;

-- How many findings HOLD this company's payroll month: a known or unresolved difference on a run that was not sent, not settled and not
-- released. A request that was rejected or cancelled holds nothing. Read by the payroll run (20270126000800). Reads only.
create or replace function public.leave_pay_findings_holding(p_company_id uuid, p_year integer, p_month integer)
returns integer language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int
    from public.leave_pay_findings f join public.leave_requests lr on lr.id = f.leave_request_id
   where f.company_id = p_company_id and f.period_year = p_year and f.period_month = p_month and f.status = 'open'
     and f.finding in ('difference', 'unresolved') and f.released_at is null
     and lr.deleted_at is null and lr.status::text not in ('rejected', 'cancelled');
$$;
revoke all on function public.leave_pay_findings_holding(uuid, integer, integer) from public, anon, authenticated;

-- How many WAITING leave requests still need Finance for this company and payroll month. Read by the payroll run (20270126000800): Finance
-- does not forward, and nobody marks as sent, a month it still has an open leave question on. Reads only.
create or replace function public.leave_payroll_open_finance_reviews(p_company_id uuid, p_year integer, p_month integer)
returns integer language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int
    from public.leave_requests lr join public.employees e on e.id = lr.employee_id
   where e.company_id = p_company_id and lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
     and lr.start_date <= (make_date(p_year, p_month, 1) + interval '1 month - 1 day')::date and lr.end_date >= make_date(p_year, p_month, 1)
     and exists (select 1 from public.leave_request_reviews_outstanding(lr.id) o
                  where o.kind = 'closed_period' and o.status = 'requested' and o.basis -> 'months' ? to_char(make_date(p_year, p_month, 1), 'YYYY-MM'));
$$;
revoke all on function public.leave_payroll_open_finance_reviews(uuid, integer, integer) from public, anon, authenticated;

-- The decision. HR Admin of the employee's company (Finance for a closed period), never the requester.
-- (payroll and late leave, Q12) BOUND TO WHAT WAS SHOWN. The earlier form took only the request, the kind and the answer, and decided
-- whatever was outstanding at the moment of the click: a March agreement pressed late also cleared April. The decision now carries
-- p_basis_key, the key of the facts on the reviewer's screen (leave_request_reviews_outstanding, basis ->> 'key'), and is compared here,
-- under the payroll period locks the leave approval and a payroll run take, with what is outstanding NOW:
--   * the same key        the decision is recorded for exactly those months and tokens;
--   * a key already decided by this person with this answer   the original result is returned (a retry); it never reaches later coverage;
--   * anything else (no key, an old key, changed months, a changed request)   nothing is recorded, and the message says to look again.
-- A refusal writes nothing, so the review stays in the queue exactly as it was.
-- p_reconciliation is read only for months whose payroll was already SENT (see leave_payroll_adjustments); every figure in it is the
-- reviewer's own statement and is checked for form, never trusted for eligibility.
drop function if exists public.leave_decide_request_review(uuid, text, text, text);
create or replace function public.leave_decide_request_review(p_request_id uuid, p_kind text, p_decision text, p_note text, p_basis_key text, p_reconciliation jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  lr public.leave_requests%rowtype;
  e public.employees%rowtype;
  v_r public.leave_request_reviews%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_refusal constant text := 'This review could not be found, or it is not yours to decide.';
  v_o record;
  v_same public.leave_request_reviews%rowtype;
  v_finance boolean := p_kind = 'closed_period';
  v_month text;
  v_rec jsonb;
  v_finding text;
  v_amount numeric;
  v_currency text;
  v_run uuid;
  v_basis jsonb;
  v_months text[] := '{}';
  v_state text;
  v_hr uuid;
  v_fid uuid;
  v_adj uuid;
  v_carry boolean;
  v_needs_hr boolean := false;
  v_holds text[] := '{}';
  v_carried integer := 0;
  v_stored jsonb;
  v_given jsonb;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  select * into lr from public.leave_requests where id = p_request_id and deleted_at is null for update;
  if lr.id is null then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  select * into e from public.employees where id = lr.employee_id;
  if p_kind is null or not (case when v_finance then has_role('finance', e.company_id) else has_role('hr_admin', e.company_id, e.country_code) end) then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  -- ORDER: the same payroll period locks, in calendar order, that the leave approval and a payroll run leaving draft take. The facts are
  -- read after them, so a payroll submission and this decision never both act on the other's old state.
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || e.company_id::text || ':' || extract(year from m.d)::int::text || ':' || extract(month from m.d)::int::text, 0))
     from generate_series(date_trunc('month', lr.start_date), date_trunc('month', lr.end_date), interval '1 month') with ordinality as m(d, n)
    where m.n <= 24;
  select * into v_o from public.leave_request_reviews_outstanding(lr.id) o where o.kind = p_kind limit 1;
  if v_o.review_id is not null then
    select * into v_r from public.leave_request_reviews where id = v_o.review_id for update;
  end if;
  -- a decision already recorded for exactly the key that was sent (a retry, or another reviewer got there first)
  if p_basis_key is not null then
    select * into v_same from public.leave_request_reviews
     where leave_request_id = lr.id and kind = p_kind and status <> 'requested' and basis ->> 'key' = p_basis_key order by decided_at desc limit 1;
  end if;
  if v_o.kind is null and v_same.id is null
     and not exists (select 1 from public.leave_request_reviews x where x.leave_request_id = lr.id and x.kind = p_kind) then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
  if e.user_id = auth.uid() then
    raise exception 'You cannot decide a review of your own leave request. Ask another % of your company.', case when v_finance then 'Finance person' else 'HR Admin' end using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('agreed', 'declined') then
    raise exception 'Choose Agree or Decline.';
  end if;
  if v_same.id is not null then
    if v_same.status = p_decision and v_same.decided_by = auth.uid() then
      -- A repeat is the SAME statement. A different finding or figure for the key already decided is not a repeat: the first decision
      -- stands, nothing is changed, and the answer says so (a changed figure is settled on the finding, never by deciding again).
      select jsonb_object_agg(to_char(make_date(f.period_year, f.period_month, 1), 'YYYY-MM'), f.stated) into v_stored from public.leave_pay_findings f where f.review_id = v_same.id;
      if v_stored is not null then
        select jsonb_object_agg(x.key, public.leave_pay_finding_normalise(x.value)) into v_given
          from jsonb_each(case when jsonb_typeof(p_reconciliation) = 'object' then p_reconciliation else '{}'::jsonb end) x;
        if v_given is distinct from v_stored then
          raise exception 'This review was already decided, with different payroll details from the ones sent now. Your first decision stands and nothing was changed. Refresh to see it; a changed figure is settled under "Leave pay differences".'
            using errcode = 'P0001', hint = 'review_already_decided';
        end if;
      end if;
      return jsonb_build_object('request_id', lr.id, 'kind', v_same.kind, 'status', v_same.status, 'decided_at', v_same.decided_at, 'months', v_same.basis -> 'months', 'replayed', true);
    end if;
    raise exception 'This review has already been decided (%). A decision cannot be changed. Refresh to see what is still waiting.', v_same.status using errcode = 'P0001', hint = 'review_already_decided';
  end if;
  if lr.status not in ('submitted', 'pending_approval') then
    raise exception 'This request is no longer waiting for a decision (%).', lr.status;
  end if;
  -- THE BINDING. What is outstanding now must be exactly what the reviewer was shown.
  if v_o.kind is null or v_o.status <> 'requested' or p_basis_key is null or p_basis_key is distinct from (v_o.basis ->> 'key') then
    raise exception '%', case when v_finance then 'Payroll changed. Review the updated months before deciding. Nothing was saved.'
                              else 'This request changed after you opened it. Review it again before deciding. Nothing was saved.' end
      using errcode = 'P0001', hint = 'review_basis_changed';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Give a reason for declining. Then tell the employee the reason yourself, in private.';
  end if;
  if length(coalesce(v_note, '')) > 500 then
    raise exception 'The note must be 500 characters or fewer.';
  end if;
  if p_kind = 'pl_part_day' and p_decision = 'agreed' then
    raise exception 'A half-day in Poland cannot be agreed yet: leave there is counted by scheduled hours and the app has no validated hours for this person. The request is kept. Decline it with a reason so the employee can send whole days, or leave it waiting. Nothing was saved.'
      using errcode = '23514', hint = 'second_review_on_hold';
  end if;

  v_basis := v_o.basis;
  -- EVERY month this agreement covers: Finance states what it found. A month that was not sent takes "unchanged", "difference" or
  -- "unresolved"; a month already sent takes the reconciliation finding. Checked for form here; nothing is worked out for the reviewer,
  -- and nothing sent by the browser decides eligibility.
  if v_finance and p_decision = 'agreed' then
    select coalesce(array_agg(m.value order by m.value), '{}') into v_months from jsonb_array_elements_text(coalesce(v_o.basis -> 'months', '[]'::jsonb)) m;
    if p_reconciliation is not null and (jsonb_typeof(p_reconciliation) <> 'object'
         or exists (select 1 from jsonb_object_keys(p_reconciliation) k where not (k = any (v_months)))) then
      raise exception 'The payroll details sent with this decision do not match the months shown. Refresh and decide again. Nothing was saved.' using errcode = 'P0001', hint = 'review_basis_changed';
    end if;
    foreach v_month in array v_months loop
      v_state := v_o.basis -> 'states' ->> v_month;
      v_rec := public.leave_pay_finding_normalise(p_reconciliation -> v_month);
      v_finding := v_rec ->> 'finding';
      if v_state is distinct from 'sent' then
        if v_finding is null or v_finding not in ('unchanged', 'difference', 'unresolved') then
          raise exception 'Payroll for % has not been sent. Say what this leave means for that run: its figures are unchanged, there is a known difference, or you cannot tell yet. Nothing was saved.', v_month using errcode = '22023';
        end if;
        if v_finding <> 'unchanged' and length(coalesce(v_rec ->> 'reason', '')) < 3 then
          raise exception 'Say what differs, or what you still have to find out, for %. Nothing was saved.', v_month using errcode = '22023';
        end if;
        continue;
      end if;
      if v_finding is null or v_finding not in ('no_difference', 'to_reconcile', 'underpaid', 'recover') then
        raise exception 'Payroll for % was already sent. Say what you found for that month: no pay difference, to reconcile outside the app, underpaid, or to recover. Nothing was saved.', v_month using errcode = '22023';
      end if;
      if v_finding = 'to_reconcile' and length(coalesce(v_rec ->> 'reason', '')) < 3 then
        raise exception 'Say what has to be reconciled for %. Nothing was saved.', v_month using errcode = '22023';
      end if;
      if v_finding in ('underpaid', 'recover') then
        if coalesce(v_rec ->> 'payment_confirmed', '') <> 'true' then
          raise exception 'A pay difference for % can be carried to the next payroll only after you have confirmed with whoever pays that the month was paid. Until then choose "to reconcile outside the app". Nothing was saved.', v_month using errcode = '22023';
        end if;
        v_amount := (v_rec ->> 'amount')::numeric;
        v_currency := coalesce(v_rec ->> 'currency', '');
        if v_amount is null or v_amount <= 0 or v_currency !~ '^[A-Z]{3}$' or length(coalesce(v_rec ->> 'reason', '')) < 3 then
          raise exception 'Give the amount as a positive number, its currency and the reason for the pay difference for %. Nothing was saved.', v_month using errcode = '22023';
        end if;
        v_run := (v_o.basis -> 'runs' ->> v_month)::uuid;
        if exists (select 1 from public.payroll_export_lines l where l.run_id = v_run and l.employee_id = lr.employee_id and l.component_code = 'basic_salary' and l.currency <> v_currency) then
          raise exception 'The currency for % must be the currency this person was paid in on that payroll run. Nothing was saved.', v_month using errcode = '22023';
        end if;
        if v_finding = 'recover' and length(coalesce(v_rec ->> 'authorisation', '')) < 3 then
          raise exception 'A recovery from pay for % needs who authorised it. Nothing was saved.', v_month using errcode = '22023';
        end if;
        -- Two people. The only HR agreement to this leave is this person's own: they cannot also state its pay figure as Finance.
        -- Nothing is saved, so the review stays in the list of every other Finance person of the company.
        if public.leave_request_hr_evidence(lr.id) is not null and public.leave_request_hr_evidence_from_other(lr.id, array[auth.uid()]) is null then
          raise exception 'You agreed to this leave as HR, so you cannot also state its pay figure as Finance. Another Finance person of your company decides this review: it stays in their list. Nothing was saved.'
            using errcode = '42501', hint = 'same_person_hr_and_finance';
        end if;
      end if;
    end loop;
  end if;

  -- The decision covers exactly the key that was shown. A stored row is decided in place; where none was stored the decision writes it.
  -- An earlier agreement is never touched. The review row carries no figure, reason or authorisation: the employee can read it.
  if v_r.id is not null then
    update public.leave_request_reviews
       set status = p_decision, decided_by = auth.uid(), decided_at = now(), decision_note = v_note, basis = v_basis
     where id = v_r.id
    returning * into v_r;
  else
    insert into public.leave_request_reviews (leave_request_id, employee_id, company_id, kind, reviewer_role, basis, status, requested_at, decided_by, decided_at, decision_note)
    values (lr.id, lr.employee_id, e.company_id, p_kind, v_o.reviewer_role, v_basis, p_decision, coalesce(v_o.requested_at, now()), auth.uid(), now(), v_note)
    returning * into v_r;
  end if;
  if v_finance and p_decision = 'agreed' then
    -- HR's own classification of this leave, if HR has already given one for the request as it is (reused; no extra step) -- given by
    -- somebody else: the Finance reviewer's own HR agreement is never the evidence for a figure they state here.
    v_hr := public.leave_request_hr_evidence_from_other(lr.id, array[auth.uid()]);
    foreach v_month in array v_months loop
      v_rec := public.leave_pay_finding_normalise(p_reconciliation -> v_month);
      v_finding := v_rec ->> 'finding';
      v_carry := v_finding in ('underpaid', 'recover') and v_hr is not null;
      -- An earlier hold of the SAME leave and month (its run was returned and the month prepared again, so Finance was asked again) is
      -- answered by this statement: it is closed with its history, so that one question never holds a month twice.
      update public.leave_pay_findings f
         set status = 'settled', resolution = jsonb_build_object('finding', 'superseded', 'reason', 'Finance reviewed this month again for the same leave'),
             resolved_by = auth.uid(), resolved_at = now(),
             history = f.history || jsonb_build_object('event', 'superseded by a later review of the same month', 'by', auth.uid(), 'at', now(), 'review_id', v_r.id, 'earlier_finding', f.finding)
       where f.leave_request_id = lr.id and f.period_year = split_part(v_month, '-', 1)::int and f.period_month = split_part(v_month, '-', 2)::int
         and f.status = 'open' and f.finding in ('difference', 'unresolved') and f.review_id <> v_r.id;
      insert into public.leave_pay_findings (leave_request_id, review_id, employee_id, company_id, period_year, period_month, run_id, run_state, stated, finding,
                                             payment_confirmed, amount, currency, reason, authorisation, status, hr_review_id, recorded_by, resolution, resolved_by, resolved_at, finance_actors)
      values (lr.id, v_r.id, lr.employee_id, e.company_id, split_part(v_month, '-', 1)::int, split_part(v_month, '-', 2)::int, (v_o.basis -> 'runs' ->> v_month)::uuid,
              v_o.basis -> 'states' ->> v_month, v_rec, v_finding, coalesce(v_rec ->> 'payment_confirmed', '') = 'true', (v_rec ->> 'amount')::numeric, v_rec ->> 'currency',
              v_rec ->> 'reason', v_rec ->> 'authorisation', case when v_finding in ('unchanged', 'no_difference') or v_carry then 'settled' else 'open' end,
              case when v_carry then v_hr end, auth.uid(),
              case when v_finding in ('unchanged', 'no_difference') or v_carry then v_rec end,
              case when v_finding in ('unchanged', 'no_difference') or v_carry then auth.uid() end,
              case when v_finding in ('unchanged', 'no_difference') or v_carry then now() end,
              case when v_finding in ('underpaid', 'recover') then array[auth.uid()] else '{}'::uuid[] end)
      returning id into v_fid;
      if v_carry then
        insert into public.leave_payroll_adjustments (leave_request_id, review_id, employee_id, company_id, original_period_year, original_period_month, original_run_id,
                                                      direction, amount, currency, reason, authorisation, recorded_by, finding_id, hr_evidence)
        values (lr.id, v_r.id, lr.employee_id, e.company_id, split_part(v_month, '-', 1)::int, split_part(v_month, '-', 2)::int, (v_o.basis -> 'runs' ->> v_month)::uuid,
                case when v_finding = 'recover' then 'recover' else 'pay_employee' end, (v_rec ->> 'amount')::numeric, v_rec ->> 'currency',
                v_rec ->> 'reason', v_rec ->> 'authorisation', auth.uid(), v_fid, 'HR agreement to the request (review ' || v_hr || ')')
        returning id into v_adj;
        update public.leave_pay_findings set adjustment_id = v_adj where id = v_fid;
        v_carried := v_carried + 1;
      elsif v_finding in ('underpaid', 'recover') then
        v_needs_hr := true;   -- kept as Finance's proposal; nothing is carried until HR has classified the leave
      elsif v_finding in ('difference', 'unresolved') then
        v_holds := v_holds || v_month;
      end if;
    end loop;
  end if;
  return jsonb_build_object('request_id', lr.id, 'kind', v_r.kind, 'status', v_r.status, 'decided_at', v_r.decided_at, 'months', v_r.basis -> 'months', 'replayed', false,
                            'carried', v_carried, 'needs_hr_classification', v_needs_hr, 'held_months', to_jsonb(v_holds));
end;
$$;
revoke all on function public.leave_decide_request_review(uuid, text, text, text, text, jsonb) from public, anon;
grant execute on function public.leave_decide_request_review(uuid, text, text, text, text, jsonb) to authenticated;

-- The request's own facts as one value: what HR classifies. A request whose type, dates or days change needs HR again.
create or replace function public.leave_request_facts_key(p_request_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select md5(concat_ws('|', r.id, r.leave_type_code, r.start_date, r.end_date, r.total_days, coalesce(r.half_day_start, false), coalesce(r.half_day_end, false)))
    from public.leave_requests r where r.id = p_request_id;
$$;
revoke all on function public.leave_request_facts_key(uuid) from public, anon, authenticated;

-- WITHDRAWING A CARRIED PAY DIFFERENCE (the route when the source is wrong). A Finance person of the company, with a reason, never for
-- their own leave. The carried payroll line itself cannot be edited or removed by anybody (20270126000800): this is the only way.
--   not on a run yet, or on a DRAFT        withdrawn; the draft's line is removed in the same change and the draft stays consistent;
--   on a run with Finance or the executive  withdrawn; the line stays as the record of what was submitted, the run can no longer be
--                                          forwarded or approved (its carried line no longer has a source) and is returned and prepared again;
--   on an APPROVED run                      refused: approved and sent history is never changed here.
-- The finding it came from is reopened, with its history, so that Finance can record the right figure (which is checked again in full).
create or replace function public.leave_payroll_adjustment_withdraw(p_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.leave_payroll_adjustments%rowtype;
  v_line uuid;
  v_run uuid;
  v_status text;
  v_result text := 'withdrawn';
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into a from public.leave_payroll_adjustments where id = p_id for update;
  if not found or not has_role('finance', a.company_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if a.employee_id = public.current_employee_id() then
    raise exception 'You cannot withdraw a pay difference recorded for yourself. Another Finance person for this company must do it.' using errcode = '42501';
  end if;
  if a.status = 'withdrawn' then return 'already'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give the reason for withdrawing this pay difference.' using errcode = '22023'; end if;
  select l.id, l.run_id, r.status::text into v_line, v_run, v_status
    from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id
   where l.source_reference_type = 'leave_pay_adjustment' and l.source_reference_id = a.id
   for update of r;
  if v_line is not null then
    if v_status = 'draft' then
      delete from public.payroll_export_lines where id = v_line;
      v_result := 'withdrawn_from_draft';
    elsif v_status in ('submitted', 'pending_approval') then
      v_result := 'withdrawn_return_run';
    else
      raise exception 'This pay difference is on a payroll run that is already approved, so it cannot be withdrawn: approved and sent payroll is never changed here. If the figure is wrong, record the correction on the next payroll as a line entered by hand with its reason. Nothing was changed.'
        using errcode = '23514', hint = 'carried_correction_locked';
    end if;
  end if;
  update public.leave_payroll_adjustments set status = 'withdrawn', withdrawn_by = auth.uid(), withdrawn_at = now(), withdrawn_reason = btrim(p_reason) where id = p_id;
  update public.leave_pay_findings f
     set status = 'open', adjustment_id = null, finding = 'to_reconcile', resolution = null, resolved_by = null, resolved_at = null,
         history = f.history || jsonb_build_object('event', 'carried figure withdrawn', 'by', auth.uid(), 'at', now(), 'reason', btrim(p_reason), 'adjustment_id', a.id,
                                                    'direction', a.direction, 'amount', a.amount, 'currency', a.currency, 'was_on_run', v_run, 'run_status', v_status)
   where f.id = a.finding_id;
  return v_result;
end;
$$;
revoke all on function public.leave_payroll_adjustment_withdraw(uuid, text) from public, anon;
grant execute on function public.leave_payroll_adjustment_withdraw(uuid, text) to authenticated;

-- SETTLING A FINDING. A Finance person of the company, never for their own leave. p_resolution ->> 'finding' is one of:
--   no_difference        the figures stand, with the reason. Settles the finding; releases a held month.
--   settled_on_run       (a held month) the run was returned and prepared again, and the run now with HR or Finance reflects the leave.
--   release_as_approved  (a held month whose run is APPROVED and not sent) the run is released as it was approved, with the reason; its
--                        history is not touched; the finding STAYS OPEN, to be reconciled once payment is known.
--   underpaid / recover  only for a month whose payroll was SENT and that Finance has confirmed was paid: Finance's own figure, currency
--                        and reason, and for a recovery who authorised it. Carried to the next payroll ONLY with HR's classification of the
--                        leave (an existing HR agreement to the request, or HR's confirmation here). Without it the figure is kept as a
--                        proposal, HR is asked, and nothing is carried.
-- A repeat of the same settlement by the same person answers with the first result. A different one for a settled finding is refused.
create or replace function public.leave_pay_finding_resolve(p_finding_id uuid, p_resolution jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f public.leave_pay_findings%rowtype;
  lr public.leave_requests%rowtype;
  e public.employees%rowtype;
  v_res jsonb := public.leave_pay_finding_normalise(p_resolution);
  v_kind text;
  v_run public.payroll_export_runs%rowtype;
  v_hr uuid;
  v_hr_ok boolean;
  v_adj uuid;
  v_month text;
  v_missing constant text := 'This finding could not be found, or it is not yours to settle.';
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception '%', v_missing using errcode = '42501'; end if;
  select * into f from public.leave_pay_findings where id = p_finding_id;
  if not found or not has_role('finance', f.company_id) then raise exception '%', v_missing using errcode = '42501'; end if;
  -- ORDER: the payroll period lock first (the key a run leaving draft and the leave approval take), then the finding.
  perform pg_advisory_xact_lock(hashtextextended('payroll_period:' || f.company_id::text || ':' || f.period_year::text || ':' || f.period_month::text, 0));
  select * into f from public.leave_pay_findings where id = p_finding_id for update;
  select * into lr from public.leave_requests where id = f.leave_request_id;
  select * into e from public.employees where id = f.employee_id;
  if e.user_id = auth.uid() then
    raise exception 'You cannot settle a pay finding about your own leave. Another Finance person of your company must do it.' using errcode = '42501';
  end if;
  -- Two people, whichever acted first: the person who answered this finding as HR does not verify, revise or drop its figure as Finance.
  if f.hr_decided_by = auth.uid() then
    raise exception 'You confirmed this leave as HR, so you cannot also settle its pay figure as Finance. Another Finance person of your company does that: it stays in their list. Nothing was changed.'
      using errcode = '42501', hint = 'same_person_hr_and_finance';
  end if;
  v_kind := v_res ->> 'finding';
  if v_kind is null or v_kind not in ('no_difference', 'settled_on_run', 'release_as_approved', 'underpaid', 'recover') then
    raise exception 'Say how this is settled.' using errcode = '22023';
  end if;
  v_month := to_char(make_date(f.period_year, f.period_month, 1), 'YYYY-MM');
  if f.status = 'settled' then
    if f.resolution = v_res and f.resolved_by = auth.uid() then
      return jsonb_build_object('finding_id', f.id, 'status', 'settled', 'needs', null, 'carried', f.adjustment_id is not null, 'replayed', true);
    end if;
    raise exception 'This finding for % was already settled, differently from what was sent now. The first settlement stands and nothing was changed. Refresh to see it.', v_month
      using errcode = 'P0001', hint = 'finding_already_settled';
  end if;
  if length(coalesce(v_res ->> 'reason', '')) < 3 then
    raise exception 'Give the reason. Nothing was saved.' using errcode = '22023';
  end if;
  -- the run that stands for this month now (a returned or cancelled run does not)
  select r.* into v_run from public.payroll_export_runs r
   where r.company_id = f.company_id and r.period_year = f.period_year and r.period_month = f.period_month and r.status::text not in ('rejected', 'cancelled')
   order by r.generated_at desc limit 1;

  if v_kind = 'release_as_approved' then
    if f.finding not in ('difference', 'unresolved') or v_run.id is null or v_run.id <> f.run_id or v_run.status::text <> 'approved' or v_run.sent_at is not null then
      raise exception 'Only a month whose run is approved and not yet sent, and is held by this finding, can be released as approved. A run still with Finance or the executive is returned and prepared again instead. Nothing was changed.' using errcode = '23514';
    end if;
    if f.released_at is not null then
      if f.released_by = auth.uid() and f.release_reason = (v_res ->> 'reason') then
        return jsonb_build_object('finding_id', f.id, 'status', 'open', 'needs', 'reconcile', 'carried', false, 'replayed', true);
      end if;
      raise exception 'The run for % was already released as approved. Nothing was changed.', v_month using errcode = 'P0001', hint = 'finding_already_settled';
    end if;
    update public.leave_pay_findings
       set released_by = auth.uid(), released_at = now(), release_reason = v_res ->> 'reason',
           history = history || jsonb_build_object('event', 'released as approved', 'by', auth.uid(), 'at', now(), 'reason', v_res ->> 'reason', 'finding', f.finding)
     where id = f.id;
    return jsonb_build_object('finding_id', f.id, 'status', 'open', 'needs', 'reconcile', 'carried', false, 'replayed', false);
  end if;

  if v_kind = 'settled_on_run' then
    if f.finding not in ('difference', 'unresolved') or f.released_at is not null or v_run.id is null or v_run.id = f.run_id or v_run.status::text not in ('draft', 'submitted') then
      raise exception 'That can be said only once the run you reviewed has been returned and the month prepared again, and before the new run''s Finance check. Nothing was changed.' using errcode = '23514';
    end if;
  elsif v_kind in ('underpaid', 'recover') then
    if v_run.id is null or v_run.status::text <> 'approved' or v_run.sent_at is null then
      raise exception 'A figure can be carried to the next payroll only for a month whose payroll was sent. Payroll for % has not been sent. Nothing was saved.', v_month using errcode = '23514';
    end if;
    if coalesce(v_res ->> 'payment_confirmed', '') <> 'true' then
      raise exception 'A pay difference for % can be carried to the next payroll only after you have confirmed with whoever pays that the month was paid. Nothing was saved.', v_month using errcode = '22023';
    end if;
    if (v_res ->> 'amount')::numeric is null or (v_res ->> 'amount')::numeric <= 0 or coalesce(v_res ->> 'currency', '') !~ '^[A-Z]{3}$' then
      raise exception 'Give the amount as a positive number and its currency for %. Nothing was saved.', v_month using errcode = '22023';
    end if;
    if exists (select 1 from public.payroll_export_lines l where l.run_id = v_run.id and l.employee_id = f.employee_id and l.component_code = 'basic_salary' and l.currency <> (v_res ->> 'currency')) then
      raise exception 'The currency for % must be the currency this person was paid in on that payroll run. Nothing was saved.', v_month using errcode = '22023';
    end if;
    if v_kind = 'recover' and length(coalesce(v_res ->> 'authorisation', '')) < 3 then
      raise exception 'A recovery from pay for % needs who authorised it. Nothing was saved.', v_month using errcode = '22023';
    end if;
    if lr.deleted_at is not null or lr.status::text in ('rejected', 'cancelled') then
      raise exception 'This leave request was rejected or cancelled, so no pay difference is carried for it. Settle the finding as "no pay difference" with the reason. Nothing was saved.' using errcode = '23514';
    end if;
    -- HR's classification of THIS leave as it is now: an HR agreement to the request, or HR's confirmation on this finding.
    -- ... given by somebody who is none of the Finance people of this correction (those who proposed or verified its figure, and now this person).
    v_hr := public.leave_request_hr_evidence_from_other(lr.id, f.finance_actors || auth.uid());
    v_hr_ok := v_hr is not null or (f.hr_decision = 'confirmed' and f.hr_facts_key is not distinct from public.leave_request_facts_key(lr.id)
                                    and not (f.hr_decided_by = any (f.finance_actors || auth.uid())));
    -- The only usable HR agreement is this person's own: refused and nothing recorded, so that the agreement stays valid evidence for
    -- another Finance person, who still has the finding in their list.
    if not v_hr_ok and public.leave_request_hr_evidence_from_other(lr.id, f.finance_actors) is not null then
      raise exception 'The HR agreement on this leave is yours, so you cannot also verify its pay figure as Finance. Another Finance person of your company does that: it stays in their list. Nothing was changed.'
        using errcode = '42501', hint = 'same_person_hr_and_finance';
    end if;
    if not v_hr_ok then
      -- kept as Finance's proposal; a disputed or out-of-date HR answer is cleared so that HR is asked again on this proposal
      update public.leave_pay_findings
         set finding = v_kind, payment_confirmed = true, amount = (v_res ->> 'amount')::numeric, currency = v_res ->> 'currency', reason = v_res ->> 'reason', authorisation = v_res ->> 'authorisation',
             hr_decision = null, hr_decided_by = null, hr_decided_at = null, hr_note = null, hr_facts_key = null,
             finance_actors = case when auth.uid() = any (finance_actors) then finance_actors else finance_actors || auth.uid() end,
             history = history || jsonb_build_object('event', 'figure proposed, waiting for HR classification', 'by', auth.uid(), 'at', now(), 'proposal', v_res,
                                                      'earlier_hr_decision', f.hr_decision, 'earlier_hr_note', f.hr_note)
       where id = f.id;
      return jsonb_build_object('finding_id', f.id, 'status', 'open', 'needs', 'hr_classification', 'carried', false, 'replayed', false);
    end if;
    insert into public.leave_payroll_adjustments (leave_request_id, review_id, employee_id, company_id, original_period_year, original_period_month, original_run_id,
                                                  direction, amount, currency, reason, authorisation, recorded_by, finding_id, hr_evidence)
    values (f.leave_request_id, f.review_id, f.employee_id, f.company_id, f.period_year, f.period_month, v_run.id,
            case when v_kind = 'recover' then 'recover' else 'pay_employee' end, (v_res ->> 'amount')::numeric, v_res ->> 'currency', v_res ->> 'reason', v_res ->> 'authorisation', auth.uid(), f.id,
            case when v_hr is not null then 'HR agreement to the request (review ' || v_hr || ')' else 'HR confirmation on the finding' end)
    returning id into v_adj;
  end if;

  update public.leave_pay_findings
     set status = 'settled', resolution = v_res, resolved_by = auth.uid(), resolved_at = now(), adjustment_id = coalesce(v_adj, adjustment_id),
         finding = case when v_kind in ('underpaid', 'recover', 'no_difference') then v_kind else finding end,
         payment_confirmed = case when v_kind in ('underpaid', 'recover') then true else payment_confirmed end,
         amount = case when v_kind in ('underpaid', 'recover') then (v_res ->> 'amount')::numeric else amount end,
         currency = case when v_kind in ('underpaid', 'recover') then v_res ->> 'currency' else currency end,
         authorisation = case when v_kind in ('underpaid', 'recover') then v_res ->> 'authorisation' else authorisation end,
         hr_review_id = coalesce(v_hr, hr_review_id),
         finance_actors = case when v_kind not in ('underpaid', 'recover') or auth.uid() = any (finance_actors) then finance_actors else finance_actors || auth.uid() end,
         history = history || jsonb_build_object('event', 'settled', 'by', auth.uid(), 'at', now(), 'resolution', v_res, 'earlier_finding', f.finding)
   where id = f.id;
  return jsonb_build_object('finding_id', f.id, 'status', 'settled', 'needs', null, 'carried', v_adj is not null, 'replayed', false);
end;
$$;
revoke all on function public.leave_pay_finding_resolve(uuid, jsonb) from public, anon;
grant execute on function public.leave_pay_finding_resolve(uuid, jsonb) to authenticated;

-- HR'S CLASSIFICATION of the leave behind a proposed pay difference: an HR Admin of the employee's company and country confirms that
-- the leave is recorded as it should be (type, dates, days), or disputes it with a note. Never the employee, and never the Finance person
-- who recorded the finding (two people). HR confirms the LEAVE; the figure stays Finance's to verify. Nothing is carried by this step.
create or replace function public.leave_pay_finding_hr_confirm(p_finding_id uuid, p_decision text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f public.leave_pay_findings%rowtype;
  e public.employees%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_missing constant text := 'This finding could not be found, or it is not yours to confirm.';
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception '%', v_missing using errcode = '42501'; end if;
  select * into f from public.leave_pay_findings where id = p_finding_id for update;
  if not found then raise exception '%', v_missing using errcode = '42501'; end if;
  select * into e from public.employees where id = f.employee_id;
  if not has_role('hr_admin', f.company_id, e.country_code) then raise exception '%', v_missing using errcode = '42501'; end if;
  if e.user_id = auth.uid() then
    raise exception 'You cannot confirm the classification of your own leave. Another HR Admin of your company must do it.' using errcode = '42501';
  end if;
  -- Two people, whichever acted first: nobody who recorded the finding, or proposed or verified its figure, as Finance classifies the leave as HR.
  if auth.uid() = any (f.finance_actors) then
    raise exception 'You proposed or verified this pay figure as Finance, so you cannot also confirm the leave as HR. It stays in the list of another HR Admin of your company. Nothing was changed.'
      using errcode = '42501', hint = 'same_person_hr_and_finance';
  end if;
  if f.recorded_by = auth.uid() or f.resolved_by = auth.uid() then
    raise exception 'You recorded this pay finding as Finance, so another HR Admin must confirm the leave.' using errcode = '42501', hint = 'same_person_hr_and_finance';
  end if;
  if p_decision is null or p_decision not in ('confirmed', 'disputed') then
    raise exception 'Choose Confirm or Dispute.' using errcode = '22023';
  end if;
  if f.hr_decision is not null then
    if f.hr_decision = p_decision and f.hr_decided_by = auth.uid() then
      return jsonb_build_object('finding_id', f.id, 'hr_decision', f.hr_decision, 'replayed', true);
    end if;
    raise exception 'HR has already answered this (%). Nothing was changed. Refresh to see it.', f.hr_decision using errcode = 'P0001', hint = 'finding_already_settled';
  end if;
  if f.status <> 'open' or f.finding not in ('underpaid', 'recover') then
    raise exception 'This finding is not waiting for HR. Nothing was changed. Refresh to see where it stands.' using errcode = 'P0001', hint = 'finding_already_settled';
  end if;
  if p_decision = 'disputed' and (v_note is null or length(v_note) < 3) then
    raise exception 'Say what is not right about how this leave is recorded. Finance reads it.' using errcode = '22023';
  end if;
  if length(coalesce(v_note, '')) > 500 then raise exception 'The note must be 500 characters or fewer.' using errcode = '22023'; end if;
  update public.leave_pay_findings
     set hr_decision = p_decision, hr_decided_by = auth.uid(), hr_decided_at = now(), hr_note = v_note, hr_facts_key = public.leave_request_facts_key(f.leave_request_id),
         history = history || jsonb_build_object('event', 'HR ' || p_decision || ' the leave classification', 'by', auth.uid(), 'at', now(), 'note', v_note)
   where id = f.id;
  return jsonb_build_object('finding_id', f.id, 'hr_decision', p_decision, 'replayed', false);
end;
$$;
revoke all on function public.leave_pay_finding_hr_confirm(uuid, text, text) from public, anon;
grant execute on function public.leave_pay_finding_hr_confirm(uuid, text, text) to authenticated;

-- THE WORK LIST. For a Finance person: every open finding of their companies (never their own leave), with what it needs next, and every
-- carried figure that can still be withdrawn. For an HR Admin: the findings waiting for HR's classification, WITHOUT the amount, the
-- reason or the authorisation (HR classifies the leave; the figure is Finance's). A failure is an error, never an empty list.
--   needs: hr_classification (waiting for HR) / verify (HR confirmed: Finance confirms the figure) / hr_disputed / reconcile (sent, payment
--          not confirmed or figure not recorded) / hold (the month's run is held) / none (a carried figure, listed so it can be withdrawn)
create or replace function public.leave_pay_findings_to_act()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(x.j order by x.period_year, x.period_month, x.start_date, x.id)
      from (
        select f.id, f.period_year, f.period_month, lr.start_date,
               case when fin.ok then jsonb_build_object(
                 'finding_id', f.id, 'role', 'finance', 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
                 'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days, 'leave_status', lr.status,
                 'month', to_char(make_date(f.period_year, f.period_month, 1), 'YYYY-MM'), 'finding', f.finding, 'status', f.status,
                 'run_id', cur.id, 'run_state', cur.state, 'reviewed_run_id', f.run_id, 'released', f.released_at is not null,
                 'amount', f.amount, 'currency', f.currency, 'reason', f.reason, 'authorisation', f.authorisation, 'payment_confirmed', f.payment_confirmed,
                 'can_hr_confirm', has_role('hr_admin', f.company_id, e.country_code) and f.status = 'open' and f.finding in ('underpaid', 'recover') and f.hr_decision is null
                                   and hr.review is null and f.recorded_by <> auth.uid() and not (auth.uid() = any (f.finance_actors)),
                 -- why THIS reader cannot settle the figure as Finance although a colleague can (two people on one correction)
                 'conflict', case when f.status <> 'open' then null
                                  when f.hr_decided_by = auth.uid() then 'hr_confirmed_by_you'
                                  when f.finding in ('underpaid', 'recover', 'to_reconcile') and coalesce(f.hr_decision, '') <> 'confirmed' and hr.review is not null and hr.mine is null then 'hr_agreement_is_yours' end,
                 'hr_decision', f.hr_decision, 'hr_note', f.hr_note, 'hr_by', (select p.full_name from public.profiles p where p.id = f.hr_decided_by),
                 'hr_evidence', hr.review is not null or (f.hr_decision = 'confirmed' and f.hr_facts_key is not distinct from public.leave_request_facts_key(lr.id)
                                                            and not (f.hr_decided_by = any (f.finance_actors))),
                 'needs', case
                   when f.status = 'settled' then 'none'
                   when f.finding in ('difference', 'unresolved') and f.released_at is null and coalesce(cur.state, '') <> 'sent' then 'hold'
                   when f.finding in ('underpaid', 'recover') and f.hr_decision = 'disputed' then 'hr_disputed'
                   when f.finding in ('underpaid', 'recover') and (hr.review is not null or (f.hr_decision = 'confirmed' and f.hr_facts_key is not distinct from public.leave_request_facts_key(lr.id)
                                                                                           and not (f.hr_decided_by = any (f.finance_actors)))) then 'verify'
                   when f.finding in ('underpaid', 'recover') then 'hr_classification'
                   else 'reconcile' end,
                 'carried', case when a.id is not null then jsonb_build_object('adjustment_id', a.id, 'direction', a.direction, 'amount', a.amount, 'currency', a.currency,
                              'on_run_id', ln.run_id, 'on_run_status', ln.status, 'can_withdraw', coalesce(ln.status, 'none') in ('none', 'draft', 'submitted', 'pending_approval')) end)
               else jsonb_build_object(
                 'finding_id', f.id, 'role', 'hr', 'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
                 'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days, 'leave_status', lr.status,
                 'month', to_char(make_date(f.period_year, f.period_month, 1), 'YYYY-MM'), 'direction', case when f.finding = 'recover' then 'recover' else 'pay_employee' end,
                 'needs', 'hr_classification') end as j
          from public.leave_pay_findings f
          join public.leave_requests lr on lr.id = f.leave_request_id
          join public.employees e on e.id = f.employee_id
          cross join lateral (select has_role('finance', f.company_id) as ok) fin
          -- HR evidence from somebody who is not a Finance person of this correction (review), and the same leaving out the reader too (mine)
          cross join lateral (select public.leave_request_hr_evidence_from_other(lr.id, f.finance_actors) as review,
                                     public.leave_request_hr_evidence_from_other(lr.id, f.finance_actors || auth.uid()) as mine) hr
          left join public.leave_payroll_adjustments a on a.id = f.adjustment_id and a.status = 'open'
          left join lateral (select l.run_id, r.status::text as status from public.payroll_export_lines l join public.payroll_export_runs r on r.id = l.run_id
                              where l.source_reference_type = 'leave_pay_adjustment' and l.source_reference_id = a.id limit 1) ln on true
          left join lateral (select r.id, case when r.status::text = 'draft' then 'draft' when r.status::text in ('submitted', 'pending_approval') then 'with_approvers'
                                                when r.sent_at is null then 'approved_unsent' else 'sent' end as state
                               from public.payroll_export_runs r
                              where r.company_id = f.company_id and r.period_year = f.period_year and r.period_month = f.period_month and r.status::text not in ('rejected', 'cancelled')
                              order by r.generated_at desc limit 1) cur on true
         where e.user_id is distinct from auth.uid() and lr.deleted_at is null
           and ((fin.ok and (f.status = 'open' or (a.id is not null and coalesce(ln.status, 'none') in ('none', 'draft', 'submitted', 'pending_approval')))
                 and (f.status = 'settled' or lr.status::text not in ('rejected', 'cancelled') or f.finding in ('underpaid', 'recover', 'to_reconcile')))
             or (has_role('hr_admin', f.company_id, e.country_code) and f.status = 'open' and f.finding in ('underpaid', 'recover')
                 and f.hr_decision is null and hr.review is null and f.recorded_by <> auth.uid() and not (auth.uid() = any (f.finance_actors))))
         order by f.period_year, f.period_month, lr.start_date, f.id
         limit 200) x), '[]'::jsonb);
end;
$$;
revoke all on function public.leave_pay_findings_to_act() from public, anon;
grant execute on function public.leave_pay_findings_to_act() to authenticated;

-- The reviews the signed-in person may decide now: HR kinds for an HR Admin of the employee's company and country, closed periods for a
-- Finance person of the company. Never their own request. Dates, kind and the recorded facts only: no reason text, no private detail.
create or replace function public.leave_request_reviews_to_decide()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'request_id', lr.id, 'kind', r.kind, 'label', public.leave_request_review_label(r.kind), 'reviewer_role', r.reviewer_role, 'basis', r.basis,
             'can_agree', r.kind <> 'pl_part_day',
             'employee_name', btrim(e.first_name || ' ' || e.last_name), 'leave_type_code', lr.leave_type_code,
             'start_date', lr.start_date, 'end_date', lr.end_date, 'total_days', lr.total_days, 'requested_at', r.requested_at)
           order by lr.start_date, lr.id, r.kind)
      -- (leave QA) every WAITING request the caller could review, and what each still needs NOW: a review with no stored row is listed too
      from public.leave_requests lr
      join public.employees e on e.id = lr.employee_id
      cross join lateral public.leave_request_reviews_outstanding(lr.id) r
     where lr.deleted_at is null and lr.status in ('submitted', 'pending_approval')
       and (has_role('finance', e.company_id) or has_role('hr_admin', e.company_id, e.country_code))
       and r.status = 'requested' and e.user_id is distinct from auth.uid()
       and (case when r.reviewer_role = 'finance' then has_role('finance', e.company_id) else has_role('hr_admin', e.company_id, e.country_code) end)
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.leave_request_reviews_to_decide() from public, anon;
grant execute on function public.leave_request_reviews_to_decide() to authenticated;

-- The reviews of one request as the screens show them: kind, words and status. No note (the manager reads this through the waiting state).
create or replace function public.leave_request_review_states(p_request_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  -- (leave QA) what is still needed NOW (stored or not), then the kinds that are fully agreed. One entry per kind.
  with o as (select distinct on (x.kind) x.kind, x.reviewer_role, x.status from public.leave_request_reviews_outstanding(p_request_id) x order by x.kind, (x.status = 'declined') desc),
       a as (select distinct r.kind, r.reviewer_role, r.status from public.leave_request_reviews r
              where r.leave_request_id = p_request_id and r.status = 'agreed' and not exists (select 1 from o where o.kind = r.kind)),
       u as (select * from o union all select * from a)
  select coalesce(jsonb_agg(jsonb_build_object('kind', u.kind, 'label', public.leave_request_review_label(u.kind), 'reviewer_role', u.reviewer_role, 'status', u.status) order by u.kind), '[]'::jsonb)
    from u;
$$;
revoke all on function public.leave_request_review_states(uuid) from public, anon, authenticated;

-- (Q15) A kind of leave the policy does not list cannot be sent on the form, and the app has no confidential intake of its own (none is
-- invented here: a private store for such requests depends on the separate HR storage boundary). The safe route is a named person: the
-- active HR Admins of the signed-in person's own company and country, by NAME only (no e-mail, no phone, no role list), never the caller
-- themselves and never someone whose access has ended. The form shows them so the person can speak to HR in private.
create or replace function public.leave_my_hr_contacts()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.pay_session_active() then raise exception 'Sign in to continue.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(n.full_name order by n.full_name)
      from (select distinct pr.full_name
              from public.employees me
              join public.user_roles ur on ur.role = 'hr_admin' and ur.revoked_at is null
                   and (ur.company_id is null or ur.company_id = me.company_id) and (ur.country_code is null or ur.country_code = me.country_code)
              join public.profiles pr on pr.id = ur.user_id and pr.is_active and pr.account_status <> 'deactivated'   -- the same test a leave reviewer must pass (_leave_step_block_reason)
             where me.user_id = auth.uid() and me.deleted_at is null and ur.user_id <> auth.uid()
               -- (leave QA) the person LISTED must still have access: the row 93 test for a named account (their access cutoff has not
               -- passed, whether or not the exit was processed, and they are not a rehire waiting for the access review)
               and not public._hr_account_held(ur.user_id)
               and nullif(btrim(coalesce(pr.full_name, '')), '') is not null
               and not exists (select 1 from public.employees he where he.user_id = ur.user_id and (he.employment_status = 'terminated' or he.deleted_at is not null))) n
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.leave_my_hr_contacts() from public, anon;
grant execute on function public.leave_my_hr_contacts() to authenticated;

-- A request with a review that is not agreed is never decided on the spot (an all-companies executive's own leave, 20270126000700 asks
-- this function): it waits like any other until the review is agreed. The advance question it already asked is unchanged.
create or replace function public.leave_request_needs_hr_first(p_request_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.leave_advance_recheck(p_request_id, null) ->> 'state', 'not_applicable') not in ('not_applicable', 'covered', 'ready')
      -- (leave QA) what the request needs NOW, stored or not; the mention of leave_request_reviews is what the verify pack looks for
      or exists (select 1 from public.leave_request_reviews_outstanding(p_request_id));
$$;
revoke all on function public.leave_request_needs_hr_first(uuid) from public, anon, authenticated;

-- ROUND 2 (installation review): explicit access for the internal helpers of this file. ------------------------------------------------------------
-- On the hosted project a new function is executable by anon, authenticated and service_role unless a migration says otherwise. The helpers
-- below are called only from inside this file's own SECURITY DEFINER functions (which run as the owner), so no API role needs to call them
-- directly: the service key loses the direct call as well. Documented exceptions that stay open to service_role because a trigger that runs as
-- the writer, or a scheduled job, reaches them: recovery_credit_position, recovery_waiting_message, leave_expected_total_days (row 94) and
-- hr_process_due_exits (row 93). Trigger functions are never called directly. Read-only check: supabase/manual-sql/hrb1_all_25_access_readonly.sql.
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
    'lbcr_assert_actor', 'lbcr_json', 'leave_advance_limit_days', 'leave_advance_recheck', 'leave_annual_confirmation_state', 'leave_balance_position',
    'leave_calendar_fingerprint', 'leave_calendar_gap', 'leave_calendar_gap_message', 'leave_calendar_missing_year', 'leave_calendar_year_state', 'leave_change_json',
    'leave_change_open_step', 'leave_change_resolve_approver', 'leave_request_charge', 'leave_request_needs_hr_first', 'leave_request_review_kinds', 'leave_request_review_label',
    'leave_request_review_states', 'leave_request_reviews_outstanding', 'leave_request_payroll_coverage', 'leave_payroll_open_finance_reviews',
    'leave_pay_finding_normalise', 'leave_request_hr_evidence', 'leave_request_hr_evidence_from_other', 'leave_pay_findings_holding', 'leave_request_facts_key', 'recovery_break_covered', 'recovery_break_evaluate',
    'recovery_credit_assert_hr', 'recovery_is_scheduled_workday', 'recovery_request_workdays']) loop
    execute format('revoke all on function %s from public, anon, service_role', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype
             and p.proname = any (array['compensation_pay_change_caller', 'leave_request_review_guard', 'leave_review_period_order']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;

commit;
