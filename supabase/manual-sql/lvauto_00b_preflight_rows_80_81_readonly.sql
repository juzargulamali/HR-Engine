-- READ-ONLY preflight for 20270124000100 and 20270124000200 (rows 80 and 81: owner binding, change log, readiness, owner switch protocol, future-hire hold). Changes nothing. Aggregate only.
-- Independent of any other pending migration: it needs only rows 77 to 79. Every 'check' row must say OK; 'information' rows are for the owner.
select 1 as row_no, 'check' as kind, 'rows 77 to 79 are installed (switches, runs, posting batches)' as what,
       case when to_regclass('public.automation_job_settings') is not null and to_regclass('public.automation_job_runs') is not null
             and to_regprocedure('public.leave_accrual_post_batch(uuid,jsonb)') is not null and to_regprocedure('public.comp_expiry_post_batch(uuid,jsonb)') is not null then 'OK' else 'NOT OK (install rows 77 to 79 first)' end as value
union all select 2, 'check', 'pay_session_active() and the profiles / user_roles tables are present',
       case when to_regprocedure('public.pay_session_active()') is not null and to_regclass('public.profiles') is not null and to_regclass('public.user_roles') is not null then 'OK' else 'NOT OK' end
union all select 3, 'check', 'both switches exist (leave_accrual, comp_day_expiry)', case when (select count(*) from public.automation_job_settings where job_key in ('leave_accrual', 'comp_day_expiry')) = 2 then 'OK' else 'NOT OK' end
union all select 4, 'information', 'switch state now (the install never changes it)', (select coalesce(string_agg(job_key || '=' || case when enabled then 'ON' else 'OFF' end, ', ' order by job_key), 'none') from public.automation_job_settings)
union all select 5, 'information', 'recorded automation runs now (0 means the first activation has not happened)', (select count(*)::text from public.automation_job_runs)
union all select 6, 'information', 'rows 80 and 81 already installed? (operators / change log)', concat_ws(' / ', coalesce(to_regclass('public.leave_automation_operators')::text, 'no'), coalesce(to_regclass('public.automation_job_changes')::text, 'no'))
union all select 7, 'information', 'active System Administrators for all companies (one of them becomes the owner binding with lvauto_80)',
       (select count(distinct ur.user_id)::text from public.user_roles ur join public.profiles p on p.id = ur.user_id where ur.role = 'sys_admin' and ur.company_id is null and ur.country_code is null and ur.revoked_at is null and p.is_active and p.account_status = 'active')
union all select 8, 'information', 'active employees who will need both balances confirmed before the first activation (hire date today or earlier)',
       (select count(*)::text from public.employees e where e.deleted_at is null and e.employment_status::text = 'active' and e.hire_date <= (now() at time zone public.country_timezone(e.country_code))::date)
order by 1;
