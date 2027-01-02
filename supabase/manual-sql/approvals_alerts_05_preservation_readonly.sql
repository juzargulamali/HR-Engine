-- Approvals and alerts (rows 128 to 131). READ ONLY. Run immediately before and after applying: rows 1 to 20 must be identical. Counts and fingerprints only; no personal data.
select 1 as row_no, 'leave ledger' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.leave_ledger t
union all select 2 as row_no, 'recovery ledger' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.comp_day_ledger t
union all select 3 as row_no, 'leave requests' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.leave_requests t
union all select 4 as row_no, 'approval steps' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.approvals t
union all select 5 as row_no, 'pay records' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.compensation_details t
union all select 6 as row_no, 'pay changes' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.pay_change_approvals t
union all select 7 as row_no, 'recovery requests' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.recovery_credit_requests t
union all select 8 as row_no, 'attendance sessions' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.attendance_sessions t
union all select 9 as row_no, 'attendance segments' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.attendance_segments t
union all select 10 as row_no, 'payroll runs' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.payroll_export_runs t
union all select 11 as row_no, 'payroll lines' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.payroll_export_lines t
union all select 12 as row_no, 'reimbursement claims' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.reimbursement_claims t
union all select 13 as row_no, 'expense items' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.expense_items t
union all select 14 as row_no, 'expense payments' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.expense_payments t
union all select 15 as row_no, 'expense history' as item, count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') as fingerprint from public.expense_events t
union all select 20, 'final settlement versions', count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') from public.final_settlement_statements t
union all select 16, 'people: employment, title and manager', count(*)::text || ' ' || coalesce(md5(string_agg(concat_ws('|', id, employment_status, hire_date, termination_date, job_title, manager_id), ',' order by id)), '-') from public.employees
union all select 17, 'role grants', count(*)::text || ' ' || coalesce(md5(string_agg(concat_ws('|', id, user_id, role, company_id, revoked_at), ',' order by id)), '-') from public.user_roles
union all select 18, 'working-time alerts (identity)', count(*)::text || ' ' || coalesce(md5(string_agg(concat_ws('|', id, employee_id, company_id, period_id, alert_type, triggered_at), ',' order by id)), '-') from public.recovery_alerts
union all select 19, 'working-time alerts (status counts, changes only through reconciliation or new work)', coalesce(string_agg(status || '=' || n, ', ' order by status), '-') from (select status::text, count(*) as n from public.recovery_alerts group by 1) s
order by 1;
