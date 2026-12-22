-- R0A approval integrity: READ-ONLY preflight. Changes nothing. Run it before r0a_10 or before migration 20270126000100.
-- 'check' rows must say OK before anything is applied; 'information' rows describe the present state and are not pass or fail.
-- "previous" = the definition in force after migration 20270125000200; "corrected" = after migration 20270126000100.
select 1 as row_no, 'check' as kind, 'exactly one public.decide_leave_approval, with the expected signature' as check_name,
       case when (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'decide_leave_approval') = 1
                 and to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)') is not null then 'OK' else 'FAIL: stop, the function identity is not what this pack was written for' end as result
union all select 2, 'check', 'decide_leave_approval is the previous definition, or the corrected one is already installed',
       case when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) = 'a6b75149a23ac38e4706e2e16fac8b75' then 'OK (previous definition)'
            when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null then 'OK (corrected definition already installed)'
            else 'FAIL: unexpected definition, stop' end
union all select 3, 'check', 'recovery_route_request is the previous definition, or the corrected one is already installed',
       case when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.recovery_route_request(uuid)')) = '65092c507ac94c75cf320294177b9257' then 'OK (previous definition)'
            when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null then 'OK (corrected definition already installed)'
            else 'FAIL: unexpected definition, stop' end
union all select 4, 'check', 'the function is SECURITY DEFINER and its owner can be read',
       case when (select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) then 'OK' else 'FAIL' end
union all select 5, 'check', 'the callers inside the database are SECURITY DEFINER with the same owner (they keep working when PUBLIC and anon lose EXECUTE)',
       case when (select bool_and(c.prosecdef and c.proowner = (select proowner from pg_proc where oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')))
                  from pg_proc c join pg_namespace n on n.oid = c.pronamespace
                  where n.nspname = 'public' and c.proname <> 'decide_leave_approval' and c.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\(') then 'OK' else 'FAIL: a caller would lose access, stop' end
union all select 6, 'information', 'effective EXECUTE now: anon', has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute')::text
union all select 7, 'information', 'effective EXECUTE now: authenticated', has_function_privilege('authenticated', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute')::text
union all select 8, 'information', 'effective EXECUTE now: service_role', has_function_privilege('service_role', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute')::text
union all select 9, 'information', 'EXECUTE granted to PUBLIC (an empty access list means the default: owner and PUBLIC)',
       (select (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))::text from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)'))
union all select 10, 'information', 'access list as stored', (select coalesce(p.proacl::text, '(default)') from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)'))
union all select 11, 'information', 'owner', (select p.proowner::regrole::text from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)'))
union all select 12, 'information', 'callers inside the database (expected: create_initial_approval, decide_recovery_credit_request, recovery_route_request; after the correction recovery_route_request leaves this list)',
       (select string_agg(c.oid::regprocedure::text, '; ' order by c.proname) from pg_proc c join pg_namespace n on n.oid = c.pronamespace
        where n.nspname = 'public' and c.proname <> 'decide_leave_approval' and c.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\(')
union all select 13, 'information', 'roles that are members of anon or authenticated (inherited paths)',
       (select coalesce(string_agg(m.member::regrole::text || ' in ' || m.roleid::regrole::text, '; '), 'none') from pg_auth_members m where m.roleid::regrole::text in ('anon', 'authenticated'))
union all select 14, 'information', 'corrected internal function installed', (to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null)::text
order by 1;
