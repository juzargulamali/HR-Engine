-- HR Batch 1, row 94 part A (leave requests, leave ledger, balance changes): READ-ONLY verification. Changes nothing. Usable at every stage.
-- 'check' rows must say OK after migration 20270126000600. Before it they say NOT YET (row 1 says NOT_INSTALLED).
-- After hrb1_r94a_90 row 1 says INSTALLED_REVIEW_OFF and row 6 says OFF BY OWNER DECISION; every other check stays OK.
-- Row 15 covers the correction section (HR's agreement to advance leave). It says OFF BY OWNER DECISION when the owner has switched that one
-- rule off in hr_integrity_switches.
-- Rows 40 to 46 cover round 2: a public holiday calendar counts only once HR has confirmed it, and advance Annual Leave is worked out again
-- before any deduction. Rows 47 and 48 are information: what HR has to do next (calendars to confirm, requests held for a balance check).
-- Rows 49 and 50 (round 2, added at integration): a past first day needs a reason at the database (Q12); the Recovery Leave figure shown as
-- available is the usable one (Q07, Q17).
-- Rows 30 to 32 and 34 cover round 2 (owner answer 14): approved leave is cancelled or changed only with the manager's approval, and unused days
-- after the start need the manager's confirmation before HR returns them. Row 32 says OFF BY OWNER DECISION when the owner has switched
-- that one rule off (hrb1_r94a_90, optional second step). There is no switch for the manager's approval of a cancellation.
-- STOP CONDITION: any 'check' row that says FAIL.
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
), i as (select (select state from s) in ('INSTALLED', 'INSTALLED_REVIEW_OFF') as yes)
select 1 as n, 'check' as kind, 'state' as item,
       case (select state from s) when 'INSTALLED' then 'OK: INSTALLED' when 'INSTALLED_REVIEW_OFF' then 'OK: INSTALLED_REVIEW_OFF (second-reviewer rule switched off by the owner)'
            when 'NOT_INSTALLED' then 'NOT YET: NOT_INSTALLED' else 'FAIL: UNRECOGNISED' end as result
union all select 2, 'check', 'no direct-write policy is left on leave_requests or leave_ledger',
       case when (select count(*) from pg_policies where schemaname = 'public' and ((tablename = 'leave_requests' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')) or (tablename = 'leave_ledger' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')))) = 0 then 'OK'
            when not (select yes from i) then 'NOT YET' else 'FAIL' end
union all select 3, 'check', 'signed-in and anonymous API roles hold no INSERT, UPDATE or DELETE on leave_requests, leave_ledger or leave_balance_change_reviews',
       case when not (select yes from i) then 'NOT YET'
            when not exists (select 1 from (values ('anon'), ('authenticated')) r(role) cross join (values ('public.leave_requests'), ('public.leave_ledger'), ('public.leave_balance_change_reviews')) t(tbl)
                             cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) p(priv) where has_table_privilege(r.role, t.tbl, p.priv)) then 'OK' else 'FAIL' end
union all select 4, 'check', 'the six guards are present and enabled (leave_requests x2, approvals, leave_ledger, review table x2)',
       case when not (select yes from i) then 'NOT YET' else 'OK' end
union all select 5, 'check', 'every function of this migration runs with a fixed search path, and none is executable by anon',
       case when not (select yes from i) then 'NOT YET'
            when (select bool_and(p.proconfig::text like '%search_path=%' and not has_function_privilege('anon', p.oid, 'execute'))
                  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in (
                    'leave_calendar_missing_year', 'leave_advance_limit_days', 'leave_balance_position', 'leave_requests_integrity_guard', 'leave_requests_cancel_reversal',
                    'leave_approval_source_guard', 'leave_balance_change_reviews_immutable', 'lbcr_assert_actor', 'lbcr_json', 'hr_leave_balance_change_reviews',
                    'hr_prepare_leave_balance_change', 'hr_prepare_leave_adjustment', 'hr_decide_leave_balance_change', 'lbc_independent_review_guard',
                    'lbc_no_self_classification', 'leave_ledger_integrity_guard', 'leave_request_preview', 'leave_request_impact', 'submit_leave_request', 'cancel_leave_request', 'lbc_accrual_one')
                     or p.oid = to_regprocedure('public.leave_expected_total_days(text,date,date,boolean,boolean,text)')) then 'OK' else 'FAIL' end
union all select 6, 'check', 'the second-reviewer rule for balance confirmations is on',
       case (select state from s) when 'INSTALLED' then 'OK' when 'INSTALLED_REVIEW_OFF' then 'OFF BY OWNER DECISION (hrb1_r94a_90); re-apply the migration to switch it back on' when 'NOT_INSTALLED' then 'NOT YET' else 'FAIL' end
union all select 7, 'check', 'signed-in people can call the entry points (nine functions: submit has two forms); the helpers and guards are not callable by them',
       case when not (select yes from i) then 'NOT YET'
            when (select bool_and(has_function_privilege('authenticated', p.oid, 'execute')) and count(*) = 9 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname in ('submit_leave_request', 'cancel_leave_request', 'hr_leave_balance_change_reviews', 'hr_prepare_leave_balance_change',
                    'hr_prepare_leave_adjustment', 'hr_decide_leave_balance_change', 'leave_request_preview', 'leave_request_impact'))
             and (select bool_and(not has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and (p.proname in ('leave_calendar_missing_year', 'leave_advance_limit_days', 'leave_balance_position', 'leave_requests_integrity_guard',
                    'leave_requests_cancel_reversal', 'leave_approval_source_guard', 'leave_balance_change_reviews_immutable', 'lbcr_assert_actor', 'lbcr_json',
                    'lbc_independent_review_guard', 'lbc_no_self_classification', 'leave_ledger_integrity_guard', 'lbc_accrual_one')
                     or p.oid = to_regprocedure('public.leave_expected_total_days(text,date,date,boolean,boolean,text)'))) then 'OK' else 'FAIL' end
union all select 8, 'check', 'the review table has row level security on',
       case when not (select yes from i) then 'NOT YET' when (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.leave_balance_change_reviews')) then 'OK' else 'FAIL' end
union all select 9, 'check', 'R0A is intact: the decision functions are unchanged and anon cannot decide',
       case when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) = 'd69ceade1ca534a260b1789fe9f783ec'
             and (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')) in ('10872371eabca68eba147cac51906edb', 'b87ac1f8cd51d5ed0601fad055a17482' /* row 113 */, 'a1a242a9737ec699af3616ea4321a949' /* row 130 */)
             and not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'OK' else 'FAIL' end
union all select 10, 'check', 'the advance limit is 10 days',
       case when to_regprocedure('public.leave_advance_limit_days()') is null then 'NOT YET'
            when (select count(*) from pg_proc p where p.oid = to_regprocedure('public.leave_advance_limit_days()') and regexp_replace(p.prosrc, '\s+', ' ', 'g') like '%select 10%') = 1 then 'OK' else 'FAIL' end
union all select 11, 'check', 'Annual accrual is still switched off',
       case when coalesce((select enabled from public.automation_job_settings where job_key = 'leave_accrual'), false) then 'FAIL: leave_accrual is ON' else 'OK' end
union all select 12, 'information', 'balance changes waiting for a second reviewer', case when to_regclass('public.leave_balance_change_reviews') is null then 'not installed'
            else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.leave_balance_change_reviews where status = ''waiting''', false, true, '')))[1]::text end
union all select 13, 'information', 'leave requests that carry advance days', case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'leave_requests' and column_name = 'advance_days') then 'not installed'
                                                                               else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.leave_requests where advance_days is not null', false, true, '')))[1]::text end
union all select 14, 'information', 'facts behind row 1', (select detail from s)
union all select 15, 'check', 'advance Annual Leave needs HR''s agreement before final approval (correction section: table, two triggers, decision function, switch on)',
       case when not (select yes from i) and to_regclass('public.leave_advance_agreements') is null then 'NOT YET'
            when to_regclass('public.leave_advance_agreements') is null
              or (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = to_regclass('public.leave_requests')
                    and t.tgname in ('leave_requests_advance_agreement_after', 'leave_requests_advance_agreement_before')) <> 2
              or to_regprocedure('public.hr_decide_leave_advance(uuid, text, text)') is null
              or has_function_privilege('anon', 'public.hr_decide_leave_advance(uuid, text, text)', 'execute')
              or has_function_privilege('authenticated', 'public.leave_advance_agreement_guard()', 'execute')
              or not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.leave_advance_agreements')) then 'FAIL'
            when not coalesce((xpath('/row/c/text()', query_to_xml('select coalesce((select enabled from public.hr_integrity_switches where key = ''leave_advance_hr_agreement''), true) as c', false, true, '')))[1]::text = 'true', false)
              then 'OFF BY OWNER DECISION (hr_integrity_switches, key leave_advance_hr_agreement); set enabled = true to switch it back on'
            else 'OK' end
union all select 16, 'information', 'advance leave waiting for HR''s agreement', case when to_regclass('public.leave_advance_agreements') is null then 'not installed'
            else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.leave_advance_agreements where status = ''requested''', false, true, '')))[1]::text end
union all select 40, 'check', 'ROUND 2 calendar: the confirmation table is present with row level security, one current row per country and year, an audit trigger, and no write for signed-in or anonymous people',
       case when to_regclass('public.leave_calendar_confirmations') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.leave_calendar_confirmations'))
             and to_regclass('public.leave_calendar_confirmations_one_current') is not null
             and exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = to_regclass('public.leave_calendar_confirmations') and t.tgname = 'audit_leave_calendar_confirmations')
             and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leave_calendar_confirmations' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL'))
             and not exists (select 1 from (values ('anon'), ('authenticated')) r(role) cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)
                             where has_table_privilege(r.role, 'public.leave_calendar_confirmations', p.priv))
             and not has_table_privilege('anon', 'public.leave_calendar_confirmations', 'SELECT') then 'OK' else 'FAIL' end
union all select 41, 'check', 'ROUND 2 calendar: the day count asks for a confirmed calendar (the missing-year check, the request and the preview all use leave_calendar_gap)',
       case when to_regprocedure('public.leave_calendar_gap(text,date,date,text)') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when to_regprocedure('public.leave_calendar_year_state(text,integer)') is not null and to_regprocedure('public.leave_calendar_fingerprint(text,integer)') is not null
             and to_regprocedure('public.leave_calendar_gap_message(jsonb)') is not null
             and (select p.prosrc like '%leave_calendar_gap(%' from pg_proc p where p.oid = to_regprocedure('public.leave_calendar_missing_year(text,date,date,text)'))
             and (select p.prosrc like '%leave_calendar_gap(%' from pg_proc p where p.oid = to_regprocedure('public.submit_leave_request(text,date,date,boolean,boolean,numeric,text,boolean)'))
             and (select p.prosrc like '%leave_calendar_gap(%' from pg_proc p where p.oid = to_regprocedure('public.leave_request_preview(text,date,date,boolean,boolean)'))
             and (select p.prosrc like '%leave_calendar_confirmations%' from pg_proc p where p.oid = to_regprocedure('public.leave_calendar_year_state(text,integer)')) then 'OK' else 'FAIL' end
union all select 42, 'check', 'ROUND 2 calendar: signed-in people can call the confirmation and the status read, anonymous people cannot, and the confirmation checks for an HR Admin who may enter holidays and an active account',
       case when to_regprocedure('public.hr_confirm_leave_calendar(text,integer,text)') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when has_function_privilege('authenticated', 'public.hr_confirm_leave_calendar(text,integer,text)', 'execute')
             and not has_function_privilege('anon', 'public.hr_confirm_leave_calendar(text,integer,text)', 'execute')
             and to_regprocedure('public.leave_calendar_status()') is not null
             and has_function_privilege('authenticated', 'public.leave_calendar_status()', 'execute') and not has_function_privilege('anon', 'public.leave_calendar_status()', 'execute')
             and not has_function_privilege('authenticated', 'public.leave_calendar_gap(text,date,date,text)', 'execute')
             and not has_function_privilege('authenticated', 'public.leave_calendar_year_state(text,integer)', 'execute')
             and (select p.prosrc like '%has_role(''hr_admin''%' and p.prosrc like '%pay_session_active()%' from pg_proc p where p.oid = to_regprocedure('public.hr_confirm_leave_calendar(text,integer,text)'))
            then 'OK' else 'FAIL' end
union all select 43, 'check', 'ROUND 2 advance: the ledger guard works the advance out again before it accepts a deduction (leave_advance_recheck), and the recheck is not callable from the API',
       case when to_regprocedure('public.leave_advance_recheck(uuid,numeric)') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when (select p.prosrc like '%leave_advance_recheck(%' and p.prosrc like '%advance_balance_unknown%' and p.prosrc like '%advance_consent_needed%'
                    from pg_proc p where p.oid = to_regprocedure('public.leave_ledger_integrity_guard()'))
             and exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = to_regclass('public.leave_ledger') and t.tgname = 'leave_ledger_integrity_guard')
             and not has_function_privilege('authenticated', 'public.leave_advance_recheck(uuid,numeric)', 'execute')
             and not has_function_privilege('anon', 'public.leave_advance_recheck(uuid,numeric)', 'execute') then 'OK' else 'FAIL' end
union all select 44, 'check', 'ROUND 2 advance: an absent or out-of-date balance confirmation is told apart from a confirmed one (leave_annual_confirmation_state, used by the balance position and by the recheck)',
       case when to_regprocedure('public.leave_annual_confirmation_state(uuid)') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when (select p.prosrc like '%leave_annual_confirmation_state(%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'leave_balance_position' limit 1)
             and (select p.prosrc like '%leave_annual_confirmation_state(%' from pg_proc p where p.oid = to_regprocedure('public.leave_advance_recheck(uuid,numeric)'))
             and not has_function_privilege('authenticated', 'public.leave_annual_confirmation_state(uuid)', 'execute') then 'OK' else 'FAIL' end
union all select 45, 'check', 'ROUND 2 advance: the employee''s own confirmation of a changed advance, and HR''s list of held requests, are callable by signed-in people and not by anonymous people; the agreement keeps what was agreed and what was posted',
       case when to_regprocedure('public.confirm_leave_advance(uuid,numeric)') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when has_function_privilege('authenticated', 'public.confirm_leave_advance(uuid,numeric)', 'execute') and not has_function_privilege('anon', 'public.confirm_leave_advance(uuid,numeric)', 'execute')
             and to_regprocedure('public.hr_leave_advance_rechecks()') is not null
             and has_function_privilege('authenticated', 'public.hr_leave_advance_rechecks()', 'execute') and not has_function_privilege('anon', 'public.hr_leave_advance_rechecks()', 'execute')
             and (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'leave_advance_agreements'
                    and column_name in ('consented_at', 'earlier_decisions', 'posted_days', 'posted_at', 'posted_by')) = 5
             and (select p.prosrc like '%leave_advance_recheck(%' from pg_proc p where p.oid = to_regprocedure('public.hr_decide_leave_advance(uuid, text, text)')) then 'OK' else 'FAIL' end
union all select 46, 'check', 'ROUND 2 advance: an executive''s own leave is not approved automatically while a decision would be held (create_initial_approval asks leave_request_needs_hr_first; migration 20270126000700)',
       case when to_regprocedure('public.leave_request_needs_hr_first(uuid)') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_initial_approval' and p.prosrc like '%recovery_limit_exceptions%')
              then 'NOT YET: migration 20270126000700 is not installed'
            when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_initial_approval' and p.prosrc like '%leave_request_needs_hr_first(%')
             and not has_function_privilege('authenticated', 'public.leave_request_needs_hr_first(uuid)', 'execute') then 'OK' else 'FAIL' end
union all select 47, 'information', 'ROUND 2, FOR HR: country and year (this year, next year) whose public holiday calendar does not count yet. Recovery Leave, and Annual Leave counted around public holidays, are refused for such a year until an all-companies HR Admin confirms it on the Holidays page',
       case when to_regprocedure('public.leave_calendar_year_state(text,integer)') is null then 'not installed'
            else coalesce((xpath('/row/c/text()', query_to_xml($q$select string_agg(format('%s %s: %s', cc.country_code, y.y, case public.leave_calendar_year_state(cc.country_code, y.y)
                              when 'none_entered' then 'no holiday entered' when 'not_confirmed' then 'entered, not confirmed' else 'changed after it was confirmed' end), '; ' order by cc.country_code, y.y) as c
                 from (select distinct country_code from public.employees where deleted_at is null and employment_status <> 'terminated' and country_code is not null) cc
                 cross join (select extract(year from now())::int as y union all select extract(year from now())::int + 1) y
                 where public.leave_calendar_year_state(cc.country_code, y.y) <> 'confirmed'$q$, false, true, '')))[1]::text, 'none: no country with active employees has an unconfirmed calendar for this year or next year') end
union all select 48, 'information', 'ROUND 2, FOR HR: waiting Annual Leave requests that cannot be approved yet (balance not confirmed and short; the employee has not agreed to the advance now needed; or above the limit). They are kept; nothing is taken off',
       case when to_regprocedure('public.leave_advance_recheck(uuid,numeric)') is null then 'not installed'
            else (xpath('/row/c/text()', query_to_xml($q$select format('%s unknown balance, %s waiting for the employee, %s above the limit',
                              count(*) filter (where s = 'balance_unknown'), count(*) filter (where s = 'consent_needed'), count(*) filter (where s = 'over_limit')) as c
                 from (select public.leave_advance_recheck(lr.id, null) ->> 'state' as s from public.leave_requests lr
                       where lr.leave_type_code = 'annual' and lr.status in ('submitted', 'pending_approval')) t$q$, false, true, '')))[1]::text end
union all select 49, 'check', 'ROUND 2 past dates (Q12): a signed-in person''s new leave request whose first day has passed, by their own calendar day, is refused without a reason (the request guard, enabled on leave_requests); the age of the dates is never a reason to refuse',
       case when to_regprocedure('public.leave_requests_integrity_guard()') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when (select p.prosrc like '%past_date_reason_needed%' and p.prosrc like '%country_timezone(e.country_code)%' and p.prosrc like '%new.start_date <%'
                    from pg_proc p where p.oid = to_regprocedure('public.leave_requests_integrity_guard()'))
             and exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = to_regclass('public.leave_requests')
                           and t.tgfoid = to_regprocedure('public.leave_requests_integrity_guard()') and (t.tgtype & 4) = 4) then 'OK'
            when not (select yes from i) then 'NOT YET' else 'FAIL' end
union all select 50, 'check', 'ROUND 2 Recovery Leave (Q07, Q17): the "available" figure shown for Recovery Leave is the usable one (days on hold or with no date are left out, as in the refusals)',
       case when to_regprocedure('public.leave_balance_position(uuid,text,numeric,uuid)') is null then case when (select yes from i) then 'FAIL' else 'NOT YET' end
            when (select p.prosrc like '%public.recovery_credit_position($1) ->> %usable%' and p.prosrc like '%recovery_review_blocks_use%'
                    from pg_proc p where p.oid = to_regprocedure('public.leave_balance_position(uuid,text,numeric,uuid)'))
             and to_regprocedure('public.recovery_credit_position(uuid)') is not null then 'OK'
            when not (select yes from i) then 'NOT YET' else 'FAIL' end
union all select 30, 'check', 'approved leave is cancelled or changed only with the manager''s approval (step type, table with row level security and no write policy, two triggers on approvals, the cancel function asks instead of reversing, the request guard refuses a direct cancellation)',
       case when not (select yes from i) and to_regclass('public.leave_change_requests') is null then 'NOT YET'
            when to_regclass('public.leave_change_requests') is null
              or not exists (select 1 from pg_enum en where en.enumtypid = to_regtype('public.approvable_entity') and en.enumlabel = 'leave_change')
              or not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.leave_change_requests'))
              or (select count(*) from pg_policies where schemaname = 'public' and tablename = 'leave_change_requests' and cmd <> 'SELECT') <> 0
              or (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = to_regclass('public.approvals')
                    and t.tgname in ('approvals_leave_change_apply', 'approvals_leave_change_step_guard')) <> 2
              or not coalesce((select p.prosrc like '%request_leave_change%' and p.prosrc not like '%insert into%' from pg_proc p where p.oid = to_regprocedure('public.cancel_leave_request(uuid)')), false)
              or not coalesce((select p.prosrc like '%Approved leave is cancelled only after the manager approves%' from pg_proc p where p.oid = to_regprocedure('public.leave_requests_integrity_guard()')), false)
              then 'FAIL' else 'OK' end
union all select 31, 'check', 'changes to approved leave: signed-in people can call the seven entry points; anon can call none; the seven helpers and guards are callable by neither; every one runs with a fixed search path',
       case when not (select yes from i) and to_regprocedure('public.withdraw_leave_change(uuid)') is null then 'NOT YET'
            when (select count(*) filter (where has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and p.proconfig::text like '%search_path=%')
                  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in (
                    'request_leave_change', 'withdraw_leave_change', 'leave_change_send_to_manager', 'leave_request_change_state', 'my_leave_change_states', 'leave_changes_to_act_on', 'leave_local_today')) = 7
             and (select count(*) filter (where not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and p.proconfig::text like '%search_path=%')
                  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in (
                    'leave_request_charge', 'leave_change_resolve_approver', 'leave_change_json', 'leave_change_open_step', 'leave_change_apply_decision', 'leave_change_step_guard', 'leave_return_manager_evidence_guard')) = 7
             and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in (
                    'request_leave_change', 'withdraw_leave_change', 'leave_change_send_to_manager', 'leave_request_change_state', 'my_leave_change_states', 'leave_changes_to_act_on', 'leave_local_today',
                    'leave_request_charge', 'leave_change_resolve_approver', 'leave_change_json', 'leave_change_open_step', 'leave_change_apply_decision', 'leave_change_step_guard', 'leave_return_manager_evidence_guard')) = 14
              then 'OK' else 'FAIL' end
union all select 32, 'check', 'unused days after the leave started are returned by HR only after the manager confirmed them (two triggers on the review table, switch on)',
       case when not (select yes from i) and to_regprocedure('public.leave_return_manager_evidence_guard()') is null then 'NOT YET'
            when to_regprocedure('public.leave_return_manager_evidence_guard()') is null
              or (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O' and t.tgrelid = to_regclass('public.leave_balance_change_reviews')
                    and t.tgname in ('leave_return_manager_evidence_before', 'leave_return_manager_evidence_after')) <> 2 then 'FAIL'
            when to_regclass('public.hr_integrity_switches') is null then 'FAIL: the switch table of part B is missing'
            when not coalesce((xpath('/row/c/text()', query_to_xml('select coalesce((select enabled from public.hr_integrity_switches where key = ''leave_return_manager_evidence''), true) as c', false, true, '')))[1]::text = 'true', false)
              then 'OFF BY OWNER DECISION (hr_integrity_switches, key leave_return_manager_evidence); set enabled = true to switch it back on'
            else 'OK' end
union all select 34, 'check', 'signed-in and anonymous API roles hold no INSERT, UPDATE or DELETE on leave_change_requests (it is written only by its functions)',
       case when to_regclass('public.leave_change_requests') is null then 'NOT YET'
            when not exists (select 1 from (values ('anon'), ('authenticated')) r(role) cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)
                             where has_table_privilege(r.role, 'public.leave_change_requests', p.priv)) then 'OK' else 'FAIL' end
union all select 51, 'check', 'REMAINING CORRECTIONS (Q11, Q12): a leave request inside probation, started more than seven days before it was sent, in a month whose payroll was submitted, or a half-day in Poland, cannot be approved by the reviewer alone',
       case when to_regclass('public.leave_request_reviews') is null
              or (select count(*) from pg_trigger t where t.tgrelid = to_regclass('public.leave_requests') and not t.tgisinternal and t.tgenabled = 'O'
                    and t.tgname in ('leave_requests_second_review_after', 'leave_requests_second_review_before')) <> 2
              or to_regprocedure('public.leave_decide_request_review(uuid, text, text, text, text, jsonb)') is null
              or to_regprocedure('public.leave_request_reviews_to_decide()') is null
              or has_function_privilege('anon', 'public.leave_decide_request_review(uuid, text, text, text, text, jsonb)', 'execute')
              or has_function_privilege('anon', 'public.leave_request_reviews_to_decide()', 'execute')
              -- (Q15) the safe HR contact for a kind of leave the form does not list: signed-in people only, names only
              or to_regprocedure('public.leave_my_hr_contacts()') is null
              or has_function_privilege('anon', 'public.leave_my_hr_contacts()', 'execute')
              or not has_function_privilege('authenticated', 'public.leave_my_hr_contacts()', 'execute')
              or not has_function_privilege('authenticated', 'public.leave_decide_request_review(uuid, text, text, text, text, jsonb)', 'execute')
              or has_function_privilege('authenticated', 'public.leave_request_review_guard()', 'execute')
              or has_function_privilege('authenticated', 'public.leave_request_review_kinds(uuid, date, date, boolean, timestamptz)', 'execute')
              or has_function_privilege('authenticated', 'public.leave_request_review_states(uuid)', 'execute')
              -- (leave QA) the requirement is worked out at final approval: the guard, the HR-first rule and the work list read one internal function;
              -- a closed period can hold one agreement per newly closed month; a payroll run leaving draft takes the period lock the guard takes
              or to_regprocedure('public.leave_request_reviews_outstanding(uuid)') is null
              or has_function_privilege('authenticated', 'public.leave_request_reviews_outstanding(uuid)', 'execute')
              or has_function_privilege('anon', 'public.leave_request_reviews_outstanding(uuid)', 'execute')
              or not (select p.prosrc like '%leave_request_reviews_outstanding(new.id)%' and p.prosrc like '%payroll_period:%' from pg_proc p where p.oid = to_regprocedure('public.leave_request_review_guard()'))
              or not (select p.prosrc like '%leave_request_reviews_outstanding%' from pg_proc p where p.oid = to_regprocedure('public.leave_request_reviews_to_decide()'))
              or not (select p.prosrc like '%leave_request_reviews_outstanding%' from pg_proc p where p.oid = to_regprocedure('public.leave_decide_request_review(uuid, text, text, text, text, jsonb)'))
              or (select count(*) from pg_trigger t where t.tgrelid = to_regclass('public.payroll_export_runs') and not t.tgisinternal and t.tgenabled = 'O' and t.tgname = 'leave_review_period_order') <> 1
              or (select count(*) from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid = to_regclass('public.leave_request_reviews') and i.indisunique and i.indpred is not null
                    and ic.relname in ('leave_request_reviews_one_per_kind', 'leave_request_reviews_one_open_closed_period')) <> 2
              or not (select p.prosrc like '%_hr_account_held(ur.user_id)%' from pg_proc p where p.oid = to_regprocedure('public.leave_my_hr_contacts()'))
              or not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.leave_request_reviews'))
              or not (select p.prosrc like '%leave_request_reviews%' from pg_proc p where p.oid = to_regprocedure('public.leave_request_needs_hr_first(uuid)')) then 'FAIL'
            when not coalesce((xpath('/row/c/text()', query_to_xml('select coalesce((select enabled from public.hr_integrity_switches where key = ''leave_request_second_review''), true) as c', false, true, '')))[1]::text = 'true', false)
              then 'OFF BY OWNER DECISION (hr_integrity_switches, key leave_request_second_review); set enabled = true to switch it back on'
            else 'OK' end
union all select 52, 'information', 'REMAINING CORRECTIONS, for HR and Finance: second reviews RECORDED and undecided (a review can also be needed with no record yet, for example when a month closed after the request was sent; Approvals lists every one): probation / older than seven days / closed period (Finance) / half-day in Poland (kept, cannot be agreed until validated hours exist)',
       case when to_regclass('public.leave_request_reviews') is null then 'not installed'
            else (xpath('/row/c/text()', query_to_xml('select format(''%s / %s / %s / %s'', count(*) filter (where kind = ''probation''), count(*) filter (where kind = ''older_than_seven_days''), count(*) filter (where kind = ''closed_period''), count(*) filter (where kind = ''pl_part_day'')) as c from public.leave_request_reviews where status = ''requested''', false, true, '')))[1]::text end
union all select 33, 'information', 'changes to approved leave now: waiting for the manager / of those with nobody assigned to decide / waiting for HR to reconcile unused days',
       case when to_regclass('public.leave_change_requests') is null then 'not installed'
            else (xpath('/row/c/text()', query_to_xml('select format(''%s / %s / %s'', count(*) filter (where c.status = ''waiting_manager''), count(*) filter (where c.status = ''waiting_manager'' and not exists (select 1 from public.approvals a where a.id = c.approval_id and a.decision = ''pending'')), count(*) filter (where c.status = ''waiting_hr'')) as c from public.leave_change_requests c', false, true, '')))[1]::text end
union all select 54, 'check', 'PAYROLL AND LATE LEAVE (Q12): a Finance or HR review decision is bound to what the reviewer was shown (the months, the payroll run and its state, the request''s own facts). The earlier form that decided whatever was outstanding when pressed is gone; the payroll coverage and the count of waiting reviews are internal; the carried pay difference and the validated no-pay-effect rules are closed tables',
       case when to_regclass('public.leave_request_reviews') is null then 'NOT YET'
            when to_regprocedure('public.leave_decide_request_review(uuid, text, text, text)') is not null then 'FAIL: the earlier leave_decide_request_review(uuid, text, text, text) still exists; a call to it would decide months the reviewer was not shown'
            when to_regprocedure('public.leave_decide_request_review(uuid, text, text, text, text, jsonb)') is null
              or (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'leave_decide_request_review') <> 1
              or not (select p.prosrc like '%review_basis_changed%' and p.prosrc like '%payroll_period:%' and p.prosrc like '%leave_request_reviews_outstanding%' from pg_proc p where p.oid = to_regprocedure('public.leave_decide_request_review(uuid, text, text, text, text, jsonb)'))
              or to_regprocedure('public.leave_request_payroll_coverage(uuid)') is null or to_regprocedure('public.leave_payroll_open_finance_reviews(uuid, integer, integer)') is null
              or to_regprocedure('public.leave_payroll_adjustment_withdraw(uuid, text)') is null
              or exists (select 1 from (values ('public.leave_request_payroll_coverage(uuid)'), ('public.leave_payroll_open_finance_reviews(uuid, integer, integer)')) f(sig) cross join (values ('anon'), ('authenticated')) r(role)
                          where has_function_privilege(r.role, f.sig, 'execute'))
              or has_function_privilege('anon', 'public.leave_payroll_adjustment_withdraw(uuid, text)', 'execute')
              or not has_function_privilege('authenticated', 'public.leave_payroll_adjustment_withdraw(uuid, text)', 'execute')
              or to_regclass('public.leave_payroll_adjustments') is null or to_regclass('public.leave_pay_effect_rules') is null
              or not (select bool_and(c.relrowsecurity) from pg_class c where c.oid in (to_regclass('public.leave_payroll_adjustments'), to_regclass('public.leave_pay_effect_rules')))
              -- the carried difference: readable through its one policy, written only by the two functions; the rules table: no API access at all
              or exists (select 1 from (values ('anon'), ('authenticated')) r(role) cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) x(priv) where has_table_privilege(r.role, 'public.leave_payroll_adjustments', x.priv))
              or has_table_privilege('anon', 'public.leave_payroll_adjustments', 'SELECT')
              or exists (select 1 from (values ('anon'), ('authenticated')) r(role) cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) x(priv) where has_table_privilege(r.role, 'public.leave_pay_effect_rules', x.priv))
              or (select count(*) from pg_policies where schemaname = 'public' and tablename = 'leave_payroll_adjustments' and cmd <> 'SELECT') <> 0
              or (select count(*) from pg_policies where schemaname = 'public' and tablename = 'leave_pay_effect_rules') <> 0
              or (select count(*) from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid = to_regclass('public.leave_payroll_adjustments') and i.indisunique and i.indpred is not null) < 1 then 'FAIL'
            else 'OK' end
union all select 56, 'check', 'LATE LEAVE PAYROLL CORRECTIONS: the findings Finance records per payroll month are kept apart from the review record the employee can read (table leave_pay_findings: row security on, one read policy, no write and no anon access); a carried figure records its finding and the HR classification it rests on; the review decision requires a finding for every month and HR classification before it carries; settle, HR confirm and the work list are for signed-in people only; the four helpers are internal',
       case when to_regclass('public.leave_request_reviews') is null then 'NOT YET'
            when to_regclass('public.leave_pay_findings') is null
              or not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.leave_pay_findings'))
              or (select count(*) from pg_policies where schemaname = 'public' and tablename = 'leave_pay_findings' and cmd = 'SELECT') <> 1
              or (select count(*) from pg_policies where schemaname = 'public' and tablename = 'leave_pay_findings' and cmd <> 'SELECT') <> 0
              or exists (select 1 from (values ('anon'), ('authenticated')) r(role) cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) x(priv) where has_table_privilege(r.role, 'public.leave_pay_findings', x.priv))
              or has_table_privilege('anon', 'public.leave_pay_findings', 'SELECT')
              or (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'leave_payroll_adjustments' and column_name in ('finding_id', 'hr_evidence')) <> 2
              or not coalesce((select p.prosrc like '%leave_request_hr_evidence%' and p.prosrc like '%leave_pay_findings%' and p.prosrc like '%different payroll details%' and p.prosrc not like '%''reconciliation''%'
                                 from pg_proc p where p.oid = to_regprocedure('public.leave_decide_request_review(uuid, text, text, text, text, jsonb)')), false)
              or to_regprocedure('public.leave_pay_finding_resolve(uuid, jsonb)') is null or to_regprocedure('public.leave_pay_finding_hr_confirm(uuid, text, text)') is null or to_regprocedure('public.leave_pay_findings_to_act()') is null
              or exists (select 1 from (values ('public.leave_pay_finding_resolve(uuid, jsonb)'), ('public.leave_pay_finding_hr_confirm(uuid, text, text)'), ('public.leave_pay_findings_to_act()')) f(sig)
                          where has_function_privilege('anon', f.sig, 'execute') or not has_function_privilege('authenticated', f.sig, 'execute'))
              or to_regprocedure('public.leave_pay_finding_normalise(jsonb)') is null or to_regprocedure('public.leave_request_hr_evidence(uuid)') is null
              or to_regprocedure('public.leave_pay_findings_holding(uuid, integer, integer)') is null or to_regprocedure('public.leave_request_facts_key(uuid)') is null
              or exists (select 1 from (values ('public.leave_pay_finding_normalise(jsonb)'), ('public.leave_request_hr_evidence(uuid)'), ('public.leave_pay_findings_holding(uuid, integer, integer)'), ('public.leave_request_facts_key(uuid)')) f(sig)
                          cross join (values ('anon'), ('authenticated')) r(role) where has_function_privilege(r.role, f.sig, 'execute')) then 'FAIL'
            else 'OK' end
union all select 58, 'check', 'HR AND FINANCE INDEPENDENCE: on one pay correction the person who classifies the leave as HR and the people who propose or verify its figure as Finance are different people, in either order. The findings record their Finance people (finance_actors); the helper that leaves those people out of the HR evidence exists and is internal; the review decision, the settlement and HR''s confirmation each refuse the same person (hint same_person_hr_and_finance); the work list tells the conflicted person',
       case when to_regclass('public.leave_pay_findings') is null then 'NOT YET'
            when (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'leave_pay_findings' and column_name = 'finance_actors' and is_nullable = 'NO') <> 1
              or to_regprocedure('public.leave_request_hr_evidence_from_other(uuid, uuid[])') is null
              or exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) r(role) where has_function_privilege(r.role, 'public.leave_request_hr_evidence_from_other(uuid, uuid[])', 'execute'))
              or (select count(*) from pg_proc p where p.oid in (to_regprocedure('public.leave_decide_request_review(uuid, text, text, text, text, jsonb)'), to_regprocedure('public.leave_pay_finding_resolve(uuid, jsonb)'),
                                                                 to_regprocedure('public.leave_pay_finding_hr_confirm(uuid, text, text)'))
                     and p.prosrc like '%same_person_hr_and_finance%' and (p.prosrc like '%leave_request_hr_evidence_from_other%' or p.prosrc like '%finance_actors%')) <> 3
              or not coalesce((select p.prosrc like '%hr_confirmed_by_you%' and p.prosrc like '%hr_agreement_is_yours%' from pg_proc p where p.oid = to_regprocedure('public.leave_pay_findings_to_act()')), false) then 'FAIL'
            else 'OK' end
union all select 59, 'information', 'HR AND FINANCE INDEPENDENCE: people who hold both HR Admin and Finance for the same company now (each can act as either on a correction, never as both; a second person in one of the two roles is needed to finish a correction they started) / open findings whose proposed figure waits and whose only HR Admins of the company are its Finance people (an administrator gives HR Admin or Finance to another person)',
       (select count(distinct (a.user_id, a.company_id))::text from user_roles a join user_roles b on b.user_id = a.user_id and b.revoked_at is null and b.role = 'finance' and (b.company_id is null or a.company_id is null or b.company_id = a.company_id)
          where a.revoked_at is null and a.role = 'hr_admin') || ' / '
       || case when to_regclass('public.leave_pay_findings') is null then 'not installed'
               else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.leave_pay_findings f where f.status = ''open'' and f.finding in (''underpaid'', ''recover'') and f.hr_decision is null and not exists (select 1 from public.user_roles ur where ur.revoked_at is null and ur.role = ''hr_admin'' and (ur.company_id is null or ur.company_id = f.company_id) and not (ur.user_id = any (f.finance_actors)) and ur.user_id <> f.recorded_by)', false, true, '')))[1]::text end
union all select 57, 'information', 'LATE LEAVE PAYROLL CORRECTIONS: findings open that hold a payroll month / open with a proposed figure waiting for HR or for Finance''s verification / open to reconcile (sent, payment not known, or an approved run released with a reason) / settled; carried figures recorded before this rule (no finding behind them; they stay as recorded)',
       case when to_regclass('public.leave_pay_findings') is null then 'not installed'
            else (xpath('/row/c/text()', query_to_xml('select format(''%s / %s / %s / %s; %s'', count(*) filter (where f.status = ''open'' and f.finding in (''difference'', ''unresolved'') and f.released_at is null), count(*) filter (where f.status = ''open'' and f.finding in (''underpaid'', ''recover'')), count(*) filter (where f.status = ''open'' and (f.finding = ''to_reconcile'' or f.released_at is not null)), count(*) filter (where f.status = ''settled''), (select count(*) from public.leave_payroll_adjustments a where a.finding_id is null)) as c from public.leave_pay_findings f', false, true, '')))[1]::text end
union all select 55, 'information', 'PAYROLL AND LATE LEAVE (Q12): validated no-pay-effect rules in force (none ships: until the owner records one, every late leave in a month whose payroll has left draft is treated as possibly affecting pay and asks Finance) / carried pay differences open / of those not yet on a payroll run / withdrawn',
       case when to_regclass('public.leave_payroll_adjustments') is null then 'not installed'
            else (xpath('/row/c/text()', query_to_xml('select format(''%s / %s / %s / %s'', (select count(*) from public.leave_pay_effect_rules r where r.withdrawn_at is null and r.effective_from <= current_date and (r.effective_to is null or r.effective_to >= current_date)), count(*) filter (where a.status = ''open''), count(*) filter (where a.status = ''open'' and not exists (select 1 from public.payroll_export_lines l where l.source_reference_type = ''leave_pay_adjustment'' and l.source_reference_id = a.id)), count(*) filter (where a.status = ''withdrawn'')) as c from public.leave_payroll_adjustments a', false, true, '')))[1]::text end
order by 1;
