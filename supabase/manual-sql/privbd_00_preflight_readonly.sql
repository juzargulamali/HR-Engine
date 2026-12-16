-- READ-ONLY. Run in the SQL Editor of "Enginious HR Engine_V2" BEFORE migration 20270119000100_employee_private_fields_and_birthdays.sql (owner-run; Claude never runs SQL against the hosted database).
-- It changes nothing. It returns ONE table (check | item | result | detail): where the three private employee columns stand today and what the migration will find.
--   expected BEFORE the migration: "table-wide SELECT held by signed-in users" = YES (this is the exposure), the new functions are MISSING.
--   expected AFTER it: run privbd_20_verify_readonly.sql instead.
select 1 as grp, 'employees SELECT held table-wide by signed-in users' as chk, 'employees' as item,
       case when has_table_privilege('authenticated', 'public.employees', 'select') then 'YES (exposure present)' else 'no' end as result, '' as detail
union all
select 2, 'column readable by signed-in users', c.column_name,
       case when has_column_privilege('authenticated', 'public.employees', c.column_name, 'select') then 'READABLE' else 'not readable' end, ''
from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'employees' and c.column_name in ('personal_email', 'phone', 'date_of_birth')
union all
select 3, 'migration objects', f.name, case when exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = f.name) then 'present' else 'MISSING' end, ''
from (values ('employee_private_fields'), ('birthdays_today'), ('birthdays_upcoming'), ('_birthdays_today_for'), ('_birthdays_upcoming_for'), ('_birthday_falls_on'), ('_birthday_viewer_ok'), ('country_timezone')) as f(name)
union all
select 4, 'employees columns the migration will grant', 'columns other than the three', (count(*))::text, 'a column added later starts private'
from information_schema.columns where table_schema = 'public' and table_name = 'employees' and column_name not in ('personal_email', 'phone', 'date_of_birth')
union all
select 5, 'rows', 'employees', (select count(*) from public.employees)::text, 'live and deleted'
order by 1, 2, 3;
