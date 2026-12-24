-- HR Batch 1, R0D part B (Recovery Leave integrity): READ-ONLY preflight. Changes nothing.
-- Run it before migration 20270126000600_hr_leave_ledger_integrity.sql (part B) and before hrb1_r94b_90_forward_recovery.sql.
-- Rows 1 to 3 are the 'check' rows: each must say OK. Stop if any says STOP. The rest is information to keep with the result:
-- counts only, no names. Nothing here is a decision about anybody's balance.
--   NOT_INSTALLED  none of part B is present: install the migration
--   INSTALLED      all of part B is present: installing again changes nothing; run hrb1_r94b_20_verify_readonly.sql
--   PARTIAL        some of part B is present: stop and report (the migration is one transaction, so this should not happen)
with parts as (
  select
    (to_regclass('public.hr_integrity_switches') is not null)::int
    + (to_regclass('public.recovery_limit_exceptions') is not null)::int
    + (to_regclass('public.recovery_credit_holds') is not null)::int
    + (to_regclass('public.recovery_credit_extensions') is not null)::int
    + (to_regclass('public.leave_day_work_confirmations') is not null)::int
    + (to_regprocedure('public.recovery_ledger_guard()') is not null)::int
    + (to_regprocedure('public.recovery_limit_guard()') is not null)::int
    + (to_regprocedure('public.hr_extend_recovery_credit(uuid, date, text, text)') is not null)::int
    + (to_regprocedure('public.manager_confirm_leave_day_work(uuid, date, numeric, text)') is not null)::int
    + (to_regprocedure('public.attendance_self_correction_guard()') is not null)::int
    + (to_regprocedure('public.recovery_usable_guard()') is not null)::int
    + (to_regprocedure('public.recovery_credit_position(uuid)') is not null)::int
    + (select count(*) from pg_trigger where not tgisinternal and tgname in ('comp_day_ledger_integrity_guard', 'leave_requests_recovery_limit_before', 'leave_requests_recovery_limit_after',
                                                      'attendance_session_corrections_no_self', 'attendance_sessions_no_self_close',
                                                      'leave_requests_recovery_usable_before', 'approvals_recovery_usable_guard', 'comp_day_ledger_hold_absorb_refund'))::int as present
), rows as (
  select 1 as row_no, 'check' as kind, 'R0A (20270126000200) is installed' as item,
         case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null then 'OK' else 'STOP' end as result,
         'Install 20270126000200_approval_decision_identity.sql first if this says STOP.' as detail
  union all
  select 2, 'check', 'The earlier Recovery Leave, leave day review and attendance objects exist',
         case when to_regprocedure('public.comp_day_replay_lots(uuid, date)') is not null
               and to_regprocedure('public.hr_decide_leave_day_review(uuid, date, text, text, text)') is not null
               and to_regclass('public.leave_balance_confirmations') is not null
               and to_regclass('public.attendance_session_corrections') is not null
               and to_regclass('public.automation_job_settings') is not null then 'OK' else 'STOP' end,
         'Every migration up to 20270126000200 must be installed, in file-name order.'
  union all
  select 3, 'check', 'Part B state',
         case when present in (0, 20) then 'OK' else 'STOP' end,
         case present when 0 then 'NOT_INSTALLED' when 20 then 'INSTALLED' else 'PARTIAL (' || present || ' of 20 parts present): stop and report' end
  from parts
  union all
  select 4, 'info', 'Automation switches (this work changes neither)', 'INFO',
         coalesce((select string_agg(job_key || '=' || case when enabled then 'ON' else 'OFF' end, ', ' order by job_key) from public.automation_job_settings), 'no rows')
  union all
  select 5, 'info', 'HR Admins who also have an employee record (they can no longer change their own Recovery balance or attendance)', 'INFO',
         (select count(distinct e.id)::text from public.employees e join public.user_roles ur on ur.user_id = e.user_id and ur.role = 'hr_admin' where e.deleted_at is null)
  union all
  select 6, 'info', 'Recovery Leave requests waiting for approval today (an over-limit one will need an HR exception before it can be approved)', 'INFO',
         (select count(*)::text from public.leave_requests where leave_type_code = 'recovery' and status = 'pending_approval' and deleted_at is null)
  union all
  select 7, 'info', 'Existing Recovery ledger rows (none is changed or re-checked by the migration)', 'INFO',
         (select count(*)::text from public.comp_day_ledger)
  union all
  select 8, 'info', 'Public holidays on record from 2027 onwards, per country (a missing holiday is counted as a working day by the limit)', 'INFO',
         coalesce((select string_agg(country_code || '=' || n, ', ' order by country_code) from (select country_code, count(*) as n from public.public_holidays where holiday_date >= date '2027-01-01' group by country_code) h), 'none on record')
  union all
  -- Round 2: a Recovery credit with no date is not used by a booking after installation until HR records its verified dates.
  select 9, 'info', 'People with a Recovery credit that has no date (an upper count: a credit already used up is included). After installation a booking cannot use such days until HR records their dates', 'INFO',
         (select count(distinct l.employee_id)::text || ' people, ' || count(*)::text || ' credit row(s)' from public.comp_day_ledger l
           where l.days > 0 and ((l.entry_type::text = 'earned' and l.expiry_date is null) or l.entry_type::text = 'adjustment'))
  union all
  select 10, 'info', 'Recovery Leave requests waiting today whose requester has a credit with no date (each may be refused at approval, with a sentence naming HR, until HR has reviewed the credit)', 'INFO',
         (select count(*)::text from public.leave_requests r where r.leave_type_code = 'recovery' and r.status::text in ('submitted', 'pending_approval') and r.deleted_at is null
            and exists (select 1 from public.comp_day_ledger l where l.employee_id = r.employee_id and l.days > 0 and ((l.entry_type::text = 'earned' and l.expiry_date is null) or l.entry_type::text = 'adjustment')))
  union all
  select 11, 'info', 'Leave types other than Recovery Leave that are funded from Recovery days first (their approval is refused too while it would draw on days waiting for HR)', 'INFO',
         coalesce((select string_agg(distinct leave_type_code, ', ' order by leave_type_code) from public.deduction_priority_rules where source_ledger = 'comp_day' and leave_type_code <> 'recovery'), 'none')
)
select row_no, kind, item, result, detail from rows order by row_no;
