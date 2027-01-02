-- HR Batch 1, row 94 part A (leave requests, leave ledger, balance changes): READ-ONLY preflight. Changes nothing.
-- Run it before migration 20270126000600_hr_leave_ledger_integrity.sql and before hrb1_r94a_90.
-- Rows 1 to 3 are the only 'check' rows and must say OK. Every other row is information: read it and keep it with the result.
--   NOT_INSTALLED         the definitions in force after migration 20270126000200 (R0A), with the four direct-write policies present
--   INSTALLED             migration 20270126000600 fully installed
--   INSTALLED_REVIEW_OFF  installed, and the owner switched the second-reviewer rule for confirmations off with hrb1_r94a_90
--   UNRECOGNISED          anything else (a partial installation, another version of the three replaced functions): STOP, change nothing.
-- STOP CONDITIONS: row 1, 2 or 3 not OK. Rows 4 and 5 are not stop conditions but decide what staff can do on the day (see each row).
-- Rows 40 to 42 (round 2) are information too, and name the HR work that the two round-2 rules create on the day: calendars to confirm,
-- who can confirm them, and waiting Annual Leave requests whose balance does not cover them.
with s as (
-- hrb1-r94a-state:begin (identical in every hrb1_r94a file; generated, do not edit one copy)
with f as (
  select
    to_regclass('public.leave_balance_change_reviews') is not null as has_table,
    to_regprocedure('public.submit_leave_request(text,date,date,boolean,boolean,numeric,text,boolean)') is not null as has_submit8,
    (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.submit_leave_request(text,date,date,boolean,boolean,numeric,text)')) as fp_submit7,
    (select l.lanname from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = to_regprocedure('public.submit_leave_request(text,date,date,boolean,boolean,numeric,text)')) as lang_submit7,
    (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.cancel_leave_request(uuid)')) as fp_cancel,
    coalesce((select p.prosrc like '%LEAVE-10%' from pg_proc p where p.oid = to_regprocedure('public.cancel_leave_request(uuid)')), false) as new_cancel,
    (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.lbc_accrual_one(uuid,jsonb)')) as fp_accrual,
    coalesce((select p.prosrc like '%HR Batch 1%' from pg_proc p where p.oid = to_regprocedure('public.lbc_accrual_one(uuid,jsonb)')), false) as new_accrual,
    (select count(*) from pg_policies where schemaname = 'public'
       and ((tablename = 'leave_requests' and policyname in ('leave_requests_insert', 'leave_requests_update_self', 'leave_requests_update_hr'))
         or (tablename = 'leave_ledger' and policyname = 'leave_ledger_insert_hr'))) as old_policies,
    (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and (
          (t.tgrelid = to_regclass('public.leave_requests') and t.tgname in ('leave_requests_integrity_guard', 'leave_requests_cancel_reversal'))
       or (t.tgrelid = to_regclass('public.approvals') and t.tgname = 'approvals_leave_source_guard')
       or (t.tgrelid = to_regclass('public.leave_ledger') and t.tgname = 'leave_ledger_integrity_guard')
       or (t.tgrelid = to_regclass('public.leave_balance_change_reviews') and t.tgname in ('leave_balance_change_reviews_immutable', 'audit_leave_balance_change_reviews')))) as guards_on,
    (select t.tgenabled::text from pg_trigger t where not t.tgisinternal and t.tgrelid = to_regclass('public.leave_balance_confirmations') and t.tgname = 'lbc_independent_review_guard') as review_guard,
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in (
       'leave_calendar_missing_year', 'leave_advance_limit_days', 'leave_balance_position', 'leave_requests_integrity_guard', 'leave_requests_cancel_reversal',
       'leave_approval_source_guard', 'leave_balance_change_reviews_immutable', 'lbcr_assert_actor', 'lbcr_json', 'hr_leave_balance_change_reviews',
       'hr_prepare_leave_balance_change', 'hr_prepare_leave_adjustment', 'hr_decide_leave_balance_change', 'lbc_independent_review_guard',
       'lbc_no_self_classification', 'leave_ledger_integrity_guard', 'leave_request_preview', 'leave_request_impact')) as new_functions,
    to_regprocedure('public.leave_expected_total_days(text,date,date,boolean,boolean,text)') is not null as has_days6,
    exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'leave_requests' and column_name = 'advance_days') as has_advance
)
select case
    when not has_table and not has_submit8 and not has_days6 and not has_advance and new_functions = 0 and guards_on = 0 and review_guard is null and old_policies = 4
         and fp_submit7 = '9c340fea389b7f34b8b294c0f5ab4897' and fp_cancel = '6b1ccef28291782f3cab193e26ee4d76' and fp_accrual = '5b65d227f9c64b3eeb3496c9592d0edd' then 'NOT_INSTALLED'
    when has_table and has_submit8 and has_days6 and has_advance and new_functions = 18 and guards_on = 6 and old_policies = 0 and lang_submit7 = 'sql' and new_cancel and new_accrual then
      case review_guard when 'O' then 'INSTALLED' when 'D' then 'INSTALLED_REVIEW_OFF' else 'UNRECOGNISED' end
    else 'UNRECOGNISED' end as state,
  format('table=%s submit8=%s days6=%s advance_column=%s new_functions=%s/18 guards_on=%s/6 review_guard=%s old_policies=%s/4 submit7=%s(%s) cancel=%s accrual=%s',
         has_table, has_submit8, has_days6, has_advance, new_functions, guards_on, coalesce(review_guard, 'absent'), old_policies, coalesce(fp_submit7, 'absent'), coalesce(lang_submit7, '-'),
         coalesce(fp_cancel, 'absent'), coalesce(fp_accrual, 'absent')) as detail
from f
-- hrb1-r94a-state:end
)
select 1 as n, 'check' as kind, 'state is recognised (NOT_INSTALLED before the migration; INSTALLED or INSTALLED_REVIEW_OFF on a repeat)' as item,
       case when (select state from s) in ('NOT_INSTALLED', 'INSTALLED', 'INSTALLED_REVIEW_OFF') then 'OK: ' || (select state from s) else 'STOP: ' || (select state from s) end as result
union all select 2, 'check', 'R0A (migration 20270126000200) is installed and unchanged: the decision functions are the corrected ones and anon cannot decide',
       case when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) = 'd69ceade1ca534a260b1789fe9f783ec'
             and (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')) in ('10872371eabca68eba147cac51906edb', 'b87ac1f8cd51d5ed0601fad055a17482' /* row 113 */, 'a1a242a9737ec699af3616ea4321a949' /* row 130 */)
             and not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute')
            then 'OK' else 'STOP: install or verify R0A first (r0a_20_verify_readonly.sql)' end
union all select 3, 'check', 'the other objects this migration builds on are present',
       case when to_regprocedure('public.lbc_assert_hr(uuid,text)') is not null and to_regprocedure('public.lbc_facts(uuid,date)') is not null
             and to_regprocedure('public.leave_ledger_restore_guard()') is not null and to_regprocedure('public.country_timezone(text)') is not null
             and to_regprocedure('public.hr_confirm_leave_balances(uuid,date,jsonb,jsonb,text,text,text)') is not null
             and to_regclass('public.leave_balance_confirmations') is not null and to_regclass('public.comp_day_ledger') is not null
            then 'OK' else 'STOP: an earlier migration is missing' end
union all select 4, 'information', 'SECOND REVIEWER: companies with active employees where fewer than two active HR Admins could act (a balance change there cannot be approved until a second HR Admin is granted)',
       coalesce((select string_agg(format('%s (%s): %s HR Admin(s)', c.legal_name, x.country_code, x.n), '; ' order by c.legal_name, x.country_code)
                 from (select e.company_id, e.country_code,
                              (select count(distinct ur.user_id) from public.user_roles ur
                                 where ur.role = 'hr_admin' and ur.revoked_at is null and (ur.company_id is null or ur.company_id = e.company_id)
                                   and (ur.country_code is null or ur.country_code = e.country_code) and public.user_is_active(ur.user_id)) as n
                       from public.employees e where e.deleted_at is null and e.employment_status <> 'terminated' group by e.company_id, e.country_code) x
                 join public.companies c on c.id = x.company_id where x.n < 2), 'none: every company and country has at least two')
union all select 5, 'information', 'PUBLIC HOLIDAYS: country and year (this year, next year) with NO holiday recorded. Recovery Leave and working-day requests touching such a year are refused, with the year named, until HR enters the holidays',
       coalesce((select string_agg(format('%s %s', cc.country_code, y.y), '; ' order by cc.country_code, y.y)
                 from (select distinct country_code from public.employees where deleted_at is null and employment_status <> 'terminated' and country_code is not null) cc
                 cross join (select extract(year from now())::int as y union all select extract(year from now())::int + 1) y
                 where not exists (select 1 from public.public_holidays h where h.country_code = cc.country_code and extract(year from h.holiday_date) = y.y)), 'none missing')
union all select 6, 'information', 'leave requests waiting for a decision now (they stay waiting; only a decision or a cancellation moves them)',
       (select count(*)::text from public.leave_requests where status in ('submitted', 'pending_approval'))
union all select 7, 'information', 'approved, not cancelled leave requests whose linked deductions do not add up to their days (older records; not changed, but cancelling one returns only what was deducted)',
       (select count(*)::text from public.leave_requests lr where lr.status = 'approved'
          and lr.total_days is distinct from (select coalesce(-sum(x.d), 0) from (
                 select l.amount_days as d from public.leave_ledger l where l.reference_type = 'leave_request' and l.reference_id = lr.id and l.entry_type = 'deduction'
                 union all select c.days from public.comp_day_ledger c where c.reference_type = 'leave_request' and c.reference_id = lr.id and c.entry_type = 'redeemed') x))
union all select 8, 'information', 'people with a negative Annual Leave balance now (advance outstanding), and how many of them are above the limit of 10 days (they can ask for no further advance)',
       (select format('%s negative, %s above 10', count(*) filter (where b < 0), count(*) filter (where b < -10))
          from (select employee_id, sum(amount_days) as b from public.leave_ledger where leave_type_code = 'annual' group by employee_id) t)
union all select 9, 'information', 'active HR Admins who are also employees (they can no longer confirm or change their own balance; another HR Admin does it)',
       (select count(distinct e.id)::text from public.employees e join public.user_roles ur on ur.user_id = e.user_id and ur.role = 'hr_admin' and ur.revoked_at is null where e.deleted_at is null)
union all select 10, 'information', 'employees recorded as their own manager (their requests are sent to themselves and can never be decided; correct the manager first)',
       (select count(*)::text from public.employees where deleted_at is null and manager_id = id)
union all select 11, 'information', 'automatic jobs switched ON (this migration needs none; Annual accrual must stay off until the owner decides otherwise)',
       coalesce((select string_agg(job_key, ', ' order by job_key) from public.automation_job_settings where enabled), 'none')
union all select 12, 'information', 'facts behind row 1', (select detail from s)
union all select 40, 'information', 'ROUND 2, CALENDARS TO CONFIRM: country and year (this year, next year) WITH holidays recorded. After the migration each counts only once an all-companies HR Admin has confirmed it on the Holidays page; until then Recovery Leave, and Annual Leave counted around public holidays, are refused for that year. Check each list is complete first',
       coalesce((select string_agg(format('%s %s (%s holidays)', h.country_code, h.y, h.n), '; ' order by h.country_code, h.y)
                 from (select country_code, extract(year from holiday_date)::int as y, count(*) as n from public.public_holidays
                       where extract(year from holiday_date)::int in (extract(year from now())::int, extract(year from now())::int + 1) group by 1, 2) h), 'none recorded')
union all select 41, 'information', 'ROUND 2, WHO CAN CONFIRM A CALENDAR: active HR Admins whose grant covers all companies (the people who may enter holidays). With none, no calendar can be confirmed',
       (select count(distinct ur.user_id)::text from public.user_roles ur where ur.role = 'hr_admin' and ur.revoked_at is null and ur.company_id is null and public.user_is_active(ur.user_id))
union all select 42, 'information', 'ROUND 2, BALANCES: waiting Annual Leave requests whose days are more than the person''s Annual balance on record now. After the migration each is approved only once HR has confirmed that balance and the employee and HR have agreed to the advance; until then the decision is refused and the request is kept',
       (select count(*)::text from public.leave_requests lr where lr.leave_type_code = 'annual' and lr.status in ('submitted', 'pending_approval')
          and lr.total_days > coalesce((select sum(l.amount_days) from public.leave_ledger l where l.employee_id = lr.employee_id and l.leave_type_code = 'annual'), 0))
-- Round 2 (owner answer 14): after the migration an employee no longer cancels APPROVED leave alone; the manager approves the cancellation.
union all select 30, 'information', 'CANCELLING APPROVED LEAVE: approved leave requests that have not started yet (after this migration each is cancelled or moved only when the manager approves; until then it stays booked and charged)',
       (select count(*)::text from public.leave_requests lr join public.employees e on e.id = lr.employee_id
         where lr.status = 'approved' and lr.deleted_at is null and lr.start_date > (now() at time zone public.country_timezone(e.country_code))::date)
union all select 31, 'information', 'of those, requests of people with NO active manager recorded (their ask to cancel has nobody to decide it: it waits, visibly, on Approvals for HR until a manager is assigned; C-level people are decided by another global CEO or CTO)',
       (select count(*)::text from public.leave_requests lr join public.employees e on e.id = lr.employee_id
         where lr.status = 'approved' and lr.deleted_at is null and lr.start_date > (now() at time zone public.country_timezone(e.country_code))::date
           and not exists (select 1 from public.employees m where m.id = e.manager_id and m.id <> e.id and m.deleted_at is null and m.employment_status <> 'terminated' and m.user_id is not null))
order by 1;
