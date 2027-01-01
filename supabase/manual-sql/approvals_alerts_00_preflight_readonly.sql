-- Approvals and alerts (rows 128 to 131). READ ONLY. Run before applying. Every row must say OK; any STOP means apply nothing and send the result.
with e(fn, before, after) as (values
  ('public._pay_change_view(uuid,uuid)', 'ba7391dbd4eb5e745e364921982c70dc', '400f8be3431cff6ac2dac10c0c2116e8'),
  ('public.approval_decide_internal(uuid,approval_decision,text,uuid,text)', 'b87ac1f8cd51d5ed0601fad055a17482', 'a1a242a9737ec699af3616ea4321a949'),
  ('public.claim_not_owed_reason(uuid)', '21695de6e1cd2f6ae65147aba05c8b9c', 'a306b88d947a2fdc42aa645ae46b2f8f'),
  ('public.hr_decide_leave_advance(uuid,text,text)', '8d9c68625279c06fe543681f9ebb3829', '35dcacf37abeb3292e8613173d1a26e3'),
  ('public.hr_decide_recovery_limit_exception(uuid,text,text)', 'f69def0210b957756021c0138871a476', '79bcf7d6e606da9a8f309a0d0f5f6c62'),
  ('public.hr_verify_recovery_window(uuid,text)', 'dbe603d04312f51f30122be932eba1ea', 'c730618e2fa17e9ceccd364ff84088d0'),
  ('public.leave_decide_request_review(uuid,text,text,text,text,jsonb)', '137798fee5063632e02fb800355ee898', 'e7d50ed118d5c3e42bad379421503f3f'),
  ('public.recovery_route_request(uuid)', '249af42dce0d9199553ebd7f8d9fa5cb', '524b7f8c3f5ffbaca000287965a08cff')
), f as (select e.*, (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(e.fn)) as fp from e)
select row_no, check_name, case when ok then 'OK' else 'STOP' end as result from (
  select 1 as row_no, 'database updates through 119 are installed' as check_name,
         to_regprocedure('public.expense_batch_discard(uuid,integer)') is not null and to_regprocedure('public.claim_not_owed_reason(uuid)') is not null as ok
  union all select 2, 'each function these updates replace is the version they were written from, or already the new one: '
         || coalesce((select string_agg(fn, ', ') from f where fp is distinct from before and fp is distinct from after), 'all recognised'),
         not exists (select 1 from f where fp is distinct from before and fp is distinct from after)
  union all select 3, 'the employee self-update guard still has its row 109 trigger', exists (select 1 from pg_trigger where tgname = 'employees_guard_self_update' and tgrelid = 'public.employees'::regclass)
) x order by row_no;
