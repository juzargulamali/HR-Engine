-- Approvals and alerts (rows 128 to 131). READ ONLY. Run after applying. Every row must say OK.
with e(fn, after) as (values
  ('public._pay_change_view(uuid,uuid)', '400f8be3431cff6ac2dac10c0c2116e8'),
  ('public._rpt_columns(text)', 'ca93e4e52e94f7aa1873a6e8a192945c'),
  ('public._rpt_rows(text,uuid[],uuid[],uuid[],date,date)', '44b971d2d2c8ec8c5486da13c909fea9'),
  ('public.approval_decide_internal(uuid,approval_decision,text,uuid,text)', 'a1a242a9737ec699af3616ea4321a949'),
  ('public.claim_not_owed_reason(uuid)', '0bcee0b7e1e21794ad11eba9f9230dc7'),
  ('public.expense_may_read_object(text)', '6844010c7cccd2adda109ca7d437db34'),
  ('public.expense_object_kept(text)', '52f76db15ebb8f6bca859badfbde5d61'),
  ('public.expense_proof_path(uuid)', '8bf9a9d660afdb19b99878c615e40e5f'),
  ('public.expense_reverse_payment(uuid,text)', '560e43bc23a33ae6c640bda1c4653d10'),
  ('public.hr_decide_leave_advance(uuid,text,text)', '35dcacf37abeb3292e8613173d1a26e3'),
  ('public.hr_decide_recovery_limit_exception(uuid,text,text)', '79bcf7d6e606da9a8f309a0d0f5f6c62'),
  ('public.hr_verify_recovery_window(uuid,text)', 'c730618e2fa17e9ceccd364ff84088d0'),
  ('public.leave_decide_request_review(uuid,text,text,text,text,jsonb)', 'e7d50ed118d5c3e42bad379421503f3f'),
  ('public.recovery_route_request(uuid)', '524b7f8c3f5ffbaca000287965a08cff'),
  ('public.fss_collect(uuid)', 'ee027fd3118babd2bae0c59c8915187e'),
  ('public.fss_evaluate(jsonb)', 'f8281f092b8ab2cdd89e6d9b57f7f9f1'),
  ('public.final_settlement_save(uuid,text,text)', '636c2b547c42515f1481cfc75f2d5fad'),
  ('public.claim_payroll_positions(uuid[])', '899da89933aea147866ec321bb477dee'),
  ('public.expense_view(uuid)', '63fc8fed3ff6698444c837013243351d'),
  ('public.rpt_report(text,date,date,jsonb,text,integer,integer)', '142d2aeda570f9a4e475d23ea3300526')
), api(fn) as (values
  ('public.hr_self_clock_propose(uuid,timestamptz,text)'), ('public.hr_self_clock_decide(uuid,integer,boolean,text)'), ('public.hr_self_clock_finish(uuid,integer)'), ('public.hr_self_clock_list()'),
  ('public.recovery_verify_and_approve(uuid,text,integer)'), ('public.recovery_review_facts(uuid[])'),
  ('public.recovery_alert_incidents(uuid[])'), ('public.recovery_alerts_reconcile(uuid,boolean,text)'),
  ('public.leave_manager_steps_waiting()'), ('public.leave_hr_direct_decide(uuid,boolean,text)'), ('public.leave_founder_cover_options()'), ('public.leave_founder_cover(uuid,uuid,text)'), ('public.pay_change_steps(uuid[])'),
  ('public.expense_founder_clear(uuid,integer,text)'), ('public.expense_direct_reserve(uuid)'), ('public.expense_direct_proof(uuid,date,text,text,text,uuid)'), ('public.expense_direct_confirm(uuid,uuid)'),
  ('public.expense_direct_release(uuid,text)'), ('public.expense_direct_reconcile(uuid,boolean,text,uuid)'), ('public.expense_direct_unsure(uuid,text)'), ('public.expense_reversal_report(uuid,numeric,date,text,text,text)'),
  ('public.expense_reversal_review(uuid,text,text)'), ('public.expense_reversal_repay(uuid,text)'), ('public.expense_direct_list()'), ('public.approvals_oversight()'), ('public.approval_chain(uuid[])'),
  ('public.final_settlement_payment_answer(uuid,uuid,text,text)'), ('public.final_settlement_payment_checks(uuid)'), ('public.final_settlement_payment_tasks()'), ('public.final_settlement_correction_raise(uuid,text,text)'), ('public.final_settlement_correction_review(uuid,text,text,text)')
), t(n) as (values ('hr_self_clock_proposals'), ('recovery_alert_reconciliations'), ('expense_founder_clearances'), ('expense_direct_reservations'), ('expense_direct_proofs'), ('expense_payment_reversals'), ('leave_sole_hr_requests'), ('final_settlement_claim_answers'), ('final_settlement_claim_corrections'), ('final_settlement_correction_reviews'))
select row_no, check_name, case when ok then 'OK' else 'STOP' end as result from (
  select 1 as row_no, 'replaced functions are the new versions: ' || coalesce((select string_agg(e.fn, ', ') from e where (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(e.fn)) is distinct from e.after), 'all') as check_name,
         not exists (select 1 from e where (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(e.fn)) is distinct from e.after) as ok
  union all select 2, 'the ten new tables exist, closed to signed-in and anonymous roles, with row security',
         (select bool_and(to_regclass('public.' || t.n) is not null and (select relrowsecurity from pg_class where oid = to_regclass('public.' || t.n))
             and not has_table_privilege('authenticated', to_regclass('public.' || t.n), 'select, insert, update, delete')
             and not has_table_privilege('anon', to_regclass('public.' || t.n), 'select, insert, update, delete')) from t)
  union all select 3, 'signed-in people can call the new actions and anonymous callers cannot',
         (select bool_and(coalesce(has_function_privilege('authenticated', to_regprocedure(api.fn), 'execute') and not has_function_privilege('anon', to_regprocedure(api.fn), 'execute'), false)) from api)
  union all select 4, 'alert settling, reservation and sole HR leave guards are on',
         (select count(*) from pg_trigger where not tgisinternal and tgname = 'recovery_alert_settle' and tgenabled <> 'D') = 4
         and (select count(*) from pg_trigger where not tgisinternal and tgname in ('expense_reserved_payment_guard', 'expense_a_reserved_payroll_guard', 'expense_held_stage_guard') and tgenabled <> 'D') = 3
         and (select count(*) from pg_trigger where not tgisinternal and tgname in ('leave_sole_hr_mark', 'leave_sole_hr_reassign_guard') and tgenabled <> 'D') = 2
  union all select 6, 'final settlement holds are on: reservations, run submission and unchangeable payment answers and corrections',
         (select count(*) from pg_trigger where not tgisinternal and tgname in ('expense_direct_reservation_settlement_guard', 'fs_settlement_run_guard', 'fs_claim_answers_guard', 'fs_claim_corrections_guard', 'fs_correction_reviews_guard') and tgenabled <> 'D') = 5
  union all select 5, 'the approved job title passes the guard only through its trigger condition',
         pg_get_triggerdef((select oid from pg_trigger where tgname = 'employees_guard_self_update' and tgrelid = 'public.employees'::regclass)) like '%_approved_title_write%'
) x order by row_no;
