-- READ-ONLY. Run in the SQL Editor of "Enginious HR Engine_V2" AFTER migration 20270119000100_employee_private_fields_and_birthdays.sql. Run the WHOLE file; every row of "result" must say OK (INFO is information only).
-- A row that says FAIL means stop and send the whole result. It checks DEFINITIONS and PRIVILEGES only; behaviour is proved by the repository database tests
-- (packages/rls-tests/test/employee_private_fields_direct_read.rls.test.ts and birthdays_today.rls.test.ts) and, on this project, by the first real use.
with
cols(col) as (values ('personal_email'), ('phone'), ('date_of_birth')),
fns(name, public_api) as (values ('employee_private_fields', true), ('birthdays_today', true), ('birthdays_upcoming', true), ('_birthdays_today_for', false), ('_birthdays_upcoming_for', false), ('_birthday_viewer_ok', false), ('_birthday_falls_on', false)),
fn as (select p.oid, p.proname, p.prosecdef, p.proconfig, p.pronargs from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (select name from fns))
select 1 as grp, 'private column not readable by signed-in users or anonymous visitors' as chk, c.col as item,
       case when not has_column_privilege('authenticated', 'public.employees', c.col, 'select') and not has_column_privilege('anon', 'public.employees', c.col, 'select') then 'OK' else 'FAIL' end as result, '' as detail
from cols c
union all
select 2, 'no table-wide SELECT left for signed-in users or anonymous', 'employees', case when not has_table_privilege('authenticated', 'public.employees', 'select') and not has_table_privilege('anon', 'public.employees', 'select') then 'OK' else 'FAIL' end, ''
union all
select 3, 'ordinary employee columns still readable (sample)', s.col, case when has_column_privilege('authenticated', 'public.employees', s.col, 'select') then 'OK' else 'FAIL' end, ''
from (values ('id'), ('first_name'), ('last_name'), ('company_id'), ('country_code'), ('manager_id'), ('employment_status'), ('termination_date'), ('deleted_at'), ('job_title')) as s(col)
union all
select 4, 'every non-private employee column is readable', 'columns', case when count(*) filter (where not has_column_privilege('authenticated', 'public.employees', column_name, 'select')) = 0 then 'OK' else 'FAIL' end,
       count(*) filter (where not has_column_privilege('authenticated', 'public.employees', column_name, 'select'))::text || ' not readable'
from information_schema.columns where table_schema = 'public' and table_name = 'employees' and column_name not in ('personal_email', 'phone', 'date_of_birth')
union all
select 5, 'writing the private columns is unchanged (INSERT and UPDATE kept)', c.col, case when has_column_privilege('authenticated', 'public.employees', c.col, 'update') and has_column_privilege('authenticated', 'public.employees', c.col, 'insert') then 'OK' else 'FAIL' end, ''
from cols c
union all
select 6, 'function exists, SECURITY DEFINER, search_path pinned', f.name, case when x.oid is not null and x.prosecdef and coalesce(x.proconfig::text, '') like '%search_path=public, pg_temp%' then 'OK' else 'FAIL' end, ''
from fns f left join fn x on x.proname = f.name where f.name not in ('_birthday_falls_on')
union all
select 7, 'public operations: signed-in only, never anonymous, no arguments to choose a viewer, region or date', f.name,
       case when x.oid is not null and has_function_privilege('authenticated', x.oid, 'execute') and not has_function_privilege('anon', x.oid, 'execute') and (f.name = 'employee_private_fields' or x.pronargs = 0) then 'OK' else 'FAIL' end, ''
from fns f left join fn x on x.proname = f.name where f.public_api
union all
select 8, 'internal functions: callable by nobody signed in', f.name, case when x.oid is not null and not has_function_privilege('authenticated', x.oid, 'execute') and not has_function_privilege('anon', x.oid, 'execute') then 'OK' else 'FAIL' end, ''
from fns f left join fn x on x.proname = f.name where not f.public_api
union all
select 9, 'audit_log untouched (INFO)', 'audit_log payload', case when has_column_privilege('authenticated', 'public.audit_log', 'after_data', 'select') then 'INFO: readable as before (policy: company-wide HR Admin only)' else 'INFO: not readable' end, ''
order by 1, 2, 3;
