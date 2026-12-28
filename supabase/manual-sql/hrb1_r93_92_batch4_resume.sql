-- hrb1_r93_92_batch4_resume.sql  |  RESUME exit processing paused by hrb1_r93_91_batch4_pause.sql. Restores only what that file changed. Run it only on an exact PAUSED state.
-- The two function bodies below are those of migration 20270126000500, word for word. Then run hrb1_r93_20_verify_readonly.sql: row 1 must say PASS.
-- Pending exits are applied by the next scheduled run, once each.
--
-- Owner-run. One transaction. Changes function definitions, three permissions and one insert guard; changes no row of any table. No migration is run, re-run or reversed.
-- Run the whole file as one script. Old copies of the row 93 packs must not be used on this schema.
begin;
set local search_path = public;  -- the trigger fingerprints below are read with this path

-- batch4-exit-state:begin (identical in hrb1_r93_91_batch4_pause.sql and hrb1_r93_92_batch4_resume.sql)
-- Reads the catalogue only. 'ACTIVE' or 'PAUSED' only when EVERY definition, permission and trigger below is exactly the one of that state on the complete Batch 4 schema
-- (through 20270126002300). Anything else names what differs. The session-scoped function disappears when the connection closes; nothing is stored.
create or replace function pg_temp.batch4_exit_state() returns text language plpgsql as $state$
declare
  v_missing text;
  v_active text;
  v_paused text;
begin
  if to_regclass('public.exit_leave_records') is null or to_regclass('public.employment_cases') is null or to_regclass('public.internship_terms') is null
     or to_regclass('public.payroll_statement_releases') is null or to_regclass('public.employment_exits') is null then
    return 'NOT SUPPORTED: this file is only for a database with every update through 20270126002300 installed';
  end if;
  with expected(fn, active_md5, paused_md5, active_priv, paused_priv, config, definer) as (values
    ('public._hr_access_held()', '5307caa6d8a6f728d5d52ec2584efc00', '5307caa6d8a6f728d5d52ec2584efc00', '000', '000', 'search_path=public, pg_temp', true),
    ('public._hr_account_held(uuid)', 'fce7f0cf6cbb58022e27b497db431184', 'fce7f0cf6cbb58022e27b497db431184', '000', '000', 'search_path=public, pg_temp', true),
    ('public._hr_annual_closing_entry_ids(uuid)', '2ad958ee809ebac4630878d7d0637fc5', '2ad958ee809ebac4630878d7d0637fc5', '000', '000', 'search_path=public', true),
    ('public._hr_annual_isolated_days(uuid)', '844d4da276b75cad42388265efd0cf6c', '844d4da276b75cad42388265efd0cf6c', '000', '000', 'search_path=public', true),
    ('public._hr_last_admin_continuity()', 'b04370a7a79fe47f77edc367f62609ee', 'b04370a7a79fe47f77edc367f62609ee', '000', '000', 'search_path=public, pg_temp', true),
    ('public._hr_process_exit(uuid,timestamp with time zone,text)', '08821944073759a9ed3afbf122012741', '08821944073759a9ed3afbf122012741', '000', '000', 'search_path=public', true),
    ('public._hr_session_open()', '31c8e423131a507effc75e115f19fa49', '31c8e423131a507effc75e115f19fa49', '000', '000', 'search_path=public, pg_temp', true),
    ('public._lc_separate(uuid,uuid,numeric)', '89194e25358af307aead5a0a2679623d', '89194e25358af307aead5a0a2679623d', '000', '000', 'search_path=public', true),
    ('public.current_employee_id()', 'd08a0a6e56a2b9bba18af5095720d98b', 'd08a0a6e56a2b9bba18af5095720d98b', '11_', '11_', '-', true),
    ('public.employee_private_fields(uuid)', 'f02e9ede7f0638f564e665c5999e23e8', 'f02e9ede7f0638f564e665c5999e23e8', '01_', '01_', 'search_path=public, pg_temp', true),
    ('public.employees_exit_guard()', '8e2925a57a6b0c288e57fa0ed4f6f16d', '8e2925a57a6b0c288e57fa0ed4f6f16d', '000', '000', 'search_path=public, pg_temp', false),
    ('public.forfeit_recovery_leave_on_termination(uuid)', '4dd4000fae5df42da9cdb0dc98625992', '4dd4000fae5df42da9cdb0dc98625992', '01_', '01_', 'search_path=public', true),
    ('public.guard_employee_self_update()', 'ca0579b6cf6c7c164ae03eebc40d691b', 'ca0579b6cf6c7c164ae03eebc40d691b', '11_', '11_', '-', false),
    ('public.guard_profiles_self_update()', '0fcdf0e64b0f5a53a50cef86cf95f047', '0fcdf0e64b0f5a53a50cef86cf95f047', '11_', '11_', '-', false),
    ('public.has_role(app_role,uuid,text)', 'ea01569207a7b4c50f2dfa68fbb36d2c', 'ea01569207a7b4c50f2dfa68fbb36d2c', '11_', '11_', 'search_path=public', true),
    ('public.has_role_any_scope(app_role)', 'eb434da4f0f0cf3533c4f28767104a15', 'eb434da4f0f0cf3533c4f28767104a15', '11_', '11_', 'search_path=public', true),
    ('public.hr_apply_exit_now(uuid)', '14f4f767a21bd0a0f7ce989a0a73dbe0', '14f4f767a21bd0a0f7ce989a0a73dbe0', '01_', '01_', 'search_path=public', true),
    ('public.hr_decide_exit_correction(uuid,boolean,text)', '4ac260b94857e9f35a03a06e0ffad7cb', '4ac260b94857e9f35a03a06e0ffad7cb', '01_', '00_', 'search_path=public', true),
    ('public.hr_exit_impact(uuid,date)', 'b0824378c1518883f071618409678928', 'b0824378c1518883f071618409678928', '01_', '01_', 'search_path=public', true),
    ('public.hr_process_due_exits(timestamp with time zone)', '925f8e9f8d0c4f7f9ef25e99f1aab509', '04294e6e3e32d9ba3503a3518013b19b', '001', '001', 'search_path=public', true),
    ('public.hr_reconcile_period_balance(uuid,text)', 'ffd68a7c85f5d5b1d3ecd9895620b87d', 'ffd68a7c85f5d5b1d3ecd9895620b87d', '01_', '01_', 'search_path=public', true),
    ('public.hr_rehire_employee(uuid,date,text)', '48df8ff7ba8eab0ed21549fbf68b21df', '48df8ff7ba8eab0ed21549fbf68b21df', '01_', '00_', 'search_path=public', true),
    ('public.hr_request_exit_correction(uuid,date,text)', '10e632e1924a36c3c56304a6e048cd1e', '10e632e1924a36c3c56304a6e048cd1e', '01_', '00_', 'search_path=public', true),
    ('public.hr_schedule_exit(uuid,date,timestamp with time zone,text)', '572ce70ffa0f88cd97c95bc2a9391b95', '572ce70ffa0f88cd97c95bc2a9391b95', '01_', '01_', 'search_path=public', true),
    ('public.lc_separate_old_balance(uuid,text,numeric)', '302cd9825d8d72f4d7273e649955da08', '302cd9825d8d72f4d7273e649955da08', '01_', '01_', 'search_path=public', true),
    ('public.lc_separate_on_rehire()', '68fd7b52e83b5936683257f42a0fc375', '68fd7b52e83b5936683257f42a0fc375', '000', '000', 'search_path=public', true),
    ('public.leave_requests_period_isolation()', 'edbdaf5be0db759096b649fb76f839ea', 'edbdaf5be0db759096b649fb76f839ea', '000', '000', 'search_path=public', true),
    ('public.pay_session_active()', '3365525185d9d253c6d7e73cda7ccbaf', '3365525185d9d253c6d7e73cda7ccbaf', '11_', '11_', 'search_path=public, pg_temp', true),
    ('public.session_account_active()', '3365525185d9d253c6d7e73cda7ccbaf', '3365525185d9d253c6d7e73cda7ccbaf', '01_', '01_', 'search_path=public, pg_temp', true),
    ('public.session_employment_check()', 'feccab64f3166777e996d00a1fa468c2', '0d2d3405ac884bddca913a80e2870b91', '01_', '01_', 'search_path=public', true),
    ('public.set_account_status(uuid,account_status,text)', '07b0b992fbb5f58cf2cf98f2c78f9945', '07b0b992fbb5f58cf2cf98f2c78f9945', '01_', '01_', 'search_path=public', true),
    ('public.terminate_employee(uuid,date)', '3512dc161011c9eb6e4943094fe41b3c', '3512dc161011c9eb6e4943094fe41b3c', '01_', '01_', 'search_path=public', true)
  ), found as (
    select e.*, p.oid is not null as present, md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) as md5_found,
           concat(has_function_privilege('anon', p.oid, 'execute')::int, has_function_privilege('authenticated', p.oid, 'execute')::int, has_function_privilege('service_role', p.oid, 'execute')::int) as priv,
           coalesce(array_to_string(p.proconfig, ';'), '-') as config_found, p.prosecdef as definer_found
      from expected e left join pg_proc p on p.oid = to_regprocedure(e.fn)
  )
  select string_agg(fn, ', ' order by fn) filter (where not present or md5_found <> active_md5 or priv not like active_priv or config_found <> config or definer_found <> definer),
         string_agg(fn, ', ' order by fn) filter (where not present or md5_found <> paused_md5 or priv not like paused_priv or config_found <> config or definer_found <> definer)
    into v_active, v_paused from found;
  with expected(tg, rel, md5) as (values
    ('employees_exit_guard', 'public.employees', '6eb6ff508c360b08b31a2be353dca983'),
    ('leave_requests_period_isolation', 'public.leave_requests', '233c8f483b5a86bb43c59bf3dad4bffe'),
    ('zz_lc_separate_on_rehire', 'public.employment_periods', 'd9e2488c12830dcb12b5cf1b4117a8b2')
  )
  select string_agg('trigger ' || e.tg, ', ' order by e.tg) into v_missing
    from expected e where not exists (select 1 from pg_trigger g where g.tgrelid = to_regclass(e.rel) and g.tgname = e.tg and g.tgenabled = 'O' and md5(pg_get_triggerdef(g.oid)) = e.md5);
  if to_regprocedure('public.employment_exits_recovery_guard()') is null
     and not exists (select 1 from pg_trigger g where g.tgrelid = to_regclass('public.employment_exits') and g.tgname = 'employment_exits_recovery_guard') then
    if v_missing is null and v_active is null then return 'ACTIVE'; end if;
  else
    if v_missing is null and v_paused is null
       and exists (select 1 from pg_trigger g where g.tgrelid = to_regclass('public.employment_exits') and g.tgname = 'employment_exits_recovery_guard' and g.tgenabled = 'O'
                    and md5(pg_get_triggerdef(g.oid)) = 'bf8c7158bdfc62e445a0f73b2ad7c50a')
       and exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.employment_exits_recovery_guard()') and md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) = '820dd8b6436f5dd5ba42f0099a4d7dbe'
                    and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')) then
      return 'PAUSED';
    end if;
    v_active := v_paused;   -- report against the paused definitions when the insert guard is there
  end if;
  return 'NOT SUPPORTED: differs from the supported state in: ' || coalesce(nullif(concat_ws(', ', v_active, v_missing), ''), 'the pause insert guard');
end $state$;
-- batch4-exit-state:end

do $hrb1$
declare
  v_state text := pg_temp.batch4_exit_state();
begin
  if v_state = 'ACTIVE' then
    raise notice 'hrb1_r93_92: already active. Nothing was changed.';
    return;
  end if;
  if v_state <> 'PAUSED' then
    raise exception 'hrb1_r93_92 stopped before any change. State found: %. Keep the database as it is and escalate.', v_state;
  end if;

create or replace function public.hr_process_due_exits(p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_res jsonb;
  v_effects integer := 0;
  v_access integer := 0;
  v_failed integer := 0;
  v_blocked jsonb := '[]'::jsonb;
  v_users jsonb := '[]'::jsonb;
  v_failures jsonb := '[]'::jsonb;
  v_ahead jsonb := '[]'::jsonb;   -- ADDED (round 2)
begin
  perform set_config('lock_timeout', '10s', true);
  for r in
    select x.id, x.employee_id
      from employment_exits x join employees em on em.id = x.employee_id
     where x.closed_by_rehire_at is null and x.status in ('scheduled', 'effective')
       -- CHANGED (round 2): every open exit whose access is not yet removed is visited, due or not, so that a blocker is recorded BEFORE the cutoff (nothing else is done early)
       and ((x.status = 'scheduled' and hr_business_date(em.country_code, p_at) > x.last_day) or x.access_applied_at is null)
     order by x.last_day, x.scheduled_at
  loop
    begin
      v_res := _hr_process_exit(r.id, p_at, 'all');
      if (v_res ->> 'effect_applied')::boolean then v_effects := v_effects + 1; end if;
      if v_res ->> 'access' = 'deactivated' then
        v_access := v_access + 1;
        v_users := v_users || to_jsonb(v_res -> 'exit' ->> 'access_user_id');
      elsif v_res ->> 'access' = 'blocked' then
        v_blocked := v_blocked || jsonb_build_object('exit_id', r.id, 'employee_id', r.employee_id, 'reason', v_res -> 'exit' ->> 'access_blocker');
      elsif v_res ->> 'access' is null and v_res -> 'exit' ->> 'access_blocker' is not null and v_res -> 'exit' ->> 'access_applied_at' is null then
        v_ahead := v_ahead || jsonb_build_object('exit_id', r.id, 'employee_id', r.employee_id, 'access_cutoff_at', v_res -> 'exit' -> 'access_cutoff_at', 'reason', v_res -> 'exit' ->> 'access_blocker');
      end if;
    exception when others then
      v_failed := v_failed + 1;
      v_failures := v_failures || jsonb_build_object('exit_id', r.id, 'employee_id', r.employee_id, 'sqlstate', sqlstate, 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('ran_at', p_at, 'effects_applied', v_effects, 'access_removed', v_access, 'deactivated_user_ids', v_users, 'access_blocked', v_blocked, 'failed', v_failed, 'failures', v_failures,
                            'access_blocked_ahead', v_ahead);
end;
$$;

create or replace function public.session_employment_check()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exit uuid;
  v_res jsonb := null;
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '28000'; end if;
  select x.id into v_exit
    from employment_exits x join employees e on e.id = x.employee_id
   where e.user_id = auth.uid() and e.deleted_at is null and x.closed_by_rehire_at is null and x.status in ('scheduled', 'effective')
     and x.access_applied_at is null and x.access_cutoff_at <= now()
   limit 1;
  if v_exit is not null then
    v_res := _hr_process_exit(v_exit, now(), 'access');
  end if;
  -- CHANGED (round 2): 'active' is false from the cutoff instant even when the account could not be deactivated (pay_session_active reads the exit record). ADDED: whether the
  -- account row itself is still active (the sign-in block is placed only when it is not), whether access is held by the employment record (cutoff due, or rehired and not yet started or reviewed), and the last-administrator continuity case.
  return jsonb_build_object('active', pay_session_active(), 'cutoff_applied', coalesce(v_res ->> 'access', '') = 'deactivated', 'user_id', auth.uid(),
    'account_active', exists (select 1 from profiles pr where pr.id = auth.uid() and pr.is_active and pr.account_status <> 'deactivated'),
    'access_held', _hr_access_held(), 'continuity_admin', _hr_last_admin_continuity());
end;
$$;

drop trigger employment_exits_recovery_guard on public.employment_exits;
drop function public.employment_exits_recovery_guard();

grant execute on function public.hr_request_exit_correction(uuid, date, text) to authenticated;
grant execute on function public.hr_decide_exit_correction(uuid, boolean, text) to authenticated;
grant execute on function public.hr_rehire_employee(uuid, date, text) to authenticated;

  if pg_temp.batch4_exit_state() <> 'ACTIVE' then
    raise exception 'hrb1_r93_92 did not reach the active state (%). Nothing was changed.', pg_temp.batch4_exit_state();
  end if;
end $hrb1$;

select pg_temp.batch4_exit_state() as batch4_exit_state;
commit;
