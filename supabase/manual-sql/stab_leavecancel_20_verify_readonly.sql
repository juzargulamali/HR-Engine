-- READ-ONLY verification for 20270120000200. Changes nothing. Both rows must say OK.
select 1 as row_no, 'cancel_leave_request no longer names a comp_day_ledger note' as check_name, case when pg_get_functiondef('public.cancel_leave_request(uuid)'::regprocedure) !~ 'comp_day_ledger \([^)]*note' then 'OK' else 'FAIL' end as result
union all select 2, 'leave_ledger reversal note and security definer kept', case when pg_get_functiondef('public.cancel_leave_request(uuid)'::regprocedure) like '%Reversed: leave request cancelled before it started%' and (select prosecdef from pg_proc where oid='public.cancel_leave_request(uuid)'::regprocedure) then 'OK' else 'FAIL' end
order by 1;
