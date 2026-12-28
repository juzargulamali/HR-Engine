-- HR Batch 1, row 93 (employment end dates, access cutoff, rehire): FORWARD RECOVERY. CHANGES THE DATABASE. Owner-run, only if the new behaviour must be switched off.
-- It moves FORWARD. It never puts back an older function body, and it removes nothing that was recorded.
--
-- WHAT IT SWITCHES OFF
--   1. The scheduled exit run (hr_process_due_exits) does nothing and says so ('switched_off'). The daily /api/cron/employment-changes run keeps applying job and pay changes.
--   2. The own-session check (session_employment_check) no longer applies an access cutoff; it only reports whether the account is active.
--   2b. (round 2) The database no longer closes an open session at the cutoff instant by itself, no longer holds a rehired person's old account until the access review, and
--      current_employee_id() no longer looks at the account status: the session helpers answer as they did before the migration. Access then ends when the cutoff is APPLIED
--      (HR's Apply now) or the account is suspended, as before row 93. Reactivating a rehired person's account still needs the recorded access review (set_account_status).
--   3. A NEW exit can be recorded only when its last day has already passed AND its access cutoff is not in the future (an insert guard on employment_exits). In other words:
--      HR can still end employment that has ended; nothing can be scheduled for later.
--   4. Signed-in people can no longer request or decide a correction of a recorded last day, or record a rehire (EXECUTE is removed from authenticated on those three functions).
--
-- WHAT STAYS EXACTLY AS INSTALLED
--   * The PEOPLE-01 protection: terminate_employee leaves a leaver untouched, and a plain update cannot set, clear or re-date 'terminated' (employees_exit_guard).
--   * One Recovery forfeiture per employment period. The reactivation gate in set_account_status. Deactivation and emergency suspension (unchanged by row 93 in the first place).
--   * Every recorded exit, correction and earlier period, and the "payment not tracked" hold on Annual Leave.
--   * (remaining corrections) Poland's termination leave reconciliation stays one record per exit: the key, the two unique indexes and the three functions that refuse to reuse an
--     earlier exit's record are NOT switched off (with two records for one person the old one-per-person key could not be put back, and reuse is the defect).
--   * HR can still cancel a scheduled exit, press Apply now on one that is due, withdraw a correction they prepared, and record a reconciliation; a System Administrator can still
--     record an access review. Exits already scheduled stay scheduled: they are NOT applied automatically while this is in force (they show as overdue for HR to apply or cancel).
--
-- ONLY for a database WITHOUT update 105 (20270126001700) and later; on any newer schema this file refuses. With every update through 20270126002300 installed use
-- hrb1_r93_91_batch4_pause.sql and hrb1_r93_92_batch4_resume.sql instead. Never install a later update while this switch-off is in force: switch back on and verify first.
-- HOW TO SWITCH BACK ON: run migration 20270126000500_hr_employment_exit_access_rehire.sql again (never once update 105 is installed). It re-creates the four function
-- bodies and the three grants and removes the insert guard. Then run hrb1_r93_20_verify_readonly.sql: row 1 must say INSTALLED.
--
-- BEFORE ANY WRITE it requires the INSTALLED state exactly (or SWITCHED_OFF: a repeat, which changes nothing). It stops on BEFORE (nothing to switch off), PARTIAL and UNRECOGNISED:
-- in those cases this file is not the right tool and nothing is changed. Before commit it requires the SWITCHED_OFF state. One transaction. No row of any table is changed.
begin;

-- Newer schemas: this older switch-off would also remove the access holds (exit cutoff, rehire review, internship end). It is refused before anything is read or written.
do $hrb1$
begin
  if to_regclass('public.exit_leave_records') is not null or to_regclass('public.employment_cases') is not null or to_regclass('public.internship_terms') is not null then
    raise exception 'hrb1_r93_90 is only for a database without update 105 (20270126001700) and later. With every update through 20270126002300 use hrb1_r93_91_batch4_pause.sql; in between, stop and escalate. Nothing was changed.';
  end if;
end $hrb1$;

do $hrb1$
declare
  v_state text;
  v_detail text;
begin
  select q.state, q.detail into v_state, v_detail from (
-- hrb1-r93-state:begin (identical in the three hrb1_r93 files; the same fingerprints are in migration 20270126000500)
with expected(fn, fp_before, fp_installed) as (values
  ('public.terminate_employee(uuid,date)',                '4ecba1d3ee24b271654afc0706881905', '3512dc161011c9eb6e4943094fe41b3c'),
  ('public.forfeit_recovery_leave_on_termination(uuid)',  '4fdc8394e9acdb5643d8660cce554a93', '4dd4000fae5df42da9cdb0dc98625992'),
  ('public.set_account_status(uuid,account_status,text)', '3d739fc46db35f51aea3079eeeb2ee36', '07b0b992fbb5f58cf2cf98f2c78f9945'),
  ('public.guard_employee_self_update()',                 '84810e3dba0b81152ab5222eb62c407e', 'ca0579b6cf6c7c164ae03eebc40d691b'),
  ('public.guard_profiles_self_update()',                 '44e979db9aed5d8f8c5b8af56ea51921', '0fcdf0e64b0f5a53a50cef86cf95f047'),
  ('public.pay_session_active()',                         'cfec7d4d53ad5a4e8412fa2eda951fc4', '3365525185d9d253c6d7e73cda7ccbaf'),
  ('public.session_account_active()',                     'cfec7d4d53ad5a4e8412fa2eda951fc4', '3365525185d9d253c6d7e73cda7ccbaf'),
  ('public.has_role(app_role,uuid,text)',                 '0541e4785068a77c084c798c213fb2b7', 'ea01569207a7b4c50f2dfa68fbb36d2c'),
  ('public.has_role_any_scope(app_role)',                 'a32720675bdb9b4804b9022b5e2893ee', 'eb434da4f0f0cf3533c4f28767104a15'),
  ('public.current_employee_id()',                        'cf5d6d34f92645b07ed01613ea642646', 'd08a0a6e56a2b9bba18af5095720d98b'),
  ('public.employee_private_fields(uuid)',                '4a0628780033caf6a6e79f674234ccab', 'f02e9ede7f0638f564e665c5999e23e8')
), found as (
  select e.fn, e.fp_before, e.fp_installed,
         (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(e.fn)) as fp
  from expected e
), new_objects(n) as (
  select (to_regclass('public.employment_exits') is not null)::int + (to_regclass('public.employment_exit_corrections') is not null)::int + (to_regclass('public.employment_periods') is not null)::int
       + (to_regprocedure('public.hr_schedule_exit(uuid,date,timestamptz,text)') is not null)::int + (to_regprocedure('public.hr_process_due_exits(timestamptz)') is not null)::int
       + (to_regprocedure('public._hr_process_exit(uuid,timestamptz,text)') is not null)::int + (to_regprocedure('public.hr_rehire_employee(uuid,date,text)') is not null)::int
       + (to_regprocedure('public.hr_decide_exit_correction(uuid,boolean,text)') is not null)::int + (to_regprocedure('public.session_employment_check()') is not null)::int
), st as (
  select
    (select count(*) from found where fp = fp_before) as n_before,
    (select count(*) from found where fp = fp_installed) as n_installed,
    (select n from new_objects) as n_new,
    (select coalesce(string_agg(format('%s=%s', fn, coalesce(fp, 'missing')), '; ' order by fn), '') from found where fp is null or fp not in (fp_before, fp_installed)) as unknown
)
select case
         when unknown <> '' then 'UNRECOGNISED'
         when n_before = 11 and n_new = 0 then 'BEFORE'
         when n_installed = 11 and n_new = 9 then
           case when to_regprocedure('public.employment_exits_recovery_guard()') is not null then 'SWITCHED_OFF' else 'INSTALLED' end
         else 'PARTIAL' end as state,
       format('replaced functions: %s of 11 as before, %s of 11 as installed; new objects present: %s of 9; unrecognised: [%s]', n_before, n_installed, n_new, unknown) as detail
from st
-- hrb1-r93-state:end
  ) q;
  if v_state not in ('INSTALLED', 'SWITCHED_OFF') then
    raise exception 'hrb1_r93_90 is only for a database where migration 20270126000500 is fully installed. State found: % (%). Nothing was changed.', v_state, v_detail;
  end if;
end $hrb1$;

-- 1. The scheduled run: does nothing, same shape of answer, and says it is switched off.
create or replace function public.hr_process_due_exits(p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return jsonb_build_object('ran_at', p_at, 'effects_applied', 0, 'access_removed', 0, 'deactivated_user_ids', '[]'::jsonb, 'access_blocked', '[]'::jsonb, 'failed', 0, 'failures', '[]'::jsonb,
                            'switched_off', true);
end;
$$;
revoke all on function public.hr_process_due_exits(timestamptz) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.hr_process_due_exits(timestamptz) to service_role;
  end if;
end $$;

-- 2. The own-session check: reports, applies nothing.
create or replace function public.session_employment_check()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Sign in to continue.' using errcode = '28000'; end if;
  return jsonb_build_object('active', pay_session_active(), 'cutoff_applied', false, 'user_id', auth.uid(), 'switched_off', true,
    'account_active', pay_session_active(), 'access_held', false, 'continuity_admin', false);
end;
$$;
revoke all on function public.session_employment_check() from public, anon;
grant execute on function public.session_employment_check() to authenticated;

-- 2b. (round 2) The session helpers stop reading the exit record and the account row on behalf of has_role / current_employee_id: pay_session_active, session_account_active,
--     has_role, has_role_any_scope, current_employee_id and employee_private_fields then answer exactly as they did before migration 20270126000500 (their own bodies are NOT
--     touched and no older body is restored; only these two internal switches change). Consequence, stated plainly: while this is in force an open session again keeps its access
--     after HR's cutoff until the cutoff is applied by HR's Apply now (the scheduled run is off, item 1), a suspended account again reads its own records that only ask
--     current_employee_id(), and a rehired person whose old account was never deactivated has that account's old access until a System Administrator reviews it.
create or replace function public._hr_access_held()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select false;   -- switched_off (hrb1_r93_90_forward_recovery.sql)
$$;
create or replace function public._hr_session_open()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select true;   -- switched_off (hrb1_r93_90_forward_recovery.sql)
$$;
-- 2c. (remaining corrections) The other modules' access helpers (Sales, Inventory, Budget, Projects / Operations, Chat, JARVIS) keep the one condition the migration added to
--     them, and that condition now always answers "not held": they behave exactly as before migration 20270126000500. No helper body is touched or restored.
create or replace function public._hr_account_held(p_user uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select false;   -- switched_off (hrb1_r93_90_forward_recovery.sql)
$$;
revoke all on function public._hr_account_held(uuid) from public, anon, authenticated;
revoke all on function public._hr_access_held() from public, anon, authenticated;
revoke all on function public._hr_session_open() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public._hr_access_held() from service_role;
    revoke all on function public._hr_session_open() from service_role;
    revoke all on function public._hr_account_held(uuid) from service_role;
  end if;
end $$;

-- 3. No exit can be recorded for later. An exit whose last day has passed, with access ending no later than now, is still accepted (and is applied at once by hr_schedule_exit).
create or replace function public.employment_exits_recovery_guard()
returns trigger
language plpgsql
as $$
declare
  v_country text;
begin
  select country_code into v_country from public.employees where id = new.employee_id;
  if new.last_day >= public.hr_business_date(v_country, now()) or new.access_cutoff_at > now() then
    raise exception 'Scheduling the end of employment for today or a later date is switched off at the moment. Record it once the last day has passed, with access ending at the end of the last day.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.employment_exits_recovery_guard() from public, anon, authenticated;
drop trigger if exists employment_exits_recovery_guard on public.employment_exits;
create trigger employment_exits_recovery_guard before insert on public.employment_exits
  for each row execute function public.employment_exits_recovery_guard();

-- 4. Correction (request and decision) and rehire: not callable by signed-in people.
revoke execute on function public.hr_request_exit_correction(uuid, date, text) from authenticated;
revoke execute on function public.hr_decide_exit_correction(uuid, boolean, text) from authenticated;
revoke execute on function public.hr_rehire_employee(uuid, date, text) from authenticated;

do $hrb1$
declare
  v_state text;
  v_detail text;
begin
  select q.state, q.detail into v_state, v_detail from (
-- hrb1-r93-state:begin (identical in the three hrb1_r93 files; the same fingerprints are in migration 20270126000500)
with expected(fn, fp_before, fp_installed) as (values
  ('public.terminate_employee(uuid,date)',                '4ecba1d3ee24b271654afc0706881905', '3512dc161011c9eb6e4943094fe41b3c'),
  ('public.forfeit_recovery_leave_on_termination(uuid)',  '4fdc8394e9acdb5643d8660cce554a93', '4dd4000fae5df42da9cdb0dc98625992'),
  ('public.set_account_status(uuid,account_status,text)', '3d739fc46db35f51aea3079eeeb2ee36', '07b0b992fbb5f58cf2cf98f2c78f9945'),
  ('public.guard_employee_self_update()',                 '84810e3dba0b81152ab5222eb62c407e', 'ca0579b6cf6c7c164ae03eebc40d691b'),
  ('public.guard_profiles_self_update()',                 '44e979db9aed5d8f8c5b8af56ea51921', '0fcdf0e64b0f5a53a50cef86cf95f047'),
  ('public.pay_session_active()',                         'cfec7d4d53ad5a4e8412fa2eda951fc4', '3365525185d9d253c6d7e73cda7ccbaf'),
  ('public.session_account_active()',                     'cfec7d4d53ad5a4e8412fa2eda951fc4', '3365525185d9d253c6d7e73cda7ccbaf'),
  ('public.has_role(app_role,uuid,text)',                 '0541e4785068a77c084c798c213fb2b7', 'ea01569207a7b4c50f2dfa68fbb36d2c'),
  ('public.has_role_any_scope(app_role)',                 'a32720675bdb9b4804b9022b5e2893ee', 'eb434da4f0f0cf3533c4f28767104a15'),
  ('public.current_employee_id()',                        'cf5d6d34f92645b07ed01613ea642646', 'd08a0a6e56a2b9bba18af5095720d98b'),
  ('public.employee_private_fields(uuid)',                '4a0628780033caf6a6e79f674234ccab', 'f02e9ede7f0638f564e665c5999e23e8')
), found as (
  select e.fn, e.fp_before, e.fp_installed,
         (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(e.fn)) as fp
  from expected e
), new_objects(n) as (
  select (to_regclass('public.employment_exits') is not null)::int + (to_regclass('public.employment_exit_corrections') is not null)::int + (to_regclass('public.employment_periods') is not null)::int
       + (to_regprocedure('public.hr_schedule_exit(uuid,date,timestamptz,text)') is not null)::int + (to_regprocedure('public.hr_process_due_exits(timestamptz)') is not null)::int
       + (to_regprocedure('public._hr_process_exit(uuid,timestamptz,text)') is not null)::int + (to_regprocedure('public.hr_rehire_employee(uuid,date,text)') is not null)::int
       + (to_regprocedure('public.hr_decide_exit_correction(uuid,boolean,text)') is not null)::int + (to_regprocedure('public.session_employment_check()') is not null)::int
), st as (
  select
    (select count(*) from found where fp = fp_before) as n_before,
    (select count(*) from found where fp = fp_installed) as n_installed,
    (select n from new_objects) as n_new,
    (select coalesce(string_agg(format('%s=%s', fn, coalesce(fp, 'missing')), '; ' order by fn), '') from found where fp is null or fp not in (fp_before, fp_installed)) as unknown
)
select case
         when unknown <> '' then 'UNRECOGNISED'
         when n_before = 11 and n_new = 0 then 'BEFORE'
         when n_installed = 11 and n_new = 9 then
           case when to_regprocedure('public.employment_exits_recovery_guard()') is not null then 'SWITCHED_OFF' else 'INSTALLED' end
         else 'PARTIAL' end as state,
       format('replaced functions: %s of 11 as before, %s of 11 as installed; new objects present: %s of 9; unrecognised: [%s]', n_before, n_installed, n_new, unknown) as detail
from st
-- hrb1-r93-state:end
  ) q;
  if v_state <> 'SWITCHED_OFF'
     or has_function_privilege('authenticated', 'public.hr_request_exit_correction(uuid, date, text)', 'execute')
     or has_function_privilege('authenticated', 'public.hr_decide_exit_correction(uuid, boolean, text)', 'execute')
     or has_function_privilege('authenticated', 'public.hr_rehire_employee(uuid, date, text)', 'execute')
     or not exists (select 1 from pg_trigger g where g.tgrelid = 'public.employees'::regclass and g.tgname = 'employees_exit_guard' and g.tgenabled = 'O')
     or (select count(*) from pg_proc p where p.oid in (to_regprocedure('public._hr_access_held()'), to_regprocedure('public._hr_session_open()'), to_regprocedure('public._hr_account_held(uuid)')) and p.prosrc like '%switched_off%') <> 3 then
    raise exception 'hrb1_r93_90 did not reach the SWITCHED_OFF state (found %: %). Nothing was changed.', v_state, v_detail;
  end if;
end $hrb1$;

commit;
