-- READ-ONLY report (dc fragment). REPLACES the former attrec_20c_report_daycount_mismatch_readonly.sql (that file is gone; its name was reused by the Recovery verifier).
-- Open leave requests (submitted / pending_approval / approved) split into THREE groups so the result never implies every record was checked:
--   checked_ok          stored total_days equals the date calculation (same rule as the app and submit_leave_request)
--   checked_mismatch    calculation exists and disagrees with the stored total (review with HR; nothing is rewritten or refunded here)
--   uncheckable         no calculation possible (no active leave_rules policy covers the start date): NOT checked, listed for HR
-- Result set 1: counts per group. Result set 2: every mismatch and every uncheckable record. Nothing is changed.
with calc as (
  select lr.id, lr.employee_id, lr.leave_type_code, lr.status, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end, lr.total_days as stored_total,
         public.leave_expected_total_days(e.country_code, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end) as calculated_total
  from public.leave_requests lr join public.employees e on e.id = lr.employee_id
  where lr.status in ('submitted','pending_approval','approved')
), grouped as (
  select *, case when calculated_total is null then 'uncheckable'
                 when calculated_total is distinct from stored_total then 'checked_mismatch'
                 else 'checked_ok' end as check_group
  from calc
)
select 'summary' as section, check_group, count(*)::int as records, null::uuid as leave_request_id, null::uuid as employee_id, null::text as leave_type_code, null::text as status,
       null::date as start_date, null::date as end_date, null::numeric as stored_total, null::numeric as calculated_total
from grouped group by check_group
union all
select 'detail', check_group, null, id, employee_id, leave_type_code, status::text, start_date, end_date, stored_total, calculated_total
from grouped where check_group in ('checked_mismatch','uncheckable')
order by section desc, check_group, start_date desc;
