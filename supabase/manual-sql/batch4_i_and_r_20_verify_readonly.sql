-- READ ONLY. Run after rows 109, 110 and 111. Every column of the first row must be true; releases and downloads must be 0 right after installing.
begin read only;
select to_regclass('public.internship_terms') is not null as internship_tables,
       to_regprocedure('public.ic_entitlement_exceptions()') is not null as intern_leave_rule,
       to_regprocedure('public.lc_state_old_balance(uuid, text, numeric, numeric)') is not null as older_figure_function,
       to_regprocedure('public.rpt_options()') is not null as reports,
       (select relrowsecurity from pg_class where oid = 'public.internship_terms'::regclass) as internships_protected,
       (select relrowsecurity from pg_class where oid = 'public.payroll_statement_releases'::regclass) as releases_protected,
       not has_table_privilege('authenticated', 'public.report_download_log', 'insert') as log_not_writable,
       not has_function_privilege('authenticated', 'public.ic_process_due()', 'execute') as job_is_service_only,
       has_function_privilege('authenticated', 'public.ic_retry_conversion(uuid)', 'execute') and not has_function_privilege('anon', 'public.ic_retry_conversion(uuid)', 'execute') as retry_is_signed_in_only,
       has_function_privilege('authenticated', 'public.ic_return_conversion(uuid, integer, text)', 'execute') and not has_function_privilege('anon', 'public.ic_return_conversion(uuid, integer, text)', 'execute') as return_is_signed_in_only,
       to_regprocedure('public._ic_try_apply(uuid)') is not null and not has_function_privilege('authenticated', 'public._ic_try_apply(uuid)', 'execute') as apply_helper_is_internal,
       (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_rpt_spans', '_rpt_period_of', '_rpt_leave_days')
           and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')) = 3 as report_helpers_are_internal;
select (select count(*) from public.payroll_statement_releases) as releases, (select count(*) from public.report_download_log) as downloads;
commit;
