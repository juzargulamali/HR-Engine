-- READ-ONLY verification for 20270126001800 (row 106). Changes nothing. Every row must say OK.
select 1 as row_no, 'both guard triggers are enabled' as check_name,
       case when (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O' and tgname in ('attendance_register_history_guard', 'leave_rejection_reason_guard')) = 2 then 'OK' else 'FAIL' end as result
union all select 2, 'the register save is callable by signed-in people, not anon',
       case when to_regprocedure('public.record_attendance_register(date,jsonb)') is not null and has_function_privilege('authenticated', 'public.record_attendance_register(date,jsonb)', 'execute')
                 and not has_function_privilege('anon', 'public.record_attendance_register(date,jsonb)', 'execute') then 'OK' else 'FAIL' end
union all select 3, 'one read policy for the correction history, HR Admin of the company with an active account',
       case when (select count(*) from pg_policies where schemaname = 'public' and tablename = 'audit_log' and policyname = 'audit_log_select_attendance_register'
                    and cmd = 'SELECT' and qual like '%attendance_register_correction%' and qual like '%hr_admin%' and qual like '%deactivated%') = 1 then 'OK' else 'FAIL' end
union all select 4, 'trigger functions are not callable directly',
       case when not has_function_privilege('authenticated', 'public.attendance_register_history_guard()', 'execute') and not has_function_privilege('authenticated', 'public.leave_rejection_reason_guard()', 'execute') then 'OK' else 'FAIL' end
order by 1;
