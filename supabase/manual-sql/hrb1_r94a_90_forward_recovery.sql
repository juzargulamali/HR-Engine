-- HR Batch 1, row 94 part A: FORWARD RECOVERY. CHANGES THE DATABASE. Owner-run, and only if the second-reviewer rule stops necessary
-- HR work (for example a company has one HR Admin and a second cannot be granted in time).
-- WHAT IT DOES: switches OFF one rule, the trigger lbc_independent_review_guard on leave_balance_confirmations. After it, one HR Admin can
-- again confirm a leave balance that differs from the ledger without a second reviewer, and the Confirm leave balances card offers the plain
-- Confirm button again (the card reads the switch).
-- WHAT IT KEEPS, deliberately: every other protection of migration 20270126000600. Direct writes to leave_requests and leave_ledger stay
-- closed; a leave request still becomes approved only with its deduction; a cancellation still returns the days once; nobody posts a manual
-- change to their own balance (the ledger guard still refuses it); the advance limit, the chargeable-day rule and the missing-calendar
-- refusal stay; manual adjustments and "return unused days" still need a second HR Admin; R0A is untouched. No older function body is
-- restored and no row is changed. Changes waiting for review stay as they are: the preparer can withdraw them, another HR Admin can reject them.
-- ROUND 2, NOT SWITCHED OFF BY THIS FILE (deliberately): the confirmed-calendar rule and the recheck of advance Annual Leave before a
-- deduction. Neither needs a database change to get work moving again, and this file changes neither:
--   * a year's leave is refused because its calendar is not confirmed: an all-companies HR Admin confirms it on the Holidays page
--     (hr_confirm_leave_calendar); hrb1_r94a_20 row 47 lists the calendars still to confirm;
--   * an approval is refused because the balance does not cover the days and is not confirmed: an HR Admin confirms the Annual balance on
--     the employee's Leave tab; because the advance grew: the employee confirms the new figure on My Leave, then HR agrees. hrb1_r94a_20
--     row 48 counts the requests held. The request is kept throughout; nothing is taken off until it is approved.
--   The switch leave_advance_hr_agreement (hr_integrity_switches) still switches off only HR's agreement to an advance; the recheck, the
--   employee's agreement and the limit stay on with it off.
-- REMAINING CORRECTIONS, NOT SWITCHED OFF BY THIS FILE (deliberately): the second review of a leave request (inside probation, started
-- more than seven days before it was sent, in a month whose payroll was submitted, or a half-day in Poland). It has its own switch, which
-- the owner sets by moving forward, exactly like the advance switch:
--   (leave QA) With the switch off nothing is worked out at approval either, and no review is listed. The trigger leave_review_period_order stays: it only takes a
--   lock when a payroll run leaves draft, reads nothing and refuses nothing.
--   insert into public.hr_integrity_switches (key, enabled, note) values ('leave_request_second_review', false, 'switched off by the owner')
--     on conflict (key) do update set enabled = false, updated_at = now();
--   With it off no new review is asked for and the reviewer's approval alone is final again; reviews already recorded stay. Set
--   enabled = true to switch it back on. hrb1_r94a_20 row 51 reports the state and row 52 counts the reviews waiting.
-- LATE LEAVE PAYROLL CORRECTIONS, NOT SWITCHED OFF BY THIS FILE (deliberately): the findings Finance records for each payroll month of a
-- leave review, HR's classification before a paid-month difference is carried, and the hold of a month with an unsettled difference.
-- None needs a database change to get work moving again:
--   * a month is held: Finance settles the difference, or releases an approved run with a reason, in Approvals under "Leave pay
--     differences" (hrb1_r94a_20 row 57 counts what is open); a run still with Finance or the executive can always be returned;
--   * a figure waits for HR: an HR Admin who is neither the employee nor the Finance recorder confirms the leave record there;
--   * a carried figure is wrong: Finance withdraws it there with a reason (never on an approved run).
--   With the switch leave_request_second_review off (above) no Finance review is asked for, so no new finding is recorded; findings and
--   carried figures already recorded stay and are settled as above. No row is changed or deleted by this file.
-- LIMITATION, stated plainly: while the rule is off, a single HR Admin's typed balance figure is posted without a second person checking it,
-- and the refusal to CONFIRM one's own balance at a difference of zero is off as well (a non-zero change to one's own balance is still refused).
-- TO SWITCH THE RULE BACK ON: re-apply migration 20270126000600 (it is repeatable and recreates the trigger enabled), then run hrb1_r94a_20.
-- Before any write it requires the INSTALLED state (or INSTALLED_REVIEW_OFF: a repeat, which changes nothing). It stops on NOT_INSTALLED and
-- on UNRECOGNISED: nothing is changed. Before commit it requires INSTALLED_REVIEW_OFF exactly. One transaction.
begin;

do $hrb1$
declare
  v_state text;
  v_detail text;
begin
  select q.state, q.detail into v_state, v_detail from (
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
  ) q;
  if v_state not in ('INSTALLED', 'INSTALLED_REVIEW_OFF') then
    raise exception 'hrb1_r94a_90 stopped: the state is % (%), not INSTALLED. Nothing was changed.', v_state, v_detail;
  end if;
  alter table public.leave_balance_confirmations disable trigger lbc_independent_review_guard;
  select q.state, q.detail into v_state, v_detail from (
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
  ) q;
  if v_state <> 'INSTALLED_REVIEW_OFF' then
    raise exception 'hrb1_r94a_90 stopped before commit: the state is % (%), not INSTALLED_REVIEW_OFF. Nothing was changed.', v_state, v_detail;
  end if;
  raise notice 'hrb1_r94a_90: the second-reviewer rule for balance confirmations is OFF. Every other protection is unchanged.';
end $hrb1$;

commit;

-- ------------------------------------------------------------------------------------------------------------------------------------
-- OPTIONAL SECOND STEP (round 2, owner answer 14). NOT run by the transaction above. Run it on its own, and only if this one rule stops
-- necessary HR work: "HR returns unused days of leave that has started only after the employee asked and the manager confirmed them".
-- WHAT IT DOES: switches that one rule OFF. After it an HR Admin can again prepare "Return unused days" on the employee's Leave tab without
-- the manager's confirmation; a second HR Admin still approves it, and no more than is still charged can ever be returned.
-- WHAT IT KEEPS: everything else. In particular there is NO switch for the manager's approval of a cancellation or change of dates of
-- approved leave that has not started: the requester never cancels approved leave alone. If a manager cannot act, an HR Admin assigns the
-- manager on the employee's profile and sends the waiting change on from Approvals; the leave stays booked until someone decides.
-- TO SWITCH IT BACK ON: run the same statement with enabled = true. Then run hrb1_r94a_20 (row 32).
-- It stops, changing nothing, when the migration is not installed.
--
-- begin;
-- do $hrb1$
-- begin
--   if to_regclass('public.hr_integrity_switches') is null or to_regprocedure('public.leave_return_manager_evidence_guard()') is null then
--     raise exception 'hrb1_r94a_90 (second step) stopped: migration 20270126000600 is not installed. Nothing was changed.';
--   end if;
--   insert into public.hr_integrity_switches (key, enabled, note)
--   values ('leave_return_manager_evidence', false, 'HR returns unused days of started leave only after the manager confirmed them (20270126000600 part A, round 2)')
--   on conflict (key) do update set enabled = false, updated_at = now();
-- end $hrb1$;
-- commit;
