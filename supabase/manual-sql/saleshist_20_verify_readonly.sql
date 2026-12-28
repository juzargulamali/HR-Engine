-- Sales history (migration 20270126001900): READ-ONLY verification. Changes nothing. Every row must say OK.
select 1 as row_no, 'history table exists with row security' as check_name,
       case when exists (select 1 from pg_class where oid = to_regclass('public.crm_file_request_history') and relrowsecurity) then 'OK' else 'MISSING' end as result
union all select 2, 'signed-in users can read it (under row security) and cannot write it; anon has nothing',
       case when has_table_privilege('authenticated', 'public.crm_file_request_history', 'select')
                 and not has_table_privilege('authenticated', 'public.crm_file_request_history', 'insert, update, delete, truncate')
                 and not has_table_privilege('anon', 'public.crm_file_request_history', 'select, insert, update, delete') then 'OK' else 'WRONG PRIVILEGES' end
union all select 3, 'the recording trigger is on the checklist and enabled',
       case when exists (select 1 from pg_trigger where tgname = 'crm_file_requests_history' and tgrelid = 'public.crm_file_requests'::regclass and tgenabled <> 'D') then 'OK' else 'MISSING' end
union all select 4, 'the recording function cannot be called by a person',
       case when not has_function_privilege('authenticated', 'public.crm_file_request_history_record()', 'execute') then 'OK' else 'EXECUTABLE' end
union all select 5, 'asking for approval records a withdrawn request on the timeline',
       case when position('superseded' in pg_get_functiondef('public.crm_quote_request_approval(uuid)'::regprocedure)) > 0 then 'OK' else 'OLD FUNCTION' end
union all select 6, 'signed-in users can still ask for approval; anon cannot',
       case when has_function_privilege('authenticated', 'public.crm_quote_request_approval(uuid)', 'execute')
                 and not has_function_privilege('anon', 'public.crm_quote_request_approval(uuid)', 'execute') then 'OK' else 'WRONG PRIVILEGES' end
order by 1;
