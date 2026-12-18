-- READ-ONLY preflight for 20270122000700_deactivated_approver_reads. Changes nothing. 'check' rows must say OK; 'information' rows are counts only.
select 1 as row_no, 'check' as kind, 'pay_session_active() exists (needs 20270120000100)' as check_name, case when to_regprocedure('public.pay_session_active()') is not null then 'OK' else 'FAIL' end as result
union all select 2, 'check', 'recovery_decider_inbox(uuid[]) exists (20261216000600)', case when to_regprocedure('public.recovery_decider_inbox(uuid[])') is not null then 'OK' else 'FAIL' end
union all select 3, 'check', 'approvals, timesheets and recovery_credit_requests exist', case when (select count(*) from information_schema.tables where table_schema='public' and table_name in ('approvals','timesheets','recovery_credit_requests'))=3 then 'OK' else 'FAIL' end
union all select 4, 'information', 'already installed? (restrictive policies present, of 3)', case when (select count(*) from pg_policies where schemaname='public' and policyname='inactive_session_approver_read')=0 then 'not yet installed' else 'installed: '||(select count(*) from pg_policies where schemaname='public' and policyname='inactive_session_approver_read')||' of 3' end
union all select 5, 'information', 'pending approvals (count, no names)', (select count(*) from public.approvals where decision='pending')::text
order by 1;
