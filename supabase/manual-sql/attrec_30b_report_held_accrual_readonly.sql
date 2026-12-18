-- READ-ONLY exception list (dc fragment): active AE/SA/PL employees whom the monthly leave-accrual cron HOLDS for Annual Leave, with the same reason codes as
-- apps/web/src/app/api/cron/leave-accrual/route.ts (also returned by the route's ?mode=preflight as held_for_hr_reconciliation). Nothing is changed.
-- Reason codes: opening_balance_unconfirmed | untagged_adjustment | orphan_reversal | no_baseline_existing_employee.
-- Release rule (per employee only, never global): a key with no grant row is released only when the employee has NO other annual ledger row AND the employee record
-- was created on/before the day after the hire date. Another employee's rows or another company never release anyone.
-- Not modelled here: the route only evaluates employees whose country has an active leave_rules policy defining 'annual' as per_service_year/annual_grant, and
-- skips accrual for other reasons (min service, caps, Poland FTE ambiguity). This list is the HOLD list, not the "will post" list.
with led as (
  select l.id, l.employee_id, l.entry_type::text as entry_type, l.reference_type, l.reversal_of_id
  from public.leave_ledger l where l.leave_type_code = 'annual'
), cls as (
  select a.employee_id,
    case
      when a.entry_type in ('accrual','carryover') or (a.entry_type = 'adjustment' and a.reference_type = 'termination_settlement') then 'grant'
      when a.entry_type = 'adjustment' and a.reference_type is not distinct from 'opening_balance' then 'opening'
      when a.entry_type = 'adjustment' then 'untagged'
      when a.entry_type = 'reversal' then
        case when o.id is null then 'orphan'
             when o.entry_type in ('accrual','carryover') or (o.entry_type = 'adjustment' and o.reference_type = 'termination_settlement') then 'grant'
             when o.entry_type = 'adjustment' and o.reference_type is not distinct from 'opening_balance' then 'opening'
             when o.entry_type = 'adjustment' then 'untagged'
             else 'consumption' end
      else 'consumption' end as kind
  from led a left join led o on o.id = a.reversal_of_id
), per_emp as (
  select employee_id,
         bool_or(kind = 'grant') as has_grant,
         bool_or(kind = 'opening') as has_opening,
         bool_or(kind = 'untagged') as has_untagged,
         bool_or(kind = 'orphan') as has_orphan,
         count(*) as ledger_rows
  from cls group by employee_id
)
select e.id as employee_id, e.employee_number, e.company_id, e.country_code, e.hire_date, e.created_at::date as record_created_on,
  case
    when coalesce(p.has_opening, false) then 'opening_balance_unconfirmed'
    when coalesce(p.has_untagged, false) then 'untagged_adjustment'
    when coalesce(p.has_orphan, false) then 'orphan_reversal'
    else 'no_baseline_existing_employee'
  end as reason_code,
  coalesce(p.ledger_rows, 0) as annual_ledger_rows
from public.employees e
left join per_emp p on p.employee_id = e.id
where e.employment_status = 'active' and e.deleted_at is null and e.country_code in ('AE','SA','PL')
  and (
    coalesce(p.has_opening, false) or coalesce(p.has_untagged, false) or coalesce(p.has_orphan, false)
    or (not coalesce(p.has_grant, false)
        and (coalesce(p.ledger_rows, 0) > 0 or e.created_at > (e.hire_date::timestamp + interval '2 days' - interval '1 millisecond') at time zone 'UTC'))
  )
order by e.company_id, e.hire_date, e.employee_number;
