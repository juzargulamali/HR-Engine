-- HR Batch 1 (rows 93 to 96): READ-ONLY access check. Changes nothing. Run it after all four migrations, with the verify files.
-- It answers one question the per-row verify files answer only in part: under the platform's default grants (a new function is executable
-- by anon, authenticated and service_role unless a migration revokes it), who can call what Batch 1 added?
-- One row per check; every row must say PASS. A row that says FAIL names the functions concerned: stop and send the output back.
-- A successful run of this file is not a pass: read the result column.
-- It does not judge R0A: run supabase/manual-sql/r0a_20_verify_readonly.sql (unchanged) for that; it must still say OK on all eight rows.
-- Not meaningful on the local test databases, which grant every function to every role after the migrations.
with fn as (
  select p.oid, p.proname, p.prorettype = 'trigger'::regtype as is_trigger,
         has_function_privilege('anon', p.oid, 'execute') as anon_x, has_function_privilege('service_role', p.oid, 'execute') as svc_x,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_x
  from pg_proc p where p.pronamespace = 'public'::regnamespace
), batch(name) as (select unnest(array[
    '_hr_access_held', '_hr_account_held', '_hr_current_exit_id', '_hr_poland_reconciliation_id', '_hr_poland_reconciliation_state', '_hr_annual_closing_entry_ids', '_hr_annual_isolated_days', '_hr_correct_pay', '_hr_exit_assert', '_hr_exit_correction_reviewers',
    '_hr_exit_json', '_hr_exit_reason', '_hr_forfeit_recovery', '_hr_last_admin_continuity', '_hr_process_exit', '_hr_session_open',
    '_leave_executive_reviewer_ok', '_leave_notify_executive_self_leave', '_leave_reviewer_candidates', '_leave_step_block_reason', '_leave_step_named_by_hr', '_leave_waiting_state',
    '_pay_allowance_total', '_pay_change_approver_names', '_pay_change_can_approve', '_pay_change_resolver_names', '_pay_change_view', '_pcr_can_apply',
    '_pcr_link_candidates', '_pcr_route', '_pcr_view', 'account_rehire_review_state', 'approvals_leave_decision_eligibility', 'approvals_leave_no_requester_reviewer',
    'attendance_self_correction_guard', 'can_request_personal_correction', 'career_event_dismissal_closes_pay_approval', 'career_event_no_self_change', 'claim_payroll_positions', 'compensation_no_self_change',
    'compensation_pay_change_caller', 'compensation_pay_change_needs_approval', 'confirm_leave_advance', 'decide_pay_change', 'decide_personal_correction', 'employees_exit_guard',
    'employees_manager_change_moves_leave_steps', 'employees_no_self_employment_change', 'employees_reporting_line_guard', 'final_settlement_approve', 'final_settlement_finance_check', 'final_settlement_reopen',
    'final_settlement_save', 'final_settlement_statements_guard', 'final_settlement_view', 'fss_changed_keys', 'fss_collect', 'fss_evaluate',
    'fss_fingerprint', 'fss_open_step', 'fss_period_start', 'fss_person', 'fss_version_json', 'fss_viewer',
    'hr_apply_exit_now', 'hr_cancel_exit', 'hr_confirm_leave_calendar', 'hr_days_text', 'hr_decide_exit_correction', 'hr_decide_leave_advance',
    'hr_decide_leave_balance_change', 'hr_decide_recovery_limit_exception', 'hr_exit_correction_impact', 'hr_exit_impact', 'hr_extend_recovery_credit', 'hr_hold_recovery_credit',
    'hr_integrity_enabled', 'hr_leave_advance_rechecks', 'hr_leave_balance_change_reviews', 'hr_leave_requests_waiting_on_hr', 'hr_personal_adjustment_rules_on', 'hr_prepare_leave_adjustment',
    'hr_prepare_leave_balance_change', 'hr_process_due_exits', 'hr_reassign_leave_approval', 'hr_reconcile_period_balance', 'hr_recovery_credits_waiting', 'hr_rehire_employee',
    'hr_release_recovery_credit_hold', 'hr_release_recovery_credit_hold_for_credit', 'hr_request_exit_correction', 'hr_schedule_exit', 'hr_user_owns_employee_record', 'hr_withdraw_exit_correction',
    'lbc_independent_review_guard', 'lbc_no_self_classification', 'lbcr_assert_actor', 'lbcr_json', 'leave_advance_agreement_guard', 'leave_advance_limit_days',
    'leave_advance_recheck', 'leave_annual_confirmation_state', 'leave_balance_change_reviews_immutable', 'leave_balance_position', 'leave_calendar_fingerprint', 'leave_calendar_gap',
    'leave_calendar_gap_message', 'leave_calendar_missing_year', 'leave_calendar_status', 'leave_calendar_year_state', 'leave_change_apply_decision', 'leave_change_json',
    'leave_change_open_step', 'leave_change_resolve_approver', 'leave_change_send_to_manager', 'leave_change_step_guard', 'leave_changes_to_act_on', 'leave_expected_total_days',
    'leave_is_global_executive', 'leave_ledger_integrity_guard', 'leave_local_today', 'leave_other_global_executive', 'leave_request_change_state', 'leave_request_charge',
    'leave_decide_request_review', 'leave_my_hr_contacts', 'leave_request_impact', 'leave_request_needs_hr_first', 'leave_request_review_guard', 'leave_request_review_kinds', 'leave_request_review_label', 'leave_request_review_states', 'leave_request_reviews_outstanding', 'leave_request_reviews_to_decide', 'leave_review_period_order', 'leave_request_preview', 'leave_request_waiting_state', 'leave_requests_cancel_reversal', 'leave_requests_integrity_guard',
    'leave_requests_period_isolation', 'leave_return_manager_evidence_guard', 'list_pay_change_approvals', 'list_personal_correction_links', 'list_personal_corrections', 'manager_confirm_leave_day_work',
    'manager_leave_day_work_list', 'mark_personal_correction_applied', 'my_leave_change_states', 'my_leave_executive_route', 'my_leave_waiting_states', 'payroll_line_actor_and_own_guard',
    'payroll_reconciliation_export', 'payroll_record_review_decision', 'payroll_refresh_run_inclusions', 'payroll_run_changed_cases', 'payroll_run_changes_since_check', 'payroll_run_inclusion_facts',
    'payroll_run_open_review_count', 'payroll_run_review_guard', 'pcr_i_handle', 'pcr_session_active', 'reassign_personal_correction', 'record_rehire_access_review',
    'recovery_break_covered', 'recovery_break_evaluate', 'recovery_credit_assert_hr', 'recovery_credit_lots', 'recovery_credit_position', 'recovery_credit_summary',
    'recovery_hold_absorb_refund', 'recovery_is_scheduled_workday', 'recovery_ledger_guard', 'recovery_limit_for_request', 'recovery_limit_guard', 'recovery_limit_preview',
    'recovery_request_workdays', 'recovery_usable_guard', 'recovery_waiting_message', 'request_leave_change', 'request_personal_correction', 'resolve_approver_for_company_excluding',
    'session_employment_check', 'settlement_method_validation_record', 'settlement_method_validation_withdraw', 'settlement_method_validations_guard', 'submit_leave_request', 'submit_leave_request_with_recovery_exception',
    'user_roles_no_self_grant', 'withdraw_leave_change', 'withdraw_pay_change', 'withdraw_personal_correction',
    -- payroll correction (row 96)
    'payroll_run_assert_checked', 'payroll_run_protected_columns_guard', 'payroll_run_period_guard', 'approval_payroll_run_checked_guard', 'payroll_replace_rejected_run',
    -- payroll and late leave (rows 94 and 96): the bound review decision, the carried pay difference, the payroll roles
    'leave_request_payroll_coverage', 'leave_payroll_open_finance_reviews', 'leave_payroll_adjustment_withdraw',
    'payroll_review_cases_enforced', 'payroll_run_version', 'payroll_role_holders', 'payroll_run_personal_change', 'payroll_run_actor_block', 'payroll_run_eligible', 'payroll_run_alternates_text',
    'payroll_run_roles_guard', 'approval_payroll_run_route_guard', 'payroll_decide_prepare', 'payroll_run_state', 'payroll_runs_to_decide',
    -- late leave payroll corrections (rows 94 and 96): the findings, HR's classification, the work list, which corrections are due on a run
    'leave_pay_finding_normalise', 'leave_request_hr_evidence', 'leave_request_hr_evidence_from_other', 'leave_pay_findings_holding', 'leave_request_facts_key',
    'leave_pay_finding_resolve', 'leave_pay_finding_hr_confirm', 'leave_pay_findings_to_act', 'payroll_run_carried_due', 'payroll_run_carried_issues'])
), closed(name) as (select unnest(array[
    '_hr_correct_pay', '_leave_executive_reviewer_ok', '_leave_notify_executive_self_leave', '_leave_reviewer_candidates', '_leave_step_block_reason', '_leave_step_named_by_hr',
    '_leave_waiting_state', '_pay_allowance_total', '_pay_change_approver_names', '_pay_change_can_approve', '_pay_change_resolver_names', '_pay_change_view',
    '_pcr_can_apply', '_pcr_link_candidates', '_pcr_route', '_pcr_view', 'hr_personal_adjustment_rules_on', 'hr_user_owns_employee_record',
    'lbcr_assert_actor', 'lbcr_json', 'leave_advance_limit_days', 'leave_advance_recheck', 'leave_annual_confirmation_state', 'leave_balance_position',
    'leave_calendar_fingerprint', 'leave_calendar_gap', 'leave_calendar_gap_message', 'leave_calendar_missing_year', 'leave_calendar_year_state', 'leave_change_json',
    'leave_change_open_step', 'leave_change_resolve_approver', 'leave_is_global_executive', 'leave_other_global_executive', 'leave_request_charge', 'leave_request_needs_hr_first',
    'leave_request_review_kinds', 'leave_request_review_label', 'leave_request_review_states', 'leave_request_reviews_outstanding',
    'leave_request_payroll_coverage', 'leave_payroll_open_finance_reviews',
    'leave_pay_finding_normalise', 'leave_request_hr_evidence', 'leave_request_hr_evidence_from_other', 'leave_pay_findings_holding', 'leave_request_facts_key',
    'recovery_break_covered', 'recovery_break_evaluate', 'recovery_credit_assert_hr', 'recovery_is_scheduled_workday', 'recovery_request_workdays'])
)
select 1 as row_no, 'no function added by rows 93 to 96 can be called by anon or by PUBLIC (trigger functions included)' as item,
       case when count(*) = 0 then 'PASS' else 'FAIL' end as result, coalesce(string_agg(distinct f.proname, ', '), 'none') as detail
from fn f join batch b on b.name = f.proname where f.anon_x or f.public_x
union all
select 2, 'the internal helpers of rows 94 and 95 cannot be called directly with the service key (' || (select count(*) from closed) || ' names)',
       case when count(*) filter (where f.svc_x) = 0 and count(distinct f.proname) = (select count(*) from closed) then 'PASS' else 'FAIL' end,
       coalesce(string_agg(distinct f.proname, ', ') filter (where f.svc_x), 'none open') || '; found ' || count(distinct f.proname) || ' of ' || (select count(*) from closed)
from fn f join closed c on c.name = f.proname
union all
select 3, 'documented exceptions that stay callable with the service key: recovery_credit_position, recovery_waiting_message, leave_expected_total_days (reached by a writer-run trigger or the accrual detail), hr_process_due_exits (the existing daily route)',
       case when count(*) filter (where f.svc_x) = count(*) and count(distinct f.proname) = 4 then 'PASS' else 'FAIL' end,
       coalesce(string_agg(distinct f.proname, ', ') filter (where not f.svc_x), 'all four open as intended')
from fn f where f.proname in ('recovery_credit_position', 'recovery_waiting_message', 'leave_expected_total_days', 'hr_process_due_exits')
union all
select 4, 'information: functions added by rows 93 to 96 present in this database (expected ' || (select count(*) from batch) || ' names)', 'PASS', count(distinct f.proname)::text
from fn f join batch b on b.name = f.proname
union all
select 5, 'payroll roles: submit_payroll_run, payroll_decide_prepare, payroll_run_state and payroll_runs_to_decide are for the signed-in person only (not anon, not PUBLIC, not the service key)',
       case when count(*) filter (where f.anon_x or f.public_x or f.svc_x) = 0 and count(distinct f.proname) = 4 then 'PASS' else 'FAIL' end,
       coalesce(string_agg(distinct f.proname, ', ') filter (where f.anon_x or f.public_x or f.svc_x), 'none open') || '; found ' || count(distinct f.proname) || ' of 4'
from fn f where f.proname in ('submit_payroll_run', 'payroll_decide_prepare', 'payroll_run_state', 'payroll_runs_to_decide')
union all
select 6, 'late leave: leave_decide_request_review exists once, in the form bound to what the reviewer was shown (the earlier four-argument form is gone); it and leave_payroll_adjustment_withdraw cannot be called by anon or PUBLIC (like every row 94 action they refuse a caller with no signed-in person, the service key included)',
       case when count(*) filter (where f.anon_x or f.public_x) = 0 and count(distinct f.proname) = 2 and count(*) = 2
                 and to_regprocedure('public.leave_decide_request_review(uuid, text, text, text)') is null
                 and to_regprocedure('public.leave_decide_request_review(uuid, text, text, text, text, jsonb)') is not null then 'PASS' else 'FAIL' end,
       coalesce(string_agg(distinct f.proname, ', ') filter (where f.anon_x or f.public_x), 'none open') || '; found ' || count(*) || ' of 2'
from fn f where f.proname in ('leave_decide_request_review', 'leave_payroll_adjustment_withdraw')
union all
select 7, 'late leave payroll corrections: leave_pay_finding_resolve, leave_pay_finding_hr_confirm and leave_pay_findings_to_act exist once each, for signed-in people only (not anon, not PUBLIC); payroll_run_carried_due and payroll_run_carried_issues are owner only (no signed-in person, no service key)',
       case when count(*) filter (where f.proname like 'leave_pay_finding%' and (f.anon_x or f.public_x)) = 0
                 and count(*) filter (where f.proname like 'leave_pay_finding%') = 3
                 and count(*) filter (where f.proname like 'payroll_run_carried%') = 2
                 and count(*) filter (where f.proname like 'payroll_run_carried%' and (f.anon_x or f.public_x or f.svc_x)) = 0
                 and not has_function_privilege('authenticated', 'public.payroll_run_carried_due(uuid)', 'execute')
                 and not has_function_privilege('authenticated', 'public.payroll_run_carried_issues(uuid)', 'execute')
                 and has_function_privilege('authenticated', 'public.leave_pay_finding_resolve(uuid, jsonb)', 'execute')
                 and has_function_privilege('authenticated', 'public.leave_pay_finding_hr_confirm(uuid, text, text)', 'execute')
                 and has_function_privilege('authenticated', 'public.leave_pay_findings_to_act()', 'execute') then 'PASS' else 'FAIL' end,
       'found ' || count(*) || ' of 5'
from fn f where f.proname in ('leave_pay_finding_resolve', 'leave_pay_finding_hr_confirm', 'leave_pay_findings_to_act', 'payroll_run_carried_due', 'payroll_run_carried_issues')
order by 1;
