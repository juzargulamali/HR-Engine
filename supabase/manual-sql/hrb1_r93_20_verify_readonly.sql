-- HR Batch 1, row 93 (employment end dates, access cutoff, rehire): READ-ONLY verification. Changes nothing. No personal data is returned.
-- Run it after migration 20270126000500_hr_employment_exit_access_rehire.sql (and after hrb1_r93_90_forward_recovery.sql, if that was ever run).
-- One row per check: every 'check' row must say PASS. A FAIL is a STOP: send the whole result back.
-- Row 1 names the state: INSTALLED (everything on) or SWITCHED_OFF (the recovery file was run: the new actions are off, the protections are all still in place).
-- Rows 14 to 17 and 21 describe the things the recovery file switches off; in the SWITCHED_OFF state they PASS when they are off exactly as that file leaves them.
-- Row 8 reads each function's stored access list and compares every API role (PUBLIC, anon, authenticated, service_role) with the intended list: it does not sample.
-- Row 13 is NOT the R0A verdict. For R0A run the unchanged r0a_20_verify_readonly.sql (8 rows, each must read OK). A successful run of THIS file is not a pass: read each row.
-- Row 24 reads the rehire rule as it is installed: the rule of this update up to update 107, or the rule of update 108 once it is complete. A half-installed
-- mix (for example this migration run again after update 108) is a FAIL.
-- Row 1 says PASS only when the migration is installed and in force. After hrb1_r93_90_forward_recovery.sql it says SWITCHED OFF (the other rows still
-- describe what is present).
-- WARNING, FROM ROW 105 ON (20270126001700 installed): NEVER run migration 20270126000500 again. It puts older definitions back over later ones; later updates do not
-- restore them all. Row 1 says FAIL when the exit preview shows it, but a PASS here does not by itself show that a database was fully restored: stop, keep everything, escalate.
-- With every update through 20270126002300 the pause is hrb1_r93_91_batch4_pause.sql (row 1 then says PAUSED) and the way back is hrb1_r93_92_batch4_resume.sql.
-- Before row 105 only: hrb1_r93_90 switches off and running migration 20270126000500 again switches back on.
with s as (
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
), m as (
  -- The mode behind the state. PAUSED: the Batch 4 pause (hrb1_r93_91), where the access holds stay in force. A switch-off that removed them on a newer schema, or a newer
  -- schema whose exit preview has gone back to the older rule (row 93 run again), is a FAIL.
  select case
           when state in ('INSTALLED', 'SWITCHED_OFF') and to_regclass('public.exit_leave_records') is not null
                and coalesce((select p.prosrc not like '%employment_ended_on%' from pg_proc p where p.oid = to_regprocedure('public.hr_exit_impact(uuid,date)')), true) then 'REPLAYED'
           when state = 'SWITCHED_OFF' and (to_regclass('public.exit_leave_records') is not null or to_regclass('public.internship_terms') is not null) then
             case when to_regclass('public.payroll_statement_releases') is not null
                       and (select count(*) from pg_proc p where p.oid in (to_regprocedure('public._hr_access_held()'), to_regprocedure('public._hr_session_open()'), to_regprocedure('public._hr_account_held(uuid)'))
                              and p.prosrc not like '%switched_off%') = 3
                  then 'PAUSED' else 'UNSUPPORTED_OFF' end
           else state end as mode
    from s
), api(fn) as (values
  ('public.hr_exit_impact(uuid,date)'), ('public.hr_schedule_exit(uuid,date,timestamptz,text)'), ('public.hr_cancel_exit(uuid,text)'), ('public.hr_apply_exit_now(uuid)'),
  ('public.session_employment_check()'), ('public.hr_exit_correction_impact(uuid,date)'), ('public.hr_request_exit_correction(uuid,date,text)'),
  ('public.hr_withdraw_exit_correction(uuid)'), ('public.hr_decide_exit_correction(uuid,boolean,text)'), ('public.hr_rehire_employee(uuid,date,text)'),
  ('public.hr_reconcile_period_balance(uuid,text)'), ('public.account_rehire_review_state(uuid)'), ('public.record_rehire_access_review(uuid,text)')
), switched(fn) as (values
  -- the three the recovery file takes away from signed-in people
  ('public.hr_request_exit_correction(uuid,date,text)'), ('public.hr_decide_exit_correction(uuid,boolean,text)'), ('public.hr_rehire_employee(uuid,date,text)')
), internal(fn) as (values
  ('public._hr_exit_assert(uuid,boolean)'), ('public._hr_exit_reason(text)'), ('public._hr_forfeit_recovery(uuid,uuid,date)'), ('public._hr_exit_json(public.employment_exits)'),
  ('public._hr_process_exit(uuid,timestamptz,text)'), ('public._hr_exit_correction_reviewers(uuid,uuid,uuid)'), ('public.employees_exit_guard()'), ('public.leave_requests_period_isolation()')
), acl(fn, want_on) as (values
  -- the same table as section 9 of migration 20270126000500
  ('public._hr_exit_assert(uuid,boolean)', 'none'), ('public._hr_exit_reason(text)', 'none'), ('public._hr_forfeit_recovery(uuid,uuid,date)', 'none'),
  ('public._hr_exit_json(public.employment_exits)', 'none'), ('public._hr_process_exit(uuid,timestamptz,text)', 'none'), ('public._hr_exit_correction_reviewers(uuid,uuid,uuid)', 'none'),
  ('public.employees_exit_guard()', 'none'), ('public.leave_requests_period_isolation()', 'none'),
  ('public._hr_access_held()', 'none'), ('public._hr_account_held(uuid)', 'none'), ('public._hr_current_exit_id(uuid)', 'none'), ('public._hr_poland_reconciliation_id(uuid)', 'none'), ('public._hr_poland_reconciliation_state(uuid)', 'none'), ('public._hr_session_open()', 'none'), ('public._hr_last_admin_continuity()', 'none'), ('public._hr_annual_isolated_days(uuid)', 'none'), ('public._hr_annual_closing_entry_ids(uuid)', 'none'),
  ('public.hr_exit_impact(uuid,date)', 'authenticated'), ('public.hr_schedule_exit(uuid,date,timestamptz,text)', 'authenticated'), ('public.hr_cancel_exit(uuid,text)', 'authenticated'),
  ('public.hr_apply_exit_now(uuid)', 'authenticated'), ('public.session_employment_check()', 'authenticated'), ('public.hr_exit_correction_impact(uuid,date)', 'authenticated'),
  ('public.hr_request_exit_correction(uuid,date,text)', 'authenticated'), ('public.hr_withdraw_exit_correction(uuid)', 'authenticated'),
  ('public.hr_decide_exit_correction(uuid,boolean,text)', 'authenticated'), ('public.hr_rehire_employee(uuid,date,text)', 'authenticated'),
  ('public.hr_reconcile_period_balance(uuid,text)', 'authenticated'), ('public.account_rehire_review_state(uuid)', 'authenticated'),
  ('public.record_rehire_access_review(uuid,text)', 'authenticated'),
  ('public.terminate_employee(uuid,date)', 'authenticated'), ('public.forfeit_recovery_leave_on_termination(uuid)', 'authenticated'),
  ('public.set_account_status(uuid,account_status,text)', 'authenticated'),
  ('public.hr_process_due_exits(timestamptz)', 'service_role')
), acl_found as (
  -- who REALLY holds EXECUTE, from the stored list itself (a null list means the default: the owner and PUBLIC). The owner is not an API role and is left out.
  select a.fn,
         case when (select state from s) = 'SWITCHED_OFF' and a.fn in (select fn from switched) then 'none' else a.want_on end as want,
         (select coalesce(nullif(string_agg(g.who, ',' order by g.who), ''), 'none')
            from (select distinct case when x.grantee = 0 then 'PUBLIC' else r.rolname end as who
                    from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x left join pg_roles r on r.oid = x.grantee
                   where p.oid = to_regprocedure(a.fn) and x.privilege_type = 'EXECUTE' and (x.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))) g
           where to_regprocedure(a.fn) is not null) as found
  from acl a
), t(name) as (values ('employment_exits'), ('employment_exit_corrections'), ('employment_periods'))
select 1 as row_no, 'check' as kind, 'state of the database for row 93' as check_name,
       case (select mode from m)
         when 'INSTALLED' then 'PASS'
         when 'SWITCHED_OFF' then 'SWITCHED OFF (forward recovery is in force; this is not an installed reading)'
         when 'PAUSED' then 'PAUSED (Batch 4 exit processing is paused, the access holds are in force; this is not an installed reading)'
         when 'REPLAYED' then 'FAIL: the exit preview of update 105 is gone (migration 20270126000500 was run again over it). Stop and escalate'
         when 'UNSUPPORTED_OFF' then 'FAIL: switched off in a way that is not supported on this schema. Stop and escalate'
         else 'FAIL' end as result, state || ': ' || detail as detail from s
union all select 2, 'check', 'the three new tables exist with row-level security on',
       case when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace join t on t.name = c.relname where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity) = 3 then 'PASS' else 'FAIL' end,
       'employment_exits, employment_exit_corrections, employment_periods'
union all select 3, 'check', 'each new table has exactly one policy, for reading only (every write goes through the functions)',
       case when (select count(*) from pg_policies p join t on t.name = p.tablename where p.schemaname = 'public') = 3
             and (select count(*) from pg_policies p join t on t.name = p.tablename where p.schemaname = 'public' and p.cmd = 'SELECT') = 3 then 'PASS' else 'FAIL' end,
       (select coalesce(string_agg(p.tablename || '.' || p.policyname || ' (' || p.cmd || ')', '; ' order by p.tablename, p.policyname), 'none') from pg_policies p join t on t.name = p.tablename where p.schemaname = 'public')
union all select 4, 'check', 'signed-in people can read the new tables and cannot write them; anon can do neither',
       case when (select bool_and(has_table_privilege('authenticated', to_regclass('public.' || name), 'select')
                              and not has_table_privilege('authenticated', to_regclass('public.' || name), 'insert') and not has_table_privilege('authenticated', to_regclass('public.' || name), 'update')
                              and not has_table_privilege('authenticated', to_regclass('public.' || name), 'delete') and not has_table_privilege('anon', to_regclass('public.' || name), 'select')
                              and not has_table_privilege('anon', to_regclass('public.' || name), 'insert')) from t) then 'PASS' else 'FAIL' end, 'table privileges'
union all select 5, 'check', 'at most one open exit per employee and one pending correction per employee (unique indexes)',
       case when to_regclass('public.employment_exits_one_open') is not null and to_regclass('public.employment_exit_corrections_one_pending') is not null
             and (select bool_and(i.indisunique) from pg_index i where i.indexrelid in (to_regclass('public.employment_exits_one_open'), to_regclass('public.employment_exit_corrections_one_pending'))) then 'PASS' else 'FAIL' end,
       'employment_exits_one_open, employment_exit_corrections_one_pending'
union all select 6, 'check', 'the two guards and the three audit triggers are present and enabled',
       case when (select count(*) from pg_trigger g where not g.tgisinternal and g.tgenabled = 'O' and (
                    (g.tgrelid = 'public.employees'::regclass and g.tgname = 'employees_exit_guard')
                 or (g.tgrelid = 'public.leave_requests'::regclass and g.tgname = 'leave_requests_period_isolation')
                 or (g.tgrelid = to_regclass('public.employment_exits') and g.tgname = 'audit_employment_exits')
                 or (g.tgrelid = to_regclass('public.employment_exit_corrections') and g.tgname = 'audit_employment_exit_corrections')
                 or (g.tgrelid = to_regclass('public.employment_periods') and g.tgname = 'audit_employment_periods'))) = 5 then 'PASS' else 'FAIL' end,
       'employees_exit_guard, leave_requests_period_isolation, audit_employment_exits, audit_employment_exit_corrections, audit_employment_periods'
union all select 7, 'check', 'the eleven replaced functions are exactly the successors of this migration (PEOPLE-01 protection, one forfeiture per period, reactivation gate, the two guards, the five session helpers, the private-fields reader)',
       case when state in ('INSTALLED', 'SWITCHED_OFF') then 'PASS' else 'FAIL' end, detail from s
union all select 8, 'check', 'ACCESS LISTS IN FULL: every function this migration creates is executable by exactly its intended API role and no other (PUBLIC, anon, authenticated and service_role are each checked, so a broad default on new functions cannot hide)',
       case when (select count(*) from acl_found) = 34 and not exists (select 1 from acl_found where found is distinct from want) then 'PASS' else 'FAIL' end,
       coalesce((select string_agg(format('%s: found [%s], intended [%s]', fn, coalesce(found, 'no such function'), want), '; ' order by fn) from acl_found where found is distinct from want),
                '34 functions: 17 internal with no API role, 16 for signed-in people only, 1 (hr_process_due_exits) for the service role only')
union all select 9, 'check', 'every new function a person can call is SECURITY DEFINER with search_path = public and exists once',
       case when (select count(*) = 13 and bool_and(p.prosecdef and coalesce(p.proconfig::text, '') = '{search_path=public}')
                    from api join pg_proc p on p.oid = to_regprocedure(api.fn)) then 'PASS' else 'FAIL' end, '13 functions (their access lists are row 8)'
union all select 10, 'check', 'the replaced session helpers kept their own access lists: pay_session_active stays executable by anon and signed-in people (a policy that anon evaluates must not error); the private-fields reader stays signed-in only',
       case when has_function_privilege('anon', 'public.pay_session_active()', 'execute') and has_function_privilege('authenticated', 'public.pay_session_active()', 'execute')
             and has_function_privilege('authenticated', 'public.session_account_active()', 'execute')
             and has_function_privilege('authenticated', 'public.has_role(app_role,uuid,text)', 'execute') and has_function_privilege('authenticated', 'public.has_role_any_scope(app_role)', 'execute')
             and has_function_privilege('authenticated', 'public.current_employee_id()', 'execute')
             and has_function_privilege('authenticated', 'public.employee_private_fields(uuid)', 'execute') and not has_function_privilege('anon', 'public.employee_private_fields(uuid)', 'execute')
            then 'PASS' else 'FAIL' end,
       'row 93 replaces these bodies and does not grant or revoke anything on them'
union all select 11, 'check', 'the scheduled exit run is executable by the service role only (the existing /api/cron/employment-changes route): the one documented service-role exception',
       case when has_function_privilege('service_role', to_regprocedure('public.hr_process_due_exits(timestamptz)'), 'execute') and not has_function_privilege('authenticated', to_regprocedure('public.hr_process_due_exits(timestamptz)'), 'execute')
             and not has_function_privilege('anon', to_regprocedure('public.hr_process_due_exits(timestamptz)'), 'execute') then 'PASS' else 'FAIL' end, 'hr_process_due_exits(timestamptz)'
union all select 12, 'check', 'no database schedule was added for exits (the existing web cron route is the only caller)',
       case when to_regclass('cron.job') is null then 'PASS'
            when (xpath('/row/c/text()', query_to_xml('select count(*) as c from cron.job where command ilike ''%hr_process_due_exits%'' or command ilike ''%session_employment_check%''', false, true, '')))[1]::text = '0' then 'PASS'
            else 'FAIL' end, case when to_regclass('cron.job') is null then 'pg_cron is not installed here' else 'cron.job has no entry naming the exit functions' end
union all select 13, 'check', 'row 93 did not replace the three R0A functions (their bodies are the R0A ones). THIS ROW IS NOT THE R0A VERDICT: it says nothing about who may execute them. Run the unchanged supabase/manual-sql/r0a_20_verify_readonly.sql for that; all 8 of its rows must read OK',
       case when (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.decide_leave_approval(uuid, approval_decision, text)')) = 'd69ceade1ca534a260b1789fe9f783ec'
             and (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)')) in ('10872371eabca68eba147cac51906edb', 'b87ac1f8cd51d5ed0601fad055a17482' /* row 113 */, 'a1a242a9737ec699af3616ea4321a949' /* row 130 */)
             and (select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure('public.recovery_route_request(uuid)')) in ('249af42dce0d9199553ebd7f8d9fa5cb', '524b7f8c3f5ffbaca000287965a08cff' /* row 128 */)
            then 'PASS' else 'FAIL' end, 'bodies only: decide_leave_approval, approval_decide_internal, recovery_route_request. Access lists of R0A objects: see r0a_20_verify_readonly.sql (deferred on purpose)'
union all select 14, 'check', 'signed-in people can call the ten actions that are never switched off',
       case when (select bool_and(has_function_privilege('authenticated', to_regprocedure(api.fn), 'execute')) from api where api.fn not in (select fn from switched)) then 'PASS' else 'FAIL' end,
       'impact previews, schedule, cancel, apply now, own-session check, withdraw, reconcile, access review'
union all select 15, 'check', 'correction request, correction decision and rehire: ON when installed, OFF for signed-in people when switched off',
       case when (select state from s) = 'INSTALLED' and (select bool_and(has_function_privilege('authenticated', to_regprocedure(fn), 'execute')) from switched) then 'PASS'
            when (select state from s) = 'SWITCHED_OFF' and (select bool_and(not has_function_privilege('authenticated', to_regprocedure(fn), 'execute')) from switched) then 'PASS'
            else 'FAIL' end, (select state from s)
union all select 16, 'check', 'the scheduled exit run and the own-session check: processing when installed, doing nothing when switched off',
       case when (select state from s) = 'INSTALLED' and (select bool_and(p.prosrc like '%_hr_process_exit(%') and count(*) = 2 from pg_proc p where p.oid in (to_regprocedure('public.hr_process_due_exits(timestamptz)'), to_regprocedure('public.session_employment_check()'))) then 'PASS'
            when (select state from s) = 'SWITCHED_OFF' and (select bool_and(p.prosrc not like '%_hr_process_exit(%' and p.prosrc like '%switched_off%') and count(*) = 2 from pg_proc p where p.oid in (to_regprocedure('public.hr_process_due_exits(timestamptz)'), to_regprocedure('public.session_employment_check()'))) then 'PASS'
            else 'FAIL' end, (select state from s)
union all select 17, 'check', 'the recovery insert guard: absent when installed; present and enabled when switched off',
       case when (select state from s) = 'INSTALLED' and not exists (select 1 from pg_trigger g where g.tgrelid = to_regclass('public.employment_exits') and g.tgname = 'employment_exits_recovery_guard') then 'PASS'
            when (select state from s) = 'SWITCHED_OFF' and exists (select 1 from pg_trigger g where g.tgrelid = to_regclass('public.employment_exits') and g.tgname = 'employment_exits_recovery_guard' and g.tgenabled = 'O') then 'PASS'
            else 'FAIL' end, (select state from s)
union all select 18, 'check', 'records are coherent: no exit is in force for someone still shown as employed (unless a rehire closed it), and nobody has two open exits',
       case when to_regclass('public.employment_exits') is null then 'FAIL'
            when (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_exits x join public.employees e on e.id = x.employee_id where x.status = ''effective'' and x.closed_by_rehire_at is null and e.employment_status <> ''terminated''', false, true, '')))[1]::text = '0' then 'PASS'
            else 'FAIL' end, 'count of incoherent rows must be 0'
union all select 19, 'information', 'exits waiting: scheduled / due and not applied by the employee''s own calendar / access cutoff passed and not applied / access blocked',
       case when to_regclass('public.employment_exits') is null then 'tables not installed'
            else (xpath('/row/c/text()', query_to_xml('select format(''%s / %s / %s / %s'', count(*) filter (where x.status = ''scheduled''), count(*) filter (where x.status = ''scheduled'' and public.hr_business_date(e.country_code, now()) > x.last_day), count(*) filter (where x.access_applied_at is null and x.access_cutoff_at <= now()), count(*) filter (where x.access_applied_at is null and x.access_blocker is not null)) as c from public.employment_exits x join public.employees e on e.id = x.employee_id where x.status in (''scheduled'', ''effective'') and x.closed_by_rehire_at is null', false, true, '')))[1]::text end,
       'counts only; due items are listed for HR under Alerts and on the profile'
union all select 20, 'information', 'corrections pending / rehired people whose access review is not recorded / earlier periods with Annual Leave marked payment not tracked',
       case when to_regclass('public.employment_periods') is null then 'tables not installed'
            else format('%s / %s / %s',
                   (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_exit_corrections where status = ''pending''', false, true, '')))[1]::text,
                   (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_periods where access_review_required and access_reviewed_at is null', false, true, '')))[1]::text,
                   (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_periods where annual_balance_status = ''payment_not_tracked''', false, true, '')))[1]::text) end, 'counts only'
union all select 21, 'check', 'an open session ends at the cutoff in the database: the two internal switches read the exit record and the account row when installed, and are switched off exactly as the recovery file leaves them',
       case when ((select state from s) = 'INSTALLED' or (select mode from m) = 'PAUSED')
                 and (select p.prosrc like '%employment_exits%' and p.prosrc like '%access_cutoff_at <= now()%' from pg_proc p where p.oid = to_regprocedure('public._hr_access_held()'))
                 and (select p.prosrc like '%profiles%' and p.prosrc like '%_hr_access_held()%' from pg_proc p where p.oid = to_regprocedure('public._hr_session_open()')) then 'PASS'
            when (select state from s) = 'SWITCHED_OFF' and (select mode from m) <> 'PAUSED'
                 and (select count(*) from pg_proc p where p.oid in (to_regprocedure('public._hr_access_held()'), to_regprocedure('public._hr_session_open()')) and p.prosrc like '%switched_off%') = 2 then 'PASS'
            else 'FAIL' end, (select state from s)
union all select 22, 'check', 'the five session helpers and the private-fields reader each ask the switch (so no policy needed changing), and the last-administrator exception covers the sys_admin role and the active-session answer only',
       case when (select count(*) from pg_proc p where p.oid in (to_regprocedure('public.pay_session_active()'), to_regprocedure('public.session_account_active()'), to_regprocedure('public.employee_private_fields(uuid)'),
                                                                 to_regprocedure('public.has_role(app_role,uuid,text)'), to_regprocedure('public.has_role_any_scope(app_role)'))
                     and p.prosrc like '%not public._hr_access_held()%') = 5
             and (select p.prosrc like '%public._hr_session_open()%' from pg_proc p where p.oid = to_regprocedure('public.current_employee_id()'))
             and (select p.prosrc like '%p_role = ''sys_admin'' and public._hr_last_admin_continuity()%' from pg_proc p where p.oid = to_regprocedure('public.has_role(app_role,uuid,text)'))
             and (select count(*) from pg_proc p where p.oid in (to_regprocedure('public.has_role_any_scope(app_role)'), to_regprocedure('public.current_employee_id()'), to_regprocedure('public.employee_private_fields(uuid)'))
                     and p.prosrc like '%_hr_last_admin_continuity%') = 0 then 'PASS' else 'FAIL' end,
       'pay_session_active, session_account_active, has_role, has_role_any_scope, current_employee_id, employee_private_fields'
union all select 24, 'check', 'rehire (round 2): access is held until the new period has started and its access review is recorded; the earlier period''s Annual days are kept out of the available figure while isolated; through update 107 days carried into the new period need a different HR Admin from the one who confirmed the balance, and from update 108 the earlier balance is separated first and nothing is carried',
       case when (select state from s) = 'NOT_INSTALLED' then 'FAIL'
            when (select count(*) from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'employment_periods' and c.column_name in ('annual_reconciliation_entry_ids', 'annual_carried_days')) = 2
                 -- One of two complete implementations, told apart by what the database holds, never by a version number. Anything in between is a FAIL.
                 and (select case
                        -- through update 107: days carried into the new period need a second HR Admin, and nothing of update 108 is present
                        when not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'employment_periods' and c.column_name = 'balance_separated_at')
                             and not exists (select 1 from pg_proc x where x.pronamespace = 'public'::regnamespace and x.proname = 'lc_separate_old_balance')
                        then p.prosrc like '%A different HR Admin from the one who confirmed the balance must record this reconciliation%'
                        -- from update 108: the earlier balance must be separated first and nothing is carried; the reason and who recorded it are kept
                        else (select count(*) from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'employment_periods' and c.column_name in ('balance_separated_at', 'separated_annual_days', 'separated_recovery_days')) = 3
                             and (select count(*) from pg_proc x where x.pronamespace = 'public'::regnamespace and x.proname = 'lc_separate_old_balance') = 1
                             and p.prosrc not like '%A different HR Admin from the one who confirmed%'
                             and p.prosrc like '%if p.balance_separated_at is not null then%'
                             and p.prosrc like '%annual_carried_days = 0 where id = p.id%'
                             and p.prosrc like '%Separate the earlier balance first: nothing is carried into the new period.%'
                             and p.prosrc !~ 'annual_carried_days\s*=\s*[^0\s]'
                             and p.prosrc like '%_hr_exit_reason(p_note)%'
                             and p.prosrc like '%annual_reconciliation_note = v_note%'
                             and p.prosrc like '%annual_reconciled_by = auth.uid()%'
                      end from pg_proc p where p.oid = to_regprocedure('public.hr_reconcile_period_balance(uuid,text)'))
                 and (select p.prosrc like '%payment_not_tracked%' from pg_proc p where p.oid = to_regprocedure('public._hr_annual_isolated_days(uuid)'))
                 and (((select state from s) = 'SWITCHED_OFF' and (select mode from m) <> 'PAUSED')
                      or (select p.prosrc like '%access_review_required and p.access_reviewed_at is null%' and p.prosrc like '%p.rehire_start_date >%' from pg_proc p where p.oid = to_regprocedure('public._hr_access_held()')))
            then 'PASS' else 'FAIL' end,
       'employment_periods.annual_reconciliation_entry_ids / annual_carried_days, hr_reconcile_period_balance, _hr_annual_isolated_days, _hr_access_held'
union all select 23, 'information', 'open exits whose access cutoff has passed: closed in the database from that instant; of those, account not yet deactivated / held by a continuity blocker',
       case when to_regclass('public.employment_exits') is null then 'tables not installed'
            else (xpath('/row/c/text()', query_to_xml('select format(''%s / %s / %s'', count(*), count(*) filter (where x.access_applied_at is null), count(*) filter (where x.access_applied_at is null and x.access_blocker is not null)) as c from public.employment_exits x where x.status in (''scheduled'', ''effective'') and x.closed_by_rehire_at is null and x.access_cutoff_at <= now()', false, true, '')))[1]::text end,
       'counts only; a blocker is resolved by a System Administrator in People & Access (appoint another holder), then HR presses Apply now'
union all select 25, 'check', 'the other modules close at the cutoff too: each of the 38 access helpers of Sales, Inventory, Budget, Projects / Operations, Chat and JARVIS asks about the account it reads; the question reads the exit record when installed and is switched off exactly as the recovery file leaves it',
       case when (select state from s) = 'NOT_INSTALLED' then 'FAIL'
            when (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
                    'crm_has_access', 'crm_has_any_access', 'crm_has_capability', 'crm_is_any_founder', 'crm_user_has_company_access', 'crm_accessible_company_ids',
                    'inv_has_access', 'inv_has_any_access', 'inv_has_capability', 'inv_is_any_founder', 'inv_is_founder', 'inv_accessible_company_ids', 'inv_can_browse',
                    'pbx_has_capability', 'pbx_has_any_access', 'pbx_accessible_company_ids', 'pbx_finance_company_ids', 'pbx_user_is_finance', 'pbx_route_approvers', 'pbx_project_person_ok',
                    'proj_has_access', 'proj_has_any_access', 'proj_has_capability', 'proj_holds_assign_pm', 'proj_is_any_founder', 'proj_is_founder', 'proj_is_ops_manager',
                    'proj_accessible_company_ids', 'proj_output_reviewer_pool', 'proj_is_team_head', 'proj_user_eligible', 'proj_user_is_participant', 'proj_site_technician_eligible',
                    'ops_company_ids', 'chat_has_any_grant', 'chat_has_company_grant', 'chat_is_ops', 'jarvis_my_access'])
                    and p.prosrc ~ '\.is_active and not public\._hr_account_held\((p|pr)\.id\)' and p.prosrc !~ '\.is_active(?! and not public\._hr_account_held)') = 38
                 and ((((select state from s) = 'INSTALLED' or (select mode from m) = 'PAUSED') and (select p.prosrc like '%employment_exits%' and p.prosrc like '%access_cutoff_at <= now()%' from pg_proc p where p.oid = to_regprocedure('public._hr_account_held(uuid)')))
                   or ((select state from s) = 'SWITCHED_OFF' and (select mode from m) <> 'PAUSED' and (select p.prosrc like '%switched_off%' from pg_proc p where p.oid = to_regprocedure('public._hr_account_held(uuid)'))))
            then 'PASS' else 'FAIL' end,
       'NOT covered, by design: people directories, notification fan-out and approver resolution that read the account row for another purpose (listed in the handoff)'
union all
-- (remaining corrections, Q05/Q22/Q23) Poland: the termination leave reconciliation belongs to one exit. Read from the catalogue only; no row of the table is read.
select 26, 'check', 'Poland: one termination leave reconciliation per exit, never reused after a rehire (kept under forward recovery)',
       case when (select state from s) = 'NOT_INSTALLED' then 'FAIL'
            when exists (select 1 from pg_constraint c where c.conrelid = to_regclass('public.poland_termination_leave_reconciliations') and c.contype = 'p' and pg_get_constraintdef(c.oid) = 'PRIMARY KEY (id)')
                 and exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.poland_termination_leave_reconciliations') and a.attname = 'exit_id' and not a.attisdropped)
                 and (select count(*) from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid = to_regclass('public.poland_termination_leave_reconciliations') and i.indisunique and i.indpred is not null
                        and ic.relname in ('poland_termination_leave_reconciliations_one_per_exit', 'poland_termination_leave_reconciliations_one_unattributed')) = 2
                 and (select count(*) from pg_proc p where p.oid in (to_regprocedure('public.post_poland_termination_leave_adjustment(uuid,numeric,text)'), to_regprocedure('public.acknowledge_poland_termination_leave_excess(uuid)'),
                        to_regprocedure('public.confirm_poland_termination_leave_manually_reconciled(uuid,text)')) and p.prosecdef and p.prosrc like '%_hr_poland_reconciliation_id(p_employee_id)%') = 3
                 and (select p.prosrc like '%poland_rehire_needs_review%' from pg_proc p where p.oid = to_regprocedure('public.post_poland_termination_leave_adjustment(uuid,numeric,text)'))
                 and (select p.prosrc like '%poland_earlier_period_unreconciled%' from pg_proc p where p.oid = to_regprocedure('public.confirm_poland_termination_leave_manually_reconciled(uuid,text)'))
                 and (select p.prosrc like '%_hr_poland_reconciliation_id(emp.id)%' from pg_proc p where p.oid = to_regprocedure('public.hr_exit_correction_impact(uuid,date)'))
            then 'PASS' else 'FAIL' end,
       'the automatic true-up is refused for a rehired person (no per-period method is validated); a corrected last day leaves the record as made and the statement blocked for HR review'
order by 1;
