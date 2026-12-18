-- Round 2 targeted: HOLD payroll runs that contain an AUTOMATIC leave-encashment line.
-- generate_payroll_export_lines (20261022000000:167) stores leave_ledger.amount_days as payroll_export_lines.amount (3 days -> "AED 3"). Owner decision (temporary): days are never money.
-- A run is AFFECTED when it has at least one line with component_code = 'leave_encashment' OR source_reference_type = 'leave_ledger' (the run's own stored data; manual codes offered by the UI never include leave_encashment).
-- While affected, a signed-in session cannot: move the run to submitted / pending_approval / approved, set sent_at, or record a POSITIVE decision on its payroll approval step (both steps).
-- The automatic line itself cannot be deleted or moved to another run by a signed-in session while its leave entry is unresolved (otherwise deleting it would clear the hold). Rejection, editing other lines, deleting the whole draft and re-generation stay available. Trusted no-JWT contexts (auth.uid() is null: superuser, cron, SQL editor) are unconstrained.
-- decide_leave_approval is NOT edited: the approvals trigger raises inside its transaction, so the whole decision (approvals row, run status) rolls back and leaves no partial record.
-- Fail closed: any error while evaluating propagates and aborts the statement. Additive, idempotent, one transaction. ROLLBACK: supabase/manual-sql/r2hold_90_rollback.sql
begin;

create or replace function public.payroll_run_has_auto_encashment(p_run_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.payroll_export_lines l
    where l.run_id = p_run_id
      and (l.component_code = 'leave_encashment' or l.source_reference_type = 'leave_ledger')
  );
$$;
revoke all on function public.payroll_run_has_auto_encashment(uuid) from public, anon, authenticated;

-- A leave encashment can be recorded AFTER a draft was generated, so the run has no line for it yet. "Missing" = an entry the generator itself would add to THIS run: same company (employee's company),
-- entry_type 'encashment', txn_date inside the run's month, the employee has a current compensation row, and no payroll line (in any run) already points at it. Returns only true/false.
create or replace function public.payroll_run_has_missing_encashment(p_run_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.payroll_export_runs r
    join public.employees e on e.company_id = r.company_id
    join public.leave_ledger l on l.employee_id = e.id
    join public.compensation_details comp on comp.employee_id = e.id and comp.is_current = true
    where r.id = p_run_id
      and l.entry_type = 'encashment'
      and l.txn_date between make_date(r.period_year, r.period_month, 1) and (make_date(r.period_year, r.period_month, 1) + interval '1 month - 1 day')::date
      and not exists (select 1 from public.payroll_export_lines pl where pl.source_reference_type = 'leave_ledger' and pl.source_reference_id = l.id)
  );
$$;
revoke all on function public.payroll_run_has_missing_encashment(uuid) from public, anon, authenticated;

create or replace function public.payroll_encashment_hold_run_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;   -- trusted no-JWT context
  end if;
  if (tg_op = 'INSERT' and (new.status in ('submitted', 'pending_approval', 'approved') or new.sent_at is not null))
     or (tg_op = 'UPDATE' and (
          (new.status is distinct from old.status and new.status in ('submitted', 'pending_approval', 'approved'))
          or (new.sent_at is distinct from old.sent_at and new.sent_at is not null)))
  then
    if tg_op = 'UPDATE' and public.payroll_run_has_auto_encashment(new.id) then
      raise exception 'This payroll run is on hold: it contains leave encashment recorded in days, and an approved monetary basis for leave encashment is pending. It cannot be submitted, approved or marked as sent yet; it can still be rejected.' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and public.payroll_run_has_missing_encashment(new.id) then
      if old.status = 'draft' then
        raise exception 'This payroll run is on hold: a leave encashment for this month was recorded after the run was generated and is not in it yet. Use "Re-check for new lines" to bring it in. It is added as days, not money, and the run then stays on hold until an approved monetary basis for leave encashment exists.' using errcode = '23514';
      end if;
      raise exception 'This payroll run is on hold: a leave encashment for this month was recorded after the run was generated and is not in it. A run can only be re-checked while it is a draft, so this one cannot be approved or marked as sent. If it is still waiting for approval, reject it so Finance can start again; if it is already approved it cannot be re-checked or rejected from the app, so ask the administrator. The days stay on hold until an approved monetary basis for leave encashment exists.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_encashment_hold_run_guard() from public, anon, authenticated;

drop trigger if exists payroll_runs_encashment_hold on public.payroll_export_runs;
create trigger payroll_runs_encashment_hold before insert or update on public.payroll_export_runs
  for each row execute function public.payroll_encashment_hold_run_guard();

create or replace function public.payroll_encashment_hold_approval_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or new.entity_type is distinct from 'payroll_export_run' then
    return new;
  end if;
  if new.decision = 'approved' and old.decision is distinct from 'approved' and public.payroll_run_has_auto_encashment(new.entity_id) then
    raise exception 'This payroll run is on hold: it contains leave encashment recorded in days, which is not money. An approved monetary basis for leave encashment is pending, so it cannot be approved yet. You can reject it.' using errcode = '23514';
  end if;
  if new.decision = 'approved' and old.decision is distinct from 'approved' and public.payroll_run_has_missing_encashment(new.entity_id) then
    raise exception 'This payroll run cannot be approved: a leave encashment for this month was recorded after the run was generated and is not in it. A run can only be re-checked while it is a draft, so reject it and Finance can start again. The days stay on hold until an approved monetary basis for leave encashment exists.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_encashment_hold_approval_guard() from public, anon, authenticated;

drop trigger if exists approvals_payroll_encashment_hold on public.approvals;
create trigger approvals_payroll_encashment_hold before update on public.approvals
  for each row execute function public.payroll_encashment_hold_approval_guard();

-- The marker cannot be edited away by a signed-in session (no retagging an automatic line to dodge the hold), cannot be moved to another run, and its stored quantity (days) cannot be edited.
create or replace function public.payroll_encashment_marker_immutable()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user = 'authenticated'
     and (old.component_code = 'leave_encashment' or old.source_reference_type = 'leave_ledger')
     and (new.component_code is distinct from old.component_code
          or new.source_reference_type is distinct from old.source_reference_type
          or new.source_reference_id is distinct from old.source_reference_id
          or new.run_id is distinct from old.run_id
          or new.amount is distinct from old.amount
          or new.is_manual is distinct from old.is_manual) then
    raise exception 'An automatic leave-encashment line cannot be re-labelled, moved or have its quantity edited while its leave entry is unresolved.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.payroll_encashment_marker_immutable() from public, anon, authenticated;

drop trigger if exists payroll_lines_encashment_marker on public.payroll_export_lines;
create trigger payroll_lines_encashment_marker before update on public.payroll_export_lines
  for each row execute function public.payroll_encashment_marker_immutable();

-- The line itself is protected: a signed-in session cannot remove the automatic line from a run while its leave entry is unresolved (otherwise the hold would clear
-- itself the moment the line is deleted). Allowed: the whole run being deleted (the cascade runs as the table owner), a rejection (decide_leave_approval releases the lines
-- as its owner), trusted no-JWT contexts, and regeneration, which no longer deletes automatic encashment lines (generator below).
create or replace function public.payroll_encashment_line_protect()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user = 'authenticated'
     and (old.component_code = 'leave_encashment' or old.source_reference_type = 'leave_ledger') then
    raise exception 'This automatic leave-encashment line cannot be removed while its leave entry is unresolved. The run stays on hold. Rejecting the run or deleting the whole draft only starts it again, and the line comes back and holds again until an approved monetary basis for leave encashment exists.' using errcode = '23514';
  end if;
  return old;
end;
$$;
revoke all on function public.payroll_encashment_line_protect() from public, anon, authenticated;

drop trigger if exists payroll_lines_encashment_protect on public.payroll_export_lines;
create trigger payroll_lines_encashment_protect before delete on public.payroll_export_lines
  for each row execute function public.payroll_encashment_line_protect();

-- Regeneration ("re-check for new lines"): latest installed definition (20261022000000) verbatim with two changed spots, marked CHANGED. The automatic line is kept in place,
-- and the existing not-exists test plus the partial unique index bring back an eligible source exactly once when it is missing (trusted paths).
create or replace function generate_payroll_export_lines(p_run_id uuid)
returns setof payroll_export_lines
language plpgsql
as $$
declare
  v_company_id uuid;
  v_period_start date;
  v_period_end date;
begin
  select company_id, make_date(period_year, period_month, 1), (make_date(period_year, period_month, 1) + interval '1 month - 1 day')::date
  into v_company_id, v_period_start, v_period_end
  from payroll_export_runs where id = p_run_id;

  delete from payroll_export_lines where run_id = p_run_id and is_manual = false
    and component_code <> 'leave_encashment' and source_reference_type is distinct from 'leave_ledger';   -- CHANGED (the only change): an automatic leave-encashment line stays until its source is resolved, so a re-check never clears the hold and the not-exists test below cannot add it twice

  -- Three sibling data-modifying CTEs (none depends on another's writes),
  -- so the whole regeneration is one statement and the function returns
  -- every freshly generated line, salary lines included.
  return query
  with ins_salary as (
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
    select p_run_id, e.id, 'basic_salary', comp.base_salary, comp.currency, null, null, false, auth.uid()
    from employees e
    join compensation_details comp on comp.employee_id = e.id and comp.is_current = true
    where e.company_id = v_company_id
      and e.employment_status = 'active'
      and e.deleted_at is null
    returning *
  ),
  ins_allowance as (
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
    select p_run_id, e.id, 'other_allowance', (comp.allowances->>'other')::numeric, comp.currency, null, null, false, auth.uid()
    from employees e
    join compensation_details comp on comp.employee_id = e.id and comp.is_current = true
    where e.company_id = v_company_id
      and e.employment_status = 'active'
      and e.deleted_at is null
      and comp.allowances->>'other' is not null
      and (comp.allowances->>'other')::numeric > 0
    returning *
  ),
  ins_variable as (
    insert into payroll_export_lines (run_id, employee_id, component_code, amount, currency, source_reference_type, source_reference_id, is_manual, created_by)
    select p_run_id, c.employee_id, 'reimbursement', c.total_amount, c.currency, 'reimbursement_claim', c.id, false, auth.uid()
    from reimbursement_claims c
    join employees e on e.id = c.employee_id
    where e.company_id = v_company_id
      and c.status = 'approved'
      and not exists (
        select 1 from payroll_export_lines l where l.source_reference_type = 'reimbursement_claim' and l.source_reference_id = c.id
      )
    union all
    select p_run_id, l.employee_id, 'leave_encashment', l.amount_days, comp.currency, 'leave_ledger', l.id, false, auth.uid()
    from leave_ledger l
    join employees e on e.id = l.employee_id
    join compensation_details comp on comp.employee_id = e.id and comp.is_current = true
    where e.company_id = v_company_id
      and l.entry_type = 'encashment'
      and l.txn_date between v_period_start and v_period_end
      and not exists (
        select 1 from payroll_export_lines pl where pl.source_reference_type = 'leave_ledger' and pl.source_reference_id = l.id
      )
    on conflict (source_reference_type, source_reference_id) where source_reference_id is not null do nothing
    returning *
  )
  select * from ins_salary
  union all
  select * from ins_allowance
  union all
  select * from ins_variable
  union all
  -- CHANGED (second change): an automatic encashment line kept from before is returned like a regenerated one, so the result lists the same lines as before. The statement snapshot does not see rows inserted above, so a new line is never listed twice.
  select * from payroll_export_lines where run_id = p_run_id and is_manual = false and (component_code = 'leave_encashment' or source_reference_type = 'leave_ledger');
end;
$$;
commit;
