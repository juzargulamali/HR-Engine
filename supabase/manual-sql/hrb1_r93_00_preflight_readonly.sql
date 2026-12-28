-- HR Batch 1, row 93 (employment end dates, access cutoff, rehire): READ-ONLY preflight. Changes nothing. No personal data is returned: counts and function facts only.
-- Run it before migration 20270126000500_hr_employment_exit_access_rehire.sql, and again before hrb1_r93_90_forward_recovery.sql.
-- Row 1 is the state. It must be one of:
--   BEFORE        the eleven functions the migration replaces are exactly the definitions it was written from, and none of its objects exist: the migration can be installed
--   INSTALLED     the migration is fully installed (before row 105, running it again changes nothing)
--   SWITCHED_OFF  installed, and hrb1_r93_90_forward_recovery.sql has switched the new actions off (switching back on: see the warning below)
-- WARNING, FROM ROW 105 ON (20270126001700 installed): NEVER run migration 20270126000500 again. It puts older definitions back over later ones; this file cannot see all of
-- them, and running later migrations again does not restore them all. With every update through 20270126002300, pause and resume with hrb1_r93_91 and hrb1_r93_92 only.
-- Anything else is a STOP: send the whole result back before running anything.
--   PARTIAL       some of the migration's objects exist and some do not
--   UNRECOGNISED  one of the eleven functions was replaced by something else in between (the migration refuses to run on this state too)
-- Rows 2 to 5 are checks (PASS or FAIL). The remaining rows are information to keep with the result.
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
)
select 1 as row_no, 'check' as kind, 'state of the database for row 93' as check_name,
       case when state in ('BEFORE', 'INSTALLED', 'SWITCHED_OFF') then 'PASS: ' || state else 'FAIL: ' || state end as result, detail from s
union all select 2, 'check', 'everything the migration depends on is installed (migrations up to 20270126000200)',
       case when to_regprocedure('public.pay_session_active()') is not null and to_regprocedure('public.account_deactivation_blockers(uuid)') is not null
                 and to_regprocedure('public.hr_business_date(text,timestamptz)') is not null and to_regprocedure('public._hr_lock_employee(uuid)') is not null
                 and to_regprocedure('public.write_audit_log()') is not null and to_regclass('public.leave_balance_confirmations') is not null
                 and to_regprocedure('public.apply_due_employment_changes(timestamptz)') is not null then 'PASS' else 'FAIL' end,
       'pay_session_active, account_deactivation_blockers, hr_business_date, _hr_lock_employee, write_audit_log, leave_balance_confirmations, apply_due_employment_changes'
union all select 3, 'check', 'R0A approval integrity (migration 20270126000200) is installed: the internal decision function exists and is not callable through the API',
       case when to_regprocedure('public.approval_decide_internal(uuid, approval_decision, text, uuid, text)') is not null
                 and not has_function_privilege('anon', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute')
                 and not has_function_privilege('authenticated', 'public.approval_decide_internal(uuid, approval_decision, text, uuid, text)', 'execute')
                 and not has_function_privilege('anon', 'public.decide_leave_approval(uuid, approval_decision, text)', 'execute') then 'PASS' else 'FAIL' end,
       'row 93 neither replaces nor calls decide_leave_approval, approval_decide_internal or recovery_route_request'
union all select 4, 'check', 'the roles the migration grants to exist',
       case when (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) = 3 then 'PASS' else 'FAIL' end, 'anon, authenticated, service_role'
union all select 5, 'check', 'no object of another kind already uses one of the new names',
       case when not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'
                               and c.relname in ('employment_exits', 'employment_exit_corrections', 'employment_periods') and c.relkind <> 'r') then 'PASS' else 'FAIL' end, 'the three new table names'
union all select 6, 'information', 'employees whose employment has ended (they will have no exit record: the new step did not exist; nothing is back-filled)',
       (select count(*)::text from public.employees where employment_status = 'terminated' and deleted_at is null), 'count only'
union all select 7, 'information', 'of those, how many still have a linked account that is active (audit PEOPLE-06: nothing ever ended their access; the migration does not change them)',
       (select count(*)::text from public.employees e join public.profiles p on p.id = e.user_id
         where e.employment_status = 'terminated' and e.deleted_at is null and p.is_active and p.account_status <> 'deactivated'),
       'count only; a System Administrator deactivates these in People & Access'
union all select 8, 'information', 'employees marked as ended with no last day recorded',
       (select count(*)::text from public.employees where employment_status = 'terminated' and termination_date is null and deleted_at is null), 'count only'
union all select 9, 'information', 'scheduled job or pay changes not in force and not cancelled (they will show as overdue once their date has arrived)',
       (select count(*)::text from public.employee_career_events where applied_at is null and dismissed_at is null), 'count only'
union all select 10, 'information', 'who may execute the three callable functions the migration replaces, as stored now',
       (select string_agg(p.proname || ': ' || coalesce(p.proacl::text, '(default: PUBLIC)'), ' | ' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname in ('terminate_employee', 'forfeit_recovery_leave_on_termination', 'set_account_status')),
       'after the migration: signed-in people only (anon and PUBLIC removed); the checks inside are unchanged'
union all select 11, 'information', 'exit records, corrections and earlier periods already present (none before the first installation)',
       -- asked through query_to_xml so that this file also runs on a database where the three tables do not exist yet
       case when to_regclass('public.employment_exits') is null or to_regclass('public.employment_exit_corrections') is null or to_regclass('public.employment_periods') is null then 'tables not installed'
            else format('exits=%s (scheduled=%s) corrections pending=%s earlier periods=%s',
                   (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_exits', false, true, '')))[1]::text,
                   (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_exits where status = ''scheduled''', false, true, '')))[1]::text,
                   (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_exit_corrections where status = ''pending''', false, true, '')))[1]::text,
                   (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.employment_periods', false, true, '')))[1]::text) end, 'count only'
order by 1;
