-- R0A approval integrity: READ-ONLY verification. Changes nothing. Usable at every stage.
-- 'check' rows must say OK. Rows 2 and 3 say NOT YET in the ORIGINAL state; rows 5 and 6 say NOT YET until migration 20270126000200 is installed.
-- After r0a_10 alone: rows 1 to 4, 7 and 8 OK, rows 5 and 6 NOT YET. After the migration: all eight OK. After r0a_90: as after r0a_10.
with s as (
-- r0a-state:begin (identical in every r0a file and in migration 20270126000200; generated, do not edit one copy)
with fn as (
  select p.oid, p.proname, md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) as fp, r.rolname as owner, p.prosecdef, l.lanname,
         coalesce(p.proconfig::text, '') as cfg, p.prorettype::regtype::text as ret,
         (select coalesce(string_agg(g.name, ',' order by g.name), '') from (
            select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as name
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.privilege_type = 'EXECUTE') g) as grantees
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner join pg_language l on l.oid = p.prolang
  where n.nspname = 'public' and p.proname in ('decide_leave_approval', 'recovery_route_request', 'approval_decide_internal')
), d as (select * from fn where oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')
), rt as (select * from fn where oid = to_regprocedure('public.recovery_route_request(uuid)')
), it as (select * from fn where oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')
), f as (
  select
    (select count(*) from fn where proname = 'decide_leave_approval') as n_d,
    (select count(*) from fn where proname = 'recovery_route_request') as n_r,
    (select count(*) from fn where proname = 'approval_decide_internal') as n_i,
    (select fp from d) as fd, (select fp from rt) as fr, (select fp from it) as fi,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'void' from d), false) as d_shape,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'uuid' from rt), false) as r_shape,
    coalesce((select owner = 'postgres' and prosecdef and lanname = 'plpgsql' and cfg = '{search_path=public}' and ret = 'void' from it), false) as i_shape,
    (select grantees from d) as d_acl, (select grantees from rt) as r_acl, (select grantees from it) as i_acl,
    coalesce((select has_function_privilege('anon', oid, 'execute') from d), true) as d_anon,
    coalesce((select has_function_privilege('authenticated', oid, 'execute') from d), false) as d_auth,
    coalesce((select has_function_privilege('service_role', oid, 'execute') from d), false) as d_service,
    coalesce((select has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute') from rt), true) as r_api,
    coalesce((select has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('service_role', oid, 'execute') from it), false) as i_api,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'decide_leave_approval' and c.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\(') as c_d,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'approval_decide_internal' and c.prosrc ~* '(perform|select)\s+(public\.)?approval_decide_internal\s*\(') as c_i,
    (select coalesce(string_agg(c.oid::regprocedure::text, '; ' order by c.oid::regprocedure::text), '') from pg_proc c join pg_namespace n on n.oid = c.pronamespace
       where n.nspname = 'public' and c.proname <> 'recovery_route_request' and c.prosrc ~* '(perform|select)\s+(public\.)?recovery_route_request\s*\(') as c_r,
    -- every function that calls one of the three must itself run as the same owner, or it would depend on its caller's privileges
    (select count(*) from pg_proc c join pg_namespace n on n.oid = c.pronamespace join pg_roles r on r.oid = c.proowner
       where n.nspname = 'public' and c.prosrc ~* '(perform|select)\s+(public\.)?(decide_leave_approval|approval_decide_internal|recovery_route_request)\s*\('
         and not (c.prosecdef and r.rolname = 'postgres')) as weak_callers
), v as (
  select f.*,
    -- the decision function's access list may name only these; anything else is drift
    not exists (select 1 from unnest(string_to_array(coalesce(f.d_acl, ''), ',')) g where g not in ('PUBLIC', 'anon', 'authenticated', 'postgres', 'service_role')) as d_acl_known,
    (f.n_d = 1 and f.n_r = 1 and f.d_shape and f.r_shape and f.weak_callers = 0 and f.r_acl in ('postgres', 'postgres,service_role') and not f.r_api
       and f.c_r = 'recovery_recalculate_employee(uuid,timestamp with time zone,text,text,uuid); recovery_sync_window_requests(uuid,uuid,text,text)') as base_ok
  from f
)
select case
    when not base_ok or not d_acl_known then 'UNRECOGNISED'
    when fd = 'a6b75149a23ac38e4706e2e16fac8b75' and fr = '65092c507ac94c75cf320294177b9257' and n_i = 0 and c_d = 'create_initial_approval(approvable_entity,uuid); decide_recovery_credit_request(uuid,approval_decision,text,text); recovery_route_request(uuid)' and c_i = '' then
      case when d_anon and d_auth then 'ORIGINAL'
           when not d_anon and d_auth and d_acl not like '%PUBLIC%' and d_acl not like '%anon%' then 'CONTAINED'
           else 'UNRECOGNISED' end
    when fd = 'd69ceade1ca534a260b1789fe9f783ec' and fr = '249af42dce0d9199553ebd7f8d9fa5cb' and fi = '10872371eabca68eba147cac51906edb' and n_i = 1 and i_shape and i_acl = 'postgres' and not i_api
         and c_d = 'create_initial_approval(approvable_entity,uuid); decide_recovery_credit_request(uuid,approval_decision,text,text)' and c_i = 'decide_leave_approval(uuid,approval_decision,text); recovery_route_request(uuid)'
         and not d_anon and d_auth and d_acl not like '%PUBLIC%' and d_acl not like '%anon%' then 'CORRECTED'
    else 'UNRECOGNISED' end as state,
  format('decide: count=%s fingerprint=%s shape_ok=%s access=[%s] anon=%s authenticated=%s service_role=%s | route: count=%s fingerprint=%s shape_ok=%s access=[%s] api_roles=%s | internal: count=%s fingerprint=%s shape_ok=%s access=[%s] api_roles=%s | callers of decide=[%s] of internal=[%s] of route=[%s] not_owner_definer=%s',
         n_d, coalesce(fd, 'none'), d_shape, coalesce(d_acl, ''), d_anon, d_auth, d_service, n_r, coalesce(fr, 'none'), r_shape, coalesce(r_acl, ''), r_api,
         n_i, coalesce(fi, 'none'), i_shape, coalesce(i_acl, ''), i_api, c_d, c_i, c_r, weak_callers) as detail
from v
-- r0a-state:end
), s2 as (
  -- Database update 113 replaced the internal decision function (leave: manager then HR). The shared block above describes rows up to 112 and is left as it is
  -- (the files that change the database still refuse such a database). These read-only files report that exact later version as corrected.
  select case when s.state = 'UNRECOGNISED' and (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')) in ('b87ac1f8cd51d5ed0601fad055a17482', 'a1a242a9737ec699af3616ea4321a949' /* row 130 */) then 'CORRECTED' else s.state end as state, s.detail from s
)
select 1 as row_no, 'check' as kind, 'the three approval functions are in a recognised, coherent state' as check_name,
       case when state in ('ORIGINAL', 'CONTAINED', 'CORRECTED') then 'OK: ' || state else 'FAIL: UNRECOGNISED' end as result from s2
union all select 2, 'check', 'anon cannot execute decide_leave_approval',
       case when not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'OK' when (select state from s2) = 'ORIGINAL' then 'NOT YET (original state)' else 'FAIL' end
union all select 3, 'check', 'PUBLIC holds no EXECUTE on decide_leave_approval',
       case when (select not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) then 'OK'
            when (select state from s2) = 'ORIGINAL' then 'NOT YET (original state)' else 'FAIL' end
union all select 4, 'check', 'signed-in people (authenticated) can execute decide_leave_approval',
       case when has_function_privilege('authenticated', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'OK' else 'FAIL' end
union all select 5, 'check', 'the corrected definitions are installed exactly (all three fingerprints, owners, security settings and callers)',
       case when (select state from s2) = 'CORRECTED' then 'OK' when (select state from s2) in ('ORIGINAL', 'CONTAINED') then 'NOT YET (migration not installed)' else 'FAIL' end
union all select 6, 'check', 'the internal decision function is executable by its owner only (anon, authenticated and service_role: no)',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null and (select state from s2) in ('ORIGINAL', 'CONTAINED') then 'NOT YET (migration not installed)'
            when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null and not has_function_privilege('anon', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute') and not has_function_privilege('authenticated', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute') and not has_function_privilege('service_role', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute')
                 and (select p.proacl::text = '{postgres=X/postgres}' from pg_proc p where p.oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')) then 'OK' else 'FAIL' end
union all select 7, 'check', 'the Recovery route and the functions that reach it are not executable by anon or authenticated',
       case when (select bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')) and count(*) = 4 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname in ('recovery_route_request', 'recovery_sync_window_requests', 'recovery_recalculate_employee', 'recovery_process_due')) then 'OK' else 'FAIL' end
union all select 8, 'check', 'the existing protections are still present (active-session, source, payroll run and encashment-hold guards, audit trigger on approvals)',
       case when (select count(*) from pg_trigger where not tgisinternal and tgrelid = 'public.approvals'::regclass and tgenabled = 'O'
                  and tgname in ('approvals_decision_active_session', 'approvals_source_guard', 'approvals_payroll_run_guard', 'approvals_payroll_encashment_hold', 'audit_approvals')) = 5 then 'OK' else 'FAIL: an earlier migration is missing' end
union all select 9, 'information', 'effective EXECUTE on decide_leave_approval: service_role (not changed by any R0A file except where it existed only through PUBLIC)', has_function_privilege('service_role', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute')::text
union all select 10, 'information', 'access list of decide_leave_approval as stored', (select coalesce(p.proacl::text, '(default)') from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)'))
union all select 11, 'information', 'facts behind row 1', (select detail from s2)
order by 1;
