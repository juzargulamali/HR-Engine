-- READ-ONLY report (db1 fragment, split from the verify file so each file returns one result set).
-- REPORT (information, read-only): leave requests whose stored total_days disagrees with the date calculation (same rule as the app). NULL expected = no active leave_rules policy at the start date (not comparable).
-- Review with HR; nothing here is rewritten or refunded by this pack.
select lr.id as leave_request_id, lr.employee_id, lr.leave_type_code, lr.status, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end, lr.total_days as stored_total, public.leave_expected_total_days(e.country_code, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end) as calculated_total
from public.leave_requests lr join public.employees e on e.id = lr.employee_id
where lr.status in ('submitted','pending_approval','approved')
  and public.leave_expected_total_days(e.country_code, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end) is distinct from lr.total_days
  and public.leave_expected_total_days(e.country_code, lr.start_date, lr.end_date, lr.half_day_start, lr.half_day_end) is not null
order by lr.start_date desc;
