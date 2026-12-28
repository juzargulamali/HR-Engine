-- READ-ONLY preflight for 20270126002000_hr_employment_lifecycle.sql (row 108). Changes nothing. Run before the migration.
-- Rows 1 and 2 must say OK. Rows 3 to 8 are counts only (no names): each is work that HR or Finance will meet after the file is installed.
with need(row_in_order, present) as (
  values ('93', to_regclass('public.employment_exits') is not null and to_regclass('public.employment_periods') is not null),
         ('94', to_regprocedure('public.leave_calendar_gap(text,date,date)') is not null or exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'leave_calendar_gap')),
         ('95', to_regclass('public.hr_personal_adjustment_settings') is not null),
         ('96', to_regclass('public.final_settlement_statements') is not null),
         ('97', to_regclass('public.payroll_release_exceptions') is not null and to_regclass('public.leave_pay_findings') is not null),
         ('the leave change requests', to_regclass('public.leave_change_requests') is not null and to_regprocedure('public.leave_change_open_step(uuid)') is not null),
         ('104', exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'proj_dp_check_input_version')),
         ('105', to_regclass('public.exit_leave_records') is not null and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'exit_leave_finance_check')
                   and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'recovery_break_evaluate' and prosrc like '%employment_ended_on%')),
         ('106', exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'leave_rejection_reason_guard')),
         ('107', to_regclass('public.crm_file_request_history') is not null))
select 1 as row_no, 'earlier files this one builds on, checked one by one' as check_name,
       coalesce((select 'MISSING: stop. Not installed or only partly installed: row ' || string_agg(row_in_order, ', ') from need where not present), 'OK') as result
union all select 2, 'already installed? (re-apply is safe)',
       case when to_regclass('public.employment_cases') is null then 'OK: not yet'
            when to_regclass('public.leave_return_hour_notes') is null or not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'lc_pay_review_list') then 'OK: an earlier form of this file (apply the current one over it)'
            else 'OK: yes' end
union all select 3, 'exits already scheduled (they keep running as scheduled; no case is made for them)', count(*)::text from public.employment_exits where status = 'scheduled'
union all select 4, 'current contracts (probation and notice stay "not recorded" until HR confirms each one)', count(*)::text from public.employment_contracts where is_current
union all select 5, 'rehired people with an earlier period whose balance is not reconciled (after install HR separates each period by a deliberate action, oldest first; nothing moves at install)', count(distinct employee_id)::text
  from public.employment_periods where annual_balance_status = 'payment_not_tracked'
union all select 6, 'of those, people with two or more unresolved earlier periods', count(*)::text
  from (select employee_id from public.employment_periods where annual_balance_status = 'payment_not_tracked' group by employee_id having count(*) > 1) x
union all select 7, 'approved Recovery Leave or Recovery-funded bookings ending after a recorded last day (they start holding the settlement until recorded and checked)', count(distinct r.id)::text
  from public.leave_requests r join public.employees e on e.id = r.employee_id
 where e.employment_status = 'terminated' and r.deleted_at is null and r.status in ('submitted','pending_approval','approved') and r.end_date > e.termination_date
   and (r.leave_type_code = 'recovery' or exists (select 1 from public.comp_day_ledger c where c.reference_type = 'leave_request' and c.reference_id = r.id))
union all select 8, 'payroll runs not yet sent (a later leave correction can hold the run of that month)', count(*)::text
  from public.payroll_export_runs where sent_at is null and status not in ('rejected', 'cancelled')
union all select 9, 'exit processing is in its normal active state (never install an update while it is off)',
       case when to_regprocedure('public.employment_exits_recovery_guard()') is null then 'OK' else 'STOP: exit processing is switched off or paused. Switch back on (hrb1_r93_90 header) or resume (hrb1_r93_92) and verify before any further update' end
order by 1;
