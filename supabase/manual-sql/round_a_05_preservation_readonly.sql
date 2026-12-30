-- Round A. READ ONLY. Run before and after installing and compare: rows 1-10 must be identical. Fingerprints and counts only; no personal data is returned.
select 1 as row_no, 'leave ledger' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') as fingerprint from leave_ledger t
union all select 2, 'recovery ledger', count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from comp_day_ledger t
union all select 3, 'leave requests', count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from leave_requests t
union all select 4, 'approval steps', count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from approvals t
union all select 5, 'pay records', count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from compensation_details t
union all select 6, 'pay changes', count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from pay_change_approvals t
union all select 7, 'balance changes', count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from leave_balance_change_reviews t
union all select 8, 'employment status and dates', count(*)::text || ' ' || coalesce(md5(string_agg(concat_ws('|', id, employment_status, hire_date, termination_date), ',' order by id)), '-') from employees
union all select 9, 'attendance records and sessions', (select count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from attendance_records t) || ' ' || (select count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from attendance_sessions t)
union all select 10, 'payroll runs and lines', (select count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from payroll_export_runs t) || ' ' || (select count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '-') from payroll_export_lines t)
order by 1;
