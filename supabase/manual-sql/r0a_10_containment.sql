-- R0A approval integrity: CONTAINMENT. CHANGES THE DATABASE (one function's access list, nothing else). Owner-run, after r0a_00 shows no FAIL.
-- What it does: removes EXECUTE on public.decide_leave_approval(uuid, approval_decision, text) from PUBLIC and from anon, and grants it
-- explicitly to authenticated and service_role, so signed-in people and the existing server paths keep working exactly as before.
-- What it does not do: it does not correct the function. A caller that holds EXECUTE and has no signed-in identity (service_role) is still
-- not checked against the assigned approver until migration 20270126000100 is applied. No row, no other function, no default privilege changes.
-- Works on the previous definition and on the corrected one; repeatable. One transaction: any failed check leaves the database unchanged.
begin;
do $r0a$
declare
  v_sig constant text := 'public.decide_leave_approval(uuid, approval_decision, text)';
  v_n int;
  v_fp text;
begin
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'decide_leave_approval';
  if v_n <> 1 or to_regprocedure(v_sig) is null then
    raise exception 'R0A containment stopped: expected exactly one % (found % functions of that name). Nothing was changed.', v_sig, v_n;
  end if;
  select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) into v_fp from pg_proc p where p.oid = to_regprocedure(v_sig);
  if v_fp <> 'a6b75149a23ac38e4706e2e16fac8b75' and to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is null then
    raise exception 'R0A containment stopped: unexpected definition of % (fingerprint %). Nothing was changed.', v_sig, v_fp;
  end if;
  if exists (select 1 from pg_proc c join pg_namespace n on n.oid = c.pronamespace
             where n.nspname = 'public' and c.proname <> 'decide_leave_approval' and c.prosrc ~* '(perform|select)\s+(public\.)?decide_leave_approval\s*\('
               and not (c.prosecdef and c.proowner = (select proowner from pg_proc where oid = to_regprocedure(v_sig)))) then
    raise exception 'R0A containment stopped: a database caller of % does not run as its owner and would lose access. Nothing was changed.', v_sig;
  end if;
end
$r0a$;

revoke execute on function public.decide_leave_approval(uuid, approval_decision, text) from public;
revoke execute on function public.decide_leave_approval(uuid, approval_decision, text) from anon;
grant execute on function public.decide_leave_approval(uuid, approval_decision, text) to authenticated;
grant execute on function public.decide_leave_approval(uuid, approval_decision, text) to service_role;

do $r0a$
begin
  if has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then
    raise exception 'R0A containment stopped: anon can still execute the function (an inherited or other grant remains). Nothing was changed.';
  end if;
  if not has_function_privilege('authenticated', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') or not has_function_privilege('service_role', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then
    raise exception 'R0A containment stopped: a legitimate caller lost access. Nothing was changed.';
  end if;
end
$r0a$;
commit;
