-- READ-ONLY aggregate report: how far the leave balance confirmation has got, by company. Changes nothing. Counts only: no names, no per-person days.
-- WOULD-POST TOTALS ARE NOT AVAILABLE FROM SQL: the amount a scheduled run would post is computed by the application from the policy engine, the confirmation and the dates.
-- Do not read the counts below as "days that will be posted". They say how many people are waiting for HR, not how much will be credited.
-- Eligible = active, not deleted (the readiness review in the app also requires the hire date to be today or earlier in the person's own calendar and explains the exclusions). annual_status / recovery_status follow hr_leave_balance_status(): the application shows pending, confirmed or needs_review.
-- hr_leave_balance_status() needs an HR session, so this report recomputes the three counts from the tables the SQL editor can read.
with elig as (
  select e.id, e.company_id from employees e where e.employment_status = 'active' and e.deleted_at is null
), cur as (
  select c.employee_id, c.leave_kind, c.outcome from leave_balance_confirmations c where c.status = 'current'
)
select 1 as row_no, c.legal_name as company, 'eligible employees' as measure, count(e.id)::text as value
from companies c left join elig e on e.company_id = c.id group by c.id, c.legal_name
union all
select 2, c.legal_name, 'annual leave: confirmed', count(*)::text from elig e join companies c on c.id = e.company_id join cur on cur.employee_id = e.id and cur.leave_kind = 'annual' and cur.outcome = 'confirmed' group by c.id, c.legal_name
union all
select 3, c.legal_name, 'annual leave: confirmed but needs review (entitlement basis missing)', count(*)::text from elig e join companies c on c.id = e.company_id join cur on cur.employee_id = e.id and cur.leave_kind = 'annual' and cur.outcome = 'needs_review' group by c.id, c.legal_name
union all
select 4, c.legal_name, 'annual leave: no confirmation yet (since row 81 the scheduled run HOLDS every one of them until HR confirms; the held-reason rows say why the ledger cannot be trusted)', count(*)::text from elig e join companies c on c.id = e.company_id where not exists (select 1 from cur where cur.employee_id = e.id and cur.leave_kind = 'annual') group by c.id, c.legal_name
union all
select 5, c.legal_name, 'Recovery: confirmed', count(*)::text from elig e join companies c on c.id = e.company_id join cur on cur.employee_id = e.id and cur.leave_kind = 'recovery' group by c.id, c.legal_name
union all
select 6, c.legal_name, 'Recovery: no confirmation yet', count(*)::text from elig e join companies c on c.id = e.company_id where not exists (select 1 from cur where cur.employee_id = e.id and cur.leave_kind = 'recovery') group by c.id, c.legal_name
union all
select 7, c.legal_name, 'Recovery credits awaiting dates (undated, acknowledged as unclassified)', count(*)::text
from comp_day_ledger l join employees e on e.id = l.employee_id join companies c on c.id = e.company_id
where l.entry_type = 'earned' and l.source = 'unclassified_confirmation' and not exists (select 1 from recovery_credit_classifications k where k.credit_id = l.id) group by c.id, c.legal_name
union all
select 8, c.legal_name, 'held reason: no annual ledger history (needs fresh_start or an imported figure)', count(*)::text from elig e join companies c on c.id = e.company_id
where not exists (select 1 from cur where cur.employee_id = e.id and cur.leave_kind = 'annual') and not exists (select 1 from leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual') group by c.id, c.legal_name
union all
select 9, c.legal_name, 'held reason: annual ledger holds an opening balance, adjustment or unlinked reversal (HR must confirm the figure)', count(*)::text from elig e join companies c on c.id = e.company_id
where not exists (select 1 from cur where cur.employee_id = e.id and cur.leave_kind = 'annual')
  and exists (select 1 from leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and (l.reference_type = 'opening_balance' or l.entry_type = 'adjustment' or (l.entry_type = 'reversal' and l.reversal_of_id is null))) group by c.id, c.legal_name
union all
select 10, '(all companies)', 'automation switches', (select coalesce(string_agg(job_key || '=' || case when enabled then 'ON' else 'OFF' end, ', ' order by job_key), 'not installed') from automation_job_settings)
union all
select 11, '(all companies)', 'recorded automation runs by outcome', (select coalesce(string_agg(job_key || '/' || outcome || '=' || n, ', ' order by job_key, outcome), 'none') from (select job_key, outcome, count(*) n from automation_job_runs group by 1, 2) x)
order by 1, 2;
