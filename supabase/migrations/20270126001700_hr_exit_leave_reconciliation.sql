-- Batch 4 / R3 correction O1 and P2 (install-order row 105): a leaver's Annual Leave booked across or after the last day.
--
-- WHAT IT ADDS
--   * public.exit_leave_records: one row per time HR records the days ACTUALLY TAKEN through and including the last day for one approved
--     Annual Leave request: the original booking, the split, the adjustment, the reason, who and when; then Finance's independent check.
--     Rows are superseded, never edited or deleted. The leave request itself is not changed and nothing is reversed automatically: only
--     Finance's check posts the difference, as a ledger entry linked to the original deduction (reference_type 'exit_leave_split').
--   * RPCs exit_leave_view, exit_leave_record (HR Admin), exit_leave_finance_check (a different person, Finance), my_annual_leave_hold.
--   * While any such booking is unreconciled: the settlement's exit leave figure and total are withheld and cannot be approved (whatever
--     method is validated), the Annual balance cannot be confirmed, the earlier period cannot be reconciled after a rehire, and a rehire
--     holds Annual Leave even when the balance is zero. A request sent in an earlier employment period can no longer be approved after a
--     rehire, and earlier-period bookings are not counted as reserved or pending in the new one. A rehire already on record with a zero
--     earlier balance and an open booking is put on the same hold when this file is installed.
--   * After a rehire, a request sent in the earlier period only covers dates up to that period's last day. The request keeps its dates;
--     leave_requests.employment_ended_on records where it stops, and every reader of "who is on leave" and the overlap rule use it.
-- CHANGES: final_settlement's fss_collect / fss_evaluate are wrapped (the previous bodies are renamed *_base, unchanged);
--   _hr_annual_closing_entry_ids, leave_balance_position and lbc_annual_future_detail are replaced with the same bodies plus one predicate.
--   Nine readers of leave dates (register, overlap list, day work, recovery, change request, exit impact) are replaced with the same bodies
--   reading the effective last date, and the constraint leave_requests_no_overlap is rebuilt on the effective range.
--   Signatures, owners and grants are unchanged, so the deployed web build keeps working (it shows the new blocking item as text, and keeps
--   refusing a new request on released dates until the new build replaces it).
-- DEPENDS ON: every migration up to 20270126001500. Additive, idempotent. Do not re-run 20270126000800, 000600, 000500 or an earlier file defining a function replaced here
-- after this file; if one was, apply this file again.

do $$
begin
  if to_regprocedure('public.final_settlement_view(uuid)') is null or to_regclass('public.employment_periods') is null
     or to_regprocedure('public.lbc_annual_future_detail(uuid,date)') is null or to_regclass('public.leave_change_requests') is null then
    raise exception 'Install rows 93 to 96 (20270126000500 to 000900) before this file.';
  end if;
end $$;

create table if not exists public.exit_leave_records (
  id                uuid primary key default gen_random_uuid(),
  employee_id       uuid not null references public.employees(id),
  company_id        uuid not null references public.companies(id),
  leave_request_id  uuid not null references public.leave_requests(id),
  last_day          date not null,
  request_start     date not null,
  request_end       date not null,
  half_day_start    boolean not null,
  half_day_end      boolean not null,
  charged_days      numeric(7,2) not null,
  days_taken        numeric(7,2) not null check (days_taken >= 0),
  restore_days      numeric(7,2) not null check (restore_days >= 0),
  balance_before    numeric(7,2) not null,
  balance_proposed  numeric(7,2) not null,
  balance_after     numeric(7,2),
  reason            text not null check (length(btrim(reason)) between 5 and 1000),
  status            text not null default 'recorded' check (status in ('recorded', 'finance_checked', 'superseded')),
  recorded_by       uuid not null,
  recorded_at       timestamptz not null default now(),
  checked_by        uuid,
  checked_at        timestamptz,
  check_note        text check (check_note is null or length(check_note) <= 1000),
  ledger_entry_id   uuid references public.leave_ledger(id),
  superseded_at     timestamptz,
  check (checked_by is null or checked_by <> recorded_by),
  check (status <> 'finance_checked' or (checked_by is not null and checked_at is not null and balance_after is not null))
);
create unique index if not exists exit_leave_records_one_open on public.exit_leave_records (leave_request_id) where status <> 'superseded';
create index if not exists exit_leave_records_employee on public.exit_leave_records (employee_id, recorded_at);
alter table public.exit_leave_records enable row level security;
revoke all on public.exit_leave_records from public, anon, authenticated;

create or replace function public.exit_leave_records_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  if tg_op = 'DELETE' or old.status = 'superseded'
     or (to_jsonb(new) - array['status', 'checked_by', 'checked_at', 'check_note', 'ledger_entry_id', 'balance_after', 'superseded_at'])
        is distinct from (to_jsonb(old) - array['status', 'checked_by', 'checked_at', 'check_note', 'ledger_entry_id', 'balance_after', 'superseded_at']) then
    raise exception 'This record of days taken is kept as it was written and cannot be changed or removed.' using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function public.exit_leave_records_guard() from public, anon, authenticated, service_role;
drop trigger if exists exit_leave_records_guard on public.exit_leave_records;
create trigger exit_leave_records_guard before update or delete on public.exit_leave_records for each row execute function public.exit_leave_records_guard();
drop trigger if exists audit_exit_leave_records on public.exit_leave_records;
create trigger audit_exit_leave_records after insert or update on public.exit_leave_records for each row execute function public.write_audit_log();

-- Every Annual Leave request that runs past the last day of the employment period it was sent in (or that already has a record).
-- A period whose earlier balance HR and Finance already reconciled is closed history and is not reopened.
-- state: waiting_decision | blocked | to_record | changed | waiting_finance | verified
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
begin
  select * into e from public.employees where id = p_employee_id;
  if e.id is null then return v_rows; end if;
  for r in
    select * from public.leave_requests q
     where q.employee_id = e.id and q.leave_type_code = 'annual' and q.deleted_at is null and q.status in ('submitted', 'pending_approval', 'approved')
     order by q.start_date, q.id
  loop
    select * into p from public.employment_periods ep where ep.employee_id = e.id and ep.rehired_at >= r.created_at order by ep.period_no limit 1;
    if p.id is not null then
      -- a reconciliation of this period, or of a later one, closed everything before it
      continue when exists (select 1 from public.employment_periods q where q.employee_id = e.id and q.period_no >= p.period_no and q.annual_balance_status = 'reconciled');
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
    -- already returned in full by an earlier step (nothing left to split)
    select coalesce(sum(c.days), 0) into v_comp from public.comp_day_ledger c where c.reference_type = 'leave_request' and c.reference_id = r.id;
    continue when r.status = 'approved' and x.id is null and v_ded_n > 0 and v_original <= 0 and v_comp = 0;

    v_block := null;
    v_max := 0;
    if r.start_date <= v_last then
      if public.leave_calendar_gap(e.country_code, r.start_date, least(r.end_date, v_last), 'annual') is not null then
        v_max := null;
      else
        v_max := public.leave_expected_total_days(e.country_code, r.start_date, least(r.end_date, v_last), r.half_day_start, r.half_day_end and r.end_date <= v_last, 'annual');
      end if;
      if v_max is null then v_block := 'The days up to the last day cannot be counted: the leave policy or the confirmed public holiday calendar is missing. Next: HR puts the policy and calendar in place, then records the days.';
      end if;
    end if;
    -- whether the booking crosses the last day or is wholly after it: a Recovery part is never silently left spent while the Annual part is settled
    if v_comp <> 0 then v_block := 'Part or all of this request was paid from Recovery Leave, so nothing on it is adjusted here, the Annual Leave part included. Next: HR asks the owner to decide how the Recovery Leave days are treated.';
    elsif v_ded_n > 1 then v_block := 'This request was taken off the balance in more than one piece, so it cannot be split here. Next: HR asks the owner to decide how it is treated.';
    end if;

    v_state := case
      when r.status <> 'approved' then 'waiting_decision'
      when v_block is not null then 'blocked'
      when x.id is null then 'to_record'
      when x.last_day <> v_last or x.request_start <> r.start_date or x.request_end <> r.end_date or x.half_day_start <> r.half_day_start
           or x.half_day_end <> r.half_day_end or x.charged_days <> v_original or x.days_taken > greatest(0, least(v_max, v_original)) then 'changed'
      when x.status = 'finance_checked' and v_original - v_split = x.days_taken then 'verified'
      when x.status = 'recorded' then 'waiting_finance'
      else 'changed' end;

    v_rows := v_rows || jsonb_build_object(
      'request_id', r.id, 'start_date', r.start_date, 'end_date', r.end_date, 'half_day_start', r.half_day_start, 'half_day_end', r.half_day_end,
      'booked_days', r.total_days, 'status', r.status, 'last_day', v_last, 'charged_days', v_original, 'still_charged_days', v_original - v_split,
      'max_taken', case when v_max is null then null else greatest(0, least(v_max, v_original)) end, 'blocked_reason', v_block, 'state', v_state,
      'deduction_id', v_ded, 'record_id', x.id, 'days_taken', x.days_taken, 'restore_days', x.restore_days);
  end loop;
  return v_rows;
end;
$$;
revoke all on function public._hr_exit_leave_rows(uuid) from public, anon, authenticated, service_role;

create or replace function public._hr_exit_leave_unresolved(p_employee_id uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int from jsonb_array_elements(public._hr_exit_leave_rows(p_employee_id)) r where r ->> 'state' <> 'verified';
$$;
revoke all on function public._hr_exit_leave_unresolved(uuid) from public, anon, authenticated, service_role;

-- HR Admin, Finance and an executive of the person's company (never the person themselves). Days only: no pay figure.
create or replace function public.exit_leave_view(p_employee_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.fss_viewer(p_employee_id);
begin
  if v_viewer is null or (v_viewer ->> 'is_subject')::boolean then
    raise exception 'This record was not found, or you are not permitted to open it.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'viewer', v_viewer || jsonb_build_object('user_id', auth.uid()),
    'annual_balance', (select coalesce(sum(l.amount_days), 0) from public.leave_ledger l where l.employee_id = p_employee_id and l.leave_type_code = 'annual'),
    'rows', public._hr_exit_leave_rows(p_employee_id),
    'records', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', z.id, 'request_id', z.leave_request_id, 'last_day', z.last_day, 'start_date', z.request_start, 'end_date', z.request_end,
               'charged_days', z.charged_days, 'days_taken', z.days_taken, 'restore_days', z.restore_days, 'balance_before', z.balance_before,
               'balance_proposed', z.balance_proposed, 'balance_after', z.balance_after, 'reason', z.reason, 'status', z.status,
               'recorded_by', z.recorded_by, 'recorded_by_name', public.fss_person(z.recorded_by), 'recorded_at', z.recorded_at,
               'checked_by_name', public.fss_person(z.checked_by), 'checked_at', z.checked_at, 'check_note', z.check_note) order by z.recorded_at desc)
        from public.exit_leave_records z where z.employee_id = p_employee_id), '[]'::jsonb));
end;
$$;
revoke all on function public.exit_leave_view(uuid) from public, anon, service_role;
grant execute on function public.exit_leave_view(uuid) to authenticated;

-- The page sends the record and review state it was showing (null and 'to_record' for a first entry). Both are compared under the locks.
drop function if exists public.exit_leave_record(uuid, uuid, numeric, text, date, numeric);
create or replace function public.exit_leave_record(p_employee_id uuid, p_request_id uuid, p_days_taken numeric, p_reason text, p_expected_last_day date, p_expected_charged numeric,
                                                    p_expected_record uuid, p_expected_state text)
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
  select * into x from public.exit_leave_records z where z.leave_request_id = p_request_id and z.status <> 'superseded' for update;
  -- the same save sent again returns what is already stored
  if x.id is not null and v_row ->> 'state' in ('waiting_finance', 'verified') and x.days_taken = p_days_taken and x.reason = v_reason and x.recorded_by = auth.uid() then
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
  v_split := v_original - (v_row ->> 'still_charged_days')::numeric;
  insert into public.exit_leave_records (employee_id, company_id, leave_request_id, last_day, request_start, request_end, half_day_start, half_day_end,
                                         charged_days, days_taken, restore_days, balance_before, balance_proposed, reason, recorded_by)
  select p_employee_id, e.company_id, p_request_id, (v_row ->> 'last_day')::date, (v_row ->> 'start_date')::date, (v_row ->> 'end_date')::date,
         (v_row ->> 'half_day_start')::boolean, (v_row ->> 'half_day_end')::boolean, v_original, p_days_taken, v_original - p_days_taken,
         v_balance, v_balance + (v_original - p_days_taken) - v_split, v_reason, auth.uid()
    from public.employees e where e.id = p_employee_id
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'status', 'recorded', 'replayed', false);
end;
$$;
revoke all on function public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text) from public, anon, service_role;
grant execute on function public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text) to authenticated;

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
       or (v_row is null and exists (select 1 from public.employment_periods q join public.leave_requests lr on lr.id = x.leave_request_id
                                      where q.employee_id = x.employee_id and q.annual_balance_status = 'reconciled' and q.rehired_at >= lr.created_at)) then
      return jsonb_build_object('id', x.id, 'status', x.status, 'replayed', true);
    end if;
    raise exception 'This was checked earlier, but something it depends on has changed since, so it is not settled. Nothing was changed. Reload and check the current figures.' using errcode = '55000';
  end if;
  if x.status <> 'recorded' or v_row is null or v_row ->> 'state' <> 'waiting_finance' or v_row ->> 'record_id' <> x.id::text or v_row ->> 'blocked_reason' is not null then
    raise exception 'The record changed after it was opened (a new entry by HR, a different last day or a changed booking). Nothing was released. Reload and check the current figures.' using errcode = '55000';
  end if;
  if v_note is not null and length(v_note) > 1000 then raise exception 'The note is too long (1000 characters at most).' using errcode = '23514'; end if;
  v_delta := x.restore_days - (x.charged_days - (v_row ->> 'still_charged_days')::numeric);
  if v_delta <> 0 then
    if v_row ->> 'deduction_id' is null then
      raise exception 'There is no deduction on the leave record to link this adjustment to.' using errcode = '55000';
    end if;
    insert into public.leave_ledger (employee_id, leave_type_code, txn_date, entry_type, amount_days, reference_type, reference_id, reversal_of_id, note, created_by, idempotency_key)
      values (x.employee_id, 'annual', current_date, 'reversal', v_delta, 'exit_leave_split', x.leave_request_id, (v_row ->> 'deduction_id')::uuid,
              'Days not taken up to the last day, recorded by HR and checked by Finance', auth.uid(), 'exit_leave:' || x.id::text)
      returning id into v_entry;
  end if;
  select coalesce(sum(l.amount_days), 0) into v_balance from public.leave_ledger l where l.employee_id = x.employee_id and l.leave_type_code = 'annual';
  update public.exit_leave_records set status = 'finance_checked', checked_by = auth.uid(), checked_at = now(), check_note = v_note, ledger_entry_id = v_entry,
         balance_after = v_balance where id = x.id;
  return jsonb_build_object('id', x.id, 'status', 'finance_checked', 'replayed', false, 'balance_after', v_balance);
end;
$$;
revoke all on function public.exit_leave_finance_check(uuid, text) from public, anon, service_role;
grant execute on function public.exit_leave_finance_check(uuid, text) to authenticated;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- Blocks while a booking is unreconciled
-- ------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.exit_leave_confirmation_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and new.leave_kind = 'annual' and public._hr_exit_leave_unresolved(new.employee_id) > 0 then
    raise exception 'The Annual Leave balance cannot be confirmed yet: leave booked across or after a last day of employment is not reconciled. HR records the days actually taken and Finance checks them (employee profile, Compensation tab).'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.exit_leave_confirmation_guard() from public, anon, authenticated, service_role;
drop trigger if exists exit_leave_confirmation_guard on public.leave_balance_confirmations;
create trigger exit_leave_confirmation_guard before insert on public.leave_balance_confirmations for each row execute function public.exit_leave_confirmation_guard();

create or replace function public.exit_leave_period_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    -- a rehire with unreconciled bookings holds Annual Leave even when the balance happens to be zero
    if public._hr_exit_leave_unresolved(new.employee_id) > 0 then new.annual_balance_status := 'payment_not_tracked'; end if;
  elsif new.annual_balance_status = 'reconciled' and old.annual_balance_status is distinct from 'reconciled' and auth.uid() is not null
        and public._hr_exit_leave_unresolved(new.employee_id) > 0 then
    raise exception 'Leave booked across or after the earlier last day is not reconciled yet. HR records the days actually taken and Finance checks them first.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.exit_leave_period_guard() from public, anon, authenticated, service_role;
drop trigger if exists exit_leave_period_guard on public.employment_periods;
create trigger exit_leave_period_guard before insert or update on public.employment_periods for each row execute function public.exit_leave_period_guard();

create or replace function public.exit_leave_old_request_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.leave_type_code = 'annual' and new.status = 'approved' and old.status is distinct from 'approved'
     and exists (select 1 from public.employment_periods p where p.employee_id = new.employee_id and p.rehired_at >= new.created_at) then
    raise exception 'This request was sent during an earlier employment period, so it cannot be approved now. Reject it; HR records any day that was actually taken through the balance change review.'
      using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function public.exit_leave_old_request_guard() from public, anon, authenticated, service_role;
-- named to run after leave_requests_period_isolation, whose message stays first while the earlier balance is held
drop trigger if exists leave_requests_zz_earlier_period on public.leave_requests;
create trigger leave_requests_zz_earlier_period before update of status on public.leave_requests for each row execute function public.exit_leave_old_request_guard();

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
  if exists (select 1 from public.leave_requests r where r.id = new.leave_request_id and r.employment_ended_on < r.end_date) then
    raise exception 'This leave is from an earlier period of employment and cannot be changed. Send a new request.' using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function public.exit_leave_change_guard() from public, anon, authenticated, service_role;
drop trigger if exists exit_leave_change_guard on public.leave_change_requests;
create trigger exit_leave_change_guard before insert on public.leave_change_requests for each row execute function public.exit_leave_change_guard();

-- Is a request's booking outside the current employment period (sent before a rehire), or already split at an exit?
create or replace function public._hr_leave_outside_period(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.leave_requests r join public.employment_periods p on p.employee_id = r.employee_id and p.rehired_at >= r.created_at where r.id = p_request_id)
      or exists (select 1 from public.exit_leave_records z where z.leave_request_id = p_request_id and z.status = 'finance_checked');
$$;
revoke all on function public._hr_leave_outside_period(uuid) from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- The settlement: the same inputs and figures, plus the unreconciled bookings
-- ------------------------------------------------------------------------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.fss_collect_base(uuid)') is null then alter function public.fss_collect(uuid) rename to fss_collect_base; end if;
  if to_regprocedure('public.fss_evaluate_base(jsonb)') is null then alter function public.fss_evaluate(jsonb) rename to fss_evaluate_base; end if;
end $$;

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
           coalesce(sum(l.amount_days) filter (where l.txn_date < v_start or l.created_at <= v_rehired or l.id = any(v_closing)), 0),
           count(*) filter (where l.txn_date < v_start or l.created_at <= v_rehired or l.id = any(v_closing))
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
revoke all on function public.fss_collect(uuid) from public, anon, authenticated, service_role;

create or replace function public.fss_evaluate(p_inputs jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v jsonb := public.fss_evaluate_base(p_inputs);
  v_open int;
begin
  select count(*) into v_open from jsonb_array_elements(coalesce(p_inputs -> 'leave' -> 'exit_bookings', '[]'::jsonb)) b where b ->> 'state' <> 'verified';
  if v_open = 0 then return v; end if;
  v := jsonb_set(v, '{leave}', (v -> 'leave') || '{"status": "withheld", "amount": null}'::jsonb);
  v := jsonb_set(v, '{unresolved}', jsonb_build_array(jsonb_build_object('code', 'exit_leave_unreconciled', 'component', 'leave', 'kind', 'blocking', 'owner', 'HR Admin, then Finance',
         'message', v_open || ' Annual Leave booking(s) across or after the last day are not reconciled, so exit leave pay and the total are withheld. A difference of 0 does not cover them. HR records the days actually taken and Finance checks the adjustment.'))
       || (v -> 'unresolved'));
  return v || '{"can_be_final": false, "total": null}'::jsonb;
end;
$$;
revoke all on function public.fss_evaluate(jsonb) from public, anon, authenticated, service_role;

-- P2: may the signed-in person book Annual Leave, or is their earlier period still waiting for HR and Finance? A yes/no about themselves only.
create or replace function public.my_annual_leave_hold()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.employment_periods p where p.employee_id = public.current_employee_id() and p.annual_balance_status = 'payment_not_tracked');
$$;
revoke all on function public.my_annual_leave_hold() from public, anon, service_role;
grant execute on function public.my_annual_leave_hold() to authenticated;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- The three replaced functions: previous bodies with one predicate each
-- ------------------------------------------------------------------------------------------------------------------------------------------
create or replace function public._hr_annual_closing_entry_ids(p_employee_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case p.annual_balance_status
             when 'reconciled' then coalesce(p.annual_reconciliation_entry_ids, '{}'::uuid[])
             when 'payment_not_tracked' then (select coalesce(array_agg(l.id), '{}'::uuid[]) from leave_ledger l
                                               where l.employee_id = p.employee_id and l.leave_type_code = 'annual' and l.created_at > p.rehired_at
                                                 and l.reference_type in ('balance_confirmation', 'balance_change_review', 'exit_leave_split'))
             else '{}'::uuid[] end
      from employment_periods p
     where p.employee_id = p_employee_id
     order by p.period_no desc limit 1), '{}'::uuid[]);
$$;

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
    and r.deleted_at is null and (p_exclude_request is null or r.id <> p_exclude_request)
    and not exists (select 1 from employment_periods p where p.employee_id = r.employee_id and p.rehired_at >= r.created_at);
  select coalesce(sum(r.total_days), 0) into v_booked
  from leave_requests r
  where r.employee_id = p_employee_id and r.leave_type_code = p_leave_type_code and r.status = 'approved' and r.end_date >= v_today
    and r.deleted_at is null and (p_exclude_request is null or r.id <> p_exclude_request)
    and not exists (select 1 from employment_periods p where p.employee_id = r.employee_id and p.rehired_at >= r.created_at);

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

create or replace function public.lbc_annual_future_detail(p_employee_id uuid, p_through date)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_country text;
  r record;
  v_ded record;
  v_n_ded int;
  v_net numeric;
  v_total numeric := 0;
  v_d date;
  v_charge numeric;
  v_sum_charge numeric;
  v_after numeric;
  v_restored numeric;
  v_restored_after numeric;
  v_rv record;
  v_why text;
begin
  select country_code into v_country from public.employees where id = p_employee_id;
  for r in
    select lr.id, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end, lr.total_days
    from public.leave_requests lr
    where lr.employee_id = p_employee_id and lr.deleted_at is null and lr.status = 'approved' and lr.leave_type_code = 'annual' and lr.end_date > p_through
      and not public._hr_leave_outside_period(lr.id)
  loop
    select -(coalesce(sum(d.amount_days), 0) + coalesce(sum((select coalesce(sum(x.amount_days), 0) from public.leave_ledger x where x.reversal_of_id = d.id)), 0)), count(*)
      into v_net, v_n_ded
    from public.leave_ledger d
    where d.employee_id = p_employee_id and d.reference_type = 'leave_request' and d.reference_id = r.id and d.entry_type = 'deduction' and d.leave_type_code = 'annual';
    if v_net is null or v_net <= 0 then continue; end if;
    if r.start_date > p_through then
      v_total := v_total + v_net;
      continue;
    end if;

    -- the request spans the date: attribute by day
    v_why := null;
    if v_n_ded <> 1 then
      v_why := 'it was charged in more than one piece';
    elsif exists (select 1 from public.comp_day_ledger c where c.reference_type = 'leave_request' and c.reference_id = r.id) then
      v_why := 'part of it was paid from Recovery Leave and the days are not recorded';
    elsif exists (select 1 from public.leave_ledger x where x.reference_type = 'leave_request' and x.reference_id = r.id and not (x.entry_type = 'deduction' and x.leave_type_code = 'annual')) then
      v_why := 'other balance entries are tied to it';
    end if;
    if v_why is null then
      select d.id, d.amount_days into v_ded from public.leave_ledger d
        where d.employee_id = p_employee_id and d.reference_type = 'leave_request' and d.reference_id = r.id and d.entry_type = 'deduction' and d.leave_type_code = 'annual';
      v_sum_charge := 0; v_after := 0;
      for v_d in select g::date from generate_series(r.start_date, r.end_date, interval '1 day') g loop
        v_charge := public.leave_expected_total_days(v_country, v_d, v_d, v_d = r.start_date and coalesce(r.half_day_start, false), v_d = r.end_date and coalesce(r.half_day_end, false));
        if v_charge is null then v_why := 'the active leave policy cannot recount its days'; exit; end if;
        v_sum_charge := v_sum_charge + v_charge;
        if v_d > p_through then v_after := v_after + v_charge; end if;
      end loop;
      if v_why is null and (v_sum_charge <> r.total_days or v_sum_charge <> -v_ded.amount_days) then v_why := 'the day counts do not add up to the days charged'; end if;
    end if;
    if v_why is null then
      v_restored_after := 0;
      for v_rv in select rv.id, rv.amount_days from public.leave_ledger rv where rv.reversal_of_id = v_ded.id loop
        select rd.local_date into v_d from public.leave_day_reviews rd where rd.ledger_entry_id = v_rv.id and rd.leave_request_id = r.id and rd.status = 'decided';
        if v_d is null then v_why := 'a restoration on it is not tied to a day'; exit; end if;
        v_charge := public.leave_expected_total_days(v_country, v_d, v_d, v_d = r.start_date and coalesce(r.half_day_start, false), v_d = r.end_date and coalesce(r.half_day_end, false));
        select coalesce(sum(rv2.amount_days), 0) into v_restored from public.leave_ledger rv2 join public.leave_day_reviews rd2 on rd2.ledger_entry_id = rv2.id
          where rv2.reversal_of_id = v_ded.id and rd2.local_date = v_d and rd2.leave_request_id = r.id;
        if v_charge is null or v_restored > v_charge then v_why := 'a restoration on it is larger than that day''s charge'; exit; end if;
        if v_d > p_through then v_restored_after := v_restored_after + v_rv.amount_days; end if;
      end loop;
    end if;
    if v_why is null and v_after - v_restored_after > v_net + 0.004 then v_why := 'the reserved days would exceed what is still charged'; end if;
    if v_why is not null then
      return jsonb_build_object('future', null, 'refuse',
        'An approved leave request (' || r.start_date::text || ' to ' || r.end_date::text || ') spans that date and its days after it cannot be counted reliably: ' || v_why
        || '. No fraction is guessed. Choose a date outside that leave, or confirm after it ends.');
    end if;
    v_total := v_total + (v_after - v_restored_after);
  end loop;
  return jsonb_build_object('future', round(v_total, 2), 'refuse', null);
end;
$$;

revoke all on function public._hr_annual_closing_entry_ids(uuid) from public, anon, authenticated;
revoke all on function public.leave_balance_position(uuid, text, numeric, uuid) from public, anon, authenticated;
revoke all on function public.lbc_annual_future_detail(uuid, date) from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- Dates outside the employment period a request was sent in no longer count. One definition: least(end_date, employment_ended_on).
-- ------------------------------------------------------------------------------------------------------------------------------------------
alter table public.leave_requests add column if not exists employment_ended_on date;
comment on column public.leave_requests.employment_ended_on is
  'Set after a rehire: the last day of the employment period the request was sent in. Dates after it do not count. Derived, never typed.';

create or replace function public.leave_effective_range(p_start date, p_end date, p_ended_on date)
returns daterange
language sql
immutable
as $$
  select case when p_ended_on < p_start then 'empty'::daterange else daterange(p_start, least(p_end, p_ended_on), '[]') end;
$$;

create or replace function public.leave_requests_effective_dates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- a request a signed-in person is sending now belongs to the current period, whatever else it says
  if tg_op = 'INSERT' and auth.uid() is not null then
    new.employment_ended_on := null;
  else
    new.employment_ended_on := (select p.end_date from public.employment_periods p where p.employee_id = new.employee_id and p.rehired_at >= new.created_at order by p.period_no limit 1);
  end if;
  return new;
end;
$$;
revoke all on function public.leave_requests_effective_dates() from public, anon, authenticated, service_role;
drop trigger if exists leave_requests_effective_dates on public.leave_requests;
create trigger leave_requests_effective_dates before insert or update on public.leave_requests for each row execute function public.leave_requests_effective_dates();

create or replace function public.exit_leave_release_dates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.leave_requests r set employment_ended_on = new.end_date
   where r.employee_id = new.employee_id and r.employment_ended_on is null and r.created_at <= new.rehired_at;
  return null;
end;
$$;
revoke all on function public.exit_leave_release_dates() from public, anon, authenticated, service_role;
drop trigger if exists exit_leave_release_dates on public.employment_periods;
create trigger exit_leave_release_dates after insert on public.employment_periods for each row execute function public.exit_leave_release_dates();

-- rehires already on record (the trigger above derives the value)
update public.leave_requests r set employment_ended_on = r.employment_ended_on
 where exists (select 1 from public.employment_periods p where p.employee_id = r.employee_id and p.rehired_at >= r.created_at)
   and r.employment_ended_on is distinct from (select p.end_date from public.employment_periods p where p.employee_id = r.employee_id and p.rehired_at >= r.created_at order by p.period_no limit 1);

-- the database still refuses two live requests of one person that share an effective date, however they are sent
alter table public.leave_requests drop constraint if exists leave_requests_no_overlap;
alter table public.leave_requests add constraint leave_requests_no_overlap
  exclude using gist (employee_id with =, public.leave_effective_range(start_date, end_date, employment_ended_on) with &&)
  where (status in ('submitted', 'pending_approval', 'approved'));

-- same body, effective last date
CREATE OR REPLACE FUNCTION public.recovery_derive_period(p_employee_id uuid, p_country_code text, p_timezone text, p_policy_version_id uuid, p_rules jsonb, p_intervals jsonb, p_as_of_us bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rest_us bigint := round((p_rules ->> 'rest_gap_hours')::numeric * 3600 * 1000000)::bigint;
  v_window_us bigint := round((p_rules ->> 'window_hours')::numeric * 3600 * 1000000)::bigint;
  v_alert_us bigint := round((p_rules ->> 'alert_work_hours')::numeric * 3600 * 1000000)::bigint;
  v_start_us bigint := (p_intervals -> 0 ->> 'start_us')::bigint;
  v_last_end_us bigint;
  v_has_open boolean := false;
  v_rest_completes_us bigint;
  v_ended boolean;
  v_iv jsonb;
  v_running_end bigint;
  v_gaps jsonb := '[]'::jsonb;
  v_windows jsonb := '{}'::jsonb;
  v_w jsonb;
  v_cursor bigint;
  v_idx int;
  v_w_start bigint;
  v_w_end bigint;
  v_piece_end bigint;
  v_piece_us bigint;
  v_cumulative bigint := 0;
  v_recorded_total bigint := 0;
  v_long_trigger bigint := null;
  v_key text;
  v_out_windows jsonb := '[]'::jsonb;
  v_rollovers jsonb := '[]'::jsonb;
  v_k int;
  v_boundary bigint;
  v_closed boolean;
  v_closed_at bigint;
  v_closed_reason text;
  v_local_date date;
  v_is_rec boolean;
  v_holiday text;
  v_class text;
  v_ent record;
  v_flags text[];
  v_allocs jsonb;
  v_cum_at_boundary bigint;
  v_win_recorded numeric;
begin
  select max((e ->> 'end_us')::bigint), coalesce(bool_or((e ->> 'open')::boolean), false)
  into v_last_end_us, v_has_open
  from jsonb_array_elements(p_intervals) e;

  v_rest_completes_us := case when v_has_open then null else v_last_end_us + v_rest_us end;
  v_ended := v_rest_completes_us is not null and v_rest_completes_us <= p_as_of_us;

  -- Clocked-out gaps inside the period (each shorter than the rest threshold).
  v_running_end := (p_intervals -> 0 ->> 'end_us')::bigint;
  for v_iv in select e from jsonb_array_elements(p_intervals) with ordinality t(e, n) where n > 1 order by n loop
    if (v_iv ->> 'start_us')::bigint > v_running_end then
      v_gaps := v_gaps || jsonb_build_object('start_us', v_running_end, 'end_us', (v_iv ->> 'start_us')::bigint);
    end if;
    v_running_end := greatest(v_running_end, (v_iv ->> 'end_us')::bigint);
  end loop;

  -- Split every interval at the 24-elapsed-hour boundaries. Each recorded
  -- microsecond lands in exactly one window; the evidence itself is untouched.
  for v_iv in select e from jsonb_array_elements(p_intervals) e loop
    v_cursor := (v_iv ->> 'start_us')::bigint;
    while v_cursor < (v_iv ->> 'end_us')::bigint loop
      v_idx := ((v_cursor - v_start_us) / v_window_us)::int + 1;
      v_w_start := v_start_us + (v_idx - 1)::bigint * v_window_us;
      v_w_end := v_w_start + v_window_us;
      v_piece_end := least((v_iv ->> 'end_us')::bigint, v_w_end);
      v_piece_us := v_piece_end - v_cursor;

      if v_long_trigger is null and v_cumulative + v_piece_us >= v_alert_us then
        v_long_trigger := v_cursor + (v_alert_us - v_cumulative);
      end if;
      v_cumulative := v_cumulative + v_piece_us;
      v_recorded_total := v_recorded_total + v_piece_us;

      v_key := v_idx::text;
      v_w := v_windows -> v_key;
      if v_w is null then
        v_w := jsonb_build_object('index', v_idx, 'start_us', v_w_start, 'end_us', v_w_end, 'recorded_us', 0, 'allocations', '[]'::jsonb);
      end if;
      v_w := jsonb_set(v_w, '{recorded_us}', to_jsonb((v_w ->> 'recorded_us')::bigint + v_piece_us));
      v_w := jsonb_set(v_w, '{allocations}', (v_w -> 'allocations') || jsonb_build_object(
        'segment_id', v_iv -> 'segment_id',
        'session_id', v_iv -> 'session_id',
        'work_mode', v_iv -> 'work_mode',
        'project_name', v_iv -> 'project_name',
        'project_lead_employee_id', v_iv -> 'project_lead_employee_id',
        'hr_closed', v_iv -> 'hr_closed',
        'recorded_by_hr', v_iv -> 'recorded_by_hr',
        'start_us', v_cursor,
        'end_us', v_piece_end,
        'us', v_piece_us
      ));
      v_windows := jsonb_set(v_windows, array[v_key], v_w, true);
      v_cursor := v_piece_end;
    end loop;
  end loop;

  -- Window by window, in order: closure, classification, entitlement, flags.
  v_cum_at_boundary := 0;
  for v_key in select k from jsonb_object_keys(v_windows) k order by k::int loop
    v_w := v_windows -> v_key;
    v_closed := false; v_closed_at := null; v_closed_reason := null;
    -- Closes at whichever comes first: its own 24 elapsed hours running out,
    -- or the period genuinely ending by a completed rest.
    if (v_w ->> 'end_us')::bigint <= p_as_of_us then
      v_closed := true; v_closed_at := (v_w ->> 'end_us')::bigint; v_closed_reason := 'elapsed_window';
    end if;
    if v_ended and (not v_closed or v_rest_completes_us < v_closed_at) then
      v_closed := true; v_closed_at := v_rest_completes_us; v_closed_reason := 'rest';
    end if;

    v_local_date := (recovery_ts((v_w ->> 'start_us')::bigint) at time zone p_timezone)::date;
    select r.is_recovery_day, r.holiday_name into v_is_rec, v_holiday from is_recovery_eligible_day(p_country_code, v_local_date) r;
    v_class := case when v_holiday is not null then 'public_holiday' when v_is_rec then 'rest_day' else 'normal_day' end;
    v_win_recorded := (v_w ->> 'recorded_us')::numeric / 1000000;
    select * into v_ent from recovery_window_entitlement(v_class, v_win_recorded, p_rules);

    v_allocs := v_w -> 'allocations';
    v_flags := '{}';
    if exists (select 1 from jsonb_array_elements(v_allocs) a where a ->> 'work_mode' = 'business_travel') then
      v_flags := array_append(v_flags, 'business_travel');
    end if;
    if (select count(distinct a ->> 'project_lead_employee_id') from jsonb_array_elements(v_allocs) a where a ->> 'project_lead_employee_id' is not null) > 1
       or (select count(distinct lower(trim(a ->> 'project_name'))) from jsonb_array_elements(v_allocs) a where nullif(trim(a ->> 'project_name'), '') is not null) > 1 then
      v_flags := array_append(v_flags, 'multiple_leads');
    end if;
    if exists (select 1 from jsonb_array_elements(v_allocs) a where (a ->> 'hr_closed')::boolean) then
      v_flags := array_append(v_flags, 'forgotten_clock_out');
    end if;
    if exists (select 1 from jsonb_array_elements(v_allocs) a where (a ->> 'recorded_by_hr')::boolean) then
      v_flags := array_append(v_flags, 'hr_recorded');
    end if;
    if (v_w ->> 'recorded_us')::bigint >= v_alert_us then
      v_flags := array_append(v_flags, 'unusual_long_work');
    end if;
    if exists (select 1 from leave_requests lr where lr.employee_id = p_employee_id and lr.status = 'approved' and lr.deleted_at is null and v_local_date between lr.start_date and least(lr.end_date, lr.employment_ended_on))
       or exists (select 1 from attendance_records ar where ar.employee_id = p_employee_id and ar.work_date = v_local_date and ar.status = 'leave') then
      v_flags := array_append(v_flags, 'leave_conflict');
    end if;
    if exists (select 1 from attendance_records ar where ar.employee_id = p_employee_id and ar.work_date = v_local_date and ar.source <> 'self_clock' and ar.status not in ('not_recorded', 'leave')) then
      v_flags := array_append(v_flags, 'manual_conflict');
    end if;

    v_out_windows := v_out_windows || (v_w || jsonb_build_object(
      'closed', v_closed,
      'closed_at_us', v_closed_at,
      'closed_reason', v_closed_reason,
      'starting_local_date', v_local_date,
      'classification', v_class,
      'holiday_name', v_holiday,
      'entitlement_days', v_ent.days,
      'band', v_ent.band,
      'review_flags', to_jsonb(v_flags),
      'hr_verification_required', v_flags && array['forgotten_clock_out', 'unusual_long_work', 'business_travel', 'multiple_leads', 'leave_conflict', 'manual_conflict']
    ));
  end loop;

  -- A rollover is a 24-elapsed-hour boundary that arrives while the period has
  -- NOT yet had a completed rest. It never counts as rest itself, and no
  -- window is manufactured after a real rest.
  v_k := 1;
  loop
    v_boundary := v_start_us + v_k::bigint * v_window_us;
    exit when v_boundary > p_as_of_us;
    exit when v_rest_completes_us is not null and v_rest_completes_us <= v_boundary;
    -- Only a boundary the work actually carries across is a rollover: work that
    -- already stopped before the boundary has nothing to roll over.
    exit when not (v_boundary < v_last_end_us or (v_has_open and v_boundary <= v_last_end_us));
    select coalesce(sum((w ->> 'recorded_us')::bigint), 0) into v_cum_at_boundary
    from jsonb_array_elements(v_out_windows) w where (w ->> 'index')::int <= v_k;
    v_rollovers := v_rollovers || jsonb_build_object('window_index', v_k, 'at_us', v_boundary, 'recorded_us', v_cum_at_boundary, 'elapsed_us', v_k::bigint * v_window_us);
    v_k := v_k + 1;
  end loop;

  return jsonb_build_object(
    'start_us', v_start_us,
    'last_work_end_us', v_last_end_us,
    'elapsed_us', v_last_end_us - v_start_us,
    'recorded_us', v_recorded_total,
    'has_open', v_has_open,
    'rest_completes_us', v_rest_completes_us,
    'ended', v_ended,
    'gaps', v_gaps,
    'long_work_trigger_us', v_long_trigger,
    'rollovers', v_rollovers,
    'windows', v_out_windows,
    'country_code', p_country_code,
    'timezone', p_timezone,
    'policy_version_id', p_policy_version_id,
    'rules', p_rules
  );
end;
$function$;

-- same body, effective last date
CREATE OR REPLACE FUNCTION public.attendance_register_for_date(p_company_id uuid, p_date date)
 RETURNS TABLE(employee_id uuid, employee_name text, country_code text, timezone text, clock_status text, attendance_status text, attendance_source text, work_modes text[], first_clock_in timestamp with time zone, last_clock_out timestamp with time zone, recorded_seconds numeric, is_provisional boolean, open_since timestamp with time zone, session_count integer, recovery_summary text, review_flags text[], open_alert_count integer, presence_conflict text, on_leave boolean, hr_recorded boolean, manual_hours numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with emps as (
    select e.id, trim(e.first_name || ' ' || e.last_name) as name, e.country_code as cc, country_timezone(e.country_code) as tz
    from employees e
    where e.company_id = p_company_id and e.deleted_at is null and e.employment_status <> 'terminated'
  ),
  seg as (
    select e.id as emp, s.work_mode, s.segment_start, s.segment_end, ses.id as session_id, ses.clock_in_at, ses.clock_out_at, ses.status as session_status, ses.recorded_by_hr
    from emps e
    join attendance_segments s on s.employee_id = e.id
    join attendance_sessions ses on ses.id = s.session_id
    where (s.segment_start at time zone e.tz)::date = p_date
  ),
  agg as (
    select emp,
      array_agg(distinct work_mode) as modes,
      min(segment_start) as first_in,
      case when bool_or(segment_end is null) then null else max(segment_end) end as last_out,
      sum(extract(epoch from (coalesce(segment_end, recovery_now()) - segment_start))) as secs,
      bool_or(segment_end is null) as provisional,
      count(distinct session_id)::int as sessions,
      bool_or(recorded_by_hr) as hr_rec
    from seg group by emp
  ),
  opn as (
    select ses.employee_id as emp, min(ses.clock_in_at) as since
    from attendance_sessions ses
    join emps e on e.id = ses.employee_id
    where ses.status = 'open' and (ses.clock_in_at at time zone e.tz)::date <= p_date
      and p_date <= (recovery_now() at time zone e.tz)::date
    group by ses.employee_id
  ),
  win as (
    select w.employee_id as emp,
      array_agg(distinct f) filter (where f is not null) as flags,
      bool_or(w.hr_verification_required and w.hr_verified_at is null) as needs_verification,
      bool_or(w.status = 'open' and w.recorded_seconds > 0) as has_open,
      bool_or(r.status = 'approved') as has_approved,
      bool_or(r.status in ('submitted', 'pending_approval')) as has_pending,
      bool_or(r.routing_issue is not null and r.status = 'submitted') as has_routing_issue,
      bool_or(w.status = 'closed' and w.entitlement_days > 0) as has_earning
    from recovery_windows w
    join emps e on e.id = w.employee_id
    left join lateral unnest(w.review_flags) f on true
    left join recovery_credit_requests r on r.recovery_window_id = w.id and r.event_type = 'window' and r.status not in ('cancelled', 'rejected')
    where w.starting_local_date = p_date
    group by w.employee_id
  ),
  alr as (
    select a.employee_id as emp, count(*)::int as n
    from recovery_alerts a join emps e on e.id = a.employee_id
    where a.status = 'open' and (a.triggered_at at time zone e.tz)::date = p_date
    group by a.employee_id
  ),
  lv as (
    select distinct lr.employee_id as emp
    from leave_requests lr
    where lr.status = 'approved' and lr.deleted_at is null and p_date between lr.start_date and least(lr.end_date, lr.employment_ended_on)
  )
  select
    e.id,
    e.name,
    e.cc,
    e.tz,
    case when opn.emp is not null then 'clocked_in' when agg.emp is not null then 'clocked_out' else 'not_started' end,
    coalesce(ar.status, case when agg.emp is not null then 'present' else 'not_recorded' end),
    ar.source,
    coalesce(agg.modes, '{}'::text[]),
    agg.first_in,
    agg.last_out,
    coalesce(agg.secs, 0)::numeric,
    coalesce(agg.provisional, false) or opn.emp is not null,
    opn.since,
    coalesce(agg.sessions, 0),
    case
      when win.emp is null then 'none'
      when win.needs_verification or win.has_routing_issue then 'needs_review'
      when win.has_approved then 'approved'
      when win.has_pending then 'awaiting_approval'
      when win.has_open then 'awaiting_closure'
      when win.has_earning then 'awaiting_approval'
      else 'none'
    end,
    coalesce(win.flags, '{}'::text[]),
    coalesce(alr.n, 0),
    ar.presence_conflict,
    (lv.emp is not null),
    coalesce(agg.hr_rec, false),
    ar.hours_worked
  from emps e
  left join agg on agg.emp = e.id
  left join opn on opn.emp = e.id
  left join win on win.emp = e.id
  left join alr on alr.emp = e.id
  left join lv on lv.emp = e.id
  left join attendance_records ar on ar.employee_id = e.id and ar.work_date = p_date
  order by e.name;
$function$;

-- same body, effective last date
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
$function$;

-- same body, effective last date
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

-- same body, effective last date
CREATE OR REPLACE FUNCTION public.manager_confirm_leave_day_work(p_request_id uuid, p_local_date date, p_confirmed_days numeric, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if lr.status <> 'approved' or p_local_date is null or p_local_date < lr.start_date or p_local_date > least(lr.end_date, lr.employment_ended_on) then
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
$function$;

-- same body, effective last date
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
      and not (d.local_date = lr.start_date and lr.half_day_start) and not (d.local_date = lr.end_date and lr.half_day_end)
      and e.id is distinct from public.current_employee_id() and public.is_manager_of(e.id)
      and w.secs > 0
    limit 200
  ) x;
  return v_rows;
end;
$function$;

-- same body, effective last date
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
      select lr.id, lr.leave_type_code, lr.start_date, least(lr.end_date, lr.employment_ended_on) as end_date, lr.half_day_start, lr.half_day_end and least(lr.end_date, lr.employment_ended_on) = lr.end_date as half_day_end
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

-- same body, effective last date
CREATE OR REPLACE FUNCTION public.request_leave_change(p_request_id uuid, p_kind text, p_reason text DEFAULT NULL::text, p_new_start_date date DEFAULT NULL::date, p_new_end_date date DEFAULT NULL::date, p_new_half_day_start boolean DEFAULT NULL::boolean, p_new_half_day_end boolean DEFAULT NULL::boolean, p_unused_days numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
      and public.leave_effective_range(o.start_date, o.end_date, o.employment_ended_on) && daterange(p_new_start_date, p_new_end_date, '[]')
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
$function$;

-- same body, effective last date
CREATE OR REPLACE FUNCTION public.hr_exit_impact(p_employee_id uuid, p_last_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  emp employees%rowtype;
  v_tz text;
  v_today date;
  v_day date;
  x employment_exits%rowtype;
  v_equipment integer := null;
begin
  emp := _hr_exit_assert(p_employee_id, false);
  v_tz := hr_business_time_zone(emp.country_code);
  v_today := hr_business_date(emp.country_code, now());
  select * into x from employment_exits where employee_id = emp.id and status in ('scheduled', 'effective') and closed_by_rehire_at is null;
  v_day := coalesce(p_last_day, x.last_day, emp.termination_date, v_today);
  if to_regclass('public.inv_units') is not null then
    execute 'select count(*)::int from inv_units u where u.employee_id = $1 and u.custody_kind = ''employee'' and u.lifecycle <> ''retired''' into v_equipment using emp.id;
  end if;
  return jsonb_build_object(
    'employee', jsonb_build_object('id', emp.id, 'status', emp.employment_status, 'hire_date', emp.hire_date, 'termination_date', emp.termination_date, 'country_code', emp.country_code),
    'time_zone', v_tz, 'local_today', v_today, 'last_day', v_day,
    'takes_effect_on', v_day + 1, 'takes_effect_now', v_today > v_day,
    'default_access_cutoff_at', ((v_day + 1)::timestamp at time zone v_tz),
    'open_exit', case when x.id is null then null else _hr_exit_json(x) end,
    'recovery_days_to_forfeit', greatest((select coalesce(sum(days), 0) from comp_day_ledger where employee_id = emp.id), 0),
    'annual_leave_balance', (select coalesce(sum(amount_days), 0) from leave_ledger where employee_id = emp.id and leave_type_code = 'annual'),
    'leave_after_last_day', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'leave_type_code', r.leave_type_code, 'start_date', r.start_date, 'end_date', r.end_date, 'total_days', r.total_days, 'status', r.status) order by r.start_date)
        from leave_requests r
       where r.employee_id = emp.id and r.deleted_at is null and r.status in ('submitted', 'pending_approval', 'approved') and least(r.end_date, r.employment_ended_on) > v_day and least(r.end_date, r.employment_ended_on) >= r.start_date), '[]'::jsonb),
    'assets_outstanding', coalesce((
      select jsonb_agg(jsonb_build_object('asset_tag', a.asset_tag, 'category', a.category, 'issued_date', aa.issued_date) order by aa.issued_date, a.asset_tag)
        from asset_assignments aa join assets a on a.id = aa.asset_id where aa.employee_id = emp.id and aa.returned_date is null), '[]'::jsonb),
    'equipment_held', v_equipment,
    'account', case when emp.user_id is null then jsonb_build_object('linked', false)
      else (select jsonb_build_object('linked', true, 'status', p.account_status::text, 'active', p.is_active) from profiles p where p.id = emp.user_id) end,
    'access_blockers', case when emp.user_id is null then '[]'::jsonb else to_jsonb(account_deactivation_blockers(emp.user_id)) end,
    'roles', case when emp.user_id is null then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('role', ur.role::text, 'company', co.legal_name) order by ur.role::text, co.legal_name nulls first)
        from user_roles ur left join companies co on co.id = ur.company_id where ur.user_id = emp.user_id and ur.revoked_at is null), '[]'::jsonb) end,
    'pending_approvals', case when emp.user_id is null then 0 else (select count(*)::int from approvals a where a.approver_id = emp.user_id and a.decision = 'pending') end,
    'direct_reports', (select count(*)::int from employees r where r.manager_id = emp.id and r.deleted_at is null and r.employment_status <> 'terminated'),
    'scheduled_changes', (select count(*)::int from employee_career_events ev where ev.employee_id = emp.id and ev.applied_at is null and ev.dismissed_at is null)
  );
end;
$function$;

-- ------------------------------------------------------------------------------------------------------------------------------------------
-- Rehires already on record with a zero earlier balance (status 'none') and an open booking from before the rehire: the same hold a new
-- rehire gets. Reconciled periods are never touched. HR and Finance release it the usual way: record, check, confirm, reconcile.
-- ------------------------------------------------------------------------------------------------------------------------------------------
update public.employment_periods p set annual_balance_status = 'payment_not_tracked'
 where p.annual_balance_status = 'none'
   and p.period_no = (select max(q.period_no) from public.employment_periods q where q.employee_id = p.employee_id)
   and exists (select 1 from jsonb_array_elements(public._hr_exit_leave_rows(p.employee_id)) x
                 join public.leave_requests lr on lr.id = (x ->> 'request_id')::uuid
                where x ->> 'state' <> 'verified' and lr.created_at <= p.rehired_at);
