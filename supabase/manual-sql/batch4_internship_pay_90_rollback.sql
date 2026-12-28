-- RECOVERY for 20270126002200_hr_internship_payroll_leave_and_balance_figure.sql (row 110). CHANGES THE DATABASE. Only for backing the file out BEFORE anyone has used it.
-- Restores the payroll, leave and older-balance functions of row 108/109. It refuses, changing nothing, once it has been used; the way forward is then a new migration. Added columns and empty tables stay; no record is deleted.
-- Back out in the order 111, 110, 109, and remove the matching web build first.
begin;
do $$
begin
  if to_regclass('public.payroll_statement_releases') is not null and to_regprocedure('public.rpt_options()') is not null or exists (select 1 from public.internship_terms) or exists (select 1 from public.employment_periods where annual_balance_before is not null) then
    raise exception 'Row 110 cannot be backed out: something depends on it. Nothing was changed. Fix forward with a new migration.';
  end if;
end $$;
drop trigger if exists ic_split_withdraw on public.payroll_run_inclusions;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_ic_entitlement_start', 'ic_entitlement_exceptions', '_ic_payroll_facts', 'payroll_decide_conversion_split', 'ic_split_withdraw', 'lc_state_old_balance') loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;
-- lbc_entitlement_to_date: as last defined in 20270123000900_leave_balance_confirmation.sql
create or replace function public.lbc_entitlement_to_date(p_employee uuid, p_asof date)
returns numeric
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  e public.employees%rowtype;
  v_months int;
  v_years int;
  v_total numeric;
  v_part numeric;
  v_y int;
begin
  select * into e from public.employees where id = p_employee;
  if e.id is null then return null; end if;
  if e.country_code not in ('AE', 'SA', 'PL') then return null; end if;
  if p_asof < e.hire_date then return 0; end if;
  v_months := public.lbc_completed_months(e.hire_date, p_asof);
  v_years := v_months / 12;
  if e.country_code = 'AE' then
    if v_months >= 12 then return v_years * 30; end if;
    if v_months >= 6 then return v_months * 2; end if;
    return 0;
  elsif e.country_code = 'SA' then
    return least(v_years, 5) * 21 + greatest(0, v_years - 5) * 30;
  end if;
  v_total := public.lbc_pl_period_days(e.id, e.hire_date, make_date(extract(year from e.hire_date)::int, 12, 1));
  if v_total is null then return null; end if;
  for v_y in extract(year from e.hire_date)::int + 1 .. extract(year from p_asof)::int loop
    v_part := public.lbc_pl_period_days(e.id, make_date(v_y, 1, 1), make_date(v_y, 12, 1));
    if v_part is null then return null; end if;
    v_total := v_total + v_part;
  end loop;
  return v_total;
end;
$$;
revoke all on function public.lbc_entitlement_to_date(uuid, date) from public, anon, authenticated;

-- payroll_run_inclusion_facts: as last defined in 20270126000800_hr_settlement_payroll_claims.sql
create or replace function public.payroll_run_inclusion_facts(p_run_id uuid)
returns setof public.payroll_run_inclusions language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_run payroll_export_runs%rowtype;
  v_start date;
  v_end date;
  e record;
  c_end compensation_details%rowtype;
  c_start compensation_details%rowtype;
  c_cur compensation_details%rowtype;
  v_reasons text[];
  v_notes text[];
  v_outcome text;
  v_basis jsonb;
  v_other numeric;
  v_old payroll_run_inclusions%rowtype;
  v_row payroll_run_inclusions%rowtype;
  v_exits boolean := to_regclass('public.employment_exits') is not null;
  v_exit_day date;
  v_change_day date;
  v_hand boolean;
  v_pay jsonb;
  v_pay_start jsonb;
  v_excl constant text[] := array['record_removed', 'left_before_period', 'not_yet_joined', 'no_pay_record', 'no_pay_record_for_period'];
begin
  select * into v_run from payroll_export_runs where id = p_run_id;
  if not found then
    return;
  end if;
  v_start := make_date(v_run.period_year, v_run.period_month, 1);
  v_end := (v_start + interval '1 month - 1 day')::date;

  for e in select * from employees where company_id = v_run.company_id order by id loop
    v_reasons := '{}'; v_notes := '{}'; c_end := null; c_start := null; c_cur := null; v_other := null; v_exit_day := null; v_change_day := null; v_hand := false; v_old := null;
    select * into c_end from compensation_details where employee_id = e.id and effective_from <= v_end order by effective_from desc, created_at desc limit 1;
    select * into c_start from compensation_details where employee_id = e.id and effective_from <= v_start order by effective_from desc, created_at desc limit 1;
    select * into c_cur from compensation_details where employee_id = e.id and is_current order by effective_from desc, created_at desc limit 1;

    -- Exclusions: facts that mean no salary line belongs on this run at all.
    if e.deleted_at is not null then v_reasons := array_append(v_reasons, 'record_removed'); end if;
    if e.employment_status = 'terminated' and e.termination_date is not null and e.termination_date < v_start then v_reasons := array_append(v_reasons, 'left_before_period'); end if;
    if e.hire_date > v_end then v_reasons := array_append(v_reasons, 'not_yet_joined'); end if;
    if not exists (select 1 from compensation_details where employee_id = e.id) then
      v_reasons := array_append(v_reasons, 'no_pay_record');
    elsif c_end.id is null then
      v_reasons := array_append(v_reasons, 'no_pay_record_for_period');
    end if;

    -- Review cases: an amount would need a rule that is not defined (proration, pay while On leave or Suspended, ...). Nothing is computed.
    if e.hire_date > v_start and e.hire_date <= v_end then v_reasons := array_append(v_reasons, 'joined_during_period'); end if;
    if e.employment_status = 'terminated' then
      if e.termination_date is null then v_reasons := array_append(v_reasons, 'termination_date_missing');
      elsif e.termination_date between v_start and v_end then v_reasons := array_append(v_reasons, 'left_during_period');
      elsif e.termination_date > v_end then v_reasons := array_append(v_reasons, 'left_after_period');
      end if;
    elsif e.employment_status = 'on_leave' then v_reasons := array_append(v_reasons, 'on_leave');
    elsif e.employment_status = 'suspended' then v_reasons := array_append(v_reasons, 'suspended');
    end if;
    -- ROUND 2: an exit recorded for a last day up to the period end that has not taken effect yet (the person still reads as employed).
    if v_exits and e.employment_status <> 'terminated' then
      execute 'select min(x.last_day) from public.employment_exits x where x.employee_id = $1 and x.status = ''scheduled'' and x.closed_by_rehire_at is null and x.last_day <= $2'
        into v_exit_day using e.id, v_end;
      if v_exit_day is not null then
        v_reasons := array_append(v_reasons, case when v_exit_day < v_start then 'exit_scheduled_before_period' else 'exit_scheduled_during_period' end);
      end if;
    end if;
    if c_end.id is not null then
      if c_start.id is distinct from c_end.id then v_reasons := array_append(v_reasons, 'pay_changed_during_period'); end if;
      if c_cur.id is not null and c_cur.effective_from <= v_end and c_cur.id <> c_end.id then v_reasons := array_append(v_reasons, 'pay_history_unclear'); end if;
      if c_end.base_salary is null or c_end.base_salary <= 0 then v_reasons := array_append(v_reasons, 'basic_pay_not_positive'); end if;
      if c_end.allowances->>'other' is not null then v_other := (c_end.allowances->>'other')::numeric; end if;
    end if;
    -- ROUND 2: a pay change dated up to the period end that is recorded and not in force yet (scheduled, or held for HR review).
    select min(c.effective_date) into v_change_day from employee_career_events c
     where c.employee_id = e.id and c.new_base_salary is not null and c.applied_at is null and c.dismissed_at is null and c.effective_date <= v_end;
    if v_change_day is not null then v_reasons := array_append(v_reasons, 'pay_change_scheduled_not_applied'); end if;
    if e.user_id is null then v_notes := array_append(v_notes, 'no_linked_account'); end if;

    -- ROUND 2: a hand-entered pay line that is older than a change of the pay record (only where nothing else makes this a review case).
    select * into v_old from payroll_run_inclusions i where i.run_id = p_run_id and i.employee_id = e.id;
    if cardinality(v_reasons) = 0 and v_old.run_id is not null
       and exists (select 1 from payroll_export_lines m where m.run_id = p_run_id and m.employee_id = e.id and m.is_manual and m.component_code in ('basic_salary', 'other_allowance'))
       and ('hand_entered_pay_before_pay_change' = any(v_old.reason_codes)
            or (v_old.outcome = 'included' and (v_old.salary_amount, v_old.allowance_other, v_old.currency) is distinct from (c_end.base_salary::numeric(14,2), v_other::numeric(14,2), c_end.currency))) then
      v_hand := true;
      v_reasons := array['hand_entered_pay_before_pay_change'];
    end if;

    v_outcome := case when v_reasons && v_excl then 'excluded' when cardinality(v_reasons) > 0 then 'needs_review' else 'included' end;
    if v_outcome = 'included' then v_reasons := array['in_force_whole_period']; end if;

    v_pay := case when c_end.id is null then null else jsonb_build_object('effective_from', c_end.effective_from, 'basic_salary', c_end.base_salary, 'other_allowance', v_other, 'currency', c_end.currency) end;
    v_pay_start := case when c_start.id is null or c_start.id is not distinct from c_end.id then null else
        jsonb_build_object('effective_from', c_start.effective_from, 'basic_salary', c_start.base_salary,
                           'other_allowance', case when c_start.allowances->>'other' is not null then (c_start.allowances->>'other')::numeric end, 'currency', c_start.currency) end;
    v_basis := jsonb_strip_nulls(jsonb_build_object(
      'period_start', v_start, 'period_end', v_end,
      'employment_status', e.employment_status, 'hire_date', e.hire_date, 'termination_date', e.termination_date,
      'pay', v_pay,
      'pay_at_period_start', v_pay_start,
      'current_pay_effective_from', case when 'pay_history_unclear' = any(v_reasons) then c_cur.effective_from end,
      'scheduled_last_day', v_exit_day,
      'scheduled_pay_change_from', v_change_day,
      'pay_when_entered_by_hand', case when v_hand then coalesce(v_old.basis->'pay_when_entered_by_hand',
        jsonb_build_object('basic_salary', v_old.salary_amount, 'other_allowance', v_old.allowance_other, 'currency', v_old.currency)) end));

    v_row := null;
    v_row.run_id := p_run_id;
    v_row.employee_id := e.id;
    v_row.employee_number := e.employee_number;
    v_row.employee_name := btrim(e.first_name || ' ' || e.last_name);
    v_row.outcome := v_outcome;
    v_row.reason_codes := v_reasons;
    v_row.notes := v_notes;
    v_row.basis := v_basis;
    v_row.compensation_id := c_end.id;
    v_row.salary_amount := c_end.base_salary;
    v_row.allowance_other := v_other;
    v_row.currency := c_end.currency;
    v_row.period_facts := jsonb_strip_nulls(jsonb_build_object(
      'record_removed', case when e.deleted_at is not null then true end,
      'hire_date', e.hire_date,
      'left_on', case when e.employment_status = 'terminated' and (e.termination_date is null or e.termination_date <= v_end) then coalesce(e.termination_date::text, 'date missing') end,
      'scheduled_last_day', v_exit_day,
      'scheduled_pay_change_from', v_change_day,
      'pay', v_pay,
      'pay_at_period_start', v_pay_start,
      'pay_history_unclear', case when 'pay_history_unclear' = any(v_reasons) then true end,
      'hand_entered_pay_before_pay_change', case when v_hand then true end));
    return next v_row;
  end loop;
  return;
end;
$$;
revoke all on function public.payroll_run_inclusion_facts(uuid) from public, anon, authenticated;

-- payroll_reconciliation_export: as last defined in 20270126000900_hr_policy_closeout.sql
create or replace function public.payroll_reconciliation_export(p_run_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run payroll_export_runs%rowtype;
  v_version integer;
  v_rows jsonb;
  v_lines integer;
  v_excluded integer;
  v_at timestamptz := now();
  v_fin record;
  v_name text;
begin
  if auth.uid() is null or not public.pay_session_active() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into v_run from payroll_export_runs where id = p_run_id for update;
  if not found or not public.payroll_reconciliation_download_allowed(v_run.company_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if v_run.status <> 'approved' then
    raise exception 'A reconciliation file exists only for an approved or sent payroll run. This run is %.', replace(v_run.status::text, '_', ' ') using errcode = '23514';
  end if;
  -- (Payroll and late leave, Q12) An approved run that is not sent yet is not released for payment while a leave request still asks
  -- Finance about its month. Once the run is sent its history is locked and its file stays available.
  if v_run.sent_at is null and public.leave_payroll_open_finance_reviews(v_run.company_id, v_run.period_year, v_run.period_month) > 0 then
    raise exception 'The reconciliation file for this month is on hold: a leave request for this month is still waiting for a Finance review. Decide it in Approvals first. Nothing was changed.' using errcode = '23514', hint = 'leave_review_waiting';
  end if;

  if v_run.sent_at is null and public.leave_pay_findings_holding(v_run.company_id, v_run.period_year, v_run.period_month) > 0 then
    raise exception 'The reconciliation file for this month is on hold: Finance recorded a leave pay difference for it that is not settled. Open Approvals, "Leave pay differences", to see it. Nothing was changed.' using errcode = '23514', hint = 'leave_pay_difference';
  end if;

  select coalesce(jsonb_agg(x.row order by x.sort_name, x.employee_id, x.sort_kind, x.line_id), '[]'::jsonb), count(*) filter (where x.sort_kind = 0), count(*) filter (where x.sort_kind = 1)
    into v_rows, v_lines, v_excluded
  from (
    select coalesce(i.employee_name, btrim(e.first_name || ' ' || e.last_name), '') as sort_name, l.employee_id, 0 as sort_kind, l.id as line_id,
           jsonb_build_object(
             'employee_number', coalesce(i.employee_number, e.employee_number),
             'employee_name', coalesce(i.employee_name, btrim(e.first_name || ' ' || e.last_name)),
             'line_type', l.component_code,
             'description', l.label,
             -- A leave-encashment line generated from the leave record holds DAYS, not money: no amount and no currency are given for it.
             'amount', case when l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger' then null else l.amount end,
             'currency', case when l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger' then null else l.currency end,
             'quantity_days', case when (l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger') and not l.is_manual then l.amount end,
             'entered_by_hand', l.is_manual,
             'source', case l.source_reference_type when 'leave_pay_adjustment' then 'leave pay difference carried from an earlier period' when 'reimbursement_claim' then 'approved claim' when 'leave_ledger' then 'leave record' end,
             'original_period', (select to_char(make_date(a.original_period_year, a.original_period_month, 1), 'YYYY-MM') from leave_payroll_adjustments a
                                  where l.source_reference_type = 'leave_pay_adjustment' and a.id = l.source_reference_id),
             'source_request', (select a.leave_request_id from leave_payroll_adjustments a where l.source_reference_type = 'leave_pay_adjustment' and a.id = l.source_reference_id),
             'entered_by', (select p.full_name from profiles p where p.id = l.created_by),
             'outcome', coalesce(i.outcome, 'not_recorded'),
             'reason_codes', coalesce(to_jsonb(i.reason_codes), '[]'::jsonb),
             'notes', coalesce(to_jsonb(i.notes), '[]'::jsonb),
             'basis', coalesce(i.basis, '{}'::jsonb),
             'review_decision', i.decision, 'review_reason', i.decision_reason,
             'review_decided_by', (select p.full_name from profiles p where p.id = i.decided_by), 'review_decided_at', i.decided_at) as row
    from payroll_export_lines l
    left join employees e on e.id = l.employee_id
    left join payroll_run_inclusions i on i.run_id = l.run_id and i.employee_id = l.employee_id
    where l.run_id = p_run_id
    union all
    select coalesce(i.employee_name, ''), i.employee_id, 1, null,
           jsonb_build_object(
             'employee_number', i.employee_number, 'employee_name', i.employee_name, 'line_type', null, 'description', null, 'amount', null, 'currency', null,
             'quantity_days', null, 'entered_by_hand', null, 'source', null, 'original_period', null, 'source_request', null, 'entered_by', null,
             'outcome', case when i.outcome = 'needs_review' then 'no_salary_line_after_review' else i.outcome end,
             'reason_codes', to_jsonb(i.reason_codes), 'notes', to_jsonb(i.notes), 'basis', i.basis,
             'review_decision', i.decision, 'review_reason', i.decision_reason,
             'review_decided_by', (select p.full_name from profiles p where p.id = i.decided_by), 'review_decided_at', i.decided_at)
    from payroll_run_inclusions i
    where i.run_id = p_run_id and not exists (select 1 from payroll_export_lines l where l.run_id = p_run_id and l.employee_id = i.employee_id)
  ) x;

  select coalesce(max(version), 0) + 1 into v_version from payroll_run_exports where run_id = p_run_id;
  insert into payroll_run_exports (run_id, company_id, version, run_state, line_count, exclusion_count, exported_by, exported_at)
  values (p_run_id, v_run.company_id, v_version, case when v_run.sent_at is not null then 'sent' else 'approved' end, v_lines, v_excluded, auth.uid(), v_at);

  select a.approver_id, a.decided_at into v_fin from approvals a
   where a.entity_type = 'payroll_export_run' and a.entity_id = p_run_id and a.decision = 'approved' and a.step_order = 1;   -- the Finance check; the person who decided it is the person on the step
  select p.full_name into v_name from profiles p where p.id = auth.uid();

  return jsonb_build_object(
    'file_format', 'reconciliation-csv-1',
    'version', v_version,
    'exported_at', v_at,
    'exported_by', v_name,
    'company', (select c.legal_name from companies c where c.id = v_run.company_id),
    'run', jsonb_build_object(
      'id', v_run.id, 'period_month', v_run.period_month, 'period_year', v_run.period_year,
      'state', case when v_run.sent_at is not null then 'sent' else 'approved' end,
      'prepared_by', (select p.full_name from profiles p where p.id = v_run.generated_by), 'prepared_at', v_run.generated_at,
      'submitted_by', (select p.full_name from profiles p where p.id = v_run.submitted_by), 'submitted_at', v_run.submitted_at,
      'finance_approver', (select p.full_name from profiles p where p.id = v_fin.approver_id), 'finance_approved_at', v_fin.decided_at,
      'executive_authoriser', (select p.full_name from profiles p where p.id = v_run.authorized_by), 'authorised_at', v_run.authorized_at,
      'marked_sent_at', v_run.sent_at, 'marked_sent_by', (select p.full_name from profiles p where p.id = v_run.sent_by)),
    'rows', v_rows);
end;
$$;
revoke all on function public.payroll_reconciliation_export(uuid) from public, anon;
grant execute on function public.payroll_reconciliation_export(uuid) to authenticated;

-- _lc_separate: as last defined in 20270126002000_hr_employment_lifecycle.sql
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

-- lc_separate_old_balance: as last defined in 20270126002000_hr_employment_lifecycle.sql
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
commit;
