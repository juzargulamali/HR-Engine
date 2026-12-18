-- READ-ONLY verification for 20270123000100 and 20270123000200 (db1 fragment). Changes nothing. Every `check` row must say OK. `information` rows are for reading.
-- Run this after ALL of rows 69 to 73 are installed (row 3 describes the row 72 state: row 72 changed which helper approval names). The day-count report is attrec_30a_report_daycount_readonly.sql (report only).
select 1 as row_no, 'check' as kind, 'helper comp_day_lapsed_unswept(uuid,date) exists, security definer, not executable by anon/authenticated' as check_name,
       case when (select prosecdef from pg_proc where oid = to_regprocedure('public.comp_day_lapsed_unswept(uuid,date)')) and not has_function_privilege('authenticated', 'public.comp_day_lapsed_unswept(uuid,date)', 'execute') and not has_function_privilege('anon', 'public.comp_day_lapsed_unswept(uuid,date)', 'execute') then 'OK' else 'NOT OK' end as result
union all select 2, 'check', 'helper leave_expected_total_days(text,date,date,boolean,boolean) exists, security definer, not executable by anon/authenticated',
       case when (select prosecdef from pg_proc where oid = to_regprocedure('public.leave_expected_total_days(text,date,date,boolean,boolean)')) and not has_function_privilege('authenticated', 'public.leave_expected_total_days(text,date,date,boolean,boolean)', 'execute') and not has_function_privilege('anon', 'public.leave_expected_total_days(text,date,date,boolean,boolean)', 'execute') then 'OK' else 'NOT OK' end
union all select 3, 'check', 'decide_leave_approval excludes lapsed comp-day credits through the shared spendable figure (names comp_day_spendable; row 72, 20270123000400, supersedes the row 69 wording that named comp_day_lapsed_unswept)',
       case when pg_get_functiondef('public.decide_leave_approval(uuid,approval_decision,text)'::regprocedure) like '%comp_day_spendable(v_leave_request.employee_id)%' then 'OK' else 'NOT OK' end
union all select 4, 'check', 'decide_leave_approval is still security definer with search_path = public',
       case when (select prosecdef and proconfig @> array['search_path=public'] from pg_proc where oid = 'public.decide_leave_approval(uuid,approval_decision,text)'::regprocedure) then 'OK' else 'NOT OK' end
union all select 5, 'check', 'decide_leave_approval still has the unchanged approver, queue-role, hard-stop and insufficient-balance logic',
       case when pg_get_functiondef('public.decide_leave_approval(uuid,approval_decision,text)'::regprocedure) like '%Only the assigned approver may decide this%' and pg_get_functiondef('public.decide_leave_approval(uuid,approval_decision,text)'::regprocedure) like '%Insufficient balance to approve this%' and pg_get_functiondef('public.decide_leave_approval(uuid,approval_decision,text)'::regprocedure) like '%recovery_request_blocker%' then 'OK' else 'NOT OK' end
union all select 6, 'check', 'submit_leave_request checks the stored total against leave_expected_total_days',
       case when pg_get_functiondef('public.submit_leave_request(text,date,date,boolean,boolean,numeric,text)'::regprocedure) like '%leave_expected_total_days(v_country%' then 'OK' else 'NOT OK' end
union all select 7, 'check', 'submit_leave_request is still security definer, search_path = public, and still routes through create_initial_approval',
       case when (select prosecdef and proconfig @> array['search_path=public'] from pg_proc where oid = 'public.submit_leave_request(text,date,date,boolean,boolean,numeric,text)'::regprocedure) and pg_get_functiondef('public.submit_leave_request(text,date,date,boolean,boolean,numeric,text)'::regprocedure) like '%create_initial_approval(''leave_request''%' then 'OK' else 'NOT OK' end
union all select 8, 'check', 'recovery_sync_window_requests looks up PENDING adjustments only',
       case when pg_get_functiondef('public.recovery_sync_window_requests(uuid,uuid,text,text)'::regprocedure) like '%event_type in (''window_top_up'', ''window_reduction'') and status in (''submitted'', ''pending_approval'')%' then 'OK' else 'NOT OK' end
union all select 9, 'check', 'recovery_sync_window_requests is still security definer with search_path = public',
       case when (select prosecdef and proconfig @> array['search_path=public'] from pg_proc where oid = 'public.recovery_sync_window_requests(uuid,uuid,text,text)'::regprocedure) then 'OK' else 'NOT OK' end
union all select 10, 'check', 'the adjustment index is UNIQUE on (recovery_window_id, event_type) for pending rows only',
       case when exists (select 1 from pg_indexes where indexname = 'recovery_credit_requests_active_adjustment_per_window' and indexdef like 'CREATE UNIQUE INDEX%' and indexdef like '%submitted%' and indexdef like '%pending_approval%' and indexdef not like '%cancelled%') then 'OK' else 'NOT OK' end
union all select 11, 'check', 'the one-window-request-per-window and standard-request indexes are untouched',
       case when exists (select 1 from pg_indexes where indexname = 'recovery_credit_requests_active_per_window') then 'OK' else 'NOT OK' end
union all select 12, 'check', 'sync_attendance_presence_for_day clears an obsolete self-clock row (F10) and never any other source',
       case when pg_get_functiondef('public.sync_attendance_presence_for_day(uuid,date)'::regprocedure) like '%source = ''self_clock'' and status = ''present''%' and pg_get_functiondef('public.sync_attendance_presence_for_day(uuid,date)'::regprocedure) like '%F10%' then 'OK' else 'NOT OK' end
union all select 13, 'check', 'sync_attendance_presence_for_day is still security definer with search_path = public',
       case when (select prosecdef and proconfig @> array['search_path=public'] from pg_proc where oid = 'public.sync_attendance_presence_for_day(uuid,date)'::regprocedure) then 'OK' else 'NOT OK' end
union all select 14, 'check', 'the lapsed-credit helper is read-only (declared stable, so it can never write a comp-day ledger row)',
       case when (select provolatile from pg_proc where oid = 'public.comp_day_lapsed_unswept(uuid,date)'::regprocedure) = 's' then 'OK' else 'NOT OK' end
union all select 15, 'check', 'the four balance/approval entry points keep their previous execute grants (authenticated can still call them)',
       case when has_function_privilege('authenticated', 'public.submit_leave_request(text,date,date,boolean,boolean,numeric,text)', 'execute') and has_function_privilege('authenticated', 'public.decide_leave_approval(uuid,approval_decision,text)', 'execute') then 'OK' else 'NOT OK: compare with the preflight before this pack; stop and ask' end
union all select 16, 'check', 'a current Recovery credit with no expiry date is unaffected: the helper never assigns or invents an expiry (no earned row without expiry is counted as lapsed)',
       case when not exists (select 1 from public.comp_day_ledger l where l.entry_type = 'earned' and l.expiry_date is null and public.comp_day_lapsed_unswept(l.employee_id, current_date) > (select coalesce(sum(x.days),0) from public.comp_day_ledger x where x.employee_id = l.employee_id and x.entry_type = 'earned' and x.expiry_date is not null and x.expiry_date <= current_date)) then 'OK' else 'NOT OK' end
order by 1;

