-- READ-ONLY. Run in the SQL Editor of "Enginious HR Engine_V2" after EACH stage of the employee private-field change. Run the WHOLE file; send the WHOLE result if anything says BROKEN or FAIL.
-- Stages, in install order (the only supported order): A 20270119000100, B 20270119000200, B2 20270119000250, B3 20270119000260 (all in supabase/migrations), then, deliberately NOT in that folder
-- and applied on purpose from privbd_30_stage_c_apply.sql after the gate: C 20270119000300.
--
-- WHAT THIS FILE VERIFIES: the DATABASE CONFIGURATION on the project you run it on: function signatures, SECURITY DEFINER and search_path, function privileges (signed-in only, never anonymous),
-- protected internal helpers, the active-account clause of the audit and HR employee policies, that the guard triggers exist AND are ENABLED, the column privileges of all three private columns for
-- signed-in AND anonymous users, and that authorised metadata (every other column read, and writing the three columns) is preserved. It does NOT prove who may do what at run time (the repository
-- database tests do), it does NOT prove which web build is deployed, and it CANNOT prove hosted acceptance: a configuration result is not an owner's acceptance of the hosted system.
--
-- employees.employment_start_date (added by row 109, on a database that has it) is deliberately NOT in the Stage C column list: signed-in and anonymous users must not read it, and HR gets the
-- entitlement start from public.ic_entitlement_exceptions() (row 110). It is checked by name below; any other column outside the list still fails.
--
-- FIRST ROW "VERDICT" (grp 0), from ALL checks:
--   COMPLETE .......... every stage A, B, B2, B3 and C is installed and every one of its checks is OK. Only then is the data private against direct reads.
--   INTERMEDIATE ...... a VALID prefix of the order (for example A, or A+B+B2+B3) with every installed stage fully OK. Valid, expected before C, and NOT private yet.
--   BROKEN ............ a stage is only partly installed, a check failed, a trigger is disabled, or a later stage is present without an earlier one. Stop; do not continue the release.
--   OLD SCHEMA ........ none of the stages is installed.
-- A missing prerequisite, a failed check or a partial installation can never produce COMPLETE. Per-check rows follow (grp 1 and up): OK, FAIL, or NOT INSTALLED (the stage is not there).
with
fnchk(stage, fname, sig, public_api, nargs) as (values
  ('A',  'employee_private_fields',      'public.employee_private_fields(uuid)',                  true,  1),
  ('A',  'birthdays_today',              'public.birthdays_today()',                              true,  0),
  ('A',  'birthdays_upcoming',           'public.birthdays_upcoming()',                           true,  0),
  ('A',  '_birthdays_today_for',         'public._birthdays_today_for(uuid, timestamptz)',        false, 2),
  ('A',  '_birthdays_upcoming_for',      'public._birthdays_upcoming_for(uuid, timestamptz)',     false, 2),
  ('A',  '_birthday_viewer_ok',          'public._birthday_viewer_ok(uuid)',                      false, 1),
  ('A',  '_birthday_falls_on',           'public._birthday_falls_on(date, date)',                 false, 2),
  ('B',  'session_account_active',       'public.session_account_active()',                       true,  0),
  ('B',  'employees_private_fields_active_guard', 'public.employees_private_fields_active_guard()', false, 0),
  ('B2', 'employee_set_date_of_birth',   'public.employee_set_date_of_birth(uuid, date, date)',   true,  3),
  ('B2', 'employees_dob_hr_only_guard',  'public.employees_dob_hr_only_guard()',                  false, 0)
),
fn as (
  select f.*, to_regprocedure(f.sig) as oid from fnchk f
),
fnrow as (
  select f.stage, 'function ' || f.fname as item,
         case when f.oid is null then null
              when f.public_api then (has_function_privilege('authenticated', f.oid, 'execute') and not has_function_privilege('anon', f.oid, 'execute') and not has_function_privilege('public', f.oid, 'execute')
                                      and (select pronargs from pg_proc where oid = f.oid) = f.nargs and (select prosecdef from pg_proc where oid = f.oid)
                                      and coalesce((select proconfig::text from pg_proc where oid = f.oid), '') like '%search_path=%pg_temp%')
              else (not has_function_privilege('authenticated', f.oid, 'execute') and not has_function_privilege('anon', f.oid, 'execute') and not has_function_privilege('public', f.oid, 'execute')
                    and coalesce((select proconfig::text from pg_proc where oid = f.oid), '') like '%search_path=%')
         end as ok,
         f.oid is not null as present
  from fn f
),
pol as (
  select p.policyname, coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '') as txt from pg_policies p
  where p.schemaname = 'public' and p.tablename in ('audit_log', 'employees')
),
trg as (
  select t.tgname, t.tgenabled from pg_trigger t where t.tgrelid = 'public.employees'::regclass and not t.tgisinternal
),
polrow as (
  select 'B' as stage, 'audit_log_select_hr requires an active account for employee audit rows' as item,
         (select txt like '%session_account_active%' from pol where policyname = 'audit_log_select_hr' limit 1) as ok,
         exists (select 1 from pol where policyname = 'audit_log_select_hr' and txt like '%session_account_active%') as present
  union all
  select 'B', 'employees_private_fields_active_guard trigger present and ENABLED',
         exists (select 1 from trg where tgname = 'employees_private_fields_active_guard' and tgenabled = 'O'),
         exists (select 1 from trg where tgname = 'employees_private_fields_active_guard')
  union all
  select 'B2', 'employees_dob_hr_only_guard trigger present and ENABLED',
         exists (select 1 from trg where tgname = 'employees_dob_hr_only_guard' and tgenabled = 'O'),
         exists (select 1 from trg where tgname = 'employees_dob_hr_only_guard')
  union all
  select 'B3', 'audit_log_select_hr requires an active account for EVERY listed category',
         exists (select 1 from pol where policyname = 'audit_log_select_hr' and txt like '%session_account_active%' and txt not like '%<> ''employees''%'),
         exists (select 1 from pol where policyname = 'audit_log_select_hr' and txt like '%session_account_active%' and txt not like '%<> ''employees''%')
  union all
  select 'B3', 'employees_update_hr requires an active account',
         exists (select 1 from pol where policyname = 'employees_update_hr' and txt like '%session_account_active%'),
         exists (select 1 from pol where policyname = 'employees_update_hr' and txt like '%session_account_active%')
  union all
  select 'B3', 'employees_insert_hr requires an active account',
         exists (select 1 from pol where policyname = 'employees_insert_hr' and txt like '%session_account_active%'),
         exists (select 1 from pol where policyname = 'employees_insert_hr' and txt like '%session_account_active%')
),
cols as (
  select column_name as col from information_schema.columns where table_schema = 'public' and table_name = 'employees'
),
priv as (select col from cols where col in ('personal_email', 'phone', 'date_of_birth')),
other as (select col from cols where col not in ('personal_email', 'phone', 'date_of_birth', 'employment_start_date')),
start_col as (select col from cols where col = 'employment_start_date'),
crow as (
  select 'C' as stage, 'private column not readable by signed-in or anonymous: ' || p.col as item,
         (not has_column_privilege('authenticated', 'public.employees', p.col, 'select') and not has_column_privilege('anon', 'public.employees', p.col, 'select')) as ok,
         not has_column_privilege('authenticated', 'public.employees', p.col, 'select') as present
  from priv p
  union all
  select 'C', 'employment start date (row 109) not readable by signed-in or anonymous',
         (not has_column_privilege('authenticated', 'public.employees', s.col, 'select') and not has_column_privilege('anon', 'public.employees', s.col, 'select')),
         not has_table_privilege('authenticated', 'public.employees', 'select')
  from start_col s
  union all
  select 'C', 'entitlement start reader (row 110) is SECURITY DEFINER, signed-in only, never anonymous',
         (p.prosecdef and coalesce(p.proconfig::text, '') like '%search_path=%pg_temp%' and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')),
         not has_table_privilege('authenticated', 'public.employees', 'select')
  from pg_proc p where p.oid = to_regprocedure('public.ic_entitlement_exceptions()')
  union all
  select 'C', 'no table-wide SELECT left for signed-in or anonymous',
         (not has_table_privilege('authenticated', 'public.employees', 'select') and not has_table_privilege('anon', 'public.employees', 'select')),
         not has_table_privilege('authenticated', 'public.employees', 'select')
  union all
  select 'C', 'every other employee column stays readable by signed-in users (authorised metadata preserved)',
         (select count(*) filter (where not has_column_privilege('authenticated', 'public.employees', o.col, 'select')) = 0 from other o),
         not has_table_privilege('authenticated', 'public.employees', 'select')
  union all
  select 'C', 'anonymous has no column of employees',
         (select count(*) filter (where has_column_privilege('anon', 'public.employees', c.col, 'select')) = 0 from cols c),
         not has_table_privilege('authenticated', 'public.employees', 'select')
),
always as (
  select 'ALL' as stage, 'writing the private column ' || p.col || ' is unchanged (INSERT and UPDATE kept)' as item,
         (has_column_privilege('authenticated', 'public.employees', p.col, 'update') and has_column_privilege('authenticated', 'public.employees', p.col, 'insert')) as ok,
         true as present
  from priv p
),
allrows as (
  select stage, item, ok, present from fnrow
  union all select stage, item, ok, present from polrow
  union all select stage, item, ok, present from crow
  union all select stage, item, ok, present from always
),
stages(stage, ord) as (values ('A', 1), ('B', 2), ('B2', 3), ('B3', 4), ('C', 5)),
sstat as (
  select s.stage, s.ord,
         coalesce(bool_or(r.present), false) as any_present,
         coalesce(bool_and(coalesce(r.ok, false)), false) as all_ok
  from stages s left join allrows r on r.stage = s.stage group by s.stage, s.ord
),
-- a valid state: the installed stages are exactly a prefix of A, B, B2, B3, C and each installed stage is fully OK; the always-on write privileges must also be OK
bad_always as (select count(*) filter (where not coalesce(ok, false)) as n from always),
analysis as (
  select
    (select string_agg(stage, ', ' order by ord) from sstat where any_present and not all_ok) as partial,
    (select string_agg(a.stage || ' without ' || b.stage, ', ' order by a.ord) from sstat a join sstat b on b.ord < a.ord where a.any_present and not b.any_present) as gaps,
    (select string_agg(stage, ' + ' order by ord) from sstat where any_present) as installed,
    (select stage from sstat where not any_present order by ord limit 1) as next_stage,
    (select count(*) from sstat where any_present) as n_installed,
    (select n from bad_always) as bad_write_privs,
    exists (select 1 from pg_class cl join pg_attribute a on a.attrelid = cl.oid where cl.oid = 'public.employees'::regclass and a.attacl is not null and a.attname = 'first_name')
      and has_table_privilege('authenticated', 'public.employees', 'select') as reopened_after_c
)
select 0 as grp, 'VERDICT' as chk, 'overall' as item,
  case
    when n_installed = 0 and bad_write_privs = 0 then 'OLD SCHEMA: none of stages A, B, B2, B3, C is installed'
    when bad_write_privs > 0 then 'BROKEN: writing a private column lost its INSERT or UPDATE privilege'
    when partial is not null then 'BROKEN: stage(s) ' || partial || ' only partly installed or a check failed (disabled trigger, missing grant, wrong signature, policy without the active-account clause...)'
    when gaps is not null then 'BROKEN: a later stage is present without an earlier one (' || gaps || ')'
    when n_installed = 5 then 'COMPLETE: all stages A, B, B2, B3, C are installed and every check is OK (database configuration only; not hosted acceptance)'
    else 'INTERMEDIATE: valid stages installed: ' || installed || '. Privacy is NOT complete; next stage: ' || next_stage
         || case when reopened_after_c then ' (note: table-wide SELECT is present together with column grants: Stage C was reverted by the emergency reopen)' else '' end
  end as result
from analysis
union all
select 1, 'stage ' || r.stage || ': ' || r.item, '',
  case when not r.present and r.stage <> 'ALL' then 'NOT INSTALLED (' || r.stage || ')'
       when coalesce(r.ok, false) then 'OK' else 'FAIL' end
from allrows r
order by 1, 2, 3;
