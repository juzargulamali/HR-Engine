-- READ-ONLY verification for 20270120000300. Changes nothing. Every row must say OK.
select 1 as row_no, 'write_audit_log names termination_settlement_inputs for the employee_id key' as check_name, case when pg_get_functiondef('public.write_audit_log()'::regprocedure) like '%TG_TABLE_NAME = ''termination_settlement_inputs''%' then 'OK' else 'FAIL' end as result
union all select 2, 'every other table still uses coalesce(new.id, old.id)', case when pg_get_functiondef('public.write_audit_log()'::regprocedure) like '%coalesce(new.id, old.id)%' then 'OK' else 'FAIL' end
union all select 3, 'security definer and search_path kept', case when (select prosecdef from pg_proc where oid='public.write_audit_log()'::regprocedure) and pg_get_functiondef('public.write_audit_log()'::regprocedure) like '%search_path%' then 'OK' else 'FAIL' end
union all select 4, 'audit trigger on termination_settlement_inputs still enabled (auditing is never disabled)', case when exists (select 1 from pg_trigger t join pg_proc p on p.oid=t.tgfoid where t.tgrelid='public.termination_settlement_inputs'::regclass and p.proname='write_audit_log' and t.tgenabled='O') then 'OK' else 'FAIL' end
order by 1;
