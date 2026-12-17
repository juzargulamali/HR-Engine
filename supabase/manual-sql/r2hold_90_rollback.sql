-- EMERGENCY REVERSAL of 20270122000500_payroll_encashment_hold. A payroll run with an automatic leave-encashment line (days stored as an amount) can again be submitted, approved and marked sent by a signed-in user, its automatic line can again be deleted or moved by Finance, and re-checking a draft again deletes and re-adds the automatic line (generator back to its installed definition). The web action hold is separate. No row is changed. Recovery: re-apply the migration. One transaction, safe twice.
begin;
drop trigger if exists payroll_lines_encashment_protect on public.payroll_export_lines;
drop trigger if exists payroll_lines_encashment_marker on public.payroll_export_lines;
drop trigger if exists approvals_payroll_encashment_hold on public.approvals;
drop trigger if exists payroll_runs_encashment_hold on public.payroll_export_runs;
drop function if exists public.payroll_encashment_line_protect();
drop function if exists public.payroll_encashment_marker_immutable();
drop function if exists public.payroll_encashment_hold_approval_guard();
drop function if exists public.payroll_encashment_hold_run_guard();
drop function if exists public.payroll_run_has_missing_encashment(uuid);
drop function if exists public.payroll_run_has_auto_encashment(uuid);
-- restore the generator to its installed definition (20261022000000), verbatim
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

  delete from payroll_export_lines where run_id = p_run_id and is_manual = false;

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
  select * from ins_variable;
end;
$$;
commit;
