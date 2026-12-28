-- READ-ONLY verification for 20270126001700_hr_exit_leave_reconciliation.sql (row 105). Changes nothing. Every row must say OK.
-- If row 2 or 3 fails, 20270126000800 was applied again after this file: apply 20270126001700 again.
with f(name, sig) as (values
  ('exit_leave_view', 'public.exit_leave_view(uuid)'),
  -- row 108 adds one argument to this action; either form counts
  ('exit_leave_record', coalesce(to_regprocedure('public.exit_leave_record(uuid,uuid,numeric,text,date,numeric,uuid,text)'),
                                 to_regprocedure('public.exit_leave_record(uuid,uuid,numeric,text,date,numeric,uuid,text,numeric)'))::text),
  ('exit_leave_finance_check', 'public.exit_leave_finance_check(uuid,text)'),
  ('my_annual_leave_hold', 'public.my_annual_leave_hold()'))
select 1 as row_no, 'the history table has row security and no API access' as check_name,
       case when (select relrowsecurity from pg_class where oid = to_regclass('public.exit_leave_records'))
                 and not has_table_privilege('authenticated', 'public.exit_leave_records', 'select,insert,update,delete')
                 and not has_table_privilege('anon', 'public.exit_leave_records', 'select,insert,update,delete') then 'OK' else 'FAIL' end as result
union all select 2, 'the settlement inputs include the unreconciled bookings',
       case when to_regprocedure('public.fss_collect_base(uuid)') is not null and position('exit_bookings' in pg_get_functiondef(to_regprocedure('public.fss_collect(uuid)'))) > 0 then 'OK' else 'FAIL' end
union all select 3, 'the settlement withholds the leave figure while one is open',
       case when to_regprocedure('public.fss_evaluate_base(jsonb)') is not null and position('exit_leave_unreconciled' in pg_get_functiondef(to_regprocedure('public.fss_evaluate(jsonb)'))) > 0 then 'OK' else 'FAIL' end
union all select 4, 'signed-in people can call the four functions, anon cannot',
       case when (select bool_and(to_regprocedure(sig) is not null and has_function_privilege('authenticated', sig, 'execute') and not has_function_privilege('anon', sig, 'execute')) from f) then 'OK' else 'FAIL' end
union all select 5, 'internal helpers are not callable by signed-in people',
       case when not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('_hr_exit_leave_rows','_hr_exit_leave_unresolved','_hr_leave_outside_period','fss_collect','fss_collect_base','fss_evaluate','fss_evaluate_base','_hr_annual_closing_entry_ids','leave_balance_position','lbc_annual_future_detail')
              and has_function_privilege('authenticated', p.oid, 'execute')) then 'OK' else 'FAIL' end
union all select 6, 'the four guard triggers and the two history triggers are enabled',
       case when (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O' and tgname in ('exit_leave_confirmation_guard','exit_leave_period_guard','leave_requests_zz_earlier_period','exit_leave_change_guard','exit_leave_records_guard','audit_exit_leave_records')) = 6 then 'OK' else 'FAIL' end
union all select 7, 'earlier-period bookings are left out of the reserved and pending figures, and the split entry is treated as closing',
       case when position('_hr_leave_outside_period' in pg_get_functiondef(to_regprocedure('public.lbc_annual_future_detail(uuid,date)'))) > 0
                 and position('p.rehired_at >= r.created_at' in pg_get_functiondef(to_regprocedure('public.leave_balance_position(uuid,text,numeric,uuid)'))) > 0
                 and position('exit_leave_split' in pg_get_functiondef(to_regprocedure('public._hr_annual_closing_entry_ids(uuid)'))) > 0 then 'OK' else 'FAIL' end
union all select 8, 'the nine readers of leave dates stop at the last day of the period the request was sent in',
       case when (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('recovery_derive_period','attendance_register_for_date','hr_list_leave_work_overlaps','ldr_facts','manager_confirm_leave_day_work','manager_leave_day_work_list','recovery_break_evaluate','request_leave_change','hr_exit_impact') and position('employment_ended_on' in p.prosrc) > 0) = 9 then 'OK' else 'FAIL' end
union all select 9, 'the overlap rule uses the effective dates, and both date triggers are enabled',
       case when position('leave_effective_range' in coalesce((select pg_get_constraintdef(oid) from pg_constraint where conname = 'leave_requests_no_overlap' and conrelid = 'public.leave_requests'::regclass), '')) > 0
                 and (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O' and tgname in ('leave_requests_effective_dates','exit_leave_release_dates')) = 2 then 'OK' else 'FAIL' end
union all select 10, 'no rehired person with an open earlier booking is left without the hold',
       case when not exists (select 1 from public.employment_periods p where p.annual_balance_status = 'none'
              and p.period_no = (select max(q.period_no) from public.employment_periods q where q.employee_id = p.employee_id)
              and exists (select 1 from jsonb_array_elements(public._hr_exit_leave_rows(p.employee_id)) x join public.leave_requests lr on lr.id = (x ->> 'request_id')::uuid
                           where x ->> 'state' <> 'verified' and lr.created_at <= p.rehired_at)) then 'OK' else 'FAIL' end
order by 1;
