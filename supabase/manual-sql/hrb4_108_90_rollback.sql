-- RECOVERY for 20270126002000_hr_employment_lifecycle.sql (row 108). CHANGES THE DATABASE. Only for backing the file out BEFORE anyone has used it.
-- It refuses, changing nothing, once any case, return report, separated balance, Recovery allocation or pay review exists: those are real decisions and
-- holds, and the way forward is then a new migration (see docs/launch-refinement-install-order.md, row 108). No record is deleted by this file;
-- the added columns and the empty tables stay. Roll this back before row 105, never after it.
-- ORDER: rows 111, 110 and 109 are backed out first, in that order. This file refuses while any of them is still installed, because it would overwrite definitions they rely on. STOP AT THE FIRST
-- REFUSAL of any back-out file: once a row has been used, the way forward is a new migration, never the next file.
begin;
do $$
declare v_later text;
begin
  -- Markers that each later row creates and its own back-out drops (empty tables and added columns stay after a valid back-out, so they are not used here).
  select string_agg(distinct m.row_no, ', ' order by m.row_no) into v_later
    from (values ('109', 'ic_register'), ('109', '_ic_apply'), ('110', 'ic_entitlement_exceptions'), ('110', '_ic_payroll_facts'), ('110', 'lc_state_old_balance'), ('111', 'rpt_report'), ('111', 'payroll_release_statements')) m(row_no, fname)
    join pg_proc p on p.proname = m.fname and p.pronamespace = 'public'::regnamespace;
  if v_later is not null then
    raise exception 'Row 108 cannot be backed out while row % is installed. Nothing was changed. Back out 111, then 110, then 109, and stop at the first refusal: if one refuses, fix forward with a new migration.', v_later;
  end if;
  if exists (select 1 from public.employment_cases) or exists (select 1 from public.leave_late_pay_reviews)
     or exists (select 1 from public.leave_change_requests where return_first_day is not null) or exists (select 1 from public.leave_requests where returned_last_day is not null)
     or exists (select 1 from public.employment_periods where balance_separated_at is not null) or exists (select 1 from public.exit_leave_records where restore_recovery_days <> 0)
     or exists (select 1 from public.leave_return_hour_notes) or exists (select 1 from public.leave_requests where returned_half) then
    raise exception 'Row 108 has records that depend on it, so it cannot be backed out. Nothing was changed. Fix forward with a new migration.';
  end if;
end $$;
drop trigger if exists employment_contract_terms on public.employment_contracts;
drop trigger if exists employment_exit_case_gate on public.employment_exits;
drop trigger if exists employment_exit_case_link on public.employment_exits;
drop trigger if exists lc_pay_review_hold on public.payroll_export_runs;
drop trigger if exists zz_lc_separate_on_rehire on public.employment_periods;
drop trigger if exists employment_contract_changed on public.employment_contracts;
drop trigger if exists lc_return_closed on public.leave_change_requests;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_lc_case_manager', '_lc_contract_stands', '_lc_event', '_lc_figure_unclear', '_lc_flag_pay', '_lc_founder', '_lc_hr_users', '_lc_lock', '_lc_manager_users', '_lc_month_run', '_lc_not_ready', '_lc_notify', '_lc_open', '_lc_roles', '_lc_separate', '_lc_tell_executives', '_lc_terms_key', 'employment_contract_changed', 'employment_contract_terms', 'employment_exit_case_gate', 'employment_exit_case_link', 'lc_cases', 'lc_close', 'lc_decide_termination', 'lc_decide_withdrawal', 'lc_employee_answer', 'lc_history_guard', 'lc_initiate_termination', 'lc_mark_handover', 'lc_open_non_renewal', 'lc_pay_review_hold', 'lc_pay_review_list', 'lc_record_communication', 'lc_record_external_resignation', 'lc_record_pay_review', 'lc_record_return_hours', 'lc_report_return', 'lc_request_withdrawal', 'lc_respond', 'lc_return_closed', 'lc_return_queue', 'lc_save_terms', 'lc_schedule', 'lc_separate_old_balance', 'lc_separate_on_rehire', 'lc_set_cover', 'lc_submit_for_approval', 'lc_submit_resignation', 'lc_verify_return') and p.proname <> 'lc_history_guard' loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;
drop function if exists public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text, numeric);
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
  if exists (select 1 from employment_periods p where p.employee_id = new.employee_id and p.annual_balance_status = 'payment_not_tracked') then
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
  select exists (select 1 from public.employment_periods p where p.employee_id = public.current_employee_id() and p.annual_balance_status = 'payment_not_tracked');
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
  v_conf uuid;
  v_conf_by uuid;
  v_entries uuid[];
  v_closing numeric;
  v_carried numeric;
begin
  select employee_id into v_employee from employment_periods where id = p_period_id;
  perform _hr_exit_assert(v_employee, true);
  v_note := _hr_exit_reason(p_note);
  select * into p from employment_periods where id = p_period_id for update;
  if p.annual_balance_status = 'reconciled' then return jsonb_build_object('status', 'reconciled', 'replayed', true); end if;
  if p.annual_balance_status <> 'payment_not_tracked' then raise exception 'There is no earlier Annual Leave balance to reconcile for this period.' using errcode = '22023'; end if;
  select id, created_by into v_conf, v_conf_by from leave_balance_confirmations
   where employee_id = p.employee_id and leave_kind = 'annual' and status = 'current' and outcome = 'confirmed' and created_at > p.rehired_at and confirmed_through >= p.rehire_start_date;
  if v_conf is null then
    raise exception 'Confirm this person''s Annual Leave balance for the new period first (Leave tab, Confirm leave balances, dated on or after the new start date). Then record the reconciliation here.' using errcode = '22023';
  end if;
  -- ADDED (round 2). What HR's corrections since the rehire did to the earlier period's days: the entries are recorded on the period (they close it), and whatever is left of
  -- the earlier balance is a TRANSFER into the new period. A transfer is never one person's decision: the HR Admin who confirmed the balance cannot also record the reconciliation.
  -- (When the whole earlier balance was removed, the confirmation itself already needed a second reviewer: 20270126000600, lbc_independent_review_guard.)
  v_entries := _hr_annual_closing_entry_ids(p.employee_id);
  select coalesce(sum(l.amount_days), 0) into v_closing from leave_ledger l where l.id = any(v_entries);
  v_carried := p.annual_balance_at_rehire + v_closing;
  if v_carried <> 0 and v_conf_by = auth.uid() then
    raise exception '% day(s) of the earlier period''s Annual Leave would carry into the new period. A different HR Admin from the one who confirmed the balance must record this reconciliation.', trim_scale(v_carried)
      using errcode = '42501';
  end if;
  update employment_periods set annual_balance_status = 'reconciled', annual_reconciled_at = now(), annual_reconciled_by = auth.uid(), annual_reconciliation_note = v_note,
         annual_reconciliation_confirmation_id = v_conf, annual_reconciliation_entry_ids = v_entries, annual_carried_days = v_carried where id = p.id;
  return jsonb_build_object('status', 'reconciled', 'replayed', false, 'carried_days', v_carried, 'closing_entries', coalesce(array_length(v_entries, 1), 0));
end;
$$;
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
drop function if exists public.leave_effective_half_end(public.leave_requests);
revoke all on function public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text) from public, anon, service_role;
grant execute on function public.exit_leave_record(uuid, uuid, numeric, text, date, numeric, uuid, text) to authenticated;
commit;
