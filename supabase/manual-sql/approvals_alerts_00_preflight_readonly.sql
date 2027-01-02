-- Approvals and alerts (rows 128 to 131). READ ONLY. Run before applying. Every row must say OK; any STOP means apply nothing and send the result.
with e(fn, before, after) as (values
  ('public._pay_change_view(uuid,uuid)', 'ba7391dbd4eb5e745e364921982c70dc', '400f8be3431cff6ac2dac10c0c2116e8'),
  ('public._rpt_columns(text)', '8836271b48b6c790fea197c45aab481b', 'ca93e4e52e94f7aa1873a6e8a192945c'),
  ('public._rpt_rows(text,uuid[],uuid[],uuid[],date,date)', 'a61107d90ae37ca1dcc04ed424494af3', '44b971d2d2c8ec8c5486da13c909fea9'),
  ('public.approval_decide_internal(uuid,approval_decision,text,uuid,text)', 'b87ac1f8cd51d5ed0601fad055a17482', 'a1a242a9737ec699af3616ea4321a949'),
  ('public.claim_not_owed_reason(uuid)', '21695de6e1cd2f6ae65147aba05c8b9c', '0bcee0b7e1e21794ad11eba9f9230dc7'),
  ('public.expense_may_read_object(text)', 'b1e52b60d26e81741e2dcef47a1adcf9', '6844010c7cccd2adda109ca7d437db34'),
  ('public.expense_object_kept(text)', '3b8505c047e7b94f373d5cc41c225259', '52f76db15ebb8f6bca859badfbde5d61'),
  ('public.expense_proof_path(uuid)', '19debed68889c7cdbe8c5ad975ad77c7', '8bf9a9d660afdb19b99878c615e40e5f'),
  ('public.expense_reverse_payment(uuid,text)', '0ff21310b561cdf613b1c9fd691abdbc', '560e43bc23a33ae6c640bda1c4653d10'),
  ('public.hr_decide_leave_advance(uuid,text,text)', '8d9c68625279c06fe543681f9ebb3829', '35dcacf37abeb3292e8613173d1a26e3'),
  ('public.hr_decide_recovery_limit_exception(uuid,text,text)', 'f69def0210b957756021c0138871a476', '79bcf7d6e606da9a8f309a0d0f5f6c62'),
  ('public.hr_verify_recovery_window(uuid,text)', 'dbe603d04312f51f30122be932eba1ea', 'c730618e2fa17e9ceccd364ff84088d0'),
  ('public.leave_decide_request_review(uuid,text,text,text,text,jsonb)', '137798fee5063632e02fb800355ee898', 'e7d50ed118d5c3e42bad379421503f3f'),
  ('public.recovery_route_request(uuid)', '249af42dce0d9199553ebd7f8d9fa5cb', '524b7f8c3f5ffbaca000287965a08cff'),
  ('public.fss_collect(uuid)', '88824d08ae93cc1db2df866469d81474', 'ee027fd3118babd2bae0c59c8915187e'),
  ('public.fss_evaluate(jsonb)', 'ea5d8013544083fcba477fe3aad71d2d', 'f8281f092b8ab2cdd89e6d9b57f7f9f1'),
  ('public.final_settlement_save(uuid,text,text)', '8d533d34eb38b6bd4b6ef500b3c8e84e', '636c2b547c42515f1481cfc75f2d5fad'),
  ('public.claim_payroll_positions(uuid[])', '4475a031c52d456dad7b208debf17bc6', '899da89933aea147866ec321bb477dee'),
  ('public.expense_view(uuid)', '24c7f3cc4f1273a60dc00a156f054eb1', '63fc8fed3ff6698444c837013243351d'),
  ('public.rpt_report(text,date,date,jsonb,text,integer,integer)', '60c8478bf53e3735a8d3560d741b2009', '142d2aeda570f9a4e475d23ea3300526')
), f as (select e.*, (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(e.fn)) as fp from e)
select row_no, check_name, case when ok then 'OK' else 'STOP' end as result from (
  select 1 as row_no, 'database updates through 119 are installed' as check_name,
         to_regprocedure('public.expense_batch_discard(uuid,integer)') is not null and to_regprocedure('public.claim_not_owed_reason(uuid)') is not null as ok
  union all select 2, 'each function these updates replace is the version they were written from, or already the new one: '
         || coalesce((select string_agg(fn, ', ') from f where fp is distinct from before and fp is distinct from after), 'all recognised'),
         not exists (select 1 from f where fp is distinct from before and fp is distinct from after)
  union all select 3, 'the employee self-update guard still has its row 109 trigger', exists (select 1 from pg_trigger where tgname = 'employees_guard_self_update' and tgrelid = 'public.employees'::regclass)
) x order by row_no;
