-- READ-ONLY preflight for 20270123000900 / 20270123001000 / 20270123001100 (rows 77 to 79: leave balance confirmation, Recovery credit classification, automation switches and posting batches).
-- Changes nothing. Aggregate counts only: no names, no per-person amounts. Run BEFORE installing. Every 'check' row must say OK; 'information' rows are for the owner.
select 1 as row_no, 'check' as kind, 'row 56 pay_session_active() and row 62 inactive_session_row_guard() are installed' as what,
       case when to_regprocedure('public.pay_session_active()') is not null and to_regprocedure('public.inactive_session_row_guard()') is not null then 'OK' else 'NOT OK (install rows 56 and 62 first)' end as value
union all select 2, 'check', 'rows 69 to 71 are installed (ldr_facts, hr_decide_leave_day_review)',
       case when (select count(distinct p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('ldr_facts', 'hr_decide_leave_day_review')) = 2 then 'OK' else 'NOT OK (install rows 69 to 71 first)' end
union all select 3, 'check', 'rows 72 to 76 are installed (comp_day_replay is the row 76 version, comp_day_pick_lot, recovery_request_blocker, comp_day_spendable)',
       case when to_regprocedure('public.comp_day_replay(uuid,date)') is not null and to_regprocedure('public.comp_day_pick_lot(numeric[],date[],date[],uuid[],int,date)') is not null
             and to_regprocedure('public.recovery_request_blocker(uuid)') is not null and to_regprocedure('public.comp_day_spendable(uuid,date)') is not null
             and pg_get_functiondef('public.comp_day_replay(uuid,date)'::regprocedure) like '%q_lot%' then 'OK' else 'NOT OK (install rows 72 to 76 first)' end
union all select 4, 'check', 'decide_leave_approval, cancel_leave_request and has_role are present',
       case when exists (select 1 from pg_proc where proname = 'decide_leave_approval' and pronamespace = 'public'::regnamespace) and exists (select 1 from pg_proc where proname = 'cancel_leave_request' and pronamespace = 'public'::regnamespace)
             and exists (select 1 from pg_proc where proname = 'has_role' and pronamespace = 'public'::regnamespace) then 'OK' else 'NOT OK' end
union all select 5, 'check', 'country_timezone(text) and write_audit_log() are present',
       case when to_regprocedure('public.country_timezone(text)') is not null and to_regprocedure('public.write_audit_log()') is not null then 'OK' else 'NOT OK' end
union all select 6, 'information', 'rows 77 to 79 already installed? (leave_balance_confirmations / recovery_credit_classifications / automation_job_settings)',
       concat_ws(' / ', coalesce(to_regclass('public.leave_balance_confirmations')::text, 'no'), coalesce(to_regclass('public.recovery_credit_classifications')::text, 'no'), coalesce(to_regclass('public.automation_job_settings')::text, 'no'))
union all select 7, 'information', 'active employees (the group HR will confirm)', (select count(*)::text from employees where employment_status = 'active' and deleted_at is null)
union all select 8, 'information', 'active employees with NO annual ledger row at all (fresh_start or imported figure needed)',
       (select count(*)::text from employees e where e.employment_status = 'active' and e.deleted_at is null and not exists (select 1 from leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual'))
union all select 9, 'information', 'active employees with an annual opening-balance ledger row',
       (select count(*)::text from employees e where e.employment_status = 'active' and e.deleted_at is null and exists (select 1 from leave_ledger l where l.employee_id = e.id and l.leave_type_code = 'annual' and l.reference_type = 'opening_balance'))
union all select 10, 'information', 'active employees with at least one Recovery (comp day) ledger row',
       (select count(*)::text from employees e where e.employment_status = 'active' and e.deleted_at is null and exists (select 1 from comp_day_ledger c where c.employee_id = e.id))
union all select 11, 'information', 'open leave requests (submitted or pending approval): confirmation reports them separately and never counts them as taken',
       (select count(*)::text from leave_requests where status::text in ('submitted', 'pending_approval'))
union all select 12, 'information', 'approved leave requests that end after today (confirmation counts them as already deducted)',
       (select count(*)::text from leave_requests where status::text = 'approved' and end_date >= current_date)
union all select 13, 'check', 'no ledger row is already marked as posted by a confirmation or classification (must be 0 before install)',
       case when (select count(*) from leave_ledger where reference_type in ('balance_confirmation', 'recovery_classification')) + (select count(*) from comp_day_ledger where reference_type in ('balance_confirmation', 'recovery_classification')) = 0 then 'OK' else 'NOT OK' end
order by 1;
