-- Round A (rows 113-116). READ ONLY. Run before installing. Every "check" row must say OK; "information" rows are counts only (no names).
with f as (
  select
    to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null as has_decide,
    to_regclass('public.employment_exit_corrections') is not null and to_regclass('public.pay_change_approvals') is not null and to_regclass('public.leave_balance_change_reviews') is not null as has_tables,
    to_regprocedure('public.lc_employee_answer(uuid, integer, text, text)') is not null or exists (select 1 from pg_proc where proname = 'lc_employee_answer') as has_lifecycle,
    (select count(*) from pg_proc where proname = 'leave_hr_final_reasons') > 0 as has113,
    to_regclass('public.hr_correction_notices') is not null as has114,
    to_regclass('public.pay_term_authorities') is not null as has115,
    to_regprocedure('public.hr_exit_correction_notice()') is not null as has116
)
select 1 as row_no, 'check' as kind, 'the release this builds on is installed (rows through 111)' as check_name, case when has_decide and has_tables and has_lifecycle then 'OK' else 'STOP' end as result from f
union all select 2, 'information', 'rows already installed', concat_ws(', ', case when has113 then '113' end, case when has114 then '114' end, case when has115 then '115' end, case when has116 then '116' end, case when not (has113 or has114 or has115 or has116) then 'none' end) from f
union all select 3, 'check', 'no leave approval step is already without a named approver', case when not exists (select 1 from approvals where entity_type = 'leave_request' and decision = 'pending' and approver_id is null and coalesce(reviewer_basis, '') <> 'hr_final') then 'OK' else 'OWNER REVIEW' end
union all select 4, 'information', 'leave requests waiting', (select count(*)::text from leave_requests where status in ('submitted', 'pending_approval') and deleted_at is null)
union all select 5, 'information', 'balance changes waiting for a second HR Admin (each gets an employee notice at install)', (select count(*)::text from leave_balance_change_reviews where status = 'waiting')
union all select 6, 'information', 'pay changes waiting (each will need a CEO or CTO authority if it raises pay, then Finance)', (select count(*)::text from pay_change_approvals where status = 'waiting')
union all select 7, 'information', 'last-day corrections waiting (only a CEO or CTO for all companies can approve after row 116)', (select count(*)::text from employment_exit_corrections where status = 'pending')
union all select 8, 'check', 'someone holds CEO or CTO for all companies', case when exists (select 1 from user_roles ur join profiles p on p.id = ur.user_id and p.is_active where ur.role in ('ceo', 'cto') and ur.revoked_at is null and ur.company_id is null and ur.country_code is null) then 'OK' else 'STOP: pay raises and last-day corrections could not be decided' end
union all select 9, 'information', 'companies with no Finance role holder (their pay changes could not be checked)', (select count(*)::text from companies c where not exists (select 1 from user_roles ur where ur.role = 'finance' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = c.id)))
order by 1;
