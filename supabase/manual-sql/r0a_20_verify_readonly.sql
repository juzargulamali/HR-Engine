-- R0A approval integrity: READ-ONLY verification. Changes nothing. Run after r0a_10 (rows 1 to 4 apply) and again after migration 20270126000100 (all rows apply).
-- 'check' rows must say OK; rows marked "after the migration" say NOT YET while only the containment is in place.
select 1 as row_no, 'check' as kind, 'anon cannot execute decide_leave_approval' as check_name,
       case when not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'OK' else 'FAIL' end as result
union all select 2, 'check', 'PUBLIC holds no EXECUTE on decide_leave_approval',
       case when (select p.proacl is not null and not exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) then 'OK' else 'FAIL' end
union all select 3, 'check', 'signed-in people (authenticated) can still execute it',
       case when has_function_privilege('authenticated', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'OK' else 'FAIL' end
union all select 4, 'check', 'service_role still holds EXECUTE (unchanged dependency)',
       case when has_function_privilege('service_role', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'OK' else 'FAIL' end
union all select 5, 'check', 'after the migration: the internal decision function exists and no API role can execute it',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null then 'NOT YET (containment only)'
            when not has_function_privilege('anon', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute') and not has_function_privilege('authenticated', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute') and not has_function_privilege('service_role', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute') then 'OK' else 'FAIL' end
union all select 6, 'check', 'after the migration: decide_leave_approval refuses a missing identity in its own body',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null then 'NOT YET (containment only)'
            when (select p.prosrc like '%auth.uid() is null%' and p.prosrc like '%Sign in to decide an approval.%' and p.prosrc like '%approval_decide_internal%' from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) then 'OK' else 'FAIL' end
union all select 7, 'check', 'after the migration: the internal function no longer treats a missing identity as permission, and the payroll authoriser is the deciding person',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null then 'NOT YET (containment only)'
            when (select p.prosrc not like '%auth.uid() is not null and v_approval.approver_id <> auth.uid()%' and p.prosrc like '%authorized_by = p_actor%' and p.prosrc not like '%coalesce(auth.uid(), v_requester_user_id)%' from pg_proc p where p.oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')) then 'OK' else 'FAIL' end
union all select 8, 'check', 'after the migration: the automated Recovery decision calls the internal function with its named origin',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null then 'NOT YET (containment only)'
            when (select p.prosrc like '%approval_decide_internal%' and p.prosrc like '%system:executive_recovery_auto%' and p.prosrc !~* 'perform\s+decide_leave_approval' from pg_proc p where p.oid = to_regprocedure('public.recovery_route_request(uuid)'))
                 and not has_function_privilege('anon', 'public.recovery_route_request(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.recovery_route_request(uuid)', 'execute') then 'OK' else 'FAIL' end
union all select 9, 'check', 'the existing protections are still present (active-session, source, payroll run and encashment-hold guards, audit trigger on approvals)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgrelid = 'public.approvals'::regclass and tgenabled = 'O'
                  and tgname in ('approvals_decision_active_session', 'approvals_source_guard', 'approvals_payroll_run_guard', 'approvals_payroll_encashment_hold', 'audit_approvals')) = 5 then 'OK' else 'FAIL: an earlier migration is missing' end
union all select 10, 'information', 'access list as stored', (select coalesce(p.proacl::text, '(default)') from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)'))
order by 1;
