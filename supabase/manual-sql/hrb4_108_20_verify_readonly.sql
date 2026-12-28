-- READ-ONLY verification after 20270126002000_hr_employment_lifecycle.sql (row 108). Changes nothing. Every row must say OK.
with t(name) as (values ('employment_cases'), ('employment_case_versions'), ('employment_case_events'), ('leave_late_pay_reviews'), ('leave_return_hour_notes')),
     trg(name, tab) as (values ('employment_contract_terms', 'employment_contracts'), ('employment_exit_case_gate', 'employment_exits'), ('employment_exit_case_link', 'employment_exits'),
                               ('lc_pay_review_hold', 'payroll_export_runs'), ('zz_lc_separate_on_rehire', 'employment_periods'),
                               ('employment_contract_changed', 'employment_contracts'), ('lc_return_closed', 'leave_change_requests'))
select 1 as row_no, 'row level security is on for the five new tables' as check_name,
       case when (select count(*) from t join pg_class c on c.oid = to_regclass('public.' || t.name) where c.relrowsecurity) = 5 then 'OK' else 'FAILED' end as result
union all select 2, 'signed-in and anonymous roles cannot read or write the case tables or the part-day notes',
       case when not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and (table_name like 'employment\_case%' or table_name = 'leave_return_hour_notes') and grantee in ('anon', 'authenticated', 'PUBLIC')) then 'OK' else 'FAILED' end
union all select 3, 'pay reviews: signed-in people may only read (rows limited by policy), nothing for anonymous',
       case when not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name = 'leave_late_pay_reviews'
                               and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'SELECT'))) then 'OK' else 'FAILED' end
union all select 4, 'no internal helper is callable by signed-in or anonymous roles',
       case when not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '\_lc\_%'
                               and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))) then 'OK' else 'FAILED' end
union all select 5, 'no new action is callable without signing in',
       case when not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'lc\_%' and p.prorettype <> 'trigger'::regtype
                               and has_function_privilege('anon', p.oid, 'execute')) then 'OK' else 'FAILED' end
union all select 6, 'the seven new triggers are present and enabled',
       case when (select count(*) from trg join pg_trigger g on g.tgname = trg.name and g.tgrelid = to_regclass('public.' || trg.tab) where g.tgenabled <> 'D') = 7 then 'OK' else 'FAILED' end
union all select 7, 'exactly one version of the exit-leave record action exists',
       case when (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'exit_leave_record') = 1 then 'OK' else 'FAILED' end
union all select 8, 'no balance was moved by installing: every separating entry has a separated period',
       case when not exists (select 1 from public.leave_ledger l where l.reference_type = 'period_closing'
                               and not exists (select 1 from public.employment_periods p where p.id = l.reference_id and p.balance_separated_at is not null)) then 'OK' else 'FAILED' end
union all select 9, 'the four leave readers treat a day somebody came back at half day as half',
       case when (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('hr_list_leave_work_overlaps', 'manager_leave_day_work_list', 'ldr_facts', 'recovery_break_evaluate') and prosrc like '%leave_effective_half_end%') = 4 then 'OK' else 'FAILED' end
union all select 10, 'the current forms of the changed actions are in place',
       case when to_regprocedure('public.lc_save_terms(uuid,integer,date,date,date,timestamp with time zone,integer,text,text,jsonb,boolean)') is not null
                 and to_regprocedure('public.lc_separate_old_balance(uuid,text,numeric)') is not null and to_regprocedure('public.lc_pay_review_list(uuid)') is not null
                 and to_regprocedure('public.lc_open_non_renewal(uuid,uuid,text)') is not null and to_regprocedure('public.lc_set_cover(uuid,integer,uuid,date,text)') is not null
                 and to_regprocedure('public._lc_manager_user(uuid)') is null then 'OK' else 'FAILED' end
order by 1;
