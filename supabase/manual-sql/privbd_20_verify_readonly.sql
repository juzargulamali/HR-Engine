-- READ-ONLY. Run in the SQL Editor of "Enginious HR Engine_V2" after EACH stage of the employee private-field change:
--   Stage A 20270119000100 (checked reader + birthday operations, additive)
--   Stage B 20270119000200 (audit read and write guards for inactive accounts)
--   Stage C 20270119000300 (column-level read protection; GATED, see docs/launch-refinement-install-order.md row 55)
-- Run the WHOLE file. Every row says OK, INFO or "NOT INSTALLED (not expected yet)". A FAIL row means stop and send the whole result.
-- The row "PRIVACY COMPLETE" is YES only when Stage C is installed; before that a direct data-API read of the three fields still works for the roles whose row policy shows the row.
-- DEFINITIONS and PRIVILEGES only; behaviour is proved by the repository database tests (packages/rls-tests/test/*private_fields*, birthdays_today, employee_audit_inactive).
with
st as (
  select exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'employee_private_fields') as a,
         exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'session_account_active') as b,
         not has_column_privilege('authenticated', 'public.employees', 'date_of_birth', 'select') as c
),
cols(col) as (values ('personal_email'), ('phone'), ('date_of_birth')),
fns(name, public_api) as (values ('employee_private_fields', true), ('birthdays_today', true), ('birthdays_upcoming', true), ('_birthdays_today_for', false), ('_birthdays_upcoming_for', false), ('_birthday_viewer_ok', false), ('_birthday_falls_on', false)),
fn as (select p.oid, p.proname, p.prosecdef, p.proconfig, p.pronargs from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (select name from fns))
select 0 as grp, 'PRIVACY COMPLETE (Stage C installed)' as chk, 'employees' as item,
       case when st.c then 'YES' else 'NO: direct reads of the three fields still possible (Stage C not installed)' end as result from st
union all
select 1, 'Stage A: function exists, SECURITY DEFINER, search_path pinned', f.name,
       case when not st.a then 'NOT INSTALLED (not expected yet)' when x.oid is not null and x.prosecdef and coalesce(x.proconfig::text, '') like '%search_path=%pg_temp%' then 'OK' when f.name = '_birthday_falls_on' and x.oid is not null then 'OK' else 'FAIL' end
from fns f cross join st left join fn x on x.proname = f.name
union all
select 2, 'Stage A: public operations signed-in only, never anonymous, no argument to choose viewer/region/date', f.name,
       case when not st.a then 'NOT INSTALLED (not expected yet)' when x.oid is not null and has_function_privilege('authenticated', x.oid, 'execute') and not has_function_privilege('anon', x.oid, 'execute') and (f.name = 'employee_private_fields' or x.pronargs = 0) then 'OK' else 'FAIL' end
from fns f cross join st left join fn x on x.proname = f.name where f.public_api
union all
select 3, 'Stage A: internal functions callable by nobody signed in', f.name,
       case when not st.a then 'NOT INSTALLED (not expected yet)' when x.oid is not null and not has_function_privilege('authenticated', x.oid, 'execute') and not has_function_privilege('anon', x.oid, 'execute') then 'OK' else 'FAIL' end
from fns f cross join st left join fn x on x.proname = f.name where not f.public_api
union all
select 4, 'Stage B: session_account_active exists and is signed-in only', 'session_account_active',
       case when not st.b then 'NOT INSTALLED (not expected yet)' when has_function_privilege('authenticated', 'public.session_account_active()', 'execute') and not has_function_privilege('anon', 'public.session_account_active()', 'execute') then 'OK' else 'FAIL' end from st
union all
select 5, 'Stage B: audit_log_select_hr requires an active account for employee rows', 'audit_log_select_hr',
       case when not st.b then 'NOT INSTALLED (not expected yet)' when exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'audit_log' and policyname = 'audit_log_select_hr' and qual like '%session_account_active%') then 'OK' else 'FAIL' end from st
union all
select 6, 'Stage B: write guard trigger present on employees', 'employees_private_fields_active_guard',
       case when not st.b then 'NOT INSTALLED (not expected yet)' when exists (select 1 from pg_trigger where tgrelid = 'public.employees'::regclass and tgname = 'employees_private_fields_active_guard' and not tgisinternal) then 'OK' else 'FAIL' end from st
union all
select 7, 'Stage C: private column not readable by signed-in users or anonymous visitors', c.col,
       case when not st.c then 'NOT INSTALLED (not expected yet)' when not has_column_privilege('authenticated', 'public.employees', c.col, 'select') and not has_column_privilege('anon', 'public.employees', c.col, 'select') then 'OK' else 'FAIL' end
from cols c cross join st
union all
select 8, 'Stage C: no table-wide SELECT left for signed-in users or anonymous', 'employees',
       case when not st.c then 'NOT INSTALLED (not expected yet)' when not has_table_privilege('authenticated', 'public.employees', 'select') and not has_table_privilege('anon', 'public.employees', 'select') then 'OK' else 'FAIL' end from st
union all
select 9, 'Stage C: every other employee column readable by signed-in users (an unreadable one is a column added since the reviewed list: REVIEW it, do not grant blindly)', 'columns',
       case when not st.c then 'NOT INSTALLED (not expected yet)' when count(*) filter (where not has_column_privilege('authenticated', 'public.employees', i.column_name, 'select')) = 0 then 'OK'
            else 'FAIL: ' || string_agg(i.column_name, ', ') filter (where not has_column_privilege('authenticated', 'public.employees', i.column_name, 'select')) end
from st cross join information_schema.columns i where i.table_schema = 'public' and i.table_name = 'employees' and i.column_name not in ('personal_email', 'phone', 'date_of_birth') group by st.c
union all
select 10, 'Stage C: anonymous has no column of employees', 'employees',
       case when not st.c then 'NOT INSTALLED (not expected yet)' when count(*) filter (where has_column_privilege('anon', 'public.employees', i.column_name, 'select')) = 0 then 'OK' else 'FAIL' end
from st cross join information_schema.columns i where i.table_schema = 'public' and i.table_name = 'employees' group by st.c
union all
select 11, 'Writing the three private columns is unchanged (INSERT and UPDATE kept)', c.col,
       case when has_column_privilege('authenticated', 'public.employees', c.col, 'update') and has_column_privilege('authenticated', 'public.employees', c.col, 'insert') then 'OK' else 'FAIL' end
from cols c
order by 1, 2, 3;
