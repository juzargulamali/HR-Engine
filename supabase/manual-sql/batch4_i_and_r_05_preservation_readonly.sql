-- READ ONLY. Run before installing and again after. Every figure must be identical: installing rows 109-111 moves no balance, pay line or exit.
begin read only;
select 'leave_ledger' as what, count(*) as rows, coalesce(sum(amount_days), 0) as total from public.leave_ledger
union all select 'comp_day_ledger', count(*), coalesce(sum(days), 0) from public.comp_day_ledger
union all select 'payroll_export_lines', count(*), coalesce(sum(amount), 0) from public.payroll_export_lines
union all select 'compensation_details', count(*), coalesce(sum(base_salary), 0) from public.compensation_details
union all select 'employee_loans', count(*), coalesce(sum(amount), 0) from public.employee_loans
union all select 'employment_exits', count(*), 0 from public.employment_exits
union all select 'employment_periods', count(*), coalesce(sum(annual_balance_at_rehire), 0) from public.employment_periods
union all select 'employees', count(*), 0 from public.employees
order by 1;
commit;
