-- R0A approval integrity: CONTAINMENT. CHANGES THE DATABASE (one function's access list, nothing else). Owner-run, after r0a_00 row 1 says OK.
-- What it does: removes EXECUTE on public.decide_leave_approval(uuid, approval_decision, text) from PUBLIC and from anon, and grants it
-- to authenticated, so signed-in people keep working exactly as before. The functions inside the database that call it run as its owner
-- and are not affected. service_role is not touched: a direct grant stays, a privilege it held only through PUBLIC ends with PUBLIC, and
-- none is added (no caller needs it; r0a_00 rows 5 and 6 show which case applies).
-- What it does not do: it does not correct the function. A caller that holds EXECUTE and has no signed-in identity is still not checked
-- against the assigned approver until migration 20270126000200 is applied. No row, no other function, no default privilege changes.
-- One transaction. It requires a recognised state before the first write (ORIGINAL, CONTAINED or CORRECTED; a repeat is harmless) and
-- checks the result before commit: definitions untouched, anon and PUBLIC without EXECUTE, authenticated with it. Otherwise nothing changes.
begin;

do $r0a$
declare
  v_state text;
  v_detail text;
begin
  select q.state, q.detail into v_state, v_detail from (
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
  ) q;
  if v_state is null or v_state not in ('ORIGINAL', 'CONTAINED', 'CORRECTED') then
    raise exception 'R0A containment stopped: the approval functions are not in a recognised state. State found: %. Nothing was changed. Facts: %', coalesce(v_state, 'none'), v_detail;
  end if;
  perform set_config('r0a.state_before', v_state, true);
end
$r0a$;

revoke execute on function public.decide_leave_approval(uuid, approval_decision, text) from public;
revoke execute on function public.decide_leave_approval(uuid, approval_decision, text) from anon;
grant execute on function public.decide_leave_approval(uuid, approval_decision, text) to authenticated;

do $r0a$
declare
  v_state text;
  v_detail text;
  v_before text := current_setting('r0a.state_before', true);
begin
  select q.state, q.detail into v_state, v_detail from (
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
  ) q;
  if not ((v_before in ('ORIGINAL', 'CONTAINED') and v_state = 'CONTAINED') or (v_before = 'CORRECTED' and v_state = 'CORRECTED')) then
    raise exception 'R0A containment stopped: the result is not the contained state (an inherited or unexpected grant remains, or a definition changed). State before: %, after: %. Nothing was changed. Facts: %', v_before, coalesce(v_state, 'none'), v_detail;
  end if;
end
$r0a$;

commit;
